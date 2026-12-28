import type { NextFunction, Request, Response } from "express";

/** أقصى عدد من الاستدعاءات في طلب tRPC مجمّع واحد؛ يمنع إغراق الخادم بمئات الاستدعاءات في طلب واحد. */
export const TRPC_MAX_BATCH_SIZE = 10;

/**
 * إجراءات الدخول الحساسة لا تُقبل إلا منفردة في طلبها، فلا تُخلط بغيرها في طلب مجمّع.
 * هذا دفاع إضافي فوق حجز المحاولات وحدود كل عنوان IP داخل إجراءات الدخول نفسها.
 */
export const SOLO_AUTH_PROCEDURES = new Set([
  "auth.requestOtp",
  "auth.verifyOtp",
  "auth.staffLogin",
  "auth.staffVerifyTotp",
  "auth.completePasswordChange",
  "auth.changePassword",
]);

/** يعيد أسماء الإجراءات من مسار tRPC مثل "/auth.me,supportTypes.list". */
export function trpcProcedurePaths(path: string): string[] {
  const trimmed = path.replace(/^\/+/, "").split("?")[0];
  if (!trimmed) return [];
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    // مسار غير صالح الترميز: يُعامل كما هو ويرفضه tRPC لاحقًا.
  }
  return decoded
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

/** سبب الرفض بالعربية، أو null إن كان الطلب مقبولًا. */
export function trpcBatchViolation(paths: string[]): string | null {
  if (paths.length > 1 && paths.some(path => SOLO_AUTH_PROCEDURES.has(path)))
    return "يجب إرسال طلب تسجيل الدخول منفردًا. أعد المحاولة.";
  return null;
}

/** يرفض الطلبات المجمّعة التي تضم إجراء دخول حساسًا مع غيره، بصيغة خطأ tRPC يفهمها العميل. */
export function trpcBatchGuard(req: Request, res: Response, next: NextFunction) {
  const paths = trpcProcedurePaths(req.path);
  const violation = trpcBatchViolation(paths);
  if (!violation) return next();
  const error = {
    error: {
      json: { message: violation, code: -32600, data: { code: "BAD_REQUEST", httpStatus: 400 } },
    },
  };
  res.status(400).json(req.query.batch ? paths.map(() => error) : error);
}
