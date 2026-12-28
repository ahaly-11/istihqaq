/**
 * منتقي القوالب: خمس بطاقات في عمود واحد وبطاقة «مسودة فارغة». القالب القابل للإنشاء يجمع مدخله كله قبل الإنشاء (كل قيمة يمنع
 * غيابها حفظ المسودة تُطلب هنا، ولا قيمة مخترعة)، ثم criteria.createFromTemplate بمفتاح منع تكرار. القالب 3 معطّل بسببه: بطاقته aria-disabled
 * تقبل التركيز وتعرض السبب ولا تستدعي الخادم أبدًا. لا حد نقاط ولا مبلغ مكتوب في الواجهة.
 */
import React, { useId, useMemo, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { HelpTip } from "@/components/HelpTip";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey } from "@/lib/support";
import {
  PROGRAM_TEMPLATES,
  buildTemplateDraft,
  type TemplateId,
  type TemplateParams,
} from "@shared/programTemplates";
import {
  BENEFIT_PERIOD_LABELS_AR,
  BENEFIT_RULE_TYPE_LABELS_AR,
  ITEM_TYPE_LABELS_AR,
} from "@shared/presentationLabels";
import { BENEFIT_PERIODS } from "@shared/workflow/benefitRules";
import { ITEM_TYPES } from "@shared/workflow/household";
import { parseArabicNumber } from "@shared/rules/programFields";
import {
  ANSWER_TYPE_LABELS_AR,
  optionsOfRaw,
  presetAnswerType,
  type DictionaryRow,
} from "@/lib/programEditor";

const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const small =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-black text-slate-800";
const BENEFIT_CHOICES = ["fixed", "committee_amount_within_cap", "caseworker_proposal"] as const;

export type StartChoice = "blank" | TemplateId;

export type BandForm = { label: string; from: string; to: string; answer: string; points: string };
export type TemplateForm = {
  threshold: string;
  conceptKey: string;
  bands: BandForm[];
  benefitType: (typeof BENEFIT_CHOICES)[number] | "";
  fixedAmount: string;
  capAmount: string;
  period: "" | (typeof BENEFIT_PERIODS)[number];
  conditions: string[];
  itemTypes: string[];
};
export const emptyBand = (): BandForm => ({ label: "", from: "", to: "", answer: "", points: "" });
export const emptyTemplateForm = (): TemplateForm => ({
  threshold: "",
  conceptKey: "",
  bands: [emptyBand()],
  benefitType: "",
  fixedAmount: "",
  capAmount: "",
  period: "",
  conditions: [],
  itemTypes: [],
});

const number = (raw: string): number | undefined => {
  if (raw.trim() === "") return undefined;
  const value = parseArabicNumber(raw);
  return value === null ? undefined : value;
};
const SCORABLE = ["integer", "money", "percent", "single_choice"] as const;
export const isScorableConcept = (row: DictionaryRow) =>
  (SCORABLE as readonly string[]).includes(presetAnswerType(row));

/** شكل قيمة العامل من نوع إجابة مفهومه (المالي بدقة منزلتين حتى لا تقع كسور الشرائح في فجوة). */
function valueSchemaFor(type: ReturnType<typeof presetAnswerType>) {
  if (type === "money") return { min: 0, precision: 2, unit: "SAR" as const };
  if (type === "percent") return { min: 0, max: 100, precision: 2 };
  if (type === "integer") return { min: 0, precision: 0 };
  return undefined;
}

/** مدخل createFromTemplate من النموذج. فارغ حيث يغيب ما لم يُكتب، فيرفضه buildTemplateDraft بسبب عربي (لا قيمة مخترعة). */
export function templateParamsFromForm(
  templateId: TemplateId,
  form: TemplateForm,
  dictionary: readonly DictionaryRow[]
): TemplateParams {
  const benefit = form.benefitType
    ? {
        type: form.benefitType,
        ...(number(form.fixedAmount) !== undefined && form.benefitType === "fixed"
          ? { fixedAmount: number(form.fixedAmount) }
          : {}),
        ...(number(form.capAmount) !== undefined ? { capAmount: number(form.capAmount) } : {}),
        ...(form.period ? { period: form.period } : {}),
      }
    : undefined;
  const params: TemplateParams = { ...(benefit ? { benefit } : {}) };
  if (templateId === 1) {
    const threshold = number(form.threshold);
    if (threshold !== undefined) params.threshold = threshold;
    const concept = dictionary.find(row => row.key === form.conceptKey);
    if (concept) {
      const type = presetAnswerType(concept);
      const select = type === "single_choice";
      const options = optionsOfRaw(concept.options);
      const bands = form.bands
        .filter(band => band.points.trim() !== "" || band.label.trim() !== "" || band.answer !== "")
        .map((band, index) => {
          const label = select
            ? (options.find(option => option.id === band.answer)?.labelAr ?? band.label)
            : band.label;
          return {
            id: `${concept.key}-band-${index + 1}`,
            label: label.trim() || "شريحة",
            sourceText: label.trim() || "شريحة",
            ...(select
              ? { equals: band.answer || undefined }
              : { min: number(band.from), max: number(band.to) }),
            points: number(band.points) ?? Number.NaN,
          };
        });
      const valueSchema = valueSchemaFor(type);
      params.factors = [
        {
          id: concept.key,
          label: concept.name,
          dictionaryKey: concept.key,
          kind: select ? "select" : "numeric_band",
          ...(valueSchema ? { valueSchema } : {}),
          bands,
        },
      ] as NonNullable<TemplateParams["factors"]>;
    }
  }
  if (templateId === 2 || templateId === 5) {
    const conditions = form.conditions
      .map(label => label.trim())
      .filter(Boolean)
      .map(label => ({ label }));
    if (conditions.length) params.conditions = conditions;
  }
  if (templateId === 4) params.itemTypes = [...form.itemTypes];
  return params;
}

/**
 * سبب عدم اكتمال المدخل بعربية، أو null إن اكتمل. الترتيب كترتيب الشاشة: قاعدة القالب (الحد والعامل) ثم الشرائح ثم المنفعة، فتظهر أول ناقصة
 * أولًا. رسائل القاعدة والمنفعة من buildTemplateDraft نفسها (مصدر واحد مع الخادم).
 */
export function templateFormIssue(
  templateId: TemplateId,
  form: TemplateForm,
  dictionary: readonly DictionaryRow[]
): string | null {
  const params = templateParamsFromForm(templateId, form, dictionary);
  if (templateId === 1 && params.factors?.length) {
    const bands = params.factors[0].bands;
    if (!bands.length) return "أضف شريحة واحدة على الأقل بنقاطها.";
    if (bands.some(band => !Number.isFinite(band.points))) return "اكتب نقاط كل شريحة رقمًا.";
    if (bands.some(band => band.min === undefined && band.equals === undefined))
      return "اكتب بداية كل شريحة رقمية أو اختر إجابة كل شريحة اختيار.";
  }
  // المنفعة مفترضة مؤقتًا (اقتراح الدارس لا يحتاج مبلغًا) ليظهر أولًا ما ينقص القاعدة نفسها.
  const probe = buildTemplateDraft(templateId, {
    ...params,
    benefit: params.benefit ?? { type: "caseworker_proposal" },
  });
  if (!probe.ok) return probe.reasonAr;
  const built = buildTemplateDraft(templateId, params);
  return built.ok ? null : built.reasonAr;
}

function TemplateFields({
  templateId,
  form,
  onChange,
  dictionary,
}: {
  templateId: TemplateId;
  form: TemplateForm;
  onChange: (patch: Partial<TemplateForm>) => void;
  dictionary: readonly DictionaryRow[];
}) {
  // htmlFor يُبقي كل خانة مرتبطة باسمها، فزر «؟» قبلها داخل التسمية كان سيصير هو العنصر المسمّى.
  const id = useId();
  const concepts = dictionary.filter(isScorableConcept);
  const concept = dictionary.find(row => row.key === form.conceptKey);
  const type = concept ? presetAnswerType(concept) : null;
  const options = concept ? optionsOfRaw(concept.options) : [];
  const setBand = (index: number, patch: Partial<BandForm>) =>
    onChange({
      bands: form.bands.map((band, position) =>
        position === index ? { ...band, ...patch } : band
      ),
    });
  return (
    <div className="space-y-4">
      {templateId === 1 && (
        <>
          <label htmlFor={`${id}-threshold`} className="block text-xs font-black text-slate-700">
            النقاط المطلوبة للقبول
            <HelpTip k="programEditor.templateThreshold" />
            <input
              id={`${id}-threshold`}
              type="text"
              inputMode="decimal"
              dir="ltr"
              value={form.threshold}
              onChange={event => onChange({ threshold: event.target.value })}
              className={field}
            />
            <span className="mt-1 block font-normal text-slate-500">
              يقارن به مجموع النقاط. لا قيمة مفترضة: اكتب ما تقرره المؤسسة.
            </span>
          </label>
          <label htmlFor={`${id}-concept`} className="block text-xs font-black text-slate-700">
            أول عامل للنقاط (من القاموس)
            <HelpTip k="programEditor.templateConcept" />
            <select
              id={`${id}-concept`}
              value={form.conceptKey}
              onChange={event => onChange({ conceptKey: event.target.value, bands: [emptyBand()] })}
              className={field}
            >
              <option value="">اختر مفهومًا</option>
              {concepts.map(row => (
                <option key={row.key} value={row.key}>
                  {row.name} — {ANSWER_TYPE_LABELS_AR[presetAnswerType(row)]}
                </option>
              ))}
            </select>
          </label>
          {concept && (
            <fieldset className="space-y-2">
              <legend className="text-xs font-black text-slate-700">
                شرائح «{concept.name}» ونقاطها
                <HelpTip k="programEditor.templateBands" />
              </legend>
              {form.bands.map((band, index) => (
                <div
                  key={index}
                  className="space-y-2 rounded-xl border border-slate-200 bg-white p-3"
                >
                  {type === "single_choice" ? (
                    <label
                      htmlFor={`${id}-answer-${index}`}
                      className="block text-xs font-black text-slate-700"
                    >
                      الإجابة (شريحة {index + 1})<HelpTip k="programEditor.templateBandAnswer" />
                      <select
                        id={`${id}-answer-${index}`}
                        value={band.answer}
                        onChange={event => setBand(index, { answer: event.target.value })}
                        className={field}
                      >
                        <option value="">اختر الإجابة</option>
                        {options.map(option => (
                          <option key={option.id} value={option.id}>
                            {option.labelAr}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <>
                      <label
                        htmlFor={`${id}-label-${index}`}
                        className="block text-xs font-black text-slate-700"
                      >
                        اسم الشريحة {index + 1}
                        <HelpTip k="programEditor.templateBandLabel" />
                        <input
                          id={`${id}-label-${index}`}
                          value={band.label}
                          onChange={event => setBand(index, { label: event.target.value })}
                          className={field}
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label
                          htmlFor={`${id}-from-${index}`}
                          className="block text-xs font-black text-slate-700"
                        >
                          من (يشمل) — شريحة {index + 1}
                          <HelpTip k="programEditor.templateBandFrom" />
                          <input
                            id={`${id}-from-${index}`}
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            value={band.from}
                            onChange={event => setBand(index, { from: event.target.value })}
                            className={field}
                          />
                        </label>
                        <label
                          htmlFor={`${id}-to-${index}`}
                          className="block text-xs font-black text-slate-700"
                        >
                          إلى أقل من — شريحة {index + 1}
                          <HelpTip k="programEditor.templateBandTo" />
                          <input
                            id={`${id}-to-${index}`}
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="بدون حد"
                            value={band.to}
                            onChange={event => setBand(index, { to: event.target.value })}
                            className={field}
                          />
                        </label>
                      </div>
                    </>
                  )}
                  <label
                    htmlFor={`${id}-points-${index}`}
                    className="block text-xs font-black text-slate-700"
                  >
                    النقاط (شريحة {index + 1})<HelpTip k="programEditor.templateBandPoints" />
                    <input
                      id={`${id}-points-${index}`}
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      value={band.points}
                      onChange={event => setBand(index, { points: event.target.value })}
                      className={field}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ bands: form.bands.filter((_, position) => position !== index) })
                    }
                    disabled={form.bands.length === 1}
                    className="inline-flex min-h-11 items-center gap-1 text-xs font-black text-rose-700 disabled:opacity-40"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                    احذف الشريحة {index + 1}
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => onChange({ bands: [...form.bands, emptyBand()] })}
                className={small}
              >
                <Plus className="h-4 w-4" aria-hidden />
                أضف شريحة
              </button>
              <p className="text-xs leading-5 text-slate-500">
                تغطي الشرائح القيم كلها: «من» يشمل القيمة و«إلى أقل من» لا يشملها. يمكنك إضافة عوامل
                أخرى في خطوة «القرار» بعد الإنشاء.
              </p>
            </fieldset>
          )}
        </>
      )}
      {templateId === 4 && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-black text-slate-700">
            أنواع البنود التي تُدرس كل منها على حدة
            <HelpTip k="programEditor.templateItemTypes" />
          </legend>
          {ITEM_TYPES.map(type => (
            <label
              key={type}
              data-help="none"
              className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-bold"
            >
              <input
                type="checkbox"
                checked={form.itemTypes.includes(type)}
                onChange={event =>
                  onChange({
                    itemTypes: event.target.checked
                      ? [...form.itemTypes, type]
                      : form.itemTypes.filter(item => item !== type),
                  })
                }
                className="h-5 w-5 accent-brand-700"
              />
              {ITEM_TYPE_LABELS_AR[type]}
            </label>
          ))}
        </fieldset>
      )}
      {(templateId === 2 || templateId === 5) && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-black text-slate-700">
            الشروط (اختياري، ويمكن إضافتها لاحقًا)
            <HelpTip k="programEditor.templateConditions" />
          </legend>
          {form.conditions.map((label, index) => (
            <div key={index} className="flex gap-2">
              <input
                aria-label={`نص الشرط ${index + 1}`}
                value={label}
                onChange={event =>
                  onChange({
                    conditions: form.conditions.map((item, position) =>
                      position === index ? event.target.value : item
                    ),
                  })
                }
                className={`${field} mt-0`}
              />
              <button
                type="button"
                aria-label={`احذف الشرط ${index + 1}`}
                onClick={() =>
                  onChange({
                    conditions: form.conditions.filter((_, position) => position !== index),
                  })
                }
                className="inline-flex min-h-11 min-w-11 items-center justify-center text-rose-700"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => onChange({ conditions: [...form.conditions, ""] })}
            className={small}
          >
            <Plus className="h-4 w-4" aria-hidden />
            أضف شرطًا
          </button>
        </fieldset>
      )}
      <label htmlFor={`${id}-benefit`} className="block text-xs font-black text-slate-700">
        كيف يُحدَّد المبلغ؟
        <HelpTip k="programEditor.templateBenefitType" />
        <select
          id={`${id}-benefit`}
          value={form.benefitType}
          onChange={event =>
            onChange({ benefitType: event.target.value as TemplateForm["benefitType"] })
          }
          className={field}
        >
          <option value="">اختر طريقة تحديد المبلغ</option>
          {BENEFIT_CHOICES.map(choice => (
            <option key={choice} value={choice}>
              {BENEFIT_RULE_TYPE_LABELS_AR[choice]}
            </option>
          ))}
        </select>
        <span className="mt-1 block font-normal text-slate-500">
          «مبلغ من الجدول» غير متاح هنا: القالب بلا جدول.
        </span>
      </label>
      {form.benefitType === "fixed" && (
        <label htmlFor={`${id}-fixed`} className="block text-xs font-black text-slate-700">
          المبلغ الثابت بالريال
          <HelpTip k="programEditor.templateFixedAmount" />
          <input
            id={`${id}-fixed`}
            type="text"
            inputMode="decimal"
            dir="ltr"
            value={form.fixedAmount}
            onChange={event => onChange({ fixedAmount: event.target.value })}
            className={field}
          />
        </label>
      )}
      {form.benefitType && (
        <label htmlFor={`${id}-cap`} className="block text-xs font-black text-slate-700">
          {form.benefitType === "committee_amount_within_cap"
            ? "سقف المبلغ بالريال (إلزامي)"
            : "سقف المبلغ بالريال (اختياري)"}
          <HelpTip k="programEditor.templateCap" />
          <input
            id={`${id}-cap`}
            type="text"
            inputMode="decimal"
            dir="ltr"
            value={form.capAmount}
            onChange={event => onChange({ capAmount: event.target.value })}
            className={field}
          />
        </label>
      )}
      {form.benefitType && (
        <label htmlFor={`${id}-period`} className="block text-xs font-black text-slate-700">
          الفترة (اختياري)
          <HelpTip k="programEditor.templatePeriod" />
          <select
            id={`${id}-period`}
            value={form.period}
            onChange={event => onChange({ period: event.target.value as TemplateForm["period"] })}
            className={field}
          >
            <option value="">بلا فترة محددة</option>
            {BENEFIT_PERIODS.map(period => (
              <option key={period} value={period}>
                {BENEFIT_PERIOD_LABELS_AR[period]}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export type TemplateCreated = {
  policyId: number;
  versionId: number;
  versionNumber: number;
  notices: string[];
  message: string;
};

export function TemplatePicker({
  value,
  onChange,
  supportTypeId,
  policyId,
  name,
  changeSummary,
  dictionary,
  onCreated,
}: {
  value: StartChoice;
  onChange: (next: StartChoice) => void;
  supportTypeId: number | null;
  policyId: number | null;
  name: string;
  changeSummary: string;
  dictionary: readonly DictionaryRow[];
  onCreated: (created: TemplateCreated) => void;
}) {
  const create = trpc.criteria.createFromTemplate.useMutation();
  const [form, setForm] = useState<TemplateForm>(emptyTemplateForm);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ input: string; key: string } | null>(null);
  const templateId = value === "blank" ? null : value;
  const issue = useMemo(
    () => (templateId ? templateFormIssue(templateId, form, dictionary) : null),
    [templateId, form, dictionary]
  );
  const nameIssue =
    name.trim().length < 3
      ? "اكتب اسم البرنامج (3 أحرف على الأقل) في الحقل أعلاه."
      : changeSummary.trim().length < 5
        ? "اكتب سبب الإنشاء (5 أحرف على الأقل) في خطوة المراجعة أو أعلاه."
        : null;
  const blocked = Boolean(issue) || Boolean(nameIssue) || supportTypeId === null;

  const submit = async () => {
    if (!templateId || supportTypeId === null || blocked) return;
    const input = {
      supportTypeId,
      ...(policyId ? { policyId } : {}),
      templateId,
      name: name.trim(),
      changeSummary: changeSummary.trim(),
      params: templateParamsFromForm(templateId, form, dictionary),
    };
    const text = JSON.stringify(input);
    // المفتاح نفسه عند إعادة المحاولة بالمدخل نفسه (فلا مسودتان)، ومفتاح جديد إن تغير المدخل (فلا تعارض).
    if (!attempt.current || attempt.current.input !== text)
      attempt.current = { input: text, key: newIdempotencyKey() };
    setError(null);
    try {
      const result = (await create.mutateAsync({
        ...input,
        idempotencyKey: attempt.current.key,
      } as never)) as TemplateCreated;
      attempt.current = null;
      onCreated(result);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message
          ? failure.message
          : "تعذر إنشاء المسودة. حاول مرة أخرى."
      );
    }
  };

  return (
    <fieldset data-testid="template-picker" className="space-y-2">
      <legend className="text-sm font-black text-slate-900">
        كيف تبدأ؟
        <HelpTip k="programEditor.startChoice" />
      </legend>
      <p className="text-xs leading-5 text-slate-600">
        اختر قالبًا يجهّز الهيكل، أو ابدأ مسودة فارغة. لا يضع القالب أي رقم في النقاط ولا الشروط ولا
        المبلغ: كل رقم فيها تكتبه أنت. وتبدأ مهل النسخة بالإعدادات الافتراضية، وتغيّرها في «المستندات
        والمراحل».
      </p>
      <div className="grid gap-2">
        <button
          type="button"
          aria-pressed={value === "blank"}
          onClick={() => onChange("blank")}
          className={`min-h-11 rounded-2xl border p-3 text-right ${value === "blank" ? "border-brand-700 bg-brand-50" : "border-slate-200 bg-white"}`}
        >
          <span className="block text-sm font-black">مسودة فارغة</span>
          <span className="mt-1 block text-xs leading-5 text-slate-600">
            تضيف الأسئلة والقرار بنفسك خطوة بخطوة.
          </span>
        </button>
        {PROGRAM_TEMPLATES.map(template => {
          const selected = value === template.id;
          const reasonId = `template-${template.id}-note`;
          if (!template.enabled) {
            // معطّل بسببه: يبقى في ترتيب التركيز (aria-disabled لا disabled)، ولا يستدعي الخادم ولا يغيّر الاختيار.
            return (
              <button
                key={template.id}
                type="button"
                aria-disabled="true"
                aria-describedby={reasonId}
                onClick={event => event.preventDefault()}
                className="min-h-11 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-3 text-right text-slate-600"
              >
                <span className="block text-sm font-black">{template.titleAr}</span>
                <span className="mt-1 block text-xs leading-5">{template.summaryAr}</span>
                <span
                  id={reasonId}
                  className="mt-1 block text-xs font-bold leading-5 text-amber-900"
                >
                  غير متاح: {template.disabledReasonAr}
                </span>
              </button>
            );
          }
          return (
            <button
              key={template.id}
              type="button"
              aria-pressed={selected}
              aria-describedby={template.noticeAr ? reasonId : undefined}
              onClick={() => onChange(template.id)}
              className={`min-h-11 rounded-2xl border p-3 text-right ${selected ? "border-brand-700 bg-brand-50" : "border-slate-200 bg-white"}`}
            >
              <span className="block text-sm font-black">{template.titleAr}</span>
              <span className="mt-1 block text-xs leading-5 text-slate-600">
                {template.summaryAr}
              </span>
              {template.noticeAr && (
                <span
                  id={reasonId}
                  className="mt-1 block text-xs font-bold leading-5 text-amber-900"
                >
                  {template.noticeAr}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {templateId && (
        <div
          data-testid="template-params"
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-3"
        >
          <p className="text-sm font-black">ما يلزم قبل إنشاء المسودة</p>
          <TemplateFields
            templateId={templateId}
            form={form}
            onChange={patch => setForm(current => ({ ...current, ...patch }))}
            dictionary={dictionary}
          />
          {(issue || nameIssue) && (
            <p
              role="note"
              className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
            >
              {nameIssue ?? issue}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
            >
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={blocked || create.isPending}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            {create.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أنشئ
            المسودة من القالب
          </button>
        </div>
      )}
    </fieldset>
  );
}
