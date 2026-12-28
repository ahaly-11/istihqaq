import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const overview = vi.hoisted(() => ({ result: null as unknown }));
const okResult = {
  isLoading: false,
  error: null,
  data: {
    totalApplications: 7,
    averageScore: 42.5,
    exceptionCount: 1,
    exceptionStudyCount: 3,
    byType: { "نفقة شهرية": 4, "سداد إيجار": 3 },
    byState: { under_review: 2, approved: 1 },
  },
};
vi.mock("@/lib/trpc", () => ({
  trpc: { analytics: { overview: { useQuery: () => overview.result } } },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 1, role: "staff", roles: ["committee_chair"], name: "رئيس اللجنة" },
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import AdminAnalytics from "@/pages/AdminAnalytics";
import { AnalyticsOverview } from "@/components/AnalyticsOverview";

describe("مؤشرات الطلبات", () => {
  afterEach(() => {
    cleanup();
    overview.result = okResult;
  });

  it("يعرض التقرير الخادمي بلغة عمل عربية ويبين أن المتوسط ليس قرارًا", () => {
    overview.result = okResult;
    render(<AdminAnalytics />);
    expect(screen.getByText("صورة واضحة للطلبات، لا تقرير مخفي")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("42.5")).toBeTruthy();
    expect(screen.getByText("نفقة شهرية")).toBeTruthy();
    expect(screen.getByText("قيد الدراسة")).toBeTruthy();
    expect(screen.getByText(/ليس قرار قبول أو مبلغًا أو منفعة/)).toBeTruthy();
  });

  it("يفصل نوعي الاستثناء: قرارات اعتماد الاستثناء السارية عن إحالات الاستثناء تحت الدراسة ", () => {
    overview.result = okResult;
    render(<AnalyticsOverview />);
    const approved = screen.getByTestId("metric-exception-approved");
    const study = screen.getByTestId("metric-exception-study");
    expect(approved.textContent).toContain("قرارات اعتماد استثناء سارية");
    expect(approved.textContent).toContain("1");
    expect(study.textContent).toContain("إحالات استثناء تحت الدراسة");
    expect(study.textContent).toContain("3");
    expect(study.textContent).not.toContain("قرار");
  });

  it("خادم لم يُحدَّث بعد بلا exceptionStudyCount: يعرض «غير متاح» لا صفرًا مضللًا", () => {
    const { exceptionStudyCount: _omitted, ...legacy } = okResult.data;
    overview.result = { ...okResult, data: legacy };
    render(<AnalyticsOverview />);
    expect(screen.getByTestId("metric-exception-study").textContent).toContain("غير متاح");
  });

  it("لا يصف رفض الصلاحية بأنه عطل في قاعدة البيانات", () => {
    overview.result = {
      isLoading: false,
      data: undefined,
      error: { data: { code: "FORBIDDEN" }, message: "forbidden" },
    };
    render(<AnalyticsOverview />);
    expect(screen.getByRole("alert").textContent).toContain(
      "لا يحمل هذا الحساب صلاحية «عرض المؤشرات»"
    );
    expect(screen.queryByText(/راجع اتصال قاعدة البيانات/)).toBeNull();
  });
});
