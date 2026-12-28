/**
 * إعادة التحقق الدوري وعلامة الإيقاف (T30) على MySQL حقيقية عبر المنفّذ والموجّهات
 * 1) الانقضاء (يوم الرياض بعد entitlementEnd): صف إيقاف واحد ومهمة إعادة تحقق واحدة (createdByUserId = NULL، blocksDecision = 1) ولو شُغّلت
 *    المهمة مرتين، والأهلية والمحاور كما هي، والعبارة «حان موعد إعادة التحقق»، وقبل الانقضاء لا شيء.
 * 2) reverificationLeadDays = null: لا مهمة مبكرة؛ وقيمة معرّفة: مهمة مبكرة واحدة بـ effectKey، والانقضاء بعدها لا يُنشئ ثانية.
 * 3) القرار البديل بعد إعادة الفتح والدراسة يرفع العلامة (liftSuspensionsOnDecision، مع اختبار في appealsEntitlement.plumbing).
 * 4) entitlementEndDefinedCheck: القرار الساري وحده، اعتمادًا بمدة معرّفة.
 * 5) applications.grantSuspensions: الباحث وصاحب الاعتماد والمدقق، والمالية على منحة معتمدة فقط، واللجنة لا تصل، وIDOR.
 * الساعة محقونة (ctx.now) كما في --run-jobs-once --now في الطرفي.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationDecisions,
  applicationEvents,
  caseStudyTasks,
  grantSuspensions,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { actors, contextFor, key, STUDY_NOTE } from "../routers/applicationFlow.contexts.support";
import {
  APPROVAL_REASON,
  APPLICANT_REASON,
  decisionFixture,
} from "../routers/applicationFlow.decision.support";
import { appRouter } from "../routers";
import type { Role } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { effectTaskKeys } from "../workflow/effectTasks";
import { runTransitions } from "../workflow/executor";
import {
  step,
  systemContext,
  systemIdempotencyKey,
  workflowCauseOf,
  type EntryCheckContext,
  type LockedApplication,
} from "../workflow/contract";
import {
  entitlementEndDefinedCheck,
  entitlementEndedHandler,
  REVERIFICATION_TASK_INSTRUCTIONS_AR,
  REVERIFICATION_TASK_TITLE_AR,
} from "../domain/periodic";
import { runPeriodicReverification } from "./periodicReverification";
import type { JobContext } from "./registry";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const DAY = 86_400_000;
const RATIONALE = "اقتراح منفعة ثابتة بحسب قاعدة النسخة بعد القرار.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";

/** لحظة يقع فيها يوم الرياض على اليوم التقويمي day (Date محلية منتصف الليل) مزاحًا بـ offsetDays، الساعة 10 صباحًا بتوقيت الرياض. */
const riyadhInstant = (day: Date, offsetDays: number, hour = 10) =>
  new Date(
    Date.UTC(day.getFullYear(), day.getMonth(), day.getDate() + offsetDays, hour) -
      RIYADH_UTC_OFFSET_MS
  );

describeWithMysql("C2: إعادة التحقق الدوري وعلامة الإيقاف (T30) على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const caller = (id: number, roles: Role[]) => appRouter.createCaller(contextFor(id, roles));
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
    await fx.benefitRule();
  });

  /** طلب محسوم بالاعتماد (T20) ومنحته معتمدة باعتمادين مستقلين (T23 ثم T24 ثم T25)، والمدة والمهلة المسبقة من workflowSchema. */
  async function approvedGrant(
    entitlement: { months: number | null; reverificationLeadDays: number | null } = {
      months: 12,
      reverificationLeadDays: null,
    }
  ) {
    await fx.workflowSchema({ entitlement });
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const researcher = caller(seed.users.researcher, ["researcher"]);
    const proposed = await researcher.benefits.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    } as Parameters<typeof researcher.benefits.propose>[0]);
    await caller(seed.users.chair2, ["committee_chair"]).benefits.reviewProposal({
      proposalId: proposed.proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
    await caller(seed.users.approval_authority, ["approval_authority"]).benefits.recordApproval({
      proposalId: proposed.proposalId,
      proposalHash: proposed.proposalHash,
      note: NOTE,
      idempotencyKey: key(),
    });
    await caller(seed.users.authority2, ["approval_authority"]).benefits.recordApproval({
      proposalId: proposed.proposalId,
      proposalHash: proposed.proposalHash,
      note: NOTE,
      idempotencyKey: key(),
    });
    const [decision] = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, id))
      .orderBy(desc(applicationDecisions.id))
      .limit(1);
    const app = await fx.appRow(id);
    expect(app).toMatchObject({
      requestStatus: "decided",
      grantStatus: "approved",
      currentDecisionId: decision.id,
    });
    return { id, decision, app };
  }
  const suspensionsOf = (id: number) =>
    t.db.select().from(grantSuspensions).where(eq(grantSuspensions.applicationId, id));
  const reverificationTasksOf = (id: number) =>
    t.db
      .select()
      .from(caseStudyTasks)
      .where(
        and(eq(caseStudyTasks.applicationId, id), eq(caseStudyTasks.taskType, "reverification"))
      );
  const eventsOf = (id: number, transitionKey: string) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.transitionKey, transitionKey)
        )
      );
  const statusOf = async (id: number) =>
    (
      (await as.applicant.mine()).find(
        row => (row as { application: { id: number } }).application.id === id
      ) as { applicantStatus: { code: string; headlineAr: string } } | undefined
    )?.applicantStatus;

  it("الانقضاء: صف إيقاف واحد ومهمة إعادة تحقق واحدة ولو شُغّلت المهمة مرتين، والأهلية والمحاور كما هي، والعبارة «حان موعد إعادة التحقق»", async () => {
    const { id, decision, app } = await approvedGrant();
    const end = decision.entitlementEnd!;
    expect(end).toBeInstanceOf(Date);
    // آخر يوم مشمول (مساءً بتوقيت الرياض): لا انقضاء بعد.
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, 0, 23)))).toMatchObject({
      processedCount: 0,
    });
    expect(await suspensionsOf(id)).toEqual([]);
    expect(await reverificationTasksOf(id)).toEqual([]);

    const ended = riyadhInstant(end, 1, 0);
    expect(await runPeriodicReverification(jobCtx(ended))).toMatchObject({ processedCount: 1 });
    expect(await runPeriodicReverification(jobCtx(ended))).toMatchObject({ processedCount: 0 });
    expect(
      await runPeriodicReverification(jobCtx(new Date(ended.getTime() + 3 * DAY)))
    ).toMatchObject({ processedCount: 0 });

    const suspensions = await suspensionsOf(id);
    expect(suspensions).toHaveLength(1);
    expect(suspensions[0]).toMatchObject({
      decisionId: decision.id,
      reason: "entitlement_ended",
      raisedByUserId: null,
      activeKey: String(id),
      liftedAt: null,
    });
    expect(suspensions[0].raisedAt.getTime()).toBe(Math.floor(ended.getTime() / 1000) * 1000);
    const tasks = await reverificationTasksOf(id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      effectKey: effectTaskKeys.reverification(decision.id),
      createdByUserId: null,
      blocksDecision: 1,
      strength: "mandatory",
      priority: "high",
      status: "open",
      title: REVERIFICATION_TASK_TITLE_AR,
      assignedToUserId: app.assignedCaseWorkerId,
    });
    expect(app.assignedCaseWorkerId).toBe(seed.users.researcher);
    // التعليمات ثابتة بلا بيانات المتقدم (لا دخل ولا صحة).
    expect(tasks[0].instructions).toBe(REVERIFICATION_TASK_INSTRUCTIONS_AR);
    expect(`${tasks[0].title} ${tasks[0].instructions}`).not.toMatch(
      /1000|rent|healthy|monthlyIncome/
    );

    // حدث واحد بمفتاح النظام، والإشعار للباحث بالقالب المستقل.
    const events = await eventsOf(id, "entitlement_ended");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      idempotencyActor: "system",
      idempotencyKey: systemIdempotencyKey("periodic", decision.id, "ended"),
      actorRole: "system",
      actorUserId: null,
      visibility: "staff",
    });
    expect(events[0].axesAfter).toEqual(events[0].axesBefore);
    const notes = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, id),
          eq(userNotifications.kind, "entitlement_ended_staff")
        )
      );
    expect(notes.map(note => note.recipientUserId)).toEqual([seed.users.researcher]);

    // الأهلية والمحاور والقرار الساري كما هي، ولا سبب توقف.
    const after = await fx.appRow(id);
    expect(axesFromRow(after)).toEqual(axesFromRow(app));
    expect(after).toMatchObject({
      eligibilityStatus: app.eligibilityStatus,
      currentDecisionId: decision.id,
      stopReasonCode: app.stopReasonCode,
      state: app.state,
    });
    expect(await statusOf(id)).toMatchObject({
      code: "reverification_due",
      headlineAr: expect.stringContaining("حان موعد إعادة التحقق"),
    });
  });

  it("reverificationLeadDays = null: لا مهمة مبكرة، والانقضاء يُنشئ إيقافًا واحدًا ومهمة واحدة؛ وقيمة معرّفة: مهمة مبكرة واحدة بـ effectKey، والانقضاء بعدها لا يُنشئ ثانية", async () => {
    // null: قبل الانقضاء بيوم، وقبل الانقضاء بسنة تقريبًا، لا مهمة.
    const plain = await approvedGrant({ months: 12, reverificationLeadDays: null });
    const plainEnd = plain.decision.entitlementEnd!;
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(plainEnd, -1)))).toMatchObject({
      processedCount: 0,
    });
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(plainEnd, -300)))).toMatchObject({
      processedCount: 0,
    });
    expect(await reverificationTasksOf(plain.id)).toEqual([]);
    expect(await eventsOf(plain.id, "reverification_due")).toEqual([]);
    await runPeriodicReverification(jobCtx(riyadhInstant(plainEnd, 1)));
    await runPeriodicReverification(jobCtx(riyadhInstant(plainEnd, 1)));
    expect(await suspensionsOf(plain.id)).toHaveLength(1);
    expect(await reverificationTasksOf(plain.id)).toMatchObject([
      {
        createdByUserId: null,
        blocksDecision: 1,
        effectKey: effectTaskKeys.reverification(plain.decision.id),
      },
    ]);

    // 30 يومًا: قبل الموعد المبكر بيوم لا شيء، وفي يومه مهمة واحدة وإشعار «حان موعد إعادة التحقق»، ولو شُغّلت مرتين.
    const early = await approvedGrant({ months: 12, reverificationLeadDays: 30 });
    const end = early.decision.entitlementEnd!;
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, -31)))).toMatchObject({
      processedCount: 0,
    });
    expect(await reverificationTasksOf(early.id)).toEqual([]);
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, -30)))).toMatchObject({
      processedCount: 1,
    });
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, -30)))).toMatchObject({
      processedCount: 0,
    });
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, -5)))).toMatchObject({
      processedCount: 0,
    });
    const earlyTasks = await reverificationTasksOf(early.id);
    expect(earlyTasks).toMatchObject([
      {
        effectKey: effectTaskKeys.reverification(early.decision.id),
        createdByUserId: null,
        blocksDecision: 1,
        strength: "mandatory",
        priority: "high",
        assignedToUserId: seed.users.researcher,
      },
    ]);
    const dueEvents = await eventsOf(early.id, "reverification_due");
    expect(dueEvents).toHaveLength(1);
    expect(dueEvents[0]).toMatchObject({
      idempotencyKey: systemIdempotencyKey("periodic", early.decision.id, "due"),
      visibility: "staff",
    });
    expect(dueEvents[0].axesAfter).toEqual(dueEvents[0].axesBefore);
    const dueNotes = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, early.id),
          eq(userNotifications.kind, "reverification_due")
        )
      );
    expect(dueNotes.map(note => [note.recipientUserId, note.dedupeKey])).toEqual([
      [seed.users.researcher, `periodic:${early.decision.id}:due:${seed.users.researcher}`],
    ]);
    // المهلة المسبقة لا تُوقف المنحة.
    expect(await suspensionsOf(early.id)).toEqual([]);
    expect((await statusOf(early.id))?.code).not.toBe("reverification_due");

    // الانقضاء بعدها: إيقاف واحد، والمهمة نفسها لا ثانية.
    expect(await runPeriodicReverification(jobCtx(riyadhInstant(end, 1)))).toMatchObject({
      processedCount: 1,
    });
    expect(await suspensionsOf(early.id)).toHaveLength(1);
    expect((await reverificationTasksOf(early.id)).map(task => task.id)).toEqual([
      earlyTasks[0].id,
    ]);
  });

  it("القرار البديل بعد إعادة الفتح والدراسة يرفع العلامة، ولا تعود المهمة فتوقف القرار البديل الجديد قبل انقضائه", async () => {
    const { id, decision } = await approvedGrant();
    const end = decision.entitlementEnd!;
    await runPeriodicReverification(jobCtx(riyadhInstant(end, 1)));
    expect(await suspensionsOf(id)).toMatchObject([{ activeKey: String(id), liftedAt: null }]);
    const [task] = await reverificationTasksOf(id);

    // إعادة التحقق لطلب محسوم تمر بإعادة الفتح (T22)، ثم الدراسة، ثم القرار البديل.
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "حان موعد إعادة التحقق الدوري بعد انقضاء مدة الاستحقاق.",
      idempotencyKey: key(),
    });
    // المهمة الحاجبة (blocksDecision = 1) تُغلق بنتيجة موثقة قبل القرار.
    await caller(seed.users.researcher, ["researcher"]).casework.updateTask({
      taskId: task.id,
      status: "completed",
      resultNote: "أُعيد التحقق من البيانات والمستندات مع المتقدم.",
      idempotencyKey: key(),
    });
    await as.researcher.verify({
      applicationId: id,
      verifiedData: (await fx.appRow(id)).applicantData as Record<string, unknown>,
      note: STUDY_NOTE,
      documentChecks: [],
      idempotencyKey: key(),
    });
    expect(await suspensionsOf(id)).toMatchObject([{ activeKey: String(id) }]);
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد بديل بعد إعادة التحقق الدوري.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const [replacement] = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, id))
      .orderBy(desc(applicationDecisions.id))
      .limit(1);
    expect(replacement).toMatchObject({ supersedesDecisionId: decision.id });
    expect(await suspensionsOf(id)).toMatchObject([
      { activeKey: null, liftedAt: expect.any(Date), liftedByUserId: seed.users.committee_chair },
    ]);
    expect((await statusOf(id))?.code).not.toBe("reverification_due");
    // القرار الأصل لم يعد ساريًا، والقرار البديل لم تنقضِ مدته الآن: لا إيقاف ثانٍ ولا مهمة ثانية.
    expect(await runPeriodicReverification(jobCtx(new Date()))).toMatchObject({
      processedCount: 0,
    });
    expect(await suspensionsOf(id)).toHaveLength(1);
    expect(await reverificationTasksOf(id)).toHaveLength(1);
  });

  it("entitlementEndDefinedCheck وentitlement_ended: القرار الساري وحده بمدة معرّفة، وتكرار المعالج بعلامة سارية لا يكتب صفًا ثانيًا (suspensionId = null)", async () => {
    const { id, decision } = await approvedGrant();
    const locked = async (): Promise<LockedApplication> => {
      const row = await fx.appRow(id);
      return { ...row, axes: axesFromRow(row) } as LockedApplication;
    };
    const check = async (input: unknown) =>
      entitlementEndDefinedCheck({
        tx: t.db,
        app: await locked(),
        axes: (await locked()).axes,
        actor: systemContext("periodic_reverification"),
        card: {} as EntryCheckContext["card"],
        input,
        now: new Date(),
        config: {} as EntryCheckContext["config"],
      });
    await expect(check({ decisionId: decision.id })).resolves.toEqual({ ok: true });
    await expect(check({ decisionId: decision.id + 1000 })).resolves.toMatchObject({
      ok: false,
      stops: ["invalid_from_state"],
    });
    await expect(check({})).resolves.toMatchObject({ ok: false, stops: ["invalid_from_state"] });
    // قرار بلا مدة (النسخ القائمة): يفشل مغلقًا.
    await t.db
      .update(applicationDecisions)
      .set({ entitlementEnd: null })
      .where(eq(applicationDecisions.id, decision.id));
    await expect(check({ decisionId: decision.id })).resolves.toMatchObject({
      ok: false,
      stops: ["invalid_from_state"],
      message: expect.stringMatching(/[؀-ۿ]/),
    });
    await t.db
      .update(applicationDecisions)
      .set({ entitlementEnd: decision.entitlementEnd })
      .where(eq(applicationDecisions.id, decision.id));

    // قبل الانقضاء يرفض المنفّذ الخطوة (لا إيقاف مبكر بيد أي مستدعٍ).
    const run = (now: Date, idempotencyKey: string) =>
      runTransitions(systemContext("periodic_reverification"), {
        applicationId: id,
        idempotencyKey,
        now,
        steps: [step("entitlement_ended", { decisionId: decision.id }, entitlementEndedHandler)],
      });
    const early = await run(
      riyadhInstant(decision.entitlementEnd!, 0),
      systemIdempotencyKey("test", id, "early")
    ).then(
      () => null,
      (error: unknown) => error
    );
    expect(workflowCauseOf(early)?.stops).toEqual(["invalid_from_state"]);
    expect(await suspensionsOf(id)).toEqual([]);
    const first = await run(
      riyadhInstant(decision.entitlementEnd!, 1),
      systemIdempotencyKey("test", id, "a")
    );
    const second = await run(
      riyadhInstant(decision.entitlementEnd!, 2),
      systemIdempotencyKey("test", id, "b")
    );
    const suspensions = await suspensionsOf(id);
    expect(suspensions).toHaveLength(1);
    expect(first.at(-1)?.result).toMatchObject({
      suspensionId: suspensions[0].id,
      taskId: expect.any(Number),
    });
    expect(second.at(-1)?.result).toMatchObject({
      suspensionId: null,
      taskId: (first.at(-1)?.result as { taskId: number }).taskId,
    });
    expect(await reverificationTasksOf(id)).toHaveLength(1);
  });

  it("applications.grantSuspensions: الباحث وصاحب الاعتماد والمدقق، والمالية على منحة معتمدة فقط (FORBIDDEN لغيرها)، واللجنة لا تصل، وIDOR", async () => {
    const { id, decision } = await approvedGrant();
    await runPeriodicReverification(jobCtx(riyadhInstant(decision.entitlementEnd!, 1)));
    const expected = [
      {
        id: expect.any(Number),
        decisionId: decision.id,
        reason: "entitlement_ended",
        raisedAt: expect.any(Date),
        liftedAt: null,
        note: null,
        active: true,
      },
    ];
    for (const [userId, roles] of [
      [seed.users.researcher, ["researcher"]],
      [seed.users.approval_authority, ["approval_authority"]],
      [seed.users.auditor, ["auditor"]],
      [seed.users.finance, ["finance"]],
    ] as Array<[number, Role[]]>) {
      const rows = await caller(userId, roles).applications.grantSuspensions({ applicationId: id });
      expect(rows, roles.join()).toEqual(expected);
      // لا هوية من رفعها أو رفعها، ولا activeKey.
      expect(Object.keys(rows[0]).sort()).toEqual([
        "active",
        "decisionId",
        "id",
        "liftedAt",
        "note",
        "raisedAt",
        "reason",
      ]);
    }
    // المالية على طلب منحته غير معتمدة (رفض): FORBIDDEN، ومعرّف غير موجود NOT_FOUND.
    const rejected = await fx.submitVerified();
    const { roundId } = await fx.closedRound(rejected, { category: "minority" });
    await as.chair.decide({
      applicationId: rejected,
      roundId,
      result: "rejected",
      decisionReason: "رفض موثق على نتيجة الجولة.",
      applicantReasonAr: APPLICANT_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const finance = caller(seed.users.finance, ["finance"]);
    await expect(
      finance.applications.grantSuspensions({ applicationId: rejected })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(seed.users.researcher, ["researcher"]).applications.grantSuspensions({
        applicationId: rejected,
      })
    ).resolves.toEqual([]);
    await expect(
      finance.applications.grantSuspensions({ applicationId: 99_999_999 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    // بعد إعادة الفتح تُلغى المنحة، فلا تصل المالية.
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "حان موعد إعادة التحقق الدوري بعد انقضاء مدة الاستحقاق.",
      idempotencyKey: key(),
    });
    await expect(
      finance.applications.grantSuspensions({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // اللجنة والمتقدم بلا صلاحية القراءة هذه.
    await expect(
      caller(seed.users.committee_chair, ["committee_chair"]).applications.grantSuspensions({
        applicationId: id,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(seed.users.committee_member, ["committee_member"]).applications.grantSuspensions({
        applicationId: id,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as.applicant.grantSuspensions({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // الموظف الطرف في الطلب (صاحبه) لا يقرؤه بنطاق الموظف (القاعدة 1).
    await t.db
      .update(supportApplications)
      .set({ applicantUserId: seed.users.researcher2 })
      .where(eq(supportApplications.id, id));
    await expect(
      caller(seed.users.researcher2, ["researcher"]).applications.grantSuspensions({
        applicationId: id,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
