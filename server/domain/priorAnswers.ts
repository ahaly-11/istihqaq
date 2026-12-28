/**
 * الإجابات السابقة المقترحة للتعبئة، ومصدر كل إجابة عند التقديم.
 *
 * القواعد (تُنفَّذ على الخادم وحده، ولا يثق شيء منها بالعميل):
 *  - المصدر applicantData للطلبات المقدَّمة فقط (لا مسودات)، ولا يقرأ application_facts ولا verifiedData إطلاقًا.
 *  - النطاق الذاتي: applicantUserId = أنا وsubmittedByUserId IS NULL (ما أدخله غيري بالنيابة عني مستثنى افتراضيًا).
 *  - نطاق النيابة: submittedByUserId = أنا وapplicantUserId = المستفيد المحدد، فلا يبلغ المدخلَ سجلُّ المستفيد الذاتي ولا ما أدخله مدخل آخر.
 *  - فشل مغلق: الحقل لا يُعبّأ إلا إن صرّحت بطاقته بـ prefillable:true وsensitivity:'normal' (بطاقة NULL = لا)، وموضوعه شخص أو أسرة،
 *    والقيمة الأقدم من validityDays تُهمل.
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  criteriaPolicyVersions,
  fieldDefinitions,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import {
  isCardExpired,
  isPrefillable,
  NOT_APPLICABLE_ANSWER,
  UNKNOWN_ANSWER,
  type FieldCard,
} from "@shared/rules/programFields";
import { canonicalJson, type Tx } from "../workflow/contract";
import type { PolicyFieldSchema } from "./applicationValidation";

export type PriorScope =
  | { kind: "own"; userId: number }
  | { kind: "proxy"; proxyUserId: number; beneficiaryUserId: number };
export type PriorAnswer = {
  fieldId: string;
  value: unknown;
  answeredAt: Date;
  programName: string;
  sourceApplicationId: number;
};
export type PrefillClaim = { fieldId: string; sourceApplicationId: number };
export type AnswerSource = "typed" | "prefilled_confirmed" | "prefilled_changed" | "proxy_typed";
export type AnswerProvenance = Record<string, AnswerSource>;

/** أحدث الطلبات المقدَّمة المفحوصة لكل استعلام (سقف يحمي الخادم، والأحدث أولًا). */
const MAX_SOURCE_APPLICATIONS = 25;
const NOT_PREFILLABLE_TYPES = new Set(["attachment", "derived"]);

export const INVALID_PREFILL_CLAIM_MESSAGE =
  "تعذّر التحقق من مصدر إحدى الإجابات المعبأة مسبقًا. أعد تحميل الصفحة وراجع إجاباتك ثم قدّم الطلب من جديد.";

type SchemaField = NonNullable<PolicyFieldSchema["fields"]>[number] & {
  dictionaryKey?: unknown;
  answerType?: unknown;
};
const applicantFieldsOf = (
  schema: PolicyFieldSchema | null | undefined
): Array<{ id: string; dictionaryKey: string; answerType: string | null }> =>
  (Array.isArray(schema?.fields) ? (schema!.fields as SchemaField[]) : [])
    .filter(
      field => field && typeof field.id === "string" && (field.stage ?? "applicant") === "applicant"
    )
    .map(field => ({
      id: field.id,
      dictionaryKey:
        typeof field.dictionaryKey === "string" && field.dictionaryKey
          ? field.dictionaryKey
          : field.id,
      answerType: typeof field.answerType === "string" ? field.answerType : null,
    }));

const isEmptyAnswer = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" &&
    (value.trim() === "" || value === NOT_APPLICABLE_ANSWER || value === UNKNOWN_ANSWER));

/**
 * كل المرشَّحات لكل حقل من حقول نسخة الهدف (الأحدث أولًا)، ضمن النطاق والقيود أعلاه. الدالة العامة للقراءة تأخذ الأول لكل حقل،
 * والتحقق من الادعاءات يقبل أي مرشَّح من النطاق نفسه.
 */
export async function priorAnswerCandidates(
  tx: Tx,
  scope: PriorScope,
  targetSchema: PolicyFieldSchema | null | undefined,
  now: Date
): Promise<Map<string, PriorAnswer[]>> {
  const result = new Map<string, PriorAnswer[]>();
  const target = applicantFieldsOf(targetSchema);
  if (!target.length) return result;
  const defs = await tx
    .select({
      key: fieldDefinitions.key,
      subject: fieldDefinitions.subject,
      card: fieldDefinitions.card,
      answerType: fieldDefinitions.answerType,
    })
    .from(fieldDefinitions)
    .where(
      inArray(fieldDefinitions.key, Array.from(new Set(target.map(field => field.dictionaryKey))))
    );
  const allowed = new Map<string, { card: FieldCard }>();
  for (const def of defs) {
    if (def.subject !== "person" && def.subject !== "household") continue;
    if (def.answerType && NOT_PREFILLABLE_TYPES.has(def.answerType)) continue;
    const card = (def.card ?? null) as FieldCard | null;
    if (isPrefillable(card)) allowed.set(def.key, { card: card as FieldCard });
  }
  const eligible = target.filter(
    field =>
      allowed.has(field.dictionaryKey) &&
      !(field.answerType && NOT_PREFILLABLE_TYPES.has(field.answerType))
  );
  if (!eligible.length) return result;
  const where =
    scope.kind === "own"
      ? and(
          eq(supportApplications.applicantUserId, scope.userId),
          isNull(supportApplications.submittedByUserId)
        )
      : and(
          eq(supportApplications.submittedByUserId, scope.proxyUserId),
          eq(supportApplications.applicantUserId, scope.beneficiaryUserId)
        );
  const sources = await tx
    .select({
      id: supportApplications.id,
      applicantData: supportApplications.applicantData,
      submittedAt: supportApplications.submittedAt,
      versionId: supportApplications.selectedPolicyVersionId,
      programName: supportTypes.name,
    })
    .from(supportApplications)
    .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
    .where(
      and(
        where,
        isNotNull(supportApplications.submittedAt),
        ne(supportApplications.requestStatus, "draft")
      )
    )
    .orderBy(desc(supportApplications.submittedAt), desc(supportApplications.id))
    .limit(MAX_SOURCE_APPLICATIONS);
  const versionIds = Array.from(
    new Set(sources.map(source => source.versionId).filter((id): id is number => id !== null))
  );
  const versions = versionIds.length
    ? await tx
        .select({ id: criteriaPolicyVersions.id, fieldSchema: criteriaPolicyVersions.fieldSchema })
        .from(criteriaPolicyVersions)
        .where(inArray(criteriaPolicyVersions.id, versionIds))
    : [];
  const schemaOf = new Map(
    versions.map(version => [
      version.id,
      applicantFieldsOf(version.fieldSchema as PolicyFieldSchema),
    ])
  );
  for (const source of sources) {
    if (source.versionId === null || !source.submittedAt) continue;
    const data = (source.applicantData ?? {}) as Record<string, unknown>;
    const byKey = new Map(
      (schemaOf.get(source.versionId) ?? []).map(field => [field.dictionaryKey, field.id])
    );
    for (const field of eligible) {
      const sourceFieldId = byKey.get(field.dictionaryKey);
      if (!sourceFieldId) continue;
      const value = data[sourceFieldId];
      if (isEmptyAnswer(value)) continue;
      if (isCardExpired(allowed.get(field.dictionaryKey)!.card, source.submittedAt, now)) continue;
      const list = result.get(field.id) ?? [];
      list.push({
        fieldId: field.id,
        value,
        answeredAt: source.submittedAt,
        programName: source.programName,
        sourceApplicationId: source.id,
      });
      result.set(field.id, list);
    }
  }
  return result;
}

/** أحدث إجابة لكل حقل (ما تعيده applications.priorAnswers). */
export async function loadPriorAnswers(
  tx: Tx,
  scope: PriorScope,
  targetSchema: PolicyFieldSchema | null | undefined,
  now: Date
): Promise<PriorAnswer[]> {
  const candidates = await priorAnswerCandidates(tx, scope, targetSchema, now);
  return Array.from(candidates.values()).map(list => list[0]!);
}

/**
 * مصدر كل إجابة عند التقديم. proxy_typed مشتق من submittedByUserId في الطلب لا من العميل. ادعاء {fieldId, sourceApplicationId} يُتحقق منه
 * في نطاق قراءة priorAnswers نفسه للشخص نفسه؛ فإن لم يطابق مرشَّحًا من النطاق (مزوَّر أو لشخص آخر أو حقل غير مسموح) رُفض الطلب بـ BAD_REQUEST،
 * وإن طابق فالمساواة مع القيمة المقدَّمة تحسم prefilled_confirmed من prefilled_changed.
 */
export async function answerProvenanceFor(
  tx: Tx,
  input: {
    applicantUserId: number;
    submittedByUserId: number | null;
    applicantData: Record<string, unknown>;
    fieldSchema: PolicyFieldSchema;
    claims: readonly PrefillClaim[];
    now: Date;
  }
): Promise<AnswerProvenance> {
  const typed: AnswerSource = input.submittedByUserId !== null ? "proxy_typed" : "typed";
  const provenance: AnswerProvenance = {};
  for (const key of Object.keys(input.applicantData)) provenance[key] = typed;
  if (!input.claims.length) return provenance;
  const scope: PriorScope =
    input.submittedByUserId !== null
      ? {
          kind: "proxy",
          proxyUserId: input.submittedByUserId,
          beneficiaryUserId: input.applicantUserId,
        }
      : { kind: "own", userId: input.applicantUserId };
  const candidates = await priorAnswerCandidates(tx, scope, input.fieldSchema, input.now);
  const seen = new Set<string>();
  for (const claim of input.claims) {
    const match = candidates
      .get(claim.fieldId)
      ?.find(candidate => candidate.sourceApplicationId === claim.sourceApplicationId);
    if (!match || seen.has(claim.fieldId) || !(claim.fieldId in input.applicantData))
      throw new TRPCError({ code: "BAD_REQUEST", message: INVALID_PREFILL_CLAIM_MESSAGE });
    seen.add(claim.fieldId);
    provenance[claim.fieldId] =
      canonicalJson(match.value) === canonicalJson(input.applicantData[claim.fieldId])
        ? "prefilled_confirmed"
        : "prefilled_changed";
  }
  return provenance;
}
