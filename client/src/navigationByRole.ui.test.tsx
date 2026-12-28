/**
 * اختبار قبول للواجهة: يُرسم DashboardLayout لكل دور ويُقارن ما يظهر فعلًا في القائمة
 * بجدول متوقع مضمن هنا. الواجهة تُخفي فقط، والخادم هو السلطة؛ لكن لا يرى أحد رابطًا
 * ينتهي برفض صلاحية، ولا يغيب عن أحد رابط عمله.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLES, type Role } from "@shared/permissions";

const auth = vi.hoisted(() => ({ roles: ["applicant"] as string[], signedIn: true }));
const demo = vi.hoisted(() => ({ enabled: false }));
const mobile = vi.hoisted(() => ({ value: false }));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    auth: {
      demoSignIn: {
        useMutation: () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
          error: null,
        }),
      },
      demoOptions: {
        useQuery: () => ({
          data: {
            enabled: demo.enabled,
            primaryReady: demo.enabled,
            secondReady: false,
            caseWorkerReady: false,
          },
          isLoading: false,
          error: null,
        }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: auth.signedIn,
    loading: false,
    user: auth.signedIn
      ? {
          id: 1,
          role: auth.roles.includes("applicant") ? "applicant" : "staff",
          roles: auth.roles,
          name: "مستخدم الاختبار",
        }
      : null,
    refresh: vi.fn(),
    logout: vi.fn(),
  }),
}));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile.value }));

import DashboardLayout, {
  isMenuItemActive,
  menuItemForLocation,
} from "@/components/DashboardLayout";
import { PageShell } from "@/pages/UsersManagement";

const POLICY = ["لوحة السياسات", "المعايير", "التقارير"];
const STAFF_COMMON: string[] = [];

/** ما يجب أن يظهر لكل دور منفردًا، بترتيب القائمة. مشتق من مصفوفة العقد لا من الكود. */
const EXPECTED_NAV: Record<Role, string[]> = {
  applicant: ["طلباتي"],
  proxy_applicant: ["التقديم بالنيابة", ...STAFF_COMMON],
  researcher: [
    ...POLICY,
    "الطلبات",
    "دراسة الحالة",
    "سجل القرارات",
    "قاموس المفاهيم",
    ...STAFF_COMMON,
  ],
  // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
  committee_member: [
    ...POLICY,
    "الطلبات",
    "طلبات اللجنة",
    "سجل القرارات",
    "قاموس المفاهيم",
    ...STAFF_COMMON,
  ],
  // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
  committee_chair: [
    ...POLICY,
    "الطلبات",
    "طلبات اللجنة",
    "مؤشرات الطلبات",
    "سجل القرارات",
    "قاموس المفاهيم",
    ...STAFF_COMMON,
  ],
  // عضويات اللجنة (committee.membership.manage) والتفويضات (governance.approve) لصاحب الاعتماد وحده.
  // «الاعتراضات» لـ appeal.review (صاحب الاعتماد وحده)، و«تصعيدات الأحكام» لـ policy.edit (مسؤول السياسة وحده).
  // «ابدأ هنا» أول القائمة لمن يجهّز المنصة.
  approval_authority: [
    "ابدأ هنا",
    ...POLICY,
    "الطلبات",
    "مؤشرات الطلبات",
    "سجل القرارات",
    "قاموس المفاهيم",
    "عضويات اللجنة",
    "التفويضات",
    "الاعتراضات",
    ...STAFF_COMMON,
  ],
  finance: ["المنافع المعتمدة", ...STAFF_COMMON],
  policy_officer: [
    "ابدأ هنا",
    ...POLICY,
    "مؤشرات الطلبات",
    "سجل القرارات",
    "قاموس المفاهيم",
    "إعدادات الجهة",
    "تصعيدات الأحكام",
    ...STAFF_COMMON,
  ], // organization.manage لمسؤول السياسة
  auditor: [
    ...POLICY,
    "الطلبات",
    "مؤشرات الطلبات",
    "سجل القرارات",
    "قاموس المفاهيم",
    "سجل التدقيق والحوكمة",
    ...STAFF_COMMON,
  ],
  // مدير النظام بلا أي رابط لبيانات الطلبات أو السياسات أو المؤشرات أو التدقيق.
  system_admin: ["ابدأ هنا", "المستخدمون والصلاحيات", ...STAFF_COMMON],
};

/** كل رابط عمل ومساره: النقر عليه يفتح صفحة العمل الصحيحة. */
const NAV_PATHS: Record<string, string> = {
  "ابدأ هنا": "/admin/start",
  "لوحة السياسات": "/admin",
  المعايير: "/admin?tab=criteria",
  التقارير: "/admin?tab=reports",
  الطلبات: "/admin?tab=requests",
  "دراسة الحالة": "/casework",
  // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
  "طلبات اللجنة": "/committee",
  "التقديم بالنيابة": "/proxy",
  "المنافع المعتمدة": "/finance",
  "مؤشرات الطلبات": "/admin/analytics",
  "سجل القرارات": "/admin/decisions",
  "قاموس المفاهيم": "/admin/dictionary",
  "إعدادات الجهة": "/admin/organization",
  "عضويات اللجنة": "/admin/committee",
  التفويضات: "/admin/delegations",
  الاعتراضات: "/appeals",
  "تصعيدات الأحكام": "/admin/escalations",
  "سجل التدقيق والحوكمة": "/audit",
  "المستخدمون والصلاحيات": "/admin/users",
  طلباتي: "/my-applications",
  "حسابات التجربة": "/audit",
};

/** روابط لا يجوز أن يراها إلا من يحمل الصلاحية المقابلة في العقد. */
const NEVER_FOR: Record<string, Role[]> = {
  "المستخدمون والصلاحيات": ROLES.filter(role => role !== "system_admin"),
  "سجل التدقيق والحوكمة": ROLES.filter(role => role !== "auditor"),
  "المنافع المعتمدة": ROLES.filter(role => role !== "finance"),
  "التقديم بالنيابة": ROLES.filter(role => role !== "proxy_applicant"),
  "دراسة الحالة": ROLES.filter(role => role !== "researcher"),
  طلباتي: ROLES.filter(role => role !== "applicant"),
  // «الطلبات» تطابق تبويب طلبات المراجعة (casework أو committee أو all): الدارس واللجنة وصاحب الاعتماد والمدقق فقط.
  الطلبات: ROLES.filter(
    role =>
      ![
        "approval_authority",
        "auditor",
        "researcher",
        "committee_member",
        "committee_chair",
      ].includes(role)
  ),
  // policy.read: لا يحملها المتقدم ولا مدخل الطلب بالنيابة ولا المالية ولا مدير النظام.
  "لوحة السياسات": ["applicant", "proxy_applicant", "finance", "system_admin"],
  المعايير: ["applicant", "proxy_applicant", "finance", "system_admin"],
  "قاموس المفاهيم": ["applicant", "proxy_applicant", "finance", "system_admin"],
  التقارير: ["applicant", "proxy_applicant", "finance", "system_admin"],
  "مؤشرات الطلبات": ROLES.filter(
    role => !["committee_chair", "approval_authority", "policy_officer", "auditor"].includes(role)
  ),
  // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
  "طلبات اللجنة": ROLES.filter(role => role !== "committee_member" && role !== "committee_chair"),
  // decisionRegister.list: policy.read أو governance.read.
  "سجل القرارات": ["applicant", "proxy_applicant", "finance", "system_admin"],
  // لمن يدير العضويات والتفويضات فقط؛ رئيس اللجنة لا يمنح العضوية (القاعدة 10)، ومدير النظام لا يصل.
  "عضويات اللجنة": ROLES.filter(role => role !== "approval_authority"),
  التفويضات: ROLES.filter(role => role !== "approval_authority"),
  // مراجعة الاعتراض لصاحب الاعتماد (appeal.review)، والإجابة عن تصعيد الحكم لمسؤول السياسة (policy.edit).
  الاعتراضات: ROLES.filter(role => role !== "approval_authority"),
  "تصعيدات الأحكام": ROLES.filter(role => role !== "policy_officer"),
};

function visibleNav(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]')).map(
    button => button.textContent?.trim() ?? ""
  );
}

function renderAs(roles: Role[]) {
  auth.roles = roles;
  render(
    <DashboardLayout>
      <p>محتوى الصفحة</p>
    </DashboardLayout>
  );
  return visibleNav();
}

describe("القائمة حسب الدور", () => {
  afterEach(() => {
    cleanup();
    auth.roles = ["applicant"];
    auth.signedIn = true;
    demo.enabled = false;
    mobile.value = false;
    window.history.replaceState({}, "", "/");
  });

  it.each(ROLES.map(role => ({ role, expected: EXPECTED_NAV[role] })))(
    "$role يرى روابط أدواره فقط",
    ({ role, expected }) => {
      expect(renderAs([role])).toEqual(expected);
      expect(screen.getByText("محتوى الصفحة")).toBeTruthy();
    }
  );

  it.each(Object.entries(NEVER_FOR))("«%s» لا يظهر لأي دور لا يحمل صلاحيته", (label, roles) => {
    for (const role of roles) {
      expect(renderAs([role]), `${label} ظهر لـ ${role}`).not.toContain(label);
      cleanup();
    }
  });

  it("مدير النظام يرى «حسابات التجربة» فقط حين يكون الدخول التجريبي مفعّلًا، ولا يراها غيره", () => {
    demo.enabled = true;
    expect(renderAs(["system_admin"])).toEqual([
      "ابدأ هنا",
      "حسابات التجربة",
      "المستخدمون والصلاحيات",
      ...STAFF_COMMON,
    ]);
    for (const role of ROLES.filter(r => r !== "system_admin")) {
      cleanup();
      expect(renderAs([role]), role).not.toContain("حسابات التجربة");
    }
  });

  it("المسؤول المُرحَّل (أربعة أدوار) يرى اتحاد روابطها دون تكرار، ودون دراسة الحالة أو المالية أو التدقيق الخاص بالمدقق فقط", () => {
    const nav = renderAs([
      "system_admin",
      "policy_officer",
      "approval_authority",
      "committee_chair",
    ]);
    // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
    // «ابدأ هنا» مرة واحدة أول القائمة.
    expect(nav).toEqual([
      "ابدأ هنا",
      ...POLICY,
      "الطلبات",
      "طلبات اللجنة",
      "مؤشرات الطلبات",
      "سجل القرارات",
      "قاموس المفاهيم",
      "عضويات اللجنة",
      "إعدادات الجهة",
      "التفويضات",
      "الاعتراضات",
      "تصعيدات الأحكام",
      "المستخدمون والصلاحيات",
      ...STAFF_COMMON,
    ]);
    expect(new Set(nav).size).toBe(nav.length);
  });

  it("الباحث مع مدخل الطلب بالنيابة يرى روابط الدورين معًا", () => {
    expect(renderAs(["researcher", "proxy_applicant"])).toEqual([
      ...POLICY,
      "الطلبات",
      "دراسة الحالة",
      "التقديم بالنيابة",
      "سجل القرارات",
      "قاموس المفاهيم",
      ...STAFF_COMMON,
    ]);
  });

  it("حساب بلا أدوار أو بدور غير معروف لا يرى أي رابط", () => {
    expect(renderAs([])).toEqual([]);
    cleanup();
    expect(renderAs(["admin" as Role])).toEqual([]);
    cleanup();
    expect(renderAs(["case_worker" as Role])).toEqual([]);
  });

  it("الزائر يرى بطاقة الدخول بلا أي رابط ولا محتوى", () => {
    auth.signedIn = false;
    render(
      <DashboardLayout>
        <p>محتوى الصفحة</p>
      </DashboardLayout>
    );
    expect(visibleNav()).toEqual([]);
    expect(screen.queryByText("محتوى الصفحة")).toBeNull();
    expect(screen.getByRole("button", { name: "دخول الموظفين" })).toBeTruthy();
  });

  it("كل رابط في القائمة له مسار متوقع في الاختبار", () => {
    const labels = new Set([...Object.values(EXPECTED_NAV).flat(), "حسابات التجربة"]);
    expect(Array.from(labels).filter(label => !(label in NAV_PATHS))).toEqual([]);
  });

  it.each(Object.entries(NAV_PATHS))("النقر على «%s» يفتح %s", (label, path) => {
    if (label === "حسابات التجربة") demo.enabled = true;
    const role =
      label === "حسابات التجربة"
        ? "system_admin"
        : ROLES.find(r => EXPECTED_NAV[r].includes(label))!;
    renderAs([role]);
    const button = Array.from(
      document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]')
    ).find(item => item.textContent?.trim() === label)!;
    expect(button, label).toBeTruthy();
    fireEvent.click(button);
    expect(window.location.pathname + window.location.search).toBe(path);
  });

  it("أزرار القائمة أهداف لمس 44px على الأقل، وشارات الأدوار بالعربية", () => {
    renderAs(["committee_chair"]);
    for (const button of Array.from(
      document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]')
    ))
      expect(button.className).toContain("min-h-11");
    expect(
      within(screen.getByRole("list", { name: "أدوارك في المنصة" }))
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["رئيس اللجنة"]);
  });

  it("على الجوال: زر القائمة 44px وملخص الأدوار بالعربية لكل دور", () => {
    mobile.value = true;
    for (const role of ROLES) {
      renderAs([role]);
      expect(screen.getByRole("button", { name: "فتح القائمة" }).className).toContain("h-11");
      expect(screen.getByTestId("mobile-role-summary").textContent).not.toBe("");
      cleanup();
    }
  });

  it("زر طي القائمة الجانبية باسم عربي وبهدف 44px، ولا اسم إنجليزيًا في القائمة", () => {
    renderAs(["policy_officer"]);
    const toggle = screen.getByRole("button", { name: "فتح القائمة أو إغلاقها" });
    expect(toggle.className).toContain("h-11");
    expect(toggle.className).toContain("w-11");
    for (const element of Array.from(document.querySelectorAll("[aria-label]")))
      expect(element.getAttribute("aria-label"), element.outerHTML.slice(0, 80)).not.toMatch(
        /[A-Za-z]/
      );
  });

  const activeLabels = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"][data-active="true"]')
    ).map(button => button.textContent?.trim() ?? "");

  it.each([
    ["/admin", "", "لوحة السياسات"],
    ["/admin", "?tab=overview", "لوحة السياسات"],
    ["/admin", "?tab=criteria", "المعايير"],
    ["/admin", "?tab=policies", "المعايير"],
    ["/admin", "?tab=reports", "التقارير"],
    ["/admin", "?tab=requests", "الطلبات"],
    ["/admin/analytics", "", "مؤشرات الطلبات"],
  ])("يضيء رابط واحد فقط لـ %s%s ويعنون الجوال به", (pathname, search, label) => {
    window.history.replaceState({}, "", pathname + search);
    renderAs(["auditor"]);
    expect(activeLabels()).toEqual([label]);
    cleanup();
    mobile.value = true;
    renderAs(["auditor"]);
    expect(
      screen.getByRole("button", { name: "فتح القائمة" }).parentElement?.textContent
    ).toContain(label);
  });

  it("صفحة التفاصيل تأخذ عنوان قائمتها، لا كلمة «القائمة»", () => {
    const items = [{ path: "/admin?tab=reports" }, { path: "/admin" }, { path: "/committee" }];
    expect(menuItemForLocation(items, "/committee/round/2", "")?.path).toBe("/committee");
    expect(menuItemForLocation(items, "/committee", "")?.path).toBe("/committee");
    expect(menuItemForLocation(items, "/committees", "")).toBeUndefined();
    expect(menuItemForLocation(items, "/admin", "?tab=reports")?.path).toBe("/admin?tab=reports");
  });

  it("isMenuItemActive يقارن المسار والتبويب معًا", () => {
    expect(isMenuItemActive("/admin", "/admin", "?tab=reports")).toBe(false);
    expect(isMenuItemActive("/admin?tab=reports", "/admin", "?tab=reports")).toBe(true);
    expect(isMenuItemActive("/admin?tab=reports", "/admin/users", "?tab=reports")).toBe(false);
    expect(isMenuItemActive("/audit", "/audit", "")).toBe(true);
  });

  it("رابط حسابات التجربة لا يتكرر مع سجل التدقيق: مستخدم يحمل الصلاحيتين يرى «/audit» مرة واحدة", () => {
    demo.enabled = true;
    const nav = renderAs(["auditor", "system_admin"]);
    expect(
      nav.filter(label => label === "سجل التدقيق والحوكمة" || label === "حسابات التجربة")
    ).toEqual(["سجل التدقيق والحوكمة"]);
  });

  it("PageShell يرسم عنوان الصفحة ووصفها داخل الغلاف الموحد ومعه القائمة، ويترك حالة الزائر للصفحة", () => {
    auth.roles = ["system_admin"];
    render(
      <PageShell title="عنوان الصفحة" subtitle="وصف الصفحة">
        <p>محتوى الصفحة</p>
      </PageShell>
    );
    expect(screen.getByRole("heading", { level: 1, name: "عنوان الصفحة" })).toBeTruthy();
    expect(screen.getByText("وصف الصفحة")).toBeTruthy();
    expect(screen.getByText("محتوى الصفحة")).toBeTruthy();
    expect(visibleNav()).toEqual(["ابدأ هنا", "المستخدمون والصلاحيات"]);
    cleanup();
    auth.signedIn = false;
    render(
      <PageShell title="عنوان الصفحة" subtitle="وصف الصفحة">
        <p>محتوى الصفحة</p>
      </PageShell>
    );
    expect(screen.getByText("محتوى الصفحة")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "دخول الموظفين" })).toBeNull();
    expect(visibleNav()).toEqual([]);
  });
});
