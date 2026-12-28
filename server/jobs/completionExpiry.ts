/**
 * المهمة completion_expiry (والبطاقة T09). لكل مهلة استكمال مفتوحة تحقق شرط الإغلاق (administrativeCloseEligibleAt)
 * now ≥ max(dueAt، reminder2SentAt + 24 ساعة)، والتذكيران مرسلان كلاهما. dueAt نهاية يوم الرياض (completionDeadlineSchedule)، فلا
 * يجد المتقدم مهلته منتهية مساء اليوم المعروض له، ولا يقع تذكير ثانٍ وإغلاق في دقائق بعد توقف طويل.
 * runTransitions(systemContext('completion_expiry'), { applicationId, steps: [administrative_close({ deadlineId })], idempotencyKey: sys:deadline:{id}:expire }).
 * المعالج يعيد قراءة المهلة المفتوحة الحالية للطلب تحت القفل، ويتخطى بلا خطأ (skip) إن مُدّدت (T07: معرّف جديد) أو أُغلقت أو لم يحن
 * وقتها بعد تمديد تلقائي، فتشغيل المجدول بمعرّف المهلة القديمة لا يغلق شيئًا. الإغلاق إداري لا رفض، ويُستأنف بـ resume_closed.
 * طلبات الاستكمال المرحّلة (legacy_migration) بلا مهلة، فلا تُغلق آليًا أبدًا.
 */
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { applicationDeadlines, supportApplications } from "../../drizzle/schema";
import { administrativeCloseEligibleAt } from "@shared/workflow/workflowConfig";
import { runTransitions } from "../workflow/executor";
import {
  step,
  systemContext,
  systemIdempotencyKey,
  workflowFrozen,
  type AnyTransitionStep,
  type HandlerContext,
  type HandlerResult,
} from "../workflow/contract";
import type { JobContext, JobResult } from "./registry";
import { jobOutcome, truncateSeconds } from "./deadlineReminders";

export type AdministrativeCloseInput = { deadlineId: number };
export type AdministrativeCloseOutput = { deadlineId: number; closedAt: string };

declare module "../workflow/contract" {
  interface TransitionInputMap {
    administrative_close: AdministrativeCloseInput;
  }
  interface TransitionOutputMap {
    administrative_close: AdministrativeCloseOutput;
  }
}

export const COMPLETION_TIMEOUT_REASON = "completion_timeout";
const DAY_MS = 24 * 60 * 60 * 1000;

/** T09: يغلق إداريًا فقط إن كانت المهلة المفتوحة الحالية للطلب هي نفسها (openKey) وحلّ وقت إغلاقها. */
export async function administrativeCloseHandler(
  context: HandlerContext<"administrative_close">
): Promise<HandlerResult<"administrative_close">> {
  const { deadlineId } = context.input;
  const applicationId = context.app?.id ?? 0;
  const rows = await context.tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.openKey, `${applicationId}:completion`))
    .limit(1);
  const current = rows[0];
  if (!current || current.id !== deadlineId || current.status !== "open") return { skip: true };
  const eligibleAt = administrativeCloseEligibleAt(current);
  if (!eligibleAt || eligibleAt.getTime() > context.now.getTime()) return { skip: true };
  return {
    applicationColumns: {
      closedAt: context.now,
      closedReasonCode: COMPLETION_TIMEOUT_REASON,
      stopReasonCode: COMPLETION_TIMEOUT_REASON,
    },
    dedupe: { scheme: "deadline_expire", deadlineId },
    event: {
      message: "أُغلق الطلب إداريًا بانقضاء مهلة الاستكمال بعد التذكيرين، دون رفض.",
      reasonCode: COMPLETION_TIMEOUT_REASON,
      metadata: {
        deadlineId,
        dueAt: current.dueAt.toISOString(),
        reminder2SentAt: current.reminder2SentAt?.toISOString() ?? null,
      },
    },
    result: { deadlineId, closedAt: context.now.toISOString() },
  };
}

export const administrativeCloseSteps = (deadlineId: number): readonly AnyTransitionStep[] => [
  step("administrative_close", { deadlineId }, administrativeCloseHandler),
];

export async function runCompletionExpiry(ctx: JobContext): Promise<JobResult> {
  if (workflowFrozen(ctx.env)) return { processedCount: 0, note: "workflow_frozen" };
  const now = truncateSeconds(ctx.now);
  // تصفية أولى بالفهرس (status، dueAt) ثم الشرط الدقيق في الذاكرة بالدالة المشتركة.
  const rows = await ctx.db
    .select({
      id: applicationDeadlines.id,
      applicationId: applicationDeadlines.applicationId,
      dueAt: applicationDeadlines.dueAt,
      reminder1SentAt: applicationDeadlines.reminder1SentAt,
      reminder2SentAt: applicationDeadlines.reminder2SentAt,
    })
    .from(applicationDeadlines)
    .innerJoin(supportApplications, eq(supportApplications.id, applicationDeadlines.applicationId))
    .where(
      and(
        eq(applicationDeadlines.status, "open"),
        eq(applicationDeadlines.kind, "completion"),
        lte(applicationDeadlines.dueAt, now),
        isNotNull(applicationDeadlines.reminder1SentAt),
        isNotNull(applicationDeadlines.reminder2SentAt),
        lte(applicationDeadlines.reminder2SentAt, new Date(now.getTime() - DAY_MS)),
        eq(supportApplications.requestStatus, "submitted"),
        eq(supportApplications.verificationStatus, "incomplete")
      )
    )
    .orderBy(asc(applicationDeadlines.dueAt), asc(applicationDeadlines.id))
    .limit(ctx.batchLimit);
  const failures: string[] = [];
  let closed = 0,
    skipped = 0;
  for (const row of rows) {
    const eligibleAt = administrativeCloseEligibleAt(row);
    if (!eligibleAt || eligibleAt.getTime() > now.getTime()) continue;
    try {
      const results = await runTransitions(systemContext("completion_expiry"), {
        applicationId: row.applicationId,
        idempotencyKey: systemIdempotencyKey("deadline", row.id, "expire"),
        steps: administrativeCloseSteps(row.id),
        now,
      });
      if (results.at(-1)?.skipped) skipped += 1;
      else closed += 1;
    } catch (error) {
      // سباق حميد: مُددت المهلة (T07) أو أُغلقت أو استُكمل الطلب بين الاختيار والقفل، فرفض فحص الدخول الخطوة. لا يُعد فشلًا.
      const current = await ctx.db
        .select({ id: applicationDeadlines.id })
        .from(applicationDeadlines)
        .where(
          and(
            eq(applicationDeadlines.openKey, `${row.applicationId}:completion`),
            eq(applicationDeadlines.status, "open")
          )
        )
        .limit(1);
      if (current[0]?.id !== row.id) skipped += 1;
      else failures.push(`deadline ${row.id}: ${(error as Error).message}`);
    }
  }
  ctx.log(`completion expiry closed=${closed} skipped=${skipped} failed=${failures.length}`);
  return jobOutcome(closed, failures, `closed=${closed} skipped=${skipped}`);
}
