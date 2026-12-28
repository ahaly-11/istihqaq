import { useAuth } from "@/_core/hooks/useAuth";
import { LOGIN_PATH } from "@/const";
import { LogOut } from "lucide-react";
import React, { useState } from "react";

/**
 * زر تسجيل الخروج لصفحات المتقدم (طلباتي، التقديم، تفاصيل الطلب).
 * مهم على الهاتف المشترك: يبطل الجلسة في الخادم ثم يعيد إلى صفحة الدخول لتبديل الرقم.
 */
export default function SignOutButton({ className = "" }: { className?: string }) {
  const { isAuthenticated, logout } = useAuth();
  const [pending, setPending] = useState(false);
  if (!isAuthenticated) return null;
  const signOut = async () => {
    if (pending) return;
    setPending(true);
    try {
      await logout();
    } catch {
      // الشبكة غير متاحة: ننتقل إلى الدخول على أي حال، وتنتهي الجلسة في الخادم بمدتها المحددة.
    } finally {
      window.location.assign(LOGIN_PATH);
    }
  };
  return (
    <button
      type="button"
      onClick={signOut}
      disabled={pending}
      className={`flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-60 ${className}`}
    >
      <LogOut className="h-4 w-4" aria-hidden="true" />
      {pending ? "جارٍ الخروج…" : "تسجيل الخروج"}
    </button>
  );
}
