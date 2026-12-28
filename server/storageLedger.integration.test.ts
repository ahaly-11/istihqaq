/**
 * على MySQL حقيقية
 *  - putTrackedFiles: الحصة اليومية تُفحص للملفات كلها قبل كتابة أي منها، وكل ملف مكتوب صف في storage_uploads.
 *  - cleanup_orphan_uploads: بعد يوم يُحذف الملف الذي لم يربطه مستند ويبقى المربوط، ويُمسح الدفتر، والصف الأحدث لا يُمس.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applicationDocuments, storageUploads, supportApplications } from "../drizzle/schema";
import { setStorageDriverForTesting, type StorageDriver } from "./_core/storage";
import { runCleanupOrphanUploads } from "./jobs/cleanupOrphanUploads";
import type { JobContext } from "./jobs/registry";
import { putTrackedFiles, UPLOAD_QUOTA_MESSAGE } from "./storageLedger";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "./test/db";

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

function memoryDriver() {
  const objects = new Map<string, number>();
  const driver: StorageDriver = {
    kind: "local",
    put: async (key, bytes) => {
      objects.set(key, bytes.length);
    },
    get: async () => null,
    delete: async key => {
      objects.delete(key);
    },
  };
  return { driver, objects };
}

describeWithMysql("دفتر الرفع: الحصة اليومية وتنظيف الملفات اليتيمة", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let storage: ReturnType<typeof memoryDriver>;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    storage = memoryDriver();
    setStorageDriverForTesting(storage.driver);
  });
  afterEach(() => setStorageDriverForTesting(null));

  const file = (name: string, size: number) => ({
    relKey: `support-applications/u1/${name}.pdf`,
    bytes: Buffer.alloc(size, 1),
    contentType: "application/pdf",
  });
  const ledger = () => database.db.select().from(storageUploads);

  it("الحصة: ما فوقها يُرفض قبل كتابة أي ملف، وما كُتب ومنه المرفوض لاحقًا يُحتسب، وتتجدد بعد يوم", async () => {
    const env = { UPLOAD_DAILY_QUOTA_MB: "1" };
    const now = new Date();
    const stored = await putTrackedFiles(
      database.db,
      seed.users.applicant,
      [file("a", 300_000), file("b", 300_000)],
      { now, env }
    );
    expect(stored.map(item => item.key)).toEqual([...storage.objects.keys()]);
    expect((await ledger()).map(row => [row.userId, row.sizeBytes, row.storageKey])).toEqual(
      stored.map(item => [seed.users.applicant, 300_000, item.key])
    );
    await expect(
      putTrackedFiles(database.db, seed.users.applicant, [file("c", 300_000), file("d", 300_000)], {
        now,
        env,
      })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: UPLOAD_QUOTA_MESSAGE });
    expect(storage.objects.size).toBe(2);
    await expect(
      putTrackedFiles(database.db, seed.users.otherApplicant, [file("e", MB - 10)], { now, env })
    ).resolves.toHaveLength(1);
    await expect(
      putTrackedFiles(database.db, seed.users.applicant, [file("f", 600_000)], {
        now: new Date(now.getTime() + DAY + 1000),
        env,
      })
    ).resolves.toHaveLength(1);
  });

  it("رفعات متزامنة لا تتجاوز الحصة معًا، وفشل الكتابة يلغي الحجز فلا يُحتسب", async () => {
    const env = { UPLOAD_DAILY_QUOTA_MB: "1" };
    const attempts = await Promise.allSettled(
      ["a", "b", "c", "d"].map(name =>
        putTrackedFiles(database.db, seed.users.applicant, [file(name, 400_000)], { env })
      )
    );
    expect(attempts.filter(item => item.status === "fulfilled")).toHaveLength(2);
    expect(storage.objects.size).toBe(2);
    expect((await ledger()).map(row => row.storageKey).sort()).toEqual(
      [...storage.objects.keys()].sort()
    );
    setStorageDriverForTesting({
      ...storage.driver,
      put: async () => {
        throw new Error("القرص ممتلئ");
      },
    });
    await expect(
      putTrackedFiles(database.db, seed.users.otherApplicant, [file("e", 10)], { env })
    ).rejects.toThrow("القرص ممتلئ");
    expect(await ledger()).toHaveLength(2);
  });

  it("التنظيف بعد يوم: يحذف الملف غير المربوط ويُبقي المربوط ويمسح صفيهما، ولا يمس الأحدث", async () => {
    const old = new Date(Date.now() - DAY - 60_000);
    const [linked, orphan] = await putTrackedFiles(
      database.db,
      seed.users.applicant,
      [file("linked", 10), file("orphan", 10)],
      { now: old }
    );
    const [fresh] = await putTrackedFiles(database.db, seed.users.applicant, [file("fresh", 10)]);
    const app = await database.db.insert(supportApplications).values({
      referenceCode: `B4-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: {},
      requestStatus: "submitted",
      submittedAt: new Date(),
      stateVersion: 1,
    });
    await database.db.insert(applicationDocuments).values({
      applicationId: Number(app[0].insertId),
      documentType: "identity",
      originalFilename: "hawiya.pdf",
      storageKey: linked.key,
      storageUrl: linked.url,
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
    });
    const logs: string[] = [];
    const ctx = {
      db: database.db,
      now: new Date(),
      batchLimit: 200,
      beat: 1,
      runId: 1,
      env: {},
      log: (line: string) => logs.push(line),
    } as unknown as JobContext;
    await expect(runCleanupOrphanUploads(ctx, storage.driver)).resolves.toMatchObject({
      processedCount: 2,
    });
    expect(storage.objects.has(linked.key)).toBe(true);
    expect(storage.objects.has(orphan.key)).toBe(false);
    expect(storage.objects.has(fresh.key)).toBe(true);
    expect((await ledger()).map(row => row.storageKey)).toEqual([fresh.key]);
    expect(logs).toEqual(["حُذف 1 ملفًا لم يرتبط بمستند"]);
    await expect(runCleanupOrphanUploads(ctx, storage.driver)).resolves.toEqual({
      processedCount: 0,
    });
  });
});
