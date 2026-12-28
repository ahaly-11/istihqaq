import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { MIN_JWT_SECRET_LENGTH, authConfig, decodeDataEncryptionKey } from "../_core/env";

/** خطأ إعداد داخلي: لا تُعرض تفاصيله للمستخدم. */
export class AuthConfigError extends Error {}

/** رمز عشوائي بطول 32 بايتًا (افتراضيًا) بترميز base64url؛ يُستخدم رمزًا للجلسة. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacSha256Hex(secret: string | Buffer, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

/** مقارنة ثابتة الزمن لنصين؛ يختلف الطول فتعيد false دون مقارنة. */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** سر الخادم (JWT_SECRET) يُقرأ عند كل استخدام لتتمكن الاختبارات من حقنه؛ يرفض السر الضعيف حتى في التطوير. */
export function requireServerSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.JWT_SECRET ?? "";
  if (secret.length < MIN_JWT_SECRET_LENGTH)
    throw new AuthConfigError(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
  return secret;
}

/** مفتاح تشفير البيانات الحساسة (32 بايتًا) من DATA_ENCRYPTION_KEY. */
export function requireDataEncryptionKey(
  env: Record<string, string | undefined> = process.env
): Buffer {
  const key = decodeDataEncryptionKey(authConfig(env).dataEncryptionKey);
  if (!key) throw new AuthConfigError("DATA_ENCRYPTION_KEY must be 32 bytes encoded as base64");
  return key;
}

/** info مفتاح بصمة رقم الهوية لأفراد الأسرة (household_members.nationalIdHash). */
export const HOUSEHOLD_NID_HMAC_INFO = "household-nid-hmac-v1";
/** info مفتاح بصمة مرجع المطالبة (claim_fingerprints.fingerprintHash). */
export const CLAIM_FP_HMAC_INFO = "claim-fp-v1";
/** HKDF-SHA256 من DATA_ENCRYPTION_KEY (32 بايتًا) بملح فارغ وinfo المعطى، وطوله 32 بايتًا. لا يُستعمل المفتاح الأصلي للبصمة أبدًا. */
export function deriveSubkey(
  info: string,
  env: Record<string, string | undefined> = process.env
): Buffer {
  return Buffer.from(hkdfSync("sha256", requireDataEncryptionKey(env), Buffer.alloc(0), info, 32));
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM: الناتج base64 لـ iv(12) + tag(16) + ciphertext. aad يربط النص المشفر بسياقه (مثل totp:<userId>). */
export function encryptSecret(plaintext: string, key: Buffer, aad?: string): string {
  if (key.length !== 32) throw new AuthConfigError("Encryption key must be 32 bytes");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

/** يفك التشفير ويرمي خطأ عند أي عبث بالنص أو الوسم أو السياق أو المفتاح. */
export function decryptSecret(payload: string, key: Buffer, aad?: string): string {
  if (key.length !== 32) throw new AuthConfigError("Encryption key must be 32 bytes");
  const raw = Buffer.from(payload, "base64");
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error("Encrypted payload is too short");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}
