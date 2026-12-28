/**
 * الضوابط v2: الضابط يُقيَّم بالطبقات الثلاث ويُعرض باتجاهه وقوته، ولا أثر له ولا نقاط ولا منع، واتجاه ضوابط القوالب غير محدد حتى
 * يُعتمد.
 */
import { describe, expect, it } from "vitest";
import type { ControlV2, JudgmentForEngine } from "@shared/rules/conditionsV2";
import {
  CONDITION_PROGRAM_PRODUCTS,
  CONDITION_PROGRAM_SOURCES,
  conditionProgramTemplates,
} from "@shared/fixtures/programs/conditionPrograms";
import type { ConditionInput } from "./conditions";
import { evaluateControl } from "./controls";

const input = (extra: Partial<ConditionInput> = {}): ConditionInput => ({
  data: {},
  facts: [],
  itemType: null,
  referenceDate: null,
  evaluationDate: null,
  judgments: [],
  ...extra,
});
const judged = (judgmentKey: string, result: JudgmentForEngine["result"]): JudgmentForEngine => ({
  id: 11,
  judgmentKey,
  scope: "application",
  scopeRefId: null,
  result,
  evidenceCount: 0,
});
const luxury: ControlV2 = {
  id: "debts.control.luxury",
  label: "صُرف معظم المبلغ في كماليات.",
  sourceKey: "tpl.debts.ctl.luxury",
  subject: "application",
  direction: "opposing",
  strength: "mandatory",
  evaluation: {
    kind: "human_judgment",
    judgmentKey: "debts.control.luxury",
    requiresEvidence: false,
    guidanceSourceKey: "tpl.debts.ctl.luxury",
  },
};

describe("evaluateControl: لا أثر ولا نقاط ولا منع (control-effects)", () => {
  it("ضابط «نعم» أو «لا» ولو بقوة ملزم: بلا effect، ويحمل اتجاهه وقوته وموضوعه ونوع تقييمه وطلب الحكم", () => {
    for (const result of ["satisfied", "not_satisfied", "unknown"] as const) {
      const outcome = evaluateControl(
        luxury,
        input({ judgments: [judged("debts.control.luxury", result)] })
      );
      expect(outcome).not.toHaveProperty("effect");
      expect(outcome).toMatchObject({
        direction: "opposing",
        strength: "mandatory",
        subject: "application",
        evaluationKind: "human_judgment",
        judgment: {
          judgmentKey: "debts.control.luxury",
          requiresEvidence: false,
          guidanceSourceKey: "tpl.debts.ctl.luxury",
        },
        judgmentId: 11,
      });
    }
    expect(
      evaluateControl(luxury, input({ judgments: [judged("debts.control.luxury", "satisfied")] }))
        .truth
    ).toBe("true");
    expect(evaluateControl(luxury, input())).toMatchObject({
      truth: "unknown",
      evidence: "not_required",
    });
  });

  it("الانطباق مستقل: ضابط تعويض التأمين في ضرر لا يؤمَّن عليه غير منطبق، وبلا معرفة القابلية مجهول", () => {
    const insurance = conditionProgramTemplates.emergency.controls.find(
      item => item.sourceKey === "tpl.emergency.ctl.insurance_payout"
    )!;
    expect(evaluateControl(insurance, input({ data: { incidentInsurable: false } }))).toMatchObject(
      { applicability: "not_applicable" }
    );
    expect(evaluateControl(insurance, input())).toMatchObject({ applicability: "unknown" });
    expect(evaluateControl(insurance, input({ data: { incidentInsurable: true } }))).toMatchObject({
      applicability: "applicable",
      truth: "unknown",
    });
  });

  it("ضابط بقرار معلّق عليه في النسخة: decisionCode للعرض وحقيقة مجهولة، وبلا أثر", () => {
    const outcome = evaluateControl(
      luxury,
      input({ judgments: [judged("debts.control.luxury", "satisfied")] }),
      { decisionCode: "condition-strength" }
    );
    expect(outcome).toMatchObject({ truth: "unknown", decisionCode: "condition-strength" });
    expect(outcome).not.toHaveProperty("effect");
  });

  it("ضابط بحقيقة منطقية: «لا» تبقى «لا» بلا منع", () => {
    const fact: ControlV2 = {
      ...luxury,
      id: "k",
      evaluation: { kind: "fact_boolean", factKey: "flag" },
    };
    expect(evaluateControl(fact, input({ data: { flag: false } }))).toMatchObject({
      applicability: "applicable",
      truth: "false",
      evaluationKind: "fact_boolean",
    });
    expect(evaluateControl(fact, input({ data: { flag: false } }))).not.toHaveProperty("judgment");
  });
});

describe("ضوابط القوالب: نص كل ضابط ومفتاح مصدره وترتيبه، واتجاهها وقوتها غير محددين حتى يُعتمدا", () => {
  const EXPECTED_CONTROLS = {
    debts: ["lost_income", "luxury", "creditor_discount", "sellable_assets", "guarantor"],
    renovation: ["vulnerable_member", "cosmetic", "repeated"],
    health: ["equivalent_treatment", "recurring", "companion", "elective"],
    emergency: ["insurance_payout", "other_aid", "deliberate"],
  } as const;
  it.each(CONDITION_PROGRAM_PRODUCTS.map(product => [product] as const))("%s", product => {
    const template = conditionProgramTemplates[product];
    const rows = CONDITION_PROGRAM_SOURCES[product].controls;
    expect(rows.map(row => [row.number, row.sourceKey])).toEqual(
      EXPECTED_CONTROLS[product].map((key, index) => [index + 1, `tpl.${product}.ctl.${key}`])
    );
    expect(template.controls.map(control => [control.sourceKey, control.label])).toEqual(
      rows.map(row => [row.sourceKey, row.textAr])
    );
    for (const control of template.controls) {
      // الألفاظ التقييمية لا تمنح بذاتها تفسيرًا آليًا.
      expect([control.direction, control.strength], control.id).toEqual([
        "unspecified",
        "unspecified",
      ]);
      expect(control.evaluation, control.id).toMatchObject({
        kind: "human_judgment",
        judgmentKey: control.id,
        guidanceSourceKey: control.sourceKey,
        requiresEvidence: false,
      });
      expect(Object.keys(control).sort()).toEqual(
        expect.not.arrayContaining(["effects", "points", "whenFalse", "score"])
      );
    }
  });
});
