/**
 * قيم الإصدارات والقواعد v2 المشتركة (الهجرة 0019_policy_versioning_rules_v2). يستوردها
 * drizzle/schema.ts لأعمدة enum، ومحرك القواعد واختيار النسخة والمدقق، ومعالج النشر، وبقية المسارات للأنواع.
 */

/** قاعدة اختيار النسخة على مستوى المنتج (support_type_version_rules.rule). decided_at غير معروضة عمدًا. */
export const VERSION_SELECTION_RULES = ["submitted_at", "completed_at"] as const;
export type VersionSelectionRule = (typeof VERSION_SELECTION_RULES)[number];
/** القاعدة المستعملة فعلًا للطلب (support_applications.versionSelectionRule). legacy_active_pointer لتعبئة 0019 وللطلبات السابقة لاختيار النسخة بالقاعدة. */
export const VERSION_SELECTION_RULES_USED = [
  "submitted_at",
  "completed_at",
  "legacy_active_pointer",
] as const;
export type VersionSelectionRuleUsed = (typeof VERSION_SELECTION_RULES_USED)[number];
/** القاعدة الافتراضية لمنتج بلا صف في support_type_version_rules (المعتمد: المرجع تاريخ التقديم). */
export const DEFAULT_VERSION_SELECTION_RULE: VersionSelectionRule = "submitted_at";

/** ما يُثبَّت على الطلب مع التقييم (insertEvaluation.versionPin). pinnedAt = null: مؤقت حتى الاكتمال (completed_at). */
export type VersionPin = {
  rule: VersionSelectionRuleUsed;
  referenceDate: Date;
  pinnedAt: Date | null;
};

/** مصير الملفات القائمة عند وقف القبول. */
export const EXISTING_FILES_DISPOSITIONS = [
  "continue_on_version",
  "reassess_on_successor",
] as const;
export type ExistingFilesDisposition = (typeof EXISTING_FILES_DISPOSITIONS)[number];
/**
 * «تُعاد دراسة الطلبات القائمة على النسخة التالية» هي الافتراضي وهي مطبّقة فعلًا: الطلب الذي لم يصدر فيه قرار نهائي على
 * نسخة أُوقف قبولها ينتظر النسخة التالية السارية من البرنامج نفسه ثم ينتقل إليها (server/workflow/versionMove.ts).
 */
export const DEFAULT_EXISTING_FILES_DISPOSITION: ExistingFilesDisposition = "reassess_on_successor";
/** مصير الملفات القائمة لنسخة موقوف قبولها: المحفوظ، وإلا الافتراضي. لنسخة غير موقوفة لا معنى له (null). */
export function effectiveDisposition(version: {
  intakeSuspendedAt?: Date | null;
  existingFilesDisposition?: string | null;
}): ExistingFilesDisposition | null {
  if (!version.intakeSuspendedAt) return null;
  return (EXISTING_FILES_DISPOSITIONS as readonly string[]).includes(
    version.existingFilesDisposition ?? ""
  )
    ? (version.existingFilesDisposition as ExistingFilesDisposition)
    : DEFAULT_EXISTING_FILES_DISPOSITION;
}

/** عدد الطلبات بعبارة عربية سليمة (رسائل الإيقاف والنشر): «طلب واحد» و«طلبان» و«3 طلبات» و«11 طلبًا». */
export function applicationsCountAr(count: number): string {
  if (count === 1) return "طلب واحد";
  if (count === 2) return "طلبان";
  if (count >= 3 && count <= 10) return `${count} طلبات`;
  return `${count} طلبًا`;
}

/** اصطلاح الحدود: v1 تعني legacy_closed دائمًا، وv2 نصف مفتوح. */
export const BOUNDARY_CONVENTIONS = ["legacy_closed", "lower_inclusive_upper_exclusive"] as const;
export type BoundaryConvention = (typeof BOUNDARY_CONVENTIONS)[number];

/** أنماط التقييم في RuleSchemaV2.assessmentPattern. */
export const ASSESSMENT_PATTERNS = [
  "score_threshold",
  "conditions_controls_committee",
  "eligibility_table",
  "items_partial",
] as const;
export type AssessmentPattern = (typeof ASSESSMENT_PATTERNS)[number];

/** مصدر الحقيقة لترتيب الأولوية: رسمي ثم مستند ثم إقرار. */
export const FACT_SOURCE_KINDS = ["official_source", "document", "declaration"] as const;
export type FactSourceKind = (typeof FACT_SOURCE_KINDS)[number];
export const FACT_CHANGE_KINDS = ["changed_fact", "correction"] as const;
export type FactChangeKind = (typeof FACT_CHANGE_KINDS)[number];

/** قوة المهمة والشرط. */
export const STRENGTHS = [
  "mandatory",
  "non_binding",
  "preferred",
  "if_possible",
  "permissive",
  "unspecified",
] as const;
export type Strength = (typeof STRENGTHS)[number];
export const TASK_OUTCOMES = ["done", "not_possible", "not_needed"] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];
/** سبب تعذر تنفيذ المهمة (not_possible) بحد أدنى من الأحرف؛ يفحصه الخادم (casework.updateTask) والواجهة معًا. */
export const NOT_POSSIBLE_REASON_MIN = 10;
/** أنواع مهام الدراسة: القائمة الخمسة ثم إضافات 0019. */
export const CASE_TASK_TYPES = [
  "evidence_request",
  "verify_fact",
  "human_judgment",
  "follow_up",
  "committee_brief",
  "negotiation",
  "lower_quote",
  "escalation",
  "reverification",
] as const;
export type CaseTaskType = (typeof CASE_TASK_TYPES)[number];

/** الأحكام البشرية (human_judgments). */
export const JUDGMENT_SCOPES = ["application", "household", "person", "item"] as const;
export type JudgmentScope = (typeof JUDGMENT_SCOPES)[number];
export const JUDGMENT_RESULTS = ["satisfied", "not_satisfied", "partial", "unknown"] as const;
export type JudgmentResult = (typeof JUDGMENT_RESULTS)[number];

/** أنواع القاموس: القائمان ثم إضافات 0019. */
export const FIELD_DEFINITION_KINDS = [
  "numeric_band",
  "select",
  "condition",
  "control",
  "date_compare",
  "multi_select",
  "human_judgment",
  "derived",
] as const;
export type FieldDefinitionKind = (typeof FIELD_DEFINITION_KINDS)[number];
export const FIELD_SUBJECTS = ["application", "household", "person", "item"] as const;
export type FieldSubject = (typeof FIELD_SUBJECTS)[number];

/** المدقق الثلاثي: error يمنع النشر، وdecision_required لا يمنعه إن أُعلن ووُجد رمزه، وwarning قابل للتفسير. */
export const POLICY_FINDING_SEVERITIES = ["error", "decision_required", "warning"] as const;
export type PolicyFindingSeverity = (typeof POLICY_FINDING_SEVERITIES)[number];
/** مرحلة الحجب. save = يمنع حفظ المسودة والنشر معًا (الافتراضي)، publish = حالة غير مكتملة بطبيعة البناء تُحفظ في المسودة ويمنعها النشر وحده. */
export const POLICY_FINDING_STAGES = ["save", "publish"] as const;
export type PolicyFindingStage = (typeof POLICY_FINDING_STAGES)[number];
/** خطوة المعالج التي يُركَّز عليها الإصلاح. */
export const POLICY_FINDING_STEPS = [
  "program",
  "questions",
  "decision",
  "amount",
  "documents",
  "review",
] as const;
export type PolicyFindingStep = (typeof POLICY_FINDING_STEPS)[number];
export type PolicyFinding = {
  severity: PolicyFindingSeverity;
  code: string;
  messageAr: string;
  path: string;
  decisionCode?: string;
  stage?: PolicyFindingStage;
  step?: PolicyFindingStep;
};
/** هل يمنع هذا الاكتشاف حفظ المسودة؟ خطأ بمرحلة save فقط (الغائب = save). */
export const findingBlocksDraftSave = (finding: PolicyFinding): boolean =>
  finding.severity === "error" && finding.stage !== "publish";
/** يمنع النشر؟ أي error، أو decision_required بلا إعلان في pendingDecisions أو بلا رمز في السجل (يقرره المدقق ويضعه error). */
export const findingsBlockPublish = (findings: readonly PolicyFinding[]): boolean =>
  findings.some(finding => finding.severity === "error");

/** سماحية «لا نشر بأثر رجعي» (criteria.publish): يُرفض effectiveFrom < now − 5 دقائق. */
export const PUBLISH_BACKDATE_TOLERANCE_MS = 5 * 60 * 1000;
