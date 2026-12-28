/**
 * قراءة حقل مبلغ كما يكتبه المستخدم. المبالغ تُعرض بصيغة en-US (1,250.00، MoneyText)، فيقبل الحقل
 *   - الأرقام اللاتينية والعربية-الهندية (٠-٩) والفارسية (۰-۹).
 *   - فاصل الآلاف «,» أو «٬» (U+066C) في مواضعه وحدها: مجموعات من ثلاثة أرقام بعد أول مجموعة من رقم إلى ثلاثة.
 *   - الكسر بعد «.» أو «٫» (U+066B) بخانتين على الأكثر.
 * والفاصلة في غير موضع الآلاف (1,35 أو 12,5) ملتبسة: قد تكون كسرًا بعادة أخرى، فتُرفض برسالة صريحة ولا تُقرأ بصمت.
 */
export const AMOUNT_AMBIGUOUS_MESSAGE =
  "صيغة المبلغ ملتبسة: الفاصلة («,» أو «٬») تفصل الآلاف فقط كما يُعرض المبلغ (مثل 1,250.00)، والكسر بعد النقطة («.» أو «٫») بخانتين على الأكثر.";

export type ParsedAmount = { value: number | undefined; error: null | "ambiguous" | "invalid" };

const PLAIN = /^\d+(?:\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;

/** الأرقام إلى لاتينية، والفاصلتان العربيتان إلى نظيرتيهما. */
const normalize = (text: string) =>
  text
    .trim()
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",");

/** فارغ: { value: undefined, error: null }. وإلا رقم غير سالب، أو "ambiguous" لفاصلة في غير موضع الآلاف، أو "invalid". */
export function parseAmountInput(text: string): ParsedAmount {
  const clean = normalize(text);
  if (!clean) return { value: undefined, error: null };
  if (GROUPED.test(clean)) return { value: Number(clean.replace(/,/g, "")), error: null };
  if (PLAIN.test(clean)) return { value: Number(clean), error: null };
  if (clean.includes(",") && /^[\d.,]+$/.test(clean))
    return { value: undefined, error: "ambiguous" };
  return { value: undefined, error: "invalid" };
}
