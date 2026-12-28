import React, { useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { Button } from "@/components/ui/button";
import { AuditOnly } from "@/components/DecisionCode";
import { ActionSheet } from "@/components/workflow";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { hasPermission } from "@shared/permissions";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { AccessGate, PageShell } from "./UsersManagement";

/**
 * تصعيدات الأحكام البشرية لمسؤول السياسة (/admin/escalations، لمن يحمل policy.edit). المصدر casework.escalations بتبويبين (مفتوحة ومُجابة)، والجواب casework.answerEscalation بدرج.
 * بلا أي بيانات طلب: الخادم لا يعيد معرّف الطلب ولا مرجعه ولا بيانات المتقدم ولا هوية الباحث، والصفحة لا تطلب غير ذلك.
 * الجواب تفسير معتمد للسياسة، والحكم يسجّله الباحث بعده. الخادم يمنع رافع التصعيد والطرف في الطلب من الجواب (escalationAnswerError).
 */
export const ESCALATION_TABS = [
  { key: "open", labelAr: "بانتظار الجواب", emptyAr: "لا تصعيدات بانتظار الجواب." },
  { key: "answered", labelAr: "مُجابة", emptyAr: "لا تصعيدات مُجابة بعد." },
] as const;
type TabKey = (typeof ESCALATION_TABS)[number]["key"];
export const ANSWER_MIN = 20;
export const ANSWER_MAX = 4000;
type EscalationItem = {
  taskId: number;
  judgmentKey: string | null;
  conditionLabel: string;
  sourceKey: string | null;
  guidanceSourceKey: string | null;
  sourceTitle?: string | null;
  guidanceSourceTitle?: string | null;
  questionAr: string | null;
  supportTypeName: string;
  policyVersionId: number | null;
  versionNumber?: number | null;
  createdAt: Date | string;
  status: "open" | "answered";
  answerAr: string | null;
  answeredAt: Date | string | null;
};
type Failure = { message: string; stops: StopReasonCode[] };
const touch = "min-h-11 h-auto whitespace-normal";
const dateText = (value: Date | string | null | undefined) => {
  if (!value) return null;
  const parts = formatRiyadhDateTime(new Date(value));
  return (
    <>
      <bdi className="tabular-nums">{parts.dateAr}</bdi> الساعة{" "}
      <bdi className="tabular-nums">{parts.timeAr}</bdi>
    </>
  );
};

function AnswerSheet({
  item,
  onOpenChange,
  onDone,
}: {
  item: EscalationItem;
  onOpenChange: (open: boolean) => void;
  onDone: (message: string) => void;
}) {
  const answer = trpc.casework.answerEscalation.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [text, setText] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const length = text.trim().length;
  const issue =
    length < ANSWER_MIN
      ? `اكتب الجواب المعتمد في ${ANSWER_MIN} حرفًا على الأقل.`
      : length > ANSWER_MAX
        ? `الجواب أطول من ${ANSWER_MAX} حرف.`
        : null;
  async function submit() {
    setAttempted(true);
    setFailure(null);
    if (issue) {
      ref.current?.focus();
      return;
    }
    try {
      await answer.mutateAsync({ taskId: item.taskId, answerAr: text.trim(), idempotencyKey });
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(`أُرسل الجواب عن «${item.conditionLabel}» إلى الباحث، وأُغلقت مهمة التصعيد.`);
    } catch (error) {
      setFailure({
        message: error instanceof Error && error.message ? error.message : "تعذر إرسال الجواب.",
        stops: workflowStopsFromError(error),
      });
    }
  }
  return (
    <ActionSheet
      open
      onOpenChange={onOpenChange}
      title="الجواب المعتمد عن التصعيد"
      description="يصل الجواب إلى الباحث الذي رفع السؤال، ويسترشد به في حكمه. لا يُعدَّل بعد الإرسال."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-800">
        <b className="block break-words text-sm">{item.conditionLabel}</b>
        <span className="mt-1 block break-words">
          <b>السؤال:</b> {item.questionAr}
        </span>
      </div>
      <label className="mt-4 block text-xs font-black text-slate-800">
        الجواب
        <textarea
          ref={ref}
          className="mt-1 min-h-28 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none ring-brand-600 focus:ring-2 aria-[invalid=true]:border-rose-500"
          value={text}
          maxLength={ANSWER_MAX}
          aria-invalid={Boolean(attempted && issue)}
          aria-describedby={["answer-counter", attempted && issue ? "answer-error" : ""]
            .filter(Boolean)
            .join(" ")}
          onChange={event => setText(event.target.value)}
          placeholder="التفسير المعتمد للشرط في مثل هذه الحالة، ومرجعه"
        />
      </label>
      <span
        id="answer-counter"
        className={`mt-1 block text-xs font-bold ${length < ANSWER_MIN ? "text-amber-900" : "text-brand-800"}`}
      >
        <span dir="ltr" className="tabular-nums">
          {length} / {ANSWER_MIN}
        </span>{" "}
        {length < ANSWER_MIN ? `حرفًا على الأقل (باقي ${ANSWER_MIN - length})` : "حرفًا: يكفي"}
      </span>
      {attempted && issue && (
        <p id="answer-error" className="mt-1 text-xs font-bold text-rose-800">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={answer.isPending}
      >
        {answer.isPending ? "يجري الإرسال…" : "أرسل الجواب"}
      </Button>
    </ActionSheet>
  );
}

function EscalationsList() {
  const [tab, setTab] = useState<TabKey>("open");
  const [answering, setAnswering] = useState<EscalationItem | null>(null);
  const [notice, setNotice] = useState("");
  const query = trpc.casework.escalations.useInfiniteQuery(
    { status: tab },
    { getNextPageParam: last => last?.nextCursor ?? undefined, retry: false }
  );
  const items = (query.data?.pages ?? []).flatMap(page => (page?.items ?? []) as EscalationItem[]);
  const current = ESCALATION_TABS.find(item => item.key === tab)!;
  return (
    <div className="min-w-0 space-y-4">
      <p className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm leading-6 text-sky-950">
        يرفع الباحث هنا سؤالًا عن شرط لا يغطيه تفسير منشور. تظهر لك صياغة الشرط ومصدره ونوع الدعم
        ونسخة السياسة فقط، بلا أي بيانات عن الطلب أو المتقدم. جوابك يُغلق مهمة التصعيد التي تحجب
        القرار.
      </p>
      {notice && (
        <p
          role="status"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm leading-6 text-brand-950"
        >
          {notice}
        </p>
      )}
      <div role="tablist" aria-label="حالة التصعيدات" className="grid grid-cols-2 gap-2">
        {ESCALATION_TABS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`min-h-11 rounded-xl border px-3 py-2 text-sm font-black ${tab === item.key ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-700"}`}
          >
            {item.labelAr}
            {tab === item.key && query.data && (
              <>
                {" "}
                <span dir="ltr" className="tabular-nums">
                  ({items.length}
                  {query.hasNextPage ? "+" : ""})
                </span>
              </>
            )}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={current.labelAr} className="min-w-0 space-y-3">
        {query.isLoading ? (
          <p role="status" className="rounded-2xl bg-white p-4 text-sm text-slate-600">
            يجري تحميل التصعيدات…
          </p>
        ) : query.error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold leading-6 text-rose-900"
          >
            تعذر تحميل التصعيدات: {query.error.message}
            <Button
              type="button"
              variant="outline"
              className={`mt-3 w-full ${touch}`}
              onClick={() => void query.refetch()}
            >
              أعد المحاولة
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm leading-6 text-slate-600">
            {current.emptyAr}
          </p>
        ) : (
          items.map(item => (
            <article
              key={item.taskId}
              data-testid={`escalation-${item.taskId}`}
              className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <p className="text-xs font-bold text-brand-800">
                {item.supportTypeName}
                {item.versionNumber != null && (
                  <>
                    {" "}
                    · النسخة{" "}
                    <span dir="ltr" className="tabular-nums">
                      {item.versionNumber}
                    </span>
                  </>
                )}
              </p>
              <h2 className="mt-1 break-words text-sm font-black leading-6 text-slate-950">
                {item.conditionLabel}
              </h2>
              {/* المصدر باسمه في النسخة؛ المفتاح الداخلي (W:<سطر>) للمدقق وحده. */}
              {(item.sourceKey || item.guidanceSourceKey) && (
                <p className="mt-1 break-words text-xs text-slate-600">
                  مصدر الشرط: {item.sourceTitle ?? "مصدر غير موجود في النسخة"}
                  <AuditOnly>
                    {" "}
                    (<bdi dir="ltr">{item.sourceKey ?? "—"}</bdi>)
                  </AuditOnly>
                  {item.guidanceSourceKey && item.guidanceSourceKey !== item.sourceKey && (
                    <>
                      {" "}
                      · التفسير المعتمد: {item.guidanceSourceTitle ?? "مصدر غير موجود في النسخة"}
                      <AuditOnly>
                        {" "}
                        (<bdi dir="ltr">{item.guidanceSourceKey}</bdi>)
                      </AuditOnly>
                    </>
                  )}
                </p>
              )}
              <p className="mt-3 break-words rounded-xl bg-slate-50 p-3 text-sm leading-6 text-slate-900">
                <b className="block text-xs text-slate-600">سؤال الباحث</b>
                {item.questionAr ?? "—"}
              </p>
              <p className="mt-2 text-xs text-slate-600">رُفع في {dateText(item.createdAt)}</p>
              {item.status === "answered" ? (
                <p className="mt-3 break-words rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm leading-6 text-brand-950">
                  <b className="block text-xs text-brand-800">
                    الجواب المعتمد ({dateText(item.answeredAt)})
                  </b>
                  {item.answerAr}
                </p>
              ) : (
                <Button
                  type="button"
                  className={`mt-3 w-full ${touch}`}
                  onClick={() => setAnswering(item)}
                >
                  أجب عن التصعيد
                </Button>
              )}
            </article>
          ))
        )}
        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            className={`w-full ${touch}`}
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? "يجري تحميل المزيد…" : "عرض المزيد"}
          </Button>
        )}
      </div>
      {answering && (
        <AnswerSheet
          key={answering.taskId}
          item={answering}
          onOpenChange={open => {
            if (!open) setAnswering(null);
          }}
          onDone={async message => {
            setNotice(message);
            setAnswering(null);
            await query.refetch();
          }}
        />
      )}
    </div>
  );
}

export default function JudgmentEscalations() {
  const { user, loading, isAuthenticated } = useAuth();
  return (
    <PageShell
      title="تصعيدات الأحكام"
      subtitle="أسئلة الباحثين عن أحكام لا يغطيها الإرشاد المنشور، وجوابها تفسير معتمد للسياسة."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={hasPermission(user, "policy.edit")}
        forbiddenTitle="لا تملك صلاحية الإجابة عن التصعيدات"
        forbiddenDetail="الإجابة عن تصعيد الحكم لمسؤول السياسة."
        home={homePathFor(user)}
      >
        <EscalationsList />
      </AccessGate>
    </PageShell>
  );
}
