import { COOKIE_NAME } from "@shared/const";
import { randomBytes } from "node:crypto";
import { generateSecret, generateSync } from "otplib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret } from "./crypto";
import { createMemoryAuthStore } from "./memoryStore";
import { hashPassword, verifyPassword } from "./password";
import { authenticateSession } from "./sessions";
import {
  STAFF_LOGIN_FAILURE,
  STAFF_STEP_EXPIRED,
  STAFF_TOTP_FAILURE,
  changePassword,
  completeRequiredPasswordChange,
  staffLogin,
  staffVerifyTotp,
} from "./staff";

// bcrypt (كلفة 12) بطيء تحت حمل تشغيل الاختبارات المتوازي؛ مهلة أطول لهذا الملف.
vi.setConfig({ testTimeout: 30_000 });

const KEY = randomBytes(32);
const PASSWORD = "correct-horse-battery";
const T0 = new Date("2026-10-03T08:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);
const codeAt = (secret: string, date: Date) =>
  generateSync({ secret, epoch: Math.floor(date.getTime() / 1000) });
const http = (cookie?: string) => ({
  req: { protocol: "https", headers: cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {} },
  res: { cookie: vi.fn(), clearCookie: vi.fn() },
});
const savedEnv = { ...process.env };
let passwordHash = "";

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});
beforeEach(() => {
  process.env.JWT_SECRET = "staff-test-secret-0123456789abcdefghijk";
  process.env.DATA_ENCRYPTION_KEY = KEY.toString("base64");
});
afterAll(() => {
  process.env.JWT_SECRET = savedEnv.JWT_SECRET;
  process.env.DATA_ENCRYPTION_KEY = savedEnv.DATA_ENCRYPTION_KEY;
  if (savedEnv.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
  if (savedEnv.DATA_ENCRYPTION_KEY === undefined) delete process.env.DATA_ENCRYPTION_KEY;
});

const TOTP_SECRET = generateSecret({ length: 20 });
function setup(overrides: Record<string, unknown> = {}) {
  return createMemoryAuthStore({
    users: [
      {
        id: 10,
        role: "staff",
        roles: ["system_admin", "policy_officer", "approval_authority", "committee_chair"],
        name: "مسؤول",
        email: "admin@example.org",
        passwordHash,
        totpSecretEncrypted: encryptSecret(TOTP_SECRET, KEY, "totp:10"),
        totpEnabledAt: T0,
        ...overrides,
      },
      {
        id: 11,
        role: "staff",
        roles: ["researcher"],
        name: "باحث جديد",
        email: "new@example.org",
        passwordHash,
      },
      { id: 12, role: "applicant", name: "متقدم", email: "applicant@example.org", passwordHash },
    ],
  });
}

describe("دخول الموظف: البريد وكلمة المرور", () => {
  it("يعطي رسالة عامة واحدة للبريد المجهول وكلمة المرور الخاطئة وحساب المتقدم", async () => {
    const memory = setup();
    for (const input of [
      { email: "nobody@example.org", password: PASSWORD },
      { email: "admin@example.org", password: "wrong-password-1" },
      { email: "applicant@example.org", password: PASSWORD },
    ]) {
      await expect(staffLogin(input, { store: memory.store, now: T0 })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: STAFF_LOGIN_FAILURE,
      });
    }
  });

  it("لا يفتح جلسة بكلمة المرور وحدها، ويطلب TOTP للحساب المسجل", async () => {
    const memory = setup();
    const result = await staffLogin(
      { email: "  ADMIN@example.org ", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    expect(result.next).toBe("totp");
    expect(result.pendingToken.split(".")).toHaveLength(3);
    expect(memory.sessions.size).toBe(0);
  });

  it("يقفل الحساب 15 دقيقة بعد 5 إخفاقات حتى مع كلمة المرور الصحيحة، ثم يسمح", async () => {
    const memory = setup();
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(
        staffLogin(
          { email: "admin@example.org", password: `wrong-password-${attempt}` },
          { store: memory.store, now: at(attempt) }
        )
      ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(4 + 15));
    expect(memory.users.get(10)!.failedLoginCount).toBe(0);
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: at(10) }
      )
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
    expect(memory.users.get(10)!.failedLoginCount).toBe(0);
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: at(20) }
      )
    ).resolves.toMatchObject({ next: "totp" });
  });

  it("يرفض الحساب المعطّل والموظف بلا أدوار صالحة بالرسالة العامة نفسها، ولا يحتسب عليهما محاولة", async () => {
    const memory = setup({ disabledAt: T0 });
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: STAFF_LOGIN_FAILURE });
    expect(memory.users.get(10)!.failedLoginCount).toBe(0);
    memory.roles.set(11, []);
    await expect(
      staffLogin({ email: "new@example.org", password: PASSWORD }, { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
    memory.roles.set(11, ["auditor", "researcher"]);
    await expect(
      staffLogin({ email: "new@example.org", password: PASSWORD }, { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
  });

  it("تعطيل الحساب أو سحب أدواره بعد خطوة كلمة المرور يبطل خطوة TOTP المعلقة", async () => {
    const memory = setup();
    const first = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    memory.users.get(10)!.disabledAt = T0;
    await expect(
      staffVerifyTotp({ pendingToken: first.pendingToken, code: codeAt(TOTP_SECRET, T0) }, http(), {
        store: memory.store,
        now: T0,
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    memory.users.get(10)!.disabledAt = null;
    const second = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    memory.roles.set(10, []);
    await expect(
      staffVerifyTotp(
        { pendingToken: second.pendingToken, code: codeAt(TOTP_SECRET, T0) },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض بريدًا مشتركًا بين حسابي موظفين بدل اختيار أحدهما", async () => {
    const memory = setup();
    memory.addUser({
      id: 13,
      role: "staff",
      roles: ["system_admin"],
      email: "admin@example.org",
      passwordHash,
    });
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
  });
});

describe("دخول الموظف: التحقق الثنائي", () => {
  it("يفتح جلسة موظف بعد رمز TOTP صحيح ويصفر عداد الإخفاق", async () => {
    const memory = setup({ failedLoginCount: 3 });
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    expect(memory.users.get(10)!.failedLoginCount).toBe(3);
    const ctx = http();
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(TOTP_SECRET, at(1)) }, ctx, {
        store: memory.store,
        now: at(1),
      })
    ).resolves.toEqual({ next: "done" });
    expect(memory.users.get(10)!.failedLoginCount).toBe(0);
    const [, token, options] = ctx.res.cookie.mock.calls[0];
    expect(options).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      maxAge: 12 * 60 * MIN,
    });
    await expect(
      authenticateSession(
        { headers: { cookie: `${COOKIE_NAME}=${token}` } },
        { store: memory.store, now: at(2) }
      )
    ).resolves.toMatchObject({
      id: 10,
      role: "staff",
      roles: ["committee_chair", "approval_authority", "policy_officer", "system_admin"],
    });
  });

  it("لا يعيد استخدام الرمز المؤقت ولا رمز TOTP نفسه لفتح جلسة ثانية", async () => {
    const memory = setup();
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    const code = codeAt(TOTP_SECRET, T0);
    await staffVerifyTotp({ pendingToken, code }, http(), { store: memory.store, now: T0 });
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(TOTP_SECRET, at(1)) }, http(), {
        store: memory.store,
        now: at(1),
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    const second = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    await expect(
      staffVerifyTotp({ pendingToken: second.pendingToken, code }, http(), {
        store: memory.store,
        now: T0,
      })
    ).rejects.toMatchObject({ message: STAFF_TOTP_FAILURE });
    expect(memory.sessions.size).toBe(1);
  });

  it("يحتسب رموز TOTP الخاطئة ضمن القفل، فلا تخمين بلا حد", async () => {
    const memory = setup();
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    const valid = codeAt(TOTP_SECRET, T0);
    const wrong = valid === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(
        staffVerifyTotp({ pendingToken, code: wrong }, http(), { store: memory.store, now: T0 })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(memory.users.get(10)!.lockedUntil).toEqual(at(15));
    await expect(
      staffVerifyTotp({ pendingToken, code: valid }, http(), { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض رمزًا مؤقتًا منتهيًا أو مزورًا أو بعد تغيير كلمة المرور", async () => {
    const memory = setup();
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(TOTP_SECRET, at(6)) }, http(), {
        store: memory.store,
        now: at(6),
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    await expect(
      staffVerifyTotp({ pendingToken: `${pendingToken}x`, code: codeAt(TOTP_SECRET, T0) }, http(), {
        store: memory.store,
        now: T0,
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    memory.users.get(10)!.passwordHash = await hashPassword("another-password-1");
    await expect(
      staffVerifyTotp({ pendingToken, code: codeAt(TOTP_SECRET, T0) }, http(), {
        store: memory.store,
        now: T0,
      })
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
  });

  it("أول دخول: يعرض QR والمفتاح اليدوي، ولا يفعّل TOTP إلا بعد رمز صحيح", async () => {
    const memory = setup();
    const result = await staffLogin(
      { email: "new@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    if (result.next !== "enroll_totp") throw new Error("expected enrollment");
    expect(result.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(result.otpauthUrl).toContain("new%40example.org");
    const secret = result.manualSecret.replace(/\s/g, "");
    expect(result.otpauthUrl).toContain(`secret=${secret}`);
    expect(memory.users.get(11)!.totpSecretEncrypted).toBeNull();
    await expect(
      staffVerifyTotp(
        {
          pendingToken: result.pendingToken,
          code: "000000" === codeAt(secret, T0) ? "111111" : "000000",
        },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_TOTP_FAILURE });
    expect(memory.users.get(11)!.totpEnabledAt).toBeNull();
    await expect(
      staffVerifyTotp({ pendingToken: result.pendingToken, code: codeAt(secret, T0) }, http(), {
        store: memory.store,
        now: T0,
      })
    ).resolves.toEqual({ next: "done" });
    const enrolled = memory.users.get(11)!;
    expect(enrolled.totpEnabledAt).toEqual(T0);
    expect(enrolled.totpSecretEncrypted).not.toContain(secret);
    expect(decryptSecret(enrolled.totpSecretEncrypted!, KEY, "totp:11")).toBe(secret);
    await expect(
      staffLogin(
        { email: "new@example.org", password: PASSWORD },
        { store: memory.store, now: at(1) }
      )
    ).resolves.toMatchObject({ next: "totp" });
  });

  it("يرفض دخول الموظف إذا لم يُضبط مفتاح التشفير بدل تخزين السر بلا تشفير", async () => {
    const memory = setup();
    delete process.env.DATA_ENCRYPTION_KEY;
    await expect(
      staffLogin({ email: "new@example.org", password: PASSWORD }, { store: memory.store, now: T0 })
    ).rejects.toThrow(/DATA_ENCRYPTION_KEY/);
    expect(memory.users.get(11)!.totpSecretEncrypted).toBeNull();
  });
});

describe("تغيير كلمة المرور", () => {
  it("يلزم صاحب كلمة المرور المؤقتة بتغييرها قبل فتح أي جلسة", async () => {
    const memory = setup({ mustChangePassword: 1 });
    const { pendingToken } = await staffLogin(
      { email: "admin@example.org", password: PASSWORD },
      { store: memory.store, now: T0 }
    );
    const step = await staffVerifyTotp({ pendingToken, code: codeAt(TOTP_SECRET, T0) }, http(), {
      store: memory.store,
      now: T0,
    });
    if (step.next !== "change_password") throw new Error("expected password change");
    expect(memory.sessions.size).toBe(0);
    await expect(
      completeRequiredPasswordChange(
        { pendingToken: step.pendingToken, newPassword: "short" },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("12") });
    await expect(
      completeRequiredPasswordChange(
        { pendingToken: step.pendingToken, newPassword: PASSWORD },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      completeRequiredPasswordChange(
        { pendingToken, newPassword: "a-brand-new-passphrase" },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    const ctx = http();
    await expect(
      completeRequiredPasswordChange(
        { pendingToken: step.pendingToken, newPassword: "a-brand-new-passphrase" },
        ctx,
        { store: memory.store, now: T0 }
      )
    ).resolves.toEqual({ success: true });
    const user = memory.users.get(10)!;
    expect(user.mustChangePassword).toBe(0);
    await expect(verifyPassword("a-brand-new-passphrase", user.passwordHash)).resolves.toBe(true);
    expect(ctx.res.cookie).toHaveBeenCalledTimes(1);
    await expect(
      completeRequiredPasswordChange(
        { pendingToken: step.pendingToken, newPassword: "yet-another-passphrase" },
        http(),
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_STEP_EXPIRED });
    await expect(
      staffLogin(
        { email: "admin@example.org", password: PASSWORD },
        { store: memory.store, now: at(1) }
      )
    ).rejects.toMatchObject({ message: STAFF_LOGIN_FAILURE });
  });

  it("يتطلب كلمة المرور الحالية ويبطل الجلسات الأخرى ويبقي الحالية", async () => {
    const memory = setup();
    const sessionToken = "S".repeat(43);
    const { sha256Hex } = await import("./crypto");
    await memory.store.insertSession({
      id: sha256Hex(sessionToken),
      userId: 10,
      kind: "staff",
      createdAt: T0,
      expiresAt: at(600),
      lastSeenAt: T0,
    });
    await memory.store.insertSession({
      id: sha256Hex("O".repeat(43)),
      userId: 10,
      kind: "staff",
      createdAt: T0,
      expiresAt: at(600),
      lastSeenAt: T0,
    });
    const ctx = { ...http(sessionToken), userId: 10 };
    await expect(
      changePassword(
        { currentPassword: "wrong-password-1", newPassword: "a-brand-new-passphrase" },
        ctx,
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(memory.users.get(10)!.failedLoginCount).toBe(1);
    await expect(
      changePassword({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase" }, ctx, {
        store: memory.store,
        now: T0,
      })
    ).resolves.toEqual({ success: true, revokedOtherSessions: 1 });
    expect(memory.sessions.get(sha256Hex(sessionToken))!.revokedAt).toBeNull();
    await expect(
      changePassword(
        { currentPassword: PASSWORD, newPassword: "x".repeat(12) },
        { ...http(), userId: 12 },
        { store: memory.store, now: T0 }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
