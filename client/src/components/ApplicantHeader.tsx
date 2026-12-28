import React from "react";
import { Link } from "wouter";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { BrandMark } from "@/components/BrandMark";
import SignOutButton from "@/components/SignOutButton";
import { NotificationBell } from "@/components/workflow/NotificationBell";
import { applicantApi, unreadCountOf } from "@/lib/applicantWorkflow";
import { useOrganization } from "@/hooks/useOrganization";

/**
 * ترويسة رقيقة موحدة لصفحات المتقدم والوكيل والمالية (الترويسة الواحدة).
 * الجانب الأول (يمين في RTL): رابط رجوع اختياري ثم علامة الجهة؛ الجانب الآخر: جرس الإشعارات وتسجيل الخروج،
 * وأي إجراء إضافي يمرره المستدعي في children. ثابتة أعلى الشاشة وكل هدف لمس 44 بكسل على الأقل.
 * الشعار يصغر بنسبته حين يضيق العرض (min-w-0)، فلا يتداخل مع الجرس وزر الخروج على هاتف بعرض 360 أو 390.
 */
export function ApplicantHeader({
  backHref,
  backLabel = "رجوع",
  children,
  className = "",
}: {
  backHref?: string;
  backLabel?: string;
  children?: React.ReactNode;
  className?: string;
}) {
  const { isAuthenticated } = useAuth();
  const org = useOrganization();
  const unread = applicantApi().unreadCount.useQuery(undefined, { enabled: isAuthenticated });
  return (
    <header
      dir="rtl"
      data-testid="applicant-header"
      className={`sticky top-0 z-30 border-b border-brand-100 bg-white/95 backdrop-blur ${className}`}
    >
      <div className="container flex h-14 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          {backHref ? (
            <Link
              href={backHref}
              aria-label={backLabel}
              data-testid="header-back"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-slate-700 hover:bg-slate-100"
            >
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </Link>
          ) : null}
          <Link
            href="/"
            aria-label={`${org.shortNameAr} — الصفحة الرئيسية`}
            className="flex min-h-11 min-w-11 items-center px-1"
          >
            <BrandMark className="min-w-0 object-right" />
          </Link>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isAuthenticated ? <NotificationBell count={unreadCountOf(unread.data)} /> : null}
          {children}
          <SignOutButton />
        </div>
      </div>
    </header>
  );
}

export default ApplicantHeader;
