import { Button } from "@/components/ui/button";
import { Home } from "lucide-react";
import { useLocation } from "wouter";
import React from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { ApplicantHeader } from "@/components/ApplicantHeader";

const APPLICANT_HOMES = ["/", "/my-applications", "/proxy", "/finance"];

export default function NotFound() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const home = homePathFor(user);
  // ترويسة المتقدم للمتقدم والوكيل والمالية فقط؛ الموظف والزائر يبقيان على التخطيط المبسط.
  const showHeader = Boolean(user) && APPLICANT_HOMES.includes(home);

  return (
    <div dir="rtl" className="min-h-screen w-full bg-surface">
      {showHeader ? <ApplicantHeader backHref={home} backLabel="رجوع" /> : null}
      <main
        className={`container flex max-w-lg flex-col items-center px-4 text-center ${showHeader ? "pt-10" : "min-h-screen justify-center"}`}
      >
        <p className="text-sm font-black text-rose-700">تعذر العثور على الصفحة</p>
        <h1 className="mt-1 text-xl font-black text-slate-900">هذه الصفحة غير متاحة</h1>
        <p className="mt-2 text-sm text-slate-600">قد يكون الرابط غير صحيح أو أن الصفحة نُقلت.</p>
        <Button
          onClick={() => setLocation(home)}
          className="mt-5 min-h-11 rounded-lg bg-brand-800 px-6 text-white hover:bg-brand-900"
        >
          <Home className="ml-2 h-4 w-4" />
          العودة إلى الرئيسية
        </Button>
      </main>
    </div>
  );
}
