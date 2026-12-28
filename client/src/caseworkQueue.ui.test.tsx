/**
 * طابور الباحث وإجراءات مرحلة الدراسة في مساحة دراسة الحالة: التبويبات من QUEUE_TABS بالمحاور وawaitingRole/awaitingUserId
 * و«طلب استكمال» ببنود ومعاينة ومفتاح منع تكرار، و«تسجيل محاولة تحقق»، و«استئناف الطلب» للمغلق إداريًا.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Viewer = { id: number; name: string; role: "staff"; roles: string[] };
const researcher: Viewer = { id: 7, name: "باحث", role: "staff", roles: ["researcher"] };
const auth = vi.hoisted(() => ({ user: null as unknown }));
const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  nextCursor: null as string | null,
  queueCalls: [] as Array<{ input: { tab: string }; options: { enabled?: boolean } }>,
  reviewQueueCalls: [] as Array<{ enabled?: boolean }>,
  fetchNextPage: null as unknown as ReturnType<typeof vi.fn>,
  overview: null as Record<string, unknown> | null,
  deadlines: undefined as unknown,
  deadlineCalls: [] as Array<{ input: unknown; options: { enabled?: boolean } }>,
  versionCalls: [] as Array<{ input: unknown; options: { enabled: boolean } }>,
  // نتيجة criteria.getVersion حين يتحكم بها الاختبار (تحميل بطيء ثم نسخة بأسماء مختلفة)؛ undefined = المخطط الافتراضي محمَّلًا.
  version: undefined as
    undefined | { isLoading: boolean; fieldSchema?: unknown; workflowSchema?: unknown },
  requestCompletion: null as unknown as ReturnType<typeof vi.fn>,
  resumeClosed: null as unknown as ReturnType<typeof vi.fn>,
  recordAttempt: null as unknown as ReturnType<typeof vi.fn>,
  // applications.extendCompletion من درج «تمديد المهلة».
  extendCompletion: null as unknown as ReturnType<typeof vi.fn>,
  // إعادة قراءة workflow.deadlines بعد التمديد.
  refetchDeadlines: null as unknown as ReturnType<typeof vi.fn>,
}));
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
// درج vaul يحتاج متصفحًا كاملًا؛ يُستبدل بحاوية تعرض المحتوى حين يكون مفتوحًا، فيُختبر منطق الصفحة لا مكتبة الدرج.
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", async () => {
  const { matchesQueueTab } = await import("@shared/workflow/queues");
  const { axesFromRow } = await import("@shared/workflow/axes");
  const VERSION_FIELD_SCHEMA_MOCK = {
    fields: [{ id: "monthlyIncome", label: "إجمالي الدخل الشهري", stage: "applicant" }],
    requiredDocuments: [],
  };
  const mutation = (fn: () => unknown) => ({
    useMutation: () => ({ mutateAsync: fn, isPending: false }),
  });
  return {
    trpc: {
      applications: {
        // الحل المؤقت وحده يقرأ reviewQueue، ولا يُطلب إلا بزر صريح.
        reviewQueue: {
          useQuery: (_input: unknown, options: { enabled?: boolean }) => {
            state.reviewQueueCalls.push(options);
            return {
              data: options.enabled ? { items: state.rows, nextCursor: null } : undefined,
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            };
          },
        },
        requestCompletion: {
          useMutation: () => ({ mutateAsync: state.requestCompletion, isPending: false }),
        },
        resumeClosed: {
          useMutation: () => ({ mutateAsync: state.resumeClosed, isPending: false }),
        },
        extendCompletion: {
          useMutation: () => ({ mutateAsync: state.extendCompletion, isPending: false }),
        },
      },
      supportTypes: { list: { useQuery: () => ({ data: [{ id: 1, name: "نفقة شهرية" }] }) } },
      workflow: {
        // workflow.queue كما ينفذه الخادم: صفوف التبويب وحده بشروط QUEUE_TABS، ومؤشر للصفحة التالية.
        queue: {
          useInfiniteQuery: (input: { tab: string }, options: { enabled?: boolean }) => {
            state.queueCalls.push({ input, options });
            if (options.enabled === false)
              return {
                data: undefined,
                isLoading: false,
                error: null,
                refetch: vi.fn(),
                hasNextPage: false,
                fetchNextPage: state.fetchNextPage,
                isFetchingNextPage: false,
              };
            const viewer = (auth.user as { id: number }).id;
            const items = (state.rows as Array<{ application: Record<string, unknown> }>)
              .map(item => item.application)
              .filter(application =>
                matchesQueueTab(
                  input.tab as never,
                  {
                    axes: axesFromRow(application as never),
                    awaitingRole: (application.awaitingRole as string | null) ?? null,
                    awaitingUserId: (application.awaitingUserId as number | null) ?? null,
                  },
                  viewer
                )
              );
            return {
              data: {
                pages: [{ tab: input.tab, scope: "casework", items, nextCursor: state.nextCursor }],
              },
              isLoading: false,
              error: null,
              refetch: vi.fn(),
              hasNextPage: Boolean(state.nextCursor),
              fetchNextPage: state.fetchNextPage,
              isFetchingNextPage: false,
            };
          },
        },
        deadlines: {
          useQuery: (input: unknown, options: { enabled?: boolean }) => {
            state.deadlineCalls.push({ input, options });
            return {
              data: options.enabled === false ? undefined : state.deadlines,
              refetch: state.refetchDeadlines,
            };
          },
        },
      },
      criteria: {
        getVersion: {
          useQuery: (input: { versionId: number }, options: { enabled: boolean }) => {
            state.versionCalls.push({ input, options });
            if (!options.enabled) return { data: undefined, isLoading: false, error: null };
            const controlled = state.version;
            if (controlled?.isLoading) return { data: undefined, isLoading: true, error: null };
            return {
              data: {
                version: {
                  id: input.versionId,
                  fieldSchema: controlled ? controlled.fieldSchema : VERSION_FIELD_SCHEMA_MOCK,
                  workflowSchema: controlled?.workflowSchema ?? null,
                },
              },
              isLoading: false,
              error: null,
            };
          },
        },
      },
      policyCatalog: {
        listFields: {
          useQuery: () => ({
            data: [
              { id: 1, key: "monthlyIncome", name: "إجمالي الدخل الشهري", unitLabel: "ريال" },
              { id: 2, key: "rentAmount", name: "قيمة الإيجار", unitLabel: "ريال" },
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
        recordFact: mutation(vi.fn()),
        referToCommittee: mutation(vi.fn()),
        createEvidence: mutation(vi.fn()),
        reviewEvidence: mutation(vi.fn()),
        reviewDocument: mutation(vi.fn()),
        createTask: mutation(vi.fn()),
        updateTask: mutation(vi.fn()),
        applyPolicyFacts: mutation(vi.fn()),
        recordVerificationAttempt: {
          useMutation: () => ({ mutateAsync: state.recordAttempt, isPending: false }),
        },
      },
    },
  };
});

import CaseworkWorkspace, {
  CASEWORK_TABS,
  HOW_TO_SUBMIT,
  attemptFactChoices,
  axesOfRow,
  completionFormIssue,
  completionItemOptions,
  extensionDueAt,
  extensionFormIssue,
  openCompletionDeadline,
  openCompletionDueAt,
  researcherMayExtendFrom,
  rowsOutsideQueueTabs,
  viewerQueueScope,
} from "@/pages/CaseworkWorkspace";
import { normalizeCompletionItems } from "../../server/domain/applicationValidation";

const VERSION_FIELD_SCHEMA = {
  fields: [
    { id: "monthlyIncome", label: "إجمالي الدخل الشهري", stage: "applicant" },
    { id: "healthStatus", label: "الحالة الصحية", stage: "review" },
    { id: "rawKey", label: "raw_label", stage: "applicant" },
  ],
  requiredDocuments: [
    { id: "rent_contract", label: "عقد الإيجار موثقًا" },
    { id: "identity", label: "National ID" },
    "unknown_type",
  ],
};

type AxisColumns = Partial<
  Record<
    | "requestStatus"
    | "verificationStatus"
    | "eligibilityStatus"
    | "deliberationStatus"
    | "grantStatus"
    | "fundingStatus"
    | "paymentStatus"
    | "appealStatus",
    string
  >
>;
const axisColumns = (columns: AxisColumns = {}) => ({
  requestStatus: "submitted",
  verificationStatus: "in_progress",
  eligibilityStatus: "undetermined",
  deliberationStatus: "not_required",
  grantStatus: "undetermined",
  fundingStatus: "unallocated",
  paymentStatus: "not_created",
  appealStatus: "none",
  ...columns,
});
const row = (id: number, columns: AxisColumns, extra: Record<string, unknown> = {}) => ({
  application: {
    id,
    referenceCode: `SUP-${id}`,
    supportTypeId: 1,
    state: "under_review",
    selectedPolicyVersionId: 11,
    awaitingRole: "researcher",
    awaitingUserId: null,
    applicantUserId: 100,
    submittedByUserId: null,
    ...axisColumns(columns),
    ...extra,
  },
  supportTypeName: "نفقة شهرية",
});
const sample = [
  row(1, {}, { awaitingUserId: 7 }), // بانتظاري (مسند إلي)
  row(2, { verificationStatus: "not_started" }, { state: "submitted" }), // جديدة
  row(
    3,
    { verificationStatus: "incomplete" },
    { state: "awaiting_documents", awaitingRole: "applicant" }
  ), // بانتظار المتقدم
  row(
    4,
    { verificationStatus: "complete", eligibilityStatus: "meets" },
    { state: "ready_for_committee" }
  ), // جاهزة للإحالة
  row(
    5,
    {
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "in_preparation",
    },
    { state: "ready_for_committee", awaitingRole: "committee_chair" }
  ), // خارج كل التبويبات بعد حذف تبويب الترحيل (قيد الإعداد ليست «جاهزة للإحالة»)
  row(
    6,
    { requestStatus: "administratively_closed", verificationStatus: "incomplete" },
    { state: "closed", awaitingRole: null }
  ), // مغلقة إداريًا
  row(
    8,
    { verificationStatus: "complete", eligibilityStatus: "does_not_meet" },
    { state: "under_review", awaitingRole: "committee_chair" }
  ), // مكتمل التحقق ولا يستوفي، بانتظار قرار الرئيس: خارج تبويبات الباحث (الحل المؤقت)
];
const overviewFor = (applicationRow: ReturnType<typeof row>) => ({
  application: applicationRow.application,
  facts: [
    {
      id: 1,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "declared",
      evidenceState: "pending_verification",
      value: { value: 2500 },
      isPolicyValue: 0,
      policyRationale: null,
    },
  ],
  evidence: [],
  tasks: [],
  documents: [],
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tab = (name: RegExp) => screen.getByRole("tab", { name });
const selectRow = (id: number) => {
  state.overview = overviewFor(sample.find(item => item.application.id === id) ?? row(id, {}));
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`SUP-${id}\\b`) }));
};

beforeEach(() => {
  state.rows = sample;
  state.nextCursor = null;
  state.queueCalls = [];
  state.reviewQueueCalls = [];
  state.fetchNextPage = vi.fn();
  state.overview = null;
  state.deadlines = undefined;
  state.deadlineCalls = [];
  state.versionCalls = [];
  state.version = undefined;
  state.requestCompletion = vi.fn().mockResolvedValue({ ok: true });
  state.resumeClosed = vi.fn().mockResolvedValue({ ok: true });
  state.recordAttempt = vi.fn().mockResolvedValue({ ok: true });
  state.extendCompletion = vi.fn().mockResolvedValue({ success: true });
  state.refetchDeadlines = vi.fn().mockResolvedValue({});
  auth.user = researcher;
  window.localStorage.clear();
  window.history.replaceState(null, "", "/casework");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("تبويبات الطابور ونطاق المشاهد (دوال نقية)", () => {
  it("تبويبات الباحث من queueTabsForScope('casework') بترتيبها، والنطاق يُحسب كما يحسبه الخادم (الأوسع أولًا)", () => {
    expect(CASEWORK_TABS).toEqual([
      "awaiting_me",
      "new",
      "awaiting_applicant",
      "in_study",
      "ready_for_referral",
      "administratively_closed",
    ]);
    expect(viewerQueueScope(researcher)).toBe("casework");
    expect(viewerQueueScope({ id: 3, role: "staff", roles: ["auditor"] } as never)).toBe("all");
    expect(viewerQueueScope({ id: 3, role: "staff", roles: ["committee_member"] } as never)).toBe(
      "committee"
    );
    expect(viewerQueueScope({ id: 3, role: "staff", roles: ["finance"] } as never)).toBeNull();
  });

  it("الحل المؤقت: المقدَّم الذي لا يقع في أي تبويب للمشاهد وحده، ولا يُعاد ما في التبويبات ولا غير المقدَّم", () => {
    const ids = (list: Array<{ application: { id: number } }>) =>
      list.map(item => item.application.id);
    expect(ids(rowsOutsideQueueTabs(sample, CASEWORK_TABS, 7).unmatched)).toEqual([5, 8]);
    // لباحث آخر: الطلب الجاري المسند إلى 7 في «قيد الدراسة» (لا يختفي عن غير باحثه المسند)، فيبقى خارجها 5 و8.
    expect(ids(rowsOutsideQueueTabs(sample, CASEWORK_TABS, 99).unmatched)).toEqual([5, 8]);
    expect(rowsOutsideQueueTabs(sample, CASEWORK_TABS, 7).withoutAxes).toEqual([]);
  });

  it("الصف بلا محاور لا يُخمَّن له تبويب، ويُعرض منفصلًا فقط إن كانت حالته القديمة قابلة للدراسة", () => {
    const legacy = [
      { application: { id: 30, state: "under_review" }, supportTypeName: "قديم" },
      { application: { id: 31, state: "approved" }, supportTypeName: "قديم" },
    ];
    const { unmatched, withoutAxes } = rowsOutsideQueueTabs(legacy, CASEWORK_TABS, 7);
    expect(withoutAxes.map(item => item.application.id)).toEqual([30]);
    expect(unmatched).toEqual([]);
  });

  it("محاور إسقاط اللجنة بلا التمويل والدفع تُقرأ بقيمتهما الأولية، والقيمة غير المعروفة ترفض", () => {
    const { fundingStatus: _f, paymentStatus: _p, ...committeeRow } = axisColumns();
    expect(axesOfRow(committeeRow)).toMatchObject({
      request: "submitted",
      funding: "unallocated",
      payment: "not_created",
    });
    expect(axesOfRow({ ...axisColumns(), verificationStatus: "exception_review" })).toBeNull();
    expect(axesOfRow({ id: 1 })).toBeNull();
  });

  it("موعد المهلة المفتوحة من workflow.deadlines بصيغتي المصفوفة و{deadlines}، ويتجاهل المغلقة وغير الاستكمال", () => {
    expect(
      openCompletionDueAt([
        { kind: "appeal_window", dueAt: "2026-11-01T00:00:00Z" },
        { kind: "completion", status: "superseded", dueAt: "2026-10-10T20:59:59Z" },
        { kind: "completion", status: "open", dueAt: "2026-10-20T20:59:59Z" },
      ])?.toISOString()
    ).toBe("2026-10-20T20:59:59.000Z");
    expect(
      openCompletionDueAt({
        deadlines: [{ kind: "completion", dueAt: new Date("2026-10-21T20:59:59Z") }],
      })?.toISOString()
    ).toBe("2026-10-21T20:59:59.000Z");
    expect(openCompletionDueAt(undefined)).toBeNull();
    expect(
      openCompletionDueAt([{ kind: "completion", status: "open", dueAt: "ليس تاريخًا" }])
    ).toBeNull();
  });

  it("بنود الاستكمال: المستندات ثم الحقائق الأحوج للإثبات ثم القاموس بلا تكرار، والنموذج يرفض الفارغ وما فوق 20 بندًا", () => {
    const options = completionItemOptions(VERSION_FIELD_SCHEMA);
    // مستندات النسخة أولًا بأسمائها، ثم العامة غير المكررة. والمستند الذي تسميه النسخة باسم لا يصلح للمتقدم ("National ID") لا يُعرض
    // أصلًا، لا من النسخة ولا من القائمة العامة: الخادم يأخذ اسم النسخة أولًا ويرفضه، فيفشل الطلب كله (لا بديل عام يُخفي الخلل).
    expect(options.documents[0]).toEqual({
      code: "doc_rent_contract",
      labelAr: "عقد الإيجار موثقًا",
      howToSubmitAr: HOW_TO_SUBMIT.document,
      documentType: "rent_contract",
    });
    expect(options.documents.filter(item => item.documentType === "identity")).toEqual([]);
    expect(options.blockedDocuments).toEqual([{ documentType: "identity", label: "National ID" }]);
    // المستند الذي تذكره النسخة بلا اسم يأخذ الاسم العام، كما يفعل الخادم حين لا تعرّف النسخة اسمًا.
    expect(
      completionItemOptions({
        requiredDocuments: [{ id: "identity", label: "  " }, "bank_statement"],
      })
        .documents.slice(0, 2)
        .map(item => item.labelAr)
    ).toEqual(["صورة الهوية الوطنية", "كشف حساب بنكي لآخر ثلاثة أشهر"]);
    // حقول مرحلة المتقدم وحدها، والرمز بالصيغة التي يقبلها الخادم.
    expect(options.facts).toEqual([
      {
        code: "fact_monthlyincome",
        labelAr: "إجمالي الدخل الشهري",
        howToSubmitAr: HOW_TO_SUBMIT.fact,
        factKey: "monthlyIncome",
      },
    ]);
    for (const item of [...options.documents, ...options.facts])
      expect(item.code).toMatch(/^[a-z0-9_-]{1,64}$/);
    expect(completionItemOptions(undefined).facts).toEqual([]);
    expect(completionItemOptions(undefined).documents.length).toBeGreaterThan(0);
    expect(
      attemptFactChoices(
        [{ fieldKey: "rentAmount", fieldLabel: "قيمة الإيجار" }],
        [
          { key: "rentAmount", name: "الإيجار" },
          { key: "dependents", name: "عدد المعالين" },
        ]
      )
    ).toEqual([
      { key: "rentAmount", label: "قيمة الإيجار" },
      { key: "dependents", label: "عدد المعالين" },
    ]);
    for (const item of [...options.documents, ...options.facts])
      expect(item.howToSubmitAr).toMatch(/أرسل المطلوب/);
    expect(
      completionFormIssue({ items: [], applicantInstructions: "نص كافٍ للمتقدم" }, "request")
    ).toMatch(/بندًا واحدًا/);
    expect(
      completionFormIssue(
        {
          items: Array.from({ length: 21 }, (_, index) => ({
            ...options.documents[0],
            code: `c${index}`,
          })),
          applicantInstructions: "نص كافٍ للمتقدم",
        },
        "request"
      )
    ).toMatch(/20/);
    expect(
      completionFormIssue(
        { items: [options.documents[0]], applicantInstructions: "قصير" },
        "request"
      )
    ).toMatch(/10 أحرف/);
    expect(
      completionFormIssue(
        { items: [options.documents[0]], applicantInstructions: "نص كافٍ للمتقدم" },
        "resume"
      )
    ).toMatch(/سبب الاستئناف/);
    expect(
      completionFormIssue(
        {
          items: [options.documents[0]],
          applicantInstructions: "نص كافٍ للمتقدم",
          reason: "طلب المتقدم",
        },
        "resume"
      )
    ).toBeNull();
  });
});

describe("بنود الاستكمال تطابق قاعدة الخادم (normalizeCompletionItems)", () => {
  const schemas = [
    VERSION_FIELD_SCHEMA,
    {
      fields: [
        { id: "rentAmount", label: "قيمة الإيجار الشهري", stage: "applicant" },
        { id: "income", label: "", stage: "applicant" },
      ],
      requiredDocuments: [
        { id: "identity", label: "" },
        { id: "rent_contract", label: "Rent contract" },
        "bank_statement",
        { id: "custom_doc", label: "شهادة من جهة العمل" },
        { id: "phone_doc", label: "رقم 0551234567" },
      ],
    },
    { requiredDocuments: [] },
    undefined,
  ];
  it("كل بند تعرضه الواجهة يقبله الخادم منفردًا ومجتمعًا، وبالاسم نفسه الذي يصل المتقدم (المعاينة = الإشعار)", () => {
    for (const schema of schemas) {
      const options = completionItemOptions(schema);
      const offered = [...options.documents, ...options.facts];
      expect(offered.length).toBeGreaterThan(0);
      const serverSchema = (schema ?? {}) as Parameters<typeof normalizeCompletionItems>[0];
      for (const item of offered) {
        const result = normalizeCompletionItems(serverSchema, [item]);
        expect(result, `${item.code}`).toMatchObject({ ok: true });
        if (result.ok)
          expect(result.items[0]).toMatchObject({
            code: item.code,
            labelAr: item.labelAr,
            howToSubmitAr: item.howToSubmitAr,
          });
      }
      expect(normalizeCompletionItems(serverSchema, offered.slice(0, 20))).toMatchObject({
        ok: true,
      });
    }
    // والمحجوب يرفضه الخادم فعلًا (فحجبه في الواجهة ليس تشددًا زائدًا).
    for (const blocked of completionItemOptions(schemas[1]).blockedDocuments)
      expect(
        normalizeCompletionItems(schemas[1] as Parameters<typeof normalizeCompletionItems>[0], [
          {
            code: `doc_${blocked.documentType}`,
            documentType: blocked.documentType,
            labelAr: "اسم عربي بديل",
          },
        ])
      ).toMatchObject({ ok: false });
  });
});

describe("تبويبات طابور الباحث", () => {
  it("يقرأ التبويب المختار وحده من workflow.queue، بعدده وبهدف لمس 44px، ويبدأ بـ«بانتظاري»", () => {
    render(<CaseworkWorkspace />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(item => item.textContent)).toEqual([
      "بانتظاري (1)",
      "جديدة",
      "بانتظار المتقدم",
      "قيد الدراسة",
      "جاهزة للإحالة",
      "مغلقة إداريًا",
    ]);
    for (const item of tabs) expect(item.className).toContain("min-h-11");
    expect(tab(/^بانتظاري/).getAttribute("aria-selected")).toBe("true");
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("button", { name: /SUP-1\b/ }).textContent).toContain(
      "نفقة شهرية"
    );
    expect(within(panel).queryByRole("button", { name: /SUP-2\b/ })).toBeNull();
    expect(within(panel).getByTestId("queue-axis-verification").textContent).toBe("التحقق: جارٍ");
    // لا تحميل للقائمة الكاملة: reviewQueue لا يُطلب، وworkflow.queue يُطلب للتبويب المختار وحده.
    expect(state.reviewQueueCalls.every(call => call.enabled === false)).toBe(true);
    expect(
      new Set(
        state.queueCalls.filter(call => call.options.enabled !== false).map(call => call.input.tab)
      )
    ).toEqual(new Set(["awaiting_me"]));
    fireEvent.click(tab(/^جديدة/));
    expect(tab(/^جديدة/).textContent).toBe("جديدة (1)");
    expect(state.queueCalls.at(-1)?.input).toEqual({ tab: "new" });
  });

  it("الصفحة التالية بالمؤشر: العدد يُعلَّم بـ«+» وزر «عرض المزيد» بهدف 44px يطلب الصفحة التالية", () => {
    state.nextCursor = "1760000000000:1";
    render(<CaseworkWorkspace />);
    expect(tab(/^بانتظاري/).textContent).toBe("بانتظاري (1+)");
    const more = screen.getByRole("button", { name: "عرض المزيد" });
    expect(more.className).toContain("min-h-11");
    fireEvent.click(more);
    expect(state.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("نطاق «كل الطلبات» لا يرى «بانتظاري»، وعضو اللجنة لا تبويبات له في مرحلة الدراسة ولا يُطلب له workflow.queue", () => {
    auth.user = { id: 12, name: "مدقق", role: "staff", roles: ["auditor"] };
    render(<CaseworkWorkspace />);
    expect(
      screen.getAllByRole("tab").map(item => item.textContent?.replace(/ \(\d+\+?\)$/, ""))
    ).toEqual(["جديدة", "بانتظار المتقدم", "قيد الدراسة", "جاهزة للإحالة", "مغلقة إداريًا"]);
    cleanup();
    state.queueCalls = [];
    auth.user = { id: 11, name: "عضو", role: "staff", roles: ["committee_member"] };
    render(<CaseworkWorkspace />);
    expect(screen.queryAllByRole("tab")).toEqual([]);
    // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
    expect(screen.getByTestId("casework-no-tabs").textContent).toContain("«طلبات اللجنة»");
    expect(state.queueCalls.every(call => call.options.enabled === false)).toBe(true);
  });

  it("الطلبات خارج التبويبات (حل مؤقت): لا تُحمَّل إلا بطلب صريح، وتعرض ما لا يقع في تبويب وحده", () => {
    render(<CaseworkWorkspace />);
    expect(screen.queryByTestId("casework-outside")).toBeNull();
    expect(screen.queryByRole("tab", { name: /أخرى مفتوحة/ })).toBeNull();
    const toggle = screen.getByTestId("casework-outside-toggle");
    expect(toggle.className).toContain("min-h-11");
    fireEvent.click(toggle);
    expect(state.reviewQueueCalls.at(-1)?.enabled).toBe(true);
    const outside = screen.getByTestId("casework-outside");
    expect(within(outside).getByRole("button", { name: /SUP-8\b/ })).toBeTruthy();
    expect(within(outside).queryByRole("button", { name: /SUP-1\b/ })).toBeNull();
  });

  it("يحفظ التبويب المختار ويستعيده، ولا تنكسر الصفحة إن منع المتصفح التخزين", () => {
    render(<CaseworkWorkspace />);
    fireEvent.click(tab(/^مغلقة إداريًا/));
    expect(window.localStorage.getItem("istihqaq.casework.queueTab")).toBe(
      "administratively_closed"
    );
    cleanup();
    render(<CaseworkWorkspace />);
    expect(tab(/^مغلقة إداريًا/).getAttribute("aria-selected")).toBe("true");
    cleanup();
    // تبويب محفوظ لم يعد قائمًا (التبويب المحلي القديم «أخرى مفتوحة») يعود إلى الأول.
    window.localStorage.setItem("istihqaq.casework.queueTab", "other_open");
    render(<CaseworkWorkspace />);
    expect(tab(/^بانتظاري/).getAttribute("aria-selected")).toBe("true");
    cleanup();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<CaseworkWorkspace />);
    expect(tab(/^بانتظاري/).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tab(/^جديدة/));
    expect(tab(/^جديدة/).getAttribute("aria-selected")).toBe("true");
  });

  it("تبويب فارغ يشرح سببه، و«بانتظار المتقدم» يطلب المهلة لكل طلب فيه فقط", () => {
    state.rows = [sample[2]];
    state.deadlines = [{ kind: "completion", status: "open", dueAt: "2026-10-20T20:59:59Z" }];
    render(<CaseworkWorkspace />);
    expect(screen.getByRole("tabpanel").textContent).toContain("لا شيء بانتظارك الآن");
    expect(state.deadlineCalls.some(call => call.options.enabled !== false)).toBe(false);
    fireEvent.click(tab(/^بانتظار المتقدم/));
    expect(
      within(screen.getByRole("tabpanel")).getByTestId("deadline-badge").textContent
    ).toContain("2026");
    expect(
      state.deadlineCalls.filter(call => call.options.enabled !== false).map(call => call.input)
    ).toContainEqual({ applicationId: 3 });
  });
});

describe("إجراءات الباحث على الطلب المختار", () => {
  it("«طلب استكمال»: يختار البنود ويعاين ما سيراه المتقدم ثم يرسلها بمفتاح uuid يبقى عند إعادة المحاولة", async () => {
    state.requestCompletion = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("تغيّر الطلب"), {
          data: { workflow: { stops: ["state_conflict"] } },
        })
      )
      .mockResolvedValueOnce({ ok: true });
    render(<CaseworkWorkspace />);
    selectRow(1);
    expect(screen.getByTestId("staff-axes")).toBeTruthy();
    expect(state.versionCalls.some(call => call.options.enabled)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "طلب استكمال" }));
    expect(
      state.versionCalls.filter(call => call.options.enabled).map(call => call.input)
    ).toContainEqual({ versionId: 11 });
    const sheet = screen.getByRole("dialog");
    const send = () =>
      within(sheet).getByRole("button", { name: /إرسال طلب الاستكمال/ }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.click(within(sheet).getByLabelText("صورة الهوية الوطنية"));
    fireEvent.click(within(sheet).getByLabelText("إجمالي الدخل الشهري"));
    const preview = within(sheet).getByTestId("completion-preview");
    expect(preview.textContent).toContain("صورة الهوية الوطنية");
    expect(preview.textContent).toContain("إجمالي الدخل الشهري");
    expect(send().textContent).toContain("(2)");
    expect(send().className).toContain("min-h-11");
    fireEvent.click(send());
    await screen.findByTestId("stop-reasons");
    expect(screen.getByTestId("stop-reasons").textContent).toContain(
      "تغيّر الطلب أثناء تنفيذ الإجراء"
    );
    fireEvent.click(send());
    await vi.waitFor(() => expect(state.requestCompletion).toHaveBeenCalledTimes(2));
    const [first, second] = state.requestCompletion.mock.calls.map(
      call =>
        call[0] as {
          idempotencyKey: string;
          items: Array<{ code: string; documentType?: string; factKey?: string }>;
          applicationId: number;
          applicantInstructions: string;
        }
    );
    expect(first.idempotencyKey).toMatch(UUID);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second).toMatchObject({
      applicationId: 1,
      items: [
        { code: "doc_identity", documentType: "identity" },
        { code: "fact_monthlyincome", factKey: "monthlyIncome" },
      ],
    });
    expect(second.applicantInstructions.length).toBeGreaterThanOrEqual(10);
    await screen.findByText(/أُرسل طلب الاستكمال للمتقدم \(2 بنود\)/);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("المستندات لا تُعرض قبل وصول نسخة السياسة، فلا يُختار بند باسم عام قد تسميه النسخة باسم آخر", () => {
    state.version = { isLoading: true };
    render(<CaseworkWorkspace />);
    selectRow(1);
    fireEvent.click(screen.getByRole("button", { name: "طلب استكمال" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryAllByRole("checkbox")).toEqual([]);
    expect(sheet.textContent).toContain("يجري تحميل بنود نسخة السياسة");
    state.version = {
      isLoading: false,
      fieldSchema: { fields: [], requiredDocuments: [{ id: "identity", label: "National ID" }] },
    };
    fireEvent.change(within(sheet).getByLabelText(/^نص للمتقدم/), {
      target: { value: "نص كافٍ للمتقدم بعد التحميل" },
    });
    expect(within(sheet).queryByLabelText("صورة الهوية الوطنية")).toBeNull();
    expect(within(sheet).getByTestId("completion-blocked-documents").textContent).toContain(
      "National ID"
    );
    expect(within(sheet).getByLabelText("كشف حساب بنكي لآخر ثلاثة أشهر")).toBeTruthy();
  });

  it("البنود المرسلة تُشتق من خيارات النسخة الحالية: الاسم يتبع النسخة، وما حُجب بعد اختياره يخرج من المعاينة ومن الإرسال", async () => {
    state.version = { isLoading: false, fieldSchema: { fields: [], requiredDocuments: [] } };
    render(<CaseworkWorkspace />);
    selectRow(1);
    fireEvent.click(screen.getByRole("button", { name: "طلب استكمال" }));
    const sheet = screen.getByRole("dialog");
    const preview = () => within(sheet).getByTestId("completion-preview").textContent ?? "";
    const send = () =>
      within(sheet).getByRole("button", { name: /إرسال طلب الاستكمال/ }) as HTMLButtonElement;
    const instructions = within(sheet).getByLabelText(/^نص للمتقدم/);
    fireEvent.click(within(sheet).getByLabelText("صورة الهوية الوطنية"));
    expect(preview()).toContain("صورة الهوية الوطنية");
    // أعادت النسخة (بعد إعادة الجلب) تسمية المستند باسم عربي آخر: يتبعه مربع الاختيار والمعاينة والإرسال معًا.
    state.version = {
      isLoading: false,
      fieldSchema: {
        fields: [],
        requiredDocuments: [{ id: "identity", label: "بطاقة الهوية الوطنية سارية" }],
      },
    };
    fireEvent.change(instructions, { target: { value: "أرسل المطلوب خلال المهلة من فضلك" } });
    expect(preview()).toContain("بطاقة الهوية الوطنية سارية");
    expect(preview()).not.toContain("صورة الهوية الوطنية");
    expect(
      (within(sheet).getByLabelText("بطاقة الهوية الوطنية سارية") as HTMLInputElement).checked
    ).toBe(true);
    // ثم صار اسمها لاتينيًا: يخرج البند من المعاينة والعدد، ولا يبقى بند بلا مربع يُلغى به يرفضه الخادم.
    state.version = {
      isLoading: false,
      fieldSchema: { fields: [], requiredDocuments: [{ id: "identity", label: "National ID" }] },
    };
    fireEvent.change(instructions, { target: { value: "أرسل المطلوب خلال المهلة من فضلك." } });
    expect(preview()).toContain("لم يُختر بند بعد");
    expect(send().disabled).toBe(true);
    expect(send().textContent).toContain("(0)");
    // وعادت تسميتها عربية: المختار من قبل يعود بالاسم الجديد، ويُرسل بالاسم الذي يخزنه الخادم.
    state.version = {
      isLoading: false,
      fieldSchema: {
        fields: [],
        requiredDocuments: [{ id: "identity", label: "بطاقة الهوية الوطنية سارية" }],
      },
    };
    fireEvent.change(instructions, { target: { value: "أرسل المطلوب خلال المهلة من فضلك" } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(state.requestCompletion).toHaveBeenCalledTimes(1));
    expect((state.requestCompletion.mock.calls[0][0] as { items: unknown[] }).items).toEqual([
      {
        code: "doc_identity",
        labelAr: "بطاقة الهوية الوطنية سارية",
        howToSubmitAr: HOW_TO_SUBMIT.document,
        documentType: "identity",
      },
    ]);
  });

  it("الطلب بانتظار المتقدم: لا «طلب استكمال» ثانٍ، ويظهر طلب الاستكمال المفتوح بموعد مهلته", () => {
    state.deadlines = [{ kind: "completion", status: "open", dueAt: "2026-10-20T20:59:59Z" }];
    render(<CaseworkWorkspace />);
    fireEvent.click(tab(/^بانتظار المتقدم/));
    selectRow(3);
    expect(screen.queryByRole("button", { name: "طلب استكمال" })).toBeNull();
    expect(screen.getByTestId("casework-awaiting-applicant").textContent).toContain(
      "يوجد طلب استكمال مفتوح"
    );
    expect(
      within(screen.getByTestId("casework-awaiting-applicant")).getByTestId("deadline-badge")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "تسجيل محاولة تحقق" })).toBeTruthy();
  });

  it("أثناء التصويت لا يُعرض «طلب استكمال» (بطاقة T05)", () => {
    state.rows = [
      row(
        9,
        { verificationStatus: "complete", deliberationStatus: "awaiting_vote" },
        { awaitingUserId: 7 }
      ),
    ];
    render(<CaseworkWorkspace />);
    state.overview = overviewFor(state.rows[0] as ReturnType<typeof row>);
    fireEvent.click(screen.getByRole("button", { name: /SUP-9\b/ }));
    expect(screen.queryByRole("button", { name: "طلب استكمال" })).toBeNull();
  });

  it("«تسجيل محاولة تحقق» بنتيجة التعذر يطلب بديلًا ويرسل المحاولة دون أي قيمة صفرية", async () => {
    render(<CaseworkWorkspace />);
    selectRow(1);
    fireEvent.click(screen.getByRole("button", { name: "تسجيل محاولة تحقق" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByLabelText("البديل المطلوب من المتقدم")).toBeNull();
    fireEvent.change(within(sheet).getByLabelText("المعلومة المتحقق منها"), {
      target: { value: "monthlyIncome" },
    });
    fireEvent.change(within(sheet).getByLabelText("اسم المصدر"), {
      target: { value: "منصة التحقق من الدخل" },
    });
    fireEvent.click(within(sheet).getByLabelText(/تعذر الوصول إلى المصدر/));
    expect(within(sheet).getByText(/لا تتحول إلى صفر/)).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText("البديل المطلوب من المتقدم"), {
      target: { value: "كشف حساب مختوم" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "تسجيل المحاولة" }));
    await vi.waitFor(() => expect(state.recordAttempt).toHaveBeenCalledTimes(1));
    const payload = state.recordAttempt.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      applicationId: 1,
      factKey: "monthlyIncome",
      sourceKind: "official_source",
      sourceLabel: "منصة التحقق من الدخل",
      outcome: "unavailable",
      alternativeRequested: "كشف حساب مختوم",
    });
    expect(payload.idempotencyKey).toMatch(UUID);
    expect(Object.values(payload)).not.toContain(0);
    await screen.findByText(/سُجّل تعذر التحقق/);
  });

  it("«استئناف الطلب» للمغلق إداريًا فقط، ويشترط سببًا وبندًا", async () => {
    render(<CaseworkWorkspace />);
    fireEvent.click(tab(/^مغلقة إداريًا/));
    selectRow(6);
    expect(screen.queryByRole("button", { name: "طلب استكمال" })).toBeNull();
    expect(screen.queryByRole("button", { name: "تسجيل محاولة تحقق" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "استئناف الطلب" }));
    const sheet = screen.getByRole("dialog");
    const resume = within(sheet).getByRole("button", {
      name: "استئناف الطلب وإرسال المطلوب",
    }) as HTMLButtonElement;
    fireEvent.click(within(sheet).getByLabelText("كشف حساب بنكي لآخر ثلاثة أشهر"));
    expect(resume.disabled).toBe(true);
    fireEvent.change(within(sheet).getByPlaceholderText(/طلب المتقدم الاستئناف/), {
      target: { value: "طلب المتقدم الاستئناف وتوفرت المستندات" },
    });
    expect(resume.disabled).toBe(false);
    fireEvent.click(resume);
    await vi.waitFor(() => expect(state.resumeClosed).toHaveBeenCalledTimes(1));
    expect(state.resumeClosed.mock.calls[0][0]).toMatchObject({
      applicationId: 6,
      reason: "طلب المتقدم الاستئناف وتوفرت المستندات",
      items: [{ code: "doc_bank_statement" }],
    });
  });

  it("لا تظهر الإجراءات لعضو اللجنة ولا للباحث الطرف في الطلب", () => {
    auth.user = { id: 11, name: "عضو", role: "staff", roles: ["committee_member"] };
    window.history.replaceState(null, "", "/casework?applicationId=2");
    state.overview = overviewFor(sample[1]);
    render(<CaseworkWorkspace />);
    expect(screen.getByTestId("staff-axes")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "طلب استكمال" })).toBeNull();
    expect(screen.queryByRole("button", { name: "تسجيل محاولة تحقق" })).toBeNull();
    cleanup();
    auth.user = {
      id: 55,
      name: "باحث مدخل",
      role: "staff",
      roles: ["researcher", "proxy_applicant"],
    };
    state.rows = [row(12, {}, { awaitingUserId: 55, submittedByUserId: 55 })];
    render(<CaseworkWorkspace />);
    // الرابط يحمل applicationId فيبدأ الطابور مطويًا؛ «تغيير الطلب» يفتحه.
    fireEvent.click(screen.getByRole("button", { name: "تغيير الطلب" }));
    fireEvent.click(tab(/^بانتظاري/));
    state.overview = overviewFor(state.rows[0] as ReturnType<typeof row>);
    fireEvent.click(screen.getByRole("button", { name: /SUP-12\b/ }));
    expect(screen.getByTestId("casework-party-note")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "طلب استكمال" })).toBeNull();
  });

  it("يعرض سبب التوقف المسجل على الطلب برسالة الموظف لا برمزه", () => {
    state.rows = [
      row(
        13,
        { verificationStatus: "incomplete" },
        { awaitingRole: "applicant", stopReasonCode: "missing_documents" }
      ),
    ];
    render(<CaseworkWorkspace />);
    fireEvent.click(tab(/^بانتظار المتقدم/));
    state.overview = overviewFor(state.rows[0] as ReturnType<typeof row>);
    fireEvent.click(screen.getByRole("button", { name: /SUP-13\b/ }));
    expect(screen.getByTestId("casework-stop-reason").textContent).toContain(
      "ينقص الطلب مستندات مطلوبة"
    );
    expect(screen.queryByText("missing_documents")).toBeNull();
  });
});

// «تمديد المهلة» من شاشة الباحث (applications.extendCompletion): يظهر لمهلة استكمال مفتوحة إن سمح إعداد البرنامج، ويرسل رقم المهلة
// وموعدًا جديدًا (آخر اليوم بتوقيت الرياض) وسببًا مكتوبًا بمفتاح منع تكرار ثابت حتى ينجح التمديد، ويعرض رفض الخادم برسالته.
describe("تمديد مهلة الاستكمال من شاشة الباحث", () => {
  const DUE = "2030-10-31T20:59:59.000Z";
  const allowExtension = () => {
    state.version = {
      isLoading: false,
      fieldSchema: { fields: [], requiredDocuments: [] },
      workflowSchema: { completion: { researcherMayExtend: true } },
    };
  };
  const openAwaiting = () => {
    render(<CaseworkWorkspace />);
    fireEvent.click(tab(/^بانتظار المتقدم/));
    selectRow(3);
  };

  it("دوال نقية: رقم المهلة المفتوحة، والموعد آخر اليوم بتوقيت الرياض، وخلل النموذج، وإعداد البرنامج", () => {
    expect(
      openCompletionDeadline({
        deadlines: [
          { id: 4, kind: "completion", status: "closed", dueAt: DUE },
          { id: 21, kind: "completion", status: "open", dueAt: DUE },
        ],
      })
    ).toEqual({ id: 21, dueAt: new Date(DUE) });
    expect(openCompletionDeadline([{ kind: "completion", status: "open", dueAt: DUE }])).toBeNull();
    expect(extensionDueAt("2030-11-07")?.toISOString()).toBe("2030-11-07T20:59:59.000Z");
    expect(extensionDueAt("2030-02-30")).toBeNull();
    const current = new Date(DUE);
    const now = new Date("2030-10-01T00:00:00Z");
    expect(
      extensionFormIssue({ dateText: "", reason: "سبب كافٍ", currentDueAt: current, now })
    ).toBe("اختر الموعد الجديد للمهلة.");
    expect(
      extensionFormIssue({ dateText: "2030-10-31", reason: "سبب كافٍ", currentDueAt: current, now })
    ).toBe("اختر موعدًا بعد الموعد الحالي للمهلة.");
    expect(
      extensionFormIssue({
        dateText: "2030-11-07",
        reason: "سبب مكتوب",
        currentDueAt: current,
        now,
      })
    ).toBeNull();
    expect(
      extensionFormIssue({ dateText: "2030-11-07", reason: "ق", currentDueAt: current, now })
    ).toContain("سبب التمديد");
    expect(researcherMayExtendFrom(null)).toBe(false);
    expect(researcherMayExtendFrom({ completion: { researcherMayExtend: true } })).toBe(true);
    expect(researcherMayExtendFrom({ completion: { windowDays: -3 } })).toBeNull();
  });

  it("إعداد البرنامج لا يسمح: لا زر «تمديد المهلة»، وتظهر للباحث جملة السبب", () => {
    state.deadlines = {
      view: "staff",
      deadlines: [{ id: 21, kind: "completion", status: "open", dueAt: DUE }],
    };
    openAwaiting();
    expect(screen.queryByRole("button", { name: "تمديد المهلة" })).toBeNull();
    expect(screen.getByTestId("casework-extension-disabled").textContent).toContain(
      "لا يسمح إعداد هذا البرنامج للباحث بتمديد المهلة"
    );
  });

  it("يمدد المهلة بموعد وسبب، ويعيد المحاولة بالمفتاح نفسه بعد رفض الخادم برسالته", async () => {
    allowExtension();
    state.deadlines = {
      view: "staff",
      deadlines: [{ id: 21, kind: "completion", status: "open", dueAt: DUE }],
    };
    state.extendCompletion = vi
      .fn()
      .mockRejectedValueOnce(new Error("هذه المهلة لم تعد مفتوحة."))
      .mockResolvedValueOnce({ success: true });
    openAwaiting();
    const action = screen.getByRole("button", { name: "تمديد المهلة" });
    expect(action.className).toContain("min-h-11");
    fireEvent.click(action);
    const sheet = screen.getByRole("dialog");
    const submit = within(sheet).getByRole("button", { name: "تمديد المهلة" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(sheet).getByLabelText("الموعد الجديد للمهلة"), {
      target: { value: "2030-11-07" },
    });
    fireEvent.change(within(sheet).getByLabelText("سبب التمديد"), {
      target: { value: "تأخرت جهة المستند في إصداره" },
    });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect((await within(sheet).findByTestId("extension-failure")).textContent).toBe(
      "هذه المهلة لم تعد مفتوحة."
    );
    fireEvent.click(submit);
    await vi.waitFor(() => expect(state.extendCompletion).toHaveBeenCalledTimes(2));
    const [first, second] = state.extendCompletion.mock.calls.map(
      call =>
        call[0] as { deadlineId: number; newDueAt: Date; reason: string; idempotencyKey: string }
    );
    expect(first).toMatchObject({ deadlineId: 21, reason: "تأخرت جهة المستند في إصداره" });
    expect(first.newDueAt.toISOString()).toBe("2030-11-07T20:59:59.000Z");
    expect(first.idempotencyKey).toMatch(UUID);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    await screen.findByText(/مُدّدت مهلة الاستكمال/);
  });

  // بعد نجاح التمديد تُعاد قراءة مهل الطلب، فيظهر الموعد الجديد ويُرسل التمديد التالي برقم المهلة الجديدة.
  it("بعد التمديد يعيد قراءة المهل ويعرض الموعد الجديد ويرسل التمديد التالي برقم المهلة الجديدة", async () => {
    allowExtension();
    state.deadlines = {
      view: "staff",
      deadlines: [{ id: 21, kind: "completion", status: "open", dueAt: DUE }],
    };
    state.refetchDeadlines = vi.fn().mockImplementation(async () => {
      state.deadlines = {
        view: "staff",
        deadlines: [
          { id: 21, kind: "completion", status: "closed", dueAt: DUE },
          { id: 22, kind: "completion", status: "open", dueAt: "2030-11-07T20:59:59Z" },
        ],
      };
      return {};
    });
    openAwaiting();
    fireEvent.click(screen.getByRole("button", { name: "تمديد المهلة" }));
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText("الموعد الجديد للمهلة"), {
      target: { value: "2030-11-07" },
    });
    fireEvent.change(within(sheet).getByLabelText("سبب التمديد"), {
      target: { value: "تأخرت جهة المستند في إصداره" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "تمديد المهلة" }));
    await screen.findByText(/مُدّدت مهلة الاستكمال/);
    await vi.waitFor(() => expect(state.refetchDeadlines).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "تمديد المهلة" }));
    const again = screen.getByRole("dialog");
    fireEvent.change(within(again).getByLabelText("الموعد الجديد للمهلة"), {
      target: { value: "2030-11-14" },
    });
    fireEvent.change(within(again).getByLabelText("سبب التمديد"), {
      target: { value: "ما زالت جهة المستند تتأخر" },
    });
    fireEvent.click(within(again).getByRole("button", { name: "تمديد المهلة" }));
    await vi.waitFor(() => expect(state.extendCompletion).toHaveBeenCalledTimes(2));
    expect((state.extendCompletion.mock.calls[1][0] as { deadlineId: number }).deadlineId).toBe(22);
  });

  it("تعذر قراءة إعداد البرنامج: يُعرض الإجراء ويحكم الخادم", () => {
    state.version = {
      isLoading: false,
      fieldSchema: { fields: [], requiredDocuments: [] },
      workflowSchema: { completion: { windowDays: -3 } },
    };
    state.deadlines = {
      view: "staff",
      deadlines: [{ id: 21, kind: "completion", status: "open", dueAt: DUE }],
    };
    openAwaiting();
    expect(screen.getByRole("button", { name: "تمديد المهلة" })).toBeTruthy();
  });
});
