/**
 * إعدادات سير العمل في نسخة السياسة (criteria_policy_versions.workflowSchema).
 * القيمة NULL للنسخ القائمة تعني «الافتراضيات الآمنة» أدناه، لا الافتراضيات المعتمدة لمنتج بعينه.
 * قاعدة اختيار النسخة ليست هنا: هي على مستوى المنتج في support_type_version_rules (0019).
 */
import { DEFAULT_VOTE_POLICY, type VotePolicy } from "./votePolicy";

export type PresentationGateConfig =
  { mode: "none" } | { mode: "score_reachable"; maxVoteScore: number; finalThreshold: number };

export type WorkflowConfig = {
  completion: {
    windowDays: number;
    reminderDaysBeforeDue: [number, number];
    researcherMayExtend: boolean;
    resumeWindowDays: number | null;
  };
  appeal: { windowDays: number; clockStart: "decision_notification_sent" };
  entitlement: { months: number | null; reverificationLeadDays: number | null };
  presentationGate: PresentationGateConfig;
  voting: VotePolicy;
  /** تعريف «الفرق الجوهري» بند غير محسوم في سجل القرارات؛ الأشد: كل فرق جوهري. allowChairConfirmMinor لا يُفعَّل قبل الحسم. */
  materialChange: {
    amount: true;
    recipient: true;
    factorResult: true;
    outcome: true;
    packageEvidenceState: true;
    allowChairConfirmMinor: boolean;
  };
  /** incomeDocMaxAgeDays = null يعني لا فحص (النسخ القائمة). */
  evidence: {
    incomeDocMaxAgeDays: number | null;
    identityValidAt: "decision_date" | null;
    sourcePriority: ["official_source", "document", "declaration"];
  };
  /** قائمة سماح لأنواع المرفقات التي تُفتح للجنة؛ الافتراضي الآمن []. */
  committeeViewableDocumentTypes: string[];
};

/** مفاتيح مدد المهل التي تشير إليها البطاقات (TransitionCard.deadline.windowConfigKey). */
export type WorkflowWindowKey = "completion.windowDays" | "appeal.windowDays";

/** الافتراضيات الآمنة عند workflowSchema = NULL. */
export const SAFE_DEFAULT_WORKFLOW_CONFIG: Readonly<WorkflowConfig> = Object.freeze({
  completion: {
    windowDays: 30,
    reminderDaysBeforeDue: [7, 1],
    researcherMayExtend: false,
    resumeWindowDays: null,
  },
  appeal: { windowDays: 30, clockStart: "decision_notification_sent" },
  entitlement: { months: null, reverificationLeadDays: null },
  presentationGate: { mode: "none" },
  voting: DEFAULT_VOTE_POLICY,
  materialChange: {
    amount: true,
    recipient: true,
    factorResult: true,
    outcome: true,
    packageEvidenceState: true,
    allowChairConfirmMinor: false,
  },
  evidence: {
    incomeDocMaxAgeDays: null,
    identityValidAt: null,
    sourcePriority: ["official_source", "document", "declaration"],
  },
  committeeViewableDocumentTypes: [],
}) as WorkflowConfig;

/**
 * الافتراضيات المشتركة لقوالب v2 الجديدة: ما لا يختلف بين المنتجات. صلاحية مستند الدخل 90 يومًا
 * والهوية سارية يوم القرار، والمدة بلا قيمة ولا مهلة مسبقة إلى أن يضبطها مسؤول السياسة في القالب.
 * ما يخص منتجًا (12 شهرًا للنفقة، وبوابة العرض، ونقاط التصويت) في قالبه نفسه (policyTemplateWorkflowsV2 في server/rulesEngine.ts،
 * وقوالب في shared/fixtures/programs/conditionPrograms.ts) لا في تفرّع بالكود. النسخ القائمة (NULL) تبقى بالآمنة.
 */
export const V2_TEMPLATE_WORKFLOW_DEFAULTS = Object.freeze({
  evidence: Object.freeze({ incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" as const }),
  entitlement: Object.freeze({ months: null, reverificationLeadDays: null }),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * workflowSchema مسودة جديدة (المسار الوحيد الذي تصل به الافتراضيات إلى التشغيل): criteria.createDraft يمرر ما أرسله المحرر، فإن كانت
 * المسودة v2 (ruleSchema.schemaVersion = 2) أخذ كل مفتاح غائب من evidence وentitlement قيمته من V2_TEMPLATE_WORKFLOW_DEFAULTS (90 يومًا
 * والهوية يوم القرار)، وما أرسله صراحة يبقى كما هو (ومنه evidence.incomeDocMaxAgeDays = null صريحًا = لا فحص). مرة واحدة عند الإنشاء:
 * updateDraft لا يعيد الملء، والنسخ القائمة والمنشورة لا تتغير، وv1 كما كانت. المدة (12 شهرًا للنفقة) لا تُخمَّن من المنتج: تأتي من
 * workflowSchema القالب (policyTemplateWorkflowsV2 وconditionPrograms.ts) أو يضبطها مسؤول السياسة في المحرر.
 */
export function withV2DraftWorkflowDefaults(ruleSchema: unknown, workflowSchema: unknown): unknown {
  if (!isRecord(ruleSchema) || ruleSchema.schemaVersion !== 2) return workflowSchema ?? null;
  const base = isRecord(workflowSchema) ? workflowSchema : {};
  return {
    ...base,
    evidence: isRecord(base.evidence)
      ? base.evidence
      : { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence },
    entitlement: isRecord(base.entitlement)
      ? base.entitlement
      : { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.entitlement },
  };
}
const nonNegativeInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/**
 * أخطاء workflowSchema التي يرفضها المدقق: تذكير أول ≥ المهلة، أو تذكير ثانٍ ≥ الأول، أو قيمة سالبة.
 * تعيد رسائل عربية؛ المصفوفة الفارغة تعني صالحًا. NULL صالح دائمًا (الافتراضيات الآمنة).
 */
export function workflowConfigIssues(schema: unknown): string[] {
  if (schema === null || schema === undefined) return [];
  if (!isRecord(schema)) return ["إعدادات سير العمل يجب أن تكون كائنًا."];
  const issues: string[] = [];
  const completion = schema.completion;
  if (completion !== undefined) {
    if (!isRecord(completion)) issues.push("إعدادات الاستكمال غير صالحة.");
    else {
      const windowDays =
        completion.windowDays ?? SAFE_DEFAULT_WORKFLOW_CONFIG.completion.windowDays;
      const reminders =
        completion.reminderDaysBeforeDue ??
        SAFE_DEFAULT_WORKFLOW_CONFIG.completion.reminderDaysBeforeDue;
      if (!nonNegativeInt(windowDays) || windowDays < 1)
        issues.push("مهلة الاستكمال عدد أيام صحيح موجب.");
      if (!Array.isArray(reminders) || reminders.length !== 2 || !reminders.every(nonNegativeInt))
        issues.push("موعدا التذكيرين عددان صحيحان غير سالبين.");
      else if (nonNegativeInt(windowDays)) {
        if (reminders[0] >= windowDays)
          issues.push(
            "التذكير الأول يجب أن يقع بعد بدء المهلة: أيامه قبل الانتهاء أقل من مدة المهلة."
          );
        if (reminders[1] >= reminders[0])
          issues.push(
            "التذكير الثاني يجب أن يأتي بعد الأول: أيامه قبل الانتهاء أقل من أيام الأول."
          );
      }
      if (
        completion.resumeWindowDays !== undefined &&
        completion.resumeWindowDays !== null &&
        !nonNegativeInt(completion.resumeWindowDays)
      )
        issues.push("مدة الاستئناف عدد أيام صحيح غير سالب أو بلا حد.");
    }
  }
  const appeal = schema.appeal;
  if (
    appeal !== undefined &&
    (!isRecord(appeal) ||
      (appeal.windowDays !== undefined &&
        (!nonNegativeInt(appeal.windowDays) || appeal.windowDays < 1)))
  )
    issues.push("مهلة الاعتراض عدد أيام صحيح موجب.");
  // المدة والمهلة المسبقة تُرفضان هنا لا في مسار الحفظ وحده، فلا يتجاهل entitlementPeriodFor قيمة غير صالحة بصمت.
  const entitlement = schema.entitlement;
  if (entitlement !== undefined) {
    if (!isRecord(entitlement)) issues.push("إعدادات الاستحقاق غير صالحة.");
    else {
      if (
        entitlement.months !== undefined &&
        entitlement.months !== null &&
        (!nonNegativeInt(entitlement.months) || entitlement.months < 1)
      )
        issues.push("مدة الاستحقاق عدد أشهر صحيح موجب، أو فارغة بلا مدة.");
      if (
        entitlement.reverificationLeadDays !== undefined &&
        entitlement.reverificationLeadDays !== null &&
        !nonNegativeInt(entitlement.reverificationLeadDays)
      )
        issues.push("مهلة إعادة التحقق قبل نهاية الاستحقاق عدد أيام صحيح غير سالب، أو فارغة.");
    }
  }
  // صلاحية مستند الدخل بالأيام، وصلاحية الهوية بتاريخ القرار وحده (identityValidAt ∈ {null، decision_date}).
  const evidence = schema.evidence;
  if (evidence !== undefined) {
    if (!isRecord(evidence)) issues.push("إعدادات صلاحية الأدلة غير صالحة.");
    else {
      if (
        evidence.incomeDocMaxAgeDays !== undefined &&
        evidence.incomeDocMaxAgeDays !== null &&
        !nonNegativeInt(evidence.incomeDocMaxAgeDays)
      )
        issues.push("صلاحية مستندات الدخل عدد أيام صحيح غير سالب.");
      if (
        evidence.identityValidAt !== undefined &&
        evidence.identityValidAt !== null &&
        evidence.identityValidAt !== "decision_date"
      )
        issues.push("صلاحية الهوية تُفحص بتاريخ القرار (decision_date) أو لا تُفحص.");
    }
  }
  const viewable = schema.committeeViewableDocumentTypes;
  if (
    viewable !== undefined &&
    (!Array.isArray(viewable) ||
      !viewable.every(item => typeof item === "string" && item.trim().length > 0))
  )
    issues.push("أنواع المرفقات المسموحة للجنة قائمة أسماء أنواع.");
  return issues;
}

/**
 * يقرأ workflowSchema المنشور ويكمل الناقص بالافتراضيات الآمنة. NULL → SAFE_DEFAULT_WORKFLOW_CONFIG.
 * إعداد غير صالح (لا يجتاز workflowConfigIssues) يُرفض بخطأ صريح، فلا تُشغَّل مهلة بقيمة مخترعة.
 */
export function resolveWorkflowConfig(schema: unknown): WorkflowConfig {
  const issues = workflowConfigIssues(schema);
  if (issues.length) throw new Error(`إعدادات سير العمل في نسخة السياسة غير صالحة: ${issues[0]}`);
  if (!isRecord(schema)) return structuredClone(SAFE_DEFAULT_WORKFLOW_CONFIG) as WorkflowConfig;
  const base = structuredClone(SAFE_DEFAULT_WORKFLOW_CONFIG) as WorkflowConfig;
  const merge = <T extends object>(target: T, source: unknown): T =>
    isRecord(source) ? ({ ...target, ...source } as T) : target;
  return {
    completion: merge(base.completion, schema.completion),
    appeal: merge(base.appeal, schema.appeal),
    entitlement: merge(base.entitlement, schema.entitlement),
    presentationGate: isRecord(schema.presentationGate)
      ? (schema.presentationGate as PresentationGateConfig)
      : base.presentationGate,
    voting: merge(base.voting, schema.voting),
    materialChange: merge(base.materialChange, schema.materialChange),
    evidence: merge(base.evidence, schema.evidence),
    committeeViewableDocumentTypes: Array.isArray(schema.committeeViewableDocumentTypes)
      ? [...(schema.committeeViewableDocumentTypes as string[])]
      : base.committeeViewableDocumentTypes,
  };
}

/** قيمة مدة مهلة من الإعدادات بمفتاحها في البطاقة. */
export function windowDaysFor(config: WorkflowConfig, key: WorkflowWindowKey): number {
  return key === "completion.windowDays" ? config.completion.windowDays : config.appeal.windowDays;
}

/** توقيت الرياض ثابت (UTC+3 بلا توقيت صيفي). التخزين UTC والعرض بتوقيت الرياض. */
export const RIYADH_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** نهاية يوم الرياض (23:59:59 بتوقيت Asia/Riyadh) لليوم الذي يقع فيه `instant` بعد إضافة `days` يومًا. */
export function endOfRiyadhDay(instant: Date, days = 0): Date {
  const local = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  const endLocal = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() + days,
    23,
    59,
    59,
    0
  );
  return new Date(endLocal - RIYADH_UTC_OFFSET_MS);
}

export type DeadlinePolicySnapshot = {
  windowDays: number;
  reminderDaysBeforeDue: [number, number];
};

/** ساعة خروج التذكير بتوقيت الرياض: التاسعة صباحًا، لا نحو منتصف الليل. */
export const REMINDER_HOUR_RIYADH = 9;

/**
 * موعد التذكير قبل dueAt بـ daysBefore يومًا: الساعة REMINDER_HOUR_RIYADH بتوقيت الرياض في يوم الرياض الذي يقع فيه dueAt - daysBefore.
 * dueAt نهاية يوم، فالتذكير صباح ذلك اليوم نفسه، أبكر بـ15 ساعة من الطرح المجرد. ولا يتأخر الإغلاق الإداري (administrativeCloseEligibleAt).
 */
export function completionReminderAt(dueAt: Date, daysBefore: number): Date {
  const local = new Date(dueAt.getTime() - daysBefore * DAY_MS + RIYADH_UTC_OFFSET_MS);
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate(),
      REMINDER_HOUR_RIYADH,
      0,
      0,
      0
    ) - RIYADH_UTC_OFFSET_MS
  );
}

/**
 * جدول مهلة الاستكمال: dueAt نهاية يوم الرياض لليوم startsAt + windowDays، والتذكيران قبله بعدد الأيام في اللقطة
 * صباحًا (completionReminderAt). startsAt يساوي sentAt لإشعار البدء. اللقطة تُنسخ في application_deadlines.policySnapshot عند الإنشاء.
 */
export function completionDeadlineSchedule(
  startsAt: Date,
  snapshot: DeadlinePolicySnapshot
): { dueAt: Date; reminder1DueAt: Date; reminder2DueAt: Date } {
  const dueAt = endOfRiyadhDay(startsAt, snapshot.windowDays);
  return {
    dueAt,
    reminder1DueAt: completionReminderAt(dueAt, snapshot.reminderDaysBeforeDue[0]),
    reminder2DueAt: completionReminderAt(dueAt, snapshot.reminderDaysBeforeDue[1]),
  };
}

/** أبكر وقت يجوز فيه الإغلاق الإداري (T09): max(dueAt, reminder2SentAt + 24 ساعة)، وnull ما لم يُرسل التذكيران كلاهما. */
export function administrativeCloseEligibleAt(deadline: {
  dueAt: Date;
  reminder1SentAt: Date | null;
  reminder2SentAt: Date | null;
}): Date | null {
  if (!deadline.reminder1SentAt || !deadline.reminder2SentAt) return null;
  return new Date(Math.max(deadline.dueAt.getTime(), deadline.reminder2SentAt.getTime() + DAY_MS));
}
