import type { NextFunction, Request, Response } from "express";
import { trpcProcedurePaths } from "./trpcBatchGuard";

/**
 * طلب بدأ من موقع آخر: رابط أو نموذج في صفحة خارجية. كوكي الجلسة SameSite=Lax يُرسل مع التنقل العلوي، فبلا هذا الحد يفتح رابطٌ خارجي
 * استعلامًا يكتب في sensitive_access_log صف «سُمح» باسم الموظف دون علمه.
 * Sec-Fetch-Site يضعه المتصفح ولا تستطيع صفحة تزويره، ويصل مع التنقل أيضًا حيث لا تُضاف ترويسة مخصصة (روابط الملفات).
 * same-origin (من المنصة) وnone (رابط مكتوب أو محفوظ) مقبولان، وغيابه (متصفح قديم أو سكربت) مقبول.
 */
export function isCrossSiteRequest(req: Pick<Request, "headers">): boolean {
  const site = req.headers["sec-fetch-site"];
  return site === "cross-site" || site === "same-site";
}

export const CROSS_SITE_MESSAGE =
  "هذا الطلب جاء من موقع آخر، فلم يُنفَّذ. افتح المنصة نفسها ثم أعد المحاولة.";

/** يرفض طلب tRPC القادم من موقع آخر بصيغة خطأ tRPC، قبل أي إجراء. */
export function rejectCrossSiteTrpc(req: Request, res: Response, next: NextFunction) {
  if (!isCrossSiteRequest(req)) return next();
  const paths = trpcProcedurePaths(req.path);
  const error = {
    error: {
      json: {
        message: CROSS_SITE_MESSAGE,
        code: -32003,
        data: { code: "FORBIDDEN", httpStatus: 403 },
      },
    },
  };
  res.status(403).json(req.query.batch ? paths.map(() => error) : error);
}
