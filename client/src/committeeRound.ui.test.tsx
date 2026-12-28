import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * جولة التصويت. البيانات من committee.package كما في العقد، والخادم هو السلطة
 * هذه الاختبارات تثبت ما تعرضه الشاشة وما ترسله، لا قواعد الخادم.
 */
const auth = vi.hoisted(() => ({
  user: { id: 5, name: "عضو", roles: ["committee_member"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const s = vi.hoisted(() => ({
  pkg: null as unknown,
  pkgError: null as unknown,
  pkgCalls: [] as Array<{ input: unknown; options: { enabled?: boolean } | undefined }>,
  rounds: [] as unknown[],
  catalog: [] as unknown[],
  roundsCalls: [] as Array<{ input: unknown; options: { enabled?: boolean } | undefined }>,
  refetch: vi.fn(async () => undefined),
  calls: {} as Record<string, unknown[]>,
  impl: {} as Record<string, (input: unknown) => Promise<unknown>>,
}));

vi.mock("@/lib/trpc", () => {
  const mutation = (name: string) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: (input: unknown) => {
        (s.calls[name] ??= []).push(input);
        return (s.impl[name] ?? (async () => ({})))(input);
      },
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
      committee: {
        package: {
          useQuery: (input: unknown, options?: { enabled?: boolean }) => {
            s.pkgCalls.push({ input, options });
            return {
              data: options?.enabled === false ? undefined : s.pkg,
              isLoading: false,
              error: s.pkgError,
              refetch: s.refetch,
            };
          },
        },
        myRounds: {
          useQuery: (input: unknown, options?: { enabled?: boolean }) => {
            s.roundsCalls.push({ input, options });
            return {
              data: options?.enabled === false ? undefined : s.rounds,
              isLoading: false,
              error: null,
              refetch: s.refetch,
            };
          },
        },
        castVote: mutation("castVote"),
        disclose: mutation("disclose"),
        recordAttendance: mutation("recordAttendance"),
        tallyPreview: mutation("tallyPreview"),
        closeRound: mutation("closeRound"),
        castTiebreak: mutation("castTiebreak"),
        returnToResearch: mutation("returnToResearch"),
        decideItems: mutation("decideItems"),
      },
      policyCatalog: {
        listFields: {
          useQuery: () => ({ data: s.catalog, isLoading: false, error: null, refetch: s.refetch }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));

import CommitteeRound from "@/pages/CommitteeRound";
import { DECISION_TITLES_AR, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CHAIR = { id: 6, name: "رئيس", roles: ["committee_chair"] };

type Overrides = {
  round?: Record<string, unknown>;
  package?: Record<string, unknown>;
  me?: Record<string, unknown>;
  participants?: unknown[];
  extra?: Record<string, unknown>;
};
/** الافتراضي بشكل مخرج committee.package: الحقائق مفتاح وقيمة وحالة وفترة بلا اسم عربي، وround.applicationId (31) كما يعيده الخادم. */
const pkgOf = (o: Overrides = {}) => ({
  round: {
    id: 40,
    applicationId: 31,
    roundNumber: 2,
    status: "open",
    councilSize: 5,
    openedAt: "2026-10-04T08:00:00Z",
    closedAt: null,
    scoreMapped: false,
    castingVoteEnabled: false,
    ...o.round,
  },
  package: {
    packageId: 12,
    contentHashPrefix: "a1b2c3d4",
    createdAt: "2026-10-03T09:30:00Z",
    supersededAt: null,
    facts: [
      { key: "dependents", value: 4, evidenceState: "declared" },
      {
        key: "monthlyIncome",
        value: 3200,
        evidenceState: "verified",
        periodStart: "2026-07-01",
        periodEnd: "2026-09-30",
      },
    ],
    evidence: [{ id: 3, type: "official_source", state: "verified" }],
    documents: [
      { id: 8, type: "rent_contract", verificationState: "verified", committeeViewable: true },
      { id: 9, type: "other", verificationState: "verified", committeeViewable: false },
    ],
    recommendationText: "توصي الدراسة بالموافقة لثبوت الحاجة واستقرار الالتزام الإيجاري.",
    recommendedAmount: "1500.00",
    tableAmount: null,
    recipientType: "applicant",
    evaluation: {
      outcome: "eligible",
      totalScore: "55.00",
      presentationGate: {
        preVoteScore: 55,
        maxVoteScore: 25,
        finalThreshold: 65,
        reachable: true,
        mode: "score_reachable",
      },
    },
    ...o.package,
  },
  me: {
    memberRole: "member",
    attendance: "present",
    recusal: "none",
    disclosedAt: "2026-10-04T08:05:00Z",
    myVote: null,
    ...o.me,
  },
  ...(o.participants ? { participants: o.participants } : {}),
  ...o.extra,
});
const participants = [
  {
    userId: 6,
    name: "رئيس اللجنة",
    memberRole: "chair",
    attendance: "present",
    recusal: "none",
    disclosed: true,
    voted: false,
  },
  {
    userId: 5,
    name: "عضو أول",
    memberRole: "member",
    attendance: "present",
    recusal: "none",
    disclosed: true,
    voted: true,
  },
  {
    userId: 7,
    name: "عضو ثانٍ",
    memberRole: "member",
    attendance: null,
    recusal: "none",
    disclosed: false,
    voted: false,
  },
  {
    userId: 8,
    name: "عضو متنحٍّ",
    memberRole: "member",
    attendance: "present",
    recusal: "auto",
    disclosed: false,
    voted: false,
  },
];

const renderRound = (path = "/committee/round/40") => {
  window.history.pushState({}, "", path);
  return render(<CommitteeRound />);
};

describe("جولة التصويت", () => {
  beforeEach(() => {
    s.pkg = pkgOf();
    s.pkgError = null;
    s.pkgCalls = [];
    s.rounds = [];
    s.catalog = [
      { id: 1, key: "monthlyIncome", name: "إجمالي الدخل الشهري", unitLabel: "ريال شهريًا" },
    ];
    s.roundsCalls = [];
    s.calls = {};
    s.impl = {};
    s.refetch.mockClear();
    auth.user = { id: 5, name: "عضو", roles: ["committee_member"] };
  });
  afterEach(() => cleanup());

  it("يعرض ترويسة الحزمة المجمّدة برقمها وأول ثمانية أحرف من بصمتها وتاريخ التجميد، ويقرأ الحزمة بمعرّف الجولة من المسار", () => {
    renderRound();
    const header = screen.getByTestId("package-header");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(header.textContent).toContain("ملف العرض رقم 12");
    expect(within(header).getByText("a1b2c3d4").getAttribute("dir")).toBe("ltr");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(header.textContent).toContain("ثُبّت");
    expect(header.textContent).toContain("الجولة 2");
    expect(s.pkgCalls.at(-1)?.input).toEqual({ roundId: 40 });
    expect(s.pkgCalls.at(-1)?.options?.enabled).toBe(true);
  });

  it("يعرض ملخص الحزمة من قائمة السماح وحدها: الحقائق والتقييم وبوابة العرض والتوصية والمبلغ، والمستندات أنواعًا وحالات بلا فتح", () => {
    s.pkg = pkgOf({
      extra: { applicantData: { nationalId: "رقم هوية سري 1234567890" } },
      package: { storageUrl: "https://files.example/medical.pdf" },
    });
    renderRound();
    const summary = screen.getByTestId("package-summary");
    expect(summary.textContent).toContain("إجمالي الدخل الشهري");
    expect(summary.textContent).toContain("3,200");
    expect(summary.textContent).toContain("توصي الدراسة بالموافقة");
    expect(summary.textContent).toContain("1,500");
    expect(summary.textContent).toContain("مستوفٍ");
    expect(screen.getByTestId("presentation-gate").textContent).toMatch(/55.*25.*80.*65/);
    expect(summary.textContent).toContain("عقد الإيجار");
    expect(summary.textContent).toContain("لا يُفتح للجنة");
    expect(document.body.textContent).not.toContain("رقم هوية سري");
    expect(document.querySelector("a[href*='medical']")).toBeNull();
    expect(summary.textContent).not.toMatch(/eligible|verified|rent_contract/);
  });

  it("توصية الباحث نص كتبه إنسان تُعرض للعضو كما كُتبت ولو حوت حروفًا لاتينية، لا «توصية مسجلة»", () => {
    s.pkg = pkgOf({
      package: {
        recommendationText: "توصي الدراسة بصرف 1500 SAR شهريًا عبر المحفظة الرقمية لثبوت الحاجة.",
      },
    });
    renderRound();
    const summary = screen.getByTestId("package-summary");
    expect(summary.textContent).toContain(
      "توصي الدراسة بصرف 1500 SAR شهريًا عبر المحفظة الرقمية لثبوت الحاجة."
    );
    expect(summary.textContent).not.toContain("توصية مسجلة");
    cleanup();
    s.pkg = pkgOf({ package: { recommendationText: "  " } });
    renderRound();
    expect(screen.getByTestId("package-summary").textContent).toContain("توصية مسجلة");
  });

  it("اسم الحقيقة من قاموس المفاهيم بمفتاحها لا المفتاح الخام، والمفتاح غير المعرّف باسم عربي عام، والوحدة والفترة تظهران والأرقام بلا انعكاس", () => {
    renderRound();
    const facts = within(screen.getByTestId("package-summary")).getByRole("list", {
      name: "الحقائق المعتمدة",
    });
    const income = within(facts).getByText("إجمالي الدخل الشهري").closest("li")!;
    expect(income.textContent).toContain("3,200 ريال شهريًا");
    const period = within(income).getByTestId("fact-period");
    expect(period.textContent).toBe("الفترة 2026-07-01 إلى 2026-09-30");
    expect(within(period).getByText("2026-07-01").getAttribute("dir")).toBe("ltr");
    expect(facts.textContent).toContain("مفهوم غير معرّف في القاموس");
    expect(facts.textContent).not.toMatch(/monthlyIncome|dependents/);
    expect(within(facts).getAllByTestId("fact-period")).toHaveLength(1);
  });

  it("قيمة حقيقة الاختيار تُعرض باسم خيارها العربي من القاموس، والاختيار المتعدد بأسماء خياراته مفصولة بفاصلة، والرمز غير المعرّف بنص عام لا برمزه", () => {
    s.catalog = [
      {
        id: 2,
        key: "housingType",
        name: "نوع السكن",
        unitLabel: null,
        options: [
          { id: "rent", labelAr: "مستأجر" },
          { id: "owned", labelAr: "ملك" },
        ],
      },
      {
        id: 3,
        key: "needs",
        name: "الاحتياجات",
        unitLabel: null,
        options: [
          { id: "medical", labelAr: "علاجية" },
          { id: "housing", labelAr: "سكنية" },
          { id: "other", labelAr: "أخرى", isOther: true },
        ],
      },
      {
        id: 4,
        key: "workStatus",
        name: "الحالة الوظيفية",
        unitLabel: null,
        options: JSON.stringify([{ id: "1", labelAr: "يعمل" }]),
      },
      {
        id: 5,
        key: "health",
        name: "الحالة الصحية",
        unitLabel: null,
        options: [{ id: "chronic", labelAr: "مرض مزمن" }],
      },
    ];
    s.pkg = pkgOf({
      package: {
        facts: [
          { key: "housingType", value: "rent", evidenceState: "verified" },
          { key: "needs", value: ["medical", "housing"], evidenceState: "verified" },
          { key: "workStatus", value: "1", evidenceState: "verified" },
          { key: "health", value: ["chronic", "zzz"], evidenceState: "declared" },
          { key: "dependents", value: ["a1"], evidenceState: "declared" },
        ],
      },
    });
    renderRound();
    const facts = within(screen.getByTestId("package-summary")).getByRole("list", {
      name: "الحقائق المعتمدة",
    });
    expect(within(facts).getByText("نوع السكن").closest("li")!.textContent).toContain("مستأجر");
    expect(within(facts).getByText("الاحتياجات").closest("li")!.textContent).toContain(
      "علاجية، سكنية"
    );
    expect(within(facts).getByText("الحالة الوظيفية").closest("li")!.textContent).toContain("يعمل");
    expect(within(facts).getByText("الحالة الصحية").closest("li")!.textContent).toContain(
      "مرض مزمن، قيمة مسجلة"
    );
    expect(facts.textContent).toContain("قيمة مركبة مسجلة");
    expect(facts.textContent).not.toMatch(/rent|medical|housing|chronic|zzz|a1/);
  });

  it("المستلم بتسمية عربية لكل قيمة يرسلها الخادم (المتقدم والمؤجر ومزود الخدمة وجهة تحددها اللجنة)", () => {
    const labels = {
      applicant: "مقدم الطلب",
      landlord: "المؤجر",
      service_provider: "مزود الخدمة",
      committee_designated: "جهة تحددها اللجنة",
    };
    for (const [recipientType, label] of Object.entries(labels)) {
      s.pkg = pkgOf({ package: { recipientType } });
      renderRound();
      const summary = screen.getByTestId("package-summary");
      expect(within(summary).getByText(label)).toBeTruthy();
      expect(summary.textContent).not.toContain("نوع مستلم مسجل");
      expect(summary.textContent).not.toContain(recipientType);
      cleanup();
    }
  });

  it("الإفصاح خطوة إلزامية قبل التصويت: خيارات الصوت معطلة، و«لا» يرسل إفصاحًا بلا تعارض بمفتاح منع تكرار", async () => {
    s.pkg = pkgOf({ me: { disclosedAt: null } });
    renderRound();
    expect(screen.getByText("الإفصاح لا يُعدَّل بعد تسجيله.")).toBeTruthy();
    expect((screen.getByRole("radio", { name: /لا أوافق/ }) as HTMLInputElement).disabled).toBe(
      true
    );
    expect(
      (within(screen.getByTestId("action-bar")).getByRole("button") as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "لا" }));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الإفصاح" }));
    await waitFor(() => expect(s.calls.disclose).toHaveLength(1));
    const sent = s.calls.disclose[0] as {
      roundId: number;
      conflict: boolean;
      reason?: string;
      idempotencyKey: string;
    };
    expect(sent).toMatchObject({ roundId: 40, conflict: false });
    expect(sent.reason).toBeUndefined();
    expect(sent.idempotencyKey).toMatch(UUID);
    expect(s.refetch).toHaveBeenCalled();
  });

  it("التنحي بإفصاح يشترط السبب قبل الإرسال", async () => {
    s.pkg = pkgOf({ me: { disclosedAt: null } });
    renderRound();
    fireEvent.click(screen.getByRole("radio", { name: "نعم، أتنحى" }));
    const submit = screen.getByRole("button", { name: "سجّل الإفصاح" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب التنحي *"), {
      target: { value: "قرابة مع المتقدم من الدرجة الثانية" },
    });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(s.calls.disclose).toHaveLength(1));
    expect(s.calls.disclose[0]).toMatchObject({
      roundId: 40,
      conflict: true,
      reason: "قرابة مع المتقدم من الدرجة الثانية",
    });
  });

  it("الخيارات الثلاثة بطاقات اختيار داخل المحتوى (radiogroup بارتفاع 56px)، و«سجّل صوتي» يفتح درج تأكيد يذكر رقم الحزمة ثم يرسل الصوت", async () => {
    renderRound();
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    const group = screen.getByRole("radiogroup", { name: "صوتك على الطلب" });
    const cards = within(group).getAllByRole("radio");
    expect(cards.map(card => card.closest("label")?.textContent?.trim())).toEqual([
      "أوافق",
      "لا أوافق",
      "أمتنع",
    ]);
    for (const card of cards) expect(card.closest("label")?.className).toContain("min-h-14");
    const bar = within(screen.getByTestId("action-bar")).getByRole("button", {
      name: "سجّل صوتي",
    }) as HTMLButtonElement;
    expect(bar.disabled).toBe(true);
    fireEvent.click(within(group).getByRole("radio", { name: "لا أوافق" }));
    expect(bar.disabled).toBe(false);
    fireEvent.click(bar);
    const confirm = await screen.findByRole("button", { name: "تأكيد الصوت" });
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.getByTestId("vote-confirm-summary").textContent).toContain(
      "«لا أوافق» على ملف العرض رقم 12"
    );
    s.impl.castVote = async () => {
      throw Object.assign(new Error("لم يُسجَّل حضورك في الجولة."), {
        data: { workflow: { stops: ["voter_not_present"] } },
      });
    };
    fireEvent.click(confirm);
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    s.impl.castVote = async () => ({ voteId: 3 });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الصوت" }));
    await waitFor(() => expect(s.calls.castVote).toHaveLength(2));
    const [first, second] = s.calls.castVote as Array<{ idempotencyKey: string }>;
    expect(first).toMatchObject({ roundId: 40, packageId: 12, value: "reject" });
    expect(first.idempotencyKey).toMatch(UUID);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(s.refetch).toHaveBeenCalled();
  });

  it("بعد التصويت: «صوتك مسجل على الحزمة #12 ويمكنك تعديله حتى إغلاق الجولة»، والتعديل لا يُتاح إلا بقيمة مختلفة", () => {
    s.pkg = pkgOf({ me: { myVote: { value: "approve", castAt: "2026-10-04T09:00:00Z" } } });
    renderRound();
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.getByTestId("my-vote-status").textContent).toContain(
      "صوتك مسجل على ملف العرض رقم 12 ويمكنك تعديله حتى إغلاق الجولة"
    );
    expect((screen.getByRole("radio", { name: "أوافق" }) as HTMLInputElement).checked).toBe(true);
    const bar = within(screen.getByTestId("action-bar")).getByRole("button", {
      name: "عدّل صوتي",
    }) as HTMLButtonElement;
    expect(bar.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "أمتنع" }));
    expect(bar.disabled).toBe(false);
  });

  it("من لم يُسجَّل حضوره يسجّل حضوره لنفسه بقيمة «حاضر» فقط قبل التصويت", async () => {
    s.pkg = pkgOf({ me: { attendance: null } });
    renderRound();
    expect((screen.getByRole("radio", { name: "أوافق" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "سجّل حضوري" }));
    await waitFor(() => expect(s.calls.recordAttendance).toHaveLength(1));
    expect(s.calls.recordAttendance[0]).toMatchObject({
      roundId: 40,
      userId: 5,
      attendance: "present",
    });
    expect((s.calls.recordAttendance[0] as { idempotencyKey: string }).idempotencyKey).toMatch(
      UUID
    );
  });

  it("المتنحي لا يرى خيارات التصويت ولا شريط الإجراء", () => {
    s.pkg = pkgOf({ me: { recusal: "auto", disclosedAt: null } });
    renderRound();
    expect(screen.getByTestId("recused-notice").textContent).toContain("متنحٍّ تلقائيًا");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.queryByRole("radiogroup", { name: "صوتك على الطلب" })).toBeNull();
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("جولة مفتوحة نُسخت حزمتها: شريط الإلغاء ولا تصويت ولا إغلاق", () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: { applicationId: 31 },
      package: { supersededAt: "2026-10-05T10:00:00Z" },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    expect(screen.getByRole("alert").textContent).toContain("تغيّرت بيانات الطلب، أُلغيت هذه الجولة");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.queryByRole("radiogroup", { name: "صوتك على الطلب" })).toBeNull();
    expect(screen.queryByRole("button", { name: "إغلاق الجولة" })).toBeNull();
    expect(screen.queryByTestId("vote-progress")).toBeNull();
  });

  it("جولة مغلقة بنتيجة ثم نُسخت حزمتها (تغيّر البيانات أثناء انتظار القرار): ملاحظة محايدة بلا شريط إلغاء، وبلا قرارات مسموحة ولا رابط قرار", () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: {
        applicationId: 31,
        status: "closed",
        closedAt: "2026-10-04T12:00:00Z",
        resultCategory: "majority",
        outcome: "decision_ready",
      },
      package: { supersededAt: "2026-10-05T10:00:00Z" },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    expect(screen.queryByRole("alert")).toBeNull();
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.getByTestId("superseded-after-close").textContent).toContain(
      "استُبدل ملف العرض في هذه الجولة بملف أحدث بعد إغلاقها، فلا يُسجَّل عليه قرار"
    );
    expect(screen.getByTestId("round-result").textContent).toContain("أغلبية");
    expect(screen.queryByRole("list", { name: "القرارات المسموحة" })).toBeNull();
    expect(screen.queryByRole("link", { name: /صفحة الطلب/ })).toBeNull();
  });

  it("بعد «إعادة للدراسة» على جولة مغلقة (T19 ينسخ الحزمة): ملاحظة الإعادة لا شريط الإلغاء، ولا زر إعادة ثانٍ", () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: {
        applicationId: 31,
        status: "closed",
        closedAt: "2026-10-04T12:00:00Z",
        resultCategory: "majority",
        outcome: "returned_to_research",
      },
      package: { supersededAt: "2026-10-05T10:00:00Z" },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("superseded-after-close").textContent).toContain(
      "أُعيد الطلب للدراسة بعد هذه الجولة"
    );
    expect(screen.queryByRole("button", { name: "إعادة للدراسة" })).toBeNull();
    expect(screen.queryByRole("link", { name: /صفحة الطلب/ })).toBeNull();
  });

  it("حالة حضور أو تنحٍّ غير معروفة من الخادم لا تُعامل «حاضرًا مؤهلًا» في التقدم", () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      me: { memberRole: "chair" },
      participants: [
        ...participants,
        {
          userId: 9,
          name: "عضو ثالث",
          memberRole: "member",
          attendance: "present",
          recusal: "pending_x",
          disclosed: true,
          voted: false,
        },
      ],
    });
    renderRound();
    expect(screen.getByTestId("vote-progress").textContent).toContain("صوّت 1 من 2");
    expect(screen.getByRole("listitem", { name: "عضو ثالث" }).textContent).toContain(
      "حالة تنحٍّ غير معروفة"
    );
  });

  it("الجولة الملغاة: شريط تحذير ولا تصويت", () => {
    s.pkg = pkgOf({
      round: { status: "voided" },
      package: { supersededAt: "2026-10-05T10:00:00Z" },
    });
    renderRound();
    expect(screen.getByRole("alert").textContent).toContain("تغيّرت بيانات الطلب، أُلغيت هذه الجولة");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.queryByRole("radiogroup", { name: "صوتك على الطلب" })).toBeNull();
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("العضو لا يرى لوحة الرئيس ولا نتيجة محتسبة قبل الإغلاق، ولا تُستدعى معاينة النتيجة", () => {
    renderRound();
    expect(screen.queryByTestId("chair-panel")).toBeNull();
    expect(screen.queryByTestId("round-result")).toBeNull();
    expect(screen.queryByRole("button", { name: "إغلاق الجولة" })).toBeNull();
    expect(s.calls.tallyPreview).toBeUndefined();
  });

  it("لوحة الحضور للرئيس: من صوّت لا يُعرض له إلا «حاضر»، وتقدم التصويت بلا قيمة أي صوت، وتغيير الحضور يرسل recordAttendance", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    renderRound();
    const panel = screen.getByTestId("chair-panel");
    expect(screen.getByTestId("vote-progress").textContent).toContain("صوّت 1 من 2");
    const voted = within(panel).getByRole("listitem", { name: "عضو أول" });
    expect(within(voted).queryByRole("button", { name: "معتذر" })).toBeNull();
    expect(within(voted).queryByRole("button", { name: "غائب" })).toBeNull();
    expect(voted.textContent).toContain("صوّت");
    expect(panel.textContent).not.toMatch(/أوافق|لا أوافق|أمتنع/);
    const absentee = within(panel).getByRole("listitem", { name: "عضو ثانٍ" });
    const present = within(absentee).getByRole("button", { name: "حاضر" });
    expect(present.className).toContain("min-h-11");
    fireEvent.click(present);
    await waitFor(() => expect(s.calls.recordAttendance).toHaveLength(1));
    expect(s.calls.recordAttendance[0]).toMatchObject({
      roundId: 40,
      userId: 7,
      attendance: "present",
    });
  });

  it("إغلاق الجولة: درج يعرض النتيجة المحتسبة والنصاب والمقام من tallyPreview مرة واحدة، ولا يعرض «الإغلاق دون نتيجة» لجولة مكتملة", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      me: { memberRole: "chair", myVote: { value: "approve", castAt: "2026-10-04T09:00:00Z" } },
      participants,
    });
    // عضو متنحٍّ تلقائيًا غائب: recusedCount يعدّ كل اللقطة (2) لا الحاضرين، فالحاضرون غير المتنحين = eligibleVoterCount = 3 لا 4-2.
    s.impl.tallyPreview = async () => ({
      councilSize: 5,
      presentCount: 4,
      recusedCount: 2,
      eligibleVoterCount: 3,
      approveCount: 2,
      rejectCount: 1,
      abstainCount: 0,
      quorumMet: true,
      category: "majority",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      votedCount: 3,
      votesHidden: false,
      closeWithoutResultAllowed: false,
    });
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "إغلاق الجولة" })
    );
    const preview = await screen.findByTestId("tally-preview");
    expect(preview.textContent).toContain("أغلبية");
    expect(preview.textContent).toContain("النصاب مكتمل: الحاضرون غير المتنحين 3 من 5، والمطلوب 3");
    expect(preview.textContent).toMatch(/مقام التصويت.*3/);
    expect(screen.queryByRole("checkbox", { name: /الإغلاق دون نتيجة/ })).toBeNull();
    expect(s.calls.tallyPreview).toEqual([{ roundId: 40 }]);
    fireEvent.click(screen.getByRole("button", { name: "تأكيد إغلاق الجولة" }));
    await waitFor(() => expect(s.calls.closeRound).toHaveLength(1));
    const sent = s.calls.closeRound[0] as {
      roundId: number;
      closeWithoutResultReason?: string;
      idempotencyKey: string;
    };
    expect(sent.roundId).toBe(40);
    expect(sent.closeWithoutResultReason).toBeUndefined();
    expect(sent.idempotencyKey).toMatch(UUID);
    expect(s.calls.tallyPreview).toHaveLength(1);
  });

  it("رموز «قرار مطلوب» تُعرض كلها على الرئيس: الأخص أولًا وvoting-council-size العام آخرها، لا الأول وحده", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    s.impl.tallyPreview = async () => ({
      councilSize: 4,
      presentCount: 4,
      recusedCount: 0,
      eligibleVoterCount: 4,
      approveCount: 2,
      rejectCount: 2,
      abstainCount: 0,
      quorumMet: true,
      category: "tie",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      decisionCode: "voting-more-info-tie",
      decisionCodes: ["voting-more-info-tie", "voting-council-size"],
      votedCount: 4,
      votesHidden: false,
      closeWithoutResultAllowed: false,
    });
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("chair-panel")).getByRole("button", { name: "إغلاق الجولة" })
    );
    const codes = await screen.findByTestId("tally-decision-codes");
    expect(codes.textContent).toContain("بنود قرار مطلوب");
    expect(Array.from(codes.querySelectorAll("bdi")).map(node => node.textContent)).toEqual([
      DECISION_TITLES_AR["voting-more-info-tie"],
      DECISION_TITLES_AR["voting-council-size"],
    ]); // العنوان لا الرمز
    expect(codes.textContent).not.toMatch(DECISION_CODE_IN_TEXT);
  });

  it("الإغلاق دون نتيجة يظهر لعدم اكتمال النصاب فقط ويشترط السبب", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    s.impl.tallyPreview = async () => ({
      councilSize: 5,
      presentCount: 2,
      recusedCount: 0,
      eligibleVoterCount: 2,
      approveCount: 0,
      rejectCount: 0,
      abstainCount: 0,
      quorumMet: false,
      category: "quorum_not_met",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      votedCount: 0,
      votesHidden: true,
      closeWithoutResultAllowed: true,
    });
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("chair-panel")).getByRole("button", { name: "إغلاق الجولة" })
    );
    expect((await screen.findByTestId("tally-preview")).textContent).toContain("النصاب غير مكتمل");
    fireEvent.click(screen.getByRole("checkbox", { name: /الإغلاق دون نتيجة/ }));
    const confirm = screen.getByRole("button", { name: "تأكيد إغلاق الجولة" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب الإغلاق دون نتيجة *"), {
      target: { value: "غاب أكثر الأعضاء عن الجلسة" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(s.calls.closeRound).toHaveLength(1));
    expect(s.calls.closeRound[0]).toMatchObject({
      roundId: 40,
      closeWithoutResultReason: "غاب أكثر الأعضاء عن الجلسة",
    });
  });

  it("التصويت غير المكتمل: الأعداد مخفية (votesHidden) فلا تُعرض أصفارًا، بل «صوّت 3 من 4» وتنبيه أن القيم تظهر بعد اكتمال التصويت", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    s.impl.tallyPreview = async () => ({
      councilSize: 5,
      presentCount: 4,
      recusedCount: 0,
      eligibleVoterCount: 4,
      approveCount: 0,
      rejectCount: 0,
      abstainCount: 0,
      quorumMet: true,
      category: "incomplete",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      votedCount: 3,
      votesHidden: true,
      closeWithoutResultAllowed: true,
    });
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("chair-panel")).getByRole("button", { name: "إغلاق الجولة" })
    );
    const preview = await screen.findByTestId("tally-preview");
    expect(preview.textContent).toContain("صوّت 3 من 4");
    expect(preview.textContent).toContain("لا تظهر قيم الأصوات قبل اكتمال التصويت");
    expect(preview.textContent).not.toMatch(/أوافق|لا أوافق|أمتنع/);
    expect(
      within(within(preview).getByTestId("votes-hidden")).getByText("3").closest("[dir=ltr]")
    ).toBeTruthy();
  });

  it("رفض المعاينة الثانية بعد تغيّر الأصوات (قفل المعاينة): تظهر رسالة الخادم، ويبقى «تأكيد إغلاق الجولة» متاحًا فيحتسب الخادم النتيجة عند الإغلاق", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    const diff =
      "تغيّرت الأصوات أو الحضور بعد أن رأيت النتيجة المحتسبة في هذه الجولة، فلا تُعرض معاينة ثانية تكشف الفرق. أغلق الجولة لتظهر النتيجة.";
    s.impl.tallyPreview = async () => {
      throw Object.assign(new Error(diff), {
        data: { workflow: { stops: ["vote_locked_after_preview"] } },
      });
    };
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("chair-panel")).getByRole("button", { name: "إغلاق الجولة" })
    );
    expect((await screen.findByTestId("preview-locked")).textContent).toContain(diff);
    expect(screen.queryByText("يمنع فصل الواجبات هذا الإجراء على هذا الطلب.")).toBeNull();
    expect(screen.queryByText(/يجري احتساب النتيجة/)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /الإغلاق دون نتيجة/ })).toBeNull();
    const confirm = screen.getByRole("button", { name: "تأكيد إغلاق الجولة" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    s.impl.closeRound = async () => ({ category: "majority", outcome: "decision_ready" });
    fireEvent.click(confirm);
    await waitFor(() => expect(s.calls.closeRound).toHaveLength(1));
    expect(s.calls.closeRound[0]).toMatchObject({ roundId: 40 });
    expect(
      (s.calls.closeRound[0] as { closeWithoutResultReason?: string }).closeWithoutResultReason
    ).toBeUndefined();
    expect(s.calls.tallyPreview).toHaveLength(1);
  });

  it("رفض آخر للمعاينة (ليس قفلها) يبقي التأكيد معطلًا ويعرض السبب", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    s.impl.tallyPreview = async () => {
      throw Object.assign(new Error("الجولة ليست مفتوحة؛ أُغلقت أو أُلغيت. حدّث الصفحة."), {
        data: { workflow: { stops: ["round_not_open"] } },
      });
    };
    renderRound();
    fireEvent.click(
      within(screen.getByTestId("chair-panel")).getByRole("button", { name: "إغلاق الجولة" })
    );
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    expect(screen.queryByTestId("preview-locked")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "تأكيد إغلاق الجولة" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("رسالة الخادم الخاصة لا تضيع خلف رمز التوقف العام: رفض الصوت بقفل المعاينة يعرض سببه الحقيقي، والرسالة العامة لا تتكرر", async () => {
    s.pkg = pkgOf();
    renderRound();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: /صوتك/ })).getByRole("radio", { name: "أوافق" })
    );
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "سجّل صوتي" })
    );
    const lock = "رأيت أعداد الأصوات في معاينة هذه الجولة، فلا تصوّت ولا تغيّر صوتك بعدها فيها.";
    s.impl.castVote = async () => {
      throw Object.assign(new Error(lock), {
        data: { workflow: { stops: ["vote_locked_after_preview"] } },
      });
    };
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد الصوت" }));
    expect((await screen.findByTestId("failure-detail")).textContent).toBe(lock);
    cleanup();
    renderRound();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: /صوتك/ })).getByRole("radio", { name: "أوافق" })
    );
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "سجّل صوتي" })
    );
    s.impl.castVote = async () => {
      throw Object.assign(new Error("لم يُسجَّل حضورك في الجولة، فلا يُقبل صوتك."), {
        data: { workflow: { stops: ["voter_not_present"] } },
      });
    };
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد الصوت" }));
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    expect(screen.queryByTestId("failure-detail")).toBeNull();
  });

  it("صوت الترجيح لا يظهر إلا إن فعّلته سياسة الجولة، ويُختار في المحتوى ثم يؤكد بسبب", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    renderRound();
    expect(screen.queryByRole("button", { name: "صوت الترجيح" })).toBeNull();
    cleanup();
    s.pkg = pkgOf({
      round: { castingVoteEnabled: true },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    fireEvent.click(screen.getByRole("button", { name: "صوت الترجيح" }));
    const group = await screen.findByRole("radiogroup", { name: "صوت الترجيح" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map(radio => radio.closest("label")?.textContent?.trim())
    ).toEqual(["أوافق", "لا أوافق"]);
    fireEvent.click(within(group).getByRole("radio", { name: "أوافق" }));
    const confirm = screen.getByRole("button", { name: "تأكيد صوت الترجيح" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب الترجيح *"), {
      target: { value: "ترجيح بحسب لائحة الجهة" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(s.calls.castTiebreak).toHaveLength(1));
    expect(s.calls.castTiebreak[0]).toMatchObject({
      roundId: 40,
      value: "approve",
      reason: "ترجيح بحسب لائحة الجهة",
    });
  });

  it("بعد الإغلاق: نتيجة الجولة والنصاب بالعربية، والقرارات المسموحة لمن يسجل القرار برابط صفحة الطلب، وبلا خيارات تصويت", () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: {
        applicationId: 31,
        status: "closed",
        closedAt: "2026-10-04T12:00:00Z",
        resultCategory: "minority",
        outcome: "decision_ready",
      },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    const result = screen.getByTestId("round-result");
    expect(result.textContent).toContain("أقلية");
    expect(result.textContent).toContain("جاهزة للقرار");
    expect(result.textContent).toContain("النصاب مكتمل");
    const allowed = within(result).getByRole("list", { name: "القرارات المسموحة" });
    expect(allowed.textContent).not.toContain("اعتماد");
    expect(allowed.textContent).toContain("رفض");
    expect(
      within(result)
        .getByRole("link", { name: /صفحة الطلب/ })
        .getAttribute("href")
    ).toBe("/application/31");
    // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
    expect(screen.queryByRole("radiogroup", { name: "صوتك على الطلب" })).toBeNull();
    expect(screen.queryByRole("button", { name: "إغلاق الجولة" })).toBeNull();
  });

  it("أساس الإجماع غير المحسوم في نمط النقاط: لا قرار حتى يُحسم بند أساس الإجماع", () => {
    s.pkg = pkgOf({
      round: {
        status: "closed",
        resultCategory: "unanimity_undetermined",
        outcome: "decision_ready",
        scoreMapped: true,
      },
    });
    renderRound();
    expect(screen.getByTestId("round-result").textContent).toContain("فلا يُسجَّل قرار حتى يُحسم");
    expect(screen.getByTestId("round-result").textContent).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(screen.queryByRole("list", { name: "القرارات المسموحة" })).toBeNull();
  });

  it("إعادة للدراسة للرئيس بعد الإغلاق بسبب مكتوب، بمعرّف الطلب من الجولة، وإعادة العرض تدل على طابور «قيد الإعداد»", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: {
        applicationId: 31,
        status: "closed",
        resultCategory: "tie",
        outcome: "needs_represent",
      },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound();
    expect(screen.getByTestId("round-result").textContent).toContain("يُعاد العرض");
    expect(screen.getByRole("link", { name: /قيد الإعداد/ }).getAttribute("href")).toBe(
      "/committee?tab=preparation"
    );
    fireEvent.click(screen.getByRole("button", { name: "إعادة للدراسة" }));
    const confirm = (await screen.findByRole("button", {
      name: "تأكيد الإعادة للدراسة",
    })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب الإعادة للدراسة *"), {
      target: { value: "تحتاج الدراسة تحققًا ميدانيًا إضافيًا" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(s.calls.returnToResearch).toHaveLength(1));
    expect(s.calls.returnToResearch[0]).toMatchObject({
      applicationId: 31,
      reason: "تحتاج الدراسة تحققًا ميدانيًا إضافيًا",
    });
  });

  it("رفض الخادم لغير عضو اللقطة يظهر رسالة عربية بلا محتوى الحزمة", () => {
    s.pkg = null;
    s.pkgError = {
      message: "لست ضمن أعضاء هذه الجولة عند فتحها، فلا تشارك فيها.",
      data: { code: "FORBIDDEN" },
    };
    renderRound();
    expect(screen.getByRole("alert").textContent).toContain("لست ضمن أعضاء هذه الجولة");
    expect(screen.queryByTestId("package-header")).toBeNull();
  });

  it("يمنع الباحث ومدير النظام دون قراءة الحزمة", () => {
    for (const roles of [["researcher"], ["system_admin"]]) {
      auth.user = { id: 2, name: "موظف", roles };
      renderRound();
      expect(screen.getByRole("heading", { name: "هذه الصفحة لأعضاء اللجنة" })).toBeTruthy();
      cleanup();
    }
    expect(s.pkgCalls).toHaveLength(0);
  });

  it("معرّف الطلب لإعادة الدراسة ورابط القرار من مخرج الجولة وحده لا من رابط الصفحة (?app=)", async () => {
    auth.user = CHAIR;
    s.pkg = pkgOf({
      round: {
        status: "closed",
        closedAt: "2026-10-04T12:00:00Z",
        resultCategory: "majority",
        outcome: "decision_ready",
      },
      me: { memberRole: "chair" },
      participants,
    });
    renderRound("/committee/round/40?app=99");
    expect(screen.getByRole("link", { name: /صفحة الطلب/ }).getAttribute("href")).toBe(
      "/application/31"
    );
    expect(document.querySelector("a[href='/application/99']")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "إعادة للدراسة" }));
    fireEvent.change(await screen.findByLabelText("سبب الإعادة للدراسة *"), {
      target: { value: "تحتاج الدراسة تحققًا ميدانيًا إضافيًا" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الإعادة للدراسة" }));
    await waitFor(() => expect(s.calls.returnToResearch).toHaveLength(1));
    expect(s.calls.returnToResearch[0]).toMatchObject({ applicationId: 31 });
  });

  it("صفحة الجولة لا تطلب myRounds لمعرّف الطلب أبدًا (يعيده مخرج الحزمة)، والعضو الذي لا يدير ولا يقرر لا يرى رابط القرار، ولا الرئيس في جولة مفتوحة", () => {
    s.rounds = [{ roundId: 40, applicationId: 77 }];
    s.pkg = pkgOf({
      round: { status: "closed", resultCategory: "majority", outcome: "decision_ready" },
    });
    renderRound();
    expect(s.roundsCalls).toEqual([]);
    expect(screen.queryByRole("link", { name: /صفحة الطلب/ })).toBeNull();
    cleanup();
    auth.user = CHAIR;
    s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
    renderRound();
    expect(s.roundsCalls).toEqual([]);
    expect(screen.queryByRole("link", { name: /صفحة الطلب/ })).toBeNull();
  });
});

/**
 * قسم «البنود» في الجولة: البنود وأعداد الأسرة والمبلغ الجدولي أو التصنيف
 * من committee.package (الحزمة المجمّدة)، والأعضاء يرونه للقراءة، ورئيس جولة القرار الساري يقرر لكل بند بعد الإغلاق (committee.decideItems).
 * الخادم هو السلطة في الفحوص كلها؛ الواجهة تعرض وتُرسل.
 */
describe("قسم البنود في الجولة", () => {
  const ITEMS = [
    {
      id: 101,
      itemType: "renovation",
      description: "ترميم سقف المنزل",
      quantity: null,
      estimatedAmount: "16400.00",
      quotedAmount: "11900.00",
      provenAmount: null,
      insuranceCompensation: null,
      debtBalance: null,
      debtSettlementAmount: null,
      counterpartyName: "مؤسسة البناء",
    },
    {
      id: 102,
      itemType: "appliance",
      description: "مكيفان",
      quantity: 2,
      estimatedAmount: null,
      quotedAmount: "3900.00",
      provenAmount: null,
      insuranceCompensation: null,
      debtBalance: null,
      debtSettlementAmount: null,
      counterpartyName: null,
    },
  ];
  const HOUSEHOLD = { membersCount: 6, dependentsCount: 5, childrenCount: 4 };
  const CLOSED = {
    status: "closed",
    closedAt: "2026-10-04T12:00:00Z",
    resultCategory: "majority",
    outcome: "decision_ready",
  };
  const decision = (o: Record<string, unknown> = {}) => ({
    allowed: true,
    reasonAr: null,
    capAmount: "15000.00",
    decisions: [],
    ...o,
  });
  const chairView = (itemDecision: unknown = decision(), pkg: Record<string, unknown> = {}) =>
    pkgOf({
      round: CLOSED,
      me: { memberRole: "chair" },
      participants,
      package: {
        items: ITEMS,
        household: HOUSEHOLD,
        amount: null,
        classification: null,
        recommendedAmount: "15000.00",
        ...pkg,
      },
      extra: itemDecision ? { itemDecision } : {},
    });
  const cardOf = (id: number) =>
    screen.getByTestId("items-section").querySelector(`[data-item-card="${id}"]`) as HTMLElement;
  const card = (description: string) =>
    cardOf(ITEMS.find(item => item.description === description)!.id);

  beforeEach(() => {
    s.pkg = pkgOf();
    s.pkgError = null;
    s.pkgCalls = [];
    s.calls = {};
    s.impl = {};
    s.refetch.mockClear();
    s.catalog = [];
    auth.user = { id: 5, name: "عضو", roles: ["committee_member"] };
    window.innerWidth = 360;
  });
  afterEach(() => cleanup());

  it("العضو يرى بطاقة لكل بند بنوعه ووصفه داخل bdi ومبالغه LTR ومزود الخدمة، وأعداد الأسرة الثلاثة، للقراءة بلا أدوات قرار", () => {
    s.pkg = pkgOf({
      round: CLOSED,
      package: { items: ITEMS, household: HOUSEHOLD, amount: null, classification: null },
    });
    renderRound();
    const section = screen.getByTestId("items-section");
    expect(section.querySelector("table")).toBeNull();
    const renovation = card("ترميم سقف المنزل");
    expect(renovation.textContent).toContain("ترميم");
    expect(renovation.querySelector("bdi")?.textContent).toBe("ترميم سقف المنزل");
    expect(within(renovation).getByText("11,900.00").getAttribute("dir")).toBe("ltr");
    expect(within(renovation).getByText("16,400.00").getAttribute("dir")).toBe("ltr");
    expect(renovation.textContent).toContain("مزود الخدمة");
    expect(Array.from(renovation.querySelectorAll("bdi")).map(node => node.textContent)).toContain(
      "مؤسسة البناء"
    );
    expect(card("مكيفان").textContent).toContain("جهاز منزلي");
    expect(within(card("مكيفان")).getByText("2").getAttribute("dir")).toBe("ltr");
    const household = screen.getByTestId("household-counts");
    expect(household.textContent).toMatch(/الأفراد\s*6/);
    expect(household.textContent).toMatch(/المعالون\s*5/);
    expect(household.textContent).toMatch(/الأولاد\s*4/);
    expect(section.querySelector("[role='radiogroup']")).toBeNull();
    expect(within(section).queryByLabelText(/المبلغ المعتمد/)).toBeNull();
    expect(screen.queryByRole("button", { name: "سجّل قرار البنود" })).toBeNull();
  });

  it("بند الدين (tpl.debts.delib): يعرض الرصيد والتسوية الموثقة والدائن، والحد الأعلى للمبلغ المعتمد التسوية لا التقدير", () => {
    auth.user = CHAIR;
    s.pkg = chairView(decision({ capAmount: "35000.00" }), {
      items: [
        {
          ...ITEMS[0],
          id: 103,
          itemType: "debt",
          description: "دين متعثر",
          estimatedAmount: "33600.00",
          quotedAmount: null,
          debtBalance: "33600.00",
          debtSettlementAmount: "24300.00",
          counterpartyName: "مؤسسة التمويل",
        },
      ],
      recommendedAmount: null,
    });
    renderRound();
    const debt = cardOf(103);
    expect(debt.textContent).toContain("الدائن");
    expect(debt.textContent).toContain("24,300.00");
    fireEvent.click(within(debt).getByRole("radio", { name: "معتمد" }));
    expect(within(debt).getByTestId("item-ceiling").textContent).toContain("24,300.00");
  });

  it("ملاحظة nafaqa-minimum-amount في قسم الجولة بنص AMOUNT_NOTE_LABELS_AR، والعنوان العربي لا الرمز، والمبلغ الجدولي بمستواه", () => {
    s.pkg = pkgOf({
      package: {
        items: [],
        household: null,
        classification: null,
        amount: {
          tableAmount: "1320.00",
          approvalTier: "standard",
          outOfDomain: null,
          decisionCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
          notes: [
            { code: "nafaqa-minimum-amount", blocking: false },
            { code: "income-government-support", blocking: false },
          ],
        },
      },
    });
    renderRound();
    const amount = screen.getByTestId("package-amount");
    expect(amount.textContent).toContain("لا تحدد هذه النسخة من المعيار أقل مبلغ للنفقة");
    expect(amount.textContent).toContain("يُحسب الدعم الحكومي المنتظم ضمن الدخل وفق القرار المعتمد");
    expect(amount.textContent).toContain("اعتماد عادي");
    expect(within(amount).getByText("1,320.00").getAttribute("dir")).toBe("ltr");
    const titles = Array.from(amount.querySelectorAll("[data-testid='decision-title'] bdi")).map(
      node => node.textContent
    );
    expect(titles).toEqual(
      expect.arrayContaining([
        DECISION_TITLES_AR["nafaqa-minimum-amount"],
        DECISION_TITLES_AR["nafaqa-multiplier"],
      ])
    );
    expect(amount.textContent).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(screen.queryByTestId("items-section")).toBeNull();
  });

  it("تصنيف الإيجار بالاحتياج والوفر، والمبلغ خارج مجال الجدول بتسميته العربية لا برمزه", () => {
    s.pkg = pkgOf({
      package: {
        items: [],
        household: null,
        classification: {
          value: "half",
          needAmount: "6600.00",
          savingAmount: "3000.00",
          outOfDomain: null,
        },
        amount: {
          tableAmount: null,
          approvalTier: null,
          outOfDomain: "committee_determined",
          decisionCodes: [],
          notes: [],
        },
      },
    });
    renderRound();
    const amount = screen.getByTestId("package-amount");
    expect(amount.textContent).toContain("نصف الإيجار");
    expect(within(amount).getByText("6,600.00").getAttribute("dir")).toBe("ltr");
    expect(within(amount).getByText("3,000.00").getAttribute("dir")).toBe("ltr");
    expect(amount.textContent).toContain("تقرره اللجنة بمبرر");
    expect(amount.textContent).not.toMatch(/committee_determined|half/);
  });

  it("تصنيف الإيجار بعنوانه «احتياج الأسرة ووفر الإيجار» لا تحت «المبلغ من جداول النسخة»، وصف الوفر بنصه الثابت، وخارج المجال بعبارة النظام", () => {
    s.pkg = pkgOf({
      package: {
        items: [],
        household: null,
        classification: {
          value: null,
          needAmount: null,
          savingAmount: null,
          outOfDomain: "undefined_in_version",
        },
        amount: null,
      },
    });
    renderRound();
    const rent = screen.getByTestId("package-classification");
    expect(within(rent).getByRole("heading").textContent).toBe("احتياج الأسرة ووفر الإيجار");
    expect(screen.queryByText("المبلغ من جداول النسخة")).toBeNull();
    expect(rent.textContent).toContain("الوفر الشهري، وليس مبلغ إعانة");
    expect(rent.textContent).toContain("قاعدة مالية غير محددة ضمن هذا الإصدار");
    cleanup();
    s.pkg = pkgOf({
      package: {
        items: [],
        household: null,
        classification: null,
        amount: {
          tableAmount: null,
          approvalTier: null,
          outOfDomain: "undefined_in_version",
          decisionCodes: [],
          notes: [],
        },
      },
    });
    renderRound();
    const amount = screen.getByTestId("package-table-amount");
    expect(within(amount).getByRole("heading").textContent).toBe("المبلغ من جداول النسخة");
    expect(amount.textContent).toContain("قاعدة مالية غير محددة ضمن هذا الإصدار");
    expect(screen.queryByTestId("package-classification")).toBeNull();
  });

  it("الرئيس بعد الإغلاق يقرر لكل بند باختيار ثلاثي بأهداف 44px وحقل مبلغ decimal LTR وسبب، وشريط المجموع مقابل السقف، ثم درج تأكيد يرسل decideItems", async () => {
    auth.user = CHAIR;
    s.pkg = chairView();
    renderRound();
    const renovation = card("ترميم سقف المنزل");
    const group = within(renovation).getByRole("radiogroup", {
      name: "قرار البند: ترميم سقف المنزل",
    });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(radio => radio.closest("label")?.textContent?.trim())).toEqual([
      "معتمد",
      "مرفوض",
      "مؤجل",
    ]);
    for (const radio of radios) expect(radio.closest("label")?.className).toContain("min-h-11");
    fireEvent.click(within(group).getByRole("radio", { name: "مؤجل" }));
    expect(within(renovation).queryByLabelText("المبلغ المعتمد (ريال)")).toBeNull();
    fireEvent.change(within(renovation).getByLabelText("سبب القرار *"), {
      target: { value: "شرط ملكية المنزل غير متحقق بعد." },
    });
    const ac = card("مكيفان");
    fireEvent.click(within(ac).getByRole("radio", { name: "معتمد" }));
    const amount = within(ac).getByLabelText("المبلغ المعتمد (ريال)") as HTMLInputElement;
    expect(amount.getAttribute("inputmode")).toBe("decimal");
    expect(amount.getAttribute("dir")).toBe("ltr");
    fireEvent.change(amount, { target: { value: "3900" } });
    fireEvent.change(within(ac).getByLabelText("الكمية المعتمدة"), { target: { value: "2" } });
    fireEvent.change(within(ac).getByLabelText("سبب القرار *"), {
      target: { value: "المكيفان ضروريان وعرض السعر موثق." },
    });
    const total = screen.getByTestId("items-total");
    expect(within(total).getByText("3,900.00").getAttribute("dir")).toBe("ltr");
    expect(total.textContent).toContain("15,000.00");
    const bar = within(screen.getByTestId("action-bar")).getByRole("button", {
      name: "سجّل قرار البنود",
    }) as HTMLButtonElement;
    expect(bar.disabled).toBe(false);
    fireEvent.click(bar);
    const confirm = await screen.findByRole("button", { name: "تأكيد قرار البنود" });
    expect(screen.getByTestId("items-confirm-summary").textContent).toContain("مؤجل");
    s.impl.decideItems = async () => {
      throw Object.assign(new Error("مجموع البنود المعتمدة أكبر من سقف المنتج."), {
        data: { workflow: { stops: ["cap_exceeded"] } },
      });
    };
    fireEvent.click(confirm);
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    s.impl.decideItems = async () => ({ roundId: 40, decided: [], approvedTotal: "3900.00" });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد قرار البنود" }));
    await waitFor(() => expect(s.calls.decideItems).toHaveLength(2));
    const [first, second] = s.calls.decideItems as Array<{ idempotencyKey: string }>;
    expect(first).toEqual({
      roundId: 40,
      items: [
        { itemId: 101, decision: "deferred", reasonAr: "شرط ملكية المنزل غير متحقق بعد." },
        {
          itemId: 102,
          decision: "approved",
          approvedAmount: 3900,
          approvedQuantity: 2,
          reasonAr: "المكيفان ضروريان وعرض السعر موثق.",
        },
      ],
      idempotencyKey: first.idempotencyKey,
    });
    expect(first.idempotencyKey).toMatch(UUID);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(s.refetch).toHaveBeenCalled();
  });

  it("أخطاء قرار البند لا تظهر قبل محاولة التسجيل؛ وبعد الضغط على الشريط تظهر مربوطة بالحقل بـ aria-describedby ولا يُفتح الدرج، وتتحدث حتى يصح القرار (ومعه: 11,900 بفاصل الآلاف)", async () => {
    auth.user = CHAIR;
    s.pkg = chairView();
    renderRound();
    const bar = within(screen.getByTestId("action-bar")).getByRole("button", {
      name: "سجّل قرار البنود",
    }) as HTMLButtonElement;
    expect(bar.disabled).toBe(true);
    const renovation = card("ترميم سقف المنزل");
    fireEvent.click(within(renovation).getByRole("radio", { name: "معتمد" }));
    const amount = within(renovation).getByLabelText("المبلغ المعتمد (ريال)") as HTMLInputElement;
    const reason = within(renovation).getByLabelText("سبب القرار *");
    expect(within(renovation).getByTestId("item-ceiling").textContent).toContain("11,900.00");
    fireEvent.change(amount, { target: { value: "15000" } });
    // قبل المحاولة: لا خطأ ولا aria-invalid، والوصف هو الحد الموثق.
    expect(amount.getAttribute("aria-invalid")).toBeNull();
    expect(reason.getAttribute("aria-invalid")).toBeNull();
    expect(within(renovation).queryAllByRole("alert")).toHaveLength(0);
    expect(amount.getAttribute("aria-describedby")).toBe(
      within(renovation).getByTestId("item-ceiling").id
    );
    expect(bar.disabled).toBe(false);
    fireEvent.click(bar);
    expect(screen.queryByRole("button", { name: "تأكيد قرار البنود" })).toBeNull();
    const errorId = amount.getAttribute("aria-describedby")!;
    expect(document.getElementById(errorId)?.textContent).toContain("أكبر من مبلغه الموثق");
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(reason.getAttribute("aria-describedby")!)?.textContent
    ).toContain("عشرة أحرف");
    expect(screen.getByTestId("action-bar-status").textContent).toContain("ينقص");
    await waitFor(() => expect(document.activeElement).toBe(amount));
    fireEvent.change(amount, { target: { value: "" } });
    expect(
      document.getElementById(amount.getAttribute("aria-describedby")!)?.textContent
    ).toContain("اكتب المبلغ المعتمد");
    fireEvent.change(amount, { target: { value: "19,80" } });
    expect(
      document.getElementById(amount.getAttribute("aria-describedby")!)?.textContent
    ).toContain("صيغة المبلغ ملتبسة");
    fireEvent.change(amount, { target: { value: "11,900" } });
    fireEvent.change(reason, { target: { value: "قصير" } });
    expect(
      document.getElementById(reason.getAttribute("aria-describedby")!)?.textContent
    ).toContain("عشرة أحرف");
    fireEvent.change(reason, { target: { value: "عرض السعر موثق ومناسب." } });
    expect(amount.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByTestId("action-bar-status").textContent).toBe("");
    fireEvent.click(bar);
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد قرار البنود" }));
    await waitFor(() => expect(s.calls.decideItems).toHaveLength(1));
    expect((s.calls.decideItems as Array<{ items: unknown[] }>)[0].items).toEqual([
      {
        itemId: 101,
        decision: "approved",
        approvedAmount: 11900,
        reasonAr: "عرض السعر موثق ومناسب.",
      },
    ]);
  });

  it("القرار القائم لكل بند ظاهر بشارته ومبلغه ومعبأ للتصحيح قبل T23، وبعد T23 يظهر سبب المنع من الخادم بلا أدوات قرار", () => {
    auth.user = CHAIR;
    s.pkg = chairView(
      decision({
        decisions: [
          {
            itemId: 102,
            decision: "approved",
            approvedQuantity: 2,
            approvedAmount: "3900.00",
            decisionReason: "المكيفان ضروريان وعرض السعر موثق.",
          },
        ],
      })
    );
    renderRound();
    const ac = card("مكيفان");
    expect(within(ac).getByTestId("item-decision-badge").textContent).toBe("معتمد");
    expect((within(ac).getByRole("radio", { name: "معتمد" }) as HTMLInputElement).checked).toBe(
      true
    );
    expect((within(ac).getByLabelText("المبلغ المعتمد (ريال)") as HTMLInputElement).value).toBe(
      "3900.00"
    );
    expect(within(card("ترميم سقف المنزل")).getByTestId("item-decision-badge").textContent).toBe(
      "بانتظار القرار"
    );
    cleanup();
    s.pkg = chairView(
      decision({
        allowed: false,
        reasonAr: "قرار البنود قبل اقتراح المنفعة؛ يُعاد الاقتراح أولًا.",
        decisions: [
          {
            itemId: 102,
            decision: "approved",
            approvedQuantity: 2,
            approvedAmount: "3900.00",
            decisionReason: "المكيفان ضروريان وعرض السعر موثق.",
          },
        ],
      })
    );
    renderRound();
    expect(screen.getByTestId("items-decision-closed").textContent).toContain(
      "قرار البنود قبل اقتراح المنفعة"
    );
    expect(screen.getByTestId("items-section").querySelector("[role='radiogroup']")).toBeNull();
    expect(screen.queryByRole("button", { name: "سجّل قرار البنود" })).toBeNull();
    expect(within(card("مكيفان")).getByTestId("item-decided-amount").textContent).toBe("3,900.00");
  });

  it("جوال 360: البنود بطاقات عمودية لا جدول، وكل حقل في القسم له label، ولا عرض أدنى ثابت يسبب تمريرًا أفقيًا", () => {
    auth.user = CHAIR;
    s.pkg = chairView();
    renderRound();
    const section = screen.getByTestId("items-section");
    expect(section.querySelector("table")).toBeNull();
    for (const group of within(section).getAllByRole("radiogroup"))
      fireEvent.click(within(group).getByRole("radio", { name: "معتمد" }));
    const fields = Array.from(section.querySelectorAll("input, textarea")).filter(
      field => (field as HTMLInputElement).type !== "radio"
    );
    expect(fields.length).toBeGreaterThanOrEqual(6);
    for (const field of fields) {
      expect(field.id, field.outerHTML).toBeTruthy();
      expect(section.querySelector(`label[for='${field.id}']`), field.outerHTML).toBeTruthy();
    }
    expect(section.innerHTML).not.toMatch(/min-w-\[\d+px\]|w-\[\d{3,}px\]/);
  });
  describe("ترتيب الجوال", () => {
    const order = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    it("خطوات العضو (الصوت) قبل ملخص الحزمة، وملخص الحزمة مطوي في disclosure بسطر ملخص", () => {
      renderRound();
      // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
      const vote = screen.getByRole("radiogroup", { name: "صوتك على الطلب" });
      const summary = screen.getByTestId("package-summary");
      expect(order(vote, summary)).toBe(true);
      expect(summary.tagName).toBe("DETAILS");
      expect((summary as HTMLDetailsElement).open).toBe(false);
      // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
      expect(summary.querySelector("summary")?.textContent).toContain("ملخص ملف العرض");
    });
    it("الرئيس غير المصوّت: لوحة الرئيس بعد خطوة الصوت، وشريط الإجراء للصوت", () => {
      auth.user = CHAIR;
      s.pkg = pkgOf({ me: { memberRole: "chair" }, participants });
      renderRound();
      // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
      expect(
        order(
          screen.getByRole("radiogroup", { name: "صوتك على الطلب" }),
          screen.getByTestId("chair-panel")
        )
      ).toBe(true);
      expect(
        within(screen.getByTestId("action-bar")).getByRole("button", { name: "سجّل صوتي" })
      ).toBeTruthy();
    });
    it("الرئيس بعد أن صوّت: «إغلاق الجولة» في ActionBar لا في اللوحة، ويفتح درج الإغلاق", async () => {
      auth.user = CHAIR;
      s.pkg = pkgOf({
        me: { memberRole: "chair", myVote: { value: "approve", castAt: "2026-10-04T09:00:00Z" } },
        participants,
      });
      s.impl.tallyPreview = async () => ({
        councilSize: 5,
        presentCount: 4,
        recusedCount: 2,
        eligibleVoterCount: 3,
        approveCount: 2,
        rejectCount: 1,
        abstainCount: 0,
        quorumMet: true,
        category: "majority",
        castingVoteAvailable: false,
        castingVoteUsed: false,
        votedCount: 3,
        votesHidden: false,
        closeWithoutResultAllowed: false,
      });
      renderRound();
      expect(
        within(screen.getByTestId("chair-panel")).queryByRole("button", { name: "إغلاق الجولة" })
      ).toBeNull();
      expect(screen.getAllByTestId("action-bar")).toHaveLength(1);
      fireEvent.click(
        within(screen.getByTestId("action-bar")).getByRole("button", { name: "إغلاق الجولة" })
      );
      expect(await screen.findByTestId("tally-preview")).toBeTruthy();
    });
    it("الإشعار الناجح يظهر فوق خطوات العضو (قرب التحكم) لا فوق الترويسة", async () => {
      s.pkg = pkgOf({ me: { attendance: null } });
      renderRound();
      fireEvent.click(screen.getByRole("button", { name: "سجّل حضوري" }));
      const notice = await screen.findByText("سُجّل حضورك.");
      expect(order(screen.getByTestId("package-header"), notice)).toBe(true);
      // النص الظاهر «ملف العرض» بدل «الحزمة»، و«ثُبّت» بدل «جُمّدت»، و«صوتك على الطلب».
      expect(order(notice, screen.getByRole("radiogroup", { name: "صوتك على الطلب" }))).toBe(true);
    });
    it("مساحة الشريط السفلي مخصصة بـ ActionBarSpacer لا pb-32", () => {
      renderRound();
      expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
    });
  });
});
