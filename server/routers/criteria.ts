import { and, desc, eq, inArray, isNotNull, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  activeSupportTypePolicies,
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  fieldDefinitions,
  institutionalDecisions,
  policySources,
  supportTypes,
  supportTypeVersionRules,
  type CriteriaPolicyVersion,
} from "../../drizzle/schema";
import {
  applicationsCountAr,
  DEFAULT_EXISTING_FILES_DISPOSITION,
  DEFAULT_VERSION_SELECTION_RULE,
  effectiveDisposition,
  EXISTING_FILES_DISPOSITIONS,
  PUBLISH_BACKDATE_TOLERANCE_MS,
  VERSION_SELECTION_RULES,
  findingBlocksDraftSave,
  findingsBlockPublish,
  type PolicyFinding,
} from "@shared/workflow/versioning";
import {
  resolveWorkflowConfig,
  withV2DraftWorkflowDefaults,
  workflowConfigIssues,
} from "@shared/workflow/workflowConfig";
import { votePolicyIssues } from "@shared/workflow/votePolicy";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import type { DbOrTx } from "../db";
import { safeErrorText } from "../_core/safeError";
import { permissionProcedure, publicProcedure, router } from "../_core/trpc";
import { evaluateEligibility, type EligibilityRuleSchema } from "../rulesEngine";
import { applicantDataBoundsIssue } from "../domain/applicationValidation";
import { validatePolicyDictionaryBindings } from "../domain/policyDictionary";
import {
  dictionaryFindings,
  dictionaryMappingsView,
  syncDictionaryMappings,
  withDictionaryOptions,
} from "../domain/dictionaryMapping";
import {
  fieldSchemaFindings,
  getPolicyQualityWarnings,
  validatePolicyDraft,
  validatePolicyRule,
  validatePolicyTraceability,
  type PolicyDecisionRegistryView,
  type PolicySourceDraft,
} from "../domain/policyValidation";
import {
  canPublishPolicyVersion,
  policyCompanionHash,
  policyContentHash,
} from "../domain/policyVersioning";
import { benefitTableIssue } from "../domain/benefitProposal";
import { loadDecisionCodeStatuses } from "../domain/decisionRegister";
import {
  automationBlockingCodes,
  automationStatusFor,
  BENEFIT_TYPE_DECISION_CODES,
  type AutomationPart,
  type AutomationStatus,
} from "@shared/workflow/automationStatus";
import type { BenefitRuleType } from "@shared/workflow/benefitRules";
import { benefitRuleFields } from "./benefits";
import { comparePolicyVersions } from "../domain/policyComparison";
import { policyPublishError, type SodExceptionScope } from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";
import { loadOpenDecisionCodes } from "../workflow/conditionContext";
import { selectVersionRule } from "../domain/versionSelection";
import { idempotencyKeyInput } from "../workflow/contract";
import { activateEffectiveVersion, lockSupportType } from "../jobs/activateScheduledVersions";
import { DEFAULT_JOB_BATCH_LIMIT } from "../jobs/registry";
import { moveApplicationsToSuccessor, movedCountsByVersion } from "../workflow/versionMove";
import { applicationDecisions, supportApplications } from "../../drizzle/schema";
import {
  audit,
  auditResealed,
  creationInputHash,
  insertDraftVersion,
  replacePolicySources,
  requiredDb,
  resealRuleTables,
  runIdempotentCreation,
  syncBenefitRule,
} from "./criteria.draftStore";
import { criteriaFactoryProcedures } from "./criteria.factory";

/**
 * أعداد الطلبات القائمة على كل نسخة: undecided (مقدَّم أو مغلق إداريًا بلا قرار نهائي، فهي التي ينقلها مصير «تُعاد الدراسة»)،
 * وwithCommittee (منها ما له ملف عرض أو جولة على اللجنة، فيُلغى بالنقل)، وmoved (ما نُقل منها إلى نسخة تالية). استعلامان مجمّعان.
 */
async function existingFilesCounts(
  db: DbOrTx,
  versionIds: readonly number[]
): Promise<Map<number, { undecided: number; withCommittee: number; moved: number }>> {
  const counts = new Map<number, { undecided: number; withCommittee: number; moved: number }>();
  if (!versionIds.length) return counts;
  const rows = await db
    .select({
      versionId: supportApplications.selectedPolicyVersionId,
      undecided: sql<number>`COUNT(*)`,
      withCommittee: sql<number>`SUM(CASE WHEN ${supportApplications.deliberationStatus} IN ('in_preparation', 'awaiting_vote', 'awaiting_decision') THEN 1 ELSE 0 END)`,
    })
    .from(supportApplications)
    .where(
      and(
        inArray(supportApplications.selectedPolicyVersionId, [...versionIds]),
        inArray(supportApplications.requestStatus, ["submitted", "administratively_closed"]),
        notExists(
          db
            .select({ one: sql`1` })
            .from(applicationDecisions)
            .where(
              and(
                eq(applicationDecisions.applicationId, supportApplications.id),
                ne(applicationDecisions.result, "more_information")
              )
            )
        )
      )
    )
    .groupBy(supportApplications.selectedPolicyVersionId);
  for (const row of rows)
    if (row.versionId !== null)
      counts.set(row.versionId, {
        undecided: Number(row.undecided),
        withCommittee: Number(row.withCommittee ?? 0),
        moved: 0,
      });
  for (const [versionId, moved] of Array.from(
    (await movedCountsByVersion(db, versionIds)).entries()
  ))
    counts.set(versionId, {
      ...(counts.get(versionId) ?? { undecided: 0, withCommittee: 0 }),
      moved,
    });
  return counts;
}

export const POLICY_CHANGED_DURING_PUBLISH =
  "تغيرت المسودة أثناء النشر: نُشرت بالفعل، أو حررتها أنت بعد فتحها. حدّث الصفحة؛ ولا ينشر النسخة من أنشأها أو حررها آخر مرة.";
export const BACKDATED_PUBLISH_MESSAGE =
  "لا نشر بأثر رجعي: «يسري من» أقدم من الآن بأكثر من خمس دقائق. اختر الآن أو موعدًا لاحقًا، فلا تتغير نسخة طلب قُرئ بالنسخة السارية.";
export const EMPTY_WINDOW_MESSAGE =
  "«حتى» يجب أن يأتي بعد «يسري من». النافذة نصف مفتوحة [يسري من، حتى)، فتساويهما نافذة فارغة.";
const affectedRows = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
const positiveId = z.number().int().positive();

/** مخططات النسخة من محرر الموظف: أكبر مخطط حقيقي نحو 12KB، فالسقف يتسع لها أضعافًا. */
const MAX_POLICY_SCHEMA_CHARS = 256 * 1024;
const withinChars = (value: unknown) => {
  try {
    return JSON.stringify(value).length <= MAX_POLICY_SCHEMA_CHARS;
  } catch {
    return false;
  }
};
const jsonValue = z
  .record(z.string().max(96), z.unknown())
  .refine(withinChars, "حجم إعدادات البرنامج أكبر من المسموح.");
/** بيانات متقدم في المعاينة العامة والمحاكاة: حدود بيانات التقديم نفسها، فلا يرسل زائر كائنًا بلا سقف. */
const applicantDataInput = z.record(z.string().max(96), z.unknown()).superRefine((value, ctx) => {
  const issue = applicantDataBoundsIssue(value);
  if (issue) ctx.addIssue({ code: "custom", message: issue });
});
const MAX_POLICY_SOURCES = 200;
const policySourceInput = z.object({
  sourceKey: z.string().trim().min(2).max(96),
  title: z.string().trim().min(3).max(240),
  sectionLabel: z.string().trim().max(180).optional(),
  clauseReference: z.string().trim().max(96).optional(),
  originalText: z.string().trim().max(6000).optional(),
  institutionalInterpretation: z.string().trim().min(3).max(6000),
  executionMode: z.enum([
    "automatic",
    "after_verification",
    "human_judgment",
    "committee",
    "approval",
  ]),
});
/** مخطط قاعدة المنفعة الواحد من benefits.ts (الأنواع السبعة والمستلمون الخمسة والفترة وترتيب النصف). */
const benefitRuleInput = benefitRuleFields;
const policyInput = z.object({
  supportTypeId: positiveId,
  name: z.string().trim().min(3).max(180),
  description: z.string().trim().max(2000).optional(),
  changeSummary: z.string().trim().min(5).max(2000),
  fieldSchema: jsonValue,
  ruleSchema: jsonValue,
  explanationSchema: jsonValue,
  /** إعدادات سير العمل. غيابها في التعديل يبقي القائم، وnull يعيد الافتراضيات الآمنة. */
  workflowSchema: jsonValue.nullable().optional(),
  sources: z
    .array(policySourceInput)
    .max(MAX_POLICY_SOURCES, `الحد الأعلى ${MAX_POLICY_SOURCES} مصدر في النسخة الواحدة.`)
    .optional(),
  benefitRule: benefitRuleInput.nullable().optional(),
});

/** بصمة قاعدة المنفعة ومصادر النسخة الآن، للمقارنة بين الفحص وإعادة القراءة تحت قفل صف النسخة في النشر. */
async function companionHashOf(db: DbOrTx, versionId: number): Promise<string> {
  const [rules, sources] = await Promise.all([
    db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, versionId)),
    db.select().from(policySources).where(eq(policySources.policyVersionId, versionId)),
  ]);
  return policyCompanionHash({
    benefitRule: (rules[0] as Record<string, unknown> | undefined) ?? null,
    sources: sources as Array<Record<string, unknown>>,
  });
}

const requiresTraceability = (fieldSchema: unknown) =>
  Boolean(
    fieldSchema &&
    typeof fieldSchema === "object" &&
    (fieldSchema as Record<string, unknown>).traceabilityVersion === 1
  );
/** v2 بعلم schemaVersion؛ غيابه يعني v1 بمسارها القديم دون أي تغيير. */
const isRuleV2 = (rule: unknown) =>
  Boolean(
    rule && typeof rule === "object" && (rule as { schemaVersion?: unknown }).schemaVersion === 2
  );

async function validateDictionaryBindings(
  db: any,
  fieldSchema: unknown,
  rule: EligibilityRuleSchema
): Promise<string | null> {
  if (!requiresTraceability(fieldSchema)) return null;
  const definitions = await db
    .select()
    .from(fieldDefinitions)
    .where(eq(fieldDefinitions.isActive, 1));
  return validatePolicyDictionaryBindings(definitions, rule);
}

const optionalPositiveInt = (value: unknown, min: number) =>
  value === undefined ||
  value === null ||
  (typeof value === "number" && Number.isInteger(value) && value >= min);
/** مدة الاستحقاق وإعادة التحقق: workflowConfigIssues لا يفحصهما، فيُرفض هنا ما يجعل entitlementEnd قيمة مخترعة. */
function entitlementIssue(schema: unknown): string | null {
  const entitlement =
    schema && typeof schema === "object"
      ? (schema as { entitlement?: unknown }).entitlement
      : undefined;
  if (entitlement === undefined) return null;
  if (!entitlement || typeof entitlement !== "object" || Array.isArray(entitlement))
    return "إعدادات الاستحقاق غير صالحة.";
  const { months, reverificationLeadDays } = entitlement as {
    months?: unknown;
    reverificationLeadDays?: unknown;
  };
  if (!optionalPositiveInt(months, 1)) return "مدة الاستحقاق عدد أشهر صحيح موجب، أو فارغة بلا مدة.";
  if (!optionalPositiveInt(reverificationLeadDays, 0))
    return "مهلة إعادة التحقق قبل نهاية الاستحقاق عدد أيام صحيح غير سالب، أو فارغة.";
  return null;
}

/** إعدادات سير العمل عند الحفظ: workflowConfigIssues ومدة الاستحقاق، ثم اكتمال سياسة التصويت بعد دمج الافتراضيات. */
function workflowSchemaIssue(schema: unknown): string | null {
  if (schema === undefined || schema === null) return null;
  const issue =
    workflowConfigIssues(schema)[0] ??
    entitlementIssue(schema) ??
    votePolicyIssues(resolveWorkflowConfig(schema).voting)[0];
  return issue ? `إعدادات سير العمل: ${issue}` : null;
}

/** رموز السجل المفتوحة أو بانتظار التأكيد: decision_required في نسخة لا يجوز إلا برمز منها. المصدر نفسه الذي يقرؤه المحرك (ctx). */
const openDecisionCodes = (db: DbOrTx): Promise<ReadonlySet<string>> =>
  loadOpenDecisionCodes(db as never);

/** مفاهيم القاموس المالية: valueSchema.currency معلنة في field_definitions. */
async function moneyFieldKeys(db: DbOrTx): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ key: fieldDefinitions.key, valueSchema: fieldDefinitions.valueSchema })
    .from(fieldDefinitions);
  return new Set(
    rows
      .filter(
        row => typeof (row.valueSchema as { currency?: unknown } | null)?.currency === "string"
      )
      .map(row => row.key)
  );
}

/** ما يقرؤه المدقق الثلاثي من القاعدة: رموز السجل المفتوحة، والمفاهيم المالية في القاموس. */
async function registryView(db: DbOrTx): Promise<PolicyDecisionRegistryView> {
  const [codes, money] = await Promise.all([openDecisionCodes(db), moneyFieldKeys(db)]);
  return { openDecisionCodes: codes, moneyFieldKeys: money };
}

/** نموذج الحقول ومعه خيارات القاموس (field_definitions.options) لما لا يعلن خياراته، لمدقق الربط. */
async function fieldSchemaWithDictionary(db: DbOrTx, fieldSchema: unknown): Promise<unknown> {
  const definitions = await db
    .select({ key: fieldDefinitions.key, options: fieldDefinitions.options })
    .from(fieldDefinitions)
    .where(eq(fieldDefinitions.isActive, 1));
  return withDictionaryOptions(fieldSchema, definitions);
}

/** يمنع حفظ مسودة فيها خطأ بنيوي: v1 بـ validatePolicyRule، وv2 بأخطاء المدقق الثلاثي، ثم القاموس وإعدادات سير العمل. */
async function draftSaveIssue(
  db: any,
  input: { fieldSchema: unknown; ruleSchema: unknown; workflowSchema?: unknown }
): Promise<string | null> {
  const workflowIssue = workflowSchemaIssue(input.workflowSchema);
  if (workflowIssue) return workflowIssue;
  if (isRuleV2(input.ruleSchema)) {
    const findings = validatePolicyDraft(
      {
        ruleSchema: input.ruleSchema,
        fieldSchema: input.fieldSchema,
        workflowSchema: input.workflowSchema ?? null,
      },
      await registryView(db)
    );
    const blocking = findings.find(findingBlocksDraftSave);
    if (blocking) return blocking.messageAr;
  } else {
    const ruleError = validatePolicyRule(input.ruleSchema as EligibilityRuleSchema);
    if (ruleError) return ruleError;
    const fieldBlocking = fieldSchemaFindings(input.fieldSchema, input.ruleSchema).find(
      findingBlocksDraftSave
    );
    if (fieldBlocking) return fieldBlocking.messageAr;
  }
  return validateDictionaryBindings(
    db,
    input.fieldSchema,
    input.ruleSchema as EligibilityRuleSchema
  );
}

/**
 * نتائج المدقق الثلاثي لنسخة: validatePolicyDraft ثم ما يحتاج قاعدة البيانات: ربط القاموس وقابلية التتبع للنسخ المتتبعة.
 * تحذير الفجوة لا يُرفع هنا خطأً؛ المدقق يصنّفه تحذيرًا.
 */
async function versionFindings(
  db: DbOrTx,
  version: Pick<CriteriaPolicyVersion, "id" | "ruleSchema" | "fieldSchema" | "workflowSchema">
): Promise<PolicyFinding[]> {
  const registry = await registryView(db);
  const findings = [
    ...validatePolicyDraft(
      {
        ruleSchema: version.ruleSchema,
        fieldSchema: version.fieldSchema,
        workflowSchema: version.workflowSchema ?? null,
      },
      registry
    ),
  ];
  // قاعدة «مبلغ من الجدول» أو «تصنيف مشروط» تحتاج جدولها في ruleSchema.tables للنسخة نفسها، وإلا لا نشر.
  const [benefitRule] = await db
    .select({ benefitType: benefitRules.benefitType })
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, version.id))
    .limit(1);
  const tableIssue = benefitTableIssue(version.ruleSchema, benefitRule?.benefitType ?? null);
  if (tableIssue)
    findings.push({
      severity: "error",
      code: "benefit_table_missing",
      messageAr: tableIssue,
      path: "ruleSchema.tables",
    });
  // خيارات الحقول المربوطة من نموذج الحقول والقاموس؛ وصفوف الربط نفسها يدققها validatePolicyDraft بلا تكرار.
  if (isRuleV2(version.ruleSchema))
    findings.push(
      ...dictionaryFindings(
        await fieldSchemaWithDictionary(db, version.fieldSchema),
        version.ruleSchema,
        registry
      )
    );
  if (!requiresTraceability(version.fieldSchema)) return findings;
  const rule = version.ruleSchema as EligibilityRuleSchema;
  const dictionaryError = await validateDictionaryBindings(db, version.fieldSchema, rule);
  if (dictionaryError)
    findings.push({
      severity: "error",
      code: "dictionary_binding",
      messageAr: `استكمل قاموس المفاهيم: ${dictionaryError}`,
      path: "fieldSchema",
    });
  if (!isRuleV2(rule)) {
    const sources = await db
      .select()
      .from(policySources)
      .where(eq(policySources.policyVersionId, version.id));
    const traceabilitySources: PolicySourceDraft[] = sources.map(source => ({
      sourceKey: source.sourceKey,
      title: source.title,
      sectionLabel: source.sectionLabel ?? undefined,
      clauseReference: source.clauseReference ?? undefined,
      originalText: source.originalText ?? undefined,
      institutionalInterpretation: source.institutionalInterpretation,
      executionMode: source.executionMode,
    }));
    const traceabilityError = validatePolicyTraceability(rule, traceabilitySources);
    if (traceabilityError && !getPolicyQualityWarnings(rule).includes(traceabilityError))
      findings.push({
        severity: "error",
        code: "traceability",
        messageAr: `استكمل قابلية التتبع: ${traceabilityError}`,
        path: "sources",
      });
  }
  return findings;
}

async function loadVersion(db: DbOrTx, versionId: number) {
  const rows = await db
    .select({
      version: criteriaPolicyVersions,
      policy: criteriaPolicies,
      supportType: supportTypes,
    })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicyVersions.policyId, criteriaPolicies.id))
    .innerJoin(supportTypes, eq(criteriaPolicies.supportTypeId, supportTypes.id))
    .where(eq(criteriaPolicyVersions.id, versionId))
    .limit(1);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "نسخة المعيار غير موجودة." });
  return rows[0];
}

const riyadh = (date: Date) => {
  const parts = formatRiyadhDateTime(date);
  return `${parts.dateAr} ${parts.timeAr}`;
};

/** نافذة النشر: لا أثر رجعي وراء السماحية، و«يسري من» في الماضي القريب أو الغائب = الآن (كائن Date واحد للتعاقب). */
export function publishWindow(
  now: Date,
  input: { effectiveFrom?: Date; effectiveTo?: Date }
): { from: Date; to: Date | null; immediate: boolean } {
  if (
    input.effectiveFrom &&
    input.effectiveFrom.getTime() < now.getTime() - PUBLISH_BACKDATE_TOLERANCE_MS
  )
    throw new TRPCError({ code: "BAD_REQUEST", message: BACKDATED_PUBLISH_MESSAGE });
  const from =
    input.effectiveFrom && input.effectiveFrom.getTime() > now.getTime()
      ? input.effectiveFrom
      : now;
  const to = input.effectiveTo ?? null;
  if (to && to.getTime() <= from.getTime())
    throw new TRPCError({ code: "BAD_REQUEST", message: EMPTY_WINDOW_MESSAGE });
  return { from, to, immediate: from === now };
}

type VersionWindow = {
  id: number;
  versionNumber: number;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};
/**
 * التعاقب ومنع التداخل على نوافذ نسخ المنتج المنشورة والمتقاعدة: السابقة هي التي تحوي «يسري من» فتنتهي عنده، وأي نسخة
 * تبدأ عنده أو بعده يجب أن تبدأ بعد «حتى» الجديدة أو عندها. النوافذ الصفرية (تقاعد 0019) لا تُحسب.
 */
export function successionPlan(
  siblings: readonly VersionWindow[],
  from: Date,
  to: Date | null
): { predecessorId: number | null } | { conflict: string } {
  let predecessorId: number | null = null;
  for (const sibling of siblings) {
    if (!sibling.effectiveFrom) continue;
    const start = sibling.effectiveFrom.getTime();
    const end = sibling.effectiveTo?.getTime() ?? Number.POSITIVE_INFINITY;
    if (end <= start) continue;
    if (start >= from.getTime()) {
      if (to === null || to.getTime() > start)
        return {
          conflict: `تتداخل نافذة النشر مع النسخة ${sibling.versionNumber} التي تسري من ${riyadh(sibling.effectiveFrom)}. اجعل «حتى» لا يتجاوز بدايتها، أو اختر بداية بعدها.`,
        };
      continue;
    }
    if (end > from.getTime()) {
      if (predecessorId !== null)
        return {
          conflict:
            "نافذتا سريان نسختين قائمتين متداخلتان؛ النشر يمنع ذلك، فهذا خطأ يحتاج مراجعة قبل أي نشر جديد.",
        };
      predecessorId = sibling.id;
    }
  }
  return { predecessorId };
}

/**
 * أعمدة الإسقاط العام (list وpublishedForType إجراءان عامان): قائمة سماح لا الصف كله، فلا تبلغ الزائر ولا صفحة التقديم ملاحظة وقف القبول
 * ولا معرّفات الموظفين ولا ملخص التغيير ولا إعدادات سير العمل (سياسة التصويت، والمستندات المرئية للجنة، وإعدادات الأدلة). وقف القبول
 * يظهر علمًا منطقيًا فقط.
 */
const PUBLIC_SUPPORT_TYPE_COLUMNS = {
  id: supportTypes.id,
  code: supportTypes.code,
  name: supportTypes.name,
  description: supportTypes.description,
  isArchived: supportTypes.isArchived,
};
const PUBLIC_POLICY_COLUMNS = {
  id: criteriaPolicies.id,
  supportTypeId: criteriaPolicies.supportTypeId,
  name: criteriaPolicies.name,
  description: criteriaPolicies.description,
};
const PUBLIC_VERSION_COLUMNS = {
  id: criteriaPolicyVersions.id,
  policyId: criteriaPolicyVersions.policyId,
  versionNumber: criteriaPolicyVersions.versionNumber,
  fieldSchema: criteriaPolicyVersions.fieldSchema,
  ruleSchema: criteriaPolicyVersions.ruleSchema,
  explanationSchema: criteriaPolicyVersions.explanationSchema,
  effectiveFrom: criteriaPolicyVersions.effectiveFrom,
  effectiveTo: criteriaPolicyVersions.effectiveTo,
};

export const criteriaRouter = router({
  list: publicProcedure.query(async () => {
    const db = await requiredDb();
    return (
      db
        // رقم النسخة النشطة ومعيارها: الواجهة تعرض «النسخة النشطة: <رقمها>» لمعيارها، لا معرّف الصف (النسخة النشطة للنوع قد تكون من معيار آخر).
        .select({
          policy: PUBLIC_POLICY_COLUMNS,
          supportType: PUBLIC_SUPPORT_TYPE_COLUMNS,
          activeVersionId: activeSupportTypePolicies.policyVersionId,
          activeVersionNumber: criteriaPolicyVersions.versionNumber,
          activeVersionPolicyId: criteriaPolicyVersions.policyId,
        })
        .from(criteriaPolicies)
        .innerJoin(supportTypes, eq(criteriaPolicies.supportTypeId, supportTypes.id))
        .leftJoin(
          activeSupportTypePolicies,
          eq(activeSupportTypePolicies.supportTypeId, supportTypes.id)
        )
        .leftJoin(
          criteriaPolicyVersions,
          eq(criteriaPolicyVersions.id, activeSupportTypePolicies.policyVersionId)
        )
        .orderBy(supportTypes.name, desc(criteriaPolicies.updatedAt))
    );
  }),

  listVersions: permissionProcedure("policy.read")
    .input(z.object({ policyId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const rows = await db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.policyId, input.policyId))
        .orderBy(desc(criteriaPolicyVersions.versionNumber));
      // («مصير الطلبات القائمة» فعلي): أعداد الطلبات القائمة على كل نسخة منشورة أو متقاعدة، تُعرض قبل تأكيد الإيقاف وفي بطاقة النسخة الموقوفة.
      const counted = rows
        .filter(row => row.status === "published" || row.status === "retired")
        .map(row => row.id);
      if (!counted.length) return rows;
      const existing = await existingFilesCounts(db, counted);
      return rows.map(row =>
        counted.includes(row.id)
          ? {
              ...row,
              existingFiles: existing.get(row.id) ?? { undecided: 0, withCommittee: 0, moved: 0 },
            }
          : row
      );
    }),

  getVersion: permissionProcedure("policy.read")
    .input(z.object({ versionId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const item = await loadVersion(db, input.versionId);
      const [sources, benefitRule] = await Promise.all([
        db.select().from(policySources).where(eq(policySources.policyVersionId, input.versionId)),
        db
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, input.versionId))
          .limit(1),
      ]);
      return { ...item, sources, benefitRule: benefitRule[0] ?? null };
    }),

  compareVersions: permissionProcedure("policy.read")
    .input(z.object({ baselineVersionId: positiveId, comparisonVersionId: positiveId }))
    .query(async ({ input }) => {
      if (input.baselineVersionId === input.comparisonVersionId)
        throw new TRPCError({ code: "BAD_REQUEST", message: "اختر نسختين مختلفتين للمقارنة." });
      const db = await requiredDb();
      const rows = await db
        .select()
        .from(criteriaPolicyVersions)
        .where(
          or(
            eq(criteriaPolicyVersions.id, input.baselineVersionId),
            eq(criteriaPolicyVersions.id, input.comparisonVersionId)
          )
        );
      const baseline = rows.find(item => item.id === input.baselineVersionId);
      const comparison = rows.find(item => item.id === input.comparisonVersionId);
      if (!baseline || !comparison)
        throw new TRPCError({ code: "NOT_FOUND", message: "إحدى نسختي السياسة غير موجودة." });
      if (baseline.policyId !== comparison.policyId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "تقارن المنصة نسختين من المعيار نفسه فقط حتى تكون الفروقات صادقة.",
        });
      const [baselineSources, comparisonSources, baselineBenefitRows, comparisonBenefitRows] =
        await Promise.all([
          db.select().from(policySources).where(eq(policySources.policyVersionId, baseline.id)),
          db.select().from(policySources).where(eq(policySources.policyVersionId, comparison.id)),
          db
            .select()
            .from(benefitRules)
            .where(eq(benefitRules.policyVersionId, baseline.id))
            .limit(1),
          db
            .select()
            .from(benefitRules)
            .where(eq(benefitRules.policyVersionId, comparison.id))
            .limit(1),
        ]);
      return comparePolicyVersions({
        baseline,
        comparison,
        baselineSources,
        comparisonSources,
        baselineBenefit: baselineBenefitRows[0] ?? null,
        comparisonBenefit: comparisonBenefitRows[0] ?? null,
      });
    }),

  publishedForType: publicProcedure
    .input(z.object({ supportTypeId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const rows = await db
        .select({
          supportType: PUBLIC_SUPPORT_TYPE_COLUMNS,
          policy: PUBLIC_POLICY_COLUMNS,
          version: PUBLIC_VERSION_COLUMNS,
          intakeSuspendedAt: criteriaPolicyVersions.intakeSuspendedAt,
        })
        .from(activeSupportTypePolicies)
        .innerJoin(supportTypes, eq(activeSupportTypePolicies.supportTypeId, supportTypes.id))
        .innerJoin(
          criteriaPolicyVersions,
          eq(activeSupportTypePolicies.policyVersionId, criteriaPolicyVersions.id)
        )
        .innerJoin(criteriaPolicies, eq(criteriaPolicyVersions.policyId, criteriaPolicies.id))
        .where(
          and(
            eq(activeSupportTypePolicies.supportTypeId, input.supportTypeId),
            eq(supportTypes.isArchived, 0)
          )
        )
        .limit(1);
      if (!rows[0]) return null;
      const { intakeSuspendedAt, ...row } = rows[0];
      return { ...row, version: { ...row.version, intakeSuspended: intakeSuspendedAt !== null } };
    }),

  preview: publicProcedure
    .input(z.object({ supportTypeId: positiveId, data: applicantDataInput }))
    .mutation(async ({ input }) => {
      const db = await requiredDb();
      const live = await db
        .select({ version: criteriaPolicyVersions })
        .from(activeSupportTypePolicies)
        .innerJoin(
          criteriaPolicyVersions,
          eq(activeSupportTypePolicies.policyVersionId, criteriaPolicyVersions.id)
        )
        .where(eq(activeSupportTypePolicies.supportTypeId, input.supportTypeId))
        .limit(1);
      if (!live[0])
        return {
          evaluation: {
            outcome: "needs_review" as const,
            totalScore: 0,
            possibleAdditionalScore: 0,
            threshold: 0,
            factors: [],
            exceptions: [],
            explanation:
              "لا يوجد معيار نشط لهذا النوع من الدعم. أنشئ مسودة ثم اختبرها وانشرها ليبدأ التقييم الأولي.",
            isPreliminary: true,
          },
          policyVersionId: null,
          isPolicyAvailable: false,
        };
      return {
        evaluation: evaluateEligibility(
          live[0].version.ruleSchema as EligibilityRuleSchema,
          input.data,
          "applicant"
        ),
        policyVersionId: live[0].version.id,
        isPolicyAvailable: true,
      };
    }),

  /**
   * مسودة جديدة (أو نسخة تالية لمعيار قائم). idempotencyKey اختياري: المحرر يحفظ عند كل «التالي»، فإعادة المحاولة بعد فشل
   * ملتبس (انقطاع بعد نجاح الخادم) بالمفتاح نفسه تعيد المسودة نفسها ولا تنشئ ثانية؛ ومفتاح بمدخل مختلف CONFLICT. وبلا مفتاح يُنشأ في كل استدعاء.
   */
  createDraft: permissionProcedure("policy.edit")
    .input(
      policyInput.extend({
        policyId: positiveId.optional(),
        idempotencyKey: idempotencyKeyInput.optional(),
      })
    )
    .mutation(async ({ ctx, input: submitted }) => {
      const db = await requiredDb();
      const { idempotencyKey, ...raw } = submitted;
      // مسودة v2 جديدة تبدأ بافتراضيات للقوالب v2 فيما لم يرسله المحرر، فتُدقَّق وتُحفظ بها.
      const sealedRule = resealRuleTables(raw.ruleSchema);
      const input = {
        ...raw,
        ruleSchema: sealedRule.ruleSchema as typeof raw.ruleSchema,
        workflowSchema: withV2DraftWorkflowDefaults(
          raw.ruleSchema,
          raw.workflowSchema
        ) as typeof raw.workflowSchema,
      };
      const saveIssue = await draftSaveIssue(db, input);
      if (saveIssue) throw new TRPCError({ code: "BAD_REQUEST", message: saveIssue });
      const type = await db
        .select()
        .from(supportTypes)
        .where(and(eq(supportTypes.id, input.supportTypeId), eq(supportTypes.isArchived, 0)))
        .limit(1);
      if (!type[0])
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "اختر نوع دعم قائمًا ونشطًا، أو أنشئ نوع دعم جديدًا أولًا.",
        });
      const build = async (tx: DbOrTx) => {
        let policyId = input.policyId;
        if (!policyId) {
          const created = await tx.insert(criteriaPolicies).values({
            supportTypeId: input.supportTypeId,
            name: input.name,
            description: input.description ?? null,
            createdByUserId: ctx.user.id,
          });
          policyId = Number(created[0].insertId);
        } else {
          const existing = await tx
            .select()
            .from(criteriaPolicies)
            .where(eq(criteriaPolicies.id, policyId))
            .limit(1);
          if (!existing[0] || existing[0].supportTypeId !== input.supportTypeId)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "لا يمكن نقل معيار محفوظ إلى نوع دعم آخر. انسخ فكرته في مسودة جديدة للحفاظ على تاريخ النسخ.",
            });
          // الوصف المحذوف من الطلب يبقى كما هو؛ لا يُمحى وصف معيار قائم بحفظ مسودة.
          await tx
            .update(criteriaPolicies)
            .set({
              name: input.name,
              ...(input.description !== undefined ? { description: input.description } : {}),
            })
            .where(eq(criteriaPolicies.id, policyId));
        }
        const { versionId, versionNumber } = await insertDraftVersion(tx, {
          actorUserId: ctx.user.id,
          policyId,
          changeSummary: input.changeSummary,
          fieldSchema: input.fieldSchema,
          ruleSchema: input.ruleSchema,
          explanationSchema: input.explanationSchema,
          workflowSchema: input.workflowSchema,
        });
        await auditResealed(tx, ctx.user.id, versionId, sealedRule.resealed);
        if (input.sources)
          await replacePolicySources(
            tx,
            versionId,
            input.sources as PolicySourceDraft[],
            ctx.user.id
          );
        await syncBenefitRule(tx, versionId, input.benefitRule, ctx.user.id);
        return { policyId, versionId, versionNumber };
      };
      const { policyId, versionId, versionNumber } = idempotencyKey
        ? await runIdempotentCreation(db as never, {
            actorUserId: ctx.user.id,
            creationKey: idempotencyKey,
            inputHash: creationInputHash("create_draft", raw),
            run: build,
          })
        : await db.transaction(build);
      return {
        policyId,
        versionId,
        versionNumber,
        message: `حُفظت المسودة رقم ${versionNumber}. لا تؤثر في الطلبات حتى تنشرها بدل المعيار النشط.`,
      };
    }),

  updateDraft: permissionProcedure("policy.edit")
    .input(policyInput.extend({ versionId: positiveId }))
    .mutation(async ({ ctx, input: raw }) => {
      const sealedRule = resealRuleTables(raw.ruleSchema);
      const input = { ...raw, ruleSchema: sealedRule.ruleSchema as typeof raw.ruleSchema };
      const db = await requiredDb();
      const saveIssue = await draftSaveIssue(db, input);
      if (saveIssue) throw new TRPCError({ code: "BAD_REQUEST", message: saveIssue });
      const rows = await db
        .select({ version: criteriaPolicyVersions, policy: criteriaPolicies })
        .from(criteriaPolicyVersions)
        .innerJoin(criteriaPolicies, eq(criteriaPolicyVersions.policyId, criteriaPolicies.id))
        .where(eq(criteriaPolicyVersions.id, input.versionId))
        .limit(1);
      const item = rows[0];
      if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "مسودة المعيار غير موجودة." });
      if (item.version.status !== "draft")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "لا تعدّل نسخة منشورة أو سابقة. أنشئ مسودة جديدة للحفاظ على تفسير الطلبات التاريخية.",
        });
      if (item.policy.supportTypeId !== input.supportTypeId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "لا يمكن نقل المسودة إلى نوع دعم آخر. انسخها إلى مسودة جديدة بدلًا من ذلك.",
        });
      await db.transaction(async tx => {
        await tx
          .update(criteriaPolicies)
          .set({
            name: input.name,
            ...(input.description !== undefined ? { description: input.description } : {}),
          })
          .where(eq(criteriaPolicies.id, item.policy.id));
        // التعديل مشروط ببقاء النسخة مسودة، فلا يغيّر نسخة نُشرت بين القراءة والكتابة؛ ويسجل آخر محرر (القاعدة 5).
        const updated = await tx
          .update(criteriaPolicyVersions)
          .set({
            changeSummary: input.changeSummary,
            fieldSchema: input.fieldSchema,
            ruleSchema: input.ruleSchema,
            explanationSchema: input.explanationSchema,
            ...(input.workflowSchema !== undefined ? { workflowSchema: input.workflowSchema } : {}),
            updatedByUserId: ctx.user.id,
          })
          .where(
            and(
              eq(criteriaPolicyVersions.id, input.versionId),
              eq(criteriaPolicyVersions.status, "draft")
            )
          );
        if (affectedRows(updated) !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "نُشرت هذه النسخة أو تغيرت حالتها أثناء الحفظ. حدّث الصفحة وأنشئ مسودة جديدة إن لزم.",
          });
        if (input.sources)
          await replacePolicySources(
            tx,
            input.versionId,
            input.sources as PolicySourceDraft[],
            ctx.user.id
          );
        await syncBenefitRule(tx, input.versionId, input.benefitRule, ctx.user.id);
        await auditResealed(tx, ctx.user.id, input.versionId, sealedRule.resealed);
      });
      return {
        success: true,
        message: "تم حفظ تعديل المسودة. ما زالت لا تؤثر في الطلبات حتى تختار نشرها.",
      };
    }),

  /**
   * حالة الأتمتة لكل منتج: للنسخة النشطة (active_support_type_policies) وقاعدة منفعتها، من رموز pendingDecisions
   * في النسخة والرموز الضمنية لنوع القاعدة، بحالاتها في السجل باستعلام واحد (loadDecisionCodeStatuses)، والحاجب منها بـ automationBlockingCodes
   * (ورمزا حاجبان حتى الحسم ولو أُفرج عنهما). بلا بيانات طلب. والمنتج بلا نسخة نشطة «دراسة بشرية» بلا رقم نسخة: لا تقييم له أصلًا.
   */
  automationStatus: permissionProcedure("policy.read").query(async () => {
    const db = await requiredDb();
    const rows = await db
      .select({
        supportTypeId: supportTypes.id,
        supportTypeName: supportTypes.name,
        policyVersionId: activeSupportTypePolicies.policyVersionId,
        ruleSchema: criteriaPolicyVersions.ruleSchema,
        benefitType: benefitRules.benefitType,
      })
      .from(supportTypes)
      .leftJoin(
        activeSupportTypePolicies,
        eq(activeSupportTypePolicies.supportTypeId, supportTypes.id)
      )
      .leftJoin(
        criteriaPolicyVersions,
        eq(criteriaPolicyVersions.id, activeSupportTypePolicies.policyVersionId)
      )
      .leftJoin(
        benefitRules,
        eq(benefitRules.policyVersionId, activeSupportTypePolicies.policyVersionId)
      )
      .where(eq(supportTypes.isArchived, 0))
      .orderBy(supportTypes.id);
    const pendingOf = (ruleSchema: unknown) => {
      const list =
        ruleSchema && typeof ruleSchema === "object"
          ? (ruleSchema as { pendingDecisions?: unknown }).pendingDecisions
          : null;
      return (Array.isArray(list) ? list : [])
        .filter(
          (item): item is { code: string; affects?: unknown } =>
            Boolean(item) && typeof (item as { code?: unknown }).code === "string"
        )
        .map(item => ({
          code: item.code,
          affects: Array.isArray(item.affects)
            ? item.affects.filter((affect): affect is string => typeof affect === "string")
            : [],
        }));
    };
    const codes = rows.flatMap(row => [
      ...pendingOf(row.ruleSchema).map(item => item.code),
      ...((row.benefitType
        ? BENEFIT_TYPE_DECISION_CODES[row.benefitType as BenefitRuleType]
        : undefined) ?? []),
    ]);
    const statuses = await loadDecisionCodeStatuses(db, codes, new Date());
    const blocking = automationBlockingCodes(statuses);
    const blockedCodes = Array.from(blocking);
    const titles = new Map(
      blockedCodes.length
        ? (
            await db
              .select({
                code: institutionalDecisions.code,
                titleAr: institutionalDecisions.titleAr,
              })
              .from(institutionalDecisions)
              .where(inArray(institutionalDecisions.code, blockedCodes))
          ).map(row => [row.code, row.titleAr])
        : []
    );
    return rows.map(
      (
        row
      ): {
        supportTypeId: number;
        supportTypeName: string;
        policyVersionId: number | null;
        status: AutomationStatus;
        blocked: Array<{ code: string; titleAr: string; parts: AutomationPart[] }>;
      } => {
        if (row.policyVersionId === null)
          return {
            supportTypeId: row.supportTypeId,
            supportTypeName: row.supportTypeName,
            policyVersionId: null,
            status: "human_study",
            blocked: [],
          };
        const result = automationStatusFor(
          { pendingDecisions: pendingOf(row.ruleSchema), benefitType: row.benefitType ?? null },
          blocking
        );
        // الرمز الغائب من السجل حاجب (تصرف آمن)، وعنوانه عربي عام، والرمز في حقله لشارته.
        return {
          supportTypeId: row.supportTypeId,
          supportTypeName: row.supportTypeName,
          policyVersionId: row.policyVersionId,
          status: result.status,
          blocked: result.blocked.map(item => ({
            code: item.code,
            titleAr: titles.get(item.code) ?? "بند غير مسجل في سجل القرارات",
            parts: item.parts,
          })),
        };
      }
    );
  }),

  /** المدقق الثلاثي لنسخة: خطأ يمنع النشر، وقرار مطلوب، وتنبيه. قراءة بلا كتابة. */
  validateDraft: permissionProcedure("policy.read")
    .input(z.object({ versionId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const { version } = await loadVersion(db, input.versionId);
      return versionFindings(db, version);
    }),

  /**
   * جدول ربط القاموس لنسخة («للعرض والتدقيق»): للمنشورة والمتقاعدة من النسخة المرجعية dictionary_mappings
   * وللمسودة من ruleSchema.dictionaryMappings، وdecisionOpen من السجل الآن. النسخة تُحمَّل في الخادم (NOT_FOUND لغير الموجودة). قراءة بلا كتابة.
   */
  dictionaryMappings: permissionProcedure("policy.read")
    .input(z.object({ versionId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const { version } = await loadVersion(db, input.versionId);
      return dictionaryMappingsView(db, version, await openDecisionCodes(db));
    }),

  /** محاكاة على أي نسخة (ومنها المسودة) بمدخل حر، بلا أي كتابة. */
  simulate: permissionProcedure("policy.read")
    .input(
      z.object({
        versionId: positiveId,
        data: applicantDataInput,
        stage: z.enum(["applicant", "review", "committee"]),
      })
    )
    .query(async ({ input }) => {
      const db = await requiredDb();
      const { version } = await loadVersion(db, input.versionId);
      return {
        versionId: version.id,
        status: version.status,
        evaluation: evaluateEligibility(
          version.ruleSchema as EligibilityRuleSchema,
          input.data,
          input.stage
        ),
      };
    }),

  /**
   * النشر الفوري أو المجدول: نافذة [effectiveFrom, effectiveTo) بلا أثر رجعي ولا تداخل، والسابقة
   * تنتهي عند بداية التالية بكائن Date واحد، وcontentHash، والقاعدة 5. كل ذلك في معاملة تقفل صف نوع الدعم، فلا يتسابق نشران على المنتج.
   * المجدول لا يحرك المؤشر؛ تحركه مهمة activate_scheduled_versions في موعده.
   */
  publish: permissionProcedure("policy.publish")
    .input(
      z.object({
        versionId: positiveId,
        effectiveFrom: z.date().optional(),
        effectiveTo: z.date().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const item = await loadVersion(db, input.versionId);
      // القاعدة 5: المحرر غير الناشر؛ لا ينشر النسخة من أنشأها ولا من حررها آخر مرة، إلا احتياطًا (policy_publish_by_editor)
      // حين لا يوجد ناشر مستقل متاح، فيُسجَّل ويُشعَر به. فحص مبكر للرسالة، ويُعاد تحت القفل.
      const publishCheck =
        (version: { createdByUserId?: number | null; updatedByUserId?: number | null }) =>
        (userId: number, scope?: SodExceptionScope) =>
          policyPublishError(userId, version, scope);
      const early = await sodWithFallback(db, {
        actorUserId: ctx.user.id,
        allowed: ["policy_publish_by_editor"],
        check: publishCheck(item.version),
      });
      if (early.error) throw new TRPCError({ code: "FORBIDDEN", message: early.error });
      if (!canPublishPolicyVersion(item.version.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "هذه النسخة منشورة أو متقاعدة. أنشئ مسودة جديدة بدل تعديل التاريخ.",
        });
      const now = new Date();
      const window = publishWindow(now, input);
      const companionHash = await companionHashOf(db, input.versionId);
      const findings = await versionFindings(db, item.version);
      const blocking = findingsBlockPublish(findings)
        ? findings.find(finding => finding.severity === "error")
        : undefined;
      if (blocking)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `لا يمكن نشر هذه المسودة قبل التصحيح: ${blocking.messageAr}`,
        });
      const contentHash = policyContentHash(item.version);
      const supportTypeId = item.policy.supportTypeId;
      const activated = await db.transaction(async tx => {
        await lockSupportType(tx, supportTypeId);
        // المحتوى الذي فُحص هو الذي يُنشر: إعادة قراءة النسخة مقفلة، وأي تعديل بعد الفحص (ولو من محرر غير الناشر) يرفض النشر.
        const locked = (
          await tx
            .select()
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, input.versionId))
            .limit(1)
            .for("update")
        )[0];
        if (!locked || locked.status !== "draft" || policyContentHash(locked) !== contentHash)
          throw new TRPCError({ code: "CONFLICT", message: POLICY_CHANGED_DURING_PUBLISH });
        // وقاعدة المنفعة ومصادر النص كما فُحصت؛ كتّابها (benefits.upsertRule وcriteria.updateDraft) يقفلون صف النسخة نفسه، فلا تتغير بعد هذه القراءة.
        if ((await companionHashOf(tx, input.versionId)) !== companionHash)
          throw new TRPCError({ code: "CONFLICT", message: POLICY_CHANGED_DURING_PUBLISH });
        const sod = await sodWithFallback(tx, {
          actorUserId: ctx.user.id,
          allowed: ["policy_publish_by_editor"],
          check: publishCheck(locked),
        });
        if (sod.error) throw new TRPCError({ code: "FORBIDDEN", message: sod.error });
        const siblings = await tx
          .select({
            id: criteriaPolicyVersions.id,
            versionNumber: criteriaPolicyVersions.versionNumber,
            effectiveFrom: criteriaPolicyVersions.effectiveFrom,
            effectiveTo: criteriaPolicyVersions.effectiveTo,
          })
          .from(criteriaPolicyVersions)
          .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
          .where(
            and(
              eq(criteriaPolicies.supportTypeId, supportTypeId),
              inArray(criteriaPolicyVersions.status, ["published", "retired"]),
              ne(criteriaPolicyVersions.id, input.versionId),
              isNotNull(criteriaPolicyVersions.effectiveFrom)
            )
          );
        const plan = successionPlan(siblings, window.from, window.to);
        if ("conflict" in plan) throw new TRPCError({ code: "CONFLICT", message: plan.conflict });
        // نشر شرطي: يفشل إن لم تعد النسخة مسودة، أو صار الناشر منشئها أو آخر محرر لها منذ القراءة (القاعدة 5 بلا سباق).
        // مع الاستثناء المستعمل تحت القفل لا يُشترط أن يكون الناشر غير المحرر؛ وإلا يبقى الشرط في الجملة نفسها (بلا سباق).
        const editorGuard = sod.used.length
          ? []
          : [
              or(
                isNull(criteriaPolicyVersions.createdByUserId),
                ne(criteriaPolicyVersions.createdByUserId, ctx.user.id)
              ),
              or(
                isNull(criteriaPolicyVersions.updatedByUserId),
                ne(criteriaPolicyVersions.updatedByUserId, ctx.user.id)
              ),
            ];
        const published = await tx
          .update(criteriaPolicyVersions)
          .set({
            status: "published",
            publishedAt: now,
            effectiveFrom: window.from,
            effectiveTo: window.to,
            contentHash,
          })
          .where(
            and(
              eq(criteriaPolicyVersions.id, input.versionId),
              eq(criteriaPolicyVersions.status, "draft"),
              ...editorGuard
            )
          );
        if (affectedRows(published) !== 1)
          throw new TRPCError({ code: "CONFLICT", message: POLICY_CHANGED_DURING_PUBLISH });
        // النسخة المرجعية لجدول الربط في المعاملة نفسها بعد قفل النسخة، من المحتوى المقفل الذي فُحص (INSERT IGNORE، مرة واحدة).
        await syncDictionaryMappings(tx, locked);
        // التعاقب: نهاية السابقة = بداية التالية (الكائن نفسه)، وهي ≥ now دائمًا فلا تُكتب نافذة منشورة بأثر رجعي.
        if (plan.predecessorId !== null)
          await tx
            .update(criteriaPolicyVersions)
            .set({ effectiveTo: window.from })
            .where(
              and(
                eq(criteriaPolicyVersions.id, plan.predecessorId),
                or(
                  isNull(criteriaPolicyVersions.effectiveTo),
                  ne(criteriaPolicyVersions.effectiveTo, window.from)
                )
              )
            );
        const result = window.immediate
          ? await activateEffectiveVersion(tx, supportTypeId, now, ctx.user.id)
          : null;
        await audit(tx, {
          actorUserId: ctx.user.id,
          eventType: "policy_version_published",
          entityType: "criteria_policy_version",
          entityId: input.versionId,
          message: window.immediate
            ? "نُشرت نسخة السياسة وصارت سارية الآن."
            : "نُشرت نسخة السياسة مجدولة لموعد سريانها.",
          metadata: {
            supportTypeId,
            effectiveFrom: window.from.toISOString(),
            effectiveTo: window.to?.toISOString() ?? null,
            predecessorId: plan.predecessorId,
            contentHash,
            replacedVersionId: result?.previousVersionId ?? null,
            ...(sod.used.length ? { sodException: sod.used } : {}),
          },
        });
        await recordSodExceptions(tx, {
          keys: sod.used,
          actorUserId: ctx.user.id,
          entityType: "criteria_policy_version",
          entityId: input.versionId,
          now,
        });
        return result;
      });
      const replacedVersionId = activated?.previousVersionId ?? null;
      // بعد النشر الفوري تنتقل إلى النسخة الجديدة الطلبات المنتظرة على نسخة موقوفة بمصير «تُعاد الدراسة» (حتى حد النبضة، والمهمة
      // move_to_successor_version تكمل الباقي). خارج معاملة النشر: تعذر النقل لا يلغي النشر، وتعيده المهمة.
      let movedCount = 0;
      if (window.immediate) {
        try {
          // المنفّذ يقطع الآن إلى ثانية كاملة، وبداية النسخة الجديدة المخزّنة قد تحمل كسر ثانية أو تُقرَّب للأعلى، فيُنقل عند أول ثانية كاملة
          // لا تسبقها، وإلا رأى النقل النسخة القديمة ما زالت سارية في ثانية النشر نفسها.
          const stored = (
            await db
              .select({ effectiveFrom: criteriaPolicyVersions.effectiveFrom })
              .from(criteriaPolicyVersions)
              .where(eq(criteriaPolicyVersions.id, input.versionId))
              .limit(1)
          )[0]?.effectiveFrom;
          const moveAt = new Date(
            Math.ceil(Math.max(Date.now(), stored?.getTime() ?? 0) / 1000) * 1000
          );
          movedCount = (
            await moveApplicationsToSuccessor(db, {
              now: moveAt,
              limit: DEFAULT_JOB_BATCH_LIMIT,
              supportTypeId,
            })
          ).moved;
        } catch (error) {
          console.error(
            "[criteria.publish] تعذر نقل الطلبات المنتظرة بعد النشر؛ تكمله المهمة المجدولة:",
            safeErrorText(error)
          );
        }
      }
      const movedNote =
        movedCount > 0
          ? ` وانتقل إليها ${applicationsCountAr(movedCount)} كانت تنتظر النسخة الجديدة.`
          : "";
      // الرسالة برقم النسخة واسم معيارها لا بمعرّف الصف.
      const replaced = replacedVersionId
        ? ((
            await db
              .select({
                versionNumber: criteriaPolicyVersions.versionNumber,
                policyName: criteriaPolicies.name,
              })
              .from(criteriaPolicyVersions)
              .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
              .where(eq(criteriaPolicyVersions.id, replacedVersionId))
              .limit(1)
          )[0] ?? null)
        : null;
      if (!window.immediate)
        return {
          success: true,
          scheduled: true,
          replacedVersionId: null,
          effectiveFrom: window.from,
          effectiveTo: window.to,
          contentHash,
          message: `نُشرت النسخة مجدولة: تسري من ${riyadh(window.from)}${window.to ? ` حتى ${riyadh(window.to)}` : ""}. تبقى النسخة الحالية نشطة إلى ذلك الموعد، والطلبات التي تُقدَّم قبله تُقرأ بها.`,
        };
      return {
        success: true,
        scheduled: false,
        replacedVersionId,
        movedCount,
        effectiveFrom: window.from,
        effectiveTo: window.to,
        contentHash,
        message:
          (replacedVersionId
            ? `نُشرت النسخة الجديدة وأوقفت ${replaced ? `النسخة ${replaced.versionNumber} من «${replaced.policyName}»` : "النسخة السابقة"} لهذا النوع حتى لا تتداخل قراءتان للطلب نفسه.`
            : "نُشرت أول نسخة نشطة لهذا النوع من الدعم.") + movedNote,
      };
    }),

  /** وقف القبول على نسخة منشورة: T02 يتوقف بـ intake_suspended. تكرار المدخل نفسه لا يكتب شيئًا. */
  // المصير الافتراضي «تُعاد دراسة الطلبات القائمة على النسخة التالية»، وصار فعليًا (server/workflow/versionMove.ts).
  suspendIntake: permissionProcedure("policy.publish")
    .input(
      z.object({
        versionId: positiveId,
        note: z.string().trim().min(5).max(2000),
        existingFilesDisposition: z
          .enum(EXISTING_FILES_DISPOSITIONS)
          .default(DEFAULT_EXISTING_FILES_DISPOSITION),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const { version } = await loadVersion(db, input.versionId);
      if (version.status !== "published")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "يُوقف القبول على نسخة منشورة فقط؛ المسودة والنسخة المتقاعدة لا تقبلان طلبات أصلًا.",
        });
      return db.transaction(async tx => {
        const now = new Date();
        const updated = await tx
          .update(criteriaPolicyVersions)
          .set({
            intakeSuspendedAt: now,
            intakeSuspendedByUserId: ctx.user.id,
            intakeSuspensionNote: input.note,
            existingFilesDisposition: input.existingFilesDisposition,
          })
          .where(
            and(
              eq(criteriaPolicyVersions.id, input.versionId),
              eq(criteriaPolicyVersions.status, "published"),
              isNull(criteriaPolicyVersions.intakeSuspendedAt)
            )
          );
        if (affectedRows(updated) === 1) {
          await audit(tx, {
            actorUserId: ctx.user.id,
            eventType: "policy_intake_suspended",
            entityType: "criteria_policy_version",
            entityId: input.versionId,
            message: "أُوقف القبول على نسخة السياسة.",
            metadata: {
              idempotencyKey: input.idempotencyKey,
              note: input.note,
              existingFilesDisposition: input.existingFilesDisposition,
            },
          });
          return {
            success: true,
            alreadySuspended: false,
            message:
              input.existingFilesDisposition === "reassess_on_successor"
                ? "أُوقف القبول على هذه النسخة. لا تُقبل طلبات جديدة عليها، والطلبات القائمة التي لم يصدر فيها قرار تنتظر النسخة التالية ثم تنتقل إليها."
                : "أُوقف القبول على هذه النسخة. لا تُقبل طلبات جديدة عليها حتى الاستئناف، وتكمل الطلبات القائمة عليها.",
          };
        }
        const current = (
          await tx
            .select()
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, input.versionId))
            .limit(1)
        )[0];
        if (
          current?.intakeSuspendedAt &&
          current.intakeSuspensionNote === input.note &&
          current.existingFilesDisposition === input.existingFilesDisposition
        )
          return {
            success: true,
            alreadySuspended: true,
            message: "القبول موقوف على هذه النسخة بالفعل.",
          };
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "القبول موقوف على هذه النسخة بالفعل بملاحظة أو مصير مختلفين. استأنفه أولًا ثم أوقفه بالإعداد الجديد.",
        });
      });
    }),

  resumeIntake: permissionProcedure("policy.publish")
    .input(
      z.object({
        versionId: positiveId,
        note: z.string().trim().max(2000).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      await loadVersion(db, input.versionId);
      return db.transaction(async tx => {
        // لا يُستأنف القبول على نسخة انتهى سريانها (متقاعدة أو سرت بعدها نسخة تالية)؛ طلباتها القائمة انتقلت أو تنتقل إلى الجديدة.
        const current = (
          await tx
            .select()
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, input.versionId))
            .limit(1)
            .for("update")
        )[0];
        const ended =
          current &&
          current.intakeSuspendedAt &&
          (current.status === "retired" ||
            (current.effectiveTo !== null && current.effectiveTo.getTime() <= Date.now()));
        if (ended)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              effectiveDisposition(current) === "reassess_on_successor"
                ? "انتهى سريان هذه النسخة، والطلبات القائمة عليها انتقلت أو تنتقل إلى النسخة الجديدة."
                : "انتهى سريان هذه النسخة، فلا يُستأنف القبول عليها.",
          });
        const updated = await tx
          .update(criteriaPolicyVersions)
          .set({
            intakeSuspendedAt: null,
            intakeSuspendedByUserId: null,
            intakeSuspensionNote: null,
            existingFilesDisposition: null,
          })
          .where(
            and(
              eq(criteriaPolicyVersions.id, input.versionId),
              isNotNull(criteriaPolicyVersions.intakeSuspendedAt)
            )
          );
        if (affectedRows(updated) !== 1)
          return {
            success: true,
            alreadyActive: true,
            message: "القبول قائم على هذه النسخة؛ لم يتغير شيء.",
          };
        await audit(tx, {
          actorUserId: ctx.user.id,
          eventType: "policy_intake_resumed",
          entityType: "criteria_policy_version",
          entityId: input.versionId,
          message: "استؤنف القبول على نسخة السياسة.",
          metadata: { idempotencyKey: input.idempotencyKey, note: input.note ?? null },
        });
        return {
          success: true,
          alreadyActive: false,
          message: "استؤنف القبول على هذه النسخة، وتكمل الطلبات القائمة دراستها عليها.",
        };
      });
    }),

  /** قاعدة اختيار النسخة للمنتج: السجل، والسارية الآن (الافتراضي «تاريخ التقديم» لمنتج بلا صف). */
  versionRules: permissionProcedure("policy.read")
    .input(z.object({ supportTypeId: positiveId }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      const rules = await db
        .select()
        .from(supportTypeVersionRules)
        .where(eq(supportTypeVersionRules.supportTypeId, input.supportTypeId))
        .orderBy(desc(supportTypeVersionRules.effectiveFrom), desc(supportTypeVersionRules.id));
      return {
        rules,
        current: await selectVersionRule(db, {
          supportTypeId: input.supportTypeId,
          submittedAt: new Date(),
        }),
        defaultRule: DEFAULT_VERSION_SELECTION_RULE,
      };
    }),

  /**
   * قاعدة جديدة تسري للمستقبل فقط، بعد آخر قاعدة مسجلة، وتغلق السارية عند بدايتها. القاعدة 5 بدلالتها: من أنشأ أو حرر نسخة قائمة لهذا
   * المنتج (مسودة أو منشورة) لا يغيّر قاعدة اختيار نسخه. تكرار المدخل نفسه لا يكتب صفًا جديدًا.
   */
  setVersionRule: permissionProcedure("policy.publish")
    .input(
      z.object({
        supportTypeId: positiveId,
        rule: z.enum(VERSION_SELECTION_RULES),
        effectiveFrom: z.date(),
        documentReference: z.string().trim().min(3).max(255),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const type = (
        await db
          .select({ id: supportTypes.id })
          .from(supportTypes)
          .where(eq(supportTypes.id, input.supportTypeId))
          .limit(1)
      )[0];
      if (!type) throw new TRPCError({ code: "NOT_FOUND", message: "نوع الدعم غير موجود." });
      if (input.effectiveFrom.getTime() <= Date.now())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "تسري قاعدة اختيار النسخة في المستقبل فقط؛ لا تتغير قاعدة طلب قُدّم بالفعل.",
        });
      const authored = await db
        .select({
          id: criteriaPolicyVersions.id,
          createdByUserId: criteriaPolicyVersions.createdByUserId,
          updatedByUserId: criteriaPolicyVersions.updatedByUserId,
        })
        .from(criteriaPolicyVersions)
        .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
        .where(
          and(
            eq(criteriaPolicies.supportTypeId, input.supportTypeId),
            inArray(criteriaPolicyVersions.status, ["draft", "published"]),
            or(
              eq(criteriaPolicyVersions.createdByUserId, ctx.user.id),
              eq(criteriaPolicyVersions.updatedByUserId, ctx.user.id)
            )
          )
        );
      if (authored.length)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "أنشأت أو حررت نسخة قائمة لهذا البرنامج، فلا تضع قاعدة اختيار نسخه (فصل الواجبات). يضعها صاحب اعتماد آخر.",
        });
      return db.transaction(async tx => {
        await lockSupportType(tx, input.supportTypeId);
        const rows = await tx
          .select()
          .from(supportTypeVersionRules)
          .where(eq(supportTypeVersionRules.supportTypeId, input.supportTypeId));
        const same = rows.find(
          row =>
            row.rule === input.rule &&
            row.effectiveFrom.getTime() === input.effectiveFrom.getTime() &&
            row.documentReference === input.documentReference &&
            row.setByUserId === ctx.user.id
        );
        if (same)
          return {
            success: true,
            ruleId: same.id,
            alreadyRecorded: true,
            message: "سُجلت هذه القاعدة من قبل؛ لم يتغير شيء.",
          };
        const later = rows.find(
          row => row.effectiveFrom.getTime() >= input.effectiveFrom.getTime()
        );
        if (later)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `توجد قاعدة تسري من ${riyadh(later.effectiveFrom)}؛ القاعدة الجديدة تبدأ بعد آخر قاعدة مسجلة.`,
          });
        const containing = rows.find(
          row =>
            row.effectiveFrom.getTime() <= input.effectiveFrom.getTime() &&
            (!row.effectiveTo || row.effectiveTo.getTime() > input.effectiveFrom.getTime())
        );
        if ((containing?.rule ?? DEFAULT_VERSION_SELECTION_RULE) === input.rule)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "هذه القاعدة سارية بالفعل في ذلك الموعد؛ لا حاجة إلى صف جديد.",
          });
        if (containing)
          await tx
            .update(supportTypeVersionRules)
            .set({ effectiveTo: input.effectiveFrom })
            .where(eq(supportTypeVersionRules.id, containing.id));
        const created = await tx.insert(supportTypeVersionRules).values({
          supportTypeId: input.supportTypeId,
          rule: input.rule,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: null,
          documentReference: input.documentReference,
          setByUserId: ctx.user.id,
        });
        const ruleId = Number(created[0].insertId);
        await audit(tx, {
          actorUserId: ctx.user.id,
          eventType: "version_rule_set",
          entityType: "support_type",
          entityId: input.supportTypeId,
          message: "سُجلت قاعدة اختيار نسخة جديدة للبرنامج تسري للمستقبل.",
          metadata: {
            ruleId,
            rule: input.rule,
            effectiveFrom: input.effectiveFrom.toISOString(),
            documentReference: input.documentReference,
            closedRuleId: containing?.id ?? null,
            idempotencyKey: input.idempotencyKey,
          },
        });
        return {
          success: true,
          ruleId,
          alreadyRecorded: false,
          message: `تسري القاعدة الجديدة من ${riyadh(input.effectiveFrom)} على الطلبات المقدمة بعد ذلك.`,
        };
      });
    }),

  // مصنع البرامج (criteria.factory.ts).
  ...criteriaFactoryProcedures({ draftSaveIssue }),
});
