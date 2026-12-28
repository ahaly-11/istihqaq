/**
 * قائمة التحقق الورقية لشروط الباحث وضوابطه، واختبارات فتح بطاقات المنشئ تلقائيًا عند التنبيه.
 *  - صف لكل شرط بجوابه نعم/لا/غير معروف/لا ينطبق (لا ≠ لا ينطبق، وغير المحسوم ≠ لا)، والتفاصيل عند اللمس، وعدّاد وملخص للجنة.
 *  - الجواب يطابق عدّ الخادم (evaluate.ts)، وغير الملزم يظهر بقوته ولا يُعد منعًا.
 *  - ConditionsBuilder: البطاقات مطوية افتراضيًا، وتُفتح وحدها حين يظهر فيها تنبيه ولا تُطوى وحدها حين يُصحَّح، وتبقى غيرها مطوية.
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 7, name: "باحث", role: "staff", roles: ["researcher"] },
    loading: false,
    isAuthenticated: true,
    logout: vi.fn(),
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    casework: {
      recordJudgment: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      escalateJudgment: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
    },
  },
}));
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

import ConditionsBuilder, {
  conditionsDraftFrom,
  type ConditionsDraft,
} from "@/components/ConditionsBuilder";
import {
  ConditionsPanel,
  ROW_ANSWER_LABELS_AR,
  checklistSummaryOf,
  committeeSummaryLines,
  rowAnswerOf,
  type ConditionsOverview,
} from "@/components/JudgmentCard";
import type { ConditionOutcomeV2, ControlOutcomeV2 } from "@shared/rules/conditionsV2";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";

afterEach(() => cleanup());

const condition = (
  id: string,
  label: string,
  overrides: Partial<ConditionOutcomeV2> = {}
): ConditionOutcomeV2 => ({
  id,
  label,
  sourceKey: "tpl.test.1",
  subject: "application",
  evaluationKind: "fact_boolean",
  strength: "mandatory",
  applicability: "applicable",
  truth: "true",
  evidence: "sufficient",
  effect: "none",
  explanationAr: "قراءة من بيانات الطلب.",
  ...overrides,
});
const control = (
  id: string,
  label: string,
  overrides: Partial<ControlOutcomeV2> = {}
): ControlOutcomeV2 => ({
  id,
  label,
  sourceKey: "tpl.test.2",
  subject: "application",
  evaluationKind: "fact_boolean",
  strength: "if_possible",
  applicability: "applicable",
  truth: "true",
  evidence: "sufficient",
  direction: "supporting",
  explanationAr: "قراءة.",
  ...overrides,
});
const human = condition("h", "أن يكون الدين بلا جدولة مع الدائن", {
  evaluationKind: "human_judgment",
  judgment: { judgmentKey: "h", requiresEvidence: true, guidanceSourceKey: "tpl.test.9" },
  truth: "unknown",
  evidence: "insufficient",
  effect: "request_evidence",
});

const outcomes = [
  condition("c1", "أن يكون سعودي الجنسية"),
  condition("c2", "ألا يزيد الدخل عن الحد", { truth: "false", effect: "block" }),
  condition("c3", "أن تتلقى الأسرة معاشًا من الضمان", {
    strength: "non_binding",
    truth: "false",
    effect: "inform",
  }),
  condition("c4", "أن يكون المنزل ملكًا له", {
    applicability: "not_applicable",
    truth: "unknown",
    evidence: "not_required",
  }),
  condition("c5", "ألا يكون عاطلًا بلا مبرر", {
    truth: "partial",
    partialMeaning: "ثبت جزء من المدة",
  }),
  condition("c6", "أن يكون الدخل موثقًا", { truth: "unverifiable", evidence: "insufficient" }),
  human,
];
const controls = [
  control("k1", "ألا يُصرف المبلغ في كماليات"),
  control("k2", "أولوية للأرملة", { truth: "false" }),
];
const serverCounts = (list: Array<ConditionOutcomeV2 | ControlOutcomeV2>) => {
  const counted = list.filter(item => item.applicability !== "not_applicable");
  const yes = counted.filter(
    item => item.applicability === "applicable" && item.truth === "true"
  ).length;
  const no = counted.filter(
    item => item.applicability === "applicable" && item.truth === "false"
  ).length;
  return { yes, no, unknown: counted.length - yes - no };
};
const overview = (
  list = outcomes,
  ctl = controls,
  extra: Partial<ConditionsOverview> = {}
): ConditionsOverview => {
  const counts = serverCounts([...list, ...ctl]);
  return {
    conditions: {
      evaluationId: 3,
      outcomes: list,
      summary: {
        controls: ctl,
        groups: [],
        patternResult: "incomplete",
        yesCount: counts.yes,
        noCount: counts.no,
        unknownCount: counts.unknown,
      },
    },
    judgments: [],
    escalations: [],
    guidance: [],
    evidence: [],
    ...extra,
  };
};
const renderPanel = (data = overview(), canRecord = true) =>
  render(
    <ConditionsPanel overview={data} applicationId={44} canRecord={canRecord} onDone={vi.fn()} />
  );

describe("جواب الصف (دالة نقية)", () => {
  it("لا ≠ لا ينطبق، وغير المحسوم (مجهول أو جزئي أو متعذر التحقق أو مجهول الانطباق) غير معروف لا «لا»", () => {
    expect(rowAnswerOf({ applicability: "applicable", truth: "true" })).toBe("yes");
    expect(rowAnswerOf({ applicability: "applicable", truth: "false" })).toBe("no");
    expect(rowAnswerOf({ applicability: "not_applicable", truth: "false" })).toBe("not_applicable");
    for (const truth of ["unknown", "partial", "unverifiable"] as const)
      expect(rowAnswerOf({ applicability: "applicable", truth })).toBe("unknown");
    expect(rowAnswerOf({ applicability: "unknown", truth: "true" })).toBe("unknown");
    expect(new Set(Object.values(ROW_ANSWER_LABELS_AR)).size).toBe(4);
    expect(ROW_ANSWER_LABELS_AR.no).not.toBe(ROW_ANSWER_LABELS_AR.not_applicable);
  });

  it("العدّ يطابق عدّ الخادم، وغير المنطبق خارجه", () => {
    const all = [...outcomes, ...controls];
    const summary = checklistSummaryOf(all);
    expect({ yes: summary.yes, no: summary.no, unknown: summary.unknown }).toEqual(
      serverCounts(all)
    );
    expect(summary.notApplicable).toBe(1);
  });

  it("ملخص اللجنة: الملزم غير المتحقق وغير المحسوم بأسمائهما، وغير الملزم للعلم وحده", () => {
    const summary = checklistSummaryOf([...outcomes, ...controls]);
    expect(summary.mandatoryNotMet).toEqual(["ألا يزيد الدخل عن الحد"]);
    expect(summary.mandatoryUnknown).toEqual([
      "ألا يكون عاطلًا بلا مبرر",
      "أن يكون الدخل موثقًا",
      "أن يكون الدين بلا جدولة مع الدائن",
    ]);
    expect(summary.nonBindingNotMet).toEqual(["أن تتلقى الأسرة معاشًا من الضمان"]);
    const lines = committeeSummaryLines(summary).join("\n");
    expect(lines).toContain("ملزم لم يتحقق: «ألا يزيد الدخل عن الحد»");
    expect(lines).toContain("غير ملزم ولم يتحقق (للعلم): «أن تتلقى الأسرة معاشًا من الضمان»");
    expect(lines).toContain("لا ينطبق 1");
    // كل ملزم متحقق: السطر يقول ذلك صراحةً ولا يسكت.
    expect(committeeSummaryLines(checklistSummaryOf([condition("a", "شرط")])).join("\n")).toContain(
      "لا شرط ملزم ظاهر عدم تحققه"
    );
  });
});

describe("ملخص اللجنة يراعي مجموعات البدائل", () => {
  const REASSURANCE = "لا شرط ملزم ظاهر عدم تحققه";
  const group = (result: "true" | "false" | "unknown") =>
    [
      {
        id: "health.alternatives",
        mode: "any",
        result,
        applicableMembers: ["health.condition.not_insured", "health.condition.late_appointment"],
        emptyPolicyApplied: null,
        explanationAr: "بدائل",
      },
    ] as never;
  const alt = (id: string, label: string, truth: "true" | "false") =>
    condition(id, label, { strength: "unspecified", truth });
  it("بديل «لا» وبديله «نعم» والمجموعة متحققة: لا يُحال للجنة وتظهر الطمأنة", () => {
    const lines = committeeSummaryLines(
      checklistSummaryOf(
        [
          alt("health.condition.not_insured", "لا يغطيه التأمين", "false"),
          alt("health.condition.late_appointment", "الموعد الحكومي متأخر", "true"),
        ],
        group("true")
      )
    ).join("\n");
    expect(lines).not.toMatch(/تُحال للجنة[^\n]*لم تتحقق/);
    expect(lines).toContain("بديل لم يتحقق ضمن مجموعة متحققة: «لا يغطيه التأمين»");
    expect(lines).toContain(REASSURANCE);
  });
  it("البديلان «لا» والمجموعة غير متحققة: يبقى البديل في «تُحال للجنة … لم تتحقق»", () => {
    const lines = committeeSummaryLines(
      checklistSummaryOf(
        [
          alt("health.condition.not_insured", "لا يغطيه التأمين", "false"),
          alt("health.condition.late_appointment", "الموعد الحكومي متأخر", "false"),
        ],
        group("false")
      )
    ).join("\n");
    expect(lines).toMatch(/تُحال للجنة[^\n]*لم تتحقق[^\n]*لا يغطيه التأمين/);
    expect(lines).not.toContain(REASSURANCE);
  });
  it("عضو ملزم «لا» في مجموعة «أيٌّ من» متحققة لا يظهر تحت «ملزم لم يتحقق»", () => {
    const lines = committeeSummaryLines(
      checklistSummaryOf(
        [
          condition("health.condition.not_insured", "بديل ملزم", { truth: "false" }),
          condition("health.condition.late_appointment", "بديل آخر"),
        ],
        group("true")
      )
    ).join("\n");
    expect(lines).not.toContain("ملزم لم يتحقق");
    expect(lines).toContain(REASSURANCE);
  });
  it("كل أعضاء المجموعة «لا ينطبق» وطُبّقت سياسة المجموعة الفارغة (غير مستوفٍ): يظهر سطرها ولا تظهر الطمأنة", () => {
    const emptyGroup = [
      {
        id: "health.alternatives",
        mode: "any",
        result: "ineligible",
        applicableMembers: [],
        emptyPolicyApplied: "ineligible",
        explanationAr: "لم ينطبق أي عضو",
      },
    ] as never;
    const members = [
      condition("health.condition.not_insured", "لا يغطيه التأمين", {
        applicability: "not_applicable",
        truth: "unknown",
      }),
      condition("health.condition.late_appointment", "الموعد الحكومي متأخر", {
        applicability: "not_applicable",
        truth: "unknown",
      }),
    ];
    const summary = checklistSummaryOf(members, emptyGroup);
    expect(summary.emptyGroups).toEqual(["ineligible"]);
    const lines = committeeSummaryLines(summary).join("\n");
    expect(lines).toContain("مجموعة بدائل لم ينطبق أي من أعضائها: غير مستوفٍ");
    expect(lines).not.toContain("لا شرط ملزم ظاهر عدم تحققه.");
  });
});

// اسم مجموعة البدائل كما سمّته المؤسسة يظهر للباحث بدل نص عام، ولا يظهر معرّفها.
describe("اسم مجموعة البدائل عند الباحث", () => {
  const withGroups = (groups: unknown[]) => {
    const data = overview();
    return {
      ...data,
      conditions: {
        ...data.conditions,
        summary: { ...data.conditions.summary!, groups: groups as never },
      },
    };
  };
  it("يظهر اسم المجموعة القادم من إصدار السياسة فوق نوعها ونتيجتها", () => {
    renderPanel(
      withGroups([
        {
          id: "health.alternatives",
          label: "أسباب تعذّر العلاج",
          mode: "any",
          result: "true",
          applicableMembers: ["c1"],
          emptyPolicyApplied: null,
          explanationAr: "المجموعة متحققة.",
        },
      ])
    );
    const card = screen.getByTestId("condition-group");
    expect(within(card).getByTestId("condition-group-label").textContent).toBe("أسباب تعذّر العلاج");
    expect(card.textContent).toContain("أحدها");
    expect(card.textContent).not.toContain("health.alternatives");
  });
  it("مجموعة بلا اسم: نص عربي واضح لا معرّفها", () => {
    renderPanel(
      withGroups([
        {
          id: "health.alternatives",
          mode: "all",
          result: "unknown",
          applicableMembers: ["c1"],
          emptyPolicyApplied: null,
          explanationAr: "غير محسومة.",
        },
      ])
    );
    expect(screen.getByTestId("condition-group-label").textContent).toBe("مجموعة بدائل بلا اسم");
    expect(screen.getByTestId("condition-group").textContent).not.toContain("health.alternatives");
  });
});

describe("ملخص اللجنة لا يُسكت عن غير الملزم وغير المحدد القوة", () => {
  const REASSURANCE = "لا شرط ملزم ظاهر عدم تحققه";
  it("شرط قوته «غير محدد» جوابه «لا»: يُسمّى كمُحال للجنة بلا وصفه «غير ملزم»، ولا تظهر الطمأنة", () => {
    const lines = committeeSummaryLines(
      checklistSummaryOf([
        condition("u", "أن يكون الدخل مستقرًا", { strength: "unspecified", truth: "false" }),
      ])
    ).join("\n");
    expect(lines).toContain("«أن يكون الدخل مستقرًا»");
    expect(lines).toContain("تُحال للجنة");
    expect(lines).not.toContain(REASSURANCE);
    expect(lines).not.toMatch(/غير ملزم ولم يتحقق[^\n]*أن يكون الدخل مستقرًا/);
    renderPanel(
      overview(
        [condition("u", "أن يكون الدخل مستقرًا", { strength: "unspecified", truth: "false" })],
        []
      )
    );
    const committee = screen.getByTestId("committee-summary").textContent ?? "";
    expect(committee).toContain("أن يكون الدخل مستقرًا");
    expect(committee).not.toContain(REASSURANCE);
  });
  it("شرط ملزم غير معروف: يُسمّى في الملخص ولا تظهر الطمأنة", () => {
    renderPanel(
      overview(
        [
          condition("m", "أن يكون مقيمًا في المدينة", {
            truth: "unknown",
            evidence: "insufficient",
          }),
        ],
        []
      )
    );
    const committee = screen.getByTestId("committee-summary").textContent ?? "";
    expect(committee).toContain("أن يكون مقيمًا في المدينة");
    expect(committee).not.toContain(REASSURANCE);
  });
  it("يفضل وإذا أمكن ويمكن: كلٌّ بقوته حين لا يتحقق أو يُجهل", () => {
    const lines = committeeSummaryLines(
      checklistSummaryOf([
        condition("p", "شرط مفضل", { strength: "preferred", truth: "false" }),
        condition("q", "شرط إن أمكن", { strength: "if_possible", truth: "unknown" }),
        condition("r", "شرط مباح", { strength: "permissive", truth: "false" }),
      ])
    ).join("\n");
    for (const label of ["شرط مفضل", "شرط إن أمكن", "شرط مباح"])
      expect(lines).toContain(`«${label} (`);
    expect(lines).toContain("يفضل");
    expect(lines).toContain("إذا أمكن");
    expect(lines).not.toContain(REASSURANCE);
  });
  it("غير الملزم الذي لم يتحقق لا يمنع الطمأنة وحده", () => {
    expect(
      committeeSummaryLines(
        checklistSummaryOf([condition("n", "شرط", { strength: "non_binding", truth: "false" })])
      ).join("\n")
    ).toContain(REASSURANCE);
  });
  it("الضوابط لا تدخل في «ملزم لم يتحقق»: ضابط معاكس ملزم كاذب لا يُدرج", () => {
    renderPanel(
      overview(
        [condition("a", "شرط سليم")],
        [
          control("k", "ضابط معاكس", {
            strength: "mandatory",
            direction: "opposing",
            truth: "false",
          }),
        ]
      )
    );
    const committee = screen.getByTestId("committee-summary").textContent ?? "";
    expect(committee).not.toContain("ملزم لم يتحقق");
    expect(committee).not.toContain("ضابط معاكس");
    expect(committee).toContain(REASSURANCE);
  });
});

describe("قائمة التحقق في مساحة الباحث (390px)", () => {
  it("صف واحد لكل شرط وضابط بجوابه، وغير المنطبق «لا ينطبق» لا «لا»", () => {
    renderPanel();
    const answers = (id: string) =>
      within(screen.getByTestId(`judgment-card-${id}`)).getByTestId("row-answer").textContent;
    expect(answers("c1")).toBe("نعم");
    expect(answers("c2")).toBe("لا");
    expect(answers("c4")).toBe("لا ينطبق");
    expect(answers("c5")).toBe("غير معروف");
    expect(answers("c6")).toBe("غير معروف");
    expect(answers("h")).toBe("غير معروف");
    expect(answers("k1")).toBe("نعم");
    expect(answers("k2")).toBe("لا");
    expect(screen.getAllByTestId("row-answer")).toHaveLength(outcomes.length + controls.length);
    expect(
      within(screen.getByTestId("conditions-checklist")).getAllByTestId("row-answer")
    ).toHaveLength(outcomes.length);
    expect(
      within(screen.getByTestId("controls-checklist")).getAllByTestId("row-answer")
    ).toHaveLength(controls.length);
  });

  it("الجزئي والمتعذر يُسمّيان في الصف ولا يصيران «لا»", () => {
    renderPanel();
    expect(screen.getByTestId("judgment-card-c5").querySelector("summary")?.textContent).toContain(
      "متحقق جزئيًا"
    );
    expect(screen.getByTestId("judgment-card-c6").querySelector("summary")?.textContent).toContain(
      "متعذر التحقق"
    );
  });

  it("غير الملزم يُعلَّم بقوته في الصف، والملزم بقوته", () => {
    renderPanel();
    expect(
      within(screen.getByTestId("judgment-card-c3")).getByTestId("row-strength").textContent
    ).toBe("غير ملزم");
    expect(
      within(screen.getByTestId("judgment-card-c1")).getByTestId("row-strength").textContent
    ).toBe("ملزم");
  });

  it("العدّاد والملخص للجنة في أعلى القائمة، وعدّاد «نعم» للعلم لا يقرر", () => {
    renderPanel();
    const counts = serverCounts([...outcomes, ...controls]);
    expect(screen.getByTestId("yes-count").textContent).toContain(`نعم: ${counts.yes}`);
    expect(screen.getByTestId("yes-count").textContent).toContain("للعلم فقط");
    const committee = screen.getByTestId("committee-summary").textContent ?? "";
    expect(committee).toContain("ملزم لم يتحقق: «ألا يزيد الدخل عن الحد»");
    expect(committee).toContain("غير ملزم ولم يتحقق (للعلم)");
    // الملخص يسبق الصفوف في ترتيب الصفحة.
    expect(
      screen
        .getByTestId("committee-summary")
        .compareDocumentPosition(screen.getByTestId("conditions-checklist")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("الصفوف مطوية، ويُفتح ما ينتظر حكم الباحث وحده، واللمس يفتح التفاصيل ويطويها", () => {
    renderPanel();
    const details = (id: string) =>
      screen.getByTestId(`judgment-card-${id}`).querySelector("details") as HTMLDetailsElement;
    expect(details("c1").open).toBe(false);
    expect(details("c4").open).toBe(false);
    expect(details("h").open).toBe(true);
    expect(
      within(screen.getByTestId("judgment-card-h")).getByTestId("row-needs-judgment").textContent
    ).toBe("ينتظر حكمك");
    fireEvent.click(details("c1").querySelector("summary")!);
    expect(details("c1").open).toBe(true);
    // التفاصيل (الانطباق والحقيقة والدليل) في جسم الصف نفسه.
    expect(
      within(screen.getByTestId("judgment-card-c1")).getByTestId("applicability").textContent
    ).toBe("منطبق");
    fireEvent.click(details("c1").querySelector("summary")!);
    expect(details("c1").open).toBe(false);
  });

  it("الحكم الساري يُنهي «ينتظر حكمك» ويطوي الصف", () => {
    const withJudgment = overview(outcomes, controls, {
      judgments: [
        {
          id: 5,
          judgmentKey: "h",
          scope: "application",
          result: "satisfied",
          rationale: "أكد الدائن بخطاب أن الدين بلا جدولة.",
          evidenceIds: [],
          recordedAt: "2026-10-01T09:00:00Z",
          supersedesJudgmentId: null,
          superseded: false,
          current: true,
        },
      ],
    });
    renderPanel(withJudgment);
    expect(
      within(screen.getByTestId("judgment-card-h")).queryByTestId("row-needs-judgment")
    ).toBeNull();
  });

  it("الجوال: لا nowrap ولا أعمدة كثيرة، وأهداف اللمس 44px على صف الملخص", () => {
    const { container } = renderPanel();
    const risky = Array.from(container.querySelectorAll<HTMLElement>("*")).filter(element =>
      /(^|\s)(whitespace-nowrap|grid-cols-[3-9])(\s|$)/.test(element.getAttribute("class") ?? "")
    );
    expect(risky.map(element => element.tagName)).toEqual([]);
    for (const summary of Array.from(container.querySelectorAll("summary")))
      expect(summary.className).toMatch(/min-h-(11|14)/);
  });

  it("لا قائمة للشروط ولا الضوابط حين لا شيء، والفارغ لا يعرض ملخصًا", () => {
    const { container } = renderPanel(overview([], []));
    expect(container.innerHTML).toBe("");
  });
});

// ── ConditionsBuilder: فتح البطاقة تلقائيًا عند التنبيه (حكم 18) ──

function Builder({
  initial,
  findings = null,
}: {
  initial: ConditionsDraft;
  findings?: Array<{
    severity: "error" | "decision_required" | "warning";
    code: string;
    messageAr: string;
    path: string;
  }> | null;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ConditionsBuilder
      value={value}
      onChange={setValue}
      openDecisionCodes={new Set()}
      findings={findings as never}
    />
  );
}
const cardsOf = () => screen.getAllByTestId("builder-card") as HTMLDetailsElement[];

describe("منشئ الشروط: فتح البطاقة عند التنبيه", () => {
  it("كل البطاقات مطوية حين لا تنبيه، وصفوفها بعدد العناصر", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.health);
    render(<Builder initial={draft} />);
    expect(cardsOf().every(card => !card.open)).toBe(true);
    expect(cardsOf()).toHaveLength(
      draft.conditions.length + draft.controls.length + draft.groups.length + draft.guidance.length
    );
    expect(screen.queryAllByTestId("card-alert-count")).toHaveLength(0);
  });

  it("تنبيه في بطاقة واحدة يفتحها وحدها، ويبقى ما عداها مطويًّا", () => {
    const flawed = conditionsDraftFrom(conditionProgramTemplates.health);
    flawed.conditions[1] = { ...flawed.conditions[1], label: "" };
    render(<Builder initial={flawed} />);
    const open = cardsOf().filter(card => card.open);
    expect(open).toHaveLength(1);
    expect(open[0]).toBe(cardsOf()[1]);
  });

  it("نتيجة مدقق لبطاقة تفتحها وتُحصي تنبيهاتها", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.health);
    render(
      <Builder
        initial={draft}
        findings={[
          {
            severity: "error",
            code: "condition_block_not_mandatory",
            messageAr: "منع من غير ملزم.",
            path: "ruleSchema.conditions[0].whenFalse",
          },
          {
            severity: "warning",
            code: "condition_note",
            messageAr: "ملاحظة.",
            path: "ruleSchema.conditions[0]",
          },
        ]}
      />
    );
    expect(cardsOf()[0].open).toBe(true);
    expect(within(cardsOf()[0]).getByTestId("card-alert-count").textContent).toBe("تنبيهات: 2");
    expect(cardsOf().filter(card => card.open)).toHaveLength(1);
  });

  it("ظهور التنبيه أثناء التحرير يفتح البطاقة، وتصحيحه لا يطويها وحده", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.health);
    render(<Builder initial={draft} />);
    expect(cardsOf()[0].open).toBe(false);
    // البطاقة تُفتح باللمس لتحريرها، ثم يُمسح نص الشرط فيظهر التنبيه.
    fireEvent.click(cardsOf()[0].querySelector("summary")!);
    const label = within(cardsOf()[0]).getByLabelText("نص الشرط") as HTMLTextAreaElement;
    const original = label.value;
    fireEvent.change(label, { target: { value: "" } });
    expect(within(cardsOf()[0]).getByTestId("card-alert-count")).toBeTruthy();
    expect(cardsOf()[0].open).toBe(true);
    // التصحيح يزيل التنبيه والبطاقة تبقى مفتوحة، فلا يفقد الباحث موضعه.
    fireEvent.change(within(cardsOf()[0]).getByLabelText("نص الشرط"), {
      target: { value: original },
    });
    expect(within(cardsOf()[0]).queryByTestId("card-alert-count")).toBeNull();
    expect(cardsOf()[0].open).toBe(true);
  });

  it("طيّ الباحث لبطاقة فيها تنبيه يُحترم، وعدد التنبيهات يبقى ظاهرًا في الصف المطوي", () => {
    const flawed = conditionsDraftFrom(conditionProgramTemplates.health);
    flawed.conditions[1] = { ...flawed.conditions[1], label: "" };
    render(<Builder initial={flawed} />);
    const card = cardsOf()[1];
    expect(card.open).toBe(true);
    fireEvent.click(card.querySelector("summary")!);
    expect(cardsOf()[1].open).toBe(false);
    expect(card.querySelector("summary")?.textContent).toContain("تنبيهات: 1");
  });

  it("صف البطاقة المطوية هدف لمس 44px على الأقل", () => {
    render(<Builder initial={conditionsDraftFrom(conditionProgramTemplates.health)} />);
    for (const card of cardsOf())
      expect(card.querySelector("summary")?.className).toContain("min-h-11");
  });
});
