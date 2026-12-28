import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./csv";

describe("ملف CSV", () => {
  it("يبدأ بـ BOM كي يقرأ Excel العربية، وتنتهي أسطره بـ CRLF", () => {
    expect(
      toCsv([
        ["الاسم", "المبلغ"],
        ["فاطمة", 1500],
      ])
    ).toBe('\uFEFF"الاسم","المبلغ"\r\n"فاطمة","1500"\r\n');
  });

  it("الفاصلة وعلامة التنصيص والسطر الجديد تبقى داخل الخلية", () => {
    expect(csvCell('أحمد, "أبو علي"\nالرياض')).toBe('"أحمد, ""أبو علي""\nالرياض"');
    expect(csvCell(null)).toBe('""');
  });

  it.each(["=1+1", "+966", "-2", "@SUM(A1)", "\t=1", "\r=1"])(
    "النص %j لا يصل إلى برنامج الجداول معادلةً",
    text => expect(csvCell(text)).toBe(`"'${text}"`)
  );

  it("الرقم السالب رقم لا نص", () => {
    expect(csvCell(-5)).toBe('"-5"');
  });
});
