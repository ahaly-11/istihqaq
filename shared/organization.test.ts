import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  organizationProfileSchema,
  organizationTermsSchema,
  publicOrganizationProfile,
  organizationCssVariables,
  mergeOrganizationTerms,
  resolveOrganizationTerms,
  withoutRetiredTerms,
} from "./organization";
import { ROLES, ROLE_LABELS_AR } from "./permissions";

const defaultProfile = JSON.parse(
  readFileSync(new URL("../config/organization.json", import.meta.url), "utf8")
) as unknown;

describe("ملف الجهة (shared/organization.ts)", () => {
  it("الملف الافتراضي config/organization.json صالح ويحمل هوية الجهة النموذجية (من المرجع)", () => {
    const profile = organizationProfileSchema.parse(defaultProfile);
    expect(profile.nameAr).toBe("جمعية النموذج الخيرية");
    expect(profile.nameEn).toBe("Sample Charity Association");
    expect(profile.shortNameAr).toBe("جمعية النموذج");
    expect(profile.colors).toEqual({
      primary: "#2C4A8A",
      accent: "#8FA8E0",
      surface: "#F1F4FD",
      text: "#24407A",
      action: "#2F4FA8",
    });
    expect(profile.contact).toEqual({
      email: "info@example.org",
      phone: "0500000000",
      regionAr: "المنطقة النموذجية",
    });
    expect(profile.license).toEqual({
      authorityAr: "الجهة المشرفة النموذجية",
      number: "0000",
      dateHijri: "0000/00/00",
    });
    expect(profile.website).toBe("https://example.org");
  });

  it("يرفض لونًا ليس #RRGGBB (لا اختصار ثلاثي ولا اسم لون ولا حقن CSS)", () => {
    const base = defaultProfile as { colors: Record<string, string> };
    for (const bad of [
      "#fff",
      "red",
      "#12345G",
      "#2C4A8A;}</style><script>",
      "rgb(1,2,3)",
      "2C4A8A",
    ]) {
      const result = organizationProfileSchema.safeParse({
        ...base,
        colors: { ...base.colors, primary: bad },
      });
      expect(result.success, bad).toBe(false);
    }
  });

  it("يرفض حقلًا ناقصًا أو اسمًا فارغًا أو شعارًا برابط غير آمن", () => {
    const base = defaultProfile as Record<string, any>;
    const { nameAr: _omit, ...withoutName } = base;
    expect(organizationProfileSchema.safeParse(withoutName).success).toBe(false);
    expect(organizationProfileSchema.safeParse({ ...base, shortNameAr: "  " }).success).toBe(false);
    for (const bad of [
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "//evil.example/x.png",
      "http://insecure.example/x.png",
      "",
    ]) {
      expect(
        organizationProfileSchema.safeParse({ ...base, logos: { ...base.logos, horizontal: bad } })
          .success,
        bad
      ).toBe(false);
    }
    expect(
      organizationProfileSchema.safeParse({
        ...base,
        logos: { ...base.logos, horizontal: "https://cdn.example/logo.png" },
      }).success
    ).toBe(true);
  });

  it("يرفض حقولًا زائدة حتى لا تمر إعدادات غير مفهومة بصمت", () => {
    expect(
      organizationProfileSchema.safeParse({ ...(defaultProfile as object), secretKey: "x" }).success
    ).toBe(false);
  });

  it("الإسقاط العام يحمل حقول الهوية فقط", () => {
    const profile = organizationProfileSchema.parse(defaultProfile);
    expect(Object.keys(publicOrganizationProfile(profile)).sort()).toEqual([
      "colors",
      "contact",
      "license",
      "logos",
      "nameAr",
      "nameEn",
      "platformNameAr",
      "shortNameAr",
      "website",
    ]);
  });

  it("رابط سياسة الخصوصية اختياري، ومساره من الموقع نفسه أو https، ويصل إلى الواجهة", () => {
    const withPrivacy = (privacyUrl: string) =>
      organizationProfileSchema.safeParse({ ...(defaultProfile as object), privacyUrl });
    const parsed = withPrivacy("https://example.org/privacy");
    expect(parsed.success && publicOrganizationProfile(parsed.data).privacyUrl).toBe(
      "https://example.org/privacy"
    );
    expect(withPrivacy("/privacy.html").success).toBe(true);
    for (const unsafe of ["javascript:alert(1)", "http://example.org", "//evil.example", ""])
      expect(withPrivacy(unsafe).success, unsafe).toBe(false);
  });

  it("يولّد متغيرات CSS للألوان الخمسة", () => {
    const profile = organizationProfileSchema.parse(defaultProfile);
    expect(organizationCssVariables(profile.colors)).toBe(
      "--org-primary:#2C4A8A;--org-accent:#8FA8E0;--org-surface:#F1F4FD;--org-text:#24407A;--org-action:#2F4FA8"
    );
  });
});

describe("مصطلحات المؤسسة", () => {
  const base = defaultProfile as Record<string, unknown>;

  it("المخطط يقبل ملفًا بلا terms (اختياري) وبـ terms صالحة", () => {
    expect(organizationProfileSchema.safeParse(base).success).toBe(true);
    const withTerms = organizationProfileSchema.safeParse({
      ...base,
      terms: { roles: { committee_member: "عضو مجلس الإدارة" }, committeeAr: "مجلس الإدارة" },
    });
    expect(withTerms.success).toBe(true);
  });

  it("المخطط صارم: لا دور مجهول ولا حقل زائد ولا فارغ ولا نص بحروف لاتينية ولا طويل", () => {
    const bad: unknown[] = [
      { roles: { not_a_role: "س" } },
      { extra: "س" },
      { committeeAr: "   " },
      // أُلغيت «تسمية التصويت»، فالمفتاح مرفوض ولو كان عربيًا صالحًا.
      { voteAr: "تصويت المجلس" },
      { roles: { auditor: "Auditor" } },
      { roles: { auditor: "مدقق <b>" } },
      { committeeAr: "ا".repeat(61) },
      { committeeAr: "123" },
    ];
    for (const terms of bad)
      expect(organizationTermsSchema.safeParse(terms).success, JSON.stringify(terms)).toBe(false);
    expect(organizationTermsSchema.safeParse({}).success).toBe(true);
    expect(
      organizationTermsSchema.safeParse({ roles: { auditor: "مدقق (داخلي) - ١" } }).success
    ).toBe(true);
  });

  it("الإسقاط العام يحمل terms إن وُجدت ويحذفها إن غابت", () => {
    const plain = organizationProfileSchema.parse(base);
    expect("terms" in publicOrganizationProfile(plain)).toBe(false);
    const withTerms = organizationProfileSchema.parse({
      ...base,
      terms: { committeeAr: "المجلس" },
    });
    expect(publicOrganizationProfile(withTerms).terms).toEqual({ committeeAr: "المجلس" });
  });

  it("الدمج: الطبقة العليا تغلب لكل مفتاح دور على حدة، والغائب يبقى من الأساس", () => {
    const merged = mergeOrganizationTerms(
      { roles: { auditor: "أ", finance: "ب" }, committeeAr: "لجنة أ" },
      { roles: { finance: "جـ" }, committeeAr: "لجنة جـ" }
    );
    expect(merged).toEqual({ roles: { auditor: "أ", finance: "جـ" }, committeeAr: "لجنة جـ" });
    expect(mergeOrganizationTerms({ committeeAr: "لجنة أ" }, { roles: { finance: "جـ" } })).toEqual(
      { roles: { finance: "جـ" }, committeeAr: "لجنة أ" }
    );
    expect(mergeOrganizationTerms(undefined, undefined)).toBeUndefined();
    expect(mergeOrganizationTerms({}, undefined)).toBeUndefined();
    expect(mergeOrganizationTerms(undefined, { committeeAr: "س" })).toEqual({ committeeAr: "س" });
  });

  it("المصطلحات المحلولة: لكل دور تسمية دائمًا (الاحتياط ROLE_LABELS_AR) وللجنة صيغة محايدة، ولا تسمية تصويت", () => {
    const resolved = resolveOrganizationTerms(undefined);
    for (const role of ROLES) expect(resolved.roles[role], role).toBe(ROLE_LABELS_AR[role]);
    expect(resolved.committeeAr).toBe("اللجنة");
    expect(Object.keys(resolved).sort()).toEqual(["committeeAr", "roles"]);
    const custom = resolveOrganizationTerms({
      roles: { committee_member: "عضو المجلس" },
      committeeAr: "المجلس",
    });
    expect(custom.roles.committee_member).toBe("عضو المجلس");
    expect(custom.roles.auditor).toBe(ROLE_LABELS_AR.auditor);
    expect(custom.committeeAr).toBe("المجلس");
  });

  it("المفتاح الملغى voteAr يُحذف عند القراءة فقط، فيبقى صف قديم صالحًا لبقية المصطلحات", () => {
    const legacy = { committeeAr: "المجلس", voteAr: "تصويت المجلس" };
    expect(organizationTermsSchema.safeParse(legacy).success).toBe(false);
    expect(organizationTermsSchema.parse(withoutRetiredTerms(legacy))).toEqual({
      committeeAr: "المجلس",
    });
    expect(legacy).toEqual({ committeeAr: "المجلس", voteAr: "تصويت المجلس" });
    for (const value of [null, undefined, "نص", ["a"]])
      expect(withoutRetiredTerms(value)).toEqual(value);
  });
});
