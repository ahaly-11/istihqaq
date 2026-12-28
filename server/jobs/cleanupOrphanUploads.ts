/**
 * المهمة cleanup_orphan_uploads: الملفات تُكتب في التخزين قبل معاملة الطلب، فالمحاولة المرفوضة أو المعادة تترك ملفًا لا يربطه مستند.
 * لكل صف في storage_uploads مضى عليه يوم: إن لم يوجد مستند في application_documents بمفتاحه حُذف الملف، ثم يُحذف الصف في الحالتين.
 * اليوم أطول من أي معاملة رفع، ويساوي نافذة الحصة اليومية (server/storageLedger.ts)، فلا يُحذف صف ما زالت الحصة تحسبه.
 * متساوية الأثر: حذف ملف غائب ليس خطأ، والصف يُحذف بمعرّفه. أقصى ctx.batchLimit صفًا في النبضة.
 */
import { asc, eq, inArray, lt } from "drizzle-orm";
import { applicationDocuments, storageUploads } from "../../drizzle/schema";
import { safeErrorText } from "../_core/safeError";
import { getStorageDriver, type StorageDriver } from "../_core/storage";
import { UPLOAD_QUOTA_WINDOW_MS } from "../storageLedger";
import type { JobContext, JobResult } from "./registry";

export async function runCleanupOrphanUploads(
  ctx: JobContext,
  driver: StorageDriver = getStorageDriver()
): Promise<JobResult> {
  const rows = await ctx.db
    .select({ id: storageUploads.id, storageKey: storageUploads.storageKey })
    .from(storageUploads)
    .where(lt(storageUploads.createdAt, new Date(ctx.now.getTime() - UPLOAD_QUOTA_WINDOW_MS)))
    .orderBy(asc(storageUploads.id))
    .limit(ctx.batchLimit);
  if (!rows.length) return { processedCount: 0 };
  // مفتاح الدفتر هو مفتاح المستند تمامًا (storageLedger.ts)، فالمطابقة التامة كافية بعد استعلام لا يميّز حالة الأحرف.
  const linked = new Set(
    (
      await ctx.db
        .select({ storageKey: applicationDocuments.storageKey })
        .from(applicationDocuments)
        .where(
          inArray(
            applicationDocuments.storageKey,
            rows.map(row => row.storageKey)
          )
        )
    ).map(row => row.storageKey)
  );
  let removed = 0;
  let failed = 0;
  for (const row of rows) {
    // ملف يتعذر حذفه يبقى صفه للنبضة التالية، ولا يوقف حذف ما بعده.
    try {
      if (!linked.has(row.storageKey)) {
        await driver.delete(row.storageKey);
        removed += 1;
      }
      await ctx.db.delete(storageUploads).where(eq(storageUploads.id, row.id));
    } catch (error) {
      failed += 1;
      ctx.log(`تعذر حذف ملف لم يرتبط بمستند: ${safeErrorText(error)}`);
    }
  }
  const notes = [
    ...(removed ? [`حُذف ${removed} ملفًا لم يرتبط بمستند`] : []),
    ...(failed ? [`تعذر حذف ${failed}`] : []),
  ];
  if (removed) ctx.log(notes[0]);
  return {
    processedCount: rows.length - failed,
    ...(notes.length ? { note: notes.join("، ") } : {}),
  };
}
