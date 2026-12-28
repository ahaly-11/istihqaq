/**
 * الهجرة 0023_otp_requester على MySQL 8 حقيقية بصف تحدٍّ قائم
 * 1) نص الهجرة: العمود يمر بالإجراء المساعد، ولا DML، والإجراء يُحذف في آخرها، وschema.ts يطابقها.
 * 2) تطبيقها: requesterHash عمود varchar(64) يقبل NULL، والصف القائم كما هو وقيمته NULL، ولا إجراء باقٍ.
 * 3) حذف صفها وتطبيق ثانٍ ثم ثالث: النتيجة نفسها.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { afterAll, expect, it } from "vitest";
import { authOtpChallenges } from "../../drizzle/schema";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";

const MIGRATION_0022 = "0022_dictionary_drafts";
const MIGRATION_0023 = "0023_otp_requester";
const statements = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0023}.sql`),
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
const challengesNow = (raw: mysql.Pool) =>
  rows(
    raw,
    "SELECT id, phone, codeHash, attempts, consumedAt, createdAt FROM auth_otp_challenges ORDER BY id"
  );
async function snapshot(raw: mysql.Pool) {
  return {
    column: await rows(
      raw,
      "SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'auth_otp_challenges' AND COLUMN_NAME = 'requesterHash'"
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%'"
    ),
  };
}

describeWithMysql("الهجرة 0023 على MySQL 8 حقيقية بصف تحدٍّ قائم", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("نص الهجرة: لا استفهام لاتيني ولا DML، والعمود يمر بالإجراء، والإجراء يُحذف في آخرها، وschema.ts يطابقها", () => {
    expect(statements.join("\n")).not.toContain("?");
    for (const statement of statements) {
      const sql = statement
        .split("\n")
        .filter(line => !line.startsWith("--"))
        .join("\n")
        .trim();
      if (/^ALTER TABLE `[^`]+` ADD /.test(sql))
        throw new Error(`ALTER ADD مباشر: ${sql.slice(0, 120)}`);
      if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
        throw new Error(`DML في 0023: ${sql.slice(0, 120)}`);
    }
    expect(statements.at(-1)).toBe("DROP PROCEDURE IF EXISTS `migration_add_column`;");
    const column = getTableConfig(authOtpChallenges).columns.find(
      item => item.name === "requesterHash"
    );
    expect(column && { type: column.getSQLType(), notNull: column.notNull }).toEqual({
      type: "varchar(64)",
      notNull: false,
    });
  });

  it(
    "تطبيق ثم تطبيقان آخران: العمود NULL للصف القائم، ولا إجراء باقٍ، والنتيجة نفسها",
    async () => {
      const database = await createTestDatabase({
        label: "migration0023",
        migrationsFolder: migrationsFolderUpTo(MIGRATION_0022),
      });
      databases.push(database);
      const raw = database.raw;
      expect(await recorded(raw)).toBe(23);
      await raw.query(
        "INSERT INTO auth_otp_challenges (phone, codeHash, expiresAt, attempts, createdAt) VALUES ('+966500000099', REPEAT('a', 64), NOW(), 2, NOW())"
      );
      const before = await challengesNow(raw);

      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0023));
      expect(await recorded(raw)).toBe(24);
      const first = await snapshot(raw);
      expect(first).toEqual({
        column: [{ type: "varchar(64)", nullable: "YES", def: null }],
        procedures: [],
      });
      expect(await challengesNow(raw)).toEqual(before);
      expect(
        (
          await rows<{ n: number }>(
            raw,
            "SELECT COUNT(*) AS n FROM auth_otp_challenges WHERE requesterHash IS NOT NULL"
          )
        )[0].n
      ).toBe(0);

      for (let round = 0; round < 2; round += 1) {
        await raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1");
        expect(await recorded(raw)).toBe(23);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0023));
        expect(await recorded(raw)).toBe(24);
        expect(await snapshot(raw)).toEqual(first);
        expect(await challengesNow(raw)).toEqual(before);
      }
    },
    MIGRATION_TEST_TIMEOUT
  );
});
