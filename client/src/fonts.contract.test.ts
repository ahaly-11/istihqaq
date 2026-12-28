import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(srcDir, "../..");
const read = (relative: string) => readFileSync(path.join(srcDir, relative), "utf8");
const pageShell = read("../index.html");
const css = read("index.css");
const pdfHelpers = {
  "lib/auditLogPdf.tsx": read("lib/auditLogPdf.tsx"),
  "lib/policyComparisonPdf.tsx": read("lib/policyComparisonPdf.tsx"),
};
const GOOGLE_FONTS = /fonts\.(googleapis|gstatic)\.com/;
const PDF_FONT = "@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff";

describe("عقد الخطوط المستضافة ذاتيًا (بلا Google Fonts ولا تخزين خارجي)", () => {
  it("لا يطلب غلاف الصفحة أي خط أو اتصال مسبق من Google", () => {
    expect(pageShell).not.toMatch(GOOGLE_FONTS);
    expect(pageShell).not.toMatch(/<link\b[^>]*\bhref="https?:\/\//);
  });

  it("لا يشير أي ملف واجهة إلى Google Fonts", () => {
    const files = readdirSync(srcDir, { recursive: true, encoding: "utf8" }).filter(
      file => /\.(tsx?|css)$/.test(file) && !/\.test\.tsx?$/.test(file)
    );
    const offenders = files.filter(file =>
      GOOGLE_FONTS.test(readFileSync(path.join(srcDir, file), "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("يعرّف IBM Plex Sans Arabic بأوزانه الأربعة من ملفات الحزمة، بمجموعتي العربية واللاتينية وfont-display: swap", () => {
    const faces: string[] = css.match(/@font-face \{[^}]*\}/g) ?? [];
    expect(faces).toHaveLength(8);
    for (const face of faces) {
      expect(face).toContain('font-family: "IBM Plex Sans Arabic"');
      expect(face).toContain("font-display: swap");
      for (const file of face.match(/@fontsource\/ibm-plex-sans-arabic\/files\/[\w-]+\.woff2?/g) ??
        [])
        expect(existsSync(path.join(projectRoot, "node_modules", file)), file).toBe(true);
    }
    for (const weight of [400, 500, 600, 700]) {
      const arabic = faces.find(face =>
        face.includes(`ibm-plex-sans-arabic-arabic-${weight}-normal.woff2`)
      );
      const latin = faces.find(face =>
        face.includes(`ibm-plex-sans-arabic-latin-${weight}-normal.woff2`)
      );
      expect([
        weight,
        arabic?.includes(`font-weight: ${weight};`),
        latin?.includes(`font-weight: ${weight};`),
      ]).toEqual([weight, true, true]);
      // الوجه اللاتيني محصور بنطاقه ومعرّف بعد العربي، فلا يُطلب إلا للحروف اللاتينية والأرقام.
      expect(latin).toMatch(/unicode-range:\s*U\+0000-00FF,/);
      expect(faces.indexOf(latin!)).toBeGreaterThan(faces.indexOf(arabic!));
    }
    expect(css).toContain('font-family: "IBM Plex Sans Arabic", sans-serif;');
    expect(css).not.toContain("cyrillic");
  });

  it("خط PDF العربي يأتي من ملف WOFF مضمّن لا من تخزين خارجي", () => {
    for (const [file, source] of Object.entries(pdfHelpers)) {
      expect([file, source.includes("-storage/")]).toEqual([file, false]);
      expect([file, GOOGLE_FONTS.test(source)]).toEqual([file, false]);
      expect([file, source.includes(`from "${PDF_FONT}?url"`)]).toEqual([file, true]);
      expect([
        file,
        /Font\.register\(\{ family: "NotoNaskhArabic", src: notoNaskhArabicUrl \}\)/.test(source),
      ]).toEqual([file, true]);
    }
    expect(existsSync(path.join(projectRoot, "node_modules", PDF_FONT))).toBe(true);
  });
});
