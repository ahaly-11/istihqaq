/**
 * منشئ شرط الإظهار: السؤال يظهر عندما تتحقق إجابات أسئلة المتقدم السابقة له فقط. صفوف بسيطة (سؤال ثم علاقة ثم قيمة) تجمعها
 * «كل» أو «أي»؛ وشرط مركب محفوظ بغير هذا الشكل يبقى كما هو ولا يُعاد كتابته. مكوّن متحكَّم به بلا خادم.
 */
import React, { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { HelpTip } from "@/components/HelpTip";
import { answerTypeOf, type ProgramField } from "@shared/rules/programFields";
import {
  isChoiceType,
  showWhenRowIssue,
  SHOW_WHEN_OP_LABELS_AR,
  type ShowWhenModel,
  type ShowWhenOp,
  type ShowWhenRow,
} from "@/lib/programEditor";

const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const small =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-black text-slate-800";

export type ShowWhenValueState = ShowWhenModel | "complex" | null;

export function ShowWhenBuilder({
  value,
  candidates,
  onChange,
}: {
  value: ShowWhenValueState;
  candidates: readonly ProgramField[];
  onChange: (next: ShowWhenValueState) => void;
}) {
  const id = useId();
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate] as const));
  const typeOf = (fieldId: string) => {
    const candidate = byId.get(fieldId);
    return candidate ? answerTypeOf(candidate) : null;
  };
  const emptyRow = (): ShowWhenRow => ({
    field: candidates[0]?.id ?? "",
    op: "equals",
    value: "",
    values: [],
  });

  if (value === "complex") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
        <p>شرط الإظهار المحفوظ مركب، ويبقى كما هو عند الحفظ.</p>
        <button type="button" onClick={() => onChange(null)} className={`${small} mt-2`}>
          احذف شرط الإظهار
        </button>
      </div>
    );
  }
  if (!candidates.length) {
    return (
      <p className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">
        لا يوجد سؤال سابق للمتقدم يمكن أن يعتمد عليه الظهور. أضف السؤال الذي يحدد الظهور قبل هذا
        السؤال.
      </p>
    );
  }
  if (!value) {
    return (
      <button
        type="button"
        onClick={() => onChange({ join: "all", rows: [emptyRow()] })}
        className={small}
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف شرط ظهور
      </button>
    );
  }
  const setRow = (index: number, patch: Partial<ShowWhenRow>) =>
    onChange({
      ...value,
      rows: value.rows.map((row, position) => (position === index ? { ...row, ...patch } : row)),
    });
  const dropRow = (index: number) => {
    const rows = value.rows.filter((_, position) => position !== index);
    onChange(rows.length ? { ...value, rows } : null);
  };
  return (
    <div
      data-testid="show-when-builder"
      className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/60 p-3"
    >
      <p className="text-xs leading-5 text-slate-700">
        يظهر هذا السؤال للمتقدم عندما تتحقق إجابات الأسئلة السابقة. ما لم يظهر لا يُطلب ولا يُحسب.
      </p>
      {/* htmlFor يُبقي القائمة مرتبطة باسمها، فزر «؟» قبلها داخل التسمية كان سيصير هو العنصر المسمّى. */}
      {value.rows.length > 1 && (
        <label htmlFor={`${id}-join`} className="block text-xs font-black text-slate-700">
          يظهر عندما يتحقق
          <HelpTip k="programEditor.showWhenJoin" />
          <select
            id={`${id}-join`}
            aria-label="طريقة جمع الشروط"
            value={value.join}
            onChange={event => onChange({ ...value, join: event.target.value as "all" | "any" })}
            className={field}
          >
            <option value="all">كل الشروط</option>
            <option value="any">أي شرط منها</option>
          </select>
        </label>
      )}
      {value.rows.map((row, index) => {
        const candidate = byId.get(row.field);
        const type = candidate ? answerTypeOf(candidate) : null;
        const choices = candidate && type && isChoiceType(type) ? (candidate.options ?? []) : null;
        const issue = showWhenRowIssue(row, typeOf);
        const rowId = `${id}-${index}`;
        return (
          <div key={index} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <label htmlFor={`${rowId}-field`} className="block text-xs font-black text-slate-700">
              السؤال السابق
              <HelpTip k="programEditor.showWhenField" />
            </label>
            <select
              id={`${rowId}-field`}
              value={row.field}
              aria-invalid={Boolean(issue)}
              onChange={event =>
                setRow(index, { field: event.target.value, value: "", values: [] })
              }
              className={field}
            >
              {!byId.has(row.field) && <option value={row.field}>سؤال غير متاح (اختر غيره)</option>}
              {candidates.map(candidate => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.label || "سؤال بلا نص"}
                </option>
              ))}
            </select>
            <label htmlFor={`${rowId}-op`} className="block text-xs font-black text-slate-700">
              العلاقة
              <HelpTip k="programEditor.showWhenOp" />
            </label>
            <select
              id={`${rowId}-op`}
              value={row.op}
              onChange={event =>
                setRow(index, { op: event.target.value as ShowWhenOp, value: "", values: [] })
              }
              className={field}
            >
              {(["equals", "not_equals", ...(choices ? ["in"] : [])] as ShowWhenOp[]).map(op => (
                <option key={op} value={op}>
                  {SHOW_WHEN_OP_LABELS_AR[op]}
                </option>
              ))}
            </select>
            {row.op === "in" && choices ? (
              <fieldset>
                <legend className="text-xs font-black text-slate-700">
                  القيم
                  <HelpTip k="programEditor.showWhenValues" />
                </legend>
                <div className="mt-1 grid gap-1">
                  {choices.map(option => (
                    <label
                      key={option.id}
                      data-help="none"
                      className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={row.values.includes(option.id)}
                        onChange={event =>
                          setRow(index, {
                            values: event.target.checked
                              ? [...row.values, option.id]
                              : row.values.filter(item => item !== option.id),
                          })
                        }
                        className="h-5 w-5 accent-brand-700"
                      />
                      {option.labelAr}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : choices ? (
              <>
                <label
                  htmlFor={`${rowId}-value`}
                  className="block text-xs font-black text-slate-700"
                >
                  القيمة
                  <HelpTip k="programEditor.showWhenValue" />
                </label>
                <select
                  id={`${rowId}-value`}
                  value={row.value}
                  aria-invalid={Boolean(issue)}
                  onChange={event => setRow(index, { value: event.target.value })}
                  className={field}
                >
                  <option value="">اختر القيمة</option>
                  {choices.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.labelAr}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label
                  htmlFor={`${rowId}-value`}
                  className="block text-xs font-black text-slate-700"
                >
                  القيمة
                  <HelpTip k="programEditor.showWhenValue" />
                </label>
                <input
                  id={`${rowId}-value`}
                  value={row.value}
                  aria-invalid={Boolean(issue)}
                  type={type === "date" ? "date" : "text"}
                  inputMode={
                    type === "integer" || type === "money" || type === "percent"
                      ? "decimal"
                      : undefined
                  }
                  dir={type === "text" ? undefined : "ltr"}
                  onChange={event => setRow(index, { value: event.target.value })}
                  className={field}
                />
              </>
            )}
            {issue && (
              <p role="alert" className="text-xs font-bold text-rose-800">
                {issue}
              </p>
            )}
            <button
              type="button"
              onClick={() => dropRow(index)}
              className="inline-flex min-h-11 items-center gap-1 text-xs font-black text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              احذف هذا الشرط
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => onChange({ ...value, rows: [...value.rows, emptyRow()] })}
        className={small}
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف شرطًا آخر
      </button>
    </div>
  );
}
