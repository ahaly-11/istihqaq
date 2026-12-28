import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: { list: { useQuery: () => ({ data: [{ id: 1, name: "نفقة شهرية" }] }) } },
    workflow: {
      deadlines: { useQuery: () => ({ data: undefined }) },
      queue: {
        useInfiniteQuery: () => ({
          data: {
            pages: [
              {
                items: [
                  { id: 41, referenceCode: "SUP-2026-AR", supportTypeId: 1, state: "under_review" },
                ],
                nextCursor: null,
              },
            ],
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
          hasNextPage: false,
          fetchNextPage: vi.fn(),
          isFetchingNextPage: false,
        }),
      },
    },
    criteria: {
      getVersion: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
    },
    applications: {
      requestCompletion: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      resumeClosed: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      reviewQueue: {
        useQuery: () => ({
          data: [
            {
              application: { id: 41, referenceCode: "SUP-2026-AR", state: "under_review" },
              supportTypeName: "نفقة شهرية",
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
    },
    policyCatalog: { listFields: { useQuery: () => ({ data: [], refetch: vi.fn() }) } },
    casework: {
      overview: {
        useQuery: () => ({
          data: {
            application: { referenceCode: "SUP-2026-AR" },
            documents: [],
            facts: [
              {
                id: 1,
                fieldLabel: "إجمالي الدخل",
                valueKind: "verified",
                evidenceState: "verified",
                value: { value: 2500 },
                isPolicyValue: 0,
                policyRationale: null,
              },
            ],
            evidence: [{ id: 2, title: "إثبات الدخل", evidenceType: "وثيقة", state: "verified" }],
            tasks: [{ id: 3, title: "مراجعة الدخل", status: "in_progress", priority: "high" }],
          },
          refetch: vi.fn(),
        }),
      },
      recordFact: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      createEvidence: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      reviewEvidence: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      reviewDocument: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      createTask: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      updateTask: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      applyPolicyFacts: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      referToCommittee: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      recordVerificationAttempt: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 7, role: "staff", roles: ["researcher"] }, logout: vi.fn() }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import CaseworkWorkspace from "@/pages/CaseworkWorkspace";

describe("تعريب حالات دراسة الحالة", () => {
  afterEach(() => cleanup());

  it("يعرض حالة الطلب بالعربية بدل رمز الحالة الداخلي", () => {
    window.history.pushState({}, "", "/casework?applicationId=41");
    render(<CaseworkWorkspace />);
    // الطابور مطوي ما دام طلب مختارًا؛ «تغيير الطلب» يفتحه فتظهر بطاقة الطلب بحالتها العربية.
    fireEvent.click(screen.getByRole("button", { name: "تغيير الطلب" }));
    expect(screen.getByText(/حالة الطلب: قيد الدراسة/)).toBeTruthy();
    expect(screen.getByText("قيمة موثقة بعد التحقق")).toBeTruthy();
    expect(screen.getByText(/قيد العمل.*أولوية عالية/)).toBeTruthy();
    expect(screen.queryByText("under_review")).toBeNull();
    expect(screen.queryByText("verified")).toBeNull();
    expect(screen.queryByText("in_progress")).toBeNull();
    expect(screen.queryByText("completed")).toBeNull();
  });
});
