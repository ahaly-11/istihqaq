/**
 * سياسة التصويت. جزء من workflowSchema في نسخة السياسة، فهي مُصدَّرة ولا تُعدَّل بعد النشر.
 * تُعرَّف هنا (في shared) لأن WorkflowConfig يحملها؛ منطق الاحتساب tally في server/domain/deliberation/tally.ts.
 * كل قيمة غير محسومة تأخذ التصرف الآمن (الأشد) ومعها رمزها في سجل القرارات.
 */
import type { RoundOutcome, RoundResultCategory, VoteValue } from "./deliberation";
import type { DecisionResult } from "./legacyState";

export type VotePolicy = {
  committeeCode: string;
  required: boolean;
  quorum: "more_than_half_of_council";
  /** المتنحي لا يُحسب في النصاب (الافتراض الأشد). */
  quorumCountsRecused: false;
  denominator: "present_eligible_after_recusal";
  /** الممتنع داخل المقام ولا يُعد موافقة (تصرف آمن لقيمة غير محسومة رمزها في سجل القرارات). */
  abstention: "in_denominator_not_approval";
  /** هل للرئيس صوت ترجيح عند التعادل. الافتراضي false (يُعاد العرض). */
  chairCastingVote: boolean;
  /** أساس احتساب الإجماع: غير محسوم، أو كل الحاضرين المؤهلين، أو كل الأعضاء. */
  unanimityBasis: "undecided" | "all_present_eligible" | "all_members";
  /** لا نتيجة ما بقي حاضر مؤهل لم يصوّت. */
  incomplete: "block";
  /** قاعدة التعادل في «طلب معلومات». الافتراضي block. */
  moreInformationTieRule: "block" | "procedural_no_vote" | "tie_favors_more_information";
  /** تنحٍّ تلقائي للباحثين الذين درسوا الطلب (القاعدة 7). */
  autoRecuseCaseworkers: true;
  /** نقاط التصويت المعتمدة للنفقة والإيجار فقط. */
  scoreMapping?: { unanimous: 25; majority: 12; minority: 0 };
};

export const DEFAULT_VOTE_POLICY: Readonly<VotePolicy> = Object.freeze({
  committeeCode: "main",
  required: true,
  quorum: "more_than_half_of_council",
  quorumCountsRecused: false,
  denominator: "present_eligible_after_recusal",
  abstention: "in_denominator_not_approval",
  chairCastingVote: false,
  unanimityBasis: "undecided",
  incomplete: "block",
  moreInformationTieRule: "block",
  autoRecuseCaseworkers: true,
});

// ---------------------------------------------------------------------------------------------
// دلالات السياسة المشتركة بين الخادم والواجهة. tally نفسها في server/domain/deliberation/tally.ts.
// ---------------------------------------------------------------------------------------------

/** خريطة نقاط التصويت المعتمدة للنفقة والإيجار. أي قيم أخرى يرفضها votePolicyIssues. */
export const VOTE_SCORE_MAPPING = Object.freeze({
  unanimous: 25,
  majority: 12,
  minority: 0,
} as const);

/** نمط تحوّل فيه فئة التصويت إلى نقاط (scoreMapping معرّف)، فيختلف أثر unanimity_undetermined (جدول T16). */
export const isScoreMappedPolicy = (
  policy: Pick<VotePolicy, "scoreMapping"> | null | undefined
): boolean => Boolean(policy?.scoreMapping);

/** نقاط التصويت لفئة الجولة في نمط النقاط، أو null لفئة لا تُبنى عليها نقاط (التعادل وعدم الاكتمال وأساس الإجماع غير المحسوم). */
export function voteCategoryScore(
  category: RoundResultCategory | null | undefined,
  scoreMapping: VotePolicy["scoreMapping"]
): number | null {
  if (!scoreMapping || !category) return null;
  if (category === "unanimous" || category === "majority" || category === "minority")
    return scoreMapping[category];
  return null;
}

/** أثر صوت الترجيح (T17): الموافقة تجعلها أغلبية، والرفض أقلية. الامتناع لا يرجّح. */
export function categoryAfterCastingVote(value: VoteValue): RoundResultCategory | null {
  if (value === "approve") return "majority";
  if (value === "reject") return "minority";
  return null;
}

export type RoundOutcomeRule = {
  deliberation: "awaiting_decision" | "needs_represent";
  outcome: Extract<RoundOutcome, "decision_ready" | "needs_represent">;
  decisionRequired?: string;
};

/**
 * نتيجة T16 بحسب فئة الجولة والنمط (الجدول تحت): الإجماع والأغلبية والأقلية تنتظر القرار، وunanimity_undetermined تنتظره
 * موسومة بالرمز (وفي نمط النقاط مع توقف decision_required حتى الحسم)، والبقية إعادة عرض.
 */
export function roundOutcomeFor(category: RoundResultCategory): RoundOutcomeRule {
  switch (category) {
    case "unanimous":
    case "majority":
    case "minority":
      return { deliberation: "awaiting_decision", outcome: "decision_ready" };
    case "unanimity_undetermined":
      return {
        deliberation: "awaiting_decision",
        outcome: "decision_ready",
        decisionRequired: "voting-unanimity-basis",
      };
    default:
      return { deliberation: "needs_represent", outcome: "needs_represent" };
  }
}

export type DecisionVoteConsistency =
  | { ok: true; decisionCode?: string }
  | {
      ok: false;
      stop: "decision_vote_mismatch" | "decision_required";
      decisionCode?: string;
      messageAr: string;
    };

const APPROVALS: readonly DecisionResult[] = ["approved", "exception_approved"];
const NON_APPROVAL_FINAL: readonly DecisionResult[] = ["rejected", "ineligible"];

/**
 * القاعدة 13: القرار يتبع اتجاه التصويت في كل الأنماط. approved وexception_approved تشترطان unanimous أو majority
 * (أو unanimity_undetermined في نمط بلا نقاط، موسومة)، والأقلية لا تقبل إلا rejected أو ineligible أو more_information.
 * في نمط النقاط مع unanimity_undetermined لا قرار يعتمد على الفئة حتى الحسم (decision_required). وفئات إعادة العرض
 * (التعادل وعدم النصاب وعدم المؤهلين وعدم الاكتمال) لا تقبل قرارًا نهائيًا. more_information إجراء لا يتبع الفئة هنا: يحكمه
 * moreInformationTieRule في فحص الدخول more_information_tie_rule. category = null: لا جولة مغلقة بنتيجة.
 */
export function decisionVoteConsistency(
  result: DecisionResult,
  category: RoundResultCategory | null | undefined,
  options: { scoreMapped: boolean }
): DecisionVoteConsistency {
  if (result === "more_information") return { ok: true };
  const mismatch = (messageAr: string): DecisionVoteConsistency => ({
    ok: false,
    stop: "decision_vote_mismatch",
    messageAr,
  });
  if (!category) return mismatch("لا قرار نهائي بلا جولة مغلقة بنتيجة محتسبة.");
  if (category === "unanimity_undetermined") {
    if (options.scoreMapped)
      return {
        ok: false,
        stop: "decision_required",
        decisionCode: "voting-unanimity-basis",
        messageAr:
          "أساس الإجماع غير محسوم، ونقاط التصويت تتوقف عليه، فلا يُسجَّل قرار حتى يُحسم بند «أساس الإجماع» في سجل القرارات.",
      };
    return { ok: true, decisionCode: "voting-unanimity-basis" };
  }
  if (category === "unanimous" || category === "majority") return { ok: true };
  if (category === "minority")
    return APPROVALS.includes(result)
      ? mismatch(
          "صوّتت أغلبية اللجنة بعدم الموافقة، فلا يُسجَّل اعتماد. المسموح: الرفض أو عدم الأهلية أو طلب معلومات."
        )
      : { ok: true };
  return mismatch(
    "لم تنتهِ الجولة بنتيجة يُبنى عليها قرار (تعادل أو نصاب غير مكتمل أو تصويت غير مكتمل)، فيُعاد العرض."
  );
}

/** نتائج القرار المسموحة لأزرار الرئيس بحسب فئة الجولة والنمط: ما تقبله decisionVoteConsistency بلا توقف. */
export function allowedDecisionResults(
  category: RoundResultCategory | null | undefined,
  options: { scoreMapped: boolean }
): DecisionResult[] {
  return ([...APPROVALS, ...NON_APPROVAL_FINAL, "more_information"] as DecisionResult[]).filter(
    result => decisionVoteConsistency(result, category, options).ok
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * اكتمال سياسة التصويت: نسخة فيها committee بلا سياسة تصويت كاملة خطأ يمنع النشر، وفحص الدخول voting_policy_complete في T14 يرفض فتح التصويت.
 * يفحص الإعداد المحلول (بعد resolveWorkflowConfig) لا الخام: كل حقل بقيمته المسموحة. يعيد رسائل عربية، والمصفوفة الفارغة تعني كاملًا.
 */
export function votePolicyIssues(policy: unknown): string[] {
  if (!isRecord(policy)) return ["سياسة التصويت غير معرّفة في نسخة السياسة."];
  const issues: string[] = [];
  const literal = (key: keyof VotePolicy, allowed: readonly unknown[], label: string) => {
    if (!allowed.includes(policy[key])) issues.push(`${label}: قيمة غير مسموحة.`);
  };
  if (typeof policy.committeeCode !== "string" || policy.committeeCode.trim().length === 0)
    issues.push("رمز اللجنة مطلوب.");
  literal("required", [true, false], "إلزام التصويت");
  literal("quorum", ["more_than_half_of_council"], "النصاب");
  literal("quorumCountsRecused", [false], "حساب المتنحي في النصاب");
  literal("denominator", ["present_eligible_after_recusal"], "مقام الأغلبية");
  literal("abstention", ["in_denominator_not_approval"], "الامتناع");
  literal("chairCastingVote", [true, false], "صوت الرئيس المرجّح");
  literal("unanimityBasis", ["undecided", "all_present_eligible", "all_members"], "أساس الإجماع");
  literal("incomplete", ["block"], "التصويت غير المكتمل");
  literal(
    "moreInformationTieRule",
    ["block", "procedural_no_vote", "tie_favors_more_information"],
    "التعادل في طلب المعلومات"
  );
  literal("autoRecuseCaseworkers", [true], "تنحي دارسي الطلب");
  if (policy.scoreMapping !== undefined) {
    const mapping = policy.scoreMapping;
    if (
      !isRecord(mapping) ||
      mapping.unanimous !== VOTE_SCORE_MAPPING.unanimous ||
      mapping.majority !== VOTE_SCORE_MAPPING.majority ||
      mapping.minority !== VOTE_SCORE_MAPPING.minority ||
      Object.keys(mapping).length !== 3
    )
      issues.push("نقاط التصويت المعتمدة 25 للإجماع و12 للأغلبية و0 للأقلية.");
  }
  return issues;
}
