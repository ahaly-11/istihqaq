import {
  organizationProfileSchema,
  resolveOrganizationTerms,
  type OrganizationProfile,
  type ResolvedOrganizationTerms,
} from "@shared/organization";
import { trpc } from "@/lib/trpc";

/**
 * هوية الجهة للواجهة. المصدر: الخادم يحقن الملف العام في الصفحة (<script id="org-profile">)
 * فيكون جاهزًا عند أول رسم بلا طلب ولا وميض، وإلا فاستعلام organization.profile المخزَّن دائمًا.
 * قبل الوصول يُعرض اسم عام محايد بلا شعار ولا بيانات تواصل (لا هوية جهة مكتوبة في الكود).
 * الألوان الاحتياطية رماديات slate محايدة (لا لون جهة): تُستعمل فقط حين لا يصل الملف (خطأ شبكة)، وألوان الواجهة الفعلية تأتي من متغيرات
 * --org-* في index.css ثم من الملف العام. السلوك الاحتياطي: الاسم العام + هذه الرماديات + بلا شعار ولا تواصل.
 */
export const NEUTRAL_ORGANIZATION: OrganizationProfile = {
  nameAr: "منصة الدعم",
  nameEn: "",
  shortNameAr: "منصة الدعم",
  logos: { horizontal: "", square: "", banner: "" },
  colors: {
    primary: "#475569",
    accent: "#64748b",
    surface: "#f8fafc",
    text: "#334155",
    action: "#475569",
  },
  contact: { email: "", phone: "", regionAr: "" },
  license: { authorityAr: "", number: "", dateHijri: "" },
  website: "https://example.invalid",
};

function embeddedProfile(): OrganizationProfile | undefined {
  try {
    const raw =
      typeof document === "undefined" ? null : document.getElementById("org-profile")?.textContent;
    if (!raw) return undefined;
    const parsed = organizationProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function useOrganization(): OrganizationProfile {
  // دالة لا قيمتها: تُحلَّل الهوية المضمّنة (JSON وzod) مرة عند إنشاء الاستعلام، لا في كل رسم لكل مكوّن يستعمل الهوية.
  const query = trpc.organization.profile.useQuery(undefined, {
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    initialData: embeddedProfile,
  });
  return query.data ?? NEUTRAL_ORGANIZATION;
}

/**
 * مصطلحات المؤسسة المحلولة: تسمية لكل دور واسم اللجنة من organization.profile.terms، وإلا الاحتياط المحايد (ROLE_LABELS_AR، «اللجنة»).
 * تستعملها شاشات العرض بدل تسميات مكتوبة؛ لا اسم جهة في الاحتياط. (أُلغيت تسمية التصويت.)
 */
export function useOrganizationTerms(): ResolvedOrganizationTerms {
  return resolveOrganizationTerms(useOrganization().terms);
}
