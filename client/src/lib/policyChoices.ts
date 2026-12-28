/**
 * خيارات حقول الاختيار و«أخرى (حدد)» في واجهات المتقدم: مصدر واحد لـ Apply وProxyApply وResubmitApplication
 * وCompleteApplication. الخادم هو الحكم (otherSpecifyIssues وundeclaredChoiceIssue).
 */
import {
  OTHER_TEXT_MAX,
  OTHER_TEXT_MIN,
  isOtherOption,
  otherTextKey,
} from "@shared/rules/dictionaryV2";
import type { FieldDefinitionKind } from "@shared/workflow/versioning";
import {
  ANSWER_TYPES,
  MAX_REPEATING_ITEMS,
  NOT_APPLICABLE_ANSWER,
  UNKNOWN_ANSWER,
  answerTypeOf,
  applicantDataToForm,
  fallbackAnswerType,
  formToApplicantData,
  parseArabicNumber,
  visibilityOf,
  type AnswerType,
  type ProgramField,
  type ShowWhen,
} from "@shared/rules/programFields";

/** خيار حقل اختيار من القاموس: isOther = «أخرى (حدد)» يُكتب معه نص ويُحال للمراجعة ولا يُرفض. countable: خيار معدود يُكتب معه عدد. */
export type FieldOption = { id: string; labelAr: string; isOther?: boolean; countable?: boolean };
/**
 * حقل نموذج المتقدم كما في fieldSchema النسخة. الحقول القديمة (kind فقط، أو بلا نوع ومعها عامل) تبقى كما كانت؛ والحقول الجديدة تحمل answerType
 * وsectionAr وshowWhen وغيرها من شكل الحقول (shared/rules/programFields.ts) وهو مصدر الأنواع والتحويل.
 */
export type FieldDefinition = {
  id: string;
  label: string;
  kind?: FieldDefinitionKind;
  stage?: string;
  required?: boolean;
  options?: FieldOption[];
  answerType?: AnswerType;
  dictionaryKey?: string;
  sectionAr?: string;
  helpAr?: string;
  min?: number;
  max?: number;
  precision?: number;
  maxLength?: number;
  showWhen?: ShowWhen;
  itemFields?: ProgramField[];
  maxItems?: number;
  documentType?: string;
  currency?: string;
  unit?: string;
};
/** helpAr (ج): نص مساعد للحقل للعرض وحده تحت السؤال، كنص تحت حقل الدخل. لا يقرؤه المحرك. */
export type RuleFactor = {
  fieldId: string;
  kind?: "numeric_band" | "select";
  bands?: Array<{ label: string; equals?: string }>;
  helpAr?: string;
};

/** النص المساعد للعامل إن كان نصًا غير فارغ، وإلا null (المدقق factor_help_invalid يمنع غير النص في النشر، وهنا لا يُعرض غيره). */
export function factorHelpText(
  factor: RuleFactor | undefined,
  field?: Pick<FieldDefinition, "helpAr">
): string | null {
  const text = factor?.helpAr ?? field?.helpAr;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/**
 * خيارات حقل الاختيار: options المعلنة في نموذج حقول النسخة (خيارات القاموس مجمّدة فيها، ومنها «أخرى (حدد)»)، وإلا شرائح العامل. null لحقل
 * ليس اختيارًا. هذا المصدر نفسه يتحقق منه الخادم (otherSpecifyIssues) ويفحصه مدقق الربط (dictionaryFindings)؛ ولا يُقرأ القاموس حيًّا.
 */
export function choicesFor(
  field: FieldDefinition,
  factor: RuleFactor | undefined
): FieldOption[] | null {
  const declared = Array.isArray(field.options)
    ? field.options.filter(option => option && typeof option.id === "string" && option.id !== "")
    : [];
  if (declared.length) return declared;
  if (factor?.kind === "select" || field.kind === "select")
    return (factor?.bands ?? []).map(band => ({
      id: band.equals ?? band.label,
      labelAr: band.label,
    }));
  return null;
}

/** خيار «أخرى (حدد)» المختار في الحقل (isOther أو المعرّف «other» كما يقرؤه الخادم والمحرك)، أو null. */
export function chosenOtherOption(
  field: FieldDefinition,
  factor: RuleFactor | undefined,
  value: string | undefined
): FieldOption | null {
  const choices = choicesFor(field, factor);
  if (!choices || !value) return null;
  if (value.startsWith("[")) {
    // اختيار متعدد: القيمة نص JSON لمصفوفة خيارات؛ «أخرى» مختارة إن كان أحدها isOther.
    const picked = parseMulti(value).map(item => item.id);
    return choices.find(item => picked.includes(item.id) && isOtherOption(item)) ?? null;
  }
  const option = choices.find(item => item.id === value) ?? { id: value, labelAr: "أخرى (حدد)" };
  return isOtherOption(option) ? option : null;
}

/** سبب عدم اكتمال نص «أخرى» بالعربية، أو null. الفراغ بيانات ناقصة لا رفض (الخادم يوقفه بـ missing_data). */
export function otherTextProblem(text: string | undefined): string | null {
  const length = (text ?? "").trim().length;
  if (length < OTHER_TEXT_MIN) return "اكتب ما ينطبق عليك (حرفين على الأقل).";
  if (length > OTHER_TEXT_MAX) return `اختصر النص إلى ${OTHER_TEXT_MAX} حرف كحد أعلى.`;
  return null;
}

/** أول حقل اختير فيه «أخرى» بلا نص صالح، لرسالة الإرشاد وتعطيل الإرسال بسبب ظاهر. */
export function firstOtherSpecifyGap(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): { field: FieldDefinition; option: FieldOption } | null {
  for (const field of fields) {
    const option = chosenOtherOption(
      field,
      factors?.find(item => item.fieldId === field.id),
      form[field.id]
    );
    if (option && otherTextProblem(form[otherTextKey(field.id)])) return { field, option };
  }
  return null;
}

/** يحذف نص «أخرى» لحقل لم يعد «أخرى» مختارًا فيه (فلا يُرسل نص قديم من مسودة)، ويقص المسافات من النص المرسل. */
export function dropStaleOtherText(
  data: Record<string, unknown>,
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined
): Record<string, unknown> {
  for (const field of fields) {
    const key = otherTextKey(field.id);
    if (!(key in data)) continue;
    const value = data[field.id];
    const raw =
      typeof value === "string" ? value : Array.isArray(value) ? JSON.stringify(value) : undefined;
    if (
      !chosenOtherOption(
        field,
        factors?.find(item => item.fieldId === field.id),
        raw
      )
    )
      delete data[key];
    else if (typeof data[key] === "string") data[key] = (data[key] as string).trim();
  }
  return data;
}

// ---------------------------------------------------------------------------------------------------------------------
// أنواع الإجابة في النموذج: المحوّلات كلها فوق shared/rules/programFields.ts، فلا يعرف العميل نسخة ثانية من القواعد.

export { UNKNOWN_ANSWER, NOT_APPLICABLE_ANSWER, MAX_REPEATING_ITEMS };

/** نص حقل الاختيار المتعدد: مصفوفة {id, count?}. نص غير صالح أو «غير معروف» يعطي قائمة فارغة. */
export type MultiItem = { id: string; count?: number };
export function parseMulti(raw: string | undefined): MultiItem[] {
  if (!raw || raw === UNKNOWN_ANSWER) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): MultiItem[] => {
      if (typeof item === "string") return [{ id: item }];
      if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
        const count = (item as { count?: unknown }).count;
        return [
          typeof count === "number" && Number.isFinite(count)
            ? { id: (item as { id: string }).id, count }
            : { id: (item as { id: string }).id },
        ];
      }
      return [];
    });
  } catch {
    return [];
  }
}

/** صفوف الحقل المتكرر: مصفوفة كائنات (قيم الصف نصوص أو أرقام). */
export type RepeatRow = Record<string, string | number>;
export function parseRows(raw: string | undefined): RepeatRow[] {
  if (!raw || raw === UNKNOWN_ANSWER) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (row): row is RepeatRow => Boolean(row) && typeof row === "object" && !Array.isArray(row)
        )
      : [];
  } catch {
    return [];
  }
}
const rowHasValue = (row: RepeatRow) =>
  Object.values(row).some(value =>
    typeof value === "string" ? value.trim() !== "" : typeof value === "number"
  );

/**
 * نوع الإدخال المعروض. explicit = الحقل يعلن answerType (حقل جديد) فيصح معه «لا أعرف» وبطاقات الاختيار؛ والحقل القديم (kind أو عامل) يبقى قائمة وحقلًا
 * كما كان. الحقل الرقمي القديم (numeric_band) يقبل الكسر العشري كما كان (money بلا قيد خانات).
 */
export function uiTypeOf(
  field: FieldDefinition,
  factor: RuleFactor | undefined
): { type: AnswerType; explicit: boolean } {
  if (field.answerType && (ANSWER_TYPES as readonly string[]).includes(field.answerType))
    return { type: field.answerType, explicit: true };
  const choices = choicesFor(field, factor);
  if (choices && choices.length)
    return {
      type: field.kind === "multi_select" ? "multi_choice" : "single_choice",
      explicit: false,
    };
  if (field.kind) {
    if (field.kind === "numeric_band") return { type: "money", explicit: false };
    const base = fallbackAnswerType(field.kind, null).answerType;
    if (base && base !== "single_choice" && base !== "multi_choice")
      return { type: base, explicit: false };
    return { type: "text", explicit: false };
  }
  if (factor?.kind === "numeric_band") return { type: "money", explicit: false };
  return { type: "text", explicit: false };
}

/** هل يقبل الحقل إجابة «لا أعرف»؟ حقل جديد اختياري رقمي أو اختيار (كما يقبله الخادم). */
export function allowsUnknown(field: FieldDefinition, factor: RuleFactor | undefined): boolean {
  const { type, explicit } = uiTypeOf(field, factor);
  return (
    explicit &&
    !field.required &&
    (type === "integer" ||
      type === "money" ||
      type === "percent" ||
      type === "single_choice" ||
      type === "multi_choice")
  );
}

/** يكيّف حقل النموذج إلى ProgramField ليعمل عليه المحوّل المشترك (النوع المعروض والخيارات المحسوبة من الشرائح للحقل القديم). */
export function toProgramField(
  field: FieldDefinition,
  factor: RuleFactor | undefined
): ProgramField {
  const { type } = uiTypeOf(field, factor);
  const choices = choicesFor(field, factor);
  return {
    ...(field as object),
    id: field.id,
    dictionaryKey: field.dictionaryKey ?? field.id,
    label: field.label,
    stage: "applicant",
    required: Boolean(field.required),
    answerType: type,
    options: choices && choices.length ? choices : field.options,
  } as ProgramField;
}
const programFieldsOf = (
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined
) =>
  fields.map(field =>
    toProgramField(
      field,
      factors?.find(item => item.fieldId === field.id)
    )
  );

/** خانات الصف الرقمية تحفظ نصًّا خامًا أثناء الكتابة؛ عند البناء للحفظ والإرسال تصير رقمًا متى قُرئت (وغير المقروءة تبقى نصًّا لتُرفض). */
function numericCellsParsed(field: FieldDefinition, row: RepeatRow): RepeatRow {
  const next: RepeatRow = { ...row };
  for (const item of (field.itemFields ?? []) as unknown as FieldDefinition[]) {
    const value = next[item.id];
    const { type } = uiTypeOf(item, undefined);
    if (
      typeof value !== "string" ||
      !(type === "integer" || type === "money" || type === "percent")
    )
      continue;
    const n = parseArabicNumber(value);
    if (n !== null) next[item.id] = n;
  }
  return next;
}

/** صفوف متكررة فارغة تسقط، وقائمة فارغة تصير فراغًا (الإجابة غائبة لا صفوفًا فارغة). */
function cleanedForm(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): Record<string, string> {
  const out = { ...form };
  for (const field of fields) {
    const { type } = uiTypeOf(
      field,
      factors?.find(item => item.fieldId === field.id)
    );
    const raw = out[field.id];
    if (typeof raw !== "string" || raw === UNKNOWN_ANSWER) continue;
    if (type === "repeating") {
      const rows = parseRows(raw)
        .map(row => numericCellsParsed(field, row))
        .filter(rowHasValue);
      if (rows.length) out[field.id] = JSON.stringify(rows);
      else delete out[field.id];
    } else if (type === "multi_choice") {
      const items = parseMulti(raw);
      if (items.length) out[field.id] = JSON.stringify(items);
      else delete out[field.id];
    }
  }
  return out;
}

type VisibilityWalk = {
  field: FieldDefinition;
  state: "visible" | "hidden" | "undecided" | "derived";
};
/** مسير الظهور بترتيب النسخة على بيانات العمل نفسها التي يمشيها الخادم (normalizeAnswers): المخفي يُعلَّم «لا ينطبق»، وغير المحسوم يُحذف. */
function visibilityWalk(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): VisibilityWalk[] {
  const adapted = programFieldsOf(fields, factors);
  const working: Record<string, unknown> = {
    ...formToApplicantData(adapted, cleanedForm(fields, factors, form)),
  };
  return fields.map((field, index) => {
    const program = adapted[index]!;
    if (answerTypeOf(program) === "derived") return { field, state: "derived" as const };
    const state = visibilityOf(program, working);
    if (state !== "visible") {
      delete working[field.id];
      if (state === "hidden") working[field.id] = NOT_APPLICABLE_ANSWER;
    }
    return { field, state };
  });
}

/**
 * الحقول الظاهرة الآن بحسب الإجابات (showWhen): المخفي وغير المحسوم لا يظهران، فيظهر الحقل التابع فور إجابة بوابته في موضعه. الترتيب ترتيب النسخة،
 * والمشتق (derived) لا يظهر أبدًا. تابع بوابة مخفية مخفي بدوره.
 */
export function visibleFieldsOf(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): FieldDefinition[] {
  return visibilityWalk(fields, factors, form)
    .filter(entry => entry.state === "visible")
    .map(entry => entry.field);
}

/**
 * الحقول المطلوبة (غير المشتقة) التي لم يُحسم انطباقها: بوابتها فارغة أو «لا أعرف». الخادم يرفض كل واحد منها (applicability_undecided)، فهي نقص
 * يُنسب إلى بوابته في الواجهة حتى تُحسم.
 */
export function undecidedRequiredOf(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): FieldDefinition[] {
  return visibilityWalk(fields, factors, form)
    .filter(entry => entry.state === "undecided" && entry.field.required)
    .map(entry => entry.field);
}

function collectGateIds(cond: ShowWhen | undefined, out: string[]): void {
  if (!cond) return;
  if (cond.op === "equals" || cond.op === "in") {
    if (!out.includes(cond.field)) out.push(cond.field);
  } else if (cond.op === "all" || cond.op === "any")
    cond.predicates.forEach(item => collectGateIds(item, out));
  else if (cond.op === "not") collectGateIds(cond.predicate, out);
}

/**
 * بوابات الحقل غير المحسوم الظاهرة الآن (حقول showWhen التي يُجاب عنها في النموذج). بوابة غير ظاهرة (غير محسومة بدورها) تُستبدل ببواباتها،
 * فينتهي النقص دائمًا عند سؤال يستطيع المتقدم أن يجيبه.
 */
export function undecidedGatesOf(
  field: FieldDefinition,
  fields: readonly FieldDefinition[],
  visible: readonly FieldDefinition[]
): FieldDefinition[] {
  const shown = new Set(visible.map(item => item.id));
  const out: FieldDefinition[] = [];
  const seen = new Set<string>();
  const visit = (current: FieldDefinition) => {
    const refs: string[] = [];
    collectGateIds(current.showWhen, refs);
    for (const id of refs) {
      if (seen.has(id)) continue;
      seen.add(id);
      const gate = fields.find(item => item.id === id);
      if (!gate) continue;
      if (shown.has(id)) out.push(gate);
      else visit(gate);
    }
  };
  visit(field);
  return out;
}

/** بيانات مقدّم الطلب للإرسال والحفظ من حالة النموذج: للحقول الظاهرة فقط، بالأرقام اللاتينية، والمصفوفات والكائنات محفوظة. */
export function applicantDataFromForm(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  form: Record<string, string>
): Record<string, unknown> {
  const visible = new Set(visibleFieldsOf(fields, factors, form).map(field => field.id));
  const active = fields.filter(
    field =>
      visible.has(field.id) &&
      uiTypeOf(
        field,
        factors?.find(item => item.fieldId === field.id)
      ).type !== "attachment"
  );
  const data = formToApplicantData(
    programFieldsOf(active, factors),
    cleanedForm(active, factors, form)
  );
  return dropStaleOtherText(data, active, factors);
}

/** حالة النموذج من بيانات الطلب (مسودة أو طلب سابق) مع حفظ المصفوفات والكائنات نصَّ JSON، فلا يُسقط الاستئناف قيمة مركبة. */
export function formFromApplicantData(
  fields: readonly FieldDefinition[],
  factors: readonly RuleFactor[] | undefined,
  data: Record<string, unknown> | null | undefined
): Record<string, string> {
  return applicantDataToForm(programFieldsOf(fields, factors), data ?? {});
}

/** قيمة سابقة (من إجابات سابقة) إلى نص النموذج. */
export function valueToFormString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** هل أُجيب عن الحقل؟ «لا أعرف» ليس إجابة لحقل مطلوب، والصفوف الفارغة والقائمة الفارغة ليست إجابة. */
export function isAnswered(
  field: FieldDefinition,
  factor: RuleFactor | undefined,
  form: Record<string, string>
): boolean {
  const { type } = uiTypeOf(field, factor);
  const raw = (form[field.id] ?? "").trim();
  if (raw === "") return false;
  if (raw === UNKNOWN_ANSWER) return !field.required && allowsUnknown(field, factor);
  if (type === "repeating") return parseRows(raw).some(rowHasValue);
  if (type === "multi_choice") return parseMulti(raw).length > 0;
  return true;
}

const numberRange = (field: FieldDefinition, type: AnswerType) =>
  type === "percent"
    ? { min: field.min ?? 0, max: field.max ?? 100 }
    : { min: field.min ?? 0, max: field.max ?? 1e12 };

/** سبب عربي لقيمة رقمية أو تاريخ غير صالحة (أو null). الفراغ ليس خطأً هنا؛ الإلزام في isAnswered. */
export function answerProblem(
  field: FieldDefinition,
  factor: RuleFactor | undefined,
  raw: string | undefined
): string | null {
  const text = (raw ?? "").trim();
  if (text === "" || text === UNKNOWN_ANSWER) return null;
  const { type } = uiTypeOf(field, factor);
  if (type === "repeating") return repeatingProblem(field, text);
  if (type === "integer" || type === "money" || type === "percent") {
    const n = parseArabicNumber(text);
    if (n === null) return "اكتب رقمًا بالأرقام فقط.";
    if (type === "integer" && !Number.isInteger(n)) return "اكتب عددًا صحيحًا بلا كسور.";
    const { min, max } = numberRange(field, type);
    if (n < min || n > max) return `اكتب قيمة بين ${min} و${max}.`;
  }
  if (type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return "اختر تاريخًا صالحًا.";
  return null;
}

/**
 * سبب عربي لصف متكرر يرفضه الخادم (normalizeRepeating)، أو null: صف فيه قيمة وتنقصه خانة مطلوبة (الفراغ و«لا أعرف» نقص)، أو خانة رقمية أو تاريخ
 * غير مقروء. الصف الفارغ يسقط قبل الإرسال فلا يُحسب.
 */
function repeatingProblem(field: FieldDefinition, raw: string): string | null {
  const items = (field.itemFields ?? []) as unknown as FieldDefinition[];
  const rows = parseRows(raw);
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!rowHasValue(row)) continue;
    for (const item of items) {
      const cell = row[item.id];
      const text = cell === undefined || cell === null ? "" : String(cell).trim();
      if (item.required && (text === "" || text === UNKNOWN_ANSWER))
        return `أكمل «${item.label}» في الصف ${index + 1}.`;
      const problem = answerProblem(item, undefined, text);
      if (problem) return `الصف ${index + 1}، «${item.label}»: ${problem}`;
    }
  }
  return null;
}

/** صلاحية أولية لإجابة حقل ظاهر: ناقص (مطلوب بلا إجابة) أو غير صالح. الخادم هو الحكم النهائي. */
export function fieldGap(
  field: FieldDefinition,
  factor: RuleFactor | undefined,
  form: Record<string, string>
): "missing" | "invalid" | null {
  if (uiTypeOf(field, factor).type === "attachment") return null;
  if (field.required && !isAnswered(field, factor, form)) return "missing";
  return answerProblem(field, factor, form[field.id]) ? "invalid" : null;
}

export const DEFAULT_SECTION_AR = "بيانات الحالة";
export type FormStep = { titleAr: string; fields: FieldDefinition[] };
/** خطوات النموذج بحسب sectionAr (الترتيب ترتيب أول ظهور)، والحقول بلا قسم تحت «بيانات الحالة». قسم كل حقوله مخفية لا يظهر. */
export function stepsOf(
  allFields: readonly FieldDefinition[],
  visible: readonly FieldDefinition[]
): FormStep[] {
  const order: string[] = [];
  for (const field of allFields) {
    const title = field.sectionAr?.trim() || DEFAULT_SECTION_AR;
    if (!order.includes(title)) order.push(title);
  }
  const shown = new Set(visible.map(field => field.id));
  return order
    .map(titleAr => ({
      titleAr,
      fields: allFields.filter(
        field => shown.has(field.id) && (field.sectionAr?.trim() || DEFAULT_SECTION_AR) === titleAr
      ),
    }))
    .filter(step => step.fields.length > 0);
}

/** نوع مستند حقل المرفق: documentType المعلن، وإلا معرّف الحقل. */
export const attachmentTypeOf = (field: Pick<FieldDefinition, "id" | "documentType">): string =>
  field.documentType || field.id;
