import { describe, expect, it } from "vitest";
import { VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { REFERENCE_CASES } from "@shared/fixtures/programs/scoringPrograms";
import {
  evaluateEligibility,
  policyTemplates,
  policyTemplatesV2,
  ruleSchemaVersion,
  type RuleSchemaV2,
} from "../../rulesEngine";
import { evaluateV2 } from "./evaluate";
import {
  amountBelowMinimumOf,
  finalScoreWithVote,
  meetsFinalThreshold,
  presentationGate,
  presentationGateBlocks,
  preVoteScoreOf,
} from "./gate";

const NAFAQA = policyTemplatesV2.nafaqa;
const RENT = policyTemplatesV2.rent;
const BASE = {
  monthlyIncome: 3500,
  dependents: 5,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "healthy",
};
const factorOf = (
  rule: RuleSchemaV2,
  data: Record<string, unknown>,
  id: string,
  stage: "applicant" | "review" | "committee" = "review"
) => evaluateV2(rule, { ...BASE, ...data }, stage).factors.find(item => item.factorId === id)!;
const NAFAQA_GATE = { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 } as const;
/** نسخة نفقة بلا حد أدنى (معلّق فيها، قبل الحسم): سلوكها محفوظ لنسخ الجهات الأخرى، فيبقى مختبرًا. */
const NO_MINIMUM_RULE: RuleSchemaV2 = {
  ...NAFAQA,
  amountPolicy: { higherTierAbove: 1200, multiplierConcept: "dependents" },
};

describe("المحرك v2: التوزيع بـ schemaVersion", () => {
  it("v1 بلا outputs، وv2 بمخرجاتها المستقلة واصطلاحها المعلن، وإصدار غير معروف خطأ صريح", () => {
    expect(evaluateEligibility(policyTemplates.nafaqa, BASE)).not.toHaveProperty("outputs");
    const v2 = evaluateEligibility(NAFAQA, BASE, "review");
    // قالب النفقة يحمل جدول المبلغ، فيُحسب amount، ولا تصنيف له. ونسخة بلا جداول تبقيهما null (انظر اختبار الجداول الفارغة أدناه).
    expect(v2.outputs).toMatchObject({
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      classification: null,
      amount: { tableId: "nafaqa_amount" },
      conditions: [],
    });
    expect(evaluateEligibility({ ...NAFAQA, tables: [] }, BASE, "review").outputs).toMatchObject({
      classification: null,
      amount: null,
    });
    expect(ruleSchemaVersion({})).toBe(1);
    expect(ruleSchemaVersion({ schemaVersion: 1 })).toBe(1);
    expect(() =>
      evaluateEligibility({ ...NAFAQA, schemaVersion: 3 } as unknown as RuleSchemaV2, BASE)
    ).toThrow("غير معروف");
  });
});

describe("band-boundaries في v2: الحدود نصف المفتوحة [min, max)", () => {
  it("1,400 و1,401 في شريحتين مختلفتين، و3,200 و3,201 كذلك", () => {
    expect(factorOf(NAFAQA, { monthlyIncome: 1400 }, "income")).toMatchObject({
      bandId: "income-1",
      score: 24,
    });
    expect(factorOf(NAFAQA, { monthlyIncome: 1401 }, "income")).toMatchObject({
      bandId: "income-2",
      score: 20,
    });
    expect(factorOf(RENT, { monthlyIncome: 3200 }, "income")).toMatchObject({
      bandId: "income-2",
      score: 35,
    });
    expect(factorOf(RENT, { monthlyIncome: 3201 }, "income")).toMatchObject({
      bandId: "income-3",
      score: 30,
    });
  });

  it("v2: 1,400.50 في الشريحة الأولى بقاعدة معلنة في النسخة، لا تقريب صامت ولا فراغ", () => {
    const result = evaluateV2(NAFAQA, { ...BASE, monthlyIncome: 1400.5 }, "review");
    expect(result.factors.find(item => item.factorId === "income")).toMatchObject({
      status: "matched",
      bandId: "income-1",
      score: 24,
    });
    expect(result.outputs.boundaryConvention).toBe("lower_inclusive_upper_exclusive");
  });

  it("v2: العمر 18 و29 يعطيان 4، و30 و44 يعطيان 6، و45 و64 يعطيان 8، و65 يعطي 10، بلا اختيار بين درجتين", () => {
    expect(factorOf(NAFAQA, { age: 45 }, "age").score).toBe(8);
    expect(factorOf(NAFAQA, { age: 65 }, "age").score).toBe(10);
    expect(factorOf(NAFAQA, { age: 64 }, "age").score).toBe(8);
    expect(factorOf(NAFAQA, { age: 30 }, "age").score).toBe(6);
    expect(factorOf(NAFAQA, { age: 44 }, "age").score).toBe(6);
    expect(factorOf(NAFAQA, { age: 18 }, "age").score).toBe(4);
    expect(factorOf(NAFAQA, { age: 29 }, "age").score).toBe(4);
  });

  it("العمر 17 شريحة صريحة بإحالة وdecision_required(band-minimum-age)، ولا يُعد مجموعه قبل التصويت محسومًا", () => {
    const result = evaluateV2(NAFAQA, { ...BASE, age: 17 }, "review");
    expect(result.factors.find(item => item.factorId === "age")).toMatchObject({
      status: "matched",
      bandId: "age-0",
      score: 0,
      effectType: "referral",
      decisionCodes: ["band-minimum-age"],
    });
    expect(result.outcome).toBe("needs_review");
    expect(result.outputs.decisionRequired).toEqual([
      expect.objectContaining({
        code: "band-minimum-age",
        source: "band",
        factorId: "age",
        bandId: "age-0",
      }),
    ]);
    expect(result.outputs.eligibility.preVoteDeterminate).toBe(false);
    expect(preVoteScoreOf(result)).toBeNull();
  });

  it("صفر معالين شريحة صريحة (band-zero-dependents)، و«أكثر من 10» نقاط بلا إحالة (tpl.dependents.more)", () => {
    expect(factorOf(NAFAQA, { dependents: 0 }, "dependents")).toMatchObject({
      bandId: "dep-0",
      decisionCodes: ["band-zero-dependents"],
    });
    expect(factorOf(NAFAQA, { dependents: 10 }, "dependents")).toMatchObject({
      bandId: "dep-4",
      score: 21,
    });
    expect(factorOf(NAFAQA, { dependents: 11 }, "dependents")).toMatchObject({
      bandId: "dep-5",
      score: 21,
      effectType: "score",
      decisionCodes: [],
    });
    expect(factorOf(RENT, { dependents: 11 }, "dependents")).toMatchObject({
      bandId: "dep-5",
      score: 27,
      effectType: "score",
    });
    expect(factorOf(RENT, { dependents: 1 }, "dependents").score).toBe(10);
    expect(factorOf(NAFAQA, { dependents: 2 }, "dependents").score).toBe(5);
    expect(factorOf(NAFAQA, { dependents: 3 }, "dependents").score).toBe(10);
  });

  it("الدخل حول 9,600: 9,600 في الخامسة، و9,600.40 إحالة وband-income-ceiling بلا نقاط، و9,601 نقاط مع «يدرسه الباحث أولًا»", () => {
    expect(factorOf(RENT, { monthlyIncome: 9600 }, "income")).toMatchObject({
      bandId: "income-5",
      score: 15,
      decisionCodes: [],
    });
    const fraction = evaluateV2(RENT, { ...BASE, monthlyIncome: 9600.4 }, "review");
    expect(fraction.factors.find(item => item.factorId === "income")).toMatchObject({
      bandId: "income-ceiling-fraction",
      score: 0,
      decisionCodes: ["band-income-ceiling"],
    });
    expect(fraction.outcome).toBe("needs_review");
    const above = evaluateV2(RENT, { ...BASE, monthlyIncome: 9601 }, "review");
    expect(above.factors.find(item => item.factorId === "income")).toMatchObject({
      bandId: "income-6",
      score: 10,
      effectType: "referral",
      decisionCodes: [],
    });
    expect(above.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          factorId: "income",
          type: "referral",
          message: expect.stringContaining("يدرسه الباحث أولًا"),
        }),
      ])
    );
    expect(above.outcome).toBe("needs_review");
  });
});

describe("نقاط الدخل تُضاف مرة واحدة من الجدول مباشرة", () => {
  it("المجموع = مجموع نقاط الشرائح المطابقة، والدخل يدخله مرة واحدة، ووزن مضاف للعامل لا يغيّره", () => {
    const result = evaluateV2(NAFAQA, BASE, "review");
    const income = result.factors.find(item => item.factorId === "income")!;
    expect(income.score).toBe(15); // دخل 3,500 في الشريحة الثالثة (3,201 إلى 5,600): نقاط النفقة 15
    expect(result.totalScore).toBe(48); // 15 + 6 معالين 15 + عمر 45 يعطي 8 + إيجار 10 + سليم 0
    expect(result.totalScore).toBe(
      result.factors.reduce((sum, item) => sum + (item.score ?? 0), 0)
    );
    const weighted = {
      ...NAFAQA,
      factors: NAFAQA.factors.map(factor =>
        factor.id === "income" ? { ...factor, weight: 2 } : factor
      ),
    } as RuleSchemaV2;
    expect(evaluateV2(weighted, BASE, "review").totalScore).toBe(result.totalScore);
  });
});

describe("حالات بقالبي v2 من scoringPrograms.ts", () => {
  it.each(REFERENCE_CASES.map(item => [item.code, item] as const))(
    "%s: قبل التصويت ثم بعد الإجماع",
    (_code, item) => {
      const rule = policyTemplatesV2[item.product];
      const review = evaluateV2(rule, item.data, "review");
      expect(review.totalScore).toBe(item.preVote);
      expect(preVoteScoreOf(review)).toBe(item.preVote);
      const committee = evaluateV2(rule, item.data, "committee", { voteCategory: "unanimous" });
      expect(committee.totalScore).toBe(item.afterUnanimous);
      expect(committee.outputs.eligibility).toMatchObject({
        preVoteScore: item.preVote,
        voteScore: 25,
      });
      expect(preVoteScoreOf(committee)).toBe(item.preVote);
    }
  );

  it("الصحة في بيانات الإيجار لا تضيف وزنًا ", () => {
    expect(evaluateV2(RENT, { ...BASE, healthStatus: "disability" }, "review").totalScore).toBe(
      evaluateV2(RENT, BASE, "review").totalScore
    );
  });
});

describe("التصويت في v2 وبوابة العرض acceptance-threshold (المجموع بعد التصويت)", () => {
  it("54 قبل التصويت يبلغ البوابة بالنقاط (54 + 25 ≥ 65)، والمجموع بالأغلبية 66 وبالإجماع 79 وبالأقلية 54", () => {
    const data = REFERENCE_CASES.find(item => item.code === "below-minimum")!.data;
    const review = evaluateV2(NAFAQA, data, "review");
    const gate = presentationGate({ preVoteScore: preVoteScoreOf(review), config: NAFAQA_GATE });
    expect(gate).toMatchObject({ preVoteScore: 54, reachable: true });
    expect(presentationGateBlocks(gate)).toBe(false);
    for (const [category, total] of [
      ["majority", 66],
      ["unanimous", 79],
      ["minority", 54],
    ] as const) {
      // 54 + 12 / + 25 / + 0
      const committee = evaluateV2(NAFAQA, data, "committee", { voteCategory: category });
      expect(committee.totalScore).toBe(total);
      expect(finalScoreWithVote(preVoteScoreOf(committee), category, VOTE_SCORE_MAPPING)).toBe(
        total
      );
      expect(meetsFinalThreshold(committee.totalScore, NAFAQA_GATE)).toBe(total >= 65);
    }
    expect(
      evaluateV2(NO_MINIMUM_RULE, data, "committee", { voteCategory: "minority" }).outcome
    ).toBe("ineligible");
    expect(
      evaluateV2(NO_MINIMUM_RULE, data, "committee", { voteCategory: "majority" }).outcome
    ).toBe("eligible");
    // وفي القالب الافتراضي مبلغ هذه الحالة (5 × 220 = 1,100) دون الحد الأدنى 1,200، فلا «مؤهل» ولو بالأغلبية (الوصف الأخير في هذا الملف).
    expect(
      evaluateV2(NAFAQA, LOW_AMOUNT_DATA, "committee", { voteCategory: "majority" }).outcome
    ).toBe("ineligible");
  });

  it("39 قبل التصويت لا يبلغ البوابة (39 + 25 = 64 < 65)، وفئة الجولة وحدها تحدد نقاط التصويت لا بيانات الطلب", () => {
    expect(
      presentationGateBlocks(presentationGate({ preVoteScore: 39, config: NAFAQA_GATE }))
    ).toBe(true);
    expect(
      evaluateV2(NAFAQA, { ...BASE, committeeVote: "minority" }, "committee", {
        voteCategory: "unanimous",
      }).outputs.eligibility.voteScore
    ).toBe(25);
  });

  it("committeeVote يضيفه مقدم الطلب في بياناته يُتجاهل في التعادل والنصاب وأساس الإجماع غير المحسوم", () => {
    const forged = {
      ...REFERENCE_CASES.find(item => item.code === "below-minimum")!.data,
      committeeVote: "unanimous",
    };
    for (const category of ["tie", "quorum_not_met", "incomplete", "no_eligible_voters"] as const) {
      const result = evaluateV2(NAFAQA, forged, "committee", { voteCategory: category });
      expect(result.factors.find(item => item.factorId === "committeeVote")).toMatchObject({
        status: "unmatched",
        score: null,
        value: category,
      });
      expect(result.outputs.eligibility.voteScore).toBeNull();
      expect(result.totalScore).toBe(54);
      expect(result.outcome).not.toBe("eligible");
    }
    const undetermined = evaluateV2(NAFAQA, forged, "committee", {
      voteCategory: "unanimity_undetermined",
    });
    expect(undetermined.outputs.decisionRequired).toEqual([
      expect.objectContaining({ code: "voting-unanimity-basis", source: "vote" }),
    ]);
    expect(undetermined.outputs.eligibility.voteScore).toBeNull();
    expect(undetermined.outcome).toBe("needs_review");
    const noCategory = evaluateV2(NAFAQA, forged, "committee", { voteCategory: null });
    expect(noCategory.factors.find(item => item.factorId === "committeeVote")).toMatchObject({
      status: "missing",
      score: null,
    });
    expect(noCategory.outcome).toBe("incomplete");
  });

  it("التعادل يُحال بلا نقاط، وأساس الإجماع غير المحسوم decision_required(voting-unanimity-basis)، فلا مجموع نهائي آلي", () => {
    const tie = evaluateV2(NAFAQA, BASE, "committee", { voteCategory: "tie" });
    expect(tie.factors.find(item => item.factorId === "committeeVote")).toMatchObject({
      status: "unmatched",
      score: null,
    });
    expect(tie.outcome).toBe("needs_review");
    const undetermined = evaluateV2(NAFAQA, BASE, "committee", {
      voteCategory: "unanimity_undetermined",
    });
    expect(undetermined.outputs.decisionRequired).toEqual([
      expect.objectContaining({ code: "voting-unanimity-basis", source: "vote" }),
    ]);
    expect(undetermined.outcome).toBe("needs_review");
    expect(undetermined.outputs.eligibility.voteScore).toBeNull();
  });

  it("v1 بلا outputs: preVoteScoreOf يقرأ totalScore كما هو (العقد الأولي)", () => {
    expect(preVoteScoreOf({ totalScore: "61.50" })).toBe(61.5);
    expect(preVoteScoreOf({ totalScore: 47, outputs: null })).toBe(47);
  });
});

describe("دقة الحقل المعلنة (band-boundaries): لا تقريب صامت لقيمة بمنازل أكثر", () => {
  it.each([9600.001, 9600.005, 9600.009, "9600.005", 1400.005])(
    "الدخل %s يُحال بلا نقاط ولا يُصنَّف في الشريحة الأدنى",
    value => {
      for (const rule of [NAFAQA, RENT]) {
        const result = evaluateV2(rule, { ...BASE, monthlyIncome: value }, "review");
        expect(result.factors.find(item => item.factorId === "income")).toMatchObject({
          status: "unmatched",
          score: null,
          bandId: null,
          effectType: "referral",
          effectMessage: expect.stringContaining("الدقة المعلنة"),
        });
        expect(result.outcome).toBe("needs_review");
        expect(result.outputs.eligibility.preVoteDeterminate).toBe(false);
        expect(preVoteScoreOf(result)).toBeNull();
      }
    }
  );

  it("القيم بالدقة المعلنة تبقى كما هي: 9600.01 و«9600.010» في شريحة الكسور، و1400.5 في الأولى، و1e3 مقروءة", () => {
    for (const value of [9600.01, "9600.010"])
      expect(factorOf(RENT, { monthlyIncome: value }, "income")).toMatchObject({
        bandId: "income-ceiling-fraction",
        decisionCodes: ["band-income-ceiling"],
      });
    expect(factorOf(NAFAQA, { monthlyIncome: 1400.5 }, "income")).toMatchObject({
      status: "matched",
      bandId: "income-1",
    });
    expect(factorOf(NAFAQA, { monthlyIncome: "1e3" }, "income")).toMatchObject({
      status: "matched",
      bandId: "income-1",
    });
  });

  it("المعالون والعمر بدقة 0: 2.5 معال و39.9 سنة يُحالان ولا يُصنَّفان", () => {
    expect(factorOf(NAFAQA, { dependents: 2.5 }, "dependents")).toMatchObject({
      status: "unmatched",
      score: null,
    });
    expect(factorOf(NAFAQA, { age: 39.9 }, "age")).toMatchObject({
      status: "unmatched",
      score: null,
    });
    expect(factorOf(NAFAQA, { age: "45.0" }, "age")).toMatchObject({ status: "matched", score: 8 });
  });
});

describe("نتائج v2 الأخرى", () => {
  const rule = (
    bands: RuleSchemaV2["factors"][number]["bands"],
    extra: Partial<RuleSchemaV2> = {}
  ): RuleSchemaV2 => ({
    ...NAFAQA,
    scoring: { threshold: 10 },
    factors: [
      {
        id: "x",
        label: "س",
        fieldId: "x",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands,
      },
    ],
    pendingDecisions: [],
    ...extra,
  });
  it("الأثر المركب: نقاط وإحالة معًا، والمانع ineligible، وطلب الدليل incomplete، والنقص الإلزامي incomplete", () => {
    expect(
      evaluateV2(
        rule([
          {
            id: "a",
            label: "أ",
            sourceText: "أ",
            min: 0,
            effects: [
              { type: "score", points: 12 },
              { type: "referral", code: "r", message: "إحالة." },
            ],
          },
        ]),
        { x: 5 }
      )
    ).toMatchObject({ totalScore: 12, outcome: "needs_review" });
    expect(
      evaluateV2(
        rule([
          {
            id: "a",
            label: "أ",
            sourceText: "أ",
            min: 0,
            effects: [{ type: "hard_block", message: "منع." }],
          },
        ]),
        { x: 5 }
      ).outcome
    ).toBe("ineligible");
    expect(
      evaluateV2(
        rule([
          {
            id: "a",
            label: "أ",
            sourceText: "أ",
            min: 0,
            effects: [{ type: "evidence_request", evidenceType: "doc", message: "أرفق." }],
          },
        ]),
        { x: 5 }
      ).outcome
    ).toBe("incomplete");
    expect(
      evaluateV2(
        rule([
          {
            id: "a",
            label: "أ",
            sourceText: "أ",
            min: 0,
            effects: [{ type: "score", points: 12 }],
          },
        ]),
        { x: "" }
      ).outcome
    ).toBe("incomplete");
    expect(
      evaluateV2(
        rule([
          {
            id: "a",
            label: "أ",
            sourceText: "أ",
            min: 0,
            effects: [{ type: "score", points: 12 }],
          },
        ]),
        { x: 5 }
      ).outcome
    ).toBe("eligible");
  });

  it("القيمة خارج الشرائح أو في شريحتين متداخلتين تُحال، ولا يختار المحرك شريحة ضمنيًا", () => {
    const outside = evaluateV2(
      rule([
        {
          id: "a",
          label: "أ",
          sourceText: "أ",
          min: 0,
          max: 10,
          effects: [{ type: "score", points: 12 }],
        },
      ]),
      { x: 10 }
    );
    expect(outside.factors[0]).toMatchObject({
      status: "unmatched",
      score: null,
      effectType: "referral",
    });
    const overlap = evaluateV2(
      rule([
        {
          id: "a",
          label: "أ",
          sourceText: "أ",
          min: 0,
          max: 10,
          effects: [{ type: "score", points: 12 }],
        },
        { id: "b", label: "ب", sourceText: "ب", min: 5, effects: [{ type: "score", points: 1 }] },
      ]),
      { x: 7 }
    );
    expect(overlap.factors[0]).toMatchObject({
      status: "unmatched",
      effectMessage: expect.stringContaining("أكثر من شريحة"),
    });
    expect(overlap.outcome).toBe("needs_review");
  });

  it("الأنماط غير النقاط لا تنتج eligible آليًا أبدًا ", () => {
    const conditions = {
      ...rule([
        { id: "a", label: "أ", sourceText: "أ", min: 0, effects: [{ type: "score", points: 12 }] },
      ]),
      assessmentPattern: "conditions_controls_committee" as const,
      scoring: undefined,
    };
    const result = evaluateV2(conditions, { x: 5 }, "committee");
    expect(result.outcome).toBe("needs_review");
    expect(result.outputs.eligibility.threshold).toBeNull();
  });
});

// ── الجداول المالية: مخرج المبلغ (النفقة) ومخرج التصنيف (الإيجار) من جداول النسخة ──

const H = (code: string) => ({ code, blocking: false });
const NO_HOUSEHOLD_NOTES = [
  H("nafaqa-minimum-amount"),
  H("nafaqa-multiplier"),
  H("no_household_snapshot"),
  H("income-government-support"),
];
const caseData = (code: string) => REFERENCE_CASES.find(item => item.code === code)!.data;
/** دخل 7,401 في n6 (7,401 إلى 8,700) مع 5 معالين: المبلغ 5 × 220 = 1,100 دون الحد الأدنى 1,200. */
const LOW_AMOUNT_DATA = caseData("below-minimum");
const amountOf = (
  rule: RuleSchemaV2,
  data: Record<string, unknown>,
  ctx?: Parameters<typeof evaluateV2>[3]
) => evaluateV2(rule, data, "review", ctx).outputs.amount;
const classificationOf = (data: Record<string, unknown>) =>
  evaluateV2(RENT, data, "review").outputs.classification;
const household = (dependentsCount: number, childrenCount: number) => ({
  membersCount: dependentsCount + 2,
  dependentsCount,
  childrenCount,
  healthStatus: null,
});

describe("مخرج مبلغ النفقة من الجدول (tpl.nafaqa.amount)", () => {
  it("نسخة بلا حد أدنى: 48 ثم 73، و2,700.00 بمستوى «أعلى» بلا رمز بلا أسرة، وملاحظات nafaqa-minimum-amount وhousehold-concepts وغياب اللقطة وincome-government-support بالترتيب؛ وبأسرة فيها 3 أولاد و5 معالين nafaqa-multiplier", () => {
    const data = caseData("five-dependents-nafaqa");
    expect(evaluateV2(NAFAQA, data, "review").totalScore).toBe(48); // 15 + 15 + 8 + 10 + 0
    expect(evaluateV2(NAFAQA, data, "committee", { voteCategory: "unanimous" }).totalScore).toBe(
      73
    );
    expect(amountOf(NO_MINIMUM_RULE, data)).toEqual({
      tableAmount: "2700.00",
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      decisionCodes: [],
      approvalTier: "higher",
      notes: NO_HOUSEHOLD_NOTES,
      multiplier: { concept: "dependents", count: 5 },
    });
    const withHousehold = amountOf(NO_MINIMUM_RULE, data, { household: household(5, 3) });
    expect(withHousehold).toEqual({
      tableAmount: "2700.00",
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      pendingDecisionCode: "nafaqa-multiplier",
      decisionCodes: ["nafaqa-multiplier"],
      approvalTier: "higher",
      notes: [H("nafaqa-minimum-amount"), H("income-government-support")],
      multiplier: {
        concept: "dependents",
        count: 5,
        household: { membersCount: 7, dependentsCount: 5, childrenCount: 3 },
      },
    });
    // رموز المبلغ لا تدخل decisionRequired، فلا تحجب T13.
    expect(
      evaluateV2(NO_MINIMUM_RULE, data, "review", { household: household(5, 3) }).outputs
        .decisionRequired
    ).toEqual([]);
    // الأولاد = المعالون: لا رمز ولا ملاحظة.
    expect(amountOf(NO_MINIMUM_RULE, data, { household: household(5, 5) })).toMatchObject({
      decisionCodes: [],
      notes: [H("nafaqa-minimum-amount"), H("income-government-support")],
    });
  });

  it("نسخة بلا حد أدنى، الجزء الجدولي: 7,400 ← 1,500 «أعلى» بلا رمز، ودخل 7,401 ← 1,100 «عادي» بـ nafaqa-minimum-amount، ومحفوظان في التقييم، وملاحظة nafaqa-minimum-amount في الحالتين", () => {
    const high = evaluateV2(NO_MINIMUM_RULE, caseData("above-minimum"), "review").outputs;
    const low = evaluateV2(NO_MINIMUM_RULE, LOW_AMOUNT_DATA, "review").outputs;
    expect(high.amount).toMatchObject({
      tableAmount: "1500.00",
      approvalTier: "higher",
      decisionCodes: [],
      notes: NO_HOUSEHOLD_NOTES,
    });
    expect(high.amount).not.toHaveProperty("pendingDecisionCode");
    expect(low.amount).toMatchObject({
      tableAmount: "1100.00",
      approvalTier: "standard",
      decisionCodes: ["nafaqa-minimum-amount"],
      pendingDecisionCode: "nafaqa-minimum-amount",
      notes: NO_HOUSEHOLD_NOTES,
    });
    // ما يُحفظ في application_evaluations.outputs (JSON) هو المخرج نفسه، فلا يُحسب ثانية من scoringPrograms.ts.
    expect(JSON.parse(JSON.stringify(high))).toEqual(high);
    expect(JSON.parse(JSON.stringify(low)).amount).toEqual(low.amount);
    // لا رفع إلى 1,200 ولا رفض: النتيجة والنقاط كما هي (54 + 25).
    expect(
      evaluateV2(NO_MINIMUM_RULE, LOW_AMOUNT_DATA, "committee", { voteCategory: "unanimous" })
    ).toMatchObject({ totalScore: 79, outcome: "eligible" });
  });

  it("المبلغ هو خلية الجدول كما هي (5 × 540)، ولا يُضرب في النقاط", () => {
    const amount = amountOf(NAFAQA, caseData("five-dependents-nafaqa"))!;
    expect(amount.tableAmount).toBe("2700.00");
    expect(Number(amount.tableAmount)).toBe(5 * 540);
  });

  it("أسرة بخمسة معالين ودخل 3,400: النفقة 73 و2,700، والإعاقة 83 والمبلغ ثابت، والملك ينقص 10 والمبلغ ثابت؛ والإيجار 83 «كامل»", () => {
    const committee = (rule: RuleSchemaV2, data: Record<string, unknown>) =>
      evaluateV2(rule, data, "committee", { voteCategory: "unanimous" });
    const base = committee(NAFAQA, caseData("five-dependents-nafaqa"));
    expect(base.totalScore).toBe(73);
    const disability = committee(NAFAQA, caseData("five-dependents-disability"));
    expect(disability.totalScore).toBe(83); // 48 + 10 إعاقة + 25
    const owned = committee(NAFAQA, {
      ...caseData("five-dependents-nafaqa"),
      housingOwnership: "owned",
    });
    expect(owned.totalScore).toBe(63); // 48 − 10 (ملك 0 بدل إيجار 10) + 25
    for (const result of [base, disability, owned])
      expect(result.outputs.amount?.tableAmount).toBe("2700.00");
    const rent = committee(RENT, caseData("five-dependents-rent"));
    expect(rent.totalScore).toBe(83); // 30 + 20 + 8 + 25
    expect(rent.outputs.classification?.value).toBe("full");
  });

  it("نسخة بلا حد أدنى: 1,200 بالضبط «عادي» بلا nafaqa-minimum-amount، والعتبة null تعطي nafaqa-minimum-amount لكل مبلغ، والملاحظة nafaqa-minimum-amount على كل مبلغ جدولي لا على ما دونه وحده", () => {
    // دخل 7,000 في n5 (مبلغ الفرد 300) × 4 معالين = 1,200.
    const exactly = amountOf(NO_MINIMUM_RULE, { ...BASE, monthlyIncome: 7000, dependents: 4 })!;
    expect(exactly).toMatchObject({
      tableAmount: "1200.00",
      approvalTier: "standard",
      decisionCodes: [],
    });
    expect(exactly.notes).toContainEqual(H("nafaqa-minimum-amount"));
    const strict: RuleSchemaV2 = {
      ...NAFAQA,
      amountPolicy: { higherTierAbove: null, multiplierConcept: "dependents" },
    };
    for (const data of [
      caseData("five-dependents-nafaqa"),
      caseData("above-minimum"),
      { ...BASE, monthlyIncome: 7000, dependents: 4 },
    ])
      expect(amountOf(strict, data)).toMatchObject({
        approvalTier: "standard",
        decisionCodes: ["nafaqa-minimum-amount"],
        pendingDecisionCode: "nafaqa-minimum-amount",
      });
    // غياب عن مخرج بلا مبلغ جدولي (11 معالًا، وفوق 9,600).
    expect(amountOf(NO_MINIMUM_RULE, { ...BASE, dependents: 11 })!.notes).not.toContainEqual(
      H("nafaqa-minimum-amount")
    );
    expect(amountOf(NO_MINIMUM_RULE, { ...BASE, monthlyIncome: 12000 })!.notes).not.toContainEqual(
      H("nafaqa-minimum-amount")
    );
  });

  it("الدخل فوق 9,600 committee_determined بلا رقم، والكسر undefined_in_version بـ band-income-ceiling", () => {
    expect(amountOf(NO_MINIMUM_RULE, { ...BASE, monthlyIncome: 9601 })).toEqual({
      tableAmount: null,
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      decisionCodes: [],
      approvalTier: null,
      outOfDomain: "committee_determined",
      notes: [H("nafaqa-multiplier"), H("no_household_snapshot"), H("income-government-support")],
      multiplier: { concept: "dependents", count: 5 },
    });
    // وفي القالب الافتراضي (محسوم): بلا ملاحظة، والحد الأدنى معلن ولا مبلغ يُقارن به.
    expect(amountOf(NAFAQA, { ...BASE, monthlyIncome: 9601 })).toEqual({
      tableAmount: null,
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      decisionCodes: [],
      approvalTier: null,
      outOfDomain: "committee_determined",
      minimumAmount: "1200.00",
      notes: [H("no_household_snapshot"), H("income-government-support")],
      multiplier: { concept: "dependents", count: 5 },
    });
    expect(amountOf(NAFAQA, { ...BASE, monthlyIncome: 9600.01 })).toMatchObject({
      tableAmount: null,
      approvalTier: null,
      outOfDomain: "undefined_in_version",
      decisionCodes: ["band-income-ceiling"],
      pendingDecisionCode: "band-income-ceiling",
    });
    expect(amountOf(NAFAQA, { ...BASE, dependents: 0 })).toMatchObject({
      tableAmount: null,
      outOfDomain: "undefined_in_version",
      decisionCodes: [],
    });
  });

  it("نسخة بلا حد أدنى، nafaqa-multiplier: مفهوم «الأولاد» يأخذ عدد الأولاد من الأسرة، وبلا أسرة لا مبلغ؛ واختلاف المعالين عن اللقطة ملاحظة dependents_mismatch، ويحجب إن اختلف المضروب عن الأولاد", () => {
    const children: RuleSchemaV2 = {
      ...NAFAQA,
      amountPolicy: { higherTierAbove: 1200, multiplierConcept: "children" },
    };
    expect(
      amountOf(children, caseData("five-dependents-nafaqa"), { household: household(5, 3) })
    ).toMatchObject({
      tableAmount: "1620.00",
      multiplier: { concept: "children", count: 3 },
      decisionCodes: ["nafaqa-multiplier"],
    });
    expect(amountOf(children, caseData("five-dependents-nafaqa"))).toMatchObject({
      tableAmount: null,
      outOfDomain: "undefined_in_version",
      approvalTier: null,
      notes: [H("nafaqa-multiplier"), H("no_household_snapshot"), H("income-government-support")],
      multiplier: { concept: "children", count: null },
    });
    expect(
      amountOf(NO_MINIMUM_RULE, caseData("five-dependents-nafaqa"), { household: household(4, 4) })
    ).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: ["nafaqa-multiplier"],
      notes: [H("nafaqa-minimum-amount"), H("dependents_mismatch"), H("income-government-support")],
    });
  });

  it("نسخة بلا حد أدنى، nafaqa-multiplier على العدد المضروب فعلًا: المصرح 5 واللقطة 3 معالين و3 أولاد يحجب، والمصرح 5 واللقطة 5 و5 لا يحجب", () => {
    const data = { ...caseData("five-dependents-nafaqa"), monthlyIncome: 3400, dependents: 5 };
    expect(amountOf(NO_MINIMUM_RULE, data, { household: household(3, 3) })).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: ["nafaqa-multiplier"],
      pendingDecisionCode: "nafaqa-multiplier",
      multiplier: { concept: "dependents", count: 5 },
      notes: [H("nafaqa-minimum-amount"), H("dependents_mismatch"), H("income-government-support")],
    });
    expect(amountOf(NO_MINIMUM_RULE, data, { household: household(5, 3) })).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: ["nafaqa-multiplier"],
    });
    expect(amountOf(NO_MINIMUM_RULE, data, { household: household(5, 5) })).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: [],
      notes: [H("nafaqa-minimum-amount"), H("income-government-support")],
    });
  });

  it("نسخة منشورة بـ tables: [] تبقى amount وclassification null، وبقية التقييم تمامًا كما مع الجداول", () => {
    for (const rule of [NAFAQA, RENT]) {
      const bare: RuleSchemaV2 = { ...rule, tables: [] };
      delete bare.amountPolicy;
      const data = caseData(rule === NAFAQA ? "five-dependents-nafaqa" : "five-dependents-rent");
      const withTables = evaluateV2(rule, data, "review");
      const without = evaluateV2(bare, data, "review");
      expect(without.outputs.amount).toBeNull();
      expect(without.outputs.classification).toBeNull();
      expect({
        ...without,
        outputs: { ...without.outputs, amount: undefined, classification: undefined },
      }).toEqual({
        ...withTables,
        outputs: { ...withTables.outputs, amount: undefined, classification: undefined },
      });
    }
    // صف قديم بلا مفتاح tables أصلًا (قبل الجداول المالية) كذلك.
    const legacy = { ...NAFAQA } as Partial<RuleSchemaV2>;
    delete legacy.tables;
    expect(evaluateV2(legacy as RuleSchemaV2, BASE, "review").outputs.amount).toBeNull();
  });
});

describe("مخرج تصنيف الإيجار من الجدول (tpl.rent.saving)", () => {
  it("58 ثم 83، والاحتياج 8,000 (5 × 1,400 + 1,000) والوفر صفر و«كامل»، ولا مبلغ نقدي", () => {
    const data = caseData("five-dependents-rent");
    expect(evaluateV2(RENT, data, "review").totalScore).toBe(58);
    expect(evaluateV2(RENT, data, "committee", { voteCategory: "unanimous" }).totalScore).toBe(83);
    expect(classificationOf(data)).toEqual({
      value: "full",
      tableId: "rent_classification",
      count: 5,
      incomeBandCode: "r2",
      needAmount: "8000.00",
      savingAmount: "0.00",
      decisionCodes: [],
      notes: [H("income-government-support")],
    });
    expect(evaluateV2(RENT, data, "review").outputs.amount).toBeNull();
  });

  it("65 بعد الإجماع و«لا يستحق»؛ النقاط لا تضمن الصرف", () => {
    const data = caseData("top-income-rent");
    expect(evaluateV2(RENT, data, "committee", { voteCategory: "unanimous" }).totalScore).toBe(65); // 15 + 15 + 10 + 25
    expect(classificationOf(data)).toMatchObject({
      value: "not_eligible",
      incomeBandCode: "r5",
      needAmount: "3800.00",
      savingAmount: "5800.00",
    }); // 9,600 − 3,800
  });

  it("الجزء التصنيفي: 48 ثم 73 و«نصف» بلا ريال", () => {
    const data = caseData("half-rent");
    expect(evaluateV2(RENT, data, "review").totalScore).toBe(48); // 25 + 15 + 8
    expect(evaluateV2(RENT, data, "committee", { voteCategory: "unanimous" }).totalScore).toBe(73);
    expect(classificationOf(data)).toMatchObject({
      value: "half",
      incomeBandCode: "r4",
      needAmount: "5200.00",
      savingAmount: "3200.00",
    }); // 8,400 − 5,200
    expect(evaluateV2(RENT, data, "review").outputs.amount).toBeNull();
  });

  it("حد شريحة الإيجار يغيّر الوفر أو التصنيف والنقاط ثابتة: 6,800/6,801 بنقاط 75، و8,400/8,401 بنقاط 65", () => {
    // معالان: احتياجهما 3,800. r3 سقفها 6,800: الوفر 3,000 «نصف»؛ وr4 سقفها 8,400: الوفر 4,600 «نصف»؛ وr5 سقفها 9,600: الوفر 5,800 «لا يستحق».
    const cases = [
      [6800, 75, "r3", "3000.00", "half"], // 25 + 15 + 10 + 25
      [6801, 75, "r4", "4600.00", "half"],
      [7900, 75, "r4", "4600.00", "half"],
      [8400, 65, "r4", "4600.00", "half"], // 15 + 15 + 10 + 25
      [8401, 65, "r5", "5800.00", "not_eligible"],
    ] as const;
    for (const [monthlyIncome, total, incomeBandCode, savingAmount, value] of cases) {
      const data = { ...caseData("half-rent-elder"), monthlyIncome };
      expect(
        evaluateV2(RENT, data, "committee", { voteCategory: "unanimous" }).totalScore,
        String(monthlyIncome)
      ).toBe(total);
      expect(classificationOf(data), String(monthlyIncome)).toMatchObject({
        value,
        incomeBandCode,
        needAmount: "3800.00",
        savingAmount,
      });
    }
  });

  it("الدخل فوق 9,600 committee_determined، والكسر برمزه، ولا تصنيف بالعتبات خارج الخلايا ", () => {
    expect(classificationOf({ ...caseData("top-income-rent"), monthlyIncome: 12000 })).toEqual({
      value: null,
      tableId: "rent_classification",
      count: 2,
      incomeBandCode: null,
      needAmount: "3800.00",
      savingAmount: null,
      outOfDomain: "committee_determined",
      decisionCodes: [],
      notes: [H("income-government-support")],
    });
    expect(
      classificationOf({ ...caseData("top-income-rent"), monthlyIncome: 9600.01 })
    ).toMatchObject({
      value: null,
      outOfDomain: "undefined_in_version",
      decisionCodes: ["band-income-ceiling"],
    });
  });
});

describe("ما خارج مجال الجدول", () => {
  it("الإيجار بمعال واحد أو 11 undefined_in_version بلا استعارة صف، والنفقة بـ 11 estimate_unapproved برقم تقديري موسوم", () => {
    for (const dependents of [1, 11])
      expect(classificationOf({ ...caseData("top-income-rent"), dependents })).toMatchObject({
        value: null,
        outOfDomain: "undefined_in_version",
        count: dependents,
        needAmount: null,
        savingAmount: null,
      });
    // دخل 3,500 في n3: 11 × 540 = 5,940.
    expect(amountOf(NAFAQA, { ...BASE, dependents: 11 })).toMatchObject({
      tableAmount: null,
      approvalTier: null,
      outOfDomain: "estimate_unapproved",
      estimateAmount: "5940.00",
      decisionCodes: [],
    });
  });

  it("لا يُعامل 11 كأنه 10 في الإيجار ولا تمتد إليه صيغة الاحتياج، والنفقة لـ11 حساب افتراضي موسوم غير معتمد", () => {
    const rent11 = classificationOf({ monthlyIncome: 3000, dependents: 11, age: 45 });
    const rent10 = classificationOf({ monthlyIncome: 3000, dependents: 10, age: 45 });
    expect(rent10).toMatchObject({ value: "full", needAmount: "12800.00" }); // 10 × 1,000 + 2,800
    expect(rent11).toMatchObject({
      value: null,
      outOfDomain: "undefined_in_version",
      needAmount: null,
    });
    // دخل 2,000 في n2 (مبلغ الفرد 680): 11 × 680 = 7,480 تقديرًا، و10 × 680 = 6,800 من الجدول.
    expect(amountOf(NAFAQA, { ...BASE, monthlyIncome: 2000, dependents: 11 })).toMatchObject({
      tableAmount: null,
      outOfDomain: "estimate_unapproved",
      estimateAmount: "7480.00",
    });
    expect(amountOf(NAFAQA, { ...BASE, monthlyIncome: 2000, dependents: 10 })!.tableAmount).toBe(
      "6800.00"
    );
  });
});

// ── حسم: قالب النفقة الافتراضي بحد أدنى 1,200 بلا «اعتماد أعلى»، ومضروب كل المعالين ──

describe("قالب النفقة بعد حسم nafaqa-minimum-amount وnafaqa-multiplier", () => {
  it("دخل 7,401 و5 معالين ← 1,100 دون الحد: belowMinimum بملاحظته، بلا رمز ولا مستوى، و«غير مؤهل» بسبب ظاهر ولو بالإجماع؛ لا رفع إلى 1,200", () => {
    const low = amountOf(NAFAQA, LOW_AMOUNT_DATA)!;
    expect(low).toEqual({
      tableAmount: "1100.00",
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      decisionCodes: [],
      approvalTier: null,
      belowMinimum: true,
      minimumAmount: "1200.00",
      notes: [
        H("nafaqa_below_minimum"),
        H("no_household_snapshot"),
        H("income-government-support"),
      ],
      multiplier: { concept: "dependents", count: 5 },
    });
    const committee = evaluateV2(NAFAQA, LOW_AMOUNT_DATA, "committee", {
      voteCategory: "unanimous",
    });
    expect(committee).toMatchObject({ totalScore: 79, outcome: "ineligible" });
    expect(committee.explanation).toContain(
      "مبلغ النفقة حسب الجدول (1,100 ريال) دون أقل مبلغ للنفقة (1,200 ريال)"
    );
    // قبل اللجنة لا «غير مؤهل» آلي من المبلغ: النتيجة تحتاج مرحلة داخلية، والبوابة هي التي تمنع العرض (الاختبار الأخير هنا).
    expect(evaluateV2(NAFAQA, LOW_AMOUNT_DATA, "review").outcome).toBe("needs_review");
  });

  it("1,200 بالضبط وما فوقه: «عادي» بلا رمز ولا ملاحظة nafaqa-minimum-amount ولا «اعتماد أعلى» ولا belowMinimum، و«مؤهل» بالإجماع", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...BASE, monthlyIncome: 7000, dependents: 4 }, "1200.00"],
      [caseData("five-dependents-nafaqa"), "2700.00"],
      [caseData("above-minimum"), "1500.00"],
    ];
    for (const [data, amount] of cases) {
      const output = amountOf(NAFAQA, data)!;
      expect(output, amount).toMatchObject({
        tableAmount: amount,
        approvalTier: "standard",
        decisionCodes: [],
        minimumAmount: "1200.00",
      });
      expect(output, amount).not.toHaveProperty("belowMinimum");
      expect(
        output.notes.map(note => note.code),
        amount
      ).not.toContain("nafaqa-minimum-amount");
    }
    expect(
      evaluateV2(NAFAQA, caseData("above-minimum"), "committee", { voteCategory: "unanimous" })
        .outcome
    ).toBe("eligible");
  });

  it("المضروب كل المعالين: اختلاف الأولاد عن المعالين في لقطة الأسرة لا يحجب ولا يضيف ملاحظة household-concepts، واختلاف المصرح عن اللقطة يبقى ملاحظة dependents_mismatch", () => {
    expect(
      amountOf(NAFAQA, caseData("five-dependents-nafaqa"), { household: household(5, 3) })
    ).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: [],
      notes: [H("income-government-support")],
      multiplier: { concept: "dependents", count: 5 },
    });
    expect(
      amountOf(NAFAQA, caseData("five-dependents-nafaqa"), { household: household(4, 4) })
    ).toMatchObject({
      tableAmount: "2700.00",
      decisionCodes: [],
      notes: [H("dependents_mismatch"), H("income-government-support")],
    });
    expect(amountOf(NAFAQA, caseData("five-dependents-nafaqa"))).toMatchObject({
      decisionCodes: [],
      notes: [H("no_household_snapshot"), H("income-government-support")],
    });
  });

  it("بوابة العرض: مبلغ دون الحد يمنع العرض أيًا كانت النقاط (T13 مرفوض وT21 مفتوح)، وما بلغه يُقرأ بالنقاط وحدها", () => {
    const below = evaluateV2(NAFAQA, LOW_AMOUNT_DATA, "review");
    expect(amountBelowMinimumOf(below)).toBe(true);
    const blocked = presentationGate({
      preVoteScore: preVoteScoreOf(below),
      config: NAFAQA_GATE,
      amountBelowMinimum: amountBelowMinimumOf(below),
    });
    expect(blocked).toEqual({
      mode: "score_reachable",
      preVoteScore: 54,
      maxVoteScore: 25,
      finalThreshold: 65,
      reachable: false,
      amountBelowMinimum: true,
    });
    expect(presentationGateBlocks(blocked)).toBe(true);
    const fine = evaluateV2(NAFAQA, caseData("above-minimum"), "review");
    expect(amountBelowMinimumOf(fine)).toBe(false);
    expect(
      presentationGate({
        preVoteScore: preVoteScoreOf(fine),
        config: NAFAQA_GATE,
        amountBelowMinimum: amountBelowMinimumOf(fine),
      })
    ).toEqual({
      mode: "score_reachable",
      preVoteScore: 54,
      maxVoteScore: 25,
      finalThreshold: 65,
      reachable: true,
    });
    // صف v1 أو بلا مخرجات: لا يُقرأ «دون الحد».
    expect(amountBelowMinimumOf({ outputs: null })).toBe(false);
    expect(amountBelowMinimumOf(null)).toBe(false);
  });
});
