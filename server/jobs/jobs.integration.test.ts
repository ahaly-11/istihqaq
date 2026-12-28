/**
 * مهام المجدول على MySQL حقيقية: تذكيرات المهل والإغلاق الإداري والرسائل النصية والنبضة.
 * تمر البطاقات T08 وT08x وT09 عبر المنفّذ الحقيقي (server/workflow/executor.ts) بلا أي محاكاة: فحوص الدخول وآثار المهل
 * (extend وclose) ومفاتيح النظام والإشعارات كلها من الكود الحقيقي، فيتحقق الاختبار من عقد المعالجات مع المنفّذ المعتمد.
 */
import { eq, inArray } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import {
  applicationDeadlines,
  applicationEvents,
  completionRequests,
  jobRuns,
  notificationDeliveries,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { axesFromRow } from "@shared/workflow/axes";
import { LEGACY_COMPLETION_REQUEST } from "@shared/workflow/legacyState";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import { TRANSITIONS } from "@shared/workflow/transitions";
import {
  administrativeCloseEligibleAt,
  completionDeadlineSchedule,
  SAFE_DEFAULT_WORKFLOW_CONFIG,
} from "@shared/workflow/workflowConfig";
import type { JobContext, JobDefinition } from "./registry";
import { runTransitions } from "../workflow/executor";
import { runDeadlineReminders } from "./deadlineReminders";
import {
  administrativeCloseHandler,
  administrativeCloseSteps,
  runCompletionExpiry,
} from "./completionExpiry";
import { createSmsDispatch, smsFooterAr, withNotificationKind } from "./smsDispatch";
import { JOB_RUNS_RETENTION_DAYS, createScheduler, listJobRuns, runJobsOnce } from "./scheduler";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SNAPSHOT = { windowDays: 30, reminderDaysBeforeDue: [7, 1] as [number, number] };

describeWithMysql("مهام المجدول على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;

  // ── التجهيز ──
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
  const START = new Date("2026-10-05T09:00:00Z");
  const SCHEDULE = completionDeadlineSchedule(START, SNAPSHOT);

  async function submittedApplication(
    overrides: Partial<typeof supportApplications.$inferInsert> = {}
  ) {
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `SUP-J-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      submittedByUserId: seed.users.proxy_applicant,
      assignedCaseWorkerId: seed.users.researcher,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: {},
      state: "awaiting_documents",
      requestStatus: "submitted",
      verificationStatus: "incomplete",
      stateVersion: 3,
      ...overrides,
    });
    return Number(created[0].insertId);
  }
  async function openDeadline(
    applicationId: number,
    schedule = SCHEDULE,
    extra: Partial<typeof applicationDeadlines.$inferInsert> = {}
  ) {
    const created = await t.db.insert(applicationDeadlines).values({
      applicationId,
      kind: "completion",
      status: "open",
      startsAt: START,
      dueAt: schedule.dueAt,
      policySnapshot: SNAPSHOT,
      reminder1DueAt: schedule.reminder1DueAt,
      reminder2DueAt: schedule.reminder2DueAt,
      openKey: `${applicationId}:completion`,
      createdByUserId: seed.users.researcher,
      ...extra,
    });
    const deadlineId = Number(created[0].insertId);
    await t.db.insert(completionRequests).values({
      applicationId,
      deadlineId,
      source: "researcher",
      items: [{ code: "identity", labelAr: "الهوية", howToSubmitAr: "ارفعها" }],
      applicantInstructions: "أرسل الهوية.",
      status: "open",
      requestedByUserId: seed.users.researcher,
    });
    return deadlineId;
  }
  const deadlineRow = async (id: number) =>
    (await t.db.select().from(applicationDeadlines).where(eq(applicationDeadlines.id, id)))[0];
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const notificationsOf = (applicationId: number) =>
    t.db.select().from(userNotifications).where(eq(userNotifications.applicationId, applicationId));
  const eventsOf = (applicationId: number) =>
    t.db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, applicationId));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    logs.length = 0;
  });

  // ── التذكيرات ──

  it("تشغيل التذكيرات مرتين لا يكرر تذكيرًا ولا إشعارًا، والتذكير يصل المتقدم والمدخل بالنيابة بمفتاح يحمل المستلم", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    const at = new Date(SCHEDULE.reminder1DueAt.getTime() + HOUR);
    expect(await runDeadlineReminders(jobCtx(at))).toMatchObject({ processedCount: 1 });
    expect(await runDeadlineReminders(jobCtx(at))).toMatchObject({ processedCount: 0 });
    expect(
      await runDeadlineReminders(jobCtx(new Date(at.getTime() + 10 * 60 * 1000)))
    ).toMatchObject({ processedCount: 0 });
    const deadline = await deadlineRow(deadlineId);
    expect(deadline.reminder1SentAt?.toISOString()).toBe(at.toISOString());
    expect(deadline.reminder2SentAt).toBeNull();
    expect(deadline.dueAt.toISOString()).toBe(SCHEDULE.dueAt.toISOString());
    let notes = await notificationsOf(applicationId);
    expect(notes.map(n => n.dedupeKey).sort()).toEqual(
      [
        `deadline:${deadlineId}:r1:${seed.users.applicant}`,
        `deadline:${deadlineId}:r1:${seed.users.proxy_applicant}`,
      ].sort()
    );
    expect(notes.every(n => n.kind === "completion_reminder_1" && n.audience === "applicant")).toBe(
      true
    );
    expect(
      (await eventsOf(applicationId)).filter(e => e.transitionKey === "send_reminder")
    ).toHaveLength(1);

    // التذكير الثاني في موعده، ومرتين أيضًا.
    const second = new Date(SCHEDULE.reminder2DueAt.getTime() + 5 * 60 * 1000);
    expect(await runDeadlineReminders(jobCtx(second))).toMatchObject({ processedCount: 1 });
    expect(await runDeadlineReminders(jobCtx(second))).toMatchObject({ processedCount: 0 });
    notes = await notificationsOf(applicationId);
    expect(notes).toHaveLength(4);
    expect(notes.filter(n => n.kind === "completion_reminder_2")).toHaveLength(2);
    expect(new Set(notes.map(n => n.dedupeKey)).size).toBe(4);
    expect(
      (await eventsOf(applicationId)).filter(e => e.eventType === "deadline_auto_extended")
    ).toHaveLength(0);
  });

  it("لا تذكير قبل موعده، ولا لطلب لم يعد ينتظر الاستكمال، ولا لمهلة مغلقة", async () => {
    const early = await submittedApplication();
    await openDeadline(early);
    const done = await submittedApplication({
      verificationStatus: "in_progress",
      state: "under_review",
    });
    await openDeadline(done);
    const closed = await submittedApplication();
    const closedDeadline = await openDeadline(closed);
    await t.db
      .update(applicationDeadlines)
      .set({ status: "satisfied", openKey: null })
      .where(eq(applicationDeadlines.id, closedDeadline));
    expect(
      await runDeadlineReminders(jobCtx(new Date(SCHEDULE.reminder1DueAt.getTime() - 1000)))
    ).toMatchObject({ processedCount: 0 });
    // done وclosed لا يُذكَّران حتى بعد الموعد؛ early وحده يُذكَّر.
    expect(
      await runDeadlineReminders(jobCtx(new Date(SCHEDULE.reminder1DueAt.getTime() + 1000)))
    ).toMatchObject({ processedCount: 1 });
    expect(await notificationsOf(done)).toHaveLength(0);
    expect(await notificationsOf(closed)).toHaveLength(0);
  });

  it("WORKFLOW_FREEZE=true: لا تذكير ولا إغلاق ولا فشل مسجل، ثم يعوض التمديد التلقائي التأخر بعد رفع التجميد", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    const frozen = { WORKFLOW_FREEZE: "true" };
    const during = new Date(SCHEDULE.reminder1DueAt.getTime() + 2 * DAY);
    expect(await runDeadlineReminders(jobCtx(during, { env: frozen }))).toEqual({
      processedCount: 0,
      note: "workflow_frozen",
    });
    expect(await runCompletionExpiry(jobCtx(during, { env: frozen }))).toEqual({
      processedCount: 0,
      note: "workflow_frozen",
    });
    expect(await notificationsOf(applicationId)).toHaveLength(0);
    expect(await runDeadlineReminders(jobCtx(during))).toMatchObject({ processedCount: 1 });
    expect((await deadlineRow(deadlineId)).dueAt.getTime()).toBe(
      SCHEDULE.dueAt.getTime() + 2 * DAY
    );
  });

  it("تذكير متأخر أكثر من 24 ساعة يمدد dueAt بالفرق (deadline_auto_extended) مرة واحدة، ويحمل التذكير الموعد الجديد", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    const late = new Date(SCHEDULE.reminder1DueAt.getTime() + 3 * DAY + 90 * 1000);
    expect(await runDeadlineReminders(jobCtx(late))).toMatchObject({ processedCount: 1 });
    expect(await runDeadlineReminders(jobCtx(late))).toMatchObject({ processedCount: 0 });
    const deadline = await deadlineRow(deadlineId);
    const delta = late.getTime() - SCHEDULE.reminder1DueAt.getTime();
    expect(deadline.dueAt.toISOString()).toBe(
      new Date(SCHEDULE.dueAt.getTime() + delta).toISOString()
    );
    expect(deadline.reminder2DueAt?.toISOString()).toBe(
      new Date(SCHEDULE.reminder2DueAt.getTime() + delta).toISOString()
    );
    expect(deadline.reminder1SentAt?.toISOString()).toBe(late.toISOString());
    expect(deadline.extensionReason).toBe("auto_extended_late_reminder");
    expect(deadline.id).toBe(deadlineId);
    const notes = await notificationsOf(applicationId);
    expect(notes.map(n => n.dedupeKey).sort()).toEqual(
      [
        `deadline:${deadlineId}:r1:${seed.users.applicant}`,
        `deadline:${deadlineId}:r1:${seed.users.proxy_applicant}`,
        `deadline:${deadlineId}:x1:${seed.users.applicant}`,
        `deadline:${deadlineId}:x1:${seed.users.proxy_applicant}`,
      ].sort()
    );
    const due = formatRiyadhDateTime(deadline.dueAt);
    for (const note of notes) expect(note.body).toContain(due.dateAr);
    const extended = (await eventsOf(applicationId)).filter(
      e => e.eventType === "deadline_auto_extended"
    );
    expect(extended).toHaveLength(1);
    expect(extended[0]).toMatchObject({
      reasonCode: "auto_extended_late_reminder",
      actorRole: "system",
      actorUserId: null,
    });
  });

  it("بعد توقف طويل: لا يقع تذكيران وإغلاق في دقائق (الأول يمدد المهلة، والثاني لا يُرسل في النبضة نفسها، ولا إغلاق)", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    const back = new Date(SCHEDULE.dueAt.getTime() + 5 * DAY);
    await runDeadlineReminders(jobCtx(back));
    await runCompletionExpiry(jobCtx(back));
    const minutesLater = new Date(back.getTime() + 10 * 60 * 1000);
    await runDeadlineReminders(jobCtx(minutesLater));
    await runCompletionExpiry(jobCtx(minutesLater));
    const deadline = await deadlineRow(deadlineId);
    expect(deadline.status).toBe("open");
    expect(deadline.reminder1SentAt).not.toBeNull();
    expect(deadline.reminder2SentAt).toBeNull();
    expect(deadline.dueAt.getTime()).toBeGreaterThan(back.getTime() + 6 * DAY);
    expect((await appRow(applicationId)).requestStatus).toBe("submitted");
  });

  // ── الإغلاق الإداري ──

  it("الإغلاق الإداري فقط بعد 24 ساعة على الأقل من التذكير الثاني وبعد نهاية يوم الرياض للمهلة، ومرة واحدة", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    // التذكير الثاني تأخر 22 ساعة (دون التمديد): الإغلاق عند reminder2SentAt + 24 ساعة، أي بعد dueAt بـ 22 ساعة.
    await runDeadlineReminders(jobCtx(SCHEDULE.reminder1DueAt));
    const r2 = new Date(SCHEDULE.reminder2DueAt.getTime() + 22 * HOUR);
    await runDeadlineReminders(jobCtx(r2));
    const eligibleAt = new Date(r2.getTime() + DAY);
    expect(eligibleAt.getTime()).toBeGreaterThan(SCHEDULE.dueAt.getTime());
    expect(
      await runCompletionExpiry(jobCtx(new Date(SCHEDULE.dueAt.getTime() + HOUR)))
    ).toMatchObject({ processedCount: 0 });
    expect(await runCompletionExpiry(jobCtx(new Date(eligibleAt.getTime() - 1000)))).toMatchObject({
      processedCount: 0,
    });
    expect(await runCompletionExpiry(jobCtx(eligibleAt))).toMatchObject({ processedCount: 1 });
    expect(await runCompletionExpiry(jobCtx(new Date(eligibleAt.getTime() + HOUR)))).toMatchObject({
      processedCount: 0,
    });

    const app = await appRow(applicationId);
    expect(app).toMatchObject({
      requestStatus: "administratively_closed",
      closedReasonCode: "completion_timeout",
      state: "closed",
    });
    expect(await deadlineRow(deadlineId)).toMatchObject({ status: "expired", openKey: null });
    expect(
      (
        await t.db
          .select()
          .from(completionRequests)
          .where(eq(completionRequests.applicationId, applicationId))
      )[0].status
    ).toBe("expired");
    const closing = (await notificationsOf(applicationId)).filter(
      n => n.kind === "administratively_closed" || n.kind === "application_closed_staff"
    );
    expect(closing.map(n => n.dedupeKey).sort()).toEqual(
      [seed.users.applicant, seed.users.proxy_applicant, seed.users.researcher]
        .map(id => `deadline:${deadlineId}:expire:${id}`)
        .sort()
    );
    expect(closing.find(n => n.recipientUserId === seed.users.researcher)).toMatchObject({
      kind: "application_closed_staff",
      audience: "staff",
    });
    const closeEvents = (await eventsOf(applicationId)).filter(
      e => e.transitionKey === "administrative_close"
    );
    expect(closeEvents).toHaveLength(1);
    expect(closeEvents[0]).toMatchObject({
      idempotencyActor: "system",
      idempotencyKey: `sys:deadline:${deadlineId}:expire`,
    });
  });

  it("لا إغلاق قبل التذكير الثاني ولو انقضت المهلة، ولا إغلاق لطلب استكمال مرحّل بلا مهلة", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    await t.db
      .update(applicationDeadlines)
      .set({ reminder1SentAt: SCHEDULE.reminder1DueAt })
      .where(eq(applicationDeadlines.id, deadlineId));
    expect(
      await runCompletionExpiry(jobCtx(new Date(SCHEDULE.dueAt.getTime() + 10 * DAY)))
    ).toMatchObject({ processedCount: 0 });
    const legacy = await submittedApplication();
    await t.db.insert(completionRequests).values({
      applicationId: legacy,
      deadlineId: null,
      source: "legacy_migration",
      items: [{ ...LEGACY_COMPLETION_REQUEST.item }],
      applicantInstructions: LEGACY_COMPLETION_REQUEST.applicantInstructions,
      status: "open",
    });
    await runDeadlineReminders(jobCtx(new Date(SCHEDULE.dueAt.getTime() + 400 * DAY)));
    await runCompletionExpiry(jobCtx(new Date(SCHEDULE.dueAt.getTime() + 400 * DAY)));
    expect((await appRow(legacy)).requestStatus).toBe("submitted");
    expect(await notificationsOf(legacy)).toHaveLength(0);
  });

  it("المهلة الممددة (T07) لا يغلقها المجدول بمعرّف المهلة القديمة", async () => {
    const applicationId = await submittedApplication();
    const oldId = await openDeadline(applicationId);
    const sent = {
      reminder1SentAt: SCHEDULE.reminder1DueAt,
      reminder2SentAt: SCHEDULE.reminder2DueAt,
    };
    await t.db.update(applicationDeadlines).set(sent).where(eq(applicationDeadlines.id, oldId));
    const eligible = administrativeCloseEligibleAt({ dueAt: SCHEDULE.dueAt, ...sent })!;
    // T07 (supersede_and_open) كما يطبقه deadlines.ts: القديمة superseded، وجديدة مرتبطة بها بموعد بعد 30 يومًا، والطلب ينتقل إليها.
    await t.db
      .update(applicationDeadlines)
      .set({
        status: "superseded",
        openKey: null,
        closedAt: eligible,
        closedReason: "extend_completion",
      })
      .where(eq(applicationDeadlines.id, oldId));
    const extended = completionDeadlineSchedule(eligible, SNAPSHOT);
    const created = await t.db.insert(applicationDeadlines).values({
      applicationId,
      kind: "completion",
      status: "open",
      startsAt: eligible,
      dueAt: extended.dueAt,
      policySnapshot: SNAPSHOT,
      reminder1DueAt: extended.reminder1DueAt,
      reminder2DueAt: extended.reminder2DueAt,
      openKey: `${applicationId}:completion`,
      extendedFromDeadlineId: oldId,
      createdByUserId: seed.users.researcher,
    });
    const newId = Number(created[0].insertId);
    await t.db
      .update(completionRequests)
      .set({ deadlineId: newId })
      .where(eq(completionRequests.applicationId, applicationId));

    const at = new Date(eligible.getTime() + HOUR);
    expect(await runCompletionExpiry(jobCtx(at))).toMatchObject({ processedCount: 0 });
    // استدعاء صريح بالمعرّف القديم (سباق بين الاختيار والقفل): يُرفض أو يُتخطى، ولا يغلق في الحالتين.
    await runTransitions(
      { kind: "system", actorUserId: null, actorRole: "system", reason: "completion_expiry" },
      {
        applicationId,
        steps: administrativeCloseSteps(oldId),
        idempotencyKey: `sys:deadline:${oldId}:expire`,
        now: at,
      }
    ).catch(() => undefined);
    // والمعالج وحده تحت القفل يتخطى بلا خطأ.
    const handled = await t.db.transaction(async tx =>
      administrativeCloseHandler({
        tx,
        app: { ...(await appRow(applicationId)), axes: axesFromRow(await appRow(applicationId)) },
        axes: axesFromRow(await appRow(applicationId)),
        actor: { kind: "system", actorUserId: null, actorRole: "system", reason: "test" },
        card: TRANSITIONS.administrative_close,
        input: { deadlineId: oldId },
        now: at,
        config: SAFE_DEFAULT_WORKFLOW_CONFIG,
      })
    );
    expect(handled).toEqual({ skip: true });
    expect((await appRow(applicationId)).requestStatus).toBe("submitted");
    expect(await deadlineRow(newId)).toMatchObject({ status: "open" });
    expect(
      (await notificationsOf(applicationId)).filter(n => n.kind === "administratively_closed")
    ).toHaveLength(0);
  });

  // ── الرسائل النصية ──

  it("sms_dispatch: رسالة واحدة لكل صف معلّق، بنص بلا أرقام ولا بيانات، ولا تكرار عند التشغيل مرتين، وبلا جوال أو لنوع غير مؤهل: skipped", async () => {
    const applicationId = await submittedApplication();
    const now = new Date("2026-11-01T10:00:00Z");
    const queued = async (kind: string, recipientUserId = seed.users.applicant) => {
      const id = Number(
        (
          await t.db.insert(userNotifications).values({
            recipientUserId,
            applicationId,
            title: "عنوان",
            body: "متن فيه الهوية والموعد 123456",
            kind,
            audience: "applicant",
            createdAt: now,
            sentAt: now,
          })
        )[0].insertId
      );
      await t.db.insert(notificationDeliveries).values({
        notificationId: id,
        channel: "sms",
        status: "pending",
        nextAttemptAt: now,
        createdAt: now,
      });
      return id;
    };
    const eligible = await queued("completion_reminder_1");
    const notEligible = await queued("application_submitted");
    const noPhone = await queued("completion_requested", seed.users.proxy_applicant);
    const sent: Array<{ to: string; message: string }> = [];
    const run = createSmsDispatch({
      sender: { name: "webhook", send: async (to, message) => void sent.push({ to, message }) },
    });
    expect(await run(jobCtx(now))).toMatchObject({ processedCount: 1 });
    expect(await run(jobCtx(new Date(now.getTime() + HOUR)))).toMatchObject({ processedCount: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toBe(`تذكير: استكمال طلبك. ${smsFooterAr()}`);
    expect(sent[0].message).not.toMatch(/\d/);
    const deliveries = await t.db
      .select()
      .from(notificationDeliveries)
      .where(inArray(notificationDeliveries.notificationId, [eligible, notEligible, noPhone]));
    const byId = new Map(deliveries.map(d => [d.notificationId, d]));
    expect(byId.get(eligible)).toMatchObject({ status: "sent", attempts: 1 });
    expect(byId.get(notEligible)).toMatchObject({
      status: "skipped",
      lastError: "kind_not_sms_eligible",
    });
    expect(byId.get(noPhone)).toMatchObject({ status: "skipped", lastError: "no_phone" });
  });

  it("sms_dispatch لا يرسل إلى حساب عُطّل بعد إدراج الإشعار، ويعلّم الصف skipped برمز recipient_inactive", async () => {
    const applicationId = await submittedApplication();
    const now = new Date("2026-11-01T10:00:00Z");
    const id = Number(
      (
        await t.db.insert(userNotifications).values({
          recipientUserId: seed.users.applicant,
          applicationId,
          title: "عنوان",
          body: "متن",
          kind: "completion_reminder_1",
          audience: "applicant",
          createdAt: now,
          sentAt: now,
        })
      )[0].insertId
    );
    await t.db.insert(notificationDeliveries).values({
      notificationId: id,
      channel: "sms",
      status: "pending",
      nextAttemptAt: now,
      createdAt: now,
    });
    await t.raw.query("UPDATE users SET disabledAt = NOW() WHERE id = ?", [seed.users.applicant]);
    const sent: string[] = [];
    const run = createSmsDispatch({
      sender: { name: "webhook", send: async to => void sent.push(to) },
    });
    await run(jobCtx(now));
    expect(sent).toEqual([]);
    const [delivery] = await t.db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.notificationId, id));
    expect(delivery).toMatchObject({ status: "skipped", lastError: "recipient_inactive" });
  });

  it("sms_dispatch: ثلاث محاولات بتأخير أسي ثم failed، والمهمة تُسجَّل فاشلة", async () => {
    const applicationId = await submittedApplication();
    const now = new Date("2026-11-01T10:00:00Z");
    const id = Number(
      (
        await t.db.insert(userNotifications).values({
          recipientUserId: seed.users.applicant,
          applicationId,
          title: "عنوان",
          body: "متن",
          kind: "administratively_closed",
          audience: "applicant",
          createdAt: now,
          sentAt: now,
        })
      )[0].insertId
    );
    await t.db.insert(notificationDeliveries).values({
      notificationId: id,
      channel: "sms",
      status: "pending",
      nextAttemptAt: now,
      createdAt: now,
    });
    let attempts = 0;
    const run = createSmsDispatch({
      sender: {
        name: "webhook",
        send: async () => {
          attempts += 1;
          throw new Error("provider down");
        },
      },
    });
    await run(jobCtx(now));
    await run(jobCtx(new Date(now.getTime() + 60 * 1000))); // قبل حلول المحاولة الثانية (دقيقتان)
    expect(attempts).toBe(1);
    await run(jobCtx(new Date(now.getTime() + 2 * 60 * 1000)));
    expect(attempts).toBe(2);
    await expect(run(jobCtx(new Date(now.getTime() + 7 * 60 * 1000)))).rejects.toMatchObject({
      processedCount: 0,
    });
    expect(attempts).toBe(3);
    const [delivery] = await t.db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.notificationId, id));
    expect(delivery).toMatchObject({ status: "failed", attempts: 3, lastError: "provider down" });
  });

  // ── المجدول ──

  it("نبضة المجدول: GET_LOCK وصف job_runs لكل مهمة، ومهمة فاشلة لا توقف البقية، وصفوف running القديمة abandoned", async () => {
    const lockName = `istihqaq_test_jobs_${Math.random().toString(36).slice(2, 10)}`;
    await t.db.insert(jobRuns).values({
      jobName: "deadline_reminders",
      startedAt: new Date(Date.now() - 2 * HOUR),
      status: "running",
    });
    const calls: string[] = [];
    const jobs: JobDefinition[] = [
      {
        name: "deadline_reminders",
        phase: "casework",
        runOnStartup: false,
        enabled: () => true,
        run: async ctx => {
          calls.push(`r@${ctx.now.toISOString()}:${ctx.batchLimit}`);
          throw Object.assign(new Error("عطل تجريبي"), { processedCount: 2 });
        },
      },
      {
        name: "completion_expiry",
        phase: "casework",
        runOnStartup: false,
        enabled: () => true,
        run: async () => {
          calls.push("e");
          return { processedCount: 5, note: "ok" };
        },
      },
    ];
    const now = new Date("2026-12-01T00:00:00Z");
    const scheduler = createScheduler({
      databaseUrl: t.url,
      getDb: async () => t.db,
      lockName,
      intervalSeconds: 300,
      jobsFor: () => jobs,
      log: () => undefined,
      env: {},
    });
    const report = await scheduler.runBeat(1, now);
    expect(report).toMatchObject({ status: "ran", abandoned: 1 });
    expect(report.jobs.map(job => [job.name, job.status, job.processedCount])).toEqual([
      ["deadline_reminders", "failed", 2],
      ["completion_expiry", "succeeded", 5],
    ]);
    expect(calls).toEqual([`r@${now.toISOString()}:200`, "e"]);
    const runs = await t.db.select().from(jobRuns);
    expect(runs.map(run => run.status).sort()).toEqual(["abandoned", "failed", "succeeded"]);
    expect(runs.find(run => run.status === "failed")).toMatchObject({
      jobName: "deadline_reminders",
      processedCount: 2,
      errorMessage: "عطل تجريبي",
    });
    // audit.jobRuns: الأحدث أولًا وبأعمدة السجل وحدها، وتصفية باسم المهمة.
    const listed = await listJobRuns(t.db, { limit: 10, jobName: "deadline_reminders" });
    expect(listed.map(run => run.status).sort()).toEqual(["abandoned", "failed"]);
    expect(Object.keys(listed[0]).sort()).toEqual([
      "errorMessage",
      "finishedAt",
      "id",
      "jobName",
      "processedCount",
      "startedAt",
      "status",
    ]);

    // نسخة أخرى تحجز القفل: skipped_locked ولا تشغيل.
    const other = await mysql.createConnection({ uri: t.url });
    try {
      await other.query("SELECT GET_LOCK(?, 0)", [lockName]);
      const locked = await scheduler.runBeat(2, now);
      expect(locked.status).toBe("skipped_locked");
      expect(calls).toHaveLength(2);
      expect(
        (await t.db.select().from(jobRuns).where(eq(jobRuns.status, "skipped_locked")))
          .map(run => run.jobName)
          .sort()
      ).toEqual(["completion_expiry", "deadline_reminders"]);
    } finally {
      await other.end();
    }
  });

  it("النبضة تحذف من job_runs ما تجاوز مدة الاحتفاظ، وتبقي الأحدث", async () => {
    const old = new Date(Date.now() - (JOB_RUNS_RETENTION_DAYS + 1) * DAY);
    const recent = new Date(Date.now() - (JOB_RUNS_RETENTION_DAYS - 1) * DAY);
    await t.db.insert(jobRuns).values([
      { jobName: "deadline_reminders", startedAt: old, finishedAt: old, status: "succeeded" },
      {
        jobName: "completion_expiry",
        startedAt: old,
        finishedAt: old,
        status: "failed",
        errorMessage: "قديم",
      },
      { jobName: "deadline_reminders", startedAt: recent, finishedAt: recent, status: "succeeded" },
    ]);
    const scheduler = createScheduler({
      databaseUrl: t.url,
      getDb: async () => t.db,
      lockName: `istihqaq_test_prune_${Math.random().toString(36).slice(2, 10)}`,
      intervalSeconds: 300,
      jobsFor: () => [
        {
          name: "completion_expiry",
          phase: "casework",
          runOnStartup: false,
          enabled: () => true,
          run: async () => ({ processedCount: 0 }),
        },
      ],
      log: () => undefined,
      env: {},
    });
    expect(await scheduler.runBeat(1, new Date())).toMatchObject({ status: "ran" });
    const runs = await t.db.select().from(jobRuns);
    expect(
      runs.filter(run => run.startedAt.getTime() < Date.now() - JOB_RUNS_RETENTION_DAYS * DAY)
    ).toEqual([]);
    expect(
      runs.filter(run => Math.abs(run.startedAt.getTime() - recent.getTime()) < 1000)
    ).toHaveLength(1);
    expect(
      runs.filter(run => run.jobName === "completion_expiry" && run.status === "succeeded")
    ).toHaveLength(1);
  });

  it("runJobsOnce بساعة مزاحة: نبضة واحدة بالمهام الحقيقية، والتذكير الأول يُرسل مرة واحدة ولو شُغّل الأمر مرتين", async () => {
    const applicationId = await submittedApplication();
    const deadlineId = await openDeadline(applicationId);
    const options = {
      databaseUrl: t.url,
      getDb: async () => t.db,
      lockName: `istihqaq_test_once_${Math.random().toString(36).slice(2, 10)}`,
      log: () => undefined,
      env: {} as NodeJS.ProcessEnv,
      now: new Date(SCHEDULE.reminder1DueAt.getTime() + HOUR),
    };
    const first = await runJobsOnce(options);
    expect(first.status).toBe("ran");
    // ترتيب المهام في النبضة: دراسة الحالة، ثم نسخ السياسة المجدولة، ثم الاعتراض وإعادة التحقق الدوري، ثم تنظيف الملفات اليتيمة (sms_dispatch معطلة هنا لأن env فارغ).
    expect(first.jobs.map(job => job.name)).toEqual([
      "deadline_reminders",
      "completion_expiry",
      "activate_scheduled_versions",
      "move_to_successor_version",
      "appeal_window_expiry",
      "periodic_reverification",
      "cleanup_orphan_uploads",
    ]);
    expect(
      first.jobs.find(job => job.name === "deadline_reminders"),
      JSON.stringify(first)
    ).toMatchObject({ status: "succeeded", processedCount: 1 });
    const second = await runJobsOnce(options);
    expect(second.jobs.find(job => job.name === "deadline_reminders")).toMatchObject({
      status: "succeeded",
      processedCount: 0,
    });
    expect(
      (await notificationsOf(applicationId)).filter(n => n.deadlineId === deadlineId)
    ).toHaveLength(2);
  });

  it("stop() ينتظر النبضة الجارية ولا يبدأ مهمة بعده، وJOBS_ENABLED=false لا يبدأ المجدول", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const calls: string[] = [];
    const jobs: JobDefinition[] = [
      {
        name: "deadline_reminders",
        phase: "casework",
        runOnStartup: true,
        enabled: () => true,
        run: async () => {
          calls.push("a");
          await gate;
          return { processedCount: 0 };
        },
      },
      {
        name: "completion_expiry",
        phase: "casework",
        runOnStartup: true,
        enabled: () => true,
        run: async () => {
          calls.push("b");
          return { processedCount: 0 };
        },
      },
    ];
    const scheduler = createScheduler({
      databaseUrl: t.url,
      getDb: async () => t.db,
      lockName: `istihqaq_test_stop_${Math.random().toString(36).slice(2, 10)}`,
      jobsFor: () => jobs,
      log: () => undefined,
      env: {},
    });
    scheduler.start();
    await vi.waitFor(() => expect(calls).toEqual(["a"]), { timeout: 5000 });
    const stopping = scheduler.stop(5000);
    release();
    expect(await stopping).toBe(true);
    expect(calls).toEqual(["a"]);
    expect(scheduler.running).toBe(false);

    const disabled = createScheduler({
      databaseUrl: t.url,
      getDb: async () => t.db,
      jobsFor: () => jobs,
      log: () => undefined,
      env: { JOBS_ENABLED: "false" },
    });
    disabled.start();
    expect(disabled.running).toBe(false);
    expect(await disabled.stop()).toBe(true);
  });

  it("withNotificationKind يضيف kind: 'notification' إلى حمولة webhook دون أن يغيّر بقيتها", async () => {
    const seen: string[] = [];
    const wrapped = withNotificationKind(async (_url, init) => {
      seen.push(String(init.body));
      return new Response("ok");
    });
    await wrapped("http://127.0.0.1/sms", {
      method: "POST",
      body: JSON.stringify({ to: "+966500000000", message: "نص", sender: "منصة" }),
    });
    expect(JSON.parse(seen[0])).toEqual({
      to: "+966500000000",
      message: "نص",
      sender: "منصة",
      kind: "notification",
    });
  });
});
