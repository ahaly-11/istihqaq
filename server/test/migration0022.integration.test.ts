/**
 * الهجرة 0022_dictionary_drafts (كل التخزين الإضافي لقاموس الحقول وبطاقاتها في ملف واحد) على MySQL 8 حقيقية ببيانات قائمة:
 * 1) فشل مفتعل في منتصفها: لا صف لها في __drizzle_migrations، والبنية جزئية.
 * 2) تطبيق كامل بعده: الأعمدة والجداول والقيود والفريد، والإجراءات المساعدة محذوفة، والصفوف القائمة تُقرأ كما هي (answerType وcard وsourceVersionId
 *    وanswerProvenance كلها NULL)، وكل صف قاموس قائم يحسم نوع إجابته بالاحتياطي الشامل، ونسخة منشورة لا يتغير محتواها ولا بصمتها.
 * 3) حذف صفها وتطبيق ثانٍ ثم ثالث: النتيجة نفسها تمامًا.
 * 4) القيود تعمل: UNIQUE(actorUserId, creationKey) وقيد المستخدم وقيد النسب الذاتي وقيمة enum وصف organization_settings.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { afterAll, expect, it } from "vitest";
import { ANSWER_TYPES } from "@shared/rules/programFields";
import { FIELD_DEFINITION_KINDS } from "@shared/workflow/versioning";
import { fieldDefinitions, organizationSettings, policyDraftCreations } from "../../drizzle/schema";
import { effectiveAnswerType } from "../domain/fieldDictionary";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";
import { insertPreMigrationData } from "./preMigrationFixture";

const MIGRATION_0021 = "0021_household_items_caps";
const MIGRATION_0022 = "0022_dictionary_drafts";
const statements = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0022}.sql`),
    "utf8"
  )
  .split("--> statement-breakpoint")
  .map(item => item.trim())
  .filter(Boolean);
const failingAfter = (items: string[], count: number) =>
  [...items.slice(0, count), "SELECT * FROM `__injected_failure__`"].join(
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
const columnsOf = (raw: mysql.Pool, table: string) =>
  rows<{ name: string; type: string; nullable: string; def: string | null }>(
    raw,
    "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
    [table]
  );

const NEW_TABLES = ["organization_settings", "policy_draft_creations"];
const NEW_COLUMNS: Record<string, string[]> = {
  field_definitions: ["answerType", "card"],
  criteria_policy_versions: ["sourceVersionId"],
  support_applications: ["answerProvenance"],
};
const NEW_FKS = ["pdc_actor_fk", "os_updated_by_fk", "cpv_source_version_fk"];
const TOUCHED = [...NEW_TABLES, ...Object.keys(NEW_COLUMNS)];

async function snapshot(raw: mysql.Pool) {
  return {
    columns: Object.fromEntries(
      await Promise.all(TOUCHED.map(async table => [table, await columnsOf(raw, table)] as const))
    ),
    fks: await rows(
      raw,
      "SELECT CONSTRAINT_NAME AS c, TABLE_NAME AS t FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY' ORDER BY CONSTRAINT_NAME"
    ),
    referential: await rows(
      raw,
      "SELECT CONSTRAINT_NAME AS c, DELETE_RULE AS d, UPDATE_RULE AS u, REFERENCED_TABLE_NAME AS r FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() ORDER BY CONSTRAINT_NAME"
    ),
    indexes: await rows(
      raw,
      `SELECT DISTINCT INDEX_NAME AS i, TABLE_NAME AS t, NON_UNIQUE AS u FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${NEW_TABLES.map(() => "?").join(", ")}) ORDER BY TABLE_NAME, INDEX_NAME`,
      NEW_TABLES
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%' ORDER BY ROUTINE_NAME"
    ),
  };
}

describeWithMysql("الهجرة 0022 على MySQL 8 حقيقية ببيانات قائمة", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("نص الهجرة: لا استفهام لاتيني ولا DML، وكل ALTER ADD وقيد يمر بالإجراءات، وCREATE TABLE بـ IF NOT EXISTS، والإجراءات تُحذف في آخرها، وenum مطابق لـ ANSWER_TYPES", () => {
    expect(statements.join("\n")).not.toContain("?");
    for (const statement of statements) {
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
      if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
        throw new Error(`DML في 0022: ${sql.slice(0, 120)}`);
    }
    expect(statements.join("\n")).toContain(
      `enum(${ANSWER_TYPES.map(type => `''${type}''`).join(",")})`
    );
    expect(statements.slice(-3)).toEqual([
      "DROP PROCEDURE IF EXISTS `migration_add_column`;",
      "DROP PROCEDURE IF EXISTS `migration_add_index`;",
      "DROP PROCEDURE IF EXISTS `migration_add_fk`;",
    ]);
    // schema.ts يطابق الهجرة.
    expect(
      getTableConfig(policyDraftCreations).indexes.map(item => [
        item.config.name,
        item.config.unique,
      ])
    ).toEqual([["policy_draft_creations_actor_key_uq", true]]);
    expect(getTableConfig(organizationSettings).columns.map(column => column.name)).toEqual([
      "id",
      "terms",
      "updatedByUserId",
      "updatedAt",
    ]);
    expect(getTableConfig(fieldDefinitions).columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["answerType", "card"])
    );
  });

  it(
    "فشل مفتعل ثم تطبيق كامل ثم تطبيقان آخران: النتيجة نفسها، والصفوف القائمة كما هي، وكل صف قاموس يحسم نوع إجابته",
    async () => {
      const database = await createTestDatabase({
        label: "migration0022",
        migrationsFolder: migrationsFolderUpTo("0016_totp_reset_marker"),
      });
      databases.push(database);
      const raw = database.raw;
      await insertPreMigrationData(raw);
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0021));
      expect(await recorded(raw)).toBe(22);

      // صفوف قاموس قائمة بكل الأنواع الثمانية (حالة ما قبل 0022).
      const owner = (await rows<{ id: number }>(raw, "SELECT id FROM users ORDER BY id LIMIT 1"))[0]
        .id;
      for (const [index, kind] of FIELD_DEFINITION_KINDS.entries()) {
        const valueSchema =
          kind === "numeric_band"
            ? JSON.stringify({ type: "decimal", min: 0, precision: 2, currency: "SAR" })
            : null;
        await exec(
          raw,
          "INSERT INTO field_definitions (`key`, name, description, kind, defaultStage, valueSchema, createdByUserId) VALUES (?, ?, 'وصف مفهوم قائم قبل الهجرة', ?, 'applicant', ?, ?)",
          [`legacyField${index}`, `مفهوم قائم ${index}`, kind, valueSchema, owner]
        );
      }
      await exec(
        raw,
        "INSERT INTO field_definitions (`key`, name, description, kind, defaultStage, valueSchema, createdByUserId) VALUES ('legacyCount', 'مفهوم عددي', 'وصف مفهوم عددي قائم.', 'numeric_band', 'applicant', ?, ?)",
        [JSON.stringify({ type: "integer", min: 0 }), owner]
      );
      const versionsBefore = await rows(
        raw,
        "SELECT id, status, fieldSchema, ruleSchema, explanationSchema, contentHash, updatedAt FROM criteria_policy_versions ORDER BY id"
      );
      const applicationsBefore = await rows(
        raw,
        "SELECT id, state, applicantData, updatedAt FROM support_applications ORDER BY id"
      );
      const definitionsBefore = await rows(
        raw,
        "SELECT id, `key`, name, description, kind, valueSchema, options, subject, updatedAt FROM field_definitions ORDER BY id"
      );
      expect(versionsBefore.length).toBeGreaterThan(0);
      expect((await snapshot(raw)).columns.field_definitions.map(item => item.name)).not.toContain(
        "answerType"
      );

      // (1) فشل بعد الجداول وبعض الأعمدة، قبل أول قيد أجنبي.
      const firstFk = statements.findIndex(item => item.startsWith("CALL `migration_add_fk`"));
      const mid = statements.findIndex(item =>
        item.includes("'support_applications', 'answerProvenance'")
      );
      expect(mid).toBeGreaterThan(5);
      expect(firstFk).toBeGreaterThan(mid);
      await expect(
        applyMigrations(
          database.url,
          migrationsFolderUpTo(MIGRATION_0022, {
            sqlOverrides: { [MIGRATION_0022]: failingAfter(statements, mid) },
          })
        )
      ).rejects.toThrow();
      expect(await recorded(raw)).toBe(22);
      expect(
        (
          await rows(
            raw,
            "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'pdc_actor_fk'"
          )
        ).length
      ).toBe(0);

      // (2) تطبيق كامل.
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0022)); // حتى 0022 وحدها (0023 في migration0023.integration.test.ts)
      expect(await recorded(raw)).toBe(23);
      const first = await snapshot(raw);
      for (const [table, columns] of Object.entries(NEW_COLUMNS))
        expect(
          first.columns[table].map(item => item.name),
          table
        ).toEqual(expect.arrayContaining(columns));
      expect(first.columns.organization_settings.map(item => item.name)).toEqual([
        "id",
        "terms",
        "updatedByUserId",
        "updatedAt",
      ]);
      expect(first.columns.policy_draft_creations.map(item => item.name)).toEqual([
        "id",
        "actorUserId",
        "creationKey",
        "inputHash",
        "policyId",
        "versionId",
        "createdAt",
      ]);
      for (const [table, name] of [
        ["field_definitions", "answerType"],
        ["field_definitions", "card"],
        ["criteria_policy_versions", "sourceVersionId"],
        ["support_applications", "answerProvenance"],
      ])
        expect(
          first.columns[table].find(item => item.name === name),
          `${table}.${name}`
        ).toMatchObject({ nullable: "YES", def: null });
      expect(first.columns.field_definitions.find(item => item.name === "answerType")?.type).toBe(
        `enum(${ANSWER_TYPES.map(type => `'${type}'`).join(",")})`
      );
      expect((first.fks as Array<{ c: string }>).map(item => item.c)).toEqual(
        expect.arrayContaining(NEW_FKS)
      );
      expect(
        (first.referential as Array<{ c: string; d: string; u: string }>).filter(
          item => NEW_FKS.includes(item.c) && (item.d !== "NO ACTION" || item.u !== "NO ACTION")
        )
      ).toEqual([]);
      expect(
        (first.indexes as Array<{ i: string; u: number }>)
          .filter(item => item.i === "policy_draft_creations_actor_key_uq")
          .map(item => Number(item.u))
      ).toEqual([0]);
      expect(first.procedures).toEqual([]);

      // الصفوف القائمة كما هي، والأعمدة الجديدة NULL.
      expect(
        await rows(
          raw,
          "SELECT id, status, fieldSchema, ruleSchema, explanationSchema, contentHash, updatedAt FROM criteria_policy_versions ORDER BY id"
        )
      ).toEqual(versionsBefore);
      expect(
        await rows(
          raw,
          "SELECT id, state, applicantData, updatedAt FROM support_applications ORDER BY id"
        )
      ).toEqual(applicationsBefore);
      expect(
        await rows(
          raw,
          "SELECT id, `key`, name, description, kind, valueSchema, options, subject, updatedAt FROM field_definitions ORDER BY id"
        )
      ).toEqual(definitionsBefore);
      expect(
        (
          await rows<{ n: number }>(
            raw,
            "SELECT COUNT(*) AS n FROM field_definitions WHERE answerType IS NOT NULL OR card IS NOT NULL"
          )
        )[0].n
      ).toBe(0);
      expect(
        (
          await rows<{ n: number }>(
            raw,
            "SELECT COUNT(*) AS n FROM criteria_policy_versions WHERE sourceVersionId IS NOT NULL"
          )
        )[0].n
      ).toBe(0);
      expect(
        (
          await rows<{ n: number }>(
            raw,
            "SELECT COUNT(*) AS n FROM support_applications WHERE answerProvenance IS NOT NULL"
          )
        )[0].n
      ).toBe(0);

      // كل صف قاموس قائم يحسم نوعه: أنواع الإدخال لها نوع إجابة، وأدوار القواعد null، والمالي money.
      const definitions = await rows<{
        key: string;
        kind: (typeof FIELD_DEFINITION_KINDS)[number];
        valueSchema: unknown;
        answerType: null;
      }>(
        raw,
        "SELECT `key`, kind, valueSchema, answerType FROM field_definitions WHERE `key` LIKE 'legacy%' ORDER BY id"
      );
      const resolved = Object.fromEntries(
        definitions.map(item => [
          item.key,
          effectiveAnswerType({
            kind: item.kind,
            answerType: item.answerType,
            valueSchema:
              typeof item.valueSchema === "string"
                ? JSON.parse(item.valueSchema)
                : item.valueSchema,
          }),
        ])
      );
      expect(resolved).toEqual({
        legacyField0: "money",
        legacyField1: "single_choice",
        legacyField2: null,
        legacyField3: null,
        legacyField4: "date",
        legacyField5: "multi_choice",
        legacyField6: null,
        legacyField7: "derived",
        legacyCount: "integer",
      });

      // (3) حذف صفها وتطبيق ثانٍ ثم ثالث.
      for (let round = 0; round < 2; round += 1) {
        await raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1");
        expect(await recorded(raw)).toBe(22);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0022)); // حتى 0022 وحدها (0023 في migration0023.integration.test.ts)
        expect(await recorded(raw)).toBe(23);
        expect(await snapshot(raw)).toEqual(first);
      }

      // (4) القيود تعمل.
      const [version] = await rows<{ id: number; policyId: number }>(
        raw,
        "SELECT id, policyId FROM criteria_policy_versions ORDER BY id LIMIT 1"
      );
      const draft = (key: string) =>
        exec(
          raw,
          "INSERT INTO policy_draft_creations (actorUserId, creationKey, inputHash, policyId, versionId) VALUES (?, ?, ?, ?, ?)",
          [owner, key, "a".repeat(64), version.policyId, version.id]
        );
      await draft("k1");
      await expect(draft("k1")).rejects.toThrow(/Duplicate entry/);
      await expect(draft("k2")).resolves.toBeGreaterThan(0);
      await expect(
        exec(
          raw,
          "INSERT INTO policy_draft_creations (actorUserId, creationKey, inputHash, policyId, versionId) VALUES (99999999, 'k3', ?, 1, 1)",
          ["a".repeat(64)]
        )
      ).rejects.toThrow(/foreign key/i);
      await expect(
        exec(raw, "UPDATE criteria_policy_versions SET sourceVersionId = 99999999 WHERE id = ?", [
          version.id,
        ])
      ).rejects.toThrow(/foreign key/i);
      await expect(
        exec(raw, "UPDATE criteria_policy_versions SET sourceVersionId = ? WHERE id = ?", [
          version.id,
          version.id,
        ])
      ).resolves.toBe(0);
      await expect(
        exec(raw, "UPDATE field_definitions SET answerType = 'bogus' WHERE `key` = 'legacyField0'")
      ).rejects.toThrow();
      await exec(
        raw,
        "UPDATE field_definitions SET answerType = 'money', card = ? WHERE `key` = 'legacyField0'",
        [JSON.stringify({ sensitivity: "normal" })]
      );
      await exec(
        raw,
        "INSERT INTO organization_settings (id, terms, updatedByUserId) VALUES (1, ?, ?)",
        [JSON.stringify({ x: 1 }), owner]
      );
      await expect(
        exec(raw, "INSERT INTO organization_settings (id, terms) VALUES (1, '{}')")
      ).rejects.toThrow(/Duplicate entry/);
    },
    MIGRATION_TEST_TIMEOUT
  );
});
