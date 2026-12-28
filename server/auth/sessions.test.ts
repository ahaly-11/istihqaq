import { COOKIE_NAME } from "@shared/const";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { getSessionCookieOptions, isSecureRequest } from "../_core/cookies";
import { sha256Hex } from "./crypto";
import { createMemoryAuthStore } from "./memoryStore";
import {
  SESSION_TOUCH_INTERVAL_MS,
  authenticateSession,
  createSession,
  endSession,
  revokeAllUserSessions,
  sessionIdFromRequest,
  sessionIdleLimitMs,
  toSessionUser,
} from "./sessions";

const config = { applicantSessionDays: 30, staffSessionHours: 12 };
const HOUR = 60 * 60 * 1000;
const T0 = new Date("2026-10-03T08:00:00.000Z");

function res() {
  return { cookie: vi.fn(), clearCookie: vi.fn() };
}
const reqWith = (token?: string, extra: Record<string, unknown> = {}) => ({
  protocol: "https",
  headers: {
    ...(token ? { cookie: `${COOKIE_NAME}=${token}` } : {}),
    "user-agent": "Mozilla/5.0 (iPhone)",
  },
  ...extra,
});

function setup() {
  const memory = createMemoryAuthStore({
    users: [
      { id: 1, role: "applicant", name: "متقدم", phone: "+966512345678" },
      {
        id: 2,
        role: "staff",
        roles: ["system_admin", "policy_officer"],
        name: "مسؤول",
        email: "admin@example.org",
        passwordHash: "$2b$12$secret-hash",
        totpSecretEncrypted: "encrypted",
        failedLoginCount: 2,
      },
    ],
  });
  return memory;
}

async function signIn(memory: ReturnType<typeof setup>, userId: number, now = T0) {
  const response = res();
  const user = memory.users.get(userId)!;
  await createSession(
    {
      user,
      kind: user.role === "applicant" ? "applicant" : "staff",
      req: reqWith(),
      res: response,
    },
    { store: memory.store, now, config }
  );
  const [name, token, options] = response.cookie.mock.calls[0];
  return { name, token: token as string, options };
}

describe("خيارات كوكي الجلسة", () => {
  it("httpOnly وSameSite=Lax والمسار الجذر دائمًا، وSecure فقط عبر https", () => {
    expect(getSessionCookieOptions({ protocol: "https", headers: {} })).toEqual({
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    expect(getSessionCookieOptions({ protocol: "http", headers: {} })).toEqual({
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: false,
    });
    expect(isSecureRequest({ protocol: "http", secure: true, headers: {} })).toBe(true);
    expect(isSecureRequest({ protocol: "http", headers: { "x-forwarded-proto": "https" } })).toBe(
      true
    );
    expect(isSecureRequest({ protocol: "http", headers: { "x-forwarded-proto": "http" } })).toBe(
      false
    );
  });
});

describe("جلسات قاعدة البيانات", () => {
  it("تضع رمزًا عشوائيًا في الكوكي وتخزن بصمته فقط، بعمر 30 يومًا للمتقدم", async () => {
    const memory = setup();
    const { name, token, options } = await signIn(memory, 1);
    expect(name).toBe(COOKIE_NAME);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(options).toEqual({
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: true,
      maxAge: 30 * 24 * HOUR,
    });
    const stored = Array.from(memory.sessions.values());
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: sha256Hex(token),
      userId: 1,
      kind: "applicant",
      revokedAt: null,
      userAgent: "Mozilla/5.0 (iPhone)",
    });
    expect(stored[0].id).not.toBe(token);
    expect(stored[0].expiresAt.getTime() - T0.getTime()).toBe(30 * 24 * HOUR);
    expect(memory.users.get(1)!.lastSignedIn).toEqual(T0);
  });

  it("تعطي جلسة الموظف 12 ساعة فقط، وترفض نوع جلسة لا يطابق الدور", async () => {
    const memory = setup();
    const { options } = await signIn(memory, 2);
    expect(options.maxAge).toBe(12 * HOUR);
    await expect(
      createSession(
        { user: memory.users.get(2)!, kind: "applicant", req: reqWith(), res: res() },
        { store: memory.store, now: T0, config }
      )
    ).rejects.toThrow();
  });

  it("تتحقق من الجلسة وتعيد المستخدم بلا أي سر من أسرار الدخول", async () => {
    const memory = setup();
    const { token } = await signIn(memory, 2);
    const user = await authenticateSession(reqWith(token), {
      store: memory.store,
      now: new Date(T0.getTime() + HOUR),
    });
    expect(user).toMatchObject({
      id: 2,
      role: "staff",
      roles: ["policy_officer", "system_admin"],
      email: "admin@example.org",
    });
    for (const secret of [
      "passwordHash",
      "totpSecretEncrypted",
      "totpLastUsedStep",
      "failedLoginCount",
      "lockedUntil",
      "mustChangePassword",
      "totpEnabledAt",
      "disabledAt",
    ])
      expect(user).not.toHaveProperty(secret);
    expect(Object.keys(toSessionUser(memory.users.get(2)!, ["system_admin"])).sort()).toEqual([
      "createdAt",
      "email",
      "id",
      "lastSignedIn",
      "loginMethod",
      "name",
      "openId",
      "phone",
      "role",
      "roles",
      "updatedAt",
    ]);
  });

  it("ترفض الجلسة المفقودة أو المجهولة أو المنتهية أو الملغاة", async () => {
    const memory = setup();
    const { token } = await signIn(memory, 2);
    const options = { store: memory.store, now: T0 };
    await expect(authenticateSession(reqWith(), options)).rejects.toThrow(/Missing/);
    await expect(authenticateSession(reqWith("A".repeat(43)), options)).rejects.toThrow(/Unknown/);
    await expect(
      authenticateSession(reqWith(token), {
        store: memory.store,
        now: new Date(T0.getTime() + 12 * HOUR),
      })
    ).rejects.toThrow(/expired/);
    await endSession(reqWith(token), res(), options);
    await expect(authenticateSession(reqWith(token), options)).rejects.toThrow(/revoked/);
  });

  it("مهلة الخمول: تنتهي الجلسة إن لم تُستعمل 60 دقيقة للموظف و7 أيام للمتقدم، والاستعمال يمددها", async () => {
    const memory = setup();
    const staff = await signIn(memory, 2);
    const applicant = await signIn(memory, 1);
    const DAY = 24 * HOUR;
    const MINUTE = 60_000;
    expect(sessionIdleLimitMs("staff")).toBe(60 * MINUTE);
    expect(sessionIdleLimitMs("applicant")).toBe(7 * DAY);
    await expect(
      authenticateSession(reqWith(staff.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 50 * MINUTE),
      })
    ).resolves.toMatchObject({ id: 2 });
    await expect(
      authenticateSession(reqWith(staff.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 100 * MINUTE),
      })
    ).resolves.toMatchObject({ id: 2 });
    await expect(
      authenticateSession(reqWith(staff.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 161 * MINUTE),
      })
    ).rejects.toThrow(/idle/);
    await expect(
      authenticateSession(reqWith(applicant.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 6 * DAY),
      })
    ).resolves.toMatchObject({ id: 1 });
    await expect(
      authenticateSession(reqWith(applicant.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 14 * DAY),
      })
    ).rejects.toThrow(/idle/);
    await expect(
      authenticateSession(reqWith(applicant.token), {
        store: memory.store,
        now: new Date(T0.getTime() + 14 * DAY),
        idleConfig: { applicantIdleDays: 10, staffIdleMinutes: 60 },
      })
    ).resolves.toMatchObject({ id: 1 });
  });

  it("لا تقبل Authorization: Bearer ولا كوكي JWT القديم ولا رموزًا بصيغة غير صالحة", async () => {
    const memory = setup();
    const { token } = await signIn(memory, 2);
    const options = { store: memory.store, now: T0 };
    await expect(
      authenticateSession(
        { protocol: "https", headers: { authorization: `Bearer ${token}` } },
        options
      )
    ).rejects.toThrow(/Missing/);
    const legacyJwt = await new SignJWT({ openId: "x", appId: "y", name: "z" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setExpirationTime("1y")
      .sign(new TextEncoder().encode("legacy-secret-0123456789abcdefghijkl"));
    await expect(authenticateSession(reqWith(legacyJwt), options)).rejects.toThrow(/Missing/);
    expect(sessionIdFromRequest(reqWith(`${token}x`))).toBeNull();
  });

  it("تبطل جلسة المتقدم إذا رُقّي إلى موظف، وجلسة الموظف إذا أُلزم بتغيير كلمة المرور", async () => {
    const memory = setup();
    const applicant = await signIn(memory, 1);
    memory.users.get(1)!.role = "staff";
    memory.roles.set(1, ["researcher"]);
    await expect(
      authenticateSession(reqWith(applicant.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/kind/);
    const staff = await signIn(memory, 2);
    memory.users.get(2)!.mustChangePassword = 1;
    await expect(
      authenticateSession(reqWith(staff.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/Password change/);
  });

  it("تحمّل أدوار الحساب في كل طلب: المتقدم [applicant]، والموظف أدواره من user_roles، فيسري سحب الدور فورًا", async () => {
    const memory = setup();
    const applicant = await signIn(memory, 1);
    await expect(
      authenticateSession(reqWith(applicant.token), { store: memory.store, now: T0 })
    ).resolves.toMatchObject({ id: 1, role: "applicant", roles: ["applicant"] });
    const staff = await signIn(memory, 2);
    memory.roles.set(2, ["researcher"]);
    await expect(
      authenticateSession(reqWith(staff.token), { store: memory.store, now: T0 })
    ).resolves.toMatchObject({ roles: ["researcher"] });
    // موظف بلا أدوار، أو بمجموعة غير صالحة (مدقق مع غيره)، لا تُقبل جلسته ولا يُمنح أي صلاحية بالتخمين.
    memory.roles.set(2, []);
    await expect(
      authenticateSession(reqWith(staff.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/role set/);
    memory.roles.set(2, ["auditor", "researcher"]);
    await expect(
      authenticateSession(reqWith(staff.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/role set/);
  });

  it("الحساب المعطّل لا تُقبل جلساته القائمة ولا تُفتح له جلسة جديدة", async () => {
    const memory = setup();
    const staff = await signIn(memory, 2);
    const applicant = await signIn(memory, 1);
    memory.users.get(2)!.disabledAt = T0;
    memory.users.get(1)!.disabledAt = T0;
    await expect(
      authenticateSession(reqWith(staff.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/disabled/);
    await expect(
      authenticateSession(reqWith(applicant.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/disabled/);
    await expect(
      createSession(
        { user: memory.users.get(2)!, kind: "staff", req: reqWith(), res: res() },
        { store: memory.store, now: T0, config }
      )
    ).rejects.toThrow(/Disabled/);
  });

  it("تحدّث lastSeenAt مرة كل 5 دقائق على الأكثر", async () => {
    const memory = setup();
    const { token } = await signIn(memory, 1);
    const touch = vi.spyOn(memory.store, "touchSession");
    await authenticateSession(reqWith(token), {
      store: memory.store,
      now: new Date(T0.getTime() + 60_000),
    });
    expect(touch).not.toHaveBeenCalled();
    const later = new Date(T0.getTime() + SESSION_TOUCH_INTERVAL_MS);
    await authenticateSession(reqWith(token), { store: memory.store, now: later });
    expect(touch).toHaveBeenCalledWith(sha256Hex(token), later);
    await authenticateSession(reqWith(token), {
      store: memory.store,
      now: new Date(later.getTime() + 60_000),
    });
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("الخروج يبطل الجلسة في الخادم ويمسح الكوكي بالخيارات نفسها", async () => {
    const memory = setup();
    const { token } = await signIn(memory, 1);
    const response = res();
    await endSession(reqWith(token), response, { store: memory.store, now: T0 });
    expect(memory.sessions.get(sha256Hex(token))!.revokedAt).toEqual(T0);
    expect(response.clearCookie).toHaveBeenCalledWith(COOKIE_NAME, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    const anonymous = res();
    await endSession(reqWith(), anonymous, { store: memory.store, now: T0 });
    expect(anonymous.clearCookie).toHaveBeenCalledTimes(1);
  });

  it("الدخول الجديد من المتصفح نفسه يبطل جلسته السابقة، وإبطال الجلسات الأخرى يبقي الحالية", async () => {
    const memory = setup();
    const first = await signIn(memory, 1);
    const second = await signIn(memory, 1);
    const response = res();
    await createSession(
      { user: memory.users.get(1)!, kind: "applicant", req: reqWith(first.token), res: response },
      { store: memory.store, now: T0, config }
    );
    const third = response.cookie.mock.calls[0][1] as string;
    expect(memory.sessions.get(sha256Hex(first.token))!.revokedAt).toEqual(T0);
    const revoked = await revokeAllUserSessions(1, {
      store: memory.store,
      now: T0,
      exceptId: sha256Hex(third),
    });
    expect(revoked).toBe(1);
    await expect(
      authenticateSession(reqWith(second.token), { store: memory.store, now: T0 })
    ).rejects.toThrow(/revoked/);
    await expect(
      authenticateSession(reqWith(third), { store: memory.store, now: T0 })
    ).resolves.toMatchObject({ id: 1 });
  });
});
