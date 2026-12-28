import { describe, expect, it } from "vitest";
import { evaluateEligibility, type RuleSchemaV2 } from "../rulesEngine";
import { addPoints, roundPoints } from "./points";
import { V2_BOUNDARY_CONVENTION } from "./v2/evaluate";
import { finalScoreWithVote, presentationGate, preVoteScoreOf } from "./v2/gate";

const factor = (id: string, points: number, stage: "applicant" | "committee" = "applicant") => ({
  id,
  label: id,
  fieldId: id,
  kind: "select",
  stage,
  required: true,
  matchPolicy: "unique",
  bands: [
    {
      id: "yes",
      label: "yes",
      sourceText: "yes",
      equals: "yes",
      effects: [{ type: "score", points }],
    },
  ],
});

/** نسخة حدّها 60، ونقاطها العشرية مجموعها 60 تمامًا: 17.6 + 18.2 + 3.9 + 0.3 ثم 20 للتصويت. */
const RULE = {
  schemaVersion: 2,
  boundaryConvention: V2_BOUNDARY_CONVENTION,
  assessmentPattern: "score_threshold",
  scoring: { threshold: 60, voteFactorId: "vote", scaleMax: 100 },
  factors: [
    factor("a", 17.6),
    factor("b", 18.2),
    factor("c", 3.9),
    factor("d", 0.3),
    factor("vote", 20, "committee"),
  ],
  conditions: [],
  controls: [],
  groups: [],
  pendingDecisions: [],
} as unknown as RuleSchemaV2;
const ANSWERS = { a: "yes", b: "yes", c: "yes", d: "yes" };

describe("جمع النقاط العشرية", () => {
  it("لا ينقص المجموع عن الحد بأثر الفاصلة العشرية", () => {
    expect(17.6 + 18.2 + 3.9 + 0.3 + 20).toBeLessThan(60);
    expect(addPoints(17.6, 18.2, 3.9, 0.3, 20)).toBe(60);
    expect(addPoints(0.1, 0.2)).toBe(0.3);
    expect(addPoints()).toBe(0);
    expect(roundPoints(59.99)).toBe(59.99);
  });

  it("من بلغ الحد تمامًا مؤهل، ولا تحجبه بوابة العرض قبل التصويت", () => {
    const final = evaluateEligibility(RULE, { ...ANSWERS, vote: "yes" }, "committee");
    expect(final.totalScore).toBe(60);
    expect(final.outcome).toBe("eligible");

    const review = evaluateEligibility(RULE, ANSWERS, "review");
    const preVoteScore = preVoteScoreOf(review as Parameters<typeof preVoteScoreOf>[0]);
    expect(preVoteScore).toBe(40);
    expect(
      presentationGate({
        preVoteScore,
        config: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 60 },
      })?.reachable
    ).toBe(true);
  });

  it("ومن نقص عن الحد نقصًا حقيقيًا يبقى دونه", () => {
    const below = {
      ...RULE,
      factors: [...RULE.factors.filter(item => item.id !== "d"), factor("d", 0.29)],
    } as unknown as RuleSchemaV2;
    const result = evaluateEligibility(below, { ...ANSWERS, vote: "yes" }, "committee");
    expect(result.totalScore).toBe(59.99);
    expect(result.outcome).toBe("ineligible");
  });

  it("المجموع مع نقاط التصويت يُقرَّب كذلك", () => {
    expect(
      finalScoreWithVote(39.7, "majority", { majority: 20.3 } as unknown as Parameters<
        typeof finalScoreWithVote
      >[2])
    ).toBe(60);
  });
});
