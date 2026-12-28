/**
 * سياق الأسرة للتقييم (server/workflow/householdContext.ts) على MySQL حقيقية
 *  - بلا أسرة: لا قراءة ولا تغيير، فالتقييم والبيانات والمخرجات تمامًا كما قبل، ولا لقطة.
 *  - بأسرة: الأعداد الثلاثة من الأفراد الساريين بيوم الرياض لتاريخ التقييم، والصحة المدموجة الأشد ولا تُخفض أبدًا.
 *  - الوصل في T11 (applications.verify): لقطة واحدة لكل تقييم بـ evaluationId (UNIQUE)، وverifiedData كما أدخله الباحث.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationHouseholdSnapshots,
  householdMembers,
  households,
  supportApplications,
} from "../../drizzle/schema";
import { COMPLETE_DATA, STUDY_NOTE, actors } from "../routers/applicationFlow.contexts.support";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import type { Tx } from "./contract";
import { loadHouseholdContext, withHouseholdData } from "./householdContext";

describeWithMysql("سياق الأسرة للتقييم (householdContext.ts) على MySQL", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const tx = () => database.db as unknown as Tx;
  // المرفقات تُكتب مشفرة، وبصمة الأسرة بمفتاح فرعي: مفتاح عشوائي للاختبار إن غاب، كجاره casework.declarations.
  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  /** تاريخ تقويمي محلي منتصف الليل (كما يُقرأ عمود date). */
  const day = (text: string) => {
    const [y, m, d] = text.split("-").map(Number);
    return new Date(y, m - 1, d);
  };
  const household = async (
    members: Array<
      Partial<typeof householdMembers.$inferInsert> &
        Pick<typeof householdMembers.$inferInsert, "relation">
    >
  ) => {
    const householdId = Number(
      (await database.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0]
        .insertId
    );
    const ids: number[] = [];
    for (const member of members)
      ids.push(
        Number(
          (
            await database.db.insert(householdMembers).values({
              householdId,
              isDependent: 0,
              isChild: 0,
              effectiveFrom: day("2020-01-01"),
              recordedByUserId: seed.users.researcher,
              ...member,
            })
          )[0].insertId
        )
      );
    return { householdId, ids };
  };

  it("بلا أسرة: null، والبيانات نفسها بلا نسخ", async () => {
    expect(
      await loadHouseholdContext(tx(), { id: 1, householdId: null }, { evaluationDate: new Date() })
    ).toBeNull();
    const data = { healthStatus: "healthy", dependents: 4 };
    expect(withHouseholdData(data, null)).toBe(data);
  });

  it("الأعداد الثلاثة من الأفراد الساريين بيوم الرياض لتاريخ التقييم، والأشد صحةً عضوه، والصحة المدموجة لا تُخفض", async () => {
    const { householdId, ids } = await household([
      { relation: "head", healthCondition: "healthy" },
      { relation: "spouse", isDependent: 1, healthCondition: "chronic" },
      {
        relation: "child",
        isDependent: 1,
        isChild: 1,
        healthCondition: "disabled",
        birthDate: day("2015-05-09"),
      },
      // انتهت عضويته: ساريٌ في يومه، وخارج يوم الرياض.
      {
        relation: "child",
        isDependent: 1,
        isChild: 1,
        healthCondition: "disabled",
        effectiveTo: day("2026-10-09"),
      },
      // يبدأ غدًا.
      {
        relation: "parent",
        isDependent: 1,
        healthCondition: "disabled",
        effectiveFrom: day("2026-10-11"),
      },
    ]);
    // 2026-10-09T22:00Z = 01:00 بتوقيت الرياض: العضو المنتهي في 10-09 خارج.
    const context = (await loadHouseholdContext(
      tx(),
      { id: 1, householdId },
      { evaluationDate: new Date("2026-10-09T22:00:00Z") }
    ))!;
    expect(context.engine).toEqual({
      membersCount: 3,
      dependentsCount: 2,
      childrenCount: 1,
      healthStatus: "disability",
    });
    expect(context.snapshot).toMatchObject({
      householdId,
      healthTopMemberId: ids[2],
      membersCount: 3,
      dependentsCount: 2,
      childrenCount: 1,
    });
    expect(context.snapshot.snapshot).toEqual({
      version: 1,
      members: [
        {
          memberId: ids[0],
          relation: "head",
          isDependent: false,
          isChild: false,
          healthCondition: "healthy",
          birthDate: null,
        },
        {
          memberId: ids[1],
          relation: "spouse",
          isDependent: true,
          isChild: false,
          healthCondition: "chronic",
          birthDate: null,
        },
        {
          memberId: ids[2],
          relation: "child",
          isDependent: true,
          isChild: true,
          healthCondition: "disabled",
          birthDate: "2015-05-09",
        },
      ],
    });
    // قبلها بساعة (بالرياض) العضو المنتهي ساري.
    expect(
      (await loadHouseholdContext(
        tx(),
        { id: 1, householdId },
        { evaluationDate: new Date("2026-10-09T20:00:00Z") }
      ))!.engine.childrenCount
    ).toBe(2);
    // الأشد بين الحقيقة والأفراد، ولا يُخفض أبدًا؛ وdependents لا يُمس.
    expect(withHouseholdData({ healthStatus: "healthy", dependents: 9 }, context)).toEqual({
      healthStatus: "disability",
      dependents: 9,
    });
    const chronicOnly = (await loadHouseholdContext(
      tx(),
      {
        id: 1,
        householdId: (
          await household([
            { relation: "head", healthCondition: "chronic" },
            { relation: "child", healthCondition: "unknown" },
          ])
        ).householdId,
      },
      { evaluationDate: new Date() }
    ))!;
    expect(chronicOnly.engine.healthStatus).toBe("chronic");
    const disabledFact = { healthStatus: "disability" };
    expect(withHouseholdData(disabledFact, chronicOnly)).toBe(disabledFact);
    const unknownOnly = (await loadHouseholdContext(
      tx(),
      {
        id: 1,
        householdId: (await household([{ relation: "head", healthCondition: "unknown" }]))
          .householdId,
      },
      { evaluationDate: new Date() }
    ))!;
    expect(unknownOnly.engine).toEqual({
      membersCount: 1,
      dependentsCount: 0,
      childrenCount: 0,
      healthStatus: null,
    });
    expect(unknownOnly.snapshot.healthTopMemberId).toBeNull();
    const fact = { healthStatus: "healthy" };
    expect(withHouseholdData(fact, unknownOnly)).toBe(fact);
  });

  it("T11 بلا أسرة: التقييم على verifiedData تمامًا ولا لقطة. وبأسرة: لقطة واحدة بـ evaluationId، والصحة المدموجة في البيانات المقيَّمة لا في verifiedData، وUNIQUE(evaluationId)", async () => {
    const as = actors(seed);
    const submit = async () => {
      const { applicationId } = await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [
          {
            documentType: "identity",
            filename: "identity.pdf",
            mimeType: "application/pdf",
            base64: "data:application/pdf;base64,JVBERi0xLjQKJcTl8uXr",
          },
        ],
        idempotencyKey: randomUUID(),
      });
      return applicationId;
    };
    const verify = async (applicationId: number) => {
      const documents = await database.db
        .select({ id: applicationDocuments.id })
        .from(applicationDocuments)
        .where(eq(applicationDocuments.applicationId, applicationId));
      await as.researcher.verify({
        applicationId,
        verifiedData: COMPLETE_DATA,
        note: STUDY_NOTE,
        documentChecks: documents.map(item => ({
          documentId: item.id,
          verificationState: "verified" as const,
        })),
        idempotencyKey: randomUUID(),
      });
      return (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(
            and(
              eq(applicationEvaluations.applicationId, applicationId),
              eq(applicationEvaluations.isPreliminary, 0)
            )
          )
          .orderBy(desc(applicationEvaluations.id))
          .limit(1)
      )[0];
    };
    const plain = await submit();
    const plainEvaluation = await verify(plain);
    expect(plainEvaluation.dataSnapshot).toEqual(COMPLETE_DATA);
    expect(
      await database.db
        .select()
        .from(applicationHouseholdSnapshots)
        .where(eq(applicationHouseholdSnapshots.applicationId, plain))
    ).toEqual([]);

    const linked = await submit();
    const { householdId, ids } = await household([
      { relation: "head", healthCondition: "healthy" },
      { relation: "child", isDependent: 1, isChild: 1, healthCondition: "disabled" },
    ]);
    await database.db
      .update(supportApplications)
      .set({ householdId })
      .where(eq(supportApplications.id, linked));
    const evaluation = await verify(linked);
    expect(evaluation.dataSnapshot).toEqual({ ...COMPLETE_DATA, healthStatus: "disability" });
    const [app] = await database.db
      .select({ verifiedData: supportApplications.verifiedData })
      .from(supportApplications)
      .where(eq(supportApplications.id, linked));
    expect(app.verifiedData).toEqual(COMPLETE_DATA);
    const snapshots = await database.db
      .select()
      .from(applicationHouseholdSnapshots)
      .where(eq(applicationHouseholdSnapshots.applicationId, linked));
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      householdId,
      evaluationId: evaluation.id,
      membersCount: 2,
      dependentsCount: 1,
      childrenCount: 1,
      healthTopMemberId: ids[1],
      regularMonthlyIncome: null,
    });
    await expect(
      database.db.insert(applicationHouseholdSnapshots).values({
        applicationId: linked,
        householdId,
        evaluationId: evaluation.id,
        snapshot: { version: 1, members: [] },
        membersCount: 0,
        dependentsCount: 0,
        childrenCount: 0,
      })
    ).rejects.toSatisfy((error: unknown) => {
      const failure = error as { message?: string; cause?: { message?: string } };
      return /Duplicate entry/.test(String(failure.cause?.message ?? failure.message));
    });
  });
});
