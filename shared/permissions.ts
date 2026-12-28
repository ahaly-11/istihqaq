/**
 * الأطراف والصلاحيات.
 * الدور مجموعة صلاحيات (ROLE_PERMISSIONS)، والصلاحية هي ما تشترطه إجراءات الخادم (permissionProcedure) وبطاقات الانتقال
 * في shared/workflow/transitions.ts. لا يُفحص أي إذن بمقارنة users.role بقيمة، بل بالصلاحيات المشتقة من الأدوار هنا.
 * المصدر الوحيد لربط الأدوار بالصلاحيات، يستخدمه الخادم (السلطة) والواجهة (للإظهار فقط).
 * يجوز للشخص حمل أكثر من دور، وقيود فصل الواجبات (server/domain/separationOfDuties.ts) تُفرض على مستوى كل إجراء في الخادم.
 * كل الصلاحيات المعرّفة هنا مقبولة في إجراء واحد على الأقل: ومنها appeal.* (الاعتراضات) وcommittee.vote (التصويت الفردي في الجولات).
 */

export const STAFF_ROLES = [
  "proxy_applicant",
  "researcher",
  "committee_member",
  "committee_chair",
  "approval_authority",
  "finance",
  "policy_officer",
  "auditor",
  "system_admin",
] as const;
export const ROLES = ["applicant", ...STAFF_ROLES] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];
export type Role = (typeof ROLES)[number];
/** نوع الحساب في users.role: المتقدم بلا صفوف أدوار (دوره ضمني)، والموظف يحمل دورًا واحدًا على الأقل في user_roles. */
export const ACCOUNT_KINDS = ["applicant", "staff"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const PERMISSIONS = [
  "application.submit",
  "application.read.own",
  "application.submitOnBehalf",
  "application.read.submitted",
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
  "application.read.approvedBenefits",
  "casework.verify",
  "casework.recommend",
  "committee.vote",
  "decision.record",
  "decision.reopen",
  "benefit.read",
  "benefit.propose",
  "benefit.review",
  "benefit.approve",
  "policy.read",
  "policy.edit",
  "policy.publish",
  "supportType.manage",
  "dictionary.manage",
  // مصطلحات المؤسسة (تسميات الأدوار واسم اللجنة؛ ولا تسمية للتصويت). تُمنح لمسؤول السياسة افتراضيًا، ويمكن تغيير ذلك في ROLE_PERMISSIONS.
  "organization.manage",
  "governance.read",
  "governance.approve",
  // تحرير بنود سجل القرارات المؤسسية؛ الحسم بـ governance.approve.
  "decisionRegister.edit",
  // إدارة الجولة منفصلة عن تسجيل القرار، وإدارة العضوية منفصلة عن users.manage (ضابط ثانٍ مستقل عن مدير الحسابات).
  // appeal.file لتقديم الاعتراض ومتابعته، وappeal.review لمراجعته والفصل فيه (server/routers/appeals.ts).
  "committee.session.manage",
  "committee.membership.manage",
  "appeal.file",
  "appeal.review",
  "audit.read",
  "analytics.read",
  "users.read",
  "users.manage",
  "demo.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  applicant: ["application.submit", "application.read.own", "appeal.file"],
  // appeal.file للمدخل بالنيابة مقيّد بالتصرف الآمن: اعتراض عن طلب أدخله هو فقط، بإشعار إلزامي للمستفيد وfiledOnBehalf=1.
  proxy_applicant: ["application.submitOnBehalf", "application.read.submitted", "appeal.file"],
  researcher: [
    "application.read.casework",
    "casework.verify",
    "casework.recommend",
    "benefit.propose",
    "benefit.read",
    "policy.read",
  ],
  // committee.vote للتصويت الفردي في جولات اللجنة (إجراءات committee.castVote وcommittee.disclose).
  committee_member: ["application.read.committee", "committee.vote", "benefit.read", "policy.read"],
  // committee.session.manage من الدور، لكن إدارة جولة بعينها تشترط عضوية رئاسة سارية في لجنتها (القاعدة 12).
  committee_chair: [
    "application.read.committee",
    "committee.vote",
    "committee.session.manage",
    "decision.record",
    "benefit.review",
    "benefit.read",
    "policy.read",
    "analytics.read",
  ],
  approval_authority: [
    "application.read.all",
    "benefit.read",
    "benefit.approve",
    "decision.reopen",
    "committee.membership.manage",
    "appeal.review",
    "policy.read",
    "policy.publish",
    "governance.read",
    "governance.approve",
    "analytics.read",
  ],
  finance: ["application.read.approvedBenefits", "benefit.read"],
  policy_officer: [
    "policy.read",
    "policy.edit",
    "supportType.manage",
    "dictionary.manage",
    "organization.manage",
    "decisionRegister.edit",
    "analytics.read",
  ],
  auditor: [
    "application.read.all",
    "benefit.read",
    "policy.read",
    "governance.read",
    "audit.read",
    "analytics.read",
  ],
  // مدير النظام يدير الحسابات تقنيًا ولا يطّلع على بيانات الطلبات.
  system_admin: ["users.read", "users.manage", "demo.manage"],
};

export const ROLE_LABELS_AR: Readonly<Record<Role, string>> = {
  applicant: "المتقدم",
  proxy_applicant: "مدخل الطلب بالنيابة",
  researcher: "الباحث (دارس الحالة)",
  committee_member: "عضو اللجنة",
  committee_chair: "رئيس اللجنة",
  approval_authority: "صاحب الاعتماد",
  finance: "المالية",
  policy_officer: "مسؤول السياسة",
  auditor: "المدقق",
  system_admin: "مدير النظام",
};

export const PERMISSION_LABELS_AR: Readonly<Record<Permission, string>> = {
  "application.submit": "تقديم طلب",
  "application.read.own": "قراءة طلباته",
  "application.submitOnBehalf": "تقديم طلب بالنيابة عن مستفيد",
  "application.read.submitted": "قراءة الطلبات التي أدخلها بالنيابة",
  "application.read.casework": "قراءة طلبات الدراسة",
  "application.read.committee": "قراءة طلبات اللجنة",
  "application.read.all": "قراءة كل الطلبات",
  "application.read.approvedBenefits": "قراءة المنافع المعتمدة",
  "casework.verify": "التحقق من المستندات والأدلة والحقائق",
  "casework.recommend": "التوصية وإدارة مهام الدراسة",
  "committee.vote": "التصويت في اللجنة",
  "decision.record": "تسجيل قرار اللجنة",
  "decision.reopen": "إعادة فتح القرار",
  "benefit.read": "قراءة المنفعة",
  "benefit.propose": "اقتراح مبلغ المنفعة",
  "benefit.review": "مراجعة اقتراح المنفعة",
  "benefit.approve": "اعتماد المنفعة",
  "policy.read": "قراءة السياسات",
  "policy.edit": "تحرير مسودات السياسات وقواعد المنفعة",
  "policy.publish": "اعتماد نشر السياسة",
  "supportType.manage": "إدارة أنواع الدعم",
  "dictionary.manage": "إدارة قاموس المفاهيم",
  "organization.manage": "إدارة مصطلحات المؤسسة",
  "governance.read": "قراءة سجلات الحوكمة",
  "governance.approve": "اعتمادات الحوكمة",
  "decisionRegister.edit": "تحرير بنود سجل القرارات المؤسسية",
  "committee.session.manage": "إدارة جولة التصويت (الفتح والإغلاق والترجيح والإعادة للدراسة)",
  "committee.membership.manage": "منح عضوية اللجنة وإنهاؤها",
  "appeal.file": "تقديم اعتراض على القرار",
  "appeal.review": "مراجعة الاعتراض والفصل فيه",
  "audit.read": "قراءة سجل التدقيق",
  "analytics.read": "عرض المؤشرات",
  "users.read": "عرض حسابات الموظفين",
  "users.manage": "إدارة حسابات الموظفين وأدوارها",
  "demo.manage": "تجهيز حسابات التجربة",
};

const roleSet: ReadonlySet<string> = new Set(ROLES);
const staffRoleSet: ReadonlySet<string> = new Set(STAFF_ROLES);

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && roleSet.has(value);
export const isStaffRole = (value: unknown): value is StaffRole =>
  typeof value === "string" && staffRoleSet.has(value);

/** اتحاد صلاحيات الأدوار المعروفة؛ الدور غير المعروف لا يمنح شيئًا. */
export function permissionsForRoles(roles: readonly string[] | null | undefined): Set<Permission> {
  const result = new Set<Permission>();
  for (const role of roles ?? [])
    if (isRole(role)) for (const permission of ROLE_PERMISSIONS[role]) result.add(permission);
  return result;
}

export type PermissionSubject = { roles?: readonly string[] | null } | null | undefined;

export function hasPermission(user: PermissionSubject, permission: Permission): boolean {
  return Boolean(user) && permissionsForRoles(user!.roles).has(permission);
}

/** من يرى طابور «الطلبات» (تبويب لوحة السياسات ورابط القائمة معًا): الدارس واللجنة والاطلاع الكامل؛ مصدر واحد للواجهة. */
export const REQUEST_READ_PERMISSIONS = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
] as const satisfies readonly Permission[];

export function hasAnyPermission(
  user: PermissionSubject,
  permissions: readonly Permission[]
): boolean {
  if (!user) return false;
  const granted = permissionsForRoles(user.roles);
  return permissions.some(permission => granted.has(permission));
}

/**
 * يتحقق من مجموعة أدوار حساب واحد، ويعيد سبب الرفض بالعربية أو null:
 * لا مجموعة فارغة، ولا دور غير معروف، ولا يُجمع المدقق مع أي دور (استقلاله)، ولا يُخلط المتقدم بأدوار الموظفين.
 */
export function roleSetError(roles: readonly string[] | null | undefined): string | null {
  const list = Array.from(new Set(roles ?? []));
  if (list.length === 0) return "اختر دورًا واحدًا على الأقل.";
  const unknown = list.filter(role => !isRole(role));
  if (unknown.length) return `دور غير معروف: ${unknown.join("، ")}.`;
  if (list.includes("applicant") && list.length > 1)
    return "دور المتقدم لا يُجمع مع أدوار الموظفين؛ حساب المتقدم منفصل عن حساب الموظف.";
  if (list.includes("auditor") && list.length > 1)
    return "دور المدقق لا يُجمع مع أي دور آخر حفاظًا على استقلاله.";
  return null;
}

/** مثل roleSetError، ويشترط أن تكون كل الأدوار أدوار موظفين (لحسابات الموظفين في user_roles). */
export function staffRoleSetError(roles: readonly string[] | null | undefined): string | null {
  const problem = roleSetError(roles);
  if (problem) return problem;
  return (roles ?? []).every(isStaffRole) ? null : "حساب الموظف يحمل أدوار موظفين فقط.";
}

/**
 * الدور الذي منح الصلاحية المستعملة (application_events.actorRole): أول دور بحسب ترتيب ROLES يملك إحدى الصلاحيات
 * أو null إن لم يملكها أي دور من أدوار المستخدم.
 */
export function roleForPermission(
  roles: readonly string[] | null | undefined,
  permissions: Permission | readonly Permission[]
): Role | null {
  const wanted = typeof permissions === "string" ? [permissions] : permissions;
  const held = new Set((roles ?? []).filter(isRole));
  return (
    ROLES.find(
      role =>
        held.has(role) && wanted.some(permission => ROLE_PERMISSIONS[role].includes(permission))
    ) ?? null
  );
}

/** ترتيب ثابت للعرض والتخزين، بلا تكرار. */
export function sortRoles<T extends Role>(roles: readonly T[]): T[] {
  return Array.from(new Set(roles)).sort((a, b) => ROLES.indexOf(a) - ROLES.indexOf(b));
}

/**
 * القاعدة 6: الأدوار التي يجوز لمدير النظام وحده إعادة تسجيل تطبيق المصادقة (TOTP) لأصحابها من داخل المنصة.
 * غيرها يطّلع على الطلبات أو يقرر أو يعتمد أو يدقق أو يدير الحسابات، فإعادة TOTP مع كلمة مرور مؤقتة تعود للمدير
 * تمكّنه من الدخول باسم صاحب الحساب؛ يتولاها مشغّل الخادم بأداة create-staff-user.
 */
export const SOLE_ADMIN_TOTP_RESET_ROLES: readonly StaffRole[] = ["proxy_applicant"];

/**
 * صلاحيات تجعل الدور «حساسًا» (يصدر إشعار sensitive_role_granted عند منحه)، أي يطّلع على الطلبات أو يقرر أو يعتمد أو ينشر
 * أو يدقق أو يدير الحسابات. الحساسية تُحسب من ROLE_PERMISSIONS لا من قائمة أدوار ثابتة، فتشمل الباحث وعضو اللجنة والمالية.
 */
export const SENSITIVE_PERMISSIONS: readonly Permission[] = [
  "application.read.all",
  "application.read.casework",
  "application.read.committee",
  "application.read.approvedBenefits",
  "benefit.approve",
  "decision.record",
  "policy.publish",
  "governance.approve",
  "users.manage",
  "audit.read",
];
export const isSensitiveRole = (role: string): boolean =>
  isRole(role) &&
  ROLE_PERMISSIONS[role].some(permission => SENSITIVE_PERMISSIONS.includes(permission));
/** الأدوار الحساسة التي أُضيفت بين قبل وبعد (بترتيب ROLES، بلا تكرار). */
export function sensitiveRolesAdded(
  before: readonly string[] | null | undefined,
  after: readonly string[] | null | undefined
): Role[] {
  const had = new Set(before ?? []);
  return ROLES.filter(
    role => (after ?? []).includes(role) && !had.has(role) && isSensitiveRole(role)
  );
}
export const soleAdminMayResetTotp = (roles: readonly string[]): boolean =>
  roles.every(role => (SOLE_ADMIN_TOTP_RESET_ROLES as readonly string[]).includes(role));
