import { describe, expect, it } from "vitest";
import { evaluateEligibility, policyTemplates, type EligibilityRuleSchema } from "./rulesEngine";

describe("محرك معايير الاستحقاق", () => {
  it("يفصل التأهيل الأولي عن النقاط الداخلية للتصويت", () => {
    const result = evaluateEligibility(policyTemplates.nafaqa, {
      monthlyIncome: 3500,
      dependents: 6,
      age: 45,
      housingOwnership: "rent",
    });

    // v1: دخل 3,500 (شريحة 2,001–5,000) 20 + 6 معالين (6 فأكثر) 15 + عمر 45 (40–59) 7 + إيجار 10 = 52؛ الإضافي المحتمل: التصويت 25 + الصحة 10 (غائبة) = 35.
    expect(result.totalScore).toBe(52);
    expect(result.possibleAdditionalScore).toBe(35);
    expect(result.outcome).toBe("needs_review");
    expect(result.explanation).toContain("القرار النهائي");
  });

  it("لا يصدر تأهيلًا في مرحلة الدارس بينما يبقى عامل اللجنة قادرًا على تغيير النتيجة", () => {
    const result = evaluateEligibility(
      policyTemplates.nafaqa,
      {
        monthlyIncome: 1000,
        dependents: 4,
        age: 45,
        housingOwnership: "rent",
        healthStatus: "healthy",
      },
      "review"
    );
    // v1: دخل 1,000 (شريحة 0–2,000) 25 + 4 معالين (3–5) 10 + عمر 45 (40–59) 7 + إيجار 10 + سليم 0 = 52؛ الإضافي المحتمل: التصويت 25 وحده.
    expect(result.totalScore).toBe(52);
    expect(result.possibleAdditionalScore).toBe(25);
    expect(result.outcome).toBe("needs_review");
  });

  it("يمنع نتيجة آلية لحالة النفقة ذات الدخل الأعلى من 9,600", () => {
    const result = evaluateEligibility(policyTemplates.nafaqa, {
      monthlyIncome: 11000,
      dependents: 8,
      age: 65,
      housingOwnership: "rent",
    });

    expect(result.outcome).toBe("needs_review");
    expect(result.exceptions[0]).toContain("لا يحسب مبلغ نفقة تلقائيًا");
  });

  it("يشرح نقص البيانات بدل إخفاء سبب عدم التقييم", () => {
    const result = evaluateEligibility(policyTemplates.rent, { monthlyIncome: 2000 });
    expect(result.outcome).toBe("incomplete");
    expect(result.factors.some(factor => factor.status === "missing")).toBe(true);
  });

  it("لا يسمح لمعيار بلا عوامل أن يعطي تأهيلًا إيجابيًا", () => {
    const result = evaluateEligibility(policyTemplates.emergency, {});
    expect(result.outcome).toBe("needs_review");
    expect(result.explanation).toContain("لا يحتوي المعيار");
  });

  it("يرصد القيمة الواقعة خارج كل الشرائح ويحيلها دون تقريب ولا يعدها نقصًا (band-boundaries)", () => {
    const rule: EligibilityRuleSchema = {
      threshold: 10,
      publicDecisionNote: "",
      factors: [
        {
          id: "income",
          label: "الدخل",
          fieldId: "monthlyIncome",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          bands: [
            {
              id: "low",
              label: "0–2,000",
              min: 0,
              max: 2000,
              score: 20,
              explanation: "دخل محدود.",
            },
            {
              id: "mid",
              label: "2,001–5,000",
              min: 2001,
              max: 5000,
              score: 10,
              explanation: "دخل متوسط.",
            },
          ],
        },
      ],
    };
    for (const value of [2000.5, -1, 6000]) {
      const result = evaluateEligibility(rule, { monthlyIncome: value });
      expect(result.outcome).toBe("needs_review");
      expect(result.factors[0]).toMatchObject({
        status: "unmatched",
        score: null,
        effectType: "referral",
      });
      expect(result.totalScore).toBe(0);
      expect(result.effects).toEqual([
        expect.objectContaining({
          factorId: "income",
          type: "referral",
          message: expect.stringContaining("إحالة معتمدة"),
        }),
      ]);
    }
    const empty = evaluateEligibility(rule, { monthlyIncome: "" });
    expect(empty.outcome).toBe("incomplete");
    expect(empty.factors[0].status).toBe("missing");
    expect(empty.effects).toEqual([]);
  });

  it("يعامل القيمة الرقمية الفارغة بالمسافات أو غير المقروءة نقصًا لا إحالة (band-boundaries)", () => {
    for (const value of ["   ", "abc", Number.NaN]) {
      const result = evaluateEligibility(policyTemplates.nafaqa, {
        monthlyIncome: value,
        dependents: 6,
        age: 45,
        housingOwnership: "rent",
      });
      expect(result.outcome).toBe("incomplete");
      expect(result.factors.find(factor => factor.factorId === "income")?.status).toBe("missing");
      expect(result.effects.some(effect => effect.factorId === "income")).toBe(false);
    }
    const blankSelect = evaluateEligibility(policyTemplates.nafaqa, {
      monthlyIncome: 3500,
      dependents: 6,
      age: 45,
      housingOwnership: "  ",
    });
    expect(blankSelect.outcome).toBe("incomplete");
    expect(blankSelect.factors.find(factor => factor.factorId === "housing")?.status).toBe(
      "missing"
    );
  });

  it("يحيل إجابة اختيار غير منشورة بدل اعتبارها ناقصة", () => {
    const result = evaluateEligibility(policyTemplates.nafaqa, {
      monthlyIncome: 3500,
      dependents: 6,
      age: 45,
      housingOwnership: "shared",
    });
    expect(result.outcome).toBe("needs_review");
    expect(result.factors.find(factor => factor.factorId === "housing")?.status).toBe("unmatched");
    expect(
      result.effects.some(effect => effect.factorId === "housing" && effect.type === "referral")
    ).toBe(true);
  });

  it("يقدم النقص الإلزامي على الإحالة عند اجتماعهما", () => {
    const result = evaluateEligibility(policyTemplates.nafaqa, {
      monthlyIncome: 3500,
      dependents: 6,
      age: 15,
    });
    expect(result.outcome).toBe("incomplete");
    expect(result.factors.find(factor => factor.factorId === "age")?.status).toBe("unmatched");
    expect(result.factors.find(factor => factor.factorId === "housing")?.status).toBe("missing");
  });
});
