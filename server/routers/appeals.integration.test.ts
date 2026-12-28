/**
 * الاعتراض على MySQL حقيقية عبر الموجّهات والمنفّذ الحقيقيين
 * 1) T27 من صاحب الطلب: صف received ومرفقاته خارج ملف الطلب بلا dataRevision، والحدث بلا نص الاعتراض، وإشعار المراجعين المؤهلين وحدهم.
 * 2) المدخل بالنيابة: filedOnBehalf = 1 وإشعار المستفيد إلزامي؛ ومدخل ليس مدخل الطلب، ومتقدم آخر: FORBIDDEN.
 * 3) الاعتراض المتأخر appeal_window_closed بساعة مزاحة بعد dueAt قبل عمل المهمة ثم بعدها، وقبل الحد يُقبل.
 * 4) اعتراض ثانٍ مفتوح appeal_open، واعتراضان بـ Promise.all: صف واحد.
 * 5) القاعدة 8: صاحب القرار والطرف والدارس والمصوّت وصاحب القرار السابق في السلسلة ومن أعاد الفتح ممنوعون في T28 وT29، ولا يرونه في الطابور.
 * 6) المقبول من نوع البيانات: T29 ثم T22 في معاملة واحدة، فتقييم changeKind = appeal، وإعادة عرض، وقرار بديل مرتبط بالأصل والاعتراض.
 * 7) طلب الاستثناء: تفويض غير الفاعل أو منتهٍ أو ملغى أو لمنتج آخر أو بحد أقل: FORBIDDEN، والصالح يُكتب.
 * 8) المصوّت صاحب decision.reopen لا يعيد الفتح (القاعدة 3 الموسعة) ولو قُبل الاعتراض بيد غيره.
 * 9) مرفق كشف حساب قديم من اعتراض مرفوض لا يعطي evidence_expired ولا evidence_pending لقرار لاحق بعد إعادة فتح بيد موظف.
 * 10) appeals.mine بلا هوية المراجع ولا الفصل الداخلي، وappeals.detail (IDOR وسبب المنع)، ومنع التكرار.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDeadlines,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  authorityDelegations,
  supportApplications,
  supportTypes,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import {
  COMPLETE_DATA,
  STUDY_NOTE,
  actors,
  contextFor,
  key,
  pdf,
} from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";
import { appRouter } from "../routers";
import { runTransitions } from "../workflow/executor";
import { step, workflowCauseOf } from "../workflow/contract";
import { fileAppealHandler } from "../domain/appeals";
import { runAppealWindowExpiry } from "../jobs/appealWindowExpiry";
import type { Role } from "@shared/permissions";
import {
  APPLICANT_APPEAL_ROW_KEYS,
  fieldPaths,
  projectionViolations,
} from "@shared/workflow/projections";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const STATEMENT = "بياناتي في الطلب غير صحيحة، فدخلي الشهري تغيّر وأرفقت كشف الحساب الذي يثبت ذلك.";
const RESOLUTION = "راجعت المرفق فوجدته يثبت تغيّر الدخل، فيُعاد فتح القرار لإعادة الدراسة.";
const RESOLVED_REASON = "قُبل اعتراضك وستُعاد دراسة طلبك بالبيانات المصححة.";

describeWithMysql("الاعتراض: T27 وT28 وT29 والقاعدة 8 والتفويض والمهلة", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const api = (id: number, roles: readonly Role[]) => appRouter.createCaller(contextFor(id, roles));
  /** حساب البذرة بدور صاحب الاعتماد (appeal.review وdecision.reopen): القاعدة 8 بالمعرّف لا بالدور. */
  const reviewer = (id: number) => api(id, ["approval_authority"]).appeals;

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const decide = (caller: typeof as.chair, id: number, roundId: number) =>
    caller.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
  const latestDecision = async (id: number) =>
    (
      await t.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, id))
        .orderBy(desc(applicationDecisions.id))
        .limit(1)
    )[0];
  /** طلب بقرار نهائي (T20) ومهلة اعتراض مفتوحة. */
  const decided = async (options: Parameters<typeof fx.closedRound>[1] = {}, id?: number) => {
    const applicationId = id ?? (await fx.submitVerified());
    const { roundId, packageId } = await fx.closedRound(applicationId, options);
    await decide(as.chair, applicationId, roundId);
    return { id: applicationId, roundId, packageId, decision: await latestDecision(applicationId) };
  };
  const appealRow = async (appealId: number) =>
    (await t.db.select().from(applicationAppeals).where(eq(applicationAppeals.id, appealId)))[0];
  const appealsOf = (id: number) =>
    t.db.select().from(applicationAppeals).where(eq(applicationAppeals.applicationId, id));
  const notices = (id: number, kind: string) =>
    t.db
      .select({ userId: userNotifications.recipientUserId, body: userNotifications.body })
      .from(userNotifications)
      .where(and(eq(userNotifications.applicationId, id), eq(userNotifications.kind, kind)));
  type Party = "applicant" | "otherApplicant" | "proxy";
  const partyApi = (who: Party) =>
    (who === "proxy"
      ? api(seed.users.proxy_applicant, ["proxy_applicant"])
      : api(seed.users[who], ["applicant"])
    ).appeals;
  const fileAs = (
    who: Party,
    id: number,
    type: "data_correction" | "rule_application" | "exception_request" = "data_correction",
    documents?: ReturnType<typeof pdf>[]
  ) =>
    partyApi(who).file({
      applicationId: id,
      type,
      statement: STATEMENT,
      ...(documents ? { documents } : {}),
      idempotencyKey: key(),
    });
  const reviewStarted = async (appealId: number, by = seed.users.approval_authority) =>
    reviewer(by).startReview({ appealId, idempotencyKey: key() });
  const stopsOf = (error: unknown) => workflowCauseOf(error)?.stops ?? [];

  it("T27 من صاحب الطلب: صف received بمرفقاته خارج ملف الطلب ودون dataRevision، والحدث بلا نص الاعتراض، والمراجعون المؤهلون وحدهم يُشعَرون", async () => {
    const { id, decision } = await decided();
    const before = await fx.appRow(id);
    const { appealId, axes } = await fileAs("applicant", id, "data_correction", [
      pdf("bank_statement"),
    ]);
    expect(axes.appeal).toBe("received");
    const [window] = await t.db
      .select()
      .from(applicationDeadlines)
      .where(
        and(
          eq(applicationDeadlines.applicationId, id),
          eq(applicationDeadlines.kind, "appeal_window")
        )
      );
    expect(await appealRow(appealId)).toMatchObject({
      applicationId: id,
      decisionId: decision.id,
      type: "data_correction",
      status: "received",
      statement: STATEMENT,
      filedByUserId: seed.users.applicant,
      filedOnBehalf: 0,
      deadlineId: window.id,
      openKey: String(id),
      reviewerUserId: null,
    });
    const [document] = await t.db
      .select()
      .from(applicationDocuments)
      .where(eq(applicationDocuments.appealId, appealId));
    expect(document).toMatchObject({
      applicationId: id,
      documentType: "bank_statement",
      visibility: "applicant",
      uploadState: "submitted",
      verificationState: "pending",
      uploadedByUserId: seed.users.applicant,
    });
    const after = await fx.appRow(id);
    expect(after.dataRevision).toBe(before.dataRevision);
    expect(after.stateVersion).toBe(before.stateVersion + 1);
    // خارج ملف الطلب: الباحث لا يراه في تفاصيل الطلب (fileDocumentsWhere)، والمتقدم يرى ما رفعه.
    const staffView = (await as.researcher.details({ applicationId: id })) as unknown as {
      documents: Array<{ id: number }>;
    };
    expect(staffView.documents.map(item => item.id)).not.toContain(document.id);
    const applicantView = (await as.applicant.details({ applicationId: id })) as unknown as {
      documents: Array<{ id: number }>;
    };
    expect(applicantView.documents.map(item => item.id)).toContain(document.id);
    const [event] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.transitionKey, "file_appeal")
        )
      );
    expect(event.applicantMessage).toBe("استلمنا اعتراضك.");
    expect(JSON.stringify(event.metadata)).not.toContain(STATEMENT.slice(0, 20));
    expect(event.metadata).toMatchObject({
      appealId,
      decisionId: decision.id,
      filedOnBehalf: 0,
      documentCount: 1,
    });
    // القاعدة 8 في المستلمين: صاحبا الاعتماد المستقلان وحدهما، ولا إشعار للمستفيد لأن الفاعل صاحب الطلب.
    expect((await notices(id, "appeal_filed")).map(item => item.userId).sort()).toEqual(
      [seed.users.approval_authority, seed.users.authority2].sort()
    );
    expect(await notices(id, "appeal_filed_notice")).toEqual([]);
  });

  it("المدخل بالنيابة: filedOnBehalf = 1 وإشعار المستفيد appeal_filed_notice إلزامي؛ ومدخل ليس مدخل الطلب ومتقدم آخر وموظف: FORBIDDEN", async () => {
    const created = await as.proxy.submitOnBehalf({
      beneficiaryPhone: "0551230009",
      beneficiaryName: "مستفيد الاعتراض",
      capacity: "relative",
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity"), pdf("proxy_authorization")],
      idempotencyKey: key(),
    });
    const id = created.applicationId;
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    await decided({}, id);
    const beneficiary = (await fx.appRow(id)).applicantUserId;
    // متقدم آخر وموظف بلا appeal.file: FORBIDDEN، ولا صف.
    await expect(fileAs("otherApplicant", id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api(seed.users.researcher, ["researcher"]).appeals.file({
        applicationId: id,
        type: "data_correction",
        statement: STATEMENT,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { appealId } = await fileAs("proxy", id);
    expect(await appealRow(appealId)).toMatchObject({
      filedOnBehalf: 1,
      filedByUserId: seed.users.proxy_applicant,
    });
    expect(await notices(id, "appeal_filed_notice")).toEqual([
      { userId: beneficiary, body: expect.stringContaining("قدّم مدخل الطلب بالنيابة اعتراضًا") },
    ]);
    expect(await as.proxy.details({ applicationId: id }).catch(() => null)).not.toBeNull();
    // إسقاط appeals.mine للمدخل وللمستفيد بقائمة السماح نفسها المعتمدة في READ_CONTRACT (fieldPaths("[]", APPLICANT_APPEAL_ROW_KEYS)).
    const allow = fieldPaths("[]", APPLICANT_APPEAL_ROW_KEYS);
    for (const [label, caller] of [
      ["المدخل", api(seed.users.proxy_applicant, ["proxy_applicant"])],
      ["المستفيد", api(beneficiary, ["applicant"])],
    ] as const) {
      const rows = await caller.appeals.mine();
      expect(
        rows.map(row => row.appealId),
        label
      ).toEqual([appealId]);
      expect(projectionViolations(rows, allow), label).toEqual([]);
      expect(rows[0], label).toMatchObject({
        filedOnBehalf: true,
        status: "received",
        outcome: null,
        applicantReasonAr: null,
      });
      for (const hidden of [
        "reviewerUserId",
        "resolvedByUserId",
        "resolution",
        "statement",
        "openKey",
        "delegationId",
        "filedByUserId",
      ])
        expect(Object.keys(rows[0]), `${label}: ${hidden}`).not.toContain(hidden);
    }
    expect(await api(seed.users.otherApplicant, ["applicant"]).appeals.mine()).toEqual([]);
    // مدخل بالنيابة يعترض على طلب لم يدخله (طلب صاحبه قدّمه بنفسه): FORBIDDEN.
    const own = await decided();
    await expect(fileAs("proxy", own.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await appealsOf(own.id)).toEqual([]);
  });

  it("الاعتراض المتأخر appeal_window_closed بساعة مزاحة بعد dueAt قبل عمل المهمة ثم بعدها، وقبل الحد بدقيقة يُقبل", async () => {
    const early = await decided();
    const late = await decided();
    const windowOf = async (id: number) =>
      (
        await t.db
          .select()
          .from(applicationDeadlines)
          .where(
            and(
              eq(applicationDeadlines.applicationId, id),
              eq(applicationDeadlines.kind, "appeal_window")
            )
          )
      )[0];
    const lateWindow = await windowOf(late.id);
    const afterDue = new Date(lateWindow.dueAt.getTime() + 60_000);
    // المنفّذ نفسه (بلا الرفض المبكر في الموجّه) بلحظة بعد dueAt والمهلة ما زالت open: الفحص يقارن now بـ dueAt.
    const direct = await runTransitions(contextFor(seed.users.applicant, ["applicant"]), {
      applicationId: late.id,
      idempotencyKey: key(),
      now: afterDue,
      steps: [
        step(
          "file_appeal",
          { type: "data_correction", statement: STATEMENT, documents: [] },
          fileAppealHandler([])
        ),
      ],
    }).catch(error => error);
    expect(direct).toMatchObject({ code: "BAD_REQUEST" });
    expect(stopsOf(direct)).toEqual(["appeal_window_closed"]);
    expect((await windowOf(late.id)).status).toBe("open");
    // قبل الحد بدقيقة (والمهلة مفتوحة): يُقبل.
    const earlyWindow = await windowOf(early.id);
    const beforeDue = new Date(earlyWindow.dueAt.getTime() - 60_000);
    const accepted = await runTransitions(contextFor(seed.users.applicant, ["applicant"]), {
      applicationId: early.id,
      idempotencyKey: key(),
      now: beforeDue,
      steps: [
        step(
          "file_appeal",
          { type: "rule_application", statement: STATEMENT, documents: [] },
          fileAppealHandler([])
        ),
      ],
    });
    expect(accepted[0].axesAfter.appeal).toBe("received");
    // الموجّه بساعة مزاحة بعد dueAt قبل عمل المهمة.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(afterDue);
    const viaRouter = await fileAs("applicant", late.id).catch(error => error);
    expect(stopsOf(viaRouter)).toEqual(["appeal_window_closed"]);
    // ثم بعد عمل المهمة: المهلة expired، والرفض نفسه.
    const job = await runAppealWindowExpiry({
      db: t.db,
      now: afterDue,
      batchLimit: 200,
      beat: 1,
      runId: 0,
      env: {},
      log: () => undefined,
    });
    expect(job.processedCount).toBeGreaterThanOrEqual(1);
    expect(await windowOf(late.id)).toMatchObject({ status: "expired", openKey: null });
    expect(stopsOf(await fileAs("applicant", late.id).catch(error => error))).toEqual([
      "appeal_window_closed",
    ]);
    vi.useRealTimers();
    expect(await appealsOf(late.id)).toEqual([]);
  });

  it("اعتراض ثانٍ مفتوح على الطلب نفسه appeal_open، واعتراضان متزامنان بـ Promise.all: صف واحد (قيد openKey والقفل)", async () => {
    const { id } = await decided();
    await fileAs("applicant", id);
    const second = await fileAs("applicant", id).catch(error => error);
    expect(second).toMatchObject({ code: "BAD_REQUEST" });
    expect(stopsOf(second)).toEqual(["appeal_open"]);
    expect(await appealsOf(id)).toHaveLength(1);

    const other = await decided();
    const both = await Promise.allSettled([
      fileAs("applicant", other.id),
      fileAs("applicant", other.id),
    ]);
    expect(both.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(both.filter(item => item.status === "rejected")).toHaveLength(1);
    expect(await appealsOf(other.id)).toHaveLength(1);
    expect((await fx.appRow(other.id)).appealStatus).toBe("received");
  });

  it("القاعدة 8: صاحب القرار والطرف والدارس والمصوّت وصاحب القرار السابق في السلسلة ومن أعاد الفتح ممنوعون FORBIDDEN في T28 وT29 ولا يرون الاعتراض في الطابور", async () => {
    // قرار أول بيد chair2، ثم إعادة فتح بيد authority2، ثم قرار بديل بيد chair يحل محله، ثم الاعتراض على البديل.
    await fx.grantMembership(seed.users.chair2, "chair");
    const id = await fx.submitVerified();
    const first = await fx.closedRound(id, { chair: seed.users.chair2 });
    await decide(as.chair2, id, first.roundId);
    const firstDecision = await latestDecision(id);
    expect(firstDecision.decidedByUserId).toBe(seed.users.chair2);
    await as.authority2.reopenDecision({
      applicationId: id,
      reason: "إعادة فتح سابقة لتصحيح بيانات الدخل قبل القرار البديل.",
      idempotencyKey: key(),
    });
    const ids = (
      await t.db
        .select({ id: applicationDocuments.id })
        .from(applicationDocuments)
        .where(eq(applicationDocuments.applicationId, id))
    ).map(item => item.id);
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: ids.map(documentId => ({
        documentId,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    const second = await decided({}, id);
    expect(second.decision.supersedesDecisionId).toBe(firstDecision.id);
    const { appealId } = await fileAs("applicant", id);

    const barred: Array<[string, number]> = [
      ["صاحب القرار", seed.users.committee_chair],
      ["الطرف", seed.users.applicant],
      ["الدارس", seed.users.researcher],
      ["المصوّت", seed.users.committee_member],
      ["صاحب القرار السابق في السلسلة", seed.users.chair2],
      ["من أعاد الفتح", seed.users.authority2],
    ];
    const queueIds = async (userId: number) =>
      (await reviewer(userId).queue({})).items.map(item => item.appealId);
    // الطرف لا يبلغ المنفّذ أصلًا: لا نطاق قراءة موظف لطلبه (القاعدة 1) فيُرفض FORBIDDEN قبل أي كتابة؛ وبقية الممنوعين sod_violation من SOD_CHECKS.
    const expectBlocked = (label: string, blocked: unknown) => {
      expect(blocked, label).toMatchObject({ code: "FORBIDDEN" });
      if (label === "الطرف") expect(stopsOf(blocked), label).not.toContain("invalid_from_state");
      else expect(stopsOf(blocked), label).toContain("sod_violation");
    };
    for (const [label, userId] of barred) {
      expectBlocked(label, await reviewStarted(appealId, userId).catch(error => error));
      expect(await queueIds(userId), label).not.toContain(appealId);
      expect(
        (
          await reviewer(userId)
            .detail({ appealId })
            .catch(() => ({ reviewerBlockedReason: "forbidden" }))
        ).reviewerBlockedReason,
        label
      ).not.toBeNull();
    }
    expect((await appealRow(appealId)).status).toBe("received");
    // صاحب الاعتماد المستقل يراه ويبدأ مراجعته، ثم كل ممنوع لا يفصل فيه (T29).
    expect(await queueIds(seed.users.approval_authority)).toContain(appealId);
    expect(
      (await reviewer(seed.users.approval_authority).detail({ appealId })).reviewerBlockedReason
    ).toBeNull();
    await reviewStarted(appealId);
    expect(await appealRow(appealId)).toMatchObject({
      status: "under_review",
      reviewerUserId: seed.users.approval_authority,
      assignedAt: expect.any(Date),
    });
    const queued = (
      await reviewer(seed.users.approval_authority).queue({ status: "under_review" })
    ).items.find(item => item.appealId === appealId);
    expect(queued).toMatchObject({
      assignedToMe: true,
      reviewerUserId: seed.users.approval_authority,
      filedOnBehalf: false,
    });
    for (const [label, userId] of barred) {
      expectBlocked(
        label,
        await reviewer(userId)
          .resolve({
            appealId,
            outcome: "rejected",
            resolution: RESOLUTION,
            applicantReasonAr: RESOLVED_REASON,
            idempotencyKey: key(),
          })
          .catch(error => error)
      );
    }
    expect((await appealRow(appealId)).status).toBe("under_review");
  });

  it("القاعدة 8: من راجع أو فصل في اعتراض سابق على القرار نفسه أو على قرار في سلسلته ممنوع FORBIDDEN في T28 وT29 ولا يراه في الطابور ولا يُشعَر", async () => {
    const { id } = await decided();
    // اعتراض أول: بدأ مراجعته approval_authority ثم رفضه؛ ثم اعتراض ثانٍ على القرار نفسه في المهلة.
    const first = (await fileAs("applicant", id)).appealId;
    await reviewStarted(first);
    await reviewer(seed.users.approval_authority).resolve({
      appealId: first,
      outcome: "rejected",
      resolution: "المرفق لا يثبت تغيّرًا في الدخل في فترة القرار، فيبقى القرار.",
      applicantReasonAr: "رُفض اعتراضك لأن المرفق لا يثبت تغيّر الدخل.",
      idempotencyKey: key(),
    });
    const second = (await fileAs("applicant", id, "rule_application")).appealId;
    // إشعار T27 للاعتراض الثاني يصل authority2 وحده (الأول وصل الاثنين).
    expect((await notices(id, "appeal_filed")).map(item => item.userId).sort()).toEqual(
      [seed.users.approval_authority, seed.users.authority2, seed.users.authority2].sort()
    );
    const blocked = await reviewStarted(second).catch(error => error);
    expect(blocked).toMatchObject({ code: "FORBIDDEN" });
    expect(stopsOf(blocked)).toContain("sod_violation");
    expect(
      (await reviewer(seed.users.approval_authority).queue({})).items.map(item => item.appealId)
    ).not.toContain(second);
    expect((await appealRow(second)).status).toBe("received");
    // مستقل آخر يبدأ المراجعة، ثم لا يفصل فيها صاحب الفصل السابق (T29).
    await reviewStarted(second, seed.users.authority2);
    const resolveBlocked = await reviewer(seed.users.approval_authority)
      .resolve({
        appealId: second,
        outcome: "rejected",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        idempotencyKey: key(),
      })
      .catch(error => error);
    expect(resolveBlocked).toMatchObject({ code: "FORBIDDEN" });
    expect(stopsOf(resolveBlocked)).toContain("sod_violation");
    expect((await appealRow(second)).status).toBe("under_review");
    // ومن بدأ مراجعة الاعتراض المفتوح نفسه لا يُمنع بها من فصله.
    await expect(
      reviewer(seed.users.authority2).resolve({
        appealId: second,
        outcome: "rejected",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ outcome: "rejected" });
  });

  it("سبب القرار المعدّ للمتقدم يصل عبارة حالته (applications.mine وdetails وworkflow.timeline) وقراراته في details، بلا السبب الداخلي", async () => {
    const { id, decision } = await decided();
    // نتيجة سلبية للقراءة وحدها (المسار نفسه لعبارة «صدر القرار في طلبك: …»)؛ السبب في metadata حدث القرار كما كتبه الرئيس وعاينه.
    await t.db
      .update(applicationDecisions)
      .set({ result: "rejected" })
      .where(eq(applicationDecisions.id, decision.id));
    const applicant = api(seed.users.applicant, ["applicant"]);
    const expected = `صدر القرار في طلبك: ${APPROVAL_REASON}`;
    const details = (await applicant.applications.details({ applicationId: id })) as unknown as {
      applicantStatus: { headlineAr: string; detailAr?: string; nextAction?: { kind: string } };
      decisions: Array<{ id: number; applicantReasonAr?: string | null; decisionReason?: string }>;
    };
    expect(details.applicantStatus).toMatchObject({
      code: "decided",
      headlineAr: expected,
      nextAction: { kind: "file_appeal" },
    });
    expect(details.applicantStatus.detailAr ?? "").not.toContain("طلب مراجعته");
    expect(details.decisions[0]).toEqual({
      id: decision.id,
      result: "rejected",
      decidedAt: expect.any(Date),
      applicantReasonAr: APPROVAL_REASON,
    });
    const mine = (await applicant.applications.mine()) as unknown as Array<{
      application: { id: number };
      applicantStatus?: { headlineAr: string };
    }>;
    expect(mine.find(row => row.application.id === id)?.applicantStatus?.headlineAr).toBe(expected);
    const timeline = (await applicant.workflow.timeline({ applicationId: id })) as unknown as {
      applicantStatus: { headlineAr: string };
    };
    expect(timeline.applicantStatus.headlineAr).toBe(expected);
  });

  it("المقبول من نوع البيانات: T29 ثم T22 في معاملة واحدة، ثم تقييم changeKind = appeal وإعادة عرض وقرار بديل مرتبط بالأصل والاعتراض، ومرفقه يدخل الملف", async () => {
    const { id, decision } = await decided();
    const { appealId } = await fileAs("applicant", id, "data_correction", [pdf("bank_statement")]);
    await reviewStarted(appealId);
    const before = await fx.appRow(id);
    const resolved = await reviewer(seed.users.approval_authority).resolve({
      appealId,
      outcome: "accepted",
      resolution: RESOLUTION,
      applicantReasonAr: RESOLVED_REASON,
      idempotencyKey: key(),
    });
    expect(resolved.reopeningId).toEqual(expect.any(Number));
    expect(resolved.axes).toMatchObject({
      request: "submitted",
      verification: "in_progress",
      deliberation: "needs_represent",
      appeal: "resolved",
    });
    const after = await fx.appRow(id);
    expect(after.stateVersion).toBe(before.stateVersion + 1);
    expect(after.currentDecisionId).toBeNull();
    expect(await appealRow(appealId)).toMatchObject({
      status: "accepted",
      resolution: RESOLUTION,
      resolvedByUserId: seed.users.approval_authority,
      resolvedAt: expect.any(Date),
      openKey: null,
      reopeningId: resolved.reopeningId,
      delegationId: null,
      replacementDecisionId: null,
    });
    const [reopening] = await t.db
      .select()
      .from(applicationDecisionReopenings)
      .where(eq(applicationDecisionReopenings.applicationId, id));
    expect(reopening).toMatchObject({
      id: resolved.reopeningId,
      source: "appeal",
      status: "open",
      originalDecisionId: decision.id,
      requestedByUserId: seed.users.approval_authority,
    });
    expect(await notices(id, "appeal_resolved")).toEqual([
      { userId: seed.users.applicant, body: expect.stringContaining(RESOLVED_REASON) },
    ]);
    // مرفق الاعتراض المقبول في الملف الآن: يراه الباحث ويتحقق منه.
    const view = (await as.researcher.details({ applicationId: id })) as unknown as {
      documents: Array<{ id: number }>;
    };
    const [appealDocument] = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.appealId, appealId));
    expect(view.documents.map(item => item.id)).toContain(appealDocument.id);
    await as.researcher.verify({
      applicationId: id,
      verifiedData: { ...COMPLETE_DATA, monthlyIncome: 800 },
      note: "إعادة التحقق بعد قبول الاعتراض على صحة البيانات.",
      documentChecks: view.documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    const [evaluation] = await t.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, id))
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    expect(evaluation.changeKind).toBe("appeal");
    const { roundId } = await fx.closedRound(id);
    await decide(as.chair, id, roundId);
    const replacement = await latestDecision(id);
    expect(replacement).toMatchObject({ appealId, supersedesDecisionId: decision.id });
    expect(replacement.id).not.toBe(decision.id);
    expect((await appealRow(appealId)).replacementDecisionId).toBe(replacement.id);
    // appeals.mine: النتيجة والسبب المعاين، بلا هوية المراجع ولا الفصل الداخلي.
    const mine = await api(seed.users.applicant, ["applicant"]).appeals.mine();
    expect(mine).toHaveLength(1);
    expect(Object.keys(mine[0]).sort()).toEqual([...APPLICANT_APPEAL_ROW_KEYS].sort());
    expect(mine[0]).toMatchObject({
      appealId,
      applicationId: id,
      outcome: "accepted",
      status: "accepted",
      applicantReasonAr: RESOLVED_REASON,
      filedOnBehalf: false,
    });
    expect(JSON.stringify(mine)).not.toContain(RESOLUTION);
    expect(await api(seed.users.otherApplicant, ["applicant"]).appeals.mine()).toEqual([]);
  });

  it("المرفوض: لا إعادة فتح والقرار الأول باقٍ، والمفتاح يُفرَّغ مرة واحدة، والفصل الثاني يُرفض", async () => {
    const { id, decision } = await decided();
    const { appealId } = await fileAs("applicant", id);
    await reviewStarted(appealId);
    const resolved = await reviewer(seed.users.approval_authority).resolve({
      appealId,
      outcome: "rejected",
      resolution: "المرفق لا يثبت تغيّرًا في الدخل في فترة القرار، فيبقى القرار.",
      applicantReasonAr: "رُفض اعتراضك لأن المرفق لا يثبت تغيّر الدخل.",
      idempotencyKey: key(),
    });
    expect(resolved).toMatchObject({
      outcome: "rejected",
      reopeningId: null,
      axes: { request: "decided", appeal: "resolved" },
    });
    expect(await appealRow(appealId)).toMatchObject({
      status: "rejected",
      openKey: null,
      reopeningId: null,
    });
    expect(
      await t.db
        .select()
        .from(applicationDecisionReopenings)
        .where(eq(applicationDecisionReopenings.applicationId, id))
    ).toEqual([]);
    expect((await fx.appRow(id)).currentDecisionId).toBe(decision.id);
    await expect(
      reviewer(seed.users.approval_authority).resolve({
        appealId,
        outcome: "accepted",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const mine = await api(seed.users.applicant, ["applicant"]).appeals.mine();
    expect(mine[0]).toMatchObject({
      outcome: "rejected",
      applicantReasonAr: "رُفض اعتراضك لأن المرفق لا يثبت تغيّر الدخل.",
    });
  });

  it("طلب الاستثناء: تفويض يخص مستخدمًا آخر أو منتهٍ أو ملغى أو لمنتج آخر أو بحد أقل من المبلغ أو غير موجود: FORBIDDEN بلا كتابة؛ والصالح للفاعل يُقبل ويُكتب", async () => {
    const { id } = await decided({ recommendedAmount: "3000.00" });
    const { appealId } = await fileAs("applicant", id, "exception_request");
    await reviewStarted(appealId);
    const authority = seed.users.approval_authority;
    const otherProduct = Number(
      (
        await t.db.insert(supportTypes).values({
          code: `other_${key().slice(0, 8)}`,
          name: "منتج آخر",
          description: "منتج لاختبار التفويض",
        })
      )[0].insertId
    );
    const variants: Array<[string, number]> = [
      [
        "يخص مستخدمًا آخر",
        await fx.delegation(seed.users.authority2, {
          supportTypeId: seed.supportTypeId,
          maxAmount: "5000.00",
        }),
      ],
      [
        "منتهٍ",
        await fx.delegation(authority, {
          supportTypeId: seed.supportTypeId,
          maxAmount: "5000.00",
          effectiveFrom: new Date(Date.now() - 10 * 86_400_000),
          effectiveTo: new Date(Date.now() - 86_400_000),
        }),
      ],
      [
        "ملغى",
        await fx.delegation(authority, {
          supportTypeId: seed.supportTypeId,
          maxAmount: "5000.00",
          revokedAt: new Date(),
          revokedByUserId: seed.users.authority2,
        }),
      ],
      [
        "لمنتج آخر",
        await fx.delegation(authority, { supportTypeId: otherProduct, maxAmount: "5000.00" }),
      ],
      [
        "بحد أقل من المبلغ",
        await fx.delegation(authority, { supportTypeId: seed.supportTypeId, maxAmount: "2999.00" }),
      ],
      ["غير موجود", 999_999],
    ];
    const resolve = (delegationId: number | null) =>
      reviewer(authority).resolve({
        appealId,
        outcome: "accepted",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        delegationId,
        idempotencyKey: key(),
      });
    for (const [label, delegationId] of variants) {
      const blocked = await resolve(delegationId).catch(error => error);
      expect(blocked, label).toMatchObject({ code: "FORBIDDEN" });
      expect(stopsOf(blocked), label).toEqual(["delegation_missing"]);
    }
    // بلا تفويض صريح ولا صالح للفاعل: FORBIDDEN كذلك.
    expect(stopsOf(await resolve(null).catch(error => error))).toEqual(["delegation_missing"]);
    expect(await appealRow(appealId)).toMatchObject({
      status: "under_review",
      delegationId: null,
      openKey: String(id),
    });
    expect(
      await t.db
        .select()
        .from(applicationDecisionReopenings)
        .where(eq(applicationDecisionReopenings.applicationId, id))
    ).toEqual([]);
    const valid = await fx.delegation(authority, {
      supportTypeId: seed.supportTypeId,
      maxAmount: "3000.00",
    });
    const resolved = await resolve(valid);
    expect(resolved.reopeningId).toEqual(expect.any(Number));
    expect(await appealRow(appealId)).toMatchObject({ status: "accepted", delegationId: valid });
    const [stored] = await t.db
      .select({ delegateUserId: authorityDelegations.delegateUserId })
      .from(authorityDelegations)
      .where(eq(authorityDelegations.id, valid));
    expect(stored.delegateUserId).toBe(authority);
  });

  it("التفويض لغير قبول طلب الاستثناء BAD_REQUEST، والمبلغ غير المحدد مع حدٍّ مرفوض، وبلا حد يُقبل", async () => {
    const plain = await decided();
    const dataAppeal = (await fileAs("applicant", plain.id)).appealId;
    await reviewStarted(dataAppeal);
    const delegationId = await fx.delegation(seed.users.approval_authority, {
      supportTypeId: seed.supportTypeId,
      maxAmount: "5000.00",
    });
    await expect(
      reviewer(seed.users.approval_authority).resolve({
        appealId: dataAppeal,
        outcome: "accepted",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        delegationId,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // حزمة بلا مبلغ: التفويض المحدود لا يغطيها.
    const noAmount = await decided();
    const exceptionAppeal = (await fileAs("applicant", noAmount.id, "exception_request")).appealId;
    await reviewStarted(exceptionAppeal);
    const blocked = await reviewer(seed.users.approval_authority)
      .resolve({
        appealId: exceptionAppeal,
        outcome: "accepted",
        resolution: RESOLUTION,
        applicantReasonAr: RESOLVED_REASON,
        delegationId,
        idempotencyKey: key(),
      })
      .catch(error => error);
    expect(stopsOf(blocked)).toEqual(["delegation_missing"]);
    const unlimited = await fx.delegation(seed.users.approval_authority, {
      supportTypeId: null,
      maxAmount: null,
    });
    await reviewer(seed.users.approval_authority).resolve({
      appealId: exceptionAppeal,
      outcome: "accepted",
      resolution: RESOLUTION,
      applicantReasonAr: RESOLVED_REASON,
      delegationId: unlimited,
      idempotencyKey: key(),
    });
    expect((await appealRow(exceptionAppeal)).delegationId).toBe(unlimited);
  });

  it("مصوّت في الجولة يحمل decision.reopen لا يعيد فتح القرار (القاعدة 3 الموسعة) ولا يراجع الاعتراض، ولو قُبل الاعتراض بيد غيره", async () => {
    const { id } = await decided({ voters: [seed.users.authority2] });
    const { appealId } = await fileAs("applicant", id);
    const voter = api(seed.users.authority2, ["approval_authority"]);
    const reopenAttempt = () =>
      voter.applications
        .reopenDecision({
          applicationId: id,
          reason: "محاولة إعادة فتح من مصوّت في جولة القرار المعترض عليه.",
          idempotencyKey: key(),
        })
        .catch(error => error);
    const before = await reopenAttempt();
    expect(before).toMatchObject({ code: "FORBIDDEN" });
    expect(stopsOf(before)).toContain("sod_violation");
    expect(
      stopsOf(
        await voter.appeals.startReview({ appealId, idempotencyKey: key() }).catch(error => error)
      )
    ).toContain("sod_violation");
    await reviewStarted(appealId);
    expect(
      stopsOf(
        await voter.appeals
          .resolve({
            appealId,
            outcome: "accepted",
            resolution: RESOLUTION,
            applicantReasonAr: RESOLVED_REASON,
            idempotencyKey: key(),
          })
          .catch(error => error)
      )
    ).toContain("sod_violation");
    // يقبله صاحب الاعتماد المستقل: إعادة الفتح باسمه، لا باسم المصوّت.
    await reviewer(seed.users.approval_authority).resolve({
      appealId,
      outcome: "accepted",
      resolution: RESOLUTION,
      applicantReasonAr: RESOLVED_REASON,
      idempotencyKey: key(),
    });
    const reopenings = await t.db
      .select()
      .from(applicationDecisionReopenings)
      .where(eq(applicationDecisionReopenings.applicationId, id));
    expect(reopenings).toMatchObject([
      {
        source: "appeal",
        requestedByUserId: seed.users.approval_authority,
        reopenedByUserId: seed.users.approval_authority,
      },
    ]);
    expect(
      reopenings.some(
        item =>
          item.requestedByUserId === seed.users.authority2 ||
          item.reopenedByUserId === seed.users.authority2
      )
    ).toBe(false);
    // وبعد القبول لا يعيد المصوّت الفتح (لا قرار نهائي قائم، ولا يُنشئ إعادة فتح ثانية).
    expect(await reopenAttempt()).toMatchObject({
      code: expect.stringMatching(/BAD_REQUEST|FORBIDDEN/),
    });
    expect(
      await t.db
        .select()
        .from(applicationDecisionReopenings)
        .where(eq(applicationDecisionReopenings.applicationId, id))
    ).toHaveLength(1);
  });

  it("مرفق bank_statement قديم من اعتراض مرفوض لا يعطي evidence_expired ولا evidence_pending لقرار لاحق بعد إعادة فتح بيد موظف", async () => {
    await fx.workflowSchema({ evidence: { incomeDocMaxAgeDays: 90, identityValidAt: null } });
    const { id, decision } = await decided();
    const { appealId } = await fileAs("applicant", id, "data_correction", [pdf("bank_statement")]);
    await reviewStarted(appealId);
    await reviewer(seed.users.approval_authority).resolve({
      appealId,
      outcome: "rejected",
      resolution: "المرفق لا يخص فترة القرار، فيبقى القرار كما هو.",
      applicantReasonAr: "رُفض اعتراضك لأن المرفق لا يخص فترة القرار.",
      idempotencyKey: key(),
    });
    // مرّ الزمن: المرفق أقدم من 90 يومًا (تاريخه وتاريخ رفعه)، وما زال pending لم يتحقق منه أحد.
    const old = new Date(Date.now() - 200 * 86_400_000);
    await t.db
      .update(applicationDocuments)
      .set({
        createdAt: old,
        documentDate: new Date(old.getFullYear(), old.getMonth(), old.getDate()),
      })
      .where(eq(applicationDocuments.appealId, appealId));
    await as.authority2.reopenDecision({
      applicationId: id,
      reason: "إعادة فتح بيد موظف لمراجعة بيانات الأسرة بعد القرار.",
      idempotencyKey: key(),
    });
    const view = (await as.researcher.details({ applicationId: id })) as unknown as {
      documents: Array<{ id: number }>;
    };
    const [appealDocument] = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.appealId, appealId));
    expect(view.documents.map(item => item.id)).not.toContain(appealDocument.id);
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: view.documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    const { roundId } = await fx.closedRound(id);
    await decide(as.chair, id, roundId);
    const replacement = await latestDecision(id);
    expect(replacement).toMatchObject({ supersedesDecisionId: decision.id, appealId: null });
    expect(
      (
        await t.db
          .select({ verificationState: applicationDocuments.verificationState })
          .from(applicationDocuments)
          .where(eq(applicationDocuments.id, appealDocument.id))
      )[0].verificationState
    ).toBe("pending");
  });

  it("appeals.detail: IDOR (غير موجود NOT_FOUND، والطرف FORBIDDEN، والمتقدم بلا appeal.review FORBIDDEN)، والقرار وأسبابه وحزمته وجولته ومرفقاته والسابقة، بلا openKey", async () => {
    const { id, decision, packageId } = await decided({ recommendedAmount: "1500.00" });
    const first = (await fileAs("applicant", id, "data_correction", [pdf("bank_statement")]))
      .appealId;
    await reviewStarted(first);
    await reviewer(seed.users.approval_authority).resolve({
      appealId: first,
      outcome: "rejected",
      resolution: "لا يثبت المرفق تغيّر الدخل في فترة القرار المعترض عليه.",
      applicantReasonAr: "رُفض اعتراضك لأن المرفق لا يثبت تغيّر الدخل.",
      idempotencyKey: key(),
    });
    const second = (await fileAs("applicant", id, "rule_application")).appealId;
    await expect(
      reviewer(seed.users.approval_authority).detail({ appealId: 999_999 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reviewer(seed.users.applicant).detail({ appealId: second })).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    await expect(
      api(seed.users.applicant, ["applicant"]).appeals.detail({ appealId: second })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const detail = await reviewer(seed.users.approval_authority).detail({ appealId: second });
    expect("openKey" in detail.appeal).toBe(false);
    // منتج الطلب ومرجعه للمراجع (تصفية تفويض اعتماد الاستثناء بالمنتج، القاعدة 11)، بلا بيانات المتقدم.
    const [appRow] = await t.db
      .select({
        referenceCode: supportApplications.referenceCode,
        supportTypeId: supportApplications.supportTypeId,
      })
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    const [typeRow] = await t.db
      .select({ name: supportTypes.name })
      .from(supportTypes)
      .where(eq(supportTypes.id, seed.supportTypeId));
    expect(detail.application).toEqual({
      id,
      referenceCode: appRow.referenceCode,
      supportTypeId: seed.supportTypeId,
      supportTypeName: typeRow.name,
    });
    expect(appRow.supportTypeId).toBe(seed.supportTypeId);
    expect(detail.appeal).toMatchObject({
      id: second,
      status: "received",
      type: "rule_application",
      statement: STATEMENT,
      documents: [],
    });
    expect(detail.decision).toMatchObject({
      id: decision.id,
      result: "approved",
      basis: "committee_vote",
      applicantReasonAr: APPROVAL_REASON,
      packageId,
      supersedesDecisionId: null,
    });
    expect(detail.round).toMatchObject({ resultCategory: "unanimous" });
    expect(detail.package).toMatchObject({ packageId, recommendedAmount: "1500.00" });
    // من فصل في الاعتراض الأول لا يراجع الثاني على القرار نفسه؛ ويراه مستقل آخر بلا منع، ولا يُمنع الفاصل من عرض اعتراضه هو.
    expect(detail.reviewerBlockedReason).toContain("اعتراض سابق");
    expect(
      (await reviewer(seed.users.authority2).detail({ appealId: second })).reviewerBlockedReason
    ).toBeNull();
    expect(detail.previousAppeals).toMatchObject([
      { appealId: first, status: "rejected", type: "data_correction" },
    ]);
    const firstDetail = await reviewer(seed.users.approval_authority).detail({ appealId: first });
    expect(firstDetail.reviewerBlockedReason).toBeNull();
    expect(firstDetail.appeal.documents).toMatchObject([
      { documentType: "bank_statement", uploadState: "submitted" },
    ]);
    // صاحب القرار يرى سبب منعه للعرض.
    expect(
      (await reviewer(seed.users.committee_chair).detail({ appealId: second }))
        .reviewerBlockedReason
    ).toContain("صاحب القرار");
  });

  it("منع التكرار: startReview وresolve بالمفتاح نفسه تعيدان النتيجة المحفوظة دون كتابة ثانية، وبمدخل آخر idempotency_conflict", async () => {
    const { id } = await decided();
    const { appealId } = await fileAs("applicant", id);
    const authority = reviewer(seed.users.approval_authority);
    const startKey = key();
    const started = await authority.startReview({ appealId, idempotencyKey: startKey });
    expect(await authority.startReview({ appealId, idempotencyKey: startKey })).toEqual(started);
    const resolveKey = key();
    const input = {
      appealId,
      outcome: "accepted" as const,
      resolution: RESOLUTION,
      applicantReasonAr: RESOLVED_REASON,
      idempotencyKey: resolveKey,
    };
    const resolved = await authority.resolve(input);
    expect(await authority.resolve(input)).toEqual(resolved);
    expect(
      await t.db
        .select()
        .from(applicationDecisionReopenings)
        .where(eq(applicationDecisionReopenings.applicationId, id))
    ).toHaveLength(1);
    const conflict = await authority
      .resolve({ ...input, applicantReasonAr: "سبب مختلف للمتقدم بالمفتاح نفسه للاختبار." })
      .catch(error => error);
    expect(stopsOf(conflict)).toEqual(["idempotency_conflict"]);
    const filedKey = key();
    const other = await decided();
    const filed = await api(seed.users.applicant, ["applicant"]).appeals.file({
      applicationId: other.id,
      type: "data_correction",
      statement: STATEMENT,
      idempotencyKey: filedKey,
    });
    expect(
      await api(seed.users.applicant, ["applicant"]).appeals.file({
        applicationId: other.id,
        type: "data_correction",
        statement: STATEMENT,
        idempotencyKey: filedKey,
      })
    ).toEqual(filed);
    expect(await appealsOf(other.id)).toHaveLength(1);
  });
});
