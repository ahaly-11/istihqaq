import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import mysql from "mysql2/promise";
import os from "os";
import path from "path";
import {
  countJournalEntries,
  MIGRATIONS_TABLE,
  resolveMigrationMode,
  resolveMigrationsFolder,
  runMigrations,
} from "./migrate";

const projectRoot = path.resolve(import.meta.dirname, "../..");
const drizzleDir = path.join(projectRoot, "drizzle");
const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "istihqaq-migrate-"));
  tempDirs.push(dir);
  return dir;
}

function writeJournal(dir: string) {
  fs.mkdirSync(path.join(dir, "meta"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "mysql", entries: [] })
  );
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe("وضع تطبيق الهجرات عند الإقلاع", () => {
  it("مفعل افتراضيًا في الإنتاج، ومعطل افتراضيًا في التطوير", () => {
    expect(resolveMigrationMode([], { NODE_ENV: "production" })).toBe("startup");
    expect(resolveMigrationMode([], { NODE_ENV: "development" })).toBe("skip");
    expect(resolveMigrationMode([], {})).toBe("skip");
  });

  it("RUN_MIGRATIONS=false يعطله في الإنتاج، وRUN_MIGRATIONS=true يفعله في التطوير", () => {
    expect(resolveMigrationMode([], { NODE_ENV: "production", RUN_MIGRATIONS: "false" })).toBe(
      "skip"
    );
    expect(resolveMigrationMode([], { NODE_ENV: "development", RUN_MIGRATIONS: "true" })).toBe(
      "startup"
    );
  });

  it("--migrate-only يطبق الهجرات ثم يخرج مهما كانت البيئة", () => {
    expect(
      resolveMigrationMode(["node", "dist/index.js", "--migrate-only"], {
        NODE_ENV: "production",
        RUN_MIGRATIONS: "false",
      })
    ).toBe("only");
  });
});

describe("مجلد الهجرات", () => {
  it("يجد ./drizzle في التطوير انطلاقًا من server/_core", () => {
    expect(
      resolveMigrationsFolder({}, path.join(projectRoot, "server", "_core"), os.tmpdir())
    ).toBe(drizzleDir);
  });

  it("يجد /app/drizzle في الصورة انطلاقًا من dist/index.js", () => {
    const app = makeTempDir();
    fs.mkdirSync(path.join(app, "dist"));
    writeJournal(path.join(app, "drizzle"));
    expect(resolveMigrationsFolder({}, path.join(app, "dist"), "/")).toBe(
      path.join(app, "drizzle")
    );
  });

  it("يحترم MIGRATIONS_DIR ويرفض مجلدًا بلا سجل هجرات", () => {
    const custom = makeTempDir();
    writeJournal(custom);
    expect(resolveMigrationsFolder({ MIGRATIONS_DIR: custom }, os.tmpdir(), os.tmpdir())).toBe(
      custom
    );
    expect(() => resolveMigrationsFolder({ MIGRATIONS_DIR: makeTempDir() })).toThrow(
      /no meta\/_journal.json/
    );
    const empty = makeTempDir();
    expect(() => resolveMigrationsFolder({}, path.join(empty, "a", "b"), empty)).toThrow(
      /Migrations folder not found/
    );
  });

  it("لكل هجرة في السجل ملف SQL، ولا ملف SQL خارج السجل", () => {
    const journal = JSON.parse(
      fs.readFileSync(path.join(drizzleDir, "meta", "_journal.json"), "utf-8")
    ) as { entries: Array<{ tag: string }> };
    const sqlFiles = fs
      .readdirSync(drizzleDir)
      .filter(name => name.endsWith(".sql"))
      .sort();
    expect(journal.entries.map(entry => `${entry.tag}.sql`).sort()).toEqual(sqlFiles);
    expect(countJournalEntries(drizzleDir)).toBeGreaterThanOrEqual(14);
  });

  it("يرفض التشغيل بلا DATABASE_URL برسالة واضحة", async () => {
    await expect(
      runMigrations({ databaseUrl: "", migrationsFolder: drizzleDir, log: vi.fn() })
    ).rejects.toThrow(/DATABASE_URL is missing/);
  });
});

// Runs only against a disposable database, e.g.:
// docker run -d --name istihqaq-migrate-test -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=istihqaq -p 33308:3306 mysql:8.4
// MIGRATE_TEST_DATABASE_URL='mysql://root:root@127.0.0.1:33308/istihqaq?allowPublicKeyRetrieval=true' pnpm vitest run server/_core/migrate.test.ts
const testDatabaseUrl = process.env.MIGRATE_TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("تطبيق الهجرات على قاعدة MySQL جديدة", () => {
  it("يطبق كل هجرات المجلد، ثم لا يغير شيئًا في التشغيل الثاني", async () => {
    const inFolder = countJournalEntries(drizzleDir);
    const first = await runMigrations({
      databaseUrl: testDatabaseUrl,
      migrationsFolder: drizzleDir,
      log: vi.fn(),
    });
    expect(first).toMatchObject({ inFolder, appliedAfter: inFolder });
    const second = await runMigrations({
      databaseUrl: testDatabaseUrl,
      migrationsFolder: drizzleDir,
      log: vi.fn(),
    });
    expect(second).toMatchObject({ appliedBefore: inFolder, appliedAfter: inFolder });

    const connection = await mysql.createConnection(testDatabaseUrl!);
    try {
      const [rows] = await connection.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM \`${MIGRATIONS_TABLE}\``
      );
      expect(Number(rows[0]?.n)).toBe(inFolder);
      const [tables] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> ?",
        [MIGRATIONS_TABLE]
      );
      expect(Number(tables[0]?.n)).toBeGreaterThan(0);
    } finally {
      await connection.end();
    }
    // سبب المهلة الطويلة: في التشغيل الكامل للاختبارات (STRICT_GATE=1 مع MIGRATE_TEST_DATABASE_URL) تعمل اختبارات الهجرة الأخرى معًا على الخادم نفسه
    // (263 و275 ثانية لكل منها)، فتجاوز هذا الاختبار 120 ثانية مرتين وهو يمر منفردًا في 30. المهلة كمهلة اختبارات الهجرة الأخرى
    // (MIGRATION_TEST_TIMEOUT في server/test/migration00*.integration.test.ts)، والتوقعات كما هي.
  }, 900_000);
});
