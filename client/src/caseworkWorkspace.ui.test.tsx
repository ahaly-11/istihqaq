import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refetch = vi.fn();
type Viewer = { id: number; name: string; role: "applicant" | "staff"; roles: string[] };
const researcher: Viewer = { id: 7, name: "باحث التجربة", role: "staff", roles: ["researcher"] };
const chair: Viewer = { id: 9, name: "رئيس اللجنة", role: "staff", roles: ["committee_chair"] };
const detailState = vi.hoisted(() => ({
  state: "under_review",
  forbidden: false,
  application: {} as Record<string, unknown>,
  decisions: [] as Array<Record<string, unknown>>,
  committee: false,
  // applications.decisionContext: نتيجة أحدث جولة مغلقة؛ قسم القرار يبني أزراره منها.
  decisionContext: null as unknown,
}));
const closedRound = (overrides: Record<string, unknown> = {}) => ({
  roundId: 12,
  packageId: 40,
  resultCategory: "majority",
  outcome: "decision_ready",
  scoreMapped: false,
  castingVoteUsed: false,
  allowedResults: ["approved", "exception_approved", "rejected", "ineligible", "more_information"],
  decisionCode: null,
  pendingDecisionCode: null,
  presentationGateReachable: true,
  ...overrides,
});
const auth = vi.hoisted(() => ({ user: null as unknown }));
// T13 من مساحة الدراسة: الإحالة إلى اللجنة بدرجها (التوصية والمبلغ الموصى به ومستلمه).
const referral = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
// مراجعة المرفق بتاريخ المستند وتاريخ انتهاء الهوية؛ documents يبدّل مرفقات ملخص الدراسة في الاختبار.
const docReview = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  documents: null as Array<Record<string, unknown>> | null,
}));
const queue = vi.hoisted(() => ({
  options: [] as unknown[],
  tabOptions: [] as unknown[],
  overviewOptions: [] as unknown[],
  overviewForbidden: false,
  overviewApplication: {} as Record<string, unknown>,
  overviewScope: undefined as string | undefined,
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  useRoute: () => [true, { id: "31" }],
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/BenefitProposalPanel", () => ({
  BenefitProposalPanel: ({ viewer }: { viewer?: { id: number } }) => (
    <div data-testid="benefit-proposal-panel">{viewer?.id}</div>
  ),
}));
vi.mock("@/components/BenefitGovernancePanel", () => ({
  BenefitGovernancePanel: () => <div data-testid="benefit-governance-panel" />,
}));
// قسما لهما اختباراتهما (household.ui.test.tsx وitems.ui.test.tsx)؛ هنا التركيب في الصفحة ومدخلاته وحده.
vi.mock("@/components/HouseholdTab", () => ({
  HouseholdTab: ({
    applicationId,
    canWrite,
    lockedReason,
  }: {
    applicationId: number;
    canWrite: boolean;
    lockedReason?: string | null;
  }) => (
    <div data-testid="household-tab">
      {applicationId}:{String(canWrite)}
      {lockedReason ? `:${lockedReason}` : ""}
    </div>
  ),
}));
vi.mock("@/components/ItemsTab", () => ({
  ItemsTab: ({
    applicationId,
    canWrite,
    lockedReason,
  }: {
    applicationId: number;
    canWrite: boolean;
    lockedReason?: string | null;
  }) => (
    <div data-testid="items-tab">
      {applicationId}:{String(canWrite)}
      {lockedReason ? `:${lockedReason}` : ""}
    </div>
  ),
}));
vi.mock("@/components/casework/DeclarationProposals", () => ({ DeclarationProposals: () => null }));
const idleMutation = () => ({
  mutate: vi.fn(),
  mutateAsync: vi.fn(),
  isPending: false,
  error: null,
});
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: auth.user, logout: vi.fn() }) }));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    applications: {
      reviewQueue: {
        useQuery: (_input: unknown, options: unknown) => {
          queue.options.push(options);
          return {
            data: {
              nextCursor: null,
              items: [
                {
                  application: { id: 44, referenceCode: "SUP-DEMO", state: "under_review" },
                  supportTypeName: "سداد إيجار",
                },
              ],
            },
            isLoading: false,
            refetch,
          };
        },
      },
      details: {
        useQuery: () =>
          detailState.forbidden
            ? {
                isLoading: false,
                refetch,
                data: undefined,
                error: { message: "لا يقع هذا الطلب ضمن نطاق دورك.", data: { code: "FORBIDDEN" } },
              }
            : detailState.committee
              ? {
                  isLoading: false,
                  refetch,
                  error: null,
                  data: {
                    application: {
                      id: 31,
                      referenceCode: "مرجع طلب مسجل",
                      supportTypeName: "نفقة شهرية",
                      state: detailState.state,
                      selectedPolicyVersionId: 11,
                      requestStatus: "submitted",
                      verificationStatus: "complete",
                      eligibilityStatus: "meets",
                      deliberationStatus: "in_preparation",
                      grantStatus: "undetermined",
                      appealStatus: "none",
                    },
                    documents: [
                      {
                        id: 5,
                        documentType: "identity",
                        verificationState: "verified",
                        createdAt: "2026-10-01T10:00:00Z",
                      },
                    ],
                    evaluations: [
                      {
                        id: 1,
                        outcome: "eligible",
                        totalScore: "72",
                        explanation: "قراءة اللجنة",
                        factorResults: [],
                      },
                    ],
                    decisions: [],
                    events: [{ id: 9, eventType: "submitted", createdAt: "2026-10-01T10:00:00Z" }],
                    reopenings: [],
                    deadlines: [
                      { id: 3, kind: "completion", status: "open", dueAt: "2026-10-20T20:59:59Z" },
                    ],
                  },
                }
              : {
                  isLoading: false,
                  refetch,
                  error: null,
                  data: {
                    application: {
                      id: 31,
                      referenceCode: "مرجع طلب مسجل",
                      supportTypeName: "نفقة شهرية",
                      state: detailState.state,
                      selectedPolicyVersionId: 11,
                      applicantData: {},
                      verifiedData: {},
                      applicantUserId: 100,
                      submittedByUserId: null,
                      proxyCapacity: null,
                      proxyCapacityNote: null,
                      assignedCaseWorkerId: 70,
                      ...detailState.application,
                    },
                    documents: [
                      {
                        id: 5,
                        documentType: "identity",
                        originalFilename: "هوية.pdf",
                        storageUrl: "/files/5",
                        verificationState: "pending",
                      },
                    ],
                    evaluations: [],
                    decisions: detailState.decisions,
                    events: [],
                    reopenings: [],
                  },
                },
      },
      verify: { useMutation: () => idleMutation() },
      decide: { useMutation: () => idleMutation() },
      decisionContext: {
        useQuery: () => ({
          data: detailState.decisionContext ?? closedRound(),
          isLoading: false,
          error: null,
        }),
      },
      reopenDecision: { useMutation: () => idleMutation() },
      requestCompletion: { useMutation: () => idleMutation() },
      resumeClosed: { useMutation: () => idleMutation() },
    },
    supportTypes: { list: { useQuery: () => ({ data: [{ id: 2, name: "سداد إيجار" }] }) } },
    workflow: {
      deadlines: { useQuery: () => ({ data: undefined }) },
      queue: {
        useInfiniteQuery: (_input: unknown, options: { enabled?: boolean }) => {
          queue.tabOptions.push(options);
          return {
            data:
              options.enabled === false
                ? undefined
                : {
                    pages: [
                      {
                        items: [
                          {
                            id: 44,
                            referenceCode: "SUP-DEMO",
                            supportTypeId: 2,
                            state: "under_review",
                          },
                        ],
                        nextCursor: null,
                      },
                    ],
                  },
            isLoading: false,
            error: null,
            refetch,
            hasNextPage: false,
            fetchNextPage: vi.fn(),
            isFetchingNextPage: false,
          };
        },
      },
    },
    criteria: {
      getVersion: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
    },
    policyCatalog: {
      listFields: {
        useQuery: () => ({
          data: [{ id: 1, key: "monthlyIncome", name: "إجمالي الدخل الشهري", unitLabel: "ريال" }],
        }),
      },
    },
    casework: {
      overview: {
        useQuery: (_input: unknown, options: unknown) => {
          queue.overviewOptions.push(options);
          return queue.overviewForbidden
            ? {
                data: undefined,
                error: {
                  message: "هذا الطلب خارج نطاق دورك في هذه المرحلة.",
                  data: { code: "FORBIDDEN" },
                },
                refetch,
              }
            : {
                data: {
                  ...(queue.overviewScope ? { scope: queue.overviewScope } : {}),
                  application: {
                    id: 44,
                    referenceCode: "SUP-DEMO",
                    applicantUserId: 100,
                    submittedByUserId: null,
                    ...queue.overviewApplication,
                  },
                  facts: [],
                  evidence: [
                    { id: 2, title: "إثبات الدخل", evidenceType: "وثيقة", state: "requested" },
                  ],
                  tasks: [
                    {
                      id: 3,
                      title: "مراجعة الدخل",
                      status: "open",
                      priority: "normal",
                      taskType: "verify_fact",
                    },
                    { id: 4, title: "مهمة قديمة", status: "completed", priority: "normal" },
                  ],
                  documents: docReview.documents ?? [
                    { id: 8, originalFilename: "عقد.pdf", verificationState: "pending" },
                  ],
                },
                error: null,
                refetch,
              };
        },
      },
      recordFact: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      createEvidence: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      reviewEvidence: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      reviewDocument: {
        useMutation: () => ({ mutateAsync: docReview.mutateAsync, isPending: false }),
      },
      createTask: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      updateTask: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      applyPolicyFacts: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      recordVerificationAttempt: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      referToCommittee: {
        useMutation: () => ({ mutateAsync: referral.mutateAsync, isPending: false }),
      },
    },
  },
}));

import CaseworkWorkspace, {
  documentDateHint,
  recordedDocumentDate,
  referralFormIssue,
  taskTypeLabel,
} from "@/pages/CaseworkWorkspace";
import ApplicationDetail from "@/pages/ApplicationDetail";

const as = (viewer: Viewer | null) => {
  auth.user = viewer;
};
const resetState = () => {
  cleanup();
  vi.clearAllMocks();
  detailState.committee = false;
  detailState.state = "under_review";
  detailState.forbidden = false;
  detailState.application = {};
  detailState.decisions = [];
  detailState.decisionContext = null;
  queue.options = [];
  queue.tabOptions = [];
  queue.overviewOptions = [];
  docReview.documents = null;
  queue.overviewForbidden = false;
  queue.overviewApplication = {};
  queue.overviewScope = undefined;
  auth.user = null;
  window.history.replaceState(null, "", "/");
};
const openWorkspaceApplication = () => {
  window.history.replaceState(null, "", "/casework?applicationId=44");
  render(<CaseworkWorkspace />);
};

describe("مساحة دراسة الحالة على الجوال", () => {
  afterEach(resetState);

  it("تعرض للباحث الحدود والحقائق والأدلة والمهام على عرض 320 بكسل", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
    as(researcher);
    openWorkspaceApplication();
    expect(screen.getByText("حقائق وأدلة ومهام، لا قرار آلي جديد")).toBeTruthy();
    expect(screen.getByText("حقيقة جديدة")).toBeTruthy();
    expect(screen.getByText("دليل مطلوب")).toBeTruthy();
    expect(screen.getByText("مهمة دراسة")).toBeTruthy();
    expect(screen.getByText("توثيق مرفقات الطلب")).toBeTruthy();
    expect(screen.getByText(/لا تنشر سياسة ولا تقرر قبولًا/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "اعتماد الحقائق وإعادة قراءة السياسة" }).className
    ).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "تسجيل الاستلام" }).className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "بدء المهمة" })).toBeTruthy();
    expect(screen.queryByText(/عرض للاطلاع فقط/)).toBeNull();
  });
});

describe("صلاحيات مساحة دراسة الحالة حسب الدور", () => {
  afterEach(resetState);

  it("عضو اللجنة يطلع على السجلات دون أي إجراء تحقق أو توصية", () => {
    as({ id: 11, name: "عضو لجنة", role: "staff", roles: ["committee_member"] });
    openWorkspaceApplication();
    expect(screen.getByText(/عرض للاطلاع فقط/)).toBeTruthy();
    expect(screen.queryByText("حقيقة جديدة")).toBeNull();
    expect(screen.queryByText("دليل مطلوب")).toBeNull();
    expect(screen.queryByText("مهمة دراسة")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "اعتماد الحقائق وإعادة قراءة السياسة" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "تسجيل الاستلام" })).toBeNull();
    expect(screen.queryByRole("button", { name: "بدء المهمة" })).toBeNull();
    expect(screen.queryByRole("button", { name: "توثيق المرفق" })).toBeNull();
    expect(screen.getByText("إثبات الدخل")).toBeTruthy();
    expect(screen.getByRole("button", { name: "فتح بطاقة الطلب والقرار" })).toBeTruthy();
  });

  it("المدقق يقرأ ولا يعدّل", () => {
    as({ id: 12, name: "مدقق", role: "staff", roles: ["auditor"] });
    openWorkspaceApplication();
    expect(screen.getByText(/عرض للاطلاع فقط/)).toBeTruthy();
    expect(screen.queryByText("حقيقة جديدة")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "اعتماد الحقائق وإعادة قراءة السياسة" })
    ).toBeNull();
  });

  it("المالية ومدير النظام لا يرون المساحة ولا يُطلب منهم تحميل الطلبات", () => {
    for (const roles of [["finance"], ["system_admin"]]) {
      as({ id: 13, name: "موظف", role: "staff", roles });
      render(<CaseworkWorkspace />);
      expect(screen.getByRole("alert").textContent).toContain(
        "لا تملك صلاحية الاطلاع على دراسة الحالة"
      );
      expect(screen.queryByRole("button", { name: /SUP-DEMO/ })).toBeNull();
      // reviewQueue يكتب صف non_presentation_source للرئيس بالامتداد، فخيارات الاستعلام الكاتب معه دائمًا.
      expect(queue.options.at(-1)).toEqual({
        enabled: false,
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      });
      expect((queue.tabOptions.at(-1) as { enabled?: boolean }).enabled).toBe(false);
      cleanup();
    }
  });

  it("لا يُطلب ملخص دراسة الحالة لمن لا يملك قراءتها ولو جاء رقم الطلب في الرابط", () => {
    window.history.replaceState(null, "", "/casework?applicationId=44");
    as({ id: 13, name: "مالية", role: "staff", roles: ["finance"] });
    render(<CaseworkWorkspace />);
    expect(queue.overviewOptions.length).toBeGreaterThan(0);
    expect(
      queue.overviewOptions.every(option => (option as { enabled: boolean }).enabled === false)
    ).toBe(true);
  });

  it("يعرض لعضو اللجنة سبب رفض الخادم عرض دراسة طلب خارج نطاقه بدل التحميل الدائم", () => {
    as({ id: 11, name: "عضو لجنة", role: "staff", roles: ["committee_member"] });
    queue.overviewForbidden = true;
    openWorkspaceApplication();
    expect(screen.getByTestId("casework-overview-error").textContent).toContain(
      "هذا الطلب خارج نطاق دورك"
    );
    expect(screen.queryByText(/يجري التحميل…/)).toBeNull();
  });

  it("الباحث الذي أدخل الطلب بالنيابة يرى سبب المنع ولا تظهر له أدوات الدراسة", () => {
    as({ id: 55, name: "باحث", role: "staff", roles: ["researcher", "proxy_applicant"] });
    queue.overviewApplication = { submittedByUserId: 55 };
    openWorkspaceApplication();
    expect(screen.getByTestId("casework-party-note").textContent).toContain("لمن أدخله بالنيابة");
    expect(screen.queryByText("حقيقة جديدة")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "اعتماد الحقائق وإعادة قراءة السياسة" })
    ).toBeNull();
  });
});

describe("قسما الأسرة والبنود في مساحة الدراسة", () => {
  afterEach(resetState);

  it("يُركَّبان للباحث بنطاق الدراسة برقم الطلب، والكتابة لمن يملك التحقق وليس طرفًا", () => {
    as(researcher);
    queue.overviewScope = "casework";
    openWorkspaceApplication();
    expect(screen.getByTestId("household-tab").textContent).toBe("44:true");
    expect(screen.getByTestId("items-tab").textContent).toBe("44:true");
  });

  it("القراءة الشاملة (all) تراهما للاطلاع بلا كتابة لمن لا يملك التحقق", () => {
    as({ id: 12, name: "مدقق", role: "staff", roles: ["auditor"] });
    queue.overviewScope = "all";
    openWorkspaceApplication();
    expect(screen.getByTestId("household-tab").textContent).toBe("44:false");
    expect(screen.getByTestId("items-tab").textContent).toBe("44:false");
  });

  it("لا يُركَّبان لنطاق اللجنة ولا قبل وصول نطاق الطلب من الخادم، فلا يُطلب ما يرفضه الخادم (privacy-and-retention)", () => {
    as({ id: 11, name: "عضو لجنة", role: "staff", roles: ["committee_member"] });
    queue.overviewScope = "committee";
    openWorkspaceApplication();
    expect(screen.queryByTestId("household-tab")).toBeNull();
    expect(screen.queryByTestId("items-tab")).toBeNull();
    cleanup();
    as(researcher);
    queue.overviewScope = undefined;
    openWorkspaceApplication();
    expect(screen.queryByTestId("household-tab")).toBeNull();
  });

  it("طلب بقرار نهائي (معتمد): القسمان للاطلاع بلا كتابة، ومعهما سبب القفل final_state_locked بدل رفض الخادم بعد ملء النموذج", () => {
    as(researcher);
    queue.overviewScope = "casework";
    for (const state of ["approved", "rejected", "ineligible", "closed"]) {
      queue.overviewApplication = { state };
      openWorkspaceApplication();
      expect(screen.getByTestId("household-tab").textContent, state).toBe(
        "44:false:صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
      );
      expect(screen.getByTestId("items-tab").textContent, state).toBe(
        "44:false:صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
      );
      cleanup();
    }
    queue.overviewApplication = { state: "under_review" };
    openWorkspaceApplication();
    expect(screen.getByTestId("household-tab").textContent).toBe("44:true");
  });

  it("طرف الطلب بنطاق الدراسة لا يكتب في الأسرة ولا البنود", () => {
    as({ id: 55, name: "باحث", role: "staff", roles: ["researcher", "proxy_applicant"] });
    queue.overviewScope = "casework";
    queue.overviewApplication = { submittedByUserId: 55 };
    openWorkspaceApplication();
    expect(screen.getByTestId("household-tab").textContent).toBe("44:false");
    expect(screen.getByTestId("items-tab").textContent).toBe("44:false");
  });
});

describe("نموذج القرار في تفاصيل الطلب", () => {
  afterEach(resetState);
  const reviewButton = () =>
    screen.queryByRole("button", { name: "راجع القرار قبل التثبيت" }) as HTMLButtonElement | null;

  it("بلا جولة مغلقة بنتيجة محتسبة: يشرح أن الطلب غير جاهز ولا أزرار قرار", () => {
    as(chair);
    detailState.state = "submitted";
    detailState.decisionContext = closedRound({
      roundId: null,
      packageId: null,
      resultCategory: null,
      outcome: null,
      allowedResults: ["more_information"],
    });
    render(<ApplicationDetail />);
    expect(screen.getByText(/ليس جاهزًا للقرار بعد/)).toBeTruthy();
    expect(reviewButton()).toBeNull();
  });

  it("لا حقول أرقام تصويت: التعادل يُقرأ من الجولة (voting-rules) ولا يظهر إلا ما يقبله الخادم", () => {
    as(chair);
    detailState.decisionContext = closedRound({
      resultCategory: "tie",
      outcome: "needs_represent",
      allowedResults: ["more_information"],
    });
    render(<ApplicationDetail />);
    expect(screen.queryByPlaceholderText(/عدد أعضاء التصويت|عدد أصوات الاعتماد/)).toBeNull();
    expect(screen.getByTestId("decision-round-result").textContent).toContain("تعادل");
    expect(screen.queryByRole("radio", { name: "اعتماد" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "طلب معلومات" }));
    fireEvent.change(screen.getByLabelText("سبب القرار الداخلي"), {
      target: { value: "يلزم إثبات دخل حديث." },
    });
    expect(reviewButton()!.disabled).toBe(false);
    expect(reviewButton()!.className).toContain("min-h-11");
  });
});

describe("ما يظهر في تفاصيل الطلب حسب الصلاحية وفصل الواجبات", () => {
  afterEach(resetState);
  const decisionForm = () => screen.queryByText("قرار اللجنة من نتيجة الجولة");
  const reopenForm = () => screen.queryByText("إعادة فتح قرار موثقة");
  const verifyForm = () => screen.queryByText("تحقق دارس الحالة");

  it("رئيس اللجنة يرى نموذج القرار دون التحقق أو إعادة الفتح", () => {
    as(chair);
    render(<ApplicationDetail />);
    expect(decisionForm()).toBeTruthy();
    expect(verifyForm()).toBeNull();
    expect(reopenForm()).toBeNull();
    expect(screen.queryByLabelText("حالة تحقق المرفق")).toBeNull();
  });

  it("الباحث يرى التحقق ولا يرى القرار ولا إعادة الفتح", () => {
    as(researcher);
    render(<ApplicationDetail />);
    expect(verifyForm()).toBeTruthy();
    expect(screen.getByLabelText("حالة تحقق المرفق")).toBeTruthy();
    expect(decisionForm()).toBeNull();
    expect(reopenForm()).toBeNull();
    expect(screen.getByTestId("benefit-proposal-panel").textContent).toBe("7");
  });

  it("عضو اللجنة والمدقق يطلعان فقط: لا تحقق ولا قرار ولا إعادة فتح", () => {
    for (const roles of [["committee_member"], ["auditor"]]) {
      as({ id: 20, name: "موظف", role: "staff", roles });
      render(<ApplicationDetail />);
      expect(screen.getAllByText(/للاطلاع فقط/).length).toBeGreaterThan(0);
      expect(decisionForm()).toBeNull();
      expect(reopenForm()).toBeNull();
      expect(verifyForm()).toBeNull();
      expect(screen.getByTestId("benefit-proposal-panel")).toBeTruthy();
      cleanup();
    }
  });

  it("الباحث الذي درس الطلب ويحمل رئاسة اللجنة يُشرح له منع تسجيل القرار (القاعدة 2)", () => {
    as({ id: 70, name: "باحث ورئيس", role: "staff", roles: ["researcher", "committee_chair"] });
    render(<ApplicationDetail />);
    fireEvent.click(screen.getByRole("radio", { name: "طلب معلومات" }));
    fireEvent.change(screen.getByLabelText("سبب القرار الداخلي"), {
      target: { value: "استوفت الحالة ضوابط الأهلية." },
    });
    expect(screen.getByTestId("sod-decide-researcher").textContent).toContain(
      "التوصية منفصلة عن القرار"
    );
    expect(
      (screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("صاحب الاعتماد يرى إعادة الفتح دون نموذج القرار؛ وصاحب القرار يرى القاعدة 3 تنبيهًا والزر متاح فيقرر الخادم بالاحتياطي (reopen_by_decision_party)", () => {
    detailState.state = "approved";
    detailState.decisions = [{ id: 1, decidedByUserId: 30, result: "approved" }];
    as({ id: 30, name: "صاحب اعتماد", role: "staff", roles: ["approval_authority"] });
    render(<ApplicationDetail />);
    expect(reopenForm()).toBeTruthy();
    expect(decisionForm()).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/سبب إعادة الفتح/), {
      target: { value: "ظهرت واقعة جديدة موثقة تستوجب دراسة الحالة من جديد." },
    });
    expect(screen.getByTestId("sod-reopen-decider").textContent).toContain("صاحب اعتماد آخر");
    expect(screen.getByTestId("sod-reopen-decider").textContent).toContain("استثناءً معلنًا");
    expect(
      (screen.getByRole("button", { name: /فتح المراجعة الموثقة/ }) as HTMLButtonElement).disabled
    ).toBe(false);
    cleanup();
    as({ id: 31, name: "صاحب اعتماد آخر", role: "staff", roles: ["approval_authority"] });
    render(<ApplicationDetail />);
    fireEvent.change(screen.getByPlaceholderText(/سبب إعادة الفتح/), {
      target: { value: "ظهرت واقعة جديدة موثقة تستوجب دراسة الحالة من جديد." },
    });
    expect(screen.queryByTestId("sod-reopen-decider")).toBeNull();
    expect(
      (screen.getByRole("button", { name: /فتح المراجعة الموثقة/ }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("من أدخل الطلب بالنيابة لا يتحقق منه ولو حمل دور الباحث (القاعدة 1)", () => {
    detailState.application = { submittedByUserId: 55, proxyCapacity: "social_worker" };
    as({ id: 55, name: "أخصائي", role: "staff", roles: ["researcher", "proxy_applicant"] });
    render(<ApplicationDetail />);
    expect(screen.getByTestId("sod-verify").textContent).toContain("لمن أدخله بالنيابة");
    expect(
      (screen.getByRole("button", { name: /اعتماد التحقق وإعادة الحساب/ }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(screen.queryByLabelText("حالة تحقق المرفق")).toBeNull();
    expect(screen.getByTestId("proxy-note").textContent).toContain("أدخلتَ هذا الطلب بالنيابة");
  });

  it("المتقدم يرى أن الطلب قُدّم نيابةً عنه وصفة المدخل، دون أي أداة موظف", () => {
    detailState.application = {
      submittedByUserId: 55,
      proxyCapacity: "relative",
      proxyCapacityNote: "ابن المستفيد",
    };
    as({ id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] });
    render(<ApplicationDetail />);
    expect(screen.getByTestId("proxy-note").textContent).toContain(
      "قُدّم هذا الطلب نيابةً عنك بصفة «قريب»"
    );
    expect(screen.getByTestId("proxy-note").textContent).toContain("ابن المستفيد");
    expect(screen.queryByText("قبل تنفيذ أي زر: ماذا سيتغير في هذا الطلب؟")).toBeNull();
    expect(verifyForm()).toBeNull();
    expect(decisionForm()).toBeNull();
    expect(screen.queryByTestId("benefit-proposal-panel")).toBeNull();
  });

  it("توضيح صفة المدخل واسم المرفق نصان كتبهما إنسان يراهما الموظف كما كُتبا ولو بحروف لاتينية", () => {
    detailState.application = {
      submittedByUserId: 55,
      proxyCapacity: "relative",
      proxyCapacityNote: "ابن المستفيد، وكالة رقم A-778 من MOJ",
    };
    as(chair);
    render(<ApplicationDetail />);
    expect(screen.getByTestId("proxy-note").textContent).toContain(
      "توضيح الصفة: ابن المستفيد، وكالة رقم A-778 من MOJ"
    );
    expect(screen.getByTestId("proxy-note").textContent).not.toContain("توضيح مسجل");
    expect(screen.getByRole("link", { name: /هوية\.pdf/ })).toBeTruthy();
    expect(document.body.textContent).not.toContain("اسم مرفق مسجل");
  });

  it("الموظف يرى صفة مدخل الطلب بالنيابة", () => {
    detailState.application = { submittedByUserId: 55, proxyCapacity: "guardian" };
    as(chair);
    render(<ApplicationDetail />);
    expect(screen.getByTestId("proxy-note").textContent).toContain("بصفة «ولي أو وصي»");
  });

  it("يعرض للموظف محاور الطلب بالعربية وسبب التوقف برسالة الموظف، ولا يخمّن محاور لصف بلا أعمدتها", () => {
    detailState.application = {
      requestStatus: "submitted",
      verificationStatus: "incomplete",
      eligibilityStatus: "needs_study",
      deliberationStatus: "not_required",
      grantStatus: "undetermined",
      appealStatus: "none",
      stopReasonCode: "missing_documents",
    };
    detailState.state = "awaiting_documents";
    as(researcher);
    render(<ApplicationDetail />);
    const axes = screen.getByTestId("staff-axes");
    // بطاقة المحاور مطوية افتراضيًا؛ يفتحها الموظف ليقرأ المحاور.
    expect(within(axes).getByRole("button").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(axes).getByRole("button"));
    expect(axes.textContent).toContain("ناقص");
    expect(axes.textContent).toContain("بحاجة دراسة");
    expect(screen.getByTestId("staff-stop-reason").textContent).toContain(
      "ينقص الطلب مستندات مطلوبة"
    );
    expect(screen.queryByText("missing_documents")).toBeNull();
    cleanup();
    detailState.application = {};
    render(<ApplicationDetail />);
    expect(screen.queryByTestId("staff-axes")).toBeNull();
    expect(screen.queryByTestId("staff-stop-reason")).toBeNull();
  });

  it("إسقاط اللجنة (بلا اسم المرفق ومساره ولا verifiedData): تعمل الصفحة وقسم القرار من الجولة، ولا يُعرض رابط مستند", () => {
    detailState.committee = true;
    as(chair);
    render(<ApplicationDetail />);
    expect(screen.getByText("قرار اللجنة من نتيجة الجولة")).toBeTruthy();
    expect(screen.getByTestId("document-no-file").textContent).toContain("لا يُفتح المستند نفسه");
    expect(screen.queryByRole("link", { name: /الهوية/ })).toBeNull();
    expect(screen.getByText("النتيجة")).toBeTruthy();
    expect(screen.getByTestId("staff-completion-deadline")).toBeTruthy();
  });

  it("الجاهزية من محور المداولة والجولة المغلقة: «قيد الإعداد» غير جاهز، و«بانتظار القرار» جاهز بأزراره", () => {
    as(chair);
    detailState.application = {
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "in_preparation",
      grantStatus: "undetermined",
      appealStatus: "none",
    };
    render(<ApplicationDetail />);
    expect(screen.getByText(/ليس جاهزًا للقرار بعد/)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "اعتماد" })).toBeNull();
    cleanup();
    detailState.application = {
      ...detailState.application,
      deliberationStatus: "awaiting_decision",
    };
    detailState.state = "committee_voting";
    render(<ApplicationDetail />);
    expect(screen.queryByText(/ليس جاهزًا للقرار بعد/)).toBeNull();
    expect(screen.getByRole("radio", { name: "اعتماد" })).toBeTruthy();
  });

  it("يعرض حالة منع واضحة عند رفض الخادم عرض الطلب (المالية مثلًا)", () => {
    detailState.forbidden = true;
    as({ id: 40, name: "المالية", role: "staff", roles: ["finance"] });
    render(<ApplicationDetail />);
    expect(screen.getByRole("alert").textContent).toContain("لا يمكنك عرض هذا الطلب");
    expect(screen.getByRole("alert").textContent).toContain("لا يقع هذا الطلب ضمن نطاق دورك.");
    expect(screen.getByRole("button", { name: "العودة إلى صفحتي" }).className).toContain(
      "min-h-11"
    );
  });
});

describe("ترتيب شاشة دراسة الحالة على الجوال", () => {
  afterEach(resetState);

  it("الطابور مطوي ما دام طلب مختارًا، و«تغيير الطلب» يعيده", () => {
    as(researcher);
    openWorkspaceApplication();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "تغيير الطلب" }));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تغيير الطلب" })).toBeNull();
  });

  it("نموذج «حقيقة جديدة» قبل المرفقات والأدلة والمهام، والنماذج الثانوية مطوية", () => {
    as(researcher);
    openWorkspaceApplication();
    const factForm = screen.getByTestId("fact-form");
    const documents = screen.getByText("توثيق مرفقات الطلب");
    expect(
      factForm.compareDocumentPosition(documents) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    for (const title of [
      "دليل مطلوب",
      "مهمة دراسة",
      "توثيق مرفقات الطلب",
      "سجل الحقائق والأدلة والمهام",
    ]) {
      expect((screen.getByText(title).closest("details") as HTMLDetailsElement).open).toBe(false);
    }
    expect((factForm as HTMLDetailsElement).open).toBe(false);
  });

  it("الإجراء الرئيسي في ActionBar: «حفظ الحقيقة» حين يبدأ تسجيل حقيقة، ولا شريط قبل ذلك بلا إجراء رئيسي آخر", () => {
    as(researcher);
    openWorkspaceApplication();
    expect(screen.queryByTestId("action-bar")).toBeNull();
    fireEvent.change(screen.getByLabelText("مفهوم من القاموس"), {
      target: { value: "monthlyIncome" },
    });
    const bar = screen.getByTestId("action-bar");
    expect(
      (within(bar).getByRole("button", { name: "حفظ الحقيقة" }) as HTMLButtonElement).className
    ).toContain("min-h-11");
    expect((screen.getByTestId("fact-form") as HTMLDetailsElement).open).toBe(true);
  });
  it("شريط الإجراء الخارجي لا يُخفى إلا ما دام شريط الإقرارات قابلًا للظهور (details مفتوح)", () => {
    as(researcher);
    openWorkspaceApplication();
    fireEvent.change(screen.getByLabelText("مفهوم من القاموس"), {
      target: { value: "monthlyIncome" },
    });
    const wrapper = screen.getByTestId("action-bar").parentElement as HTMLElement;
    expect(wrapper.className).toContain("details[open]_[data-testid=declaration-proposals]");
  });
});

/** محاور طلب اكتمل تحققه وقُرئت سياسته ولم يُحل بعد: من بطاقة T13 (refer_to_committee.from). */
const READY_FOR_REFERRAL = {
  requestStatus: "submitted",
  verificationStatus: "complete",
  eligibilityStatus: "meets",
  deliberationStatus: "not_required",
  grantStatus: "undetermined",
  appealStatus: "none",
};

describe("الإحالة إلى اللجنة من مساحة الدراسة (T13)", () => {
  afterEach(resetState);

  it("الطلب الجاهز للإحالة: «إحالة إلى اللجنة» الإجراء الرئيسي، والدرج يرسل التوصية والمبلغ الموصى به ومستلمه بمفتاح منع تكرار", async () => {
    as(researcher);
    queue.overviewApplication = READY_FOR_REFERRAL;
    referral.mutateAsync.mockResolvedValue({ success: true, packageId: 9 });
    openWorkspaceApplication();
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "إحالة إلى اللجنة" })
    );
    const sheet = screen.getByRole("dialog", { name: "إحالة الطلب إلى اللجنة" });
    const send = () =>
      within(sheet).getByRole("button", { name: "إحالة إلى اللجنة" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    expect(sheet.textContent).toContain("اكتب توصيتك للجنة في 20 حرفًا على الأقل.");
    const amount = within(sheet).getByLabelText(/المبلغ الموصى به/) as HTMLInputElement;
    expect(amount.getAttribute("inputmode")).toBe("decimal");
    expect(amount.getAttribute("dir")).toBe("ltr");
    fireEvent.change(within(sheet).getByLabelText("توصية الباحث للجنة"), {
      target: { value: "تحققت من الدين وكشف الدائن، وأوصي بسداده للدائن مباشرة." },
    });
    fireEvent.change(amount, { target: { value: "30,000" } });
    fireEvent.change(within(sheet).getByLabelText(/مستلم المنفعة المتوقع/), {
      target: { value: "creditor" },
    });
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    await vi.waitFor(() => expect(referral.mutateAsync).toHaveBeenCalledTimes(1));
    expect(referral.mutateAsync).toHaveBeenCalledWith({
      applicationId: 44,
      recommendationText: "تحققت من الدين وكشف الدائن، وأوصي بسداده للدائن مباشرة.",
      recommendedAmount: 30000,
      recipientType: "creditor",
      idempotencyKey: expect.any(String),
    });
    // النص الظاهر «ملف عرض ثابت» بدل «حزمة مجمّدة».
    expect(await screen.findByText(/أُحيل الطلب إلى اللجنة بملف عرض ثابت/)).toBeTruthy();
  });

  it("رفض الخادم (مبلغ نفقة دون الحد الأدنى) يظهر في الدرج برسالته وسبب توقفه، ولا يُغلق الدرج", async () => {
    as(researcher);
    queue.overviewApplication = READY_FOR_REFERRAL;
    referral.mutateAsync.mockRejectedValue(
      Object.assign(
        new Error(
          "مبلغ النفقة حسب الجدول دون أقل مبلغ للنفقة في المعيار، فلا تستحق الأسرة النفقة ولا يُعرض الطلب على اللجنة. يسجّل الرئيس قرار عدم العرض بهذا السبب."
        ),
        { data: { workflow: { stops: ["presentation_gate_below"] } } }
      )
    );
    openWorkspaceApplication();
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "إحالة إلى اللجنة" })
    );
    const sheet = screen.getByRole("dialog", { name: "إحالة الطلب إلى اللجنة" });
    fireEvent.change(within(sheet).getByLabelText("توصية الباحث للجنة"), {
      target: { value: "درست الحالة وتحققت من الدخل والمعالين، وأوصي بعرضها على اللجنة." },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "إحالة إلى اللجنة" }));
    await vi.waitFor(() =>
      expect(within(sheet).getByTestId("referral-failure").textContent).toContain(
        "دون أقل مبلغ للنفقة"
      )
    );
    expect(screen.getByRole("dialog", { name: "إحالة الطلب إلى اللجنة" })).toBeTruthy();
    expect(sheet.textContent).toContain("قرار عدم العرض");
  });

  it("لا إحالة قبل اكتمال التحقق، ولا لمن لا يملك التوصية (عضو اللجنة)", () => {
    as(researcher);
    queue.overviewApplication = { ...READY_FOR_REFERRAL, verificationStatus: "in_progress" };
    openWorkspaceApplication();
    expect(screen.queryByRole("button", { name: "إحالة إلى اللجنة" })).toBeNull();
    cleanup();
    as({ id: 11, name: "عضو لجنة", role: "staff", roles: ["committee_member"] });
    queue.overviewApplication = READY_FOR_REFERRAL;
    openWorkspaceApplication();
    expect(screen.queryByRole("button", { name: "إحالة إلى اللجنة" })).toBeNull();
  });

  it("خلل النموذج: توصية قصيرة، ومبلغ ملتبس أو غير موجب، والمبلغ الفارغ مقبول", () => {
    expect(referralFormIssue({ recommendationText: "قصيرة", amountText: "" })).toContain("20 حرفًا");
    const text = "درست الحالة وتحققت من الدخل والمعالين والمرفقات.";
    expect(referralFormIssue({ recommendationText: text, amountText: "" })).toBeNull();
    expect(referralFormIssue({ recommendationText: text, amountText: "1,500.50" })).toBeNull();
    expect(referralFormIssue({ recommendationText: text, amountText: "12,50" })).toContain(
      "ملتبسة"
    );
    expect(referralFormIssue({ recommendationText: text, amountText: "0" })).toContain(
      "رقمًا موجبًا"
    );
    expect(referralFormIssue({ recommendationText: text, amountText: "abc" })).toContain(
      "رقمًا موجبًا"
    );
  });
});

// تاريخ المستند وتاريخ انتهاء الهوية يصلان إلى مراجعة المرفق إن مُلئا فقط.
describe("تاريخ المستند وتاريخ انتهائه في مراجعة المرفق", () => {
  afterEach(resetState);

  it("مرفق الهوية: يُرسل تاريخ المستند وتاريخ انتهاء الهوية مع التوثيق", async () => {
    docReview.documents = [
      {
        id: 8,
        documentType: "identity",
        originalFilename: "هوية.pdf",
        verificationState: "pending",
      },
    ];
    as(researcher);
    openWorkspaceApplication();
    fireEvent.change(screen.getByPlaceholderText("سبب التحقق أو الرفض"), {
      target: { value: "مطابقة للأصل" },
    });
    fireEvent.change(screen.getByLabelText("تاريخ المستند (اختياري)"), {
      target: { value: "2026-09-01" },
    });
    fireEvent.change(screen.getByLabelText("تاريخ انتهاء الهوية (اختياري)"), {
      target: { value: "2030-01-15" },
    });
    expect(screen.getByText(/انتهت الهوية قبل يوم القرار/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "توثيق المرفق" }));
    await vi.waitFor(() => expect(docReview.mutateAsync).toHaveBeenCalledTimes(1));
    expect(docReview.mutateAsync).toHaveBeenCalledWith({
      documentId: 8,
      verificationState: "verified",
      reviewerNote: "مطابقة للأصل",
      documentDate: "2026-09-01",
      expiresAt: "2030-01-15",
    });
  });

  it("مستند الدخل: لا حقل لانتهاء الهوية، وتاريخ المستند يُرسل مع الرفض", async () => {
    docReview.documents = [
      {
        id: 9,
        documentType: "salary_certificate",
        originalFilename: "تعريف.pdf",
        verificationState: "pending",
      },
    ];
    as(researcher);
    openWorkspaceApplication();
    expect(screen.queryByLabelText("تاريخ انتهاء الهوية (اختياري)")).toBeNull();
    expect(screen.getByText(/عمر مستند الدخل يُحسب من هذا التاريخ/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("سبب التحقق أو الرفض"), {
      target: { value: "مستند قديم" },
    });
    fireEvent.change(screen.getByLabelText("تاريخ المستند (اختياري)"), {
      target: { value: "2026-03-10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "رفض المرفق" }));
    await vi.waitFor(() => expect(docReview.mutateAsync).toHaveBeenCalledTimes(1));
    expect(docReview.mutateAsync).toHaveBeenCalledWith({
      documentId: 9,
      verificationState: "rejected",
      reviewerNote: "مستند قديم",
      documentDate: "2026-03-10",
    });
  });

  // سطر الأثر يطابق الخادم: عمر المستند لمستند الدخل وحده، والتاريخ المسجل يُعرض ويبقى إن تُرك الحقل فارغًا.
  it("مرفق غير الدخل: سطر الأثر لا يذكر عمر مستند الدخل", () => {
    docReview.documents = [
      {
        id: 10,
        documentType: "rent_contract",
        originalFilename: "عقد.pdf",
        verificationState: "pending",
      },
    ];
    as(researcher);
    openWorkspaceApplication();
    expect(screen.queryByText(/عمر مستند الدخل/)).toBeNull();
    expect(screen.getByText(/يُحفظ مع المرفق للرجوع إليه/)).toBeTruthy();
    expect(screen.queryByLabelText("تاريخ انتهاء الهوية (اختياري)")).toBeNull();
  });

  it("التاريخ المسجل على المرفق يظهر، والحقل الفارغ يُبقيه", () => {
    docReview.documents = [
      {
        id: 8,
        documentType: "identity",
        originalFilename: "هوية.pdf",
        verificationState: "rejected",
        documentDate: new Date("2026-09-01T00:00:00Z"),
        expiresAt: new Date("2030-01-15T00:00:00Z"),
      },
      {
        id: 9,
        documentType: "bank_statement",
        originalFilename: "كشف.pdf",
        verificationState: "pending",
        documentDate: new Date("2026-08-20T00:00:00Z"),
        expiresAt: null,
      },
    ];
    as(researcher);
    openWorkspaceApplication();
    expect(screen.getByTestId("document-date-recorded-8").textContent).toContain("2026-09-01");
    expect(screen.getByTestId("identity-expiry-recorded-8").textContent).toContain("2030-01-15");
    expect(screen.getByTestId("document-date-recorded-9").textContent).toContain("2026-08-20");
    expect(screen.getByText(/يبقى التاريخ المسجل/)).toBeTruthy();
    expect(recordedDocumentDate(null)).toBeNull();
    expect(recordedDocumentDate("2026-09-01")).toBe("2026-09-01");
    expect(documentDateHint(true, null)).toContain("يوم رفع المرفق");
  });

  it("التاريخان الفارغان لا يُرسلان", async () => {
    docReview.documents = [
      {
        id: 8,
        documentType: "identity",
        originalFilename: "هوية.pdf",
        verificationState: "pending",
      },
    ];
    as(researcher);
    openWorkspaceApplication();
    fireEvent.change(screen.getByPlaceholderText("سبب التحقق أو الرفض"), {
      target: { value: "مطابقة للأصل" },
    });
    fireEvent.click(screen.getByRole("button", { name: "توثيق المرفق" }));
    await vi.waitFor(() => expect(docReview.mutateAsync).toHaveBeenCalledTimes(1));
    expect(docReview.mutateAsync).toHaveBeenCalledWith({
      documentId: 8,
      verificationState: "verified",
      reviewerNote: "مطابقة للأصل",
    });
  });
});

// نوع كل مهمة يظهر على بطاقتها في قائمة «المهام» بكلمات العمل، ولا يظهر رمزه.
describe("نوع المهمة على بطاقتها", () => {
  afterEach(resetState);

  it("بطاقة المهمة تعرض نوعها بالعربية، والمهمة بلا نوع تعرض «مهمة دراسة»", () => {
    as(researcher);
    openWorkspaceApplication();
    expect(screen.getByTestId("task-type-3").textContent).toBe("نوع المهمة: تحقق من حقيقة");
    expect(screen.getByTestId("task-type-4").textContent).toBe("نوع المهمة: مهمة دراسة");
    expect(screen.getByTestId("task-type-3").textContent).not.toContain("verify_fact");
  });

  it("كل الأنواع المعروفة لها اسم عربي، والنوع المجهول لا يظهر رمزه", () => {
    expect(taskTypeLabel("reverification")).toBe("إعادة تحقق");
    expect(taskTypeLabel("escalation")).toBe("تصعيد لمسؤول السياسة");
    expect(taskTypeLabel("lower_quote")).toBe("طلب عرض أقل");
    expect(taskTypeLabel("unknown_kind")).toBe("مهمة دراسة");
    expect(taskTypeLabel(null)).toBe("مهمة دراسة");
  });
});
