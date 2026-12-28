/**
 * عقد بطاقات «؟»: كل حقل في شاشات التجهيز له بطاقة تشرح ما هو، وماذا يغيّر، وأين يظهر
 * أثره، بلغة يفهمها المبتدئ.
 * - كل عنصر <label> أو <legend> في ملفات التجهيز يحمل <HelpTip> داخله أو بجواره مباشرة، وكل مكوّن بخاصية legend يحمل help (RadioChoices)،
 *   أو data-help="none" صراحة لصف خيار داخل قائمة (خيار راديو، أو خانة في قائمة أعضاء) لا يُعد حقلًا مستقلًا.
 *   يقرأ الفحص شجرة TypeScript لا الأسطر، فلا يتأثر بتنسيق الملف.
 * - كل مفتاح مستعمل موجود في السجل، وكل مفتاح في السجل مستعمل، ولا يتكرر مفتاح بين ملفات السجل.
 * - نص كل بطاقة: الأسطر الثلاثة الأولى غير فارغة، بلا حرف لاتيني ولا رمز داخلي، وبطول معقول.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { FIELD_HELP, FIELD_HELP_MODULES } from "@/lib/fieldHelp";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** شاشات التجهيز التي يُعدّ فيها البرنامج والجهة (المحرر ومكوناته، والقاموس، والجهة، والمستخدمون، واللجنة، وصفحة البدء). */
export const SETUP_FILES = [
  "client/src/pages/AdminDashboard.tsx",
  "client/src/components/ConditionsBuilder.tsx",
  "client/src/components/PolicyRuleV2Sections.tsx",
  "client/src/components/programEditor/QuestionSheet.tsx",
  "client/src/components/programEditor/ShowWhenBuilder.tsx",
  "client/src/components/programEditor/TableEditor.tsx",
  "client/src/components/programEditor/TemplatePicker.tsx",
  "client/src/pages/DictionaryManagement.tsx",
  "client/src/pages/OrganizationSettings.tsx",
  "client/src/pages/UsersManagement.tsx",
  "client/src/pages/CommitteeMemberships.tsx",
  "client/src/pages/StartHere.tsx",
];

/** يحذف التعليقات مع إبقاء أرقام الأسطر (تقريب كافٍ للفحص، كفاحص internalCodes.contract.test.ts). */
const blank = (match: string) => match.replace(/[^\n]/g, " ");
const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const source = (file: string) => stripComments(readFileSync(path.join(ROOT, file), "utf8"));

const FIELD_TAGS = new Set(["label", "legend"]);
const openingOf = (node: ts.Node) =>
  ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
const attributeOf = (opening: ts.JsxOpeningLikeElement, name: string) =>
  opening.attributes.properties.find(
    (item): item is ts.JsxAttribute => ts.isJsxAttribute(item) && item.name.getText() === name
  );

/** حقول بلا بطاقة: «الملف:السطر» لكل اسم حقل لا بطاقة داخله ولا بجواره ولا إعلان أنه صف خيار. */
export function uncoveredFields(file: string, text: string): string[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lineOf = (node: ts.Node) =>
    `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const isTip = (node: ts.Node) => openingOf(node)?.tagName.getText() === "HelpTip";
  const isField = (node: ts.Node) => FIELD_TAGS.has(openingOf(node)?.tagName.getText() ?? "");
  // بطاقة داخل الحقل، لا داخل حقل آخر متداخل معه.
  const containsTip = (node: ts.Node): boolean =>
    ts.forEachChild(
      node,
      child => isTip(child) || (!isField(child) && containsTip(child)) || undefined
    ) ?? false;
  const missing: string[] = [];
  const visit = (node: ts.Node): void => {
    const opening = openingOf(node);
    if (opening && attributeOf(opening, "legend") && !attributeOf(opening, "help"))
      missing.push(lineOf(node));
    if (opening && isField(node)) {
      const optionRow = attributeOf(opening, "data-help")?.initializer?.getText() === '"none"';
      const siblings =
        ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent) ? node.parent.children : [];
      if (!optionRow && !containsTip(node) && !siblings.some(isTip)) missing.push(lineOf(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return missing;
}
const keysIn = (text: string) =>
  [/<HelpTip k="([^"]+)"/g, /(?<![\w-])help="([^"]+)"/g].flatMap(re =>
    Array.from(text.matchAll(re), match => match[1])
  );

describe("بطاقات «؟» لكل حقل في شاشات التجهيز", () => {
  it.each(SETUP_FILES)("%s: كل اسم حقل يحمل بطاقة «؟» أو يُعلَن صف خيار", file => {
    expect(uncoveredFields(file, readFileSync(path.join(ROOT, file), "utf8"))).toEqual([]);
  });

  it("الفاحص يكتشف الحقل بلا بطاقة، ويقبل البطاقة داخله أو بجواره وصف الخيار المعلن", () => {
    const found = (jsx: string) => uncoveredFields("probe.tsx", `const a = (${jsx});`).length;
    expect(found("<div><label>الاسم<input /></label></div>")).toBe(1);
    expect(
      found('<fieldset><legend>النوع</legend><label data-help="none">خيار</label></fieldset>')
    ).toBe(1);
    expect(found('<label>خارجي<label>داخلي<HelpTip k="a.b" /></label></label>')).toBe(1);
    expect(found('<RadioChoices legend="التقويم" />')).toBe(1);
    expect(found('<label>\n  الاسم\n  <HelpTip k="a.b" />\n</label>')).toBe(0);
    expect(found('<div><label>الاسم</label><HelpTip k="a.b" /></div>')).toBe(0);
    expect(found('<RadioChoices legend="التقويم" help="a.b" />')).toBe(0);
  });

  it("كل مفتاح مستعمل له بطاقة، وكل بطاقة مستعملة", () => {
    const used = new Set(SETUP_FILES.flatMap(file => keysIn(source(file))));
    expect(Array.from(used).filter(key => !FIELD_HELP[key])).toEqual([]);
    expect(Object.keys(FIELD_HELP).filter(key => !used.has(key))).toEqual([]);
  });

  it("لا يتكرر مفتاح بين ملفات السجل", () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const [module, entries] of Object.entries(FIELD_HELP_MODULES))
      for (const key of Object.keys(entries)) {
        if (seen.has(key)) duplicates.push(`${key}: ${seen.get(key)} و${module}`);
        seen.set(key, module);
      }
    expect(duplicates).toEqual([]);
  });

  it("نص كل بطاقة واضح: ما هذا، وماذا يغيّر، وأين أثره، بلا لاتيني ولا رمز داخلي", () => {
    const problems: string[] = [];
    const codes = /[A-Za-z]|(^|[^؀-ۿ])ق\d{1,2}(?!\d)|W:|P:|§|\[[مص]\d|المرحلة\s?\d/;
    for (const [key, entry] of Object.entries(FIELD_HELP)) {
      for (const field of ["title", "what", "changes", "where"] as const)
        if (!entry[field]?.trim()) problems.push(`${key}.${field} فارغ`);
      for (const [field, text] of Object.entries(entry)) {
        if (typeof text !== "string") continue;
        if (codes.test(text)) problems.push(`${key}.${field}: ${text}`);
        if (field !== "title" && text.length > 320)
          problems.push(`${key}.${field} أطول من 320 حرفًا`);
      }
    }
    expect(problems).toEqual([]);
  });
});
