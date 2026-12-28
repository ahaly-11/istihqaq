import React from "react";
import { createContext, useContext, type ReactNode } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { decisionTitleAr } from "@shared/decisionTitles";
import { hasPermission } from "@shared/permissions";

/**
 * الرمز الداخلي لبند سجل القرارات (مثل nafaqa-minimum-amount) لا يراه إلا من يملك audit.read؛ كل من سواه يرى عنوان البند بالعربية.
 * الأصل الآمن «لا مدقق»: بلا مزوّد يُخفى الرمز. المزوّد (AuditViewerProvider) يُركَّب مرة في main.tsx داخل مزوّد tRPC (يقرأ useAuth).
 */
export const AuditViewerContext = createContext(false);

export function AuditViewerProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <AuditViewerContext.Provider value={hasPermission(user, "audit.read")}>
      {children}
    </AuditViewerContext.Provider>
  );
}

export const useCanSeeCodes = (): boolean => useContext(AuditViewerContext);

/** شارة الرمز باتجاه ثابت (القاعدة 8: لا يُضمَّن رمز لاتيني في نص عربي). للمدقق وحده. */
export const CodeChip = ({ code }: { code: string }) => (
  <bdi
    dir="ltr"
    data-testid="decision-code-chip"
    className="ms-1 inline-block rounded-full border border-slate-300 bg-white px-2 py-0.5 text-xs font-bold text-slate-700"
  >
    {code}
  </bdi>
);

/** عنوان البند بالعربية لكل مستخدم، ويليه الرمز في شارة للمدقق وحده. */
export function DecisionCode({ code }: { code: string }) {
  const audit = useCanSeeCodes();
  return (
    <span data-testid="decision-title" className="me-1">
      «<bdi>{decisionTitleAr(code)}</bdi>»{audit && <CodeChip code={code} />}
    </span>
  );
}

/** الرمز وحده للمدقق، ولا شيء لغيره (حين يكون العنوان ظاهرًا بجواره من الخادم). */
export function AuditChip({ code }: { code: string }) {
  return useCanSeeCodes() ? <CodeChip code={code} /> : null;
}

/** مرجع داخلي (مفتاح مصدر الشرط مثلًا) للمدقق وحده. */
export function AuditOnly({ children }: { children: ReactNode }) {
  return useCanSeeCodes() ? <>{children}</> : null;
}

/** مرجع رمزي داخل جملة عربية: لا شيء لغير المدقق، وللمدقق شارة الرمز بين قوسين. */
export function AuditRef({ code }: { code: string }) {
  const audit = useCanSeeCodes();
  if (!audit) return null;
  return (
    <>
      {" "}
      (<CodeChip code={code} />)
    </>
  );
}

/** نص عنوان فقط (لسمة aria أو عنوان)، ويضيف الرمز للمدقق. */
export function decisionLabel(code: string, audit: boolean): string {
  const title = `«${decisionTitleAr(code)}»`;
  return audit ? `${title} (${code})` : title;
}

/** عناوين رموز عدة مفصولة بفاصلة عربية. */
export function decisionTitles(codes: readonly string[]): string {
  return codes.map(decisionTitleAr).join("، ");
}
