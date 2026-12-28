import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertSafeStorageKey, safeContentType, StorageError, type StorageDriver } from "./common";

/** ملف وصفي بجوار كل كائن يحفظ نوع المحتوى؛ اللاحقة محجوزة فلا تُكتب ولا تُقدَّم مفتاحًا. */
export const LOCAL_META_SUFFIX = ".meta.json";

/** يحوّل المفتاح إلى مسار تحت المجلد الجذر، ويرفض أي مسار ينتهي خارجه (اجتياز أو مسار مطلق أو محرك أقراص آخر). */
export function resolveLocalPath(rootDir: string, key: string): string {
  assertSafeStorageKey(key);
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...key.split("/"));
  const relative = path.relative(root, target);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new StorageError("مفتاح تخزين خارج مجلد التخزين", "invalid_key");
  return target;
}

async function readStoredContentType(metaPath: string): Promise<string | undefined> {
  try {
    const meta = JSON.parse(await readFile(metaPath, "utf8")) as { contentType?: unknown };
    return typeof meta.contentType === "string" ? meta.contentType : undefined;
  } catch {
    return undefined;
  }
}

/** محرك المجلد المحلي: يكتب الملف كتابة ذرية (ملف مؤقت ثم إعادة تسمية) ويقدّمه بثًّا عبر الوكيل المحمي. */
export function createLocalStorageDriver(rootDir: string): StorageDriver {
  return {
    kind: "local",
    async put(key, bytes, contentType) {
      if (key.endsWith(LOCAL_META_SUFFIX))
        throw new StorageError("لاحقة المفتاح محجوزة للبيانات الوصفية", "invalid_key");
      const target = resolveLocalPath(rootDir, key);
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(temp, bytes);
        await rename(temp, target);
        await writeFile(
          `${target}${LOCAL_META_SUFFIX}`,
          JSON.stringify({ contentType: safeContentType(contentType, key) })
        );
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        // التفاصيل (ومنها مسار الخادم) للسجل فقط، لا للمستخدم.
        console.error("[Storage] local write failed:", error);
        throw new StorageError("تعذر حفظ الملف في التخزين المحلي", "backend");
      }
    },
    async get(key) {
      if (key.endsWith(LOCAL_META_SUFFIX)) return null;
      const target = resolveLocalPath(rootDir, key);
      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) return null;
      const contentType = safeContentType(
        await readStoredContentType(`${target}${LOCAL_META_SUFFIX}`),
        key
      );
      return { type: "file", contentType, size: info.size, open: () => createReadStream(target) };
    },
    async delete(key) {
      if (key.endsWith(LOCAL_META_SUFFIX))
        throw new StorageError("لاحقة المفتاح محجوزة للبيانات الوصفية", "invalid_key");
      const target = resolveLocalPath(rootDir, key);
      await rm(target, { force: true });
      await rm(`${target}${LOCAL_META_SUFFIX}`, { force: true });
    },
  };
}
