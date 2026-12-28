/**
 * المنفّذ على MySQL 8 حقيقية: معاملة واحدة وقفل، وstateVersion، ومنع التكرار لكل فاعل
 * والأحداث بالرؤية، وآثار المهل، والإشعارات بمفاتيح منع التكرار. المعالجات هنا معالجات اختبار صغيرة بدل المعالجات الحقيقية.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  applicationDeadlines,
  applicationEvents,
  completionRequests,
  criteriaPolicyVersions,
  notificationDeliveries,
  supportApplications,
  userNotifications,
  userRoles,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { APPLICANT_EVENT_MESSAGES } from "@shared/workflow/notificationTemplates";
import { completionDeadlineSchedule } from "@shared/workflow/workflowConfig";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import type { TransitionKey } from "@shared/workflow/transitions";
import {
  step,
  systemContext,
  systemIdempotencyKey,
  workflowCauseOf,
  type HandlerContext,
  type HandlerResult,
  type TransitionHandler,
  type TransitionInput,
  type TransitionOutput,
} from "./contract";
import { bumpDataRevision, executeTransition, lockApplication, runTransitions } from "./executor";
import { formatDueAtAr } from "./deadlines";

const DAY = 24 * 60 * 60 * 1000;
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

describeWithMysql("المنفّذ على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let applicant: TrpcContext;
  let researcher: TrpcContext;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    applicant = ctxFor(seed.users.applicant, ["applicant"]);
    researcher = ctxFor(seed.users.researcher, ["researcher"]);
  });
  afterEach(() => vi.unstubAllEnvs());

  // ── معالجات اختبار ──
  /** خطوة بمدخل جزئي عمدًا: يحمل ما تقرؤه فحوص المنفّذ وحدها (completionRequestId وdeadlineId…)، ومعالجات الاختبار هنا لا تقرأ الباقي. */
  const testStep = <K extends TransitionKey>(
    key: K,
    input: Record<string, unknown>,
    handler: TransitionHandler<K>
  ) => step(key, input as unknown as TransitionInput<K>, handler);
  const saveDraft =
    (
      applicantUserId: number,
      submittedByUserId: number | null = null
    ): TransitionHandler<"save_draft"> =>
    async ({ tx }) => {
      const referenceCode = `SUP-X-${randomUUID().slice(0, 8)}`;
      const created = await tx.insert(supportApplications).values({
        referenceCode,
        applicantUserId,
        submittedByUserId,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
      });
      const id = Number(created[0].insertId);
      return {
        createdApplicationId: id,
        event: { message: "حُفظت المسودة" },
        result: { applicationId: id, referenceCode },
      };
    };
  // نتيجة وهمية عمدًا: يتحقق الاختبار أن المنفّذ يحفظ نتيجة المعالج ويعيدها كما هي عند إعادة المحاولة.
  const submit: TransitionHandler<"submit"> = async ({ now }) => ({
    patch: { request: "submitted" },
    applicationColumns: { submittedAt: now },
    event: { message: "قُدّم الطلب" },
    result: { submitted: true } as unknown as TransitionOutput<"submit">,
  });
  const documents = [{ documentType: "identity", base64: "x".repeat(64) }];
  const submitNew = (
    key = randomUUID(),
    ctx = applicant,
    applicantUserId = seed.users.applicant,
    submittedBy: number | null = null
  ) =>
    runTransitions(ctx, {
      applicationId: "new",
      steps: [
        testStep("save_draft", {}, saveDraft(applicantUserId, submittedBy)),
        testStep("submit", { documents }, submit),
      ],
      idempotencyKey: key,
    });
  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const eventsOf = (id: number) =>
    database.db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id));
  const notificationsOf = (id: number) =>
    database.db.select().from(userNotifications).where(eq(userNotifications.applicationId, id));
  const deadlinesOf = (id: number) =>
    database.db
      .select()
      .from(applicationDeadlines)
      .where(eq(applicationDeadlines.applicationId, id));
  const requestsOf = (id: number) =>
    database.db.select().from(completionRequests).where(eq(completionRequests.applicationId, id));

  const startVerification: TransitionHandler<"start_verification"> = async ({ actor }) => ({
    applicationColumns: { assignedCaseWorkerId: (actor as TrpcContext).user!.id },
    event: { message: "بدأ التحقق" },
  });
  const items = [
    {
      code: "identity",
      labelAr: "صورة الهوية",
      howToSubmitAr: "ارفعها من صفحة الطلب",
      documentType: "identity",
    },
  ];
  const requestCompletion: TransitionHandler<"request_completion"> = async ({ tx, app, actor }) => {
    await tx.insert(completionRequests).values({
      applicationId: app!.id,
      source: "researcher",
      items,
      applicantInstructions: "أرسل صورة الهوية",
      requestedByUserId: (actor as TrpcContext).user!.id,
    });
    return {
      event: { message: "طُلب استكمال" },
      notificationValues: { itemsAr: items.map(item => item.labelAr).join("، ") },
    };
  };
  const submittedWithCompletion = async () => {
    const [result] = await submitNew();
    const id = result.applicationId;
    await runTransitions(researcher, {
      applicationId: id,
      steps: [step("start_verification", {}, startVerification)],
      idempotencyKey: randomUUID(),
    });
    await runTransitions(researcher, {
      applicationId: id,
      steps: [testStep("request_completion", { items }, requestCompletion)],
      idempotencyKey: randomUUID(),
    });
    return id;
  };

  it("submit = T01 ثم T02 في معاملة واحدة: طلب واحد، وstateVersion يزيد مرة، وحدثان بالرؤية الصحيحة، وإشعار التأكيد ومجمع الباحثين", async () => {
    const results = await submitNew();
    expect(results.map(item => item.key)).toEqual(["save_draft", "submit"]);
    const id = results[0].applicationId;
    expect(results[1]).toMatchObject({
      applicationId: id,
      replayed: false,
      skipped: false,
      stateVersion: 1,
      state: "submitted",
      result: { submitted: true },
    });
    const row = await appRow(id);
    expect(row).toMatchObject({
      requestStatus: "submitted",
      state: "submitted",
      stateVersion: 1,
      awaitingRole: "researcher",
      awaitingUserId: null,
    });
    expect(row.submittedAt).toBeInstanceOf(Date);
    const events = (await eventsOf(id)).sort((a, b) => a.id - b.id);
    expect(
      events.map(event => [event.eventType, event.visibility, event.transitionKey, event.actorRole])
    ).toEqual([
      ["draft_saved", "staff", "save_draft", "applicant"],
      ["submitted", "applicant", "submit", "applicant"],
    ]);
    expect(events[1].applicantMessage).toBe(APPLICANT_EVENT_MESSAGES.submitted);
    expect(events[0].applicantMessage).toBeNull();
    expect(events[1]).toMatchObject({
      idempotencyActor: `u:${seed.users.applicant}`,
      fromState: "draft",
      toState: "submitted",
    });
    expect(events[0].idempotencyKey).toBeNull();
    const notes = await notificationsOf(id);
    const byKind = (kind: string) =>
      notes
        .filter(note => note.kind === kind)
        .map(note => note.recipientUserId)
        .sort();
    expect(byKind("application_submitted")).toEqual([seed.users.applicant]);
    expect(byKind("new_application")).toEqual(
      [seed.users.researcher, seed.users.researcher2].sort()
    );
    expect(byKind("proxy_submitted_notice")).toEqual([]);
    for (const note of notes)
      expect(note.dedupeKey).toBe(`t:${events[1].id}:${note.recipientUserId}`);
    expect(notes.find(note => note.kind === "application_submitted")).toMatchObject({
      audience: "applicant",
      actionPath: `/application/${id}`,
    });
    expect(notes.find(note => note.kind === "application_submitted")!.body).toContain(
      row.referenceCode
    );
  });

  it("ضغطتا تقديم متزامنتان بالمفتاح نفسه (Promise.all): طلب واحد ونتيجة واحدة، والثانية تُعاد محفوظة", async () => {
    const key = randomUUID();
    const [first, second] = await Promise.all([submitNew(key), submitNew(key)]);
    expect(first[1].applicationId).toBe(second[1].applicationId);
    expect([first[1].replayed, second[1].replayed].sort()).toEqual([false, true]);
    const rows = await database.db
      .select({ id: supportApplications.id })
      .from(supportApplications)
      .where(eq(supportApplications.applicantUserId, seed.users.applicant));
    expect(rows).toHaveLength(1);
    expect(
      (await eventsOf(rows[0].id)).filter(event => event.eventType === "submitted")
    ).toHaveLength(1);
    expect(
      (await notificationsOf(rows[0].id)).filter(note => note.kind === "application_submitted")
    ).toHaveLength(1);
    // إعادة المحاولة بعد النجاح بالمفتاح نفسه: النتيجة نفسها بلا كتابة.
    const again = await submitNew(key);
    expect(again[1]).toMatchObject({
      applicationId: rows[0].id,
      replayed: true,
      stateVersion: 1,
      result: { submitted: true },
    });
    expect(await eventsOf(rows[0].id)).toHaveLength(2);
  });

  it("المفتاح نفسه بمدخل مختلف: CONFLICT idempotency_conflict، ومفتاح النظام مرفوض من المستخدم، والمفتاح في فضاء كل فاعل", async () => {
    const key = randomUUID();
    await submitNew(key);
    const changed = runTransitions(applicant, {
      applicationId: "new",
      steps: [
        testStep("save_draft", {}, saveDraft(seed.users.applicant)),
        testStep(
          "submit",
          { documents: [{ documentType: "identity", base64: "y".repeat(64) }] },
          submit
        ),
      ],
      idempotencyKey: key,
    });
    await expect(changed).rejects.toMatchObject({ code: "CONFLICT" });
    expect(workflowCauseOf(await changed.catch(error => error))?.stops).toEqual([
      "idempotency_conflict",
    ]);
    await expect(
      runTransitions(applicant, {
        applicationId: "new",
        steps: [testStep("save_draft", {}, saveDraft(seed.users.applicant))],
        idempotencyKey: "sys:deadline:1:expire",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // متقدم آخر بالمفتاح نفسه لا يرى نتيجة غيره ولا يُحجز عليه.
    const other = ctxFor(seed.users.otherApplicant, ["applicant"]);
    const [, otherResult] = await submitNew(key, other, seed.users.otherApplicant);
    expect(otherResult.replayed).toBe(false);
  });

  it("سحب متزامن بالمفتاح نفسه على طلب قائم: حدث سحب واحد، والضغطة الثانية تُعاد محفوظة بعد القفل", async () => {
    const [, submitted] = await submitNew();
    const key = randomUUID();
    const withdraw = () =>
      runTransitions(applicant, {
        applicationId: submitted.applicationId,
        steps: [
          step("withdraw", { reason: "لم أعد بحاجة" }, async () => ({
            event: { message: "سحب صاحب الطلب طلبه" },
          })),
        ],
        idempotencyKey: key,
      });
    const [a, b] = await Promise.all([withdraw(), withdraw()]);
    expect([a[0].replayed, b[0].replayed].sort()).toEqual([false, true]);
    expect(a[0].eventId).toBe(b[0].eventId);
    expect(
      (await eventsOf(submitted.applicationId)).filter(event => event.eventType === "withdrawn")
    ).toHaveLength(1);
    expect(await appRow(submitted.applicationId)).toMatchObject({
      requestStatus: "withdrawn",
      state: "closed",
      stateVersion: 2,
      awaitingRole: null,
    });
    expect((await appRow(submitted.applicationId)).withdrawnAt).toBeInstanceOf(Date);
  });

  it("stateVersion: كاتب آخر غيّر الإصدار أثناء الخطوة فيُرفض بـ CONFLICT state_conflict ولا يُحفظ شيء", async () => {
    const [, submitted] = await submitNew();
    const racing: TransitionHandler<"start_verification"> = async ({ tx, app }) => {
      await tx
        .update(supportApplications)
        .set({ stateVersion: app!.stateVersion + 5 })
        .where(eq(supportApplications.id, app!.id));
      return {};
    };
    const failure = await runTransitions(researcher, {
      applicationId: submitted.applicationId,
      steps: [step("start_verification", {}, racing)],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: "CONFLICT" });
    expect(workflowCauseOf(failure)?.stops).toEqual(["state_conflict"]);
    expect(await appRow(submitted.applicationId)).toMatchObject({
      stateVersion: 1,
      verificationStatus: "not_started",
    });
    expect(
      (await eventsOf(submitted.applicationId)).filter(
        event => event.eventType === "verification_started"
      )
    ).toHaveLength(0);
  });

  it("ER_LOCK_DEADLOCK بلا إعادة سابقة يُعاد مرة واحدة بالمعاملة كلها، وإن تكرر فـ CONFLICT state_conflict لا خطأ السائق", async () => {
    const [, submitted] = await submitNew();
    const deadlock = () =>
      Object.assign(new Error("Failed query: select ... for update"), {
        cause: Object.assign(new Error("Deadlock found when trying to get lock"), {
          code: "ER_LOCK_DEADLOCK",
          errno: 1213,
        }),
      });
    let calls = 0;
    const flaky: TransitionHandler<"start_verification"> = async context => {
      calls += 1;
      if (calls === 1) throw deadlock();
      return startVerification(context);
    };
    const [result] = await runTransitions(researcher, {
      applicationId: submitted.applicationId,
      steps: [step("start_verification", {}, flaky)],
      idempotencyKey: randomUUID(),
    });
    expect(calls).toBe(2);
    expect(result).toMatchObject({ replayed: false, axesAfter: { verification: "in_progress" } });
    expect(
      (await eventsOf(submitted.applicationId)).filter(
        event => event.eventType === "verification_started"
      )
    ).toHaveLength(1);

    const [, other] = await submitNew();
    let always = 0;
    const stuck: TransitionHandler<"start_verification"> = async () => {
      always += 1;
      throw deadlock();
    };
    const failure = await runTransitions(researcher, {
      applicationId: other.applicationId,
      steps: [step("start_verification", {}, stuck)],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(always).toBe(2);
    expect(failure).toMatchObject({ code: "CONFLICT" });
    expect(workflowCauseOf(failure)?.stops).toEqual(["state_conflict"]);
    expect(String(failure.message)).not.toContain("Failed query");
    expect(await appRow(other.applicationId)).toMatchObject({
      stateVersion: 1,
      verificationStatus: "not_started",
    });
  });

  it("«من» وفصل الواجبات: invalid_from_state بجمهور المتقدم، والمدخل بالنيابة الباحث لا يدرس طلبًا أدخله (party_conflict)، والمتقدم الآخر FORBIDDEN", async () => {
    const [, submitted] = await submitNew();
    const notDraft = await runTransitions(applicant, {
      applicationId: submitted.applicationId,
      steps: [testStep("submit", { documents }, submit)],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(notDraft).toMatchObject({ code: "BAD_REQUEST" });
    expect(workflowCauseOf(notDraft)).toMatchObject({
      stops: ["invalid_from_state"],
      transitionKey: "submit",
      audience: "applicant",
    });
    const stranger = ctxFor(seed.users.otherApplicant, ["applicant"]);
    await expect(
      runTransitions(stranger, {
        applicationId: submitted.applicationId,
        steps: [testStep("withdraw", {}, async () => ({}))],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // باحث أدخل الطلب بالنيابة (صفتان في حساب واحد) لا يتحقق منه.
    const dual = ctxFor(seed.users.researcher2, ["researcher", "proxy_applicant"]);
    // الدوران في user_roles أيضًا: المدخل يُشعر بصفته الحالية في القاعدة.
    await database.db
      .insert(userRoles)
      .values({ userId: seed.users.researcher2, role: "proxy_applicant" });
    const [, proxied] = await submitNew(
      randomUUID(),
      dual,
      seed.users.otherApplicant,
      seed.users.researcher2
    );
    const conflict = await runTransitions(dual, {
      applicationId: proxied.applicationId,
      steps: [step("start_verification", {}, startVerification)],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(conflict).toMatchObject({ code: "FORBIDDEN" });
    expect(workflowCauseOf(conflict)?.stops).toEqual(["party_conflict"]);
    // التقديم بالنيابة: «قُدّم باسمك» للمستفيد، والتأكيد للمدخل، ولا new_application للمدخل الباحث نفسه.
    const notes = await notificationsOf(proxied.applicationId);
    expect(
      notes.filter(note => note.kind === "proxy_submitted_notice").map(note => note.recipientUserId)
    ).toEqual([seed.users.otherApplicant]);
    expect(
      notes.filter(note => note.kind === "application_submitted").map(note => note.recipientUserId)
    ).toEqual([seed.users.researcher2]);
    expect(
      notes.filter(note => note.kind === "new_application").map(note => note.recipientUserId)
    ).toEqual([seed.users.researcher]);
    const proxyEvent = (await eventsOf(proxied.applicationId)).find(
      event => event.eventType === "submitted"
    )!;
    expect(proxyEvent.metadata).toMatchObject({ onBehalf: 1 });
  });

  it("WORKFLOW_FREEZE=true يرفض الانتقال وbumpDataRevision بـ workflow_frozen", async () => {
    vi.stubEnv("WORKFLOW_FREEZE", "true");
    const frozen = await submitNew().catch(error => error);
    expect(frozen).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(workflowCauseOf(frozen)?.stops).toEqual(["workflow_frozen"]);
    await expect(
      bumpDataRevision({} as never, { id: 1 } as never, researcher, { eventId: 1 })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("T05 يفتح مهلة الاستكمال بنهاية يوم الرياض ويربط طلب الاستكمال ويلغي المرحّل، وإشعار البند والموعد للمتقدم مربوط بالمهلة", async () => {
    const [, submitted] = await submitNew();
    const id = submitted.applicationId;
    await runTransitions(researcher, {
      applicationId: id,
      steps: [step("start_verification", {}, startVerification)],
      idempotencyKey: randomUUID(),
    });
    await database.db.insert(completionRequests).values({
      applicationId: id,
      source: "legacy_migration",
      items: [{ code: "legacy", labelAr: "قديم", howToSubmitAr: "قديم" }],
      applicantInstructions: "قديم",
    });
    const [result] = await runTransitions(researcher, {
      applicationId: id,
      steps: [testStep("request_completion", { items }, requestCompletion)],
      idempotencyKey: randomUUID(),
    });
    expect(result.axesAfter.verification).toBe("incomplete");
    const [deadline] = await deadlinesOf(id);
    const expected = completionDeadlineSchedule(deadline.startsAt, {
      windowDays: 30,
      reminderDaysBeforeDue: [7, 1],
    });
    expect(deadline).toMatchObject({
      kind: "completion",
      status: "open",
      openKey: `${id}:completion`,
      dueAt: expected.dueAt,
      reminder1DueAt: expected.reminder1DueAt,
      reminder2DueAt: expected.reminder2DueAt,
      createdByUserId: seed.users.researcher,
    });
    expect(deadline.policySnapshot).toEqual({ windowDays: 30, reminderDaysBeforeDue: [7, 1] });
    const requests = (await requestsOf(id)).sort((a, b) => a.id - b.id);
    expect(requests.map(item => [item.source, item.status, item.deadlineId])).toEqual([
      ["legacy_migration", "cancelled", null],
      ["researcher", "open", deadline.id],
    ]);
    const note = (await notificationsOf(id)).find(item => item.kind === "completion_requested")!;
    expect(note).toMatchObject({
      recipientUserId: seed.users.applicant,
      deadlineId: deadline.id,
      actionPath: `/application/${id}/complete`,
    });
    expect(note.body).toContain("صورة الهوية");
    expect(note.body).toContain(formatDueAtAr(deadline.dueAt));
    expect(deadline.basisNotificationId).toBe(note.id);
    expect(await appRow(id)).toMatchObject({
      state: "awaiting_documents",
      awaitingRole: "applicant",
      assignedCaseWorkerId: seed.users.researcher,
    });
  });

  it("القناة النصية (NOTIFY_SMS_ENABLED=true فقط): صف تسليم معلّق لقوالب smsEligible إلى جهة المتقدم وحدها، ومعطلة افتراضيًا", async () => {
    const before = await submittedWithCompletion();
    const deliveriesFor = async (applicationId: number) => {
      const notes = await notificationsOf(applicationId);
      const rows = await database.db.select().from(notificationDeliveries);
      return rows
        .filter(row => notes.some(note => note.id === row.notificationId))
        .map(row => notes.find(note => note.id === row.notificationId)!.kind);
    };
    expect(await deliveriesFor(before)).toEqual([]);
    vi.stubEnv("NOTIFY_SMS_ENABLED", "true");
    const id = await submittedWithCompletion();
    expect(await deliveriesFor(id)).toEqual(["completion_requested"]);
    const [delivery] = await database.db.select().from(notificationDeliveries);
    expect(delivery).toMatchObject({ channel: "sms", status: "pending", attempts: 0 });
  });

  it("T06 يغلق المهلة satisfied ويستوفي طلب الاستكمال، وإشعار وصول الاستكمال للباحث المسند وحده", async () => {
    const id = await submittedWithCompletion();
    const [request] = (await requestsOf(id)).filter(item => item.status === "open");
    await runTransitions(applicant, {
      applicationId: id,
      steps: [
        testStep("provide_completion", { completionRequestId: request.id }, async () => ({
          event: { message: "أرسل المتقدم المطلوب" },
        })),
      ],
      idempotencyKey: randomUUID(),
    });
    const [deadline] = await deadlinesOf(id);
    expect(deadline).toMatchObject({
      status: "satisfied",
      openKey: null,
      closedReason: "satisfied",
    });
    expect((await requestsOf(id)).find(item => item.id === request.id)).toMatchObject({
      status: "fulfilled",
      fulfilledByUserId: seed.users.applicant,
    });
    expect(
      (await notificationsOf(id))
        .filter(item => item.kind === "completion_received")
        .map(item => item.recipientUserId)
    ).toEqual([seed.users.researcher]);
    // معرّف طلب استكمال لطلب آخر: FORBIDDEN (IDOR).
    const other = await submittedWithCompletion();
    const [foreign] = (await requestsOf(other)).filter(item => item.status === "open");
    await expect(
      runTransitions(applicant, {
        applicationId: id,
        steps: [testStep("request_completion", { items }, requestCompletion)],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await runTransitions(researcher, {
      applicationId: id,
      steps: [testStep("request_completion", { items }, requestCompletion)],
      idempotencyKey: randomUUID(),
    });
    await expect(
      runTransitions(applicant, {
        applicationId: id,
        steps: [
          testStep("provide_completion", { completionRequestId: foreign.id }, async () => ({})),
        ],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("now بكسر ثانية يُطبَّع إلى ثانية كاملة قبل الفحوص والمعالج والكتابة، فلا يُقرَّب أي طابع زمني مخزّن إلى ما بعد now", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { completion: { researcherMayExtend: true } } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const id = await submittedWithCompletion();
    const [old] = await deadlinesOf(id);
    const whole = Math.floor(Date.now() / 1000) * 1000;
    const now = new Date(whole + 999);
    let seen: number | null = null;
    const extend: TransitionHandler<"extend_completion"> = async ({ now: handlerNow }) => {
      seen = handlerNow.getTime();
      return {
        deadline: {
          newDueAt: new Date(old.dueAt.getTime() + (handlerNow.getTime() - whole) + DAY),
          extensionReason: "طلب المتقدم مهلة إضافية",
        },
      };
    };
    const [result] = await runTransitions(researcher, {
      applicationId: id,
      steps: [testStep("extend_completion", { deadlineId: old.id }, extend)],
      idempotencyKey: randomUUID(),
      now,
    });
    expect(seen).toBe(whole);
    const current = (await deadlinesOf(id)).find(item => item.status === "open")!;
    expect(current.dueAt.getTime()).toBe(old.dueAt.getTime() + DAY);
    expect(current.startsAt.getTime()).toBe(whole);
    const [event] = await database.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.id, result.eventId!));
    expect(event.createdAt.getTime()).toBe(whole);
  });

  it("T08x ثم T08 في تشغيل واحد: التذكير المتأخر يمدد dueAt في المكان بالفرق، والتذكير يحمل الموعد الجديد، والتكرار لا يكرر الإشعار", async () => {
    const id = await submittedWithCompletion();
    const [deadline] = await deadlinesOf(id);
    // ثوانٍ كاملة كما تمرر المهمة (truncateSeconds): أعمدة timestamp في MySQL 8 تقرّب الكسر إلى أقرب ثانية فتنحرف dueAt +1s.
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const lateBy = 2 * DAY;
    const r1 = new Date(now.getTime() - lateBy);
    await database.db
      .update(applicationDeadlines)
      .set({ reminder1DueAt: r1 })
      .where(eq(applicationDeadlines.id, deadline.id));
    const system = systemContext("deadline_reminders");
    const sendReminder: TransitionHandler<"send_reminder"> = async ({ tx }) => {
      await tx
        .update(applicationDeadlines)
        .set({ reminder1SentAt: now })
        .where(
          and(eq(applicationDeadlines.id, deadline.id), eq(applicationDeadlines.status, "open"))
        );
      return {
        notify: ["completion_reminder_1"],
        dedupe: { scheme: "deadline_reminder", deadlineId: deadline.id, index: 1 },
      };
    };
    const autoExtend: TransitionHandler<"auto_extend_deadline"> = async ({ tx }) => {
      const [current] = await tx
        .select()
        .from(applicationDeadlines)
        .where(eq(applicationDeadlines.id, deadline.id));
      return {
        deadline: {
          newDueAt: new Date(
            current.dueAt.getTime() + (now.getTime() - current.reminder1DueAt!.getTime())
          ),
          extensionReason: "auto_extended_late_reminder",
        },
        dedupe: { scheme: "deadline_auto_extend", deadlineId: deadline.id, index: 1 },
      };
    };
    const run = (key: string) =>
      runTransitions(system, {
        applicationId: id,
        steps: [
          step("auto_extend_deadline", { deadlineId: deadline.id, index: 1 }, autoExtend),
          step("send_reminder", { deadlineId: deadline.id, index: 1 }, sendReminder),
        ],
        idempotencyKey: key,
        now,
      });
    const key = systemIdempotencyKey("deadline", deadline.id, "r1");
    const results = await run(key);
    expect(results.map(item => item.skipped)).toEqual([false, false]);
    const [after] = await deadlinesOf(id);
    expect(after.id).toBe(deadline.id);
    expect(after.dueAt.getTime() - deadline.dueAt.getTime()).toBe(lateBy);
    expect(after.reminder2DueAt!.getTime() - deadline.reminder2DueAt!.getTime()).toBe(lateBy);
    expect(after.reminder1DueAt!.getTime()).toBe(r1.getTime());
    expect(after).toMatchObject({ extensionReason: "auto_extended_late_reminder", status: "open" });
    expect(after.reminder1SentAt).toBeInstanceOf(Date);
    const notes = await notificationsOf(id);
    const extended = notes.filter(item => item.kind === "deadline_auto_extended");
    const reminder = notes.filter(item => item.kind === "completion_reminder_1");
    expect(extended.map(item => item.dedupeKey)).toEqual([
      `deadline:${deadline.id}:x1:${seed.users.applicant}`,
    ]);
    expect(reminder.map(item => item.dedupeKey)).toEqual([
      `deadline:${deadline.id}:r1:${seed.users.applicant}`,
    ]);
    expect(reminder[0].body).toContain(formatDueAtAr(after.dueAt));
    const systemEvents = (await eventsOf(id)).filter(event => event.actorRole === "system");
    expect(
      systemEvents.map(event => [
        event.eventType,
        event.actorUserId,
        (event.metadata as { systemReason?: string }).systemReason,
      ])
    ).toEqual([
      ["deadline_auto_extended", null, "deadline_reminders"],
      ["completion_reminder_sent", null, "deadline_reminders"],
    ]);
    // نبضة ثانية بالمفتاح نفسه: النتيجة المحفوظة؛ وبمفتاح آخر: التذكير أُرسل فتتخطى بلا خطأ ولا حدث.
    expect((await run(key)).map(item => item.replayed)).toEqual([true, true]);
    const skipped = await runTransitions(system, {
      applicationId: id,
      steps: [step("send_reminder", { deadlineId: deadline.id, index: 1 }, sendReminder)],
      idempotencyKey: systemIdempotencyKey("deadline", deadline.id, "r1b"),
      now,
    });
    expect(skipped[0]).toMatchObject({ skipped: true, eventId: 0 });
    expect(await notificationsOf(id)).toHaveLength(notes.length);
    expect((await eventsOf(id)).filter(event => event.actorRole === "system")).toHaveLength(2);
  });

  it("T07 ثم الإغلاق بمعرّف المهلة القديمة: لا إغلاق (يتخطى)، والإغلاق بالمهلة الحالية بعد التذكيرين يغلق إداريًا ويُنهي الطلب ويشعر بمفتاح الانقضاء", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { completion: { researcherMayExtend: true } } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const id = await submittedWithCompletion();
    const [old] = await deadlinesOf(id);
    const newDueAt = new Date(old.dueAt.getTime() + 10 * DAY);
    await runTransitions(researcher, {
      applicationId: id,
      steps: [
        testStep("extend_completion", { deadlineId: old.id }, async () => ({
          deadline: { newDueAt, extensionReason: "طلب المتقدم مهلة إضافية" },
        })),
      ],
      idempotencyKey: randomUUID(),
    });
    const deadlines = (await deadlinesOf(id)).sort((a, b) => a.id - b.id);
    expect(deadlines.map(item => [item.status, item.extendedFromDeadlineId])).toEqual([
      ["superseded", null],
      ["open", old.id],
    ]);
    const current = deadlines[1];
    expect(current.dueAt.getTime()).toBe(newDueAt.getTime());
    expect((await requestsOf(id)).find(item => item.status === "open")!.deadlineId).toBe(
      current.id
    );
    expect(
      (await notificationsOf(id)).find(item => item.kind === "completion_extended")!.body
    ).toContain(formatDueAtAr(newDueAt));

    const system = systemContext("completion_expiry");
    const close = (deadlineId: number, now: Date) =>
      runTransitions(system, {
        applicationId: id,
        steps: [
          step("administrative_close", { deadlineId }, async () => ({
            applicationColumns: { closedReasonCode: "completion_timeout" },
            dedupe: { scheme: "deadline_expire", deadlineId },
          })),
        ],
        idempotencyKey: systemIdempotencyKey("deadline", deadlineId, "expire"),
        now,
      });
    const stale = await close(old.id, new Date());
    expect(stale[0]).toMatchObject({ skipped: true });
    expect(await appRow(id)).toMatchObject({ requestStatus: "submitted", stateVersion: 4 });

    const past = new Date(Date.now() - 3 * DAY);
    await database.db
      .update(applicationDeadlines)
      .set({ dueAt: new Date(Date.now() - DAY), reminder1SentAt: past, reminder2SentAt: past })
      .where(eq(applicationDeadlines.id, current.id));
    await close(current.id, new Date());
    expect(await appRow(id)).toMatchObject({
      requestStatus: "administratively_closed",
      state: "closed",
      closedReasonCode: "completion_timeout",
      awaitingRole: null,
    });
    expect((await deadlinesOf(id)).find(item => item.id === current.id)).toMatchObject({
      status: "expired",
      openKey: null,
    });
    expect((await requestsOf(id)).filter(item => item.status === "open")).toHaveLength(0);
    const notes = await notificationsOf(id);
    expect(
      notes.filter(item => item.kind === "administratively_closed").map(item => item.dedupeKey)
    ).toEqual([`deadline:${current.id}:expire:${seed.users.applicant}`]);
    expect(
      notes
        .filter(item => item.kind === "application_closed_staff")
        .map(item => item.recipientUserId)
    ).toEqual([seed.users.researcher]);
    // نبضة ثانية: النتيجة المحفوظة بلا إشعار جديد.
    expect((await close(current.id, new Date()))[0].replayed).toBe(true);
    expect(await notificationsOf(id)).toHaveLength(notes.length);
  });

  it("T07 معطل افتراضيًا (deadline-extension): decision_required برمز القرار، ولا تمديد", async () => {
    const id = await submittedWithCompletion();
    const [deadline] = await deadlinesOf(id);
    const failure = await runTransitions(researcher, {
      applicationId: id,
      steps: [
        testStep("extend_completion", { deadlineId: deadline.id }, async () => ({
          deadline: { newDueAt: new Date(deadline.dueAt.getTime() + DAY) },
        })),
      ],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(workflowCauseOf(failure)).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "deadline-extension",
    });
    expect(await deadlinesOf(id)).toHaveLength(1);
  });

  it("السحب يلغي مهلة الاستكمال وطلبه، ويشعر الباحث المسند، ومدخل بالنيابة يسحب فيُشعَر المستفيد", async () => {
    const id = await submittedWithCompletion();
    await runTransitions(applicant, {
      applicationId: id,
      steps: [step("withdraw", { reason: "سبب" }, async () => ({}))],
      idempotencyKey: randomUUID(),
    });
    expect((await deadlinesOf(id))[0]).toMatchObject({ status: "cancelled", openKey: null });
    expect((await requestsOf(id)).map(item => item.status)).toEqual(["cancelled"]);
    expect(
      (await notificationsOf(id))
        .filter(item => item.kind === "application_withdrawn_staff")
        .map(item => item.recipientUserId)
    ).toEqual([seed.users.researcher]);
    expect(
      (await notificationsOf(id)).filter(item => item.kind === "application_withdrawn_notice")
    ).toHaveLength(0);
  });

  it("الثوابت على الجداول: تحقق ناقص بلا طلب استكمال مفتوح يلغي المعاملة كلها بخطأ داخلي", async () => {
    const [, submitted] = await submitNew();
    await runTransitions(researcher, {
      applicationId: submitted.applicationId,
      steps: [step("start_verification", {}, startVerification)],
      idempotencyKey: randomUUID(),
    });
    const broken: TransitionHandler<"record_verification"> = async () => ({
      patch: { verification: "incomplete" },
    });
    const failure = await runTransitions(researcher, {
      applicationId: submitted.applicationId,
      steps: [testStep("record_verification", {}, broken)],
      idempotencyKey: randomUUID(),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(String(failure.message)).toContain("I8");
    expect(await appRow(submitted.applicationId)).toMatchObject({
      verificationStatus: "in_progress",
      stateVersion: 2,
    });
  });

  it("المعالج لا يغيّر محورًا خارج mayChange، وبطاقات المراحل غير المفعّلة لا تُنفَّذ، والنظام وحده يجري بطاقات النظام", async () => {
    const [, submitted] = await submitNew();
    const outside: TransitionHandler<"start_verification"> = async () => ({
      patch: { eligibility: "meets" } as HandlerResult<"start_verification">["patch"],
    });
    await expect(
      runTransitions(researcher, {
        applicationId: submitted.applicationId,
        steps: [step("start_verification", {}, outside)],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    // فعّلت مرحلة المنفعة فصارت المراحل كلها مفعّلة: البطاقة غير القابلة للتنفيذ هي المؤقتة الموقوفة (T20i)، وبطاقة مرحلة المنفعة بلا صلاحيتها FORBIDDEN.
    await expect(
      runTransitions(researcher, {
        applicationId: submitted.applicationId,
        steps: [testStep("record_decision_interim", {}, async () => ({}))],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    await expect(
      runTransitions(researcher, {
        applicationId: submitted.applicationId,
        steps: [testStep("start_appeal_review", {}, async () => ({}))],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runTransitions(researcher, {
        applicationId: submitted.applicationId,
        steps: [testStep("refer_to_committee", {}, async () => ({}))],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      runTransitions(researcher, {
        applicationId: submitted.applicationId,
        steps: [testStep("send_reminder", {}, async () => ({}))],
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await appRow(submitted.applicationId)).toMatchObject({ stateVersion: 1 });
  });

  it("executeTransition وbumpDataRevision داخل معاملة قائمة بعد القفل: لا معاملة جديدة، وdataRevision يزيد دون stateVersion", async () => {
    const [, submitted] = await submitNew();
    const db = database.db;
    const result = await db.transaction(async tx => {
      const locked = await lockApplication(tx, submitted.applicationId);
      const executed = await executeTransition(tx, locked, researcher, {
        step: step(
          "start_verification",
          {},
          startVerification as TransitionHandler<"start_verification">
        ),
        now: new Date(),
      });
      const relocked = await lockApplication(tx, submitted.applicationId);
      await bumpDataRevision(tx, relocked, researcher, { eventId: executed.eventId });
      return executed;
    });
    expect(result).toMatchObject({ key: "start_verification", stateVersion: 2, skipped: false });
    expect(await appRow(submitted.applicationId)).toMatchObject({
      stateVersion: 2,
      dataRevision: 1,
      verificationStatus: "in_progress",
      awaitingRole: "researcher",
      awaitingUserId: seed.users.researcher,
    });
    await expect(db.transaction(tx => lockApplication(tx, 987654321))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // حدث طلب آخر لا يبرر زيادة dataRevision.
    const [, other] = await submitNew();
    const foreignEvent = (await eventsOf(other.applicationId))[0];
    await expect(
      db.transaction(async tx =>
        bumpDataRevision(tx, await lockApplication(tx, submitted.applicationId), researcher, {
          eventId: foreignEvent.id,
        })
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it("المدخل لا يحمل محتوى المرفقات في البصمة، والمعالج يتلقى المحاور والإعداد الافتراضي الآمن", async () => {
    let seen: HandlerContext<"submit"> | null = null;
    const spy: TransitionHandler<"submit"> = async context => {
      seen = context;
      return submit(context);
    };
    await runTransitions(applicant, {
      applicationId: "new",
      steps: [
        testStep("save_draft", {}, saveDraft(seed.users.applicant)),
        testStep("submit", { documents }, spy),
      ],
      idempotencyKey: randomUUID(),
    });
    expect(seen!.axes.request).toBe("draft");
    expect(seen!.config.completion.windowDays).toBe(30);
    expect(seen!.app?.applicantUserId).toBe(seed.users.applicant);
    const event = (
      await database.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.eventType, "submitted"))
    )[0];
    expect(JSON.stringify(event.metadata)).not.toContain("x".repeat(64));
    expect(event.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
