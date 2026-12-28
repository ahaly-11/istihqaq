/**
 * الهجرة 0021_household_items_caps قابلة لإعادة التشغيل على MySQL 8
 * حقيقية فيها بيانات الهجرات السابقة (ما قبل الترحيل ثم 0017-0020، ومعها حزمة مجمّدة واقتراح ببصمتيهما كما تكتبهما):
 * 1) فشل مفتعل قبل القيود الأجنبية (بعد الجداول السبعة والتوسيع وبعض الأعمدة): لا صف لـ 0021 في __drizzle_migrations، والبنية جزئية.
 * 2) تطبيق كامل بعده: البنية كاملة، والإجراءات المساعدة migration_add_* محذوفة، والبيانات القائمة كما هي، و--verify بلا مخالفات.
 * 3) حذف صف 0021 وتطبيق ثانٍ ثم ثالث: النتيجة نفسها تمامًا (الإجراءات تُنشأ في أولها وتُحذف في آخرها).
 * 4) benefitType وrecipientType يقبلان القيم الجديدة وتبقى القديمة، والقيود الفريدة والأجنبية تعمل، والفرد الذي انتهت عضويته يعود إلى أسرته
 *    ببصمته في صف جديد ((householdId, nationalIdHash) فهرس غير فريد)، وبصمة كل حزمة قائمة وكل اقتراح قائم
 *    تُعاد من الصف كما حُفظت (المفتاحان الجديدان غائبان).
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { afterAll, expect, it } from "vitest";
import { householdMembers } from "../../drizzle/schema";
import {
  disbursementConditionsOf,
  packageContentHash,
  packageContentOfRow,
  proposalContentHash,
} from "../domain/deliberation/packageHash";
import { verifyLegacyAxes } from "../workflow/legacyAxes";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";
import { insertPreMigrationData } from "./preMigrationFixture";

const MIGRATION_0020 = "0020_appeals_periodic";
const MIGRATION_0021 = "0021_household_items_caps";
const statements0021 = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "drizzle", `${MIGRATION_0021}.sql`),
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
  await rows<{ name: string; type: string; nullable: string; def: string | null }>(
    raw,
    "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
    [table]
  );

const NEW_TABLES = [
  "application_household_snapshots",
  "application_items",
  "benefit_commitments",
  "claim_fingerprints",
  "claim_links",
  "household_members",
  "households",
];
const NEW_COLUMNS: Record<string, string[]> = {
  benefit_rules: ["currency", "period"],
  application_benefit_proposals: ["disbursementConditions", "pendingDecisionCodes"],
  support_applications: ["householdId"],
  deliberation_packages: ["itemsSummary", "householdSummary"],
};
const NEW_FKS = [
  "hh_created_by_fk",
  "hm_household_fk",
  "hm_recorded_by_fk",
  "ahs_application_fk",
  "ahs_household_fk",
  "ahs_evaluation_fk",
  "ahs_health_top_fk",
  "ai_application_fk",
  "ai_created_by_fk",
  "ai_removed_by_fk",
  "ai_decided_by_fk",
  "ai_round_fk",
  "bc_household_fk",
  "bc_support_type_fk",
  "bc_application_fk",
  "bc_proposal_fk",
  "cf_application_fk",
  "cf_item_fk",
  "cf_created_by_fk",
  "cl_application_a_fk",
  "cl_application_b_fk",
  "cl_reviewed_by_fk",
  "sa_household_fk",
];
const NEW_INDEXES = [
  "household_members_household_nid_idx",
  "household_members_nid_idx",
  "application_household_snapshots_evaluation_uq",
  "application_household_snapshots_app_idx",
  "application_items_application_idx",
  "benefit_commitments_proposal_uq",
  "benefit_commitments_scope_idx",
  "benefit_commitments_application_idx",
  "claim_fingerprints_app_hash_uq",
  "claim_fingerprints_hash_idx",
  "claim_links_pair_uq",
  "claim_links_a_idx",
  "claim_links_b_idx",
  "support_applications_household_idx",
];

/** لقطة البنية والبيانات التي يجب ألا تتغير بين التطبيقات. migrated: أعمدة 0021 موجودة فتُقرأ. */
async function snapshot(raw: mysql.Pool, migrated = true) {
  return {
    tables: await rows(
      raw,
      `SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${NEW_TABLES.map(() => "?").join(", ")}) ORDER BY TABLE_NAME`,
      NEW_TABLES
    ),
    columns: Object.fromEntries(
      await Promise.all(
        [...NEW_TABLES, ...Object.keys(NEW_COLUMNS)].map(
          async table => [table, await columnsOf(raw, table)] as const
        )
      )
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
      `SELECT DISTINCT INDEX_NAME AS i, TABLE_NAME AS t, NON_UNIQUE AS u FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${[...NEW_TABLES, ...Object.keys(NEW_COLUMNS)].map(() => "?").join(", ")}) ORDER BY TABLE_NAME, INDEX_NAME`,
      [...NEW_TABLES, ...Object.keys(NEW_COLUMNS)]
    ),
    applications: await rows(
      raw,
      `SELECT id, state, requestStatus, verificationStatus, eligibilityStatus, deliberationStatus, grantStatus, appealStatus, stateVersion, dataRevision, currentDecisionId, updatedAt${migrated ? ", householdId" : ""} FROM support_applications ORDER BY id`
    ),
    rules: await rows(
      raw,
      `SELECT id, benefitType, recipientType, dualApprovalRequired${migrated ? ", currency, period" : ""} FROM benefit_rules ORDER BY id`
    ),
    proposals: await rows(
      raw,
      `SELECT id, status, proposedAmount, pendingDecisionCode, proposalHash${migrated ? ", disbursementConditions, pendingDecisionCodes" : ""} FROM application_benefit_proposals ORDER BY id`
    ),
    packages: await rows(
      raw,
      `SELECT id, contentHash, supersededAt${migrated ? ", itemsSummary, householdSummary" : ""} FROM deliberation_packages ORDER BY id`
    ),
    procedures: await rows(
      raw,
      "SELECT ROUTINE_NAME AS r FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME LIKE 'migration_add_%' ORDER BY ROUTINE_NAME"
    ),
  };
}

describeWithMysql("الهجرة 0021 على MySQL 8 حقيقية ببيانات المراحل السابقة", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it("لا حرف استفهام لاتيني ولا DML، وكل ALTER ADD وفهرس وقيد يمر بالإجراءات المساعدة، وCREATE TABLE بـ IF NOT EXISTS، وMODIFY توسيع فقط، والإجراءات تُحذف في آخرها", () => {
    expect(statements0021.join("\n")).not.toContain("?");
    for (const statement of statements0021) {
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
        throw new Error(`DML في 0021: ${sql.slice(0, 120)}`);
    }
    // التوسيع يحفظ القيم القديمة بترتيبها.
    expect(statements0021.join("\n")).toContain(
      "enum('fixed','percentage','caseworker_proposal','table_lookup','classification_conditional','committee_amount_within_cap','gap_after_insurance')"
    );
    expect(statements0021.join("\n")).toContain(
      "enum('applicant','landlord','service_provider','committee_designated','creditor')"
    );
    // لا قيد فريد على (householdId, nationalIdHash)، لا في الهجرة ولا في schema.ts.
    expect(statements0021.join("\n")).not.toMatch(/UNIQUE\(`householdId`,\s*`nationalIdHash`\)/);
    expect(
      getTableConfig(householdMembers).indexes.map(item => [
        item.config.name,
        item.config.unique ?? false,
      ])
    ).toEqual([
      ["household_members_household_nid_idx", false],
      ["household_members_nid_idx", false],
    ]);
    expect(statements0021.slice(-3)).toEqual([
      "DROP PROCEDURE IF EXISTS `migration_add_column`;",
      "DROP PROCEDURE IF EXISTS `migration_add_index`;",
      "DROP PROCEDURE IF EXISTS `migration_add_fk`;",
    ]);
  });

  it(
    "فشل مفتعل قبل القيود الأجنبية ثم تطبيق كامل، ثم تطبيق ثانٍ وثالث: النتيجة نفسها، والبيانات والبصمات القائمة كما هي، ولا إجراءات باقية",
    async () => {
      const database = await createTestDatabase({
        label: "migration0021",
        migrationsFolder: migrationsFolderUpTo("0016_totp_reset_marker"),
      });
      databases.push(database);
      const raw = database.raw;
      await insertPreMigrationData(raw);
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0020));
      expect(await recorded(raw)).toBe(21);
      // صفوف اللجنة بعبارات خام كما تكتبها: حزمة مجمّدة ببصمتها، واقتراح ببصمته.
      const [app] = await rows<{
        id: number;
        applicantUserId: number;
        selectedPolicyVersionId: number;
      }>(
        raw,
        "SELECT a.id, a.applicantUserId, a.selectedPolicyVersionId FROM support_applications a INNER JOIN application_evaluations e ON e.applicationId = a.id ORDER BY a.id LIMIT 1"
      );
      const [evaluation] = await rows<{ id: number }>(
        raw,
        "SELECT id FROM application_evaluations WHERE applicationId = ? ORDER BY id DESC LIMIT 1",
        [app.id]
      );
      const content = {
        applicationId: app.id,
        policyVersionId: app.selectedPolicyVersionId,
        evaluationId: evaluation.id,
        dataRevision: 0,
        factsSnapshot: [{ key: "monthlyIncome", value: 1000, evidenceState: "verified" }],
        evidenceSummary: [],
        documentSummary: [],
        recommendationText: "توصية الباحث بعرض الحالة على اللجنة.",
        recommendedAmount: "1500.00",
        tableAmount: null,
        recipientSummary: { type: "applicant" },
      };
      await exec(
        raw,
        "INSERT INTO deliberation_packages (applicationId, policyVersionId, evaluationId, dataRevision, factsSnapshot, evidenceSummary, documentSummary, recommendationText, recommendedByUserId, recommendedAmount, tableAmount, recipientSummary, contentHash) VALUES (?, ?, ?, 0, ?, '[]', '[]', ?, ?, '1500.00', NULL, ?, ?)",
        [
          app.id,
          app.selectedPolicyVersionId,
          evaluation.id,
          JSON.stringify(content.factsSnapshot),
          content.recommendationText,
          app.applicantUserId,
          JSON.stringify(content.recipientSummary),
          packageContentHash(content),
        ]
      );
      const [existing] = await rows<{
        id: number;
        applicationId: number;
        decisionId: number | null;
        packageId: number | null;
        rationale: string;
      }>(
        raw,
        "SELECT id, applicationId, decisionId, packageId, rationale FROM application_benefit_proposals ORDER BY id LIMIT 1"
      );
      const proposalHash = proposalContentHash({
        applicationId: existing.applicationId,
        decisionId: existing.decisionId,
        packageId: existing.packageId,
        proposedAmount: "1500.00",
        recipientType: "applicant",
        rationale: existing.rationale,
      });
      await exec(
        raw,
        "UPDATE application_benefit_proposals SET proposedAmount = '1500.00', proposalHash = ? WHERE id = ?",
        [proposalHash, existing.id]
      );
      const before = await snapshot(raw, false);
      expect(before.tables).toEqual([]);
      expect(before.procedures.map(item => (item as { r: string }).r)).toEqual([
        "migration_add_column",
        "migration_add_fk",
        "migration_add_index",
      ]);

      // (1) فشل بعد الجداول والتوسيع وبعض الأعمدة، قبل أول قيد أجنبي.
      const firstFk = statements0021.findIndex(item => item.startsWith("CALL `migration_add_fk`"));
      const mid = statements0021.findIndex(item =>
        item.includes("'support_applications', 'householdId'")
      );
      expect(mid).toBeGreaterThan(10);
      expect(firstFk).toBeGreaterThan(mid);
      await expect(
        applyMigrations(
          database.url,
          migrationsFolderUpTo(MIGRATION_0021, {
            sqlOverrides: { [MIGRATION_0021]: failingAfter(statements0021, mid) },
          })
        )
      ).rejects.toThrow();
      expect(await recorded(raw)).toBe(21);
      expect(
        (
          await rows(
            raw,
            "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'benefit_commitments'"
          )
        ).length
      ).toBe(1);
      expect(
        (
          await rows(
            raw,
            "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'bc_household_fk'"
          )
        ).length
      ).toBe(0);

      // (2) تطبيق كامل.
      await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0021));
      expect(await recorded(raw)).toBe(22);
      const first = await snapshot(raw);
      expect(first.tables.map(item => (item as { t: string }).t)).toEqual(NEW_TABLES);
      for (const [table, columns] of Object.entries(NEW_COLUMNS))
        expect(
          first.columns[table].map(item => item.name),
          table
        ).toEqual(expect.arrayContaining(columns));
      expect(first.fks.map(item => (item as { c: string }).c)).toEqual(
        expect.arrayContaining(NEW_FKS)
      );
      expect(first.indexes.map(item => (item as { i: string }).i)).toEqual(
        expect.arrayContaining(NEW_INDEXES)
      );
      // لا قيد جديد يحذف أو يغيّر بالتتابع.
      expect(
        (first.referential as Array<{ c: string; d: string; u: string }>).filter(
          item => NEW_FKS.includes(item.c) && (item.d !== "NO ACTION" || item.u !== "NO ACTION")
        )
      ).toEqual([]);
      expect(first.procedures).toEqual([]);
      expect(first.columns.benefit_rules.find(item => item.name === "benefitType")?.type).toBe(
        "enum('fixed','percentage','caseworker_proposal','table_lookup','classification_conditional','committee_amount_within_cap','gap_after_insurance')"
      );
      expect(first.columns.benefit_rules.find(item => item.name === "recipientType")).toMatchObject(
        {
          type: "enum('applicant','landlord','service_provider','committee_designated','creditor')",
          def: "applicant",
        }
      );
      expect(first.columns.benefit_rules.find(item => item.name === "currency")).toMatchObject({
        type: "char(3)",
        nullable: "NO",
        def: "SAR",
      });
      // البيانات القائمة كما هي: المحاور والحالة وupdatedAt، والقواعد والاقتراحات والحزم، والأعمدة الجديدة NULL أو بافتراضيها.
      expect(
        (first.applications as Array<Record<string, unknown>>).map(
          ({ householdId, ...rest }) => rest
        )
      ).toEqual(before.applications);
      expect(
        (first.applications as Array<{ householdId: unknown }>).every(
          item => item.householdId === null
        )
      ).toBe(true);
      expect(
        (first.rules as Array<Record<string, unknown>>).map(({ currency, period, ...rest }) => rest)
      ).toEqual(before.rules);
      expect(
        (first.rules as Array<{ currency: unknown; period: unknown }>).every(
          item => item.currency === "SAR" && item.period === null
        )
      ).toBe(true);
      expect(
        (first.proposals as Array<Record<string, unknown>>).map(
          ({ disbursementConditions, pendingDecisionCodes, ...rest }) => rest
        )
      ).toEqual(before.proposals);
      expect(
        (first.packages as Array<Record<string, unknown>>).map(
          ({ itemsSummary, householdSummary, ...rest }) => rest
        )
      ).toEqual(before.packages);
      // بصمة كل حزمة قائمة واقتراح قائم بلا تغيير: تُعاد من الصف بعد 0021 كما حُفظت.
      const packages = await rows<Record<string, unknown>>(
        raw,
        "SELECT * FROM deliberation_packages ORDER BY id"
      );
      expect(packages.length).toBeGreaterThan(0);
      for (const row of packages)
        expect(packageContentHash(packageContentOfRow(row as never)), `حزمة ${row.id}`).toBe(
          row.contentHash
        );
      const [proposal] = await rows<{
        applicationId: number;
        decisionId: number | null;
        packageId: number | null;
        proposedAmount: string;
        rationale: string;
        proposalHash: string;
        disbursementConditions: unknown;
      }>(
        raw,
        "SELECT applicationId, decisionId, packageId, proposedAmount, rationale, proposalHash, disbursementConditions FROM application_benefit_proposals WHERE id = ?",
        [existing.id]
      );
      expect(
        proposalContentHash({
          applicationId: proposal.applicationId,
          decisionId: proposal.decisionId,
          packageId: proposal.packageId,
          proposedAmount: proposal.proposedAmount,
          recipientType: "applicant",
          rationale: proposal.rationale,
          disbursementConditions: disbursementConditionsOf(proposal.disbursementConditions),
        })
      ).toBe(proposal.proposalHash);
      const verification = await verifyLegacyAxes(database.db);
      expect(verification.legacyStateMismatches).toEqual([]);
      expect(verification.invariantViolations).toEqual([]);
      expect(verification.mappingMismatches).toEqual([]);

      // (3) حذف صف 0021 وتطبيق ثانٍ ثم ثالث: لا Duplicate column ولا قيد مكرر، والنتيجة نفسها تمامًا.
      for (let round = 0; round < 2; round += 1) {
        await dropLast(raw);
        expect(await recorded(raw)).toBe(21);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0021));
        expect(await recorded(raw)).toBe(22);
        expect(await snapshot(raw)).toEqual(first);
      }

      // (4) القيود والقيم الجديدة تعمل على البيانات.
      const [type] = await rows<{ id: number }>(
        raw,
        "SELECT id FROM support_types ORDER BY id LIMIT 1"
      );
      // نسخة مسودة جديدة (لكل نسخة قاعدة واحدة، benefit_rules_version_uq) بقاعدة من الأنواع الجديدة ومستلم دائن.
      const versionId = await exec(
        raw,
        "INSERT INTO criteria_policy_versions (policyId, versionNumber, status, fieldSchema, ruleSchema, explanationSchema) SELECT policyId, 99, 'draft', '{}', '{}', '{}' FROM criteria_policy_versions ORDER BY id LIMIT 1"
      );
      await expect(
        exec(
          raw,
          "INSERT INTO benefit_rules (policyVersionId, benefitType, recipientType, formulaSchema, period) VALUES (?, 'table_lookup', 'creditor', '{}', 'monthly')",
          [versionId]
        )
      ).resolves.toBeGreaterThan(0);
      const household = await exec(raw, "INSERT INTO households (createdByUserId) VALUES (?)", [
        app.applicantUserId,
      ]);
      // ابنة انتهت عضويتها (زواج) ثم تعود إلى بيت أهلها برقم هويتها نفسه: صف جديد، والصف المنتهي باقٍ كما هو.
      expect(
        (first.indexes as Array<{ i: string; u: number }>)
          .filter(item => item.i.startsWith("household_members_"))
          .map(item => [item.i, Number(item.u)])
      ).toEqual(
        expect.arrayContaining([
          ["household_members_household_nid_idx", 1],
          ["household_members_nid_idx", 1],
        ])
      );
      await exec(
        raw,
        "INSERT INTO household_members (householdId, nationalIdHash, relation, isDependent, isChild, effectiveFrom) VALUES (?, ?, 'head', 0, 0, '2026-01-01')",
        [household, "a".repeat(64)]
      );
      await exec(
        raw,
        "INSERT INTO household_members (householdId, nationalIdHash, relation, isDependent, isChild, effectiveFrom, effectiveTo) VALUES (?, ?, 'child', 1, 0, '2025-01-01', '2026-03-01')",
        [household, "c".repeat(64)]
      );
      await expect(
        exec(
          raw,
          "INSERT INTO household_members (householdId, nationalIdHash, relation, isDependent, isChild, effectiveFrom) VALUES (?, ?, 'child', 1, 0, '2026-09-01')",
          [household, "c".repeat(64)]
        )
      ).resolves.toBeGreaterThan(0);
      expect(
        await rows(
          raw,
          "SELECT DATE_FORMAT(effectiveFrom, '%Y-%m-%d') AS f, DATE_FORMAT(effectiveTo, '%Y-%m-%d') AS t FROM household_members WHERE householdId = ? AND nationalIdHash = ? ORDER BY id",
          [household, "c".repeat(64)]
        )
      ).toEqual([
        { f: "2025-01-01", t: "2026-03-01" },
        { f: "2026-09-01", t: null },
      ]);
      await exec(raw, "UPDATE support_applications SET householdId = ? WHERE id = ?", [
        household,
        app.id,
      ]);
      await expect(
        exec(raw, "UPDATE support_applications SET householdId = 99999999 WHERE id = ?", [app.id])
      ).rejects.toThrow(/foreign key/i);
      const [proposalRow] = await rows<{ id: number }>(
        raw,
        "SELECT id FROM application_benefit_proposals ORDER BY id LIMIT 1"
      );
      const commitment = (proposalId: number | null) =>
        exec(
          raw,
          "INSERT INTO benefit_commitments (householdId, supportTypeId, needKey, applicationId, proposalId, amount, status, countedFrom, countedUntil) VALUES (?, ?, 'need', ?, ?, '1500.00', 'pending_approval', now(), now() + INTERVAL 1 YEAR)",
          [household, type.id, app.id, proposalId]
        );
      await commitment(proposalRow.id);
      await expect(commitment(proposalRow.id)).rejects.toThrow(/Duplicate entry/);
      await expect(
        exec(
          raw,
          "INSERT INTO claim_links (fingerprintHash, applicationIdA, applicationIdB) VALUES (?, ?, 99999999)",
          ["b".repeat(64), app.id]
        )
      ).rejects.toThrow(/foreign key/i);
      expect(
        await rows<{ source: string; status: string }>(
          raw,
          "SELECT source, status FROM benefit_commitments"
        )
      ).toEqual([{ source: "workflow", status: "pending_approval" }]);
    },
    MIGRATION_TEST_TIMEOUT
  );
});
