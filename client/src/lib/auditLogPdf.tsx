import notoNaskhArabicUrl from "@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff?url";
import { Document, Font, Page, StyleSheet, Text, View, pdf } from "@react-pdf/renderer";
import {
  reportAuthor,
  reportBrandLine,
  reportFooterLine,
  reportStyleColors,
} from "@/lib/reportBrand";

// الخط العربي مضمّن في الحزمة ويُقدَّم من /assets (لا خدمة خارجية ولا Google). WOFF لا WOFF2: تقسيم WOFF2 يفشل في fontkit.
// هذه المجموعة عربية فقط؛ الأرقام اللاتينية والرموز (— • : .) تسقط تلقائيًا إلى Helvetica المدمج في react-pdf.
Font.register({ family: "NotoNaskhArabic", src: notoNaskhArabicUrl });

/** علامات الاتجاه التي يُدرجها toLocaleString("ar-SA") ولا رسم لها في الخطوط المضمّنة. */
const BIDI_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** تاريخ ووقت عربي صالح للطباعة في PDF: بلا علامات اتجاه تظهر مربعات أو فراغات. */
export function pdfDateTime(value: string) {
  return (
    new Date(value)
      // الميلادي كما في الشاشات؛ التقويم المبدئي لـ ar-SA هجري.
      .toLocaleString("ar-SA-u-ca-gregory", { timeZone: "Asia/Riyadh" })
      .replace(BIDI_MARKS, "")
  );
}

export type ShareableAuditLog = {
  generatedAt: string;
  filters: { timeRangeLabel: string; referenceCode?: string; eventTypeLabel?: string };
  summary: { matchedEvents: number; preDisbursementApprovals: number; systemEvents: number };
  items: Array<{
    scope: string;
    eventLabel: string;
    message: string;
    createdAt: string;
    referenceCode?: string | null;
    actorName: string;
  }>;
};

/** أنماط التقرير؛ ألوان الجهة (الترويسة والعناوين والملخص) من primaryColor، والباقي رماديات محايدة. */
export const buildAuditLogStyles = (primaryColor?: string) => {
  const brand = reportStyleColors(primaryColor);
  return StyleSheet.create({
    page: {
      padding: 34,
      fontFamily: "NotoNaskhArabic",
      fontSize: 10,
      color: "#0f172a",
      direction: "rtl",
    },
    brand: { color: brand.brand, fontSize: 12, textAlign: "right" },
    title: { fontSize: 22, marginTop: 10, textAlign: "right" },
    subtitle: { color: "#475569", fontSize: 10, lineHeight: 1.7, marginTop: 7, textAlign: "right" },
    summary: {
      backgroundColor: brand.summaryBackground,
      borderColor: brand.summaryBorder,
      borderWidth: 1,
      borderRadius: 8,
      marginTop: 16,
      padding: 10,
    },
    heading: { color: brand.heading, fontSize: 14, marginTop: 18, textAlign: "right" },
    event: { borderColor: "#cbd5e1", borderWidth: 1, borderRadius: 8, marginTop: 8, padding: 9 },
    label: { color: "#475569", fontSize: 8, textAlign: "right" },
    body: { lineHeight: 1.7, marginTop: 3, textAlign: "right" },
    note: {
      backgroundColor: "#f8fafc",
      borderColor: "#e2e8f0",
      borderWidth: 1,
      borderRadius: 8,
      color: "#475569",
      fontSize: 9,
      lineHeight: 1.7,
      marginTop: 18,
      padding: 9,
      textAlign: "right",
    },
    footer: {
      bottom: 24,
      color: "#64748b",
      fontSize: 8,
      left: 34,
      position: "absolute",
      right: 34,
      textAlign: "center",
    },
  });
};

export function auditLogPdfSummary(data: ShareableAuditLog) {
  return `${data.summary.matchedEvents} حدث مطابق؛ ${data.summary.preDisbursementApprovals} اعتماد قبل الصرف؛ ${data.summary.systemEvents} حدث حوكمة أو حسابات.`;
}

export function AuditLogPdf({
  data,
  organizationName,
  primaryColor,
}: {
  data: ShareableAuditLog;
  organizationName?: string;
  primaryColor?: string;
}) {
  const styles = buildAuditLogStyles(primaryColor);
  return (
    <Document
      title="تقرير سجل التدقيق المفلتر"
      author={reportAuthor(organizationName)}
      subject="سجل حوكمة داخلي"
    >
      <Page size="A4" style={styles.page}>
        <Text style={styles.brand}>{reportBrandLine(organizationName)}</Text>
        <Text style={styles.title}>تقرير سجل التدقيق المفلتر</Text>
        <Text style={styles.subtitle}>
          تقرير تولّد من المرشحات الحالية ويعرض الأحداث المطابقة فقط.
        </Text>
        <View style={styles.summary}>
          <Text style={styles.body}>{auditLogPdfSummary(data)}</Text>
          <Text style={styles.body}>الفترة: {data.filters.timeRangeLabel}</Text>
          <Text style={styles.body}>مرجع الطلب: {data.filters.referenceCode || "كل الطلبات"}</Text>
          <Text style={styles.body}>نوع الحدث: {data.filters.eventTypeLabel || "كل الأنواع"}</Text>
          <Text style={styles.body}>وقت التوليد: {pdfDateTime(data.generatedAt)}</Text>
        </View>
        <Text style={styles.heading}>الأحداث المطابقة</Text>
        {data.items.map((item, index) => (
          <View key={`${item.eventLabel}-${item.createdAt}-${index}`} style={styles.event}>
            <Text style={styles.label}>
              {item.scope}
              {item.referenceCode ? ` — ${item.referenceCode}` : ""}
            </Text>
            <Text style={styles.body}>{item.eventLabel}</Text>
            <Text style={styles.body}>{item.message}</Text>
            <Text style={styles.label}>
              الفاعل: {item.actorName} — {pdfDateTime(item.createdAt)}
            </Text>
          </View>
        ))}
        <View style={styles.note}>
          <Text>
            تنبيه نطاق: لا يتضمن هذا التقرير بيانات بنكية أو بيانات حساب أو أوامر صرف أو دفعات أو
            تحويلات. لا يجيز التقرير تنفيذًا ماليًا أو تكاملًا خارجيًا.
          </Text>
        </View>
        <Text style={styles.footer}>
          {reportFooterLine(organizationName, "سجل تدقيق داخلي مفلتر")}
        </Text>
      </Page>
    </Document>
  );
}

export async function downloadAuditLogPdf(
  data: ShareableAuditLog,
  organizationName?: string,
  primaryColor?: string
) {
  const blob = await pdf(
    <AuditLogPdf data={data} organizationName={organizationName} primaryColor={primaryColor} />
  ).toBlob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "تقرير-سجل-التدقيق-المفلتر.pdf";
  link.click();
  URL.revokeObjectURL(url);
}
