import React, { useRef, useState } from "react";
import { BookMarked, Loader2, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey } from "@/lib/support";
import { ActionBar, ActionSheet } from "@/components/workflow";
import { HelpTip } from "@/components/HelpTip";
import { ANSWER_TYPES, type AnswerType } from "@shared/rules/programFields";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import { AccessGate, PageShell } from "./UsersManagement";

/**
 * قاموس المفاهيم: قائمة المفاهيم بنوع إجابتها، وإضافة مفهوم بأي من أنواع الإجابة العشرة ببطاقته، وتعديله بسبب إلزامي،
 * وسجل أين يُستعمل. القراءة لحامل policy.read أو dictionary.manage (listFieldCards)؛ والخادم هو السلطة على الإنشاء والتعديل (dictionary.manage).
 * تعديل «العرض» مسموح بسبب؛ تعديل «المعنى» على مفهوم تستعمله نسخة منشورة أو متقاعدة يرفضه الخادم (CONFLICT) فتُعرض النسخ المستعملة ويُمنع الحفظ.
 */

const ANSWER_TYPE_LABELS: Record<AnswerType, string> = {
  text: "نص حر",
  integer: "عدد صحيح",
  money: "مبلغ مالي",
  percent: "نسبة مئوية",
  date: "تاريخ",
  single_choice: "اختيار من قائمة (واحد)",
  multi_choice: "اختيار متعدد",
  repeating: "قائمة بنود متكررة",
  attachment: "مرفق",
  derived: "قيمة تُحسب تلقائيًا",
};
const ANSWER_TYPE_HINTS: Record<AnswerType, string> = {
  text: "مثال: ملاحظات أو اسم جهة.",
  integer: "مثال: عدد المعالين أو العمر.",
  money: "مثال: الدخل الشهري أو قيمة الإيجار.",
  percent: "مثال: نسبة الإعاقة.",
  date: "مثال: تاريخ الميلاد أو تاريخ العقد.",
  single_choice: "مثال: نوع السكن. يختار المتقدم خيارًا واحدًا.",
  multi_choice: "مثال: مصادر الدخل. يختار المتقدم أكثر من خيار.",
  repeating: "مثال: أفراد الأسرة. يضيف المتقدم بندًا لكل فرد.",
  attachment: "مثال: صورة العقد أو الهوية.",
  derived: "تُحسب من حقل آخر، ولا يجيب عنها المتقدم.",
};
const KIND_FALLBACK_LABELS: Record<string, string> = {
  condition: "شرط في القواعد",
  control: "ضابط في القواعد",
  human_judgment: "تقدير بشري",
  derived: "قيمة تُحسب تلقائيًا",
};
const STAGE_LABELS: Record<string, string> = {
  applicant: "المتقدم يجيب",
  review: "دارس الحالة يتحقق",
  committee: "صاحب القرار يعتمد",
};
const SUBJECT_LABELS: Record<string, string> = {
  application: "الطلب كله",
  household: "الأسرة",
  person: "فرد من الأسرة",
  item: "بند (دخل أو التزام أو أصل)",
};
const SENSITIVITY_LABELS: Record<string, string> = {
  normal: "عادية",
  personal: "شخصية",
  sensitive: "حساسة",
};
const VERSION_STATUS_LABELS: Record<string, string> = {
  draft: "مسودة",
  published: "منشورة",
  retired: "متقاعدة",
};
const CHANGE_LABELS: Record<string, string> = {
  name: "الاسم",
  unitLabel: "الوحدة",
  defaultStage: "من يتعامل معها",
  card: "نصوص البطاقة (الغرض والمصدر والتصحيح)",
  description: "المقصود بالمعلومة",
  answerType: "نوع الإجابة",
  valueSchema: "شكل القيمة",
  subject: "موضوع المعلومة",
  optionRemoved: "حذف خيار",
  "card.sensitivity": "حساسية البيانات",
  "card.prefillable": "التعبئة المسبقة",
  "card.validityDays": "مدة الصلاحية",
  "card.audienceAr": "من يرى القيمة",
};
const changeLabel = (code: string) =>
  code.startsWith("optionLabel:")
    ? "تسمية خيار"
    : code.startsWith("optionOther:")
      ? "خيار «أخرى»"
      : (CHANGE_LABELS[code] ?? "تغيير آخر");
const listLabels = (codes: readonly string[]) =>
  Array.from(new Set(codes.map(changeLabel))).join("، ");

const inputClass =
  "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-6 focus:border-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-200";
const labelClass = "block text-xs font-black text-slate-700";
const secondaryButton =
  "min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800";

type CardJson = {
  purposeAr?: string;
  sourceAr?: string;
  audienceAr?: string;
  correctionAr?: string;
  sensitivity?: string;
  validityDays?: number | null;
  prefillable?: boolean;
} | null;
type OptionJson = { id: string; labelAr: string; isOther?: boolean };
type ValueSchemaJson = {
  type: string;
  min?: number;
  max?: number;
  precision?: number;
  currency?: string;
  period?: string;
  unit?: string;
};
type FieldRow = {
  id: number;
  key: string;
  name: string;
  description: string;
  kind: string;
  unitLabel: string | null;
  defaultStage: string;
  options: OptionJson[] | null;
  valueSchema: ValueSchemaJson | null;
  subject: string | null;
  card: CardJson;
  effectiveAnswerType: AnswerType | null;
};
type UsageVersion = {
  versionId: number;
  policyId: number;
  policyName: string | null;
  versionNumber: number;
  status: string;
  fields: string[];
  factors: string[];
  conditions: string[];
  mappings: number;
  other: string[];
};
type Usage = {
  key: string;
  versions: UsageVersion[];
  publishedCount: number;
  retiredCount: number;
  draftCount: number;
};
type UpdateResult = {
  changed: boolean;
  display: string[];
  meaning: string[];
  addedOptions: string[];
  removedOptions: string[];
  affectedDrafts: UsageVersion[];
  replayed?: boolean;
};

type OptionDraft = { id: string; labelAr: string; isOther: boolean };
type FormValues = {
  name: string;
  description: string;
  answerType: AnswerType | "";
  unitLabel: string;
  defaultStage: "applicant" | "review" | "committee";
  subject: string;
  options: OptionDraft[];
  min: string;
  max: string;
  precision: string;
  currency: string;
  purposeAr: string;
  sourceAr: string;
  audienceAr: string;
  correctionAr: string;
  sensitivity: string;
  prefillable: boolean;
  validityDays: string;
};

const CHOICE_TYPES: readonly AnswerType[] = ["single_choice", "multi_choice"];
const NUMERIC_SCHEMA_TYPES: readonly AnswerType[] = ["integer", "money", "percent"];
const newOptionId = () =>
  `opt_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;

const emptyForm: FormValues = {
  name: "",
  description: "",
  answerType: "",
  unitLabel: "",
  defaultStage: "applicant",
  subject: "",
  options: [],
  min: "",
  max: "",
  precision: "",
  currency: "SAR",
  purposeAr: "",
  sourceAr: "",
  audienceAr: "",
  correctionAr: "",
  sensitivity: "",
  prefillable: false,
  validityDays: "",
};

function formFromRow(row: FieldRow): FormValues {
  const schema = row.valueSchema;
  const card = row.card ?? {};
  return {
    name: row.name,
    description: row.description,
    answerType: row.effectiveAnswerType ?? "",
    unitLabel: row.unitLabel ?? "",
    defaultStage: (row.defaultStage as FormValues["defaultStage"]) ?? "applicant",
    subject: row.subject ?? "",
    options: (row.options ?? []).map(option => ({
      id: option.id,
      labelAr: option.labelAr,
      isOther: Boolean(option.isOther),
    })),
    min: schema?.min !== undefined ? String(schema.min) : "",
    max: schema?.max !== undefined ? String(schema.max) : "",
    precision: schema?.precision !== undefined ? String(schema.precision) : "",
    currency: schema?.currency ?? (row.effectiveAnswerType === "money" ? "SAR" : ""),
    purposeAr: card.purposeAr ?? "",
    sourceAr: card.sourceAr ?? "",
    audienceAr: card.audienceAr ?? "",
    correctionAr: card.correctionAr ?? "",
    sensitivity: card.sensitivity ?? "",
    prefillable: card.prefillable === true,
    validityDays: card.validityDays ? String(card.validityDays) : "",
  };
}

/** أرقام عربية-هندية (٠-٩) وفارسية (۰-۹) تُحوَّل إلى لاتينية، و«٫» فاصلة عشرية، و«٬» فاصل آلاف يُحذف. */
const normalizeDigits = (value: string): string =>
  value
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, "")
    .trim();
const numberOrNull = (value: string): number | null => {
  const text = normalizeDigits(value);
  return text === "" || !Number.isFinite(Number(text)) ? null : Number(text);
};
/** نص غير فارغ لكنه ليس رقمًا بعد التحويل. */
const badNumber = (value: string) => value.trim() !== "" && numberOrNull(value) === null;
const isIntegerIn = (value: string, low: number, high: number) => {
  const n = numberOrNull(value);
  return n !== null && Number.isInteger(n) && n >= low && n <= high;
};

/** شكل القيمة من النموذج حسب النوع؛ null لأنواع لا شكل قيمة لها. */
function valueSchemaOf(form: FormValues, base?: ValueSchemaJson | null): ValueSchemaJson | null {
  const type = form.answerType;
  if (!type) return null;
  if (type === "date") return { type: "date" };
  if (type === "text") return { type: "text" };
  if (!NUMERIC_SCHEMA_TYPES.includes(type)) return null;
  // عند التعديل بنفس النوع تبقى مفاتيح الصف التي لا يحررها النموذج (الفترة وغيرها)؛ الحد يُزال فقط إذا مسحه المسؤول.
  const schema: ValueSchemaJson = {
    ...(base ?? {}),
    type: type === "integer" ? "integer" : "decimal",
  };
  const min = numberOrNull(form.min);
  const max = numberOrNull(form.max);
  if (min !== null) schema.min = min;
  else delete schema.min;
  if (max !== null) schema.max = max;
  else delete schema.max;
  if (type !== "integer")
    schema.precision = numberOrNull(form.precision) ?? (type === "money" ? 2 : 0);
  if (type === "money") schema.currency = form.currency.trim() || "SAR";
  return schema;
}

function cardOf(form: FormValues): Record<string, unknown> {
  const card: Record<string, unknown> = {};
  for (const key of ["purposeAr", "sourceAr", "audienceAr", "correctionAr"] as const)
    if (form[key].trim()) card[key] = form[key].trim();
  if (form.sensitivity) card.sensitivity = form.sensitivity;
  if (form.prefillable) card.prefillable = true;
  const days = numberOrNull(form.validityDays);
  if (days !== null) card.validityDays = days;
  return card;
}

/** ما يمنع الحفظ؛ فارغ = صالح. رسائل عربية تُعرض فوق الزر. */
function problemsOf(form: FormValues, mode: "create" | "edit"): string[] {
  const out: string[] = [];
  if (form.name.trim().length < 3) out.push("اسم المعلومة (3 أحرف فأكثر)");
  if (form.description.trim().length < 8) out.push("المقصود بالمعلومة (8 أحرف فأكثر)");
  if (!form.answerType && mode === "create") out.push("شكل الإجابة");
  if (form.answerType && CHOICE_TYPES.includes(form.answerType)) {
    if (!form.options.length) out.push("خيار واحد على الأقل");
    else if (form.options.some(option => !option.labelAr.trim())) out.push("نص كل خيار");
  }
  const min = numberOrNull(form.min);
  const max = numberOrNull(form.max);
  if (min !== null && max !== null && min > max) out.push("الحد الأدنى أكبر من الأعلى");
  if (form.answerType && NUMERIC_SCHEMA_TYPES.includes(form.answerType)) {
    if (badNumber(form.min)) out.push("أقل قيمة (رقم صحيح)");
    if (badNumber(form.max)) out.push("أعلى قيمة (رقم صحيح)");
    if (
      form.answerType !== "integer" &&
      form.precision.trim() &&
      !isIntegerIn(form.precision, 0, 6)
    )
      out.push("عدد المنازل العشرية (من 0 إلى 6)");
    if (
      form.answerType === "money" &&
      form.currency.trim() &&
      !/^[A-Za-z]{3}$/.test(form.currency.trim())
    )
      out.push("العملة (ثلاثة أحرف لاتينية مثل SAR)");
  }
  if (form.validityDays.trim() && !isIntegerIn(form.validityDays, 1, 36500))
    out.push("مدة الصلاحية بالأيام (عدد صحيح من 1 إلى 36500)");
  return out;
}

function UsageList({ usage }: { usage: Usage }) {
  if (!usage.versions.length)
    return (
      <p className="rounded-xl border border-dashed border-slate-300 p-3 text-xs leading-5 text-slate-600">
        لا تستعمل أي نسخة سياسة هذا المفهوم بعد.
      </p>
    );
  return (
    <ul className="grid gap-2">
      {usage.versions.map(version => {
        const parts = [
          version.fields.length ? `${version.fields.length} سؤال` : "",
          version.factors.length ? `${version.factors.length} عامل` : "",
          version.conditions.length ? `${version.conditions.length} شرط` : "",
          version.mappings ? `${version.mappings} ربط خيارات` : "",
          version.other.length ? `${version.other.length} موضع آخر` : "",
        ].filter(Boolean);
        return (
          <li
            key={version.versionId}
            className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5"
          >
            <p className="break-words font-black text-slate-950">
              {version.policyName ?? "سياسة"} — نسخة {version.versionNumber}{" "}
              <span className="font-bold text-slate-600">
                ({VERSION_STATUS_LABELS[version.status] ?? "غير محددة"})
              </span>
            </p>
            <p className="mt-1 break-words text-slate-600">
              {parts.join("، ") || "مذكور في النسخة"}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function UsageSummary({ usage }: { usage: Usage }) {
  return (
    <p className="text-xs leading-5 text-slate-700">
      منشورة: {usage.publishedCount}، متقاعدة: {usage.retiredCount}، مسودات: {usage.draftCount}.
    </p>
  );
}

function OptionsEditor({
  form,
  setForm,
}: {
  form: FormValues;
  setForm: React.Dispatch<React.SetStateAction<FormValues>>;
}) {
  const hasOther = form.options.some(option => option.isOther);
  const update = (index: number, patch: Partial<OptionDraft>) =>
    setForm(current => ({
      ...current,
      options: current.options.map((option, i) => (i === index ? { ...option, ...patch } : option)),
    }));
  return (
    <fieldset className="mt-3 min-w-0 rounded-xl border border-slate-200 bg-white p-3">
      <legend className="px-1 text-xs font-black text-slate-700">
        الخيارات
        <HelpTip k="adminPages.dictionary.options" />
      </legend>
      <ul className="grid gap-2">
        {form.options.map((option, index) => (
          <li key={option.id} className="flex min-w-0 items-end gap-2">
            <label
              data-help="none"
              className="block min-w-0 flex-1 text-xs font-black text-slate-700"
            >
              {option.isOther ? "نص خيار «أخرى»" : `نص الخيار ${index + 1}`}
              <input
                value={option.labelAr}
                onChange={event => update(index, { labelAr: event.target.value })}
                className={inputClass}
              />
            </label>
            <button
              type="button"
              onClick={() =>
                setForm(current => ({
                  ...current,
                  options: current.options.filter((_, i) => i !== index),
                }))
              }
              aria-label={`حذف الخيار ${index + 1}`}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-rose-200 bg-white text-rose-800"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() =>
            setForm(current => ({
              ...current,
              options: [
                ...current.options.filter(option => !option.isOther),
                { id: newOptionId(), labelAr: "", isOther: false },
                ...current.options.filter(option => option.isOther),
              ],
            }))
          }
          className={secondaryButton}
        >
          إضافة خيار
        </button>
        {!hasOther && (
          <button
            type="button"
            onClick={() =>
              setForm(current => ({
                ...current,
                options: [
                  ...current.options,
                  { id: "other", labelAr: "أخرى (حدد)", isOther: true },
                ],
              }))
            }
            className={secondaryButton}
          >
            إضافة خيار «أخرى (حدد)»
          </button>
        )}
      </div>
    </fieldset>
  );
}

function ValueShapeEditor({
  form,
  setForm,
}: {
  form: FormValues;
  setForm: React.Dispatch<React.SetStateAction<FormValues>>;
}) {
  const type = form.answerType;
  if (!type || !NUMERIC_SCHEMA_TYPES.includes(type)) return null;
  const set =
    (key: "min" | "max" | "precision" | "currency") =>
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm(current => ({ ...current, [key]: event.target.value }));
  return (
    <fieldset className="mt-3 grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2">
      <legend className="px-1 text-xs font-black text-slate-700">
        حدود القيمة
        <HelpTip k="adminPages.dictionary.valueLimits" />
      </legend>
      <label className={labelClass}>
        أقل قيمة
        <HelpTip k="adminPages.dictionary.min" />
        <input inputMode="decimal" value={form.min} onChange={set("min")} className={inputClass} />
      </label>
      <label className={labelClass}>
        أعلى قيمة
        <HelpTip k="adminPages.dictionary.max" />
        <input inputMode="decimal" value={form.max} onChange={set("max")} className={inputClass} />
      </label>
      {type !== "integer" && (
        <label className={labelClass}>
          عدد المنازل العشرية
          <HelpTip k="adminPages.dictionary.precision" />
          <input
            inputMode="numeric"
            value={form.precision}
            onChange={set("precision")}
            className={inputClass}
            placeholder={type === "money" ? "2" : "0"}
          />
        </label>
      )}
      {type === "money" && (
        <label className={labelClass}>
          العملة
          <HelpTip k="adminPages.dictionary.currency" />
          <input value={form.currency} onChange={set("currency")} className={inputClass} />
        </label>
      )}
    </fieldset>
  );
}

function CardEditor({
  form,
  setForm,
}: {
  form: FormValues;
  setForm: React.Dispatch<React.SetStateAction<FormValues>>;
}) {
  const text = (key: "purposeAr" | "sourceAr" | "audienceAr" | "correctionAr") => ({
    value: form[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm(current => ({ ...current, [key]: event.target.value })),
    className: inputClass,
    maxLength: 500,
  });
  return (
    <fieldset className="mt-3 min-w-0 rounded-xl border border-slate-200 bg-white p-3">
      <legend className="px-1 text-xs font-black text-slate-700">
        بطاقة المعلومة
        <HelpTip k="adminPages.dictionary.card" />
      </legend>
      <p className="text-xs leading-5 text-slate-600">
        تحدد البطاقة لماذا نسأل، ومن أين تأتي القيمة، ومن يراها. ما لم تُحدد حساسيته يُحجب في اللوحات.
      </p>
      <label className={`${labelClass} mt-3`}>
        لماذا نسأل عنها؟
        <HelpTip k="adminPages.dictionary.purpose" />
        <textarea {...text("purposeAr")} className={`${inputClass} min-h-20`} />
      </label>
      <label className={`${labelClass} mt-3`}>
        من أين تأتي القيمة؟
        <HelpTip k="adminPages.dictionary.source" />
        <input {...text("sourceAr")} />
      </label>
      <label className={`${labelClass} mt-3`}>
        من يرى القيمة؟
        <HelpTip k="adminPages.dictionary.audience" />
        <input {...text("audienceAr")} />
      </label>
      <label className={`${labelClass} mt-3`}>
        كيف يصحح المتقدم خطأ فيها؟
        <HelpTip k="adminPages.dictionary.correction" />
        <input {...text("correctionAr")} />
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          حساسية البيانات
          <HelpTip k="adminPages.dictionary.sensitivity" />
          <select
            value={form.sensitivity}
            onChange={event =>
              setForm(current => ({ ...current, sensitivity: event.target.value }))
            }
            className={inputClass}
          >
            <option value="">لم تُحدد بعد (تُحجب في اللوحات)</option>
            {Object.entries(SENSITIVITY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          مدة صلاحية القيمة بالأيام
          <HelpTip k="adminPages.dictionary.validityDays" />
          <input
            inputMode="numeric"
            value={form.validityDays}
            onChange={event =>
              setForm(current => ({ ...current, validityDays: event.target.value }))
            }
            className={inputClass}
            placeholder="اتركها فارغة إن لم تنتهِ"
          />
        </label>
      </div>
      <label className="mt-3 flex min-h-11 items-center gap-3 text-sm font-bold text-slate-800">
        <input
          type="checkbox"
          checked={form.prefillable}
          onChange={event =>
            setForm(current => ({ ...current, prefillable: event.target.checked }))
          }
          className="h-5 w-5"
        />
        تُعبأ مسبقًا من إجابة سابقة (للبيانات العادية فقط)
        <HelpTip k="adminPages.dictionary.prefillable" />
      </label>
    </fieldset>
  );
}

/** حقول النموذج المشتركة بين الإضافة والتعديل. */
function FieldFormBody({
  form,
  setForm,
  mode,
  typeLocked,
}: {
  form: FormValues;
  setForm: React.Dispatch<React.SetStateAction<FormValues>>;
  mode: "create" | "edit";
  typeLocked: boolean;
}) {
  const type = form.answerType;
  return (
    <>
      <label className={labelClass}>
        اسم المعلومة العربية
        <HelpTip k="adminPages.dictionary.name" />
        <input
          value={form.name}
          onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
          className={inputClass}
          placeholder="مثال: قيمة الإيجار الشهري"
        />
      </label>
      <label className={`${labelClass} mt-3`}>
        ما المقصود بهذه المعلومة؟
        <HelpTip k="adminPages.dictionary.description" />
        <textarea
          value={form.description}
          onChange={event => setForm(current => ({ ...current, description: event.target.value }))}
          className={`${inputClass} min-h-24`}
          placeholder="مثال: قيمة الإيجار المثبتة بالعقد الساري."
        />
      </label>
      {typeLocked ? (
        <p className="mt-3 rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700">
          هذه المعلومة دور في القواعد لا سؤالًا يجيب عنه المتقدم، فلا يتغير شكل إجابتها هنا.
        </p>
      ) : (
        <label className={`${labelClass} mt-3`}>
          شكل الإجابة
          <HelpTip k="adminPages.dictionary.answerType" />
          <select
            value={type}
            onChange={event =>
              setForm(current => ({
                ...current,
                answerType: event.target.value as AnswerType | "",
                options: CHOICE_TYPES.includes(event.target.value as AnswerType)
                  ? current.options
                  : [],
              }))
            }
            className={inputClass}
          >
            {mode === "create" && <option value="">اختر شكل الإجابة</option>}
            {ANSWER_TYPES.map(value => (
              <option key={value} value={value}>
                {ANSWER_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
          {type && (
            <span className="mt-1 block text-xs font-bold leading-5 text-slate-600">
              {ANSWER_TYPE_HINTS[type]}
            </span>
          )}
        </label>
      )}
      {type && CHOICE_TYPES.includes(type) && <OptionsEditor form={form} setForm={setForm} />}
      <ValueShapeEditor form={form} setForm={setForm} />
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          الوحدة إن وجدت
          <HelpTip k="adminPages.dictionary.unit" />
          <input
            value={form.unitLabel}
            onChange={event => setForm(current => ({ ...current, unitLabel: event.target.value }))}
            className={inputClass}
            placeholder="مثال: ريال شهريًا"
            maxLength={80}
          />
        </label>
        <label className={labelClass}>
          موضوع المعلومة
          <HelpTip k="adminPages.dictionary.subject" />
          <select
            value={form.subject}
            onChange={event => setForm(current => ({ ...current, subject: event.target.value }))}
            className={inputClass}
          >
            <option value="">غير محدد</option>
            {Object.entries(SUBJECT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={`${labelClass} mt-3`}>
        من يتعامل معها عادة؟
        <HelpTip k="adminPages.dictionary.defaultStage" />
        <select
          value={form.defaultStage}
          onChange={event =>
            setForm(current => ({
              ...current,
              defaultStage: event.target.value as FormValues["defaultStage"],
            }))
          }
          className={inputClass}
        >
          <option value="applicant">المتقدم يجيب في النموذج</option>
          <option value="review">دارس الحالة يتحقق في الدراسة</option>
          <option value="committee">صاحب القرار يعتمد</option>
        </select>
      </label>
      <CardEditor form={form} setForm={setForm} />
    </>
  );
}

/** الزر الرئيسي ثابت أسفل الدرج فلا يغيب خلف لوحة المفاتيح. */
function SheetSubmit({
  label,
  busy,
  disabled,
  missing,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  missing: string[];
}) {
  return (
    <div className="sticky bottom-0 -mx-4 mt-4 border-t border-slate-200 bg-white px-4 pt-3">
      {missing.length > 0 && (
        <p role="status" className="mb-2 text-xs font-black leading-5 text-rose-800">
          ينقص: {missing.join("، ")}
        </p>
      )}
      <button
        type="submit"
        disabled={disabled || busy}
        aria-busy={busy}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
      >
        <Plus className="h-4 w-4" />
        {busy ? "يجري الحفظ…" : label}
      </button>
    </div>
  );
}

function CreateSheetBody({ onDone }: { onDone: () => void }) {
  const utils = trpc.useUtils();
  const [form, setForm] = useState<FormValues>(emptyForm);
  const create = trpc.policyCatalog.createField.useMutation({
    onSuccess: () => {
      void utils.policyCatalog.listFieldCards.invalidate();
      void utils.policyCatalog.listFields.invalidate();
      onDone();
    },
  });
  const missing = problemsOf(form, "create");
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (missing.length || !form.answerType) return;
    const valueSchema = valueSchemaOf(form);
    const card = cardOf(form);
    create.mutate({
      name: form.name.trim(),
      description: form.description.trim(),
      answerType: form.answerType,
      defaultStage: form.defaultStage,
      ...(form.unitLabel.trim() ? { unitLabel: form.unitLabel.trim() } : {}),
      ...(CHOICE_TYPES.includes(form.answerType)
        ? {
            options: form.options.map(option => ({
              id: option.id,
              labelAr: option.labelAr.trim(),
              ...(option.isOther ? { isOther: true } : {}),
            })),
          }
        : {}),
      ...(valueSchema ? { valueSchema } : {}),
      ...(form.subject ? { subject: form.subject } : {}),
      ...(Object.keys(card).length ? { card } : {}),
    } as never);
  };
  return (
    <form onSubmit={submit} noValidate>
      <p className="mb-3 text-xs leading-5 text-slate-600">
        أضف مفهومًا فقط إذا لم يكن موجودًا. ينشئ النظام رمز الربط الداخلي تلقائيًا ولا يعرضه للموظف أو
        المتقدم.
      </p>
      <FieldFormBody form={form} setForm={setForm} mode="create" typeLocked={false} />
      {create.error && (
        <p role="alert" className="mt-3 text-xs leading-5 text-rose-700">
          {create.error.message}
        </p>
      )}
      <SheetSubmit
        label="إضافة المفهوم إلى القاموس"
        busy={create.isPending}
        disabled={missing.length > 0}
        missing={missing}
      />
    </form>
  );
}

function ChangeFeedback({ result }: { result: UpdateResult }) {
  if (!result.changed)
    return (
      <p
        role="status"
        className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-800"
      >
        لم يتغير شيء في المفهوم.
      </p>
    );
  return (
    <div
      role="status"
      className="mt-3 rounded-xl border border-brand-200 bg-brand-50 p-3 text-xs leading-6 text-brand-950"
    >
      <p className="text-sm font-black">حُفظ التعديل.</p>
      {result.display.length > 0 && (
        <p>
          <b>تعديل عرض:</b> {listLabels(result.display)}. لا يغيّر معنى المفهوم.
        </p>
      )}
      {result.meaning.length > 0 && (
        <p>
          <b>تعديل معنى:</b> {listLabels(result.meaning)}. سُمح به لأن لا نسخة منشورة أو متقاعدة
          تستعمل المفهوم.
        </p>
      )}
      {result.addedOptions.length > 0 && <p>أُضيف {result.addedOptions.length} خيار جديد.</p>}
      {result.removedOptions.length > 0 && <p>حُذف {result.removedOptions.length} خيار.</p>}
      {result.affectedDrafts.length > 0 && (
        <div className="mt-2">
          <p className="font-black">
            مسودات متأثرة تحتاج مراجعتك (ستظهر ملاحظة حتى تُعلن الخيارات الجديدة):
          </p>
          <div className="mt-1">
            <UsageList
              usage={{
                key: "",
                versions: result.affectedDrafts,
                publishedCount: 0,
                retiredCount: 0,
                draftCount: result.affectedDrafts.length,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function EditSheetBody({ row, canReadUsage }: { row: FieldRow; canReadUsage: boolean }) {
  const utils = trpc.useUtils();
  // خط الأساس هو آخر ما حُفظ في هذا الدرج، لا الصف الذي فُتح به؛ وإلا قارن الحفظ الثاني بحالة قديمة.
  const [baseline, setBaseline] = useState<FormValues>(() => formFromRow(row));
  const [savedSchema, setSavedSchema] = useState<ValueSchemaJson | null>(row.valueSchema);
  const pending = useRef<{
    form: FormValues;
    schema: { value: ValueSchemaJson | null } | null;
  } | null>(null);
  const [form, setForm] = useState<FormValues>(baseline);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [result, setResult] = useState<UpdateResult | null>(null);
  const usageQuery = trpc.policyCatalog.fieldUsage.useQuery(
    { key: row.key },
    { enabled: canReadUsage }
  );
  const usage = (canReadUsage ? usageQuery.data : undefined) as Usage | undefined;
  const update = trpc.policyCatalog.updateField.useMutation({
    onSuccess: data => {
      if (pending.current) {
        setBaseline(pending.current.form);
        if (pending.current.schema) setSavedSchema(pending.current.schema.value);
        pending.current = null;
      }
      setResult(data as UpdateResult);
      setKey(newIdempotencyKey());
      setReason("");
      setConfirmed(false);
      void utils.policyCatalog.listFieldCards.invalidate();
      void utils.policyCatalog.listFields.invalidate();
      void utils.policyCatalog.fieldUsage.invalidate();
    },
  });
  const conflictUsage =
    (update.error as { data?: { fieldUsage?: Usage } } | null)?.data?.fieldUsage ?? null;
  const originalIds = new Set(baseline.options.map(option => option.id));
  const addedOptions = form.options.filter(option => !originalIds.has(option.id));
  const needsConfirm = addedOptions.length > 0;
  const missing = problemsOf(form, "edit");
  if (reason.trim().length < 5) missing.push("سبب التعديل (5 أحرف فأكثر)");
  if (needsConfirm && !confirmed) missing.push("تأكيد أثر الخيارات الجديدة");
  const typeLocked = row.effectiveAnswerType === null;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (missing.length) return;
    setResult(null);
    const type = form.answerType || null;
    const differs = (keys: readonly (keyof FormValues)[]) =>
      keys.some(name => JSON.stringify(form[name]) !== JSON.stringify(baseline[name]));
    const payload: Record<string, unknown> = {
      fieldId: row.id,
      idempotencyKey: key,
      reason: reason.trim(),
      name: form.name.trim(),
      description: form.description.trim(),
      unitLabel: form.unitLabel.trim() || null,
      defaultStage: form.defaultStage,
      subject: form.subject || null,
    };
    // ما لم يُلمس لا يُرسل: إعادة بناء شكل القيمة أو البطاقة من النموذج قد تُسقط مفاتيح قديمة فتبدو تغيير معنى لم يقصده المسؤول.
    if (!typeLocked && type && type !== baseline.answerType) payload.answerType = type;
    if (!typeLocked && differs(["answerType", "options"]))
      payload.options =
        type && CHOICE_TYPES.includes(type)
          ? form.options.map(option => ({
              id: option.id,
              labelAr: option.labelAr.trim(),
              ...(option.isOther ? { isOther: true } : {}),
            }))
          : [];
    if (!typeLocked && differs(["answerType", "min", "max", "precision", "currency"]))
      payload.valueSchema = valueSchemaOf(form, type === baseline.answerType ? savedSchema : null);
    if (
      differs([
        "purposeAr",
        "sourceAr",
        "audienceAr",
        "correctionAr",
        "sensitivity",
        "prefillable",
        "validityDays",
      ])
    ) {
      const card = cardOf(form);
      payload.card = Object.keys(card).length ? card : null;
    }
    pending.current = {
      form: { ...form },
      schema:
        "valueSchema" in payload ? { value: payload.valueSchema as ValueSchemaJson | null } : null,
    };
    update.mutate(payload as never);
  };
  // تغيير النموذج أو السبب يُسقط حالة التعارض: المنع للحمولة المرفوضة وحدها.
  const clearConflict = () => {
    if (update.error) update.reset();
  };
  const setFormAndClear: React.Dispatch<React.SetStateAction<FormValues>> = value => {
    clearConflict();
    setForm(value);
  };
  return (
    <form onSubmit={submit} noValidate>
      <section
        aria-label="أين يُستعمل هذا المفهوم"
        className="mb-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
      >
        <h3 className="text-xs font-black text-slate-900">أين يُستعمل هذا المفهوم</h3>
        {!canReadUsage ? (
          <p className="mt-1 text-xs leading-5 text-slate-600">
            سجل الاستعمال لحامل صلاحية قراءة السياسات.
          </p>
        ) : usageQuery.isLoading ? (
          <p role="status" className="mt-1 text-xs text-slate-600">
            جارٍ تحميل سجل الاستعمال…
          </p>
        ) : usage ? (
          <div className="mt-1">
            <UsageSummary usage={usage} />
          </div>
        ) : null}
        <p className="mt-2 text-xs leading-5 text-slate-600">
          <b>تعديل العرض</b> مسموح بسبب: الاسم، والوحدة، وتسمية الخيار، و«لماذا نسأل عنها؟» و«من أين
          تأتي القيمة؟» و«كيف يصحح المتقدم خطأ فيها؟». <b>تعديل المعنى</b> يُرفض إن استعملت المفهومَ
          نسخةٌ منشورة أو متقاعدة: المقصود، ونوع الإجابة، وحدود القيمة، والموضوع، و«من يرى القيمة؟»،
          و«حساسية البيانات»، والتعبئة المسبقة، و«مدة صلاحية القيمة بالأيام»، وحذف خيار.
        </p>
      </section>
      <FieldFormBody form={form} setForm={setFormAndClear} mode="edit" typeLocked={typeLocked} />
      {needsConfirm && (
        <label className="mt-3 flex min-h-11 items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={event => setConfirmed(event.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0"
          />
          <span>
            أضفت {addedOptions.length} خيار جديد.{" "}
            {usage
              ? usage.draftCount > 0
                ? `${usage.draftCount} مسودة تستعمل هذا المفهوم ستُظهر ملاحظة حتى تُعلن الخيار الجديد فيها.`
                : "لا مسودة تستعمل هذا المفهوم حاليًا."
              : "المسودات التي تستعمل هذا المفهوم ستُظهر ملاحظة حتى تُعلن الخيار الجديد فيها."}{" "}
            أؤكد المتابعة.
          </span>
          <HelpTip k="adminPages.dictionary.confirmNewOptions" />
        </label>
      )}
      <label className={`${labelClass} mt-3`}>
        سبب التعديل (يُسجَّل في التدقيق)
        <HelpTip k="adminPages.dictionary.reason" />
        <textarea
          value={reason}
          onChange={event => {
            clearConflict();
            setReason(event.target.value);
          }}
          className={`${inputClass} min-h-20`}
          placeholder="مثال: تصحيح صياغة الاسم بعد مراجعة النموذج الورقي."
          maxLength={1000}
        />
      </label>
      {conflictUsage ? (
        <section
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-6 text-rose-950"
        >
          <p className="font-black">لا يمكن حفظ هذا التعديل.</p>
          {/* نص الصفحة لا نص الخادم: رسالة الخادم تضم رموز الحقول الداخلية (description، card.sensitivity...). */}
          <p className="mt-1">
            لا يمكن تعديل معنى المفهوم «{row.name}» لأن نسخة منشورة أو متقاعدة تستعمله. تعديل العرض
            (الاسم، والوحدة، وتسمية الخيار، و«لماذا نسأل عنها؟» و«من أين تأتي القيمة؟» و«كيف يصحح
            المتقدم خطأ فيها؟») ما زال ممكنًا، ولتغيير المعنى أنشئ مفهومًا جديدًا.
          </p>
          <p className="mt-2 font-black">النسخ التي تستعمل المفهوم:</p>
          <div className="mt-1">
            <UsageList usage={conflictUsage} />
          </div>
        </section>
      ) : (
        update.error && (
          <p role="alert" className="mt-3 text-xs leading-5 text-rose-700">
            {update.error.message}
          </p>
        )
      )}
      {result && <ChangeFeedback result={result} />}
      <SheetSubmit
        label="حفظ التعديل"
        busy={update.isPending}
        disabled={missing.length > 0 || Boolean(conflictUsage)}
        missing={missing}
      />
    </form>
  );
}

function UsageSheetBody({ row }: { row: FieldRow }) {
  const query = trpc.policyCatalog.fieldUsage.useQuery({ key: row.key });
  if (query.isLoading)
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 py-8 text-sm text-slate-600"
      >
        <Loader2 className="h-5 w-5 animate-spin text-brand-700" />
        جارٍ تحميل سجل الاستعمال…
      </div>
    );
  if (query.error)
    return (
      <p
        role="alert"
        className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold text-rose-900"
      >
        {query.error.message}
      </p>
    );
  const usage = query.data as Usage | undefined;
  if (!usage) return null;
  return (
    <div>
      <UsageSummary usage={usage} />
      <div className="mt-2">
        <UsageList usage={usage} />
      </div>
    </div>
  );
}

function FieldCard({
  field,
  canManage,
  canReadUsage,
  onEdit,
  onUsage,
}: {
  field: FieldRow;
  canManage: boolean;
  canReadUsage: boolean;
  onEdit: () => void;
  onUsage: () => void;
}) {
  const type = field.effectiveAnswerType;
  const card = field.card;
  const typeLabel = type
    ? ANSWER_TYPE_LABELS[type]
    : (KIND_FALLBACK_LABELS[field.kind] ?? "غير محدد");
  const details =
    card &&
    [
      ["الغرض", card.purposeAr],
      ["المصدر", card.sourceAr],
      ["من يراها", card.audienceAr],
      ["التصحيح", card.correctionAr],
    ].filter(([, value]) => value);
  return (
    <article className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4">
      <h3 className="break-words text-sm font-black text-slate-950">{field.name}</h3>
      <p className="mt-1 break-words text-xs leading-5 text-slate-600">{field.description}</p>
      <dl className="mt-3 grid min-w-0 grid-cols-1 gap-1 text-xs text-slate-600 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="inline font-bold">شكل الإجابة: </dt>
          <dd className="inline">{typeLabel}</dd>
        </div>
        <div className="min-w-0">
          <dt className="inline font-bold">الوحدة: </dt>
          <dd className="inline">{field.unitLabel || "بلا وحدة"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="inline font-bold">الاستخدام الافتراضي: </dt>
          <dd className="inline">{STAGE_LABELS[field.defaultStage] ?? "غير محدد"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="inline font-bold">الحساسية: </dt>
          <dd className="inline">
            {card?.sensitivity
              ? (SENSITIVITY_LABELS[card.sensitivity] ?? "غير محددة")
              : "غير محددة (تُحجب)"}
          </dd>
        </div>
        {field.options && field.options.length > 0 && (
          <div className="min-w-0 sm:col-span-2">
            <dt className="inline font-bold">الخيارات: </dt>
            <dd className="inline">{field.options.map(option => option.labelAr).join("، ")}</dd>
          </div>
        )}
      </dl>
      {details && details.length > 0 && (
        <details className="mt-2 text-xs leading-5 text-slate-700">
          <summary className="flex min-h-11 cursor-pointer items-center font-black text-slate-900">
            بطاقة المعلومة
          </summary>
          <dl className="grid gap-1">
            {details.map(([label, value]) => (
              <div key={label as string}>
                <dt className="inline font-bold">{label}: </dt>
                <dd className="inline break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {(canManage || canReadUsage) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canReadUsage && (
            <button type="button" onClick={onUsage} className={secondaryButton}>
              أين يُستعمل
            </button>
          )}
          {canManage && (
            <button type="button" onClick={onEdit} className={secondaryButton}>
              تعديل
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/** قاموس فارغ: من يديره يبدأ بمفاهيم البداية بزر واحد (الزر نفسه في محرر البرنامج)، وغيره يعرف ممن يطلبها. */
function EmptyDictionary({ canManage }: { canManage: boolean }) {
  const utils = trpc.useUtils();
  const bootstrap = trpc.policyCatalog.bootstrapStarterFields.useMutation({
    onSuccess: () => {
      void utils.policyCatalog.listFieldCards.invalidate();
      void utils.policyCatalog.listFields.invalidate();
    },
  });
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm leading-6 text-slate-500">
      <p>لا مفاهيم في القاموس بعد.</p>
      {canManage && (
        <>
          <p className="mt-2">
            ابدأ بالمفاهيم الأساسية الجاهزة، مثل الدخل الشهري وعدد أفراد الأسرة، ثم عدّلها أو أضف
            إليها.
          </p>
          <button
            type="button"
            onClick={() => bootstrap.mutate()}
            disabled={bootstrap.isPending}
            className={`${secondaryButton} mt-4`}
          >
            {bootstrap.isPending ? "جارٍ التهيئة…" : "تهيئة القاموس الأساسي"}
          </button>
          {bootstrap.error && (
            <p role="alert" className="mt-3 font-bold text-rose-800">
              {bootstrap.error.message}
            </p>
          )}
        </>
      )}
    </div>
  );
}

type SheetState =
  { mode: "create" } | { mode: "edit"; row: FieldRow } | { mode: "usage"; row: FieldRow } | null;

export default function DictionaryManagement() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasAnyPermission(user, ["policy.read", "dictionary.manage"]);
  const canManage = hasPermission(user, "dictionary.manage");
  const canReadUsage = hasPermission(user, "policy.read");
  const [sheet, setSheet] = useState<SheetState>(null);
  const fields = trpc.policyCatalog.listFieldCards.useQuery(undefined, { enabled: allowed });
  const rows = (fields.data ?? []) as FieldRow[];
  const close = () => setSheet(null);
  const title =
    sheet?.mode === "create"
      ? "إضافة مفهوم جديد"
      : sheet?.mode === "edit"
        ? `تعديل «${sheet.row.name}»`
        : sheet?.mode === "usage"
          ? `أين يُستعمل «${sheet.row.name}»`
          : "";
  return (
    <PageShell
      title="قاموس المفاهيم"
      subtitle="المفاهيم التي تبنى عليها أسئلة المعايير. أنشئ المفهوم هنا قبل أن تنشئ السؤال الذي يستخدمه."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="قاموس المفاهيم لمن يقرأ السياسات"
        forbiddenDetail="حسابك لا يحمل صلاحية قراءة السياسات أو إدارة القاموس. إن احتجت الاطلاع عليه فاطلب ذلك من مسؤول السياسة."
        home={homePathFor(user)}
      >
        <div>
          {!canManage && (
            <p
              role="note"
              className="mb-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-950"
            >
              <BookMarked className="mt-0.5 h-4 w-4 shrink-0" />
              إضافة مفاهيم جديدة إلى القاموس صلاحية «إدارة قاموس المفاهيم» لمسؤول السياسة. يمكنك
              الاطلاع على المفاهيم المتاحة، واطلب من مسؤول السياسة إضافة أي مفهوم ناقص.
            </p>
          )}
          <h2 className="mb-2 font-black text-slate-950">المفاهيم المتاحة الآن</h2>
          {fields.isLoading ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2 py-10 text-sm text-slate-600"
            >
              <Loader2 className="h-6 w-6 animate-spin text-brand-700" />
              جارٍ تحميل المفاهيم…
            </div>
          ) : fields.error ? (
            <section
              role="alert"
              className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-900"
            >
              <ShieldAlert className="mb-1 h-4 w-4" />
              {fields.error.message}
            </section>
          ) : rows.length === 0 ? (
            <EmptyDictionary canManage={canManage} />
          ) : (
            <div className="grid min-w-0 gap-3">
              {rows.map(field => (
                <FieldCard
                  key={field.id}
                  field={field}
                  canManage={canManage}
                  canReadUsage={canReadUsage}
                  onEdit={() => setSheet({ mode: "edit", row: field })}
                  onUsage={() => setSheet({ mode: "usage", row: field })}
                />
              ))}
            </div>
          )}
          {canManage && (
            <>
              <div aria-hidden className="h-28" />
              <ActionBar label="إضافة مفهوم جديد" onAction={() => setSheet({ mode: "create" })} />
            </>
          )}
        </div>
      </AccessGate>
      <ActionSheet
        open={sheet !== null}
        onOpenChange={open => {
          if (!open) close();
        }}
        title={title}
      >
        {sheet?.mode === "create" && <CreateSheetBody onDone={close} />}
        {sheet?.mode === "edit" && (
          <EditSheetBody key={sheet.row.id} row={sheet.row} canReadUsage={canReadUsage} />
        )}
        {sheet?.mode === "usage" && <UsageSheetBody row={sheet.row} />}
      </ActionSheet>
    </PageShell>
  );
}
