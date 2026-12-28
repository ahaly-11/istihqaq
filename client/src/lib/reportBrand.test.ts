import { describe, expect, it } from "vitest";
import { reportAuthor, reportBrandLine, reportFooterLine } from "./reportBrand";

describe("هوية التقارير المطبوعة (PDF) من ملف الجهة", () => {
  it("سطر الهوية يحمل اسم الجهة لا اسم منصة مكتوبًا في الكود", () => {
    expect(reportBrandLine("جمعية الخير")).toBe("جمعية الخير — تقرير داخلي رسمي");
    expect(reportAuthor("جمعية الخير")).toBe("جمعية الخير");
    expect(reportFooterLine("جمعية الخير", "سجل تدقيق داخلي مفلتر")).toBe(
      "جمعية الخير • سجل تدقيق داخلي مفلتر"
    );
  });
  it("اسم فارغ يسقط إلى اسم عام محايد", () => {
    expect(reportBrandLine("  ")).toBe("منصة الدعم — تقرير داخلي رسمي");
    expect(reportAuthor("")).toBe("منصة الدعم");
  });
});

describe("ألوان التقارير من لون الجهة", () => {
  it("مشتقة من سلّم brand: الترويسة 700 والعنوان 900 والملخص 50 والحد 200، وكلها قابلة للقراءة (≥4.5) على الأبيض للنص", async () => {
    const { reportStyleColors } = await import("./reportBrand");
    const { brandScale, contrastRatio } = await import("@shared/orgColors");
    const scale = brandScale("#7A1F2B");
    const colors = reportStyleColors("#7A1F2B");
    expect(colors).toEqual({
      brand: scale[700],
      heading: scale[900],
      summaryBackground: scale[50],
      summaryBorder: scale[200],
    });
    expect(contrastRatio(colors.brand, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.heading, colors.summaryBackground)).toBeGreaterThanOrEqual(4.5);
  });
  it("لون غير صالح يسقط إلى المحايد بدل الانهيار", async () => {
    const { reportStyleColors } = await import("./reportBrand");
    expect(() => reportStyleColors("not-a-color")).not.toThrow();
  });
});
