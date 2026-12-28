import { describe, expect, it } from "vitest";
import { VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { REFERENCE_CASES } from "@shared/fixtures/programs/scoringPrograms";
import { evaluateEligibility, policyTemplates, policyTemplatesV2 } from "../../rulesEngine";
import {
  finalScoreWithVote,
  meetsFinalThreshold,
  presentationGate,
  presentationGateBlocks,
  preVoteScoreOf,
} from "./gate";

const NAFAQA_GATE = { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 } as const;

describe("بوابة العرض acceptance-threshold", () => {
  it("55 + 25 ≥ 65 فيُعرض، و39 + 25 < 65 لا يُعرض، والحد نفسه 40 يُعرض", () => {
    expect(presentationGate({ preVoteScore: 55, config: NAFAQA_GATE })).toEqual({
      mode: "score_reachable",
      preVoteScore: 55,
      maxVoteScore: 25,
      finalThreshold: 65,
      reachable: true,
    });
    expect(presentationGate({ preVoteScore: 40, config: NAFAQA_GATE })?.reachable).toBe(true);
    expect(presentationGate({ preVoteScore: 39, config: NAFAQA_GATE })?.reachable).toBe(false);
    expect(
      presentationGateBlocks(presentationGate({ preVoteScore: 39, config: NAFAQA_GATE }))
    ).toBe(true);
  });

  it("المجموع النهائي بالأغلبية 67 وبالإجماع 80 (يبلغان 65)، وبالأقلية 55 (لا يبلغ)، والتعادل وأساس الإجماع غير المحسوم بلا مجموع", () => {
    expect(finalScoreWithVote(55, "majority", VOTE_SCORE_MAPPING)).toBe(67);
    expect(finalScoreWithVote(55, "unanimous", VOTE_SCORE_MAPPING)).toBe(80);
    expect(finalScoreWithVote(55, "minority", VOTE_SCORE_MAPPING)).toBe(55);
    expect(meetsFinalThreshold(67, NAFAQA_GATE)).toBe(true);
    expect(meetsFinalThreshold(55, NAFAQA_GATE)).toBe(false);
    expect(finalScoreWithVote(55, "tie", VOTE_SCORE_MAPPING)).toBeNull();
    expect(finalScoreWithVote(55, "unanimity_undetermined", VOTE_SCORE_MAPPING)).toBeNull();
    expect(finalScoreWithVote(55, "majority", undefined)).toBeNull();
    expect(finalScoreWithVote(null, "majority", VOTE_SCORE_MAPPING)).toBeNull();
  });

  it("بلا بوابة (none) يُعرض دائمًا، والنقاط غير المحسوبة لا تمنع العرض ولا تبيح قرار عدم العرض", () => {
    expect(presentationGate({ preVoteScore: 10, config: { mode: "none" } })).toMatchObject({
      mode: "none",
      reachable: true,
    });
    expect(presentationGate({ preVoteScore: null, config: { mode: "none" } })?.reachable).toBe(
      true
    );
    expect(presentationGate({ preVoteScore: null, config: NAFAQA_GATE })).toBeNull();
    expect(presentationGateBlocks(null)).toBe(false);
    expect(meetsFinalThreshold(70, { mode: "none" })).toBeNull();
    expect(preVoteScoreOf({ totalScore: "61.50" })).toBe(61.5);
    expect(preVoteScoreOf({ totalScore: null })).toBeNull();
  });

  it("صف v2 محفوظ بلا outputs لا يرجع إلى totalScore، فلا يُحجب العرض بمجموع غير محسوم", () => {
    const review = evaluateEligibility(
      policyTemplatesV2.nafaqa,
      {
        monthlyIncome: 3500,
        dependents: 0,
        age: 17,
        housingOwnership: "rent",
        healthStatus: "healthy",
      },
      "review"
    );
    expect(preVoteScoreOf(review)).toBeNull();
    const stored = {
      totalScore: String(review.totalScore),
      factorResults: review.factors,
      outputs: null,
      engineVersion: "2.0",
      boundaryConvention: "lower_inclusive_upper_exclusive",
    };
    expect(preVoteScoreOf(stored)).toBeNull();
    expect(preVoteScoreOf({ ...stored, boundaryConvention: null })).toBeNull();
    expect(preVoteScoreOf({ ...stored, engineVersion: null })).toBeNull();
    expect(
      presentationGateBlocks(
        presentationGate({ preVoteScore: preVoteScoreOf(stored), config: NAFAQA_GATE })
      )
    ).toBe(false);
    expect(
      preVoteScoreOf({
        totalScore: "47.00",
        outputs: null,
        engineVersion: "1",
        boundaryConvention: "legacy_closed",
      })
    ).toBe(47);
  });

  it("تقييم v1 بمرحلة اللجنة لا تدخل نقاط تصويته في البوابة (35 + 25 تصويت لا تصير 60 قبل التصويت)", () => {
    const data = REFERENCE_CASES.find(item => item.code === "below-minimum")!.data;
    const review = evaluateEligibility(policyTemplates.nafaqa, data, "review");
    for (const [vote, points] of [
      ["unanimous", 25],
      ["majority", 12],
      ["minority", 0],
    ] as const) {
      const committee = evaluateEligibility(
        policyTemplates.nafaqa,
        { ...data, committeeVote: vote },
        "committee"
      );
      expect(committee.totalScore).toBe(review.totalScore + points);
      expect(preVoteScoreOf(committee)).toBe(review.totalScore);
      const stored = {
        totalScore: committee.totalScore.toFixed(2),
        factorResults: committee.factors,
        outputs: null,
        engineVersion: "1",
        boundaryConvention: "legacy_closed",
      };
      expect(preVoteScoreOf(stored)).toBe(review.totalScore);
    }
    const factorResults = [
      { factorId: "income", value: 3000, score: 35, status: "matched" },
      { factorId: "committeeVote", value: "unanimous", score: 25, status: "matched" },
    ];
    const gate = presentationGate({
      preVoteScore: preVoteScoreOf({
        totalScore: "60.00",
        factorResults,
        outputs: null,
        engineVersion: "1",
      }),
      config: NAFAQA_GATE,
    });
    expect(gate).toMatchObject({ preVoteScore: 35, reachable: false });
    expect(
      preVoteScoreOf({
        totalScore: 32,
        factorResults: [{ factorId: "vote", value: "majority", score: 12, status: "matched" }],
      })
    ).toBe(20);
    expect(preVoteScoreOf({ totalScore: 30, factorResults: "تالف" })).toBeNull();
  });

  it("تقييم v1 غير محسوم (عمر 17 خارج الشرائح، أو صحة لم تُدخل، أو عامل مراجعة لم يحن) لا يُعطي رقمًا، فلا يُحجب العرض ولا يُفتح T21 بمجموع مخمَّن", () => {
    const age17 = evaluateEligibility(
      policyTemplates.nafaqa,
      { monthlyIncome: 9500, dependents: 2, age: 17, housingOwnership: "owned" },
      "review"
    );
    expect(age17.factors.map(item => `${item.factorId}:${item.status}`)).toEqual([
      "income:matched",
      "dependents:matched",
      "age:unmatched",
      "housing:matched",
      "health:missing",
      "committeeVote:not_applicable",
    ]);
    expect(preVoteScoreOf(age17)).toBeNull();
    const stored = {
      totalScore: age17.totalScore.toFixed(2),
      factorResults: age17.factors,
      outputs: null,
      engineVersion: "1",
      boundaryConvention: "legacy_closed",
    };
    expect(preVoteScoreOf(stored)).toBeNull();
    const gate = presentationGate({ preVoteScore: preVoteScoreOf(stored), config: NAFAQA_GATE });
    expect(gate).toBeNull();
    expect(presentationGateBlocks(gate)).toBe(false);
    const healthMissing = evaluateEligibility(
      policyTemplates.nafaqa,
      { monthlyIncome: 9500, dependents: 2, age: 30, housingOwnership: "owned" },
      "review"
    );
    expect(healthMissing.factors.find(item => item.factorId === "health")?.status).toBe("missing");
    expect(preVoteScoreOf(healthMissing)).toBeNull();
    const applicantStage = evaluateEligibility(
      policyTemplates.nafaqa,
      {
        monthlyIncome: 9500,
        dependents: 2,
        age: 30,
        housingOwnership: "owned",
        healthStatus: "healthy",
      },
      "applicant"
    );
    expect(applicantStage.factors.find(item => item.factorId === "health")?.status).toBe(
      "not_applicable"
    );
    expect(preVoteScoreOf(applicantStage)).toBeNull();
    const settled = evaluateEligibility(
      policyTemplates.nafaqa,
      {
        monthlyIncome: 9500,
        dependents: 2,
        age: 30,
        housingOwnership: "owned",
        healthStatus: "healthy",
      },
      "review"
    );
    expect(settled.factors.find(item => item.factorId === "committeeVote")?.status).toBe(
      "not_applicable"
    );
    expect(preVoteScoreOf(settled)).toBe(settled.totalScore);
    expect(
      preVoteScoreOf({ totalScore: 30, factorResults: [{ factorId: "income", score: 30 }] })
    ).toBeNull();
  });

  it("عامل v1 مطابق بأثر غير نقطي (evidence_request أو referral) يُسقط نقاط شريحته، فالمجموع ناقص غير محسوم: لا رقم ولا حجب ولا T21 (acceptance-threshold)", () => {
    const rule = structuredClone(policyTemplates.nafaqa);
    const income = rule.factors.find(factor => factor.id === "income")!;
    const top = income.bands.find(band => band.id === "income-4")!;
    expect(top.score).toBe(5);
    const data = {
      monthlyIncome: 12000,
      dependents: 5,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "disability",
    };
    for (const type of ["evidence_request", "referral"] as const) {
      top.effect = { type, message: "أثر غير نقطي للشريحة" };
      const evaluation = evaluateEligibility(rule, data, "review");
      expect(evaluation.factors.find(item => item.factorId === "income")).toMatchObject({
        status: "matched",
        score: 0,
        effectType: type,
      });
      expect(preVoteScoreOf(evaluation)).toBeNull();
      const stored = {
        totalScore: evaluation.totalScore.toFixed(2),
        factorResults: evaluation.factors,
        outputs: null,
        engineVersion: "1",
        boundaryConvention: "legacy_closed",
      };
      expect(preVoteScoreOf(stored)).toBeNull();
      const gate = presentationGate({ preVoteScore: preVoteScoreOf(stored), config: NAFAQA_GATE });
      expect(gate).toBeNull();
      expect(presentationGateBlocks(gate)).toBe(false);
    }
    // للمقارنة: الأثر النقطي نفسه يحتسب نقاط الشريحة (5 + 10 + 7 + 10 + 10 = 42 لا 37)، فالطلب قابل للعرض (42 + 25 >= 65).
    delete top.effect;
    const scored = evaluateEligibility(rule, data, "review");
    expect(scored.totalScore).toBe(42);
    expect(preVoteScoreOf(scored)).toBe(42);
    expect(
      presentationGate({ preVoteScore: preVoteScoreOf(scored), config: NAFAQA_GATE })
    ).toMatchObject({ reachable: true });
    // hard_block محسوم (أثره المنع لا النقاط)، وغياب effectType (صفوف قديمة) يُعامل نقاطًا.
    expect(
      preVoteScoreOf({
        totalScore: 30,
        factorResults: [
          { factorId: "income", score: 0, status: "matched", effectType: "hard_block" },
        ],
      })
    ).toBe(30);
    expect(
      preVoteScoreOf({
        totalScore: 30,
        factorResults: [{ factorId: "income", score: 30, status: "matched", effectType: "score" }],
      })
    ).toBe(30);
    expect(
      preVoteScoreOf({
        totalScore: 30,
        factorResults: [{ factorId: "income", score: 0, status: "matched", effectType: "مجهول" }],
      })
    ).toBeNull();
  });
});
