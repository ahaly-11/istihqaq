/**
 * على MySQL حقيقية: T21 تقبل needs_represent، ويجري كل شيء بالبطاقة الحقيقية والمنفّذ الحقيقي بلا محاكاة.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationDecisions,
  applicationEvaluations,
  applicationEvents,
  deliberationPackages,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { actors, contextFor, key } from "./applicationFlow.contexts.support";
import {
  APPLICANT_REASON,
  APPROVAL_REASON,
  decisionFixture,
} from "./applicationFlow.decision.support";
import { caseworkRouter } from "./casework";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });

describeWithMysql("قرار عدم العرض بعد إعادة الدراسة (needs_represent)", () => {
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

  const decide = (id: number, result: "approved" | "ineligible") =>
    as.chair.decide({
      applicationId: id,
      result,
      decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
      applicantReasonAr: result === "approved" ? APPROVAL_REASON : APPLICANT_REASON,
      idempotencyKey: key(),
    });
  const decisions = (id: number) =>
    t.db.select().from(applicationDecisions).where(eq(applicationDecisions.applicationId, id));
  const stopsOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (failure: unknown) => failure
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return { code: (error as { code?: string }).code, ...workflowCauseOf(error) };
  };
  /** رأي الباحث كما تكتبه T12: حدث casework_policy_applied مرتبط بآخر تقييم ملتزم. */
  const opinionOn = async (id: number, message: string) => {
    const [latest] = await t.db
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, id),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      )
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    await t.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message,
      evaluationId: latest.id,
      metadata: {},
    });
  };
  const reopenedBelowGate = async (beforeDecision?: (id: number) => Promise<void>) => {
    const id = await fx.submitVerified();
    const { packageId } = await fx.closedRound(id);
    await beforeDecision?.(id);
    await decide(id, "approved");
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر ما يقتضي إعادة دراسة الحالة مع إبقاء القرار التاريخي.",
      idempotencyKey: key(),
    });
    expect((await fx.appRow(id)).deliberationStatus).toBe("needs_represent");
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    return { id, packageId };
  };

  it("إعادة فتح ثم تقييم تحت حد العرض: توصية الحزمة القديمة لا تكفي، والقرار على T21 يُقبل برأي الباحث الجديد، فلا ينغلق الطلب", async () => {
    const { id, packageId } = await reopenedBelowGate();
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث بعد إعادة الفتح: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      idempotencyKey: key(),
    });
    await expect(decide(id, "ineligible")).resolves.toMatchObject({
      success: true,
      transition: "record_non_presentation",
      axes: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
    });
    const all = await decisions(id);
    expect(all).toHaveLength(2);
    expect(all.at(-1)).toMatchObject({
      result: "ineligible",
      basis: "presentation_gate",
      roundId: null,
      supersedesDecisionId: all[0].id,
    });
    expect((await fx.appRow(id)).currentDecisionId).toBe(all.at(-1)!.id);
    expect(
      (
        await t.db.select().from(deliberationPackages).where(eq(deliberationPackages.id, packageId))
      )[0]
    ).toMatchObject({
      supersededAt: expect.any(Date),
      supersededReason: "non_presentation_decision",
    });
  });

  it("توصية الحزمة القديمة أو رأي أقدم من إعادة الفتح لا يكفي (missing_data)، ورأي بعدها بأقل من عشرين حرفًا لا يكفي", async () => {
    const { id } = await reopenedBelowGate();
    await t.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message: "قصير",
      metadata: {},
    });
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    expect(await decisions(id)).toHaveLength(1);
  });

  it("رأي طويل كُتب قبل القرار الأول لا يجيز قرار عدم العرض بعد إعادة الفتح (missing_data)، ولا رأي بعدها بلا تقييم مرتبط", async () => {
    const { id } = await reopenedBelowGate(async appId =>
      opinionOn(appId, "رأي الباحث قبل القرار الأول: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.")
    );
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    await t.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message: "رأي الباحث بعد إعادة الفتح بلا تقييم: لا تبلغ الحالة حد العرض.",
      metadata: {},
    });
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    expect(await decisions(id)).toHaveLength(1);
  });

  it.each(["referred_to_committee", "round_closed"])(
    "رأي على التقييم الحالي نفسه لكنه أقدم من %s (T16 إلى needs_represent) لا يكفي، ورأي T12 بعد المداولة يجيز القرار",
    async eventType => {
      const id = await fx.submitVerified();
      await opinionOn(id, "رأي الباحث قبل المداولة: الحالة تبلغ حد العرض وتحال للجنة.");
      const [evaluation] = await t.db
        .select({ id: applicationEvaluations.id })
        .from(applicationEvaluations)
        .where(
          and(
            eq(applicationEvaluations.applicationId, id),
            eq(applicationEvaluations.isPreliminary, 0)
          )
        )
        .orderBy(desc(applicationEvaluations.id))
        .limit(1);
      await t.db.insert(applicationEvents).values({
        applicationId: id,
        actorUserId:
          eventType === "referred_to_committee"
            ? seed.users.researcher
            : seed.users.committee_chair,
        eventType,
        message: "حدث المداولة كما تكتبه البطاقة.",
        metadata: {},
      });
      await fx.closedRound(id, { category: "tie" });
      expect((await fx.appRow(id)).deliberationStatus).toBe("needs_represent");
      await fx.workflowSchema({
        presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
      });
      // التقييم لم يتغير: الرأي مرتبط به فعلًا، ويرفضه شرط الحداثة وحده.
      const [latest] = await t.db
        .select({ id: applicationEvaluations.id })
        .from(applicationEvaluations)
        .where(
          and(
            eq(applicationEvaluations.applicationId, id),
            eq(applicationEvaluations.isPreliminary, 0)
          )
        )
        .orderBy(desc(applicationEvaluations.id))
        .limit(1);
      expect(latest.id).toBe(evaluation.id);
      expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
        code: "BAD_REQUEST",
        stops: ["missing_data"],
      });
      expect(await decisions(id)).toHaveLength(0);
      const researcher = caseworkRouter.createCaller(
        contextFor(seed.users.researcher, ["researcher"])
      );
      await researcher.applyPolicyFacts({
        applicationId: id,
        note: "رأي الباحث بعد التعادل: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
        idempotencyKey: key(),
      });
      await expect(decide(id, "ineligible")).resolves.toMatchObject({
        success: true,
        transition: "record_non_presentation",
      });
    }
  );

  it("في needs_represent تبقى البوابة البالغة رافضة لقرار عدم العرض (invalid_from_state)، والاعتماد بلا جولة جديدة مرفوض", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await decide(id, "approved");
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر ما يقتضي إعادة دراسة الحالة مع إبقاء القرار التاريخي.",
      idempotencyKey: key(),
    });
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 1 },
    });
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث بعد إعادة الفتح: الحالة تبلغ حد العرض وتحال للجنة.",
      idempotencyKey: key(),
    });
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    await expect(decide(id, "approved")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await decisions(id)).toHaveLength(1);
  });
});
