/**
 * إجراءات التقديم والاستكمال في موجّه الطلبات على MySQL حقيقية عبر المنفّذ (T01 وT02 وT03 وT05 وT06 وT07 وT10)
 * المسودة والتقديم منها، والسحب، وطلب الاستكمال والرفع المرحلي لكل بند والإرسال النهائي، والإغلاق الإداري وطلب الاستئناف
 * والاستئناف، والتمديد المعطل، ومنع التكرار، وIDOR لكل معرّف مورد، وإسقاط المتقدم.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  applicationDeadlines,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  completionRequests,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import {
  COMPLETE_DATA,
  PDF_BASE64,
  STUDY_NOTE,
  actors,
  callerFor,
  key,
  pdf,
} from "./applicationFlow.contexts.support";
import { RESUME_ALREADY_REQUESTED_MESSAGE } from "./applications";

// كالتخزين الحقيقي (server/storage.ts appendHashSuffix): المفتاح المحفوظ يحمل لاحقة عشوائية، فلا يساوي المفتاح المطلوب تمامًا.
const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => {
    const suffix = Math.random().toString(16).slice(2, 10);
    const dot = relKey.lastIndexOf(".");
    const key =
      dot === -1 ? `${relKey}_${suffix}` : `${relKey.slice(0, dot)}_${suffix}${relKey.slice(dot)}`;
    return { key, url: `/files/${key}` };
  }),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 60_000 });

describeWithMysql("مسار الطلب: المسودة والسحب والاستكمال والاستئناف", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    storage.storagePut.mockClear();
  });

  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const eventsOf = async (id: number) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id))
      .orderBy(applicationEvents.id);
  const notificationsOf = async (id: number) =>
    t.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, id))
      .orderBy(userNotifications.id);
  const openRequest = async (id: number) =>
    (
      await t.db
        .select()
        .from(completionRequests)
        .where(and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open")))
    )[0];
  const submit = async () =>
    (
      await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).applicationId;
  const ITEMS = [
    { code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" },
    { code: "income", factKey: "monthlyIncome" },
  ];
  const requestCompletion = (id: number, items = ITEMS, caller = as.researcher) =>
    caller.requestCompletion({
      applicationId: id,
      items,
      applicantInstructions: "أرسل كشف الحساب وحدّث الدخل الشهري.",
      internalNote: "ملاحظة داخلية لا تصل المتقدم",
      idempotencyKey: key(),
    });
  const stage = (
    completionRequestId: number,
    itemCode: string,
    caller = as.applicant,
    idempotencyKey = key()
  ) =>
    caller.stageCompletionUpload({
      completionRequestId,
      itemCode,
      filename: "statement.pdf",
      mimeType: "application/pdf",
      base64: PDF_BASE64,
      idempotencyKey,
    });

  // ── المسودة والتقديم منها (T01 ثم T02) ──

  it("يحفظ المسودة ثم يحدّثها ثم يقدّمها: الحالة draft ثم submitted، وحدث المسودة للموظفين فقط، وإعادة المحاولة بالمفتاح نفسه تعيد النتيجة", async () => {
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: { fullName: "متقدم" },
      idempotencyKey: key(),
    });
    expect(draft).toMatchObject({ applicationId: expect.any(Number), axes: { request: "draft" } });
    expect(await appRow(draft.applicationId)).toMatchObject({
      state: "draft",
      stateVersion: 1,
      submittedAt: null,
    });
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      idempotencyKey: key(),
    });
    // healthStatus عامل مراجعة: لا يخزّنه مدخل المتقدم.
    const { healthStatus: _review, ...applicantStage } = COMPLETE_DATA;
    expect((await appRow(draft.applicationId)).applicantData).toEqual(applicantStage);
    expect((await as.applicant.mine())[0]).toMatchObject({
      application: { id: draft.applicationId },
      applicantStatus: { code: "draft", nextAction: { kind: "complete_draft" } },
    });
    const submitKey = key();
    const submitted = await as.applicant.submitDraft({
      applicationId: draft.applicationId,
      documents: [pdf("identity")],
      idempotencyKey: submitKey,
    });
    expect(submitted).toMatchObject({
      applicationId: draft.applicationId,
      axes: { request: "submitted" },
    });
    const replay = await as.applicant.submitDraft({
      applicationId: draft.applicationId,
      documents: [pdf("identity")],
      idempotencyKey: submitKey,
    });
    expect(replay.referenceCode).toBe(submitted.referenceCode);
    expect(
      await t.db
        .select()
        .from(applicationDocuments)
        .where(eq(applicationDocuments.applicationId, draft.applicationId))
    ).toHaveLength(1);
    expect(
      (await eventsOf(draft.applicationId)).map(event => [event.eventType, event.visibility])
    ).toEqual([
      ["draft_saved", "staff"],
      ["draft_saved", "staff"],
      ["submitted", "applicant"],
    ]);
    await expect(
      as.applicant.submitDraft({ applicationId: draft.applicationId, idempotencyKey: key() })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("قُدّم هذا الطلب من قبل"),
    });
  });

  it("المسودة لصاحبها وحده: لا يحدّثها ولا يقدّمها متقدم آخر (IDOR)", async () => {
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      idempotencyKey: key(),
    });
    await expect(
      as.otherApplicant.saveDraft({
        applicationId: draft.applicationId,
        supportTypeId: seed.supportTypeId,
        applicantData: {},
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as.otherApplicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("مسودة المدخل بالنيابة باسم المستفيد، ولا تُقدَّم بلا مستند إثبات الصفة", async () => {
    const draft = await as.proxy.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      proxy: { beneficiaryPhone: "0551239876", beneficiaryName: "مستفيدة", capacity: "guardian" },
      idempotencyKey: key(),
    });
    const app = await appRow(draft.applicationId);
    expect(app).toMatchObject({
      submittedByUserId: seed.users.proxy_applicant,
      proxyCapacity: "guardian",
      requestStatus: "draft",
    });
    expect(app.applicantUserId).not.toBe(seed.users.proxy_applicant);
    await expect(
      as.proxy.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مستند إثبات الصفة"),
    });
    await expect(
      as.proxy.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity"), pdf("proxy_authorization")],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { request: "submitted" } });
  });

  it("ضغطتا «تقديم» متزامنتان بالمفتاح نفسه تنشئان طلبًا واحدًا ونتيجة واحدة", async () => {
    const idempotencyKey = key();
    const input = {
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity")],
      idempotencyKey,
    };
    const [first, second] = await Promise.all([
      as.applicant.submit(input),
      as.applicant.submit(input),
    ]);
    expect(second.applicationId).toBe(first.applicationId);
    expect(await t.db.select().from(supportApplications)).toHaveLength(1);
    expect(await t.db.select().from(applicationDocuments)).toHaveLength(1);
  });

  // ── السحب (T03) ──

  it("يسحب المتقدم طلبه المقدَّم: مسحوب ومغلق، ويُلغى طلب الاستكمال ومهلته، ولا يُسحب مرة أخرى ولا يسحبه غيره", async () => {
    const id = await submit();
    await requestCompletion(id);
    await expect(
      as.otherApplicant.withdraw({
        applicationId: id,
        reason: "سحب ممن ليس طرفًا",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as.applicant.withdraw({
        applicationId: id,
        reason: "لم أعد بحاجة إلى الدعم",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ success: true, state: "closed", axes: { request: "withdrawn" } });
    const app = await appRow(id);
    expect(app.withdrawnAt).toBeInstanceOf(Date);
    expect(await openRequest(id)).toBeUndefined();
    expect(
      (
        await t.db
          .select()
          .from(applicationDeadlines)
          .where(eq(applicationDeadlines.applicationId, id))
      )[0]
    ).toMatchObject({ status: "cancelled", openKey: null });
    expect((await eventsOf(id)).at(-1)).toMatchObject({
      eventType: "withdrawn",
      visibility: "applicant",
      applicantMessage: "سُحب الطلب.",
    });
    await expect(
      as.applicant.withdraw({ applicationId: id, reason: "سحب مكرر للطلب", idempotencyKey: key() })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("سُحب هذا الطلب"),
    });
  });

  it("سحب المدخل بالنيابة يُشعر المستفيد إلزاميًا ويُحفظ onBehalf في الحدث", async () => {
    const created = await as.proxy.submitOnBehalf({
      beneficiaryPhone: "0551230001",
      beneficiaryName: "مستفيد",
      capacity: "relative",
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity"), pdf("proxy_authorization")],
      idempotencyKey: key(),
    });
    await as.proxy.withdraw({
      applicationId: created.applicationId,
      reason: "طلب المستفيد السحب",
      idempotencyKey: key(),
    });
    const app = await appRow(created.applicationId);
    expect((await eventsOf(app.id)).at(-1)).toMatchObject({
      eventType: "withdrawn",
      metadata: expect.objectContaining({ onBehalf: 1 }),
    });
    expect(
      (await notificationsOf(app.id)).find(item => item.kind === "application_withdrawn_notice")
    ).toMatchObject({ recipientUserId: app.applicantUserId });
  });

  it("المدخل بالنيابة الذي سُحب دوره أو عُطّل حسابه لا يتلقى إشعارات الطلب، والمستفيد النشط يتلقاها", async () => {
    const created = await as.proxy.submitOnBehalf({
      beneficiaryPhone: "0551230002",
      beneficiaryName: "مستفيد",
      capacity: "relative",
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity"), pdf("proxy_authorization")],
      idempotencyKey: key(),
    });
    const id = created.applicationId;
    const beneficiary = (await appRow(id)).applicantUserId;
    await requestCompletion(id);
    const first = (await notificationsOf(id))
      .filter(item => item.kind === "completion_requested")
      .map(item => item.recipientUserId)
      .sort();
    expect(first).toEqual([beneficiary, seed.users.proxy_applicant].sort());
    // سحب الدور: لا إشعار جديد للمدخل السابق.
    await t.raw.query("DELETE FROM user_roles WHERE userId = ?", [seed.users.proxy_applicant]);
    await t.raw.query(
      "UPDATE completion_requests SET status = 'fulfilled' WHERE applicationId = ?",
      [id]
    );
    await t.raw.query(
      "UPDATE application_deadlines SET status = 'satisfied', openKey = NULL WHERE applicationId = ?",
      [id]
    );
    await t.raw.query(
      "UPDATE support_applications SET verificationStatus = 'in_progress', state = 'under_review' WHERE id = ?",
      [id]
    );
    await requestCompletion(id);
    const second = (await notificationsOf(id))
      .filter(item => item.kind === "completion_requested")
      .slice(first.length);
    expect(second.map(item => item.recipientUserId)).toEqual([beneficiary]);
    // تعطيل حساب المستفيد نفسه: لا إشعار له أيضًا.
    await t.raw.query("UPDATE users SET disabledAt = NOW() WHERE id = ?", [beneficiary]);
    await t.raw.query(
      "UPDATE completion_requests SET status = 'fulfilled' WHERE applicationId = ?",
      [id]
    );
    await t.raw.query(
      "UPDATE application_deadlines SET status = 'satisfied', openKey = NULL WHERE applicationId = ?",
      [id]
    );
    await t.raw.query(
      "UPDATE support_applications SET verificationStatus = 'in_progress', state = 'under_review' WHERE id = ?",
      [id]
    );
    await requestCompletion(id);
    expect(
      (await notificationsOf(id)).filter(item => item.kind === "completion_requested")
    ).toHaveLength(first.length + 1);
  });

  // ── طلب الاستكمال والرفع المرحلي والإرسال (T05 وT06) ──

  it("يطلب الباحث استكمالًا ببنود من النسخة: طلب مفتوح مربوط بمهلة، وإشعار للمتقدم بالبنود والموعد بلا الملاحظة الداخلية", async () => {
    const id = await submit();
    const result = await requestCompletion(id);
    expect(result).toMatchObject({
      success: true,
      state: "awaiting_documents",
      itemsAr: "كشف الحساب البنكي، إجمالي الدخل الشهري",
      axes: { verification: "incomplete" },
    });
    const request = (await openRequest(id))!;
    const deadline = (
      await t.db
        .select()
        .from(applicationDeadlines)
        .where(eq(applicationDeadlines.applicationId, id))
    )[0];
    expect(request).toMatchObject({
      source: "researcher",
      requestedByUserId: seed.users.researcher,
      deadlineId: deadline.id,
      items: [
        { code: "statement", labelAr: "كشف الحساب البنكي", documentType: "bank_statement" },
        { code: "income", labelAr: "إجمالي الدخل الشهري", factKey: "monthlyIncome" },
      ],
    });
    expect(deadline).toMatchObject({
      kind: "completion",
      status: "open",
      openKey: `${id}:completion`,
    });
    const notice = (await notificationsOf(id)).find(item => item.kind === "completion_requested")!;
    expect(notice).toMatchObject({
      recipientUserId: seed.users.applicant,
      deadlineId: deadline.id,
      actionPath: `/application/${id}/complete`,
    });
    expect(notice.body).toContain("كشف الحساب البنكي، إجمالي الدخل الشهري");
    expect(notice.body).not.toContain("ملاحظة داخلية");
    const view = await as.applicant.details({ applicationId: id });
    if (!("applicantStatus" in view)) throw new Error("المتقدم يجب أن يتلقى إسقاط المتقدم");
    expect(view.applicantStatus).toMatchObject({
      code: "completion_required",
      nextAction: { kind: "provide_completion" },
    });
    expect(JSON.stringify(view)).not.toContain("ملاحظة داخلية");
    expect(view.completionRequests).toHaveLength(1);
  });

  it("يرفض بندًا لا يملك المتقدم إدخاله أو غير معرّف، ويرفض طلب الاستكمال ممن هو طرف في الطلب", async () => {
    const id = await submit();
    await expect(
      requestCompletion(id, [{ code: "health", factKey: "unknown_field" }])
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await t.raw.query("UPDATE support_applications SET applicantUserId = ? WHERE id = ?", [
      seed.users.researcher,
      id,
    ]);
    await expect(requestCompletion(id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("الرفع المرحلي: لطرف الطلب وحده ولبند معرّف، وإعادة المحاولة بالمفتاح نفسه لا تكرر الملف، والمرحلي لا يراه الموظف", async () => {
    const id = await submit();
    await requestCompletion(id);
    const request = (await openRequest(id))!;
    await expect(stage(request.id, "statement", as.otherApplicant)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(stage(request.id, "unknown")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const retryKey = key();
    const first = await stage(request.id, "statement", as.applicant, retryKey);
    const again = await stage(request.id, "statement", as.applicant, retryKey);
    expect(again.documentId).toBe(first.documentId);
    expect(first).toMatchObject({
      uploadState: "staged",
      itemCode: "statement",
      documentType: "bank_statement",
    });
    expect(first).not.toHaveProperty("storageUrl");
    expect(
      await t.db
        .select()
        .from(applicationDocuments)
        .where(eq(applicationDocuments.completionRequestId, request.id))
    ).toHaveLength(1);
    const staff = await as.researcher.details({ applicationId: id });
    expect(staff.documents.map(document => document.id)).not.toContain(first.documentId);
    const own = await as.applicant.details({ applicationId: id });
    expect(own.documents.map(document => document.id)).toContain(first.documentId);
  });

  it("الحد الأعلى 10 مرفقات مرحلية لطلب الاستكمال الواحد، ويُرفض الحادي عشر قبل رفعه إلى التخزين", async () => {
    const id = await submit();
    await requestCompletion(id);
    const request = (await openRequest(id))!;
    for (let index = 0; index < 10; index += 1) await stage(request.id, "statement");
    storage.storagePut.mockClear();
    await expect(stage(request.id, "statement")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("10"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("لا يُرسل الاستكمال ناقصًا، ولا بطلب استكمال لطلب آخر (IDOR)، ثم يُرسل: المرحلي يصير submitted، والطلب fulfilled، والمهلة satisfied، والتحقق جارٍ، وتقييم جديد، وإشعار للباحث", async () => {
    const id = await submit();
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: [],
    });
    await requestCompletion(id);
    const request = (await openRequest(id))!;
    await expect(
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: { monthlyIncome: 900 },
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("كشف الحساب البنكي"),
    });
    const staged = await stage(request.id, "statement");
    await expect(
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إجمالي الدخل الشهري"),
    });
    const other = await submit();
    await expect(
      as.applicant.provideCompletion({
        applicationId: other,
        completionRequestId: request.id,
        dataPatch: { monthlyIncome: 900 },
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: { fullName: "x", verifiedIncome: 1 } as never,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const before = await appRow(id);
    await expect(
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: { monthlyIncome: 900 },
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({
      success: true,
      state: "under_review",
      axes: { verification: "in_progress" },
    });
    const app = await appRow(id);
    expect(app).toMatchObject({
      dataRevision: before.dataRevision + 1,
      stateVersion: before.stateVersion + 1,
    });
    expect((app.applicantData as Record<string, unknown>).monthlyIncome).toBe(900);
    expect(
      (
        await t.db
          .select()
          .from(applicationDocuments)
          .where(eq(applicationDocuments.id, staged.documentId))
      )[0].uploadState
    ).toBe("submitted");
    expect(
      (await t.db.select().from(completionRequests).where(eq(completionRequests.id, request.id)))[0]
    ).toMatchObject({ status: "fulfilled", fulfilledByUserId: seed.users.applicant });
    expect(
      (
        await t.db
          .select()
          .from(applicationDeadlines)
          .where(eq(applicationDeadlines.id, request.deadlineId!))
      )[0]
    ).toMatchObject({ status: "satisfied", openKey: null });
    const latest = (
      await t.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
    ).at(-1)!;
    expect(latest).toMatchObject({
      isPreliminary: 1,
      changeKind: "changed_fact",
      dataRevision: app.dataRevision,
    });
    expect(
      (await notificationsOf(id)).find(item => item.kind === "completion_received")
    ).toMatchObject({ recipientUserId: seed.users.researcher, audience: "staff" });
    expect((await eventsOf(id)).at(-1)).toMatchObject({
      eventType: "completion_provided",
      visibility: "applicant",
    });
  });

  it("رفع مرحلي متزامن مع «أرسل المطلوب» على طلب الاستكمال نفسه لا ينتهي بـ ER_LOCK_DEADLOCK ولا بخطأ داخلي (ترتيب الأقفال كالمنفّذ)", async () => {
    for (let round = 0; round < 6; round += 1) {
      const id = await submit();
      await requestCompletion(id, [
        { code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" },
      ]);
      const request = (await openRequest(id))!;
      await stage(request.id, "statement");
      const [upload, provide] = await Promise.allSettled([
        stage(request.id, "statement"),
        as.applicant.provideCompletion({
          applicationId: id,
          completionRequestId: request.id,
          idempotencyKey: key(),
        }),
      ]);
      for (const outcome of [upload, provide]) {
        if (outcome.status === "rejected") {
          expect(outcome.reason).not.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
          expect(String((outcome.reason as Error).message)).not.toContain("Failed query");
        }
      }
      // الإرسال النهائي ينجح دائمًا؛ والرفع إما سبقه (staged ثم submitted) وإما رُفض بعده برسالة «لم يعد مفتوحًا».
      expect(provide.status).toBe("fulfilled");
      if (upload.status === "rejected")
        expect(upload.reason).toMatchObject({
          code: "BAD_REQUEST",
          message: expect.stringContaining("لم يعد مفتوحًا"),
        });
      expect(
        (
          await t.db.select().from(completionRequests).where(eq(completionRequests.id, request.id))
        )[0].status
      ).toBe("fulfilled");
    }
  });

  // ── الإغلاق الإداري وطلب الاستئناف والاستئناف (T09 ثم requestResume ثم T10) ──

  /** يجهز طلبًا مغلقًا إداريًا كما تتركه T09: الطلب مغلق والتحقق ناقص، والمهلة وطلب الاستكمال منتهيان. */
  async function administrativelyClosed() {
    const id = await submit();
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: [],
    });
    await requestCompletion(id);
    await t.raw.query(
      "UPDATE support_applications SET requestStatus = 'administratively_closed', state = 'closed', closedAt = NOW(), closedReasonCode = 'completion_timeout' WHERE id = ?",
      [id]
    );
    await t.raw.query(
      "UPDATE application_deadlines SET status = 'expired', openKey = NULL WHERE applicationId = ?",
      [id]
    );
    await t.raw.query("UPDATE completion_requests SET status = 'expired' WHERE applicationId = ?", [
      id,
    ]);
    return id;
  }

  it("الطلب المغلق إداريًا لا يُستكمل مباشرة، ويطلب الطرف الاستئناف مرة واحدة كل 24 ساعة، فيصل الإشعار للباحث المسند وحده", async () => {
    const id = await administrativelyClosed();
    const request = (
      await t.db.select().from(completionRequests).where(eq(completionRequests.applicationId, id))
    )[0];
    await expect(
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: { monthlyIncome: 900 },
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("اطلب استئنافه"),
    });
    const closedView = await as.applicant.details({ applicationId: id });
    if (!("applicantStatus" in closedView)) throw new Error("المتقدم يجب أن يتلقى إسقاط المتقدم");
    expect(closedView.applicantStatus).toMatchObject({
      code: "administratively_closed",
      nextAction: { kind: "request_resume" },
    });
    await expect(as.otherApplicant.requestResume({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      as.applicant.requestResume({ applicationId: id, note: "أرسلت المستندات متأخرة" })
    ).resolves.toMatchObject({ success: true, alreadyRequested: false });
    await expect(as.applicant.requestResume({ applicationId: id })).resolves.toMatchObject({
      success: true,
      alreadyRequested: true,
      message: RESUME_ALREADY_REQUESTED_MESSAGE,
    });
    const resumeNotices = (await notificationsOf(id)).filter(
      item => item.kind === "resume_requested"
    );
    expect(resumeNotices.map(item => item.recipientUserId)).toEqual([seed.users.researcher]);
    expect(resumeNotices[0]).toMatchObject({
      audience: "staff",
      dedupeKey: expect.stringMatching(
        new RegExp(`^resume:${id}:\\d{4}-\\d{2}-\\d{2}:${seed.users.researcher}$`)
      ),
    });
    expect(
      (await eventsOf(id)).filter(event => event.eventType === "resume_requested")
    ).toMatchObject([{ visibility: "staff" }]);
    await expect(
      as.applicant.requestResume({ applicationId: await submit() })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("يستأنف الباحث الطلب المغلق إداريًا بطلب استكمال جديد ومهلة جديدة، ويُشعر المتقدم بالبنود", async () => {
    const id = await administrativelyClosed();
    const result = await as.researcher.resumeClosed({
      applicationId: id,
      reason: "طلب المتقدم الاستئناف ووصلت أسبابه",
      items: [{ code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" }],
      idempotencyKey: key(),
    });
    expect(result).toMatchObject({
      success: true,
      state: "awaiting_documents",
      axes: { request: "submitted", verification: "incomplete" },
    });
    expect(await appRow(id)).toMatchObject({ closedAt: null, closedReasonCode: null });
    const request = (await openRequest(id))!;
    expect(request).toMatchObject({
      id: result.completionRequestId,
      deadlineId: expect.any(Number),
    });
    expect(
      (await notificationsOf(id)).find(item => item.kind === "application_resumed")?.body
    ).toContain("كشف الحساب البنكي");
    await expect(stage(request.id, "statement")).resolves.toMatchObject({ uploadState: "staged" });
  });

  it("resumeClosed (IDOR): الطلب يُحمَّل من الخادم، فلا يستأنفه باحث طرف فيه، والمعرّف غير الموجود NOT_FOUND، ولا يُكتب شيء", async () => {
    const id = await administrativelyClosed();
    const input = {
      reason: "استئناف من باحث طرف في الطلب",
      items: [{ code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" }],
    };
    await t.raw.query("UPDATE support_applications SET submittedByUserId = ? WHERE id = ?", [
      seed.users.researcher2,
      id,
    ]);
    await expect(
      as.researcher2.resumeClosed({ applicationId: id, ...input, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as.researcher.resumeClosed({ applicationId: 999_999_999, ...input, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await appRow(id)).toMatchObject({ requestStatus: "administratively_closed" });
    expect(await openRequest(id)).toBeUndefined();
  });

  // ── التمديد (T07) موقوف حتى يُحسم بند deadline-extension ──

  it("يرفض تمديد المهلة بـ decision_required(deadline-extension)، والمهلة تُحمَّل من الخادم فلا يمددها طرف في طلبها", async () => {
    const id = await submit();
    await requestCompletion(id);
    const deadline = (
      await t.db
        .select()
        .from(applicationDeadlines)
        .where(eq(applicationDeadlines.applicationId, id))
    )[0];
    const error = await as.researcher2
      .extendCompletion({
        deadlineId: deadline.id,
        newDueAt: new Date(deadline.dueAt.getTime() + 7 * 24 * 3600 * 1000),
        reason: "طلب المتقدم مهلة إضافية",
        idempotencyKey: key(),
      })
      .then(
        () => null,
        (failure: unknown) => failure
      );
    expect(error).toMatchObject({ code: "BAD_REQUEST" });
    expect(workflowCauseOf(error)).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "deadline-extension",
    });
    await t.raw.query("UPDATE support_applications SET submittedByUserId = ? WHERE id = ?", [
      seed.users.researcher2,
      id,
    ]);
    await expect(
      as.researcher2.extendCompletion({
        deadlineId: deadline.id,
        newDueAt: new Date(deadline.dueAt.getTime() + 86400000),
        reason: "تمديد ممن أدخل الطلب",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await t.db
          .select()
          .from(applicationDeadlines)
          .where(eq(applicationDeadlines.id, deadline.id))
      )[0].dueAt
    ).toEqual(deadline.dueAt);
  });

  // ── إسقاط المتقدم في mine وdetails ──

  it("mine يعيد المسودات أولًا بإسقاط المتقدم والعبارة المشتقة، بلا أعمدة المحاور الخام ولا بيانات التحقق", async () => {
    const id = await submit();
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: [],
    });
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      idempotencyKey: key(),
    });
    const rows = await as.applicant.mine();
    expect(rows.map(row => row.application.id)).toEqual([draft.applicationId, id]);
    for (const forbidden of [
      "verifiedData",
      "assignedCaseWorkerId",
      "deliberationStatus",
      "stopReasonCode",
      "awaitingRole",
      "dataRevision",
      "stateVersion",
    ])
      expect(Object.keys(rows[1].application)).not.toContain(forbidden);
    expect(rows[1].applicantStatus).toMatchObject({
      code: "under_review",
      headlineAr: expect.any(String),
    });
    expect(JSON.stringify(rows)).not.toMatch(/"(in_progress|needs_study|not_required)"/);
  });

  it("تفاصيل المتقدم: الأحداث المسموحة برسالتها الآمنة وحدها، ولا ملاحظة الباحث ولا فاعل ولا محاور", async () => {
    const id = await submit();
    await as.researcher.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: [],
    });
    const view = await as.applicant.details({ applicationId: id });
    expect(view.events.map(event => event.eventType)).toEqual(["submitted"]);
    expect(JSON.stringify(view)).not.toContain(STUDY_NOTE);
    expect(view.application).not.toHaveProperty("verifiedData");
    const proxyView = callerFor(seed.users.proxy_applicant, ["proxy_applicant"]);
    await expect(proxyView.details({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
