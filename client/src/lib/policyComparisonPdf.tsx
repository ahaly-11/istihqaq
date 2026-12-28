import notoNaskhArabicUrl from "@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff?url";
import { Document, Font, Page, StyleSheet, Text, View, pdf } from "@react-pdf/renderer";
import type { ShareablePolicyComparison } from "./policyComparisonExport";
import {
  reportAuthor,
  reportBrandLine,
  reportFooterLine,
  reportStyleColors,
} from "@/lib/reportBrand";

// الخط العربي مضمّن في الحزمة ويُقدَّم من /assets (لا خدمة خارجية ولا Google). WOFF لا WOFF2: تقسيم WOFF2 يفشل في fontkit.
// هذه المجموعة عربية فقط؛ الأرقام اللاتينية والرموز (— : .) تسقط تلقائيًا إلى Helvetica المدمج في react-pdf.
Font.register({ family: "NotoNaskhArabic", src: notoNaskhArabicUrl });

/** أنماط التقرير؛ ألوان الجهة (الترويسة والعناوين والملخص) من primaryColor، والباقي رماديات محايدة. */
export const buildPolicyComparisonStyles = (primaryColor?: string) => {
  const brand = reportStyleColors(primaryColor);
  return StyleSheet.create({
    page: {
      padding: 34,
      fontFamily: "NotoNaskhArabic",
      fontSize: 11,
      color: "#0f172a",
      direction: "rtl",
    },
    brand: { color: brand.brand, fontSize: 12, textAlign: "right" },
    title: { fontSize: 23, marginTop: 10, textAlign: "right" },
    subtitle: { color: "#475569", fontSize: 10, lineHeight: 1.7, marginTop: 7, textAlign: "right" },
    summary: {
      backgroundColor: brand.summaryBackground,
      borderColor: brand.summaryBorder,
      borderWidth: 1,
      borderRadius: 8,
      marginTop: 18,
      padding: 10,
    },
    heading: { color: brand.heading, fontSize: 14, marginTop: 18, textAlign: "right" },
    change: { borderColor: "#cbd5e1", borderWidth: 1, borderRadius: 8, marginTop: 10, padding: 10 },
    label: { color: "#475569", fontSize: 9, textAlign: "right" },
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

const kind = { added: "إضافة", removed: "حذف", changed: "تغيير" } as const;

export function policyComparisonPdfSummary(data: ShareablePolicyComparison) {
  return `النسخة ${data.baseline.versionNumber} مقارنة بالنسخة ${data.comparison.versionNumber}: ${data.summary.additions} إضافة، ${data.summary.modifications} تغيير، ${data.summary.removals} حذف.`;
}

export function PolicyComparisonPdf({
  data,
  organizationName,
  primaryColor,
}: {
  data: ShareablePolicyComparison;
  organizationName?: string;
  primaryColor?: string;
}) {
  const styles = buildPolicyComparisonStyles(primaryColor);
  return (
    <Document
      title="تقرير مقارنة إصدارات سياسة الدعم"
      author={reportAuthor(organizationName)}
      subject="فروقات السياسة والمنفعة فقط"
    >
      <Page size="A4" style={styles.page}>
        <Text style={styles.brand}>{reportBrandLine(organizationName)}</Text>
        <Text style={styles.title}>تقرير مقارنة إصدارات سياسة الدعم</Text>
        <Text style={styles.subtitle}>
          وثيقة مقارنة إدارية. تعرض فروقات السياسة والمنفعة وضوابطها فقط.
        </Text>
        <View style={styles.summary}>
          <Text style={styles.body}>{policyComparisonPdfSummary(data)}</Text>
          <Text style={styles.body}>
            النسخة المرجعية: {data.baseline.versionNumber} —{" "}
            {data.baseline.changeSummary || "لا يوجد ملخص تغيير."}
          </Text>
          <Text style={styles.body}>
            النسخة المقارنة: {data.comparison.versionNumber} —{" "}
            {data.comparison.changeSummary || "لا يوجد ملخص تغيير."}
          </Text>
        </View>
        <Text style={styles.heading}>الفروقات المسجلة</Text>
        {data.changes.map((change, index) => (
          <View key={`${change.section}-${change.label}-${index}`} style={styles.change}>
            <Text style={styles.label}>
              {change.section} — {kind[change.kind]}
            </Text>
            <Text style={styles.body}>{change.label}</Text>
            <Text style={styles.label}>قبل</Text>
            <Text style={styles.body}>{change.before}</Text>
            <Text style={styles.label}>بعد</Text>
            <Text style={styles.body}>{change.after}</Text>
          </View>
        ))}
        <View style={styles.note}>
          <Text>
            تنبيه نطاق: لا يتضمن هذا التقرير بيانات متقدمين أو بيانات بنكية، ولا يمثل قرار أهلية أو
            اقتراح منفعة أو أمر صرف أو تحويلًا ماليًا.
          </Text>
        </View>
        <Text style={styles.footer}>
          {reportFooterLine(organizationName, "تقرير مقارنة سياسة داخلي")}
        </Text>
      </Page>
    </Document>
  );
}

export async function downloadPolicyComparisonPdf(
  data: ShareablePolicyComparison,
  organizationName?: string,
  primaryColor?: string
) {
  const blob = await pdf(
    <PolicyComparisonPdf
      data={data}
      organizationName={organizationName}
      primaryColor={primaryColor}
    />
  ).toBlob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `تقرير-مقارنة-سياسة-${data.baseline.versionNumber}-إلى-${data.comparison.versionNumber}.pdf`;
  link.click();
  URL.revokeObjectURL(url);
}
