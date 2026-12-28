import {
  type StaffRole,
  STAFF_ROLES,
  isStaffRole,
  sortRoles,
  staffRoleSetError,
} from "@shared/permissions";
import { nanoid } from "nanoid";
import { generateTemporaryPassword, hashPassword } from "./password";
import { normalizeEmail } from "./staff";
import {
  type AuthStore,
  type CliProvisionDetails,
  drizzleAuthStore,
  isDuplicateKey,
  isStaffAccount,
} from "./store";

export type { StaffRole } from "@shared/permissions";
export type ProvisionInput = {
  email: string;
  name?: string | null;
  roles: readonly StaffRole[];
  promoteApplicant?: boolean;
  keepTotp?: boolean;
  enable?: boolean;
  grantedByUserId?: number | null;
};
export type ProvisionResult = {
  action: "created" | "reset";
  userId: number;
  email: string;
  roles: StaffRole[];
  temporaryPassword: string;
  revokedSessions: number;
  totpReset: boolean;
  disabled: boolean;
};

export class ProvisionError extends Error {}

/** البريد فريد (الهجرة 0025)، فإنشاء سبقه آخر متزامن بالبريد نفسه يُرفض بهذه الرسالة (users.createStaff يردها CONFLICT). */
export const STAFF_EMAIL_TAKEN_MESSAGE =
  "يوجد حساب بهذا البريد بالفعل. عدّل أدواره أو أعد تهيئة بيانات دخوله بدل إنشائه من جديد.";

/**
 * الأدوار بمانح من المنصة (users.createStaff)؛ وبلا مانح (أداة الخادم create-staff-user) يُحذف المزال ويُضاف الجديد بلا مانح ويبقى المستمر بمانحه، مع أثر تدقيق وإشعار في معاملة واحدة.
 */
async function setRoles(
  store: AuthStore,
  userId: number,
  roles: readonly StaffRole[],
  grantedBy: number | null,
  now: Date,
  details: CliProvisionDetails
) {
  if (grantedBy === null) await store.replaceUserRolesWithAudit(userId, roles, now, details);
  else await store.replaceUserRoles(userId, roles, grantedBy, now);
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * يفسر قيمة --role: رموز الأدوار مفصولة بفواصل (researcher,committee_chair).
 * يعيد الأدوار مرتبة بلا تكرار، أو سبب الرفض بالعربية (roleSetError: لا مدقق مع غيره، ولا متقدم في حساب موظف).
 */
export function parseRoleArgument(
  raw: string | null | undefined
): { roles: StaffRole[] } | { error: string } {
  const tokens = (raw ?? "")
    .split(/[,،]/)
    .map(token => token.trim())
    .filter(Boolean);
  if (tokens.length === 0)
    return {
      error: `حدد دورًا واحدًا على الأقل. الأدوار المتاحة: ${STAFF_ROLES.join(", ")}.`,
    };
  const problem = staffRoleSetError(tokens);
  if (problem) return { error: `${problem} الأدوار المتاحة: ${STAFF_ROLES.join(", ")}.` };
  return { roles: sortRoles(tokens.filter(isStaffRole)) };
}

/**
 * ينشئ حساب موظف أو يعيد تعيينه بكلمة مرور مؤقتة عشوائية (تُعاد مرة واحدة ولا تُخزن إلا بصمتها)،
 * ويضبط أدواره في user_roles، ويلزمه بتغييرها عند أول دخول، ويبطل كل جلساته. إعادة التعيين تعيد تسجيل TOTP إلا مع keepTotp.
 * الحساب المعطّل يبقى معطلًا إلا مع enable صراحة.
 */
export async function provisionStaffUser(
  input: ProvisionInput,
  deps: { store?: AuthStore; now?: Date } = {}
): Promise<ProvisionResult> {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const email = normalizeEmail(input.email);
  if (!EMAIL_PATTERN.test(email) || email.length > 320)
    throw new ProvisionError("البريد الإلكتروني غير صالح.");
  const roleProblem = staffRoleSetError(input.roles);
  if (roleProblem) throw new ProvisionError(`الأدوار غير صالحة: ${roleProblem}`);
  const roles = sortRoles(input.roles);
  const grantedBy = input.grantedByUserId ?? null;
  const name = input.name?.trim() || null;
  const matches = await store.findUsersByEmail(email);
  if (matches.length > 1)
    throw new ProvisionError("يوجد أكثر من حساب بهذا البريد. وحّد الحسابات في قاعدة البيانات أولًا.");
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const existing = matches[0];
  if (!existing) {
    if (!name) throw new ProvisionError("الاسم مطلوب عند إنشاء حساب جديد (--name).");
    let userId: number;
    try {
      userId = await store.insertUser({
        openId: `usr_${nanoid()}`,
        name,
        email,
        loginMethod: "password",
        role: "staff",
        passwordHash,
        mustChangePassword: 1,
        failedLoginCount: 0,
        createdAt: now,
        updatedAt: now,
        lastSignedIn: now,
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new ProvisionError(STAFF_EMAIL_TAKEN_MESSAGE);
      throw error;
    }
    await setRoles(store, userId, roles, grantedBy, now, {
      action: "created",
      totpReset: true,
      enabled: true,
    });
    return {
      action: "created",
      userId,
      email,
      roles,
      temporaryPassword,
      revokedSessions: 0,
      totpReset: true,
      disabled: false,
    };
  }
  if (!isStaffAccount(existing.role) && !input.promoteApplicant)
    throw new ProvisionError(
      "الحساب بهذا البريد حساب متقدم. أضف --promote إن كنت تقصد تحويله إلى حساب موظف."
    );
  const totpReset = !input.keepTotp;
  const disabledAt = input.enable ? null : (existing.disabledAt ?? null);
  // إعادة التسجيل بيد المشغّل تمسح علامة إعادة المدير لـ TOTP (القاعدة 6)؛ مع keepTotp يبقى التسجيل نفسه فتبقى العلامة.
  await store.updateUser(existing.id, {
    email,
    role: "staff",
    ...(name ? { name } : {}),
    loginMethod: "password",
    passwordHash,
    mustChangePassword: 1,
    failedLoginCount: 0,
    lockedUntil: null,
    disabledAt,
    ...(totpReset
      ? {
          totpSecretEncrypted: null,
          totpEnabledAt: null,
          totpLastUsedStep: null,
          totpResetByAdminAt: null,
        }
      : {}),
  });
  await setRoles(store, existing.id, roles, grantedBy, now, {
    action: "reset",
    totpReset,
    enabled: !disabledAt,
  });
  const revokedSessions = await store.revokeUserSessions(existing.id, now, null);
  return {
    action: "reset",
    userId: existing.id,
    email,
    roles,
    temporaryPassword,
    revokedSessions,
    totpReset,
    disabled: Boolean(disabledAt),
  };
}
