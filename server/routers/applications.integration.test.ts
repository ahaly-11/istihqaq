/**
 * تكامل دورة طلب الدعم على MySQL حقيقية عبر المنفّذ، لأن المنفّذ يضيف ما لا تكشفه المحاكاة:
 * القفل والتحديث بشرط stateVersion والأحداث والإشعارات والمهل. التخزين وحده محاكى (لا ملفات على القرص).
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  applicationDeadlines,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  caseStudyTasks,
  criteriaPolicyVersions,
  supportApplications,
  supportTypes,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, MINI_FIELD_SCHEMA, type MiniSeed } from "../test/db";
import { policyTemplates } from "../rulesEngine";
import { COMPLETE_DATA, STUDY_NOTE, actors, key, pdf } from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
// تدفقات كاملة على MySQL حقيقية (تقديم ثم تحقق ثم قرار…) تتجاوز مهلة الخمس ثوانٍ الافتراضية.
vi.setConfig({ testTimeout: 60_000 });

describeWithMysql("تكامل دورة طلب الدعم عبر المنفّذ", () => {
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
    storage.storagePut.mockClear();
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const eventsOf = async (id: number) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id))
      .orderBy(applicationEvents.id);
  const submit = (idempotencyKey = key()) =>
    as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity")],
      idempotencyKey,
    });
  const verify = async (id: number, data: Record<string, unknown> = COMPLETE_DATA) => {
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    return as.researcher.verify({
      applicationId: id,
      verifiedData: data,
      note: STUDY_NOTE,
      documentChecks: documents.map(document => ({
        documentId: document.id,
        verificationState: "verified" as const,
      })),
    });
  };
  /** القرار من نتيجة جولة مغلقة وحدها (جولة إجماع بالشكل الذي تتركه T13 ثم T14 ثم T16)، بلا voteSnapshot حر. */
  const approve = async (id: number, caller = as.chair) => {
    await fx.closedRound(id);
    return caller.decide({
      applicationId: id,
      result: "approved",
      decisionReason: "استوفت الحالة ضوابط الأهلية والمرفقات المعتمدة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
  };

  it("يرفض التقديم قبل أي رفع إذا غابت وثيقة إلزامية، ولا ينشئ صفًا", async () => {
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("family_record")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("يشترطه") });
    expect(storage.storagePut).not.toHaveBeenCalled();
    expect(await t.db.select().from(supportApplications)).toHaveLength(0);
  });

  it("يرفض التقديم عند عدم وجود نسخة معيار منشورة نشطة للنوع، ولا يرفع شيئًا", async () => {
    const created = await t.db
      .insert(supportTypes)
      .values({ code: `no_policy_${Date.now()}`, name: "نوع بلا معيار", description: "اختبار" });
    await expect(
      as.applicant.submit({
        supportTypeId: Number(created[0].insertId),
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("معيار نشط") });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("يرفض التقديم بمعلومة مطلوبة ناقصة يحتاجها المعيار (missing_data) بدل حفظ مسودة صامتة", async () => {
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("لأن المعيار النشط يحتاجه"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
    expect(await t.db.select().from(supportApplications)).toHaveLength(0);
  });

  it("ينشئ الطلب والمرفقات والتقييم المبدئي والحدثين في معاملة واحدة، ويشتق state من المحاور ويشعر المتقدم ومجمع الباحثين", async () => {
    const result = await submit();
    expect(result).toMatchObject({
      applicationId: expect.any(Number),
      referenceCode: expect.stringMatching(/^SUP-\d{4}-/),
      evaluation: { outcome: "needs_review" },
      axes: { request: "submitted", verification: "not_started", eligibility: "needs_study" },
    });
    const app = await appRow(result.applicationId);
    expect(app).toMatchObject({
      applicantUserId: seed.users.applicant,
      state: "submitted",
      requestStatus: "submitted",
      stateVersion: 1,
      selectedPolicyVersionId: seed.policyVersionId,
      submittedByUserId: null,
    });
    expect(app.submittedAt).toBeInstanceOf(Date);
    const documents = await t.db
      .select()
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, app.id));
    expect(documents).toMatchObject([
      { documentType: "identity", uploadedByUserId: seed.users.applicant, visibility: "applicant" },
    ]);
    expect(storage.storagePut).toHaveBeenCalledTimes(1);
    const evaluations = await t.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, app.id));
    expect(evaluations).toMatchObject([
      {
        isPreliminary: 1,
        changeKind: "initial",
        dataRevision: 0,
        calculatedByUserId: seed.users.applicant,
      },
    ]);
    const events = await eventsOf(app.id);
    expect(events.map(event => [event.eventType, event.transitionKey, event.visibility])).toEqual([
      ["draft_saved", "save_draft", "staff"],
      ["submitted", "submit", "applicant"],
    ]);
    expect(events[1]).toMatchObject({
      applicantMessage: "استلمنا طلبك.",
      evaluationId: evaluations[0].id,
      toState: "submitted",
    });
    const notifications = await t.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, app.id));
    expect(
      notifications
        .filter(item => item.kind === "application_submitted")
        .map(item => item.recipientUserId)
    ).toEqual([seed.users.applicant]);
    expect(
      notifications
        .filter(item => item.kind === "new_application")
        .map(item => item.recipientUserId)
        .sort()
    ).toEqual([seed.users.researcher, seed.users.researcher2].sort());
  });

  it("يعيد احتساب تقييم المراجعة ويوثق المرفقات ويسند الطلب للباحث ويزيد dataRevision، ولا تصل ملاحظة الباحث إلى المتقدم", async () => {
    const { applicationId } = await submit();
    const result = await verify(applicationId);
    expect(result).toMatchObject({
      success: true,
      state: "under_review",
      evaluation: { outcome: "needs_review" },
      axes: { verification: "complete", eligibility: "needs_study" },
    });
    const app = await appRow(applicationId);
    expect(app).toMatchObject({
      assignedCaseWorkerId: seed.users.researcher,
      dataRevision: 1,
      verifiedData: COMPLETE_DATA,
      stateVersion: 2,
    });
    expect(
      (
        await t.db
          .select()
          .from(applicationDocuments)
          .where(eq(applicationDocuments.applicationId, applicationId))
      )[0].verificationState
    ).toBe("verified");
    const review = (
      await t.db
        .select()
        .from(applicationEvaluations)
        .where(
          and(
            eq(applicationEvaluations.applicationId, applicationId),
            eq(applicationEvaluations.isPreliminary, 0)
          )
        )
    )[0];
    expect(review).toMatchObject({
      dataRevision: 1,
      changeKind: "changed_fact",
      calculatedByUserId: seed.users.researcher,
    });
    const events = await eventsOf(applicationId);
    expect(events.slice(-2).map(event => [event.eventType, event.visibility])).toEqual([
      ["verification_started", "staff"],
      ["verified_data_updated", "staff"],
    ]);
    expect(events.at(-1)?.message).toBe(STUDY_NOTE);
    // العبارة تغيرت عند T04 (بلا قاعدة إشعار) لا عند T11، فلا إشعار «تحدّث وضع طلبك»؛ ولا تصل ملاحظة الباحث إلى أي إشعار (T11).
    const notifications = await t.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, applicationId));
    expect(notifications.filter(item => item.kind === "applicant_status_changed")).toHaveLength(0);
    expect(
      notifications.some(item => item.body.includes(STUDY_NOTE) || item.kind === "legacy")
    ).toBe(false);
  });

  it("يسجل قرار أهلية نهائيًا بعد تصويت متسق دون مبلغ منفعة: محسوم، ومؤشر القرار الحالي، وإشعار عام للمتقدم", async () => {
    const { applicationId } = await submit();
    await verify(applicationId);
    await expect(approve(applicationId)).resolves.toMatchObject({
      success: true,
      state: "approved",
      axes: { request: "decided", deliberation: "concluded", verification: "complete" },
    });
    const app = await appRow(applicationId);
    const decisions = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, applicationId));
    expect(decisions).toMatchObject([
      { result: "approved", approvedAmount: null, decidedByUserId: seed.users.committee_chair },
    ]);
    expect(app.currentDecisionId).toBe(decisions[0].id);
    // السبب للمتقدم إلزامي للقرار النهائي (decide)، فيصل إشعار القرار بنصه بدل الإشعار العام. ومع تفعيل مرحلة المنفعة يُرسل القالب
    // decision_recorded_appealable بمهلة الاعتراض، والمهلة appeal_window مفتوحة ومربوطة بالإشعار (basisNotificationId).
    const notices = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, applicationId),
          eq(userNotifications.kind, "decision_recorded_appealable")
        )
      );
    expect(notices.map(item => item.recipientUserId)).toEqual([seed.users.applicant]);
    expect(notices[0].body).toContain(APPROVAL_REASON);
    const [appealWindow] = await t.db
      .select()
      .from(applicationDeadlines)
      .where(
        and(
          eq(applicationDeadlines.applicationId, applicationId),
          eq(applicationDeadlines.kind, "appeal_window")
        )
      );
    expect(appealWindow).toMatchObject({
      status: "open",
      openKey: `${applicationId}:appeal_window`,
      basisNotificationId: notices[0].id,
    });
    expect((await eventsOf(applicationId)).at(-1)).toMatchObject({
      eventType: "decision_recorded",
      visibility: "applicant",
      applicantMessage: expect.stringContaining("صدر قرار"),
    });
  });

  it("يرفض قرارًا نهائيًا إذا بقي مرفق بانتظار التحقق", async () => {
    const { applicationId } = await submit();
    await as.researcher.verify({
      applicationId,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: [],
    });
    await expect(approve(applicationId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مرفق"),
    });
    expect((await appRow(applicationId)).requestStatus).toBe("submitted");
  });

  it("يرفض إضافة قرار نهائي ثانٍ بلا مسار مراجعة", async () => {
    const { applicationId } = await submit();
    await verify(applicationId);
    await approve(applicationId);
    await expect(approve(applicationId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("قرار نهائي"),
    });
    expect(
      await t.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, applicationId))
    ).toHaveLength(1);
  });

  it("لا يسمح لغير صاحب الاعتماد بإعادة فتح قرار نهائي", async () => {
    await expect(
      as.researcher.reopenDecision({
        applicationId: 1,
        reason: "سبب موثق يتجاوز الحد الأدنى لإعادة فتح القرار النهائي.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("يعيد فتح القرار بسجل مستقل دون تعديل القرار التاريخي، ويعيد الطلب إلى الدراسة ويمسح مؤشر القرار الحالي", async () => {
    const { applicationId } = await submit();
    await verify(applicationId);
    await approve(applicationId);
    const before = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, applicationId));
    const result = await as.authority.reopenDecision({
      applicationId,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار مع إبقاء تاريخ القرار السابق.",
      idempotencyKey: key(),
    });
    expect(result).toMatchObject({
      success: true,
      reopeningId: expect.any(Number),
      state: "under_review",
      axes: {
        request: "submitted",
        verification: "in_progress",
        deliberation: "needs_represent",
        eligibility: "needs_study",
        grant: "undetermined",
      },
    });
    expect(
      await t.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, applicationId))
    ).toEqual(before);
    expect(
      (
        await t.db
          .select()
          .from(applicationDecisionReopenings)
          .where(eq(applicationDecisionReopenings.id, result.reopeningId))
      )[0]
    ).toMatchObject({
      status: "open",
      originalDecisionId: before[0].id,
      reopenedByUserId: seed.users.approval_authority,
    });
    expect((await appRow(applicationId)).currentDecisionId).toBeNull();
  });

  it("يرفض قرارًا بديلًا لطلب له قرار تاريخي بلا إعادة فتح مفتوحة", async () => {
    const { applicationId } = await submit();
    await verify(applicationId);
    await approve(applicationId);
    const { reopeningId } = await as.authority.reopenDecision({
      applicationId,
      reason: "إعادة فتح موثقة لاختبار القرار البديل بلا إعادة فتح مفتوحة.",
      idempotencyKey: key(),
    });
    await t.raw.query("UPDATE application_decision_reopenings SET status = 'closed' WHERE id = ?", [
      reopeningId,
    ]);
    await verify(applicationId);
    await expect(approve(applicationId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إعادة فتح"),
    });
  });

  it("يرفض تجاوز مهمة دراسة مفتوحة من شاشة التحقق", async () => {
    const { applicationId } = await submit();
    await t.db.insert(caseStudyTasks).values({
      applicationId,
      taskType: "verify_fact",
      title: "تحقق من الدخل",
      instructions: "تعليمات",
      status: "open",
      createdByUserId: seed.users.researcher2,
    });
    await expect(verify(applicationId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("دراسة الحالة"),
    });
    expect((await appRow(applicationId)).verifiedData).toBeNull();
  });

  it("يلزم السياسة المتتبعة بمساحة دراسة الحالة بدل التحقق القديم", async () => {
    const { applicationId } = await submit();
    const created = await t.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 2,
      status: "published",
      fieldSchema: { ...MINI_FIELD_SCHEMA, traceabilityVersion: 1 },
      ruleSchema: policyTemplates.nafaqa,
      explanationSchema: { summary: "متتبعة" },
    });
    await t.raw.query("UPDATE support_applications SET selectedPolicyVersionId = ? WHERE id = ?", [
      Number(created[0].insertId),
      applicationId,
    ]);
    await expect(verify(applicationId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("سياسة متتبعة"),
    });
  });

  it("يمنع إضافة مرفق إلى طلب محسوم، ولا يرفع الملف إلى التخزين", async () => {
    const { applicationId } = await submit();
    await verify(applicationId);
    await approve(applicationId);
    storage.storagePut.mockClear();
    const upload = { applicationId, ...pdf("identity", "late.pdf") };
    await expect(as.applicant.uploadDocument(upload)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("قرار نهائي"),
    });
    await expect(as.researcher.uploadDocument(upload)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إعادة فتح"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("يوجّه المتقدم إلى «أرسل المطلوب» بدل الرفع الحر، ويضيف الباحث مرفقًا داخليًا يزيد dataRevision", async () => {
    const { applicationId } = await submit();
    storage.storagePut.mockClear();
    await expect(
      as.applicant.uploadDocument({ applicationId, ...pdf("identity", "id.pdf") })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("أرسل المطلوب"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
    const uploaded = await as.researcher.uploadDocument({
      applicationId,
      ...pdf("bank_statement", "statement.pdf"),
    });
    const document = (
      await t.db.select().from(applicationDocuments).where(eq(applicationDocuments.id, uploaded.id))
    )[0];
    expect(document).toMatchObject({
      visibility: "staff",
      uploadedByUserId: seed.users.researcher,
    });
    expect(await appRow(applicationId)).toMatchObject({ dataRevision: 1, stateVersion: 1 });
    expect((await eventsOf(applicationId)).at(-1)).toMatchObject({
      eventType: "case_document_uploaded",
      visibility: "staff",
      actorUserId: seed.users.researcher,
    });
  });
});
