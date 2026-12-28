/**
 * تطبيع مرجع الفاتورة وبصمته بالمفتاح المشتق claim-fp-v1. لا قاعدة بيانات.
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
import { claimFingerprint, normalizeClaimReference } from "./claims";
import { nationalIdFingerprint } from "./household";

const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const invoiceDate = new Date(2026, 8, 1);

describe('تطبيع مرجع الفاتورة: "v1|مورد|رقم|مبلغ بخانتين|سنة-شهر-يوم"', () => {
  it("«مؤسسة الأمل» و«موسسه الامل»، و«INV-0012» و«inv 0012»: المرجع المطبّع نفسه", () => {
    const a = normalizeClaimReference({
      supplier: "مؤسسة الأمل",
      invoiceNumber: "INV-0012",
      amount: 1500,
      invoiceDate,
    });
    const b = normalizeClaimReference({
      supplier: "  موسسه   الامل ",
      invoiceNumber: "inv 0012",
      amount: 1500.0,
      invoiceDate,
    });
    expect(a).toBe("v1|موسسه الامل|INV0012|1500.00|2026-09-01");
    expect(b).toBe(a);
  });

  it("المورد: حذف التشكيل والتطويل، وتوحيد الألف والياء المقصورة والتاء المربوطة، واللاتيني بحالة صغيرة", () => {
    expect(
      normalizeClaimReference({
        supplier: "مُسْتَشْفَى الإحْسـان",
        invoiceNumber: "1",
        amount: 1,
        invoiceDate,
      })
    ).toBe(
      normalizeClaimReference({
        supplier: "مستشفي الاحسان",
        invoiceNumber: "1",
        amount: 1,
        invoiceDate,
      })
    );
    expect(
      normalizeClaimReference({
        supplier: "آل Hamad Co",
        invoiceNumber: "1",
        amount: 1,
        invoiceDate,
      }).split("|")[1]
    ).toBe("ال hamad co");
  });

  it("الرقم: حذف المسافات و- و/ و_، والحروف كبيرة، والأرقام لاتينية. والمبلغ والتاريخ جزء من المرجع", () => {
    const base = { supplier: "مورد", amount: 250.5, invoiceDate };
    expect(normalizeClaimReference({ ...base, invoiceNumber: "ab/١٢_3-4 5" })).toBe(
      "v1|مورد|AB12345|250.50|2026-09-01"
    );
    expect(normalizeClaimReference({ ...base, invoiceNumber: "A1" })).not.toBe(
      normalizeClaimReference({ ...base, amount: 250.51, invoiceNumber: "A1" })
    );
    expect(normalizeClaimReference({ ...base, invoiceNumber: "A1" })).not.toBe(
      normalizeClaimReference({ ...base, invoiceDate: new Date(2026, 8, 2), invoiceNumber: "A1" })
    );
  });
});

describe("بصمة المطالبة بمفتاح HKDF (info = claim-fp-v1)", () => {
  it("المرجعان المتكافئان البصمة نفسها بنسخة v1، ولا تساوي HMAC بالمفتاح الأصلي ولا بمفتاح الأسرة", () => {
    const a = claimFingerprint(
      { supplier: "مؤسسة الأمل", invoiceNumber: "INV-0012", amount: 1500, invoiceDate },
      env
    );
    const b = claimFingerprint(
      { supplier: "موسسه الامل", invoiceNumber: "inv 0012", amount: 1500, invoiceDate },
      env
    );
    expect(a).toEqual(b);
    expect(a.keyVersion).toBe("v1");
    const normalized = normalizeClaimReference({
      supplier: "مؤسسة الأمل",
      invoiceNumber: "INV-0012",
      amount: 1500,
      invoiceDate,
    });
    expect(a.hash).toBe(hmacSha256Hex(deriveSubkey(CLAIM_FP_HMAC_INFO, env), normalized));
    expect(a.hash).not.toBe(hmacSha256Hex(requireDataEncryptionKey(env), normalized));
    expect(a.hash).not.toBe(hmacSha256Hex(deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, env), normalized));
    expect(deriveSubkey(CLAIM_FP_HMAC_INFO, env).equals(requireDataEncryptionKey(env))).toBe(false);
    expect(a.hash).not.toBe(nationalIdFingerprint("1023456789", env).hash);
  });
});
