/** رسالة موحدة لأي رقم لا يطابق صيغة الجوال السعودي. */
export const INVALID_PHONE_MESSAGE = "أدخل رقم جوال سعودي صحيحًا يبدأ بـ 05، مثل 0512345678.";

/** يحوّل الأرقام العربية (٠-٩) والفارسية (۰-۹) إلى أرقام لاتينية؛ لوحات الجوال العربية تكتبها افتراضيًا. */
export function toAsciiDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0));
}

/**
 * يطبع رقم الجوال السعودي إلى E.164 (+9665XXXXXXXX).
 * المقبول فقط: 05XXXXXXXX و5XXXXXXXX و9665XXXXXXXX و+9665XXXXXXXX، مع مسافات أو شرطات. يعيد null لغير ذلك.
 */
export function normalizeSaudiPhone(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const compact = toAsciiDigits(raw).replace(/[\s -]/g, "");
  let local: string;
  if (compact.startsWith("+966")) local = compact.slice(4);
  else if (compact.startsWith("966")) local = compact.slice(3);
  else if (compact.startsWith("05")) local = compact.slice(1);
  else local = compact;
  return /^5\d{8}$/.test(local) ? `+966${local}` : null;
}

/** يعرض الرقم مقنّعًا في السجلات والرسائل: +9665••••4567. */
export function maskPhone(phone: string): string {
  return phone.length > 8 ? `${phone.slice(0, 5)}••••${phone.slice(-4)}` : "••••";
}
