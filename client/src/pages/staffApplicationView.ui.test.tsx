import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * صفحة الطلب للموظف داخل الغلاف الموحد، وكتلة إجراء دور المشاهد أولًا (تحقق/قرار/إعادة فتح) ثم التقييم والمرفقات
 * والمنفعة مطويةً وسجل الأحداث أخيرًا، والإجراء الرئيسي في ActionBar ثابت، وحالات التحميل والخطأ من المكوّنات المشتركة.
 */
type ApiError = { message: string; data?: Record<string, unknown> } | null;
const api = vi.hoisted(() => ({
  details: undefined as unknown,
  loading: false,
  error: null as ApiError,
  verifyError: null as ApiError,
  ctx: undefined as unknown,
  calls: [] as unknown[],
  refetch: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  user: null as null | { id: number; name: string; roles: string[] },
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  useSearch: () => "",
  useRoute: () => [true, { id: "31" }],
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));
vi.mock("@/const", () => ({ homePathFor: () => "/", startLogin: vi.fn() }));
vi.mock("@/components/SignOutButton", () => ({ default: () => null }));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({
    title,
    subtitle,
    children,
  }: {
    title?: string;
    subtitle?: string;
    children: React.ReactNode;
  }) => (
    <div data-testid="shell">
      <h1>{title}</h1>
      <p data-testid="shell-subtitle">{subtitle}</p>
      {children}
    </div>
  ),
}));
vi.mock("@/components/BenefitProposalPanel", () => ({
  BenefitProposalPanel: () => <div data-testid="benefit-proposal" />,
}));
vi.mock("@/components/BenefitGovernancePanel", () => ({
  BenefitGovernancePanel: () => <div data-testid="benefit-governance" />,
}));
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (name: string) => ({
    useMutation: () => ({
      mutate: (input: unknown) => {
        api.calls.push({ name, input });
      },
      isPending: false,
      error: name === "verify" ? api.verifyError : null,
    }),
  });
  return {
    trpc: {
      applications: {
        details: {
          useQuery: () => ({
            data: api.details,
            isLoading: api.loading,
            error: api.error,
            refetch: api.refetch,
          }),
        },
        decisionContext: { useQuery: () => ({ data: api.ctx, isLoading: false, error: null }) },
        verify: mutation("verify"),
        reopenDecision: mutation("reopenDecision"),
        decide: mutation("decide"),
      },
    },
  };
});

import StaffApplicationView from "@/pages/StaffApplicationView";

const detailsOf = (overrides: Record<string, unknown> = {}) => ({
  application: {
    id: 31,
    referenceCode: "REQ-31",
    state: "under_review",
    requestStatus: "submitted",
    verificationStatus: "not_started",
    eligibilityStatus: "undetermined",
    deliberationStatus: "not_required",
    grantStatus: "undetermined",
    appealStatus: "none",
    supportTypeName: "نفقة شهرية",
    selectedPolicyVersionId: 7,
    applicantUserId: 900,
    submittedByUserId: null,
    assignedCaseWorkerId: null,
    applicantData: { monthlyIncome: 1200 },
    verifiedData: { monthlyIncome: 1200 },
    ...overrides,
  },
  documents: [
    {
      id: 1,
      documentType: "identity",
      originalFilename: "id.pdf",
      storageUrl: "/f/1",
      verificationState: "pending",
    },
  ],
  evaluations: [
    {
      outcome: "eligible",
      totalScore: 80,
      explanation: "شرح",
      factorResults: [
        {
          factorId: "monthlyIncome",
          label: "الدخل",
          score: 8,
          maxScore: 10,
          explanation: "ضمن الحد",
        },
      ],
    },
  ],
  decisions: [],
  reopenings: [],
  deadlines: [],
  events: [{ id: 1, createdAt: new Date("2026-01-01"), message: "قُدّم الطلب" }],
});
const ctx = {
  roundId: 12,
  packageId: 40,
  resultCategory: "majority",
  outcome: "decision_ready",
  scoreMapped: false,
  castingVoteUsed: false,
  allowedResults: ["approved", "rejected"],
  decisionCode: null,
  pendingDecisionCode: null,
  presentationGateReachable: true,
};
const reset = () => {
  cleanup();
  Object.assign(api, {
    details: undefined,
    loading: false,
    error: null,
    verifyError: null,
    ctx: undefined,
    calls: [],
  });
  auth.user = null;
};
const before = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const collapsed = (testId: string) => {
  const el = screen.getByTestId(testId);
  expect(el.tagName).toBe("DETAILS");
  expect((el as HTMLDetailsElement).open).toBe(false);
  return el;
};

describe("صفحة الطلب للموظف: الغلاف الموحد والترتيب والإجراء الثابت", () => {
  afterEach(reset);

  it("تُرسم داخل الغلاف الموحد بعنوان الطلب، بلا ترويسة ثانية", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = detailsOf();
    render(<StaffApplicationView />);
    const shell = screen.getByTestId("shell");
    expect(within(shell).getByRole("heading", { level: 1 }).textContent).toContain("REQ-31");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId("shell-subtitle").textContent).toContain("نفقة شهرية");
  });

  it("الباحث: كتلة التحقق قبل التقييم والمرفقات والمنفعة والسجل، وهذه مطوية والسجل آخرها", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = detailsOf();
    render(<StaffApplicationView />);
    const verify = screen.getByTestId("verify-section");
    const evaluation = collapsed("section-evaluation");
    const attachments = collapsed("section-attachments");
    const benefit = collapsed("section-benefit");
    const log = collapsed("section-events");
    expect(before(screen.getByTestId("staff-axes"), verify)).toBe(true);
    expect(before(verify, evaluation)).toBe(true);
    expect(before(evaluation, attachments)).toBe(true);
    expect(before(attachments, benefit)).toBe(true);
    expect(before(benefit, log)).toBe(true);
    expect(within(benefit).getByTestId("benefit-proposal")).toBeTruthy();
  });

  it("الباحث: «اعتماد التحقق وإعادة الحساب» في ActionBar ثابت مرة واحدة، ويرسل التحقق", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = detailsOf();
    render(<StaffApplicationView />);
    const bar = screen.getByTestId("action-bar");
    const buttons = screen.getAllByRole("button", { name: "اعتماد التحقق وإعادة الحساب" });
    expect(buttons).toHaveLength(1);
    expect(bar.contains(buttons[0])).toBe(true);
    fireEvent.click(buttons[0]);
    expect(api.calls).toHaveLength(1);
    expect((api.calls[0] as { name: string }).name).toBe("verify");
  });

  it("الباحث: فشل التحقق يظهر في منطقة حالة ActionBar، وطرف الطلب يرى سبب التعطيل في الشريط", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = detailsOf();
    api.verifyError = { message: "تعذر حفظ التحقق، حاول مرة أخرى." };
    render(<StaffApplicationView />);
    expect(
      within(screen.getByTestId("action-bar-status")).getByText(/تعذر حفظ التحقق، حاول مرة أخرى\./)
    ).toBeTruthy();
    reset();
    auth.user = { id: 900, name: "باحث طرف", roles: ["researcher"] };
    api.details = detailsOf();
    render(<StaffApplicationView />);
    const bar = screen.getByTestId("action-bar");
    expect(
      (
        within(bar).getByRole("button", {
          name: "اعتماد التحقق وإعادة الحساب",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(within(bar).getByText("لا يجوز لك التحقق من طلب أنت طرف فيه")).toBeTruthy();
  });

  it("رئيس اللجنة: قسم القرار أولًا و«راجع القرار قبل التثبيت» في ActionBar يفتح درج التأكيد", () => {
    auth.user = { id: 6, name: "رئيس", roles: ["committee_chair"] };
    api.details = detailsOf({
      state: "awaiting_decision",
      deliberationStatus: "awaiting_decision",
    });
    api.ctx = ctx;
    render(<StaffApplicationView />);
    const decisionSection = screen.getByTestId("decision-section");
    expect(before(decisionSection, collapsed("section-evaluation"))).toBe(true);
    expect(before(decisionSection, collapsed("section-events"))).toBe(true);
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "نتيجة القرار" })).getByRole("radio", {
        name: "رفض",
      })
    );
    fireEvent.change(screen.getByLabelText("سبب القرار الداخلي"), {
      target: { value: "لا تكفي الأدلة." },
    });
    fireEvent.change(screen.getByLabelText("سبب القرار للمتقدم"), {
      target: { value: "لم تستوفِ الحالة ضوابط الدخل بعد التحقق من المستندات." },
    });
    const review = screen.getByRole("button", { name: "راجع القرار قبل التثبيت" });
    expect(
      within(screen.getByTestId("action-bar")).getByRole("button", {
        name: "راجع القرار قبل التثبيت",
      })
    ).toBe(review);
    expect(screen.getAllByRole("button", { name: "راجع القرار قبل التثبيت" })).toHaveLength(1);
    fireEvent.click(review);
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" })
    ).toBeTruthy();
  });

  it("عرض للاطلاع فقط: لا ActionBar", () => {
    auth.user = { id: 8, name: "مدقق", roles: ["auditor"] };
    api.details = detailsOf();
    render(<StaffApplicationView />);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.getByText(/عرض للاطلاع فقط/)).toBeTruthy();
  });

  it("التحميل والخطأ والفراغ من المكوّنات المشتركة داخل الغلاف", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.loading = true;
    const view = render(<StaffApplicationView />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    expect(screen.getByTestId("shell")).toBeTruthy();
    view.unmount();
    api.loading = false;
    api.error = { message: "تعذر", data: { code: "INTERNAL_SERVER_ERROR" } };
    const second = render(<StaffApplicationView />);
    expect(screen.getByTestId("error-state")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(api.refetch).toHaveBeenCalled();
    second.unmount();
    api.error = null;
    render(<StaffApplicationView />);
    expect(screen.getByTestId("empty-state").textContent).toContain("تعذر العثور على الطلب");
  });
});

describe("أرقام التحقق", () => {
  afterEach(reset);
  const withData = (data: Record<string, unknown>) => {
    const details = detailsOf();
    return { ...details, application: { ...details.application, verifiedData: data } };
  };
  it("الدخل بالأرقام العربية وفاصل الآلاف يُحفظ رقمًا لا null، ولوحة الحقل رقمية", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = withData({ monthlyIncome: "1000", dependents: "2" });
    render(<StaffApplicationView />);
    const income = within(screen.getByTestId("verify-section")).getByDisplayValue(
      "1000"
    ) as HTMLInputElement;
    expect(income.inputMode).toBe("decimal");
    fireEvent.change(income, { target: { value: "١٬٥٠٠" } });
    fireEvent.click(screen.getByRole("button", { name: "اعتماد التحقق وإعادة الحساب" }));
    const input = (api.calls[0] as { input: { verifiedData: Record<string, unknown> } }).input;
    expect(input.verifiedData).toMatchObject({ monthlyIncome: 1500, dependents: 2 });
  });
  it("قيمة لا تُقرأ رقمًا تمنع الحفظ برسالة، ولا تُمحى بصمت", () => {
    auth.user = { id: 5, name: "باحث", roles: ["researcher"] };
    api.details = withData({ monthlyIncome: "1000" });
    render(<StaffApplicationView />);
    fireEvent.change(within(screen.getByTestId("verify-section")).getByDisplayValue("1000"), {
      target: { value: "ألف" },
    });
    expect(within(screen.getByTestId("verify-section")).getByRole("alert").textContent).toContain(
      "اكتب رقمًا"
    );
    const button = screen.getByRole("button", {
      name: "اعتماد التحقق وإعادة الحساب",
    }) as HTMLButtonElement;
    fireEvent.click(button);
    expect(api.calls).toHaveLength(0);
  });
});
