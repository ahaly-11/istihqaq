/**
 * الأحكام البشرية والتصعيد وتوجيهات المداولة على MySQL 8 حقيقية:
 *  - casework.recordJudgment (النتيجة والمبرر والأدلة والصاحب والتاريخ والنطاق): هدف الحكم من نسخة الطلب (judgmentTargetFor)
 *    والنطاق = موضوع الشرط وscopeRefId NULL، والدليل حين يشترطه الشرط، والتصحيح حكم جديد ينسخ السابق (لا تحديث)
 *    والقاعدتان 1 و7 (judgmentRecorderError)، وbumpDataRevision، ومنع التكرار، وIDOR لكل معرّف.
 *  - casework.escalateJudgment وescalations وanswerEscalation (مسؤول السياسة لا يرى بيانات المتقدم).
 *  - casework.overview (judgments وconditions وescalations وguidance لنطاقي الموظف، ولا شيء منها للجنة).
 *  - createTask بالقوة، وupdateTask بالمخرج (not_possible بسبب)، والمهمة غير الملزمة لا تحجب T12 ولا T13 ولا T20.
 *  - T12: «ملك بالتقسيط» بلا ربط (رمز) يوقفه بـ unmapped_option، ومهام توجيهات المداولة بمفتاحها وقوتها.
 * الانتقالات كلها بالمنفّذ الحقيقي؛ والأحكام لا تُعدَّل أبدًا (جدولها للإضافة فقط).
 */
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  caseStudyTasks,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  fieldDefinitions,
  humanJudgments,
  policySources,
  supportApplications,
  userNotifications,
  verificationAttempts,
} from "../../drizzle/schema";
import { EVIDENCE_SYSTEM_TYPE_LABELS_AR } from "@shared/presentationLabels";
import { DEFAULT_VOTE_POLICY } from "@shared/workflow/votePolicy";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { actors, contextFor, key } from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";
import { appRouter } from "../routers";
import { loadConditionContext } from "../workflow/conditionContext";
import { loadCaseworkActors } from "../workflow/entryChecks";
import { effectTaskKeys } from "../workflow/effectTasks";
import { insertEvaluation } from "../workflow/insertEvaluation";
import { workflowCauseOf } from "../workflow/contract";
import {
  appealReviewerError,
  decisionByResearcherError,
  voterRecusalError,
} from "../domain/separationOfDuties";
import { policyApplicationAxes } from "../domain/caseworkWorkflow";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });

const RATIONALE = "اطلع الباحث على خطاب الدائن، وليس للدين جدولة قائمة.";
const QUESTION = "هل يكفي إقرار شفهي من الدائن لإثبات أن الدين بلا جدولة وفق المصدر المعتمد؟";
const ANSWER = "التفسير المعتمد: لا يكفي الإقرار الشفهي، ويُطلب خطاب مكتوب من الدائن.";

const judgmentCondition = (
  id: string,
  subject: "application" | "household",
  requiresEvidence: boolean,
  guidanceSourceKey: string
) => ({
  id,
  label: `شرط ${id}`,
  sourceKey: `tpl.debts.cond.4:${id}`,
  subject,
  evaluation: { kind: "human_judgment", judgmentKey: id, requiresEvidence, guidanceSourceKey },
  strength: "mandatory",
  whenFalse: "block",
  whenUnknown: "request_evidence",
});
/** نسخة ديون مبسطة: شرط «بلا جدولة» حكم بدليل على الطلب، وضابط «الكماليات» حكم بلا دليل على الأسرة. */
const JUDGMENT_RULE = {
  schemaVersion: 2,
  boundaryConvention: "lower_inclusive_upper_exclusive",
  assessmentPattern: "conditions_controls_committee",
  factors: [],
  conditions: [
    judgmentCondition("debt.unscheduled", "application", true, "tpl.debts.cond.4:debt.unscheduled"),
  ],
  controls: [
    {
      ...judgmentCondition("luxury", "household", false, "tpl.debts.ctl.1:luxury"),
      direction: "unspecified",
    },
  ],
  groups: [],
  tables: [],
  pendingDecisions: [],
  publicDecisionNote: "تُعرض الحالة على اللجنة بعد الدراسة.",
};
const v2Rule = (overrides: Record<string, unknown>) => ({
  schemaVersion: 2,
  boundaryConvention: "lower_inclusive_upper_exclusive",
  assessmentPattern: "conditions_controls_committee",
  factors: [],
  conditions: [],
  controls: [],
  groups: [],
  tables: [],
  pendingDecisions: [],
  publicDecisionNote: "تُعرض الحالة على اللجنة بعد الدراسة.",
  ...overrides,
});

describe("محاور T12 (نقية)", () => {
  const base = {
    currentVerification: "in_progress" as const,
    outcome: "needs_review" as const,
    evidence: [],
    openCompletionRequests: [],
  };
  it("رمز ربط القاموس (category-names وcategory-names-...) يعطي unmapped_option والتحقق مكتمل، ورمز قرار آخر لا يمسه، والحاجب يتقدم عليه", () => {
    expect(
      policyApplicationAxes({ ...base, tasks: [], decisionCodes: ["housing-mapping"] })
    ).toMatchObject({
      verification: "complete",
      stopReasonCode: "unmapped_option",
      eligibility: "needs_study",
    });
    expect(
      policyApplicationAxes({ ...base, tasks: [], decisionCodes: ["category-names"] })
    ).toMatchObject({
      verification: "complete",
      stopReasonCode: "unmapped_option",
    });
    expect(
      policyApplicationAxes({
        ...base,
        tasks: [],
        decisionCodes: ["nafaqa-minimum-amount", "age-calendar"],
      })
    ).toMatchObject({ verification: "complete", stopReasonCode: null });
    expect(
      policyApplicationAxes({
        ...base,
        tasks: [{ title: "مهمة", status: "open" }],
        decisionCodes: ["housing-mapping"],
      })
    ).toMatchObject({ verification: "in_progress", stopReasonCode: "open_mandatory_task" });
  });
  it("المهمة غير الملزمة (blocksDecision = 0) لا تحجب ولا تعطي open_mandatory_task، والقائمة بلا قيمة حاجبة", () => {
    expect(
      policyApplicationAxes({
        ...base,
        tasks: [{ title: "التفاوض", status: "open", blocksDecision: 0 }],
      })
    ).toMatchObject({ verification: "complete", stopReasonCode: null, blockers: [] });
    expect(
      policyApplicationAxes({
        ...base,
        tasks: [{ title: "مهمة", status: "open", blocksDecision: 1 }],
      })
    ).toMatchObject({ stopReasonCode: "open_mandatory_task" });
    expect(
      policyApplicationAxes({ ...base, tasks: [{ title: "مهمة", status: "open" }] })
    ).toMatchObject({ stopReasonCode: "open_mandatory_task" });
  });
});

describeWithMysql("الأحكام البشرية والتصعيد والمهام والتوجيهات على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const caller = (id: number, roles: Parameters<typeof contextFor>[1]) =>
    appRouter.createCaller(contextFor(id, roles)).casework;
  let researcher: ReturnType<typeof caller>;
  let researcher2: ReturnType<typeof caller>;
  let officer: ReturnType<typeof caller>;

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    researcher = caller(seed.users.researcher, ["researcher"]);
    researcher2 = caller(seed.users.researcher2, ["researcher"]);
    officer = caller(seed.users.policy_officer, ["policy_officer"]);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  let versionCounter = 1;
  const insertVersion = async (
    ruleSchema: unknown,
    workflowSchema: Record<string, unknown> | null = null
  ) => {
    const [base] = await t.db
      .select()
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    versionCounter += 1;
    const created = await t.db.insert(criteriaPolicyVersions).values({
      policyId: base.policyId,
      versionNumber: base.versionNumber + versionCounter,
      status: "draft",
      fieldSchema: base.fieldSchema,
      ruleSchema,
      workflowSchema,
      explanationSchema: { summary: "نسخة اختبار الأحكام" },
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
    });
    return Number(created[0].insertId);
  };
  const insertApplication = async (
    versionId: number | null,
    overrides: Partial<typeof supportApplications.$inferInsert> = {}
  ) => {
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `SUP-D2B-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: versionId,
      applicantData: {
        fullName: "متقدم سري الاسم",
        monthlyIncome: 1000,
        housingOwnership: "rent",
      },
      state: "submitted",
      requestStatus: "submitted",
      submittedAt: new Date(),
      ...overrides,
    });
    return Number(created[0].insertId);
  };
  const evidenceOf = async (
    applicationId: number,
    state: "requested" | "received" | "verified" | "rejected" | "conflicting" = "verified"
  ) =>
    Number(
      (
        await t.db
          .insert(applicationEvidence)
          .values({ applicationId, evidenceType: "creditor_statement", title: "كشف الدائن", state })
      )[0].insertId
    );
  const judgmentsOf = (applicationId: number) =>
    t.db
      .select()
      .from(humanJudgments)
      .where(eq(humanJudgments.applicationId, applicationId))
      .orderBy(humanJudgments.id);
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const record = (applicationId: number, extra: Record<string, unknown> = {}, as2 = researcher) =>
    as2.recordJudgment({
      applicationId,
      judgmentKey: "debt.unscheduled",
      scope: "application",
      result: "satisfied",
      rationale: RATIONALE,
      evidenceIds: [],
      idempotencyKey: key(),
      ...extra,
    } as never);
  const stopsOf = (error: unknown) => workflowCauseOf(error)?.stops ?? [];

  // ── recordJudgment ──

  it("recordJudgment: بطاقة الحكم كاملة على نسخة الطلب (النتيجة والمبرر والأدلة والصاحب والتاريخ والنطاق)، scopeRefId NULL، والحدث judgment_recorded، وdataRevision يزيد", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    const evidenceId = await evidenceOf(id);
    const before = await appRow(id);
    const result = await record(id, { evidenceIds: [evidenceId, evidenceId] });
    expect(result).toEqual({
      judgmentId: expect.any(Number),
      dataRevision: before.dataRevision + 1,
    });
    const [row] = await judgmentsOf(id);
    expect(row).toMatchObject({
      id: result.judgmentId,
      applicationId: id,
      policyVersionId: versionId,
      judgmentKey: "debt.unscheduled",
      scope: "application",
      scopeRefId: null,
      result: "satisfied",
      rationale: RATIONALE,
      evidenceIds: [evidenceId],
      recordedByUserId: seed.users.researcher,
      supersedesJudgmentId: null,
      escalationTaskId: null,
    });
    expect(row.recordedAt).toBeInstanceOf(Date);
    expect((await appRow(id)).dataRevision).toBe(before.dataRevision + 1);
    const events = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "judgment_recorded")
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: seed.users.researcher, visibility: "staff" });
    expect(events[0].metadata).toMatchObject({
      judgmentId: row.id,
      judgmentKey: "debt.unscheduled",
      policyVersionId: versionId,
    });
    // الضابط على الأسرة بلا اشتراط دليل يُقبل بلا دليل.
    await record(id, { judgmentKey: "luxury", scope: "household", result: "partial" });
    expect(
      (await judgmentsOf(id)).map(item => [item.judgmentKey, item.scope, item.evidenceIds])
    ).toEqual([
      ["debt.unscheduled", "application", [evidenceId]],
      ["luxury", "household", []],
    ]);
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد الحكم نفسه بلا صف ثانٍ ولا زيادة ثانية، وبمدخل آخر CONFLICT", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const evidenceId = await evidenceOf(id);
    const idempotencyKey = key();
    const first = await record(id, { evidenceIds: [evidenceId], idempotencyKey });
    const again = await record(id, { evidenceIds: [evidenceId], idempotencyKey });
    expect(again).toEqual(first);
    expect(await judgmentsOf(id)).toHaveLength(1);
    expect((await appRow(id)).dataRevision).toBe(first.dataRevision);
    await expect(
      record(id, { evidenceIds: [evidenceId], idempotencyKey, result: "not_satisfied" })
    ).rejects.toSatisfy(
      (error: unknown) =>
        (error as { code?: string }).code === "CONFLICT" &&
        stopsOf(error).includes("idempotency_conflict")
    );
    expect(await judgmentsOf(id)).toHaveLength(1);
  });

  it("نطاق يخالف موضوع الشرط BAD_REQUEST، وscopeRefId غير null BAD_REQUEST ولا صف يُكتب، ومفتاح غير معرّف في النسخة BAD_REQUEST، وطلب بلا نسخة BAD_REQUEST", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const evidenceId = await evidenceOf(id);
    await expect(
      record(id, { evidenceIds: [evidenceId], scope: "household" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("نطاق الحكم"),
    });
    await expect(record(id, { evidenceIds: [evidenceId], scopeRefId: 7 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مرجع"),
    });
    await expect(
      record(id, { judgmentKey: "debt.age", evidenceIds: [evidenceId] })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("بهذا المفتاح"),
    });
    expect(await judgmentsOf(id)).toEqual([]);
    const noVersion = await insertApplication(null);
    await expect(
      record(noVersion, { evidenceIds: [await evidenceOf(noVersion)] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // نسخة v1 (البذرة) لا تعرّف أحكامًا بشرية.
    const v1 = await insertApplication(seed.policyVersionId);
    await expect(record(v1, { evidenceIds: [await evidenceOf(v1)] })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await t.db.select().from(humanJudgments)).toEqual([]);
  });

  it("حكم بلا دليل حين يشترطه الشرط: judgment_evidence_required ولا صف، والمبرر دون 20 حرفًا مرفوض قبل القاعدة", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const error = await record(id).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: "BAD_REQUEST" });
    expect(stopsOf(error)).toEqual(["judgment_evidence_required"]);
    await expect(
      record(id, { evidenceIds: [await evidenceOf(id)], rationale: "قصير" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await judgmentsOf(id)).toEqual([]);
  });

  it("الدليل المرتبط بالحكم مستلم أو موثق: «مطلوب» لم يصل (كطلب الدليل الذي تنشئه T12) أو «مرفوض» أو «متعارض» لا يسند حكمًا، judgment_evidence_required ولا صف", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const [requested, rejected, conflicting, verified] = [
      await evidenceOf(id, "requested"),
      await evidenceOf(id, "rejected"),
      await evidenceOf(id, "conflicting"),
      await evidenceOf(id),
    ];
    for (const evidenceIds of [
      [requested],
      [rejected],
      [conflicting],
      [requested, rejected],
      [verified, rejected],
      [verified, requested],
    ]) {
      const error = await record(id, { evidenceIds }).catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: "BAD_REQUEST" });
      expect(stopsOf(error)).toEqual(["judgment_evidence_required"]);
      expect((error as Error).message).not.toMatch(/[A-Za-z]{4,}/);
    }
    // والحكم بلا شرط دليل (الضابط) لا يُربط بدليل لم يصل كذلك، فلا يُعد دليلًا كافيًا في المحرك.
    await expect(
      record(id, { judgmentKey: "luxury", scope: "household", evidenceIds: [requested] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await judgmentsOf(id)).toEqual([]);
    expect((await appRow(id)).dataRevision).toBe(0);
    // المستلم يكفي (التوثيق يحجبه caseworkBlockers حتى يُراجع)، والموثق كذلك.
    await record(id, { evidenceIds: [await evidenceOf(id, "received")] });
    await record(id, { judgmentKey: "luxury", scope: "household", evidenceIds: [verified] });
    expect(await judgmentsOf(id)).toHaveLength(2);
  });

  it("دليل يسند حكمًا ساريًا لا يُرفض قبل تصحيح الحكم (judgment_evidence_required ولا تغيير)، فلا يبقى الحكم «بدليل كافٍ» بدليل مرفوض؛ والمتعارض والمستلم يحجبان، وبعد التصحيح يُرفض", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const received = await evidenceOf(id, "received");
    const first = await record(id, { evidenceIds: [received] });
    const review = (
      evidenceId: number,
      state: "received" | "verified" | "rejected" | "conflicting"
    ) =>
      researcher.reviewEvidence({
        evidenceId,
        state,
        reviewerNote: "مراجعة الدليل المرتبط بالحكم",
        idempotencyKey: key(),
      });
    const stateOf = async (evidenceId: number) =>
      (
        await t.db
          .select({ state: applicationEvidence.state })
          .from(applicationEvidence)
          .where(eq(applicationEvidence.id, evidenceId))
      )[0].state;
    const conditionOf = async () =>
      (
        (
          await t.db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.applicationId, id))
            .orderBy(desc(applicationEvaluations.id))
            .limit(1)
        )[0].outputs as { conditions: Array<{ id: string; evidence: string; judgmentId?: number }> }
      ).conditions.find(item => item.id === "debt.unscheduled");
    const revision = (await appRow(id)).dataRevision;
    const error = await review(received, "rejected").catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: "BAD_REQUEST" });
    expect(stopsOf(error)).toEqual(["judgment_evidence_required"]);
    expect((error as Error).message).toContain("صحّح الحكم");
    expect((error as Error).message).not.toMatch(/[A-Za-z]{4,}/);
    expect(await stateOf(received)).toBe("received");
    expect((await appRow(id)).dataRevision).toBe(revision);
    // المتعارض مسموح (يُثبت التعارض)، ويحجب T12: لا يُقرأ الحكم مكتملًا بدليل متعارض.
    await review(received, "conflicting");
    expect(
      (
        await researcher.applyPolicyFacts({
          applicationId: id,
          note: "القراءة مع دليل متعارض",
          idempotencyKey: key(),
        })
      ).axes.verification
    ).toBe("conflicting");
    // ومن المتعارض إلى المرفوض ممنوع كذلك ما دام الحكم ساريًا.
    await expect(review(received, "rejected")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await stateOf(received)).toBe("conflicting");
    // التصحيح: حكم جديد ينسخ الأول بدليل آخر موثق، ثم يُرفض الدليل القديم، والمحرك يقرأ الحكم الجديد بدليله.
    const second = await record(id, {
      supersedesJudgmentId: first.judgmentId,
      evidenceIds: [await evidenceOf(id, "verified")],
    });
    await review(received, "rejected");
    expect(await stateOf(received)).toBe("rejected");
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة بعد تصحيح الحكم",
      idempotencyKey: key(),
    });
    expect(await conditionOf()).toMatchObject({
      evidence: "sufficient",
      judgmentId: second.judgmentId,
    });
  });

  it("الدليل الوحيد للحكم تبيّن عيبه ولا بديل: يُصحَّح الحكم «غير معروف» بلا دليل ثم يُرفض الدليل، فيخرج الطلب من الحجب دون توثيق دليل معيب، والشرط unknown لا متحقق", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    const only = await evidenceOf(id, "received");
    const first = await record(id, { evidenceIds: [only] });
    const review = (
      evidenceId: number,
      state: "received" | "verified" | "rejected" | "conflicting"
    ) =>
      researcher.reviewEvidence({
        evidenceId,
        state,
        reviewerNote: "الدليل الوحيد للحكم تبيّن أنه غير صالح",
        idempotencyKey: key(),
      });
    const apply = () =>
      researcher.applyPolicyFacts({
        applicationId: id,
        note: "القراءة بعد تبين عيب الدليل",
        idempotencyKey: key(),
      });
    const conditionOf = async () =>
      (
        (
          await t.db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.applicationId, id))
            .orderBy(desc(applicationEvaluations.id))
            .limit(1)
        )[0].outputs as {
          conditions: Array<{
            id: string;
            truth: string;
            evidence: string;
            effect: string;
            judgmentId?: number;
          }>;
        }
      ).conditions.find(item => item.id === "debt.unscheduled");
    // تبيّن عيب الدليل: «متعارض» يحجب، والرفض ممنوع ما دام الحكم ساريًا.
    await review(only, "conflicting");
    expect((await apply()).axes.verification).toBe("conflicting");
    await expect(review(only, "rejected")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // المخرج الصادق: حكم مصحح «غير معروف» بلا دليل (لا يدّعي تحققًا ولا عدمه)، لا توثيق الدليل المعيب ولا دليل وهمي.
    const corrected = await record(id, {
      supersedesJudgmentId: first.judgmentId,
      result: "unknown",
      evidenceIds: [],
      rationale: "الدليل الوحيد (كشف الدائن) تبيّن أنه غير صالح ولا بديل متاح الآن.",
    });
    const rows = await judgmentsOf(id);
    expect(rows.at(-1)).toMatchObject({
      id: corrected.judgmentId,
      result: "unknown",
      evidenceIds: [],
      supersedesJudgmentId: first.judgmentId,
    });
    await review(only, "rejected");
    const after = await apply();
    expect(after.axes.verification).not.toBe("conflicting");
    // لا دليل يحجب بعد الآن (blockerCount 0، ولا data_conflict): الباقي ما تقوله النسخة لغير المعروف (whenUnknown = request_evidence: دليل
    // ناقص missing_data بمساره المعتاد، الاستكمال ثم المهلة)، لا حجب بلا مخرج.
    expect(after.blockerCount).toBe(0);
    expect(after.axes.verification).toBe("in_progress");
    expect((await appRow(id)).stopReasonCode).toBe("missing_data");
    const evidenceStates = (
      await t.db
        .select({ state: applicationEvidence.state })
        .from(applicationEvidence)
        .where(eq(applicationEvidence.applicationId, id))
    ).map(item => item.state);
    expect(evidenceStates).toEqual(["rejected"]);
    // المحرك يقرأ الحكم المصحح: غير معروف بدليل غير كافٍ وأثره whenUnknown، لا «متحقق» ولا none.
    expect(await conditionOf()).toMatchObject({
      truth: "unknown",
      evidence: "insufficient",
      effect: "request_evidence",
      judgmentId: corrected.judgmentId,
    });
    // ونسخة غير المعروف فيها إحالة (whenUnknown = refer): يكتمل التحقق ويُحال للدراسة واللجنة بلا أي دليل موثق.
    const referRule = {
      ...JUDGMENT_RULE,
      conditions: [
        {
          ...judgmentCondition(
            "debt.unscheduled",
            "application",
            true,
            "tpl.debts.cond.4:debt.unscheduled"
          ),
          whenUnknown: "refer",
        },
      ],
    };
    const referred = await insertApplication(await insertVersion(referRule));
    const referredEvidence = await evidenceOf(referred, "received");
    const referredFirst = await record(referred, { evidenceIds: [referredEvidence] });
    await record(referred, {
      supersedesJudgmentId: referredFirst.judgmentId,
      result: "unknown",
      evidenceIds: [],
      rationale: "الدليل الوحيد (كشف الدائن) تبيّن أنه غير صالح ولا بديل متاح الآن.",
    });
    await researcher.reviewEvidence({
      evidenceId: referredEvidence,
      state: "rejected",
      reviewerNote: "الدليل الوحيد للحكم تبيّن أنه غير صالح",
      idempotencyKey: key(),
    });
    const referredAfter = await researcher.applyPolicyFacts({
      applicationId: referred,
      note: "القراءة بعد تبين عيب الدليل",
      idempotencyKey: key(),
    });
    expect(referredAfter.axes.verification).toBe("complete");
    expect(referredAfter.blockerCount).toBe(0);
    // ونتيجة غير «غير معروف» تبقى تشترط الدليل (لا «متحقق» ولا «غير متحقق» بلا دليل).
    for (const result of ["satisfied", "not_satisfied", "partial"]) {
      const error = await record(id, {
        supersedesJudgmentId: corrected.judgmentId,
        result,
        evidenceIds: [],
      }).catch((failure: unknown) => failure);
      expect(stopsOf(error), result).toEqual(["judgment_evidence_required"]);
    }
  });

  it("IDOR: دليل من طلب آخر، وsupersedesJudgmentId من طلب آخر، وescalationTaskId من طلب آخر أو ليست تصعيدًا: FORBIDDEN ولا صف", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    const other = await insertApplication(versionId, {
      applicantUserId: seed.users.otherApplicant,
    });
    const ownEvidence = await evidenceOf(id);
    const foreignEvidence = await evidenceOf(other);
    await expect(record(id, { evidenceIds: [ownEvidence, foreignEvidence] })).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    await expect(record(id, { evidenceIds: [ownEvidence, 9_999_999] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const foreignJudgment = (await record(other, { evidenceIds: [foreignEvidence] })).judgmentId;
    await expect(
      record(id, { evidenceIds: [ownEvidence], supersedesJudgmentId: foreignJudgment })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      record(id, { evidenceIds: [ownEvidence], supersedesJudgmentId: 9_999_999 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const foreignEscalation = (
      await researcher.escalateJudgment({
        applicationId: other,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).taskId;
    await expect(
      record(id, { evidenceIds: [ownEvidence], escalationTaskId: foreignEscalation })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const ordinaryTask = (
      await researcher.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "متابعة",
        instructions: "متابعة عادية للحالة.",
      })
    ).id;
    await expect(
      record(id, { evidenceIds: [ownEvidence], escalationTaskId: ordinaryTask })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await judgmentsOf(id)).toEqual([]);
    // تصعيد الطلب نفسه يُربط بالحكم.
    const ownEscalation = (
      await researcher.escalateJudgment({
        applicationId: id,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).taskId;
    const linked = await record(id, {
      evidenceIds: [ownEvidence],
      escalationTaskId: ownEscalation,
    });
    expect(
      (await judgmentsOf(id)).find(row => row.id === linked.judgmentId)?.escalationTaskId
    ).toBe(ownEscalation);
  });

  it("تصحيح الحكم ينسخ السابق ولا يعدّله: القديم كما هو، والجديد supersedesJudgmentId، والمحرك يقرأ الجديد؛ ونسخ المنسوخ أو مفتاح آخر BAD_REQUEST", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    const evidenceId = await evidenceOf(id);
    const first = await record(id, { evidenceIds: [evidenceId], result: "unknown" });
    const [original] = await judgmentsOf(id);
    const correction = await record(id, {
      evidenceIds: [evidenceId],
      result: "not_satisfied",
      supersedesJudgmentId: first.judgmentId,
    });
    const rows = await judgmentsOf(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(original);
    expect(rows[1]).toMatchObject({
      id: correction.judgmentId,
      supersedesJudgmentId: first.judgmentId,
      result: "not_satisfied",
    });
    const context = await t.db.transaction(tx =>
      loadConditionContext(tx, { id }, { policyVersionId: versionId, evaluationDate: new Date() })
    );
    expect(context.judgments).toEqual([
      {
        id: correction.judgmentId,
        judgmentKey: "debt.unscheduled",
        scope: "application",
        scopeRefId: null,
        result: "not_satisfied",
        evidenceCount: 1,
      },
    ]);
    await expect(
      record(id, { evidenceIds: [evidenceId], supersedesJudgmentId: first.judgmentId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const luxury = await record(id, { judgmentKey: "luxury", scope: "household" });
    await expect(
      record(id, { evidenceIds: [evidenceId], supersedesJudgmentId: luxury.judgmentId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await judgmentsOf(id)).toHaveLength(3);
  });

  it("القاعدتان 1 و7: مدخل الطلب بالنيابة FORBIDDEN، وعضو غير متنحٍّ في جولة مفتوحة FORBIDDEN، والتصعيد كذلك", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const party = await insertApplication(versionId, { submittedByUserId: seed.users.researcher2 });
    await expect(
      record(party, { evidenceIds: [await evidenceOf(party)] }, researcher2)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      researcher2.escalateJudgment({
        applicationId: party,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const id = await insertApplication(versionId);
    const evaluation = await insertEvaluation(t.db as never, {
      applicationId: id,
      policyVersionId: versionId,
      ruleSchema: JUDGMENT_RULE,
      evaluation: { factors: [], totalScore: 0, outcome: "needs_review", explanation: "تقييم" },
      dataSnapshot: {},
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: 0,
      evaluatedAt: new Date(),
      changeKind: "initial",
    });
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const packageId = Number(
      (
        await t.db.insert(deliberationPackages).values({
          applicationId: id,
          policyVersionId: versionId,
          evaluationId: evaluation.id,
          dataRevision: 0,
          factsSnapshot: [],
          evidenceSummary: [],
          documentSummary: [],
          recommendationText: "توصية الباحث بعرض الحالة على اللجنة.",
          recommendedByUserId: seed.users.researcher,
          contentHash: "0".repeat(64),
          createdAt: now,
        })
      )[0].insertId
    );
    await t.db.insert(deliberationRounds).values({
      applicationId: id,
      roundNumber: 1,
      committeeId: await fx.mainCommitteeId(),
      packageId,
      status: "open",
      openKey: String(id),
      votePolicySnapshot: DEFAULT_VOTE_POLICY,
      memberSnapshot: [
        { userId: seed.users.committee_chair, memberRole: "chair" },
        { userId: seed.users.researcher2, memberRole: "member" },
      ],
      councilSize: 2,
      openedByUserId: seed.users.committee_chair,
      openedAt: now,
    });
    const error = await record(id, { evidenceIds: [await evidenceOf(id)] }, researcher2).catch(
      (failure: unknown) => failure
    );
    expect(error).toMatchObject({ code: "FORBIDDEN" });
    expect(stopsOf(error)).toContain("recused");
    await expect(
      researcher2.escalateJudgment({
        applicationId: id,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await t.db.select().from(humanJudgments)).toEqual([]);
  });

  it("مسجل الحكم «دارس»: ممنوع من القرار (القاعدة 2) والتصويت (7) ومراجعة الاعتراض (8)", async () => {
    const id = await insertApplication(await insertVersion(JUDGMENT_RULE));
    await record(id, { evidenceIds: [await evidenceOf(id)] }, researcher2);
    const app = await appRow(id);
    const caseworkActors = await t.db.transaction(tx => loadCaseworkActors(tx, app));
    expect(caseworkActors).toContain(seed.users.researcher2);
    const parties = {
      applicantUserId: app.applicantUserId,
      submittedByUserId: app.submittedByUserId,
    };
    expect(decisionByResearcherError(seed.users.researcher2, caseworkActors)).not.toBeNull();
    expect(
      voterRecusalError(seed.users.researcher2, {
        parties,
        caseworkActors,
        policy: { autoRecuseCaseworkers: true },
      })
    ).not.toBeNull();
    expect(
      appealReviewerError(seed.users.researcher2, {
        decidedByUserId: seed.users.committee_chair,
        parties,
        caseworkActors,
        roundVoterIds: [],
      })
    ).not.toBeNull();
    // ومن لم يسجل حكمًا ولم يدرس الطلب لا يُمنع بها.
    expect(decisionByResearcherError(seed.users.committee_chair, caseworkActors)).toBeNull();
  });

  it("حكم على نسخة سابقة لا يُقرأ بعد تغيير النسخة (version_reselected)، ويُسجَّل الحكم الجديد على النسخة الجديدة", async () => {
    const oldVersion = await insertVersion(JUDGMENT_RULE);
    const newVersion = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(oldVersion);
    const evidenceId = await evidenceOf(id);
    const old = await record(id, { evidenceIds: [evidenceId] });
    await t.db
      .update(supportApplications)
      .set({ selectedPolicyVersionId: newVersion })
      .where(eq(supportApplications.id, id));
    expect(
      (
        await t.db.transaction(tx =>
          loadConditionContext(
            tx,
            { id },
            { policyVersionId: newVersion, evaluationDate: new Date() }
          )
        )
      ).judgments
    ).toEqual([]);
    // تصحيح حكم النسخة السابقة لا يُقبل: يُسجَّل حكم جديد على النسخة الجديدة.
    await expect(
      record(id, { evidenceIds: [evidenceId], supersedesJudgmentId: old.judgmentId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const fresh = await record(id, { evidenceIds: [evidenceId], result: "not_satisfied" });
    expect((await judgmentsOf(id)).find(row => row.id === fresh.judgmentId)?.policyVersionId).toBe(
      newVersion
    );
    expect(
      (
        await t.db.transaction(tx =>
          loadConditionContext(
            tx,
            { id },
            { policyVersionId: newVersion, evaluationDate: new Date() }
          )
        )
      ).judgments!.map(item => item.id)
    ).toEqual([fresh.judgmentId]);
  });

  // ── التصعيد ──

  it("escalateJudgment: مهمة escalation بمفتاح الأثر، ملزمة حاجبة غير مسندة، وإشعار judgment_escalated لمسؤولي السياسة بلا مرجع طلب، والمفتاح نفسه لا يكرر", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    const idempotencyKey = key();
    const first = await researcher.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey,
    });
    const again = await researcher.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey,
    });
    expect(again).toEqual(first);
    const tasks = await t.db
      .select()
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, id));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: first.taskId,
      taskType: "escalation",
      effectKey: effectTaskKeys.escalation("debt.unscheduled", idempotencyKey),
      title: "شرط debt.unscheduled",
      instructions: QUESTION,
      assignedToUserId: null,
      createdByUserId: seed.users.researcher,
      strength: "mandatory",
      blocksDecision: 1,
      status: "open",
    });
    expect(
      (
        await t.db
          .select()
          .from(applicationEvents)
          .where(
            and(
              eq(applicationEvents.applicationId, id),
              eq(applicationEvents.eventType, "case_task_created")
            )
          )
      ).map(event => event.actorUserId)
    ).toEqual([seed.users.researcher]);
    const notes = await t.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.kind, "judgment_escalated"));
    expect(notes.map(note => note.recipientUserId)).toEqual([seed.users.policy_officer]);
    expect(notes[0]).toMatchObject({
      applicationId: null,
      audience: "staff",
      dedupeKey: `esc:${first.taskId}:q:${seed.users.policy_officer}`,
      actionPath: "/admin/escalations",
    });
    // تصعيد ثانٍ بمفتاح آخر مهمة أخرى (بعد الجواب أو قبله).
    const second = await researcher.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey: key(),
    });
    expect(second.taskId).not.toBe(first.taskId);
    // مفتاح غير معرّف في النسخة، وسؤال قصير: BAD_REQUEST.
    await expect(
      researcher.escalateJudgment({
        applicationId: id,
        judgmentKey: "unknown.key",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      researcher.escalateJudgment({
        applicationId: id,
        judgmentKey: "debt.unscheduled",
        questionAr: "قصير",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // IDOR: الطلب غير الموجود NOT_FOUND.
    await expect(
      researcher.escalateJudgment({
        applicationId: 9_999_999,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("escalations لمسؤول السياسة: بلا بيانات المتقدم ولا مرجع الطلب ولا هوية الباحث (مفاتيح الإرجاع بالضبط)، وتبويبا المفتوح والمجاب، والصفحات بالمؤشر", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    await t.db.insert(policySources).values({
      policyVersionId: versionId,
      sourceKey: "tpl.debts.cond.4:debt.unscheduled",
      title: "شرط الديون",
      originalText: "نص المصدر.",
      institutionalInterpretation: "تفسير معتمد.",
      executionMode: "human_judgment",
    });
    const id = await insertApplication(versionId);
    const { taskId } = await researcher.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey: key(),
    });
    const page = await officer.escalations({});
    expect(page.items).toHaveLength(1);
    // اسم المصدر من policy_sources للنسخة، ورقم النسخة، لتعرضهما الصفحة بدل المفتاح الداخلي ومعرّف قاعدة البيانات.
    expect(Object.keys(page.items[0]).sort()).toEqual([
      "answerAr",
      "answeredAt",
      "conditionLabel",
      "createdAt",
      "guidanceSourceKey",
      "guidanceSourceTitle",
      "judgmentKey",
      "policyVersionId",
      "questionAr",
      "sourceKey",
      "sourceTitle",
      "status",
      "supportTypeName",
      "taskId",
      "versionNumber",
    ]);
    expect(page.items[0]).toMatchObject({
      taskId,
      judgmentKey: "debt.unscheduled",
      conditionLabel: "شرط debt.unscheduled",
      sourceKey: "tpl.debts.cond.4:debt.unscheduled",
      guidanceSourceKey: "tpl.debts.cond.4:debt.unscheduled",
      sourceTitle: "شرط الديون",
      guidanceSourceTitle: "شرط الديون",
      questionAr: QUESTION,
      policyVersionId: versionId,
      status: "open",
      answerAr: null,
      answeredAt: null,
    });
    expect(page.items[0].versionNumber).toEqual(expect.any(Number));
    const app = await appRow(id);
    const text = JSON.stringify(page);
    for (const secret of [
      "متقدم سري الاسم",
      app.referenceCode,
      `"applicationId"`,
      `"${seed.users.researcher}"`,
    ])
      expect(text).not.toContain(secret);
    expect(page.nextCursor).toBeNull();
    expect((await officer.escalations({ status: "answered" })).items).toEqual([]);
    await officer.answerEscalation({ taskId, answerAr: ANSWER, idempotencyKey: key() });
    expect((await officer.escalations({ status: "open" })).items).toEqual([]);
    expect((await officer.escalations({ status: "answered" })).items[0]).toMatchObject({
      taskId,
      status: "answered",
      answerAr: ANSWER,
      answeredAt: expect.any(Date),
    });
    // المؤشر: صفحات بلا تكرار.
    for (let index = 0; index < 3; index += 1)
      await researcher.escalateJudgment({
        applicationId: id,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      });
    const all = await officer.escalations({});
    expect(all.items.map(item => item.taskId)).toEqual(
      [...all.items.map(item => item.taskId)].sort((a, b) => b - a)
    );
    expect(all.items).toHaveLength(4);
    // الباحث لا يقرؤها (البوابة)، ومسؤول السياسة لا يقرأ ملف الطلب.
    await expect(researcher.escalations({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(officer.overview({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("answerEscalation: يغلق المهمة بالجواب مرة واحدة ويشعر رافعها، ورافعها ممنوع من الجواب، وطرف الطلب ممنوع، ولا IDOR بمهمة غير تصعيد", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    // رافع التصعيد يحمل دوري الباحث ومسؤول السياسة: لا يجيب نفسه.
    const dual = caller(seed.users.researcher, ["researcher", "policy_officer"]);
    const { taskId } = await dual.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey: key(),
    });
    await expect(
      dual.answerEscalation({ taskId, answerAr: ANSWER, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // مسؤول سياسة هو مدخل الطلب بالنيابة: طرف.
    const partyApp = await insertApplication(versionId, {
      submittedByUserId: seed.users.policy_officer,
    });
    const partyTask = (
      await researcher.escalateJudgment({
        applicationId: partyApp,
        judgmentKey: "debt.unscheduled",
        questionAr: QUESTION,
        idempotencyKey: key(),
      })
    ).taskId;
    await expect(
      officer.answerEscalation({ taskId: partyTask, answerAr: ANSWER, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // IDOR: مهمة عادية أو غير موجودة.
    const ordinary = (
      await researcher.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "متابعة",
        instructions: "متابعة عادية للحالة.",
      })
    ).id;
    await expect(
      officer.answerEscalation({ taskId: ordinary, answerAr: ANSWER, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      officer.answerEscalation({ taskId: 9_999_999, answerAr: ANSWER, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      officer.answerEscalation({ taskId, answerAr: "قصير", idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const before = await appRow(id);
    const answerKey = key();
    expect(
      await officer.answerEscalation({ taskId, answerAr: ANSWER, idempotencyKey: answerKey })
    ).toEqual({ ok: true });
    expect(
      await officer.answerEscalation({ taskId, answerAr: ANSWER, idempotencyKey: answerKey })
    ).toEqual({ ok: true });
    const [task] = await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, taskId));
    expect(task).toMatchObject({
      status: "completed",
      outcome: "done",
      resultNote: ANSWER,
      completedByUserId: seed.users.policy_officer,
      blocksDecision: 1,
    });
    expect(task.completedAt).toBeInstanceOf(Date);
    // جواب ثانٍ بمفتاح آخر: أُجيب من قبل.
    await expect(
      officer.answerEscalation({ taskId, answerAr: `${ANSWER} مكرر.`, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const events = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "escalation_answered")
        )
      );
    expect(events.map(event => [event.actorUserId, event.visibility])).toEqual([
      [seed.users.policy_officer, "staff"],
    ]);
    // الجواب تفسير لا تغيير بيانات: dataRevision كما هو، والمجيب ليس «دارسًا».
    expect((await appRow(id)).dataRevision).toBe(before.dataRevision);
    expect(await t.db.transaction(tx => loadCaseworkActors(tx, before))).not.toContain(
      seed.users.policy_officer
    );
    const notes = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.kind, "escalation_answered"),
          eq(userNotifications.applicationId, id)
        )
      );
    expect(notes.map(note => [note.recipientUserId, note.dedupeKey])).toEqual([
      [seed.users.researcher, `esc:${taskId}:a:${seed.users.researcher}`],
    ]);
    // updateTask ما زال يرفضها.
    await expect(
      researcher.updateTask({ taskId, status: "open", idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // ── overview ──

  it("overview يعيد judgments (السارية والمنسوخة) وconditions لآخر تقييم وescalations وguidance بالتفسير المعتمد للنطاقين casework وall، ولا شيء منها لنطاق اللجنة", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    await t.db.insert(policySources).values([
      {
        policyVersionId: versionId,
        sourceKey: "tpl.debts.cond.4:debt.unscheduled",
        title: "شرط الديون",
        originalText: "ألا تكون للدين جدولة قائمة مع الدائن.",
        institutionalInterpretation: "يثبت ذلك خطاب مكتوب من الدائن.",
        executionMode: "human_judgment",
      },
      {
        policyVersionId: versionId,
        sourceKey: "tpl.test.9999:other",
        title: "مصدر آخر",
        originalText: "نص.",
        institutionalInterpretation: "لا يخص الأحكام.",
        executionMode: "human_judgment",
      },
    ]);
    const id = await insertApplication(versionId);
    const evidenceId = await evidenceOf(id);
    const first = await record(id, { evidenceIds: [evidenceId], result: "unknown" });
    const second = await record(id, {
      evidenceIds: [evidenceId],
      supersedesJudgmentId: first.judgmentId,
    });
    const { taskId } = await researcher.escalateJudgment({
      applicationId: id,
      judgmentKey: "debt.unscheduled",
      questionAr: QUESTION,
      idempotencyKey: key(),
    });
    const outcome = {
      id: "debt.unscheduled",
      label: "شرط debt.unscheduled",
      sourceKey: "tpl.debts.cond.4:debt.unscheduled",
      subject: "application",
      evaluationKind: "human_judgment",
      judgment: {
        judgmentKey: "debt.unscheduled",
        requiresEvidence: true,
        guidanceSourceKey: "tpl.debts.cond.4:debt.unscheduled",
      },
      strength: "mandatory",
      applicability: "applicable",
      truth: "true",
      evidence: "sufficient",
      effect: "none",
      judgmentId: second.judgmentId,
      explanationAr: "متحقق بحكم بشري.",
    };
    const summary = {
      controls: [],
      groups: [],
      patternResult: "needs_review",
      yesCount: 1,
      noCount: 0,
      unknownCount: 0,
    };
    const app = await appRow(id);
    const evaluation = await insertEvaluation(t.db as never, {
      applicationId: id,
      policyVersionId: versionId,
      ruleSchema: JUDGMENT_RULE,
      evaluation: { factors: [], totalScore: 0, outcome: "needs_review", explanation: "تقييم" },
      dataSnapshot: {},
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: app.dataRevision,
      evaluatedAt: new Date(),
      changeKind: "initial",
      outputs: {
        schemaVersion: 2,
        conditions: [outcome],
        conditionsSummary: summary,
        decisionRequired: [],
      } as never,
    });
    for (const view of [
      await researcher.overview({ applicationId: id }),
      await caller(seed.users.auditor, ["auditor"]).overview({ applicationId: id }),
    ]) {
      expect(view.scope === "casework" || view.scope === "all").toBe(true);
      if (view.scope === "committee") throw new Error("unexpected committee scope");
      expect(view.judgments.map(item => [item.id, item.superseded, item.current])).toEqual([
        [first.judgmentId, true, false],
        [second.judgmentId, false, true],
      ]);
      expect(view.conditions).toEqual({
        evaluationId: evaluation.id,
        outcomes: [outcome],
        summary,
      });
      expect(view.escalations).toEqual([
        expect.objectContaining({
          taskId,
          judgmentKey: "debt.unscheduled",
          questionAr: QUESTION,
          status: "open",
          answerAr: null,
        }),
      ]);
      expect(view.guidance).toEqual([
        {
          sourceKey: "tpl.debts.cond.4:debt.unscheduled",
          title: "شرط الديون",
          clauseReference: null,
          originalText: "ألا تكون للدين جدولة قائمة مع الدائن.",
          institutionalInterpretation: "يثبت ذلك خطاب مكتوب من الدائن.",
        },
      ]);
    }
    // نطاق اللجنة: لا أحكام ولا شروط ولا تصعيد ولا تفسير.
    await t.db
      .update(supportApplications)
      .set({ deliberationStatus: "in_preparation" })
      .where(eq(supportApplications.id, id));
    const committee = await caller(seed.users.committee_member, ["committee_member"]).overview({
      applicationId: id,
    });
    expect(committee.scope).toBe("committee");
    for (const forbidden of ["judgments", "conditions", "escalations", "guidance"])
      expect(forbidden in committee).toBe(false);
    expect(JSON.stringify(committee)).not.toContain(RATIONALE);
    expect(JSON.stringify(committee)).not.toContain(QUESTION);
    // طلب بلا نسخة: guidance فارغ.
    const bare = await researcher.overview({ applicationId: await insertApplication(null) });
    if (bare.scope === "committee") throw new Error("unexpected committee scope");
    expect(bare).toMatchObject({
      judgments: [],
      escalations: [],
      guidance: [],
      conditions: { evaluationId: null, outcomes: [], summary: null },
    });
  });

  // اسم مجموعة البدائل يُقرأ من إصدار السياسة ويُضاف إلى نتيجة المجموعة في القراءة وحدها؛ المجموعة بلا اسم تبقى كما حُفظت.
  it("overview يضيف اسم مجموعة البدائل من إصدار السياسة إلى نتائج المجموعات دون تغيير التقييم المحفوظ", async () => {
    const rule = {
      ...JUDGMENT_RULE,
      groups: [
        {
          id: "debts.alternatives",
          label: "بدائل إثبات الدين",
          mode: "any",
          members: ["debt.unscheduled"],
          emptyPolicy: "requires_study",
        },
        {
          id: "debts.unnamed",
          mode: "all",
          members: ["debt.unscheduled"],
          emptyPolicy: "requires_study",
        },
      ],
    };
    const versionId = await insertVersion(rule);
    const id = await insertApplication(versionId);
    const named = {
      id: "debts.alternatives",
      mode: "any",
      result: "true",
      applicableMembers: ["debt.unscheduled"],
      emptyPolicyApplied: null,
      explanationAr: "المجموعة متحققة.",
    };
    const unnamed = {
      id: "debts.unnamed",
      mode: "all",
      result: "true",
      applicableMembers: ["debt.unscheduled"],
      emptyPolicyApplied: null,
      explanationAr: "المجموعة متحققة.",
    };
    const summary = {
      controls: [],
      groups: [named, unnamed],
      patternResult: "needs_review",
      yesCount: 1,
      noCount: 0,
      unknownCount: 0,
    };
    const app = await appRow(id);
    await insertEvaluation(t.db as never, {
      applicationId: id,
      policyVersionId: versionId,
      ruleSchema: rule,
      evaluation: { factors: [], totalScore: 0, outcome: "needs_review", explanation: "تقييم" },
      dataSnapshot: {},
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: app.dataRevision,
      evaluatedAt: new Date(),
      changeKind: "initial",
      outputs: {
        schemaVersion: 2,
        conditions: [],
        conditionsSummary: summary,
        decisionRequired: [],
      } as never,
    });
    const view = await researcher.overview({ applicationId: id });
    if (view.scope === "committee") throw new Error("unexpected committee scope");
    expect(view.conditions.summary?.groups).toEqual([
      { ...named, label: "بدائل إثبات الدين" },
      unnamed,
    ]);
  });

  it("في دراسة الحالة: ما كتبه إنسان (مبرر الحكم، وعنوان المهمة وتعليماتها ونتيجتها، وعنوان الدليل ونوعه وملاحظة مراجعته ومرجعه، واسم المرفق، ومصدر محاولة التحقق وملاحظتها) يصل الموظف كما كُتب ولو بحروف لاتينية؛ ورمز النظام وحده يُترجم أو يُخفى", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    const latin = {
      rationale:
        "كشف المحفظة الرقمية يثبت عدم السداد منذ 2024، ورقم العقد LN-2291 مطابق لكشف الدائن.",
      title: "مطابقة كشف المحفظة الرقمية",
      instructions: "اطلب كشف المحفظة الرقمية لآخر 12 شهرًا وقارنه بعقد LN-2291.",
      resultNote: "تطابق الكشف مع عقد LN-2291.",
      evidenceTitle: "كشف المحفظة الرقمية",
      evidenceType: "كشف محفظة رقمية",
      reviewerNote: "الكشف صادر من المحفظة الرقمية بختم رسمي.",
      externalReference: "LN-2291",
      filename: "statement-wallet.pdf",
      sourceLabel: "منصة حكومية",
      note: "تأكد الدخل من جهة التأمينات.",
    };
    const evidenceId = Number(
      (
        await t.db.insert(applicationEvidence).values({
          applicationId: id,
          evidenceType: latin.evidenceType,
          title: latin.evidenceTitle,
          externalReference: latin.externalReference,
          reviewerNote: latin.reviewerNote,
          state: "verified",
        })
      )[0].insertId
    );
    // دليل أنشأه النظام: نوعه ومرجعه رمزان داخليان (policy_effect ومفتاح الأثر)، فيُترجم النوع ويُخفى المرجع.
    await t.db.insert(applicationEvidence).values({
      applicationId: id,
      evidenceType: "policy_effect",
      title: "دليل مطلوب للتحقق من: الدخل",
      externalReference: "rule_effect:1:income:evidence_request",
      state: "requested",
    });
    await record(id, { evidenceIds: [evidenceId], rationale: latin.rationale });
    await t.db.insert(caseStudyTasks).values({
      applicationId: id,
      taskType: "follow_up",
      title: latin.title,
      instructions: latin.instructions,
      priority: "normal",
      status: "completed",
      resultNote: latin.resultNote,
      createdByUserId: seed.users.researcher,
      blocksDecision: 0,
    });
    await t.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "bank_statement",
      originalFilename: latin.filename,
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
    });
    await t.db.insert(verificationAttempts).values({
      applicationId: id,
      sourceKind: "official_source",
      sourceLabel: latin.sourceLabel,
      outcome: "confirmed",
      attemptedAt: new Date(),
      attemptedByUserId: seed.users.researcher,
      note: latin.note,
    });
    const view = await researcher.overview({ applicationId: id });
    if (view.scope === "committee") throw new Error("unexpected committee scope");
    expect(view.judgments.map(item => item.rationale)).toEqual([latin.rationale]);
    expect(view.tasks.find(item => item.title === latin.title)).toMatchObject({
      instructions: latin.instructions,
      resultNote: latin.resultNote,
    });
    expect(view.evidence.find(item => item.id === evidenceId)).toMatchObject({
      title: latin.evidenceTitle,
      evidenceType: latin.evidenceType,
      reviewerNote: latin.reviewerNote,
      externalReference: latin.externalReference,
    });
    const system = view.evidence.find(item => item.id !== evidenceId)!;
    expect(system.evidenceType).toBe(EVIDENCE_SYSTEM_TYPE_LABELS_AR.policy_effect);
    expect(system.externalReference).toBe("مرجع مسجل");
    expect(view.documents.map(item => item.originalFilename)).toContain(latin.filename);
    expect(view.verificationAttempts[0]).toMatchObject({
      sourceLabel: latin.sourceLabel,
      note: latin.note,
    });
    for (const fallback of [
      "مبرر حكم مسجل",
      "مهمة دراسة",
      "إجراء دراسة مسجل",
      "نتيجة دراسة مسجلة",
      "اسم مرفق مسجل",
      "ملاحظة تحقق مسجلة",
      "مصدر تحقق مسجل",
    ])
      expect(JSON.stringify(view)).not.toContain(fallback);
  });

  // ── المهام ──

  it("createTask بالقوة: غير الملزمة blocksDecision = 0 وبلا قوة 1؛ وupdateTask: not_possible بلا سبب (≥ 10) BAD_REQUEST، وبه يُكتب المخرج والسبب", async () => {
    const id = await insertApplication(seed.policyVersionId);
    const preferred = (
      await researcher.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "التفاوض مع الدائن",
        instructions: "يفضل التفاوض قبل العرض.",
        strength: "preferred",
        idempotencyKey: key(),
      })
    ).id;
    const plain = (
      await researcher.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "متابعة",
        instructions: "متابعة عادية للحالة.",
        idempotencyKey: key(),
      })
    ).id;
    const mandatory = (
      await researcher.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "تحقق ملزم",
        instructions: "تحقق ملزم قبل القرار.",
        strength: "mandatory",
        idempotencyKey: key(),
      })
    ).id;
    const rows = new Map(
      (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.applicationId, id))).map(
        row => [row.id, row]
      )
    );
    expect(
      [rows.get(preferred), rows.get(plain), rows.get(mandatory)].map(row => [
        row?.strength,
        row?.blocksDecision,
      ])
    ).toEqual([
      ["preferred", 0],
      [null, 1],
      ["mandatory", 1],
    ]);
    await expect(
      researcher.updateTask({
        taskId: preferred,
        status: "completed",
        resultNote: "تعذر التفاوض.",
        outcome: "not_possible",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      researcher.updateTask({
        taskId: preferred,
        status: "completed",
        resultNote: "تعذر التفاوض.",
        outcome: "not_possible",
        notPossibleReason: "قصير",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, preferred)))[0]
    ).toMatchObject({ status: "open", outcome: null, notPossibleReason: null });
    await researcher.updateTask({
      taskId: preferred,
      status: "completed",
      resultNote: "تعذر التفاوض.",
      outcome: "not_possible",
      notPossibleReason: "رفض الدائن أي تفاوض كتابيًا.",
      idempotencyKey: key(),
    });
    await researcher.updateTask({
      taskId: plain,
      status: "completed",
      resultNote: "تمت المتابعة.",
      outcome: "done",
      idempotencyKey: key(),
    });
    const after = new Map(
      (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.applicationId, id))).map(
        row => [row.id, row]
      )
    );
    expect(after.get(preferred)).toMatchObject({
      status: "completed",
      outcome: "not_possible",
      notPossibleReason: "رفض الدائن أي تفاوض كتابيًا.",
    });
    expect(after.get(plain)).toMatchObject({
      status: "completed",
      outcome: "done",
      notPossibleReason: null,
    });
    // المخرج لا يُكتب إلا مع الإغلاق.
    await expect(
      researcher.updateTask({
        taskId: mandatory,
        status: "in_progress",
        outcome: "done",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("المهمة غير الملزمة لا تحجب T12 ولا T13 ولا T20، والملزمة تحجبها", async () => {
    // T12
    const id = await insertApplication(seed.policyVersionId, {
      applicantData: {
        fullName: "متقدم",
        monthlyIncome: 1000,
        dependents: 4,
        age: 45,
        housingOwnership: "rent",
        healthStatus: "healthy",
      },
    });
    await researcher.createTask({
      applicationId: id,
      taskType: "follow_up",
      title: "يمكن البحث عن عرض أقل",
      instructions: "يمكن البحث عن عرض أقل.",
      strength: "permissive",
      idempotencyKey: key(),
    });
    const applied = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "اعتماد الحقائق",
      idempotencyKey: key(),
    });
    expect(applied.axes.verification).toBe("complete");
    // T13: إحالة طلب مدروس بمهمة غير ملزمة مفتوحة تنجح، وبملزمة مفتوحة تُرفض.
    const referable = async () => {
      const created = await t.db.insert(supportApplications).values({
        referenceCode: `D2B-R-${key().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
        verifiedData: { fullName: "متقدم", monthlyIncome: 1000 },
        requestStatus: "submitted",
        verificationStatus: "complete",
        eligibilityStatus: "meets",
        deliberationStatus: "not_required",
        state: "under_review",
        assignedCaseWorkerId: seed.users.researcher,
        submittedAt: new Date(),
        stateVersion: 1,
      });
      const appId = Number(created[0].insertId);
      await insertEvaluation(t.db as never, {
        applicationId: appId,
        policyVersionId: seed.policyVersionId,
        ruleSchema: {},
        evaluation: {
          factors: [],
          totalScore: 70,
          outcome: "eligible",
          explanation: "تقييم الدراسة",
        },
        dataSnapshot: { monthlyIncome: 1000 },
        isPreliminary: false,
        calculatedByUserId: seed.users.researcher,
        dataRevision: 0,
        evaluatedAt: new Date(),
        changeKind: "initial",
      });
      return appId;
    };
    const recommendation =
      "توصية الباحث: الأسرة مستوفية للمعيار بعد التحقق، وأوصي بعرضها على اللجنة.";
    const free = await referable();
    await researcher.createTask({
      applicationId: free,
      taskType: "follow_up",
      title: "يفضل التفاوض",
      instructions: "يفضل التفاوض مع الدائن.",
      strength: "preferred",
      idempotencyKey: key(),
    });
    expect(
      (
        await researcher.referToCommittee({
          applicationId: free,
          recommendationText: recommendation,
          idempotencyKey: key(),
        })
      ).axes.deliberation
    ).toBe("in_preparation");
    const blocked = await referable();
    await researcher.createTask({
      applicationId: blocked,
      taskType: "follow_up",
      title: "تحقق ملزم",
      instructions: "تحقق ملزم قبل الإحالة.",
      strength: "mandatory",
      idempotencyKey: key(),
    });
    const refusal = await researcher
      .referToCommittee({
        applicationId: blocked,
        recommendationText: recommendation,
        idempotencyKey: key(),
      })
      .catch((failure: unknown) => failure);
    expect(stopsOf(refusal)).toContain("open_mandatory_task");
    // T20: قرار بمهمة غير ملزمة مفتوحة ينجح، وبملزمة يُرفض.
    const decide = (appId: number, roundId: number) =>
      as.chair.decide({
        applicationId: appId,
        roundId,
        result: "approved",
        decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
        applicantReasonAr: APPROVAL_REASON,
        idempotencyKey: key(),
      } as Parameters<typeof as.chair.decide>[0]);
    const decidable = await fx.submitVerified();
    await researcher2.createTask({
      applicationId: decidable,
      taskType: "follow_up",
      title: "إذا أمكن السداد للدائن",
      instructions: "إذا أمكن يُصرف للدائن مباشرة.",
      strength: "if_possible",
      idempotencyKey: key(),
    });
    await decide(decidable, (await fx.closedRound(decidable)).roundId);
    expect((await appRow(decidable)).requestStatus).toBe("decided");
    const held = await fx.submitVerified();
    await researcher2.createTask({
      applicationId: held,
      taskType: "follow_up",
      title: "تحقق ملزم",
      instructions: "تحقق ملزم قبل القرار.",
      strength: "mandatory",
      idempotencyKey: key(),
    });
    await expect(decide(held, (await fx.closedRound(held)).roundId)).rejects.toBeTruthy();
    expect((await appRow(held)).requestStatus).toBe("submitted");
  });

  // ── T12 ──

  it("«ملك بالتقسيط» بلا ربط معتمد (رمز housing-mapping) يوقف T12 بـ unmapped_option والتحقق مكتمل، ورمز قرار غير قاموسي لا يمسه", async () => {
    const housing = (code: string) =>
      v2Rule({
        assessmentPattern: "score_threshold",
        scoring: { threshold: 10 },
        factors: [
          {
            id: "housing",
            label: "السكن",
            fieldId: "housingOwnership",
            kind: "select",
            stage: "applicant",
            required: true,
            bands: [
              {
                id: "rent",
                label: "إيجار",
                sourceText: "إيجار",
                equals: "rent",
                effects: [{ type: "score", points: 10 }],
              },
              {
                id: "installments",
                label: "ملك بالتقسيط",
                sourceText: "ملك بالتقسيط",
                equals: "owned_installments",
                effects: [{ type: "decision_required", code }],
              },
            ],
          },
        ],
      });
    const run = async (code: string) => {
      const versionId = await insertVersion(housing(code));
      const id = await insertApplication(versionId, {
        applicantData: { fullName: "متقدم", housingOwnership: "owned_installments" },
      });
      const first = await researcher.applyPolicyFacts({
        applicationId: id,
        note: "القراءة الأولى",
        idempotencyKey: key(),
      });
      // الإحالة مهمة متابعة ملزمة أولًا (الأدق يتقدم)، ثم بعد إغلاقها يظهر سبب الربط.
      expect(first.axes.verification).toBe("in_progress");
      for (const task of await t.db
        .select()
        .from(caseStudyTasks)
        .where(eq(caseStudyTasks.applicationId, id)))
        await researcher.updateTask({
          taskId: task.id,
          status: "completed",
          resultNote: "رُوجعت الإحالة.",
          idempotencyKey: key(),
        });
      const second = await researcher.applyPolicyFacts({
        applicationId: id,
        note: "القراءة بعد إغلاق المهام",
        idempotencyKey: key(),
      });
      return { second, row: await appRow(id) };
    };
    const unmapped = await run("housing-mapping");
    expect(unmapped.second.axes).toMatchObject({
      verification: "complete",
      eligibility: "needs_study",
    });
    expect(unmapped.second.evaluation.factors[0]).toMatchObject({ score: 0, status: "matched" });
    expect(unmapped.row.stopReasonCode).toBe("unmapped_option");
    const other = await run("nafaqa-minimum-amount");
    expect(other.second.axes.verification).toBe("complete");
    expect(other.row.stopReasonCode).toBeNull();
  });

  it("T12: توجيهات المداولة مهام بمفتاح guidance وقوتها وblocksDecision بحسبها، مرة واحدة، وغير المنطبق لا ينشئ مهمة، وغير الملزمة لا تحجب", async () => {
    const rule = v2Rule({
      guidance: [
        {
          id: "negotiate",
          label: "يفضل التفاوض مع الدائن",
          sourceKey: "tpl.debts.ctl.6:negotiate",
          strength: "preferred",
          taskType: "negotiation",
        },
        {
          id: "confirm",
          label: "تأكيد حساب الدائن",
          sourceKey: "tpl.debts.ctl.6:confirm",
          strength: "mandatory",
          taskType: null,
        },
        {
          id: "renovation",
          label: "يمكن البحث عن عروض أقل",
          sourceKey: "tpl.debts.ctl.6:lower",
          strength: "permissive",
          taskType: "lower_quote",
          appliesWhen: { op: "equals", factKey: "housingOwnership", value: "owned" },
        },
      ],
    });
    const versionId = await insertVersion(rule);
    const id = await insertApplication(versionId);
    const first = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة الأولى",
      idempotencyKey: key(),
    });
    const tasks = await t.db
      .select()
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, id))
      .orderBy(caseStudyTasks.id);
    expect(
      tasks.map(task => [
        task.effectKey,
        task.taskType,
        task.strength,
        task.blocksDecision,
        task.title,
      ])
    ).toEqual([
      [
        effectTaskKeys.guidance(versionId, "negotiate"),
        "negotiation",
        "preferred",
        0,
        "يفضل التفاوض مع الدائن",
      ],
      [
        effectTaskKeys.guidance(versionId, "confirm"),
        "follow_up",
        "mandatory",
        1,
        "تأكيد حساب الدائن",
      ],
    ]);
    expect(first.axes.verification).toBe("in_progress");
    expect((await appRow(id)).stopReasonCode).toBe("open_mandatory_task");
    const again = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة الثانية",
      idempotencyKey: key(),
    });
    expect(again.createdTasks).toBe(0);
    await researcher.updateTask({
      taskId: tasks[1].id,
      status: "completed",
      resultNote: "تأكد حساب الدائن.",
      outcome: "done",
      idempotencyKey: key(),
    });
    const third = await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة الثالثة",
      idempotencyKey: key(),
    });
    expect(third.axes.verification).toBe("complete");
    expect(
      (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, tasks[0].id)))[0].status
    ).toBe("open");
    expect(
      await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.applicationId, id))
    ).toHaveLength(2);
  });

  it("انطباق التوجيه في T12 بدلالة المحرك (evaluatePredicate): المعلومة المتعذرة غير معروفة فتُنشأ المهمة، و«نعم» منطقية تنطبق، والغائبة تنشئها، و«لا» الصريحة وحدها لا تنشئها", async () => {
    await t.db.insert(fieldDefinitions).values([
      {
        key: "incidentInsurable",
        name: "الحادث مما يغطيه التأمين",
        description: "هل الحادث مما يغطيه التأمين",
        kind: "condition",
      },
    ]);
    const versionId = await insertVersion(
      v2Rule({
        guidance: [
          {
            id: "insurer",
            label: "مخاطبة شركة التأمين",
            sourceKey: "tpl.debts.ctl.6:insurer",
            strength: "mandatory",
            taskType: null,
            appliesWhen: { op: "equals", factKey: "incidentInsurable", value: true },
          },
        ],
      })
    );
    const guidanceTask = async (applicationId: number) =>
      (
        await t.db
          .select()
          .from(caseStudyTasks)
          .where(
            and(
              eq(caseStudyTasks.applicationId, applicationId),
              eq(caseStudyTasks.effectKey, effectTaskKeys.guidance(versionId, "insurer"))
            )
          )
      ).length;
    const base = { fullName: "متقدم سري الاسم", monthlyIncome: 1000, housingOwnership: "rent" };
    const read = (applicationId: number) =>
      researcher.applyPolicyFacts({ applicationId, note: "قراءة السياسة", idempotencyKey: key() });
    // صرّح المتقدم «لا» ثم تعذر التحقق: غير معروف لا «لا»، فلا يُسقط التوجيه بالقيمة المتعذرة.
    const unverifiable = await insertApplication(versionId, {
      applicantData: { ...base, incidentInsurable: false },
    });
    await researcher.recordVerificationAttempt({
      applicationId: unverifiable,
      idempotencyKey: key(),
      factKey: "incidentInsurable",
      sourceKind: "official_source",
      sourceLabel: "منصة التأمين",
      outcome: "unavailable",
      alternativeRequested: "خطاب من شركة التأمين",
    });
    await read(unverifiable);
    expect(await guidanceTask(unverifiable)).toBe(1);
    // «نعم» منطقية (readBoolean في المحرك) تطابق true.
    const yes = await insertApplication(versionId, {
      applicantData: { ...base, incidentInsurable: "نعم" },
    });
    await read(yes);
    expect(await guidanceTask(yes)).toBe(1);
    const absent = await insertApplication(versionId, { applicantData: base });
    await read(absent);
    expect(await guidanceTask(absent)).toBe(1);
    const no = await insertApplication(versionId, {
      applicantData: { ...base, incidentInsurable: false },
    });
    await read(no);
    expect(await guidanceTask(no)).toBe(0);
  });

  it("T12 يحفظ التقييم بلحظة الخطوة ويقرأ الأحكام السارية لنسخة الطلب (السياق موصول)", async () => {
    const versionId = await insertVersion(JUDGMENT_RULE);
    const id = await insertApplication(versionId);
    await record(id, { evidenceIds: [await evidenceOf(id)] });
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "القراءة بعد الحكم",
      idempotencyKey: key(),
    });
    const [evaluation] = await t.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, id))
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    expect(evaluation.policyVersionId).toBe(versionId);
    expect(Math.abs(evaluation.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
  });
});
