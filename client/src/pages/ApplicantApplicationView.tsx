import { ApplicantHeader } from "@/components/ApplicantHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import React, { useState } from "react";
import {
  ChevronDown,
  ClipboardList,
  FilePlus2,
  Loader2,
  RotateCcw,
  Scale,
  ShieldAlert,
  Undo2,
} from "lucide-react";
import { Link, useLocation, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { ActionSheet, DeadlineBadge, StatusCard } from "@/components/workflow";
import {
  APPEAL_STATUS_LABELS_AR,
  APPEAL_TYPE_APPLICANT_LABELS_AR,
  arabicSafeText,
  DOCUMENT_TYPE_LABELS_AR,
} from "@shared/presentationLabels";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import {
  isResubmittableDecisionResult,
  type AppealStatus,
  type AppealType,
} from "@shared/workflow/appeals";
import type { ApplicantStatus, ApplicantStatusCode } from "@shared/workflow/applicantStatus";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  APPLICANT_DECISION_RESULT_LABEL,
  applicantApi,
  availableKeysOf,
  isStagedForOpenRequest,
  RiyadhDateTime,
  toApplicantDetail,
} from "@/lib/applicantWorkflow";

/** أسماء المستندات من الملف المشترك. */ const documentLabel: Readonly<Record<string, string>> =
  DOCUMENT_TYPE_LABELS_AR;
const verificationLabel: Record<string, string> = {
  pending: "قيد المراجعة",
  verified: "تم التحقق",
  rejected: "يحتاج بديلًا",
};
const proxyCapacityLabel: Record<string, string> = {
  relative: "قريب",
  guardian: "ولي أو وصي",
  social_worker: "أخصائي اجتماعي",
  other: "صفة أخرى",
};
/** بديل احتياطي لظهور زر السحب إن لم يجب workflow.available بعد (T03: مقدَّم وقبل التصويت). الخادم يرفض غير ذلك. */
const WITHDRAWABLE_CODES = new Set<ApplicantStatusCode>([
  "received",
  "under_review",
  "completion_required",
]);
/** العبارات التي صدر فيها قرار نهائي، فيُعرض سطر نتيجة آخر قرار وتاريخه. */
const DECIDED_CODES = new Set<ApplicantStatusCode>([
  "decided",
  "approved_amount_in_approval",
  "approved_awaiting_disbursement",
  "reverification_due",
  "appeal_in_review",
]);
/** العبارات التي وُوفق فيها على الطلب: طريق الاعتراض فيها رابط ثانوي لا إجراء تالٍ. */
const APPROVED_CODES = new Set<ApplicantStatusCode>([
  "approved_amount_in_approval",
  "approved_awaiting_disbursement",
]);
const WITHDRAW_REASON_MIN = 5;
const WITHDRAW_REASON_MAX = 500;
const card = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";

// ── الإجراء التالي للاعتراض وإعادة التقديم ──
/** إجراءا القراءة (appeals.mine وapplications.resubmissionContext) بأنواع AppRouter؛ إن غاب أحدهما عن كائن trpc (محاكاة اختبار جزئية لصفحة أخرى) يُستعمل بديل خامل بلا بيانات. */
type Api = typeof trpc;
const IDLE_QUERY = {
  useQuery: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  }),
};
const appealsMineQuery = () =>
  ((trpc as unknown as { appeals?: { mine?: unknown } }).appeals?.mine ??
    IDLE_QUERY) as Api["appeals"]["mine"];
const resubmissionContextQuery = () =>
  ((trpc as unknown as { applications?: { resubmissionContext?: unknown } }).applications
    ?.resubmissionContext ?? IDLE_QUERY) as Api["applications"]["resubmissionContext"];
/** صف appeals.mine كما يُعرض هنا: قائمة سماح بالمفاتيح المقروءة وحدها، فلا يُعرض حقل غيرها ولو أعاده الخادم (لا هوية المراجع ولا الفصل الداخلي). */
type MyAppealView = {
  appealId: number;
  type: AppealType;
  status: AppealStatus;
  filedAt: string | Date;
  filedOnBehalf: boolean;
  resolvedAt: string | Date | null;
  applicantReasonAr: string | null;
};
function myAppealsOf(value: unknown, applicationId: number): MyAppealView[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      row =>
        row &&
        typeof row === "object" &&
        (row as { applicationId?: unknown }).applicationId === applicationId &&
        Object.hasOwn(APPEAL_TYPE_APPLICANT_LABELS_AR, String((row as { type?: unknown }).type)) &&
        Object.hasOwn(APPEAL_STATUS_LABELS_AR, String((row as { status?: unknown }).status))
    )
    .map(row => {
      const item = row as Record<string, unknown>;
      return {
        appealId: Number(item.appealId),
        type: item.type as AppealType,
        status: item.status as AppealStatus,
        filedAt: item.filedAt as string | Date,
        filedOnBehalf: item.filedOnBehalf === true,
        resolvedAt: (item.resolvedAt as string | Date | null) ?? null,
        applicantReasonAr:
          typeof item.applicantReasonAr === "string" ? item.applicantReasonAr : null,
      };
    });
}
const APPEAL_OUTCOME_SENTENCE_AR: Partial<Record<AppealStatus, string>> = {
  accepted: "قُبل اعتراضك، وأُعيد فتح القرار لدراسة طلبك من جديد.",
  rejected: "رُفض اعتراضك، وبقي القرار كما هو.",
};

function ErrorBox({
  message,
  stops,
}: {
  message?: string | null;
  stops: readonly StopReasonCode[];
}) {
  if (stops.length || !message) return null;
  return (
    <p
      role="alert"
      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
    >
      {message}
    </p>
  );
}

/**
 * عرض المتقدم ومدخل الطلب بالنيابة لصفحة الطلب (/application/:id): العبارة المشتقة والإجراء التالي، وما نحتاجه
 * منك بمهلته، ومخطط زمني من الأحداث المسموحة، والمرفقات، وسحب الطلب بتأكيد وسبب، وطلب استئناف الطلب المغلق إداريًا.
 */
export default function ApplicantApplicationView() {
  const [, setLocation] = useLocation();
  const [, params] = useRoute("/application/:id");
  const { user } = useAuth();
  const api = applicantApi();
  const applicationId = Number(params?.id);
  const validId = Number.isInteger(applicationId) && applicationId > 0;
  const details = trpc.applications.details.useQuery({ applicationId }, { enabled: validId });
  const detail = toApplicantDetail(details.data);
  const status = detail?.status;
  const finished =
    !status ||
    status.code === "withdrawn" ||
    status.code === "draft" ||
    status.code === "draft_incomplete";
  const available = api.available.useQuery(
    { applicationId },
    { enabled: validId && !finished, retry: false }
  );
  const withdraw = api.withdraw.useMutation();
  const requestResume = api.requestResume.useMutation();
  // الإجراء التالي للاعتراض وإعادة التقديم: اعتراضاتي على هذا الطلب (appeals.mine، بلا هوية المراجع)، وسياق إعادة التقديم بعد قرار بالرفض أو عدم الأهلية.
  const lastFinalResult = detail?.decisions.find(
    decision => decision.result !== "more_information"
  )?.result;
  const myAppealsQuery = appealsMineQuery().useQuery(undefined, {
    enabled: validId && hasPermission(user, "appeal.file") && Boolean(status) && !finished,
  });
  const mayResubmit =
    hasAnyPermission(user, ["application.submit", "application.submitOnBehalf"]) &&
    hasAnyPermission(user, ["application.read.own", "application.read.submitted"]);
  const resubmission = resubmissionContextQuery().useQuery(
    { applicationId },
    {
      enabled:
        validId &&
        mayResubmit &&
        status?.code === "decided" &&
        isResubmittableDecisionResult(lastFinalResult),
      retry: false,
    }
  );
  const [sheet, setSheet] = useState<"withdraw" | "resume" | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [actionKey, setActionKey] = useState("");
  const [actionError, setActionError] = useState<{
    message: string;
    stops: StopReasonCode[];
  } | null>(null);
  const [notice, setNotice] = useState("");

  const shell = (body: React.ReactNode) => (
    <div dir="rtl" className="min-h-screen bg-surface">
      <ApplicantHeader backHref={homePathFor(user)} />
      <main className="container max-w-3xl pb-8">{body}</main>
    </div>
  );
  if (!validId) return shell(<EmptyState message="تعذر العثور على الطلب." />);
  if (details.isLoading) return shell(<LoadingState label="جارٍ تحميل الطلب" />);
  if (details.error?.data?.code === "FORBIDDEN")
    return shell(
      <section
        role="alert"
        className="mx-auto mt-10 max-w-md rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center text-amber-950"
      >
        <ShieldAlert className="mx-auto h-7 w-7 text-amber-700" />
        <h1 className="mt-2 font-black">لا يمكنك عرض هذا الطلب</h1>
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
      <ErrorState
        message="تعذر تحميل الطلب. تحقق من اتصالك ثم أعد المحاولة."
        onRetry={() => void details.refetch()}
      />
    );
  if (!detail || !status) return shell(<EmptyState message="تعذر العثور على الطلب." />);

  const { application, documents, events, completionRequests, deadlines, evaluations, decisions } =
    detail;
  const lastDecision = DECIDED_CODES.has(status.code)
    ? decisions.find(decision => decision.result !== "more_information")
    : undefined;
  const viewerId = user?.id;
  const proxyCapacity = application.proxyCapacity
    ? (proxyCapacityLabel[application.proxyCapacity] ?? "صفة مسجلة")
    : "صفة مسجلة";
  const proxyNote = application.submittedByUserId
    ? viewerId === application.submittedByUserId
      ? `أدخلتَ هذا الطلب بالنيابة عن المستفيد بصفة «${proxyCapacity}».`
      : viewerId === application.applicantUserId
        ? `قُدّم هذا الطلب نيابةً عنك بصفة «${proxyCapacity}»، وأنت صاحب الطلب وتتابعه من حسابك.`
        : `قُدّم هذا الطلب بالنيابة عن المستفيد بصفة «${proxyCapacity}».`
    : null;
  const openRequest = completionRequests[0];
  const completionDeadline = deadlines.find(item => item.kind === "completion");
  const resumeAction = status.nextAction?.kind === "request_resume";
  // «قدّم اعتراضًا» (file_appeal) يُعرض في قسمه بمهلة appeal_window، فلا يتكرر في بطاقة الحالة.
  const appealAction = status.nextAction?.kind === "file_appeal" ? status.nextAction : undefined;
  // زر «اطلب الاستئناف» إجراء في الصفحة نفسها، لا رابط إليها.
  const cardStatus: ApplicantStatus =
    resumeAction || appealAction ? { ...status, nextAction: undefined } : status;
  const appealWindow = deadlines.find(item => item.kind === "appeal_window");
  // المهلة تُفتح مع كل قرار نهائي ويذكرها إشعاره، فمن وُوفق على طلبه يجد طريق الاعتراض أيضًا. وهو رابط ثانوي في قسم القرار
  // لا nextAction، فلا يظهر الطلب الموافق عليه في «طلباتي» كأنه ينتظر إجراءً.
  const approvalAppealDueAt =
    APPROVED_CODES.has(status.code) &&
    appealWindow &&
    new Date(appealWindow.dueAt).getTime() > Date.now()
      ? appealWindow.dueAt
      : null;
  const myAppeals = myAppealsOf(myAppealsQuery.data, applicationId);
  const resubmissionEligible =
    (resubmission.data as { eligible?: unknown } | undefined)?.eligible === true;
  const availableKeys = availableKeysOf(available.data);
  const canWithdraw =
    hasAnyPermission(user, ["application.submit", "application.submitOnBehalf"]) &&
    !finished &&
    (availableKeys ? availableKeys.includes("withdraw") : WITHDRAWABLE_CODES.has(status.code));
  const lastEvaluation = evaluations[0];

  const openSheet = (kind: "withdraw" | "resume") => {
    setActionError(null);
    setActionKey(newIdempotencyKey());
    setSheet(kind);
  };
  const failed = (error: unknown) =>
    setActionError({
      message:
        error instanceof Error && error.message ? error.message : "تعذر تنفيذ الطلب. أعد المحاولة.",
      stops: workflowStopsFromError(error),
    });
  const confirmWithdraw = async () => {
    const trimmed = reason.trim();
    if (trimmed.length < WITHDRAW_REASON_MIN || withdraw.isPending) return;
    setActionError(null);
    try {
      // المفتاح نفسه عند إعادة المحاولة، فلا يتكرر السحب مع ضغطتين أو انقطاع.
      await withdraw.mutateAsync({ applicationId, reason: trimmed, idempotencyKey: actionKey });
      setSheet(null);
      setReason("");
      setNotice("سُحب طلبك. لا يمكن استئنافه، ويمكنك تقديم طلب جديد متى شئت.");
      await details.refetch();
    } catch (error) {
      failed(error);
    }
  };
  const confirmResume = async () => {
    if (requestResume.isPending) return;
    setActionError(null);
    try {
      const result = await requestResume.mutateAsync({
        applicationId,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      // طلب واحد في 24 ساعة: الطلب المكرر لا يُعد خطأ، ويُعرض نص الخادم الآمن.
      const already = Boolean(
        result &&
        typeof result === "object" &&
        "alreadyRequested" in result &&
        result.alreadyRequested
      );
      setSheet(null);
      setNote("");
      setNotice(
        already
          ? "أرسلت طلب استئناف خلال آخر 24 ساعة، وهو قيد المتابعة لدى فريق الدراسة."
          : "أرسلنا طلب الاستئناف إلى فريق الدراسة، وسيصلك إشعار حين يُستأنف طلبك."
      );
    } catch (error) {
      failed(error);
    }
  };

  // أقسام ثانوية مطوية بسطر ملخص (≤ 2.5 شاشة)؛ الإجراء الرئيسي الواحد يلي بطاقة الحالة مباشرة.
  const hasStaged = documents.some(document => document.uploadState === "staged");
  const hasRejected = documents.some(
    document => document.uploadState !== "staged" && document.verificationState === "rejected"
  );
  const summaryClass =
    "flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-black [&::-webkit-details-marker]:hidden";
  const primaryOutline =
    "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-800 bg-white px-4 text-sm font-black text-brand-900";
  const primaryFilled =
    "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white";

  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface">
      <ApplicantHeader backHref={homePathFor(user)} />
      <main className="container max-w-3xl space-y-3 pb-8 pt-3">
        <div>
          <h1 className="flex flex-wrap items-baseline gap-x-2 text-base font-black">
            <span>{application.supportTypeName ?? "طلب دعم"}</span>
            <bdi dir="ltr" className="whitespace-nowrap text-sm font-bold text-slate-500">
              {application.referenceCode}
            </bdi>
          </h1>
          {proxyNote && (
            <p
              data-testid="proxy-note"
              className="mt-2 rounded-xl bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
            >
              {proxyNote}
              {application.proxyCapacityNote
                ? ` توضيح الصفة: ${arabicSafeText(application.proxyCapacityNote, "توضيح مسجل")}`
                : ""}
            </p>
          )}
        </div>

        {notice && (
          <p
            role="status"
            className="rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
          >
            {notice}
          </p>
        )}
        <StatusCard audience="applicant" status={cardStatus} />
        {resumeAction && (
          <button onClick={() => openSheet("resume")} className={primaryFilled}>
            <RotateCcw className="h-4 w-4" />
            {status.nextAction?.labelAr ?? "اطلب الاستئناف"}
          </button>
        )}

        {appealAction && (
          <section
            data-testid="appeal-next-action"
            aria-labelledby="appeal-action-heading"
            className="rounded-2xl border border-brand-200 bg-brand-50 p-4 text-brand-950"
          >
            <div className="flex items-center gap-2">
              <Scale className="h-5 w-5 shrink-0 text-brand-800" aria-hidden />
              <h2 id="appeal-action-heading" className="font-black">
                لك حق الاعتراض على هذا القرار
              </h2>
            </div>
            {appealWindow && (
              <div className="mt-2">
                <DeadlineBadge dueAt={appealWindow.dueAt} />
              </div>
            )}
            <Link href={appealAction.path} className={`mt-3 ${primaryFilled}`}>
              <Scale className="h-4 w-4" aria-hidden />
              {appealAction.labelAr}
            </Link>
            <details className="mt-1">
              <summary className="min-h-11 cursor-pointer py-3 text-xs font-bold text-brand-800">
                متى أعترض؟
              </summary>
              <p className="pb-2 text-sm leading-6">
                إن سُجّلت بياناتك خطأً، أو طُبّقت القاعدة عليك خطأً، أو تطلب استثناءً لظرف خاص. يراجعه صاحب
                اعتماد غير من سجّل القرار.
              </p>
            </details>
          </section>
        )}

        {resubmissionEligible && (
          <section
            data-testid="resubmit-next-action"
            aria-labelledby="resubmit-action-heading"
            className={card}
          >
            <div className="flex items-center gap-2">
              <FilePlus2 className="h-5 w-5 shrink-0 text-brand-800" aria-hidden />
              <h2 id="resubmit-action-heading" className="font-black">
                تغيّر وضعك بعد القرار؟
              </h2>
            </div>
            <p className="mt-1 text-sm leading-6 text-slate-700">
              قدّم طلبًا جديدًا مرتبطًا بهذا الطلب مع مستند يوضح ما تغيّر.
            </p>
            <Link
              href={`/application/${applicationId}/resubmit`}
              className={`mt-3 ${appealAction || status.nextAction ? primaryOutline : primaryFilled}`}
            >
              <FilePlus2 className="h-4 w-4" aria-hidden />
              أعد التقديم بدليل جديد
            </Link>
          </section>
        )}

        {lastDecision && (
          <section
            aria-labelledby="decision-heading"
            data-testid="applicant-decision"
            className={card}
          >
            <h2 id="decision-heading" className="font-black">
              نتيجة القرار
            </h2>
            <p className="mt-2 text-sm font-bold leading-6 text-slate-800">
              {APPLICANT_DECISION_RESULT_LABEL[lastDecision.result]}
            </p>
            {lastDecision.reasonAr && (
              <p
                data-testid="decision-reason"
                className="mt-2 break-words text-sm leading-6 text-slate-700"
              >
                <span className="font-bold">السبب: </span>
                {lastDecision.reasonAr}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-500">
              تاريخ القرار: <RiyadhDateTime value={lastDecision.decidedAt} />
            </p>
            {approvalAppealDueAt && (
              <div
                data-testid="approval-appeal"
                className="mt-4 border-t border-slate-200 pt-3 text-sm leading-6 text-slate-700"
              >
                <p>
                  إن رأيت في القرار خطأً فلك أن تعترض عليه حتى{" "}
                  <RiyadhDateTime value={approvalAppealDueAt} />. وإن قُبل اعتراضك أُلغيت الموافقة
                  وأُعيدت دراسة القرار كله.
                </p>
                <Link
                  href={`/application/${applicationId}/appeal`}
                  className={`mt-3 ${primaryOutline}`}
                >
                  <Scale className="h-4 w-4" aria-hidden />
                  قدّم اعتراضًا
                </Link>
              </div>
            )}
          </section>
        )}

        {openRequest && status.code === "completion_required" && (
          <section aria-labelledby="needed-heading" className={card}>
            <div className="flex items-center justify-between gap-2">
              <h2 id="needed-heading" className="font-black">
                ما نحتاجه منك
              </h2>
              <ClipboardList className="h-5 w-5 shrink-0 text-amber-700" />
            </div>
            {completionDeadline && (
              <div className="mt-2">
                <DeadlineBadge dueAt={completionDeadline.dueAt} />
              </div>
            )}
            {openRequest.applicantInstructions && (
              <p className="mt-2 text-sm leading-6 text-slate-700">
                {arabicSafeText(
                  openRequest.applicantInstructions,
                  "أرسل البنود التالية لإكمال دراسة طلبك."
                )}
              </p>
            )}
            <ul className="mt-3 space-y-2">
              {openRequest.items.map(item => (
                <li key={item.code} className="rounded-xl bg-slate-50 p-3">
                  <p className="text-sm font-black">{arabicSafeText(item.labelAr, "بند مطلوب")}</p>
                  {item.howToSubmitAr && (
                    <p className="mt-1 text-xs leading-5 text-slate-600">
                      {arabicSafeText(item.howToSubmitAr, "")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {myAppeals.length > 0 && (
          <section aria-labelledby="my-appeals-heading" className={card}>
            <div className="flex items-center gap-2">
              <Scale className="h-5 w-5 shrink-0 text-slate-400" aria-hidden />
              <h2 id="my-appeals-heading" className="font-black">
                اعتراضاتك على هذا الطلب
              </h2>
            </div>
            <ul className="mt-3 space-y-2">
              {myAppeals.map(appeal => (
                <li key={appeal.appealId} className="min-w-0 rounded-xl bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 break-words text-sm font-black">
                      {APPEAL_TYPE_APPLICANT_LABELS_AR[appeal.type]}
                    </p>
                    <span className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-bold text-slate-700">
                      {APPEAL_STATUS_LABELS_AR[appeal.status]}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    قُدّم في <RiyadhDateTime value={appeal.filedAt} />
                    {appeal.filedOnBehalf ? " · قُدّم بالنيابة عن المستفيد" : ""}
                  </p>
                  {APPEAL_OUTCOME_SENTENCE_AR[appeal.status] && (
                    <p className="mt-2 text-sm font-bold leading-6 text-slate-800">
                      {APPEAL_OUTCOME_SENTENCE_AR[appeal.status]}
                    </p>
                  )}
                  {appeal.applicantReasonAr && APPEAL_OUTCOME_SENTENCE_AR[appeal.status] && (
                    <p className="mt-1 break-words text-sm leading-6 text-slate-700">
                      السبب: {arabicSafeText(appeal.applicantReasonAr, "سبب مسجل")}
                    </p>
                  )}
                  {appeal.resolvedAt && (
                    <p className="mt-1 text-xs text-slate-500">
                      فُصل فيه <RiyadhDateTime value={appeal.resolvedAt} />
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="documents-heading" className={card}>
          <details open={hasStaged || hasRejected}>
            <summary className={summaryClass}>
              <span className="flex items-center gap-2">
                <h2 id="documents-heading" className="font-black">
                  المرفقات
                </h2>
                <span className="text-xs font-bold text-slate-500">({documents.length})</span>
                {hasRejected && (
                  <span className="text-xs font-black text-rose-700">يحتاج بديلًا</span>
                )}
              </span>
              <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden />
            </summary>
            {documents.length ? (
              <ul className="mt-2 space-y-2">
                {documents.map(document => {
                  const name = `${documentLabel[document.documentType] ?? "مرفق مسجل"} — ${arabicSafeText(document.originalFilename, "اسم مرفق مسجل")}`;
                  return (
                    <li
                      key={document.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3"
                    >
                      <span className="min-w-0 break-words text-sm font-bold">
                        {document.downloadPath ? (
                          <a
                            href={document.downloadPath}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-11 items-center text-brand-800 underline underline-offset-4"
                          >
                            {name}
                          </a>
                        ) : (
                          name
                        )}
                      </span>
                      <span className="shrink-0 text-xs font-bold text-slate-500">
                        {document.uploadState === "staged"
                          ? isStagedForOpenRequest(document, completionRequests)
                            ? "محفوظ ولم يُرسل بعد"
                            : "لم يُرسل (طلب سابق انتهى)"
                          : (verificationLabel[document.verificationState ?? ""] ?? "")}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-slate-500">لا توجد مرفقات.</p>
            )}
          </details>
        </section>

        <section aria-labelledby="timeline-heading" className={card}>
          <details>
            <summary className={summaryClass}>
              <span className="flex items-center gap-2">
                <h2 id="timeline-heading" className="font-black">
                  ما جرى على طلبك
                </h2>
                <span className="text-xs font-bold text-slate-500">({events.length})</span>
              </span>
              <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden />
            </summary>
            {events.length ? (
              <ol className="mt-2 space-y-4">
                {events.map(event => (
                  <li key={event.id} className="border-r-2 border-brand-200 pr-3">
                    <p className="text-sm font-bold leading-6">
                      {arabicSafeText(event.applicantMessage, "تحديث على طلبك")}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      <RiyadhDateTime value={event.createdAt} />
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-sm text-slate-500">لا توجد تحديثات بعد.</p>
            )}
          </details>
        </section>

        {lastEvaluation && (
          <section aria-labelledby="evaluation-heading" className={card}>
            <details>
              <summary className={summaryClass}>
                <h2 id="evaluation-heading" className="font-black">
                  القراءة الأولية لطلبك
                </h2>
                <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden />
              </summary>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {arabicSafeText(lastEvaluation.explanation, "قراءة أولية محفوظة، وليست قرارًا.")}
              </p>
              {Array.isArray(lastEvaluation.factorResults) &&
                lastEvaluation.factorResults.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {lastEvaluation.factorResults.map((factor, index) => (
                      <li
                        key={factor.factorId ?? index}
                        className="rounded-xl border border-slate-100 p-3"
                      >
                        <p className="text-sm font-bold">
                          {arabicSafeText(factor.label, "عنصر في المعيار")}
                        </p>
                        {factor.explanation && (
                          <p className="mt-1 text-xs leading-5 text-slate-500">
                            {arabicSafeText(factor.explanation, "")}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              <p className="mt-2 text-xs text-slate-500">
                هذه قراءة أولية ولا تحل محل دراسة الحالة والقرار البشري.
              </p>
            </details>
          </section>
        )}

        {canWithdraw && (
          <button
            onClick={() => openSheet("withdraw")}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-rose-300 bg-white px-4 text-sm font-black text-rose-800"
          >
            <Undo2 className="h-4 w-4" />
            سحب الطلب
          </button>
        )}
      </main>

      <ActionSheet
        open={sheet === "withdraw"}
        onOpenChange={open => !open && setSheet(null)}
        title="سحب الطلب"
        description="تسحب الطلب قبل أن يبدأ تصويت اللجنة عليه. السحب نهائي: لا يُستأنف الطلب المسحوب، وتُلغى أي مهلة أو طلب استكمال مفتوح، ويمكنك تقديم طلب جديد لاحقًا."
        stops={actionError?.stops ?? []}
        audience="applicant"
      >
        <label className="block text-sm font-bold text-slate-800">
          سبب السحب *
          <textarea
            value={reason}
            onChange={event => setReason(event.target.value)}
            maxLength={WITHDRAW_REASON_MAX}
            rows={3}
            className="mt-2 w-full rounded-xl border border-slate-200 p-3 text-base outline-none focus:border-brand-500"
          />
        </label>
        <p className="mt-1 text-xs text-slate-500">
          من {WITHDRAW_REASON_MIN} إلى {WITHDRAW_REASON_MAX} حرف.
        </p>
        <div className="mt-3">
          <ErrorBox message={actionError?.message} stops={actionError?.stops ?? []} />
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <button
            onClick={confirmWithdraw}
            disabled={reason.trim().length < WITHDRAW_REASON_MIN || withdraw.isPending}
            className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-rose-800 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            {withdraw.isPending && <Loader2 className="h-4 w-4 animate-spin" />}تأكيد السحب
          </button>
          <button
            onClick={() => setSheet(null)}
            className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-bold"
          >
            تراجع
          </button>
        </div>
      </ActionSheet>

      <ActionSheet
        open={sheet === "resume"}
        onOpenChange={open => !open && setSheet(null)}
        title="طلب استئناف الطلب"
        description="يصل طلبك إلى فريق الدراسة ليستأنف الطلب ويحدد ما تبقى منك. يمكن إرسال طلب واحد في اليوم."
        stops={actionError?.stops ?? []}
        audience="applicant"
      >
        <label className="block text-sm font-bold text-slate-800">
          ملاحظة للفريق (اختيارية)
          <textarea
            value={note}
            onChange={event => setNote(event.target.value)}
            maxLength={500}
            rows={3}
            className="mt-2 w-full rounded-xl border border-slate-200 p-3 text-base outline-none focus:border-brand-500"
          />
        </label>
        <div className="mt-3">
          <ErrorBox message={actionError?.message} stops={actionError?.stops ?? []} />
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <button
            onClick={confirmResume}
            disabled={requestResume.isPending}
            className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            {requestResume.isPending && <Loader2 className="h-4 w-4 animate-spin" />}أرسل طلب
            الاستئناف
          </button>
          <button
            onClick={() => setSheet(null)}
            className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-bold"
          >
            تراجع
          </button>
        </div>
      </ActionSheet>
    </div>
  );
}
