import React, { useState } from "react";
import { CircleHelp } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { fieldHelp } from "@/lib/fieldHelp";

/**
 * زر «؟» بجانب اسم الحقل: لمسة واحدة تفتح من أسفل الشاشة بطاقة بأربعة أسطر ثابتة (ما هذا؟ ماذا يغيّر؟ أين ترى
 * أثره؟ مثال). على الجوال لا يعمل التلميح الذي يظهر بمرور الفأرة، فالبطاقة درج سفلي. والزر أيقونة بلا نص، فلا يغيّر اسم الحقل الذي تقرؤه
 * الاختبارات وقارئ الشاشة، ويوقف تنشيط عنصر <label> الحاوي (فلا تتبدل خانة اختيار عند لمسه). النصوص من سجل client/src/lib/fieldHelp.
 * عنصر span بدور زر لا <button>: الزر عنصر «قابل للتسمية»، فإن سبق الحقلَ داخل <label> صار هو هدفه (label.control)
 * وفقد الحقل اسمه، وفتحت لمسةُ اسم الحقل البطاقةَ بدل التركيز في الحقل. لذلك يُشغَّل من لوحة المفاتيح بـ Enter والمسافة يدويًا.
 */
export function HelpTip({ k }: { k: string }) {
  const entry = fieldHelp(k);
  const [open, setOpen] = useState(false);
  if (!entry) return null;
  return (
    <>
      <span
        role="button"
        tabIndex={0}
        data-testid="help-tip"
        data-help-key={k}
        aria-label={`ما «${entry.title}»؟`}
        aria-haspopup="dialog"
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        className="-my-3 ms-1 inline-flex h-11 min-h-11 w-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full align-middle text-brand-700 outline-none transition hover:bg-brand-50 focus-visible:ring-2 focus-visible:ring-brand-600"
      >
        <CircleHelp className="h-5 w-5" aria-hidden />
      </span>
      <ActionSheet open={open} onOpenChange={setOpen} title={entry.title}>
        <dl data-testid="help-card" className="min-w-0 space-y-3 text-sm leading-7 text-slate-800">
          <div>
            <dt className="text-xs font-black text-brand-800">ما هذا؟</dt>
            <dd className="mt-0.5">{entry.what}</dd>
          </div>
          <div>
            <dt className="text-xs font-black text-brand-800">ماذا يغيّر؟</dt>
            <dd className="mt-0.5">{entry.changes}</dd>
          </div>
          <div>
            <dt className="text-xs font-black text-brand-800">أين ترى أثره؟</dt>
            <dd className="mt-0.5">{entry.where}</dd>
          </div>
          {entry.example && (
            <div>
              <dt className="text-xs font-black text-brand-800">مثال</dt>
              <dd className="mt-0.5">{entry.example}</dd>
            </div>
          )}
        </dl>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="mt-4 min-h-11 w-full rounded-xl bg-brand-900 px-4 text-sm font-black text-white"
        >
          فهمت
        </button>
      </ActionSheet>
    </>
  );
}
