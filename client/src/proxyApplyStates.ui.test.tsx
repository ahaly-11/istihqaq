/** التقديم بالنيابة: حالات تحميل نوع الدعم وخطئه وفراغه. */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  types: {
    data: undefined as unknown,
    isLoading: false,
    error: null as null | { message: string },
    refetch: vi.fn(),
  },
}));
vi.mock("@/lib/trpc", () => {
  const plain = (data: () => unknown) => ({
    useQuery: (_i: unknown, o?: { enabled?: boolean }) => ({
      data: o?.enabled === false ? undefined : data(),
      isLoading: false,
      error: null,
    }),
  });
  return {
    trpc: {
      auth: {
        demoSignIn: {
          useMutation: () => ({
            mutate: () => {},
            mutateAsync: async () => {},
            isPending: false,
            error: null,
          }),
        },
        demoOptions: {
          useQuery: () => ({ data: { enabled: false }, isLoading: false, error: null }),
        },
      },
      useUtils: () => ({ applications: { submittedByMe: { invalidate: vi.fn() } } }),
      supportTypes: { list: { useQuery: () => m.types } },
      criteria: { publishedForType: plain(() => null) },
      applications: {
        submitOnBehalf: {
          useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
        },
        submittedByMe: plain(() => []),
        priorAnswers: plain(() => []),
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 3, name: "مدخل", roles: ["proxy_applicant"] },
    loading: false,
    isAuthenticated: true,
    logout: vi.fn(),
  }),
}));

import ProxyApply from "@/pages/ProxyApply";

describe("التقديم بالنيابة: حالات نوع الدعم", () => {
  afterEach(() => {
    cleanup();
    m.types = { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  });

  it("الخطأ يظهر بتنبيه وزر إعادة المحاولة يعيد الجلب", () => {
    m.types = {
      data: undefined,
      isLoading: false,
      error: { message: "تعذر تحميل الأنواع" },
      refetch: vi.fn(),
    };
    render(<ProxyApply />);
    expect(screen.getByTestId("error-state").textContent).toContain("تعذر تحميل الأنواع");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(m.types.refetch).toHaveBeenCalledTimes(1);
  });
  it("التحميل بحالة تحميل مشتركة", () => {
    m.types = { data: undefined, isLoading: true, error: null, refetch: vi.fn() };
    render(<ProxyApply />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
  });
  it("الفراغ برسالة فراغ", () => {
    m.types = { data: [], isLoading: false, error: null, refetch: vi.fn() };
    render(<ProxyApply />);
    expect(screen.getByTestId("empty-state").textContent).toContain(
      "لا توجد أنواع دعم متاحة حاليًا"
    );
  });
});
