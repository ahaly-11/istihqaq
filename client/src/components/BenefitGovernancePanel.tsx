import { Loader2, ShieldCheck } from "lucide-react";
import React, { useState } from "react";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, SOD_FALLBACK_NOTE, workflowStopsFromError } from "@/lib/support";
import { DecisionCode } from "@/components/DecisionCode";
import { ActionSheet, StopReasonList } from "@/components/workflow";
import { ErrorState, LoadingState } from "@/components/states";
import { hasPermission } from "@shared/permissions";
import {
  BENEFIT_PARTY_NOTE,
  BenefitAmountSummary,
  type BenefitApplicationParties,
  type BenefitProposalView,
  type BenefitViewer,
  blockingDecisionCode,
  MINIMUM_APPROVAL_BLOCK,
  isBenefitParty,
} from "@/components/BenefitProposalPanel";

/**
 * سبب منع المشاهد من أي فعل اعتماد على الاقتراح (القاعدتان 1 و4، T25 وT26) للشقوق الصلبة وحدها: الطرف والمقترح والمعتمد السابق؛ يطابق رفض
 * الخادم ولا يغني عنه. والمراجع شق قابل (benefit_approver_reviewed): تنبيه لا مانع، والخادم يقرر بالاحتياطي.
 */
function approvalBlocker(
  viewer: BenefitViewer,
  isParty: boolean,
  proposal: { createdByUserId?: number; reviewedByUserId?: number | null } | undefined,
  approverIds: number[]
): string | null {
  if (!viewer) return null;
  if (isParty) return BENEFIT_PARTY_NOTE;
  if (proposal && viewer.id === proposal.createdByUserId)
    return "أنت مقترح هذه المنفعة؛ لا يعتمدها مقترحها ولا يعيدها ولا يرفضها، فيلزم صاحب اعتماد مستقل.";
  if (approverIds.includes(viewer.id))
    return "سجلتَ اعتمادًا على هذا الاقتراح؛ يلزم الاعتماد الآخر من شخص مختلف، وكذلك إعادته أو رفضه.";
  return null;
}
/** تنبيه الشق القابل: مراجع الاقتراح. */
const reviewerNote = (
  viewer: BenefitViewer,
  proposal: { reviewedByUserId?: number | null } | undefined
) =>
  viewer && proposal && viewer.id === proposal.reviewedByUserId
    ? `راجعتَ هذا الاقتراح؛ الأصل ألا يعتمده من راجعه أو يعيده أو يرفضه، فيتولاه صاحب اعتماد لم يشارك في المراجعة. ${SOD_FALLBACK_NOTE}`
    : null;

/** تسميات موانع بوابة الصرف (benefits.gateStatus)؛ الرمز الخام لا يظهر للموظف. */
const GATE_BLOCKER_LABELS: Record<string, string> = {
  disbursement_disabled: "الصرف غير مفعّل بعد: لا يُنشأ أمر صرف ولا دفعة ولا تحويل.",
};
type ApprovalAction = "approve" | "return" | "reject";
/** نص كل فعل: عنوان الحقل، وزر التأكيد، والحد الأدنى للسبب (الاعتماد 10 كما في recordApproval، والإعادة والرفض 5..1000 كما في T26). */
const ACTIONS: Record<
  ApprovalAction,
  { field: string; confirm: string; min: number; max: number; placeholder: string }
> = {
  approve: {
    field: "سبب الاعتماد",
    confirm: "أكّد الاعتماد",
    min: 10,
    max: 4000,
    placeholder: "لماذا توافق على هذا الاقتراح؟ راجعت المبلغ والسقف والجهة والغرض.",
  },
  return: {
    field: "سبب الإعادة",
    confirm: "أكّد الإعادة",
    min: 5,
    max: 1000,
    placeholder: "ما الذي يلزم المقترح تصحيحه؟ يُنشأ له مهمة بهذا السبب.",
  },
  reject: {
    field: "سبب الرفض",
    confirm: "أكّد الرفض",
    min: 5,
    max: 1000,
    placeholder: "لماذا يُرفض هذا الاقتراح؟ يُشعَر الرئيس بالسبب.",
  },
};

type ApiError = { message: string; data?: unknown } | null;
type Mutation<I> = {
  useMutation: (options?: { onSuccess?: () => unknown }) => {
    mutate: (input: I) => void;
    isPending: boolean;
    error: ApiError;
    variables?: I;
  };
};
type ReasonInput = { proposalId: number; reason: string; idempotencyKey: string };
/**
 * إجراءات صاحب الاعتماد: recordApproval يضيف proposalHash (T25)، وreturnProposal وrejectProposal (T26)
 * وgateStatus. النوع من العقد، ويُسنَد إليه الموجّه المستنتج بلا تحويل قسري، فأي اختلاف في المدخل أو المخرج يكسر tsc.
 */
type ApprovalApi = {
  recordApproval: Mutation<{
    proposalId: number;
    note: string;
    proposalHash: string;
    idempotencyKey: string;
  }>;
  returnProposal: Mutation<ReasonInput>;
  rejectProposal: Mutation<ReasonInput>;
  gateStatus: {
    useQuery: (input: { applicationId: number }) => {
      data?: { blockers: string[] };
      isLoading: boolean;
      isError?: boolean;
      refetch?: () => unknown;
    };
  };
};
const approvalApi = (): ApprovalApi => trpc.benefits;

export function BenefitGovernancePanel({
  applicationId,
  onUpdated,
  viewer,
  parties,
}: {
  applicationId: number;
  onUpdated: () => void;
  viewer?: BenefitViewer;
  parties?: BenefitApplicationParties;
}) {
  const data = trpc.benefits.getForApplication.useQuery({ applicationId });
  const benefits = approvalApi();
  const gate = benefits.gateStatus.useQuery({ applicationId });
  const [selected, setSelected] = useState<{ proposalId: number; action: ApprovalAction } | null>(
    null
  );
  const [sheetFor, setSheetFor] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(() => newIdempotencyKey());
  const done = () => {
    setKey(newIdempotencyKey());
    setSelected(null);
    setSheetFor(null);
    setReason("");
    data.refetch();
    onUpdated();
  };
  const record = benefits.recordApproval.useMutation({ onSuccess: done });
  const giveBack = benefits.returnProposal.useMutation({ onSuccess: done });
  const reject = benefits.rejectProposal.useMutation({ onSuccess: done });
  const busy = record.isPending || giveBack.isPending || reject.isPending;
  const approvalsFor = (proposalId: number) =>
    (data.data?.approvals ?? []).filter(item => item.proposalId === proposalId);
  const canApprove = hasPermission(viewer, "benefit.approve");
  const isParty = isBenefitParty(viewer, parties);
  const proposals = (data.data?.proposals ?? []) as BenefitProposalView[];
  const lastError = selected
    ? { approve: record, return: giveBack, reject }[selected.action].error
    : null;
  // اختيار فعل آخر أو اقتراح آخر يبدأ نموذجًا جديدًا بمفتاح جديد؛ إعادة المحاولة على النموذج نفسه تحمل المفتاح نفسه.
  const choose = (proposalId: number, action: ApprovalAction) => {
    if (selected?.proposalId !== proposalId || selected.action !== action) {
      setReason("");
      setKey(newIdempotencyKey());
    }
    setSelected({ proposalId, action });
  };
  const submit = (proposal: BenefitProposalView) => {
    if (!selected) return;
    const text = reason.trim();
    if (selected.action === "approve" && proposal.proposalHash)
      record.mutate({
        proposalId: proposal.id,
        note: text,
        proposalHash: proposal.proposalHash,
        idempotencyKey: key,
      });
    if (selected.action === "return")
      giveBack.mutate({ proposalId: proposal.id, reason: text, idempotencyKey: key });
    if (selected.action === "reject")
      reject.mutate({ proposalId: proposal.id, reason: text, idempotencyKey: key });
  };
  const blockers = gate.data?.blockers ?? [];

  return (
    <section className="rounded-2xl border border-violet-200 bg-violet-50 p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 shrink-0 text-violet-800" />
        <h2 className="font-black text-violet-950">
          اعتماد اقتراح المنفعة: اعتماد مستقل أو اثنان بحسب القاعدة، أو إعادة أو رفض
        </h2>
      </div>
      <details className="mt-2">
        <summary className="min-h-11 cursor-pointer py-2 text-xs font-black text-violet-900">
          ما الذي تفعله هنا؟
        </summary>
        <p className="mt-2 text-xs leading-5 text-violet-900">
          يقرر كل صاحب اعتماد مستقل على اقتراح راجعه رئيس اللجنة: «اعتماد» يسجل موافقته على الاقتراح
          المعروض نفسه (ببصمته)، و«إعادة للمقترح» تعيده للباحث بمهمة تصحيح، و«رفض» يغلقه بسبب مكتوب.
          لا ينشئ هذا القسم طلب دفع أو دفعة أو تحويلًا، ولا يعرض بيانات بنكية، ولا يغير قرار الأهلية.
          لا يتعامل صاحب الطلب مع منفعته، ولا يعتمدها مقترحها، ولا مراجعها إلا حين لا يوجد صاحب
          اعتماد مستقل متاح فيُسجَّل استثناءً معلنًا، ولا يسجل الشخص نفسه الاعتمادين.
        </p>
      </details>
      {!canApprove && (
        <p
          role="status"
          className="mt-3 rounded-xl border border-violet-200 bg-white p-3 text-xs font-bold leading-5 text-violet-900"
        >
          عرض للاطلاع فقط: دورك لا يملك تسجيل اعتماد المنفعة.
        </p>
      )}
      {data.isLoading ? (
        <LoadingState label="يجري تحميل سجل الاعتمادات" />
      ) : data.isError ? (
        <ErrorState
          message="تعذّر تحميل سجل الاعتمادات. حاول مرة أخرى."
          onRetry={() => data.refetch()}
        />
      ) : (
        <div className="mt-4 space-y-4">
          {data.data?.recipientPreviews.length ? (
            data.data.recipientPreviews.map(preview => {
              const approvals = approvalsFor(preview.proposalId);
              const proposal = proposals.find(item => item.id === preview.proposalId);
              const ready = preview.approvals.complete;
              const blocker =
                canApprove && !ready
                  ? approvalBlocker(
                      viewer,
                      isParty,
                      proposal,
                      approvals.map(item => item.approvedByUserId)
                    )
                  : null;
              const sodNote =
                canApprove && !ready && !blocker ? reviewerNote(viewer, proposal) : null;
              // T25 يفحص كل رمز مختوم بـ decisionCodeOpen. «اعتماد» مقفل إذا وفقط إذا كان في decisionCodes من الخادم رمز blocking،
              // فالمُفرَج عنه والمحسوم لا يقفلان ولو بقي الرمز مخزّنًا. وبلا decisionCodes (خادم أقدم) يبقى الأصل الآمن: الرمز المخزّن يقفل.
              const openCode = blockingDecisionCode(proposal);
              const minimumPending = openCode === "nafaqa-minimum-amount";
              const approveBlock: React.ReactNode = minimumPending ? (
                `${MINIMUM_APPROVAL_BLOCK}.`
              ) : openCode ? (
                <>
                  لا يُعتمد هذا الاقتراح قبل حسم البند <DecisionCode code={openCode} /> أو إفراج
                  الإدارة عنه في سجل القرارات. تبقى الإعادة والرفض متاحين.
                </>
              ) : !proposal?.proposalHash ? (
                "لا بصمة محفوظة لهذا الاقتراح، فلا يُربط به اعتماد. أعده للمقترح ليُنشأ اقتراح جديد."
              ) : null;
              const open = selected?.proposalId === preview.proposalId ? selected.action : null;
              const spec = open ? ACTIONS[open] : null;
              const reasonOk = spec
                ? reason.trim().length >= spec.min && reason.trim().length <= spec.max
                : false;
              const buttons: Array<[ApprovalAction, string, boolean]> = [
                [
                  "approve",
                  `اعتماد (${preview.approvals.recorded + 1} من ${preview.approvals.required})`,
                  Boolean(approveBlock),
                ],
                ["return", "إعادة للمقترح", false],
                ["reject", "رفض", false],
              ];
              return (
                <article
                  key={preview.proposalId}
                  aria-label={`اقتراح المنفعة رقم ${preview.proposalId}`}
                  className="rounded-xl border border-violet-200 bg-white p-3 sm:p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-violet-700">
                        جهة الاستلام المتوقعة — بلا بيانات بنكية
                      </p>
                      <h3 className="mt-1 break-words font-black text-slate-950">
                        {preview.recipientLabel}
                      </h3>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-black ${ready ? "bg-brand-100 text-brand-800" : "bg-amber-100 text-amber-900"}`}
                    >
                      {ready ? (
                        preview.approvals.required === 1 ? (
                          "اكتمل الاعتماد"
                        ) : (
                          "اكتمل الاعتمادان"
                        )
                      ) : (
                        <>
                          <span dir="ltr" className="tabular-nums">
                            {preview.approvals.recorded}
                          </span>{" "}
                          من{" "}
                          <span dir="ltr" className="tabular-nums">
                            {preview.approvals.required}
                          </span>{" "}
                          {preview.approvals.required === 1 ? "اعتماد" : "اعتمادين"}
                        </>
                      )}
                    </span>
                  </div>
                  {proposal ? (
                    <BenefitAmountSummary
                      proposal={proposal}
                      ruleCap={data.data?.rule?.capAmount}
                    />
                  ) : null}
                  <p className="mt-3 rounded-lg border border-violet-100 bg-violet-50 p-3 text-xs leading-5 text-violet-950">
                    {preview.purpose}
                  </p>
                  <p className="mt-2 text-xs leading-5 text-slate-600">{preview.notice}</p>
                  <div className="mt-3 space-y-2">
                    {approvals.map(approval => (
                      <p
                        key={approval.id}
                        className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700"
                      >
                        <b>
                          الاعتماد{" "}
                          <span dir="ltr" className="tabular-nums">
                            {approval.approvalOrder}
                          </span>
                          :
                        </b>{" "}
                        {approval.note}
                      </p>
                    ))}
                  </div>
                  {blocker && (
                    <p
                      data-testid="benefit-approval-blocker"
                      className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
                    >
                      {blocker}
                    </p>
                  )}
                  {canApprove && !ready && !blocker && (
                    <div className="mt-3">
                      {sodNote && (
                        <p
                          data-testid="benefit-approval-sod-note"
                          className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                        >
                          {sodNote}
                        </p>
                      )}
                      {approveBlock && (
                        <p
                          data-testid={
                            minimumPending
                              ? "benefit-minimum-flag"
                              : openCode
                                ? "benefit-decision-open"
                                : "benefit-hash-missing"
                          }
                          className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                        >
                          {approveBlock}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => setSheetFor(preview.proposalId)}
                        disabled={busy}
                        className="min-h-11 w-full rounded-xl bg-violet-800 px-3 text-sm font-black text-white disabled:opacity-50"
                      >
                        اتخذ قرار الاعتماد
                      </button>
                      <ActionSheet
                        open={sheetFor === preview.proposalId}
                        onOpenChange={next => {
                          if (!next) setSheetFor(null);
                        }}
                        title="قرار صاحب الاعتماد"
                        description={`${preview.recipientLabel}`}
                      >
                        {approveBlock && (
                          <p
                            data-testid="benefit-approve-block-reason"
                            className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                          >
                            {approveBlock}
                          </p>
                        )}
                        <div
                          role="group"
                          aria-label="قرار صاحب الاعتماد"
                          className="grid grid-cols-3 gap-2"
                        >
                          {buttons.map(([action, label, disabled]) => (
                            <button
                              key={action}
                              type="button"
                              aria-pressed={open === action}
                              onClick={() => choose(preview.proposalId, action)}
                              disabled={disabled || busy}
                              className={`min-h-11 rounded-lg px-1 text-xs font-black disabled:opacity-50 ${open === action ? "bg-violet-900 text-white" : action === "approve" ? "border border-violet-300 bg-violet-50 text-violet-950" : action === "return" ? "border border-amber-300 bg-amber-50 text-amber-950" : "border border-rose-300 bg-rose-50 text-rose-900"}`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {spec && open && (
                          <div className="mt-3">
                            {open === "reject" && (
                              <p
                                data-testid="benefit-reject-note"
                                className="mb-2 text-xs leading-5 text-slate-600"
                              >
                                الرفض يخص الاقتراح وحده. إن كان الخلل في قرار الأهلية نفسه فالمسار
                                إعادة فتح القرار، لا رفض المنفعة.
                              </p>
                            )}
                            {open === "return" && (
                              <p className="mb-2 text-xs leading-5 text-slate-600">
                                تعيد الاقتراح للباحث المقترح بمهمة فيها هذا السبب، ثم يُقدَّم اقتراح
                                جديد يمر بالمراجعة والاعتماد من جديد.
                              </p>
                            )}
                            <label className="block text-xs font-bold text-slate-700">
                              {spec.field}
                              <textarea
                                aria-label={spec.field}
                                value={reason}
                                onChange={event => setReason(event.target.value)}
                                maxLength={spec.max}
                                className="mt-1 min-h-20 w-full rounded-xl border border-violet-200 bg-white p-3 text-sm font-normal"
                                placeholder={spec.placeholder}
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => proposal && submit(proposal)}
                              disabled={!proposal || !reasonOk || busy}
                              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-violet-800 py-3 text-sm font-black text-white disabled:opacity-50"
                            >
                              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                              {spec.confirm}
                            </button>
                            {lastError && (
                              <div data-testid="benefit-action-error" className="mt-2 space-y-2">
                                <p role="alert" className="text-xs leading-5 text-rose-700">
                                  {lastError.message}
                                </p>
                                <StopReasonList
                                  stops={workflowStopsFromError(lastError)}
                                  audience="staff"
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </ActionSheet>
                    </div>
                  )}
                </article>
              );
            })
          ) : (
            <p className="rounded-xl border border-violet-200 bg-white p-4 text-sm leading-6 text-violet-950">
              تظهر هنا الاقتراحات التي راجعها رئيس اللجنة وتنتظر الاعتماد. ظهورها لا يعني أن صرفًا
              سيحدث.
            </p>
          )}
        </div>
      )}
      {gate.isLoading && (
        <p
          role="status"
          data-testid="disbursement-gate-loading"
          className="mt-4 text-xs font-bold text-violet-800"
        >
          يجري التحقق من بوابة الصرف…
        </p>
      )}
      {gate.isError && (
        <div data-testid="disbursement-gate-error">
          <ErrorState
            message="تعذّر التحقق من بوابة الصرف؛ لا تفترض أنها مفتوحة."
            onRetry={() => gate.refetch?.()}
          />
        </div>
      )}
      {blockers.length > 0 && (
        <div
          data-testid="disbursement-gate"
          className="mt-4 rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700"
        >
          <b>بوابة الصرف مغلقة:</b>
          <ul className="mt-1 list-inside list-disc">
            {blockers.map(code => (
              <li key={code}>{GATE_BLOCKER_LABELS[code] ?? "مانع صرف مسجل في المنصة."}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
