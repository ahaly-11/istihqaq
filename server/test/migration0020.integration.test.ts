/**
 * الهجرة 0020_appeals_periodic قابلة لإعادة التشغيل
 * على MySQL 8 حقيقية فيها بيانات الهجرات السابقة (ما قبل الترحيل ثم 0017-0019، ومعها صفوف اللجنة للسجل الحساس والقرارات وإعادات الفتح):
 * 1) فشل مفتعل في منتصف 0020 (بعد إنشاء الجدولين وبعض الأعمدة، قبل القيود): لا صف لـ 0020 في __drizzle_migrations، والبنية جزئية.
 * 2) تطبيق كامل بعده: لا Duplicate column ولا قيد مكرر، والبنية كاملة، والبيانات القائمة كما هي (source = staff لإعادات الفتح القائمة،
 *    والسجل الحساس بلا تغيير، والمحاور والحالة كما هي، و--verify بلا مخالفات).
 * 3) حذف صف 0020 وتطبيق ثانٍ ثم ثالث: النتيجة نفسها تمامًا.
 * 4) قيود 0020 تعمل: openKey وactiveKey فريدان، وnon_presentation_source قيمة مقبولة، والمفاتيح الأجنبية الجديدة مفروضة، ومنشئ المهمة
 *    NULL (النظام، T30) مقبول ومفتاحه الأجنبي باقٍ.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { afterAll, expect, it } from "vitest";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";
import { insertPreMigrationData } from "./preMigrationFixture";
import { verifyLegacyAxes } from "../workflow/legacyAxes";

const MIGRATION_0020 = "0020_appeals_periodic";
const statements0020 = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0020}.sql`),
    "utf8"
  )
  .split("--> statement-breakpoint")
  .map(item => item.trim())
  .filter(Boolean);
const failingAfter = (statements: string[], count: number) =>
  [...statements.slice(0, count), "SELECT * FROM `__injected_failure__`"].join(
    "\n--> statement-breakpoint\n"
  );
const MIGRATION_TEST_TIMEOUT = 900_000;

async function rows<T = Record<string, unknown>>(
  raw: mysql.Pool,
  query: string,
  values: unknown[] = []
) {
  const [result] = await raw.query<mysql.RowDataPacket[]>(query, values);
  return result as unknown as T[];
}
async function exec(raw: mysql.Pool, query: string, values: unknown[] = []) {
  const [result] = await raw.query(query, values);
  return (result as mysql.ResultSetHeader).insertId;
}
const recorded = async (raw: mysql.Pool) =>
  (await rows<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM __drizzle_migrations"))[0].n;
const dropLast = (raw: mysql.Pool) =>
  raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1");
const columnsOf = async (raw: mysql.Pool, table: string) =>
  (
    await rows<{ name: string }>(
      raw,
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
      [table]
    )
  ).map(item => item.name);

const NEW_COLUMNS: Record<string, string[]> = {
  application_decisions: ["appealId"],
  application_decision_reopenings: ["source"],
  application_documents: ["documentDate", "expiresAt", "appealId"],
  support_applications: ["previousApplicationId", "resubmissionStatement"],
};
const NEW_FKS = [
  "aap_application_fk",
  "aap_decision_fk",
  "aap_filed_by_fk",
  "aap_deadline_fk",
  "aap_reviewer_fk",
  "aap_resolved_by_fk",
  "aap_reopening_fk",
  "aap_replacement_decision_fk",
  "aap_delegation_fk",
  "gs_application_fk",
  "gs_decision_fk",
  "gs_raised_by_fk",
  "gs_lifted_by_fk",
  "adec_appeal_fk",
  "adoc_appeal_fk",
  "sa_previous_application_fk",
];
const NEW_INDEXES = [
  "application_appeals_open_key_uq",
  "application_appeals_application_idx",
  "application_appeals_status_filed_idx",
  "application_appeals_reviewer_idx",
  "grant_suspensions_active_key_uq",
  "grant_suspensions_application_idx",
  "application_documents_appeal_idx",
  "support_applications_previous_idx",
];

/** لقطة البنية والبيانات التي يجب ألا تتغير بين التطبيقات. migrated: أعمدة 0020 موجودة فتُقرأ (قبلها تُقرأ الأعمدة القديمة وحدها). */
async function snapshot(raw: mysql.Pool, migrated = true) {
  return {
    tables: await rows(
      raw,
      "SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('application_appeals', 'grant_suspensions') ORDER BY TABLE_NAME"
    ),
    columns: Object.fromEntries(
      await Promise.all(
        ["application_appeals", "grant_suspensions", ...Object.keys(NEW_COLUMNS)].map(
          async table => [table, await columnsOf(raw, table)] as const
        )
      )
    ),
    fks: await rows(
      raw,
      "SELECT CONSTRAINT_NAME AS c, TABLE_NAME AS t FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY' ORDER BY CONSTRAINT_NAME"
    ),
    indexes: await rows(
      raw,
      "SELECT DISTINCT INDEX_NAME AS i, TABLE_NAME AS t FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('application_appeals', 'grant_suspensions', 'application_documents', 'support_applications') ORDER BY TABLE_NAME, INDEX_NAME"
    ),
    taskCreatorNullable: (
      await rows<{ n: string }>(
        raw,
        "SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'case_study_tasks' AND COLUMN_NAME = 'createdByUserId'"
      )
    )[0]?.n,
    tasks: await rows(raw, "SELECT id, createdByUserId, status FROM case_study_tasks ORDER BY id"),
    resourceEnum: (
      await rows<{ ct: string }>(
        raw,
        "SELECT COLUMN_TYPE AS ct FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sensitive_access_log' AND COLUMN_NAME = 'resource'"
      )
    )[0]?.ct,
    reopenings: await rows(
      raw,
      `SELECT id, status${migrated ? ", source" : ""} FROM application_decision_reopenings ORDER BY id`
    ),
    applications: await rows(
      raw,
      "SELECT id, state, requestStatus, verificationStatus, eligibilityStatus, deliberationStatus, grantStatus, appealStatus, stateVersion, dataRevision, currentDecisionId, updatedAt FROM support_applications ORDER BY id"
    ),
    resubmissionLinks: migrated
      ? await rows(
          raw,
          "SELECT id FROM support_applications WHERE previousApplicationId IS NOT NULL OR resubmissionStatement IS NOT NULL"
        )
      : [],
    decisions: await rows(
      raw,
      `SELECT id, result, entitlementStart, entitlementEnd${migrated ? ", appealId" : ""} FROM application_decisions ORDER BY id`
    ),
    documents: await rows(
      raw,
      `SELECT id, documentType${migrated ? ", documentDate, expiresAt, appealId" : ""} FROM application_documents ORDER BY id`
    ),
    accessLog: await rows(
      raw,
      "SELECT id, resource, allowed FROM sensitive_access_log ORDER BY id"
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%' ORDER BY ROUTINE_NAME"
    ),
  };
}

describeWithMysql("الهجرة 0020 على MySQL 8 حقيقية ببيانات المراحل السابقة", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("لا حرف استفهام لاتيني، وكل ALTER ADD وفهرس وقيد يمر بالإجراءات المساعدة، وCREATE TABLE بـ IF NOT EXISTS", () => {
    expect(statements0020.join("\n")).not.toContain("?");
    for (const statement of statements0020) {
      const sql = statement
        .split("\n")
        .filter(line => !line.startsWith("--"))
        .join("\n")
        .trim();
      if (/^ALTER TABLE `[^`]+` ADD /.test(sql))
        throw new Error(`ALTER ADD مباشر: ${sql.slice(0, 120)}`);
      if (/^CREATE (UNIQUE )?INDEX/.test(sql))
        throw new Error(`CREATE INDEX مباشر: ${sql.slice(0, 120)}`);
      if (/^CREATE TABLE `/.test(sql))
        throw new Error(`CREATE TABLE بلا IF NOT EXISTS: ${sql.slice(0, 120)}`);
    }
    // MODIFY enum توسيع فقط: القيم الثلاث القديمة كلها باقية.
    expect(statements0020.join("\n")).toContain(
      "enum('package','document','trace_chain','non_presentation_source')"
    );
  });

  it(
    "فشل مفتعل في منتصف 0020 ثم تطبيق كامل، ثم تطبيق ثانٍ وثالث: النتيجة نفسها، والبيانات القائمة كما هي، و--verify بلا مخالفات",
    async () => {
      const database = await createTestDatabase({
        label: "migration0020",
        migrationsFolder: migrationsFolderUpTo("0016_totp_reset_marker"),
      });
      databases.push(database);
      const raw = database.raw;
      await insertPreMigrationData(raw);
      await applyMigrations(database.url, migrationsFolderUpTo("0019_policy_versioning_rules_v2"));
      expect(await recorded(raw)).toBe(20);
      // صفوف اللجنة بعبارات خام: وصول حساس مسجل، وقرار بعد إعادة فتح، كما تكتبها.
      const [someApp] = await rows<{ id: number; applicantUserId: number }>(
        raw,
        "SELECT id, applicantUserId FROM support_applications ORDER BY id LIMIT 1"
      );
      await exec(
        raw,
        "INSERT INTO sensitive_access_log (userId, applicationId, resource, resourceId, roundId, scope, allowed) VALUES (?, ?, 'package', NULL, NULL, 'committee', 1)",
        [someApp.applicantUserId, someApp.id]
      );
      const before = await snapshot(raw, false);
      expect(before.reopenings.length).toBeGreaterThanOrEqual(2);
      expect(before.tables).toEqual([]);

      // (1) فشل بعد إنشاء الجدولين وبعض الأعمدة، قبل أول قيد أجنبي.
      const firstFk = statements0020.findIndex(item => item.startsWith("CALL `migration_add_fk`"));
      const mid = Math.floor(
        (statements0020.findIndex(item =>
          item.includes("'support_applications', 'resubmissionStatement'")
        ) +
          firstFk) /
          2
      );
      expect(mid).toBeGreaterThan(8);
      await expect(
        applyMigrations(
          database.url,
          migrationsFolderUpTo(MIGRATION_0020, {
            sqlOverrides: { [MIGRATION_0020]: failingAfter(statements0020, mid) },
          })
        )
      ).rejects.toThrow();
      expect(await recorded(raw)).toBe(20);
      expect(
        (
          await rows(
            raw,
            "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'application_appeals'"
          )
        ).length
      ).toBe(1);

      // (2) تطبيق كامل حتى 0020 (0021 بعدها تحذف الإجراءات المساعدة، ويختبرها migration0021.integration.test.ts).
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0020));
      expect(await recorded(raw)).toBe(21);
      const first = await snapshot(raw);
      expect(first.tables).toEqual([{ t: "application_appeals" }, { t: "grant_suspensions" }]);
      for (const [table, columns] of Object.entries(NEW_COLUMNS))
        expect(first.columns[table], table).toEqual(expect.arrayContaining(columns));
      expect(first.fks.map(item => (item as { c: string }).c)).toEqual(
        expect.arrayContaining(NEW_FKS)
      );
      expect(first.indexes.map(item => (item as { i: string }).i)).toEqual(
        expect.arrayContaining(NEW_INDEXES)
      );
      expect(first.resourceEnum).toBe(
        "enum('package','document','trace_chain','non_presentation_source')"
      );
      // T30: منشئ مهمة إعادة التحقق NULL = النظام، والمهام القائمة بمنشئيها كما هي.
      expect(before.taskCreatorNullable).toBe("NO");
      expect(first.taskCreatorNullable).toBe("YES");
      expect(first.tasks).toEqual(before.tasks);
      // البيانات القائمة: إعادات الفتح staff، والقرارات والمرفقات بلا ربط، والطلبات بمحاورها وحالتها وupdatedAt كما هي.
      expect(first.reopenings).toEqual(
        before.reopenings.map(item => ({ ...(item as object), source: "staff" }))
      );
      expect(
        (first.decisions as Array<{ appealId: unknown }>).every(item => item.appealId === null)
      ).toBe(true);
      expect(
        (
          first.documents as Array<{ documentDate: unknown; expiresAt: unknown; appealId: unknown }>
        ).every(
          item => item.documentDate === null && item.expiresAt === null && item.appealId === null
        )
      ).toBe(true);
      expect(first.applications).toEqual(before.applications);
      expect(first.resubmissionLinks).toEqual([]);
      expect(
        (first.decisions as Array<Record<string, unknown>>).map(({ appealId, ...rest }) => rest)
      ).toEqual(before.decisions);
      expect(first.accessLog).toEqual(before.accessLog);
      // الإجراءات المساعدة باقية حتى 0021.
      expect(first.procedures.map(item => (item as { r: string }).r)).toEqual([
        "migration_add_column",
        "migration_add_fk",
        "migration_add_index",
      ]);
      const verification = await verifyLegacyAxes(database.db);
      expect(verification.legacyStateMismatches).toEqual([]);
      expect(verification.invariantViolations).toEqual([]);
      expect(verification.mappingMismatches).toEqual([]);

      // (3) حذف صف 0020 وتطبيق ثانٍ ثم ثالث: لا Duplicate column ولا قيد مكرر، والنتيجة نفسها تمامًا.
      for (let round = 0; round < 2; round += 1) {
        await dropLast(raw);
        expect(await recorded(raw)).toBe(20);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0020));
        expect(await recorded(raw)).toBe(21);
        expect(await snapshot(raw)).toEqual(first);
      }

      // (4) قيود 0020 تعمل على البيانات.
      const [decided] = await rows<{
        id: number;
        applicantUserId: number;
        currentDecisionId: number | null;
      }>(
        raw,
        "SELECT a.id, a.applicantUserId, d.id AS currentDecisionId FROM support_applications a INNER JOIN application_decisions d ON d.applicationId = a.id ORDER BY d.id DESC LIMIT 1"
      );
      const appeal = (openKey: string | null) =>
        exec(
          raw,
          "INSERT INTO application_appeals (applicationId, decisionId, type, status, statement, filedByUserId, filedAt, openKey) VALUES (?, ?, 'data_correction', 'received', 'نص اعتراض تجريبي كافٍ للاختبار', ?, now(), ?)",
          [decided.id, decided.currentDecisionId, decided.applicantUserId, openKey]
        );
      const appealId = await appeal(String(decided.id));
      await expect(appeal(String(decided.id))).rejects.toThrow(/Duplicate entry/);
      await expect(appeal(null)).resolves.toBeGreaterThan(appealId);
      await expect(
        exec(
          raw,
          "INSERT INTO application_appeals (applicationId, decisionId, type, status, statement, filedByUserId, filedAt) VALUES (?, 99999999, 'rule_application', 'received', 'قرار غير موجود', ?, now())",
          [decided.id, decided.applicantUserId]
        )
      ).rejects.toThrow(/foreign key/i);
      const suspension = (activeKey: string | null) =>
        exec(
          raw,
          "INSERT INTO grant_suspensions (applicationId, decisionId, reason, raisedAt, activeKey) VALUES (?, ?, 'entitlement_ended', now(), ?)",
          [decided.id, decided.currentDecisionId, activeKey]
        );
      await suspension(String(decided.id));
      await expect(suspension(String(decided.id))).rejects.toThrow(/Duplicate entry/);
      await expect(
        exec(
          raw,
          "INSERT INTO sensitive_access_log (userId, applicationId, resource, scope, allowed) VALUES (?, ?, 'non_presentation_source', 'committee', 1)",
          [decided.applicantUserId, decided.id]
        )
      ).resolves.toBeGreaterThan(0);
      await expect(
        exec(raw, "UPDATE support_applications SET previousApplicationId = 99999999 WHERE id = ?", [
          decided.id,
        ])
      ).rejects.toThrow(/foreign key/i);
      await expect(
        exec(
          raw,
          "INSERT INTO case_study_tasks (applicationId, taskType, title, instructions, createdByUserId, effectKey, strength) VALUES (?, 'reverification', 'إعادة تحقق دورية', 'تعليمات', NULL, ?, 'mandatory')",
          [decided.id, `reverification:${decided.currentDecisionId}`]
        )
      ).resolves.toBeGreaterThan(0);
      await expect(
        exec(
          raw,
          "INSERT INTO case_study_tasks (applicationId, taskType, title, instructions, createdByUserId) VALUES (?, 'follow_up', 'منشئ غير موجود', 'تعليمات', 99999999)",
          [decided.id]
        )
      ).rejects.toThrow(/foreign key/i);
    },
    MIGRATION_TEST_TIMEOUT
  );
});
