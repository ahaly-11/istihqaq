import { TRPCError } from "@trpc/server";
import { and, eq, gt, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { storageUploads, users } from "../drizzle/schema";
import type { DbOrTx } from "./db";
import { storagePut } from "./storage";

/**
 * الحصة اليومية للرفع لكل مستخدم: مجموع ما كتبه في التخزين خلال 24 ساعة، ومنه ملفات المحاولات التي رُفضت بعد كتابتها،
 * فلا يُملأ قرص الخادم بإعادة إرسال طلب مرفوض. UPLOAD_DAILY_QUOTA_MB يغيّرها.
 */
export const UPLOAD_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_UPLOAD_DAILY_QUOTA_MB = 200;
export const UPLOAD_QUOTA_MESSAGE =
  "بلغت الحد اليومي لرفع الملفات. حاول مجددًا غدًا، أو تواصل مع فريق الدعم.";

export function uploadDailyQuotaBytes(
  env: Record<string, string | undefined> = process.env
): number {
  const value = Number(env.UPLOAD_DAILY_QUOTA_MB);
  return (
    (Number.isFinite(value) && value > 0 ? value : DEFAULT_UPLOAD_DAILY_QUOTA_MB) * 1024 * 1024
  );
}

export type TrackedFile = { relKey: string; bytes: Buffer | Uint8Array; contentType: string };

/**
 * يحجز الحصة للملفات كلها معًا قبل كتابة أي منها، ثم يكتب كل ملف ويسجّل مفتاحه. يعيد مفتاح كل ملف ورابطه بالترتيب.
 * الفحص والحجز في معاملة قصيرة تقفل صف المستخدم، فلا يتجاوز رفعان متزامنان الحصة معًا. وفشل الكتابة يلغي حجز ملفه.
 * الملف الذي لا يُربط بمستند بعدها تحذفه مهمة cleanup_orphan_uploads.
 */
export async function putTrackedFiles(
  db: DbOrTx,
  userId: number,
  files: readonly TrackedFile[],
  options: { now?: Date; env?: Record<string, string | undefined> } = {}
) {
  const now = options.now ?? new Date();
  const incoming = files.reduce((sum, file) => sum + file.bytes.length, 0);
  const reservations = files.map(() => `reserved/${nanoid()}`);
  await db.transaction(async tx => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const rows = await tx
      .select({
        total: sql<string | number | null>`COALESCE(SUM(${storageUploads.sizeBytes}), 0)`,
      })
      .from(storageUploads)
      .where(
        and(
          eq(storageUploads.userId, userId),
          gt(storageUploads.createdAt, new Date(now.getTime() - UPLOAD_QUOTA_WINDOW_MS))
        )
      );
    if (Number(rows[0]?.total ?? 0) + incoming > uploadDailyQuotaBytes(options.env))
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: UPLOAD_QUOTA_MESSAGE });
    if (files.length)
      await tx.insert(storageUploads).values(
        files.map((file, index) => ({
          storageKey: reservations[index],
          userId,
          sizeBytes: file.bytes.length,
          createdAt: now,
        }))
      );
  });
  return Promise.all(
    files.map(async (file, index) => {
      const reserved = eq(storageUploads.storageKey, reservations[index]);
      try {
        const stored = await storagePut(file.relKey, file.bytes, file.contentType);
        await db.update(storageUploads).set({ storageKey: stored.key }).where(reserved);
        return stored;
      } catch (error) {
        await db
          .delete(storageUploads)
          .where(reserved)
          .catch(() => undefined);
        throw error;
      }
    })
  );
}
