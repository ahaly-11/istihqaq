/**
 * رقم مرجع الطلب (SUP-سنة-رمز) لا ينكسر في منتصف الرمز على 360px. كل عنصر محتواه رقم مرجع وحده يحمل
 * whitespace-nowrap ولا break-all. فحص نصي على مصدر الواجهة (كـ mobileLayout.contract.test.ts)، ومعه اختبار تحكم يكتشف العنصر المخالف.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname);
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? files(path)
      : /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)
        ? [path]
        : [];
  });
/** عنصر بلا أبناء غير التعبير: <bdi|span|p …>{… referenceCode …}</…>، ومعه رموز «طلب آخر للأسرة نفسها» في HouseholdTab ({code}). */
const REFERENCE_ELEMENT =
  /<(bdi|span|p)\b([^>]*)>\s*\{([^{}]*\b\w*[rR]eferenceCode\b[^{}]*|code)\}\s*<\/\1>/g;

export function referenceCodeViolations(source: string, file: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(REFERENCE_ELEMENT)) {
    if (match[3] === "code" && !file.endsWith("HouseholdTab.tsx")) continue;
    const attrs = match[2];
    if (!/whitespace-nowrap/.test(attrs) || /break-all/.test(attrs))
      out.push(
        `${file}:${source.slice(0, match.index).split("\n").length} ${match[0].slice(0, 90)}`
      );
  }
  return out;
}
const matchesIn = (source: string) => Array.from(source.matchAll(REFERENCE_ELEMENT)).length;

describe("رقم المرجع لا ينكسر في منتصفه", () => {
  it("كل عنصر يعرض رقم مرجع طلب يحمل whitespace-nowrap ولا break-all", () => {
    let total = 0;
    const violations: string[] = [];
    for (const path of files(ROOT)) {
      const source = readFileSync(path, "utf8");
      const file = relative(ROOT, path).split(sep).join("/");
      total += matchesIn(source);
      violations.push(...referenceCodeViolations(source, file));
    }
    expect(total).toBeGreaterThanOrEqual(15);
    expect(violations).toEqual([]);
  });

  it("الفحص يكتشف عنصرًا مصنوعًا بلا nowrap أو بـ break-all، ويقبل الصحيح", () => {
    expect(
      referenceCodeViolations('<bdi dir="ltr">{row.application.referenceCode}</bdi>', "x.tsx")
    ).toHaveLength(1);
    expect(
      referenceCodeViolations(
        '<span dir="ltr" className="break-all whitespace-nowrap">{item.referenceCode}</span>',
        "x.tsx"
      )
    ).toHaveLength(1);
    expect(
      referenceCodeViolations(
        '<bdi dir="ltr" className="whitespace-nowrap">{link.otherReferenceCode}</bdi>',
        "x.tsx"
      )
    ).toEqual([]);
  });
});
