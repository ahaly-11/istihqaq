/**
 * سجل بطاقات الانتقال. كل تغيير في حالة الطلب (تقديم، سحب، تحقق، تصويت، قرار، اعتراض ...) يمر ببطاقة واحدة تصف:
 * من يملك تنفيذها (actor وpermissions)، والمحاور التي تشترطها (from) وما تغيّره (to وmayChange)،
 * وفحوص الدخول وقواعد فصل الواجبات التي تُجرى قبلها، والأحداث والإشعارات والمهل التي تنتجها، ورموز التوقف التي قد تُرفض بها.
 * لكل بطاقة رقم ثابت من T01 إلى T31 (حقل code) ومفتاح ثابت (key) يُخزَّن في application_events.transitionKey.
 * الخادم هو السلطة: server/workflow/executor.ts ينفّذ البطاقة، والواجهة تقرؤها للإظهار فقط (workflow.available).
 * كل البطاقات معرّفة هنا بكل حقولها، والحقل phase يبيّن مرحلة تنفيذها (casework للدراسة، committee للجنة، appeals للاعتراضات).
 * يقرأ المنفّذ من الأسفل: WORKFLOW_ACTIVE_PHASES وisTransitionActive وACTIVE_TRANSITIONS لمعرفة ما يُنفَّذ فعلًا.
 */
import type { Permission } from "../permissions";
import type { AxisKey, AxisPatch, AxisPredicate } from "./axes";
import type { AwaitingRole } from "./awaiting";
import type {
  ApplicantVisibleEventType,
  NotificationKind,
  TemplateVariable,
} from "./notificationTemplates";
import type { StopReasonCode } from "./stopReasons";
import type { WorkflowWindowKey } from "./workflowConfig";

export const TRANSITION_KEYS = [
  "save_draft",
  "submit",
  "withdraw",
  "start_verification",
  "request_completion",
  "provide_completion",
  "extend_completion",
  "send_reminder",
  "auto_extend_deadline",
  "administrative_close",
  "resume_closed",
  "record_verification",
  "apply_policy",
  "refer_to_committee",
  "open_voting",
  "cast_vote",
  "close_round",
  "cast_tiebreak",
  "invalidate_package",
  "return_to_research",
  "record_decision",
  "record_more_information",
  "record_non_presentation",
  "record_decision_interim",
  "reopen_decision",
  "propose_benefit",
  "review_benefit",
  "approve_benefit",
  "return_benefit",
  "reject_benefit",
  "file_appeal",
  "start_appeal_review",
  "resolve_appeal",
  "reverification_due",
  "entitlement_ended",
  // نقل الطلب غير المحسوم إلى النسخة التالية من البرنامج بعد إيقاف القبول على نسخته (T31، server/workflow/versionMove.ts).
  "move_to_successor_version",
] as const;
export type TransitionKey = (typeof TRANSITION_KEYS)[number];

/** صلاحيات تستعملها البطاقات وهي معرّفة الآن في shared/permissions.ts ضمن PERMISSIONS. تبقى القائمة للتوثيق ولاختبار العقد. */
export const PLANNED_PERMISSIONS = [
  "committee.session.manage",
  "committee.membership.manage",
  "appeal.file",
  "appeal.review",
] as const;
export type PlannedPermission = (typeof PLANNED_PERMISSIONS)[number];
export type CardPermission = Permission | PlannedPermission;

/** فحوص الدخول المسماة؛ لكل مفتاح تنفيذ في server/workflow/entryChecks.ts. */
export const ENTRY_CHECK_KEYS = [
  "party_of_application",
  "proxy_submission_rules",
  "policy_effective_at_reference_date",
  "validate_against_policy",
  "intake_not_suspended",
  "completion_items_defined",
  "only_legacy_completion_open",
  "completion_request_open_for_application",
  "staged_uploads_linked",
  "upload_limits",
  "deadline_belongs_to_application",
  "researcher_may_extend",
  "reminder_due",
  "reminder_late_over_24h",
  "current_open_deadline_matches",
  "close_time_reached",
  "both_reminders_sent",
  "legacy_verify_guards",
  "row_locked_mutable",
  "evidence_validity",
  "no_decision_blockers",
  "presentation_gate_reachable",
  "presentation_gate_unreachable",
  "evaluation_fresh",
  "recommended_amount_required",
  "latest_package_not_superseded",
  "package_data_revision_matches",
  "council_size_positive",
  "voting_policy_complete",
  "version_pinned",
  "voter_in_snapshot",
  "account_active",
  "voter_present",
  "voter_disclosed_not_recused",
  "package_matches_round",
  "voter_recusal_recheck",
  "tally_computed",
  "close_without_result_allowed",
  "casting_vote_enabled",
  "chair_not_recused",
  "reason_written",
  "material_change",
  "round_closed_with_result",
  "decision_consistent_with_vote",
  "verification_complete_no_open_completion",
  "committee_evaluation",
  "decision_eligibility",
  "delegation_valid_for_exception",
  "more_information_tie_rule",
  "researcher_recommendation_written",
  "no_open_completion",
  "legacy_reopen_guards",
  "legacy_decision_guards",
  "amount_within_presented",
  "classification_amount_blocked",
  "household_linked",
  "cap_check",
  "legacy_benefit_guards",
  "proposal_hash_matches",
  "pending_decision_not_blocking",
  "appeal_window_open",
  "no_open_appeal",
  "proxy_filing_notice",
  "cap_not_exceeded",
  "entitlement_end_defined",
  // الطلب على نسخة أُوقف قبولها بمصير «تُعاد الدراسة على النسخة التالية» ينتظر النسخة التالية، أو ينتقل إليها (server/workflow/entryChecks.ts).
  "version_transition_clear",
] as const;
export type EntryCheckKey = (typeof ENTRY_CHECK_KEYS)[number];

/** قواعد فصل الواجبات (server/domain/separationOfDuties.ts). party_conflict هي القاعدة 1، وتحملها كل بطاقة actor:"staff". */
export const SOD_RULE_KEYS = [
  "party_conflict",
  "researcher_not_decider",
  "reopen_not_decider_or_voter",
  "benefit_separation",
  "voter_recusal",
  "appeal_reviewer",
  "casting_vote",
  "session_manager",
  "chair_membership",
  "decision_matches_vote",
  "casework_not_round_member",
  "manager_not_recused",
] as const;
export type SodRuleKey = (typeof SOD_RULE_KEYS)[number];
/** رقم القاعدة (من القواعد 1 إلى 13 في server/domain/separationOfDuties.ts) لكل مفتاح، للتوثيق ورسائل الأخطاء. */
export const SOD_RULE_NUMBERS: Readonly<Record<SodRuleKey, number>> = {
  party_conflict: 1,
  researcher_not_decider: 2,
  reopen_not_decider_or_voter: 3,
  benefit_separation: 4,
  voter_recusal: 7,
  appeal_reviewer: 8,
  casting_vote: 9,
  session_manager: 12,
  chair_membership: 12,
  decision_matches_vote: 13,
  casework_not_round_member: 7,
  manager_not_recused: 12,
};
/**
 * رمز التوقف لكل قاعدة فصل واجبات. المنفّذ يرميه بخطأ FORBIDDEN، وكل هذه الرموز مدرجة في FORBIDDEN_STOPS (server/workflow/contract.ts).
 * - القاعدة 12: not_session_manager، وشق عضويتها في T20 وT20b وT21: membership_inactive.
 * - القاعدتان 7 و9: recused، ومعهما casework_not_round_member (القاعدة 7 من جهة الدراسة) وmanager_not_recused (القاعدة 12 مع التنحي).
 *   والقاعدة 13: decision_vote_mismatch.
 * القاعدة 13 لا ترفض هنا في نمط النقاط مع unanimity_undetermined (decisionMatchesVoteError = null). يوقفها فحص الدخول
 * decision_consistent_with_vote بـ decision_required، كما في جدول نتيجة T16.
 */
export const SOD_RULE_STOPS: Readonly<Record<SodRuleKey, StopReasonCode>> = {
  party_conflict: "party_conflict",
  researcher_not_decider: "sod_violation",
  reopen_not_decider_or_voter: "sod_violation",
  benefit_separation: "sod_violation",
  voter_recusal: "recused",
  appeal_reviewer: "sod_violation",
  casting_vote: "recused",
  session_manager: "not_session_manager",
  chair_membership: "membership_inactive",
  decision_matches_vote: "decision_vote_mismatch",
  // عضو غير متنحٍّ في جولة مفتوحة على الطلب لا يدرسه (بطاقات isCasework).
  casework_not_round_member: "recused",
  // الرئيس المتنحي في الجولة (declared أو auto) لا يديرها ولا يسجل قرارها (T16 وT17 وT19 وT20 وT20b وT21).
  manager_not_recused: "recused",
};

/** رموز يصدرها المنفّذ نفسه لأي بطاقة («من»، والقفل التفاؤلي، ومنع التكرار، والتجميد)، فلا تُشترط في card.stopReasons. */
export const UNIVERSAL_STOPS: readonly StopReasonCode[] = [
  "invalid_from_state",
  "state_conflict",
  "idempotency_conflict",
  "workflow_frozen",
];

/**
 * العقد الثابت لرموز كل فحص دخول. لا يعيد الفحص إلا هذه الرموز أو UNIVERSAL_STOPS، والمنفّذ يرفض غيرها بخطأ داخلي.
 * واختبار العقد يشترط أن تكون رموز فحوص البطاقة وقواعدها كلها في card.stopReasons. وتُكتب فحوص اللجنة والقرار بهذه الرموز، وأي رمز جديد يُطلب.
 */
export const ENTRY_CHECK_STOPS: Readonly<Record<EntryCheckKey, readonly StopReasonCode[]>> = {
  party_of_application: [],
  proxy_submission_rules: ["party_conflict"],
  policy_effective_at_reference_date: ["policy_not_effective"],
  validate_against_policy: ["policy_not_effective", "missing_data"],
  intake_not_suspended: ["intake_suspended"],
  completion_items_defined: ["unmapped_option"],
  only_legacy_completion_open: [],
  completion_request_open_for_application: [],
  staged_uploads_linked: [],
  upload_limits: [],
  deadline_belongs_to_application: [],
  researcher_may_extend: ["decision_required"],
  reminder_due: [],
  reminder_late_over_24h: [],
  current_open_deadline_matches: [],
  close_time_reached: [],
  both_reminders_sent: [],
  legacy_verify_guards: [
    "final_state_locked",
    "open_mandatory_task",
    "evidence_pending",
    "policy_not_effective",
  ],
  row_locked_mutable: ["final_state_locked"],
  // data_conflict يصدر حين يتعارض مصدران من الرتبة نفسها والفترة نفسها، فلا يرجَّح أحدهما بصمت (server/domain/evidenceValidity.ts).
  evidence_validity: ["evidence_expired", "data_conflict"],
  no_decision_blockers: [
    "open_mandatory_task",
    "evidence_pending",
    "decision_required",
    "package_stale",
  ],
  presentation_gate_reachable: ["presentation_gate_below"],
  presentation_gate_unreachable: ["package_stale"],
  evaluation_fresh: ["package_stale"],
  recommended_amount_required: ["missing_data"],
  latest_package_not_superseded: ["package_stale"],
  package_data_revision_matches: ["package_stale"],
  council_size_positive: ["committee_empty"],
  voting_policy_complete: ["vote_policy_incomplete"],
  version_pinned: ["version_not_pinned"],
  voter_in_snapshot: ["not_round_member", "round_not_open"],
  account_active: ["account_inactive"],
  voter_present: ["voter_not_present"],
  voter_disclosed_not_recused: ["disclosure_required", "recused"],
  package_matches_round: ["package_stale"],
  voter_recusal_recheck: ["recused"],
  tally_computed: ["vote_incomplete", "tie_no_casting", "round_not_open"],
  close_without_result_allowed: ["close_without_result_refused"],
  casting_vote_enabled: ["tie_no_casting", "round_not_open"],
  chair_not_recused: ["recused"],
  reason_written: ["missing_data"],
  material_change: ["package_stale"],
  round_closed_with_result: ["package_stale"],
  decision_consistent_with_vote: ["decision_vote_mismatch", "decision_required"],
  verification_complete_no_open_completion: ["completion_open"],
  committee_evaluation: ["decision_required"],
  decision_eligibility: ["decision_required"],
  delegation_valid_for_exception: ["delegation_missing"],
  more_information_tie_rule: ["decision_required"],
  researcher_recommendation_written: ["missing_data"],
  no_open_completion: ["completion_open"],
  legacy_reopen_guards: [],
  legacy_decision_guards: [
    "final_state_locked",
    "open_mandatory_task",
    "evidence_pending",
    "policy_not_effective",
    "reopening_required",
  ],
  amount_within_presented: ["amount_exceeds_presented", "amount_below_minimum", "missing_data"],
  classification_amount_blocked: ["decision_required"],
  household_linked: ["cap_scope_unresolved"],
  cap_check: ["cap_exceeded", "cap_scope_unresolved"],
  legacy_benefit_guards: [],
  proposal_hash_matches: ["package_stale"],
  pending_decision_not_blocking: ["decision_required"],
  appeal_window_open: ["appeal_window_closed"],
  no_open_appeal: ["appeal_open"],
  proxy_filing_notice: [],
  cap_not_exceeded: ["cap_exceeded"],
  entitlement_end_defined: [],
  version_transition_clear: ["awaiting_successor_version", "version_move_pending"],
};
/** هل يجوز لفحص الدخول أن يعيد هذا الرمز؟ */
export const entryCheckMayEmit = (key: EntryCheckKey, stop: StopReasonCode): boolean =>
  UNIVERSAL_STOPS.includes(stop) || ENTRY_CHECK_STOPS[key].includes(stop);

/**
 * مستلمو الإشعار؛ server/workflow/recipients.ts يحلّها ويطبق فصل الواجبات على كل مستلم، فلا يصل إشعار موظف إلى طرف في الطلب.
 * - applicant: صاحب الطلب (applicantUserId). proxy_submitter: من أدخله بالنيابة (submittedByUserId) إن وُجد.
 * - acting_party: الطرف الذي نفّذ البطاقة بنفسه (صاحب الطلب أو المدخل بالنيابة)، للتأكيد له وحده.
 * - beneficiary_if_proxy_actor: صاحب الطلب، فقط إن كان الفاعل مدخلًا بالنيابة (إشعار «قُدّم باسمك» الإلزامي).
 * - بقية المفاتيح موظفون، ويُستبعد منهم كل طرف في الطلب (القاعدة 1).
 */
export const RECIPIENT_RULE_KEYS = [
  "applicant",
  "proxy_submitter",
  "acting_party",
  "beneficiary_if_proxy_actor",
  "researcher_pool",
  "assigned_researcher",
  "assigned_researcher_or_pool",
  "committee_chairs",
  "round_members",
  "round_chair",
  "round_voters",
  "decision_recorders",
  "approval_authorities",
  "proposer_or_chair",
  "appeal_reviewers",
  "policy_officers",
] as const;
export type RecipientRuleKey = (typeof RECIPIENT_RULE_KEYS)[number];
/** مستلمون من جهة المتقدم (يأخذون قوالب audience='applicant' وحدها)؛ والبقية موظفون (قوالب 'staff'). */
export const APPLICANT_SIDE_RECIPIENTS = [
  "applicant",
  "proxy_submitter",
  "acting_party",
  "beneficiary_if_proxy_actor",
] as const satisfies readonly RecipientRuleKey[];
export const isApplicantSideRecipient = (key: RecipientRuleKey): boolean =>
  (APPLICANT_SIDE_RECIPIENTS as readonly string[]).includes(key);
/** أزواج من جهة المتقدم لا يمكن أن تُحل إلى المستخدم نفسه (proxy_submission_rules تمنع أن يكون المدخل بالنيابة هو صاحب الطلب). */
const DISJOINT_APPLICANT_SIDE: ReadonlyArray<readonly [RecipientRuleKey, RecipientRuleKey]> = [
  ["applicant", "proxy_submitter"],
  ["proxy_submitter", "beneficiary_if_proxy_actor"],
  ["acting_party", "beneficiary_if_proxy_actor"],
];
/**
 * هل يمكن أن يُحل مفتاحا مستلمين إلى المستخدم نفسه؟ نموذج محافظ: مفاتيح الموظفين متداخلة دائمًا فيما بينها، وجهة المتقدم لا تتداخل
 * مع الموظفين (القاعدة 1 تُسقط كل طرف من مستلمي الموظفين)، وداخل جهة المتقدم الأزواج المتنافية أعلاه وحدها.
 * يستعمله اختبار العقد وselectNotificationRules: لا يتلقى مستخدم واحد نوعين لحدث واحد، لأن مفتاح الانتقال t:{eventId}:{userId} يُسقط الثاني.
 */
export function recipientsMayOverlap(a: RecipientRuleKey, b: RecipientRuleKey): boolean {
  if (a === b) return true;
  const applicantA = isApplicantSideRecipient(a),
    applicantB = isApplicantSideRecipient(b);
  if (applicantA !== applicantB) return false;
  if (!applicantA) return true;
  return !DISJOINT_APPLICANT_SIDE.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

export type NotificationRule = {
  recipients: RecipientRuleKey;
  kind: NotificationKind;
  /** يُرسل فقط إن طابقت المحاور بعد الخطوة هذا الشرط (نتيجتا T16 وT17 وT18، وفرعا T20i، وطلب الاستكمال في T19). */
  when?: AxisPredicate;
  /** لا يُرسل إلا إن سمّاه المعالج في HandlerResult.notify (التذكير الأول أو الثاني في T08). */
  optional?: true;
  /** يُرسل فقط إن تغيّرت عبارة المتقدم المشتقة، أي لا إشعار عند بقاء العبارة نفسها (T11 وT12). */
  onlyIfApplicantStatusChanged?: true;
};

/**
 * صيغة مفتاح منع تكرار الإشعار للبطاقة: transition = t:{eventId}:{userId} (الافتراضي)، وdeadline_reminder وdeadline_auto_extend
 * وdeadline_expire وperiodic مفاتيح ثابتة عبر إعادة التشغيل (يعطي المعالج معرّف المهلة أو القرار في HandlerResult.dedupe).
 */
export const NOTIFICATION_DEDUPE_SCHEMES = [
  "transition",
  "deadline_reminder",
  "deadline_auto_extend",
  "deadline_expire",
  "periodic",
] as const;
export type NotificationDedupeScheme = (typeof NOTIFICATION_DEDUPE_SCHEMES)[number];

export type DeadlineKind =
  "completion" | "appeal_window" | "reverification_due" | "entitlement_end";
/**
 * أثر البطاقة في المهل، يطبقه server/workflow/deadlines.ts بـ openKey='{applicationId}:{kind}' تحت قفل الصف، قبل الإشعارات:
 * - open: مهلة جديدة (startsAt = now أو HandlerResult.deadline.startsAt، وdueAt من card.deadline.windowConfigKey). إن وُجدت مهلة مفتوحة
 *   من النوع نفسه تصير superseded أولًا ويُربط بها الجديد (extendedFromDeadlineId)، فلا يتعارض openKey عند تكرار الطلب (T19 وT20b).
 *   ولمهلة completion يُنشأ completion_request مفتوح مرتبط بها (deadlineId)، ويصير طلب الاستكمال المفتوح السابق cancelled.
 * - close: يغلق المفتوحة بالحالة (satisfied أو expired)، وcompletion_request المفتوح للطلب يصير fulfilled أو expired.
 * - cancel_open: يلغي المفتوحة من الأنواع المذكورة إن وُجدت (لا خطأ إن لم توجد)، ومع completion يصير completion_request المفتوح للطلب
 *   cancelled ولو بلا مهلة (طلبات 0017 المرحّلة من awaiting_documents بلا deadlineId).
 * - supersede_and_open: تمديد يدوي (T07): مهلة جديدة extendedFromDeadlineId بموعد HandlerResult.deadline.newDueAt، والقديمة superseded،
 *   وcompletion_request المفتوح يبقى مفتوحًا ويُنقل deadlineId إلى الجديدة.
 * - extend: تمديد في المكان (T08x، يُمدَّد dueAt تلقائيًا بالفرق): dueAt = HandlerResult.deadline.newDueAt للمهلة المفتوحة نفسها
 *   (المعرّف وreminder{i}SentAt باقية)، ويُزاح reminder{i}DueAt غير المرسل بالفرق نفسه، وextensionReason من HandlerResult.deadline.
 * when: يُطبق فقط إن طابقت المحاور بعد الخطوة. optional: لا يُطبق إلا إن سمّاه المعالج في HandlerResult.deadlines (مهلة الاعتراض في T20 وT21، وتُفتح حين تكون مرحلة الاعتراضات مفعّلة).
 */
export type DeadlineEffect = (
  | { op: "open"; kind: DeadlineKind }
  | { op: "close"; kind: DeadlineKind; status: "satisfied" | "expired" }
  | { op: "cancel_open"; kinds: readonly DeadlineKind[] }
  | { op: "supersede_and_open"; kind: DeadlineKind }
  | { op: "extend"; kind: DeadlineKind }
) & { when?: AxisPredicate; optional?: true };

/** من ينتظر الطلب بعد البطاقة: "derive" = deriveAwaiting الافتراضية، أو دور محدد. */
export type AwaitingRule =
  "derive" | { role: AwaitingRole | null; user: "assigned_caseworker" | "actor" | "none" };

export type TransitionActor = "applicant_party" | "staff" | "system";
export type TransitionPhase = "casework" | "committee" | "appeals";

export type TransitionCard = {
  key: TransitionKey;
  /** رقم البطاقة (T01 إلى T31). يشترك مفتاحان في الرقم T26 (return_benefit وreject_benefit) ومفتاحان في T30 (reverification_due وentitlement_ended). */
  code: string;
  labelAr: string;
  actor: TransitionActor;
  /** أي صلاحية منها تكفي (anyOf). null للنظام فقط. */
  permissions: readonly CardPermission[] | null;
  from: AxisPredicate;
  /** تقبل البطاقة طلبًا جديدًا لا صف له بعد (T01 وحدها). */
  allowsNew?: true;
  /** تعديل ثابت على المحاور، أو "computed" يحسبه المعالج (مثل الأهلية من التقييم) داخل المحاور المذكورة في mayChange. */
  to: AxisPatch | "computed";
  /** المحاور التي يجوز للمعالج تغييرها. للتعديل الثابت تساوي مفاتيحه. */
  mayChange: readonly AxisKey[];
  entryChecks: readonly EntryCheckKey[];
  sod: readonly SodRuleKey[];
  /**
   * notify: كل القواعد التي قد ترسلها البطاقة (المعالج لا يرسل خارجها). deadlines: كل آثار المهل الممكنة. dedupe: صيغة المفتاح (الافتراضي transition).
   * applicantEventMessage: رسالة الحدث للمتقدم إن خالفت نوع الحدث (T20b: حدثه decision_recorded ورسالته طلب استكمال).
   * handlerValues: متغيرات القوالب التي يلزم المعالج تقديمها في HandlerResult.notificationValues (itemsAr وapplicantReasonAr)؛ وما عداها
   * يملؤه المنفّذ (EXECUTOR_TEMPLATE_VARIABLES، ومن المهلة المفتوحة بعد آثار الخطوة DEADLINE_TEMPLATE_VARIABLES في shared/workflow/outputs.ts).
   */
  outputs: {
    event: string;
    notify: readonly NotificationRule[];
    deadlines?: readonly DeadlineEffect[];
    dedupe?: NotificationDedupeScheme;
    applicantEventMessage?: ApplicantVisibleEventType;
    handlerValues?: readonly TemplateVariable[];
  };
  deadline?: { kind: DeadlineKind; windowConfigKey: WorkflowWindowKey };
  stopReasons: readonly StopReasonCode[];
  /** طريقة الاستئناف بالعربية. */
  resume: string;
  /** البطاقات التي تستأنف بعد التوقف. */
  resumeWith: readonly TransitionKey[];
  /** هل يُكتب الحدث بـ visibility='applicant' (ومعه applicantMessage من APPLICANT_EVENT_MESSAGES). */
  applicantVisible: boolean;
  /** من نفّذ البطاقة «درس الطلب»، فتمنعه القاعدتان 2 و7. */
  isCasework: boolean;
  awaiting: AwaitingRule;
  phase: TransitionPhase;
  /** بطاقة مؤقتة تُعطَّل حين تُفعَّل المرحلة المذكورة (record_decision_interim تتوقف بتفعيل مرحلة اللجنة). */
  retiredIn?: TransitionPhase;
};

const DELIBERATION_NOT_AWAITING = [
  "not_required",
  "in_preparation",
  "needs_represent",
  "concluded",
] as const;
const SUBMITTED = { request: ["submitted"] } as const;
const PARTY = [
  "application.submit",
  "application.submitOnBehalf",
] as const satisfies readonly Permission[];
const PARTY_READ = [
  "application.read.own",
  "application.read.submitted",
] as const satisfies readonly Permission[];
const applicantAndProxy = (
  kind: NotificationKind,
  extra: Omit<NotificationRule, "recipients" | "kind"> = {}
): NotificationRule[] => [
  { recipients: "applicant", kind, ...extra },
  { recipients: "proxy_submitter", kind, ...extra },
];
/**
 * كل بطاقة قد تُخرج التحقق من «ناقص» (T11 وT12 وT19) تلغي مهلة الاستكمال المفتوحة وطلبها، فلا يصل تذكير «ما زلنا ننتظر منك»
 * بعد أن عاد الباحث إلى الدراسة، ولا يبقى completion_request مفتوح يخالف I3 عند الإحالة. لا أثر إن لم تكن مهلة مفتوحة.
 */
const CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE: DeadlineEffect = {
  op: "cancel_open",
  kinds: ["completion"],
  when: { verification: ["not_started", "in_progress", "conflicting", "complete"] },
};
const ITEMS: readonly TemplateVariable[] = ["itemsAr"];
const REASON: readonly TemplateVariable[] = ["applicantReasonAr"];
/** T20 وT21: القرار، ومع تفعيل مرحلة الاعتراضات القرار بمهلة الاعتراض (decision_recorded_appealable، يسميه المعالج مع أثر فتح appeal_window، ويحمل السبب ومهلة الاعتراض). */
const DECISION_NOTIFY: NotificationRule[] = [
  ...applicantAndProxy("decision_recorded"),
  ...applicantAndProxy("decision_recorded_appealable", { optional: true }),
];
const DECISION_DEADLINES: readonly DeadlineEffect[] = [
  { op: "cancel_open", kinds: ["completion"] },
  { op: "open", kind: "appeal_window", optional: true },
];
/** نتيجتا إغلاق الجولة (T16 وT17): القرار جاهز لمن يسجله، أو إعادة العرض للرئيس والباحث. */
const ROUND_RESULT_NOTIFY: NotificationRule[] = [
  {
    recipients: "decision_recorders",
    kind: "decision_ready",
    when: { deliberation: ["awaiting_decision"] },
  },
  {
    recipients: "round_chair",
    kind: "round_needs_represent",
    when: { deliberation: ["needs_represent"] },
  },
  {
    recipients: "assigned_researcher",
    kind: "round_needs_represent",
    when: { deliberation: ["needs_represent"] },
  },
];

type CardInput = Omit<TransitionCard, "mayChange" | "awaiting" | "resumeWith"> & {
  mayChange?: readonly AxisKey[];
  awaiting?: AwaitingRule;
  resumeWith?: readonly TransitionKey[];
};
const card = (input: CardInput): TransitionCard => ({
  ...input,
  mayChange:
    input.mayChange ?? (input.to === "computed" ? [] : (Object.keys(input.to) as AxisKey[])),
  awaiting: input.awaiting ?? "derive",
  resumeWith: input.resumeWith ?? [],
});

export const TRANSITIONS: Readonly<Record<TransitionKey, TransitionCard>> = {
  save_draft: card({
    key: "save_draft",
    code: "T01",
    labelAr: "حفظ المسودة",
    actor: "applicant_party",
    permissions: PARTY,
    from: { request: ["draft"] },
    allowsNew: true,
    to: { request: "draft" },
    entryChecks: ["party_of_application", "proxy_submission_rules"],
    sod: [],
    outputs: { event: "draft_saved", notify: [] },
    stopReasons: [
      "party_conflict",
      "resubmission_not_allowed",
      "new_evidence_required",
      "appeal_open",
    ],
    resume: "يُستأنف بتقديم المسودة.",
    resumeWith: ["submit"],
    applicantVisible: false,
    isCasework: false,
    phase: "casework",
  }),
  submit: card({
    key: "submit",
    code: "T02",
    labelAr: "تقديم الطلب",
    actor: "applicant_party",
    permissions: PARTY,
    from: { request: ["draft"] },
    to: "computed",
    mayChange: ["request", "verification", "eligibility"],
    entryChecks: [
      "party_of_application",
      "policy_effective_at_reference_date",
      "validate_against_policy",
      "intake_not_suspended",
    ],
    sod: [],
    outputs: {
      event: "submitted",
      notify: [
        { recipients: "acting_party", kind: "application_submitted" },
        { recipients: "beneficiary_if_proxy_actor", kind: "proxy_submitted_notice" },
        { recipients: "researcher_pool", kind: "new_application" },
      ],
    },
    stopReasons: ["missing_data", "policy_not_effective", "intake_suspended", "version_changed"],
    resume: "يُستأنف بتعديل المسودة ثم تقديمها من جديد.",
    resumeWith: ["save_draft", "submit"],
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
  }),
  withdraw: card({
    key: "withdraw",
    code: "T03",
    labelAr: "سحب الطلب",
    actor: "applicant_party",
    permissions: PARTY,
    from: { request: ["submitted"], deliberation: DELIBERATION_NOT_AWAITING },
    to: { request: "withdrawn" },
    entryChecks: ["party_of_application", "proxy_filing_notice"],
    sod: [],
    outputs: {
      event: "withdrawn",
      notify: [
        { recipients: "assigned_researcher", kind: "application_withdrawn_staff" },
        { recipients: "beneficiary_if_proxy_actor", kind: "application_withdrawn_notice" },
      ],
      deadlines: [{ op: "cancel_open", kinds: ["completion"] }],
    },
    stopReasons: ["final_state_locked"],
    resume: "لا استئناف للطلب المسحوب؛ يُقدَّم طلب جديد.",
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
  }),
  start_verification: card({
    key: "start_verification",
    code: "T04",
    labelAr: "بدء التحقق",
    actor: "staff",
    permissions: ["casework.verify"],
    from: { ...SUBMITTED, verification: ["not_started"] },
    to: { verification: "in_progress" },
    entryChecks: [],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: { event: "verification_started", notify: [] },
    stopReasons: ["party_conflict", "recused"],
    resume: "يتولى الطلب باحث آخر لا صلة له به.",
    applicantVisible: false,
    isCasework: true,
    awaiting: { role: "researcher", user: "actor" },
    phase: "casework",
  }),
  // «من» تقبل «ناقص» لاستبدال طلب الاستكمال المرحّل (legacy_migration، بند عام بلا مهلة) ببنود محددة ومهلة
  // تبدأ من الإشعار؛ والفحص only_legacy_completion_open يرفضها إن كان المفتوح طلبًا غير مرحّل (فلا يُستبدل طلب له مهلة سارية).
  request_completion: card({
    key: "request_completion",
    code: "T05",
    labelAr: "طلب استكمال",
    actor: "staff",
    permissions: ["casework.verify"],
    from: {
      ...SUBMITTED,
      verification: ["not_started", "in_progress", "conflicting", "complete", "incomplete"],
      deliberation: ["not_required", "in_preparation", "needs_represent"],
    },
    to: { verification: "incomplete" },
    entryChecks: ["completion_items_defined", "only_legacy_completion_open"],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "completion_requested",
      notify: applicantAndProxy("completion_requested"),
      deadlines: [{ op: "open", kind: "completion" }],
      handlerValues: ITEMS,
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: ["party_conflict", "package_stale", "unmapped_option", "recused"],
    resume:
      "في انتظار التصويت يُرفض لأن ملف العرض لم يعد ساريًا؛ وبعد التصويت يعيد الرئيس الطلب للدراسة.",
    resumeWith: ["return_to_research"],
    applicantVisible: true,
    isCasework: true,
    phase: "casework",
  }),
  provide_completion: card({
    key: "provide_completion",
    code: "T06",
    labelAr: "إرسال المطلوب",
    actor: "applicant_party",
    permissions: PARTY_READ,
    from: { ...SUBMITTED, verification: ["incomplete"] },
    to: { verification: "in_progress" },
    entryChecks: [
      "party_of_application",
      "completion_request_open_for_application",
      "staged_uploads_linked",
      "upload_limits",
    ],
    sod: [],
    outputs: {
      event: "completion_provided",
      notify: [{ recipients: "assigned_researcher_or_pool", kind: "completion_received" }],
      deadlines: [{ op: "close", kind: "completion", status: "satisfied" }],
    },
    stopReasons: ["completion_timeout", "invalid_from_state"],
    resume: "إن أُغلق الطلب إداريًا يطلب المتقدم الاستئناف ثم يستأنفه الباحث.",
    resumeWith: ["resume_closed"],
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
  }),
  extend_completion: card({
    key: "extend_completion",
    code: "T07",
    labelAr: "تمديد مهلة الاستكمال",
    actor: "staff",
    permissions: ["casework.verify"],
    from: { ...SUBMITTED, verification: ["incomplete"] },
    to: {},
    entryChecks: ["deadline_belongs_to_application", "researcher_may_extend"],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "completion_extended",
      notify: applicantAndProxy("completion_extended"),
      deadlines: [{ op: "supersede_and_open", kind: "completion" }],
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: ["decision_required", "party_conflict", "recused"],
    resume: "التمديد غير مسموح حتى تُنشر نسخة يفعّل فيها إعداد «للباحث تمديد مهلة الاستكمال».",
    applicantVisible: false,
    isCasework: true,
    awaiting: "derive",
    phase: "casework",
  }),
  send_reminder: card({
    key: "send_reminder",
    code: "T08",
    labelAr: "إرسال تذكير",
    actor: "system",
    permissions: null,
    from: SUBMITTED,
    to: {},
    entryChecks: ["reminder_due"],
    sod: [],
    outputs: {
      event: "completion_reminder_sent",
      notify: [
        ...applicantAndProxy("completion_reminder_1", { optional: true }),
        ...applicantAndProxy("completion_reminder_2", { optional: true }),
      ],
      dedupe: "deadline_reminder",
    },
    stopReasons: ["invalid_from_state"],
    resume: "لا تذكير لطلب غير مقدَّم.",
    applicantVisible: false,
    isCasework: false,
    phase: "casework",
  }),
  /**
   * تذكير يُرسل بعد موعده بأكثر من 24 ساعة يمدد dueAt في المكان بالفرق، بحدث deadline_auto_extended وإشعار للمتقدم.
   * بطاقة نظام مستقلة يشغلها deadline_reminders خطوةً أولى قبل send_reminder في runTransitions نفسها، فلكل منهما حدثه ومفتاح منع تكراره
   * (deadline:{id}:x{i}:{userId} ثم deadline:{id}:r{i}:{userId})، ويحمل التذكير الموعد الجديد.
   */
  auto_extend_deadline: card({
    key: "auto_extend_deadline",
    code: "T08x",
    labelAr: "تمديد تلقائي لتأخر التذكير",
    actor: "system",
    permissions: null,
    from: { ...SUBMITTED, verification: ["incomplete"] },
    to: {},
    entryChecks: ["reminder_due", "reminder_late_over_24h"],
    sod: [],
    outputs: {
      event: "deadline_auto_extended",
      notify: applicantAndProxy("deadline_auto_extended"),
      deadlines: [{ op: "extend", kind: "completion" }],
      dedupe: "deadline_auto_extend",
    },
    stopReasons: ["invalid_from_state"],
    resume: "لا تمديد لطلب غير مقدَّم أو بلا مهلة استكمال مفتوحة.",
    applicantVisible: false,
    isCasework: false,
    phase: "casework",
  }),
  administrative_close: card({
    key: "administrative_close",
    code: "T09",
    labelAr: "إغلاق إداري",
    actor: "system",
    permissions: null,
    from: { ...SUBMITTED, verification: ["incomplete"] },
    to: { request: "administratively_closed" },
    entryChecks: ["current_open_deadline_matches", "close_time_reached", "both_reminders_sent"],
    sod: [],
    outputs: {
      event: "administratively_closed",
      notify: [
        ...applicantAndProxy("administratively_closed"),
        { recipients: "assigned_researcher", kind: "application_closed_staff" },
      ],
      deadlines: [{ op: "close", kind: "completion", status: "expired" }],
      dedupe: "deadline_expire",
    },
    stopReasons: ["completion_timeout"],
    resume: "لا قرار رفض. يُستأنف الطلب بطلب من المتقدم ثم استئناف الباحث.",
    resumeWith: ["resume_closed"],
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
  }),
  resume_closed: card({
    key: "resume_closed",
    code: "T10",
    labelAr: "استئناف طلب مغلق إداريًا",
    actor: "staff",
    permissions: ["casework.verify"],
    from: { request: ["administratively_closed"] },
    to: { request: "submitted", verification: "incomplete" },
    entryChecks: ["completion_items_defined"],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "resumed",
      notify: applicantAndProxy("application_resumed"),
      deadlines: [{ op: "open", kind: "completion" }],
      handlerValues: ITEMS,
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: ["party_conflict", "unmapped_option", "recused"],
    resume: "يستأنفه باحث آخر لا صلة له بالطلب.",
    applicantVisible: true,
    isCasework: true,
    phase: "casework",
  }),
  // أُضيفت complete إلى «من» لأن verify القائم يقبل إعادة التحقق لطلب «جاهز للجنة» (لا مسار غيره لتصحيح بيانات موثقة قبل الإحالة).
  // وتقييم مراجعة ناقص يعطي verification = in_progress مع stopReasonCode = 'missing_data'
  // لا incomplete، لأن «ناقص» بلا طلب استكمال يخالف I8 ويمنع T05 (لا تبدأ من incomplete إلا لاستبدال الطلب المرحّل). الباحث يطلب الاستكمال بـ T05 بعده.
  record_verification: card({
    key: "record_verification",
    code: "T11",
    labelAr: "تسجيل التحقق",
    actor: "staff",
    permissions: ["casework.verify"],
    from: { ...SUBMITTED, verification: ["in_progress", "incomplete", "conflicting", "complete"] },
    to: "computed",
    mayChange: ["verification", "eligibility"],
    entryChecks: ["version_transition_clear", "legacy_verify_guards", "row_locked_mutable"],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "verified_data_updated",
      notify: applicantAndProxy("applicant_status_changed", { onlyIfApplicantStatusChanged: true }),
      deadlines: [CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE],
    },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "data_conflict",
      "evidence_pending",
      "party_conflict",
      "final_state_locked",
      "open_mandatory_task",
      "policy_not_effective",
      "recused",
    ],
    resume: "تُحسم الأدلة والتعارضات من مساحة دراسة الحالة ثم يُعاد التحقق.",
    resumeWith: ["record_verification", "apply_policy"],
    applicantVisible: false,
    isCasework: true,
    awaiting: { role: "researcher", user: "actor" },
    phase: "casework",
  }),
  apply_policy: card({
    key: "apply_policy",
    code: "T12",
    labelAr: "اعتماد الحقائق وإعادة قراءة السياسة",
    actor: "staff",
    permissions: ["casework.recommend"],
    from: { ...SUBMITTED, deliberation: ["not_required", "in_preparation", "needs_represent"] },
    to: "computed",
    mayChange: ["eligibility", "verification"],
    entryChecks: ["version_transition_clear", "row_locked_mutable", "evidence_validity"],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "casework_policy_applied",
      notify: applicantAndProxy("applicant_status_changed", { onlyIfApplicantStatusChanged: true }),
      deadlines: [CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE],
    },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "out_of_scope",
      "open_mandatory_task",
      "evidence_pending",
      "party_conflict",
      "final_state_locked",
      "evidence_expired",
      "recused",
      "data_conflict",
      "unmapped_option",
      "decision_required",
    ],
    resume: "تُغلق المهام الملزمة والأدلة المطلوبة ثم يُعاد تطبيق السياسة.",
    resumeWith: ["apply_policy"],
    applicantVisible: false,
    isCasework: true,
    awaiting: { role: "researcher", user: "actor" },
    phase: "casework",
  }),
  refer_to_committee: card({
    key: "refer_to_committee",
    code: "T13",
    labelAr: "إحالة إلى اللجنة",
    actor: "staff",
    permissions: ["casework.recommend"],
    from: {
      ...SUBMITTED,
      verification: ["complete"],
      eligibility: ["meets", "needs_study"],
      deliberation: ["not_required", "in_preparation", "needs_represent"],
    },
    to: { deliberation: "in_preparation" },
    entryChecks: [
      "version_transition_clear",
      "no_decision_blockers",
      "presentation_gate_reachable",
      "evaluation_fresh",
      "recommended_amount_required",
    ],
    sod: ["party_conflict", "casework_not_round_member"],
    outputs: {
      event: "referred_to_committee",
      notify: [{ recipients: "committee_chairs", kind: "package_ready" }],
    },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "presentation_gate_below",
      "open_mandatory_task",
      "evidence_pending",
      "decision_required",
      "package_stale",
      "missing_data",
      "party_conflict",
      "recused",
    ],
    resume: "إن لم يبلغ حد العرض يسجل الرئيس قرار عدم العرض.",
    resumeWith: ["record_non_presentation"],
    applicantVisible: false,
    isCasework: true,
    phase: "committee",
  }),
  // «من» تشترط ت = complete صراحة (الثابت I3: لا تصويت على تحقق غير مكتمل)؛ الطلبات المرحّلة من committee_voting
  // تبقى in_preparation بتحقق جارٍ، فلا يُفتح لها تصويت قبل الإحالة T13 التي تشترط التحقق المكتمل.
  open_voting: card({
    key: "open_voting",
    code: "T14",
    labelAr: "فتح التصويت",
    actor: "staff",
    permissions: ["committee.session.manage"],
    from: { ...SUBMITTED, verification: ["complete"], deliberation: ["in_preparation"] },
    to: { deliberation: "awaiting_vote" },
    entryChecks: [
      "version_transition_clear",
      "latest_package_not_superseded",
      "package_data_revision_matches",
      "council_size_positive",
      "voting_policy_complete",
      "version_pinned",
    ],
    sod: ["party_conflict", "session_manager"],
    outputs: {
      event: "voting_opened",
      notify: [{ recipients: "round_members", kind: "voting_opened" }],
    },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "package_stale",
      "not_session_manager",
      "committee_empty",
      "vote_policy_incomplete",
      "version_not_pinned",
      "party_conflict",
    ],
    resume: "إن لم يعد ملف العرض ساريًا يُحيل الباحث الطلب من جديد.",
    resumeWith: ["refer_to_committee"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  cast_vote: card({
    key: "cast_vote",
    code: "T15",
    labelAr: "تسجيل صوت",
    actor: "staff",
    permissions: ["committee.vote"],
    from: { ...SUBMITTED, deliberation: ["awaiting_vote"] },
    to: {},
    entryChecks: [
      "version_transition_clear",
      "voter_in_snapshot",
      "account_active",
      "voter_present",
      "voter_disclosed_not_recused",
      "package_matches_round",
      "voter_recusal_recheck",
    ],
    sod: ["party_conflict", "voter_recusal"],
    outputs: { event: "vote_cast", notify: [] },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "recused",
      "package_stale",
      "round_not_open",
      "not_round_member",
      "voter_not_present",
      "disclosure_required",
      "account_inactive",
      "party_conflict",
      "vote_locked_after_preview",
    ],
    resume: "يصوّت عضو آخر غير متنحٍّ، أو تُعاد الإحالة إن لم يعد ملف العرض ساريًا.",
    applicantVisible: false,
    isCasework: false,
    awaiting: { role: "committee_chair", user: "none" },
    phase: "committee",
  }),
  close_round: card({
    key: "close_round",
    code: "T16",
    labelAr: "إغلاق الجولة",
    actor: "staff",
    permissions: ["committee.session.manage"],
    from: { ...SUBMITTED, deliberation: ["awaiting_vote"] },
    to: "computed",
    mayChange: ["deliberation"],
    entryChecks: ["version_transition_clear", "tally_computed", "close_without_result_allowed"],
    sod: ["party_conflict", "session_manager", "manager_not_recused"],
    outputs: { event: "round_closed", notify: ROUND_RESULT_NOTIFY },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "vote_incomplete",
      "quorum_not_met",
      "tie_no_casting",
      "decision_required",
      "unanimity_undetermined",
      "close_without_result_refused",
      "round_not_open",
      "not_session_manager",
      "party_conflict",
      "recused",
    ],
    resume: "يُكمل التصويت، أو يُغلق دون نتيجة إن لم يكتمل النصاب، ثم يُعاد العرض.",
    resumeWith: ["cast_vote", "refer_to_committee"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  cast_tiebreak: card({
    key: "cast_tiebreak",
    code: "T17",
    labelAr: "صوت الترجيح",
    actor: "staff",
    permissions: ["committee.session.manage"],
    from: { ...SUBMITTED, deliberation: ["awaiting_vote"] },
    to: "computed",
    mayChange: ["deliberation"],
    entryChecks: [
      "version_transition_clear",
      "casting_vote_enabled",
      "chair_not_recused",
      "reason_written",
    ],
    sod: [
      "party_conflict",
      "session_manager",
      "casting_vote",
      "voter_recusal",
      "manager_not_recused",
    ],
    outputs: { event: "casting_vote_cast", notify: ROUND_RESULT_NOTIFY },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "tie_no_casting",
      "not_session_manager",
      "recused",
      "round_not_open",
      "missing_data",
      "party_conflict",
    ],
    resume: "بلا ترجيح في السياسة يُعاد العرض.",
    resumeWith: ["refer_to_committee"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  invalidate_package: card({
    key: "invalidate_package",
    code: "T18",
    labelAr: "إلغاء ملف العرض لتغيّر جوهري في الطلب",
    actor: "system",
    permissions: null,
    from: { ...SUBMITTED, deliberation: ["in_preparation", "awaiting_vote", "awaiting_decision"] },
    to: "computed",
    mayChange: ["deliberation"],
    entryChecks: ["material_change"],
    sod: [],
    outputs: {
      event: "package_invalidated",
      notify: [
        {
          recipients: "round_chair",
          kind: "round_needs_represent",
          when: { deliberation: ["needs_represent"] },
        },
        {
          recipients: "round_voters",
          kind: "round_needs_represent",
          when: { deliberation: ["needs_represent"] },
        },
      ],
    },
    stopReasons: ["package_stale"],
    resume: "يُحيل الباحث الطلب من جديد ثم يفتح الرئيس جولة جديدة.",
    resumeWith: ["refer_to_committee", "open_voting"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  return_to_research: card({
    key: "return_to_research",
    code: "T19",
    labelAr: "إعادة للدراسة",
    actor: "staff",
    permissions: ["committee.session.manage"],
    from: {
      ...SUBMITTED,
      deliberation: ["in_preparation", "awaiting_decision", "needs_represent"],
    },
    to: "computed",
    mayChange: ["deliberation", "verification"],
    entryChecks: ["reason_written"],
    sod: ["party_conflict", "session_manager", "manager_not_recused"],
    outputs: {
      event: "returned_to_research",
      notify: [
        { recipients: "assigned_researcher_or_pool", kind: "round_needs_represent" },
        ...applicantAndProxy("completion_requested", { when: { verification: ["incomplete"] } }),
      ],
      deadlines: [
        { op: "open", kind: "completion", when: { verification: ["incomplete"] } },
        CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE,
      ],
      handlerValues: ITEMS,
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: ["not_session_manager", "missing_data", "party_conflict", "recused"],
    resume: "يُكمل الباحث الدراسة ثم يحيل الطلب لجولة جديدة.",
    resumeWith: ["refer_to_committee"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  record_decision: card({
    key: "record_decision",
    code: "T20",
    labelAr: "تسجيل القرار",
    actor: "staff",
    permissions: ["decision.record"],
    from: { ...SUBMITTED, deliberation: ["awaiting_decision"] },
    to: { request: "decided", deliberation: "concluded" },
    entryChecks: [
      "version_transition_clear",
      "round_closed_with_result",
      "latest_package_not_superseded",
      "package_data_revision_matches",
      "decision_consistent_with_vote",
      "verification_complete_no_open_completion",
      "evidence_validity",
      "committee_evaluation",
      "decision_eligibility",
      "delegation_valid_for_exception",
    ],
    sod: [
      "party_conflict",
      "researcher_not_decider",
      "chair_membership",
      "decision_matches_vote",
      "manager_not_recused",
    ],
    outputs: {
      event: "decision_recorded",
      notify: DECISION_NOTIFY,
      deadlines: DECISION_DEADLINES,
      handlerValues: REASON,
    },
    deadline: { kind: "appeal_window", windowConfigKey: "appeal.windowDays" },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "package_stale",
      "decision_vote_mismatch",
      "completion_open",
      "evidence_expired",
      "data_conflict",
      "delegation_missing",
      "decision_required",
      "final_state_locked",
      "membership_inactive",
      "party_conflict",
      "sod_violation",
      "recused",
    ],
    resume: "تُعاد الإحالة لجولة جديدة إن لم يعد ملف العرض ساريًا، أو يُسجَّل قرار يتبع اتجاه التصويت.",
    resumeWith: ["refer_to_committee", "record_more_information"],
    applicantVisible: true,
    isCasework: false,
    phase: "committee",
  }),
  record_more_information: card({
    key: "record_more_information",
    code: "T20b",
    labelAr: "طلب معلومات إضافية",
    actor: "staff",
    permissions: ["decision.record"],
    from: { ...SUBMITTED, deliberation: ["awaiting_decision", "needs_represent"] },
    to: { verification: "incomplete", deliberation: "needs_represent" },
    entryChecks: ["more_information_tie_rule"],
    sod: ["party_conflict", "researcher_not_decider", "chair_membership", "manager_not_recused"],
    outputs: {
      event: "decision_recorded",
      notify: applicantAndProxy("more_information_requested"),
      deadlines: [{ op: "open", kind: "completion" }],
      applicantEventMessage: "completion_requested",
      handlerValues: ITEMS,
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: [
      "decision_required",
      "membership_inactive",
      "party_conflict",
      "sod_violation",
      "recused",
    ],
    resume: "يستكمل المتقدم المطلوب ثم يُعاد العرض.",
    resumeWith: ["provide_completion"],
    applicantVisible: true,
    isCasework: false,
    phase: "committee",
  }),
  record_non_presentation: card({
    key: "record_non_presentation",
    code: "T21",
    labelAr: "قرار عدم العرض",
    actor: "staff",
    permissions: ["decision.record"],
    from: { ...SUBMITTED, deliberation: ["not_required", "in_preparation", "needs_represent"] },
    to: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
    entryChecks: [
      "version_transition_clear",
      "presentation_gate_unreachable",
      "researcher_recommendation_written",
      "no_open_completion",
    ],
    sod: ["party_conflict", "researcher_not_decider", "chair_membership", "manager_not_recused"],
    outputs: {
      event: "decision_recorded",
      notify: DECISION_NOTIFY,
      deadlines: DECISION_DEADLINES,
      handlerValues: REASON,
    },
    deadline: { kind: "appeal_window", windowConfigKey: "appeal.windowDays" },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "completion_open",
      "invalid_from_state",
      "package_stale",
      "missing_data",
      "membership_inactive",
      "party_conflict",
      "sod_violation",
      "recused",
    ],
    resume: "القرار بشري دائمًا؛ يُعترض عليه بالمسار المعتاد.",
    applicantVisible: true,
    isCasework: false,
    phase: "committee",
  }),
  /**
   * بطاقة مؤقتة لمرحلة الدراسة وحدها: إجراء decide القديم بحراسه الحالية، يعمل قبل وجود الجولات. تقبل الطلب من حالات القرار القديمة
   * (قيد الدراسة، وجاهز للجنة) وتطبق حراس decide الحالية وفحص التصويت القديم. القرار النهائي: ط = decided، وت = complete، وم = concluded،
   * وcurrentDecisionId. وطلب المعلومات: ت = incomplete، وم = needs_represent، مع طلب استكمال. تُعطَّل لصالح T20 وT20b.
   * الإشعار والمهلة بحسب الفرع (when): القرار النهائي decision_recorded_generic بلا نص حر (سبب المتقدم المعاين يأتي في مرحلة اللجنة) ويُلغي مهلة
   * الاستكمال، وطلب المعلومات more_information_requested بالبنود والموعد ويفتح مهلة. ورسالة الحدث للمتقدم في الفرع الثاني يختارها
   * المعالج بـ event.applicantMessageKey = "completion_requested".
   */
  record_decision_interim: card({
    key: "record_decision_interim",
    code: "T20i",
    labelAr: "تسجيل القرار (مرحلي)",
    actor: "staff",
    permissions: ["decision.record"],
    from: {
      ...SUBMITTED,
      verification: ["in_progress", "conflicting", "complete"],
      deliberation: ["not_required", "in_preparation", "needs_represent"],
    },
    to: "computed",
    mayChange: ["request", "verification", "deliberation", "eligibility"],
    entryChecks: ["version_transition_clear", "legacy_decision_guards"],
    sod: ["party_conflict", "researcher_not_decider"],
    outputs: {
      event: "decision_recorded",
      notify: [
        ...applicantAndProxy("decision_recorded_generic", { when: { request: ["decided"] } }),
        ...applicantAndProxy("more_information_requested", {
          when: { request: ["submitted"], verification: ["incomplete"] },
        }),
      ],
      deadlines: [
        { op: "cancel_open", kinds: ["completion"], when: { request: ["decided"] } },
        {
          op: "open",
          kind: "completion",
          when: { request: ["submitted"], verification: ["incomplete"] },
        },
      ],
      handlerValues: ITEMS,
    },
    deadline: { kind: "completion", windowConfigKey: "completion.windowDays" },
    stopReasons: [
      "awaiting_successor_version",
      "version_move_pending",
      "final_state_locked",
      "reopening_required",
      "open_mandatory_task",
      "evidence_pending",
      "policy_not_effective",
      "decision_required",
      "party_conflict",
      "sod_violation",
    ],
    resume: "تُستكمل دراسة الحالة وأدلتها، أو يُعاد فتح القرار الأحدث قبل تسجيل قرار بديل.",
    resumeWith: ["apply_policy", "reopen_decision"],
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
    retiredIn: "committee",
  }),
  reopen_decision: card({
    key: "reopen_decision",
    code: "T22",
    labelAr: "إعادة فتح القرار",
    actor: "staff",
    permissions: ["decision.reopen"],
    from: { request: ["decided"], appeal: ["none", "resolved"] },
    to: "computed",
    mayChange: ["request", "verification", "deliberation", "eligibility", "grant"],
    entryChecks: ["legacy_reopen_guards"],
    sod: ["party_conflict", "reopen_not_decider_or_voter"],
    outputs: {
      event: "decision_reopened",
      notify: [
        ...applicantAndProxy("decision_reopened"),
        { recipients: "assigned_researcher", kind: "decision_reopened_staff" },
        { recipients: "committee_chairs", kind: "decision_reopened_staff" },
      ],
      deadlines: [{ op: "cancel_open", kinds: ["completion", "appeal_window"] }],
    },
    stopReasons: ["party_conflict", "sod_violation"],
    resume: "يعيد فتحه صاحب اعتماد آخر لم يقرر ولم يصوّت.",
    applicantVisible: true,
    isCasework: false,
    phase: "casework",
  }),
  // لا legacy_decision_guards هنا. ذاك حارس decide القديم يرفض كل حالة نهائية، وT23 تبدأ دائمًا من ط = decided.
  // حارس قرار الاعتماد في legacy_benefit_guards: القرار الساري approved أو exception_approved، والمنحة undetermined أو cancelled.
  // household_linked وcap_check مرتبطان بالميزة «الأسرة والسقف» (FEATURE_GATED_ENTRY_CHECKS)، فلا يجريهما المنفّذ حتى.
  propose_benefit: card({
    key: "propose_benefit",
    code: "T23",
    labelAr: "اقتراح المنفعة",
    actor: "staff",
    permissions: ["benefit.propose"],
    from: { request: ["decided"], grant: ["undetermined", "cancelled"] },
    to: { grant: "proposed" },
    entryChecks: [
      "legacy_benefit_guards",
      "amount_within_presented",
      "classification_amount_blocked",
      "household_linked",
      "cap_check",
    ],
    sod: ["party_conflict"],
    outputs: {
      event: "benefit_proposed",
      notify: [{ recipients: "committee_chairs", kind: "benefit_proposed" }],
    },
    stopReasons: [
      "amount_exceeds_presented",
      "amount_below_minimum",
      "missing_data",
      "decision_required",
      "cap_scope_unresolved",
      "cap_exceeded",
      "party_conflict",
    ],
    resume: "يُعدَّل المبلغ ضمن ما قررته اللجنة، أو يُربط الطلب بأسرة، أو يُنتظر حسم القرار.",
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  review_benefit: card({
    key: "review_benefit",
    code: "T24",
    labelAr: "مراجعة اقتراح المنفعة",
    actor: "staff",
    permissions: ["benefit.review"],
    from: { request: ["decided"], grant: ["proposed"] },
    to: "computed",
    mayChange: ["grant"],
    entryChecks: [],
    sod: ["party_conflict", "benefit_separation"],
    outputs: {
      event: "benefit_proposal_reviewed",
      notify: [{ recipients: "approval_authorities", kind: "benefit_reviewed" }],
    },
    stopReasons: ["party_conflict", "sod_violation"],
    resume: "يراجعه رئيس آخر غير المقترح.",
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  approve_benefit: card({
    key: "approve_benefit",
    code: "T25",
    labelAr: "اعتماد المنفعة",
    actor: "staff",
    permissions: ["benefit.approve"],
    from: { request: ["decided"], grant: ["under_approval"] },
    to: "computed",
    mayChange: ["grant"],
    entryChecks: ["proposal_hash_matches", "pending_decision_not_blocking"],
    sod: ["party_conflict", "benefit_separation"],
    outputs: { event: "benefit_pre_disbursement_approved", notify: [] },
    stopReasons: ["package_stale", "decision_required", "party_conflict", "sod_violation"],
    resume: "يُعاد عرض الاقتراح بعد تحديثه، أو يُنتظر حسم البند المعلّق على المبلغ في سجل القرارات.",
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  return_benefit: card({
    key: "return_benefit",
    code: "T26",
    labelAr: "إعادة اقتراح المنفعة",
    actor: "staff",
    permissions: ["benefit.approve"],
    from: { request: ["decided"], grant: ["under_approval"] },
    to: { grant: "undetermined" },
    entryChecks: ["reason_written"],
    sod: ["party_conflict", "benefit_separation"],
    outputs: {
      event: "benefit_returned",
      notify: [{ recipients: "proposer_or_chair", kind: "benefit_returned" }],
    },
    stopReasons: ["missing_data", "party_conflict", "sod_violation"],
    resume: "يقترح الباحث اقتراحًا جديدًا يمر بالمراجعة والاعتماد.",
    resumeWith: ["propose_benefit"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  reject_benefit: card({
    key: "reject_benefit",
    code: "T26",
    labelAr: "رفض اقتراح المنفعة",
    actor: "staff",
    permissions: ["benefit.approve"],
    from: { request: ["decided"], grant: ["under_approval"] },
    to: { grant: "undetermined" },
    entryChecks: ["reason_written"],
    sod: ["party_conflict", "benefit_separation"],
    outputs: {
      event: "benefit_rejected",
      notify: [{ recipients: "proposer_or_chair", kind: "benefit_rejected" }],
    },
    stopReasons: ["missing_data", "party_conflict", "sod_violation"],
    resume: "إن كان الخلل في القرار نفسه فالمسار إعادة فتح القرار.",
    resumeWith: ["reopen_decision", "propose_benefit"],
    applicantVisible: false,
    isCasework: false,
    phase: "committee",
  }),
  file_appeal: card({
    key: "file_appeal",
    code: "T27",
    labelAr: "تقديم اعتراض",
    actor: "applicant_party",
    permissions: ["appeal.file"],
    from: { request: ["decided"], appeal: ["none", "resolved"] },
    to: { appeal: "received" },
    entryChecks: [
      "party_of_application",
      "appeal_window_open",
      "no_open_appeal",
      "proxy_filing_notice",
    ],
    sod: [],
    outputs: {
      event: "appeal_filed",
      notify: [
        { recipients: "appeal_reviewers", kind: "appeal_filed" },
        { recipients: "beneficiary_if_proxy_actor", kind: "appeal_filed_notice" },
      ],
    },
    stopReasons: ["appeal_window_closed", "appeal_open"],
    resume: "لا يُقبل اعتراض بعد انقضاء المهلة.",
    applicantVisible: true,
    isCasework: false,
    phase: "appeals",
  }),
  start_appeal_review: card({
    key: "start_appeal_review",
    code: "T28",
    labelAr: "بدء مراجعة الاعتراض",
    actor: "staff",
    permissions: ["appeal.review"],
    from: { request: ["decided"], appeal: ["received"] },
    to: { appeal: "under_review" },
    entryChecks: [],
    sod: ["party_conflict", "appeal_reviewer"],
    outputs: { event: "appeal_review_started", notify: [] },
    stopReasons: ["sod_violation", "party_conflict"],
    resume: "يراجعه صاحب اعتماد غير من سجّل القرار.",
    applicantVisible: false,
    isCasework: false,
    awaiting: { role: "approval_authority", user: "actor" },
    phase: "appeals",
  }),
  resolve_appeal: card({
    key: "resolve_appeal",
    code: "T29",
    labelAr: "الفصل في الاعتراض",
    actor: "staff",
    permissions: ["appeal.review"],
    from: { request: ["decided"], appeal: ["under_review"] },
    to: { appeal: "resolved" },
    entryChecks: ["delegation_valid_for_exception", "cap_not_exceeded"],
    sod: ["party_conflict", "appeal_reviewer"],
    outputs: {
      event: "appeal_resolved",
      notify: applicantAndProxy("appeal_resolved"),
      handlerValues: REASON,
    },
    stopReasons: ["delegation_missing", "cap_exceeded", "sod_violation", "party_conflict"],
    resume: "يُقبل نوع «طلب استثناء» بتفويض سارٍ للفاعل نفسه فقط.",
    resumeWith: ["reopen_decision"],
    applicantVisible: true,
    isCasework: false,
    phase: "appeals",
  }),
  reverification_due: card({
    key: "reverification_due",
    code: "T30",
    labelAr: "حلول إعادة التحقق",
    actor: "system",
    permissions: null,
    from: { request: ["decided"], grant: ["approved"] },
    to: {},
    entryChecks: ["entitlement_end_defined"],
    sod: [],
    outputs: {
      event: "reverification_due",
      notify: [{ recipients: "assigned_researcher_or_pool", kind: "reverification_due" }],
      dedupe: "periodic",
    },
    stopReasons: ["invalid_from_state"],
    resume: "يُستأنف بإعادة تحقق مكتملة ثم إعادة قراءة السياسة.",
    resumeWith: ["record_verification", "apply_policy"],
    applicantVisible: false,
    isCasework: false,
    phase: "appeals",
  }),
  // قالب مستقل لانقضاء الاستحقاق (entitlement_ended_staff)، فلا يُسقطه مفتاح منع التكرار عن إشعار «حان موعد إعادة التحقق».
  entitlement_ended: card({
    key: "entitlement_ended",
    code: "T30",
    labelAr: "انقضاء الاستحقاق",
    actor: "system",
    permissions: null,
    from: { request: ["decided"], grant: ["approved"] },
    to: {},
    entryChecks: ["entitlement_end_defined"],
    sod: [],
    outputs: {
      event: "entitlement_ended",
      notify: [{ recipients: "assigned_researcher_or_pool", kind: "entitlement_ended_staff" }],
    },
    stopReasons: ["invalid_from_state"],
    resume: "تُرفع علامة الإيقاف بإعادة تحقق مكتملة، ولا تتغير الأهلية بانقضاء المدة.",
    resumeWith: ["record_verification", "apply_policy"],
    applicantVisible: false,
    isCasework: false,
    phase: "appeals",
  }),
  /**
   * نقل الطلبات القائمة إلى النسخة الجديدة: الطلب الذي لم يصدر فيه قرار نهائي على نسخة أُوقف قبولها بمصير «تُعاد الدراسة على النسخة
   * التالية» ينتقل إلى النسخة التالية السارية من البرنامج نفسه، فيُقرأ بشروطها وجداولها ومبالغها. يجريها النظام وحده (المهمة
   * move_to_successor_version، وبعد النشر الفوري). الأهلية تعود «غير محددة»، والتحقق المكتمل يعود «جارٍ»، وتزيد مراجعة البيانات فيُلغى ملف
   * العرض والتصويت المفتوح بخطوة T18 التابعة (forceMaterial). المعالج في server/workflow/versionMove.ts.
   */
  move_to_successor_version: card({
    key: "move_to_successor_version",
    code: "T31",
    labelAr: "نقل الطلب إلى النسخة الجديدة من البرنامج",
    actor: "system",
    permissions: null,
    from: { request: ["submitted", "administratively_closed"] },
    to: "computed",
    mayChange: ["eligibility", "verification"],
    entryChecks: [],
    sod: [],
    outputs: {
      event: "version_moved",
      notify: [
        ...applicantAndProxy("version_moved"),
        { recipients: "assigned_researcher_or_pool", kind: "version_moved_staff" },
      ],
      deadlines: [CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE],
    },
    stopReasons: ["invalid_from_state"],
    resume:
      "يعيد الباحث قراءة الشروط على النسخة الجديدة ويكمل ما تطلبه، ثم يحيل الطلب من جديد إن لزم.",
    resumeWith: ["record_verification", "apply_policy"],
    applicantVisible: true,
    isCasework: false,
    phase: "appeals",
  }),
};

export const TRANSITION_CARDS: readonly TransitionCard[] = TRANSITION_KEYS.map(
  key => TRANSITIONS[key]
);

/**
 * المراحل التي ينفّذ المنفّذ بطاقاتها الآن، وهي الثلاث: الدراسة واللجنة والاعتراضات. فحوص الدخول وقواعد فصل الواجبات
 * (ومنها appeal_reviewer) منفّذة كلها، وT20 وT21 تفتحان مهلة الاعتراض. اختبار العقد (server/workflow/contract.test.ts) يشترط ألا يبقى فحص معلّق على بطاقة مفعّلة.
 */
export const WORKFLOW_ACTIVE_PHASES: readonly TransitionPhase[] = [
  "casework",
  "committee",
  "appeals",
];
/** هل المرحلة مفعّلة في المنفّذ؟ (T20 وT21 تفتحان مهلة الاعتراض وتسميان decision_recorded_appealable متى كانت مرحلة الاعتراضات مفعّلة.) */
export const isWorkflowPhaseActive = (phase: TransitionPhase): boolean =>
  WORKFLOW_ACTIVE_PHASES.includes(phase);
/**
 * المراحل التي يسري فيها إيقاف البطاقات المؤقتة (retiredIn). "committee" سارية، فتتوقف record_decision_interim (T20i)
 * وdecide يمر بـ T20 وT20b وT21 وحدها (applications.ts). والبطاقة تبقى معرّفة في السجل لأحداثها القديمة.
 */
export const WORKFLOW_RETIREMENTS_IN_EFFECT: readonly TransitionPhase[] = ["committee"];
/** هل ينفّذ المنفّذ هذه البطاقة الآن؟ مرحلتها مفعّلة، ولم يسرِ إيقافها. */
export const isTransitionActive = (card: TransitionCard): boolean =>
  WORKFLOW_ACTIVE_PHASES.includes(card.phase) &&
  !(card.retiredIn && WORKFLOW_RETIREMENTS_IN_EFFECT.includes(card.retiredIn));
/**
 * ميزات فرعية لها فحوص دخول على بطاقات مرحلة مفعّلة. منها الأسرة والسقف المجمّع
 * (الهجرة 0021): household_linked وcap_check على T23، وcap_not_exceeded على T29. البطاقة معرّفة بكل فحوصها
 * والمنفّذ يجري منها activeEntryChecks وحدها، أي فحوص الميزات المفعّلة في WORKFLOW_ACTIVE_FEATURES. فلا يُرفض
 * اقتراح المنفعة بفحص جداوله غير جاهزة، وتعود الفحوص الثلاثة بتفعيل الميزة دون تعديل البطاقة.
 */
export const WORKFLOW_FEATURES = ["household_caps"] as const;
export type WorkflowFeature = (typeof WORKFLOW_FEATURES)[number];
/**
 * الميزات المفعّلة الآن: «الأسرة والسقف» مفعّلة، فتُنفَّذ فحوصها الثلاثة.
 * وفي الإنتاج لا يُفتح الاستقبال قبل أن يعطي --households --verify النتيجة ok (ترتيب النشر الملزم).
 */
export const WORKFLOW_ACTIVE_FEATURES: readonly WorkflowFeature[] = ["household_caps"];
/** فحوص الدخول المرتبطة بميزة: لا تُجرى قبل تفعيلها. */
export const FEATURE_GATED_ENTRY_CHECKS: Readonly<Partial<Record<EntryCheckKey, WorkflowFeature>>> =
  {
    household_linked: "household_caps",
    cap_check: "household_caps",
    cap_not_exceeded: "household_caps",
  };
/** هل يُجري المنفّذ هذا الفحص بميزات معطاة؟ (نقية) */
export const isEntryCheckActiveFor = (
  key: EntryCheckKey,
  features: readonly WorkflowFeature[]
): boolean => {
  const feature = FEATURE_GATED_ENTRY_CHECKS[key];
  return !feature || features.includes(feature);
};
/** هل يُجري المنفّذ هذا الفحص الآن؟ (بالقيمة الثابتة WORKFLOW_ACTIVE_FEATURES) */
export const isEntryCheckActive = (key: EntryCheckKey): boolean =>
  isEntryCheckActiveFor(key, WORKFLOW_ACTIVE_FEATURES);
/** فحوص الدخول للبطاقة بميزات معطاة، بترتيبها في البطاقة. المنفّذ يمرر activeWorkflowFeatures() (server/workflow/featureFlags.ts). */
export const activeEntryChecksFor = (
  card: Pick<TransitionCard, "entryChecks">,
  features: readonly WorkflowFeature[]
): readonly EntryCheckKey[] => card.entryChecks.filter(key => isEntryCheckActiveFor(key, features));
/** فحوص الدخول التي يجريها المنفّذ للبطاقة الآن، بترتيبها في البطاقة (بالقيمة الثابتة). */
export const activeEntryChecks = (
  card: Pick<TransitionCard, "entryChecks">
): readonly EntryCheckKey[] => activeEntryChecksFor(card, WORKFLOW_ACTIVE_FEATURES);
/** البطاقات المنفَّذة الآن، ومنها يقرأ workflow.available (بلا T20i الموقوفة). */
export const ACTIVE_TRANSITIONS: readonly TransitionKey[] = TRANSITION_CARDS.filter(
  isTransitionActive
).map(item => item.key);
export const transitionCard = (key: TransitionKey): TransitionCard => TRANSITIONS[key];
export const isTransitionKey = (value: unknown): value is TransitionKey =>
  typeof value === "string" && (TRANSITION_KEYS as readonly string[]).includes(value);
/** البطاقات التي ينفّذها المنفّذ في مرحلة الدراسة (بقية البطاقات معرّفة ولا تُنفَّذ قبل مرحلتها). */
export const CASEWORK_TRANSITIONS: readonly TransitionKey[] = TRANSITION_CARDS.filter(
  item => item.phase === "casework"
).map(item => item.key);
/** أنواع أحداث البطاقات التي تُعد «دراسة للطلب» (القاعدتان 2 و7)، مشتقة من isCasework. */
export const CASEWORK_TRANSITION_EVENT_TYPES: readonly string[] = Array.from(
  new Set(TRANSITION_CARDS.filter(item => item.isCasework).map(item => item.outputs.event))
);
