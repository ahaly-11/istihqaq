/**
 * إدراج إشعارات خطوة الانتقال (الخطوة 6 في executor.ts). المنفّذ يختار القواعد (selectNotificationRules) والنطاق
 * (resolveDedupeScope) والقيم، وهذا الملف يحل المستلمين (recipients.ts)، ويملأ القالب (renderNotification بقيم pickTemplateValues)،
 * ويدرج بمفتاح notificationDedupeKey وINSERT IGNORE: تكرار التشغيل أو إعادة المحاولة لا يكرر إشعارًا.
 * القناة النصية (NOTIFY_SMS_ENABLED=true فقط): صف notification_deliveries معلّق للقوالب smsEligible إلى جهة المتقدم، ترسله مهمة sms_dispatch.
 */
import { notificationDeliveries, userNotifications } from "../../drizzle/schema";
import {
  NOTIFICATION_TEMPLATES,
  notificationDedupeKey,
  pickTemplateValues,
  renderNotification,
  type NotificationDedupeScope,
  type TemplateValues,
} from "@shared/workflow/notificationTemplates";
import type { NotificationRule } from "@shared/workflow/transitions";
import { resolveRecipients, type RecipientApplication } from "./recipients";
import type { Tx } from "./contract";

/** القناة النصية معطلة افتراضيًا. */
export const smsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.NOTIFY_SMS_ENABLED?.trim().toLowerCase() === "true";

export type InsertedNotification = {
  id: number;
  recipientUserId: number;
  kind: string;
  audience: "applicant" | "staff";
};
export type NotificationRow = Omit<typeof userNotifications.$inferInsert, "id">;

/** INSERT IGNORE بمفتاح dedupeKey: يعيد المعرّف الجديد، أو null إن كان المفتاح مدرجًا من قبل. */
export async function insertNotificationIgnore(
  tx: Tx,
  row: NotificationRow
): Promise<number | null> {
  const result = await tx.insert(userNotifications).ignore().values(row);
  const header = (result as unknown as Array<{ insertId: number; affectedRows: number }>)[0];
  return header.affectedRows === 1 && header.insertId ? Number(header.insertId) : null;
}

export type StepNotificationsInput = {
  tx: Tx;
  app: RecipientApplication;
  actorUserId: number | null;
  rules: readonly NotificationRule[];
  scope: NotificationDedupeScope;
  /** كل القيم المتاحة؛ يأخذ كل قالب ما يعلنه فقط. */
  values: TemplateValues;
  eventId: number;
  now: Date;
  /** المهلة التي يتعلق بها الإشعار (user_notifications.deadlineId) إن وُجدت. */
  deadlineId: number | null;
  env?: NodeJS.ProcessEnv;
};

export async function insertStepNotifications(
  input: StepNotificationsInput
): Promise<InsertedNotification[]> {
  const inserted: InsertedNotification[] = [];
  const sms = smsEnabled(input.env);
  for (const rule of input.rules) {
    const template = NOTIFICATION_TEMPLATES[rule.kind];
    const rendered = renderNotification(rule.kind, pickTemplateValues(rule.kind, input.values));
    const recipients = await resolveRecipients(rule.recipients, {
      tx: input.tx,
      app: input.app,
      actorUserId: input.actorUserId,
    });
    for (const recipientUserId of recipients) {
      const id = await insertNotificationIgnore(input.tx, {
        recipientUserId,
        applicationId: input.app.id,
        title: rendered.title,
        body: rendered.body,
        kind: rule.kind,
        audience: rendered.audience,
        sentAt: input.now,
        dedupeKey: notificationDedupeKey(input.scope, { eventId: input.eventId, recipientUserId }),
        actionPath: rendered.actionPath,
        deadlineId: input.deadlineId,
        createdAt: input.now,
      });
      if (id === null) continue;
      inserted.push({ id, recipientUserId, kind: rule.kind, audience: rendered.audience });
      if (sms && template.smsEligible && rendered.audience === "applicant")
        await input.tx.insert(notificationDeliveries).ignore().values({
          notificationId: id,
          channel: "sms",
          status: "pending",
          nextAttemptAt: input.now,
          createdAt: input.now,
        });
    }
  }
  return inserted;
}

/** الإشعار الأول لجهة المتقدم في الخطوة (إشعار البدء للمهلة)، مع تفضيل النوع الذي سماه المعالج. */
export function basisNotificationOf(
  inserted: readonly InsertedNotification[],
  preferredKind?: string
): InsertedNotification | null {
  const applicantSide = inserted.filter(item => item.audience === "applicant");
  return (
    (preferredKind ? applicantSide.find(item => item.kind === preferredKind) : undefined) ??
    applicantSide[0] ??
    null
  );
}
