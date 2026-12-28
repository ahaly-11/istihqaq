/**
 * منطق محرر البرنامج النقي: خطوات المعالج، وتجميع ملاحظات المدقق بحسب الخطوة، والأسئلة (حقول fieldSchema) وإعداداتها
 * بحسب نوع الإجابة، وبناء شرط الإظهار. لا واجهة هنا ولا خادم: يستعمله المحرر ومكوناته ويُختبر منفردًا.
 * الأنواع والتحقق من shared/rules/programFields.ts (مصدر واحد للعميل والخادم).
 */
import {
  FIELD_DEFINITION_KINDS,
  type FieldDefinitionKind,
  type PolicyFinding,
  type PolicyFindingStep,
} from "@shared/workflow/versioning";
import {
  ANSWER_TYPES,
  answerTypeOf,
  fallbackAnswerType,
  parseArabicNumber,
  validateProgramFieldSchema,
  type AnswerType,
  type FieldOption,
  type ProgramField,
  type ShowWhen,
  type ShowWhenValue,
} from "@shared/rules/programFields";
import { CALENDARS } from "@shared/rules/conditionsV2";

// ── خطوات المعالج ──

export type EditorStepKey = PolicyFindingStep;
export const EDITOR_STEPS: ReadonlyArray<{ key: EditorStepKey; label: string; short: string }> = [
  { key: "program", label: "البرنامج والقالب", short: "البرنامج" },
  { key: "questions", label: "الأسئلة", short: "الأسئلة" },
  { key: "decision", label: "القرار", short: "القرار" },
  { key: "amount", label: "المبلغ والجداول", short: "المبلغ" },
  { key: "documents", label: "المستندات والمراحل", short: "المستندات" },
  { key: "review", label: "المراجعة", short: "المراجعة" },
];
export const stepIndexOf = (key: EditorStepKey): number =>
  EDITOR_STEPS.findIndex(step => step.key === key);
export const stepLabelOf = (key: EditorStepKey): string =>
  EDITOR_STEPS[stepIndexOf(key)]?.label ?? "";

/** مسار الاكتشاف إلى خطوته حين لا يحمل الاكتشاف وسم step. */
export function stepOfPath(path: string): EditorStepKey {
  if (path.startsWith("fieldSchema.requiredDocuments") || path.startsWith("workflowSchema"))
    return "documents";
  if (path.startsWith("fieldSchema")) return "questions";
  if (
    path.startsWith("ruleSchema.tables") ||
    path.startsWith("ruleSchema.amountPolicy") ||
    path.startsWith("benefitRule")
  )
    return "amount";
  if (path.startsWith("ruleSchema")) return "decision";
  return "review";
}
export const findingStepOf = (finding: Pick<PolicyFinding, "step" | "path">): EditorStepKey =>
  finding.step ?? stepOfPath(finding.path);

export type StepFindings = { step: EditorStepKey; findings: PolicyFinding[] };
/** ملاحظات المدقق مجمعة بحسب وسم الخطوة، بترتيب الخطوات، والخطوات الخالية محذوفة. */
export function groupFindingsByStep(
  findings: readonly PolicyFinding[] | null | undefined
): StepFindings[] {
  const groups = new Map<EditorStepKey, PolicyFinding[]>();
  for (const finding of findings ?? []) {
    const step = findingStepOf(finding);
    groups.set(step, [...(groups.get(step) ?? []), finding]);
  }
  return EDITOR_STEPS.filter(step => groups.has(step.key)).map(step => ({
    step: step.key,
    findings: groups.get(step.key)!,
  }));
}

/** مشكلة محلية في المسودة: خطوتها، وهل تمنع الحفظ (بنيوية) أم تُنبّه فقط وتمنع النشر (غير مكتملة بطبيعة البناء). */
export type DraftIssue = { message: string; step: EditorStepKey; blocking: boolean };

// ── الأسئلة ──

export const ANSWER_TYPE_LABELS_AR: Readonly<Record<AnswerType, string>> = {
  text: "نص قصير",
  integer: "عدد صحيح",
  money: "مبلغ بالريال",
  percent: "نسبة مئوية",
  date: "تاريخ",
  single_choice: "اختيار واحد",
  multi_choice: "اختيار متعدد",
  repeating: "صفوف متكررة",
  attachment: "مرفق",
  derived: "قيمة محسوبة",
};
export const ANSWER_TYPE_HINTS_AR: Readonly<Record<AnswerType, string>> = {
  text: "جواب كتابي قصير.",
  integer: "عدد بلا كسور، مثل عدد الأبناء.",
  money: "مبلغ بالريال بمنزلتين عشريتين.",
  percent: "نسبة بين 0 و100.",
  date: "يختار المتقدم التاريخ من التقويم.",
  single_choice: "خيار واحد من قائمة.",
  multi_choice: "عدة خيارات، ولبعضها عدد.",
  repeating: "بطاقة لكل صف، مثل الديون.",
  attachment: "يرفع المتقدم مستندًا من نوع معين.",
  derived: "تُحسب من سؤال آخر ولا يجيب عنها المتقدم.",
};
/** أنواع الحقول المسموحة داخل صف متكرر (البسيطة وحدها، كما يفرض المدقق). */
export const ITEM_FIELD_TYPES: readonly AnswerType[] = [
  "text",
  "integer",
  "money",
  "percent",
  "date",
  "single_choice",
];
export const isChoiceType = (type: AnswerType) =>
  type === "single_choice" || type === "multi_choice";
export const isNumericType = (type: AnswerType) =>
  type === "integer" || type === "money" || type === "percent";

/** أقصى عدد أسئلة في قسم واحد قبل التنبيه إلى أنه قد يتجاوز ثلاث شاشات جوال (تقدير بعدد الحقول؛ الارتفاع الفعلي يُقاس على الجوال). */
export const SECTION_QUESTION_BUDGET = 6;

export type DictionaryRow = {
  key: string;
  name: string;
  description?: string | null;
  kind?: string | null;
  answerType?: string | null;
  unitLabel?: string | null;
  defaultStage?: string | null;
  options?: unknown;
  valueSchema?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** خيارات معلنة من مصفوفة أو نص JSON (عمود options في القاموس). */
export function optionsOfRaw(raw: unknown): FieldOption[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      option =>
        isRecord(option) &&
        typeof option.id === "string" &&
        option.id !== "" &&
        typeof option.labelAr === "string"
    )
    .map(option => {
      const row = option as Record<string, unknown>;
      return {
        id: row.id as string,
        labelAr: row.labelAr as string,
        ...(row.isOther === true ? { isOther: true } : {}),
        ...(row.countable === true ? { countable: true } : {}),
      };
    });
}

/** نوع الإجابة المسبق لمفهوم القاموس: الصريح، ثم الاحتياطي من نوعه القديم، ثم النص. */
export function presetAnswerType(
  row: Pick<DictionaryRow, "kind" | "answerType" | "valueSchema">
): AnswerType {
  if (row.answerType && (ANSWER_TYPES as readonly string[]).includes(row.answerType))
    return row.answerType as AnswerType;
  const kind = (FIELD_DEFINITION_KINDS as readonly string[]).includes(row.kind ?? "")
    ? (row.kind as FieldDefinitionKind)
    : null;
  if (kind) {
    const fallback = fallbackAnswerType(
      kind,
      isRecord(row.valueSchema) ? row.valueSchema : null
    ).answerType;
    if (fallback) return fallback;
  }
  return "text";
}

const stageOf = (value: unknown): ProgramField["stage"] =>
  value === "review" || value === "committee" ? value : "applicant";

/** سؤال جديد من مفهوم في القاموس: نوع الإجابة المسبق وخياراته وحدوده منه، والمعرّف هو مفتاح المفهوم. القسم يكتبه المسؤول. */
export function newQuestionFromDictionary(row: DictionaryRow): ProgramField {
  const answerType = presetAnswerType(row);
  const stage = stageOf(row.defaultStage);
  const shape = isRecord(row.valueSchema) ? row.valueSchema : {};
  const options = isChoiceType(answerType) ? optionsOfRaw(row.options) : [];
  const min = finiteNumber(shape.min);
  const max = finiteNumber(shape.max);
  const precision = Number.isInteger(shape.precision)
    ? Number(shape.precision)
    : answerType === "money"
      ? 2
      : undefined;
  return {
    id: row.key,
    dictionaryKey: row.key,
    label: row.name,
    stage,
    required: stage === "applicant",
    answerType,
    ...(row.kind === "numeric_band" || row.kind === "select" ? { kind: row.kind } : {}),
    ...(isNumericType(answerType) && min !== undefined ? { min } : {}),
    ...(isNumericType(answerType) && max !== undefined ? { max } : {}),
    ...(isNumericType(answerType) && precision !== undefined ? { precision } : {}),
    ...(options.length ? { options } : {}),
  };
}

/** يقرأ حقول fieldSchema المحفوظ أسئلةً كما هي (لا يُسقط شيء منها). */
export function questionsFromFieldSchema(fieldSchema: unknown): ProgramField[] {
  const fields =
    isRecord(fieldSchema) && Array.isArray(fieldSchema.fields) ? fieldSchema.fields : [];
  return fields
    .filter(field => isRecord(field) && typeof field.id === "string" && field.id !== "")
    .map(field => structuredClone(field as unknown as ProgramField));
}

/** مفتاح خيار جديد: لاتيني آمن لا يتكرر ولا يطابق المحجوز. */
export function freshOptionId(options: readonly FieldOption[]): string {
  const used = new Set(options.map(option => option.id));
  let index = options.length + 1;
  while (used.has(`choice_${index}`)) index += 1;
  return `choice_${index}`;
}
export function freshItemFieldId(items: readonly ProgramField[]): string {
  const used = new Set(items.map(item => item.id));
  let index = items.length + 1;
  while (used.has(`item_${index}`)) index += 1;
  return `item_${index}`;
}

/** ما ينقص سؤالًا قبل حفظه من الدرج (رسائل عربية)؛ فارغ = صالح. القسم إلزامي لسؤال المتقدم. */
export function questionSheetIssues(
  question: ProgramField,
  context: { documents: ReadonlyArray<{ id: string }> }
): string[] {
  const issues: string[] = [];
  const type = answerTypeOf(question);
  if (!question.label.trim()) issues.push("اكتب نص السؤال كما يراه المتقدم.");
  if (question.stage === "applicant" && !(question.sectionAr ?? "").trim())
    issues.push("اكتب اسم القسم الذي يظهر فيه السؤال؛ لا سؤال لمتقدم بلا قسم.");
  if (isChoiceType(type) && question.stage === "applicant") {
    const options = question.options ?? [];
    if (!options.length) issues.push("أضف خيارًا واحدًا على الأقل.");
    else if (options.some(option => !option.labelAr.trim())) issues.push("اكتب نص كل خيار.");
    else if (new Set(options.map(option => option.labelAr.trim())).size !== options.length)
      issues.push("تكرر نص خيار؛ اجعل كل خيار مختلفًا.");
  }
  if (
    isNumericType(type) &&
    question.min !== undefined &&
    question.max !== undefined &&
    question.min > question.max
  )
    issues.push("الحد الأدنى أكبر من الحد الأعلى.");
  if (
    type === "text" &&
    question.maxLength !== undefined &&
    !(Number.isInteger(question.maxLength) && question.maxLength >= 1)
  )
    issues.push("أقصى طول للنص عدد صحيح موجب.");
  if (type === "repeating") {
    const items = question.itemFields ?? [];
    if (!items.length) issues.push("أضف حقلًا واحدًا على الأقل لكل صف.");
    else if (items.some(item => !item.label.trim())) issues.push("اكتب اسم كل حقل في الصف.");
    if (
      question.maxItems !== undefined &&
      !(Number.isInteger(question.maxItems) && question.maxItems >= 1 && question.maxItems <= 20)
    )
      issues.push("أقصى عدد للصفوف بين 1 و20.");
    for (const item of items)
      if (answerTypeOf(item) === "single_choice" && !(item.options ?? []).length)
        issues.push(`أضف خيارات لحقل «${item.label || "بلا اسم"}» في الصف.`);
  }
  if (type === "attachment") {
    if (!question.documentType) issues.push("اختر نوع المستند المطلوب رفعه.");
    else if (!context.documents.some(document => document.id === question.documentType))
      issues.push("نوع المستند المختار غير موجود في قائمة المستندات.");
  }
  if (type === "derived" && !question.derive) issues.push("حدد من أي سؤال تُحسب القيمة.");
  return issues;
}

/** مشكلات نموذج الحقول بقواعد المدقق المشتركة (التسلسل والمراجع)، بنص عربي لسؤال محدد. options_missing تنبيه لا يمنع الحفظ. */
export function questionSchemaIssues(
  fields: readonly ProgramField[]
): Array<{ fieldId: string; code: string; messageAr: string; blocking: boolean }> {
  return validateProgramFieldSchema({
    traceabilityVersion: 1,
    fields: [...fields],
    requiredDocuments: [],
  }).map(issue => ({
    fieldId: issue.fieldId.split(".")[0],
    code: issue.code,
    messageAr: issue.messageAr,
    blocking: issue.code !== "options_missing",
  }));
}

/** أسئلة المتقدم بلا قسم، وأقسام تجاوزت ميزانية الشاشة: تنبيهان عربيان (لا يمنعان الحفظ). */
export function sectionWarnings(fields: readonly ProgramField[]): string[] {
  const out: string[] = [];
  const applicant = fields.filter(
    field => field.stage === "applicant" && answerTypeOf(field) !== "derived"
  );
  const missing = applicant.filter(field => !(field.sectionAr ?? "").trim());
  if (missing.length)
    out.push(
      `أسئلة بلا قسم: ${missing.map(field => `«${field.label || field.id}»`).join("، ")}. اكتب قسمًا لكل سؤال يراه المتقدم.`
    );
  const counts = new Map<string, number>();
  for (const field of applicant) {
    const section = (field.sectionAr ?? "").trim();
    if (section) counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  counts.forEach((count, section) => {
    if (count > SECTION_QUESTION_BUDGET)
      out.push(
        `قسم «${section}» فيه ${count} أسئلة، وقد يطول عن ثلاث شاشات على الجوال؛ فكّر في تقسيمه.`
      );
  });
  return out;
}

export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

// ── شرط الإظهار ──

/** الأسئلة التي يجوز أن يقرأها شرط الإظهار: أسئلة المتقدم السابقة لهذا السؤال فقط، بلا مرفق ولا صفوف متكررة. */
export function showWhenCandidates(
  questions: readonly ProgramField[],
  index: number
): ProgramField[] {
  return questions
    .slice(0, Math.max(0, index))
    .filter(
      field =>
        field.stage === "applicant" && !["attachment", "repeating"].includes(answerTypeOf(field))
    );
}

export type ShowWhenOp = "equals" | "not_equals" | "in";
export type ShowWhenRow = { field: string; op: ShowWhenOp; value: string; values: string[] };
export type ShowWhenModel = { join: "all" | "any"; rows: ShowWhenRow[] };
export const SHOW_WHEN_OP_LABELS_AR: Readonly<Record<ShowWhenOp, string>> = {
  equals: "تساوي",
  not_equals: "لا تساوي",
  in: "واحدة من",
};

const asText = (value: ShowWhenValue | string | number): string => String(value);

function rowOf(node: ShowWhen): ShowWhenRow | null {
  if (node.op === "equals")
    return { field: node.field, op: "equals", value: asText(node.value), values: [] };
  if (node.op === "in")
    return { field: node.field, op: "in", value: "", values: node.values.map(asText) };
  if (node.op === "not" && node.predicate.op === "equals")
    return {
      field: node.predicate.field,
      op: "not_equals",
      value: asText(node.predicate.value),
      values: [],
    };
  return null;
}

/** شرط محفوظ إلى صفوف قابلة للتحرير، أو "complex" إن لم يُعبَّر عنه بصفوف (يبقى كما حُفظ ولا يُعاد كتابته)، أو null بلا شرط. */
export function showWhenToModel(showWhen: ShowWhen | undefined): ShowWhenModel | "complex" | null {
  if (!showWhen) return null;
  const single = rowOf(showWhen);
  if (single) return { join: "all", rows: [single] };
  if (showWhen.op === "all" || showWhen.op === "any") {
    const rows = showWhen.predicates.map(rowOf);
    if (rows.length && rows.every((row): row is ShowWhenRow => row !== null))
      return { join: showWhen.op, rows };
  }
  return "complex";
}

const coerce = (type: AnswerType, raw: string): ShowWhenValue | null => {
  const text = raw.trim();
  if (!text) return null;
  if (isNumericType(type)) return parseArabicNumber(text);
  return text;
};

/** صف مكتمل؟ (حقل مختار وقيمة صالحة لنوعه). */
export function showWhenRowIssue(
  row: ShowWhenRow,
  typeOf: (fieldId: string) => AnswerType | null
): string | null {
  const type = row.field ? typeOf(row.field) : null;
  if (!row.field || !type) return "اختر السؤال الذي يعتمد عليه الظهور.";
  if (row.op === "in")
    return row.values.length && row.values.every(value => coerce(type, value) !== null)
      ? null
      : "اختر قيمة واحدة على الأقل.";
  return coerce(type, row.value) === null ? "اختر القيمة أو اكتبها." : null;
}

/** الصفوف إلى ShowWhen بقيم مطبَّعة بنوع كل سؤال؛ undefined بلا صفوف. يفترض اكتمال الصفوف (showWhenRowIssue). */
export function modelToShowWhen(
  model: ShowWhenModel,
  typeOf: (fieldId: string) => AnswerType | null
): ShowWhen | undefined {
  const leaves: ShowWhen[] = [];
  for (const row of model.rows) {
    const type = typeOf(row.field);
    if (!type) continue;
    if (row.op === "in") {
      leaves.push({
        op: "in",
        field: row.field,
        values: row.values
          .map(value => coerce(type, value))
          .filter(
            (value): value is string | number => value !== null && typeof value !== "boolean"
          ),
      });
      continue;
    }
    const value = coerce(type, row.value);
    if (value === null) continue;
    const equals: ShowWhen = { op: "equals", field: row.field, value };
    leaves.push(row.op === "not_equals" ? { op: "not", predicate: equals } : equals);
  }
  if (!leaves.length) return undefined;
  return leaves.length === 1 ? leaves[0] : { op: model.join, predicates: leaves };
}

/** وصف عربي لشرط الإظهار للقائمة. */
export function describeShowWhen(
  showWhen: ShowWhen | undefined,
  labelOf: (fieldId: string) => string,
  optionLabel: (fieldId: string, value: string) => string
): string {
  const model = showWhenToModel(showWhen);
  if (!model) return "";
  if (model === "complex") return "يظهر بشرط مركب محفوظ";
  const parts = model.rows.map(row =>
    row.op === "in"
      ? `${labelOf(row.field)} ${SHOW_WHEN_OP_LABELS_AR.in} ${row.values.map(value => optionLabel(row.field, value)).join(" أو ")}`
      : `${labelOf(row.field)} ${SHOW_WHEN_OP_LABELS_AR[row.op]} ${optionLabel(row.field, row.value)}`
  );
  return `يظهر عندما ${parts.join(model.join === "all" ? " و" : " أو ")}`;
}

export const DERIVE_CALENDAR_LABELS_AR: Readonly<Record<(typeof CALENDARS)[number], string>> = {
  gregorian: "الميلادي",
  hijri_umm_al_qura: "الهجري (أم القرى)",
  undecided: "غير محسوم",
};
export { CALENDARS };
