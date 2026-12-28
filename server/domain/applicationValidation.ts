import {
  OTHER_TEXT_MAX,
  OTHER_TEXT_MIN,
  isOtherOption,
  otherTextKey,
  type FieldOptionV2,
} from "@shared/rules/dictionaryV2";
import {
  MAX_INPUT_BYTES,
  MAX_INPUT_DEPTH,
  MAX_INPUT_NODES,
  MAX_REPEATING_ITEMS,
  NOT_APPLICABLE_ANSWER,
  answerTypeOf,
  normalizeAnswers,
  parseArabicNumber,
  type AnswerIssue,
  type AnswerIssueCode,
  type ProgramField,
  type ProgramFieldSchema,
} from "@shared/rules/programFields";

/** نموذج حقول النسخة. options خيارات حقل الاختيار من القاموس، ومنها «أخرى (حدد)» (isOther). */
export type PolicyFieldSchema = {
  traceabilityVersion?: number;
  fields?: Array<{
    id: string;
    label?: string;
    kind?: "numeric_band" | "select";
    stage?: string;
    required?: boolean;
    options?: FieldOptionV2[];
  }>;
  requiredDocuments?: Array<string | { id: string; label?: string }>;
};
type PolicyField = NonNullable<PolicyFieldSchema["fields"]>[number];

/** القيمة الفارغة أو المكونة من مسافات فقط تُعامل كقيمة غير مدخلة، لا كصفر. */
const isBlankValue = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

// ── «أخرى (حدد)» ──

/** حقل اختيار: معلن النوع select أو يحمل خيارات. حقل النص الحر الذي قيمته «other» ليس خيار «أخرى». */
const isChoiceField = (field: PolicyField) =>
  field.kind === "select" || (Array.isArray(field.options) && field.options.length > 0);
/** الخيار المختار من خيارات الحقل، أو خيار بمعرّف القيمة وحدها (اصطلاح OTHER_OPTION_ID الذي يقرؤه المحرك أيضًا). */
const chosenOption = (
  field: PolicyField,
  value: unknown
): (Pick<FieldOptionV2, "id" | "isOther"> & { labelAr?: string }) | null => {
  if (isBlankValue(value) || !["string", "number"].includes(typeof value)) return null;
  const id = String(value).trim();
  return (
    (Array.isArray(field.options)
      ? field.options.find(option => option && option.id === id)
      : undefined) ?? { id }
  );
};

/** معرّفات الخيارات المعلنة في النسخة لحقل اختيار، أو null إن لم يعلن خيارات (فيُقرأ بالشرائح كما في choicesFor). */
const declaredOptionIds = (field: PolicyField): Set<string> | null => {
  const ids = (Array.isArray(field.options) ? field.options : [])
    .filter(option => option && typeof option.id === "string" && option.id !== "")
    .map(option => option.id);
  return ids.length ? new Set(ids) : null;
};

/**
 * مصدر الخيارات الواحد يفرضه الخادم: حقل من مرحلة المتقدم يعلن خياراته في النسخة لا يقبل إلا معرّفًا منها تمامًا، كما تعرضها
 * choicesFor في Apply وProxyApply. فلا تصل إلى المحرك شريحة غير معلنة ولا قيمة API عشوائية فيُحيلها بالرمز category-names الاحتياطي، وهو ما يفحصه المدقق
 * (dictionaryFindings) قبل النشر. «أخرى (حدد)» المعلنة هي طريق ما لا تشمله القائمة، فلا يُرفض الاستحقاق لقصورها.
 */
function undeclaredChoiceIssue(field: PolicyField, value: unknown): string | null {
  if ((field.stage ?? "applicant") !== "applicant" || isBlankValue(value)) return null;
  // قيمة مركّبة (اختيار متعدد: مصفوفة معرّفات أو {id,count}) يحكم فيها المدقق المشترك؛ هذا الفحص للقيمة المفردة.
  if (typeof value === "object") return null;
  const declared = declaredOptionIds(field);
  if (!declared) return null;
  if ((typeof value === "string" || typeof value === "number") && declared.has(String(value)))
    return null;
  const other = (field.options ?? []).find(option => option && isOtherOption(option));
  const label = field.label ?? "بيان الاختيار";
  return `اختر «${label}» من القائمة المعروضة؛ القيمة المرسلة ليست من خياراته في المعيار النشط.${other ? ` وإن لم يناسبك أي خيار فاختر «${other.labelAr?.trim() || "أخرى (حدد)"}» واكتب ما ينطبق عليك.` : ""}`;
}

/**
 * اختيار «أخرى (حدد)» (isOther أو المعرّف «other») يتطلب نصًا في otherTextKey(fieldId) من OTHER_TEXT_MIN إلى OTHER_TEXT_MAX حرفًا.
 * النص الغائب أو القصير أو الطويل بيانات ناقصة (missing_data) لا رفض: قصور القائمة لا يصير مانع أهلية (مدينة ليست
 * في القائمة)، فبعد كتابته يُقبل التقديم ويُحال للمراجعة بنصه (المحرك يعطيه [referral] بلا نقاط). نقية، وترتيبها ترتيب الحقول.
 */
export function otherSpecifyIssues(
  fieldSchema: PolicyFieldSchema,
  data: Record<string, unknown>
): Array<{ fieldId: string; messageAr: string }> {
  const issues: Array<{ fieldId: string; messageAr: string }> = [];
  for (const field of Array.isArray(fieldSchema?.fields) ? fieldSchema.fields : []) {
    if (!field || typeof field.id !== "string" || !isChoiceField(field)) continue;
    const option = chosenOption(field, data[field.id]);
    if (!option || !isOtherOption(option)) continue;
    const raw = data[otherTextKey(field.id)];
    const text = typeof raw === "string" ? raw.trim() : "";
    const choice = option.labelAr?.trim() || "أخرى (حدد)";
    const label = field.label ?? "بيان الاختيار";
    if (text.length < OTHER_TEXT_MIN)
      issues.push({
        fieldId: field.id,
        messageAr: `اخترت «${choice}» في «${label}»؛ اكتب ما ينطبق عليك (حرفين على الأقل) ليُراجعه الباحث. لا يُرفض طلبك لأن الخيار غير موجود في القائمة.`,
      });
    else if (text.length > OTHER_TEXT_MAX)
      issues.push({
        fieldId: field.id,
        messageAr: `اختصر ما كتبته في «${choice}» في «${label}» إلى ${OTHER_TEXT_MAX} حرف كحد أعلى.`,
      });
  }
  return issues;
}

/**
 * تُفحص البيانات الموثقة في T11 على الخيارات المعلنة في النسخة كما في التقديم (undeclaredChoiceIssue
 * نفسها)، فلا يُدخل الباحث شريحة غير معلنة يحيلها المحرك بالرمز category-names الاحتياطي. يعيد أول خلل أو null.
 */
export function undeclaredChoiceIssueIn(
  schema: PolicyFieldSchema | null | undefined,
  data: Record<string, unknown>
): string | null {
  for (const field of Array.isArray(schema?.fields) ? schema!.fields : []) {
    const issue =
      field && typeof field.id === "string" ? undeclaredChoiceIssue(field, data[field.id]) : null;
    if (issue) return issue;
  }
  return null;
}

// ── تطبيع مدخلات المتقدم على النسخة: بوابة واحدة لكل مسارات الكتابة، فوق المدقق المشترك normalizeAnswers ──

export const INTAKE_TOO_LARGE_MESSAGE =
  "حجم البيانات المرسلة أكبر من المسموح. اختصر الإجابات ثم أعد المحاولة.";
export const INTAKE_TOO_DEEP_MESSAGE = "بنية البيانات المرسلة أعمق من المسموح.";

/**
 * فحص حدود حجم المدخل وعمقه قبل أي معالجة (يستدعيه zod على مدخل الموجّه الخام قبل أن يصل شيء إلى منطق الأعمال، فحد الجسم 50mb لا يسمح
 * ببيانات متقدم بلا سقف). تكراري دون استدعاء ذاتي ويقف عند أول تجاوز. يعيد رسالة عربية أو null.
 */
export function applicantDataBoundsIssue(data: unknown): string | null {
  let nodes = 0;
  let bytes = 0;
  const stack: Array<[unknown, number]> = [[data, 1]];
  while (stack.length) {
    const [value, depth] = stack.pop()!;
    nodes += 1;
    if (depth > MAX_INPUT_DEPTH) return INTAKE_TOO_DEEP_MESSAGE;
    if (nodes > MAX_INPUT_NODES) return INTAKE_TOO_LARGE_MESSAGE;
    if (typeof value === "string") {
      bytes += value.length * 3;
      if (bytes > MAX_INPUT_BYTES) return INTAKE_TOO_LARGE_MESSAGE;
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      if (nodes + stack.length + value.length > MAX_INPUT_NODES) return INTAKE_TOO_LARGE_MESSAGE;
      for (const item of value) stack.push([item, depth + 1]);
    } else {
      for (const key of Object.keys(value as object)) {
        if (nodes + stack.length >= MAX_INPUT_NODES) return INTAKE_TOO_LARGE_MESSAGE;
        bytes += key.length * 3;
        if (bytes > MAX_INPUT_BYTES) return INTAKE_TOO_LARGE_MESSAGE;
        stack.push([(value as Record<string, unknown>)[key], depth + 1]);
      }
    }
  }
  return null;
}

type RuleFactorLike = {
  fieldId?: unknown;
  kind?: unknown;
  stage?: unknown;
  required?: unknown;
  label?: unknown;
  valueSchema?: { min?: unknown; max?: unknown; precision?: unknown; unit?: unknown } | null;
  bands?: Array<{ equals?: unknown; label?: unknown }>;
};
const ruleFactors = (ruleSchema: unknown): RuleFactorLike[] => {
  const factors = (ruleSchema as { factors?: unknown } | null | undefined)?.factors;
  return Array.isArray(factors)
    ? factors.filter(
        (factor): factor is RuleFactorLike =>
          Boolean(factor) &&
          typeof factor === "object" &&
          typeof (factor as RuleFactorLike).fieldId === "string"
      )
    : [];
};

/** حقل قديم من نموذج النسخة (kind فقط) إلى ProgramField: النوع من kind والخيارات وبيانات عامل القواعد المطابق بالمعرّف. null = يمرّ خامًا (select بلا خيارات معلنة تُقرأ بالشرائح). */
function toProgramField(
  raw: PolicyField & Record<string, unknown>,
  factor: RuleFactorLike | undefined
): ProgramField | null {
  const base = {
    ...raw,
    id: raw.id,
    dictionaryKey: typeof raw.dictionaryKey === "string" ? raw.dictionaryKey : raw.id,
    label: raw.label ?? raw.id,
    stage: (raw.stage ?? "applicant") as ProgramField["stage"],
    required: Boolean(raw.required),
  } as unknown as ProgramField;
  if (base.answerType) return base;
  const options = Array.isArray(base.options)
    ? base.options.filter(option => option && typeof option.id === "string")
    : [];
  const isChoice =
    raw.kind === "select" ||
    (raw.kind as string | undefined) === "multi_select" ||
    options.length > 0;
  if (isChoice) {
    if (!options.length) return null;
    return {
      ...base,
      answerType:
        (raw.kind as string | undefined) === "multi_select" ? "multi_choice" : "single_choice",
    };
  }
  if (raw.kind === "numeric_band") {
    const vs = factor?.valueSchema;
    const precision = typeof vs?.precision === "number" ? vs.precision : undefined;
    const integer = precision === 0 && vs?.unit !== "SAR";
    return {
      ...base,
      answerType: integer ? "integer" : "money",
      ...(typeof vs?.min === "number" ? { min: vs.min } : {}),
      ...(typeof vs?.max === "number" ? { max: vs.max } : {}),
      ...(precision !== undefined && precision > 0 ? { precision } : {}),
    };
  }
  return base;
}

type Adapted = { schema: ProgramFieldSchema; passthrough: Map<string, string | null> };
/**
 * نموذج الحقول القديم (والمتتبع) إلى ProgramFieldSchema. عوامل القواعد من مرحلة المتقدم غير المعلنة في النموذج تُعلن ضمنًا (النسخ القديمة
 * تعلن عواملها في ruleSchema وحده)، فلا تُسقط قيمها فيوقف المحرك بـ missing. حقل لا يُعرف نوعه (select بلا خيارات) يمرّ قيمة بسيطة.
 */
export function programSchemaFor(
  fieldSchema: PolicyFieldSchema | null | undefined,
  ruleSchema?: unknown
): Adapted {
  const declared = (Array.isArray(fieldSchema?.fields) ? fieldSchema!.fields : []).filter(
    field => field && typeof field.id === "string"
  ) as Array<PolicyField & Record<string, unknown>>;
  const factors = new Map(
    ruleFactors(ruleSchema).map(factor => [factor.fieldId as string, factor])
  );
  const fields: ProgramField[] = [];
  const passthrough = new Map<string, string | null>();
  const seen = new Set<string>();
  const add = (raw: PolicyField & Record<string, unknown>) => {
    seen.add(raw.id);
    const field = toProgramField(raw, factors.get(raw.id));
    if (field) fields.push(field);
    else if ((raw.stage ?? "applicant") === "applicant")
      passthrough.set(raw.id, typeof raw.label === "string" && raw.label.trim() ? raw.label : null);
  };
  for (const raw of declared) add(raw);
  if (fieldSchema?.traceabilityVersion !== 1) {
    factors.forEach((factor, fieldId) => {
      if (seen.has(fieldId)) return;
      // مدخل المتقدم لا يحمل إلا حقول مرحلة المتقدم المرئية ومفاتيح «أخرى» لها: عامل مراجعة أو لجنة لم يعلنه النموذج يُسقط (يملؤه الباحث لا المتقدم).
      if ((factor.stage ?? "applicant") !== "applicant") return;
      const options =
        factor.kind === "select"
          ? (factor.bands ?? [])
              .filter((band: { equals?: unknown }) => typeof band.equals === "string")
              .map((band: { equals?: unknown; label?: unknown }) => ({
                id: band.equals as string,
                labelAr: typeof band.label === "string" ? band.label : (band.equals as string),
              }))
          : [];
      add({
        id: fieldId,
        label: typeof factor.label === "string" ? factor.label : fieldId,
        kind: factor.kind === "select" ? "select" : "numeric_band",
        stage: "applicant",
        required: Boolean(factor.required),
        ...(options.length ? { options } : {}),
      } as unknown as PolicyField & Record<string, unknown>);
    });
  }
  return { schema: { traceabilityVersion: 1, fields, requiredDocuments: [] }, passthrough };
}

const INCOMPLETE_CODES: readonly AnswerIssueCode[] = [
  "required_missing",
  "applicability_undecided",
  "other_text_required",
];
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isScalar = (value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** قيمة رقمية أو منطقية مرسلة لحقل اختيار قديم تُقرأ نصًا (كما كانت undeclaredChoiceIssue تقرؤها بـ String). */
function coerceChoiceValues(
  schema: ProgramFieldSchema,
  data: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const field of schema.fields) {
    if (
      answerTypeOf(field) === "single_choice" &&
      (typeof out[field.id] === "number" || typeof out[field.id] === "boolean")
    )
      out[field.id] = String(out[field.id]);
  }
  return out;
}

const labelFor = (schema: ProgramFieldSchema, fieldId: string): string | null => {
  const key = fieldId.split(/[.[]/)[0];
  return (
    schema.fields.find(field => field.id === key || otherTextKey(field.id) === key)?.label ?? null
  );
};
/** رسالة الخلل؛ والخيار المفرد غير المعلن يحمل رسالة اختيار القائمة المعتمدة نفسها فلا تتعدد صيغ الرسالة الواحدة. */
const issueMessage = (
  schema: ProgramFieldSchema,
  issue: AnswerIssue,
  data?: Record<string, unknown>
): string => {
  if (issue.code === "option_undeclared" && data) {
    const target = schema.fields.find(field => field.id === issue.fieldId);
    const legacy = target
      ? undeclaredChoiceIssue(target as unknown as PolicyField, data[target.id])
      : null;
    if (legacy) return legacy;
  }
  const label = issue.fieldId === "*" ? null : labelFor(schema, issue.fieldId);
  return label ? `«${label}»: ${issue.messageAr}` : issue.messageAr;
};

const DRAFT_TEXT_MAX = 500;
/** قيمة بسيطة محدودة تُحفظ في المسودة كما كُتبت (نص بحد أعلى، ورقم منتهٍ، ومنطقي)؛ وما عداها يُسقط. */
const boundedScalar = (value: unknown): string | number | boolean | undefined => {
  if (typeof value === "string") return value.length <= DRAFT_TEXT_MAX ? value : undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  return typeof value === "boolean" ? value : undefined;
};
/** قيمة بند أو حقل بسيط: المطبَّعة إن صلحت (أرقام عربية)، وإلا القيمة البسيطة المحدودة كما كُتبت لتُكمل عند الاستئناف. */
function draftScalar(
  field: ProgramField,
  raw: unknown,
  at: Date
): string | number | boolean | undefined {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === ""))
    return undefined;
  const single: ProgramFieldSchema = {
    traceabilityVersion: 1,
    requiredDocuments: [],
    fields: [{ ...field, stage: "applicant", required: false, showWhen: undefined }],
  };
  const result = normalizeAnswers(single, { [field.id]: raw }, at);
  const value = result.issues.length === 0 ? result.data[field.id] : undefined;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  return boundedScalar(raw);
}
/**
 * إعادة بناء قيمة مسودة غير مكتملة من الشكل المعلن وحده: لا نسخ للخام. الصفوف المتكررة تُبقي مفاتيح itemFields المعلنة فقط
 * وتُطبّع القيمة الصالحة منها؛ والاختيار المتعدد يُبقي {id,count} أو المعرّف النصي للخيارات المعلنة؛ والبسيط يبقى محدودًا؛ وما عداه يُسقط.
 */
function draftShapedValue(field: ProgramField, raw: unknown, at: Date): unknown {
  const type = answerTypeOf(field);
  if (type === "repeating") {
    if (!Array.isArray(raw)) return undefined;
    const rows: Array<Record<string, string | number | boolean>> = [];
    for (const row of raw.slice(
      0,
      Math.min(field.maxItems ?? MAX_REPEATING_ITEMS, MAX_REPEATING_ITEMS)
    )) {
      if (!isPlainRecord(row)) continue;
      const kept: Record<string, string | number | boolean> = {};
      for (const item of field.itemFields ?? []) {
        const value = Object.prototype.hasOwnProperty.call(row, item.id)
          ? draftScalar(item, row[item.id], at)
          : undefined;
        if (value !== undefined) kept[item.id] = value;
      }
      if (Object.keys(kept).length) rows.push(kept);
    }
    return rows.length ? rows : undefined;
  }
  if (type === "multi_choice") {
    if (!Array.isArray(raw)) return undefined;
    const declared = new Set((field.options ?? []).map(option => option.id));
    const entries: Array<string | { id: string; count?: number }> = [];
    for (const entry of raw.slice(0, 100)) {
      if (typeof entry === "string") {
        if (declared.has(entry)) entries.push(entry);
        continue;
      }
      if (!isPlainRecord(entry) || typeof entry.id !== "string" || !declared.has(entry.id))
        continue;
      const rawCount = entry.count;
      const count =
        typeof rawCount === "number"
          ? rawCount
          : typeof rawCount === "string" && rawCount.length <= 32
            ? parseArabicNumber(rawCount.trim())
            : null;
      entries.push(
        typeof count === "number" &&
          Number.isInteger(count) &&
          count >= 1 &&
          count <= (field.max ?? 99)
          ? { id: entry.id, count }
          : { id: entry.id }
      );
    }
    return entries.length ? entries : undefined;
  }
  return draftScalar(field, raw, at);
}

export type IntakeMode = "submit" | "draft";
export type IntakeResult =
  { ok: true; data: Record<string, unknown> } | { ok: false; message: string };

/**
 * تطبيع بيانات المتقدم قبل أي كتابة أو تقييم، لمسارات الكتابة الستة (submit وsubmitOnBehalf وsaveDraft وsubmitDraft وresubmit وprovideCompletion):
 * الحدود أولًا، ثم normalizeAnswers (الأرقام العربية، إسقاط غير المعلن، المخفي بـ showWhen علامة not_applicable، مفاتيح otherText).
 * mode "draft" تقبل النقص (مطلوب غائب، بوابة غير محسومة، «أخرى» بلا نص) وتحفظ ما كتبه المتقدم من قيمة غير مكتملة كما هي ليستأنف منها،
 * وترفض ما عداه (نوع خاطئ، خيار غير معلن، خارج الحد). mode "submit" ترفض أي خلل.
 */
export function normalizeIntakeData(
  policy: { fieldSchema: unknown; ruleSchema?: unknown },
  rawData: Record<string, unknown>,
  mode: IntakeMode,
  at: Date = new Date(),
  focus?: ReadonlySet<string>
): IntakeResult {
  if (!isPlainRecord(rawData)) return { ok: false, message: "بيانات الطلب غير صالحة." };
  const bounds = applicantDataBoundsIssue(rawData);
  if (bounds) return { ok: false, message: bounds };
  // علامة not_applicable يكتبها الخادم وحده (المخفي بـ showWhen)، ويعيدها العميل عند استئناف المسودة. ما يصل منها غياب لا قيمة:
  // يُعاد وسمه إن بقي مخفيًا، ويصير فراغًا غير مكتمل (مسودة) أو «مطلوب ناقص» (تقديم) إن صار ظاهرًا بعد تغيير بوابته.
  const data: Record<string, unknown> = {};
  for (const key of Object.keys(rawData))
    if (rawData[key] !== NOT_APPLICABLE_ANSWER) data[key] = rawData[key];
  const fieldSchema = policy.fieldSchema as PolicyFieldSchema | null;
  const { schema, passthrough } = programSchemaFor(fieldSchema, policy.ruleSchema);
  const result = normalizeAnswers(schema, coerceChoiceValues(schema, data), at);
  if (result.issues.some(issue => issue.code === "schema_invalid")) {
    // نموذج قديم لا يصلح للتطبيع الصارم: المتتبع يُرفض مغلقًا. والقديم لا يُفتح له الباب: لا يبقى إلا قيمة بسيطة محدودة (لا مصفوفة ولا كائن)
    // لمفتاح هو معرّف حقل معلن من مرحلة المتقدم أو مفتاح «أخرى» له، وما عداه يُسقط؛ وتبقى فحوص المدقق القديمة بعد ذلك.
    if (fieldSchema?.traceabilityVersion === 1)
      return { ok: false, message: result.issues[0].messageAr };
    const allowed = new Set<string>();
    for (const field of Array.isArray(fieldSchema?.fields) ? fieldSchema!.fields : []) {
      if (field && typeof field.id === "string" && (field.stage ?? "applicant") === "applicant") {
        allowed.add(field.id);
        allowed.add(otherTextKey(field.id));
      }
    }
    for (const factor of ruleFactors(policy.ruleSchema)) {
      if ((factor.stage ?? "applicant") === "applicant") {
        allowed.add(factor.fieldId as string);
        allowed.add(otherTextKey(factor.fieldId as string));
      }
    }
    const legacy: Record<string, unknown> = {};
    for (const key of Object.keys(data)) {
      const value = data[key];
      if (
        allowed.has(key) &&
        isScalar(value) &&
        !(typeof value === "string" && value.length > 500) &&
        !(typeof value === "number" && !Number.isFinite(value))
      )
        legacy[key] = value;
    }
    return { ok: true, data: legacy };
  }
  // focus: حقول بعينها يُحكم عليها وحدها (دفعة الاستكمال: بيانات سابقة لم يمسّها المتقدم لا توقف إرساله). مفتاح نص «أخرى» يُنسب لحقله.
  const inFocus = (issue: AnswerIssue) =>
    !focus ||
    issue.fieldId === "*" ||
    focus.has(issue.fieldId.split(/[.[]/)[0]) ||
    schema.fields.some(field => focus.has(field.id) && otherTextKey(field.id) === issue.fieldId);
  // النقص (مطلوب غائب، بوابة غير محسومة، «أخرى» بلا نص) لا يُرفض هنا في أي وضع: رسائله المعتمدة عند التقديم من validateApplicationAgainstPolicy ومن قراءة المحرك
  // (assertSubmittable)، والمسودة تقبله. وحده «غير معروف» في حقل مطلوب يُرفض في التقديم (ليس غيابًا بل إجابة لا تكفي).
  const blankRaw = (issue: AnswerIssue) => {
    const id = issue.fieldId.split(/[.[]/)[0];
    const raw = Object.prototype.hasOwnProperty.call(data, id) ? data[id] : undefined;
    return raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
  };
  const incomplete = (issue: AnswerIssue) =>
    INCOMPLETE_CODES.includes(issue.code) &&
    (mode === "draft" || issue.code === "other_text_required" || blankRaw(issue));
  const hard = result.issues.filter(issue => !incomplete(issue) && inFocus(issue));
  if (hard.length) return { ok: false, message: issueMessage(schema, hard[0], data) };
  const out: Record<string, unknown> = { ...result.data };
  for (const [id, label] of Array.from(passthrough)) {
    const value = Object.prototype.hasOwnProperty.call(data, id) ? data[id] : undefined;
    if (value === undefined || value === null) continue;
    if (!isScalar(value) || (typeof value === "string" && value.length > 500))
      return {
        ok: false,
        message: label ? `قيمة «${label}» غير صالحة.` : "إحدى القيم المدخلة غير صالحة.",
      };
    out[id] = value;
  }
  if (mode === "draft") {
    for (const field of schema.fields) {
      if (field.stage !== "applicant") continue;
      // نص «أخرى» القصير يُحفظ كما كُتب ليكمله المتقدم عند الاستئناف (يرفضه التقديم).
      const otherKey = otherTextKey(field.id);
      const rawOther = Object.prototype.hasOwnProperty.call(data, otherKey)
        ? data[otherKey]
        : undefined;
      if (
        out[field.id] !== undefined &&
        out[otherKey] === undefined &&
        typeof rawOther === "string" &&
        rawOther.trim() !== "" &&
        rawOther.trim().length <= OTHER_TEXT_MAX &&
        result.issues.some(
          issue => issue.code === "other_text_required" && issue.fieldId === field.id
        )
      )
        out[otherKey] = rawOther.trim();
      if (out[field.id] !== undefined || !Object.prototype.hasOwnProperty.call(data, field.id))
        continue;
      if (!result.issues.some(issue => issue.fieldId.split(/[.[]/)[0] === field.id)) continue;
      const raw = data[field.id];
      if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === ""))
        continue;
      const rebuilt = draftShapedValue(field, raw, at);
      if (rebuilt === undefined) continue;
      out[field.id] = rebuilt;
      const other = otherTextKey(field.id);
      if (
        typeof data[other] === "string" &&
        out[other] === undefined &&
        data[other].trim().length <= OTHER_TEXT_MAX
      )
        out[other] = (data[other] as string).trim();
    }
  }
  return { ok: true, data: out };
}

/**
 * دفعة الاستكمال (provideCompletion): تُطبَّع على البيانات المدمجة (المحفوظة + الدفعة) ليحكم الظهور المشروط على الحالة الكاملة، ثم لا تخرج إلا مفاتيح
 * الدفعة نفسها بقيمها المطبَّعة (المفتاح الممسوح null)؛ فمعالج T06 يدمجها كما هي، وبصمة الإدخال تبقى دالة الدفعة وحدها فتثبت عند إعادة المحاولة.
 */
export function normalizeCompletionPatch(
  policy: { fieldSchema: unknown; ruleSchema?: unknown },
  stored: Record<string, unknown>,
  patch: Record<string, unknown>,
  at: Date = new Date()
): IntakeResult {
  const keys = Object.keys(patch);
  const merged: Record<string, unknown> = { ...stored, ...patch };
  const result = normalizeIntakeData(policy, merged, "draft", at, new Set(keys));
  if (!result.ok) return result;
  const out: Record<string, unknown> = {};
  for (const key of keys)
    out[key] = Object.prototype.hasOwnProperty.call(result.data, key) ? result.data[key] : null;
  // علامة مرسلة لحقل مطلوب ظاهر تُعدّ غيابًا (normalizeIntakeData)، فلا تُقبل بدل قيمته.
  const { schema } = programSchemaFor(
    policy.fieldSchema as PolicyFieldSchema | null,
    policy.ruleSchema
  );
  for (const field of schema.fields) {
    if (
      field.stage === "applicant" &&
      field.required &&
      patch[field.id] === NOT_APPLICABLE_ANSWER &&
      result.data[field.id] !== NOT_APPLICABLE_ANSWER &&
      isBlankValue(result.data[field.id])
    )
      return {
        ok: false,
        message: `أكمل «${field.label || "البيان المطلوب"}» لأنه مطلوب بعد تغيير إجابتك السابقة.`,
      };
  }
  // تبعية البوابة: حقل لم تذكره الدفعة لكن تغيّر ظهوره بسببها يخرج معها. الجديد المخفي علامة، فلا يبقى مبلغ قديم يقرؤه T06 وهو مخفي؛
  // والجديد الظاهر الحامل للعلامة يُمسح (null)، والمطلوب منه يجب أن تحمله الدفعة نفسها.
  const has = (record: Record<string, unknown>, key: string) =>
    Object.prototype.hasOwnProperty.call(record, key);
  for (const field of schema.fields) {
    if (field.stage !== "applicant" || has(out, field.id)) continue;
    const before = has(stored, field.id) ? stored[field.id] : undefined;
    const after = has(result.data, field.id) ? result.data[field.id] : undefined;
    if (after === NOT_APPLICABLE_ANSWER && before !== NOT_APPLICABLE_ANSWER) {
      out[field.id] = NOT_APPLICABLE_ANSWER;
      const otherKey = otherTextKey(field.id);
      if (has(stored, otherKey) && !has(out, otherKey)) out[otherKey] = null;
    } else if (before === NOT_APPLICABLE_ANSWER && after !== NOT_APPLICABLE_ANSWER) {
      if (field.required)
        return {
          ok: false,
          message: `أكمل «${field.label || "البيان المطلوب"}» لأنه صار مطلوبًا بعد تغيير إجابتك السابقة.`,
        };
      out[field.id] = null;
    }
  }
  return { ok: true, data: out };
}

/** يتحقق مما عرّفه المعيار نفسه، لا من قائمة ثابتة لأنواع الدعم. */
export function validateApplicationAgainstPolicy(
  data: Record<string, unknown>,
  documentTypes: string[],
  schema: PolicyFieldSchema
) {
  // المدقق المشترك يحكم في نوع الحقل والحدود والخيارات والأعداد والصفوف؛ والمخفي بـ showWhen لا يُطلب.
  const { schema: program } = programSchemaFor(schema);
  const normalized = normalizeAnswers(program, coerceChoiceValues(program, data), new Date());
  const hidden = (id: string) => normalized.data[id] === NOT_APPLICABLE_ANSWER;
  const requiredField = (schema.fields ?? []).find(
    field =>
      field.required &&
      (field.stage ?? "applicant") === "applicant" &&
      isBlankValue(data[field.id]) &&
      !hidden(field.id)
  );
  if (requiredField)
    return {
      valid: false as const,
      message: `أكمل «${requiredField.label ?? "بيان مطلوب"}» لأن المعيار النشط يحتاجه لقراءة طلبك.`,
    };
  // الاختيار من الخيارات المعلنة وحدها (مصدر واحد مع الشاشة والمدقق)؛ المستدعون يوقفونه بـ missing_data أو BAD_REQUEST.
  for (const field of schema.fields ?? []) {
    const issue =
      field && typeof field.id === "string" && !hidden(field.id)
        ? undeclaredChoiceIssue(field, data[field.id])
        : null;
    if (issue) return { valid: false as const, message: issue };
  }
  // «أخرى (حدد)» بلا نص بيانات ناقصة؛ المستدعون (T02 وvalidate_against_policy) يوقفونها بـ missing_data، لا رفض.
  const otherIssue = otherSpecifyIssues(
    {
      ...schema,
      fields: (schema.fields ?? []).filter(
        field => !(field && typeof field.id === "string" && hidden(field.id))
      ),
    },
    data
  )[0];
  if (otherIssue) return { valid: false as const, message: otherIssue.messageAr };
  const invalidNumber = (schema.fields ?? []).find(field => {
    if (
      (field.stage ?? "applicant") !== "applicant" ||
      field.kind !== "numeric_band" ||
      hidden(field.id)
    )
      return false;
    const raw = data[field.id];
    if (isBlankValue(raw)) return false;
    const value = typeof raw === "number" ? raw : Number(String(raw).trim());
    return !Number.isFinite(value) || value < 0;
  });
  if (invalidNumber)
    return {
      valid: false as const,
      message: `أدخل رقمًا صحيحًا غير سالب في «${invalidNumber.label ?? "البيان الرقمي"}».`,
    };
  // بعد الفحوص القديمة برسائلها يحكم المدقق المشترك فيما بقي. النموذج القديم غير الصالح للتطبيع (schema_invalid) يبقى على فحوصه القديمة، والمتتبع يُرفض مغلقًا.
  const shared = normalized.issues.find(
    issue =>
      issue.code !== "applicability_undecided" ||
      program.fields.some(field => field.id === issue.fieldId && field.required)
  );
  if (shared && (shared.code !== "schema_invalid" || schema.traceabilityVersion === 1))
    return { valid: false as const, message: issueMessage(program, shared, data) };
  const available = new Set(documentTypes);
  const requiredDocument = (schema.requiredDocuments ?? []).find(
    document => !available.has(typeof document === "string" ? document : document.id)
  );
  if (requiredDocument)
    return {
      valid: false as const,
      message: `أضف «${typeof requiredDocument === "string" ? "المرفق المطلوب" : (requiredDocument.label ?? "المرفق المطلوب")}» لأن المعيار النشط يشترطه.`,
    };
  return { valid: true as const, message: null };
}

/** نوع مستند إثبات صفة مدخل الطلب بالنيابة (وكالة أو صك ولاية أو خطاب جهة)؛ شرط لكل تقديم بالنيابة. */
export const PROXY_AUTHORIZATION_DOCUMENT_TYPE = "proxy_authorization";

/**
 * يتحقق من شروط التقديم بالنيابة قبل أي قراءة أو رفع: مستند الصفة إلزامي، والصفة «أخرى» تحتاج شرحًا.
 * يعيد سبب الرفض بالعربية أو null.
 */
export function proxySubmissionIssue(input: {
  capacity: string;
  capacityNote?: string | null;
  documentTypes: readonly string[];
}): string | null {
  if (!input.documentTypes.includes(PROXY_AUTHORIZATION_DOCUMENT_TYPE))
    return "أرفق مستند إثبات الصفة (وكالة أو صك ولاية أو خطاب الجهة) لأن التقديم بالنيابة لا يُقبل بدونه.";
  if (input.capacity === "other" && (input.capacityNote ?? "").trim().length < 3)
    return "اشرح صفتك تجاه المستفيد عند اختيار «أخرى».";
  return null;
}

/** شرط الصفة وحده (بلا مستند الصفة): يُفحص في المسودة لأن المسودة لا تحمل مرفقات، ويُشترط المستند عند التقديم (T02). */
export function proxyCapacityIssue(input: {
  capacity: string;
  capacityNote?: string | null;
}): string | null {
  if (input.capacity === "other" && (input.capacityNote ?? "").trim().length < 3)
    return "اشرح صفتك تجاه المستفيد عند اختيار «أخرى».";
  return null;
}

// ── بنود طلب الاستكمال (T05 وT10 وفرع طلب المعلومات في T20i) ──

/** بند الاستكمال كما يُحفظ في completion_requests.items (مطابق لنوع CompletionItem في drizzle/schema.ts). */
export type CompletionItemRecord = {
  code: string;
  labelAr: string;
  howToSubmitAr: string;
  documentType?: string;
  factKey?: string;
  fulfilledAt?: string;
};
/** مدخل الموظف: رمز البند ونوع المستند أو الحقيقة. الاسم يؤخذ من النسخة إن عرّفته، والاسم العربي من الموظف يُقبل لمستند لا تسميه النسخة فقط. */
export type CompletionItemInput = {
  code: string;
  documentType?: string;
  factKey?: string;
  labelAr?: string;
  howToSubmitAr?: string;
};

export const MAX_COMPLETION_ITEMS = 20;
const ITEM_CODE = /^[a-z0-9_-]{1,64}$/;
const DOCUMENT_TYPE = /^[a-z0-9_]{1,64}$/;
/** نص عربي آمن للمتقدم: لا رموز داخلية لاتينية، ولا أرقام طويلة (هوية أو جوال أو حساب). */
const isSafeApplicantText = (text: string, max: number) =>
  text.length >= 2 && text.length <= max && !/[A-Za-z_]/.test(text) && !/\d{5,}/.test(text);
const DEFAULT_HOW_TO_SUBMIT = {
  document: "صوّر المستند أو اختر ملفه، ثم أرسله من زر «أرسل المطلوب» في صفحة الطلب.",
  fact: "أدخل القيمة المطلوبة في صفحة الاستكمال، ثم أرسلها من زر «أرسل المطلوب».",
} as const;

const applicantFields = (schema: PolicyFieldSchema) =>
  (schema.fields ?? []).filter(field => (field.stage ?? "applicant") === "applicant");

/**
 * يحوّل مدخل الموظف إلى بنود من قائمة معرّفة: الحقيقة حقل من مرحلة المتقدم في نسخة الطلب واسمها من النسخة، والمستند نوع مستند
 * واسمه من requiredDocuments إن عرّفته النسخة، وإلا اسم عربي صريح يكتبه الموظف. فلا يصل إلى إشعار المتقدم (itemsAr) نص حر غير مراجع.
 */
export function normalizeCompletionItems(
  schema: PolicyFieldSchema,
  inputs: readonly CompletionItemInput[]
): { ok: true; items: CompletionItemRecord[] } | { ok: false; message: string } {
  if (inputs.length < 1) return { ok: false, message: "حدّد بندًا واحدًا على الأقل يحتاجه الطلب." };
  if (inputs.length > MAX_COMPLETION_ITEMS)
    return { ok: false, message: `الحد الأعلى لبنود طلب الاستكمال ${MAX_COMPLETION_ITEMS} بندًا.` };
  const seen = new Set<string>();
  const items: CompletionItemRecord[] = [];
  for (const input of inputs) {
    const code = input.code.trim();
    if (!ITEM_CODE.test(code))
      return { ok: false, message: "رمز البند يجب أن يكون حروفًا لاتينية صغيرة وأرقامًا فقط." };
    if (seen.has(code)) return { ok: false, message: `رمز البند ${code} مكرر في طلب الاستكمال.` };
    seen.add(code);
    const howTo = input.howToSubmitAr?.trim();
    if (howTo && !isSafeApplicantText(howTo, 300))
      return { ok: false, message: "طريقة التقديم تُكتب بالعربية بلا رموز داخلية ولا أرقام طويلة." };
    if (input.factKey) {
      const field = (schema.fields ?? []).find(item => item.id === input.factKey);
      if (!field) return { ok: false, message: "الحقيقة المطلوبة غير معرّفة في نسخة سياسة الطلب." };
      if ((field.stage ?? "applicant") !== "applicant")
        return {
          ok: false,
          message: `«${field.label ?? "هذه المعلومة"}» يُثبتها الباحث من مصدرها، ولا يدخلها المتقدم بنفسه.`,
        };
      const labelAr = field.label?.trim() || input.labelAr?.trim() || "";
      if (!isSafeApplicantText(labelAr, 120))
        return { ok: false, message: "اسم البند يجب أن يكون نصًا عربيًا واضحًا." };
      items.push({
        code,
        labelAr,
        howToSubmitAr: howTo || DEFAULT_HOW_TO_SUBMIT.fact,
        factKey: field.id,
      });
      continue;
    }
    if (input.documentType) {
      const documentType = input.documentType.trim();
      if (!DOCUMENT_TYPE.test(documentType)) return { ok: false, message: "نوع المستند غير صالح." };
      const defined = (schema.requiredDocuments ?? []).find(
        item => (typeof item === "string" ? item : item.id) === documentType
      );
      const definedLabel =
        defined && typeof defined !== "string" ? defined.label?.trim() : undefined;
      const labelAr = definedLabel || input.labelAr?.trim() || "";
      if (!isSafeApplicantText(labelAr, 120))
        return {
          ok: false,
          message:
            "اكتب اسم المستند المطلوب بالعربية بلا رموز داخلية، لأنه يظهر للمتقدم في الإشعار.",
        };
      items.push({
        code,
        labelAr,
        howToSubmitAr: howTo || DEFAULT_HOW_TO_SUBMIT.document,
        documentType,
      });
      continue;
    }
    return { ok: false, message: "كل بند يحدد نوع مستند أو معلومة من نسخة السياسة." };
  }
  return { ok: true, items };
}

/** أسماء البنود لمتغير القالب itemsAr: labelAr مفصولة بـ «، ». */
export const completionItemsAr = (items: readonly Pick<CompletionItemRecord, "labelAr">[]) =>
  items.map(item => item.labelAr).join("، ");

/**
 * dataPatch في provideCompletion مقصور على حقول stage='applicant' في النسخة، وبقيم بسيطة، ومن الخيارات المعلنة. و«أخرى (حدد)»
 * لا تُترك بلا نص: التحويل إليها يحمل نصها في الدفعة نفسها، ونصها لا يُمسح ولا يُقصَّر إلا مع تغيير الاختيار. يعيد سبب الرفض أو null.
 */
export function completionDataPatchIssue(
  schema: PolicyFieldSchema,
  patch: Record<string, unknown>
): string | null {
  const keys = Object.keys(patch);
  if (keys.length > 50) return "عدد البيانات المرسلة أكبر من المسموح.";
  const fields = schema.fields ?? [];
  for (const key of keys) {
    // نص «أخرى (حدد)» لحقل اختيار من مرحلة المتقدم: نص بسيط بحده الأعلى.
    const otherOf = fields.find(
      item =>
        otherTextKey(item.id) === key &&
        isChoiceField(item) &&
        (item.stage ?? "applicant") === "applicant"
    );
    if (otherOf) {
      const value = patch[key];
      if (value !== null && typeof value !== "string")
        return `قيمة «${otherOf.label ?? "المعلومة"}» غير صالحة.`;
      if (typeof value === "string" && value.trim().length > OTHER_TEXT_MAX)
        return `اختصر ما كتبته في «${otherOf.label ?? "المعلومة"}» إلى ${OTHER_TEXT_MAX} حرف كحد أعلى.`;
      // الدفعة التي تغيّر الاختيار نفسه يفحص فرع الحقل نصها (إلى «أخرى») أو تُسقط نصًا لم يعد مطلوبًا (إلى خيار آخر). أما نص بلا
      // تغيير الاختيار فلا يُمسح ولا يُقصَّر دون الحد الأدنى: المحفوظ قد يكون «أخرى»، فيصل الطلب إلى الباحث بلا نص يقرؤه.
      if (Object.prototype.hasOwnProperty.call(patch, otherOf.id)) continue;
      if ((typeof value === "string" ? value.trim() : "").length < OTHER_TEXT_MIN)
        return `لا تمسح ما كتبته في «${otherOf.label ?? "المعلومة"}» ولا تقصّره: اكتب ما ينطبق عليك (حرفين على الأقل) ليُراجعه الباحث، أو اختر خيارًا آخر من القائمة.`;
      continue;
    }
    const field = fields.find(item => item.id === key);
    if (!field) return "أُرسلت معلومة غير معرّفة في نسخة سياسة الطلب.";
    if ((field.stage ?? "applicant") !== "applicant")
      return `«${field.label ?? "هذه المعلومة"}» يُثبتها الباحث، ولا تُعدَّل من صفحة الاستكمال.`;
    const value = patch[key];
    if (value !== null && !["string", "number", "boolean"].includes(typeof value))
      return `قيمة «${field.label ?? "المعلومة"}» غير صالحة.`;
    if (typeof value === "string" && value.length > 500)
      return `قيمة «${field.label ?? "المعلومة"}» أطول من المسموح.`;
    // علامة المخفي يكتبها التطبيع لتابع أخفته البوابة (فلا تُفحص كخيار)؛ وما يرسله العميل منها يُعدّ غيابًا في normalizeIntakeData.
    if (value === NOT_APPLICABLE_ANSWER) continue;
    // من الخيارات المعلنة وحدها؛ و«أخرى (حدد)» تُرسل مع نصها في الدفعة نفسها، فلا يُقبل استكمال يتركها بلا نص.
    const undeclared = undeclaredChoiceIssue(field, value);
    if (undeclared) return undeclared;
    const otherIssue = isChoiceField(field)
      ? otherSpecifyIssues({ fields: [field] }, patch)[0]
      : undefined;
    if (otherIssue) return otherIssue.messageAr;
  }
  return null;
}

/**
 * هل اكتملت البنود قبل الإرسال النهائي (T06)؟ بند المستند يحتاج مرفقًا مرحليًا بالرمز نفسه، وبند الحقيقة قيمة غير فارغة في dataPatch،
 * والبند المرحّل (بلا نوع ولا حقيقة، LEGACY_COMPLETION_REQUEST) يكفيه أي مرفق مرحلي أو أي قيمة. يعيد أول نقص برمز توقفه.
 */
export function completionReadinessIssue(
  items: readonly CompletionItemRecord[],
  staged: readonly { completionItemCode: string | null }[],
  patch: Record<string, unknown>
): { code: "missing_documents" | "missing_data"; message: string } | null {
  const hasValue = (key: string) => !isBlankValue(patch[key]);
  for (const item of items) {
    if (item.documentType) {
      if (!staged.some(document => document.completionItemCode === item.code))
        return { code: "missing_documents", message: `أرفق «${item.labelAr}» قبل الإرسال.` };
    } else if (item.factKey) {
      if (!hasValue(item.factKey))
        return { code: "missing_data", message: `أدخل «${item.labelAr}» قبل الإرسال.` };
    } else if (!staged.length && !Object.keys(patch).some(hasValue)) {
      return { code: "missing_documents", message: `أرسل «${item.labelAr}» قبل الإرسال النهائي.` };
    }
  }
  return null;
}

/** الحقول المطلوبة في مرحلة المتقدم التي لم تُدخل بعد (لرسالة missing_data في T02). */
export const missingApplicantFieldLabels = (
  schema: PolicyFieldSchema,
  data: Record<string, unknown>
) =>
  applicantFields(schema)
    .filter(field => field.required && isBlankValue(data[field.id]))
    .map(field => field.label ?? field.id);
