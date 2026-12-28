/**
 * درج السؤال: إعدادات سؤال واحد بحسب نوع إجابته، في درج سفلي. القسم إلزامي لسؤال المتقدم، وشرط الإظهار لأسئلة
 * المتقدم السابقة فقط (ShowWhenBuilder). السؤال العادي بلا عامل يُحفظ كما هو. نوع الإجابة المسبق من القاموس ويمكن تغييره لغير
 * المربوط بعامل في خطوة القرار.
 */
import React, { useId, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { HelpTip } from "@/components/HelpTip";
import {
  ShowWhenBuilder,
  type ShowWhenValueState,
} from "@/components/programEditor/ShowWhenBuilder";
import {
  ANSWER_TYPES,
  answerTypeOf,
  parseArabicNumber,
  type AnswerType,
  type Derivation,
  type FieldOption,
  type ProgramField,
} from "@shared/rules/programFields";
import {
  ANSWER_TYPE_HINTS_AR,
  ANSWER_TYPE_LABELS_AR,
  CALENDARS,
  DERIVE_CALENDAR_LABELS_AR,
  ITEM_FIELD_TYPES,
  freshItemFieldId,
  freshOptionId,
  isChoiceType,
  isNumericType,
  modelToShowWhen,
  questionSheetIssues,
  showWhenCandidates,
  showWhenRowIssue,
  showWhenToModel,
} from "@/lib/programEditor";

const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100 disabled:bg-slate-100 disabled:text-slate-600";
const small =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-black text-slate-800";
const checkbox = "flex min-h-11 items-center gap-2 text-sm font-bold text-slate-800";
const STAGE_LABELS_AR: Record<ProgramField["stage"], string> = {
  applicant: "المتقدم يجيب",
  review: "دارس الحالة يتحقق",
  committee: "صاحب القرار يعتمد",
};

/** حقل رقمي بنص محلي: يقبل الأرقام العربية، ويحفظ الرقم الصالح فقط، والفراغ يعني بلا حد. */
function NumberField({
  label,
  help,
  value,
  onChange,
  hint,
}: {
  label: string;
  /** مفتاح بطاقة «؟» للحقل. */ help: string;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  hint?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const parsed = text.trim() === "" ? undefined : parseArabicNumber(text);
  const invalid = text.trim() !== "" && parsed === null;
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-black text-slate-700">
        {label}
        <HelpTip k={help} />
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        dir="ltr"
        value={text}
        aria-invalid={invalid}
        onChange={event => {
          setText(event.target.value);
          const next =
            event.target.value.trim() === "" ? undefined : parseArabicNumber(event.target.value);
          if (next !== null) onChange(next);
        }}
        className={field}
      />
      {invalid && (
        <p role="alert" className="mt-1 text-xs font-bold text-rose-800">
          اكتب رقمًا صالحًا.
        </p>
      )}
      {hint && !invalid && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function OptionsEditor({
  options,
  onChange,
  countable,
  allowOther = true,
  label = "الخيارات",
  help,
}: {
  options: FieldOption[];
  onChange: (next: FieldOption[]) => void;
  countable: boolean;
  allowOther?: boolean;
  label?: string;
  /** مفتاح بطاقة «؟» للقائمة. */ help: string;
}) {
  const set = (index: number, patch: Partial<FieldOption>) =>
    onChange(
      options.map((option, position) => (position === index ? { ...option, ...patch } : option))
    );
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-black text-slate-700">
        {label}
        <HelpTip k={help} />
      </legend>
      {options.map((option, index) => (
        <div key={option.id} className="space-y-1 rounded-xl border border-slate-200 bg-white p-2">
          <div className="flex gap-2">
            <input
              aria-label={`نص الخيار ${index + 1}`}
              value={option.labelAr}
              onChange={event => set(index, { labelAr: event.target.value })}
              className={`${field} mt-0`}
              placeholder="نص الخيار"
            />
            <button
              type="button"
              aria-label={`احذف الخيار ${index + 1}`}
              onClick={() => onChange(options.filter((_, position) => position !== index))}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
          {countable && (
            <label className={checkbox}>
              <input
                type="checkbox"
                checked={option.countable === true}
                onChange={event =>
                  set(index, { countable: event.target.checked ? true : undefined })
                }
                className="h-5 w-5 accent-brand-700"
              />
              يُسأل المتقدم عن عدده
              <HelpTip k="programEditor.optionCountable" />
            </label>
          )}
          {allowOther && (
            <label className={checkbox}>
              <input
                type="checkbox"
                checked={option.isOther === true}
                onChange={event => set(index, { isOther: event.target.checked ? true : undefined })}
                className="h-5 w-5 accent-brand-700"
              />
              خيار «أخرى» يطلب كتابة نص
              <HelpTip k="programEditor.optionOther" />
            </label>
          )}
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...options, { id: freshOptionId(options), labelAr: "" }])}
        className={small}
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف خيارًا
      </button>
    </fieldset>
  );
}

/** نوع جديد: يحفظ هوية السؤال ونصه وقسمه وظهوره، ويُسقط إعدادات النوع السابق. */
export function retypeQuestion(question: ProgramField, type: AnswerType): ProgramField {
  const { id, dictionaryKey, label, stage, required, sectionAr, helpAr, showWhen, kind } = question;
  const base: ProgramField = {
    id,
    dictionaryKey,
    label,
    stage,
    required,
    answerType: type,
    ...(kind ? { kind } : {}),
    ...(sectionAr ? { sectionAr } : {}),
    ...(helpAr ? { helpAr } : {}),
    ...(showWhen ? { showWhen } : {}),
  };
  if (isChoiceType(type)) return { ...base, options: question.options ?? [] };
  if (type === "money") return { ...base, precision: 2 };
  if (type === "repeating") return { ...base, itemFields: [] };
  return base;
}

function ItemFieldsEditor({
  items,
  onChange,
}: {
  items: ProgramField[];
  onChange: (next: ProgramField[]) => void;
}) {
  // htmlFor يُبقي الخانة مرتبطة باسمها، فزر «؟» قبلها داخل <label> كان سيصير هو العنصر المسمّى.
  const id = useId();
  const set = (index: number, patch: Partial<ProgramField>) =>
    onChange(items.map((item, position) => (position === index ? { ...item, ...patch } : item)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-black text-slate-700">
        حقول كل صف
        <HelpTip k="programEditor.itemFields" />
      </legend>
      {items.map((item, index) => {
        const type = answerTypeOf(item);
        return (
          <div key={item.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <label
              htmlFor={`${id}-${index}-label`}
              className="block text-xs font-black text-slate-700"
            >
              اسم الحقل {index + 1}
              <HelpTip k="programEditor.itemFieldName" />
              <input
                id={`${id}-${index}-label`}
                value={item.label}
                onChange={event => set(index, { label: event.target.value })}
                className={field}
              />
            </label>
            <label
              htmlFor={`${id}-${index}-type`}
              className="block text-xs font-black text-slate-700"
            >
              نوع الحقل {index + 1}
              <HelpTip k="programEditor.itemFieldType" />
              <select
                id={`${id}-${index}-type`}
                value={type}
                onChange={event => {
                  const next = event.target.value as AnswerType;
                  set(index, {
                    answerType: next,
                    ...(next === "single_choice"
                      ? { options: item.options ?? [] }
                      : { options: undefined }),
                  });
                }}
                className={field}
              >
                {ITEM_FIELD_TYPES.map(value => (
                  <option key={value} value={value}>
                    {ANSWER_TYPE_LABELS_AR[value]}
                  </option>
                ))}
              </select>
            </label>
            {type === "single_choice" && (
              <OptionsEditor
                options={item.options ?? []}
                onChange={options => set(index, { options })}
                countable={false}
                allowOther={false}
                label={`خيارات الحقل ${index + 1}`}
                help="programEditor.itemFieldOptions"
              />
            )}
            <label className={checkbox}>
              <input
                type="checkbox"
                checked={item.required}
                onChange={event => set(index, { required: event.target.checked })}
                className="h-5 w-5 accent-brand-700"
              />
              الحقل إلزامي في كل صف
              <HelpTip k="programEditor.itemFieldRequired" />
            </label>
            <button
              type="button"
              onClick={() => onChange(items.filter((_, position) => position !== index))}
              className="inline-flex min-h-11 items-center gap-1 text-xs font-black text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              احذف الحقل
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => {
          const id = freshItemFieldId(items);
          onChange([
            ...items,
            {
              id,
              dictionaryKey: id,
              label: "",
              stage: "applicant",
              required: true,
              answerType: "text",
            },
          ]);
        }}
        className={small}
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف حقلًا للصف
      </button>
    </fieldset>
  );
}

export type QuestionSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "add" | "edit";
  question: ProgramField;
  /** موضع السؤال في القائمة (لسؤال جديد: طول القائمة)؛ ما قبله وحده يصلح مرجعًا لشرط الإظهار والاشتقاق. */
  index: number;
  questions: readonly ProgramField[];
  documents: ReadonlyArray<{ id: string; label: string }>;
  /** مربوط بعامل في خطوة القرار: نصه ومرحلته وإلزامه ونوعه من هناك. */
  factorBound?: boolean;
  onSave: (question: ProgramField) => void;
  onRemove?: () => void;
};

export function QuestionSheet({
  open,
  onOpenChange,
  mode,
  question,
  index,
  questions,
  documents,
  factorBound = false,
  onSave,
  onRemove,
}: QuestionSheetProps) {
  const id = useId();
  const [draft, setDraft] = useState<ProgramField>(() => structuredClone(question));
  const [showWhen, setShowWhen] = useState<ShowWhenValueState>(() =>
    showWhenToModel(question.showWhen)
  );
  const [attempted, setAttempted] = useState(false);
  const type = answerTypeOf(draft);
  const set = (patch: Partial<ProgramField>) => setDraft(current => ({ ...current, ...patch }));
  const candidates = useMemo(() => showWhenCandidates(questions, index), [questions, index]);
  const typeOf = (fieldId: string) => {
    const found = candidates.find(candidate => candidate.id === fieldId);
    return found ? answerTypeOf(found) : null;
  };
  const sections = useMemo(
    () => Array.from(new Set(questions.map(item => (item.sectionAr ?? "").trim()).filter(Boolean))),
    [questions]
  );
  const earlier = questions.slice(0, index);
  const showWhenIssues =
    showWhen && showWhen !== "complex"
      ? showWhen.rows
          .map(row => showWhenRowIssue(row, typeOf))
          .filter((issue): issue is string => issue !== null)
      : [];
  const issues = [
    ...questionSheetIssues({ ...draft, stage: draft.stage }, { documents }),
    ...showWhenIssues,
  ];
  const derive = draft.derive as (Derivation & { reference?: unknown }) | undefined;

  const submit = () => {
    setAttempted(true);
    if (issues.length) return;
    const { showWhen: _old, ...rest } = draft;
    const built =
      showWhen === "complex"
        ? draft.showWhen
        : showWhen
          ? modelToShowWhen(showWhen, typeOf)
          : undefined;
    const applicant = draft.stage === "applicant";
    const saved: ProgramField = {
      ...rest,
      answerType: type,
      sectionAr: applicant ? draft.sectionAr?.trim() || undefined : undefined,
      showWhen: applicant ? built : undefined,
    };
    onSave(
      Object.fromEntries(
        Object.entries(saved).filter(([, value]) => value !== undefined)
      ) as unknown as ProgramField
    );
    onOpenChange(false);
  };

  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "add" ? "سؤال جديد" : "تعديل السؤال"}
      description="اختر ما يراه المتقدم وكيف يجيب. لا يؤثر السؤال في النقاط إلا إذا ربطته بعامل في خطوة القرار."
    >
      <div className="space-y-4">
        {factorBound && (
          <p className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-950">
            هذا السؤال مربوط بعامل في خطوة القرار؛ نصه ومن يجيب عنه وإلزامه تُعدَّل من هناك.
          </p>
        )}
        <div>
          <label htmlFor={`${id}-label`} className="block text-xs font-black text-slate-700">
            نص السؤال
            <HelpTip k="programEditor.questionLabel" />
          </label>
          <input
            id={`${id}-label`}
            value={draft.label}
            disabled={factorBound}
            aria-invalid={attempted && !draft.label.trim()}
            onChange={event => set({ label: event.target.value })}
            className={field}
          />
        </div>
        <div>
          <label htmlFor={`${id}-type`} className="block text-xs font-black text-slate-700">
            نوع الإجابة
            <HelpTip k="programEditor.answerType" />
          </label>
          <select
            id={`${id}-type`}
            value={type}
            disabled={factorBound}
            onChange={event =>
              setDraft(current => retypeQuestion(current, event.target.value as AnswerType))
            }
            className={field}
          >
            {ANSWER_TYPES.map(value => (
              <option key={value} value={value}>
                {ANSWER_TYPE_LABELS_AR[value]}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">{ANSWER_TYPE_HINTS_AR[type]}</p>
        </div>
        <div>
          <label htmlFor={`${id}-stage`} className="block text-xs font-black text-slate-700">
            من يتعامل مع الإجابة؟
            <HelpTip k="programEditor.stage" />
          </label>
          <select
            id={`${id}-stage`}
            value={draft.stage}
            disabled={factorBound}
            onChange={event => set({ stage: event.target.value as ProgramField["stage"] })}
            className={field}
          >
            {(Object.keys(STAGE_LABELS_AR) as Array<ProgramField["stage"]>).map(stage => (
              <option key={stage} value={stage}>
                {STAGE_LABELS_AR[stage]}
              </option>
            ))}
          </select>
        </div>
        {draft.stage === "applicant" && (
          <div>
            <label htmlFor={`${id}-section`} className="block text-xs font-black text-slate-700">
              القسم الذي يظهر فيه السؤال
              <HelpTip k="programEditor.section" />
            </label>
            <input
              id={`${id}-section`}
              list={`${id}-sections`}
              value={draft.sectionAr ?? ""}
              aria-invalid={attempted && !(draft.sectionAr ?? "").trim()}
              onChange={event => set({ sectionAr: event.target.value })}
              className={field}
              placeholder="مثال: بيانات الأسرة"
            />
            <datalist id={`${id}-sections`}>
              {sections.map(section => (
                <option key={section} value={section} />
              ))}
            </datalist>
            <p className="mt-1 text-xs text-slate-500">
              تُقسَّم صفحة التقديم إلى خطوات بحسب الأقسام، فيبقى كل قسم قصيرًا على الجوال.
            </p>
          </div>
        )}
        <div>
          <label htmlFor={`${id}-help`} className="block text-xs font-black text-slate-700">
            نص مساعد تحت السؤال (اختياري)
            <HelpTip k="programEditor.helpText" />
          </label>
          <textarea
            id={`${id}-help`}
            value={draft.helpAr ?? ""}
            onChange={event => set({ helpAr: event.target.value || undefined })}
            className={`${field} min-h-20 py-2`}
          />
        </div>
        {!factorBound && draft.stage === "applicant" && type !== "derived" && (
          <label className={checkbox}>
            <input
              type="checkbox"
              checked={draft.required}
              onChange={event => set({ required: event.target.checked })}
              className="h-5 w-5 accent-brand-700"
            />
            إجابة هذا السؤال إلزامية
            <HelpTip k="programEditor.required" />
          </label>
        )}

        {type === "text" && (
          <NumberField
            label="أقصى عدد أحرف (اختياري)"
            help="programEditor.maxLength"
            value={draft.maxLength}
            onChange={maxLength => set({ maxLength })}
          />
        )}
        {isNumericType(type) && (
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label="أقل قيمة (اختياري)"
              help="programEditor.min"
              value={draft.min}
              onChange={min => set({ min })}
            />
            <NumberField
              label="أعلى قيمة (اختياري)"
              help="programEditor.max"
              value={draft.max}
              onChange={max => set({ max })}
            />
          </div>
        )}
        {(type === "money" || type === "percent") && (
          <NumberField
            label="عدد المنازل العشرية"
            help="programEditor.precision"
            value={draft.precision}
            onChange={precision => set({ precision })}
            hint="من 0 إلى 6."
          />
        )}
        {isChoiceType(type) && (
          <OptionsEditor
            options={draft.options ?? []}
            onChange={options => set({ options })}
            countable={type === "multi_choice"}
            help="programEditor.options"
          />
        )}
        {type === "repeating" && (
          <>
            <ItemFieldsEditor
              items={draft.itemFields ?? []}
              onChange={itemFields => set({ itemFields })}
            />
            <NumberField
              label="أقصى عدد للصفوف"
              help="programEditor.maxItems"
              value={draft.maxItems}
              onChange={maxItems => set({ maxItems })}
              hint="من 1 إلى 20."
            />
          </>
        )}
        {type === "attachment" && (
          <div>
            <label htmlFor={`${id}-document`} className="block text-xs font-black text-slate-700">
              نوع المستند المطلوب
              <HelpTip k="programEditor.documentType" />
            </label>
            <select
              id={`${id}-document`}
              value={draft.documentType ?? ""}
              aria-invalid={attempted && !draft.documentType}
              onChange={event => set({ documentType: event.target.value || undefined })}
              className={field}
            >
              <option value="">اختر نوع المستند</option>
              {documents.map(document => (
                <option key={document.id} value={document.id}>
                  {document.label}
                </option>
              ))}
            </select>
            {!documents.length && (
              <p className="mt-1 text-xs text-amber-900">
                لا مستندات بعد: أضفها في خطوة «المستندات والمراحل» ثم عد إلى هذا السؤال.
              </p>
            )}
          </div>
        )}
        {type === "derived" && (
          <fieldset className="space-y-3">
            <legend className="text-xs font-black text-slate-700">
              طريقة الحساب
              <HelpTip k="programEditor.derive" />
            </legend>
            <select
              aria-label="طريقة الحساب"
              value={derive?.op ?? ""}
              onChange={event => {
                const op = event.target.value;
                setDraft(current => {
                  const { derive: _d, ...rest } = current;
                  return op === "items_count"
                    ? { ...rest, derive: { op: "items_count", fromField: "" } }
                    : op === "age_completed_years"
                      ? {
                          ...rest,
                          derive: {
                            op: "age_completed_years",
                            fromField: "",
                            calendar: "undecided",
                            referenceDate: null,
                          },
                        }
                      : rest;
                });
              }}
              className={field}
            >
              <option value="">اختر طريقة الحساب</option>
              <option value="items_count">عدد الصفوف أو الخيارات المحددة</option>
              <option value="age_completed_years">العمر بالسنوات الكاملة من تاريخ</option>
            </select>
            {derive && (
              <select
                aria-label="السؤال الذي تُحسب منه القيمة"
                value={derive.fromField}
                onChange={event =>
                  set({ derive: { ...derive, fromField: event.target.value } as Derivation })
                }
                className={field}
              >
                <option value="">اختر السؤال</option>
                {earlier
                  .filter(item =>
                    derive.op === "items_count"
                      ? ["repeating", "multi_choice"].includes(answerTypeOf(item))
                      : answerTypeOf(item) === "date"
                  )
                  .map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
              </select>
            )}
            {derive?.op === "age_completed_years" && (
              <>
                <label
                  htmlFor={`${id}-calendar`}
                  className="block text-xs font-black text-slate-700"
                >
                  التقويم
                  <HelpTip k="programEditor.deriveCalendar" />
                  <select
                    id={`${id}-calendar`}
                    value={derive.calendar}
                    onChange={event =>
                      set({ derive: { ...derive, calendar: event.target.value } as Derivation })
                    }
                    className={field}
                  >
                    {CALENDARS.map(calendar => (
                      <option key={calendar} value={calendar}>
                        {DERIVE_CALENDAR_LABELS_AR[calendar]}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  htmlFor={`${id}-reference`}
                  className="block text-xs font-black text-slate-700"
                >
                  تاريخ الاحتساب (اختياري)
                  <HelpTip k="programEditor.deriveReferenceDate" />
                  <input
                    id={`${id}-reference`}
                    type="date"
                    dir="ltr"
                    value={derive.referenceDate ?? ""}
                    onChange={event =>
                      set({
                        derive: {
                          ...derive,
                          referenceDate: event.target.value || null,
                        } as Derivation,
                      })
                    }
                    className={field}
                  />
                </label>
                <p className="text-xs leading-5 text-slate-600">
                  يُحسب العمر وقت التقييم بالتقويم المعلن هنا؛ لا يُفترض تقويم ولا تاريخ.
                </p>
              </>
            )}
          </fieldset>
        )}

        {draft.stage === "applicant" && (
          <div>
            <p className="text-xs font-black text-slate-700">
              متى يظهر السؤال؟
              <HelpTip k="programEditor.showWhen" />
            </p>
            <div className="mt-1">
              <ShowWhenBuilder value={showWhen} candidates={candidates} onChange={setShowWhen} />
            </div>
          </div>
        )}

        {attempted && issues.length > 0 && (
          <ul
            role="alert"
            className="list-disc space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 pr-6 text-xs font-bold leading-5 text-rose-900"
          >
            {issues.map(issue => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}
        <div className="grid gap-2">
          <button
            type="button"
            onClick={submit}
            className="min-h-11 rounded-xl bg-brand-900 px-4 text-sm font-black text-white"
          >
            احفظ السؤال
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="min-h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold"
          >
            إلغاء
          </button>
          {mode === "edit" && onRemove && !factorBound && (
            <button
              type="button"
              onClick={() => {
                onRemove();
                onOpenChange(false);
              }}
              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-xl px-4 text-sm font-black text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              احذف السؤال
            </button>
          )}
        </div>
      </div>
    </ActionSheet>
  );
}
