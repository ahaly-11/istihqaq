/**
 * قوالب قواعد الاختبار وتنظيفها (بلا vitest، فيستعملها server/test/prune.ts خارج الجناح). يستوردها server/test/db.ts.
 * قالب مهاجَر واحد لكل محتوى هجرات: تطبيق الهجرات كلها يستغرق ثوانٍ كثيرة، فتُطبَّق مرة على قالب (istihqaq_tpl_<بصمة>)
 * ثم تُنسخ بنيته وبياناته لكل قاعدة اختبار. القوالب مشتركة بين نسخ العمل المتوازية، فلا يُحذف قالب إلا بعد 24 ساعة بلا استعمال.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { MIGRATIONS_FOLDER } from "./migrations";

/** خادم الاختبار الافتراضي (خدمة mysql-test في docker-compose.local.yml). */
export const DEFAULT_TEST_MYSQL_URL = "mysql://root:istihqaq-test-root@127.0.0.1:33307";
export const TEST_DATABASE_PREFIX = "istihqaq_t_";
export const TEMPLATE_PREFIX = "istihqaq_tpl_";
export const TEMPLATE_READY_TABLE = "__istihqaq_template_ready";
const STALE_DATABASE_MS = 2 * 60 * 60 * 1000;

export function migrationsFingerprint(folder: string): string {
  const hash = createHash("sha256");
  const journal = fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8");
  hash.update(journal);
  for (const entry of (JSON.parse(journal) as { entries: Array<{ tag: string }> }).entries)
    hash.update(fs.readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8"));
  return hash.digest("hex").slice(0, 16);
}

const STALE_TEMPLATE_MS = 24 * 60 * 60 * 1000;
const quoteName = (name: string) => "`" + name.replace(/`/g, "") + "`";

/** ثوانٍ منذ آخر استعمال للقالب (usedAt)، أو null إن لم يُسجَّل (قالب أقدم من هذا الحقل). */
async function templateIdleSeconds(
  admin: mysql.Connection,
  template: string
): Promise<number | null> {
  try {
    const [rows] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT TIMESTAMPDIFF(SECOND, usedAt, NOW()) AS idle FROM ${quoteName(template)}.${quoteName(TEMPLATE_READY_TABLE)} WHERE id = 1`
    );
    return rows[0]?.idle === null || rows[0]?.idle === undefined ? null : Number(rows[0].idle);
  } catch {
    return null;
  }
}

/**
 * يحذف قواعد الاختبار اليتيمة (istihqaq_t_ الأقدم من ساعتين بـ CREATE_TIME، والعمر يُحسب في الخادم)، والقوالب غير المستعملة:
 * قالب بصمة أخرى يُحذف فقط إن مضت 24 ساعة على آخر استعمال (usedAt، وإلا CREATE_TIME) ولم يكن قفله محجوزًا. القالب الحالي لا يُحذف أبدًا.
 * force (pnpm test:db:prune) يحذف كل ما ليس قيد الاستعمال الآن بلا شرط عمر، عدا القالب الحالي.
 */
export async function dropStaleDatabases(
  admin: mysql.Connection,
  options: { force?: boolean } = {}
): Promise<string[]> {
  const keep = `${TEMPLATE_PREFIX}${migrationsFingerprint(MIGRATIONS_FOLDER)}`;
  const [rows] = await admin.query<mysql.RowDataPacket[]>(
    "SELECT s.SCHEMA_NAME AS name, TIMESTAMPDIFF(SECOND, MIN(t.CREATE_TIME), NOW()) AS ageSeconds FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME WHERE s.SCHEMA_NAME LIKE ? OR s.SCHEMA_NAME LIKE ? GROUP BY s.SCHEMA_NAME",
    [`${TEST_DATABASE_PREFIX}%`, `${TEMPLATE_PREFIX}%`]
  );
  const dropped: string[] = [];
  for (const row of rows) {
    const name = String(row.name);
    if (name === keep) continue;
    const ageSeconds =
      row.ageSeconds === null || row.ageSeconds === undefined ? null : Number(row.ageSeconds);
    if (name.startsWith(TEMPLATE_PREFIX)) {
      const [lock] = await admin.query<mysql.RowDataPacket[]>("SELECT IS_USED_LOCK(?) AS holder", [
        name,
      ]);
      if (lock[0]?.holder !== null && lock[0]?.holder !== undefined) continue;
      const idle = (await templateIdleSeconds(admin, name)) ?? ageSeconds;
      if (!options.force && (idle === null || idle * 1000 <= STALE_TEMPLATE_MS)) continue;
    } else if (!options.force && (ageSeconds === null || ageSeconds * 1000 <= STALE_DATABASE_MS))
      continue;
    await admin
      .query(`DROP DATABASE IF EXISTS ${quoteName(name)}`)
      .then(() => dropped.push(name))
      .catch(() => undefined);
  }
  return dropped;
}

/** يسجل استعمال القالب الآن (usedAt)، فلا تحذفه نسخة عمل أخرى ما دام مستعملًا. يضيف العمود لقالب قديم بلا usedAt. */
export async function touchTemplate(
  connection: mysql.Connection | mysql.PoolConnection,
  template: string
): Promise<void> {
  const touch = () =>
    connection.query(
      `REPLACE INTO ${quoteName(template)}.${quoteName(TEMPLATE_READY_TABLE)} (id, usedAt) VALUES (1, NOW())`
    );
  try {
    await touch();
  } catch {
    await connection
      .query(
        `ALTER TABLE ${quoteName(template)}.${quoteName(TEMPLATE_READY_TABLE)} ADD COLUMN usedAt datetime NULL`
      )
      .catch(() => undefined);
    await touch().catch(() => undefined);
  }
}
