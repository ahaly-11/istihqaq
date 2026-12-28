/**
 * الهجرة 0024_storage_uploads على MySQL 8 حقيقية
 * 1) نص الهجرة: الجدول بـ IF NOT EXISTS، والفهرسان يمران بالإجراء المساعد، ولا DML، والإجراء يُحذف في آخرها، وschema.ts يطابقها.
 * 2) تطبيقها: الجدول بأعمدته وفهرسيه، ولا إجراء باقٍ. 3) حذف صفها وتطبيق ثانٍ ثم ثالث: النتيجة نفسها.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { afterAll, expect, it } from "vitest";
import { storageUploads } from "../../drizzle/schema";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";

const MIGRATION_0023 = "0023_otp_requester";
const MIGRATION_0024 = "0024_storage_uploads";
const statements = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0024}.sql`),
    "utf8"
  )
  .split("--> statement-breakpoint")
  .map(item => item.trim())
  .filter(Boolean);
const MIGRATION_TEST_TIMEOUT = 900_000;

async function rows<T = Record<string, unknown>>(raw: mysql.Pool, query: string) {
  const [result] = await raw.query<mysql.RowDataPacket[]>(query);
  return result as unknown as T[];
}
const recorded = async (raw: mysql.Pool) =>
  (await rows<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM __drizzle_migrations"))[0].n;
async function snapshot(raw: mysql.Pool) {
  return {
    columns: await rows(
      raw,
      "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'storage_uploads' ORDER BY ORDINAL_POSITION"
    ),
    indexes: await rows(
      raw,
      "SELECT INDEX_NAME AS i, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'storage_uploads' GROUP BY INDEX_NAME ORDER BY INDEX_NAME"
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%'"
    ),
  };
}

describeWithMysql("الهجرة 0024 على MySQL 8 حقيقية", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("نص الهجرة: CREATE TABLE بـ IF NOT EXISTS، ولا فهرس مباشر ولا DML، والإجراء يُحذف في آخرها، وschema.ts يطابقها", () => {
    expect(statements.join("\n")).not.toContain("?");
    for (const statement of statements) {
      const sql = statement
        .split("\n")
        .filter(line => !line.startsWith("--"))
        .join("\n")
        .trim();
      if (/^CREATE (UNIQUE )?INDEX/.test(sql))
        throw new Error(`CREATE INDEX مباشر: ${sql.slice(0, 120)}`);
      if (/^CREATE TABLE `/.test(sql))
        throw new Error(`CREATE TABLE بلا IF NOT EXISTS: ${sql.slice(0, 120)}`);
      if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
        throw new Error(`DML في 0024: ${sql.slice(0, 120)}`);
    }
    expect(statements.at(-1)).toBe("DROP PROCEDURE IF EXISTS `migration_add_index`;");
    const config = getTableConfig(storageUploads);
    expect(config.columns.map(column => column.name)).toEqual([
      "id",
      "storageKey",
      "userId",
      "sizeBytes",
      "createdAt",
    ]);
    expect(config.indexes.map(item => item.config.name).sort()).toEqual([
      "storage_uploads_created_idx",
      "storage_uploads_user_created_idx",
    ]);
    expect(config.foreignKeys).toEqual([]);
  });

  it(
    "تطبيق ثم تطبيقان آخران: الجدول بأعمدته وفهرسيه، ولا إجراء باقٍ، والنتيجة نفسها",
    async () => {
      const database = await createTestDatabase({
        label: "migration0024",
        migrationsFolder: migrationsFolderUpTo(MIGRATION_0023),
      });
      databases.push(database);
      const raw = database.raw;
      expect(await recorded(raw)).toBe(24);
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0024));
      expect(await recorded(raw)).toBe(25);
      const first = await snapshot(raw);
      expect(first).toEqual({
        columns: [
          { name: "id", type: "int", nullable: "NO" },
          { name: "storageKey", type: "text", nullable: "NO" },
          { name: "userId", type: "int", nullable: "NO" },
          { name: "sizeBytes", type: "int", nullable: "NO" },
          { name: "createdAt", type: "timestamp(3)", nullable: "NO" },
        ],
        indexes: [
          { i: "PRIMARY", c: "id" },
          { i: "storage_uploads_created_idx", c: "createdAt" },
          { i: "storage_uploads_user_created_idx", c: "userId,createdAt" },
        ],
        procedures: [],
      });
      await raw.query(
        "INSERT INTO storage_uploads (storageKey, userId, sizeBytes, createdAt) VALUES ('support-applications/u1/a.pdf', 1, 10, NOW(3))"
      );
      for (let round = 0; round < 2; round += 1) {
        await raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1");
        expect(await recorded(raw)).toBe(24);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0024));
        expect(await recorded(raw)).toBe(25);
        expect(await snapshot(raw)).toEqual(first);
        expect(
          (await rows<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM storage_uploads"))[0].n
        ).toBe(1);
      }
    },
    MIGRATION_TEST_TIMEOUT
  );
});
