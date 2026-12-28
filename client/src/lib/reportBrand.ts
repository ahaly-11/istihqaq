/** هوية التقارير المطبوعة: الاسم يأتي من ملف الجهة (useOrganization) ويُمرَّر إلى مولّدات PDF، لا يُكتب في الكود. */
import { brandScale } from "@shared/orgColors";

const GENERIC_NAME = "منصة الدعم";
const NEUTRAL_PRIMARY = "#475569";
const clean = (name: string | undefined) => name?.trim() || GENERIC_NAME;

export const reportAuthor = (organizationName: string | undefined) => clean(organizationName);
export const reportFooterLine = (organizationName: string | undefined, label: string) =>
  `${clean(organizationName)} • ${label}`;
export const reportBrandLine = (organizationName: string | undefined) =>
  `${clean(organizationName)} — تقرير داخلي رسمي`;

/**
 * ألوان التقارير المطبوعة من اللون الأساسي للجهة (أنماط react-pdf لا تقرأ متغيرات CSS، فتُحسب من السلّم نفسه في shared/orgColors):
 * الترويسة brand-700 والعنوان brand-900 والملخص brand-50 وحده brand-200. لون غير صالح يسقط إلى الافتراضي المحايد بدل الانهيار.
 */
export function reportStyleColors(primary: string | undefined) {
  let scale: ReturnType<typeof brandScale>;
  try {
    scale = brandScale(primary ?? "");
  } catch {
    scale = brandScale(NEUTRAL_PRIMARY);
  }
  return {
    brand: scale[700],
    heading: scale[900],
    summaryBackground: scale[50],
    summaryBorder: scale[200],
  };
}
