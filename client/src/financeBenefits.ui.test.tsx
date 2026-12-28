import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 4, name: "المالية", roles: ["finance"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const calls = vi.hoisted(() => ({ list: [] as Array<{ enabled?: boolean }> }));
const result = vi.hoisted(() => ({ data: { items: [] as unknown[], notice: "" } }));

vi.mock("@/lib/trpc", () => ({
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
    benefits: {
      approvedList: {
        useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
          calls.list.push({ enabled: options?.enabled });
          return {
            data: options?.enabled === false ? undefined : result.data,
            isLoading: false,
            error: null,
          };
        },
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));

import FinanceBenefits, {
  approvedBenefitsRows,
  DISBURSEMENT_PHASE_NOTICE,
  formatAmount,
} from "@/pages/FinanceBenefits";

const item = {
  proposalId: 11,
  referenceCode: "SUP-2026-0011",
  applicantName: "فاطمة أحمد",
  amount: "1500.00",
  recipientType: "landlord",
  recipientVerificationRequired: true,
  approvals: { recorded: 2, required: 2, complete: true },
  approvalDates: [
    { approvalOrder: 1, approvedAt: "2026-09-20T08:00:00Z" },
    { approvalOrder: 2, approvedAt: "2026-09-21T08:00:00Z" },
  ],
  reviewedAt: "2026-09-19T08:00:00Z",
};

describe("المنافع المعتمدة للمالية", () => {
  afterEach(() => {
    cleanup();
    calls.list = [];
    result.data = { items: [], notice: "" };
    auth.user = { id: 4, name: "المالية", roles: ["finance"] };
  });

  it("يعرض المنافع المعتمدة بالمبلغ والمستفيد من الصرف وتقدم الاعتمادين للقراءة فقط", () => {
    result.data = {
      items: [
        item,
        {
          ...item,
          proposalId: 12,
          applicantName: "محمد علي",
          amount: "800",
          recipientType: "applicant",
          recipientVerificationRequired: false,
          approvals: { recorded: 1, required: 2, complete: false },
          approvalDates: [{ approvalOrder: 1, approvedAt: "2026-09-22T08:00:00Z" }],
        },
      ],
      notice: "عرض قراءة للمنافع المعتمدة قبل الصرف.",
    };
    render(<FinanceBenefits />);
    const first = screen.getByRole("article", { name: "منفعة فاطمة أحمد" });
    expect(within(first).getByText("1,500.00 ريال")).toBeTruthy();
    expect(within(first).getByText("المؤجر")).toBeTruthy();
    expect(within(first).getByText("يلزم التحقق من المستفيد قبل الصرف")).toBeTruthy();
    expect(within(first).getByText("2 من 2 اعتمادات — مكتملة")).toBeTruthy();
    expect(within(first).queryAllByRole("button")).toHaveLength(0);
    const second = screen.getByRole("article", { name: "منفعة محمد علي" });
    expect(within(second).getByText("1 من 2 اعتمادات — غير مكتملة")).toBeTruthy();
    expect(within(second).getByText("مقدم الطلب")).toBeTruthy();
  });

  it("الملف يحمل ما تعرضه الصفحة وحده، والاسم الذي يشبه معادلة يبقى نصًا", async () => {
    const [header, row] = approvedBenefitsRows([{ ...item, applicantName: "=HYPERLINK(1)" }]);
    expect(row).toHaveLength(header.length);
    expect(row.slice(0, 7)).toEqual([
      "SUP-2026-0011",
      "=HYPERLINK(1)",
      "1500.00",
      "المؤجر",
      "نعم",
      "2",
      "2",
    ]);
    const saved: Blob[] = [];
    const create = vi.fn((blob: Blob) => (saved.push(blob), "blob:test"));
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    result.data = { items: [{ ...item, applicantName: "=HYPERLINK(1)" }], notice: "" };
    render(<FinanceBenefits />);
    fireEvent.click(screen.getByRole("button", { name: /تنزيل القائمة/ }));
    expect(click).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(saved[0].size).toBeGreaterThan(200);
    click.mockRestore();
  });

  it("يصرّح بأن وحدة الصرف معطّلة في هذا الإصدار وأن الصفحة لا تنشئ دفعة، ولا يعرض أي زر صرف", () => {
    result.data = { items: [item], notice: "" };
    render(<FinanceBenefits />);
    expect(screen.getByRole("note").textContent).toBe(DISBURSEMENT_PHASE_NOTICE);
    expect(DISBURSEMENT_PHASE_NOTICE).toContain("الصرف يتم خارجها");
    expect(screen.queryByRole("button", { name: /صرف|دفع|تحويل/ })).toBeNull();
  });

  it("الاعتمادات أولًا في البطاقة، والقائمة الطويلة بـ«عرض المزيد»، والملاحظة مطوية", () => {
    result.data = {
      items: Array.from({ length: 12 }, (_, n) => ({
        ...item,
        proposalId: 100 + n,
        applicantName: `مستفيد ${n}`,
      })),
      notice: "",
    };
    render(<FinanceBenefits />);
    expect(screen.getAllByRole("article")).toHaveLength(10);
    const first = screen.getAllByRole("article")[0];
    const terms = within(first)
      .getAllByRole("term")
      .map(term => term.textContent);
    expect(terms[0]).toBe("الاعتمادات");
    fireEvent.click(screen.getByRole("button", { name: "عرض المزيد" }));
    expect(screen.getAllByRole("article")).toHaveLength(12);
    expect(screen.getByRole("note").closest("details")).toBeTruthy();
  });

  it("يعرض حالة فارغة واضحة", () => {
    render(<FinanceBenefits />);
    expect(screen.getByText("لا توجد منافع معتمدة بعد.")).toBeTruthy();
  });

  it("يمنع غير المالية (حتى من يحمل قراءة المنفعة العامة) دون استدعاء القائمة", () => {
    for (const roles of [["researcher"], ["approval_authority"], ["system_admin"]]) {
      auth.user = { id: 2, name: "موظف", roles };
      render(<FinanceBenefits />);
      expect(screen.getByRole("heading", { name: "هذه الصفحة للمالية فقط" })).toBeTruthy();
      cleanup();
    }
    expect(calls.list.every(call => call.enabled === false)).toBe(true);
  });

  it("ينسّق المبلغ ولا يخترع مبلغًا مفقودًا", () => {
    expect(formatAmount("2500.5")).toBe("2,500.50 ريال");
    expect(formatAmount(null)).toBe("غير محدد");
    expect(formatAmount("abc")).toBe("غير محدد");
  });

  it("منحة الدين المصروفة للدائن تُعرض «الدائن» من تسميات المستلم المشتركة (tpl.debts.delib)", () => {
    result.data = { items: [{ ...item, recipientType: "creditor" }], notice: "" };
    render(<FinanceBenefits />);
    const article = screen.getByRole("article", { name: "منفعة فاطمة أحمد" });
    expect(within(article).getByText("الدائن")).toBeTruthy();
    expect(within(article).queryByText("جهة غير محددة")).toBeNull();
  });
});
