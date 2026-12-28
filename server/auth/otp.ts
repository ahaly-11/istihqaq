import { TRPCError } from "@trpc/server";
import { parse as parseCookieHeader } from "cookie";
import { nanoid } from "nanoid";
import { randomInt } from "node:crypto";
import { getSessionCookieOptions } from "../_core/cookies";
import {
  constantTimeEqual,
  hmacSha256Hex,
  randomToken,
  requireServerSecret,
  sha256Hex,
} from "./crypto";
import { INVALID_PHONE_MESSAGE, maskPhone, normalizeSaudiPhone } from "./phone";
import { type HttpContext, type RequestLike, createSession, type SessionDeps } from "./sessions";
import { SMS_FAILURE_MESSAGE, type SmsSender, createSmsSender, otpMessage } from "./sms";
import { type AuthStore, drizzleAuthStore } from "./store";
import { normalizeOtpInput } from "./totp";

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** الواجهة تنتظر هذه المدة قبل إظهار زر إعادة الإرسال. */
export const OTP_RESEND_AFTER_SECONDS = 60;
/** حدود الإرسال لكل رقم؛ يُفحص اليومي أولًا لأن انتظار 15 دقيقة لا يفيد من بلغه. */
export const OTP_SEND_LIMITS = [
  {
    windowMs: 24 * 60 * 60 * 1000,
    max: 10,
    message: "بلغت الحد اليومي لطلب رمز التحقق لهذا الرقم. حاول مجددًا غدًا.",
  },
  {
    windowMs: 15 * 60 * 1000,
    max: 3,
    message: "طلبت الرمز عدة مرات خلال وقت قصير. انتظر 15 دقيقة ثم حاول مجددًا.",
  },
] as const;
export const OTP_GLOBAL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const OTP_DAILY_GLOBAL_LIMIT_DEFAULT = 2000;
export const OTP_GLOBAL_LIMIT_MESSAGE =
  "خدمة رسائل رمز التحقق متوقفة مؤقتًا بسبب ضغط غير معتاد. حاول مجددًا لاحقًا.";

/** سقف الرسائل على مستوى المنصة خلال 24 ساعة (OTP_DAILY_GLOBAL_LIMIT)، حماية لرصيد مزود الرسائل من الإغراق. */
export function otpDailyGlobalLimit(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.OTP_DAILY_GLOBAL_LIMIT);
  return Number.isSafeInteger(value) && value > 0 ? value : OTP_DAILY_GLOBAL_LIMIT_DEFAULT;
}
/** رسالة واحدة لكل إخفاق في التحقق: رمز خاطئ أو منتهٍ أو مستنفد أو رقم لا يحق له هذا المسار. */
export const OTP_VERIFY_FAILURE =
  "رمز التحقق غير صحيح أو انتهت صلاحيته. اطلب رمزًا جديدًا وحاول مرة أخرى.";

export function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** HMAC-SHA256(JWT_SECRET, phone:code): لا يُخزن الرمز، وتسرب الجدول وحده لا يكفي لتخمينه دون السر. */
export function hashOtpCode(
  phone: string,
  code: string,
  secret: string = requireServerSecret()
): string {
  return hmacSha256Hex(secret, `${phone}:${code}`);
}

type OtpDeps = { store?: AuthStore; sms?: SmsSender; now?: Date };

/**
 * كوكي معرّف المتصفح الذي طلب الرمز (httpOnly). التحدي يُربط ببصمته، فلا يتحقق به متصفح آخر ولا يستنفد محاولاته ولا يبطله بطلب رمز جديد.
 * ويبقى سنة، فيُعرف المتصفح الذي دخل بالرقم من قبل ولا يحجبه عن رقمه طلبُ غيره.
 */
export const OTP_DEVICE_COOKIE = "otp_device";
const OTP_DEVICE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const OTP_DEVICE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function readOtpDevice(req: RequestLike): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const value = parseCookieHeader(header)[OTP_DEVICE_COOKIE];
  return typeof value === "string" && OTP_DEVICE_PATTERN.test(value) ? value : null;
}

/** معرّف المتصفح الحالي، أو معرّف جديد. يُرسل الكوكي في الحالتين فيتجدد عمره. */
function ensureOtpDevice(ctx: HttpContext): string {
  const device = readOtpDevice(ctx.req) ?? randomToken(32);
  ctx.res.cookie(OTP_DEVICE_COOKIE, device, {
    ...getSessionCookieOptions(ctx.req),
    maxAge: OTP_DEVICE_MAX_AGE_MS,
  });
  return device;
}

const keyLocks = new Map<string, Promise<void>>();

/** قفل داخل العملية لكل رقم: يسلسل الإدراج والترتيب فلا يرى طلبان متزامنان الحالة نفسها. */
async function withKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  keyLocks.set(key, chained);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (keyLocks.get(key) === chained) keyLocks.delete(key);
  }
}

function parsePhone(raw: string): string {
  const phone = normalizeSaudiPhone(raw);
  if (!phone) throw new TRPCError({ code: "BAD_REQUEST", message: INVALID_PHONE_MESSAGE });
  return phone;
}

/**
 * يرسل رمزًا من 6 أرقام صالحًا 5 دقائق. الاستجابة واحدة سواء وُجد حساب بالرقم أم لا، ولا يُستعلم عن الحساب هنا أصلًا.
 * الحدود: 3 مرات كل 15 دقيقة و10 مرات كل 24 ساعة لكل رقم، وسقف يومي للمنصة كلها.
 * المتصفح الذي دخل بالرقم من قبل تُحسب الحدود على طلباته هو وحده، ولا يمر بالسقف العام، فلا يحجب مجهولٌ صاحبَ الرقم عن جهازه.
 * ذرية الحدود: يُدرج التحدي أولًا ثم يُحسب ترتيبه بين تحديات الرقم حتى معرّفه؛ إن تجاوز الحد يُمات ولا يُرسل.
 * فالطلبات المتوازية لا ترسل أكثر من الحد مهما تزامنت (عد ثم إدراج كان يسمح بذلك).
 */
export async function requestOtp(
  input: { phone: string },
  ctx: HttpContext,
  deps: OtpDeps & { env?: Record<string, string | undefined> } = {}
) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const phone = parsePhone(input.phone);
  const requesterHash = sha256Hex(ensureOtpDevice(ctx));
  const code = generateOtpCode();
  const codeHash = hashOtpCode(phone, code);
  const knownDevice = await store.hasConsumedOtpChallenge(phone, requesterHash);
  await withKeyLock(`otp:${phone}`, async () => {
    const id = await store.insertOtpChallenge({
      phone,
      codeHash,
      expiresAt: new Date(now.getTime() + OTP_TTL_MS),
      attempts: 0,
      consumedAt: null,
      createdAt: now,
      requesterHash,
    });
    for (const limit of OTP_SEND_LIMITS) {
      if (
        (await store.rankOtpChallenge(
          phone,
          id,
          new Date(now.getTime() - limit.windowMs),
          knownDevice ? requesterHash : undefined
        )) > limit.max
      ) {
        await store.refuseOtpChallenge(id, now);
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: limit.message });
      }
    }
    const globalLimit = otpDailyGlobalLimit(deps.env);
    if (
      !knownDevice &&
      (await store.otpGlobalLimitExceeded(
        id,
        new Date(now.getTime() - OTP_GLOBAL_WINDOW_MS),
        globalLimit
      ))
    ) {
      await store.refuseOtpChallenge(id, now);
      console.error(
        `[Auth] Global daily OTP limit (${globalLimit} per 24h) reached; refusing to send. Investigate possible SMS abuse or raise OTP_DAILY_GLOBAL_LIMIT.`
      );
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: OTP_GLOBAL_LIMIT_MESSAGE });
    }
  });
  const sms = deps.sms ?? createSmsSender();
  try {
    await sms.send(phone, otpMessage(code, OTP_TTL_MS / 60_000));
  } catch (error) {
    console.error(
      `[Auth] OTP delivery failed for ${maskPhone(phone)} via ${sms.name}:`,
      error instanceof Error ? error.message : String(error)
    );
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: SMS_FAILURE_MESSAGE });
  }
  return {
    sent: true as const,
    phone,
    expiresInSeconds: OTP_TTL_MS / 1000,
    resendAfterSeconds: OTP_RESEND_AFTER_SECONDS,
  };
}

const failure = () => new TRPCError({ code: "UNAUTHORIZED", message: OTP_VERIFY_FAILURE });

/**
 * يتحقق من الرمز على أحدث تحدٍّ للرقم طلبه هذا المتصفح فقط: إصدار رمز جديد منه يبطل ما قبله. 5 محاولات ثم يموت التحدي.
 * بلا كوكي المتصفح لا تحدٍّ يُطابق، فمحاولات غيره لا تمس رمز صاحب الرقم.
 * عند النجاح يُستهلك التحدي مرة واحدة، ويُنشأ المتقدم إن لم يوجد، وتُفتح جلسة متقدم.
 * حسابات الموظفين لا تدخل من هنا، وتتلقى الرسالة العامة نفسها.
 */
export async function verifyOtp(
  input: { phone: string; code: string; name?: string | null },
  ctx: HttpContext,
  deps: OtpDeps & Pick<SessionDeps, "config"> = {}
) {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const phone = parsePhone(input.phone);
  const code = normalizeOtpInput(input.code);
  if (!/^\d{6}$/.test(code)) throw failure();
  const device = readOtpDevice(ctx.req);
  if (!device) throw failure();
  const challenge = await store.latestOtpChallenge(phone, sha256Hex(device));
  if (
    !challenge ||
    challenge.consumedAt ||
    challenge.expiresAt.getTime() <= now.getTime() ||
    challenge.attempts >= OTP_MAX_ATTEMPTS
  )
    throw failure();
  // تُحتسب المحاولة قبل المقارنة وبشكل ذري، فلا تتجاوز الطلبات المتوازية حد المحاولات.
  if (!(await store.registerOtpAttempt(challenge.id, OTP_MAX_ATTEMPTS))) throw failure();
  if (!constantTimeEqual(hashOtpCode(phone, code), challenge.codeHash)) throw failure();
  if (!(await store.consumeOtpChallenge(challenge.id, now))) throw failure();

  const name =
    typeof input.name === "string"
      ? input.name
          .replace(/[\u0000-\u001f\u007f]/g, "")
          .trim()
          .slice(0, 120)
      : "";
  let user = await store.findUserByPhone(phone);
  if (user && user.role !== "applicant") {
    console.warn(`[Auth] OTP sign-in refused for staff account ${user.id} (${maskPhone(phone)})`);
    throw failure();
  }
  if (user?.disabledAt) {
    console.warn(
      `[Auth] OTP sign-in refused for disabled account ${user.id} (${maskPhone(phone)})`
    );
    throw failure();
  }
  const isNewUser = !user;
  if (!user)
    user = await store.createApplicant({
      openId: `usr_${nanoid()}`,
      phone,
      name: name || null,
      now,
    });
  else if (name && !user.name) await store.updateUser(user.id, { name });
  if (user.role !== "applicant") throw failure();
  await createSession(
    { user, kind: "applicant", req: ctx.req, res: ctx.res },
    { store, now, config: deps.config }
  );
  return { success: true as const, isNewUser };
}
