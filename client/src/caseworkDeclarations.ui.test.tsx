/**
 * بطاقة «إقرارات المتقدم المقترحة» في مساحة الباحث، ونموذج «حقيقة جديدة» بمصدره وفترته ومفتاح منع تكراره، وترقية إقرار بمستند.
 * الخادم هو الحكم (server/routers/casework.declarations.integration.test.ts)؛ هنا ما تعرضه الواجهة وما ترسله.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  proposals: undefined as undefined | Array<Record<string, unknown>>,
  loading: false,
  error: null as null | { message: string },
  overview: null as Record<string, unknown> | null,
  adopt: null as unknown as ReturnType<typeof vi.fn>,
  recordFact: null as unknown as ReturnType<typeof vi.fn>,
  proposalsRefetch: null as unknown as ReturnType<typeof vi.fn>,
}));
const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: auth.user, logout: vi.fn() }) }));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/HouseholdTab", () => ({ HouseholdTab: () => null }));
vi.mock("@/components/ItemsTab", () => ({ ItemsTab: () => null }));
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", () => {
  const idle = () => ({ useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) });
  return {
    trpc: {
      applications: {
        reviewQueue: {
          useQuery: () => ({ data: undefined, isLoading: false, error: null, refetch: vi.fn() }),
        },
        requestCompletion: idle(),
        resumeClosed: idle(),
      },
      supportTypes: { list: { useQuery: () => ({ data: [] }) } },
      workflow: {
        queue: {
          useInfiniteQuery: () => ({
            data: { pages: [{ items: [], nextCursor: null }] },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
            hasNextPage: false,
            fetchNextPage: vi.fn(),
            isFetchingNextPage: false,
          }),
        },
        deadlines: { useQuery: () => ({ data: undefined }) },
      },
      criteria: {
        getVersion: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      },
      policyCatalog: {
        listFields: {
          useQuery: () => ({
            data: [
              { id: 1, key: "monthlyIncome", name: "إجمالي الدخل الشهري", unitLabel: "ريال" },
              { id: 2, key: "rentAmount", name: "قيمة الإيجار", unitLabel: null },
            ],
          }),
        },
      },
      casework: {
        overview: {
          useQuery: (_input: unknown, options: { enabled: boolean }) => ({
            data: options.enabled ? state.overview : undefined,
            error: null,
            refetch: vi.fn(),
          }),
        },
        declarationProposals: {
          useQuery: () => ({
            data: state.proposals ? { applicationId: 44, proposals: state.proposals } : undefined,
            isLoading: state.loading,
            error: state.error,
            refetch: state.proposalsRefetch,
          }),
        },
        adoptDeclarations: { useMutation: () => ({ mutateAsync: state.adopt, isPending: false }) },
        recordFact: { useMutation: () => ({ mutateAsync: state.recordFact, isPending: false }) },
        createEvidence: idle(),
        reviewEvidence: idle(),
        reviewDocument: idle(),
        createTask: idle(),
        updateTask: idle(),
        applyPolicyFacts: idle(),
        recordVerificationAttempt: idle(),
        referToCommittee: idle(),
      },
    },
  };
});

import CaseworkWorkspace, {
  EMPTY_FACT_FORM,
  factFormIssue,
  recordFactInput,
} from "@/pages/CaseworkWorkspace";
import {
  CHANGE_RATIONALE_MIN_CLIENT,
  DeclarationProposals,
  MASKED_VALUE_TEXT,
  sourceAuthority,
  sourceDowngrades,
  upgradableDeclarations,
  type FactLike,
} from "@/components/casework/DeclarationProposals";
import { CHANGE_RATIONALE_MIN } from "../../server/domain/caseworkValidation";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const researcher = { id: 7, name: "باحث", role: "staff", roles: ["researcher"] };
const proposal = (fieldKey: string, fieldLabel: string, extra: Record<string, unknown> = {}) => ({
  fieldKey,
  fieldLabel,
  sectionAr: "بيانات الدخل",
  answerType: "money",
  value: 3000,
  valueAr: "3000",
  masked: false,
  ...extra,
});
const PROPOSALS = [
  proposal("monthlyIncome", "إجمالي الدخل الشهري"),
  proposal("healthStatus", "الحالة الصحية", {
    value: null,
    valueAr: null,
    masked: true,
    sectionAr: "الحالة الصحية",
  }),
  proposal("rentAmount", "قيمة الإيجار", { valueAr: "1200" }),
];

beforeEach(() => {
  state.proposals = PROPOSALS;
  state.loading = false;
  state.error = null;
  state.overview = null;
  state.adopt = vi.fn().mockResolvedValue({ adopted: 1, factIds: [9], success: true });
  state.recordFact = vi.fn().mockResolvedValue({ id: 12, success: true });
  state.proposalsRefetch = vi.fn().mockResolvedValue(undefined);
  auth.user = researcher;
  window.history.replaceState(null, "", "/casework?applicationId=44");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const declared = (
  id: number,
  extra: Record<string, unknown> = {}
): FactLike & Record<string, unknown> => ({
  id,
  fieldKey: "monthlyIncome",
  fieldLabel: "إجمالي الدخل الشهري",
  valueKind: "declared",
  sourceKind: "declaration",
  supersedesFactId: null,
  evidenceState: "declared",
  value: { value: 2500 },
  isPolicyValue: 0,
  policyRationale: null,
  ...extra,
});

describe("الدوال النقية", () => {
  it("رتبة المصدر: رسمي ثم مستند ثم إقرار ثم بلا مصدر، والهبوط يلزمه مبرر", () => {
    expect([
      sourceAuthority("official_source"),
      sourceAuthority("document"),
      sourceAuthority("declaration"),
      sourceAuthority(null),
    ]).toEqual([3, 2, 1, 0]);
    expect(sourceDowngrades("declaration", "document")).toBe(false);
    expect(sourceDowngrades("document", "document")).toBe(false);
    expect(sourceDowngrades("official_source", "declaration")).toBe(true);
    expect(CHANGE_RATIONALE_MIN_CLIENT).toBe(CHANGE_RATIONALE_MIN);
  });

  it("الإقرار القابل للترقية: مصدره إقرار وقيمته مصرح بها ولم تحلّ محله حقيقة", () => {
    const facts = [
      declared(1),
      declared(2, { fieldKey: "rentAmount", fieldLabel: "قيمة الإيجار" }),
      declared(3, { sourceKind: "document", valueKind: "verified", supersedesFactId: 1 }),
      declared(4, { sourceKind: "official_source", valueKind: "verified" }),
    ];
    expect(upgradableDeclarations(facts).map(fact => fact.id)).toEqual([2]);
  });

  it("نموذج الحقيقة: الفترة بطرفيها معًا، والهبوط يطلب السبب ومبررًا كافيًا", () => {
    const base = {
      ...EMPTY_FACT_FORM,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
    };
    expect(factFormIssue(base)).toBeNull();
    expect(factFormIssue({ ...base, periodStart: "2026-01-01" })).toContain("ببدايتها ونهايتها");
    expect(
      factFormIssue({ ...base, periodStart: "2026-05-01", periodEnd: "2026-01-01" })
    ).toContain("بعد نهايتها");
    const down = {
      ...base,
      supersedesFactId: 5,
      supersededSource: "official_source",
      sourceKind: "declaration" as const,
    };
    expect(factFormIssue(down)).toContain("اختر سبب التغيير");
    expect(factFormIssue({ ...down, changeKind: "correction" })).toContain("10");
    expect(
      factFormIssue({ ...down, changeKind: "correction", changeRationale: "تصحيح خطأ إدخال سابق" })
    ).toBeNull();
    expect(
      factFormIssue({
        ...base,
        supersedesFactId: 5,
        supersededSource: "declaration",
        sourceKind: "document",
      })
    ).toBeNull();
  });

  it("حمولة recordFact: المصدر ومفتاح المنع دائمًا، والإحلال ومبرره عند الهبوط وحده", () => {
    const base = {
      ...EMPTY_FACT_FORM,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      value: "3000",
    };
    expect(recordFactInput(44, base, "k1")).toMatchObject({
      applicationId: 44,
      idempotencyKey: "k1",
      value: { value: "3000" },
    });
    // الحقيقة الجديدة العادية بلا مصدر محدد: لا تُرسل sourceKind إلا إن اختاره الباحث (لا وسم «مستند» صامت).
    expect(EMPTY_FACT_FORM.sourceKind).toBe("");
    expect(recordFactInput(44, base, "k1")).not.toHaveProperty("sourceKind");
    expect(recordFactInput(44, { ...base, sourceKind: "official_source" }, "k1")).toMatchObject({
      sourceKind: "official_source",
    });
    expect(recordFactInput(44, base, "k1")).not.toHaveProperty("supersedesFactId");
    expect(recordFactInput(44, base, "k1")).not.toHaveProperty("periodStart");
    const up = recordFactInput(
      44,
      {
        ...base,
        supersedesFactId: 5,
        supersededSource: "declaration",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
      },
      "k2"
    );
    expect(up).toMatchObject({
      supersedesFactId: 5,
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
    });
    expect(up).not.toHaveProperty("changeKind");
    expect(
      recordFactInput(
        44,
        {
          ...base,
          supersedesFactId: 5,
          supersededSource: "official_source",
          sourceKind: "declaration",
          changeKind: "changed_fact",
          changeRationale: " تغيّر الدخل بعد ترك العمل ",
        },
        "k3"
      )
    ).toMatchObject({ changeKind: "changed_fact", changeRationale: "تغيّر الدخل بعد ترك العمل" });
  });
});

describe("بطاقة الإقرارات المقترحة", () => {
  const renderCard = (props: Partial<React.ComponentProps<typeof DeclarationProposals>> = {}) =>
    render(
      <DeclarationProposals
        applicationId={44}
        facts={[]}
        canAdopt
        onAdopted={vi.fn()}
        onUpgrade={vi.fn()}
        {...props}
      />
    );

  it("تعرض المقترحات، والحساس مقنَّع بلا قيمته", () => {
    renderCard();
    const rows = screen.getAllByTestId("declaration-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByTestId("declaration-value").textContent).toBe("3000");
    expect(within(rows[1]).getByTestId("declaration-masked").textContent).toBe(MASKED_VALUE_TEXT);
    expect(within(rows[1]).queryByTestId("declaration-value")).toBeNull();
    // لا رمز داخلي (مفتاح القاموس) على الشاشة.
    expect(screen.getByTestId("declaration-proposals").textContent).not.toContain("monthlyIncome");
  });

  it("حقيقة جديدة بعد التحميل تعيد جلب المقترحات، والعرض الأول وإعادة الرسم بالحقائق نفسها لا يعيدانه", () => {
    const { rerender } = renderCard({ facts: [declared(1)] });
    const card = (facts: FactLike[]) => (
      <DeclarationProposals
        applicationId={44}
        facts={facts}
        canAdopt
        onAdopted={vi.fn()}
        onUpgrade={vi.fn()}
      />
    );
    rerender(card([declared(1)]));
    expect(state.proposalsRefetch).not.toHaveBeenCalled();
    rerender(
      card([
        declared(1),
        declared(2, {
          fieldKey: "rentAmount",
          fieldLabel: "قيمة الإيجار",
          sourceKind: "document",
          valueKind: "verified",
        }),
      ])
    );
    expect(state.proposalsRefetch).toHaveBeenCalledTimes(1);
  });

  it("الاختيار المتعدد ثم «اعتمد كإقرار» يرسل المفاتيح المختارة ومفتاح منع تكرار، ثم يمسح الاختيار ويعيد التحميل", async () => {
    const onAdopted = vi.fn();
    renderCard({ onAdopted });
    expect(screen.queryByTestId("action-bar")).toBeNull();
    fireEvent.click(screen.getByLabelText("اختر إقرار إجمالي الدخل الشهري"));
    fireEvent.click(screen.getByLabelText("اختر إقرار قيمة الإيجار"));
    const bar = screen.getByTestId("action-bar");
    fireEvent.click(within(bar).getByRole("button", { name: "اعتمد كإقرار (2)" }));
    await waitFor(() => expect(state.adopt).toHaveBeenCalledTimes(1));
    expect(state.adopt.mock.calls[0][0]).toEqual({
      applicationId: 44,
      fieldKeys: ["monthlyIncome", "rentAmount"],
      idempotencyKey: expect.stringMatching(UUID),
    });
    await waitFor(() => expect(onAdopted).toHaveBeenCalledTimes(1));
    expect(onAdopted.mock.calls[0][0]).toContain("إقرارات");
    expect(state.proposalsRefetch).toHaveBeenCalled();
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("«اختر الكل» يحدد كل المقترحات، وفشل الاعتماد يُظهر الرسالة ويعيد المحاولة بالمفتاح نفسه، ونجاحها بمفتاح جديد", async () => {
    state.adopt = vi
      .fn()
      .mockRejectedValueOnce(new Error("انقطع الاتصال بالخادم."))
      .mockResolvedValue({ adopted: 3, factIds: [1, 2, 3], success: true });
    renderCard();
    fireEvent.click(screen.getByLabelText(/اختر كل الإقرارات/));
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "اعتمد كإقرار (3)" })
    );
    await screen.findByText("انقطع الاتصال بالخادم.");
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "اعتمد كإقرار (3)" })
    );
    await waitFor(() => expect(state.adopt).toHaveBeenCalledTimes(2));
    expect(state.adopt.mock.calls[1][0].idempotencyKey).toBe(
      state.adopt.mock.calls[0][0].idempotencyKey
    );
    expect(state.adopt.mock.calls[1][0].fieldKeys).toEqual([
      "monthlyIncome",
      "healthStatus",
      "rentAmount",
    ]);
    // بعد النجاح: اختيار جديد يرسل مفتاحًا مختلفًا.
    await waitFor(() => expect(screen.queryByTestId("action-bar")).toBeNull());
    fireEvent.click(screen.getByLabelText("اختر إقرار قيمة الإيجار"));
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "اعتمد كإقرار (1)" })
    );
    await waitFor(() => expect(state.adopt).toHaveBeenCalledTimes(3));
    expect(state.adopt.mock.calls[2][0].idempotencyKey).not.toBe(
      state.adopt.mock.calls[0][0].idempotencyKey
    );
  });

  it("بعد فشل الاعتماد: تغيّر الاختيار يجدد المفتاح، وإعادة المحاولة بالاختيار نفسه تبقيه", async () => {
    state.adopt = vi
      .fn()
      .mockRejectedValueOnce(new Error("انقطع الاتصال بالخادم."))
      .mockResolvedValue({ adopted: 1, factIds: [1], success: true });
    renderCard();
    fireEvent.click(screen.getByLabelText("اختر إقرار إجمالي الدخل الشهري"));
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "اعتمد كإقرار (1)" })
    );
    await screen.findByText("انقطع الاتصال بالخادم.");
    fireEvent.click(screen.getByLabelText("اختر إقرار قيمة الإيجار"));
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "اعتمد كإقرار (2)" })
    );
    await waitFor(() => expect(state.adopt).toHaveBeenCalledTimes(2));
    expect(state.adopt.mock.calls[1][0].idempotencyKey).not.toBe(
      state.adopt.mock.calls[0][0].idempotencyKey
    );
  });

  it("بلا صلاحية الاعتماد: عرض فقط بلا مربعات اختيار ولا شريط، ويُشرح السبب", () => {
    renderCard({ canAdopt: false, lockedReason: "الطلب في حالة نهائية: لا تُسجَّل فيه حقائق." });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.getByTestId("declarations-locked").textContent).toContain("حالة نهائية");
    expect(screen.getAllByTestId("declaration-row")).toHaveLength(3);
  });

  it("حالات التحميل والخطأ (بإعادة المحاولة) والفراغ", () => {
    state.loading = true;
    state.proposals = undefined;
    const { unmount } = renderCard();
    expect(screen.getByRole("status").textContent).toContain("يجري تحميل");
    unmount();
    state.loading = false;
    state.error = { message: "تعذر الوصول إلى الخادم" };
    const second = renderCard();
    expect(screen.getByRole("alert").textContent).toContain("تعذر الوصول إلى الخادم");
    fireEvent.click(screen.getByRole("button", { name: "أعد المحاولة" }));
    expect(state.proposalsRefetch).toHaveBeenCalledTimes(1);
    second.unmount();
    state.error = null;
    state.proposals = [];
    renderCard();
    expect(screen.getByTestId("declarations-empty")).toBeTruthy();
  });

  it("«رقِّ بمستند» لكل إقرار متبنٍّ لم يُستبدل، ويمرر الحقيقة بمعرّفها", () => {
    const onUpgrade = vi.fn();
    const facts = [
      declared(1),
      declared(2, { fieldKey: "rentAmount", fieldLabel: "قيمة الإيجار" }),
      declared(3, { sourceKind: "document", valueKind: "verified", supersedesFactId: 1 }),
    ];
    renderCard({ facts, onUpgrade });
    const rows = screen.getAllByTestId("adopted-declaration-row");
    expect(rows).toHaveLength(1);
    fireEvent.click(within(rows[0]).getByRole("button", { name: "رقِّ بمستند" }));
    expect(onUpgrade).toHaveBeenCalledWith(
      expect.objectContaining({ id: 2, fieldKey: "rentAmount" })
    );
  });

  it("بلا صلاحية: لا زر ترقية", () => {
    renderCard({ facts: [declared(1)], canAdopt: false });
    expect(screen.queryByRole("button", { name: "رقِّ بمستند" })).toBeNull();
  });

  it("أهداف اللمس 44px وبلا nowrap ولا أعمدة كثيرة", () => {
    const { container } = renderCard({ facts: [declared(1)] });
    fireEvent.click(screen.getByLabelText("اختر إقرار قيمة الإيجار"));
    for (const label of Array.from(container.querySelectorAll("li label")))
      expect(label.className).toContain("min-h-11");
    for (const button of screen.getAllByRole("button"))
      expect(button.className).toMatch(/min-h-11/);
    expect(container.innerHTML).not.toMatch(/whitespace-nowrap|grid-cols-[3-9]/);
  });
});

describe("مساحة الباحث: الإقرارات ونموذج الحقيقة", () => {
  const app = {
    id: 44,
    referenceCode: "مرجع طلب مسجل",
    applicantUserId: 100,
    submittedByUserId: null,
    selectedPolicyVersionId: 9,
    state: "under_review",
    requestStatus: "submitted",
    verificationStatus: "in_progress",
    eligibilityStatus: "undetermined",
    deliberationStatus: "not_required",
    grantStatus: "undetermined",
    fundingStatus: "unallocated",
    paymentStatus: "not_created",
    appealStatus: "none",
  };
  const overviewWith = (facts: unknown[], extra: Record<string, unknown> = {}) => ({
    scope: "casework",
    application: app,
    facts,
    evidence: [],
    tasks: [],
    documents: [],
    verificationAttempts: [],
    ...extra,
  });
  const factForm = () => screen.getByTestId("fact-form");
  const conceptSelect = () =>
    within(factForm()).getByLabelText("مفهوم من القاموس") as HTMLSelectElement;
  const sourceSelect = () => within(factForm()).getByLabelText("مصدر القيمة") as HTMLSelectElement;
  const valueBox = () => within(factForm()).getByLabelText("القيمة") as HTMLTextAreaElement;
  const saveButton = () =>
    within(factForm()).getByRole("button", { name: /حفظ الحقيقة/ }) as HTMLButtonElement;

  it("البطاقة تظهر لنطاق الباحث وحده، لا لنطاق اللجنة", () => {
    state.overview = overviewWith([], { scope: "committee" });
    const { unmount } = render(<CaseworkWorkspace />);
    expect(screen.queryByTestId("declaration-proposals")).toBeNull();
    unmount();
    state.overview = overviewWith([]);
    render(<CaseworkWorkspace />);
    expect(screen.getByTestId("declaration-proposals")).toBeTruthy();
  });

  it("تسجيل حقيقة عادية يرسل المصدر والفترة ومفتاح منع التكرار، ويبقى المفتاح عند الفشل ويتجدد عند النجاح", async () => {
    state.overview = overviewWith([]);
    state.recordFact = vi
      .fn()
      .mockRejectedValueOnce(new Error("انقطع الاتصال"))
      .mockResolvedValue({ id: 12, success: true });
    render(<CaseworkWorkspace />);
    expect(sourceSelect().value).toBe("");
    expect(Array.from(sourceSelect().options).map(option => option.textContent)).toEqual([
      "بلا مصدر محدد",
      "مصدر رسمي",
      "مستند",
      "إقرار",
    ]);
    fireEvent.change(conceptSelect(), { target: { value: "monthlyIncome" } });
    fireEvent.change(valueBox(), { target: { value: "3200" } });
    fireEvent.change(within(factForm()).getByLabelText("من"), { target: { value: "2026-07-01" } });
    expect(screen.getByTestId("fact-form-issue").textContent).toContain("ببدايتها ونهايتها");
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(within(factForm()).getByLabelText("إلى"), { target: { value: "2026-09-30" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(state.recordFact).toHaveBeenCalledTimes(1));
    const first = state.recordFact.mock.calls[0][0];
    expect(first).not.toHaveProperty("sourceKind");
    expect(first).toMatchObject({
      applicationId: 44,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      periodStart: "2026-07-01",
      periodEnd: "2026-09-30",
      value: { value: "3200" },
    });
    expect(first.idempotencyKey).toMatch(UUID);
    expect(first).not.toHaveProperty("supersedesFactId");
    // الفشل لم يمسح النموذج: إعادة المحاولة بالمفتاح نفسه.
    await screen.findByText("انقطع الاتصال");
    expect(valueBox().value).toBe("3200");
    fireEvent.click(saveButton());
    await waitFor(() => expect(state.recordFact).toHaveBeenCalledTimes(2));
    expect(state.recordFact.mock.calls[1][0].idempotencyKey).toBe(first.idempotencyKey);
    await waitFor(() => expect(valueBox().value).toBe(""));
    // حقيقة تالية بمفتاح جديد.
    fireEvent.change(conceptSelect(), { target: { value: "rentAmount" } });
    fireEvent.change(valueBox(), { target: { value: "1200" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(state.recordFact).toHaveBeenCalledTimes(3));
    expect(state.recordFact.mock.calls[2][0].idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("«رقِّ بمستند» يهيّئ النموذج بالمفهوم ومصدر «مستند» وإحلال الإقرار، ويحفظ بـ supersedesFactId", async () => {
    state.overview = overviewWith([declared(5)]);
    const scroll = vi.fn();
    (window.HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView =
      scroll;
    render(<CaseworkWorkspace />);
    fireEvent.click(
      within(screen.getByTestId("adopted-declarations")).getByRole("button", { name: "رقِّ بمستند" })
    );
    expect(scroll).toHaveBeenCalled();
    expect(screen.getByTestId("fact-supersedes-banner").textContent).toContain(
      "إجمالي الدخل الشهري"
    );
    expect(conceptSelect().value).toBe("monthlyIncome");
    expect(conceptSelect().disabled).toBe(true);
    expect(sourceSelect().value).toBe("document");
    expect(screen.queryByTestId("fact-change-reason")).toBeNull();
    fireEvent.change(valueBox(), { target: { value: "2800" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(state.recordFact).toHaveBeenCalledTimes(1));
    expect(state.recordFact.mock.calls[0][0]).toMatchObject({
      supersedesFactId: 5,
      sourceKind: "document",
      fieldKey: "monthlyIncome",
      valueKind: "verified",
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(state.recordFact.mock.calls[0][0]).not.toHaveProperty("changeKind");
    // بعد الحفظ يعود النموذج إلى حالته الفارغة بلا إحلال.
    await waitFor(() => expect(screen.queryByTestId("fact-supersedes-banner")).toBeNull());
    expect(conceptSelect().disabled).toBe(false);
  });

  it("هبوط المصدر عند الترقية (بلا مصدر محدد): تظهر أدوات سبب التغيير ومبرره، ويرسلهما recordFact مقصوصًا", async () => {
    state.overview = overviewWith([declared(5)]);
    (window.HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView =
      vi.fn();
    render(<CaseworkWorkspace />);
    fireEvent.click(screen.getByRole("button", { name: "رقِّ بمستند" }));
    expect(screen.queryByTestId("fact-change-reason")).toBeNull();
    fireEvent.change(sourceSelect(), { target: { value: "" } });
    const reason = screen.getByTestId("fact-change-reason");
    const kind = within(reason).getByLabelText("سبب التغيير") as HTMLSelectElement;
    const rationale = within(reason).getByLabelText("مبرر التغيير") as HTMLTextAreaElement;
    expect(kind.className).toContain("min-h-11");
    expect(rationale.className).toContain("min-h-11");
    expect(Array.from(kind.options).map(option => option.textContent)).toEqual([
      "",
      "تغيّرت الحقيقة",
      "تصحيح",
    ]);
    fireEvent.change(valueBox(), { target: { value: "2800" } });
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(kind, { target: { value: "correction" } });
    fireEvent.change(rationale, { target: { value: "  خطأ في إدخال الإقرار السابق  " } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(state.recordFact).toHaveBeenCalledTimes(1));
    expect(state.recordFact.mock.calls[0][0]).toMatchObject({
      supersedesFactId: 5,
      changeKind: "correction",
      changeRationale: "خطأ في إدخال الإقرار السابق",
    });
  });

  it("«إلغاء الترقية» يعيد النموذج فارغًا", () => {
    state.overview = overviewWith([declared(5)]);
    (window.HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView =
      vi.fn();
    render(<CaseworkWorkspace />);
    fireEvent.click(screen.getByRole("button", { name: "رقِّ بمستند" }));
    fireEvent.click(screen.getByRole("button", { name: "إلغاء الترقية" }));
    expect(screen.queryByTestId("fact-supersedes-banner")).toBeNull();
    expect(conceptSelect().value).toBe("");
  });

  it("ترقية الإقرار لا تنزل مصدرًا أبدًا، فلا يُطلب سبب تغيير مهما اختير المصدر؛ والموثق بمصدر أعلى لا يُعرض له زر ترقية", () => {
    state.overview = overviewWith([
      declared(5, {
        sourceKind: "official_source",
        valueKind: "verified",
        evidenceState: "verified",
      }),
      declared(6, { fieldKey: "rentAmount", fieldLabel: "قيمة الإيجار" }),
    ]);
    (window.HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView =
      vi.fn();
    render(<CaseworkWorkspace />);
    expect(screen.getAllByTestId("adopted-declaration-row")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "رقِّ بمستند" }));
    for (const kind of ["official_source", "document", "declaration"]) {
      fireEvent.change(sourceSelect(), { target: { value: kind } });
      expect(screen.queryByTestId("fact-form-issue")).toBeNull();
      expect(saveButton().disabled).toBe(false);
    }
  });

  it("سجل الحقائق يعرض المصدر، ويعلّم المستبدَلة والحالّة محل غيرها", () => {
    state.overview = overviewWith([
      declared(5),
      declared(6, {
        sourceKind: "document",
        valueKind: "verified",
        evidenceState: "verified",
        supersedesFactId: 5,
      }),
    ]);
    render(<CaseworkWorkspace />);
    const log = screen.getByText("سجل الحقائق والأدلة والمهام").closest("details")!;
    expect(log.textContent).toContain("المصدر: إقرار");
    expect(log.textContent).toContain("المصدر: مستند");
    expect(within(log).getAllByTestId("fact-superseded")).toHaveLength(1);
    expect(log.textContent).toContain("حلّت محل حقيقة سابقة");
  });
  it("سجل الحقائق يعرض القيمة المنطقية بالعربية («نعم»/«لا») والقائمة بفاصلة عربية، لا true/false", () => {
    state.overview = overviewWith([
      declared(7, { fieldKey: "hasDisability", fieldLabel: "إعاقة", value: { value: true } }),
      declared(8, { fieldKey: "ownsHome", fieldLabel: "تملك سكن", value: { value: false } }),
      declared(9, {
        fieldKey: "needs",
        fieldLabel: "احتياجات",
        value: { value: ["غذاء", "دواء"] },
      }),
    ]);
    render(<CaseworkWorkspace />);
    const log = screen.getByText("سجل الحقائق والأدلة والمهام").closest("details")!;
    const valueOf = (label: string) =>
      within(within(log).getByText(label).closest("article")!).getByTestId("fact-value")
        .textContent;
    expect(valueOf("إعاقة")).toBe("نعم");
    expect(valueOf("تملك سكن")).toBe("لا");
    expect(valueOf("احتياجات")).toBe("غذاء، دواء");
    expect(log.textContent).not.toContain("true");
    expect(log.textContent).not.toContain("false");
  });
});
