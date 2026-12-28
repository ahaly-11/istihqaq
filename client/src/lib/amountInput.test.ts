/**
 * حقول المبالغ تقبل فاصل الآلاف «,» و«٬» كما يُعرض المبلغ (en-US، مثل 1,250.00)، والكسر بالنقطة «.» أو «٫»
 * بخانتين على الأكثر، والأرقام العربية-الهندية والفارسية. والفاصلة في غير موضع الآلاف ملتبسة (1,35 أو 12,5): تُرفض برسالة عربية صريحة،
 * ولا تُقرأ كسرًا ولا آلافًا بصمت.
 */
import { describe, expect, it } from "vitest";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "./amountInput";

describe("parseAmountInput", () => {
  it.each([
    ["1250", 1250],
    ["1,250", 1250],
    ["1,250.00", 1250],
    ["12,000", 12000],
    ["1,234,567.5", 1234567.5],
    ["11900.50", 11900.5],
    ["١٬٢٥٠٫٥٠", 1250.5],
    ["١٦٤٠٠", 16400],
    ["۱۲,۰۰۰", 12000],
    ["  7000 ", 7000],
    ["0", 0],
    ["0.5", 0.5],
    ["7٫25", 7.25],
  ])("«%s» يُقرأ %d", (text, value) => {
    expect(parseAmountInput(text)).toEqual({ value, error: null });
  });

  it("الفارغ غير مرسل بلا خطأ", () => {
    expect(parseAmountInput("")).toEqual({ value: undefined, error: null });
    expect(parseAmountInput("   ")).toEqual({ value: undefined, error: null });
  });

  it.each(["1,35", "12,5", "1,2345", "1,250,00", ",350", "1,,350", "1250,", "١٬٣٥"])(
    "«%s» ملتبس فيُرفض برسالة الفاصلة",
    text => {
      expect(parseAmountInput(text)).toEqual({ value: undefined, error: "ambiguous" });
    }
  );

  it.each(["-5", "abc", "12,5x", "1.234", "1e3", "1 350", "."])("«%s» غير صالح", text => {
    expect(parseAmountInput(text)).toEqual({ value: undefined, error: "invalid" });
  });

  it("رسالة الالتباس عربية بلا حرف لاتيني وتذكر الصيغة المعروضة", () => {
    expect(AMOUNT_AMBIGUOUS_MESSAGE).not.toMatch(/[A-Za-z]/);
    expect(AMOUNT_AMBIGUOUS_MESSAGE).toContain("1,250.00");
  });
});
