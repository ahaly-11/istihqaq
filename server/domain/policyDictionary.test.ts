import { describe, expect, it } from "vitest";
import { validatePolicyDictionaryBindings } from "./policyDictionary";
import type { EligibilityRuleSchema } from "../rulesEngine";

const rule: EligibilityRuleSchema = {
  threshold: 10,
  publicDecisionNote: "هذه قراءة أولية فقط.",
  factors: [
    {
      id: "income",
      fieldId: "monthlyIncome",
      label: "الدخل الشهري",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      bands: [{ id: "low", label: "دخل محدود", min: 0, score: 10, explanation: "يستخدم للدراسة." }],
    },
  ],
};

describe("ربط سياسة التتبع بقاموس المفاهيم", () => {
  it("يقبل المفهوم النشط عندما يطابق نوع السؤال", () => {
    expect(
      validatePolicyDictionaryBindings(
        [{ key: "monthlyIncome", name: "إجمالي الدخل الشهري", kind: "numeric_band" }],
        rule
      )
    ).toBeNull();
  });

  it("يرفض مفهومًا غير موجود أو موقوفًا", () => {
    expect(validatePolicyDictionaryBindings([], rule)).toContain("غير موجود أو موقوف");
  });

  it("يرفض تحويل مفهوم اختياري إلى نطاق رقمي", () => {
    expect(
      validatePolicyDictionaryBindings(
        [{ key: "monthlyIncome", name: "نوع السكن", kind: "select" }],
        rule
      )
    ).toContain("لا يطابق مفهوم");
  });
});
