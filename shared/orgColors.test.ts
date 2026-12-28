import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { organizationProfileSchema } from "./organization";
import { BRAND_SCALE, brandScale, contrastRatio, parseHex } from "./orgColors";

const profile = organizationProfileSchema.parse(
  JSON.parse(readFileSync(new URL("../config/organization.json", import.meta.url), "utf8"))
);
const css = readFileSync(new URL("../client/src/index.css", import.meta.url), "utf8");
const scale = brandScale(profile.colors.primary);
const WHITE = "#FFFFFF";

describe("حساب التباين (WCAG)", () => {
  it("يطابق القيم المحسوبة في المرجع (8.56 و7.49 و2.37 و3.61)", () => {
    expect(contrastRatio(profile.colors.primary, WHITE)).toBeCloseTo(8.56, 2);
    expect(contrastRatio(WHITE, profile.colors.action)).toBeCloseTo(7.49, 2);
    expect(contrastRatio(profile.colors.accent, WHITE)).toBeCloseTo(2.37, 2);
    expect(contrastRatio(profile.colors.primary, profile.colors.accent)).toBeCloseTo(3.61, 2);
  });
  it("parseHex صارم", () => {
    expect(parseHex("#2C4A8A")).toEqual([0x2c / 255, 0x4a / 255, 0x8a / 255]);
    expect(() => parseHex("blue")).toThrow();
  });
});

describe("سلّم brand المشتق من اللون الأساسي", () => {
  it("الدرجة 900 هي اللون الأساسي نفسه", () => {
    expect(scale[900].toUpperCase()).toBe(profile.colors.primary.toUpperCase());
  });
  it("تتدرج الإضاءة من الفاتح إلى الداكن بلا التفاف", () => {
    const steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
    const lum = steps.map(step => contrastRatio(scale[step], WHITE));
    for (let i = 1; i < lum.length; i++)
      expect(lum[i], `الدرجة ${steps[i]}`).toBeGreaterThan(lum[i - 1]);
  });
  it("التباين المطلوب (AA 4.5) للأزواج المستعملة فعلًا في النص الصغير", () => {
    const pairs: Array<[string, string, string]> = [];
    for (const fg of [700, 800, 900, 950] as const)
      for (const bg of [WHITE, scale[50], scale[100]])
        pairs.push([`text-brand-${fg}`, scale[fg], bg]);
    for (const bg of [600, 700, 800, 900, 950] as const)
      pairs.push([`white on brand-${bg}`, WHITE, scale[bg]]);
    pairs.push(
      ["white on action", WHITE, profile.colors.action],
      ["action on white", profile.colors.action, WHITE],
      ["text on surface", profile.colors.text, profile.colors.surface],
      ["text on white", profile.colors.text, WHITE]
    );
    // النص الفاتح على الخلفيات الداكنة (text-brand-50/100/200/300 فوق bg-brand-900/950)
    for (const fg of [50, 100, 200] as const)
      for (const bg of [900, 950] as const)
        pairs.push([`brand-${fg} on brand-${bg}`, scale[fg], scale[bg]]);
    for (const [label, fg, bg] of pairs)
      expect(contrastRatio(fg, bg), label).toBeGreaterThanOrEqual(4.5);
  });
  it("لماذا يُمنع النص الشفاف: brand-900 بشفافية 70% فوق brand-50 يهبط تحت 4.5 (يمنعه عقد noHardcodedBrand)، والبديل brand-800 المصمت يجتازها", () => {
    const [r1, g1, b1] = parseHex(scale[900]);
    const [r2, g2, b2] = parseHex(scale[50]);
    const blended = `#${[
      [r1, r2],
      [g1, g2],
      [b1, b2],
    ]
      .map(([a, b]) =>
        Math.round((a * 0.7 + b * 0.3) * 255)
          .toString(16)
          .padStart(2, "0")
      )
      .join("")}`;
    expect(contrastRatio(blended, scale[50])).toBeLessThan(4.5);
    expect(contrastRatio(scale[800], scale[50])).toBeGreaterThanOrEqual(4.5);
  });
  it("اللون المساند (النعناعي) لا يُعتمد للنص: تباينه على الأبيض أقل من 3، فاستعماله للخلفيات والزخرفة فقط مع نص داكن", () => {
    expect(contrastRatio(profile.colors.accent, WHITE)).toBeLessThan(3);
    expect(contrastRatio(profile.colors.primary, profile.colors.accent)).toBeGreaterThanOrEqual(3); // عناوين كبيرة فقط
    expect(contrastRatio("#000000", profile.colors.accent)).toBeGreaterThanOrEqual(4.5); // شارة بخلفية مساندة ونص داكن
  });
  it("أي لون أساسي داكن يُنتج سلمًا متدرجًا (الفكرة العامة للمنصة)", () => {
    for (const primary of ["#1B3A8A", "#7A1F2B", "#2F5D1E"]) {
      const other = brandScale(primary);
      expect(other[900].toUpperCase()).toBe(primary);
      expect(contrastRatio(other[50], WHITE)).toBeLessThan(1.2);
      expect(contrastRatio(other[950], WHITE)).toBeGreaterThan(contrastRatio(other[900], WHITE));
    }
  });
});

describe("index.css مطابق للثوابت (لا انحراف بين CSS والاختبار)", () => {
  it("كل درجة brand معرّفة بـ color-mix من --org-primary بالنسب نفسها", () => {
    for (const [step, spec] of Object.entries(BRAND_SCALE)) {
      if (step === "900") {
        expect(css).toMatch(/--color-brand-900:\s*var\(--org-primary\)\s*;/);
        continue;
      }
      const expected = new RegExp(
        String.raw`--color-brand-${step}:\s*color-mix\(in oklch,\s*var\(--org-primary\)\s*${spec.percent}%,\s*${spec.toward}\)\s*;`
      );
      expect(css, `--color-brand-${step}`).toMatch(expected);
    }
  });
  it("يعرّف accent-brand وsurface من متغيرات الجهة، ويربط --primary بها، ويحمل افتراضات الجهة", () => {
    expect(css).toMatch(/--color-accent-brand:\s*var\(--org-accent\)/);
    expect(css).toMatch(/--color-surface:\s*var\(--org-surface\)/);
    expect(css).toMatch(/--primary:\s*var\(--org-primary\)/);
    for (const [key, value] of Object.entries(profile.colors))
      expect(css, `--org-${key}`).toMatch(new RegExp(String.raw`--org-${key}:\s*${value}`, "i"));
  });
});
