/**
 * «مصير الطلبات القائمة» فعلي عند إيقاف القبول، على MySQL حقيقية (TEST_MYSQL_REQUIRED=1).
 *  - «تُعاد الدراسة على النسخة التالية» (الافتراضي): الطلب غير المحسوم ينتظر النسخة التالية (لا إحالة ولا قرار، ويستمر جمع الوقائع)، ثم
 *    ينتقل إليها بخطوة T31 ويُقرأ بشروطها، ويُلغى ملف العرض والتصويت المفتوح عليه، وتُلغى مهام شروط النسخة القديمة.
 *  - المحسوم (ولو أُعيد فتحه) والمسحوب والمسودة لا تُلمس، و«تستمر» كما كانت.
 *  - تكرار التشغيل والتشغيل المتزامن يعطيان انتقالًا واحدًا، والنسخة المجدولة لا يُنقل إليها قبل سريانها.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import { STOP_REASONS } from "@shared/workflow/stopReasons";
import { APPLICANT_EVENT_MESSAGES } from "@shared/workflow/notificationTemplates";
import {
  applicationDecisions,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  caseStudyTasks,
  committees,
  committeeVotes,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { appRouter } from "../routers";
import { applicantStatusFor } from "../routers/workflow";
import { activateEffectiveVersion, lockSupportType } from "../jobs/activateScheduledVersions";
import { runMoveToSuccessorVersion } from "../jobs/moveToSuccessorVersion";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { step, systemContext, workflowCauseOf, type LockedApplication } from "./contract";
import { runTransitions } from "./executor";
import {
  moveApplicationsToSuccessor,
  moveToSuccessorSteps,
  versionMoveIdempotencyKey,
  versionTransitionView,
} from "./versionMove";

function context(id: number, roles: Role[]): TrpcContext {
  const now = new Date();
  return {
    user: {
      id,
      openId: `vm-${id}`,
      name: "موظف",
      email: null,
      loginMethod: "password",
      role: "staff",
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: { headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } as TrpcContext;
}
type Caller = Record<string, Record<string, (input: unknown) => Promise<any>>>;
const wholeSecond = (offsetMs = 0) => new Date(Math.floor((Date.now() + offsetMs) / 1000) * 1000);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const DATA = {
  fullName: "متقدم",
  monthlyIncome: 2500,
  dependents: 6,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "chronic",
};

describeWithMysql("مصير الطلبات القائمة عند إيقاف القبول", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let researcher: Caller;
  let authority: Caller;
  let committeeId: number;

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    researcher = appRouter.createCaller(
      context(seed.users.researcher, ["researcher"])
    ) as unknown as Caller;
    authority = appRouter.createCaller(
      context(seed.users.approval_authority, ["approval_authority"])
    ) as unknown as Caller;
    committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
  });

  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const versionRow = async (id: number) =>
    (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, id))
    )[0];
  const eventsOf = async (id: number, eventType: string) =>
    database.db
      .select()
      .from(applicationEvents)
      .where(
        and(eq(applicationEvents.applicationId, id), eq(applicationEvents.eventType, eventType))
      );
  const locked = async (id: number): Promise<LockedApplication> => {
    const row = await appRow(id);
    return { ...row, axes: axesFromRow(row) } as LockedApplication;
  };

  /** طلب على نسخة البذرة بمحاور معطاة، وتقييم ملتزم على مراجعة بياناته. */
  async function application(axes: Partial<typeof supportApplications.$inferInsert> = {}) {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `VM-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: DATA,
      verifiedData: DATA,
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "not_required",
      state: "ready_for_committee",
      assignedCaseWorkerId: seed.users.researcher,
      submittedAt: wholeSecond(-2 * DAY),
      versionSelectionRule: "submitted_at",
      versionReferenceDate: wholeSecond(-2 * DAY),
      versionPinnedAt: wholeSecond(-2 * DAY),
      stateVersion: 1,
      ...axes,
    });
    const id = Number(created[0].insertId);
    await database.raw.query(
      "INSERT INTO application_evaluations (applicationId, policyVersionId, dataSnapshot, factorResults, totalScore, outcome, explanation, isPreliminary, dataRevision, changeKind) VALUES (?, ?, '{}', '[]', 70, 'eligible', 'تقييم', 0, 0, 'initial')",
      [id, seed.policyVersionId]
    );
    return id;
  }

  /** إيقاف القبول على نسخة البذرة بمصير معطى (null = بلا مصير محفوظ، فالافتراضي). */
  const suspendSeed = (disposition: "reassess_on_successor" | "continue_on_version" | null) =>
    database.db
      .update(criteriaPolicyVersions)
      .set({
        intakeSuspendedAt: wholeSecond(-MINUTE),
        intakeSuspendedByUserId: seed.users.approval_authority,
        intakeSuspensionNote: "مراجعة الشروط",
        existingFilesDisposition: disposition,
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));

  /** نشر النسخة التالية كما يفعل criteria.publish: نهاية البذرة = بداية التالية، ثم التفعيل (activateEffectiveVersion) إن سرت. */
  async function publishSuccessor(from: Date) {
    const [base] = await database.db
      .select()
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const created = await database.db.insert(criteriaPolicyVersions).values({
      policyId: base.policyId,
      versionNumber: 2,
      status: "published",
      effectiveFrom: from,
      publishedAt: wholeSecond(),
      fieldSchema: base.fieldSchema,
      ruleSchema: base.ruleSchema,
      explanationSchema: { summary: "النسخة الثانية" },
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      changeSummary: "شروط جديدة",
    });
    const successorId = Number(created[0].insertId);
    await database.db
      .update(criteriaPolicyVersions)
      .set({ effectiveTo: from })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await activate(wholeSecond());
    return successorId;
  }
  const activate = (now: Date) =>
    database.db.transaction(async tx => {
      await lockSupportType(tx, seed.supportTypeId);
      await activateEffectiveVersion(tx, seed.supportTypeId, now, null);
    });
  const runJob = (now = wholeSecond()) =>
    runMoveToSuccessorVersion({
      db: database.db,
      now,
      batchLimit: 200,
      beat: 1,
      runId: 1,
      env: {},
      log: () => undefined,
    });

  it("بلا نسخة تالية: الطلب غير المحسوم ينتظر؛ تتوقف الإحالة بـ awaiting_successor_version، وتبقى قراءة الشروط متاحة، ويرى المتقدم عبارة الانتظار", async () => {
    const id = await application();
    await suspendSeed(null);
    expect(
      await moveApplicationsToSuccessor(database.db, { now: wholeSecond(), limit: 50 })
    ).toMatchObject({ moved: 0, candidates: 0 });
    expect(await versionTransitionView(database.db, await appRow(id), wholeSecond())).toMatchObject(
      { kind: "waiting", messageAr: STOP_REASONS.awaiting_successor_version.staffMessageAr }
    );

    const refer = await runTransitions(context(seed.users.researcher, ["researcher"]), {
      applicationId: id,
      idempotencyKey: randomUUID(),
      steps: [
        step("refer_to_committee", { recommendationText: "توصية" } as never, async () => ({})),
      ],
    }).catch(error => error);
    expect(workflowCauseOf(refer)?.stops).toContain("awaiting_successor_version");

    // جمع الوقائع مستمر: T12 تمر على نسخة الطلب نفسها.
    await researcher.casework.applyPolicyFacts({
      applicationId: id,
      note: "قراءة الشروط أثناء الانتظار",
      idempotencyKey: randomUUID(),
    });
    expect((await appRow(id)).selectedPolicyVersionId).toBe(seed.policyVersionId);

    const status = await applicantStatusFor(database.db, await locked(id));
    expect(status.detailAr).toBe(STOP_REASONS.awaiting_successor_version.applicantMessageAr);
  });

  it("بعد نشر النسخة التالية: ينتقل الطلب إليها ويُقرأ بها، ويُلغى ما أنشأته شروط القديمة، ويُشعَر المتقدم والباحث، وتبقى التقييمات السابقة", async () => {
    const id = await application();
    await database.db.insert(caseStudyTasks).values([
      {
        applicationId: id,
        effectKey: `missing-factor:${seed.policyVersionId}:income`,
        taskType: "verify_fact",
        title: "استكمال معلومة",
        instructions: "من شروط النسخة القديمة",
        status: "open",
      },
      {
        applicationId: id,
        taskType: "follow_up",
        title: "مهمة يدوية",
        instructions: "يدوية",
        status: "open",
      },
    ]);
    await database.db.insert(applicationEvidence).values({
      applicationId: id,
      evidenceType: "policy_effect",
      title: "دليل من النسخة القديمة",
      externalReference: `rule-effect:${seed.policyVersionId}:income:evidence_request`,
      state: "requested",
    });
    await suspendSeed("reassess_on_successor");
    const before = await appRow(id);
    const evaluationsBefore = (
      await database.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
    ).length;
    const successorId = await publishSuccessor(wholeSecond(-5000));

    expect(await versionTransitionView(database.db, before, wholeSecond())).toMatchObject({
      kind: "move_pending",
    });
    // قبل النقل لا يُقرأ الطلب بالنسخة القديمة.
    const early = await researcher.casework
      .applyPolicyFacts({
        applicationId: id,
        note: "قراءة قبل النقل",
        idempotencyKey: randomUUID(),
      })
      .catch((error: unknown) => error);
    expect(workflowCauseOf(early)?.stops).toContain("version_move_pending");

    expect(
      await moveApplicationsToSuccessor(database.db, { now: wholeSecond(), limit: 50 })
    ).toMatchObject({ moved: 1, failures: [] });
    const row = await appRow(id);
    expect(row).toMatchObject({
      selectedPolicyVersionId: successorId,
      eligibilityStatus: "undetermined",
      verificationStatus: "in_progress",
      dataRevision: before.dataRevision + 1,
      stateVersion: before.stateVersion + 1,
    });
    // التاريخ المرجعي لا يتغير (المدد إلى تاريخ التقديم)، والتثبيت على النسخة الجديدة الآن.
    expect(row.versionReferenceDate?.getTime()).toBe(before.versionReferenceDate?.getTime());
    expect(row.versionPinnedAt!.getTime()).toBeGreaterThan(before.versionPinnedAt!.getTime());
    const [event] = await eventsOf(id, "version_moved");
    expect(event).toMatchObject({
      transitionKey: "move_to_successor_version",
      visibility: "applicant",
      applicantMessage: APPLICANT_EVENT_MESSAGES.version_moved,
      policyVersionId: successorId,
      actorRole: "system",
    });
    expect(event.metadata).toMatchObject({
      fromVersionId: seed.policyVersionId,
      toVersionId: successorId,
    });
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, id));
    expect(notes.map(note => [note.kind, note.recipientUserId]).sort()).toEqual(
      [
        ["version_moved", seed.users.applicant],
        ["version_moved_staff", seed.users.researcher],
      ].sort()
    );
    const tasks = await database.db
      .select()
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, id));
    expect(tasks.find(task => task.effectKey?.startsWith("missing-factor:"))?.status).toBe(
      "cancelled"
    );
    expect(tasks.find(task => task.title === "مهمة يدوية")?.status).toBe("open");
    expect(
      (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.applicationId, id))
      ).length
    ).toBe(evaluationsBefore);
    expect(await versionTransitionView(database.db, row, wholeSecond())).toMatchObject({
      kind: "moved",
    });

    // يُقرأ على النسخة الجديدة: T12 تقيّم عليها، والدليل القديم المطلوب لا يحجب، ومهامها بمفاتيح النسخة الجديدة.
    await database.db
      .update(caseStudyTasks)
      .set({ status: "completed" })
      .where(and(eq(caseStudyTasks.applicationId, id), eq(caseStudyTasks.title, "مهمة يدوية")));
    await researcher.casework.applyPolicyFacts({
      applicationId: id,
      note: "قراءة الشروط على النسخة الجديدة",
      idempotencyKey: randomUUID(),
    });
    const [latest] = (
      await database.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
    ).sort((a, b) => b.id - a.id);
    expect(latest.policyVersionId).toBe(successorId);
    const keys = (
      await database.db
        .select({ effectKey: caseStudyTasks.effectKey, status: caseStudyTasks.status })
        .from(caseStudyTasks)
        .where(eq(caseStudyTasks.applicationId, id))
    )
      .filter(task => task.status === "open")
      .map(task => task.effectKey ?? "");
    expect(keys.every(key => !key.includes(`:${seed.policyVersionId}:`))).toBe(true);
    const after = await appRow(id);
    expect(after.eligibilityStatus).not.toBe("undetermined");
    expect(after.stopReasonCode).not.toBe("evidence_pending");
    expect(await versionTransitionView(database.db, after, wholeSecond())).toEqual({
      kind: "none",
    });
  });

  it("طلب في التصويت المفتوح: تُلغى الجولة وتُبطل الأصوات، ويُنسخ ملف العرض، وتصير المداولة «تحتاج إعادة عرض»", async () => {
    const id = await application({
      deliberationStatus: "awaiting_vote",
      state: "committee_voting",
    });
    const [evaluation] = await database.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, id));
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      evaluationId: evaluation.id,
      dataRevision: 0,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      contentHash: "a".repeat(64),
    });
    const packageId = Number(pkg[0].insertId);
    const round = await database.db.insert(deliberationRounds).values({
      applicationId: id,
      roundNumber: 1,
      committeeId,
      packageId,
      status: "open",
      openKey: String(id),
      votePolicySnapshot: {},
      memberSnapshot: [
        { userId: seed.users.committee_chair, memberRole: "chair" },
        { userId: seed.users.committee_member, memberRole: "member" },
      ],
      councilSize: 2,
      openedByUserId: seed.users.committee_chair,
      openedAt: wholeSecond(),
    });
    const roundId = Number(round[0].insertId);
    await database.db.insert(committeeVotes).values({
      roundId,
      packageId,
      voterUserId: seed.users.committee_member,
      value: "approve",
      castAt: wholeSecond(),
      activeKey: `${roundId}:${seed.users.committee_member}`,
    });
    await suspendSeed("reassess_on_successor");
    await publishSuccessor(wholeSecond(-5000));

    expect((await runJob()).processedCount).toBe(1);
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "needs_represent",
      verificationStatus: "in_progress",
      eligibilityStatus: "undetermined",
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, roundId))
      )[0]
    ).toMatchObject({ status: "voided", voidedReason: "package_superseded", openKey: null });
    expect(
      (
        await database.db.select().from(committeeVotes).where(eq(committeeVotes.roundId, roundId))
      )[0]
    ).toMatchObject({ invalidationReason: "package_superseded", activeKey: null });
    expect(
      (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, packageId))
      )[0].supersededReason
    ).toBe("forced:policy_version_moved");
    expect(await eventsOf(id, "package_invalidated")).toHaveLength(1);
  });

  it("لا يُنقل: المحسوم، والذي صدر فيه قرار ثم أُعيد فتحه، والمسحوب، والمسودة؛ والمغلق إداريًا يُنقل", async () => {
    const decided = await application({
      requestStatus: "decided",
      deliberationStatus: "concluded",
      state: "approved",
    });
    const reopened = await application();
    for (const applicationId of [decided, reopened])
      await database.db.insert(applicationDecisions).values({
        applicationId,
        policyVersionId: seed.policyVersionId,
        result: "approved",
        decisionReason: "قرار سابق",
        decidedByUserId: seed.users.approval_authority,
      });
    const withdrawn = await application({
      requestStatus: "withdrawn",
      verificationStatus: "in_progress",
      state: "closed",
    });
    const draft = await application({
      requestStatus: "draft",
      verificationStatus: "not_started",
      eligibilityStatus: "undetermined",
      state: "draft",
    });
    const closed = await application({
      requestStatus: "administratively_closed",
      verificationStatus: "incomplete",
      eligibilityStatus: "undetermined",
      state: "closed",
      stopReasonCode: "completion_timeout",
    });
    await suspendSeed("reassess_on_successor");
    const successorId = await publishSuccessor(wholeSecond(-5000));

    const outcome = await moveApplicationsToSuccessor(database.db, {
      now: wholeSecond(),
      limit: 50,
    });
    expect(outcome).toMatchObject({ moved: 1, failures: [] });
    for (const id of [decided, reopened, withdrawn, draft]) {
      expect((await appRow(id)).selectedPolicyVersionId, String(id)).toBe(seed.policyVersionId);
      expect(await eventsOf(id, "version_moved")).toHaveLength(0);
    }
    expect(await appRow(closed)).toMatchObject({
      selectedPolicyVersionId: successorId,
      requestStatus: "administratively_closed",
      verificationStatus: "incomplete",
      stopReasonCode: "completion_timeout",
    });
  });

  it("«تستمر الطلبات القائمة على نسختها»: لا انتظار ولا انتقال، وتبقى الإحالة ممكنة على النسخة نفسها", async () => {
    const id = await application();
    await suspendSeed("continue_on_version");
    expect(await versionTransitionView(database.db, await appRow(id), wholeSecond())).toEqual({
      kind: "none",
    });
    await publishSuccessor(wholeSecond(-5000));
    expect(
      await moveApplicationsToSuccessor(database.db, { now: wholeSecond(), limit: 50 })
    ).toMatchObject({ moved: 0, candidates: 0 });
    expect((await appRow(id)).selectedPolicyVersionId).toBe(seed.policyVersionId);
    const refer = await runTransitions(context(seed.users.researcher, ["researcher"]), {
      applicationId: id,
      idempotencyKey: randomUUID(),
      steps: [
        step("refer_to_committee", { recommendationText: "توصية" } as never, async () => ({})),
      ],
    }).catch(error => error);
    expect(workflowCauseOf(refer)?.stops ?? []).not.toContain("awaiting_successor_version");
    expect((await applicantStatusFor(database.db, await locked(id))).detailAr).toBeUndefined();
  });

  it("منع التكرار: تشغيل المهمة مرتين، ومشغّلان متزامنان على الطلب نفسه، يعطيان انتقالًا واحدًا وحدثًا واحدًا", async () => {
    const id = await application();
    await suspendSeed(null);
    const successorId = await publishSuccessor(wholeSecond(-5000));
    const now = wholeSecond();
    const input = { fromVersionId: seed.policyVersionId, toVersionId: successorId };
    const run = () =>
      runTransitions(systemContext("version_move"), {
        applicationId: id,
        idempotencyKey: versionMoveIdempotencyKey(id, input),
        steps: moveToSuccessorSteps(input),
        now,
      });
    const results = await Promise.allSettled([run(), run()]);
    expect(
      results.every(result => result.status === "fulfilled"),
      JSON.stringify(
        results.map(result => (result.status === "rejected" ? String(result.reason) : "ok"))
      )
    ).toBe(true);
    expect((await runJob()).processedCount).toBe(0);
    expect((await runJob()).processedCount).toBe(0);
    expect(await eventsOf(id, "version_moved")).toHaveLength(1);
    expect((await appRow(id)).selectedPolicyVersionId).toBe(successorId);
    expect(
      await database.db
        .select()
        .from(userNotifications)
        .where(
          and(eq(userNotifications.applicationId, id), eq(userNotifications.kind, "version_moved"))
        )
    ).toHaveLength(1);
  });

  it("نسخة تالية مجدولة: لا يُنقل الطلب قبل موعد سريانها، ثم يُنقل بالتفعيل والمهمة في النبضة نفسها", async () => {
    const id = await application();
    await suspendSeed(null);
    const from = wholeSecond(2 * MINUTE);
    const successorId = await publishSuccessor(from);
    expect((await runJob()).processedCount).toBe(0);
    expect(await versionTransitionView(database.db, await appRow(id), wholeSecond())).toMatchObject(
      { kind: "waiting" }
    );
    const later = new Date(from.getTime() + 1000);
    await activate(later);
    expect((await runJob(later)).processedCount).toBe(1);
    expect((await appRow(id)).selectedPolicyVersionId).toBe(successorId);
  });

  it("قاعدة السلسلة: النسخة التالية الموقوفة هي أيضًا بمصير «تُعاد» لا يُنقل إليها، والطلب غير المثبت (completed_at) يبقى مؤقتًا بعد نقله", async () => {
    const provisional = await application({
      verificationStatus: "in_progress",
      versionSelectionRule: "completed_at",
      versionPinnedAt: null,
    });
    await suspendSeed(null);
    const successorId = await publishSuccessor(wholeSecond(-5000));
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        intakeSuspendedAt: wholeSecond(-1000),
        existingFilesDisposition: "reassess_on_successor",
      })
      .where(eq(criteriaPolicyVersions.id, successorId));
    expect(
      await moveApplicationsToSuccessor(database.db, { now: wholeSecond(), limit: 50 })
    ).toMatchObject({ moved: 0 });
    expect(
      await versionTransitionView(database.db, await appRow(provisional), wholeSecond())
    ).toMatchObject({ kind: "waiting" });
    await database.db
      .update(criteriaPolicyVersions)
      .set({ intakeSuspendedAt: null, existingFilesDisposition: null })
      .where(eq(criteriaPolicyVersions.id, successorId));
    expect(
      await moveApplicationsToSuccessor(database.db, { now: wholeSecond(), limit: 50 })
    ).toMatchObject({ moved: 1 });
    expect(await appRow(provisional)).toMatchObject({
      selectedPolicyVersionId: successorId,
      versionPinnedAt: null,
    });
  });

  it("الإيقاف بلا مصير يعطي الافتراضي، والاستئناف قبل النسخة التالية ينهي الانتظار، والاستئناف على نسخة انتهى سريانها مرفوض", async () => {
    const id = await application();
    await authority.criteria.suspendIntake({
      versionId: seed.policyVersionId,
      note: "مراجعة الشروط",
      idempotencyKey: randomUUID(),
    });
    expect((await versionRow(seed.policyVersionId)).existingFilesDisposition).toBe(
      "reassess_on_successor"
    );
    // MySQL تقرّب كسر الثانية في intakeSuspendedAt، فيُقرأ بعد ثانيتين.
    expect(
      await versionTransitionView(database.db, await appRow(id), wholeSecond(2000))
    ).toMatchObject({ kind: "waiting" });
    const resumed = await authority.criteria.resumeIntake({
      versionId: seed.policyVersionId,
      idempotencyKey: randomUUID(),
    });
    expect(resumed.message).toContain("وتكمل الطلبات القائمة دراستها عليها");
    expect(await versionTransitionView(database.db, await appRow(id), wholeSecond())).toEqual({
      kind: "none",
    });

    await authority.criteria.suspendIntake({
      versionId: seed.policyVersionId,
      note: "مراجعة الشروط مرة ثانية",
      idempotencyKey: randomUUID(),
    });
    await publishSuccessor(wholeSecond(-5000));
    await expect(
      authority.criteria.resumeIntake({
        versionId: seed.policyVersionId,
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "انتهى سريان هذه النسخة، والطلبات القائمة عليها انتقلت أو تنتقل إلى النسخة الجديدة.",
    });
  });
});
