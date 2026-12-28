import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PENDING_TOKEN_TTL_SECONDS,
  passwordFingerprint,
  signPendingToken,
  verifyPendingToken,
} from "./pendingToken";

const SECRET = "pending-token-test-secret-0123456789abcdef";
const claims = {
  userId: 7,
  purpose: "staff_totp" as const,
  passwordFingerprint: passwordFingerprint("$2b$12$hash"),
  totpStepAtIssue: 42,
};

describe("الرمز المؤقت بين خطوات دخول الموظف", () => {
  const original = process.env.JWT_SECRET;
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });

  it("يتحقق من رمز سليم ويعيد مطالباته", async () => {
    const token = await signPendingToken({ ...claims, enrollSecretEncrypted: "enc" });
    await expect(verifyPendingToken(token, "staff_totp")).resolves.toEqual({
      ...claims,
      enrollSecretEncrypted: "enc",
    });
  });

  it("يرفضه لغرض آخر، وبعد 5 دقائق، وبعد العبث به، وبسر آخر", async () => {
    const now = Date.now();
    const token = await signPendingToken(claims, now);
    await expect(verifyPendingToken(token, "staff_password_change", now)).resolves.toBeNull();
    await expect(
      verifyPendingToken(token, "staff_totp", now + (PENDING_TOKEN_TTL_SECONDS + 1) * 1000)
    ).resolves.toBeNull();
    const [header, payload, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), sub: "1" })
    ).toString("base64url");
    await expect(
      verifyPendingToken(`${header}.${forged}.${signature}`, "staff_totp", now)
    ).resolves.toBeNull();
    process.env.JWT_SECRET = "another-secret-0123456789abcdefghijklmnop";
    await expect(verifyPendingToken(token, "staff_totp", now)).resolves.toBeNull();
  });

  it("لا يقبل JWT موقعًا بـ JWT_SECRET مباشرة", async () => {
    const legacy = await new SignJWT({
      purpose: "staff_totp",
      pwf: claims.passwordFingerprint,
      tls: 42,
      openId: "x",
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject("7")
      .setIssuer("istihqaq-auth")
      .setAudience("staff-sign-in")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(SECRET));
    await expect(verifyPendingToken(legacy, "staff_totp")).resolves.toBeNull();
  });

  it("يرفض المدخلات الفارغة أو الطويلة جدًا", async () => {
    await expect(verifyPendingToken("", "staff_totp")).resolves.toBeNull();
    await expect(verifyPendingToken("a".repeat(5000), "staff_totp")).resolves.toBeNull();
  });
});
