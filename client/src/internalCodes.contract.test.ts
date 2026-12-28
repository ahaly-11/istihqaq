/**
 * عقد: لا رمز داخلي (رمز بند من سجل القرارات، أو W:.., P:.., §.., «المرحلة N») في نص يراه غير المدقق.
 * يُفحص كود الواجهة (client/src) وما تعرضه الواجهة من shared (workflow وpresentationLabels) بعد حذف التعليقات.
 * الرمز المنفرد المحاط بعلامتي اقتباس (معرِّف بيانات مثل "nafaqa-minimum-amount") لا يُعد نصًا معروضًا. المسموح بسبب في ALLOW وحده.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DECISION_CODE_IN_TEXT, DECISION_TITLES_AR } from "@shared/decisionTitles";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SCAN_DIRS = [
  "client/src",
  "shared/workflow",
  "server/domain",
  "server/workflow",
  "server/rules",
  "server/routers",
  "shared/fixtures",
];
const SCAN_FILES = ["shared/presentationLabels.ts"];

/** صفحات المدقق وسجل القرارات: الرموز فيها هي المعرِّفات نفسها، أو الصفحة محصورة بـ audit.read. */
const ALLOW: Array<{ file: string; reason: string }> = [
  {
    file: "client/src/pages/AuditCenter.tsx",
    reason: "مركز التدقيق محصور بـ audit.read ويعرض مراجع السلسلة",
  },
  {
    file: "client/src/pages/TraceChain.tsx",
    reason: "سلسلة التتبع محصورة بـ audit.read (المدقق وحده)",
  },
  {
    file: "client/src/pages/DecisionRegister.tsx",
    reason: "السجل نفسه: الرمز فيه هو معرِّف البند، ويُعرض معه العنوان",
  },
  {
    file: "shared/workflow/legacyState.ts",
    reason:
      "نص internalNote حرفي مطابق لترحيل 0017 المنفَّذ؛ تغييره يفصل الكود عن بيانات الترحيل (ويُحرس بـ notificationTemplates.test)",
  },
  {
    file: "server/domain/sodExceptions.ts",
    reason:
      "مسار تدقيق استثناءات فصل المهام: يقرؤه المدقق وحده (audit.read) فتبقى مراجع البنود فيه",
  },
  // لا استثناء لـ server/domain/decisionRegister.ts؛ نصوص البذور بلا رموز، والمرجع في الحقل البنيوي sourceRef وحده.
  {
    file: "server/routers/decisionRegister.ts",
    reason:
      "تلميحات التحقق من إدخال محرر السجل: أمثلة صيغة المعرِّف (topic-detail) لمن يحرر السجل نفسه",
  },
  {
    file: "client/src/components/DecisionCode.tsx",
    reason: "المساعد الوحيد الذي يعرض الرمز، وللمدقق وحده",
  },
];

const CODE_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "رمز بند", re: DECISION_CODE_IN_TEXT },
  // ق.. رمز قاعدة مرقّمة في وثيقة.
  { name: "ق..", re: /(^|[^\u0600-\u06FF])ق\d{1,2}(?!\d)/ },
  { name: "W:..", re: /\bW:\s?[\d{$]/ },
  { name: "P:..", re: /\bP:\s?[\d{$]/ },
  { name: "§..", re: /§\s*\d/ },
  { name: "المرحلة N", re: /المرحلة\s*\d/ },
  { name: "T..", re: /\bT\d{1,2}[a-z]?\b/ },
  // رقم قاعدة فصل المهام مرجع للمطوّر (docs/architecture.ar.md)، والموظف يقرأ السبب نفسه.
  { name: "القاعدة N", re: /القاعدة\s*\d/ },
  { name: "الافتراض الأشد", re: /الافتراض الأشد/ },
];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\.(ts|tsx)$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name)
      ? [full]
      : [];
  });
}

/** يحذف التعليقات (كتل وسطرية) وما بين <AuditOnly> (المرجع الداخلي للمدقق وحده) مع إبقاء أرقام الأسطر. تقريب كافٍ للفحص: لا يفهم // داخل سلسلة نصية إلا بعد «:» (روابط). */
export function stripComments(source: string): string {
  const audit = source.replace(/<AuditOnly>[\s\S]*?<\/AuditOnly>/g, match =>
    match.replace(/[^\n]/g, " ")
  );
  const blocks = audit.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
  return blocks.replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** المعرِّف المنفرد بين علامتي اقتباس ليس نصًا معروضًا (بند سجل أو بطاقة انتقال: "nafaqa-minimum-amount" و"T12")، ولا قيمة الحقل البنيوي sourceRef (مرجع المصدر في بيانات الجدول، لا نص رسالة)، ولا قالب يبني مفتاح مصدر بنيويًا وحده (`W:${line}`). */
const BARE_IDENTIFIER = new RegExp(
  `(["'\`])(?:${Object.keys(DECISION_TITLES_AR).join("|")}|T\\d{1,2}[a-z]?)\\1`,
  "g"
);
const withoutBareIdentifiers = (text: string) =>
  text
    .replace(BARE_IDENTIFIER, '""')
    .replace(/\bsourceRef:\s*(?:"[^"]*"|`[^`]*`)/g, 'sourceRef: ""')
    .replace(/`[WP]:\$\{[^}`]*\}`/g, '""');

export function codeOffenders(
  files: string[],
  allow: ReadonlyArray<{ file: string }> = ALLOW
): string[] {
  const found: string[] = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join("/");
    if (allow.some(rule => rule.file === rel)) continue;
    // النص كله لا سطرًا سطرًا: المنسّق قد يكسر «المرحلة 6» في نص JSX على سطرين.
    const text = withoutBareIdentifiers(stripComments(readFileSync(file, "utf8")));
    for (const pattern of CODE_PATTERNS) {
      const lines = new Set(
        Array.from(
          text.matchAll(new RegExp(pattern.re.source, "gm")),
          match => text.slice(0, match.index + match[0].length).split("\n").length
        )
      );
      for (const line of lines) found.push(`${rel}:${line} [${pattern.name}]`);
    }
  }
  return found;
}

const scanned = () => [
  ...SCAN_DIRS.flatMap(dir => walk(path.join(ROOT, dir))),
  ...SCAN_FILES.map(file => path.join(ROOT, file)),
];

describe("لا رموز داخلية في نصوص غير المدقق", () => {
  it("الواجهة وتسميات shared خالية من رموز البنود وW: وP: و§ و«المرحلة N» خارج ALLOW", () => {
    expect(codeOffenders(scanned())).toEqual([]);
  });
  it("الاستثناءات المعلنة لها سبب", () => {
    for (const rule of ALLOW) expect(rule.reason.length).toBeGreaterThan(10);
  });
  it("لا زر ولا رابط إلى /admin/guide المحذوف، ولا «ابدأ رحلة الإدارة»", () => {
    const hits = walk(path.join(ROOT, "client/src")).filter(file =>
      /\/admin\/guide|ابدأ رحلة الإدارة/.test(readFileSync(file, "utf8"))
    );
    expect(hits).toEqual([]);
  });
  it("الفاحص يلتقط النص المعروض ويتجاوز التعليق والمعرِّف المنفرد", () => {
    const strip = (code: string) =>
      stripComments(code).split("\n").map(withoutBareIdentifiers).join("\n");
    expect(strip('const a = "انظر nafaqa-minimum-amount";')).toMatch(/nafaqa-minimum-amount/);
    expect(strip('// nafaqa-minimum-amount تعليق\nconst a = "nafaqa-minimum-amount";')).not.toMatch(
      DECISION_CODE_IN_TEXT
    );
    expect(strip("/** § 10.1 */ const b = 1;")).not.toMatch(/§/);
    expect(strip('const u = "https://x.test/a";')).toContain("https://x.test/a");
  });
  it("المصادر الخادمية (domain وworkflow وrules وrouters) ضمن الفحص", () => {
    const rels = scanned().map(file => path.relative(ROOT, file).split(path.sep).join("/"));
    for (const sample of [
      "server/workflow/entryChecks.ts",
      "server/domain/policyValidation.ts",
      "server/rules/v2/tables.ts",
      "server/routers/committee.ts",
      "shared/fixtures/programs/conditionPrograms.ts",
    ])
      expect(rels).toContain(sample);
  });
  it("رمز أُعيد إدخاله في رسالة خادمية يُحمِّر الفحص، والحقل البنيوي لا يُحمِّره", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "codes-"));
    try {
      const probe = (source: string) => {
        const file = path.join(dir, "probe.ts");
        writeFileSync(file, source);
        return codeOffenders([file], []);
      };
      expect(probe('return fail(["x"], "لا يُعتمد المبلغ (nafaqa-minimum-amount).");')).toHaveLength(
        1
      );
      expect(probe('return fail(["x"], "قرار مفتوح (voting-more-info-tie).");')).toHaveLength(1);
      expect(probe('const m = "الحقل الفارغ لا يُقبل (ق12).";')).toHaveLength(1);
      expect(probe('const m = "الفقرة الثانية من الوثيقة";')).toEqual([]);
      expect(probe('throw new Error("T18 يحتاج صفًا");')).toHaveLength(1);
      expect(probe('const m = "انظر §4";')).toHaveLength(1);
      expect(probe('const m = "قبل المرحلة 6";')).toHaveLength(1);
      expect(probe("<p>\n  قبل المرحلة\n  6\n</p>")).toHaveLength(1);
      expect(
        probe('return fail(["decision_required"], "تمديد المهلة معطل.", "deadline-extension");')
      ).toEqual([]);
      expect(probe('card({ key: "submit", code: "T02", labelAr: "تقديم الطلب" });')).toEqual([]);
      expect(
        probe('const t = { sourceRef: "tpl.nafaqa.amount", titleAr: "مبلغ النفقة" };')
      ).toEqual([]);
      expect(probe("const sourceKey = (line: number) => `W:${line}`;")).toEqual([]);
      expect(probe("push(`شرط W:${line} غير مكتمل`);")).toHaveLength(1);
      expect(probe("// nafaqa-minimum-amount في تعليق\nconst a = 1;")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("لا مسافة قبل «؛» أو «،» ولا «()» فارغة في نصوص الواجهة والخادم", () => {
    const hits: string[] = [];
    for (const file of scanned()) {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      stripComments(readFileSync(file, "utf8"))
        .split("\n")
        .forEach((line, index) => {
          if (/[ء-ي»}`"] [؛،]/.test(line) || /[ء-ي»] \(\)/.test(line))
            hits.push(`${rel}:${index + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
