/**
 * قيم المداولة المشتركة (الهجرة 0018_deliberation). يستوردها drizzle/schema.ts لأعمدة enum
 * والخادم والواجهة للأنواع والتسميات، فلا تتكرر القوائم في ملفات المسارات.
 * منطق الاحتساب tally() في server/domain/deliberation/tally.ts، ونتيجته بالنوع TallyResult أدناه.
 */

/** دور العضو في اللجنة (committee_memberships.memberRole). العضوية السارية لا الدور في user_roles هي ما يمنح إدارة الجولة (القاعدة 12). */
export const COMMITTEE_MEMBER_ROLES = ["member", "chair"] as const;
export type CommitteeMemberRole = (typeof COMMITTEE_MEMBER_ROLES)[number];

/** رمز اللجنة الوحيدة التي تُدرجها الهجرة 0018 (بلا أعضاء). */
export const MAIN_COMMITTEE_CODE = "main";

export const ROUND_STATUSES = ["open", "closed", "voided"] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];

/** فئة نتيجة الجولة. القيم الأربع الأخيرة لا تُبنى عليها موافقة. */
export const ROUND_RESULT_CATEGORIES = [
  "unanimous",
  "majority",
  "minority",
  "tie",
  "incomplete",
  "quorum_not_met",
  "no_eligible_voters",
  "unanimity_undetermined",
] as const;
export type RoundResultCategory = (typeof ROUND_RESULT_CATEGORIES)[number];

/** مآل الجولة بعد الإغلاق (deliberation_rounds.outcome). */
export const ROUND_OUTCOMES = [
  "decision_ready",
  "needs_represent",
  "returned_to_research",
] as const;
export type RoundOutcome = (typeof ROUND_OUTCOMES)[number];

export const ATTENDANCE_VALUES = ["present", "excused", "absent"] as const;
export type Attendance = (typeof ATTENDANCE_VALUES)[number];

/** التنحي يُكتب مرة واحدة ولا يُرفع. auto: القاعدة 1 أو 7 عند الفتح أو لحظة التصويت. */
export const RECUSAL_VALUES = ["none", "declared", "auto"] as const;
export type Recusal = (typeof RECUSAL_VALUES)[number];

/** سجل أحداث الجولة للإضافة فقط (deliberation_round_events.kind). لا يحمل detail قيمة صوت أبدًا. */
export const ROUND_EVENT_KINDS = [
  "opened",
  "attendance_set",
  "disclosed",
  "auto_recused",
  "vote_cast",
  "vote_changed",
  "vote_invalidated",
  "tally_previewed",
  "closed",
  "closed_without_result",
  "voided",
] as const;
export type RoundEventKind = (typeof ROUND_EVENT_KINDS)[number];

export const VOTE_VALUES = ["approve", "reject", "abstain"] as const;
export type VoteValue = (typeof VOTE_VALUES)[number];

/** الصوت لا يُعدَّل إلا بكتابة invalidatedAt وinvalidationReason مرة واحدة. */
export const VOTE_INVALIDATION_REASONS = [
  "changed_by_voter",
  "package_superseded",
  "round_voided",
  "recused_after_vote",
] as const;
export type VoteInvalidationReason = (typeof VOTE_INVALIDATION_REASONS)[number];

/** نطاقات التفويض. cap_override وurgent_path محجوزتان: لا تقبلهما delegations.grant حاليًا. */
export const DELEGATION_SCOPES = ["cap_override", "urgent_path", "exception_approval"] as const;
export type DelegationScope = (typeof DELEGATION_SCOPES)[number];
export const ENABLED_DELEGATION_SCOPES = [
  "exception_approval",
] as const satisfies readonly DelegationScope[];
export const isEnabledDelegationScope = (
  scope: string
): scope is (typeof ENABLED_DELEGATION_SCOPES)[number] =>
  (ENABLED_DELEGATION_SCOPES as readonly string[]).includes(scope);

/**
 * سجل الوصول الحساس (sensitive_access_log.resource). non_presentation_source (0020): قراءة رئيس بنطاق اللجنة لطلب لم يُحل
 * عبر امتداد مصدر T21 (server/domain/nonPresentationAccess.ts)، فلا تمر قراءة اللجنة قبل الإحالة بلا أثر في السجل.
 */
export const SENSITIVE_ACCESS_RESOURCES = [
  "package",
  "document",
  "trace_chain",
  "non_presentation_source",
] as const;
export type SensitiveAccessResource = (typeof SENSITIVE_ACCESS_RESOURCES)[number];

/** أساس القرار (application_decisions.basis). القرارات المسجلة قبل جولات اللجنة أساسها legacy. */
export const DECISION_BASIS_VALUES = [
  "committee_vote",
  "presentation_gate",
  "procedural",
  "legacy",
] as const;
export type DecisionBasis = (typeof DECISION_BASIS_VALUES)[number];

/** مستوى اعتماد المنفعة (ما فوق 1,200 يُرفع لاعتماد أعلى). */
export const BENEFIT_APPROVAL_TIERS = ["standard", "higher"] as const;
export type BenefitApprovalTier = (typeof BENEFIT_APPROVAL_TIERS)[number];

/** سبب إبطال الاقتراحات في تعبئة الهجرة 0018: اقتراح لا يتبع القرار الساري للطلب. */
export const LEGACY_REOPENED_DECISION_REASON = "legacy_reopened_decision";

/** مدخل tally لكل عضو في memberSnapshot: الحضور والتنحي والصوت الساري (بلا صوت الترجيح). */
export type TallyParticipant = {
  userId: number;
  memberRole: CommitteeMemberRole;
  attendance: Attendance | null;
  recusal: Recusal | null;
  vote: VoteValue | null;
};

/**
 * ناتج tally(). الأعداد كما تُحفظ في deliberation_rounds عند الإغلاق. stop: رمز التوقف الذي يعيده T16 حين لا تُغلق الجولة بنتيجة
 * (incomplete → vote_incomplete، وtie بلا ترجيح متاح → tie_no_casting إن طُلب الإغلاق بنتيجة). castingVoteAvailable: يُطلب T17.
 * decisionCode: رمز القرار المؤسسي الذي تحمله النتيجة (وما شابه) فيظهر للرئيس.
 */
export type TallyResult = {
  councilSize: number;
  presentCount: number;
  recusedCount: number;
  eligibleVoterCount: number;
  approveCount: number;
  rejectCount: number;
  abstainCount: number;
  quorumMet: boolean;
  category: RoundResultCategory;
  castingVoteAvailable: boolean;
  castingVoteUsed: boolean;
  /** أخص رمز «قرار مطلوب» للنتيجة (أول decisionCodes بترتيب TALLY_DECISION_CODE_ORDER في tally.ts). */
  decisionCode?: string;
  /** كل رموز «قرار مطلوب» للنتيجة، الأخص أولًا العام آخرها (تُعرض كلها على الرئيس). */
  decisionCodes?: string[];
};

/** لقطة العضو عند الفتح (deliberation_rounds.memberSnapshot): أهلية التصويت تُقرأ منها لا من العضوية الحالية. */
export type RoundMemberSnapshotEntry = { userId: number; memberRole: CommitteeMemberRole };
