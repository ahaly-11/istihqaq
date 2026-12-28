import React, { useMemo, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import DashboardLayout from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Link } from "wouter";
import {
  Activity,
  CalendarDays,
  Download,
  Filter,
  GitBranch,
  KeyRound,
  ShieldAlert,
  Timer,
  UserRoundPlus,
} from "lucide-react";
import { arabicSafeText } from "@shared/presentationLabels";
import { hasPermission } from "@shared/permissions";
import { AUDIT_EVENT_LABELS_AR } from "@shared/auditEventLabels";
import { riyadhDateTimeText } from "@shared/workflow/applicantStatus";
import { useOrganization } from "@/hooks/useOrganization";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";

const eventOptions = Object.entries(AUDIT_EVENT_LABELS_AR);
/** تبويبات السجل للمدقق: الأحداث (القائم)، وتشغيل المهام (audit.jobRuns)، وسجل الوصول (audit.accessLog بمؤشر الصفحات). */
const AUDIT_TABS = [
  { key: "events", label: "الأحداث" },
  { key: "jobs", label: "تشغيل المهام" },
  { key: "access", label: "سجل الوصول" },
] as const;
type AuditTab = (typeof AUDIT_TABS)[number]["key"];
/** أسماء المهام المجدولة (server/jobs/registry.ts JOB_NAMES) وحالات تشغيلها (job_runs.status)؛ والاسم غير المعروف يُعرض رمزًا LTR. */
const JOB_NAME_LABELS: Record<string, string> = {
  reconcile_legacy_axes: "مطابقة محاور الطلبات القديمة",
  deadline_reminders: "تذكيرات المهل",
  completion_expiry: "انقضاء مهل الاستكمال",
  sms_dispatch: "إرسال الرسائل النصية",
  appeal_window_expiry: "انقضاء مهلة الاعتراض",
  periodic_reverification: "إعادة التحقق الدورية",
  activate_scheduled_versions: "تفعيل النسخ المجدولة",
  move_to_successor_version: "نقل الطلبات إلى النسخة الجديدة من البرنامج",
};
const JOB_STATUS_LABELS: Record<string, string> = {
  running: "قيد التشغيل",
  succeeded: "نجح",
  failed: "فشل",
  skipped_locked: "تُخطي لوجود تشغيل قائم",
  abandoned: "متروك",
};
/** موارد سجل الوصول (SENSITIVE_ACCESS_RESOURCES) ونطاقاته (applicationReadScope، وaudit لسلسلة التتبع). */
const ACCESS_RESOURCE_LABELS: Record<string, string> = {
  package: "ملف العرض على اللجنة",
  document: "مرفق",
  trace_chain: "سلسلة التتبع",
  non_presentation_source: "مصدر قرار عدم العرض",
};
const ACCESS_SCOPE_LABELS: Record<string, string> = {
  own: "نطاق المتقدم",
  submitted: "نطاق المدخل",
  committee: "نطاق اللجنة",
  casework: "نطاق الدراسة",
  all: "كل الطلبات",
  audit: "نطاق التدقيق",
};
const ACCESS_PAGE_SIZE = 30;
/** الأحداث تُعرض على دفعات (عرض المزيد) لتبقى الشاشة الأولى قصيرة على الجوال؛ والخادم يرجع حتى AUDIT_FETCH_LIMIT. */
const EVENTS_PAGE_SIZE = 10;
const AUDIT_FETCH_LIMIT = 80;
const timeRangeLabels = {
  all: "كل الفترات",
  day: "آخر 24 ساعة",
  week: "آخر 7 أيام",
  month: "آخر 30 يومًا",
} as const;

type AuditItem = {
  scope: string;
  eventType: string;
  message: string;
  createdAt: Date;
  referenceCode: string | null;
  applicationId?: number | null;
  actorName: string;
  actorRole: string | null;
};
type JobRunItem = {
  id: number;
  jobName: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  processedCount: number | null;
  errorMessage: string | null;
};
type AccessLogItem = {
  id: number;
  actorName: string;
  referenceCode: string;
  resource: string;
  resourceId: number | null;
  roundId: number | null;
  scope: string;
  allowed: boolean;
  createdAt: Date;
};
type ListQuery<T> = { data?: T; isLoading: boolean; error: { message: string } | null };
type AuditData = {
  summary: { matchedEvents: number; preDisbursementApprovals: number; systemEvents: number };
  items: AuditItem[];
};
type AuditQuery = {
  data?: AuditData;
  isLoading: boolean;
  error: { message: string } | null;
  refetch?: () => unknown;
};

function arabicAuditMessage(message: string) {
  return arabicSafeText(message, "تفصيل حدث مسجل في سجل التدقيق");
}

function Content() {
  const { user, refresh } = useAuth();
  const org = useOrganization();
  // كل قسم يُطلب ويُعرض بصلاحيته: السجل للمدقق، وحسابات التجربة لمدير النظام في بيئة التطوير فقط.
  const canAudit = hasPermission(user, "audit.read");
  const canManageDemo = hasPermission(user, "demo.manage");
  const demoOptions = trpc.auth.demoOptions.useQuery(undefined, {
    retry: false,
    enabled: canManageDemo,
  });
  const showDemo = canManageDemo && Boolean(demoOptions.data?.enabled);
  const utils = trpc.useUtils();
  const [timeRange, setTimeRange] = useState<keyof typeof timeRangeLabels>("all");
  const [referenceInput, setReferenceInput] = useState("");
  const [eventTypeInput, setEventTypeInput] = useState("");
  const [appliedReference, setAppliedReference] = useState("");
  const [appliedEventType, setAppliedEventType] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const auditInput = useMemo(
    () => ({
      limit: AUDIT_FETCH_LIMIT,
      timeRange,
      referenceCode: appliedReference || undefined,
      eventType: appliedEventType || undefined,
    }),
    [timeRange, appliedReference, appliedEventType]
  );
  const audit = trpc.audit.list.useQuery(auditInput, { enabled: canAudit });
  const [tab, setTab] = useState<AuditTab>("events");
  // مؤشرات صفحات سجل الوصول: المكدس فارغ للصفحة الأحدث، و«الأقدم» يدفع nextCursor و«الأحدث» يسحبه.
  const [accessCursors, setAccessCursors] = useState<number[]>([]);
  const jobRuns = trpc.audit.jobRuns.useQuery(
    { limit: 50 },
    { enabled: canAudit && tab === "jobs" }
  );
  const accessLog = trpc.audit.accessLog.useQuery(
    { limit: ACCESS_PAGE_SIZE, cursor: accessCursors[accessCursors.length - 1] },
    { enabled: canAudit && tab === "access" }
  );
  const secondAdmin = trpc.users.demoSecondStatus.useQuery(undefined, { enabled: showDemo });
  const caseWorker = trpc.users.demoCaseWorkerStatus.useQuery(undefined, { enabled: showDemo });
  const invalidateAudit = () => (canAudit ? utils.audit.list.invalidate() : Promise.resolve());
  const createSecond = trpc.users.createSecondDemoAdmin.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.users.demoSecondStatus.invalidate(), invalidateAudit()]);
    },
  });
  const createCaseWorker = trpc.users.createDemoCaseWorker.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.users.demoCaseWorkerStatus.invalidate(), invalidateAudit()]);
    },
  });
  const demoSignIn = trpc.auth.demoSignIn.useMutation();
  const switchTo = async (slot: "second" | "case_worker") => {
    await demoSignIn.mutateAsync({ slot });
    await refresh();
    window.location.assign(slot === "case_worker" ? "/casework" : "/admin");
  };
  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    setAppliedReference(referenceInput.trim().toUpperCase());
    setAppliedEventType(eventTypeInput);
  };
  const clearFilters = () => {
    setTimeRange("all");
    setReferenceInput("");
    setEventTypeInput("");
    setAppliedReference("");
    setAppliedEventType("");
  };
  const exportFilteredAudit = async () => {
    if (!audit.data) return;
    setIsExporting(true);
    try {
      const { downloadAuditLogPdf } = await import("@/lib/auditLogPdf");
      await downloadAuditLogPdf(
        {
          generatedAt: new Date().toISOString(),
          filters: {
            timeRangeLabel: timeRangeLabels[timeRange],
            referenceCode: appliedReference || undefined,
            eventTypeLabel: appliedEventType ? AUDIT_EVENT_LABELS_AR[appliedEventType] : undefined,
          },
          summary: audit.data.summary,
          items: (audit.data.items as AuditItem[]).map(item => ({
            scope: arabicSafeText(item.scope, "نطاق سجل داخلي"),
            eventLabel: AUDIT_EVENT_LABELS_AR[item.eventType] ?? "حدث مسجل",
            message: arabicAuditMessage(item.message),
            createdAt: item.createdAt.toISOString(),
            referenceCode: item.referenceCode,
            actorName: arabicSafeText(item.actorName, "إجراء نظامي"),
          })),
        },
        org.nameAr,
        org.colors.primary
      );
    } catch {
      toast.error(
        "تعذر إنشاء ملف PDF لسجل التدقيق الآن. تحقق من اتصالك بالشبكة ثم أعد المحاولة، وإن تكرر الخطأ فأعد تحميل الصفحة."
      );
    } finally {
      setIsExporting(false);
    }
  };

  if (!canAudit && !showDemo)
    return (
      <main dir="rtl" role="alert" className="mx-auto max-w-xl py-24 text-center">
        <ShieldAlert className="mx-auto h-10 w-10 text-rose-600" />
        <h1 className="mt-4 text-2xl font-black">لا توجد صلاحية للتدقيق المركزي</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          سجل التدقيق للمدقق وحده. لم يُطلب أي سجل من الخادم لهذا الحساب.
        </p>
      </main>
    );

  return (
    <main dir="rtl" className="mx-auto max-w-6xl space-y-4">
      <header>
        <p className="text-sm font-black text-brand-700">حوكمة داخلية</p>
        <h1 className="mt-1 text-2xl font-black text-slate-950 sm:text-3xl">مركز سجل التدقيق</h1>
        <p className="mt-1 text-sm leading-6 text-slate-600">
          أحداث الطلبات والحوكمة والاعتمادات. لا يعرض بيانات بنكية ولا ينشئ دفعة أو تحويلًا.
        </p>
      </header>
      {canAudit &&
        (audit.isLoading ? (
          <LoadingState label="يجري تحميل إحصاءات السجل" />
        ) : audit.error ? (
          <ErrorState message={audit.error.message} onRetry={() => void audit.refetch()} />
        ) : (
          <section className="grid grid-cols-3 gap-2">
            <Stat
              label="الأحداث المطابقة للمرشحات"
              value={audit.data?.summary.matchedEvents ?? 0}
            />
            <Stat
              label="اعتمادات قبل الصرف"
              value={audit.data?.summary.preDisbursementApprovals ?? 0}
              tone="violet"
            />
            <Stat
              label="أحداث الحوكمة والحسابات"
              value={audit.data?.summary.systemEvents ?? 0}
              tone="amber"
            />
          </section>
        ))}
      {canAudit && (
        <section aria-label="سجلات التدقيق" className="space-y-4">
          <div
            role="tablist"
            aria-label="سجلات التدقيق"
            className="grid grid-cols-3 gap-2 rounded-2xl border border-slate-200 bg-white p-1"
          >
            {AUDIT_TABS.map(item => (
              <button
                key={item.key}
                type="button"
                role="tab"
                id={`audit-tab-${item.key}`}
                aria-controls={`audit-panel-${item.key}`}
                aria-selected={tab === item.key}
                onClick={() => setTab(item.key)}
                className={`min-h-11 min-w-0 rounded-xl px-2 text-sm font-black ${tab === item.key ? "bg-brand-900 text-white" : "text-slate-700"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`audit-panel-${tab}`} aria-labelledby={`audit-tab-${tab}`}>
            {tab === "events" ? (
              <AuditEvents
                audit={audit as unknown as AuditQuery}
                timeRange={timeRange}
                setTimeRange={setTimeRange}
                referenceInput={referenceInput}
                setReferenceInput={setReferenceInput}
                eventTypeInput={eventTypeInput}
                setEventTypeInput={setEventTypeInput}
                applyFilters={applyFilters}
                clearFilters={clearFilters}
                exportPdf={exportFilteredAudit}
                isExporting={isExporting}
              />
            ) : tab === "jobs" ? (
              <JobRunsPanel query={jobRuns as unknown as ListQuery<{ items: JobRunItem[] }>} />
            ) : (
              <AccessLogPanel
                query={
                  accessLog as unknown as ListQuery<{
                    items: AccessLogItem[];
                    nextCursor: number | null;
                  }>
                }
                page={accessCursors.length + 1}
                onOlder={cursor => setAccessCursors(previous => [...previous, cursor])}
                onNewer={() => setAccessCursors(previous => previous.slice(0, -1))}
              />
            )}
          </div>
        </section>
      )}
      {showDemo && (
        <DemoAccounts
          secondReady={secondAdmin.data?.isReady}
          secondName={secondAdmin.data?.name}
          caseWorkerReady={caseWorker.data?.isReady}
          caseWorkerName={caseWorker.data?.name}
          onCreateSecond={() => createSecond.mutate()}
          onCreateCaseWorker={() => createCaseWorker.mutate()}
          onSwitch={switchTo}
          pending={createSecond.isPending || createCaseWorker.isPending || demoSignIn.isPending}
          errors={[createSecond.error?.message, createCaseWorker.error?.message]}
        />
      )}
    </main>
  );
}

function Stat({
  label,
  value,
  tone = "slate",
}: {
  label: string;
  value: number;
  tone?: "slate" | "violet" | "amber";
}) {
  const classes =
    tone === "violet"
      ? "border-violet-200 bg-violet-50 text-violet-950"
      : tone === "amber"
        ? "border-amber-200 bg-amber-50 text-amber-950"
        : "border-slate-200 bg-white text-slate-950";
  return (
    <article className={`min-w-0 rounded-2xl border p-2 sm:p-3 ${classes}`}>
      <p className="text-[11px] font-black leading-4 opacity-75 sm:text-xs">{label}</p>
      <p className="mt-1 text-xl font-black sm:text-2xl">{value}</p>
    </article>
  );
}
function ErrorText({ text }: { text: string }) {
  return (
    <p role="alert" className="mt-3 text-sm text-rose-800">
      {text}
    </p>
  );
}
function DemoAccounts({
  secondReady,
  secondName,
  caseWorkerReady,
  caseWorkerName,
  onCreateSecond,
  onCreateCaseWorker,
  onSwitch,
  pending,
  errors,
}: {
  secondReady?: boolean;
  secondName?: string | null;
  caseWorkerReady?: boolean;
  caseWorkerName?: string | null;
  onCreateSecond: () => void;
  onCreateCaseWorker: () => void;
  onSwitch: (slot: "second" | "case_worker") => void;
  pending: boolean;
  errors: Array<string | undefined>;
}) {
  return (
    <article className="rounded-3xl border border-brand-200 bg-brand-50/60 p-4 sm:p-6">
      <p className="flex items-center gap-2 font-black text-brand-950">
        <UserRoundPlus className="h-5 w-5" />
        حسابات التجربة
      </p>
      <p className="mt-2 text-sm leading-6 text-brand-900">
        يقتصر كل حساب على بيئة التطوير، ويسجل إنشاؤه هنا. صاحب الاعتماد الثاني لتجربة الاعتماد
        الثاني وإعادة الفتح بشخص غير صاحب القرار، ودارس الحالة (الباحث) لمسار الدراسة دون صلاحية
        قرار أو صرف.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <DemoAccount
          title="صاحب الاعتماد الثاني"
          ready={secondReady}
          name={secondName}
          onCreate={onCreateSecond}
          onSwitch={() => onSwitch("second")}
          pending={pending}
          createLabel="تجهيز صاحب الاعتماد"
        />
        <DemoAccount
          title="دارس الحالة"
          ready={caseWorkerReady}
          name={caseWorkerName}
          onCreate={onCreateCaseWorker}
          onSwitch={() => onSwitch("case_worker")}
          pending={pending}
          createLabel="تجهيز دارس الحالة"
        />
      </div>
      {errors.filter(Boolean).map(error => (
        <ErrorText key={error} text={error!} />
      ))}
    </article>
  );
}
function DemoAccount({
  title,
  ready,
  name,
  onCreate,
  onSwitch,
  pending,
  createLabel,
}: {
  title: string;
  ready?: boolean;
  name?: string | null;
  onCreate: () => void;
  onSwitch: () => void;
  pending: boolean;
  createLabel: string;
}) {
  return (
    <div className="rounded-2xl border border-brand-200 bg-white p-3">
      <p className="text-sm font-black">{title}</p>
      {ready ? (
        <>
          <p className="mt-1 text-xs text-brand-800">مهيأ: {name}</p>
          <Button
            onClick={onSwitch}
            disabled={pending}
            size="sm"
            className="mt-3 min-h-11 w-full bg-brand-900 text-white"
          >
            تبديل الجلسة
          </Button>
        </>
      ) : (
        <Button
          onClick={onCreate}
          disabled={pending}
          size="sm"
          className="mt-3 min-h-11 w-full bg-brand-900 text-white"
        >
          {createLabel}
        </Button>
      )}
    </div>
  );
}
function AuditEvents({
  audit,
  timeRange,
  setTimeRange,
  referenceInput,
  setReferenceInput,
  eventTypeInput,
  setEventTypeInput,
  applyFilters,
  clearFilters,
  exportPdf,
  isExporting,
}: {
  audit: AuditQuery;
  timeRange: keyof typeof timeRangeLabels;
  setTimeRange: (value: keyof typeof timeRangeLabels) => void;
  referenceInput: string;
  setReferenceInput: (value: string) => void;
  eventTypeInput: string;
  setEventTypeInput: (value: string) => void;
  applyFilters: (event: React.FormEvent) => void;
  clearFilters: () => void;
  exportPdf: () => Promise<void>;
  isExporting: boolean;
}) {
  const data = audit.data;
  const [visible, setVisible] = useState(EVENTS_PAGE_SIZE);
  const filterKey = `${timeRange}|${data?.summary.matchedEvents}`;
  const [seenKey, setSeenKey] = useState(filterKey);
  if (seenKey !== filterKey) {
    setSeenKey(filterKey);
    setVisible(EVENTS_PAGE_SIZE);
  }
  const shown = data ? data.items.slice(0, visible) : [];
  const remaining = data ? data.items.length - shown.length : 0;
  const truncated = data ? data.items.length >= AUDIT_FETCH_LIMIT : false;
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-3 sm:p-6">
      <div className="flex items-center gap-2">
        <Activity className="h-5 w-5 text-brand-700" aria-hidden="true" />
        <h2 className="font-black text-slate-950">الأحداث الأحدث</h2>
      </div>
      {data && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-bold text-brand-800">
            {truncated
              ? `أحدث ${data.items.length} حدثًا مطابقًا للمرشحات الحالية.`
              : `${data.summary.matchedEvents} حدث مطابق للمرشحات الحالية.`}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={!data.items.length || isExporting}
            onClick={() => void exportPdf()}
            className="min-h-11 whitespace-normal"
          >
            <Download className="ml-1 h-4 w-4" />
            {isExporting ? "يجري إعداد الوثيقة…" : "تنزيل وثيقة السجل"}
          </Button>
        </div>
      )}
      {truncated && data && (
        <p
          role="note"
          aria-label="اقتطاع قائمة الأحداث"
          className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-900"
        >
          يُعرض أحدث {data.items.length} حدثًا فقط، وقد توجد أحداث أقدم مطابقة. ضيّق الفترة أو المرجع
          أو نوع الحدث لعرض الباقي.
        </p>
      )}
      <details className="mt-3 rounded-2xl border border-slate-200 bg-slate-50">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm font-black text-slate-800">
          <Filter className="h-4 w-4" aria-hidden="true" />
          المرشحات
        </summary>
        <form
          onSubmit={applyFilters}
          className="grid gap-3 p-3 pt-0 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto_auto]"
        >
          <FilterLabel label="الفترة الزمنية">
            <select
              value={timeRange}
              onChange={event => setTimeRange(event.target.value as keyof typeof timeRangeLabels)}
              className="audit-input"
            >
              <option value="all">كل الفترات</option>
              <option value="day">آخر 24 ساعة</option>
              <option value="week">آخر 7 أيام</option>
              <option value="month">آخر 30 يومًا</option>
            </select>
          </FilterLabel>
          <FilterLabel label="مرجع الطلب">
            <input
              value={referenceInput}
              onChange={event => setReferenceInput(event.target.value)}
              placeholder="رقم مرجع الطلب كما يظهر في السجل"
              dir="ltr"
              className="audit-input"
            />
          </FilterLabel>
          <FilterLabel label="نوع الحدث">
            <select
              value={eventTypeInput}
              onChange={event => setEventTypeInput(event.target.value)}
              className="audit-input"
            >
              <option value="">كل الأنواع</option>
              {eventOptions.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </FilterLabel>
          <Button type="submit" className="min-h-11 self-end bg-slate-900 text-white">
            <Filter className="ml-1 h-4 w-4" />
            تطبيق
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={clearFilters}
            className="min-h-11 self-end"
          >
            مسح المرشحات
          </Button>
        </form>
      </details>
      {data && (
        <div className="mt-3 space-y-2">
          {data.items.length ? (
            shown.map(item => (
              <article
                key={`${item.scope}-${item.createdAt.toISOString()}-${item.eventType}`}
                className="rounded-2xl border border-slate-200 bg-slate-50 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                  <div className="min-w-0">
                    <p className="text-xs font-black text-brand-800">
                      {item.scope}
                      {item.referenceCode ? (
                        <>
                          {" "}
                          —{" "}
                          <bdi
                            dir="ltr"
                            data-testid="audit-reference"
                            className="whitespace-nowrap"
                          >
                            {item.referenceCode}
                          </bdi>
                        </>
                      ) : null}
                    </p>
                    <h3 className="mt-1 text-sm font-black text-slate-950">
                      {AUDIT_EVENT_LABELS_AR[item.eventType] ?? "حدث مسجل"}
                    </h3>
                  </div>
                  <time className="flex items-center gap-1 text-xs font-bold text-slate-500">
                    <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                    {formatDate(item.createdAt)}
                  </time>
                </div>
                <p className="mt-2 text-sm leading-6 text-slate-700">
                  {arabicAuditMessage(item.message)}
                </p>
                <p className="mt-2 text-xs font-bold text-slate-500">
                  الفاعل: {item.actorName}
                  {actorKindLabel(item.actorRole)}
                </p>
                {item.applicationId ? (
                  <Link
                    href={`/audit/application/${item.applicationId}/trace`}
                    className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-xl border border-brand-200 bg-white px-3 text-xs font-black text-brand-900"
                  >
                    <GitBranch className="h-4 w-4" aria-hidden="true" />
                    سلسلة التتبع
                  </Link>
                ) : null}
              </article>
            ))
          ) : (
            <EmptyState message="لا توجد أحداث مطابقة للمرشحات الحالية." />
          )}
          {remaining > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setVisible(count => count + EVENTS_PAGE_SIZE)}
              className="min-h-11 w-full"
            >
              عرض المزيد ({remaining} متبقٍ)
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
function JobRunsPanel({ query }: { query: ListQuery<{ items: JobRunItem[] }> }) {
  const items = query.data?.items;
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex items-center gap-3">
        <Timer className="h-5 w-5 text-brand-700" aria-hidden="true" />
        <div>
          <h2 className="font-black text-slate-950">تشغيل المهام المجدولة</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            آخر تشغيلات المهام الخلفية بحالتها وعدد ما عالجته، بلا بيانات متقدمين.
          </p>
        </div>
      </div>
      {query.isLoading && (
        <p role="status" className="mt-5 text-sm text-slate-500">
          يجري تحميل سجل تشغيل المهام…
        </p>
      )}
      {query.error && <ErrorText text={query.error.message} />}
      {items &&
        (items.length ? (
          <div className="mt-5 space-y-3">
            {items.map(run => (
              <article
                key={run.id}
                className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="min-w-0 text-sm font-black text-slate-950">
                    {JOB_NAME_LABELS[run.jobName] ?? <bdi dir="ltr">{run.jobName}</bdi>}
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-black ${run.status === "failed" ? "bg-rose-100 text-rose-900" : run.status === "succeeded" ? "bg-brand-100 text-brand-900" : "bg-amber-100 text-amber-900"}`}
                  >
                    {JOB_STATUS_LABELS[run.status] ?? <bdi dir="ltr">{run.status}</bdi>}
                  </span>
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  بدأ: <bdi className="tabular-nums">{formatDate(run.startedAt)}</bdi>
                  {run.finishedAt ? (
                    <>
                      {" "}
                      — انتهى: <bdi className="tabular-nums">{formatDate(run.finishedAt)}</bdi>
                    </>
                  ) : null}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  عدد المعالَج:{" "}
                  <bdi dir="ltr" className="tabular-nums">
                    {run.processedCount ?? 0}
                  </bdi>
                </p>
                {run.errorMessage ? (
                  <details className="mt-2 rounded-xl border border-rose-100 bg-white">
                    <summary className="flex min-h-11 cursor-pointer items-center px-3 text-xs font-black text-rose-900">
                      تفصيل الخطأ التقني
                    </summary>
                    <p className="px-3 pb-3 text-xs text-slate-700">
                      <bdi dir="ltr" className="[overflow-wrap:anywhere]">
                        {run.errorMessage}
                      </bdi>
                    </p>
                  </details>
                ) : null}
              </article>
            ))}
          </div>
        ) : (
          <p className="mt-5 rounded-2xl bg-slate-50 p-8 text-center text-sm text-slate-500">
            لا تشغيل مسجل للمهام بعد.
          </p>
        ))}
    </section>
  );
}
function AccessLogPanel({
  query,
  page,
  onOlder,
  onNewer,
}: {
  query: ListQuery<{ items: AccessLogItem[]; nextCursor: number | null }>;
  page: number;
  onOlder: (cursor: number) => void;
  onNewer: () => void;
}) {
  const data = query.data;
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex items-center gap-3">
        <KeyRound className="h-5 w-5 text-brand-700" aria-hidden="true" />
        <div>
          <h2 className="font-black text-slate-950">سجل الوصول الحساس</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            كل قراءة لملفات العرض على اللجنة ومرفقاتها وسلسلة التتبع، بالسماح أو الرفض، الأحدث أولًا.
          </p>
        </div>
      </div>
      {query.isLoading && (
        <p role="status" className="mt-5 text-sm text-slate-500">
          يجري تحميل سجل الوصول…
        </p>
      )}
      {query.error && <ErrorText text={query.error.message} />}
      {data &&
        (data.items.length ? (
          <div className="mt-5 space-y-3">
            {data.items.map(row => (
              <article
                key={row.id}
                className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="min-w-0 text-sm font-black text-slate-950">
                    {ACCESS_RESOURCE_LABELS[row.resource] ?? <bdi dir="ltr">{row.resource}</bdi>}
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-black ${row.allowed ? "bg-brand-100 text-brand-900" : "bg-rose-100 text-rose-900"}`}
                  >
                    {row.allowed ? "مسموح" : "مرفوض"}
                  </span>
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  الطلب:{" "}
                  <bdi dir="ltr" className="tabular-nums whitespace-nowrap">
                    {row.referenceCode}
                  </bdi>
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  الفاعل: {row.actorName} —{" "}
                  <span>{ACCESS_SCOPE_LABELS[row.scope] ?? <bdi dir="ltr">{row.scope}</bdi>}</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  <bdi className="tabular-nums">{formatDate(row.createdAt)}</bdi>
                </p>
              </article>
            ))}
          </div>
        ) : (
          <p className="mt-5 rounded-2xl bg-slate-50 p-8 text-center text-sm text-slate-500">
            لا وصول مسجل في هذه الصفحة.
          </p>
        ))}
      <div className="mt-4 flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={page <= 1}
          onClick={onNewer}
          className="min-h-11"
        >
          الأحدث
        </Button>
        <span className="text-xs font-bold text-slate-500">
          الصفحة{" "}
          <bdi dir="ltr" className="tabular-nums">
            {page}
          </bdi>
        </span>
        <Button
          type="button"
          variant="outline"
          disabled={!data?.nextCursor}
          onClick={() => {
            if (data?.nextCursor) onOlder(data.nextCursor);
          }}
          className="min-h-11"
        >
          الأقدم
        </Button>
      </div>
    </section>
  );
}
function FilterLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="text-xs font-black text-slate-700">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}
/** actorRole هو نوع الحساب (staff/applicant) لا الدور؛ الأدوار لا تُستنتج منه. */
export function actorKindLabel(kind: string | null) {
  return kind === "staff" ? " — موظف" : kind === "applicant" ? " — متقدم" : "";
}
function formatDate(value: Date | null | undefined) {
  return value ? riyadhDateTimeText(new Date(value)) : "";
}
export default function AuditCenter() {
  return (
    <DashboardLayout>
      <Content />
    </DashboardLayout>
  );
}
