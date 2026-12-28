/**
 * الأحكام البشرية كما يقرؤها المحرك: الحكم يُقرأ بـ (judgmentKey، موضوع الشرط، null)
 * فلا يُطبَّق حكم بنطاق آخر ولا بمرجع لفرد أو بند قبل الجداول المالية، وناتج شرط الحكم يحمل subject وevaluationKind وjudgment بمفتاحه وإلزام دليله
 * ومفتاح إرشاده، وغيره بلا judgment.
 */
import { describe, expect, it } from "vitest";
import type { ConditionV2, JudgmentForEngine } from "@shared/rules/conditionsV2";
import { evaluateCondition, type ConditionInput } from "./conditions";
import { judgmentFor } from "./judgments";

const judgment = (id: number, extra: Partial<JudgmentForEngine> = {}): JudgmentForEngine => ({
  id,
  judgmentKey: "debt.unscheduled",
  scope: "application",
  scopeRefId: null,
  result: "satisfied",
  evidenceCount: 1,
  ...extra,
});
const input = (
  judgments: JudgmentForEngine[],
  extra: Partial<ConditionInput> = {}
): ConditionInput => ({
  data: {},
  facts: [],
  itemType: null,
  referenceDate: null,
  evaluationDate: null,
  judgments,
  ...extra,
});
const unscheduled: ConditionV2 = {
  id: "debts.condition.standing.unscheduled",
  label: "لم تُتفق للدين جدولة مع الدائن",
  sourceKey: "tpl.debts.cond.standing",
  subject: "application",
  strength: "unspecified",
  whenFalse: "refer",
  whenUnknown: "request_evidence",
  evaluation: {
    kind: "human_judgment",
    judgmentKey: "debt.unscheduled",
    requiresEvidence: true,
    guidanceSourceKey: "tpl.debts.cond.standing",
  },
};

describe("judgmentFor: المفتاح والنطاق والمرجع معًا", () => {
  it("يعيد الحكم المطابق للمفتاح والنطاق والمرجع null وحده، ولا يخلط نطاقًا آخر ولا مرجعًا لفرد", () => {
    const list = [
      judgment(1, { scope: "household" }),
      judgment(2, { scope: "application", scopeRefId: 5 }),
      judgment(3),
      judgment(4, { judgmentKey: "debt.other" }),
    ];
    expect(judgmentFor(list, "debt.unscheduled", "application", null)?.id).toBe(3);
    expect(judgmentFor(list, "debt.unscheduled", "household", null)?.id).toBe(1);
    expect(judgmentFor(list, "debt.unscheduled", "application", 5)?.id).toBe(2);
    expect(judgmentFor(list, "debt.unscheduled", "person", null)).toBeNull();
    expect(judgmentFor(list, "debt.missing", "application", null)).toBeNull();
    expect(judgmentFor([], "debt.unscheduled", "application", null)).toBeNull();
  });
});

describe("ناتج شرط الحكم البشري", () => {
  it("يحمل subject وevaluationKind = human_judgment وjudgment بمفتاحه وإلزام دليله ومفتاح إرشاده، والحكم المقروء بموضوع الشرط", () => {
    const outcome = evaluateCondition(
      unscheduled,
      input([judgment(7, { result: "not_satisfied" })])
    );
    expect(outcome).toMatchObject({
      subject: "application",
      evaluationKind: "human_judgment",
      judgment: {
        judgmentKey: "debt.unscheduled",
        requiresEvidence: true,
        guidanceSourceKey: "tpl.debts.cond.standing",
      },
      truth: "false",
      evidence: "sufficient",
      judgmentId: 7,
      effect: "refer",
    });
  });

  it("حكم بمرجع لفرد (scopeRefId) أو بنطاق غير موضوع الشرط لا يُطبَّق: الشرط غير معروف بطلب دليل", () => {
    const outcome = evaluateCondition(
      unscheduled,
      input([judgment(8, { scopeRefId: 3 }), judgment(9, { scope: "person" })])
    );
    expect(outcome).toMatchObject({
      truth: "unknown",
      evidence: "insufficient",
      effect: "request_evidence",
    });
    expect(outcome.judgmentId).toBeUndefined();
  });

  it("النتائج الأربع: متحقق true، وغير متحقق false، وجزئي partial، وغير معروف unknown؛ والحكم بلا دليل حين يُشترط دليله insufficient", () => {
    const truthOf = (result: JudgmentForEngine["result"], evidenceCount = 1) =>
      evaluateCondition(unscheduled, input([judgment(1, { result, evidenceCount })]));
    expect(truthOf("satisfied")).toMatchObject({
      truth: "true",
      effect: "none",
      evidence: "sufficient",
    });
    expect(truthOf("not_satisfied")).toMatchObject({ truth: "false", effect: "refer" });
    expect(truthOf("partial")).toMatchObject({ truth: "partial", effect: "inform" });
    expect(truthOf("unknown")).toMatchObject({ truth: "unknown", effect: "request_evidence" });
    expect(truthOf("satisfied", 0)).toMatchObject({ truth: "true", evidence: "insufficient" });
    const noEvidence = {
      ...unscheduled,
      evaluation: { ...unscheduled.evaluation, requiresEvidence: false },
    } as ConditionV2;
    expect(evaluateCondition(noEvidence, input([judgment(1, { evidenceCount: 0 })]))).toMatchObject(
      { evidence: "not_required", judgment: { requiresEvidence: false } }
    );
    expect(evaluateCondition(noEvidence, input([]))).toMatchObject({
      truth: "unknown",
      evidence: "not_required",
    });
  });

  it("شرط بتقييم غير الحكم البشري بلا judgment، ويحمل نوع تقييمه وموضوعه", () => {
    const fact: ConditionV2 = {
      ...unscheduled,
      id: "x",
      subject: "household",
      evaluation: { kind: "fact_boolean", factKey: "flag" },
    };
    const outcome = evaluateCondition(fact, input([judgment(1)], { data: { flag: true } }));
    expect(outcome).toMatchObject({
      subject: "household",
      evaluationKind: "fact_boolean",
      truth: "true",
    });
    expect(outcome).not.toHaveProperty("judgment");
    expect(outcome.judgmentId).toBeUndefined();
  });
});
