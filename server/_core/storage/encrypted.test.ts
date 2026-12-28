/**
 * المرفق يُكتب مشفرًا ويُقرأ مفكوكًا، ولا يُقرأ تحت مفتاح تخزين آخر ولا بمفتاح تشفير آخر
 * والكائن القديم غير المشفر يبقى مقروءًا، وS3 يُجلب من الخادم ثم يُفك بدل تحويل المتصفح إليه.
 */
import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createEncryptedStorageDriver,
  createLocalStorageDriver,
  ENCRYPTED_OBJECT_MAGIC,
  encryptObject,
  resolveLocalPath,
  StorageError,
  type StorageDriver,
} from "./index";

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

const KEY = randomBytes(32);
const PDF = Buffer.from("%PDF-1.4 صورة الهوية الوطنية 1012345678", "utf8");

describe("التشفير عند التخزين", () => {
  let root: string;
  let inner: StorageDriver;
  let driver: StorageDriver;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "encrypted-driver-"));
    inner = createLocalStorageDriver(root);
    driver = createEncryptedStorageDriver(inner, { key: () => KEY });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("الملف على القرص مشفر بلا أثر للنص، ويُقرأ كما رُفع بحجمه ونوعه", async () => {
    await driver.put("support-applications/u1/id.pdf", PDF, "application/pdf");
    const onDisk = await readFile(resolveLocalPath(root, "support-applications/u1/id.pdf"));
    expect(onDisk.subarray(0, ENCRYPTED_OBJECT_MAGIC.length).equals(ENCRYPTED_OBJECT_MAGIC)).toBe(
      true
    );
    expect(onDisk.includes(Buffer.from("1012345678"))).toBe(false);
    expect(onDisk.includes(Buffer.from("%PDF"))).toBe(false);
    const object = await driver.get("support-applications/u1/id.pdf");
    expect(object).toMatchObject({
      type: "file",
      contentType: "application/pdf",
      size: PDF.length,
    });
    if (object?.type !== "file") throw new Error("file expected");
    expect((await readAll(object.open())).equals(PDF)).toBe(true);
  });

  it("الكائن المنسوخ تحت مفتاح تخزين آخر لا يُقرأ، ولا بمفتاح تشفير آخر", async () => {
    await driver.put("support-applications/u1/a.pdf", PDF, "application/pdf");
    await copyFile(
      resolveLocalPath(root, "support-applications/u1/a.pdf"),
      path.join(path.dirname(resolveLocalPath(root, "support-applications/u1/a.pdf")), "b.pdf")
    );
    await expect(driver.get("support-applications/u1/b.pdf")).rejects.toMatchObject({
      code: "backend",
    });
    const otherKey = createEncryptedStorageDriver(inner, { key: () => randomBytes(32) });
    await expect(otherKey.get("support-applications/u1/a.pdf")).rejects.toBeInstanceOf(
      StorageError
    );
  });

  it("الكائن القديم غير المشفر يُقدَّم كما هو، والغائب null، والحذف يمر إلى المحرك", async () => {
    await inner.put("support-applications/u1/old.pdf", PDF, "application/pdf");
    const object = await driver.get("support-applications/u1/old.pdf");
    if (object?.type !== "file") throw new Error("file expected");
    expect((await readAll(object.open())).equals(PDF)).toBe(true);
    expect(await driver.get("support-applications/u1/missing.pdf")).toBeNull();
    await driver.delete("support-applications/u1/old.pdf");
    expect(await inner.get("support-applications/u1/old.pdf")).toBeNull();
  });

  it("S3: يجلب الخادم الكائن من الرابط الموقّع ويفكه، فلا يصل المتصفح إلى النص المشفر؛ و404 تعني غير موجود", async () => {
    const stored = encryptObject(PDF, KEY, "support-applications/u1/s3.pdf");
    const fetched: string[] = [];
    const s3Like: StorageDriver = {
      kind: "s3",
      put: async () => undefined,
      get: async key => ({ type: "redirect", url: `https://s3.test/${key}?X-Amz-Signature=x` }),
      delete: async () => undefined,
    };
    const s3 = createEncryptedStorageDriver(s3Like, {
      key: () => KEY,
      fetch: async url => {
        fetched.push(url);
        return url.includes("missing")
          ? new Response("", { status: 404 })
          : new Response(new Uint8Array(stored), {
              status: 200,
              headers: { "Content-Type": "application/pdf" },
            });
      },
    });
    const object = await s3.get("support-applications/u1/s3.pdf");
    expect(object).toMatchObject({
      type: "file",
      contentType: "application/pdf",
      size: PDF.length,
    });
    if (object?.type !== "file") throw new Error("file expected");
    expect((await readAll(object.open())).equals(PDF)).toBe(true);
    expect(fetched).toEqual(["https://s3.test/support-applications/u1/s3.pdf?X-Amz-Signature=x"]);
    expect(await s3.get("support-applications/u1/missing.pdf")).toBeNull();
  });
});
