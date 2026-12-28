/**
 * محددات قوائم الحالات وقوائم العمل: المصدر الواحد للحالات التي تُعد نهائية أو قابلة للقرار أو للعمل عليها، فلا تتكرر قوائم في الواجهة.
 * وتعرّف تبويبات workflow.queue بشروطها على المحاور وفهرسها، فينفذها الخادم وتعرضها الواجهة من مصدر واحد.
 */
import type { Axes, AxisPredicate } from "./axes";
import { axesMatch } from "./axes";
import type { AwaitingRole } from "./awaiting";
import type { LegacyApplicationState } from "./legacyState";

/** الحالات النهائية القديمة: لا تحقق ولا دراسة ولا قرار إلا بعد إعادة فتح موثقة. */
export const DECISION_LOCKED_STATES = [
  "approved",
  "rejected",
  "ineligible",
  "closed",
] as const satisfies readonly LegacyApplicationState[];
/** الحالات القديمة التي يجوز فيها تثبيت قرار مرحلي (بطاقة record_decision_interim). exception_review حُذفت في 0017. */
export const DECIDABLE_STATES = [
  "under_review",
  "ready_for_committee",
  "committee_voting",
] as const satisfies readonly LegacyApplicationState[];
/** ما يظهر في مساحة الباحث للعمل عليه (CaseworkWorkspace). */
export const CASEWORK_ACTIONABLE_STATES = [
  "submitted",
  "awaiting_documents",
  "under_review",
] as const satisfies readonly LegacyApplicationState[];

const includes = (list: readonly string[], value: string) => list.includes(value);
export const isDecisionLockedState = (state: string) => includes(DECISION_LOCKED_STATES, state);
export const isDecidableState = (state: string) => includes(DECIDABLE_STATES, state);
export const isCaseworkActionableState = (state: string) =>
  includes(CASEWORK_ACTIONABLE_STATES, state);

export const QUEUE_SCOPES = ["casework", "committee", "all"] as const;
export type QueueScope = (typeof QUEUE_SCOPES)[number];

/** فهارس 0017 التي يقرأ بها كل تبويب، وكلها تنتهي بالزوج (updatedAt، id) للمؤشر. */
export type QueueIndex =
  | "support_applications_axes_queue_idx"
  | "support_applications_deliberation_idx"
  | "support_applications_appeal_idx"
  | "support_applications_worker_verification_idx"
  | "support_applications_awaiting_idx";

export type QueueTab = {
  labelAr: string;
  scopes: readonly QueueScope[];
  predicate: AxisPredicate;
  /** «بانتظاري»: awaitingRole = الدور، وawaitingUserId = المستخدم الحالي. */
  awaiting?: { role: AwaitingRole; mine: true };
  index: QueueIndex;
  phase: "casework" | "committee" | "appeals";
};

const tab = <T extends Record<string, QueueTab>>(tabs: T) => tabs;

/** تبويبات workflow.queue({tab}). الترتيب هو ترتيب العرض. */
export const QUEUE_TABS = tab({
  awaiting_me: {
    labelAr: "بانتظاري",
    scopes: ["casework"],
    predicate: { request: ["submitted"] },
    awaiting: { role: "researcher", mine: true },
    index: "support_applications_awaiting_idx",
    phase: "casework",
  },
  new: {
    labelAr: "جديدة",
    scopes: ["casework", "all"],
    predicate: { request: ["submitted"], verification: ["not_started"] },
    index: "support_applications_axes_queue_idx",
    phase: "casework",
  },
  awaiting_applicant: {
    labelAr: "بانتظار المتقدم",
    scopes: ["casework", "all"],
    predicate: { request: ["submitted"], verification: ["incomplete"] },
    index: "support_applications_axes_queue_idx",
    phase: "casework",
  },
  // «قيد الدراسة» تجمع الطلب المقدَّم قيد التحقق أو بتعارض بيانات: لولاها لما ظهر في أي تبويب إلا «بانتظاري» لباحثه المسند،
  // فيختفي عن غيره وعن نطاق القراءة الشاملة.
  in_study: {
    labelAr: "قيد الدراسة",
    scopes: ["casework", "all"],
    predicate: { request: ["submitted"], verification: ["in_progress", "conflicting"] },
    index: "support_applications_axes_queue_idx",
    phase: "casework",
  },
  ready_for_referral: {
    labelAr: "جاهزة للإحالة",
    scopes: ["casework", "all"],
    predicate: {
      request: ["submitted"],
      verification: ["complete"],
      eligibility: ["meets", "needs_study"],
      deliberation: ["not_required", "needs_represent"],
    },
    index: "support_applications_axes_queue_idx",
    phase: "casework",
  },
  administratively_closed: {
    labelAr: "مغلقة إداريًا",
    scopes: ["casework", "all"],
    predicate: { request: ["administratively_closed"] },
    index: "support_applications_axes_queue_idx",
    phase: "casework",
  },
  committee_awaiting_my_vote: {
    labelAr: "بانتظار صوتي",
    scopes: ["committee"],
    predicate: { request: ["submitted"], deliberation: ["awaiting_vote"] },
    index: "support_applications_deliberation_idx",
    phase: "committee",
  },
  committee_in_preparation: {
    labelAr: "قيد الإعداد",
    scopes: ["committee", "all"],
    predicate: { request: ["submitted"], deliberation: ["in_preparation"] },
    index: "support_applications_deliberation_idx",
    phase: "committee",
  },
  committee_awaiting_decision: {
    labelAr: "بانتظار القرار",
    scopes: ["committee", "all"],
    predicate: { request: ["submitted"], deliberation: ["awaiting_decision"] },
    index: "support_applications_deliberation_idx",
    phase: "committee",
  },
  appeals_open: {
    labelAr: "اعتراضات مفتوحة",
    scopes: ["all"],
    predicate: { request: ["decided"], appeal: ["received", "under_review"] },
    index: "support_applications_appeal_idx",
    phase: "appeals",
  },
});
export type QueueTabKey = keyof typeof QUEUE_TABS;
export const QUEUE_TAB_KEYS = Object.keys(QUEUE_TABS) as QueueTabKey[];

/** هل يقع الطلب في التبويب؟ (للاختبار وللتصفية الثانية في الذاكرة بعد الاستعلام). */
export function matchesQueueTab(
  key: QueueTabKey,
  row: { axes: Axes; awaitingRole: string | null; awaitingUserId: number | null },
  viewerUserId: number
): boolean {
  const definition: QueueTab = QUEUE_TABS[key];
  if (!axesMatch(row.axes, definition.predicate)) return false;
  if (definition.awaiting)
    return row.awaitingRole === definition.awaiting.role && row.awaitingUserId === viewerUserId;
  return true;
}

/** التبويبات المتاحة لنطاق قراءة. */
export const queueTabsForScope = (
  scope: QueueScope,
  phase: "casework" | "committee" | "appeals" = "casework"
): QueueTabKey[] => {
  const order = { casework: 1, committee: 2, appeals: 3 } as const;
  return QUEUE_TAB_KEYS.filter(
    key =>
      (QUEUE_TABS[key] as QueueTab).scopes.includes(scope) &&
      order[(QUEUE_TABS[key] as QueueTab).phase] <= order[phase]
  );
};
