import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * واجهات الاعتماد: قسم القرار من الجولة المغلقة، ولوحتا المنفعة
 * (اعتماد وإعادة ورفض وعلم، وحالة بوابة الصرف)، وصفحتا العضويات والتفويضات. الخادم هو السلطة؛ هنا ما تُظهره الواجهة وما ترسله.
 */
type Call = Record<string, unknown>;
type ApiError = { message: string; data?: Record<string, unknown> } | null;
const api = vi.hoisted(() => ({
  ctx: undefined as unknown,
  ctxError: null as ApiError,
  benefit: undefined as unknown,
  gate: { blockers: ["disbursement_disabled"] } as unknown,
  memberships: undefined as unknown,
  membershipCandidates: [] as unknown[],
  delegations: [] as unknown[],
  delegationCandidates: [] as unknown[],
  delegationsError: null as ApiError,
  delegationsLoading: false,
  supportTypes: [
    { id: 1, name: "نفقة شهرية" },
    { id: 2, name: "سداد إيجار" },
  ],
  calls: {} as Record<string, Call[]>,
  errors: {} as Record<string, ApiError>,
  rejections: {} as Record<string, ApiError>,
  queryOptions: {} as Record<string, Array<{ enabled?: boolean } | undefined>>,
  queryInputs: {} as Record<string, unknown[]>,
  succeed: false,
  queryState: {} as Record<string, { isLoading?: boolean; isError?: boolean }>,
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
// درج vaul يحتاج متصفحًا كاملًا؛ يُستبدل بحاوية تعرض المحتوى حين يكون مفتوحًا، فيُختبر منطق الصفحة لا مكتبة الدرج.
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", () => {
  const query = (
    name: string,
    data: () => unknown,
    error: () => ApiError = () => null,
    loading: () => boolean = () => false
  ) => ({
    useQuery: (input: unknown, options?: { enabled?: boolean }) => {
      (api.queryOptions[name] ??= []).push(options);
      (api.queryInputs[name] ??= []).push(input);
      const state = api.queryState[name] ?? {};
      return options?.enabled === false
        ? { data: undefined, isLoading: false, error: null, refetch: vi.fn() }
        : {
            data: state.isLoading || state.isError ? undefined : data(),
            isLoading: loading(),
            isError: false,
            ...state,
            error: error(),
            refetch: api.refetch,
          };
    },
  });
  // rejections[name]: يرفض الخادم عند الإرسال نفسه (بعد العرض)، فيتغير error بحالة React كما في useMutation الحقيقي.
  const mutation = (name: string) => ({
    useMutation: (options?: {
      onSuccess?: (data: unknown) => unknown;
      onError?: (error: unknown) => unknown;
    }) => {
      const [error, setError] = React.useState<ApiError>(() => api.errors[name] ?? null);
      return {
        mutate: (input: Call) => {
          (api.calls[name] ??= []).push(input);
          const rejection = api.rejections[name];
          if (rejection) {
            setError(rejection);
            options?.onError?.(rejection);
          } else if (api.succeed) options?.onSuccess?.({});
        },
        isPending: false,
        error,
        variables: api.calls[name]?.at(-1),
      };
    },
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
      applications: {
        decisionContext: query(
          "decisionContext",
          () => api.ctx,
          () => api.ctxError
        ),
        decide: mutation("decide"),
        reopenDecision: mutation("reopenDecision"),
      },
      benefits: {
        getForApplication: query("getForApplication", () => api.benefit),
        gateStatus: query("gateStatus", () => api.gate),
        propose: mutation("propose"),
        reviewProposal: mutation("reviewProposal"),
        recordApproval: mutation("recordApproval"),
        returnProposal: mutation("returnProposal"),
        rejectProposal: mutation("rejectProposal"),
      },
      committee: {
        memberships: {
          list: query("membershipsList", () => api.memberships),
          candidates: query("membershipCandidates", () => api.membershipCandidates),
          grant: mutation("grantMembership"),
          end: mutation("endMembership"),
        },
      },
      governance: {
        delegations: {
          list: query(
            "delegationsList",
            () => api.delegations,
            () => api.delegationsError,
            () => api.delegationsLoading
          ),
          candidates: query("delegationCandidates", () => api.delegationCandidates),
          grant: mutation("grantDelegation"),
          revoke: mutation("revokeDelegation"),
        },
      },
      supportTypes: { list: query("supportTypes", () => api.supportTypes) },
    },
  };
});

import { DecisionSection } from "@/pages/StaffApplicationView";
import { BenefitProposalPanel } from "@/components/BenefitProposalPanel";
import { DECISION_TITLES_AR, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { AuditViewerContext } from "@/components/DecisionCode";
import { BenefitGovernancePanel } from "@/components/BenefitGovernancePanel";
import CommitteeMemberships from "@/pages/CommitteeMemberships";
import Delegations from "@/pages/Delegations";
import { AMOUNT_NOTE_LABELS_AR, MINIMUM_PENDING_NOTE } from "@shared/presentationLabels";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** وقت الرياض الجداري (UTC+3) إلى Date، فتصح الاختبارات أيًا كان توقيت الجهاز: حقول التاريخ تُقرأ بتوقيت الرياض. */
const riyadh = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
) => new Date(Date.UTC(year, month, day, hour - 3, minute, second));
const reset = () => {
  cleanup();
  Object.assign(api, {
    queryState: {},
    ctx: undefined,
    ctxError: null,
    benefit: undefined,
    gate: { blockers: ["disbursement_disabled"] },
    memberships: undefined,
    membershipCandidates: [],
    delegations: [],
    delegationCandidates: [],
    delegationsError: null,
    delegationsLoading: false,
    calls: {},
    errors: {},
    rejections: {},
    queryOptions: {},
    queryInputs: {},
    succeed: false,
  });
  auth.user = null;
};
const ctxOf = (overrides: Record<string, unknown> = {}) => ({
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
const decision = (props: Partial<React.ComponentProps<typeof DecisionSection>> = {}) =>
  render(
    <DecisionSection
      applicationId={31}
      deliberation="awaiting_decision"
      decisionLocked={false}
      isParty={false}
      studiedByViewer={false}
      onDecided={vi.fn()}
      {...props}
    />
  );
const choices = () =>
  within(screen.getByRole("radiogroup", { name: "نتيجة القرار" }))
    .queryAllByRole("radio")
    .map(item => item.textContent?.trim());
const choose = (name: RegExp | string) =>
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "نتيجة القرار" })).getByRole("radio", { name })
  );
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const RATIONALE = "يغطي المبلغ الاحتياج المثبت في الدراسة.";
const APPLICANT_REASON = "لم تستوفِ الحالة ضوابط الدخل بعد التحقق من المستندات المقدمة.";

describe("قسم القرار: نتيجة الجولة المغلقة تحدد الأزرار (القاعدة 13)", () => {
  afterEach(reset);

  it("جولة أقلية في نمط النقاط: لا زر اعتماد، ولا حقول أرقام تصويت، والنتيجة ونقاطها للعرض فقط", () => {
    api.ctx = ctxOf({
      resultCategory: "minority",
      scoreMapped: true,
      allowedResults: ["rejected", "ineligible", "more_information"],
    });
    decision();
    expect(choices()).toEqual(["رفض", "عدم الأهلية", "طلب معلومات"]);
    expect(screen.queryByPlaceholderText(/عدد أعضاء التصويت|عدد أصوات الاعتماد/)).toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    const round = screen.getByTestId("decision-round-result");
    expect(round.textContent).toContain("أقلية");
    expect(round.textContent).toContain("0 نقطة");
    expect(within(round).getByText("40").getAttribute("dir")).toBe("ltr");
    expect(api.queryInputs.decisionContext?.[0]).toEqual({ applicationId: 31 });
  });

  it("سبب المتقدم إلزامي للقرار النهائي، ويُعاين، ثم يؤكَّد في درج يذكر رقم الحزمة، ويُرسل بلا voteSnapshot", () => {
    api.ctx = ctxOf();
    decision();
    choose("رفض");
    type("سبب القرار الداخلي", "لا تكفي الأدلة لإثبات الدخل.");
    type("سبب القرار للمتقدم", "قصير جدًا");
    const review = screen.getByRole("button", {
      name: "راجع القرار قبل التثبيت",
    }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    expect(review.className).toContain("min-h-11");
    type("سبب القرار للمتقدم", APPLICANT_REASON);
    expect(screen.getByTestId("applicant-reason-preview").textContent).toContain(APPLICANT_REASON);
    expect(review.disabled).toBe(false);
    fireEvent.click(review);
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).toContain("رفض");
    // درج التثبيت يذكر «على ملف العرض: رقم 40» بدل «على الحزمة: #40».
    expect(sheet.textContent).toContain("على ملف العرض: رقم 40");
    expect(sheet.textContent).toContain(APPLICANT_REASON);
    fireEvent.click(within(sheet).getByRole("button", { name: "ثبّت القرار" }));
    const sent = api.calls.decide?.[0];
    expect(sent).toMatchObject({
      applicationId: 31,
      roundId: 12,
      result: "rejected",
      decisionReason: "لا تكفي الأدلة لإثبات الدخل.",
      applicantReasonAr: APPLICANT_REASON,
    });
    expect(sent?.idempotencyKey).toMatch(UUID);
    expect(sent).not.toHaveProperty("voteSnapshot");
  });

  it("في درج القرار: سبب المتقدم بحرف لاتيني لا تعاينه الشاشة كأنه يصل، ويُمنع الإرسال بخطأ عربي مربوط بالحقل والزر", () => {
    api.ctx = ctxOf();
    decision();
    choose("رفض");
    type("سبب القرار الداخلي", "لا تكفي الأدلة لإثبات الدخل بعد مراجعة كشف المحفظة الرقمية.");
    type("سبب القرار للمتقدم", "الدخل الموثق 6500 SAR يتجاوز حد المعيار لهذا الدعم.");
    const review = screen.getByRole("button", {
      name: "راجع القرار قبل التثبيت",
    }) as HTMLButtonElement;
    expect(screen.queryByTestId("applicant-reason-preview")).toBeNull();
    const warning = screen.getByTestId("applicant-reason-latin");
    expect(warning.getAttribute("role")).toBe("alert");
    expect(warning.textContent).toContain("لن يصل هذا السبب إلى المتقدم");
    expect(review.disabled).toBe(true);
    expect(review.getAttribute("aria-describedby")).toBe(warning.id);
    expect(screen.getByLabelText("سبب القرار للمتقدم").getAttribute("aria-describedby")).toBe(
      warning.id
    );
    // السبب الداخلي يقبل أي نص؛ والسبب العربي بالأرقام يصل ويُعاين.
    type("سبب القرار للمتقدم", "الدخل الموثق 6500 ريال يتجاوز حد المعيار لهذا الدعم.");
    expect(screen.queryByTestId("applicant-reason-latin")).toBeNull();
    expect(screen.getByTestId("applicant-reason-preview").textContent).toContain("6500 ريال");
    expect(review.disabled).toBe(false);
  });

  it("إعادة المحاولة بعد رفض الخادم تحمل مفتاح منع التكرار نفسه، والنجاح يجدده", () => {
    api.ctx = ctxOf();
    decision();
    choose("طلب معلومات");
    type("سبب القرار الداخلي", "يلزم إثبات دخل حديث.");
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    const [first, second] = api.calls.decide ?? [];
    expect(first?.idempotencyKey).toBe(second?.idempotencyKey);
    expect(first).not.toHaveProperty("applicantReasonAr");
    api.succeed = true;
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    api.succeed = false;
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    expect(api.calls.decide?.[3]?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it("اعتماد الاستثناء يشترط سببه ويذكر شرط التفويض الساري (القاعدة 11)", () => {
    api.ctx = ctxOf();
    decision();
    choose("اعتماد استثنائي");
    expect(screen.getByTestId("exception-delegation-note").textContent).toContain("تفويض");
    type("سبب القرار الداخلي", "حالة إنسانية موثقة.");
    type("سبب القرار للمتقدم", "تمت الموافقة على طلبك استثناءً لظروف موثقة في ملفك.");
    const review = screen.getByRole("button", {
      name: "راجع القرار قبل التثبيت",
    }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    type("سبب الاستثناء", "وفاة العائل خلال الشهر.");
    expect(review.disabled).toBe(false);
  });

  it("رفض الخادم يعرض رسالته ورموز التوقف ورمز القرار", () => {
    api.ctx = ctxOf();
    api.errors.decide = {
      message: "نتيجة القرار تخالف اتجاه التصويت.",
      data: {
        code: "FORBIDDEN",
        workflow: { stops: ["decision_vote_mismatch"], decisionCode: "voting-unanimity-basis" },
      },
    };
    decision();
    expect(screen.getByTestId("decision-error").textContent).toContain(
      "نتيجة القرار تخالف اتجاه التصويت."
    );
    expect(screen.getByTestId("stop-reasons").textContent).toContain("تخالف اتجاه تصويت اللجنة");
    expect(screen.getByTestId("decision-error").textContent).toContain(
      DECISION_TITLES_AR["voting-unanimity-basis"]
    );
  });

  it("رفض الخادم بعد «ثبّت القرار» يظهر داخل الدرج المفتوح: الرسالة ورمز القرار ورموز التوقف، ويبقى المفتاح نفسه لإعادة المحاولة", () => {
    api.ctx = ctxOf();
    api.rejections.decide = {
      message: "نتيجة القرار تخالف اتجاه التصويت.",
      data: {
        code: "FORBIDDEN",
        workflow: { stops: ["decision_vote_mismatch"], decisionCode: "voting-unanimity-basis" },
      },
    };
    decision();
    choose("رفض");
    type("سبب القرار الداخلي", "لا تكفي الأدلة لإثبات الدخل.");
    type("سبب القرار للمتقدم", APPLICANT_REASON);
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByRole("alert")).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "ثبّت القرار" }));
    const open = screen.getByRole("dialog");
    expect(within(open).getByRole("alert").textContent).toContain(
      "نتيجة القرار تخالف اتجاه التصويت."
    );
    expect(within(open).getByRole("alert").textContent).toContain(
      DECISION_TITLES_AR["voting-unanimity-basis"]
    );
    expect(within(open).getByTestId("stop-reasons").textContent).toContain(
      "تخالف اتجاه تصويت اللجنة"
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.click(within(open).getByRole("button", { name: "ثبّت القرار" }));
    expect(api.calls.decide?.[1]?.idempotencyKey).toBe(api.calls.decide?.[0]?.idempotencyKey);
    fireEvent.click(within(open).getByRole("button", { name: "رجوع للتعديل" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("decision-error").textContent).toContain(
      "نتيجة القرار تخالف اتجاه التصويت."
    );
  });

  it("أساس الإجماع غير المحسوم في نمط النقاط: رمز القرار ظاهر ولا قرار نهائي", () => {
    api.ctx = ctxOf({
      resultCategory: "unanimity_undetermined",
      scoreMapped: true,
      allowedResults: ["more_information"],
      decisionCode: "voting-unanimity-basis",
    });
    decision();
    expect(choices()).toEqual(["طلب معلومات"]);
    expect(screen.getByTestId("decision-code-flag").textContent).toContain(
      DECISION_TITLES_AR["voting-unanimity-basis"]
    );
  });

  it("بلا جولة مغلقة: الطلب ليس جاهزًا ولا أزرار، ويُشرح المسار", () => {
    api.ctx = ctxOf({
      roundId: null,
      packageId: null,
      resultCategory: null,
      outcome: null,
      allowedResults: ["more_information"],
    });
    decision({ deliberation: "in_preparation" });
    expect(screen.getByText(/ليس جاهزًا للقرار بعد/)).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "نتيجة القرار" })).toBeNull();
    expect(screen.queryByRole("button", { name: "راجع القرار قبل التثبيت" })).toBeNull();
  });

  it("قرار عدم العرض (acceptance-threshold) حين لا تبلغ البوابة الحد: خيار واحد ويُرسل بلا جولة", () => {
    api.ctx = ctxOf({
      roundId: null,
      packageId: null,
      resultCategory: null,
      outcome: null,
      allowedResults: ["more_information"],
      presentationGateReachable: false,
    });
    decision({ deliberation: "not_required" });
    expect(choices()).toEqual(["عدم العرض على اللجنة: غير مؤهل"]);
    choose(/عدم العرض/);
    type("سبب القرار الداخلي", "لا تبلغ الدرجة حد العرض.");
    type("سبب القرار للمتقدم", "لم تبلغ درجة طلبك الحد الأدنى للعرض على اللجنة وفق المعيار.");
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    expect(api.calls.decide?.[0]).toMatchObject({ result: "ineligible" });
    expect(api.calls.decide?.[0]).not.toHaveProperty("roundId");
  });

  it("بعد إعادة الفتح: نتيجة الجولة السابقة للاطلاع، ولا قرار نهائي قبل جولة جديدة", () => {
    api.ctx = ctxOf();
    decision({ deliberation: "needs_represent" });
    expect(choices()).toEqual(["طلب معلومات"]);
    expect(screen.getByTestId("decision-represent-note").textContent).toContain("جولة جديدة");
  });

  it("بعد إعادة الفتح وتقييم تحت حد العرض (needs_represent، والبوابة لا تبلغ الحد): خيار عدم العرض وحده يُرسل بلا جولة، ولا أزرار T20", () => {
    // roundId من الجولة السابقة قبل إعادة الفتح؛ T21 يقبل needs_represent (بطاقته)، وT13 يرفض الإحالة وT20 يشترط جولة جديدة.
    api.ctx = ctxOf({
      allowedResults: [
        "approved",
        "exception_approved",
        "rejected",
        "ineligible",
        "more_information",
      ],
      presentationGateReachable: false,
    });
    decision({ deliberation: "needs_represent" });
    expect(choices()).toEqual(["عدم العرض على اللجنة: غير مؤهل"]);
    choose(/عدم العرض/);
    type("سبب القرار الداخلي", "لا تبلغ الدرجة حد العرض بعد إعادة الدراسة.");
    type("سبب القرار للمتقدم", "لم تبلغ درجة طلبك الحد الأدنى للعرض على اللجنة وفق المعيار.");
    fireEvent.click(screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "ثبّت القرار" }));
    expect(api.calls.decide?.[0]).toMatchObject({ result: "ineligible" });
    expect(api.calls.decide?.[0]).not.toHaveProperty("roundId");
  });

  it("nafaqa-minimum-amount معلّق: علم ظاهر في سياق القرار دون حجب قرار الأهلية", () => {
    api.ctx = ctxOf({ pendingDecisionCode: "nafaqa-minimum-amount" });
    decision();
    expect(screen.getByTestId("pending-decision-flag").textContent).toContain(
      DECISION_TITLES_AR["nafaqa-minimum-amount"]
    );
    expect(choices()).toContain("اعتماد");
  });

  it("nafaqa-minimum-amount أفرجت عنه الإدارة: العلم يقول إنه غير محسوم ولا يمنع اعتماد المبلغ، بدل «لا يُعتمد قبل الحسم»", () => {
    api.ctx = ctxOf({
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionStatus: "released",
    });
    decision();
    const flag = screen.getByTestId("pending-decision-flag").textContent ?? "";
    expect(flag).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(flag).toContain("أفرجت عنه الإدارة");
    expect(flag).not.toContain("قبل حسم معنى 1,200");
    expect(choices()).toContain("اعتماد");
  });

  it("القرار المحفوظ يقفل القسم، والطرف والباحث الدارس يُشرح لهما المنع وتُعطَّل المراجعة", () => {
    api.ctx = ctxOf();
    decision({ decisionLocked: true });
    expect(screen.getByText(/القرار النهائي محفوظ/)).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "نتيجة القرار" })).toBeNull();
    cleanup();
    decision({ studiedByViewer: true });
    expect(screen.getByTestId("sod-decide-researcher").textContent).toContain(
      "التوصية منفصلة عن القرار"
    );
    choose("طلب معلومات");
    type("سبب القرار الداخلي", "يلزم إثبات دخل حديث.");
    expect(
      (screen.getByRole("button", { name: "راجع القرار قبل التثبيت" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    cleanup();
    decision({ isParty: true });
    expect(screen.getByTestId("sod-decide-party")).toBeTruthy();
  });

  it("رفض الخادم قراءة السياق يظهر رسالته بدل التحميل الدائم", () => {
    api.ctxError = { message: "لا يقع هذا الطلب ضمن نطاق دورك.", data: { code: "FORBIDDEN" } };
    decision();
    expect(screen.getByRole("alert").textContent).toContain("لا يقع هذا الطلب ضمن نطاق دورك.");
  });
});

const proposalRow = (overrides: Record<string, unknown> = {}) => ({
  id: 2,
  status: "approved",
  createdByUserId: 7,
  reviewedByUserId: 9,
  proposedAmount: "1200.00",
  cappedAmount: null,
  calculatedAmount: null,
  requestedAmount: "1500.00",
  provenAmount: "1320.00",
  policyCapAmount: "2000.00",
  tableAmount: "1320.00",
  approvalTier: "standard",
  pendingDecisionCode: null,
  proposalHash: "a".repeat(64),
  rationale: "اقتراح للمراجعة",
  returnReason: null,
  ...overrides,
});
const benefitData = (proposal = proposalRow(), approvals: unknown[] = []) => ({
  applicationState: "approved",
  decisionResult: "approved",
  policyVersionId: 11,
  rule: { benefitType: "caseworker_proposal", capAmount: "2000", recipientGuidance: null },
  proposals: [proposal],
  approvals,
  recipientPreviews:
    proposal.status === "approved"
      ? [
          {
            proposalId: proposal.id,
            recipientLabel: "مقدم الطلب",
            amount: proposal.proposedAmount,
            purpose: "نفقة شهرية",
            recipientVerificationRequired: false,
            approvals: { recorded: approvals.length, required: 2, complete: approvals.length >= 2 },
            notice: "معاينة بلا صرف",
          },
        ]
      : [],
});
const parties = { applicantUserId: 100, submittedByUserId: null };
// قرارات الاعتماد في ActionSheet: يفتح الدرج حين يوجد زر فتحه، فتبقى الأزرار الثلاثة وحالاتها مقيّمة كما كانت.
const openSheet = (name: string) => {
  const trigger = screen.queryByRole("button", { name });
  if (trigger) fireEvent.click(trigger);
};
const governance = (viewer: { id: number; roles: string[] }) => {
  const view = render(
    <BenefitGovernancePanel
      applicationId={31}
      onUpdated={vi.fn()}
      viewer={viewer}
      parties={parties}
    />
  );
  openSheet("اتخذ قرار الاعتماد");
  return view;
};
const proposalPanel = (viewer: { id: number; roles: string[] }, audit = false) =>
  render(
    <AuditViewerContext.Provider value={audit}>
      <BenefitProposalPanel
        applicationId={31}
        policyVersionId={11}
        onUpdated={vi.fn()}
        viewer={viewer}
        parties={parties}
      />
    </AuditViewerContext.Provider>
  );
const authority = { id: 31, roles: ["approval_authority"] };

describe("لوحة صاحب الاعتماد: اعتماد وإعادة ورفض بسبب (T25 وT26)", () => {
  afterEach(reset);

  it("تعرض المطلوب والمثبت والمقترح والسقف والناتج الجدولي ومستوى الاعتماد، وثلاثة أزرار بأهداف لمس كافية", () => {
    api.benefit = benefitData();
    governance(authority);
    const summary = screen.getByTestId("benefit-amounts-2");
    for (const label of [
      "المطلوب",
      "المثبت",
      "المقترح",
      "السقف",
      "الناتج الجدولي",
      "مستوى الاعتماد",
    ])
      expect(within(summary).getByText(label)).toBeTruthy();
    expect(
      within(summary)
        .getAllByText("1,320.00")
        .every(node => node.getAttribute("dir") === "ltr")
    ).toBe(true);
    expect(summary.textContent).toContain("اعتماد عادي");
    for (const name of [/^اعتماد \(1 من 2\)$/, /^إعادة للمقترح$/, /^رفض$/])
      expect(screen.getByRole("button", { name }).className).toContain("min-h-11");
  });

  it("حالات التحميل والخطأ صريحة: سجل الاعتمادات، وبوابة الصرف لا تُفترض مفتوحة", () => {
    api.benefit = benefitData();
    api.queryState = { getForApplication: { isLoading: true } };
    governance(authority);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    cleanup();
    api.queryState = { getForApplication: { isError: true } };
    governance(authority);
    expect(screen.getByTestId("error-state").textContent).toContain("تعذّر تحميل سجل الاعتمادات");
    expect(screen.getByRole("button", { name: "إعادة المحاولة" }).className).toContain("min-h-11");
    cleanup();
    api.queryState = { gateStatus: { isLoading: true } };
    governance(authority);
    expect(screen.getByTestId("disbursement-gate-loading")).toBeTruthy();
    expect(screen.queryByTestId("disbursement-gate")).toBeNull();
    cleanup();
    api.queryState = { gateStatus: { isError: true } };
    governance(authority);
    expect(screen.getByTestId("disbursement-gate-error").textContent).toContain(
      "لا تفترض أنها مفتوحة"
    );
  });

  it("لوحة الاقتراح: تحميل وخطأ صريحان بدل جسم فارغ", () => {
    api.benefit = benefitData();
    api.queryState = { getForApplication: { isLoading: true } };
    proposalPanel({ id: 9, roles: ["committee_chair"] });
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    cleanup();
    api.queryState = { getForApplication: { isError: true } };
    proposalPanel({ id: 9, roles: ["committee_chair"] });
    expect(screen.getByTestId("error-state").textContent).toContain("تعذّر تحميل اقتراح المنفعة");
  });

  it("الاعتماد يرسل بصمة الاقتراح المعروض ومفتاح منع التكرار", () => {
    api.benefit = benefitData();
    governance(authority);
    fireEvent.click(screen.getByRole("button", { name: /^اعتماد \(1 من 2\)$/ }));
    type("سبب الاعتماد", "راجعت المبلغ والسقف والجهة المستفيدة.");
    fireEvent.click(screen.getByRole("button", { name: "أكّد الاعتماد" }));
    expect(api.calls.recordApproval?.[0]).toMatchObject({
      proposalId: 2,
      note: "راجعت المبلغ والسقف والجهة المستفيدة.",
      proposalHash: "a".repeat(64),
    });
    expect(api.calls.recordApproval?.[0]?.idempotencyKey).toMatch(UUID);
  });

  it("علم nafaqa-minimum-amount مفتوح الآن بحكم الخادم: «اعتماد» معطّل بسببه المكتوب، وتبقى الإعادة والرفض", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionOpen: true,
        approvalTier: "higher",
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-minimum-flag").textContent).toContain(
      "لا يُعتمد هذا المبلغ قبل حسم أقل مبلغ للنفقة في سجل القرارات أو إفراج الإدارة عنه"
    );
    expect(screen.getByTestId("benefit-amounts-2").textContent).toContain("اعتماد أعلى");
    expect(
      (screen.getByRole("button", { name: "إعادة للمقترح" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("رمز nafaqa-minimum-amount مخزّن لكن الخادم يقول إنه حُسم الآن: «اعتماد» مفعّل بلا علم nafaqa-minimum-amount، ويُذكر أن البند حُسم", () => {
    api.benefit = benefitData(
      proposalRow({ pendingDecisionCode: "nafaqa-minimum-amount", pendingDecisionOpen: false })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(screen.queryByTestId("benefit-minimum-flag")).toBeNull();
    expect(screen.queryByTestId("benefit-decision-flag")).toBeNull();
    expect(screen.getByTestId("benefit-decision-resolved").textContent).toContain(
      DECISION_TITLES_AR["nafaqa-minimum-amount"]
    );
  });

  it("nafaqa-minimum-amount أفرجت عنه الإدارة بلا حسم (released): «اعتماد» مفعّل، ويُذكر أنه غير محسوم مع ملاحظة nafaqa-minimum-amount، ولا يُعرض «حُسم»", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionOpen: false,
        pendingDecisionStatus: "released",
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(screen.queryByTestId("benefit-minimum-flag")).toBeNull();
    expect(screen.queryByTestId("benefit-decision-resolved")).toBeNull();
    const released = screen.getByTestId("benefit-decision-released").textContent ?? "";
    expect(released).toContain("غير محسوم؛ أفرجت عنه الإدارة مسارًا بشريًا");
    expect(released).not.toContain("حُسم");
    expect(screen.getByTestId("benefit-minimum-note").textContent).toContain(
      "لا تحدد هذه النسخة من المعيار أقل مبلغ للنفقة"
    );
  });

  it("الحالة blocking من الخادم تتقدم على pendingDecisionOpen، فيبقى «اعتماد» معطّلًا", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "rent-cap",
        pendingDecisionOpen: false,
        pendingDecisionStatus: "blocking",
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-decision-open").textContent).toContain(
      DECISION_TITLES_AR["rent-cap"]
    );
  });

  it("خادم أقدم بلا decisionCodes (رمز nafaqa-minimum-amount مخزّن بلا علم حي): «اعتماد» معطّل بسبب nafaqa-minimum-amount حتى يؤكد الخادم الحسم (القاعدة: يُعطَّل حين pendingDecisionCode='nafaqa-minimum-amount')، وتبقى الإعادة والرفض", () => {
    const row = proposalRow({ pendingDecisionCode: "nafaqa-minimum-amount" });
    expect("pendingDecisionOpen" in row).toBe(false);
    api.benefit = benefitData(row);
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-minimum-flag").textContent).toContain(
      "لا يُعتمد هذا المبلغ قبل حسم أقل مبلغ للنفقة في سجل القرارات أو إفراج الإدارة عنه"
    );
    expect(screen.queryByTestId("benefit-decision-resolved")).toBeNull();
    const note = screen.getByTestId("benefit-decision-unverified").textContent ?? "";
    expect(note).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(note).toContain("يبقى «اعتماد» معطّلًا حتى يؤكد الخادم");
    expect(note).not.toContain("يفحص الخادم حالته");
    expect(
      (screen.getByRole("button", { name: "إعادة للمقترح" }) as HTMLButtonElement).disabled
    ).toBe(false);
    expect((screen.getByRole("button", { name: "رفض" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("رمز قرار آخر مخزّن بلا علم حي يعطّل «اعتماد» أيضًا (الأصل أنه مفتوح، كمعاملة الخادم للبند الغائب)", () => {
    api.benefit = benefitData(proposalRow({ pendingDecisionCode: "rent-cap" }));
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-decision-open").textContent).toContain(
      DECISION_TITLES_AR["rent-cap"]
    );
    expect(screen.queryByTestId("benefit-minimum-flag")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "إعادة للمقترح" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("أي رمز قرار مفتوح آخر يعطّل «اعتماد» بسببه كما يرفضه الخادم، وتبقى الإعادة والرفض", () => {
    api.benefit = benefitData(
      proposalRow({ pendingDecisionCode: "rent-cap", pendingDecisionOpen: true })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-decision-open").textContent).toContain(
      DECISION_TITLES_AR["rent-cap"]
    );
    expect(screen.queryByTestId("benefit-minimum-flag")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "إعادة للمقترح" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("الإعادة والرفض يشترطان سببًا مكتوبًا ويرسلان إلى إجرائيهما", () => {
    api.benefit = benefitData();
    governance(authority);
    fireEvent.click(screen.getByRole("button", { name: "إعادة للمقترح" }));
    type("سبب الإعادة", "قصر");
    const confirm = screen.getByRole("button", { name: "أكّد الإعادة" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    type("سبب الإعادة", "يلزم تحديث إثبات الدخل قبل الاعتماد.");
    fireEvent.click(confirm);
    expect(api.calls.returnProposal?.[0]).toMatchObject({
      proposalId: 2,
      reason: "يلزم تحديث إثبات الدخل قبل الاعتماد.",
    });
    expect(api.calls.returnProposal?.[0]?.idempotencyKey).toMatch(UUID);
    fireEvent.click(screen.getByRole("button", { name: /^رفض$/ }));
    expect(screen.getByTestId("benefit-reject-note").textContent).toContain("إعادة فتح القرار");
    type("سبب الرفض", "المبلغ لا يتسق مع الغرض الموثق.");
    fireEvent.click(screen.getByRole("button", { name: "أكّد الرفض" }));
    expect(api.calls.rejectProposal?.[0]).toMatchObject({
      proposalId: 2,
      reason: "المبلغ لا يتسق مع الغرض الموثق.",
    });
  });

  it("المقترح والمعتمد الأول والطرف: سبب المنع بلا أي من الأزرار الثلاثة (القاعدتان 1 و4، شقوق صلبة)", () => {
    api.benefit = benefitData(proposalRow(), [
      { id: 1, proposalId: 2, approvalOrder: 1, approvedByUserId: 30, note: "اعتماد أول" },
    ]);
    for (const viewer of [
      { id: 30, roles: ["approval_authority"] },
      { id: 7, roles: ["researcher", "approval_authority"] },
      { id: 100, roles: ["approval_authority"] },
    ]) {
      governance(viewer);
      expect(screen.getByTestId("benefit-approval-blocker")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^اعتماد|إعادة للمقترح|^رفض$/ })).toBeNull();
      cleanup();
    }
  });

  it("مراجع الاقتراح (الرئيس صاحب الاعتماد) يرى تنبيه الاستثناء والأزرار الثلاثة متاحة، فالخادم يقرر بالاحتياطي (benefit_approver_reviewed)", () => {
    api.benefit = benefitData(proposalRow(), [
      { id: 1, proposalId: 2, approvalOrder: 1, approvedByUserId: 30, note: "اعتماد أول" },
    ]);
    governance({ id: 9, roles: ["committee_chair", "approval_authority"] });
    expect(screen.queryByTestId("benefit-approval-blocker")).toBeNull();
    expect(screen.getByTestId("benefit-approval-sod-note").textContent).toContain(
      "راجعتَ هذا الاقتراح"
    );
    expect(screen.getByTestId("benefit-approval-sod-note").textContent).toContain("استثناءً معلنًا");
    for (const name of [/^اعتماد/, /إعادة للمقترح/, /^رفض$/])
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("بوابة الصرف مغلقة (وحدة الصرف معطّلة في هذا الإصدار) وتُعرض بالعربية", () => {
    api.benefit = benefitData();
    governance(authority);
    expect(screen.getByTestId("disbursement-gate").textContent).toContain("الصرف غير مفعّل بعد");
    expect(screen.queryByText("disbursement_disabled")).toBeNull();
    expect(api.queryInputs.gateStatus?.[0]).toEqual({ applicationId: 31 });
  });

  it("رفض الخادم يعرض رسالته ورموز التوقف عند الاقتراح المعني", () => {
    api.benefit = benefitData();
    api.errors.recordApproval = {
      message: "تغيّر الاقتراح بعد عرضه.",
      data: { workflow: { stops: ["package_stale"] } },
    };
    governance(authority);
    fireEvent.click(screen.getByRole("button", { name: /^اعتماد \(1 من 2\)$/ }));
    type("سبب الاعتماد", "راجعت المبلغ والسقف والجهة المستفيدة.");
    fireEvent.click(screen.getByRole("button", { name: "أكّد الاعتماد" }));
    expect(screen.getByTestId("benefit-action-error").textContent).toContain(
      "تغيّر الاقتراح بعد عرضه."
    );
  });
});

describe("لوحة اقتراح المنفعة بعد 0018", () => {
  afterEach(reset);

  it("تعرض حالة الاقتراح المعاد بسببه والمبطل بإعادة الفتح، وتسمح باقتراح جديد", () => {
    api.benefit = {
      ...benefitData(proposalRow({ status: "returned", returnReason: "يلزم تحديث إثبات الدخل." })),
      proposals: [
        proposalRow({ id: 3, status: "returned", returnReason: "يلزم تحديث إثبات الدخل." }),
        proposalRow({ id: 1, status: "invalidated" }),
      ],
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    expect(screen.getByText("أُعيد للمقترح")).toBeTruthy();
    expect(screen.getByText(/يلزم تحديث إثبات الدخل\./)).toBeTruthy();
    expect(screen.getByText("مُبطل بإعادة فتح القرار")).toBeTruthy();
    expect(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ })).toBeTruthy();
  });

  it("الاقتراح يرسل مفتاح منع التكرار، وعلم nafaqa-minimum-amount ظاهر في الملخص", () => {
    api.benefit = benefitData(
      proposalRow({ status: "proposed", pendingDecisionCode: "nafaqa-minimum-amount" })
    );
    proposalPanel({ id: 9, roles: ["committee_chair"] });
    expect(screen.getByTestId("benefit-amounts-2").textContent).toContain(
      DECISION_TITLES_AR["nafaqa-minimum-amount"]
    );
    fireEvent.click(screen.getByRole("button", { name: "راجع الاقتراح" }));
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الاقتراح" }));
    expect(api.calls.reviewProposal?.[0]).toMatchObject({ proposalId: 2, status: "approved" });
    expect(api.calls.reviewProposal?.[0]?.idempotencyKey).toMatch(UUID);
    cleanup();
    api.benefit = { ...benefitData(), proposals: [] };
    proposalPanel({ id: 7, roles: ["researcher"] });
    const save = screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ });
    expect((save as HTMLButtonElement).disabled).toBe(true); // المبرر يكتبه الباحث، فلا نص جاهز
    type("مبرر الاقتراح", RATIONALE);
    fireEvent.click(save);
    expect(api.calls.propose?.[0]?.idempotencyKey).toMatch(UUID);
  });
});

/**
 * كل رمز مختوم بحالته الثلاثية من الخادم (decisionCodes)، و«اعتماد» مقفل إذا وفقط إذا كان
 * فيها رمز blocking، ومستوى كل اقتراح من approvalTier الخادم، والمبلغ الجدولي وملاحظاته (AMOUNT_NOTE_LABELS_AR)، وشروط الصرف.
 */
const codes = (...list: Array<[string, "blocking" | "released" | "resolved"]>) =>
  list.map(([code, status]) => ({ code, status }));
const amountOutput = (overrides: Record<string, unknown> = {}) => ({
  tableAmount: "2040.00",
  approvalTier: "higher",
  outOfDomain: null,
  estimateAmount: null,
  notes: [
    { code: "nafaqa-minimum-amount", blocking: false },
    { code: "income-government-support", blocking: false },
  ],
  ...overrides,
});

describe("رموز الاقتراح بحالاتها، والمستوى، والمبلغ الجدولي، وشروط الصرف", () => {
  afterEach(reset);

  it("قفل «اعتماد» يتبع status = blocking من الخادم: released غير مقفل، وblocking مقفل، لا وجود الرمز", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionStatus: "released",
        decisionCodes: codes(
          ["nafaqa-minimum-amount", "released"],
          ["nafaqa-multiplier", "blocking"]
        ),
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-decision-open").textContent).toContain(
      DECISION_TITLES_AR["nafaqa-multiplier"]
    );
    expect(
      (screen.getByRole("button", { name: "إعادة للمقترح" }) as HTMLButtonElement).disabled
    ).toBe(false);
    cleanup();
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionStatus: "released",
        decisionCodes: codes(
          ["nafaqa-minimum-amount", "released"],
          ["nafaqa-multiplier", "released"]
        ),
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(screen.queryByTestId("benefit-decision-open")).toBeNull();
    expect(screen.queryByTestId("benefit-minimum-flag")).toBeNull();
    cleanup();
    // الرمز مخزّن في pendingDecisionCode والخادم يقول إنه محسوم الآن، بلا pendingDecisionStatus: الحالة من decisionCodes وحدها، فلا قفل.
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        decisionCodes: codes(["nafaqa-minimum-amount", "resolved"]),
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      false
    );
    cleanup();
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionStatus: "blocking",
        decisionCodes: codes(["nafaqa-minimum-amount", "blocking"]),
      })
    );
    governance(authority);
    expect((screen.getByRole("button", { name: /^اعتماد/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("benefit-minimum-flag").textContent).toContain("أقل مبلغ للنفقة");
  });

  it("كل رمز من decisionCodes بحالته الثلاثية في شارة مستقلة، وللمُفرَج عنه «غير محسوم؛ أفرجت عنه الإدارة مسارًا بشريًا»", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        decisionCodes: codes(
          ["nafaqa-minimum-amount", "released"],
          ["nafaqa-multiplier", "blocking"],
          ["band-income-ceiling", "resolved"]
        ),
      })
    );
    proposalPanel({ id: 7, roles: ["researcher"] });
    const list = screen.getByTestId("benefit-decision-codes-2");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const [minimumPending, multiplierPending, fraction] = rows;
    // غير المدقق يرى عنوان البند بالعربية ولا يرى الرمز.
    expect(minimumPending.textContent).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(multiplierPending.textContent).toContain(DECISION_TITLES_AR["nafaqa-multiplier"]);
    expect(fraction.textContent).toContain(DECISION_TITLES_AR["band-income-ceiling"]);
    expect(list.textContent).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(within(list).queryAllByTestId("decision-code-chip")).toHaveLength(0);
    expect(minimumPending.textContent).toContain("غير محسوم؛ أفرجت عنه الإدارة مسارًا بشريًا");
    expect(minimumPending.textContent).not.toContain("حُسم");
    expect(multiplierPending.textContent).toContain("يحجب الاعتماد");
    expect(fraction.textContent).toContain("حُسم في سجل القرارات");
  });

  it("المدقق (audit.read) يرى الرمز في شارة LTR بعلامة LRM بجوار العنوان", () => {
    api.benefit = benefitData(
      proposalRow({
        pendingDecisionCode: "nafaqa-minimum-amount",
        decisionCodes: codes(
          ["nafaqa-minimum-amount", "released"],
          ["nafaqa-multiplier", "blocking"]
        ),
      })
    );
    proposalPanel({ id: 7, roles: ["researcher"] }, true);
    const rows = within(screen.getByTestId("benefit-decision-codes-2")).getAllByRole("listitem");
    expect(within(rows[0]).getByText("nafaqa-minimum-amount").tagName).toBe("BDI");
    expect(within(rows[0]).getByText("nafaqa-minimum-amount").getAttribute("dir")).toBe("ltr");
    expect(within(rows[1]).getByText("nafaqa-multiplier").getAttribute("dir")).toBe("ltr");
    expect(rows[0].textContent).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
  });

  it("«اعتماد أعلى» ظاهر لاقتراح 2,700، وغائب عن اقتراح 1,000 من جدولي 2,040 (مستوى الاقتراح لا الجدول)", () => {
    api.benefit = {
      ...benefitData(
        proposalRow({
          id: 2,
          proposedAmount: "2700.00",
          tableAmount: "2700.00",
          approvalTier: "higher",
          decisionCodes: [],
        })
      ),
      amountOutput: amountOutput({ tableAmount: "2700.00" }),
    };
    governance(authority);
    expect(screen.getByTestId("benefit-tier-badge-2").textContent).toBe("اعتماد أعلى");
    cleanup();
    api.benefit = {
      ...benefitData(
        proposalRow({
          id: 3,
          proposedAmount: "1000.00",
          tableAmount: "2040.00",
          approvalTier: "standard",
          pendingDecisionCode: "nafaqa-minimum-amount",
          decisionCodes: codes(["nafaqa-minimum-amount", "blocking"]),
        })
      ),
      amountOutput: amountOutput(),
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    expect(screen.queryByTestId("benefit-tier-badge-3")).toBeNull();
    expect(screen.getByTestId("benefit-amounts-3").textContent).toContain("اعتماد عادي");
    expect(screen.getByTestId("benefit-amounts-3").textContent).not.toContain("اعتماد أعلى");
    // مستوى المبلغ الجدولي يُعرض في قسم الجدول وحده، موسومًا بأنه للجدول.
    expect(screen.getByTestId("benefit-table-amount").textContent).toContain("اعتماد أعلى");
  });

  it("ملاحظة nafaqa-minimum-amount تبقى بعد الإفراج: على المبلغ الجدولي من ملاحظات التقييم، وعلى الاقتراح المُفرَج عن رمزه", () => {
    api.benefit = {
      ...benefitData(
        proposalRow({
          proposedAmount: "1320.00",
          pendingDecisionCode: "nafaqa-minimum-amount",
          pendingDecisionStatus: "released",
          decisionCodes: codes(["nafaqa-minimum-amount", "released"]),
        })
      ),
      amountOutput: amountOutput({ tableAmount: "1320.00", approvalTier: "standard" }),
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    const table = screen.getByTestId("benefit-table-amount");
    expect(table.textContent).toContain(MINIMUM_PENDING_NOTE);
    expect(table.textContent).toContain(AMOUNT_NOTE_LABELS_AR["income-government-support"]);
    expect(within(table).getByText("1,320.00").getAttribute("dir")).toBe("ltr");
    expect(screen.getByTestId("benefit-minimum-note").textContent).toContain(MINIMUM_PENDING_NOTE);
  });

  it("خارج مجال الجدول بتسميته، والتقديري موسوم «تقديري غير معتمد»، وتصنيف الإيجار بالاحتياج والوفر", () => {
    api.benefit = {
      ...benefitData(),
      amountOutput: amountOutput({
        tableAmount: null,
        approvalTier: null,
        outOfDomain: "estimate_unapproved",
        estimateAmount: "3300.00",
        notes: [
          { code: "nafaqa-multiplier", blocking: false },
          { code: "no_household_snapshot", blocking: false },
        ],
      }),
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    const table = screen.getByTestId("benefit-table-amount");
    expect(table.textContent).toContain("تقديري غير معتمد");
    expect(within(table).getByTestId("benefit-estimate").textContent).toContain("3,300.00");
    expect(table.textContent).toContain(AMOUNT_NOTE_LABELS_AR["nafaqa-multiplier"]);
    expect(table.textContent).toContain(AMOUNT_NOTE_LABELS_AR.no_household_snapshot);
    cleanup();
    api.benefit = {
      ...benefitData(),
      amountOutput: null,
      classification: {
        value: "half",
        tableId: "rent_classification",
        count: 3,
        incomeBandCode: "r5",
        needAmount: "5200.00",
        savingAmount: "4400.00",
        decisionCodes: [],
        notes: [],
      },
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    const rent = screen.getByTestId("benefit-classification");
    expect(rent.textContent).toContain("نصف الإيجار");
    expect(within(rent).getByText("5,200.00").getAttribute("dir")).toBe("ltr");
    expect(within(rent).getByText("4,400.00").getAttribute("dir")).toBe("ltr");
  });

  it("tpl.rent.saving: خارج مجال الجدول في لوحة الاقتراح بعبارة النظام، وصف الوفر بنصه الثابت", () => {
    api.benefit = {
      ...benefitData(),
      amountOutput: amountOutput({
        tableAmount: null,
        approvalTier: null,
        outOfDomain: "undefined_in_version",
        notes: [],
      }),
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    expect(screen.getByTestId("benefit-table-amount").textContent).toContain(
      "قاعدة مالية غير محددة ضمن هذا الإصدار"
    );
    cleanup();
    api.benefit = {
      ...benefitData(),
      amountOutput: null,
      classification: {
        value: null,
        tableId: "rent_classification",
        count: 1,
        incomeBandCode: null,
        needAmount: null,
        savingAmount: null,
        outOfDomain: "undefined_in_version",
        decisionCodes: [],
        notes: [],
      },
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    const rent = screen.getByTestId("benefit-classification");
    expect(rent.textContent).toContain("قاعدة مالية غير محددة ضمن هذا الإصدار");
    expect(rent.textContent).toContain("الوفر الشهري، وليس مبلغ إعانة");
  });

  it("مبلغ الاقتراح بفاصل الآلاف كما يُعرض (1,320.50 و١٬٣٢٠٫٥٠) يُرسل رقمًا، والفاصلة الملتبسة (1,32) تُرفض برسالة الفاصلة", () => {
    api.benefit = {
      ...benefitData(),
      rule: {
        benefitType: "committee_amount_within_cap",
        capAmount: "15000.00",
        recipientGuidance: null,
      },
      proposals: [],
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    type("مبلغ مقترح اختياري", "1,32");
    expect(screen.getByRole("alert").textContent).toContain("صيغة المبلغ ملتبسة");
    expect(
      (screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }) as HTMLButtonElement).disabled
    ).toBe(true);
    type("مبلغ مقترح اختياري", "15,000.01");
    expect(screen.getByRole("alert").textContent).toContain("يتجاوز سقف المنفعة");
    type("مبلغ مقترح اختياري", "١٬٣٢٠٫٥٠");
    expect(screen.queryByRole("alert")).toBeNull();
    type("مبلغ مقترح اختياري", "1,320.50");
    fireEvent.click(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }));
    expect(api.calls.propose?.[0]).toMatchObject({ applicationId: 31, proposedAmount: 1320.5 });
  });

  it("لمنتج البنود تقول لوحة الاقتراح إن بنودًا لم يُقرَّر فيها بعد في جولة القرار الساري (تنبيه لا منع)، وبلا بنود أو بعد قرارها لا تنبيه", () => {
    api.benefit = {
      ...benefitData(),
      rule: {
        benefitType: "committee_amount_within_cap",
        capAmount: "15000.00",
        recipientGuidance: null,
      },
      proposals: [],
      itemsStatus: { total: 3, undecided: 2 },
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    const note = screen.getByTestId("benefit-items-undecided");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toContain("لم يُقرَّر");
    expect(within(note).getByText("2").getAttribute("dir")).toBe("ltr");
    expect(within(note).getByText("3").getAttribute("dir")).toBe("ltr");
    expect(note.textContent).not.toMatch(/[A-Za-z]/);
    type("مبلغ مقترح اختياري", "7000");
    expect(
      (screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }) as HTMLButtonElement).disabled
    ).toBe(false);
    cleanup();
    for (const itemsStatus of [null, { total: 2, undecided: 0 }]) {
      api.benefit = {
        ...benefitData(),
        rule: {
          benefitType: "committee_amount_within_cap",
          capAmount: "15000.00",
          recipientGuidance: null,
        },
        proposals: [],
        itemsStatus,
      };
      proposalPanel({ id: 7, roles: ["researcher"] });
      expect(screen.queryByTestId("benefit-items-undecided")).toBeNull();
      cleanup();
    }
  });

  it("رسالة السقف عند 19,700، وشروط الصرف (حتى 5) تُرسل مع الاقتراح وتُعرض فيه", () => {
    api.benefit = {
      ...benefitData(),
      rule: {
        benefitType: "committee_amount_within_cap",
        capAmount: "15000.00",
        recipientGuidance: null,
      },
      proposals: [],
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    type("مبلغ مقترح اختياري", "19700");
    expect(screen.getByRole("alert").textContent).toContain("يتجاوز سقف المنفعة");
    expect(
      (screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }) as HTMLButtonElement).disabled
    ).toBe(true);
    type("مبلغ مقترح اختياري", "15000");
    const condition = screen.getByLabelText("شرط صرف جديد");
    fireEvent.change(condition, { target: { value: "مساهمة خارجية موثقة بمبلغ 4,700" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف الشرط" }));
    fireEvent.change(condition, { target: { value: "خطة" } });
    expect((screen.getByRole("button", { name: "أضف الشرط" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.change(condition, { target: { value: "خطة تنفيذ معتمدة من المنفذ" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف الشرط" }));
    expect(
      within(screen.getByTestId("benefit-condition-drafts")).getAllByRole("listitem")
    ).toHaveLength(2);
    for (let index = 0; index < 3; index += 1) {
      fireEvent.change(condition, { target: { value: `شرط صرف إضافي رقم ${index + 1}` } });
      fireEvent.click(screen.getByRole("button", { name: "أضف الشرط" }));
    }
    expect((screen.getByRole("button", { name: "أضف الشرط" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(
      within(screen.getByTestId("benefit-condition-drafts")).getAllByRole("button", {
        name: "احذف الشرط",
      })[4]
    );
    fireEvent.click(
      within(screen.getByTestId("benefit-condition-drafts")).getAllByRole("button", {
        name: "احذف الشرط",
      })[3]
    );
    fireEvent.click(
      within(screen.getByTestId("benefit-condition-drafts")).getAllByRole("button", {
        name: "احذف الشرط",
      })[2]
    );
    fireEvent.click(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }));
    expect(api.calls.propose?.[0]).toMatchObject({
      applicationId: 31,
      proposedAmount: 15000,
      disbursementConditions: ["مساهمة خارجية موثقة بمبلغ 4,700", "خطة تنفيذ معتمدة من المنفذ"],
    });
    cleanup();
    api.benefit = benefitData(
      proposalRow({
        status: "proposed",
        proposedAmount: "15000.00",
        disbursementConditions: ["مساهمة خارجية موثقة بمبلغ 4,700"],
        decisionCodes: [],
      })
    );
    proposalPanel({ id: 7, roles: ["researcher"] });
    expect(screen.getByTestId("benefit-conditions-2").textContent).toContain(
      "مساهمة خارجية موثقة بمبلغ 4,700"
    );
  });

  it("اقتراح بلا شروط صرف لا يرسل الحقل، وحقل الشرط له تسمية وخطأ مربوط بـ aria-describedby", () => {
    api.benefit = { ...benefitData(), proposals: [] };
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    const condition = screen.getByLabelText("شرط صرف جديد");
    fireEvent.change(condition, { target: { value: "خطة" } });
    const describedBy = condition.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toContain("5 أحرف");
    fireEvent.change(condition, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }));
    expect(api.calls.propose?.[0]).not.toHaveProperty("disbursementConditions");
  });

  it("شرط صرف مكتوب لم يُضف يمنع الحفظ برسالة مربوطة، فلا يُحفظ اقتراح يسقط شرطه", () => {
    api.benefit = {
      ...benefitData(),
      rule: {
        benefitType: "committee_amount_within_cap",
        capAmount: "15000.00",
        recipientGuidance: null,
      },
      proposals: [],
    };
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    type("مبلغ مقترح اختياري", "15000");
    const condition = screen.getByLabelText("شرط صرف جديد");
    fireEvent.change(condition, { target: { value: "مساهمة خارجية موثقة بمبلغ 4,700" } });
    const save = screen.getByRole("button", {
      name: /حفظ اقتراح المنفعة فقط/,
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(api.calls.propose ?? []).toHaveLength(0);
    expect(
      document.getElementById(save.getAttribute("aria-describedby") ?? "")?.textContent
    ).toContain("أضف الشرط المكتوب أو امسحه قبل الحفظ");
    fireEvent.click(screen.getByRole("button", { name: "أضف الشرط" }));
    expect(save.disabled).toBe(false);
    expect(save.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(save);
    expect(api.calls.propose?.[0]).toMatchObject({
      disbursementConditions: ["مساهمة خارجية موثقة بمبلغ 4,700"],
    });
    cleanup();
    api.calls.propose = [];
    proposalPanel({ id: 7, roles: ["researcher"] });
    type("مبرر الاقتراح", RATIONALE);
    fireEvent.change(screen.getByLabelText("شرط صرف جديد"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: /حفظ اقتراح المنفعة فقط/ }));
    expect(api.calls.propose?.[0]).not.toHaveProperty("disbursementConditions");
  });
});

const membership = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  userId: 9,
  name: "رئيس اللجنة",
  memberRole: "chair",
  effectiveFrom: "2026-09-01T09:00:00Z",
  effectiveTo: null,
  grantedByUserId: 31,
  endReason: null,
  active: true,
  ...overrides,
});
const setMemberships = (memberships: unknown[]) => {
  api.memberships = {
    committee: { id: 1, code: "main", nameAr: "اللجنة الرئيسية", officialSize: 5 },
    memberships,
  };
};

describe("صفحة عضويات اللجنة (القاعدة 10)", () => {
  const openGrant = () => fireEvent.click(screen.getByRole("button", { name: "منح عضوية" }));
  afterEach(reset);

  it("صاحب الاعتماد يرى السارية والتاريخية، ويمنح عضوية بدور يحمله المرشح فقط، ونفسه مرشح بتنبيه الاستثناء (committee_membership_single_manager)", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    setMemberships([
      membership(),
      membership({
        id: 2,
        userId: 11,
        name: "عضو سابق",
        memberRole: "member",
        active: false,
        effectiveTo: "2026-09-20T09:00:00Z",
        endReason: "انتهاء التكليف",
      }),
    ]);
    api.membershipCandidates = [
      { userId: 11, name: "عضو لجنة", roles: ["committee_member"] },
      { userId: 31, name: "صاحب اعتماد", roles: ["committee_member"] },
    ];
    render(<CommitteeMemberships />);
    const active = screen.getByRole("region", { name: "العضويات السارية" });
    expect(within(active).getByText("رئيس اللجنة")).toBeTruthy();
    expect(within(active).getByText("رئيس")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /التاريخية/ }));
    expect(screen.getByText("انتهاء التكليف")).toBeTruthy();
    expect(screen.queryByLabelText("المرشح")).toBeNull();
    expect(screen.getByTestId("action-bar")).toBeTruthy();
    openGrant();
    expect(screen.getByRole("dialog")).toBeTruthy();
    const select = screen.getByLabelText("المرشح") as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toContain("31");
    expect(screen.queryByTestId("membership-self-note")).toBeNull();
    fireEvent.change(select, { target: { value: "31" } });
    expect(screen.getByTestId("membership-self-note").textContent).toContain("استثناءً معلنًا");
    expect(
      (screen.getByRole("button", { name: "امنح العضوية" }) as HTMLButtonElement).disabled
    ).toBe(false);
    fireEvent.change(select, { target: { value: "11" } });
    expect(screen.queryByTestId("membership-self-note")).toBeNull();
    const chair = screen.getByRole("radio", { name: /رئيس/ }) as HTMLInputElement;
    expect(chair.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "امنح العضوية" }));
    const sent = api.calls.grantMembership?.[0];
    expect(sent).toMatchObject({ committeeId: 1, userId: 11, memberRole: "member" });
    expect(sent?.effectiveFrom).toBeInstanceOf(Date);
    expect(sent?.idempotencyKey).toMatch(UUID);
    expect(screen.getByRole("button", { name: "امنح العضوية" }).className).toContain("min-h-11");
  });

  it("الإنهاء «الآن» لا يرسل موعدًا فيحسبه الخادم بوقته (لا هامش دقيقتين تبقى فيه العضوية سارية)، ويُذكر أن الجولات المفتوحة قبله لا تتأثر", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    setMemberships([membership()]);
    render(<CommitteeMemberships />);
    expect(screen.queryByTestId("membership-end-note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "إنهاء عضوية رئيس اللجنة" }));
    expect(
      within(screen.getByRole("dialog")).getByTestId("membership-end-note").textContent
    ).toContain("لا يمس");
    expect(screen.getByTestId("membership-end-note").textContent).toContain(
      "من لحظة وصوله إلى الخادم"
    );
    expect(screen.getByTestId("membership-end-note").textContent).not.toMatch(/دقيقت/);
    expect(
      (screen.getByRole("radio", { name: "الآن عند التأكيد" }) as HTMLInputElement).checked
    ).toBe(true);
    expect(screen.queryByLabelText("تنتهي في")).toBeNull();
    const confirm = screen.getByRole("button", { name: "أكّد الإنهاء" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    type("سبب الإنهاء", "انتهاء مدة التكليف.");
    fireEvent.click(confirm);
    const sent = api.calls.endMembership?.[0];
    expect(sent).toMatchObject({ membershipId: 1, reason: "انتهاء مدة التكليف." });
    expect(sent).not.toHaveProperty("effectiveTo");
    expect(sent?.idempotencyKey).toMatch(UUID);
  });

  it("منح العضوية «من الآن» يحسب وقت السريان عند الضغط لا عند فتح الصفحة، فلا يرفضه الخادم بأثر رجعي بعد بقاء الصفحة مفتوحة", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-05T10:00:00.000Z"));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([]);
      api.membershipCandidates = [{ userId: 11, name: "عضو لجنة", roles: ["committee_member"] }];
      api.succeed = true;
      render(<CommitteeMemberships />);
      openGrant();
      expect(
        (screen.getByRole("radio", { name: "من الآن عند المنح" }) as HTMLInputElement).checked
      ).toBe(true);
      expect(screen.queryByLabelText("تسري من")).toBeNull();
      fireEvent.change(screen.getByLabelText("المرشح"), { target: { value: "11" } });
      const click = new Date("2026-10-05T10:12:30.000Z").getTime();
      vi.setSystemTime(click);
      fireEvent.click(screen.getByRole("button", { name: "امنح العضوية" }));
      expect((api.calls.grantMembership?.[0]?.effectiveFrom as Date).getTime()).toBe(click);
      // بعد النجاح يُغلق الدرج ويعود النموذج إلى «من الآن»، فمنح لاحق بعد ساعة يحمل وقته هو.
      expect(screen.queryByRole("dialog")).toBeNull();
      openGrant();
      fireEvent.click(screen.getByRole("radio", { name: "من موعد لاحق" }));
      type("تسري من", "2026-10-07T09:00");
      fireEvent.change(screen.getByLabelText("المرشح"), { target: { value: "11" } });
      fireEvent.click(screen.getByRole("button", { name: "امنح العضوية" }));
      expect((api.calls.grantMembership?.[1]?.effectiveFrom as Date).getTime()).toBe(
        riyadh(2026, 9, 7, 9, 0).getTime()
      );
      openGrant();
      expect(
        (screen.getByRole("radio", { name: "من الآن عند المنح" }) as HTMLInputElement).checked
      ).toBe(true);
      const later = click + 60 * 60_000;
      vi.setSystemTime(later);
      fireEvent.change(screen.getByLabelText("المرشح"), { target: { value: "11" } });
      fireEvent.click(screen.getByRole("button", { name: "امنح العضوية" }));
      expect((api.calls.grantMembership?.[2]?.effectiveFrom as Date).getTime()).toBe(later);
    } finally {
      vi.useRealTimers();
    }
  });

  it("منح العضوية «من موعد لاحق»: موعد مضى بين الكتابة والضغط لا يُرسل ويُطلب غيره", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 0, 0));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([]);
      api.membershipCandidates = [{ userId: 11, name: "عضو لجنة", roles: ["committee_member"] }];
      render(<CommitteeMemberships />);
      openGrant();
      fireEvent.change(screen.getByLabelText("المرشح"), { target: { value: "11" } });
      fireEvent.click(screen.getByRole("radio", { name: "من موعد لاحق" }));
      type("تسري من", "2026-10-05T10:05");
      const grant = screen.getByRole("button", { name: "امنح العضوية" }) as HTMLButtonElement;
      expect(grant.disabled).toBe(false);
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 20, 0));
      fireEvent.click(grant);
      expect(api.calls.grantMembership).toBeUndefined();
      expect(screen.getByTestId("membership-grant-past").textContent).toContain("لا يسبق الآن");
      expect(grant.disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("الإنهاء في موعد لاحق: موعد سبق الآن يُرفض في الواجهة، وموعد لاحق يُرسل كما اختير", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 15, 40));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([membership()]);
      render(<CommitteeMemberships />);
      fireEvent.click(screen.getByRole("button", { name: "إنهاء عضوية رئيس اللجنة" }));
      fireEvent.click(screen.getByRole("radio", { name: "في موعد لاحق" }));
      type("سبب الإنهاء", "انتهاء مدة التكليف.");
      const confirm = screen.getByRole("button", { name: "أكّد الإنهاء" }) as HTMLButtonElement;
      type("تنتهي في", "2026-10-05T10:15");
      expect(confirm.disabled).toBe(true);
      expect(screen.getByTestId("membership-end-past").textContent).toContain("لا يسبق الآن");
      type("تنتهي في", "2026-10-06T09:00");
      expect(confirm.disabled).toBe(false);
      fireEvent.click(confirm);
      expect((api.calls.endMembership?.[0]?.effectiveTo as Date).getTime()).toBe(
        riyadh(2026, 9, 6, 9, 0).getTime()
      );
      // مضى الموعد بين العرض والتأكيد: لا يُرسل، ويُطلب موعد جديد.
      type("تنتهي في", "2026-10-05T10:16");
      expect(confirm.disabled).toBe(false);
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 16, 30));
      fireEvent.click(confirm);
      expect(api.calls.endMembership).toHaveLength(1);
      expect(screen.getByTestId("membership-end-past").textContent).toContain("لا يسبق الآن");
    } finally {
      vi.useRealTimers();
    }
  });

  it("منح مجدول لموعد لاحق يظهر في السارية بشارة «تسري من» وزر إنهاء، لا في التاريخية", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-05T10:00:00.000Z"));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([
        membership({
          id: 5,
          userId: 12,
          name: "عضو مجدول",
          memberRole: "member",
          effectiveFrom: "2026-10-07T09:00:00Z",
          active: false,
        }),
      ]);
      render(<CommitteeMemberships />);
      expect(screen.getByRole("tab", { name: /السارية/ }).textContent).toContain("1");
      const current = screen.getByRole("region", { name: "العضويات السارية" });
      expect(within(current).getByText("عضو مجدول")).toBeTruthy();
      expect(within(current).getByTestId("membership-status-5").textContent).toContain("مجدولة");
      expect(within(current).getByRole("button", { name: "إنهاء عضوية عضو مجدول" })).toBeTruthy();
      fireEvent.click(screen.getByRole("tab", { name: /التاريخية/ }));
      expect(screen.queryByText("عضو مجدول")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("عضوية سُجّل إنهاؤها لموعد لم يحن: تبقى في السارية بشارة «تنتهي في» بلا زر إنهاء ثانٍ", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-05T10:00:00.000Z"));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([
        membership({
          effectiveTo: "2026-10-05T10:02:00Z",
          endReason: "انتهاء مدة التكليف.",
          active: true,
        }),
      ]);
      render(<CommitteeMemberships />);
      const current = screen.getByRole("region", { name: "العضويات السارية" });
      expect(within(current).getByText("رئيس اللجنة")).toBeTruthy();
      expect(within(current).getByTestId("membership-status-1").textContent).toContain("تنتهي في");
      expect(screen.queryByRole("button", { name: /إنهاء عضوية/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("منح مجدول أُلغي قبل سريانه يظهر في التاريخية بلا زر إنهاء", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-05T10:00:00.000Z"));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      setMemberships([
        membership({
          id: 6,
          name: "منح ملغى",
          effectiveFrom: "2026-10-07T09:00:00Z",
          effectiveTo: "2026-10-07T09:00:00Z",
          endReason: "عُدل عن المنح.",
          active: false,
        }),
      ]);
      render(<CommitteeMemberships />);
      expect(
        within(screen.getByRole("region", { name: "العضويات السارية" })).queryByText("منح ملغى")
      ).toBeNull();
      fireEvent.click(screen.getByRole("tab", { name: /التاريخية/ }));
      expect(screen.getByText("منح ملغى")).toBeTruthy();
      expect(screen.getByTestId("membership-status-6").textContent).toContain("أُلغيت قبل سريانها");
      expect(screen.queryByRole("button", { name: /إنهاء عضوية/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("رسالة رفض الخادم تظهر كما هي (القاعدة 10)", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    setMemberships([]);
    api.errors.grantMembership = {
      message: "لا يمنح العضوية من منح الحساب دوره.",
      data: { code: "FORBIDDEN" },
    };
    render(<CommitteeMemberships />);
    openGrant();
    expect(screen.getByTestId("membership-grant-error").textContent).toContain(
      "لا يمنح العضوية من منح الحساب دوره."
    );
  });

  it("المدقق يقرأ العضويات بلا منح ولا إنهاء، ولا يُطلب المرشحون", () => {
    auth.user = { id: 40, name: "مدقق", roles: ["auditor"] };
    setMemberships([membership()]);
    render(<CommitteeMemberships />);
    expect(screen.getByText("رئيس اللجنة")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "امنح العضوية" })).toBeNull();
    expect(screen.queryByRole("button", { name: /إنهاء عضوية/ })).toBeNull();
    expect(api.queryOptions.membershipCandidates?.every(option => option?.enabled === false)).toBe(
      true
    );
  });

  it("المدقق لا يرى شريط المنح، والقائمة الفارغة تعرض حالة فراغ", () => {
    auth.user = { id: 40, name: "مدقق", roles: ["auditor"] };
    setMemberships([]);
    render(<CommitteeMemberships />);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.getByTestId("empty-state").textContent).toContain("لا عضويات سارية");
  });

  it("من لا يملك الصلاحية يُمنع ولا تُطلب البيانات", () => {
    auth.user = { id: 7, name: "باحث", roles: ["researcher"] };
    render(<CommitteeMemberships />);
    expect(screen.getByRole("alert").textContent).toContain("هذه الصفحة لأصحاب الاعتماد");
    expect(api.queryOptions.membershipsList?.every(option => option?.enabled === false)).toBe(true);
  });
});

const delegation = (overrides: Record<string, unknown> = {}) => ({
  id: 5,
  delegateUserId: 32,
  delegateName: "صاحب اعتماد ثان",
  scope: "exception_approval",
  supportTypeId: null,
  maxAmount: "5000.00",
  effectiveFrom: "2026-10-01T09:00:00Z",
  effectiveTo: null,
  documentReference: "قرار المجلس 14/1448",
  grantedByUserId: 31,
  grantedByName: "صاحب اعتماد",
  grantedAt: "2026-10-01T09:00:00Z",
  revokedAt: null,
  revokedByUserId: null,
  ...overrides,
});

describe("صفحة التفويضات (القاعدة 11)", () => {
  const openGrant = () => fireEvent.click(screen.getByRole("button", { name: "منح تفويض" }));
  afterEach(reset);

  it("المنح في درج يفتحه شريط الإجراء الثابت: لا نموذج في الصفحة قبل فتحه، وينغلق بالنجاح", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
    api.succeed = true;
    render(<Delegations />);
    expect(screen.getByTestId("action-bar")).toBeTruthy();
    expect(screen.queryByLabelText("المفوَّض")).toBeNull();
    openGrant();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
    type("مرجع قرار التفويض", "قرار المدير 22/1448");
    fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
    expect(api.calls.grantDelegation).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("حالات السجل: تحميل، وخطأ بإعادة محاولة، وفراغ؛ والمدقق بلا شريط إجراء", () => {
    auth.user = { id: 40, name: "مدقق", roles: ["auditor"] };
    api.delegationsLoading = true;
    render(<Delegations />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    expect(screen.queryByTestId("action-bar")).toBeNull();
    cleanup();
    api.delegationsLoading = false;
    api.delegationsError = { message: "تعذر تحميل السجل." };
    render(<Delegations />);
    expect(screen.getByTestId("error-state").textContent).toContain("تعذر تحميل السجل");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(api.refetch).toHaveBeenCalled();
    cleanup();
    api.delegationsError = null;
    render(<Delegations />);
    expect(screen.getByTestId("empty-state").textContent).toContain("لا تفويضات سارية");
  });

  it("السجل يعرض أول خمسة تفويضات ثم «اعرض المزيد»", () => {
    auth.user = { id: 40, name: "مدقق", roles: ["auditor"] };
    api.delegations = Array.from({ length: 7 }, (_, index) =>
      delegation({ id: index + 1, delegateName: "مفوَّض " + (index + 1) })
    );
    render(<Delegations />);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: /اعرض المزيد/ }));
    expect(screen.getAllByRole("article")).toHaveLength(7);
  });

  it("delegation_self_record: «أنا» خيار مسمى، ولا يُرسل المنح للنفس إلا بحد أعلى وتاريخ انتهاء", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.delegations = [];
    api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
    render(<Delegations />);
    openGrant();
    const select = screen.getByLabelText("المفوَّض") as HTMLSelectElement;
    expect(Array.from(select.options).find(option => option.value === "31")?.textContent).toContain(
      "تفويض المجلس الصادر لي"
    );
    fireEvent.change(select, { target: { value: "31" } });
    type("مرجع قرار التفويض", "قرار المجلس 3/1448");
    const grant = screen.getByRole("button", { name: "امنح التفويض" }) as HTMLButtonElement;
    expect(grant.disabled).toBe(true);
    expect(screen.getByTestId("delegation-self-limits").textContent).toContain(
      "حدًا أعلى للمبلغ وتاريخ انتهاء"
    );
    type("الحد الأعلى للمبلغ (اختياري)", "3000");
    expect(grant.disabled).toBe(true);
    type("حتى (اختياري)", "2027-01-01T10:00");
    expect(screen.queryByTestId("delegation-self-limits")).toBeNull();
    expect(grant.disabled).toBe(false);
    fireEvent.click(grant);
    expect(api.calls.grantDelegation?.[0]).toMatchObject({ delegateUserId: 31, maxAmount: 3000 });
    expect(api.calls.grantDelegation?.[0]?.effectiveTo).toBeInstanceOf(Date);
  });

  it("الحد الأعلى للتفويض بفاصل الآلاف (15,000) يُرسل 15000، والفاصلة الملتبسة تمنع المنح برسالتها", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.delegations = [];
    api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
    render(<Delegations />);
    openGrant();
    fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
    type("مرجع قرار التفويض", "قرار المدير 22/1448");
    const grant = screen.getByRole("button", { name: "امنح التفويض" }) as HTMLButtonElement;
    type("الحد الأعلى للمبلغ (اختياري)", "20,00");
    expect(screen.getByRole("alert").textContent).toContain("صيغة المبلغ ملتبسة");
    expect(grant.disabled).toBe(true);
    type("الحد الأعلى للمبلغ (اختياري)", "15,000");
    expect(grant.disabled).toBe(false);
    fireEvent.click(grant);
    expect(api.calls.grantDelegation?.[0]).toMatchObject({ delegateUserId: 32, maxAmount: 15000 });
  });

  it("المنح بنطاق «اعتماد الاستثناء» وحده ومرجع قرار إلزامي، ولا تظهر النطاقات المحجوزة خيارًا", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.delegations = [delegation()];
    api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
    render(<Delegations />);
    openGrant();
    const card = screen.getByRole("article", { name: /صاحب اعتماد ثان/ });
    expect(card.textContent).toContain("اعتماد الاستثناء");
    expect(card.textContent).toContain("كل البرامج"); // «برنامج» بدل «منتج»
    expect(card.textContent).toContain("قرار المجلس 14/1448");
    expect(screen.queryByRole("option", { name: /تجاوز السقف|المسار العاجل/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
    fireEvent.change(screen.getByLabelText("البرنامج"), { target: { value: "1" } });
    type("الحد الأعلى للمبلغ (اختياري)", "3000");
    const grant = screen.getByRole("button", { name: "امنح التفويض" }) as HTMLButtonElement;
    expect(grant.disabled).toBe(true);
    type("مرجع قرار التفويض", "قرار المدير 22/1448");
    expect(grant.disabled).toBe(false);
    fireEvent.click(grant);
    const sent = api.calls.grantDelegation?.[0];
    expect(sent).toMatchObject({
      delegateUserId: 32,
      scope: "exception_approval",
      supportTypeId: 1,
      maxAmount: 3000,
      documentReference: "قرار المدير 22/1448",
    });
    expect(sent?.effectiveFrom).toBeInstanceOf(Date);
    expect(sent?.idempotencyKey).toMatch(UUID);
    expect(grant.className).toContain("min-h-11");
  });

  it("منح التفويض «من الآن» يحسب وقت السريان عند الضغط بعد بقاء الصفحة مفتوحة، ويعود إليه بعد النجاح؛ والموعد اللاحق الذي مضى لا يُرسل", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 0, 0));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
      api.succeed = true;
      render(<Delegations />);
      openGrant();
      expect(
        (screen.getByRole("radio", { name: "من الآن عند المنح" }) as HTMLInputElement).checked
      ).toBe(true);
      expect(screen.queryByLabelText("يسري من")).toBeNull();
      const fill = () => {
        if (!screen.queryByRole("dialog")) openGrant();
        fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
        type("مرجع قرار التفويض", "قرار المدير 22/1448");
      };
      fill();
      const click = riyadh(2026, 9, 5, 10, 12, 30).getTime();
      vi.setSystemTime(click);
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect((api.calls.grantDelegation?.[0]?.effectiveFrom as Date).getTime()).toBe(click);
      // «حتى» قبل لحظة المنح تُرفض في الواجهة حتى في «من الآن».
      fill();
      type("حتى (اختياري)", "2026-10-05T10:05");
      expect(
        (screen.getByRole("button", { name: "امنح التفويض" }) as HTMLButtonElement).disabled
      ).toBe(true);
      type("حتى (اختياري)", "");
      fireEvent.click(screen.getByRole("radio", { name: "من موعد لاحق" }));
      type("يسري من", "2026-10-05T10:20");
      api.succeed = false;
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 30, 0));
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect(api.calls.grantDelegation).toHaveLength(1);
      expect(screen.getByTestId("delegation-grant-past").textContent).toContain("لا يسبق الآن");
      type("يسري من", "2026-10-06T08:00");
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect((api.calls.grantDelegation?.[1]?.effectiveFrom as Date).getTime()).toBe(
        riyadh(2026, 9, 6, 8, 0).getTime()
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("إعادة محاولة المنح بعد فشل الشبكة ترسل المفتاح نفسه بوقت السريان نفسه (فيُعيد الخادم النتيجة لا CONFLICT)، وتعديل أي حقل يبدأ طلبًا جديدًا", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 0, 0));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
      api.rejections.grantDelegation = { message: "تعذر الاتصال بالخادم." };
      render(<Delegations />);
      openGrant();
      fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
      type("مرجع قرار التفويض", "قرار المدير 22/1448");
      const first = riyadh(2026, 9, 5, 10, 1, 0).getTime();
      vi.setSystemTime(first);
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect(screen.getByTestId("delegation-grant-error").textContent).toContain("تعذر الاتصال");
      expect(screen.getByTestId("delegation-grant-retry").textContent).toContain("الطلب نفسه");
      // الطلب الأول ربما كُتب وضاع رده: بعد 30 ثانية تُعاد المحاولة بالمفتاح نفسه ووقت السريان نفسه.
      vi.setSystemTime(first + 30_000);
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      const [a, b] = api.calls.grantDelegation ?? [];
      expect(b?.idempotencyKey).toBe(a?.idempotencyKey);
      expect((b?.effectiveFrom as Date).getTime()).toBe(first);
      expect({ ...b, effectiveFrom: undefined }).toEqual({ ...a, effectiveFrom: undefined });
      // تعديل حقل بعد الفشل = مدخل مختلف: مفتاح جديد ووقت يُحسب عند الضغط، لا CONFLICT من الخادم.
      type("مرجع قرار التفويض", "قرار المدير 23/1448");
      const third = first + 90_000;
      vi.setSystemTime(third);
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      const c = api.calls.grantDelegation?.[2];
      expect(c?.idempotencyKey).not.toBe(a?.idempotencyKey);
      expect(c?.idempotencyKey).toMatch(UUID);
      expect((c?.effectiveFrom as Date).getTime()).toBe(third);
    } finally {
      vi.useRealTimers();
    }
  });

  it("رفض الخادم القاطع (BAD_REQUEST، كتجاوز مهلة الأثر الرجعي) يثبت أن المفتاح لم يُكتب، فتُحسب المحاولة التالية من الآن بمفتاح جديد", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 0, 0));
      auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
      api.delegationCandidates = [{ userId: 32, name: "صاحب اعتماد ثان" }];
      api.rejections.grantDelegation = { message: "تعذر الاتصال بالخادم." };
      render(<Delegations />);
      openGrant();
      fireEvent.change(screen.getByLabelText("المفوَّض"), { target: { value: "32" } });
      type("مرجع قرار التفويض", "قرار المدير 22/1448");
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      const firstKey = api.calls.grantDelegation?.[0]?.idempotencyKey;
      // بعد عشر دقائق: إعادة المحاولة بالقيمة المجمدة نفسها، فيرفضها الخادم لأنها تسبق مهلة الخمس دقائق (ولو كُتبت لأعاد نتيجتها).
      vi.setSystemTime(riyadh(2026, 9, 5, 10, 10, 0));
      api.rejections.grantDelegation = {
        message: "لا يُمنح تفويض بأثر رجعي: «يسري من» لا يسبق الآن.",
        data: { code: "BAD_REQUEST" },
      };
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect(api.calls.grantDelegation?.[1]?.idempotencyKey).toBe(firstKey);
      expect((api.calls.grantDelegation?.[1]?.effectiveFrom as Date).getTime()).toBe(
        riyadh(2026, 9, 5, 10, 0, 0).getTime()
      );
      expect(screen.queryByTestId("delegation-grant-retry")).toBeNull();
      api.rejections = {};
      api.succeed = true;
      const click = riyadh(2026, 9, 5, 10, 10, 20).getTime();
      vi.setSystemTime(click);
      fireEvent.click(screen.getByRole("button", { name: "امنح التفويض" }));
      expect(api.calls.grantDelegation?.[2]?.idempotencyKey).not.toBe(firstKey);
      expect((api.calls.grantDelegation?.[2]?.effectiveFrom as Date).getTime()).toBe(click);
    } finally {
      vi.useRealTimers();
    }
  });

  it("الإلغاء بسبب مرة واحدة، والملغى يظهر في السجل عند طلبه", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.delegations = [
      delegation(),
      delegation({
        id: 6,
        delegateName: "تفويض قديم",
        revokedAt: "2026-10-02T09:00:00Z",
        revokedByUserId: 31,
      }),
    ];
    render(<Delegations />);
    fireEvent.click(screen.getByRole("button", { name: "إلغاء تفويض صاحب اعتماد ثان" }));
    type("سبب الإلغاء", "انتهاء الحاجة إلى التفويض.");
    fireEvent.click(screen.getByRole("button", { name: "أكّد الإلغاء" }));
    expect(api.calls.revokeDelegation?.[0]).toMatchObject({
      delegationId: 5,
      reason: "انتهاء الحاجة إلى التفويض.",
    });
    expect(screen.queryByRole("button", { name: "إلغاء تفويض تفويض قديم" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "اعرض الملغاة والمنتهية" }));
    expect(api.queryInputs.delegationsList?.at(-1)).toEqual({ includeRevoked: true });
  });

  it("المدقق يقرأ السجل بلا منح ولا إلغاء، ولا يُطلب المرشحون", () => {
    auth.user = { id: 40, name: "مدقق", roles: ["auditor"] };
    api.delegations = [delegation()];
    render(<Delegations />);
    expect(screen.getByRole("article", { name: /صاحب اعتماد ثان/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "امنح التفويض" })).toBeNull();
    expect(screen.queryByRole("button", { name: /إلغاء تفويض/ })).toBeNull();
    expect(api.queryOptions.delegationCandidates?.every(option => option?.enabled === false)).toBe(
      true
    );
  });

  it("رسالة رفض الخادم للمنح تظهر كما هي (تفويض دائري مثلًا)", () => {
    auth.user = { id: 31, name: "صاحب اعتماد", roles: ["approval_authority"] };
    api.errors.grantDelegation = {
      message: "لا يُمنح تفويض لمن منحك تفويضًا ساريًا بالنطاق نفسه.",
      data: { code: "FORBIDDEN" },
    };
    render(<Delegations />);
    openGrant();
    expect(screen.getByTestId("delegation-grant-error").textContent).toContain(
      "لا يُمنح تفويض لمن منحك"
    );
  });
});
