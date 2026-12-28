import { AwsClient } from "aws4fetch";
import type { StorageConfig } from "../env";
import {
  assertSafeStorageKey,
  contentDisposition,
  contentTypeFromKey,
  StorageError,
  type StorageDriver,
} from "./common";

/** عمر رابط التنزيل الموقّع: يكفي لبدء التنزيل بعد التحويل، ولا يصلح للمشاركة لاحقًا. */
export const S3_PRESIGN_TTL_SECONDS = 300;

type S3Settings = StorageConfig["s3"];
type FetchLike = (request: Request) => Promise<Response>;

const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** رابط الكائن: مسار (endpoint/bucket/key) عند forcePathStyle كما يتطلب MinIO، وإلا نطاق فرعي (bucket.endpoint/key). */
export function s3ObjectUrl(s3: S3Settings, key: string): URL {
  const endpoint = new URL(s3.endpoint);
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const encodedKey = key.split("/").map(rfc3986).join("/");
  if (s3.forcePathStyle)
    return new URL(`${endpoint.origin}${basePath}/${rfc3986(s3.bucket)}/${encodedKey}`);
  return new URL(`${endpoint.protocol}//${s3.bucket}.${endpoint.host}${basePath}/${encodedKey}`);
}

/** محرك S3/MinIO عبر aws4fetch: رفع PUT موقّع، وتنزيل بتحويل إلى رابط GET موقّع قصير العمر. */
export function createS3StorageDriver(
  s3: S3Settings,
  options: { fetch?: FetchLike } = {}
): StorageDriver {
  const missing = (["endpoint", "bucket", "accessKeyId", "secretAccessKey"] as const).filter(
    name => !s3[name]
  );
  if (missing.length)
    throw new StorageError(`إعداد S3 ناقص: ${missing.join(", ")}`, "not_configured");
  try {
    new URL(s3.endpoint);
  } catch {
    throw new StorageError("S3_ENDPOINT ليس رابطًا صالحًا", "not_configured");
  }
  const client = new AwsClient({
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
    region: s3.region,
    service: "s3",
    retries: 0,
  });
  const send = options.fetch ?? ((request: Request) => fetch(request));
  return {
    kind: "s3",
    async put(key, bytes, contentType) {
      assertSafeStorageKey(key);
      const request = await client.sign(s3ObjectUrl(s3, key).toString(), {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: bytes as Uint8Array<ArrayBuffer>,
      });
      let response: Response;
      try {
        response = await send(request);
      } catch (error) {
        console.error("[Storage] S3 PUT request failed:", error);
        throw new StorageError("تعذر الاتصال بخدمة التخزين", "backend");
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        console.error(`[Storage] S3 PUT failed: ${response.status} ${body.slice(0, 500)}`);
        throw new StorageError(`تعذر رفع الملف إلى خدمة التخزين (${response.status})`, "backend");
      }
    },
    async get(key) {
      assertSafeStorageKey(key);
      const url = s3ObjectUrl(s3, key);
      url.searchParams.set("X-Amz-Expires", String(S3_PRESIGN_TTL_SECONDS));
      url.searchParams.set("response-cache-control", "no-store");
      url.searchParams.set(
        "response-content-disposition",
        contentDisposition(key, contentTypeFromKey(key))
      );
      const signed = await client.sign(url.toString(), { method: "GET", aws: { signQuery: true } });
      // URLSearchParams يرمّز المسافة "+"، وقد تفسّرها بعض الخدمات تمامًا فيفشل التوقيع؛ %20 لا لبس فيه (و"+" الحرفية مرمّزة %2B).
      const [base, query = ""] = signed.url.split("?");
      return { type: "redirect", url: query ? `${base}?${query.replace(/\+/g, "%20")}` : base };
    },
    async delete(key) {
      assertSafeStorageKey(key);
      const request = await client.sign(s3ObjectUrl(s3, key).toString(), { method: "DELETE" });
      let response: Response;
      try {
        response = await send(request);
      } catch (error) {
        console.error("[Storage] S3 DELETE request failed:", error);
        throw new StorageError("تعذر الاتصال بخدمة التخزين", "backend");
      }
      // S3 يعيد 204 حذف أم لم يوجد، وبعض الخدمات المتوافقة 404 لغير الموجود.
      if (!response.ok && response.status !== 404) {
        const body = await response.text().catch(() => "");
        console.error(`[Storage] S3 DELETE failed: ${response.status} ${body.slice(0, 500)}`);
        throw new StorageError(`تعذر حذف الملف من خدمة التخزين (${response.status})`, "backend");
      }
    },
  };
}
