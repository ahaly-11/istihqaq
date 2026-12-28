import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import {
  BCRYPT_COST,
  BCRYPT_MAX_CONCURRENCY,
  PasswordHashingBusyError,
  createConcurrencyLimiter,
  generateTemporaryPassword,
  hashPassword,
  passwordPolicyProblem,
  verifyPassword,
} from "./password";

// bcrypt (كلفة 12) بطيء تحت حمل تشغيل الاختبارات المتوازي؛ مهلة أطول لهذا الملف.
vi.setConfig({ testTimeout: 30_000 });

describe("سياسة كلمة مرور الموظف", () => {
  it("يرفض الأقصر من 12 حرفًا ويقبل 12 فأكثر", () => {
    expect(passwordPolicyProblem("short-pass1")).toMatch(/12/);
    expect(passwordPolicyProblem("twelve-chars")).toBeNull();
    expect(passwordPolicyProblem("كلمة مرور طويلة")).toBeNull();
  });

  it("يرفض ما يتجاوز 72 بايتًا لأن bcrypt يتجاهل الزائد", () => {
    expect(passwordPolicyProblem("a".repeat(72))).toBeNull();
    expect(passwordPolicyProblem("a".repeat(73))).toMatch(/أطول/);
    expect(passwordPolicyProblem("ك".repeat(37))).toMatch(/أطول/);
  });

  it("يرفض المسافة في البداية أو النهاية", () => {
    expect(passwordPolicyProblem(" twelve-chars")).not.toBeNull();
  });

  it("يجزئ بـ bcrypt بكلفة 12 ويتحقق بدقة", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(bcrypt.getRounds(hash)).toBe(BCRYPT_COST);
    expect(hash).not.toContain("correct horse battery");
    await expect(verifyPassword("correct horse battery", hash)).resolves.toBe(true);
    await expect(verifyPassword("correct horse batterY", hash)).resolves.toBe(false);
    await expect(verifyPassword("anything", null)).resolves.toBe(false);
    await expect(verifyPassword("anything", "not-a-bcrypt-hash")).resolves.toBe(false);
  });

  it("ينشئ كلمة مرور مؤقتة عشوائية توافق السياسة", () => {
    const first = generateTemporaryPassword();
    expect(first).toMatch(/^[A-Za-z2-9]{5}(-[A-Za-z2-9]{5}){3}$/);
    expect(passwordPolicyProblem(first)).toBeNull();
    expect(generateTemporaryPassword()).not.toBe(first);
  });
});

describe("حد التزامن لعمليات bcrypt", () => {
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  it("لا يشغل أكثر من الحد معًا، ويكمل الطابور بالترتيب، ويحرر المكان بعد الخطأ", async () => {
    const limiter = createConcurrencyLimiter({ max: 2, timeoutMs: 1_000, maxQueue: 10 });
    let running = 0;
    let peak = 0;
    const task = (fail = false) =>
      limiter.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(15);
        running -= 1;
        if (fail) throw new Error("boom");
        return "done";
      });
    const results = await Promise.allSettled([
      task(),
      task(true),
      task(),
      task(),
      task(true),
      task(),
    ]);
    expect(peak).toBe(2);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(4);
    expect(limiter.active).toBe(0);
    expect(limiter.queued).toBe(0);
  });

  it("يرفض برسالة ازدحام عند امتلاء الطابور أو انتهاء مهلة الانتظار", async () => {
    const limiter = createConcurrencyLimiter({ max: 1, timeoutMs: 30, maxQueue: 1 });
    const slow = limiter.run(() => sleep(120));
    const waiting = limiter.run(async () => "late");
    await expect(limiter.run(async () => "x")).rejects.toBeInstanceOf(PasswordHashingBusyError);
    await expect(waiting).rejects.toBeInstanceOf(PasswordHashingBusyError);
    await slow;
    await expect(limiter.run(async () => "free again")).resolves.toBe("free again");
  });

  it("تمر تجزئة كلمات المرور الحقيقية عبر الحد (اثنتان على الأكثر معًا)", async () => {
    expect(BCRYPT_MAX_CONCURRENCY).toBe(2);
    const hashes = await Promise.all([
      hashPassword("one-long-password"),
      hashPassword("two-long-password"),
      hashPassword("three-long-password"),
    ]);
    await expect(verifyPassword("two-long-password", hashes[1])).resolves.toBe(true);
  }, 20_000);
});
