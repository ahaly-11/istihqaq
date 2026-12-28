/**
 * قاموس المفاهيم: الاشتقاق والتحقق والتصنيف. منطق نقي بلا قاعدة بيانات.
 *  - deriveFieldKind: kind من answerType حين لا يُصرَّح به (لا يُجبر نص أو تاريخ أو نعم/لا على numeric_band أو select).
 *  - validateFieldDefinition: اتساق kind وanswerType والخيارات وشكل القيمة، بأنواع حقول البرنامج (shared/rules/programFields.ts).
 *  - effectiveAnswerType: الصريح، وإلا الاحتياطي الشامل fallbackAnswerType (NULL في العمود لا يعني غياب النوع).
 *  - fieldUsageOf: النسخ والحقول والعوامل والشروط التي تشير إلى مفتاح (سجل الأثر قبل أي تعديل).
 *  - classifyFieldChange: تعديل عرض (يُسمح مع تدقيق) أو تعديل معنى (يُرفض على مفتاح تستعمله نسخة منشورة أو متقاعدة).
 */
import {
  ANSWER_TYPES,
  NOT_APPLICABLE_ANSWER,
  UNKNOWN_ANSWER,
  fallbackAnswerType,
  type AnswerType,
  type FieldCard,
} from "@shared/rules/programFields";
import { OTHER_OPTION_ID, type FieldOptionV2 } from "@shared/rules/dictionaryV2";
import { FIELD_DEFINITION_KINDS, type FieldDefinitionKind } from "@shared/workflow/versioning";

export type { AnswerType, FieldCard };
export { ANSWER_TYPES };

export type FieldValueSchema = {
  type: "integer" | "decimal" | "boolean" | "date" | "text";
  min?: number;
  max?: number;
  precision?: number;
  currency?: string;
  period?: string;
  unit?: string;
};

/** أنواع الإجابة المقبولة لكل نوع قاموس له نوع إجابة. الأدوار غير الإدخالية (condition وcontrol وhuman_judgment) تقبل أي نوع. */
const KIND_ANSWER_TYPES: Record<FieldDefinitionKind, readonly AnswerType[] | null> = {
  numeric_band: ["integer", "money", "percent"],
  select: ["single_choice"],
  multi_select: ["multi_choice"],
  date_compare: ["date"],
  derived: ["derived"],
  condition: null,
  control: null,
  human_judgment: null,
};

/** kind من answerType: النص والمرفق والمتكرر أدوار معلومة (control) لا درجات، فلا تُفرض على numeric_band أو select. */
export function deriveFieldKind(answerType: AnswerType): FieldDefinitionKind {
  switch (answerType) {
    case "integer":
    case "money":
    case "percent":
      return "numeric_band";
    case "single_choice":
      return "select";
    case "multi_choice":
      return "multi_select";
    case "date":
      return "date_compare";
    case "derived":
      return "derived";
    default:
      return "control";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** نوع الإجابة الفعلي لصف قاموس: الصريح، وإلا الاحتياطي من kind وvalueSchema. null = دور قواعد خارج الإدخال. */
export function effectiveAnswerType(row: {
  kind: FieldDefinitionKind;
  answerType?: AnswerType | null;
  valueSchema?: unknown;
}): AnswerType | null {
  if (row.answerType) return row.answerType;
  return fallbackAnswerType(row.kind, isRecord(row.valueSchema) ? row.valueSchema : null)
    .answerType;
}

const CHOICE_TYPES: readonly AnswerType[] = ["single_choice", "multi_choice"];
const RESERVED_OPTION_IDS: readonly string[] = [UNKNOWN_ANSWER, NOT_APPLICABLE_ANSWER];
const OPTION_ID = /^[a-z][a-zA-Z0-9_]{0,63}$/;

export type FieldDefinitionDraft = {
  kind: FieldDefinitionKind;
  answerType: AnswerType | null;
  options: FieldOptionV2[] | null;
  valueSchema: FieldValueSchema | null;
};

const NUMERIC_VALUE_TYPES: readonly FieldValueSchema["type"][] = ["integer", "decimal"];
/**
 * هل يناسب شكل القيمة نوع الإجابة الفعلي؟ المال عددي ويعلن عملة نصية (أو unit='SAR' القديم)، لأن المحرك
 * (routers/criteria.ts moneyFieldKeys) والمدقق (policyValidation.ts isMoneyFactor) لا يعرفان المال إلا بهما؛ والعدد والنسبة عدديان؛
 * والتاريخ date؛ والنص text. بقية الأنواع (الاختيار والمرفق والمشتق ...) لا قيد هنا.
 */
function valueSchemaFitsAnswerType(schema: FieldValueSchema, type: AnswerType | null): boolean {
  switch (type) {
    case "money":
      return (
        NUMERIC_VALUE_TYPES.includes(schema.type) &&
        ((typeof schema.currency === "string" && schema.currency.trim() !== "") ||
          schema.unit === "SAR")
      );
    case "integer":
    case "percent":
      return NUMERIC_VALUE_TYPES.includes(schema.type);
    case "date":
      return schema.type === "date";
    case "text":
      return schema.type === "text";
    default:
      return true;
  }
}

/** رسالة عربية، أو null إن كان التعريف متسقًا. */
export function validateFieldDefinition(draft: FieldDefinitionDraft): string | null {
  if (!FIELD_DEFINITION_KINDS.includes(draft.kind)) return "نوع المفهوم غير معروف.";
  const type = effectiveAnswerType(draft);
  const allowed = KIND_ANSWER_TYPES[draft.kind];
  if (draft.answerType && allowed && !allowed.includes(draft.answerType))
    return "نوع الإجابة لا يناسب نوع المفهوم المختار. اختر نوع إجابة من فئته أو غيّر نوع المفهوم.";
  const options = draft.options ?? [];
  if (draft.answerType && CHOICE_TYPES.includes(draft.answerType) && !options.length)
    return "حقل الاختيار يحتاج خيارًا واحدًا على الأقل.";
  if (options.length && !(type && CHOICE_TYPES.includes(type)))
    return "الخيارات تُعرَّف لمفهوم اختيار من واحد أو من متعدد فقط.";
  const seen = new Set<string>();
  for (const option of options) {
    // الرسالتان بلغة العمل: الاسم الداخلي للخيار تنشئه الشاشة تلقائيًا، و«أخرى (حدد)» يُضاف من زره ولا يُكتب يدويًا.
    if (!OPTION_ID.test(option.id))
      return "اسم داخلي لأحد الخيارات غير صالح؛ اتركه يُنشأ تلقائيًا من الشاشة، أو استعمل حروفًا إنجليزية صغيرة وأرقامًا تبدأ بحرف.";
    if (RESERVED_OPTION_IDS.includes(option.id))
      return `المعرّف «${option.id}» محجوز لقيمة النظام ولا يصلح خيارًا.`;
    if (seen.has(option.id)) return `معرّف الخيار «${option.id}» مكرر.`;
    seen.add(option.id);
    if (option.isOther && option.id !== OTHER_OPTION_ID)
      return "خيار «أخرى (حدد)» يُضاف من زر «إضافة خيار «أخرى (حدد)»» ولا يُكتب اسمه الداخلي يدويًا.";
  }
  const schema = draft.valueSchema;
  if (schema) {
    if (schema.min !== undefined && schema.max !== undefined && schema.min > schema.max)
      return "الحد الأدنى للقيمة أكبر من الحد الأعلى.";
    if (!valueSchemaFitsAnswerType(schema, type)) return "شكل القيمة لا يناسب نوع الإجابة.";
  }
  return null;
}

/** شكل قيمة افتراضي آمن للمبلغ المالي: منزلتان عشريتان وعملة (ما يقرؤه المحرك والمدقق لـ isMoneyFactor). */
export const DEFAULT_MONEY_VALUE_SCHEMA: FieldValueSchema = {
  type: "decimal",
  min: 0,
  precision: 2,
  currency: "SAR",
};

// ---------------------------------------------------------------------------------------------------------------------
// سجل الأثر

type VersionStatus = "draft" | "published" | "retired";
export type FieldUsageVersionInput = {
  versionId: number;
  policyId: number;
  policyName?: string | null;
  versionNumber: number;
  status: VersionStatus;
  fieldSchema: unknown;
  ruleSchema: unknown;
  /** benefit_rules.sourceFieldKey لهذه النسخة إن وُجد: صيغة الاستحقاق تقرأ المفهوم. */ benefitSourceFieldKey?:
    string | null;
};
export type FieldUsageVersion = {
  versionId: number;
  policyId: number;
  policyName: string | null;
  versionNumber: number;
  status: VersionStatus;
  fields: string[];
  factors: string[];
  conditions: string[];
  mappings: number;
  /** استثناءات v1 ومحاور الجداول والإرشاد: مواضع أخرى يقرأ فيها المخطط مفتاح المفهوم. */ other: string[];
};
/**
 * publishedCount وretiredCount معًا «نسخ غير مسودة»: المتقاعدة ما زالت سارية على الطلبات المثبتة عليها أو الجارية
 * (effectiveVersionsAt يعدّها سارية)، فتعديل معنى مفتاح تستعمله يعيد تعريف ما تُحكم به تلك الطلبات بصمت.
 */
export type FieldUsage = {
  key: string;
  versions: FieldUsageVersion[];
  publishedCount: number;
  retiredCount: number;
  draftCount: number;
};

const REFERENCE_KEYS = new Set([
  "factKey",
  "fromFact",
  "toFact",
  "field",
  "fieldKey",
  "fieldId",
  "fromField",
  "judgmentKey",
]);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function referencesKey(node: unknown, key: string, depth = 0): boolean {
  if (depth > 12) return false;
  if (Array.isArray(node)) return node.some(item => referencesKey(item, key, depth + 1));
  if (!isRecord(node)) return false;
  return Object.entries(node).some(
    ([name, value]) =>
      (REFERENCE_KEYS.has(name) && value === key) || referencesKey(value, key, depth + 1)
  );
}

function collectFieldIds(fields: unknown, key: string, out: string[], depth = 0) {
  if (depth > 4) return;
  for (const field of listOf(fields)) {
    if (!isRecord(field)) continue;
    const ref =
      typeof field.dictionaryKey === "string" && field.dictionaryKey
        ? field.dictionaryKey
        : typeof field.id === "string"
          ? field.id
          : null;
    if (ref === key && typeof field.id === "string") out.push(field.id);
    collectFieldIds(field.itemFields, key, out, depth + 1);
  }
}

/** كل نسخة (أي حالة) تشير إلى المفتاح: حقل في نموذج الحقول، أو عامل، أو شرط/ضابط، أو صف ربط خيارات. */
export function fieldUsageOf(key: string, versions: readonly FieldUsageVersionInput[]): FieldUsage {
  const used: FieldUsageVersion[] = [];
  for (const version of versions) {
    const fields: string[] = [];
    collectFieldIds(
      isRecord(version.fieldSchema) ? version.fieldSchema.fields : undefined,
      key,
      fields
    );
    const rule = isRecord(version.ruleSchema) ? version.ruleSchema : {};
    const factors = listOf(rule.factors).flatMap(factor =>
      isRecord(factor) && factor.fieldId === key ? [String(factor.id ?? factor.label ?? key)] : []
    );
    const conditions = [...listOf(rule.conditions), ...listOf(rule.controls)].flatMap(item =>
      isRecord(item) && referencesKey(item, key) ? [String(item.id ?? item.label ?? "")] : []
    );
    const mappings = listOf(rule.dictionaryMappings).filter(
      row => isRecord(row) && row.fieldKey === key
    ).length;
    const other = (["exceptions", "tables", "guidance"] as const).flatMap(section =>
      listOf(rule[section]).flatMap((item, index) =>
        referencesKey(item, key)
          ? [
              `${section}:${isRecord(item) && (item.id ?? item.label) ? String(item.id ?? item.label) : index}`,
            ]
          : []
      )
    );
    if (version.benefitSourceFieldKey === key) other.push("benefit:sourceFieldKey");
    if (fields.length || factors.length || conditions.length || mappings || other.length)
      used.push({
        versionId: version.versionId,
        policyId: version.policyId,
        policyName: version.policyName ?? null,
        versionNumber: version.versionNumber,
        status: version.status,
        fields,
        factors,
        conditions,
        mappings,
        other,
      });
  }
  used.sort((a, b) => a.policyId - b.policyId || a.versionNumber - b.versionNumber);
  return {
    key,
    versions: used,
    publishedCount: used.filter(item => item.status === "published").length,
    retiredCount: used.filter(item => item.status === "retired").length,
    draftCount: used.filter(item => item.status === "draft").length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// تصنيف التعديل

export type FieldSnapshot = {
  name: string;
  description: string;
  unitLabel: string | null;
  defaultStage: string;
  answerType: AnswerType | null;
  valueSchema: unknown;
  subject: string | null;
  options: FieldOptionV2[];
  card: FieldCard | null;
};
export type FieldChangeClass = {
  /** تغيرت تسمية أو وحدة أو صياغة نصوص البطاقة (الغرض والمصدر والتصحيح) أو مرحلة افتراضية أو تسمية خيار: تعديل عرض. */
  display: string[];
  /** تغيّر وصف أو نوع أو شكل قيمة أو موضوع أو علامة «أخرى» أو أزيل خيار: يُرفض على مفتاح تستعمله نسخة منشورة أو متقاعدة. */
  meaning: string[];
  addedOptions: string[];
  removedOptions: string[];
};

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * البطاقة سمةً سمة: الحساسية والتعبئة المسبقة والصلاحية والجمهور تحكم من يرى القيمة وهل تُعبأ مسبقًا وإلى متى تُعتمد،
 * فتغييرها تغيير معنى (يُرفض على مفتاح منشور). الغرض والمصدر والتصحيح نصوص صياغة فقط: عرض (المصدر عرض صراحةً).
 * غياب prefillable يعادل false وغياب validityDays يعادل null (الإغلاق الافتراضي في isPrefillable/isCardExpired).
 */
const CARD_MEANING_ATTRIBUTES = [
  "sensitivity",
  "prefillable",
  "validityDays",
  "audienceAr",
] as const;
const CARD_DISPLAY_ATTRIBUTES = ["purposeAr", "sourceAr", "correctionAr"] as const;
function classifyCard(
  before: FieldCard | null,
  after: FieldCard | null,
  display: string[],
  meaning: string[]
) {
  const norm = (card: FieldCard | null, name: string): unknown => {
    const value = (card as Record<string, unknown> | null)?.[name];
    if (name === "prefillable") return value === true;
    return value === undefined ? null : value;
  };
  for (const name of CARD_MEANING_ATTRIBUTES)
    if (!same(norm(before, name), norm(after, name))) meaning.push(`card.${name}`);
  if (CARD_DISPLAY_ATTRIBUTES.some(name => !same(norm(before, name), norm(after, name))))
    display.push("card");
}

export function classifyFieldChange(before: FieldSnapshot, after: FieldSnapshot): FieldChangeClass {
  const display: string[] = [];
  const meaning: string[] = [];
  if (before.name !== after.name) display.push("name");
  if (before.unitLabel !== after.unitLabel) display.push("unitLabel");
  if (before.defaultStage !== after.defaultStage) display.push("defaultStage");
  classifyCard(before.card, after.card, display, meaning);
  if (before.description !== after.description) meaning.push("description");
  if (before.answerType !== after.answerType) meaning.push("answerType");
  if (!same(before.valueSchema, after.valueSchema)) meaning.push("valueSchema");
  if (before.subject !== after.subject) meaning.push("subject");
  const beforeById = new Map(before.options.map(option => [option.id, option]));
  const afterById = new Map(after.options.map(option => [option.id, option]));
  const removedOptions = before.options
    .filter(option => !afterById.has(option.id))
    .map(option => option.id);
  const addedOptions = after.options
    .filter(option => !beforeById.has(option.id))
    .map(option => option.id);
  if (removedOptions.length) meaning.push("optionRemoved");
  for (const option of after.options) {
    const old = beforeById.get(option.id);
    if (!old) continue;
    if (Boolean(old.isOther) !== Boolean(option.isOther)) meaning.push(`optionOther:${option.id}`);
    else if (old.labelAr !== option.labelAr) display.push(`optionLabel:${option.id}`);
  }
  return { display, meaning, addedOptions, removedOptions };
}

/**
 * أسماء عربية لرموز تغيير المعنى (classifyFieldChange().meaning) في رسالة الرفض التي يراها مسؤول السياسة. الرموز نفسها تبقى
 * في metadata سجل التدقيق وحده. options: خيارات المفهوم لتسمية الخيار باسمه العربي في «علامة «أخرى»».
 */
const MEANING_LABELS_AR: Readonly<Record<string, string>> = {
  description: "الوصف",
  answerType: "نوع الإجابة",
  valueSchema: "شكل القيمة",
  subject: "الموضوع",
  optionRemoved: "حذف خيار",
  "card.sensitivity": "حساسية البيانات",
  "card.prefillable": "التعبئة المسبقة",
  "card.validityDays": "مدة الصلاحية",
  "card.audienceAr": "من يرى القيمة",
};
export function fieldChangeMeaningLabelsAr(
  meaning: readonly string[],
  options: readonly FieldOptionV2[] = []
): string[] {
  const labels = meaning.map(code => {
    if (code.startsWith("optionOther:")) {
      const option = options.find(item => item.id === code.slice("optionOther:".length));
      return option ? `علامة «أخرى» في خيار «${option.labelAr}»` : "علامة «أخرى» في خيار";
    }
    return MEANING_LABELS_AR[code] ?? "تعريف المفهوم";
  });
  return Array.from(new Set(labels));
}
/** خطأ تعارض يحمل سجل الأثر؛ trpc.ts يعرضه في data.fieldUsage للمحرر. */
export class FieldChangeConflict extends Error {
  constructor(
    message: string,
    readonly fieldUsage: FieldUsage
  ) {
    super(message);
    this.name = "FieldChangeConflict";
  }
}
export const fieldUsageCauseOf = (error: unknown): FieldUsage | null => {
  const cause = (error as { cause?: unknown } | null)?.cause;
  return cause instanceof FieldChangeConflict ? cause.fieldUsage : null;
};
