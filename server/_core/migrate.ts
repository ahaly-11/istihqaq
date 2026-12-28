import fs from "fs";
import mysql from "mysql2/promise";
import path from "path";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { databaseLockName } from "./databaseLock";
import { SESSION_TIME_ZONE } from "./databaseTime";

/**
 * تطبيق هجرات drizzle عند الإقلاع بمُهجّر drizzle-orm نفسه (اعتمادية إنتاج)، فلا تُحتاج drizzle-kit في الصورة.
 * يطبّق كل ما في مجلد الهجرات بترتيب سجلها (meta/_journal.json)، ويتخطى ما سُجّل في __drizzle_migrations،
 * فتشغيله مرة ثانية لا يغيّر شيئًا.
 */

type EnvSource = Record<string, string | undefined>;

export const MIGRATIONS_TABLE = "__drizzle_migrations";
/** قفل MySQL مسمّى يمنع نسختين من الخادم من تطبيق الهجرات في اللحظة نفسها. */
const MIGRATION_LOCK = "support_platform_migrations";
const MIGRATION_LOCK_TIMEOUT_SECONDS = 120;

export type MigrationMode = "startup" | "only" | "skip";

/**
 * "only": الأمر `--migrate-only` (يطبّق الهجرات ثم يخرج).
 * "startup": قبل بدء الاستماع، وهو الافتراضي في الإنتاج. RUN_MIGRATIONS=false يعطله، وRUN_MIGRATIONS=true يفعله خارج الإنتاج.
 */
export function resolveMigrationMode(
  argv: readonly string[] = process.argv,
  env: EnvSource = process.env
): MigrationMode {
  if (argv.includes("--migrate-only")) return "only";
  const flag = env.RUN_MIGRATIONS?.trim().toLowerCase();
  if (flag === "false") return "skip";
  if (flag === "true") return "startup";
  return env.NODE_ENV === "production" ? "startup" : "skip";
}

function isMigrationsFolder(dir: string): boolean {
  return fs.existsSync(path.join(dir, "meta", "_journal.json"));
}

/**
 * مجلد الهجرات: MIGRATIONS_DIR إن ضُبط، وإلا أول مجلد فيه meta/_journal.json من:
 * ../../drizzle (التطوير: server/_core) ثم ../drizzle (الصورة: dist/index.js بجوار /app/drizzle) ثم ./drizzle من مجلد التشغيل.
 */
export function resolveMigrationsFolder(
  env: EnvSource = process.env,
  baseDir: string = import.meta.dirname,
  cwd: string = process.cwd()
): string {
  const explicit = env.MIGRATIONS_DIR?.trim();
  if (explicit) {
    const dir = path.resolve(cwd, explicit);
    if (!isMigrationsFolder(dir))
      throw new Error(`MIGRATIONS_DIR has no meta/_journal.json: ${dir}`);
    return dir;
  }
  const candidates = [
    path.resolve(baseDir, "../..", "drizzle"),
    path.resolve(baseDir, "..", "drizzle"),
    path.resolve(cwd, "drizzle"),
  ];
  const found = candidates.find(isMigrationsFolder);
  if (!found)
    throw new Error(
      `Migrations folder not found (looked for meta/_journal.json in: ${candidates.join(", ")})`
    );
  return found;
}

/** عدد الهجرات المدرجة في سجل المجلد. */
export function countJournalEntries(migrationsFolder: string): number {
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, "meta", "_journal.json"), "utf-8")
  ) as { entries?: unknown[] };
  return journal.entries?.length ?? 0;
}

async function countAppliedMigrations(connection: mysql.Connection): Promise<number> {
  const [tables] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    [MIGRATIONS_TABLE]
  );
  if (Number(tables[0]?.n ?? 0) === 0) return 0;
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM \`${MIGRATIONS_TABLE}\``
  );
  return Number(rows[0]?.n ?? 0);
}

export type MigrationResult = {
  folder: string;
  inFolder: number;
  appliedBefore: number;
  appliedAfter: number;
};

export async function runMigrations(
  options: { databaseUrl?: string; migrationsFolder?: string; log?: (message: string) => void } = {}
): Promise<MigrationResult> {
  const log = options.log ?? console.log;
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("[Migrate] DATABASE_URL is missing; cannot apply migrations");
  const folder = options.migrationsFolder ?? resolveMigrationsFolder();
  const inFolder = countJournalEntries(folder);
  log(`[Migrate] Applying migrations from ${folder} (${inFolder} in folder)`);

  const connection = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false });
  const lockName = databaseLockName(MIGRATION_LOCK, databaseUrl);
  try {
    await connection.query("SET time_zone = ?", [SESSION_TIME_ZONE]);
    const [lock] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT GET_LOCK(?, ?) AS acquired",
      [lockName, MIGRATION_LOCK_TIMEOUT_SECONDS]
    );
    if (Number(lock[0]?.acquired) !== 1)
      throw new Error(
        `[Migrate] Could not acquire migration lock within ${MIGRATION_LOCK_TIMEOUT_SECONDS}s`
      );
    try {
      const appliedBefore = await countAppliedMigrations(connection);
      await migrate(drizzle(connection), {
        migrationsFolder: folder,
        migrationsTable: MIGRATIONS_TABLE,
      });
      const appliedAfter = await countAppliedMigrations(connection);
      // drizzle لا يطبّق إلا ما تاريخه أحدث من آخر مطبَّق، فالأقدم المضاف لاحقًا (دمج فرعين) يُتخطى بلا خطأ.
      if (appliedAfter < inFolder)
        throw new Error(
          `[Migrate] ${inFolder - appliedAfter} migration(s) in ${folder} were skipped: their timestamps are older than the last applied one. Regenerate them (pnpm db:generate) so they come last, then start again.`
        );
      const added = appliedAfter - appliedBefore;
      log(
        added > 0
          ? `[Migrate] Applied ${added} new migration(s); ${appliedAfter} recorded in total`
          : `[Migrate] Database is up to date (${appliedAfter} recorded)`
      );
      return { folder, inFolder, appliedBefore, appliedAfter };
    } finally {
      await connection.query("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => undefined);
    }
  } finally {
    await connection.end().catch(() => undefined);
  }
}
