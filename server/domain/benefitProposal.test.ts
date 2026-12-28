import { describe, expect, it } from "vitest";
import {
  amountPolicyOf,
  benefitTableIssue,
  calculateBenefit,
  classificationAmount,
  committeePresentedAmount,
  gapAfterInsurance,
  proposedAmountWithinCap,
  stampedDecisionCodes,
  validateBenefitRule,
} from "./benefitProposal";

describe("محرك المنفعة والسقف", () => {
  it("يطبق سقف 15000 على مبلغ محسوب 19700", () => {
    expect(
      calculateBenefit({ benefitType: "fixed", fixedAmount: 19700, capAmount: 15000 }, {})
    ).toEqual({
      calculatedAmount: 19700,
      cappedAmount: 15000,
      capApplied: true,
      needsCaseworkerAmount: false,
    });
  });

  it("يبقي المنفعة النسبية منفصلة عن قرار الأهلية ويعتمد قيمة الأساس المحددة", () => {
    expect(
      calculateBenefit(
        {
          benefitType: "percentage",
          percentageRate: 10,
          sourceFieldKey: "rentArrears",
          capAmount: 15000,
        },
        { rentArrears: 197000 }
      )
    ).toMatchObject({ calculatedAmount: 19700, cappedAmount: 15000, capApplied: true });
  });

  it("يرفض تجاوز الاقتراح للسقف دائمًا ولا يقبل سبب استثناء نصيًا (cap-scope وcommittee-authority)", () => {
    expect(
      proposedAmountWithinCap({ amount: 16500, cappedAmount: 15000, capAmount: 15000 })
    ).toContain("سقف");
    const withReason = {
      amount: 16500,
      cappedAmount: 15000,
      capAmount: 15000,
      exceptionReason: "ضرورة موثقة تجاوزت السقف الاعتيادي",
    };
    expect(proposedAmountWithinCap(withReason)).toContain("نسخة سياسة جديدة معتمدة");
    expect(proposedAmountWithinCap({ amount: 16500, cappedAmount: 15000 })).toContain(
      "نسخة سياسة جديدة معتمدة"
    );
    expect(
      proposedAmountWithinCap({ amount: 15000, cappedAmount: 15000, capAmount: 15000 })
    ).toBeNull();
  });

  it("يفرض سقف القاعدة على الاقتراح اليدوي أيضًا", () => {
    expect(
      calculateBenefit({ benefitType: "caseworker_proposal", capAmount: 15000 }, {})
    ).toMatchObject({ cappedAmount: null, needsCaseworkerAmount: true });
    expect(
      proposedAmountWithinCap({ amount: 18750, cappedAmount: null, capAmount: 15000 })
    ).toContain("سقف المنفعة (15000.00)");
    expect(
      proposedAmountWithinCap({ amount: 11250, cappedAmount: null, capAmount: 15000 })
    ).toBeNull();
    expect(
      proposedAmountWithinCap({ amount: 18750, cappedAmount: null, capAmount: null })
    ).toBeNull();
    expect(() =>
      calculateBenefit({ benefitType: "caseworker_proposal", capAmount: -1 }, {})
    ).toThrow("سقف");
  });

  it("يفرض تحديد المستفيد والتحقق منه، والاعتماد الثنائي معامل في القاعدة لا شرط", () => {
    expect(
      validateBenefitRule({ benefitType: "fixed", fixedAmount: 19700, capAmount: 15000 })
    ).toContain("المستفيد");
    expect(
      validateBenefitRule({
        benefitType: "fixed",
        fixedAmount: 19700,
        capAmount: 15000,
        recipientType: "landlord",
        recipientVerificationRequired: false,
        dualApprovalRequired: true,
      })
    ).toContain("التحقق");
    expect(
      validateBenefitRule({
        benefitType: "fixed",
        fixedAmount: 19700,
        capAmount: 15000,
        recipientType: "landlord",
        recipientVerificationRequired: true,
        dualApprovalRequired: false,
      })
    ).toBeNull();
    expect(
      validateBenefitRule({
        benefitType: "fixed",
        fixedAmount: 19700,
        capAmount: 15000,
        recipientType: "landlord",
        recipientVerificationRequired: true,
        dualApprovalRequired: true,
      })
    ).toBeNull();
  });
});

describe("قاعدة المنفعة للأنواع الأربعة الجديدة", () => {
  const base = {
    recipientType: "landlord" as const,
    recipientVerificationRequired: true,
    dualApprovalRequired: false,
  };

  it("validateBenefitRule: التصنيف المشروط يشترط مفتاح قيمة العقد والسقف اختياري (rent-amount-basis)، وترتيب النصف لنمطه وحده، والجدول شهري، والدائن مستلم مقبول", () => {
    // «قيمة العقد كاملة أو نصفها» بلا سقف إضافي، فالقاعدة بلا سقف صالحة.
    expect(
      validateBenefitRule({
        benefitType: "classification_conditional",
        sourceFieldKey: "annualRent",
        ...base,
      })
    ).toBeNull();
    expect(
      validateBenefitRule({
        benefitType: "classification_conditional",
        sourceFieldKey: "annualRent",
        capAmount: -1,
        ...base,
      })
    ).toContain("سقف");
    expect(
      validateBenefitRule({ benefitType: "classification_conditional", capAmount: 22500, ...base })
    ).toContain("مفتاح");
    expect(
      validateBenefitRule({
        benefitType: "classification_conditional",
        sourceFieldKey: "annualRent",
        capAmount: 22500,
        halfOrder: "min_of_half",
        ...base,
      })
    ).toBeNull();
    expect(
      validateBenefitRule({
        benefitType: "committee_amount_within_cap",
        capAmount: 15000,
        halfOrder: "half_of_min",
        ...base,
      })
    ).toContain("ترتيب النصف");
    expect(validateBenefitRule({ benefitType: "table_lookup", ...base })).toContain("شهري");
    expect(
      validateBenefitRule({ benefitType: "table_lookup", period: "annual", ...base })
    ).toContain("شهري");
    expect(
      validateBenefitRule({ benefitType: "table_lookup", period: "monthly", ...base })
    ).toBeNull();
    expect(
      validateBenefitRule({
        benefitType: "committee_amount_within_cap",
        capAmount: 30000,
        period: "one_time",
        recipientType: "creditor",
        recipientVerificationRequired: true,
        dualApprovalRequired: true,
      })
    ).toBeNull();
  });

  it("قاعدة التصنيف المشروط للإيجار تُصرف للمؤجر وحده بعد التحقق منه (rent-amount-basis)", () => {
    const rent = {
      benefitType: "classification_conditional" as const,
      sourceFieldKey: "annualRent",
      capAmount: 22500,
      recipientVerificationRequired: true,
      dualApprovalRequired: false,
    };
    for (const recipientType of [
      "applicant",
      "service_provider",
      "committee_designated",
      "creditor",
    ] as const) {
      const message = validateBenefitRule({ ...rent, recipientType });
      expect(message).toContain("المؤجر");
      expect(message).not.toMatch(/[A-Za-z]/);
    }
    expect(validateBenefitRule({ ...rent, recipientType: "landlord" })).toBeNull();
    expect(
      validateBenefitRule({ benefitType: "gap_after_insurance", capAmount: 15000, ...base })
    ).toBeNull();
    // لا شرط على الاعتماد المزدوج: معامل.
    expect(
      validateBenefitRule({
        benefitType: "gap_after_insurance",
        ...base,
        dualApprovalRequired: true,
      })
    ).toBeNull();
  });

  it("المعامل × الأقل بين العقد والسقف افتراضًا، والبديل الأقل بين نصف العقد والسقف، ولا يستحق صفر", () => {
    expect(
      classificationAmount({
        classification: "half",
        sourceValue: 22500,
        capAmount: 15000,
        halfOrder: "half_of_min",
      })
    ).toEqual({ factor: 0.5, calculatedAmount: 11250, cappedAmount: 7500, capApplied: true });
    expect(
      classificationAmount({
        classification: "half",
        sourceValue: 22500,
        capAmount: 15000,
        halfOrder: "min_of_half",
      })
    ).toEqual({ factor: 0.5, calculatedAmount: 11250, cappedAmount: 11250, capApplied: false });
    expect(
      classificationAmount({
        classification: "half",
        sourceValue: 22500,
        capAmount: 15000,
        halfOrder: null,
      })?.cappedAmount
    ).toBe(7500);
    expect(
      classificationAmount({
        classification: "full",
        sourceValue: 13500,
        capAmount: 15000,
        halfOrder: null,
      })
    ).toEqual({ factor: 1, calculatedAmount: 13500, cappedAmount: 13500, capApplied: false });
    expect(
      classificationAmount({
        classification: "not_eligible",
        sourceValue: 13500,
        capAmount: 15000,
        halfOrder: null,
      })?.cappedAmount
    ).toBe(0);
    expect(
      classificationAmount({
        classification: null,
        sourceValue: 13500,
        capAmount: 15000,
        halfOrder: null,
      })
    ).toBeNull();
    expect(
      classificationAmount({
        classification: "full",
        sourceValue: undefined,
        capAmount: 15000,
        halfOrder: null,
      })
    ).toBeNull();
  });

  it("الفارق بعد التأمين = الأكبر بين صفر ومجموع المثبت ناقص مجموع التعويض لبنود خسارة الحادث غير المزالة", () => {
    expect(
      gapAfterInsurance([
        {
          itemType: "incident_loss",
          provenAmount: "11800.00",
          insuranceCompensation: "3500.00",
          removedAt: null,
        },
      ])
    ).toBe(8300);
    expect(
      gapAfterInsurance([
        {
          itemType: "incident_loss",
          provenAmount: "2900.00",
          insuranceCompensation: "5200.00",
          removedAt: null,
        },
      ])
    ).toBe(0);
    expect(
      gapAfterInsurance([
        {
          itemType: "incident_loss",
          provenAmount: "11800.00",
          insuranceCompensation: null,
          removedAt: new Date(),
        },
        {
          itemType: "appliance",
          provenAmount: "4100.00",
          insuranceCompensation: null,
          removedAt: null,
        },
      ])
    ).toBeNull();
  });

  it("المعروض لـ committee_amount_within_cap: الأقل بين مجموع البنود المعتمدة في جولة القرار الساري والمبلغ الموصى به، والمرفوض لا يُجمع", () => {
    const items = [
      { decision: "rejected", approvedAmount: "7700.00", decidedInRoundId: 7, removedAt: null },
      { decision: "approved", approvedAmount: "3900.00", decidedInRoundId: 7, removedAt: null },
    ];
    expect(committeePresentedAmount({ recommendedAmount: "11600.00", roundId: 7, items })).toBe(
      "3900.00"
    );
    expect(
      committeePresentedAmount({
        recommendedAmount: "11250.00",
        roundId: 7,
        items: [
          {
            decision: "approved",
            approvedAmount: "13500.00",
            decidedInRoundId: 7,
            removedAt: null,
          },
        ],
      })
    ).toBe("11250.00");
    expect(
      committeePresentedAmount({
        recommendedAmount: null,
        roundId: 7,
        items: [
          {
            decision: "approved",
            approvedAmount: "24300.00",
            decidedInRoundId: 7,
            removedAt: null,
          },
        ],
      })
    ).toBe("24300.00");
    // بنود جولة قديمة (قبل إعادة الفتح) لا تُحسب، فيبقى الموصى به.
    expect(committeePresentedAmount({ recommendedAmount: "6750.00", roundId: 8, items })).toBe(
      "6750.00"
    );
    expect(committeePresentedAmount({ recommendedAmount: null, roundId: null, items })).toBeNull();
  });

  it("الختم من المبلغ المقترح: nafaqa-minimum-amount لما دون العتبة ثم رموز المخرج بلا تكرار، وnafaqa-minimum-amount الخلية يبقى، والمستوى للنفقة الجدولية وحدها", () => {
    const policy = { higherTierAbove: 1200, multiplierConcept: "dependents" as const };
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: [],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: "standard" });
    // الجدولي يبقى أيًّا كان المقترح، فلا يفك اقتراحٌ فوق الخلية حجزَ خلية دون 1,200.
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 1600,
        amountPolicy: policy,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: "higher" });
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 1200,
        amountPolicy: policy,
        outputCodes: [],
      })
    ).toEqual({ codes: [], approvalTier: "standard" });
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 1100,
        amountPolicy: policy,
        outputCodes: ["nafaqa-multiplier", "nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount", "nafaqa-multiplier"], approvalTier: "standard" });
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 2250,
        amountPolicy: { higherTierAbove: null, multiplierConcept: "dependents" },
        outputCodes: [],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: "standard" });
    // بلا معاملات مبلغ في النسخة: رموز المخرج كما هي بلا مستوى (خارج نطاق).
    expect(
      stampedDecisionCodes({
        benefitType: "table_lookup",
        proposedAmount: 1000,
        amountPolicy: null,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "committee_amount_within_cap",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: [],
      })
    ).toEqual({ codes: [], approvalTier: null });
  });

  it("الأنواع الجديدة غير الجدولية لا مستوى ولا nafaqa-minimum-amount ولو حمل مخرج جدول النسخة nafaqa-minimum-amount، وتبقى رموز المخرج الأخرى بلا تكرار", () => {
    const policy = { higherTierAbove: 1200, multiplierConcept: "dependents" as const };
    expect(
      stampedDecisionCodes({
        benefitType: "committee_amount_within_cap",
        proposedAmount: 2250,
        amountPolicy: null,
        outputCodes: [
          "nafaqa-minimum-amount",
          "nafaqa-multiplier",
          "band-income-ceiling",
          "nafaqa-multiplier",
        ],
      })
    ).toEqual({ codes: ["nafaqa-multiplier", "band-income-ceiling"], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "gap_after_insurance",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: [], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "classification_conditional",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: [], approvalTier: null });
  });

  it("الأنواع الثلاثة القديمة كما هي: رموز المخرج تُختم كما هي بلا مستوى، ومنها nafaqa-minimum-amount", () => {
    const policy = { higherTierAbove: 1200, multiplierConcept: "dependents" as const };
    expect(
      stampedDecisionCodes({
        benefitType: "fixed",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "percentage",
        proposedAmount: 1000,
        amountPolicy: null,
        outputCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier", "nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount", "nafaqa-multiplier"], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "caseworker_proposal",
        proposedAmount: 2250,
        amountPolicy: policy,
        outputCodes: ["nafaqa-minimum-amount"],
      })
    ).toEqual({ codes: ["nafaqa-minimum-amount"], approvalTier: null });
    expect(
      stampedDecisionCodes({
        benefitType: "fixed",
        proposedAmount: 1000,
        amountPolicy: policy,
        outputCodes: [],
      })
    ).toEqual({ codes: [], approvalTier: null });
  });

  it("amountPolicyOf: معاملات المبلغ من ruleSchema.amountPolicy، والعتبة رقم أو null، وغير ذلك لا معاملات", () => {
    expect(
      amountPolicyOf({ amountPolicy: { higherTierAbove: 1200, multiplierConcept: "dependents" } })
    ).toEqual({ higherTierAbove: 1200, multiplierConcept: "dependents" });
    expect(
      amountPolicyOf({ amountPolicy: { higherTierAbove: null, multiplierConcept: "children" } })
    ).toEqual({ higherTierAbove: null, multiplierConcept: "children" });
    expect(amountPolicyOf({ amountPolicy: { higherTierAbove: "1200" } })).toBeNull();
    expect(amountPolicyOf({})).toBeNull();
    expect(amountPolicyOf(null)).toBeNull();
  });

  it("benefitTableIssue (benefit_table_missing): مبلغ من الجدول بلا جدول مبلغ، أو تصنيف مشروط بلا جدول تصنيف، وغيرهما بلا شرط", () => {
    expect(benefitTableIssue({ tables: [] }, "table_lookup")).toContain("جدول");
    expect(benefitTableIssue({ tables: [{ kind: "saving" }] }, "table_lookup")).toContain("جدول");
    expect(benefitTableIssue({ tables: [{ kind: "amount" }] }, "table_lookup")).toBeNull();
    expect(benefitTableIssue({}, "classification_conditional")).toContain("جدول");
    expect(
      benefitTableIssue(
        { tables: [{ kind: "saving" }, { kind: "classification" }] },
        "classification_conditional"
      )
    ).toBeNull();
    expect(benefitTableIssue({ tables: [] }, "committee_amount_within_cap")).toBeNull();
    expect(benefitTableIssue({ tables: [] }, null)).toBeNull();
    for (const type of ["table_lookup", "classification_conditional"] as const)
      expect(benefitTableIssue({}, type)).not.toMatch(/[A-Za-z]/);
  });
});

describe("تقريب الهللة", () => {
  it("يقرّب من التمثيل العشري: 1.005 إلى 1.01 لا 1.00، والنسبة كذلك، والقيم العادية كما هي", () => {
    expect(calculateBenefit({ benefitType: "fixed", fixedAmount: 1.005 }, {})).toMatchObject({
      calculatedAmount: 1.01,
      cappedAmount: 1.01,
    });
    expect(
      calculateBenefit(
        { benefitType: "percentage", percentageRate: 50, sourceFieldKey: "base" },
        { base: 2.01 }
      )
    ).toMatchObject({ calculatedAmount: 1.01 });
    expect(calculateBenefit({ benefitType: "fixed", fixedAmount: 1320.333 }, {})).toMatchObject({
      calculatedAmount: 1320.33,
    });
    expect(calculateBenefit({ benefitType: "fixed", fixedAmount: 0.0000001 }, {})).toMatchObject({
      calculatedAmount: 0,
    });
  });
});
