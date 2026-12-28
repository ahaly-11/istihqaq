import React from "react";
import { BadgeCheck, CircleAlert, Clock, Download, Info, Wallet } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { downloadCsv } from "@/lib/csv";
import { trpc } from "@/lib/trpc";
import { hasPermission } from "@shared/permissions";
import { BENEFIT_RECIPIENT_LABELS_AR } from "@shared/presentationLabels";
import type { BenefitRecipientType } from "@shared/workflow/benefitRules";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { AccessGate, PageShell } from "./UsersManagement";

const ITEMS_PAGE_SIZE = 10;
/** أقصى ما يعيده الخادم في طلب واحد (benefits.approvedList). */
const LIST_LIMIT = 200;

/**
 * المنافع المعتمدة للمالية: قراءة فقط، بلا بيانات الطلب ولا المستندات ولا هوية المعتمدين.
 * الصرف وأوامره وبيانات المستفيد البنكية في وحدة الصرف (معطّلة في هذا الإصدار)؛ لا زر ولا إجراء هنا.
 */
export const DISBURSEMENT_PHASE_NOTICE =
  "هذه الصفحة للاطلاع فقط. ينتهي عمل المنصة باعتماد المنفعة، والصرف يتم خارجها بالقناة المعتادة لدى الجهة، فلا تنشئ هذه الصفحة أي دفعة أو تحويل.";
/** من التسميات المشتركة بنوع المستلم، فلا يغيب مستلم جديد (الدائن) عن tsc. */
export const RECIPIENT_LABELS: Readonly<Record<BenefitRecipientType, string>> =
  BENEFIT_RECIPIENT_LABELS_AR;

type ApprovedItem = {
  proposalId: number;
  referenceCode: string;
  applicantName: string;
  amount: string | null;
  recipientType: string;
  recipientVerificationRequired: boolean;
  approvals: { recorded: number; required: number; complete: boolean };
  approvalDates: Array<{ approvalOrder: number; approvedAt: Date | string | null }>;
  reviewedAt: Date | string | null;
};

const formatDate = (value: Date | string | null | undefined) => {
  if (!value) return "غير مسجل";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "غير مسجل"
    : date.toLocaleDateString("ar-SA-u-nu-latn", {
        timeZone: "Asia/Riyadh",
        year: "numeric",
        month: "short",
        day: "numeric",
      });
};
export const formatAmount = (value: string | null | undefined) => {
  const amount = Number(value);
  return value === null || value === undefined || !Number.isFinite(amount)
    ? "غير محدد"
    : `${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ريال`;
};

/** صفوف الملف: ما تعرضه الصفحة نفسها ولا شيء غيره (لا هوية ولا جوال ولا حساب بنكي). */
export function approvedBenefitsRows(items: readonly ApprovedItem[]): string[][] {
  return [
    [
      "رقم الطلب",
      "مقدم الطلب",
      "المبلغ المعتمد (ريال)",
      "يُصرف إلى",
      "يلزم التحقق من المستفيد",
      "الاعتمادات المسجلة",
      "الاعتمادات المطلوبة",
      "تاريخ آخر اعتماد",
    ],
    ...items.map(item => [
      item.referenceCode,
      item.applicantName,
      item.amount ?? "",
      RECIPIENT_LABELS[item.recipientType as BenefitRecipientType] ?? "جهة غير محددة",
      item.recipientVerificationRequired ? "نعم" : "لا",
      String(item.approvals.recorded),
      String(item.approvals.required),
      formatDate(item.approvalDates.at(-1)?.approvedAt),
    ]),
  ];
}

export default function FinanceBenefits() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasPermission(user, "application.read.approvedBenefits");
  const list = trpc.benefits.approvedList.useQuery({ limit: LIST_LIMIT }, { enabled: allowed });
  const items = (list.data?.items ?? []) as ApprovedItem[];
  const [shown, setShown] = React.useState(ITEMS_PAGE_SIZE);

  return (
    <PageShell
      title="المنافع المعتمدة"
      subtitle="مبالغ المنافع التي اكتمل اعتمادها، للاطلاع والتحضير فقط."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="هذه الصفحة للمالية فقط"
        forbiddenDetail="حسابك لا يحمل صلاحية قراءة المنافع المعتمدة. إن كنت من فريق المالية فاطلب الدور من مدير النظام."
        home={homePathFor(user)}
      >
        {list.isLoading ? (
          <LoadingState label="جارٍ تحميل المنافع المعتمدة" />
        ) : list.error ? (
          <ErrorState
            message={list.error.message}
            onRetry={() => {
              void list.refetch();
            }}
          />
        ) : items.length === 0 ? (
          <EmptyState message="لا توجد منافع معتمدة بعد." />
        ) : (
          <div className="grid gap-3">
            <button
              type="button"
              onClick={() => downloadCsv("approved-benefits.csv", approvedBenefitsRows(items))}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-200 bg-white px-4 text-sm font-black text-brand-900 sm:w-auto sm:justify-self-start"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              تنزيل القائمة لبرنامج الجداول (CSV)
            </button>
            {items.length === LIST_LIMIT && (
              <p className="text-xs leading-5 text-slate-600">
                تعرض الصفحة والملف أحدث {LIST_LIMIT} منفعة.
              </p>
            )}
            {items.slice(0, shown).map(item => (
              <article
                key={item.proposalId}
                aria-label={`منفعة ${item.applicantName}`}
                className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words font-black">{item.applicantName}</p>
                    <p
                      dir="ltr"
                      className="mt-0.5 text-right text-xs text-slate-500 whitespace-nowrap"
                    >
                      {item.referenceCode}
                    </p>
                  </div>
                  <p className="flex shrink-0 items-center gap-1.5 text-lg font-black text-brand-900">
                    <Wallet className="h-4 w-4" />
                    {formatAmount(item.amount)}
                  </p>
                </div>
                <dl className="mt-3 grid grid-cols-1 gap-2 text-sm min-[360px]:grid-cols-2">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <dt className="text-xs text-slate-500">الاعتمادات</dt>
                    <dd
                      className={`mt-0.5 flex items-center gap-1 font-bold ${item.approvals.complete ? "text-brand-800" : "text-amber-800"}`}
                    >
                      {item.approvals.complete ? (
                        <BadgeCheck className="h-4 w-4" />
                      ) : (
                        <Clock className="h-4 w-4" />
                      )}
                      {item.approvals.required > 0
                        ? `${item.approvals.recorded} من ${item.approvals.required} اعتمادات${item.approvals.complete ? " — مكتملة" : " — غير مكتملة"}`
                        : "لا تشترط القاعدة اعتمادًا مزدوجًا"}
                    </dd>
                    {item.approvalDates.length > 0 && (
                      <dd className="mt-1 text-xs text-slate-600">
                        {item.approvalDates
                          .map(
                            approval =>
                              `الاعتماد ${approval.approvalOrder}: ${formatDate(approval.approvedAt)}`
                          )
                          .join(" · ")}
                      </dd>
                    )}
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <dt className="text-xs text-slate-500">المستفيد من الصرف</dt>
                    <dd className="mt-0.5 font-bold">
                      {RECIPIENT_LABELS[item.recipientType as BenefitRecipientType] ??
                        "جهة غير محددة"}
                    </dd>
                    {item.recipientVerificationRequired && (
                      <dd className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-800">
                        <CircleAlert className="h-3.5 w-3.5" />
                        يلزم التحقق من المستفيد قبل الصرف
                      </dd>
                    )}
                  </div>
                </dl>
                <p className="mt-2 text-xs text-slate-500">
                  تاريخ مراجعة الاقتراح: {formatDate(item.reviewedAt)}
                </p>
              </article>
            ))}
            {items.length > shown && (
              <button
                type="button"
                onClick={() => setShown(count => count + ITEMS_PAGE_SIZE)}
                className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800"
              >
                عرض المزيد
              </button>
            )}
          </div>
        )}
        <details className="mt-4 rounded-2xl border border-sky-200 bg-sky-50 text-sm text-sky-950">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-4 font-bold">
            <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
            للاطلاع فقط، دون صرف
          </summary>
          <p role="note" className="px-4 pb-4 leading-6">
            {DISBURSEMENT_PHASE_NOTICE}
          </p>
        </details>
        {list.data?.notice && items.length > 0 && (
          <p className="mt-4 text-xs leading-5 text-slate-500">{list.data.notice}</p>
        )}
      </AccessGate>
    </PageShell>
  );
}
