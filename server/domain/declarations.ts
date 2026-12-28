/**
 * إقرارات المتقدم كحقائق مقترحة.
 *  - الاقتراح = حقل مرحلة المتقدم المرئي في نموذج النسخة المثبتة للطلب، ومفتاح قاموسه مفهوم نشط، وله قيمة معلنة في بيانات المتقدم،
 *    ولا حقيقة غير منسوخة بمفتاحه في الطلب. تُقرأ القيمة من applicantData في الخادم وحده؛ فلا يُرسل العميل قيمة ولا يملك اختيار غير الاقتراحات.
 *  - التقنيع (يفشل مغلقًا): تُحجب القيمة في اللوحة ما لم تُصرّح بطاقة الحقل بـ sensitivity:"normal"؛ البطاقة الفارغة = مقنَّعة.
 *  - القيمة المتبناة هي data[field.id] للحقل نفسه الذي ولّد الاقتراح (لا أول حقل يطابق المفتاح).
 *  - التبنّي وحده لا يغيّر مخرجات المقيّم. الحقيقة المتبناة declared وisPolicyValue=0 فلا تدخل adoptedPolicyFacts، وتقرؤها readFact (conditions.ts)
 *    كما تقرأ applicantData[مفتاح القاموس]؛ لذا لا يُقترح حقل معرّفه يخالف مفتاح قاموسه إلا إن طابقت قيمةُ applicantData[مفتاح القاموس] قيمتَه (يفشل مغلقًا).
 */
import { and, eq } from "drizzle-orm";
import { applicationFacts, criteriaPolicyVersions, fieldDefinitions } from "../../drizzle/schema";
import {
  NOT_APPLICABLE_ANSWER,
  UNKNOWN_ANSWER,
  answerTypeOf,
  isMasked,
  isVisible,
  type AnswerType,
  type FieldCard,
} from "@shared/rules/programFields";
import { programSchemaFor } from "./applicationValidation";
import type { Tx } from "../workflow/contract";

/** أنواع الإجابة التي لا تُقترح إقرارًا: صفوف متكررة ومرفقات ومشتقات ليست قيمة معلنة مباشرة. */
const NON_DECLARABLE: readonly AnswerType[] = ["repeating", "attachment", "derived"];

export type DeclarationProposal = {
  fieldKey: string;
  fieldLabel: string;
  sectionAr: string | null;
  answerType: AnswerType;
  /** القيمة المعلنة؛ null حين masked. */
  value: unknown;
  /** القيمة بنص عربي للعرض (تسمية الخيار لا معرّفه)؛ null حين masked. */
  valueAr: string | null;
  masked: boolean;
};

/** قيمة معلنة فعلًا: ليست فراغًا ولا «غير معروف» ولا علامة «غير منطبق» ولا مصفوفة فارغة. */
function isDeclaredValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string")
    return value.trim() !== "" && value !== UNKNOWN_ANSWER && value !== NOT_APPLICABLE_ANSWER;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "boolean";
}

/** نص عرض عربي للقيمة: تسميات الخيارات لا معرّفاتها، ونعم/لا للمنطقي. */
function displayAr(
  field: { options?: ReadonlyArray<{ id: string; labelAr: string }> },
  value: unknown
): string {
  const label = (item: unknown) => {
    if (typeof item === "boolean") return item ? "نعم" : "لا";
    const text = String(item);
    return field.options?.find(option => option.id === text)?.labelAr ?? text;
  };
  return Array.isArray(value) ? value.map(label).join("، ") : label(value);
}

type DefinitionLike = { key: string; name: string; card: unknown };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([key, item]) => [key, canonical(item)])
    );
  return value;
}
const sameJson = (left: unknown, right: unknown) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

export type DeclarationCandidate = {
  proposal: DeclarationProposal;
  /** القيمة الخام للحقل الذي ولّد الاقتراح نفسه (ولو كان مقنَّعًا)؛ لا تُرسل للعميل. */ raw: unknown;
};

/** نقية: المرشحون (الاقتراح + قيمته الخام من الحقل الذي ولّده) من نموذج النسخة وبيانات المتقدم والقاموس النشط ومفاتيح الحقائق القائمة. */
export function declarationCandidatesFor(input: {
  fieldSchema: unknown;
  ruleSchema?: unknown;
  applicantData: Record<string, unknown>;
  definitions: ReadonlyMap<string, DefinitionLike>;
  takenFieldKeys: ReadonlySet<string>;
}): DeclarationCandidate[] {
  const { schema } = programSchemaFor(input.fieldSchema as never, input.ruleSchema);
  const data = input.applicantData ?? {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(data, key);
  const seen = new Set<string>();
  const candidates: DeclarationCandidate[] = [];
  for (const field of schema.fields) {
    if (field.stage !== "applicant" || !isVisible(field, data)) continue;
    const type = answerTypeOf(field);
    if (NON_DECLARABLE.includes(type)) continue;
    const definition = input.definitions.get(field.dictionaryKey);
    if (
      !definition ||
      seen.has(field.dictionaryKey) ||
      input.takenFieldKeys.has(field.dictionaryKey)
    )
      continue;
    if (!has(field.id) || !isDeclaredValue(data[field.id])) continue;
    // يفشل مغلقًا: المقيّم يقرأ applicantData[مفتاح القاموس]؛ فلا يُقترح حقل بمعرّف مختلف إلا إن طابقت قيمتُه ما يقرؤه المقيّم.
    if (
      field.id !== field.dictionaryKey &&
      !(has(field.dictionaryKey) && sameJson(data[field.dictionaryKey], data[field.id]))
    )
      continue;
    seen.add(field.dictionaryKey);
    const masked = isMasked((definition.card ?? null) as FieldCard | null);
    candidates.push({
      raw: data[field.id],
      proposal: {
        fieldKey: field.dictionaryKey,
        fieldLabel: definition.name,
        sectionAr: field.sectionAr ?? null,
        answerType: type,
        value: masked ? null : data[field.id],
        valueAr: masked ? null : displayAr(field, data[field.id]),
        masked,
      },
    });
  }
  return candidates;
}

/** نقية: الاقتراحات وحدها (بلا القيم الخام). */
export function declarationProposalsFor(
  input: Parameters<typeof declarationCandidatesFor>[0]
): DeclarationProposal[] {
  return declarationCandidatesFor(input).map(candidate => candidate.proposal);
}

type AppForProposals = {
  id: number;
  applicantData: unknown;
  selectedPolicyVersionId: number | null;
};

/** يحمّل المدخلات ويحسب الاقتراحات (والقيم الخام للتبنّي). تحت قفل الطلب في التبنّي، وبلا قفل في القراءة. */
export async function loadDeclarationProposals(
  tx: Tx,
  app: AppForProposals
): Promise<{ proposals: DeclarationProposal[]; raw: Map<string, unknown> }> {
  if (!app.selectedPolicyVersionId) return { proposals: [], raw: new Map() };
  const [versionRows, defRows, factRows] = await Promise.all([
    tx
      .select({
        fieldSchema: criteriaPolicyVersions.fieldSchema,
        ruleSchema: criteriaPolicyVersions.ruleSchema,
      })
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
      .limit(1),
    tx
      .select({
        key: fieldDefinitions.key,
        name: fieldDefinitions.name,
        card: fieldDefinitions.card,
      })
      .from(fieldDefinitions)
      .where(and(eq(fieldDefinitions.isActive, 1))),
    tx
      .select({
        id: applicationFacts.id,
        fieldKey: applicationFacts.fieldKey,
        supersedesFactId: applicationFacts.supersedesFactId,
      })
      .from(applicationFacts)
      .where(eq(applicationFacts.applicationId, app.id)),
  ]);
  const version = versionRows[0];
  if (!version) return { proposals: [], raw: new Map() };
  const superseded = new Set(
    factRows.map(row => row.supersedesFactId).filter((id): id is number => typeof id === "number")
  );
  const takenFieldKeys = new Set(
    factRows.filter(row => !superseded.has(row.id)).map(row => row.fieldKey)
  );
  const applicantData = (
    app.applicantData && typeof app.applicantData === "object" && !Array.isArray(app.applicantData)
      ? app.applicantData
      : {}
  ) as Record<string, unknown>;
  const definitions = new Map(defRows.map(row => [row.key, row] as const));
  const candidates = declarationCandidatesFor({
    fieldSchema: version.fieldSchema,
    ruleSchema: version.ruleSchema,
    applicantData,
    definitions,
    takenFieldKeys,
  });
  return {
    proposals: candidates.map(candidate => candidate.proposal),
    raw: new Map(
      candidates.map(candidate => [candidate.proposal.fieldKey, candidate.raw] as const)
    ),
  };
}
