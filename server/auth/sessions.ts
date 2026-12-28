import { COOKIE_NAME } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { type Role, staffRoleSetError } from "@shared/permissions";
import { parse as parseCookieHeader } from "cookie";
import type { Request, Response } from "express";
import type { User } from "../../drizzle/schema";
import { type AuthConfig, authConfig } from "../_core/env";
import { getSessionCookieOptions } from "../_core/cookies";
import { safeErrorText } from "../_core/safeError";
import { randomToken, sha256Hex } from "./crypto";
import { type AuthStore, drizzleAuthStore, isStaffAccount } from "./store";

export type SessionKind = "applicant" | "staff";
/** لا يُحدَّث lastSeenAt أكثر من مرة كل 5 دقائق لكل جلسة. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * المستخدم كما يراه باقي الخادم والواجهة (ctx.user و auth.me): قائمة بيضاء من الحقول،
 * فلا تخرج بصمة كلمة المرور ولا سر TOTP ولا عدادات القفل ولا حالة التعطيل أبدًا.
 * role نوع الحساب (applicant | staff)، وroles الأدوار الفعلية المحمّلة في كل طلب (المتقدم: ["applicant"]).
 */
export type SessionUser = Pick<
  User,
  | "id"
  | "openId"
  | "name"
  | "email"
  | "loginMethod"
  | "role"
  | "createdAt"
  | "updatedAt"
  | "lastSignedIn"
> & { phone?: string | null; roles: Role[] };

export function toSessionUser(user: User, roles: readonly Role[]): SessionUser {
  return {
    id: user.id,
    openId: user.openId,
    name: user.name,
    email: user.email,
    phone: user.phone ?? null,
    loginMethod: user.loginMethod,
    role: user.role,
    roles: [...roles],
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastSignedIn: user.lastSignedIn,
  };
}

/** نوع الجلسة مشتق من نوع الحساب وحده. */
export function sessionKindForAccount(kind: string): SessionKind {
  return isStaffAccount(kind) ? "staff" : "applicant";
}

export const isDisabled = (user: Pick<User, "disabledAt">): boolean => Boolean(user.disabledAt);

/**
 * أدوار الحساب الفعلية: المتقدم ["applicant"]، والموظف أدواره من user_roles بشرط أن تكون مجموعة صالحة
 * (دور واحد على الأقل، ولا مدقق مع غيره). null يعني أن الحساب لا يصلح للدخول (يُرفض ولا تُمنح صلاحية بالتخمين).
 */
export async function loadAccountRoles(
  store: AuthStore,
  user: Pick<User, "id" | "role">
): Promise<Role[] | null> {
  if (!isStaffAccount(user.role)) return ["applicant"];
  const roles = await store.listUserRoles(user.id);
  return staffRoleSetError(roles) ? null : roles;
}

export function sessionLifetimeMs(
  kind: SessionKind,
  config: Pick<AuthConfig, "applicantSessionDays" | "staffSessionHours"> = authConfig()
): number {
  return kind === "staff"
    ? config.staffSessionHours * 60 * 60 * 1000
    : config.applicantSessionDays * 24 * 60 * 60 * 1000;
}

export type IdleConfig = Pick<AuthConfig, "applicantIdleDays" | "staffIdleMinutes">;

/** مهلة الخمول: جوال مفقود أو جهاز مشترك لا يبقى داخلًا طوال عمر الجلسة. دقتها بقدر SESSION_TOUCH_INTERVAL_MS. */
export function sessionIdleLimitMs(kind: SessionKind, config: IdleConfig = authConfig()): number {
  return kind === "staff"
    ? config.staffIdleMinutes * 60 * 1000
    : config.applicantIdleDays * 24 * 60 * 60 * 1000;
}

export type RequestLike = Pick<Request, "headers"> & Partial<Pick<Request, "protocol" | "secure">>;
export type ResponseLike = Pick<Response, "cookie" | "clearCookie">;
export type HttpContext = { req: RequestLike; res: ResponseLike };

/** رمز الجلسة من الكوكي فقط (لا Authorization: Bearer)، بعد التحقق من صيغته. */
export function readSessionToken(req: RequestLike): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const token = parseCookieHeader(header)[COOKIE_NAME];
  return typeof token === "string" && SESSION_TOKEN_PATTERN.test(token) ? token : null;
}

export function sessionIdFromRequest(req: RequestLike): string | null {
  const token = readSessionToken(req);
  return token ? sha256Hex(token) : null;
}

export type SessionDeps = {
  store?: AuthStore;
  now?: Date;
  config?: Pick<AuthConfig, "applicantSessionDays" | "staffSessionHours">;
};

/**
 * ينشئ جلسة جديدة: رمز عشوائي 32 بايتًا في كوكي httpOnly، وبصمته sha256 فقط في قاعدة البيانات.
 * يبطل أي جلسة سابقة يحملها المتصفح نفسه (جهاز مشترك) قبل تسليم الجديدة.
 */
export async function createSession(
  input: {
    user: Pick<User, "id" | "role" | "disabledAt">;
    kind: SessionKind;
    req: RequestLike;
    res: ResponseLike;
  },
  deps: SessionDeps = {}
): Promise<{ expiresAt: Date }> {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  if (input.kind !== sessionKindForAccount(input.user.role))
    throw new Error("Session kind does not match the account kind");
  if (isDisabled(input.user)) throw new Error("Disabled accounts cannot open a session");
  const previous = sessionIdFromRequest(input.req);
  if (previous) await store.revokeSession(previous, now);
  const lifetime = sessionLifetimeMs(input.kind, deps.config);
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + lifetime);
  const userAgent =
    typeof input.req.headers["user-agent"] === "string"
      ? input.req.headers["user-agent"].slice(0, 255)
      : null;
  await store.insertSession({
    id: sha256Hex(token),
    userId: input.user.id,
    kind: input.kind,
    createdAt: now,
    expiresAt,
    lastSeenAt: now,
    revokedAt: null,
    userAgent,
  });
  await store.updateUser(input.user.id, { lastSignedIn: now });
  input.res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(input.req), maxAge: lifetime });
  return { expiresAt };
}

/** يتحقق من الجلسة ويعيد المستخدم الآمن بأدواره، أو يرمي عند غيابها أو انتهائها أو إبطالها أو تعطيل الحساب أو عدم توافقها مع نوعه. */
export async function authenticateSession(
  req: RequestLike,
  deps: Omit<SessionDeps, "config"> & { idleConfig?: IdleConfig } = {}
): Promise<SessionUser> {
  const store = deps.store ?? drizzleAuthStore;
  const now = deps.now ?? new Date();
  const id = sessionIdFromRequest(req);
  if (!id) throw ForbiddenError("Missing session cookie");
  const found = await store.findSessionWithUser(id);
  if (!found) throw ForbiddenError("Unknown session");
  const { session, user } = found;
  if (session.revokedAt) throw ForbiddenError("Session revoked");
  if (session.expiresAt.getTime() <= now.getTime()) throw ForbiddenError("Session expired");
  if (
    now.getTime() - session.lastSeenAt.getTime() >
    sessionIdleLimitMs(session.kind, deps.idleConfig)
  )
    throw ForbiddenError("Session idle");
  // جلسة متقدم لا تصلح بعد تحويل صاحبها إلى موظف (ولا العكس): الموظف يدخل بكلمة مرور وTOTP فقط.
  if (session.kind !== sessionKindForAccount(user.role))
    throw ForbiddenError("Session kind does not match account kind");
  if (isDisabled(user)) throw ForbiddenError("Account disabled");
  if (session.kind === "staff" && user.mustChangePassword)
    throw ForbiddenError("Password change required");
  // الأدوار تُقرأ في كل طلب، فيسري سحب الدور فورًا حتى قبل إبطال الجلسات.
  const roles = await loadAccountRoles(store, user);
  if (!roles) throw ForbiddenError("Staff account has no valid role set");
  if (now.getTime() - session.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
    await store
      .touchSession(id, now)
      .catch(error =>
        console.warn("[Auth] Failed to update session lastSeenAt", safeErrorText(error))
      );
  }
  return toSessionUser(user, roles);
}

/** خروج: يبطل الجلسة في الخادم (إن وُجدت) ويمسح الكوكي دائمًا. */
export async function endSession(
  req: RequestLike,
  res: ResponseLike,
  deps: Omit<SessionDeps, "config"> = {}
): Promise<void> {
  const store = deps.store ?? drizzleAuthStore;
  const id = sessionIdFromRequest(req);
  try {
    if (id) await store.revokeSession(id, deps.now ?? new Date());
  } finally {
    // بلا maxAge: يضبط Express تاريخ انتهاء في الماضي (Express 5 يتجاهل maxAge هنا ويحذر منه في 4).
    res.clearCookie(COOKIE_NAME, getSessionCookieOptions(req));
  }
}

export async function revokeAllUserSessions(
  userId: number,
  deps: Omit<SessionDeps, "config"> & { exceptId?: string | null } = {}
): Promise<number> {
  return (deps.store ?? drizzleAuthStore).revokeUserSessions(
    userId,
    deps.now ?? new Date(),
    deps.exceptId ?? null
  );
}
