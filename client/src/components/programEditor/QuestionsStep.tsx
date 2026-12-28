/**
 * خطوة الأسئلة: قائمة أسئلة البرنامج صفوفًا من سطر واحد، كل صف يفتح درج إعداداته (QuestionSheet). الإضافة من القاموس بنوع إجابة
 * مسبق. السؤال بلا عامل في خطوة القرار «سؤال عادي»: يُحفظ في نموذج الحقول ويسأله المتقدم ولا يدخل النقاط.
 * الأسئلة المربوطة بعوامل القرار تظهر هنا أيضًا، ويُعدَّل نصها ومرحلتها من خطوة القرار.
 */
import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, Plus } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { QuestionSheet } from "@/components/programEditor/QuestionSheet";
import { answerTypeOf, type ProgramField } from "@shared/rules/programFields";
import {
  ANSWER_TYPE_LABELS_AR,
  describeShowWhen,
  moveItem,
  newQuestionFromDictionary,
  presetAnswerType,
  questionSchemaIssues,
  sectionWarnings,
  type DictionaryRow,
} from "@/lib/programEditor";

/** ما يعرفه المحرر عن عامل في خطوة القرار مربوط بسؤال (يملك نصه ومرحلته وإلزامه). */
export type FactorBinding = {
  label: string;
  stage: ProgramField["stage"];
  required: boolean;
  kind: "numeric_band" | "select";
};

type Editing = {
  key: string;
  mode: "add" | "edit";
  question: ProgramField;
  index: number;
  virtual: boolean;
};

export function QuestionsStep({
  questions,
  onChange,
  dictionary,
  documents,
  factorBound,
}: {
  questions: ProgramField[];
  onChange: (next: ProgramField[]) => void;
  /** undefined = لم يصل القاموس بعد. */
  dictionary: readonly DictionaryRow[] | undefined;
  documents: ReadonlyArray<{ id: string; label: string }>;
  factorBound: ReadonlyMap<string, FactorBinding>;
}) {
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const dictionaryByKey = useMemo(
    () => new Map((dictionary ?? []).map(row => [row.key, row] as const)),
    [dictionary]
  );
  const present = new Set(questions.map(question => question.id));
  /** عوامل في القرار بلا سؤال في النموذج: تُعرض صفوفًا ويُنشأ سؤالها عند فتحها. */
  const virtual = Array.from(factorBound.entries()).filter(([id]) => !present.has(id));
  const schemaIssues = useMemo(() => questionSchemaIssues(questions), [questions]);
  const warnings = useMemo(() => sectionWarnings(questions), [questions]);
  const labelOf = (fieldId: string) =>
    questions.find(question => question.id === fieldId)?.label || "سؤال";
  const optionLabel = (fieldId: string, value: string) =>
    questions
      .find(question => question.id === fieldId)
      ?.options?.find(option => option.id === value)?.labelAr ?? value;

  const virtualQuestion = (id: string, binding: FactorBinding): ProgramField => {
    const row = dictionaryByKey.get(id);
    const answerType = row
      ? presetAnswerType(row)
      : binding.kind === "select"
        ? "single_choice"
        : "integer";
    return {
      id,
      dictionaryKey: id,
      label: binding.label,
      stage: binding.stage,
      required: binding.required,
      kind: binding.kind,
      answerType,
    };
  };
  const bindingOf = (id: string) => factorBound.get(id);
  const open = (question: ProgramField, index: number, isVirtual = false) =>
    setEditing({
      key: `${question.id}-${Date.now()}`,
      mode: "edit",
      question,
      index,
      virtual: isVirtual,
    });
  const save = (saved: ProgramField) => {
    if (!editing) return;
    if (editing.mode === "add" || editing.virtual) onChange([...questions, saved]);
    else
      onChange(
        questions.map((question, position) => (position === editing.index ? saved : question))
      );
  };

  return (
    <div data-testid="questions-step" className="space-y-3">
      <p className="text-xs leading-5 text-slate-600">
        السؤال بلا عامل في «القرار» يُسأل ويُحفظ ولا يدخل النقاط.
      </p>
      <button
        type="button"
        onClick={() => setPicking(true)}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-white px-4 text-sm font-black text-sky-900"
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف سؤالًا من القاموس
      </button>
      {questions.length + virtual.length === 0 ? (
        <p className="rounded-xl bg-slate-50 p-4 text-center text-sm leading-6 text-slate-600">
          لا أسئلة بعد. أضف أول سؤال من القاموس لتحدد ما يجيب عنه المتقدم.
        </p>
      ) : (
        <ul aria-label="أسئلة البرنامج" className="space-y-2">
          {questions.map((question, index) => {
            const type = answerTypeOf(question);
            const binding = bindingOf(question.id);
            const invalid = schemaIssues.some(
              issue => issue.fieldId === question.id && issue.blocking
            );
            const noSection =
              question.stage === "applicant" &&
              type !== "derived" &&
              !(question.sectionAr ?? "").trim();
            const label = binding?.label ?? question.label;
            return (
              <li
                key={question.id}
                className="flex items-stretch gap-1 rounded-xl border border-slate-200 bg-white"
              >
                <button
                  type="button"
                  onClick={() => open(question, index)}
                  aria-invalid={invalid || undefined}
                  aria-label={`سؤال ${index + 1}: ${label || "بلا نص"}`}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2 text-right"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-black text-slate-900">
                      {label || "سؤال بلا نص"}
                    </span>
                    <span className="block truncate text-xs text-slate-600">
                      {ANSWER_TYPE_LABELS_AR[type]}
                      {question.stage === "applicant"
                        ? question.sectionAr
                          ? ` · ${question.sectionAr}`
                          : ""
                        : " · داخلي"}
                      {question.required && question.stage === "applicant" ? " · إلزامي" : ""}
                      {binding ? " · مربوط بعامل" : ""}
                      {question.showWhen
                        ? ` · ${describeShowWhen(question.showWhen, labelOf, optionLabel)}`
                        : ""}
                    </span>
                    {noSection && (
                      <span className="block text-xs font-bold text-amber-900">بلا قسم</span>
                    )}
                  </span>
                  <ChevronLeft className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
                </button>
                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    aria-label={`حرّك «${label || "السؤال"}» لأعلى`}
                    disabled={index === 0}
                    onClick={() => onChange(moveItem(questions, index, -1))}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center text-slate-700 disabled:opacity-30"
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`حرّك «${label || "السؤال"}» لأسفل`}
                    disabled={index === questions.length - 1}
                    onClick={() => onChange(moveItem(questions, index, 1))}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center text-slate-700 disabled:opacity-30"
                  >
                    <ArrowDown className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </li>
            );
          })}
          {virtual.map(([id, binding]) => (
            <li key={id} className="rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => open(virtualQuestion(id, binding), questions.length, true)}
                aria-label={`سؤال مربوط بعامل: ${binding.label}`}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-right"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-black text-slate-900">
                    {binding.label}
                  </span>
                  <span className="block truncate text-xs text-slate-600">
                    مربوط بعامل في القرار · اضبط قسمه وظهوره
                  </span>
                </span>
                <ChevronLeft className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {schemaIssues.filter(issue => issue.blocking).length > 0 && (
        <ul
          role="alert"
          className="list-disc space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 pr-6 text-xs font-bold leading-5 text-rose-900"
        >
          {schemaIssues
            .filter(issue => issue.blocking)
            .map((issue, position) => (
              <li key={`${issue.fieldId}-${issue.code}-${position}`}>
                {labelOf(issue.fieldId)}: {issue.messageAr}
              </li>
            ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <details className="rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs text-amber-950">
          <summary className="flex min-h-11 cursor-pointer items-center font-black">
            تنبيهات الأقسام (
            <span dir="ltr" className="tabular-nums">
              {warnings.length}
            </span>
            )
          </summary>
          <ul role="note" className="list-disc space-y-1 pb-3 pr-4 leading-5">
            {warnings.map(warning => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      )}

      <ActionSheet
        open={picking}
        onOpenChange={setPicking}
        title="أضف سؤالًا من القاموس"
        description="اختر المفهوم الذي يُسأل عنه؛ يأتي نوع إجابته من القاموس ويمكنك تغييره بعد ذلك."
      >
        {dictionary === undefined ? (
          <p role="status" className="text-sm text-slate-600">
            يجري تحميل القاموس…
          </p>
        ) : (
          (() => {
            const available = dictionary.filter(
              row => !present.has(row.key) && !factorBound.has(row.key)
            );
            if (!available.length)
              return (
                <p className="rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-600">
                  {dictionary.length
                    ? "كل مفاهيم القاموس مضافة في هذا البرنامج."
                    : "القاموس فارغ. أضف مفاهيم في صفحة القاموس أولًا."}
                </p>
              );
            return (
              <ul className="space-y-2">
                {available.map(row => (
                  <li key={row.key}>
                    <button
                      type="button"
                      onClick={() => {
                        setPicking(false);
                        setEditing({
                          key: `${row.key}-${Date.now()}`,
                          mode: "add",
                          question: newQuestionFromDictionary(row),
                          index: questions.length,
                          virtual: false,
                        });
                      }}
                      className="flex min-h-11 w-full flex-col items-start rounded-xl border border-slate-200 bg-white px-3 py-2 text-right"
                    >
                      <span className="text-sm font-black text-slate-900">{row.name}</span>
                      <span className="text-xs text-slate-600">
                        {ANSWER_TYPE_LABELS_AR[presetAnswerType(row)]}
                        {row.unitLabel ? ` · ${row.unitLabel}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            );
          })()
        )}
      </ActionSheet>

      {editing && (
        <QuestionSheet
          key={editing.key}
          open
          onOpenChange={next => {
            if (!next) setEditing(null);
          }}
          mode={editing.mode}
          question={editing.question}
          index={editing.index}
          questions={questions}
          documents={documents}
          factorBound={factorBound.has(editing.question.id)}
          onSave={save}
          onRemove={
            editing.mode === "edit" && !editing.virtual
              ? () => onChange(questions.filter((_, position) => position !== editing.index))
              : undefined
          }
        />
      )}
    </div>
  );
}
