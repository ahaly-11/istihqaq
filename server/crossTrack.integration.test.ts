/**
 * الاختبار المتقاطع: يمرّ طلب نفقة وترميم كامل بالإجراءات الحقيقية وحدها على MySQL حقيقية، و«الأسرة والسقف» مفعّلة بالقيمة الثابتة:
 *   - لا مثبّتات: لا يُكتب مخرج تقييم (outputs) ولا قرار بند ولا صف أسرة أو فرد ولا itemsSummary ولا التزام مباشرة. المحرك يحسب المبلغ
 *     في T12، والإحالة T13 تجمّد البنود والأسرة، والجولة T14-T16 بالأصوات، والقرار T20، وقرار البنود، ثم T23-T25 وفحوص السقف،
 *     ثم سلسلة التتبع.
 *   - لا تجاوز للميزة: لا withWorkflowFeaturesForTest. والإعداد وحده مباشر: صف الطلب المقدَّم، ومحتوى نسخة البذرة من القالب
 *     المنشور (policyTemplatesV2) وقاعدة منفعتها (upsertRule للمسودات وحدها)، وعضويات اللجنة، وبذور سجل القرارات.
 * ما يرسب لو أُزيل كود أحد الأجزاء:
 *   - المحرك والجداول: لا amount في التقييم، فلا يظهر 2,700 ولا 1,100 في الحزمة.
 *   - الخطة والختم: لا ختم لاقتراح 1,000 من جدولي 1,500، ولا معروض = مجموع البنود المقررة، ولا شروط صرف في البصمة.
 *   - الأسرة والبنود والسقف: لا linkHousehold ولا upsertItem ولا T18 بسبب items، ولا cap_exceeded في T23.
 *   - قرار البنود: لا committee.decideItems، فلا معروض للجنة ضمن السقف.
 *   - التتبع: لا audit.traceChain ولا حلقات item_decision وcommitment.
 *   - التفعيل: WORKFLOW_ACTIVE_FEATURES = [] لا يرفض ولا T29، ولا cap_scope_unresolved.
 * ومعها التدفق القديم في البذور (قاعدة ثابتة بسقف) بعد التفعيل.
 * للتحقق من حساسية الاختبار: أرجع مؤقتًا أحد الملفات (evaluate.ts، وbenefitProposal.ts مع benefitApproval.ts، وcapAggregation.ts
 * وcommittee.ts، وaudit.ts، وtransitions.ts) إلى HEAD ثم أعده تمامًا: يرسب في كل حالة.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import { WORKFLOW_ACTIVE_FEATURES } from "@shared/workflow/transitions";
import {
  applicationBenefitProposals,
  applicationEvaluations,
  applicationEvents,
  benefitCommitments,
  committeeMemberships,
  committees,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  supportApplications,
} from "../drizzle/schema";
import { seedDecisionRegister } from "../scripts/seed-decision-register";
import { REFERENCE_CASES } from "@shared/fixtures/programs/scoringPrograms";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "./rulesEngine";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "./test/db";
import {
  decisionFixture,
  registerBeforeResolution,
} from "./routers/applicationFlow.decision.support";
import { BELOW_MINIMUM_GATE_MESSAGE } from "./rules/v2/gate";
import { activeWorkflowFeatures } from "./workflow/featureFlags";
import { workflowCauseOf } from "./workflow/contract";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("./storage", () => storage);
vi.setConfig({ testTimeout: 300_000 });

type Caller = Record<string, Record<string, (input?: unknown) => Promise<any>>>;
const key = () => randomUUID();
const context = (id: number, roles: Role[]): TrpcContext => {
  const now = new Date();
  return {
    user: {
      id,
      openId: `w4x-${id}`,
      name: "موظف",
      email: null,
      loginMethod: "password",
      role: "staff",
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  } as TrpcContext;
};
const RECOMMENDATION = "توصية الباحث: درست الحالة وتحققت من البيانات، وأوصي بعرضها على اللجنة.";
const RATIONALE = "اقتراح منفعة بحسب قاعدة النسخة بعد قرار اللجنة.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";
const APPROVAL_REASON = "استوفت الحالة شروط البرنامج بحسب تقييم اللجنة وتصويتها.";
const ITEM_REASON = "قرار اللجنة في هذا البند بعد المداولة والتحقق من مستنداته.";
const caseData = (code: string) => ({
  fullName: "متقدم",
  ...REFERENCE_CASES.find(item => item.code === code)!.data,
});
/** أرقام هوية صالحة (عشرة أرقام تبدأ بـ 1 أو 2)، لكل أسرة رأس مختلف. */
const NID = { first: "1023456789", second: "1098765432", third: "2034567891" } as const;
const riyadhDay = (offsetDays = 0) =>
  new Date(Date.now() + 3 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

describeWithMysql("الاختبار المتقاطع: المسارات الحقيقية بلا مثبّتات وبلا تجاوز للميزة", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const caller = (id: number, roles: Role[]) =>
    appRouter.createCaller(context(id, roles)) as unknown as Caller;
  const researcher = () => caller(seed.users.researcher, ["researcher"]);
  const chair = () => caller(seed.users.committee_chair, ["committee_chair"]);
  const member = () => caller(seed.users.committee_member, ["committee_member"]);
  const reviewer = () => caller(seed.users.chair2, ["committee_chair"]);
  const authority = () => caller(seed.users.approval_authority, ["approval_authority"]);
  const register = () => caller(seed.users.authority2, ["approval_authority"]);
  const auditor = () => caller(seed.users.auditor, ["auditor"]);
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error, "يُتوقع رفض").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      ...(workflowCauseOf(error) ?? {}),
    };
  };

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    await seedDecisionRegister(t.db);
    const committeeId = (
      await t.db.select({ id: committees.id }).from(committees).where(eq(committees.code, "main"))
    )[0].id;
    const since = new Date(Date.now() - 60_000);
    await t.db.insert(committeeMemberships).values(
      (
        [
          [seed.users.committee_chair, "chair"],
          [seed.users.committee_member, "member"],
        ] as const
      ).map(([userId, memberRole]) => ({
        committeeId,
        userId,
        memberRole,
        effectiveFrom: since,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: since,
        activeKey: `${committeeId}:${userId}`,
      }))
    );
  });

  /** طلب مقدَّم قيد الدراسة بنسخة البذرة (كما في sharedGate وcasework.household)، ورقم هوية رأسه في بيانات المتقدم إن أُعطي. */
  async function submitted(data: Record<string, unknown>, nationalId?: string) {
    const since = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `FLOW-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { ...data, ...(nationalId ? { nationalId } : {}) },
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      submittedAt: since,
      versionPinnedAt: since,
      versionReferenceDate: since,
      versionSelectionRule: "submitted_at",
    });
    return Number(created[0].insertId);
  }
  /** T12 بالمحرك ثم T13 بالإحالة (الحزمة تجمّد البنود والأسرة ومخرجات التقييم). */
  async function referred(id: number, recommendedAmount?: number) {
    await researcher().casework.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث بعد قراءة السياسة وبيانات الأسرة والبنود.",
      idempotencyKey: key(),
    });
    const result = await researcher().casework.referToCommittee({
      applicationId: id,
      recommendationText: RECOMMENDATION,
      ...(recommendedAmount !== undefined ? { recommendedAmount } : {}),
      idempotencyKey: key(),
    });
    return result.packageId as number;
  }
  /** T14 فتح الجولة، ثم الحضور والإفصاح (T15). */
  async function opened(id: number, packageId: number) {
    const round = await chair().committee.openRound({
      applicationId: id,
      packageId,
      idempotencyKey: key(),
    });
    for (const userId of [seed.users.committee_chair, seed.users.committee_member])
      await chair().committee.recordAttendance({
        roundId: round.roundId,
        userId,
        attendance: "present",
        idempotencyKey: key(),
      });
    for (const voter of [chair(), member()])
      await voter.committee.disclose({
        roundId: round.roundId,
        conflict: false,
        idempotencyKey: key(),
      });
    return round.roundId as number;
  }
  /** الأصوات بالإجماع ثم الإغلاق (T16) ثم القرار بالاعتماد (T20). */
  async function decided(id: number, packageId: number, roundId: number) {
    for (const voter of [chair(), member()])
      await voter.committee.castVote({
        roundId,
        packageId,
        value: "approve",
        idempotencyKey: key(),
      });
    const closed = await chair().committee.closeRound({ roundId, idempotencyKey: key() });
    expect(closed.category).toBe("unanimous");
    await chair().applications.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار الرئيس بحسب نتيجة الجولة بالإجماع.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
    return roundId;
  }
  async function throughDecision(id: number, recommendedAmount?: number) {
    const packageId = await referred(id, recommendedAmount);
    return { packageId, roundId: await decided(id, packageId, await opened(id, packageId)) };
  }
  const propose = (applicationId: number, extra: Record<string, unknown> = {}) =>
    researcher().benefits.propose({
      applicationId,
      rationale: RATIONALE,
      idempotencyKey: key(),
      ...extra,
    });
  const review = (proposalId: number) =>
    reviewer().benefits.reviewProposal({
      proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
  const approve = (proposalId: number, proposalHash: string) =>
    authority().benefits.recordApproval({
      proposalId,
      proposalHash,
      note: NOTE,
      idempotencyKey: key(),
    });
  const proposalRow = async (proposalId: number) =>
    (
      await t.db
        .select()
        .from(applicationBenefitProposals)
        .where(eq(applicationBenefitProposals.id, proposalId))
    )[0]!;
  const proposedEvent = async (applicationId: number) =>
    (
      await t.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, applicationId),
            eq(applicationEvents.eventType, "benefit_proposed")
          )
        )
        .orderBy(desc(applicationEvents.id))
    )[0]!;
  const latestEvaluation = async (id: number) =>
    (
      await t.db
        .select()
        .from(applicationEvaluations)
        .where(
          and(
            eq(applicationEvaluations.applicationId, id),
            eq(applicationEvaluations.isPreliminary, 0)
          )
        )
        .orderBy(desc(applicationEvaluations.id))
        .limit(1)
    )[0]!;
  const commitmentsOf = (applicationId: number) =>
    t.db
      .select({
        status: benefitCommitments.status,
        amount: benefitCommitments.amount,
        householdId: benefitCommitments.householdId,
        source: benefitCommitments.source,
      })
      .from(benefitCommitments)
      .where(eq(benefitCommitments.applicationId, applicationId))
      .orderBy(asc(benefitCommitments.id));
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;

  it("الميزة مفعّلة بالقيمة الثابتة لا بتجاوز", () => {
    expect(WORKFLOW_ACTIVE_FEATURES).toContain("household_caps");
    expect(activeWorkflowFeatures()).toBe(WORKFLOW_ACTIVE_FEATURES);
  });

  it("بقالب البرنامج الافتراضي بعد حسم nafaqa-minimum-amount وnafaqa-multiplier: المحرك ثم T13 ثم T25: 2,700 و1,500 «اعتماد عادي» بلا رمز مقبولان؛ و1,100 دون الحد الأدنى «لا تستحق» فترفض T13 إحالته (presentation_gate_below) ويسجّل الرئيس عدم العرض (T21)؛ واقتراح 1,000 من جدولي 1,500 يرفضه T23 (amount_below_minimum)؛ وأسرة أولادها أقل من معاليها بلا nafaqa-multiplier فيُقبل T25", async () => {
    // محتوى النسخة من القالب المنشور وقاعدة النفقة الجدولية بلا سقف (لا سقف للنفقة)، باعتماد واحد.
    await t.db
      .update(criteriaPolicyVersions)
      .set({
        ruleSchema: policyTemplatesV2.nafaqa,
        workflowSchema: policyTemplateWorkflowsV2.nafaqa,
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await fx.benefitRule({
      benefitType: "table_lookup",
      period: "monthly",
      fixedAmount: null,
      capAmount: null,
      dualApprovalRequired: 0,
      formulaSchema: { kind: "table_lookup" },
    });

    const standard = await submitted(caseData("five-dependents-nafaqa"));
    const aboveMinimum = await submitted(caseData("above-minimum"));
    const low = await submitted(caseData("below-minimum"));
    for (const id of [standard, aboveMinimum]) await throughDecision(id);

    // 1,100 دون الحد: المحرك يحسبه ظاهرًا بلا رفع، والبوابة تمنع الإحالة أيًا كانت النقاط (54 + 25 تبلغ 65، والمبلغ 5 × 220 = 1,100)، والرئيس يسجّل عدم العرض بسببه.
    await researcher().casework.applyPolicyFacts({
      applicationId: low,
      note: "رأي الباحث بعد قراءة السياسة وبيانات الأسرة والبنود.",
      idempotencyKey: key(),
    });
    expect((await latestEvaluation(low)).outputs).toMatchObject({
      amount: {
        tableAmount: "1100.00",
        approvalTier: null,
        decisionCodes: [],
        belowMinimum: true,
        minimumAmount: "1200.00",
      },
    });
    expect(
      await failure(
        researcher().casework.referToCommittee({
          applicationId: low,
          recommendationText: RECOMMENDATION,
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ stops: ["presentation_gate_below"], message: BELOW_MINIMUM_GATE_MESSAGE });
    expect(
      await t.db
        .select()
        .from(deliberationPackages)
        .where(eq(deliberationPackages.applicationId, low))
    ).toEqual([]);
    await expect(
      chair().applications.decisionContext({ applicationId: low })
    ).resolves.toMatchObject({
      roundId: null,
      presentationGateReachable: false,
      belowMinimum: { tableAmount: "1100.00", minimumAmount: "1200.00" },
    });
    const nonPresented = await chair().applications.decide({
      applicationId: low,
      result: "ineligible",
      decisionReason:
        "مبلغ النفقة حسب الجدول 1,100 دون أقل مبلغ للنفقة 1,200، فلا تستحق الأسرة النفقة ولا يُعرض الطلب.",
      applicantReasonAr: "لا تستحق أسرتك النفقة لأن مبلغها حسب جدول المعيار دون أقل مبلغ للنفقة.",
      idempotencyKey: key(),
    });
    expect(nonPresented).toMatchObject({
      transition: "record_non_presentation",
      axes: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
    });

    // 2,700: «اعتماد عادي» بلا رمز ولا ملاحظة في الحزمة، ويُعتمد.
    expect((await latestEvaluation(standard)).outputs).toMatchObject({
      amount: {
        tableAmount: "2700.00",
        approvalTier: "standard",
        decisionCodes: [],
        minimumAmount: "1200.00",
      },
    });
    const [standardRound] = await t.db
      .select({ id: deliberationRounds.id })
      .from(deliberationRounds)
      .where(eq(deliberationRounds.applicationId, standard));
    const standardPackage = await member().committee.package({ roundId: standardRound.id });
    expect(standardPackage.package.amount).toMatchObject({
      tableAmount: "2700.00",
      approvalTier: "standard",
      decisionCodes: [],
    });
    expect(standardPackage.package.amount.notes).not.toContainEqual({
      code: "nafaqa-minimum-amount",
      blocking: false,
    });
    const tableProposal = await propose(standard);
    expect(await proposalRow(tableProposal.proposalId)).toMatchObject({
      proposedAmount: "2700.00",
      pendingDecisionCodes: [],
    });
    expect((await proposedEvent(standard)).metadata).toMatchObject({ approvalTier: "standard" });
    await review(tableProposal.proposalId);
    await expect(
      approve(tableProposal.proposalId, tableProposal.proposalHash)
    ).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });

    // 1,500: اقتراح 1,000 دون الحد مرفوض (المستوى من المبلغ المقترح)، والجدولي «عادي» يُعتمد.
    expect((await latestEvaluation(aboveMinimum)).outputs).toMatchObject({
      amount: { tableAmount: "1500.00", approvalTier: "standard", decisionCodes: [] },
    });
    expect(await failure(propose(aboveMinimum, { proposedAmount: 1000 }))).toMatchObject({
      stops: ["amount_below_minimum"],
    });
    const aboveMinimumProposal = await propose(aboveMinimum);
    expect(await proposalRow(aboveMinimumProposal.proposalId)).toMatchObject({
      proposedAmount: "1500.00",
      pendingDecisionCodes: [],
    });
    await review(aboveMinimumProposal.proposalId);
    await expect(
      approve(aboveMinimumProposal.proposalId, aboveMinimumProposal.proposalHash)
    ).resolves.toMatchObject({
      complete: true,
    });

    // محسوم (المضروب كل المعالين): أسرة فيها خمسة معالين منهم ثلاثة أولاد لا تحجب المبلغ.
    const mismatch = await submitted(caseData("five-dependents-nafaqa"), NID.first);
    const { householdId } = await researcher().casework.linkHousehold({
      applicationId: mismatch,
      idempotencyKey: key(),
    });
    for (const [relation, isChild] of [
      ["child", true],
      ["child", true],
      ["child", true],
      ["parent", false],
      ["parent", false],
    ] as const) {
      await researcher().casework.upsertHouseholdMember({
        applicationId: mismatch,
        relation,
        isDependent: true,
        isChild,
        healthCondition: "healthy",
        effectiveFrom: riyadhDay(-1),
        idempotencyKey: key(),
      });
    }
    await throughDecision(mismatch);
    expect((await latestEvaluation(mismatch)).outputs).toMatchObject({
      amount: {
        tableAmount: "2700.00",
        decisionCodes: [],
        multiplier: {
          concept: "dependents",
          count: 5,
          household: { dependentsCount: 5, childrenCount: 3 },
        },
      },
    });
    const mismatchProposal = await propose(mismatch);
    expect(await proposalRow(mismatchProposal.proposalId)).toMatchObject({
      pendingDecisionCodes: [],
    });
    expect(await commitmentsOf(mismatch)).toEqual([
      { status: "pending_approval", amount: "2700.00", householdId, source: "workflow" },
    ]);
    await review(mismatchProposal.proposalId);
    await expect(
      approve(mismatchProposal.proposalId, mismatchProposal.proposalHash)
    ).resolves.toMatchObject({
      complete: true,
    });
  });

  it("نسخة بلا حد أدنى (سلوك nafaqa-minimum-amount وnafaqa-multiplier المعلّق) وسجل قبل المحرك ثم T13 ثم T25: 1,100 بـ nafaqa-minimum-amount مرفوض ثم مقبول بعد setBlocking، و2,700 higher مقبول، و1,000 من جدولي 1,500 محجوز، وملاحظة nafaqa-minimum-amount في committee.package؛ وأسرة أولادها أقل من معاليها تعطي nafaqa-multiplier فيُرفض T25", async () => {
    // قالب النفقة المنشور بمعاملات مبلغ نسخة بلا حد أدنى (العتبة 1,200 «اعتماد أعلى» والمضروب بعنوان الجدول)، وقاعدة النفقة الجدولية بلا
    // سقف باعتماد واحد. والسجل قبل الحسم (بانتظار التأكيد مفتوح، وكلاهما حاجب)، فالآلية نفسها مختبرة كما كانت.
    await t.db
      .update(criteriaPolicyVersions)
      .set({
        ruleSchema: {
          ...policyTemplatesV2.nafaqa,
          amountPolicy: { higherTierAbove: 1200, multiplierConcept: "dependents" },
        },
        workflowSchema: policyTemplateWorkflowsV2.nafaqa,
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await fx.benefitRule({
      benefitType: "table_lookup",
      period: "monthly",
      fixedAmount: null,
      capAmount: null,
      dualApprovalRequired: 0,
      formulaSchema: { kind: "table_lookup" },
    });
    await registerBeforeResolution(t.db, "nafaqa-minimum-amount", "nafaqa-multiplier");

    const higher = await submitted(caseData("five-dependents-nafaqa"));
    const low = await submitted(caseData("below-minimum"));
    const aboveMinimum = await submitted(caseData("above-minimum"));
    for (const id of [higher, low, aboveMinimum]) await throughDecision(id);
    // المحرك حسب المبلغ في T12، والحزمة جمّدته (T13).
    expect((await latestEvaluation(low)).outputs).toMatchObject({
      amount: {
        tableAmount: "1100.00",
        approvalTier: "standard",
        decisionCodes: ["nafaqa-minimum-amount"],
      },
    });
    const [lowPackage] = await t.db
      .select()
      .from(deliberationPackages)
      .where(eq(deliberationPackages.applicationId, low));
    expect(lowPackage.tableAmount).toBe("1100.00");

    // ملاحظة في عرض الحزمة لعضو الجولة.
    const [lowRound] = await t.db
      .select({ id: deliberationRounds.id })
      .from(deliberationRounds)
      .where(eq(deliberationRounds.applicationId, low));
    const pkgView = await member().committee.package({ roundId: lowRound.id });
    expect(pkgView.package.amount).toMatchObject({
      tableAmount: "1100.00",
      approvalTier: "standard",
      decisionCodes: ["nafaqa-minimum-amount"],
    });
    expect(pkgView.package.amount.notes).toEqual(
      expect.arrayContaining([{ code: "nafaqa-minimum-amount", blocking: false }])
    );

    // 2,700 higher: يُختم بلا ويُعتمد.
    const tableProposal = await propose(higher);
    expect(await proposalRow(tableProposal.proposalId)).toMatchObject({
      proposedAmount: "2700.00",
      pendingDecisionCodes: [],
    });
    expect((await proposedEvent(higher)).metadata).toMatchObject({ approvalTier: "higher" });
    await review(tableProposal.proposalId);
    await expect(
      approve(tableProposal.proposalId, tableProposal.proposalHash)
    ).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });

    // 1,100: T25 مرفوض decision_required.
    const lowProposal = await propose(low);
    expect(await proposalRow(lowProposal.proposalId)).toMatchObject({
      proposedAmount: "1100.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
    });
    await review(lowProposal.proposalId);
    expect(await failure(approve(lowProposal.proposalId, lowProposal.proposalHash))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });

    // اقتراح 1,000 من جدولي 1,500 (higher بلا رمز) يُختم standard من المبلغ المقترح، فيُحجز.
    expect((await latestEvaluation(aboveMinimum)).outputs).toMatchObject({
      amount: { tableAmount: "1500.00", approvalTier: "higher", decisionCodes: [] },
    });
    const partialProposal = await propose(aboveMinimum, { proposedAmount: 1000 });
    expect(await proposalRow(partialProposal.proposalId)).toMatchObject({
      proposedAmount: "1000.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
    expect((await proposedEvent(aboveMinimum)).metadata).toMatchObject({
      approvalTier: "standard",
    });
    await review(partialProposal.proposalId);
    expect(
      await failure(approve(partialProposal.proposalId, partialProposal.proposalHash))
    ).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });

    // الإفراج الإداري المعلن ثم القبول، والملاحظة تبقى في الحزمة.
    await register().decisionRegister.setBlocking({
      code: "nafaqa-minimum-amount",
      blocksAutomation: false,
      reason: "مسار دراسة بشرية معلن حتى الحسم.",
    });
    await expect(approve(lowProposal.proposalId, lowProposal.proposalHash)).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });
    await expect(
      approve(partialProposal.proposalId, partialProposal.proposalHash)
    ).resolves.toMatchObject({
      complete: true,
    });
    expect(
      (await member().committee.package({ roundId: lowRound.id })).package.amount.notes
    ).toEqual(expect.arrayContaining([{ code: "nafaqa-minimum-amount", blocking: false }]));

    // أسرة فيها خمسة معالين منهم ثلاثة أولاد، والمعالون في البيانات خمسة، ثم T12 بالمحرك.
    const mismatch = await submitted(caseData("five-dependents-nafaqa"), NID.first);
    const { householdId } = await researcher().casework.linkHousehold({
      applicationId: mismatch,
      idempotencyKey: key(),
    });
    for (const [relation, isChild] of [
      ["child", true],
      ["child", true],
      ["child", true],
      ["parent", false],
      ["parent", false],
    ] as const) {
      await researcher().casework.upsertHouseholdMember({
        applicationId: mismatch,
        relation,
        isDependent: true,
        isChild,
        healthCondition: "healthy",
        effectiveFrom: riyadhDay(-1),
        idempotencyKey: key(),
      });
    }
    await throughDecision(mismatch);
    expect((await latestEvaluation(mismatch)).outputs).toMatchObject({
      amount: {
        tableAmount: "2700.00",
        decisionCodes: ["nafaqa-multiplier"],
        multiplier: { household: { dependentsCount: 5, childrenCount: 3 } },
      },
    });
    const mismatchProposal = await propose(mismatch);
    expect(await proposalRow(mismatchProposal.proposalId)).toMatchObject({
      pendingDecisionCodes: ["nafaqa-multiplier"],
    });
    expect(await commitmentsOf(mismatch)).toEqual([
      { status: "pending_approval", amount: "2700.00", householdId, source: "workflow" },
    ]);
    await review(mismatchProposal.proposalId);
    expect(
      await failure(approve(mismatchProposal.proposalId, mismatchProposal.proposalHash))
    ).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "nafaqa-multiplier",
    });
  });

  it("البنود ثم قرار البنود ثم T23 ثم cap_check ثم التتبع: تعديل بند في جولة مفتوحة T18 والجولة ملغاة، وقرار البنود بـ 11,900 (15,000 فوق عرض السعر مرفوض)، والمعروض ≤ ما صوّتت عليه اللجنة، ومجموع البنود cap_exceeded، وشروط صرف من T23 إلى T25 بلا package_stale، وT29 cap_not_exceeded عبر المنفّذ", async () => {
    // قالب للترميم: مبلغ تقرره اللجنة ضمن سقف 15,000، والمستلم المنفذ، باعتماد واحد.
    await fx.benefitRule({
      benefitType: "committee_amount_within_cap",
      fixedAmount: null,
      capAmount: "15000.00",
      dualApprovalRequired: 0,
      recipientType: "service_provider",
      formulaSchema: { kind: "committee_amount_within_cap" },
    });
    // قرار اللجنة بالإجماع (25 نقطة): الدخل 2500 (20) + المعالون 4 (10) + العمر 45 (7) + ملك (0) + إعاقة (10) = 47، ومع الإجماع 72 ≥ 65 (مؤهل حسابيًا؛ بلا الإعاقة 62).
    const data = {
      fullName: "متقدم",
      monthlyIncome: 2500,
      dependents: 4,
      age: 45,
      housingOwnership: "owned",
      healthStatus: "disability",
    };

    // ── الطلب X (أسرة الرأس الأول): بند ترميم بتقدير 16,400 وعرض 13,100، ثم جولة مفتوحة.
    const x = await submitted(data, NID.first);
    const { householdId } = await researcher().casework.linkHousehold({
      applicationId: x,
      idempotencyKey: key(),
    });
    const repair = await researcher().casework.upsertItem({
      applicationId: x,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      estimatedAmount: 16400,
      quotedAmount: 13100,
      idempotencyKey: key(),
    });
    const firstPackage = await referred(x, 15000);
    const voidedRound = await opened(x, firstPackage);
    // عرض سعر جديد 11,900 أثناء الجولة المفتوحة تغيير جوهري بسبب items، فيجري T18 والجولة ملغاة.
    await researcher().casework.upsertItem({
      applicationId: x,
      itemId: repair.itemId,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      estimatedAmount: 16400,
      quotedAmount: 11900,
      idempotencyKey: key(),
    });
    expect(await appRow(x)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect(
      (
        await t.db.select().from(deliberationRounds).where(eq(deliberationRounds.id, voidedRound))
      )[0].status
    ).toBe("voided");
    const invalidated = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, x),
          eq(applicationEvents.eventType, "package_invalidated")
        )
      );
    expect(
      invalidated.flatMap(event => (event.metadata as { reasons?: string[] }).reasons ?? [])
    ).toContain("items");

    // إعادة العرض: الحزمة الجديدة تجمّد البند بعرضه الجديد وأعداد الأسرة.
    const { packageId: xPackage, roundId: xRound } = await throughDecision(x, 15000);
    const [frozen] = await t.db
      .select()
      .from(deliberationPackages)
      .where(eq(deliberationPackages.id, xPackage));
    expect(frozen.itemsSummary).toEqual([
      expect.objectContaining({
        id: repair.itemId,
        estimatedAmount: "16400.00",
        quotedAmount: "11900.00",
      }),
    ]);
    expect(frozen.householdSummary).toEqual({
      membersCount: 1,
      dependentsCount: 0,
      childrenCount: 0,
    });

    // 15,000 فوق عرض السعر مرفوض، و11,900 مقبول (قرار البنود لرئيس جولة القرار الساري).
    expect(
      await failure(
        chair().committee.decideItems({
          roundId: xRound,
          items: [
            {
              itemId: repair.itemId,
              decision: "approved",
              approvedAmount: 15000,
              reasonAr: ITEM_REASON,
            },
          ],
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ stops: ["amount_exceeds_presented"] });
    await expect(
      chair().committee.decideItems({
        roundId: xRound,
        items: [
          {
            itemId: repair.itemId,
            decision: "approved",
            approvedAmount: 11900,
            reasonAr: ITEM_REASON,
          },
        ],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ approvedTotal: "11900.00" });

    // المعروض = min(مجموع البنود المقررة 11,900، الموصى به 15,000)، فلا يتجاوز الاقتراح ما قررته اللجنة.
    expect(await failure(propose(x, { proposedAmount: 11901 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
    });
    // شروط صرف تُحفظ في البصمة من T23 وتمر بـ T24 ثم T25 بلا package_stale.
    const conditions = ["مساهمة خارجية موثقة قبل الصرف", "خطة تنفيذ موقعة من المنفذ"];
    const px = await propose(x, { proposedAmount: 11900, disbursementConditions: conditions });
    expect(await proposalRow(px.proposalId)).toMatchObject({
      proposedAmount: "11900.00",
      disbursementConditions: conditions,
    });
    expect(await commitmentsOf(x)).toEqual([
      { status: "pending_approval", amount: "11900.00", householdId, source: "workflow" },
    ]);

    // طلب ثانٍ للأسرة نفسها (الرأس نفسه) في المنتج نفسه، بند مقرر بـ 3,750: 11,900 + 3,750 > 15,000 فـ cap_exceeded في T23.
    const w = await submitted(data, NID.first);
    expect(
      (await researcher().casework.linkHousehold({ applicationId: w, idempotencyKey: key() }))
        .householdId
    ).toBe(householdId);
    const wItem = await researcher().casework.upsertItem({
      applicationId: w,
      itemType: "appliance",
      description: "ثلاجة منزلية",
      quotedAmount: 3750,
      idempotencyKey: key(),
    });
    const { roundId: wRound } = await throughDecision(w, 3750);
    await chair().committee.decideItems({
      roundId: wRound,
      items: [
        { itemId: wItem.itemId, decision: "approved", approvedAmount: 3750, reasonAr: ITEM_REASON },
      ],
      idempotencyKey: key(),
    });
    const capped = await failure(propose(w, { proposedAmount: 3750 }));
    expect(capped).toMatchObject({ code: "BAD_REQUEST", stops: ["cap_exceeded"] });
    expect(await commitmentsOf(w)).toEqual([]);

    // T24 ثم T25 للطلب X بشروطه: البصمة المحفوظة = البصمة المعروضة، والالتزام approved.
    await review(px.proposalId);
    await expect(approve(px.proposalId, px.proposalHash)).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });
    expect(await commitmentsOf(x)).toEqual([
      { status: "approved", amount: "11900.00", householdId, source: "workflow" },
    ]);
    const shown = await researcher().benefits.getForApplication({ applicationId: x });
    expect(
      shown.proposals.find((proposal: { id: number }) => proposal.id === px.proposalId)
    ).toMatchObject({ disbursementConditions: conditions });

    // T29 cap_not_exceeded: قبول «طلب استثناء» على قرار الطلب W بمبلغ حزمته 3,750 يتجاوز المتبقي (15,000 − 11,900)، فيُرفض
    // cap_exceeded عبر المنفّذ بلا تجاوز. ورفض الاعتراض نفسه يمر (الفحص لقبول طلب الاستثناء وحده).
    const applicantAppeals = caller(seed.users.applicant, ["applicant"]).appeals;
    const { appealId } = await applicantAppeals.file({
      applicationId: w,
      type: "exception_request",
      statement: "أطلب استثناءً لظرف الأسرة بعد قرار اللجنة في البند.",
      idempotencyKey: key(),
    });
    await authority().appeals.startReview({ appealId, idempotencyKey: key() });
    const delegationId = await fx.delegation(seed.users.approval_authority, {
      supportTypeId: null,
      maxAmount: null,
    });
    const resolveAppeal = (outcome: "accepted" | "rejected") =>
      authority().appeals.resolve({
        appealId,
        outcome,
        resolution: "قرار المراجعة بعد دراسة الاعتراض ومستنداته والسقف المجمّع للأسرة.",
        applicantReasonAr: "فُصل في اعتراضك بعد دراسته.",
        ...(outcome === "accepted" ? { delegationId } : {}),
        idempotencyKey: key(),
      });
    expect(await failure(resolveAppeal("accepted"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_exceeded"],
    });
    await expect(resolveAppeal("rejected")).resolves.toMatchObject({ outcome: "rejected" });

    // أسرة أخرى، ترميم 7,700 مرفوض لأن عرض سعره منتهي الصلاحية، ومكيفان 3,900 معتمدان. المعروض 3,900 لا 11,600.
    const y = await submitted(data, NID.second);
    await researcher().casework.linkHousehold({ applicationId: y, idempotencyKey: key() });
    const yRepair = await researcher().casework.upsertItem({
      applicationId: y,
      itemType: "renovation",
      description: "ترميم سقف المنزل",
      quotedAmount: 7700,
      idempotencyKey: key(),
    });
    const yCooling = await researcher().casework.upsertItem({
      applicationId: y,
      itemType: "appliance",
      description: "مكيفان",
      quantity: 2,
      quotedAmount: 3900,
      idempotencyKey: key(),
    });
    const { roundId: yRound } = await throughDecision(y, 15000);
    await expect(
      chair().committee.decideItems({
        roundId: yRound,
        items: [
          {
            itemId: yRepair.itemId,
            decision: "rejected",
            reasonAr: "عرض السعر المرفق منتهي الصلاحية.",
          },
          {
            itemId: yCooling.itemId,
            decision: "approved",
            approvedAmount: 3900,
            reasonAr: ITEM_REASON,
          },
        ],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ approvedTotal: "3900.00" });
    expect(await failure(propose(y, { proposedAmount: 3901 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
    });
    expect((await propose(y, { proposedAmount: 3900 })).proposedAmount).toBe("3900.00");

    // سلسلة التتبع للطلب X الذي مرّ بهذا كله: حلقة item_decision واحدة (الرفض لا يكتب حدثًا) ثم اقتراح واعتماد والتزام، وصف وصول واحد.
    const chain = await auditor().audit.traceChain({ applicationId: x });
    const kinds = (chain.links as Array<{ kind: string }>).map(link => link.kind);
    expect(kinds.filter(kind => kind === "item_decision")).toHaveLength(1);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "evaluation",
        "package",
        "round",
        "vote",
        "decision",
        "item_decision",
        "proposal",
        "approval",
        "commitment",
      ])
    );
    expect(kinds.indexOf("item_decision")).toBeLessThan(kinds.indexOf("proposal"));
    expect(kinds.indexOf("approval")).toBeLessThan(kinds.indexOf("commitment"));
    expect(chain.gaps.filter((gap: { kind: string }) => gap.kind === "commitment")).toEqual([]);
    const accessRows = (await t.raw.query(
      "SELECT resource FROM sensitive_access_log WHERE resource = 'trace_chain' AND applicationId = ?",
      [x]
    )) as unknown as [unknown[]];
    expect(accessRows[0]).toHaveLength(1);
  });

  it("قاعدة قديمة ثابتة 2,500 بسقف 3,000 كما في البذور: بلا أسرة cap_scope_unresolved، وفحص 3,750 بلا أسرة amount_exceeds_presented وcap_scope_unresolved معًا، والربط بعد القرار مرفوض، فالربط أثناء الدراسة قبل الإحالة؛ وبلا هوية أسرة جديدة لكل طلب، وبالهوية نفسها أسرة واحدة فالمنحة الثانية cap_exceeded؛ وفحص 3,750 بأسرة amount_exceeds_presented وcap_exceeded", async () => {
    await fx.benefitRule({
      benefitType: "fixed",
      fixedAmount: "2500.00",
      capAmount: "3000.00",
      dualApprovalRequired: 1,
      formulaSchema: { kind: "fixed" },
    });
    // قرار اللجنة بالإجماع (25 نقطة): الدخل 1800 (25) + المعالون 5 (10) + العمر 45 (7) + ملك (0) + إعاقة (10) = 52، ومع الإجماع 77 ≥ 65 (مؤهل حسابيًا).
    const data = {
      fullName: "متقدم",
      monthlyIncome: 1800,
      dependents: 5,
      age: 45,
      housingOwnership: "owned",
      healthStatus: "disability",
    };

    // كما تفعل البذور والطرفي اليوم: قرار بلا ربط أسرة، ثم T23 بسقف: cap_scope_unresolved، ولا التزام.
    const unlinked = await submitted(data);
    await throughDecision(unlinked);
    expect(await failure(propose(unlinked))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_scope_unresolved"],
    });
    // فحص فوق السقف بلا أسرة: runEntryChecks يجمع توقفات كل الفحوص (executor.ts)، فسقف القاعدة مع cap_scope_unresolved، لا الثاني وحده.
    expect(
      await failure(
        propose(unlinked, {
          proposedAmount: 3750,
          exceptionReason: "سبب استثنائي طويل بما يكفي للاختبار.",
        })
      )
    ).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["amount_exceeds_presented", "cap_scope_unresolved"],
    });
    // والربط بعد القرار لا يُقبل (caseworkGuard: لا تعديل بعد القرار)، فالمخرج إعادة فتح موثقة.
    const late = await failure(
      researcher().casework.linkHousehold({ applicationId: unlinked, idempotencyKey: key() })
    );
    expect(late).toMatchObject({ code: "BAD_REQUEST", stops: ["final_state_locked"] });
    expect((await appRow(unlinked)).householdId).toBeNull();
    expect(await commitmentsOf(unlinked)).toEqual([]);

    // الطريق الصحيح: الربط أثناء الدراسة (request = submitted) قبل الإحالة. وبلا رقم هوية: أسرة جديدة لكل طلب ورأس بلا بصمة.
    const first = await submitted(data);
    const firstLink = await researcher().casework.linkHousehold({
      applicationId: first,
      idempotencyKey: key(),
    });
    expect(firstLink).toMatchObject({ created: true, matchedBy: null });
    const second = await submitted(data);
    const secondLink = await researcher().casework.linkHousehold({
      applicationId: second,
      idempotencyKey: key(),
    });
    expect(secondLink.created).toBe(true);
    expect(secondLink.householdId).not.toBe(firstLink.householdId);
    for (const id of [first, second]) await throughDecision(id);
    // فحص فوق السقف بأسرة: سقف القاعدة والسقف المجمّع معًا.
    expect(
      await failure(
        propose(first, {
          proposedAmount: 3750,
          exceptionReason: "سبب استثنائي طويل بما يكفي للاختبار.",
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST", stops: ["amount_exceeds_presented", "cap_exceeded"] });
    for (const [id, householdId] of [
      [first, firstLink.householdId],
      [second, secondLink.householdId],
    ] as const) {
      expect((await propose(id)).proposedAmount).toBe("2500.00");
      expect(await commitmentsOf(id)).toEqual([
        { status: "pending_approval", amount: "2500.00", householdId, source: "workflow" },
      ]);
    }

    // بالهوية نفسها أسرة واحدة، فالسقف القديم يُجمع للأسرة: 2,500 + 2,500 > 3,000، فالمنحة الثانية cap_exceeded.
    const headA = await submitted(data, NID.third);
    const headB = await submitted(data, NID.third);
    const { householdId: shared } = await researcher().casework.linkHousehold({
      applicationId: headA,
      idempotencyKey: key(),
    });
    expect(
      await researcher().casework.linkHousehold({ applicationId: headB, idempotencyKey: key() })
    ).toMatchObject({ householdId: shared, matchedBy: "head_national_id" });
    for (const id of [headA, headB]) await throughDecision(id);
    expect((await propose(headA)).proposedAmount).toBe("2500.00");
    expect(await failure(propose(headB))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_exceeded"],
    });
    expect(await commitmentsOf(headB)).toEqual([]);
  });
});
