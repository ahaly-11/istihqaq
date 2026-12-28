/**
 * مثال بنية الاختبار على MySQL حقيقية (server/test/db.ts) لكل المسارات: قاعدة معزولة لهذا الملف، وبذور مصغرة، وresetDb.
 * ويختبر الكاتبين المشتركين insertEvaluation. يُتخطى برسالة واضحة إن لم تتح MySQL.
 */
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { applicationEvaluations, supportApplications } from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { insertEvaluation } from "./insertEvaluation";
import { getDb } from "../db";

const evaluation = {
  factors: [],
  totalScore: 61.5,
  outcome: "eligible" as const,
  explanation: "مستوفٍ للحد في التقييم",
};

describeWithMysql("الكاتبان المشتركان insertEvaluation على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const createApplication = async (
    patch: Partial<typeof supportApplications.$inferInsert> = {}
  ) => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-T-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم" },
      state: "submitted",
      requestStatus: "submitted",
      ...patch,
    });
    return Number(created[0].insertId);
  };

  it("البنية تربط getDb() في الخادم بقاعدة هذا الملف المعزولة، والبذور تنشئ حسابًا لكل دور ونسخة منشورة نشطة", async () => {
    expect(process.env.DATABASE_URL).toBe(database.url);
    expect(database.name).toMatch(/^istihqaq_t_/);
    const app = await getDb();
    const rows = await app!.select({ id: supportApplications.id }).from(supportApplications);
    expect(rows).toEqual([]);
    expect(seed.users.researcher).not.toBe(seed.users.researcher2);
    expect(seed.policyVersionId).toBeGreaterThan(0);
  });

  it("insertEvaluation يكتب dataRevision وchangeKind ويربط previousEvaluationId بآخر تقييم للطلب نفسه", async () => {
    const applicationId = await createApplication({ dataRevision: 3 });
    const otherId = await createApplication();
    const first = await database.db.transaction(tx =>
      insertEvaluation(tx, {
        applicationId,
        policyVersionId: seed.policyVersionId,
        ruleSchema: {},
        evaluation,
        dataSnapshot: { monthlyIncome: 1200 },
        isPreliminary: true,
        calculatedByUserId: seed.users.applicant,
        dataRevision: 0,
        evaluatedAt: new Date(),
        changeKind: "initial",
      })
    );
    await insertEvaluation(database.db, {
      applicationId: otherId,
      policyVersionId: seed.policyVersionId,
      ruleSchema: {},
      evaluation,
      dataSnapshot: {},
      isPreliminary: true,
      calculatedByUserId: null,
      dataRevision: 0,
      evaluatedAt: new Date(),
      changeKind: "initial",
    });
    const second = await insertEvaluation(database.db, {
      applicationId,
      policyVersionId: seed.policyVersionId,
      ruleSchema: { schemaVersion: 2, boundaryConvention: "lower_inclusive_upper_exclusive" },
      evaluation: { ...evaluation, outcome: "needs_review" },
      dataSnapshot: { monthlyIncome: 1300 },
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: 3,
      evaluatedAt: new Date(),
      changeKind: "changed_fact",
    });
    expect(first.previousEvaluationId).toBeNull();
    expect(second.previousEvaluationId).toBe(first.id);
    expect(second.engine).toEqual({
      engineVersion: "2.0",
      boundaryConvention: "lower_inclusive_upper_exclusive",
    });
    const [row] = await database.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.id, second.id));
    expect(row).toMatchObject({
      applicationId,
      dataRevision: 3,
      changeKind: "changed_fact",
      previousEvaluationId: first.id,
      outcome: "needs_review",
      isPreliminary: 0,
      totalScore: "61.50",
    });
    await expect(
      insertEvaluation(database.db, {
        applicationId,
        policyVersionId: seed.policyVersionId,
        ruleSchema: {},
        evaluation,
        dataSnapshot: {},
        isPreliminary: false,
        calculatedByUserId: null,
        dataRevision: -1,
        evaluatedAt: new Date(),
        changeKind: "correction",
      })
    ).rejects.toThrow();
  });
});
