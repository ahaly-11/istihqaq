import { TRPCError } from "@trpc/server";
import type { User } from "../../drizzle/schema";
import { decryptSecret, encryptSecret, requireDataEncryptionKey } from "./crypto";
import {
  LOCKOUT_MS,
  MAX_FAILED_LOGINS,
  burnPasswordCheck,
  hashPassword,
  passwordPolicyProblem,
  verifyPassword,
} from "./password";
import { passwordFingerprint, signPendingToken, verifyPendingToken } from "./pendingToken";
import {
  type HttpContext,
  createSession,
  isDisabled,
  loadAccountRoles,
  revokeAllUserSessions,
  sessionIdFromRequest,
  type SessionDeps,
} from "./sessions";
import { type AuthStore, drizzleAuthStore, isStaffAccount } from "./store";
import {
  formatManualSecret,
  generateTotpSecret,
  totpKeyUri,
  totpQrDataUrl,
  verifyTotpCode,
} from "./totp";

/** رسالة واحدة لكل إخفاق في خطوة البريد وكلمة المرور، فلا يُعرف منها وجود الحساب أو قفله. */
export const STAFF_LOGIN_FAILURE =
  "تعذر الدخول. تحقق من البريد وكلمة المرور، وإن تكررت المحاولات الخاطئة فانتظر 15 دقيقة ثم حاول مجددًا.";
export const STAFF_TOTP_FAILURE =
  "رمز التحقق غير صحيح أو انتهت مهلة هذه الخطوة. أدخل الرمز الحالي من تطبيق المصادقة، أو سجّل الدخول من جديد.";
export const STAFF_STEP_EXPIRED = "انتهت مهلة خطوة الدخول. سجّل الدخول من جديد.";

const totpAad = (userId: number) => `totp:${userId}`;
const isLocked = (user: Pick<User, "lockedUntil">, now: Date) =>
  Boolean(user.lockedUntil && user.lockedUntil.getTime() > now.getTime());

type StaffDeps = { store?: AuthStore; now?: Date } & Pick<SessionDeps, "config">;

const lockUntil = (now: Date) => new Date(now.getTime() + LOCKOUT_MS);

/**
 * يحجز محاولة ذريًا قبل فحص كلمة المرور أو الرمز (UPDATE مشروط بعدم القفل وبأن العداد دون الحد).
 * إن رُفض الحجز لأن الحجوزات المعلقة بلغت الحد، يُثبَّت القفل، فلا تُفحص أكثر من 5 محاولات مهما توازت الطلبات.
 */
async function reserveAttempt(store: AuthStore, userId: number, now: Date): Promise<boolean> {
  if (await store.reserveLoginAttempt(userId, now, MAX_FAILED_LOGINS)) return true;
  await store.lockIfThresholdReached(userId, MAX_FAILED_LOGINS, lockUntil(now));
  return false;
}

/** محاولة محجوزة فشلت: تبقى محتسبة، ويُقفل الحساب 15 دقيقة متى بلغ العداد الحد. */
async function failedAttempt(store: AuthStore, userId: number, now: Date): Promise<void> {
  await store.lockIfThresholdReached(userId, MAX_FAILED_LOGINS, lockUntil(now));
}

/** يفحص كلمة المرور لمحاولة محجوزة؛ إن تعذر الفحص (ازدحام bcrypt) تُعاد المحاولة ولا تُحتسب خطأ. */
async function checkReservedPassword(
  store: AuthStore,
  userId: number,
  now: Date,
  password: string,
  hash: string
): Promise<boolean> {
  try {
    return await verifyPassword(password, hash);
  } catch (error) {
    await store.refundLoginAttempt(userId, now);
    throw error;
  }
}

export function normalizeEmail(email: string): string {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/**
 * الخطوة 1: البريد وكلمة المرور. لا تفتح جلسة؛ تعيد رمزًا مؤقتًا (5 دقائق) لخطوة TOTP.
 * كل محاولة تُحجز ذريًا قبل bcrypt. كلمة المرور الصحيحة تعيد محاولتها المحجوزة فقط ولا تصفّر العداد؛
 * التصفير بعد نجاح TOTP وحده، وإلا أمكن تخمين TOTP بلا حد بتكرار كلمة المرور الصحيحة.
 */
export async function staffLogin(input: { email: string; password: string }, deps: StaffDeps = {}) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const email = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const candidates = email ? await store.findStaffByEmail(email) : [];
  // بريد مكرر بين حسابين للموظفين حالة غير صالحة: نرفضها بدل تخمين أي الحسابين هو المقصود.
  const user = candidates.length === 1 ? candidates[0] : undefined;
  if (candidates.length > 1)
    console.warn("[Auth] Staff sign-in refused: e-mail is shared by more than one staff account");
  // حساب معطّل أو بلا أدوار صالحة يتلقى الرسالة العامة نفسها وكلفة bcrypt نفسها، فلا يُعرف منها حاله.
  if (
    !user ||
    !isStaffAccount(user.role) ||
    !user.passwordHash ||
    isDisabled(user) ||
    !(await loadAccountRoles(store, user))
  ) {
    await burnPasswordCheck(password);
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_LOGIN_FAILURE });
  }
  if (!(await reserveAttempt(store, user.id, now))) {
    // مقفل: لا تُفحص كلمة المرور، لكن تُصرف كلفة مماثلة فلا يكشف الزمن حالة الحساب.
    await burnPasswordCheck(password);
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_LOGIN_FAILURE });
  }
  if (!(await checkReservedPassword(store, user.id, now, password, user.passwordHash))) {
    await failedAttempt(store, user.id, now);
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_LOGIN_FAILURE });
  }
  await store.refundLoginAttempt(user.id, now);
  const key = requireDataEncryptionKey();
  const base = {
    userId: user.id,
    passwordFingerprint: passwordFingerprint(user.passwordHash),
    totpStepAtIssue: user.totpLastUsedStep ?? null,
  };
  if (user.totpEnabledAt && user.totpSecretEncrypted) {
    return {
      next: "totp" as const,
      pendingToken: await signPendingToken({ ...base, purpose: "staff_totp" }, now.getTime()),
    };
  }
  const secret = generateTotpSecret();
  const otpauthUrl = totpKeyUri(user.email ?? email, secret);
  return {
    next: "enroll_totp" as const,
    pendingToken: await signPendingToken(
      {
        ...base,
        purpose: "staff_totp",
        enrollSecretEncrypted: encryptSecret(secret, key, totpAad(user.id)),
      },
      now.getTime()
    ),
    otpauthUrl,
    qrDataUrl: await totpQrDataUrl(otpauthUrl),
    manualSecret: formatManualSecret(secret),
  };
}

/** يتحقق أن الرمز المؤقت ما زال يخص الحساب بحالته الحالية (كلمة المرور نفسها، ولا دخول ناجح منذ إصداره). */
async function loadPendingUser(
  store: AuthStore,
  claims: NonNullable<Awaited<ReturnType<typeof verifyPendingToken>>>,
  now: Date
): Promise<User | null> {
  const user = await store.findUserById(claims.userId);
  if (
    !user ||
    !isStaffAccount(user.role) ||
    !user.passwordHash ||
    isLocked(user, now) ||
    isDisabled(user)
  )
    return null;
  if (!(await loadAccountRoles(store, user))) return null;
  if (passwordFingerprint(user.passwordHash) !== claims.passwordFingerprint) return null;
  if ((user.totpLastUsedStep ?? null) !== claims.totpStepAtIssue) return null;
  return user;
}

/**
 * الخطوة 2: رمز TOTP (نافذة خطوة واحدة، ولا يُقبل الرمز نفسه مرتين). أول مرة تُفعّل التحقق الثنائي.
 * إن كان الحساب ملزمًا بتغيير كلمة المرور فلا تُفتح جلسة، بل يُعاد رمز مؤقت لخطوة التغيير.
 */
export async function staffVerifyTotp(
  input: { pendingToken: string; code: string },
  ctx: HttpContext,
  deps: StaffDeps = {}
) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const claims = await verifyPendingToken(input.pendingToken, "staff_totp", now.getTime());
  if (!claims) throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  const user = await loadPendingUser(store, claims, now);
  if (!user) throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  const enrolled = Boolean(user.totpEnabledAt && user.totpSecretEncrypted);
  // رمز تسجيل لحساب سُجّل بالفعل (أو العكس) يعني أن الحالة تغيرت منذ إصداره.
  if (enrolled === Boolean(claims.enrollSecretEncrypted))
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  const key = requireDataEncryptionKey();
  const secretPayload = enrolled ? user.totpSecretEncrypted! : claims.enrollSecretEncrypted!;
  const secret = decryptSecret(secretPayload, key, totpAad(user.id));
  // الحجز قبل فحص الرمز: الطلبات المتوازية لا تفحص أكثر من 5 رموز قبل القفل.
  if (!(await reserveAttempt(store, user.id, now)))
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  const step = verifyTotpCode(secret, input.code, user.totpLastUsedStep, now.getTime());
  if (step === null) {
    await failedAttempt(store, user.id, now);
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_TOTP_FAILURE });
  }
  const recorded = await store.recordTotpSuccess(user.id, {
    step,
    ...(enrolled ? {} : { enroll: { secretEncrypted: secretPayload, at: now } }),
  });
  if (!recorded) {
    await failedAttempt(store, user.id, now);
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_TOTP_FAILURE });
  }
  // نجاح كامل: يُصفَّر العداد إن لم يكن الحساب مقفلًا، ولا يُزال قفل نشط أبدًا.
  await store.resetLoginAttempts(user.id, now);
  if (user.mustChangePassword) {
    return {
      next: "change_password" as const,
      pendingToken: await signPendingToken(
        {
          userId: user.id,
          purpose: "staff_password_change",
          passwordFingerprint: passwordFingerprint(user.passwordHash!),
          totpStepAtIssue: step,
        },
        now.getTime()
      ),
    };
  }
  await createSession(
    { user, kind: "staff", req: ctx.req, res: ctx.res },
    { store, now, config: deps.config }
  );
  return { next: "done" as const };
}

function assertPolicy(newPassword: string) {
  const problem = passwordPolicyProblem(newPassword);
  if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
}

/** الخطوة 3 (إلزامية عند mustChangePassword): كلمة مرور جديدة بعد اجتياز كلمة المرور المؤقتة وTOTP، ثم تُفتح الجلسة. */
export async function completeRequiredPasswordChange(
  input: { pendingToken: string; newPassword: string },
  ctx: HttpContext,
  deps: StaffDeps = {}
) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const claims = await verifyPendingToken(
    input.pendingToken,
    "staff_password_change",
    now.getTime()
  );
  if (!claims) throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  const user = await loadPendingUser(store, claims, now);
  if (!user || !user.mustChangePassword)
    throw new TRPCError({ code: "UNAUTHORIZED", message: STAFF_STEP_EXPIRED });
  assertPolicy(input.newPassword);
  if (await verifyPassword(input.newPassword, user.passwordHash))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر كلمة مرور جديدة مختلفة عن كلمة المرور المؤقتة.",
    });
  await store.updateUser(user.id, {
    passwordHash: await hashPassword(input.newPassword),
    mustChangePassword: 0,
  });
  await store.resetLoginAttempts(user.id, now);
  await revokeAllUserSessions(user.id, { store, now });
  await createSession(
    { user, kind: "staff", req: ctx.req, res: ctx.res },
    { store, now, config: deps.config }
  );
  return { success: true as const };
}

/** تغيير كلمة المرور لموظف مسجل الدخول: يتطلب الحالية، ويبطل جلساته الأخرى. */
export async function changePassword(
  input: { currentPassword: string; newPassword: string },
  ctx: HttpContext & { userId: number },
  deps: StaffDeps = {}
) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const user = await store.findUserById(ctx.userId);
  if (!user || !isStaffAccount(user.role) || !user.passwordHash || isDisabled(user))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "تغيير كلمة المرور متاح لحسابات الموظفين فقط.",
    });
  // فحوص لا تحتاج سرًا أولًا، فلا تُستهلك محاولة على مدخل مرفوض بالسياسة.
  assertPolicy(input.newPassword);
  if (input.newPassword === input.currentPassword)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر كلمة مرور جديدة مختلفة عن الحالية.",
    });
  if (!(await reserveAttempt(store, user.id, now)))
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "الحساب موقوف مؤقتًا بعد محاولات خاطئة متكررة. حاول بعد 15 دقيقة.",
    });
  if (
    !(await checkReservedPassword(store, user.id, now, input.currentPassword, user.passwordHash))
  ) {
    await failedAttempt(store, user.id, now);
    throw new TRPCError({ code: "BAD_REQUEST", message: "كلمة المرور الحالية غير صحيحة." });
  }
  await store.updateUser(user.id, {
    passwordHash: await hashPassword(input.newPassword),
    mustChangePassword: 0,
  });
  await store.resetLoginAttempts(user.id, now);
  const revokedOtherSessions = await revokeAllUserSessions(user.id, {
    store,
    now,
    exceptId: sessionIdFromRequest(ctx.req),
  });
  return { success: true as const, revokedOtherSessions };
}
