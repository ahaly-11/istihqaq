/**
 * أساس مرحلة اللجنة على MySQL حقيقية:
 *  - مستلمو الجولة (round_members وround_chair وround_voters) وproposer_or_chair، وT14 يشعر أعضاء اللقطة غير المتنحين تلقائيًا.
 *  - المسار الرسمي لـ T18 من داخل الانتقال (HandlerResult.dataChanged): T05 في in_preparation ينسخ الحزمة في المعاملة نفسها
 *    بزيادة stateVersion واحدة، وحدث T18 بالكاتب وtriggerEventId. ومن bumpDataRevision: الجوهري T18، وغير الجوهري package_minor_divergence.
 *  - I3 يقرأ الجولات: awaiting_vote بلا جولة مفتوحة خطأ داخلي لا يُحفظ منه شيء.
 *  - نشر في منتصف ثانية لا يجعل نسختين متعاقبتين ساريتين معًا.
 *  - مصدر بيانات إعادة تقييم الحزمة (packageContent.ts).
 *  - material_change منفذ على مدخل T18 وحده (forced أو reasons)، وعقد assessDataChange مع الإلغاء المفروض.
 * يستبدل الاختبار فحوص اللجنة والقرار مؤقتًا بفحوص ناجحة (stubCheck وstubSod) ليختبر ما يخص المنفّذ وحده، ويعيدها بعد كل اختبار.
 * وassessDataChange يُغلَّف لتسجيل الاستدعاءات، ويُبدَّل في اختبارات العقد بمعالج اختبار صغير؛ واختبار «assessDataChange وT18 الحقيقيان» يجري المحرك الحقيقي.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  applicationBenefitProposals,
  applicationEvents,
  applicationFacts,
  committees,
  committeeVotes,
  criteriaPolicies,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationParticipants,
  deliberationRounds,
  supportApplications,
  supportTypes,
  userNotifications,
  userRoles,
  users,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import {
  step,
  workflowCauseOf,
  WorkflowStopError,
  type EntryCheckFn,
  type SodCheckFn,
  type TransitionHandler,
} from "./contract";
import { bumpDataRevision, lockApplication, runTransitions } from "./executor";
import { ENTRY_CHECKS, SOD_CHECKS } from "./entryChecks";
import { resolveRecipients } from "./recipients";
import { requestCompletionHandler } from "../domain/applicationLifecycle";
import { selectPolicyVersion } from "../domain/versionSelection";
import {
  packageEvaluationInput,
  packageEvaluationSource,
  reevaluateForPackage,
} from "../domain/deliberation/packageContent";
import type { DataChangeAssessment, DataChangeRequest } from "./dataChanged";

const assess = vi.hoisted(() => ({
  impl: null as null | ((request: DataChangeRequest) => Promise<DataChangeAssessment>),
  calls: [] as DataChangeRequest[],
}));
vi.mock("./dataChanged", async original => {
  const actual = await original<typeof import("./dataChanged")>();
  return {
    ...actual,
    assessDataChange: async (request: DataChangeRequest) => {
      assess.calls.push(request);
      return assess.impl ? assess.impl(request) : actual.assessDataChange(request);
    },
  };
});

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `t-${id}`,
    name: "اختبار",
    email: null,
    loginMethod: "test",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  } as never,
  req: { headers: {} } as never,
  res: {} as never,
});
const OK: EntryCheckFn = async () => ({ ok: true });
const NO_SOD: SodCheckFn = async () => null;

describeWithMysql("أساس: المستلمون وT18 داخل الانتقال والثوابت ودقة النوافذ", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let committeeId: number;
  let member2: number;
  const entryChecks = ENTRY_CHECKS as unknown as Record<string, EntryCheckFn>;
  const sodChecks = SOD_CHECKS as unknown as Record<string, SodCheckFn>;
  const savedChecks = new Map<string, EntryCheckFn>();
  const savedSod = new Map<string, SodCheckFn>();
  const stubCheck = (key: string) => {
    if (!savedChecks.has(key)) savedChecks.set(key, entryChecks[key]);
    entryChecks[key] = OK;
  };
  const stubSod = (key: string) => {
    if (!savedSod.has(key)) savedSod.set(key, sodChecks[key]);
    sodChecks[key] = NO_SOD;
  };

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
    const created = await database.db.insert(users).values({
      openId: `round_member2_${randomUUID().slice(0, 8)}`,
      name: "عضو ثانٍ",
      role: "staff",
      loginMethod: "password",
    });
    member2 = Number(created[0].insertId);
    await database.db
      .insert(userRoles)
      .values({ userId: member2, role: "committee_member", grantedByUserId: null });
    assess.impl = null;
    assess.calls = [];
  });
  afterEach(() => {
    for (const [key, fn] of savedChecks) entryChecks[key] = fn;
    for (const [key, fn] of savedSod) sodChecks[key] = fn;
    savedChecks.clear();
    savedSod.clear();
  });

  const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
  /** طلب مقدَّم بتحقق مكتمل في in_preparation (أو مداولة أخرى)، وتقييم وحزمة. */
  async function preparedApplication(
    deliberation: "in_preparation" | "not_required" = "in_preparation"
  ) {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `W2P-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
      verifiedData: { fullName: "متقدم", monthlyIncome: 1000 },
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: deliberation,
      state: "ready_for_committee",
      assignedCaseWorkerId: seed.users.researcher,
      submittedAt: now(),
      stateVersion: 1,
    });
    const id = Number(created[0].insertId);
    const evaluation = await database.raw.query(
      "INSERT INTO application_evaluations (applicationId, policyVersionId, dataSnapshot, factorResults, totalScore, outcome, explanation, isPreliminary, dataRevision, changeKind) VALUES (?, ?, '{}', '[]', 70, 'eligible', 'تقييم', 0, 0, 'initial')",
      [id, seed.policyVersionId]
    );
    const evaluationId = Number((evaluation[0] as { insertId: number }).insertId);
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      evaluationId,
      dataRevision: 0,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      contentHash: "a".repeat(64),
    });
    return { id, packageId: Number(pkg[0].insertId), evaluationId };
  }
  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const eventsOf = async (id: number) =>
    (
      await database.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, id))
    ).sort((a, b) => a.id - b.id);
  const snapshotOf = () => [
    { userId: seed.users.committee_chair, memberRole: "chair" },
    { userId: seed.users.committee_member, memberRole: "member" },
    { userId: seed.users.chair2, memberRole: "member" },
    { userId: member2, memberRole: "member" },
    { userId: seed.users.approval_authority, memberRole: "member" },
  ];
  const insertRound = async (
    applicationId: number,
    packageId: number,
    status: "open" | "closed" | "voided",
    roundNumber = 1
  ) => {
    const created = await database.db.insert(deliberationRounds).values({
      applicationId,
      roundNumber,
      committeeId,
      packageId,
      status,
      openKey: status === "open" ? String(applicationId) : null,
      votePolicySnapshot: {},
      memberSnapshot: snapshotOf(),
      councilSize: 5,
      openedByUserId: seed.users.committee_chair,
      openedAt: now(),
      ...(status === "closed"
        ? {
            closedAt: now(),
            closedByUserId: seed.users.committee_chair,
            outcome: "needs_represent" as const,
            resultCategory: "tie" as const,
          }
        : {}),
    });
    return Number(created[0].insertId);
  };
  const T14_CHECKS = [
    "latest_package_not_superseded",
    "package_data_revision_matches",
    "council_size_positive",
    "voting_policy_complete",
    "version_pinned",
  ];

  it("T14 يشعر أعضاء اللقطة غير المتنحين تلقائيًا (عدا الفاعل ومن لا يحمل دور تصويت)، والجولة المفتوحة تحقق I3", async () => {
    T14_CHECKS.forEach(stubCheck);
    stubSod("session_manager");
    const { id, packageId } = await preparedApplication();
    const chair = ctxFor(seed.users.committee_chair, ["committee_chair"]);
    const openVoting: TransitionHandler<"open_voting"> = async ({ tx }) => {
      const round = await tx.insert(deliberationRounds).values({
        applicationId: id,
        roundNumber: 1,
        committeeId,
        packageId,
        status: "open",
        openKey: String(id),
        votePolicySnapshot: {},
        memberSnapshot: snapshotOf(),
        councilSize: 5,
        openedByUserId: seed.users.committee_chair,
        openedAt: now(),
      });
      const roundId = Number(round[0].insertId);
      await tx
        .insert(deliberationParticipants)
        .values({ roundId, userId: member2, recusal: "auto" });
      return { event: { message: "فُتح التصويت" }, result: { roundId, roundNumber: 1 } };
    };
    const results = await runTransitions(chair, {
      applicationId: id,
      steps: [step("open_voting", { packageId }, openVoting)],
      idempotencyKey: randomUUID(),
    });
    expect(results).toHaveLength(1);
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "awaiting_vote",
      state: "committee_voting",
      stateVersion: 2,
    });
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(
        and(eq(userNotifications.applicationId, id), eq(userNotifications.kind, "voting_opened"))
      );
    expect(notes.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.committee_member, seed.users.chair2].sort((a, b) => a - b)
    );
  });

  it("awaiting_vote بلا جولة مفتوحة يخالف I3، فلا يُحفظ شيء", async () => {
    T14_CHECKS.forEach(stubCheck);
    stubSod("session_manager");
    const { id, packageId } = await preparedApplication();
    const chair = ctxFor(seed.users.committee_chair, ["committee_chair"]);
    const noRound: TransitionHandler<"open_voting"> = async () => ({
      event: { message: "بلا جولة" },
    });
    const error = await runTransitions(chair, {
      applicationId: id,
      steps: [step("open_voting", { packageId }, noRound)],
      idempotencyKey: randomUUID(),
    }).catch(caught => caught);
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(String(error.message)).toContain("I3");
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "in_preparation",
      stateVersion: 1,
    });
    expect(await eventsOf(id)).toEqual([]);
  });

  it("round_chair وround_voters من أحدث جولة (المغلقة أو الملغاة)، وproposer_or_chair المقترح وإلا رؤساء اللجنة", async () => {
    const { id, packageId } = await preparedApplication();
    const roundId = await insertRound(id, packageId, "closed");
    await database.db.insert(committeeVotes).values([
      {
        roundId,
        packageId,
        voterUserId: seed.users.committee_member,
        value: "approve",
        castAt: now(),
        activeKey: `${roundId}:${seed.users.committee_member}:0`,
      },
      {
        roundId,
        packageId,
        voterUserId: seed.users.chair2,
        value: "reject",
        castAt: now(),
        invalidatedAt: now(),
        invalidationReason: "package_superseded",
      },
    ]);
    const app = {
      id,
      applicantUserId: seed.users.applicant,
      submittedByUserId: null,
      assignedCaseWorkerId: seed.users.researcher,
    };
    const resolve = (
      rule: Parameters<typeof resolveRecipients>[0],
      actorUserId: number | null = null
    ) =>
      resolveRecipients(rule, { tx: database.db, app, actorUserId }).then(ids =>
        [...ids].sort((a, b) => a - b)
      );
    expect(await resolve("round_chair")).toEqual([seed.users.committee_chair]);
    expect(await resolve("round_voters")).toEqual(
      [seed.users.committee_member, seed.users.chair2].sort((a, b) => a - b)
    );
    expect(await resolve("round_voters", seed.users.chair2)).toEqual([seed.users.committee_member]);
    // round_members: كل اللقطة بدور تصويت (approval_authority بلا committee.vote لا يُشعر).
    expect(await resolve("round_members")).toEqual(
      [seed.users.committee_chair, seed.users.committee_member, seed.users.chair2, member2].sort(
        (a, b) => a - b
      )
    );
    // بلا جولة: لا مستلمين.
    const other = await preparedApplication();
    expect(
      await resolveRecipients("round_chair", {
        tx: database.db,
        app: { ...app, id: other.id },
        actorUserId: null,
      })
    ).toEqual([]);

    // proposer_or_chair: منشئ أحدث اقتراح أُعيد، وإن عُطّل حسابه فرؤساء اللجنة.
    await database.db.insert(applicationBenefitProposals).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      status: "returned",
      rationale: "مبرر",
      createdByUserId: seed.users.researcher2,
      returnedAt: now(),
      returnReason: "تعديل المبلغ",
    });
    expect(await resolve("proposer_or_chair", seed.users.approval_authority)).toEqual([
      seed.users.researcher2,
    ]);
    await database.db
      .update(users)
      .set({ disabledAt: now() })
      .where(eq(users.id, seed.users.researcher2));
    expect(await resolve("proposer_or_chair", seed.users.approval_authority)).toEqual(
      [seed.users.committee_chair, seed.users.chair2].sort((a, b) => a - b)
    );
  });

  it("T05 في in_preparation يستدعي T18 في المعاملة نفسها: الحزمة منسوخة، وstateVersion يزيد مرة، وحدث T18 بالكاتب وtriggerEventId", async () => {
    // material_change منفذ (على المدخل وحده)، فلا يُستبدل: forced = true يمرره.
    const { id, packageId } = await preparedApplication();
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const invalidate: TransitionHandler<"invalidate_package"> = async ({ tx, now: at }) => {
      await tx
        .update(deliberationPackages)
        .set({ supersededAt: at, supersededReason: "material_change" })
        .where(eq(deliberationPackages.id, packageId));
      return {
        patch: { deliberation: "needs_represent" },
        event: { message: "أُلغيت الحزمة لتغيير جوهري", metadata: { packageId } },
        result: { packageId, roundId: null, forced: true },
      };
    };
    assess.impl = async request => {
      expect(request).toMatchObject({
        forceMaterial: true,
        reason: "completion_requested",
        trigger: {
          actorUserId: seed.users.researcher,
          transitionKey: "request_completion",
          eventId: null,
        },
      });
      expect(request.axes).toMatchObject({
        verification: "incomplete",
        deliberation: "in_preparation",
      });
      return {
        kind: "material",
        step: step(
          "invalidate_package",
          { reasons: ["completion_requested"], forced: true },
          invalidate
        ),
      };
    };
    const key = randomUUID();
    const items = [
      {
        code: "identity",
        labelAr: "صورة الهوية",
        howToSubmitAr: "ارفعها من صفحة الطلب",
        documentType: "identity",
      },
    ];
    const results = await runTransitions(researcher, {
      applicationId: id,
      steps: [
        step(
          "request_completion",
          { items, applicantInstructions: "أرسل صورة الهوية", internalNote: null },
          requestCompletionHandler
        ),
      ],
      idempotencyKey: key,
    });
    expect(results.map(item => item.key)).toEqual(["request_completion"]);
    expect(assess.calls).toHaveLength(1);
    expect(await appRow(id)).toMatchObject({
      verificationStatus: "incomplete",
      deliberationStatus: "needs_represent",
      stateVersion: 2,
      dataRevision: 0,
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, packageId))
      )[0]
    ).toMatchObject({ supersededReason: "material_change" });
    const events = await eventsOf(id);
    expect(
      events.map(event => [
        event.eventType,
        event.transitionKey,
        event.actorUserId,
        event.actorRole,
      ])
    ).toEqual([
      ["completion_requested", "request_completion", seed.users.researcher, "researcher"],
      ["package_invalidated", "invalidate_package", seed.users.researcher, "system"],
    ]);
    expect(events[0].idempotencyKey).toBe(key);
    expect(events[1].idempotencyKey).toBeNull();
    expect(events[1].metadata).toMatchObject({
      triggerEventId: events[0].id,
      triggerActorUserId: seed.users.researcher,
      triggerTransitionKey: "request_completion",
      systemReason: "data_changed:request_completion",
    });
    // إعادة المحاولة بالمفتاح نفسه: النتيجة المحفوظة للخطوة المطلوبة وحدها، بلا كتابة.
    const replay = await runTransitions(researcher, {
      applicationId: id,
      steps: [
        step(
          "request_completion",
          { items, applicantInstructions: "أرسل صورة الهوية", internalNote: null },
          requestCompletionHandler
        ),
      ],
      idempotencyKey: key,
    });
    expect(replay.map(item => [item.key, item.replayed])).toEqual([["request_completion", true]]);
    expect(await eventsOf(id)).toHaveLength(2);
  });

  it("T05 خارج المداولة ذات الحزمة لا يستدعي assessDataChange، والفحص الفاشل للخطوة التابعة يلغي المعاملة كلها", async () => {
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const items = [
      {
        code: "identity",
        labelAr: "صورة الهوية",
        howToSubmitAr: "ارفعها من صفحة الطلب",
        documentType: "identity",
      },
    ];
    const outside = await preparedApplication("not_required");
    await runTransitions(researcher, {
      applicationId: outside.id,
      steps: [
        step(
          "request_completion",
          { items, applicantInstructions: "أرسل", internalNote: null },
          requestCompletionHandler
        ),
      ],
      idempotencyKey: randomUUID(),
    });
    expect(assess.calls).toHaveLength(0);

    // الخطوة التابعة يرفضها معالجها (توقف): لا يُحفظ T05 أيضًا.
    const inside = await preparedApplication();
    assess.impl = async () => ({
      kind: "material",
      step: step(
        "invalidate_package",
        { reasons: ["completion_requested"], forced: true },
        async () => {
          throw new WorkflowStopError(["package_stale"], { message: "رفض اختباري" });
        }
      ),
    });
    const error = await runTransitions(researcher, {
      applicationId: inside.id,
      steps: [
        step(
          "request_completion",
          { items, applicantInstructions: "أرسل", internalNote: null },
          requestCompletionHandler
        ),
      ],
      idempotencyKey: randomUUID(),
    }).catch(caught => caught);
    expect(workflowCauseOf(error)).toMatchObject({
      stops: ["package_stale"],
      transitionKey: "invalidate_package",
    });
    expect(await appRow(inside.id)).toMatchObject({
      verificationStatus: "complete",
      deliberationStatus: "in_preparation",
      stateVersion: 1,
    });
    expect(await eventsOf(inside.id)).toEqual([]);
  });

  it("عقد assessDataChange مع الإلغاء المفروض: forced = false أو minor يُرفضان بخطأ داخلي، وmaterial_change يرفض مدخلًا بلا سبب", async () => {
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const items = [
      {
        code: "identity",
        labelAr: "صورة الهوية",
        howToSubmitAr: "ارفعها من صفحة الطلب",
        documentType: "identity",
      },
    ];
    const run = (applicationId: number) =>
      runTransitions(researcher, {
        applicationId,
        steps: [
          step(
            "request_completion",
            { items, applicantInstructions: "أرسل", internalNote: null },
            requestCompletionHandler
          ),
        ],
        idempotencyKey: randomUUID(),
      }).catch(caught => caught as { code?: string });
    const noop: TransitionHandler<"invalidate_package"> = async () => ({
      patch: { deliberation: "needs_represent" },
    });

    const first = await preparedApplication();
    assess.impl = async () => ({
      kind: "material",
      step: step("invalidate_package", { reasons: ["تغير الدخل"], forced: false }, noop),
    });
    expect(await run(first.id)).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    assess.impl = async () => ({
      kind: "minor",
      packageId: first.packageId,
      reasons: ["تغير غير جوهري"],
    });
    expect(await run(first.id)).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    assess.impl = async () => ({
      kind: "material",
      step: step("invalidate_package", { reasons: [] as unknown as [string], forced: true }, noop),
    });
    expect(await run(first.id)).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(await appRow(first.id)).toMatchObject({
      deliberationStatus: "in_preparation",
      stateVersion: 1,
    });
    expect(await eventsOf(first.id)).toEqual([]);

    // الفحص نفسه على المدخل وحده.
    const check = ENTRY_CHECKS.material_change;
    const context = {
      tx: database.db as never,
      app: null,
      axes: {} as never,
      actor: researcher,
      card: {} as never,
      now: now(),
      config: {} as never,
    };
    expect(await check({ ...context, input: { reasons: [], forced: true } })).toEqual({ ok: true });
    expect(await check({ ...context, input: { reasons: ["تغير الدخل"], forced: false } })).toEqual({
      ok: true,
    });
    expect(await check({ ...context, input: { reasons: [], forced: false } })).toMatchObject({
      ok: false,
      stops: ["package_stale"],
    });
    expect(await check({ ...context, input: {} })).toMatchObject({
      ok: false,
      stops: ["package_stale"],
    });
  });

  it("bumpDataRevision يمر بالمسار نفسه: غير الجوهري package_minor_divergence، والجوهري T18 بالكاتب وحدث الكتابة", async () => {
    const { id, packageId } = await preparedApplication();
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const cause = async () =>
      Number(
        (
          await database.db.insert(applicationEvents).values({
            applicationId: id,
            actorUserId: seed.users.researcher,
            eventType: "fact_recorded",
            message: "سُجلت حقيقة",
            visibility: "staff",
          })
        )[0].insertId
      );

    const minorCause = await cause();
    assess.impl = async request => {
      expect(request).toMatchObject({
        forceMaterial: false,
        trigger: { actorUserId: seed.users.researcher, transitionKey: null, eventId: minorCause },
      });
      expect(request.app.dataRevision).toBe(1);
      return { kind: "minor", packageId, reasons: ["تغير مستند غير مدرج"] };
    };
    await database.db.transaction(async tx =>
      bumpDataRevision(tx, await lockApplication(tx, id), researcher, { eventId: minorCause })
    );
    expect(await appRow(id)).toMatchObject({
      dataRevision: 1,
      stateVersion: 1,
      deliberationStatus: "in_preparation",
    });
    const minor = (await eventsOf(id)).find(
      event => event.eventType === "package_minor_divergence"
    )!;
    expect(minor).toMatchObject({
      actorUserId: seed.users.researcher,
      actorRole: "system",
      transitionKey: null,
      visibility: "staff",
    });
    expect(minor.metadata).toMatchObject({
      packageId,
      triggerEventId: minorCause,
      reasons: ["تغير مستند غير مدرج"],
    });

    const materialCause = await cause();
    assess.impl = async () => ({
      kind: "material",
      step: step("invalidate_package", { reasons: ["تغير الدخل"], forced: false }, async () => ({
        patch: { deliberation: "needs_represent" },
        event: { message: "أُلغيت الحزمة" },
      })),
    });
    await database.db.transaction(async tx =>
      bumpDataRevision(tx, await lockApplication(tx, id), researcher, { eventId: materialCause })
    );
    expect(await appRow(id)).toMatchObject({
      dataRevision: 2,
      stateVersion: 2,
      deliberationStatus: "needs_represent",
    });
    const invalidated = (await eventsOf(id)).find(
      event => event.eventType === "package_invalidated"
    )!;
    expect(invalidated).toMatchObject({
      actorUserId: seed.users.researcher,
      actorRole: "system",
      transitionKey: "invalidate_package",
    });
    expect(invalidated.metadata).toMatchObject({
      triggerEventId: materialCause,
      triggerActorUserId: seed.users.researcher,
      systemReason: `data_changed:${materialCause}`,
    });
  });

  it("/: إعادة تقييم الحزمة بمصدر تقييمها: verifiedData لتقييم T11، والحقائق المعتمدة لتقييم T12، على نسخة الحزمة", async () => {
    const { id, packageId, evaluationId } = await preparedApplication();
    const pkg = (
      await database.db
        .select()
        .from(deliberationPackages)
        .where(eq(deliberationPackages.id, packageId))
    )[0];
    const app = await appRow(id);
    expect(await packageEvaluationSource(database.db as never, evaluationId)).toBe("verified_data");
    expect(await packageEvaluationInput(database.db as never, app, "verified_data")).toEqual({
      fullName: "متقدم",
      monthlyIncome: 1000,
    });
    const first = await reevaluateForPackage(database.db as never, app, pkg);
    expect(first.policyVersionId).toBe(seed.policyVersionId);
    expect(first.totalScore === null || /^-?\d+\.\d{2}$/.test(first.totalScore)).toBe(true);

    await database.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      transitionKey: "apply_policy",
      message: "قراءة السياسة",
      visibility: "staff",
      evaluationId,
    });
    expect(await packageEvaluationSource(database.db as never, evaluationId)).toBe("facts");
    // حدث T13 اللاحق يحمل evaluationId الحزمة نفسه، فلا يغيّر المصدر (أول حدث يحمله هو حدث كتابة التقييم).
    await database.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "referred_to_committee",
      transitionKey: "refer_to_committee",
      message: "إحالة",
      visibility: "staff",
      evaluationId,
    });
    expect(await packageEvaluationSource(database.db as never, evaluationId)).toBe("facts");
    await database.db.insert(applicationFacts).values({
      applicationId: id,
      fieldKey: "monthlyIncome",
      fieldLabel: "الدخل الشهري",
      value: { value: 2500 },
      valueKind: "verified",
      isPolicyValue: 1,
      applicability: "applicable",
      recordedByUserId: seed.users.researcher,
    });
    expect(await packageEvaluationInput(database.db as never, app, "facts")).toMatchObject({
      fullName: "متقدم",
      monthlyIncome: 2500,
    });
  });

  it("assessDataChange وT18 الحقيقيان: T05 في in_preparation مفروض، وبلا تغيير في المحتوى package_minor_divergence، والجوهري يلغي الجولة ويبطل أصواتها وينبه الرئيس والمصوت", async () => {
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const items = [
      {
        code: "identity",
        labelAr: "صورة الهوية",
        howToSubmitAr: "ارفعها من صفحة الطلب",
        documentType: "identity",
      },
    ];
    // (أ) T05 في in_preparation: الإلغاء مفروض بلا مقارنة.
    const forced = await preparedApplication();
    await runTransitions(researcher, {
      applicationId: forced.id,
      steps: [
        step(
          "request_completion",
          { items, applicantInstructions: "أرسل صورة الهوية", internalNote: null },
          requestCompletionHandler
        ),
      ],
      idempotencyKey: randomUUID(),
    });
    expect(await appRow(forced.id)).toMatchObject({
      deliberationStatus: "needs_represent",
      verificationStatus: "incomplete",
      stateVersion: 2,
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, forced.packageId))
      )[0].supersededReason
    ).toBe("forced:completion_requested");
    const t18 = (await eventsOf(forced.id)).find(
      event => event.eventType === "package_invalidated"
    )!;
    expect(t18.metadata).toMatchObject({
      forced: true,
      reasons: ["completion_requested"],
      packageId: forced.packageId,
      triggerTransitionKey: "request_completion",
    });

    // (ب) تقييم الحزمة يطابق إعادة التقييم: زيادة المراجعة بلا تغيير في المحتوى غير جوهرية، والجولة باقية.
    const { id, packageId, evaluationId } = await preparedApplication();
    await database.db
      .update(supportApplications)
      .set({ deliberationStatus: "awaiting_vote", state: "committee_voting" })
      .where(eq(supportApplications.id, id));
    const basis = await reevaluateForPackage(database.db as never, await appRow(id), {
      policyVersionId: seed.policyVersionId,
      evaluationId,
    });
    await database.raw.query(
      "UPDATE application_evaluations SET outcome = ?, totalScore = ?, factorResults = ? WHERE id = ?",
      [basis.outcome, basis.totalScore, JSON.stringify(basis.factorResults), evaluationId]
    );
    const roundId = await insertRound(id, packageId, "open");
    await database.db.insert(committeeVotes).values({
      roundId,
      packageId,
      voterUserId: seed.users.committee_member,
      value: "approve",
      castAt: now(),
      activeKey: `${roundId}:${seed.users.committee_member}:0`,
    });
    const cause = async () =>
      Number(
        (
          await database.db.insert(applicationEvents).values({
            applicationId: id,
            actorUserId: seed.users.researcher,
            eventType: "case_fact_recorded",
            message: "سُجلت حقيقة",
            visibility: "staff",
          })
        )[0].insertId
      );
    const minorCause = await cause();
    await database.db.transaction(async tx =>
      bumpDataRevision(tx, await lockApplication(tx, id), researcher, { eventId: minorCause })
    );
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "awaiting_vote",
      dataRevision: 1,
    });
    expect(
      (await eventsOf(id)).find(event => event.eventType === "package_minor_divergence")?.metadata
    ).toMatchObject({ packageId, reasons: ["revision_only"], triggerEventId: minorCause });
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, roundId))
      )[0].status
    ).toBe("open");

    // (ج) تغيير يغيّر نتيجة التقييم: T18 بأسبابه، والجولة voided، والصوت package_superseded، والإشعار للرئيس والمصوت.
    await database.db
      .update(supportApplications)
      .set({ verifiedData: { fullName: "متقدم", monthlyIncome: 99000, dependents: 0 } })
      .where(eq(supportApplications.id, id));
    const materialCause = await cause();
    await database.db.transaction(async tx =>
      bumpDataRevision(tx, await lockApplication(tx, id), researcher, { eventId: materialCause })
    );
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "needs_represent",
      dataRevision: 2,
    });
    const invalidated = (await eventsOf(id)).find(
      event => event.eventType === "package_invalidated"
    )!;
    expect(invalidated).toMatchObject({ actorUserId: seed.users.researcher, actorRole: "system" });
    expect(invalidated.metadata).toMatchObject({
      forced: false,
      packageId,
      roundId,
      triggerEventId: materialCause,
    });
    expect((invalidated.metadata as { reasons: string[] }).reasons.length).toBeGreaterThan(0);
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, roundId))
      )[0]
    ).toMatchObject({ status: "voided", openKey: null, voidedReason: "package_superseded" });
    expect(
      (
        await database.db.select().from(committeeVotes).where(eq(committeeVotes.roundId, roundId))
      ).map(vote => [vote.value, vote.invalidationReason, vote.activeKey])
    ).toEqual([["approve", "package_superseded", null]]);
    expect(
      (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, packageId))
      )[0].supersededReason
    ).toMatch(/^material:/);
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, id),
          eq(userNotifications.kind, "round_needs_represent")
        )
      );
    expect(notes.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.committee_chair, seed.users.committee_member].sort((a, b) => a - b)
    );
  });

  it("assessDataChange يقرأ مخرجات التقييم المجمّد: تقييم حزمة مصنّف «كامل» وإعادة تقييم بلا تصنيف تغيير جوهري بسبب classification", async () => {
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const { id, packageId, evaluationId } = await preparedApplication();
    await database.db
      .update(supportApplications)
      .set({ deliberationStatus: "awaiting_vote", state: "committee_voting" })
      .where(eq(supportApplications.id, id));
    // التقييم المجمّد يطابق إعادة التقييم في كل شيء عدا مخرج التصنيف المكتوب مباشرة (المحرك قبل إضافة الجداول يعطي null).
    const basis = await reevaluateForPackage(database.db as never, await appRow(id), {
      policyVersionId: seed.policyVersionId,
      evaluationId,
    });
    expect(
      (basis.outputs as { classification?: unknown } | null)?.classification ?? null
    ).toBeNull();
    await database.raw.query(
      "UPDATE application_evaluations SET outcome = ?, totalScore = ?, factorResults = ?, outputs = ? WHERE id = ?",
      [
        basis.outcome,
        basis.totalScore,
        JSON.stringify(basis.factorResults),
        JSON.stringify({
          ...((basis.outputs as object | null) ?? {}),
          classification: {
            value: "full",
            tableId: "rent_classification",
            count: 4,
            incomeBandCode: "r3",
            needAmount: "6600.00",
            savingAmount: "0.00",
            decisionCodes: [],
            notes: [],
          },
        }),
        evaluationId,
      ]
    );
    const roundId = await insertRound(id, packageId, "open");
    const causeId = Number(
      (
        await database.db.insert(applicationEvents).values({
          applicationId: id,
          actorUserId: seed.users.researcher,
          eventType: "case_fact_recorded",
          message: "سُجلت حقيقة",
          visibility: "staff",
        })
      )[0].insertId
    );
    await database.db.transaction(async tx =>
      bumpDataRevision(tx, await lockApplication(tx, id), researcher, { eventId: causeId })
    );
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "needs_represent",
      dataRevision: 1,
    });
    const invalidated = (await eventsOf(id)).find(
      event => event.eventType === "package_invalidated"
    )!;
    expect(invalidated.metadata).toMatchObject({
      forced: false,
      packageId,
      roundId,
      reasons: ["classification"],
      triggerEventId: causeId,
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, roundId))
      )[0].status
    ).toBe("voided");
  });

  it("نشر في منتصف ثانية (‎.300) لا يجعل نسختين متعاقبتين ساريتين معًا عند ثانية كاملة", async () => {
    const type = await database.db
      .insert(supportTypes)
      .values({ code: `round_prec_${randomUUID().slice(0, 6)}`, name: "دقة النوافذ" });
    const supportTypeId = Number(type[0].insertId);
    const policy = await database.db
      .insert(criteriaPolicies)
      .values({ supportTypeId, name: "سياسة" });
    const policyId = Number(policy[0].insertId);
    const start = new Date("2026-10-01T09:00:00.000Z");
    const boundary = new Date("2026-10-05T12:00:00.300Z");
    const base = {
      policyId,
      status: "published" as const,
      fieldSchema: {},
      ruleSchema: {},
      explanationSchema: { summary: "نسخة" },
    };
    const v1 = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          ...base,
          versionNumber: 1,
          effectiveFrom: start,
          publishedAt: start,
          effectiveTo: boundary,
        })
      )[0].insertId
    );
    const v2 = Number(
      (
        await database.db
          .insert(criteriaPolicyVersions)
          .values({ ...base, versionNumber: 2, effectiveFrom: boundary, publishedAt: boundary })
      )[0].insertId
    );
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId,
        referenceDate: new Date("2026-10-05T12:00:00.000Z"),
      })
    ).toEqual({ versionId: v1 });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId,
        referenceDate: new Date("2026-10-05T12:00:01.000Z"),
      })
    ).toEqual({ versionId: v2 });
    const stored = await database.db
      .select({ effectiveFrom: criteriaPolicyVersions.effectiveFrom })
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, v2));
    expect(stored[0].effectiveFrom?.toISOString()).toBe(boundary.toISOString());
  });
});
