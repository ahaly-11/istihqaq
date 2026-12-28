import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { deriveSubkey } from "../../auth/crypto";
import { safeContentType, StorageError, type StorageDriver, type StoredObject } from "./common";

/**
 * تشفير المرفقات عند التخزين، فلا تكشف نسخة احتياطية أو القرص أو حاوية S3 الهويات والكشوف البنكية.
 * غلاف حول أي محرك: put يكتب AES-256-GCM بمفتاح فرعي من DATA_ENCRYPTION_KEY (HKDF، STORAGE_OBJECT_KEY_INFO)، وget يفك التشفير
 * في الخادم ويقدّم الملف بثًّا. ولذلك لا يُحوَّل S3 إلى رابط موقّع يفتحه المتصفح: يجلب الخادم الكائن من الرابط الموقّع نفسه ثم يفكه.
 * الصيغة: ENCRYPTED_OBJECT_MAGIC ثم iv (12) ثم النص المشفر ثم الوسم (16). والسياق (AAD) مفتاح التخزين، فلا يُقدَّم كائن تحت مفتاح غيره.
 * الكائن بلا الترويسة (وُضع في المخزن من خارج المنصة) يُقدَّم كما هو.
 */
export const ENCRYPTED_OBJECT_MAGIC = Buffer.from("ISTENC1\0", "latin1");
export const STORAGE_OBJECT_KEY_INFO = "storage-object-v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

type FetchLike = (url: string) => Promise<Response>;

export function encryptObject(bytes: Uint8Array, key: Buffer, storageKey: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(storageKey, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([ENCRYPTED_OBJECT_MAGIC, iv, ciphertext, cipher.getAuthTag()]);
}

export const isEncryptedObject = (bytes: Buffer): boolean =>
  bytes.length >= ENCRYPTED_OBJECT_MAGIC.length + IV_BYTES + TAG_BYTES &&
  bytes.subarray(0, ENCRYPTED_OBJECT_MAGIC.length).equals(ENCRYPTED_OBJECT_MAGIC);

/** يفك كائنًا مشفرًا، ويرمي عند أي عبث بالنص أو الوسم أو المفتاح أو بمفتاح تخزين غير الذي كُتب به. */
export function decryptObject(bytes: Buffer, key: Buffer, storageKey: string): Buffer {
  const start = ENCRYPTED_OBJECT_MAGIC.length;
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(start, start + IV_BYTES));
  decipher.setAAD(Buffer.from(storageKey, "utf8"));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(start + IV_BYTES, bytes.length - TAG_BYTES)),
    decipher.final(),
  ]);
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** الكائن كاملًا من المحرك الداخلي (ملف محلي، أو جلب الرابط الموقّع من الخادم لـ S3) مع نوع محتواه، أو null إن لم يوجد. */
async function loadInner(
  object: StoredObject,
  key: string,
  fetchImpl: FetchLike
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (object.type === "file")
    return { bytes: await readAll(object.open()), contentType: object.contentType };
  let response: Response;
  try {
    response = await fetchImpl(object.url);
  } catch (error) {
    console.error("[Storage] encrypted object fetch failed:", error);
    throw new StorageError("تعذر الاتصال بخدمة التخزين", "backend");
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    console.error(`[Storage] encrypted object fetch failed: ${response.status}`);
    throw new StorageError(`تعذر قراءة الملف من خدمة التخزين (${response.status})`, "backend");
  }
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    contentType: safeContentType(response.headers.get("content-type") ?? undefined, key),
  };
}

export function createEncryptedStorageDriver(
  inner: StorageDriver,
  options: { key?: () => Buffer; fetch?: FetchLike } = {}
): StorageDriver {
  const keyOf = options.key ?? (() => deriveSubkey(STORAGE_OBJECT_KEY_INFO));
  const fetchImpl = options.fetch ?? (url => fetch(url));
  return {
    kind: inner.kind,
    async put(key, bytes, contentType) {
      await inner.put(key, encryptObject(bytes, keyOf(), key), contentType);
    },
    async get(key) {
      const object = await inner.get(key);
      if (!object) return null;
      const loaded = await loadInner(object, key, fetchImpl);
      if (!loaded) return null;
      let plain = loaded.bytes;
      if (isEncryptedObject(plain)) {
        try {
          plain = decryptObject(plain, keyOf(), key);
        } catch (error) {
          // مفتاح مختلف أو عبث بالملف: للسجل فقط، والمستخدم يرى تعذر القراءة.
          console.error("[Storage] decrypt failed:", (error as Error).message);
          throw new StorageError("تعذر قراءة الملف من التخزين", "backend");
        }
      }
      const body = plain;
      return {
        type: "file",
        contentType: loaded.contentType,
        size: body.length,
        open: () => Readable.from([body]),
      };
    },
    delete: key => inner.delete(key),
  };
}
