import { describe, expect, it } from "vitest";
import { policyComparisonToMarkdown } from "./policyComparisonExport";

describe("تصدير تقرير مقارنة السياسة", () => {
  it("ينتج تقرير Markdown عربيًا خاليًا من بيانات الطلب والصرف", () => {
    const report = policyComparisonToMarkdown({
      baseline: { versionNumber: 1, status: "published", changeSummary: "نسخة مرجعية" },
      comparison: { versionNumber: 2, status: "draft", changeSummary: "مسودة للمقارنة" },
      summary: { additions: 1, modifications: 1, removals: 0 },
      changes: [
        {
          section: "المنفعة والسقف",
          label: "قاعدة المنفعة",
          before: "لا توجد قاعدة منفعة",
          after: "السقف 12800",
          kind: "added",
        },
      ],
    });
    expect(report).toContain("# تقرير مقارنة إصدارات سياسة الدعم");
    expect(report).toContain("النسخة المقارنة:** 2");
    expect(report).toContain("السقف 12800");
    expect(report).toContain("لا يتضمن بيانات متقدمين");
    expect(report).not.toContain("تحويل مالي");
  });
});
