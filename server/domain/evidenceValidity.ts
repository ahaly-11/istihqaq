/**
 * صلاحية الأدلة وترجيح المصادر. فحص الدخول evidence_validity على T12 (بتاريخ الدراسة) وT20 (بتاريخ القرار) يُسجَّل في entryChecks.ts باسم
 * evidenceValidityCheck من هذا الملف.
 *
 * النسخ القائمة (workflowSchema = NULL: incomeDocMaxAgeDays = null وidentityValidAt = null) بلا فحص، فلا يتغير سلوكها. وما عداها
 *  - مستند الدخل (INCOME_DOCUMENT_TYPES) في ملف الطلب (fileDocumentsWhere)، غير المرفوض وغير المرحلي: عمره بأيام تقويم الرياض من
 *    documentDate (0020)، وإلا من يوم رفعه (createdAt) للمرفق القائم. عمر أكبر من incomeDocMaxAgeDays (90 في قوالب v2: 91 يومًا) يعطي
 *    evidence_expired، ويُطلب مستند أحدث.
 *  - الهوية (IDENTITY_DOCUMENT_TYPES) في T20 وحده (identityValidAt = decision_date، والبطاقة record_decision): هوية في الملف تاريخ انتهائها
 *    (expiresAt) قبل يوم القرار تمنع القرار (evidence_expired)، ما لم تكن في الملف هوية أخرى سارية يوم القرار. الهوية بلا expiresAt لم
 *    يُسجَّل انتهاؤها فلا تُعد منتهية (لا افتراض انتهاء لم يُوثَّق). وT12 لا يعرف يوم القرار، فلا يفحص الهوية.
 *  - الترجيح بعد مطابقة الفترة: حقائق المفهوم الواحد للفترة نفسها (periodStart وperiodEnd، والفترة الغائبة فترة واحدة)
 *    تُرتَّب بالمصدر: رسمي ثم مستند ثم إقرار (FACT_SOURCE_KINDS). الرتبة الأعلى الموجودة هي المعتمدة، وقيمتان مختلفتان فيها تعطيان
 *    data_conflict لا ترجيحًا صامتًا (بانتظار التأكيد، وتصرفه الآمن هذا). وحقيقتان لفترتين مختلفتين لا تتعارضان.
 *    والحقيقة متعذرة التحقق (unverifiable) أو غير المنطبقة أو المنسوخة أو بلا مصدر (sourceKind = NULL، القائم) لا تدخل الترجيح.
 *    والخانة ورتبة المصدر من server/rules/v2/factPriority.ts، المصدر الواحد الذي يقرأ به المحرك أيضًا. والقيمة التي تقيّمها
 *    السياسة ترجَّح كذلك (adoptedPolicyFacts في caseworkWorkflow.ts: أعلى المعتمدة رتبة للخانة، ثم الفترة الأحدث)، ومعتمد أدنى رتبة
 *    يخالف مصدرًا أعلى غير معتمد للفترة نفسها data_conflict (outrankedAdoptions).
 * الرموز المسموحة لهذا الفحص: ENTRY_CHECK_STOPS.evidence_validity (evidence_expired وdata_conflict). رمز جديد يُطلب.
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { applicationDocuments, applicationFacts } from "../../drizzle/schema";
import type { FactSourceKind } from "@shared/workflow/versioning";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  canonicalJson,
  type EntryCheckFn,
  type EntryCheckResult,
  type LockedApplication,
} from "../workflow/contract";
import { fileDocumentsWhere } from "../workflow/fileDocuments";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { adoptedPolicyFacts, factScalarValue, type PolicyFact } from "./caseworkWorkflow";
import { factSlotKey, factSourceRank } from "../rules/v2/factPriority";

// القائمتان في shared لتقرأهما شاشة الباحث من المصدر نفسه.
import { INCOME_DOCUMENT_TYPES, IDENTITY_DOCUMENT_TYPES } from "@shared/workflow/documentValidity";
export { INCOME_DOCUMENT_TYPES, IDENTITY_DOCUMENT_TYPES };
/** البطاقات التي تُفحص فيها الهوية بتاريخ القرار (identityValidAt = decision_date): T20 وحده يحمل evidence_validity من بطاقات القرار. */
export const DECISION_DATE_CARDS: readonly string[] = ["record_decision"];
const DAY_MS = 24 * 60 * 60 * 1000;
const OK: EntryCheckResult = { ok: true };

/**
 * يوم الرياض للحظة (Date محلية منتصف الليل)، بالحساب نفسه في riyadhCalendarDate (periodic.ts) دون استيراد ملف آخر
 * (فلا دوران استيراد مع entryChecks.ts).
 */
const riyadhCalendarDate = (instant: Date) => {
  const riyadh = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  return new Date(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate());
};

/** رقم اليوم التقويمي لتاريخ محلي منتصف الليل، بمكوّناته المحلية لا بـ UTC، فلا يؤثر فرق التوقيت ولا التوقيت الصيفي. */
const dayNumber = (date: Date) =>
  Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);

type DocumentForValidity = {
  documentType: string;
  verificationState: string;
  uploadState: string | null;
  createdAt: Date;
  documentDate: Date | null;
  expiresAt: Date | null;
};
/** يدخل الفحص: غير مرفوض وغير مرحلي (مرفقات الاعتراض غير المقبول مستبعدة قبله بـ fileDocumentsWhere). */
const counts = (document: Pick<DocumentForValidity, "verificationState" | "uploadState">) =>
  document.verificationState !== "rejected" && document.uploadState !== "staged";

/** عمر المستند بأيام تقويم الرياض: من documentDate، وإلا من يوم رفعه (createdAt) بتوقيت الرياض. */
export function documentAgeDays(
  document: Pick<DocumentForValidity, "documentDate" | "createdAt">,
  now: Date
): number {
  const issued = document.documentDate ?? riyadhCalendarDate(document.createdAt);
  return dayNumber(riyadhCalendarDate(now)) - dayNumber(issued);
}

/** أول مستند دخل في الملف أقدم من المدة (عمره > maxAgeDays)، أو null. */
export function expiredIncomeDocument<
  T extends Pick<
    DocumentForValidity,
    "documentType" | "verificationState" | "uploadState" | "documentDate" | "createdAt"
  >,
>(documents: readonly T[], now: Date, maxAgeDays: number): T | null {
  return (
    documents.find(
      document =>
        INCOME_DOCUMENT_TYPES.includes(document.documentType) &&
        counts(document) &&
        documentAgeDays(document, now) > maxAgeDays
    ) ?? null
  );
}

/** هوية منتهية قبل يوم القرار، ما لم توجد في الملف هوية سارية يومه (expiresAt ≥ يوم القرار). الهوية بلا expiresAt لا تُعد منتهية ولا سارية. */
export function identityExpiredOn<
  T extends Pick<
    DocumentForValidity,
    "documentType" | "verificationState" | "uploadState" | "expiresAt"
  >,
>(documents: readonly T[], decisionInstant: Date): T | null {
  const day = dayNumber(riyadhCalendarDate(decisionInstant));
  const identities = documents.filter(
    document =>
      IDENTITY_DOCUMENT_TYPES.includes(document.documentType) &&
      counts(document) &&
      document.expiresAt
  );
  if (identities.some(document => dayNumber(document.expiresAt!) >= day)) return null;
  return identities.find(document => dayNumber(document.expiresAt!) < day) ?? null;
}

export type FactForPriority = {
  id: number;
  fieldKey: string;
  value: unknown;
  applicability?: string | null;
  evidenceState: string;
  sourceKind: FactSourceKind | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  supersedesFactId?: number | null;
};
export type SourceConflict = {
  fieldKey: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  sourceKind: FactSourceKind;
  factIds: number[];
};
export type SourcePriorityResult = { preferred: FactForPriority[]; conflicts: SourceConflict[] };

/**
 * الترجيح بعد مطابقة الفترة: لكل (مفهوم، فترة) الرتبة الأعلى بين الحقائق الداخلة، وفيها: قيمة واحدة = الحقيقة المعتمدة (أحدثها)
 * وأكثر من قيمة = تعارض بلا ترجيح. نقية؛ الترتيب الناتج بالمفهوم ثم الفترة.
 */
export function sourcePriority(facts: readonly FactForPriority[]): SourcePriorityResult {
  const superseded = new Set(
    facts.map(fact => fact.supersedesFactId).filter((id): id is number => typeof id === "number")
  );
  const groups = new Map<string, FactForPriority[]>();
  for (const fact of facts) {
    if (
      superseded.has(fact.id) ||
      fact.sourceKind === null ||
      fact.evidenceState === "unverifiable" ||
      fact.applicability === "not_applicable"
    )
      continue;
    const slot = factSlotKey(fact);
    groups.set(slot, [...(groups.get(slot) ?? []), fact]);
  }
  const preferred: FactForPriority[] = [];
  const conflicts: SourceConflict[] = [];
  for (const slot of Array.from(groups.keys()).sort()) {
    const members = groups.get(slot)!;
    const best = Math.min(...members.map(fact => factSourceRank(fact.sourceKind!)));
    const top = members
      .filter(fact => factSourceRank(fact.sourceKind!) === best)
      .sort((a, b) => a.id - b.id);
    const values = new Set(top.map(fact => canonicalJson(factScalarValue(fact.value) ?? null)));
    if (values.size > 1)
      conflicts.push({
        fieldKey: top[0].fieldKey,
        periodStart: top[0].periodStart,
        periodEnd: top[0].periodEnd,
        sourceKind: top[0].sourceKind!,
        factIds: top.map(fact => fact.id),
      });
    else preferred.push(top[top.length - 1]);
  }
  return { preferred, conflicts };
}

export type OutrankedAdoption = {
  fieldKey: string;
  adoptedFactId: number;
  preferredFactId: number;
};

/**
 * «لا ترجيح صامت» للقيمة المقيَّمة: القيمة التي تقرؤها السياسة في كل خانة (adoptedPolicyFacts: أعلى المعتمدة رتبة ثم أحدثها)
 * تخالف الحقيقة المرجحة للخانة نفسها (sourcePriority) من مصدر أعلى رتبة غير معتمد. فالمعتمد الأدنى لا يغلب الأعلى بصمت: تعارض حتى يُعتمد
 * الأعلى أو يُصحَّح. وخانة فيها تعارض في الرتبة نفسها يبلّغها sourcePriority، فلا تُعاد هنا.
 */
export function outrankedAdoptions(
  facts: readonly (FactForPriority & PolicyFact)[]
): OutrankedAdoption[] {
  const { preferred } = sourcePriority(facts);
  const preferredBySlot = new Map(preferred.map(fact => [factSlotKey(fact), fact]));
  const effective = new Map<string, FactForPriority & PolicyFact>();
  for (const fact of adoptedPolicyFacts(facts))
    if (fact.sourceKind) effective.set(factSlotKey(fact), fact);
  const result: OutrankedAdoption[] = [];
  for (const [slot, adopted] of Array.from(effective.entries()).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const top = preferredBySlot.get(slot);
    if (!top || factSourceRank(top.sourceKind!) >= factSourceRank(adopted.sourceKind!)) continue;
    if (
      canonicalJson(factScalarValue(top.value) ?? null) ===
      canonicalJson(factScalarValue(adopted.value) ?? null)
    )
      continue;
    result.push({ fieldKey: adopted.fieldKey, adoptedFactId: adopted.id, preferredFactId: top.id });
  }
  return result;
}

/** هل في النسخة إعداد لصلاحية الأدلة؟ النسخ القائمة (الاثنان null) بلا فحص. */
const validityConfigured = (evidence: {
  incomeDocMaxAgeDays?: number | null;
  identityValidAt?: string | null;
}) =>
  (evidence.incomeDocMaxAgeDays !== null && evidence.incomeDocMaxAgeDays !== undefined) ||
  (evidence.identityValidAt !== null && evidence.identityValidAt !== undefined);

export const evidenceValidityCheck: EntryCheckFn = async context => {
  const evidence = context.config.evidence;
  if (!validityConfigured(evidence)) return OK;
  const app = context.app as LockedApplication | null;
  if (!app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "فحص الدخول يحتاج صف الطلب المقفل.",
    });
  const documents = await context.tx
    .select({
      documentType: applicationDocuments.documentType,
      createdAt: applicationDocuments.createdAt,
      verificationState: applicationDocuments.verificationState,
      uploadState: applicationDocuments.uploadState,
      documentDate: applicationDocuments.documentDate,
      expiresAt: applicationDocuments.expiresAt,
    })
    .from(applicationDocuments)
    .where(fileDocumentsWhere(app.id));
  const stops: StopReasonCode[] = [];
  const messages: string[] = [];
  const maxAge = evidence.incomeDocMaxAgeDays;
  if (typeof maxAge === "number" && expiredIncomeDocument(documents, context.now, maxAge)) {
    stops.push("evidence_expired");
    messages.push(`مستند الدخل أقدم من ${maxAge} يومًا من تاريخه؛ اطلب مستندًا أحدث.`);
  }
  if (
    evidence.identityValidAt === "decision_date" &&
    DECISION_DATE_CARDS.includes(context.card?.key ?? "") &&
    identityExpiredOn(documents, context.now)
  ) {
    if (!stops.includes("evidence_expired")) stops.push("evidence_expired");
    messages.push("الهوية في ملف الطلب منتهية قبل يوم القرار؛ تُطلب هوية سارية قبل القرار.");
  }
  const facts = await context.tx
    .select({
      id: applicationFacts.id,
      fieldKey: applicationFacts.fieldKey,
      value: applicationFacts.value,
      valueKind: applicationFacts.valueKind,
      applicability: applicationFacts.applicability,
      evidenceState: applicationFacts.evidenceState,
      isPolicyValue: applicationFacts.isPolicyValue,
      recordedAt: applicationFacts.recordedAt,
      sourceKind: applicationFacts.sourceKind,
      periodStart: applicationFacts.periodStart,
      periodEnd: applicationFacts.periodEnd,
      supersedesFactId: applicationFacts.supersedesFactId,
    })
    .from(applicationFacts)
    .where(eq(applicationFacts.applicationId, app.id));
  const { conflicts } = sourcePriority(facts);
  const outranked = outrankedAdoptions(facts);
  if (conflicts.length || outranked.length) stops.push("data_conflict");
  const count = (n: number) => (n === 1 ? "معلومة واحدة" : `${n} معلومات`);
  if (conflicts.length)
    messages.push(
      `تعارضت قيمتان من مصدر بالرتبة نفسها وللفترة نفسها في ${count(conflicts.length)} من حقائق الدراسة؛ لا ترجيح صامت. تحقق منها بمصدر أعلى رتبة.`
    );
  if (outranked.length)
    messages.push(
      `القيمة المعتمدة للسياسة في ${count(outranked.length)} من مصدر أدنى رتبة وتخالف قيمة مصدر أعلى للفترة نفسها؛ اعتمد قيمة المصدر الأعلى أو وثّق سبب مخالفته بمصدر أعلى.`
    );
  return stops.length ? { ok: false, stops, message: messages.join(" ") } : OK;
};
