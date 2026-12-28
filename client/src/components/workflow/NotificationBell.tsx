import React from "react";
import { Bell } from "lucide-react";
import { Link } from "wouter";

/**
 * جرس الإشعارات في الترويسة؛ count من notifications.unreadCount ويمرره المستدعي. في ملف مستقل لأن ترويسة المتقدم في الصفحة الرئيسية
 * تستورده، وملف workflow/index.tsx يجرّ درج vaul ونافذة radix إلى حزمة الصفحة الرئيسية بلا حاجة. يُعاد تصديره من index.tsx.
 */
const touch = "min-h-11 min-w-11";

export function NotificationBell({
  count,
  href = "/notifications",
}: {
  count?: number | null;
  href?: string;
}) {
  const unread = count && count > 0 ? count : 0;
  return (
    <Link
      href={href}
      aria-label={unread ? `الإشعارات: ${unread} غير مقروء` : "الإشعارات"}
      data-testid="notification-bell"
      className={`${touch} relative inline-flex items-center justify-center rounded-full text-slate-700 hover:bg-slate-100`}
    >
      <Bell className="h-5 w-5" aria-hidden />
      {unread > 0 && (
        <span
          dir="ltr"
          className="absolute -top-0.5 -end-0.5 min-w-5 rounded-full bg-rose-600 px-1 text-center text-[11px] font-black leading-5 text-white tabular-nums"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}
