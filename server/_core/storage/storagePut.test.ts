import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storageGet, storagePut } from "../../storage";
import { storageConfig } from "../env";
import {
  createLocalStorageDriver,
  createStorageDriver,
  getStorageDriver,
  setStorageDriverForTesting,
  type StorageDriver,
} from "./index";

afterEach(() => setStorageDriverForTesting(null));

describe("storagePut عبر المحرك المُعدّ", () => {
  it("يكتب عبر المحرك ويعيد المفتاح مع لاحقة البصمة ورابط /files المحمي", async () => {
    const put = vi.fn<StorageDriver["put"]>().mockResolvedValue(undefined);
    setStorageDriverForTesting({ kind: "local", put, get: vi.fn(), delete: vi.fn() });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const stored = await storagePut(
      "/support-applications/12/1700000000000-هوية.pdf",
      Buffer.from("pdf"),
      "application/pdf"
    );
    expect(stored.key).toMatch(/^support-applications\/12\/1700000000000-هوية_[0-9a-f]{8}\.pdf$/);
    expect(stored.url).toBe(`/files/${stored.key}`);
    expect(put).toHaveBeenCalledWith(stored.key, Buffer.from("pdf"), "application/pdf");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("يحوّل النص إلى UTF-8 ويضيف اللاحقة لمفتاح بلا امتداد ويستخدم النوع الثنائي افتراضيًا", async () => {
    const put = vi.fn<StorageDriver["put"]>().mockResolvedValue(undefined);
    setStorageDriverForTesting({ kind: "local", put, get: vi.fn(), delete: vi.fn() });
    const stored = await storagePut("notes/readme", "نص");
    expect(stored.key).toMatch(/^notes\/readme_[0-9a-f]{8}$/);
    expect(put).toHaveBeenCalledWith(
      stored.key,
      Buffer.from("نص", "utf8"),
      "application/octet-stream"
    );
  });

  it("يرفض مفاتيح الاجتياز قبل الوصول إلى المحرك", async () => {
    const put = vi.fn<StorageDriver["put"]>();
    setStorageDriverForTesting({ kind: "s3", put, get: vi.fn(), delete: vi.fn() });
    await expect(
      storagePut("support-applications/../../etc/passwd.txt", "x")
    ).rejects.toMatchObject({ code: "invalid_key" });
    expect(put).not.toHaveBeenCalled();
  });

  it("storageGet يعيد رابط /files للمفتاح المطبّع", async () => {
    expect(await storageGet("/a/b_00000000.pdf")).toEqual({
      key: "a/b_00000000.pdf",
      url: "/files/a/b_00000000.pdf",
    });
  });

  it("يكتب ملفًا حقيقيًا بالمحرك المحلي ويمكن قراءته بالمفتاح المُعاد", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "storage-put-"));
    try {
      setStorageDriverForTesting(createLocalStorageDriver(root));
      const stored = await storagePut(
        "support-applications/7/1700000000000-عقد.pdf",
        Buffer.from("%PDF"),
        "application/pdf"
      );
      expect(await readFile(path.join(root, ...stored.key.split("/")), "utf8")).toBe("%PDF");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("اختيار المحرك من الإعداد", () => {
  it("المحلي افتراضي، وS3 يُختار بالإعداد ويفشل بوضوح إن نقصت قيمه", () => {
    expect(createStorageDriver(storageConfig({})).kind).toBe("local");
    expect(
      createStorageDriver(
        storageConfig({
          STORAGE_DRIVER: "s3",
          S3_ENDPOINT: "http://minio:9000",
          S3_BUCKET: "b",
          S3_ACCESS_KEY_ID: "k",
          S3_SECRET_ACCESS_KEY: "s",
        })
      ).kind
    ).toBe("s3");
    expect(() => createStorageDriver(storageConfig({ STORAGE_DRIVER: "s3" }))).toThrow(
      expect.objectContaining({ code: "not_configured" })
    );
  });

  it("المحرك المشترك يُبنى مرة واحدة ثم يُعاد نفسه", () => {
    const first = getStorageDriver();
    expect(getStorageDriver()).toBe(first);
  });
});
