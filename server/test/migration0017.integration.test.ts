/**
 * الهجرة 0017 قابلة لإعادة التشغيل، وترحيل بيانات ما قبلها صحيح على MySQL 8 حقيقية.
 * 1) قاعدة حتى 0016، ثم صفوف تمثيلية لكل حالة قديمة (ومعها قرارات وإعادة فتح واقتراحات منفعة واعتمادات).
 * 2) فشل مفتعل في منتصف 0017، ثم تطبيقها كاملة، ثم حذف صفها من __drizzle_migrations وتطبيقها مرة ثالثة: لا Duplicate column.
 * 3) لكل صف: الأعمدة = mapLegacyApplicationToAxes، وderiveLegacyState(axes) = state، وصفر مخالفات للثوابت.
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
import { verifyLegacyAxes } from "../workflow/legacyAxes";
import { APPLICANT_EVENT_MESSAGES } from "@shared/workflow/notificationTemplates";
import { LEGACY_COMPLETION_REQUEST } from "@shared/workflow/legacyState";
import { SCENARIOS, insertPreMigrationData } from "./preMigrationFixture";

const MIGRATION_0017 = fs.readFileSync(
  path.resolve(import.meta.dirname, "..", "..", "drizzle", "0017_workflow_axes.sql"),
  "utf8"
);
const statements0017 = MIGRATION_0017.split("--> statement-breakpoint")
  .map(item => item.trim())
  .filter(Boolean);
const failingAfter = (count: number) =>
  [...statements0017.slice(0, count), "SELECT * FROM `__injected_failure__`"].join(
    "\n--> statement-breakpoint\n"
  );

type Fixture = Awaited<ReturnType<typeof insertPreMigrationData>>;

async function rows<T = mysql.RowDataPacket>(
  raw: mysql.Pool,
  query: string,
  values: unknown[] = []
) {
  const [result] = await raw.query<mysql.RowDataPacket[]>(query, values);
  return result as unknown as T[];
}

async function snapshot(raw: mysql.Pool) {
  return {
    applications: await rows(
      raw,
      "SELECT id, state, requestStatus, verificationStatus, eligibilityStatus, deliberationStatus, grantStatus, fundingStatus, paymentStatus, appealStatus, stateVersion, dataRevision, currentDecisionId, stopReasonCode, completedAt, awaitingRole, awaitingUserId, updatedAt FROM support_applications ORDER BY id"
    ),
    completionRequests: await rows(
      raw,
      "SELECT applicationId, source, status, items, applicantInstructions FROM completion_requests ORDER BY id"
    ),
    events: await rows(
      raw,
      "SELECT id, visibility, applicantMessage FROM application_events ORDER BY id"
    ),
    tasks: await rows(raw, "SELECT id, effectKey, updatedAt FROM case_study_tasks ORDER BY id"),
    notifications: await rows(
      raw,
      "SELECT id, sentAt, createdAt FROM user_notifications ORDER BY id"
    ),
  };
}

async function assertMigrated(
  database: TestDatabase,
  fixture: Fixture,
  updatedAtBefore: Map<number, string>
) {
  const pre = new Map(
    SCENARIOS.map(scenario => [fixture.ids.get(scenario.key)!, scenario.state] as const)
  );
  const verification = await verifyLegacyAxes(database.db, { preMigrationStates: pre });
  expect(verification.checked).toBe(SCENARIOS.length);
  expect(verification.legacyStateMismatches, "deriveLegacyState(axes) = state لكل صف").toEqual([]);
  expect(verification.mappingMismatches, "أعمدة SQL = mapLegacyApplicationToAxes").toEqual([]);
  expect(verification.invariantViolations, "صفر مخالفات للثوابت I1-I9").toEqual([]);

  const byKey = async (key: string) =>
    (
      await rows<Record<string, unknown>>(
        database.raw,
        "SELECT * FROM support_applications WHERE id = ?",
        [fixture.ids.get(key)]
      )
    )[0];
  // فحوص صريحة مستقلة عن الربط نفسه، حتى لا يخطئ SQL والربط بالطريقة نفسها.
  expect(await byKey("draft_plain")).toMatchObject({
    state: "draft",
    requestStatus: "draft",
    verificationStatus: "not_started",
    stopReasonCode: null,
    awaitingRole: "applicant",
  });
  expect(await byKey("draft_submitted")).toMatchObject({
    state: "draft",
    requestStatus: "draft",
    stopReasonCode: "missing_data",
  });
  expect(await byKey("submitted")).toMatchObject({
    state: "submitted",
    requestStatus: "submitted",
    verificationStatus: "not_started",
    eligibilityStatus: "undetermined",
    awaitingRole: "researcher",
  });
  expect(await byKey("awaiting_docs")).toMatchObject({
    state: "awaiting_documents",
    verificationStatus: "incomplete",
    deliberationStatus: "not_required",
    stopReasonCode: "missing_documents",
    awaitingRole: "applicant",
  });
  expect(await byKey("awaiting_more_info")).toMatchObject({
    verificationStatus: "incomplete",
    eligibilityStatus: "needs_study",
    deliberationStatus: "needs_represent",
  });
  expect(await byKey("under_review_reopened")).toMatchObject({
    state: "under_review",
    verificationStatus: "in_progress",
    deliberationStatus: "needs_represent",
    grantStatus: "undetermined",
    currentDecisionId: null,
    eligibilityStatus: "meets",
  });
  expect(await byKey("ready")).toMatchObject({
    state: "ready_for_committee",
    verificationStatus: "complete",
    eligibilityStatus: "meets",
    deliberationStatus: "in_preparation",
    awaitingRole: "committee_chair",
  });
  expect(String((await byKey("ready")).completedAt)).toContain("2026");
  expect(await byKey("committee_voting")).toMatchObject({
    state: "under_review",
    verificationStatus: "in_progress",
    deliberationStatus: "in_preparation",
  });
  expect(await byKey("exception_review")).toMatchObject({
    state: "under_review",
    verificationStatus: "in_progress",
    eligibilityStatus: "needs_study",
  });
  expect(await byKey("approved_no_proposal")).toMatchObject({
    state: "approved",
    requestStatus: "decided",
    deliberationStatus: "concluded",
    grantStatus: "undetermined",
  });
  expect(await byKey("approved_proposed")).toMatchObject({
    grantStatus: "proposed",
    awaitingRole: "committee_chair",
  });
  expect(await byKey("approved_under_approval")).toMatchObject({
    grantStatus: "under_approval",
    awaitingRole: "approval_authority",
  });
  expect(await byKey("approved_granted")).toMatchObject({
    grantStatus: "approved",
    awaitingRole: null,
  });
  expect(await byKey("approved_dual_off")).toMatchObject({ grantStatus: "approved" });
  expect(await byKey("rejected_after_reopen")).toMatchObject({
    state: "rejected",
    requestStatus: "decided",
    eligibilityStatus: "does_not_meet",
  });
  expect(await byKey("closed")).toMatchObject({
    state: "closed",
    requestStatus: "administratively_closed",
    deliberationStatus: "not_required",
  });
  for (const app of await rows<Record<string, unknown>>(
    database.raw,
    "SELECT id, fundingStatus, paymentStatus, appealStatus FROM support_applications"
  ))
    expect(app).toMatchObject({
      fundingStatus: "unallocated",
      paymentStatus: "not_created",
      appealStatus: "none",
    });

  // updatedAt لم يتغير بالتعبئة (ترتيب قوائم العمل محفوظ).
  for (const app of await rows<{ id: number; updatedAt: Date }>(
    database.raw,
    "SELECT id, updatedAt FROM support_applications"
  ))
    expect(new Date(app.updatedAt).toISOString(), `updatedAt ${app.id}`).toBe(
      updatedAtBefore.get(app.id)
    );

  // طلب استكمال legacy_migration واحد لكل طلب «بانتظار المستندات»، بنصوص LEGACY_COMPLETION_REQUEST تمامًا.
  const legacyRequests = await rows<{
    applicationId: number;
    items: unknown;
    applicantInstructions: string;
    status: string;
    deadlineId: number | null;
  }>(
    database.raw,
    "SELECT applicationId, items, applicantInstructions, status, deadlineId FROM completion_requests WHERE source = 'legacy_migration' ORDER BY applicationId"
  );
  expect(legacyRequests.map(item => item.applicationId)).toEqual([
    fixture.ids.get("awaiting_docs"),
    fixture.ids.get("awaiting_more_info"),
  ]);
  for (const request of legacyRequests) {
    expect(request).toMatchObject({
      applicantInstructions: LEGACY_COMPLETION_REQUEST.applicantInstructions,
      status: "open",
      deadlineId: null,
    });
    expect(typeof request.items === "string" ? JSON.parse(request.items) : request.items).toEqual([
      LEGACY_COMPLETION_REQUEST.item,
    ]);
  }
  expect(await rows(database.raw, "SELECT id FROM application_deadlines")).toEqual([]);

  // الأحداث: submitted وdecision_recorded فقط للمتقدم برسالة القالب، والباقي للموظفين.
  const events = await rows<{
    eventType: string;
    visibility: string;
    applicantMessage: string | null;
  }>(database.raw, "SELECT eventType, visibility, applicantMessage FROM application_events");
  for (const item of events) {
    if (item.eventType === "submitted")
      expect(item).toMatchObject({
        visibility: "applicant",
        applicantMessage: APPLICANT_EVENT_MESSAGES.submitted,
      });
    else if (item.eventType === "decision_recorded")
      expect(item).toMatchObject({
        visibility: "applicant",
        applicantMessage: APPLICANT_EVENT_MESSAGES.decision_recorded,
      });
    else expect(item).toMatchObject({ visibility: "staff", applicantMessage: null });
  }
  const [notification] = await rows<{ sentAt: Date; createdAt: Date }>(
    database.raw,
    "SELECT sentAt, createdAt FROM user_notifications"
  );
  expect(new Date(notification.sentAt).getTime()).toBe(new Date(notification.createdAt).getTime());

  // effectKey: يبقى على الأقدم، والمكرر NULL، والقيد الفريد قائم.
  const tasks = new Map(
    (
      await rows<{ id: number; effectKey: string | null }>(
        database.raw,
        "SELECT id, effectKey FROM case_study_tasks"
      )
    ).map(item => [item.id, item.effectKey])
  );
  expect(tasks.get(fixture.tasks.keptTask)).toBe(fixture.tasks.evidenceKey);
  expect(tasks.get(fixture.tasks.duplicateTask)).toBeNull();
  expect(tasks.get(fixture.tasks.otherTask)).toBe("rule-effect:1:age:evidence_request");
  const indexes = await rows<{ INDEX_NAME: string; NON_UNIQUE: number }>(
    database.raw,
    "SELECT INDEX_NAME, NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN ('case_study_tasks_effect_uq', 'application_events_idempotency_uq', 'user_notifications_dedupe_uq', 'support_applications_awaiting_idx') GROUP BY INDEX_NAME, NON_UNIQUE"
  );
  expect(indexes.map(item => item.INDEX_NAME).sort()).toEqual([
    "application_events_idempotency_uq",
    "case_study_tasks_effect_uq",
    "support_applications_awaiting_idx",
    "user_notifications_dedupe_uq",
  ]);
  const routines = await rows<{ name: string }>(
    database.raw,
    "SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_NAME"
  );
  expect(routines.map(item => item.name)).toEqual([
    "migration_add_column",
    "migration_add_fk",
    "migration_add_index",
  ]);
  const states = await rows<{ COLUMN_TYPE: string }>(
    database.raw,
    "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_applications' AND COLUMN_NAME = 'state'"
  );
  expect(states[0].COLUMN_TYPE).not.toContain("exception_review");
}

async function prepare(label: string) {
  const database = await createTestDatabase({
    label,
    migrationsFolder: migrationsFolderUpTo("0016_totp_reset_marker"),
  });
  const fixture = await insertPreMigrationData(database.raw);
  const updatedAtBefore = new Map(
    (
      await rows<{ id: number; updatedAt: Date }>(
        database.raw,
        "SELECT id, updatedAt FROM support_applications"
      )
    ).map(item => [item.id, new Date(item.updatedAt).toISOString()])
  );
  return { database, fixture, updatedAtBefore };
}

const recorded0017 = async (raw: mysql.Pool) =>
  (await rows<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM __drizzle_migrations")).at(0)!.n;

// منفردًا يستغرق كل اختبار نحو 25 ثانية، وفي الجناح الكامل على خادم MySQL مشترك (115 عبارة DDL ثلاث مرات مع عشرات الملفات
// المتوازية) بلغ 140 ثانية وتجاوز 240 في تشغيل كامل على جهاز مشغول. المهلة لتعليق حقيقي لا لبطء الخادم.
const MIGRATION_TEST_TIMEOUT = 600_000;

describeWithMysql("الهجرة 0017 على MySQL 8 حقيقية ببيانات الإصدار السابق", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    for (const database of databases) await database.drop();
  }, 60_000);

  it(
    "فشل مفتعل في منتصف DDL، ثم تطبيق كامل، ثم مرة ثالثة بعد حذف صفها: لا Duplicate column، والترحيل مطابق في كل مرة",
    async () => {
      const { database, fixture, updatedAtBefore } = await prepare("migration0017_ddl_failure");
      databases.push(database);
      const before = await recorded0017(database.raw);
      expect(before).toBe(17);
      const midDdl = Math.floor(statements0017.length / 2);
      await expect(
        applyMigrations(
          database.url,
          migrationsFolderUpTo("0017_workflow_axes", {
            sqlOverrides: { "0017_workflow_axes": failingAfter(midDdl) },
          })
        )
      ).rejects.toThrow();
      expect(await recorded0017(database.raw)).toBe(17);
      // جزء من الأعمدة أُضيف ولم يُسجَّل صف الهجرة: الحالة التي تكسر الهجرات غير القابلة لإعادة التشغيل.
      expect(
        (
          await rows(
            database.raw,
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'application_documents' AND COLUMN_NAME = 'completionRequestId'"
          )
        ).length
      ).toBe(1);

      await applyMigrations(database.url, migrationsFolderUpTo("0017_workflow_axes"));
      expect(await recorded0017(database.raw)).toBe(18);
      await assertMigrated(database, fixture, updatedAtBefore);
      const first = await snapshot(database.raw);

      await database.raw.query(
        "DELETE FROM __drizzle_migrations WHERE created_at = (SELECT m FROM (SELECT MAX(created_at) AS m FROM __drizzle_migrations) x)"
      );
      expect(await recorded0017(database.raw)).toBe(17);
      await applyMigrations(database.url, migrationsFolderUpTo("0017_workflow_axes"));
      expect(await recorded0017(database.raw)).toBe(18);
      await assertMigrated(database, fixture, updatedAtBefore);
      expect(await snapshot(database.raw)).toEqual(first);
    },
    MIGRATION_TEST_TIMEOUT
  );

  it(
    "فشل مفتعل بعد بدء التعبئة (قبل إنشاء طلبات الاستكمال)، ثم تطبيق كامل: التعبئة لا تتكرر",
    async () => {
      const { database, fixture, updatedAtBefore } = await prepare("migration0017_dml_failure");
      databases.push(database);
      const insertIndex = statements0017.findIndex(item =>
        item.includes("INSERT INTO `completion_requests`")
      );
      expect(insertIndex).toBeGreaterThan(0);
      await expect(
        applyMigrations(
          database.url,
          migrationsFolderUpTo("0017_workflow_axes", {
            sqlOverrides: { "0017_workflow_axes": failingAfter(insertIndex) },
          })
        )
      ).rejects.toThrow();
      await applyMigrations(database.url, migrationsFolderUpTo("0017_workflow_axes"));
      await assertMigrated(database, fixture, updatedAtBefore);
      const first = await snapshot(database.raw);
      // مرة أخرى بعد حذف صفها: لا طلب استكمال مكرر ولا تغيير في أي عمود.
      await database.raw.query(
        "DELETE FROM __drizzle_migrations WHERE created_at = (SELECT m FROM (SELECT MAX(created_at) AS m FROM __drizzle_migrations) x)"
      );
      await applyMigrations(database.url, migrationsFolderUpTo("0017_workflow_axes"));
      expect(await snapshot(database.raw)).toEqual(first);
    },
    MIGRATION_TEST_TIMEOUT
  );
});
