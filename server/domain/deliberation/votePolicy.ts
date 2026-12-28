/**
 * سياسة التصويت في الخادم. الدلالات المشتركة مع الواجهة في shared/workflow/votePolicy.ts
 * وهنا ما يقرأ نسخة السياسة واللجنة:
 *  - votePolicyForVersion: workflowSchema المنشور ← resolveWorkflowConfig ← voting، ثم votePolicyIssues (فحص T14 voting_policy_complete
 *    ومدقق النشر). إعداد سير عمل غير صالح لا يرمي هنا: يعود بالافتراضي الآمن ومعه المشكلة، فيرفض T14 بـ vote_policy_incomplete.
 *  - councilSizeFor / councilSizeOf: N = committees.officialSize إن ضُبط، وإلا العضويات السارية عند الفتح (قرار مطلوب).
 *  - votePolicySnapshotOf / roundCouncilSizeBasis: أساس N يُجمَّد في لقطة الجولة عند T14 ويُقرأ عند T16 (فشل مغلق إن غاب).
 *  - moreInformationRuleCheck: لفحص T20b more_information_tie_rule، بالبدائل الثلاثة خلف الإعداد، والحزمة السارية إلزامية.
 *  - loadMoreInformationRuleCheck: الشيء نفسه من القاعدة في المعاملة (أحدث جولة مغلقة والحزمة غير المنسوخة)، فيوصله فحص الدخول بسطر.
 */
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import {
  DEFAULT_VOTE_POLICY,
  isScoreMappedPolicy,
  votePolicyIssues,
  type VotePolicy,
} from "@shared/workflow/votePolicy";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import type { Tx } from "../../workflow/contract";
import { latestClosedRound, latestPackage } from "./roundEvents";
import { isDecisionReadyCategory, type CouncilSizeBasis } from "./tally";

export type VersionVotePolicy = { policy: VotePolicy; issues: string[] };

/** سياسة التصويت المحلولة لنسخة سياسة، ومشكلات اكتمالها (فارغة = كاملة). */
export function votePolicyForVersion(version: { workflowSchema: unknown }): VersionVotePolicy {
  try {
    const policy = resolveWorkflowConfig(version.workflowSchema).voting;
    return { policy, issues: votePolicyIssues(policy) };
  } catch (error) {
    return { policy: { ...DEFAULT_VOTE_POLICY }, issues: [(error as Error).message] };
  }
}

/** هل النمط نمط نقاط (النفقة والإيجار)؟ من لقطة الجولة votePolicySnapshot لا من النسخة الحالية. */
export const scoreMappedFromSnapshot = (snapshot: unknown): boolean =>
  isScoreMappedPolicy(
    snapshot && typeof snapshot === "object" ? (snapshot as Pick<VotePolicy, "scoreMapping">) : null
  );

export type CouncilSize = {
  councilSize: number;
  basis: CouncilSizeBasis;
  decisionCode?: "voting-council-size";
};

/**
 * N وأساسه. officialSize = null أو undefined: العضويات السارية، موسومة. officialSize عدد صحيح موجب: هو N.
 * قيمة رسمية غير صالحة (صفر أو سالب أو كسر) تعطي 0 فيرفض T14 بـ committee_empty، ولا يُخترع N من العضويات.
 */
export function councilSizeOf(
  committee: { officialSize: number | null | undefined },
  activeMembershipCount: number
): CouncilSize {
  const official = committee.officialSize;
  if (official === null || official === undefined)
    return {
      councilSize: Math.max(0, Math.trunc(activeMembershipCount)),
      basis: "active_memberships",
      decisionCode: "voting-council-size",
    };
  return {
    councilSize: Number.isInteger(official) && official > 0 ? official : 0,
    basis: "official",
  };
}

/** N وحده: يحفظه T14 في deliberation_rounds.councilSize، ويفحص council_size_positive أنه >= 1. */
export const councilSizeFor = (
  committee: { officialSize: number | null },
  activeMembershipCount: number
): number => councilSizeOf(committee, activeMembershipCount).councilSize;

/** مفتاح أساس N في لقطة السياسة المجمّدة (deliberation_rounds.votePolicySnapshot عمود json بلا نوع، فلا ترحيل). */
export const COUNCIL_SIZE_BASIS_KEY = "councilSizeBasis" as const;
const isCouncilSizeBasis = (value: unknown): value is CouncilSizeBasis =>
  value === "official" || value === "active_memberships";

/** T14: لقطة السياسة كما تُجمَّد في الجولة، ومعها أساس N عند الفتح، فيقرؤه الإغلاق (T16) ولا يعيد استنتاجه من اللجنة بعد تغيّرها. */
export const votePolicySnapshotOf = (
  policy: VotePolicy,
  basis: CouncilSizeBasis
): VotePolicy & { councilSizeBasis: CouncilSizeBasis } => ({
  ...policy,
  [COUNCIL_SIZE_BASIS_KEY]: basis,
});

/**
 * أساس N لجولة قائمة (يمرَّر إلى tally عند الإغلاق وفي فحوص الدخول). المحفوظ في اللقطة أولًا. وإن غاب (جولة فُتحت قبل حفظه) فـ official
 * فقط حين يكون الحجم الرسمي الحالي صالحًا ويساوي N المحفوظ في الجولة، وإلا active_memberships (فشل مغلق: الرمز ظاهر ولا إجماع مستنتج).
 */
export function roundCouncilSizeBasis(
  round: { votePolicySnapshot: unknown; councilSize: number },
  committee: { officialSize: number | null | undefined } | null | undefined
): CouncilSizeBasis {
  const snapshot = round.votePolicySnapshot;
  const stored =
    snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      ? (snapshot as Record<string, unknown>)[COUNCIL_SIZE_BASIS_KEY]
      : undefined;
  if (isCouncilSizeBasis(stored)) return stored;
  const official = committee?.officialSize;
  return typeof official === "number" &&
    Number.isInteger(official) &&
    official > 0 &&
    official === round.councilSize
    ? "official"
    : "active_memberships";
}

export type MoreInformationRuleCheck =
  | { ok: true; basis: "committee_vote" | "procedural" }
  | {
      ok: false;
      stop: "decision_required";
      decisionCode: "voting-more-info-tie";
      messageAr: string;
    };

/** أحدث جولة مغلقة للطلب بفئتها، ومعرّف حزمتها إن عُرف. */
export type LatestClosedRound = { category: RoundResultCategory | null; packageId?: number | null };

/**
 * فحص T20b more_information_tie_rule (الافتراضي block، أي يلزم جولة مغلقة بلا تعادل). سؤال التعادل وحده:
 *  - جولة بنتيجة يُبنى عليها قرار (unanimous وmajority وminority وunanimity_undetermined): مقبول بأساس التصويت في كل البدائل.
 *  - تعادل: block يرفض decision_required، وtie_favors_more_information يقبل بأساس التصويت، وprocedural_no_vote إجراءً.
 *  - جولة مغلقة بلا نتيجة وبلا تعادل (quorum_not_met وno_eligible_voters وincomplete): «جولة مغلقة بلا تعادل»، فيُقبل إجراءً
 *    (basis = procedural) في كل البدائل. فيبلغه فرع needs_represent في T20b بالافتراضي، ولا يُعرض للرئيس رمز على غير تعادل.
 *  - لا جولة مغلقة على الحزمة الحالية: block وtie_favors يرفضان (يلزم جولة مغلقة)، وprocedural_no_vote يقبل إجراءً.
 * latestRound: أحدث جولة مغلقة للطلب. options.currentPackageId (إلزامي): معرّف الحزمة السارية، أو null بلا حزمة سارية؛ فجولة على
 * حزمة أخرى (نُسخت بـ T18 أو T19) أو بلا معرّف حزمة تُعامل كأن لا جولة، فلا يُبنى طلب المعلومات بأساس التصويت على جولة لبيانات لم تعد
 * قائمة. إلزامي في النوع عمدًا: إغفاله كان يقبل بأساس التصويت جولة على حزمة منسوخة (فشل مفتوح).
 */
export function moreInformationRuleCheck(
  policy: Pick<VotePolicy, "moreInformationTieRule">,
  latestRound: LatestClosedRound | null,
  options: { currentPackageId: number | null }
): MoreInformationRuleCheck {
  const stale =
    latestRound !== null &&
    (options.currentPackageId === null || latestRound.packageId !== options.currentPackageId);
  const category = stale ? null : (latestRound?.category ?? null);
  const rule = policy.moreInformationTieRule;
  if (isDecisionReadyCategory(category)) return { ok: true, basis: "committee_vote" };
  if (category === "tie") {
    if (rule === "tie_favors_more_information") return { ok: true, basis: "committee_vote" };
    if (rule === "procedural_no_vote") return { ok: true, basis: "procedural" };
    return {
      ok: false,
      stop: "decision_required",
      decisionCode: "voting-more-info-tie",
      messageAr:
        "تعادلت الأصوات، وطلب المعلومات على التعادل قرار مؤسسي مفتوح، فيُعاد العرض بدلًا منه.",
    };
  }
  if (category !== null || rule === "procedural_no_vote") return { ok: true, basis: "procedural" };
  return {
    ok: false,
    stop: "decision_required",
    decisionCode: "voting-more-info-tie",
    messageAr: stale
      ? "أحدث جولة مغلقة على ملف عرض لم يعد ساريًا، فطلب المعلومات يلزمه جولة مغلقة على ملف العرض الحالي."
      : "طلب المعلومات يلزمه جولة مغلقة على ملف العرض الحالي ما دام قرار طلب المعلومات غير محسوم. أحِل الطلب إلى اللجنة أولًا.",
  };
}

/**
 * من القاعدة: أحدث جولة مغلقة للطلب (latestClosedRound) والحزمة غير المنسوخة (latestPackage)، ثم moreInformationRuleCheck.
 * السياسة من المستدعي (لقطة أحدث جولة، وإلا سياسة نسخة الطلب). فيصير فحص T20b more_information_tie_rule سطرًا واحدًا بتعريف واحد للقاعدة.
 */
export async function loadMoreInformationRuleCheck(
  tx: Tx,
  applicationId: number,
  policy: Pick<VotePolicy, "moreInformationTieRule">
): Promise<MoreInformationRuleCheck> {
  const round = await latestClosedRound(tx, applicationId);
  const pkg = await latestPackage(tx, applicationId);
  return moreInformationRuleCheck(
    policy,
    round ? { category: round.resultCategory ?? null, packageId: round.packageId } : null,
    { currentPackageId: pkg?.id ?? null }
  );
}
