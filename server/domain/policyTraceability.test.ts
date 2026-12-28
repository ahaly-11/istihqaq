import { describe, expect, it } from "vitest";
import { evaluateEligibility, type EligibilityRuleSchema } from "../rulesEngine";
import { getPolicyQualityWarnings, validatePolicyTraceability } from "./policyValidation";

const source = [
  {
    sourceKey: "rent-policy",
    title: "لائحة دعم الإيجار",
    institutionalInterpretation: "تحدد أثر الدخل في دراسة طلب الإيجار.",
    executionMode: "automatic" as const,
  },
];

function rule(
  effectType: "score" | "hard_block" | "referral" | "evidence_request" = "score"
): EligibilityRuleSchema {
  return {
    threshold: 10,
    publicDecisionNote: "ملاحظة للنشر.",
    factors: [
      {
        id: "income",
        fieldId: "monthlyIncome",
        label: "الدخل الشهري",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        sourceKey: "rent-policy",
        matchPolicy: "unique",
        bands: [
          {
            id: "low",
            label: "حتى 2,800",
            min: 0,
            max: 2800,
            score: 10,
            explanation: "دخل محدود.",
            effect: { type: effectType, message: "أثر واضح." },
          },
          {
            id: "high",
            label: "2,801 فأكثر",
            min: 2801,
            score: 0,
            explanation: "دخل أعلى.",
            effect: { type: "score", message: "لا تضيف هذه الشريحة نقاطًا." },
          },
        ],
      },
    ],
  };
}

describe("قابلية تتبع وسياسات أثر القواعد", () => {
  it("يرفض نشر سياسة بلا مصدر أو أثر واضح", () => {
    const missingSource = rule();
    missingSource.factors[0].sourceKey = "";
    expect(validatePolicyTraceability(missingSource, source)).toContain("ربطًا بمصدر");

    const missingEffect = rule();
    missingEffect.factors[0].bands[0].effect = undefined;
    expect(validatePolicyTraceability(missingEffect, source)).toContain("تحديد أثرها");
  });

  it("يرصد فجوة رقمية تمنع نشر نسخة قابلة للتتبع", () => {
    const gapped = rule();
    gapped.factors[0].bands[1].min = 3501;
    expect(getPolicyQualityWarnings(gapped)[0]).toContain("فجوة");
    expect(validatePolicyTraceability(gapped, source)).toContain("فجوة");
  });

  it("يمنع نمط مطابقة غير منفذ بدل نسب نتيجة غير حقيقية إلى النظام", () => {
    const unsupported = rule();
    unsupported.factors[0].matchPolicy = "collect";
    // الرسالة تقول «غير متاح في هذا الإصدار» بلا أي مصطلح داخلي.
    expect(validatePolicyTraceability(unsupported, source)).toContain("غير متاح في هذا الإصدار");
  });

  it("يطبق أثر المانع والإحالة وطلب الدليل بدل افتراض النقاط", () => {
    expect(evaluateEligibility(rule("hard_block"), { monthlyIncome: 2000 }).outcome).toBe(
      "ineligible"
    );
    expect(evaluateEligibility(rule("referral"), { monthlyIncome: 2000 }).outcome).toBe(
      "needs_review"
    );
    expect(evaluateEligibility(rule("evidence_request"), { monthlyIncome: 2000 }).outcome).toBe(
      "incomplete"
    );
  });
});
