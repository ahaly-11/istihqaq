import { describe, expect, it } from "vitest";
import {
  benefitApprovalProgress,
  nextBenefitApprovalOrder,
  proposalDecisionCodes,
} from "./benefitApproval";

describe("سجل اعتماد اقتراح المنفعة", () => {
  it("يسجل اعتمادين متسلسلين من مستخدمين مختلفين فقط", () => {
    const first = [{ approvalOrder: 1, approvedByUserId: 10 }];
    expect(nextBenefitApprovalOrder([], 10)).toBe(1);
    expect(nextBenefitApprovalOrder(first, 10)).toContain("نفسه");
    expect(nextBenefitApprovalOrder(first, 20)).toBe(2);
    expect(
      nextBenefitApprovalOrder([...first, { approvalOrder: 2, approvedByUserId: 20 }], 30)
    ).toContain("اكتمل");
  });

  it("يعرض اكتمال الاعتماد كمعلومة سابقة للصرف لا كأمر مالي", () => {
    expect(benefitApprovalProgress([{ approvalOrder: 1, approvedByUserId: 10 }])).toEqual({
      recorded: 1,
      required: 2,
      complete: false,
    });
    expect(
      benefitApprovalProgress([
        { approvalOrder: 1, approvedByUserId: 10 },
        { approvalOrder: 2, approvedByUserId: 20 },
      ]).complete
    ).toBe(true);
  });
});

describe("رموز الحجب المختومة على الاقتراح", () => {
  it("proposalDecisionCodes: مصفوفة pendingDecisionCodes إن كانت نصوصًا، وإلا [pendingDecisionCode] للصف القديم، وإلا []، ويتجاهل غير النصي", () => {
    expect(
      proposalDecisionCodes({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
      })
    ).toEqual(["nafaqa-minimum-amount", "nafaqa-multiplier"]);
    expect(
      proposalDecisionCodes({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionCodes: null,
      })
    ).toEqual(["nafaqa-minimum-amount"]);
    expect(
      proposalDecisionCodes({ pendingDecisionCode: null, pendingDecisionCodes: null })
    ).toEqual([]);
    expect(
      proposalDecisionCodes({
        pendingDecisionCode: null,
        pendingDecisionCodes: ["nafaqa-multiplier", 7, null, "", "nafaqa-multiplier"],
      })
    ).toEqual(["nafaqa-multiplier"]);
    // مصفوفة فارغة مختومة صراحة: لا رمز، ولو بقي pendingDecisionCode من صف قديم.
    expect(
      proposalDecisionCodes({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionCodes: [],
      })
    ).toEqual([]);
    expect(
      proposalDecisionCodes({
        pendingDecisionCode: "nafaqa-minimum-amount",
        pendingDecisionCodes: "nafaqa-minimum-amount",
      })
    ).toEqual(["nafaqa-minimum-amount"]);
  });
});
