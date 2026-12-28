import { AXIS_KEYS, type AxisKey, type AxisValue } from "./workflow/axes";
import type {
  Attendance,
  CommitteeMemberRole,
  DecisionBasis,
  DelegationScope,
  Recusal,
  RoundOutcome,
  RoundResultCategory,
  RoundStatus,
  VoteValue,
} from "./workflow/deliberation";
import type {
  CaseTaskType,
  ExistingFilesDisposition,
  FactSourceKind,
  JudgmentResult,
  JudgmentScope,
  PolicyFindingSeverity,
  Strength,
  TaskOutcome,
  VersionSelectionRuleUsed,
} from "./workflow/versioning";
import type {
  AppealStatus,
  AppealType,
  GrantSuspensionReason,
  ReopeningSource,
} from "./workflow/appeals";
import type { DecisionResult } from "./workflow/legacyState";
import type { AutomationPart, AutomationStatus } from "./workflow/automationStatus";
import type {
  AmountApprovalTier,
  BenefitPeriod,
  BenefitRecipientType,
  BenefitRuleType,
  HalfOrder,
  MultiplierConcept,
} from "./workflow/benefitRules";
import type {
  ClaimKind,
  ClaimLinkStatus,
  CommitmentStatus,
  HealthCondition,
  HouseholdRelation,
  ItemDecision,
  ItemType,
} from "./workflow/household";
import type { RentClassification } from "./fixtures/programs/scoringPrograms";
import {
  STRENGTH_SOURCE_PHRASES_AR,
  type Applicability,
  type Calendar,
  type ConditionEffect,
  type ConditionEvaluationKind,
  type ConditionsPatternResult,
  type Direction,
  type EmptyGroupPolicy,
  type EvidenceSufficiency,
  type GroupMode,
  type GroupResult,
  type ReferenceBasis,
  type Truth,
} from "./rules/conditionsV2";

export const caseworkStatusLabel: Record<string, string> = {
  declared: "مصرح به",
  pending_verification: "بانتظار التحقق",
  verified: "موثق بعد التحقق",
  conflicting: "متعارض ويحتاج مراجعة",
  requested: "مطلوب",
  received: "مستلم وينتظر التحقق",
  rejected: "مرفوض",
  open: "مفتوحة",
  in_progress: "قيد العمل",
  completed: "مكتملة وموثقة",
  cancelled: "ملغاة",
};

/**
 * تسميات قيم المحاور الثمانية. للموظفين فقط (AxisChips)؛ المتقدم يرى
 * deriveApplicantStatus وحدها ولا يرى قيمة محور خامًا.
 */
export const AXIS_LABELS_AR: { readonly [K in AxisKey]: Readonly<Record<AxisValue<K>, string>> } = {
  request: {
    draft: "مسودة",
    submitted: "مقدَّم",
    withdrawn: "مسحوب",
    administratively_closed: "مغلق إداريًا",
    decided: "محسوم",
  },
  verification: {
    not_started: "لم يبدأ",
    incomplete: "ناقص",
    in_progress: "جارٍ",
    conflicting: "متعارض",
    complete: "مكتمل",
  },
  eligibility: {
    undetermined: "غير محسومة",
    meets: "مستوفية",
    does_not_meet: "غير مستوفية",
    needs_study: "بحاجة دراسة",
  },
  deliberation: {
    not_required: "غير مطلوبة",
    in_preparation: "قيد الإعداد",
    awaiting_vote: "بانتظار تصويت",
    awaiting_decision: "اكتمل التصويت بانتظار القرار",
    needs_represent: "تحتاج إعادة عرض",
    concluded: "مفصول فيها",
  },
  grant: {
    undetermined: "غير محددة",
    proposed: "مقترحة",
    under_approval: "قيد الاعتماد",
    approved: "معتمدة",
    amended: "معدلة (لاحقًا)",
    cancelled: "ملغاة بإجراء",
  },
  funding: {
    unallocated: "غير مخصص",
    reserved: "محجوز (لاحقًا)",
    committed: "ملتزم (لاحقًا)",
    released: "محرر (لاحقًا)",
  },
  payment: {
    not_created: "غير منشأ",
    approved: "معتمد (لاحقًا)",
    in_progress: "جارٍ (لاحقًا)",
    on_hold: "معلّق (لاحقًا)",
    succeeded: "ناجح (لاحقًا)",
    failed: "فاشل (لاحقًا)",
    returned: "مرتجع (لاحقًا)",
  },
  appeal: {
    none: "لا يوجد",
    received: "مستلم",
    under_review: "قيد المراجعة",
    resolved: "مفصول فيه",
  },
};
export const AXIS_NAMES_AR: Readonly<Record<AxisKey, string>> = {
  request: "الطلب",
  verification: "التحقق",
  eligibility: "الأهلية",
  deliberation: "المداولة",
  grant: "المنحة",
  funding: "التمويل",
  payment: "الدفع",
  appeal: "الاعتراض",
};
export const axisValueLabel = <K extends AxisKey>(axis: K, value: AxisValue<K>): string =>
  (AXIS_LABELS_AR[axis] as Record<string, string>)[value] ?? "قيمة غير معروفة";

// ── تسميات المداولة والإصدارات للموظفين. المتقدم لا يرى أيًا منها. ──
export const ROUND_STATUS_LABELS_AR: Readonly<Record<RoundStatus, string>> = {
  open: "مفتوحة",
  closed: "مغلقة",
  voided: "ملغاة",
};
export const ROUND_RESULT_LABELS_AR: Readonly<Record<RoundResultCategory, string>> = {
  unanimous: "إجماع",
  majority: "أغلبية",
  minority: "أقلية",
  tie: "تعادل",
  incomplete: "تصويت غير مكتمل",
  quorum_not_met: "النصاب غير مكتمل",
  no_eligible_voters: "لا يوجد مصوّت مؤهل",
  unanimity_undetermined: "أغلبية، وأساس الإجماع غير محسوم",
};
export const ROUND_OUTCOME_LABELS_AR: Readonly<Record<RoundOutcome, string>> = {
  decision_ready: "جاهزة للقرار",
  needs_represent: "تحتاج إعادة عرض",
  returned_to_research: "أُعيدت للدراسة",
};
export const ATTENDANCE_LABELS_AR: Readonly<Record<Attendance, string>> = {
  present: "حاضر",
  excused: "معتذر",
  absent: "غائب",
};
export const RECUSAL_LABELS_AR: Readonly<Record<Recusal, string>> = {
  none: "لا تعارض",
  declared: "متنحٍّ بإفصاح",
  auto: "متنحٍّ تلقائيًا",
};
export const VOTE_VALUE_LABELS_AR: Readonly<Record<VoteValue, string>> = {
  approve: "أوافق",
  reject: "لا أوافق",
  abstain: "أمتنع",
};
export const COMMITTEE_MEMBER_ROLE_LABELS_AR: Readonly<Record<CommitteeMemberRole, string>> = {
  member: "عضو",
  chair: "رئيس",
};
export const DELEGATION_SCOPE_LABELS_AR: Readonly<Record<DelegationScope, string>> = {
  exception_approval: "اعتماد الاستثناء",
  cap_override: "تجاوز السقف (محجوز)",
  urgent_path: "المسار العاجل (محجوز)",
};
export const DECISION_BASIS_LABELS_AR: Readonly<Record<DecisionBasis, string>> = {
  committee_vote: "تصويت اللجنة",
  presentation_gate: "قرار عدم العرض",
  procedural: "إجرائي",
  legacy: "قرار سابق لنظام اللجان",
};
/** نتيجة قراءة الطلب بكلمات المسرد المعتمد، كلمة واحدة في كل الشاشات. */
export const EVALUATION_OUTCOME_LABELS_AR: Readonly<
  Record<"eligible" | "ineligible" | "needs_review" | "incomplete", string>
> = {
  eligible: "مستوفٍ",
  ineligible: "غير مستوفٍ",
  needs_review: "يحتاج دراسة",
  incomplete: "غير مكتمل",
};
// completed_at يثبّت النسخة عند اكتمال التحقق (server/domain/versionSelection.ts)، لا عند اكتمال إدخال البيانات.
export const VERSION_SELECTION_RULE_LABELS_AR: Readonly<Record<VersionSelectionRuleUsed, string>> =
  {
    submitted_at: "تاريخ التقديم",
    completed_at: "تاريخ اكتمال التحقق",
    legacy_active_pointer: "النسخة النشطة وقت التقديم (طريقة قديمة)",
  };
export const EXISTING_FILES_DISPOSITION_LABELS_AR: Readonly<
  Record<ExistingFilesDisposition, string>
> = {
  continue_on_version: "تستمر الطلبات القائمة على نسختها",
  reassess_on_successor: "تُعاد دراسة الطلبات القائمة على النسخة التالية",
};
export const POLICY_FINDING_SEVERITY_LABELS_AR: Readonly<Record<PolicyFindingSeverity, string>> = {
  error: "خطأ يمنع النشر",
  decision_required: "قرار مطلوب",
  warning: "تنبيه",
};
/** حالات اقتراح المنفعة بعد 0018 (للعرض؛ «returned» هنا غير «مرتجع» في محور الدفع). */
export const BENEFIT_PROPOSAL_STATUS_LABELS_AR: Readonly<
  Record<"draft" | "proposed" | "approved" | "rejected" | "returned" | "invalidated", string>
> = {
  draft: "مسودة",
  proposed: "مقترح",
  approved: "معتمد",
  rejected: "مرفوض",
  returned: "أُعيد للمقترح",
  invalidated: "مُبطل بإعادة فتح القرار",
};

// ── الاعتراض وإعادة الفتح وعلامة الإيقاف. للمتقدم تسميات الأنواع المبسطة وحدها. ──
export const APPEAL_TYPE_LABELS_AR: Readonly<Record<AppealType, string>> = {
  data_correction: "اعتراض على صحة البيانات",
  rule_application: "اعتراض على تطبيق القاعدة",
  exception_request: "طلب استثناء من القاعدة",
};
/** بطاقات اختيار نوع الاعتراض للمتقدم: «بياناتي غير صحيحة» و«طُبّقت القاعدة خطأً» و«أطلب استثناءً». */
export const APPEAL_TYPE_APPLICANT_LABELS_AR: Readonly<Record<AppealType, string>> = {
  data_correction: "بياناتي غير صحيحة",
  rule_application: "طُبّقت القاعدة خطأً",
  exception_request: "أطلب استثناءً",
};
export const APPEAL_STATUS_LABELS_AR: Readonly<Record<AppealStatus, string>> = {
  received: "مستلم",
  under_review: "قيد المراجعة",
  accepted: "مقبول",
  rejected: "مرفوض",
  withdrawn: "مسحوب",
};
export const REOPENING_SOURCE_LABELS_AR: Readonly<Record<ReopeningSource, string>> = {
  staff: "بإجراء موظف",
  appeal: "بقبول اعتراض",
};
export const GRANT_SUSPENSION_REASON_LABELS_AR: Readonly<Record<GrantSuspensionReason, string>> = {
  entitlement_ended: "انقضاء مدة الاستحقاق",
  manual: "إيقاف يدوي",
};

// ── لغة الشروط والضوابط: القوة والاتجاه يظهران كشارتين. القوة بنص المصدر تمامًا. ──
export const STRENGTH_LABELS_AR: Readonly<Record<Strength, string>> = STRENGTH_SOURCE_PHRASES_AR;
export const DIRECTION_LABELS_AR: Readonly<Record<Direction, string>> = {
  supporting: "يقوّي الطلب",
  opposing: "يضعف الطلب",
  mixed: "يقوّيه ويضعفه",
  unspecified: "غير محدد",
};
// كلمات المسرد المعتمد: لا «الانطباق» ولا «عدم الأهلية» في قراءة النظام؛ القراءة «غير مستوفٍ».
export const APPLICABILITY_LABELS_AR: Readonly<Record<Applicability, string>> = {
  applicable: "منطبق",
  not_applicable: "غير منطبق",
  unknown: "لا يُعرف بعد هل يخص الطلب",
};
export const TRUTH_LABELS_AR: Readonly<Record<Truth, string>> = {
  true: "متحقق",
  false: "غير متحقق",
  unknown: "غير معروف",
  unverifiable: "متعذر التحقق",
  partial: "متحقق جزئيًا",
};
export const EVIDENCE_SUFFICIENCY_LABELS_AR: Readonly<Record<EvidenceSufficiency, string>> = {
  sufficient: "الدليل كافٍ",
  insufficient: "الدليل غير كافٍ",
  not_required: "لا يلزم دليل",
};
export const CONDITION_EFFECT_LABELS_AR: Readonly<Record<ConditionEffect, string>> = {
  none: "لا أثر",
  block: "مانع (ملزم)",
  inform: "للعلم",
  refer: "إحالة للدراسة",
  request_evidence: "طلب دليل",
  decision_required: "قرار مطلوب",
};
export const GROUP_MODE_LABELS_AR: Readonly<Record<GroupMode, string>> = {
  all: "جميعها",
  any: "أحدها",
  k_of_n: "عدد منها",
};
export const GROUP_RESULT_LABELS_AR: Readonly<Record<GroupResult, string>> = {
  true: "متحققة",
  false: "غير متحققة",
  unknown: "غير محسومة لنقص المعلومة",
  not_satisfied_non_blocking: "غير متحققة دون منع",
};
export const EMPTY_GROUP_POLICY_LABELS_AR: Readonly<Record<EmptyGroupPolicy, string>> = {
  optional_skip: "اختيارية تُتجاوز",
  requires_study: "تستوجب الدراسة",
  ineligible: "غير مستوفٍ",
};
export const CALENDAR_LABELS_AR: Readonly<Record<Calendar, string>> = {
  gregorian: "ميلادي",
  hijri_umm_al_qura: "هجري (أم القرى)",
  undecided: "غير محسوم: يُحسب بالتقويمين",
};
/** التاريخ المرجعي لشرط زمني. حُسم إلى «تاريخ تقديم الطلب»، فالعنوان بكلمة المبتدئ. */
export const REFERENCE_BASIS_LABELS_AR: Readonly<Record<ReferenceBasis, string>> = {
  undecided: "غير محسوم: يُحسب بتاريخ تقديم الطلب وتاريخ التقييم",
  application_reference_date: "تاريخ تقديم الطلب",
  evaluation_date: "تاريخ التقييم",
};
export const JUDGMENT_RESULT_LABELS_AR: Readonly<Record<JudgmentResult, string>> = {
  satisfied: "متحقق",
  not_satisfied: "غير متحقق",
  partial: "متحقق جزئيًا",
  unknown: "غير معروف",
};
export const JUDGMENT_SCOPE_LABELS_AR: Readonly<Record<JudgmentScope, string>> = {
  application: "الطلب",
  household: "الأسرة",
  person: "فرد",
  item: "بند",
};
export const TASK_OUTCOME_LABELS_AR: Readonly<Record<TaskOutcome, string>> = {
  done: "نُفذت",
  not_possible: "تعذّر تنفيذها",
  not_needed: "لم تعد لازمة",
};
export const CASE_TASK_TYPE_LABELS_AR: Readonly<Record<CaseTaskType, string>> = {
  evidence_request: "طلب دليل",
  verify_fact: "تحقق من حقيقة",
  human_judgment: "حكم بشري",
  follow_up: "متابعة",
  committee_brief: "مذكرة لجنة",
  negotiation: "تفاوض",
  lower_quote: "طلب عرض أقل",
  escalation: "تصعيد لمسؤول السياسة",
  reverification: "إعادة تحقق",
};
export const FACT_SOURCE_KIND_LABELS_AR: Readonly<Record<FactSourceKind, string>> = {
  official_source: "مصدر رسمي",
  document: "مستند",
  declaration: "إقرار",
};
// ── تسميات تستعملها صفحات متعددة (ConditionsBuilder وJudgmentCard وAppealsQueue وAppealApplication): مصدر واحد هنا بدل نسخ محلية. ──
/** نوع تقييم الشرط في منشئ الشروط؛ يعيد ConditionsBuilder.tsx تصديره. */
export const EVALUATION_KIND_LABELS_AR: Readonly<Record<ConditionEvaluationKind, string>> = {
  fact_boolean: "يقرؤه النظام من بيانات الطلب (نعم أو لا)",
  date_compare: "يحسبه النظام من تاريخين (مدة بالسنوات)",
  human_judgment: "يحكم فيه الباحث بمبرر مكتوب",
};
/** ناتج نمط الشروط والضوابط (conditionsSummary.patternResult). لا «مستوفٍ» فيه: النمط لا يقبل آليًا، والقرار للجنة. */
// الكلمات نفسها في EVALUATION_OUTCOME_LABELS_AR (المسرد المعتمد)، فلا يرى الباحث اسمين لنتيجة واحدة.
export const CONDITIONS_PATTERN_RESULT_LABELS_AR: Readonly<
  Record<ConditionsPatternResult, string>
> = { ineligible: "غير مستوفٍ", incomplete: "غير مكتمل", needs_review: "يحتاج دراسة" };
/** تبويبات طابور الاعتراضات (appeals.queue status): «مفصول فيه» يجمع المقبول والمرفوض. */
export const APPEAL_QUEUE_TAB_LABELS_AR: Readonly<
  Record<"received" | "under_review" | "resolved", string>
> = {
  received: APPEAL_STATUS_LABELS_AR.received,
  under_review: APPEAL_STATUS_LABELS_AR.under_review,
  resolved: "مفصول فيه",
};
/** أنواع المستندات المرفقة (الطلب والاعتراض وإعادة التقديم)؛ تستعملها AppealsQueue وAppealApplication (DOCUMENT_TYPE_LABELS). */
export const DOCUMENT_TYPE_LABELS_AR: Readonly<Record<string, string>> = {
  identity: "الهوية",
  family_record: "سجل الأسرة",
  rent_contract: "عقد الإيجار",
  bank_statement: "كشف الحساب",
  salary_certificate: "تعريف الراتب",
  marriage_contract: "عقد الزواج",
  emergency_evidence: "إثبات الحالة الطارئة",
  proxy_authorization: "مستند إثبات الصفة",
  dependency_deed: "صك الإعالة",
  medical_report: "التقرير الطبي",
  debt_statement: "كشف المديونية",
  price_quote: "عرض السعر",
  other: "مرفق إضافي",
};
/**
 * نتيجة القرار النهائي (applicationDecisions.result)، بتسمية واحدة لكل الشاشات وسلسلة التتبع: الطلب للموظفين، وجولة اللجنة،
 * وطابور الاعتراضات، وserver/domain/traceChain.ts. وكانت لكل منها نسخة متباعدة.
 */
export const DECISION_RESULT_LABELS_AR: Readonly<Record<DecisionResult, string>> = {
  approved: "اعتماد",
  exception_approved: "اعتماد استثنائي",
  rejected: "رفض",
  ineligible: "عدم الأهلية",
  more_information: "طلب معلومات",
};
/**
 * الأحداث التي ليست مخرج بطاقة (لا labelAr لها في transitions.ts): judgment_recorded (casework.recordJudgment)
 * وescalation_answered (casework.answerEscalation). للموظفين في سجل الأحداث؛ والمفتاحان مميزان فيُستبدلان في arabicSafeText.
 */
export const JUDGMENT_EVENT_LABELS_AR = {
  judgment_recorded: "تسجيل حكم بشري",
  escalation_answered: "إجابة تصعيد حكم من مسؤول السياسة",
} as const satisfies Readonly<Record<string, string>>;

// ── الأسرة والبنود والمطالبات والمبالغ وحالة الأتمتة. للموظفين وحدهم؛ المتقدم لا يرى شيئًا منها. ──
export const HOUSEHOLD_RELATION_LABELS_AR: Readonly<Record<HouseholdRelation, string>> = {
  head: "رب الأسرة",
  spouse: "الزوج أو الزوجة",
  child: "ابن أو ابنة",
  parent: "أحد الوالدين",
  sibling: "أخ أو أخت",
  other: "أخرى",
};
/** الحالة الصحية للفرد: للباحث وحده، واللجنة ترى الأعداد الثلاثة فقط. */
export const HEALTH_CONDITION_LABELS_AR: Readonly<Record<HealthCondition, string>> = {
  healthy: "سليم",
  chronic: "مرض مزمن",
  disabled: "إعاقة",
  unknown: "غير معروف",
};
export const ITEM_TYPE_LABELS_AR: Readonly<Record<ItemType, string>> = {
  debt: "دين",
  renovation: "ترميم",
  furniture: "أثاث",
  appliance: "جهاز منزلي",
  medical_service: "خدمة علاجية",
  incident_loss: "خسارة حادث",
  other: "أخرى",
};
export const ITEM_DECISION_LABELS_AR: Readonly<Record<ItemDecision, string>> = {
  pending: "بانتظار القرار",
  approved: "معتمد",
  rejected: "مرفوض",
  deferred: "مؤجل",
};
export const COMMITMENT_STATUS_LABELS_AR: Readonly<Record<CommitmentStatus, string>> = {
  pending_approval: "محتسب بانتظار الاعتماد",
  approved: "محتسب معتمد",
  released: "محرَّر",
};
export const CLAIM_KIND_LABELS_AR: Readonly<Record<ClaimKind, string>> = {
  invoice: "فاتورة",
  quote: "عرض سعر",
  contract: "عقد",
};
export const CLAIM_LINK_STATUS_LABELS_AR: Readonly<Record<ClaimLinkStatus, string>> = {
  flagged: "مطابقة تحتاج مراجعة",
  confirmed_duplicate: "تكرار مؤكد",
  dismissed: "ليست تكرارًا",
};
export const RENT_CLASSIFICATION_LABELS_AR: Readonly<Record<RentClassification, string>> = {
  full: "كامل الإيجار",
  half: "نصف الإيجار",
  not_eligible: "لا يستحق",
};
/** AmountOutOfDomain في server/rules/v2/evaluate.ts. undefined_in_version بعبارة النظام المعتمدة نفسها. */
export const AMOUNT_OUT_OF_DOMAIN_LABELS_AR: Readonly<
  Record<"undefined_in_version" | "estimate_unapproved" | "committee_determined", string>
> = {
  undefined_in_version: "قاعدة مالية غير محددة ضمن هذا الإصدار",
  estimate_unapproved: "تقديري غير معتمد",
  committee_determined: "تقرره اللجنة بمبرر",
};
/** عنوان قسم جدول الإيجار، وتسمية صف الوفر. */
export const RENT_TABLES_HEADING_AR = "احتياج الأسرة ووفر الإيجار";
export const RENT_SAVING_ROW_LABEL_AR = "الوفر الشهري، وليس مبلغ إعانة";
export const APPROVAL_TIER_LABELS_AR: Readonly<Record<AmountApprovalTier, string>> = {
  standard: "اعتماد عادي",
  higher: "اعتماد أعلى",
};
export const BENEFIT_RULE_TYPE_LABELS_AR: Readonly<Record<BenefitRuleType, string>> = {
  fixed: "مبلغ ثابت",
  percentage: "نسبة من قيمة موثقة",
  caseworker_proposal: "اقتراح يدوي من الدارس",
  table_lookup: "مبلغ من الجدول",
  classification_conditional: "تصنيف مشروط",
  committee_amount_within_cap: "مبلغ تقرره اللجنة ضمن السقف",
  gap_after_insurance: "الفارق بعد التأمين",
};
export const BENEFIT_RECIPIENT_LABELS_AR: Readonly<Record<BenefitRecipientType, string>> = {
  applicant: "مقدم الطلب",
  landlord: "المؤجر",
  service_provider: "مزود الخدمة",
  committee_designated: "جهة تحددها اللجنة",
  creditor: "الدائن",
};
export const BENEFIT_PERIOD_LABELS_AR: Readonly<Record<BenefitPeriod, string>> = {
  monthly: "شهري",
  annual: "سنوي",
  one_time: "مرة واحدة",
};
/** نمط تنفيذ مصدر السياسة (policy_sources.executionMode): وصفي يُعرض في المحرر والمقارنة والتتبع، ولا يقرؤه المحرك. */
export const SOURCE_EXECUTION_MODE_LABELS_AR: Readonly<
  Record<"automatic" | "after_verification" | "human_judgment" | "committee" | "approval", string>
> = {
  automatic: "آلي بالكامل",
  after_verification: "آلي بعد التحقق",
  human_judgment: "حكم دارس الحالة",
  committee: "لجنة",
  approval: "اعتماد صاحب الصلاحية",
};
/** ترتيب حساب «النصف» مع السقف في قاعدة الإيجار. */
export const HALF_ORDER_LABELS_AR: Readonly<Record<HalfOrder, string>> = {
  half_of_min: "النصف من الأقل بين العقد والسقف",
  min_of_half: "الأقل بين نصف العقد والسقف",
};
/** المفهوم المضروب في مبلغ النفقة: المعالون (عنوان الجدول) أو الأولاد (قاعدة المصدر). */
export const MULTIPLIER_CONCEPT_LABELS_AR: Readonly<Record<MultiplierConcept, string>> = {
  dependents: "عدد المعالين (عنوان الجدول)",
  children: "عدد الأولاد (قاعدة المصدر)",
};
export const AUTOMATION_STATUS_LABELS_AR: Readonly<Record<AutomationStatus, string>> = {
  automated: "مؤتمت",
  partial: "مؤتمت جزئيًا",
  human_study: "دراسة بشرية",
};
export const AUTOMATION_PART_LABELS_AR: Readonly<Record<AutomationPart, string>> = {
  eligibility: "الأهلية",
  classification: "التصنيف",
  amount: "المبلغ",
};
/** أحداث الدراسة والقرار في البنود. ليست مخرج بطاقة، والمفاتيح مميزة فتُستبدل في arabicSafeText. */
export const CASE_EVENT_LABELS_AR = {
  household_linked: "ربط الطلب بأسرة",
  household_member_upserted: "تسجيل فرد في الأسرة أو تعديله",
  household_member_ended: "إنهاء عضوية فرد في الأسرة",
  item_upserted: "تسجيل بند أو تعديله",
  item_removed: "إزالة بند",
  claim_registered: "تسجيل مرجع فاتورة",
  claim_reviewed: "مراجعة مطابقة فاتورة",
  items_decided: "قرار اللجنة في البنود",
  case_declarations_adopted: "تبنّي إقرارات المتقدم حقائق",
} as const satisfies Readonly<Record<string, string>>;
/** ملاحظة على مبلغ النفقة الجدولي في نسخة لا تعلن حدًا أدنى (minimumAmount). بلا رقم: الحد يختلف من جهة إلى أخرى. */
export const MINIMUM_PENDING_NOTE =
  "لا تحدد هذه النسخة من المعيار أقل مبلغ للنفقة. حدّده في إعدادات المبلغ، ليُعرف متى لا تستحق الأسرة النفقة.";
/** AmountNoteCode في server/rules/v2/evaluate.ts: النص من هنا، ولا يُخزَّن نص في التقييم. */
export const AMOUNT_NOTE_LABELS_AR: Readonly<
  Record<
    | "nafaqa-minimum-amount"
    | "nafaqa-multiplier"
    | "dependents_mismatch"
    | "income-government-support"
    | "no_household_snapshot"
    | "nafaqa_below_minimum",
    string
  >
> = {
  "nafaqa-minimum-amount": MINIMUM_PENDING_NOTE,
  // حُسم (المعالون كلهم، server/domain/decisionRegister.ts)، فلا «بانتظار قرار».
  "nafaqa-multiplier": "يُحسب المبلغ بعدد المعالين كلهم، لا بعدد الأولاد وحدهم.",
  dependents_mismatch: "عدد المعالين المعتمد يختلف عن لقطة الأسرة؛ المبلغ محسوب بالعدد المعتمد.",
  "income-government-support": "يُحسب الدعم الحكومي المنتظم ضمن الدخل وفق القرار المعتمد.",
  no_household_snapshot: "لا لقطة أسرة للمقارنة بين عدد الأولاد وعدد المعالين.",
  // الحد الأدنى محسوم: النتيجة عدم استحقاق لا انتظار قرار.
  nafaqa_below_minimum:
    "مبلغ النفقة حسب الجدول دون أقل مبلغ للنفقة في المعيار: لا تستحق الأسرة النفقة، ولا يُرفع المبلغ إلى الحد، ولا يُعرض الطلب على اللجنة. يسجّل الرئيس قرار عدم العرض بهذا السبب.",
};
/** طلب آخر للأسرة نفسها يظهر للباحث بهذه العبارة ورقم مرجعه فقط. */
export const HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR = "يوجد طلب آخر للأسرة نفسها";
/** المطالبة المكررة ربط وتنبيه فقط. */
export const CLAIM_DUPLICATE_NOTICE_AR =
  "هذه الفاتورة مسجلة في طلب آخر. هذا ربط وتنبيه فقط، بلا خصم ولا حظر.";
/** نص التوضيح المعتمد تحت حقل الدخل، للعرض وحده. */
export const GOVERNMENT_SUPPORT_HELP_AR =
  "اكتب مجموع دخلك الشهري المنتظم، ومنه الدعم الحكومي المنتظم مثل الضمان الاجتماعي. لا تحسب الدعم الذي تقدمه هذه الجهة نفسها.";

/** قيم المحاور التي ليست مفتاحًا في قائمة الاستبدال القديمة، فتُضاف إليها حتى لا يظهر النص الاحتياطي بدلها. */
const axisFallbackLabels: Record<string, string> = Object.fromEntries(
  AXIS_KEYS.flatMap(axis =>
    Object.entries(AXIS_LABELS_AR[axis] as Record<string, string>).map(([value, label]) => [
      value,
      label.replace(" (لاحقًا)", ""),
    ])
  )
);

const internalLabels: Record<string, string> = {
  ...axisFallbackLabels,
  ...caseworkStatusLabel,
  draft: "مسودة",
  submitted: "تم التقديم",
  awaiting_documents: "بانتظار المستندات",
  under_review: "قيد الدراسة",
  ready_for_committee: "جاهز للجنة",
  committee_voting: "قيد التصويت",
  approved: "معتمد",
  ineligible: "غير مستوفٍ",
  exception_review: "استثناء مسبب",
  closed: "مغلق",
  declared_value: "قيمة مصرح بها",
  derived: "قيمة مشتقة تلقائيًا",
  human_judgment: "حكم بشري موثق",
  verify_fact: "تحقق من حقيقة",
  evidence_request: "طلب دليل",
  follow_up: "متابعة",
  committee_brief: "مذكرة لجنة",
  normal: "عادية",
  high: "عالية",
  healthy: "لا مانع صحي ظاهر",
  rent: "بالإيجار",
  owned: "سكن مملوك",
  // مفاتيح مميزة فقط (لا كلمات قصيرة شائعة مثل open أو member)، لأن arabicSafeText يستبدل النص الخام تمامًا.
  unanimous: ROUND_RESULT_LABELS_AR.unanimous,
  majority: ROUND_RESULT_LABELS_AR.majority,
  minority: ROUND_RESULT_LABELS_AR.minority,
  quorum_not_met: ROUND_RESULT_LABELS_AR.quorum_not_met,
  no_eligible_voters: ROUND_RESULT_LABELS_AR.no_eligible_voters,
  unanimity_undetermined: ROUND_RESULT_LABELS_AR.unanimity_undetermined,
  decision_ready: ROUND_OUTCOME_LABELS_AR.decision_ready,
  returned_to_research: ROUND_OUTCOME_LABELS_AR.returned_to_research,
  exception_approval: DELEGATION_SCOPE_LABELS_AR.exception_approval,
  legacy_active_pointer: VERSION_SELECTION_RULE_LABELS_AR.legacy_active_pointer,
  continue_on_version: EXISTING_FILES_DISPOSITION_LABELS_AR.continue_on_version,
  reassess_on_successor: EXISTING_FILES_DISPOSITION_LABELS_AR.reassess_on_successor,
  invalidated: BENEFIT_PROPOSAL_STATUS_LABELS_AR.invalidated,
  // مفاتيح مميزة فقط (لا true وfalse وall وany وstaff وmanual)، لأن arabicSafeText يستبدل النص الخام تمامًا.
  data_correction: APPEAL_TYPE_LABELS_AR.data_correction,
  rule_application: APPEAL_TYPE_LABELS_AR.rule_application,
  exception_request: APPEAL_TYPE_LABELS_AR.exception_request,
  entitlement_ended: GRANT_SUSPENSION_REASON_LABELS_AR.entitlement_ended,
  non_binding: STRENGTH_LABELS_AR.non_binding,
  if_possible: STRENGTH_LABELS_AR.if_possible,
  not_satisfied_non_blocking: GROUP_RESULT_LABELS_AR.not_satisfied_non_blocking,
  hijri_umm_al_qura: CALENDAR_LABELS_AR.hijri_umm_al_qura,
  lower_quote: CASE_TASK_TYPE_LABELS_AR.lower_quote,
  negotiation: CASE_TASK_TYPE_LABELS_AR.negotiation,
  reverification: CASE_TASK_TYPE_LABELS_AR.reverification,
  unverifiable: TRUTH_LABELS_AR.unverifiable,
  official_source: FACT_SOURCE_KIND_LABELS_AR.official_source,
  not_possible: TASK_OUTCOME_LABELS_AR.not_possible,
  judgment_recorded: JUDGMENT_EVENT_LABELS_AR.judgment_recorded,
  escalation_answered: JUDGMENT_EVENT_LABELS_AR.escalation_answered,
  // مفاتيح أحداث الأسرة والبنود والمطالبات، وكلها مميزة.
  ...CASE_EVENT_LABELS_AR,
};

export function arabicSystemLabel(value: string, fallback = "حالة تحتاج مراجعة") {
  return internalLabels[value] ?? fallback;
}

/**
 * للنصوص النظامية والرموز وحدها (أسماء المفاهيم، وقيم الحقائق، ومفاتيح الأحداث): تستبدل المفاتيح الداخلية بتسمياتها، وتعيد البديل للنص كله
 * إن بقي فيه حرف لاتيني. لا تمرَّر بها نصوص كتبها شخص (نص الاعتراض، وسبب القرار، وتوصية الباحث، ومرجع التفويض) في شاشة موظف:
 * «SAR» أو اسم محفظة رقمية أو آيبان يُخفي النص كله عمّن يفصل فيه. النص المكتوب يُعرض كما هو (React يهرّبه)، والبديل للفارغ وحده.
 * والنص الموجّه للمتقدم يُحرس بـ safeReason (shared/workflow/applicantStatus.ts) قبل الإرسال لا بعده.
 */
/**
 * نص كتبه إنسان (نص الاعتراض، وأسباب القرار والفصل، وتوصية الباحث، ومرجع التفويض، وتوضيح صفة المدخل، واسم المرفق) يُعرض للموظف كما
 * كُتب، وReact يهرّبه. البديل للنص الفارغ وحده. لا يُستعمل لنص نظامي فيه رموز داخلية (ذلك arabicSafeText).
 */
export function authoredText(value: string | null | undefined, fallback: string): string {
  return value && value.trim() ? value : fallback;
}

/**
 * أنواع الأدلة التي يكتبها النظام برمز: دليل يطلبه أثر في السياسة (T12)، وبديل تحقق طلبه الباحث بعد محاولة متعذرة. غيرها نوع
 * كتبه الباحث بنفسه («تعريف راتب») فيُعرض كما كُتب. ومرجع الدليل النظامي (مفتاح الأثر) رمز داخلي لا يُعرض.
 */
export const EVIDENCE_SYSTEM_TYPE_LABELS_AR: Readonly<Record<string, string>> = Object.freeze({
  policy_effect: "دليل يطلبه أثر في السياسة",
  verification_alternative: "بديل تحقق مطلوب",
});

/** يُسقط ما بين «» إن حوى حرفًا لاتينيًا (اسم ملف غالبًا)، فتبقى بقية رسالة الخادم العربية قابلة للعرض. */
export function withoutQuotedLatin(value: string) {
  return value.replace(/\s*«[^»]*[A-Za-z_][^»]*»/g, "");
}

export function arabicSafeText(value: string | null | undefined, fallback = "تفصيل مسجل") {
  if (!value) return fallback;
  let normalized = value;
  for (const [raw, label] of Object.entries(internalLabels).sort(
    ([left], [right]) => right.length - left.length
  )) {
    normalized = normalized.split(raw).join(label);
  }
  normalized = normalized.replace(/«[^»]*[A-Za-z_][^»]*»/g, "«مرفق مسجل»");
  return /[A-Za-z_]/.test(normalized) ? fallback : normalized;
}

export function arabicReferenceLabel(value: string | null | undefined) {
  return value ? "مرجع طلب مسجل" : "";
}

/** التعادل لا يُحوَّل إلى أغلبية أو أقلية؛ يُعاد العرض، أو يرجّح الرئيس إن نصت لائحة الجهة (يُفعَّل مع أدوار اللجنة). */
export const tieVotePolicyMessage =
  "تعادلت الأصوات (أصوات الاعتماد تساوي نصف الأعضاء تمامًا)، فلا يستنتج منه أغلبية ولا أقلية ولا يُثبَّت القرار بهذا التصويت. وفق القرار المعتمد: يُعاد عرض الحالة على اللجنة في جلسة لاحقة، أو يُرجَّح صوت رئيس اللجنة إن نصت على ذلك لائحة الجهة.";
