import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  roles: ["policy_officer"] as string[],
  archive: vi.fn(),
  archiveError: null as null | { message: string },
  onArchived: null as null | (() => void),
  refetchTypes: vi.fn(),
}));
const TYPES = vi.hoisted(() => [
  { id: 1, name: "النفقة الشهرية", description: "دعم شهري للأسر." },
  { id: 2, name: "دعم التعليم", description: "نوع مهيأ لا تستعمله الجهة." },
]);
const POLICIES = vi.hoisted(() => [
  {
    policy: { id: 9, name: "معيار النفقة", supportTypeId: 1 },
    supportType: { id: 1, name: "النفقة الشهرية" },
    activeVersionId: null,
  },
]);

vi.mock("@/lib/trpc", () => {
  const query = (data: unknown, refetch = vi.fn()) => ({
    data,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch,
  });
  const queries: Record<string, () => unknown> = {
    "supportTypes.list": () => query(TYPES, state.refetchTypes),
    "criteria.list": () => query(POLICIES),
    "applications.reviewQueue": () => query({ items: [], nextCursor: null }),
    "auth.demoOptions": () => query({ enabled: false }),
  };
  // كل إجراء لا يعني هذا الاختبار: استعلام بلا بيانات، وتعديل لا يفعل شيئًا.
  const node = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => {
        if (key === "useQuery") return queries[path] ?? (() => query(undefined));
        if (key === "useMutation")
          return (options?: { onSuccess?: () => void }) => {
            if (path !== "supportTypes.archive")
              return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, error: null };
            state.onArchived = options?.onSuccess ?? null;
            return { mutate: state.archive, isPending: false, error: state.archiveError };
          };
        if (key === "useUtils") return () => node("utils");
        return node(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: node("") };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 7, role: "staff", roles: state.roles, name: "موظف" },
    logout: vi.fn(),
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import AdminDashboard from "@/pages/AdminDashboard";

const cardOf = (name: string) =>
  within(screen.getByRole("heading", { name }).closest("article") as HTMLElement);

describe("إزالة نوع دعم لا تستعمله الجهة", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    state.roles = ["policy_officer"];
    state.archiveError = null;
  });

  it("الزر لنوع بلا معيار وحده، ولا يُزال قبل التأكيد، والإلغاء يعيد الزر", () => {
    render(<AdminDashboard />);
    expect(cardOf("النفقة الشهرية").queryByRole("button", { name: "إزالة النوع" })).toBeNull();
    const card = cardOf("دعم التعليم");
    fireEvent.click(card.getByRole("button", { name: "إزالة النوع" }));
    expect(state.archive).not.toHaveBeenCalled();
    const confirm = within(card.getByRole("group", { name: "تأكيد إزالة «دعم التعليم»" }));
    expect(confirm.getByText(/ولا يمكن استعادته من الشاشة/)).toBeTruthy();
    fireEvent.click(confirm.getByRole("button", { name: "إلغاء" }));
    expect(state.archive).not.toHaveBeenCalled();
    fireEvent.click(card.getByRole("button", { name: "إزالة النوع" }));
    fireEvent.click(card.getByRole("button", { name: "نعم، أزله" }));
    expect(state.archive).toHaveBeenCalledExactlyOnceWith({ supportTypeId: 2 });
    state.onArchived?.();
    expect(state.refetchTypes).toHaveBeenCalled();
  });

  it("رفض الخادم يظهر بنصه عند الزر", () => {
    state.archiveError = { message: "نوع الدعم غير موجود أو أُزيل من قبل." };
    render(<AdminDashboard />);
    const card = cardOf("دعم التعليم");
    fireEvent.click(card.getByRole("button", { name: "إزالة النوع" }));
    expect(card.getByRole("alert").textContent).toContain("أُزيل من قبل");
  });

  it("من يقرأ المعايير ولا يدير الأنواع لا يرى الزر", () => {
    state.roles = ["approval_authority"];
    render(<AdminDashboard />);
    expect(screen.getByRole("heading", { name: "دعم التعليم" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "إزالة النوع" })).toBeNull();
  });
});
