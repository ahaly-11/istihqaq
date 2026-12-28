import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createS3StorageDriver, S3_PRESIGN_TTL_SECONDS, s3ObjectUrl, StorageError } from "./index";

// مفتاح AKIDEXAMPLE وسرّه من أمثلة توثيق AWS العامة (AWS public documentation example key)، وليسا مفتاحًا حقيقيًا.
const settings = {
  endpoint: "http://minio:9000",
  region: "us-east-1",
  bucket: "istihqaq-docs",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  forcePathStyle: true,
};
const docKey = "support-applications/SUP-2026-ABC/1700000000000-هوية (1)_ab12cd34.pdf";

const uriEncode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();

/** يعيد حساب توقيع SigV4 للرابط كما تفعل خدمة S3/MinIO: تفك ترميز المسار والمعاملات ثم تعيد ترميزها. */
function expectedPresignSignature(signedUrl: string, secret: string): string {
  const url = new URL(signedUrl);
  const rawQuery = signedUrl.slice(signedUrl.indexOf("?") + 1);
  const params = rawQuery
    .split("&")
    .map(pair => pair.split("=").map(decodeURIComponent) as [string, string])
    .filter(([name]) => name !== "X-Amz-Signature");
  const canonicalQuery = params
    .map(([name, value]) => [uriEncode(name), uriEncode(value)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(pair => pair.join("="))
    .join("&");
  const canonicalUri = decodeURIComponent(url.pathname).split("/").map(uriEncode).join("/");
  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const amzDate = url.searchParams.get("X-Amz-Date")!;
  const scope = url.searchParams.get("X-Amz-Credential")!.split("/").slice(1).join("/");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const [date, region, service] = scope.split("/");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), "aws4_request");
  return createHmac("sha256", signingKey).update(stringToSign).digest("hex");
}

describe("محرك التخزين S3/MinIO", () => {
  it("يبني رابط المسار لـMinIO ورابط النطاق الفرعي لغيره مع ترميز المفتاح العربي", () => {
    expect(s3ObjectUrl(settings, docKey).toString()).toBe(
      "http://minio:9000/istihqaq-docs/support-applications/SUP-2026-ABC/1700000000000-%D9%87%D9%88%D9%8A%D8%A9%20%281%29_ab12cd34.pdf"
    );
    expect(
      s3ObjectUrl({ ...settings, endpoint: "https://s3.example.com/base/" }, "a/b.pdf").toString()
    ).toBe("https://s3.example.com/base/istihqaq-docs/a/b.pdf");
    expect(
      s3ObjectUrl(
        { ...settings, endpoint: "https://s3.eu-central-1.amazonaws.com", forcePathStyle: false },
        "a/b.pdf"
      ).toString()
    ).toBe("https://istihqaq-docs.s3.eu-central-1.amazonaws.com/a/b.pdf");
  });

  it("يرفض الإعداد الناقص أو الرابط غير الصالح بخطأ إعداد", () => {
    expect(() => createS3StorageDriver({ ...settings, bucket: "", secretAccessKey: "" })).toThrow(
      /S3_|bucket/
    );
    try {
      createS3StorageDriver({ ...settings, endpoint: "not a url" });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError);
      expect((error as StorageError).code).toBe("not_configured");
    }
  });

  it("يرفع الكائن بطلب PUT موقّع إلى رابط المسار مع نوع المحتوى", async () => {
    const send = vi.fn(async (_request: Request) => new Response(null, { status: 200 }));
    const driver = createS3StorageDriver(settings, { fetch: send });
    const bytes = Buffer.from("%PDF-1.4 وثيقة");
    await driver.put(docKey, bytes, "application/pdf");
    const request = send.mock.calls[0][0];
    expect(request.method).toBe("PUT");
    expect(request.url).toBe(s3ObjectUrl(settings, docKey).toString());
    expect(request.headers.get("content-type")).toBe("application/pdf");
    expect(request.headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
    expect(request.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
    );
    expect(Buffer.from(await request.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("يحوّل فشل الخدمة أو الشبكة إلى خطأ تخزين دون تفاصيل الاستجابة", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const denied = createS3StorageDriver(settings, {
      fetch: async () => new Response("<Error>AccessDenied</Error>", { status: 403 }),
    });
    await expect(denied.put("a/b.pdf", Buffer.from("x"), "application/pdf")).rejects.toMatchObject({
      code: "backend",
      message: expect.not.stringContaining("AccessDenied"),
    });
    const offline = createS3StorageDriver(settings, {
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(offline.put("a/b.pdf", Buffer.from("x"), "application/pdf")).rejects.toMatchObject(
      { code: "backend" }
    );
    await expect(
      offline.put("../b.pdf", Buffer.from("x"), "application/pdf")
    ).rejects.toMatchObject({ code: "invalid_key" });
    vi.restoreAllMocks();
  });

  it("يصدر رابط GET موقّعًا صالحًا لخمس دقائق مع اسم الملف العربي وعدم التخزين المؤقت", async () => {
    const send = vi.fn();
    const driver = createS3StorageDriver(settings, { fetch: send });
    const object = await driver.get(docKey);
    expect(send).not.toHaveBeenCalled();
    if (object?.type !== "redirect") throw new Error("expected redirect");
    const url = new URL(object.url);
    expect(`${url.origin}${url.pathname}`).toBe(s3ObjectUrl(settings, docKey).toString());
    expect(S3_PRESIGN_TTL_SECONDS).toBe(300);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(url.searchParams.get("response-cache-control")).toBe("no-store");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      `inline; filename="1700000000000-____ (1)_ab12cd34.pdf"; filename*=UTF-8''1700000000000-%D9%87%D9%88%D9%8A%D8%A9%20%281%29_ab12cd34.pdf`
    );
    expect(object.url.split("?")[1]).not.toContain("+");
    expect(url.searchParams.get("X-Amz-Signature")).toBe(
      expectedPresignSignature(object.url, settings.secretAccessKey)
    );
  });
});

describe("حذف الكائن من S3 (مهمة cleanup_orphan_uploads)", () => {
  it("يرسل DELETE موقّعًا لمسار الكائن، ويقبل 204 و404، ويرمي خطأ تخزين لغيرهما", async () => {
    const requests: Request[] = [];
    let status = 204;
    const driver = createS3StorageDriver(settings, {
      fetch: async request => {
        requests.push(request);
        return new Response(null, { status });
      },
    });
    await driver.delete(docKey);
    expect(requests[0].method).toBe("DELETE");
    expect(requests[0].url).toBe(s3ObjectUrl(settings, docKey).toString());
    expect(requests[0].headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
    status = 404;
    await expect(driver.delete(docKey)).resolves.toBeUndefined();
    status = 500;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(driver.delete(docKey)).rejects.toBeInstanceOf(StorageError);
    errors.mockRestore();
  });
});
