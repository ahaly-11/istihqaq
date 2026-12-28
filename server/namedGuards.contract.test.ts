/**
 * حراس تمنع الصرف والذكاء الاصطناعي في القرار:
 *  1) لا كيان دفع ولا صرف (وحدة الصرف معطّلة في هذا الإصدار): حالة الدفع `not_created` دائمًا، ولا جدول دفع ولا صرف في المخطط ولا في الهجرات
 *     (القيمة الأولية للمحورين في appendOnly.contract.test.ts القسم 3). وgateStatus إجراء قراءة في موجّه benefits يعرض حاجز تعطيل الصرف،
 *     فيُختبر هنا أنه لم يُضف إجراء يكتب الدفع.
 *  2) لا ملف إنتاج يستورد عميل ذكاء اصطناعي، ولا حزمة له في package.json، ولا تُكتب حقيقة بلا `recordedByUserId` بشري
 *     (كل إدراج في application_facts يأخذه من ctx.user.id، ولا تعديل عليها، ولا تلمسها المهام المجدولة).
 *  3) لا دالة أهلية تقرأ `fundingStatus` (محرك القواعد، والمنطق النطاقي، والتقييم، وفحوص الدخول).
 * فحص نصي على المصدر، كبقية اختبارات العقد (appendOnly.contract.test.ts).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import { is } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../drizzle/schema";

const ROOT = path.resolve(import.meta.dirname, "..");
const isTest = (file: string) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || file.includes(`${path.sep}test${path.sep}`);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) {
      if (name === "node_modules") continue;
      walk(abs, out);
    } else if (/\.[cm]?[jt]sx?$/.test(name) && !isTest(abs)) out.push(abs);
  }
  return out;
}

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");
const PRODUCTION = [
  ...walk(path.join(ROOT, "server")),
  ...walk(path.join(ROOT, "shared")),
  ...walk(path.join(ROOT, "client", "src")),
].map(abs => ({ abs, rel: rel(abs), text: readFileSync(abs, "utf8") }));

/** حزم عملاء الذكاء الاصطناعي المعروفة، واستيراد إحداها أو وحدة llm محلية. */
const AI_PACKAGE =
  /^(openai|ai|@ai-sdk\/.+|@anthropic-ai\/.+|@google\/(generative-ai|genai)|@langchain\/.+|langchain|cohere-ai|ollama|@mistralai\/.+|groq-sdk)$/;
const AI_CLIENT_IMPORT =
  /(?:from\s+["']|import\(\s*["']|require\(\s*["'])(?:[^"']*\/llm(?:\.[jt]s)?|openai|ai|@ai-sdk\/[^"']+|@anthropic-ai\/[^"']+|@google\/(?:generative-ai|genai)|@langchain\/[^"']+|langchain(?:\/[^"']+)?|cohere-ai|ollama|@mistralai\/[^"']+|groq-sdk)["']/;

describe("لا ذكاء اصطناعي في القرار، ولا حقيقة بلا مسجّل بشري", () => {
  it("لا ملف إنتاج يستورد عميل ذكاء اصطناعي (وحدة llm أو حزمة SDK)، ولا حزمة له في package.json", () => {
    // الشرط: لا عميل ذكاء اصطناعي أصلًا (لا server/_core/llm.ts ولا حزمة SDK).
    expect(PRODUCTION.some(file => file.rel === "server/_core/llm.ts")).toBe(false);
    expect(AI_CLIENT_IMPORT.test(`import { invokeLLM } from "../_core/llm";`)).toBe(true);
    expect(AI_CLIENT_IMPORT.test(`import OpenAI from "openai";`)).toBe(true);
    expect(
      PRODUCTION.filter(file => AI_CLIENT_IMPORT.test(file.text)).map(file => file.rel)
    ).toEqual([]);
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(
      Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(name =>
        AI_PACKAGE.test(name)
      )
    ).toEqual([]);
  });

  it("كل إدراج في application_facts يأخذ recordedByUserId من ctx.user.id، ولا تعديل ولا SQL خام عليها", () => {
    const inserts: string[] = [];
    const offenders: string[] = [];
    for (const file of PRODUCTION) {
      for (const match of file.text.matchAll(/\.insert\(applicationFacts\)\s*\.values\(/g)) {
        const window = file.text.slice(match.index!, match.index! + 600);
        inserts.push(file.rel);
        if (!/recordedByUserId:\s*ctx\.user\.id\b/.test(window))
          offenders.push(`${file.rel}: insert بلا recordedByUserId: ctx.user.id`);
      }
      if (/\.update\(applicationFacts\)/.test(file.text))
        offenders.push(`${file.rel}: update(applicationFacts)`);
      if (
        /(INSERT\s+INTO|UPDATE)\s+`?application_facts`?/i.test(file.text) &&
        !file.rel.startsWith("drizzle/")
      )
        offenders.push(`${file.rel}: SQL خام على application_facts`);
    }
    expect(inserts.length).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it("المهام المجدولة (server/jobs) لا تكتب الحقائق ولا تقرأ جدولها", () => {
    const offenders = PRODUCTION.filter(
      file =>
        file.rel.startsWith("server/jobs/") && /applicationFacts|application_facts/.test(file.text)
    ).map(file => file.rel);
    expect(offenders).toEqual([]);
  });
});

describe("لا دالة أهلية تقرأ fundingStatus", () => {
  const ELIGIBILITY = (file: string) =>
    file === "server/rulesEngine.ts" ||
    (file.startsWith("server/domain/") && file.endsWith(".ts")) ||
    [
      "server/workflow/insertEvaluation.ts",
      "server/workflow/entryChecks.ts",
      "shared/numericRange.ts",
    ].includes(file);
  it("محرك القواعد والمنطق النطاقي والتقييم وفحوص الدخول لا تذكر fundingStatus ولا محور funding", () => {
    const scanned = PRODUCTION.filter(file => ELIGIBILITY(file.rel));
    expect(scanned.map(file => file.rel)).toContain("server/rulesEngine.ts");
    const offenders = scanned
      .filter(file =>
        /fundingStatus|\bfunding\s*[:?]|\.funding\b|\[\s*["']funding["']\s*\]/.test(file.text)
      )
      .map(file => file.rel);
    expect(offenders).toEqual([]);
  });
});

describe("لا كيان دفع ولا صرف (وحدة الصرف معطّلة في هذا الإصدار)", () => {
  it("لا جدول دفع أو صرف أو تمويل في المخطط", () => {
    const tables = Object.values(schema)
      .filter(value => is(value, MySqlTable))
      .map(table => getTableConfig(table as MySqlTable).name);
    expect(tables.length).toBeGreaterThan(10);
    expect(tables.filter(name => /pay|disburs|remittance|transfer/i.test(name))).toEqual([]);
  });

  it("ولا هجرة تنشئ جدولًا كهذا", () => {
    const dir = path.join(ROOT, "drizzle");
    const offenders = readdirSync(dir)
      .filter(name => name.endsWith(".sql"))
      .filter(name =>
        /CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?`?[a-z_]*(pay|disburs|remittance)[a-z_]*`?/i.test(
          readFileSync(path.join(dir, name), "utf8")
        )
      );
    expect(offenders).toEqual([]);
  });

  it("لا إجراء يكتب paymentStatus بغير not_created (ولا اسم إجراء للصرف في الموجّهات)", () => {
    const routers = PRODUCTION.filter(
      file => file.rel.startsWith("server/routers/") || file.rel === "server/routers.ts"
    );
    const writers = routers
      .filter(file => /paymentStatus\s*:\s*["'](?!not_created)/.test(file.text))
      .map(file => file.rel);
    // الإجراء مفتاح قيمته باني إجراء أو موجّه فرعي؛ وحقول الإدخال والعرض (مثل disbursementConditions) ليست إجراءات.
    const PAYMENT_PROCEDURE =
      /^\s*(disburse|pay|createPayment|executePayment|reconcile)\w*\s*:\s*(?:\w*[pP]rocedure|router)\b/gm;
    expect('  payOut: permissionProcedure("x")'.match(PAYMENT_PROCEDURE)).not.toBeNull();
    expect("  payments: router({".match(PAYMENT_PROCEDURE)).not.toBeNull();
    const procedures = routers.flatMap(file =>
      [...file.text.matchAll(PAYMENT_PROCEDURE)].map(match => `${file.rel}: ${match[1]}`)
    );
    expect(writers).toEqual([]);
    expect(procedures).toEqual([]);
  });
});
