import React, { useState } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { parseArabicNumber } from "@shared/rules/programFields";
import { DocumentPickerButtons } from "@/components/DocumentPickerButtons";
import {
  MAX_REPEATING_ITEMS,
  UNKNOWN_ANSWER,
  allowsUnknown,
  answerProblem,
  choicesFor,
  parseMulti,
  parseRows,
  uiTypeOf,
  type FieldDefinition,
  type FieldOption,
  type MultiItem,
  type RepeatRow,
  type RuleFactor,
} from "@/lib/policyChoices";

/**
 * مدخل الإجابة بحسب نوعها: نص، وتاريخ أصلي، وأرقام (مبلغ وعدد ونسبة) بـ inputMode=decimal واتجاه لاتيني مع تطبيع الأرقام العربية، واختيار مفرد
 * (بطاقات اختيار حتى ستة خيارات وإلا قائمة)، واختيار متعدد بقائمة خانات مع عدّاد +/- للخيار المعدود، وصفوف متكررة حتى maxItems، ومرفق.
 * قيمة الحقل نص واحد في حالة النموذج (المصفوفات نص JSON) والتحويل إلى بيانات الطلب من applicantDataFromForm في policyChoices، فلا يضيع مركّب عند الاستئناف.
 * «لا أعرف» للحقل الاختياري الرقمي أو الاختيار الجديد وحده. الخادم هو الحكم على كل قيمة.
 */

/** صنف الحقل النصي الموحد (يحمل حد 48px وحلقة التركيز بألوان الهوية). */
export const answerInputClass =
  "mt-1.5 h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100 aria-[invalid=true]:border-rose-400";
const RADIO_CARDS_MAX = 6;
/** أطول تسمية خيار تبقى فيها البطاقات بعمودين على شاشة 360 بكسل بلا التفاف. */
const SHORT_OPTION_MAX = 12;
const UNKNOWN_LABEL = "لا أعرف";

/** ربط حقل المرفق بحالة الصفحة: المرفقات المضافة لهذا الحقل وإضافتها وإزالتها (تمر بـ prepareUpload في الصفحة). */
export type AttachmentBinding = {
  items: ReadonlyArray<{ filename: string }>;
  busy?: boolean;
  onFiles: (files: FileList | null) => void;
  onRemove: (index: number) => void;
  cameraTestId?: string;
  fileTestId?: string;
};

export type AnswerInputProps = {
  field: FieldDefinition;
  factor?: RuleFactor;
  value: string;
  onChange: (value: string) => void;
  id: string;
  /** اسم يُقرأ للحقل حين لا يوجد label مرتبط به (صفحات ترسم تسميتها بنفسها). */
  ariaLabel?: string;
  describedBy?: string;
  invalid?: boolean;
  className?: string;
  controlRef?: (element: HTMLInputElement | HTMLSelectElement | null) => void;
  attachment?: AttachmentBinding;
  /** يعرض خطأ الرقم والتاريخ بعد مغادرة الحقل. تطفئه صفحة تتحقق وتعرض أخطاءها بنفسها. */
  showProblems?: boolean;
};

/** كل ما ليس حقل إدخال واحدًا (بطاقات اختيار، وقائمة خانات، وصفوف، ومرفق) يلتف بـ fieldset لا بـ label. */
export function isGroupControl(field: FieldDefinition, factor: RuleFactor | undefined): boolean {
  const { type, explicit } = uiTypeOf(field, factor);
  if (type === "multi_choice" || type === "repeating" || type === "attachment") return true;
  return (
    type === "single_choice" &&
    explicit &&
    (choicesFor(field, factor)?.length ?? 0) <= RADIO_CARDS_MAX &&
    (choicesFor(field, factor)?.length ?? 0) > 0
  );
}

function UnknownToggle({
  id,
  checked,
  onChange,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={`${id}-unknown`}
      className="mt-1 flex min-h-11 items-center gap-2 text-sm font-bold text-slate-700"
    >
      <input
        id={`${id}-unknown`}
        type="checkbox"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        className="h-5 w-5 shrink-0 accent-brand-700"
      />
      {UNKNOWN_LABEL}
    </label>
  );
}

function optionsOf(field: FieldDefinition, factor: RuleFactor | undefined): FieldOption[] {
  return choicesFor(field, factor) ?? [];
}

function NumberInput({
  field,
  factor,
  type,
  value,
  onChange,
  id,
  ariaLabel,
  describedBy,
  invalid,
  className,
  controlRef,
  showProblems,
}: AnswerInputProps & { type: "integer" | "money" | "percent" }) {
  const [touched, setTouched] = useState(false);
  const unknown = value === UNKNOWN_ANSWER;
  const canUnknown = allowsUnknown(field, factor);
  const problem =
    showProblems !== false && touched && !unknown ? answerProblem(field, factor, value) : null;
  const unitHint =
    type === "percent"
      ? "نسبة مئوية"
      : type === "money" && (field.currency || field.unit === "SAR")
        ? "بالريال"
        : null;
  const errorId = `${id}-problem`;
  const describedIds = [describedBy, problem ? errorId : ""].filter(Boolean).join(" ") || undefined;
  return (
    <>
      <input
        id={id}
        ref={controlRef}
        type="text"
        inputMode="decimal"
        dir="ltr"
        autoComplete="off"
        disabled={unknown}
        aria-label={ariaLabel}
        aria-invalid={invalid || problem ? true : undefined}
        aria-describedby={describedIds}
        value={unknown ? "" : value}
        onChange={event => onChange(event.target.value)}
        onBlur={() => {
          setTouched(true);
          const n = parseArabicNumber(value);
          if (n !== null && String(n) !== value.trim()) onChange(String(n));
        }}
        className={`${className ?? answerInputClass} text-right tabular-nums disabled:bg-slate-100`}
      />
      {unitHint && <span className="mt-1 block text-xs text-slate-500">{unitHint}</span>}
      {problem && (
        <p id={errorId} role="alert" className="mt-1 text-sm font-bold text-rose-700">
          {problem}
        </p>
      )}
      {canUnknown && (
        <UnknownToggle
          id={id}
          checked={unknown}
          onChange={checked => onChange(checked ? UNKNOWN_ANSWER : "")}
        />
      )}
    </>
  );
}

function SingleChoice({
  field,
  factor,
  value,
  onChange,
  id,
  ariaLabel,
  describedBy,
  invalid,
  className,
  controlRef,
}: AnswerInputProps) {
  const options = optionsOf(field, factor);
  const canUnknown = allowsUnknown(field, factor);
  if (isGroupControl(field, factor)) {
    const all = canUnknown ? [...options, { id: UNKNOWN_ANSWER, labelAr: UNKNOWN_LABEL }] : options;
    // خيارات قصيرة (نعم/لا، ملك/إيجار) بعمودين فتوفر ارتفاع الشاشة؛ الطويلة بعمود واحد كاملة بلا اقتطاع.
    const twoColumns =
      all.length >= 2 && all.every(option => option.labelAr.length <= SHORT_OPTION_MAX);
    return (
      <div
        role="radiogroup"
        aria-label={ariaLabel ?? field.label}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        className={`mt-1.5 grid gap-2 ${twoColumns ? "grid-cols-2" : ""}`}
      >
        {all.map((option, index) => (
          <label
            key={option.id}
            htmlFor={`${id}-${option.id}`}
            className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-sm font-bold transition ${value === option.id ? "border-brand-700 bg-brand-50 ring-2 ring-brand-100" : "border-slate-200 bg-white"}`}
          >
            <input
              id={`${id}-${option.id}`}
              ref={index === 0 ? controlRef : undefined}
              type="radio"
              name={id}
              value={option.id}
              checked={value === option.id}
              onChange={() => onChange(option.id)}
              className="h-5 w-5 shrink-0 accent-brand-700"
            />
            <span className="min-w-0 break-words">{option.labelAr}</span>
          </label>
        ))}
      </div>
    );
  }
  return (
    <select
      id={id}
      ref={controlRef}
      value={value}
      onChange={event => onChange(event.target.value)}
      aria-label={ariaLabel}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      className={className ?? answerInputClass}
    >
      <option value="">اختر الإجابة</option>
      {options.map(option => (
        <option key={option.id} value={option.id}>
          {option.labelAr}
        </option>
      ))}
      {canUnknown && <option value={UNKNOWN_ANSWER}>{UNKNOWN_LABEL}</option>}
    </select>
  );
}

function MultiChoice({
  field,
  factor,
  value,
  onChange,
  id,
  ariaLabel,
  describedBy,
  invalid,
  controlRef,
}: AnswerInputProps) {
  const options = optionsOf(field, factor);
  const unknown = value === UNKNOWN_ANSWER;
  const picked = parseMulti(value);
  const maxCount = field.max ?? 99;
  const write = (items: MultiItem[]) => {
    const ordered = options.flatMap(option => items.filter(item => item.id === option.id));
    onChange(ordered.length ? JSON.stringify(ordered) : "");
  };
  const toggle = (option: FieldOption, on: boolean) =>
    write(
      on
        ? [...picked, option.countable ? { id: option.id, count: 1 } : { id: option.id }]
        : picked.filter(item => item.id !== option.id)
    );
  const setCount = (option: FieldOption, count: number) =>
    write(
      picked.map(item =>
        item.id === option.id
          ? { id: option.id, count: Math.min(maxCount, Math.max(1, count)) }
          : item
      )
    );
  return (
    <div
      role="group"
      aria-label={ariaLabel ?? field.label}
      aria-describedby={describedBy}
      aria-invalid={invalid ? true : undefined}
      className="mt-1.5 grid gap-2"
    >
      {options.map((option, index) => {
        const item = picked.find(entry => entry.id === option.id);
        const checked = Boolean(item);
        return (
          <div
            key={option.id}
            className={`rounded-xl border px-3 py-0.5 transition ${checked ? "border-brand-700 bg-brand-50" : "border-slate-200 bg-white"}`}
          >
            <div className="flex min-h-11 items-center justify-between gap-3">
              <label
                htmlFor={`${id}-${option.id}`}
                className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm font-bold"
              >
                <input
                  id={`${id}-${option.id}`}
                  ref={index === 0 ? controlRef : undefined}
                  type="checkbox"
                  checked={checked}
                  disabled={unknown}
                  onChange={event => toggle(option, event.target.checked)}
                  className="h-5 w-5 shrink-0 accent-brand-700"
                />
                <span className="min-w-0 break-words">{option.labelAr}</span>
              </label>
              {checked && option.countable && (
                <div
                  className="flex shrink-0 items-center gap-1"
                  role="group"
                  aria-label={`العدد: ${option.labelAr}`}
                >
                  <button
                    type="button"
                    aria-label={`نقص العدد: ${option.labelAr}`}
                    disabled={(item?.count ?? 1) <= 1}
                    onClick={() => setCount(option, (item?.count ?? 1) - 1)}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white disabled:opacity-40"
                  >
                    <Minus className="h-4 w-4" aria-hidden />
                  </button>
                  <output
                    aria-live="polite"
                    dir="ltr"
                    className="min-w-8 text-center text-base font-black tabular-nums"
                  >
                    {item?.count ?? 1}
                  </output>
                  <button
                    type="button"
                    aria-label={`زيادة العدد: ${option.labelAr}`}
                    disabled={(item?.count ?? 1) >= maxCount}
                    onClick={() => setCount(option, (item?.count ?? 1) + 1)}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}
      {allowsUnknown(field, factor) && (
        <UnknownToggle
          id={id}
          checked={unknown}
          onChange={checked => onChange(checked ? UNKNOWN_ANSWER : "")}
        />
      )}
    </div>
  );
}

/** قيمة خانة في صف: النص كما كتبه المستخدم (لا يُحوَّل رقمًا عند كل ضغطة فيُطوى «2500.0»)؛ التحويل إلى رقم في applicantDataFromForm. */
function rowValue(raw: string): string | undefined {
  return raw.trim() === "" ? undefined : raw;
}

function RepeatingRows({
  field,
  factor,
  value,
  onChange,
  id,
  ariaLabel,
  describedBy,
  invalid,
}: AnswerInputProps) {
  const rows = parseRows(value);
  const itemFields = (field.itemFields ?? []) as unknown as FieldDefinition[];
  const cap = Math.min(field.maxItems ?? MAX_REPEATING_ITEMS, MAX_REPEATING_ITEMS);
  const write = (next: RepeatRow[]) => onChange(next.length ? JSON.stringify(next) : "");
  const setCell = (index: number, item: FieldDefinition, raw: string) =>
    write(
      rows.map((row, at) => {
        if (at !== index) return row;
        const next: RepeatRow = { ...row };
        const parsed = rowValue(raw);
        if (parsed === undefined) delete next[item.id];
        else next[item.id] = parsed;
        return next;
      })
    );
  return (
    <div
      role="group"
      aria-label={ariaLabel ?? field.label}
      aria-describedby={describedBy}
      aria-invalid={invalid ? true : undefined}
      className="mt-2 grid gap-3"
    >
      {rows.map((row, index) => (
        <section
          key={index}
          aria-label={`الصف ${index + 1}`}
          data-testid="repeating-row"
          className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-black">
              الصف <span className="tabular-nums">{index + 1}</span>
            </p>
            <button
              type="button"
              onClick={() => write(rows.filter((_, at) => at !== index))}
              aria-label={`حذف الصف ${index + 1}`}
              className="flex min-h-11 items-center gap-1 px-2 text-sm font-bold text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              حذف
            </button>
          </div>
          <div className="mt-1 grid gap-3">
            {itemFields.map(item => {
              const cellId = `${id}-${index}-${item.id}`;
              const cell = row[item.id];
              return (
                <div key={item.id} className="min-w-0">
                  <label htmlFor={cellId} className="block text-sm font-bold text-slate-800">
                    {item.label}
                    {item.required ? " *" : ""}
                  </label>
                  <AnswerInput
                    field={{ ...item, stage: "applicant" }}
                    value={cell === undefined ? "" : String(cell)}
                    onChange={raw => setCell(index, item, raw)}
                    id={cellId}
                    showProblems
                  />
                </div>
              );
            })}
          </div>
        </section>
      ))}
      <button
        type="button"
        disabled={rows.length >= cap}
        onClick={() => write([...rows, {}])}
        className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-300 bg-brand-50 px-4 text-sm font-black text-brand-900 disabled:opacity-50"
      >
        <Plus className="h-4 w-4" aria-hidden />
        إضافة صف
      </button>
      <p className="text-xs text-slate-500">
        {rows.length >= cap ? `بلغت الحد الأعلى (${cap}).` : `الحد الأعلى ${cap} صفوف.`}
      </p>
    </div>
  );
}

function AttachmentField({
  field,
  attachment,
  id,
  describedBy,
}: Pick<AnswerInputProps, "field" | "attachment" | "id" | "describedBy">) {
  if (!attachment) return null;
  return (
    <div className="mt-2 grid gap-2" aria-describedby={describedBy}>
      <DocumentPickerButtons
        onFiles={attachment.onFiles}
        cameraTestId={attachment.cameraTestId}
        fileTestId={attachment.fileTestId}
        disabled={attachment.busy}
      />
      {attachment.busy && (
        <p role="status" className="text-xs font-bold text-slate-600">
          يجهّز الملف…
        </p>
      )}
      {attachment.items.map((item, index) => (
        <div
          key={`${item.filename}-${index}`}
          data-testid="field-attachment"
          className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-1 text-sm"
        >
          <span className="min-w-0 truncate" id={`${id}-file-${index}`}>
            {item.filename}
          </span>
          <button
            type="button"
            aria-label={`إزالة ${field.label}`}
            onClick={() => attachment.onRemove(index)}
            className="min-h-11 shrink-0 px-2 font-bold text-rose-600"
          >
            إزالة
          </button>
        </div>
      ))}
    </div>
  );
}

export function AnswerInput(props: AnswerInputProps) {
  const {
    field,
    factor,
    value,
    onChange,
    id,
    ariaLabel,
    describedBy,
    invalid,
    className,
    controlRef,
  } = props;
  const { type } = uiTypeOf(field, factor);
  switch (type) {
    case "integer":
    case "money":
    case "percent":
      return <NumberInput {...props} type={type} />;
    case "date":
      return (
        <input
          id={id}
          ref={controlRef}
          type="date"
          dir="ltr"
          value={value}
          onChange={event => onChange(event.target.value)}
          aria-label={ariaLabel}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          className={`${className ?? answerInputClass} text-right`}
        />
      );
    case "single_choice":
      return <SingleChoice {...props} />;
    case "multi_choice":
      return <MultiChoice {...props} />;
    case "repeating":
      return <RepeatingRows {...props} />;
    case "attachment":
      return (
        <AttachmentField
          field={field}
          attachment={props.attachment}
          id={id}
          describedBy={describedBy}
        />
      );
    case "derived":
      return null;
    default:
      return (
        <input
          id={id}
          ref={controlRef}
          type="text"
          value={value}
          maxLength={field.maxLength}
          onChange={event => onChange(event.target.value)}
          aria-label={ariaLabel}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          className={className ?? answerInputClass}
        />
      );
  }
}
