/**
 * المشتركة
 * - رمز الخيار غير المربوط من مفهوم الحقل الفعلي (housingOwnership في قالب housingType في القاموس المبدئي →)
 *   وكل رمز ينتجه unmappedDecisionCode بند قائم في سجل القرارات، ومنه يُشتق unmapped_option (isDictionaryDecisionCode).
 * - هدف الحكم ونطاقه من تعريف الشرط في النسخة (judgmentTargetFor وjudgmentScopeError)، لا من مدخل المستخدم.
 */
import { describe, expect, it } from "vitest";
import {
  DICTIONARY_CONCEPT_DECISION_CODES,
  DICTIONARY_DECISION_CODE,
  conceptDecisionCode,
  isDictionaryDecisionCode,
  unmappedDecisionCode,
} from "@shared/rules/dictionaryV2";
import {
  judgmentScopeError,
  judgmentTargetFor,
  judgmentTargetsOf,
} from "@shared/rules/conditionsV2";
import { DECISION_REGISTER_SEEDS } from "../domain/decisionRegister";
import { resolveOptionMapping } from "../domain/dictionaryMapping";
import { policyTemplatesV2 } from "../rulesEngine";

const registered = new Set(DECISION_REGISTER_SEEDS.map(seed => seed.code));

describe("رمز الخيار غير المربوط من مفهوم الحقل الفعلي، وكل رمز بند قائم في السجل", () => {
  it("حقل السكن بمفتاحيه الفعليين (قالب والقاموس المبدئي) يعطي housing-mapping، ولا مفتاح اصطلاحي غير موجود", () => {
    const housing = policyTemplatesV2.nafaqa.factors.find(factor => factor.id === "housing")!;
    expect(housing.fieldId).toBe("housingOwnership");
    expect(unmappedDecisionCode(housing.fieldId)).toBe("housing-mapping");
    expect(unmappedDecisionCode("housingType")).toBe("housing-mapping");
    expect(conceptDecisionCode("housing_type")).toBeNull();
  });

  it("حقل بلا بند ربط لمفهومه (الصحة والعمل والحالة الاجتماعية) يأخذ category-names الأصل، ولا يُخترع رمز category-names-{fieldKey}", () => {
    for (const fieldKey of [
      "healthStatus",
      "employmentStatus",
      "maritalStatus",
      "constructor",
      "__proto__",
    ]) {
      expect(conceptDecisionCode(fieldKey), fieldKey).toBeNull();
      expect(unmappedDecisionCode(fieldKey), fieldKey).toBe(DICTIONARY_DECISION_CODE);
    }
  });

  it("كل رمز يمكن أن ينتجه unmappedDecisionCode بند قائم في بذور السجل", () => {
    for (const code of [
      ...Object.values(DICTIONARY_CONCEPT_DECISION_CODES),
      DICTIONARY_DECISION_CODE,
    ])
      expect(registered.has(code), code).toBe(true);
  });

  it("resolveOptionMapping بمفتاح الحقل الفعلي: «ملك بالتقسيط» بلا صف ربط يعطي housing-mapping، وصف برمز مفتوح معلّق، وصف معتمد مربوط", () => {
    const mappings = [
      { fieldKey: "housingOwnership", sourceOptionId: "owned", targetBandId: "owned" },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "development_housing",
        targetBandId: "installment",
        decisionCode: "housing-mapping",
      },
    ];
    const open = new Set(["housing-mapping"]);
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "owned_installment",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "unmapped", decisionCode: "housing-mapping" });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "development_housing",
        openDecisionCodes: open,
      })
    ).toEqual({
      kind: "pending_decision",
      targetBandId: "installment",
      decisionCode: "housing-mapping",
    });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "owned",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "mapped", targetBandId: "owned" });
  });

  it("isDictionaryDecisionCode: بند ربط الخيارات العام وبنود المفاهيم وحدها، ولا رموز القرار الأخرى", () => {
    expect(isDictionaryDecisionCode("category-names")).toBe(true);
    expect(isDictionaryDecisionCode("housing-mapping")).toBe(true);
    for (const code of ["age-calendar", "nafaqa-minimum-amount", "category-names-extra", "housing"])
      expect(isDictionaryDecisionCode(code), code).toBe(false);
  });
});

describe("هدف الحكم ونطاقه من تعريف الشرط في النسخة", () => {
  const judgment = (
    judgmentKey: string,
    requiresEvidence: boolean,
    guidanceSourceKey = `tpl.debts.cond.4:${judgmentKey}`
  ) => ({ kind: "human_judgment", judgmentKey, requiresEvidence, guidanceSourceKey });
  const rule = {
    schemaVersion: 2,
    conditions: [
      {
        id: "debt.unscheduled",
        label: "بلا جدولة",
        sourceKey: "tpl.debts.cond.4:debt.2",
        subject: "application",
        strength: "mandatory",
        evaluation: judgment("debt.unscheduled", true),
      },
      {
        id: "debt.age",
        label: "عمر الدين",
        sourceKey: "tpl.debts.cond.4:debt.2",
        subject: "application",
        strength: "mandatory",
        evaluation: { kind: "fact_boolean", factKey: "debtOld" },
      },
      {
        id: "debt.size",
        label: "كبير مقارنة",
        sourceKey: "tpl.debts.cond.4:debt.6",
        subject: "household",
        strength: "non_binding",
        evaluation: judgment("debt.size", false),
      },
    ],
    controls: [
      {
        id: "luxury",
        label: "الكماليات",
        sourceKey: "tpl.debts.ctl.1:c1",
        subject: "person",
        strength: "unspecified",
        direction: "unspecified",
        evaluation: judgment("debt.size", true),
      },
    ],
  };

  it("judgmentTargetsOf يجمع الشروط ثم الضوابط بتقييم human_judgment وحدها، وغير v2 أو بلا شروط = []", () => {
    expect(
      judgmentTargetsOf(rule).map(target => [target.kind, target.id, target.judgmentKey])
    ).toEqual([
      ["condition", "debt.unscheduled", "debt.unscheduled"],
      ["condition", "debt.size", "debt.size"],
      ["control", "luxury", "debt.size"],
    ]);
    expect(judgmentTargetsOf({ ...rule, schemaVersion: 1 })).toEqual([]);
    expect(judgmentTargetsOf(null)).toEqual([]);
    expect(judgmentTargetsOf(policyTemplatesV2.nafaqa)).toEqual([]);
  });

  it("judgmentTargetFor: الموضوع والإرشاد من أول تعريف، والدليل إلزامي إن طلبه أي تعريف (الأشد)، ومفتاح غير معرّف = null", () => {
    expect(judgmentTargetFor(rule, "debt.unscheduled")).toMatchObject({
      subject: "application",
      requiresEvidence: true,
      guidanceSourceKey: "tpl.debts.cond.4:debt.unscheduled",
      label: "بلا جدولة",
    });
    expect(judgmentTargetFor(rule, "debt.size")).toMatchObject({
      subject: "household",
      requiresEvidence: true,
    });
    expect(judgmentTargetFor(rule, "debt.age")).toBeNull();
    expect(judgmentTargetFor(rule, "unknown")).toBeNull();
  });

  it("judgmentScopeError: النطاق يساوي موضوع الشرط، وscopeRefId مرفوض في (لا جداول أفراد ولا بنود قبل الجداول المالية)", () => {
    const target = judgmentTargetFor(rule, "debt.unscheduled");
    expect(judgmentScopeError(target, { scope: "application" })).toBeNull();
    expect(judgmentScopeError(target, { scope: "application", scopeRefId: null })).toBeNull();
    expect(judgmentScopeError(target, { scope: "household" })).toContain("موضوع الشرط");
    expect(judgmentScopeError(target, { scope: "application", scopeRefId: 7 })).toContain(
      "مرجع لفرد أو بند"
    );
    expect(
      judgmentScopeError(judgmentTargetFor(rule, "debt.size"), { scope: "person", scopeRefId: 4 })
    ).toContain("موضوع الشرط");
    expect(judgmentScopeError(null, { scope: "application" })).toContain("لا يعرّف");
  });
});
