/**
 * ما تراه اللجنة من الحزمة المجمّدة: قائمة سماح لا قائمة منع. الإسقاط نفسه في committee.package وفي كل قراءة
 * لنطاق اللجنة، فلا يصل إلى عضو اللجنة applicantData ولا verifiedData ولا storageUrl ولا اسم الملف ولا recommendedByUserId،
 * ولا أي عمود يُضاف إلى deliberation_packages لاحقًا ما لم يُضف هنا صراحة.
 *
 * committeeViewable (قائمة سماح): صحيح فقط لنوع أعلنته نسخة السياسة صراحة في workflowSchema.committeeViewableDocumentTypes، أو
 * fieldSchema.requiredDocuments[] بكائن committeeViewable = true. الافتراضي false لكل نوع، ومنه other الذي قد يحمل تقريرًا طبيًا.
 */
import { and, eq, ne } from "drizzle-orm";
import {
  deliberationPackages,
  deliberationRounds,
  type DeliberationPackage,
  type DeliberationRound,
} from "../../../drizzle/schema";
import type { DbOrTx } from "../../db";
import { memberSnapshotOf } from "./roundEvents";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import type { PresentationGateSnapshot } from "../../workflow/insertEvaluation";
import {
  COMMITTEE_PACKAGE_AMOUNT_KEYS,
  COMMITTEE_PACKAGE_CLASSIFICATION_KEYS,
  COMMITTEE_PACKAGE_HOUSEHOLD_KEYS,
  COMMITTEE_PACKAGE_ITEM_KEYS,
} from "@shared/workflow/projections";
import {
  ITEM_TYPES,
  type PackageHouseholdSummary,
  type PackageItemSummary,
} from "@shared/workflow/household";

export type CommitteePackageFact = {
  key: string;
  value: unknown;
  evidenceState: string;
  periodStart?: string;
  periodEnd?: string;
};
export type CommitteePackageEvidence = { id: number; type: string; state: string };
export type CommitteePackageDocument = {
  id: number;
  type: string;
  verificationState: string;
  committeeViewable: boolean;
};

export type CommitteePackageView = {
  packageId: number;
  contentHashPrefix: string;
  createdAt: Date;
  supersededAt: Date | null;
  facts: CommitteePackageFact[];
  evidence: CommitteePackageEvidence[];
  documents: CommitteePackageDocument[];
  recommendationText: string;
  recommendedAmount: string | null;
  tableAmount: string | null;
  recipientType: string | null;
  evaluation: {
    outcome: string;
    totalScore: string | null;
    presentationGate: PresentationGateSnapshot | null;
  };
  /** البنود كما جُمّدت (بلا أعمدة القرار)، وأعداد الأسرة الثلاثة وحدها (لا أفراد ولا صحة ولا بصمة). */
  items: PackageItemSummary[];
  household: PackageHouseholdSummary | null;
  /** من مخرجات تقييم الحزمة (evaluation.outputs) إن مُرِّرت: تصنيف الإيجار، والمبلغ الجدولي بمستواه ورموزه وملاحظاته. */
  classification: {
    value: string | null;
    needAmount: string | null;
    savingAmount: string | null;
    outOfDomain: string | null;
  } | null;
  amount: {
    tableAmount: string | null;
    approvalTier: "standard" | "higher" | null;
    outOfDomain: string | null;
    decisionCodes: string[];
    notes: Array<{ code: string; blocking: false }>;
  } | null;
};

/** المفاتيح العليا المسموحة (اختبار العقد في projections.contract.test.ts يقارن بها). */
export const COMMITTEE_PACKAGE_FIELDS = [
  "packageId",
  "contentHashPrefix",
  "createdAt",
  "supersededAt",
  "facts",
  "evidence",
  "documents",
  "recommendationText",
  "recommendedAmount",
  "tableAmount",
  "recipientType",
  "evaluation",
  "items",
  "household",
  "classification",
  "amount",
] as const satisfies readonly (keyof CommitteePackageView)[];
/** المفاتيح المسموحة داخل كل عنصر. */
export const COMMITTEE_PACKAGE_ITEM_FIELDS = {
  facts: ["key", "value", "evidenceState", "periodStart", "periodEnd"],
  evidence: ["id", "type", "state"],
  documents: ["id", "type", "verificationState", "committeeViewable"],
  evaluation: ["outcome", "totalScore", "presentationGate"],
  presentationGate: ["preVoteScore", "maxVoteScore", "finalThreshold", "reachable", "mode"],
  items: COMMITTEE_PACKAGE_ITEM_KEYS,
  household: COMMITTEE_PACKAGE_HOUSEHOLD_KEYS,
  classification: COMMITTEE_PACKAGE_CLASSIFICATION_KEYS,
  amount: COMMITTEE_PACKAGE_AMOUNT_KEYS,
} as const;
/** طول بادئة البصمة المعروضة (كما في حدث T13 referred_to_committee). */
export const CONTENT_HASH_PREFIX_LENGTH = 12;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown): string =>
  typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
const id = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value)
    ? value
    : Number.parseInt(text(value), 10) || 0;

/** رقم بخانتين كعمود decimal: 1500 و"1500" و"1500.00" كلها "1500.00"، وغير الرقم null. */
export function decimal2(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : Number.NaN;
  return Number.isFinite(number) ? number.toFixed(2) : null;
}

/** هل يُفتح نوع المرفق للجنة بنسخة الحزمة؟ مطابقة حرفية بعد التشذيب، والافتراضي false. */
export function isCommitteeViewableDocument(
  documentType: string,
  config: Pick<WorkflowConfig, "committeeViewableDocumentTypes">,
  fieldSchema?: unknown
): boolean {
  const type = typeof documentType === "string" ? documentType.trim() : "";
  if (!type) return false;
  if (
    (config.committeeViewableDocumentTypes ?? []).some(
      item => typeof item === "string" && item.trim() === type
    )
  )
    return true;
  const required = isRecord(fieldSchema) ? fieldSchema.requiredDocuments : undefined;
  return records(required).some(
    item =>
      item.committeeViewable === true &&
      [item.type, item.id, item.documentType].some(
        candidate => typeof candidate === "string" && candidate.trim() === type
      )
  );
}

function gateView(gate: unknown): PresentationGateSnapshot | null {
  if (!isRecord(gate)) return null;
  const mode = gate.mode === "score_reachable" || gate.mode === "none" ? gate.mode : null;
  if (!mode) return null;
  const num = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
  return {
    preVoteScore: num(gate.preVoteScore),
    maxVoteScore: num(gate.maxVoteScore),
    finalThreshold: num(gate.finalThreshold),
    reachable: gate.reachable === true,
    mode,
  };
}

/** قيمة الحقيقة مفردة أو قائمة مفردات (الاختيار المتعدد). الكائن يُختزل إلى value.value إن كان مفردًا، وإلا null، فلا يمر كائن متداخل. */
const isScalar = (value: unknown) =>
  value === null || ["string", "number", "boolean"].includes(typeof value);
function factValue(value: unknown): unknown {
  if (isScalar(value)) return value;
  if (Array.isArray(value)) return value.every(isScalar) ? value : null;
  return isRecord(value) && isScalar(value.value) ? value.value : null;
}

const factView = (item: Record<string, unknown>): CommitteePackageFact => ({
  key: text(item.key),
  value: factValue(item.value ?? null),
  evidenceState: text(item.evidenceState),
  ...(typeof item.periodStart === "string" ? { periodStart: item.periodStart } : {}),
  ...(typeof item.periodEnd === "string" ? { periodEnd: item.periodEnd } : {}),
});

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
const itemView = (item: Record<string, unknown>): PackageItemSummary => ({
  id: id(item.id),
  itemType: (ITEM_TYPES as readonly unknown[]).includes(item.itemType)
    ? (item.itemType as PackageItemSummary["itemType"])
    : "other",
  description: text(item.description),
  quantity:
    typeof item.quantity === "number" && Number.isInteger(item.quantity) ? item.quantity : null,
  estimatedAmount: decimal2(item.estimatedAmount),
  quotedAmount: decimal2(item.quotedAmount),
  provenAmount: decimal2(item.provenAmount),
  insuranceCompensation: decimal2(item.insuranceCompensation),
  debtBalance: decimal2(item.debtBalance),
  debtSettlementAmount: decimal2(item.debtSettlementAmount),
  counterpartyName: textOrNull(item.counterpartyName),
});
function householdView(value: unknown): PackageHouseholdSummary | null {
  return isRecord(value)
    ? {
        membersCount: count(value.membersCount),
        dependentsCount: count(value.dependentsCount),
        childrenCount: count(value.childrenCount),
      }
    : null;
}
const codes = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((code): code is string => typeof code === "string" && code !== "")
    : [];
function classificationView(outputs: unknown): CommitteePackageView["classification"] {
  const classification = isRecord(outputs) ? outputs.classification : null;
  if (!isRecord(classification)) return null;
  return {
    value: textOrNull(classification.value),
    needAmount: decimal2(classification.needAmount),
    savingAmount: decimal2(classification.savingAmount),
    outOfDomain: textOrNull(classification.outOfDomain),
  };
}
function amountView(outputs: unknown): CommitteePackageView["amount"] {
  const amount = isRecord(outputs) ? outputs.amount : null;
  if (!isRecord(amount)) return null;
  const tier =
    amount.approvalTier === "standard" || amount.approvalTier === "higher"
      ? amount.approvalTier
      : null;
  return {
    tableAmount: decimal2(amount.tableAmount),
    approvalTier: tier,
    outOfDomain: textOrNull(amount.outOfDomain),
    decisionCodes: codes(amount.decisionCodes),
    notes: records(amount.notes)
      .filter(note => typeof note.code === "string" && note.code !== "")
      .map(note => ({ code: text(note.code), blocking: false as const })),
  };
}

/**
 * إسقاط الحزمة للجنة. evaluation: صف application_evaluations بالمعرّف pkg.evaluationId (outcome وtotalScore وpresentationGate، ومن
 * outputs للتصنيف والمبلغ، تُقرأ منه وحدها). كل مفتاح يُبنى صراحة، فلا يمر عمود غير مذكور. itemsSummary وhouseholdSummary من الصف.
 */
export function committeePackageProjection(
  pkg: Pick<
    DeliberationPackage,
    | "id"
    | "contentHash"
    | "createdAt"
    | "supersededAt"
    | "factsSnapshot"
    | "evidenceSummary"
    | "documentSummary"
    | "recommendationText"
    | "recommendedAmount"
    | "tableAmount"
    | "recipientSummary"
  > &
    Partial<Pick<DeliberationPackage, "itemsSummary" | "householdSummary">>,
  evaluation: {
    outcome: string;
    totalScore: number | string | null;
    presentationGate?: unknown;
    outputs?: unknown;
  } | null
): CommitteePackageView {
  const recipientType =
    isRecord(pkg.recipientSummary) && typeof pkg.recipientSummary.type === "string"
      ? pkg.recipientSummary.type
      : null;
  return {
    packageId: pkg.id,
    contentHashPrefix: text(pkg.contentHash).slice(0, CONTENT_HASH_PREFIX_LENGTH),
    createdAt: pkg.createdAt,
    supersededAt: pkg.supersededAt ?? null,
    facts: records(pkg.factsSnapshot).map(factView),
    evidence: records(pkg.evidenceSummary).map(item => ({
      id: id(item.id),
      type: text(item.type),
      state: text(item.state),
    })),
    documents: records(pkg.documentSummary).map(item => ({
      id: id(item.id),
      type: text(item.type),
      verificationState: text(item.verificationState),
      committeeViewable: item.committeeViewable === true,
    })),
    recommendationText: text(pkg.recommendationText),
    recommendedAmount: decimal2(pkg.recommendedAmount),
    tableAmount: decimal2(pkg.tableAmount),
    recipientType,
    evaluation: {
      outcome: text(evaluation?.outcome),
      totalScore: decimal2(evaluation?.totalScore ?? null),
      presentationGate: gateView(evaluation?.presentationGate),
    },
    items: records(pkg.itemsSummary).map(itemView),
    household: householdView(pkg.householdSummary),
    classification: classificationView(evaluation?.outputs),
    amount: amountView(evaluation?.outputs),
  };
}

/** معرّفات المرفقات المدرجة في الحزمة والمفتوحة للجنة (storageProxy لنطاق اللجنة). */
export function committeeViewableDocumentIds(
  pkg: Pick<DeliberationPackage, "documentSummary">
): number[] {
  return records(pkg.documentSummary)
    .filter(item => item.committeeViewable === true)
    .map(item => id(item.id))
    .filter(value => value > 0);
}

/**
 * نطاق committee لمرفق: يُفتح المرفق إن وُجد جولة للطلب غير ملغاة (مفتوحة أو مغلقة) الفاعل في memberSnapshot لها، وحزمتها تدرج المرفق
 * committeeViewable = true. فمصدر الحقيقة واحد: documentSummary المجمّد في الحزمة (ومنه إعلان fieldSchema لنسخة الحزمة)، لا نوع المرفق
 * في workflowSchema الحالي ولا الدور وحده. نقية على الصفوف المحمّلة.
 */
export function committeeDocumentVisible(
  rounds: ReadonlyArray<{
    round: Pick<DeliberationRound, "memberSnapshot" | "status">;
    pkg: Pick<DeliberationPackage, "documentSummary">;
  }>,
  input: { documentId: number; userId: number }
): boolean {
  if (!Number.isInteger(input.documentId) || input.documentId <= 0) return false;
  return rounds.some(
    ({ round, pkg }) =>
      round.status !== "voided" &&
      memberSnapshotOf(round).some(entry => entry.userId === input.userId) &&
      committeeViewableDocumentIds(pkg).includes(input.documentId)
  );
}

/** committeeDocumentVisible من القاعدة: جولات الطلب غير الملغاة وحزمها (storageProxy وdocumentVisibleInScope لنطاق committee). */
export async function loadCommitteeDocumentVisible(
  tx: DbOrTx,
  input: { applicationId: number; documentId: number; userId: number }
): Promise<boolean> {
  const rows = await tx
    .select({
      memberSnapshot: deliberationRounds.memberSnapshot,
      status: deliberationRounds.status,
      documentSummary: deliberationPackages.documentSummary,
    })
    .from(deliberationRounds)
    .innerJoin(
      deliberationPackages,
      and(
        eq(deliberationPackages.id, deliberationRounds.packageId),
        eq(deliberationPackages.applicationId, deliberationRounds.applicationId)
      )
    )
    .where(
      and(
        eq(deliberationRounds.applicationId, input.applicationId),
        ne(deliberationRounds.status, "voided")
      )
    );
  return committeeDocumentVisible(
    rows.map(row => ({
      round: { memberSnapshot: row.memberSnapshot, status: row.status },
      pkg: { documentSummary: row.documentSummary },
    })),
    input
  );
}
