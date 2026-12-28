/**
 * عقد الهوية: لا لون أخضر مكتوب (emerald/teal)، ولا لون سداسي اعتباطي ([#…])،
 * ولا اسم المنصة ولا اسم الجهة في client/src وshared وserver، فالاسمان من ملف الجهة (config/organization.json) والمصطلحات من
 * organization.terms. الألوان من سلّم brand/surface (index.css) والاسم من useOrganization.
 * استثناء مبرَّر يُضاف إلى ALLOW بقيمه المحايدة المثبّتة (لا نمط مفتوح) مع سبب، وإلا فشل الاختبار.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { organizationProfileSchema } from "@shared/organization";

const SRC = import.meta.dirname;

/** رماديات slate المحايدة (سلّم Tailwind) ومحددات recharts الافتراضية: هي وحدها ما يجوز تثبيته في ALLOW. */
const NEUTRAL_HEX = new Set([
  "#0f172a",
  "#1e293b",
  "#334155",
  "#475569",
  "#64748b",
  "#94a3b8",
  "#cbd5e1",
  "#e2e8f0",
  "#f1f5f9",
  "#f8fafc",
  "#ffffff",
  "#ccc",
  "#fff",
]);
const PDF_SLATE = ["#0f172a", "#475569", "#cbd5e1", "#e2e8f0", "#f8fafc", "#64748b"];

/** استثناءات اللون السداسي: قيم محايدة محددة بالاسم لكل ملف؛ أي قيمة أخرى في هذه الملفات تفشل الاختبار. */
const ALLOW: Array<{ file: string; values: string[]; reason: string }> = [
  {
    file: "lib/auditLogPdf.tsx",
    values: PDF_SLATE,
    reason:
      "رماديات slate محايدة في أنماط react-pdf التي لا تقرأ متغيرات CSS؛ ألوان الجهة تأتي من reportStyleColors",
  },
  {
    file: "lib/policyComparisonPdf.tsx",
    values: PDF_SLATE,
    reason:
      "رماديات slate محايدة في أنماط react-pdf التي لا تقرأ متغيرات CSS؛ ألوان الجهة تأتي من reportStyleColors",
  },
  {
    file: "lib/reportBrand.ts",
    values: ["#475569"],
    reason: "لون أساسي محايد (slate-600) احتياطي إن وصل لون غير صالح إلى تقارير PDF",
  },
  {
    file: "hooks/useOrganization.ts",
    values: ["#475569", "#64748b", "#f8fafc", "#334155"],
    reason: "الهوية المحايدة قبل وصول الملف: رماديات slate بلا لون جهة ولا شعار",
  },
];

const HEX = /(?<![\w&])#[0-9a-fA-F]{3,8}\b/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)
      ? [full]
      : [];
  });
}

const relOf = (file: string) => path.relative(SRC, file).split(path.sep).join("/");

function offenders(pattern: RegExp): string[] {
  const found: string[] = [];
  for (const file of sources(SRC)) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (pattern.test(line)) found.push(`${relOf(file)}:${index + 1}`);
      });
  }
  return found;
}

/** كل لون سداسي (3 أو 4 أو 6 أو 8 منازل) خارج قيم ALLOW المثبّتة، ومعه stroke=#. */
function hexOffenders(): string[] {
  const found: string[] = [];
  for (const file of sources(SRC)) {
    const rel = relOf(file);
    const allowed = new Set(ALLOW.find(rule => rule.file === rel)?.values ?? []);
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        const badHex = (line.match(HEX) ?? []).some(value => !allowed.has(value.toLowerCase()));
        const badStroke = /stroke=#/.test(line) && !allowed.has("#ccc");
        if (badHex || badStroke) found.push(`${rel}:${index + 1}`);
      });
  }
  return found;
}

describe("لا ألوان ولا أسماء جهة مكتوبة في كود الواجهة", () => {
  it("لا emerald- ولا teal- (استعمل brand-)", () => {
    expect(offenders(/\b(emerald|teal)-\d/)).toEqual([]);
  });
  it("لا لون سداسي اعتباطي مثل bg-[#fbfcfa] أو bg-[#fff] (استعمل surface أو brand)", () => {
    expect(offenders(/\[#[0-9a-fA-F]{3,8}\]/)).toEqual([]);
  });
  it("لا لون سداسي مكتوب في الكود (3 منازل أو 6) إلا قيم ALLOW المحايدة المثبّتة بأسمائها", () => {
    expect(hexOffenders()).toEqual([]);
  });
  it("الفاحص يلتقط السداسي ذا المنازل الثلاث ويرفض قيمة خارج القائمة المثبّتة", () => {
    const flagged = (text: string, allowed: string[]) =>
      (text.match(HEX) ?? []).some(value => !allowed.includes(value.toLowerCase()));
    expect(flagged('color: "#abc"', [])).toBe(true);
    expect(flagged('color: "#52635b"', ["#475569"])).toBe(true);
    expect(flagged('color: "#475569"', ["#475569"])).toBe(false);
  });
  it("القيم المثبّتة في ALLOW كلها رماديات محايدة (لا لون جهة ولا أخضر)", () => {
    for (const rule of ALLOW)
      for (const value of rule.values)
        expect(NEUTRAL_HEX.has(value), `${rule.file} ${value}`).toBe(true);
  });
  it("لا شفافية على نص brand الداكن (text-brand-700…950/NN): تهبط بالتباين تحت 4.5 على الخلفيات الفاتحة", () => {
    expect(offenders(/text-brand-(700|800|900|950)\/\d+/)).toEqual([]);
  });
  it("لا اسم المنصة مكتوبًا كعلامة (الاسم من ملف الجهة)", () => {
    // اسم المنصة قد يكون كلمة عادية في النص، فالممنوع استعماله اسمًا: بين علامتي تنصيص أو بعد كلمة «منصة».
    const name = escapeRegExp(organization.platformNameAr!);
    const asBrand = new RegExp(`[«"]${name}[»"]|منصة\\s+${name}(?![\\p{L}\\p{M}])`, "u");
    expect(asBrand.test(`منصة ${organization.platformNameAr}`)).toBe(true);
    expect(offenders(asBrand)).toEqual([]);
  });
  it("الاستثناءات المعلنة لها سبب", () => {
    for (const rule of ALLOW) expect(rule.reason.length).toBeGreaterThan(10);
  });
});

/**
 * اسم الجهة: تُفحص كل ملفات المصدر غير الاختبارية (تعليقات وسلاسل) في client/src وshared وserver.
 * يُقرأ الاسم من config/organization.json نفسه (الكامل والمختصر والإنجليزي)، فإن وضعت جهة اسمها في الملف فُحص بالآلية نفسها.
 */
const REPO = path.resolve(SRC, "../..");
const organization = organizationProfileSchema.parse(
  JSON.parse(readFileSync(path.join(REPO, "config/organization.json"), "utf8"))
);
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const VOCABULARY = new RegExp(
  [organization.nameAr, organization.shortNameAr, organization.nameEn]
    .map(value => escapeRegExp(value).replace(/\s+/g, "\\s+"))
    .join("|"),
  "iu"
);
function vocabularySources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : vocabularySources(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)
      ? [full]
      : [];
  });
}

describe("لا اسم جهة في كود الواجهة والمشترك والخادم", () => {
  it("لا اسم الجهة في client/src وshared وserver", () => {
    const found: string[] = [];
    for (const root of ["client/src", "shared", "server"]) {
      for (const file of vocabularySources(path.join(REPO, root))) {
        const rel = path.relative(REPO, file).split(path.sep).join("/");
        // النص كله لا سطرًا سطرًا: المنسّق قد يكسر اسم الجهة في نص JSX على سطرين.
        const text = readFileSync(file, "utf8");
        for (const match of text.matchAll(new RegExp(VOCABULARY.source, "giu")))
          found.push(`${rel}:${text.slice(0, match.index).split("\n").length}`);
      }
    }
    expect(found).toEqual([]);
  });
  it("الفاحص يلتقط اسم الجهة الكامل والمختصر ولو انكسر على سطرين، ويتجاوز النص المحايد", () => {
    expect(VOCABULARY.test(organization.nameAr)).toBe(true);
    expect(VOCABULARY.test(organization.shortNameAr)).toBe(true);
    expect(VOCABULARY.test(organization.nameAr.replace(" ", "\n      "))).toBe(true);
    expect(VOCABULARY.test("تصويت اللجنة")).toBe(false);
  });
});

describe("تسميات الأدوار واسم اللجنة تُقرأ من المصطلحات المضبوطة", () => {
  it("DashboardLayout وCommitteeMemberships يقرآن useOrganizationTerms، وصفحة الإعدادات ضمن فحص المفردات", () => {
    for (const rel of ["components/DashboardLayout.tsx", "pages/CommitteeMemberships.tsx"]) {
      expect(readFileSync(path.join(SRC, rel), "utf8"), rel).toContain("useOrganizationTerms");
    }
    expect(sources(SRC).map(relOf)).toContain("pages/OrganizationSettings.tsx");
  });
});
