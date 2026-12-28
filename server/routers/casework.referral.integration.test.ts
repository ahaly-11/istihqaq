/**
 * الإحالة إلى اللجنة (T13) وخطافات تغيّر البيانات على MySQL 8 حقيقية.
 *
 * ما يُختبر هنا بالمنفّذ الحقيقي:
 *  - casework.referToCommittee: حزمة مجمّدة بـ buildPackageContent وpackageContentHash، ونسخ السابقة مرة واحدة، والمداولة in_preparation،
 *    وإشعار package_ready لرؤساء اللجنة، ومنع التكرار، والبوابة (presentation_gate_below، وحفظ اللقطة في التقييم مرة واحدة)، والتقييم
 *    المتقادم (package_stale)، والقاعدة 1، والصلاحية، وIDOR (معرّف غير موجود).
 *  - الخطافات: recordFact وcreateEvidence وreviewEvidence وreviewDocument أثناء التصويت تزيد dataRevision مرة، وتستدعي assessDataChange
 *    بالكاتب وحدث الكتابة، والجوهري يجري T18 في المعاملة نفسها (الجولة voided والأصوات package_superseded والحزمة منسوخة).
 *  - كاملًا عبر committee.castVote وapplications.decide الحقيقيين وassessDataChange وT18 الحقيقيين.
 *
 * buildPackageContent وassessDataChange حقيقيان. assessDataChange يُغلَّف لتسجيل الاستدعاءات فقط، ويُبدَّل في
 * اختبار الخطافات بنتيجة صريحة (يختبر الوصل لا التقدير). وفحوص T13 كلها حقيقية.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  caseStudyTasks,
  committeeMemberships,
  committees,
  committeeVotes,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  fieldDefinitions,
  institutionalDecisions,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { step, workflowCauseOf, type TransitionHandler } from "../workflow/contract";
import { ENTRY_CHECKS, isPhasePlaceholderCheck } from "../workflow/entryChecks";
import { insertEvaluation } from "../workflow/insertEvaluation";
import type { DataChangeAssessment, DataChangeRequest } from "../workflow/dataChanged";
import {
  packageContentHash,
  packageContentOfRow,
  packageHashMatches,
  tableAmountFromOutputs,
} from "../domain/deliberation/packageHash";
import { policyTemplatesV2 } from "../rulesEngine";
import { preVoteScoreOf } from "../rules/v2/gate";
import { NO_CLOSED_ROUND_MESSAGE } from "../domain/decisionWorkflow";
import { caseworkRouter, PACKAGE_SUPERSEDED_BY_REFERRAL } from "./casework";
import { appRouter } from "../routers";

const assess = vi.hoisted(() => ({
  impl: null as null | ((request: DataChangeRequest) => Promise<DataChangeAssessment>),
  calls: [] as DataChangeRequest[],
}));
vi.mock("../workflow/dataChanged", async original => {
  const actual = await original<typeof import("../workflow/dataChanged")>();
  return {
    ...actual,
    assessDataChange: async (request: DataChangeRequest) => {
      assess.calls.push(request);
      return assess.impl ? assess.impl(request) : actual.assessDataChange(request);
    },
  };
});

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
    req: { headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } as TrpcContext;
}
const T13_CHECKS = [
  "no_decision_blockers",
  "presentation_gate_reachable",
  "evaluation_fresh",
  "recommended_amount_required",
] as const;
const RECOMMENDATION =
  "توصية الباحث: الأسرة مستوفية للمعيار بعد التحقق من الدخل والمعالين، وأوصي بعرضها على اللجنة.";
const wholeSecond = () => new Date(Math.floor(Date.now() / 1000) * 1000);

describeWithMysql("الإحالة إلى اللجنة (T13) وخطافات تغيّر البيانات على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let researcher: ReturnType<typeof caseworkRouter.createCaller>;
  // فحوص T13 كلها حقيقية (لا notInPhase)، فلا يُستبدل منها شيء في هذا الملف.
  it("فحوص دخول T13 منفذة كلها فعلًا، فلا يُستبدل منها شيء", () => {
    expect(T13_CHECKS.filter(key => isPhasePlaceholderCheck(key))).toEqual([]);
    for (const key of T13_CHECKS) expect(typeof ENTRY_CHECKS[key]).toBe("function");
  });

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    researcher = caseworkRouter.createCaller(context(seed.users.researcher, ["researcher"]));
    assess.impl = null;
    assess.calls = [];
  });

  /** طلب مقدَّم بتحقق مكتمل وتقييم ملتزم على مراجعة البيانات الحالية (كما بعد T12). */
  async function studiedApplication(
    overrides: Partial<typeof supportApplications.$inferInsert> = {},
    totalScore = 70
  ) {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `REF-${randomUUID().slice(0, 8)}`,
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
      submittedAt: wholeSecond(),
      stateVersion: 1,
      ...overrides,
    });
    const id = Number(created[0].insertId);
    const row = (
      await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
    )[0];
    const evaluation = await insertEvaluation(database.db as never, {
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      ruleSchema: {},
      evaluation: { factors: [], totalScore, outcome: "eligible", explanation: "تقييم الدراسة" },
      dataSnapshot: { monthlyIncome: 1000 },
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: row.dataRevision,
      evaluatedAt: new Date(),
      changeKind: "initial",
    });
    return { id, evaluationId: evaluation.id };
  }
  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const packagesOf = async (id: number) =>
    (
      await database.db
        .select()
        .from(deliberationPackages)
        .where(eq(deliberationPackages.applicationId, id))
    ).sort((a, b) => a.id - b.id);
  const eventsOf = async (id: number) =>
    (
      await database.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, id))
    ).sort((a, b) => a.id - b.id);
  const refer = (applicationId: number, extra: Record<string, unknown> = {}, caller = researcher) =>
    caller.referToCommittee({
      applicationId,
      recommendationText: RECOMMENDATION,
      idempotencyKey: randomUUID(),
      ...extra,
    } as never);

  // ── T13 ──

  it("الإحالة تجمّد حزمة ببصمتها على التقييم الملتزم، وتنقل المداولة إلى «قيد الإعداد»، وتشعر رؤساء اللجنة (T13)", async () => {
    const { id, evaluationId } = await studiedApplication();
    const result = await refer(id, { recommendedAmount: 1500.5, recipientType: "applicant" });
    expect(result).toMatchObject({
      success: true,
      replayed: false,
      axes: { deliberation: "in_preparation", verification: "complete" },
    });
    expect(result.contentHash).toMatch(/^[0-9a-f]{64}$/);

    const [pkg] = await packagesOf(id);
    expect(pkg).toMatchObject({
      id: result.packageId,
      applicationId: id,
      evaluationId,
      policyVersionId: seed.policyVersionId,
      dataRevision: 0,
      recommendedByUserId: seed.users.researcher,
      recommendationText: RECOMMENDATION,
      recommendedAmount: "1500.50",
      recipientSummary: { type: "applicant" },
      contentHash: result.contentHash,
      supersededAt: null,
    });
    // البصمة على المحتوى المجمّد نفسه بأعمدته (التعريف: packageContentHash(buildPackageContent(...)))، وتُعاد من الصف بعد رحلة MySQL.
    expect(packageHashMatches(pkg)).toBe(true);
    expect(packageContentHash(packageContentOfRow(pkg))).toBe(result.contentHash);
    const app = await appRow(id);
    expect(app).toMatchObject({
      deliberationStatus: "in_preparation",
      stateVersion: 2,
      dataRevision: 0,
    });
    const events = await eventsOf(id);
    expect(
      events.map(event => [
        event.eventType,
        event.transitionKey,
        event.actorUserId,
        event.visibility,
        event.evaluationId,
      ])
    ).toEqual([
      ["referred_to_committee", "refer_to_committee", seed.users.researcher, "staff", evaluationId],
    ]);
    expect(events[0].metadata).toMatchObject({
      packageId: pkg.id,
      contentHashPrefix: pkg.contentHash.slice(0, 12),
      supersededPackageIds: [],
    });
    // لا نص التوصية ولا المبلغ في الحدث: الحزمة نفسها مصدرها.
    expect(JSON.stringify(events[0])).not.toContain("1500");
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(
        and(eq(userNotifications.applicationId, id), eq(userNotifications.kind, "package_ready"))
      );
    expect(notes.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.committee_chair, seed.users.chair2].sort((a, b) => a - b)
    );
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد الحزمة نفسها بلا كتابة، وبمدخل آخر CONFLICT idempotency_conflict", async () => {
    const { id } = await studiedApplication();
    const key = randomUUID();
    const first = await refer(id, { idempotencyKey: key });
    const again = await refer(id, { idempotencyKey: key });
    expect(again).toMatchObject({
      packageId: first.packageId,
      contentHash: first.contentHash,
      replayed: true,
    });
    expect(await packagesOf(id)).toHaveLength(1);
    const changed = await refer(id, {
      idempotencyKey: key,
      recommendationText: `${RECOMMENDATION} مع تعديل.`,
    }).catch(error => error);
    expect(changed).toMatchObject({ code: "CONFLICT" });
    expect(workflowCauseOf(changed)?.stops).toContain("idempotency_conflict");
    expect(await packagesOf(id)).toHaveLength(1);
    expect(await eventsOf(id)).toHaveLength(1);
  });

  it("إحالة جديدة من «قيد الإعداد» أو «تحتاج إعادة عرض» تنسخ الحزمة السابقة مرة واحدة، فتبقى حزمة واحدة سارية", async () => {
    const { id } = await studiedApplication();
    const first = await refer(id);
    const second = await refer(id, { recommendationText: `${RECOMMENDATION} (محدثة)` });
    let packages = await packagesOf(id);
    expect(packages.map(item => [item.id, item.supersededReason])).toEqual([
      [first.packageId, PACKAGE_SUPERSEDED_BY_REFERRAL],
      [second.packageId, null],
    ]);
    const supersededAt = packages[0].supersededAt;
    expect(supersededAt).toBeInstanceOf(Date);
    // بعد T18: المداولة needs_represent والحزمة منسوخة بسببها؛ الإحالة لا تكتب فوق سبب سابق.
    await database.db
      .update(deliberationPackages)
      .set({ supersededAt: wholeSecond(), supersededReason: "material_change" })
      .where(eq(deliberationPackages.id, second.packageId));
    await database.db
      .update(supportApplications)
      .set({ deliberationStatus: "needs_represent" })
      .where(eq(supportApplications.id, id));
    const third = await refer(id);
    packages = await packagesOf(id);
    expect(packages.map(item => item.supersededReason)).toEqual([
      PACKAGE_SUPERSEDED_BY_REFERRAL,
      "material_change",
      null,
    ]);
    expect(packages[0].supersededAt?.getTime()).toBe(supersededAt?.getTime());
    expect(third.axes.deliberation).toBe("in_preparation");
    expect((await eventsOf(id)).at(-1)?.metadata).toMatchObject({ supersededPackageIds: [] });
  });

  it("تقييم متقادم (dataRevision تغيّر بعد آخر قراءة) يُرفض package_stale، ولا تُكتب حزمة ولا حدث", async () => {
    const { id } = await studiedApplication();
    await database.db
      .update(supportApplications)
      .set({ dataRevision: 1 })
      .where(eq(supportApplications.id, id));
    const error = await refer(id).catch(caught => caught);
    expect(error).toMatchObject({ code: "BAD_REQUEST" });
    expect(workflowCauseOf(error)?.stops).toEqual(["package_stale"]);
    expect(await packagesOf(id)).toEqual([]);
    expect(await eventsOf(id)).toEqual([]);
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "not_required", stateVersion: 1 });
  });

  it("بوابة العرض acceptance-threshold: دون الحد presentation_gate_below، وفوقه تُحفظ اللقطة في التقييم مرة واحدة وتُذكر في الحدث", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        workflowSchema: {
          presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const below = await studiedApplication({}, 35);
    const refused = await refer(below.id).catch(caught => caught);
    expect(workflowCauseOf(refused)?.stops).toEqual(["presentation_gate_below"]);
    expect(await packagesOf(below.id)).toEqual([]);

    const above = await studiedApplication({}, 45);
    await refer(above.id);
    const gate = {
      mode: "score_reachable",
      preVoteScore: 45,
      maxVoteScore: 25,
      finalThreshold: 65,
      reachable: true,
    };
    expect(
      (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.id, above.evaluationId))
      )[0].presentationGate
    ).toEqual(gate);
    expect((await eventsOf(above.id))[0].metadata).toMatchObject({ presentationGate: gate });
  });

  // ── v2: T12 الحقيقي يحفظ outputs، وT13 يبني عليها البوابة وحواجب القرار والمبلغ الجدولي ──

  /** نسخة الطلب v2 (قالب النفقة) ببوابة (أقصى نقاط التصويت 25، الحد 65)، وطلب بتحقق جارٍ يقرؤه T12 الحقيقي (applyPolicyFacts) فيكتب التقييم بنفسه. */
  async function v2Studied(applicantData: Record<string, unknown>) {
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        ruleSchema: policyTemplatesV2.nafaqa,
        workflowSchema: {
          presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `REF-V2-${randomUUID().slice(0, 6)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم", ...applicantData },
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      submittedAt: wholeSecond(),
    });
    const id = Number(created[0].insertId);
    await researcher.applyPolicyFacts({ applicationId: id, note: "قراءة السياسة v2 قبل الإحالة" });
    const evaluation = (
      await database.db
        .select()
        .from(applicationEvaluations)
        .where(
          and(
            eq(applicationEvaluations.applicationId, id),
            eq(applicationEvaluations.isPreliminary, 0)
          )
        )
    )[0];
    return { id, evaluation };
  }
  type V2Outputs = {
    schemaVersion: number;
    eligibility: { preVoteScore: number; preVoteDeterminate: boolean };
    amount: unknown;
    decisionRequired: Array<{ code: string }>;
  };

  it("v2: T12 يحفظ مخرجات المحرك في التقييم، فتجمّد T13 الحزمة عليها: البوابة من preVoteScore لا totalScore، والمبلغ الجدولي من outputs.amount", async () => {
    const { id, evaluation } = await v2Studied({
      monthlyIncome: 2500,
      dependents: 6,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "chronic",
    });
    expect(evaluation).toMatchObject({ engineVersion: "2.0" });
    const outputs = evaluation.outputs as V2Outputs;
    expect(outputs).toMatchObject({
      schemaVersion: 2,
      eligibility: { preVoteDeterminate: true },
      decisionRequired: [],
    });
    expect(outputs.eligibility.preVoteScore).toBeGreaterThanOrEqual(40);
    expect(preVoteScoreOf(evaluation)).toBe(outputs.eligibility.preVoteScore);
    // T12 أكمل التحقق (لا حواجب في هذه البيانات)، فيُحال بالبطاقة نفسها بلا تعديل يدوي على الطلب.
    expect(await appRow(id)).toMatchObject({ verificationStatus: "complete" });

    const referred = await refer(id, { recommendedAmount: 1200 });
    const [pkg] = await packagesOf(id);
    expect(pkg).toMatchObject({
      id: referred.packageId,
      evaluationId: evaluation.id,
      tableAmount: tableAmountFromOutputs(outputs),
    });
    expect(packageHashMatches(pkg)).toBe(true);
    const gate = {
      mode: "score_reachable",
      preVoteScore: outputs.eligibility.preVoteScore,
      maxVoteScore: 25,
      finalThreshold: 65,
      reachable: true,
    };
    expect(
      (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.id, evaluation.id))
      )[0].presentationGate
    ).toEqual(gate);
  });

  it("v2: نقاط ما قبل التصويت دون الحد بعد أقصى نقاط التصويت ← presentation_gate_below (كان يمر حين لم يحفظ T12 الـ outputs)", async () => {
    const { id, evaluation } = await v2Studied({
      monthlyIncome: 9000,
      dependents: 1,
      age: 25,
      housingOwnership: "owned",
      healthStatus: "healthy",
    });
    const outputs = evaluation.outputs as V2Outputs;
    expect(outputs).toMatchObject({ schemaVersion: 2, eligibility: { preVoteDeterminate: true } });
    expect(outputs.eligibility.preVoteScore + 25).toBeLessThan(65);
    const refused = await refer(id).catch(caught => caught);
    expect(workflowCauseOf(refused)?.stops).toContain("presentation_gate_below");
    expect(await packagesOf(id)).toEqual([]);
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "not_required" });
  });

  it("v2: رمز «قرار مطلوب» مفتوح في التقييم (band-boundaries صفر معالين) يحجب الإحالة بـ decision_required ولو أُغلقت مهام الدراسة", async () => {
    const { id, evaluation } = await v2Studied({
      monthlyIncome: 2500,
      dependents: 0,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "chronic",
    });
    expect((evaluation.outputs as V2Outputs).decisionRequired.map(item => item.code)).toContain(
      "band-zero-dependents"
    );
    // إغلاق حواجب الدراسة التي أنشأها T12 لأثر الإحالة، فلا يبقى حاجب إلا رمز القرار المؤسسي المفتوح.
    await database.db
      .update(caseStudyTasks)
      .set({ status: "completed" })
      .where(eq(caseStudyTasks.applicationId, id));
    await database.db
      .update(supportApplications)
      .set({ verificationStatus: "complete" })
      .where(eq(supportApplications.id, id));
    const refused = await refer(id).catch(caught => caught);
    expect(workflowCauseOf(refused)?.stops).toContain("decision_required");
    expect(await packagesOf(id)).toEqual([]);
  });

  it("بند مفتوح أفرجت عنه الإدارة (blocksAutomation = 0) لا يحجب الإحالة، ويبقى رمزه ظاهرًا في التقييم والحزمة", async () => {
    const { id, evaluation } = await v2Studied({
      monthlyIncome: 2500,
      dependents: 0,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "chronic",
    });
    expect((evaluation.outputs as V2Outputs).decisionRequired.map(item => item.code)).toContain(
      "band-zero-dependents"
    );
    await database.db
      .update(caseStudyTasks)
      .set({ status: "completed" })
      .where(eq(caseStudyTasks.applicationId, id));
    await database.db
      .update(supportApplications)
      .set({ verificationStatus: "complete" })
      .where(eq(supportApplications.id, id));
    const register = {
      titleAr: "صفر معالين",
      questionAr: "نقاط شريحة صفر معالين",
      safeConductAr: "إحالة بلا نقاط",
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["eligibility.dependents"],
    };
    await database.db
      .insert(institutionalDecisions)
      .values({ code: "band-zero-dependents", ...register, status: "open", blocksAutomation: 1 })
      .onDuplicateKeyUpdate({ set: { status: "open", blocksAutomation: 1 } });
    expect(workflowCauseOf(await refer(id).catch(caught => caught))?.stops).toContain(
      "decision_required"
    );
    // الإفراج: البند يبقى مفتوحًا (غير محسوم) ولا يحجب، فتمضي الحالة مسار دراسة بشرية.
    await database.db
      .update(institutionalDecisions)
      .set({ blocksAutomation: 0 })
      .where(eq(institutionalDecisions.code, "band-zero-dependents"));
    await expect(refer(id)).resolves.toMatchObject({ packageId: expect.any(Number) });
    const [pkg] = await packagesOf(id);
    const [packaged] = await database.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.id, pkg.evaluationId));
    expect((packaged.outputs as V2Outputs).decisionRequired.map(item => item.code)).toContain(
      "band-zero-dependents"
    );
    expect(
      (
        await database.db
          .select()
          .from(institutionalDecisions)
          .where(eq(institutionalDecisions.code, "band-zero-dependents"))
      )[0]
    ).toMatchObject({ status: "open", blocksAutomation: 0 });
  });

  it("v2 بلا traceabilityVersion: تقييم T11 (التحقق القديم) المحفوظ بلا outputs لا تُجمَّد عليه حزمة، بل package_stale «أعد قراءة السياسة» لا بوابة null تمرر", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        ruleSchema: policyTemplatesV2.nafaqa,
        workflowSchema: {
          presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const data = {
      fullName: "متقدم",
      monthlyIncome: 9000,
      dependents: 1,
      age: 25,
      housingOwnership: "owned",
      healthStatus: "healthy",
    };
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `REF-T11-${randomUUID().slice(0, 6)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: data,
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      submittedAt: wholeSecond(),
    });
    const id = Number(created[0].insertId);
    const staff = appRouter.createCaller(
      context(seed.users.researcher, ["researcher"])
    ) as unknown as Record<string, Record<string, (input: unknown) => Promise<any>>>;
    await staff.applications.verify({
      applicationId: id,
      verifiedData: data,
      note: "تحقق من الشاشة القديمة",
      documentChecks: [],
    });
    const [evaluation] = await database.db
      .select()
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, id),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      );
    expect(evaluation).toMatchObject({
      engineVersion: "2.0",
      dataRevision: (await appRow(id)).dataRevision,
    });
    // الحالة التي يغطيها الدفاع الثاني: صف v2 بلا outputs (ما دام T11 لا يمررها)، فتعطي البوابة null.
    if (evaluation.outputs === null) expect(preVoteScoreOf(evaluation)).toBeNull();
    await database.db
      .update(supportApplications)
      .set({ verificationStatus: "complete" })
      .where(eq(supportApplications.id, id));
    await database.db
      .update(applicationEvaluations)
      .set({ outputs: null })
      .where(eq(applicationEvaluations.id, evaluation.id));
    const refused = await refer(id).catch(caught => caught);
    expect(refused).toMatchObject({ code: "BAD_REQUEST" });
    expect(workflowCauseOf(refused)?.stops).toEqual(["package_stale"]);
    expect(refused.message).toContain("أعد قراءة السياسة");
    expect(await packagesOf(id)).toEqual([]);
    expect(
      (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.id, evaluation.id))
      )[0].presentationGate
    ).toBeNull();
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "not_required" });
  });

  it("الصلاحية والقاعدة 1 والحالة والمدخل وIDOR: لا تُكتب حزمة في أي رفض", async () => {
    const { id } = await studiedApplication();
    for (const [userId, roles] of [
      [seed.users.committee_chair, ["committee_chair"]],
      [seed.users.committee_member, ["committee_member"]],
      [seed.users.approval_authority, ["approval_authority"]],
      [seed.users.applicant, ["applicant"]],
    ] as const) {
      await expect(
        refer(id, {}, caseworkRouter.createCaller(context(userId, [...roles] as Role[])))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // القاعدة 1: باحث أدخل الطلب بالنيابة لا يحيله.
    const own = await studiedApplication({ submittedByUserId: seed.users.researcher2 });
    const conflict = await refer(
      own.id,
      {},
      caseworkRouter.createCaller(context(seed.users.researcher2, ["researcher"]))
    ).catch(caught => caught);
    expect(conflict).toMatchObject({ code: "FORBIDDEN" });
    expect(workflowCauseOf(conflict)?.stops).toContain("party_conflict");
    // تحقق غير مكتمل: ليس من حالات T13.
    const unfinished = await studiedApplication({ verificationStatus: "in_progress" });
    expect(workflowCauseOf(await refer(unfinished.id).catch(caught => caught))?.stops).toContain(
      "invalid_from_state"
    );
    // المدخل: توصية أقصر من 20 حرفًا، ومبلغ سالب، ونوع مستلم خارج القائمة، وبلا مفتاح.
    await expect(refer(id, { recommendationText: "توصية قصيرة" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(refer(id, { recommendedAmount: -5 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(refer(id, { recipientType: "bank" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      researcher.referToCommittee({
        applicationId: id,
        recommendationText: RECOMMENDATION,
      } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // IDOR: معرّف طلب غير موجود.
    await expect(refer(id + 100_000)).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const app of [id, own.id, unfinished.id]) expect(await packagesOf(app)).toEqual([]);
  });

  // ── الخطافات ──

  /** طلب في التصويت بحزمة وجولة مفتوحة وصوت سارٍ، ومعه مرفق ودليل لاختبار الكتّاب الأربعة. */
  async function votingApplication() {
    const { id, evaluationId } = await studiedApplication({
      deliberationStatus: "awaiting_vote",
      state: "committee_voting",
    });
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      evaluationId,
      dataRevision: 0,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: RECOMMENDATION,
      recommendedByUserId: seed.users.researcher,
      contentHash: "b".repeat(64),
    });
    const packageId = Number(pkg[0].insertId);
    const committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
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
      activeKey: `${roundId}:${seed.users.committee_member}:0`,
    });
    const document = await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "hawiya.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      storageKey: `support-applications/${randomUUID()}.pdf`,
      storageUrl: "/files/x",
      uploadedByUserId: seed.users.applicant,
    });
    const evidence = await database.db.insert(applicationEvidence).values({
      applicationId: id,
      evidenceType: "bank_statement",
      title: "كشف حساب",
      state: "requested",
    });
    return {
      id,
      packageId,
      roundId,
      documentId: Number(document[0].insertId),
      evidenceId: Number(evidence[0].insertId),
    };
  }
  const writers = (target: Awaited<ReturnType<typeof votingApplication>>) => ({
    recordFact: () =>
      researcher.recordFact({
        applicationId: target.id,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 4000 },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "كشف الحساب يثبت دخلًا أعلى من المصرح به.",
        idempotencyKey: randomUUID(),
      }),
    createEvidence: () =>
      researcher.createEvidence({
        applicationId: target.id,
        evidenceType: "lease",
        title: "عقد الإيجار",
        idempotencyKey: randomUUID(),
      }),
    reviewEvidence: () =>
      researcher.reviewEvidence({
        evidenceId: target.evidenceId,
        state: "verified",
        reviewerNote: "مطابق للأصل",
        idempotencyKey: randomUUID(),
      }),
    reviewDocument: () =>
      researcher.reviewDocument({
        documentId: target.documentId,
        verificationState: "verified",
        reviewerNote: "مطابق للأصل",
        idempotencyKey: randomUUID(),
      }),
  });
  const WRITER_EVENTS = {
    recordFact: "case_fact_recorded",
    createEvidence: "case_evidence_requested",
    reviewEvidence: "case_evidence_reviewed",
    reviewDocument: "case_document_reviewed",
  } as const;

  it("كل كاتب من الأربعة أثناء التصويت يزيد dataRevision مرة ويستدعي assessDataChange بالكاتب وحدث الكتابة؛ وغير الجوهري يبقي التصويت", async () => {
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
    const target = await votingApplication();
    assess.impl = async request => ({
      kind: "minor",
      packageId: target.packageId,
      reasons: [`اختبار ${request.trigger.eventId}`],
    });
    let revision = 0;
    for (const [name, write] of Object.entries(writers(target)) as Array<
      [keyof typeof WRITER_EVENTS, () => Promise<unknown>]
    >) {
      await write();
      revision += 1;
      const call = assess.calls.at(-1)!;
      const writerEvent = (await eventsOf(target.id))
        .filter(event => event.eventType === WRITER_EVENTS[name])
        .at(-1)!;
      expect(call).toMatchObject({
        forceMaterial: false,
        trigger: {
          actorUserId: seed.users.researcher,
          transitionKey: null,
          eventId: writerEvent.id,
        },
      });
      expect(call.app.dataRevision).toBe(revision);
      expect(await appRow(target.id)).toMatchObject({
        dataRevision: revision,
        deliberationStatus: "awaiting_vote",
        stateVersion: 1,
      });
    }
    expect(assess.calls).toHaveLength(4);
    const minor = (await eventsOf(target.id)).filter(
      event => event.eventType === "package_minor_divergence"
    );
    expect(minor).toHaveLength(4);
    expect(
      minor.every(
        event =>
          event.actorUserId === seed.users.researcher &&
          event.actorRole === "system" &&
          event.visibility === "staff"
      )
    ).toBe(true);
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, target.roundId))
      )[0].status
    ).toBe("open");
  });

  it("المهام ومحاولة التحقق بلا حقيقة ليست بيانات الحزمة: لا تزيد dataRevision ولا تستدعي assessDataChange أثناء التصويت، ومحاولة «متعذر» بحقيقة تزيده", async () => {
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
    const target = await votingApplication();
    assess.impl = async request => ({
      kind: "minor",
      packageId: target.packageId,
      reasons: [`اختبار ${request.trigger.eventId}`],
    });
    const task = await researcher.createTask({
      applicationId: target.id,
      taskType: "committee_brief",
      title: "ملخص للجنة",
      instructions: "إعداد ملخص الحالة لرئيس اللجنة.",
      idempotencyKey: randomUUID(),
    });
    await researcher.updateTask({
      taskId: task.id,
      status: "completed",
      resultNote: "أُعد الملخص.",
      idempotencyKey: randomUUID(),
    });
    await researcher.recordVerificationAttempt({
      applicationId: target.id,
      factKey: "monthlyIncome",
      sourceKind: "official_source",
      sourceLabel: "منصة الدخل",
      outcome: "confirmed",
      idempotencyKey: randomUUID(),
    });
    expect(assess.calls).toEqual([]);
    expect(await appRow(target.id)).toMatchObject({
      dataRevision: 0,
      deliberationStatus: "awaiting_vote",
      stateVersion: 1,
    });
    expect((await eventsOf(target.id)).map(event => event.eventType)).toEqual([
      "case_task_created",
      "case_task_updated",
      "verification_attempt_recorded",
    ]);
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, target.roundId))
      )[0].status
    ).toBe("open");

    // «متعذر التحقق» يكتب حقيقة (unverifiable)، فهو تغيير في بيانات الحزمة: يزيد المراجعة مرة ويُقدَّر بحدث الكتابة.
    await researcher.recordVerificationAttempt({
      applicationId: target.id,
      factKey: "monthlyIncome",
      sourceKind: "official_source",
      sourceLabel: "منصة الدخل",
      outcome: "unavailable",
      alternativeRequested: "كشف حساب بنكي",
      idempotencyKey: randomUUID(),
    });
    const attemptEvent = (await eventsOf(target.id))
      .filter(event => event.eventType === "verification_attempt_recorded")
      .at(-1)!;
    expect(assess.calls).toHaveLength(1);
    expect(assess.calls[0]).toMatchObject({
      trigger: {
        actorUserId: seed.users.researcher,
        transitionKey: null,
        eventId: attemptEvent.id,
      },
    });
    expect(await appRow(target.id)).toMatchObject({
      dataRevision: 1,
      deliberationStatus: "awaiting_vote",
    });
  });

  it("جانب الكاتب: حقيقة جوهرية أثناء التصويت تجري T18 في معاملة الكتابة نفسها، فتُلغى الجولة وتُبطل الأصوات وتُنسخ الحزمة، وإلا لا يُحفظ شيء", async () => {
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
    const target = await votingApplication();
    // معالج T18 هنا بديل للاختبار يكتب أثره؛ والمختبَر أن الكاتب يوصل إليه الاستدعاء كاملًا.
    const invalidate: TransitionHandler<"invalidate_package"> = async ({ tx, now }) => {
      await tx
        .update(deliberationPackages)
        .set({ supersededAt: now, supersededReason: "material_change" })
        .where(and(eq(deliberationPackages.id, target.packageId)));
      await tx
        .update(deliberationRounds)
        .set({ status: "voided", openKey: null, voidedReason: "material_change" })
        .where(eq(deliberationRounds.id, target.roundId));
      await tx
        .update(committeeVotes)
        .set({ invalidatedAt: now, invalidationReason: "package_superseded", activeKey: null })
        .where(eq(committeeVotes.roundId, target.roundId));
      return {
        patch: { deliberation: "needs_represent" },
        event: { message: "أُلغيت الحزمة لتغيير جوهري", metadata: { packageId: target.packageId } },
      };
    };
    assess.impl = async () => ({
      kind: "material",
      step: step(
        "invalidate_package",
        { reasons: ["تغيّر الدخل الموثق"], forced: false },
        invalidate
      ),
    });
    await writers(target).recordFact();
    expect(await appRow(target.id)).toMatchObject({
      dataRevision: 1,
      deliberationStatus: "needs_represent",
      stateVersion: 2,
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, target.roundId))
      )[0]
    ).toMatchObject({ status: "voided", openKey: null });
    expect(
      (
        await database.db
          .select()
          .from(committeeVotes)
          .where(eq(committeeVotes.roundId, target.roundId))
      )[0]
    ).toMatchObject({ invalidationReason: "package_superseded", activeKey: null });
    const events = await eventsOf(target.id);
    expect(events.map(event => [event.eventType, event.actorUserId, event.actorRole])).toEqual([
      ["case_fact_recorded", seed.users.researcher, "researcher"],
      ["package_invalidated", seed.users.researcher, "system"],
    ]);
    expect(events[1].metadata).toMatchObject({
      triggerEventId: events[0].id,
      triggerActorUserId: seed.users.researcher,
    });
    // (بطاقة T18): رئيس الجولة ومن صوّت فيها يُنبَّهان بـ round_needs_represent، والمتقدم لا يعلم بالجولة ولا بالأصوات.
    const alerts = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, target.id));
    expect(
      alerts
        .filter(note => note.kind === "round_needs_represent")
        .map(note => note.recipientUserId)
        .sort((a, b) => a - b)
    ).toEqual([seed.users.committee_chair, seed.users.committee_member].sort((a, b) => a - b));
    expect(alerts.filter(note => note.recipientUserId === seed.users.applicant)).toEqual([]);

    // فشل T18 يلغي الكتابة نفسها (لا حقيقة بلا إلغاء الحزمة).
    const second = await votingApplication();
    assess.impl = async () => ({
      kind: "material",
      step: step("invalidate_package", { reasons: ["تغيّر"], forced: false }, async () => {
        throw new Error("فشل اختباري في T18");
      }),
    });
    await expect(writers(second).createEvidence()).rejects.toBeTruthy();
    expect(await appRow(second.id)).toMatchObject({
      dataRevision: 0,
      deliberationStatus: "awaiting_vote",
      stateVersion: 1,
    });
    expect(await eventsOf(second.id)).toEqual([]);
  });

  /**
   * (التفسير الأشد): «قبل T20: app.dataRevision === package.dataRevision بلا استثناء». بالإجراءات الحقيقية كلها (T13 ثم T14 ثم
   * T15 ثم T16 ثم كاتب الحالة ثم T20): الجولة مغلقة بنتيجة والطلب ينتظر القرار، ثم حقيقة يقدّرها assessDataChange «غير جوهرية» صراحةً
   * فتبقى المداولة awaiting_decision ولا يرفض الموجّه قبل المنفّذ؛ فإن صدر القرار رغم ذلك يفشل هذا الاختبار. لا يعتمد على assessDataChange.
   */
  it("القرار لا يصدر على بيانات تغيّرت بعد تجميد الحزمة ولو كان التغيير غير جوهري: جولة مغلقة ثم حقيقة ثم decide ← package_stale", async () => {
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
    const committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
    const since = new Date(Date.now() - 60_000);
    const members = [
      [seed.users.committee_chair, "chair"],
      [seed.users.committee_member, "member"],
      [seed.users.chair2, "member"],
    ] as const;
    await database.db.insert(committeeMemberships).values(
      members.map(([userId, memberRole]) => ({
        committeeId,
        userId,
        memberRole,
        effectiveFrom: since,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: since,
        activeKey: `${committeeId}:${userId}`,
      }))
    );
    const pinned = wholeSecond();
    // تصويت أغلبية (12 نقطة): الدخل 1000 (25) + المعالون 4 (10) + العمر 45 (7) + الإيجار (10) + مزمنة (4) = 56، ومع الأغلبية 68 ≥ 65 (مؤهل حسابيًا).
    const complete = {
      fullName: "متقدم",
      monthlyIncome: 1000,
      dependents: 4,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "chronic",
    };
    const { id } = await studiedApplication({
      applicantData: complete,
      verifiedData: complete,
      versionPinnedAt: pinned,
      versionReferenceDate: pinned,
      versionSelectionRule: "submitted_at",
    });
    const referred = await refer(id, { recommendedAmount: 1500, recipientType: "applicant" });
    const committeeOf = (userId: number, roles: Role[]) =>
      appRouter.createCaller(context(userId, roles)) as unknown as Record<
        string,
        Record<string, (input: unknown) => Promise<any>>
      >;
    const chair = committeeOf(seed.users.committee_chair, ["committee_chair"]);
    const voters = [
      [chair, seed.users.committee_chair, "approve"],
      [
        committeeOf(seed.users.committee_member, ["committee_member"]),
        seed.users.committee_member,
        "approve",
      ],
      [committeeOf(seed.users.chair2, ["committee_chair"]), seed.users.chair2, "reject"],
    ] as const;
    const opened = await chair.committee.openRound({
      applicationId: id,
      packageId: referred.packageId,
      idempotencyKey: randomUUID(),
    });
    for (const [, userId] of voters)
      await chair.committee.recordAttendance({
        roundId: opened.roundId,
        userId,
        attendance: "present",
        idempotencyKey: randomUUID(),
      });
    for (const [caller] of voters)
      await caller.committee.disclose({
        roundId: opened.roundId,
        conflict: false,
        idempotencyKey: randomUUID(),
      });
    for (const [caller, , value] of voters)
      await caller.committee.castVote({
        roundId: opened.roundId,
        packageId: referred.packageId,
        value,
        idempotencyKey: randomUUID(),
      });
    expect(
      await chair.committee.closeRound({ roundId: opened.roundId, idempotencyKey: randomUUID() })
    ).toMatchObject({
      category: "majority",
      outcome: "decision_ready",
      axes: { deliberation: "awaiting_decision" },
    });
    const pkg = (await packagesOf(id)).find(item => item.id === referred.packageId)!;
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "awaiting_decision",
      dataRevision: pkg.dataRevision,
    });

    assess.impl = async () => ({
      kind: "minor",
      packageId: referred.packageId,
      reasons: ["تغيير غير جوهري للاختبار"],
    });
    await writers({
      id,
      packageId: referred.packageId,
      roundId: opened.roundId,
      documentId: 0,
      evidenceId: 0,
    }).recordFact();
    const changed = await appRow(id);
    expect(changed).toMatchObject({
      deliberationStatus: "awaiting_decision",
      requestStatus: "submitted",
    });
    expect(changed.dataRevision).toBeGreaterThan(pkg.dataRevision);
    expect(assess.calls).toHaveLength(1);

    const decide = await chair.applications
      .decide({
        applicationId: id,
        roundId: opened.roundId,
        result: "approved",
        decisionReason: "اعتماد بعد التصويت على الحزمة",
        applicantReasonAr: "استوفت الحالة شروط البرنامج بحسب تقييم اللجنة وتصويتها.",
        idempotencyKey: randomUUID(),
      })
      .catch(caught => caught);
    expect(decide).toMatchObject({ code: "BAD_REQUEST" });
    // بالبيانات الكاملة لا يمنع القرارَ إلا تقادمُ الحزمة: لا فحص آخر يشارك في الرفض.
    expect(workflowCauseOf(decide)?.stops).toEqual(["package_stale"]);
    expect(await appRow(id)).toMatchObject({
      requestStatus: "submitted",
      deliberationStatus: "awaiting_decision",
      currentDecisionId: null,
    });
    expect((await eventsOf(id)).filter(event => event.eventType === "decision_recorded")).toEqual(
      []
    );
  });

  /**
   * كاملًا بالإجراءات الحقيقية: committee.openRound وcastVote وassessDataChange وفحوص T14 وT15 وT20
   * وapplications.decide بلا voteSnapshot وbuildPackageBody وisMaterialChange.
   */
  it("تغيير جوهري بعد إغلاق الجولة يمنع القرار، وأثناء التصويت يلغي الجولة ويرفض الصوت على الحزمة القديمة، وينبه الرئيس والمصوتين", async () => {
    assess.impl = null;
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
    const committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
    const since = new Date(Date.now() - 60_000);
    const members = [
      [seed.users.committee_chair, "chair"],
      [seed.users.committee_member, "member"],
      [seed.users.chair2, "member"],
    ] as const;
    await database.db.insert(committeeMemberships).values(
      members.map(([userId, memberRole]) => ({
        committeeId,
        userId,
        memberRole,
        effectiveFrom: since,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: since,
        activeKey: `${committeeId}:${userId}`,
      }))
    );
    const callerOf = (userId: number, roles: Role[]) =>
      appRouter.createCaller(context(userId, roles)) as unknown as Record<
        string,
        Record<string, (input: unknown) => Promise<any>>
      >;
    const chair = callerOf(seed.users.committee_chair, ["committee_chair"]);
    const member = callerOf(seed.users.committee_member, ["committee_member"]);
    const voters = [
      [chair, seed.users.committee_chair, "approve"],
      [member, seed.users.committee_member, "approve"],
      [callerOf(seed.users.chair2, ["committee_chair"]), seed.users.chair2, "reject"],
    ] as const;
    // التقييم من T12 الحقيقي (مصدره الحقائق)، فتعيد مقارنة T18 التقييم على الحقيقة الجديدة (packageEvaluationSource = facts).
    const studied = async () => {
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `REF-Q33-${randomUUID().slice(0, 6)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: {
          fullName: "متقدم",
          monthlyIncome: 2500,
          dependents: 6,
          age: 45,
          housingOwnership: "rent",
          healthStatus: "chronic",
        },
        requestStatus: "submitted",
        verificationStatus: "in_progress",
        state: "under_review",
        submittedAt: since,
        versionPinnedAt: since,
        versionReferenceDate: since,
        versionSelectionRule: "submitted_at",
      });
      const id = Number(created[0].insertId);
      await researcher.applyPolicyFacts({ applicationId: id, note: "قراءة السياسة قبل الإحالة" });
      const referred = await refer(id);
      const opened = await chair.committee.openRound({
        applicationId: id,
        packageId: referred.packageId,
        idempotencyKey: randomUUID(),
      });
      for (const [, userId] of voters)
        await chair.committee.recordAttendance({
          roundId: opened.roundId,
          userId,
          attendance: "present",
          idempotencyKey: randomUUID(),
        });
      for (const [caller] of voters)
        await caller.committee.disclose({
          roundId: opened.roundId,
          conflict: false,
          idempotencyKey: randomUUID(),
        });
      return { id, packageId: referred.packageId as number, roundId: opened.roundId as number };
    };
    const materialFact = (id: number) =>
      researcher.recordFact({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 9000 },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "كشف الحساب يثبت دخلًا أعلى بكثير من المصرح به.",
        idempotencyKey: randomUUID(),
      });
    const needsRepresent = async (id: number) =>
      (
        await database.db
          .select()
          .from(userNotifications)
          .where(
            and(
              eq(userNotifications.applicationId, id),
              eq(userNotifications.kind, "round_needs_represent")
            )
          )
      )
        .map(note => note.recipientUserId)
        .sort((a, b) => a - b);
    const applicantNotes = async (id: number) =>
      (
        await database.db
          .select()
          .from(userNotifications)
          .where(
            and(
              eq(userNotifications.applicationId, id),
              eq(userNotifications.recipientUserId, seed.users.applicant)
            )
          )
      ).map(note => note.kind);

    // (أ) القرار: الجولة مغلقة بنتيجة والطلب ينتظر القرار قبل التغيير، فالرفض بعده سببه التغيير لا غياب جولة مغلقة.
    const closed = await studied();
    for (const [caller, , value] of voters)
      await caller.committee.castVote({
        roundId: closed.roundId,
        packageId: closed.packageId,
        value,
        idempotencyKey: randomUUID(),
      });
    await chair.committee.closeRound({ roundId: closed.roundId, idempotencyKey: randomUUID() });
    expect(await appRow(closed.id)).toMatchObject({ deliberationStatus: "awaiting_decision" });
    await materialFact(closed.id);
    expect(await appRow(closed.id)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect(
      (await packagesOf(closed.id)).find(item => item.id === closed.packageId)?.supersededAt
    ).toBeInstanceOf(Date);
    const decide = await chair.applications
      .decide({
        applicationId: closed.id,
        roundId: closed.roundId,
        result: "approved",
        decisionReason: "اعتماد بعد التصويت",
        applicantReasonAr: "استوفى طلبك معيار الاستحقاق بعد الدراسة والتصويت.",
        idempotencyKey: randomUUID(),
      })
      .catch(caught => caught);
    // بعد T18 المداولة needs_represent، فيرفض الموجّه قبل المنفّذ برسالة «أحِل الطلب»؛ وإن بلغ المنفّذ فرمزه package_stale. لا غير ذلك.
    expect(decide).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      Boolean(workflowCauseOf(decide)?.stops?.includes("package_stale")) ||
        decide.message === NO_CLOSED_ROUND_MESSAGE
    ).toBe(true);
    expect(await appRow(closed.id)).toMatchObject({
      requestStatus: "submitted",
      currentDecisionId: null,
    });
    expect(await needsRepresent(closed.id)).toEqual(
      voters.map(([, userId]) => userId).sort((a, b) => a - b)
    );

    // (ب) التصويت: العضو الحاضر المفصح صوّت، ثم تغيير جوهري يلغي الجولة؛ تعديل صوته يُرفض بسبب الإلغاء لا الحضور ولا الإفصاح.
    const open = await studied();
    await member.committee.castVote({
      roundId: open.roundId,
      packageId: open.packageId,
      value: "approve",
      idempotencyKey: randomUUID(),
    });
    await materialFact(open.id);
    expect(await appRow(open.id)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect(
      (
        await database.db
          .select()
          .from(deliberationRounds)
          .where(eq(deliberationRounds.id, open.roundId))
      )[0].status
    ).toBe("voided");
    const vote = await member.committee
      .castVote({
        roundId: open.roundId,
        packageId: open.packageId,
        value: "reject",
        idempotencyKey: randomUUID(),
      })
      .catch(caught => caught);
    const stops: string[] = workflowCauseOf(vote)?.stops ?? [];
    expect(
      stops.some(code => ["invalid_from_state", "round_not_open", "package_stale"].includes(code))
    ).toBe(true);
    expect(
      stops.filter(code => ["voter_not_present", "disclosure_required"].includes(code))
    ).toEqual([]);
    expect(
      (
        await database.db
          .select()
          .from(committeeVotes)
          .where(eq(committeeVotes.roundId, open.roundId))
      ).map(row => [row.value, row.invalidationReason])
    ).toEqual([["approve", "package_superseded"]]);
    //: رئيس الجولة ومن صوّت فيها، والمتقدم لا يُنبَّه بشيء من المداولة.
    expect(await needsRepresent(open.id)).toEqual(
      [seed.users.committee_chair, seed.users.committee_member].sort((a, b) => a - b)
    );
    for (const id of [closed.id, open.id])
      expect(await applicantNotes(id)).not.toContain("round_needs_represent");
  });
});
