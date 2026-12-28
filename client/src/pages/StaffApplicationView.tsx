import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  FileText,
  Loader2,
  MessageSquareText,
  ShieldAlert,
} from "lucide-react";
import { useLocation, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { DecisionCode } from "@/components/DecisionCode";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import {
  newIdempotencyKey,
  SOD_FALLBACK_NOTE,
  statusMeta,
  workflowStopsFromError,
  ACCESS_LOGGED_QUERY_OPTIONS,
} from "@/lib/support";
import { parseAmountInput } from "@/lib/amountInput";
import { BenefitProposalPanel, MoneyText } from "@/components/BenefitProposalPanel";
import { BenefitGovernancePanel } from "@/components/BenefitGovernancePanel";
import {
  ActionBar,
  ActionBarSpacer,
  ActionSheet,
  DeadlineBadge,
  StatusCard,
  StopReasonList,
} from "@/components/workflow";
import {
  EVALUATION_OUTCOME_LABELS_AR,
  arabicSafeText,
  authoredText,
  ROUND_OUTCOME_LABELS_AR,
  ROUND_RESULT_LABELS_AR,
  DOCUMENT_TYPE_LABELS_AR,
  DECISION_RESULT_LABELS_AR,
} from "@shared/presentationLabels";
import { type Permission, hasAnyPermission, hasPermission } from "@shared/permissions";
import {
  type Axes,
  type AxesRow,
  type DeliberationStatus,
  axesFromRow,
  INITIAL_AXES,
} from "@shared/workflow/axes";
import type { RoundOutcome, RoundResultCategory } from "@shared/workflow/deliberation";
import { type DecisionResult, isFinalDecisionResult } from "@shared/workflow/legacyState";
import { isDecisionLockedState } from "@shared/workflow/queues";
import { riyadhDateTimeText, safeReason } from "@shared/workflow/applicantStatus";
import { stopReasonStaffMessage } from "@shared/workflow/stopReasons";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { VOTE_SCORE_MAPPING, voteCategoryScore } from "@shared/workflow/votePolicy";
import { LoadingState, ErrorState, EmptyState } from "@/components/states";
import { PageShell } from "@/pages/UsersManagement";

/** حقول التحقق الرقمية: تُحفظ أرقامًا، ولوحتها رقمية على الجوال. */
const NUMERIC_REVIEW_KEYS = [
  "monthlyIncome",
  "dependents",
  "age",
  "rentAmount",
  "rentArrears",
  "requestedAmount",
];
/** أسماء المستندات من الملف المشترك. */ const documentLabel: Readonly<Record<string, string>> =
  DOCUMENT_TYPE_LABELS_AR;
const proxyCapacityLabel: Record<string, string> = {
  relative: "قريب",
  guardian: "ولي أو وصي",
  social_worker: "أخصائي اجتماعي",
  other: "صفة أخرى",
};
/** صلاحيات القراءة الكاملة للموظف (نطاق دراسة الحالة أو اللجنة أو الكل)؛ الخادم يحدد النطاق الفعلي لكل طلب. */
const STAFF_READ_PERMISSIONS: readonly Permission[] = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
];
/** شروحات فصل الواجبات تُعرض قبل الضغط؛ الخادم يرفض بالقاعدة نفسها مهما أظهرت الواجهة. */
const separationNotes = {
  party:
    "لا يجوز لصاحب الطلب أو لمن أدخله بالنيابة عنه أن يتحقق منه أو يقرر فيه أو يتعامل مع منفعته. يلزم موظف آخر لا صلة له بالطلب.",
  researcher:
    "درستَ هذا الطلب بصفتك باحثًا؛ التوصية منفصلة عن القرار، فيسجل القرار رئيس اللجنة أو غيره ممن لم يدرس الحالة.",
  // شق قابل (reopen_by_decision_party): تنبيه لا مانع، والخادم يقرر بالاحتياطي.
  decider: `سجلتَ القرار الحالي بنفسك؛ الأصل أن يعيد فتحه صاحب اعتماد آخر غير صاحب القرار ولم يصوّت في جولته. ${SOD_FALLBACK_NOTE}`,
} as const;
const sodNoteClass =
  "mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-900";
/** محاور الطلب من صفه (إسقاط اللجنة بلا التمويل والدفع فيؤخذان من القيمة الأولية)؛ صف بلا محاور يعيد null ولا يُخمَّن له محور. */
function axesOf(row: unknown): Axes | null {
  try {
    return axesFromRow({
      fundingStatus: INITIAL_AXES.funding,
      paymentStatus: INITIAL_AXES.payment,
      ...(row as Partial<AxesRow>),
    } as AxesRow);
  } catch {
    return null;
  }
}
/** فرع الموظف من مخرج details: صف الطلب الكامل (فيه verifiedData)، بخلاف إسقاطي المتقدم واللجنة. */
type StaffDetails = Extract<
  inferRouterOutputs<AppRouter>["applications"]["details"],
  { application: { verifiedData: unknown } }
>;
type StaffDetailsApplication = StaffDetails["application"];
/** ما تقرؤه الصفحة من details، بحقول اختيارية: إسقاط اللجنة لا يحمل اسم المرفق ولا مساره ولا صاحب القرار ولا رسائل الأحداث. */
type DetailsView = {
  /** الملف الكامل لنطاقي casework وall (فيه verifiedData)، وnull لإسقاط اللجنة. */
  full: StaffDetails | null;
  application: Partial<StaffDetailsApplication> & {
    id: number;
    referenceCode: string;
    state: string;
  };
  documents: Array<{
    id: number;
    documentType: string;
    originalFilename?: string;
    storageUrl?: string;
    downloadPath?: string;
    verificationState: "pending" | "verified" | "rejected";
  }>;
  evaluations: Array<{
    outcome: string;
    totalScore?: string | number | null;
    explanation?: string | null;
    factorResults?: unknown;
  }>;
  decisions: Array<{ decidedByUserId?: number | null }>;
  reopenings: Array<{ id: number; status: string; requestReason: string }>;
  deadlines: Array<{ kind: string; status?: string; dueAt: Date | string }>;
  events: Array<{ id: number; createdAt: Date | string; message?: string | null }>;
};
/** يقرأ مخرج details لأي نطاق موظف دون افتراض حقول لا يعيدها الإسقاط؛ الحقل الغائب قائمة فارغة لا خطأ. */
export function detailsView(data: unknown): DetailsView | null {
  const record = data as Partial<Record<keyof DetailsView, unknown>> | null | undefined;
  if (!record || !record.application || typeof record.application !== "object") return null;
  const list = <T,>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
  return {
    full: "verifiedData" in (record.application as object) ? (data as StaffDetails) : null,
    application: record.application as DetailsView["application"],
    documents: list(record.documents),
    evaluations: list(record.evaluations),
    decisions: list(record.decisions),
    reopenings: list(record.reopenings),
    deadlines: list(record.deadlines),
    events: list(record.events),
  };
}
const legacyFieldLabel: Record<string, string> = {
  age: "عمر مقدم الطلب",
  dependents: "عدد المعالين",
  healthStatus: "الحالة الصحية",
  housingOwnership: "وضع السكن",
  monthlyIncome: "إجمالي الدخل الشهري",
  rentAmount: "قيمة الإيجار",
  rentArrears: "متأخرات الإيجار",
  requestedAmount: "المبلغ المطلوب",
  committeeVote: "نتيجة اعتماد اللجنة",
};

// ── قسم القرار (decide) ──
/** تسميات نتيجة القرار للموظف. «عدم العرض» تسمية ineligible في مسار T21. */
/** نتيجة القرار من الملف المشترك، بتسمية واحدة لكل الشاشات. */ const DECISION_RESULT_LABELS =
  DECISION_RESULT_LABELS_AR;
const NON_PRESENTATION_LABEL = "عدم العرض على اللجنة: غير مؤهل";
const APPLICANT_REASON_MIN = 20;
const APPLICANT_REASON_MAX = 500;
/** applications.decisionContext: نتيجة أحدث جولة مغلقة بلا قيم الأصوات ولا هوية المصوتين، والنتائج المسموحة من الخادم. */
export type DecisionContextView = {
  roundId: number | null;
  packageId: number | null;
  resultCategory: RoundResultCategory | null;
  outcome: RoundOutcome | null;
  scoreMapped: boolean;
  castingVoteUsed: boolean;
  allowedResults: DecisionResult[];
  decisionCode?: string | null;
  pendingDecisionCode?: string | null;
  pendingDecisionStatus?: "blocking" | "released" | "resolved" | null;
  presentationGateReachable: boolean | null;
  /** حسم: مبلغ النفقة الجدولي دون الحد الأدنى سببُ عدم العرض، بمبلغيه من مخرج التقييم. */
  belowMinimum?: { tableAmount: string | null; minimumAmount: string | null } | null;
};
type DecideInput = {
  applicationId: number;
  roundId?: number;
  result: DecisionResult;
  decisionReason: string;
  applicantReasonAr?: string;
  exceptionReason?: string;
  idempotencyKey: string;
};
type ApiError = { message: string; data?: unknown } | null;
/**
 * decide المعدّل (بلا voteSnapshot) وdecisionContext؛ يُكتبان في applications.ts.
 * النوع من العقد، ويُسنَد إليه الموجّه المستنتج بلا تحويل قسري، فأي اختلاف في المدخل أو المخرج يكسر tsc.
 */
type DecisionApi = {
  decisionContext: {
    useQuery: (
      input: { applicationId: number },
      options?: { enabled?: boolean }
    ) => { data?: DecisionContextView; isLoading: boolean; error: ApiError };
  };
  decide: {
    useMutation: (options?: { onSuccess?: () => unknown }) => {
      mutate: (input: DecideInput) => void;
      isPending: boolean;
      error: ApiError;
    };
  };
};
const decisionApi = (): DecisionApi => trpc.applications;
const decisionCodeOf = (error: unknown) =>
  (error as { data?: { workflow?: { decisionCode?: unknown } } } | null)?.data?.workflow
    ?.decisionCode;

/**
 * النتائج التي تظهر أزرارًا: ما يسمح به الخادم (القاعدة 13) مقيدًا بمحور المداولة الحالي، فلا يظهر زر يرفضه المنفّذ بـ invalid_from_state:
 * T20 (نهائي) في awaiting_decision وحدها، وT20b (طلب معلومات) فيها أو في needs_represent، وT21 (عدم العرض) بلا جولة حين لا تبلغ البوابة الحد
 * في كل مداولة تقبلها بطاقته (ومنها needs_represent بعد إعادة الفتح).
 * بعد إعادة الفتح (T22) تبقى الجولة السابقة أحدث جولة مغلقة، فلا تُعرض نتائجها النهائية حتى جولة جديدة.
 */
/** مداولات T21 من بطاقتها المشتركة: needs_represent بعد إعادة الفتح وتقييم تحت حد العرض لا طريق له لقرار نهائي غيرها. */
const NON_PRESENTATION_DELIBERATIONS: readonly string[] =
  TRANSITIONS.record_non_presentation.from.deliberation ?? [];
export function decisionChoices(
  context: DecisionContextView,
  deliberation: DeliberationStatus | null
): { results: DecisionResult[]; nonPresentation: boolean } {
  const nonPresentation =
    context.presentationGateReachable === false &&
    (deliberation === null || NON_PRESENTATION_DELIBERATIONS.includes(deliberation));
  if (nonPresentation) return { results: ["ineligible"], nonPresentation };
  const finalAllowed =
    context.roundId !== null && (deliberation === null || deliberation === "awaiting_decision");
  const moreInformationAllowed =
    context.roundId !== null &&
    (deliberation === null ||
      deliberation === "awaiting_decision" ||
      deliberation === "needs_represent");
  return {
    results: context.allowedResults.filter(result =>
      isFinalDecisionResult(result) ? finalAllowed : moreInformationAllowed
    ),
    nonPresentation,
  };
}

/**
 * تسجيل القرار من الجولة المغلقة: يحل محل حقلي الأرقام اليدويين، ويقرأ نتيجة الجولة للعرض فقط. السبب الداخلي منفصل عن سبب
 * المتقدم الذي يُعاين ثم يُؤكَّد في درج يذكر رقم الحزمة. الخادم يعيد فحص كل شيء (القواعد 1 و2 و12 و13 و11) ويرفض بما يُعرض كما هو.
 */
export function DecisionSection({
  applicationId,
  deliberation,
  decisionLocked,
  isParty,
  studiedByViewer,
  onDecided,
}: {
  applicationId: number;
  deliberation: DeliberationStatus | null;
  decisionLocked: boolean;
  isParty: boolean;
  studiedByViewer: boolean;
  onDecided: () => unknown;
}) {
  const api = decisionApi();
  const context = api.decisionContext.useQuery(
    { applicationId },
    { enabled: !decisionLocked, ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [result, setResult] = useState<DecisionResult | null>(null);
  const [decisionReason, setDecisionReason] = useState("");
  const [applicantReason, setApplicantReason] = useState("");
  const [exceptionReason, setExceptionReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const decide = api.decide.useMutation({
    onSuccess: () => {
      setKey(newIdempotencyKey());
      setConfirming(false);
      return onDecided();
    },
  });
  const ctx = context.data;
  const { results, nonPresentation } = ctx
    ? decisionChoices(ctx, deliberation)
    : { results: [] as DecisionResult[], nonPresentation: false };
  const chosen = result && results.includes(result) ? result : null;
  const final = chosen !== null && isFinalDecisionResult(chosen);
  const applicantText = applicantReason.trim();
  // يصل السبب المتقدمَ عبر safeReason المشتركة (الخط الزمني وحالة الطلب والإشعار): حرف لاتيني واحد يُسقطه كله، فلا يُرسل سبب لن يقرأه
  // (الحارس نفسه في درج الفصل في الاعتراض، ورفضه في الخادم سؤال للمالك).
  const applicantReaches = applicantText.length === 0 || safeReason(applicantText) !== null;
  const applicantOk =
    !final ||
    (applicantText.length >= APPLICANT_REASON_MIN &&
      applicantText.length <= APPLICANT_REASON_MAX &&
      applicantReaches);
  const ready =
    chosen !== null &&
    !isParty &&
    !studiedByViewer &&
    decisionReason.trim().length >= 5 &&
    applicantOk &&
    (chosen !== "exception_approved" || exceptionReason.trim().length >= 5);
  const label = (value: DecisionResult) =>
    nonPresentation ? NON_PRESENTATION_LABEL : DECISION_RESULT_LABELS[value];
  const send = () => {
    if (!chosen || !ctx || !ready) return;
    decide.mutate({
      applicationId,
      ...(nonPresentation || ctx.roundId === null ? {} : { roundId: ctx.roundId }),
      result: chosen,
      decisionReason: decisionReason.trim(),
      ...(final ? { applicantReasonAr: applicantText } : {}),
      ...(chosen === "exception_approved" ? { exceptionReason: exceptionReason.trim() } : {}),
      idempotencyKey: key,
    });
  };
  const errorCode = decisionCodeOf(decide.error);
  const score = ctx?.scoreMapped ? voteCategoryScore(ctx.resultCategory, VOTE_SCORE_MAPPING) : null;
  // رفض الخادم يظهر حيث ينظر الموظف: داخل الدرج إن كان مفتوحًا (فلا يختفي خلفه على الجوال)، وإلا تحت النموذج. ويبقى المفتاح نفسه لإعادة المحاولة.
  const sheetOpen = confirming && chosen !== null;
  // منطقة تنبيه واحدة تضم الرسالة ورمز القرار ورموز التوقف، فلا يُعلن قارئ الشاشة الرفض مرتين (StopReasonList تحمل role=alert بنفسها).
  const errorStops = decide.error
    ? Array.from(
        new Set(
          workflowStopsFromError(decide.error)
            .map(stopReasonStaffMessage)
            .filter((message): message is string => Boolean(message))
        )
      )
    : [];
  const errorBlock = decide.error && (
    <div role="alert" data-testid="decision-error" className="mt-3 space-y-2">
      <p className={sodNoteClass}>
        {decide.error.message}
        {typeof errorCode === "string" && (
          <>
            {" "}
            (<DecisionCode code={errorCode} />)
          </>
        )}
      </p>
      {errorStops.length > 0 && (
        <ul
          data-testid="stop-reasons"
          className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {errorStops.map(message => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </div>
  );
  const fieldClass =
    "mt-1 w-full rounded-xl border border-brand-200 bg-white p-3 text-sm font-normal outline-none focus:border-brand-500 disabled:opacity-60";

  return (
    <section
      data-testid="decision-section"
      className="rounded-2xl border border-brand-200 bg-brand-50 p-4 sm:p-6"
    >
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-5 w-5 shrink-0 text-brand-800" />
        <h2 className="font-black text-brand-950">قرار اللجنة من نتيجة الجولة</h2>
      </div>
      <p className="mt-1 text-xs leading-5 text-brand-900">
        يُسجَّل <b>قرار الأهلية</b> من نتيجة الجولة المغلقة لا من أرقام يدوية، ولا يحدد منفعة ولا صرفًا.
      </p>
      {isParty && (
        <p data-testid="sod-decide-party" className={sodNoteClass}>
          {separationNotes.party}
        </p>
      )}
      {studiedByViewer && (
        <p data-testid="sod-decide-researcher" className={sodNoteClass}>
          {separationNotes.researcher}
        </p>
      )}
      {decisionLocked ? (
        <p
          role="status"
          className="mt-3 rounded-xl border border-brand-200 bg-white p-3 text-sm font-bold leading-6 text-brand-900"
        >
          القرار النهائي محفوظ لهذا الطلب. لا يتغير إلا بإعادة فتح موثقة يجريها صاحب اعتماد آخر، ثم
          إحالة وجولة جديدتين.
        </p>
      ) : context.isLoading ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm text-brand-900">
          <Loader2 className="h-4 w-4 animate-spin" />
          يجري تحميل نتيجة الجولة…
        </p>
      ) : context.error ? (
        <p role="alert" className={sodNoteClass}>
          {context.error.message}
        </p>
      ) : (
        ctx && (
          <>
            {ctx.roundId !== null && ctx.resultCategory && (
              <dl
                data-testid="decision-round-result"
                className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-brand-200 bg-white p-3 text-xs"
              >
                <div className="min-w-0">
                  <dt className="text-slate-500">نتيجة الجولة</dt>
                  <dd className="mt-0.5 font-black text-slate-950">
                    {ROUND_RESULT_LABELS_AR[ctx.resultCategory]}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-slate-500">ملف العرض المصوَّت عليه</dt>
                  <dd className="mt-0.5 font-black text-slate-950">
                    رقم{" "}
                    <span dir="ltr" className="tabular-nums">
                      {ctx.packageId}
                    </span>
                  </dd>
                </div>
                {ctx.outcome && (
                  <div className="min-w-0">
                    <dt className="text-slate-500">المآل</dt>
                    <dd className="mt-0.5 font-black text-slate-950">
                      {ROUND_OUTCOME_LABELS_AR[ctx.outcome]}
                    </dd>
                  </div>
                )}
                {ctx.scoreMapped && (
                  <div className="min-w-0">
                    <dt className="text-slate-500">نقاط التصويت</dt>
                    <dd className="mt-0.5 font-black text-slate-950">
                      {score === null ? (
                        "تتوقف على الحسم"
                      ) : (
                        <>
                          <span dir="ltr" className="tabular-nums">
                            {score}
                          </span>{" "}
                          نقطة
                        </>
                      )}
                    </dd>
                  </div>
                )}
                {ctx.castingVoteUsed && (
                  <p className="col-span-2 text-brand-900">
                    حُسمت النتيجة بصوت الرئيس المرجّح وفق سياسة التصويت.
                  </p>
                )}
              </dl>
            )}
            {ctx.decisionCode && (
              <p
                data-testid="decision-code-flag"
                className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
              >
                قرار مطلوب <DecisionCode code={ctx.decisionCode} />: يتوقف عليه أثر نتيجة الجولة،
                فلا يظهر إلا ما يقبله الخادم حتى يُحسم في سجل القرارات.
              </p>
            )}
            {ctx.pendingDecisionCode && (
              <p
                data-testid="pending-decision-flag"
                className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
              >
                بند معلّق <DecisionCode code={ctx.pendingDecisionCode} />
                {ctx.pendingDecisionStatus === "released"
                  ? ": غير محسوم، وأفرجت عنه الإدارة مسارًا بشريًا، فلا يمنع اعتماد المبلغ بعد المراجعة البشرية؛ وإن أعيد حجبه عاد المنع."
                  : ctx.pendingDecisionCode === "nafaqa-minimum-amount"
                    ? ": يُسجَّل قرار الأهلية، ولا يُعتمد مبلغ النفقة الجدولي في المنفعة قبل حسم أقل مبلغ للنفقة."
                    : ": الجزء المتأثر به محجوب حتى الحسم."}
              </p>
            )}
            {ctx.roundId === null && !nonPresentation && (
              <p
                role="status"
                className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
              >
                الطلب ليس جاهزًا للقرار بعد: لا قرار بلا جولة تصويت مغلقة بنتيجة محتسبة. يحيل الباحث
                الطلب بملف عرض ثابت، ثم يفتح رئيس اللجنة التصويت ويغلقه من صفحة اللجنة.
              </p>
            )}
            {nonPresentation && (
              <p
                role="status"
                data-testid="non-presentation-reason"
                className="mt-3 rounded-lg border border-slate-200 bg-white p-2 text-xs leading-5 text-slate-700"
              >
                {ctx.belowMinimum ? (
                  <>
                    مبلغ النفقة حسب الجدول (<MoneyText value={ctx.belowMinimum.tableAmount} /> ريال)
                    دون أقل مبلغ للنفقة (
                    <MoneyText value={ctx.belowMinimum.minimumAmount} /> ريال)، فلا تستحق الأسرة
                    النفقة ولا يُعرض الطلب على اللجنة.
                  </>
                ) : (
                  "لا تبلغ درجة الطلب النقاط المطلوبة للقبول حتى بأقصى نقاط التصويت، فلا يُعرض على اللجنة."
                )}{" "}
                القرار بشري: يسجله الرئيس بسبب مكتوب ويُشعَر المتقدم بحقه في الاعتراض.
              </p>
            )}
            {ctx.roundId !== null && deliberation === "needs_represent" && (
              <p
                data-testid="decision-represent-note"
                className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
              >
                الطلب بحاجة إلى إعادة عرض: نتيجة آخر جولة للاطلاع فقط (أُعيد فتح القرار، أو انتهت
                الجولة دون نتيجة يُبنى عليها قرار). لا قرار نهائي قبل إحالة جديدة ثم جولة جديدة
                مغلقة.
              </p>
            )}
            {ctx.roundId !== null &&
              deliberation !== null &&
              deliberation !== "awaiting_decision" &&
              deliberation !== "needs_represent" && (
                <p
                  role="status"
                  className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                >
                  الطلب ليس جاهزًا للقرار بعد: لا تنتظر المداولة قرارًا الآن، فنتيجة آخر جولة للاطلاع
                  فقط.
                </p>
              )}
            {results.length > 0 && (
              <>
                <div role="radiogroup" aria-label="نتيجة القرار" className="mt-3 grid gap-2">
                  {results.map(value => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={chosen === value}
                      onClick={() => setResult(value)}
                      className={`min-h-11 rounded-xl border px-3 py-2 text-start text-sm font-black ${chosen === value ? "border-brand-800 bg-brand-900 text-white" : "border-brand-200 bg-white text-brand-950"}`}
                    >
                      {label(value)}
                    </button>
                  ))}
                </div>
                {chosen === "exception_approved" && (
                  <p
                    data-testid="exception-delegation-note"
                    className="mt-2 rounded-lg border border-amber-200 bg-white p-2 text-xs leading-5 text-amber-950"
                  >
                    اعتماد الاستثناء يشترط تفويضًا ساريًا لك بنطاق «اعتماد الاستثناء» يغطي هذا المنتج
                    والمبلغ في ملف العرض، ولا يتجاوز السقف.
                  </p>
                )}
                {chosen === "exception_approved" && (
                  <label className="mt-3 block text-xs font-bold text-brand-950">
                    سبب الاستثناء
                    <textarea
                      aria-label="سبب الاستثناء"
                      value={exceptionReason}
                      onChange={event => setExceptionReason(event.target.value)}
                      maxLength={4000}
                      className={`${fieldClass} min-h-20 border-amber-200`}
                      placeholder="سبب الاستثناء الإلزامي"
                    />
                  </label>
                )}
                <label className="mt-3 block text-xs font-bold text-brand-950">
                  سبب القرار الداخلي
                  <textarea
                    aria-label="سبب القرار الداخلي"
                    value={decisionReason}
                    onChange={event => setDecisionReason(event.target.value)}
                    maxLength={4000}
                    className={`${fieldClass} min-h-20`}
                    placeholder="للموظفين فقط: سبب القرار كما ناقشته اللجنة"
                  />
                </label>
                {final && (
                  <label className="mt-3 block text-xs font-bold text-brand-950">
                    سبب القرار للمتقدم
                    <textarea
                      aria-label="سبب القرار للمتقدم"
                      value={applicantReason}
                      onChange={event => setApplicantReason(event.target.value)}
                      maxLength={APPLICANT_REASON_MAX}
                      aria-invalid={!applicantReaches}
                      aria-describedby={applicantReaches ? undefined : "applicant-reason-latin"}
                      className={`${fieldClass} min-h-20`}
                      placeholder="بلغة بسيطة يفهمها المتقدم، بلا أسماء الموظفين ولا تفاصيل التصويت"
                    />
                    <span className="mt-1 block font-normal text-slate-600">
                      من{" "}
                      <span dir="ltr" className="tabular-nums">
                        {APPLICANT_REASON_MIN}
                      </span>{" "}
                      إلى{" "}
                      <span dir="ltr" className="tabular-nums">
                        {APPLICANT_REASON_MAX}
                      </span>{" "}
                      حرف، والمكتوب الآن{" "}
                      <span dir="ltr" className="tabular-nums">
                        {applicantText.length}
                      </span>
                      .
                    </span>
                  </label>
                )}
                {final &&
                  applicantText.length > 0 &&
                  (applicantReaches ? (
                    <div
                      data-testid="applicant-reason-preview"
                      className="mt-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm leading-6 text-sky-950"
                    >
                      <p className="text-xs font-black">هكذا يقرؤه المتقدم:</p>
                      <p className="mt-1 break-words">{applicantText}</p>
                    </div>
                  ) : (
                    <p
                      id="applicant-reason-latin"
                      role="alert"
                      data-testid="applicant-reason-latin"
                      className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
                    >
                      لن يصل هذا السبب إلى المتقدم: الحروف اللاتينية (مثل SAR أو اسم بنك أو رمز)
                      تمنع ظهوره له. اكتبه بالعربية كله، «ريال» بدل SAR، والأرقام مقبولة.
                    </p>
                  ))}
                <ActionBar
                  label="راجع القرار قبل التثبيت"
                  onAction={() => setConfirming(true)}
                  disabled={!ready}
                  busy={decide.isPending}
                  describedBy={final && !applicantReaches ? "applicant-reason-latin" : undefined}
                />
              </>
            )}
            {!sheetOpen && errorBlock}
          </>
        )
      )}
      <ActionSheet
        open={sheetOpen}
        onOpenChange={setConfirming}
        title="تأكيد القرار"
        description="راجع النتيجة والنص الذي سيصل إلى المتقدم. القرار يُكتب في سجل لا يُحذف."
      >
        {chosen && (
          <div className="space-y-3 text-sm">
            <p>
              <b>النتيجة:</b> {label(chosen)}
            </p>
            {ctx?.packageId != null && !nonPresentation && (
              <p>
                <b>على ملف العرض:</b> رقم{" "}
                <span dir="ltr" className="tabular-nums">
                  {ctx.packageId}
                </span>
                {ctx.resultCategory ? ` (${ROUND_RESULT_LABELS_AR[ctx.resultCategory]})` : ""}
              </p>
            )}
            {final && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 leading-6 text-sky-950">
                <p className="text-xs font-black">نص المتقدم:</p>
                <p className="mt-1 break-words">{applicantText}</p>
              </div>
            )}
            {errorBlock}
            <button
              type="button"
              onClick={send}
              disabled={!ready || decide.isPending}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 py-3 text-sm font-black text-white disabled:opacity-50"
            >
              {decide.isPending && <Loader2 className="h-4 w-4 animate-spin" />}ثبّت القرار
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="min-h-11 w-full rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700"
            >
              رجوع للتعديل
            </button>
          </div>
        )}
      </ActionSheet>
    </section>
  );
}

/**
 * عرض الموظف لصفحة الطلب (/application/:id)، ويعرض محاور الطلب
 * (StatusCard للموظف) وسبب التوقف، ويقرأ قوائم الحالات من shared/workflow/queues.ts.
 * قسم القرار يقرأ نتيجة الجولة المغلقة من applications.decisionContext بدل حقلي الأرقام اليدويين. ApplicationDetail.tsx
 * يوجّه إليه من يحمل قراءة الموظف.
 */
export default function StaffApplicationView() {
  const [, setLocation] = useLocation();
  const [, params] = useRoute("/application/:id");
  const { user } = useAuth();
  const applicationId = Number(params?.id);
  const details = trpc.applications.details.useQuery(
    { applicationId },
    { enabled: Number.isFinite(applicationId), ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  // مفتاح منع تكرار لكل نموذج كاتب: يبقى عند إعادة المحاولة، ويتجدد بعد النجاح، فالضغطة المزدوجة على الجوال لا تكرر الإجراء.
  const [keys, setKeys] = useState(() => ({
    verify: newIdempotencyKey(),
    reopen: newIdempotencyKey(),
  }));
  const renewKey = (form: keyof typeof keys) =>
    setKeys(previous => ({ ...previous, [form]: newIdempotencyKey() }));
  const verify = trpc.applications.verify.useMutation({
    onSuccess: () => {
      renewKey("verify");
      return details.refetch();
    },
  });
  const reopenDecision = trpc.applications.reopenDecision.useMutation({
    onSuccess: () => {
      renewKey("reopen");
      return details.refetch();
    },
  });
  const [reviewNote, setReviewNote] = useState("");
  const [verifiedData, setVerifiedData] = useState<Record<string, string>>({});
  const rawReviewValues = useRef<Record<string, string>>({});
  const [documentChecks, setDocumentChecks] = useState<
    Record<number, "pending" | "verified" | "rejected">
  >({});
  const [reopenReason, setReopenReason] = useState("");
  const can = (permission: Permission) => hasPermission(user, permission);
  const isStaff = hasAnyPermission(user, STAFF_READ_PERMISSIONS);
  const canVerify = isStaff && can("casework.verify");
  const canDecide = isStaff && can("decision.record");
  const canReopen = isStaff && can("decision.reopen");
  const canSeeBenefit = isStaff && can("benefit.read");
  // details يعيد لكل نطاق إسقاطه: الموظف (casework وall) الملف كاملًا، واللجنة صفًا مختزلًا وأحداثًا بلا رسائل ولا مرفقات.
  const view = detailsView(details.data);
  const full = view?.full ?? null;
  const application = view?.application;

  useEffect(() => {
    if (!application) return;
    const source = (application.verifiedData ?? application.applicantData ?? {}) as Record<
      string,
      unknown
    >;
    rawReviewValues.current = Object.fromEntries(
      Object.entries(source)
        .filter(([, value]) => typeof value === "string" || typeof value === "number")
        .map(([key, value]) => [key, String(value)])
    );
    setVerifiedData(
      Object.fromEntries(
        Object.entries(rawReviewValues.current).map(([key, value]) => [
          key,
          arabicSafeText(value, "قيمة مسجلة"),
        ])
      )
    );
  }, [application?.id]);

  const shell = (title: string, subtitle: string, body: React.ReactNode) => (
    <PageShell title={title} subtitle={subtitle}>
      <div className="min-w-0 space-y-3">{body}</div>
    </PageShell>
  );
  if (details.isLoading)
    return shell("طلب الدعم", "جارٍ تحميل الطلب", <LoadingState label="جارٍ تحميل الطلب" />);
  if (details.error?.data?.code === "FORBIDDEN")
    return shell(
      "طلب الدعم",
      "لا يمكنك عرض هذا الطلب",
      <section
        role="alert"
        className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center text-amber-950"
      >
        <ShieldAlert className="mx-auto h-7 w-7 text-amber-700" />
        <h2 className="mt-2 font-black">لا يمكنك عرض هذا الطلب</h2>
        <p className="mt-2 text-sm leading-6">{details.error.message}</p>
        <button
          onClick={() => setLocation(homePathFor(user))}
          className="mt-4 min-h-11 w-full rounded-xl bg-amber-800 px-4 text-sm font-black text-white"
        >
          العودة إلى صفحتي
        </button>
      </section>
    );
  if (details.error)
    return shell(
      "طلب الدعم",
      "تعذّر تحميل الطلب",
      <ErrorState
        message={details.error.message || "تعذّر تحميل الطلب. حاول مرة أخرى."}
        onRetry={() => void details.refetch()}
      />
    );
  if (!details.data || !application)
    return shell("طلب الدعم", "الطلب غير موجود", <EmptyState message="تعذر العثور على الطلب." />);

  const { documents, evaluations, decisions, reopenings, events } = view!;
  const openCompletionDue =
    view!.deadlines.find(
      item => item.kind === "completion" && (item.status === undefined || item.status === "open")
    )?.dueAt ?? null;
  const state = statusMeta[application.state] ?? statusMeta.draft;
  const lastEvaluation = evaluations[0];
  // قوائم الحالات من shared/workflow/queues.ts («مصدر قوائم الحالات»)، لا نسخة محلية.
  const decisionLocked = isDecisionLockedState(application.state);
  const axes = axesOf(application);
  const stopReasonCode = (application as { stopReasonCode?: string | null }).stopReasonCode ?? null;
  const activeReopening = reopenings.find(item => item.status === "open");
  const labelForReviewField = (key: string) =>
    (Array.isArray(lastEvaluation?.factorResults)
      ? lastEvaluation.factorResults.find(
          (factor: { factorId: string; label: string }) => factor.factorId === key
        )?.label
      : undefined) ??
    legacyFieldLabel[key] ??
    "بيان إضافي من دراسة الطلب";
  const storedReviewValue = (key: string, value: string) => {
    const original = rawReviewValues.current[key];
    return original && arabicSafeText(original, "قيمة مسجلة") === value ? original : value;
  };
  // الأرقام بقارئ المبالغ المشترك (الأرقام العربية والفارسية وفاصل الآلاف)، لا بـ Number الذي يعيد NaN للأرقام العربية فيُحفظ null بصمت.
  // الفارغ يبقى 0 كما كان، وما لا يُقرأ رقمًا يمنع الحفظ برسالة.
  const reviewNumberOf = (key: string, value: string) =>
    value.trim() ? parseAmountInput(storedReviewValue(key, value)).value : 0;
  const invalidNumericKeys = Object.entries(verifiedData)
    .filter(
      ([key, value]) =>
        NUMERIC_REVIEW_KEYS.includes(key) && reviewNumberOf(key, value) === undefined
    )
    .map(([key]) => key);
  const verifiedNumericData = Object.fromEntries(
    Object.entries(verifiedData).map(([key, value]) => [
      key,
      NUMERIC_REVIEW_KEYS.includes(key)
        ? reviewNumberOf(key, value)
        : storedReviewValue(key, value),
    ])
  );
  const viewerId = user?.id;
  const isParty =
    viewerId !== undefined &&
    (viewerId === application.applicantUserId || viewerId === application.submittedByUserId);
  const studiedByViewer = viewerId !== undefined && viewerId === application.assignedCaseWorkerId;
  const decidedByViewer = viewerId !== undefined && viewerId === decisions[0]?.decidedByUserId;
  const readOnlyStaff =
    isStaff &&
    !canVerify &&
    !canDecide &&
    !canReopen &&
    !hasAnyPermission(user, ["benefit.propose", "benefit.review", "benefit.approve"]);
  const proxyCapacity = application.proxyCapacity
    ? (proxyCapacityLabel[application.proxyCapacity] ?? "صفة مسجلة")
    : "صفة مسجلة";
  const proxyNote = application.submittedByUserId
    ? viewerId === application.submittedByUserId
      ? `أدخلتَ هذا الطلب بالنيابة عن المستفيد بصفة «${proxyCapacity}».`
      : viewerId === application.applicantUserId
        ? `قُدّم هذا الطلب نيابةً عنك بصفة «${proxyCapacity}»، وأنت صاحب الطلب وتتابعه من حسابك.`
        : `قُدّم هذا الطلب بالنيابة عن المستفيد بصفة «${proxyCapacity}» (مدخل الطلب: حساب رقم ${application.submittedByUserId}).`
    : null;
  const saveVerification = () =>
    verify.mutate({
      applicationId,
      verifiedData: verifiedNumericData,
      note: reviewNote || "تمت مراجعة البيانات والمستندات الأولية.",
      documentChecks: documents.map(document => ({
        documentId: document.id,
        verificationState: documentChecks[document.id] ?? document.verificationState,
      })),
      idempotencyKey: keys.verify,
    });
  const saveReopening = () =>
    reopenDecision.mutate({ applicationId, reason: reopenReason, idempotencyKey: keys.reopen });
  const verifyBlocked =
    isParty ||
    decisionLocked ||
    verify.isPending ||
    invalidNumericKeys.length > 0 ||
    Object.values(documentChecks).some(value => value === "pending");
  // إجراء رئيسي ثابت واحد في الشريط السفلي: القرار لرئيس اللجنة (يرسمه DecisionSection)، وإلا اعتماد التحقق للباحث. من يحمل الدورين يبقى زر التحقق في كتلته.
  const verifyHint = isParty
    ? "لا يجوز لك التحقق من طلب أنت طرف فيه"
    : decisionLocked
      ? "الطلب في حالة نهائية؛ يلزم إعادة فتح موثقة"
      : verify.isPending
        ? undefined
        : invalidNumericKeys.length
          ? "صحّح الأرقام المعلّمة أولًا"
          : "حدّد حالة المرفقات المعلّقة أولًا";
  const verifyInBar = canVerify && !canDecide;
  const pendingDocuments = documents.filter(
    document => (documentChecks[document.id] ?? document.verificationState) === "pending"
  ).length;
  const outcomeLabel = (outcome: string) =>
    (EVALUATION_OUTCOME_LABELS_AR as Readonly<Record<string, string>>)[outcome] ??
    EVALUATION_OUTCOME_LABELS_AR.needs_review;
  const evaluationSummary = lastEvaluation
    ? `${outcomeLabel(lastEvaluation.outcome)} · ${lastEvaluation.totalScore ?? 0}`
    : "لا توجد نتيجة بعد";
  const heading = `طلب ${application.referenceCode}`;
  const subtitle = `${application.supportTypeName ?? "طلب دعم"} · المعيار رقم ${application.selectedPolicyVersionId ?? "—"}`;

  const verifyBlock = canVerify && (
    <section
      data-testid="verify-section"
      className="rounded-2xl border border-slate-200 bg-white p-4"
    >
      <h2 className="font-black">تحقق دارس الحالة</h2>
      {isParty && (
        <p data-testid="sod-verify" className={sodNoteClass}>
          {separationNotes.party}
        </p>
      )}
      <p className="mt-1 text-xs leading-5 text-slate-500">
        صحّح ما تؤيده الوثائق ثم أعد الاحتساب بالقيم المعتمدة.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
        {Object.entries(verifiedData).map(([key, value]) => (
          <label key={key} className="block min-w-0 text-xs font-bold text-slate-600">
            <span>{labelForReviewField(key)}</span>
            <input
              value={value}
              onChange={event =>
                setVerifiedData(previous => ({ ...previous, [key]: event.target.value }))
              }
              disabled={isParty}
              inputMode={NUMERIC_REVIEW_KEYS.includes(key) ? "decimal" : undefined}
              dir={NUMERIC_REVIEW_KEYS.includes(key) ? "ltr" : undefined}
              aria-invalid={invalidNumericKeys.includes(key) || undefined}
              className="mt-1 h-11 w-full rounded-lg border border-slate-200 px-3 text-sm disabled:opacity-60"
            />
            {invalidNumericKeys.includes(key) && (
              <span role="alert" className="mt-1 block text-xs font-bold text-rose-700">
                اكتب رقمًا، مثل 1,500 أو ١٥٠٠.
              </span>
            )}
          </label>
        ))}
      </div>
      <textarea
        aria-label="ملاحظات التحقق"
        value={reviewNote}
        onChange={event => setReviewNote(event.target.value)}
        className="mt-3 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-brand-500"
        placeholder="ملاحظات التحقق وأسباب التصحيح"
      />
      {decisionLocked && (
        <p className="mt-3 text-xs leading-5 text-amber-800">
          الطلب في حالة نهائية؛ لا يعدل التحقق إلا بعد إعادة فتح قرار موثقة.
        </p>
      )}
      {verify.error && (
        <p role="alert" className={sodNoteClass}>
          {verify.error.message}
        </p>
      )}
      {pendingDocuments > 0 && (
        <p className="mt-2 text-xs leading-5 text-slate-500">
          {pendingDocuments} من المرفقات بانتظار التحقق؛ راجعها في «المرفقات» أدناه.
        </p>
      )}
      {!verifyInBar && (
        <button
          onClick={saveVerification}
          disabled={verifyBlocked}
          className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-200 bg-brand-50 py-3 text-sm font-black text-brand-800 disabled:opacity-50"
        >
          {verify.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          اعتماد التحقق وإعادة الحساب
        </button>
      )}
    </section>
  );

  const reopenBlock = canReopen && (
    <section
      data-testid="reopen-section"
      className="rounded-2xl border border-amber-200 bg-amber-50 p-4"
    >
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-5 w-5 text-amber-800" />
        <h2 className="font-black text-amber-950">إعادة فتح قرار موثقة</h2>
      </div>
      <p className="mt-1 text-xs leading-5 text-amber-900">
        لا يحذف القرار السابق؛ يعيد الطلب إلى المراجعة ويحفظ السبب حتى قرار بديل موثق.
      </p>
      <details className="mt-1">
        <summary className="flex min-h-11 cursor-pointer items-center text-xs font-black text-amber-950">
          أثر إعادة الفتح
        </summary>
        <ul
          data-testid="reopen-effects"
          className="list-inside list-disc space-y-1 pb-2 text-xs leading-5 text-amber-900"
        >
          <li>
            تُبطَل اقتراحات المنفعة النشطة واعتماداتها، وتُلغى المنحة إن تحددت؛ ويلزم اقتراح جديد بعد
            القرار البديل.
          </li>
          <li>
            يعود التحقق إلى إعادة الدراسة، وتصير المداولة «تحتاج إعادة عرض»: لا قرار بديل قبل إحالة
            جديدة بملف عرض جديد وجولة تصويت جديدة.
          </li>
          <li>
            لا يعيد الفتح صاحب القرار ولا من صوّت في جولته، إلا حين لا يوجد صاحب صلاحية مستقل متاح
            فيُسجَّل استثناءً معلنًا.
          </li>
        </ul>
      </details>
      {isParty && (
        <p data-testid="sod-reopen-party" className={sodNoteClass}>
          {separationNotes.party}
        </p>
      )}
      {decisionLocked && decidedByViewer && (
        <p
          data-testid="sod-reopen-decider"
          className="mt-3 rounded-lg border border-amber-300 bg-white p-2 text-xs font-bold leading-5 text-amber-950"
        >
          {separationNotes.decider}
        </p>
      )}
      {activeReopening ? (
        <div className="mt-3 rounded-xl border border-amber-200 bg-white p-3 text-sm text-amber-950">
          <b>إعادة فتح نشطة</b>
          <p className="mt-1 leading-6">{activeReopening.requestReason}</p>
          <p className="mt-2 text-xs">
            أكمل إعادة الدراسة، ثم إحالة جديدة وجولة تصويت جديدة، ثم يُسجَّل قرار بديل يغلق هذا السجل.
          </p>
        </div>
      ) : decisionLocked ? (
        <>
          <textarea
            aria-label="سبب إعادة الفتح"
            value={reopenReason}
            onChange={event => setReopenReason(event.target.value)}
            className="mt-3 min-h-20 w-full rounded-xl border border-amber-200 bg-white p-3 text-sm outline-none focus:border-amber-500"
            placeholder="سبب إعادة الفتح: واقعة جديدة أو خطأ موثق أو اعتراض يستوجب الدراسة"
          />
          {reopenDecision.error && (
            <div className="mt-3 space-y-2">
              <p role="alert" className={sodNoteClass}>
                {reopenDecision.error.message}
              </p>
              <StopReasonList
                stops={workflowStopsFromError(reopenDecision.error)}
                audience="staff"
              />
            </div>
          )}
          <button
            onClick={saveReopening}
            disabled={isParty || reopenDecision.isPending || reopenReason.trim().length < 20}
            className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-800 py-3 text-sm font-black text-white disabled:opacity-50"
          >
            {reopenDecision.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldAlert className="h-4 w-4" />
            )}
            فتح المراجعة الموثقة
          </button>
        </>
      ) : (
        <p className="mt-3 text-sm leading-6 text-amber-900">
          تظهر إعادة الفتح بعد حفظ قرار نهائي فقط.
        </p>
      )}
      {reopenings.length > 0 && (
        <div className="mt-3 space-y-2">
          {reopenings.map(item => (
            <div
              key={item.id}
              className="rounded-xl border border-amber-100 bg-white p-3 text-xs text-slate-700"
            >
              <b>{item.status === "open" ? "مفتوحة" : "مغلقة بقرار بديل"}</b>
              <p className="mt-1 leading-5">{item.requestReason}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return shell(
    heading,
    subtitle,
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`w-fit rounded-full px-3 py-1.5 text-xs font-black ${state.className}`}>
          {state.label}
        </span>
      </div>
      {proxyNote && (
        <p
          data-testid="proxy-note"
          className="rounded-xl bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
        >
          {proxyNote}
          {application.proxyCapacityNote ? (
            <>
              {" "}
              توضيح الصفة:{" "}
              <bdi className="break-words">
                {authoredText(application.proxyCapacityNote, "توضيح مسجل")}
              </bdi>
            </>
          ) : null}
        </p>
      )}
      {openCompletionDue && (
        <p
          data-testid="staff-completion-deadline"
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-200 bg-white p-3 text-sm font-bold text-amber-950"
        >
          طلب استكمال مفتوح بانتظار المتقدم: <DeadlineBadge dueAt={openCompletionDue} />
        </p>
      )}
      {stopReasonCode && (
        <p
          data-testid="staff-stop-reason"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
        >
          سبب التوقف: {stopReasonStaffMessage(stopReasonCode)}
        </p>
      )}
      {axes && <StatusCard audience="staff" axes={axes} />}
      {readOnlyStaff && (
        <p
          role="status"
          className="rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold leading-6 text-slate-700"
        >
          عرض للاطلاع فقط: يسمح دورك بقراءة الطلب ومرفقاته وسجله دون تحقق أو قرار أو تعامل مع
          المنفعة.
        </p>
      )}
      {verifyBlock}
      {canDecide && (
        <DecisionSection
          applicationId={applicationId}
          deliberation={axes?.deliberation ?? null}
          decisionLocked={decisionLocked}
          isParty={isParty}
          studiedByViewer={studiedByViewer}
          onDecided={() => details.refetch()}
        />
      )}
      {reopenBlock}
      <Fold
        testId="section-evaluation"
        title="نتيجة التقييم"
        summary={evaluationSummary}
        icon={<ClipboardCheck className="h-5 w-5 text-brand-700" />}
      >
        {lastEvaluation ? (
          <>
            <div className="flex items-end justify-between rounded-xl bg-slate-50 p-3">
              <div>
                <p className="text-sm font-bold text-slate-500">النتيجة</p>
                <p className="mt-1 text-xl font-black">{outcomeLabel(lastEvaluation.outcome)}</p>
              </div>
              <p className="text-3xl font-black text-brand-800">{lastEvaluation.totalScore ?? 0}</p>
            </div>
            <p className="mt-3 text-sm leading-7 text-slate-600">{lastEvaluation.explanation}</p>
            <div className="mt-3 space-y-2">
              {Array.isArray(lastEvaluation.factorResults) &&
                lastEvaluation.factorResults.map(
                  (factor: {
                    factorId: string;
                    label: string;
                    score: number | null;
                    maxScore: number;
                    explanation: string;
                  }) => (
                    <div key={factor.factorId} className="rounded-xl border border-slate-100 p-3">
                      <div className="flex justify-between gap-4 text-sm font-bold">
                        <span>{factor.label}</span>
                        <span>
                          {factor.score ?? "—"} / {factor.maxScore}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-5 text-slate-500">{factor.explanation}</p>
                    </div>
                  )
                )}
            </div>
          </>
        ) : (
          <p className="text-sm text-slate-500">لا توجد نتيجة محفوظة بعد.</p>
        )}
      </Fold>
      <Fold
        testId="section-attachments"
        title="المرفقات"
        summary={
          documents.length
            ? `${documents.length}${pendingDocuments ? ` · ${pendingDocuments} بانتظار التحقق` : ""}`
            : "لا توجد"
        }
        icon={<FileText className="h-5 w-5 text-slate-400" />}
      >
        <div className="space-y-2">
          {documents.length ? (
            documents.map(document => (
              <div key={document.id} className="rounded-xl bg-slate-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {(document.storageUrl ?? document.downloadPath) ? (
                    <a
                      href={document.storageUrl ?? document.downloadPath}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-11 min-w-0 items-center break-words text-sm font-bold text-brand-800 underline underline-offset-4"
                    >
                      {documentLabel[document.documentType] ?? "مرفق مسجل"} —{" "}
                      <bdi className="min-w-0 break-all">
                        {authoredText(document.originalFilename, "اسم مرفق مسجل")}
                      </bdi>
                    </a>
                  ) : (
                    <span
                      data-testid="document-no-file"
                      className="min-w-0 break-words text-sm font-bold text-slate-700"
                    >
                      {documentLabel[document.documentType] ?? "مرفق مسجل"} —{" "}
                      {document.verificationState === "verified"
                        ? "تم التحقق"
                        : document.verificationState === "rejected"
                          ? "مرفوض"
                          : "بانتظار التحقق"}
                      <span className="block text-xs font-normal text-slate-500">
                        لا يُفتح المستند نفسه لنطاق اللجنة.
                      </span>
                    </span>
                  )}
                  {canVerify && !isParty && (
                    <select
                      aria-label="حالة تحقق المرفق"
                      value={documentChecks[document.id] ?? document.verificationState}
                      onChange={event =>
                        setDocumentChecks(previous => ({
                          ...previous,
                          [document.id]: event.target.value as "pending" | "verified" | "rejected",
                        }))
                      }
                      className="min-h-11 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-bold"
                    >
                      <option value="pending">بانتظار التحقق</option>
                      <option value="verified">تم التحقق</option>
                      <option value="rejected">مرفوض</option>
                    </select>
                  )}
                </div>
              </div>
            ))
          ) : (
            <p className="text-sm text-slate-500">لا توجد مرفقات.</p>
          )}
        </div>
      </Fold>
      {canSeeBenefit && (
        <Fold
          testId="section-benefit"
          title="المنفعة والاعتماد"
          summary="الاقتراح والحوكمة"
          icon={<ShieldAlert className="h-5 w-5 text-slate-400" />}
        >
          <div className="space-y-3">
            <BenefitProposalPanel
              applicationId={applicationId}
              policyVersionId={application.selectedPolicyVersionId ?? null}
              onUpdated={() => details.refetch()}
              viewer={user}
              parties={full?.application}
            />
            <BenefitGovernancePanel
              applicationId={applicationId}
              onUpdated={() => details.refetch()}
              viewer={user}
              parties={full?.application}
            />
          </div>
        </Fold>
      )}
      <Fold
        testId="section-events"
        title="سجل الطلب"
        summary={events.length ? `${events.length} حدث` : "لا توجد أحداث"}
        icon={<MessageSquareText className="h-5 w-5 text-slate-400" />}
      >
        <div className="space-y-4">
          {events.length ? (
            events.map(event => (
              <div key={event.id} className="border-r-2 border-brand-200 pr-3">
                <p className="text-sm font-bold">
                  {arabicSafeText(event.message, "تفصيل حدث مسجل في سجل الطلب")}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {riyadhDateTimeText(new Date(event.createdAt))}
                </p>
              </div>
            ))
          ) : (
            <p className="text-sm text-slate-500">لا توجد أحداث مسجلة.</p>
          )}
        </div>
      </Fold>
      {verifyInBar && (
        <ActionBar
          label="اعتماد التحقق وإعادة الحساب"
          onAction={saveVerification}
          disabled={verifyBlocked}
          busy={verify.isPending}
          missing={verify.error ? [verify.error.message] : []}
          hint={verifyBlocked && !verify.error ? verifyHint : undefined}
        />
      )}
      <ActionBarSpacer />
    </>
  );
}

/** قسم مطوي بسطر ملخص (عنوان وقيمة قصيرة) يفتحه المستخدم عند الحاجة؛ المحتوى يبقى في الصفحة فلا يضيع على الموظف. */
function Fold({
  testId,
  title,
  summary,
  icon,
  children,
}: {
  testId: string;
  title: string;
  summary: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <details data-testid={testId} className="group rounded-2xl border border-slate-200 bg-white">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="font-black">{title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs font-bold text-slate-500">
          {summary}
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
        </span>
      </summary>
      <div className="border-t border-slate-100 p-4">{children}</div>
    </details>
  );
}
