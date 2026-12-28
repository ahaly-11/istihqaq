/**
 * سياق الشروط (judgments وfacts وreferenceDate وevaluationDate وopenDecisionCodes) يمر من كل مستدعٍ إلى
 * المحرك، ولا يغيّر شيئًا في v1 ولا في نمط النقاط v2: النتائج تمامًا كما في اللقطة الذهبية لـ v1 وكما بلا سياق لقالبي في v2. ومعها
 * النقية: currentJudgments ومفاتيح آثار مرحلة المنفعة والشروط والأحكام.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  currentJudgments,
  type ConditionFactV2,
  type JudgmentForEngine,
  type JudgmentRowV2,
} from "@shared/rules/conditionsV2";
import {
  evaluateEligibility,
  policyTemplates,
  policyTemplatesV2,
  type EligibilityRuleSchema,
  type EvaluationContext,
  type EvaluationStage,
} from "../../rulesEngine";
import { computeGolden, type GoldenSnapshot } from "../v1/goldenCompute";
import { effectTaskKeys, escalationJudgmentKey } from "../../workflow/effectTasks";

const golden = JSON.parse(
  readFileSync(new URL("../v1/golden.v1.json", import.meta.url), "utf8")
) as GoldenSnapshot;

const JUDGMENTS: JudgmentForEngine[] = [
  {
    id: 7,
    judgmentKey: "debt.default_without_payment",
    scope: "application",
    scopeRefId: null,
    result: "not_satisfied",
    evidenceCount: 1,
  },
  {
    id: 9,
    judgmentKey: "luxury.excessive",
    scope: "person",
    scopeRefId: 3,
    result: "unknown",
    evidenceCount: 0,
  },
];
const FACTS: ConditionFactV2[] = [
  {
    id: 1,
    fieldKey: "monthlyIncome",
    value: 99_999,
    evidenceState: "verified",
    periodStart: new Date(2026, 0, 1),
    periodEnd: new Date(2026, 0, 31),
    sourceKind: "document",
  },
  {
    id: 2,
    fieldKey: "debtStartDate",
    value: "2023-01-15",
    evidenceState: "verified",
    periodStart: null,
    periodEnd: null,
    sourceKind: "official_source",
  },
];
// evaluationDate وopenDecisionCodes (ومنها المفتوحان) جزء من السياق الكامل أيضًا.
const RICH: EvaluationContext = {
  judgments: JUDGMENTS,
  facts: FACTS,
  referenceDate: new Date(2026, 9, 1),
  evaluationDate: new Date(2026, 9, 9, 13, 30),
  openDecisionCodes: new Set([
    "housing-mapping",
    "condition-reference-date",
    "age-calendar",
    "nafaqa-minimum-amount",
  ]),
};
const withContext = (
  rule: EligibilityRuleSchema,
  data: Record<string, unknown>,
  stage?: EvaluationStage
) => evaluateEligibility(rule, data, stage, RICH);

describe("سياق الشروط لا يغيّر v1 ولا نمط النقاط في v2 (لقطة ذهبية)", () => {
  it("v1: الموزّع بسياق كامل (أحكام وحقائق بفترات وتاريخ مرجع) يطابق اللقطة القبلية تمامًا في 216 مدخلًا والمراحل الثلاث", () => {
    const now = computeGolden(withContext, policyTemplates);
    expect(now.hashes).toEqual(golden.hashes);
    expect(now.full).toEqual(golden.full);
  });

  it("v2 (قالبا بالنقاط): النتيجة بالسياق الكامل هي نفسها بلا سياق، ولا تُقرأ قيمة الحقيقة من ctx.facts بدل data", () => {
    const templates = policyTemplatesV2 as unknown as Record<string, EligibilityRuleSchema>;
    const plain = computeGolden(
      (rule, data, stage) => evaluateEligibility(rule, data, stage),
      templates
    );
    const rich = computeGolden(withContext, templates);
    expect(rich.hashes).toEqual(plain.hashes);
    expect(rich.full).toEqual(plain.full);
    // voteCategory يبقى مصدر عامل التصويت في v2 حين يُمرَّر مع سياق الشروط (T20).
    const data = {
      monthlyIncome: 1200,
      dependents: 4,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "healthy",
    };
    const committee = evaluateEligibility(policyTemplatesV2.nafaqa, data, "committee", {
      ...RICH,
      voteCategory: "unanimous",
    });
    expect(committee).toEqual(
      evaluateEligibility(policyTemplatesV2.nafaqa, data, "committee", {
        voteCategory: "unanimous",
      })
    );
  });
});

describe("currentJudgments: الأحدث غير المنسوخ لكل مفتاح ونطاق، ولا محو", () => {
  const row = (
    id: number,
    judgmentKey: string,
    result: JudgmentRowV2["result"],
    extra: Partial<JudgmentRowV2> = {}
  ): JudgmentRowV2 => ({
    id,
    judgmentKey,
    scope: "application",
    scopeRefId: null,
    result,
    evidenceIds: [id],
    supersedesJudgmentId: null,
    ...extra,
  });
  it("التصحيح ينسخ السابق، والنطاق والمرجع مفتاحان مستقلان، وعدد الأدلة من مصفوفة evidenceIds وحدها", () => {
    const rows = [
      row(1, "debt.default", "unknown"),
      row(2, "debt.default", "satisfied", { supersedesJudgmentId: 1, evidenceIds: [4, 5] }),
      row(3, "luxury", "not_satisfied", { scope: "person", scopeRefId: 8 }),
      row(4, "luxury", "partial", { scope: "person", scopeRefId: 9, evidenceIds: "غير مصفوفة" }),
      row(5, "debt.default", "not_satisfied", { supersedesJudgmentId: 2 }),
    ];
    expect(currentJudgments(rows)).toEqual([
      {
        id: 5,
        judgmentKey: "debt.default",
        scope: "application",
        scopeRefId: null,
        result: "not_satisfied",
        evidenceCount: 1,
      },
      {
        id: 3,
        judgmentKey: "luxury",
        scope: "person",
        scopeRefId: 8,
        result: "not_satisfied",
        evidenceCount: 1,
      },
      {
        id: 4,
        judgmentKey: "luxury",
        scope: "person",
        scopeRefId: 9,
        result: "partial",
        evidenceCount: 0,
      },
    ]);
    // ترتيب الإدخال لا يغيّر الناتج (حتمي).
    expect(currentJudgments([...rows].reverse())).toEqual(currentJudgments(rows));
    expect(currentJudgments([])).toEqual([]);
  });
});

describe("مفاتيح آثار (effectTaskKeys، كاتب effectKey الوحيد)", () => {
  it("إعادة التحقق لكل قرار، والتوجيه لكل نسخة وتوجيه، والتصعيد بمفتاح منع التكرار ضمن 160 حرفًا ويُستخرج منه مفتاح الحكم", () => {
    expect(effectTaskKeys.reverification(42)).toBe("reverification:42");
    expect(effectTaskKeys.guidance(7, "debt.negotiate")).toBe("guidance:7:debt.negotiate");
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const longKey = "ك".repeat(96);
    const key = effectTaskKeys.escalation(longKey, uuid);
    expect(key.length).toBeLessThanOrEqual(160);
    expect(escalationJudgmentKey(key)).toBe(longKey);
    expect(escalationJudgmentKey(effectTaskKeys.escalation("debt:default", uuid))).toBe(
      "debt:default"
    );
    expect(escalationJudgmentKey("reverification:42")).toBeNull();
    expect(escalationJudgmentKey(null)).toBeNull();
  });
});
