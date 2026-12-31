import { COOKIE_NAME } from "@shared/const";
import { randomBytes } from "node:crypto";
import { generateSecret, generateSync } from "otplib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStore } from "./store";

// نعدّ عمليات الفحص الفعلية (bcrypt على البصمة الحقيقية، وفحص رمز TOTP) لا الاستجابات فقط.
const spies = vi.hoisted(() => ({ store: null as AuthStore | null }));
vi.mock("./password", async importOriginal => {
  const actual = await importOriginal<typeof import("./password")>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) };
});
vi.mock("./totp", async importOriginal => {
  const actual = await importOriginal<typeof import("./totp")>();
  return { ...actual, verifyTotpCode: vi.fn(actual.verifyTotpCode) };
});
vi.mock("./store", async importOriginal => {
  const actual = await importOriginal<typeof import("./store")>();
  return {
    ...actual,
    drizzleAuthStore: new Proxy(
      {},
      { get: (_target, prop) => (spies.store as unknown as Record<string | symbol, unknown>)[prop] }
    ),
  };
});

import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { encryptSecret } from "./crypto";
import { createMemoryAuthStore } from "./memoryStore";
import { PasswordHashingBusyError, hashPassword, verifyPassword } from "./password";
import { resetAuthRateLimits } from "./rateLimit";
import {
  STAFF_LOGIN_FAILURE,
  STAFF_STEP_EXPIRED,
  STAFF_TOTP_FAILURE,
  changePassword,
  staffLogin,
  staffVerifyTotp,
} from "./staff";
import { verifyTotpCode } from "./totp";

// bcrypt (كلفة 12) بطيء تحت حمل تشغيل الاختبارات المتوازي؛ مهلة أطول لهذا الملف.
vi.setConfig({ testTimeout: 30_000 });

const KEY = randomBytes(32);
const PASSWORD = "correct-horse-battery";
const T0 = new Date("2026-10-03T08:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const SECRET = generateSecret({ length: 20 });
const codeAt = (date: Date) =>
  generateSync({ secret: SECRET, epoch: Math.floor(date.getTime() / 1000) });
const wrongCode = (date: Date) => (codeAt(date) === "000000" ? "111111" : "000000");
const http = () => ({
  req: { protocol: "https", headers: {} },
  res: { cookie: vi.fn(), clearCookie: vi.fn() },
});
const saved = { jwt: process.env.JWT_SECRET, key: process.env.DATA_ENCRYPTION_KEY };
let passwordHash = "";

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});
beforeEach(() => {
  process.env.JWT_SECRET = "race-test-secret-0123456789abcdefghijklm";
  process.env.DATA_ENCRYPTION_KEY = KEY.toString("base64");
  vi.mocked(verifyPassword).mockClear();
  vi.mocked(verifyTotpCode).mockClear();
  resetAuthRateLimits();
});
afterAll(() => {
  if (saved.jwt === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = saved.jwt;
  if (saved.key === undefined) delete process.env.DATA_ENCRYPTION_KEY;
  else process.env.DATA_ENCRYPTION_KEY = saved.key;
});

function setup(overrides: Record<string, unknown> = {}) {
  const memory = createMemoryAuthStore({
    users: [
      {
        id: 10,
        role: "staff",
        roles: ["system_admin"],
        email: "admin@example.org",
        passwordHash,
        totpSecretEncrypted: encryptSecret(SECRET, KEY, "totp:10"),
        totpEnabledAt: T0,
        ...overrides,
      },
    ],
  });
  spies.store = memory.store;
  return memory;
}
const realHashChecks = () =>
  vi.mocked(verifyPassword).mock.calls.filter(([, hash]) => hash === passwordHash).length;

describe("القفل تحت الطلبات المتوازية", () => {
  it("50 تخمينًا متوازيًا خاطئًا لرمز TOTP: لا يُفحص منها أكثر من 5 ثم يُقفل الحساب", async () => {
    const memory = setup();
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        staffVerifyTotp({ pendingToken, code: wrongCode(T0) }, http(), {
          store: memory.store,
          now: T0,
        })
      )
    );
    expect(vi.mocked(verifyTotpCode)).toHaveBeenCalledTimes(5);
    const messages = results.map(result =>
      result.status === "rejected" ? (result.reason as Error).message : "ok"
    );
    expect(messages.filter(message => message === STAFF_TOTP_FAILURE)).toHaveLength(5);
    expect(messages.filter(message => message === STAFF_STEP_EXPIRED)).toHaveLength(45);
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
    // الرمز الصحيح بعد القفل لا يُفحص أصلًا.
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(T0) }, http(), {
        store: memory.store,
        now: at(1),
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    expect(vi.mocked(verifyTotpCode)).toHaveBeenCalledTimes(5);
    expect(memory.sessions.size).toBe(0);
  });

  it("6 كلمات مرور خاطئة متوازية: لا يجري bcrypt على البصمة الحقيقية أكثر من 5 مرات", async () => {
    const memory = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        staffLogin(
          { email: "admin@example.org", password: `wrong-password-${index}` },
          { store: memory.store, now: T0 }
        )
      )
    );
    expect(
      results.every(
        result =>
          result.status === "rejected" && (result.reason as Error).message === STAFF_LOGIN_FAILURE
      )
    ).toBe(true);
    expect(realHashChecks()).toBe(5);
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: at(5) }
      )
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
    expect(realHashChecks()).toBe(5);
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: at(16) }
      )
    ).resolves.toMatchObject({ next: "totp" });
  }, 30_000);

  it("كلمة المرور الصحيحة تعيد محاولتها المحجوزة ولا تصفّر العداد؛ نجاح TOTP وحده يصفّره", async () => {
    const memory = setup({ failedLoginCount: 3 });
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    expect(memory.users.get(10)!.failedLoginCount).toBe(3);
    await expect(
      staffVerifyTotp({ pendingToken, code: wrongCode(T0) }, http(), {
        store: memory.store,
        now: T0,
      })
    ).rejects.toMatchObject({ message: STAFF_TOTP_FAILURE });
    expect(memory.users.get(10)!.failedLoginCount).toBe(4);
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(T0) }, http(), { store: memory.store, now: T0 })
    ).resolves.toEqual({ next: "done" });
    expect(memory.users.get(10)!.failedLoginCount).toBe(0);
  });

  it("تكرار كلمة المرور الصحيحة مع تخمين TOTP لا يتجاوز 5 تخمينات قبل القفل", async () => {
    const memory = setup();
    let evaluated = 0;
    for (let round = 0; round < 8; round++) {
      const login = await staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: T0 }
      ).catch(() => null);
      if (!login) break;
      await staffVerifyTotp({ pendingToken: login.pendingToken, code: wrongCode(T0) }, http(), {
        store: memory.store,
        now: T0,
      }).catch(() => undefined);
      evaluated = vi.mocked(verifyTotpCode).mock.calls.length;
    }
    expect(evaluated).toBe(5);
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
  });

  it("نجاح TOTP لا يزيل قفلًا نشطًا فرضته محاولات متوازية", async () => {
    const memory = setup();
    await memory.store.updateUser(10, { lockedUntil: at(15) });
    await memory.store.recordTotpSuccess(10, { step: 1 });
    await memory.store.resetLoginAttempts(10, T0);
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
    await memory.store.resetLoginAttempts(10, at(16));
    expect(memory.users.get(10)!.lockedUntil).toBeNull();
  });

  it("ازدحام bcrypt لا يُحتسب محاولة خاطئة ويظهر برسالة عامة", async () => {
    const memory = setup({ failedLoginCount: 2 });
    vi.mocked(verifyPassword).mockRejectedValueOnce(new PasswordHashingBusyError("busy"));
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: T0 }
      )
    ).rejects.toBeInstanceOf(PasswordHashingBusyError);
    expect(memory.users.get(10)!.failedLoginCount).toBe(2);
    vi.mocked(verifyPassword).mockRejectedValueOnce(new PasswordHashingBusyError("busy"));
    const caller = appRouter.createCaller({
      user: null,
      req: http().req as TrpcContext["req"],
      res: http().res as unknown as TrpcContext["res"],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      caller.auth.staffLogin({ email: "admin@example.org", password: PASSWORD })
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: expect.stringContaining("مشغول"),
    });
    expect(memory.users.get(10)!.failedLoginCount).toBe(2);
  });

  it("تغيير كلمة المرور يحجز المحاولة أيضًا ويرفض الحساب المقفل دون فحص", async () => {
    const memory = setup({ failedLoginCount: 4 });
    const ctx = { ...http(), userId: 10 };
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        changePassword(
          { currentPassword: `wrong-password-${index}`, newPassword: "a-brand-new-passphrase" },
          ctx,
          { store: memory.store, now: T0 }
        )
      )
    );
    expect(realHashChecks()).toBe(1);
    expect(
      results.filter(
        result =>
          result.status === "rejected" &&
          (result.reason as { code?: string }).code === "TOO_MANY_REQUESTS"
      )
    ).toHaveLength(5);
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
    expect(COOKIE_NAME).toBe("app_session_id");
  });
});
