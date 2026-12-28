/**
 * موجّه المنفعة (benefits، وT23 إلى T26).
 * كل إجراء كاتب في سلسلة المنفعة يمر بالمنفّذ (runTransitions) ببطاقته، ومعالجاتها في server/domain/benefitApproval.ts؛ فلا يكتب هذا
 * الملف المحاور ولا state، ولا يستدعي syncGrantAxis (البديل benefitApproval). معرّف الاقتراح من المدخل يُحمَّل في الخادم ويُشتق منه الطلب (IDOR).
 * الفحوص هنا قبل المنفّذ للرفض المبكر برسالة واضحة فقط، والسلطة الأخيرة فحوص المنفّذ تحت القفل.
 * لا ينشئ أي إجراء أمر صرف أو دفعة أو تحويلًا: gateStatus يعيد حواجب الصرف وفيها disbursement_disabled دائمًا (disbursementGate.ts).
 * مخطط قاعدة المنفعة الواحد benefitRuleInput (الأنواع السبعة والمستلمون الخمسة والفترة وترتيب النصف)
 * يستعمله upsertRule وcriteria.*Draft، وpropose يقبل شروط الصرف، وgetForApplication يعيد كل الرموز المختومة بحالاتها ومستوى الاعتماد
 * المشتق وشروط الصرف، ومخرجي المبلغ والتصنيف من تقييم حزمة القرار الساري. واللجنة بقائمة السماح القائمة: لا شروط صرف ولا رموز.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  applicationBenefitProposals,
  applicationDecisions,
  applicationEvaluations,
  applicationItems,
  benefitProposalApprovals,
  benefitRules,
  criteriaPolicyVersions,
  deliberationPackages,
  supportApplications,
  systemAuditEvents,
  users,
} from "../../drizzle/schema";
import {
  amountPolicyOf,
  proposalApprovalTier,
  validateBenefitRule,
} from "../domain/benefitProposal";
import {
  approveBenefitHandler,
  benefitApprovalProgress,
  proposalDecisionCodes,
  proposeBenefitHandler,
  rejectBenefitHandler,
  returnBenefitHandler,
  reviewBenefitHandler,
} from "../domain/benefitApproval";
import { loadDecisionCodeStatuses } from "../domain/decisionRegister";
import {
  amountOutputOf,
  classificationOutputOf,
  disbursementConditionsOf,
} from "../domain/deliberation/packageHash";
import { disbursementGateBlockers } from "../domain/disbursementGate";
import {
  type ApplicationParties,
  applicationPartyConflictError,
} from "../domain/separationOfDuties";
import { applicationReadScope, isStaffReadScope } from "../domain/applicationAccess";
import { getDb } from "../db";
import { runTransitions } from "../workflow/executor";
import { idempotencyKeyInput, step, type TransitionResult } from "../workflow/contract";
import { permissionProcedure, router } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { hasPermission } from "@shared/permissions";
import { BENEFIT_RECIPIENT_LABELS_AR } from "@shared/presentationLabels";
import { axesFromRow } from "@shared/workflow/axes";
import { approvalsRequiredFor } from "@shared/workflow/legacyState";
import {
  BENEFIT_PERIODS,
  BENEFIT_RECIPIENT_TYPES,
  BENEFIT_RULE_TYPES,
  HALF_ORDERS,
} from "@shared/workflow/benefitRules";
import type { TransitionKey } from "@shared/workflow/transitions";
import {
  COMMITTEE_BENEFIT_PROPOSAL_KEYS,
  COMMITTEE_BENEFIT_RULE_KEYS,
  committeeBenefitProjection,
} from "@shared/workflow/projections";

const money = z.number().finite().min(0).max(10_000_000);
/**
 * مخطط قاعدة المنفعة الواحد: يستعمله benefits.upsertRule (بمعرّف النسخة) وcriteria.createDraft وupdateDraft (benefitRuleFields).
 * الاعتماد المزدوج معامل بلا شرط، والشروط بين الحقول في validateBenefitRule.
 */
export const benefitRuleFields = z.object({
  benefitType: z.enum(BENEFIT_RULE_TYPES),
  fixedAmount: money.optional(),
  percentageRate: z.number().finite().min(0).max(100).optional(),
  sourceFieldKey: z.string().trim().max(96).optional(),
  capAmount: money.optional(),
  period: z.enum(BENEFIT_PERIODS).optional(),
  halfOrder: z.enum(HALF_ORDERS).optional(),
  recipientGuidance: z.string().trim().max(2000).optional(),
  recipientType: z.enum(BENEFIT_RECIPIENT_TYPES).default("applicant"),
  recipientVerificationRequired: z.boolean().default(true),
  dualApprovalRequired: z.boolean().default(true),
});
export const benefitRuleInput = benefitRuleFields.extend({
  policyVersionId: z.number().int().positive(),
});
export type BenefitRuleFields = z.infer<typeof benefitRuleFields>;
/** أعمدة benefit_rules من المدخل (والفترة في عمودها، وترتيب النصف في formulaSchema لنمط الإيجار وحده). */
export function benefitRuleValues(input: BenefitRuleFields, userId: number) {
  return {
    benefitType: input.benefitType,
    fixedAmount: input.fixedAmount?.toFixed(2),
    percentageRate: input.percentageRate?.toFixed(4),
    sourceFieldKey: input.sourceFieldKey,
    capAmount: input.capAmount?.toFixed(2),
    period: input.period ?? null,
    formulaSchema: {
      kind: input.benefitType,
      sourceFieldKey: input.sourceFieldKey ?? null,
      recipientType: input.recipientType,
      recipientVerificationRequired: input.recipientVerificationRequired,
      dualApprovalRequired: input.dualApprovalRequired,
      ...(input.halfOrder ? { halfOrder: input.halfOrder } : {}),
    },
    recipientGuidance: input.recipientGuidance,
    recipientType: input.recipientType,
    recipientVerificationRequired: input.recipientVerificationRequired ? 1 : 0,
    dualApprovalRequired: input.dualApprovalRequired ? 1 : 0,
    createdByUserId: userId,
  };
}
/** شروط الصرف نصوص تُحفظ مع الاقتراح، بلا أثر على الصرف (وحدة الصرف معطّلة في هذا الإصدار). */
const disbursementConditionsInput = z
  .array(z.string().trim().min(5, "شرط الصرف 5 أحرف على الأقل.").max(500))
  .max(5, "خمسة شروط صرف على الأكثر.");
const proposalId = z.number().int().positive();
const resolveReason = z.string().trim().min(5, "اكتب السبب (5 أحرف على الأقل).").max(1000);

async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة بيانات المنفعة غير متاحة حاليًا.",
    });
  return db;
}

/** القاعدة 1: لا صاحب الطلب ولا من أدخله بالنيابة يقترح منفعته أو يراجعها أو يعتمدها. */
function assertNoPartyConflict(actorUserId: number, application: ApplicationParties) {
  const conflict = applicationPartyConflictError(actorUserId, application);
  if (conflict) throw new TRPCError({ code: "FORBIDDEN", message: conflict });
}

/** IDOR: الاقتراح يُحمَّل في الخادم ويُشتق منه الطلب، ثم القاعدة 1 للفاعل قبل المنفّذ. */
async function proposalApplication(actorUserId: number, id: number) {
  const db = await database();
  const rows = await db
    .select({
      applicationId: applicationBenefitProposals.applicationId,
      applicantUserId: supportApplications.applicantUserId,
      submittedByUserId: supportApplications.submittedByUserId,
    })
    .from(applicationBenefitProposals)
    .innerJoin(
      supportApplications,
      eq(supportApplications.id, applicationBenefitProposals.applicationId)
    )
    .where(eq(applicationBenefitProposals.id, id))
    .limit(1);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "اقتراح المنفعة غير موجود." });
  assertNoPartyConflict(actorUserId, rows[0]);
  return rows[0].applicationId;
}

const lastResult = <K extends TransitionKey>(results: TransitionResult[]) =>
  results[results.length - 1] as TransitionResult<K>;

/** يبقي مفاتيح K إلزامية ويجعل غيرها اختياريًا: شكل ما تحجبه قائمة سماح اللجنة. */
type Allowlisted<T, K extends string> = Pick<T, Extract<keyof T, K>> &
  Partial<Omit<T, Extract<keyof T, K>>>;
type BenefitReadView<V extends { rule: object | null; proposals: readonly object[] }> = Omit<
  V,
  "rule" | "proposals"
> & {
  rule: Allowlisted<NonNullable<V["rule"]>, (typeof COMMITTEE_BENEFIT_RULE_KEYS)[number]> | null;
  proposals: Array<
    Allowlisted<V["proposals"][number], (typeof COMMITTEE_BENEFIT_PROPOSAL_KEYS)[number]>
  >;
};

export const OUT_OF_SCOPE_BENEFIT_MESSAGE =
  "لا يقع هذا الطلب ضمن نطاق اطلاعك؛ تُعرض المنفعة لمن يملك قراءة الطلب نفسه في مرحلته الحالية.";

export const benefitsRouter = router({
  getForApplication: permissionProcedure("benefit.read")
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await database();
      const applications = await db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.id, input.applicationId))
        .limit(1);
      const application = applications[0];
      if (!application) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
      // قراءة المنفعة تتبع نطاق قراءة الطلب (الباحث، وحزمة اللجنة في حالاتها، والقراءة الشاملة)؛ المالية تقرأ المعتمد عبر approvedList.
      const scope = applicationReadScope(ctx.user, application);
      if (!isStaffReadScope(scope))
        throw new TRPCError({ code: "FORBIDDEN", message: OUT_OF_SCOPE_BENEFIT_MESSAGE });
      const [rule, proposalRows, latestDecision] = await Promise.all([
        application.selectedPolicyVersionId
          ? db
              .select()
              .from(benefitRules)
              .where(eq(benefitRules.policyVersionId, application.selectedPolicyVersionId))
              .limit(1)
          : Promise.resolve([]),
        db
          .select()
          .from(applicationBenefitProposals)
          .where(eq(applicationBenefitProposals.applicationId, application.id))
          .orderBy(
            desc(applicationBenefitProposals.createdAt),
            desc(applicationBenefitProposals.id)
          ),
        application.currentDecisionId
          ? db
              .select()
              .from(applicationDecisions)
              .where(eq(applicationDecisions.id, application.currentDecisionId))
              .limit(1)
          : db
              .select()
              .from(applicationDecisions)
              .where(eq(applicationDecisions.applicationId, application.id))
              .orderBy(desc(applicationDecisions.id))
              .limit(1),
      ]);
      // حالة كل رمز «قرار مطلوب» مختوم على الاقتراح الآن في سجل القرارات، بتعريف decisionCodeOpen نفسه الذي
      // يفحصه T25، في استعلام واحد (loadDecisionCodeStatuses): blocking (يقفل «اعتماد»)، أو released (أفرجت عنه الإدارة)، أو resolved.
      // pendingDecisionStatus وpendingDecisionOpen للرمز الأول باقيان للتوافق.
      const now = new Date();
      const ruleItem = rule[0] ?? null;
      const codesOf = new Map(
        proposalRows.map(proposal => [proposal.id, proposalDecisionCodes(proposal)])
      );
      const statusByCode = await loadDecisionCodeStatuses(
        db,
        Array.from(codesOf.values()).flat(),
        now
      );
      // مستوى الاعتماد مشتق عند القراءة: المبلغ المقترح ومعاملات المبلغ لنسخته المثبتة، للنفقة الجدولية وحدها.
      const ruleTypes = new Map<number, string>(
        ruleItem ? [[ruleItem.id, ruleItem.benefitType]] : []
      );
      const otherRuleIds = Array.from(
        new Set(
          proposalRows
            .map(proposal => proposal.benefitRuleId)
            .filter((id): id is number => id !== null && !ruleTypes.has(id))
        )
      );
      if (otherRuleIds.length)
        for (const row of await db
          .select({ id: benefitRules.id, benefitType: benefitRules.benefitType })
          .from(benefitRules)
          .where(inArray(benefitRules.id, otherRuleIds)))
          ruleTypes.set(row.id, row.benefitType);
      const tableVersionIds = Array.from(
        new Set(
          proposalRows
            .filter(
              proposal =>
                proposal.benefitRuleId !== null &&
                ruleTypes.get(proposal.benefitRuleId) === "table_lookup"
            )
            .map(proposal => proposal.policyVersionId)
        )
      );
      const policies = new Map(
        tableVersionIds.length
          ? (
              await db
                .select({
                  id: criteriaPolicyVersions.id,
                  ruleSchema: criteriaPolicyVersions.ruleSchema,
                })
                .from(criteriaPolicyVersions)
                .where(inArray(criteriaPolicyVersions.id, tableVersionIds))
            ).map(row => [row.id, amountPolicyOf(row.ruleSchema)])
          : []
      );
      const proposals = proposalRows.map(proposal => {
        const codes = codesOf.get(proposal.id) ?? [];
        const decisionCodes = codes.map(code => ({
          code,
          status: statusByCode.get(code) ?? ("blocking" as const),
        }));
        const pendingDecisionStatus = proposal.pendingDecisionCode
          ? (statusByCode.get(proposal.pendingDecisionCode) ?? "blocking")
          : null;
        const approvalTier = proposalApprovalTier({
          benefitType:
            proposal.benefitRuleId === null ? null : ruleTypes.get(proposal.benefitRuleId),
          proposedAmount: proposal.proposedAmount,
          amountPolicy: policies.get(proposal.policyVersionId) ?? null,
        });
        return {
          ...proposal,
          disbursementConditions: disbursementConditionsOf(proposal.disbursementConditions) ?? [],
          decisionCodes,
          approvalTier,
          pendingDecisionStatus,
          pendingDecisionOpen: pendingDecisionStatus === "blocking",
        };
      });
      const approvals = proposals.length
        ? await db
            .select()
            .from(benefitProposalApprovals)
            .where(
              inArray(
                benefitProposalApprovals.proposalId,
                proposals.map(proposal => proposal.id)
              )
            )
            .orderBy(benefitProposalApprovals.proposalId, benefitProposalApprovals.approvalOrder)
        : [];
      // مخرجا المبلغ والتصنيف من تقييم حزمة القرار الساري للعرض: الجدولي ومستواه وملاحظاته، والتصنيف. لا يحسب هنا شيئًا.
      const decisionPackageId = application.currentDecisionId
        ? (latestDecision[0]?.packageId ?? null)
        : null;
      const [packageEvaluation] = decisionPackageId
        ? await db
            .select({ outputs: applicationEvaluations.outputs })
            .from(deliberationPackages)
            .innerJoin(
              applicationEvaluations,
              eq(applicationEvaluations.id, deliberationPackages.evaluationId)
            )
            .where(eq(deliberationPackages.id, decisionPackageId))
            .limit(1)
        : [];
      const amount = amountOutputOf(packageEvaluation?.outputs);
      const amountOutput = amount
        ? {
            tableAmount: amount.tableAmount ?? null,
            approvalTier: amount.approvalTier ?? null,
            outOfDomain: amount.outOfDomain ?? null,
            estimateAmount: amount.estimateAmount ?? null,
            minimumAmount: amount.minimumAmount ?? null,
            belowMinimum: amount.belowMinimum === true,
            notes: Array.isArray(amount.notes) ? amount.notes : [],
          }
        : null;
      const classification = classificationOutputOf(packageEvaluation?.outputs);
      // (تنبيه وحده، لا شرط على T23): البنود القائمة وما لم يُقرَّر منها في جولة القرار الساري، فالمعروض في T23 من المقررة وحدها
      // أو من توصية اللجنة إن لم يُقرَّر بند (committeePresentedAmount). null بلا بنود. ولا يصل إلى اللجنة (قائمة السماح).
      const decisionRoundId = application.currentDecisionId
        ? (latestDecision[0]?.roundId ?? null)
        : null;
      const itemRows = await db
        .select({
          decision: applicationItems.decision,
          decidedInRoundId: applicationItems.decidedInRoundId,
        })
        .from(applicationItems)
        .where(
          and(
            eq(applicationItems.applicationId, application.id),
            isNull(applicationItems.removedAt)
          )
        );
      const itemsStatus = itemRows.length
        ? {
            total: itemRows.length,
            undecided: itemRows.filter(
              row =>
                row.decision === "pending" ||
                decisionRoundId === null ||
                row.decidedInRoundId !== decisionRoundId
            ).length,
          }
        : null;
      const recipientLabel = BENEFIT_RECIPIENT_LABELS_AR[ruleItem?.recipientType ?? "applicant"]; // التسميات المشتركة ومنها «الدائن».
      const recipientPreviews = proposals
        .filter(proposal => proposal.status === "approved")
        .map(proposal => {
          const proposalApprovals = approvals.filter(
            approval => approval.proposalId === proposal.id
          );
          const progress = benefitApprovalProgress(
            proposalApprovals,
            approvalsRequiredFor(ruleItem?.dualApprovalRequired)
          );
          return {
            proposalId: proposal.id,
            recipientType: ruleItem?.recipientType ?? "applicant",
            recipientLabel,
            amount: proposal.proposedAmount ?? proposal.cappedAmount ?? proposal.calculatedAmount,
            purpose: ruleItem?.recipientGuidance ?? "لا يوجد إرشاد إضافي.",
            recipientVerificationRequired: ruleItem?.recipientVerificationRequired === 1,
            dualApprovalRequired: ruleItem?.dualApprovalRequired === 1,
            approvals: progress,
            notice:
              "هذه معاينة طلب مستفيد قبل الصرف. لا تتضمن بيانات بنكية ولا تنشئ أمر صرف أو تحويلًا.",
          };
        });
      const view = {
        applicationState: application.state,
        grantStatus: application.grantStatus,
        policyVersionId: application.selectedPolicyVersionId,
        rule: ruleItem,
        proposals,
        approvals,
        recipientPreviews,
        decisionResult: latestDecision[0]?.result ?? null,
        amountOutput,
        classification,
        itemsStatus,
      };
      // اللجنة ترى المبلغ والسقف والحالة فقط، بلا المستلم ولا شروط الصرف ولا الاعتمادات ولا بصمة الاقتراح (committeeBenefitProjection).
      // النوع واحد للنطاقين: ما تحجبه قائمة السماح عن اللجنة اختياري فيه (BenefitReadView)، فتقرؤه الواجهة غائبًا لا قيمةً مختلقة.
      return (scope === "committee" ? committeeBenefitProjection(view) : view) as BenefitReadView<
        typeof view
      >;
    }),

  upsertRule: permissionProcedure("policy.edit")
    .input(benefitRuleInput)
    .mutation(async ({ ctx, input }) => {
      const issue = validateBenefitRule(input);
      if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
      const db = await database();
      const versions = await db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, input.policyVersionId))
        .limit(1);
      if (!versions[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "نسخة السياسة غير موجودة." });
      if (versions[0].status !== "draft")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "لا تعدّل قاعدة منفعة نسخة منشورة أو سابقة؛ فالطلبات المثبتة عليها تُفسَّر بها. أنشئ نسخة مسودة جديدة من المعيار وحدّد فيها قاعدة المنفعة ثم انشرها.",
        });
      const values = benefitRuleValues(input, ctx.user.id);
      await db.transaction(async tx => {
        // الفحص أعلاه خارج المعاملة. هنا يُقفل صف النسخة (القفل نفسه الذي يأخذه criteria.publish) ويُعاد فحص أنها مسودة قبل أي كتابة
        // فلا تتغير قاعدة منفعة نسخة نُشرت بين الفحص والكتابة، ولا يُنشر ما لم يُفحص (النشر يقارن بصمة القاعدة تحت القفل نفسه).
        const locked = (
          await tx
            .select({ status: criteriaPolicyVersions.status })
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, input.policyVersionId))
            .limit(1)
            .for("update")
        )[0];
        if (!locked || locked.status !== "draft")
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "نُشرت هذه النسخة أو تغيرت حالتها أثناء حفظ قاعدة المنفعة، فلم يُحفظ شيء. حدّث الصفحة، وأنشئ مسودة جديدة لتعديل قاعدة المنفعة.",
          });
        const existing = await tx
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, input.policyVersionId))
          .limit(1);
        if (existing[0])
          await tx.update(benefitRules).set(values).where(eq(benefitRules.id, existing[0].id));
        else
          await tx
            .insert(benefitRules)
            .values({ policyVersionId: input.policyVersionId, ...values });
        // القاعدة 5: قاعدة المنفعة جزء من نسخة السياسة، فمحررها يُسجَّل آخر محرر للنسخة ولا يجوز له نشرها.
        await tx
          .update(criteriaPolicyVersions)
          .set({ updatedByUserId: ctx.user.id })
          .where(
            and(
              eq(criteriaPolicyVersions.id, input.policyVersionId),
              eq(criteriaPolicyVersions.status, "draft")
            )
          );
        await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "benefit_rule_updated",
          entityType: "criteria_policy_version",
          entityId: input.policyVersionId,
          message: existing[0]
            ? "عُدّلت قاعدة المنفعة لمسودة نسخة السياسة."
            : "أُضيفت قاعدة منفعة لمسودة نسخة السياسة.",
          metadata: {
            benefitType: values.benefitType,
            fixedAmount: values.fixedAmount ?? null,
            percentageRate: values.percentageRate ?? null,
            capAmount: values.capAmount ?? null,
            period: values.period,
            halfOrder: input.halfOrder ?? null,
            recipientType: values.recipientType,
            dualApprovalRequired: values.dualApprovalRequired,
            created: !existing[0],
          },
        });
      });
      return { success: true };
    }),

  /** T23: اقتراح مرتبط بالقرار الساري وحزمته، لا يتجاوز ما قررته اللجنة، ببصمة المعروض. المنحة undetermined أو cancelled. */
  propose: permissionProcedure("benefit.propose")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        proposedAmount: money.optional(),
        rationale: z.string().trim().min(10).max(4000),
        exceptionReason: z.string().trim().min(10).max(2000).optional(),
        disbursementConditions: disbursementConditionsInput.optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await database();
      const rows = await db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.id, input.applicationId))
        .limit(1);
      const application = rows[0];
      if (!application) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
      assertNoPartyConflict(ctx.user.id, application);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "propose_benefit",
            {
              proposedAmount: input.proposedAmount ?? null,
              rationale: input.rationale,
              exceptionReason: input.exceptionReason ?? null,
              ...(input.disbursementConditions?.length
                ? { disbursementConditions: input.disbursementConditions }
                : {}),
            },
            proposeBenefitHandler
          ),
        ],
      });
      const last = lastResult<"propose_benefit">(results);
      return {
        success: true as const,
        proposalId: last.result.proposalId,
        proposalHash: last.result.proposalHash,
        proposedAmount: last.result.proposedAmount,
        calculation: last.result.calculation,
        approvalTier: last.result.approvalTier ?? null,
        pendingDecisionCodes: last.result.pendingDecisionCodes ?? [],
        axes: last.axesAfter,
      };
    }),

  /** T24: مراجعة رئيس غير المقترح (القاعدة 4). */
  reviewProposal: permissionProcedure("benefit.review")
    .input(
      z.object({
        proposalId,
        status: z.enum(["approved", "rejected"]),
        note: z.string().trim().min(10).max(4000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const applicationId = await proposalApplication(ctx.user.id, input.proposalId);
      const results = await runTransitions(ctx, {
        applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "review_benefit",
            { proposalId: input.proposalId, status: input.status, note: input.note },
            reviewBenefitHandler
          ),
        ],
      });
      const last = lastResult<"review_benefit">(results);
      return { success: true as const, status: last.result.status, axes: last.axesAfter };
    }),

  /** T25: اعتماد مستقل مرتبط ببصمة الاقتراح المعروض (proposalHash)، ولا يُقبل ما دام رمز قرار مفتوحًا على المبلغ. */
  recordApproval: permissionProcedure("benefit.approve")
    .input(
      z.object({
        proposalId,
        proposalHash: z.string().regex(/^[0-9a-f]{64}$/, "بصمة الاقتراح المعروض غير صالحة."),
        note: z.string().trim().min(10).max(4000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const applicationId = await proposalApplication(ctx.user.id, input.proposalId);
      const results = await runTransitions(ctx, {
        applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "approve_benefit",
            { proposalId: input.proposalId, proposalHash: input.proposalHash, note: input.note },
            approveBenefitHandler
          ),
        ],
      });
      const last = lastResult<"approve_benefit">(results);
      return {
        success: true as const,
        approvalOrder: last.result.approvalOrder,
        complete: last.result.complete,
        axes: last.axesAfter,
      };
    }),

  /** T26 (إعادة): بسبب مكتوب، والاقتراح returned ومهمة للمقترح، والمنحة غير محددة. */
  returnProposal: permissionProcedure("benefit.approve")
    .input(z.object({ proposalId, reason: resolveReason, idempotencyKey: idempotencyKeyInput }))
    .mutation(async ({ ctx, input }) => {
      const applicationId = await proposalApplication(ctx.user.id, input.proposalId);
      const results = await runTransitions(ctx, {
        applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "return_benefit",
            { proposalId: input.proposalId, reason: input.reason },
            returnBenefitHandler
          ),
        ],
      });
      return { success: true as const, axes: lastResult<"return_benefit">(results).axesAfter };
    }),

  /** T26 (رفض): بسبب مكتوب، والاقتراح rejected، والمنحة غير محددة. الخلل في القرار نفسه مساره reopenDecision. */
  rejectProposal: permissionProcedure("benefit.approve")
    .input(z.object({ proposalId, reason: resolveReason, idempotencyKey: idempotencyKeyInput }))
    .mutation(async ({ ctx, input }) => {
      const applicationId = await proposalApplication(ctx.user.id, input.proposalId);
      const results = await runTransitions(ctx, {
        applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "reject_benefit",
            { proposalId: input.proposalId, reason: input.reason },
            rejectBenefitHandler
          ),
        ],
      });
      return { success: true as const, axes: lastResult<"reject_benefit">(results).axesAfter };
    }),

  /**
   * بوابة الصرف (وحدة الصرف معطّلة في هذا الإصدار): حواجب الصرف للطلب، وفيها disbursement_disabled دائمًا. النطاق على نمط getForApplication
   * قارئ الطلب من الموظفين، أو المالية على طلب محسوم منحته معتمدة فقط. لا تُعاد أي بيانات للطلب غير الحواجب.
   */
  gateStatus: permissionProcedure("application.read.approvedBenefits", "benefit.read")
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await database();
      const rows = await db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.id, input.applicationId))
        .limit(1);
      const application = rows[0];
      if (!application) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
      const axes = axesFromRow(application);
      const staffScope =
        hasPermission(ctx.user, "benefit.read") &&
        isStaffReadScope(applicationReadScope(ctx.user, application));
      const financeScope =
        hasPermission(ctx.user, "application.read.approvedBenefits") &&
        axes.request === "decided" &&
        axes.grant === "approved" &&
        !applicationPartyConflictError(ctx.user.id, application);
      if (!staffScope && !financeScope)
        throw new TRPCError({ code: "FORBIDDEN", message: OUT_OF_SCOPE_BENEFIT_MESSAGE });
      return { blockers: disbursementGateBlockers(axes) as string[] };
    }),

  /**
   * عرض المالية: المنافع المعتمدة فقط، أي المنحة approved والطلب decided (لا state = 'approved')، مع تقدم الاعتمادين.
   * لا تُرجع بيانات الطلب أو مستنداته أو بيانات المتقدم سوى المرجع والاسم والمبلغ ونوع المستفيد.
   * عرض قراءة قبل الصرف؛ لا ينشئ أمر صرف ولا دفعة ولا تحويلًا.
   */
  approvedList: permissionProcedure("application.read.approvedBenefits")
    .input(
      z.object({ limit: z.number().int().min(1).max(200).default(100) }).default({ limit: 100 })
    )
    .query(async ({ input }) => {
      const db = await database();
      const rows = await db
        .select({
          proposalId: applicationBenefitProposals.id,
          referenceCode: supportApplications.referenceCode,
          applicantName: users.name,
          proposedAmount: applicationBenefitProposals.proposedAmount,
          cappedAmount: applicationBenefitProposals.cappedAmount,
          calculatedAmount: applicationBenefitProposals.calculatedAmount,
          reviewedAt: applicationBenefitProposals.reviewedAt,
          recipientType: benefitRules.recipientType,
          recipientVerificationRequired: benefitRules.recipientVerificationRequired,
          dualApprovalRequired: benefitRules.dualApprovalRequired,
        })
        .from(applicationBenefitProposals)
        .innerJoin(
          supportApplications,
          eq(applicationBenefitProposals.applicationId, supportApplications.id)
        )
        .innerJoin(users, eq(supportApplications.applicantUserId, users.id))
        .leftJoin(benefitRules, eq(applicationBenefitProposals.benefitRuleId, benefitRules.id))
        .where(
          and(
            eq(applicationBenefitProposals.status, "approved"),
            eq(supportApplications.grantStatus, "approved"),
            eq(supportApplications.requestStatus, "decided")
          )
        )
        .orderBy(desc(applicationBenefitProposals.reviewedAt))
        .limit(input.limit);
      const approvals = rows.length
        ? await db
            .select({
              proposalId: benefitProposalApprovals.proposalId,
              approvalOrder: benefitProposalApprovals.approvalOrder,
              approvedByUserId: benefitProposalApprovals.approvedByUserId,
              approvedAt: benefitProposalApprovals.approvedAt,
            })
            .from(benefitProposalApprovals)
            .where(
              inArray(
                benefitProposalApprovals.proposalId,
                rows.map(row => row.proposalId)
              )
            )
            .orderBy(benefitProposalApprovals.proposalId, benefitProposalApprovals.approvalOrder)
        : [];
      const items = rows.map(row => {
        const proposalApprovals = approvals.filter(
          approval => approval.proposalId === row.proposalId
        );
        return {
          proposalId: row.proposalId,
          referenceCode: row.referenceCode,
          applicantName: row.applicantName ?? "مستفيد مسجل",
          amount: row.proposedAmount ?? row.cappedAmount ?? row.calculatedAmount,
          recipientType: row.recipientType ?? "applicant",
          recipientVerificationRequired: row.recipientVerificationRequired === 1,
          approvals: benefitApprovalProgress(
            proposalApprovals,
            approvalsRequiredFor(row.dualApprovalRequired)
          ),
          approvalDates: proposalApprovals.map(approval => ({
            approvalOrder: approval.approvalOrder,
            approvedAt: approval.approvedAt,
          })),
          reviewedAt: row.reviewedAt,
        };
      });
      return {
        items,
        notice:
          "عرض قراءة للمنافع المعتمدة قبل الصرف. لا يتضمن بيانات بنكية ولا ينشئ أمر صرف أو دفعة أو تحويلًا.",
      };
    }),
});
