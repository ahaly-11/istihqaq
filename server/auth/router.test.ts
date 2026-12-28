import { COOKIE_NAME } from "@shared/const";
import { randomBytes } from "node:crypto";
import { authenticator } from "otplib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStore } from "./store";

const holder = vi.hoisted(() => ({ store: null as AuthStore | null }));
vi.mock("./store", async importOriginal => {
  const actual = await importOriginal<typeof import("./store")>();
  return {
    ...actual,
    drizzleAuthStore: new Proxy(
      {},
      {
        get: (_target, prop) => (holder.store as unknown as Record<string | symbol, unknown>)[prop],
      }
    ),
  };
});

import { appRouter } from "../routers";
import { createContext, type TrpcContext } from "../_core/context";
import { sha256Hex } from "./crypto";
import { createMemoryAuthStore } from "./memoryStore";
import { hashPassword } from "./password";
import { OTP_DEVICE_COOKIE } from "./otp";
import { AUTH_RATE_LIMIT_MESSAGE, resetAuthRateLimits } from "./rateLimit";
import { STAFF_STEP_EXPIRED } from "./staff";

// bcrypt (كلفة 12) بطيء تحت حمل تشغيل الاختبارات المتوازي؛ مهلة أطول لهذا الملف.
vi.setConfig({ testTimeout: 30_000 });

type Http = {
  req: TrpcContext["req"];
  res: TrpcContext["res"] & {
    cookie: ReturnType<typeof vi.fn>;
    clearCookie: ReturnType<typeof vi.fn>;
  };
};
const http = (token?: string): Http => ({
  req: {
    protocol: "https",
    headers: token ? { cookie: `${COOKIE_NAME}=${token}` } : {},
  } as TrpcContext["req"],
  res: { cookie: vi.fn(), clearCookie: vi.fn() } as unknown as Http["res"],
});
const callerFor = async (token?: string) => {
  const { req, res } = http(token);
  return appRouter.createCaller(await createContext({ req, res, info: {} as never }));
};
const SECRET_FIELDS = [
  "passwordHash",
  "totpSecretEncrypted",
  "totpLastUsedStep",
  "failedLoginCount",
  "lockedUntil",
  "mustChangePassword",
];
const env = { ...process.env };

describe("مسارات الدخول عبر tRPC", () => {
  let memory: ReturnType<typeof createMemoryAuthStore>;
  beforeEach(() => {
    process.env.JWT_SECRET = "router-test-secret-0123456789abcdefghij";
    process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    process.env.SMS_PROVIDER = "console";
    memory = createMemoryAuthStore();
    holder.store = memory.store;
    resetAuthRateLimits();
  });
  afterEach(() => {
    for (const name of ["JWT_SECRET", "DATA_ENCRYPTION_KEY", "SMS_PROVIDER"]) {
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
    }
    vi.restoreAllMocks();
  });

  it("المتقدم: رمز الجوال ثم جلسة، وauth.me بلا أسرار، والخروج يبطل الجلسة في الخادم", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    const visitor = http();
    const anonymous = appRouter.createCaller({ user: null, req: visitor.req, res: visitor.res });
    await expect(anonymous.auth.requestOtp({ phone: "0512345678" })).resolves.toMatchObject({
      sent: true,
      phone: "+966512345678",
    });
    const code = logged.join("\n").match(/\b\d{6}\b/)?.[0];
    expect(code).toBeDefined();
    // المتصفح يعيد كوكي otp_device الذي وضعه طلب الرمز، فيُطابق التحدي عند التحقق.
    const device = visitor.res.cookie.mock.calls.find(
      call => call[0] === OTP_DEVICE_COOKIE
    )![1] as string;
    visitor.req.headers.cookie = `${OTP_DEVICE_COOKIE}=${device}`;
    await expect(
      anonymous.auth.verifyOtp({ phone: "0512345678", code: code!, name: "نورة" })
    ).resolves.toMatchObject({ success: true, isNewUser: true });
    const token = visitor.res.cookie.mock.calls.find(call => call[0] === COOKIE_NAME)![1] as string;

    const signedIn = await callerFor(token);
    const me = await signedIn.auth.me();
    expect(me).toMatchObject({
      role: "applicant",
      roles: ["applicant"],
      name: "نورة",
      phone: "+966512345678",
    });
    for (const field of SECRET_FIELDS) expect(me).not.toHaveProperty(field);

    const logout = http(token);
    await expect(
      appRouter
        .createCaller(await createContext({ req: logout.req, res: logout.res, info: {} as never }))
        .auth.logout()
    ).resolves.toEqual({ success: true });
    expect(logout.res.clearCookie).toHaveBeenCalledWith(COOKIE_NAME, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    expect(memory.sessions.get(sha256Hex(token))!.revokedAt).toBeInstanceOf(Date);
    await expect((await callerFor(token)).auth.me()).resolves.toBeNull();
  });

  it("الموظف: كلمة المرور ثم تسجيل TOTP ثم جلسة موظف، وإبطال الجلسات الأخرى", async () => {
    memory.addUser({
      id: 5,
      role: "staff",
      roles: ["system_admin", "policy_officer"],
      name: "مسؤول",
      email: "admin@example.org",
      passwordHash: await hashPassword("correct-horse-battery"),
    });
    const visitor = http();
    const anonymous = appRouter.createCaller({ user: null, req: visitor.req, res: visitor.res });
    const step = await anonymous.auth.staffLogin({
      email: "admin@example.org",
      password: "correct-horse-battery",
    });
    if (step.next !== "enroll_totp") throw new Error("expected enrollment");
    const secret = step.manualSecret.replace(/\s/g, "");
    await expect(
      anonymous.auth.staffVerifyTotp({
        pendingToken: step.pendingToken,
        code: authenticator.generate(secret),
      })
    ).resolves.toEqual({ next: "done" });
    const token = visitor.res.cookie.mock.calls[0][1] as string;
    const staff = await callerFor(token);
    const me = await staff.auth.me();
    expect(me).toMatchObject({ id: 5, role: "staff", roles: ["policy_officer", "system_admin"] });
    for (const field of SECRET_FIELDS) expect(me).not.toHaveProperty(field);

    await memory.store.insertSession({
      id: sha256Hex("P".repeat(43)),
      userId: 5,
      kind: "staff",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
      lastSeenAt: new Date(),
    });
    await expect(staff.auth.revokeOtherSessions()).resolves.toEqual({ success: true, revoked: 1 });
    await expect((await callerFor(token)).auth.me()).resolves.toMatchObject({ id: 5 });
    await expect((await callerFor("P".repeat(43))).auth.me()).resolves.toBeNull();
  });

  it("يخفي تفاصيل أخطاء الإعداد وقاعدة البيانات عن المستخدم", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    delete process.env.JWT_SECRET;
    const visitor = http();
    const caller = appRouter.createCaller({ user: null, req: visitor.req, res: visitor.res });
    const error = await caller.auth.requestOtp({ phone: "0512345678" }).catch(caught => caught);
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(error.message).not.toMatch(/JWT_SECRET/);
    expect(error.message).toMatch(/خلل مؤقت/);
  });

  it("يحد طلب الرمز بـ 5 مرات لكل عنوان IP خلال 10 دقائق، ولا يمس العناوين الأخرى", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const from = (ip: string) => {
      const { req, res } = http();
      return appRouter.createCaller({ user: null, req: Object.assign(req, { ip }), res });
    };
    for (let index = 0; index < 5; index++)
      await expect(
        from("203.0.113.9").auth.requestOtp({ phone: `05100000${10 + index}` })
      ).resolves.toMatchObject({ sent: true });
    await expect(
      from("203.0.113.9").auth.requestOtp({ phone: "0510000099" })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: AUTH_RATE_LIMIT_MESSAGE });
    expect(memory.challenges).toHaveLength(5);
    await expect(
      from("203.0.113.10").auth.requestOtp({ phone: "0510000099" })
    ).resolves.toMatchObject({ sent: true });
  });

  it("50 طلبًا متزامنًا من عنوان واحد (كدفعة) لا يصل منها إلى خدمة الدخول إلا 10", async () => {
    const { req, res } = http();
    const caller = appRouter.createCaller({
      user: null,
      req: Object.assign(req, { ip: "198.51.100.4" }),
      res,
    });
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        caller.auth.staffVerifyTotp({ pendingToken: "not-a-token", code: "123456" })
      )
    );
    const messages = results.map(result =>
      result.status === "rejected" ? (result.reason as Error).message : "ok"
    );
    expect(messages.filter(message => message === STAFF_STEP_EXPIRED)).toHaveLength(10);
    expect(messages.filter(message => message === AUTH_RATE_LIMIT_MESSAGE)).toHaveLength(40);
    req.headers.cookie = `${OTP_DEVICE_COOKIE}=${"d".repeat(43)}`;
    const lookups = vi.spyOn(memory.store, "latestOtpChallenge");
    const otp = await Promise.allSettled(
      Array.from({ length: 30 }, () =>
        caller.auth.verifyOtp({ phone: "0512345678", code: "123456" })
      )
    );
    expect(lookups).toHaveBeenCalledTimes(10);
    expect(
      otp.filter(
        result =>
          result.status === "rejected" &&
          (result.reason as Error).message === AUTH_RATE_LIMIT_MESSAGE
      )
    ).toHaveLength(20);
  });

  it("يتطلب الدخول لإبطال الجلسات الأخرى ولتغيير كلمة المرور، ويمنعه عن المتقدم", async () => {
    const visitor = http();
    const anonymous = appRouter.createCaller({ user: null, req: visitor.req, res: visitor.res });
    await expect(anonymous.auth.revokeOtherSessions()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      anonymous.auth.changePassword({ currentPassword: "x", newPassword: "y" })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    memory.addUser({ id: 9, role: "applicant", phone: "+966512345670" });
    const applicant = appRouter.createCaller({
      user: {
        id: 9,
        openId: "a",
        name: null,
        email: null,
        loginMethod: "phone_otp",
        role: "applicant",
        roles: ["applicant"],
        createdAt: new Date(),
        updatedAt: new Date(),
        lastSignedIn: new Date(),
      },
      req: visitor.req,
      res: visitor.res,
    });
    await expect(
      applicant.auth.changePassword({ currentPassword: "x", newPassword: "a-brand-new-passphrase" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
