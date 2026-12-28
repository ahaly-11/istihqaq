import DashboardLayout from "@/components/DashboardLayout";
import { AnalyticsOverview } from "@/components/AnalyticsOverview";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { hasPermission, type PermissionSubject } from "@shared/permissions";
import { ShieldAlert } from "lucide-react";
import React from "react";
import { useLocation } from "wouter";

const HOME_LABELS: Record<string, string> = {
  "/admin": "الانتقال إلى لوحة السياسات",
  "/casework": "الانتقال إلى دراسة الحالة",
  "/committee": "الانتقال إلى طلبات اللجنة",
  "/proxy": "الانتقال إلى التقديم بالنيابة",
  "/finance": "الانتقال إلى المنافع المعتمدة",
  "/audit": "الانتقال إلى سجل التدقيق",
  "/admin/users": "الانتقال إلى المستخدمين والصلاحيات",
};

function NoAnalyticsPermission({ user }: { user: PermissionSubject }) {
  const [, setLocation] = useLocation();
  // يُوجَّه الموظف إلى صفحة عمله بحسب صلاحياته؛ المتقدم لا يُعرض له رابط إداري.
  const home = homePathFor(user);
  const label = HOME_LABELS[home];
  return (
    <section
      dir="rtl"
      role="alert"
      className="mx-auto max-w-xl rounded-3xl border border-amber-200 bg-amber-50 p-6 text-center"
    >
      <ShieldAlert className="mx-auto h-10 w-10 text-amber-700" />
      <h1 className="mt-4 text-2xl font-black text-slate-950">لا يحمل حسابك صلاحية عرض المؤشرات</h1>
      <p className="mt-2 text-sm leading-6 text-slate-700">
        مؤشرات الطلبات المجمعة تعرض صورة لكل الطلبات، لذلك تفتح فقط لمن يحمل صلاحية «عرض المؤشرات»:
        رئيس اللجنة وصاحب الاعتماد ومسؤول السياسة والمدقق. لم يُطلب أي تقرير من الخادم لهذا الحساب.
      </p>
      {label && (
        <button
          onClick={() => setLocation(home)}
          className="mt-5 min-h-11 w-full rounded-xl bg-brand-900 px-4 py-3 text-sm font-black text-white"
        >
          {label}
        </button>
      )}
    </section>
  );
}

export default function AdminAnalytics() {
  const { user } = useAuth();
  return (
    <DashboardLayout>
      <main dir="rtl" className="mx-auto w-full max-w-7xl p-3 pb-10 sm:p-6">
        {hasPermission(user, "analytics.read") ? (
          <AnalyticsOverview />
        ) : (
          <NoAnalyticsPermission user={user} />
        )}
      </main>
    </DashboardLayout>
  );
}
