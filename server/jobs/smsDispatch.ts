/**
 * المهمة sms_dispatch. معطلة ما لم يكن NOTIFY_SMS_ENABLED=true (server/jobs/registry.ts).
 * 1. الإدراج ليس هنا: server/workflow/notify.ts ينشئ صف notification_deliveries (channel='sms'، pending) مع الإشعار نفسه
 *    للقوالب smsEligible إلى جهة المتقدم ما دامت القناة مفعّلة، فتفعيل القناة لا يرسل إشعارات قديمة.
 * 2. الإرسال: كل صف pending حلّ وقته يُحجز بكتابة شرطية (attempts = attempts + 1، nextAttemptAt = التأخير الأسي) قبل الإرسال، ثم
 *    UPDATE ... SET status='sent' WHERE id=? AND status='pending'. ثلاث محاولات بتأخير أسي، ثم failed. بلا جوال: skipped.
 *    الإرسال عبر المزوّد القائم server/auth/sms.ts وبحمولة فيها kind: 'notification' (رمز الدخول kind: 'otp')، يضيفها fetch مغلّف
 *    للمزوّد webhook دون تعديل sms.ts.
 * 3. المحتوى: عنوان القالب وجملة ثابتة، بلا بيانات شخصية ولا أسماء بنود ولا رابط فيه معرّفات. ولا أرقام في النص، فلا
 *    يلتبس برمز دخول من ستة أرقام.
 */
import { and, asc, eq, isNull, lte, or } from "drizzle-orm";
import { notificationDeliveries, userNotifications, users } from "../../drizzle/schema";
import {
  NOTIFICATION_KINDS,
  NOTIFICATION_TEMPLATES,
  type NotificationKind,
} from "@shared/workflow/notificationTemplates";
import { authConfig } from "../_core/env";
import { createSmsSender, type SmsSender } from "../auth/sms";
import { organizationDisplayName } from "../_core/organization";
import type { JobContext, JobResult } from "./registry";
import { affectedRows, jobOutcome, truncateSeconds } from "./deadlineReminders";

export const SMS_MAX_ATTEMPTS = 3;
/** التأخير قبل المحاولة التالية: دقيقتان ثم أربع (أسي بالأساس 2). */
export const SMS_RETRY_BASE_MS = 60_000;
export const SMS_KINDS: readonly NotificationKind[] = NOTIFICATION_KINDS.filter(
  kind =>
    NOTIFICATION_TEMPLATES[kind].smsEligible &&
    NOTIFICATION_TEMPLATES[kind].audience === "applicant"
);
export const smsFooterAr = () =>
  `ادخل إلى ${organizationDisplayName()} برقم جوالك لمعرفة التفاصيل.`;

export const smsRetryDelayMs = (attempts: number) => SMS_RETRY_BASE_MS * 2 ** attempts;

/** نص الرسالة: عنوان القالب الثابت وجملة ثابتة، بلا متن الإشعار (فيه أسماء البنود والمواعيد). */
export function smsTextFor(kind: string): string | null {
  if (!(SMS_KINDS as readonly string[]).includes(kind)) return null;
  return `${NOTIFICATION_TEMPLATES[kind as NotificationKind].titleAr}. ${smsFooterAr()}`;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
/** يضيف kind: 'notification' إلى حمولة webhook، فيفرّق المزوّد بينها وبين رمز الدخول. */
export function withNotificationKind(
  fetchImpl: FetchLike = (input, init) => fetch(input, init)
): FetchLike {
  return (input, init) => {
    let body = init.body;
    if (typeof body === "string") {
      try {
        body = JSON.stringify({
          ...(JSON.parse(body) as Record<string, unknown>),
          kind: "notification",
        });
      } catch {
        // حمولة ليست JSON: تُرسل كما هي.
      }
    }
    return fetchImpl(input, { ...init, body });
  };
}

export type SmsDispatchDeps = { sender?: SmsSender };
export const notificationSmsSender = (env: NodeJS.ProcessEnv = process.env): SmsSender =>
  createSmsSender(authConfig(env), { fetchImpl: withNotificationKind(), env });

export function createSmsDispatch(deps: SmsDispatchDeps = {}) {
  return async function runSmsDispatchWith(ctx: JobContext): Promise<JobResult> {
    const now = truncateSeconds(ctx.now);
    const due = await ctx.db
      .select({
        id: notificationDeliveries.id,
        attempts: notificationDeliveries.attempts,
        kind: userNotifications.kind,
        phone: users.phone,
        disabledAt: users.disabledAt,
      })
      .from(notificationDeliveries)
      .innerJoin(userNotifications, eq(userNotifications.id, notificationDeliveries.notificationId))
      .innerJoin(users, eq(users.id, userNotifications.recipientUserId))
      .where(
        and(
          eq(notificationDeliveries.channel, "sms"),
          eq(notificationDeliveries.status, "pending"),
          or(
            isNull(notificationDeliveries.nextAttemptAt),
            lte(notificationDeliveries.nextAttemptAt, now)
          )
        )
      )
      .orderBy(asc(notificationDeliveries.id))
      .limit(ctx.batchLimit);
    const sender = deps.sender ?? notificationSmsSender(ctx.env);
    const failures: string[] = [];
    let sent = 0,
      retried = 0,
      failed = 0,
      skipped = 0;
    for (const item of due) {
      const text = smsTextFor(item.kind);
      // حساب عُطّل بعد إدراج الإشعار لا تصله رسالة نصية.
      if (item.disabledAt || !item.phone || !text) {
        await ctx.db
          .update(notificationDeliveries)
          .set({
            status: "skipped",
            lastError: item.disabledAt
              ? "recipient_inactive"
              : item.phone
                ? "kind_not_sms_eligible"
                : "no_phone",
          })
          .where(
            and(
              eq(notificationDeliveries.id, item.id),
              eq(notificationDeliveries.status, "pending")
            )
          );
        skipped += 1;
        continue;
      }
      // الحجز قبل الإرسال: محاولة واحدة لكل صف في النبضة، وانقطاع العملية بعد الحجز يؤجل المحاولة ولا يكررها فورًا.
      const attempt = item.attempts + 1;
      const claimed = await ctx.db
        .update(notificationDeliveries)
        .set({
          attempts: attempt,
          nextAttemptAt: new Date(now.getTime() + smsRetryDelayMs(attempt)),
        })
        .where(
          and(
            eq(notificationDeliveries.id, item.id),
            eq(notificationDeliveries.status, "pending"),
            eq(notificationDeliveries.attempts, item.attempts)
          )
        );
      if (affectedRows(claimed) !== 1) continue;
      try {
        await sender.send(item.phone, text);
        await ctx.db
          .update(notificationDeliveries)
          .set({ status: "sent", sentAt: now, lastError: null, nextAttemptAt: null })
          .where(
            and(
              eq(notificationDeliveries.id, item.id),
              eq(notificationDeliveries.status, "pending")
            )
          );
        sent += 1;
      } catch (error) {
        const message = String((error as Error).message ?? "send_failed").slice(0, 255);
        if (attempt >= SMS_MAX_ATTEMPTS) {
          await ctx.db
            .update(notificationDeliveries)
            .set({ status: "failed", lastError: message, nextAttemptAt: null })
            .where(
              and(
                eq(notificationDeliveries.id, item.id),
                eq(notificationDeliveries.status, "pending")
              )
            );
          failed += 1;
          failures.push(`delivery ${item.id}: ${message}`);
        } else {
          await ctx.db
            .update(notificationDeliveries)
            .set({ lastError: message })
            .where(eq(notificationDeliveries.id, item.id));
          retried += 1;
        }
      }
    }
    ctx.log(`sms sent=${sent} retry=${retried} failed=${failed} skipped=${skipped}`);
    return jobOutcome(
      sent,
      failures,
      `sent=${sent} retry=${retried} failed=${failed} skipped=${skipped}`
    );
  };
}

export async function runSmsDispatch(ctx: JobContext): Promise<JobResult> {
  return createSmsDispatch()(ctx);
}
