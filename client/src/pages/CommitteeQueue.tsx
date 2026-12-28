import React, { useState } from "react";
import { ChevronLeft, Gavel, Loader2, PlayCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { ActionSheet } from "@/components/workflow";
import { homePathFor } from "@/const";
import { useOrganizationTerms } from "@/hooks/useOrganization";
import { trpc } from "@/lib/trpc";
import {
  newIdempotencyKey,
  workflowStopsFromError,
  workflowToneClass,
  ACCESS_LOGGED_QUERY_OPTIONS,
} from "@/lib/support";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import {
  ATTENDANCE_LABELS_AR,
  RECUSAL_LABELS_AR,
  ROUND_RESULT_LABELS_AR,
  ROUND_STATUS_LABELS_AR,
} from "@shared/presentationLabels";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  COMMITTEE_PAGE_SIZE,
  committeeClient,
  FailureNote,
  formatWhen,
  ReturnSheet,
  type MyRoundRow,
  type PreparationRow,
  type RoundTab,
} from "./CommitteeRound";
import { AccessGate, PageShell } from "./UsersManagement";
import { PageNav, useCursorPages } from "@/components/states";

/**
 * طابور اللجنة (/committee). التبويبات
 *   «بانتظار صوتي» و«جولات مفتوحة» و«منتهية»: committee.myRounds({tab}) للجولات التي الفاعل في لقطة أعضائها، والنتيجة بعد الإغلاق فقط.
 *   «قيد الإعداد» (committee.session.manage): committee.preparationQueue، ومنه يفتح الرئيس التصويت (openRound) بدرج تأكيد يذكر الحزمة،
 *     أو يعيد الطلب للدراسة (T19 يقبل in_preparation) بمعرّف الطلب من صف الخادم.
 *   «لا تبلغ شرط العرض» (decision.record مع application.read.committee): مصادر T21 من applications.reviewQueue، أي المقدَّمة التي لم تُحل
 *     لأنها لا تبلغ حد العرض (المداولة not_required)، ومنها يفتح الرئيس صفحة الطلب ليسجّل قرار عدم العرض.
 * كل تبويب يطلب بياناته وحده حين يُختار. الخادم هو السلطة في النطاق والصلاحية؛ التصفية هنا للعرض.
 * الترقيم بالمؤشر (usePaged): الخادم يعيد COMMITTEE_PAGE_SIZE صفًا على الأكثر بالأحدث أولًا، فالصفحة الممتلئة تُظهر «عرض المزيد».
 */
type Tab = RoundTab | "preparation" | "non_presentation";
const TAB_LABELS: Record<Tab, string> = {
  awaiting_my_vote: "بانتظار صوتي",
  open: "جولات مفتوحة",
  closed: "منتهية",
  preparation: "قيد الإعداد",
  non_presentation: "لا تبلغ شرط العرض",
};
const EMPTY: Record<Tab, string> = {
  awaiting_my_vote: "لا توجد جولات بانتظار صوتك الآن.",
  open: "لا توجد جولات مفتوحة.",
  closed: "لا توجد جولات منتهية بعد.",
  preparation: "لا توجد طلبات جاهزة لفتح التصويت.",
  non_presentation: "لا توجد طلبات لا تبلغ شرط العرض بانتظار القرار.",
};
const TAB_KEY = "committee.queue.tab";
const ROUND_TABS: readonly RoundTab[] = ["awaiting_my_vote", "open", "closed"];
const isTab = (value: unknown): value is Tab =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(TAB_LABELS, value);
const readStoredTab = (): string | null => {
  try {
    return localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
};
const storeTab = (value: Tab) => {
  try {
    localStorage.setItem(TAB_KEY, value);
  } catch {
    /* تخزين محجوب: يبقى التبويب للجلسة فقط */
  }
};
const touch = "min-h-11";
const emptyNote = (text: string) => (
  <p className="mt-3 rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
    {text}
  </p>
);
const Spinner = () => (
  <div role="status" className="flex justify-center py-10">
    <Loader2 className="h-7 w-7 animate-spin text-brand-700" aria-hidden />
    <span className="sr-only">جارٍ التحميل</span>
  </div>
);
const ErrorNote = ({ message }: { message: string }) => (
  <p
    role="alert"
    className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-800"
  >
    {message}
  </p>
);

/**
 * ترقيم بالمؤشر: earlier صفوف الصفحات السابقة مجمّدة، والاستعلام للصفحة الحالية. المؤشر معرّف آخر صف (الخادم lt(id, cursor) بالأحدث
 * أولًا)، فلا تتكرر صفوف بين الصفحات. reset يعود للصفحة الأولى بعد فعل يغيّر القائمة (وإعادة الجلب حينها لمفتاحها).
 */
type Paged<Row> = { cursor?: number; earlier: Row[] };
function usePaged<Row>() {
  const [page, setPage] = useState<Paged<Row>>({ earlier: [] });
  const merge = (current: Row[] | undefined) => [...page.earlier, ...(current ?? [])];
  return {
    cursor: page.cursor,
    earlier: page.earlier,
    merge,
    more: (rows: Row[], lastId: number) => setPage({ cursor: lastId, earlier: rows }),
    reset: () => setPage({ earlier: [] }),
  };
}
/** ذيل القائمة: تحميل الصفحة التالية أو خطؤها، أو «عرض المزيد» حين تمتلئ الصفحة الحالية. */
function PageTail({
  query,
  current,
  onMore,
}: {
  query: { isLoading: boolean; error?: { message: string } | null };
  current: unknown[] | undefined;
  onMore: () => void;
}) {
  if (query.isLoading) return <Spinner />;
  if (query.error) return <ErrorNote message={query.error.message} />;
  return (current?.length ?? 0) >= COMMITTEE_PAGE_SIZE ? (
    <button
      type="button"
      onClick={onMore}
      className={`${touch} mt-3 flex w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800`}
    >
      عرض المزيد
    </button>
  ) : null;
}

// ── تبويبات الجولات ──
function RoundCard({ row }: { row: MyRoundRow }) {
  const [, setLocation] = useLocation();
  const closed = row.status === "closed";
  const chip = "rounded-full border px-2.5 py-1 text-xs font-bold";
  return (
    <article
      aria-label={`الجولة ${row.roundNumber} للطلب رقم ${row.applicationId}: ${row.supportTypeName}`}
      className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-black">{row.supportTypeName}</p>
          <p className="mt-0.5 text-sm font-bold text-slate-700">
            طلب رقم <span dir="ltr">{row.applicationId}</span> · الجولة{" "}
            <span dir="ltr">{row.roundNumber}</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            ملف العرض رقم <span dir="ltr">{row.packageId}</span> · البصمة{" "}
            <span dir="ltr" className="font-mono">
              {row.contentHashPrefix.slice(0, 8)}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            فُتحت {formatWhen(row.openedAt)}
            {closed && row.closedAt ? ` · أُغلقت ${formatWhen(row.closedAt)}` : ""}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-black text-slate-700">
          {ROUND_STATUS_LABELS_AR[row.status] ?? "حالة غير معروفة"}
        </span>
      </div>
      <ul aria-label="حالتي في الجولة" className="mt-2 flex flex-wrap gap-1.5">
        <li
          className={`${chip} ${workflowToneClass[row.me.attendance === "present" ? "success" : "action"]}`}
        >
          {row.me.attendance ? ATTENDANCE_LABELS_AR[row.me.attendance] : "لم يُسجَّل حضورك"}
        </li>
        {row.me.recusal && row.me.recusal !== "none" && (
          <li className={`${chip} ${workflowToneClass.neutral}`}>
            {RECUSAL_LABELS_AR[row.me.recusal]}
          </li>
        )}
        {(!row.me.recusal || row.me.recusal === "none") && (
          <li className={`${chip} ${workflowToneClass[row.me.voted ? "success" : "action"]}`}>
            {row.me.voted ? "صوّتّ" : "لم تصوّت بعد"}
          </li>
        )}
        {closed && row.resultCategory && (
          <li className={`${chip} ${workflowToneClass.info}`}>
            النتيجة: {ROUND_RESULT_LABELS_AR[row.resultCategory]}
          </li>
        )}
      </ul>
      <button
        type="button"
        onClick={() => setLocation(`/committee/round/${row.roundId}`)}
        className={`${touch} mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white`}
      >
        افتح الجولة
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </button>
    </article>
  );
}

function RoundsTab({ tab }: { tab: RoundTab }) {
  const paged = usePaged<MyRoundRow>();
  const query = committeeClient().myRounds.useQuery(
    { tab, ...(paged.cursor ? { cursor: paged.cursor } : {}) },
    { enabled: true, retry: false }
  );
  const rows = paged.merge(query.data);
  if (!paged.earlier.length && (query.isLoading || query.error))
    return <PageTail query={query} current={undefined} onMore={() => undefined} />;
  return rows.length ? (
    <>
      <div className="mt-3 grid gap-3">
        {rows.map(row => (
          <RoundCard key={row.roundId} row={row} />
        ))}
      </div>
      <PageTail
        query={query}
        current={query.data}
        onMore={() => paged.more(rows, rows[rows.length - 1].roundId)}
      />
    </>
  ) : (
    emptyNote(EMPTY[tab])
  );
}

// ── قيد الإعداد (الرئيس) ──
type Failure = { message: string; stops: StopReasonCode[] };
function OpenRoundSheet({
  row,
  onOpenChange,
}: {
  row: PreparationRow | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [, setLocation] = useLocation();
  const openRound = committeeClient().openRound.useMutation();
  const [key, setKey] = useState(newIdempotencyKey);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [forPackage, setForPackage] = useState<number | null>(null);
  // مفتاح لكل حزمة: يبقى عند إعادة المحاولة للحزمة نفسها، ويتجدد لحزمة أخرى.
  if (row && row.packageId !== forPackage) {
    setForPackage(row.packageId);
    setKey(newIdempotencyKey());
    setFailure(null);
  }
  async function submit() {
    if (!row) return;
    setFailure(null);
    try {
      const result = await openRound.mutateAsync({
        applicationId: row.applicationId,
        packageId: row.packageId,
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onOpenChange(false);
      setLocation(`/committee/round/${result.roundId}`);
    } catch (error) {
      setFailure({
        message: error instanceof Error && error.message ? error.message : "تعذر فتح التصويت.",
        stops: workflowStopsFromError(error),
      });
    }
  }
  return (
    <ActionSheet
      open={row !== null}
      onOpenChange={onOpenChange}
      title="فتح التصويت"
      description="تُلتقط قائمة الأعضاء الساريين لحظة الفتح، ويُشعَرون بالجولة. يصوّت الأعضاء على ملف العرض الثابت هذا وحده."
      stops={failure?.stops}
      audience="staff"
    >
      {row && (
        <p
          data-testid="open-round-summary"
          className="rounded-xl bg-slate-50 p-3 text-sm font-bold leading-7"
        >
          {row.supportTypeName} · طلب رقم <span dir="ltr">{row.applicationId}</span>
          <br />
          ملف العرض رقم <span dir="ltr">{row.packageId}</span> (البصمة{" "}
          <span dir="ltr" className="font-mono">
            {row.contentHashPrefix.slice(0, 8)}
          </span>
          )، ثُبّت {formatWhen(row.packageCreatedAt)}
        </p>
      )}
      <FailureNote failure={failure} inSheet />
      <button
        type="button"
        onClick={submit}
        disabled={!row || openRound.isPending}
        className={`${touch} mt-3 flex w-full items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`}
      >
        تأكيد فتح التصويت
      </button>
    </ActionSheet>
  );
}

function PreparationTab() {
  const paged = usePaged<PreparationRow>();
  const query = committeeClient().preparationQueue.useQuery(
    paged.cursor ? { cursor: paged.cursor } : {},
    { enabled: true, retry: false }
  );
  const [selected, setSelected] = useState<PreparationRow | null>(null);
  const [returning, setReturning] = useState<PreparationRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rows = paged.merge(query.data);
  if (!paged.earlier.length && (query.isLoading || query.error))
    return <PageTail query={query} current={undefined} onMore={() => undefined} />;
  // بعد الإعادة للدراسة تتغير القائمة: إعادة جلب الصفحة الأولى إن كانت المعروضة، وإلا العودة إليها (يُجلب مفتاحها من جديد).
  const reload = () => {
    if (paged.cursor === undefined) void query.refetch();
    else paged.reset();
  };
  return (
    <>
      {notice && (
        <p
          role="status"
          className="mt-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold text-brand-950"
        >
          {notice}
        </p>
      )}
      {rows.length ? (
        <div className="mt-3 grid gap-3">
          {rows.map(row => (
            <article
              key={row.packageId}
              aria-label={`طلب رقم ${row.applicationId}: ${row.supportTypeName}`}
              className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
            >
              <p className="font-black">{row.supportTypeName}</p>
              <p className="mt-0.5 text-sm font-bold text-slate-700">
                طلب رقم <span dir="ltr">{row.applicationId}</span>
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                ملف العرض رقم <span dir="ltr">{row.packageId}</span> · البصمة{" "}
                <span dir="ltr" className="font-mono">
                  {row.contentHashPrefix.slice(0, 8)}
                </span>{" "}
                · ثُبّت {formatWhen(row.packageCreatedAt)}
              </p>
              {!row.dataRevisionMatches && (
                <p className="mt-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  تغيّرت بيانات الطلب بعد تثبيت ملف العرض، فيلزم إحالة جديدة قبل فتح التصويت، أو أعِد
                  الطلب للدراسة.
                </p>
              )}
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSelected(row)}
                  disabled={!row.dataRevisionMatches}
                  className={`${touch} flex w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`}
                >
                  <PlayCircle className="h-4 w-4" aria-hidden />
                  فتح التصويت
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setReturning(row);
                  }}
                  className={`${touch} flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-black text-amber-950`}
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  إعادة للدراسة
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        emptyNote(EMPTY.preparation)
      )}
      {rows.length > 0 && (
        <PageTail
          query={query}
          current={query.data}
          onMore={() => paged.more(rows, rows[rows.length - 1].applicationId)}
        />
      )}
      <OpenRoundSheet
        row={selected}
        onOpenChange={open => {
          if (!open) setSelected(null);
        }}
      />
      {returning && (
        <ReturnSheet
          key={returning.applicationId}
          open
          onOpenChange={open => {
            if (!open) setReturning(null);
          }}
          applicationId={returning.applicationId}
          onDone={() => {
            setNotice(`أُعيد الطلب رقم ${returning.applicationId} للدراسة.`);
            reload();
          }}
        />
      )}
    </>
  );
}

// ── مصادر T21 (لا تبلغ شرط العرض: اسم المسرد بدل «دون حد العرض») ──
type QueueRow = {
  application: {
    id: number;
    state: string;
    referenceCode: string;
    updatedAt?: Date | string | null;
    requestStatus?: string | null;
    deliberationStatus?: string | null;
  };
  supportTypeName: string;
};
/** مقدَّم لم يُحل (المداولة not_required): لا يصل إلى طابور اللجنة إلا مصدرًا لقرار عدم العرض (T21). */
const isNonPresentationRow = (row: QueueRow) =>
  row.application.requestStatus === "submitted" &&
  row.application.deliberationStatus === "not_required";
const formatDate = (value: Date | string | null | undefined) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("ar-SA-u-nu-latn", {
        timeZone: "Asia/Riyadh",
        year: "numeric",
        month: "short",
        day: "numeric",
      });
};

function NonPresentationTab() {
  const [, setLocation] = useLocation();
  const pages = useCursorPages();
  const queue = trpc.applications.reviewQueue.useQuery(
    { cursor: pages.cursor },
    { enabled: true, ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  if (queue.isLoading) return <Spinner />;
  if (queue.error) return <ErrorNote message={queue.error.message} />;
  const rows = ((queue.data?.items ?? []) as QueueRow[]).filter(isNonPresentationRow);
  const title = `لا تبلغ شرط العرض على اللجنة: بانتظار قرار عدم العرض (${rows.length})`;
  if (!rows.length && pages.page <= 1 && !queue.data?.nextCursor)
    return emptyNote(EMPTY.non_presentation);
  return (
    <section aria-label={title} className="mt-4">
      <div className="flex items-center gap-2">
        <Gavel className="h-5 w-5 text-amber-800" aria-hidden />
        <h2 className="text-lg font-black">{title}</h2>
      </div>
      <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950">
        طلبات لم تُحل إلى اللجنة لأنها لا تبلغ النقاط المطلوبة للقبول ولو بأقصى نقاط التصويت. يسجّل
        الرئيس قرار عدم العرض بعد رأي الباحث المكتوب.
      </p>
      <div className="mt-3 grid gap-3">
        {rows.map(row => (
          <article
            key={row.application.id}
            aria-label={`طلب رقم ${row.application.id}: ${row.supportTypeName}`}
            className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <p className="font-black">{row.supportTypeName}</p>
            <p className="mt-0.5 text-sm font-bold text-slate-700">
              طلب رقم <span dir="ltr">{row.application.id}</span>
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              <bdi dir="ltr" className="whitespace-nowrap">
                {row.application.referenceCode}
              </bdi>
              {formatDate(row.application.updatedAt)
                ? ` · آخر تحديث ${formatDate(row.application.updatedAt)}`
                : ""}
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setLocation(`/application/${row.application.id}`)}
                className={`${touch} flex items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white`}
              >
                <Gavel className="h-4 w-4" aria-hidden />
                سجّل القرار
              </button>
            </div>
          </article>
        ))}
      </div>
      <PageNav
        page={pages.page}
        nextCursor={queue.data?.nextCursor}
        onOlder={pages.older}
        onNewer={pages.newer}
      />
    </section>
  );
}

export default function CommitteeQueue() {
  const { user, loading, isAuthenticated } = useAuth();
  const search = useSearch();
  const canRounds = hasAnyPermission(user, ["committee.vote", "committee.session.manage"]);
  const canPrepare = hasPermission(user, "committee.session.manage");
  const canNonPresentation =
    hasPermission(user, "decision.record") && hasPermission(user, "application.read.committee");
  const tabs: Tab[] = [
    ...(canRounds ? ROUND_TABS : []),
    ...(canPrepare ? ["preparation" as const] : []),
    ...(canNonPresentation ? ["non_presentation" as const] : []),
  ];
  const requested = new URLSearchParams(search).get("tab");
  const [chosen, setChosen] = useState<Tab | null>(() => {
    const value = isTab(requested) ? requested : readStoredTab();
    return isTab(value) ? value : null;
  });
  const active: Tab | undefined = chosen && tabs.includes(chosen) ? chosen : tabs[0];
  const choose = (value: Tab) => {
    setChosen(value);
    storeTab(value);
  };
  // اسم اللجنة من إعدادات الجهة («اسم اللجنة») يظهر في كل صفحات اللجنة؛ الافتراضي «اللجنة» فلا يتغير النص بلا ضبط.
  const { committeeAr } = useOrganizationTerms();
  return (
    <PageShell
      title={`طلبات ${committeeAr}`}
      subtitle={
        canPrepare
          ? "جولات التصويت التي أنت عضو فيها، والطلبات الجاهزة لفتح التصويت."
          : "جولات التصويت التي أنت عضو فيها: افتح الجولة لقراءة ملف العرض والإفصاح والتصويت."
      }
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={tabs.length > 0}
        forbiddenTitle={`طلبات ${committeeAr} لأعضاء ${committeeAr} فقط`}
        forbiddenDetail="حسابك لا يحمل صلاحية اللجنة. إن كنت عضوًا في اللجنة فاطلب الدور من مدير النظام."
        home={homePathFor(user)}
      >
        <div role="tablist" aria-label={`أقسام ${committeeAr}`} className="flex flex-wrap gap-2">
          {tabs.map(value => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`committee-tab-${value}`}
              aria-selected={value === active}
              aria-controls="committee-tab-panel"
              onClick={() => choose(value)}
              className={`${touch} rounded-xl border px-3 text-sm font-bold ${value === active ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-700"}`}
            >
              {TAB_LABELS[value]}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id="committee-tab-panel"
          aria-labelledby={active ? `committee-tab-${active}` : undefined}
          className="min-w-0"
        >
          {active === "preparation" ? (
            <PreparationTab />
          ) : active === "non_presentation" ? (
            <NonPresentationTab />
          ) : active ? (
            <RoundsTab key={active} tab={active} />
          ) : null}
        </div>
      </AccessGate>
    </PageShell>
  );
}
