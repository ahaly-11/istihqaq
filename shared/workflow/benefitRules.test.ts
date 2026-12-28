import { describe, expect, it } from "vitest";
import { BENEFIT_RECIPIENT_TYPES, BENEFIT_RULE_TYPES, amountApprovalTier } from "./benefitRules";

describe("قاعدة المنفعة ومستوى الاعتماد", () => {
  it("amountApprovalTier بعتبة 1,200: فوقها higher بلا nafaqa-minimum-amount، وعندها standard بلا nafaqa-minimum-amount، ودونها standard مع nafaqa-minimum-amount", () => {
    expect(amountApprovalTier(1201, 1200)).toEqual({
      approvalTier: "higher",
      minimumPending: false,
    });
    expect(amountApprovalTier(1200, 1200)).toEqual({
      approvalTier: "standard",
      minimumPending: false,
    });
    expect(amountApprovalTier(1199.99, 1200)).toEqual({
      approvalTier: "standard",
      minimumPending: true,
    });
    expect(amountApprovalTier(3240, 1200)).toEqual({
      approvalTier: "higher",
      minimumPending: false,
    });
    expect(amountApprovalTier(1000, 1200)).toEqual({
      approvalTier: "standard",
      minimumPending: true,
    });
  });

  it("العتبة null: standard مع nafaqa-minimum-amount لكل مبلغ (الافتراض الأشد)", () => {
    for (const amount of [0, 1260, 1200, 3240, 35000])
      expect(amountApprovalTier(amount, null)).toEqual({
        approvalTier: "standard",
        minimumPending: true,
      });
  });

  it("الأنواع السبعة توسّع الثلاثة القديمة بترتيبها، والمستلمون الخمسة يضيفون الدائن", () => {
    expect(BENEFIT_RULE_TYPES.slice(0, 3)).toEqual(["fixed", "percentage", "caseworker_proposal"]);
    expect(BENEFIT_RULE_TYPES).toHaveLength(7);
    expect(BENEFIT_RECIPIENT_TYPES).toEqual([
      "applicant",
      "landlord",
      "service_provider",
      "committee_designated",
      "creditor",
    ]);
  });
});
