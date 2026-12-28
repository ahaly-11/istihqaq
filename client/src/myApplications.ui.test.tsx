import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] } as Record<
    string,
    unknown
  >,
}));
const s = vi.hoisted(() => ({
  rows: [] as unknown[],
  error: null as unknown,
  unread: 4 as unknown,
  notes: [] as unknown,
  notesError: null as unknown,
  notesLoading: false,
  refetch: vi.fn(async () => undefined),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    applications: {
      mine: {
        useQuery: () => ({
          data: s.error ? undefined : s.rows,
          isLoading: false,
          error: s.error,
          refetch: s.refetch,
        }),
      },
    },
    notifications: {
      mine: {
        useQuery: () => ({
          data: s.notes,
          isLoading: s.notesLoading,
          error: s.notesError,
          refetch: vi.fn(),
        }),
      },
      markRead: { useMutation: () => ({ mutate: vi.fn() }) },
      unreadCount: {
        useQuery: () => ({ data: s.unread, isLoading: false, error: null, refetch: vi.fn() }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: auth.user, isAuthenticated: true, loading: false, logout: vi.fn() }),
}));

import MyApplications from "@/pages/MyApplications";

const status = (code: string, headlineAr: string, nextAction?: Record<string, string>) => ({
  code,
  headlineAr,
  tone: nextAction ? "action" : "info",
  ...(nextAction ? { nextAction } : {}),
});

describe("طلباتي: العبارة المشتقة والمسودات أولًا", () => {
  afterEach(() => {
    cleanup();
    s.rows = [];
    s.error = null;
    s.unread = 4;
    s.notes = [];
    s.notesError = null;
    s.notesLoading = false;
    s.refetch.mockClear();
    window.history.pushState({}, "", "/");
  });

  it("تظهر المسودات أعلى القائمة بزر «أكمل طلبك»، وبقية الطلبات بعبارتها والإجراء التالي", () => {
    s.rows = [
      {
        application: { id: 1, referenceCode: "مرجع ١", submittedByUserId: null },
        supportTypeName: "سداد إيجار",
        applicantStatus: status("completion_required", "نحتاج منك: صورة الهوية", {
          kind: "provide_completion",
          labelAr: "أرسل المطلوب",
          path: "/application/1/complete",
        }),
      },
      {
        application: { id: 2, referenceCode: "مرجع ٢", submittedByUserId: null },
        supportTypeName: "نفقة شهرية",
        applicantStatus: status("draft_incomplete", "أكمل بيانات طلبك", {
          kind: "complete_draft",
          labelAr: "أكمل التقديم",
          path: "/apply?draft=2",
        }),
      },
    ];
    render(<MyApplications />);
    const articles = screen.getAllByRole("article");
    expect(articles[0].textContent).toContain("نفقة شهرية");
    const resume = within(articles[0]).getByRole("button", { name: "أكمل طلبك" });
    expect(resume.className).toContain("min-h-11");
    fireEvent.click(resume);
    expect(window.location.pathname + window.location.search).toBe("/apply?draft=2");
    expect(within(articles[1]).getByTestId("applicant-status").textContent).toContain(
      "نحتاج منك: صورة الهوية"
    );
    expect(
      within(articles[1]).getByRole("link", { name: "أرسل المطلوب" }).getAttribute("href")
    ).toBe("/application/1/complete");
    expect(document.body.textContent).not.toMatch(/completion_required|draft_incomplete/);
  });

  it("جرس الترويسة يعرض عدد غير المقروء ويوصل إلى مركز الإشعارات", () => {
    render(<MyApplications />);
    const bell = screen.getByTestId("notification-bell");
    expect(bell.getAttribute("href")).toBe("/notifications");
    expect(bell.getAttribute("aria-label")).toContain("4");
    expect(screen.getByRole("link", { name: "كل الإشعارات" }).getAttribute("href")).toBe(
      "/notifications"
    );
  });

  it("لا يقول «لا جديد» أبدًا عندما يفشل أو يتأخر تحميل الإشعارات والجرس يعرض غير المقروء", () => {
    s.notes = undefined;
    s.notesError = { message: "x" };
    s.unread = 4;
    const view = render(<MyApplications />);
    expect(screen.queryByText("لا جديد")).toBeNull();
    expect(screen.getByRole("link", { name: "كل الإشعارات" })).toBeTruthy();
    view.unmount();
    s.notesError = null;
    s.notesLoading = true;
    s.unread = 0;
    render(<MyApplications />);
    expect(screen.queryByText("لا جديد")).toBeNull();
    expect(screen.getByRole("link", { name: "كل الإشعارات" })).toBeTruthy();
  });

  it("قائمة إشعارات فارغة مع غير مقروء يعرض «N جديد»، ولا جديد فقط عند النجاح والصفر", () => {
    s.notes = [];
    s.unread = 4;
    const view = render(<MyApplications />);
    expect(screen.getAllByText("4 جديد").length).toBeGreaterThan(0);
    expect(screen.queryByText("لا جديد")).toBeNull();
    view.unmount();
    s.unread = 0;
    render(<MyApplications />);
    expect(screen.getByText("لا جديد")).toBeTruthy();
  });

  it("يؤكد التقديم بعد العودة من صفحة التقديم", () => {
    window.history.pushState({}, "", "/my-applications?submitted=1");
    render(<MyApplications />);
    expect(
      screen.getAllByRole("status").some(el => (el.textContent ?? "").includes("أُرسل طلبك"))
    ).toBe(true);
  });

  it("حالة الخطأ برسالة عربية وزر إعادة المحاولة، والفراغ برسالة واضحة", () => {
    s.error = { message: "Failed to fetch" };
    render(<MyApplications />);
    expect(screen.getByRole("alert").textContent).toContain("تعذر تحميل طلباتك");
    expect(screen.getByRole("alert").textContent).not.toContain("Failed");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(s.refetch).toHaveBeenCalled();
    cleanup();
    s.error = null;
    render(<MyApplications />);
    expect(screen.getByText("لا توجد طلبات مسجلة حتى الآن.")).toBeTruthy();
  });

  it("الطلب الذي يحتاج إجراءً يسبق غيره بعد المسودات، والإشعارات صف واحد مطوي «N جديد» بعد القائمة", () => {
    s.rows = [
      {
        application: { id: 5, referenceCode: "م٥", submittedByUserId: null },
        supportTypeName: "قيد الدراسة",
        applicantStatus: status("under_review", "قيد الدراسة"),
      },
      {
        application: { id: 6, referenceCode: "م٦", submittedByUserId: null },
        supportTypeName: "يحتاج إجراءً",
        applicantStatus: status("completion_required", "نحتاج منك", {
          kind: "provide_completion",
          labelAr: "أرسل المطلوب",
          path: "/application/6/complete",
        }),
      },
    ];
    s.notes = [
      { id: 1, title: "تحديث", body: "نص", readAt: null },
      { id: 2, title: "قديم", body: "نص", readAt: "2026-01-01" },
    ];
    const { container } = render(<MyApplications />);
    const articles = screen.getAllByRole("article");
    expect(articles[0].textContent).toContain("يحتاج إجراءً");
    const summary = container.querySelector("details > summary");
    expect(summary?.textContent).toContain("4 جديد");
    expect(container.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(container.querySelector("h1 ~ p.text-slate-500")).toBeNull();
    const last = articles[articles.length - 1];
    expect(
      last.compareDocumentPosition(summary as Node) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
