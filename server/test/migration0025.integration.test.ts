/**
 * الهجرة 0025_integrity_indexes على MySQL 8 حقيقية
 * 1) نص الهجرة: كل فهرس يمر بالإجراء المساعد، ولا DML، والإجراء يُحذف في آخرها، وschema.ts يطابقها.
 * 2) تطبيقها: البريد الفريد يرفض التكرار ويقبل أكثر من NULL، والفهارس الثلاثة، ولا إجراء باقٍ. 3) حذف صفها وتطبيق ثانٍ ثم ثالث: النتيجة نفسها.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { afterAll, expect, it } from "vitest";
import { applicationEvents, jobRuns, users } from "../../drizzle/schema";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";

const MIGRATION_0024 = "0024_storage_uploads";
const MIGRATION_0025 = "0025_integrity_indexes";
const statements = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0025}.sql`),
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
    indexes: await rows(
      raw,
      "SELECT TABLE_NAME AS t, INDEX_NAME AS i, NON_UNIQUE AS u, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN ('users_email_unique', 'application_events_created_idx', 'job_runs_status_started_idx', 'job_runs_started_idx') GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE ORDER BY INDEX_NAME"
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%'"
    ),
  };
}

describeWithMysql("الهجرة 0025 على MySQL 8 حقيقية", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("نص الهجرة: لا فهرس ولا قيد مباشر ولا DML، والإجراء يُحذف في آخرها، وschema.ts يطابقها", () => {
    expect(statements.join("\n")).not.toContain("?");
    for (const statement of statements) {
      const sql = statement
        .split("\n")
        .filter(line => !line.startsWith("--"))
        .join("\n")
        .trim();
      if (/^(CREATE (UNIQUE )?INDEX|ALTER TABLE)/.test(sql))
        throw new Error(`فهرس أو قيد مباشر: ${sql.slice(0, 120)}`);
      if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
        throw new Error(`DML في 0025: ${sql.slice(0, 120)}`);
    }
    expect(statements.at(-1)).toBe("DROP PROCEDURE IF EXISTS `migration_add_index`;");
    expect(getTableConfig(users).columns.find(column => column.name === "email")?.isUnique).toBe(
      true
    );
    expect(getTableConfig(applicationEvents).indexes.map(item => item.config.name)).toContain(
      "application_events_created_idx"
    );
    expect(
      getTableConfig(jobRuns)
        .indexes.map(item => item.config.name)
        .sort()
    ).toEqual(["job_runs_job_started_idx", "job_runs_started_idx", "job_runs_status_started_idx"]);
  });

  it(
    "تطبيق ثم تطبيقان آخران: البريد الفريد والفهارس، ولا إجراء باقٍ، والنتيجة نفسها",
    async () => {
      const database = await createTestDatabase({
        label: "migration0025",
        migrationsFolder: migrationsFolderUpTo(MIGRATION_0024),
      });
      databases.push(database);
      const raw = database.raw;
      expect(await recorded(raw)).toBe(25);
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0025));
      expect(await recorded(raw)).toBe(26);
      const first = await snapshot(raw);
      expect(first).toEqual({
        indexes: [
          { t: "application_events", i: "application_events_created_idx", u: 1, c: "createdAt" },
          { t: "job_runs", i: "job_runs_started_idx", u: 1, c: "startedAt" },
          { t: "job_runs", i: "job_runs_status_started_idx", u: 1, c: "status,startedAt" },
          { t: "users", i: "users_email_unique", u: 0, c: "email" },
        ],
        procedures: [],
      });
      // المتقدمون بلا بريد كُثر، والبريد المكرر يُرفض.
      await raw.query(
        "INSERT INTO users (openId, role) VALUES ('m25_a', 'applicant'), ('m25_b', 'applicant')"
      );
      await raw.query(
        "INSERT INTO users (openId, email, role) VALUES ('m25_staff', 'staff@example.test', 'staff')"
      );
      await expect(
        raw.query(
          "INSERT INTO users (openId, email, role) VALUES ('m25_dup', 'staff@example.test', 'staff')"
        )
      ).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
      for (let round = 0; round < 2; round += 1) {
        await raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1");
        expect(await recorded(raw)).toBe(25);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0025));
        expect(await recorded(raw)).toBe(26);
        expect(await snapshot(raw)).toEqual(first);
        expect(
          (
            await rows<{ n: number }>(
              raw,
              "SELECT COUNT(*) AS n FROM users WHERE openId LIKE 'm25_%'"
            )
          )[0].n
        ).toBe(3);
      }
    },
    MIGRATION_TEST_TIMEOUT
  );
});
