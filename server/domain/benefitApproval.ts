/**
 * سلسلة المنفعة بعد القرار (T23 إلى T26، والقاعدتان 1 و4).
 * - الدوال النقية القديمة (nextBenefitApprovalOrder وbenefitApprovalProgress) باقية كما هي.
 * - معالجات البطاقات T23 وT24 وT25 وT26 يشغلها المنفّذ داخل معاملته (server/workflow/executor.ts)، فلا تكتب state ولا المحاور
 *   خارج patch، ولا dataRevision.
 * - الاعتماد بثلاث نتائج: اعتماد (T25، مرتبط ببصمة الاقتراح المعروض)، وإعادة للمقترح أو رفض (T26) بسبب مكتوب.
 * - إعادة فتح القرار (T22، decisionWorkflow.ts) تبطل الاقتراحات النشطة بـ invalidateActiveProposals من هنا.
 * لا ينشئ أي إجراء هنا أمر صرف أو دفعة أو تحويلًا: بوابة الصرف (disbursementGate.ts) نقطة امتداد لوحدة الصرف (معطّلة في هذا الإصدار).
 * وصل الالتزامات بكاتبها الوحيد server/workflow/commitments.ts: T23 يكتب pending_approval لطلب
 * له أسرة، وT25 المكتمل approved، وT24 بالرفض وT26 وT22 released. proposalDecisionCodes لكل رموز الحجب المختومة.
 * benefitProposalPlan: للأنواع الأربعة الجديدة وسقف المعروض، وختم pendingDecisionCodes ومستوى الاعتماد من المبلغ المقترح
 * وشروط الصرف في البصمة والعمود، وملاحظة السقف في حدث T23. يقرأ application_items قراءة فقط.
 */
import { and, desc, eq, inArray, isNull, like } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  applicationBenefitProposals,
  applicationDecisions,
  applicationEvaluations,
  applicationItems,
  benefitProposalApprovals,
  benefitRules,
  caseStudyTasks,
  committeeVotes,
  criteriaPolicyVersions,
  deliberationPackages,
  institutionalDecisions,
  supportTypes,
} from "../../drizzle/schema";
import { needKeyFor } from "@shared/workflow/household";
import {
  approveCommitment,
  releaseCommitments,
  writePendingCommitment,
} from "../workflow/commitments";
import {
  approvalsRequiredFor,
  grantFromProposals,
  type ProposalForGrant,
} from "@shared/workflow/legacyState";
import type { GrantStatus } from "@shared/workflow/axes";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  isSystemContext,
  WorkflowStopError,
  type ActorContext,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import { ensureEffectTask } from "../workflow/effectTasks";
import { activeWorkflowFeatures } from "../workflow/featureFlags";
import { activeCommitmentsTotal } from "../workflow/commitments";
import {
  belowAmountMinimum,
  HALF_ORDERS,
  type AmountApprovalTier,
  type HalfOrder,
} from "@shared/workflow/benefitRules";
import type { AmountPolicyV2 } from "../rules/v2/evaluate";
import {
  amountPolicyOf,
  calculateBenefit,
  classificationAmount,
  committeePresentedAmount,
  gapAfterInsurance,
  proposedAmountWithinCap,
  stampedDecisionCodes,
  usesPresentedCeiling,
  type BenefitCalculation,
} from "./benefitProposal";
import {
  applicationPartyConflictError,
  benefitApprovalError,
  benefitReviewError,
  type SodExceptionScope,
} from "./separationOfDuties";
import { decisionBlocksAutomation } from "./decisionRegister";
import {
  amountDecisionCodesOf,
  classificationOutputOf,
  disbursementConditionsOf,
  proposalContentHash,
  tableAmountFromOutputs,
  type ProposalHashInput,
} from "./deliberation/packageHash";

export type BenefitApprovalLike = { approvalOrder: number; approvedByUserId: number };

export function nextBenefitApprovalOrder(
  approvals: BenefitApprovalLike[],
  actorUserId: number,
  requiredApprovals = 2
): number | string {
  if (approvals.some(item => item.approvedByUserId === actorUserId))
    return "لا يجوز للمستخدم نفسه تسجيل الاعتمادين؛ يلزم اعتمادان مستقلان.";
  if (approvals.length >= requiredApprovals)
    return requiredApprovals === 1
      ? "اكتمل الاعتماد المطلوب لهذا الاقتراح. لا ينشئ ذلك أمر صرف أو دفعة."
      : "اكتمل سجل الاعتمادين لهذا الاقتراح. لا ينشئ ذلك أمر صرف أو دفعة.";
  return approvals.length + 1;
}

export function benefitApprovalProgress(approvals: BenefitApprovalLike[], requiredApprovals = 2) {
  return {
    recorded: approvals.length,
    required: requiredApprovals,
    complete: approvals.length >= requiredApprovals,
  };
}

// ---------------------------------------------------------------------------------------------
// دوال نقية
// ---------------------------------------------------------------------------------------------

/** نتيجتا القرار اللتان تفتحان سلسلة المنفعة (T23). */
export const APPROVAL_DECISION_RESULTS = ["approved", "exception_approved"] as const;
export const isApprovalDecision = (result: string | null | undefined): boolean =>
  (APPROVAL_DECISION_RESULTS as readonly string[]).includes(result ?? "");

/** الاقتراح النشط: بانتظار المراجعة أو مراجَع بانتظار الاعتماد أو معتمد. */
export const ACTIVE_PROPOSAL_STATUSES = ["proposed", "approved"] as const;

/** سبب إبطال الاقتراحات عند إعادة فتح القرار (T22). */
export const REOPEN_INVALIDATION_REASON = "decision_reopened";

/** مفتاح أثر مهمة الإعادة للمقترح (T26)، فلا تتكرر لاقتراح واحد، وتُغلق عند اقتراح جديد أو إعادة فتح. */
export const BENEFIT_RETURN_TASK_PREFIX = "benefit_return:";
export const benefitReturnTaskKey = (proposalId: number) =>
  `${BENEFIT_RETURN_TASK_PREFIX}${proposalId}`;

/** أنماط مبلغ تشترط مبلغًا قررته اللجنة (recommendedAmount): غيابه يرفض T23 بـ missing_data. */
export const COMMITTEE_AMOUNT_BENEFIT_TYPES = [
  "committee_amount_within_cap",
  "gap_after_insurance",
  "table_lookup",
] as const;
/** نمط الإيجار التصنيفي: لا اقتراح مالي ما دام أحد رمزَي القرار rent-cap وrent-half-order مفتوحًا. */
export const CLASSIFICATION_BENEFIT_TYPE = "classification_conditional";
export const CLASSIFICATION_DECISION_CODES = ["rent-cap", "rent-half-order"] as const;

/** نص المبلغ بخانتين كما يعيده decimal(12,2). */
export const moneyText = (value: number | string | null | undefined): string | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(2) : null;
};

/** بصمة الاقتراح المعروض: proposalContentHash من packageHash.ts وحدها، فلا تختلف بين T23 وT25 والواجهة. */
export type { ProposalHashInput };
export const proposalHashOf = (proposal: ProposalHashInput): string =>
  proposalContentHash(proposal);

/**
 * T23 amount_within_presented: المبلغ لا يتجاوز ما قررته اللجنة (recommendedAmount في الحزمة، أو tableAmount المجمّد في النفقة).
 * وإن غاب ذلك المبلغ في نمط يشترطه يُرفض. القرارات القديمة (basis = legacy، بلا حزمة) لا مبلغ معروض لها، فيحكمها السقف وحده.
 */
export function presentedAmountError(input: {
  amount: number;
  presentedAmount: string | number | null;
  benefitType: string;
}): {
  stop: Extract<StopReasonCode, "amount_exceeds_presented" | "missing_data">;
  message: string;
} | null {
  const presented =
    input.presentedAmount === null || input.presentedAmount === undefined
      ? null
      : Number(input.presentedAmount);
  if (presented === null || !Number.isFinite(presented)) {
    if ((COMMITTEE_AMOUNT_BENEFIT_TYPES as readonly string[]).includes(input.benefitType))
      return {
        stop: "missing_data",
        message:
          "لا يوجد مبلغ قررته اللجنة في ملف العرض، وهذا النمط يشترطه. يُعاد العرض بمبلغ موصى به.",
      };
    return null;
  }
  if (input.amount > presented)
    return {
      stop: "amount_exceeds_presented",
      message: `المبلغ المقترح يتجاوز ما قررته اللجنة (${presented.toFixed(2)}). عدّل المبلغ ضمنه.`,
    };
  return null;
}

/** محور المنحة بعد كتابة الخطوة (grantFromProposals بالربط نفسه في 0017 و0018). */
export function grantFor(
  proposals: ReadonlyArray<{
    status: string;
    approvalCount: number;
    dualApprovalRequired: number | null;
  }>
): GrantStatus {
  return grantFromProposals(
    proposals.map((item): ProposalForGrant => ({
      status: item.status as ProposalForGrant["status"],
      approvalCount: item.approvalCount,
      approvalsRequired: approvalsRequiredFor(item.dualApprovalRequired),
    }))
  );
}

// ---------------------------------------------------------------------------------------------
// قراءات داخل القفل (يستوردها entryChecks.ts والمعالجات)
// ---------------------------------------------------------------------------------------------

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const stop = (stops: StopReasonCode[], message?: string, decisionCode?: string): never => {
  throw new WorkflowStopError(stops, { message, decisionCode });
};
const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
const requireApp = (app: LockedApplication | null): LockedApplication => {
  if (!app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "خطوة المنفعة تحتاج صفًا مقفلًا.",
    });
  return app;
};
function humanActorId(actor: ActorContext): number {
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  return actor.user.id;
}

export type ProposalRow = typeof applicationBenefitProposals.$inferSelect;

/**
 * كل رموز الحجب المختومة على الاقتراح: pendingDecisionCodes (json) إن كانت مصفوفة نصوص، وإلا [pendingDecisionCode]
 * للصف القديم، وإلا []. العنصر غير النصي أو الفارغ يُتجاهل، والتكرار يُحذف بترتيب الظهور. T25 (pendingDecisionNotBlocking) يفحصها كلها.
 */
export function proposalDecisionCodes(
  proposal: Pick<ProposalRow, "pendingDecisionCode" | "pendingDecisionCodes">
): string[] {
  const stored = proposal.pendingDecisionCodes;
  if (Array.isArray(stored))
    return Array.from(
      new Set(
        stored.filter((code): code is string => typeof code === "string" && code.trim() !== "")
      )
    );
  return proposal.pendingDecisionCode ? [proposal.pendingDecisionCode] : [];
}

async function registerRowOf(tx: Tx, code: string) {
  const rows = await tx
    .select({
      status: institutionalDecisions.status,
      blocksAutomation: institutionalDecisions.blocksAutomation,
      effectiveFrom: institutionalDecisions.effectiveFrom,
    })
    .from(institutionalDecisions)
    .where(eq(institutionalDecisions.code, code))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * هل يحجب بند السجل الأتمتة الآن؟: بتعريف السجل نفسه decisionBlocksAutomation، فالبند المفتوح الذي جعلته
 * الإدارة غير حاجب (setBlocking = 0، مسار دراسة بشرية) لا يحجب، ويبقى رمزه ظاهرًا. والبند الغائب من السجل حاجب (تصرف آمن).
 */
export async function decisionCodeOpen(tx: Tx, code: string, now: Date): Promise<boolean> {
  const row = await registerRowOf(tx, code);
  return row ? decisionBlocksAutomation(row, now) : true;
}

/** حالة رمز القرار للعرض: blocking (يحجب)، أو released (غير محسوم أفرجت عنه الإدارة)، أو resolved (محسوم ساري أو مستبدل). */
export type DecisionCodeStatus = "blocking" | "released" | "resolved";
export async function decisionCodeStatus(
  tx: Tx,
  code: string,
  now: Date
): Promise<DecisionCodeStatus> {
  const row = await registerRowOf(tx, code);
  if (!row || decisionBlocksAutomation(row, now)) return "blocking";
  return row.status === "resolved" || row.status === "superseded" ? "resolved" : "released";
}

/**
 * هل البند غير محسوم: كل ما ليس resolved بتعريف decisionCodeStatus نفسه، أي غائب أو مفتوح (حاجب أو أفرجت عنه الإدارة) أو حسم
 * لم يسرِ بعد. لبوابة الإيجار في T23 وحدها: الإفراج بـ setBlocking لا يكفي لاقتراح مبلغ إيجار بلا سقف، فلا يرتفع الحجب إلا بالحسم.
 * المستبدل محسوم: لا يصير البند superseded إلا من resolved بحسم أحدث يحل محله، فلا يعيد الاستبدال حجب الإيجار، ويتفق
 * هذا مع مؤشر الأتمتة (loadDecisionCodeStatuses وautomationBlockingCodes).
 */
export async function decisionCodeUnresolved(tx: Tx, code: string, now: Date): Promise<boolean> {
  return (await decisionCodeStatus(tx, code, now)) !== "resolved";
}

/** IDOR: معرّف الاقتراح من المدخل يُحمَّل بقفل، ويجب أن يخص الطلب المقفل، وإلا FORBIDDEN. */
export async function proposalForApplication(
  tx: Tx,
  proposalId: unknown,
  applicationId: number
): Promise<ProposalRow | null> {
  const id =
    typeof proposalId === "number" && Number.isInteger(proposalId) && proposalId > 0
      ? proposalId
      : null;
  if (!id) return null;
  const rows = await tx
    .select()
    .from(applicationBenefitProposals)
    .where(eq(applicationBenefitProposals.id, id))
    .limit(1)
    .for("update");
  const proposal = rows[0] ?? null;
  if (proposal && proposal.applicationId !== applicationId)
    throw forbidden("اقتراح المنفعة لا يخص هذا الطلب.");
  return proposal;
}

/** القرار الساري للطلب، وحزمته إن كان قرار لجنة. */
export async function currentDecisionWithPackage(
  tx: Tx,
  app: Pick<LockedApplication, "currentDecisionId">
) {
  if (!app.currentDecisionId) return { decision: null, pkg: null };
  const decisions = await tx
    .select()
    .from(applicationDecisions)
    .where(eq(applicationDecisions.id, app.currentDecisionId))
    .limit(1);
  const decision = decisions[0] ?? null;
  const pkg = decision?.packageId
    ? ((
        await tx
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, decision.packageId))
          .limit(1)
      )[0] ?? null)
    : null;
  return { decision, pkg };
}

export type BenefitProposalPlan = {
  rule: typeof benefitRules.$inferSelect;
  calculation: BenefitCalculation;
  amount: number | null;
  /** أول خلل في المبلغ قبل المقارنة بما قررته اللجنة (السقف، أو مبلغ مطلوب من الدارس، أو تصنيف لا يستحق بلا مبلغ قررته اللجنة). */
  amountIssue: {
    stop: Extract<
      StopReasonCode,
      "amount_exceeds_presented" | "amount_below_minimum" | "missing_data"
    >;
    message: string;
  } | null;
  decision: typeof applicationDecisions.$inferSelect | null;
  pkg: typeof deliberationPackages.$inferSelect | null;
  /** السقف الأعلى للاقتراح: ما قررته اللجنة أو ناتج النوع، بحسب نوع القاعدة. */
  presentedAmount: string | null;
  tableAmount: string | null;
  /** مخرجات تقييم الحزمة (outputs) كما هي، ومعاملات المبلغ للنسخة المثبتة (ruleSchema.amountPolicy، للنفقة الجدولية وحدها). */
  outputs: unknown;
  amountPolicy: AmountPolicyV2 | null;
};

const decimalNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
export const NOT_ELIGIBLE_NO_AMOUNT_MESSAGE =
  "التصنيف لا يستحق؛ لا يُقترح مبلغ إلا بمبلغ قررته اللجنة.";
const NO_CLASSIFICATION_MESSAGE =
  "لا تصنيف إيجار صالح أو لا قيمة عقد موثقة في تقييم ملف العرض؛ لا يُحسب مبلغ إلا بمبلغ قررته اللجنة.";
const NO_PROVEN_LOSS_MESSAGE = "لا بند خسارة حادث بمبلغ مثبت؛ لا يُحسب الفارق بعد التأمين.";
const halfOrderOf = (formulaSchema: unknown): HalfOrder | null => {
  const value = record(formulaSchema).halfOrder;
  return (HALF_ORDERS as readonly unknown[]).includes(value) ? (value as HalfOrder) : null;
};

/**
 * خطة T23 (يستعملها فحص amount_within_presented والمعالج وcapCheckEntry، فلا يختلف الحساب بينهم): القاعدة والحساب والمبلغ، والمعروض على اللجنة.
 * null: لا نسخة مثبتة أو لا قاعدة منفعة (يوقفه legacy_benefit_guards). الأنواع:
 *  - table_lookup: المحسوب tableAmount من تقييم الحزمة، والمعروض الأقل بين recommendedAmount والجدولي (الخلية حد أعلى)، وبلا جدولي الموصى به.
 *  - classification_conditional: المعامل × الأقل بين العقد والسقف بترتيب النصف، والمعروض recommendedAmount أو المحسوب. وحجب الريال
 *    حتى حسم في فحص classification_amount_blocked (decisionCodeUnresolved).
 *  - committee_amount_within_cap: المعروض الأقل بين مجموع بنود جولة القرار الساري المعتمدة والموصى به، أو الموصى به.
 *  - gap_after_insurance: المحسوب الفارق بعد التأمين، والمعروض الأقل بين الموصى به (إلزامي) والفارق.
 * الأنواع الأربعة يحكم المعروضُ سقفَ اقتراحها مع سقف القاعدة، لا ناتج القاعدة بعد السقف. والنفقة لا تتجاوز خليتها.
 */
export async function benefitProposalPlan(
  tx: Tx,
  app: LockedApplication,
  input: { proposedAmount?: unknown }
): Promise<BenefitProposalPlan | null> {
  if (!app.selectedPolicyVersionId) return null;
  const rules = await tx
    .select()
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, app.selectedPolicyVersionId))
    .limit(1);
  const rule = rules[0];
  if (!rule) return null;
  const benefitType = String(rule.benefitType);
  const capAmount = rule.capAmount === null ? null : Number(rule.capAmount);
  const policyData = record(app.verifiedData ?? app.applicantData);
  const { decision, pkg } = await currentDecisionWithPackage(tx, app);
  const [evaluation] = pkg
    ? await tx
        .select({ outputs: applicationEvaluations.outputs })
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.id, pkg.evaluationId))
        .limit(1)
    : [];
  const outputs = evaluation?.outputs ?? null;
  const [version] =
    benefitType === "table_lookup"
      ? await tx
          .select({ ruleSchema: criteriaPolicyVersions.ruleSchema })
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
          .limit(1)
      : [];
  const amountPolicy = version ? amountPolicyOf(version.ruleSchema) : null;
  // الجدولي من الحزمة المجمّدة (T13 يكتبه من المخرج نفسه)، وللنفقة الجدولية من مخرج تقييم الحزمة إن غاب عمود الحزمة.
  const tableAmount =
    pkg?.tableAmount ?? (benefitType === "table_lookup" ? tableAmountFromOutputs(outputs) : null);
  const recommended = pkg?.recommendedAmount ?? null;
  const capped = (value: number | null): BenefitCalculation =>
    value === null
      ? {
          calculatedAmount: null,
          cappedAmount: null,
          capApplied: false,
          needsCaseworkerAmount: true,
        }
      : {
          calculatedAmount: value,
          cappedAmount: capAmount === null ? value : Math.min(value, capAmount),
          capApplied: capAmount !== null && value > capAmount,
          needsCaseworkerAmount: false,
        };

  let calculation: BenefitCalculation;
  let presentedAmount: string | null = recommended ?? tableAmount;
  let typeIssue: BenefitProposalPlan["amountIssue"] = null;
  if (benefitType === "table_lookup") {
    calculation = capped(decimalNumber(tableAmount));
    // الخلية حد أعلى، فالمعروض الأقل بين توصية اللجنة والجدولي. وبلا جدولي
    // (committee_determined أو estimate_unapproved) يبقى الموصى به. فلا تفك توصيةٌ فوق خلية دون 1,200 حجزَ.
    const tableNumber = decimalNumber(tableAmount);
    const recommendedNumber = decimalNumber(recommended);
    presentedAmount =
      tableNumber === null
        ? recommended
        : Math.min(recommendedNumber ?? tableNumber, tableNumber).toFixed(2);
  } else if (benefitType === CLASSIFICATION_BENEFIT_TYPE) {
    const classification = classificationOutputOf(outputs)?.value ?? null;
    const computed = classificationAmount({
      classification,
      sourceValue: policyData[rule.sourceFieldKey ?? ""],
      capAmount,
      halfOrder: halfOrderOf(rule.formulaSchema),
    });
    calculation = computed
      ? {
          calculatedAmount: computed.calculatedAmount,
          cappedAmount: computed.cappedAmount,
          capApplied: computed.capApplied,
          needsCaseworkerAmount: false,
        }
      : capped(null);
    presentedAmount = recommended ?? moneyText(computed?.cappedAmount);
    if (recommended === null && classification === "not_eligible")
      typeIssue = { stop: "missing_data", message: NOT_ELIGIBLE_NO_AMOUNT_MESSAGE };
    else if (recommended === null && !computed)
      typeIssue = { stop: "missing_data", message: NO_CLASSIFICATION_MESSAGE };
  } else if (benefitType === "committee_amount_within_cap") {
    calculation = capped(null);
    const items = decision?.roundId
      ? await tx
          .select({
            decision: applicationItems.decision,
            approvedAmount: applicationItems.approvedAmount,
            decidedInRoundId: applicationItems.decidedInRoundId,
            removedAt: applicationItems.removedAt,
          })
          .from(applicationItems)
          .where(
            and(
              eq(applicationItems.applicationId, app.id),
              eq(applicationItems.decidedInRoundId, decision.roundId),
              isNull(applicationItems.removedAt)
            )
          )
      : [];
    presentedAmount = committeePresentedAmount({
      recommendedAmount: recommended,
      roundId: decision?.roundId ?? null,
      items,
    });
  } else if (benefitType === "gap_after_insurance") {
    const items = await tx
      .select({
        itemType: applicationItems.itemType,
        provenAmount: applicationItems.provenAmount,
        insuranceCompensation: applicationItems.insuranceCompensation,
        removedAt: applicationItems.removedAt,
      })
      .from(applicationItems)
      .where(
        and(
          eq(applicationItems.applicationId, app.id),
          eq(applicationItems.itemType, "incident_loss"),
          isNull(applicationItems.removedAt)
        )
      );
    const gap = gapAfterInsurance(items);
    calculation = capped(gap);
    const recommendedNumber = decimalNumber(recommended);
    // الموصى به إلزامي، فبلا موصى به لا معروض (missing_data في presentedAmountError).
    presentedAmount =
      recommendedNumber === null
        ? null
        : gap === null
          ? null
          : Math.min(recommendedNumber, gap).toFixed(2);
    if (recommendedNumber !== null && gap === null)
      typeIssue = { stop: "missing_data", message: NO_PROVEN_LOSS_MESSAGE };
  } else {
    calculation = calculateBenefit(
      {
        benefitType: rule.benefitType,
        fixedAmount: rule.fixedAmount === null ? null : Number(rule.fixedAmount),
        percentageRate: rule.percentageRate === null ? null : Number(rule.percentageRate),
        sourceFieldKey: rule.sourceFieldKey,
        capAmount,
      },
      policyData
    );
  }
  const requested =
    typeof input.proposedAmount === "number" && Number.isFinite(input.proposedAmount)
      ? input.proposedAmount
      : null;
  // بلا مبلغ من الدارس يُقترح ناتج القاعدة بعد السقف إن وُجد. وcommittee_amount_within_cap بلا ناتج: لا يفرض النظام مبلغًا.
  const amount = requested ?? calculation.cappedAmount;
  let amountIssue: BenefitProposalPlan["amountIssue"] = typeIssue;
  if (!amountIssue && amount === null)
    amountIssue = {
      stop: "missing_data",
      message: "تحتاج هذه القاعدة إلى مبلغ مقترح من الدارس؛ لا تحسب المنصة مبلغًا تلقائيًا.",
    };
  else if (!amountIssue && amount !== null) {
    const capIssue = proposedAmountWithinCap({
      amount,
      cappedAmount: usesPresentedCeiling(benefitType) ? null : calculation.cappedAmount,
      capAmount,
    });
    if (capIssue) amountIssue = { stop: "amount_exceeds_presented", message: capIssue };
    // لا نفقة دون الحد الأدنى في النسخة، ولو أوصت اللجنة بأقل من الخلية.
    else if (
      benefitType === "table_lookup" &&
      amountPolicy &&
      belowAmountMinimum(amount, amountPolicy.minimumAmount)
    )
      amountIssue = {
        stop: "amount_below_minimum",
        message: `لا تُعتمد نفقة دون الحد الأدنى في المعيار (${Number(amountPolicy.minimumAmount).toFixed(2)})؛ لا يُرفع المبلغ إليه ولا يُقترح أقل منه.`,
      };
  }
  return {
    rule,
    calculation,
    amount,
    amountIssue,
    decision,
    pkg,
    presentedAmount,
    tableAmount,
    outputs,
    amountPolicy,
  };
}

/**
 * رمز قرار غير محسوم على مبلغ الاقتراح: من مخرج المبلغ في تقييم الحزمة (v2)، إن لم يُحسم في السجل. يُختم ولو أفرجت عنه الإدارة
 * (الحالة released وملاحظة تبقيان، وإعادة الحجب تحجب T25 من جديد)؛ والحجب نفسه يقرره decisionCodeOpen في T25 وحده.
 */
export async function pendingAmountDecisionCode(
  tx: Tx,
  pkg: Pick<typeof deliberationPackages.$inferSelect, "evaluationId"> | null,
  now: Date
): Promise<string | null> {
  if (!pkg) return null;
  const rows = await tx
    .select({ outputs: applicationEvaluations.outputs })
    .from(applicationEvaluations)
    .where(eq(applicationEvaluations.id, pkg.evaluationId))
    .limit(1);
  const amount = record(record(rows[0]?.outputs).amount);
  const code =
    typeof amount.pendingDecisionCode === "string" && amount.pendingDecisionCode
      ? amount.pendingDecisionCode
      : null;
  return code && (await decisionCodeStatus(tx, code, now)) !== "resolved" ? code : null;
}

/** المنحة من الاقتراحات واعتماداتها كما هي داخل المعاملة الآن (بعد كتابة الخطوة). */
export async function grantAfterWrites(tx: Tx, applicationId: number): Promise<GrantStatus> {
  const proposals = await tx
    .select({
      id: applicationBenefitProposals.id,
      status: applicationBenefitProposals.status,
      dualApprovalRequired: benefitRules.dualApprovalRequired,
    })
    .from(applicationBenefitProposals)
    .leftJoin(benefitRules, eq(benefitRules.id, applicationBenefitProposals.benefitRuleId))
    .where(eq(applicationBenefitProposals.applicationId, applicationId));
  const ids = proposals.map(item => item.id);
  const approvals = ids.length
    ? await tx
        .select({ proposalId: benefitProposalApprovals.proposalId })
        .from(benefitProposalApprovals)
        .where(inArray(benefitProposalApprovals.proposalId, ids))
    : [];
  return grantFor(
    proposals.map(item => ({
      status: item.status,
      dualApprovalRequired: item.dualApprovalRequired,
      approvalCount: approvals.filter(approval => approval.proposalId === item.id).length,
    }))
  );
}

/** T22: الاقتراحات النشطة تصير invalidated بالسبب، ومهام الإعادة المفتوحة تُلغى. يعيد معرّفات المبطَلة. */
export async function invalidateActiveProposals(
  tx: Tx,
  applicationId: number,
  reason: string,
  now: Date
): Promise<number[]> {
  const active = await tx
    .select({ id: applicationBenefitProposals.id })
    .from(applicationBenefitProposals)
    .where(
      and(
        eq(applicationBenefitProposals.applicationId, applicationId),
        inArray(applicationBenefitProposals.status, [...ACTIVE_PROPOSAL_STATUSES])
      )
    )
    .for("update");
  if (active.length)
    await tx
      .update(applicationBenefitProposals)
      .set({ status: "invalidated", invalidatedAt: now, invalidatedReason: reason })
      .where(
        and(
          inArray(
            applicationBenefitProposals.id,
            active.map(item => item.id)
          ),
          inArray(applicationBenefitProposals.status, [...ACTIVE_PROPOSAL_STATUSES])
        )
      );
  await closeReturnTasks(tx, applicationId, "cancelled", null, now);
  // التزامات الاقتراحات المبطَلة تُحرَّر مرة واحدة (لا حذف).
  await releaseCommitments(tx, {
    proposalIds: active.map(item => item.id),
    reason: "decision_reopened",
    now,
  });
  return active.map(item => item.id);
}

async function closeReturnTasks(
  tx: Tx,
  applicationId: number,
  status: "completed" | "cancelled",
  actorUserId: number | null,
  now: Date
) {
  await tx
    .update(caseStudyTasks)
    .set({
      status,
      ...(status === "completed"
        ? {
            completedByUserId: actorUserId,
            completedAt: now,
            outcome: "done" as const,
            resultNote: "قُدّم اقتراح منفعة جديد.",
          }
        : { resultNote: "أُلغيت بإعادة فتح القرار." }),
    })
    .where(
      and(
        eq(caseStudyTasks.applicationId, applicationId),
        like(caseStudyTasks.effectKey, `${BENEFIT_RETURN_TASK_PREFIX}%`),
        inArray(caseStudyTasks.status, ["open", "in_progress"])
      )
    );
}

// ---------------------------------------------------------------------------------------------
// البطاقات T23 إلى T26
// ---------------------------------------------------------------------------------------------

export type ProposeBenefitInput = {
  proposedAmount: number | null;
  rationale: string;
  exceptionReason: string | null;
  disbursementConditions?: string[] | null;
};
export type ReviewBenefitInput = {
  proposalId: number;
  status: "approved" | "rejected";
  note: string;
};
export type ApproveBenefitInput = { proposalId: number; proposalHash: string; note: string };
export type ResolveBenefitInput = { proposalId: number; reason: string };

declare module "../workflow/contract" {
  interface TransitionInputMap {
    propose_benefit: ProposeBenefitInput;
    review_benefit: ReviewBenefitInput;
    approve_benefit: ApproveBenefitInput;
    return_benefit: ResolveBenefitInput;
    reject_benefit: ResolveBenefitInput;
  }
  interface TransitionOutputMap {
    propose_benefit: {
      proposalId: number;
      proposalHash: string;
      proposedAmount: string;
      calculation: BenefitCalculation;
      approvalTier: AmountApprovalTier | null;
      pendingDecisionCodes: string[];
    };
    review_benefit: { proposalId: number; status: "approved" | "rejected" };
    approve_benefit: { proposalId: number; approvalOrder: number; complete: boolean };
    return_benefit: { proposalId: number };
    reject_benefit: { proposalId: number };
  }
}

/** القاعدة 1 تحت القفل (بعد SOD_CHECKS في المنفّذ)، برسالتها. */
function assertNotParty(actorUserId: number, app: LockedApplication) {
  const conflict = applicationPartyConflictError(actorUserId, app);
  if (conflict) stop(["party_conflict"], conflict);
}

/**
 * القاعدة 4 للاقتراح المحمّل: T24 للمراجع، وT25 وT26 لصاحب الاعتماد. يستعملها SoD benefit_separation والمعالجات.
 *
 * options.priorApprovals = false (تمريرة SoD في المنفّذ لـ T25 وحدها): لا يُفحص «اعتمد من قبل»، لأن تلك التمريرة تسبق منع التكرار، فإعادة
 * المحاولة بالمفتاح نفسه بعد نجاح الاعتماد تجد الفاعل معتمدًا فتُرفض بدل أن تعيد النتيجة المحفوظة. ويبقى الفحص كاملًا في المعالج تحت القفل.
 *
 * stage: review لـ T24، وapprove لـ T25 (ومعها استقلال المعتمد عن قرار اللجنة)، وresolve لـ T26 (الإعادة والرفض بيد صاحب الاعتماد
 * بالقاعدة 4).
 *
 * options.scope: الشقان القابلان benefit_approver_reviewed وbenefit_approver_in_decision؛ المقترح وتكرار المعتمد صلبان.
 */
export async function benefitSeparationError(
  tx: Tx,
  actorUserId: number,
  proposal: ProposalRow,
  stage: "review" | "approve" | "resolve",
  options: { priorApprovals?: boolean; scope?: SodExceptionScope } = {}
): Promise<string | null> {
  if (stage === "review")
    return benefitReviewError(actorUserId, { proposerUserId: proposal.createdByUserId });
  const decision = stage === "approve" ? await decisionPartiesOf(tx, proposal.decisionId) : {};
  if (options.priorApprovals === false)
    return benefitApprovalError(
      actorUserId,
      {
        proposerUserId: proposal.createdByUserId,
        reviewerUserId: proposal.reviewedByUserId,
        approverUserIds: [],
        ...decision,
      },
      options.scope
    );
  const approvals = await tx
    .select({ approvedByUserId: benefitProposalApprovals.approvedByUserId })
    .from(benefitProposalApprovals)
    .where(eq(benefitProposalApprovals.proposalId, proposal.id));
  return benefitApprovalError(
    actorUserId,
    {
      proposerUserId: proposal.createdByUserId,
      reviewerUserId: proposal.reviewedByUserId,
      approverUserIds: approvals.map(item => item.approvedByUserId),
      ...decision,
    },
    options.scope
  );
}

/** صاحب القرار الذي بُني عليه الاقتراح (proposal.decisionId) وكل من صوّت في جولته ولو أُبطل صوته (الافتراض الأشد). */
async function decisionPartiesOf(
  tx: Tx,
  decisionId: number | null
): Promise<{ decidedByUserId?: number | null; roundVoterIds?: number[] }> {
  if (!decisionId) return {};
  const [decision] = await tx
    .select({
      decidedByUserId: applicationDecisions.decidedByUserId,
      roundId: applicationDecisions.roundId,
    })
    .from(applicationDecisions)
    .where(eq(applicationDecisions.id, decisionId))
    .limit(1);
  if (!decision) return {};
  const voters = decision.roundId
    ? await tx
        .select({ voterUserId: committeeVotes.voterUserId })
        .from(committeeVotes)
        .where(eq(committeeVotes.roundId, decision.roundId))
    : [];
  return {
    decidedByUserId: decision.decidedByUserId,
    roundVoterIds: Array.from(new Set(voters.map(row => row.voterUserId))),
  };
}

/** ملاحظة السقف في حدث T23: للعرض والتدقيق فقط، ولا تغيّر نتيجة البطاقة. */
export type T23CapNote =
  "not_checked" | "no_cap_configured" | { capAmount: number; committed: number };

/**
 * T23: اقتراح مرتبط بالقرار الساري وحزمته، ببصمة المعروض، والمنحة proposed من البطاقة. ويختم:
 *  - disbursementConditions: قيمة disbursementConditionsOf نفسها في hashInput وفي العمود، فما يُبصم هو ما يُحفظ.
 *  - pendingDecisionCodes من المبلغ المقترح، وpendingDecisionCode الأول، وapprovalTier في metadata الحدث (لا عمود له).
 *  - cap في metadata: من activeCommitmentsTotal قبل الالتزام الجديد، خلف «الأسرة والسقف». ولا يستدعي capCheck: مكانه فحص الدخول وحده.
 */
export const proposeBenefitHandler: TransitionHandler<"propose_benefit"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const plan = await benefitProposalPlan(tx, app, input);
  if (!plan)
    return stop(["invalid_from_state"], "لا توجد قاعدة منفعة لنسخة السياسة المثبتة للطلب.");
  if (!plan.decision || !isApprovalDecision(plan.decision.result))
    return stop(["invalid_from_state"], "لا توجد أهلية معتمدة سارية تصلح لاقتراح منفعة.");
  if (plan.amountIssue || plan.amount === null)
    return stop([plan.amountIssue?.stop ?? "missing_data"], plan.amountIssue?.message);
  const presented = presentedAmountError({
    amount: plan.amount,
    presentedAmount: plan.presentedAmount,
    benefitType: plan.rule.benefitType,
  });
  if (presented) return stop([presented.stop], presented.message);
  const proposedAmount = plan.amount.toFixed(2);
  const disbursementConditions = disbursementConditionsOf(input.disbursementConditions);
  const hashInput: ProposalHashInput = {
    applicationId: app.id,
    decisionId: plan.decision.id,
    packageId: plan.pkg?.id ?? null,
    proposedAmount,
    recipientType: plan.rule.recipientType,
    rationale: input.rationale,
    disbursementConditions,
  };
  const proposalHash = proposalHashOf(hashInput);
  // الرموز والمستوى من المبلغ المقترح، ورموز المخرج كلها ولو كانت مُفرَجًا عنها، فـ T25 يفحصها وقت الاعتماد (decisionCodeOpen).
  const stamped = stampedDecisionCodes({
    benefitType: plan.rule.benefitType,
    proposedAmount: plan.amount,
    amountPolicy: plan.amountPolicy,
    outputCodes: amountDecisionCodesOf(plan.outputs),
  });
  const pendingDecisionCode = stamped.codes[0] ?? null;
  const [type] = await tx
    .select({ code: supportTypes.code })
    .from(supportTypes)
    .where(eq(supportTypes.id, app.supportTypeId))
    .limit(1);
  const needKey = needKeyFor(type?.code ?? String(app.supportTypeId));
  const capAmount = plan.rule.capAmount === null ? null : Number(plan.rule.capAmount);
  // قبل التفعيل لا قراءة لـ benefit_commitments ولا قفل. وبلا أسرة لا محتسب (household_linked يرفض قبلها الطلب بلا أسرة في منتج بسقف).
  const householdId = app.householdId ?? null;
  const capNote: T23CapNote = !activeWorkflowFeatures().includes("household_caps")
    ? "not_checked"
    : capAmount === null
      ? "no_cap_configured"
      : householdId === null
        ? "not_checked"
        : {
            capAmount,
            committed: await activeCommitmentsTotal(tx, {
              householdId,
              supportTypeId: app.supportTypeId,
              needKey,
              now,
              excludeApplicationId: app.id,
            }),
          };
  const created = await tx.insert(applicationBenefitProposals).values({
    applicationId: app.id,
    policyVersionId: app.selectedPolicyVersionId!,
    benefitRuleId: plan.rule.id,
    calculatedAmount: moneyText(plan.calculation.calculatedAmount),
    cappedAmount: moneyText(plan.calculation.cappedAmount),
    proposedAmount,
    status: "proposed",
    rationale: input.rationale,
    exceptionReason: input.exceptionReason,
    createdByUserId: actorUserId,
    decisionId: plan.decision.id,
    packageId: plan.pkg?.id ?? null,
    policyCapAmount: plan.rule.capAmount,
    tableAmount: plan.tableAmount,
    pendingDecisionCode,
    pendingDecisionCodes: stamped.codes,
    disbursementConditions: disbursementConditions ?? null,
    proposalHash,
    createdAt: now,
  });
  const proposalId = Number(created[0].insertId);
  // الالتزام المحتسب على سقف الأسرة، فقط لطلب له أسرة؛ ومفتاح الحاجة رمز المنتج.
  if (householdId !== null)
    await writePendingCommitment(tx, {
      householdId,
      supportTypeId: app.supportTypeId,
      needKey,
      applicationId: app.id,
      proposalId,
      amount: proposedAmount,
      now,
    });
  await closeReturnTasks(tx, app.id, "completed", actorUserId, now);
  return {
    event: {
      message: `اقتُرحت منفعة بمبلغ ${proposedAmount}؛ هذا اقتراح فقط ولا يمثل صرفًا.`,
      metadata: {
        proposalId,
        ruleId: plan.rule.id,
        benefitType: plan.rule.benefitType,
        decisionId: plan.decision.id,
        packageId: plan.pkg?.id ?? null,
        calculatedAmount: plan.calculation.calculatedAmount,
        cappedAmount: plan.calculation.cappedAmount,
        capApplied: plan.calculation.capApplied,
        presentedAmount: plan.presentedAmount,
        pendingDecisionCode,
        pendingDecisionCodes: stamped.codes,
        approvalTier: stamped.approvalTier,
        disbursementConditionsCount: disbursementConditions?.length ?? 0,
        cap: capNote,
        proposalHash,
      },
    },
    result: {
      proposalId,
      proposalHash,
      proposedAmount,
      calculation: plan.calculation,
      approvalTier: stamped.approvalTier,
      pendingDecisionCodes: stamped.codes,
    },
  };
};

/** T24: مراجعة رئيس غير المقترح. الاعتماد يجعل المنحة «قيد الاعتماد» (أو «معتمدة» إن لم تشترط القاعدة اعتمادين)، والرفض «غير محددة». */
export const reviewBenefitHandler: TransitionHandler<"review_benefit"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const proposal = await proposalForApplication(tx, input.proposalId, app.id);
  if (!proposal || proposal.status !== "proposed")
    return stop(["invalid_from_state"], "لا تُراجع إلا اقتراحًا معلقًا لهذا الطلب.");
  const separation = await benefitSeparationError(tx, actorUserId, proposal, "review");
  if (separation) return stop(["sod_violation"], separation);
  await tx
    .update(applicationBenefitProposals)
    .set({ status: input.status, reviewedByUserId: actorUserId, reviewedAt: now })
    .where(
      and(
        eq(applicationBenefitProposals.id, proposal.id),
        eq(applicationBenefitProposals.status, "proposed")
      )
    );
  if (input.status === "rejected")
    await releaseCommitments(tx, { proposalIds: [proposal.id], reason: "review_rejected", now });
  return {
    patch: { grant: await grantAfterWrites(tx, app.id) },
    event: {
      message: `${input.status === "approved" ? "رُوجع اقتراح المنفعة وأُحيل للاعتماد" : "رُفض اقتراح المنفعة في المراجعة"}: ${input.note} لا يترتب على هذا الإجراء صرف.`,
      metadata: { proposalId: proposal.id, status: input.status },
    },
    notify: input.status === "approved" ? undefined : [],
    result: { proposalId: proposal.id, status: input.status },
  };
};

/** T25: اعتماد مستقل مرتبط ببصمة الاقتراح المعروض. المنحة «معتمدة» عند اكتمال الاعتمادات المطلوبة. */
export const approveBenefitHandler: TransitionHandler<"approve_benefit"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  sodExceptions,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const proposal = await proposalForApplication(tx, input.proposalId, app.id);
  if (!proposal || proposal.status !== "approved")
    return stop(["invalid_from_state"], "لا يُسجَّل الاعتماد إلا لاقتراح روجع وأُحيل للاعتماد.");
  const separation = await benefitSeparationError(tx, actorUserId, proposal, "approve", {
    scope: sodExceptions,
  });
  if (separation) return stop(["sod_violation"], separation);
  const [rule] = proposal.benefitRuleId
    ? await tx
        .select({ dualApprovalRequired: benefitRules.dualApprovalRequired })
        .from(benefitRules)
        .where(eq(benefitRules.id, proposal.benefitRuleId))
        .limit(1)
    : [];
  const required = approvalsRequiredFor(rule?.dualApprovalRequired);
  const existing = await tx
    .select({
      approvalOrder: benefitProposalApprovals.approvalOrder,
      approvedByUserId: benefitProposalApprovals.approvedByUserId,
    })
    .from(benefitProposalApprovals)
    .where(eq(benefitProposalApprovals.proposalId, proposal.id))
    .orderBy(desc(benefitProposalApprovals.approvalOrder));
  const order = nextBenefitApprovalOrder(existing, actorUserId, required);
  if (typeof order === "string") return stop(["invalid_from_state"], order);
  await tx.insert(benefitProposalApprovals).values({
    proposalId: proposal.id,
    approvalOrder: order,
    approvedByUserId: actorUserId,
    note: input.note,
    proposalHash: input.proposalHash,
    approvedAt: now,
  });
  const grant = await grantAfterWrites(tx, app.id);
  if (grant === "approved") await approveCommitment(tx, { proposalId: proposal.id, now });
  return {
    patch: { grant },
    event: {
      message: `سُجل الاعتماد المستقل رقم ${order} لاقتراح المنفعة. لا يمثل ذلك أمر صرف أو دفعة.`,
      metadata: { proposalId: proposal.id, approvalOrder: order, proposalHash: input.proposalHash },
    },
    result: { proposalId: proposal.id, approvalOrder: order, complete: grant === "approved" },
  };
};

async function resolveProposal(
  tx: Tx,
  app: LockedApplication,
  actor: ActorContext,
  input: ResolveBenefitInput,
  now: Date,
  outcome: "returned" | "rejected",
  sodExceptions?: SodExceptionScope
) {
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const proposal = await proposalForApplication(tx, input.proposalId, app.id);
  if (!proposal || proposal.status !== "approved")
    return stop(["invalid_from_state"], "لا يُعاد ولا يُرفض إلا اقتراح قيد الاعتماد لهذا الطلب.");
  const separation = await benefitSeparationError(tx, actorUserId, proposal, "resolve", {
    scope: sodExceptions,
  });
  if (separation) return stop(["sod_violation"], separation);
  const reason = input.reason.trim();
  if (outcome === "returned") {
    await tx
      .update(applicationBenefitProposals)
      .set({ status: "returned", returnedAt: now, returnReason: reason })
      .where(
        and(
          eq(applicationBenefitProposals.id, proposal.id),
          eq(applicationBenefitProposals.status, "approved")
        )
      );
    // T26 الإعادة: الاقتراح returned ومهمة للباحث، غير حاجبة للقرار (blocksDecision = 0)، وتُغلق باقتراح جديد أو بإعادة الفتح.
    // effectKey بكاتبه الوحيد ensureEffectTask (appendOnly.contract.test.ts): مرة واحدة لكل اقتراح، ولا يُعاد فتح ما أُغلق.
    await ensureEffectTask(tx, {
      applicationId: app.id,
      effectKey: benefitReturnTaskKey(proposal.id),
      legacyTitle: null,
      values: {
        taskType: "follow_up",
        title: "اقتراح منفعة أُعيد للتعديل",
        instructions: `أعاد صاحب الاعتماد اقتراح المنفعة: ${reason}`,
        priority: "high",
        status: "open",
        assignedToUserId: proposal.createdByUserId,
        createdByUserId: actorUserId,
        strength: "non_binding",
        blocksDecision: 0,
        createdAt: now,
      },
    });
  } else {
    await tx
      .update(applicationBenefitProposals)
      .set({ status: "rejected", rejectedByAuthorityUserId: actorUserId, returnReason: reason })
      .where(
        and(
          eq(applicationBenefitProposals.id, proposal.id),
          eq(applicationBenefitProposals.status, "approved")
        )
      );
  }
  await releaseCommitments(tx, {
    proposalIds: [proposal.id],
    reason: outcome === "returned" ? "proposal_returned" : "proposal_rejected",
    now,
  });
  return { proposalId: proposal.id, reason, grant: await grantAfterWrites(tx, app.id) };
}

/** T26 (إعادة): الاقتراح returned ومهمة للمقترح، والمنحة «غير محددة». */
export const returnBenefitHandler: TransitionHandler<"return_benefit"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  sodExceptions,
}) => {
  const done = await resolveProposal(
    tx,
    requireApp(locked),
    actor,
    input,
    now,
    "returned",
    sodExceptions
  );
  return {
    event: {
      message: `أُعيد اقتراح المنفعة إلى المقترح: ${done.reason}`,
      metadata: { proposalId: done.proposalId, outcome: "returned" },
    },
    result: { proposalId: done.proposalId },
  };
};

/** T26 (رفض): الاقتراح rejected بيد صاحب الاعتماد، والمنحة «غير محددة». الخلل في القرار نفسه مساره T22. */
export const rejectBenefitHandler: TransitionHandler<"reject_benefit"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  sodExceptions,
}) => {
  const done = await resolveProposal(
    tx,
    requireApp(locked),
    actor,
    input,
    now,
    "rejected",
    sodExceptions
  );
  return {
    event: {
      message: `رُفض اقتراح المنفعة: ${done.reason}`,
      metadata: { proposalId: done.proposalId, outcome: "rejected" },
    },
    result: { proposalId: done.proposalId },
  };
};
