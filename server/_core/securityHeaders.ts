import type { Express, RequestHandler } from "express";

/**
 * ترويسات الحماية لكل استجابة: لا تأطير للصفحات (clickjacking على شاشات التصويت والاعتماد)، وnosniff، وReferer لا يغادر المنصة،
 * وHSTS على HTTPS وحده. وCSP خارج التطوير فقط، لأن Vite في التطوير يحقن سكربتات مضمّنة.
 */
export type SecurityHeadersOptions = {
  contentSecurityPolicy: boolean;
  /** VITE_ANALYTICS_ENDPOINT إن فُعّلت التحليلات (Umami، vite.analytics.ts): يُسمح لأصله بالسكربت والإرسال. */
  analyticsEndpoint?: string;
  /** مسارات ملفات التخزين (STORAGE_PROXY_ROUTES) تبقى بلا CSP حتى لا يتعطل عارض PDF في المتصفح، ولها nosniff من الوكيل نفسه. */
  filePathPrefixes?: readonly string[];
};

const httpOrigin = (url: string | undefined): string | null => {
  if (!url?.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
};

export function contentSecurityPolicy(analyticsEndpoint?: string): string {
  const analytics = httpOrigin(analyticsEndpoint);
  const extra = analytics ? ` ${analytics}` : "";
  return [
    "default-src 'self'",
    // wasm-unsafe-eval: مولّد PDF (react-pdf) يحسب التخطيط بـ WebAssembly. لا يسمح بـ eval في JavaScript.
    `script-src 'self' 'wasm-unsafe-eval'${extra}`,
    // الأنماط المضمّنة وحدها: ألوان الجهة في <style id="org-theme"> (organization.ts) وأنماط تحقنها المكونات وقت التشغيل.
    "style-src 'self' 'unsafe-inline'",
    // https: شعار الجهة قد يكون رابط https خارجيًا (shared/organization.ts)، والتخزين S3 يحوّل إلى رابط موقّع.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    // data: ملف WebAssembly لمولّد PDF مضمّن في الحزمة ويُجلب بـ fetch.
    `connect-src 'self' data:${extra}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function securityHeaders(options: SecurityHeadersOptions): RequestHandler {
  const policy = options.contentSecurityPolicy
    ? contentSecurityPolicy(options.analyticsEndpoint)
    : null;
  const filePathPrefixes = options.filePathPrefixes ?? [];
  return (req, res, next) => {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    // المتصفح يتجاهل HSTS على HTTP، وreq.secure يحترم trust proxy خلف الوكيل العكسي.
    if (req.secure)
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (policy && !filePathPrefixes.some(prefix => req.path.startsWith(prefix)))
      res.setHeader("Content-Security-Policy", policy);
    next();
  };
}

/** قبل كل المسارات، فتشمل الترويسات كل استجابة. ولا x-powered-by يكشف أن الخادم Express. */
export function registerSecurityHeaders(app: Express, options: SecurityHeadersOptions) {
  app.disable("x-powered-by");
  app.use(securityHeaders(options));
}
