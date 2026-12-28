/**
 * إعداد اختبارات الواجهة: خطاف الهوية يعيد ملف الجهة الافتراضي (config/organization.json) بلا استعلام شبكي،
 * فلا يحتاج كل اختبار صفحة إلى محاكاة organization.profile. اختبار الخطاف نفسه يستعمل vi.importActual.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { vi } from "vitest";

vi.mock("@/hooks/useOrganization", async () => {
  const profile = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, "../../../config/organization.json"), "utf8")
  );
  const { resolveOrganizationTerms } = await import("@shared/organization");
  const terms = resolveOrganizationTerms(profile.terms);
  return {
    useOrganization: () => profile,
    useOrganizationTerms: () => terms,
    NEUTRAL_ORGANIZATION: profile,
  };
});
