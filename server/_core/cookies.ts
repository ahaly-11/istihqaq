import type { CookieOptions, Request } from "express";

type RequestLike = Pick<Request, "headers"> & Partial<Pick<Request, "protocol" | "secure">>;

/**
 * هل وصل الطلب عبر https؟ req.secure/req.protocol يعكسان X-Forwarded-Proto متى فُعّل "trust proxy" في Express.
 * نقرأ الترويسة أيضًا احتياطًا: تزويرها لا يضيف إلا علامة Secure، أي يزيد التقييد ولا ينقصه.
 */
export function isSecureRequest(req: RequestLike): boolean {
  if (req.secure === true || req.protocol === "https") return true;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (!forwardedProto) return false;
  const protoList = Array.isArray(forwardedProto) ? forwardedProto : forwardedProto.split(",");
  return protoList.some(proto => proto.trim().toLowerCase() === "https");
}

/**
 * خيارات كوكي الجلسة: httpOnly دائمًا، وSameSite=Lax لأن المنصة لا تعمل داخل إطار طرف ثالث،
 * وSecure متى كان الطلب عبر https. العمر (maxAge) يضيفه منشئ الجلسة بحسب نوعها.
 */
export function getSessionCookieOptions(
  req: RequestLike
): Pick<CookieOptions, "httpOnly" | "path" | "sameSite" | "secure"> {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: isSecureRequest(req),
  };
}
