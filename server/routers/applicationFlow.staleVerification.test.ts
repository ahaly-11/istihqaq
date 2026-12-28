/**
 * انحدار على MySQL حقيقية عبر المنفّذ: بعد أن يرسل المتقدم المطلوب (T06) لا يُثبَّت قرار نهائي قبل تحقق جديد، فلا يُقيَّم
 * القرار على verifiedData قديمة تتجاهل ما أرسله المتقدم. تحمي ذلك ثلاث ضمانات معًا: T20b يعيد المداولة إلى «تحتاج إعادة
 * عرض» فلا قرار نهائي بلا جولة جديدة، وT06 يزيد dataRevision فتُرفض حزمة جُمّدت قبله (package_data_revision_matches)، وT20 يشترط
 * تحققًا مكتملًا. والقرار نفسه من نتيجة جولة مغلقة وحدها (applicationFlow.decision.support.ts يبني ما تتركه T13 ثم T14 ثم T16).
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  completionRequests,
  supportApplications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { COMPLETE_DATA, STUDY_NOTE, actors, key, pdf } from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 60_000 });

describeWithMysql("القرار النهائي بعد الاستكمال يتطلب تحققًا جديدًا", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const INCOME_ITEM = [{ code: "income", factKey: "monthlyIncome" }];
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const decisionsOf = (id: number) =>
    t.db.select().from(applicationDecisions).where(eq(applicationDecisions.applicationId, id));
  const openRequest = async (id: number) =>
    (
      await t.db
        .select()
        .from(completionRequests)
        .where(and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open")))
    )[0]!;
  const submit = async () =>
    (
      await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).applicationId;
  const verify = async (id: number, data: Record<string, unknown> = COMPLETE_DATA) => {
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    return as.researcher.verify({
      applicationId: id,
      verifiedData: data,
      note: STUDY_NOTE,
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
    });
  };
  const decide = (
    id: number,
    result: "approved" | "more_information",
    extra: Record<string, unknown> = {}
  ) =>
    as.chair.decide({
      applicationId: id,
      result,
      decisionReason: "سبب القرار الموثق للاختبار.",
      ...(result === "approved" ? { applicantReasonAr: APPROVAL_REASON } : {}),
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof as.chair.decide>[0]);
  const provideIncome = async (id: number, monthlyIncome: number) =>
    as.applicant.provideCompletion({
      applicationId: id,
      completionRequestId: (await openRequest(id)).id,
      dataPatch: { monthlyIncome },
      idempotencyKey: key(),
    });

  /** stop: رمز المنفّذ، أو null حين يرفضه الموجّه قبل المنفّذ (لا جولة مغلقة بانتظار القرار) برسالته. */
  async function expectRefusal(id: number, stop: string | null) {
    const before = (await decisionsOf(id)).length;
    const refused = await decide(id, "approved").catch(failure => failure);
    expect(refused).toMatchObject({ code: "BAD_REQUEST" });
    if (stop) expect(workflowCauseOf(refused)?.stops).toContain(stop);
    else expect(refused.message).toContain("جولة تصويت مغلقة");
    expect(await decisionsOf(id)).toHaveLength(before);
    expect((await appRow(id)).requestStatus).toBe("submitted");
  }

  it("طلب معلومات (حقيقة الدخل) ← إرسال دخل جديد ← قرار نهائي بلا تحقق ولا جولة جديدة: مرفوض بلا صف قرار، ثم يُقبل بعد التحقق وجولة على البيانات الجديدة", async () => {
    const id = await submit();
    await verify(id);
    await fx.closedRound(id);
    await decide(id, "more_information", { items: INCOME_ITEM });
    await expect(provideIncome(id, 99999)).resolves.toMatchObject({
      axes: { verification: "in_progress", deliberation: "needs_represent" },
    });
    await expectRefusal(id, null);

    await verify(id, { ...COMPLETE_DATA, monthlyIncome: 1200 });
    await fx.closedRound(id);
    await expect(decide(id, "approved")).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
    const committee = (
      await t.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
        .orderBy(desc(applicationEvaluations.id))
    )[0]!;
    expect(committee.dataSnapshot).toMatchObject({ monthlyIncome: 1200 });
    expect(committee.dataRevision).toBe((await appRow(id)).dataRevision);
  });

  it("حزمة جُمّدت قبل تغيّر البيانات لا يُبنى عليها قرار (package_stale)، ويُقبل على جولة بحزمة على المراجعة الحالية", async () => {
    const id = await submit();
    await verify(id);
    await fx.closedRound(id);
    await t.raw.query(
      "UPDATE support_applications SET dataRevision = dataRevision + 1 WHERE id = ?",
      [id]
    );
    await expectRefusal(id, "package_stale");
    await fx.closedRound(id);
    await expect(decide(id, "approved")).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
  });

  it("طلب المعلومات نفسه لا يحتاج تحققًا جديدًا، والقرار النهائي بلا تغيير بعد التحقق يمر", async () => {
    const id = await submit();
    await verify(id);
    await fx.closedRound(id);
    await decide(id, "more_information", { items: INCOME_ITEM });
    await provideIncome(id, 1300);
    // (block): طلب معلومات ثانٍ على نتيجة جولة جديدة، ولا يشترط تحققًا جديدًا (T20b بلا verification_complete).
    await fx.closedRound(id);
    await expect(decide(id, "more_information", { items: INCOME_ITEM })).resolves.toMatchObject({
      success: true,
      axes: { verification: "incomplete" },
    });
    const other = await submit();
    await verify(other);
    await fx.closedRound(other);
    await expect(decide(other, "approved")).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
  });
});
