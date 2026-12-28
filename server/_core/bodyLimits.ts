import express, {
  type ErrorRequestHandler,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { trpcProcedurePaths } from "./trpcBatchGuard";

/** الحد الافتراضي لجسم الطلب. أكبر مسودة برنامج حقيقية نحو 32KB، فيتسع لها أضعافًا ولا يتسع لطلبات مجهولة تستنزف الذاكرة. */
export const DEFAULT_BODY_LIMIT = "1mb";
/** إجراءات الرفع وحدها، لأن المرفقات تصل base64 داخل JSON. وهو الحد الذي كان عامًّا لكل الطلبات. */
export const UPLOAD_BODY_LIMIT = "50mb";

export const UPLOAD_PROCEDURES = new Set([
  "applications.submit",
  "applications.submitOnBehalf",
  "applications.submitDraft",
  "applications.resubmit",
  "applications.stageCompletionUpload",
  "applications.uploadDocument",
  "appeals.file",
]);

export const BODY_TOO_LARGE_MESSAGE =
  "حجم البيانات المرسلة أكبر من المسموح. صغّر المرفقات أو قلّل عددها، ثم أعد المحاولة.";

/**
 * رفعان كبيران متزامنان لكل مستخدم. الجسم كله يبقى في الذاكرة حتى يُحلَّل، فلا يحجز حساب واحد ذاكرة الخادم بطلبات متوازية.
 * الواجهة ترسل رفعًا واحدًا في المرة، والثاني لمن فتح لسانين.
 */
export const MAX_PARALLEL_UPLOADS_PER_USER = 2;
export const PARALLEL_UPLOADS_MESSAGE = "لديك رفع آخر لم يكتمل. انتظر حتى ينتهي، ثم أعد المحاولة.";

const DEFAULT_BODY_BYTES = 1024 * 1024;
const TRPC_MOUNT = "/api/trpc";

const procedurePathsOf = (path: string): string[] =>
  path.startsWith(`${TRPC_MOUNT}/`) ? trpcProcedurePaths(path.slice(TRPC_MOUNT.length)) : [];

export function isUploadRequest(req: Pick<Request, "method" | "path">): boolean {
  return (
    req.method === "POST" && procedurePathsOf(req.path).some(path => UPLOAD_PROCEDURES.has(path))
  );
}

/**
 * محلل JSON بحدّين: الحد الأكبر لطلب رفع من جلسة صالحة فقط، فلا يرسل مجهول 50MB إلى إجراء رفع سيرفضه بعد التحليل.
 * authenticate يقرأ كوكي الجلسة وحده (لا الجسم)، والإجراء يعيد التحقق من الجلسة وصلاحيتها كالعادة.
 */
export function jsonBodyParser(authenticate: (req: Request) => Promise<unknown>): RequestHandler {
  // inflate: false. الجسم المضغوط يُرفض بـ415: كيلوبايت واحد من gzip يصير ميغابايتات تُحلَّل، والمتصفحات لا تضغط ما ترسله.
  const regular = express.json({ limit: DEFAULT_BODY_LIMIT, inflate: false });
  const upload = express.json({ limit: UPLOAD_BODY_LIMIT, inflate: false });
  const uploadsInFlight = new Map<unknown, number>();
  return (req, res, next) => {
    if (!isUploadRequest(req)) return regular(req, res, next);
    authenticate(req)
      .then(
        user => ({ user }),
        () => null
      )
      .then(session => {
        if (!session) return regular(req, res, next);
        // الحجم غير المعلن (chunked) يُعامل كبيرًا.
        const declared = Number(req.headers["content-length"] ?? Number.POSITIVE_INFINITY);
        if (declared <= DEFAULT_BODY_BYTES) return upload(req, res, next);
        const userId = (session.user as { id?: unknown } | null | undefined)?.id;
        const running = uploadsInFlight.get(userId) ?? 0;
        if (running >= MAX_PARALLEL_UPLOADS_PER_USER) {
          sendTrpcError(req, res, 429, "TOO_MANY_REQUESTS", -32429, PARALLEL_UPLOADS_MESSAGE);
          return;
        }
        uploadsInFlight.set(userId, running + 1);
        res.once("close", () => {
          const left = (uploadsInFlight.get(userId) ?? 1) - 1;
          if (left > 0) uploadsInFlight.set(userId, left);
          else uploadsInFlight.delete(userId);
        });
        upload(req, res, next);
      })
      .catch(next);
  };
}

/** خطأ بشكل tRPC يفهمه العميل، مكرر بعدد الإجراءات في الطلب المجمّع. */
function sendTrpcError(
  req: Request,
  res: Response,
  httpStatus: number,
  code: string,
  numericCode: number,
  message: string
) {
  const body = { error: { json: { message, code: numericCode, data: { code, httpStatus } } } };
  res.status(httpStatus).json(req.query.batch ? procedurePathsOf(req.path).map(() => body) : body);
}

/** يحوّل رفض الحجم (413) في مسار tRPC إلى خطأ tRPC بالعربية يفهمه العميل، بدل صفحة HTML من Express. */
export const bodyTooLargeHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (
    (error as { type?: unknown } | null)?.type !== "entity.too.large" ||
    !procedurePathsOf(req.path).length
  )
    return next(error);
  sendTrpcError(req, res, 413, "PAYLOAD_TOO_LARGE", -32413, BODY_TOO_LARGE_MESSAGE);
};
