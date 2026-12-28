/**
 * ما يعتمد عليه كل اتصال بالقاعدة: توقيت الجلسة UTC مهما كان توقيت الخادم، وهجرة قديمة أُضيفت لاحقًا لا تُتخطى صامتة.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPool } from "mysql2";
import mysql from "mysql2/promise";
import { afterEach, expect, it, vi } from "vitest";
import { describeWithMysql, getTestMysql, TEST_DATABASE_PREFIX } from "../test/db";
import { databaseLockName } from "./databaseLock";
import { pinPoolToUtc } from "./databaseTime";
import { runMigrations } from "./migrate";

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function emptyDatabase(): Promise<string> {
  const probe = await getTestMysql();
  const name = `${TEST_DATABASE_PREFIX}session_${randomBytes(5).toString("hex")}`;
  const admin = await mysql.createConnection({ uri: probe.url });
  await admin.query(`CREATE DATABASE \`${name}\``);
  cleanups.push(async () => {
    await admin.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await admin.end();
  });
  const url = new URL(probe.url);
  url.pathname = `/${name}`;
  return url.toString();
}

function migrationsFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "istihqaq-migrations-"));
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, "meta"));
  const entries: Array<{ idx: number; version: string; when: number; tag: string }> = [];
  return {
    folder,
    add(tag: string, when: number) {
      fs.writeFileSync(path.join(folder, `${tag}.sql`), `CREATE TABLE \`${tag}\` (id int);`);
      entries.push({ idx: entries.length, version: "5", when, tag });
      fs.writeFileSync(
        path.join(folder, "meta", "_journal.json"),
        JSON.stringify({ version: "7", dialect: "mysql", entries })
      );
    },
  };
}

describeWithMysql("جلسة قاعدة البيانات", () => {
  it("كل اتصال في المجمع على UTC ولو كان توقيت الخادم +03:00، فالقيم الافتراضية والمكتوبة متطابقة", async () => {
    const url = await emptyDatabase();
    const pool = createPool({ uri: url, connectionLimit: 3 });
    // يحاكي خادمًا توقيته +03:00: يُضبط على كل اتصال قبل التثبيت.
    pool.on("connection", connection => {
      connection.query("SET time_zone = '+03:00'");
    });
    pinPoolToUtc(pool);
    const db = pool.promise();
    cleanups.push(() => db.end());
    await db.query(
      "CREATE TABLE t (id int, written datetime, byDefault datetime DEFAULT CURRENT_TIMESTAMP)"
    );
    // كما يكتب drizzle أعمدة الوقت: نص UTC.
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await Promise.all(
      [1, 2, 3].map(id => db.query("INSERT INTO t (id, written) VALUES (?, ?)", [id, now]))
    );
    const [rows] = await db.query<mysql.RowDataPacket[]>(
      "SELECT @@session.time_zone AS zone, ABS(TIMESTAMPDIFF(SECOND, written, byDefault)) AS gap FROM t"
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.zone).toBe("+00:00");
      expect(Number(row.gap)).toBeLessThan(60);
    }
  });

  it("اتصال الخادم نفسه (getDb) على UTC", async () => {
    vi.stubEnv("DATABASE_URL", await emptyDatabase());
    cleanups.push(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    vi.resetModules();
    const { getDb } = await import("../db");
    const db = (await getDb())!;
    cleanups.push(() => (db.$client as unknown as ReturnType<typeof createPool>).promise().end());
    const [rows] = (await db.execute("SELECT @@session.time_zone AS zone")) as unknown as [
      Array<{ zone: string }>,
    ];
    expect(rows[0]?.zone).toBe("+00:00");
  });

  it("الخادم يضبط توقيته على UTC قبل أي وحدة أخرى، فلا تتأخر أعمدة date يومًا غرب UTC", () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, "index.ts"), "utf8");
    expect(source.match(/^import .*$/m)?.[0]).toContain('"./processTimeZone"');
  });

  it("هجرة أقدم من آخر مطبَّقة لا تُتخطى صامتة", async () => {
    const databaseUrl = await emptyDatabase();
    const migrations = migrationsFolder();
    migrations.add("first", 1000);
    migrations.add("third", 3000);
    const run = () =>
      runMigrations({ databaseUrl, migrationsFolder: migrations.folder, log: () => undefined });
    expect(await run()).toMatchObject({ appliedAfter: 2, inFolder: 2 });
    expect(await run()).toMatchObject({ appliedBefore: 2, appliedAfter: 2 });
    migrations.add("second", 2000);
    await expect(run()).rejects.toThrow(/1 migration\(s\).*skipped/);
  });

  it("قفل الهجرات والمهام مستقل لكل قاعدة على الخادم نفسه", () => {
    const one = databaseLockName("support_platform_jobs", "mysql://u:p@h:3306/one?x=1");
    expect(one).toBe(databaseLockName("support_platform_jobs", "mysql://other@h/one"));
    expect(one).not.toBe(databaseLockName("support_platform_jobs", "mysql://u:p@h:3306/two"));
    expect(one.length).toBeLessThanOrEqual(64);
    expect(databaseLockName("base", undefined)).toBe("base");
  });
});
