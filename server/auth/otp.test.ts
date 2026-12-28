import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";
import { createMemoryAuthStore } from "./memoryStore";
import {
  OTP_DEVICE_COOKIE,
  OTP_GLOBAL_LIMIT_MESSAGE,
  OTP_VERIFY_FAILURE,
  hashOtpCode,
  otpDailyGlobalLimit,
  requestOtp,
  verifyOtp,
} from "./otp";
import { INVALID_PHONE_MESSAGE } from "./phone";
import { authenticateSession } from "./sessions";
import { SMS_FAILURE_MESSAGE, SmsDeliveryError, type SmsSender } from "./sms";
import { REFUSED_OTP_CODE_HASH } from "./store";
import { sha256Hex } from "./crypto";

const SECRET = "otp-test-secret-0123456789abcdefghijklmn";
const T0 = new Date("2026-10-03T08:00:00.000Z");
const MIN = 60_000;
const PHONE = "+966512345678";

function smsSpy() {
  const sent: Array<{ to: string; message: string }> = [];
  const sender: SmsSender = {
    name: "console",
    send: async (to, message) => {
      sent.push({ to, message });
    },
  };
  return { sender, sent, lastCode: () => sent.at(-1)?.message.match(/\d{6}/)?.[0] ?? "" };
}
/** متصفح واحد بكوكي otp_device ثابت: يطلب الرمز ويتحقق منه. */
const DEVICE = "d".repeat(43);
const http = (device: string | null = DEVICE) => ({
  req: { protocol: "https", headers: device ? { cookie: `${OTP_DEVICE_COOKIE}=${device}` } : {} },
  res: { cookie: vi.fn(), clearCookie: vi.fn() },
});
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

function setup() {
  const memory = createMemoryAuthStore({
    users: [
      { id: 1, role: "applicant", name: "متقدم قديم", phone: "+966500000001" },
      {
        id: 2,
        role: "staff",
        roles: ["system_admin"],
        name: "مسؤول",
        phone: "+966500000002",
        email: "admin@example.org",
      },
    ],
  });
  return { memory, sms: smsSpy() };
}

describe("طلب رمز التحقق للجوال", () => {
  const original = process.env.JWT_SECRET;
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });

  it("يرسل رمزًا من 6 أرقام ويخزن HMAC له لا الرمز نفسه، بصلاحية 5 دقائق", async () => {
    const { memory, sms } = setup();
    const result = await requestOtp({ phone: "0512345678" }, http(), {
      store: memory.store,
      sms: sms.sender,
      now: T0,
    });
    expect(result).toEqual({
      sent: true,
      phone: PHONE,
      expiresInSeconds: 300,
      resendAfterSeconds: 60,
    });
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0].to).toBe(PHONE);
    const code = sms.lastCode();
    expect(code).toMatch(/^\d{6}$/);
    const challenge = memory.challenges[0];
    expect(challenge.codeHash).toBe(hashOtpCode(PHONE, code, SECRET));
    expect(challenge.codeHash).not.toContain(code);
    expect(challenge.expiresAt.getTime() - T0.getTime()).toBe(5 * MIN);
    expect(challenge).toMatchObject({ phone: PHONE, attempts: 0, consumedAt: null, createdAt: T0 });
  });

  it("يرفض الرقم غير السعودي برسالة عربية دون إنشاء تحدٍّ", async () => {
    const { memory, sms } = setup();
    await expect(
      requestOtp({ phone: "+971512345678" }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: T0,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: INVALID_PHONE_MESSAGE });
    expect(memory.challenges).toHaveLength(0);
    expect(sms.sent).toHaveLength(0);
  });

  it("يعيد الاستجابة نفسها لرقم جديد ورقم متقدم موجود ورقم موظف (لا كشف للحسابات)", async () => {
    const { memory, sms } = setup();
    const responses = [];
    for (const phone of ["0512345678", "0500000001", "0500000002"])
      responses.push(
        await requestOtp({ phone }, http(), { store: memory.store, sms: sms.sender, now: T0 })
      );
    expect(responses.map(({ phone: _phone, ...rest }) => rest)).toEqual(
      [responses[0], responses[0], responses[0]].map(({ phone: _phone, ...rest }) => rest)
    );
    expect(sms.sent).toHaveLength(3);
    const lookups = vi.spyOn(memory.store, "findUserByPhone");
    await requestOtp({ phone: "0512345679" }, http(), {
      store: memory.store,
      sms: sms.sender,
      now: T0,
    });
    expect(lookups).not.toHaveBeenCalled();
  });

  it("يسمح بـ 3 مرات كل 15 دقيقة و10 مرات كل 24 ساعة لكل رقم", async () => {
    const { memory, sms } = setup();
    const send = (minutes: number) =>
      requestOtp({ phone: PHONE }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(minutes),
      });
    await send(0);
    await send(1);
    await send(2);
    await expect(send(3)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: expect.stringContaining("15 دقيقة"),
    });
    await expect(
      requestOtp({ phone: "0512345670" }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(3),
      })
    ).resolves.toMatchObject({ sent: true });
    for (const minutes of [16, 17, 18, 32, 33, 34, 48]) await send(minutes);
    expect(
      memory.challenges.filter(
        challenge => challenge.phone === PHONE && challenge.codeHash !== REFUSED_OTP_CODE_HASH
      )
    ).toHaveLength(10);
    expect(sms.sent.filter(message => message.to === PHONE)).toHaveLength(10);
    await expect(send(64)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: expect.stringContaining("اليومي"),
    });
    await expect(send(24 * 60 + 1)).resolves.toMatchObject({ sent: true });
  });

  it("25 طلبًا متزامنًا للرقم نفسه لا ترسل أكثر من 3 رسائل (الإدراج ثم الترتيب ذري)", async () => {
    const { memory, sms } = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () =>
        requestOtp({ phone: PHONE }, http(), { store: memory.store, sms: sms.sender, now: T0 })
      )
    );
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(3);
    expect(sms.sent).toHaveLength(3);
    const refused = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    expect(refused).toHaveLength(22);
    for (const result of refused)
      expect(result.reason).toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(
      memory.challenges.filter(challenge => challenge.codeHash === REFUSED_OTP_CODE_HASH)
    ).toHaveLength(22);
  });

  it("الطلب المرفوض لتجاوز الحد لا يبطل آخر رمز صالح أُرسل", async () => {
    const { memory, sms } = setup();
    for (const minutes of [0, 1, 2])
      await requestOtp({ phone: PHONE }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(minutes),
      });
    const lastValid = sms.lastCode();
    await expect(
      requestOtp({ phone: PHONE }, http(), { store: memory.store, sms: sms.sender, now: at(3) })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(sms.sent).toHaveLength(3);
    await expect(
      verifyOtp({ phone: PHONE, code: lastValid }, http(), { store: memory.store, now: at(4) })
    ).resolves.toMatchObject({ success: true });
  });

  it("يوقف الإرسال عند السقف اليومي للمنصة ويسجل خطأ، حتى مع الطلبات المتزامنة", async () => {
    const { memory, sms } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = { OTP_DAILY_GLOBAL_LIMIT: "3" };
    const phones = Array.from({ length: 8 }, (_, index) => `+96656000000${index}`);
    const results = await Promise.allSettled(
      phones.map(phone =>
        requestOtp({ phone }, http(), { store: memory.store, sms: sms.sender, now: T0, env })
      )
    );
    expect(sms.sent).toHaveLength(3);
    const refused = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    expect(refused).toHaveLength(5);
    for (const result of refused)
      expect(result.reason).toMatchObject({
        code: "TOO_MANY_REQUESTS",
        message: OTP_GLOBAL_LIMIT_MESSAGE,
      });
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("Global daily OTP limit"));
    await expect(
      requestOtp({ phone: "+966570000000" }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(24 * 60 + 1),
        env,
      })
    ).resolves.toMatchObject({ sent: true });
    expect(otpDailyGlobalLimit({})).toBe(2000);
    expect(otpDailyGlobalLimit({ OTP_DAILY_GLOBAL_LIMIT: "abc" })).toBe(2000);
    errors.mockRestore();
  });

  it("يفشل مغلقًا برسالة عامة إذا تعذر الإرسال ولا يكشف الرمز", async () => {
    const { memory } = setup();
    const failing: SmsSender = {
      name: "webhook",
      send: async () => {
        throw new SmsDeliveryError("status 500");
      },
    };
    const error = await requestOtp({ phone: PHONE }, http(), {
      store: memory.store,
      sms: failing,
      now: T0,
    }).catch(caught => caught);
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: SMS_FAILURE_MESSAGE });
    expect(String(error.message)).not.toMatch(/\d{6}/);
  });
});

describe("التحقق من رمز الجوال", () => {
  const original = process.env.JWT_SECRET;
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });

  async function issue(
    memory: ReturnType<typeof setup>["memory"],
    sms: ReturnType<typeof smsSpy>,
    phone = PHONE,
    now = T0
  ) {
    await requestOtp({ phone }, http(), { store: memory.store, sms: sms.sender, now });
    return sms.lastCode();
  }

  it("ينشئ متقدمًا جديدًا ويفتح جلسة متقدم ويستهلك التحدي", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms);
    const ctx = http();
    await expect(
      verifyOtp(
        {
          phone: "05 1234 5678",
          code: code.replace(/\d/g, d => String.fromCharCode(0x0660 + Number(d))),
          name: "  سارة  ",
        },
        ctx,
        { store: memory.store, now: at(1) }
      )
    ).resolves.toEqual({ success: true, isNewUser: true });
    const created = Array.from(memory.users.values()).find(user => user.phone === PHONE)!;
    expect(created).toMatchObject({ role: "applicant", name: "سارة", loginMethod: "phone_otp" });
    expect(created.openId).toMatch(/^usr_[A-Za-z0-9_-]{21}$/);
    expect(memory.challenges[0].consumedAt).toEqual(at(1));
    const [, token, options] = ctx.res.cookie.mock.calls[0];
    expect(options).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 30 * 24 * 60 * MIN });
    await expect(
      authenticateSession(
        { headers: { cookie: `${COOKIE_NAME}=${token}` } },
        { store: memory.store, now: at(2) }
      )
    ).resolves.toMatchObject({ id: created.id, role: "applicant" });
  });

  it("يعيد استخدام حساب المتقدم الموجود ولا يغير اسمه", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms, "+966500000001");
    await expect(
      verifyOtp({ phone: "0500000001", code, name: "اسم آخر" }, http(), {
        store: memory.store,
        now: at(1),
      })
    ).resolves.toEqual({ success: true, isNewUser: false });
    expect(memory.users.get(1)!.name).toBe("متقدم قديم");
    expect(memory.users.size).toBe(2);
  });

  it("لا يقبل الرمز مرتين", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms);
    await verifyOtp({ phone: PHONE, code }, http(), { store: memory.store, now: at(1) });
    await expect(
      verifyOtp({ phone: PHONE, code }, http(), { store: memory.store, now: at(1) })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: OTP_VERIFY_FAILURE });
  });

  it("يرفض الرمز بعد 5 دقائق", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms);
    await expect(
      verifyOtp({ phone: PHONE, code }, http(), { store: memory.store, now: at(5) })
    ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
  });

  it("يميت التحدي بعد 5 محاولات خاطئة حتى مع الرمز الصحيح بعدها", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(
        verifyOtp({ phone: PHONE, code: wrong }, http(), { store: memory.store, now: at(1) })
      ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    expect(memory.challenges[0].attempts).toBe(5);
    const ctx = http();
    await expect(
      verifyOtp({ phone: PHONE, code }, ctx, { store: memory.store, now: at(1) })
    ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });

  it("إصدار رمز جديد يبطل الرمز السابق", async () => {
    const { memory, sms } = setup();
    const first = await issue(memory, sms);
    const second = await issue(memory, sms, PHONE, at(1));
    if (first !== second)
      await expect(
        verifyOtp({ phone: PHONE, code: first }, http(), { store: memory.store, now: at(2) })
      ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    await expect(
      verifyOtp({ phone: PHONE, code: second }, http(), { store: memory.store, now: at(2) })
    ).resolves.toMatchObject({ success: true });
  });

  it("يرفض دخول حساب موظف عبر رمز الجوال بالرسالة العامة نفسها", async () => {
    const { memory, sms } = setup();
    const code = await issue(memory, sms, "+966500000002");
    const ctx = http();
    await expect(
      verifyOtp({ phone: "0500000002", code }, ctx, { store: memory.store, now: at(1) })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: OTP_VERIFY_FAILURE });
    expect(ctx.res.cookie).not.toHaveBeenCalled();
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض دخول متقدم معطّل الحساب بالرسالة العامة ولا يفتح له جلسة", async () => {
    const { memory, sms } = setup();
    memory.users.get(1)!.disabledAt = T0;
    const code = await issue(memory, sms, "+966500000001");
    const ctx = http();
    await expect(
      verifyOtp({ phone: "0500000001", code }, ctx, { store: memory.store, now: at(1) })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: OTP_VERIFY_FAILURE });
    expect(ctx.res.cookie).not.toHaveBeenCalled();
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض رمزًا لرقم لم يطلب رمزًا أو بصيغة غير صالحة", async () => {
    const { memory } = setup();
    await expect(
      verifyOtp({ phone: PHONE, code: "123456" }, http(), { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    await expect(
      verifyOtp({ phone: PHONE, code: "12345" }, http(), { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    await expect(
      verifyOtp({ phone: "123", code: "123456" }, http(), { store: memory.store, now: T0 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("ربط الرمز بالمتصفح الذي طلبه", () => {
  const original = process.env.JWT_SECRET;
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
  const ATTACKER = "a".repeat(43);

  it("يضع كوكي المتصفح httpOnly لسنة، ويعيد استعمال الموجود، ويربط التحدي ببصمته", async () => {
    const { memory, sms } = setup();
    const fresh = http(null);
    await requestOtp({ phone: PHONE }, fresh, { store: memory.store, sms: sms.sender, now: T0 });
    const [name, device, options] = fresh.res.cookie.mock.calls[0];
    expect(name).toBe(OTP_DEVICE_COOKIE);
    expect(device).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(options).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 365 * 24 * 60 * MIN });
    const known = http();
    await requestOtp({ phone: "0512345670" }, known, {
      store: memory.store,
      sms: sms.sender,
      now: T0,
    });
    expect(known.res.cookie.mock.calls[0][1]).toBe(DEVICE);
    expect(memory.challenges.map(challenge => challenge.requesterHash)).toEqual([
      sha256Hex(device),
      sha256Hex(DEVICE),
    ]);
  });

  it("متصفح آخر لا يستنفد محاولات رمز صاحب الرقم ولا يبطله بطلب رمز جديد", async () => {
    const { memory, sms } = setup();
    await requestOtp({ phone: PHONE }, http(), { store: memory.store, sms: sms.sender, now: T0 });
    const ownerCode = sms.lastCode();
    await requestOtp({ phone: PHONE }, http(ATTACKER), {
      store: memory.store,
      sms: sms.sender,
      now: at(1),
    });
    const wrong = ownerCode === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 6; attempt++)
      await expect(
        verifyOtp({ phone: PHONE, code: wrong }, http(ATTACKER), {
          store: memory.store,
          now: at(1),
        })
      ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    await expect(
      verifyOtp({ phone: PHONE, code: ownerCode }, http(null), { store: memory.store, now: at(1) })
    ).rejects.toMatchObject({ message: OTP_VERIFY_FAILURE });
    expect(memory.challenges[0].attempts).toBe(0);
    await expect(
      verifyOtp({ phone: PHONE, code: ownerCode }, http(), { store: memory.store, now: at(2) })
    ).resolves.toMatchObject({ success: true });
  });

  it("المتصفح الذي دخل بالرقم من قبل لا يحجبه حد الرقم المشترك ولا السقف العام، وحدوده على طلباته باقية", async () => {
    const { memory, sms } = setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = { OTP_DAILY_GLOBAL_LIMIT: "5" };
    await requestOtp({ phone: PHONE }, http(), {
      store: memory.store,
      sms: sms.sender,
      now: T0,
      env,
    });
    await verifyOtp({ phone: PHONE, code: sms.lastCode() }, http(), {
      store: memory.store,
      now: T0,
    });
    for (const minutes of [1, 2])
      await requestOtp({ phone: PHONE }, http(ATTACKER), {
        store: memory.store,
        sms: sms.sender,
        now: at(minutes),
        env,
      });
    await expect(
      requestOtp({ phone: PHONE }, http(ATTACKER), {
        store: memory.store,
        sms: sms.sender,
        now: at(3),
        env,
      })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    await requestOtp({ phone: "+966560000001" }, http(ATTACKER), {
      store: memory.store,
      sms: sms.sender,
      now: at(3),
      env,
    });
    await requestOtp({ phone: "+966560000002" }, http(ATTACKER), {
      store: memory.store,
      sms: sms.sender,
      now: at(3),
      env,
    });
    await expect(
      requestOtp({ phone: "+966560000003" }, http(ATTACKER), {
        store: memory.store,
        sms: sms.sender,
        now: at(3),
        env,
      })
    ).rejects.toMatchObject({ message: OTP_GLOBAL_LIMIT_MESSAGE });
    await expect(
      requestOtp({ phone: PHONE }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(4),
        env,
      })
    ).resolves.toMatchObject({ sent: true });
    await expect(
      verifyOtp({ phone: PHONE, code: sms.lastCode() }, http(), { store: memory.store, now: at(4) })
    ).resolves.toMatchObject({ success: true });
    await requestOtp({ phone: PHONE }, http(), {
      store: memory.store,
      sms: sms.sender,
      now: at(5),
      env,
    });
    await expect(
      requestOtp({ phone: PHONE }, http(), {
        store: memory.store,
        sms: sms.sender,
        now: at(6),
        env,
      })
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: expect.stringContaining("15 دقيقة"),
    });
    vi.mocked(console.error).mockRestore();
  });
});
