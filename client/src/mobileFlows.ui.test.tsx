import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as unknown }));
const mine = vi.hoisted(() => ({ rows: [] as unknown[], calls: [] as unknown[] }));
const typeRows = [
  { id: 1, code: "nafaqa", name: "نفقة شهرية", description: "دعم أسري تعليمي", isArchived: 0 },
];

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: {
      list: { useQuery: () => ({ data: typeRows, isLoading: false }) },
      archive: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
    },
    criteria: {
      publishedForType: {
        useQuery: () => ({
          data: {
            supportType: typeRows[0],
            policy: { id: 1, name: "معيار نفقة" },
            version: {
              id: 1,
              versionNumber: 1,
              fieldSchema: {
                fields: [
                  { id: "fullName", label: "الاسم الرباعي", stage: "applicant", required: true },
                ],
                requiredDocuments: [],
              },
              ruleSchema: { factors: [] },
            },
          },
          isLoading: false,
        }),
      },
      preview: {
        useMutation: () => ({
          mutate: vi.fn(),
          reset: vi.fn(),
          isPending: false,
          error: null,
          data: undefined,
        }),
      },
      list: { useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }) },
      listVersions: { useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }) },
      getVersion: { useQuery: () => ({ data: undefined, isLoading: false }) },
      compareVersions: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      createDraft: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      updateDraft: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      publish: {
        useMutation: () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
          error: null,
        }),
      },
    },
    policyCatalog: {
      listFields: { useQuery: () => ({ data: { fields: [] }, isLoading: false }) },
      bootstrapStarterFields: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
      },
    },
    applications: {
      submit: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      reviewQueue: {
        useQuery: () => ({ data: { items: [], nextCursor: null }, isLoading: false }),
      },
      mine: {
        useQuery: (_input: unknown, options: unknown) => {
          mine.calls.push(options);
          return { data: mine.rows, isLoading: false };
        },
      },
    },
    notifications: {
      unreadCount: { useQuery: () => ({ data: 0 }) },
      mine: { useQuery: () => ({ data: [], refetch: vi.fn() }) },
      markRead: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));
const adminUser = {
  id: 1,
  role: "staff",
  roles: ["system_admin", "policy_officer", "approval_authority", "committee_chair"],
  name: "مسؤول",
};
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ isAuthenticated: true, loading: false, user: auth.user ?? adminUser }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/const", () => ({
  startLogin: vi.fn(),
  homePathFor: () => "/casework",
  LOGIN_PATH: "/login",
}));

import Home from "@/pages/Home";
import Apply from "@/pages/Apply";
import AdminDashboard from "@/pages/AdminDashboard";
import MyApplications from "@/pages/MyApplications";

describe("تجربة الجوال في المسارات الرئيسية", () => {
  beforeEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 }));
  afterEach(() => cleanup());

  it("يعرض الإجراء الرئيسي ونوع الدعم ومدخل طلباتي ودخول الموظفين بوضوح في الصفحة الرئيسية", () => {
    render(<Home />);
    expect(screen.getAllByRole("button", { name: /ابدأ طلبك/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("نفقة شهرية").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "طلباتي" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "دخول الموظفين" })).toBeTruthy();
  });

  it("يعرض للمتقدم نوع الدعم والأسئلة وزر الإرسال على شاشة صغيرة", () => {
    render(<Apply />);
    expect(screen.getByText(/اختر نوع الدعم/)).toBeTruthy();
    expect(screen.getByText("الاسم الرباعي *")).toBeTruthy();
    expect(screen.getByRole("button", { name: /إرسال الطلب/ })).toBeTruthy();
  });

  it("يعرض للمسؤول أزرار إنشاء النوع والمسودة ورسالة منع معيار نشط ثانٍ", () => {
    render(<AdminDashboard />);
    expect(screen.getByRole("button", { name: /نوع دعم جديد/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /مسودة معيار/ })).toBeTruthy();
    expect(screen.getByText(/لماذا لا ننشر معيارين لنوع دعم واحد/)).toBeTruthy();
  });
});

describe("طلباتي على الجوال: الطلبات المقدمة نيابةً عن صاحبها", () => {
  beforeEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 }));
  afterEach(() => {
    cleanup();
    auth.user = null;
    mine.rows = [];
    mine.calls = [];
  });

  it("يرى المتقدم طلبه المقدم نيابةً عنه مع صفة المدخل، وطلبه الذاتي بلا ملاحظة", () => {
    auth.user = { id: 100, role: "applicant", roles: ["applicant"], name: "المستفيد" };
    mine.rows = [
      {
        application: {
          id: 1,
          referenceCode: "طلب-1",
          state: "submitted",
          submittedByUserId: 55,
          proxyCapacity: "relative",
        },
        supportTypeName: "سداد إيجار",
      },
      {
        application: {
          id: 2,
          referenceCode: "طلب-2",
          state: "under_review",
          submittedByUserId: null,
          proxyCapacity: null,
        },
        supportTypeName: "نفقة شهرية",
      },
    ];
    render(<MyApplications />);
    const notes = screen.getAllByTestId("proxy-note");
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toContain("قُدّم هذا الطلب نيابةً عنك بصفة «قريب»");
    expect(screen.getByText("سداد إيجار")).toBeTruthy();
    expect(screen.getByText("نفقة شهرية")).toBeTruthy();
    for (const button of screen.getAllByRole("button", { name: "عرض التفاصيل" }))
      expect(button.className).toContain("min-h-11");
    expect(mine.calls.at(-1)).toEqual({ enabled: true });
  });

  it("حساب الموظف لا يطلب «طلباتي» ويُوجَّه إلى صفحته", () => {
    auth.user = { id: 7, role: "staff", roles: ["researcher"], name: "باحث" };
    render(<MyApplications />);
    expect(screen.getByRole("alert").textContent).toContain("حسابك حساب موظف");
    expect(screen.getByRole("button", { name: "الانتقال إلى صفحتي" }).className).toContain(
      "min-h-11"
    );
    expect(mine.calls.at(-1)).toEqual({ enabled: false });
  });
});
