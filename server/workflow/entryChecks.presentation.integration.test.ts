/**
 * فحوص دخول مرحلة اللجنة لـ T13 وT21 على MySQL حقيقية وعلى عقد بوابة العرض في server/rules/v2/gate.ts (T13 وT21)
 * presentation_gate_reachable وpresentation_gate_unreachable متعاكسان على لقطة البوابة نفسها، وnull وmode none لا يحجبان الإحالة ولا
 * يجيزان قرار عدم العرض، وتقييم v2 يقرأ preVoteScore لا totalScore. ومعها evaluation_fresh وno_decision_blockers (حواجب ملزمة ورمز
 * «قرار مطلوب» مفتوح في مخرج التقييم) وrecommended_amount_required، وIDOR حزمة T14.
 * المسار الكامل (البوابة ثم الجولة ثم المجموع النهائي) يغطيه sharedGate.integration.test.ts.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationBenefitProposals,
  applicationEvidence,
  benefitRules,
  caseStudyTasks,
  deliberationPackages,
  institutionalDecisions,
  supportApplications,
} from "../../drizzle/schema";
import { proposalHashOf } from "../domain/benefitApproval";
import type { Role } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import { TRANSITIONS, type TransitionKey } from "@shared/workflow/transitions";
import {
  resolveWorkflowConfig,
  type PresentationGateConfig,
} from "@shared/workflow/workflowConfig";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import type { LockedApplication } from "./contract";
import { ENTRY_CHECKS } from "./entryChecks";
import { insertEvaluation } from "./insertEvaluation";

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: { id, roles } as never,
  req: {} as never,
  res: {} as never,
});
const GATE: PresentationGateConfig = {
  mode: "score_reachable",
  maxVoteScore: 25,
  finalThreshold: 65,
} as PresentationGateConfig;

describeWithMysql("فحوص T13 وT21 على بوابة العرض (gate.ts) وحواجب الإحالة", () => {
  const database = useTestDatabase({ bindAppDatabase: false });
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const createApp = async (
    patch: Partial<typeof supportApplications.$inferInsert> = {}
  ): Promise<LockedApplication> => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-EC-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
      verifiedData: { fullName: "متقدم", monthlyIncome: 1000 },
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      assignedCaseWorkerId: seed.users.researcher,
      ...patch,
    });
    return reload(Number(created[0].insertId));
  };
  const reload = async (id: number): Promise<LockedApplication> => {
    const [row] = await database.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    return { ...row, axes: axesFromRow(row) };
  };
  const evaluate = (
    app: LockedApplication,
    options: {
      totalScore?: number | null;
      outputs?: unknown;
      isPreliminary?: boolean;
      dataRevision?: number;
    } = {}
  ) =>
    insertEvaluation(
      database.db as never,
      {
        applicationId: app.id,
        policyVersionId: seed.policyVersionId,
        ruleSchema: {},
        evaluation: {
          factors: [],
          totalScore: options.totalScore ?? 50,
          outcome: "eligible",
          explanation: "تقييم الدراسة",
        } as never,
        dataSnapshot: { monthlyIncome: 1000 },
        isPreliminary: options.isPreliminary ?? false,
        calculatedByUserId: seed.users.researcher,
        dataRevision: options.dataRevision ?? app.dataRevision,
        evaluatedAt: new Date(),
        changeKind: "initial",
        ...(options.outputs === undefined ? {} : { outputs: options.outputs }),
      } as never
    );
  const check = (
    key: keyof typeof ENTRY_CHECKS,
    app: LockedApplication,
    options: { input?: unknown; card?: TransitionKey; gate?: PresentationGateConfig } = {}
  ) => {
    const config = resolveWorkflowConfig(null);
    if (options.gate) config.presentationGate = options.gate;
    return database.db.transaction(tx =>
      ENTRY_CHECKS[key]({
        tx,
        app,
        axes: app.axes,
        actor: ctxFor(seed.users.researcher, ["researcher"]),
        card: TRANSITIONS[options.card ?? "refer_to_committee"],
        input: options.input ?? {},
        now: new Date(),
        config,
      })
    );
  };
  const v2Outputs = (
    preVoteScore: number | null,
    determinate = true,
    decisionRequired: unknown[] = []
  ) => ({
    schemaVersion: 2,
    eligibility: { preVoteScore, preVoteDeterminate: determinate },
    decisionRequired,
  });

  // ── بوابة العرض (gate.ts) ──

  it("score_reachable: دون الحد بعد أقصى نقاط التصويت presentation_gate_below لـ T13 ويُجيز T21، وعند الحد تمامًا يُحال ولا يُجيز T21", async () => {
    const below = await createApp();
    await evaluate(below, { totalScore: 39 });
    expect(await check("presentation_gate_reachable", below, { gate: GATE })).toMatchObject({
      ok: false,
      stops: ["presentation_gate_below"],
      message: expect.stringContaining("حد العرض"),
    });
    expect(
      await check("presentation_gate_unreachable", below, {
        gate: GATE,
        card: "record_non_presentation",
      })
    ).toEqual({ ok: true });
    const atThreshold = await createApp();
    await evaluate(atThreshold, { totalScore: 40 });
    expect(await check("presentation_gate_reachable", atThreshold, { gate: GATE })).toEqual({
      ok: true,
    });
    expect(
      await check("presentation_gate_unreachable", atThreshold, {
        gate: GATE,
        card: "record_non_presentation",
      })
    ).toMatchObject({ ok: false, stops: ["invalid_from_state"] });
  });

  it("البوابة على آخر تقييم ملتزم وحده: التقييم المبدئي لا يُحسب، وv2 يقرأ preVoteScore لا totalScore الذي قد يحمل عامل التصويت", async () => {
    const app = await createApp();
    await evaluate(app, { totalScore: 70 });
    await evaluate(app, { totalScore: 10, isPreliminary: true });
    expect(await check("presentation_gate_reachable", app, { gate: GATE })).toEqual({ ok: true });
    const v2 = await createApp();
    await evaluate(v2, { totalScore: 80, outputs: v2Outputs(30) });
    expect(await check("presentation_gate_reachable", v2, { gate: GATE })).toMatchObject({
      ok: false,
      stops: ["presentation_gate_below"],
    });
    expect(
      await check("presentation_gate_unreachable", v2, {
        gate: GATE,
        card: "record_non_presentation",
      })
    ).toEqual({ ok: true });
  });

  it("نقاط غير محسوبة (v2 غير حاسم أو بلا تقييم) أو mode none: لا تُحجب الإحالة، ولا يُجاز قرار عدم العرض بلا رقم", async () => {
    const undetermined = await createApp();
    await evaluate(undetermined, { totalScore: 5, outputs: v2Outputs(5, false) });
    const unevaluated = await createApp();
    for (const app of [undetermined, unevaluated]) {
      expect(await check("presentation_gate_reachable", app, { gate: GATE })).toEqual({ ok: true });
      expect(
        await check("presentation_gate_unreachable", app, {
          gate: GATE,
          card: "record_non_presentation",
        })
      ).toMatchObject({ ok: false, stops: ["invalid_from_state"] });
    }
    const none = await createApp();
    await evaluate(none, { totalScore: 1 });
    expect(await check("presentation_gate_reachable", none)).toEqual({ ok: true });
    expect(
      await check("presentation_gate_unreachable", none, { card: "record_non_presentation" })
    ).toMatchObject({ ok: false, stops: ["invalid_from_state"] });
  });

  // ── evaluation_fresh ──

  it("evaluation_fresh: بلا تقييم ملتزم، أو تقييم مبدئي وحده، أو dataRevision تغيّر بعده package_stale؛ وعلى المراجعة الحالية يمر", async () => {
    const app = await createApp();
    expect(await check("evaluation_fresh", app)).toMatchObject({
      ok: false,
      stops: ["package_stale"],
    });
    await evaluate(app, { isPreliminary: true });
    expect(await check("evaluation_fresh", app)).toMatchObject({
      ok: false,
      stops: ["package_stale"],
    });
    await evaluate(app);
    expect(await check("evaluation_fresh", app)).toEqual({ ok: true });
    await database.db
      .update(supportApplications)
      .set({ dataRevision: app.dataRevision + 1 })
      .where(eq(supportApplications.id, app.id));
    expect(await check("evaluation_fresh", await reload(app.id))).toMatchObject({
      ok: false,
      stops: ["package_stale"],
    });
  });

  // ── no_decision_blockers ──

  it("no_decision_blockers: مهمة ملزمة مفتوحة open_mandatory_task، ودليل معلّق evidence_pending، والمهمة غير الملزمة لا تحجب", async () => {
    const app = await createApp();
    await evaluate(app);
    expect(await check("no_decision_blockers", app)).toEqual({ ok: true });
    await database.db.insert(caseStudyTasks).values({
      applicationId: app.id,
      taskType: "follow_up",
      title: "متابعة غير ملزمة",
      instructions: "تعليمات",
      createdByUserId: seed.users.researcher,
      blocksDecision: 0,
    });
    expect(await check("no_decision_blockers", app)).toEqual({ ok: true });
    await database.db.insert(caseStudyTasks).values({
      applicationId: app.id,
      taskType: "follow_up",
      title: "زيارة ميدانية ملزمة",
      instructions: "تعليمات",
      createdByUserId: seed.users.researcher,
      blocksDecision: 1,
    });
    expect(await check("no_decision_blockers", app)).toMatchObject({
      ok: false,
      stops: ["open_mandatory_task"],
    });
    const evidence = await createApp();
    await evaluate(evidence);
    await database.db.insert(applicationEvidence).values({
      applicationId: evidence.id,
      evidenceType: "income_statement",
      title: "تعريف بالراتب",
      state: "requested",
      requestedByUserId: seed.users.researcher,
    } as never);
    expect(await check("no_decision_blockers", evidence)).toMatchObject({
      ok: false,
      stops: ["evidence_pending"],
    });
  });

  it("no_decision_blockers: رمز «قرار مطلوب» في مخرج التقييم يحجب الإحالة ما دام مفتوحًا أو غائبًا من السجل (تصرف آمن)، والمحسوم الساري لا يحجب", async () => {
    const app = await createApp();
    await evaluate(app, { outputs: v2Outputs(50, true, [{ code: "ت-ب3-مفتوح" }]) });
    expect(await check("no_decision_blockers", app)).toMatchObject({
      ok: false,
      stops: ["decision_required"],
      decisionCode: "ت-ب3-مفتوح",
    });
    const resolved = await createApp();
    await database.db.insert(institutionalDecisions).values({
      code: "ت-ب3-محسوم",
      titleAr: "بند محسوم للاختبار",
      questionAr: "سؤال",
      safeConductAr: "تصرف آمن",
      status: "resolved",
      blocksAutomation: 0,
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["committee"],
      resolutionAr: "حُسم",
      approvedByUserId: seed.users.approval_authority,
      approvedAt: new Date(Date.now() - 60_000),
      effectiveFrom: new Date(Date.now() - 60_000),
    } as never);
    await evaluate(resolved, { outputs: v2Outputs(50, true, ["ت-ب3-محسوم"]) });
    expect(await check("no_decision_blockers", resolved)).toEqual({ ok: true });
  });

  // ── recommended_amount_required ──

  it("recommended_amount_required: النمط الثابت والنسبي لا يشترطان المبلغ، وبلا قاعدة منفعة يمر (يحكمه T23)", async () => {
    const app = await createApp();
    await evaluate(app);
    expect(await check("recommended_amount_required", app)).toEqual({ ok: true });
    expect(
      await check("recommended_amount_required", app, { input: { recommendedAmount: "500.00" } })
    ).toEqual({ ok: true });
  });

  // ── T25 ──

  /** اقتراح مكتوب مباشرة بحالة «قيد الاعتماد» على قاعدة منفعة للنسخة، ببصمته المحسوبة كما يحسبها T23. */
  const writeProposal = async (
    app: LockedApplication,
    values: {
      proposedAmount: string;
      disbursementConditions?: string[] | null;
      pendingDecisionCode?: string | null;
      pendingDecisionCodes?: string[] | null;
    }
  ) => {
    const [rule] = await database.db
      .select({ id: benefitRules.id })
      .from(benefitRules)
      .where(eq(benefitRules.policyVersionId, seed.policyVersionId))
      .limit(1);
    const ruleId =
      rule?.id ??
      Number(
        (
          await database.db.insert(benefitRules).values({
            policyVersionId: seed.policyVersionId,
            benefitType: "caseworker_proposal",
            capAmount: "30000.00",
            formulaSchema: { kind: "caseworker_proposal" },
            recipientType: "service_provider",
            recipientVerificationRequired: 1,
            dualApprovalRequired: 1,
          })
        )[0].insertId
      );
    const rationale = "مبرر الاقتراح بعد قرار اللجنة";
    const proposalHash = proposalHashOf({
      applicationId: app.id,
      decisionId: null,
      packageId: null,
      proposedAmount: values.proposedAmount,
      recipientType: "service_provider",
      rationale,
      ...(values.disbursementConditions?.length
        ? { disbursementConditions: values.disbursementConditions }
        : {}),
    });
    const created = await database.db.insert(applicationBenefitProposals).values({
      applicationId: app.id,
      policyVersionId: seed.policyVersionId,
      benefitRuleId: ruleId,
      proposedAmount: values.proposedAmount,
      status: "approved",
      rationale,
      createdByUserId: seed.users.researcher,
      reviewedByUserId: seed.users.committee_chair,
      reviewedAt: new Date(),
      proposalHash,
      disbursementConditions: values.disbursementConditions ?? null,
      pendingDecisionCode: values.pendingDecisionCode ?? null,
      pendingDecisionCodes: values.pendingDecisionCodes ?? null,
    });
    return { proposalId: Number(created[0].insertId), proposalHash };
  };
  /** بند سجل حاجب (كما في البذرة) ثم إفراج الإدارة عنه بـ setBlocking = 0، بلا حسم. */
  const registerBlocking = async (code: string, status: "open" | "pending_confirmation") => {
    const [existing] = await database.db
      .select({ id: institutionalDecisions.id })
      .from(institutionalDecisions)
      .where(eq(institutionalDecisions.code, code))
      .limit(1);
    if (existing)
      await database.db
        .update(institutionalDecisions)
        .set({ status, blocksAutomation: 1 })
        .where(eq(institutionalDecisions.code, code));
    else
      await database.db.insert(institutionalDecisions).values({
        code,
        titleAr: `بند ${code}`,
        questionAr: "سؤال",
        safeConductAr: "تصرف آمن",
        status,
        blocksAutomation: 1,
        ownerLabel: "مسؤول السياسة",
        sourceRef: "اختبار",
        affectedAreas: ["nafaqa.amount"],
      });
  };
  const release = (code: string) =>
    database.db
      .update(institutionalDecisions)
      .set({ blocksAutomation: 0 })
      .where(eq(institutionalDecisions.code, code));

  it("T25 يقرأ شروط الصرف المحفوظة في بصمة الاقتراح", async () => {
    const app = await createApp();
    const withConditions = await writeProposal(app, {
      proposedAmount: "15000.00",
      disbursementConditions: ["مساهمة خارجية موثقة بمبلغ 4,700", "خطة التنفيذ معتمدة من المنفذ"],
    });
    expect(
      await check("proposal_hash_matches", app, { card: "approve_benefit", input: withConditions })
    ).toEqual({ ok: true });
    // البصمة المعروضة بلا الشروط لا تطابق المحفوظ: تغيّر الاقتراح عمّا عُرض.
    const shownWithout = proposalHashOf({
      applicationId: app.id,
      decisionId: null,
      packageId: null,
      proposedAmount: "15000.00",
      recipientType: "service_provider",
      rationale: "مبرر الاقتراح بعد قرار اللجنة",
    });
    expect(
      await check("proposal_hash_matches", app, {
        card: "approve_benefit",
        input: { proposalId: withConditions.proposalId, proposalHash: shownWithout },
      })
    ).toMatchObject({ ok: false, stops: ["package_stale"] });
  });

  it("T25 يفحص كل الرموز: nafaqa-minimum-amount ثم nafaqa-multiplier، كلٌّ حتى إفراج الإدارة عنه", async () => {
    await registerBlocking("nafaqa-minimum-amount", "pending_confirmation");
    await registerBlocking("nafaqa-multiplier", "open");
    const app = await createApp();
    const proposal = await writeProposal(app, {
      proposedAmount: "1260.00",
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
    });
    expect(
      await check("pending_decision_not_blocking", app, {
        card: "approve_benefit",
        input: proposal,
      })
    ).toMatchObject({
      ok: false,
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
      message: "لا يُعتمد هذا المبلغ قبل حسم أقل مبلغ للنفقة في سجل القرارات أو إفراج الإدارة عنه.",
    });
    await release("nafaqa-minimum-amount");
    expect(
      await check("pending_decision_not_blocking", app, {
        card: "approve_benefit",
        input: proposal,
      })
    ).toMatchObject({
      ok: false,
      stops: ["decision_required"],
      decisionCode: "nafaqa-multiplier",
      message: "لا يُعتمد مبلغ يتوقف على العدد المضروب في النفقة قبل حسمه أو إفراج الإدارة عنه.",
    });
    await release("nafaqa-multiplier");
    expect(
      await check("pending_decision_not_blocking", app, {
        card: "approve_benefit",
        input: proposal,
      })
    ).toEqual({ ok: true });
    // الصف القديم برمز واحد بلا pendingDecisionCodes يُفحص كما كان.
    await registerBlocking("nafaqa-minimum-amount", "pending_confirmation");
    const legacy = await writeProposal(await createApp(), {
      proposedAmount: "1260.00",
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
    const legacyApp = await reload(
      (
        await database.db
          .select({ applicationId: applicationBenefitProposals.applicationId })
          .from(applicationBenefitProposals)
          .where(eq(applicationBenefitProposals.id, legacy.proposalId))
      )[0].applicationId
    );
    expect(
      await check("pending_decision_not_blocking", legacyApp, {
        card: "approve_benefit",
        input: legacy,
      })
    ).toMatchObject({ ok: false, decisionCode: "nafaqa-minimum-amount" });
  });

  // ── IDOR حزمة T14 ──

  it("حزمة T14 من المدخل تُحمَّل في الخادم: حزمة طلب آخر FORBIDDEN، وغير الموجودة package_stale", async () => {
    const mine = await createApp();
    const other = await createApp();
    const evaluation = await evaluate(other);
    const created = await database.db.insert(deliberationPackages).values({
      applicationId: other.id,
      policyVersionId: seed.policyVersionId,
      evaluationId: (evaluation as { id: number }).id,
      dataRevision: other.dataRevision,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: "توصية الباحث بعرض الحالة على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      recipientSummary: { type: "applicant" },
      contentHash: "0".repeat(64),
    });
    const foreign = Number(created[0].insertId);
    await expect(
      check("latest_package_not_superseded", mine, {
        card: "open_voting",
        input: { packageId: foreign },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await check("package_data_revision_matches", mine, {
        card: "open_voting",
        input: { packageId: 999_999 },
      })
    ).toMatchObject({ ok: false, stops: ["package_stale"] });
  });
});
