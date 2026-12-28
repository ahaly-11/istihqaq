import { SignJWT, jwtVerify } from "jose";
import { createHmac } from "node:crypto";
import { randomToken, requireServerSecret, sha256Hex } from "./crypto";

/** رمز مؤقت بين خطوات دخول الموظف؛ لا يمنح جلسة بنفسه. */
export type PendingPurpose = "staff_totp" | "staff_password_change";
export const PENDING_TOKEN_TTL_SECONDS = 5 * 60;
const ISSUER = "istihqaq-auth";
const AUDIENCE = "staff-sign-in";

export type PendingClaims = {
  userId: number;
  purpose: PendingPurpose;
  /** بصمة كلمة المرور وقت الإصدار: أي تغيير أو إعادة تعيين لها يبطل الرمز. */
  passwordFingerprint: string;
  /** آخر خطوة TOTP وقت الإصدار: أي دخول ناجح بعدها يبطل الرمز، فلا يُعاد استخدامه لفتح جلسة ثانية. */
  totpStepAtIssue: number | null;
  /** سر TOTP الجديد مشفرًا (عند أول تسجيل فقط). */
  enrollSecretEncrypted?: string;
};

/** مفتاح مشتق خاص بهذا الغرض، فلا يُقبل أي JWT آخر موقّع بـ JWT_SECRET. */
function signingKey(): Uint8Array {
  return createHmac("sha256", requireServerSecret()).update("staff-pending-token:v1").digest();
}

export function passwordFingerprint(passwordHash: string): string {
  return sha256Hex(`pwf:${passwordHash}`).slice(0, 32);
}

export async function signPendingToken(
  claims: PendingClaims,
  now: number = Date.now()
): Promise<string> {
  const issuedAt = Math.floor(now / 1000);
  return new SignJWT({
    purpose: claims.purpose,
    pwf: claims.passwordFingerprint,
    tls: claims.totpStepAtIssue,
    ...(claims.enrollSecretEncrypted ? { enc: claims.enrollSecretEncrypted } : {}),
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(String(claims.userId))
    .setJti(randomToken(16))
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + PENDING_TOKEN_TTL_SECONDS)
    .sign(signingKey());
}

/** يعيد المطالبات إذا كان الرمز سليمًا وغير منتهٍ ومخصصًا لهذا الغرض بالذات، وإلا null. */
export async function verifyPendingToken(
  token: string,
  purpose: PendingPurpose,
  now: number = Date.now()
): Promise<PendingClaims | null> {
  if (typeof token !== "string" || token.length === 0 || token.length > 4096) return null;
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: new Date(now),
    });
    if (payload.purpose !== purpose) return null;
    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || userId <= 0) return null;
    if (typeof payload.pwf !== "string" || payload.pwf.length === 0) return null;
    const tls = payload.tls === null || payload.tls === undefined ? null : Number(payload.tls);
    if (tls !== null && !Number.isSafeInteger(tls)) return null;
    const enc = typeof payload.enc === "string" && payload.enc.length > 0 ? payload.enc : undefined;
    return {
      userId,
      purpose,
      passwordFingerprint: payload.pwf,
      totpStepAtIssue: tls,
      ...(enc ? { enrollSecretEncrypted: enc } : {}),
    };
  } catch {
    return null;
  }
}
