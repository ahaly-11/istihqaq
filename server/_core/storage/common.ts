import type { Readable } from "node:stream";

/**
 * عقد محرّك التخزين: put يكتب الكائن، وget يصف طريقة تقديمه للوكيل المحمي
 * (بث ملف محلي أو تحويل إلى رابط موقّع قصير العمر)، فيبقى ضبط الوصول كله في storageProxy.
 */
export type StoredObject =
  | { type: "file"; contentType: string; size: number; open: () => Readable }
  | { type: "redirect"; url: string };

export interface StorageDriver {
  readonly kind: "local" | "s3";
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** null = لا يوجد كائن بهذا المفتاح (يعرفه المحرك المحلي؛ أما s3 فيترك الحكم للخدمة بعد التحويل). */
  get(key: string): Promise<StoredObject | null>;
  /** يحذف الكائن (لمهمة cleanup_orphan_uploads). غيابه ليس خطأ. */
  delete(key: string): Promise<void>;
}

export type StorageErrorCode = "invalid_key" | "not_configured" | "backend";

export class StorageError extends Error {
  constructor(
    message: string,
    readonly code: StorageErrorCode
  ) {
    super(message);
    this.name = "StorageError";
  }
}

/** يرفض المفاتيح الفارغة والمطلقة وأي مقطع اجتياز مسار (.. أو .) أو شرطة خلفية أو محرف NUL. */
export function isSafeStorageKey(key: string | undefined): key is string {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0")) return false;
  return key.split("/").every(segment => segment !== ".." && segment !== ".");
}

export function assertSafeStorageKey(key: string): void {
  if (!isSafeStorageKey(key)) throw new StorageError("مفتاح تخزين غير صالح", "invalid_key");
}

const EXTENSION_TYPES = new Map(
  Object.entries({
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
    ttf: "font/ttf",
    otf: "font/otf",
    woff: "font/woff",
    woff2: "font/woff2",
  })
);

/** نوع المحتوى من امتداد المفتاح عند غياب البيانات الوصفية؛ المجهول يُقدَّم ثنائيًا لا يُنفَّذ. */
export function contentTypeFromKey(key: string): string {
  const name = key.slice(key.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return (
    (dot > 0 && EXTENSION_TYPES.get(name.slice(dot + 1).toLowerCase())) ||
    "application/octet-stream"
  );
}

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** يقبل نوع المحتوى المخزّن فقط إن كان نوع MIME بسيطًا بلا معاملات أو محارف حقن ترويسات. */
export function safeContentType(stored: string | undefined, key: string): string {
  const value = stored?.trim().toLowerCase();
  return value && MIME_PATTERN.test(value) ? value : contentTypeFromKey(key);
}

/** أنواع آمنة للعرض داخل المتصفح؛ ما عداها (HTML وSVG وXML...) يُنزَّل مرفقًا فلا يعمل على أصل المنصة. */
const INLINE_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/csv",
  "application/json",
  "font/ttf",
  "font/otf",
  "font/woff",
  "font/woff2",
]);

export function isInlineSafe(contentType: string): boolean {
  return INLINE_TYPES.has(contentType.split(";")[0].trim().toLowerCase());
}

/** Content-Disposition وفق RFC 6266/5987: اسم ASCII بديل واسم UTF-8 كامل للأسماء العربية. */
export function contentDisposition(key: string, contentType: string): string {
  const filename = key.slice(key.lastIndexOf("/") + 1) || "file";
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${isInlineSafe(contentType) ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
