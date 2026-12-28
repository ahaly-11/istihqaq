/**
 * آثار البطاقات في المهل (DeadlineEffect في shared/workflow/transitions.ts). الكاتب الوحيد لـ application_deadlines
 * ويكتب حالة completion_requests المرتبطة بها. يعمل تحت قفل صف الطلب داخل معاملة المنفّذ، قبل الإشعارات.
 * openKey = '{applicationId}:{kind}' للمفتوحة فقط ثم NULL، فتوجد مهلة مفتوحة واحدة من كل نوع (القيد الفريد).
 *
 * - open: المفتوحة من النوع نفسه تصير superseded أولًا ويُربط بها الجديد (extendedFromDeadlineId). dueAt من card.deadline.windowConfigKey
 *   (completionDeadlineSchedule، ولقطة السياسة في policySnapshot). لمهلة completion: طلب الاستكمال الذي أنشأه معالج الخطوة نفسها
 *   (مفتوح، deadlineId = NULL، أحدث من بداية التشغيل) يُربط بها، وكل طلب استكمال مفتوح غيره يصير cancelled.
 * - close: المفتوحة تصير satisfied أو expired، وطلب الاستكمال المفتوح يصير fulfilled أو expired (ولو بلا مهلة، طلبات 0017).
 * - cancel_open: يلغي المفتوحة من الأنواع إن وُجدت، ومع completion يلغي كل طلب استكمال مفتوح ولو بلا مهلة.
 * - supersede_and_open (T07): القديمة superseded، والجديدة extendedFromDeadlineId بموعد HandlerResult.deadline.newDueAt، ويُنقل deadlineId في الطلب المفتوح.
 * - extend (T08x): dueAt = newDueAt للمهلة نفسها، ويُزاح reminder{i}DueAt غير المرسل بالفرق نفسه، ويُكتب extensionReason. المعرّف وreminder{i}SentAt باقية.
 */
import { and, desc, eq, gt, inArray, isNull, lte, ne } from "drizzle-orm";
import { applicationDeadlines, completionRequests } from "../../drizzle/schema";
import type { DeadlineEffect, DeadlineKind, TransitionCard } from "@shared/workflow/transitions";
import { CardOutputError } from "@shared/workflow/outputs";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import {
  completionDeadlineSchedule,
  completionReminderAt,
  endOfRiyadhDay,
  windowDaysFor,
  type WorkflowConfig,
} from "@shared/workflow/workflowConfig";
import type { HandlerResult, Tx } from "./contract";

export const deadlineOpenKey = (applicationId: number, kind: DeadlineKind) =>
  `${applicationId}:${kind}`;
export type DeadlineRow = typeof applicationDeadlines.$inferSelect;

/** «{التاريخ} الساعة {الوقت}» بتوقيت الرياض (العرض بالتاريخ والساعة معًا). */
export function formatDueAtAr(date: Date): string {
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return `${dateAr} الساعة ${timeAr}`;
}

/** المهلة المفتوحة الحالية من النوع، تحت القفل. */
export async function openDeadlineOf(
  tx: Tx,
  applicationId: number,
  kind: DeadlineKind
): Promise<DeadlineRow | null> {
  const rows = await tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.openKey, deadlineOpenKey(applicationId, kind)))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

/** أعلى معرّف طلب استكمال للطلب الآن (قبل المعالجات)، ليُعرف ما أنشأه معالج هذا التشغيل. */
export async function completionRequestBaseline(tx: Tx, applicationId: number): Promise<number> {
  const rows = await tx
    .select({ id: completionRequests.id })
    .from(completionRequests)
    .where(eq(completionRequests.applicationId, applicationId))
    .orderBy(desc(completionRequests.id))
    .limit(1);
  return rows[0]?.id ?? 0;
}

export type DeadlineEffectContext = {
  tx: Tx;
  applicationId: number;
  card: TransitionCard;
  now: Date;
  config: WorkflowConfig;
  actorUserId: number | null;
  /** HandlerResult.deadline للخطوة. */
  deadline?: HandlerResult<never>["deadline"];
  /** completionRequestBaseline قبل معالجات التشغيل. */
  completionRequestBaselineId: number;
};
export type DeadlineEffectsOutcome = {
  opened: Array<{ id: number; kind: DeadlineKind }>;
  closed: number[];
  extended: number[];
};

async function retire(
  tx: Tx,
  deadline: DeadlineRow,
  status: "satisfied" | "expired" | "cancelled" | "superseded",
  now: Date
) {
  await tx
    .update(applicationDeadlines)
    .set({ status, openKey: null, closedAt: now, closedReason: status })
    .where(and(eq(applicationDeadlines.id, deadline.id), eq(applicationDeadlines.status, "open")));
}

function scheduleFor(context: DeadlineEffectContext, kind: DeadlineKind, startsAt: Date) {
  const windowKey =
    context.card.deadline?.kind === kind ? context.card.deadline.windowConfigKey : null;
  if (!windowKey)
    throw new CardOutputError(`${context.card.key}: أثر فتح مهلة ${kind} بلا card.deadline مطابق.`);
  const windowDays = windowDaysFor(context.config, windowKey);
  if (kind === "completion") {
    const reminderDaysBeforeDue = context.config.completion.reminderDaysBeforeDue;
    const schedule = completionDeadlineSchedule(startsAt, { windowDays, reminderDaysBeforeDue });
    return { ...schedule, policySnapshot: { windowDays, reminderDaysBeforeDue } };
  }
  if (kind === "appeal_window")
    return {
      dueAt: endOfRiyadhDay(startsAt, windowDays),
      reminder1DueAt: null,
      reminder2DueAt: null,
      policySnapshot: { windowDays, clockStart: context.config.appeal.clockStart },
    };
  throw new CardOutputError(`${context.card.key}: مهلة ${kind} غير مدعومة في هذه البطاقة.`);
}

async function insertDeadline(
  tx: Tx,
  values: typeof applicationDeadlines.$inferInsert
): Promise<number> {
  const created = await tx.insert(applicationDeadlines).values(values);
  return Number((created as unknown as Array<{ insertId: number }>)[0].insertId);
}

/** يربط طلب الاستكمال الذي أنشأه معالج الخطوة بالمهلة الجديدة، ويلغي كل طلب مفتوح غيره. */
async function linkNewCompletionRequest(context: DeadlineEffectContext, deadlineId: number) {
  const { tx, applicationId } = context;
  const created = await tx
    .select({ id: completionRequests.id })
    .from(completionRequests)
    .where(
      and(
        eq(completionRequests.applicationId, applicationId),
        eq(completionRequests.status, "open"),
        isNull(completionRequests.deadlineId),
        gt(completionRequests.id, context.completionRequestBaselineId)
      )
    )
    .orderBy(desc(completionRequests.id))
    .limit(1)
    .for("update");
  if (!created[0])
    throw new CardOutputError(
      `${context.card.key}: أثر فتح مهلة الاستكمال يشترط أن ينشئ المعالج طلب الاستكمال (completion_requests) في الخطوة نفسها.`
    );
  await tx
    .update(completionRequests)
    .set({ deadlineId })
    .where(eq(completionRequests.id, created[0].id));
  await tx
    .update(completionRequests)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(completionRequests.applicationId, applicationId),
        eq(completionRequests.status, "open"),
        ne(completionRequests.id, created[0].id)
      )
    );
}

async function applyOne(
  context: DeadlineEffectContext,
  effect: DeadlineEffect,
  outcome: DeadlineEffectsOutcome
) {
  const { tx, applicationId, now } = context;
  switch (effect.op) {
    case "open": {
      const previous = await openDeadlineOf(tx, applicationId, effect.kind);
      if (previous) await retire(tx, previous, "superseded", now);
      const startsAt = context.deadline?.startsAt ?? now;
      const schedule = scheduleFor(context, effect.kind, startsAt);
      const id = await insertDeadline(tx, {
        applicationId,
        kind: effect.kind,
        status: "open",
        startsAt,
        dueAt: schedule.dueAt,
        policySnapshot: schedule.policySnapshot,
        reminder1DueAt: schedule.reminder1DueAt,
        reminder2DueAt: schedule.reminder2DueAt,
        extendedFromDeadlineId: previous?.id ?? null,
        createdByUserId: context.actorUserId,
        openKey: deadlineOpenKey(applicationId, effect.kind),
      });
      if (effect.kind === "completion") await linkNewCompletionRequest(context, id);
      outcome.opened.push({ id, kind: effect.kind });
      return;
    }
    case "close": {
      const current = await openDeadlineOf(tx, applicationId, effect.kind);
      if (current) {
        await retire(tx, current, effect.status, now);
        outcome.closed.push(current.id);
      }
      if (effect.kind === "completion") {
        const requestValues =
          effect.status === "satisfied"
            ? {
                status: "fulfilled" as const,
                fulfilledAt: now,
                fulfilledByUserId: context.actorUserId,
              }
            : { status: "expired" as const };
        await tx
          .update(completionRequests)
          .set(requestValues)
          .where(
            and(
              eq(completionRequests.applicationId, applicationId),
              eq(completionRequests.status, "open")
            )
          );
      }
      return;
    }
    case "cancel_open": {
      for (const kind of effect.kinds) {
        const current = await openDeadlineOf(tx, applicationId, kind);
        if (current) {
          await retire(tx, current, "cancelled", now);
          outcome.closed.push(current.id);
        }
        if (kind === "completion")
          await tx
            .update(completionRequests)
            .set({ status: "cancelled" })
            .where(
              and(
                eq(completionRequests.applicationId, applicationId),
                eq(completionRequests.status, "open")
              )
            );
      }
      return;
    }
    case "supersede_and_open": {
      const newDueAt = context.deadline?.newDueAt;
      if (!newDueAt)
        throw new CardOutputError(
          `${context.card.key}: التمديد يحتاج HandlerResult.deadline.newDueAt.`
        );
      const previous = await openDeadlineOf(tx, applicationId, effect.kind);
      if (!previous)
        throw new CardOutputError(`${context.card.key}: لا مهلة ${effect.kind} مفتوحة للتمديد.`);
      if (newDueAt.getTime() <= previous.dueAt.getTime())
        throw new CardOutputError(
          `${context.card.key}: الموعد الجديد يجب أن يقع بعد الموعد الحالي.`
        );
      await retire(tx, previous, "superseded", now);
      const days = ((previous.policySnapshot as { reminderDaysBeforeDue?: [number, number] } | null)
        ?.reminderDaysBeforeDue ?? context.config.completion.reminderDaysBeforeDue) as [
        number,
        number,
      ];
      // موعد تذكير وقع قبل الآن: يصير الآن (لا تذكير متأخر يطلق تمديدًا تلقائيًا)، ويُنقل وقت إرساله إن أُرسل على القديمة.
      const reminder = (index: 0 | 1) => {
        const due = completionReminderAt(newDueAt, days[index]);
        const sentBefore = index === 0 ? previous.reminder1SentAt : previous.reminder2SentAt;
        if (due.getTime() > now.getTime()) return { due, sent: null };
        return { due: now, sent: sentBefore ?? null };
      };
      const [first, second] = [reminder(0), reminder(1)];
      const id = await insertDeadline(tx, {
        applicationId,
        kind: effect.kind,
        status: "open",
        startsAt: now,
        dueAt: newDueAt,
        policySnapshot: previous.policySnapshot,
        reminder1DueAt: first.due,
        reminder2DueAt: second.due,
        reminder1SentAt: first.sent,
        reminder2SentAt: second.sent,
        extendedFromDeadlineId: previous.id,
        extensionReason: context.deadline?.extensionReason ?? null,
        createdByUserId: context.actorUserId,
        openKey: deadlineOpenKey(applicationId, effect.kind),
      });
      if (effect.kind === "completion")
        await tx
          .update(completionRequests)
          .set({ deadlineId: id })
          .where(
            and(
              eq(completionRequests.applicationId, applicationId),
              eq(completionRequests.status, "open"),
              eq(completionRequests.deadlineId, previous.id)
            )
          );
      outcome.closed.push(previous.id);
      outcome.opened.push({ id, kind: effect.kind });
      return;
    }
    case "extend": {
      const newDueAt = context.deadline?.newDueAt;
      if (!newDueAt)
        throw new CardOutputError(
          `${context.card.key}: التمديد في المكان يحتاج HandlerResult.deadline.newDueAt.`
        );
      const current = await openDeadlineOf(tx, applicationId, effect.kind);
      if (!current)
        throw new CardOutputError(`${context.card.key}: لا مهلة ${effect.kind} مفتوحة للتمديد.`);
      const delta = newDueAt.getTime() - current.dueAt.getTime();
      if (delta <= 0) throw new CardOutputError(`${context.card.key}: التمديد يجب أن يؤخر الموعد.`);
      const shift = (due: Date | null, sent: Date | null) =>
        due && !sent ? new Date(due.getTime() + delta) : due;
      await tx
        .update(applicationDeadlines)
        .set({
          dueAt: newDueAt,
          reminder1DueAt: shift(current.reminder1DueAt, current.reminder1SentAt),
          reminder2DueAt: shift(current.reminder2DueAt, current.reminder2SentAt),
          extensionReason: context.deadline?.extensionReason ?? current.extensionReason,
        })
        .where(eq(applicationDeadlines.id, current.id));
      outcome.extended.push(current.id);
      return;
    }
  }
}

/**
 * ينهي مهلة appeal_window مفتوحة انقضى موعدها (dueAt ≤ now) بتحديث شرطي واحد (status = 'open' وkind = 'appeal_window')، فتكرارها لا يغيّر شيئًا،
 * وهذا الملف وحده يكتب openKey (يحرسه appendOnly.contract.test.ts). لا انتقال ولا إشعار ولا تغيير في محور الاعتراض. يعيد true إن أنهاها.
 */
export async function expireAppealWindow(tx: Tx, deadlineId: number, now: Date): Promise<boolean> {
  const result = await tx
    .update(applicationDeadlines)
    .set({ status: "expired", openKey: null, closedAt: now, closedReason: "expired" })
    .where(
      and(
        eq(applicationDeadlines.id, deadlineId),
        eq(applicationDeadlines.kind, "appeal_window"),
        eq(applicationDeadlines.status, "open"),
        lte(applicationDeadlines.dueAt, now)
      )
    );
  return (
    Number(
      ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
        ?.affectedRows ?? 0
    ) === 1
  );
}

/** يطبق آثار خطوة بالترتيب، ويعيد ما فُتح (لربط basisNotificationId بعد الإشعارات) وما أُغلق ومُدّد. */
export async function applyDeadlineEffects(
  context: DeadlineEffectContext,
  effects: readonly DeadlineEffect[]
): Promise<DeadlineEffectsOutcome> {
  const outcome: DeadlineEffectsOutcome = { opened: [], closed: [], extended: [] };
  for (const effect of effects) await applyOne(context, effect, outcome);
  return outcome;
}

/** متغيرات القوالب من المهل المفتوحة الحالية بعد آثار الخطوات (DEADLINE_TEMPLATE_VARIABLES)، ومعها المواعيد نفسها والمعرّفات. */
export async function openDeadlineValues(
  tx: Tx,
  applicationId: number
): Promise<{
  dueAtAr?: string;
  appealDueAtAr?: string;
  completion: DeadlineRow | null;
  appeal: DeadlineRow | null;
}> {
  const rows = await tx
    .select()
    .from(applicationDeadlines)
    .where(
      inArray(applicationDeadlines.openKey, [
        deadlineOpenKey(applicationId, "completion"),
        deadlineOpenKey(applicationId, "appeal_window"),
      ])
    );
  const completion = rows.find(row => row.kind === "completion") ?? null;
  const appeal = rows.find(row => row.kind === "appeal_window") ?? null;
  return {
    ...(completion ? { dueAtAr: formatDueAtAr(completion.dueAt) } : {}),
    ...(appeal ? { appealDueAtAr: formatDueAtAr(appeal.dueAt) } : {}),
    completion,
    appeal,
  };
}

/** يربط إشعار البدء بالمهل التي فتحتها الخطوة (basisNotificationId). */
export async function linkBasisNotification(
  tx: Tx,
  deadlineIds: readonly number[],
  notificationId: number
): Promise<void> {
  if (!deadlineIds.length) return;
  await tx
    .update(applicationDeadlines)
    .set({ basisNotificationId: notificationId })
    .where(
      and(
        inArray(applicationDeadlines.id, [...deadlineIds]),
        isNull(applicationDeadlines.basisNotificationId)
      )
    );
}
