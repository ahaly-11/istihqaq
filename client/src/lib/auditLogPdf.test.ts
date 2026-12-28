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

import {
  AuditLogPdf,
  auditLogPdfSummary,
  pdfDateTime,
  type ShareableAuditLog,
} from "./auditLogPdf";

const sample: ShareableAuditLog = {
  generatedAt: "2026-08-25T12:00:00.000Z",
  filters: { timeRangeLabel: "آخر 7 أيام", referenceCode: "SUP-2026-ABC1234" },
  summary: { matchedEvents: 1, preDisbursementApprovals: 0, systemEvents: 1 },
  items: [
    {
      scope: "حوكمة المنصة",
      eventLabel: "تفويض تصميم",
      message: "لا تنفيذ.",
      createdAt: "2026-08-25T12:00:00.000Z",
      referenceCode: "SUP-2026-ABC1234",
      actorName: "مسؤول",
    },
  ],
};

describe("ملخص PDF لسجل التدقيق", () => {
  it("يلخص المطابقات من دون تضمين أي حقول مالية أو مصرفية", () => {
    const summary = auditLogPdfSummary(sample);
    expect(summary).toContain("1 حدث مطابق");
    expect(summary).not.toMatch(/bankAccount|iban|paymentId|transferId|disbursementId/i);
  });
});

describe("خط PDF العربي المضمّن", () => {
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
    const buffer = await renderToBuffer(
      createElement(AuditLogPdf, { data: sample }) as Parameters<typeof renderToBuffer>[0]
    );
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const raw = buffer.toString("latin1");
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoNaskhArabic-Regular/);
    // مجموعة واحدة للخط العربي (لا تكرار لكل سطر) مع Helvetica للأرقام والرموز اللاتينية.
    expect(raw.match(/\/Subtype \/Type0/g)).toHaveLength(1);
  }, 30_000);

  it("يزيل علامات الاتجاه من التاريخ العربي حتى لا تظهر مربعات في PDF", () => {
    // الوقت بتوقيت الرياض أيًا كان توقيت الجهاز.
    const raw = new Date(sample.generatedAt).toLocaleString("ar-SA-u-ca-gregory", {
      timeZone: "Asia/Riyadh",
    });
    const printed = pdfDateTime(sample.generatedAt);
    expect(printed).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    expect(printed).toBe(raw.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""));
    expect(printed.length).toBeGreaterThan(0);
  });
});

describe("ألوان PDF سجل التدقيق تتبع لون الجهة", () => {
  it("لون الجهة المختلف يغيّر ألوان الترويسة والعنوان والملخص، ولا أثر للأخضر المكتوب", async () => {
    const { buildAuditLogStyles } = await import("./auditLogPdf");
    const { reportStyleColors } = await import("./reportBrand");
    const styles = buildAuditLogStyles("#7A1F2B");
    const colors = reportStyleColors("#7A1F2B");
    expect(styles.brand.color).toBe(colors.brand);
    expect(styles.heading.color).toBe(colors.heading);
    expect(styles.summary.backgroundColor).toBe(colors.summaryBackground);
    expect(styles.summary.borderColor).toBe(colors.summaryBorder);
    expect(JSON.stringify(styles)).not.toMatch(/047857|ecfdf5|a7f3d0|065f46/i);
    expect(buildAuditLogStyles("#2C4A8A")).not.toEqual(styles);
  });
});
