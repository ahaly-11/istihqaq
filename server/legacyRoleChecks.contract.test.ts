/**
 * لا فحص في الكود الإنتاجي (server/ وclient/src، دون الاختبارات)
 * يقارن users.role بالقيمتين القديمتين "admin"/"case_worker"، ولا استخدام لـ adminProcedure/staffProcedure.
 * users.role صار نوع الحساب ('applicant'|'staff')، والصلاحية تُقرأ من roles عبر @shared/permissions فقط.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const SCAN_DIRS = ["server", path.join("client", "src")];
const SOURCE = /\.(ts|tsx)$/;
const EXCLUDED = /\.(test|spec)\.(ts|tsx)$/;

function sourceFiles(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  return readdirSync(absolute).flatMap(entry => {
    if (entry === "node_modules" || entry.startsWith(".")) return [];
    const relative = path.join(dir, entry);
    if (statSync(path.join(ROOT, relative)).isDirectory()) return sourceFiles(relative);
    return SOURCE.test(entry) && !EXCLUDED.test(entry) ? [relative.split(path.sep).join("/")] : [];
  });
}

/** يحذف التعليقات حتى لا يُحسب شرح تاريخي كفحص؛ لا يمس "https://" داخل النصوص. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "))
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
}

const LEGACY = String.raw`["'\x60](?:admin|case_worker)["'\x60]`;
const LEGACY_ROLE_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  {
    name: "مقارنة role بقيمة قديمة",
    pattern: new RegExp(String.raw`\brole\s*[!=]==?\s*${LEGACY}`),
  },
  {
    name: "مقارنة معكوسة بقيمة قديمة",
    pattern: new RegExp(String.raw`${LEGACY}\s*[!=]==?\s*[\w.?!]*\brole\b`),
  },
  { name: "إسناد role بقيمة قديمة", pattern: new RegExp(String.raw`\brole\s*:\s*${LEGACY}`) },
  { name: "تعيين role بقيمة قديمة", pattern: new RegExp(String.raw`\brole\s*=(?!=)\s*${LEGACY}`) },
  {
    name: "includes/indexOf على مصفوفة قيم قديمة",
    pattern: new RegExp(String.raw`\[[^\]]*${LEGACY}[^\]]*\]\s*\.\s*(?:includes|indexOf)\(`),
  },
  { name: "switch على قيمة دور قديمة", pattern: new RegExp(String.raw`\bcase\s+${LEGACY}\s*:`) },
  {
    name: "includes لقيمة دور قديمة",
    pattern: new RegExp(String.raw`\broles?\s*\??\.\s*includes\(\s*${LEGACY}`),
  },
  {
    name: "استعلام users.role بقيمة قديمة",
    pattern: new RegExp(String.raw`\b(?:eq|ne|inArray)\(\s*users\.role\s*,\s*(?:\[\s*)?${LEGACY}`),
  },
];
const WRAPPER_USAGE = /\b(?:adminProcedure|staffProcedure)\b/;

type Finding = { file: string; line: number; rule: string; text: string };

function scan(files: string[], rules: Array<{ name: string; pattern: RegExp }>): Finding[] {
  // النص كله لا سطرًا سطرًا: المنسّق قد يكسر المقارنة أو المصفوفة على أسطر، والأنماط تقبل أي فراغ بين أجزائها.
  return files.flatMap(file => {
    const source = stripComments(readFileSync(path.join(ROOT, file), "utf8"));
    return rules.flatMap(rule =>
      Array.from(source.matchAll(new RegExp(rule.pattern.source, "g")), match => ({
        file,
        line: source.slice(0, match.index).split("\n").length,
        rule: rule.name,
        text: match[0].replace(/\s+/g, " ").slice(0, 160),
      }))
    );
  });
}

const files = SCAN_DIRS.flatMap(sourceFiles).sort();
const report = (findings: Finding[]) =>
  findings.map(f => `${f.file}:${f.line} [${f.rule}] ${f.text}`);

describe("عقد إزالة فحوص الأدوار القديمة", () => {
  it("يفحص فعلًا ملفات الخادم والواجهة دون ملفات الاختبار", () => {
    expect(files.length).toBeGreaterThan(80);
    expect(files).toContain("server/_core/trpc.ts");
    expect(files).toContain("client/src/components/DashboardLayout.tsx");
    expect(files.some(file => EXCLUDED.test(file))).toBe(false);
  });

  it("الكاشف ليس فارغًا: يلتقط صيغ الفحص القديمة ويتجاهل التعليقات وخانة التجربة", () => {
    const hits = (line: string) =>
      LEGACY_ROLE_PATTERNS.some(rule => rule.pattern.test(stripComments(line)));
    for (const legacy of [
      `if (ctx.user.role === "admin") {`,
      `user?.role !== 'case_worker'`,
      `"admin" === input.user.role`,
      `{ role: "case_worker" }`,
      `case "admin":`,
      `roles.includes("admin")`,
      `where(eq(users.role, "admin"))`,
      `user!.role == \`admin\``,
      // صيغ من الكود القديم الذي كان يقارن الدور بالقيمتين القديمتين.
      `if (!ctx.user || !["admin", "case_worker"].includes(ctx.user.role)) {`,
      `values.role = 'admin';`,
      `user.role = "case_worker"`,
    ])
      expect(hits(legacy), legacy).toBe(true);
    for (const allowed of [
      `// كان role === "admin" في نسخة سابقة`,
      `slot: z.enum(["primary", "second", "case_worker"])`,
      `const kind = user.role === "staff";`,
      `hasPermission(user, "users.manage")`,
      `/* فيبقى سلوكه كسلوك role === "admin". */`,
      `const isStaff = user.role === "staff";`,
      `values.role = "staff";`,
      `["primary", "second", "case_worker"].map(slot => slot)`,
    ])
      expect(hits(allowed), allowed).toBe(false);
    expect(
      WRAPPER_USAGE.test(stripComments(`import { adminProcedure } from "../_core/trpc";`))
    ).toBe(true);
    expect(WRAPPER_USAGE.test(stripComments(`// adminProcedure قديم`))).toBe(false);
  });

  it('لا فحص لـ "admin"/"case_worker" كقيمة دور في server/ ولا client/src', () => {
    expect(report(scan(files, LEGACY_ROLE_PATTERNS))).toEqual([]);
  });

  it("لا يستخدم أي موجّه أو صفحة adminProcedure أو staffProcedure", () => {
    const usage = scan(
      files.filter(file => file !== "server/_core/trpc.ts"),
      [{ name: "غلاف انتقالي", pattern: WRAPPER_USAGE }]
    );
    expect(report(usage)).toEqual([]);
  });

  it("الغلافان الانتقاليان غير موجودين في server/_core/trpc.ts", () => {
    const definitions = scan(
      ["server/_core/trpc.ts"],
      [
        {
          name: "تعريف غلاف انتقالي",
          pattern:
            /\b(?:adminProcedure|staffProcedure|TRANSITIONAL_ADMIN_PERMISSIONS|TRANSITIONAL_STAFF_PERMISSIONS)\b/,
        },
      ]
    );
    expect(report(definitions)).toEqual([]);
  });
});
