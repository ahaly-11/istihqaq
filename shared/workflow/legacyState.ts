/**
 * العمود القديم support_applications.state مشتق من المحاور، ويكتبه المنفّذ وحده من هذه الدالة.
 * وفيه أيضًا ربط الحالة القديمة بالمحاور لترحيل بيانات الإصدار السابق: تعبئة 0017 بلغة SQL تطابقه تمامًا
 * ويستعمله سكربت workflow-axes (--report و--verify) عبر server/workflow/legacyAxes.ts، فلا يتكرر الربط بصيغ متعددة.
 */
import type { Axes, AxisPatch, EligibilityStatus, GrantStatus } from "./axes";
import { INITIAL_AXES, applyAxisPatch } from "./axes";
import { deriveAwaiting, type Awaiting } from "./awaiting";

export const DECISION_RESULTS = [
  "approved",
  "rejected",
  "ineligible",
  "exception_approved",
  "more_information",
] as const;
export type DecisionResult = (typeof DECISION_RESULTS)[number];
export const isFinalDecisionResult = (result: DecisionResult) => result !== "more_information";

/** قيم enum العمود state بعد 0017: حُذفت exception_review، وcommittee_voting وclosed قيمتان مشتقتان. */
export const LEGACY_APPLICATION_STATES = [
  "draft",
  "submitted",
  "awaiting_documents",
  "under_review",
  "ready_for_committee",
  "committee_voting",
  "approved",
  "rejected",
  "ineligible",
  "closed",
] as const;
export type LegacyApplicationState = (typeof LEGACY_APPLICATION_STATES)[number];
/** قيم ما قبل 0017 (للترحيل وحده). */
export type PreMigrationApplicationState = LegacyApplicationState | "exception_review";

/**
 * اشتقاق الحالة القديمة: أول شرط يتحقق يحدد النتيجة.
 * currentDecisionResult نتيجة القرار الذي يشير إليه currentDecisionId (أو null).
 * الطلب المحسوم بلا قرار نهائي مخالفة للثابت I2؛ تعيد الدالة له «closed» (حالة نهائية تقفل التعديل ولا تظهره معتمدًا)
 * حتى تبقى كاملة لكل تركيبة، ويكشف المخالفةَ فحصُ الثوابت.
 */
export function deriveLegacyState(
  axes: Axes,
  currentDecisionResult: DecisionResult | null
): LegacyApplicationState {
  if (axes.request === "draft") return "draft";
  if (axes.request === "withdrawn" || axes.request === "administratively_closed") return "closed";
  if (axes.request === "decided") {
    if (currentDecisionResult === "approved" || currentDecisionResult === "exception_approved")
      return "approved";
    if (currentDecisionResult === "rejected") return "rejected";
    if (currentDecisionResult === "ineligible") return "ineligible";
    return "closed";
  }
  if (axes.deliberation === "awaiting_vote" || axes.deliberation === "awaiting_decision")
    return "committee_voting";
  if (
    axes.verification === "complete" &&
    (axes.eligibility === "meets" ||
      axes.deliberation === "in_preparation" ||
      axes.deliberation === "needs_represent")
  )
    return "ready_for_committee";
  if (axes.verification === "incomplete") return "awaiting_documents";
  if (
    axes.verification === "in_progress" ||
    axes.verification === "conflicting" ||
    axes.verification === "complete"
  )
    return "under_review";
  return "submitted";
}

export type EvaluationOutcome = "eligible" | "ineligible" | "needs_review" | "incomplete";

/** محور الأهلية من نتيجة آخر تقييم غير مبدئي؛ لا تقييم يعني «غير محسومة». */
export function eligibilityFromOutcome(
  outcome: EvaluationOutcome | null | undefined
): EligibilityStatus {
  switch (outcome) {
    case "eligible":
      return "meets";
    case "ineligible":
      return "does_not_meet";
    case "needs_review":
      return "needs_study";
    default:
      return "undetermined";
  }
}

export type ProposalForGrant = {
  status: "draft" | "proposed" | "approved" | "rejected" | "returned" | "invalidated";
  approvalCount: number;
  approvalsRequired: number;
};

/**
 * محور المنحة من الاقتراحات: «معتمدة» = اقتراح approved بلغ الاعتمادات المطلوبة
 * و«قيد الاعتماد» = approved دونها، و«مقترحة» = proposed، وإلا «غير محددة». approvalsRequired = 2 إن اشترطت قاعدة المنفعة
 * اعتمادين (أو لم توجد قاعدة)، و0 إن لم تشترط.
 */
export function grantFromProposals(proposals: readonly ProposalForGrant[]): GrantStatus {
  // الأعلى رتبة بين الاقتراحات (مطابق لـ MAX في تعبئة 0017): معتمدة، ثم قيد الاعتماد، ثم مقترحة.
  const rank = (proposal: ProposalForGrant) =>
    proposal.status === "approved"
      ? proposal.approvalCount >= proposal.approvalsRequired
        ? 3
        : 2
      : proposal.status === "proposed"
        ? 1
        : 0;
  const best = proposals.reduce((max, proposal) => Math.max(max, rank(proposal)), 0);
  return best === 3
    ? "approved"
    : best === 2
      ? "under_approval"
      : best === 1
        ? "proposed"
        : "undetermined";
}

/**
 * عدد الاعتمادات المطلوبة لاقتراح: 2 إن اشترطت القاعدة اعتمادين أو غابت القاعدة، وإلا اعتماد واحد
 * لا صفر، فلا تصير المنفعة «معتمدة» بلا اعتماد صاحب الصلاحية. للمنفّذ والقراءات الحية (grantFor وT25 وbenefits.ts).
 */
export const approvalsRequiredFor = (dualApprovalRequired: number | null | undefined) =>
  (dualApprovalRequired ?? 1) === 1 ? 2 : 1;
/**
 * الربط التاريخي في SQL الهجرتين 0017 (السطر 269) و0018 (السطر 270): غير الثنائي يعطي 0، فيبقى «approved_dual_off» معتمدًا كما رحّلته
 * الهجرة. لا يستعملها إلا legacyAxes.ts لمطابقة الترحيل؛ والمسار الحي approvalsRequiredFor.
 */
export const legacyApprovalsRequiredFor = (dualApprovalRequired: number | null | undefined) =>
  (dualApprovalRequired ?? 1) === 1 ? 2 : 0;

/**
 * طلب الاستكمال الذي تنشئه 0017 لكل طلب كان «بانتظار المستندات»، فيبقى الثابت I8 محققًا ويجد المتقدم «أرسل المطلوب».
 * النصوص هنا تمامًا كما في SQL الهجرة؛ اختبار الترحيل يطابقها. لا مهلة له ولا إغلاق إلا بقرار تشغيلي صريح.
 * لا يحيل النص إلى «آخر إشعار وصلك»، فالإشعار القديم في هذه الحالة كان عامًا لا يسمّي شيئًا. ويستبدله الباحث ببنود محددة
 * ومهلة عبر T05 من «ناقص» (only_legacy_completion_open).
 */
export const LEGACY_COMPLETION_REQUEST = {
  source: "legacy_migration",
  item: {
    code: "legacy_requested_items",
    labelAr: "مستندات أو معلومات سيحددها لك فريق الدراسة",
    howToSubmitAr: "أرسلها من زر «أرسل المطلوب» في صفحة الطلب.",
  },
  applicantInstructions:
    "سيصلك إشعار بما نحتاجه بالتحديد. ويمكنك إرسال ما لديك الآن، أو التواصل مع فريق الدعم.",
  internalNote: "أُنشئ آليًا في ترحيل 0017 لطلب كان بانتظار المستندات قبل اعتماد المحاور الثمانية.",
} as const;

/** ما يحتاجه الربط عن كل طلب قائم (يقرؤه السكربت بالاستعلامات نفسها التي تستعملها 0017). */
export type LegacyApplicationFacts = {
  state: PreMigrationApplicationState;
  assignedCaseWorkerId: number | null;
  /** نتيجة آخر تقييم غير مبدئي (isPreliminary=0، الأحدث بـ id). */
  latestFinalEvaluationOutcome: EvaluationOutcome | null;
  /** أقدم createdAt لتقييم غير مبدئي. */
  earliestFinalEvaluationAt: Date | null;
  /** نتيجة آخر قرار (أي نتيجة، الأحدث بـ id). */
  latestDecisionResult: DecisionResult | null;
  /** آخر قرار نهائي (result <> more_information، الأحدث بـ id). */
  latestFinalDecision: { id: number; result: DecisionResult } | null;
  hasOpenReopening: boolean;
  /** مسودة لها حدث submitted أو مرفقات محفوظة (stateAfterSubmission المحذوفة أعاد draft لتقديم ناقص). */
  draftHasSubmission: boolean;
  proposals: readonly ProposalForGrant[];
};

export type LegacyAxesMapping = {
  axes: Axes;
  currentDecisionId: number | null;
  stopReasonCode: "missing_documents" | "missing_data" | null;
  completedAt: Date | null;
  awaiting: Awaiting;
  /** يُنشأ طلب استكمال source='legacy_migration' (لصفوف awaiting_documents). */
  needsLegacyCompletionRequest: boolean;
  /** state بعد الترحيل: يساوي deriveLegacyState(axes) دائمًا. يختلف عن القديم لـ exception_review وcommittee_voting وحدهما. */
  state: LegacyApplicationState;
};

/**
 * جدول الربط نفسه الذي في SQL الهجرة 0017 تمامًا، مع قرار مكتوب لحالتين لا صفوف بهما متوقعة:
 * - exception_review تصير under_review قبل الربط (أول عبارة).
 * - committee_voting: محاورها كما في الجدول (submitted، in_progress، in_preparation)، فيشتق منها under_review،
 *   ويُكتب state المشتق ليبقى deriveLegacyState(axes) === state صحيحًا لكل صف.
 */
export function mapLegacyApplicationToAxes(facts: LegacyApplicationFacts): LegacyAxesMapping {
  const state: Exclude<PreMigrationApplicationState, "exception_review"> =
    facts.state === "exception_review" ? "under_review" : facts.state;
  const eligibility = eligibilityFromOutcome(facts.latestFinalEvaluationOutcome);
  let patch: AxisPatch;
  let stopReasonCode: LegacyAxesMapping["stopReasonCode"] = null;
  let needsLegacyCompletionRequest = false;
  let currentDecisionId: number | null = null;
  switch (state) {
    case "draft":
      patch = {};
      if (facts.draftHasSubmission) stopReasonCode = "missing_data";
      break;
    case "submitted":
      patch = { request: "submitted" };
      break;
    case "awaiting_documents":
      patch = {
        request: "submitted",
        verification: "incomplete",
        eligibility,
        deliberation:
          facts.latestDecisionResult === "more_information" ? "needs_represent" : "not_required",
      };
      stopReasonCode = "missing_documents";
      needsLegacyCompletionRequest = true;
      break;
    case "under_review":
      patch = {
        request: "submitted",
        verification: "in_progress",
        eligibility,
        deliberation: facts.hasOpenReopening ? "needs_represent" : "not_required",
      };
      break;
    case "ready_for_committee":
      patch = {
        request: "submitted",
        verification: "complete",
        eligibility,
        deliberation: "in_preparation",
      };
      break;
    case "committee_voting":
      patch = {
        request: "submitted",
        verification: "in_progress",
        eligibility,
        deliberation: "in_preparation",
      };
      break;
    case "approved":
      patch = {
        request: "decided",
        verification: "complete",
        eligibility,
        deliberation: "concluded",
        grant: grantFromProposals(facts.proposals),
      };
      currentDecisionId = facts.latestFinalDecision?.id ?? null;
      break;
    case "rejected":
    case "ineligible":
      patch = {
        request: "decided",
        verification: "complete",
        eligibility,
        deliberation: "concluded",
      };
      currentDecisionId = facts.latestFinalDecision?.id ?? null;
      break;
    case "closed":
      patch = { request: "administratively_closed", eligibility, deliberation: "not_required" };
      break;
  }
  const axes = applyAxisPatch(INITIAL_AXES, patch);
  const completedAt = axes.verification === "complete" ? facts.earliestFinalEvaluationAt : null;
  const decisionResult =
    currentDecisionId !== null ? (facts.latestFinalDecision?.result ?? null) : null;
  return {
    axes,
    currentDecisionId,
    stopReasonCode,
    completedAt,
    awaiting: deriveAwaiting(axes, { assignedCaseWorkerId: facts.assignedCaseWorkerId }),
    needsLegacyCompletionRequest,
    state: deriveLegacyState(axes, decisionResult),
  };
}
