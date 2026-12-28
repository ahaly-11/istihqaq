import { createHash } from "node:crypto";
import { databaseNameFromUrl } from "./env";

/**
 * أقفال MySQL المسماة (GET_LOCK) مشتركة على مستوى الخادم لا القاعدة. فلو خدم خادم MySQL واحد تثبيتين تخطّى كل منهما مهام الآخر.
 * لذلك يحمل الاسم بصمة قصيرة لاسم القاعدة (الحد الأعلى للاسم 64 حرفًا).
 */
export function databaseLockName(base: string, databaseUrl: string | undefined): string {
  const name = databaseNameFromUrl(databaseUrl);
  return name ? `${base}:${createHash("sha256").update(name).digest("hex").slice(0, 12)}` : base;
}
