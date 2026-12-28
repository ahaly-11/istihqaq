/**
 * تجهيز المرفقات في المتصفح (مشترك بين التقديم والتقديم بالنيابة والاستكمال والاعتراض وإعادة التقديم): ضغط الصورة، وفحص الصيغة والحجم قبل
 * الإرسال بدل رفض الخادم بعده، وقراءة base64. كل رفض برسالة عربية صريحة تعرضها الشاشة، ولا يُسقط ملف بصمت.
 */
import type { StagedFileInput } from "@/lib/applicantWorkflow";

/** حد الملف الواحد في الخادم (7MB بعد فك base64، applications.ts). */
export const MAX_UPLOAD_BYTES = 7 * 1024 * 1024;
const ALLOWED_TYPES = new Set<StagedFileInput["mimeType"]>([
  "application/pdf",
  "image/jpeg",
  "image/png",
]);
/** الضغط بأدوات المتصفح وحدها (لا حزمة جديدة): صورة أكبر من 1.5MB تُصغَّر إلى 2048px على الأطول وJPEG بجودة 0.82. */
const COMPRESS_ABOVE_BYTES = 1.5 * 1024 * 1024;
const MAX_DIMENSION = 2048;

/** يضغط الصورة بالـ canvas إن توفر، ويعيد الأصل عند أي تعذر أو إن لم يصغر الحجم. يحوّل صور HEIC/WebP إلى JPEG حيث يدعمها المتصفح. */
async function compressImage(file: File): Promise<File> {
  const convertible =
    file.type.startsWith("image/") &&
    (file.size > COMPRESS_ABOVE_BYTES ||
      !ALLOWED_TYPES.has(file.type as StagedFileInput["mimeType"]));
  if (!convertible || typeof createImageBitmap !== "function" || typeof document === "undefined")
    return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, "image/jpeg", 0.82)
    );
    if (
      !blob ||
      (ALLOWED_TYPES.has(file.type as StagedFileInput["mimeType"]) && blob.size >= file.size)
    )
      return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "صورة"}.jpg`, {
      type: "image/jpeg",
    });
  } catch {
    return file;
  }
}

function readAsDataUrl(file: File, onProgress?: (percent: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = event => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read"));
    reader.readAsDataURL(file);
  });
}

export type PreparedUpload = { ok: true; file: StagedFileInput } | { ok: false; message: string };
/** يجهّز ملفًا واحدًا للرفع المرحلي: ضغط الصورة إن أمكن، ثم فحص الصيغة والحجم، ثم القراءة base64. */
export async function prepareUpload(
  original: File,
  onProgress?: (percent: number) => void
): Promise<PreparedUpload> {
  const file = await compressImage(original);
  const mimeType = file.type as StagedFileInput["mimeType"];
  if (!ALLOWED_TYPES.has(mimeType))
    return { ok: false, message: "صيغة الملف غير مدعومة. أرسل صورة JPG أو PNG أو ملف PDF." };
  if (file.size > MAX_UPLOAD_BYTES)
    return { ok: false, message: "حجم الملف يتجاوز 7 ميغابايت. صوّره مرة أخرى بدقة أقل أو قسّمه." };
  try {
    return {
      ok: true,
      file: {
        filename: file.name || "مرفق",
        mimeType,
        base64: await readAsDataUrl(file, onProgress),
      },
    };
  } catch {
    return { ok: false, message: "تعذرت قراءة الملف من جهازك. اختره مرة أخرى." };
  }
}

/** نوع المرفق الذي لا يطلبه المعيار؛ الخادم يقبله مرفقًا إضافيًا. */
export const ADDITIONAL_DOCUMENT_TYPE = "additional-document";
/** نوع المرفق حين لا يختاره المتقدم: أول مستند مطلوب لم يُرفق بعد، وإلا «مرفق إضافي». */
export function defaultDocumentType(
  requiredIds: readonly string[],
  attachedTypes: readonly string[]
): string {
  return requiredIds.find(id => !attachedTypes.includes(id)) ?? ADDITIONAL_DOCUMENT_TYPE;
}
