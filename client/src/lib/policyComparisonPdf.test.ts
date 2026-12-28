import React, { createElement } from "react";
import { Font, renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it, vi } from "vitest";

// في المتصفح يعطي Vite رابط /assets للملف؛ هنا نعطي react-pdf مسار الملف نفسه من الحزمة المثبتة.
vi.mock(
  "@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff?url",
  async () => {
    const { fileURLToPath } = await import("node:url");
    return {
      default: fileURLToPath(
        new URL(
          "../../../node_modules/@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff",
          import.meta.url
        )
      ),
    };
  }
);

import { PolicyComparisonPdf, policyComparisonPdfSummary } from "./policyComparisonPdf";
import type { ShareablePolicyComparison } from "./policyComparisonExport";

const sample: ShareablePolicyComparison = {
  baseline: { versionNumber: 1, status: "published", changeSummary: "مرجع" },
  comparison: { versionNumber: 2, status: "draft", changeSummary: "مسودة" },
  summary: { additions: 1, modifications: 2, removals: 0 },
  changes: [],
};

describe("قالب PDF الرسمي لمقارنة السياسة", () => {
  it("يبني ملخصًا رسميًا من أرقام الإصدارات والفروقات فقط", () => {
    const summary = policyComparisonPdfSummary(sample);
    expect(summary).toContain("النسخة 1 مقارنة بالنسخة 2");
    expect(summary).toContain("2 تغيير");
    expect(summary).not.toContain("بيانات بنكية");
  });

  it("يسجّل NotoNaskhArabic من ملف WOFF في الحزمة لا من تخزين خارجي", () => {
    const sources = (
      Font.getRegisteredFonts() as Record<string, { sources: Array<{ src: string }> }>
    ).NotoNaskhArabic.sources.map(source => source.src);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatch(/noto-naskh-arabic-arabic-400-normal\.woff$/);
    expect(sources[0]).not.toMatch(/^https?:\/\//); // مسار ملف مضمّن لا رابط خارجي
  });

  it("يولّد ملف PDF فعليًا بالنص العربي ويضمّن الخط", async () => {
    // إعداد vitest بلا إضافة React، فيُحوَّل JSX إلى React.createElement ويلزم React عامًا.
    vi.stubGlobal("React", React);
    const data = {
      ...sample,
      changes: [
        {
          section: "المعايير",
          kind: "changed",
          label: "حد الدخل",
          before: "3000 ريال",
          after: "3500 ريال",
        },
      ],
    } as ShareablePolicyComparison;
    const buffer = await renderToBuffer(
      createElement(PolicyComparisonPdf, { data }) as Parameters<typeof renderToBuffer>[0]
    );
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(buffer.toString("latin1")).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoNaskhArabic-Regular/);
  }, 30_000);
});

describe("ألوان PDF مقارنة السياسة تتبع لون الجهة", () => {
  it("لون الجهة المختلف يغيّر ألوان الترويسة والعنوان والملخص، ولا أثر للأخضر المكتوب", async () => {
    const { buildPolicyComparisonStyles } = await import("./policyComparisonPdf");
    const { reportStyleColors } = await import("./reportBrand");
    const styles = buildPolicyComparisonStyles("#7A1F2B");
    const colors = reportStyleColors("#7A1F2B");
    expect(styles.brand.color).toBe(colors.brand);
    expect(styles.heading.color).toBe(colors.heading);
    expect(styles.summary.backgroundColor).toBe(colors.summaryBackground);
    expect(styles.summary.borderColor).toBe(colors.summaryBorder);
    expect(JSON.stringify(styles)).not.toMatch(/047857|ecfdf5|a7f3d0|065f46/i);
  });
});
