import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { getTableColumns } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  fieldDefinitions,
  systemAuditEvents,
} from "../../drizzle/schema";
import { ANSWER_TYPES, type FieldCard } from "@shared/rules/programFields";
import type { FieldOptionV2 } from "@shared/rules/dictionaryV2";
import {
  FIELD_DEFINITION_KINDS,
  FIELD_SUBJECTS,
  type FieldDefinitionKind,
} from "@shared/workflow/versioning";
import { getDb, type DbOrTx } from "../db";
import { permissionProcedure, publicProcedure, router } from "../_core/trpc";
import {
  DEFAULT_MONEY_VALUE_SCHEMA,
  FieldChangeConflict,
  classifyFieldChange,
  deriveFieldKind,
  fieldChangeMeaningLabelsAr,
  effectiveAnswerType,
  fieldUsageOf,
  validateFieldDefinition,
  type FieldSnapshot,
  type FieldUsage,
  type FieldValueSchema,
} from "../domain/fieldDictionary";
import { canonicalJson, idempotencyKeyInput } from "../workflow/contract";

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

const optionInput = z
  .object({
    id: z.string().trim().min(1).max(64),
    labelAr: z.string().trim().min(1).max(180),
    isOther: z.boolean().optional(),
  })
  .strict();
const valueSchemaInput = z
  .object({
    type: z.enum(["integer", "decimal", "boolean", "date", "text"]),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    precision: z.number().int().min(0).max(6).optional(),
    currency: z.string().trim().length(3).optional(),
    period: z.string().trim().max(32).optional(),
    unit: z.string().trim().max(32).optional(),
  })
  .strict();
const cardText = z.string().trim().min(1).max(500);
/** بطاقة الحقل. الإغلاق افتراضي: لا prefillable ولا sensitivity إلا إذا ذُكرتا صراحة (shared/rules/programFields.ts). */
const cardInput = z
  .object({
    purposeAr: cardText.optional(),
    sourceAr: cardText.optional(),
    audienceAr: cardText.optional(),
    correctionAr: cardText.optional(),
    sensitivity: z.enum(["normal", "personal", "sensitive"]).optional(),
    validityDays: z.number().int().positive().max(36_500).nullable().optional(),
    prefillable: z.boolean().optional(),
  })
  .strict();

const fieldInput = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-zA-Z0-9_]{2,95}$/, "رمز الربط الداخلي غير صالح.")
    .optional(),
  name: z.string().trim().min(3).max(180),
  description: z.string().trim().min(8).max(1200),
  /** يُشتق من answerType إن غاب. يلزم واحد منهما على الأقل. */
  kind: z.enum(FIELD_DEFINITION_KINDS).optional(),
  answerType: z.enum(ANSWER_TYPES).optional(),
  unitLabel: z.string().trim().max(80).optional(),
  defaultStage: z.enum(["applicant", "review", "committee"]),
  options: z.array(optionInput).max(60).optional(),
  valueSchema: valueSchemaInput.optional(),
  subject: z.enum(FIELD_SUBJECTS).optional(),
  card: cardInput.optional(),
});

const updateFieldInput = z.object({
  fieldId: z.number().int().positive(),
  idempotencyKey: idempotencyKeyInput,
  /** سبب التغيير إلزامي: يدخل سجل التدقيق. */
  reason: z.string().trim().min(5).max(1000),
  name: z.string().trim().min(3).max(180).optional(),
  description: z.string().trim().min(8).max(1200).optional(),
  unitLabel: z.string().trim().max(80).nullable().optional(),
  defaultStage: z.enum(["applicant", "review", "committee"]).optional(),
  answerType: z.enum(ANSWER_TYPES).optional(),
  /** استبدال كامل لقائمة الخيارات: المضاف يُعاد معه المسودات المتأثرة، والمحذوف يُرفض على مفتاح تستعمله نسخة منشورة. */
  options: z.array(optionInput).max(60).optional(),
  valueSchema: valueSchemaInput.nullable().optional(),
  subject: z.enum(FIELD_SUBJECTS).nullable().optional(),
  card: cardInput.nullable().optional(),
});

/**
 * مفاهيم البداية لجهة جديدة: مفاتيح قالب البداية نفسها (server/rules/v1/templates.ts)، وكل مفهوم بنوع إجابته وبطاقته الكاملة
 * (الغرض والمصدر والجمهور والتصحيح والحساسية والتعبئة المسبقة)، ولحقلي الاختيار خياراتهما. التعريف يطابق مفهوم البرامج النموذجية بالمفتاح نفسه
 * (scripts/samples/samplePrograms.ts SAMPLE_CONCEPTS وSAMPLE_RULE_ONLY_CONCEPTS)، ويحرسه policyCatalog.test.ts. ولا يوضع هنا «نوع السكن» (housingType):
 * لا يقرؤه قالب ولا برنامج، ويلتبس بـ«وضع السكن»؛ والقالب يقرأ «ملكية السكن» (housingOwnership). التهيئة لا تكتب فوق صف موجود.
 * «نتيجة تصويت اللجنة» هنا لأن عامل التصويت في القالب يشترط مفهومه في القاموس (policyValidation.ts)، وتدخله اللجنة فلا خيارات له هنا.
 */
const STARTER_CORRECTION_AR =
  "يصحح المتقدم إجابته قبل التقديم، ويصححها الباحث بعد التحقق بسبب مسجل.";
const STARTER_AUDIENCE_AR = {
  personal: "الباحث ولجنة الدراسة، ويُحجب عن غيرهم.",
  sensitive: "الباحث ولجنة الدراسة فقط، ويُحجب عن غيرهم.",
} as const;
const starterCard = (
  purposeAr: string,
  sourceAr: string,
  sensitivity: "personal" | "sensitive"
): FieldCard => ({
  purposeAr,
  sourceAr,
  audienceAr: STARTER_AUDIENCE_AR[sensitivity],
  correctionAr: STARTER_CORRECTION_AR,
  sensitivity,
  prefillable: false,
});
type StarterField = {
  key: string;
  name: string;
  description: string;
  kind: FieldDefinitionKind;
  answerType: (typeof ANSWER_TYPES)[number] | null;
  unitLabel: string | null;
  defaultStage: "applicant" | "review" | "committee";
  options: FieldOptionV2[] | null;
  valueSchema: FieldValueSchema | null;
  card: FieldCard;
};
export const STARTER_FIELDS: readonly StarterField[] = [
  {
    key: "monthlyIncome",
    name: "إجمالي الدخل الشهري",
    description:
      "الدخل الشهري الإجمالي للمتقدم بالريال كما يصرّح به في الطلب، ويُتحقق منه من المستندات.",
    kind: "numeric_band",
    answerType: "money",
    unitLabel: "ريال",
    defaultStage: "applicant",
    options: null,
    valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR", period: "monthly" },
    card: starterCard(
      "تقدير الاحتياج وتحديد شريحة الدخل.",
      "يُدخلها المتقدم في طلبه، ويتحقق منها الباحث من المستندات.",
      "sensitive"
    ),
  },
  {
    key: "dependents",
    name: "عدد المعالين",
    description:
      "عدد الأشخاص الذين تعتمد معيشتهم على المتقدم وفق تعريف الجهة، ولا يشمل المتقدم نفسه.",
    kind: "numeric_band",
    answerType: "integer",
    unitLabel: "شخص",
    defaultStage: "applicant",
    options: null,
    valueSchema: { type: "integer", min: 0 },
    card: starterCard("تقدير الاحتياج ومبلغ الدعم.", "يُدخلها المتقدم في طلبه.", "personal"),
  },
  {
    key: "age",
    name: "عمر المتقدم",
    description: "عمر المتقدم بالسنوات، يكتبه رقمًا ولا يُحسب من تاريخ الميلاد.",
    kind: "numeric_band",
    answerType: "integer",
    unitLabel: "سنة",
    defaultStage: "applicant",
    options: null,
    valueSchema: { type: "integer", min: 0 },
    card: starterCard("تقدير الاحتياج وفق شرائح العمر.", "يُدخلها المتقدم في طلبه.", "personal"),
  },
  {
    key: "housingOwnership",
    name: "ملكية السكن",
    description: "وضع ملكية سكن الأسرة: إيجار، أو مشترى بالتقسيط، أو ملك.",
    kind: "select",
    answerType: "single_choice",
    unitLabel: null,
    defaultStage: "applicant",
    options: [
      { id: "rent", labelAr: "إيجار" },
      { id: "installment", labelAr: "مشترى بالتقسيط" },
      { id: "owned", labelAr: "ملك" },
    ],
    valueSchema: null,
    card: starterCard("تقدير الاحتياج للسكن.", "يُدخلها المتقدم في طلبه.", "personal"),
  },
  {
    key: "healthStatus",
    name: "الحالة الصحية في الأسرة",
    description: "الحالة الصحية في الأسرة: إعاقة أو مرض مزمن أو سليم. يسجلها الباحث بعد التحقق.",
    kind: "select",
    answerType: "single_choice",
    unitLabel: null,
    defaultStage: "review",
    options: [
      { id: "disability", labelAr: "إعاقة" },
      { id: "chronic", labelAr: "مرض مزمن" },
      { id: "healthy", labelAr: "سليم" },
    ],
    valueSchema: null,
    card: starterCard("تقدير الاحتياج الصحي.", "يسجلها الباحث بعد التحقق.", "sensitive"),
  },
  {
    key: "committeeVote",
    name: "نتيجة تصويت اللجنة",
    description:
      "النتيجة الجماعية المسجلة بعد الدراسة وتستخدم في مرحلة القرار فقط، ولا يجيب عنها المتقدم.",
    kind: "select",
    answerType: null,
    unitLabel: null,
    defaultStage: "committee",
    options: null,
    valueSchema: null,
    card: {
      purposeAr: "تسجيل نتيجة التصويت لمرحلة القرار.",
      sourceAr: "تسجلها اللجنة بعد التصويت على الطلب.",
      audienceAr: "الباحث ولجنة الدراسة.",
      correctionAr: "لا يصححها المتقدم؛ تُسجَّل من اللجنة.",
      sensitivity: "personal",
      prefillable: false,
    },
  },
];
/** عدد المفاهيم بعبارة عربية سليمة: «مفهوم واحد» و«مفهومان» و«3 مفاهيم» و«11 مفهومًا». */
function conceptsCountAr(count: number): string {
  if (count === 1) return "مفهوم واحد";
  if (count === 2) return "مفهومان";
  if (count >= 3 && count <= 10) return `${count} مفاهيم`;
  return `${count} مفهومًا`;
}

/** أعمدة القراءة العامة: كل شيء عدا البطاقة (المصدر والجمهور والحساسية لا تخرج لزائر). */
const { card: _card, ...PUBLIC_FIELD_COLUMNS } = getTableColumns(fieldDefinitions);

const DICTIONARY_EVENT_CREATED = "dictionary_field_created";
const DICTIONARY_EVENT_UPDATED = "dictionary_field_updated";
const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const optionsOf = (value: unknown): FieldOptionV2[] =>
  Array.isArray(value) ? (value as FieldOptionV2[]) : [];
const valueSchemaOf = (value: unknown): FieldValueSchema | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as FieldValueSchema) : null;
const cleanOptions = (
  options: ReadonlyArray<{ id: string; labelAr: string; isOther?: boolean }>
): FieldOptionV2[] =>
  options.map(option =>
    option.isOther
      ? { id: option.id, labelAr: option.labelAr, isOther: true }
      : { id: option.id, labelAr: option.labelAr }
  );
const cleanCard = (card: z.infer<typeof cardInput>): FieldCard =>
  Object.fromEntries(Object.entries(card).filter(([, value]) => value !== undefined)) as FieldCard;

async function loadUsage(db: DbOrTx, key: string): Promise<FieldUsage> {
  const rows = await db
    .select({
      versionId: criteriaPolicyVersions.id,
      policyId: criteriaPolicyVersions.policyId,
      policyName: criteriaPolicies.name,
      versionNumber: criteriaPolicyVersions.versionNumber,
      status: criteriaPolicyVersions.status,
      fieldSchema: criteriaPolicyVersions.fieldSchema,
      ruleSchema: criteriaPolicyVersions.ruleSchema,
      benefitSourceFieldKey: benefitRules.sourceFieldKey,
    })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
    .leftJoin(benefitRules, eq(benefitRules.policyVersionId, criteriaPolicyVersions.id));
  return fieldUsageOf(key, rows);
}

export const policyCatalogRouter = router({
  /** عامة، بلا بطاقة الحقل. */
  listFields: publicProcedure.query(async () => {
    const db = await requiredDb();
    return db
      .select(PUBLIC_FIELD_COLUMNS)
      .from(fieldDefinitions)
      .where(eq(fieldDefinitions.isActive, 1))
      .orderBy(asc(fieldDefinitions.name));
  }),
  /** القاموس كاملًا بالبطاقة ونوع الإجابة الفعلي (policy.read لقارئ السياسات أو dictionary.manage لمديره). */
  listFieldCards: permissionProcedure("policy.read", "dictionary.manage").query(async () => {
    const db = await requiredDb();
    const rows = await db
      .select()
      .from(fieldDefinitions)
      .where(eq(fieldDefinitions.isActive, 1))
      .orderBy(asc(fieldDefinitions.name));
    return rows.map(row => ({ ...row, effectiveAnswerType: effectiveAnswerType(row) }));
  }),
  /** أين يُستعمل المفهوم: النسخ والحقول والعوامل والشروط (بطاقة «يُستعمل في أي قرار»). */
  fieldUsage: permissionProcedure("policy.read")
    .input(z.object({ key: z.string().trim().min(1).max(96) }))
    .query(async ({ input }) => {
      const db = await requiredDb();
      return loadUsage(db, input.key);
    }),
  createField: permissionProcedure("dictionary.manage")
    .input(fieldInput)
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const answerType = input.answerType ?? null;
      const kind: FieldDefinitionKind | undefined =
        input.kind ?? (answerType ? deriveFieldKind(answerType) : undefined);
      if (!kind)
        throw new TRPCError({ code: "BAD_REQUEST", message: "حدّد نوع المفهوم أو نوع الإجابة." });
      const options = input.options?.length ? cleanOptions(input.options) : null;
      const valueSchema =
        input.valueSchema ?? (answerType === "money" ? DEFAULT_MONEY_VALUE_SCHEMA : null);
      const problem = validateFieldDefinition({ kind, answerType, options, valueSchema });
      if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
      try {
        const key = input.key ?? `field_${nanoid(12)}`;
        const id = await db.transaction(async tx => {
          const created = await tx.insert(fieldDefinitions).values({
            key,
            name: input.name,
            description: input.description,
            kind,
            answerType,
            unitLabel: input.unitLabel || null,
            defaultStage: input.defaultStage,
            options,
            valueSchema,
            subject: input.subject ?? null,
            card: input.card ? cleanCard(input.card) : null,
            createdByUserId: ctx.user.id,
          });
          const fieldId = Number(created[0].insertId);
          await tx.insert(systemAuditEvents).values({
            actorUserId: ctx.user.id,
            eventType: DICTIONARY_EVENT_CREATED,
            entityType: "field_definition",
            entityId: fieldId,
            message: `أُضيف مفهوم «${input.name}» إلى قاموس المفاهيم.`,
            metadata: {
              key,
              kind,
              answerType,
              optionCount: options?.length ?? 0,
              hasCard: Boolean(input.card),
            },
          });
          return fieldId;
        });
        return {
          id,
          message: `أضيف مفهوم «${input.name}» إلى قاموس المفاهيم. يمكن ربطه بالسياسات دون تكرار تعريفه.`,
        };
      } catch (error) {
        if (String(error).includes("Duplicate"))
          throw new TRPCError({
            code: "CONFLICT",
            message: "يوجد مفهوم أو رمز داخلي مطابق بالفعل. غيّر الاسم أو راجع القاموس قبل الإضافة.",
          });
        throw error;
      }
    }),
  /**
   * تعديل مفهوم: «لا يُعاد تعريف المفهوم بصمت».
   *  - تعديل العرض (الاسم، الوحدة، البطاقة، تسمية خيار، المرحلة الافتراضية): مسموح بسبب وتدقيق.
   *  - تعديل المعنى (الوصف، نوع الإجابة، شكل القيمة، الموضوع، «أخرى»، حذف خيار) على مفتاح تستعمله نسخة منشورة أو متقاعدة: CONFLICT يحمل سجل الأثر
   *    (data.fieldUsage) ويُوجَّه المسؤول إلى مفهوم جديد. على مفتاح لا تستعمله إلا مسودات أو لا شيء: مسموح، وتُعاد المسودات المتأثرة.
   *  - إضافة خيار مسموحة، وتُعاد المسودات المفتوحة التي تستعمل المفتاح (ستُظهر dictionary_options_undeclared حتى تعلن الخيار): لا كسر صامت.
   *  - المفتاح لا يتغير. تكرار المفتاح نفسه بالمدخل نفسه يعيد النتيجة المحفوظة؛ بمدخل مختلف CONFLICT.
   */
  updateField: permissionProcedure("dictionary.manage")
    .input(updateFieldInput)
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const { idempotencyKey, reason, fieldId, ...changes } = input;
      const inputHash = sha256({ fieldId, reason, changes });
      return db.transaction(async tx => {
        const row = (
          await tx
            .select()
            .from(fieldDefinitions)
            .where(eq(fieldDefinitions.id, fieldId))
            .limit(1)
            .for("update")
        )[0];
        if (!row)
          throw new TRPCError({ code: "NOT_FOUND", message: "المفهوم غير موجود في القاموس." });
        const prior = (
          await tx
            .select({
              eventType: systemAuditEvents.eventType,
              entityId: systemAuditEvents.entityId,
              metadata: systemAuditEvents.metadata,
            })
            .from(systemAuditEvents)
            .where(
              and(
                eq(systemAuditEvents.actorUserId, ctx.user.id),
                sql`JSON_UNQUOTE(JSON_EXTRACT(${systemAuditEvents.metadata}, '$.idempotencyKey')) = ${idempotencyKey}`
              )
            )
            .limit(1)
        )[0];
        if (prior) {
          const metadata = (prior.metadata ?? {}) as {
            inputHash?: string;
            result?: Record<string, unknown>;
          };
          if (
            prior.eventType !== DICTIONARY_EVENT_UPDATED ||
            prior.entityId !== fieldId ||
            metadata.inputHash !== inputHash
          )
            throw new TRPCError({
              code: "CONFLICT",
              message: "مفتاح منع التكرار استُعمل لإجراء أو مدخل مختلف. أعد تحميل الصفحة.",
            });
          return { ...(metadata.result ?? {}), replayed: true };
        }
        const kind = row.kind as FieldDefinitionKind;
        const beforeOptions = optionsOf(row.options);
        const beforeAnswerType = effectiveAnswerType({
          kind,
          answerType: row.answerType,
          valueSchema: row.valueSchema,
        });
        const nextValueSchema =
          changes.valueSchema !== undefined ? changes.valueSchema : row.valueSchema;
        const nextOptions =
          changes.options !== undefined ? cleanOptions(changes.options) : beforeOptions;
        const nextAnswerType = effectiveAnswerType({
          kind,
          answerType: changes.answerType ?? row.answerType ?? null,
          valueSchema: nextValueSchema,
        });
        const before: FieldSnapshot = {
          name: row.name,
          description: row.description,
          unitLabel: row.unitLabel,
          defaultStage: row.defaultStage,
          answerType: beforeAnswerType,
          valueSchema: row.valueSchema ?? null,
          subject: row.subject ?? null,
          options: beforeOptions,
          card: (row.card ?? null) as FieldCard | null,
        };
        const after: FieldSnapshot = {
          name: changes.name ?? row.name,
          description: changes.description ?? row.description,
          unitLabel: changes.unitLabel !== undefined ? changes.unitLabel || null : row.unitLabel,
          defaultStage: changes.defaultStage ?? row.defaultStage,
          answerType: nextAnswerType,
          valueSchema: nextValueSchema ?? null,
          subject: changes.subject !== undefined ? changes.subject : (row.subject ?? null),
          options: nextOptions,
          card:
            changes.card !== undefined
              ? changes.card
                ? cleanCard(changes.card)
                : null
              : ((row.card ?? null) as FieldCard | null),
        };
        const classification = classifyFieldChange(before, after);
        if (
          !classification.display.length &&
          !classification.meaning.length &&
          !classification.addedOptions.length
        )
          return {
            changed: false,
            display: [],
            meaning: [],
            addedOptions: [],
            removedOptions: [],
            affectedDrafts: [] as FieldUsage["versions"],
          };
        const problem = validateFieldDefinition({
          kind,
          answerType: changes.answerType ?? row.answerType ?? null,
          options: nextOptions.length ? nextOptions : null,
          valueSchema: valueSchemaOf(after.valueSchema),
        });
        if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
        const usage = await loadUsage(tx, row.key);
        const inForceCount = usage.publishedCount + usage.retiredCount;
        if (classification.meaning.length && inForceCount > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            // أسماء عربية لما تغيّر من المعنى؛ الرموز في metadata التدقيق وحده.
            message: `لا يمكن تعديل معنى المفهوم «${row.name}» (${fieldChangeMeaningLabelsAr(classification.meaning, nextOptions).join("، ")}) لأن ${inForceCount} نسخة غير مسودة تستعمله (منشورة: ${usage.publishedCount}، متقاعدة ما زالت تحكم طلبات مثبتة عليها: ${usage.retiredCount}). أنشئ مفهومًا جديدًا بالمعنى الجديد بدل إعادة تعريف القائم بصمت؛ التسمية وصياغة نصوص البطاقة (الغرض والمصدر والتصحيح) وإضافة الخيارات وحدها مسموحة؛ حساسية البطاقة والتعبئة المسبقة والصلاحية والجمهور تغيير معنى.`,
            cause: new FieldChangeConflict("fieldUsage", usage),
          });
        }
        const affectedDrafts =
          classification.addedOptions.length ||
          classification.removedOptions.length ||
          classification.meaning.length
            ? usage.versions.filter(version => version.status === "draft")
            : [];
        const set: Partial<typeof fieldDefinitions.$inferInsert> = {};
        if (changes.name !== undefined) set.name = changes.name;
        if (changes.description !== undefined) set.description = changes.description;
        if (changes.unitLabel !== undefined) set.unitLabel = changes.unitLabel || null;
        if (changes.defaultStage !== undefined) set.defaultStage = changes.defaultStage;
        // يُقارن بالعمود المحفوظ لا بالنوع المشتق: صف قديم (NULL) يُشتق منه money ثم يتغير شكل قيمته يجب أن يحفظ money صراحةً.
        if (changes.answerType !== undefined && changes.answerType !== row.answerType)
          set.answerType = changes.answerType;
        if (changes.valueSchema !== undefined) set.valueSchema = changes.valueSchema;
        if (changes.subject !== undefined) set.subject = changes.subject;
        if (changes.options !== undefined) set.options = nextOptions.length ? nextOptions : null;
        if (changes.card !== undefined) set.card = changes.card ? cleanCard(changes.card) : null;
        await tx.update(fieldDefinitions).set(set).where(eq(fieldDefinitions.id, fieldId));
        const changedKeys = (
          [
            "name",
            "description",
            "unitLabel",
            "defaultStage",
            "answerType",
            "valueSchema",
            "subject",
            "options",
            "card",
          ] as const
        ).filter(
          name => canonicalJson(before[name] ?? null) !== canonicalJson(after[name] ?? null)
        );
        const auditBefore = Object.fromEntries(changedKeys.map(name => [name, before[name]]));
        const auditAfter = Object.fromEntries(changedKeys.map(name => [name, after[name]]));
        const result = {
          changed: true,
          display: classification.display,
          meaning: classification.meaning,
          addedOptions: classification.addedOptions,
          removedOptions: classification.removedOptions,
          affectedDrafts,
        };
        await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: DICTIONARY_EVENT_UPDATED,
          entityType: "field_definition",
          entityId: fieldId,
          message: `عُدّل مفهوم «${row.name}» في قاموس المفاهيم.`,
          metadata: {
            idempotencyKey,
            inputHash,
            key: row.key,
            reason,
            display: classification.display,
            meaning: classification.meaning,
            addedOptions: classification.addedOptions,
            removedOptions: classification.removedOptions,
            nameBefore: before.name,
            nameAfter: after.name,
            before: auditBefore,
            after: auditAfter,
            publishedUsage: usage.publishedCount,
            retiredUsage: usage.retiredCount,
            affectedDraftVersionIds: affectedDrafts.map(version => version.versionId),
            result,
          },
        });
        return result;
      });
    }),
  bootstrapStarterFields: permissionProcedure("dictionary.manage").mutation(async ({ ctx }) => {
    const db = await requiredDb();
    let added = 0;
    for (const field of STARTER_FIELDS) {
      const existing = await db
        .select({ id: fieldDefinitions.id })
        .from(fieldDefinitions)
        .where(eq(fieldDefinitions.key, field.key))
        .limit(1);
      if (existing[0]) continue;
      await db.insert(fieldDefinitions).values({ ...field, createdByUserId: ctx.user.id });
      added += 1;
    }
    return {
      added,
      message: added
        ? `أُضيف إلى قاموس المفاهيم ${conceptsCountAr(added)} من مفاهيم البداية. يمكن استعمالها في البرامج الجديدة.`
        : "مفاهيم البداية موجودة في قاموس المفاهيم بالفعل.",
    };
  }),
});
