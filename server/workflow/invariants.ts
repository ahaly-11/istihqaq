/**
 * ثوابت المحاور على الجداول: I3 وI8 وI9 تقرأ جداول غير المحاور، فيفحصها المنفّذ داخل القفل نفسه بعد خطوات
 * المعالجات وآثار المهل، وقبل الإشعارات. المخالفة خطأ داخلي يلغي المعاملة كلها (لا يُحفظ شيء)، ورموزها في cause.
 * الجولات: openRoundCount = جولات الطلب المفتوحة (I3 لـ awaiting_vote، وI7)، وhasDecisionReadyRound = أحدث جولة مغلقة
 * للطلب نتيجتها decision_ready (I3 لـ awaiting_decision).
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationDeadlines,
  applicationDecisions,
  completionRequests,
  deliberationRounds,
} from "../../drizzle/schema";
import type { Axes } from "@shared/workflow/axes";
import {
  axisInvariantViolations,
  type InvariantFacts,
  type InvariantViolation,
} from "@shared/workflow/axisInvariants";
import type { DecisionResult } from "@shared/workflow/legacyState";
import type { Tx } from "./contract";

export class AxisInvariantError extends Error {
  constructor(readonly violations: InvariantViolation[]) {
    super(violations.map(item => `${item.code}: ${item.messageAr}`).join(" | "));
    this.name = "AxisInvariantError";
  }
}

export const INVARIANT_FAILURE_MESSAGE =
  "تعذر حفظ الإجراء لأنه يخالف قواعد حالة الطلب، فلم يُحفظ منه شيء. أبلغ فريق الدعم الفني.";

export type InvariantSubject = {
  id: number;
  currentDecisionId: number | null;
  stopReasonCode: string | null;
};

/** نتيجة القرار الذي يشير إليه currentDecisionId، أو null. */
export async function decisionResultOf(
  tx: Tx,
  decisionId: number | null | undefined
): Promise<DecisionResult | null> {
  if (!decisionId) return null;
  const rows = await tx
    .select({ result: applicationDecisions.result })
    .from(applicationDecisions)
    .where(eq(applicationDecisions.id, decisionId))
    .limit(1);
  return (rows[0]?.result as DecisionResult | undefined) ?? null;
}

/** حقائق الثوابت من الجداول داخل المعاملة (بعد آثار المهل للخطوات). */
export async function loadInvariantFacts(tx: Tx, app: InvariantSubject): Promise<InvariantFacts> {
  const [requests, deadlines, currentDecisionResult, openRounds, latestClosed] = await Promise.all([
    tx
      .select({ id: completionRequests.id })
      .from(completionRequests)
      .where(
        and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
      ),
    tx
      .select({ id: applicationDeadlines.id })
      .from(applicationDeadlines)
      .where(
        and(
          eq(applicationDeadlines.applicationId, app.id),
          eq(applicationDeadlines.kind, "completion"),
          eq(applicationDeadlines.status, "open")
        )
      ),
    decisionResultOf(tx, app.currentDecisionId),
    tx
      .select({ id: deliberationRounds.id })
      .from(deliberationRounds)
      .where(
        and(eq(deliberationRounds.applicationId, app.id), eq(deliberationRounds.status, "open"))
      ),
    tx
      .select({ outcome: deliberationRounds.outcome })
      .from(deliberationRounds)
      .where(
        and(eq(deliberationRounds.applicationId, app.id), eq(deliberationRounds.status, "closed"))
      )
      .orderBy(desc(deliberationRounds.roundNumber))
      .limit(1),
  ]);
  return {
    currentDecisionId: app.currentDecisionId,
    currentDecisionResult,
    openRoundCount: openRounds.length,
    hasDecisionReadyRound: latestClosed[0]?.outcome === "decision_ready",
    openCompletionRequestCount: requests.length,
    openCompletionDeadlineCount: deadlines.length,
    stopReasonCode: app.stopReasonCode,
  };
}

/** يرمي خطأ داخليًا بكل المخالفات إن لم تحقق المحاور (مع حقائق الجداول) الثوابت I1 إلى I9. */
export async function assertInvariants(tx: Tx, app: InvariantSubject, axes: Axes): Promise<void> {
  const violations = axisInvariantViolations(axes, await loadInvariantFacts(tx, app));
  if (violations.length)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `${INVARIANT_FAILURE_MESSAGE} (${Array.from(new Set(violations.map(item => item.code))).join("، ")})`,
      cause: new AxisInvariantError(violations),
    });
}
