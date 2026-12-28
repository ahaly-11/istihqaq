/**
 * أجزاء خطوة طويلة في المحرر (حتى لا تزيد خطوة المحرر على ثلاث شاشات جوال): شريط تبويبات صغير يعرض جزءًا واحدًا من الخطوة في كل مرة،
 * وبجوار كل جزء عدد عناصره وعدد تنبيهاته، فلا يختفي ما يحتاج تصحيحًا خلف تبويب مغلق. مكوّن متحكَّم به بلا خادم.
 */
import React from "react";

export type SubStepItem<K extends string> = {
  key: K;
  label: string;
  count?: number;
  alerts?: number;
};

export function SubSteps<K extends string>({
  label,
  items,
  current,
  onChange,
}: {
  label: string;
  items: ReadonlyArray<SubStepItem<K>>;
  current: K;
  onChange: (key: K) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      data-testid="sub-steps"
      className="grid gap-1 rounded-xl border border-slate-200 bg-white p-1"
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map(item => {
        const active = item.key === current;
        const alerts = item.alerts ?? 0;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.key)}
            className={`min-h-11 min-w-0 rounded-lg px-1 text-xs font-black leading-4 ${active ? "bg-brand-900 text-white" : alerts ? "bg-rose-50 text-rose-900" : "text-slate-700"}`}
          >
            <span className="block break-words">{item.label}</span>
            {(item.count !== undefined || alerts > 0) && (
              <span className="mt-0.5 block text-[11px] font-bold opacity-90">
                {item.count !== undefined && (
                  <span dir="ltr" className="tabular-nums">
                    {item.count}
                  </span>
                )}
                {alerts > 0 && (
                  <>
                    {" "}
                    · تنبيهات{" "}
                    <span dir="ltr" className="tabular-nums">
                      {alerts}
                    </span>
                  </>
                )}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
