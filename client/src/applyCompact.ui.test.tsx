/**
 * تخطيط الجوال في صفحة التقديم: شاشة الخطوة الأولى مضغوطة (ترويسة موحدة بلا بطاقة تعريفية، واختيار برنامج مختصر)،
 * وحالات التحميل والخطأ للقائمة، والحقول القصيرة بعمودين، وبطاقات الاختيار القصيرة بعمودين، والأسفل محجوز للشريط.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  types: { data: undefined as unknown, isLoading: false, isError: false, refetch: vi.fn() },
  policy: null as unknown,
}));

vi.mock("@/lib/trpc", () => {
  const mutation = () => ({
    useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null, reset: vi.fn() }),
  });
  return {
    trpc: {
      supportTypes: { list: { useQuery: () => s.types } },
      criteria: {
        publishedForType: {
          useQuery: (_i: unknown, o?: { enabled?: boolean }) => ({
            data: o?.enabled === false ? undefined : s.policy,
            isLoading: false,
          }),
        },
      },
      notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
      applications: {
        submit: mutation(),
        saveDraft: mutation(),
        submitDraft: mutation(),
        priorAnswers: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
        details: {
          useQuery: () => ({ data: undefined, isLoading: false, error: null, refetch: vi.fn() }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 100, roles: ["applicant"] },
    logout: vi.fn(),
  }),
}));
vi.mock("@/const", () => ({ startLogin: vi.fn() }));

import Apply from "@/pages/Apply";

const types = [
  { id: 1, name: "سداد إيجار", description: "وصف الإيجار", acceptingApplications: true },
  { id: 2, name: "علاج صحي", description: "وصف العلاج", acceptingApplications: true },
  { id: 3, name: "دعم موقوف", description: "وصف الموقوف", acceptingApplications: false },
];
const policy = {
  version: {
    id: 3,
    versionNumber: 3,
    ruleSchema: { factors: [] },
    fieldSchema: {
      requiredDocuments: [],
      fields: [
        {
          id: "familySize",
          label: "عدد الأفراد",
          stage: "applicant",
          required: true,
          answerType: "integer",
        },
        {
          id: "income",
          label: "الدخل الشهري",
          stage: "applicant",
          required: true,
          answerType: "money",
        },
        {
          id: "notes",
          label: "ملاحظات عامة عن الحالة",
          stage: "applicant",
          required: false,
          answerType: "text",
        },
        {
          id: "married",
          label: "هل أنت متزوج؟",
          stage: "applicant",
          required: true,
          answerType: "single_choice",
          options: [
            { id: "yes", labelAr: "نعم" },
            { id: "no", labelAr: "لا" },
          ],
        },
        {
          id: "housing",
          label: "نوع السكن",
          stage: "applicant",
          required: true,
          answerType: "single_choice",
          options: [
            { id: "a", labelAr: "إيجار بعقد سنوي مسجل" },
            { id: "b", labelAr: "ملك" },
          ],
        },
      ],
    },
  },
};

const open = () => {
  s.types = { data: types, isLoading: false, isError: false, refetch: vi.fn() };
  s.policy = policy;
  window.history.pushState({}, "", "/apply");
  render(<Apply />);
};

describe("التقديم: شاشة مضغوطة للجوال", () => {
  afterEach(() => {
    cleanup();
    s.types = { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
    s.policy = null;
    window.history.pushState({}, "", "/");
  });

  it("الترويسة الموحدة بدل الترويسة المخصصة وبطاقة التعريف الطويلة، ورجوع إلى الرئيسية", () => {
    open();
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    expect(screen.getByTestId("header-back").getAttribute("href")).toBe("/");
    expect(document.body.textContent).not.toContain("نبني معك صورة واضحة");
    expect(document.body.textContent).not.toContain("لا توجد حقول مخفية");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("طلب دعم جديد");
  });

  it("اختيار البرنامج مضغوط: أزرار بارتفاع لمس 44 في عمودين، والوصف للمختار وحده، والأسفل محجوز بـ ActionBarSpacer", () => {
    open();
    const picker = screen.getByTestId("apply-type-picker");
    expect(picker.className).toContain("grid-cols-2");
    for (const button of within(picker).getAllByRole("button")) {
      expect(button.className).toContain("min-h-11");
      expect(button.className).not.toContain("min-h-24");
    }
    expect(
      within(picker)
        .getByRole("button", { name: /سداد إيجار/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.getByText("وصف الإيجار")).toBeTruthy();
    expect(screen.queryByText("وصف العلاج")).toBeNull();
    fireEvent.click(within(picker).getByRole("button", { name: /علاج صحي/ }));
    expect(screen.getByText("وصف العلاج")).toBeTruthy();
    expect(screen.queryByText("وصف الإيجار")).toBeNull();
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
  });

  it("الحقل القصير (رقم بتسمية قصيرة) يشارك صفًا بعمودين، وما سواه يمتد بعرض كامل", () => {
    open();
    const cell = (label: string) =>
      screen.getByLabelText(label).closest("[data-reveal]") as HTMLElement;
    expect(cell("عدد الأفراد *").className).toContain("col-span-1");
    expect(cell("الدخل الشهري *").className).toContain("col-span-1");
    expect(cell("ملاحظات عامة عن الحالة").className).toContain("col-span-2");
    expect(
      screen.getByRole("radiogroup", { name: /هل أنت متزوج/ }).closest("[data-reveal]")!.className
    ).toContain("col-span-2");
  });

  it("بطاقات الاختيار القصيرة بعمودين، والطويلة بعمود واحد، ولا تُفقد خيارًا", () => {
    open();
    const short = screen.getByRole("radiogroup", { name: /هل أنت متزوج/ });
    expect(short.className).toContain("grid-cols-2");
    expect(within(short).getAllByRole("radio")).toHaveLength(2);
    const long = screen.getByRole("radiogroup", { name: /نوع السكن/ });
    expect(long.className).not.toContain("grid-cols-2");
    for (const radio of within(long).getAllByRole("radio"))
      expect(radio.closest("label")!.className).toContain("min-h-11");
  });
});

describe("التقديم: حالتا التحميل والخطأ لقائمة أنواع الدعم", () => {
  afterEach(() => {
    cleanup();
    s.types = { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
    window.history.pushState({}, "", "/");
  });

  it("التحميل: حالة تحميل ظاهرة بدل شبكة فارغة", () => {
    s.types = { data: undefined, isLoading: true, isError: false, refetch: vi.fn() };
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    expect(screen.queryByTestId("apply-type-picker")).toBeNull();
  });

  it("الخطأ: رسالة عربية بتنبيه وزر «إعادة المحاولة» يعيد الطلب، ولا تظهر كأن لا أنواع", () => {
    const refetch = vi.fn();
    s.types = { data: undefined, isLoading: false, isError: true, refetch };
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    const alert = screen.getByTestId("error-state");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("تعذّر تحميل أنواع الدعم");
    expect(screen.queryByText("هذا البرنامج لا يستقبل طلبات حاليًا.")).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "إعادة المحاولة" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
