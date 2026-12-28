import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  policyDraftCreations,
  policySources,
  systemAuditEvents,
} from "../../drizzle/schema";
import { getDb, type DbOrTx } from "../db";
import { benefitRuleValues, type BenefitRuleFields } from "./benefits";
import { validateBenefitRule } from "../domain/benefitProposal";
import type { PolicySourceDraft } from "../domain/policyValidation";
import { nextPolicyVersion } from "../domain/policyVersioning";
import { canonicalJson } from "../workflow/contract";
import { resealTable } from "../rules/v2/tables";
import type { LookupTableV2 } from "../rules/v2/evaluate";

export const isDuplicateEntryError = (error: unknown): boolean => {
  const candidate = error as { code?: unknown; errno?: unknown; cause?: unknown } | null;
  if (!candidate || typeof candidate !== "object") return false;
  if (candidate.code === "ER_DUP_ENTRY" || candidate.errno === 1062) return true;
  return (
    candidate.cause !== undefined &&
    candidate.cause !== error &&
    isDuplicateEntryError(candidate.cause)
  );
};

export async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

export async function audit(
  tx: DbOrTx,
  values: {
    actorUserId: number;
    eventType: string;
    entityType: string;
    entityId: number;
    message: string;
    metadata: Record<string, unknown>;
  }
) {
  await tx.insert(systemAuditEvents).values(values);
}

export type DraftVersionContent = {
  actorUserId: number;
  policyId: number;
  changeSummary: string;
  fieldSchema: unknown;
  ruleSchema: unknown;
  explanationSchema: unknown;
  workflowSchema?: unknown;
  /** 0022: النسخة التي نُسخت منها المسودة (النسب). */
  sourceVersionId?: number | null;
  /** صف المعيار مقفول في المعاملة (lockPolicy): تُقرأ الأرقام بقراءة قفلية. */
  lockedRead?: boolean;
};

/**
 * إدراج صف مسودة بالرقم التالي في المعيار، وهو الجزء المشترك بين createDraft وcreateDraftFromVersion وcreateFromTemplate.
 * تصادم الرقم (نسختان متزامنتان للمعيار نفسه) CONFLICT بلا نسخة يتيمة؛ المصادر وقاعدة المنفعة على المستدعي.
 */
export async function insertDraftVersion(
  tx: DbOrTx,
  content: DraftVersionContent
): Promise<{ versionId: number; versionNumber: number }> {
  const historyQuery = tx
    .select({ versionNumber: criteriaPolicyVersions.versionNumber })
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.policyId, content.policyId));
  // بعد lockPolicy: القراءة القفلية ترى آخر ما اعتُمد (لا لقطة المعاملة القديمة)، فلا تصادم رقم بين مسودتين متزامنتين.
  const history = content.lockedRead ? await historyQuery.for("update") : await historyQuery;
  const versionNumber = nextPolicyVersion(history.map(row => row.versionNumber));
  const created = await tx
    .insert(criteriaPolicyVersions)
    .values({
      policyId: content.policyId,
      versionNumber,
      status: "draft",
      createdByUserId: content.actorUserId,
      updatedByUserId: content.actorUserId,
      changeSummary: content.changeSummary,
      fieldSchema: content.fieldSchema as never,
      ruleSchema: content.ruleSchema as never,
      explanationSchema: content.explanationSchema as never,
      workflowSchema: (content.workflowSchema ?? null) as never,
      ...(content.sourceVersionId ? { sourceVersionId: content.sourceVersionId } : {}),
    })
    .catch((error: unknown) => {
      if (isDuplicateEntryError(error))
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "أُنشئت نسخة بالرقم نفسه لهذا المعيار في اللحظة ذاتها. حدّث الصفحة ثم أعد حفظ المسودة.",
          cause: error,
        });
      throw error;
    });
  return { versionId: Number(created[0].insertId), versionNumber };
}

export type CreationResult = { policyId: number; versionId: number; versionNumber: number };

/** بصمة مدخل الإنشاء (بلا المفتاح)، فيُرفض إعادة استعمال المفتاح بمدخل مختلف. */
export const creationInputHash = (operation: string, input: unknown): string =>
  createHash("sha256").update(canonicalJson({ operation, input })).digest("hex");

async function storedCreation(db: DbOrTx, actorUserId: number, creationKey: string) {
  const rows = await db
    .select()
    .from(policyDraftCreations)
    .where(
      and(
        eq(policyDraftCreations.actorUserId, actorUserId),
        eq(policyDraftCreations.creationKey, creationKey)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

async function replayOf(
  db: DbOrTx,
  stored: NonNullable<Awaited<ReturnType<typeof storedCreation>>>,
  inputHash: string
): Promise<CreationResult & { replayed: true }> {
  if (stored.inputHash !== inputHash)
    throw new TRPCError({
      code: "CONFLICT",
      message: "مفتاح منع التكرار هذا استُعمل لطلب مختلف. أعد المحاولة بطلب جديد.",
    });
  const rows = await db
    .select({ versionNumber: criteriaPolicyVersions.versionNumber })
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, stored.versionId))
    .limit(1);
  return {
    policyId: stored.policyId,
    versionId: stored.versionId,
    versionNumber: rows[0]?.versionNumber ?? 0,
    replayed: true,
  };
}

/**
 * منع التكرار على مستوى القاعدة: UNIQUE(actorUserId, creationKey) في policy_draft_creations، تُحجز بصفها قبل أي إنشاء داخل المعاملة نفسها،
 * فالطلب المتزامن الثاني ينتظر عند الفهرس ثم يفشل بتكرار المفتاح بعد اعتماد الأول، فيعيد النتيجة المخزنة (أو CONFLICT إن اختلفت البصمة).
 * يعمل حيث لا policyId بعد (createFromTemplate بلا معيار)، فلا يعتمد على جدول المعايير.
 */
export async function runIdempotentCreation(
  db: DbOrTx & { transaction: (callback: (tx: DbOrTx) => Promise<unknown>) => Promise<unknown> },
  args: {
    actorUserId: number;
    creationKey: string;
    inputHash: string;
    run: (tx: DbOrTx) => Promise<CreationResult>;
  }
): Promise<CreationResult & { replayed: boolean }> {
  const existing = await storedCreation(db, args.actorUserId, args.creationKey);
  if (existing) return replayOf(db, existing, args.inputHash);
  try {
    const result = (await db.transaction(async tx => {
      await tx.insert(policyDraftCreations).values({
        actorUserId: args.actorUserId,
        creationKey: args.creationKey,
        inputHash: args.inputHash,
        policyId: 0,
        versionId: 0,
      });
      const created = await args.run(tx);
      await tx
        .update(policyDraftCreations)
        .set({ policyId: created.policyId, versionId: created.versionId })
        .where(
          and(
            eq(policyDraftCreations.actorUserId, args.actorUserId),
            eq(policyDraftCreations.creationKey, args.creationKey)
          )
        );
      return created;
    })) as CreationResult;
    return { ...result, replayed: false };
  } catch (error) {
    if (!isDuplicateEntryError(error)) throw error;
    const winner = await storedCreation(db, args.actorUserId, args.creationKey);
    if (!winner) throw error;
    return replayOf(db, winner, args.inputHash);
  }
}

/** قفل صف المعيار داخل المعاملة: يسلسل أرقام النسخ للمعيار الواحد فلا تصادم. */
export async function lockPolicy(tx: DbOrTx, policyId: number) {
  const rows = await tx
    .select()
    .from(criteriaPolicies)
    .where(eq(criteriaPolicies.id, policyId))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

export async function replacePolicySources(
  db: any,
  versionId: number,
  sources: PolicySourceDraft[],
  userId: number
) {
  await db.delete(policySources).where(eq(policySources.policyVersionId, versionId));
  if (sources.length)
    await db.insert(policySources).values(
      sources.map(source => ({
        ...source,
        policyVersionId: versionId,
        sectionLabel: source.sectionLabel || null,
        clauseReference: source.clauseReference || null,
        originalText: source.originalText || null,
        createdByUserId: userId,
      }))
    );
}

export async function syncBenefitRule(
  db: any,
  policyVersionId: number,
  benefitRule: BenefitRuleFields | null | undefined,
  userId: number
) {
  if (benefitRule === undefined) return;
  if (benefitRule === null) {
    await db.delete(benefitRules).where(eq(benefitRules.policyVersionId, policyVersionId));
    return;
  }
  const issue = validateBenefitRule(benefitRule);
  if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
  const values = benefitRuleValues(benefitRule, userId);
  const existing = await db
    .select()
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, policyVersionId))
    .limit(1);
  if (existing[0])
    await db.update(benefitRules).set(values).where(eq(benefitRules.id, existing[0].id));
  else await db.insert(benefitRules).values({ policyVersionId, ...values });
}

export type TableReseal = { tableId: string; previousHash: string | null; newHash: string };

/**
 * كل جدول في ruleSchema.tables يُختم عند الحفظ من محتواه (resealTable)، فلا يمنع الحفظَ جدولٌ بصمته قديمة لأن محرره عدّل
 * خلاياه أو معاملاته. من اختلفت بصمته المقدَّمة عن بصمة محتواه يُعاد ختمه ويُدوَّن (policy_table_resealed)، فتظهر التعديلات اليدوية في التدقيق وحده؛
 * وبعد الحفظ يحرس table_hash_mismatch سباق وقت النشر فقط. الجدول السليم يبقى كما هو بايتًا ببايت. لا يمس غير v2 ولا ما ليس جدولًا مقروءًا.
 */
export function resealRuleTables(ruleSchema: unknown): {
  ruleSchema: unknown;
  resealed: TableReseal[];
} {
  const rule = ruleSchema as { schemaVersion?: unknown; tables?: unknown } | null;
  if (!rule || typeof rule !== "object" || rule.schemaVersion !== 2 || !Array.isArray(rule.tables))
    return { ruleSchema, resealed: [] };
  const resealed: TableReseal[] = [];
  const tables = rule.tables.map(item => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof (item as { id?: unknown }).id !== "string"
    )
      return item;
    const table = item as unknown as LookupTableV2;
    const sealed = resealTable(table);
    if (sealed.contentHash === table.contentHash) return item;
    resealed.push({
      tableId: table.id,
      previousHash: typeof table.contentHash === "string" ? table.contentHash : null,
      newHash: sealed.contentHash,
    });
    return sealed;
  });
  return resealed.length
    ? { ruleSchema: { ...(ruleSchema as object), tables }, resealed }
    : { ruleSchema, resealed };
}

export async function auditResealed(
  tx: DbOrTx,
  actorUserId: number,
  versionId: number,
  resealed: readonly TableReseal[],
  extra: Record<string, unknown> = {}
) {
  for (const item of resealed)
    await audit(tx, {
      actorUserId,
      eventType: "policy_table_resealed",
      entityType: "criteria_policy_version",
      entityId: versionId,
      message: "أُعيد ختم جدول في المسودة من محتواه عند الحفظ.",
      metadata: {
        tableId: item.tableId,
        previousHash: item.previousHash,
        newHash: item.newHash,
        ...extra,
      },
    });
}
