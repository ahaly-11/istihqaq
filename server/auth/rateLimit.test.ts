import { afterEach, describe, expect, it } from "vitest";
import {
  AUTH_RATE_LIMIT_MESSAGE,
  AUTH_RATE_LIMIT_WINDOW_MS,
  OTP_DAILY_IP_LIMIT_DEFAULT,
  OTP_DAILY_IP_LIMIT_ENV,
  OTP_DAILY_IP_LIMIT_MESSAGE,
  SlidingWindowLimiter,
  authRateLimiter,
  clientIpKey,
  enforceAuthRateLimit,
  resetAuthRateLimits,
} from "./rateLimit";

describe("حد الطلبات لكل عنوان IP", () => {
  afterEach(() => {
    resetAuthRateLimits();
    delete process.env.AUTH_IP_LIMIT_OTP_SEND;
    delete process.env[OTP_DAILY_IP_LIMIT_ENV];
  });

  it("نافذة منزلقة: يسمح بالحد فقط، ويحسب كل مفتاح مستقلًا، ويعود السماح بعد مرور النافذة", () => {
    const limiter = new SlidingWindowLimiter(3, 1_000);
    expect([0, 10, 20, 30].map(time => limiter.tryHit("a", time))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(limiter.tryHit("b", 30)).toBe(true);
    expect(limiter.tryHit("a", 1_005)).toBe(true);
    expect(limiter.tryHit("a", 1_006)).toBe(false);
    expect(limiter.tryHit("a", 1_031)).toBe(true);
  });

  it("المرفوض لا يمد النافذة، والذاكرة محدودة بعدد المفاتيح", () => {
    const limiter = new SlidingWindowLimiter(1, 100, 3);
    expect(limiter.tryHit("a", 0)).toBe(true);
    for (let time = 1; time < 100; time += 10) expect(limiter.tryHit("a", time)).toBe(false);
    expect(limiter.tryHit("a", 101)).toBe(true);
    for (const key of ["b", "c", "d", "e"]) limiter.tryHit(key, 200);
    expect(limiter.size).toBe(3);
  });

  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:abcd:12:1:2:3:4", "2001:db8:abcd:12::/64"],
    ["2001:DB8:ABCD:0012::99", "2001:db8:abcd:12::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["", "unknown"],
  ])("مفتاح العنوان %s = %s", (ip, expected) => {
    expect(clientIpKey({ ip })).toBe(expected);
  });

  it("يجمع عناوين IPv6 من شبكة /64 واحدة في عداد واحد", () => {
    for (let index = 0; index < 5; index++)
      enforceAuthRateLimit("requestOtp", { ip: `2001:db8:1:2::${index + 1}` });
    expect(() => enforceAuthRateLimit("requestOtp", { ip: "2001:db8:1:2:ffff::9" })).toThrow(
      AUTH_RATE_LIMIT_MESSAGE
    );
    expect(() => enforceAuthRateLimit("requestOtp", { ip: "2001:db8:1:3::1" })).not.toThrow();
  });

  it("حد افتراضي 5 لطلب الرمز و10 لخطوات الموظف خلال 10 دقائق، وقابل للضبط من البيئة", () => {
    expect(AUTH_RATE_LIMIT_WINDOW_MS).toBe(600_000);
    expect(authRateLimiter("requestOtp").max).toBe(5);
    expect(authRateLimiter("verifyOtp").max).toBe(10);
    expect(authRateLimiter("staffLogin").max).toBe(10);
    resetAuthRateLimits();
    process.env.AUTH_IP_LIMIT_OTP_SEND = "20";
    expect(authRateLimiter("requestOtp").max).toBe(20);
  });

  it("يرفض بخطأ TOO_MANY_REQUESTS برسالة عربية، ولكل إجراء عداده", () => {
    const req = { ip: "198.51.100.1" };
    for (let index = 0; index < 10; index++) enforceAuthRateLimit("staffLogin", req);
    let error: unknown;
    try {
      enforceAuthRateLimit("staffLogin", req);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "TOO_MANY_REQUESTS", message: AUTH_RATE_LIMIT_MESSAGE });
    expect(() => enforceAuthRateLimit("staffVerifyTotp", req)).not.toThrow();
  });

  it("سقف يومي لطلب الرمز من العنوان الواحد فوق حد العشر دقائق، وقابل للضبط، ويعود بعد يوم", () => {
    process.env[OTP_DAILY_IP_LIMIT_ENV] = "12";
    const req = { ip: "198.51.100.7" };
    const window = AUTH_RATE_LIMIT_WINDOW_MS + 1;
    let now = 0;
    for (let index = 0; index < 12; index++, now += window)
      enforceAuthRateLimit("requestOtp", req, now);
    expect(() => enforceAuthRateLimit("requestOtp", req, now)).toThrow(OTP_DAILY_IP_LIMIT_MESSAGE);
    expect(() => enforceAuthRateLimit("requestOtp", { ip: "198.51.100.8" }, now)).not.toThrow();
    expect(() => enforceAuthRateLimit("staffLogin", req, now)).not.toThrow();
    expect(() => enforceAuthRateLimit("requestOtp", req, 25 * 60 * 60 * 1000)).not.toThrow();
    expect(OTP_DAILY_IP_LIMIT_DEFAULT).toBe(200);
  });
});
