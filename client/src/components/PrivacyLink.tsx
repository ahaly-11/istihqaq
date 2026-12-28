import { useOrganization } from "@/hooks/useOrganization";

/** رابط سياسة الخصوصية التي تكتبها الجهة (privacyUrl في ملف الهوية). بلا رابط معلن لا يظهر شيء. */
export function PrivacyLink({ className = "" }: { className?: string }) {
  const { privacyUrl } = useOrganization();
  if (!privacyUrl) return null;
  return (
    <a
      href={privacyUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex min-h-11 items-center text-sm font-bold text-brand-800 underline underline-offset-4 ${className}`}
    >
      سياسة الخصوصية
    </a>
  );
}
