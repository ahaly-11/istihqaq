import {
  PERMISSIONS,
  PERMISSION_LABELS_AR,
  ROLES,
  ROLE_LABELS_AR,
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
  STAFF_ROLES,
  hasAnyPermission,
  hasPermission,
  isStaffRole,
  permissionsForRoles,
  roleForPermission,
  roleSetError,
  sortRoles,
  staffRoleSetError,
} from "@shared/permissions";
import { describe, expect, it } from "vitest";
import { userRoles, users } from "../../drizzle/schema";

// ملف الصلاحيات في shared/permissions.ts؛ يعيش اختباره هنا لأن vitest يجمع اختبارات server وclient فقط.

/** مصفوفة الصلاحيات المعتمدة كما هي في العقد، لتفشل أي إضافة أو حذف غير مقصود. */
const EXPECTED: Record<Role, Permission[]> = {
  applicant: ["application.submit", "application.read.own", "appeal.file"],
  proxy_applicant: ["application.submitOnBehalf", "application.read.submitted", "appeal.file"],
  researcher: [
    "application.read.casework",
    "casework.verify",
    "casework.recommend",
    "benefit.propose",
    "benefit.read",
    "policy.read",
  ],
  committee_member: ["application.read.committee", "committee.vote", "benefit.read", "policy.read"],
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
  system_admin: ["users.read", "users.manage", "demo.manage"],
};

describe("الأدوار والصلاحيات (المصدر الوحيد)", () => {
  it("عشرة أدوار: المتقدم وتسعة أدوار موظفين، ولكل دور وصلاحية تسمية عربية", () => {
    expect(ROLES).toHaveLength(10);
    expect(STAFF_ROLES).toEqual(ROLES.filter(role => role !== "applicant"));
    for (const role of ROLES) expect(ROLE_LABELS_AR[role]).toMatch(/[؀-ۿ]/);
    for (const permission of PERMISSIONS) expect(PERMISSION_LABELS_AR[permission]).toMatch(/[؀-ۿ]/);
    expect(ROLE_LABELS_AR.researcher).toContain("الباحث");
    expect(ROLE_LABELS_AR.approval_authority).toBe("صاحب الاعتماد");
  });

  it("مصفوفة الدور × الصلاحية مطابقة للعقد المعتمد تمامًا", () => {
    for (const role of ROLES)
      expect([...ROLE_PERMISSIONS[role]].sort()).toEqual([...EXPECTED[role]].sort());
    // كل صلاحية معرّفة يحملها دور واحد على الأقل، ولا صلاحية خارج القائمة.
    const used = Array.from(new Set(ROLES.flatMap(role => ROLE_PERMISSIONS[role])));
    expect(used.sort()).toEqual([...PERMISSIONS].sort());
  });

  it("مدير النظام لا يصل إلى أي بيانات طلبات أو قرارات أو منافع (privacy-and-retention)", () => {
    const admin = permissionsForRoles(["system_admin"]);
    for (const permission of PERMISSIONS) {
      if (
        /^(application|casework|committee|decision|benefit|policy|governance|audit|analytics)\./.test(
          permission
        )
      )
        expect(admin.has(permission)).toBe(false);
    }
  });

  it("المدقق قراءة فقط، والمالية تقرأ المنافع المعتمدة فقط", () => {
    const writes: Permission[] = [
      "application.submit",
      "application.submitOnBehalf",
      "casework.verify",
      "casework.recommend",
      "committee.vote",
      "committee.session.manage",
      "committee.membership.manage",
      "appeal.file",
      "appeal.review",
      "organization.manage",
      "decision.record",
      "decision.reopen",
      "benefit.propose",
      "benefit.review",
      "benefit.approve",
      "policy.edit",
      "policy.publish",
      "supportType.manage",
      "dictionary.manage",
      "governance.approve",
      "decisionRegister.edit",
      "users.manage",
      "demo.manage",
    ];
    for (const role of ["auditor", "finance"] as const)
      for (const permission of writes)
        expect(hasPermission({ roles: [role] }, permission)).toBe(false);
    expect(Array.from(permissionsForRoles(["finance"])).sort()).toEqual([
      "application.read.approvedBenefits",
      "benefit.read",
    ]);
  });

  it("مسؤول السياسة يحرر بنود سجل القرارات ولا يحسمها، وصاحب الاعتماد يحسم ولا يحرر", () => {
    expect(hasPermission({ roles: ["policy_officer"] }, "decisionRegister.edit")).toBe(true);
    expect(hasPermission({ roles: ["policy_officer"] }, "governance.approve")).toBe(false);
    expect(hasPermission({ roles: ["approval_authority"] }, "governance.approve")).toBe(true);
    expect(hasPermission({ roles: ["approval_authority"] }, "decisionRegister.edit")).toBe(false);
    expect(PERMISSIONS).toHaveLength(35);
  });

  it("إدارة الجولة للرئيس منفصلة عن القرار، وإدارة العضوية لصاحب الاعتماد منفصلة عن إدارة الحسابات، وappeal.* محجوزة", () => {
    expect(hasPermission({ roles: ["committee_chair"] }, "committee.session.manage")).toBe(true);
    expect(hasPermission({ roles: ["committee_member"] }, "committee.session.manage")).toBe(false);
    expect(hasPermission({ roles: ["approval_authority"] }, "committee.membership.manage")).toBe(
      true
    );
    expect(hasPermission({ roles: ["system_admin"] }, "committee.membership.manage")).toBe(false);
    expect(hasPermission({ roles: ["committee_chair"] }, "committee.membership.manage")).toBe(
      false
    );
    expect(hasPermission({ roles: ["applicant"] }, "appeal.file")).toBe(true);
    expect(hasPermission({ roles: ["proxy_applicant"] }, "appeal.file")).toBe(true);
    expect(hasPermission({ roles: ["approval_authority"] }, "appeal.review")).toBe(true);
    expect(hasPermission({ roles: ["committee_chair"] }, "appeal.review")).toBe(false);
    expect(roleForPermission(["applicant"], "appeal.file")).toBe("applicant");
  });

  it("roleForPermission يعيد أول دور بترتيب ROLES يملك الصلاحية، أو null", () => {
    expect(roleForPermission(["committee_chair", "researcher"], "casework.verify")).toBe(
      "researcher"
    );
    expect(roleForPermission(["committee_chair", "approval_authority"], ["benefit.read"])).toBe(
      "committee_chair"
    );
    expect(roleForPermission(["policy_officer"], "governance.approve")).toBeNull();
    expect(roleForPermission(["دور مجهول"], "policy.read")).toBeNull();
  });

  it("فصل التحرير عن النشر: مسؤول السياسة يحرر ولا ينشر، وصاحب الاعتماد ينشر ولا يحرر", () => {
    expect(hasPermission({ roles: ["policy_officer"] }, "policy.edit")).toBe(true);
    expect(hasPermission({ roles: ["policy_officer"] }, "policy.publish")).toBe(false);
    expect(hasPermission({ roles: ["approval_authority"] }, "policy.publish")).toBe(true);
    expect(hasPermission({ roles: ["approval_authority"] }, "policy.edit")).toBe(false);
  });
});

describe("فحص الصلاحية", () => {
  it("permissionsForRoles تجمع صلاحيات الأدوار وتهمل الأدوار المجهولة والقيم الفارغة", () => {
    const set = permissionsForRoles(["researcher", "committee_member", "superuser", "admin"]);
    expect(set.has("casework.verify")).toBe(true);
    expect(set.has("application.read.committee")).toBe(true);
    expect(set.has("users.manage")).toBe(false);
    expect(permissionsForRoles(null).size).toBe(0);
    expect(permissionsForRoles(undefined).size).toBe(0);
    // الأسماء القديمة لا تمنح شيئًا بعد الترحيل.
    expect(permissionsForRoles(["admin", "case_worker"]).size).toBe(0);
  });

  it("hasPermission وhasAnyPermission ترفضان الزائر والمستخدم بلا أدوار", () => {
    expect(hasPermission(null, "application.read.own")).toBe(false);
    expect(hasPermission(undefined, "application.read.own")).toBe(false);
    expect(hasPermission({}, "application.read.own")).toBe(false);
    expect(hasPermission({ roles: [] }, "application.read.own")).toBe(false);
    expect(hasPermission({ roles: ["applicant"] }, "application.read.own")).toBe(true);
    expect(hasAnyPermission(null, ["application.read.own"])).toBe(false);
    expect(hasAnyPermission({ roles: ["finance"] }, [])).toBe(false);
    expect(hasAnyPermission({ roles: ["finance"] }, ["casework.verify", "benefit.read"])).toBe(
      true
    );
    expect(hasAnyPermission({ roles: ["finance"] }, ["casework.verify", "decision.record"])).toBe(
      false
    );
  });

  it("الشخص الواحد قد يحمل أكثر من دور فتجتمع صلاحياته", () => {
    const user = { roles: ["researcher", "committee_chair"] };
    expect(hasPermission(user, "casework.verify")).toBe(true);
    expect(hasPermission(user, "decision.record")).toBe(true);
    expect(hasPermission(user, "benefit.approve")).toBe(false);
  });
});

describe("صحة مجموعة الأدوار (roleSetError)", () => {
  it("ترفض المجموعة الفارغة والأدوار المجهولة برسائل عربية", () => {
    expect(roleSetError([])).toMatch(/دورًا واحدًا على الأقل/);
    expect(roleSetError(null)).toMatch(/دورًا واحدًا/);
    expect(roleSetError(["researcher", "admin"])).toMatch(/غير معروف: admin/);
    expect(roleSetError(["case_worker"])).toMatch(/غير معروف/);
  });

  it("المدقق لا يُجمع مع أي دور آخر، ويُقبل وحده", () => {
    expect(roleSetError(["auditor"])).toBeNull();
    for (const other of ROLES.filter(role => role !== "auditor"))
      expect(roleSetError(["auditor", other])).toMatch(/المدقق|المتقدم/);
    expect(roleSetError(["auditor", "auditor"])).toBeNull();
  });

  it("المتقدم لا يُخلط بأدوار الموظفين، ويُقبل وحده", () => {
    expect(roleSetError(["applicant"])).toBeNull();
    expect(roleSetError(["applicant", "researcher"])).toMatch(/المتقدم/);
    expect(roleSetError(["proxy_applicant", "applicant"])).toMatch(/المتقدم/);
  });

  it("تقبل الجمع المشروع بين الأدوار التشغيلية", () => {
    expect(
      roleSetError(["system_admin", "policy_officer", "approval_authority", "committee_chair"])
    ).toBeNull();
    expect(roleSetError(["researcher", "committee_member", "proxy_applicant"])).toBeNull();
  });

  it("staffRoleSetError تشترط أدوار موظفين فقط", () => {
    expect(staffRoleSetError(["applicant"])).toMatch(/أدوار موظفين/);
    expect(staffRoleSetError(["finance"])).toBeNull();
    expect(staffRoleSetError([])).toMatch(/دورًا واحدًا/);
    expect(isStaffRole("applicant")).toBe(false);
    expect(isStaffRole("finance")).toBe(true);
    expect(isStaffRole(42)).toBe(false);
  });

  it("sortRoles ترتب بترتيب ثابت بلا تكرار", () => {
    expect(sortRoles(["system_admin", "researcher", "system_admin"])).toEqual([
      "researcher",
      "system_admin",
    ]);
  });
});

describe("المخطط يستخدم القائمة نفسها", () => {
  it("users.role نوع حساب فقط، وuser_roles يقبل أدوار الموظفين التسعة", () => {
    expect(users.role.enumValues).toEqual(["applicant", "staff"]);
    expect(userRoles.role.enumValues).toEqual([...STAFF_ROLES]);
  });
});
