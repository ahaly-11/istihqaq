import React from "react";
import { useLocation } from "wouter";
import { AlertTriangle, ArrowUpRight } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { ACCESS_LOGGED_QUERY_OPTIONS } from "@/lib/support";
import { trpc } from "@/lib/trpc";
import { hasPermission } from "@shared/permissions";
import { authoredText } from "@shared/presentationLabels";
import { riyadhDateTimeText } from "@shared/workflow/applicantStatus";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { AccessGate, PageShell } from "./UsersManagement";

/** لا يُعرض أكثر من هذا العدد من الحلقات بعد مجموعة المصدر قبل «عرض المزيد». */
const LINKS_PAGE_SIZE = 10;

/**
 * سلسلة التتبع لطلب (/audit/application/:id/trace)
 * audit.traceChain بخط زمني عمودي، بطاقة لكل حلقة: التسمية العربية من الخادم (labelAr)، والتاريخ والمعرّف LTR، و«السابق» رابط داخلي إلى بطاقة
 * الحلقة السابقة (prevRef)، والتفاصيل الثانوية في details. والفجوات بتنبيه. للمدقق وحده (audit.read)، ولا يُطلب شيء قبل اجتياز الحارس.
 * كل استدعاء يكتب صفًا في سجل الوصول على الخادم. والخادم هو السلطة على الإجراء.
 */
type TraceDetailValue = string | number | boolean | null;
type TraceLinkView = {
  kind: string;
  id: number | string;
  at: Date | string | null;
  prevRef: { kind: string; id: number | string } | null;
  labelAr: string;
  details: Record<string, TraceDetailValue>;
};
type TraceChainView = {
  application: { id: number; referenceCode: string; supportTypeName: string };
  links: TraceLinkView[];
  gaps: Array<{ kind: string; messageAr: string }>;
  payment: { status: string; messageAr: string };
};

/** أسماء مفاتيح التفاصيل للعرض؛ والمفتاح غير المسمى يُعرض رمزًا تقنيًا LTR. */
const DETAIL_LABELS_AR: Readonly<Record<string, string>> = {
  sourceKey: "مفتاح المصدر",
  title: "العنوان",
  sectionLabel: "القسم",
  clauseReference: "مرجع البند",
  originalText: "النص الأصلي",
  executionMode: "طريقة التنفيذ",
  interpretation: "التفسير",
  versionNumber: "رقم النسخة",
  status: "الحالة",
  contentHash: "بصمة المحتوى",
  effectiveFrom: "يسري من",
  fieldKey: "مفتاح الحقل",
  valueKind: "نوع القيمة",
  evidenceState: "حالة الدليل",
  supersedesFactId: "تصحح الحقيقة",
  superseded: "صُحّحت لاحقًا",
  evidenceType: "نوع الدليل",
  state: "الحالة",
  reviewedAt: "تاريخ المراجعة",
  outcome: "النتيجة",
  totalScore: "مجموع النقاط",
  membersCount: "عدد الأفراد",
  dependentsCount: "عدد المعالين",
  childrenCount: "عدد الأولاد",
  supersededEvaluations: "تقييمات خارج الدورات",
  supersededAt: "تاريخ الاستبدال",
  roundNumber: "رقم الجولة",
  closedAt: "تاريخ الإغلاق",
  isCastingVote: "صوت ترجيح",
  invalidatedAt: "تاريخ الإبطال",
  invalidationReason: "سبب الإبطال",
  result: "النتيجة",
  basis: "الأساس",
  supersedesDecisionId: "يحل محل القرار",
  roundId: "الجولة",
  itemsCount: "عدد البنود",
  approvedTotal: "مجموع المعتمد",
  proposedAmount: "المبلغ المقترح",
  pendingDecisionCodes: "رموز الحجب",
  proposalId: "الاقتراح",
  approvalOrder: "ترتيب الاعتماد",
  source: "المصدر",
  countedFrom: "يحتسب من",
  countedUntil: "يحتسب حتى",
  releasedAt: "تاريخ التحرير",
  reason: "السبب",
  liftedAt: "تاريخ الرفع",
  type: "النوع",
  resolvedAt: "تاريخ الفصل",
  keysAr: "الاستثناء",
  transitionKey: "البطاقة",
};
/** رأس السلسلة أزواج source وinterpretation لكل نص مصدر (عشرات في نسخة)، فيُطوى في details واحد. */
const SOURCE_KINDS = new Set(["source", "interpretation"]);
const leadingSourceCount = (links: readonly TraceLinkView[]) => {
  let count = 0;
  while (count < links.length && SOURCE_KINDS.has(links[count].kind)) count += 1;
  return count;
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const anchorOf = (index: number) => `trace-link-${index}`;

function formatAt(value: Date | string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "بلا تاريخ مسجل";
  return riyadhDateTimeText(date);
}

function DetailValue({ value, name }: { value: TraceDetailValue; name: string }) {
  if (value === null || value === "") return <span className="text-slate-500">—</span>;
  if (typeof value === "boolean") return <span>{value ? "نعم" : "لا"}</span>;
  if (typeof value === "string" && ISO_DATE.test(value))
    return (
      <time dateTime={value} className="tabular-nums">
        {formatAt(value)}
      </time>
    );
  // النصوص العربية التي كتبها شخص (التفسير والعنوان وأسماء الاستثناء) كما هي، والرموز والأرقام LTR.
  if (
    typeof value === "string" &&
    /[؀-ۿ]/.test(value) &&
    !/^[؀-ۿ\d,\-]+$/.test(value) &&
    name !== "pendingDecisionCodes"
  )
    return <bdi className="[overflow-wrap:anywhere]">{authoredText(value, "—")}</bdi>;
  // رموز السجل (pendingDecisionCodes وdecisionCode) بعلامة LRM، فلا ينقلب.
  return (
    <bdi dir="ltr" className="tabular-nums [overflow-wrap:anywhere]">
      {String(value)}
    </bdi>
  );
}

function LinkCard({
  link,
  index,
  previous,
}: {
  link: TraceLinkView;
  index: number;
  previous: TraceLinkView | null;
}) {
  const details = Object.entries(link.details);
  return (
    <li
      id={anchorOf(index)}
      className="relative min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <span
        aria-hidden="true"
        className="absolute -start-[1.4rem] top-5 h-3 w-3 rounded-full border-2 border-white bg-brand-700"
      />
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 text-sm font-black text-slate-950 [overflow-wrap:anywhere]">
          {link.labelAr}
        </h3>
        <span className="text-xs font-bold text-slate-500">
          الحلقة{" "}
          <bdi dir="ltr" className="tabular-nums">
            {index + 1}
          </bdi>
        </span>
      </div>
      <p className="mt-2 text-xs font-bold text-slate-600">
        {link.at ? (
          <time dateTime={new Date(link.at).toISOString()} className="tabular-nums">
            {formatAt(link.at)}
          </time>
        ) : (
          "بلا تاريخ مسجل"
        )}
      </p>
      <p className="mt-1 text-xs text-slate-600">
        المعرّف:{" "}
        <bdi
          dir="ltr"
          data-testid="trace-link-id"
          className="tabular-nums [overflow-wrap:anywhere]"
        >
          {String(link.id)}
        </bdi>
      </p>
      {previous && link.prevRef ? (
        <a
          href={`#${anchorOf(index - 1)}`}
          onClick={() => {
            const target = document.getElementById(anchorOf(index - 1))?.closest("details");
            if (target && !target.open) target.open = true;
          }}
          className="mt-2 inline-flex min-h-11 max-w-full items-center gap-1 rounded-xl border border-brand-200 bg-brand-50 px-3 text-xs font-bold text-brand-900"
        >
          <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            السابق: {previous.labelAr}{" "}
            <bdi dir="ltr" className="tabular-nums">
              {String(link.prevRef.id)}
            </bdi>
          </span>
        </a>
      ) : (
        <p className="mt-2 text-xs font-bold text-slate-500">بداية السلسلة</p>
      )}
      {details.length > 0 && (
        <details className="mt-3 rounded-xl border border-slate-100 bg-slate-50">
          <summary className="flex min-h-11 cursor-pointer items-center px-3 text-xs font-black text-slate-700">
            التفاصيل
          </summary>
          <dl className="space-y-2 px-3 pb-3 text-xs">
            {details.map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="font-bold text-slate-500">
                  {DETAIL_LABELS_AR[name] ?? <bdi dir="ltr">{name}</bdi>}
                </dt>
                <dd className="mt-0.5 min-w-0 text-slate-800">
                  <DetailValue value={value} name={name} />
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </li>
  );
}

function TraceChainBody({ applicationId }: { applicationId: number }) {
  const [, setLocation] = useLocation();
  // كل استدعاء يكتب صفًا في sensitive_access_log (server/routers/audit.ts)، فلا جلب إلا عند فتح الصفحة: لا إعادة عند التركيز أو عودة الاتصال، ولا إعادة محاولة (كنمط committee.package).
  const query = trpc.audit.traceChain.useQuery(
    { applicationId },
    { ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  const data = query.data as TraceChainView | undefined;
  const [shown, setShown] = React.useState(LINKS_PAGE_SIZE);
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
        <p className="font-bold">
          سلسلة الطلب رقم{" "}
          <bdi dir="ltr" className="tabular-nums">
            {applicationId}
          </bdi>
        </p>
        {data && (
          <p className="mt-1">
            رقم المرجع:{" "}
            <bdi dir="ltr" className="tabular-nums whitespace-nowrap">
              {data.application.referenceCode}
            </bdi>{" "}
            — {authoredText(data.application.supportTypeName, "نوع دعم")}
          </p>
        )}
        <details className="mt-1 text-xs text-slate-500">
          <summary className="min-h-11 cursor-pointer py-3 font-bold">ملاحظة الوصول</summary>
          <p>كل فتح لهذه الصفحة يُسجَّل في سجل الوصول.</p>
        </details>
        <button
          type="button"
          onClick={() => setLocation("/audit")}
          className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800"
        >
          العودة إلى مركز التدقيق
        </button>
      </section>
      {query.isLoading && <LoadingState label="يجري تحميل سلسلة التتبع…" />}
      {query.error && <ErrorState message={query.error.message} />}
      {data && (
        <>
          <p
            role="note"
            aria-label="حالة الدفع"
            className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-bold text-slate-700"
          >
            {data.payment.messageAr}
          </p>
          {data.gaps.length > 0 && (
            <section
              role="alert"
              aria-label="فجوات في السلسلة"
              className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
            >
              <p className="flex items-center gap-2 font-black">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                فجوات في السلسلة
              </p>
              <ul className="mt-2 list-disc space-y-1 ps-5">
                {data.gaps.map(gap => (
                  <li key={`${gap.kind}-${gap.messageAr}`}>{gap.messageAr}</li>
                ))}
              </ul>
            </section>
          )}
          {data.links.length === 0 ? (
            <EmptyState message="لا حلقات مسجلة لهذا الطلب بعد." />
          ) : (
            <>
              <ol
                aria-label="حلقات السلسلة"
                className="ms-4 space-y-3 border-s-2 border-brand-200 ps-4"
              >
                {(() => {
                  const card = (link: TraceLinkView, index: number) => (
                    <LinkCard
                      key={`${link.kind}-${String(link.id)}-${index}`}
                      link={link}
                      index={index}
                      previous={index > 0 ? data.links[index - 1] : null}
                    />
                  );
                  const head = leadingSourceCount(data.links);
                  return (
                    <>
                      {head > 0 && (
                        <li className="min-w-0 list-none">
                          <details
                            data-testid="trace-sources-group"
                            className="rounded-2xl border border-slate-200 bg-slate-50"
                          >
                            <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-black text-slate-800">
                              <span>
                                نصوص المصدر وتفسيرها:{" "}
                                <bdi dir="ltr" className="tabular-nums">
                                  {head}
                                </bdi>{" "}
                                حلقة، تُعرض عند الفتح
                              </span>
                            </summary>
                            <ol className="space-y-3 p-3">
                              {data.links.slice(0, head).map((link, index) => card(link, index))}
                            </ol>
                          </details>
                        </li>
                      )}
                      {data.links
                        .slice(head, head + shown)
                        .map((link, offset) => card(link, head + offset))}
                    </>
                  );
                })()}
              </ol>
              {data.links.length - leadingSourceCount(data.links) > shown && (
                <button
                  type="button"
                  onClick={() => setShown(count => count + LINKS_PAGE_SIZE)}
                  className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800"
                >
                  عرض المزيد من الحلقات
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export default function TraceChain({ params }: { params?: { id?: string } }) {
  const { user, loading, isAuthenticated } = useAuth();
  const raw = params?.id ?? "";
  const applicationId = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  const valid = Number.isSafeInteger(applicationId) && applicationId > 0;
  return (
    <PageShell
      title="سلسلة التتبع"
      subtitle="من نص المصدر وتفسيره ونسخة السياسة إلى الحقائق وملف العرض والجولة والقرار والاقتراح والاعتماد والالتزام."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={hasPermission(user, "audit.read")}
        forbiddenTitle="لا تملك صلاحية قراءة سلسلة التتبع"
        forbiddenDetail="سلسلة التتبع للمدقق وحده."
        home={homePathFor(user)}
      >
        {valid ? (
          <TraceChainBody applicationId={applicationId} />
        ) : (
          <p
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
          >
            رقم الطلب غير صالح.
          </p>
        )}
      </AccessGate>
    </PageShell>
  );
}
