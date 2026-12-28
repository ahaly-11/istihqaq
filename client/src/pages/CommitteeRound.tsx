import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Gavel,
  Loader2,
  Minus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  TriangleAlert,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { Link, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { ActionBar, ActionBarSpacer, ActionSheet, StopReasonList } from "@/components/workflow";
import { ErrorState, LoadingState } from "@/components/states";
import { homePathFor } from "@/const";
import { useOrganizationTerms } from "@/hooks/useOrganization";
import { trpc } from "@/lib/trpc";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import {
  caseworkStatusLabel,
  newIdempotencyKey,
  workflowStopsFromError,
  ACCESS_LOGGED_QUERY_OPTIONS,
} from "@/lib/support";
import { DecisionCode } from "@/components/DecisionCode";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import {
  EVALUATION_OUTCOME_LABELS_AR,
  AMOUNT_NOTE_LABELS_AR,
  AMOUNT_OUT_OF_DOMAIN_LABELS_AR,
  RENT_SAVING_ROW_LABEL_AR,
  RENT_TABLES_HEADING_AR,
  APPROVAL_TIER_LABELS_AR,
  arabicSafeText,
  arabicSystemLabel,
  ATTENDANCE_LABELS_AR,
  authoredText,
  BENEFIT_RECIPIENT_LABELS_AR,
  COMMITTEE_MEMBER_ROLE_LABELS_AR,
  ITEM_DECISION_LABELS_AR,
  ITEM_TYPE_LABELS_AR,
  RECUSAL_LABELS_AR,
  RENT_CLASSIFICATION_LABELS_AR,
  ROUND_OUTCOME_LABELS_AR,
  ROUND_RESULT_LABELS_AR,
  ROUND_STATUS_LABELS_AR,
  VOTE_VALUE_LABELS_AR,
  DOCUMENT_TYPE_LABELS_AR,
  DECISION_RESULT_LABELS_AR,
} from "@shared/presentationLabels";
import {
  ITEM_DECIDABLE,
  itemAmountCeiling,
  type ItemDecidable,
  type ItemDecision,
  type PackageHouseholdSummary,
  type PackageItemSummary,
} from "@shared/workflow/household";
import { MoneyText } from "@/components/BenefitProposalPanel";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import {
  ATTENDANCE_VALUES,
  RECUSAL_VALUES,
  type Attendance,
  type CommitteeMemberRole,
  type Recusal,
  type RoundOutcome,
  type RoundResultCategory,
  type RoundStatus,
  type TallyResult,
  type VoteValue,
} from "@shared/workflow/deliberation";
import { stopReasonStaffMessage, type StopReasonCode } from "@shared/workflow/stopReasons";
import { allowedDecisionResults } from "@shared/workflow/votePolicy";
import { AccessGate, PageShell } from "./UsersManagement";
import type { benefitRecipientTypeValues } from "../../../drizzle/schema";

/**
 * جولة التصويت (/committee/round/:id). الخادم هو السلطة في كل شيء؛ الشاشة تعرض ما أعاده
 * committee.package وحده (قائمة السماح)، ولا تعرض قيمة صوت غير صوت الفاعل، ولا نتيجة محتسبة قبل الإغلاق إلا للرئيس في درج
 * الإغلاق (tallyPreview، قراءة مسجلة). العضو: الحضور ثم الإفصاح ثم الصوت (بطاقات 56px في المحتوى، و«سجّل صوتي» في ActionBar بدرج
 * تأكيد يذكر رقم الحزمة). الرئيس المدير (participants في المخرج): الحضور والتقدم والإغلاق والترجيح والإعادة للدراسة. القرار نفسه في
 * صفحة الطلب، وهنا القرارات المسموحة للعرض فقط (القاعدة 13، allowedDecisionResults).
 */

// ── أنواع committee.*: يُقرأ الموجّه بهذه الأنواع لا باستنتاج tRPC، ويطابقها حارس انحراف الأنواع أدناه مع الخادم. ──
export type RoundTab = "awaiting_my_vote" | "open" | "closed";
export type MyRoundRow = {
  roundId: number;
  applicationId: number;
  roundNumber: number;
  status: RoundStatus;
  openedAt: string | Date;
  closedAt: string | Date | null;
  supportTypeName: string;
  packageId: number;
  contentHashPrefix: string;
  me: { attendance: Attendance | null; recusal: Recusal | null; voted: boolean };
  resultCategory?: RoundResultCategory | null;
};
export type PreparationRow = {
  applicationId: number;
  referenceCode: string;
  supportTypeName: string;
  packageId: number;
  contentHashPrefix: string;
  packageCreatedAt: string | Date;
  dataRevisionMatches: boolean;
};
/** شكل factView في الخادم (packageView.ts): مفتاح القاموس بلا اسم عربي، فيُسمّى من قاموس المفاهيم (FactName). */
type PackageFact = {
  key: string;
  value: unknown;
  evidenceState: string;
  periodStart?: string;
  periodEnd?: string;
};
type PresentationGate = {
  preVoteScore: number;
  maxVoteScore: number;
  finalThreshold: number;
  reachable: boolean;
  mode: string;
};
/** التصنيف والمبلغ الجدولي من مخرجات تقييم الحزمة، بقائمة السماح في packageView.ts. */
export type PackageClassification = {
  value: string | null;
  needAmount: string | null;
  savingAmount: string | null;
  outOfDomain: string | null;
};
export type PackageAmount = {
  tableAmount: string | null;
  approvalTier: "standard" | "higher" | null;
  outOfDomain: string | null;
  decisionCodes: string[];
  notes: Array<{ code: string; blocking: false }>;
};
/** البنود وأعداد الأسرة والتصنيف والمبلغ اختيارية في نوع الشاشة: خادم قبل لا يعيدها، فتُعامل غائبة لا خطأ. */
export type CommitteePackageView = {
  packageId: number;
  contentHashPrefix: string;
  createdAt: string | Date;
  supersededAt: string | Date | null;
  facts: PackageFact[];
  evidence: Array<{ id: number; type: string; state: string }>;
  documents: Array<{
    id: number;
    type: string;
    verificationState: string;
    committeeViewable: boolean;
  }>;
  recommendationText: string;
  recommendedAmount: string | null;
  tableAmount: string | null;
  recipientType: string | null;
  evaluation: {
    outcome: string;
    totalScore: string | null;
    presentationGate: PresentationGate | null;
  };
  items?: PackageItemSummary[];
  household?: PackageHouseholdSummary | null;
  classification?: PackageClassification | null;
  amount?: PackageAmount | null;
};
/** حال قرار البنود لمدير الجولة وحده (committee.package): مسموح أم لا وسببه، وسقف القاعدة، والقرار القائم في هذه الجولة لكل بند. */
export type ItemDecisionView = {
  allowed: boolean;
  reasonAr: string | null;
  capAmount: string | null;
  decisions: Array<{
    itemId: number;
    decision: ItemDecision;
    approvedQuantity: number | null;
    approvedAmount: string | null;
    decisionReason: string | null;
  }>;
};
export type DecideItemsInput = {
  roundId: number;
  items: Array<{
    itemId: number;
    decision: ItemDecidable;
    approvedAmount?: number;
    approvedQuantity?: number;
    reasonAr: string;
  }>;
};
export type DecideItemsResult = {
  roundId: number;
  decided: Array<{ itemId: number; decision: ItemDecidable; approvedAmount: string | null }>;
  approvedTotal: string;
};
/** attendance وrecusal نصوص في مخرج اللجنة (عمود قاعدة)، فتُضيَّق بالحارسين أدناه قبل العرض، والقيمة غير المعروفة لا تُعامل «حاضرًا» ولا «غير متنحٍّ». */
export type Participant = {
  userId: number;
  name: string;
  memberRole: CommitteeMemberRole;
  attendance: string | null;
  recusal: string | null;
  disclosed: boolean;
  voted: boolean;
};
const attendanceOf = (value: string | null): Attendance | null =>
  (ATTENDANCE_VALUES as readonly string[]).includes(value ?? "") ? (value as Attendance) : null;
const recusalOf = (value: string | null): Recusal | "unknown" =>
  value === null
    ? "none"
    : (RECUSAL_VALUES as readonly string[]).includes(value)
      ? (value as Recusal)
      : "unknown";
/** applicationId في round: يعيده committee.package دائمًا لـ returnToResearch ورابط القرار. لا يُؤخذ من رابط الصفحة أبدًا:
 * رابط مصنوع (?app=) كان سيوجّه «إعادة للدراسة» إلى طلب غير طلب الجولة. */
export type RoundPackage = {
  round: {
    id: number;
    applicationId: number;
    roundNumber: number;
    status: RoundStatus;
    councilSize: number;
    openedAt: string | Date;
    closedAt: string | Date | null;
    resultCategory?: RoundResultCategory | null;
    outcome?: RoundOutcome | null;
    scoreMapped: boolean;
    castingVoteEnabled: boolean;
  };
  package: CommitteePackageView;
  me: {
    memberRole: CommitteeMemberRole;
    attendance: Attendance | null;
    recusal: Recusal | null;
    disclosedAt: string | Date | null;
    myVote: { value: VoteValue; castAt: string | Date } | null;
  };
  participants?: Participant[];
  itemDecision?: ItemDecisionView;
};
type QueryOptions = { enabled?: boolean; retry?: boolean; refetchOnWindowFocus?: boolean };
type Query<T> = {
  data?: T;
  isLoading: boolean;
  error?: { message: string } | null;
  refetch: () => Promise<unknown>;
};
type Mutation<I, O = unknown> = {
  useMutation: () => { mutateAsync: (input: I) => Promise<O>; isPending: boolean };
};
type Keyed = { idempotencyKey: string };
export type CommitteeClient = {
  myRounds: {
    useQuery: (
      input: { tab: RoundTab; cursor?: number },
      options?: QueryOptions
    ) => Query<MyRoundRow[]>;
  };
  preparationQueue: {
    useQuery: (input: { cursor?: number }, options?: QueryOptions) => Query<PreparationRow[]>;
  };
  package: {
    useQuery: (input: { roundId: number }, options?: QueryOptions) => Query<RoundPackage>;
  };
  openRound: Mutation<
    { applicationId: number; packageId: number } & Keyed,
    { roundId: number; roundNumber: number }
  >;
  recordAttendance: Mutation<{ roundId: number; userId: number; attendance: Attendance } & Keyed>;
  disclose: Mutation<
    { roundId: number; conflict: boolean; reason?: string } & Keyed,
    { recusal: Recusal }
  >;
  castVote: Mutation<
    { roundId: number; packageId: number; value: VoteValue; reason?: string } & Keyed,
    { voteId: number }
  >;
  tallyPreview: Mutation<{ roundId: number }, TallyPreview>;
  closeRound: Mutation<
    { roundId: number; closeWithoutResultReason?: string } & Keyed,
    { category: RoundResultCategory; outcome: RoundOutcome }
  >;
  castTiebreak: Mutation<
    { roundId: number; value: "approve" | "reject"; reason: string } & Keyed,
    { category: RoundResultCategory }
  >;
  returnToResearch: Mutation<{ applicationId: number; reason: string } & Keyed>;
  decideItems: Mutation<DecideItemsInput & Keyed, DecideItemsResult>;
};
/** مخرج tallyPreview: حين votesHidden (incomplete وquorum_not_met) تصفَّر أعداد القيم في الخادم ويظهر التقدم وحده (votedCount). */
export type TallyPreview = TallyResult & {
  votedCount: number;
  votesHidden: boolean;
  closeWithoutResultAllowed: boolean;
};
/** رموز «قرار مطلوب» للنتيجة كلها، الأخص أولًا. خادم قديم بلا decisionCodes: الرمز الأول وحده. */
export const tallyDecisionCodes = (
  tally: Pick<TallyResult, "decisionCode" | "decisionCodes">
): string[] =>
  tally.decisionCodes?.length
    ? tally.decisionCodes
    : tally.decisionCode
      ? [tally.decisionCode]
      : [];
/** رمز قفل المعاينة في الخادم (PREVIEW_LOCK_STOP في server/routers/committee.ts)، رمز خاص فلا يلتبس بفصل الواجبات العام. */
const PREVIEW_LOCK_STOP: StopReasonCode = "vote_locked_after_preview";
export const committeeClient = (): CommitteeClient =>
  (trpc as unknown as { committee: CommitteeClient }).committee;
/** حد صفحة myRounds وpreparationQueue في الخادم (الأحدث أولًا، والمؤشر lt(id, cursor)). النوع مأخوذ من الخادم وقت الترجمة فقط، فأي تغيير هناك خطأ tsc هنا. */
type ServerPageSize = typeof import("../../../server/routers/committee").COMMITTEE_PAGE_SIZE;
export const COMMITTEE_PAGE_SIZE: ServerPageSize = 30;
// حارس انحراف وقت الترجمة: مخرجات موجّه committee يجب أن تُسند إلى أنواع الشاشة، ومدخلات الشاشة إلى مدخلاته. أي انحراف خطأ tsc هنا.
type CommitteeOut = inferRouterOutputs<AppRouter>["committee"];
type CommitteeIn = inferRouterInputs<AppRouter>["committee"];
type Assignable<From, To> = [From] extends [To] ? true : never;
type MutationIO<M> = M extends Mutation<infer I, infer O> ? [I, O] : never;
type CommitteeContractDrift = {
  myRounds: Assignable<CommitteeOut["myRounds"], MyRoundRow[]>;
  preparationQueue: Assignable<CommitteeOut["preparationQueue"], PreparationRow[]>;
  package: Assignable<CommitteeOut["package"], RoundPackage>;
  inMyRounds: Assignable<
    Parameters<CommitteeClient["myRounds"]["useQuery"]>[0],
    CommitteeIn["myRounds"]
  >;
  inPreparation: Assignable<
    Parameters<CommitteeClient["preparationQueue"]["useQuery"]>[0],
    CommitteeIn["preparationQueue"]
  >;
  tallyPreview: Assignable<
    CommitteeOut["tallyPreview"],
    MutationIO<CommitteeClient["tallyPreview"]>[1]
  >;
  closeRound: Assignable<CommitteeOut["closeRound"], MutationIO<CommitteeClient["closeRound"]>[1]>;
  openRound: Assignable<CommitteeOut["openRound"], MutationIO<CommitteeClient["openRound"]>[1]>;
  inOpenRound: Assignable<MutationIO<CommitteeClient["openRound"]>[0], CommitteeIn["openRound"]>;
  inAttendance: Assignable<
    MutationIO<CommitteeClient["recordAttendance"]>[0],
    CommitteeIn["recordAttendance"]
  >;
  inDisclose: Assignable<MutationIO<CommitteeClient["disclose"]>[0], CommitteeIn["disclose"]>;
  inCastVote: Assignable<MutationIO<CommitteeClient["castVote"]>[0], CommitteeIn["castVote"]>;
  inTallyPreview: Assignable<
    MutationIO<CommitteeClient["tallyPreview"]>[0],
    CommitteeIn["tallyPreview"]
  >;
  inCloseRound: Assignable<MutationIO<CommitteeClient["closeRound"]>[0], CommitteeIn["closeRound"]>;
  inTiebreak: Assignable<
    MutationIO<CommitteeClient["castTiebreak"]>[0],
    CommitteeIn["castTiebreak"]
  >;
  inReturn: Assignable<
    MutationIO<CommitteeClient["returnToResearch"]>[0],
    CommitteeIn["returnToResearch"]
  >;
  decideItems: Assignable<
    CommitteeOut["decideItems"],
    MutationIO<CommitteeClient["decideItems"]>[1]
  >;
  inDecideItems: Assignable<
    MutationIO<CommitteeClient["decideItems"]>[0],
    CommitteeIn["decideItems"]
  >;
};
const committeeContractDrift: CommitteeContractDrift = {
  myRounds: true,
  preparationQueue: true,
  package: true,
  inMyRounds: true,
  inPreparation: true,
  tallyPreview: true,
  closeRound: true,
  openRound: true,
  inOpenRound: true,
  inAttendance: true,
  inDisclose: true,
  inCastVote: true,
  inTallyPreview: true,
  inCloseRound: true,
  inTiebreak: true,
  inReturn: true,
  decideItems: true,
  inDecideItems: true,
};
void committeeContractDrift;

// ── عرض ──
const touch = "min-h-11";
const card = "rounded-2xl border border-slate-200 bg-white p-4";
const input = "mt-1 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm leading-6";
export const formatWhen = (value: string | Date | null | undefined) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return `${dateAr} الساعة ${timeAr}`;
};
const Num = ({ value }: { value: number | string }) => (
  <span dir="ltr" className="tabular-nums">
    {typeof value === "number" ? value.toLocaleString("en-US") : value}
  </span>
);
const money = (value: string | null) => {
  const amount = value === null ? NaN : Number(value);
  return Number.isFinite(amount) ? (
    <>
      <Num value={amount} /> ريال
    </>
  ) : (
    "غير محدد"
  );
};
const OUTCOME_LABELS: Readonly<Record<string, string>> = EVALUATION_OUTCOME_LABELS_AR;
/** أسماء المستندات من الملف المشترك. */ const DOCUMENT_LABELS: Readonly<Record<string, string>> =
  DOCUMENT_TYPE_LABELS_AR;
/** مفاتيح المستلم من تعداد الخادم (benefitRecipientTypeValues، عمود recipientType)، فإضافة قيمة هناك بلا تسمية هنا خطأ tsc. */
type BenefitRecipientType = (typeof benefitRecipientTypeValues)[number];
const RECIPIENT_LABELS: Record<BenefitRecipientType, string> = BENEFIT_RECIPIENT_LABELS_AR;
const recipientLabel = (value: string | null) =>
  value === null
    ? "غير محدد"
    : Object.hasOwn(RECIPIENT_LABELS, value)
      ? RECIPIENT_LABELS[value as BenefitRecipientType]
      : "نوع مستلم مسجل";
/** نتيجة القرار من الملف المشترك. */ const DECISION_LABELS = DECISION_RESULT_LABELS_AR;
const VOTE_STYLE: Record<VoteValue, { icon: typeof Check; checked: string }> = {
  approve: { icon: Check, checked: "border-brand-600 bg-brand-50 text-brand-950" },
  reject: { icon: X, checked: "border-rose-600 bg-rose-50 text-rose-950" },
  abstain: { icon: Minus, checked: "border-slate-600 bg-slate-100 text-slate-950" },
};
const VOTES: readonly VoteValue[] = ["approve", "reject", "abstain"];
/** قيمة الحقيقة: رمز خيار الاختيار (المفرد أو كل عنصر في المتعدد) باسمه العربي من خيارات المفهوم أولًا، والرمز غير المعرّف بنص عام لا برمزه. */
function factValue(value: unknown, options: ReadonlyMap<string, string>): React.ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  const option = (item: unknown) =>
    typeof item === "string" || typeof item === "number" ? options.get(String(item)) : undefined;
  if (Array.isArray(value))
    return options.size > 0 &&
      value.length > 0 &&
      value.every(item => typeof item === "string" || typeof item === "number")
      ? value.map(item => option(item) ?? "قيمة مسجلة").join("، ")
      : "قيمة مركبة مسجلة";
  const label = option(value);
  if (label !== undefined) return label;
  if (typeof value === "boolean") return value ? "نعم" : "لا";
  if (typeof value === "number") return <Num value={value} />;
  if (typeof value === "string")
    return /^-?\d+(\.\d+)?$/.test(value.trim()) ? (
      <Num value={Number(value)} />
    ) : (
      arabicSafeText(value, "قيمة مسجلة")
    );
  return "قيمة مركبة مسجلة";
}
/** نتيجة الجولة بعد الإغلاق بجملة عربية: النصاب مكتمل في كل فئة عدا quorum_not_met (الترتيب). */
function resultSentence(category: RoundResultCategory, scoreMapped: boolean): string {
  switch (category) {
    case "unanimous":
    case "majority":
    case "minority":
      return `النصاب مكتمل، والنتيجة ${ROUND_RESULT_LABELS_AR[category]}.`;
    case "tie":
      return "النصاب مكتمل، وتعادلت الأصوات بلا ترجيح، فيُعاد العرض.";
    case "incomplete":
      return "النصاب مكتمل، لكن التصويت لم يكتمل فأُغلقت الجولة دون نتيجة، ويُعاد العرض.";
    case "quorum_not_met":
      return "النصاب غير مكتمل، فلا نتيجة ويُعاد العرض.";
    case "no_eligible_voters":
      return "النصاب مكتمل، ولا يوجد مصوّت مؤهل بعد التنحي، فيُعاد العرض.";
    case "unanimity_undetermined":
      return scoreMapped
        ? "النصاب مكتمل، ووافق كل الحاضرين المؤهلين، وأساس الإجماع غير محسوم ونقاط التصويت تتوقف عليه، فلا يُسجَّل قرار حتى يُحسم."
        : "النصاب مكتمل، ووافق كل الحاضرين المؤهلين، وأساس الإجماع غير محسوم، فتُعامل أغلبية ويُوسم القرار ببند «أساس الإجماع» في سجل القرارات.";
  }
}

type Failure = { message: string; stops: StopReasonCode[] };
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
/** رسالة الخادم تُعرض ما لم تكن رسالة موظف عامة لأحد الرموز: الموجّه يعيد استعمال رموز عامة (sod_violation وrecused وnot_session_manager
 * وpackage_stale) برسائل خاصة هي السبب الحقيقي (قفل المعاينة، القاعدة 12، «حدّث الصفحة»)، فلا تضيع خلف الرسالة العامة. */
const failureDetail = (failure: Failure): string | null =>
  failure.stops.some(stop => stopReasonStaffMessage(stop) === failure.message)
    ? null
    : failure.message;
/** الرفض: رموز التوقف برسائل الموظف (داخل الدرج يعرضها ActionSheet، فيُمرَّر inSheet)، ثم رسالة الخادم الخاصة إن اختلفت عنها. */
export const FailureNote = ({
  failure,
  inSheet = false,
}: {
  failure: Failure | null;
  inSheet?: boolean;
}) => {
  if (!failure) return null;
  const detail = failure.stops.length ? failureDetail(failure) : failure.message;
  return (
    <>
      {failure.stops.length > 0 && !inSheet && (
        <div className="mt-3">
          <StopReasonList stops={failure.stops} audience="staff" />
        </div>
      )}
      {detail && (
        <p
          role="alert"
          data-testid="failure-detail"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {detail}
        </p>
      )}
    </>
  );
};
/** مفتاح منع تكرار يبقى حتى تنجح الإرسالة (إعادة المحاولة بالمفتاح نفسه)، ويتجدد بعدها. */
function useActionKey() {
  const [key, setKey] = useState(newIdempotencyKey);
  return [key, () => setKey(newIdempotencyKey())] as const;
}

function ChoiceCard({
  name,
  value,
  label,
  checked,
  disabled,
  onChange,
  icon: Icon,
  checkedClass,
}: {
  name: string;
  value: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  icon?: typeof Check;
  checkedClass?: string;
}) {
  return (
    <label
      className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 px-4 text-base font-black ${checked ? (checkedClass ?? "border-brand-600 bg-brand-50 text-brand-950") : "border-slate-200 bg-white text-slate-800"} ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="h-5 w-5 shrink-0 accent-brand-700"
      />
      {Icon && <Icon className="h-5 w-5 shrink-0" aria-hidden />}
      <span>{label}</span>
    </label>
  );
}

// ── الأقسام ──
function PackageHeader({ data }: { data: RoundPackage }) {
  const { round, package: pkg } = data;
  const { committeeAr } = useOrganizationTerms();
  return (
    <section data-testid="package-header" className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-lg font-black">
            ملف العرض رقم <span dir="ltr">{pkg.packageId}</span>
          </p>
          <p className="mt-1 text-sm text-slate-600">
            البصمة{" "}
            <span dir="ltr" className="font-mono font-bold text-slate-800">
              {pkg.contentHashPrefix.slice(0, 8)}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-500">ثُبّت {formatWhen(pkg.createdAt)}</p>
        </div>
        <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-black text-slate-700">
          {ROUND_STATUS_LABELS_AR[round.status] ?? "حالة غير معروفة"}
        </span>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {round.applicationId ? (
          <>
            طلب رقم <span dir="ltr">{round.applicationId}</span> ·{" "}
          </>
        ) : null}
        الجولة <span dir="ltr">{round.roundNumber}</span> · فُتحت {formatWhen(round.openedAt)}
        {round.closedAt ? <> · أُغلقت {formatWhen(round.closedAt)}</> : null} · أعضاء {committeeAr}{" "}
        <span dir="ltr">{round.councilSize}</span>
      </p>
    </section>
  );
}

/** اسم الحقيقة ووحدتها من قاموس المفاهيم (policyCatalog.listFields، عام بلا بيانات متقدم) بمفتاحها. المفتاح الخام لا يُعرض أبدًا: غير المعرّف
 * (أو المعطَّل بعد التجميد) باسم عربي عام. الأفضل أن تحمل الحزمة الاسم مجمّدًا معها، فيُقرأ الحقل حينها بلا تعديل هنا. */
type FactMeta = { name: string; unit: string | null; options: ReadonlyMap<string, string> };
/** خيارات المفهوم (field_definitions.options، JSON [{id, labelAr, isOther}]) خريطة رمز → اسم عربي؛ أي شكل آخر يُهمل، والاسم غير العربي لا يُعرض. */
function optionLabels(raw: unknown): ReadonlyMap<string, string> {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = null;
    }
  }
  const map = new Map<string, string>();
  if (!Array.isArray(list)) return map;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { id, labelAr } = item as { id?: unknown; labelAr?: unknown };
    const label = typeof labelAr === "string" ? arabicSafeText(labelAr, "") : "";
    if ((typeof id === "string" || typeof id === "number") && label) map.set(String(id), label);
  }
  return map;
}
const NO_OPTIONS: ReadonlyMap<string, string> = new Map();
function useFactNames(): (key: string) => FactMeta {
  const catalog = trpc.policyCatalog.listFields.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const byKey = new Map(
    (catalog.data ?? []).map(
      field =>
        [
          field.key,
          {
            name: arabicSafeText(field.name, UNNAMED_FACT),
            unit: field.unitLabel ? arabicSafeText(field.unitLabel, "") || null : null,
            options: optionLabels(field.options),
          },
        ] as const
    )
  );
  return key => byKey.get(key) ?? { name: UNNAMED_FACT, unit: null, options: NO_OPTIONS };
}
const UNNAMED_FACT = "مفهوم غير معرّف في القاموس";
const FactPeriod = ({ start, end }: { start?: string; end?: string }) =>
  !start && !end ? null : (
    <span data-testid="fact-period" className="block text-xs text-slate-500">
      {start && end ? (
        <>
          الفترة <span dir="ltr">{start}</span> إلى <span dir="ltr">{end}</span>
        </>
      ) : start ? (
        <>
          الفترة من <span dir="ltr">{start}</span>
        </>
      ) : (
        <>
          الفترة حتى <span dir="ltr">{end}</span>
        </>
      )}
    </span>
  );

function PackageSummary({ pkg, defaultOpen }: { pkg: CommitteePackageView; defaultOpen: boolean }) {
  const factName = useFactNames();
  const gate = pkg.evaluation.presentationGate;
  const row =
    "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-slate-100 py-2 text-sm last:border-0";
  return (
    <details
      open={defaultOpen}
      data-testid="package-summary"
      aria-label="ملخص ملف العرض"
      className={`${card} group mt-3`}
    >
      <summary
        className={`${touch} flex cursor-pointer list-none items-center justify-between gap-2`}
      >
        <span className="min-w-0">
          <span className="block font-black">ملخص ملف العرض</span>
          <span className="block text-xs text-slate-500">
            {OUTCOME_LABELS[pkg.evaluation.outcome] ?? "نتيجة مسجلة"} · اضغط للتفاصيل: الحقائق
            والتوصية والمستندات
          </span>
        </span>
        <ChevronDown
          className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <p className="mt-1 text-xs leading-5 text-slate-500">
        ملف العرض الثابت وحده؛ لا مستند طبي كامل ولا بيانات المتقدم.
      </p>
      <div className="mt-3 rounded-xl bg-slate-50 p-3">
        <p className="text-xs font-black text-slate-600">التقييم</p>
        <p className="mt-1 text-sm font-bold">
          {OUTCOME_LABELS[pkg.evaluation.outcome] ?? "نتيجة مسجلة"}
          {pkg.evaluation.totalScore !== null && (
            <>
              {" "}
              · المجموع <Num value={Number(pkg.evaluation.totalScore)} />
            </>
          )}
        </p>
        {gate && (
          <p data-testid="presentation-gate" className="mt-1 text-xs leading-5 text-slate-700">
            قبل التصويت <Num value={gate.preVoteScore} /> + أقصى التصويت{" "}
            <Num value={gate.maxVoteScore} /> ={" "}
            <Num value={gate.preVoteScore + gate.maxVoteScore} /> {gate.reachable ? "≥" : "<"}{" "}
            <Num value={gate.finalThreshold} />، {gate.reachable ? "يُعرض" : "لا يبلغ العتبة"}
          </p>
        )}
      </div>
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">التوصية</p>
        <p className="mt-1 whitespace-pre-line break-words text-sm leading-7">
          {authoredText(pkg.recommendationText, "توصية مسجلة")}
        </p>
        <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-slate-500">المبلغ المقترح</dt>
            <dd className="font-bold">{money(pkg.recommendedAmount)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المبلغ الجدولي</dt>
            <dd className="font-bold">{money(pkg.tableAmount)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المستلم</dt>
            <dd className="font-bold">{recipientLabel(pkg.recipientType)}</dd>
          </div>
        </dl>
      </div>
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">الحقائق المعتمدة</p>
        {pkg.facts.length ? (
          <ul aria-label="الحقائق المعتمدة" className="mt-1">
            {pkg.facts.map(fact => {
              const { name, unit, options } = factName(fact.key);
              return (
                <li key={fact.key} className={row}>
                  <span className="min-w-0 break-words font-bold">
                    {name}
                    <FactPeriod start={fact.periodStart} end={fact.periodEnd} />
                  </span>
                  <span className="min-w-0 break-words">
                    {factValue(fact.value, options)}
                    {unit &&
                    fact.value !== null &&
                    fact.value !== "" &&
                    !Array.isArray(fact.value) ? (
                      <> {unit}</>
                    ) : null}{" "}
                    <span className="text-xs text-slate-500">
                      ({caseworkStatusLabel[fact.evidenceState] ?? "حالة مسجلة"})
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">لا حقائق في ملف العرض.</p>
        )}
      </div>
      {pkg.evidence.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-black text-slate-600">الأدلة</p>
          <ul className="mt-1">
            {pkg.evidence.map(item => (
              <li key={item.id} className={row}>
                <span className="font-bold">{arabicSystemLabel(item.type, "دليل مسجل")}</span>
                <span className="text-xs text-slate-600">
                  {caseworkStatusLabel[item.state] ?? "حالة مسجلة"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-3">
        <p className="text-xs font-black text-slate-600">المستندات (النوع والحالة فقط)</p>
        {pkg.documents.length ? (
          <ul className="mt-1">
            {pkg.documents.map(doc => (
              <li key={doc.id} className={row}>
                <span className="font-bold">{DOCUMENT_LABELS[doc.type] ?? "مستند مسجل"}</span>
                <span className="text-xs text-slate-600">
                  {caseworkStatusLabel[doc.verificationState] ??
                    (doc.verificationState === "pending" ? "بانتظار التحقق" : "حالة مسجلة")}{" "}
                  · {doc.committeeViewable ? "متاح للجنة" : "لا يُفتح للجنة"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">لا مستندات.</p>
        )}
      </div>
    </details>
  );
}

/** superseded: نُسخت حزمة الجولة بعد إغلاقها (T19 أو تغيّر البيانات أو إحالة جديدة)، فلا قرار عليها: تُخفى القرارات المسموحة ورابط القرار. */
function RoundResult({
  data,
  applicationId,
  canDecide,
  superseded,
}: {
  data: RoundPackage;
  applicationId: number | null;
  canDecide: boolean;
  superseded: boolean;
}) {
  const { round } = data;
  if (round.status !== "closed" || !round.resultCategory) return null;
  const allowed =
    round.outcome === "decision_ready" && !superseded
      ? allowedDecisionResults(round.resultCategory, { scoreMapped: round.scoreMapped })
      : [];
  return (
    <section
      data-testid="round-result"
      role="status"
      className="mt-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sky-950"
    >
      <div className="flex items-center gap-2">
        <Scale className="h-5 w-5" aria-hidden />
        <h2 className="font-black">نتيجة الجولة: {ROUND_RESULT_LABELS_AR[round.resultCategory]}</h2>
      </div>
      <p className="mt-2 text-sm leading-6">
        {resultSentence(round.resultCategory, round.scoreMapped)}
      </p>
      {round.outcome && (
        <p className="mt-1 text-sm font-bold">المآل: {ROUND_OUTCOME_LABELS_AR[round.outcome]}</p>
      )}
      {canDecide && allowed.length > 0 && (
        <>
          <p className="mt-3 text-xs font-black">القرارات المسموحة بحسب نتيجة التصويت</p>
          <ul aria-label="القرارات المسموحة" className="mt-1 flex flex-wrap gap-1.5">
            {allowed.map(result => (
              <li
                key={result}
                className="rounded-full border border-sky-300 bg-white px-3 py-1 text-xs font-bold"
              >
                {DECISION_LABELS[result]}
              </li>
            ))}
          </ul>
          {applicationId !== null && (
            <Link
              href={`/application/${applicationId}`}
              className={`${touch} mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white sm:w-auto`}
            >
              <Gavel className="h-4 w-4" aria-hidden />
              سجّل القرار في صفحة الطلب
            </Link>
          )}
        </>
      )}
      {round.outcome === "needs_represent" && (
        <Link
          href="/committee?tab=preparation"
          className={`${touch} mt-3 inline-flex items-center text-sm font-black text-sky-900 underline underline-offset-4`}
        >
          يُعاد العرض بإحالة جديدة، ثم يُفتح التصويت من طابور «قيد الإعداد»
        </Link>
      )}
    </section>
  );
}

function StepCard({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Check;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`${card} mt-3`}>
      <div className="flex items-center gap-2">
        <Icon className="h-5 w-5 text-brand-800" aria-hidden />
        <h2 className="font-black">{title}</h2>
      </div>
      {children}
    </section>
  );
}
const primary = `${touch} mt-3 flex w-full items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`;

function AttendanceStep({
  roundId,
  userId,
  onDone,
}: {
  roundId: number;
  userId: number;
  onDone: () => void;
}) {
  const record = committeeClient().recordAttendance.useMutation();
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  async function submit() {
    setFailure(null);
    try {
      await record.mutateAsync({ roundId, userId, attendance: "present", idempotencyKey: key });
      renew();
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل الحضور."));
    }
  }
  return (
    <StepCard icon={UserCheck} title="1. الحضور">
      <p className="mt-1 text-sm leading-6 text-slate-600">
        لا يُقبل صوت قبل تسجيل حضورك. الاعتذار والغياب يسجلهما الرئيس.
      </p>
      <button type="button" onClick={submit} disabled={record.isPending} className={primary}>
        سجّل حضوري
      </button>
      <FailureNote failure={failure} />
    </StepCard>
  );
}

function DisclosureStep({ roundId, onDone }: { roundId: number; onDone: () => void }) {
  const disclose = committeeClient().disclose.useMutation();
  const [key, renew] = useActionKey();
  const [conflict, setConflict] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const ready = conflict === false || (conflict === true && reason.trim().length >= 5);
  async function submit() {
    if (!ready || conflict === null) return;
    setFailure(null);
    try {
      await disclose.mutateAsync({
        roundId,
        conflict,
        ...(conflict ? { reason: reason.trim() } : {}),
        idempotencyKey: key,
      });
      renew();
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل الإفصاح."));
    }
  }
  return (
    <StepCard icon={ShieldAlert} title="2. هل لديك تعارض مصالح؟">
      <p className="mt-1 text-sm font-bold text-amber-900">الإفصاح لا يُعدَّل بعد تسجيله.</p>
      <div role="radiogroup" aria-label="الإفصاح عن تعارض المصالح" className="mt-3 grid gap-2">
        <ChoiceCard
          name="disclosure"
          value="no"
          label="لا"
          checked={conflict === false}
          onChange={() => setConflict(false)}
        />
        <ChoiceCard
          name="disclosure"
          value="yes"
          label="نعم، أتنحى"
          checked={conflict === true}
          onChange={() => setConflict(true)}
          checkedClass="border-amber-600 bg-amber-50 text-amber-950"
        />
      </div>
      {conflict === true && (
        <>
          <label className="mt-3 block text-xs font-bold">
            سبب التنحي *
            <textarea
              className={input}
              value={reason}
              maxLength={1000}
              onChange={event => setReason(event.target.value)}
              placeholder="مثال: قرابة مع المتقدم"
            />
          </label>
          <p className="mt-2 text-xs leading-5 text-slate-600">
            التنحي لا يُرفع بعد تسجيله، ولا تصوّت في هذه الجولة. وإن كان لك صوت سابق فيُبطل.
          </p>
        </>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={!ready || disclose.isPending}
        className={primary}
      >
        سجّل الإفصاح
      </button>
      <FailureNote failure={failure} />
    </StepCard>
  );
}

/** الصوت: بطاقات الاختيار في المحتوى، والإرسال من ActionBar بدرج تأكيد يذكر القيمة ورقم الحزمة. */
function VoteSection({
  data,
  gate,
  onDone,
  barFree = true,
}: {
  data: RoundPackage;
  gate: string | null;
  onDone: () => void;
  barFree?: boolean;
}) {
  const castVote = committeeClient().castVote.useMutation();
  const current = data.me.myVote?.value ?? null;
  const [choice, setChoice] = useState<VoteValue | null>(current);
  const [sheet, setSheet] = useState(false);
  const [reason, setReason] = useState("");
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  useEffect(() => setChoice(current), [current]);
  const pkg = data.package;
  const blocked =
    gate ??
    (!choice ? "اختر صوتك أولًا." : choice === current ? "اختر قيمة مختلفة لتعديل صوتك." : null);
  async function submit() {
    if (!choice || blocked) return;
    setFailure(null);
    try {
      await castVote.mutateAsync({
        roundId: data.round.id,
        packageId: pkg.packageId,
        value: choice,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        idempotencyKey: key,
      });
      renew();
      setReason("");
      setSheet(false);
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل الصوت."));
    }
  }
  return (
    <>
      <StepCard icon={Check} title="3. صوتك">
        {data.me.myVote && (
          <p
            data-testid="my-vote-status"
            role="status"
            className="mt-2 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
          >
            صوتك مسجل على ملف العرض رقم <span dir="ltr">{pkg.packageId}</span> ويمكنك تعديله حتى
            إغلاق الجولة. صوتك الحالي: «{VOTE_VALUE_LABELS_AR[data.me.myVote.value]}».
          </p>
        )}
        <div role="radiogroup" aria-label="صوتك على الطلب" className="mt-3 grid gap-2">
          {VOTES.map(value => (
            <ChoiceCard
              key={value}
              name="vote"
              value={value}
              label={VOTE_VALUE_LABELS_AR[value]}
              icon={VOTE_STYLE[value].icon}
              checkedClass={VOTE_STYLE[value].checked}
              checked={choice === value}
              disabled={Boolean(gate)}
              onChange={() => setChoice(value)}
            />
          ))}
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">
          صوتك لا يراه غيرك قبل الإغلاق، ولا المتقدم أبدًا.
        </p>
      </StepCard>
      {barFree ? (
        <ActionBar
          label={current ? "عدّل صوتي" : "سجّل صوتي"}
          onAction={() => {
            setFailure(null);
            setSheet(true);
          }}
          disabled={Boolean(blocked)}
          busy={castVote.isPending}
          hint={blocked ?? undefined}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setFailure(null);
            setSheet(true);
          }}
          disabled={Boolean(blocked) || castVote.isPending}
          className={`${touch} mt-3 flex w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800 disabled:opacity-50`}
        >
          {current ? "عدّل صوتي" : "سجّل صوتي"}
        </button>
      )}
      <ActionSheet
        open={sheet}
        onOpenChange={setSheet}
        title="تأكيد الصوت"
        description="راجع صوتك قبل الإرسال. يمكنك تعديله حتى إغلاق الجولة."
        stops={failure?.stops}
        audience="staff"
      >
        <p
          data-testid="vote-confirm-summary"
          className="rounded-xl bg-slate-50 p-3 text-sm font-bold leading-7"
        >
          ستسجّل «{choice ? VOTE_VALUE_LABELS_AR[choice] : "—"}» على ملف العرض رقم{" "}
          <span dir="ltr">{pkg.packageId}</span> (البصمة{" "}
          <span dir="ltr" className="font-mono">
            {pkg.contentHashPrefix.slice(0, 8)}
          </span>
          ).
        </p>
        <label className="mt-3 block text-xs font-bold">
          ملاحظة على صوتك (اختيارية، داخلية)
          <textarea
            className={input}
            value={reason}
            maxLength={1000}
            onChange={event => setReason(event.target.value)}
          />
        </label>
        <FailureNote failure={failure} inSheet />
        <button
          type="button"
          onClick={submit}
          disabled={Boolean(blocked) || castVote.isPending}
          className={primary}
        >
          تأكيد الصوت
        </button>
      </ActionSheet>
    </>
  );
}

/** لوحة الرئيس المدير: الحضور والإفصاح وهل صوّت بلا قيمة، والتقدم، وأزرار الإغلاق والترجيح والإعادة للدراسة. */
function ChairPanel({
  data,
  participants,
  onDone,
  onClose,
  onTiebreak,
  onReturn,
  canReturn,
  closeInBar,
}: {
  data: RoundPackage;
  participants: Participant[];
  onDone: () => void;
  onClose: () => void;
  onTiebreak: () => void;
  onReturn: () => void;
  canReturn: boolean;
  closeInBar: boolean;
}) {
  const record = committeeClient().recordAttendance.useMutation();
  const [failure, setFailure] = useState<Failure | null>(null);
  const open = data.round.status === "open" && !data.package.supersededAt;
  const eligible = participants.filter(
    p => attendanceOf(p.attendance) === "present" && recusalOf(p.recusal) === "none"
  );
  const present = participants.filter(p => attendanceOf(p.attendance) === "present").length;
  const quorum = Math.floor(data.round.councilSize / 2) + 1;
  async function setAttendance(userId: number, attendance: Attendance) {
    setFailure(null);
    try {
      await record.mutateAsync({
        roundId: data.round.id,
        userId,
        attendance,
        idempotencyKey: newIdempotencyKey(),
      });
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل الحضور."));
    }
  }
  return (
    <section data-testid="chair-panel" aria-label="إدارة الجولة" className={`${card} mt-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-brand-800" aria-hidden />
          <h2 className="font-black">إدارة الجولة</h2>
        </div>
        <button
          type="button"
          onClick={onDone}
          className={`${touch} inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700`}
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          تحديث
        </button>
      </div>
      {open && (
        <p data-testid="vote-progress" className="mt-2 text-sm font-bold leading-6">
          صوّت <Num value={eligible.filter(p => p.voted).length} /> من{" "}
          <Num value={eligible.length} /> حاضرين مؤهلين · الحضور <Num value={present} /> من{" "}
          <Num value={data.round.councilSize} /> (النصاب <Num value={quorum} /> غير متنحين)
        </p>
      )}
      <ul className="mt-3 grid gap-2">
        {participants.map(p => {
          const options: readonly Attendance[] = p.voted
            ? ["present"]
            : ["present", "excused", "absent"];
          const attendance = attendanceOf(p.attendance),
            recusal = recusalOf(p.recusal);
          return (
            <li
              key={p.userId}
              aria-label={p.name}
              className="rounded-xl border border-slate-200 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words font-black">
                  {p.name}{" "}
                  <span className="text-xs font-bold text-slate-500">
                    ({COMMITTEE_MEMBER_ROLE_LABELS_AR[p.memberRole]})
                  </span>
                </p>
                <p className="text-xs font-bold text-slate-600">
                  {attendance
                    ? ATTENDANCE_LABELS_AR[attendance]
                    : p.attendance
                      ? "حضور بحالة غير معروفة"
                      : "لم يُسجَّل الحضور"}{" "}
                  ·{" "}
                  {recusal === "unknown"
                    ? "حالة تنحٍّ غير معروفة"
                    : recusal !== "none"
                      ? RECUSAL_LABELS_AR[recusal]
                      : p.disclosed
                        ? "أفصح"
                        : "لم يُفصح بعد"}{" "}
                  · {p.voted ? "صوّت" : "لم يصوّت"}
                </p>
              </div>
              {open && (
                <div
                  role="group"
                  aria-label={`حضور ${p.name}`}
                  className="mt-2 grid grid-cols-3 gap-2"
                >
                  {options.map(value => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={attendance === value}
                      disabled={record.isPending || attendance === value}
                      onClick={() => setAttendance(p.userId, value)}
                      className={`${touch} rounded-xl border px-2 text-sm font-bold ${attendance === value ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-800"} disabled:cursor-default`}
                    >
                      {ATTENDANCE_LABELS_AR[value]}
                    </button>
                  ))}
                </div>
              )}
              {open && p.voted && (
                <p className="mt-1 text-xs text-slate-500">صوّت، فلا يتغير حضوره إلى غير «حاضر».</p>
              )}
            </li>
          );
        })}
      </ul>
      <FailureNote failure={failure} />
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {open && !closeInBar && (
          <button
            type="button"
            onClick={onClose}
            className={`${touch} flex items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white`}
          >
            <Gavel className="h-4 w-4" aria-hidden />
            إغلاق الجولة
          </button>
        )}
        {open && data.round.castingVoteEnabled && (
          <button
            type="button"
            onClick={onTiebreak}
            className={`${touch} flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-800`}
          >
            <Scale className="h-4 w-4" aria-hidden />
            صوت الترجيح
          </button>
        )}
        {canReturn && (
          <button
            type="button"
            onClick={onReturn}
            className={`${touch} flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-black text-amber-950`}
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
            إعادة للدراسة
          </button>
        )}
      </div>
    </section>
  );
}

/** درج الإغلاق: tallyPreview مرة واحدة لكل فتح (قراءة مسجلة بحدث tally_previewed)، ثم تأكيد صريح. «دون نتيجة» لعدم الاكتمال أو النصاب فقط.
 * - الأعداد المخفية (votesHidden) لا تُعرض أصفارًا: يظهر «صوّت س من ص» وحده.
 * - قفل المعاينة (معاينة كاشفة ثانية بعد تغيّر الأصوات أو الحضور، PREVIEW_LOCK_STOP): تظهر رسالة الخادم ويبقى التأكيد متاحًا بلا نتيجة
 *   معروضة، فالخادم يعيد احتساب النتيجة ويفرض شروط الإغلاق عند closeRound. وإلا علِق الرئيس بلا طريق للإغلاق. أي رفض آخر يبقي التأكيد معطلًا. */
function CloseSheet({
  open,
  onOpenChange,
  roundId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roundId: number;
  onDone: () => void;
}) {
  const client = committeeClient();
  const preview = client.tallyPreview.useMutation();
  const close = client.closeRound.useMutation();
  const [tally, setTally] = useState<TallyPreview | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const [withoutResult, setWithoutResult] = useState(false);
  const [reason, setReason] = useState("");
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  const requested = useRef(false);
  useEffect(() => {
    if (!open) {
      requested.current = false;
      setTally(null);
      setLocked(null);
      setWithoutResult(false);
      setReason("");
      setFailure(null);
      return;
    }
    if (requested.current) return;
    requested.current = true;
    preview.mutateAsync({ roundId }).then(setTally, error => {
      const failed = failureOf(error, "تعذر احتساب النتيجة.");
      if (failed.stops.length === 1 && failed.stops[0] === PREVIEW_LOCK_STOP)
        setLocked(
          failureDetail(failed) ??
            "تغيّرت الأصوات أو الحضور بعد معاينتك السابقة، فلا تُعرض معاينة ثانية."
        );
      else setFailure(failed);
    });
  }, [open, roundId]);
  const allowWithout =
    Boolean(tally?.closeWithoutResultAllowed) &&
    (tally?.category === "incomplete" || tally?.category === "quorum_not_met");
  const ready = Boolean(tally || locked) && (!withoutResult || reason.trim().length >= 5);
  async function submit() {
    if (!ready) return;
    setFailure(null);
    try {
      await close.mutateAsync({
        roundId,
        ...(withoutResult && allowWithout ? { closeWithoutResultReason: reason.trim() } : {}),
        idempotencyKey: key,
      });
      renew();
      onOpenChange(false);
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر إغلاق الجولة."));
    }
  }
  const quorum = tally ? Math.floor(tally.councilSize / 2) + 1 : 0;
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="إغلاق الجولة"
      description="راجع النتيجة المحتسبة قبل التأكيد. الإغلاق نهائي، ولا تُقبل بعده أصوات."
      stops={failure?.stops}
      audience="staff"
    >
      {!tally && !failure && !locked && (
        <p role="status" className="flex items-center gap-2 text-sm font-bold text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          يجري احتساب النتيجة…
        </p>
      )}
      {tally && (
        <dl data-testid="tally-preview" className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">النتيجة المحتسبة</dt>
            <dd className="font-black">{ROUND_RESULT_LABELS_AR[tally.category]}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">النصاب</dt>
            <dd className="font-bold leading-6">
              {tally.quorumMet ? "النصاب مكتمل" : "النصاب غير مكتمل"}: الحاضرون غير المتنحين{" "}
              <Num value={tally.eligibleVoterCount} /> من <Num value={tally.councilSize} />،
              والمطلوب <Num value={quorum} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">الحاضرون المؤهلون</dt>
            <dd className="font-bold">
              مقام التصويت <Num value={tally.eligibleVoterCount} />
            </dd>
          </div>
          {tally.votesHidden ? (
            <div data-testid="votes-hidden">
              <dt className="text-xs text-slate-500">التقدم</dt>
              <dd className="font-bold leading-6">
                صوّت <Num value={tally.votedCount} /> من <Num value={tally.eligibleVoterCount} />
                <span className="block text-xs font-normal text-slate-600">
                  لا تظهر قيم الأصوات قبل اكتمال التصويت والنصاب.
                </span>
              </dd>
            </div>
          ) : (
            <div>
              <dt className="text-xs text-slate-500">الأصوات</dt>
              <dd className="font-bold">
                {VOTE_VALUE_LABELS_AR.approve} <Num value={tally.approveCount} /> ·{" "}
                {VOTE_VALUE_LABELS_AR.reject} <Num value={tally.rejectCount} /> ·{" "}
                {VOTE_VALUE_LABELS_AR.abstain} <Num value={tally.abstainCount} />
              </dd>
            </div>
          )}
          {tallyDecisionCodes(tally).length > 0 && (
            <div data-testid="tally-decision-codes">
              <dt className="text-xs text-slate-500">
                {tallyDecisionCodes(tally).length > 1 ? "بنود قرار مطلوب" : "بند قرار مطلوب"}
              </dt>
              <dd className="font-bold leading-6">
                {tallyDecisionCodes(tally).map(code => (
                  <span key={code} className="me-2 inline-block">
                    <DecisionCode code={code} />
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}
      {locked && (
        <div
          data-testid="preview-locked"
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
        >
          <p>{locked}</p>
          <p className="mt-1 text-xs font-normal">
            يمكنك تأكيد الإغلاق، ويحتسب الخادم النتيجة ويتحقق من شروط الإغلاق عنده، ثم تظهر النتيجة
            في هذه الصفحة.
          </p>
        </div>
      )}
      {tally?.category === "tie" && tally.castingVoteAvailable && (
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950">
          تعادلت الأصوات والترجيح مفعّل: سجّل صوت الترجيح قبل الإغلاق.
        </p>
      )}
      {allowWithout && (
        <>
          <label
            className={`${touch} mt-3 flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm font-bold`}
          >
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0"
              checked={withoutResult}
              onChange={event => setWithoutResult(event.target.checked)}
            />
            الإغلاق دون نتيجة (يُعاد العرض)
          </label>
          {withoutResult && (
            <label className="mt-2 block text-xs font-bold">
              سبب الإغلاق دون نتيجة *
              <textarea
                className={input}
                value={reason}
                maxLength={1000}
                onChange={event => setReason(event.target.value)}
              />
            </label>
          )}
        </>
      )}
      <FailureNote failure={failure} inSheet />
      <button
        type="button"
        onClick={submit}
        disabled={!ready || close.isPending}
        className={primary}
      >
        تأكيد إغلاق الجولة
      </button>
    </ActionSheet>
  );
}

function TiebreakSheet({
  open,
  onOpenChange,
  roundId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roundId: number;
  onDone: () => void;
}) {
  const tiebreak = committeeClient().castTiebreak.useMutation();
  const [value, setValue] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  const ready = value !== null && reason.trim().length >= 5;
  async function submit() {
    if (!ready || !value) return;
    setFailure(null);
    try {
      await tiebreak.mutateAsync({ roundId, value, reason: reason.trim(), idempotencyKey: key });
      renew();
      setValue(null);
      setReason("");
      onOpenChange(false);
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل صوت الترجيح."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="صوت الترجيح"
      description="يُستعمل عند التعادل فقط وبحسب سياسة الجولة: الموافقة تجعلها أغلبية، والرفض أقلية."
      stops={failure?.stops}
      audience="staff"
    >
      <div role="radiogroup" aria-label="صوت الترجيح" className="grid gap-2">
        {(["approve", "reject"] as const).map(option => (
          <ChoiceCard
            key={option}
            name="tiebreak"
            value={option}
            label={VOTE_VALUE_LABELS_AR[option]}
            icon={VOTE_STYLE[option].icon}
            checkedClass={VOTE_STYLE[option].checked}
            checked={value === option}
            onChange={() => setValue(option)}
          />
        ))}
      </div>
      <label className="mt-3 block text-xs font-bold">
        سبب الترجيح *
        <textarea
          className={input}
          value={reason}
          maxLength={1000}
          onChange={event => setReason(event.target.value)}
        />
      </label>
      <FailureNote failure={failure} inSheet />
      <button
        type="button"
        onClick={submit}
        disabled={!ready || tiebreak.isPending}
        className={primary}
      >
        تأكيد صوت الترجيح
      </button>
    </ActionSheet>
  );
}

/** T19 من شاشة الجولة بعد الإغلاق، ومن طابور «قيد الإعداد» قبل فتح التصويت. يُركَّب بمفتاح الطلب، فلا يُعاد مفتاح منع التكرار لطلب آخر. */
export function ReturnSheet({
  open,
  onOpenChange,
  applicationId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  onDone: () => void;
}) {
  const returnToResearch = committeeClient().returnToResearch.useMutation();
  const [reason, setReason] = useState("");
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  const ready = reason.trim().length >= 5;
  async function submit() {
    if (!ready) return;
    setFailure(null);
    try {
      await returnToResearch.mutateAsync({
        applicationId,
        reason: reason.trim(),
        idempotencyKey: key,
      });
      renew();
      setReason("");
      onOpenChange(false);
      onDone();
    } catch (error) {
      setFailure(failureOf(error, "تعذرت الإعادة للدراسة."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="إعادة الطلب للدراسة"
      description="يعود الطلب إلى الباحث ليكمل الدراسة، ثم يُحال بملف عرض جديد وجولة جديدة."
      stops={failure?.stops}
      audience="staff"
    >
      <p data-testid="return-summary" className="mb-3 rounded-xl bg-slate-50 p-3 text-sm font-bold">
        الطلب رقم <span dir="ltr">{applicationId}</span>
      </p>
      <label className="block text-xs font-bold">
        سبب الإعادة للدراسة *
        <textarea
          className={input}
          value={reason}
          maxLength={2000}
          onChange={event => setReason(event.target.value)}
          placeholder="ما الذي تحتاجه اللجنة من الدراسة؟"
        />
      </label>
      <FailureNote failure={failure} inSheet />
      <button
        type="button"
        onClick={submit}
        disabled={!ready || returnToResearch.isPending}
        className={primary}
      >
        تأكيد الإعادة للدراسة
      </button>
    </ActionSheet>
  );
}

// ── الأسرة والمبلغ الجدولي والبنود وقرارها ──

const hasLabel = <T extends string>(
  labels: Readonly<Record<T, string>>,
  value: string | null | undefined
): value is T => typeof value === "string" && Object.hasOwn(labels, value);
const figure =
  "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-slate-100 py-2 text-sm last:border-0";

/** أعداد الأسرة الثلاثة (لا أفراد ولا صحة) والتصنيف أو المبلغ الجدولي بمستواه ورموزه وملاحظاته (AMOUNT_NOTE_LABELS_AR). */
function PackageFigures({ pkg }: { pkg: CommitteePackageView }) {
  const household = pkg.household ?? null,
    amount = pkg.amount ?? null,
    classification = pkg.classification ?? null;
  if (!household && !amount && !classification) return null;
  const outOfDomain = (value: string | null) =>
    value === null
      ? null
      : hasLabel(AMOUNT_OUT_OF_DOMAIN_LABELS_AR, value)
        ? AMOUNT_OUT_OF_DOMAIN_LABELS_AR[value]
        : AMOUNT_OUT_OF_DOMAIN_LABELS_AR.undefined_in_version;
  return (
    <section data-testid="package-figures" aria-label="الأسرة والمبلغ" className={`${card} mt-3`}>
      {household && (
        <>
          <h2 className="font-black">أعداد الأسرة</h2>
          <dl
            data-testid="household-counts"
            className="mt-2 grid grid-cols-3 gap-2 text-center text-sm"
          >
            {(
              [
                ["الأفراد", household.membersCount],
                ["المعالون", household.dependentsCount],
                ["الأولاد", household.childrenCount],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-xl bg-slate-50 p-2">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="font-black">
                  <Num value={value} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {(amount || classification) && (
        <div data-testid="package-amount" className={household ? "mt-3" : ""}>
          {classification && (
            <div data-testid="package-classification">
              {/* جدول الإيجار تصنيف لا مبلغ، فعنوانه (RENT_TABLES_HEADING_AR) لا «المبلغ من جداول النسخة»، ووفر الإيجار بنص وصفي لا كمبلغ إعانة. */}
              <h2 className="font-black">{RENT_TABLES_HEADING_AR}</h2>
              <dl className="mt-1">
                <div className={figure}>
                  <dt className="font-bold">تصنيف الإيجار</dt>
                  <dd>
                    {hasLabel(RENT_CLASSIFICATION_LABELS_AR, classification.value)
                      ? RENT_CLASSIFICATION_LABELS_AR[classification.value]
                      : "غير محدد"}
                  </dd>
                </div>
                <div className={figure}>
                  <dt className="font-bold">الاحتياج</dt>
                  <dd>
                    <MoneyText value={classification.needAmount} />
                  </dd>
                </div>
                <div className={figure}>
                  <dt className="font-bold">{RENT_SAVING_ROW_LABEL_AR}</dt>
                  <dd>
                    <MoneyText value={classification.savingAmount} />
                  </dd>
                </div>
                {classification.outOfDomain && (
                  <div className={figure}>
                    <dt className="font-bold">خارج الجدول</dt>
                    <dd>{outOfDomain(classification.outOfDomain)}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}
          {amount && (
            <div data-testid="package-table-amount" className={classification ? "mt-3" : ""}>
              <h2 className="font-black">المبلغ من جداول النسخة</h2>
              <dl className="mt-1">
                <div className={figure}>
                  <dt className="font-bold">المبلغ الجدولي</dt>
                  <dd>
                    <MoneyText value={amount.tableAmount} />
                    {amount.approvalTier && (
                      <span className="ms-2 text-xs font-bold text-slate-600">
                        {APPROVAL_TIER_LABELS_AR[amount.approvalTier]}
                      </span>
                    )}
                  </dd>
                </div>
                {amount.outOfDomain && (
                  <div className={figure}>
                    <dt className="font-bold">خارج الجدول</dt>
                    <dd>{outOfDomain(amount.outOfDomain)}</dd>
                  </div>
                )}
                {amount.decisionCodes.length > 0 && (
                  <div className={figure}>
                    <dt className="font-bold">بنود سجل القرارات المرتبطة بالمبلغ</dt>
                    <dd>
                      {amount.decisionCodes.map(code => (
                        <DecisionCode key={code} code={code} />
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
              {amount.notes.length > 0 && (
                <ul aria-label="ملاحظات المبلغ" className="mt-2 grid gap-2">
                  {amount.notes.map(note => (
                    <li
                      key={note.code}
                      className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
                    >
                      {hasLabel(AMOUNT_NOTE_LABELS_AR, note.code)
                        ? AMOUNT_NOTE_LABELS_AR[note.code]
                        : "ملاحظة مسجلة على المبلغ."}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

type ItemDraft = {
  decision: ItemDecidable | null;
  amount: string;
  quantity: string;
  reason: string;
};
type ExistingDecision = ItemDecisionView["decisions"][number];
const ITEM_REASON_MIN = 10;
/** أرقام عربية-هندية إلى لاتينية، فيقبل الحقل ما يكتبه لوح الجوال العربي. */
const latinDigits = (value: string) =>
  value
    .trim()
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[٫,]/g, ".");
/** فاصل الآلاف كما يُعرض المبلغ (1,250.00)، والفاصلة الملتبسة ليست مبلغًا. */
const amountOfDraft = (value: string): number | null => parseAmountInput(value).value ?? null;
const draftOf = (existing: ExistingDecision | undefined): ItemDraft =>
  existing && existing.decision !== "pending"
    ? {
        decision: existing.decision,
        amount: existing.approvedAmount ?? "",
        quantity: existing.approvedQuantity === null ? "" : String(existing.approvedQuantity),
        reason: existing.decisionReason ?? "",
      }
    : { decision: null, amount: "", quantity: "", reason: "" };
/** أخطاء البند في الواجهة (الخادم يعيد الفحوص 7 إلى 9 نفسها؛ هنا للإرشاد فقط). */
function draftErrors(
  item: PackageItemSummary,
  draft: ItemDraft
): { amount: string | null; quantity: string | null; reason: string | null } {
  if (!draft.decision) return { amount: null, quantity: null, reason: null };
  const reason =
    draft.reason.trim().length < ITEM_REASON_MIN ? "اكتب سبب القرار (عشرة أحرف على الأقل)." : null;
  if (draft.decision !== "approved") return { amount: null, quantity: null, reason };
  const ceiling = itemAmountCeiling(item);
  const amount = amountOfDraft(draft.amount);
  const amountError =
    ceiling === null
      ? "لا مبلغ موثق للبند."
      : !draft.amount.trim()
        ? "اكتب المبلغ المعتمد للبند."
        : parseAmountInput(draft.amount).error === "ambiguous"
          ? AMOUNT_AMBIGUOUS_MESSAGE
          : amount === null || amount <= 0
            ? "اكتب المبلغ المعتمد للبند، أكبر من صفر وبخانتين عشريتين على الأكثر."
            : Math.round(amount * 100) > Math.round(ceiling * 100)
              ? "المبلغ المعتمد للبند أكبر من مبلغه الموثق."
              : null;
  const quantityText = latinDigits(draft.quantity);
  const quantity =
    quantityText === "" ? null : /^\d+$/.test(quantityText) ? Number(quantityText) : Number.NaN;
  const quantityError =
    quantity === null
      ? null
      : !Number.isInteger(quantity) || quantity > 1000
        ? "اكتب الكمية عددًا صحيحًا."
        : item.quantity !== null && quantity > item.quantity
          ? "الكمية المعتمدة للبند أكبر من كميته المعروضة."
          : null;
  return { amount: amountError, quantity: quantityError, reason };
}
const sameDraft = (left: ItemDraft, right: ItemDraft) =>
  left.decision === right.decision &&
  (left.decision !== "approved" ||
    (amountOfDraft(left.amount) === amountOfDraft(right.amount) &&
      latinDigits(left.quantity) === latinDigits(right.quantity))) &&
  left.reason.trim() === right.reason.trim();
const DECISION_STYLE: Record<ItemDecidable, string> = {
  approved: "border-brand-600 bg-brand-50 text-brand-950",
  rejected: "border-rose-600 bg-rose-50 text-rose-950",
  deferred: "border-amber-600 bg-amber-50 text-amber-950",
};

/** showErrors: أخطاء البند بعد محاولة التسجيل وحدها، ثم تتحدث مع الكتابة. */
function ItemCard({
  item,
  existing,
  draft,
  editable,
  showErrors,
  onChange,
}: {
  item: PackageItemSummary;
  existing: ExistingDecision | undefined;
  draft: ItemDraft | null;
  editable: boolean;
  showErrors: boolean;
  onChange: (draft: ItemDraft) => void;
}) {
  const id = React.useId();
  const debt = item.itemType === "debt";
  const rows: Array<[string, React.ReactNode]> = [];
  if (item.quantity !== null) rows.push(["الكمية", <Num value={item.quantity} />]);
  if (item.estimatedAmount !== null)
    rows.push(["التقدير", <MoneyText value={item.estimatedAmount} />]);
  if (item.quotedAmount !== null) rows.push(["عرض السعر", <MoneyText value={item.quotedAmount} />]);
  if (item.provenAmount !== null) rows.push(["المثبت", <MoneyText value={item.provenAmount} />]);
  if (debt && item.debtBalance !== null)
    rows.push(["رصيد الدين", <MoneyText value={item.debtBalance} />]);
  if (debt && item.debtSettlementAmount !== null)
    rows.push(["التسوية الموثقة", <MoneyText value={item.debtSettlementAmount} />]);
  if (item.insuranceCompensation !== null)
    rows.push(["تعويض التأمين", <MoneyText value={item.insuranceCompensation} />]);
  const errors = draft && showErrors ? draftErrors(item, draft) : null;
  const ceiling = itemAmountCeiling(item);
  const set = (patch: Partial<ItemDraft>) => draft && onChange({ ...draft, ...patch });
  const description = authoredText(item.description, "بند مسجل");
  return (
    <li data-item-card={item.id} className="rounded-xl border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-black">
          {hasLabel(ITEM_TYPE_LABELS_AR, item.itemType)
            ? ITEM_TYPE_LABELS_AR[item.itemType]
            : "بند"}
        </p>
        {existing !== undefined || editable ? (
          <span
            data-testid="item-decision-badge"
            className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-black text-slate-700"
          >
            {ITEM_DECISION_LABELS_AR[existing?.decision ?? "pending"]}
          </span>
        ) : null}
      </div>
      <p className="mt-1 break-words text-sm leading-6">
        <bdi>{description}</bdi>
      </p>
      {rows.length > 0 && (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-slate-500">{label}</dt>
              <dd className="font-bold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.counterpartyName && (
        <p className="mt-2 break-words text-sm">
          {debt
            ? BENEFIT_RECIPIENT_LABELS_AR.creditor
            : BENEFIT_RECIPIENT_LABELS_AR.service_provider}
          : <bdi className="font-bold">{item.counterpartyName}</bdi>
        </p>
      )}
      {existing && existing.decision === "approved" && !editable && (
        <p className="mt-2 text-sm font-bold">
          المبلغ المعتمد{" "}
          <span data-testid="item-decided-amount">
            <MoneyText value={existing.approvedAmount} />
          </span>
          {existing.approvedQuantity !== null && (
            <>
              {" "}
              · الكمية <Num value={existing.approvedQuantity} />
            </>
          )}
        </p>
      )}
      {existing?.decisionReason && !editable && (
        <details className="mt-2 text-xs text-slate-600">
          <summary className={`${touch} flex cursor-pointer items-center font-bold`}>
            سبب القرار
          </summary>
          <p className="mt-1 whitespace-pre-line break-words leading-6">
            {authoredText(existing.decisionReason, "سبب مسجل")}
          </p>
        </details>
      )}
      {editable && draft && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <div
            role="radiogroup"
            aria-label={`قرار البند: ${description}`}
            className="grid grid-cols-3 gap-2"
          >
            {ITEM_DECIDABLE.map(value => (
              <label
                key={value}
                className={`${touch} flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-2 text-sm font-black ${draft.decision === value ? DECISION_STYLE[value] : "border-slate-200 bg-white text-slate-800"}`}
              >
                <input
                  type="radio"
                  name={`item-${item.id}`}
                  value={value}
                  checked={draft.decision === value}
                  onChange={() => set({ decision: value })}
                  className="h-5 w-5 shrink-0 accent-brand-700"
                />
                {ITEM_DECISION_LABELS_AR[value]}
              </label>
            ))}
          </div>
          {draft.decision === "approved" && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor={`${id}-amount`} className="block text-xs font-bold">
                  المبلغ المعتمد (ريال)
                </label>
                <input
                  id={`${id}-amount`}
                  className={input}
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  value={draft.amount}
                  onChange={event => set({ amount: event.target.value })}
                  aria-invalid={errors?.amount ? true : undefined}
                  aria-describedby={errors?.amount ? `${id}-amount-error` : `${id}-ceiling`}
                />
                <p
                  id={`${id}-ceiling`}
                  data-testid="item-ceiling"
                  className="mt-1 text-xs text-slate-600"
                >
                  {ceiling === null ? (
                    "لا مبلغ موثق للبند."
                  ) : (
                    <>
                      الحد الموثق للبند <MoneyText value={ceiling} />
                    </>
                  )}
                </p>
                {errors?.amount && (
                  <p
                    id={`${id}-amount-error`}
                    role="alert"
                    className="mt-1 text-xs font-bold text-rose-800"
                  >
                    {errors.amount}
                  </p>
                )}
              </div>
              <div className="min-w-0">
                <label htmlFor={`${id}-quantity`} className="block text-xs font-bold">
                  الكمية المعتمدة
                </label>
                <input
                  id={`${id}-quantity`}
                  className={input}
                  inputMode="numeric"
                  dir="ltr"
                  autoComplete="off"
                  value={draft.quantity}
                  onChange={event => set({ quantity: event.target.value })}
                  aria-invalid={errors?.quantity ? true : undefined}
                  aria-describedby={errors?.quantity ? `${id}-quantity-error` : undefined}
                />
                {errors?.quantity && (
                  <p
                    id={`${id}-quantity-error`}
                    role="alert"
                    className="mt-1 text-xs font-bold text-rose-800"
                  >
                    {errors.quantity}
                  </p>
                )}
              </div>
            </div>
          )}
          {draft.decision && (
            <div className="mt-3">
              <label htmlFor={`${id}-reason`} className="block text-xs font-bold">
                سبب القرار *
              </label>
              <textarea
                id={`${id}-reason`}
                className={input}
                value={draft.reason}
                maxLength={1000}
                onChange={event => set({ reason: event.target.value })}
                aria-invalid={errors?.reason ? true : undefined}
                aria-describedby={errors?.reason ? `${id}-reason-error` : undefined}
              />
              {errors?.reason && (
                <p
                  id={`${id}-reason-error`}
                  role="alert"
                  className="mt-1 text-xs font-bold text-rose-800"
                >
                  {errors.reason}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * قسم «البنود»: بطاقة لكل بند من الحزمة المجمّدة، وللأعضاء للقراءة. ولمدير الجولة (itemDecision من الخادم) بعد الإغلاق
 * decision_ready وقبل T23: اختيار ثلاثي ومبلغ وسبب لكل بند، وشريط المجموع مقابل السقف وما صوّتت عليه اللجنة، و«سجّل قرار البنود» في
 * ActionBar بدرج تأكيد. يُرسل ما تغيّر عن القرار القائم وحده، والتصحيح قبل T23 نداء جديد.
 */
function ItemsSection({
  data,
  items,
  itemDecision,
  editable,
  onDone,
}: {
  data: RoundPackage;
  items: PackageItemSummary[];
  itemDecision: ItemDecisionView | undefined;
  editable: boolean;
  onDone: (message: string) => void;
}) {
  const decideItems = committeeClient().decideItems.useMutation();
  const existingOf = new Map(
    (itemDecision?.decisions ?? []).map(decision => [decision.itemId, decision] as const)
  );
  const [drafts, setDrafts] = useState<Record<number, ItemDraft>>(() =>
    Object.fromEntries(items.map(item => [item.id, draftOf(existingOf.get(item.id))]))
  );
  const [sheet, setSheet] = useState(false);
  const [key, renew] = useActionKey();
  const [failure, setFailure] = useState<Failure | null>(null);
  // لا خطأ قبل محاولة التسجيل؛ الضغط على الشريط بقرار ناقص يُظهر الأخطاء وينقل التركيز إلى أولها ولا يفتح الدرج.
  const [attempted, setAttempted] = useState(false);
  const changed = items.filter(item => {
    const draft = drafts[item.id];
    return draft?.decision && !sameDraft(draft, draftOf(existingOf.get(item.id)));
  });
  const invalid = changed.some(item =>
    Object.values(draftErrors(item, drafts[item.id])).some(Boolean)
  );
  let totalCents = 0;
  for (const item of items) {
    const draft = drafts[item.id];
    const existing = existingOf.get(item.id);
    if (editable && draft?.decision)
      totalCents +=
        draft.decision === "approved" ? Math.round((amountOfDraft(draft.amount) ?? 0) * 100) : 0;
    else if (existing?.decision === "approved")
      totalCents += Math.round(Number(existing.approvedAmount ?? 0) * 100);
  }
  const total = totalCents / 100;
  const cap = itemDecision?.capAmount ? Number(itemDecision.capAmount) : null;
  const recommended =
    data.package.recommendedAmount !== null &&
    Number.isFinite(Number(data.package.recommendedAmount))
      ? Number(data.package.recommendedAmount)
      : null;
  const overCap = cap !== null && totalCents > Math.round(cap * 100);
  const overRecommended = recommended !== null && totalCents > Math.round(recommended * 100);
  const blocked = !changed.length
    ? "اختر قرارًا لبند واحد على الأقل، أو عدّل قرارًا قائمًا."
    : invalid
      ? "أكمل مبلغ كل بند معتمد وسبب كل قرار."
      : null;
  const missing =
    attempted && invalid
      ? [
          ...(changed.some(item => draftErrors(item, drafts[item.id]).amount)
            ? ["مبلغ صحيح لكل بند معتمد"]
            : []),
          ...(changed.some(item => draftErrors(item, drafts[item.id]).quantity)
            ? ["كمية صحيحة"]
            : []),
          ...(changed.some(item => draftErrors(item, drafts[item.id]).reason)
            ? ["سبب كل قرار"]
            : []),
        ]
      : [];
  function attemptRecord() {
    setFailure(null);
    if (invalid) {
      setAttempted(true);
      setTimeout(() => {
        const field = document.querySelector<HTMLElement>(
          '[data-testid="items-section"] [aria-invalid="true"]'
        );
        field?.focus();
        field?.scrollIntoView?.({ block: "center" });
      }, 0);
      return;
    }
    setSheet(true);
  }
  async function submit() {
    if (blocked) return;
    setFailure(null);
    const payload = changed.map(item => {
      const draft = drafts[item.id];
      const quantity = latinDigits(draft.quantity);
      return {
        itemId: item.id,
        decision: draft.decision!,
        ...(draft.decision === "approved"
          ? {
              approvedAmount: amountOfDraft(draft.amount)!,
              ...(quantity ? { approvedQuantity: Number(quantity) } : {}),
            }
          : {}),
        reasonAr: draft.reason.trim(),
      };
    });
    try {
      await decideItems.mutateAsync({
        roundId: data.round.id,
        items: payload,
        idempotencyKey: key,
      });
      renew();
      setSheet(false);
      setAttempted(false);
      onDone("سُجّل قرار البنود.");
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل قرار البنود."));
    }
  }
  return (
    <>
      <details
        open={editable || undefined}
        data-testid="items-section"
        aria-label="البنود"
        className={`${card} group mt-3`}
      >
        <summary
          className={`${touch} flex cursor-pointer list-none items-center justify-between gap-2`}
        >
          <span className="font-black">البنود ({items.length})</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
            aria-hidden
          />
        </summary>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          السقف للمجموع لا لكل بند، ولا يتجاوز المبلغ المعتمد مبلغ البند الموثق.
        </p>
        {itemDecision && !itemDecision.allowed && itemDecision.reasonAr && (
          <p
            data-testid="items-decision-closed"
            role="status"
            className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold leading-6 text-slate-800"
          >
            {arabicSafeText(itemDecision.reasonAr, "قرار البنود غير متاح الآن.")}
          </p>
        )}
        <ul className="mt-3 grid gap-2">
          {items.map(item => (
            <ItemCard
              key={item.id}
              item={item}
              existing={
                itemDecision
                  ? (existingOf.get(item.id) ?? {
                      itemId: item.id,
                      decision: "pending",
                      approvedQuantity: null,
                      approvedAmount: null,
                      decisionReason: null,
                    })
                  : undefined
              }
              draft={editable ? (drafts[item.id] ?? null) : null}
              editable={editable}
              showErrors={attempted}
              onChange={draft => setDrafts(current => ({ ...current, [item.id]: draft }))}
            />
          ))}
        </ul>
        {itemDecision && (
          <div
            data-testid="items-total"
            role="status"
            className={`mt-3 rounded-xl p-3 text-sm font-bold leading-6 ${overCap || overRecommended ? "border border-rose-200 bg-rose-50 text-rose-950" : "bg-slate-50 text-slate-800"}`}
          >
            <p>
              مجموع المعتمد <MoneyText value={total} />
            </p>
            {cap !== null && (
              <p>
                سقف البرنامج <MoneyText value={cap} />
                {overCap && " · المجموع أكبر من السقف"}
              </p>
            )}
            {recommended !== null && (
              <p>
                المبلغ الذي صوّتت عليه اللجنة <MoneyText value={recommended} />
                {overRecommended && " · المجموع أكبر منه"}
              </p>
            )}
          </div>
        )}
      </details>
      {editable && (
        <>
          <ActionBar
            label="سجّل قرار البنود"
            onAction={attemptRecord}
            disabled={!changed.length}
            busy={decideItems.isPending}
            hint={blocked ?? undefined}
            missing={attempted ? missing : []}
          />
          <ActionSheet
            open={sheet}
            onOpenChange={setSheet}
            title="قرار البنود"
            description="راجع قرار كل بند قبل التسجيل. يمكن تصحيحه قبل اقتراح المنفعة بنداء جديد."
            stops={failure?.stops}
            audience="staff"
          >
            <ul
              data-testid="items-confirm-summary"
              className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm font-bold leading-6"
            >
              {changed.map(item => {
                const draft = drafts[item.id];
                return (
                  <li key={item.id}>
                    {hasLabel(ITEM_TYPE_LABELS_AR, item.itemType)
                      ? ITEM_TYPE_LABELS_AR[item.itemType]
                      : "بند"}{" "}
                    (<bdi>{authoredText(item.description, "بند مسجل")}</bdi>):{" "}
                    {ITEM_DECISION_LABELS_AR[draft.decision!]}
                    {draft.decision === "approved" && (
                      <>
                        {" "}
                        بمبلغ <MoneyText value={amountOfDraft(draft.amount)} />
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-sm font-bold">
              مجموع المعتمد بعد التسجيل <MoneyText value={total} />
            </p>
            <FailureNote failure={failure} inSheet />
            <button
              type="button"
              onClick={submit}
              disabled={Boolean(blocked) || decideItems.isPending}
              className={primary}
            >
              تأكيد قرار البنود
            </button>
          </ActionSheet>
        </>
      )}
    </>
  );
}

const positiveId = (value: string | null | undefined): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** معرّف طلب الجولة لإجراءي ما بعد الإغلاق (الإعادة للدراسة ورابط القرار): من committee.package وحده، ولا يُطلب إلا لجولة غير مفتوحة ولمن يدير الجولة أو يسجل القرار. */
function roundApplicationId(round: RoundPackage["round"], needed: boolean): number | null {
  return needed ? positiveId(String(round.applicationId)) : null;
}

function RoundBody({
  roundId,
  userId,
  canManage,
  canDecide,
}: {
  roundId: number;
  userId: number;
  canManage: boolean;
  canDecide: boolean;
}) {
  // كل قراءة للحزمة صف في sensitive_access_log، فلا إعادة جلب عند التركيز ولا محاولات تلقائية؛ التحديث بعد الأفعال أو بزر صريح.
  const query = committeeClient().package.useQuery(
    { roundId },
    { enabled: true, ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  if (query.isLoading) return <LoadingState label="جارٍ تحميل الجولة" />;
  if (query.error || !query.data)
    return (
      <ErrorState
        message={query.error?.message || "تعذر تحميل الجولة."}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  return (
    <RoundView
      data={query.data}
      refetch={query.refetch}
      userId={userId}
      canManage={canManage}
      canDecide={canDecide}
    />
  );
}

function RoundView({
  data,
  refetch,
  userId,
  canManage,
  canDecide,
}: {
  data: RoundPackage;
  refetch: () => Promise<unknown>;
  userId: number;
  canManage: boolean;
  canDecide: boolean;
}) {
  const [sheet, setSheet] = useState<"close" | "tiebreak" | "return" | null>(null);
  const [notice, setNotice] = useState<{ text: string; zone: "member" | "chair" } | null>(null);
  const refresh = (message?: string, zone: "member" | "chair" = "chair") => {
    setNotice(message ? { text: message, zone } : null);
    void refetch();
  };
  const noticeEl = (zone: "member" | "chair") =>
    notice?.zone === zone ? (
      <p
        role="status"
        className="mt-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold text-brand-950"
      >
        {notice.text}
      </p>
    ) : null;
  const { round, me } = data;
  // الإلغاء: جولة ملغاة، أو جولة مفتوحة نُسخت حزمتها. أما الجولة المغلقة ذات الحزمة المنسوخة فأُغلقت طبيعيًا: ملاحظة محايدة بلا قرار عليها.
  const superseded = Boolean(data.package.supersededAt);
  const voided = round.status === "voided" || (round.status === "open" && superseded);
  const supersededAfterClose = round.status === "closed" && superseded;
  const open = round.status === "open" && !superseded;
  const recusal = me.recusal ?? "none";
  const applicationId = roundApplicationId(round, !open && (canManage || canDecide));
  // participants لا يعيدها الخادم إلا للرئيس المدير (القاعدة 12)، والصلاحية شرط إضافي في الواجهة.
  const participants = canManage ? data.participants : undefined;
  const voteGate =
    me.attendance !== "present"
      ? "سجّل حضورك أولًا."
      : !me.disclosedAt
        ? "أفصح عن تعارض المصالح أولًا."
        : null;
  // قرار البنود: itemDecision يعيده الخادم لمدير الجولة وحده، والتحرير بعد الإغلاق decision_ready وقبل T23 (allowed من الخادم).
  const items = data.package.items ?? [];
  const itemDecision = canManage ? data.itemDecision : undefined;
  const itemsEditable =
    Boolean(itemDecision?.allowed) &&
    round.status === "closed" &&
    round.outcome === "decision_ready" &&
    !superseded;
  const itemsKey = JSON.stringify([itemDecision?.allowed ?? null, itemDecision?.decisions ?? []]);
  // الرئيس المدير: الشريط السفلي للإغلاق متى لم يكن شريط الصوت قائمًا (متنحٍّ أو صوّت)، وإلا فللصوت وحده (شريط واحد) ويبقى زر الإغلاق في اللوحة.
  const memberStep = open && recusal === "none";
  const closeInBar = Boolean(participants) && open && (!memberStep || me.myVote !== null);
  return (
    <div>
      <PackageHeader data={data} />
      {voided && (
        <p
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-black leading-6 text-amber-950"
        >
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          تغيّرت بيانات الطلب، أُلغيت هذه الجولة. لا يُقبل عليها صوت، ويُعاد العرض بملف عرض جديد.
        </p>
      )}
      {supersededAfterClose && (
        <p
          data-testid="superseded-after-close"
          role="status"
          className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-bold leading-6 text-slate-800"
        >
          {round.outcome === "returned_to_research"
            ? "أُعيد الطلب للدراسة بعد هذه الجولة، فلا يُسجَّل قرار على ملف العرض فيها. يكمل الباحث الدراسة ثم يُحال الطلب بملف عرض جديد وجولة جديدة."
            : "استُبدل ملف العرض في هذه الجولة بملف أحدث بعد إغلاقها، فلا يُسجَّل عليه قرار. يلزم إحالة جديدة وجولة جديدة."}
        </p>
      )}
      <RoundResult
        data={data}
        applicationId={applicationId}
        canDecide={canDecide}
        superseded={superseded}
      />
      {open && recusal !== "none" && (
        <p
          data-testid="recused-notice"
          className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-bold leading-6 text-slate-800"
        >
          أنت {RECUSAL_LABELS_AR[recusal]} في هذه الجولة، فلا تصوّت فيها.
        </p>
      )}
      {noticeEl("member")}
      {memberStep && (
        <>
          {me.attendance !== "present" && (
            <AttendanceStep
              roundId={round.id}
              userId={userId}
              onDone={() => refresh("سُجّل حضورك.", "member")}
            />
          )}
          {!me.disclosedAt && (
            <DisclosureStep roundId={round.id} onDone={() => refresh("سُجّل الإفصاح.", "member")} />
          )}
          <VoteSection
            data={data}
            gate={voteGate}
            barFree={!closeInBar}
            onDone={() => refresh("سُجّل صوتك.", "member")}
          />
        </>
      )}
      <PackageSummary pkg={data.package} defaultOpen={!memberStep} />
      <PackageFigures pkg={data.package} />
      {noticeEl("chair")}
      {items.length > 0 && (
        <ItemsSection
          key={itemsKey}
          data={data}
          items={items}
          itemDecision={itemDecision}
          editable={itemsEditable}
          onDone={message => refresh(message)}
        />
      )}
      {participants && (
        <ChairPanel
          data={data}
          participants={participants}
          onDone={() => refresh()}
          onClose={() => setSheet("close")}
          onTiebreak={() => setSheet("tiebreak")}
          onReturn={() => setSheet("return")}
          canReturn={!open && applicationId !== null && round.outcome !== "returned_to_research"}
          closeInBar={closeInBar}
        />
      )}
      {closeInBar && <ActionBar label="إغلاق الجولة" onAction={() => setSheet("close")} />}
      {participants && (
        <>
          <CloseSheet
            open={sheet === "close"}
            onOpenChange={value => setSheet(value ? "close" : null)}
            roundId={round.id}
            onDone={() => refresh("أُغلقت الجولة.")}
          />
          {round.castingVoteEnabled && (
            <TiebreakSheet
              open={sheet === "tiebreak"}
              onOpenChange={value => setSheet(value ? "tiebreak" : null)}
              roundId={round.id}
              onDone={() => refresh("سُجّل صوت الترجيح.")}
            />
          )}
          {applicationId !== null && (
            <ReturnSheet
              key={applicationId}
              open={sheet === "return"}
              onOpenChange={value => setSheet(value ? "return" : null)}
              applicationId={applicationId}
              onDone={() => refresh("أُعيد الطلب للدراسة.")}
            />
          )}
        </>
      )}
      <ActionBarSpacer />
    </div>
  );
}

export default function CommitteeRound() {
  const { user, loading, isAuthenticated } = useAuth();
  const [, params] = useRoute("/committee/round/:id");
  const roundId = positiveId(params?.id);
  const allowed = hasAnyPermission(user, ["committee.vote", "committee.session.manage"]);
  // اسم اللجنة من إعدادات الجهة («اسم اللجنة») يظهر في كل صفحات اللجنة؛ الافتراضي «اللجنة» فلا يتغير النص بلا ضبط.
  const { committeeAr } = useOrganizationTerms();
  return (
    <PageShell
      title={`جولة تصويت ${committeeAr}`}
      subtitle="ملف العرض الثابت، والإفصاح عن تعارض المصالح، وتسجيل الصوت."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle={`هذه الصفحة لأعضاء ${committeeAr}`}
        forbiddenDetail="لا يحمل حسابك صلاحية التصويت في اللجنة أو إدارة جولاتها."
        home={homePathFor(user)}
      >
        {roundId === null || !user ? (
          <p
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-900"
          >
            رقم الجولة غير صحيح.
          </p>
        ) : (
          <RoundBody
            key={roundId}
            roundId={roundId}
            userId={(user as { id: number }).id}
            canManage={hasPermission(user, "committee.session.manage")}
            canDecide={hasPermission(user, "decision.record")}
          />
        )}
      </AccessGate>
    </PageShell>
  );
}
