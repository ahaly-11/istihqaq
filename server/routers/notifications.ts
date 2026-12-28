/**
 * مركز الإشعارات («notifications»). كل إجراء لمستخدم مسجل (authenticated) وعلى إشعاراته وحده
 *   mine()                       بلا مدخل ويعيد مصفوفة (MyApplications)، بحد 50، ولا يكتب شيئًا.
 *   page({cursor?, limit≤30, applicationId?})   صفحة /notifications بالمؤشر (createdAt DESC، id DESC).
 *   ack({ids}) deliveredAt للصفوف التي deliveredAt IS NULL ويملكها المستخدم: إثبات التسلم بعد العرض فعلًا.
 *   unreadCount()                شارة الجرس: { count }.
 *   markRead({notificationId})   إشعار واحد للمستخدم نفسه.
 *   markAllRead()                كل غير المقروء للمستخدم.
 * الإسقاط: لا يعود dedupeKey (يحمل معرّفات أحداث ومستلمين) ولا deadlineId. actionPath مسار داخلي نسبي من القالب.
 */
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { userNotifications } from "../../drizzle/schema";
import { getDb } from "../db";
import { protectedProcedure, router } from "../_core/trpc";
import { TRPCError } from "@trpc/server";

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

export const MINE_LIMIT = 50;
export const PAGE_LIMIT_MAX = 30;

/** المفاتيح التي تعود للمستخدم من إشعاراته. */
const notificationColumns = {
  id: userNotifications.id,
  applicationId: userNotifications.applicationId,
  title: userNotifications.title,
  body: userNotifications.body,
  kind: userNotifications.kind,
  audience: userNotifications.audience,
  actionPath: userNotifications.actionPath,
  readAt: userNotifications.readAt,
  deliveredAt: userNotifications.deliveredAt,
  sentAt: userNotifications.sentAt,
  createdAt: userNotifications.createdAt,
};
export type NotificationItem = {
  id: number;
  applicationId: number | null;
  title: string;
  body: string;
  kind: string;
  audience: "applicant" | "staff";
  actionPath: string | null;
  readAt: Date | null;
  deliveredAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
};

/** المؤشر «{createdAt بالميلي ثانية}:{id}»؛ صيغة غير صالحة تُرفض. */
const cursorInput = z.string().regex(/^\d{1,15}:\d{1,10}$/, "مؤشر الصفحة غير صالح.");
export const encodeNotificationCursor = (item: { createdAt: Date; id: number }) =>
  `${item.createdAt.getTime()}:${item.id}`;
function decodeCursor(cursor: string): { createdAt: Date; id: number } {
  const [ms, id] = cursor.split(":").map(Number);
  return { createdAt: new Date(ms), id };
}

export const notificationsRouter = router({
  mine: protectedProcedure.query(async ({ ctx }): Promise<NotificationItem[]> => {
    const db = await requiredDb();
    return db
      .select(notificationColumns)
      .from(userNotifications)
      .where(eq(userNotifications.recipientUserId, ctx.user.id))
      .orderBy(desc(userNotifications.createdAt), desc(userNotifications.id))
      .limit(MINE_LIMIT);
  }),

  page: protectedProcedure
    .input(
      z
        .object({
          cursor: cursorInput.optional(),
          limit: z.number().int().min(1).max(PAGE_LIMIT_MAX).default(20),
          applicationId: z.number().int().positive().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      const limit = input?.limit ?? 20;
      const conditions = [eq(userNotifications.recipientUserId, ctx.user.id)];
      if (input?.applicationId)
        conditions.push(eq(userNotifications.applicationId, input.applicationId));
      if (input?.cursor) {
        const cursor = decodeCursor(input.cursor);
        conditions.push(
          or(
            lt(userNotifications.createdAt, cursor.createdAt),
            and(
              eq(userNotifications.createdAt, cursor.createdAt),
              lt(userNotifications.id, cursor.id)
            )
          )!
        );
      }
      const rows: NotificationItem[] = await db
        .select(notificationColumns)
        .from(userNotifications)
        .where(and(...conditions))
        .orderBy(desc(userNotifications.createdAt), desc(userNotifications.id))
        .limit(limit + 1);
      const items = rows.slice(0, limit);
      return {
        items,
        nextCursor: rows.length > limit ? encodeNotificationCursor(items[items.length - 1]) : null,
      };
    }),

  ack: protectedProcedure
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const result = await db
        .update(userNotifications)
        .set({ deliveredAt: new Date() })
        .where(
          and(
            eq(userNotifications.recipientUserId, ctx.user.id),
            inArray(userNotifications.id, Array.from(new Set(input.ids))),
            isNull(userNotifications.deliveredAt)
          )
        );
      return {
        acknowledged: Number(
          (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 0
        ),
      };
    }),

  unreadCount: protectedProcedure.query(async ({ ctx }) => {
    const db = await requiredDb();
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(userNotifications)
      .where(
        and(eq(userNotifications.recipientUserId, ctx.user.id), isNull(userNotifications.readAt))
      );
    return { count: Number(rows[0]?.count ?? 0) };
  }),

  markRead: protectedProcedure
    .input(z.object({ notificationId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      await db
        .update(userNotifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(userNotifications.id, input.notificationId),
            eq(userNotifications.recipientUserId, ctx.user.id),
            isNull(userNotifications.readAt)
          )
        );
      return { success: true };
    }),

  markAllRead: protectedProcedure.mutation(async ({ ctx }) => {
    const db = await requiredDb();
    const result = await db
      .update(userNotifications)
      .set({ readAt: new Date() })
      .where(
        and(eq(userNotifications.recipientUserId, ctx.user.id), isNull(userNotifications.readAt))
      );
    return {
      success: true,
      updated: Number(
        (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 0
      ),
    };
  }),
});
