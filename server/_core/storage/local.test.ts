import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  contentDisposition,
  createLocalStorageDriver,
  LOCAL_META_SUFFIX,
  resolveLocalPath,
  safeContentType,
  StorageError,
} from "./index";

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function listFiles(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/"))
    .sort();
}

describe("محرك التخزين المحلي", () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    const base = await mkdtemp(path.join(tmpdir(), "local-driver-"));
    root = path.join(base, "uploads");
    outside = base;
  });

  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  it("ينشئ المجلدات ويكتب الملف ونوع محتواه ثم يقرؤه بثًّا بالحجم الصحيح", async () => {
    const driver = createLocalStorageDriver(root);
    const key = "support-applications/SUP-2026-ABC/1700000000000-هوية_ab12cd34.pdf";
    const bytes = Buffer.from("%PDF-1.4 محتوى عربي");
    await driver.put(key, bytes, "application/pdf");
    expect(await listFiles(root)).toEqual([key, `${key}${LOCAL_META_SUFFIX}`]);
    const object = await driver.get(key);
    expect(object).toMatchObject({
      type: "file",
      contentType: "application/pdf",
      size: bytes.length,
    });
    if (object?.type !== "file") throw new Error("expected file");
    expect((await readAll(object.open())).equals(bytes)).toBe(true);
  });

  it("لا يترك ملفات مؤقتة بعد الكتابة ويستبدل المحتوى عند إعادة الكتابة", async () => {
    const driver = createLocalStorageDriver(root);
    await driver.put("notes/a_00000000.txt", Buffer.from("أول"), "text/plain");
    await driver.put("notes/a_00000000.txt", Buffer.from("ثان"), "text/plain");
    expect((await listFiles(root)).some(name => name.endsWith(".tmp"))).toBe(false);
    const object = await driver.get("notes/a_00000000.txt");
    if (object?.type !== "file") throw new Error("expected file");
    expect((await readAll(object.open())).toString("utf8")).toBe("ثان");
  });

  it("يعيد null لمفتاح غير موجود أو لمجلد أو لملف بيانات وصفية", async () => {
    const driver = createLocalStorageDriver(root);
    await driver.put("support-applications/1/x_00000000.pdf", Buffer.from("x"), "application/pdf");
    expect(await driver.get("support-applications/1/missing_00000000.pdf")).toBeNull();
    expect(await driver.get("support-applications/1")).toBeNull();
    expect(
      await driver.get(`support-applications/1/x_00000000.pdf${LOCAL_META_SUFFIX}`)
    ).toBeNull();
    await expect(
      driver.put(`notes/x${LOCAL_META_SUFFIX}`, Buffer.from("{}"), "application/json")
    ).rejects.toMatchObject({ code: "invalid_key" });
  });

  it("يرفض أي مفتاح يخرج من مجلد التخزين في الكتابة والقراءة ولا يمس ما خارجه", async () => {
    await writeFile(path.join(outside, "secret.txt"), "سري");
    const driver = createLocalStorageDriver(root);
    for (const key of [
      "../secret.txt",
      "a/../../secret.txt",
      "/etc/passwd",
      String.raw`..\secret.txt`,
      "a/./b",
      "",
      "a\0b",
    ]) {
      await expect(driver.get(key), key).rejects.toBeInstanceOf(StorageError);
      await expect(driver.put(key, Buffer.from("x"), "text/plain"), key).rejects.toMatchObject({
        code: "invalid_key",
      });
    }
    expect(await readFile(path.join(outside, "secret.txt"), "utf8")).toBe("سري");
    expect(await readdir(outside)).toEqual(["secret.txt"]);
  });

  it("فحص المسار نفسه يرفض ما يُحل خارج الجذر حتى لو مر من فحص المقاطع", () => {
    expect(resolveLocalPath(root, "a/b.txt")).toBe(path.join(root, "a", "b.txt"));
    expect(resolveLocalPath(root, "..a/b.txt")).toBe(path.join(root, "..a", "b.txt"));
    // على ويندوز: مقطع محرك أقراص آخر يجعل path.resolve يتجاهل الجذر كليًا.
    if (process.platform === "win32")
      expect(() =>
        resolveLocalPath(root, `${root[0].toUpperCase() === "Z" ? "Y" : "Z"}:/Windows/win.ini`)
      ).toThrow(StorageError);
  });

  it("يستنتج نوع المحتوى من الامتداد إن غاب الملف الوصفي أو كان نوعه المخزن غير صالح", async () => {
    const driver = createLocalStorageDriver(root);
    await driver.put("notes/scan_00000000.png", Buffer.from("png"), "image/png\r\nSet-Cookie: x=1");
    expect(await driver.get("notes/scan_00000000.png")).toMatchObject({ contentType: "image/png" });
    await rm(path.join(root, "notes", `scan_00000000.png${LOCAL_META_SUFFIX}`));
    expect(await driver.get("notes/scan_00000000.png")).toMatchObject({ contentType: "image/png" });
    await driver.put("notes/blob_00000000", Buffer.from("x"), "");
    expect(await driver.get("notes/blob_00000000")).toMatchObject({
      contentType: "application/octet-stream",
    });
    expect(safeContentType(undefined, "a/b.constructor")).toBe("application/octet-stream");
  });
});

describe("ترويسة Content-Disposition", () => {
  it("تعرض الأنواع الآمنة داخل المتصفح باسم عربي مرمّز وفق RFC 5987 مع بديل ASCII", () => {
    const value = contentDisposition(
      "support-applications/1/1700000000000-هوية (1)_ab12cd34.pdf",
      "application/pdf"
    );
    expect(value).toBe(
      `inline; filename="1700000000000-____ (1)_ab12cd34.pdf"; filename*=UTF-8''1700000000000-%D9%87%D9%88%D9%8A%D8%A9%20%281%29_ab12cd34.pdf`
    );
    expect(/^[\x20-\x7e]+$/.test(value)).toBe(true);
  });

  it("تجعل الأنواع النشطة مرفقًا للتنزيل وتهرّب علامات الاقتباس", () => {
    expect(contentDisposition('generated/a"b_00000000.html', "text/html")).toBe(
      `attachment; filename="a_b_00000000.html"; filename*=UTF-8''a%22b_00000000.html`
    );
    expect(
      contentDisposition("generated/x_00000000.svg", "image/svg+xml").startsWith("attachment;")
    ).toBe(true);
  });
});

describe("حذف الملف من المحرك المحلي (مهمة cleanup_orphan_uploads)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "local-delete-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("يحذف الملف وملفه الوصفي، وحذف الغائب ليس خطأ، ولا يقبل مفتاحًا خارج المجلد أو بلاحقة الوصف", async () => {
    const driver = createLocalStorageDriver(root);
    await driver.put("support-applications/u1/a.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
    expect(await listFiles(root)).toEqual([
      "support-applications/u1/a.pdf",
      `support-applications/u1/a.pdf${LOCAL_META_SUFFIX}`,
    ]);
    await driver.delete("support-applications/u1/a.pdf");
    expect(await listFiles(root)).toEqual([]);
    await expect(driver.delete("support-applications/u1/a.pdf")).resolves.toBeUndefined();
    await expect(
      driver.delete(`support-applications/u1/a.pdf${LOCAL_META_SUFFIX}`)
    ).rejects.toBeInstanceOf(StorageError);
    await expect(driver.delete("../outside.pdf")).rejects.toBeInstanceOf(StorageError);
  });
});
