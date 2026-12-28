import { LOGIN_PATH } from "@shared/const";
import { type PermissionSubject, hasAnyPermission, hasPermission } from "@shared/permissions";

export { COOKIE_NAME, LOGIN_PATH } from "@shared/const";

const PLACEHOLDER_ORIGIN = "https://same-origin.invalid";

/**
 * يقبل وجهة ما بعد الدخول إذا كانت مسارًا نسبيًا داخل الموقع نفسه فقط، وإلا يعيد fallback.
 * يرفض الروابط المطلقة و//host و/\host وأي شرطة خلفية أو محرف تحكم، وصفحة الدخول نفسها (منعًا للحلقة).
 * يُفحص المسار بعد التطبيع أيضًا: "/.//host" و"/..//host" و"/%2e//host" تصير "//host" فتُرفض.
 */
export function safeNextPath(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(raw))
    return fallback;
  try {
    const url = new URL(raw, PLACEHOLDER_ORIGIN);
    if (
      url.origin !== PLACEHOLDER_ORIGIN ||
      url.pathname === LOGIN_PATH ||
      url.pathname.startsWith("/api/")
    )
      return fallback;
    if (url.pathname.startsWith("//") || url.pathname.startsWith("/\\")) return fallback;
    const normalized = `${url.pathname}${url.search}${url.hash}`;
    // الناتج المطبع نفسه يجب أن يبقى داخل الأصل نفسه إذا فُسّر من جديد.
    if (new URL(normalized, PLACEHOLDER_ORIGIN).origin !== PLACEHOLDER_ORIGIN) return fallback;
    return normalized;
  } catch {
    return fallback;
  }
}

/**
 * الصفحة الافتراضية بعد الدخول حسب صلاحيات المستخدم (لا حسب اسم الدور). الترتيب من مهمة العمل الأساسية:
 * السياسة والاعتماد ثم الدراسة ثم اللجنة ثم الإدخال بالنيابة ثم المالية ثم التدقيق ثم إدارة الحسابات ثم المتقدم.
 * الخادم يبقى السلطة على كل إجراء؛ هذا توجيه فقط.
 */
export function homePathFor(user: PermissionSubject): string {
  if (!user) return "/";
  if (hasAnyPermission(user, ["policy.edit", "policy.publish", "governance.approve"]))
    return "/admin";
  if (hasPermission(user, "application.read.casework")) return "/casework";
  if (hasPermission(user, "application.read.committee")) return "/committee";
  if (hasPermission(user, "application.submitOnBehalf")) return "/proxy";
  if (hasPermission(user, "application.read.approvedBenefits")) return "/finance";
  if (hasPermission(user, "audit.read")) return "/audit";
  if (hasPermission(user, "users.manage")) return "/admin/users";
  if (hasPermission(user, "application.read.own")) return "/my-applications";
  return "/";
}

/** مسارات الموظفين: فتح صفحة الدخول بـ next إلى أحدها يختار تبويب الموظف تلقائيًا. */
export const STAFF_PATH_PREFIXES = [
  "/admin",
  "/casework",
  "/committee",
  "/proxy",
  "/finance",
  "/audit",
] as const;

export function isStaffPath(path: string): boolean {
  return STAFF_PATH_PREFIXES.some(
    prefix =>
      path === prefix ||
      path.startsWith(`${prefix}/`) ||
      path.startsWith(`${prefix}?`) ||
      path.startsWith(`${prefix}#`)
  );
}

export function loginPathFor(next: unknown): string {
  const target = safeNextPath(next, "");
  return target ? `${LOGIN_PATH}?next=${encodeURIComponent(target)}` : LOGIN_PATH;
}

// يفتح صفحة الدخول الذاتية ويعيد المستخدم بعدها إلى الصفحة الحالية (أو إلى next إن مُرر).
// استدعِها من معالج حدث أو effect عند الحاجة للانتقال فعلًا، لا أثناء الرسم.
export const startLogin = (next?: unknown) => {
  if (typeof window === "undefined") return;
  if (window.location.pathname === LOGIN_PATH) return;
  const current =
    typeof next === "string"
      ? next
      : `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.assign(loginPathFor(current));
};
