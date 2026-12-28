/**
 * واجهات منشئ الشروط والضوابط، وبطاقة الحكم البشري في مساحة الباحث
 * وصفحة تصعيدات الأحكام، ومقام النقاط، وتنبيه مهمة إعادة التحقق الحاجبة. الخادم هو الحكم؛ هنا ما تعرضه الواجهة وما ترسله.
 */
import { DECISION_CODE_IN_TEXT, decisionTitleAr } from "@shared/decisionTitles";
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  recordJudgment: vi.fn().mockResolvedValue({ judgmentId: 91, dataRevision: 4 }),
  escalateJudgment: vi.fn().mockResolvedValue({ taskId: 77 }),
  answerEscalation: vi.fn().mockResolvedValue({ ok: true }),
  updateTask: vi.fn().mockResolvedValue({ success: true }),
  escalationsInputs: [] as unknown[],
  findings: [] as unknown[],
  findingsError: null as { message: string } | null,
  findingsRefetch: vi.fn(),
  register: [] as Array<{ code: string; status: string; effectiveFrom?: string | null }> | null,
  overview: null as unknown,
  escalations: { open: [] as unknown[], answered: [] as unknown[] },
}));
const auth = vi.hoisted(() => ({ user: null as unknown }));
const { refetch, idle } = vi.hoisted(() => ({
  refetch: vi.fn(),
  idle: () => ({
    mutate: () => undefined,
    mutateAsync: async () => undefined,
    isPending: false,
    error: null,
  }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  useRoute: () => [false, {}],
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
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
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  menuItemsFor: () => [],
}));
// CaseworkWorkspace يركّب قسمي الأسرة والبنود لنطاق casework وall، ولهما اختباراتهما (household وitems.ui.test.tsx)، فلا يحتاجهما هذا الملف.
vi.mock("@/components/HouseholdTab", () => ({ HouseholdTab: () => null }));
vi.mock("@/components/ItemsTab", () => ({ ItemsTab: () => null }));
vi.mock("@/components/casework/DeclarationProposals", () => ({ DeclarationProposals: () => null }));
vi.mock("@/components/SignOutButton", () => ({ default: () => null }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    casework: {
      overview: { useQuery: () => ({ data: calls.overview, error: null, refetch }) },
      recordJudgment: {
        useMutation: () => ({ mutateAsync: calls.recordJudgment, isPending: false }),
      },
      escalateJudgment: {
        useMutation: () => ({ mutateAsync: calls.escalateJudgment, isPending: false }),
      },
      answerEscalation: {
        useMutation: () => ({ mutateAsync: calls.answerEscalation, isPending: false }),
      },
      escalations: {
        useInfiniteQuery: (input: { status: "open" | "answered" }) => {
          calls.escalationsInputs.push(input);
          return {
            data: { pages: [{ items: calls.escalations[input.status], nextCursor: null }] },
            isLoading: false,
            error: null,
            refetch,
            hasNextPage: false,
            fetchNextPage: vi.fn(),
            isFetchingNextPage: false,
          };
        },
      },
      recordFact: { useMutation: idle },
      referToCommittee: { useMutation: idle },
      createEvidence: { useMutation: idle },
      reviewEvidence: { useMutation: idle },
      reviewDocument: { useMutation: idle },
      createTask: { useMutation: idle },
      updateTask: { useMutation: () => ({ mutateAsync: calls.updateTask, isPending: false }) },
      applyPolicyFacts: { useMutation: idle },
      recordVerificationAttempt: { useMutation: idle },
    },
    criteria: {
      validateDraft: {
        useQuery: () =>
          calls.findingsError
            ? {
                data: undefined,
                isLoading: false,
                error: calls.findingsError,
                refetch: calls.findingsRefetch,
              }
            : {
                data: calls.findings,
                isLoading: false,
                error: null,
                refetch: calls.findingsRefetch,
              },
      },
      getVersion: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
    },
    decisionRegister: {
      list: {
        useQuery: () => ({
          data: calls.register ? { items: calls.register } : undefined,
          isLoading: false,
          error: null,
        }),
      },
    },
    applications: {
      reviewQueue: {
        useQuery: () => ({ data: { items: [], nextCursor: null }, isLoading: false, refetch }),
      },
      requestCompletion: { useMutation: idle },
      resumeClosed: { useMutation: idle },
    },
    supportTypes: { list: { useQuery: () => ({ data: [{ id: 2, name: "سداد الديون" }] }) } },
    workflow: {
      deadlines: { useQuery: () => ({ data: undefined }) },
      queue: {
        useInfiniteQuery: () => ({
          data: { pages: [{ items: [], nextCursor: null }] },
          isLoading: false,
          error: null,
          refetch,
          hasNextPage: false,
          fetchNextPage: vi.fn(),
          isFetchingNextPage: false,
        }),
      },
    },
    policyCatalog: { listFields: { useQuery: () => ({ data: [] }) } },
  },
}));

import ConditionsBuilder, {
  BLOCK_REQUIRES_MANDATORY,
  REFERENCE_BASIS_OPEN_REASON,
  STRENGTH_DECISION_OPEN_REASON,
  conditionsDraftFrom,
  conditionsDraftIssues,
  evaluationOfKind,
  itemsWithoutExplanation,
  openDecisionCodesFrom,
  type ConditionsDraft,
} from "@/components/ConditionsBuilder";
import {
  ConditionsPanel,
  NO_INTERPRETATION_TEXT,
  YES_COUNT_NOTE,
  type ConditionsOverview,
} from "@/components/JudgmentCard";
import { PolicyRuleV2Sections, ScoringScaleField } from "@/components/PolicyRuleV2Sections";
import JudgmentEscalations from "@/pages/JudgmentEscalations";
import CaseworkWorkspace from "@/pages/CaseworkWorkspace";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import type { ConditionOutcomeV2, ControlOutcomeV2 } from "@shared/rules/conditionsV2";
import {
  CALENDAR_LABELS_AR,
  DIRECTION_LABELS_AR,
  REFERENCE_BASIS_LABELS_AR,
  STRENGTH_LABELS_AR,
} from "@shared/presentationLabels";
import { STRENGTHS } from "@shared/workflow/versioning";

const researcher = { id: 7, name: "باحث", role: "staff", roles: ["researcher"] };
const policyOfficer = { id: 30, name: "مسؤول السياسة", role: "staff", roles: ["policy_officer"] };

/** أزرار وحقول بلا هدف لمس 44px صريح (.flex{min-height:0} يلغي الحد الافتراضي للزر). */
const smallTargets = (root: ParentNode) =>
  Array.from(
    root.querySelectorAll("button, select, input:not([type=checkbox]):not([type=radio]), textarea")
  )
    .filter(
      element =>
        !element.className
          .split(" ")
          .some(name => ["min-h-11", "min-h-12", "min-h-24", "min-h-28", "h-11"].includes(name))
    )
    .map(element => element.textContent || element.getAttribute("aria-label") || element.tagName);
/**
 * فحص 360px بلا تمرير أفقي في jsdom (بلا تخطيط): لا عرض ثابت ولا عرض أدنى بالبكسل، ولا whitespace-nowrap، ولا جدول، ولا grid بأعمدة متعددة
 * بلا بادئة sm: (عمود واحد على الجوال)، وكل حقل نصي بعرض كامل. القياس الفعلي في المتصفح بـ scripts/measureMobileLayout.mjs.
 */
function horizontalOverflowRisks(root: HTMLElement): string[] {
  const risks: string[] = [];
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
    const classes = (element.getAttribute("class") ?? "").split(/\s+/);
    for (const name of classes) {
      if (
        /^(w|min-w)-\[\d+px\]$/.test(name) ||
        /^w-(96|80|72)$/.test(name) ||
        name === "whitespace-nowrap"
      )
        risks.push(`${element.tagName}.${name}`);
      if (/^grid-cols-([3-9]|1[0-2])$/.test(name)) risks.push(`${element.tagName}.${name}`);
    }
    if (element.tagName === "TABLE" || element.tagName === "PRE") risks.push(element.tagName);
    if (
      (element.tagName === "INPUT" &&
        !["checkbox", "radio"].includes((element as HTMLInputElement).type)) ||
      element.tagName === "SELECT" ||
      element.tagName === "TEXTAREA"
    )
      if (!classes.includes("w-full")) risks.push(`${element.tagName} بلا w-full`);
  }
  return risks;
}

const debtsDraft = () => conditionsDraftFrom(conditionProgramTemplates.debts);
function Builder({
  initial,
  openCodes,
}: {
  initial: ConditionsDraft;
  openCodes: ReadonlySet<string> | null;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ConditionsBuilder
      value={value}
      onChange={setValue}
      openDecisionCodes={openCodes}
      sources={[{ sourceKey: "tpl.debts.cond.essential", title: "سداد الديون: ما صُرف فيه الدين" }]}
      findings={calls.findings as never}
    />
  );
}

const outcome = (overrides: Partial<ConditionOutcomeV2> = {}): ConditionOutcomeV2 => ({
  id: "debts.condition.means",
  label: "لا تستطيع الأسرة تغطية الحاجة من دخلها ومدخراتها",
  sourceKey: "tpl.common.cond.means",
  subject: "household",
  evaluationKind: "human_judgment",
  judgment: {
    judgmentKey: "debts.condition.means",
    requiresEvidence: true,
    guidanceSourceKey: "tpl.common.cond.means",
  },
  strength: "unspecified",
  applicability: "applicable",
  truth: "unknown",
  evidence: "insufficient",
  effect: "request_evidence",
  explanationAr: "يحتاج حكمًا مسببًا بدليل.",
  ...overrides,
});
const control = (overrides: Partial<ControlOutcomeV2> = {}): ControlOutcomeV2 => ({
  id: "debts.control.luxury",
  label: "صُرف معظم المبلغ في كماليات",
  sourceKey: "tpl.debts.ctl.luxury",
  subject: "application",
  evaluationKind: "fact_boolean",
  strength: "if_possible",
  applicability: "applicable",
  truth: "true",
  evidence: "sufficient",
  direction: "opposing",
  explanationAr: "قراءة من بيانات الطلب.",
  ...overrides,
});
const guidanceSource = {
  sourceKey: "tpl.common.cond.means",
  title: "تفسير قدرة الأسرة",
  clauseReference: "المادة 4",
  originalText: "لا تستطيع الأسرة تغطية الحاجة",
  institutionalInterpretation:
    "لا تقدر الأسرة على الحاجة إذا كان الباقي من دخلها بعد المصروفات الثابتة أقل من مبلغها.",
};
const overviewWith = (overrides: Partial<ConditionsOverview> = {}): ConditionsOverview => ({
  conditions: {
    evaluationId: 5,
    outcomes: [outcome()],
    summary: {
      controls: [control()],
      groups: [],
      patternResult: "incomplete",
      yesCount: 1,
      noCount: 0,
      unknownCount: 1,
    },
  },
  judgments: [],
  escalations: [],
  guidance: [guidanceSource],
  evidence: [
    { id: 21, title: "كشف الحساب البنكي", state: "verified" },
    { id: 22, title: "خطاب لم يصل", state: "requested" },
  ],
  ...overrides,
});
const renderPanel = (overview: ConditionsOverview, canRecord = true) =>
  render(
    <ConditionsPanel
      overview={overview}
      applicationId={44}
      canRecord={canRecord}
      onDone={vi.fn()}
    />
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  calls.findings = [];
  calls.findingsError = null;
  calls.register = [];
  calls.overview = null;
  calls.escalations = { open: [], answered: [] };
  calls.escalationsInputs = [];
  auth.user = null;
});

describe("منشئ الشروط بلغة العمل: لا مفتاح داخلي ولا كلمة إنجليزية", () => {
  const renovation = () => conditionsDraftFrom(conditionProgramTemplates.renovation);
  /** مفاتيح الحقائق التي يذكرها القالب (تقييم «نعم/لا» وتواريخ وانطباق)، بأسماء عربية كما يعيدها القاموس. */
  const factsOf = (draft: ConditionsDraft) => {
    const keys = new Set<string>();
    const walk = (predicate: unknown) => {
      const p = predicate as
        { op?: string; factKey?: string; predicates?: unknown[]; predicate?: unknown } | undefined;
      if (!p) return;
      if (p.factKey) keys.add(p.factKey);
      p.predicates?.forEach(walk);
      walk(p.predicate);
    };
    for (const item of [...draft.conditions, ...draft.controls]) {
      const evaluation = item.evaluation as {
        factKey?: string;
        fromFact?: string;
        toFact?: string;
      };
      for (const key of [evaluation.factKey, evaluation.fromFact, evaluation.toFact])
        if (key && key !== "reference_date") keys.add(key);
      walk(item.appliesWhen);
    }
    return Array.from(keys).map((key, index) => ({ key, name: `معلومة القاموس ${index + 1}` }));
  };
  function NamedBuilder({
    initial,
    facts,
  }: {
    initial: ConditionsDraft;
    facts: ReadonlyArray<{ key: string; name: string }>;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <ConditionsBuilder
        value={value}
        onChange={setValue}
        openDecisionCodes={new Set()}
        sources={[
          {
            sourceKey: "tpl.renovation.cond.visited",
            title: "زيارة المسكن: زار الباحث المسكن ووثّق حالته بالصور.",
          },
        ]}
        facts={facts}
      />
    );
  }

  it("لا حقل «مفتاح الحكم»: الرابط تلقائي، ويُشرح للمحرر ما يفعله الباحث", () => {
    const draft = renovation();
    render(<NamedBuilder initial={draft} facts={factsOf(draft)} />);
    expect(screen.queryByLabelText(/مفتاح الحكم/)).toBeNull();
    expect(screen.getAllByTestId("judgment-explainer")[0].textContent).toContain(
      "ويُربط الحكم بالبند تلقائيًا"
    );
    // الرابط نفسه باقٍ في المسودة بلا تغيير (لا يُفصل حكم مسجل عن شرطه).
    expect(
      draft.conditions
        .filter(item => item.evaluation.kind === "human_judgment")
        .every(
          item =>
            item.evaluation.kind === "human_judgment" && item.evaluation.judgmentKey.length > 0
        )
    ).toBe(true);
  });

  it("الحقيقة تُختار باسمها من القاموس، وأنواع البنود بالعربية، والمصدر الغائب عن القائمة بلا مفتاحه", () => {
    const draft = renovation();
    const facts = factsOf(draft);
    render(<NamedBuilder initial={draft} facts={facts} />);
    const owned = facts.find(fact => fact.key === "ownedPrimaryHome")!;
    const factSelect = screen
      .getAllByLabelText("المعلومة التي يُقرأ منها الشرط (نعم أو لا)")
      .find(node => (node as HTMLSelectElement).value === "ownedPrimaryHome") as HTMLSelectElement;
    expect(factSelect.tagName).toBe("SELECT");
    expect(factSelect.selectedOptions[0].textContent).toBe(owned.name);
    expect(
      (screen.getAllByRole("checkbox", { name: "ترميم" }) as HTMLInputElement[]).some(
        box => box.checked
      )
    ).toBe(true);
    const missing = Array.from(document.querySelectorAll("option")).filter(option =>
      option.textContent?.startsWith("بند محفوظ غير موجود")
    );
    expect(missing.length).toBeGreaterThan(0);
    // لا مفتاح داخلي ولا كلمة إنجليزية في النص الظاهر للمحرر (قيم الخيارات value لا تُعرض).
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(text).not.toMatch(/W:\d|ق\d|renovation\.|\.condition\./);
    expect(text, text.match(/[A-Za-z]{3,}/g)?.join(" ")).not.toMatch(/[A-Za-z]{3,}/);
  });

  it("بلا قاموس (المرشد التعليمي) حقل الحقيقة نصي", () => {
    render(<NamedBuilder initial={renovation()} facts={[]} />);
    expect(screen.getAllByLabelText("المعلومة التي يُقرأ منها الشرط (نعم أو لا)")[0].tagName).toBe(
      "INPUT"
    );
  });

  it("رسائل التنبيه تسمي العناصر بنصها لا بمعرّفها", () => {
    const draft = renovation();
    const duplicated = { ...draft, controls: [...draft.controls, { ...draft.controls[0] }] };
    const messages = conditionsDraftIssues(duplicated, new Set())
      .map(issue => issue.messageAr)
      .join(" ");
    expect(messages).toContain(`«${draft.controls[0].label}»`);
    expect(messages).not.toContain(draft.controls[0].id);
    const orphan = {
      ...draft,
      groups: [
        {
          id: "g",
          label: "بدائل",
          mode: "any" as const,
          members: ["deleted.condition"],
          emptyPolicy: "requires_study" as const,
        },
      ],
    };
    expect(
      conditionsDraftIssues(orphan, new Set())
        .map(issue => issue.messageAr)
        .join(" ")
    ).not.toContain("deleted.condition");
  });
});

describe("الشرح داخل بطاقة الشرط", () => {
  type Source = {
    sourceKey: string;
    title: string;
    clauseReference?: string;
    originalText?: string;
    institutionalInterpretation?: string;
    executionMode?: string;
  };
  function InlineBuilder({
    initial,
    initialSources = [],
    onSources,
  }: {
    initial: ConditionsDraft;
    initialSources?: Source[];
    onSources?: (sources: Source[]) => void;
  }) {
    const [value, setValue] = useState(initial);
    const [sources, setSources] = useState<Source[]>(initialSources);
    const upsert = (source: Source) =>
      setSources(current => {
        const next = current.some(item => item.sourceKey === source.sourceKey)
          ? current.map(item => (item.sourceKey === source.sourceKey ? source : item))
          : [...current, source];
        onSources?.(next);
        return next;
      });
    return (
      <ConditionsBuilder
        value={value}
        onChange={setValue}
        openDecisionCodes={new Set()}
        sources={sources}
        onSourceChange={upsert}
      />
    );
  }
  const blank = (): ConditionsDraft => ({ conditions: [], controls: [], groups: [], guidance: [] });

  it("شرط جديد يأخذ بنده الخاص، وكتابة «كيف يطبّق الباحث هذا البند؟» تحفظ الشرح بلا ربط يدوي ولا مفتاح ظاهر", () => {
    const seen: Source[][] = [];
    render(<InlineBuilder initial={blank()} onSources={sources => seen.push(sources)} />);
    fireEvent.click(screen.getByRole("button", { name: "أضف شرطًا" }));
    fireEvent.change(screen.getByLabelText("نص الشرط"), {
      target: { value: "أن يكون المتقدم مقيمًا في منطقة الخدمة" },
    });
    fireEvent.change(screen.getByLabelText("كيف يطبّق الباحث هذا البند؟"), {
      target: { value: "«نعم» إذا أثبت عنوانه الوطني الإقامة داخل المنطقة." },
    });
    fireEvent.change(screen.getByLabelText("المرجع في لائحتكم (إن وُجد)"), {
      target: { value: "المادة 3" },
    });
    const saved = seen.at(-1)!;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      sourceKey: "item:condition.1",
      title: "أن يكون المتقدم مقيمًا في منطقة الخدمة",
      originalText: "أن يكون المتقدم مقيمًا في منطقة الخدمة",
      institutionalInterpretation: "«نعم» إذا أثبت عنوانه الوطني الإقامة داخل المنطقة.",
      clauseReference: "المادة 3",
      executionMode: "human_judgment",
    });
    // لا مفتاح داخلي في النص الظاهر، والبند الخاص يُعرض باسمه.
    expect(document.body.textContent).not.toContain("item:");
  });

  it("الشرح المشترك بين أكثر من بند يُنبَّه عليه قبل تعديله", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.debts);
    const shared = draft.conditions.find(item => item.evaluation.kind === "human_judgment")!;
    const key =
      shared.evaluation.kind === "human_judgment" ? shared.evaluation.guidanceSourceKey : "";
    const twin = {
      ...shared,
      id: "debts.condition.twin",
      label: "شرط ثانٍ يقرأ الشرح نفسه",
      evaluation: { ...shared.evaluation, judgmentKey: "debts.condition.twin" },
    } as typeof shared;
    render(
      <InlineBuilder
        initial={{ ...draft, conditions: [shared, twin], controls: [], groups: [], guidance: [] }}
        initialSources={[
          { sourceKey: key, title: "بند مشترك", institutionalInterpretation: "شرح مشترك." },
        ]}
      />
    );
    expect(screen.getAllByTestId("shared-explanation")[0].textContent).toContain(
      "مشترك بين 2 بنود"
    );
  });

  it("عدّ البنود التي يحكم فيها الباحث بلا شرح مكتوب", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.renovation);
    const human = [...draft.conditions, ...draft.controls].filter(
      item => item.evaluation.kind === "human_judgment"
    );
    expect(itemsWithoutExplanation(draft, []).length).toBe(human.length);
    const first = human[0];
    const key =
      first.evaluation.kind === "human_judgment" ? first.evaluation.guidanceSourceKey : "";
    const sharing = human.filter(
      item => item.evaluation.kind === "human_judgment" && item.evaluation.guidanceSourceKey === key
    ).length;
    expect(
      itemsWithoutExplanation(draft, [
        { sourceKey: key, title: "بند", institutionalInterpretation: "شرح." },
      ]).length
    ).toBe(human.length - sharing);
    expect(
      itemsWithoutExplanation(draft, [
        { sourceKey: key, title: "بند", institutionalInterpretation: "   " },
      ]).length
    ).toBe(human.length);
  });
});

describe("منشئ الشروط والضوابط", () => {
  it("الشارات بنص المصدر: القوة بقيمها الست في الاختيار والشارة، والاتجاه للضابط", () => {
    const draft = debtsDraft();
    render(<Builder initial={draft} openCodes={new Set()} />);
    const strengthSelect = screen.getAllByLabelText("هل هذا البند ملزم؟")[0] as HTMLSelectElement;
    expect(Array.from(strengthSelect.options).map(option => option.textContent)).toEqual(
      STRENGTHS.map(strength => STRENGTH_LABELS_AR[strength])
    );
    expect(STRENGTHS).toHaveLength(6);
    const firstCard = screen.getAllByTestId("strength-badge")[0];
    expect(firstCard.textContent).toBe(
      `درجة الإلزام: ${STRENGTH_LABELS_AR[draft.conditions[0].strength]}`
    );
    const directions = screen.getAllByTestId("direction-badge");
    expect(directions).toHaveLength(draft.controls.length);
    expect(directions[0].textContent).toBe(
      `أثره على الطلب: ${DIRECTION_LABELS_AR[draft.controls[0].direction]}`
    );
    fireEvent.change(strengthSelect, { target: { value: "if_possible" } });
    expect(screen.getAllByTestId("strength-badge")[0].textContent).toBe("درجة الإلزام: إذا أمكن");
  });

  it("«مانع» معطّل لغير الملزم مع سببه، ويُتاح حين تصير القوة «ملزم»", () => {
    render(<Builder initial={debtsDraft()} openCodes={new Set()} />);
    const card = screen.getAllByRole("radiogroup", {
      name: "ماذا يحدث إن كان «لا» (منطبق وغير متحقق)؟",
    })[0];
    const block = within(card).getByRole("radio", { name: /مانع \(ملزم\)/ }) as HTMLInputElement;
    expect(block.disabled).toBe(true);
    expect(card.textContent).toContain(BLOCK_REQUIRES_MANDATORY);
    expect(block.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(block.getAttribute("aria-describedby")!)?.textContent).toBe(
      BLOCK_REQUIRES_MANDATORY
    );
    fireEvent.change(screen.getAllByLabelText("هل هذا البند ملزم؟")[0], {
      target: { value: "mandatory" },
    });
    const enabled = within(
      screen.getAllByRole("radiogroup", { name: "ماذا يحدث إن كان «لا» (منطبق وغير متحقق)؟" })[0]
    ).getByRole("radio", { name: /مانع \(ملزم\)/ }) as HTMLInputElement;
    expect(enabled.disabled).toBe(false);
    // ومنع محفوظ على غير الملزم يظهر تنبيهًا ولا يُغيَّر بصمت.
    const invalid = debtsDraft();
    invalid.conditions[0] = { ...invalid.conditions[0], strength: "preferred", whenFalse: "block" };
    expect(conditionsDraftIssues(invalid, new Set()).map(issue => issue.messageAr)).toContain(
      BLOCK_REQUIRES_MANDATORY
    );
  });

  it("التاريخ المرجعي الصريح معطّل ما دام condition-reference-date مفتوحًا أو لم يُقرأ السجل، ويُتاح بعد حسمه", () => {
    const draft = debtsDraft();
    const dated = draft.conditions.findIndex(
      condition =>
        condition.evaluation.kind === "date_compare" &&
        condition.evaluation.toFact === "reference_date"
    );
    expect(dated).toBeGreaterThanOrEqual(0);
    for (const openCodes of [new Set(["condition-reference-date"]), null]) {
      render(<Builder initial={draft} openCodes={openCodes} />);
      const group = screen.getByRole("radiogroup", { name: "التاريخ المرجعي" });
      const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
      expect(radios.map(radio => radio.closest("label")?.querySelector("b")?.textContent)).toEqual([
        REFERENCE_BASIS_LABELS_AR.undecided,
        REFERENCE_BASIS_LABELS_AR.application_reference_date,
        REFERENCE_BASIS_LABELS_AR.evaluation_date,
      ]);
      expect(radios.map(radio => radio.disabled)).toEqual([false, true, true]);
      // القالب يختار «تاريخ تقديم الطلب» صريحًا؛ ولجهة لم تحسم البند يظهر معطلًا بسببه ويُرفض قبل النشر.
      expect(radios[1].checked).toBe(true);
      expect(group.textContent).toContain(REFERENCE_BASIS_OPEN_REASON);
      expect(conditionsDraftIssues(draft, openCodes).map(issue => issue.messageAr)).toContain(
        REFERENCE_BASIS_OPEN_REASON
      );
      cleanup();
    }
    render(<Builder initial={draft} openCodes={new Set(["age-calendar"])} />);
    const resolved = within(
      screen.getByRole("radiogroup", { name: "التاريخ المرجعي" })
    ).getAllByRole("radio") as HTMLInputElement[];
    expect(resolved.map(radio => radio.disabled)).toEqual([false, false, false]);
    expect(resolved[1].checked).toBe(true);
    expect(resolved[1].closest("label")?.querySelector("b")?.textContent).toBe("تاريخ تقديم الطلب");
    expect(
      conditionsDraftIssues(draft, new Set(["age-calendar"])).map(issue => issue.messageAr)
    ).not.toContain(REFERENCE_BASIS_OPEN_REASON);
    // التقويم بقيمه الثلاث، و«غير محسوم» محفوظ في القالب.
    const calendar = within(screen.getByRole("radiogroup", { name: "التقويم" })).getAllByRole(
      "radio"
    ) as HTMLInputElement[];
    expect(calendar.map(radio => radio.closest("label")?.querySelector("b")?.textContent)).toEqual([
      CALENDAR_LABELS_AR.gregorian,
      CALENDAR_LABELS_AR.hijri_umm_al_qura,
      CALENDAR_LABELS_AR.undecided,
    ]);
    expect(calendar[2].checked).toBe(true);
  });

  it("condition-strength مفتوح أو السجل غير مقروء: قوة بنود ومنعها واتجاه الضابط «غير محدد» وحده مع سببه، وبعد حسمه تُتاح", () => {
    for (const openCodes of [new Set(["condition-strength"]), null]) {
      render(<Builder initial={debtsDraft()} openCodes={openCodes} />);
      const strength = screen.getAllByLabelText("هل هذا البند ملزم؟")[0] as HTMLSelectElement;
      expect(
        Array.from(strength.options)
          .filter(option => !option.disabled)
          .map(option => option.value)
      ).toEqual(["unspecified"]);
      expect(screen.getAllByTestId("strength-decision-open")[0].textContent).toBe(
        STRENGTH_DECISION_OPEN_REASON
      );
      const block = within(
        screen.getAllByRole("radiogroup", { name: "ماذا يحدث إن كان «لا» (منطبق وغير متحقق)؟" })[0]
      ).getByRole("radio", { name: /مانع \(ملزم\)/ }) as HTMLInputElement;
      expect(block.disabled).toBe(true);
      expect(document.getElementById(block.getAttribute("aria-describedby")!)?.textContent).toBe(
        STRENGTH_DECISION_OPEN_REASON
      );
      const direction = screen.getAllByLabelText("هل يقوّي الطلب أم يضعفه؟")[0] as HTMLSelectElement;
      expect(
        Array.from(direction.options)
          .filter(option => !option.disabled)
          .map(option => option.value)
      ).toEqual(["unspecified"]);
      cleanup();
    }
    // قيمة محفوظة قررت ما يعلّقه البند تظهر تنبيهًا بمسارها، ولا تُغيَّر بصمت؛ وشرط الضمان الاجتماعي «غير ملزم» بلا تنبيه.
    const decided = debtsDraft();
    expect(
      decided.conditions.find(item => item.id === "debts.condition.social_security")?.strength
    ).toBe("non_binding");
    const documented = decided.conditions.findIndex(
      item => item.id === "debts.condition.documented"
    );
    const luxury = decided.controls.findIndex(item => item.id === "debts.control.luxury");
    decided.conditions[documented] = {
      ...decided.conditions[documented],
      strength: "mandatory",
      whenFalse: "block",
    };
    decided.controls[luxury] = {
      ...decided.controls[luxury],
      direction: "opposing",
      strength: "mandatory",
    };
    const guarded = conditionsDraftIssues(decided, new Set(["condition-strength"]))
      .filter(issue => issue.messageAr === STRENGTH_DECISION_OPEN_REASON)
      .map(issue => issue.path)
      .sort();
    expect(guarded).toEqual(
      [
        `conditions.${documented}.strength`,
        `conditions.${documented}.whenFalse`,
        `controls.${luxury}.direction`,
        `controls.${luxury}.strength`,
      ].sort()
    );
    expect(
      conditionsDraftIssues(decided, new Set()).filter(
        issue => issue.messageAr === STRENGTH_DECISION_OPEN_REASON
      )
    ).toEqual([]);
    render(<Builder initial={debtsDraft()} openCodes={new Set()} />);
    expect(
      Array.from(
        (screen.getAllByLabelText("هل هذا البند ملزم؟")[0] as HTMLSelectElement).options
      ).every(option => !option.disabled)
    ).toBe(true);
    expect(screen.queryByTestId("strength-decision-open")).toBeNull();
  });

  it("البطاقات مطوية بنصها وشاراتها، وتُفتح تلقائيًا بتنبيه مع عدده؛ والحذف يُتراجع عنه بعضوية المجموعات", () => {
    const health = conditionsDraftFrom(conditionProgramTemplates.health);
    render(<Builder initial={health} openCodes={new Set()} />);
    const cards = screen.getAllByTestId("builder-card") as HTMLDetailsElement[];
    expect(cards).toHaveLength(
      health.conditions.length +
        health.controls.length +
        health.groups.length +
        health.guidance.length
    );
    expect(cards.every(card => card.tagName === "DETAILS" && !card.open)).toBe(true);
    expect(cards[0].querySelector("summary")?.textContent).toContain(health.conditions[0].label);
    expect(cards[0].querySelector("summary")?.className).toContain("min-h-11");
    // بطاقة فيها تنبيه تُفتح وحدها، ومعها عدد تنبيهاتها.
    cleanup();
    const flawed = conditionsDraftFrom(conditionProgramTemplates.health);
    flawed.conditions[1] = { ...flawed.conditions[1], label: "" };
    render(<Builder initial={flawed} openCodes={new Set()} />);
    const flawedCards = screen.getAllByTestId("builder-card") as HTMLDetailsElement[];
    expect(flawedCards[1].open).toBe(true);
    expect(within(flawedCards[1]).getByTestId("card-alert-count").textContent).toBe("تنبيهات: 1");
    expect(flawedCards[0].open).toBe(false);
    cleanup();
    // الحذف: سطر «حُذف الشرط · تراجع» مكان البطاقة، والتراجع يعيد الشرط في موضعه وعضويته في مجموعة البدائل.
    render(<Builder initial={health} openCodes={new Set()} />);
    const member = health.groups[0].members[0];
    const memberIndex = health.conditions.findIndex(item => item.id === member);
    const memberLabel = health.conditions[memberIndex].label;
    fireEvent.click(screen.getByRole("button", { name: `حذف الشرط ${memberLabel}` }));
    expect(screen.queryByRole("button", { name: `حذف الشرط ${memberLabel}` })).toBeNull();
    const undo = screen.getByTestId("undo-removal");
    expect(undo.textContent).toContain(`حُذف الشرط «${memberLabel}»`);
    expect(screen.getAllByTestId("builder-card")[memberIndex].previousElementSibling).toBe(undo);
    fireEvent.click(within(undo).getByRole("button", { name: "تراجع" }));
    expect(screen.queryByTestId("undo-removal")).toBeNull();
    const restored = screen.getAllByTestId("builder-card")[memberIndex];
    expect(restored.querySelector("summary")?.textContent).toContain(memberLabel);
    const groupCard = screen
      .getAllByTestId("builder-card")
      .find(card =>
        card.querySelector("summary")?.textContent?.includes(health.groups[0].label ?? "")
      ) as HTMLElement;
    expect(
      (
        within(groupCard).getByRole("checkbox", {
          name: new RegExp(memberLabel.slice(0, 12)),
        }) as HTMLInputElement
      ).checked
    ).toBe(true);
  });

  it("رموز السجل المفتوحة كما يقرؤها المحرك: مفتوح وبانتظار التأكيد ومحسوم لم يسرِ، وnull قبل القراءة", () => {
    const now = new Date("2026-10-10T00:00:00Z");
    expect(openDecisionCodesFrom(undefined, now)).toBeNull();
    expect(
      Array.from(
        openDecisionCodesFrom(
          [
            { code: "condition-reference-date", status: "open" },
            { code: "voting-rules", status: "resolved", effectiveFrom: "2026-01-01" },
            { code: "evidence-sources", status: "resolved", effectiveFrom: "2026-12-01" },
            { code: "category-names", status: "pending_confirmation" },
          ],
          now
        )!
      ).sort()
    ).toEqual(["category-names", "condition-reference-date", "evidence-sources"].sort());
  });

  it("المجموعة: سياسة المجموعة الفارغة إلزامية بلا قيمة افتراضية، والشرط العام لا يدخلها، ونوع التقييم الزمني الجديد بتقويم «غير محسوم»", () => {
    render(<Builder initial={debtsDraft()} openCodes={new Set()} />);
    const before = screen.queryAllByRole("radiogroup", {
      name: "إن لم ينطبق أي عضو (اختيار إلزامي)",
    }).length;
    fireEvent.click(screen.getByRole("button", { name: /أضف مجموعة/ }));
    const groups = screen.getAllByRole("radiogroup", {
      name: "إن لم ينطبق أي عضو (اختيار إلزامي)",
    });
    expect(groups).toHaveLength(before + 1);
    expect(
      (within(groups[groups.length - 1]).getAllByRole("radio") as HTMLInputElement[]).some(
        radio => radio.checked
      )
    ).toBe(false);
    expect(
      screen.getAllByText(/اختر ماذا يحدث إن لم ينطبق أي عضو في المجموعة/).length
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /أضف شرطًا/ }));
    const fresh = screen
      .getAllByText("بلا نص بعد")[0]
      .closest<HTMLElement>("[data-testid=builder-card]")!;
    expect(within(fresh).getByTestId("strength-badge").textContent).toBe("درجة الإلزام: غير محدد");
    fireEvent.click(
      within(fresh).getByRole("radio", { name: "يحسبه النظام من تاريخين (مدة بالسنوات)" })
    );
    const freshCalendar = within(fresh)
      .getAllByRole("radio")
      .filter(
        radio => radio.closest("[role=radiogroup]")?.getAttribute("aria-label") === "التقويم"
      ) as HTMLInputElement[];
    expect(freshCalendar.map(radio => radio.checked)).toEqual([false, false, true]);
    const generalDraft = debtsDraft();
    generalDraft.conditions[0] = { ...generalDraft.conditions[0], general: true };
    generalDraft.groups.push({
      id: "g",
      mode: "all",
      members: [generalDraft.conditions[0].id, generalDraft.conditions[1].id],
      emptyPolicy: "requires_study",
    });
    expect(
      conditionsDraftIssues(generalDraft, new Set()).some(issue =>
        issue.messageAr.includes("لا يدخل مجموعات البدائل")
      )
    ).toBe(true);
  });

  it("نتائج المدقق بثلاثة ألوان بجوار المنشئ", () => {
    calls.findings = [
      {
        severity: "error",
        code: "condition_block_not_mandatory",
        messageAr: "منع من غير ملزم.",
        path: "ruleSchema.conditions[0].whenFalse",
      },
      {
        severity: "decision_required",
        code: "condition_calendar_undecided",
        messageAr: "التقويم غير محسوم.",
        path: "ruleSchema.conditions[1].evaluation.calendar",
        decisionCode: "age-calendar",
      },
      {
        severity: "warning",
        code: "control_direction_unspecified",
        messageAr: "اتجاه غير محدد.",
        path: "ruleSchema.controls[0].direction",
      },
    ];
    render(<Builder initial={debtsDraft()} openCodes={new Set()} />);
    const panel = screen.getByTestId("validator-findings");
    const items = Array.from(panel.querySelectorAll("li"));
    expect(items.map(item => item.getAttribute("data-severity"))).toEqual([
      "error",
      "decision_required",
      "warning",
    ]);
    expect(items.map(item => item.className.match(/border-(rose|amber|sky)-200/)?.[1])).toEqual([
      "rose",
      "amber",
      "sky",
    ]);
    // وكل نتيجة بجوار عنصرها أيضًا (المسار ruleSchema.conditions[0]).
    const firstCard = screen
      .getAllByRole("list", { name: "نتائج المدقق لهذا العنصر" })[0]
      .closest<HTMLElement>("[data-testid=builder-card]")!;
    expect(firstCard.textContent).toContain("منع من غير ملزم.");
    expect(firstCard.textContent).not.toContain("اتجاه غير محدد.");
  });

  it("الجوال 360px: بلا مصادر تمرير أفقي، وكل هدف لمس 44px", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    const draft = debtsDraft();
    draft.groups.push({
      id: "group.k",
      mode: "k_of_n",
      k: 1,
      members: [draft.conditions[0].id, draft.conditions[1].id],
      emptyPolicy: "requires_study",
    });
    const { container } = render(
      <Builder initial={draft} openCodes={new Set(["condition-reference-date"])} />
    );
    expect(horizontalOverflowRisks(container)).toEqual([]);
    expect(smallTargets(container)).toEqual([]);
  });
});

describe("الشرط الزمني الجديد يُحسب إلى تاريخ تقديم الطلب", () => {
  const item = { id: "c1", sourceKey: "tpl.test.1" };
  it("بعد حسم البند في السجل: «تاريخ تقديم الطلب» افتراضيًا؛ وما دام مفتوحًا أو لم يُقرأ السجل: «غير محسوم» (غائب)", () => {
    expect(evaluationOfKind("date_compare", item, new Set(["age-calendar"]))).toMatchObject({
      toFact: "reference_date",
      referenceBasis: "application_reference_date",
    });
    for (const openCodes of [new Set(["condition-reference-date"]), null])
      expect(evaluationOfKind("date_compare", item, openCodes)).not.toHaveProperty(
        "referenceBasis"
      );
    expect(evaluationOfKind("date_compare", item)).not.toHaveProperty("referenceBasis");
    expect(REFERENCE_BASIS_LABELS_AR.application_reference_date).toBe("تاريخ تقديم الطلب");
  });
});

describe("مقام النقاط في المحرر", () => {
  it("يعرض المقام المحفوظ ويعدّله، والفارغ يحذفه بلا قيمة مخترعة، ونتيجة score_scale_mismatch بجواره", () => {
    const onChange = vi.fn();
    const saved = {
      schemaVersion: 2,
      assessmentPattern: "score_threshold",
      scoring: { threshold: 65, scaleMax: 100 },
      factors: [],
    };
    const mismatch = {
      severity: "error",
      code: "score_scale_mismatch",
      messageAr: "مجموع أعلى نقاط العوامل (95) يخالف المقام الثابت المعلن (100).",
      path: "ruleSchema.scoring.scaleMax",
    };
    const { rerender } = render(
      <ScoringScaleField
        ruleSchema={saved}
        onChange={onChange}
        findings={[mismatch as never]}
        saved
      />
    );
    // زر «؟» يحمل aria-label «ما «الدرجة الكاملة»؟» فيطابقه التعبير نفسه؛ الحقل هو المطلوب، فيُحصر البحث في input.
    const field = screen.getByLabelText(/الدرجة الكاملة/, {
      selector: "input",
    }) as HTMLInputElement;
    expect(field.value).toBe("100");
    expect(screen.getByTestId("scale-findings").textContent).toContain(
      "يخالف المقام الثابت المعلن"
    );
    fireEvent.change(field, { target: { value: "95" } });
    expect(onChange).toHaveBeenLastCalledWith({
      ...saved,
      scoring: { threshold: 65, scaleMax: 95 },
    });
    fireEvent.change(field, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...saved, scoring: { threshold: 65 } });
    // بلا مقام محفوظ: الحقل فارغ، لا 100 مخترعة.
    rerender(
      <ScoringScaleField
        ruleSchema={{ ...saved, scoring: { threshold: 65 } }}
        onChange={onChange}
        findings={[]}
        saved
      />
    );
    expect(
      (screen.getByLabelText(/الدرجة الكاملة/, { selector: "input" }) as HTMLInputElement).value
    ).toBe("");
    expect(screen.getByText("الدرجة الكاملة تساوي مجموع أعلى النقاط في آخر حفظ.")).toBeTruthy();
  });

  it("أقسام v2 في المحرر: نمط الشروط يعرض المنشئ بسجل القرارات الفعلي، ونمط النقاط يعرض المقام", () => {
    calls.register = [{ code: "condition-reference-date", status: "open" }];
    const rule = conditionProgramTemplates.debts as unknown as Record<string, unknown>;
    const { unmount } = render(
      <PolicyRuleV2Sections ruleSchema={rule} onChange={vi.fn()} versionId={9} />
    );
    expect(screen.getByTestId("conditions-builder")).toBeTruthy();
    expect(
      (
        within(screen.getByRole("radiogroup", { name: "التاريخ المرجعي" })).getAllByRole(
          "radio"
        ) as HTMLInputElement[]
      ).map(radio => radio.disabled)
    ).toEqual([false, true, true]);
    unmount();
    render(
      <PolicyRuleV2Sections
        ruleSchema={{
          schemaVersion: 2,
          assessmentPattern: "score_threshold",
          scoring: { threshold: 65, scaleMax: 100 },
          factors: [],
        }}
        onChange={vi.fn()}
        versionId={null}
      />
    );
    // الحقل لا زر «؟» الذي يطابق اسمه التعبير نفسه.
    expect(screen.getByLabelText(/الدرجة الكاملة/, { selector: "input" })).toBeTruthy();
    expect(screen.getByText("يظهر فحص الدرجة الكاملة بعد حفظ المسودة.")).toBeTruthy();
  });

  it("فشل criteria.validateDraft على مسودة محفوظة: تنبيه مع إعادة المحاولة، لا «لا خلاف» ولا «بعد الحفظ»", () => {
    calls.findingsError = { message: "انقطع الاتصال" };
    const { unmount } = render(
      <PolicyRuleV2Sections
        ruleSchema={{
          schemaVersion: 2,
          assessmentPattern: "score_threshold",
          scoring: { threshold: 65, scaleMax: 100 },
          factors: [],
        }}
        onChange={vi.fn()}
        versionId={9}
      />
    );
    const scaleAlert = screen.getByRole("alert");
    expect(scaleAlert.textContent).toContain("تعذر فحص النسخة");
    expect(scaleAlert.textContent).toContain("انقطع الاتصال");
    expect(screen.queryByText("الدرجة الكاملة تساوي مجموع أعلى النقاط في آخر حفظ.")).toBeNull();
    const retry = within(scaleAlert).getByRole("button", { name: "أعد المحاولة" });
    expect(retry.className).toContain("min-h-11");
    fireEvent.click(retry);
    expect(calls.findingsRefetch).toHaveBeenCalledTimes(1);
    unmount();
    render(
      <PolicyRuleV2Sections
        ruleSchema={conditionProgramTemplates.debts as unknown as Record<string, unknown>}
        onChange={vi.fn()}
        versionId={9}
      />
    );
    const builderAlert = within(screen.getByTestId("conditions-builder")).getByRole("alert", {
      name: /تعذر فحص النسخة/,
    });
    expect(builderAlert.textContent).toContain("انقطع الاتصال");
    expect(screen.queryByText("تظهر نتائج المدقق بعد حفظ المسودة.")).toBeNull();
    expect(screen.queryByTestId("validator-findings")).toBeNull();
    fireEvent.click(within(builderAlert).getByRole("button", { name: "أعد المحاولة" }));
    expect(calls.findingsRefetch).toHaveBeenCalledTimes(2);
  });

  it("مسودة محفوظة بلا نتيجة فحص بعد (لا بيانات ولا خطأ): لا «لا خلاف» أخضر", () => {
    render(
      <ScoringScaleField
        ruleSchema={{
          schemaVersion: 2,
          assessmentPattern: "score_threshold",
          scoring: { threshold: 65, scaleMax: 100 },
          factors: [],
        }}
        onChange={vi.fn()}
        findings={null}
        saved
      />
    );
    expect(screen.queryByText("الدرجة الكاملة تساوي مجموع أعلى النقاط في آخر حفظ.")).toBeNull();
    expect(screen.getByText("لم تصل نتيجة فحص الدرجة الكاملة بعد.")).toBeTruthy();
  });
});

describe("بطاقة الحكم البشري في مساحة الباحث", () => {
  it("قراءة نمط الشروط بالتسمية المشتركة للعرض، بلا «مستوفٍ» ولا رمز خام، وتغيب لنسخة بلا نمط", () => {
    renderPanel(overviewWith());
    // «غير مكتمل» بدل «بيانات ناقصة» (المسرد المعتمد).
    expect(screen.getByTestId("pattern-result").textContent).toContain("غير مكتمل");
    expect(screen.getByTestId("pattern-result").textContent).not.toMatch(/incomplete|needs_review/);
    cleanup();
    renderPanel(
      overviewWith({
        conditions: {
          evaluationId: 5,
          outcomes: [outcome()],
          summary: {
            controls: [],
            groups: [],
            patternResult: null,
            yesCount: 0,
            noCount: 0,
            unknownCount: 1,
          },
        },
      })
    );
    expect(screen.queryByTestId("pattern-result")).toBeNull();
  });

  it("مبرر الحكم الساري نص كتبه الباحث يُعرض كما كُتب ولو بحروف لاتينية، معزولًا الاتجاه داخل bdi", () => {
    const rationale = "كشف المحفظة الرقمية يثبت أن الدخل لا يكفي، ورقم العقد LN-2291 مطابق.";
    const current = {
      id: 61,
      judgmentKey: "debts.condition.means",
      scope: "household",
      result: "satisfied" as const,
      rationale,
      evidenceIds: [],
      recordedAt: "2026-10-01T10:00:00Z",
      supersedesJudgmentId: null,
      superseded: false,
      current: true,
    };
    renderPanel(overviewWith({ judgments: [current] }));
    const shown = within(screen.getByTestId("current-judgment")).getByText(rationale);
    expect(shown.tagName).toBe("BDI");
  });

  it("التفسير المعتمد قبل الدرج، والدرج يرسل judgmentKey من الناتج وscope = subject بلا scopeRefId", async () => {
    const current = {
      id: 60,
      judgmentKey: "debts.condition.means",
      scope: "household",
      result: "unknown" as const,
      rationale: "لا دليل بعد على مدخرات الأسرة في هذا الطلب.",
      evidenceIds: [],
      recordedAt: "2026-10-01T10:00:00Z",
      supersedesJudgmentId: null,
      superseded: false,
      current: true,
    };
    renderPanel(overviewWith({ judgments: [current] }));
    const card = screen.getByTestId("judgment-card-debts.condition.means");
    const interpretation = within(card).getByTestId("approved-interpretation");
    expect(interpretation.textContent).toContain(guidanceSource.institutionalInterpretation);
    expect(interpretation.textContent).toContain(guidanceSource.originalText);
    const button = within(card).getByRole("button", { name: /صحّح الحكم/ });
    expect(
      interpretation.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "نتيجة الحكم" })).toBeNull();
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "متحقق" }));
    fireEvent.change(within(dialog).getByLabelText("مبرر الحكم"), {
      target: { value: "الباقي من الدخل بعد الإيجار أقل من مبلغ الحاجة." },
    });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /كشف الحساب البنكي/ }));
    expect(within(dialog).queryByRole("checkbox", { name: /خطاب لم يصل/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "سجّل الحكم المصحَّح" }));
    await waitFor(() => expect(calls.recordJudgment).toHaveBeenCalledTimes(1));
    const sent = calls.recordJudgment.mock.calls[0][0];
    expect(sent).toMatchObject({
      applicationId: 44,
      judgmentKey: "debts.condition.means",
      scope: "household",
      result: "satisfied",
      evidenceIds: [21],
      supersedesJudgmentId: 60,
    });
    expect(sent).not.toHaveProperty("scopeRefId");
    expect(typeof sent.idempotencyKey).toBe("string");
  });

  it("الدرج غائب لغير الحكم البشري، وغياب التفسير يدعو إلى التصعيد بزره", async () => {
    renderPanel(
      overviewWith({
        guidance: [],
        conditions: {
          evaluationId: 5,
          outcomes: [
            outcome(),
            outcome({
              id: "debts.condition.social_security",
              label: "الأسرة تتلقى معاشًا من الضمان الاجتماعي",
              evaluationKind: "fact_boolean",
              judgment: undefined,
              strength: "non_binding",
              truth: "false",
              evidence: "sufficient",
              effect: "inform",
            }),
          ],
          summary: null,
        },
      })
    );
    const fact = screen.getByTestId("judgment-card-debts.condition.social_security");
    expect(within(fact).queryByRole("button")).toBeNull();
    const human = screen.getByTestId("judgment-card-debts.condition.means");
    expect(within(human).getByTestId("no-interpretation").textContent).toContain(
      NO_INTERPRETATION_TEXT
    );
    fireEvent.click(within(human).getByRole("button", { name: /صعّد السؤال/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("السؤال"), { target: { value: "قصير" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "صعّد السؤال" }));
    expect(calls.escalateJudgment).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("السؤال"));
    fireEvent.change(within(dialog).getByLabelText("السؤال"), {
      target: { value: "هل يُحسب راتب الابن العامل من دخل الأسرة؟" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "صعّد السؤال" }));
    await waitFor(() =>
      expect(calls.escalateJudgment).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId: 44,
          judgmentKey: "debts.condition.means",
          questionAr: "هل يُحسب راتب الابن العامل من دخل الأسرة؟",
        })
      )
    );
  });

  it("الدليل إلزامي حين يشترطه الشرط إلا لـ«غير معروف»، والتركيز إلى أول خطأ", async () => {
    renderPanel(overviewWith());
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحكم/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "سجّل الحكم" }));
    expect(document.activeElement).toBe(within(dialog).getAllByRole("radio")[0]);
    fireEvent.click(within(dialog).getByRole("radio", { name: "غير متحقق" }));
    fireEvent.change(within(dialog).getByLabelText("مبرر الحكم"), {
      target: { value: "مدخرات الأسرة تكفي لتغطية الحاجة كاملة." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "سجّل الحكم" }));
    expect(calls.recordJudgment).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/هذا الشرط يشترط دليلًا/)).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("checkbox", { name: /كشف الحساب البنكي/ })
    );
    fireEvent.click(within(dialog).getByRole("radio", { name: "غير معروف" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "سجّل الحكم" }));
    await waitFor(() => expect(calls.recordJudgment).toHaveBeenCalledTimes(1));
    expect(calls.recordJudgment.mock.calls[0][0]).toMatchObject({
      result: "unknown",
      evidenceIds: [],
      scope: "household",
    });
  });

  it("«غير منطبق» غير «لا»، والطبقات الثلاث منفصلة، والتقويمان المختلفان، والعدّاد للعلم (control-effects)", () => {
    renderPanel(
      overviewWith({
        conditions: {
          evaluationId: 5,
          outcomes: [
            outcome({
              id: "renovation.condition.owned_home",
              label: "المسكن ملك للأسرة وتسكنه طوال السنة",
              evaluationKind: "fact_boolean",
              judgment: undefined,
              applicability: "not_applicable",
              truth: "unknown",
              evidence: "not_required",
              effect: "none",
            }),
            outcome({
              id: "debts.condition.no_new_debt",
              label: "لم تقترض الأسرة مبلغًا جديدًا في الأشهر الستة الماضية",
              evaluationKind: "fact_boolean",
              judgment: undefined,
              applicability: "applicable",
              truth: "false",
              evidence: "sufficient",
              effect: "refer",
            }),
            outcome({
              id: "debts.condition.standing.age",
              label: "مضت سنة على الأقل على الدين",
              evaluationKind: "date_compare",
              judgment: undefined,
              truth: "unknown",
              effect: "decision_required",
              decisionCode: "age-calendar",
              calendar: { gregorian: false, hijri: true },
            }),
          ],
          summary: {
            controls: [control()],
            groups: [],
            patternResult: "needs_review",
            yesCount: 0,
            noCount: 1,
            unknownCount: 2,
          },
        },
      })
    );
    const notApplicable = screen.getByTestId("judgment-card-renovation.condition.owned_home");
    expect(within(notApplicable).getByTestId("applicability").textContent).toBe("غير منطبق");
    expect(within(notApplicable).getByTestId("truth").textContent).not.toContain("غير متحقق");
    expect(notApplicable.textContent).toContain("«غير منطبق» ليس «لا»");
    const no = screen.getByTestId("judgment-card-debts.condition.no_new_debt");
    expect(within(no).getByTestId("applicability").textContent).toBe("منطبق");
    expect(within(no).getByTestId("truth").textContent).toBe("غير متحقق");
    expect(within(no).getByTestId("evidence-sufficiency").textContent).toBe("الدليل كافٍ");
    expect(decisionTitleAr("age-calendar")).toBe("حساب العمر بالهجري أو الميلادي");
    expect(screen.getByTestId("calendar-disagreement").textContent).toBe(
      `ميلاديًا: لا، هجريًا: نعم، قرار مطلوب «${decisionTitleAr("age-calendar")}»`
    );
    expect(screen.getByTestId("yes-count").textContent).toContain(YES_COUNT_NOTE);
    expect(
      within(screen.getByTestId("judgment-card-debts.control.luxury")).getByTestId(
        "direction-badge"
      ).textContent
    ).toBe("أثره على الطلب: يضعف الطلب");
  });

  it("الإجراءات المعطلة تُظهر سببها، والجوال 360px بلا مصادر تمرير أفقي وأهداف 44px", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    const { container } = render(
      <ConditionsPanel
        overview={overviewWith()}
        applicationId={44}
        canRecord={false}
        blockedReason="عرض فقط: سبب المنع للاختبار."
        onDone={vi.fn()}
      />
    );
    const button = screen.getByRole("button", { name: /سجّل الحكم/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "عرض فقط: سبب المنع للاختبار."
    );
    expect(horizontalOverflowRisks(container)).toEqual([]);
    expect(smallTargets(container)).toEqual([]);
  });
});

describe("مساحة الباحث: تركيب البطاقات وتنبيه إعادة التحقق", () => {
  beforeEach(() => window.history.replaceState({}, "", "/casework?applicationId=44"));
  afterEach(() => window.history.replaceState({}, "", "/"));
  const base = {
    scope: "casework",
    application: {
      id: 44,
      referenceCode: "مرجع طلب مسجل",
      applicantUserId: 100,
      submittedByUserId: null,
      selectedPolicyVersionId: 9,
    },
    facts: [],
    documents: [],
    verificationAttempts: [],
  };

  it("بطاقة لكل ناتج، وتنبيه واضح لمهمة إعادة تحقق مفتوحة حاجبة، ولا تنبيه للمكتملة أو غير الحاجبة", () => {
    auth.user = researcher;
    const overview = overviewWith();
    calls.overview = {
      ...base,
      ...overview,
      tasks: [
        {
          id: 3,
          taskType: "reverification",
          status: "open",
          blocksDecision: 1,
          title: "إعادة تحقق دوري",
          priority: "high",
        },
      ],
    };
    render(<CaseworkWorkspace />);
    expect(screen.getByTestId("conditions-panel")).toBeTruthy();
    expect(screen.getByTestId("judgment-card-debts.condition.means")).toBeTruthy();
    expect(screen.getByTestId("judgment-card-debts.control.luxury")).toBeTruthy();
    const notice = screen.getByTestId("casework-reverification-notice");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("تحجب القرار البديل");
    expect((screen.getByRole("button", { name: /سجّل الحكم/ }) as HTMLButtonElement).disabled).toBe(
      false
    );
    cleanup();
    calls.overview = {
      ...base,
      ...overview,
      tasks: [
        {
          id: 3,
          taskType: "reverification",
          status: "completed",
          blocksDecision: 1,
          title: "إعادة تحقق دوري",
          priority: "high",
        },
        {
          id: 4,
          taskType: "reverification",
          status: "open",
          blocksDecision: 0,
          title: "مهمة غير ملزمة",
          priority: "normal",
        },
      ],
    };
    render(<CaseworkWorkspace />);
    expect(screen.queryByTestId("casework-reverification-notice")).toBeNull();
  });

  it("صاحب الطلب يرى البطاقات معطلة بسببها، ونطاق اللجنة بلا بطاقات", () => {
    auth.user = { ...researcher, id: 100 };
    calls.overview = { ...base, ...overviewWith(), tasks: [] };
    render(<CaseworkWorkspace />);
    const button = screen.getByRole("button", { name: /سجّل الحكم/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(
      document.getElementById(button.getAttribute("aria-describedby")!)?.textContent
    ).toContain("لا يسجّل صاحب الطلب");
    cleanup();
    auth.user = { id: 9, name: "رئيس", role: "staff", roles: ["committee_chair"] };
    calls.overview = {
      scope: "committee",
      application: { id: 44, referenceCode: "مرجع طلب مسجل" },
      facts: [],
      evidence: [],
      tasks: [],
      documents: [],
      verificationAttempts: [],
    };
    render(<CaseworkWorkspace />);
    expect(screen.queryByTestId("conditions-panel")).toBeNull();
  });

  it("مهمة التصعيد بلا «بدء المهمة» ولا «إكمال وتوثيق»، ويُشرح أن جواب مسؤول السياسة يغلقها", () => {
    auth.user = researcher;
    calls.updateTask.mockClear();
    calls.overview = {
      ...base,
      ...overviewWith(),
      evidence: [],
      tasks: [
        {
          id: 5,
          taskType: "escalation",
          status: "open",
          blocksDecision: 1,
          title: "تصعيد: إثبات الدين",
          priority: "high",
        },
        {
          id: 6,
          taskType: "escalation",
          status: "in_progress",
          blocksDecision: 1,
          title: "تصعيد: قدرة الأسرة",
          priority: "high",
        },
      ],
    };
    render(<CaseworkWorkspace />);
    expect(screen.queryByRole("button", { name: "بدء المهمة" })).toBeNull();
    expect(screen.queryByRole("button", { name: "إكمال وتوثيق" })).toBeNull();
    expect(screen.getByTestId("task-escalation-note-5").textContent).toContain(
      "يغلقها جواب مسؤول السياسة"
    );
    expect(screen.getByTestId("task-escalation-note-6").textContent).toContain(
      "يغلقها جواب مسؤول السياسة"
    );
    expect(calls.updateTask).not.toHaveBeenCalled();
  });

  it("مهمة إعادة التحقق تُغلق بنتيجة موثقة من TASK_OUTCOMES، و«تعذّر تنفيذها» بسبب لا يقل عن 10 أحرف", async () => {
    auth.user = researcher;
    calls.updateTask.mockClear();
    calls.overview = {
      ...base,
      ...overviewWith(),
      evidence: [],
      tasks: [
        {
          id: 3,
          taskType: "reverification",
          status: "in_progress",
          blocksDecision: 1,
          title: "إعادة تحقق دوري",
          priority: "high",
        },
      ],
    };
    const { container } = render(<CaseworkWorkspace />);
    expect(screen.getByTestId("casework-reverification-notice").textContent).toContain(
      "بنتيجة موثقة"
    );
    const close = () => fireEvent.click(screen.getByRole("button", { name: "إكمال وتوثيق" }));
    fireEvent.change(screen.getByPlaceholderText("وثق ما انتهيت إليه"), {
      target: { value: "راجعت الدخل الحالي مع المتقدم." },
    });
    close();
    const outcome = screen.getByLabelText("نتيجة إعادة التحقق") as HTMLSelectElement;
    expect(document.getElementById(outcome.getAttribute("aria-describedby")!)?.textContent).toMatch(
      /اختر نتيجة إعادة التحقق قبل إغلاق المهمة/
    );
    expect(outcome.getAttribute("aria-invalid")).toBe("true");
    expect(calls.updateTask).not.toHaveBeenCalled();
    expect(Array.from(outcome.options).map(option => option.value)).toEqual([
      "",
      "done",
      "not_possible",
      "not_needed",
    ]);
    fireEvent.change(outcome, { target: { value: "not_possible" } });
    fireEvent.change(screen.getByLabelText("سبب تعذّر التنفيذ"), { target: { value: "قصير" } });
    close();
    expect(screen.getByText(/اكتب سبب تعذّر التنفيذ في 10 أحرف على الأقل/)).toBeTruthy();
    expect(calls.updateTask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("سبب تعذّر التنفيذ"), {
      target: { value: "تعذر الوصول إلى المتقدم بعد ثلاث محاولات." },
    });
    close();
    await waitFor(() => expect(calls.updateTask).toHaveBeenCalledTimes(1));
    expect(calls.updateTask.mock.calls[0][0]).toEqual({
      taskId: 3,
      status: "completed",
      resultNote: "راجعت الدخل الحالي مع المتقدم.",
      outcome: "not_possible",
      notPossibleReason: "تعذر الوصول إلى المتقدم بعد ثلاث محاولات.",
      idempotencyKey: expect.any(String),
    });
    expect(smallTargets(container)).toEqual([]);
  });

  it("مهمة دراسة عادية تُبدأ وتُغلق بلا نتيجة إلزامية، ويُطلب توثيق ما انتُهي إليه قبل الإرسال", async () => {
    auth.user = researcher;
    calls.updateTask.mockClear();
    calls.overview = {
      ...base,
      ...overviewWith(),
      evidence: [],
      tasks: [
        {
          id: 8,
          taskType: "verify_fact",
          status: "open",
          blocksDecision: 1,
          title: "تحقق من الدخل",
          priority: "normal",
        },
        {
          id: 9,
          taskType: "verify_fact",
          status: "in_progress",
          blocksDecision: 1,
          title: "تحقق من السكن",
          priority: "normal",
        },
      ],
    };
    render(<CaseworkWorkspace />);
    fireEvent.click(screen.getByRole("button", { name: "بدء المهمة" }));
    await waitFor(() =>
      expect(calls.updateTask).toHaveBeenCalledWith({
        taskId: 8,
        status: "in_progress",
        idempotencyKey: expect.any(String),
      })
    );
    expect(screen.queryByLabelText("نتيجة إعادة التحقق")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "إكمال وتوثيق" }));
    expect(screen.getByText("وثّق ما انتهيت إليه قبل إكمال المهمة.")).toBeTruthy();
    expect(calls.updateTask).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByPlaceholderText("وثق ما انتهيت إليه"), {
      target: { value: "طابق الدخل كشف الحساب." },
    });
    fireEvent.click(screen.getByRole("button", { name: "إكمال وتوثيق" }));
    await waitFor(() =>
      expect(calls.updateTask).toHaveBeenLastCalledWith({
        taskId: 9,
        status: "completed",
        resultNote: "طابق الدخل كشف الحساب.",
        idempotencyKey: expect.any(String),
      })
    );
  });

  it("ضغطتان متتاليتان على «بدء المهمة» قبل رد الأولى ترسلان طلبًا واحدًا", async () => {
    auth.user = researcher;
    calls.updateTask.mockClear();
    let finish: (value: unknown) => void = () => undefined;
    calls.updateTask.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    calls.overview = {
      ...base,
      ...overviewWith(),
      evidence: [],
      tasks: [
        {
          id: 8,
          taskType: "verify_fact",
          status: "open",
          blocksDecision: 1,
          title: "تحقق من الدخل",
          priority: "normal",
        },
      ],
    };
    render(<CaseworkWorkspace />);
    const start = screen.getByRole("button", { name: "بدء المهمة" });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(calls.updateTask).toHaveBeenCalledTimes(1);
    finish({ success: true });
    await waitFor(() => expect(calls.updateTask).toHaveBeenCalledTimes(1));
  });
});

describe("تصعيدات الأحكام لمسؤول السياسة (/admin/escalations)", () => {
  const openItem = {
    taskId: 77,
    judgmentKey: "debts.condition.means",
    conditionLabel: "لا تستطيع الأسرة تغطية الحاجة من دخلها ومدخراتها",
    sourceKey: "tpl.common.cond.means",
    guidanceSourceKey: "tpl.common.cond.means",
    questionAr: "هل يُحسب راتب الابن العامل من دخل الأسرة؟",
    supportTypeName: "سداد الديون",
    policyVersionId: 9,
    versionNumber: 2,
    sourceTitle: "قدرة الأسرة: لا تستطيع الأسرة تغطية الحاجة من دخلها ومدخراتها.",
    guidanceSourceTitle: "قدرة الأسرة: لا تستطيع الأسرة تغطية الحاجة من دخلها ومدخراتها.",
    createdAt: "2026-10-05T09:00:00Z",
    status: "open",
    answerAr: null,
    answeredAt: null,
  };
  const answeredItem = {
    ...openItem,
    taskId: 70,
    status: "answered",
    answerAr: "يُحسب ما يدفعه الابن للأسرة بحسب كشف الحساب لا راتبه كاملًا.",
    answeredAt: "2026-10-06T09:00:00Z",
  };

  it("تبويبان بالحالة، وجواب بدرج بعداد 20 حرفًا، وبلا أي بيانات طلب", async () => {
    auth.user = policyOfficer;
    calls.escalations = { open: [openItem], answered: [answeredItem] };
    render(<JudgmentEscalations />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent?.replace(/\s*\(.*\)$/, ""))).toEqual([
      "بانتظار الجواب",
      "مُجابة",
    ]);
    expect(calls.escalationsInputs.at(-1)).toEqual({ status: "open" });
    const card = screen.getByTestId("escalation-77");
    expect(card.textContent).toContain(openItem.questionAr);
    expect(card.textContent).toContain("سداد الديون");
    // المصدر باسمه ورقم النسخة، والمفتاح الداخلي W:… ومعرّف قاعدة البيانات لا يظهران لغير المدقق.
    expect(card.textContent).toContain("مصدر الشرط: قدرة الأسرة: لا تستطيع الأسرة");
    expect(card.textContent).toContain("النسخة 2");
    expect(card.textContent).not.toContain("tpl.common.cond.means");
    expect(card.textContent).not.toContain("نسخة السياسة");
    // لا مرجع طلب ولا معرّفه ولا اسم متقدم في الصفحة.
    const page = document.body.textContent ?? "";
    for (const forbidden of ["مرجع طلب", "رقم الطلب", "المتقدم:", "applicationId"])
      expect(page).not.toContain(forbidden);
    fireEvent.click(within(card).getByRole("button", { name: "أجب عن التصعيد" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("الجواب"), { target: { value: "قصير" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "أرسل الجواب" }));
    expect(calls.answerEscalation).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("الجواب"));
    fireEvent.change(within(dialog).getByLabelText("الجواب"), {
      target: { value: "يُحسب ما يدفعه الابن للأسرة بحسب كشف الحساب لا راتبه كاملًا." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "أرسل الجواب" }));
    await waitFor(() => expect(calls.answerEscalation).toHaveBeenCalledTimes(1));
    const sent = calls.answerEscalation.mock.calls[0][0];
    expect(Object.keys(sent).sort()).toEqual(["answerAr", "idempotencyKey", "taskId"]);
    expect(sent.taskId).toBe(77);
    fireEvent.click(screen.getByRole("tab", { name: /مُجابة/ }));
    expect(calls.escalationsInputs.at(-1)).toEqual({ status: "answered" });
    expect(screen.getByTestId("escalation-70").textContent).toContain(answeredItem.answerAr);
    expect(within(screen.getByTestId("escalation-70")).queryByRole("button")).toBeNull();
  });

  it("الصفحة لمسؤول السياسة وحده، والجوال 360px بلا مصادر تمرير أفقي وأهداف 44px", () => {
    auth.user = researcher;
    render(<JudgmentEscalations />);
    expect(screen.getByRole("alert").textContent).toContain("لا تملك صلاحية الإجابة عن التصعيدات");
    expect(calls.escalationsInputs).toEqual([]);
    cleanup();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    auth.user = policyOfficer;
    calls.escalations = { open: [openItem], answered: [] };
    render(<JudgmentEscalations />);
    const list = screen.getByRole("tabpanel").parentElement!;
    expect(horizontalOverflowRisks(list)).toEqual([]);
    expect(smallTargets(list)).toEqual([]);
  });
});
