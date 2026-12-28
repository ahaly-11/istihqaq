/**
 * بطاقات الشروط والضوابط في مساحة الباحث.
 * المصدر casework.overview وحده (نطاق الموظف): outputs.conditions وconditionsSummary لآخر تقييم، والأحكام، والتصعيدات، والتفسير المعتمد.
 * لا يراها المتقدم ولا اللجنة (الخادم لا يعيدها لنطاق اللجنة).
 *
 *  - الانطباق والحقيقة وكفاية الدليل كلٌّ على حدة: «غير منطبق» غير «لا»، و«غير معروف» لا تصير «لا».
 *  - القوة والاتجاه شارتان بنص المصدر. عدد «نعم» للعلم فقط ولا يقرر.
 *  - درج الحكم لناتج evaluationKind = human_judgment وحده، ويرسل judgmentKey من outcome.judgment وscope = outcome.subject بلا scopeRefId
 *    (لا يخمّن المفتاح من المعرّف). والتفسير المعتمد (overview.guidance بمفتاح guidanceSourceKey) يُعرض قبل الدرج، وغيابه يدعو إلى التصعيد.
 *  - الدليل إلزامي حين يشترطه الشرط، إلا الحكم «غير معروف»: هو المخرج الصادق حين يتبيّن عيب الدليل الوحيد.
 */
import React, { useRef, useState } from "react";
import { BookOpenCheck, ChevronDown, Gavel, MessageCircleQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionSheet } from "@/components/workflow";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { DecisionCode, decisionLabel, useCanSeeCodes } from "@/components/DecisionCode";
import {
  JUDGMENT_RATIONALE_MAX,
  JUDGMENT_RATIONALE_MIN,
  type CalendarComparison,
  type ConditionOutcomeV2,
  type ConditionsSummaryV2,
  type ControlOutcomeV2,
  type EmptyGroupPolicy,
  type PolicyGuidanceSourceV2,
} from "@shared/rules/conditionsV2";
import { JUDGMENT_RESULTS, type JudgmentResult } from "@shared/workflow/versioning";
import {
  APPLICABILITY_LABELS_AR,
  CONDITION_EFFECT_LABELS_AR,
  CONDITIONS_PATTERN_RESULT_LABELS_AR,
  EMPTY_GROUP_POLICY_LABELS_AR,
  EVIDENCE_SUFFICIENCY_LABELS_AR,
  GROUP_MODE_LABELS_AR,
  GROUP_RESULT_LABELS_AR,
  JUDGMENT_RESULT_LABELS_AR,
  JUDGMENT_SCOPE_LABELS_AR,
  STRENGTH_LABELS_AR,
  TRUTH_LABELS_AR,
  caseworkStatusLabel,
} from "@shared/presentationLabels";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { DirectionBadge, StrengthBadge } from "./ConditionsBuilder";

// ── ما تحتاجه البطاقات من casework.overview (نطاق الموظف) ──
export type OverviewEvidence = {
  id: number;
  title: string;
  evidenceType?: string | null;
  state: string;
};
export type OverviewJudgment = {
  id: number;
  judgmentKey: string;
  scope: string;
  result: JudgmentResult;
  rationale: string;
  evidenceIds: number[];
  recordedAt: Date | string;
  supersedesJudgmentId: number | null;
  superseded: boolean;
  current: boolean;
};
export type OverviewEscalation = {
  taskId: number;
  judgmentKey: string | null;
  questionAr: string | null;
  status: "open" | "answered";
  answerAr: string | null;
  answeredAt: Date | string | null;
  createdAt: Date | string;
};
export type ConditionsOverview = {
  conditions: {
    evaluationId: number | null;
    outcomes: ConditionOutcomeV2[];
    summary: ConditionsSummaryV2 | null;
  };
  judgments: OverviewJudgment[];
  escalations: OverviewEscalation[];
  guidance: PolicyGuidanceSourceV2[];
  evidence: OverviewEvidence[];
};
type Outcome = ConditionOutcomeV2 | ControlOutcomeV2;

/** يقرأ أقسام الشروط والأحكام من ناتج casework.overview إن وُجدت (نطاق اللجنة لا يحملها، والخادم الأقدم كذلك). */
export function conditionsOverviewOf(data: unknown): ConditionsOverview | null {
  const value = data as Partial<ConditionsOverview> | null | undefined;
  if (!value || !value.conditions || !Array.isArray(value.conditions.outcomes)) return null;
  return {
    conditions: value.conditions,
    judgments: value.judgments ?? [],
    escalations: value.escalations ?? [],
    guidance: value.guidance ?? [],
    evidence: value.evidence ?? [],
  };
}

/** الأدلة التي تسند حكمًا: المستلمة أو الموثقة وحدها (casework.recordJudgment يرفض غيرها). */
export const JUDGMENT_EVIDENCE_STATES: readonly string[] = ["received", "verified"];
export const NO_INTERPRETATION_TEXT =
  "لم تكتب المؤسسة شرحًا لهذا الشرط بعد؛ إن احتجت توضيحًا فارفع سؤالًا إلى مسؤول السياسة";
export const YES_COUNT_NOTE =
  "عدد «نعم» للعلم فقط: لا يُجمع إلى نتيجة ولا يقرر الأهلية، والشرط الملزم وحده يمنع.";
export const QUESTION_MIN = 20;
export const QUESTION_MAX = 2000;

const yesNo = (value: boolean | null) => (value === null ? "غير معروف" : value ? "نعم" : "لا");
/** «ميلاديًا: لا، هجريًا: نعم، قرار مطلوب» ويليه عنوان البند (والرمز للمدقق) حين يختلف التقويمان، وإلا null. */
export function calendarDisagreementText(
  calendar: CalendarComparison | undefined,
  decisionCode?: string,
  audit = false
): string | null {
  if (!calendar || calendar.gregorian === calendar.hijri) return null;
  return `ميلاديًا: ${yesNo(calendar.gregorian)}، هجريًا: ${yesNo(calendar.hijri)}${decisionCode ? `، قرار مطلوب ${decisionLabel(decisionCode, audit)}` : ""}`;
}

/** لماذا لا يُرسل الحكم بعد؟ حقل بحقل بترتيب النموذج، فيُنقل التركيز إلى أول خطأ. */
export function judgmentFormIssues(
  form: { result: JudgmentResult | ""; rationale: string; evidenceIds: readonly number[] },
  requiresEvidence: boolean
): Array<{ field: "result" | "rationale" | "evidence"; messageAr: string }> {
  const issues: Array<{ field: "result" | "rationale" | "evidence"; messageAr: string }> = [];
  if (!form.result) issues.push({ field: "result", messageAr: "اختر نتيجة الحكم." });
  const length = form.rationale.trim().length;
  if (length < JUDGMENT_RATIONALE_MIN)
    issues.push({
      field: "rationale",
      messageAr: `اكتب مبرر الحكم في ${JUDGMENT_RATIONALE_MIN} حرفًا على الأقل؛ لا تكفي علامة نعم.`,
    });
  else if (length > JUDGMENT_RATIONALE_MAX)
    issues.push({ field: "rationale", messageAr: `المبرر أطول من ${JUDGMENT_RATIONALE_MAX} حرف.` });
  if (requiresEvidence && form.result && form.result !== "unknown" && form.evidenceIds.length === 0)
    issues.push({
      field: "evidence",
      messageAr:
        "هذا الشرط يشترط دليلًا: اختر دليلًا مستلمًا أو موثقًا. «غير معروف» وحده يُسجَّل بلا دليل.",
    });
  if (form.evidenceIds.length > 20)
    issues.push({ field: "evidence", messageAr: "لا يُربط الحكم بأكثر من 20 دليلًا." });
  return issues;
}

type Failure = { message: string; stops: StopReasonCode[] };
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
const chip = "inline-flex min-w-0 items-center rounded-full border px-2.5 py-1 text-xs font-bold";
const textarea =
  "mt-1 min-h-24 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none ring-brand-600 focus:ring-2 aria-[invalid=true]:border-rose-500";
const choiceRow =
  "flex min-h-11 w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-start text-sm leading-6";
const touch = "min-h-11 h-auto whitespace-normal";
const dateText = (value: Date | string | null | undefined) => {
  if (!value) return null;
  const parts = formatRiyadhDateTime(new Date(value));
  return (
    <>
      <bdi className="tabular-nums">{parts.dateAr}</bdi> الساعة{" "}
      <bdi className="tabular-nums">{parts.timeAr}</bdi>
    </>
  );
};

function Counter({
  length,
  min,
  max,
  id,
}: {
  length: number;
  min: number;
  max: number;
  id: string;
}) {
  return (
    <span
      id={id}
      className={`mt-1 block text-xs font-bold ${length < min || length > max ? "text-amber-900" : "text-brand-800"}`}
    >
      <span dir="ltr" className="tabular-nums">
        {length} / {min}
      </span>{" "}
      {length < min ? `حرفًا على الأقل (باقي ${min - length})` : "حرفًا: يكفي"}
    </span>
  );
}

/**
 * شرح البند الذي يقرؤه الباحث قبل أن يحكم (policy_sources للنسخة): «كيف يُطبَّق هذا الشرط» أولًا، ثم المرجع إن وُجد، ثم نص
 * البند كما ورد إن اختلف عن نص الشرط المعروض فوقه. والعنوان لا يُعاد حين يحمل نص الشرط نفسه (بطاقة الشرط تعرضه).
 */
function Interpretation({
  source,
  conditionLabel,
}: {
  source: PolicyGuidanceSourceV2;
  conditionLabel: string;
}) {
  const label = conditionLabel.trim();
  const title = source.title.trim();
  const reference =
    source.clauseReference?.trim() ||
    (title && title !== label && !title.includes(label) ? title : "");
  const original = source.originalText?.trim();
  return (
    <section
      aria-label="شرح تطبيق الشرط"
      data-testid="approved-interpretation"
      className="min-w-0 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm leading-6 text-brand-950"
    >
      <p className="flex items-center gap-1 text-xs font-black text-brand-800">
        <BookOpenCheck className="h-4 w-4" aria-hidden />
        كيف يُطبَّق هذا الشرط
      </p>
      <p className="mt-1 break-words">{source.institutionalInterpretation}</p>
      {reference && (
        <p className="mt-1 break-words text-xs font-bold text-brand-900">
          المرجع: <bdi>{reference}</bdi>
        </p>
      )}
      {original && original !== label && (
        <blockquote className="mt-2 break-words border-r-4 border-brand-300 pr-3 text-xs leading-5 text-brand-900">
          نص البند كما ورد: {original}
        </blockquote>
      )}
    </section>
  );
}

/** درج الحكم البشري: النتيجة، والمبرر بعداد 20 حرفًا، والأدلة من أدلة الطلب. */
function JudgmentSheet({
  open,
  onOpenChange,
  outcome,
  applicationId,
  interpretation,
  evidence,
  current,
  answeredEscalation,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  outcome: Outcome & { judgment: NonNullable<Outcome["judgment"]> };
  applicationId: number;
  interpretation: PolicyGuidanceSourceV2 | null;
  evidence: readonly OverviewEvidence[];
  current: OverviewJudgment | null;
  answeredEscalation: OverviewEscalation | null;
  onDone: (message: string) => void;
}) {
  const recordJudgment = trpc.casework.recordJudgment.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [result, setResult] = useState<JudgmentResult | "">("");
  const [rationale, setRationale] = useState("");
  const [evidenceIds, setEvidenceIds] = useState<number[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const resultRef = useRef<HTMLInputElement>(null);
  const rationaleRef = useRef<HTMLTextAreaElement>(null);
  const evidenceRef = useRef<HTMLElement>(null);
  const requiresEvidence = outcome.judgment.requiresEvidence;
  const usable = evidence.filter(item => JUDGMENT_EVIDENCE_STATES.includes(item.state));
  const issues = judgmentFormIssues({ result, rationale, evidenceIds }, requiresEvidence);
  const issueOf = (field: "result" | "rationale" | "evidence") =>
    attempted ? (issues.find(issue => issue.field === field) ?? null) : null;
  const ids = {
    result: `judgment-${outcome.id}-result-error`,
    rationale: `judgment-${outcome.id}-rationale-error`,
    evidence: `judgment-${outcome.id}-evidence-error`,
    counter: `judgment-${outcome.id}-counter`,
  };
  async function submit() {
    setAttempted(true);
    setFailure(null);
    const first = issues[0];
    if (first) {
      (first.field === "result"
        ? resultRef.current
        : first.field === "rationale"
          ? rationaleRef.current
          : ((evidenceRef.current?.querySelector("input") as HTMLInputElement | null) ??
            evidenceRef.current)
      )?.focus();
      return;
    }
    if (!result) return;
    try {
      // النطاق موضوع الشرط في النسخة، ولا scopeRefId إطلاقًا. والمفتاح من ناتج المحرك لا من معرّف الشرط.
      await recordJudgment.mutateAsync({
        applicationId,
        judgmentKey: outcome.judgment.judgmentKey,
        scope: outcome.subject,
        result,
        rationale: rationale.trim(),
        evidenceIds: [...evidenceIds].sort((a, b) => a - b),
        ...(current ? { supersedesJudgmentId: current.id } : {}),
        ...(answeredEscalation ? { escalationTaskId: answeredEscalation.taskId } : {}),
        idempotencyKey,
      });
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(
        `${current ? "صُحّح" : "سُجّل"} الحكم على «${outcome.label}»: ${JUDGMENT_RESULT_LABELS_AR[result]}. أعد قراءة السياسة لترى أثره.`
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل الحكم."));
    }
  }
  const resultIssue = issueOf("result");
  const rationaleIssue = issueOf("rationale");
  const evidenceIssue = issueOf("evidence");
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={current ? "تصحيح الحكم البشري" : "تسجيل حكم بشري"}
      description={`«${outcome.label}» — النطاق: ${JUDGMENT_SCOPE_LABELS_AR[outcome.subject]}. الحكم يُضاف ولا يُعدَّل؛ التصحيح حكم جديد يحل محل السابق ويبقى السابق للتدقيق.`}
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      {interpretation ? (
        <Interpretation source={interpretation} conditionLabel={outcome.label} />
      ) : (
        <p
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
        >
          {NO_INTERPRETATION_TEXT}.
        </p>
      )}
      {answeredEscalation && (
        <p className="mt-3 break-words rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-950">
          <b>جواب مسؤول السياسة عن التصعيد:</b> {answeredEscalation.answerAr}
          <span className="block">يُربط الحكم بهذا الجواب.</span>
        </p>
      )}
      <fieldset className="mt-4 min-w-0">
        <legend className="text-xs font-black text-slate-800">نتيجة الحكم</legend>
        <div
          role="radiogroup"
          aria-label="نتيجة الحكم"
          aria-describedby={resultIssue ? ids.result : undefined}
          aria-invalid={Boolean(resultIssue)}
          className="mt-1 grid gap-2"
        >
          {JUDGMENT_RESULTS.map((value, index) => (
            <label
              key={value}
              className={`${choiceRow} ${result === value ? "border-brand-500 bg-brand-50" : ""}`}
            >
              <input
                ref={index === 0 ? resultRef : undefined}
                type="radio"
                name={`judgment-result-${outcome.id}`}
                className="mt-1 h-5 w-5 shrink-0"
                checked={result === value}
                onChange={() => setResult(value)}
              />
              <b className="text-slate-900">{JUDGMENT_RESULT_LABELS_AR[value]}</b>
            </label>
          ))}
        </div>
        {resultIssue && (
          <p id={ids.result} className="mt-1 text-xs font-bold text-rose-800">
            {resultIssue.messageAr}
          </p>
        )}
      </fieldset>
      <label className="mt-4 block text-xs font-black text-slate-800">
        مبرر الحكم
        <textarea
          ref={rationaleRef}
          className={textarea}
          value={rationale}
          maxLength={JUDGMENT_RATIONALE_MAX}
          aria-invalid={Boolean(rationaleIssue)}
          aria-describedby={[ids.counter, rationaleIssue ? ids.rationale : ""]
            .filter(Boolean)
            .join(" ")}
          onChange={event => setRationale(event.target.value)}
          placeholder="اذكر ما استندت إليه من التفسير المعتمد والدليل"
        />
      </label>
      <Counter
        id={ids.counter}
        length={rationale.trim().length}
        min={JUDGMENT_RATIONALE_MIN}
        max={JUDGMENT_RATIONALE_MAX}
      />
      {rationaleIssue && (
        <p id={ids.rationale} className="mt-1 text-xs font-bold text-rose-800">
          {rationaleIssue.messageAr}
        </p>
      )}
      <fieldset
        ref={evidenceRef as React.Ref<HTMLFieldSetElement>}
        tabIndex={-1}
        className="mt-4 min-w-0"
        aria-describedby={evidenceIssue ? ids.evidence : undefined}
      >
        <legend className="text-xs font-black text-slate-800">
          الأدلة {requiresEvidence ? "(إلزامية لهذا الشرط إلا لـ«غير معروف»)" : "(اختيارية)"}
        </legend>
        {usable.length ? (
          <div className="mt-1 grid gap-2">
            {usable.map(item => (
              <label key={item.id} className={choiceRow}>
                <input
                  type="checkbox"
                  className="mt-1 h-5 w-5 shrink-0"
                  aria-invalid={Boolean(evidenceIssue)}
                  checked={evidenceIds.includes(item.id)}
                  onChange={event =>
                    setEvidenceIds(previous =>
                      event.target.checked
                        ? [...previous, item.id]
                        : previous.filter(id => id !== item.id)
                    )
                  }
                />
                <span className="min-w-0">
                  <b className="block break-words text-slate-900">
                    <bdi>{item.title}</bdi>
                  </b>
                  <span className="block text-xs text-slate-600">
                    {caseworkStatusLabel[item.state] ?? item.state}
                  </span>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p className="mt-1 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-700">
            لا يوجد دليل مستلم أو موثق في هذا الطلب. سجّل استلام الدليل أولًا من قائمة الأدلة؛ الدليل
            المطلوب الذي لم يصل والمرفوض لا يسندان حكمًا.
          </p>
        )}
        {evidence.length > usable.length && (
          <p className="mt-1 text-xs text-slate-600">
            أدلة لا تُربط بالحكم (مطلوبة لم تصل أو مرفوضة أو متعارضة):{" "}
            <span dir="ltr" className="tabular-nums">
              {evidence.length - usable.length}
            </span>
            .
          </p>
        )}
        {evidenceIssue && (
          <p id={ids.evidence} className="mt-1 text-xs font-bold text-rose-800">
            {evidenceIssue.messageAr}
          </p>
        )}
      </fieldset>
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={recordJudgment.isPending}
      >
        {recordJudgment.isPending ? "يجري التسجيل…" : current ? "سجّل الحكم المصحَّح" : "سجّل الحكم"}
      </Button>
    </ActionSheet>
  );
}

/** درج التصعيد: سؤال لمسؤول السياسة بلا بيانات الطلب. */
function EscalationSheet({
  open,
  onOpenChange,
  outcome,
  applicationId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  outcome: Outcome & { judgment: NonNullable<Outcome["judgment"]> };
  applicationId: number;
  onDone: (message: string) => void;
}) {
  const escalate = trpc.casework.escalateJudgment.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [question, setQuestion] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const length = question.trim().length;
  const issue =
    length < QUESTION_MIN
      ? `اكتب السؤال في ${QUESTION_MIN} حرفًا على الأقل.`
      : length > QUESTION_MAX
        ? `السؤال أطول من ${QUESTION_MAX} حرف.`
        : null;
  const errorId = `escalation-${outcome.id}-error`;
  const counterId = `escalation-${outcome.id}-counter`;
  async function submit() {
    setAttempted(true);
    setFailure(null);
    if (issue) {
      ref.current?.focus();
      return;
    }
    try {
      await escalate.mutateAsync({
        applicationId,
        judgmentKey: outcome.judgment.judgmentKey,
        questionAr: question.trim(),
        idempotencyKey,
      });
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(`صُعّد سؤال «${outcome.label}» إلى مسؤول السياسة. مهمة التصعيد تحجب القرار حتى يُجاب.`);
    } catch (error) {
      setFailure(failureOf(error, "تعذر رفع التصعيد."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="تصعيد السؤال لمسؤول السياسة"
      description={`«${outcome.label}». يرى مسؤول السياسة السؤال ونص الشرط ومصدره فقط، بلا بيانات الطلب ولا هوية المتقدم.`}
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
        لا تكتب اسمًا ولا رقم هوية ولا تفاصيل تكشف المتقدم. اسأل عن تفسير الشرط نفسه. التصعيد يُنشئ
        مهمة ملزمة تحجب القرار حتى يُجاب.
      </p>
      <label className="mt-4 block text-xs font-black text-slate-800">
        السؤال
        <textarea
          ref={ref}
          className={textarea}
          value={question}
          maxLength={QUESTION_MAX}
          aria-invalid={Boolean(attempted && issue)}
          aria-describedby={[counterId, attempted && issue ? errorId : ""]
            .filter(Boolean)
            .join(" ")}
          onChange={event => setQuestion(event.target.value)}
          placeholder="مثال: هل يكفي خطاب من الدائن بلا ختم لإثبات أن الدين بلا جدولة؟"
        />
      </label>
      <Counter id={counterId} length={length} min={QUESTION_MIN} max={QUESTION_MAX} />
      {attempted && issue && (
        <p id={errorId} className="mt-1 text-xs font-bold text-rose-800">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={escalate.isPending}
      >
        {escalate.isPending ? "يجري الرفع…" : "صعّد السؤال"}
      </Button>
    </ActionSheet>
  );
}

// ── قائمة التحقق الورقية: صف لكل شرط بجواب نعم/لا/غير معروف، والتفاصيل عند اللمس ──

/** جواب الصف: «لا» (الشرط منطبق ولم يتحقق) غير «لا ينطبق» (لا يُحسب على الطلب)، و«غير معروف» لكل ما لم يُحسم (مجهول، جزئي، متعذر التحقق). */
export type RowAnswer = "yes" | "no" | "unknown" | "not_applicable";
export const ROW_ANSWER_LABELS_AR: Readonly<Record<RowAnswer, string>> = {
  yes: "نعم",
  no: "لا",
  unknown: "غير معروف",
  not_applicable: "لا ينطبق",
};
const ROW_ANSWER_TONES: Readonly<Record<RowAnswer, string>> = {
  yes: "border-brand-300 bg-brand-50 text-brand-900",
  no: "border-rose-300 bg-rose-50 text-rose-900",
  unknown: "border-amber-300 bg-amber-50 text-amber-950",
  not_applicable: "border-slate-300 bg-slate-100 text-slate-700",
};
/** يطابق عدّ الخادم (evaluate.ts): المنطبق المحسوم نعم أو لا، وغير المنطبق وحده خارج العدّ، وما عداهما غير معروف. */
export function rowAnswerOf(outcome: Pick<Outcome, "applicability" | "truth">): RowAnswer {
  if (outcome.applicability === "not_applicable") return "not_applicable";
  if (outcome.applicability === "applicable" && outcome.truth === "true") return "yes";
  if (outcome.applicability === "applicable" && outcome.truth === "false") return "no";
  return "unknown";
}

export type CommitteeChecklistSummary = {
  yes: number;
  no: number;
  unknown: number;
  notApplicable: number;
  /** شروط «ملزمة» منطبقة ولم تتحقق، أو لم تُحسم. */
  mandatoryNotMet: string[];
  mandatoryUnknown: string[];
  /** قوتها «غير محدد» (لم تُحسم درجة إلزامها): تُحال للجنة ولا تُسمّى «غير ملزمة». */
  referNotMet: string[];
  referUnknown: string[];
  /** يفضل / إذا أمكن / يمكن: كل اسم بقوته. */
  softNotMet: string[];
  softUnknown: string[];
  /** غير الملزم الذي لم يتحقق: للعلم، وليس منعًا بذاته. */
  nonBindingNotMet: string[];
  /** بدائل لم تتحقق لكن مجموعتها («أيٌّ من» أو «k من n») متحققة: لا تُعد نقصًا. */
  coveredAlternatives: string[];
  /** مجموعات لم ينطبق أي من أعضائها فطُبّقت سياستها للمجموعة الفارغة: تُذكر للجنة وتمنع الطمأنة. */
  emptyGroups: EmptyGroupPolicy[];
};
/** تُحسب من نتائج الشروط وحدها: الضوابط قد تكون ملزمة ومعاكسة ولا أثر مانعًا لها، فلا تدخل هنا. */
export function checklistSummaryOf(
  outcomes: readonly Outcome[],
  groups: readonly {
    id: string;
    mode: string;
    result: string;
    applicableMembers: readonly string[];
    emptyPolicyApplied?: EmptyGroupPolicy | null;
  }[] = []
): CommitteeChecklistSummary {
  const covered = new Set<string>();
  for (const group of groups)
    if ((group.mode === "any" || group.mode === "k_of_n") && group.result === "true")
      for (const member of group.applicableMembers) covered.add(member);
  const summary: CommitteeChecklistSummary = {
    yes: 0,
    no: 0,
    unknown: 0,
    notApplicable: 0,
    mandatoryNotMet: [],
    mandatoryUnknown: [],
    referNotMet: [],
    referUnknown: [],
    softNotMet: [],
    softUnknown: [],
    nonBindingNotMet: [],
    coveredAlternatives: [],
    emptyGroups: [],
  };
  for (const group of groups)
    if (group.emptyPolicyApplied) summary.emptyGroups.push(group.emptyPolicyApplied);
  for (const outcome of outcomes) {
    const answer = rowAnswerOf(outcome);
    if (answer === "not_applicable") {
      summary.notApplicable += 1;
      continue;
    }
    summary[answer] += 1;
    if (answer === "yes") continue;
    if (covered.has(outcome.id)) {
      summary.coveredAlternatives.push(outcome.label);
      continue;
    }
    const notMet = answer === "no";
    switch (outcome.strength) {
      case "mandatory":
        (notMet ? summary.mandatoryNotMet : summary.mandatoryUnknown).push(outcome.label);
        break;
      case "unspecified":
        (notMet ? summary.referNotMet : summary.referUnknown).push(outcome.label);
        break;
      case "non_binding":
        if (notMet) summary.nonBindingNotMet.push(outcome.label);
        break;
      default:
        (notMet ? summary.softNotMet : summary.softUnknown).push(
          `${outcome.label} (${STRENGTH_LABELS_AR[outcome.strength]})`
        );
    }
  }
  return summary;
}
/** سطور الملخص الذي تقرؤه اللجنة (عربي، بلا رموز): العدّ ثم الملزم ثم المُحال للجنة ثم ما دونه قوةً ثم غير الملزم. الطمأنة لا تُطبع إلا إن خلا غير «غير الملزم» من «لا» و«غير معروف». */
export function committeeSummaryLines(summary: CommitteeChecklistSummary): string[] {
  const list = (labels: readonly string[]) => labels.map(label => `«${label}»`).join("، ");
  const lines = [
    `نعم ${summary.yes} · لا ${summary.no} · غير معروف ${summary.unknown}${summary.notApplicable ? ` · لا ينطبق ${summary.notApplicable}` : ""}.`,
  ];
  const clean =
    !summary.mandatoryNotMet.length &&
    !summary.mandatoryUnknown.length &&
    !summary.referNotMet.length &&
    !summary.referUnknown.length &&
    !summary.softNotMet.length &&
    !summary.softUnknown.length &&
    !summary.emptyGroups.length;
  if (summary.mandatoryNotMet.length)
    lines.push(`ملزم لم يتحقق: ${list(summary.mandatoryNotMet)}.`);
  if (summary.mandatoryUnknown.length)
    lines.push(`ملزم لم يُحسم بعد (يحتاج دليلًا أو حكمًا): ${list(summary.mandatoryUnknown)}.`);
  if (summary.referNotMet.length)
    lines.push(`شروط تُحال للجنة (قوتها غير منصوصة) لم تتحقق: ${list(summary.referNotMet)}.`);
  if (summary.referUnknown.length)
    lines.push(`شروط تُحال للجنة (قوتها غير منصوصة) لم تُحسم: ${list(summary.referUnknown)}.`);
  if (summary.softNotMet.length)
    lines.push(`شروط بقوة دون الإلزام لم تتحقق: ${list(summary.softNotMet)}.`);
  if (summary.softUnknown.length)
    lines.push(`شروط بقوة دون الإلزام لم تُحسم: ${list(summary.softUnknown)}.`);
  if (summary.nonBindingNotMet.length)
    lines.push(`غير ملزم ولم يتحقق (للعلم): ${list(summary.nonBindingNotMet)}.`);
  if (summary.coveredAlternatives.length)
    lines.push(`بديل لم يتحقق ضمن مجموعة متحققة: ${list(summary.coveredAlternatives)}.`);
  for (const policy of summary.emptyGroups)
    lines.push(`مجموعة بدائل لم ينطبق أي من أعضائها: ${EMPTY_GROUP_POLICY_LABELS_AR[policy]}.`);
  if (clean) lines.push("لا شرط ملزم ظاهر عدم تحققه.");
  return lines;
}

/** بطاقة شرط أو ضابط واحدة: الشارات، والطبقات الثلاث منفصلة، والأثر، والحكم الساري، والتصعيد، والتفسير قبل الدرج. */
export function JudgmentCard({
  outcome,
  kind,
  overview,
  applicationId,
  canRecord,
  blockedReason,
  onDone,
}: {
  outcome: Outcome;
  kind: "condition" | "control";
  overview: ConditionsOverview;
  applicationId: number;
  canRecord: boolean;
  blockedReason?: string | null;
  onDone: (message: string) => void;
}) {
  const [sheet, setSheet] = useState<"judgment" | "escalation" | null>(null);
  const isHuman = outcome.evaluationKind === "human_judgment";
  const request = isHuman ? (outcome.judgment ?? null) : null;
  const key = request?.judgmentKey ?? null;
  const interpretation = request
    ? (overview.guidance.find(source => source.sourceKey === request.guidanceSourceKey) ?? null)
    : null;
  const current = key
    ? (overview.judgments.find(
        item => item.current && item.judgmentKey === key && item.scope === outcome.subject
      ) ?? null)
    : null;
  const escalations = key ? overview.escalations.filter(item => item.judgmentKey === key) : [];
  const openEscalation = escalations.find(item => item.status === "open") ?? null;
  const answered =
    escalations.filter(item => item.status === "answered").sort((a, b) => b.taskId - a.taskId)[0] ??
    null;
  const calendarText = calendarDisagreementText(
    outcome.calendar,
    outcome.decisionCode,
    useCanSeeCodes()
  );
  const notApplicable = outcome.applicability === "not_applicable";
  const reasonId = `judgment-card-${outcome.id}-blocked`;
  const disabledReason = canRecord
    ? null
    : (blockedReason ??
      "عرض فقط: تسجيل الحكم والتصعيد للباحث الذي يملك صلاحية التوصية ولا صلة له بالطلب.");
  const withRequest = request ? { ...outcome, judgment: request } : null;
  const answer = rowAnswerOf(outcome);
  // الصف مطوي، ويُفتح من البداية ما ينتظر حكم الباحث (حكم بشري بلا حكم ساري) أو فيه خلاف تقويمين، فلا يختفي المطلوب خلف لمسة.
  const needsJudgment = Boolean(request) && !current && !notApplicable;
  const [open, setOpen] = useState(needsJudgment || Boolean(calendarText));
  const partialNote =
    outcome.truth === "partial" || outcome.truth === "unverifiable"
      ? TRUTH_LABELS_AR[outcome.truth]
      : null;
  return (
    <article
      data-testid={`judgment-card-${outcome.id}`}
      aria-label={`${kind === "control" ? "ضابط" : "شرط"}: ${outcome.label}`}
      className="min-w-0 border-b border-slate-200 last:border-b-0"
    >
      <details
        open={open}
        onToggle={event => setOpen(event.currentTarget.open)}
        className="group min-w-0"
      >
        <summary className="flex min-h-14 min-w-0 cursor-pointer list-none items-start gap-3 px-3 py-3 [&::-webkit-details-marker]:hidden sm:px-4">
          <span
            data-testid="row-answer"
            data-answer={answer}
            className={`${chip} mt-0.5 min-h-8 shrink-0 justify-center w-20 text-center text-sm font-black leading-5 ${ROW_ANSWER_TONES[answer]}`}
          >
            {ROW_ANSWER_LABELS_AR[answer]}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-black text-brand-800">
              {kind === "control" ? "ضابط" : "شرط"}
            </span>
            <span className="block break-words text-sm font-black leading-6 text-slate-950">
              {outcome.label}
            </span>
            <span className="mt-1 flex flex-wrap gap-1">
              <span
                data-testid="row-strength"
                className={`${chip} ${outcome.strength === "mandatory" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-800"}`}
              >
                {STRENGTH_LABELS_AR[outcome.strength]}
              </span>
              {partialNote && (
                <span className={`${chip} border-amber-200 bg-amber-50 text-amber-950`}>
                  {partialNote}
                </span>
              )}
              {needsJudgment && (
                <span
                  data-testid="row-needs-judgment"
                  className={`${chip} border-brand-300 bg-white text-brand-900`}
                >
                  ينتظر حكمك
                </span>
              )}
              {openEscalation && (
                <span className={`${chip} border-sky-200 bg-sky-50 text-sky-950`}>مصعَّد</span>
              )}
            </span>
          </span>
          <span className="flex min-h-11 shrink-0 items-center text-slate-600">
            <span className="sr-only group-open:hidden">افتح التفاصيل</span>
            <span className="sr-only hidden group-open:inline">اطوِ التفاصيل</span>
            <ChevronDown
              className="h-4 w-4 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </span>
        </summary>
        <div className="min-w-0 px-3 pb-3 sm:px-4">
          <div className="flex flex-wrap gap-1">
            <StrengthBadge strength={outcome.strength} />
            {"direction" in outcome && <DirectionBadge direction={outcome.direction} />}
          </div>
          <dl className="mt-3 grid min-w-0 gap-2 text-xs sm:grid-cols-3">
            <div className="min-w-0 rounded-xl bg-slate-50 p-2">
              <dt className="font-black text-slate-600">هل يخص الشرط الطلب؟</dt>
              <dd data-testid="applicability" className="mt-0.5 font-bold text-slate-900">
                {APPLICABILITY_LABELS_AR[outcome.applicability]}
              </dd>
            </div>
            <div className="min-w-0 rounded-xl bg-slate-50 p-2">
              <dt className="font-black text-slate-600">الحقيقة</dt>
              <dd data-testid="truth" className="mt-0.5 font-bold text-slate-900">
                {notApplicable
                  ? "لا تُقيَّم: الشرط غير منطبق على هذا الطلب"
                  : TRUTH_LABELS_AR[outcome.truth]}
              </dd>
            </div>
            <div className="min-w-0 rounded-xl bg-slate-50 p-2">
              <dt className="font-black text-slate-600">كفاية الدليل</dt>
              <dd data-testid="evidence-sufficiency" className="mt-0.5 font-bold text-slate-900">
                {EVIDENCE_SUFFICIENCY_LABELS_AR[outcome.evidence]}
              </dd>
            </div>
          </dl>
          {notApplicable && (
            <p className="mt-2 text-xs leading-5 text-slate-600">
              «غير منطبق» ليس «لا»: الشرط لا يُحسب على هذا الطلب ولا يُنشئ أثرًا.
            </p>
          )}
          {"effect" in outcome && outcome.effect !== "none" && (
            <p className="mt-2 text-xs font-bold text-slate-800">
              الأثر: {CONDITION_EFFECT_LABELS_AR[outcome.effect]}
              {outcome.decisionCode && !calendarText ? (
                <>
                  {" "}
                  (<DecisionCode code={outcome.decisionCode} />)
                </>
              ) : null}
            </p>
          )}
          {calendarText && (
            <p
              data-testid="calendar-disagreement"
              className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
            >
              <bdi>{calendarText}</bdi>
            </p>
          )}
          {outcome.partialMeaning && (
            <p className="mt-2 text-xs leading-5 text-slate-700">
              الجزء المثبت: {outcome.partialMeaning}
            </p>
          )}
          <p className="mt-2 break-words text-xs leading-5 text-slate-600">
            {outcome.explanationAr}
          </p>

          {isHuman && !request && (
            <p
              role="status"
              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
            >
              لا يحمل هذا التقييم مفتاح الحكم. أعد قراءة السياسة بالحقائق المعتمدة ليظهر درج الحكم.
            </p>
          )}
          {withRequest && (
            <div className="mt-3 space-y-3">
              {interpretation ? (
                <Interpretation source={interpretation} conditionLabel={outcome.label} />
              ) : (
                <p
                  role="status"
                  data-testid="no-interpretation"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
                >
                  {NO_INTERPRETATION_TEXT}.
                </p>
              )}
              {current && (
                <div
                  data-testid="current-judgment"
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-800"
                >
                  <b>الحكم الساري: {JUDGMENT_RESULT_LABELS_AR[current.result]}</b>
                  <span className="block break-words">
                    <bdi>{current.rationale}</bdi>
                  </span>
                  <span className="block text-slate-600">
                    الأدلة:{" "}
                    <span dir="ltr" className="tabular-nums">
                      {current.evidenceIds.length}
                    </span>{" "}
                    · {dateText(current.recordedAt)}
                  </span>
                </div>
              )}
              {openEscalation && (
                <p className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-950">
                  صُعّد السؤال لمسؤول السياسة وينتظر الجواب. مهمة التصعيد تحجب القرار حتى يُجاب.
                </p>
              )}
              {answered && (
                <p className="break-words rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-950">
                  <b>جواب مسؤول السياسة:</b> {answered.answerAr}{" "}
                  <span className="text-sky-800">({dateText(answered.answeredAt)})</span>
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  className={touch}
                  disabled={!canRecord}
                  aria-describedby={disabledReason ? reasonId : undefined}
                  onClick={() => setSheet("judgment")}
                >
                  <Gavel className="h-4 w-4" aria-hidden />
                  {current ? "صحّح الحكم" : "سجّل الحكم"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={touch}
                  disabled={!canRecord}
                  aria-describedby={disabledReason ? reasonId : undefined}
                  onClick={() => setSheet("escalation")}
                >
                  <MessageCircleQuestion className="h-4 w-4" aria-hidden />
                  صعّد السؤال
                </Button>
              </div>
              {disabledReason && (
                <p id={reasonId} className="text-xs font-bold leading-5 text-slate-700">
                  {disabledReason}
                </p>
              )}
            </div>
          )}
        </div>
      </details>
      {withRequest && sheet === "judgment" && (
        <JudgmentSheet
          open
          onOpenChange={open => setSheet(open ? "judgment" : null)}
          outcome={withRequest}
          applicationId={applicationId}
          interpretation={interpretation}
          evidence={overview.evidence}
          current={current}
          answeredEscalation={answered}
          onDone={onDone}
        />
      )}
      {withRequest && sheet === "escalation" && (
        <EscalationSheet
          open
          onOpenChange={open => setSheet(open ? "escalation" : null)}
          outcome={withRequest}
          applicationId={applicationId}
          onDone={onDone}
        />
      )}
    </article>
  );
}

/** قسم الشروط والضوابط في مساحة الباحث: العدّاد للعلم، ثم بطاقة لكل شرط وضابط، ثم نتائج المجموعات. */
export function ConditionsPanel({
  overview,
  applicationId,
  canRecord,
  blockedReason,
  onDone,
}: {
  overview: ConditionsOverview;
  applicationId: number;
  canRecord: boolean;
  blockedReason?: string | null;
  onDone: (message: string) => void;
}) {
  const { outcomes, summary } = overview.conditions;
  const controls = summary?.controls ?? [];
  if (!outcomes.length && !controls.length) return null;
  const counted = summary
    ? summary.yesCount + summary.noCount + summary.unknownCount
    : outcomes.length;
  const summaryLines = committeeSummaryLines(checklistSummaryOf(outcomes, summary?.groups ?? []));
  return (
    <section
      aria-label="الشروط والضوابط"
      data-testid="conditions-panel"
      className="min-w-0 space-y-3 rounded-3xl border border-brand-200 bg-white p-3 shadow-sm sm:p-4"
    >
      <div>
        <h2 className="font-black text-slate-950">الشروط والضوابط في آخر قراءة للسياسة</h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          صف لكل شرط بجوابه: نعم أو لا أو غير معروف. «لا» غير «لا ينطبق». المس الصف لترى هل يخص
          الشرط الطلب، والدليل والتفسير. الحكم البشري يُسجَّل بمبرر ودليل بعد قراءة التفسير المعتمد.
        </p>
      </div>
      {summary?.patternResult && (
        <p
          data-testid="pattern-result"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
        >
          قراءة نمط الشروط والضوابط: {CONDITIONS_PATTERN_RESULT_LABELS_AR[summary.patternResult]}.
          قراءة للعرض، والقرار حكم مسبَّب من اللجنة.
        </p>
      )}
      {summary && (
        <div
          data-testid="yes-count"
          className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-800"
        >
          <b>
            نعم:{" "}
            <span dir="ltr" className="tabular-nums">
              {summary.yesCount}
            </span>{" "}
            · لا:{" "}
            <span dir="ltr" className="tabular-nums">
              {summary.noCount}
            </span>{" "}
            · غير معروف:{" "}
            <span dir="ltr" className="tabular-nums">
              {summary.unknownCount}
            </span>{" "}
            من{" "}
            <span dir="ltr" className="tabular-nums">
              {counted}
            </span>
          </b>
          <span className="block">{YES_COUNT_NOTE}</span>
        </div>
      )}
      <section
        data-testid="committee-summary"
        aria-label="ملخص للجنة"
        className="rounded-xl border border-brand-200 bg-brand-50 p-3 text-xs leading-5 text-brand-950"
      >
        <h3 className="font-black text-brand-900">ملخص للجنة</h3>
        {summaryLines.slice(summary ? 1 : 0).map(line => (
          <p key={line} className="mt-1 break-words">
            {line}
          </p>
        ))}
      </section>
      {outcomes.length > 0 && (
        <>
          <h3 className="pt-1 text-sm font-black text-slate-900">
            الشروط (
            <span dir="ltr" className="tabular-nums">
              {outcomes.length}
            </span>
            )
          </h3>
          <div
            data-testid="conditions-checklist"
            className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white"
          >
            {outcomes.map(outcome => (
              <JudgmentCard
                key={`condition-${outcome.id}`}
                outcome={outcome}
                kind="condition"
                overview={overview}
                applicationId={applicationId}
                canRecord={canRecord}
                blockedReason={blockedReason}
                onDone={onDone}
              />
            ))}
          </div>
        </>
      )}
      {controls.length > 0 && (
        <>
          <h3 className="pt-2 text-sm font-black text-violet-900">الضوابط (بلا نقاط ولا منع)</h3>
          <div
            data-testid="controls-checklist"
            className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white"
          >
            {controls.map(control => (
              <JudgmentCard
                key={`control-${control.id}`}
                outcome={control}
                kind="control"
                overview={overview}
                applicationId={applicationId}
                canRecord={canRecord}
                blockedReason={blockedReason}
                onDone={onDone}
              />
            ))}
          </div>
        </>
      )}
      {summary?.groups.length ? (
        <section aria-label="مجموعات البدائل" className="space-y-2">
          <h3 className="pt-2 text-sm font-black text-sky-900">مجموعات البدائل</h3>
          {summary.groups.map(group => (
            <p
              key={group.id}
              data-testid="condition-group"
              className="break-words rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-950"
            >
              {/* اسم المجموعة كما سمّته المؤسسة في إعداد البرنامج */}
              <b data-testid="condition-group-label" className="mb-1 block text-sm text-sky-950">
                {group.label?.trim() || "مجموعة بدائل بلا اسم"}
              </b>
              <span className={`${chip} border-sky-300 bg-white`}>
                {GROUP_MODE_LABELS_AR[group.mode]}
                {group.k ? (
                  <>
                    {" "}
                    (<span dir="ltr">{group.k}</span>)
                  </>
                ) : null}
              </span>{" "}
              <b>{GROUP_RESULT_LABELS_AR[group.result]}</b>
              {group.emptyPolicyApplied && (
                <> · لم ينطبق أي عضو: {EMPTY_GROUP_POLICY_LABELS_AR[group.emptyPolicyApplied]}</>
              )}
              <span className="block">{group.explanationAr}</span>
            </p>
          ))}
        </section>
      ) : null}
    </section>
  );
}
