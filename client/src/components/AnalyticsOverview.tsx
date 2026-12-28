import { BarChart3, ClipboardList, Gauge, SearchCheck, ShieldAlert } from "lucide-react";
import React from "react";
import { trpc } from "@/lib/trpc";
import { statusMeta } from "@/lib/support";

/** عدد من الخادم؛ الحقل الغائب (خادم أقدم) يظهر «غير متاح» لا صفرًا مضللًا. */
const metric = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? value : "غير متاح";

/**
 * مؤشرات مجمعة (analytics.overview). الاستثناء نوعان منفصلان: قرار «اعتماد استثناء» ساري،
 * وإحالة استثناء تحت الدراسة؛ فلا يُجمعان في رقم واحد.
 */
export function AnalyticsOverview() {
  const analytics = trpc.analytics.overview.useQuery();
  const data = analytics.data;
  return (
    <section className="mb-5 rounded-3xl border border-sky-200 bg-sky-50/50 p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-sm font-black text-sky-800">
            <BarChart3 className="h-4 w-4" />
            مؤشرات الطلبات الحالية
          </p>
          <h2 className="mt-1 text-2xl font-black text-slate-950">
            صورة واضحة للطلبات، لا تقرير مخفي
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            تجمع هذه البطاقة كل الطلبات المسجلة بحسب نوع الدعم وحالتها. لا تغير أي طلب، ولا تستبدل
            دراسة الحالة أو قرار اللجنة.
          </p>
        </div>
        <span className="rounded-full bg-white px-3 py-2 text-xs font-black text-sky-900">
          تحديث من البيانات المسجلة
        </span>
      </div>
      {analytics.isLoading ? (
        <p className="mt-4 rounded-2xl bg-white p-4 text-sm text-slate-600">
          يجري تحميل مؤشرات الطلبات…
        </p>
      ) : analytics.error?.data?.code === "FORBIDDEN" ? (
        <p role="alert" className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">
          لا يحمل هذا الحساب صلاحية «عرض المؤشرات»؛ لا تعرض له المؤشرات المجمعة.
        </p>
      ) : !data ? (
        <p className="mt-4 rounded-2xl bg-rose-50 p-4 text-sm text-rose-800">
          تعذر تحميل المؤشرات الآن. راجع اتصال قاعدة البيانات ثم أعد فتح التقرير.
        </p>
      ) : (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <article className="rounded-2xl border border-white bg-white p-4">
              <ClipboardList className="h-5 w-5 text-sky-700" />
              <p className="mt-3 text-xs font-bold text-slate-500">إجمالي الطلبات المسجلة</p>
              <p className="mt-1 text-3xl font-black text-slate-950 tabular-nums">
                {data.totalApplications}
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                يشمل جميع الحالات، ولا يعني عدد الطلبات المؤهلة.
              </p>
            </article>
            <article className="rounded-2xl border border-white bg-white p-4">
              <Gauge className="h-5 w-5 text-brand-700" />
              <p className="mt-3 text-xs font-bold text-slate-500">متوسط نتيجة القراءة</p>
              <p className="mt-1 text-3xl font-black text-slate-950 tabular-nums">
                {data.averageScore}
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                مؤشر مراجعة، وليس قرار قبول أو مبلغًا أو منفعة.
              </p>
            </article>
            <article
              data-testid="metric-exception-approved"
              className="rounded-2xl border border-white bg-white p-4"
            >
              <ShieldAlert className="h-5 w-5 text-amber-700" />
              <p className="mt-3 text-xs font-bold text-slate-500">قرارات اعتماد استثناء سارية</p>
              <p className="mt-1 text-3xl font-black text-slate-950 tabular-nums">
                {metric(data.exceptionCount)}
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                طلبات محسومة قرارها الحالي «اعتماد استثناء» بسبب موثق. القرار الذي حل محله قرار بديل
                لا يُعد.
              </p>
            </article>
            <article
              data-testid="metric-exception-study"
              className="rounded-2xl border border-white bg-white p-4"
            >
              <SearchCheck className="h-5 w-5 text-violet-700" />
              <p className="mt-3 text-xs font-bold text-slate-500">إحالات استثناء تحت الدراسة</p>
              <p className="mt-1 text-3xl font-black text-slate-950 tabular-nums">
                {metric(data.exceptionStudyCount)}
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                طلبات مقدمة لها مهمة دراسة استثناء مفتوحة. الإحالة للدراسة لا تمنح خروجًا عن حكم
                السياسة.
              </p>
            </article>
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <article className="rounded-2xl border border-sky-100 bg-white p-4">
              <h3 className="font-black text-slate-950">الطلبات بحسب نوع الدعم</h3>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                تبين أين تتركز الطلبات لتساعد الإدارة في متابعة كل مسار.
              </p>
              <div className="mt-3 space-y-2">
                {Object.entries(data.byType).length ? (
                  Object.entries(data.byType).map(([name, count]) => (
                    <div
                      key={name}
                      className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-sm"
                    >
                      <span className="font-bold text-slate-800">{name}</span>
                      <span className="font-black text-sky-800">{count}</span>
                    </div>
                  ))
                ) : (
                  <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                    لا توجد طلبات مسجلة بعد.
                  </p>
                )}
              </div>
            </article>
            <article className="rounded-2xl border border-sky-100 bg-white p-4">
              <h3 className="font-black text-slate-950">الطلبات بحسب المرحلة</h3>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                اختر المرحلة لمعرفة أين يجب أن يبدأ الفريق المتابعة، ثم انتقل إلى طلبات المراجعة أو
                دراسة الحالة.
              </p>
              <div className="mt-3 space-y-2">
                {Object.entries(data.byState).length ? (
                  Object.entries(data.byState).map(([state, count]) => (
                    <div
                      key={state}
                      className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-sm"
                    >
                      <span className="font-bold text-slate-800">
                        {statusMeta[state]?.label ?? "حالة محفوظة"}
                      </span>
                      <span className="font-black text-sky-800">{count}</span>
                    </div>
                  ))
                ) : (
                  <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                    لا توجد حالات مسجلة بعد.
                  </p>
                )}
              </div>
            </article>
          </div>
        </>
      )}
    </section>
  );
}
