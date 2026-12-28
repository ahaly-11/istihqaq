/**
 * أدوات الهجرات للاختبار والسكربتات المحلية، بلا اعتماد على vitest (يستوردها server/test/db.ts وسكربتات التشغيل).
 * لا تستعمل runMigrations: قفلها GET_LOCK عام على الخادم كله فيسلسل ملفات الاختبار المتوازية.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";

export const MIGRATIONS_FOLDER = path.resolve(import.meta.dirname, "..", "..", "drizzle");

/** مجلد هجرات مؤقت يحوي ما حتى `uptoTag` (شاملًا) من السجل، لاختبارات الترحيل على حالة قاعدة سابقة. */
export function migrationsFolderUpTo(
  uptoTag: string,
  options: { sqlOverrides?: Record<string, string> } = {}
): string {
  const journal = JSON.parse(
    fs.readFileSync(path.join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")
  ) as { entries: Array<{ tag: string }> };
  const index = journal.entries.findIndex(entry => entry.tag === uptoTag);
  if (index < 0) throw new Error(`هجرة غير موجودة في السجل: ${uptoTag}`);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "istihqaq-migrations-"));
  fs.mkdirSync(path.join(folder, "meta"));
  const entries = journal.entries.slice(0, index + 1);
  fs.writeFileSync(
    path.join(folder, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries }, null, 2)
  );
  for (const entry of entries) {
    const override = options.sqlOverrides?.[entry.tag];
    fs.writeFileSync(
      path.join(folder, `${entry.tag}.sql`),
      override ?? fs.readFileSync(path.join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), "utf8")
    );
  }
  return folder;
}

/** يطبق الهجرات على قاعدة بعينها بمُهجّر drizzle (معاملة واحدة، وصف لكل هجرة بعد آخر عبارة فيها). */
export async function applyMigrations(
  databaseUrl: string,
  migrationsFolder: string = MIGRATIONS_FOLDER
): Promise<void> {
  const connection = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false });
  try {
    await migrate(drizzle(connection), {
      migrationsFolder,
      migrationsTable: "__drizzle_migrations",
    });
  } finally {
    await connection.end().catch(() => undefined);
  }
}
