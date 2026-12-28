import { z } from "zod";
import { ROLES, ROLE_LABELS_AR, type Role } from "./permissions";

/**
 * ملف هوية الجهة: المنصة عامة، والهوية بيانات في config/organization.json،
 * فلا نصوص في الكود. الخادم يحمّله عند الإقلاع ويفشل بوضوح إن كان فاسدًا، والواجهة تقرؤه عبر organization.profile.
 * اللون #RRGGBB صارم لأنه يُحقن في <style> قبل أن تصل الواجهة (فلا مكان لأي حرف آخر).
 */
const nonEmpty = z.string().trim().min(1);
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "اللون يجب أن يكون بصيغة #RRGGBB");
/** شعار: مسار من جذر الموقع (/brand/..) أو https. لا http ولا data: ولا // ولا javascript:. */
const SAFE_PATH = /^\/(?!\/)[^\s"'<>\\]+$/;
const SAFE_HTTPS = /^https:\/\/[^\s"'<>\\]+$/;
const assetUrl = z
  .string()
  .refine(
    value => SAFE_PATH.test(value) || SAFE_HTTPS.test(value),
    "رابط الشعار يجب أن يبدأ بـ / أو https://"
  );
const pageUrl = z
  .string()
  .refine(
    value => SAFE_PATH.test(value) || SAFE_HTTPS.test(value),
    "رابط الصفحة يجب أن يبدأ بـ / أو https://"
  );

/**
 * مصطلحات المؤسسة: تسميات عرض فقط لا تغيّر أي صلاحية ولا قاعدة. عربية حصرًا (حروف عربية وأرقام وعلامات ترقيم أساسية، بلا لاتينية ولا وسوم)،
 * ولا بد من حرف عربي واحد على الأقل. غيابها يعني الاحتياط المحايد (resolveOrganizationTerms).
 */
const ARABIC_TERM = new RegExp(
  String.raw`^(?=.*\p{Script=Arabic})[\p{Script=Arabic}\p{M}\d٠-٩\s()\-–/،؛.:؟]+$`,
  "u"
);
const termAr = z
  .string()
  .trim()
  .min(1, "المصطلح لا يكون فارغًا")
  .max(60, "المصطلح أطول من 60 حرفًا")
  .regex(ARABIC_TERM, "المصطلح بالعربية فقط (بلا حروف لاتينية أو رموز)");
const roleTerms = z
  .object(
    Object.fromEntries(ROLES.map(role => [role, termAr.optional()])) as Record<
      Role,
      z.ZodOptional<typeof termAr>
    >
  )
  .strict();
// أُلغيت «تسمية التصويت» (voteAr) من المصطلحات كليًا؛ المخطط صارم فيرفض المفتاح في أي تعديل جديد.
export const organizationTermsSchema = z
  .object({ roles: roleTerms.optional(), committeeAr: termAr.optional() })
  .strict();
export type OrganizationTerms = z.infer<typeof organizationTermsSchema>;

/**
 * مفاتيح مصطلحات أُلغيت (voteAr). صف قاعدة أو ملف هوية حُفظ قبل الإلغاء قد يحملها، فتُحذف عند القراءة فقط
 * كي لا يُرفض الباقي كله بسبب المخطط الصارم. الإدخال الجديد (organization.updateTerms) يبقى يرفضها.
 */
const RETIRED_TERM_KEYS = ["voteAr"] as const;
export function withoutRetiredTerms(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const key of RETIRED_TERM_KEYS) delete copy[key];
  return copy;
}

export const organizationProfileSchema = z
  .object({
    /** اسم المنصة نفسها (مثل «استحقاق»)، يظهر في عنوان المتصفح واسم التطبيق على الشاشة الرئيسية بجانب اسم الجهة. اختياري: بدونه اسم الجهة وحده. */
    platformNameAr: termAr.optional(),
    nameAr: nonEmpty,
    nameEn: nonEmpty,
    shortNameAr: nonEmpty,
    logos: z.object({ horizontal: assetUrl, square: assetUrl, banner: assetUrl }).strict(),
    colors: z
      .object({
        primary: hexColor,
        accent: hexColor,
        surface: hexColor,
        text: hexColor,
        action: hexColor,
      })
      .strict(),
    contact: z
      .object({ email: z.string().trim().email(), phone: nonEmpty, regionAr: nonEmpty })
      .strict(),
    license: z.object({ authorityAr: nonEmpty, number: nonEmpty, dateHijri: nonEmpty }).strict(),
    website: z
      .string()
      .url()
      .refine(value => value.startsWith("https://"), "الموقع يجب أن يكون https"),
    /** سياسة الخصوصية التي تكتبها الجهة لمتقدميها (docs/privacy.md). اختيارية: بلا رابط لا يظهر شيء. */
    privacyUrl: pageUrl.optional(),
    terms: organizationTermsSchema.optional(),
  })
  .strict();

export type OrganizationProfile = z.infer<typeof organizationProfileSchema>;
export type OrganizationColors = OrganizationProfile["colors"];

/** كل حقول الملف هوية عامة لا سرّ فيها، لكن الإسقاط صريح كي لا يتسرب حقل يُضاف لاحقًا إلى الملف دون قرار. */
export function publicOrganizationProfile(profile: OrganizationProfile): OrganizationProfile {
  const {
    platformNameAr,
    nameAr,
    nameEn,
    shortNameAr,
    logos,
    colors,
    contact,
    license,
    website,
    privacyUrl,
    terms,
  } = profile;
  return {
    ...(platformNameAr ? { platformNameAr } : {}),
    nameAr,
    nameEn,
    shortNameAr,
    logos: { ...logos },
    colors: { ...colors },
    contact: { ...contact },
    license: { ...license },
    website,
    ...(privacyUrl ? { privacyUrl } : {}),
    ...(terms
      ? { terms: { ...terms, ...(terms.roles ? { roles: { ...terms.roles } } : {}) } }
      : {}),
  };
}

/** دمج طبقتين من المصطلحات: العليا تغلب لكل مفتاح دور على حدة؛ الناتج undefined إن لم يبقَ شيء. */
export function mergeOrganizationTerms(
  base: OrganizationTerms | undefined,
  overlay: OrganizationTerms | undefined
): OrganizationTerms | undefined {
  const roles = { ...base?.roles, ...overlay?.roles };
  const committeeAr = overlay?.committeeAr ?? base?.committeeAr;
  const merged: OrganizationTerms = {
    ...(Object.keys(roles).length ? { roles } : {}),
    ...(committeeAr ? { committeeAr } : {}),
  };
  return Object.keys(merged).length ? merged : undefined;
}

export const DEFAULT_COMMITTEE_TERM_AR = "اللجنة";
export type ResolvedOrganizationTerms = { roles: Record<Role, string>; committeeAr: string };

/** المصطلحات الفعلية للعرض: لكل دور تسمية دائمًا (الاحتياط ROLE_LABELS_AR) ولا اسم جهة مكتوب في الاحتياط. */
export function resolveOrganizationTerms(
  terms: OrganizationTerms | undefined
): ResolvedOrganizationTerms {
  return {
    roles: { ...ROLE_LABELS_AR, ...terms?.roles },
    committeeAr: terms?.committeeAr ?? DEFAULT_COMMITTEE_TERM_AR,
  };
}

/** متغيرات --org-* بصيغة تُوضع داخل :root{…}. القيم مضمونة #RRGGBB بحكم المخطط. */
export function organizationCssVariables(colors: OrganizationColors): string {
  return `--org-primary:${colors.primary};--org-accent:${colors.accent};--org-surface:${colors.surface};--org-text:${colors.text};--org-action:${colors.action}`;
}
