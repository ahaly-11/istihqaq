import React, { useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  FileText,
  Gavel,
  History,
  Loader2,
  Package,
  Scale,
  ShieldAlert,
  UserRound,
} from "lucide-react";
import { Link, useRoute } from "wouter";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { caseworkStatusLabel, newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { ActionBar, ActionBarSpacer, ActionSheet, StopReasonList } from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { hasPermission } from "@shared/permissions";
import {
  EVALUATION_OUTCOME_LABELS_AR,
  APPEAL_QUEUE_TAB_LABELS_AR,
  APPEAL_STATUS_LABELS_AR,
  APPEAL_TYPE_LABELS_AR,
  arabicSafeText,
  authoredText,
  DECISION_BASIS_LABELS_AR,
  DOCUMENT_TYPE_LABELS_AR,
  DELEGATION_SCOPE_LABELS_AR,
  ROUND_OUTCOME_LABELS_AR,
  ROUND_RESULT_LABELS_AR,
  DECISION_RESULT_LABELS_AR,
} from "@shared/presentationLabels";
import {
  APPEAL_RESOLUTION_MAX,
  APPEAL_RESOLUTION_MIN,
  APPLICANT_REASON_MAX,
  APPLICANT_REASON_MIN,
  type AppealOutcome,
} from "@shared/workflow/appeals";
import { formatRiyadhDateTime, safeReason } from "@shared/workflow/applicantStatus";
import type { DecisionResult } from "@shared/workflow/legacyState";
import {
  STOP_REASONS,
  stopReasonStaffMessage,
  type StopReasonCode,
} from "@shared/workflow/stopReasons";
import { AccessGate, PageShell } from "./UsersManagement";

/**
 * طابور مراجعة الاعتراضات وصفحة الاعتراض (/appeals و/appeals/:id، «appeals»).
 *   الطابور: appeals.queue بتبويبات الحالة (مستلم، قيد المراجعة، مفصول فيه) وبالمؤشر، وشارات النوع والتقديم بالنيابة والإسناد إليك. الخادم يستثني
 *            ما تمنعه القاعدة 8 وما أنت طرف فيه.
 *   الصفحة: appeals.detail بترتيب: «القرار الأول وأسبابه وحزمته، ثم النتيجة» (نتيجة الجولة)، ثم نص الاعتراض ومرفقاته والاعتراضات السابقة.
 *            ثم «ابدأ المراجعة» (T28)، ثم درج الفصل (T29): النتيجة، والسبب الداخلي (20..4000)، والسبب الموجّه للمتقدم (20..500) بمعاينة قبل الإرسال،
 *            والتفويض لقبول طلب الاستثناء من governance.delegations.list (تفويضات الفاعل السارية وحدها). reviewerBlockedReason يعطّل الإجراء ويُظهر السبب.
 * الخادم هو السلطة في كل شيء (القاعدة 8 في SOD_CHECKS، والتفويض في appealDelegationCheck)؛ ما هنا للإظهار ولرسالة واضحة.
 */

type Outputs = inferRouterOutputs<AppRouter>;
type QueueItem = Outputs["appeals"]["queue"]["items"][number];
type AppealDetail = Outputs["appeals"]["detail"];
type PackageView = NonNullable<AppealDetail["package"]>;
type DelegationRow = Outputs["governance"]["delegations"]["list"][number];
type QueueTab = "received" | "under_review" | "resolved";

/** تبويبات الطابور: حالتا الاعتراض المفتوح بتسميتيهما، و«مفصول فيه» يجمع المقبول والمرفوض (appeals.queue «resolved»). */
const QUEUE_TABS: ReadonlyArray<{ key: QueueTab; label: string }> = [
  { key: "received", label: APPEAL_QUEUE_TAB_LABELS_AR.received },
  { key: "under_review", label: APPEAL_QUEUE_TAB_LABELS_AR.under_review },
  { key: "resolved", label: APPEAL_QUEUE_TAB_LABELS_AR.resolved },
];
const isQueueTab = (value: string | null): value is QueueTab =>
  QUEUE_TABS.some(tab => tab.key === value);
/** نتيجة القرار من الملف المشترك. */ const DECISION_LABELS = DECISION_RESULT_LABELS_AR;
const OUTCOME_LABELS: Readonly<Record<AppealOutcome, string>> = {
  accepted: "قبول الاعتراض",
  rejected: "رفض الاعتراض",
};
const OUTCOME_HINTS: Readonly<Record<AppealOutcome, string>> = {
  accepted:
    "يُعاد فتح القرار في المعاملة نفسها، فتعود الدراسة إلى الباحث وتُلغى المنحة إن وُجدت، ثم إحالة وجولة وقرار بديل.",
  rejected: "يبقى القرار الأول كما هو، ويصل المتقدم السبب الذي تكتبه له.",
};
const EVALUATION_LABELS: Readonly<Record<string, string>> = EVALUATION_OUTCOME_LABELS_AR;
const card = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";
const badge = "rounded-full border px-2.5 py-1 text-xs font-bold";
const touch = "min-h-11 min-w-11";

const formatWhen = (value: string | Date | null | undefined) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return `${dateAr} الساعة ${timeAr}`;
};
const When = ({ value }: { value: string | Date | null | undefined }) => (
  <bdi className="tabular-nums">{formatWhen(value)}</bdi>
);
const Num = ({ value }: { value: number | string }) => (
  <span dir="ltr" className="tabular-nums">
    {typeof value === "number" ? value.toLocaleString("en-US") : value}
  </span>
);
const money = (value: string | null | undefined) => {
  const amount = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(amount) ? (
    <>
      <Num value={amount} /> ريال
    </>
  ) : (
    "غير محدد"
  );
};
const documentLabel = (type: string) => DOCUMENT_TYPE_LABELS_AR[type] ?? "مستند مسجل";
const stateLabel = (state: string) =>
  caseworkStatusLabel[state] ?? (state === "pending" ? "بانتظار التحقق" : "حالة مسجلة");
// نص كتبه إنسان يُعرض للموظف كما كُتب بـ authoredText المشتركة، وarabicSafeText للنصوص والرموز النظامية وحدها.

type Failure = { message: string; stops: StopReasonCode[] };
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
/** رفض الخادم للموظف: رسائل رموز التوقف (خارج الدرج)، ثم رسالة الخادم إن اختلفت عنها (السبب الحقيقي، مثل نص القاعدة 8 أو التفويض). */
function FailureNote({ failure, inSheet = false }: { failure: Failure | null; inSheet?: boolean }) {
  if (!failure) return null;
  const detail = failure.stops.some(stop => stopReasonStaffMessage(stop) === failure.message)
    ? null
    : failure.message;
  return (
    <>
      {failure.stops.length > 0 && !inSheet && (
        <div className="mt-3">
          <StopReasonList stops={failure.stops} audience="staff" />
        </div>
      )}
      {detail && (
        <p
          role="alert"
          data-testid="failure-detail"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {detail}
        </p>
      )}
    </>
  );
}
/** مفتاح منع التكرار لكل محاولة: ثابت لإعادة المحاولة بالمدخل نفسه، وجديد إن تغيّر المدخل أو نجحت المحاولة. */
function useAttemptKey() {
  const current = useRef<{ signature: string; key: string } | null>(null);
  return {
    keyFor: (signature: string) => {
      if (current.current?.signature !== signature)
        current.current = { signature, key: newIdempotencyKey() };
      return current.current.key;
    },
    clear: () => {
      current.current = null;
    },
  };
}

export default function AppealsQueue() {
  const [isDetail, params] = useRoute("/appeals/:id");
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasPermission(user, "appeal.review");
  const appealId = Number(params?.id);
  return (
    <PageShell
      title={isDetail ? "مراجعة اعتراض" : "الاعتراضات"}
      subtitle={
        isDetail
          ? "القرار الأول وأسبابه وملف العرض الذي قام عليه ونتيجة جولته، ثم الاعتراض. يفصل فيه صاحب اعتماد غير من سجّل القرار."
          : "يراجع الاعتراضَ صاحبُ اعتماد غير من سجّل القرار، والأصل ألا يكون ممن درس الطلب أو صوّت عليه."
      }
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="لا تملك صلاحية مراجعة الاعتراضات"
        forbiddenDetail="مراجعة الاعتراض لصاحب الاعتماد غير صاحب القرار."
        home={homePathFor(user)}
      >
        {isDetail ? (
          Number.isInteger(appealId) && appealId > 0 ? (
            <AppealDetailView appealId={appealId} userId={user?.id ?? 0} />
          ) : (
            <p role="alert" className={card}>
              رقم الاعتراض غير صالح.
            </p>
          )
        ) : (
          <AppealQueueList />
        )}
      </AccessGate>
    </PageShell>
  );
}

// ── الطابور ──

function AppealQueueList() {
  const [tab, setTab] = useState<QueueTab>(() => {
    const value =
      typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
    return isQueueTab(value) ? value : "received";
  });
  const page = trpc.appeals.queue.useInfiniteQuery(
    { status: tab },
    { getNextPageParam: last => last?.nextCursor ?? undefined, retry: false }
  );
  const items: QueueItem[] = (page.data?.pages ?? []).flatMap(item => item?.items ?? []);
  const label = QUEUE_TABS.find(item => item.key === tab)?.label ?? "";
  return (
    <section aria-label="طابور الاعتراضات">
      <p className="mb-3 rounded-2xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-600">
        لا تراجع اعتراضًا على طلب أنت طرف فيه، ولا على قرار سجّلته. وما درسته أو صوّتّ عليه لا يصل إليك
        إلا إذا لم يوجد مراجع آخر.
      </p>
      <div role="tablist" aria-label="حالات الاعتراض" className="grid grid-cols-3 gap-2">
        {QUEUE_TABS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            aria-controls="appeals-tabpanel"
            onClick={() => setTab(item.key)}
            className={`min-h-11 rounded-xl border px-2 py-2 text-sm font-black leading-5 ${tab === item.key ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-700"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div id="appeals-tabpanel" role="tabpanel" aria-label={label} className="mt-3 space-y-3">
        {page.isLoading ? (
          <LoadingState label="يجري تحميل الاعتراضات…" />
        ) : page.error ? (
          <ErrorState
            message={`تعذر تحميل الطابور: ${page.error.message}`}
            onRetry={() => void page.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState message="لا اعتراضات في هذا التبويب الآن." />
        ) : (
          items.map(item => <QueueCard key={item.appealId} item={item} />)
        )}
        {page.hasNextPage && (
          <button
            type="button"
            onClick={() => void page.fetchNextPage()}
            disabled={page.isFetchingNextPage}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 disabled:opacity-60"
          >
            {page.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}عرض
            المزيد
          </button>
        )}
      </div>
    </section>
  );
}

function QueueCard({ item }: { item: QueueItem }) {
  return (
    <article
      aria-label={`اعتراض على الطلب ${item.referenceCode} رقم ${item.appealId}`}
      className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-xs font-bold text-slate-500">{item.supportTypeName}</p>
          <p className="mt-0.5 break-all font-black text-slate-900">
            <span dir="ltr" className="whitespace-nowrap">
              {item.referenceCode}
            </span>
          </p>
        </div>
        <span className={`${badge} shrink-0 border-slate-200 bg-slate-50 text-slate-700`}>
          {APPEAL_STATUS_LABELS_AR[item.status]}
        </span>
      </div>
      <ul aria-label="شارات الاعتراض" className="mt-2 flex flex-wrap gap-1.5">
        <li className={`${badge} border-sky-200 bg-sky-50 text-sky-900`}>
          {APPEAL_TYPE_LABELS_AR[item.type]}
        </li>
        {item.filedOnBehalf && (
          <li className={`${badge} border-violet-200 bg-violet-50 text-violet-900`}>
            قدّمه مدخل بالنيابة
          </li>
        )}
        {item.assignedToMe ? (
          <li className={`${badge} border-brand-300 bg-brand-50 text-brand-900`}>مسند إليك</li>
        ) : item.reviewerUserId !== null ? (
          <li className={`${badge} border-amber-200 bg-amber-50 text-amber-900`}>
            يراجعه مراجع آخر
          </li>
        ) : null}
      </ul>
      {item.reviewBlockedAr && (
        <p
          data-testid="appeal-review-blocked"
          role="status"
          className="mt-2 rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-900"
        >
          {item.reviewBlockedAr}
        </p>
      )}
      <p className="mt-2 text-xs text-slate-500">
        قُدّم <When value={item.filedAt} /> · اعتراض رقم <Num value={item.appealId} />
      </p>
      <Link
        href={`/appeals/${item.appealId}`}
        className={`${touch} mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-brand-800 px-4 text-sm font-black text-brand-900`}
      >
        افتح الاعتراض
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Link>
    </article>
  );
}

// ── صفحة الاعتراض ──

function factDisplay(value: unknown): React.ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "نعم" : "لا";
  if (typeof value === "number") return <Num value={value} />;
  if (typeof value === "string")
    return /^-?\d+(\.\d+)?$/.test(value.trim()) ? (
      <Num value={Number(value)} />
    ) : (
      arabicSafeText(value, "قيمة مسجلة")
    );
  return "قيمة مركبة مسجلة";
}

/** الحزمة المجمّدة التي قام عليها القرار (CommitteePackageView، إسقاط اللجنة): التقييم والتوصية والمبالغ والحقائق، والمستندات أنواعًا وحالات. */
/** قسم مطوي: الرأس سطر ملخص بلمسة بارتفاع 11، والمحتوى كله في DOM فلا يُخفى شيء يغيّر المعنى. */
function Collapsible({
  id,
  icon,
  title,
  summary,
  children,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  summary?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={card}>
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
          {icon}
          <span className="min-w-0 flex-1">
            <h2 id={id} className="font-black">
              {title}
            </h2>
            {summary && <span className="block text-xs leading-5 text-slate-500">{summary}</span>}
          </span>
          <ChevronLeft
            className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:-rotate-90"
            aria-hidden
          />
        </summary>
        <div className="mt-2">{children}</div>
      </details>
    </section>
  );
}

function PackageSummary({ pkg }: { pkg: PackageView }) {
  const catalog = trpc.policyCatalog.listFields.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const names = new Map(
    ((catalog.data ?? []) as Array<{ key: string; name?: string | null }>).map(
      field => [field.key, arabicSafeText(field.name ?? "", "مفهوم غير معرّف في القاموس")] as const
    )
  );
  const row =
    "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-slate-100 py-2 text-sm last:border-0";
  return (
    <Collapsible
      id="appeal-package-heading"
      icon={<Package className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />}
      title="ملخص ملف العرض"
      summary={
        <>
          ملف العرض رقم <Num value={pkg.packageId} /> · البصمة{" "}
          <span dir="ltr" className="font-mono font-bold text-slate-800">
            {pkg.contentHashPrefix.slice(0, 8)}
          </span>{" "}
          · ثُبّت <When value={pkg.createdAt} />
        </>
      }
    >
      <div className="mt-3 rounded-xl bg-slate-50 p-3">
        <p className="text-xs font-black text-slate-600">التقييم</p>
        <p className="mt-1 text-sm font-bold">
          {EVALUATION_LABELS[pkg.evaluation.outcome] ?? "نتيجة مسجلة"}
          {pkg.evaluation.totalScore !== null && (
            <>
              {" "}
              · المجموع <Num value={Number(pkg.evaluation.totalScore)} />
            </>
          )}
        </p>
      </div>
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">التوصية</p>
        <p className="mt-1 whitespace-pre-line break-words text-sm leading-7">
          {authoredText(pkg.recommendationText, "توصية مسجلة")}
        </p>
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
          <div>
            <dt className="text-xs text-slate-500">المبلغ المقترح</dt>
            <dd className="font-bold">{money(pkg.recommendedAmount)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المبلغ الجدولي</dt>
            <dd className="font-bold">{money(pkg.tableAmount)}</dd>
          </div>
        </dl>
      </div>
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">الحقائق المعتمدة</p>
        {pkg.facts.length ? (
          <ul className="mt-1">
            {pkg.facts.map(fact => (
              <li key={fact.key} className={row}>
                <span className="min-w-0 break-words font-bold">
                  {names.get(fact.key) ?? "مفهوم غير معرّف في القاموس"}
                </span>
                <span className="min-w-0 break-words">
                  {factDisplay(fact.value)}{" "}
                  <span className="text-xs text-slate-500">({stateLabel(fact.evidenceState)})</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">لا حقائق في ملف العرض.</p>
        )}
      </div>
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">المستندات (النوع والحالة فقط)</p>
        {pkg.documents.length ? (
          <ul className="mt-1">
            {pkg.documents.map(doc => (
              <li key={doc.id} className={row}>
                <span className="font-bold">{documentLabel(doc.type)}</span>
                <span className="text-xs text-slate-600">{stateLabel(doc.verificationState)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">لا مستندات.</p>
        )}
      </div>
    </Collapsible>
  );
}

function AppealDetailView({ appealId, userId }: { appealId: number; userId: number }) {
  const detail = trpc.appeals.detail.useQuery({ appealId }, { retry: false });
  const startReview = trpc.appeals.startReview.useMutation();
  const startKey = useAttemptKey();
  const [startFailure, setStartFailure] = useState<Failure | null>(null);
  const [starting, setStarting] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [notice, setNotice] = useState("");

  if (detail.isLoading) return <LoadingState label="يجري تحميل الاعتراض…" />;
  if (detail.error || !detail.data) {
    const code = detail.error?.data?.code;
    return (
      <section
        role="alert"
        className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
      >
        <ShieldAlert className="h-6 w-6 text-amber-700" aria-hidden />
        <p className="mt-2 font-black">
          {code === "FORBIDDEN"
            ? "لا يمكنك مراجعة هذا الاعتراض"
            : code === "NOT_FOUND"
              ? "الاعتراض غير موجود"
              : "تعذر تحميل الاعتراض"}
        </p>
        {detail.error && <p className="mt-1 text-sm leading-6">{detail.error.message}</p>}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {code !== "FORBIDDEN" && code !== "NOT_FOUND" && (
            <button
              type="button"
              onClick={() => void detail.refetch()}
              className="min-h-11 rounded-xl bg-amber-800 px-4 text-sm font-black text-white"
            >
              إعادة المحاولة
            </button>
          )}
          <Link
            href="/appeals"
            className="flex min-h-11 items-center justify-center rounded-xl border border-amber-300 bg-white px-4 text-sm font-black text-amber-900"
          >
            العودة إلى الطابور
          </Link>
        </div>
      </section>
    );
  }
  const data = detail.data;
  const { appeal, decision, round, previousAppeals } = data;
  const blocked = data.reviewerBlockedReason;
  const mine = appeal.reviewerUserId === userId;

  const start = async () => {
    if (starting || blocked) return;
    setStarting(true);
    setStartFailure(null);
    try {
      await startReview.mutateAsync({
        appealId,
        idempotencyKey: startKey.keyFor(`start:${appealId}`),
      });
      startKey.clear();
      setNotice(
        "بدأت مراجعة الاعتراض، وصار مسندًا إليك. افصل فيه بعد دراسة القرار وأسبابه وملف العرض الذي قام عليه."
      );
      await detail.refetch();
    } catch (error) {
      setStartFailure(failureOf(error, "تعذر بدء المراجعة. أعد المحاولة."));
    } finally {
      setStarting(false);
    }
  };

  let action: { label: string; onAction: () => void; disabled: boolean; hint: string } | null =
    null;
  if (appeal.status === "received")
    action = {
      label: "ابدأ المراجعة",
      onAction: () => void start(),
      disabled: Boolean(blocked),
      hint: blocked ?? "تُسند المراجعة إليك، ثم تفصل في الاعتراض.",
    };
  else if (appeal.status === "under_review")
    action = {
      label: "افصل في الاعتراض",
      onAction: () => setSheetOpen(true),
      disabled: Boolean(blocked) || !mine,
      hint:
        blocked ??
        (mine
          ? "اختر النتيجة واكتب السببين، ثم راجع قبل الإرسال."
          : "يراجع هذا الاعتراض مراجع آخر، فلا تفصل فيه أنت."),
    };

  return (
    <div className="space-y-4">
      <Link
        href="/appeals"
        className="inline-flex min-h-11 items-center gap-2 text-sm font-black text-slate-600"
      >
        <ArrowRight className="h-4 w-4" aria-hidden />
        العودة إلى الطابور
      </Link>
      <section aria-labelledby="appeal-header-heading" className={card}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 id="appeal-header-heading" className="text-lg font-black">
              اعتراض رقم <Num value={appeal.id} />
            </h2>
            <p className="mt-1 text-sm font-bold text-sky-900">
              {APPEAL_TYPE_LABELS_AR[appeal.type]}
            </p>
            <p
              data-testid="appeal-application"
              className="mt-1 break-words text-xs font-bold text-slate-600"
            >
              {data.application.supportTypeName || "نوع دعم مسجل"} ·{" "}
              <span dir="ltr" className="whitespace-nowrap">
                {data.application.referenceCode}
              </span>
            </p>
          </div>
          <span className={`${badge} shrink-0 border-slate-200 bg-slate-50 text-slate-700`}>
            {APPEAL_STATUS_LABELS_AR[appeal.status]}
          </span>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">
          قُدّم <When value={appeal.filedAt} />
          {appeal.filedOnBehalf ? " · قدّمه مدخل بالنيابة، وأُشعر المستفيد" : ""}
          {appeal.assignedAt ? (
            <>
              {" "}
              · بدأت مراجعته <When value={appeal.assignedAt} />
              {mine ? " (مسند إليك)" : ""}
            </>
          ) : null}
        </p>
        <Link
          href={`/application/${appeal.applicationId}`}
          className={`${touch} mt-2 inline-flex items-center gap-1 text-sm font-black text-brand-800 underline underline-offset-4`}
        >
          صفحة الطلب رقم <Num value={appeal.applicationId} />
        </Link>
      </section>
      {blocked && (
        <p
          role="alert"
          data-testid="reviewer-blocked"
          className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold leading-6 text-rose-900"
        >
          <ShieldAlert className="mt-1 h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0">لا تستطيع مراجعة هذا الاعتراض: {blocked}</span>
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm font-bold leading-6 text-brand-950"
        >
          {notice}
        </p>
      )}
      <FailureNote failure={startFailure} />

      <section aria-labelledby="appeal-statement-heading" className={card}>
        <div className="flex items-center gap-2">
          <FileText className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />
          <h2 id="appeal-statement-heading" className="font-black">
            نص الاعتراض ومرفقاته
          </h2>
        </div>
        <p className="mt-3 whitespace-pre-line break-words rounded-xl bg-slate-50 p-3 text-sm leading-7">
          {authoredText(appeal.statement, "نص مسجل")}
        </p>
        <p className="mt-3 text-xs font-black text-slate-600">
          المرفقات (لا تدخل ملف الطلب إلا بقبول الاعتراض)
        </p>
        {appeal.documents.length ? (
          <ul className="mt-1 space-y-1">
            {appeal.documents.map(document => (
              <li
                key={document.id}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 py-2 text-sm last:border-0"
              >
                <span className="font-bold">{documentLabel(document.documentType)}</span>
                <span className="text-xs text-slate-600">
                  {stateLabel(document.verificationState)} · <When value={document.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">بلا مرفقات.</p>
        )}
      </section>

      {(appeal.status === "accepted" || appeal.status === "rejected") && (
        <section
          aria-labelledby="appeal-resolution-heading"
          className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sky-950 sm:p-6"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
            <h2 id="appeal-resolution-heading" className="font-black">
              نتيجة الفصل: {APPEAL_STATUS_LABELS_AR[appeal.status]}
            </h2>
          </div>
          {appeal.resolvedAt && (
            <p className="mt-1 text-xs">
              فُصل فيه <When value={appeal.resolvedAt} />
            </p>
          )}
          {appeal.resolution && (
            <p className="mt-2 whitespace-pre-line break-words text-sm leading-7">
              <span className="font-black">السبب الداخلي: </span>
              {authoredText(appeal.resolution, "سبب مسجل")}
            </p>
          )}
          {appeal.delegationId !== null && (
            <p className="mt-1 text-sm">
              بتفويض رقم <Num value={appeal.delegationId} />
            </p>
          )}
          {appeal.status === "accepted" && (
            <p className="mt-1 text-sm">
              أُعيد فتح القرار
              {appeal.replacementDecisionId ? (
                <>
                  ، وصدر القرار البديل رقم <Num value={appeal.replacementDecisionId} />
                </>
              ) : (
                "، والقرار البديل ينتظر الدراسة والإحالة والجولة"
              )}
              .
            </p>
          )}
        </section>
      )}

      <Collapsible
        id="appeal-decision-heading"
        icon={<Gavel className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />}
        title="القرار المعترض عليه"
        summary={
          <>
            {DECISION_LABELS[decision.result as DecisionResult] ?? "نتيجة مسجلة"} ·{" "}
            <When value={decision.decidedAt} />
          </>
        }
      >
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-slate-500">النتيجة</dt>
            <dd className="font-black">
              {DECISION_LABELS[decision.result as DecisionResult] ?? "نتيجة مسجلة"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-slate-500">الأساس</dt>
            <dd className="font-bold">
              {DECISION_BASIS_LABELS_AR[decision.basis as keyof typeof DECISION_BASIS_LABELS_AR] ??
                "أساس مسجل"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-slate-500">تاريخ القرار</dt>
            <dd className="font-bold">
              <When value={decision.decidedAt} />
            </dd>
          </div>
          {decision.supersedesDecisionId !== null && (
            <div className="min-w-0">
              <dt className="text-xs text-slate-500">في السلسلة</dt>
              <dd className="font-bold">
                بديل للقرار رقم <Num value={decision.supersedesDecisionId} />
              </dd>
            </div>
          )}
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-slate-500">سبب القرار الداخلي</dt>
            <dd className="mt-1 whitespace-pre-line break-words leading-7">
              {authoredText(decision.decisionReason, "سبب مسجل")}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-slate-500">السبب الذي وصل المتقدم</dt>
            <dd className="mt-1 whitespace-pre-line break-words leading-7">
              {decision.applicantReasonAr?.trim()
                ? decision.applicantReasonAr
                : "لم يُرسل سبب مكتوب للمتقدم مع هذا القرار."}
            </dd>
          </div>
        </dl>
      </Collapsible>

      {data.package ? (
        <PackageSummary pkg={data.package} />
      ) : (
        <Collapsible
          id="appeal-package-heading"
          icon={<Package className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />}
          title="ملخص ملف العرض"
          summary="لا ملف عرض مرتبط بهذا القرار."
        >
          <p className="text-sm text-slate-600">لا ملف عرض مرتبط بهذا القرار.</p>
        </Collapsible>
      )}

      <Collapsible
        id="appeal-round-heading"
        icon={<Scale className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />}
        title="نتيجة الجولة"
      >
        {round ? (
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="min-w-0">
              <dt className="text-xs text-slate-500">النتيجة</dt>
              <dd className="font-black">
                {round.resultCategory
                  ? (ROUND_RESULT_LABELS_AR[
                      round.resultCategory as keyof typeof ROUND_RESULT_LABELS_AR
                    ] ?? "نتيجة مسجلة")
                  : "بلا نتيجة"}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-slate-500">المآل</dt>
              <dd className="font-bold">
                {round.outcome
                  ? (ROUND_OUTCOME_LABELS_AR[
                      round.outcome as keyof typeof ROUND_OUTCOME_LABELS_AR
                    ] ?? "مآل مسجل")
                  : "—"}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm leading-6 text-slate-600">
            صدر القرار بلا جولة تصويت (
            {DECISION_BASIS_LABELS_AR[decision.basis as keyof typeof DECISION_BASIS_LABELS_AR] ??
              "أساس مسجل"}
            ).
          </p>
        )}
      </Collapsible>

      <section aria-labelledby="appeal-previous-heading" className={card}>
        <div className="flex items-center gap-2">
          <History className="h-5 w-5 shrink-0 text-slate-500" aria-hidden />
          <h2 id="appeal-previous-heading" className="font-black">
            اعتراضات سابقة على الطلب
          </h2>
        </div>
        {previousAppeals.length ? (
          <ul className="mt-2 space-y-2">
            {previousAppeals.map(item => (
              <li key={item.appealId} className="rounded-xl bg-slate-50 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold">{APPEAL_TYPE_LABELS_AR[item.type]}</span>
                  <span className={`${badge} border-slate-200 bg-white text-slate-700`}>
                    {APPEAL_STATUS_LABELS_AR[item.status]}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  قُدّم <When value={item.filedAt} />
                  {item.resolvedAt ? (
                    <>
                      {" "}
                      · فُصل فيه <When value={item.resolvedAt} />
                    </>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-slate-500">لا اعتراضات سابقة على هذا الطلب.</p>
        )}
      </section>

      {action && (
        <>
          <ActionBarSpacer />
          <ActionBar
            label={action.label}
            onAction={action.onAction}
            disabled={action.disabled}
            busy={starting}
            hint={action.hint}
          />
        </>
      )}
      {appeal.status === "under_review" && mine && !blocked && (
        <ResolveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          data={data}
          userId={userId}
          onDone={async message => {
            setSheetOpen(false);
            setNotice(message);
            await detail.refetch();
          }}
        />
      )}
    </div>
  );
}

// ── درج الفصل ──

function ResolveSheet({
  open,
  onOpenChange,
  data,
  userId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: AppealDetail;
  userId: number;
  onDone: (message: string) => Promise<void>;
}) {
  const { appeal } = data;
  const resolve = trpc.appeals.resolve.useMutation();
  const attempt = useAttemptKey();
  const [outcome, setOutcome] = useState<AppealOutcome | null>(null);
  const [resolution, setResolution] = useState("");
  const [applicantReason, setApplicantReason] = useState("");
  const [delegationId, setDelegationId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const outcomeRef = useRef<HTMLInputElement>(null);
  const delegationRef = useRef<HTMLInputElement>(null);
  const resolutionRef = useRef<HTMLTextAreaElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const needsDelegation = appeal.type === "exception_request" && outcome === "accepted";
  const delegations = trpc.governance.delegations.list.useQuery(undefined, {
    enabled: open && needsDelegation,
    retry: false,
  });
  const supportTypes = trpc.supportTypes.list.useQuery(undefined, {
    enabled: open && needsDelegation,
    retry: false,
  });
  const typeNames = new Map(
    ((supportTypes.data ?? []) as Array<{ id: number; name: string }>).map(
      type => [type.id, type.name] as const
    )
  );
  // تفويضات الفاعل السارية بنطاق «اعتماد الاستثناء» وحدها (القاعدة 11) لمنتج الطلب أو لكل المنتجات (appeals.detail يعيد supportTypeId،
  // كما يفحص الخادم في appealDelegationFor)؛ والحد يُقارن بمبلغ حزمة القرار (recommendedAmount ثم tableAmount).
  const productId = data.application.supportTypeId;
  const mineActive: DelegationRow[] = ((delegations.data ?? []) as DelegationRow[]).filter(
    row =>
      row.delegateUserId === userId &&
      row.active &&
      row.scope === "exception_approval" &&
      (row.supportTypeId === null || row.supportTypeId === productId)
  );
  const amountRaw = data.package?.recommendedAmount ?? data.package?.tableAmount ?? null;
  const amount = amountRaw === null ? null : Number(amountRaw);
  const limitIssue = (row: DelegationRow): string | null =>
    row.maxAmount === null
      ? null
      : amount === null || !Number.isFinite(amount)
        ? "المبلغ في ملف العرض غير محدد، والتفويض محدود بمبلغ."
        : Number(row.maxAmount) < amount
          ? "حد التفويض أقل من المبلغ في ملف العرض."
          : null;
  const usable = mineActive.filter(row => limitIssue(row) === null);
  const resolutionText = resolution.trim();
  const reasonText = applicantReason.trim();
  /** يصل السبب المتقدمَ عبر safeReason المشتركة (الإشعار والخط الزمني وحالة الطلب): حرف لاتيني واحد يُسقطه كله، فلا يُرسل سبب لن يقرأه. */
  const reasonReachesApplicant = safeReason(reasonText) !== null;
  const reasonProblem =
    reasonText.length < APPLICANT_REASON_MIN
      ? `اكتب السبب الموجّه للمتقدم في ${APPLICANT_REASON_MIN} حرفًا على الأقل.`
      : !reasonReachesApplicant
        ? "اكتب السبب الموجّه للمتقدم بالعربية كله: الحروف اللاتينية (مثل SAR أو اسم بنك أو رمز) تمنع ظهوره للمتقدم. اكتب «ريال» بدل SAR، والأرقام مقبولة."
        : null;
  const blockedReason = !needsDelegation
    ? null
    : delegations.isLoading
      ? "يجري تحميل تفويضاتك…"
      : delegations.error
        ? "تعذر تحميل تفويضاتك. أعد المحاولة."
        : usable.length === 0
          ? STOP_REASONS.delegation_missing.staffMessageAr
          : null;

  const close = (next: boolean) => {
    if (!next) {
      setReviewing(false);
      setFailure(null);
    }
    onOpenChange(next);
  };
  const validate = () => {
    const next: Record<string, string> = {};
    const focus: Array<() => void> = [];
    if (!outcome) {
      next.outcome = "اختر نتيجة الفصل.";
      focus.push(() => outcomeRef.current?.focus());
    }
    if (
      needsDelegation &&
      (delegationId === null || !usable.some(row => row.id === delegationId))
    ) {
      next.delegation = "اختر التفويض الذي تقبل به طلب الاستثناء.";
      focus.push(() => delegationRef.current?.focus());
    }
    if (resolutionText.length < APPEAL_RESOLUTION_MIN) {
      next.resolution = `اكتب سبب الفصل الداخلي في ${APPEAL_RESOLUTION_MIN} حرفًا على الأقل.`;
      focus.push(() => resolutionRef.current?.focus());
    }
    if (reasonProblem) {
      next.reason = reasonProblem;
      focus.push(() => reasonRef.current?.focus());
    }
    setErrors(next);
    focus[0]?.();
    return Object.keys(next).length === 0;
  };
  const review = () => {
    if (blockedReason) return;
    setFailure(null);
    if (validate()) setReviewing(true);
  };
  const send = async () => {
    if (!outcome || sending) return;
    setSending(true);
    setFailure(null);
    const input = {
      appealId: appeal.id,
      outcome,
      resolution: resolutionText,
      applicantReasonAr: reasonText,
      ...(needsDelegation && delegationId !== null ? { delegationId } : {}),
    };
    try {
      await resolve.mutateAsync({
        ...input,
        idempotencyKey: attempt.keyFor(JSON.stringify(input)),
      });
      attempt.clear();
      setReviewing(false);
      await onDone(
        outcome === "accepted"
          ? "قُبل الاعتراض، وأُعيد فتح القرار لدراسته من جديد. أُشعر المتقدم بالسبب الذي كتبته له."
          : "رُفض الاعتراض، وبقي القرار الأول كما هو. أُشعر المتقدم بالسبب الذي كتبته له."
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذر حفظ الفصل. أعد المحاولة."));
    } finally {
      setSending(false);
    }
  };
  const errorText = (key: string, visible: boolean) =>
    errors[key] && visible ? errors[key] : undefined;
  const outcomeError = errorText("outcome", !outcome);
  const delegationError = errorText(
    "delegation",
    needsDelegation && (delegationId === null || !usable.some(row => row.id === delegationId))
  );
  const resolutionError = errorText("resolution", resolutionText.length < APPEAL_RESOLUTION_MIN);
  const reasonError = errors.reason && reasonProblem ? reasonProblem : undefined;
  const field =
    "mt-1 w-full rounded-xl border border-slate-200 bg-white p-3 text-base leading-7 outline-none focus:border-brand-500";
  const counter = (id: string, length: number, min: number, max: number, testId?: string) => (
    <p id={id} data-testid={testId} className="mt-1 text-xs text-slate-500">
      المكتوب{" "}
      <span dir="ltr" className="tabular-nums">
        {length}
      </span>{" "}
      من{" "}
      <span dir="ltr" className="tabular-nums">
        {max}
      </span>{" "}
      حرف، والحد الأدنى{" "}
      <span dir="ltr" className="tabular-nums">
        {min}
      </span>
      .
    </p>
  );

  return (
    <ActionSheet
      open={open}
      onOpenChange={close}
      title="الفصل في الاعتراض"
      description={
        reviewing
          ? "راجع النتيجة والنص الذي سيصل إلى المتقدم. الفصل يُكتب مرة واحدة ولا يُحذف."
          : "النتيجة، والسبب الداخلي للموظفين، والسبب الموجّه للمتقدم بلغة بسيطة."
      }
      stops={failure?.stops ?? []}
      audience="staff"
    >
      {reviewing && outcome ? (
        <div data-testid="resolve-review" className="space-y-3 text-sm">
          <p>
            <span className="font-black">النتيجة: </span>
            {OUTCOME_LABELS[outcome]}
          </p>
          <p className="leading-6 text-slate-700">{OUTCOME_HINTS[outcome]}</p>
          {needsDelegation && delegationId !== null && (
            <p>
              <span className="font-black">التفويض: </span>تفويض رقم <Num value={delegationId} />
            </p>
          )}
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs font-black text-slate-600">السبب الداخلي (للموظفين)</p>
            <p className="mt-1 whitespace-pre-line break-words leading-6">{resolutionText}</p>
          </div>
          <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 leading-6 text-sky-950">
            <p className="text-xs font-black">يصل المتقدم إشعار «فُصل في اعتراضك» وفيه:</p>
            <p className="mt-1 break-words">{reasonText}</p>
          </div>
          <FailureNote failure={failure} inSheet />
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أرسل الفصل
          </button>
          <button
            type="button"
            onClick={() => setReviewing(false)}
            className="min-h-11 w-full rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700"
          >
            رجوع للتعديل
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <p id="resolve-outcome-heading" className="text-sm font-black">
              نتيجة الفصل
            </p>
            <div
              role="radiogroup"
              aria-labelledby="resolve-outcome-heading"
              aria-invalid={outcomeError ? true : undefined}
              aria-describedby={outcomeError ? "resolve-outcome-error" : undefined}
              className="mt-2 grid gap-2"
            >
              {(["accepted", "rejected"] as const).map((value, index) => (
                <label
                  key={value}
                  className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border-2 p-3 ${outcome === value ? "border-brand-600 bg-brand-50" : "border-slate-200 bg-white"}`}
                >
                  <input
                    ref={index === 0 ? outcomeRef : undefined}
                    type="radio"
                    name="appeal-outcome"
                    value={value}
                    checked={outcome === value}
                    onChange={() => {
                      setOutcome(value);
                      setDelegationId(null);
                    }}
                    aria-labelledby={`resolve-outcome-${value}`}
                    aria-describedby={`resolve-outcome-${value}-hint`}
                    className="mt-1 h-5 w-5 shrink-0 accent-brand-700"
                  />
                  <span className="min-w-0">
                    <span id={`resolve-outcome-${value}`} className="block font-black">
                      {OUTCOME_LABELS[value]}
                    </span>
                    <span
                      id={`resolve-outcome-${value}-hint`}
                      className="mt-0.5 block text-xs leading-5 text-slate-600"
                    >
                      {OUTCOME_HINTS[value]}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {outcomeError && (
              <p
                id="resolve-outcome-error"
                role="alert"
                className="mt-1 text-sm font-bold text-rose-700"
              >
                {outcomeError}
              </p>
            )}
          </div>

          {needsDelegation && (
            <div>
              <p id="resolve-delegation-heading" className="text-sm font-black">
                التفويض المستعمل
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                قبول طلب الاستثناء يشترط تفويضًا ساريًا لك بنطاق «
                {DELEGATION_SCOPE_LABELS_AR.exception_approval}» يغطي نوع الدعم والمبلغ في ملف العرض
                ({money(amountRaw)}). يتحقق الخادم من النطاق والبرنامج والحد عند الإرسال.
              </p>
              {delegations.isLoading ? (
                <p role="status" className="mt-2 flex items-center gap-2 text-sm text-slate-600">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  يجري تحميل تفويضاتك…
                </p>
              ) : delegations.error ? (
                <div
                  role="alert"
                  className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold text-rose-900"
                >
                  <p id="resolve-review-blocked">تعذر تحميل تفويضاتك. أعد المحاولة.</p>
                  <button
                    type="button"
                    onClick={() => void delegations.refetch()}
                    className="mt-2 min-h-11 rounded-xl bg-rose-800 px-4 text-sm font-black text-white"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : mineActive.length === 0 ? (
                <p
                  id="resolve-review-blocked"
                  data-testid="no-delegation"
                  role="alert"
                  className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
                >
                  {STOP_REASONS.delegation_missing.staffMessageAr} اطلب تفويضًا من صاحب اعتماد آخر في
                  صفحة «التفويضات»، أو افصل بالرفض.
                </p>
              ) : (
                <div
                  role="radiogroup"
                  aria-labelledby="resolve-delegation-heading"
                  aria-invalid={delegationError ? true : undefined}
                  aria-describedby={delegationError ? "resolve-delegation-error" : undefined}
                  className="mt-2 grid gap-2"
                >
                  {mineActive.map((row, index) => {
                    const issue = limitIssue(row);
                    return (
                      <label
                        key={row.id}
                        className={`flex min-h-14 items-start gap-3 rounded-2xl border-2 p-3 ${issue ? "cursor-not-allowed border-slate-200 bg-slate-50 opacity-70" : delegationId === row.id ? "cursor-pointer border-brand-600 bg-brand-50" : "cursor-pointer border-slate-200 bg-white"}`}
                      >
                        <input
                          ref={index === 0 ? delegationRef : undefined}
                          type="radio"
                          name="appeal-delegation"
                          value={row.id}
                          checked={delegationId === row.id}
                          disabled={Boolean(issue)}
                          onChange={() => setDelegationId(row.id)}
                          aria-labelledby={`resolve-delegation-${row.id}`}
                          aria-describedby={`resolve-delegation-${row.id}-hint`}
                          className="mt-1 h-5 w-5 shrink-0 accent-brand-700"
                        />
                        <span className="min-w-0">
                          <span id={`resolve-delegation-${row.id}`} className="block font-black">
                            تفويض رقم <Num value={row.id} />
                          </span>
                          <span
                            id={`resolve-delegation-${row.id}-hint`}
                            className="mt-0.5 block text-xs leading-5 text-slate-600"
                          >
                            {row.supportTypeId === null
                              ? "كل أنواع الدعم"
                              : (typeNames.get(row.supportTypeId) ?? "نوع دعم محدد")}{" "}
                            · الحد {row.maxAmount === null ? "بلا حد" : money(row.maxAmount)} ·{" "}
                            {row.effectiveTo ? (
                              <>
                                ساري حتى <When value={row.effectiveTo} />
                              </>
                            ) : (
                              "بلا تاريخ انتهاء"
                            )}{" "}
                            · المرجع{" "}
                            <bdi className="wrap-anywhere">
                              {authoredText(row.documentReference, "مرجع مسجل")}
                            </bdi>
                            {issue ? (
                              <span className="block font-bold text-rose-800">{issue}</span>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                  {usable.length === 0 && (
                    <p
                      id="resolve-review-blocked"
                      data-testid="no-delegation"
                      role="alert"
                      className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
                    >
                      {STOP_REASONS.delegation_missing.staffMessageAr}
                    </p>
                  )}
                </div>
              )}
              {delegationError && (
                <p
                  id="resolve-delegation-error"
                  role="alert"
                  className="mt-1 text-sm font-bold text-rose-700"
                >
                  {delegationError}
                </p>
              )}
            </div>
          )}

          <div>
            <label htmlFor="resolve-resolution" className="block text-sm font-black">
              سبب الفصل الداخلي
            </label>
            <textarea
              id="resolve-resolution"
              ref={resolutionRef}
              value={resolution}
              onChange={event => setResolution(event.target.value)}
              maxLength={APPEAL_RESOLUTION_MAX}
              rows={4}
              placeholder="للموظفين فقط: ما راجعته وما بنيت عليه الفصل"
              aria-invalid={resolutionError ? true : undefined}
              aria-describedby={[
                "resolve-resolution-counter",
                resolutionError ? "resolve-resolution-error" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              className={field}
            />
            {counter(
              "resolve-resolution-counter",
              resolutionText.length,
              APPEAL_RESOLUTION_MIN,
              APPEAL_RESOLUTION_MAX
            )}
            {resolutionError && (
              <p
                id="resolve-resolution-error"
                role="alert"
                className="mt-1 text-sm font-bold text-rose-700"
              >
                {resolutionError}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="resolve-applicant-reason" className="block text-sm font-black">
              السبب الموجّه للمتقدم
            </label>
            <textarea
              id="resolve-applicant-reason"
              ref={reasonRef}
              value={applicantReason}
              onChange={event => setApplicantReason(event.target.value)}
              maxLength={APPLICANT_REASON_MAX}
              rows={3}
              placeholder="بلغة بسيطة، بلا أسماء الموظفين ولا تفاصيل التصويت ولا السبب الداخلي"
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={[
                "resolve-applicant-reason-counter",
                reasonError ? "resolve-applicant-reason-error" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              className={field}
            />
            {counter(
              "resolve-applicant-reason-counter",
              reasonText.length,
              APPLICANT_REASON_MIN,
              APPLICANT_REASON_MAX,
              "applicant-reason-counter"
            )}
            {reasonError && (
              <p
                id="resolve-applicant-reason-error"
                role="alert"
                className="mt-1 text-sm font-bold text-rose-700"
              >
                {reasonError}
              </p>
            )}
            {reasonText.length > 0 &&
              (reasonReachesApplicant ? (
                <div
                  data-testid="applicant-reason-preview"
                  className="mt-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm leading-6 text-sky-950"
                >
                  <p className="text-xs font-black">
                    هكذا يقرؤه المتقدم في إشعار «فُصل في اعتراضك»:
                  </p>
                  <p className="mt-1 whitespace-pre-line break-words">{reasonText}</p>
                </div>
              ) : (
                <div
                  data-testid="applicant-reason-preview"
                  className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
                >
                  في هذا السبب حروف لاتينية، فلن يظهر للمتقدم في الإشعار ولا في صفحة طلبه. اكتبه
                  بالعربية كله.
                </div>
              ))}
          </div>
          <FailureNote failure={failure} inSheet />
          <button
            type="button"
            onClick={review}
            disabled={Boolean(blockedReason)}
            aria-describedby={blockedReason ? "resolve-review-blocked" : undefined}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            <UserRound className="h-4 w-4" aria-hidden />
            راجع قبل الإرسال
          </button>
          {blockedReason && delegations.isLoading && (
            <p id="resolve-review-blocked" className="text-xs font-bold text-slate-600">
              {blockedReason}
            </p>
          )}
        </div>
      )}
    </ActionSheet>
  );
}
