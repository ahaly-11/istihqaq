/**
 * المهمة deadline_reminders. لكل مهلة استكمال مفتوحة حلّ موعد تذكيرها i ولم يُرسل
 * runTransitions(systemContext('deadline_reminders'), { applicationId, idempotencyKey: systemIdempotencyKey('deadline', id, 'r' + i), steps }).
 * - steps: إن تأخر الإرسال عن reminder{i}DueAt أكثر من 24 ساعة («التوقف الطويل لا يختصر حق المتقدم») فالخطوة الأولى
 *   step("auto_extend_deadline", { deadlineId, index }) ومعالجها يعيد deadline: { newDueAt: dueAt + التأخر، extensionReason } وdedupe
 *   deadline_auto_extend (المفتاح deadline:{id}:x{i}:{userId}). ثم دائمًا step("send_reminder", { deadlineId, index }) ومعالجها يكتب
 *   UPDATE application_deadlines SET reminder{i}SentAt=? WHERE id=? AND reminder{i}SentAt IS NULL AND status='open' داخل معاملة المنفّذ
 *   بعد القفل، ويعيد notify: [`completion_reminder_${i}`] وdedupe deadline_reminder (المفتاح deadline:{id}:r{i}:{userId}).
 * - لا يمرر أي معالج dueAtAr: المنفّذ يقرؤه من المهلة المفتوحة بعد آثار الخطوة، فيحمل التذكير الموعد بعد التمديد.
 * - تساوي الأثر: الاختيار بشرط reminder{i}SentAt IS NULL، والكتابة الشرطية نفسها تحت القفل، ومفتاح النظام، وdedupeKey بالمستلم.
 *   تشغيل المهمة مرتين لا يكرر تذكيرًا ولا إشعارًا. وإن أُغلقت المهلة أو استُبدلت في الأثناء يعيد المعالج skip.
 * - التذكير الثاني لا يسبق الأول، ولا يُرسل في النبضة نفسها التي أُرسل فيها الأول لمهلة واحدة.
 * - WORKFLOW_FREEZE=true: لا محاولة (note: workflow_frozen).
 * - المنفّذ يطبّع now إلى ثانية كاملة (wholeSeconds في executor.ts)، فتحسب المعالجات المواعيد من context.now لا من ساعة النبضة الخام.
 */
import { and, asc, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { applicationDeadlines, supportApplications } from "../../drizzle/schema";
import { runTransitions } from "../workflow/executor";
import {
  step,
  systemContext,
  systemIdempotencyKey,
  workflowFrozen,
  type HandlerContext,
  type HandlerResult,
  type AnyTransitionStep,
  type Tx,
} from "../workflow/contract";
import type { JobContext, JobResult } from "./registry";

export type ReminderIndex = 1 | 2;
export type ReminderStepInput = { deadlineId: number; index: ReminderIndex };
export type ReminderStepOutput = { deadlineId: number; index: ReminderIndex; sentAt: string };
export type AutoExtendStepOutput = {
  deadlineId: number;
  index: ReminderIndex;
  previousDueAt: string;
  newDueAt: string;
  delaySeconds: number;
};

declare module "../workflow/contract" {
  interface TransitionInputMap {
    send_reminder: ReminderStepInput;
    auto_extend_deadline: ReminderStepInput;
  }
  interface TransitionOutputMap {
    send_reminder: ReminderStepOutput;
    auto_extend_deadline: AutoExtendStepOutput;
  }
}

// ── أدوات مشتركة لملفات المهام (هنا لا في scheduler.ts: السجل يستورد المهام، فاستيراد المهام للمجدول دورة تكسر JOB_REGISTRY) ──

/** ساعة النبضة بثوانٍ كاملة: أعمدة timestamp في MySQL بلا كسور، فلا يُقرَّب وقت مكتوب إلى ما بعد now فيفشل فحص «حلّ الموعد». */
export function truncateSeconds(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 1000) * 1000);
}

/** نتيجة مهمة: إن تعذر عنصر أو أكثر تُرمى بعد إكمال البقية، فيُسجَّل الصف failed ومعه عدد ما عولج والسبب. */
export function jobOutcome(
  processedCount: number,
  failures: readonly string[],
  note?: string
): JobResult {
  if (failures.length)
    throw Object.assign(new Error(`${failures.length} عنصر تعذر: ${failures.join("; ")}`), {
      processedCount,
    });
  return { processedCount, note };
}

const HOUR_MS = 60 * 60 * 1000;
/** تذكير يُرسل بعد موعده بأكثر من هذا يمدد dueAt بالفرق. */
export const LATE_REMINDER_THRESHOLD_MS = 24 * HOUR_MS;
export const AUTO_EXTEND_REASON = "auto_extended_late_reminder";

const sentColumn = (index: ReminderIndex) =>
  index === 1 ? applicationDeadlines.reminder1SentAt : applicationDeadlines.reminder2SentAt;
const dueColumn = (index: ReminderIndex) =>
  index === 1 ? applicationDeadlines.reminder1DueAt : applicationDeadlines.reminder2DueAt;

/** المهلة كما هي تحت قفل الطلب (كل كاتب للمهل يقفل صف الطلب أولًا). */
async function deadlineUnderLock(tx: Tx, applicationId: number, deadlineId: number) {
  const rows = await tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.id, deadlineId))
    .limit(1);
  const row = rows[0];
  if (
    !row ||
    row.applicationId !== applicationId ||
    row.kind !== "completion" ||
    row.status !== "open"
  )
    return null;
  return row;
}

const appIdOf = (
  context: HandlerContext<"send_reminder"> | HandlerContext<"auto_extend_deadline">
) => context.app?.id ?? 0;

/** T08x: يمدد dueAt في المكان بمقدار تأخر التذكير (أثر extend في البطاقة يزيح التذكيرات غير المرسلة بالفرق نفسه). */
export async function autoExtendHandler(
  context: HandlerContext<"auto_extend_deadline">
): Promise<HandlerResult<"auto_extend_deadline">> {
  const { deadlineId, index } = context.input;
  const row = await deadlineUnderLock(context.tx, appIdOf(context), deadlineId);
  const dueAt = index === 1 ? row?.reminder1DueAt : row?.reminder2DueAt;
  const sentAt = index === 1 ? row?.reminder1SentAt : row?.reminder2SentAt;
  if (!row || !dueAt || sentAt) return { skip: true };
  const delayMs = context.now.getTime() - dueAt.getTime();
  if (delayMs <= LATE_REMINDER_THRESHOLD_MS) return { skip: true };
  const newDueAt = new Date(row.dueAt.getTime() + delayMs);
  return {
    deadline: { newDueAt, extensionReason: AUTO_EXTEND_REASON },
    dedupe: { scheme: "deadline_auto_extend", deadlineId, index },
    event: {
      message: `مُددت مهلة الاستكمال تلقائيًا لتأخر التذكير ${index === 1 ? "الأول" : "الثاني"} عن موعده أكثر من 24 ساعة.`,
      reasonCode: AUTO_EXTEND_REASON,
      metadata: {
        deadlineId,
        index,
        delaySeconds: Math.round(delayMs / 1000),
        previousDueAt: row.dueAt.toISOString(),
        newDueAt: newDueAt.toISOString(),
      },
    },
    result: {
      deadlineId,
      index,
      previousDueAt: row.dueAt.toISOString(),
      newDueAt: newDueAt.toISOString(),
      delaySeconds: Math.round(delayMs / 1000),
    },
  };
}

/** T08: يحجز التذكير بكتابة شرطية تحت القفل، ثم يسمّي قالبه. لا كتابة (skip) إن أُرسل أو أُغلقت المهلة في الأثناء. */
export async function sendReminderHandler(
  context: HandlerContext<"send_reminder">
): Promise<HandlerResult<"send_reminder">> {
  const { deadlineId, index } = context.input;
  const row = await deadlineUnderLock(context.tx, appIdOf(context), deadlineId);
  if (!row) return { skip: true };
  const updated = await context.tx
    .update(applicationDeadlines)
    .set(index === 1 ? { reminder1SentAt: context.now } : { reminder2SentAt: context.now })
    .where(
      and(
        eq(applicationDeadlines.id, deadlineId),
        isNull(sentColumn(index)),
        eq(applicationDeadlines.status, "open")
      )
    );
  if (affectedRows(updated) !== 1) return { skip: true };
  return {
    notify: [index === 1 ? "completion_reminder_1" : "completion_reminder_2"],
    dedupe: { scheme: "deadline_reminder", deadlineId, index },
    event: {
      message: `أُرسل التذكير ${index === 1 ? "الأول" : "الثاني"} بمهلة الاستكمال.`,
      metadata: { deadlineId, index },
    },
    result: { deadlineId, index, sentAt: context.now.toISOString() },
  };
}

/** عدد الصفوف المتأثرة من نتيجة mysql2 عبر drizzle ([ResultSetHeader, …] أو ResultSetHeader). */
export function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number } | undefined)?.affectedRows ?? 0);
}

/** الخطوات لتذكير واحد: تمديد تلقائي أولًا إن تأخر أكثر من 24 ساعة، ثم التذكير. */
export function reminderSteps(
  input: ReminderStepInput,
  reminderDueAt: Date,
  now: Date
): readonly AnyTransitionStep[] {
  const late = now.getTime() - reminderDueAt.getTime() > LATE_REMINDER_THRESHOLD_MS;
  return [
    ...(late ? [step("auto_extend_deadline", input, autoExtendHandler)] : []),
    step("send_reminder", input, sendReminderHandler),
  ];
}

type Candidate = { id: number; applicationId: number; dueAt: Date };

/** المرشحون للتذكير i بالفهرس (status، reminder{i}DueAt): مهلة استكمال مفتوحة لطلب مقدَّم ينتظر الاستكمال. */
async function candidates(
  ctx: JobContext,
  index: ReminderIndex,
  limit: number
): Promise<Candidate[]> {
  if (limit <= 0) return [];
  const due = dueColumn(index);
  const rows = await ctx.db
    .select({
      id: applicationDeadlines.id,
      applicationId: applicationDeadlines.applicationId,
      dueAt: due,
    })
    .from(applicationDeadlines)
    .innerJoin(supportApplications, eq(supportApplications.id, applicationDeadlines.applicationId))
    .where(
      and(
        eq(applicationDeadlines.status, "open"),
        eq(applicationDeadlines.kind, "completion"),
        isNotNull(due),
        lte(due, ctx.now),
        isNull(sentColumn(index)),
        eq(supportApplications.requestStatus, "submitted"),
        eq(supportApplications.verificationStatus, "incomplete"),
        // التذكير الثاني لا يسبق الأول.
        ...(index === 2
          ? [
              or(
                isNotNull(applicationDeadlines.reminder1SentAt),
                isNull(applicationDeadlines.reminder1DueAt)
              ),
            ]
          : [])
      )
    )
    .orderBy(asc(due), asc(applicationDeadlines.id))
    .limit(limit);
  return rows.map(row => ({
    id: row.id,
    applicationId: row.applicationId,
    dueAt: row.dueAt as Date,
  }));
}

/** هل ما زال التذكير i مستحقًا لمهلة مفتوحة (بعد خطأ، لتمييز السباق الحميد من الفشل الحقيقي)؟ */
async function reminderStillPending(
  db: JobContext["db"],
  deadlineId: number,
  index: ReminderIndex
): Promise<boolean> {
  const rows = await db
    .select({ id: applicationDeadlines.id })
    .from(applicationDeadlines)
    .where(
      and(
        eq(applicationDeadlines.id, deadlineId),
        eq(applicationDeadlines.status, "open"),
        isNull(sentColumn(index))
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function runDeadlineReminders(ctx: JobContext): Promise<JobResult> {
  // WORKFLOW_FREEZE: المنفّذ يرفض كل انتقال، فلا تُحاول المهمة ولا تُسجَّل فاشلة كل نبضة. التأخر بعد رفع التجميد
  // يعوضه التمديد التلقائي، والإغلاق يشترط التذكيرين و24 ساعة بعد الثاني.
  if (workflowFrozen(ctx.env)) return { processedCount: 0, note: "workflow_frozen" };
  const now = truncateSeconds(ctx.now);
  const job = { ...ctx, now };
  const failures: string[] = [];
  const sentFirstThisBeat = new Set<number>();
  let sent = 0,
    extended = 0,
    skipped = 0;
  for (const index of [1, 2] as const) {
    const list = (
      await candidates(job, index, ctx.batchLimit - sent - skipped - failures.length)
    ).filter(item => !(index === 2 && sentFirstThisBeat.has(item.id)));
    for (const item of list) {
      const input = { deadlineId: item.id, index };
      try {
        const results = await runTransitions(systemContext("deadline_reminders"), {
          applicationId: item.applicationId,
          idempotencyKey: systemIdempotencyKey("deadline", item.id, `r${index}`),
          steps: reminderSteps(input, item.dueAt, now),
          now,
        });
        const last = results.at(-1);
        if (!last || last.skipped) skipped += 1;
        else {
          sent += 1;
          if (index === 1) sentFirstThisBeat.add(item.id);
        }
        if (results.some(result => result.key === "auto_extend_deadline" && !result.skipped))
          extended += 1;
      } catch (error) {
        // سباق حميد: أُغلقت المهلة أو استُبدلت أو أُرسل التذكير بين الاختيار والقفل، ففحص الدخول رفض الخطوة. لا يُعد فشلًا.
        if (!(await reminderStillPending(ctx.db, item.id, index))) skipped += 1;
        else failures.push(`deadline ${item.id} r${index}: ${(error as Error).message}`);
      }
    }
  }
  ctx.log(
    `reminders sent=${sent} extended=${extended} skipped=${skipped} failed=${failures.length}`
  );
  return jobOutcome(sent, failures, `sent=${sent} extended=${extended} skipped=${skipped}`);
}
