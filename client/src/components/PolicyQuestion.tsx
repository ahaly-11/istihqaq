import React, { useEffect, useRef, useState } from "react";
import { OTHER_TEXT_MAX, otherTextKey } from "@shared/rules/dictionaryV2";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import {
  chosenOtherOption,
  factorHelpText,
  otherTextProblem,
  uiTypeOf,
  type FieldDefinition,
  type FieldOption,
  type RuleFactor,
} from "@/lib/policyChoices";
import { ACTION_BAR_SCROLL_MARGIN } from "@/components/workflow";
import {
  AnswerInput,
  answerInputClass,
  isGroupControl,
  type AttachmentBinding,
} from "@/components/AnswerInput";

/** حقل نموذج المتقدم (Apply وProxyApply). */
export const policyInputClass = answerInputClass;
const inputClass = policyInputClass;

export function OtherSpecifyInput({
  field,
  option,
  value,
  onChange,
  focusOnMount,
}: {
  field: FieldDefinition;
  option: FieldOption;
  value: string;
  onChange: (value: string) => void;
  focusOnMount: boolean;
}) {
  const [touched, setTouched] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  const id = `other-${field.id}`;
  const problem = otherTextProblem(value);
  const showError = touched && problem !== null;
  return (
    <div
      data-testid="other-specify"
      className="mt-3 min-w-0 rounded-xl border border-amber-200 bg-amber-50 p-3"
    >
      <label htmlFor={id} className="block text-sm font-bold text-slate-800">
        {option.labelAr}: {field.label}
        {field.required ? " *" : ""}
      </label>
      <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-slate-600">
        اكتب ما ينطبق عليك. لا يُرفض طلبك لأن خيارك ليس في القائمة؛ يراجعه الباحث.
      </p>
      <input
        id={id}
        ref={ref}
        value={value}
        maxLength={OTHER_TEXT_MAX}
        onChange={event => onChange(event.target.value)}
        onBlur={() => setTouched(true)}
        aria-invalid={showError}
        aria-describedby={showError ? `${id}-hint ${id}-error` : `${id}-hint`}
        className={inputClass}
      />
      <div className="mt-1 flex items-start justify-between gap-2 text-xs">
        {showError ? (
          <p id={`${id}-error`} role="alert" className="font-bold text-rose-700">
            {problem}
          </p>
        ) : (
          <span />
        )}
        <span dir="ltr" className="shrink-0 text-slate-500">
          {value.trim().length}/{OTHER_TEXT_MAX}
        </span>
      </div>
    </div>
  );
}

/** معرّف فقرة النص المساعد لحقل (ج)، يضعه الحقل في aria-describedby. */
export const fieldHelpId = (fieldId: string) => `help-${fieldId}`;

/**
 * فقرة النص المساعد تحت الحقل (helpAr، ج): ظاهرة بلا إخفاء ولا نافذة، ولا شيء بلا نص. يستعملها PolicyQuestion، وتستعملها الصفحات
 * التي ترسم حقلها بنفسها (إعادة التقديم والاستكمال) بالمعرّف نفسه fieldHelpId. field اختياري: نص الحقل نفسه إن خلا العامل منه.
 */
export function FieldHelpText({
  fieldId,
  factor,
  field,
}: {
  fieldId: string;
  factor: RuleFactor | undefined;
  field?: Pick<FieldDefinition, "helpAr">;
}) {
  const help = factorHelpText(factor, field);
  return help ? (
    <p id={fieldHelpId(fieldId)} className="mt-1.5 text-xs leading-5 text-slate-600">
      {help}
    </p>
  ) : null;
}

/** مصدر إجابة معبأة من طلب سابق: يظهر شارة «من طلبك بتاريخ …» تحت الحقل، و«عدّلتها» إن تغيّرت القيمة. */
export type PriorChip = { answeredAt: Date | string; changed?: boolean };
export const priorChipText = (chip: PriorChip) => {
  const date = new Date(chip.answeredAt);
  return Number.isNaN(date.getTime())
    ? "من طلبك السابق"
    : `من طلبك بتاريخ ${formatRiyadhDateTime(date).dateAr}`;
};

/**
 * سؤال واحد من أسئلة المعيار النشط: مدخل بحسب نوع الإجابة (AnswerInput)، ومعه حقل نص «أخرى (حدد)» حين يُختار خيارها،
 * بتسمية الخيار من القاموس وتحقق مضمّن، ويأخذ التركيز عند اختياره. تغيير الاختيار عنها يحذف نصها من النموذج.
 * نص العامل المساعد (helpAr، ج) يظهر تحت الحقل مربوطًا بـ aria-describedby، بلا إخفاء ولا نافذة (نص تحت حقل الدخل).
 */
/** حقل قصير (رقم أو تاريخ بتسمية قصيرة وبلا نص مساعد) يصلح لعمودين على الجوال؛ ما سواه بعرض كامل. */
export const COMPACT_LABEL_MAX = 20;
export function isCompactField(field: FieldDefinition, factor: RuleFactor | undefined): boolean {
  const { type } = uiTypeOf(field, factor);
  return (
    (type === "integer" || type === "money" || type === "percent" || type === "date") &&
    field.label.length + (field.required ? 2 : 0) <= COMPACT_LABEL_MAX &&
    !factorHelpText(factor, field)
  );
}

export function PolicyQuestion({
  field,
  factor,
  form,
  setForm,
  attachment,
  prior,
  invalid,
  span,
}: {
  field: FieldDefinition;
  factor: RuleFactor | undefined;
  form: Record<string, string>;
  setForm: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  attachment?: AttachmentBinding;
  prior?: PriorChip;
  invalid?: boolean;
  /** يوزّع الحقل في شبكة بعمودين: «auto» يشارك الصف إن كان قصيرًا. */ span?: "auto";
}) {
  const [justChoseOther, setJustChoseOther] = useState(false);
  const other = chosenOtherOption(field, factor, form[field.id]);
  const otherKey = otherTextKey(field.id);
  const helpId = factorHelpText(factor, field) ? fieldHelpId(field.id) : undefined;
  const id = `field-${field.id}`;
  const label = `${field.label}${field.required ? " *" : ""}`;
  const group = isGroupControl(field, factor) || uiTypeOf(field, factor).type === "attachment";
  const choose = (value: string) => {
    const nextOther = chosenOtherOption(field, factor, value);
    setJustChoseOther(Boolean(nextOther) && !chosenOtherOption(field, factor, form[field.id]));
    setForm(previous => {
      const next = { ...previous, [field.id]: value };
      if (!nextOther) delete next[otherKey];
      return next;
    });
  };
  const control = (
    <AnswerInput
      field={field}
      factor={factor}
      value={form[field.id] ?? ""}
      onChange={choose}
      id={id}
      ariaLabel={group ? label : undefined}
      describedBy={helpId}
      invalid={invalid}
      attachment={attachment}
    />
  );
  const spanClass =
    span === "auto"
      ? isCompactField(field, factor) && !prior
        ? "col-span-1"
        : "col-span-2 sm:col-span-1"
      : "";
  return (
    <div data-reveal className={`min-w-0 ${spanClass} ${ACTION_BAR_SCROLL_MARGIN}`}>
      {group ? (
        <fieldset className="min-w-0">
          <legend className="text-sm font-bold text-slate-800">{label}</legend>
          {control}
        </fieldset>
      ) : (
        <>
          <label htmlFor={id} className="block text-sm font-bold text-slate-800">
            {label}
          </label>
          {control}
        </>
      )}
      <FieldHelpText fieldId={field.id} factor={factor} field={field} />
      {prior && (
        <p
          data-testid="prior-chip"
          className="mt-1.5 inline-flex rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-bold text-brand-900"
        >
          {priorChipText(prior)}
          {prior.changed ? " · عدّلتها" : ""}
        </p>
      )}
      {other && (
        <OtherSpecifyInput
          field={field}
          option={other}
          value={form[otherKey] ?? ""}
          onChange={value => setForm(previous => ({ ...previous, [otherKey]: value }))}
          focusOnMount={justChoseOther}
        />
      )}
    </div>
  );
}
