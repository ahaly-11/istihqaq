import React, { useState } from "react";
import { CircleDollarSign, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import { DecisionCode } from "@/components/DecisionCode";
import { newIdempotencyKey } from "@/lib/support";
import { ActionSheet } from "@/components/workflow";
import { ErrorState, LoadingState } from "@/components/states";
import { hasPermission } from "@shared/permissions";
import {
  AMOUNT_NOTE_LABELS_AR,
  AMOUNT_OUT_OF_DOMAIN_LABELS_AR,
  APPROVAL_TIER_LABELS_AR,
  BENEFIT_PROPOSAL_STATUS_LABELS_AR,
  BENEFIT_RULE_TYPE_LABELS_AR,
  MINIMUM_PENDING_NOTE,
  RENT_CLASSIFICATION_LABELS_AR,
  RENT_SAVING_ROW_LABEL_AR,
} from "@shared/presentationLabels";
import type { BenefitApprovalTier } from "@shared/workflow/deliberation";

/** من يشاهد اللوحة (للإظهار فقط؛ الخادم يفحص الصلاحية وفصل الواجبات في كل إجراء). */
export type BenefitViewer = { id: number; roles?: readonly string[] | null } | null | undefined;
/** أطراف الطلب: صاحبه ومن أدخله بالنيابة، ولا يتعامل أيهما مع منفعته (القاعدة 1). */
export type BenefitApplicationParties = {
  applicantUserId: number;
  submittedByUserId?: number | null;
};
export const BENEFIT_PARTY_NOTE =
  "أنت طرف في هذا الطلب (صاحبه أو من أدخله بالنيابة عنه)، فلا تقترح منفعته ولا تراجعها ولا تعتمدها.";
export const isBenefitParty = (
  viewer: BenefitViewer,
  parties: BenefitApplicationParties | undefined
) =>
  Boolean(
    viewer &&
    parties &&
    (viewer.id === parties.applicantUserId || viewer.id === parties.submittedByUserId)
  );

/**
 * رسالة عند الاعتماد: يُختم على الاقتراح في نسخة لا تعلن حدًا أدنى للنفقة
 * فيحجبه T25 حتى الحسم أو إفراج الإدارة. النص نفسه الذي يرفض به الخادم (entryChecks.ts، pendingDecisionNotBlocking).
 */
export const MINIMUM_APPROVAL_BLOCK =
  "لا يُعتمد هذا المبلغ قبل حسم أقل مبلغ للنفقة في سجل القرارات أو إفراج الإدارة عنه";
/** نوع القاعدة من خريطة 2.11 للأنواع السبعة (لا نص حرفي ثلاثي)، والقيمة المجهولة «نوع غير معروف» كما في المقارنة. */
export const benefitRuleTypeLabel = (value: string | null | undefined) =>
  value && Object.prototype.hasOwnProperty.call(BENEFIT_RULE_TYPE_LABELS_AR, value)
    ? BENEFIT_RULE_TYPE_LABELS_AR[value as keyof typeof BENEFIT_RULE_TYPE_LABELS_AR]
    : "نوع غير معروف";
type Money = string | number | null | undefined;
/** حالة رمز سجل القرارات كما يعيدها الخادم (decisionCodeStatus): يحجب، أو أفرجت عنه الإدارة بلا حسم، أو حُسم. */
export type DecisionCodeStatus = "blocking" | "released" | "resolved";
/** صف اقتراح كما يعيده getForApplication بعد 0018؛ أعمدة 0018 اختيارية لأن إسقاط اللجنة يحجب بعضها. */
export type BenefitProposalView = {
  id: number;
  status: keyof typeof BENEFIT_PROPOSAL_STATUS_LABELS_AR;
  rationale?: string | null;
  createdByUserId?: number;
  reviewedByUserId?: number | null;
  proposedAmount?: Money;
  cappedAmount?: Money;
  calculatedAmount?: Money;
  requestedAmount?: Money;
  provenAmount?: Money;
  policyCapAmount?: Money;
  tableAmount?: Money;
  approvalTier?: BenefitApprovalTier | null;
  pendingDecisionCode?: string | null;
  proposalHash?: string | null;
  returnReason?: string | null;
  invalidatedReason?: string | null;
  /**
   * كل رموز الحجب المختومة على الاقتراح بحالتها الحية في السجل. حين يرسلها الخادم فهي المرجع الوحيد للقفل: «اعتماد»
   * مقفل إذا وفقط إذا كان فيها رمز blocking، لا لوجود رمز. وغيابها (خادم أقدم) يعيد القراءة إلى pendingDecisionCode وعلمه.
   */
  decisionCodes?: ReadonlyArray<{ code: string; status: DecisionCodeStatus }> | null;
  /** شروط الصرف المحفوظة مع الاقتراح؛ لا تصل إلى اللجنة (قائمة السماح). */
  disbursementConditions?: readonly string[] | null;
  /**
   * هل رمز القرار المخزّن ما زال مفتوحًا في سجل القرارات الآن (decisionCodeOpen في الخادم). getForApplication لا يرسله بعد.
   * غيابه «لم يُتحقق» ويُعامَل مفتوحًا (كما يعامل decisionCodeOpen البند الغائب): يبقى «اعتماد» معطّلًا،
   * ولا يُفتح إلا حين يرسل الخادم false صراحة بعد حسم البند.
   */
  pendingDecisionOpen?: boolean | null;
  /** حالة الرمز الحية من الخادم (decisionCodeStatus): blocking أو released (أفرجت عنه الإدارة ولم يُحسم) أو resolved. تتقدم على pendingDecisionOpen. */
  pendingDecisionStatus?: "blocking" | "released" | "resolved" | null;
};

/**
 * حالة رمز القرار على الاقتراح: open (الخادم يقول إنه يحجب الآن)، released (غير محسوم، أفرجت عنه الإدارة مسارًا بشريًا)
 * resolved (الخادم يقول إنه حُسم بعد الاقتراح)، unverified (رمز مخزّن بلا علم حي؛ يُعامَل مفتوحًا)، أو null بلا رمز.
 * يُقفل «اعتماد» في open وunverified معًا.
 */
export type DecisionCodeState = {
  code: string;
  state: "open" | "released" | "resolved" | "unverified";
} | null;
export const decisionCodeState = (
  proposal:
    | Pick<
        BenefitProposalView,
        "pendingDecisionCode" | "pendingDecisionOpen" | "pendingDecisionStatus"
      >
    | undefined
): DecisionCodeState => {
  const code = proposal?.pendingDecisionCode;
  if (!code) return null;
  const status = proposal.pendingDecisionStatus;
  if (status) return { code, state: status === "blocking" ? "open" : status };
  return {
    code,
    state:
      proposal.pendingDecisionOpen === true
        ? "open"
        : proposal.pendingDecisionOpen === false
          ? "resolved"
          : "unverified",
  };
};
/** كل رموز الاقتراح بحالاتها: من decisionCodes إن أرسلها الخادم، وإلا الرمز الأول وعلمه القديم. */
export const proposalCodeStates = (
  proposal:
    | Pick<
        BenefitProposalView,
        "pendingDecisionCode" | "pendingDecisionOpen" | "pendingDecisionStatus" | "decisionCodes"
      >
    | undefined
): Array<NonNullable<DecisionCodeState>> => {
  if (Array.isArray(proposal?.decisionCodes))
    return proposal.decisionCodes.map(item => ({
      code: item.code,
      state: item.status === "blocking" ? "open" : item.status,
    }));
  const legacy = decisionCodeState(proposal);
  return legacy ? [legacy] : [];
};
/**
 * رمز القرار الذي يقفل «اعتماد» الآن، أو null. مع decisionCodes: أول رمز حالته blocking من الخادم وحده.
 * وبدون decisionCodes (خادم أقدم): الأصل الآمن أن الرمز المخزّن يقفل ما لم يؤكد الخادم حسمه أو الإفراج عنه.
 */
export const blockingDecisionCode = (
  proposal:
    | Pick<
        BenefitProposalView,
        "pendingDecisionCode" | "pendingDecisionOpen" | "pendingDecisionStatus" | "decisionCodes"
      >
    | undefined
) =>
  proposalCodeStates(proposal).find(state => state.state === "open" || state.state === "unverified")
    ?.code ?? null;
const CODE_STATUS_TEXT: Record<"open" | "released" | "resolved", string> = {
  open: "يحجب الاعتماد حتى يُحسم أو تفرج عنه الإدارة.",
  released: "غير محسوم؛ أفرجت عنه الإدارة مسارًا بشريًا، فلا يمنع اعتماد المبلغ المعروض.",
  resolved: "حُسم في سجل القرارات، فلا يمنع الاعتماد.",
};
/** كل رمز من decisionCodes بحالته الثلاثية. وملاحظة تبقى بعد الإفراج. */
function DecisionCodeList({
  proposalId,
  codes,
}: {
  proposalId: number;
  codes: ReadonlyArray<{ code: string; status: DecisionCodeStatus }>;
}) {
  if (!codes.length) return null;
  return (
    <ul
      data-testid={`benefit-decision-codes-${proposalId}`}
      aria-label="بنود سجل القرارات المختومة على الاقتراح"
      className="mt-2 grid gap-1.5"
    >
      {codes.map(({ code, status }) => {
        const state = status === "blocking" ? "open" : status;
        const tone =
          state === "open"
            ? "border-amber-200 bg-amber-50 text-amber-950"
            : state === "released"
              ? "border-sky-200 bg-sky-50 text-sky-950"
              : "border-slate-200 bg-slate-50 text-slate-700";
        return (
          <li key={code} className={`rounded-lg border p-2 text-xs leading-5 ${tone}`}>
            <DecisionCode code={code} />
            <span className={state === "open" ? "font-bold" : ""}>{CODE_STATUS_TEXT[state]}</span>
            {state === "open" && code === "nafaqa-minimum-amount" && (
              <span className="mt-1 block font-bold">{MINIMUM_APPROVAL_BLOCK}.</span>
            )}
            {state === "released" && code === "nafaqa-minimum-amount" && (
              <span data-testid="benefit-minimum-note" className="mt-1 block font-bold">
                {MINIMUM_PENDING_NOTE}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
/** ملاحظة nafaqa-minimum-amount الظاهرة: تبقى بعد الإفراج أيضًا، فnafaqa-minimum-amount يبقى بانتظار التأكيد لا محسومًا. */
export { MINIMUM_PENDING_NOTE } from "@shared/presentationLabels";
const affectedPart = (code: string) =>
  code === "nafaqa-minimum-amount"
    ? `: ${MINIMUM_APPROVAL_BLOCK}.`
    : ": الجزء المتأثر محجوب حتى يُحسم البند في سجل القرارات.";

/** مبلغ بأرقام لاتينية ثابتة الاتجاه (لا تنعكس في RTL)، أو «—» لغيابه. */
export function MoneyText({ value }: { value: Money }) {
  const number = value === null || value === undefined || value === "" ? NaN : Number(value);
  if (!Number.isFinite(number)) return <span className="text-slate-400">—</span>;
  return (
    <span dir="ltr" className="tabular-nums">
      {number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  );
}

/** المطلوب والمثبت والمقترح والسقف والناتج الجدولي ومستوى الاعتماد وعلم القرار المطلوب. شبكة عمودين حتى على 360px. */
export function BenefitAmountSummary({
  proposal,
  ruleCap,
}: {
  proposal: BenefitProposalView;
  ruleCap?: Money;
}) {
  const rows: Array<[string, React.ReactNode]> = [
    ["المطلوب", <MoneyText value={proposal.requestedAmount} />],
    ["المثبت", <MoneyText value={proposal.provenAmount} />],
    [
      "المقترح",
      <MoneyText
        value={proposal.proposedAmount ?? proposal.cappedAmount ?? proposal.calculatedAmount}
      />,
    ],
    ["السقف", <MoneyText value={proposal.policyCapAmount ?? ruleCap} />],
    ["الناتج الجدولي", <MoneyText value={proposal.tableAmount} />],
    [
      "مستوى الاعتماد",
      proposal.approvalTier ? (
        APPROVAL_TIER_LABELS_AR[proposal.approvalTier]
      ) : (
        <span className="text-slate-400">—</span>
      ),
    ],
  ];
  const conditions = Array.isArray(proposal.disbursementConditions)
    ? proposal.disbursementConditions
    : [];
  return (
    <div data-testid={`benefit-amounts-${proposal.id}`} className="mt-2">
      {/* مستوى الاقتراح من المبلغ المقترح (approvalTier من الخادم)، لا من المبلغ الجدولي. */}
      {proposal.approvalTier === "higher" && (
        <p className="mb-2">
          <span
            data-testid={`benefit-tier-badge-${proposal.id}`}
            className="inline-block rounded-full border border-violet-300 bg-violet-50 px-3 py-1 text-xs font-black text-violet-900"
          >
            {APPROVAL_TIER_LABELS_AR.higher}
          </span>
        </p>
      )}
      <dl className="grid grid-cols-2 gap-1.5 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">{label}</dt>
            <dd className="mt-0.5 break-words font-black text-slate-950">{value}</dd>
          </div>
        ))}
      </dl>
      {conditions.length > 0 && (
        <div
          data-testid={`benefit-conditions-${proposal.id}`}
          className="mt-2 rounded-lg border border-slate-200 bg-white p-2 text-xs leading-5"
        >
          <p className="font-black text-slate-700">شروط الصرف</p>
          <ol className="mt-1 list-decimal space-y-0.5 pr-5">
            {conditions.map((condition, index) => (
              <li key={index} className="break-words">
                <bdi>{condition}</bdi>
              </li>
            ))}
          </ol>
        </div>
      )}
      {Array.isArray(proposal.decisionCodes) ? (
        <DecisionCodeList proposalId={proposal.id} codes={proposal.decisionCodes} />
      ) : (
        (() => {
          const flag = decisionCodeState(proposal);
          if (!flag) return null;
          if (flag.state === "open")
            return (
              <p
                data-testid="benefit-decision-flag"
                className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
              >
                قرار مطلوب <DecisionCode code={flag.code} />
                {affectedPart(flag.code)}
              </p>
            );
          // الإفراج مسار دراسة بشرية اعتمدته الإدارة، لا حسم؛ فلا يُعرض «حُسم».
          if (flag.state === "released")
            return (
              <div
                data-testid="benefit-decision-released"
                className="mt-2 rounded-lg border border-sky-200 bg-sky-50 p-2 text-xs leading-5 text-sky-950"
              >
                <p>
                  البند <DecisionCode code={flag.code} /> غير محسوم؛ أفرجت عنه الإدارة مسارًا بشريًا،
                  فلا يمنع اعتماد المبلغ المعروض.
                </p>
                {flag.code === "nafaqa-minimum-amount" && (
                  <p data-testid="benefit-minimum-note" className="mt-1 font-bold">
                    {MINIMUM_PENDING_NOTE}
                  </p>
                )}
              </div>
            );
          if (flag.state === "resolved")
            return (
              <p
                data-testid="benefit-decision-resolved"
                className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs leading-5 text-slate-700"
              >
                حُسم البند <DecisionCode code={flag.code} /> في سجل القرارات بعد تقديم الاقتراح، فلا
                يمنع اعتماده.
              </p>
            );
          return (
            <p
              data-testid="benefit-decision-unverified"
              className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
            >
              كان البند <DecisionCode code={flag.code} /> مفتوحًا عند تقديم الاقتراح
              {affectedPart(flag.code)} لم يصل من الخادم ما يؤكد حسمه، فيبقى «اعتماد» معطّلًا حتى يؤكد
              الخادم حسمه في سجل القرارات. تبقى الإعادة والرفض متاحين.
            </p>
          );
        })()
      )}
    </div>
  );
}

type AmountNote = { code: string; blocking?: boolean };
/** مخرج المبلغ الجدولي من تقييم حزمة القرار الساري كما يعيده getForApplication: للعرض وحده، والملزم مستوى الاقتراح. */
export type AmountOutputView = {
  tableAmount: Money;
  approvalTier: BenefitApprovalTier | null;
  outOfDomain: string | null;
  estimateAmount?: Money;
  minimumAmount?: Money;
  belowMinimum?: boolean;
  notes: readonly AmountNote[];
};
/** مخرج تصنيف الإيجار (الاحتياج والوفر). */
export type ClassificationView = {
  value: string | null;
  needAmount: Money;
  savingAmount: Money;
  outOfDomain?: string | null;
};
const hasLabel = <T extends string>(
  labels: Readonly<Record<T, string>>,
  value: string | null | undefined
): value is T => typeof value === "string" && Object.hasOwn(labels, value);
const outOfDomainLabel = (value: string) =>
  hasLabel(AMOUNT_OUT_OF_DOMAIN_LABELS_AR, value)
    ? AMOUNT_OUT_OF_DOMAIN_LABELS_AR[value]
    : AMOUNT_OUT_OF_DOMAIN_LABELS_AR.undefined_in_version;
const noteLabel = (code: string) =>
  hasLabel(AMOUNT_NOTE_LABELS_AR, code) ? AMOUNT_NOTE_LABELS_AR[code] : "ملاحظة مسجلة على المبلغ.";

/**
 * المبلغ من جداول النسخة: المبلغ الجدولي ومستواه (للعرض)، و«خارج المجال» بتسميته، والتقديري موسومًا، والملاحظات
 * من AMOUNT_NOTE_LABELS_AR (على كل نفقة جدولية ولو بعد الإفراج)، وتصنيف الإيجار بالاحتياج والوفر.
 */
export function TableAmountSection({
  amount,
  classification,
}: {
  amount: AmountOutputView | null | undefined;
  classification: ClassificationView | null | undefined;
}) {
  if (!amount && !classification) return null;
  const row =
    "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-indigo-50 py-1.5 last:border-0";
  return (
    <div className="rounded-xl border border-indigo-200 bg-white p-4 text-sm">
      {amount && (
        <div data-testid="benefit-table-amount">
          <h3 className="font-black text-indigo-950">المبلغ من جدول النسخة</h3>
          <dl className="mt-1">
            <div className={row}>
              <dt className="font-bold">المبلغ الجدولي</dt>
              <dd>
                <MoneyText value={amount.tableAmount} />
              </dd>
            </div>
            {amount.minimumAmount != null && (
              <div className={row}>
                <dt className="font-bold">أقل مبلغ للنفقة</dt>
                <dd data-testid="benefit-minimum-amount">
                  <MoneyText value={amount.minimumAmount} />
                </dd>
              </div>
            )}
            {amount.approvalTier && (
              <div className={row}>
                <dt className="font-bold">مستوى المبلغ الجدولي</dt>
                <dd>{APPROVAL_TIER_LABELS_AR[amount.approvalTier]}</dd>
              </div>
            )}
            {amount.outOfDomain && (
              <div className={row}>
                <dt className="font-bold">خارج الجدول</dt>
                <dd>{outOfDomainLabel(amount.outOfDomain)}</dd>
              </div>
            )}
            {amount.estimateAmount != null && (
              <div className={row}>
                <dt className="font-bold">{AMOUNT_OUT_OF_DOMAIN_LABELS_AR.estimate_unapproved}</dt>
                <dd data-testid="benefit-estimate">
                  <MoneyText value={amount.estimateAmount} />
                </dd>
              </div>
            )}
          </dl>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            الملزم عند الاعتماد مستوى المبلغ المقترح في كل اقتراح، لا مستوى المبلغ الجدولي.
          </p>
          {amount.notes.length > 0 && (
            <ul aria-label="ملاحظات المبلغ" className="mt-2 grid gap-1.5">
              {amount.notes.map(note => (
                <li
                  key={note.code}
                  className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                >
                  {noteLabel(note.code)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {classification && (
        <div
          data-testid="benefit-classification"
          className={amount ? "mt-3 border-t border-indigo-100 pt-3" : ""}
        >
          <h3 className="font-black text-indigo-950">تصنيف الإيجار من جدول النسخة</h3>
          <dl className="mt-1">
            <div className={row}>
              <dt className="font-bold">التصنيف</dt>
              <dd>
                {hasLabel(RENT_CLASSIFICATION_LABELS_AR, classification.value)
                  ? RENT_CLASSIFICATION_LABELS_AR[classification.value]
                  : "غير محدد"}
              </dd>
            </div>
            <div className={row}>
              <dt className="font-bold">الاحتياج</dt>
              <dd>
                <MoneyText value={classification.needAmount} />
              </dd>
            </div>
            <div className={row}>
              <dt className="font-bold">{RENT_SAVING_ROW_LABEL_AR}</dt>
              <dd>
                <MoneyText value={classification.savingAmount} />
              </dd>
            </div>
            {classification.outOfDomain && (
              <div className={row}>
                <dt className="font-bold">خارج الجدول</dt>
                <dd>{outOfDomainLabel(classification.outOfDomain)}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}

/** حتى خمسة شروط صرف، كل شرط 5..500 حرف (مدخل benefits.propose). */
export const MAX_DISBURSEMENT_CONDITIONS = 5;
const conditionIssue = (text: string) => {
  const length = text.trim().length;
  return length === 0
    ? null
    : length < 5
      ? "شرط الصرف 5 أحرف على الأقل."
      : length > 500
        ? "شرط الصرف 500 حرف على الأكثر."
        : null;
};

type ApiError = { message: string } | null;
type Mutation<I> = {
  useMutation: (options?: { onSuccess?: () => unknown }) => {
    mutate: (input: I) => void;
    isPending: boolean;
    error: ApiError;
  };
};
/**
 * كتّاب المنفعة: كل إجراء كاتب يأخذ idempotencyKey. تُكتب في benefits.ts.
 * النوع من العقد، ويُسنَد إليه الموجّه المستنتج بلا تحويل قسري، فأي اختلاف في المدخل أو المخرج يكسر tsc.
 */
type BenefitWriters = {
  propose: Mutation<{
    applicationId: number;
    proposedAmount?: number;
    rationale: string;
    disbursementConditions?: string[];
    idempotencyKey: string;
  }>;
  reviewProposal: Mutation<{
    proposalId: number;
    status: "approved" | "rejected";
    note: string;
    idempotencyKey: string;
  }>;
};
const benefitWriters = (): BenefitWriters => trpc.benefits;

export function BenefitProposalPanel({
  applicationId,
  policyVersionId,
  onUpdated,
  viewer,
  parties,
}: {
  applicationId: number;
  policyVersionId: number | null;
  onUpdated: () => void;
  viewer?: BenefitViewer;
  parties?: BenefitApplicationParties;
}) {
  const data = trpc.benefits.getForApplication.useQuery({ applicationId });
  const [rationale, setRationale] = useState("");
  const [proposedAmount, setProposedAmount] = useState("");
  const [conditions, setConditions] = useState<string[]>([]);
  const [conditionDraft, setConditionDraft] = useState("");
  const [reviewFor, setReviewFor] = useState<number | null>(null);
  // مفتاح لكل نموذج كاتب: يبقى عند إعادة المحاولة ويتجدد بعد النجاح، فالضغطة المزدوجة على الجوال لا تكرر الاقتراح ولا المراجعة.
  const [keys, setKeys] = useState(() => ({
    propose: newIdempotencyKey(),
    review: newIdempotencyKey(),
  }));
  const done = (form: keyof typeof keys) => () => {
    setKeys(previous => ({ ...previous, [form]: newIdempotencyKey() }));
    data.refetch();
    onUpdated();
  };
  const writers = benefitWriters();
  const proposed = done("propose");
  const propose = writers.propose.useMutation({
    onSuccess: () => {
      setConditions([]);
      setConditionDraft("");
      proposed();
    },
  });
  const review = writers.reviewProposal.useMutation({
    onSuccess: () => {
      setReviewFor(null);
      done("review")();
    },
  });
  const rule = data.data?.rule;
  const proposals = (data.data?.proposals ?? []) as BenefitProposalView[];
  const isEligible =
    data.data?.applicationState === "approved" &&
    ["approved", "exception_approved"].includes(data.data?.decisionResult ?? "");
  const hasActiveProposal = proposals.some(
    proposal => proposal.status === "proposed" || proposal.status === "approved"
  );
  const inputClass =
    "mt-2 h-11 w-full rounded-lg border border-indigo-200 bg-white px-3 text-sm outline-none focus:border-indigo-600";
  const cap = rule?.capAmount == null ? null : Number(rule.capAmount);
  // فاصل الآلاف كما يُعرض المبلغ (1,250.00 أو ١٬٢٥٠٫٠٠)، والفاصلة الملتبسة برسالتها.
  const parsedAmount = parseAmountInput(proposedAmount);
  const enteredAmount = parsedAmount.value;
  const amountIssue =
    parsedAmount.error === "ambiguous"
      ? AMOUNT_AMBIGUOUS_MESSAGE
      : parsedAmount.error
        ? "أدخل مبلغًا رقميًا غير سالب."
        : enteredAmount === undefined
          ? null
          : cap !== null && enteredAmount > cap
            ? `المبلغ يتجاوز سقف المنفعة (${cap.toFixed(2)}). لا يمكن تجاوز السقف بأي سبب؛ لا يتغير إلا بنسخة سياسة جديدة معتمدة.`
            : null;
  const actionError = propose.error?.message ?? review.error?.message;
  const isParty = isBenefitParty(viewer, parties);
  const canPropose = hasPermission(viewer, "benefit.propose") && !isParty;
  const canReview = hasPermission(viewer, "benefit.review") && !isParty;
  const readOnly =
    !hasPermission(viewer, "benefit.propose") && !hasPermission(viewer, "benefit.review");
  const noteClass =
    "rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900";
  const draftIssue = conditionIssue(conditionDraft);
  const canAddCondition =
    conditionDraft.trim().length > 0 &&
    !draftIssue &&
    conditions.length < MAX_DISBURSEMENT_CONDITIONS;
  const addCondition = () => {
    if (!canAddCondition) return;
    setConditions(previous => [...previous, conditionDraft.trim()]);
    setConditionDraft("");
  };
  const conditionHintId = `benefit-condition-hint-${applicationId}`;
  const conditionErrorId = `benefit-condition-error-${applicationId}`;
  // شرط مكتوب لم يُضف لا يُسقط بصمت؛ يُمنع الحفظ حتى يُضاف أو يُمسح.
  const pendingCondition = conditionDraft.trim().length > 0;
  const pendingConditionId = `benefit-condition-pending-${applicationId}`;
  const amountOutput =
    (data.data as { amountOutput?: AmountOutputView | null } | undefined)?.amountOutput ?? null;
  const classification =
    (data.data as { classification?: ClassificationView | null } | undefined)?.classification ??
    null;
  // تنبيه لا منع (لا يُشترط قرار البنود قبل T23): بنود قائمة لم يُقرَّر فيها في جولة القرار الساري.
  const itemsStatus =
    (data.data as { itemsStatus?: { total: number; undecided: number } | null } | undefined)
      ?.itemsStatus ?? null;
  const itemsUndecided = itemsStatus && itemsStatus.undecided > 0 ? itemsStatus : null;
  const reviewAs = (proposalId: number, status: "approved" | "rejected") =>
    review.mutate({
      proposalId,
      status,
      note:
        status === "approved"
          ? "اعتمد اقتراح المنفعة للمراجعة الداخلية فقط دون صرف."
          : "رفض اقتراح المنفعة للمراجعة الداخلية فقط دون صرف.",
      idempotencyKey: keys.review,
    });

  const shell = (children: React.ReactNode) => (
    <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 sm:p-6">
      <div className="flex items-center gap-2">
        <CircleDollarSign className="h-5 w-5 shrink-0 text-indigo-800" />
        <h2 className="font-black text-indigo-950">اقتراح منفعة داخلي بعد قرار الأهلية</h2>
      </div>
      {children}
    </section>
  );
  if (data.isLoading) return shell(<LoadingState label="جارٍ تحميل اقتراح المنفعة" />);
  if (data.isError)
    return shell(
      <ErrorState
        message="تعذّر تحميل اقتراح المنفعة. حاول مرة أخرى."
        onRetry={() => data.refetch()}
      />
    );

  return (
    <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 sm:p-6">
      <div className="flex items-center gap-2">
        <CircleDollarSign className="h-5 w-5 shrink-0 text-indigo-800" />
        <h2 className="font-black text-indigo-950">اقتراح منفعة داخلي بعد قرار الأهلية</h2>
      </div>
      <p className="mt-2 text-xs leading-5 text-indigo-950">
        <b>استخدم هذا القسم فقط بعد اعتماد الأهلية.</b>
      </p>
      <details className="mt-1">
        <summary className="min-h-11 cursor-pointer py-2 text-xs font-black text-indigo-900">
          كيف يعمل هذا القسم؟
        </summary>
        <p className="mt-2 text-xs leading-5 text-indigo-950">
          «نوع القاعدة» يشرح كيف يحسب الاقتراح، و«السقف» يحد أعلى قيمة يمكن اقتراحها لكل أنواع
          المنفعة ولا يُتجاوز. عند حفظ اقتراح يتغير سجل الاقتراح للمراجعة فقط؛ لا تنشئ المنصة دفعة أو
          تحويلًا أو أمر صرف أو بيانات حساب، ولا تغير قرار الأهلية. لا يراجع صاحب الاقتراح اقتراحه،
          ولا يتعامل صاحب الطلب مع منفعته.
        </p>
        <p className="mt-2 text-xs leading-5 text-indigo-900">
          <b>من يفعل ماذا؟</b> يقترح الباحث، ويراجع رئيس اللجنة، ثم يعتمده صاحب اعتماد (واثنان
          مختلفان إن كان الاعتماد المزدوج مفعّلًا في قاعدة المنفعة) أو يعيده أو يرفضه بسبب مكتوب؛ ولا
          يجمع شخص واحد خطوتين على الاقتراح نفسه. وإعادة فتح القرار تبطل الاقتراح القائم، فيلزم
          اقتراح جديد بعد القرار البديل.
        </p>
      </details>
      {isParty && (
        <p data-testid="benefit-party-note" className={`mt-3 ${noteClass}`}>
          {BENEFIT_PARTY_NOTE}
        </p>
      )}
      {readOnly && !isParty && (
        <p
          role="status"
          className="mt-3 rounded-xl border border-indigo-200 bg-white p-3 text-xs font-bold leading-5 text-indigo-900"
        >
          عرض للاطلاع فقط: دورك لا يملك اقتراح المنفعة ولا مراجعتها.
        </p>
      )}
      {policyVersionId && (amountOutput || classification) ? (
        <div className="mt-4">
          <TableAmountSection amount={amountOutput} classification={classification} />
        </div>
      ) : null}
      {!policyVersionId ? (
        <p className="mt-3 text-sm text-indigo-900">لا توجد نسخة سياسة مثبتة لهذا الطلب.</p>
      ) : !rule ? (
        <div className="mt-4 rounded-xl border border-indigo-200 bg-white p-4">
          <h3 className="text-sm font-black text-indigo-950">
            لا توجد قاعدة منفعة لنسخة السياسة المثبتة على هذا الطلب
          </h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            لا تُعدّل قاعدة المنفعة أو سقفها في نسخة منشورة؛ فالطلبات المثبتة عليها تُفسَّر بها. حدّد
            قاعدة المنفعة والسقف في نسخة مسودة جديدة من المعيار من لوحة الإدارة ثم انشرها.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="rounded-xl border border-indigo-200 bg-white p-4 text-sm">
            <p>
              <b>نوع القاعدة:</b> {benefitRuleTypeLabel(rule.benefitType)}
            </p>
            <p className="mt-1">
              <b>السقف:</b>{" "}
              {rule.capAmount == null ? "لا يوجد" : <MoneyText value={rule.capAmount} />}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {rule.recipientGuidance ?? "لا توجد ملاحظة إضافية."}
            </p>
          </div>
          {!canPropose ? null : !isEligible ? (
            <p className="rounded-xl border border-indigo-200 bg-white p-3 text-sm text-indigo-900">
              لا يظهر زر الاقتراح إلا بعد قرار أهلية معتمد.
            </p>
          ) : hasActiveProposal ? (
            <p className="rounded-xl border border-indigo-200 bg-white p-3 text-sm text-indigo-900">
              يوجد اقتراح منفعة نشط لهذا الطلب. لا يُنشأ اقتراح آخر إلا بعد رفضه أو إعادته للمقترح أو
              إبطاله بإعادة فتح القرار.
            </p>
          ) : (
            <div className="rounded-xl border border-indigo-200 bg-white p-4">
              {itemsUndecided && (
                <p
                  data-testid="benefit-items-undecided"
                  role="status"
                  className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                >
                  لم يُقرَّر بعد في جولة القرار الساري{" "}
                  <bdi dir="ltr" className="tabular-nums">
                    {itemsUndecided.undecided}
                  </bdi>{" "}
                  من{" "}
                  <bdi dir="ltr" className="tabular-nums">
                    {itemsUndecided.total}
                  </bdi>{" "}
                  بنود. المعروض للاقتراح من البنود المقررة وحدها، أو مما صوّتت عليه اللجنة إن لم يُقرَّر
                  بند؛ فراجع قرار البنود مع رئيس الجولة قبل الاقتراح.
                </p>
              )}
              <p className="text-xs leading-5 text-slate-600">
                يمكن إدخال مبلغ لا يتجاوز السقف ولا ما قررته اللجنة. اتركه فارغًا لتستخدم المنصة
                الناتج بعد تطبيق السقف. لا يمكن تجاوز السقف بأي سبب أو استثناء نصي؛ لا يتغير إلا
                بنسخة سياسة جديدة معتمدة.
              </p>
              <input
                value={proposedAmount}
                onChange={event => setProposedAmount(event.target.value)}
                inputMode="decimal"
                dir="ltr"
                className={inputClass}
                placeholder="مبلغ مقترح اختياري"
                aria-label="مبلغ مقترح اختياري"
              />
              {amountIssue && (
                <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">
                  {amountIssue}
                </p>
              )}
              <textarea
                value={rationale}
                onChange={event => setRationale(event.target.value)}
                aria-label="مبرر الاقتراح"
                className="mt-2 min-h-20 w-full rounded-lg border border-indigo-200 p-3 text-sm"
                placeholder="مبرر الاقتراح (10 أحرف على الأقل)"
              />
              <fieldset className="mt-3 rounded-lg border border-indigo-100 p-3">
                <legend className="px-1 text-xs font-black text-indigo-950">
                  شروط الصرف (اختيارية، حتى{" "}
                  <span dir="ltr" className="tabular-nums">
                    {MAX_DISBURSEMENT_CONDITIONS}
                  </span>
                  )
                </legend>
                <p id={conditionHintId} className="text-xs leading-5 text-slate-600">
                  مثل مساهمة خارجية موثقة أو خطة تنفيذ معتمدة. تُحفظ مع الاقتراح وتدخل بصمته، وهي
                  للعلم: لا توقف المنصة شيئًا بسببها.
                </p>
                {conditions.length > 0 && (
                  <ol data-testid="benefit-condition-drafts" className="mt-2 grid gap-1.5">
                    {conditions.map((condition, index) => (
                      <li
                        key={`${index}-${condition}`}
                        className="flex items-start justify-between gap-2 rounded-lg bg-indigo-50 p-2 text-xs leading-5"
                      >
                        <bdi className="min-w-0 break-words">{condition}</bdi>
                        <button
                          type="button"
                          onClick={() =>
                            setConditions(previous => previous.filter((_, item) => item !== index))
                          }
                          className="min-h-11 shrink-0 rounded-lg border border-rose-200 bg-white px-2 text-xs font-black text-rose-800"
                        >
                          احذف الشرط
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <label
                  htmlFor={`benefit-condition-${applicationId}`}
                  className="mt-2 block text-xs font-bold text-slate-700"
                >
                  شرط صرف جديد
                </label>
                <textarea
                  id={`benefit-condition-${applicationId}`}
                  value={conditionDraft}
                  maxLength={500}
                  onChange={event => setConditionDraft(event.target.value)}
                  disabled={conditions.length >= MAX_DISBURSEMENT_CONDITIONS}
                  aria-invalid={Boolean(draftIssue)}
                  aria-describedby={draftIssue ? conditionErrorId : conditionHintId}
                  className="mt-1 min-h-16 w-full rounded-lg border border-indigo-200 p-3 text-sm"
                />
                {draftIssue && (
                  <p id={conditionErrorId} className="mt-1 text-xs font-bold text-rose-700">
                    {draftIssue}
                  </p>
                )}
                <button
                  type="button"
                  onClick={addCondition}
                  disabled={!canAddCondition}
                  className="mt-2 min-h-11 w-full rounded-lg border border-indigo-300 bg-white px-3 text-xs font-black text-indigo-900 disabled:opacity-50"
                >
                  أضف الشرط
                </button>
              </fieldset>
              {pendingCondition && (
                <p
                  id={pendingConditionId}
                  role="status"
                  className="mt-2 text-xs font-bold leading-5 text-amber-800"
                >
                  أضف الشرط المكتوب أو امسحه قبل الحفظ.
                </p>
              )}
              <button
                type="button"
                onClick={() =>
                  propose.mutate({
                    applicationId,
                    proposedAmount: enteredAmount,
                    rationale,
                    ...(conditions.length ? { disbursementConditions: conditions } : {}),
                    idempotencyKey: keys.propose,
                  })
                }
                disabled={
                  propose.isPending ||
                  rationale.trim().length < 10 ||
                  amountIssue !== null ||
                  pendingCondition
                }
                aria-describedby={pendingCondition ? pendingConditionId : undefined}
                className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-800 py-3 text-sm font-black text-white disabled:opacity-50"
              >
                {propose.isPending && <Loader2 className="h-4 w-4 animate-spin" />}حفظ اقتراح
                المنفعة فقط
              </button>
            </div>
          )}
          {actionError && reviewFor === null && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-700"
            >
              {actionError}
            </p>
          )}
          <div className="space-y-2">
            {proposals.map(proposal => (
              <div
                key={proposal.id}
                className="rounded-xl border border-indigo-100 bg-white p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b>{BENEFIT_PROPOSAL_STATUS_LABELS_AR[proposal.status] ?? "حالة مسجلة"}</b>
                  <span className="text-xs text-slate-500">
                    اقتراح{" "}
                    <span dir="ltr" className="tabular-nums">
                      #{proposal.id}
                    </span>
                  </span>
                </div>
                {proposal.rationale && (
                  <p className="mt-1 text-xs leading-5 text-slate-600">{proposal.rationale}</p>
                )}
                {proposal.status === "returned" && proposal.returnReason && (
                  <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs leading-5 text-amber-950">
                    <b>سبب الإعادة:</b> {proposal.returnReason}
                  </p>
                )}
                {proposal.status === "invalidated" && (
                  <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs leading-5 text-slate-700">
                    أُبطل هذا الاقتراح وما سُجّل عليه من اعتمادات بإعادة فتح القرار؛ لا يُبنى عليه صرف.
                  </p>
                )}
                <BenefitAmountSummary proposal={proposal} ruleCap={rule.capAmount} />
                {proposal.status === "proposed" &&
                  canReview &&
                  viewer?.id === proposal.createdByUserId && (
                    <p data-testid="benefit-self-review-note" className={`mt-3 ${noteClass}`}>
                      أنت مقترح هذه المنفعة؛ لا يراجع صاحب الاقتراح اقتراحه، فيراجعه رئيس لجنة آخر.
                    </p>
                  )}
                {proposal.status === "proposed" &&
                  canReview &&
                  viewer?.id !== proposal.createdByUserId && (
                    <button
                      type="button"
                      onClick={() => setReviewFor(proposal.id)}
                      disabled={review.isPending}
                      className="mt-3 min-h-11 w-full rounded-lg bg-indigo-800 px-3 text-sm font-black text-white disabled:opacity-50"
                    >
                      راجع الاقتراح
                    </button>
                  )}
              </div>
            ))}
          </div>
        </div>
      )}
      <ActionSheet
        open={reviewFor !== null}
        onOpenChange={next => {
          if (!next) setReviewFor(null);
        }}
        title="مراجعة اقتراح المنفعة"
        description={reviewFor === null ? undefined : `اقتراح رقم ${reviewFor}`}
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => reviewFor !== null && reviewAs(reviewFor, "approved")}
            disabled={review.isPending}
            className="min-h-11 rounded-lg bg-indigo-800 py-2 text-xs font-black text-white disabled:opacity-50"
          >
            اعتماد الاقتراح
          </button>
          <button
            type="button"
            onClick={() => reviewFor !== null && reviewAs(reviewFor, "rejected")}
            disabled={review.isPending}
            className="min-h-11 rounded-lg border border-indigo-300 py-2 text-xs font-black text-indigo-900 disabled:opacity-50"
          >
            رفض الاقتراح
          </button>
        </div>
        {review.error && (
          <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">
            {review.error.message}
          </p>
        )}
      </ActionSheet>
    </section>
  );
}
