/**
 * عقد «لا محو» ومصفوفة الكتّاب: جداول للإضافة فقط، وكاتب وحيد لـ state، ومحورا التمويل والدفع على قيمتيهما الأوليين.
 * يحلل الكود المصدري بشجرة TypeScript (لا بنص حر، فلا تخدعه التعليقات) في server/ وshared/ وscripts/ عدا الاختبارات، ويثبت:
 *   1) لا update ولا delete على الجداول للإضافة فقط (application_events، institutional_decision_events، وما يُضاف لاحقًا إن وُجد في المخطط)،
 *      لا بـ drizzle ولا بـ SQL خام، ولا في هجرة إلا الاستثناء المسمّى. ولا مفتاح أجنبي يحذفها بالتتابع (MySQL حقيقية).
 *   2) لا يكتب support_applications.state غير server/workflow/executor.ts وقائمة الكتّاب القدامى المتناقصة (مع STRICT_GATE=1
 *      يجب ألا يبقى منها كاتب فعلًا)، وكل طلب يُنشأ بـ stateVersion أكبر من صفر (فلا صف يحتاج مزامنة).
 *   3) fundingStatus وpaymentStatus لا يُكتب فيهما غير القيمة الأولية: في الكود، وفي جدول الترحيل، وفي افتراضي الأعمدة، وفي البطاقات.
 *   4) لا كاتب لـ case_study_tasks.effectKey إلا ensureEffectTask (server/workflow/effectTasks.ts) وتعبئة 0017.
 *   5) dueAt وreminder{i}DueAt وextensionReason في application_deadlines كاتبها الوحيد server/workflow/deadlines.ts، ولا تكتب دراسة الحالة المهل ولا طلبات الاستكمال.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { is } from "drizzle-orm";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import * as schema from "../drizzle/schema";
import { AXIS_KEYS, AXIS_VALUES, INITIAL_AXES } from "@shared/workflow/axes";
import {
  LEGACY_APPLICATION_STATES,
  mapLegacyApplicationToAxes,
  type PreMigrationApplicationState,
} from "@shared/workflow/legacyState";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { describeWithMysql, useTestDatabase } from "./test/db";

const GATE = ["1", "true", "yes"].includes((process.env.STRICT_GATE ?? "").trim().toLowerCase());
const ROOT = path.resolve(import.meta.dirname, "..");
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

// ── المخطط: اسم التصدير في drizzle/schema.ts → اسم الجدول في SQL ──
const TABLE_BY_EXPORT = new Map<string, string>(
  Object.entries(schema)
    .filter(([, value]) => is(value, MySqlTable))
    .map(([name, value]) => [name, getTableConfig(value as MySqlTable).name])
);
const SQL_TABLES = new Set(TABLE_BY_EXPORT.values());

/** الجداول للإضافة فقط. ما لم يُنشأ بعد يُفحص تلقائيًا فور إضافته إلى المخطط. */
const APPEND_ONLY_TABLES = [
  "application_events",
  "institutional_decision_events",
  "deliberation_round_events",
  "sensitive_access_log",
] as const;
const appendOnlyPresent = APPEND_ONLY_TABLES.filter(table => SQL_TABLES.has(table));

/** هجرات مسموح لها بتعديل جدول للإضافة فقط، بأعمدة مسماة: تعبئة لمرة واحدة (إصلاح ظهور الملاحظات الداخلية). */
const MIGRATION_EXCEPTIONS: Readonly<
  Record<string, { table: string; columns: readonly string[]; reason: string }>
> = {
  "0017_workflow_axes.sql": {
    table: "application_events",
    columns: ["visibility", "applicantMessage"],
    reason: "تعبئة visibility وapplicantMessage لأحداث التقديم القديمة مرة واحدة",
  },
};

/** الكاتب الوحيد لـ state. */
const STATE_WRITER = "server/workflow/executor.ts";
/**
 * لا كاتب لـ state غير المنفّذ: لا مهمة مزامنة ولا --resync في أداة المحاور، لأن الاختبار «كل طلب يُنشأ بـ stateVersion أكبر من صفر» أدناه
 * يثبت أن لا صف يحتاجهما.
 */
/** الإدراج الوحيد في support_applications: معالج T01 (saveDraftHandler)، يشغّله المنفّذ ثم يزيد stateVersion في المعاملة نفسها. */
const APPLICATION_CREATOR = "server/domain/applicationLifecycle.ts";
/**
 * الكتّاب القدامى المتناقصون: كل سطر هنا دين على ملفه حتى ينقل كتابته إلى المنفّذ. لا يُضاف إليها سطر جديد. مع STRICT_GATE=1 يجب ألا
 * يبقى أي منها كاتبًا لـ state، ومن زالت كتابته يُحذف سطره (يظهر todo يطلب ذلك).
 */
// القائمة فارغة: لا كاتب لـ state خارج المنفّذ، ولا يُضاف إليها.
const LEGACY_STATE_WRITERS: Readonly<Record<string, string>> = {};
/** ملفات دعم اختبار ليست *.test.ts. يُسمح لها بما يحاكي المنفّذ، بشرط ألا يستوردها أي ملف إنتاج. */
const TEST_SUPPORT_FILES: Readonly<Record<string, string>> = {
  // مثبّت الاختبار (closedRound) يبني ما تتركه T13 ثم T14 ثم T16 مباشرة في الجداول، ومنه state المشتق بـ deriveLegacyState
  // من المحاور نفسها، لاختبارات القرار والمنفعة بفئات جولة لا تُبلغ بالأصوات بسهولة (unanimity_undetermined وغيرها). المسار الحقيقي كاملًا
  // مختبر في casework.referral.integration.test.ts وcommittee.integration.test.ts. لا يستورده أي ملف إنتاج (الاختبار أدناه).
  "server/routers/applicationFlow.decision.support.ts": "مثبّت جولة مغلقة لاختبارات اللجنة والقرار",
};
const EFFECT_KEY_WRITER = "server/workflow/effectTasks.ts";
const DEADLINE_WRITER = "server/workflow/deadlines.ts";
/** أعمدة المهلة التي تحدد الموعد وسببه (أثر extend وsupersede_and_open)، فلا يكتبها إلا deadlines.ts. */
const DEADLINE_SCHEDULE_COLUMNS = [
  "dueAt",
  "startsAt",
  "reminder1DueAt",
  "reminder2DueAt",
  "extensionReason",
  "extendedFromDeadlineId",
  "policySnapshot",
  "openKey",
] as const;
/** ملفات دراسة الحالة: لا تكتب المهل ولا طلبات الاستكمال مباشرة. */
const CASEWORK_FILES = [
  "server/routers/casework.ts",
  "server/domain/caseworkWorkflow.ts",
  "server/domain/caseworkValidation.ts",
] as const;

// ── جمع ملفات المصدر ──
const SOURCE_ROOTS = ["server", "shared", "scripts"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const isTestFile = (file: string) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || file.startsWith("server/test/");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE_EXTENSIONS.has(path.extname(entry))) out.push(full);
  }
  return out;
}
const ALL_FILES = SOURCE_ROOTS.flatMap(root => walk(path.join(ROOT, root))).map(file => ({
  abs: file,
  rel: rel(file),
}));
const RUNTIME_FILES = ALL_FILES.filter(file => !isTestFile(file.rel));
const SCANNED_FILES = RUNTIME_FILES.filter(file => !TEST_SUPPORT_FILES[file.rel]);

// ── تحليل الكتابات بشجرة TypeScript ──
type Payload = {
  keys: Set<string>;
  literals: Map<string, string[]>;
  opaque: boolean;
  callee?: string;
};
/**
 * replace: REPLACE INTO يحذف الصف القديم ويدرج غيره، فهو حذف على جدول للإضافة فقط ويُعدّ كاتبًا لأعمدته كالإدراج.
 * والإدراج مع التحديث عند التعارض (ON DUPLICATE KEY UPDATE في SQL، و.onDuplicateKeyUpdate({ set }) في drizzle) كتابتان: insert بأعمدة
 * الإدراج، وupdate بأعمدة جملة التحديث، فلا يمر تعديل سجل أو كتابة state أو قيمة محور عبر upsert.
 */
type WriteOp = "insert" | "update" | "delete" | "replace";
type Write = {
  file: string;
  line: number;
  table: string;
  op: WriteOp;
  via: "drizzle" | "sql";
  payload: Payload;
  statement: string;
};

const emptyPayload = (opaque: boolean): Payload => ({
  keys: new Set(),
  literals: new Map(),
  opaque,
});
function mergePayloads(parts: Payload[]): Payload {
  const merged = emptyPayload(parts.some(part => part.opaque));
  for (const part of parts) {
    part.keys.forEach(key => merged.keys.add(key));
    part.literals.forEach((values, key) =>
      merged.literals.set(key, [...(merged.literals.get(key) ?? []), ...values])
    );
  }
  return merged;
}
const stringValue = (node: ts.Expression | undefined): string | null =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

/** مفاتيح الحمولة في .set(...) و.values(...): الكائن الحرفي ومفرداته، والشرطي بفرعيه، والمصفوفة بعناصرها. غير ذلك معتم. */
function analysePayload(node: ts.Expression | undefined): Payload {
  if (!node) return emptyPayload(true);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    return analysePayload(node.expression);
  if (ts.isConditionalExpression(node))
    return mergePayloads([analysePayload(node.whenTrue), analysePayload(node.whenFalse)]);
  if (ts.isArrayLiteralExpression(node))
    return mergePayloads(node.elements.map(element => analysePayload(element as ts.Expression)));
  if (ts.isObjectLiteralExpression(node)) {
    const result = emptyPayload(false);
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        // ...(cond ? { a } : {}) يُحلل بفرعيه؛ وانتشار متغير أو استدعاء يبقى معتمًا.
        const spread = analysePayload(property.expression);
        const merged = mergePayloads([result, spread]);
        result.keys = merged.keys;
        result.literals = merged.literals;
        result.opaque = merged.opaque;
      } else if (ts.isShorthandPropertyAssignment(property)) {
        result.keys.add(property.name.text);
        result.literals.set(property.name.text, [
          ...(result.literals.get(property.name.text) ?? []),
          "<expr>",
        ]);
      } else if (ts.isPropertyAssignment(property)) {
        const name =
          ts.isIdentifier(property.name) ||
          ts.isStringLiteral(property.name) ||
          ts.isNumericLiteral(property.name)
            ? property.name.text
            : null;
        if (name === null) {
          result.opaque = true;
          continue;
        }
        result.keys.add(name);
        result.literals.set(name, [
          ...(result.literals.get(name) ?? []),
          stringValue(property.initializer) ?? "<expr>",
        ]);
      } else result.opaque = true;
    }
    return result;
  }
  const opaque = emptyPayload(true);
  if (ts.isCallExpression(node)) opaque.callee = node.expression.getText();
  return opaque;
}

const SQL_WRITE =
  /\b(UPDATE|DELETE\s+FROM|INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+INTO|TRUNCATE(?:\s+TABLE)?)\s+`?([A-Za-z_][A-Za-z0-9_]*)`?/gi;
const ON_DUPLICATE = /\bON\s+DUPLICATE\s+KEY\s+UPDATE\b([\s\S]*)$/i;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** يقسم نصًا على الفواصل في المستوى الأعلى (لا داخل أقواس ولا داخل نص بين علامتي تنصيص). */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
/** يعيد ما داخل القوس الذي يبدأ عند open (مع مراعاة التداخل والتنصيص)، وموضع ما بعد قوس الإغلاق. */
function parenthesised(text: string, open: number): { inner: string; after: number } | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return { inner: text.slice(open + 1, i), after: i + 1 };
  }
  return null;
}
/** يقطع النص عند أول موضع في المستوى الأعلى يطابق stop (تعبير sticky)، فلا يقطعه WHERE داخل استعلام فرعي. */
function cutAtTopLevel(text: string, stop: RegExp): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0 && (i === 0 || /\W/.test(text[i - 1]))) {
      stop.lastIndex = i;
      if (stop.test(text)) return text.slice(0, i);
    }
  }
  return text;
}
const sqlLiteral = (value: string): string => /^\s*'([^']*)'\s*$/.exec(value)?.[1] ?? "<expr>";

/** أعمدة جملة SET (أو جملة ON DUPLICATE KEY UPDATE) وقيمها الحرفية. */
function setClauseColumns(clause: string, into: Payload): void {
  for (const assignment of splitTopLevel(clause)) {
    const match =
      /^\s*(?:`?[A-Za-z_][A-Za-z0-9_]*`?\.)?`?([A-Za-z_][A-Za-z0-9_]*)`?\s*=([\s\S]*)$/.exec(
        assignment
      );
    if (!match) {
      if (assignment.trim()) into.opaque = true;
      continue;
    }
    into.keys.add(match[1]);
    into.literals.set(match[1], [...(into.literals.get(match[1]) ?? []), sqlLiteral(match[2])]);
  }
}

/**
 * أعمدة كتابة SQL خام وقيمها الحرفية (تقريبي، يكفي لأسماء الأعمدة المحمية). statement يبدأ بالفعل واسم الجدول.
 * UPDATE: جملة SET. وINSERT/REPLACE: قائمة الأعمدة مع صف VALUES الأول بالموضع، أو صيغة SET؛ وغير ذلك (VALUES بلا قائمة أعمدة) معتم.
 */
function sqlColumns(statement: string, op: WriteOp): Payload {
  const result = emptyPayload(false);
  const head = new RegExp(SQL_WRITE.source, "i").exec(statement);
  const tail = (head ? statement.slice(head.index + head[0].length) : statement).replace(
    ON_DUPLICATE,
    ""
  );
  if (op === "update") {
    const set = /\bSET\b/i.exec(tail);
    if (set)
      setClauseColumns(
        cutAtTopLevel(tail.slice(set.index + set[0].length), /\b(?:WHERE|ORDER\s+BY|LIMIT)\b/iy),
        result
      );
    else result.opaque = true;
  } else if (op === "insert" || op === "replace") {
    const trimmed = tail.trimStart();
    if (/^SET\b/i.test(trimmed)) setClauseColumns(trimmed.replace(/^SET\b/i, ""), result);
    else if (trimmed.startsWith("(")) {
      const columns = parenthesised(trimmed, 0);
      if (!columns) return emptyPayload(true);
      const names = splitTopLevel(columns.inner).map(column => column.trim().replace(/`/g, ""));
      const valuesAt = /^\s*VALUES?\s*\(/i.exec(trimmed.slice(columns.after));
      const values = valuesAt
        ? parenthesised(trimmed, columns.after + valuesAt[0].length - 1)
        : null;
      const row = values ? splitTopLevel(values.inner) : [];
      names.forEach((name, index) => {
        if (!IDENTIFIER.test(name)) {
          result.opaque = true;
          return;
        }
        result.keys.add(name);
        result.literals.set(name, [
          ...(result.literals.get(name) ?? []),
          row[index] === undefined ? "<expr>" : sqlLiteral(row[index]),
        ]);
      });
    } else result.opaque = true;
  }
  return result;
}

type SqlWrite = { op: WriteOp; table: string; statement: string; payload: Payload };
function sqlWritesIn(text: string): SqlWrite[] {
  const found: SqlWrite[] = [];
  for (const match of text.matchAll(SQL_WRITE)) {
    const table = match[2];
    if (!SQL_TABLES.has(table)) continue;
    const verb = match[1].toUpperCase();
    const op: WriteOp = verb.startsWith("UPDATE")
      ? "update"
      : verb.startsWith("DELETE") || verb.startsWith("TRUNCATE")
        ? "delete"
        : verb.startsWith("REPLACE")
          ? "replace"
          : "insert";
    const rest = text.slice(match.index!);
    const end = rest.indexOf(";");
    const statement = end >= 0 ? rest.slice(0, end) : rest;
    found.push({ op, table, statement, payload: sqlColumns(statement, op) });
    // INSERT ... ON DUPLICATE KEY UPDATE: تحديث فعلي للصف القائم بأعمدة الجملة.
    const upsert = op === "insert" ? ON_DUPLICATE.exec(statement) : null;
    if (upsert) {
      const payload = emptyPayload(false);
      setClauseColumns(upsert[1], payload);
      found.push({ op: "update", table, statement, payload });
    }
  }
  return found;
}

/** حمولة .onDuplicateKeyUpdate({ set: {...} }) في drizzle؛ وغير الكائن الحرفي أو set غير المقروء معتم. */
function upsertPayload(node: ts.Expression | undefined): Payload {
  if (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node))
  )
    return upsertPayload(node.expression);
  if (!node || !ts.isObjectLiteralExpression(node)) return emptyPayload(true);
  const set = node.properties.find(
    property =>
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === "set"
  );
  const opaqueRest = node.properties.some(
    property =>
      !ts.isPropertyAssignment(property) ||
      !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
  );
  const payload =
    set && ts.isPropertyAssignment(set) ? analysePayload(set.initializer) : emptyPayload(true);
  if (opaqueRest) payload.opaque = true;
  return payload;
}

/** يحلل نص ملف مصدر واحد ويعيد كل كتابة على جدول من جداول المخطط. */
function analyseSource(source: string, file: string): Write[] {
  const kind = /\.[cm]?jsx?$/.test(file)
    ? ts.ScriptKind.JS
    : file.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  // الأسماء المستعارة: import { applicationEvents as events }، والوصول عبر مساحة اسم (schema.applicationEvents).
  const aliases = new Map<string, string>(TABLE_BY_EXPORT);
  const writes: Write[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const tableOf = (node: ts.Expression | undefined): string | null => {
    if (!node) return null;
    if (ts.isIdentifier(node)) return aliases.get(node.text) ?? null;
    if (ts.isPropertyAccessExpression(node)) return TABLE_BY_EXPORT.get(node.name.text) ?? null;
    return null;
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportSpecifier(node) &&
      node.propertyName &&
      TABLE_BY_EXPORT.has(node.propertyName.text)
    )
      aliases.set(node.name.text, TABLE_BY_EXPORT.get(node.propertyName.text)!);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ["update", "insert", "delete"].includes(node.expression.name.text)
    ) {
      const table = tableOf(node.arguments[0]);
      if (table && node.arguments.length === 1) {
        const op = node.expression.name.text as "insert" | "update" | "delete";
        // صعود السلسلة: .update(t).set(x)، أو .insert(t).ignore().values(x).onDuplicateKeyUpdate({ set: y }).
        let current: ts.Node = node;
        let payload: Payload = emptyPayload(op !== "delete");
        let upsert: Payload | null = null;
        for (let hop = 0; hop < 6 && op !== "delete"; hop++) {
          const access = current.parent;
          if (
            !access ||
            !ts.isPropertyAccessExpression(access) ||
            !access.parent ||
            !ts.isCallExpression(access.parent) ||
            access.parent.expression !== access
          )
            break;
          const call = access.parent;
          if (op === "update" && access.name.text === "set") {
            payload = analysePayload(call.arguments[0]);
            break;
          }
          if (op === "insert" && access.name.text === "values")
            payload = analysePayload(call.arguments[0]);
          if (op === "insert" && access.name.text === "onDuplicateKeyUpdate") {
            upsert = upsertPayload(call.arguments[0]);
            break;
          }
          current = call;
        }
        let statement: ts.Node = node;
        while (
          statement.parent &&
          (ts.isPropertyAccessExpression(statement.parent) ||
            (ts.isCallExpression(statement.parent) && statement.parent.expression === statement))
        )
          statement = statement.parent;
        writes.push({
          file,
          line: lineOf(node),
          table,
          op,
          via: "drizzle",
          payload,
          statement: statement.getText(sf),
        });
        if (upsert)
          writes.push({
            file,
            line: lineOf(node),
            table,
            op: "update",
            via: "drizzle",
            payload: upsert,
            statement: statement.getText(sf),
          });
      }
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const text = ts.isTemplateExpression(node)
        ? [node.head.text, ...node.templateSpans.map(span => `?${span.literal.text}`)].join("")
        : node.text;
      for (const found of sqlWritesIn(text))
        writes.push({
          file,
          line: lineOf(node),
          table: found.table,
          op: found.op,
          via: "sql",
          payload: found.payload,
          statement: found.statement,
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return writes;
}

const WRITES: Write[] = SCANNED_FILES.flatMap(file =>
  analyseSource(readFileSync(file.abs, "utf8"), file.rel)
);
const where = (write: Write) =>
  `${write.file}:${write.line} (${write.via} ${write.op} ${write.table})`;
const writesTo = (table: string) => WRITES.filter(write => write.table === table);
const writesState = (write: Write) =>
  write.op !== "delete" && (write.payload.keys.has("state") || write.payload.opaque);
/** على جدول للإضافة فقط لا يُقبل إلا الإدراج الصافي: update وdelete وREPLACE (حذف ثم إدراج) وشق التحديث في upsert كلها مخالفة. */
const violatesAppendOnly = (write: Pick<Write, "table" | "op">) =>
  (appendOnlyPresent as readonly string[]).includes(write.table) && write.op !== "insert";
/** يحذف صفًا قائمًا: delete صريح أو REPLACE. */
const removesRows = (write: Pick<Write, "op">) => write.op === "delete" || write.op === "replace";

describe("المحلل نفسه يلتقط الكتابات (فلا يمر العقد على ماسح أعمى)", () => {
  it("يلتقط drizzle بالأسماء المستعارة والسلاسل والشرطي، وSQL الخام، ويتجاهل التعليقات", () => {
    const sample = [
      `import { applicationEvents as ev, supportApplications } from "../drizzle/schema";`,
      `// await tx.delete(ev) في تعليق لا يُعد`,
      `/* UPDATE application_events SET message = 'x' */`,
      `await tx.update(ev).set({ message: "x" }).where(1);`,
      `await db.insert(supportApplications).ignore().values({ state: "draft", fundingStatus: "reserved", ...rest });`,
      `await db.insert(supportApplications).values({ referenceCode, ...(proxy ? { submittedByUserId: 1 } : {}) });`,
      `await tx.update(supportApplications).set(flag ? { a: 1 } : { state: next });`,
      `await tx.update(supportApplications).set(legacyAxesColumns(mapping)).where(eq(supportApplications.stateVersion, 0));`,
      `await raw.query("DELETE FROM application_events WHERE id = ?");`,
      "await raw.query(`UPDATE support_applications SET paymentStatus = 'approved', stateVersion = 1 WHERE id = ${id}`);",
      'await raw.query("INSERT INTO `case_study_tasks` (`applicationId`, `effectKey`) VALUES (?, ?)");',
    ].join("\n");
    const writes = analyseSource(sample, "server/__sample__.ts");
    expect(
      writes.map(
        write =>
          `${write.via}:${write.op}:${write.table}:${[...write.payload.keys].sort().join(",")}:${write.payload.opaque ? "opaque" : "closed"}`
      )
    ).toEqual([
      "drizzle:update:application_events:message:closed",
      "drizzle:insert:support_applications:fundingStatus,state:opaque",
      "drizzle:insert:support_applications:referenceCode,submittedByUserId:closed",
      "drizzle:update:support_applications:a,state:closed",
      "drizzle:update:support_applications::opaque",
      "sql:delete:application_events::closed",
      "sql:update:support_applications:paymentStatus,stateVersion:closed",
      "sql:insert:case_study_tasks:applicationId,effectKey:closed",
    ]);
    expect(writes[1].payload.literals.get("fundingStatus")).toEqual(["reserved"]);
    expect(writes[4].payload.callee).toBe("legacyAxesColumns");
    expect(writes[4].statement).toContain("stateVersion");
    expect(writes[6].payload.literals.get("paymentStatus")).toEqual(["approved"]);
  });

  it("REPLACE INTO وupsert (ON DUPLICATE KEY UPDATE و.onDuplicateKeyUpdate) ليست إدراجًا صافيًا: تخالف الإضافة فقط وتكتب state والمحورين", () => {
    const sample = [
      `import { applicationEvents as ev, supportApplications, applicationDeadlines } from "../drizzle/schema";`,
      `await raw.query("REPLACE INTO application_events (applicationId, message) VALUES (?, 'x')");`,
      `await db.insert(ev).values({ applicationId: 1 }).onDuplicateKeyUpdate({ set: { message: "x" } });`,
      `await db.insert(supportApplications).ignore().values({ referenceCode }).onDuplicateKeyUpdate({ set: { state: "approved", fundingStatus: "reserved" } });`,
      `await db.insert(supportApplications).values({ referenceCode }).onDuplicateKeyUpdate(conflict);`,
      `await raw.query("INSERT INTO support_applications (referenceCode, paymentStatus) VALUES (?, 'approved') ON DUPLICATE KEY UPDATE state = VALUES(state), \`paymentStatus\` = 'succeeded'");`,
      `await raw.query("INSERT INTO application_events SET message = 'x', applicationId = ?");`,
      `await raw.query("INSERT INTO application_events VALUES (?, ?)");`,
      `await raw.query("REPLACE INTO application_deadlines (id, dueAt) VALUES (?, NOW())");`,
      `await raw.query("UPDATE application_events SET applicantMessage = (SELECT m FROM x WHERE y = 1), visibility = 'applicant' WHERE id = 1");`,
    ].join("\n");
    const writes = analyseSource(sample, "server/__sample__.ts");
    expect(
      writes.map(
        write =>
          `${write.via}:${write.op}:${write.table}:${[...write.payload.keys].sort().join(",")}:${write.payload.opaque ? "opaque" : "closed"}`
      )
    ).toEqual([
      "sql:replace:application_events:applicationId,message:closed",
      "drizzle:insert:application_events:applicationId:closed",
      "drizzle:update:application_events:message:closed",
      "drizzle:insert:support_applications:referenceCode:closed",
      "drizzle:update:support_applications:fundingStatus,state:closed",
      "drizzle:insert:support_applications:referenceCode:closed",
      "drizzle:update:support_applications::opaque",
      "sql:insert:support_applications:paymentStatus,referenceCode:closed",
      "sql:update:support_applications:paymentStatus,state:closed",
      "sql:insert:application_events:applicationId,message:closed",
      "sql:insert:application_events::opaque",
      "sql:replace:application_deadlines:dueAt,id:closed",
      "sql:update:application_events:applicantMessage,visibility:closed",
    ]);
    // الإضافة فقط: REPLACE وشق التحديث في upsert مخالفة، والإدراج الصافي مقبول.
    expect(writes.map(write => violatesAppendOnly(write))).toEqual([
      true,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    // مصفوفة state: شق التحديث بـ state صريح، والحمولة المعتمة، وجملة ON DUPLICATE KEY UPDATE كلها كتّاب.
    expect([writes[4], writes[6], writes[8]].every(writesState)).toBe(true);
    // المحوران: القيم الحرفية تصل إلى فحص القيمة الأولية من الإدراج بالموضع ومن جملة التحديث.
    expect(writes[4].payload.literals.get("fundingStatus")).toEqual(["reserved"]);
    expect(writes[7].payload.literals.get("paymentStatus")).toEqual(["approved"]);
    expect(writes[8].payload.literals.get("paymentStatus")).toEqual(["succeeded"]);
    // المهل: REPLACE حذف للصف القائم.
    expect(removesRows(writes[11])).toBe(true);
  });

  it("يرى كتابات حقيقية معروفة في المستودع، ويمسح عددًا معقولًا من الملفات", () => {
    expect(SCANNED_FILES.length).toBeGreaterThan(50);
    expect(
      WRITES.some(write => write.table === "application_events" && write.op === "insert")
    ).toBe(true);
    expect(
      WRITES.some(
        write =>
          write.file === EFFECT_KEY_WRITER &&
          write.table === "case_study_tasks" &&
          write.payload.keys.has("effectKey")
      )
    ).toBe(true);
  });
});

describe("1) الجداول للإضافة فقط: لا update ولا delete", () => {
  it(`لا تعديل ولا حذف في الكود على ${appendOnlyPresent.join(" و")}`, () => {
    expect(appendOnlyPresent).toEqual(
      expect.arrayContaining(["application_events", "institutional_decision_events"])
    );
    const offenders = WRITES.filter(violatesAppendOnly).map(where);
    expect(offenders).toEqual([]);
  });

  it("الهجرات لا تعدّل ولا تحذف منها إلا الاستثناء المسمّى بأعمدته (تعبئة 0017)", () => {
    const folder = path.join(ROOT, "drizzle");
    const offenders: string[] = [];
    for (const name of readdirSync(folder)
      .filter(entry => entry.endsWith(".sql"))
      .sort()) {
      const text = readFileSync(path.join(folder, name), "utf8");
      for (const found of sqlWritesIn(text)) {
        if (!violatesAppendOnly(found)) continue;
        const exception = MIGRATION_EXCEPTIONS[name];
        const columns = [...found.payload.keys];
        const allowed =
          exception &&
          exception.table === found.table &&
          found.op === "update" &&
          !found.payload.opaque &&
          !ON_DUPLICATE.test(found.statement) &&
          columns.length > 0 &&
          columns.every(column => exception.columns.includes(column));
        if (!allowed) offenders.push(`${name}: ${found.statement.slice(0, 160)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("2) مصفوفة كتّاب support_applications.state", () => {
  const stateWrites = writesTo("support_applications").filter(writesState);
  const writerFiles = [...new Set(stateWrites.map(write => write.file))].sort();

  it("لا كاتب لـ state خارج المنفّذ والقائمة المتناقصة", () => {
    const offenders = stateWrites
      .filter(write => write.file !== STATE_WRITER && !LEGACY_STATE_WRITERS[write.file])
      .map(write => `${where(write)}: ${write.payload.opaque ? "حمولة معتمة" : "state صريح"}`);
    expect(offenders).toEqual([]);
  });

  it("كل طلب يُنشأ بـ stateVersion أكبر من صفر، فلا صف يحتاج مزامنة الصورة القديمة", () => {
    // الإدراج الوحيد في الإنتاج داخل saveDraftHandler (معالج T01)، ولا يعمل إلا داخل المنفّذ: يقفل الصف الجديد ثم يكتب
    // stateVersion = stateVersion + 1 بشرط stateVersion = 0 في المعاملة نفسها (server/workflow/executor.ts)، وإلا تُلغى المعاملة كلها.
    // وتثبت الاختبارات المتكاملة القيمة بعد الإنشاء: stateVersion = 1 (applicationFlow.completion.test.ts وapplications.integration.test.ts).
    const inserts = writesTo("support_applications").filter(
      write => write.op === "insert" || write.op === "replace"
    );
    expect(inserts.map(write => write.file)).toEqual([APPLICATION_CREATOR]);
    const source = readFileSync(path.join(ROOT, APPLICATION_CREATOR), "utf8");
    const handler = source.slice(
      source.indexOf("export const saveDraftHandler"),
      source.indexOf("export const saveDraftHandler") + 4000
    );
    expect(handler).toContain("tx.insert(supportApplications)");
    expect(readFileSync(path.join(ROOT, STATE_WRITER), "utf8")).toMatch(
      /stateVersion:\s*sql`\$\{supportApplications\.stateVersion\} \+ 1`/
    );
  });

  it(
    GATE
      ? "STRICT_GATE: لم يبق كاتب قديم لـ state (القائمة المتناقصة فارغة فعلًا)"
      : "القائمة المتناقصة: لا كاتب قديم خارجها (ومع STRICT_GATE=1 يجب أن تفرغ)",
    () => {
      const legacy = stateWrites
        .filter(write => LEGACY_STATE_WRITERS[write.file])
        .map(write => `${where(write)} — ${LEGACY_STATE_WRITERS[write.file]}`);
      if (GATE) expect(legacy).toEqual([]);
      else
        expect(
          legacy.every(line =>
            Object.keys(LEGACY_STATE_WRITERS).some(file => line.startsWith(file))
          )
        ).toBe(true);
    }
  );

  for (const file of Object.keys(LEGACY_STATE_WRITERS)) {
    if (!writerFiles.includes(file))
      it.todo(`${file} لم يعد يكتب state: احذف سطره من LEGACY_STATE_WRITERS`);
  }

  it("ملفات دعم الاختبار لا يستوردها أي ملف إنتاج", () => {
    const offenders: string[] = [];
    for (const support of Object.keys(TEST_SUPPORT_FILES)) {
      const stem = path.basename(support).replace(/\.[cm]?[jt]sx?$/, "");
      for (const file of SCANNED_FILES)
        if (
          new RegExp(
            `from\\s+["'][^"']*${stem.replace(/\./g, "\\.")}["']|import\\(\\s*["'][^"']*${stem.replace(/\./g, "\\.")}["']`
          ).test(readFileSync(file.abs, "utf8"))
        )
          offenders.push(`${file.rel} ← ${support}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("3) محورا التمويل والدفع على قيمتيهما الأوليين", () => {
  const AXIS_PROPERTY: Record<string, "funding" | "payment"> = {
    fundingStatus: "funding",
    paymentStatus: "payment",
  };

  it("كل كتابة لـ fundingStatus أو paymentStatus في support_applications بالقيمة الأولية تمامًا (والمنفّذ وحده يكتبهما بالمحاور كاملة)", () => {
    const offenders: string[] = [];
    for (const write of writesTo("support_applications")) {
      if (write.file === STATE_WRITER) continue;
      for (const [column, axis] of Object.entries(AXIS_PROPERTY)) {
        for (const value of write.payload.literals.get(column) ?? [])
          if (value !== INITIAL_AXES[axis]) offenders.push(`${where(write)}: ${column} = ${value}`);
      }
      if (write.payload.opaque && !LEGACY_STATE_WRITERS[write.file])
        offenders.push(`${where(write)}: حمولة معتمة قد تكتب المحورين`);
    }
    expect(offenders).toEqual([]);
  });

  it("لا قيمة غير أولية للمحورين في أي تعديل محاور أو أعمدة في الكود (funding/fundingStatus/payment/paymentStatus)", () => {
    const nonInitial = {
      funding: AXIS_VALUES.funding.filter(value => value !== INITIAL_AXES.funding),
      payment: AXIS_VALUES.payment.filter(value => value !== INITIAL_AXES.payment),
    };
    const offenders: string[] = [];
    for (const file of SCANNED_FILES) {
      if (file.rel === "shared/workflow/axes.ts") continue;
      const sf = ts.createSourceFile(
        file.rel,
        readFileSync(file.abs, "utf8"),
        ts.ScriptTarget.Latest,
        true
      );
      const visit = (node: ts.Node): void => {
        if (
          ts.isPropertyAssignment(node) &&
          (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
        ) {
          const axis = (
            {
              funding: "funding",
              fundingStatus: "funding",
              payment: "payment",
              paymentStatus: "payment",
            } as const
          )[node.name.text as "funding"];
          const value = stringValue(node.initializer);
          if (axis && value !== null && (nonInitial[axis] as readonly string[]).includes(value))
            offenders.push(
              `${file.rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${node.name.text}: "${value}"`
            );
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it("لا بطاقة تغيّر المحورين، وجدول الترحيل يبقيهما أوليين لكل حالة قديمة", () => {
    for (const card of Object.values(TRANSITIONS)) {
      expect(card.mayChange, card.key).not.toContain("funding");
      expect(card.mayChange, card.key).not.toContain("payment");
      if (card.to !== "computed")
        expect([card.to.funding, card.to.payment], card.key).toEqual([undefined, undefined]);
    }
    const states: PreMigrationApplicationState[] = [
      ...LEGACY_APPLICATION_STATES,
      "exception_review",
    ];
    for (const state of states) {
      const mapping = mapLegacyApplicationToAxes({
        state,
        assignedCaseWorkerId: 7,
        latestFinalEvaluationOutcome: "eligible",
        earliestFinalEvaluationAt: new Date(0),
        latestDecisionResult: "approved",
        latestFinalDecision: { id: 1, result: "approved" },
        hasOpenReopening: false,
        draftHasSubmission: true,
        proposals: [{ status: "approved", approvalCount: 2, approvalsRequired: 2 }],
      });
      expect([mapping.axes.funding, mapping.axes.payment], state).toEqual([
        INITIAL_AXES.funding,
        INITIAL_AXES.payment,
      ]);
    }
    expect(AXIS_KEYS).toContain("funding");
  });
});

describe("4) مفتاح أثر القاعدة case_study_tasks.effectKey: ensureEffectTask وحده", () => {
  it("لا كتابة لـ effectKey خارج server/workflow/effectTasks.ts", () => {
    const offenders = writesTo("case_study_tasks")
      .filter(write => write.file !== EFFECT_KEY_WRITER && write.payload.keys.has("effectKey"))
      .map(where);
    expect(offenders).toEqual([]);
  });
});

describe("5) المهل وطلبات الاستكمال: deadlines.ts كاتب الموعد الوحيد، ولا تكتبها دراسة الحالة", () => {
  it("dueAt وreminder{i}DueAt وextensionReason وأعمدة الجدولة لا يكتبها غير deadlines.ts، ولا إدراج مهلة خارجه", () => {
    const offenders: string[] = [];
    for (const write of writesTo("application_deadlines")) {
      if (write.file === DEADLINE_WRITER) continue;
      if (write.op === "insert") offenders.push(`${where(write)}: إدراج مهلة`);
      else if (removesRows(write))
        offenders.push(`${where(write)}: حذف مهلة${write.op === "replace" ? " (REPLACE)" : ""}`);
      else if (write.payload.opaque) offenders.push(`${where(write)}: حمولة معتمة`);
      else
        for (const column of DEADLINE_SCHEDULE_COLUMNS)
          if (write.payload.keys.has(column)) offenders.push(`${where(write)}: ${column}`);
    }
    expect(offenders).toEqual([]);
  });

  it("ملفات دراسة الحالة لا تكتب application_deadlines ولا completion_requests مباشرة", () => {
    const offenders = WRITES.filter(
      write =>
        (CASEWORK_FILES as readonly string[]).includes(write.file) &&
        (write.table === "application_deadlines" || write.table === "completion_requests")
    ).map(where);
    expect(offenders).toEqual([]);
  });

  it("لا حذف لمهلة ولا لطلب استكمال في أي مكان (يُغلقان بحالة، لا محو)", () => {
    const offenders = WRITES.filter(
      write =>
        (write.table === "application_deadlines" || write.table === "completion_requests") &&
        removesRows(write)
    ).map(where);
    expect(offenders).toEqual([]);
  });
});

/**
 * سجلات المداولة والحوكمة لا تُعدَّل إلا بأعمدة الإبطال أو الإنهاء المسماة، ولا تُحذف
 * (الصوت لا يُعدَّل إلا بإبطاله مرة واحدة، والحزمة إلا بنسخها، والعضوية والتفويض إلا بإنهائهما أو إلغائهما). يُفحص كل جدول فور وجوده
 * في المخطط. تفرد «مرة واحدة» (IS NULL في شرط التحديث) يختبره المسار على MySQL؛ هنا الأعمدة المسموحة وحدها.
 */
const WRITE_ONCE_UPDATE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  committee_votes: ["invalidatedAt", "invalidationReason", "activeKey"],
  deliberation_packages: ["supersededAt", "supersededReason"],
  committee_memberships: ["effectiveTo", "endedByUserId", "endReason", "activeKey"],
  authority_delegations: ["revokedAt", "revokedByUserId"],
};

describe("6) الأصوات والحزم والعضويات والتفويضات تُبطل ولا تُعدَّل ولا تُحذف", () => {
  it("كل جدول من الأربعة في المخطط، وتحديثاته بأعمدة الإبطال أو الإنهاء وحدها، ولا حذف ولا REPLACE ولا حمولة معتمة", () => {
    expect(Object.keys(WRITE_ONCE_UPDATE_COLUMNS).filter(table => !SQL_TABLES.has(table))).toEqual(
      []
    );
    const offenders: string[] = [];
    for (const [table, columns] of Object.entries(WRITE_ONCE_UPDATE_COLUMNS)) {
      for (const write of writesTo(table)) {
        if (removesRows(write)) offenders.push(`${where(write)}: حذف`);
        else if (write.op === "update" && write.payload.opaque)
          offenders.push(`${where(write)}: حمولة معتمة`);
        else if (write.op === "update")
          for (const column of Array.from(write.payload.keys))
            if (!columns.includes(column)) offenders.push(`${where(write)}: ${column}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * الاعتراض لا يُعدَّل إلا بأعمدة دورته (الإسناد والفصل وروابط إعادة الفتح
 * والقرار البديل والتفويض وopenKey)، وعلامة الإيقاف إلا برفعها، والحكم البشري لا يُعدَّل أبدًا (التصحيح حكم جديد supersedesJudgmentId).
 * ولا حذف لأي منها.
 */
const APPEAL_UPDATE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  application_appeals: [
    "status",
    "reviewerUserId",
    "assignedAt",
    "resolution",
    "resolvedByUserId",
    "resolvedAt",
    "reopeningId",
    "replacementDecisionId",
    "delegationId",
    "openKey",
  ],
  grant_suspensions: ["liftedAt", "liftedByUserId", "activeKey", "note"],
  human_judgments: [],
};

describe("7) الاعتراض بأعمدة دورته، والإيقاف برفعه، والحكم البشري للإضافة فقط، ولا حذف", () => {
  it("كل جدول من الثلاثة في المخطط، وتحديثاته بالأعمدة المسماة وحدها، ولا حذف ولا REPLACE ولا حمولة معتمة", () => {
    expect(Object.keys(APPEAL_UPDATE_COLUMNS).filter(table => !SQL_TABLES.has(table))).toEqual([]);
    const offenders: string[] = [];
    for (const [table, columns] of Object.entries(APPEAL_UPDATE_COLUMNS)) {
      for (const write of writesTo(table)) {
        if (removesRows(write)) offenders.push(`${where(write)}: حذف`);
        else if (write.op === "update" && write.payload.opaque)
          offenders.push(`${where(write)}: حمولة معتمة`);
        else if (write.op === "update")
          for (const column of Array.from(write.payload.keys))
            if (!columns.includes(column)) offenders.push(`${where(write)}: ${column}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * لا DELETE في الجداول السبعة الجديدة، والتحديث محصور
 *  - application_items: أعمدة المحتوى، وأعمدة القرار (يكتبها committee.decideItems وحده، في server/routers/committee.ts)، والإزالة مرة واحدة.
 *  - household_members: أعمدة المحتوى، وeffectiveTo مرة واحدة. ولا ينتقل فرد بين أسرتين (householdId خارج القائمة).
 *  - benefit_commitments: status وcountedFrom وcountedUntil وreleasedAt وreleaseReason، بكاتبه الوحيد server/workflow/commitments.ts.
 *  - claim_links: المراجعة مرة واحدة من flagged، وclaim_links وclaim_fingerprints يكتبهما server/domain/claims.ts وحده.
 *  - application_household_snapshots وclaim_fingerprints وhouseholds: للإضافة فقط. واللقطة كاتبها الوحيد server/workflow/insertEvaluation.ts.
 */
const ITEM_CONTENT_COLUMNS = [
  "itemType",
  "description",
  "quantity",
  "estimatedAmount",
  "quotedAmount",
  "provenAmount",
  "counterpartyName",
  "debtOriginalAmount",
  "debtBalance",
  "debtSettlementAmount",
  "debtStartDate",
  "debtLastPaymentDate",
  "insuranceCompensation",
] as const;
const ITEM_DECISION_COLUMNS = [
  "decision",
  "approvedQuantity",
  "approvedAmount",
  "decisionReason",
  "decidedInRoundId",
  "decidedByUserId",
  "decidedAt",
] as const;
const ITEM_REMOVAL_COLUMNS = ["removedAt", "removedByUserId", "removedReason"] as const;
const HOUSEHOLD_ITEMS_UPDATE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  application_items: [...ITEM_CONTENT_COLUMNS, ...ITEM_DECISION_COLUMNS, ...ITEM_REMOVAL_COLUMNS],
  household_members: [
    "relation",
    "isDependent",
    "isChild",
    "birthDate",
    "healthCondition",
    "nationalIdHash",
    "hashKeyVersion",
    "effectiveFrom",
    "recordedByUserId",
    "effectiveTo",
  ],
  benefit_commitments: ["status", "countedFrom", "countedUntil", "releasedAt", "releaseReason"],
  claim_links: ["status", "reviewedByUserId", "reviewedAt", "note"],
  application_household_snapshots: [],
  claim_fingerprints: [],
  households: [],
};
/** الكاتب الوحيد (إدراجًا وتعديلًا) لكل جدول له كاتب واحد في العقد. */
const HOUSEHOLD_ITEMS_SOLE_WRITERS: Readonly<Record<string, string>> = {
  benefit_commitments: "server/workflow/commitments.ts",
  application_household_snapshots: "server/workflow/insertEvaluation.ts",
  claim_fingerprints: "server/domain/claims.ts",
  claim_links: "server/domain/claims.ts",
};
/** أعمدة قرار البند يكتبها committee.decideItems وحده. */
const ITEM_DECISION_WRITER = "server/routers/committee.ts";

describe("8) الأسرة والبنود والالتزامات والمطالبات بلا محو، والتحديث بأعمدة مسماة، وكاتب واحد حيث يُشترط", () => {
  it("الجداول السبعة في المخطط، وتحديثاتها بالأعمدة المسماة وحدها، ولا حذف ولا REPLACE ولا حمولة معتمة", () => {
    expect(
      Object.keys(HOUSEHOLD_ITEMS_UPDATE_COLUMNS).filter(table => !SQL_TABLES.has(table))
    ).toEqual([]);
    const offenders: string[] = [];
    for (const [table, columns] of Object.entries(HOUSEHOLD_ITEMS_UPDATE_COLUMNS)) {
      for (const write of writesTo(table)) {
        if (removesRows(write)) offenders.push(`${where(write)}: حذف`);
        else if (write.op === "update" && write.payload.opaque)
          offenders.push(`${where(write)}: حمولة معتمة`);
        else if (write.op === "update")
          for (const column of Array.from(write.payload.keys))
            if (!columns.includes(column)) offenders.push(`${where(write)}: ${column}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("كاتب الالتزامات واحد (commitments.ts)، واللقطة يكتبها insertEvaluation.ts وحده، والمطالبات claims.ts وحده، وقرار البند committee.ts وحده", () => {
    const offenders: string[] = [];
    for (const [table, writer] of Object.entries(HOUSEHOLD_ITEMS_SOLE_WRITERS))
      for (const write of writesTo(table))
        if (write.file !== writer) offenders.push(`${where(write)}: الكاتب الوحيد ${writer}`);
    for (const write of writesTo("application_items")) {
      if (write.op !== "update" || write.file === ITEM_DECISION_WRITER) continue;
      for (const column of ITEM_DECISION_COLUMNS)
        if (write.payload.keys.has(column))
          offenders.push(`${where(write)}: ${column} يكتبه ${ITEM_DECISION_WRITER} وحده`);
    }
    expect(offenders).toEqual([]);
    // الكاتبان الموجودان يكتبان فعلًا (فلا يمر العقد على ماسح لا يرى الجدول).
    expect(
      writesTo("benefit_commitments")
        .filter(write => write.file === "server/workflow/commitments.ts")
        .map(write => write.op)
        .sort()
    ).toEqual(expect.arrayContaining(["insert", "update"]));
    expect(
      writesTo("application_household_snapshots").map(write => `${write.file}:${write.op}`)
    ).toEqual(["server/workflow/insertEvaluation.ts:insert"]);
  });
});

describeWithMysql(
  "العقد على MySQL حقيقية: لا حذف بالتتابع للسجلات، وافتراضي المحورين القيمة الأولية",
  () => {
    const database = useTestDatabase({ bindAppDatabase: false });

    it("لا مفتاح أجنبي على جدول للإضافة فقط يحذف صفوفه أو يغيّرها بالتتابع", async () => {
      const [rows] = await database.raw.query(
        "SELECT TABLE_NAME AS tableName, CONSTRAINT_NAME AS name, DELETE_RULE AS onDelete, UPDATE_RULE AS onUpdate FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()"
      );
      const offenders = (
        rows as Array<{ tableName: string; name: string; onDelete: string; onUpdate: string }>
      )
        .filter(
          row =>
            (appendOnlyPresent as readonly string[]).includes(row.tableName) &&
            (["CASCADE", "SET NULL", "SET DEFAULT"].includes(row.onDelete) ||
              row.onUpdate === "CASCADE")
        )
        .map(
          row => `${row.tableName}.${row.name}: ON DELETE ${row.onDelete} ON UPDATE ${row.onUpdate}`
        );
      expect(offenders).toEqual([]);
    });

    it("افتراضي fundingStatus وpaymentStatus في القاعدة هو القيمة الأولية، والعمودان NOT NULL", async () => {
      const [rows] = await database.raw.query(
        "SELECT COLUMN_NAME AS name, COLUMN_DEFAULT AS def, IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_applications' AND COLUMN_NAME IN ('fundingStatus', 'paymentStatus') ORDER BY COLUMN_NAME"
      );
      expect(rows).toEqual([
        { name: "fundingStatus", def: INITIAL_AXES.funding, nullable: "NO" },
        { name: "paymentStatus", def: INITIAL_AXES.payment, nullable: "NO" },
      ]);
    });
  }
);
