import React from "react";
import { ArrowLeft, FileCheck2, ShieldCheck } from "lucide-react";
import { useLocation } from "wouter";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { PrivacyLink } from "@/components/PrivacyLink";
import { ErrorState } from "@/components/states";
import { useOrganization } from "@/hooks/useOrganization";
import { trpc } from "@/lib/trpc";

/** الصفحة الرئيسية للمتقدم فقط: ابدأ طلبك، طلباتي، وأنواع الدعم المتاحة. دخول الموظفين رابط هادئ لا يزاحم المتقدم. */
export default function Home() {
  const [, setLocation] = useLocation();
  const supportTypes = trpc.supportTypes.list.useQuery();
  const org = useOrganization();
  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface text-slate-900">
      <ApplicantHeader />

      <main>
        <section className="container pb-8 pt-6 lg:pt-16">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs font-bold text-brand-800">
            <ShieldCheck className="h-3.5 w-3.5" /> معايير معلنة وقرار بسبب مكتوب
          </p>
          <h1 className="max-w-2xl text-3xl font-black leading-[1.18] tracking-tight text-slate-950 sm:text-5xl">
            أهلًا بك في {org.nameAr}
          </h1>
          <p className="mt-3 max-w-xl text-base leading-7 text-slate-600">
            قدّم طلب الدعم من جوالك، وأرفق مستنداتك، وتابع حالة طلبك وقرارنا بشأنه خطوة بخطوة.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              onClick={() => setLocation("/apply")}
              className="flex min-h-12 items-center gap-2 rounded-xl bg-brand-900 px-6 text-sm font-black text-white shadow-xl shadow-brand-900/15"
            >
              ابدأ طلبك <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setLocation("/my-applications")}
              className="flex min-h-12 items-center gap-2 rounded-xl border border-slate-200 bg-white px-6 text-sm font-black text-slate-800"
            >
              <FileCheck2 className="h-4 w-4 text-brand-700" />
              طلباتي
            </button>
          </div>
        </section>

        <section id="support" className="container pb-16">
          <h2 className="text-2xl font-black">أنواع الدعم المتاحة</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {supportTypes.isLoading ? (
              <p className="text-sm text-slate-500">نقرأ أنواع الدعم المتاحة…</p>
            ) : supportTypes.error ? (
              <div className="sm:col-span-2 lg:col-span-3">
                <ErrorState
                  message="تعذر تحميل أنواع الدعم. تحقق من اتصالك ثم أعد المحاولة."
                  onRetry={() => void supportTypes.refetch()}
                />
              </div>
            ) : supportTypes.data?.length ? (
              supportTypes.data.map(type => (
                <button
                  key={type.id}
                  onClick={() => setLocation("/apply")}
                  className="min-h-11 rounded-2xl border border-slate-200 bg-white p-5 text-right transition hover:border-brand-300 hover:shadow-lg"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-black text-brand-800">
                      {type.name}
                    </span>
                    {type.acceptingApplications === false && (
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-black text-amber-900">
                        غير متاح حاليًا
                      </span>
                    )}
                  </span>
                  <p className="mt-4 text-sm leading-6 text-slate-500">
                    {type.description || "تظهر شروط هذا الدعم وأسئلته عند بدء الطلب."}
                  </p>
                </button>
              ))
            ) : (
              <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-sm text-slate-500">
                لا توجد أنواع دعم متاحة حاليًا.
              </p>
            )}
          </div>
        </section>
      </main>

      <footer className="container pb-10">
        {(org.contact.email || org.contact.phone || org.license.number) && (
          <div className="mb-4 space-y-1 border-t border-brand-100 pt-5 text-sm leading-7 text-slate-600">
            <p className="font-black text-brand-900">{org.nameAr}</p>
            {(org.contact.email || org.contact.phone) && (
              <p className="flex flex-wrap items-center gap-x-4">
                {org.contact.email && (
                  <a
                    href={`mailto:${org.contact.email}`}
                    dir="ltr"
                    className="inline-flex min-h-11 items-center font-bold text-brand-800 underline-offset-4 hover:underline"
                  >
                    {org.contact.email}
                  </a>
                )}
                {org.contact.phone && (
                  <a
                    href={`tel:${org.contact.phone}`}
                    dir="ltr"
                    className="inline-flex min-h-11 items-center font-bold text-brand-800 underline-offset-4 hover:underline"
                  >
                    {org.contact.phone}
                  </a>
                )}
              </p>
            )}
            {org.license.number && (
              <p>
                مرخّص من {org.license.authorityAr}، رقم ({org.license.number}) بتاريخ{" "}
                {org.license.dateHijri}هـ
              </p>
            )}
            <PrivacyLink />
          </div>
        )}
        <button
          onClick={() => setLocation("/login")}
          className="min-h-11 rounded-xl px-3 text-sm font-bold text-slate-500 underline-offset-4 hover:text-brand-800 hover:underline"
        >
          دخول الموظفين
        </button>
      </footer>
    </div>
  );
}
