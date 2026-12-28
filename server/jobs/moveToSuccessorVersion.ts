/**
 * المهمة move_to_successor_version: تنقل الطلبات القائمة المنتظرة إلى النسخة التالية. تعمل بعد activate_scheduled_versions مباشرة في النبضة نفسها،
 * فالنسخة المجدولة التي حلّ موعدها تُنقل إليها الطلبات المنتظرة في النبضة التي فُعّلت فيها. وهي ضمان التنفيذ لما زاد على حد النشر الفوري،
 * وللطلب المغلق إداريًا، ولأي سباق. متساوية الأثر: مفتاح منع تكرار ثابت لكل طلب ونسختيه (sys:vmove:{طلب}:{من}:{إلى})، وأقصى ctx.batchLimit
 * طلب في النبضة. مع تجميد سير العمل (WORKFLOW_FREEZE) لا تفعل شيئًا. التنفيذ في server/workflow/versionMove.ts.
 */
import { moveApplicationsToSuccessor } from "../workflow/versionMove";
import { jobOutcome, truncateSeconds } from "./deadlineReminders";
import type { JobRunner } from "./registry";

export const runMoveToSuccessorVersion: JobRunner = async ctx => {
  const outcome = await moveApplicationsToSuccessor(ctx.db, {
    now: truncateSeconds(ctx.now),
    limit: ctx.batchLimit,
    env: ctx.env,
  });
  ctx.log(
    `move_to_successor_version moved=${outcome.moved} skipped=${outcome.skipped} failed=${outcome.failures.length}`
  );
  return jobOutcome(
    outcome.moved,
    outcome.failures,
    `moved=${outcome.moved} skipped=${outcome.skipped}`
  );
};
