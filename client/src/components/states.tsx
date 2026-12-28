import React from "react";
import { Loader2 } from "lucide-react";

/**
 * حالات التحميل والخطأ والفراغ المشتركة (لا شاشة بلا حالة تحميل/خطأ/فراغ). مبنية على نمط CommitteeQueue
 * (Spinner وErrorNote وemptyNote): role=status للتحميل والفراغ، وrole=alert للخطأ، وزر إعادة المحاولة بارتفاع لمس 11.
 */
export function LoadingState({ label = "جارٍ التحميل" }: { label?: string }) {
  return (
    <div role="status" data-testid="loading-state" className="flex justify-center py-10">
      <Loader2 className="h-7 w-7 animate-spin text-brand-700" aria-hidden />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function ErrorState({
  message = "تعذّر تحميل البيانات. حاول مرة أخرى.",
  onRetry,
  retryLabel = "إعادة المحاولة",
}: {
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      role="alert"
      data-testid="error-state"
      className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-center"
    >
      <p className="text-sm font-bold leading-6 text-rose-800">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 inline-flex min-h-11 items-center justify-center rounded-xl border border-rose-300 bg-white px-4 text-sm font-black text-rose-800"
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function EmptyState({ message, children }: { message: string; children?: React.ReactNode }) {
  return (
    <div
      role="status"
      data-testid="empty-state"
      className="mt-3 rounded-2xl border border-dashed border-slate-300 p-6 text-center"
    >
      <p className="text-sm text-slate-500">{message}</p>
      {children && <div className="mt-3 flex justify-center">{children}</div>}
    </div>
  );
}

/** صفحات بمؤشر: المكدس فارغ للصفحة الأحدث، و«الأقدم» يدفع nextCursor و«الأحدث» يسحبه (كسجل الوصول في مركز التدقيق). */
export function useCursorPages() {
  const [stack, setStack] = React.useState<string[]>([]);
  return {
    cursor: stack[stack.length - 1],
    page: stack.length + 1,
    older: (next: string) => setStack(previous => [...previous, next]),
    newer: () => setStack(previous => previous.slice(0, -1)),
  };
}

/** «الأحدث» و«الأقدم» ورقم الصفحة، بأهداف لمس 44px. لا يظهر لقائمة من صفحة واحدة. */
export function PageNav({
  page,
  nextCursor,
  onOlder,
  onNewer,
}: {
  page: number;
  nextCursor: string | null | undefined;
  onOlder: (cursor: string) => void;
  onNewer: () => void;
}) {
  if (page <= 1 && !nextCursor) return null;
  return (
    <div data-testid="page-nav" className="mt-4 flex items-center justify-between gap-2">
      <button
        type="button"
        disabled={page <= 1}
        onClick={onNewer}
        className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 disabled:opacity-50"
      >
        الأحدث
      </button>
      <span className="text-xs font-bold text-slate-500">
        الصفحة{" "}
        <bdi dir="ltr" className="tabular-nums">
          {page}
        </bdi>
      </span>
      <button
        type="button"
        disabled={!nextCursor}
        onClick={() => nextCursor && onOlder(nextCursor)}
        className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 disabled:opacity-50"
      >
        الأقدم
      </button>
    </div>
  );
}
