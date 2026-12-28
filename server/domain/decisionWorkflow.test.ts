import { describe, expect, it } from "vitest";
import { validatePolicyRule } from "./policyValidation";
import { policyTemplates } from "../rulesEngine";

describe("معايير السياسة قبل الحفظ", () => {
  it("لا يسمح بحفظ معيار فارغ أو مكرر", () => {
    expect(validatePolicyRule(policyTemplates.nafaqa)).toBeNull();
    expect(validatePolicyRule({ ...policyTemplates.nafaqa, factors: [] })).toContain("عامل تقييم");
    const duplicated = structuredClone(policyTemplates.nafaqa);
    duplicated.factors[1]!.fieldId = duplicated.factors[0]!.fieldId;
    expect(validatePolicyRule(duplicated)).toContain("تكرار");
  });
});
