import { randomInt } from "node:crypto";
import { generateSync } from "otplib";
import { beforeAll, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";
import { describeWithMysql, useTestDatabase } from "../test/db";

describeWithMysql("مخزن الدخول على MySQL حقيقية", () => {
  useTestDatabase();
  let store: typeof import("./store").drizzleAuthStore;
  const suffix = `${Date.now()}${randomInt(1000)}`;
  const phone = `+9665${String(randomInt(10_000_000, 99_999_999))}`;

  beforeAll(async () => {
    process.env.JWT_SECRET ??= "mysql-test-secret-0123456789abcdefghijk";
    process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    store = (await import("./store")).drizzleAuthStore;
  });

  it("ينشئ المتقدم مرة واحدة للرقم حتى مع طلبين متزامنين، ويحفظ الأوقات بلا انزياح منطقة زمنية", async () => {
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const [first, second] = await Promise.all([
      store.createApplicant({ openId: `usr_a${suffix}`, phone, name: "أ", now }),
      store.createApplicant({ openId: `usr_b${suffix}`, phone, name: "ب", now }),
    ]);
    expect(first.id).toBe(second.id);
    expect((await store.findUserByPhone(phone))!.createdAt.getTime()).toBe(now.getTime());
  });

  it("الجلسات: إدراج وبحث مع المستخدم وتحديث وإبطال وإبطال الأخرى", async () => {
    const user = (await store.findUserByPhone(phone))!;
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const expiresAt = new Date(now.getTime() + 3_600_000);
    for (const id of [
      `a${suffix}`.padEnd(64, "0"),
      `b${suffix}`.padEnd(64, "0"),
      `c${suffix}`.padEnd(64, "0"),
    ])
      await store.insertSession({
        id,
        userId: user.id,
        kind: "applicant",
        createdAt: now,
        expiresAt,
        lastSeenAt: now,
        revokedAt: null,
        userAgent: "ua",
      });
    const found = (await store.findSessionWithUser(`a${suffix}`.padEnd(64, "0")))!;
    expect(found.user.id).toBe(user.id);
    expect(found.session.expiresAt.getTime()).toBe(expiresAt.getTime());
    expect(found.session.revokedAt).toBeNull();
    await store.touchSession(found.session.id, new Date(now.getTime() + 600_000));
    expect((await store.findSessionWithUser(found.session.id))!.session.lastSeenAt.getTime()).toBe(
      now.getTime() + 600_000
    );
    await store.revokeSession(`c${suffix}`.padEnd(64, "0"), now);
    expect(
      (await store.findSessionWithUser(`c${suffix}`.padEnd(64, "0")))!.session.revokedAt!.getTime()
    ).toBe(now.getTime());
    expect(await store.revokeUserSessions(user.id, now, `a${suffix}`.padEnd(64, "0"))).toBe(1);
    expect(
      (await store.findSessionWithUser(`a${suffix}`.padEnd(64, "0")))!.session.revokedAt
    ).toBeNull();
  });

  it("تحديات الرمز: الترتيب بالنافذة الزمنية، والمرفوض لا يُحتسب ولا يبطل الأحدث، والمحاولات الذرية والاستهلاك مرة واحدة", async () => {
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const device = "d".repeat(64);
    const other = "e".repeat(64);
    await store.insertOtpChallenge({
      phone,
      codeHash: "a".repeat(64),
      expiresAt: new Date(now.getTime() + 300_000),
      attempts: 0,
      consumedAt: null,
      createdAt: new Date(now.getTime() - 20 * 60_000),
      requesterHash: device,
    });
    const second = await store.insertOtpChallenge({
      phone,
      codeHash: "b".repeat(64),
      expiresAt: new Date(now.getTime() + 300_000),
      attempts: 0,
      consumedAt: null,
      createdAt: now,
      requesterHash: device,
    });
    const refused = await store.insertOtpChallenge({
      phone,
      codeHash: "c".repeat(64),
      expiresAt: new Date(now.getTime() + 300_000),
      attempts: 0,
      consumedAt: null,
      createdAt: now,
      requesterHash: other,
    });
    expect(
      await store.rankOtpChallenge(phone, refused, new Date(now.getTime() - 24 * 3_600_000), device)
    ).toBe(2);
    expect(
      await store.rankOtpChallenge(phone, refused, new Date(now.getTime() - 24 * 3_600_000), other)
    ).toBe(1);
    expect(refused).toBeGreaterThan(second);
    expect(await store.rankOtpChallenge(phone, second, new Date(now.getTime() - 15 * 60_000))).toBe(
      1
    );
    expect(
      await store.rankOtpChallenge(phone, second, new Date(now.getTime() - 24 * 3_600_000))
    ).toBe(2);
    expect(
      await store.rankOtpChallenge(phone, refused, new Date(now.getTime() - 24 * 3_600_000))
    ).toBe(3);
    await store.refuseOtpChallenge(refused, now);
    expect(
      await store.rankOtpChallenge(phone, refused, new Date(now.getTime() - 24 * 3_600_000))
    ).toBe(2);
    expect(
      await store.otpGlobalLimitExceeded(
        second,
        new Date(now.getTime() - 24 * 3_600_000),
        1_000_000
      )
    ).toBe(false);
    expect(
      await store.otpGlobalLimitExceeded(second, new Date(now.getTime() - 24 * 3_600_000), 0)
    ).toBe(true);
    const latest = (await store.latestOtpChallenge(phone, device))!;
    expect(latest.codeHash).toBe("b".repeat(64));
    expect(await store.latestOtpChallenge(phone, other)).toBeUndefined();
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => store.registerOtpAttempt(latest.id, 5))
    );
    expect(attempts.filter(Boolean)).toHaveLength(5);
    expect(await store.hasConsumedOtpChallenge(phone, device)).toBe(false);
    expect(
      await Promise.all([
        store.consumeOtpChallenge(latest.id, now),
        store.consumeOtpChallenge(latest.id, now),
      ])
    ).toEqual(expect.arrayContaining([true, false]));
    expect(await store.hasConsumedOtpChallenge(phone, device)).toBe(true);
    expect(await store.hasConsumedOtpChallenge(phone, other)).toBe(false);
  });

  it("الموظف: البحث بالبريد دون حساسية الأحرف، والعداد الذري، والقفل، وخطوة TOTP المشروطة", async () => {
    const email = `staff${suffix}@example.org`;
    const id = await store.insertUser({
      openId: `usr_s${suffix}`,
      name: "موظف",
      email,
      role: "staff",
      loginMethod: "password",
      passwordHash: "x",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    });
    expect((await store.findStaffByEmail(email.toUpperCase())).map(user => user.id)).toEqual([id]);
    expect(await store.findStaffByEmail(`nobody${suffix}@example.org`)).toEqual([]);
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const reserved = await Promise.all(
      Array.from({ length: 50 }, () => store.reserveLoginAttempt(id, now, 5))
    );
    expect(reserved.filter(Boolean)).toHaveLength(5);
    expect((await store.findUserById(id))!.failedLoginCount).toBe(5);
    await store.refundLoginAttempt(id, now);
    expect((await store.findUserById(id))!.failedLoginCount).toBe(4);
    expect(await store.reserveLoginAttempt(id, now, 5)).toBe(true);
    const lockedUntil = new Date(now.getTime() + 900_000);
    await store.lockIfThresholdReached(id, 5, lockedUntil);
    expect(await store.findUserById(id)).toMatchObject({ failedLoginCount: 0, lockedUntil });
    expect(await store.reserveLoginAttempt(id, now, 5)).toBe(false);
    await store.refundLoginAttempt(id, now);
    await store.resetLoginAttempts(id, now);
    expect(
      await store.recordTotpSuccess(id, { step: 100, enroll: { secretEncrypted: "enc", at: now } })
    ).toBe(true);
    expect(
      await store.recordTotpSuccess(id, {
        step: 101,
        enroll: { secretEncrypted: "other", at: now },
      })
    ).toBe(false);
    expect(await store.recordTotpSuccess(id, { step: 100 })).toBe(false);
    expect(await store.recordTotpSuccess(id, { step: 101 })).toBe(true);
    // لا شيء مما سبق يزيل القفل النشط.
    expect(await store.findUserById(id)).toMatchObject({
      totpSecretEncrypted: "enc",
      totpLastUsedStep: 101,
      lockedUntil,
      totpEnabledAt: now,
      failedLoginCount: 0,
    });
    const afterLock = new Date(lockedUntil.getTime() + 1000);
    expect(await store.reserveLoginAttempt(id, afterLock, 5)).toBe(true);
    await store.resetLoginAttempts(id, afterLock);
    expect(await store.findUserById(id)).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
  });

  it("أدوار الموظف في user_roles: استبدال يبقي تاريخ منح المستمر، وحذف الحساب يحذف أدواره، ومدير النظام النشط يُعد", async () => {
    const { countActiveSystemAdmins, getDb } = await import("../db");
    const db = (await getDb())!;
    const email = `roles${suffix}@example.org`;
    const id = await store.insertUser({
      openId: `usr_r${suffix}`,
      name: "موظف أدوار",
      email,
      role: "staff",
      loginMethod: "password",
      passwordHash: "x",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    });
    const before = await countActiveSystemAdmins(db);
    const t1 = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    await store.replaceUserRoles(id, ["system_admin", "researcher"], null, t1);
    expect(await store.listUserRoles(id)).toEqual(["researcher", "system_admin"]);
    expect(await countActiveSystemAdmins(db)).toBe(before + 1);
    await store.replaceUserRoles(id, ["researcher", "committee_member"], null, new Date());
    expect(await store.listUserRoles(id)).toEqual(["researcher", "committee_member"]);
    expect(await countActiveSystemAdmins(db)).toBe(before);
    const { userRoles, users } = await import("../../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const kept = await db.select().from(userRoles).where(eq(userRoles.userId, id));
    expect(kept.find(row => row.role === "researcher")!.grantedAt.getTime()).toBe(t1.getTime());
    await store.replaceUserRoles(id, ["system_admin"], null, new Date());
    await store.updateUser(id, { disabledAt: new Date() });
    expect(await countActiveSystemAdmins(db)).toBe(before);
    await db.delete(users).where(eq(users.id, id));
    expect(await db.select().from(userRoles).where(eq(userRoles.userId, id))).toEqual([]);
  });

  it("25 طلب رمز متزامنًا للرقم نفسه ترسل 3 رسائل فقط على MySQL", async () => {
    const { requestOtp } = await import("./otp");
    const racePhone = `+9665${String(randomInt(10_000_000, 99_999_999))}`;
    const sent: string[] = [];
    const sms = {
      name: "console" as const,
      send: async (to: string) => {
        sent.push(to);
      },
    };
    const browser = () => ({
      req: { protocol: "https", headers: {} },
      res: { cookie: () => undefined, clearCookie: () => undefined },
    });
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () =>
        requestOtp({ phone: racePhone }, browser() as never, { sms })
      )
    );
    expect(sent).toHaveLength(3);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(3);
  });

  it("50 تخمينًا متوازيًا خاطئًا لـ TOTP على MySQL: 5 تُفحص فقط ثم يُقفل الحساب", async () => {
    const { provisionStaffUser } = await import("./staffAccounts");
    const { staffLogin, staffVerifyTotp, STAFF_TOTP_FAILURE } = await import("./staff");
    const email = `race${suffix}@example.org`;
    const created = await provisionStaffUser({ email, name: "موظف", roles: ["researcher"] });
    const step1 = await staffLogin({ email, password: created.temporaryPassword });
    if (step1.next !== "enroll_totp") throw new Error("expected enrollment");
    const valid = generateSync({ secret: step1.manualSecret.replace(/\s/g, "") });
    const wrong = valid === "000000" ? "111111" : "000000";
    const http = () => ({
      req: { protocol: "https", headers: {} },
      res: { cookie: vi.fn(), clearCookie: vi.fn() },
    });
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        staffVerifyTotp({ pendingToken: step1.pendingToken, code: wrong }, http())
      )
    );
    expect(
      results.filter(
        result =>
          result.status === "rejected" && (result.reason as Error).message === STAFF_TOTP_FAILURE
      )
    ).toHaveLength(5);
    expect((await store.findUserById(created.userId))!.lockedUntil).toBeInstanceOf(Date);
    await expect(
      staffVerifyTotp({ pendingToken: step1.pendingToken, code: valid }, http())
    ).rejects.toBeTruthy();
  });

  it("المسار الكامل عبر الخدمات: تجهيز موظف ثم كلمة المرور وTOTP وتغيير كلمة المرور ثم جلسة صالحة", async () => {
    const { provisionStaffUser } = await import("./staffAccounts");
    const { staffLogin, staffVerifyTotp, completeRequiredPasswordChange } = await import("./staff");
    const { authenticateSession } = await import("./sessions");
    const email = `admin${suffix}@example.org`;
    const created = await provisionStaffUser({
      email,
      name: "مسؤول",
      roles: ["system_admin", "policy_officer"],
    });
    const step1 = await staffLogin({ email, password: created.temporaryPassword });
    if (step1.next !== "enroll_totp") throw new Error("expected enrollment");
    const http = {
      req: { protocol: "https", headers: {} },
      res: { cookie: vi.fn(), clearCookie: vi.fn() },
    };
    const step2 = await staffVerifyTotp(
      {
        pendingToken: step1.pendingToken,
        code: generateSync({ secret: step1.manualSecret.replace(/\s/g, "") }),
      },
      http
    );
    if (step2.next !== "change_password") throw new Error("expected password change");
    await completeRequiredPasswordChange(
      { pendingToken: step2.pendingToken, newPassword: "a-brand-new-passphrase" },
      http
    );
    const token = http.res.cookie.mock.calls[0][1] as string;
    await expect(
      authenticateSession({ headers: { cookie: `${COOKIE_NAME}=${token}` } })
    ).resolves.toMatchObject({
      id: created.userId,
      role: "staff",
      roles: ["policy_officer", "system_admin"],
    });
  });
});
