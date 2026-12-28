import { describe, expect, it } from "vitest";
import { ROUND_RESULT_CATEGORIES } from "./deliberation";
import {
  DEFAULT_VOTE_POLICY,
  VOTE_SCORE_MAPPING,
  categoryAfterCastingVote,
  isScoreMappedPolicy,
  roundOutcomeFor,
  voteCategoryScore,
  votePolicyIssues,
} from "./votePolicy";
import { resolveWorkflowConfig } from "./workflowConfig";

describe("سياسة التصويت ودلالاتها المشتركة", () => {
  it("الافتراضي الآمن كامل، وأي حقل ناقص أو خارج القيم المسموحة يُرفض", () => {
    expect(votePolicyIssues(DEFAULT_VOTE_POLICY)).toEqual([]);
    expect(votePolicyIssues(resolveWorkflowConfig(null).voting)).toEqual([]);
    expect(votePolicyIssues(null)).toHaveLength(1);
    expect(votePolicyIssues({ ...DEFAULT_VOTE_POLICY, committeeCode: " " })).toEqual([
      "رمز اللجنة مطلوب.",
    ]);
    expect(votePolicyIssues({ ...DEFAULT_VOTE_POLICY, quorumCountsRecused: true })).toHaveLength(1);
    expect(
      votePolicyIssues({ ...DEFAULT_VOTE_POLICY, moreInformationTieRule: "chair_decides" })
    ).toHaveLength(1);
    expect(votePolicyIssues({ ...DEFAULT_VOTE_POLICY, autoRecuseCaseworkers: false })).toHaveLength(
      1
    );
    const { chairCastingVote: _omitted, ...missing } = DEFAULT_VOTE_POLICY;
    expect(votePolicyIssues(missing)).toHaveLength(1);
    expect(votePolicyIssues({ ...DEFAULT_VOTE_POLICY, scoreMapping: VOTE_SCORE_MAPPING })).toEqual(
      []
    );
    expect(
      votePolicyIssues({
        ...DEFAULT_VOTE_POLICY,
        scoreMapping: { unanimous: 25, majority: 10, minority: 0 },
      })
    ).toHaveLength(1);
  });

  it("نقاط التصويت في نمط النقاط فقط، والتعادل وعدم الاكتمال وأساس الإجماع غير المحسوم بلا نقاط", () => {
    expect(isScoreMappedPolicy(DEFAULT_VOTE_POLICY)).toBe(false);
    expect(isScoreMappedPolicy({ scoreMapping: VOTE_SCORE_MAPPING })).toBe(true);
    expect(voteCategoryScore("unanimous", VOTE_SCORE_MAPPING)).toBe(25);
    expect(voteCategoryScore("majority", VOTE_SCORE_MAPPING)).toBe(12);
    expect(voteCategoryScore("minority", VOTE_SCORE_MAPPING)).toBe(0);
    for (const category of [
      "tie",
      "incomplete",
      "quorum_not_met",
      "no_eligible_voters",
      "unanimity_undetermined",
    ] as const)
      expect(voteCategoryScore(category, VOTE_SCORE_MAPPING)).toBeNull();
    expect(voteCategoryScore("unanimous", undefined)).toBeNull();
  });

  it("نتيجة T16 لكل فئة (جدول)، وصوت الترجيح يحسم التعادل وحده", () => {
    for (const category of ROUND_RESULT_CATEGORIES) {
      const rule = roundOutcomeFor(category);
      const decisionReady = [
        "unanimous",
        "majority",
        "minority",
        "unanimity_undetermined",
      ].includes(category);
      expect(rule.deliberation, category).toBe(
        decisionReady ? "awaiting_decision" : "needs_represent"
      );
      expect(rule.outcome, category).toBe(decisionReady ? "decision_ready" : "needs_represent");
    }
    expect(roundOutcomeFor("unanimity_undetermined").decisionRequired).toBe(
      "voting-unanimity-basis"
    );
    expect(categoryAfterCastingVote("approve")).toBe("majority");
    expect(categoryAfterCastingVote("reject")).toBe("minority");
    expect(categoryAfterCastingVote("abstain")).toBeNull();
  });
});
