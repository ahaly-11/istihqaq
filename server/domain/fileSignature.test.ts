import { describe, expect, it } from "vitest";
import { prepareDocuments, UNRECOGNIZED_FILE_MESSAGE } from "../routers/applications";
import { UPLOAD_QUOTA_MESSAGE } from "../storageLedger";
import { sniffFileType } from "./fileSignature";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from("%PDF-1.4\n% مستند\n%%EOF\n");
const dataUrl = (bytes: Buffer, type = "application/pdf") =>
  `data:${type};base64,${bytes.toString("base64")}`;

describe("نوع المرفق من محتواه", () => {
  it("يتعرف على PDF وJPEG وPNG من بايتاتها الأولى، وعلى ترويسة PDF بعد بادئة قصيرة", () => {
    expect(sniffFileType(PDF)).toBe("application/pdf");
    expect(sniffFileType(Buffer.concat([Buffer.alloc(40, 0x20), PDF]))).toBe("application/pdf");
    expect(sniffFileType(JPEG)).toBe("image/jpeg");
    expect(sniffFileType(PNG)).toBe("image/png");
  });

  it("لا يقبل HTML ولا نصًا ولا ملفًا قصيرًا يدّعي أنه PDF", () => {
    expect(sniffFileType(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(sniffFileType(Buffer.from("just some text that is long enough"))).toBeNull();
    expect(sniffFileType(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(sniffFileType(Buffer.concat([Buffer.alloc(1100, 0x20), PDF]))).toBeNull();
  });

  it("prepareDocuments يرفض المحتوى غير المقبول برسالة عربية، ويأخذ النوع من المحتوى لا من إعلان العميل", () => {
    const html = Buffer.from("<!doctype html><title>x</title><script>fetch('/')</script>");
    expect(() =>
      prepareDocuments([
        {
          documentType: "identity",
          filename: "hawiya.pdf",
          mimeType: "application/pdf",
          base64: dataUrl(html),
        },
      ])
    ).toThrow(UNRECOGNIZED_FILE_MESSAGE);
    // الواجهة لا تعرض رسالة فيها حرف لاتيني، فرسالتا الرفض الجديدتان عربيتان خالصتان.
    expect(UNRECOGNIZED_FILE_MESSAGE).not.toMatch(/[A-Za-z]/);
    expect(UPLOAD_QUOTA_MESSAGE).not.toMatch(/[A-Za-z]/);
    const [jpegAsPng] = prepareDocuments([
      {
        documentType: "identity",
        filename: "photo.png",
        mimeType: "image/png",
        base64: dataUrl(JPEG, "image/png"),
      },
    ]);
    expect(jpegAsPng.meta.mimeType).toBe("image/jpeg");
    const [pdf] = prepareDocuments([
      {
        documentType: "identity",
        filename: "hawiya.pdf",
        mimeType: "application/pdf",
        base64: dataUrl(PDF),
      },
    ]);
    expect(pdf.meta).toMatchObject({ mimeType: "application/pdf", sizeBytes: PDF.length });
  });
});
