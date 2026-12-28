import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCheck, Loader2 } from "lucide-react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor, safeNextPath, startLogin } from "@/const";
import { arabicSafeText } from "@shared/presentationLabels";
import { applicantApi, RiyadhDateTime, type NotificationRow } from "@/lib/applicantWorkflow";
import { BrandMark } from "@/components/BrandMark";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";

const PAGE_SIZE = 20;

/** وجهة الإشعار: مساره الداخلي النسبي إن كان آمنًا، وإلا صفحة طلبه، وإلا لا شيء. لا يُتبع رابط مطلق أبدًا. */
export function notificationTarget(
  notification: Pick<NotificationRow, "actionPath" | "applicationId">
): string | null {
  const path = notification.actionPath ? safeNextPath(notification.actionPath, "") : "";
  if (path) return path;
  return typeof notification.applicationId === "number" && notification.applicationId > 0
    ? `/application/${notification.applicationId}`
    : null;
}

/**
 * مركز الإشعارات (/notifications، notifications): قائمة صفحات بالمؤشر (notifications.page)، تميّز المقروء وغيره
 * وتؤكد التسلم داخل المنصة (notifications.ack) لما عُرض فعلًا ولم يُسلَّم بعد، مرة واحدة لكل إشعار.
 */
export default function Notifications() {
  const [, setLocation] = useLocation();
  const { user, isAuthenticated, loading } = useAuth();
  const api = applicantApi();
  const page = api.notificationsPage.useInfiniteQuery(
    { limit: PAGE_SIZE },
    { enabled: isAuthenticated, getNextPageParam: last => last?.nextCursor ?? undefined }
  );
  const ack = api.ack.useMutation();
  const markRead = api.markRead.useMutation();
  const markAllRead = api.markAllRead.useMutation();
  // الاستعلام نفسه الذي يقرأ منه جرس الترويسة (ApplicantHeader)، فإعادة جلبه بعد «قرأت» تحدّث رقم الجرس.
  const unread = api.unreadCount.useQuery(undefined, { enabled: isAuthenticated });
  const acked = useRef(new Set<number>());
  const [readLocally, setReadLocally] = useState<Set<number>>(() => new Set());
  const [actionError, setActionError] = useState("");
  const items = (page.data?.pages ?? []).flatMap(item => item?.items ?? []);
  const pendingAck = items
    .filter(item => item.deliveredAt == null && !acked.current.has(item.id))
    .map(item => item.id);
  const pendingKey = pendingAck.join(",");

  useEffect(() => {
    if (!pendingAck.length) return;
    for (const id of pendingAck) acked.current.add(id);
    // ack يكتب deliveredAt لما لم يُسلَّم بعد ويملكه المستخدم فقط؛ الفشل لا يُظهر شيئًا ويُعاد في العرض التالي.
    ack.mutateAsync({ ids: pendingAck }).catch(() => {
      for (const id of pendingAck) acked.current.delete(id);
    });
  }, [pendingKey]);

  if (!loading && !isAuthenticated)
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 p-4 text-center">
        <p className="mt-24 text-lg font-black">سجّل الدخول لترى إشعاراتك.</p>
        <button
          onClick={() => startLogin()}
          className="mt-4 min-h-11 rounded-xl bg-brand-900 px-5 text-sm font-bold text-white"
        >
          تسجيل الدخول
        </button>
      </div>
    );

  const isUnread = (item: NotificationRow) => !item.readAt && !readLocally.has(item.id);
  const unreadCount = items.filter(isUnread).length;
  const home = homePathFor(user);
  // موظفو الدرج (إدارة/دراسة/لجنة/تدقيق) يبقون بترويستهم ورجوعهم؛ المتقدم والنيابة والمالية يأخذ الترويسة الموحدة بالجرس وتسجيل الخروج.
  const isStaff = !["/", "/my-applications", "/proxy", "/finance"].includes(home);
  const open = (item: NotificationRow) => {
    if (isUnread(item)) {
      setReadLocally(previous => new Set(previous).add(item.id));
      markRead.mutateAsync({ notificationId: item.id }).then(
        () => unread.refetch(),
        () =>
          setReadLocally(previous => {
            const next = new Set(previous);
            next.delete(item.id);
            return next;
          })
      );
    }
    const target = notificationTarget(item);
    if (target) setLocation(target);
  };
  const readAll = async () => {
    setActionError("");
    try {
      await markAllRead.mutateAsync(undefined);
      setReadLocally(new Set(items.map(item => item.id)));
      await Promise.all([page.refetch(), unread.refetch()]);
    } catch {
      setActionError("تعذر تعليم الإشعارات مقروءة. أعد المحاولة.");
    }
  };

  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface pb-14">
      {isStaff ? (
        <header className="container flex h-14 items-center justify-between gap-2">
          <button
            onClick={() => setLocation(home)}
            className="flex min-h-11 items-center gap-2 text-sm font-black text-slate-600"
          >
            <ArrowRight className="h-4 w-4" />
            رجوع
          </button>
          <BrandMark />
        </header>
      ) : (
        <ApplicantHeader backHref={home} backLabel="رجوع" />
      )}
      <main className="container max-w-2xl pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-black">الإشعارات</h1>
          {unreadCount > 0 && (
            <button
              onClick={() => void readAll()}
              disabled={markAllRead.isPending}
              className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 disabled:opacity-50"
            >
              <CheckCheck className="h-4 w-4" />
              تعليم الكل مقروءًا
            </button>
          )}
        </div>
        {actionError && (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold text-rose-900"
          >
            {actionError}
          </p>
        )}
        {page.isLoading ? (
          <LoadingState label="جارٍ تحميل الإشعارات" />
        ) : page.error ? (
          <ErrorState
            message="تعذر تحميل الإشعارات. تحقق من اتصالك ثم أعد المحاولة."
            onRetry={() => void page.refetch()}
          />
        ) : !items.length ? (
          <EmptyState message="لا توجد إشعارات بعد." />
        ) : (
          <ul className="mt-4 space-y-2">
            {items.map(item => {
              const unread = isUnread(item);
              return (
                <li key={item.id} data-unread={unread ? "true" : "false"}>
                  <button
                    onClick={() => open(item)}
                    className={`block min-h-11 w-full rounded-2xl border p-4 text-start transition ${unread ? "border-brand-300 bg-brand-50/60 shadow-sm" : "border-slate-200 bg-white"}`}
                  >
                    <span className="flex items-start gap-2">
                      {unread && (
                        <span
                          aria-hidden
                          className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-600"
                        />
                      )}
                      <span
                        className={`min-w-0 break-words text-sm leading-6 ${unread ? "font-black text-brand-950" : "font-bold text-slate-700"}`}
                      >
                        {arabicSafeText(item.title, "تحديث على طلبك")}
                      </span>
                    </span>
                    <span className="mt-1 block break-words text-sm leading-6 text-slate-600">
                      {arabicSafeText(item.body, "")}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">
                      <RiyadhDateTime value={item.createdAt} />
                      {unread && <span className="mr-2 font-bold text-brand-800">· غير مقروء</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {page.hasNextPage && (
          <button
            onClick={() => void page.fetchNextPage()}
            disabled={page.isFetchingNextPage}
            className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold disabled:opacity-50"
          >
            {page.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" />}عرض إشعارات
            أقدم
          </button>
        )}
      </main>
    </div>
  );
}
