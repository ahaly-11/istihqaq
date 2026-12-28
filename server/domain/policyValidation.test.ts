import { describe, expect, it } from "vitest";
import type { EligibilityRuleSchema } from "../rulesEngine";
import { getPolicyQualityWarnings, validatePolicyRule } from "./policyValidation";

const validRule = (): EligibilityRuleSchema => ({
  threshold: 20,
  publicDecisionNote: "نتيجة أولية فقط.",
  factors: [
    {
      id: "income",
      fieldId: "income",
      label: "الدخل",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      bands: [
        { id: "low", label: "حتى 100", min: 0, max: 100, score: 20, explanation: "يزيد الاحتياج." },
        {
          id: "high",
          label: "101 فأكثر",
          min: 101,
          score: 10,
          explanation: "تحتاج الحالة إلى دراسة.",
        },
      ],
    },
  ],
  exceptions: [],
});

describe("تحقق نطاقات المعيار", () => {
  it("يقبل نطاقات رقمية مرتبة وغير متداخلة", () => {
    expect(validatePolicyRule(validRule())).toBeNull();
  });

  it("يرفض الحدين المعكوسين والتداخل والعتبة التي لا يمكن بلوغها", () => {
    const reversed = validRule();
    reversed.factors[0].bands[0].min = 101;
    reversed.factors[0].bands[0].max = 100;
    expect(validatePolicyRule(reversed)).toContain("غير صحيح أو فارغ");

    const overlapping = validRule();
    overlapping.factors[0].bands[1].min = 80;
    expect(validatePolicyRule(overlapping)).toContain("تداخل");

    const unreachable = validRule();
    unreachable.threshold = 21;
    expect(validatePolicyRule(unreachable)).toContain("أعلى من أعلى نتيجة ممكنة");
  });

  it("يفهم النطاقات المفتوحة والحدود الملتصقة بلا تداخل", () => {
    const openRanges = validRule();
    openRanges.factors[0].bands = [
      {
        id: "below-two",
        label: "أقل من 2",
        max: 2,
        maxInclusive: false,
        score: 20,
        explanation: "قيمة أقل من الحد.",
      },
      {
        id: "two-to-six",
        label: "من 2 إلى 6",
        min: 2,
        max: 6,
        score: 15,
        explanation: "قيمة ضمن النطاق المتوسط.",
      },
      {
        id: "above-six",
        label: "أكثر من 6",
        min: 6,
        minInclusive: false,
        score: 10,
        explanation: "قيمة أعلى من الحد.",
      },
    ];
    expect(validatePolicyRule(openRanges)).toBeNull();
  });

  it("يرفض مثال 0 إلى 6 مع 5 إلى 10 لأنه يطابق القيمة نفسها مرتين", () => {
    const overlap = validRule();
    overlap.factors[0].bands = [
      { id: "first", label: "من 0 إلى 6", min: 0, max: 6, score: 20, explanation: "النطاق الأول." },
      {
        id: "second",
        label: "من 5 إلى 10",
        min: 5,
        max: 10,
        score: 10,
        explanation: "النطاق الثاني.",
      },
    ];
    expect(validatePolicyRule(overlap)).toContain("تداخل");
  });

  it("يمنع عامل صاحب القرار الذي لا تملك بطاقة القرار مدخلًا له", () => {
    const unsupportedCommitteeFactor = validRule();
    unsupportedCommitteeFactor.factors[0].stage = "committee";
    expect(validatePolicyRule(unsupportedCommitteeFactor)).toContain(
      "بطاقة القرار الحالية تسجل نتيجة تصويت اللجنة فقط"
    );

    const supportedVote = validRule();
    supportedVote.factors[0] = {
      ...supportedVote.factors[0],
      id: "committeeVote",
      fieldId: "committeeVote",
      label: "نتيجة تصويت اللجنة",
      kind: "select",
      stage: "committee",
      bands: [
        {
          id: "approved",
          label: "اعتماد",
          equals: "unanimous",
          score: 20,
          explanation: "نتيجة التصويت تدعم القرار.",
        },
      ],
    };
    expect(validatePolicyRule(supportedVote)).toBeNull();
  });

  it("يحذر من فجوة يتركها حد أعلى غير شامل قبل نطاق يبدأ بالعدد التالي", () => {
    const gap = validRule();
    gap.factors[0].bands = [
      {
        id: "low",
        label: "أقل من 6",
        min: 0,
        max: 6,
        maxInclusive: false,
        score: 20,
        explanation: "النطاق الأول.",
      },
      { id: "high", label: "7 فأكثر", min: 7, score: 10, explanation: "النطاق الثاني." },
    ];
    expect(validatePolicyRule(gap)).toBeNull();
    expect(getPolicyQualityWarnings(gap)[0]).toContain("فجوة");
    expect(getPolicyQualityWarnings(validRule())).toEqual([]);
  });
});
