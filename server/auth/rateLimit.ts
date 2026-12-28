import { TRPCError } from "@trpc/server";
import type { Request } from "express";
import { isIPv4, isIPv6 } from "node:net";

/**
 * حد طلبات لكل عنوان IP على إجراءات الدخول الحساسة، في ذاكرة العملية (نسخة خادم واحدة).
 * يعتمد على ctx.req.ip، فيلزم ضبط "trust proxy" في Express (TRUST_PROXY) خلف وكيل عكسي، وإلا ظهر كل الزوار بعنوان الوكيل.
 * تنبيه: شبكات الجوال تشارك عنوانًا واحدًا بين مستخدمين كثيرين (CGNAT)؛ الحدود قابلة للضبط من البيئة.
 */
export type AuthRateLimitName =
  | "requestOtp"
  | "verifyOtp"
  | "staffLogin"
  | "staffVerifyTotp"
  | "completePasswordChange"
  | "changePassword";

export const AUTH_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const AUTH_RATE_LIMIT_MESSAGE =
  "محاولات كثيرة من هذا الاتصال خلال وقت قصير. انتظر بضع دقائق ثم حاول مجددًا.";

/** الحد الافتراضي لكل إجراء خلال 10 دقائق، ومتغير البيئة الذي يغيّره. لكل إجراء عدّاد مستقل. */
export const AUTH_RATE_LIMIT_DEFAULTS: Record<AuthRateLimitName, { env: string; max: number }> = {
  requestOtp: { env: "AUTH_IP_LIMIT_OTP_SEND", max: 5 },
  verifyOtp: { env: "AUTH_IP_LIMIT_OTP_VERIFY", max: 10 },
  staffLogin: { env: "AUTH_IP_LIMIT_STAFF", max: 10 },
  staffVerifyTotp: { env: "AUTH_IP_LIMIT_STAFF", max: 10 },
  completePasswordChange: { env: "AUTH_IP_LIMIT_STAFF", max: 10 },
  changePassword: { env: "AUTH_IP_LIMIT_STAFF", max: 10 },
};

/** نافذة منزلقة في الذاكرة. tryHit متزامن بالكامل: يُحتسب الطلب قبل أي await، فلا تتسابق الطلبات المتوازية. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly maxKeys = 20_000
  ) {}

  tryHit(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter(time => time > cutoff);
    const allowed = recent.length < this.max;
    if (allowed) recent.push(now);
    // إعادة الإدراج تجعل المفتاح الأحدث، فيُحذف الأقدم أولًا عند بلوغ السعة القصوى.
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return allowed;
  }

  get size(): number {
    return this.hits.size;
  }
}

function expandIPv6(address: string): string[] {
  let value = address.split("%")[0].toLowerCase();
  const embedded = value.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embedded) {
    const [a, b, c, d] = embedded[1].split(".").map(Number);
    value = `${value.slice(0, -embedded[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  return groups.map(group => parseInt(group || "0", 16).toString(16));
}

/** مفتاح العنوان: IPv4 كما هو (ويُفك ::ffff:)، وIPv6 بالبادئة /64 لأن المستخدم الواحد يملك شبكة /64 كاملة عادة. */
export function clientIpKey(
  req: Partial<Pick<Request, "ip">> & { socket?: { remoteAddress?: string } }
): string {
  const raw = String(req.ip || req.socket?.remoteAddress || "").trim();
  if (!raw) return "unknown";
  const mapped = raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped && isIPv4(mapped[1])) return mapped[1];
  if (isIPv4(raw)) return raw;
  const bare = raw.split("%")[0];
  if (isIPv6(bare)) return `${expandIPv6(bare).slice(0, 4).join(":")}::/64`;
  return raw.slice(0, 64);
}

const limiters = new Map<AuthRateLimitName | "requestOtpDaily", SlidingWindowLimiter>();

/**
 * سقف يومي لطلبات رمز الدخول من العنوان الواحد، فوق حد العشر دقائق (الذي يسمح وحده بـ720 طلبًا يوميًا). بلا سقف يومي يستنفد
 * ثلاثة عناوين رصيد الرسائل اليومي للمنصة كلها. سخي عمدًا، لأن شبكات الجوال تشارك العنوان بين متقدمين كثيرين.
 */
export const OTP_DAILY_IP_LIMIT_ENV = "AUTH_IP_DAILY_LIMIT_OTP_SEND";
export const OTP_DAILY_IP_LIMIT_DEFAULT = 200;
export const OTP_DAILY_IP_LIMIT_MESSAGE =
  "بلغ هذا الاتصال الحد اليومي لطلب رمز التحقق. جرّب شبكة أخرى، أو حاول غدًا.";
const DAY_MS = 24 * 60 * 60 * 1000;

function positiveFromEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function limitFromEnv(name: AuthRateLimitName, env: Record<string, string | undefined>): number {
  const { env: variable, max } = AUTH_RATE_LIMIT_DEFAULTS[name];
  return positiveFromEnv(env[variable], max);
}

function otpDailyLimiter(env: Record<string, string | undefined> = process.env) {
  let limiter = limiters.get("requestOtpDaily");
  if (!limiter) {
    limiter = new SlidingWindowLimiter(
      positiveFromEnv(env[OTP_DAILY_IP_LIMIT_ENV], OTP_DAILY_IP_LIMIT_DEFAULT),
      DAY_MS
    );
    limiters.set("requestOtpDaily", limiter);
  }
  return limiter;
}

export function authRateLimiter(
  name: AuthRateLimitName,
  env: Record<string, string | undefined> = process.env
): SlidingWindowLimiter {
  let limiter = limiters.get(name);
  if (!limiter) {
    limiter = new SlidingWindowLimiter(limitFromEnv(name, env), AUTH_RATE_LIMIT_WINDOW_MS);
    limiters.set(name, limiter);
  }
  return limiter;
}

/** يمسح العدادات (وتُقرأ الحدود من البيئة من جديد)؛ للاختبارات. */
export function resetAuthRateLimits(): void {
  limiters.clear();
}

/** يحتسب الطلب ويرفضه بـ TOO_MANY_REQUESTS إن تجاوز العنوان حد هذا الإجراء. متزامن. */
export function enforceAuthRateLimit(
  name: AuthRateLimitName,
  req: Parameters<typeof clientIpKey>[0],
  now: number = Date.now()
): void {
  if (!authRateLimiter(name).tryHit(clientIpKey(req), now))
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: AUTH_RATE_LIMIT_MESSAGE });
  if (name === "requestOtp" && !otpDailyLimiter().tryHit(clientIpKey(req), now))
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: OTP_DAILY_IP_LIMIT_MESSAGE });
}
