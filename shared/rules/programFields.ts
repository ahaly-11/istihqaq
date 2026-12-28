/**
 * حقول البرنامج: مصدر واحد مشترك بين العميل والخادم لأنواع الإجابة وبطاقة الحقل وشرط الإظهار وتطبيع القيم والتحقق منها.
 *
 * وحدة نقية: لا قاعدة بيانات ولا واجهة ولا اعتماديات جديدة. المحرك لا يتغير؛ الحقل بلا عامل «سؤال عادي».
 *
 * قراءات متمايزة لا تُدمج (صفر، ولا، وفارغ، وغير معروف، ومتعذر التحقق، وغير منطبق):
 *  - 0 رقم صالح؛ - «no» خيار؛ - الفراغ غياب المفتاح؛
 *  - UNKNOWN_ANSWER إجابة صريحة «غير معروف» لحقل اختياري رقمي/اختيار؛
 *  - NOT_APPLICABLE_ANSWER علامة صريحة يضعها normalizeAnswers لحقل أخفاه showWhen (ليس غيابًا).
 * المعرفان "unknown" و"not_applicable" محجوزان؛ خيار قاموس يحمل أحدهما يُقرأ كالعلامة.
 */
import { CALENDARS } from "./conditionsV2";
import {
  OTHER_TEXT_MAX,
  OTHER_TEXT_MIN,
  isOtherOption,
  otherTextKey,
  type FieldOptionV2,
} from "./dictionaryV2";
import { FIELD_DEFINITION_KINDS, type FieldDefinitionKind } from "../workflow/versioning";

export const ANSWER_TYPES = [
  "text",
  "integer",
  "money",
  "percent",
  "date",
  "single_choice",
  "multi_choice",
  "repeating",
  "attachment",
  "derived",
] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number];

export const UNKNOWN_ANSWER = "unknown";
export const NOT_APPLICABLE_ANSWER = "not_applicable";

/** حدود الإدخال قبل أي معالجة (سقف العمق والحجم الإجمالي). */
export const MAX_INPUT_DEPTH = 8;
export const MAX_INPUT_NODES = 10_000;
export const MAX_INPUT_BYTES = 64 * 1024;
export const MAX_REPEATING_ITEMS = 20;
const DEFAULT_TEXT_MAX = 500;
const DEFAULT_COUNT_MAX = 99;
const MAX_MAGNITUDE = 1e12;

/** بطاقة الحقل. الإغلاق افتراضي: لا تُحتسب prefillable ولا sensitivity إلا إذا ذُكرتا صراحة. */
export type FieldCard = {
  purposeAr?: string;
  sourceAr?: string;
  audienceAr?: string;
  correctionAr?: string;
  sensitivity?: "normal" | "personal" | "sensitive";
  /** متى ينتهي الاعتماد على القيمة (بالأيام). null/غياب = لا انتهاء مصرّح به. */
  validityDays?: number | null;
  prefillable?: boolean;
};

/** قابل للتعبئة المسبقة فقط إذا صرّحت البطاقة بـ prefillable:true وsensitivity:"normal". بطاقة NULL = لا. */
export const isPrefillable = (card: FieldCard | null | undefined): boolean =>
  card?.prefillable === true && card.sensitivity === "normal";
/** مقنَّع عند العرض ما لم تُصرّح البطاقة صراحة بـ sensitivity:"normal". */
export const isMasked = (card: FieldCard | null | undefined): boolean =>
  card?.sensitivity !== "normal";
/**
 * انتهى الاعتماد على قيمة أُجيب عنها في answeredAt؟ يفشل مغلقًا: تاريخ غير صالح، أو validityDays مصرّح به وليس عددًا منتهيًا > 0
 * (0 أو سالب أو NaN أو نص) = منتهٍ. غياب validityDays (undefined/null) أو بطاقة null = لا انتهاء مصرّح به.
 */
export const isCardExpired = (
  card: FieldCard | null | undefined,
  answeredAt: Date,
  now: Date
): boolean => {
  const a = answeredAt instanceof Date ? answeredAt.getTime() : Number.NaN;
  const n = now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(a) || !Number.isFinite(n)) return true; // تاريخ غير صالح: يُعدّ منتهيًا (إغلاق)
  const days = card?.validityDays;
  if (days === undefined || days === null) return false;
  if (typeof days !== "number" || !Number.isFinite(days) || days <= 0) return true; // قيمة مصرّحة لكنها غير صالحة: إغلاق
  return n - a > days * 86_400_000;
};

export type ShowWhenValue = string | number | boolean;
/** مجموعة جزئية من Predicate في conditionsV2، لحقول مقدِّم الطلب السابقة فقط. */
export type ShowWhen =
  | { op: "equals"; field: string; value: ShowWhenValue }
  | { op: "in"; field: string; values: ReadonlyArray<string | number> }
  | { op: "all" | "any"; predicates: readonly ShowWhen[] }
  | { op: "not"; predicate: ShowWhen };

export type FieldOption = FieldOptionV2 & { countable?: boolean };

/**
 * الاشتقاق: بنيوي فقط. لا عمر بتاريخ مرجع ثابت ولا ربط includes_option بمفاتيح priorNafaqaBeneficiary وpriorRentBeneficiary.
 * العمر يعلن التقويم (مفردات المحرك CALENDARS) وتاريخ المرجع صراحة لكل نسخة، وتبقى قيمته null هنا (تُحسب وقت التقييم لا وقت الحفظ).
 */
export type Derivation =
  | { op: "items_count"; fromField: string }
  | {
      op: "age_completed_years";
      fromField: string;
      calendar: (typeof CALENDARS)[number];
      referenceDate: string | null;
    };

export type ProgramField = {
  id: string;
  dictionaryKey: string;
  label: string;
  stage: "applicant" | "review" | "committee";
  required: boolean;
  /** قديم: يُقرأ answerType منه عند غيابه (ANSWER_TYPE_FALLBACK). */
  kind?: FieldDefinitionKind;
  answerType?: AnswerType;
  sectionAr?: string;
  helpAr?: string;
  options?: FieldOption[];
  min?: number;
  max?: number;
  precision?: number;
  maxLength?: number;
  showWhen?: ShowWhen;
  itemFields?: ProgramField[];
  maxItems?: number;
  documentType?: string;
  derive?: Derivation;
  currency?: string;
  /** وحدة القيمة كما في valueSchema.unit لعوامل القواعد؛ "SAR" تجعل numeric_band مالًا (server/rulesEngine.ts وpolicyValidation isMoneyFactor). */
  unit?: string;
};

export type ProgramFieldSchema = {
  traceabilityVersion: 1;
  fields: ProgramField[];
  requiredDocuments: Array<string | { id: string; label?: string }>;
};

export type AnswerIssueCode =
  | "required_missing"
  | "invalid_type"
  | "out_of_range"
  | "invalid_precision"
  | "option_undeclared"
  | "duplicate_option"
  | "too_many_items"
  | "input_too_large"
  | "input_too_deep"
  | "schema_invalid"
  | "other_text_required"
  | "applicability_undecided";
export type AnswerIssue = { fieldId: string; code: AnswerIssueCode; messageAr: string };

export type SchemaIssueCode =
  | "duplicate_field_id"
  | "show_when_unknown_field"
  | "show_when_forward_reference"
  | "show_when_non_applicant_field"
  | "max_items_invalid"
  | "item_field_not_scalar"
  | "derivation_invalid"
  | "options_missing"
  | "reserved_id"
  | "unsafe_id"
  | "other_text_key_collision"
  | "duplicate_item_field_id"
  | "item_show_when_unsupported"
  | "item_derive_unsupported"
  | "show_when_unsupported_reference"
  | "numeric_bounds_invalid"
  | "item_other_unsupported";
export type SchemaIssue = { fieldId: string; code: SchemaIssueCode; messageAr: string };

// ---------------------------------------------------------------------------------------------------------------------
// الاحتياطي الكامل من أنواع القاموس الثمانية إلى أنواع الإجابة.
// condition وcontrol وhuman_judgment أدوار قواعد خارج الإدخال: null وintake:false.

export const ANSWER_TYPE_FALLBACK: Record<FieldDefinitionKind, AnswerType | null> = {
  numeric_band: "integer",
  select: "single_choice",
  multi_select: "multi_choice",
  date_compare: "date",
  derived: "derived",
  condition: null,
  control: null,
  human_judgment: null,
};

/** numeric_band مالي إذا أعلن عملة أو وحدته "SAR" (مطابق لـ isMoneyFactor في server/domain/policyValidation.ts وunit:"SAR" في server/rulesEngine.ts). */
export function fallbackAnswerType(
  kind: FieldDefinitionKind,
  valueSchema: { currency?: unknown; unit?: unknown; precision?: unknown } | null | undefined
): { answerType: AnswerType | null; intake: boolean } {
  const base = ANSWER_TYPE_FALLBACK[kind];
  if (base === null || base === undefined) return { answerType: null, intake: false };
  if (
    kind === "numeric_band" &&
    valueSchema &&
    typeof valueSchema === "object" &&
    (Boolean(valueSchema.currency) || valueSchema.unit === "SAR")
  )
    return { answerType: "money", intake: true };
  return { answerType: base, intake: true };
}

// تأكيد وقت التحميل أن الخريطة شاملة لكل الأنواع (يمنع انجرافًا صامتًا إذا أُضيف نوع تاسع).
for (const kind of FIELD_DEFINITION_KINDS)
  if (!(kind in ANSWER_TYPE_FALLBACK)) throw new Error(`ANSWER_TYPE_FALLBACK missing ${kind}`);

/** نوع الحقل الفعلي: الصريح، ثم الاحتياطي من kind القديم، ثم النص. */
export function answerTypeOf(
  field: Pick<ProgramField, "answerType" | "kind" | "currency" | "unit" | "precision">
): AnswerType {
  if (field.answerType) return field.answerType;
  if (field.kind) {
    const fb = fallbackAnswerType(field.kind, {
      currency: field.currency,
      unit: field.unit,
      precision: field.precision,
    }).answerType;
    if (fb) return fb;
  }
  return "text";
}

// ---------------------------------------------------------------------------------------------------------------------
// الأرقام العربية

/** حواف النص: مسافات وعلامات الاتجاه فقط (لا مسافات داخلية). */
const EDGE_STRIP = /^[\s‎‏؜]+|[\s‎‏؜]+$/g;
/** أعداد صحيحة (أو أعداد بفواصل آلاف صحيحة المجموعات) مع كسر عشري اختياري. */
const NUMBER_SHAPE = /^[+-]?(?:(?:\d+|\d{1,3}(?:[,٬]\d{3})+)(?:\.\d+)?|\.\d+)$/;

function toLatinDigits(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (c >= 0x0660 && c <= 0x0669) out += String(c - 0x0660);
    else if (c >= 0x06f0 && c <= 0x06f9) out += String(c - 0x06f0);
    else if (c === 0x066b) out += ".";
    else if (c === 0x2212) out += "-";
    else out += ch;
  }
  return out;
}

/**
 * يقرأ رقمًا بأي من الأرقام اللاتينية والعربية-الهندية والشرقية. الفاصلة العشرية العربية (٫) والنقطة عشرية.
 * الفاصلتان , و٬ تُقبلان فاصلة آلاف فقط بين مجموعات من ثلاثة أرقام ('1,234')؛ أي تجميع آخر ('1,5' '12,50') يعيد null (لا تخمين).
 * الفاصلة العربية ، والمسافات الداخلية ترفض. تُقصّ المسافات عند الحواف فقط. الفراغ يعيد null (يختلف عن 0)، وغير الرقمي null (لا NaN).
 */
export function parseArabicNumber(raw: string): number | null {
  const s = toLatinDigits(raw).replace(EDGE_STRIP, "");
  if (s === "" || !NUMBER_SHAPE.test(s)) return null;
  const n = Number(s.replace(/[,٬]/g, ""));
  return Number.isFinite(n) ? n : null;
}

type NumberReading = { kind: "blank" } | { kind: "ok"; value: number } | { kind: "invalid" };
function readNumber(raw: unknown): NumberReading {
  if (typeof raw === "number")
    return Number.isFinite(raw) ? { kind: "ok", value: raw } : { kind: "invalid" };
  if (typeof raw === "string") {
    if (raw.replace(EDGE_STRIP, "") === "") return { kind: "blank" };
    const n = parseArabicNumber(raw);
    return n === null ? { kind: "invalid" } : { kind: "ok", value: n };
  }
  return { kind: "invalid" };
}

// ---------------------------------------------------------------------------------------------------------------------
// شرط الإظهار

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function valueMatches(actual: unknown, expected: ShowWhenValue): boolean {
  if (Array.isArray(actual))
    return actual.some(item =>
      item && typeof item === "object"
        ? valueMatches((item as { id?: unknown }).id, expected)
        : valueMatches(item, expected)
    );
  if (actual === null || actual === undefined || typeof actual === "object") return false;
  return String(actual) === String(expected);
}

type Tri = "T" | "F" | "U";

/** مرجع غير مجاب أو علامة not_applicable أو unknown = غير محسوم (U). */
function isUndecidedRef(data: Record<string, unknown>, field: string): boolean {
  if (!hasOwn(data, field)) return true;
  const v = data[field];
  return v === undefined || v === null || v === NOT_APPLICABLE_ANSWER || v === UNKNOWN_ANSWER;
}

function evalShowWhen(cond: ShowWhen, data: Record<string, unknown>): Tri {
  switch (cond.op) {
    case "equals":
      if (isUndecidedRef(data, cond.field)) return "U";
      return valueMatches(data[cond.field], cond.value) ? "T" : "F";
    case "in":
      if (isUndecidedRef(data, cond.field)) return "U";
      return cond.values.some(v => valueMatches(data[cond.field], v)) ? "T" : "F";
    case "all": {
      let undecided = false;
      for (const p of cond.predicates) {
        const r = evalShowWhen(p, data);
        if (r === "F") return "F";
        if (r === "U") undecided = true;
      }
      return undecided ? "U" : "T";
    }
    case "any": {
      let undecided = false;
      for (const p of cond.predicates) {
        const r = evalShowWhen(p, data);
        if (r === "T") return "T";
        if (r === "U") undecided = true;
      }
      return undecided ? "U" : "F";
    }
    case "not": {
      const r = evalShowWhen(cond.predicate, data);
      return r === "T" ? "F" : r === "F" ? "T" : "U";
    }
    default:
      return "U";
  }
}

export type Visibility = "visible" | "hidden" | "undecided";

/**
 * حالة الظهور: بلا showWhen فمرئي دائمًا. إن كان أي حقل يشير إليه الشرط يحمل علامة not_applicable فالتابع «hidden»
 * (تابع بوابة غير منطبقة غير منطبق بدوره). وإلا يُقيَّم الشرط ثلاثي القيم (كلين): مرجع غائب أو unknown يعطي «غير محسوم»
 * (لا يُعدّ «غير منطبق»: مفردات المحرك في conditionsV2 تفرّق بين unknown وnot_applicable)، و«not» لغير المحسوم يبقى غير محسوم.
 * صحيح قطعًا = visible، وخاطئ قطعًا = hidden، وغير ذلك undecided.
 */
export function visibilityOf(
  field: Pick<ProgramField, "showWhen">,
  data: Record<string, unknown>
): Visibility {
  if (!field.showWhen) return "visible";
  const refs: string[] = [];
  collectRefs(field.showWhen, refs);
  if (refs.some(r => hasOwn(data, r) && data[r] === NOT_APPLICABLE_ANSWER)) return "hidden";
  const r = evalShowWhen(field.showWhen, data);
  return r === "T" ? "visible" : r === "F" ? "hidden" : "undecided";
}

/** مرئي قطعًا فقط؛ المخفي وغير المحسوم كلاهما غير مرئي (والفرق في visibilityOf). */
export function isVisible(
  field: Pick<ProgramField, "showWhen">,
  data: Record<string, unknown>
): boolean {
  return visibilityOf(field, data) === "visible";
}

// ---------------------------------------------------------------------------------------------------------------------
// التحقق من المخطط

const SCALAR_TYPES: readonly AnswerType[] = [
  "text",
  "integer",
  "money",
  "percent",
  "date",
  "single_choice",
];
/** معرّف آمن: يرفض __proto__ وconstructor وprototype وكل ما ليس حرفًا لاتينيًا يليه حروف/أرقام/شرطة سفلية. */
const SAFE_ID = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z][A-Za-z0-9_]{0,95}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  if (!ISO_DATE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function collectRefs(cond: ShowWhen, out: string[]): void {
  if (cond.op === "equals" || cond.op === "in") out.push(cond.field);
  else if (cond.op === "all" || cond.op === "any")
    cond.predicates.forEach(p => collectRefs(p, out));
  else if (cond.op === "not") collectRefs(cond.predicate, out);
}

/** شرط الإظهار يشير إلى حقول مقدِّم الطلب السابقة فقط (لا أمامية ولا ذاتية ولا مراجعة/لجنة). */
export function validateProgramFieldSchema(schema: ProgramFieldSchema): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const index = new Map<string, number>();
  const isReserved = (id: unknown): boolean =>
    id === UNKNOWN_ANSWER || id === NOT_APPLICABLE_ANSWER;
  const checkId = (id: string, path: string): void => {
    if (typeof id !== "string" || !SAFE_ID.test(id))
      issues.push({ fieldId: path, code: "unsafe_id", messageAr: "معرّف الحقل غير آمن." });
    else if (isReserved(id))
      issues.push({ fieldId: path, code: "reserved_id", messageAr: "المعرّف محجوز." });
  };
  const checkOptions = (options: readonly FieldOption[] | undefined, path: string): void => {
    for (const option of options ?? [])
      if (isReserved(option?.id))
        issues.push({ fieldId: path, code: "reserved_id", messageAr: "معرّف الخيار محجوز." });
  };
  /** البيانات الرقمية تفشل مغلقة: حد غير منتهٍ، أو min > max، أو precision ليس صحيحًا 0..6، أو maxLength ليس صحيحًا موجبًا. */
  const checkNumeric = (field: ProgramField, path: string): void => {
    const present = (v: unknown): boolean => v !== undefined && v !== null;
    const finite = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
    let bad = false;
    if (present(field.min) && !finite(field.min)) bad = true;
    if (present(field.max) && !finite(field.max)) bad = true;
    if (finite(field.min) && finite(field.max) && (field.min as number) > (field.max as number))
      bad = true;
    if (
      present(field.precision) &&
      !(
        Number.isInteger(field.precision) &&
        (field.precision as number) >= 0 &&
        (field.precision as number) <= 6
      )
    )
      bad = true;
    if (
      present(field.maxLength) &&
      !(Number.isInteger(field.maxLength) && (field.maxLength as number) >= 1)
    )
      bad = true;
    if (bad)
      issues.push({
        fieldId: path,
        code: "numeric_bounds_invalid",
        messageAr: "حدود الحقل الرقمية غير صالحة.",
      });
  };
  schema.fields.forEach((field, i) => {
    if (index.has(field.id))
      issues.push({ fieldId: field.id, code: "duplicate_field_id", messageAr: "معرّف الحقل مكرر." });
    else index.set(field.id, i);
  });
  schema.fields.forEach(field => {
    checkId(field.id, field.id);
    checkOptions(field.options, field.id);
    checkNumeric(field, field.id);
    const type = answerTypeOf(field);
    if (type === "single_choice" || type === "multi_choice") {
      const key = otherTextKey(field.id);
      if (key !== field.id && index.has(key))
        issues.push({
          fieldId: key,
          code: "other_text_key_collision",
          messageAr: "معرّف الحقل يتعارض مع مفتاح نص «أخرى» لحقل آخر.",
        });
    }
  });
  schema.fields.forEach((field, i) => {
    const type = answerTypeOf(field);
    if (field.showWhen) {
      const refs: string[] = [];
      collectRefs(field.showWhen, refs);
      for (const ref of refs) {
        const at = index.get(ref);
        if (at === undefined)
          issues.push({
            fieldId: field.id,
            code: "show_when_unknown_field",
            messageAr: "شرط الإظهار يشير إلى حقل غير موجود.",
          });
        else if (at >= i)
          issues.push({
            fieldId: field.id,
            code: "show_when_forward_reference",
            messageAr: "شرط الإظهار يجب أن يشير إلى سؤال سابق فقط.",
          });
        else if (["attachment", "repeating"].includes(answerTypeOf(schema.fields[at])))
          issues.push({
            fieldId: field.id,
            code: "show_when_unsupported_reference",
            messageAr: "شرط الإظهار لا يقرأ حقل مرفق أو صفوف متكررة.",
          });
        else if (schema.fields[at].stage !== "applicant")
          issues.push({
            fieldId: field.id,
            code: "show_when_non_applicant_field",
            messageAr: "شرط الإظهار يقرأ أسئلة مقدّم الطلب فقط.",
          });
      }
    }
    if (
      (type === "single_choice" || type === "multi_choice") &&
      field.stage === "applicant" &&
      (!field.options || field.options.length === 0)
    ) {
      issues.push({
        fieldId: field.id,
        code: "options_missing",
        messageAr: "حقل الاختيار بلا خيارات معلنة.",
      });
    }
    if (type === "repeating") {
      if (
        field.maxItems !== undefined &&
        (!Number.isInteger(field.maxItems) ||
          field.maxItems < 1 ||
          field.maxItems > MAX_REPEATING_ITEMS)
      ) {
        issues.push({
          fieldId: field.id,
          code: "max_items_invalid",
          messageAr: `أقصى عدد للصفوف بين 1 و${MAX_REPEATING_ITEMS}.`,
        });
      }
      const seenItems = new Set<string>();
      for (const item of field.itemFields ?? []) {
        const path = `${field.id}.${item.id}`;
        checkId(item.id, path);
        checkOptions(item.options, path);
        checkNumeric(item, path);
        const itemType = answerTypeOf(item);
        if (itemType === "single_choice" && (!item.options || item.options.length === 0))
          issues.push({
            fieldId: path,
            code: "options_missing",
            messageAr: "حقل الاختيار بلا خيارات معلنة.",
          });
        if ((item.options ?? []).some(o => o && isOtherOption(o)))
          issues.push({
            fieldId: path,
            code: "item_other_unsupported",
            messageAr: "خيار «أخرى» غير مدعوم في حقول الصف.",
          });
        if (seenItems.has(item.id))
          issues.push({
            fieldId: path,
            code: "duplicate_item_field_id",
            messageAr: "معرّف حقل الصف مكرر.",
          });
        seenItems.add(item.id);
        if (item.showWhen)
          issues.push({
            fieldId: path,
            code: "item_show_when_unsupported",
            messageAr: "شرط الإظهار غير مدعوم في حقول الصف.",
          });
        if (item.derive)
          issues.push({
            fieldId: path,
            code: "item_derive_unsupported",
            messageAr: "الاشتقاق غير مدعوم في حقول الصف.",
          });
        if (!SCALAR_TYPES.includes(answerTypeOf(item)))
          issues.push({
            fieldId: `${field.id}.${item.id}`,
            code: "item_field_not_scalar",
            messageAr: "حقل الصف يجب أن يكون من الأنواع البسيطة.",
          });
      }
    }
    if (type === "derived" || field.derive) {
      const d = field.derive as (Derivation & { reference?: unknown }) | undefined;
      let ok = false;
      if (d && d.op === "items_count") {
        const src = index.get(d.fromField);
        ok =
          src !== undefined &&
          src < i &&
          ["repeating", "multi_choice"].includes(answerTypeOf(schema.fields[src]));
      } else if (d && d.op === "age_completed_years") {
        const src = index.get(d.fromField);
        ok =
          src !== undefined &&
          src < i &&
          answerTypeOf(schema.fields[src]) === "date" &&
          (CALENDARS as readonly string[]).includes(d.calendar) &&
          d.reference === undefined &&
          (d.referenceDate === null ||
            (typeof d.referenceDate === "string" && isRealDate(d.referenceDate)));
      }
      if (!ok)
        issues.push({
          fieldId: field.id,
          code: "derivation_invalid",
          messageAr: "الاشتقاق غير صالح أو غير مصرّح بتقويمه ومرجعه.",
        });
    }
  });
  return issues;
}

// ---------------------------------------------------------------------------------------------------------------------
// التطبيع

type Scalar = { absent: true } | { absent?: false; value: string | number };

const MSG = {
  required: "هذا الحقل مطلوب.",
  type: "القيمة غير صالحة لنوع الحقل.",
  range: "القيمة خارج الحد المسموح.",
  precision: "عدد المنازل العشرية أكثر من المسموح.",
  option: "الخيار غير معلن لهذا الحقل.",
  dup: "الخيار مكرر.",
  items: "عدد الصفوف أكثر من المسموح.",
  big: "حجم البيانات أكبر من المسموح.",
  deep: "بنية البيانات أعمق من المسموح.",
  schema: "مخطط الحقول غير صالح؛ لا يمكن معالجة الإجابات.",
  undecided: "لا يمكن تحديد انطباق هذا الحقل قبل الإجابة عن السؤال السابق.",
  otherText: "اكتب ما ينطبق عليك في خانة «أخرى» (حرفين على الأقل).",
  count: "اكتب العدد لهذا الخيار.",
} as const;

const isBlank = (raw: unknown): boolean =>
  raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
const isMarker = (v: unknown): boolean => v === UNKNOWN_ANSWER || v === NOT_APPLICABLE_ANSWER;
/** أنواع تقبل «غير معروف» حين تكون اختيارية. */
const isUnknownType = (type: AnswerType): boolean =>
  type === "integer" ||
  type === "money" ||
  type === "percent" ||
  type === "single_choice" ||
  type === "multi_choice";
const unknownAllowed = (type: AnswerType, field: ProgramField): boolean =>
  !field.required &&
  (type === "integer" ||
    type === "money" ||
    type === "percent" ||
    type === "single_choice" ||
    type === "multi_choice");

function numericBounds(type: AnswerType, field: ProgramField): { min: number; max: number } {
  if (type === "percent") return { min: field.min ?? 0, max: field.max ?? 100 };
  return { min: field.min ?? 0, max: field.max ?? MAX_MAGNITUDE };
}

function normalizeScalar(
  field: ProgramField,
  type: AnswerType,
  raw: unknown,
  path: string,
  issues: AnswerIssue[]
): Scalar {
  const push = (code: AnswerIssueCode, messageAr: string): Scalar => (
    issues.push({ fieldId: path, code, messageAr }),
    { absent: true }
  );
  if (typeof raw === "string" && raw === UNKNOWN_ANSWER) {
    if (unknownAllowed(type, field)) return { value: UNKNOWN_ANSWER };
    // حقل إلزامي: «غير معروف» ليس إجابة؛ يُبلَّغ required_missing وحده (من المستدعي).
    if (field.required && isUnknownType(type)) return { absent: true };
  }
  switch (type) {
    case "text": {
      if (isBlank(raw)) return { absent: true };
      if (typeof raw !== "string") return push("invalid_type", MSG.type);
      const s = raw.trim();
      if (isMarker(s)) return push("invalid_type", MSG.type);
      if (s.length > (field.maxLength ?? DEFAULT_TEXT_MAX)) return push("out_of_range", MSG.range);
      return { value: s };
    }
    case "integer":
    case "money":
    case "percent": {
      if (isBlank(raw)) return { absent: true };
      const r = readNumber(raw);
      if (r.kind === "blank") return { absent: true };
      if (r.kind === "invalid") return push("invalid_type", MSG.type);
      const v = r.value;
      if (type === "integer" && !Number.isInteger(v)) return push("invalid_type", MSG.type);
      const { min, max } = numericBounds(type, field);
      if (v < min || v > max || Math.abs(v) > MAX_MAGNITUDE) return push("out_of_range", MSG.range);
      if (type !== "integer") {
        const p = field.precision ?? 2;
        const scaled = v * 10 ** p;
        if (Math.abs(scaled - Math.round(scaled)) > 1e-6)
          return push("invalid_precision", MSG.precision);
      }
      return { value: v };
    }
    case "date": {
      if (isBlank(raw)) return { absent: true };
      if (typeof raw !== "string") return push("invalid_type", MSG.type);
      const s = toLatinDigits(raw).trim();
      return isRealDate(s) ? { value: s } : push("invalid_type", MSG.type);
    }
    case "single_choice": {
      if (isBlank(raw)) return { absent: true };
      if (typeof raw !== "string") return push("invalid_type", MSG.type);
      return field.options?.some(o => o.id === raw)
        ? { value: raw }
        : push("option_undeclared", MSG.option);
    }
    default:
      return push("invalid_type", MSG.type);
  }
}

function normalizeMulti(
  field: ProgramField,
  raw: unknown,
  issues: AnswerIssue[]
): Array<{ id: string; count?: number }> | null {
  if (!Array.isArray(raw)) {
    issues.push({ fieldId: field.id, code: "invalid_type", messageAr: MSG.type });
    return null;
  }
  const seen = new Set<string>();
  const out: Array<{ id: string; count?: number }> = [];
  let ok = true;
  const bad = (code: AnswerIssueCode, m: string) => {
    ok = false;
    issues.push({ fieldId: field.id, code, messageAr: m });
  };
  for (const item of raw) {
    const id =
      typeof item === "string"
        ? item
        : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
          ? (item as { id: string }).id
          : null;
    if (id === null) {
      bad("invalid_type", MSG.type);
      continue;
    }
    const option = field.options?.find(o => o.id === id);
    if (!option) {
      bad("option_undeclared", MSG.option);
      continue;
    }
    if (seen.has(id)) {
      bad("duplicate_option", MSG.dup);
      continue;
    }
    seen.add(id);
    const rawCount = typeof item === "object" ? (item as { count?: unknown }).count : undefined;
    const noCount = rawCount === undefined || rawCount === null || rawCount === "";
    if (noCount && option.countable) {
      bad("required_missing", MSG.count);
      continue;
    } // خيار معدود بلا عدد: لا يُخزَّن {id} مجردًا
    if (noCount) {
      out.push({ id });
      continue;
    }
    if (!option.countable) {
      bad("invalid_type", MSG.type);
      continue;
    }
    const r = readNumber(rawCount);
    if (r.kind !== "ok" || !Number.isInteger(r.value)) {
      bad("invalid_type", MSG.type);
      continue;
    }
    if (r.value < 1 || r.value > (field.max ?? DEFAULT_COUNT_MAX)) {
      bad("out_of_range", MSG.range);
      continue;
    }
    out.push({ id, count: r.value });
  }
  return ok ? out : null;
}

function normalizeRepeating(
  field: ProgramField,
  raw: unknown,
  issues: AnswerIssue[]
): Array<Record<string, string | number>> | null {
  if (!Array.isArray(raw)) {
    issues.push({ fieldId: field.id, code: "invalid_type", messageAr: MSG.type });
    return null;
  }
  const cap = Math.min(field.maxItems ?? MAX_REPEATING_ITEMS, MAX_REPEATING_ITEMS);
  if (raw.length > cap) {
    issues.push({ fieldId: field.id, code: "too_many_items", messageAr: MSG.items });
    return null;
  }
  const before = issues.length;
  const rows: Array<Record<string, string | number>> = [];
  raw.forEach((row, i) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      issues.push({ fieldId: `${field.id}[${i}]`, code: "invalid_type", messageAr: MSG.type });
      return;
    }
    const src = row as Record<string, unknown>;
    if (!(field.itemFields ?? []).some(item => hasOwn(src, item.id) && !isBlank(src[item.id]))) {
      issues.push({ fieldId: `${field.id}[${i}]`, code: "invalid_type", messageAr: MSG.type });
      return;
    }
    const out: Record<string, string | number> = Object.create(null);
    for (const item of field.itemFields ?? []) {
      const path = `${field.id}[${i}].${item.id}`;
      const type = answerTypeOf(item);
      const r = normalizeScalar(
        item,
        type,
        hasOwn(src, item.id) ? src[item.id] : undefined,
        path,
        issues
      );
      if (r.absent) {
        const rawItem = hasOwn(src, item.id) ? src[item.id] : undefined;
        if (
          item.required &&
          (isBlank(rawItem) || (rawItem === UNKNOWN_ANSWER && isUnknownType(type)))
        )
          issues.push({ fieldId: path, code: "required_missing", messageAr: MSG.required });
      } else out[item.id] = r.value;
    }
    rows.push({ ...out });
  });
  return issues.length > before ? null : rows;
}

/**
 * عمق وعدد عقد دون تكرار ذاتي (آمن مع الدورات). الميزانية تُفحص قبل دفع الأبناء: مصفوفة بطول ملايين تُرفض
 * من طولها دون نسخها، وكائن واسع يتوقف عند أول تجاوز.
 */
function measure(data: unknown): { depth: number; nodes: number; bytes: number } {
  let depth = 0;
  let nodes = 0;
  let bytes = 0; // حد أعلى لبايتات UTF-8: طول النص × 3 لكل قيمة نصية ولكل مفتاح
  const stack: Array<[unknown, number]> = [[data, 1]];
  const over = () => {
    nodes = MAX_INPUT_NODES + 1;
  };
  outer: while (stack.length) {
    const [v, d] = stack.pop()!;
    nodes++;
    if (d > depth) depth = d;
    if (depth > MAX_INPUT_DEPTH || nodes > MAX_INPUT_NODES) break;
    if (typeof v === "string") {
      bytes += v.length * 3;
      if (bytes > MAX_INPUT_BYTES) break;
      continue;
    }
    if (!v || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      if (nodes + stack.length + v.length > MAX_INPUT_NODES) {
        over();
        break;
      }
      for (let k = 0; k < v.length; k++) stack.push([v[k], d + 1]);
    } else {
      for (const key in v as object) {
        if (!hasOwn(v as object, key)) continue;
        if (nodes + stack.length >= MAX_INPUT_NODES) {
          over();
          break outer;
        }
        bytes += key.length * 3;
        if (bytes > MAX_INPUT_BYTES) break outer;
        stack.push([(v as Record<string, unknown>)[key], d + 1]);
      }
    }
  }
  return { depth, nodes, bytes };
}

/**
 * يطبّع إجابات مقدّم الطلب على نسخة المخطط. الترتيب: سقف العمق والحجم أولًا، ثم إسقاط كل مفتاح ليس حقلًا مرئيًا من مرحلة
 * applicant ولا مفتاح otherText لحقل اختيار مرئي، ثم التحقق من النوع والحدود والخيارات. المخفي قطعًا بـ showWhen (أو التابع
 * لبوابة not_applicable) يصير علامة NOT_APPLICABLE_ANSWER ولا يُطلب. غير المحسوم (بوابة غائبة أو unknown) لا يكتب شيئًا: لا علامة ولا
 * قيمة، ويُبلَّغ applicability_undecided إن كان الحقل مطلوبًا. `at` محجوز لقرارات التاريخ المصرّحة لاحقًا (لا مرجع ثابت هنا).
 */
export function normalizeAnswers(
  schema: ProgramFieldSchema,
  data: Record<string, unknown>,
  at: Date
): { data: Record<string, unknown>; issues: AnswerIssue[] } {
  void at;
  if (validateProgramFieldSchema(schema).length > 0)
    return { data: {}, issues: [{ fieldId: "*", code: "schema_invalid", messageAr: MSG.schema }] };
  const { depth, nodes, bytes } = measure(data);
  if (depth > MAX_INPUT_DEPTH)
    return { data: {}, issues: [{ fieldId: "*", code: "input_too_deep", messageAr: MSG.deep }] };
  // التقدير الجارٍ يوقف القياس عند التجاوز، فلا JSON.stringify على مدخل كبير. ما دون السقف يُقاس بدقة (UTF-8).
  let size = nodes > MAX_INPUT_NODES || bytes > MAX_INPUT_BYTES ? Infinity : 0;
  if (size === 0) {
    try {
      size = new TextEncoder().encode(JSON.stringify(data) ?? "").length;
    } catch {
      size = Infinity;
    }
  }
  if (size > MAX_INPUT_BYTES)
    return { data: {}, issues: [{ fieldId: "*", code: "input_too_large", messageAr: MSG.big }] };

  const issues: AnswerIssue[] = [];
  const out: Record<string, unknown> = Object.create(null);
  const src = data && typeof data === "object" ? data : {};

  for (const field of schema.fields) {
    if (field.stage !== "applicant") continue;
    const type = answerTypeOf(field);
    if (type === "attachment") continue;
    const vis = visibilityOf(field, out);
    if (vis === "hidden") {
      out[field.id] = NOT_APPLICABLE_ANSWER;
      continue;
    }
    if (vis === "undecided") {
      // لا علامة ولا قيمة: الانطباق غير معلوم. المطلوب لا يُقبل قبل حسم بوابته.
      if (field.required)
        issues.push({
          fieldId: field.id,
          code: "applicability_undecided",
          messageAr: MSG.undecided,
        });
      continue;
    }
    if (type === "derived") {
      const d = field.derive;
      if (d?.op === "items_count") {
        const from = out[d.fromField];
        out[field.id] = Array.isArray(from) ? from.length : null;
      } else out[field.id] = null; // العمر: يُقرَّر وقت التقييم بتقويم ومرجع مصرّحين، لا هنا.
      continue;
    }
    const raw = hasOwn(src, field.id) ? src[field.id] : undefined;
    const missing = () =>
      issues.push({ fieldId: field.id, code: "required_missing", messageAr: MSG.required });
    if (type === "multi_choice" || type === "repeating") {
      if (raw === UNKNOWN_ANSWER && unknownAllowed(type, field)) {
        out[field.id] = UNKNOWN_ANSWER;
        continue;
      }
      if (raw === UNKNOWN_ANSWER && type === "multi_choice" && field.required) {
        missing();
        continue;
      }
      if (isBlank(raw) || (Array.isArray(raw) && raw.length === 0 && field.required)) {
        if (field.required) missing();
        continue;
      }
      const v =
        type === "multi_choice"
          ? normalizeMulti(field, raw, issues)
          : normalizeRepeating(field, raw, issues);
      if (v !== null) out[field.id] = v;
      continue;
    }
    const r = normalizeScalar(field, type, raw, field.id, issues);
    if (r.absent) {
      if (field.required && (isBlank(raw) || (raw === UNKNOWN_ANSWER && isUnknownType(type))))
        missing();
    } else out[field.id] = r.value;
    if (type === "single_choice" && !r.absent && typeof r.value === "string")
      copyOther(field, src, out, issues);
  }
  // مفاتيح otherText لحقول الاختيار المتعدد (المفرد نُسخ أعلاه).
  for (const field of schema.fields) {
    if (
      field.stage === "applicant" &&
      answerTypeOf(field) === "multi_choice" &&
      Array.isArray(out[field.id])
    )
      copyOther(field, src, out, issues);
  }
  return { data: { ...out }, issues };
}

/** معرّفات الخيارات المختارة في قيمة مفردة أو متعددة (نص أو مصفوفة نصوص/كائنات). */
function chosenIds(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === "string") ids.push(item);
    else if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string")
      ids.push((item as { id: string }).id);
  }
  return ids;
}

/** هل اختير خيار «أخرى» (isOtherOption) في هذه القيمة؟ «غير معروف» ليس خيارًا. */
function otherChosen(field: ProgramField, value: unknown): boolean {
  return chosenIds(value).some(
    id => id !== UNKNOWN_ANSWER && field.options?.some(o => o.id === id && isOtherOption(o))
  );
}

/** يحتفظ بمفتاح otherText فقط حين اختير خيار «أخرى»؛ وإلا يُسقط. نص ناقص (< OTHER_TEXT_MIN) يرفع خللًا كما في otherSpecifyIssues. */
function copyOther(
  field: ProgramField,
  src: object,
  out: Record<string, unknown>,
  issues: AnswerIssue[]
): void {
  if (!otherChosen(field, out[field.id])) return;
  const key = otherTextKey(field.id);
  const raw = hasOwn(src, key) ? (src as Record<string, unknown>)[key] : undefined;
  const s = typeof raw === "string" ? raw.trim() : "";
  if (s.length < OTHER_TEXT_MIN) {
    issues.push({ fieldId: field.id, code: "other_text_required", messageAr: MSG.otherText });
    return;
  }
  if (s.length > OTHER_TEXT_MAX) {
    issues.push({ fieldId: key, code: "out_of_range", messageAr: MSG.range });
    return;
  }
  out[key] = s;
}

// ---------------------------------------------------------------------------------------------------------------------
// تحويل النموذج (نصوص) إلى بيانات مقدّم الطلب والعكس، مع حفظ المصفوفات والكائنات.

/** المصفوفات والكائنات تسافر كنص JSON في حالة النموذج. نص JSON غير صالح يُمرَّر خامًا ليرفضه normalizeAnswers. */
export function formToApplicantData(
  fields: readonly ProgramField[],
  form: Record<string, string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.stage !== "applicant") continue;
    const type = answerTypeOf(field);
    if (type === "attachment" || type === "derived") continue;
    const raw = hasOwn(form, field.id) ? form[field.id] : undefined;
    if (typeof raw !== "string" || raw.trim() === "") {
      copyFormOther(field, form, out);
      continue;
    }
    if (raw === UNKNOWN_ANSWER) out[field.id] = UNKNOWN_ANSWER;
    else if (type === "integer" || type === "money" || type === "percent") {
      const n = parseArabicNumber(raw);
      out[field.id] = n === null ? raw : n;
    } else if (type === "multi_choice" || type === "repeating") {
      try {
        out[field.id] = JSON.parse(raw);
      } catch {
        out[field.id] = raw;
      }
    } else out[field.id] = raw;
    copyFormOther(field, form, out);
  }
  return out;
}

function copyFormOther(
  field: ProgramField,
  form: Record<string, string>,
  out: Record<string, unknown>
): void {
  const type = answerTypeOf(field);
  if (type !== "single_choice" && type !== "multi_choice") return;
  if (!otherChosen(field, out[field.id])) return;
  const key = otherTextKey(field.id);
  if (hasOwn(form, key) && typeof form[key] === "string" && form[key] !== "") out[key] = form[key];
}

export function applicantDataToForm(
  fields: readonly ProgramField[],
  data: Record<string, unknown>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.stage !== "applicant") continue;
    const type = answerTypeOf(field);
    if (type === "attachment" || type === "derived") continue;
    const v = hasOwn(data, field.id) ? data[field.id] : undefined;
    if (v === undefined || v === null || v === NOT_APPLICABLE_ANSWER) continue;
    out[field.id] =
      typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v);
    const key = otherTextKey(field.id);
    if (
      (type === "single_choice" || type === "multi_choice") &&
      otherChosen(field, v) &&
      typeof data[key] === "string"
    )
      out[key] = data[key] as string;
  }
  return out;
}
