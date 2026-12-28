import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";

const auth = vi.hoisted(() => ({
  roles: ["system_admin", "policy_officer", "approval_authority", "committee_chair"] as string[],
  signedIn: true,
}));
const calls = vi.hoisted(() => ({
  list: [] as Array<{ name: string; options?: { enabled?: boolean } }>,
}));

vi.mock("@/lib/trpc", () => {
  const query = (name: string, data: unknown = []) => ({
    useQuery: (_input?: unknown, options?: { enabled?: boolean }) => {
      calls.list.push({ name, options });
      return {
        data: options?.enabled === false ? undefined : data,
        isLoading: false,
        error: null,
        refetch: vi.fn(),
      };
    },
  });
  const mutation = {
    useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, error: null }),
  };
  return {
    trpc: {
      auth: { demoSignIn: mutation, demoOptions: query("auth.demoOptions", {}) },
      analytics: {
        overview: query("analytics.overview", {
          totalApplications: 0,
          averageScore: 0,
          exceptionCount: 0,
          byType: {},
          byState: {},
        }),
      },
      supportTypes: { list: query("supportTypes.list"), create: mutation },
      criteria: {
        list: query("criteria.list"),
        listVersions: query("criteria.listVersions"),
        getVersion: query("criteria.getVersion", null),
        compareVersions: query("criteria.compareVersions", null),
        createDraft: mutation,
        updateDraft: mutation,
        publish: mutation,
      },
      applications: { reviewQueue: query("applications.reviewQueue") },
      policyCatalog: {
        listFields: query("policyCatalog.listFields"),
        createField: mutation,
        bootstrapStarterFields: mutation,
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: auth.signedIn,
    loading: false,
    user: auth.signedIn
      ? {
          id: 1,
          role: auth.roles.includes("applicant") ? "applicant" : "staff",
          roles: auth.roles,
          name: "مستخدم",
        }
      : null,
    refresh: vi.fn(),
    logout: vi.fn(),
  }),
}));
const mobile = vi.hoisted(() => ({ value: false }));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile.value }));
const login = vi.hoisted(() => ({ startLogin: vi.fn() }));
vi.mock("@/const", async importOriginal => ({
  ...(await importOriginal<typeof import("@/const")>()),
  startLogin: login.startLogin,
}));

import DashboardLayout, { menuItemsFor, roleLabelsFor } from "@/components/DashboardLayout";
import AdminDashboard from "@/pages/AdminDashboard";
import AdminAnalytics from "@/pages/AdminAnalytics";

const MIGRATED_ADMIN: Role[] = [
  "system_admin",
  "policy_officer",
  "approval_authority",
  "committee_chair",
];
const adminOnly = [
  "analytics.overview",
  "criteria.listVersions",
  "criteria.getVersion",
  "criteria.compareVersions",
  "supportTypes.list",
  "criteria.list",
  "policyCatalog.listFields",
  "applications.reviewQueue",
];
const firedAdminQueries = () =>
  calls.list
    .filter(call => adminOnly.includes(call.name) && call.options?.enabled !== false)
    .map(call => call.name);
const pathsFor = (roles: Role[], demoEnabled = false) =>
  menuItemsFor({ roles }, { demoEnabled }).map(item => item.path);

describe("حراسة الأدوار في الواجهة الإدارية", () => {
  afterEach(() => {
    cleanup();
    calls.list = [];
    auth.roles = [...MIGRATED_ADMIN];
    auth.signedIn = true;
    mobile.value = false;
    login.startLogin.mockClear();
    window.history.replaceState({}, "", "/");
  });

  it("يعرض للزائر بطاقة دخول الموظفين التي تفتح صفحة الدخول الذاتية", () => {
    auth.signedIn = false;
    render(
      <DashboardLayout>
        <p>محتوى</p>
      </DashboardLayout>
    );
    expect(screen.queryByText("محتوى")).toBeNull();
    expect(screen.getByText(/البريد وكلمة المرور، ثم رمز تطبيق المصادقة/)).toBeTruthy();
    screen.getByRole("button", { name: "دخول الموظفين" }).click();
    expect(login.startLogin).toHaveBeenCalledTimes(1);
  });

  it("يعرض للمسؤول المُرحَّل روابط أدواره الأربعة وشارات أدواره، دون دراسة الحالة أو المالية", () => {
    render(
      <DashboardLayout>
        <p>محتوى</p>
      </DashboardLayout>
    );
    // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
    for (const label of [
      "لوحة السياسات",
      "المعايير",
      "التقارير",
      "الطلبات",
      "طلبات اللجنة",
      "مؤشرات الطلبات",
      "المستخدمون والصلاحيات",
      "قاموس المفاهيم",
    ])
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    for (const label of [
      "دراسة الحالة",
      "المنافع المعتمدة",
      "التقديم بالنيابة",
      "طلباتي",
      "سجل التدقيق والحوكمة",
    ])
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    const badges = within(screen.getByRole("list", { name: "أدوارك في المنصة" }))
      .getAllByRole("listitem")
      .map(item => item.textContent);
    expect(badges).toEqual(["رئيس اللجنة", "صاحب الاعتماد", "مسؤول السياسة", "مدير النظام"]);
  });

  it("يعرض للباحث دراسة الحالة وقراءة السياسات فقط، ويخفي المؤشرات والتدقيق والمستخدمين", () => {
    auth.roles = ["researcher"];
    render(
      <DashboardLayout>
        <p>محتوى</p>
      </DashboardLayout>
    );
    for (const label of ["دراسة الحالة", "لوحة السياسات", "قاموس المفاهيم", "الطلبات"])
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
    for (const label of [
      "مؤشرات الطلبات",
      "سجل التدقيق والحوكمة",
      "المستخدمون والصلاحيات",
      "طلبات اللجنة",
    ])
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(screen.getByText("الباحث (دارس الحالة)")).toBeTruthy();
    expect(screen.queryByText("حساب دارس حالة موثق")).toBeNull();
  });

  it("يبني القائمة من الصلاحيات لكل دور: لا يرى أحد رابطًا ينتهي برفض صلاحية", () => {
    expect(pathsFor(["applicant"])).toEqual(["/my-applications"]);
    expect(menuItemsFor(undefined)).toEqual([]);
    expect(menuItemsFor({ roles: [] })).toEqual([]);
    // مدير النظام بلا أي رابط لبيانات الطلبات أو السياسات أو المؤشرات.
    // «ابدأ هنا» لمدير النظام بلا بيانات طلبات ولا سياسات (تُطلب بصلاحية policy.read وحدها).
    expect(pathsFor(["system_admin"])).toEqual(["/admin/start", "/admin/users"]);
    expect(pathsFor(["system_admin"], true)).toEqual(["/admin/start", "/audit", "/admin/users"]);
    expect(pathsFor(["finance"])).toEqual(["/finance"]);
    expect(pathsFor(["proxy_applicant"])).toEqual(["/proxy"]);
    expect(pathsFor(["committee_member"])).toEqual([
      "/admin",
      "/admin?tab=criteria",
      "/admin?tab=reports",
      "/admin?tab=requests",
      "/committee",
      "/admin/decisions",
      "/admin/dictionary",
    ]);
    expect(pathsFor(["auditor"])).toEqual([
      "/admin",
      "/admin?tab=criteria",
      "/admin?tab=reports",
      "/admin?tab=requests",
      "/admin/analytics",
      "/admin/decisions",
      "/admin/dictionary",
      "/audit",
    ]);
    // سجل القرارات: لكل من يقرأ السياسة أو الحوكمة، ولا يراه مدير النظام ولا المالية ولا المتقدم.
    for (const role of [
      "policy_officer",
      "approval_authority",
      "researcher",
      "committee_chair",
    ] as Role[])
      expect(pathsFor([role]), role).toContain("/admin/decisions");
    for (const role of ["system_admin", "finance", "applicant", "proxy_applicant"] as Role[])
      expect(pathsFor([role]), role).not.toContain("/admin/decisions");
    expect(pathsFor(["researcher"])).not.toContain("/audit");
    expect(pathsFor(["policy_officer"])).toContain("/admin/analytics");
    expect(pathsFor(["policy_officer"])).not.toContain("/audit");
    // كل مسار يظهر مرة واحدة حتى لو أتاحته صلاحيتان.
    const paths = pathsFor(["approval_authority", "system_admin"], true);
    expect(new Set(paths).size).toBe(paths.length);
    expect(roleLabelsFor({ roles: ["auditor", "unknown_role"] })).toEqual(["المدقق"]);
  });

  it("يعرض أدوار المستخدم في رأس الجوال مختصرة بلا تمرير أفقي", () => {
    auth.roles = ["researcher", "committee_member"];
    mobile.value = true;
    render(
      <DashboardLayout>
        <p>محتوى</p>
      </DashboardLayout>
    );
    const summary = screen.getByTestId("mobile-role-summary");
    expect(summary.textContent).toBe("الباحث (دارس الحالة)، عضو اللجنة");
    expect(summary.className).toContain("truncate");
    expect(screen.getByRole("button", { name: "فتح القائمة" }).className).toContain("h-11 w-11");
  });

  it("لا تستدعي لوحة السياسات أي إجراء لمدير النظام وتوجهه إلى إدارة المستخدمين (privacy-and-retention)", () => {
    auth.roles = ["system_admin"];
    window.history.replaceState({}, "", "/admin?tab=reports");
    render(<AdminDashboard />);
    expect(
      screen.getByRole("heading", { name: "لوحة السياسات تحتاج صلاحية قراءة السياسات" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "الانتقال إلى المستخدمين والصلاحيات" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تقارير المقارنة" })).toBeNull();
    expect(firedAdminQueries()).toEqual([]);
  });

  it("توجه لوحة السياسات المالية إلى المنافع المعتمدة والمتقدم بلا رابط إداري", () => {
    auth.roles = ["finance"];
    render(<AdminDashboard />);
    expect(screen.getByRole("button", { name: "الانتقال إلى المنافع المعتمدة" })).toBeTruthy();
    cleanup();
    auth.roles = ["applicant"];
    render(<AdminDashboard />);
    expect(screen.getByRole("button", { name: "الانتقال إلى طلباتي" })).toBeTruthy();
    expect(firedAdminQueries()).toEqual([]);
  });

  it("تبقى لوحة السياسات كاملة للمسؤول المُرحَّل مع طلبات المراجعة", () => {
    render(<AdminDashboard />);
    expect(screen.getByRole("heading", { name: "لوحة أنواع الدعم والمعايير" })).toBeTruthy();
    expect(firedAdminQueries()).toEqual(
      expect.arrayContaining([
        "supportTypes.list",
        "criteria.list",
        "applications.reviewQueue",
        "policyCatalog.listFields",
      ])
    );
    for (const label of ["نوع دعم جديد", "مسودة معيار", "طلبات المراجعة"])
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
  });

  it("يرى مسؤول السياسة أدوات التحرير دون تبويب الطلبات ولا يطلب قائمة المراجعة", () => {
    auth.roles = ["policy_officer"];
    window.history.replaceState({}, "", "/admin?tab=requests");
    render(<AdminDashboard />);
    expect(screen.getByRole("button", { name: "نوع دعم جديد" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "مسودة معيار" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "طلبات المراجعة" })).toBeNull();
    expect(screen.queryByText("طلبات قيد المراجعة")).toBeNull();
    expect(firedAdminQueries()).not.toContain("applications.reviewQueue");
  });

  it("يرى المدقق اللوحة للقراءة فقط بلا أزرار إنشاء أو تحرير", () => {
    auth.roles = ["auditor"];
    render(<AdminDashboard />);
    expect(screen.getByRole("note").textContent).toContain("عرض للقراءة فقط");
    for (const label of ["نوع دعم جديد", "مسودة معيار"])
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(screen.getByRole("button", { name: "طلبات المراجعة" })).toBeTruthy();
  });

  it("لا تطلب صفحة المؤشرات التقرير للباحث وتوجهه إلى دراسة الحالة", () => {
    auth.roles = ["researcher"];
    render(<AdminAnalytics />);
    expect(screen.getByRole("heading", { name: "لا يحمل حسابك صلاحية عرض المؤشرات" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "الانتقال إلى دراسة الحالة" })).toBeTruthy();
    expect(screen.queryByText(/راجع اتصال قاعدة البيانات/)).toBeNull();
    expect(calls.list.some(call => call.name === "analytics.overview")).toBe(false);
  });

  it("لا تطلب صفحة المؤشرات التقرير للمتقدم ولا لمدير النظام", () => {
    auth.roles = ["applicant"];
    render(<AdminAnalytics />);
    expect(screen.getByRole("heading", { name: "لا يحمل حسابك صلاحية عرض المؤشرات" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "الانتقال إلى دراسة الحالة" })).toBeNull();
    cleanup();
    auth.roles = ["system_admin"];
    render(<AdminAnalytics />);
    expect(screen.getByRole("button", { name: "الانتقال إلى المستخدمين والصلاحيات" })).toBeTruthy();
    expect(calls.list.some(call => call.name === "analytics.overview")).toBe(false);
  });

  it("تعرض صفحة المؤشرات التقرير لرئيس اللجنة الذي يحمل صلاحية عرض المؤشرات", () => {
    auth.roles = ["committee_chair"];
    render(<AdminAnalytics />);
    expect(screen.getByText("صورة واضحة للطلبات، لا تقرير مخفي")).toBeTruthy();
    expect(calls.list.some(call => call.name === "analytics.overview")).toBe(true);
  });
});
