import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const benefit = vi.hoisted(() => ({ data: null as unknown }));
const baseBenefitData = () => ({
  applicationState: "approved",
  decisionResult: "approved",
  policyVersionId: 11,
  rule: { benefitType: "fixed", capAmount: "1000", recipientGuidance: null },
  proposals: [] as Array<Record<string, unknown>>,
  approvals: [] as Array<Record<string, unknown>>,
  recipientPreviews: [] as Array<Record<string, unknown>>,
});
const withProposals = () => ({
  ...baseBenefitData(),
  proposals: [
    {
      id: 1,
      status: "proposed",
      createdByUserId: 7,
      reviewedByUserId: null,
      proposedAmount: "500",
      cappedAmount: null,
      rationale: "اقتراح للمراجعة الداخلية",
    },
    {
      id: 2,
      status: "approved",
      createdByUserId: 7,
      reviewedByUserId: 9,
      proposedAmount: "400",
      cappedAmount: null,
      rationale: "اقتراح معتمد للمراجعة",
    },
  ],
  approvals: [
    { id: 1, proposalId: 2, approvalOrder: 1, approvedByUserId: 30, note: "اعتماد أول مستقل" },
  ],
  recipientPreviews: [
    {
      proposalId: 2,
      recipientLabel: "المستفيد نفسه",
      amount: "400",
      purpose: "سداد إيجار",
      recipientVerificationRequired: false,
      approvals: { recorded: 1, required: 2, complete: false },
      notice: "معاينة بلا صرف",
    },
  ],
});

vi.mock("@/lib/trpc", () => ({
  trpc: {
    benefits: {
      getForApplication: {
        useQuery: () => ({ data: benefit.data, isLoading: false, refetch: vi.fn() }),
      },
      propose: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      reviewProposal: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      recordApproval: {
        useMutation: () => ({
          mutate: vi.fn(),
          isPending: false,
          error: null,
          variables: undefined,
        }),
      },
      // إعادة الاقتراح ورفضه (T26) وبوابة الصرف.
      returnProposal: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      rejectProposal: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      gateStatus: {
        useQuery: () => ({ data: { blockers: ["disbursement_disabled"] }, isLoading: false }),
      },
    },
    notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
    supportTypes: {
      list: {
        useQuery: () => ({
          data: [
            { id: 1, code: "nafaqa", name: "نفقة شهرية", description: "دعم أسري" },
            { id: 2, code: "marriage", name: "إعانة زواج", description: "دعم للزواج" },
          ],
          isLoading: false,
        }),
      },
    },
    criteria: {
      publishedForType: {
        useQuery: () => ({
          data: {
            version: {
              id: 1,
              versionNumber: 1,
              fieldSchema: {
                fields: [
                  {
                    id: "fullName",
                    label: "الاسم الرباعي",
                    kind: "text",
                    stage: "applicant",
                    required: true,
                  },
                ],
                requiredDocuments: [{ id: "identity", label: "الهوية" }],
              },
              ruleSchema: { factors: [] },
            },
          },
          isLoading: false,
        }),
      },
      createDraft: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      publish: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
    },
    applications: {
      submit: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
    },
  },
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ isAuthenticated: true, loading: false }),
}));
vi.mock("@/const", () => ({ startLogin: vi.fn() }));

import Apply from "@/pages/Apply";
import { BenefitProposalPanel } from "@/components/BenefitProposalPanel";
import { BenefitGovernancePanel } from "@/components/BenefitGovernancePanel";

describe("التدفقات التفاعلية للمنصة", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => cleanup());

  it("يعرض نوع الدعم الديناميكي ويشرح البيان الناقص وفق معياره النشط", () => {
    render(<Apply />);
    fireEvent.click(screen.getByRole("button", { name: /إعانة زواج/ }));
    expect(screen.getByText("تحتاج الصورة إلى بيان إضافي")).toBeTruthy();
    expect(screen.getByText(/أكمل «الاسم الرباعي»/)).toBeTruthy();
    expect(screen.getByText(/المرفقات التي يطلبها هذا المعيار: الهوية/)).toBeTruthy();
  });
});

describe("أزرار المنفعة حسب الصلاحية وفصل الواجبات", () => {
  afterEach(() => {
    cleanup();
    benefit.data = null;
  });
  const parties = { applicantUserId: 100, submittedByUserId: 55 };
  const staff = (id: number, roles: string[]) => ({ id, roles });
  const proposal = (viewer: { id: number; roles: string[] }) =>
    render(
      <BenefitProposalPanel
        applicationId={31}
        policyVersionId={11}
        onUpdated={vi.fn()}
        viewer={viewer}
        parties={parties}
      />
    );
  const governance = (viewer: { id: number; roles: string[] }) =>
    render(
      <BenefitGovernancePanel
        applicationId={31}
        onUpdated={vi.fn()}
        viewer={viewer}
        parties={parties}
      />
    );

  it("يقترح الباحث المنفعة ولا يظهر زر الاقتراح لرئيس اللجنة", () => {
    benefit.data = baseBenefitData();
    proposal(staff(7, ["researcher"]));
    expect(screen.queryByRole("button", { name: "راجع الاقتراح" })).toBeNull();
    expect(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }).className).toContain(
      "min-h-11"
    );
    cleanup();
    proposal(staff(9, ["committee_chair"]));
    expect(screen.queryByRole("button", { name: /حفظ اقتراح المنفعة فقط/ })).toBeNull();
  });

  it("يراجع رئيس اللجنة الاقتراح، ولا يراه الباحث، ولا يراجع المقترح اقتراحه", () => {
    benefit.data = withProposals();
    proposal(staff(9, ["committee_chair"]));
    fireEvent.click(screen.getByRole("button", { name: "راجع الاقتراح" }));
    expect(screen.getByRole("button", { name: "اعتماد الاقتراح" }).className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "رفض الاقتراح" })).toBeTruthy();
    cleanup();
    proposal(staff(7, ["researcher"]));
    expect(screen.queryByRole("button", { name: "اعتماد الاقتراح" })).toBeNull();
    cleanup();
    proposal(staff(7, ["researcher", "committee_chair"]));
    expect(screen.queryByRole("button", { name: "راجع الاقتراح" })).toBeNull();
    expect(screen.queryByRole("button", { name: "اعتماد الاقتراح" })).toBeNull();
    expect(screen.getByTestId("benefit-self-review-note").textContent).toContain(
      "لا يراجع صاحب الاقتراح اقتراحه"
    );
  });

  it("المدقق وعضو اللجنة يطلعان على المنفعة دون أزرار", () => {
    benefit.data = withProposals();
    for (const roles of [["auditor"], ["committee_member"]]) {
      proposal(staff(20, roles));
      expect(screen.queryByRole("button", { name: "راجع الاقتراح" })).toBeNull();
      expect(screen.getByText(/دورك لا يملك اقتراح المنفعة ولا مراجعتها/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "اعتماد الاقتراح" })).toBeNull();
      cleanup();
      governance(staff(20, roles));
      expect(screen.queryByRole("button", { name: "اتخذ قرار الاعتماد" })).toBeNull();
      expect(screen.getByText(/دورك لا يملك تسجيل اعتماد المنفعة/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^اعتماد \(|^إعادة للمقترح$|^رفض$/ })).toBeNull();
      cleanup();
    }
  });

  it("صاحب الاعتماد المستقل يسجل الاعتماد الثاني أو يعيد الاقتراح أو يرفضه", () => {
    benefit.data = withProposals();
    governance(staff(31, ["approval_authority"]));
    fireEvent.click(screen.getByRole("button", { name: "اتخذ قرار الاعتماد" }));
    for (const name of [/^اعتماد \(2 من 2\)$/, /^إعادة للمقترح$/, /^رفض$/])
      expect(screen.getByRole("button", { name }).className).toContain("min-h-11");
    expect(screen.queryByTestId("benefit-approval-blocker")).toBeNull();
  });

  it("يشرح منع الاعتماد للمعتمد الأول وللمقترح ولأطراف الطلب (القاعدتان 1 و4، شقوق صلبة)؛ والمراجع يرى تنبيه الاستثناء والأزرار متاحة", () => {
    benefit.data = withProposals();
    governance(staff(9, ["committee_chair", "approval_authority"]));
    expect(screen.queryByTestId("benefit-approval-blocker")).toBeNull();
    expect(screen.getByTestId("benefit-approval-sod-note").textContent).toContain(
      "راجعتَ هذا الاقتراح"
    );
    fireEvent.click(screen.getByRole("button", { name: "اتخذ قرار الاعتماد" }));
    expect(screen.getByRole("button", { name: /^إعادة للمقترح$/ })).toBeTruthy();
    cleanup();
    const cases: Array<[{ id: number; roles: string[] }, string]> = [
      [staff(30, ["approval_authority"]), "يلزم الاعتماد الآخر من شخص مختلف"],
      [staff(7, ["researcher", "approval_authority"]), "لا يعتمدها مقترحها"],
      [staff(55, ["approval_authority", "proxy_applicant"]), "أنت طرف في هذا الطلب"],
    ];
    for (const [viewer, message] of cases) {
      governance(viewer);
      expect(screen.queryByRole("button", { name: "اتخذ قرار الاعتماد" })).toBeNull();
      expect(screen.getByTestId("benefit-approval-blocker").textContent).toContain(message);
      expect(screen.queryByRole("button", { name: /^اعتماد \(|^إعادة للمقترح$|^رفض$/ })).toBeNull();
      cleanup();
    }
  });

  it("طرف الطلب لا يرى أزرار الاقتراح ولا المراجعة ولو حمل الدور", () => {
    benefit.data = withProposals();
    proposal(staff(55, ["committee_chair", "proxy_applicant"]));
    expect(screen.queryByRole("button", { name: "راجع الاقتراح" })).toBeNull();
    expect(screen.getByTestId("benefit-party-note").textContent).toContain("أنت طرف في هذا الطلب");
    expect(screen.queryByRole("button", { name: "اعتماد الاقتراح" })).toBeNull();
  });

  it("نوع القاعدة في لوحة الدارس من تسميات 2.11 لكل الأنواع السبعة، والقيمة المجهولة «نوع غير معروف» لا «اقتراح يدوي»", () => {
    const cases: Array<[string, string]> = [
      ["fixed", "مبلغ ثابت"],
      ["percentage", "نسبة من قيمة موثقة"],
      ["caseworker_proposal", "اقتراح يدوي من الدارس"],
      ["table_lookup", "مبلغ من الجدول"],
      ["classification_conditional", "تصنيف مشروط"],
      ["committee_amount_within_cap", "مبلغ تقرره اللجنة ضمن السقف"],
      ["gap_after_insurance", "الفارق بعد التأمين"],
      ["constructor", "نوع غير معروف"],
    ];
    for (const [benefitType, label] of cases) {
      benefit.data = {
        ...baseBenefitData(),
        rule: { benefitType, capAmount: "1000", recipientGuidance: null },
      };
      proposal(staff(7, ["researcher"]));
      expect(screen.getByText("نوع القاعدة:").parentElement?.textContent).toBe(
        `نوع القاعدة: ${label}`
      );
      cleanup();
    }
  });
});
