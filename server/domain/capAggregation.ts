/**
 * السقف المجمّع للأسرة: فحوص الدخول التي يسجلها server/workflow/entryChecks.ts:
 *  - capCheck: يقفل الأسرة (SELECT id FROM households WHERE id = ? FOR UPDATE)، ثم يجمع المحتسب (pending_approval وapproved وcountedUntil > now،
 *    بشروط activeCommitmentsTotal نفسها) بقراءة مقفلة، ثم يقارن بالسقف. القراءة المقفلة لازمة: لقطة المعاملة (REPEATABLE READ) تُؤخذ عند أول
 *    قراءة في فحوص المنفّذ قبل القفل، فتغيب عنها التزامات معاملة التزمت وهي تحمل القفل (اقتراحان متزامنان لأسرة واحدة).
 *  - householdLinkedCheck (T23): بلا سقف يمر، وبسقف بلا أسرة cap_scope_unresolved.
 * - capCheckEntry (T23): capCheck بمبلغ benefitProposalPlan ومفتاح needKeyFor(رمز المنتج)، ثم cap_exceeded. السقف صارم بلا استثناء، ولا سقف مستقل لكل بند: الفحص على المجموع.
 *  - capNotExceededCheck (T29): لقبول «طلب استثناء» وحده، بمبلغ حزمة القرار المعترض عليه (recommendedAmount ثم tableAmount)، وexcludeApplicationId.
 * الفحوص الثلاثة خلف الميزة «الأسرة والسقف» (FEATURE_GATED_ENTRY_CHECKS)، وهي مفعّلة في WORKFLOW_ACTIVE_FEATURES، ويعطّلها الاختبار بـ withWorkflowFeaturesForTest.
 * والكتابة في benefit_commitments لكاتبها الوحيد server/workflow/commitments.ts؛ هنا قراءة فقط.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDecisions,
  benefitCommitments,
  benefitRules,
  deliberationPackages,
  households,
  supportTypes,
} from "../../drizzle/schema";
import { needKeyFor } from "@shared/workflow/household";
import type {
  EntryCheckContext,
  EntryCheckResult,
  LockedApplication,
  Tx,
} from "../workflow/contract";
import { benefitProposalPlan } from "./benefitApproval";

export type CapCheckResult =
  /** القاعدة بلا capAmount: لا فحص (ملاحظة الحدث يكتبها المعالج). */
  | { kind: "no_cap" }
  /** سقف ولا أسرة. */
  | { kind: "scope_unresolved" }
  | { kind: "ok"; capAmount: number; committed: number; remaining: number }
  | {
      kind: "exceeded";
      capAmount: number;
      committed: number;
      requested: number;
      messageAr: string;
    };

/** رسالة cap_scope_unresolved. */
export const CAP_SCOPE_UNRESOLVED_MESSAGE =
  "اربط الطلب بأسرة قبل اقتراح مبلغ في برنامج له سقف للأسرة.";
/** رسالة cap_exceeded بالسقف بخانتين، والافتراض المعتمد مؤقتًا: (حاجة واحدة لكل منتج) (من تاريخ الاعتماد). */
export const capExceededMessage = (capAmount: number): string =>
  `يتجاوز مجموع المحتسب للأسرة في هذا البرنامج خلال 12 شهرًا السقف (${capAmount.toFixed(2)}). الافتراض المعتمد مؤقتًا: حاجة واحدة لكل برنامج، والنافذة من تاريخ الاعتماد.`;

/** بالهللات، فلا يخطئ الجمع العشري (0.1 + 0.2). */
const cents = (value: number): number => Math.round(value * 100);
const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * المحتسب بشروط activeCommitmentsTotal (server/workflow/commitments.ts) تمامًا، بقراءة مقفلة (FOR SHARE) بعد قفل الأسرة. يُجمع بالهللات.
 */
async function lockedCommittedTotal(
  tx: Tx,
  input: {
    householdId: number;
    supportTypeId: number;
    needKey: string;
    now: Date;
    excludeApplicationId?: number;
  }
): Promise<number> {
  const conditions = [
    eq(benefitCommitments.householdId, input.householdId),
    eq(benefitCommitments.supportTypeId, input.supportTypeId),
    eq(benefitCommitments.needKey, input.needKey),
    inArray(benefitCommitments.status, ["pending_approval", "approved"]),
    gt(benefitCommitments.countedUntil, input.now),
  ];
  if (input.excludeApplicationId !== undefined)
    conditions.push(ne(benefitCommitments.applicationId, input.excludeApplicationId));
  const rows = await tx
    .select({ amount: benefitCommitments.amount })
    .from(benefitCommitments)
    .where(and(...conditions))
    .for("share");
  return rows.reduce((sum, row) => sum + cents(Number(row.amount)), 0) / 100;
}

/** يقفل الأسرة (SELECT id FROM households WHERE id = ? FOR UPDATE) ثم يجمع المحتسب ويقارن. القفل يبقى حتى نهاية معاملة المنفّذ. */
export async function capCheck(
  tx: Tx,
  input: {
    householdId: number | null;
    supportTypeId: number;
    needKey: string;
    amount: number;
    capAmount: number | null;
    now: Date;
    excludeApplicationId?: number;
  }
): Promise<CapCheckResult> {
  if (input.capAmount === null || input.capAmount === undefined) return { kind: "no_cap" };
  if (input.householdId === null || input.householdId === undefined)
    return { kind: "scope_unresolved" };
  const locked = await tx
    .select({ id: households.id })
    .from(households)
    .where(eq(households.id, input.householdId))
    .limit(1)
    .for("update");
  if (!locked[0])
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "أسرة الطلب غير موجودة." });
  const committed = await lockedCommittedTotal(tx, {
    householdId: input.householdId,
    supportTypeId: input.supportTypeId,
    needKey: input.needKey,
    now: input.now,
    ...(input.excludeApplicationId !== undefined
      ? { excludeApplicationId: input.excludeApplicationId }
      : {}),
  });
  const capAmount = input.capAmount;
  if (cents(committed) + cents(input.amount) > cents(capAmount))
    return {
      kind: "exceeded",
      capAmount,
      committed,
      requested: input.amount,
      messageAr: capExceededMessage(capAmount),
    };
  return {
    kind: "ok",
    capAmount,
    committed,
    remaining: (cents(capAmount) - cents(committed) - cents(input.amount)) / 100,
  };
}

// ── فحوص الدخول ──

const OK: EntryCheckResult = { ok: true };
const fail = (
  stops: Extract<EntryCheckResult, { ok: false }>["stops"],
  message: string
): EntryCheckResult => ({ ok: false, stops, message });
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const requireApp = (app: LockedApplication | null): LockedApplication => {
  if (!app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "فحص السقف يحتاج صف الطلب المقفل.",
    });
  return app;
};
const positiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
async function needKeyOf(tx: Tx, supportTypeId: number): Promise<string> {
  const [type] = await tx
    .select({ code: supportTypes.code })
    .from(supportTypes)
    .where(eq(supportTypes.id, supportTypeId))
    .limit(1);
  // حاجة واحدة لكل منتج، فالمفتاح رمز المنتج كما يكتبه وصل الأساس في T23 (benefitApproval.ts).
  return needKeyFor(type?.code ?? String(supportTypeId));
}

/** T23 household_linked: بلا capAmount في القاعدة يمر، وبسقف وبلا householdId cap_scope_unresolved. */
export async function householdLinkedCheck(context: EntryCheckContext): Promise<EntryCheckResult> {
  const app = requireApp(context.app);
  const plan = await benefitProposalPlan(context.tx, app, {});
  const capAmount = numberOrNull(plan?.rule.capAmount);
  if (capAmount === null) return OK;
  return app.householdId === null || app.householdId === undefined
    ? fail(["cap_scope_unresolved"], CAP_SCOPE_UNRESOLVED_MESSAGE)
    : OK;
}

/** T23 cap_check: capCheck بمبلغ benefitProposalPlan (المبلغ المفقود يوقفه amount_within_presented)، ثم cap_exceeded أو cap_scope_unresolved. */
export async function capCheckEntry(context: EntryCheckContext): Promise<EntryCheckResult> {
  const app = requireApp(context.app);
  const plan = await benefitProposalPlan(context.tx, app, record(context.input));
  if (!plan || plan.amount === null) return OK;
  const result = await capCheck(context.tx, {
    householdId: app.householdId ?? null,
    supportTypeId: app.supportTypeId,
    needKey: await needKeyOf(context.tx, app.supportTypeId),
    amount: plan.amount,
    capAmount: numberOrNull(plan.rule.capAmount),
    now: context.now,
  });
  if (result.kind === "scope_unresolved")
    return fail(["cap_scope_unresolved"], CAP_SCOPE_UNRESOLVED_MESSAGE);
  if (result.kind === "exceeded") return fail(["cap_exceeded"], result.messageAr);
  return OK;
}

/**
 * T29 cap_not_exceeded: لـ outcome = accepted وtype = exception_request وحدهما. المبلغ recommendedAmount ثم tableAmount لحزمة القرار المعترض
 * عليه، والسقف من قاعدة النسخة المثبتة، وexcludeApplicationId = الطلب نفسه. وغير ذلك يمر (بلا مبلغ أو بلا سقف أو بلا أسرة: لا شيء يُجمع،
 * وT23 اللاحق يفحص الأسرة). appealId لا يخص الطلب: FORBIDDEN (IDOR).
 */
export async function capNotExceededCheck(context: EntryCheckContext): Promise<EntryCheckResult> {
  const input = record(context.input);
  if (input.outcome !== "accepted") return OK;
  const app = requireApp(context.app);
  const appealId = positiveInt(input.appealId);
  const [appeal] = appealId
    ? await context.tx
        .select({ type: applicationAppeals.type, decisionId: applicationAppeals.decisionId })
        .from(applicationAppeals)
        .where(
          and(eq(applicationAppeals.id, appealId), eq(applicationAppeals.applicationId, app.id))
        )
        .limit(1)
    : [];
  if (!appeal) throw new TRPCError({ code: "FORBIDDEN", message: "الاعتراض لا يخص هذا الطلب." });
  if (appeal.type !== "exception_request") return OK;
  const [decision] = await context.tx
    .select({ packageId: applicationDecisions.packageId })
    .from(applicationDecisions)
    .where(
      and(
        eq(applicationDecisions.id, appeal.decisionId),
        eq(applicationDecisions.applicationId, app.id)
      )
    )
    .limit(1);
  const [pkg] = decision?.packageId
    ? await context.tx
        .select({
          recommendedAmount: deliberationPackages.recommendedAmount,
          tableAmount: deliberationPackages.tableAmount,
        })
        .from(deliberationPackages)
        .where(
          and(
            eq(deliberationPackages.id, decision.packageId),
            eq(deliberationPackages.applicationId, app.id)
          )
        )
        .limit(1)
    : [];
  const amount = numberOrNull(pkg?.recommendedAmount ?? pkg?.tableAmount ?? null);
  if (amount === null || !app.selectedPolicyVersionId) return OK;
  const [rule] = await context.tx
    .select({ capAmount: benefitRules.capAmount })
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, app.selectedPolicyVersionId))
    .limit(1);
  const result = await capCheck(context.tx, {
    householdId: app.householdId ?? null,
    supportTypeId: app.supportTypeId,
    needKey: await needKeyOf(context.tx, app.supportTypeId),
    amount,
    capAmount: numberOrNull(rule?.capAmount),
    now: context.now,
    excludeApplicationId: app.id,
  });
  return result.kind === "exceeded" ? fail(["cap_exceeded"], result.messageAr) : OK;
}
