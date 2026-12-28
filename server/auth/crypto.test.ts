import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AuthConfigError,
  CLAIM_FP_HMAC_INFO,
  constantTimeEqual,
  decryptSecret,
  deriveSubkey,
  encryptSecret,
  HOUSEHOLD_NID_HMAC_INFO,
  hmacSha256Hex,
  randomToken,
  requireDataEncryptionKey,
  requireServerSecret,
} from "./crypto";

const key = randomBytes(32);
const flipByte = (payload: string, index: number) => {
  const raw = Buffer.from(payload, "base64");
  raw[index] ^= 0x01;
  return raw.toString("base64");
};

describe("تشفير الأسرار AES-256-GCM", () => {
  it("يعيد النص الأصلي، ويختلف الناتج في كل مرة بسبب iv عشوائي", () => {
    const first = encryptSecret("JBSWY3DPEHPK3PXP", key, "totp:7");
    const second = encryptSecret("JBSWY3DPEHPK3PXP", key, "totp:7");
    expect(first).not.toBe(second);
    expect(first).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptSecret(first, key, "totp:7")).toBe("JBSWY3DPEHPK3PXP");
    // iv(12) + tag(16) + ciphertext(16)
    expect(Buffer.from(first, "base64").length).toBe(12 + 16 + 16);
  });

  it.each([
    ["iv", 0],
    ["الوسم", 14],
    ["النص المشفر", 30],
  ])("يكشف العبث في %s", (_part, index) => {
    const payload = encryptSecret("JBSWY3DPEHPK3PXP", key, "totp:7");
    expect(() => decryptSecret(flipByte(payload, index), key, "totp:7")).toThrow();
  });

  it("يرفض فك التشفير بمفتاح آخر أو سياق آخر (نقل السر إلى مستخدم آخر)", () => {
    const payload = encryptSecret("JBSWY3DPEHPK3PXP", key, "totp:7");
    expect(() => decryptSecret(payload, randomBytes(32), "totp:7")).toThrow();
    expect(() => decryptSecret(payload, key, "totp:8")).toThrow();
    expect(() => decryptSecret("c2hvcnQ=", key, "totp:7")).toThrow();
  });

  it("يرفض مفتاحًا ليس 32 بايتًا", () => {
    expect(() => encryptSecret("x", randomBytes(16))).toThrow(AuthConfigError);
  });
});

describe("أدوات التشفير المساعدة", () => {
  it("ينشئ رمز جلسة 32 بايتًا بترميز base64url", () => {
    const token = randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(token);
  });

  it("يقارن بزمن ثابت ويرفض اختلاف الطول", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });

  it("يرفض JWT_SECRET الضعيف ومفتاح التشفير غير الصالح", () => {
    expect(() => requireServerSecret({ JWT_SECRET: "short" })).toThrow(AuthConfigError);
    expect(requireServerSecret({ JWT_SECRET: "x".repeat(32) })).toHaveLength(32);
    expect(() =>
      requireDataEncryptionKey({ DATA_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") })
    ).toThrow(AuthConfigError);
    expect(
      requireDataEncryptionKey({ DATA_ENCRYPTION_KEY: key.toString("base64") }).equals(key)
    ).toBe(true);
  });
});

describe("المفتاح المشتق للبصمات (privacy-and-retention)", () => {
  const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
  it("deriveSubkey ثابت للمفتاح والـ info نفسيهما، ويختلف بين قيمتين لـ info، ولا يساوي DATA_ENCRYPTION_KEY", () => {
    const household = deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, env);
    expect(household).toHaveLength(32);
    expect(deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, env).equals(household)).toBe(true);
    expect(deriveSubkey(CLAIM_FP_HMAC_INFO, env).equals(household)).toBe(false);
    const original = requireDataEncryptionKey(env);
    expect(household.equals(original)).toBe(false);
    expect(deriveSubkey(CLAIM_FP_HMAC_INFO, env).equals(original)).toBe(false);
    // البصمة بالمفتاح المشتق ليست HMAC بالمفتاح الأصلي، ومفتاح آخر يعطي مفتاحًا مشتقًا آخر.
    expect(hmacSha256Hex(household, "1023456789")).not.toBe(hmacSha256Hex(original, "1023456789"));
    expect(
      deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, {
        DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      }).equals(household)
    ).toBe(false);
  });

  it("يرفض الاشتقاق بلا مفتاح تشفير صالح", () => {
    expect(() => deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, { DATA_ENCRYPTION_KEY: "" })).toThrow(
      AuthConfigError
    );
  });
});
