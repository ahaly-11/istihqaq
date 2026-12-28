/**
 * دراسة الحالة على MySQL 8 حقيقية: T12 عبر المنفّذ، ومفتاح الأثر الفريد، ومحاولات التحقق،
 * وbumpDataRevision لكل كاتب، وإسقاط اللجنة في overview، وIDOR على كل معرّف مورد.
 * كل الانتقالات عبر المنفّذ الحقيقي (server/workflow/executor.ts)، بلا بديل.
 */
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { COMMITTEE_APPLICATION_KEYS, keyPaths } from "@shared/workflow/projections";
import {
  applicationDeadlines,
  applicationDecisions,
  applicationDocuments,
  deliberationPackages,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  caseStudyTasks,
  completionRequests,
  fieldDefinitions,
  supportApplications,
  userNotifications,
  verificationAttempts,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { LEGACY_EFFECT_TASK_TITLES, effectTaskKeys } from "../workflow/effectTasks";
import { workflowCauseOf } from "../workflow/contract";
import { LEGACY_COMPLETION_REQUEST } from "@shared/workflow/legacyState";
import { loadCaseworkActors, unverifiableHoldReference } from "../domain/caseworkWorkflow";

import { caseworkRouter, OUT_OF_SCOPE_MESSAGE } from "./casework";
import { applicationsRouter } from "./applications";

const uuid = () => crypto.randomUUID();

function context(id: number, roles: Role[]): TrpcContext {
  const now = new Date();
  return {
    user: {
      id,
      openId: `t-${id}`,
      name: "موظف",
      email: null,
      loginMethod: "password",
      role: roles.includes("applicant") ? "applicant" : "staff",
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } as TrpcContext;
}

/** بيانات النفقة: الحالة الصحية (عامل مرحلة الدراسة) ناقصة، والدخل فوق 9,600 فينطبق استثناء «دخل مرتفع». */
const INCOMPLETE_HIGH_INCOME = {
  monthlyIncome: 12000,
  dependents: 6,
  age: 45,
  housingOwnership: "rent",
};
/** بيانات كاملة لمرحلة الدراسة: لا نقص ولا استثناء، ويبقى عامل اللجنة فتكون النتيجة needs_review. */
const COMPLETE_DATA = {
  monthlyIncome: 2500,
  dependents: 6,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "chronic",
};

describeWithMysql("دراسة الحالة على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let researcher: ReturnType<typeof caseworkRouter.createCaller>;

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    researcher = caseworkRouter.createCaller(context(seed.users.researcher, ["researcher"]));
    await database.db.insert(fieldDefinitions).values([
      {
        key: "monthlyIncome",
        name: "إجمالي الدخل الشهري",
        description: "الدخل الشهري للأسرة",
        kind: "numeric_band",
      },
      {
        key: "healthStatus",
        name: "الحالة الصحية في الأسرة",
        description: "الحالة الصحية",
        kind: "select",
        defaultStage: "review",
      },
      // مفهوم نشط في القاموس لا تقرؤه قاعدة النفقة: غير حاسم.
      { key: "employerName", name: "جهة العمل", description: "جهة عمل العائل", kind: "select" },
    ]);
  });

  async function insertApplication(
    overrides: Partial<typeof supportApplications.$inferInsert> = {}
  ) {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-C-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: COMPLETE_DATA,
      state: "submitted",
      requestStatus: "submitted",
      submittedAt: new Date(),
      ...overrides,
    });
    return Number(created[0].insertId);
  }
  const applicationRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const tasksOf = (id: number) =>
    database.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.applicationId, id));
  const notificationsOf = async (id: number) =>
    (
      await database.db
        .select()
        .from(userNotifications)
        .where(eq(userNotifications.applicationId, id))
    ).length;

  // ── T12 ومفتاح الأثر ──

  it("إعادة تطبيق السياسة لا تعيد فتح مهمة مغلقة ولا تكررها، والمفاتيح بصيغها المعتمدة", async () => {
    const id = await insertApplication({ applicantData: INCOMPLETE_HIGH_INCOME });
    const first = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة الأولى للسياسة",
    });
    expect(first).toMatchObject({ success: true, createdTasks: 2, closedTasksKept: 0 });
    expect(first.evaluation.outcome).toBe("incomplete");
    const tasks = await tasksOf(id);
    expect(tasks.map(task => task.effectKey).sort()).toEqual(
      [
        effectTaskKeys.exception(seed.policyVersionId, first.evaluation.exceptions[0]),
        effectTaskKeys.missingFactor(seed.policyVersionId, "health"),
      ].sort()
    );

    for (const task of tasks)
      await researcher.updateTask({
        taskId: task.id,
        status: "completed",
        resultNote: "وُثّقت النتيجة في دراسة الحالة.",
      });
    const notificationsAfterFirst = await notificationsOf(id);

    const second = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "إعادة القراءة بعد إغلاق المهام",
    });
    expect(second).toMatchObject({ createdTasks: 0, closedTasksKept: 2 });
    const after = await tasksOf(id);
    expect(after).toHaveLength(2);
    expect(
      after.every(
        task => task.status === "completed" && task.resultNote === "وُثّقت النتيجة في دراسة الحالة."
      )
    ).toBe(true);
    // لا إشعار ثانٍ: العبارة لم تتغير (والمعالج لا يكتب إشعارًا بنفسه).
    expect(await notificationsOf(id)).toBe(notificationsAfterFirst);
    // النقص باقٍ في التقييم: لا يكتمل التحقق بإغلاق المهمة وحده.
    expect(second.axes).toMatchObject({ verification: "in_progress", eligibility: "undetermined" });
    expect((await applicationRow(id)).stopReasonCode).toBe("missing_data");
  });

  it("مهمة قديمة مغلقة بلا مفتاح بعنوانها الحرفي تُتبنى وتبقى مغلقة، فلا تظهر مهمة مفتوحة مكررة بجوارها", async () => {
    const id = await insertApplication({
      applicantData: { ...COMPLETE_DATA, healthStatus: undefined },
    });
    const title = LEGACY_EFFECT_TASK_TITLES.missingFactor("الحالة الصحية في الأسرة");
    await database.db.insert(caseStudyTasks).values({
      applicationId: id,
      taskType: "verify_fact",
      title,
      instructions: "قديمة",
      priority: "high",
      status: "completed",
      resultNote: "مهمة قديمة أُغلقت",
      createdByUserId: seed.users.researcher,
      completedByUserId: seed.users.researcher,
      completedAt: new Date(),
    });
    const result = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة بعد الترحيل",
    });
    expect(result).toMatchObject({ createdTasks: 0, adoptedTasks: 1, closedTasksKept: 1 });
    const tasks = await tasksOf(id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      status: "completed",
      effectKey: effectTaskKeys.missingFactor(seed.policyVersionId, "health"),
    });
  });

  it("T12 بلا حواجز: التحقق مكتمل والأهلية من التقييم وcompletedAt، والتقييم بـ insertEvaluation وحدثه مرتبط به، ولا يكتب المعالج إشعارًا", async () => {
    const id = await insertApplication({ dataRevision: 3 });
    const result = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "اعتماد الحقائق وإعادة القراءة",
      idempotencyKey: uuid(),
    });
    expect(result.axes).toMatchObject({
      request: "submitted",
      verification: "complete",
      eligibility: "needs_study",
      deliberation: "not_required",
    });
    expect(["under_review", "ready_for_committee"]).toContain(result.state);
    expect(result.blockerCount).toBe(0);
    const row = await applicationRow(id);
    expect(row).toMatchObject({
      verificationStatus: "complete",
      eligibilityStatus: "needs_study",
      assignedCaseWorkerId: seed.users.researcher,
      stopReasonCode: null,
      stateVersion: 1,
    });
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(row.verifiedData).toMatchObject({ monthlyIncome: 2500 });
    const evaluations = await database.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, id));
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0]).toMatchObject({
      isPreliminary: 0,
      dataRevision: 3,
      changeKind: "initial",
      outcome: "needs_review",
    });
    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "casework_policy_applied")
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transitionKey: "apply_policy",
      evaluationId: evaluations[0].id,
      actorUserId: seed.users.researcher,
      visibility: "staff",
    });
    // الإشعار من البطاقة وحدها (applicant_status_changed عند تغير العبارة)، لا عنوان «تحديث دراسة طلبك» القديم.
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, id));
    expect(notes.every(note => note.title !== "تحديث دراسة طلبك")).toBe(true);
  });

  it("T12 بمفتاح منع التكرار: الإعادة بالمفتاح نفسه لا تنشئ تقييمًا ولا حدثًا ثانيًا", async () => {
    const id = await insertApplication({ applicantData: INCOMPLETE_HIGH_INCOME });
    const key = uuid();
    const first = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة واحدة",
      idempotencyKey: key,
    });
    const again = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة واحدة",
      idempotencyKey: key,
    });
    expect(again.replayed).toBe(true);
    expect(again.createdTasks).toBe(first.createdTasks);
    expect(
      await database.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
    ).toHaveLength(1);
    expect((await applicationRow(id)).stateVersion).toBe(1);
  });

  it("تطبيقان متزامنان للسياسة على الطلب نفسه يتسلسلان بقفل الصف: لا مهمة مكررة لأي مفتاح أثر، وstateVersion يزيد مرتين", async () => {
    const id = await insertApplication({ applicantData: INCOMPLETE_HIGH_INCOME });
    const results = await Promise.all([
      researcher.applyPolicyFacts({ applicationId: id, note: "القراءة أ" }),
      researcher.applyPolicyFacts({ applicationId: id, note: "القراءة ب" }),
    ]);
    expect(results.map(result => result.createdTasks).sort()).toEqual([0, 2]);
    const tasks = await tasksOf(id);
    expect(tasks).toHaveLength(2);
    expect(new Set(tasks.map(task => task.effectKey)).size).toBe(2);
    expect((await applicationRow(id)).stateVersion).toBe(2);
  });

  it("T12 يرفض الطلب المحسوم والمسودة بلا أي كتابة، ويمنع صاحب الطلب من دراسته (party_conflict)", async () => {
    const decided = await insertApplication({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await expect(
      researcher.applyPolicyFacts({ applicationId: decided, note: "محاولة بعد القرار" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const draft = await insertApplication({ state: "draft", requestStatus: "draft" });
    await expect(
      researcher.applyPolicyFacts({ applicationId: draft, note: "محاولة على مسودة" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const own = await insertApplication({ applicantUserId: seed.users.researcher });
    const error = await researcher
      .applyPolicyFacts({ applicationId: own, note: "دراسة طلبي" })
      .catch(failure => failure);
    expect(error).toMatchObject({ code: "FORBIDDEN" });
    expect(workflowCauseOf(error)?.stops).toContain("party_conflict");
    for (const id of [decided, draft, own]) {
      expect(await tasksOf(id)).toHaveLength(0);
      expect(
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.applicationId, id))
      ).toHaveLength(0);
      expect((await applicationRow(id)).stateVersion).toBe(0);
    }
  });

  // ── محاولات التحقق ──

  it("recordVerificationAttempt(unavailable): محاولة محفوظة، وحقيقة «متعذر التحقق» لا صفر، وحدث دراسة، وdataRevision يزيد، والسياسة تبقى على التصريح", async () => {
    const id = await insertApplication();
    const result = await researcher.recordVerificationAttempt({
      applicationId: id,
      idempotencyKey: uuid(),
      factKey: "monthlyIncome",
      sourceKind: "official_source",
      sourceLabel: "منصة التحقق من الدخل",
      outcome: "unavailable",
      alternativeRequested: "كشف حساب بنكي لثلاثة أشهر",
    });
    expect(result).toMatchObject({ success: true });
    const attempts = await database.db
      .select()
      .from(verificationAttempts)
      .where(eq(verificationAttempts.applicationId, id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      id: result.id,
      factKey: "monthlyIncome",
      outcome: "unavailable",
      attemptedByUserId: seed.users.researcher,
      alternativeRequested: "كشف حساب بنكي لثلاثة أشهر",
    });
    const facts = await database.db
      .select()
      .from(applicationFacts)
      .where(eq(applicationFacts.applicationId, id));
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      id: result.factId,
      fieldKey: "monthlyIncome",
      evidenceState: "unverifiable",
      applicability: "unknown",
      isPolicyValue: 0,
    });
    expect(facts[0].value).toEqual({ state: "unverifiable", verificationAttemptId: result.id });
    expect(JSON.stringify(facts[0].value)).not.toMatch(/:0[,}]|false/);
    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "verification_attempt_recorded")
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0].message).toContain("متعذرة التحقق");
    expect((await applicationRow(id)).dataRevision).toBe(1);

    // المحرك لا يرى صفرًا؛ يبقى الدخل المصرح به.
    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة بعد تعذر المصدر",
    });
    expect((await applicationRow(id)).verifiedData).toMatchObject({ monthlyIncome: 2500 });
    expect(applied.evaluation.factors.find(factor => factor.factorId === "income")?.value).toBe(
      2500
    );
  });

  const evidenceOf = (id: number) =>
    database.db.select().from(applicationEvidence).where(eq(applicationEvidence.applicationId, id));
  const unavailableIncome = (id: number, sourceLabel = "منصة التحقق من الدخل") =>
    researcher.recordVerificationAttempt({
      applicationId: id,
      idempotencyKey: uuid(),
      factKey: "monthlyIncome",
      sourceKind: "official_source",
      sourceLabel,
      outcome: "unavailable",
      alternativeRequested: "كشف حساب بنكي لثلاثة أشهر",
    });

  it("تعذر التحقق من معلومة حاسمة (الدخل) يعلّق القرار المعتمد عليها: دليل بديل مطلوب، وT12 جارٍ بـ evidence_pending، وT20i مرفوض، حتى يُراجَع البديل", async () => {
    const id = await insertApplication();
    const attempt = await unavailableIncome(id);
    expect(attempt).toMatchObject({ decisive: true, holdEvidenceId: expect.any(Number) });
    const holds = await evidenceOf(id);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      id: attempt.holdEvidenceId,
      state: "requested",
      factId: attempt.factId,
      evidenceType: "verification_alternative",
      externalReference: unverifiableHoldReference(seed.policyVersionId, "monthlyIncome"),
    });
    expect(holds[0].title).toContain("كشف حساب بنكي لثلاثة أشهر");
    const event = (
      await database.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, id),
            eq(applicationEvents.eventType, "verification_attempt_recorded")
          )
        )
    )[0];
    expect(event.message).toContain("عُلّق القرار المعتمد عليها");
    // محاولة متعذرة ثانية للمعلومة نفسها لا تكرر التعليق.
    expect((await unavailableIncome(id, "مصدر الدخل الاحتياطي")).holdEvidenceId).toBe(
      attempt.holdEvidenceId
    );
    expect(await evidenceOf(id)).toHaveLength(1);

    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة بعد تعذر مصدر الدخل",
    });
    expect(applied.axes).toMatchObject({ verification: "in_progress" });
    expect(applied.blockerCount).toBe(1);
    expect((await applicationRow(id)).stopReasonCode).toBe("evidence_pending");
    // القرار المعتمد على الدخل معلّق. لا قرار إلا بعد إحالة (T13) وجولة، والإحالة تشترط تحققًا مكتملًا بلا حواجب
    // (no_decision_blockers)، فتُرفض الإحالة نفسها، ولا تُكتب حزمة ولا قرار.
    const refused = await researcher
      .referToCommittee({
        applicationId: id,
        recommendationText: "توصية بعرض الحالة على اللجنة قبل وصول البديل المطلوب.",
        idempotencyKey: uuid(),
      })
      .catch(failure => failure);
    expect(refused).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      workflowCauseOf(refused)?.stops.some(
        stop => stop === "invalid_from_state" || stop === "evidence_pending"
      )
    ).toBe(true);
    expect(
      await database.db
        .select()
        .from(deliberationPackages)
        .where(eq(deliberationPackages.applicationId, id))
    ).toHaveLength(0);
    expect(
      await database.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, id))
    ).toHaveLength(0);

    // وصل البديل وطابق: يرتفع التعليق ويكتمل التحقق.
    await researcher.reviewEvidence({
      evidenceId: attempt.holdEvidenceId!,
      state: "verified",
      reviewerNote: "طابق كشف الحساب التصريح.",
    });
    const resumed = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة بعد البديل",
    });
    expect(resumed.axes).toMatchObject({ verification: "complete" });
    // وبعد بديل موثق لا تعيد محاولة متعذرة أخرى التعليق.
    expect((await unavailableIncome(id, "إعادة محاولة المصدر")).holdEvidenceId).toBe(
      attempt.holdEvidenceId
    );
  });

  it("البديل المرفوض لا يرفع التعليق، فالمحاولة المتعذرة التالية تطلب بديلًا جديدًا", async () => {
    const id = await insertApplication();
    const first = await unavailableIncome(id);
    await researcher.reviewEvidence({
      evidenceId: first.holdEvidenceId!,
      state: "rejected",
      reviewerNote: "الكشف لا يخص المتقدم.",
    });
    const second = await unavailableIncome(id, "إعادة محاولة المصدر");
    expect(second.holdEvidenceId).not.toBe(first.holdEvidenceId);
    expect((await evidenceOf(id)).map(item => item.state).sort()).toEqual([
      "rejected",
      "requested",
    ]);
  });

  it("تعذر التحقق من معلومة غير حاسمة في هذه المرحلة لا يعلّق شيئًا، فتُستكمل الأعمال ويكتمل التحقق", async () => {
    const id = await insertApplication();
    const attempt = await researcher.recordVerificationAttempt({
      applicationId: id,
      idempotencyKey: uuid(),
      factKey: "employerName",
      sourceKind: "official_source",
      sourceLabel: "منصة جهات العمل",
      outcome: "unavailable",
      alternativeRequested: "خطاب من جهة العمل",
    });
    expect(attempt).toMatchObject({
      decisive: false,
      holdEvidenceId: null,
      factId: expect.any(Number),
    });
    expect(await evidenceOf(id)).toHaveLength(0);
    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة بعد تعذر مصدر غير حاسم",
    });
    expect(applied.axes).toMatchObject({ verification: "complete" });
  });

  it("T05 ثم T12 بلا مهام ولا أدلة: طلب الاستكمال يبقى مفتوحًا ومهلته قائمة، والتحقق ناقص، ولا إشعار تغيّر للمتقدم", async () => {
    const id = await insertApplication();
    await applicationsRouter
      .createCaller(context(seed.users.researcher, ["researcher"]))
      .requestCompletion({
        applicationId: id,
        items: [
          { code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" },
        ],
        applicantInstructions: "أرسل كشف الحساب لآخر ثلاثة أشهر.",
        idempotencyKey: uuid(),
      });
    expect((await applicationRow(id)).verificationStatus).toBe("incomplete");
    const notificationsBefore = await notificationsOf(id);
    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة أثناء انتظار المتقدم",
    });
    expect(applied.axes).toMatchObject({ verification: "incomplete", eligibility: "needs_study" });
    expect(applied.blockerCount).toBe(1);
    const requests = await database.db
      .select()
      .from(completionRequests)
      .where(eq(completionRequests.applicationId, id));
    expect(requests.map(request => request.status)).toEqual(["open"]);
    const deadlines = await database.db
      .select()
      .from(applicationDeadlines)
      .where(
        and(eq(applicationDeadlines.applicationId, id), eq(applicationDeadlines.kind, "completion"))
      );
    expect(deadlines.map(deadline => deadline.status)).toEqual(["open"]);
    expect(await notificationsOf(id)).toBe(notificationsBefore);
  });

  it("طلب مرحّل من «بانتظار المستندات» (0017): طلب الاستكمال legacy_migration ليس حاجبًا، فإغلاق مهام الباحث ثم T12 يخرج التحقق من «ناقص» وتلغي البطاقة الطلب المرحّل", async () => {
    // صورة صف 0017: ط = submitted، وت = incomplete، وmissing_documents، وطلب legacy_migration مفتوح بلا مهلة، والسبب الأصلي مهمة الباحث المفتوحة.
    const id = await insertApplication({
      state: "awaiting_documents",
      verificationStatus: "incomplete",
      stopReasonCode: "missing_documents",
    });
    await database.db.insert(completionRequests).values({
      applicationId: id,
      deadlineId: null,
      source: LEGACY_COMPLETION_REQUEST.source,
      items: [{ ...LEGACY_COMPLETION_REQUEST.item }],
      applicantInstructions: LEGACY_COMPLETION_REQUEST.applicantInstructions,
      internalNote: LEGACY_COMPLETION_REQUEST.internalNote,
      status: "open",
    });
    const task = await database.db.insert(caseStudyTasks).values({
      applicationId: id,
      taskType: "follow_up",
      title: "متابعة قديمة",
      instructions: "قديمة",
      priority: "high",
      status: "open",
      createdByUserId: seed.users.researcher,
      assignedToUserId: seed.users.researcher,
    });

    const blocked = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "قراءة والمهمة مفتوحة",
    });
    expect(blocked.axes).toMatchObject({ verification: "incomplete" });
    expect(blocked.blockerCount).toBe(1);
    expect((await applicationRow(id)).stopReasonCode).toBe("missing_documents");

    await researcher.updateTask({
      taskId: Number(task[0].insertId),
      status: "completed",
      resultNote: "أُنجزت المتابعة.",
    });
    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "إعادة القراءة بعد إغلاق المهمة",
    });
    expect(applied.blockerCount).toBe(0);
    expect(applied.axes).toMatchObject({
      request: "submitted",
      verification: "complete",
      eligibility: "needs_study",
    });
    expect((await applicationRow(id)).stopReasonCode).toBeNull();
    const requests = await database.db
      .select()
      .from(completionRequests)
      .where(eq(completionRequests.applicationId, id));
    expect(requests.map(request => [request.source, request.status])).toEqual([
      ["legacy_migration", "cancelled"],
    ]);
  });

  it("الباحث يستبدل الطلب المرحّل العام مباشرة بـ T05 من «ناقص» ببنود محددة ومهلة وإشعار، ولا يستبدل طلبًا جاريًا بمهلته", async () => {
    const id = await insertApplication({
      state: "awaiting_documents",
      verificationStatus: "incomplete",
      stopReasonCode: "missing_documents",
    });
    await database.db.insert(completionRequests).values({
      applicationId: id,
      deadlineId: null,
      source: LEGACY_COMPLETION_REQUEST.source,
      items: [{ ...LEGACY_COMPLETION_REQUEST.item }],
      applicantInstructions: LEGACY_COMPLETION_REQUEST.applicantInstructions,
      internalNote: LEGACY_COMPLETION_REQUEST.internalNote,
      status: "open",
    });
    expect(LEGACY_COMPLETION_REQUEST.item.labelAr).not.toContain("آخر إشعار");
    expect(LEGACY_COMPLETION_REQUEST.applicantInstructions).not.toContain("آخر إشعار");
    expect(await researcher.overview({ applicationId: id })).toMatchObject({
      legacyCompletionOpen: true,
    });
    const applications = applicationsRouter.createCaller(
      context(seed.users.researcher, ["researcher"])
    );
    const result = await applications.requestCompletion({
      applicationId: id,
      items: [{ code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" }],
      applicantInstructions: "أرسل كشف حساب آخر ثلاثة أشهر.",
      idempotencyKey: uuid(),
    });
    expect(result).toMatchObject({
      success: true,
      axes: { request: "submitted", verification: "incomplete" },
    });
    const requests = await database.db
      .select()
      .from(completionRequests)
      .where(eq(completionRequests.applicationId, id))
      .orderBy(completionRequests.id);
    expect(requests.map(request => [request.source, request.status])).toEqual([
      ["legacy_migration", "cancelled"],
      ["researcher", "open"],
    ]);
    const deadline = (
      await database.db
        .select()
        .from(applicationDeadlines)
        .where(eq(applicationDeadlines.applicationId, id))
    )[0];
    expect(deadline).toMatchObject({ kind: "completion", status: "open" });
    expect(requests[1].deadlineId).toBe(deadline.id);
    const notice = (
      await database.db
        .select()
        .from(userNotifications)
        .where(
          and(
            eq(userNotifications.applicationId, id),
            eq(userNotifications.kind, "completion_requested")
          )
        )
    )[0];
    expect(notice).toMatchObject({
      recipientUserId: seed.users.applicant,
      deadlineId: deadline.id,
    });
    expect(notice.body).toContain("كشف الحساب البنكي");
    expect(await researcher.overview({ applicationId: id })).toMatchObject({
      legacyCompletionOpen: false,
    });
    // الطلب الجاري بمهلته لا يُستبدل بـ T05 أخرى.
    const refused = await applications
      .requestCompletion({
        applicationId: id,
        items: [{ code: "income", factKey: "monthlyIncome" }],
        applicantInstructions: "حدّث الدخل الشهري.",
        idempotencyKey: uuid(),
      })
      .then(
        () => null,
        (error: unknown) => error
      );
    expect(refused).toMatchObject({ code: "BAD_REQUEST" });
    expect(workflowCauseOf(refused)?.stops).toEqual(["invalid_from_state"]);
    expect(
      (
        await database.db
          .select()
          .from(completionRequests)
          .where(
            and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open"))
          )
      ).map(request => request.id)
    ).toEqual([requests[1].id]);
  });

  it("recordVerificationAttempt: المفتاح نفسه يعيد النتيجة نفسها بلا صف ثانٍ، وبمدخل مختلف CONFLICT، ومفهوم خارج القاموس مرفوض", async () => {
    const id = await insertApplication();
    const key = uuid();
    const input = {
      applicationId: id,
      idempotencyKey: key,
      factKey: "monthlyIncome",
      sourceKind: "document" as const,
      sourceLabel: "تعريف راتب",
      outcome: "confirmed" as const,
    };
    const first = await researcher.recordVerificationAttempt(input);
    expect(await researcher.recordVerificationAttempt(input)).toEqual(first);
    const conflict = await researcher
      .recordVerificationAttempt({ ...input, outcome: "error" })
      .catch(failure => failure);
    expect(conflict).toMatchObject({ code: "CONFLICT" });
    expect(workflowCauseOf(conflict)?.stops).toEqual(["idempotency_conflict"]);
    expect(
      await database.db
        .select()
        .from(verificationAttempts)
        .where(eq(verificationAttempts.applicationId, id))
    ).toHaveLength(1);
    // محاولة «مؤكدة» لا تكتب حقيقة ولا دليلًا، فليست من بيانات الحزمة (عمود dataRevision) ولا تزيد المراجعة.
    expect((await applicationRow(id)).dataRevision).toBe(0);
    await expect(
      researcher.recordVerificationAttempt({
        ...input,
        idempotencyKey: uuid(),
        factKey: "freeText",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("قاموس") });
    await expect(
      researcher.recordVerificationAttempt({ ...input, idempotencyKey: "sys:deadline:1:r1" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("recordVerificationAttempt يمر بفصل الواجبات والحالة النهائية تحت القفل، ولا يكتب شيئًا عند الرفض", async () => {
    const proxied = await insertApplication({ submittedByUserId: seed.users.researcher });
    await expect(
      researcher.recordVerificationAttempt({
        applicationId: proxied,
        idempotencyKey: uuid(),
        sourceKind: "other",
        sourceLabel: "اتصال هاتفي",
        outcome: "confirmed",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("بالنيابة") });
    const decided = await insertApplication({
      state: "rejected",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await expect(
      researcher.recordVerificationAttempt({
        applicationId: decided,
        idempotencyKey: uuid(),
        sourceKind: "other",
        sourceLabel: "اتصال هاتفي",
        outcome: "confirmed",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إعادة فتح قرار موثقة"),
    });
    await expect(
      researcher.recordVerificationAttempt({
        applicationId: 999_999_999,
        idempotencyKey: uuid(),
        sourceKind: "other",
        sourceLabel: "اتصال هاتفي",
        outcome: "confirmed",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const id of [proxied, decided]) {
      expect(
        await database.db
          .select()
          .from(verificationAttempts)
          .where(eq(verificationAttempts.applicationId, id))
      ).toHaveLength(0);
      expect((await applicationRow(id)).dataRevision).toBe(0);
    }
  });

  it("loadCaseworkActors: من سجّل محاولة تحقق أو حدث دراسة أو أُسند إليه الطلب «درسه» (القاعدتان 2 و7)، بلا تكرار", async () => {
    const id = await insertApplication({ assignedCaseWorkerId: seed.users.researcher2 });
    await caseworkRouter.createCaller(context(seed.users.researcher2, ["researcher"])).createTask({
      applicationId: id,
      taskType: "follow_up",
      title: "متابعة",
      instructions: "اتصل بالمتقدم.",
    });
    await researcher.recordVerificationAttempt({
      applicationId: id,
      idempotencyKey: uuid(),
      sourceKind: "document",
      sourceLabel: "تعريف راتب",
      outcome: "confirmed",
    });
    const row = await applicationRow(id);
    expect((await loadCaseworkActors(database.db, row)).sort()).toEqual(
      [seed.users.researcher, seed.users.researcher2].sort()
    );
    expect(await loadCaseworkActors(database.db, { id: await insertApplication() })).toEqual([]);
  });

  // ── الكتّاب غير الانتقاليين: bumpDataRevision وIDOR ──

  it("كل كاتب لبيانات الحزمة (الحقائق والأدلة والمرفقات) يزيد dataRevision مرة واحدة، والمهام لا تزيده، وكلها تسجل حدث دراسة بدوره", async () => {
    const id = await insertApplication();
    const document = await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "هوية.pdf",
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
    });
    const fact = await researcher.recordFact({
      applicationId: id,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "verified",
      value: { value: 2600 },
      evidenceState: "verified",
      isPolicyValue: true,
      policyRationale: "طابق كشف الحساب.",
    });
    const evidence = await researcher.createEvidence({
      applicationId: id,
      factId: fact.id,
      documentId: Number(document[0].insertId),
      evidenceType: "كشف حساب",
      title: "كشف حساب ثلاثة أشهر",
    });
    await researcher.reviewEvidence({
      evidenceId: evidence.id,
      state: "verified",
      reviewerNote: "طابق الأصل.",
    });
    await researcher.reviewDocument({
      documentId: Number(document[0].insertId),
      verificationState: "verified",
      reviewerNote: "طابق الأصل.",
    });
    const task = await researcher.createTask({
      applicationId: id,
      evidenceId: evidence.id,
      taskType: "follow_up",
      title: "متابعة",
      instructions: "اتصل بالمتقدم.",
    });
    await researcher.updateTask({ taskId: task.id, status: "in_progress" });
    const row = await applicationRow(id);
    expect(row.dataRevision).toBe(4);
    expect(row.stateVersion).toBe(0);
    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id));
    expect(events.map(event => event.eventType)).toEqual([
      "case_fact_recorded",
      "case_evidence_requested",
      "case_evidence_reviewed",
      "case_document_reviewed",
      "case_task_created",
      "case_task_updated",
    ]);
    expect(
      events.every(
        event =>
          event.actorRole === "researcher" &&
          event.visibility === "staff" &&
          event.actorUserId === seed.users.researcher
      )
    ).toBe(true);
  });

  it("تكرار مراجعة الدليل أو تحديث المهمة بالحالة نفسها يُرفض ولا يكتب قيدًا ثانيًا، والمفتاح نفسه يعيد النتيجة المحفوظة", async () => {
    const id = await insertApplication();
    const evidence = await researcher.createEvidence({
      applicationId: id,
      evidenceType: "كشف حساب",
      title: "كشف حساب ثلاثة أشهر",
    });
    const task = await researcher.createTask({
      applicationId: id,
      taskType: "follow_up",
      title: "متابعة",
      instructions: "اتصل بالمتقدم.",
    });
    const reviewKey = uuid();
    await researcher.reviewEvidence({
      evidenceId: evidence.id,
      state: "received",
      reviewerNote: "سُجل الاستلام.",
      idempotencyKey: reviewKey,
    });
    await expect(
      researcher.reviewEvidence({
        evidenceId: evidence.id,
        state: "received",
        reviewerNote: "سُجل الاستلام.",
        idempotencyKey: reviewKey,
      })
    ).resolves.toEqual({ success: true });
    await expect(
      researcher.reviewEvidence({
        evidenceId: evidence.id,
        state: "received",
        reviewerNote: "سُجل الاستلام.",
        idempotencyKey: uuid(),
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("بهذه الحالة فعلًا"),
    });
    await researcher.updateTask({ taskId: task.id, status: "in_progress", idempotencyKey: uuid() });
    await expect(
      researcher.updateTask({ taskId: task.id, status: "in_progress", idempotencyKey: uuid() })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("بهذه الحالة فعلًا"),
    });
    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id));
    expect(events.map(event => event.eventType)).toEqual([
      "case_evidence_requested",
      "case_task_created",
      "case_evidence_reviewed",
      "case_task_updated",
    ]);
  });

  it("IDOR: لا يُربط دليل أو مهمة بحقيقة أو دليل أو مرفق من طلب آخر، ولا يُراجع مرفق مرحلي لم يُرسل", async () => {
    const id = await insertApplication();
    const other = await insertApplication({ applicantUserId: seed.users.otherApplicant });
    const foreignFact = await researcher.recordFact({
      applicationId: other,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "declared",
      value: { value: 1 },
      evidenceState: "declared",
    });
    const foreignEvidence = await researcher.createEvidence({
      applicationId: other,
      evidenceType: "كشف",
      title: "كشف للطلب الآخر",
    });
    const foreignDocument = await database.db.insert(applicationDocuments).values({
      applicationId: other,
      documentType: "identity",
      originalFilename: "x.pdf",
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.otherApplicant,
    });
    await expect(
      researcher.createEvidence({
        applicationId: id,
        factId: foreignFact.id,
        evidenceType: "كشف",
        title: "ربط خاطئ",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("طلبًا آخر") });
    await expect(
      researcher.createEvidence({
        applicationId: id,
        documentId: Number(foreignDocument[0].insertId),
        evidenceType: "كشف",
        title: "ربط خاطئ",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      researcher.createTask({
        applicationId: id,
        evidenceId: foreignEvidence.id,
        taskType: "follow_up",
        title: "ربط خاطئ",
        instructions: "لا تُنشأ.",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("طلبًا آخر") });
    await expect(
      researcher.createTask({
        applicationId: id,
        factId: foreignFact.id,
        taskType: "follow_up",
        title: "ربط خاطئ",
        instructions: "لا تُنشأ.",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const staged = await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "مرحلي.pdf",
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
      uploadState: "staged",
    });
    await expect(
      researcher.reviewDocument({
        documentId: Number(staged[0].insertId),
        verificationState: "verified",
        reviewerNote: "محاولة",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      researcher.reviewEvidence({
        evidenceId: 999_999_999,
        state: "verified",
        reviewerNote: "غير موجود",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      researcher.updateTask({ taskId: 999_999_999, status: "in_progress" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await applicationRow(id)).dataRevision).toBe(0);
    expect(
      await database.db
        .select()
        .from(applicationEvidence)
        .where(eq(applicationEvidence.applicationId, id))
    ).toHaveLength(0);
    expect(await tasksOf(id)).toHaveLength(0);
  });

  it("recordFact يرفض مفهومًا خارج القاموس النشط واسمًا لا يطابقه، بلا كتابة", async () => {
    const id = await insertApplication();
    await expect(
      researcher.recordFact({
        applicationId: id,
        fieldKey: "free_text",
        fieldLabel: "مفهوم حر",
        valueKind: "verified",
        value: { value: "100" },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "قيمة تحقق منها الدارس.",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("قاموس المفاهيم"),
    });
    await expect(
      researcher.recordFact({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "الدخل",
        valueKind: "verified",
        value: { value: "100" },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "قيمة تحقق منها الدارس.",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("لا يطابق") });
    expect(
      await database.db
        .select()
        .from(applicationFacts)
        .where(eq(applicationFacts.applicationId, id))
    ).toHaveLength(0);
    expect((await applicationRow(id)).dataRevision).toBe(0);
  });

  it("reviewDocument يعيد توثيق مرفق مرفوض إلى موثق ويسجل حدث مراجعة جديدًا بدل قفل الخطأ السابق", async () => {
    const id = await insertApplication();
    const document = await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "demo.pdf",
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
      verificationState: "rejected",
    });
    await expect(
      researcher.reviewDocument({
        documentId: Number(document[0].insertId),
        verificationState: "verified",
        reviewerNote: "أعيدت المراجعة بعد تصحيح الإدخال وتطابق المرفق مع مصدره.",
      })
    ).resolves.toEqual({ success: true });
    expect(
      (
        await database.db
          .select()
          .from(applicationDocuments)
          .where(eq(applicationDocuments.applicationId, id))
      )[0].verificationState
    ).toBe("verified");
    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "case_document_reviewed",
      message: "حالة مرفق «demo.pdf»: تم التحقق.",
    });
    expect(events[0].message).not.toMatch(/verified|in_progress|completed/);
  });

  // ── القراءة والإسقاط ──

  it("overview: عضو اللجنة ممنوع من طلب لم يصل إلى مرحلة القرار", async () => {
    const id = await insertApplication();
    await expect(
      caseworkRouter
        .createCaller(context(seed.users.committee_member, ["committee_member"]))
        .overview({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: OUT_OF_SCOPE_MESSAGE });
  });

  it("overview: اللجنة تأخذ إسقاط اللجنة وحده بلا بيانات المتقدم ولا الحقائق ولا الأدلة ولا المهام ولا المرفقات", async () => {
    const id = await insertApplication({
      state: "under_review",
      verificationStatus: "complete",
      eligibilityStatus: "needs_study",
      verifiedData: { monthlyIncome: 2500 },
    });
    await researcher.recordFact({
      applicationId: id,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "declared",
      value: { value: 2500 },
      evidenceState: "declared",
    });
    // قبل الإحالة لا تصله اللجنة، وبعدها بإسقاطها وحده.
    await expect(
      caseworkRouter
        .createCaller(context(seed.users.committee_member, ["committee_member"]))
        .overview({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await database.db
      .update(supportApplications)
      .set({ deliberationStatus: "in_preparation" })
      .where(eq(supportApplications.id, id));
    await researcher.createTask({
      applicationId: id,
      taskType: "follow_up",
      title: "متابعة",
      instructions: "اتصل بالمتقدم.",
    });
    await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "هوية.pdf",
      storageKey: "k",
      storageUrl: "https://storage/secret",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
    });
    const view = await caseworkRouter
      .createCaller(context(seed.users.committee_member, ["committee_member"]))
      .overview({ applicationId: id });
    expect(view.scope).toBe("committee");
    expect(view.application.id).toBe(id);
    expect(
      Object.keys(view.application).every(key =>
        (COMMITTEE_APPLICATION_KEYS as readonly string[]).includes(key)
      )
    ).toBe(true);
    expect(view).toMatchObject({
      facts: [],
      evidence: [],
      tasks: [],
      documents: [],
      verificationAttempts: [],
    });
    const paths = keyPaths(view);
    for (const forbidden of [
      "applicantData",
      "verifiedData",
      "storageUrl",
      "applicantUserId",
      "submittedByUserId",
      "assignedCaseWorkerId",
      "stopReasonCode",
      "dataRevision",
    ])
      expect(paths.some(path => path.endsWith(forbidden))).toBe(false);
  });

  it("overview للباحث: العرض الكامل ومحاولات التحقق وتبويبات الطابور التي يقع فيها الطلب، دون المرفقات المرحلية", async () => {
    const id = await insertApplication();
    const submitted = await database.db.insert(applicationDocuments).values([
      {
        applicationId: id,
        documentType: "identity",
        originalFilename: "مرسل.pdf",
        storageKey: "k",
        storageUrl: "u",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
        uploadState: "submitted",
      },
      {
        applicationId: id,
        documentType: "identity",
        originalFilename: "مرحلي.pdf",
        storageKey: "k",
        storageUrl: "u",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
        uploadState: "staged",
      },
    ]);
    expect((await researcher.overview({ applicationId: id })).queueTabs).toEqual(["new"]);
    await researcher.recordVerificationAttempt({
      applicationId: id,
      idempotencyKey: uuid(),
      sourceKind: "field_visit",
      sourceLabel: "زيارة منزلية",
      outcome: "confirmed",
    });
    await researcher.applyPolicyFacts({ applicationId: id, note: "اعتماد الحقائق" });
    const view = await researcher.overview({ applicationId: id });
    expect(view.scope).toBe("casework");
    expect(view.application).toMatchObject({
      id,
      applicantData: COMPLETE_DATA,
      verificationStatus: "complete",
    });
    expect(view.documents.map(document => document.id)).toEqual([Number(submitted[0].insertId)]);
    expect(view.verificationAttempts).toHaveLength(1);
    expect(view.verificationAttempts[0]).toMatchObject({
      outcome: "confirmed",
      outcomeLabel: "تأكدت القيمة",
      sourceKindLabel: "زيارة ميدانية",
    });
    expect(view.queueTabs).toEqual(expect.arrayContaining(["awaiting_me", "ready_for_referral"]));
    expect(view.queueTabs).not.toContain("new");
  });
});
