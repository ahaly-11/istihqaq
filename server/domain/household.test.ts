/**
 * تطبيع رقم الهوية وبصمته بالمفتاح المشتق. لا قاعدة بيانات.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLAIM_FP_HMAC_INFO,
  HOUSEHOLD_NID_HMAC_INFO,
  deriveSubkey,
  hmacSha256Hex,
  requireDataEncryptionKey,
} from "../auth/crypto";
import { nationalIdFingerprint, normalizeNationalId } from "./household";

const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") };

describe("تطبيع رقم الهوية (عشرة أرقام تبدأ بـ 1 أو 2)", () => {
  it("الأرقام العربية الهندية والفارسية لاتينية، وتُحذف المسافات والشرطات وعلامات الاتجاه", () => {
    expect(normalizeNationalId("١٠٢٣٤٥٦٧٨٩")).toBe("1023456789");
    expect(normalizeNationalId("۲۰۲۳۴۵۶۷۸۹")).toBe("2023456789");
    expect(normalizeNationalId(" 1023-456 789 ")).toBe("1023456789");
    expect(normalizeNationalId("‏1023456789‎")).toBe("1023456789");
    expect(normalizeNationalId(1023456789)).toBe("1023456789");
  });

  it("غير ذلك null: طول آخر، أو بداية غير 1 و2، أو حرف، أو قيمة غير نصية", () => {
    for (const raw of [
      "3023456789",
      "102345678",
      "10234567890",
      "10234X6789",
      "",
      null,
      undefined,
      {},
      1.5,
    ])
      expect(normalizeNationalId(raw), String(raw)).toBeNull();
  });
});

describe("بصمة رقم الهوية بمفتاح HKDF (info = household-nid-hmac-v1)", () => {
  it("«١٠٢٣٤٥٦٧٨٩» و«1023456789» البصمة نفسها، بنسخة المفتاح v1، وثابتة للمفتاح نفسه", () => {
    const arabic = nationalIdFingerprint("١٠٢٣٤٥٦٧٨٩", env);
    expect(arabic).toEqual(nationalIdFingerprint("1023456789", env));
    expect(arabic.keyVersion).toBe("v1");
    expect(arabic.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(nationalIdFingerprint("1023456789", env).hash).not.toBe(
      nationalIdFingerprint("1023456780", env).hash
    );
  });

  it("المفتاح المشتق لا يساوي DATA_ENCRYPTION_KEY، والبصمة لا تساوي HMAC بالمفتاح الأصلي، ومفتاحا الأسرة والمطالبة مختلفان", () => {
    const original = requireDataEncryptionKey(env);
    const derived = deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, env);
    expect(derived.equals(original)).toBe(false);
    expect(derived.equals(deriveSubkey(CLAIM_FP_HMAC_INFO, env))).toBe(false);
    const { hash } = nationalIdFingerprint("1023456789", env);
    expect(hash).toBe(hmacSha256Hex(derived, "1023456789"));
    expect(hash).not.toBe(hmacSha256Hex(original, "1023456789"));
    expect(hash).not.toBe(hmacSha256Hex(deriveSubkey(CLAIM_FP_HMAC_INFO, env), "1023456789"));
    // مفتاح آخر بصمة أخرى.
    expect(
      nationalIdFingerprint("1023456789", {
        DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      }).hash
    ).not.toBe(hash);
  });

  it("رقم غير صالح لا يُبصم (يرمي)، فلا تُخزَّن بصمة لنص عشوائي", () => {
    expect(() => nationalIdFingerprint("12345", env)).toThrow();
  });
});
