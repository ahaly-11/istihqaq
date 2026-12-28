/**
 * مهمة appeal_window_expiry، مسجّلة في server/jobs/registry.ts.
 * العقد: يقرأ حتى ctx.batchLimit مهلة appeal_window مفتوحة dueAt ≤ ctx.now (بالفهرس على status وdueAt، ومرتبة بـ dueAt ثم id)،
 * ولكل منها expireAppealWindow(tx, id, ctx.now) من server/workflow/deadlines.ts: تحديث شرطي واحد status = 'expired' وopenKey = NULL
 * وclosedAt وclosedReason = 'expired'، فتكرارها لا يغيّر شيئًا. تعيد processedCount = عدد ما أنهته فعلًا.
 * لا انتقال ولا إشعار ولا تغيير في محور الاعتراض (المهلة وحدها)، ولا تكتب المهمة جدول application_deadlines مباشرة: deadlines.ts كاتب openKey
 * الوحيد. وWORKFLOW_FREEZE=true يتخطى النبضة كما في completion_expiry.
 * T27 بعد الانقضاء يرفضه appeal_window_open بـ appeal_window_closed، سواء عملت المهمة أم لم تعمل بعد (الفحص يقارن dueAt بـ now).
 * لا إشعار عند الانقضاء.
 */
import { and, asc, eq, lte } from "drizzle-orm";
import { applicationDeadlines } from "../../drizzle/schema";
import { workflowFrozen } from "../workflow/contract";
import { expireAppealWindow } from "../workflow/deadlines";
import type { JobRunner } from "./registry";
import { jobOutcome, truncateSeconds } from "./deadlineReminders";

export const runAppealWindowExpiry: JobRunner = async ctx => {
  if (workflowFrozen(ctx.env)) return { processedCount: 0, note: "workflow_frozen" };
  const now = truncateSeconds(ctx.now);
  const rows = await ctx.db
    .select({ id: applicationDeadlines.id })
    .from(applicationDeadlines)
    .where(
      and(
        eq(applicationDeadlines.status, "open"),
        eq(applicationDeadlines.kind, "appeal_window"),
        lte(applicationDeadlines.dueAt, now)
      )
    )
    .orderBy(asc(applicationDeadlines.dueAt), asc(applicationDeadlines.id))
    .limit(ctx.batchLimit);
  const failures: string[] = [];
  let expired = 0;
  let unchanged = 0;
  for (const row of rows) {
    try {
      // شرطية: مهلة أُغلقت في الأثناء (T22 ألغاها، أو نبضة أخرى أنهتها) لا تتغير، فلا تُعد.
      if (await expireAppealWindow(ctx.db, row.id, now)) expired += 1;
      else unchanged += 1;
    } catch (error) {
      failures.push(`deadline ${row.id}: ${(error as Error).message}`);
    }
  }
  ctx.log(
    `appeal window expiry expired=${expired} unchanged=${unchanged} failed=${failures.length}`
  );
  return jobOutcome(expired, failures, `expired=${expired} unchanged=${unchanged}`);
};
