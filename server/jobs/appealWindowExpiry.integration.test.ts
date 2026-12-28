/**
 * مهمة appeal_window_expiry على MySQL حقيقية: مهلة منقضية تصير expired مرة واحدة ولو شُغّلت مرتين، ومهلة لم تنقضِ لا تُمس
 * ولا محور ولا حدث ولا إشعار يتغير، وbatchLimit يحد النبضة، وWORKFLOW_FREEZE يتخطاها. القرار الحقيقي (T20) يفتح المهلة.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  applicationDeadlines,
  applicationDecisions,
  applicationEvents,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { actors, key } from "../routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "../routers/applicationFlow.decision.support";
import { JOB_REGISTRY, type JobContext } from "./registry";
import { runAppealWindowExpiry } from "./appealWindowExpiry";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });

describeWithMysql("مهمة انقضاء مهلة الاعتراض", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const logs: string[] = [];
  const jobCtx = (now: Date, extra: Partial<JobContext> = {}): JobContext => ({
    db: t.db,
    now,
    batchLimit: 200,
    beat: 1,
    runId: 0,
    env: {},
    log: message => logs.push(message),
    ...extra,
  });

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    logs.length = 0;
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const decided = async () => {
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const [window] = await t.db
      .select()
      .from(applicationDeadlines)
      .where(
        and(
          eq(applicationDeadlines.applicationId, id),
          eq(applicationDeadlines.kind, "appeal_window")
        )
      );
    return { id, window };
  };
  const windowRow = async (id: number) =>
    (await t.db.select().from(applicationDeadlines).where(eq(applicationDeadlines.id, id)))[0];
  const snapshot = async (id: number) => {
    const [app] = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    const events = await t.db
      .select({ id: applicationEvents.id })
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id));
    const notices = await t.db
      .select({ id: userNotifications.id })
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, id));
    const decisions = await t.db
      .select({ id: applicationDecisions.id })
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, id));
    return {
      stateVersion: app.stateVersion,
      state: app.state,
      appealStatus: app.appealStatus,
      requestStatus: app.requestStatus,
      eligibilityStatus: app.eligibilityStatus,
      grantStatus: app.grantStatus,
      currentDecisionId: app.currentDecisionId,
      events: events.length,
      notices: notices.length,
      decisions: decisions.length,
    };
  };

  it("مسجّلة في السجل بمنفّذها", () => {
    expect(JOB_REGISTRY.find(job => job.name === "appeal_window_expiry")?.run).toBe(
      runAppealWindowExpiry
    );
  });

  it("مهلة منقضية تصير expired مرة واحدة ولو شُغّلت المهمة مرتين، ومهلة لم تنقضِ لا تُمس، ولا محور ولا حدث ولا إشعار يتغير", async () => {
    const due = await decided();
    const fresh = await decided();
    // المهلة الثانية أبعد بيوم: النبضة بين الموعدين.
    await t.db
      .update(applicationDeadlines)
      .set({ dueAt: new Date(due.window.dueAt.getTime() + 86_400_000) })
      .where(eq(applicationDeadlines.id, fresh.window.id));
    const before = { due: await snapshot(due.id), fresh: await snapshot(fresh.id) };
    // قبل الموعد بثانية: لا شيء.
    expect(
      await runAppealWindowExpiry(jobCtx(new Date(due.window.dueAt.getTime() - 1000)))
    ).toMatchObject({ processedCount: 0 });
    expect((await windowRow(due.window.id)).status).toBe("open");
    const beat = new Date(due.window.dueAt.getTime() + 60_000);
    expect(await runAppealWindowExpiry(jobCtx(beat))).toMatchObject({ processedCount: 1 });
    const expired = await windowRow(due.window.id);
    expect(expired).toMatchObject({ status: "expired", openKey: null, closedReason: "expired" });
    expect(expired.closedAt?.getTime()).toBe(beat.getTime());
    expect(await runAppealWindowExpiry(jobCtx(new Date(beat.getTime() + 60_000)))).toMatchObject({
      processedCount: 0,
    });
    expect((await windowRow(due.window.id)).closedAt?.getTime()).toBe(beat.getTime());
    expect(await windowRow(fresh.window.id)).toMatchObject({
      status: "open",
      openKey: `${fresh.id}:appeal_window`,
    });
    expect(await snapshot(due.id)).toEqual(before.due);
    expect(await snapshot(fresh.id)).toEqual(before.fresh);
  });

  it("batchLimit يحد النبضة بترتيب dueAt، والنبضة التالية تكمل؛ وWORKFLOW_FREEZE=true يتخطاها بلا كتابة", async () => {
    const first = await decided();
    const second = await decided();
    const after = new Date(
      Math.max(first.window.dueAt.getTime(), second.window.dueAt.getTime()) + 60_000
    );
    expect(
      await runAppealWindowExpiry(jobCtx(after, { env: { WORKFLOW_FREEZE: "true" } }))
    ).toEqual({ processedCount: 0, note: "workflow_frozen" });
    expect((await windowRow(first.window.id)).status).toBe("open");
    expect(await runAppealWindowExpiry(jobCtx(after, { batchLimit: 1 }))).toMatchObject({
      processedCount: 1,
    });
    // بترتيب dueAt ثم id: الأقدم أولًا.
    expect([
      (await windowRow(first.window.id)).status,
      (await windowRow(second.window.id)).status,
    ]).toEqual(["expired", "open"]);
    expect(await runAppealWindowExpiry(jobCtx(after, { batchLimit: 1 }))).toMatchObject({
      processedCount: 1,
    });
    expect([
      (await windowRow(first.window.id)).status,
      (await windowRow(second.window.id)).status,
    ]).toEqual(["expired", "expired"]);
  });
});
