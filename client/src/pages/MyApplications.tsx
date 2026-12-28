import React from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor, startLogin } from "@/const";
import { hasPermission } from "@shared/permissions";
import { trpc } from "@/lib/trpc";
import { StatusCard } from "@/components/workflow";
import { CheckCircle2 } from "lucide-react";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { applicantApi, statusOf, unreadCountOf } from "@/lib/applicantWorkflow";

const proxyCapacityLabel: Record<string, string> = {
  relative: "قريب",
  guardian: "ولي أو وصي",
  social_worker: "أخصائي اجتماعي",
  other: "صفة أخرى",
};
type MineRow = {
  application: {
    id: number;
    referenceCode?: string;
    state?: string;
    submittedByUserId?: number | null;
    proxyCapacity?: string | null;
  };
  supportTypeName?: string;
  applicantStatus?: unknown;
};

/**
 * «طلباتي»: بطاقة لكل طلب فيها العبارة المشتقة (applicantStatus من الخادم) والإجراء التالي، والمسودات أعلى
 * القائمة بزر «أكمل طلبك»، وجرس الإشعارات في الترويسة بعدد غير المقروء.
 */
export default function MyApplications() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { isAuthenticated, loading, user } = useAuth();
  const api = applicantApi();
  // «طلباتي» لصاحب الطلب فقط (application.read.own)، ويشمل ما قُدّم نيابةً عنه لأنه صاحبه.
  const canReadOwn = hasPermission(user, "application.read.own");
  const applications = trpc.applications.mine.useQuery(undefined, {
    enabled: isAuthenticated && canReadOwn,
  });
  const notifications = trpc.notifications.mine.useQuery(undefined, { enabled: isAuthenticated });
  const markRead = trpc.notifications.markRead.useMutation({
    onSuccess: () => notifications.refetch(),
  });
  const unread = api.unreadCount.useQuery(undefined, { enabled: isAuthenticated });
  const justSubmitted = new URLSearchParams(search).has("submitted");

  if (!loading && !isAuthenticated) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 p-8 text-center">
        <p className="mt-24 text-lg font-black">سجّل الدخول لمتابعة طلباتك.</p>
        <button
          onClick={() => startLogin()}
          className="mt-4 min-h-11 rounded-xl bg-brand-900 px-5 py-3 text-sm font-bold text-white"
        >
          تسجيل الدخول
        </button>
      </div>
    );
  }

  if (!loading && isAuthenticated && !canReadOwn) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 p-4 text-center">
        <section
          role="alert"
          className="mx-auto mt-24 max-w-md rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
        >
          <p className="text-lg font-black">صفحة «طلباتي» لأصحاب الطلبات</p>
          <p className="mt-2 text-sm leading-6">
            حسابك حساب موظف، ولا يملك طلبات دعم باسمه. انتقل إلى صفحتك لمتابعة عملك.
          </p>
          <button
            onClick={() => setLocation(homePathFor(user))}
            className="mt-4 min-h-11 w-full rounded-xl bg-amber-800 px-5 text-sm font-bold text-white"
          >
            الانتقال إلى صفحتي
          </button>
        </section>
      </div>
    );
  }

  const rows = ((applications.data ?? []) as MineRow[]).map(row => ({
    row,
    status: statusOf(
      row as unknown as Record<string, unknown>,
      row.application as unknown as Record<string, unknown>
    ),
  }));
  const isDraft = (code: string) => code === "draft" || code === "draft_incomplete";
  // المسودات أولًا، ثم ما ينتظر إجراءً منه، ثم البقية بترتيب الخادم (الأحدث تحديثًا).
  const needsAction = (item: (typeof rows)[number]) =>
    !isDraft(item.status.code) && Boolean(item.status.nextAction);
  const ordered = [
    ...rows.filter(item => isDraft(item.status.code)),
    ...rows.filter(needsAction),
    ...rows.filter(item => !isDraft(item.status.code) && !needsAction(item)),
  ];
  const unreadNotifications = Math.max(
    unreadCountOf(unread.data),
    notifications.data?.filter(n => !n.readAt).length ?? 0
  );

  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface pb-14">
      <ApplicantHeader>
        <button
          onClick={() => setLocation("/apply")}
          className="min-h-11 rounded-xl bg-brand-900 px-4 py-2 text-sm font-black text-white"
        >
          طلب جديد
        </button>
      </ApplicantHeader>
      <main className="container max-w-3xl">
        <h1 className="mt-4 text-2xl font-black">طلباتي</h1>
        {justSubmitted && (
          <p
            role="status"
            className="mt-3 flex items-start gap-2 rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            أُرسل طلبك، وسيصلك إشعار عند كل تحديث عليه.
          </p>
        )}
        {applications.isLoading ? (
          <LoadingState label="جارٍ تحميل طلباتك" />
        ) : applications.error ? (
          <ErrorState
            message="تعذر تحميل طلباتك. تحقق من اتصالك ثم أعد المحاولة."
            onRetry={() => void applications.refetch()}
          />
        ) : (
          <div className="mt-3 grid gap-3">
            {ordered.length ? (
              ordered.map(({ row, status }) => {
                const onBehalf = row.application.submittedByUserId != null;
                const draft = isDraft(status.code);
                return (
                  <article
                    key={row.application.id}
                    className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
                  >
                    <div className="min-w-0">
                      <p className="break-words text-lg font-black">
                        {row.supportTypeName ?? "طلب دعم"}
                      </p>
                      <p className="mt-1 break-words text-sm text-slate-500">
                        <bdi dir="ltr" className="whitespace-nowrap">
                          {row.application.referenceCode}
                        </bdi>
                      </p>
                    </div>
                    {onBehalf && (
                      <p
                        data-testid="proxy-note"
                        className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs font-bold leading-5 text-sky-950"
                      >
                        قُدّم هذا الطلب نيابةً عنك بصفة «
                        {proxyCapacityLabel[row.application.proxyCapacity ?? ""] ?? "صفة مسجلة"}»،
                        وأنت صاحبه: تصلك تحديثاته وتتابعه من حسابك.
                      </p>
                    )}
                    {draft ? (
                      <>
                        <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950">
                          {status.headlineAr}
                        </p>
                        <button
                          onClick={() =>
                            setLocation(
                              status.nextAction?.path ?? `/apply?draft=${row.application.id}`
                            )
                          }
                          className="mt-3 min-h-11 w-full rounded-xl bg-brand-900 px-4 text-sm font-black text-white"
                        >
                          أكمل طلبك
                        </button>
                      </>
                    ) : (
                      <div className="mt-3">
                        <StatusCard audience="applicant" status={status} />
                      </div>
                    )}
                    <button
                      onClick={() => setLocation(`/application/${row.application.id}`)}
                      className="mt-2 min-h-11 text-sm font-black text-brand-800 underline underline-offset-4"
                    >
                      عرض التفاصيل
                    </button>
                  </article>
                );
              })
            ) : (
              <EmptyState message="لا توجد طلبات مسجلة حتى الآن." />
            )}
          </div>
        )}
        <div className="mt-4 flex items-start justify-between gap-2 rounded-2xl border border-brand-200 bg-brand-50 px-3">
          {notifications.data?.length ? (
            <details className="min-w-0 flex-1">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-black text-brand-950">
                {unreadNotifications > 0 ? `${unreadNotifications} جديد` : "آخر التحديثات"}
              </summary>
              <div className="space-y-2 pb-3">
                {notifications.data.slice(0, 3).map(notification => (
                  <button
                    key={notification.id}
                    onClick={() =>
                      !notification.readAt && markRead.mutate({ notificationId: notification.id })
                    }
                    className={`block min-h-11 w-full rounded-xl p-3 text-right text-sm transition ${notification.readAt ? "bg-white/70 text-slate-600" : "bg-white font-bold text-brand-950 shadow-sm"}`}
                  >
                    <span>{notification.title}</span>
                    <span className="mr-2 text-xs font-medium text-slate-500">
                      {notification.body}
                    </span>
                  </button>
                ))}
              </div>
            </details>
          ) : unreadNotifications > 0 ? (
            <span className="flex min-h-11 items-center text-sm font-black text-brand-950">{`${unreadNotifications} جديد`}</span>
          ) : notifications.isLoading || notifications.error ? null : (
            <span className="flex min-h-11 items-center text-sm text-slate-600">لا جديد</span>
          )}
          <Link
            href="/notifications"
            className="inline-flex min-h-11 shrink-0 items-center text-sm font-black text-brand-800 underline underline-offset-4"
          >
            كل الإشعارات
          </Link>
        </div>
      </main>
    </div>
  );
}
