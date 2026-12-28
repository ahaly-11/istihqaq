import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  policySources,
  supportTypes,
} from "../../drizzle/schema";
import { buildTemplateDraft, templateParamsSchema } from "@shared/programTemplates";
import { withV2DraftWorkflowDefaults } from "@shared/workflow/workflowConfig";
import { benefitRuleFields } from "./benefits";
import { policyContentHash } from "../domain/policyVersioning";
import { permissionProcedure } from "../_core/trpc";
import { idempotencyKeyInput } from "../workflow/contract";
import {
  classificationExceptionsOf,
  rebuildTableCells,
  type ClassificationException,
} from "@shared/rules/tableEdit";
import type { LookupTableV2, RuleSchemaV2 } from "../rules/v2/evaluate";
import { resealTable, tableFindings } from "../rules/v2/tables";
import {
  audit,
  auditResealed,
  creationInputHash,
  insertDraftVersion,
  lockPolicy,
  requiredDb,
  runIdempotentCreation,
  syncBenefitRule,
} from "./criteria.draftStore";

const positiveId = z.number().int().positive();
const changeSummary = z.string().trim().min(5).max(2000);

const affectedRows = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );

const classificationValue = z.enum(["full", "half", "not_eligible"]).nullable();
const needGroupInput = z.object({
  fromCount: z.number().int().min(0),
  toCount: z.number().int().min(0),
  ratePerPerson: z.number().finite().min(0),
  houseAmount: z.number().finite().min(0),
});
/** تعديلات الجداول بمعاملاتها لا بخلاياها: الخلايا تُشتق وتُختم في الخادم. */
export const tableEditInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("amount"),
    perPerson: z.array(z.number().finite().min(0)).min(1).max(40),
  }),
  z.object({
    kind: z.literal("saving"),
    ceilings: z.array(z.number().finite().min(0)).min(1).max(40).optional(),
    need: z.array(needGroupInput).min(1).max(40).optional(),
  }),
  z.object({
    kind: z.literal("classification"),
    exceptions: z
      .array(
        z.object({
          count: z.number().int(),
          band: z.string().min(1).max(64),
          classification: classificationValue,
        })
      )
      .max(2000),
  }),
  z.object({
    kind: z.literal("classification_cell"),
    count: z.number().int(),
    band: z.string().min(1).max(64),
    classification: classificationValue,
  }),
]);
export type TableEditInput = z.infer<typeof tableEditInput>;

const REFUSED_EDIT_AR =
  "تعذر إعادة بناء الجدول من هذه القيم: عدد القيم لا يطابق شرائح المحور، أو فئات الاحتياج لا تغطي كل عدد بفئة واحدة بالضبط، أو خلية خارج الجدول.";

/** تطبيق تعديل على نسخة من الجدول: معاملات جديدة ثم إعادة بناء الخلايا ثم الختم. لا يرمي؛ يعيد السبب. */
export function applyTableEdit(
  table: LookupTableV2,
  edit: TableEditInput
): { table: LookupTableV2 } | { reasonAr: string } {
  if (
    edit.kind === "classification_cell" ? table.kind !== "classification" : table.kind !== edit.kind
  )
    return { reasonAr: "نوع التعديل لا يطابق نوع الجدول." };
  let candidate: LookupTableV2 = table;
  let exceptions: ClassificationException[] | undefined;
  if (edit.kind === "amount") {
    if (!table.formula) return { reasonAr: REFUSED_EDIT_AR };
    candidate = {
      ...table,
      formula: { ...table.formula, params: { ...table.formula.params, perPerson: edit.perPerson } },
    };
  } else if (edit.kind === "saving") {
    if (!table.formula || (!edit.ceilings && !edit.need)) return { reasonAr: REFUSED_EDIT_AR };
    candidate = {
      ...table,
      formula: {
        ...table.formula,
        params: {
          ...table.formula.params,
          ...(edit.ceilings ? { ceilings: edit.ceilings } : {}),
          ...(edit.need ? { need: edit.need } : {}),
        },
      },
    };
  } else if (edit.kind === "classification") {
    exceptions = edit.exceptions;
  } else {
    const current = classificationExceptionsOf(table);
    if (!current) return { reasonAr: REFUSED_EDIT_AR };
    exceptions = [
      ...current.filter(item => !(item.count === edit.count && item.band === edit.band)),
      ...(edit.classification === "full"
        ? []
        : [{ count: edit.count, band: edit.band, classification: edit.classification }]),
    ];
    // خلية خارج المحورين ترفض عند إعادة البناء؛ الاستثناء الجديد يُفحص مع القائمة كلها.
    if (
      !table.axes[0].bands.some(band => band.min === edit.count) ||
      !table.axes[1].bands.some(band => band.id === edit.band)
    )
      return { reasonAr: REFUSED_EDIT_AR };
  }
  const cells = rebuildTableCells(candidate, exceptions);
  if (!cells) return { reasonAr: REFUSED_EDIT_AR };
  return { table: resealTable({ ...candidate, cells: cells as LookupTableV2["cells"] }) };
}

/** ما يحتاجه المصنع من criteria.ts (يُحقن لا يُستورد، فلا دورة استيراد بين الملفين). */
export type CriteriaFactoryDeps = {
  /** منع الحفظ كما في createDraft (v1 وv2 والقاموس وسير العمل)، فلا يحفظ القالب مسودة يرفضها المحرر. */
  draftSaveIssue: (
    db: any,
    input: { fieldSchema: unknown; ruleSchema: unknown; workflowSchema?: unknown }
  ) => Promise<string | null>;
};

/**
 * مصنع البرامج: إجراءات تُنثر في criteriaRouter. كل إنشاء مفتاحه idempotencyKey ويُمنع تكراره في القاعدة
 * (policy_draft_creations)، فلا تعتمد النتيجة على حالة الذاكرة ولا على قراءة غير مقفلة.
 */
export function criteriaFactoryProcedures(deps: CriteriaFactoryDeps) {
  return {
    /**
     * نسخة من أي نسخة (منشورة أو مسودة أو سابقة) إلى مسودة جديدة في المعيار نفسه بالرقم التالي. تنسخ الحقول وقواعد التقييم والتفسير
     * وسير العمل والمصادر وقاعدة المنفعة كما هي، فبصمة محتواها بصمة الأصل نفسها. لا تمس اسم المعيار ولا وصفه ولا الأصل.
     */
    createDraftFromVersion: permissionProcedure("policy.edit")
      .input(
        z.object({
          sourceVersionId: positiveId,
          changeSummary,
          idempotencyKey: idempotencyKeyInput,
        })
      )
      .mutation(async ({ ctx, input }) => {
        const db = await requiredDb();
        const { idempotencyKey, ...request } = input;
        const created = await runIdempotentCreation(db as never, {
          actorUserId: ctx.user.id,
          creationKey: idempotencyKey,
          inputHash: creationInputHash("copy_version", request),
          run: async tx => {
            const found = await tx
              .select()
              .from(criteriaPolicyVersions)
              .where(eq(criteriaPolicyVersions.id, input.sourceVersionId))
              .limit(1);
            const source = found[0];
            if (!source)
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "نسخة المعيار المراد نسخها غير موجودة.",
              });
            await lockPolicy(tx, source.policyId);
            const [sources, rules] = await Promise.all([
              tx.select().from(policySources).where(eq(policySources.policyVersionId, source.id)),
              tx
                .select()
                .from(benefitRules)
                .where(eq(benefitRules.policyVersionId, source.id))
                .limit(1),
            ]);
            const copy = await insertDraftVersion(tx, {
              actorUserId: ctx.user.id,
              policyId: source.policyId,
              changeSummary: input.changeSummary,
              fieldSchema: source.fieldSchema,
              ruleSchema: source.ruleSchema,
              explanationSchema: source.explanationSchema,
              workflowSchema: source.workflowSchema,
              sourceVersionId: source.id,
              lockedRead: true,
            });
            if (sources.length)
              await tx.insert(policySources).values(
                sources.map(
                  ({ id: _id, createdAt: _createdAt, policyVersionId: _version, ...row }) => ({
                    ...row,
                    policyVersionId: copy.versionId,
                    createdByUserId: ctx.user.id,
                  })
                )
              );
            if (rules[0]) {
              const {
                id: _id,
                createdAt: _createdAt,
                updatedAt: _updatedAt,
                policyVersionId: _version,
                ...row
              } = rules[0];
              await tx
                .insert(benefitRules)
                .values({ ...row, policyVersionId: copy.versionId, createdByUserId: ctx.user.id });
            }
            await audit(tx, {
              actorUserId: ctx.user.id,
              eventType: "policy_version_copied",
              entityType: "criteria_policy_version",
              entityId: copy.versionId,
              message: "نُسخت نسخة معيار إلى مسودة جديدة في المعيار نفسه.",
              metadata: {
                policyId: source.policyId,
                sourceVersionId: source.id,
                sourceContentHash: policyContentHash(source),
                versionNumber: copy.versionNumber,
                idempotencyKey,
              },
            });
            return {
              policyId: source.policyId,
              versionId: copy.versionId,
              versionNumber: copy.versionNumber,
            };
          },
        });
        return {
          policyId: created.policyId,
          versionId: created.versionId,
          versionNumber: created.versionNumber,
          replayed: created.replayed,
          message: `حُفظت المسودة رقم ${created.versionNumber} نسخةً من النسخة المختارة. لا تؤثر في الطلبات حتى تنشرها.`,
        };
      }),

    /**
     * مسودة برنامج من أحد القوالب. المدخل (params) يحمل كل قيمة يمنع غيابُها الحفظ، فلا تُحفظ مسودة يرفضها draftSaveIssue،
     * ولا قيمة سياسة مخترعة. القالب 3 معطّل بسببه. منع التكرار كما في النسخ (policy_draft_creations) حتى بلا policyId.
     */
    createFromTemplate: permissionProcedure("policy.edit")
      .input(
        z.object({
          supportTypeId: positiveId,
          policyId: positiveId.optional(),
          templateId: z.number().int().min(1).max(5),
          name: z.string().trim().min(3).max(180),
          changeSummary,
          params: templateParamsSchema,
          idempotencyKey: idempotencyKeyInput,
        })
      )
      .mutation(async ({ ctx, input }) => {
        const built = buildTemplateDraft(input.templateId, input.params);
        if (!built.ok) throw new TRPCError({ code: "BAD_REQUEST", message: built.reasonAr });
        const { draft } = built;
        const db = await requiredDb();
        const { idempotencyKey, ...request } = input;
        const created = await runIdempotentCreation(db as never, {
          actorUserId: ctx.user.id,
          creationKey: idempotencyKey,
          inputHash: creationInputHash("create_from_template", request),
          run: async tx => {
            const workflowSchema = withV2DraftWorkflowDefaults(draft.ruleSchema, null);
            const issue = await deps.draftSaveIssue(tx, {
              fieldSchema: draft.fieldSchema,
              ruleSchema: draft.ruleSchema,
              workflowSchema,
            });
            if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
            const type = await tx
              .select()
              .from(supportTypes)
              .where(and(eq(supportTypes.id, input.supportTypeId), eq(supportTypes.isArchived, 0)))
              .limit(1);
            if (!type[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "اختر نوع دعم قائمًا ونشطًا، أو أنشئ نوع دعم جديدًا أولًا.",
              });
            let policyId = input.policyId;
            if (!policyId) {
              const inserted = await tx.insert(criteriaPolicies).values({
                supportTypeId: input.supportTypeId,
                name: input.name,
                createdByUserId: ctx.user.id,
              });
              policyId = Number(inserted[0].insertId);
            } else {
              const existing = await lockPolicy(tx, policyId);
              if (!existing || existing.supportTypeId !== input.supportTypeId)
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message:
                    "لا يمكن نقل معيار محفوظ إلى نوع دعم آخر. أنشئ مسودة جديدة لنوع الدعم المطلوب.",
                });
              await tx
                .update(criteriaPolicies)
                .set({ name: input.name })
                .where(eq(criteriaPolicies.id, policyId));
            }
            const version = await insertDraftVersion(tx, {
              actorUserId: ctx.user.id,
              policyId,
              changeSummary: input.changeSummary,
              fieldSchema: draft.fieldSchema,
              ruleSchema: draft.ruleSchema,
              explanationSchema: draft.explanationSchema,
              workflowSchema,
              lockedRead: true,
            });
            await syncBenefitRule(
              tx,
              version.versionId,
              benefitRuleFields.parse(draft.benefitRule),
              ctx.user.id
            );
            await audit(tx, {
              actorUserId: ctx.user.id,
              eventType: "policy_draft_created_from_template",
              entityType: "criteria_policy_version",
              entityId: version.versionId,
              message: "أُنشئت مسودة برنامج من قالب.",
              metadata: {
                templateId: input.templateId,
                supportTypeId: input.supportTypeId,
                policyId,
                versionNumber: version.versionNumber,
                idempotencyKey,
              },
            });
            return { policyId, versionId: version.versionId, versionNumber: version.versionNumber };
          },
        });
        return {
          policyId: created.policyId,
          versionId: created.versionId,
          versionNumber: created.versionNumber,
          replayed: created.replayed,
          notices: draft.notices,
          message: `حُفظت المسودة رقم ${created.versionNumber} من القالب. لا تؤثر في الطلبات حتى تراجعها وتنشرها.`,
        };
      }),

    /**
     * تحرير جدول واحد في مسودة: يعيد بناء خلاياه من معاملاته (rebuildTableCells)، ويعيد ختمه، ويعيد ملاحظات المدقق على جداول النسخة.
     * لا يحفظ شيئًا عند أي خطأ: تعديل مرفوض يرمي BAD_REQUEST، وخطأ من المدقق يعيد saved: false بملاحظاته. قفل صف النسخة يمنع ضياع تعديل متزامن.
     * تحرير محاور الجدول وإضافة جداول غير مدعومين في هذا الإجراء (مستثنيان عمدًا).
     */
    updateDraftTable: permissionProcedure("policy.edit")
      .input(
        z.object({
          versionId: positiveId,
          tableId: z.string().trim().min(1).max(64),
          edit: tableEditInput,
          idempotencyKey: idempotencyKeyInput,
        })
      )
      .mutation(async ({ ctx, input }) => {
        const db = await requiredDb();
        return db.transaction(async tx => {
          const found = await tx
            .select()
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, input.versionId))
            .limit(1)
            .for("update");
          const version = found[0];
          if (!version)
            throw new TRPCError({ code: "NOT_FOUND", message: "مسودة المعيار غير موجودة." });
          if (version.status !== "draft")
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "لا تعدّل جداول نسخة منشورة أو سابقة. أنشئ مسودة جديدة من النسخة.",
            });
          const rule = version.ruleSchema as { schemaVersion?: unknown; tables?: unknown };
          const tables = Array.isArray(rule?.tables) ? (rule.tables as LookupTableV2[]) : [];
          const index =
            rule?.schemaVersion === 2 ? tables.findIndex(item => item?.id === input.tableId) : -1;
          if (index < 0)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "لا جدول بهذا المعرّف في المسودة.",
            });
          const edited = applyTableEdit(tables[index], input.edit);
          if ("reasonAr" in edited)
            throw new TRPCError({ code: "BAD_REQUEST", message: edited.reasonAr });
          const previousHash = tables[index].contentHash;
          const nextTables = tables.map((item, position) =>
            position === index ? edited.table : item
          );
          const nextRule = {
            ...(version.ruleSchema as object),
            tables: nextTables,
          } as unknown as RuleSchemaV2;
          const tableFindingsOut = tableFindings(nextRule);
          const changed = edited.table.contentHash !== previousHash;
          if (tableFindingsOut.some(item => item.severity === "error"))
            return {
              saved: false,
              changed: false,
              tableId: input.tableId,
              previousHash,
              newHash: previousHash,
              tableFindings: tableFindingsOut,
              message:
                "لم يُحفظ التعديل: في جداول النسخة خطأ يمنع الحفظ. صحّح الملاحظات ثم أعد المحاولة.",
            };
          if (changed) {
            const updated = await tx
              .update(criteriaPolicyVersions)
              .set({ ruleSchema: nextRule as never, updatedByUserId: ctx.user.id })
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
            await auditResealed(
              tx,
              ctx.user.id,
              input.versionId,
              [
                {
                  tableId: input.tableId,
                  previousHash: typeof previousHash === "string" ? previousHash : null,
                  newHash: edited.table.contentHash,
                },
              ],
              { edit: input.edit.kind, idempotencyKey: input.idempotencyKey }
            );
          }
          return {
            saved: true,
            changed,
            tableId: input.tableId,
            previousHash,
            newHash: edited.table.contentHash,
            tableFindings: tableFindingsOut,
            message: changed
              ? "حُفظ تعديل الجدول وأُعيد ختمه. ما زالت المسودة لا تؤثر في الطلبات حتى تنشرها."
              : "لم يتغير الجدول: القيم هي نفسها.",
          };
        });
      }),
  };
}
