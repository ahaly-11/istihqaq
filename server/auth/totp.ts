import { authenticator } from "otplib";
import QRCode from "qrcode";
import { organizationDisplayName } from "../_core/organization";
import { toAsciiDigits } from "./phone";

export const TOTP_STEP_SECONDS = 30;
/** نافذة خطوة واحدة قبل الحالية وبعدها لتحمل فرق الساعة. */
export const TOTP_WINDOW = 1;

/** سر base32 من 20 بايتًا (160 بت) كما يوصي RFC 4226. */
export function generateTotpSecret(): string {
  return authenticator.generateSecret(20);
}

/** يظهر في تطبيق المصادقة باسم المنصة من ملف الجهة. */
export function totpKeyUri(accountName: string, secret: string): string {
  return authenticator.keyuri(accountName, organizationDisplayName(), secret);
}

export async function totpQrDataUrl(otpauthUrl: string): Promise<string> {
  return QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: "M", margin: 1, width: 240 });
}

/** يطبع رمزًا مدخلًا: أرقام عربية إلى لاتينية وحذف المسافات. */
export function normalizeOtpInput(code: string): string {
  return typeof code === "string" ? toAsciiDigits(code).replace(/[\s-]/g, "") : "";
}

/**
 * يتحقق من رمز TOTP ويعيد رقم الخطوة المقبولة، أو null.
 * يرفض أي خطوة ليست أحدث من lastUsedStep، فلا يُقبل الرمز نفسه مرتين (RFC 6238).
 */
export function verifyTotpCode(
  secret: string,
  rawCode: string,
  lastUsedStep: number | null | undefined,
  now: number = Date.now()
): number | null {
  const code = normalizeOtpInput(rawCode);
  if (!/^\d{6}$/.test(code)) return null;
  let delta: number | null;
  try {
    delta = authenticator
      .clone({ window: TOTP_WINDOW, epoch: now, step: TOTP_STEP_SECONDS })
      .checkDelta(code, secret);
  } catch {
    return null;
  }
  if (delta === null) return null;
  const step = Math.floor(now / (TOTP_STEP_SECONDS * 1000)) + delta;
  if (lastUsedStep !== null && lastUsedStep !== undefined && step <= lastUsedStep) return null;
  return step;
}

/** يعرض السر في مجموعات من 4 أحرف لإدخاله يدويًا في تطبيق المصادقة. */
export function formatManualSecret(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}
