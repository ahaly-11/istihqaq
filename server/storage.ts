// Storage helpers: objects are written through the configured driver in server/_core/storage
// (STORAGE_DRIVER=local|s3) and read back only through the protected proxy at /files/{key}
// (server/_core/storageProxy.ts).

import { assertSafeStorageKey, getStorageDriver } from "./_core/storage";

/** بادئة روابط الملفات المحمية التي تُحفظ في storageUrl. */
export const STORAGE_URL_PREFIX = "/files/";

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream"
): Promise<{ key: string; url: string }> {
  const key = appendHashSuffix(normalizeKey(relKey));
  assertSafeStorageKey(key);
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  await getStorageDriver().put(key, bytes, contentType);
  return { key, url: `${STORAGE_URL_PREFIX}${key}` };
}

export async function storageGet(relKey: string): Promise<{ key: string; url: string }> {
  const key = normalizeKey(relKey);
  return { key, url: `${STORAGE_URL_PREFIX}${key}` };
}
