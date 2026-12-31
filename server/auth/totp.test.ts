import { generateSync } from "otplib";
import { describe, expect, it } from "vitest";
import {
  formatManualSecret,
  generateTotpSecret,
  totpKeyUri,
  totpQrDataUrl,
  verifyTotpCode,
} from "./totp";
import { organizationDisplayName } from "../_core/organization";

const at = (epoch: number) => ({
  generate: (secret: string) => generateSync({ secret, epoch: Math.floor(epoch / 1000) }),
});
const NOW = 1_790_000_000_000;
const step = Math.floor(NOW / 30_000);

describe("التحقق الثنائي TOTP", () => {
  const secret = generateTotpSecret();

  it("ينشئ سرًا base32 من 160 بت ورابط otpauth باسم المنصة وصورة QR", async () => {
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = totpKeyUri("staff@example.org", secret);
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain(`issuer=${encodeURIComponent(organizationDisplayName())}`);
    expect(await totpQrDataUrl(uri)).toMatch(/^data:image\/png;base64,/);
    expect(formatManualSecret("ABCDEFGHIJ")).toBe("ABCD EFGH IJ");
  });

  it("يقبل الرمز الحالي والخطوة المجاورة فقط (نافذة 1)", () => {
    expect(verifyTotpCode(secret, at(NOW).generate(secret), null, NOW)).toBe(step);
    expect(verifyTotpCode(secret, at(NOW - 30_000).generate(secret), null, NOW)).toBe(step - 1);
    expect(verifyTotpCode(secret, at(NOW + 30_000).generate(secret), null, NOW)).toBe(step + 1);
    // خطوتان: نافذة أوسع من المقصود بخطوة واحدة تُكشف هنا.
    expect(verifyTotpCode(secret, at(NOW - 60_000).generate(secret), null, NOW)).toBeNull();
    expect(verifyTotpCode(secret, at(NOW + 60_000).generate(secret), null, NOW)).toBeNull();
    expect(verifyTotpCode(secret, at(NOW - 90_000).generate(secret), null, NOW)).toBeNull();
    expect(verifyTotpCode(secret, at(NOW + 90_000).generate(secret), null, NOW)).toBeNull();
  });

  // رموز ثابتة من الملحق B في RFC 6238 (آخر ستة أرقام)، فلا يعتمد الاختبار على المكتبة التي يفحصها.
  it.each([
    [59, "287082"],
    [1_111_111_109, "081804"],
    [1_111_111_111, "050471"],
    [1_234_567_890, "005924"],
    [2_000_000_000, "279037"],
  ])("يطابق رموز المعيار عند الثانية %i، حتى أول الخطوة وآخرها", (seconds, code) => {
    const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // 12345678901234567890
    const rfcStep = Math.floor(seconds / 30);
    expect(verifyTotpCode(rfcSecret, code, null, seconds * 1000)).toBe(rfcStep);
    expect(verifyTotpCode(rfcSecret, code, null, rfcStep * 30_000)).toBe(rfcStep);
    expect(verifyTotpCode(rfcSecret, code, null, (rfcStep + 1) * 30_000 - 1)).toBe(rfcStep);
    // مقبول طوال الخطوة التالية، ومرفوض من أول التي بعدها.
    expect(verifyTotpCode(rfcSecret, code, null, (rfcStep + 2) * 30_000 - 1)).toBe(rfcStep);
    expect(verifyTotpCode(rfcSecret, code, null, (rfcStep + 2) * 30_000)).toBeNull();
    // ومن أول الخطوة السابقة، لا قبلها.
    expect(verifyTotpCode(rfcSecret, code, null, (rfcStep - 1) * 30_000)).toBe(rfcStep);
    if (rfcStep > 1)
      expect(verifyTotpCode(rfcSecret, code, null, (rfcStep - 1) * 30_000 - 1)).toBeNull();
  });

  it("يرفض إعادة استخدام الرمز نفسه أو رمزًا أقدم من آخر خطوة مقبولة", () => {
    const code = at(NOW).generate(secret);
    expect(verifyTotpCode(secret, code, step, NOW)).toBeNull();
    expect(verifyTotpCode(secret, at(NOW - 30_000).generate(secret), step, NOW)).toBeNull();
    expect(verifyTotpCode(secret, at(NOW + 30_000).generate(secret), step, NOW)).toBe(step + 1);
  });

  it("يرفض الصيغ غير الصالحة ويقبل الأرقام العربية والمسافات", () => {
    const code = at(NOW).generate(secret);
    const arabic = code.replace(/\d/g, digit => String.fromCharCode(0x0660 + Number(digit)));
    expect(verifyTotpCode(secret, arabic, null, NOW)).toBe(step);
    expect(verifyTotpCode(secret, `${code.slice(0, 3)} ${code.slice(3)}`, null, NOW)).toBe(step);
    expect(verifyTotpCode(secret, "12345", null, NOW)).toBeNull();
    expect(verifyTotpCode(secret, "abcdef", null, NOW)).toBeNull();
    expect(verifyTotpCode("not base32 !!", code, null, NOW)).toBeNull();
  });
});
