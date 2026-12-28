import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { organizationProfileSchema, type OrganizationProfile } from "../../shared/organization";
import {
  buildOrganizationManifest,
  injectOrganizationIntoHtml,
  loadOrganizationProfile,
} from "./organization";

const root = path.resolve(import.meta.dirname, "../..");
const defaultJson = readFileSync(path.join(root, "config/organization.json"), "utf8");
const profile = organizationProfileSchema.parse(JSON.parse(defaultJson));
const shell = readFileSync(path.join(root, "client/index.html"), "utf8");

function tempFile(content: string, name = "org.json") {
  const dir = mkdtempSync(path.join(tmpdir(), "org-profile-"));
  const file = path.join(dir, name);
  writeFileSync(file, content, "utf8");
  return file;
}

describe("تحميل ملف الجهة عند الإقلاع", () => {
  it("يقرأ config/organization.json الافتراضي من جذر المشروع (بيئة التطوير)", () => {
    expect(loadOrganizationProfile({}, import.meta.dirname, root).nameAr).toBe(
      "جمعية النموذج الخيرية"
    );
  });

  it("يقرأ الافتراضي حتى لو كان مجلد التشغيل غير الجذر (الصورة: dist/index.js بجوار config)", () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), "cwd-"));
    expect(loadOrganizationProfile({}, path.join(root, "dist"), elsewhere).shortNameAr).toBe(
      "جمعية النموذج"
    );
  });

  it("ORGANIZATION_PROFILE_PATH يستبدل الملف بلا تعديل برمجي (جهة أخرى)", () => {
    const other = {
      ...profile,
      nameAr: "جمعية الخير",
      shortNameAr: "الخير",
      colors: { ...profile.colors, primary: "#7A1F2B" },
    };
    const file = tempFile(JSON.stringify(other));
    const loaded = loadOrganizationProfile(
      { ORGANIZATION_PROFILE_PATH: file },
      import.meta.dirname,
      root
    );
    expect(loaded.nameAr).toBe("جمعية الخير");
    expect(loaded.colors.primary).toBe("#7A1F2B");
  });

  it("يفشل بسرعة وبرسالة واضحة: ملف غير موجود", () => {
    expect(() =>
      loadOrganizationProfile(
        { ORGANIZATION_PROFILE_PATH: path.join(tmpdir(), "no-such-org-profile.json") },
        import.meta.dirname,
        root
      )
    ).toThrow(/ORGANIZATION_PROFILE_PATH.*no-such-org-profile\.json/);
  });

  it("يفشل بسرعة وبرسالة واضحة: JSON فاسد", () => {
    expect(() =>
      loadOrganizationProfile(
        { ORGANIZATION_PROFILE_PATH: tempFile("{not json") },
        import.meta.dirname,
        root
      )
    ).toThrow(/not valid JSON/);
  });

  it("يفشل بسرعة ويسمّي الحقل الفاسد: لون غير صالح", () => {
    const bad = { ...profile, colors: { ...profile.colors, primary: "teal" } };
    expect(() =>
      loadOrganizationProfile(
        { ORGANIZATION_PROFILE_PATH: tempFile(JSON.stringify(bad)) },
        import.meta.dirname,
        root
      )
    ).toThrow(/colors\.primary/);
  });

  it("ملف يحمل المفتاح الملغى «تسمية التصويت» يُقرأ، ويُحذف منه voteAr وتبقى بقية المصطلحات", () => {
    const legacy = { ...profile, terms: { committeeAr: "المجلس", voteAr: "تصويت المجلس" } };
    const loaded = loadOrganizationProfile(
      { ORGANIZATION_PROFILE_PATH: tempFile(JSON.stringify(legacy)) },
      import.meta.dirname,
      root
    );
    expect(loaded.terms).toEqual({ committeeAr: "المجلس" });
  });
});

describe("حقن الهوية في index.html (لا وميض بهوية خاطئة)", () => {
  const out = injectOrganizationIntoHtml(shell, profile);

  it("العنوان = اسم المنصة ثم اسم الجهة، وtheme-color = اللون الأساسي، واسم التطبيق على الآيفون = اسم المنصة", () => {
    expect(out).toContain("<title>استحقاق | جمعية النموذج الخيرية</title>");
    expect(out).toContain('<meta name="theme-color" content="#2C4A8A" />');
    expect(out).toContain('<meta name="apple-mobile-web-app-title" content="استحقاق" />');
    // بلا اسم منصة: اسم الجهة وحده واسمها المختصر.
    const { platformNameAr: _omitted, ...withoutPlatform } = profile;
    const plain = injectOrganizationIntoHtml(shell, withoutPlatform);
    expect(plain).toContain("<title>جمعية النموذج الخيرية</title>");
    expect(plain).toContain('<meta name="apple-mobile-web-app-title" content="جمعية النموذج" />');
    expect(out.match(/<title>/g)).toHaveLength(1);
    expect(out.match(/name="theme-color"/g)).toHaveLength(1);
  });

  it("يضيف <style> بمتغيرات --org-* في الرأس قبل أي شيفرة", () => {
    expect(out).toContain(
      '<style id="org-theme">html:root{--org-primary:#2C4A8A;--org-accent:#8FA8E0;--org-surface:#F1F4FD;--org-text:#24407A;--org-action:#2F4FA8}</style>'
    );
    expect(out.indexOf("org-theme")).toBeLessThan(out.indexOf("</head>"));
  });

  it("كتلة --org-* تتغلب على افتراضات index.css بالخصوصية لا بالترتيب (Vite في التطوير يلحق CSS بعدها)", () => {
    const css = readFileSync(path.join(root, "client/src/index.css"), "utf8");
    // الافتراضات في :root (خصوصية 0,1,0) والمحقونة html:root (0,1,1) فتغلب أيًّا كان الترتيب
    expect(css).toMatch(/^:root [{][^}]*--org-primary:/m);
    expect(out).toMatch(/<style id="org-theme">html:root\{/);
    expect(out).not.toMatch(/<style id="org-theme">:root/);
  });

  it("أيقونة الصفحة (favicon) من الشعار المربع للجهة لا من رمز مكتوب في الكود", () => {
    expect(out).toContain(
      '<link rel="icon" href="/brand/sample/logo-square.png" type="image/png" />'
    );
    expect(out).not.toContain("pwa-icon.svg");
    const png = injectOrganizationIntoHtml(shell, {
      ...profile,
      logos: { ...profile.logos, square: "https://cdn.example/sq.png" },
    });
    expect(png).toContain('<link rel="icon" href="https://cdn.example/sq.png" type="image/png" />');
    expect(injectOrganizationIntoHtml("<html><head></head></html>", profile)).toContain(
      'rel="icon" href="/brand/sample/logo-square.png"'
    );
  });

  it("أيقونة الشاشة الرئيسية في iOS من الشعار المربع نفسه، ولا تُضاف لشعار SVG لا يقبله iOS", () => {
    expect(out).toContain('<link rel="apple-touch-icon" href="/brand/sample/logo-square.png" />');
    expect(out.match(/apple-touch-icon/g)).toHaveLength(1);
    expect(
      injectOrganizationIntoHtml(shell, {
        ...profile,
        logos: { ...profile.logos, square: "/brand/x/logo.svg" },
      })
    ).not.toContain("apple-touch-icon");
  });

  it("يضمّن الملف العام كـJSON للواجهة (لتجنب طلب إضافي ووميض الشعار)", () => {
    const match = /<script id="org-profile" type="application\/json">([^<]*)<\/script>/.exec(out);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1]) as OrganizationProfile;
    expect(parsed.nameAr).toBe("جمعية النموذج الخيرية");
    expect(parsed.logos.horizontal).toBe("/brand/sample/logo-horizontal.svg");
  });

  it("يهرّب القيم: اسم يحمل وسوم أو علامات اقتباس لا يكسر الصفحة ولا يحقن شيفرة", () => {
    const evil = {
      ...profile,
      nameAr: '</title><script>alert(1)</script>"&',
      shortNameAr: '"><img src=x onerror=alert(1)>',
    };
    const html = injectOrganizationIntoHtml(shell, evil);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;&amp;");
    const json = /<script id="org-profile" type="application\/json">([^<]*)<\/script>/.exec(html);
    expect(json, "JSON المضمّن لا يحتوي <").not.toBeNull();
    expect((JSON.parse(json![1]) as OrganizationProfile).nameAr).toBe(evil.nameAr);
  });

  it("يرفض لونًا غير #RRGGBB ولو وصل متجاوزًا المخطط (دفاع ثانٍ لأن القيمة تُحقن في CSS)", () => {
    const bad = {
      ...profile,
      colors: { ...profile.colors, accent: "red;}</style><script>x</script>" },
    };
    expect(() => injectOrganizationIntoHtml(shell, bad)).toThrow();
  });

  it("idempotent في الاستعمال: العنوان يُستبدل ولو كان فارغًا أو غائبًا من القالب", () => {
    expect(
      injectOrganizationIntoHtml("<html><head></head><body></body></html>", profile)
    ).toContain("<title>استحقاق | جمعية النموذج الخيرية</title>");
    expect(
      injectOrganizationIntoHtml("<html><head><title></title></head></html>", profile)
    ).toContain("<title>استحقاق | جمعية النموذج الخيرية</title>");
  });
});

describe("بيان PWA يتبع الجهة", () => {
  const base = JSON.parse(
    readFileSync(path.join(root, "client/public/manifest.webmanifest"), "utf8")
  ) as Record<string, unknown>;
  it("الاسم والاسم المختصر ولون الثيم من الملف، وبقية الحقول كما هي", () => {
    const manifest = buildOrganizationManifest(base, profile);
    expect(manifest.name).toBe("استحقاق — جمعية النموذج الخيرية");
    expect(manifest.short_name).toBe("استحقاق");
    expect(manifest.theme_color).toBe("#2C4A8A");
    expect(manifest.background_color).toBe("#F1F4FD");
    expect(manifest.start_url).toBe(base.start_url);
    // أيقونة التثبيت = الشعار المربع للجهة، ويبقى رمز SVG العام احتياطًا
    expect(manifest.icons).toEqual([
      { src: "/brand/sample/logo-square.png", type: "image/png", purpose: "any" },
      ...(base.icons as unknown[]),
    ]);
  });
});
