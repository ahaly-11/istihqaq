import React from "react";
import { useOrganization } from "@/hooks/useOrganization";

/**
 * علامة الجهة في رأس الصفحة: الشعار الأفقي من ملف الجهة بارتفاع 40 بكسل (يناسب الجوال)، ونصه البديل اسم الجهة الكامل.
 * إن لم يُضبط شعار (أو قبل وصول الملف) يظهر الاسم المختصر نصًا. لا اسم ولا شعار مكتوب في الكود.
 */
export function BrandMark({ className = "" }: { className?: string }) {
  const org = useOrganization();
  if (!org.logos.horizontal)
    return <span className={`font-black text-brand-900 ${className}`}>{org.shortNameAr}</span>;
  return (
    <img
      src={org.logos.horizontal}
      alt={org.nameAr}
      height={40}
      className={`h-10 w-auto max-w-[11rem] object-contain ${className}`}
      decoding="async"
    />
  );
}
