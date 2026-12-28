import { describe, expect, it } from "vitest";
import { validateApplicationAgainstPolicy } from "./domain/applicationValidation";
import { validatePolicyRule } from "./domain/policyValidation";
import { evaluateEligibility, type EligibilityRuleSchema } from "./rulesEngine";

describe("حواجز التدقيق العدائي بعد المعالجة", () => {
  it("يرفض معيارًا بعتبة غير قابلة للبلوغ ونطاقات متداخلة قبل أن يصبح ترتيبها مؤثرًا", () => {
    const rule: EligibilityRuleSchema = {
      threshold: 100,
      publicDecisionNote: "اختبار تدقيقي",
      factors: [
        {
          id: "income",
          fieldId: "monthlyIncome",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          bands: [
            {
              id: "first",
              label: "من 0 إلى 100",
              min: 0,
              max: 100,
              score: 10,
              explanation: "الأولى",
            },
            {
              id: "second",
              label: "من 50 إلى 200",
              min: 50,
              max: 200,
              score: 20,
              explanation: "الثانية",
            },
          ],
        },
      ],
    };
    expect(validatePolicyRule(rule)).toContain("تداخل");
    expect(evaluateEligibility(rule, { monthlyIncome: 60 }).totalScore).toBe(10);
  });

  it("يرفض قيم طلب سالبة وغير واقعية حتى عند حضور الحقول والمرفقات المطلوبة", () => {
    const schema = {
      fields: [
        {
          id: "monthlyIncome",
          label: "الدخل",
          kind: "numeric_band" as const,
          stage: "applicant",
          required: true,
        },
      ],
      requiredDocuments: ["identity"],
    };
    const check = (monthlyIncome: unknown) =>
      validateApplicationAgainstPolicy({ monthlyIncome }, ["identity"], schema);
    expect(check(500).valid).toBe(true);
    for (const value of [-500, "-1", "x", Number.NaN]) {
      const result = check(value);
      expect(result.valid, String(value)).toBe(false);
      expect(result.message).toContain("الدخل");
    }
  });
});
