/**
 * بنية اختبار التكامل على MySQL 8 حقيقية، تستعملها ملفات الاختبار بالتوازي.
 *
 * التشغيل:
 *   docker compose -f docker-compose.local.yml --profile test up -d mysql-test     (مرة واحدة)
 *   npx vitest run                                                                    (TEST_MYSQL_URL افتراضيًا mysql://root:istihqaq-test-root@127.0.0.1:33307)
 *   TEST_MYSQL_URL=mysql://root:root@127.0.0.1:33320 npx vitest run <ملف>           (خادم آخر)
 *   TEST_MYSQL_URL=off npx vitest run                                                 (تعطيل صريح)
 * إن لم يُتح الخادم تُتخطى اختبارات MySQL برسالة واضحة، ويبقى بقية الجناح يعمل، ما لم تكن MySQL مطلوبة صراحة فيفشل التشغيل:
 *   TEST_MYSQL_URL مضبوط صراحة (غير off)، أو TEST_MYSQL_REQUIRED=1، أو STRICT_GATE=1، أو CI=true.
 *   الوضع الصارم:     STRICT_GATE=1 TEST_MYSQL_REQUIRED=1 npx vitest run   (لا تنجح بتخطي اختبارات MySQL صامتًا)
 *
 * العزل للتشغيل المتوازي: كل ملف اختبار (أو كل استدعاء useTestDatabase) ينشئ قاعدة فريدة الاسم من مسار الملف ورقم العملية
 * ورقم عشوائي، ويطبق عليها كل الهجرات بمُهجّر drizzle مباشرة (لا runMigrations، لأن قفلها GET_LOCK عام على الخادم كله
 * فيسلسل الملفات المتوازية)، ثم يحذفها في afterAll. والقواعد اليتيمة من تشغيل انقطع (أقدم من ساعتين) تُحذف عند الإنشاء.
 * القوالب istihqaq_tpl_<بصمة> مشتركة بين نسخ العمل المتوازية (بصمات مختلفة): تُحذف فقط إن لم تُستعمل منذ 24 ساعة (usedAt يُحدَّث عند كل
 * نسخ وإعادة ضبط) ولم يكن قفلها محجوزًا، ولا يُحذف قالب البصمة الحالية أبدًا. للتنظيف اليدوي: pnpm test:db:prune.
 * المستخدم في TEST_MYSQL_URL يحتاج صلاحية CREATE وDROP لقواعد بالبادئة istihqaq_t_ وCREATE ROUTINE (إجراءات 0017).
 */
import { createHash, randomInt } from "node:crypto";
import mysql from "mysql2/promise";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { pinPoolToUtc } from "../_core/databaseTime";
import { applyMigrations, MIGRATIONS_FOLDER } from "./migrations";
import {
  DEFAULT_TEST_MYSQL_URL,
  TEMPLATE_PREFIX,
  TEMPLATE_READY_TABLE,
  TEST_DATABASE_PREFIX,
  dropStaleDatabases,
  migrationsFingerprint,
  touchTemplate,
} from "./templates";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../drizzle/schema";
import type { StaffRole } from "@shared/permissions";
import { policyTemplates } from "../rulesEngine";

export { applyMigrations, migrationsFolderUpTo } from "./migrations";
export { DEFAULT_TEST_MYSQL_URL, TEST_DATABASE_PREFIX, dropStaleDatabases } from "./templates";

export type TestMysqlProbe =
  { available: true; url: string } | { available: false; url: string; reason: string };

const truthy = (value: string | undefined) =>
  ["1", "true", "yes"].includes(value?.trim().toLowerCase() ?? "");
const isOff = (value: string | undefined) =>
  ["off", "false", "0", "skip"].includes(value?.trim().toLowerCase() ?? "");
/**
 * هل MySQL مطلوبة في هذا التشغيل (فيفشل بدل أن يتخطى)؟ TEST_MYSQL_REQUIRED=1 أو STRICT_GATE=1 دائمًا، وTEST_MYSQL_URL المضبوط صراحة
 * (غير off)، وCI=true ما لم يُعطَّل صراحة بـ TEST_MYSQL_URL=off. يعيد السبب أو null.
 */
export function testMysqlRequiredReason(env: NodeJS.ProcessEnv = process.env): string | null {
  if (truthy(env.TEST_MYSQL_REQUIRED)) return "TEST_MYSQL_REQUIRED=1";
  if (truthy(env.STRICT_GATE)) return "STRICT_GATE=1";
  const configured = env.TEST_MYSQL_URL?.trim();
  if (configured && !isOff(configured)) return "TEST_MYSQL_URL مضبوط صراحة";
  if (truthy(env.CI) && !isOff(configured)) return "CI=true";
  return null;
}

function serverUrl(raw: string): string {
  const url = new URL(raw);
  url.pathname = "/";
  return url.toString().replace(/\/$/, "");
}

/** يفحص الخادم بمهلة اتصال قصيرة، فلا يبطئ الجناح العادي حين لا يعمل MySQL. */
export async function probeTestMysql(
  env: NodeJS.ProcessEnv = process.env
): Promise<TestMysqlProbe> {
  const configured = env.TEST_MYSQL_URL?.trim();
  if (configured && isOff(configured))
    return { available: false, url: "", reason: "TEST_MYSQL_URL=off" };
  const url = serverUrl(configured || DEFAULT_TEST_MYSQL_URL);
  try {
    // حين تكون MySQL مطلوبة (الوضع الصارم وCI) يُمهل الاتصال 15 ثانية: فحص كل ملف يجري مع بدء عشرات العمال معًا، و1.5 ثانية أسقطت
    // التشغيل كله بـ ETIMEDOUT على جهاز مشغول والخادم يعمل. أما التشغيل الاختياري فيبقى قصير المهلة فلا يبطؤ حين لا خادم.
    const connection = await mysql.createConnection({
      uri: url,
      connectTimeout: testMysqlRequiredReason(env) ? 15_000 : 1500,
      // خادم اختبار بلا TLS. وبعد أول اتصال ناجح يحفظ الخادم توثيق المستخدم، فلا تحتاجه الاتصالات التالية.
      allowPublicKeyRetrieval: true,
    });
    try {
      const [rows] = await connection.query<mysql.RowDataPacket[]>("SELECT VERSION() AS v");
      const version = String(rows[0]?.v ?? "");
      if (!/^8\./.test(version))
        return { available: false, url, reason: `الخادم ليس MySQL 8 (${version})` };
      return { available: true, url };
    } finally {
      await connection.end().catch(() => undefined);
    }
  } catch (error) {
    return {
      available: false,
      url,
      reason: `تعذر الاتصال بـ ${url.replace(/\/\/[^@]*@/, "//***@")}: ${(error as Error).message}`,
    };
  }
}

let probe: Promise<TestMysqlProbe> | null = null;
/** نتيجة الفحص مرة واحدة لكل ملف اختبار (وحدة معزولة لكل ملف في vitest). */
export const getTestMysql = (): Promise<TestMysqlProbe> => (probe ??= probeTestMysql());
let skipNoticePrinted = false;

/**
 * describe يعمل على MySQL حقيقية أو يُتخطى برسالة واضحة (مصنع describe غير متزامن، تدعمه vitest). الاستعمال:
 *   describeWithMysql("سلوك المنفّذ على MySQL", () => { const t = useTestDatabase(); it(...) });
 */
export function describeWithMysql(name: string, factory: () => void) {
  return describe(name, async () => {
    const mysqlProbe = await getTestMysql();
    if (!mysqlProbe.available) {
      const required = testMysqlRequiredReason();
      if (required) {
        // لا تخطٍّ صامت: التشغيل يطلب MySQL صراحة، فيفشل باختبار واحد يحمل السبب.
        it(`MySQL مطلوبة (${required}) وغير متاحة`, () => {
          throw new Error(
            `[test-mysql] MySQL مطلوبة (${required}) لكنها غير متاحة: ${mysqlProbe.reason}`
          );
        });
        return;
      }
      if (!skipNoticePrinted) {
        skipNoticePrinted = true;
        console.warn(
          `[test-mysql] تُتخطى اختبارات MySQL الحقيقية: ${mysqlProbe.reason}. شغّل: docker compose -f docker-compose.local.yml --profile test up -d mysql-test، أو اضبط TEST_MYSQL_URL.`
        );
      }
      it.skip(`تُخطّي: MySQL غير متاح (${mysqlProbe.reason})`, () => undefined);
      return;
    }
    factory();
  });
}

function databaseNameFor(label: string): string {
  const slug = label
    .replace(/\.[^.]*$/, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .slice(-18)
    .replace(/^_+/, "")
    .toLowerCase();
  const hash = createHash("sha1").update(label).digest("hex").slice(0, 6);
  return `${TEST_DATABASE_PREFIX}${slug}_${hash}_${process.pid}_${randomInt(100_000, 999_999)}`.slice(
    0,
    64
  );
}

async function ensureTemplate(serverUrl: string): Promise<string> {
  const name = `${TEMPLATE_PREFIX}${migrationsFingerprint(MIGRATIONS_FOLDER)}`;
  const admin = await mysql.createConnection({ uri: serverUrl });
  const ready = async () => {
    const [rows] = await admin.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
      [name, TEMPLATE_READY_TABLE]
    );
    return Number(rows[0]?.n ?? 0) > 0;
  };
  try {
    if (await ready()) return name;
    const [lock] = await admin.query<mysql.RowDataPacket[]>("SELECT GET_LOCK(?, 300) AS acquired", [
      name,
    ]);
    if (Number(lock[0]?.acquired) !== 1) throw new Error(`تعذر حجز قالب قاعدة الاختبار ${name}`);
    try {
      if (await ready()) return name;
      await admin.query(`DROP DATABASE IF EXISTS \`${name}\``);
      await admin.query(
        `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
      );
      await applyMigrations(`${serverUrl}/${name}`, MIGRATIONS_FOLDER);
      await admin.query(
        `CREATE TABLE \`${name}\`.\`${TEMPLATE_READY_TABLE}\` (id int PRIMARY KEY, usedAt datetime NULL)`
      );
      await touchTemplate(admin, name);
      return name;
    } finally {
      await admin.query("SELECT RELEASE_LOCK(?)", [name]).catch(() => undefined);
    }
  } finally {
    await admin.end().catch(() => undefined);
  }
}

async function baseTables(
  connection: mysql.Connection | mysql.PoolConnection,
  schemaName: string
): Promise<string[]> {
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> ? ORDER BY TABLE_NAME",
    [schemaName, TEMPLATE_READY_TABLE]
  );
  return rows.map(row => String(row.name));
}

/** ينسخ بنية القالب (ومفاتيحه الأجنبية) وبياناته (سجل الهجرات وأي بذور هجرة) إلى قاعدة جديدة. */
async function cloneTemplate(serverUrl: string, template: string, target: string) {
  const connection = await mysql.createConnection({ uri: `${serverUrl}/${target}` });
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    const tables = await baseTables(connection, template);
    for (const table of tables) {
      const [rows] = await connection.query<mysql.RowDataPacket[]>(
        `SHOW CREATE TABLE \`${template}\`.\`${table}\``
      );
      await connection.query(String(rows[0]["Create Table"]).replace(/ AUTO_INCREMENT=\d+/, ""));
    }
    for (const table of tables)
      await connection.query(`INSERT INTO \`${table}\` SELECT * FROM \`${template}\`.\`${table}\``);
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    await touchTemplate(connection, template);
  } finally {
    await connection.end().catch(() => undefined);
  }
}

export type TestDb = MySql2Database<typeof schema>;
export type TestDatabase = {
  name: string;
  url: string;
  /** drizzle على مجمع خاص بالاختبار (منفصل عن getDb في الخادم). */
  db: TestDb;
  /** مجمع للعبارات الخام (فحص information_schema وإدراجات SQL مباشرة). */
  raw: mysql.Pool;
  /** القالب الذي نُسخت منه (null إن طُبقت الهجرات مباشرة بمجلد مخصص). يعيد resetDb بياناته الأولية منه. */
  template: string | null;
  drop(): Promise<void>;
};

/**
 * ينشئ قاعدة فريدة. بلا migrationsFolder: نسخة من قالب مهاجَر بكل الهجرات (ثانية أو اثنتان). مع migrationsFolder (مثل
 * migrationsFolderUpTo("0016_totp_reset_marker")): تُطبق الهجرات فعلًا (لاختبارات الهجرة)، وnull: قاعدة فارغة بلا هجرات.
 * لا يمس process.env؛ useTestDatabase هي التي تربط الخادم بها.
 */
export async function createTestDatabase(
  options: { label?: string; migrationsFolder?: string | null } = {}
): Promise<TestDatabase> {
  const testMysql = await getTestMysql();
  if (!testMysql.available) throw new Error(`MySQL غير متاح للاختبار: ${testMysql.reason}`);
  const label = options.label ?? (expect.getState() as { testPath?: string }).testPath ?? "test";
  const name = databaseNameFor(label);
  const useTemplate = options.migrationsFolder === undefined;
  const template = useTemplate ? await ensureTemplate(testMysql.url) : null;
  const admin = await mysql.createConnection({ uri: testMysql.url });
  try {
    await dropStaleDatabases(admin).catch(() => undefined);
    await admin.query(
      `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
    );
  } finally {
    await admin.end().catch(() => undefined);
  }
  const url = `${testMysql.url}/${name}`;
  try {
    if (template) await cloneTemplate(testMysql.url, template, name);
    else if (options.migrationsFolder !== null)
      await applyMigrations(url, options.migrationsFolder);
  } catch (error) {
    // لا تبقى قاعدة نصف مجهزة على الخادم المشترك.
    const cleanup = await mysql.createConnection({ uri: testMysql.url });
    await cleanup.query(`DROP DATABASE IF EXISTS \`${name}\``).catch(() => undefined);
    await cleanup.end().catch(() => undefined);
    throw error;
  }
  const raw = pinPoolToUtc(
    mysql.createPool({
      uri: url,
      connectionLimit: 4,
      multipleStatements: false,
    })
  );
  const db = drizzle(raw, { schema, mode: "default" });
  let dropped = false;
  return {
    name,
    url,
    db,
    raw,
    template,
    async drop() {
      if (dropped) return;
      dropped = true;
      await raw.end().catch(() => undefined);
      const connection = await mysql.createConnection({ uri: testMysql.url });
      try {
        await connection.query(`DROP DATABASE IF EXISTS \`${name}\``);
      } finally {
        await connection.end().catch(() => undefined);
      }
    },
  };
}

/**
 * يعيد القاعدة إلى حالة ما بعد الهجرات: يحذف صفوف كل الجداول (عدا سجل الهجرات) ثم يعيد بذور الهجرات من القالب إن وُجدت.
 * DELETE لا TRUNCATE (أسرع بكثير على جداول صغيرة)، فلا تعود العدادات إلى 1: لا يعتمد اختبار على قيمة معرّف بعينها.
 */
export async function resetDb(
  target: Pick<TestDatabase, "raw"> & Partial<Pick<TestDatabase, "template">>
): Promise<void> {
  const connection = await target.raw.getConnection();
  try {
    const [current] = await connection.query<mysql.RowDataPacket[]>("SELECT DATABASE() AS name");
    const tables = (await baseTables(connection, String(current[0].name))).filter(
      table => table !== "__drizzle_migrations"
    );
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    try {
      for (const table of tables) await connection.query(`DELETE FROM \`${table}\``);
      if (target.template) {
        for (const table of tables)
          await connection.query(
            `INSERT INTO \`${table}\` SELECT * FROM \`${target.template}\`.\`${table}\``
          );
        await touchTemplate(connection, target.template);
      }
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    }
  } finally {
    connection.release();
  }
}

/**
 * يربط ملف الاختبار بقاعدة معزولة: beforeAll ينشئها ويضبط DATABASE_URL فيستعملها getDb() في الموجّهات، وafterAll يغلق
 * مجمع الخادم ويحذفها. يُستدعى داخل describeWithMysql. يعيد كائنًا تُقرأ خصائصه بعد beforeAll.
 */
export function useTestDatabase(
  options: { label?: string; migrationsFolder?: string | null; bindAppDatabase?: boolean } = {}
) {
  const handle = {} as { current: TestDatabase };
  const access = {
    get db() {
      return handle.current.db;
    },
    get url() {
      return handle.current.url;
    },
    get name() {
      return handle.current.name;
    },
    get raw() {
      return handle.current.raw;
    },
    reset: () => resetDb(handle.current),
    seed: () => seedMini(handle.current.db),
  };
  beforeAll(async () => {
    handle.current = await createTestDatabase(options);
    if (options.bindAppDatabase !== false) process.env.DATABASE_URL = handle.current.url;
  }, 180_000);
  afterAll(async () => {
    if (options.bindAppDatabase !== false) {
      try {
        const { getDb } = await import("../db");
        const app = (await getDb()) as unknown as {
          $client?: { end?: () => Promise<void> };
        } | null;
        await app?.$client?.end?.().catch(() => undefined);
      } catch {
        // الوحدة مستبدلة بمحاكاة في هذا الملف، فلا مجمع للخادم.
      }
    }
    await handle.current?.drop();
  }, 60_000);
  return access;
}

// ---------------------------------------------------------------------------------------------
// بذور مصغرة: حساب لكل دور، ونوع دعم بنسخة سياسة منشورة نشطة. تُعيد المعرّفات لتبني عليها الاختبارات.
// ---------------------------------------------------------------------------------------------

export type MiniSeed = {
  users: { applicant: number; otherApplicant: number } & Record<StaffRole, number> & {
      researcher2: number;
      chair2: number;
      authority2: number;
    };
  supportTypeId: number;
  policyId: number;
  policyVersionId: number;
};

const SEED_STAFF: ReadonlyArray<[keyof MiniSeed["users"], StaffRole[]]> = [
  ["proxy_applicant", ["proxy_applicant"]],
  ["researcher", ["researcher"]],
  ["researcher2", ["researcher"]],
  ["committee_member", ["committee_member"]],
  ["committee_chair", ["committee_chair"]],
  ["chair2", ["committee_chair"]],
  ["approval_authority", ["approval_authority"]],
  ["authority2", ["approval_authority"]],
  ["finance", ["finance"]],
  ["policy_officer", ["policy_officer"]],
  ["auditor", ["auditor"]],
  ["system_admin", ["system_admin"]],
];

export const MINI_FIELD_SCHEMA = {
  fields: [
    { id: "fullName", label: "الاسم", kind: "select", stage: "applicant", required: true },
    {
      id: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
    },
  ],
  requiredDocuments: ["identity"],
};

export async function seedMini(db: TestDb): Promise<MiniSeed> {
  const tag = randomInt(1_000_000, 9_999_999);
  // الموظفون مسجَّلو تطبيق المصادقة: فلكل دور في البذرة «مستقل متاح» عن غيره، فتبقى اختبارات الرفض الصارم صارمة
  // ويُختبر الاحتياطي (الاستثناء المعلن) بتعطيل المستقل أو بحساب غير مسجَّل صراحةً.
  const enrolledAt = new Date(Math.floor(Date.now() / 1000) * 1000);
  const insertUser = async (key: string, role: "applicant" | "staff", phone?: string) => {
    const created = await db.insert(schema.users).values({
      openId: `seed_${key}_${tag}`,
      name: `بذرة ${key}`,
      role,
      loginMethod: role === "staff" ? "password" : "otp",
      ...(role === "staff" ? { totpEnabledAt: enrolledAt } : {}),
      ...(phone ? { phone } : {}),
    });
    return Number(created[0].insertId);
  };
  const users = {} as MiniSeed["users"];
  users.applicant = await insertUser(
    "applicant",
    "applicant",
    `+9665${String(tag).slice(0, 8).padEnd(8, "1")}`
  );
  users.otherApplicant = await insertUser(
    "otherApplicant",
    "applicant",
    `+9665${String(tag + 1)
      .slice(0, 8)
      .padEnd(8, "2")}`
  );
  for (const [key, roles] of SEED_STAFF) {
    const id = await insertUser(String(key), "staff");
    (users as Record<string, number>)[key] = id;
    await db
      .insert(schema.userRoles)
      .values(roles.map(role => ({ userId: id, role, grantedByUserId: null })));
  }
  const supportType = await db.insert(schema.supportTypes).values({
    code: `seed_type_${tag}`,
    name: "نفقة (بذرة)",
    description: "نوع دعم لاختبارات التكامل",
  });
  const supportTypeId = Number(supportType[0].insertId);
  const policy = await db
    .insert(schema.criteriaPolicies)
    .values({ supportTypeId, name: "سياسة البذرة" });
  const policyId = Number(policy[0].insertId);
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  // السريان يبدأ قبل يوم لا في لحظة البذر، فلا يسبقه تقديم في الاختبار ولو أُخذ وقته قبل البذر
  // أو تأخر الجهاز تحت الحمل؛ كان ذلك يرد التقديم أحيانًا بـ «لا يوجد معيار نشط».
  const version = await db.insert(schema.criteriaPolicyVersions).values({
    policyId,
    versionNumber: 1,
    status: "published",
    effectiveFrom: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    publishedAt: now,
    createdByUserId: users.policy_officer,
    updatedByUserId: users.policy_officer,
    fieldSchema: MINI_FIELD_SCHEMA,
    ruleSchema: policyTemplates.nafaqa,
    explanationSchema: { summary: "نسخة البذرة" },
  });
  const policyVersionId = Number(version[0].insertId);
  await db
    .insert(schema.activeSupportTypePolicies)
    .values({ supportTypeId, policyVersionId, activatedByUserId: users.approval_authority });
  return { users, supportTypeId, policyId, policyVersionId };
}
