/** الأنواع المقبولة في رفع المرفقات (mimeTypeInput في applications.ts). */
export type AcceptedFileType = "application/pdf" | "image/jpeg" | "image/png";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * نوع الملف من بايتاته الأولى، لا مما يعلنه العميل. null = ليس PDF ولا JPEG ولا PNG.
 * ترويسة PDF قد يسبقها حتى 1024 بايتًا بحسب المواصفة، فيُبحث عنها فيها.
 */
export function sniffFileType(bytes: Uint8Array): AcceptedFileType | null {
  if (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
  )
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (Buffer.from(bytes.subarray(0, 1024)).toString("latin1").includes("%PDF-"))
    return "application/pdf";
  return null;
}
