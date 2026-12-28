/**
 * المجموعات ونتيجة النمط ووصل المحرك:
 * جدول المجموعات تمامًا ومعه المخرج not_satisfied_non_blocking، والمجموعة الفارغة تطبق emptyPolicy، ونمط conditions_controls_committee لا ينتج eligible
 * أبدًا، وفرع عامل الاختيار المربوط بجدول الربط، و«أخرى (حدد)» تُحال، و«تجربة مسارين».
 */
import { describe, expect, it } from "vitest";
import type {
  ConditionGroupV2,
  ConditionOutcomeV2,
  ConditionV2,
  EmptyGroupPolicy,
  GroupMode,
  JudgmentForEngine,
  Strength,
} from "@shared/rules/conditionsV2";
import type { DictionaryMappingV2 } from "@shared/rules/dictionaryV2";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import { evaluateEligibility, policyTemplatesV2, type RuleSchemaV2 } from "../../rulesEngine";
import { evaluateCondition, type ConditionInput } from "./conditions";
import { evaluateV2 } from "./evaluate";
import { conditionsPatternResult, evaluateGroup } from "./groups";

type Member = {
  id: string;
  strength?: Strength;
  value: boolean | null | "na" | "applicability_unknown";
  evidence?: "verified" | "declared";
  whenUnknown?: ConditionV2["whenUnknown"];
  whenFalse?: ConditionV2["whenFalse"];
};
const conditionOf = (member: Member): ConditionV2 => ({
  id: member.id,
  label: member.id,
  sourceKey: "tpl.test.1",
  subject: "application",
  strength: member.strength ?? "mandatory",
  whenFalse:
    member.whenFalse ?? (member.strength && member.strength !== "mandatory" ? "inform" : "block"),
  whenUnknown: member.whenUnknown ?? "request_evidence",
  appliesWhen: { op: "equals", factKey: `${member.id}.applies`, value: true },
  evaluation: { kind: "fact_boolean", factKey: member.id },
});
const inputFor = (members: Member[]): ConditionInput => {
  const data: Record<string, unknown> = {};
  const facts: Array<NonNullable<ConditionInput["facts"]>[number]> = [];
  members.forEach((member, index) => {
    if (member.value !== "applicability_unknown")
      data[`${member.id}.applies`] = member.value !== "na";
    if (member.value === true || member.value === false) {
      if (member.evidence === "declared") data[member.id] = member.value;
      else
        facts.push({
          id: index + 1,
          fieldKey: member.id,
          value: member.value,
          evidenceState: "verified",
          periodStart: null,
          periodEnd: null,
          sourceKind: "document",
        });
    }
    if (member.value === "applicability_unknown")
      facts.push({
        id: index + 1,
        fieldKey: member.id,
        value: true,
        evidenceState: "verified",
        periodStart: null,
        periodEnd: null,
        sourceKind: "document",
      });
  });
  return { data, facts, itemType: null, referenceDate: null, evaluationDate: null, judgments: [] };
};
const run = (mode: GroupMode, members: Member[], extra: Partial<ConditionGroupV2> = {}) => {
  const conditions = members.map(conditionOf);
  const input = inputFor(members);
  const outcomes = new Map<string, ConditionOutcomeV2>(
    conditions.map(item => [item.id, evaluateCondition(item, input)])
  );
  const group: ConditionGroupV2 = {
    id: "g",
    mode,
    members: members.map(member => member.id),
    emptyPolicy: "requires_study",
    ...extra,
  };
  return {
    group: evaluateGroup(group, outcomes, new Map(conditions.map(item => [item.id, item]))),
    outcomes: [...outcomes.values()],
  };
};
const T = (id: string, strength?: Strength): Member => ({ id, value: true, strength });
const F = (id: string, strength?: Strength): Member => ({ id, value: false, strength });
const U = (id: string, strength?: Strength): Member => ({ id, value: null, strength });
const NA = (id: string): Member => ({ id, value: "na" });

describe("جدول المجموعات تمامًا، بعد استبعاد غير المنطبق", () => {
  const table: Array<[string, GroupMode, Member[], string, number?]> = [
    ["all: كلها true", "all", [T("a"), T("b")], "true"],
    ["all: عضو ملزم false يُسقطها", "all", [T("a"), F("b")], "false"],
    ["all: عضو ملزم false حاسم ولو بقي مجهول", "all", [U("a"), F("b")], "false"],
    [
      "all: المخرج الرابع: عضو غير ملزم false بلا مجهول",
      "all",
      [T("a"), F("b", "non_binding")],
      "not_satisfied_non_blocking",
    ],
    ["all: غير ملزم false مع مجهول: unknown", "all", [U("a"), F("b", "non_binding")], "unknown"],
    ["all: مجهول بلا مانع حاسم", "all", [T("a"), U("b")], "unknown"],
    [
      "all: غير المنطبق مستبعد",
      "all",
      [T("a"), NA("b"), F("c", "preferred")],
      "not_satisfied_non_blocking",
    ],
    ["any: أي عضو true", "any", [F("a"), T("b")], "true"],
    ["any: true يكفي ولو بقي مجهول", "any", [U("a"), T("b")], "true"],
    ["any: كلها false", "any", [F("a"), F("b")], "false"],
    ["any: false ومجهول", "any", [F("a"), U("b")], "unknown"],
    [
      "any: الانطباق المجهول لا يكفي بديلًا",
      "any",
      [{ id: "a", value: "applicability_unknown" }, F("b")],
      "unknown",
    ],
    ["k_of_n (2): عدد true ≥ k", "k_of_n", [T("a"), T("b"), F("c")], "true", 2],
    ["k_of_n (2): true + غير المحسوم < k", "k_of_n", [T("a"), F("b"), F("c")], "false", 2],
    ["k_of_n (2): ما زال ممكنًا", "k_of_n", [T("a"), U("b"), F("c")], "unknown", 2],
    ["k_of_n (2): غير المنطبق لا يُحسب", "k_of_n", [T("a"), F("b"), NA("c")], "false", 2],
  ];
  it.each(table)("%s", (_name, mode, members, expected, k) => {
    const { group } = run(mode, members, k ? { k } : {});
    expect(group.result).toBe(expected);
    expect(group.applicableMembers).toEqual(
      members.filter(member => member.value !== "na").map(member => member.id)
    );
    expect(group.emptyPolicyApplied).toBeNull();
    expect(group.explanationAr.length).toBeGreaterThan(10);
  });

  it("عضو غير ملزم false في مجموعة all يعطي not_satisfied_non_blocking لا unknown ", () => {
    expect(run("all", [T("a"), F("b", "non_binding"), T("c", "if_possible")]).group.result).toBe(
      "not_satisfied_non_blocking"
    );
  });

  it("العضو الجزئي أو المعلّق بقرار مطلوب غير محسوم في المجموعة", () => {
    const partial: ConditionV2 = {
      ...conditionOf(T("p")),
      partial: { factKey: "p", meaning: "جزئي" },
    };
    const outcomes = new Map([["p", evaluateCondition(partial, inputFor([T("p")]))]]);
    expect(
      evaluateGroup(
        { id: "g", mode: "any", members: ["p"], emptyPolicy: "requires_study" },
        outcomes,
        new Map([["p", partial]])
      ).result
    ).toBe("unknown");
  });
});

describe("في المجموعة: بديل مصرح «نعم» تخالفه حقيقة معتمدة «لا» لا يحقق مجموعة any", () => {
  it("المجموعة unknown لا true، ويبقى طلب الدليل على البدائل", () => {
    const members = ["alt.a", "alt.b"];
    const conditions = members.map(id => conditionOf({ id, value: true }));
    const input: ConditionInput = {
      data: { "alt.a.applies": true, "alt.b.applies": true, "alt.a": true },
      facts: [
        {
          id: 1,
          fieldKey: "alt.a",
          value: false,
          evidenceState: "verified",
          periodStart: null,
          periodEnd: null,
          sourceKind: "official_source",
        },
      ],
      itemType: null,
      referenceDate: null,
      evaluationDate: null,
      judgments: [],
    };
    const outcomes = new Map<string, ConditionOutcomeV2>(
      conditions.map(item => [item.id, evaluateCondition(item, input)])
    );
    const group = evaluateGroup(
      { id: "g", mode: "any", members, emptyPolicy: "requires_study" },
      outcomes,
      new Map(conditions.map(item => [item.id, item]))
    );
    expect(group.result).toBe("unknown");
    expect([...outcomes.values()].map(outcome => outcome.effect)).toEqual([
      "request_evidence",
      "request_evidence",
    ]);
  });
});

describe("مجموعة كل بنودها غير منطبقة تطبق emptyPolicy ولا تُعد ناجحة لخلوها", () => {
  const cases: Array<[EmptyGroupPolicy, string]> = [
    ["optional_skip", "not_satisfied_non_blocking"],
    ["requires_study", "unknown"],
    ["ineligible", "false"],
  ];
  it.each(cases)("%s", (emptyPolicy, expected) => {
    const { group, outcomes } = run("all", [NA("a"), NA("b")], { emptyPolicy });
    expect(group).toMatchObject({
      result: expected,
      applicableMembers: [],
      emptyPolicyApplied: emptyPolicy,
    });
    expect(group.result).not.toBe("true");
    expect(conditionsPatternResult(outcomes, [group])).toBe(
      emptyPolicy === "ineligible" ? "ineligible" : "needs_review"
    );
  });
});

describe("conditionsPatternResult: ineligible أو incomplete أو needs_review، ولا eligible أبدًا", () => {
  it("شرط ملزم بأثر block وحقيقته false ودليله كافٍ: ineligible (قراءة لا قرار)؛ وبدليل غير كافٍ: needs_review", () => {
    expect(conditionsPatternResult(run("all", [T("a"), F("b")]).outcomes, [])).toBe("ineligible");
    expect(
      conditionsPatternResult(
        run("all", [T("a"), { id: "b", value: false, evidence: "declared" }]).outcomes,
        []
      )
    ).toBe("needs_review");
  });

  it("unknown بأثر request_evidence: incomplete؛ وبأثر refer: needs_review", () => {
    expect(conditionsPatternResult(run("all", [T("a"), U("b")]).outcomes, [])).toBe("incomplete");
    expect(
      conditionsPatternResult(
        run("all", [T("a"), { id: "b", value: null, whenUnknown: "refer" }]).outcomes,
        []
      )
    ).toBe("needs_review");
  });

  it("غير الملزم false لا ينشئ مانعًا مستقلًا، وكلها true لا تعطي eligible", () => {
    expect(
      conditionsPatternResult(
        run("all", [T("a"), F("b", "non_binding"), F("c", "preferred"), F("d", "if_possible")])
          .outcomes,
        []
      )
    ).toBe("needs_review");
    expect(conditionsPatternResult(run("all", [T("a"), T("b")]).outcomes, [])).toBe("needs_review");
  });

  it("البدائل (any): بديل ملزم false لا يمنع وحده ما دام غيره قد يتحقق، وسقوط كل البدائل الحاسمة ineligible، والمجهول في مجموعة تحققت لا يطلب دليلًا", () => {
    const satisfied = run("any", [F("a"), T("b")]);
    expect(conditionsPatternResult(satisfied.outcomes, [satisfied.group])).toBe("needs_review");
    const open = run("any", [F("a"), U("b")]);
    expect(conditionsPatternResult(open.outcomes, [open.group])).toBe("incomplete");
    const failed = run("any", [F("a"), F("b")]);
    expect(conditionsPatternResult(failed.outcomes, [failed.group])).toBe("ineligible");
    const failedSoft = run("any", [F("a"), F("b", "unspecified")]);
    expect(conditionsPatternResult(failedSoft.outcomes, [failedSoft.group])).toBe("needs_review");
    const unknownInSatisfied = run("any", [U("a"), T("b")]);
    expect(conditionsPatternResult(unknownInSatisfied.outcomes, [unknownInSatisfied.group])).toBe(
      "needs_review"
    );
  });
});

// ── وصل المحرك (evaluate.ts) ──

const DATE = new Date("2026-10-05T08:00:00Z");
/** شروط القوالب التي موضوعها الأسرة: حكمها يُسجَّل بنطاق الأسرة، وحكم غيرها بنطاق الطلب. */
const HOUSEHOLD_JUDGMENTS = new Set(
  Object.values(conditionProgramTemplates)
    .flatMap(template => template.conditions)
    .filter(item => item.subject === "household")
    .map(item => item.id)
);
const judgment = (
  id: number,
  judgmentKey: string,
  result: JudgmentForEngine["result"] = "satisfied",
  evidenceCount = 1
): JudgmentForEngine => ({
  id,
  judgmentKey,
  scope: HOUSEHOLD_JUDGMENTS.has(judgmentKey) ? "household" : "application",
  scopeRefId: null,
  result,
  evidenceCount,
});

describe("evaluateV2 بنمط conditions_controls_committee (قالب الديون)", () => {
  const debts = conditionProgramTemplates.debts as unknown as RuleSchemaV2;
  const data = { debtStartDate: "2020-01-15" };

  it("مدة الدين partial، و«عدم الجدولة» مجهول بطلب دليل فالنتيجة incomplete، والتوجيهات بقوتها لا تحجب، ولا مبلغ ولا eligible", () => {
    const result = evaluateEligibility(
      debts,
      { debtStartDate: "2023-02-14", debtLastPaymentDate: "2026-06-20" },
      "review",
      {
        referenceDate: new Date("2026-09-01T08:00:00Z"),
        evaluationDate: DATE,
        judgments: [],
        facts: [],
        openDecisionCodes: new Set(),
      }
    );
    expect(result.outcome).toBe("incomplete");
    expect(
      result.outputs!.conditions.find(item => item.id === "debts.condition.standing.age")
    ).toMatchObject({ truth: "partial", effect: "inform" });
    expect(
      result.outputs!.conditions.find(item => item.id === "debts.condition.standing.unscheduled")
    ).toMatchObject({ truth: "unknown", effect: "request_evidence" });
    expect(result.outputs!.conditionsSummary).toMatchObject({ patternResult: "incomplete" });
    expect(result.outputs!.amount).toBeNull();
    expect(debts.guidance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskType: "negotiation", strength: "preferred" }),
        expect.objectContaining({ taskType: null, strength: "if_possible" }),
      ])
    );
  });

  it("خمسة شروط وثلاثة ضوابط كلها «نعم»، بينها «كماليات»: needs_review لا eligible، والعداد للمعلومة فقط", () => {
    const keys = [
      "debts.condition.documented",
      "debts.condition.standing.unscheduled",
      "debts.condition.essential",
      "debts.condition.no_new_debt",
      "debts.condition.means",
      "debts.control.lost_income",
      "debts.control.creditor_discount",
      "debts.control.luxury",
    ];
    const judgments = keys.map((key, index) => judgment(index + 1, key));
    const result = evaluateEligibility(debts, data, "committee", {
      referenceDate: DATE,
      evaluationDate: DATE,
      judgments,
      facts: [],
      openDecisionCodes: new Set(),
    });
    const summary = result.outputs!.conditionsSummary!;
    expect(summary.yesCount).toBe(8);
    expect(summary.controls.find(item => item.id === "debts.control.luxury")).toMatchObject({
      truth: "true",
      direction: "unspecified",
    });
    expect(result.outcome).toBe("needs_review");
    expect(summary.patternResult).toBe("needs_review");
    expect(result.outcome).not.toBe("eligible");
  });

  // تثبيت السلوك الحالي للمحرك لا حكم من التصميم. سجل القرارات يقول «يحجب الأتمتة: نعم عند اختلاف التقويمين»،
  // و«decision_required يوقف أتمتة الجزء المتأثر»، وT20 يعدّ decision_required من رموز فشله.
  // فلو دخل الرمز outputs.decisionRequired لحجب no_decision_blockers في T13 (server/workflow/entryChecks.ts) الإحالة.
  // السؤال مفتوح للجهة؛ إن قررت الحجب يُعكس هذا الاختبار: الرمز في outputs.decisionRequired والإحالة محجوبة.
  it("سلوك حالي بانتظار قرار الجهة: رمز قرار على مستوى الشرط (age-calendar) يبقى على ناتج الشرط وحده (truth = unknown، ولا قبول آلي في نمط الشروط)، ولا يدخل outputs.decisionRequired فلا يحجب T13 اليوم؛ يُعكس إن قررت الجهة الحجب", () => {
    const at = new Date("2026-10-25T08:00:00Z");
    const result = evaluateEligibility(debts, { debtStartDate: "2025-11-01" }, "committee", {
      referenceDate: at,
      evaluationDate: at,
      judgments: [],
      facts: [],
      openDecisionCodes: new Set(["age-calendar"]),
    });
    expect(
      result.outputs!.conditions.find(item => item.id === "debts.condition.standing.age")
    ).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: "age-calendar",
      calendar: { gregorian: false, hijri: true },
    });
    expect(result.outputs!.decisionRequired.map(item => item.code)).not.toContain("age-calendar");
    expect(result.outcome).not.toBe("eligible");
  });

  it("الناتج يملأ conditions وconditionsSummary (الضوابط والعدادات)، والأحكام تُقرأ من السياق لا من البيانات", () => {
    const result = evaluateV2(
      debts,
      { ...data, "debts.condition.documented": "satisfied" },
      "review",
      { referenceDate: DATE, evaluationDate: DATE }
    );
    expect(result.outputs.conditions.map(item => item.id)).toEqual(
      debts.conditions.map(item => item.id)
    );
    expect(result.outputs.conditions).toHaveLength(7);
    expect(
      result.outputs.conditions.find(item => item.id === "debts.condition.documented")
    ).toMatchObject({ truth: "unknown" });
    expect(result.outputs.conditionsSummary!.controls.map(item => item.id)).toEqual(
      debts.controls.map(item => item.id)
    );
    expect(result.outputs.conditionsSummary!.controls).toHaveLength(5);
    expect(result.outputs.conditionsSummary!.groups).toEqual([]);
    const { yesCount, noCount, unknownCount } = result.outputs.conditionsSummary!;
    expect(yesCount + noCount + unknownCount).toBe(debts.conditions.length + debts.controls.length);
    expect(result.factors).toEqual([]);
  });

  it("قرار معلّق على شرط في النسخة (conditions.<id>): الشرط decision_required برمزه، ولا يدخل outputs.decisionRequired (لا يمس T13)", () => {
    const health = conditionProgramTemplates.health as unknown as RuleSchemaV2;
    const result = evaluateV2(health, { healthConditionStartDate: "2010-01-01" }, "review", {
      referenceDate: DATE,
      evaluationDate: DATE,
    });
    expect(
      result.outputs.conditions.find(item => item.id === "health.condition.waiting")
    ).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: "health-wait-duration",
    });
    expect(result.outputs.decisionRequired).toEqual([]);
    expect(result.outputs.conditionsSummary!.groups).toEqual([
      expect.objectContaining({ id: "health.alternatives", mode: "any" }),
    ]);
  });

  it("الشروط في نمط النقاط (لا تُنشر، المدقق) لا ترفع النتيجة: eligible يصير needs_review", () => {
    const base = {
      monthlyIncome: 1200,
      dependents: 9,
      age: 65,
      housingOwnership: "rent",
      healthStatus: "disability",
    };
    expect(
      evaluateV2(policyTemplatesV2.nafaqa, base, "committee", { voteCategory: "unanimous" }).outcome
    ).toBe("eligible");
    const mixed = { ...policyTemplatesV2.nafaqa, conditions: [conditionOf(T("x"))] };
    expect(
      evaluateV2(mixed, { ...base, x: true }, "committee", { voteCategory: "unanimous" }).outcome
    ).toBe("needs_review");
  });
});

describe("عامل الاختيار المربوط بجدول الربط (category-names)", () => {
  const BASE = {
    monthlyIncome: 3500,
    dependents: 6,
    age: 45,
    housingOwnership: "rent",
    healthStatus: "healthy",
  };
  const withMappings = (mappings: DictionaryMappingV2[]): RuleSchemaV2 => ({
    ...policyTemplatesV2.nafaqa,
    dictionaryMappings: mappings,
  });
  const APPROVED: DictionaryMappingV2[] = [
    { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
    { fieldKey: "housingOwnership", sourceOptionId: "owned", targetBandId: "owned" },
    {
      fieldKey: "housingOwnership",
      sourceOptionId: "development_housing",
      targetBandId: "installment",
    },
  ];
  const OPEN = { openDecisionCodes: new Set(["housing-mapping"]) };
  const housing = (
    rule: RuleSchemaV2,
    value: string,
    ctx = OPEN,
    extra: Record<string, unknown> = {}
  ) => evaluateV2(rule, { ...BASE, housingOwnership: value, ...extra }, "review", ctx);

  it("«ملك بالتقسيط» في housingOwnership المربوط بلا صف ربط: [referral، decision_required(housing-mapping)] بلا نقاط، ويُحال", () => {
    const result = housing(withMappings(APPROVED), "owned_installment");
    const factor = result.factors.find(item => item.factorId === "housing")!;
    expect(factor).toMatchObject({
      status: "unmatched",
      score: null,
      bandId: null,
      effectType: "referral",
      decisionCodes: ["housing-mapping"],
    });
    expect(
      factor.appliedEffects.map(effect => [effect.type, "code" in effect ? effect.code : null])
    ).toEqual([
      ["referral", "unmapped_option"],
      ["decision_required", "housing-mapping"],
    ]);
    expect(result.outputs.decisionRequired).toEqual([
      expect.objectContaining({ code: "housing-mapping", source: "band", factorId: "housing" }),
    ]);
    expect(result.outcome).toBe("needs_review");
    expect(result.totalScore).toBe(
      evaluateV2(policyTemplatesV2.nafaqa, BASE, "review").totalScore - 10
    );
  });

  it("صف ربط برمز مفتوح معلّق كذلك (pending)، وبعد حسم الرمز يُطبَّق ربطه", () => {
    const pending = withMappings([
      ...APPROVED,
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "owned_installment",
        targetBandId: "installment",
        decisionCode: "housing-mapping",
      },
    ]);
    const result = housing(pending, "owned_installment");
    expect(result.factors.find(item => item.factorId === "housing")).toMatchObject({
      status: "unmatched",
      score: null,
      decisionCodes: ["housing-mapping"],
    });
    expect(result.outputs.decisionRequired.map(item => item.code)).toEqual(["housing-mapping"]);
    expect(
      housing(pending, "owned_installment", { openDecisionCodes: new Set() }).factors.find(
        item => item.factorId === "housing"
      )
    ).toMatchObject({ status: "matched", bandId: "installment", score: 7, decisionCodes: [] });
    // بلا openDecisionCodes في السياق (المحاكاة): لا رمز مفتوح معروف، والصف بلا هدف يبقى غير مربوط.
    expect(
      evaluateV2(
        withMappings(APPROVED),
        { ...BASE, housingOwnership: "owned_installment" },
        "review"
      ).factors.find(item => item.factorId === "housing")
    ).toMatchObject({ status: "unmatched", decisionCodes: ["housing-mapping"] });
  });

  it("الربط المعتمد يعطي نقاط الشريحة الهدف بمعرّفها لا بـ equals", () => {
    expect(
      housing(withMappings(APPROVED), "development_housing").factors.find(
        item => item.factorId === "housing"
      )
    ).toMatchObject({ status: "matched", bandId: "installment", score: 7 });
    expect(
      housing(withMappings(APPROVED), "owned").factors.find(item => item.factorId === "housing")
    ).toMatchObject({ status: "matched", bandId: "owned", score: 0 });
    // قيمة تساوي equals شريحة لكن بلا صف ربط في حقل مربوط: غير مربوطة، لا مطابقة بالاسم.
    expect(
      housing(
        withMappings([
          { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
        ]),
        "installment"
      ).factors.find(item => item.factorId === "housing")
    ).toMatchObject({ status: "unmatched", score: null });
  });

  it("الحالة choice-lists: «أخرى (حدد)» [referral] بلا نقاط ولا رمز، ويُحال ولا يُرفض", () => {
    const result = housing(withMappings(APPROVED), "other", OPEN, {
      housingOwnershipOtherText: "سكن خيري",
    });
    const factor = result.factors.find(item => item.factorId === "housing")!;
    expect(factor).toMatchObject({ status: "unmatched", score: null, decisionCodes: [] });
    expect(
      factor.appliedEffects.map(effect => [effect.type, "code" in effect ? effect.code : null])
    ).toEqual([["referral", "other_specify"]]);
    expect(result.outputs.decisionRequired).toEqual([]);
    expect(result.outcome).toBe("needs_review");
    // أسرة من 10 أفراد وقائمة خياراتها من 1 إلى 9: «أخرى» لا ترفض الاستحقاق.
    const familyRule: RuleSchemaV2 = {
      ...policyTemplatesV2.rent,
      factors: [
        {
          id: "family",
          label: "عدد أفراد الأسرة",
          fieldId: "familySize",
          kind: "select",
          stage: "applicant",
          required: true,
          bands: Array.from({ length: 9 }, (_, index) => ({
            id: `f${index + 1}`,
            label: String(index + 1),
            sourceText: String(index + 1),
            equals: String(index + 1),
            effects: [{ type: "score" as const, points: 0 }],
          })),
        },
      ],
      scoring: { threshold: 0 },
      dictionaryMappings: Array.from({ length: 9 }, (_, index) => ({
        fieldKey: "familySize",
        sourceOptionId: String(index + 1),
        targetBandId: `f${index + 1}`,
      })),
    };
    const ten = evaluateV2(
      familyRule,
      { familySize: "other", familySizeOtherText: "10" },
      "review"
    );
    expect(ten.outcome).toBe("needs_review");
    expect(ten.outcome).not.toBe("ineligible");
    expect(evaluateV2(familyRule, { familySize: "9" }, "review").factors[0]).toMatchObject({
      status: "matched",
      bandId: "f9",
    });
  });

  it("حقل بلا صف ربط يبقى بسلوك المحرك قبل جدول الربط تمامًا (equals)، وقالبا بلا dictionaryMappings كما هما", () => {
    const rule = withMappings(APPROVED);
    expect(
      housing(rule, "rent", OPEN, { healthStatus: "chronic" }).factors.find(
        item => item.factorId === "health"
      )
    ).toMatchObject({ status: "matched", bandId: "chronic", score: 4 });
    expect(
      evaluateV2(
        policyTemplatesV2.nafaqa,
        { ...BASE, housingOwnership: "owned_installment" },
        "review",
        OPEN
      ).factors.find(item => item.factorId === "housing")
    ).toMatchObject({ status: "unmatched", decisionCodes: [] });
  });
});

describe("ب (OTHER-unmapped-message): «أخرى» في حقل غير مربوط", () => {
  const BASE = {
    monthlyIncome: 3500,
    dependents: 6,
    age: 45,
    housingOwnership: "rent",
    healthStatus: "healthy",
  };
  it("أخرى في حقل غير مربوط برسالة أخرى (حدد)، والنقاط والحالة والآثار والرموز والنتيجة كأي قيمة خارج الشرائح", () => {
    const other = evaluateV2(
      policyTemplatesV2.nafaqa,
      { ...BASE, housingOwnership: "other", housingOwnershipOtherText: "سكن خيري" },
      "review"
    );
    const unknown = evaluateV2(
      policyTemplatesV2.nafaqa,
      { ...BASE, housingOwnership: "xyz" },
      "review"
    );
    const factor = other.factors.find(item => item.factorId === "housing")!;
    expect(factor.effectMessage).toContain("«أخرى (حدد)»");
    expect(factor.effectMessage).toContain("ملكية السكن");
    expect(factor.explanation).toContain("«أخرى (حدد)»");
    expect(other.effects.filter(effect => effect.factorId === "housing")).toEqual([
      {
        factorId: "housing",
        label: "ملكية السكن",
        type: "referral",
        message: factor.effectMessage,
      },
    ]);
    // النص وحده يتغير: كل ما سواه تمامًا كقيمة خارج الشرائح.
    const same = (result: typeof other) => ({
      outcome: result.outcome,
      totalScore: result.totalScore,
      decisionRequired: result.outputs.decisionRequired,
      factor: {
        ...result.factors.find(item => item.factorId === "housing")!,
        value: null,
        effectMessage: null,
        explanation: null,
      },
      effectTypes: result.effects.map(effect => [effect.factorId, effect.type]),
    });
    expect(same(other)).toEqual(same(unknown));
    expect(factor).toMatchObject({
      status: "unmatched",
      score: null,
      bandId: null,
      effectType: "referral",
      appliedEffects: [],
      decisionCodes: [],
    });
    expect(unknown.factors.find(item => item.factorId === "housing")!.effectMessage).not.toContain(
      "أخرى"
    );
    expect(other.outcome).toBe("needs_review");
  });
});

describe("«تجربة مسارين»: نسخة نفقة بالنقاط ونسخة ديون بالشروط في البيئة نفسها", () => {
  it("السياق نفسه: النفقة بنقاطها بلا شروط ولا ملخص، والديون بشروطها بلا عوامل ولا أهلية آلية", () => {
    const ctx = {
      referenceDate: DATE,
      evaluationDate: DATE,
      judgments: [judgment(1, "debts.condition.documented")],
      facts: [],
      openDecisionCodes: new Set(["housing-mapping", "age-calendar"]),
      voteCategory: "unanimous" as const,
    };
    const nafaqaData = {
      monthlyIncome: 1200,
      dependents: 9,
      age: 65,
      housingOwnership: "rent",
      healthStatus: "disability",
    };
    const nafaqa = evaluateEligibility(policyTemplatesV2.nafaqa, nafaqaData, "committee", ctx);
    expect(nafaqa).toEqual(
      evaluateEligibility(policyTemplatesV2.nafaqa, nafaqaData, "committee", {
        voteCategory: "unanimous",
      })
    );
    expect(nafaqa.outcome).toBe("eligible");
    expect(nafaqa.outputs!.conditions).toEqual([]);
    expect(nafaqa.outputs).not.toHaveProperty("conditionsSummary");
    const debts = evaluateEligibility(
      conditionProgramTemplates.debts as unknown as RuleSchemaV2,
      { debtStartDate: "2020-01-15" },
      "committee",
      ctx
    );
    expect(debts.factors).toEqual([]);
    expect(debts.outputs!.conditions.length).toBeGreaterThan(0);
    expect(["incomplete", "needs_review", "ineligible"]).toContain(debts.outcome);
  });
});
