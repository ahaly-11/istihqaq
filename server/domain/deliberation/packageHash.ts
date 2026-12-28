/**
 * الحزمة المجمّدة: بناء المحتوى وبصمته.
 *
 *  - packageBodyFromRows: البناء النقي من صفوف الطلب، بترتيب ثابت (الحقائق بالمفتاح، والأدلة والمرفقات بالمعرّف)، والمبالغ بخانتين
 *    كعمود decimal(12,2)، والتواريخ "YYYY-MM-DD"، فيعطي التجميد (T13) والمقارنة (T18) الشكل نفسه تمامًا.
 *  - loadPackageBody: يحمّل الصفوف في المعاملة ثم يبني. هو تنفيذ buildPackageBody في packageContent.ts.
 *  - packageContentHash: sha256(canonicalJson(content)). مستقل عن ترتيب المفاتيح، ويُعاد حسابه من صف deliberation_packages
 *    (packageContentOfRow) فيطابق contentHash بعد رحلة MySQL (JSON وdecimal).
 *  - proposalContentHash: بصمة اقتراح المنفعة لفحص T25 proposal_hash_matches، ومعها شروط الصرف إن لم تكن فارغة.
 *  - البنود غير المزالة (بلا أعمدة القرار) وأعداد الأسرة، والمفتاح يُحذف إن فرغ أو غاب، فلا تتغير بصمة حزمة قائمة.
 *    ودوال مخرجات التقييم (amountOutputOf وclassificationOutputOf وamountDecisionCodesOf) بجوار tableAmountFromOutputs.
 *
 * الحقائق المعتمدة هي ما تقرؤه السياسة (policyDataFromFacts في caseworkWorkflow.ts): isPolicyValue = 1، وapplicable، ونوع القيمة
 * verified أو derived أو human_judgment، والأحدث لكل مفتاح بـ (recordedAt، id). والقيمة هي القيمة المفردة (value.value إن وُجدت).
 * الأدلة: المعرّف والنوع والحالة فقط. المرفقات: المعرّف والنوع وحالة التحقق وcommitteeViewable، بلا اسم ملف ولا رابط، وبلا المرحلي.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  applicationDocuments,
  applicationEvidence,
  applicationFacts,
  applicationItems,
  criteriaPolicyVersions,
  type DeliberationPackage,
} from "../../../drizzle/schema";
import type {
  HouseholdCounts,
  ItemType,
  PackageHouseholdSummary,
  PackageItemSummary,
} from "@shared/workflow/household";
import type { AmountOutputV2, ClassificationOutputV2 } from "../../rules/v2/evaluate";
import { loadHouseholdContext } from "../../workflow/householdContext";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import { canonicalJson, type LockedApplication, type Tx } from "../../workflow/contract";
import { fileDocumentsWhere } from "../../workflow/fileDocuments";
import type {
  PackageBody,
  PackageContent,
  PackageEvaluationBasis,
  PackageRecommendation,
} from "./packageContent";
import { decimal2, isCommitteeViewableDocument } from "./packageView";

export type { PackageContent } from "./packageContent";

const sha256 = (value: unknown): string =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");

/** sha256 للنص القانوني للمحتوى (deliberation_packages.contentHash). */
export function packageContentHash(content: PackageContent): string {
  return sha256({
    applicationId: content.applicationId,
    policyVersionId: content.policyVersionId,
    evaluationId: content.evaluationId,
    dataRevision: content.dataRevision,
    factsSnapshot: content.factsSnapshot ?? null,
    evidenceSummary: content.evidenceSummary ?? null,
    documentSummary: content.documentSummary ?? null,
    recommendationText: content.recommendationText,
    recommendedAmount: decimal2(content.recommendedAmount),
    tableAmount: decimal2(content.tableAmount),
    recipientSummary: content.recipientSummary ?? null,
    ...(content.items && content.items.length ? { items: content.items } : {}),
    ...(content.household ? { household: content.household } : {}),
  });
}

/** المحتوى كما حُفظ في الصف، لإعادة حساب البصمة والتحقق من سلامتها. */
export function packageContentOfRow(
  row: Pick<
    DeliberationPackage,
    | "applicationId"
    | "policyVersionId"
    | "evaluationId"
    | "dataRevision"
    | "factsSnapshot"
    | "evidenceSummary"
    | "documentSummary"
    | "recommendationText"
    | "recommendedAmount"
    | "tableAmount"
    | "recipientSummary"
  > &
    Partial<Pick<DeliberationPackage, "itemsSummary" | "householdSummary">>
): PackageContent {
  const items =
    Array.isArray(row.itemsSummary) && row.itemsSummary.length
      ? (row.itemsSummary as PackageItemSummary[])
      : undefined;
  const household =
    row.householdSummary && typeof row.householdSummary === "object"
      ? (row.householdSummary as PackageHouseholdSummary)
      : undefined;
  return {
    applicationId: row.applicationId,
    policyVersionId: row.policyVersionId,
    evaluationId: row.evaluationId,
    dataRevision: row.dataRevision,
    factsSnapshot: row.factsSnapshot,
    evidenceSummary: row.evidenceSummary,
    documentSummary: row.documentSummary,
    recommendationText: row.recommendationText,
    recommendedAmount: row.recommendedAmount ?? null,
    tableAmount: row.tableAmount ?? null,
    recipientSummary: row.recipientSummary ?? null,
    ...(items ? { items } : {}),
    ...(household ? { household } : {}),
  };
}

/** هل البصمة المحفوظة تطابق محتوى الصف؟ (سلامة الحزمة قبل عرضها أو التصويت عليها). */
export const packageHashMatches = (
  row: Parameters<typeof packageContentOfRow>[0] & Pick<DeliberationPackage, "contentHash">
): boolean => packageContentHash(packageContentOfRow(row)) === row.contentHash;

/** disbursementConditions: شروط الصرف كما تُحفظ، وتدخل البصمة فقط إن لم تكن فارغة، فلا تتغير بصمة اقتراح قائم. */
export type ProposalHashInput = {
  applicationId: number;
  decisionId: number | null;
  packageId: number | null;
  proposedAmount: string | number | null;
  recipientType: string | null;
  rationale: string;
  disbursementConditions?: string[];
};

/** بصمة اقتراح المنفعة (T25 proposal_hash_matches): المبلغ بخانتين، فلا يُعد "1500" و"1500.00" تغييرًا، والنص تمامًا. */
export function proposalContentHash(proposal: ProposalHashInput): string {
  return sha256({
    applicationId: proposal.applicationId,
    decisionId: proposal.decisionId ?? null,
    packageId: proposal.packageId ?? null,
    proposedAmount: decimal2(proposal.proposedAmount),
    recipientType: proposal.recipientType ?? null,
    rationale: proposal.rationale,
    ...(proposal.disbursementConditions && proposal.disbursementConditions.length
      ? { disbursementConditions: proposal.disbursementConditions }
      : {}),
  });
}

/** القيمة المحفوظة في application_benefit_proposals.disbursementConditions كما تدخل البصمة: مصفوفة نصوص غير فارغة بترتيبها، وإلا undefined. */
export function disbursementConditionsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  return value.every(item => typeof item === "string") ? (value as string[]) : undefined;
}

// ── البناء ──

export type PackageFactRow = {
  id: number;
  fieldKey: string;
  value: unknown;
  valueKind: string;
  applicability: string;
  evidenceState: string;
  isPolicyValue: number;
  recordedAt: Date;
  periodStart?: Date | string | null;
  periodEnd?: Date | string | null;
};
export type PackageEvidenceRow = { id: number; evidenceType: string; state: string };
export type PackageDocumentRow = {
  id: number;
  documentType: string;
  verificationState: string;
  uploadState?: string | null;
};
export type PackageFactSnapshot = {
  key: string;
  value: unknown;
  evidenceState: string;
  periodStart?: string;
  periodEnd?: string;
};

const ACCEPTED_VALUE_KINDS = ["verified", "derived", "human_judgment"];
const scalar = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value) && "value" in value
    ? ((value as { value: unknown }).value ?? null)
    : (value ?? null);
const isoDate = (value: Date | string | null | undefined): string | undefined => {
  if (value === null || value === undefined || value === "") return undefined;
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** المبلغ الجدولي من ناتج v2 (outputs.amount رقمًا أو كائنًا فيه tableAmount أو value أو amount)، وإلا null (v1). */
export function tableAmountFromOutputs(outputs: unknown): string | null {
  const amount = record(outputs).amount;
  if (amount === null || amount === undefined) return null;
  if (typeof amount === "number" || typeof amount === "string") return decimal2(amount);
  const fields = record(amount);
  for (const key of ["tableAmount", "value", "amount"]) {
    const value = decimal2(fields[key]);
    if (value !== null) return value;
  }
  return null;
}

/** مخرج المبلغ v2 من outputs التقييم، أو null (v1، أو قبل جداول المبالغ، أو شكل غير كائن). */
export function amountOutputOf(outputs: unknown): AmountOutputV2 | null {
  const amount = record(outputs).amount;
  return amount && typeof amount === "object" && !Array.isArray(amount)
    ? (amount as AmountOutputV2)
    : null;
}
/** مخرج التصنيف v2 من outputs التقييم، أو null. */
export function classificationOutputOf(outputs: unknown): ClassificationOutputV2 | null {
  const classification = record(outputs).classification;
  return classification && typeof classification === "object" && !Array.isArray(classification)
    ? (classification as ClassificationOutputV2)
    : null;
}
/** رموز حجب المبلغ: decisionCodes إن وُجدت، وإلا [pendingDecisionCode] للصفوف القديمة، وإلا []. النصوص غير الفارغة وحدها، بلا تكرار. */
export function amountDecisionCodesOf(outputs: unknown): string[] {
  const amount = record(record(outputs).amount);
  if (Array.isArray(amount.decisionCodes))
    return Array.from(
      new Set(
        amount.decisionCodes.filter(
          (code): code is string => typeof code === "string" && code.trim() !== ""
        )
      )
    );
  return typeof amount.pendingDecisionCode === "string" && amount.pendingDecisionCode
    ? [amount.pendingDecisionCode]
    : [];
}

/** لقطة الحقائق المعتمدة: الأحدث لكل مفتاح، مرتبة بالمفتاح. */
export function approvedFactsSnapshot(facts: readonly PackageFactRow[]): PackageFactSnapshot[] {
  const latest = new Map<string, PackageFactRow>();
  const accepted = facts
    .filter(
      fact =>
        Number(fact.isPolicyValue) === 1 &&
        fact.applicability === "applicable" &&
        ACCEPTED_VALUE_KINDS.includes(fact.valueKind)
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || a.id - b.id);
  for (const fact of accepted) latest.set(fact.fieldKey, fact);
  return Array.from(latest.values())
    .sort((a, b) => (a.fieldKey < b.fieldKey ? -1 : a.fieldKey > b.fieldKey ? 1 : 0))
    .map(fact => {
      const periodStart = isoDate(fact.periodStart);
      const periodEnd = isoDate(fact.periodEnd);
      return {
        key: fact.fieldKey,
        value: scalar(fact.value),
        evidenceState: fact.evidenceState,
        ...(periodStart ? { periodStart } : {}),
        ...(periodEnd ? { periodEnd } : {}),
      };
    });
}

/**
 * fieldSchema: إعلان committeeViewable في requiredDocuments لنسخة الحزمة. إن غاب ومعه evaluation.policyVersionId يحمّله
 * loadPackageBody من criteriaPolicyVersions، فيصح التوصيل بسطر واحد في buildPackageBody (التقييم يحمل policyVersionId دائمًا).
 */
/** householdAsOf: لحظة أعداد الأسرة (packageContent.ts: لحظة تقييم الحزمة في T13، ولحظة التغيير في assessDataChange)، وإلا الآن. */
export type PackageBodyInput = {
  evaluation: Pick<PackageEvaluationBasis, "outputs"> &
    Partial<Pick<PackageEvaluationBasis, "policyVersionId">>;
  recommendation: PackageRecommendation;
  config: Pick<WorkflowConfig, "committeeViewableDocumentTypes">;
  fieldSchema?: unknown;
  householdAsOf?: Date | null;
};

/** صف البند كما يُقرأ للحزمة (removedAt للتصفية وحدها). */
export type PackageItemRow = {
  id: number;
  itemType: ItemType;
  description: string;
  quantity: number | null;
  estimatedAmount: string | null;
  quotedAmount: string | null;
  provenAmount: string | null;
  insuranceCompensation: string | null;
  debtBalance: string | null;
  debtSettlementAmount: string | null;
  counterpartyName: string | null;
  removedAt?: Date | null;
};

/** البند كما يدخل الحزمة: بلا أعمدة القرار، والمبالغ بخانتين. */
export const packageItemSummary = (item: PackageItemRow): PackageItemSummary => ({
  id: item.id,
  itemType: item.itemType,
  description: item.description,
  quantity: item.quantity ?? null,
  estimatedAmount: decimal2(item.estimatedAmount),
  quotedAmount: decimal2(item.quotedAmount),
  provenAmount: decimal2(item.provenAmount),
  insuranceCompensation: decimal2(item.insuranceCompensation),
  debtBalance: decimal2(item.debtBalance),
  debtSettlementAmount: decimal2(item.debtSettlementAmount),
  counterpartyName: item.counterpartyName ?? null,
});

/** البناء النقي لجسم الحزمة من الصفوف. items وhousehold اختياريان، ويُحذف المفتاح إن فرغ أو غاب. */
export function packageBodyFromRows(
  rows: {
    facts: readonly PackageFactRow[];
    evidence: readonly PackageEvidenceRow[];
    documents: readonly PackageDocumentRow[];
    items?: readonly PackageItemRow[];
    household?: HouseholdCounts | null;
  },
  input: PackageBodyInput
): PackageBody {
  const byId = <T extends { id: number }>(items: readonly T[]) =>
    [...items].sort((a, b) => a.id - b.id);
  const items = byId((rows.items ?? []).filter(item => !item.removedAt)).map(packageItemSummary);
  const household = rows.household
    ? {
        membersCount: rows.household.membersCount,
        dependentsCount: rows.household.dependentsCount,
        childrenCount: rows.household.childrenCount,
      }
    : null;
  return {
    factsSnapshot: approvedFactsSnapshot(rows.facts),
    evidenceSummary: byId(rows.evidence).map(item => ({
      id: item.id,
      type: item.evidenceType,
      state: item.state,
    })),
    documentSummary: byId(rows.documents.filter(item => item.uploadState !== "staged")).map(
      item => ({
        id: item.id,
        type: item.documentType,
        verificationState: item.verificationState,
        committeeViewable: isCommitteeViewableDocument(
          item.documentType,
          input.config,
          input.fieldSchema
        ),
      })
    ),
    recommendationText: input.recommendation.recommendationText,
    recommendedAmount: decimal2(input.recommendation.recommendedAmount),
    tableAmount: tableAmountFromOutputs(input.evaluation.outputs),
    recipientSummary: input.recommendation.recipientType
      ? { type: input.recommendation.recipientType }
      : null,
    ...(items.length ? { items } : {}),
    ...(household ? { household } : {}),
  };
}

/** fieldSchema نسخة الحزمة. نسخة مفقودة ترمي، فلا يُبنى المحتوى على إعلان مرفقات ناقص صامتًا. */
async function packageVersionFieldSchema(tx: Tx, policyVersionId: number): Promise<unknown> {
  const rows = await tx
    .select({ fieldSchema: criteriaPolicyVersions.fieldSchema })
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, policyVersionId))
    .limit(1);
  if (!rows[0])
    throw new Error(`نسخة السياسة ${policyVersionId} التي بُني عليها ملف العرض غير موجودة.`);
  return rows[0].fieldSchema;
}

/** يحمّل حقائق الطلب وأدلته ومرفقاته (وfieldSchema النسخة إن لم يُمرَّر) في المعاملة ثم يبني الجسم. لا يكتب شيئًا. */
export async function loadPackageBody(
  tx: Tx,
  app: Pick<LockedApplication, "id"> & Partial<Pick<LockedApplication, "householdId">>,
  input: PackageBodyInput
): Promise<PackageBody> {
  const policyVersionId = input.evaluation.policyVersionId;
  const fieldSchema =
    input.fieldSchema !== undefined
      ? input.fieldSchema
      : typeof policyVersionId === "number"
        ? await packageVersionFieldSchema(tx, policyVersionId)
        : undefined;
  // متتابعة لا متوازية: اتصال المعاملة واحد.
  const facts = await tx
    .select({
      id: applicationFacts.id,
      fieldKey: applicationFacts.fieldKey,
      value: applicationFacts.value,
      valueKind: applicationFacts.valueKind,
      applicability: applicationFacts.applicability,
      evidenceState: applicationFacts.evidenceState,
      isPolicyValue: applicationFacts.isPolicyValue,
      recordedAt: applicationFacts.recordedAt,
      periodStart: applicationFacts.periodStart,
      periodEnd: applicationFacts.periodEnd,
    })
    .from(applicationFacts)
    .where(eq(applicationFacts.applicationId, app.id));
  const evidence = await tx
    .select({
      id: applicationEvidence.id,
      evidenceType: applicationEvidence.evidenceType,
      state: applicationEvidence.state,
    })
    .from(applicationEvidence)
    .where(eq(applicationEvidence.applicationId, app.id));
  const documents = await tx
    .select({
      id: applicationDocuments.id,
      documentType: applicationDocuments.documentType,
      verificationState: applicationDocuments.verificationState,
      uploadState: applicationDocuments.uploadState,
    })
    .from(applicationDocuments)
    .where(fileDocumentsWhere(app.id));
  const items = await tx
    .select({
      id: applicationItems.id,
      itemType: applicationItems.itemType,
      description: applicationItems.description,
      quantity: applicationItems.quantity,
      estimatedAmount: applicationItems.estimatedAmount,
      quotedAmount: applicationItems.quotedAmount,
      provenAmount: applicationItems.provenAmount,
      insuranceCompensation: applicationItems.insuranceCompensation,
      debtBalance: applicationItems.debtBalance,
      debtSettlementAmount: applicationItems.debtSettlementAmount,
      counterpartyName: applicationItems.counterpartyName,
    })
    .from(applicationItems)
    .where(and(eq(applicationItems.applicationId, app.id), isNull(applicationItems.removedAt)));
  // بلا أسرة (householdId NULL أو غير ممرر) لا قراءة ولا مفتاح.
  const household = app.householdId
    ? await loadHouseholdContext(
        tx,
        { id: app.id, householdId: app.householdId },
        { evaluationDate: input.householdAsOf ?? new Date() }
      )
    : null;
  return packageBodyFromRows(
    { facts, evidence, documents, items, household: household?.engine ?? null },
    { ...input, fieldSchema }
  );
}
