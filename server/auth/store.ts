import { and, desc, eq, gt, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { type StaffRole, sensitiveRolesAdded, sortRoles } from "@shared/permissions";
import {
  authOtpChallenges,
  authSessions,
  systemAuditEvents,
  users,
  type AuthOtpChallenge,
  type AuthSession,
  type InsertAuthOtpChallenge,
  type InsertAuthSession,
  type InsertUser,
  type User,
} from "../../drizzle/schema";
import { getDb, listUserRoles, replaceUserRoles } from "../db";
import { notifySensitiveRoleGranted } from "../domain/sodExceptions";

/** تفاصيل عملية أداة الخادم (create-staff-user) التي تُكتب في user_staff_provisioned_cli. */
export type CliProvisionDetails = {
  action: "created" | "reset";
  totpReset: boolean;
  enabled: boolean;
};
/** رسالة التدقيق عربية بلا حرف لاتيني، فتظهر في مركز التدقيق كما هي. */
export const CLI_PROVISION_MESSAGE: Readonly<Record<CliProvisionDetails["action"], string>> = {
  created: "أنشأ مشغّل الخادم حساب موظف بأداة الخادم وضبط أدواره، بكلمة مرور مؤقتة يلزم تغييرها.",
  reset: "أعاد مشغّل الخادم تجهيز حساب موظف بأداة الخادم واستبدل أدواره، وأبطل جلساته.",
};

/** نوع الحساب (users.role): "staff" يدخل بكلمة مرور وTOTP وأدواره في user_roles، و"applicant" برمز الجوال. */
export const isStaffAccount = (kind: string | null | undefined): kind is "staff" =>
  kind === "staff";

export class AuthStoreUnavailableError extends Error {}

/** بصمة فارغة تميز تحدي رمز رُفض إرساله لتجاوز الحد: لا يُتحقق به، ولا يُحتسب، ولا يبطل الرمز السابق الصالح. */
export const REFUSED_OTP_CODE_HASH = "";

export type UserPatch = Partial<
  Pick<
    InsertUser,
    | "name"
    | "email"
    | "role"
    | "phone"
    | "passwordHash"
    | "totpSecretEncrypted"
    | "totpEnabledAt"
    | "totpLastUsedStep"
    | "mustChangePassword"
    | "failedLoginCount"
    | "lockedUntil"
    | "lastSignedIn"
    | "loginMethod"
    | "disabledAt"
    | "totpResetByAdminAt"
  >
>;

/** طبقة الوصول لبيانات الدخول؛ كل التحققات الأمنية الحرجة تُعاد في الخدمة نفسها، فلا تعتمد على صحة الاستعلام وحده. */
export interface AuthStore {
  findUserById(id: number): Promise<User | undefined>;
  findUserByPhone(phone: string): Promise<User | undefined>;
  findUserByOpenId(openId: string): Promise<User | undefined>;
  findStaffByEmail(email: string): Promise<User[]>;
  /** كل الحسابات بهذا البريد أيًا كان دورها (حتى اثنين)، لأمر تجهيز الموظفين. */
  findUsersByEmail(email: string): Promise<User[]>;
  /** يدرج مستخدمًا ويعيد معرّفه. */
  insertUser(row: InsertUser): Promise<number>;
  /** ينشئ متقدمًا جديدًا، أو يعيد الموجود إن سبقه طلب متزامن بالرقم نفسه. */
  createApplicant(input: {
    openId: string;
    phone: string;
    name: string | null;
    now: Date;
  }): Promise<User>;
  updateUser(id: number, patch: UserPatch): Promise<void>;
  /** أدوار الموظف من user_roles (فارغة للمتقدم)، بترتيب ثابت. */
  listUserRoles(userId: number): Promise<StaffRole[]>;
  /** يستبدل أدوار الموظف كلها (المتحقق منها مسبقًا بـ staffRoleSetError)، مع من منحها ومتى. */
  replaceUserRoles(
    userId: number,
    roles: readonly StaffRole[],
    grantedByUserId: number | null,
    now: Date
  ): Promise<void>;
  /**
   * مسار أداة الخادم (لا مانح من المنصة): يحذف ما أُزيل ويُدرج ما أُضيف بلا مانح (grantedByUserId = NULL)، ويبقى الدور
   * المستمر بمانحه لأن القاعدة 10 تقرأه (وإعادة بيانات الدخول ترسب بأثر الأداة نفسه)، ويكتب user_staff_provisioned_cli (فاعل NULL، metadata = action وrolesBefore وrolesAfter وtotpReset وenabled) وإشعار
   * sensitive_role_granted، في معاملة واحدة.
   */
  replaceUserRolesWithAudit(
    userId: number,
    roles: readonly StaffRole[],
    now: Date,
    details: CliProvisionDetails
  ): Promise<void>;
  /**
   * يحجز محاولة دخول ذريًا قبل أي تحقق: يزيد العداد فقط إن لم يكن الحساب مقفلًا والعداد دون الحد.
   * false يعني الرفض دون فحص كلمة المرور أو الرمز، فلا تتجاوز الطلبات المتوازية الحد أبدًا.
   */
  reserveLoginAttempt(id: number, now: Date, max: number): Promise<boolean>;
  /** يعيد محاولة محجوزة انتهت بكلمة مرور صحيحة (أو تعذر فحصها)؛ لا يمس قفلًا نشطًا. */
  refundLoginAttempt(id: number, now: Date): Promise<void>;
  /** يصفر العداد ويزيل قفلًا منتهيًا بعد دخول ناجح، ولا يزيل قفلًا نشطًا أبدًا. */
  resetLoginAttempts(id: number, now: Date): Promise<void>;
  /** يقفل الحساب ويصفر العداد ذريًا متى بلغ الحد. */
  lockIfThresholdReached(id: number, threshold: number, lockedUntil: Date): Promise<void>;
  /** يثبت خطوة TOTP بشرط أن تكون أحدث من المخزنة (وأن يكون الحساب غير مسجل بعد عند التسجيل). لا يمس العداد ولا القفل. */
  recordTotpSuccess(
    id: number,
    input: { step: number; enroll?: { secretEncrypted: string; at: Date } }
  ): Promise<boolean>;

  insertSession(row: InsertAuthSession): Promise<void>;
  findSessionWithUser(id: string): Promise<{ session: AuthSession; user: User } | undefined>;
  touchSession(id: string, at: Date): Promise<void>;
  revokeSession(id: string, at: Date): Promise<void>;
  /** يبطل كل جلسات المستخدم النشطة عدا exceptId، ويعيد عددها. */
  revokeUserSessions(userId: number, at: Date, exceptId?: string | null): Promise<number>;

  /** يدرج التحدي ويعيد معرّفه (تصاعدي). */
  insertOtpChallenge(row: InsertAuthOtpChallenge): Promise<number>;
  /** ترتيب التحدي: عدد تحديات الرقم غير المرفوضة منذ since ومعرّفها <= id (يشمل التحدي نفسه)، ومن متصفح واحد إن مُرّر requesterHash. */
  rankOtpChallenge(phone: string, id: number, since: Date, requesterHash?: string): Promise<number>;
  /** هل دخل هذا المتصفح بهذا الرقم من قبل (تحدٍّ مستهلك غير مرفوض)؟ */
  hasConsumedOtpChallenge(phone: string, requesterHash: string): Promise<boolean>;
  /** هل سبق التحدي id (على مستوى المنصة) limit تحديًا غير مرفوض منذ since؟ استعلام محدود الكلفة بالمفتاح الأساسي. */
  otpGlobalLimitExceeded(id: number, since: Date, limit: number): Promise<boolean>;
  /** يميت تحديًا رُفض لتجاوز الحد، فلا يُحتسب ولا يُتحقق به. */
  refuseOtpChallenge(id: number, at: Date): Promise<void>;
  /** أحدث تحدٍّ غير مرفوض للرقم طلبه هذا المتصفح، أيًا كانت حالته؛ الخدمة ترفضه إن كان مستهلكًا أو منتهيًا أو ميتًا. */
  latestOtpChallenge(phone: string, requesterHash: string): Promise<AuthOtpChallenge | undefined>;
  /** يحتسب محاولة ذريًا إن بقيت محاولات؛ يعيد false إذا استُنفدت. */
  registerOtpAttempt(id: number, maxAttempts: number): Promise<boolean>;
  /** يستهلك التحدي مرة واحدة فقط؛ يعيد false إذا سبق استهلاكه. */
  consumeOtpChallenge(id: number, at: Date): Promise<boolean>;
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new AuthStoreUnavailableError("Database is not available");
  return db;
}

const affectedRows = (result: unknown): number => {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number } | undefined)?.affectedRows ?? 0);
};

const notLocked = (now: Date) => or(isNull(users.lockedUntil), lte(users.lockedUntil, now));
const notRefused = ne(authOtpChallenges.codeHash, REFUSED_OTP_CODE_HASH);

export const isDuplicateKey = (error: unknown): boolean => {
  const err = error as
    { code?: string; errno?: number; cause?: { code?: string; errno?: number } } | undefined;
  return (
    err?.code === "ER_DUP_ENTRY" ||
    err?.errno === 1062 ||
    err?.cause?.code === "ER_DUP_ENTRY" ||
    err?.cause?.errno === 1062
  );
};

export const drizzleAuthStore: AuthStore = {
  async findUserById(id) {
    const db = await requireDb();
    return (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
  },
  async findUserByPhone(phone) {
    const db = await requireDb();
    return (await db.select().from(users).where(eq(users.phone, phone)).limit(1))[0];
  },
  async findUserByOpenId(openId) {
    const db = await requireDb();
    return (await db.select().from(users).where(eq(users.openId, openId)).limit(1))[0];
  },
  async findStaffByEmail(email) {
    const db = await requireDb();
    return db
      .select()
      .from(users)
      .where(and(eq(users.email, email), eq(users.role, "staff")))
      .limit(2);
  },
  async findUsersByEmail(email) {
    const db = await requireDb();
    return db.select().from(users).where(eq(users.email, email)).limit(2);
  },
  async insertUser(row) {
    const db = await requireDb();
    const created = await db.insert(users).values(row);
    return Number(created[0].insertId);
  },
  async createApplicant({ openId, phone, name, now }) {
    const db = await requireDb();
    try {
      await db.insert(users).values({
        openId,
        phone,
        name,
        email: null,
        loginMethod: "phone_otp",
        role: "applicant",
        createdAt: now,
        updatedAt: now,
        lastSignedIn: now,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
    const created = (await db.select().from(users).where(eq(users.phone, phone)).limit(1))[0];
    if (!created) throw new Error("Applicant could not be created");
    return created;
  },
  async updateUser(id, patch) {
    if (Object.keys(patch).length === 0) return;
    const db = await requireDb();
    await db.update(users).set(patch).where(eq(users.id, id));
  },
  async listUserRoles(userId) {
    return listUserRoles(await requireDb(), userId);
  },
  async replaceUserRoles(userId, roles, grantedByUserId, now) {
    const db = await requireDb();
    await db.transaction(tx => replaceUserRoles(tx, userId, roles, grantedByUserId, now));
  },
  async replaceUserRolesWithAudit(userId, roles, now, details) {
    const db = await requireDb();
    await db.transaction(async tx => {
      const rolesBefore = await listUserRoles(tx, userId);
      const rolesAfter = sortRoles(roles);
      // يُحذف ما أُزيل ويُدرج ما أُضيف بلا مانح، ويبقى الدور المستمر بمانحه (القاعدة 10 تقرأه).
      await replaceUserRoles(tx, userId, rolesAfter, null, now);
      const created = await tx.insert(systemAuditEvents).values({
        actorUserId: null,
        eventType: "user_staff_provisioned_cli",
        entityType: "user",
        entityId: userId,
        message: CLI_PROVISION_MESSAGE[details.action],
        metadata: {
          action: details.action,
          rolesBefore,
          rolesAfter,
          totpReset: details.totpReset,
          enabled: details.enabled,
        },
        createdAt: now,
      });
      const sensitive = sensitiveRolesAdded(rolesBefore, rolesAfter);
      if (sensitive.length)
        await notifySensitiveRoleGranted(tx, {
          auditEventId: Number(created[0].insertId),
          actorUserId: null,
          targetUserId: userId,
          roles: sensitive,
          now,
        });
    });
  },
  async reserveLoginAttempt(id, now, max) {
    const db = await requireDb();
    return (
      affectedRows(
        await db
          .update(users)
          .set({ failedLoginCount: sql`${users.failedLoginCount} + 1` })
          .where(and(eq(users.id, id), notLocked(now), lt(users.failedLoginCount, max)))
      ) === 1
    );
  },
  async refundLoginAttempt(id, now) {
    const db = await requireDb();
    await db
      .update(users)
      .set({ failedLoginCount: sql`${users.failedLoginCount} - 1` })
      .where(and(eq(users.id, id), gt(users.failedLoginCount, 0), notLocked(now)));
  },
  async resetLoginAttempts(id, now) {
    const db = await requireDb();
    await db
      .update(users)
      .set({ failedLoginCount: 0, lockedUntil: null })
      .where(and(eq(users.id, id), notLocked(now)));
  },
  async lockIfThresholdReached(id, threshold, lockedUntil) {
    const db = await requireDb();
    await db
      .update(users)
      .set({ lockedUntil, failedLoginCount: 0 })
      .where(and(eq(users.id, id), sql`${users.failedLoginCount} >= ${threshold}`));
  },
  async recordTotpSuccess(id, { step, enroll }) {
    const db = await requireDb();
    const fresh = or(isNull(users.totpLastUsedStep), lt(users.totpLastUsedStep, step));
    const result = enroll
      ? await db
          .update(users)
          .set({
            totpLastUsedStep: step,
            totpSecretEncrypted: enroll.secretEncrypted,
            totpEnabledAt: enroll.at,
          })
          .where(and(eq(users.id, id), fresh, isNull(users.totpEnabledAt)))
      : await db
          .update(users)
          .set({ totpLastUsedStep: step })
          .where(and(eq(users.id, id), fresh));
    return affectedRows(result) === 1;
  },

  async insertSession(row) {
    const db = await requireDb();
    await db.insert(authSessions).values(row);
  },
  async findSessionWithUser(id) {
    const db = await requireDb();
    const rows = await db
      .select({ session: authSessions, user: users })
      .from(authSessions)
      .innerJoin(users, eq(authSessions.userId, users.id))
      .where(eq(authSessions.id, id))
      .limit(1);
    return rows[0];
  },
  async touchSession(id, at) {
    const db = await requireDb();
    await db.update(authSessions).set({ lastSeenAt: at }).where(eq(authSessions.id, id));
  },
  async revokeSession(id, at) {
    const db = await requireDb();
    await db
      .update(authSessions)
      .set({ revokedAt: at })
      .where(and(eq(authSessions.id, id), isNull(authSessions.revokedAt)));
  },
  async revokeUserSessions(userId, at, exceptId) {
    const db = await requireDb();
    const conditions = [
      eq(authSessions.userId, userId),
      isNull(authSessions.revokedAt),
      gt(authSessions.expiresAt, at),
    ];
    if (exceptId) conditions.push(ne(authSessions.id, exceptId));
    return affectedRows(
      await db
        .update(authSessions)
        .set({ revokedAt: at })
        .where(and(...conditions))
    );
  },

  async insertOtpChallenge(row) {
    const db = await requireDb();
    const created = await db.insert(authOtpChallenges).values(row);
    return Number(created[0].insertId);
  },
  async rankOtpChallenge(phone, id, since, requesterHash) {
    const db = await requireDb();
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(authOtpChallenges)
      .where(
        and(
          eq(authOtpChallenges.phone, phone),
          gt(authOtpChallenges.createdAt, since),
          lte(authOtpChallenges.id, id),
          notRefused,
          requesterHash === undefined
            ? undefined
            : eq(authOtpChallenges.requesterHash, requesterHash)
        )
      );
    return Number(rows[0]?.count ?? 0);
  },
  async hasConsumedOtpChallenge(phone, requesterHash) {
    const db = await requireDb();
    const rows = await db
      .select({ id: authOtpChallenges.id })
      .from(authOtpChallenges)
      .where(
        and(
          eq(authOtpChallenges.phone, phone),
          eq(authOtpChallenges.requesterHash, requesterHash),
          isNotNull(authOtpChallenges.consumedAt),
          notRefused
        )
      )
      .limit(1);
    return rows.length > 0;
  },
  async otpGlobalLimitExceeded(id, since, limit) {
    const db = await requireDb();
    // الصف رقم limit+1 (تنازليًا حتى id) داخل النافذة يعني أن id تجاوز الحد. يمسح limit+1 صفًا على الأكثر بالمفتاح الأساسي.
    const rows = await db
      .select({ createdAt: authOtpChallenges.createdAt })
      .from(authOtpChallenges)
      .where(and(lte(authOtpChallenges.id, id), notRefused))
      .orderBy(desc(authOtpChallenges.id))
      .limit(1)
      .offset(limit);
    return Boolean(rows[0] && rows[0].createdAt.getTime() > since.getTime());
  },
  async refuseOtpChallenge(id, at) {
    const db = await requireDb();
    await db
      .update(authOtpChallenges)
      .set({ codeHash: REFUSED_OTP_CODE_HASH, consumedAt: at })
      .where(eq(authOtpChallenges.id, id));
  },
  async latestOtpChallenge(phone, requesterHash) {
    const db = await requireDb();
    return (
      await db
        .select()
        .from(authOtpChallenges)
        .where(
          and(
            eq(authOtpChallenges.phone, phone),
            eq(authOtpChallenges.requesterHash, requesterHash),
            notRefused
          )
        )
        .orderBy(desc(authOtpChallenges.id))
        .limit(1)
    )[0];
  },
  async registerOtpAttempt(id, maxAttempts) {
    const db = await requireDb();
    return (
      affectedRows(
        await db
          .update(authOtpChallenges)
          .set({ attempts: sql`${authOtpChallenges.attempts} + 1` })
          .where(
            and(
              eq(authOtpChallenges.id, id),
              lt(authOtpChallenges.attempts, maxAttempts),
              isNull(authOtpChallenges.consumedAt)
            )
          )
      ) === 1
    );
  },
  async consumeOtpChallenge(id, at) {
    const db = await requireDb();
    return (
      affectedRows(
        await db
          .update(authOtpChallenges)
          .set({ consumedAt: at })
          .where(and(eq(authOtpChallenges.id, id), isNull(authOtpChallenges.consumedAt)))
      ) === 1
    );
  },
};
