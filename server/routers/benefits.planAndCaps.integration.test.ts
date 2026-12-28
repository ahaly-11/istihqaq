/**
 * خطة المنفعة على MySQL حقيقية عبر المنفّذ: خطة T23 للأنواع الأربعة، وسقف المعروض،
 * وختم رموز الحجب ومستوى الاعتماد من المبلغ المقترح، وفحص T25 لكل الرموز بـ decisionCodeOpen، وشروط الصرف في البصمة
 * والاعتماد المزدوج معاملًا، والالتزامات بكاتبها الوحيد، وملاحظة السقف في حدث T23.
 * مثبّتات الاختبار: مخرج المبلغ والتصنيف يُكتب في application_evaluations.outputs مباشرة، وقرار البند في أعمدة application_items
 * والأسرة في households وhousehold_members. والسيناريو من طرفه إلى طرفه في server/crossTrack.integration.test.ts.
 * capAggregation مموَّه في هذا الملف: الفحوص الثلاثة تمر، وcapCheck جاسوس يرمي، فلا يعتمد الاختبار على تنفيذ السقف المجمّع.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  applicationBenefitProposals,
  applicationEvents,
  applicationItems,
  benefitCommitments,
  benefitRules,
  criteriaPolicyVersions,
  householdMembers,
  households,
  institutionalDecisions,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { seedDecisionRegister } from "../../scripts/seed-decision-register";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { step, workflowCauseOf } from "../workflow/contract";
import { runTransitions } from "../workflow/executor";
import { withWorkflowFeaturesForTest } from "../workflow/featureFlags";
import { approveCommitment, writePendingCommitment } from "../workflow/commitments";
import { proposalContentHash } from "../domain/deliberation/packageHash";
import { approveBenefitHandler } from "../domain/benefitApproval";
import { benefitRules as TEMPLATE_BENEFIT_RULES } from "../../scripts/ops/templateData";
import { policyTemplatesV2 } from "../rulesEngine";
import { actors, contextFor, key } from "./applicationFlow.contexts.support";
import {
  APPROVAL_REASON,
  decisionFixture,
  registerBeforeResolution,
} from "./applicationFlow.decision.support";
import { benefitsRouter } from "./benefits";
import { decisionRegisterRouter } from "./decisionRegister";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
const cap = vi.hoisted(() => ({
  capCheck: vi.fn(async () => {
    throw new Error("لا يستدعي المعالج capCheck.");
  }),
}));
vi.mock("../domain/capAggregation", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  capCheck: cap.capCheck,
  householdLinkedCheck: async () => ({ ok: true }),
  capCheckEntry: async () => ({ ok: true }),
  capNotExceededCheck: async () => ({ ok: true }),
}));
vi.setConfig({ testTimeout: 180_000 });

const RATIONALE = "اقتراح منفعة بحسب قاعدة النسخة بعد قرار اللجنة.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";
const POLICY_1200 = { higherTierAbove: 1200, multiplierConcept: "dependents" as const }; // نسخة بلا حد أدنى (سلوك المعلّق)
/** قالب النفقة بعد حسم: حد أدنى 1,200 بلا «اعتماد أعلى»، والمضروب كل المعالين. */
const TEMPLATE_POLICY = policyTemplatesV2.nafaqa.amountPolicy!;
type RoundOptions = { recommendedAmount?: string | null; tableAmount?: string | null };

describeWithMysql("المبالغ والاعتماد وقاعدة المنفعة", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const benefits = (id: number, roles: Role[]) =>
    benefitsRouter.createCaller(contextFor(id, roles));
  const researcher = () => benefits(seed.users.researcher, ["researcher"]);
  const reviewer = () => benefits(seed.users.chair2, ["committee_chair"]);
  const authority = () => benefits(seed.users.approval_authority, ["approval_authority"]);
  const authority2 = () => benefits(seed.users.authority2, ["approval_authority"]);
  const register = () =>
    decisionRegisterRouter.createCaller(contextFor(seed.users.authority2, ["approval_authority"]));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
    await seedDecisionRegister(t.db);
    cap.capCheck.mockClear();
  });

  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      ...workflowCauseOf(error),
    };
  };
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
    )[0]!;
  const commitmentsOf = (applicationId: number) =>
    t.db
      .select()
      .from(benefitCommitments)
      .where(eq(benefitCommitments.applicationId, applicationId));

  /** قاعدة منفعة لنسخة البذرة، بأي نوع من السبعة. */
  const rule = (values: Partial<typeof benefitRules.$inferInsert>) =>
    fx.benefitRule({
      fixedAmount: null,
      capAmount: null,
      dualApprovalRequired: 0,
      ...values,
      formulaSchema: {
        kind: values.benefitType ?? "fixed",
        ...(values.formulaSchema as object | undefined),
      },
    });
  const nafaqaRule = () => rule({ benefitType: "table_lookup", period: "monthly" });
  /** معاملات المبلغ في النسخة: ruleSchema.amountPolicy. */
  const amountPolicy = async (policy: object = POLICY_1200) => {
    const [version] = await t.db
      .select({ ruleSchema: criteriaPolicyVersions.ruleSchema })
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await t.db
      .update(criteriaPolicyVersions)
      .set({ ruleSchema: { ...(version.ruleSchema as object), amountPolicy: policy } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
  };
  /** طلب محسوم بالاعتماد (T20) على جولة مغلقة بحزمة فيها المبلغ الموصى به والجدولي. */
  async function decided(round: RoundOptions = {}, extraData?: Record<string, unknown>) {
    const id = await fx.submitVerified();
    const { roundId, packageId } = await fx.closedRound(id, round);
    await as.chair.decide({
      applicationId: id,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
    // قيمة العقد الموثق لقاعدة الإيجار (sourceFieldKey) في البيانات المتحقق منها.
    if (extraData)
      await t.db
        .update(supportApplications)
        .set({ verifiedData: { ...((await fx.appRow(id)).verifiedData as object), ...extraData } })
        .where(eq(supportApplications.id, id));
    return { id, roundId, packageId };
  }
  /** مثبّت مخرج التقييم: outputs لتقييم الحزمة، بشكل AmountOutputV2 أو ClassificationOutputV2. */
  const outputs = (applicationId: number, value: Record<string, unknown>) =>
    t.raw.query("UPDATE application_evaluations SET outputs = ? WHERE applicationId = ?", [
      JSON.stringify(value),
      applicationId,
    ]);
  const amountOutput = (
    tableAmount: string,
    approvalTier: "standard" | "higher",
    decisionCodes: string[]
  ) => ({
    amount: {
      tableAmount,
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      pendingDecisionCode: decisionCodes[0],
      decisionCodes,
      approvalTier,
      notes: [
        { code: "nafaqa-minimum-amount", blocking: false },
        { code: "income-government-support", blocking: false },
      ],
      multiplier: { concept: "dependents", count: 6 },
    },
  });
  /** مخرج قالب النفقة (حسم): بلا رمز ولا ملاحظة، والحد الأدنى معلن، وما دونه belowMinimum بلا مستوى. */
  const templateAmountOutput = (tableAmount: string) => {
    const below = Number(tableAmount) < 1200;
    return {
      amount: {
        tableAmount,
        currency: "SAR",
        period: "monthly",
        tableId: "nafaqa_amount",
        decisionCodes: [],
        approvalTier: below ? null : "standard",
        ...(below ? { belowMinimum: true } : {}),
        minimumAmount: "1200.00",
        notes: [
          ...(below ? [{ code: "nafaqa_below_minimum", blocking: false }] : []),
          { code: "income-government-support", blocking: false },
        ],
        multiplier: { concept: "dependents", count: 6 },
      },
    };
  };
  const rentOutput = (value: "full" | "half" | "not_eligible") => ({
    classification: {
      value,
      tableId: "rent_classification",
      count: 4,
      incomeBandCode: "r3",
      needAmount: "6600.00",
      savingAmount: "500.00",
      decisionCodes: [],
      notes: [{ code: "income-government-support", blocking: false }],
    },
  });
  /** مثبّت قرار البند: أعمدة القرار في application_items مكتوبة مباشرة. */
  const item = async (
    applicationId: number,
    values: Partial<typeof applicationItems.$inferInsert>
  ) =>
    Number(
      (
        await t.db.insert(applicationItems).values({
          applicationId,
          itemType: "other",
          description: "بند اختبار",
          createdByUserId: seed.users.researcher,
          ...values,
        })
      )[0].insertId
    );
  /** مثبّت الأسرة: صف households وأفراده، وsupport_applications.householdId. */
  const household = async (
    applicationId: number,
    members: Array<{
      relation: "head" | "spouse" | "child" | "parent" | "other";
      isChild: boolean;
      isDependent: boolean;
    }> = []
  ) => {
    const householdId = Number(
      (await t.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0].insertId
    );
    for (const member of members)
      await t.db.insert(householdMembers).values({
        householdId,
        relation: member.relation,
        isChild: member.isChild ? 1 : 0,
        isDependent: member.isDependent ? 1 : 0,
        effectiveFrom: new Date("2026-01-01"),
        recordedByUserId: seed.users.researcher,
      });
    await t.db
      .update(supportApplications)
      .set({ householdId })
      .where(eq(supportApplications.id, applicationId));
    return householdId;
  };
  const release = (code: string) =>
    register().setBlocking({
      code,
      blocksAutomation: false,
      reason: "مسار دراسة بشرية معلن حتى الحسم.",
    });
  const resolve = (code: string) => {
    const past = new Date(Date.now() - 60_000);
    return t.db
      .update(institutionalDecisions)
      .set({
        status: "resolved",
        blocksAutomation: 0,
        effectiveFrom: past,
        approvedAt: past,
        approvedByUserId: seed.users.authority2,
        resolutionAr: "حُسم في الاختبار.",
      })
      .where(eq(institutionalDecisions.code, code));
  };

  const propose = (
    applicationId: number,
    extra: Record<string, unknown> = {},
    idempotencyKey = key()
  ) =>
    researcher().propose({
      applicationId,
      rationale: RATIONALE,
      idempotencyKey,
      ...extra,
    } as Parameters<ReturnType<typeof researcher>["propose"]>[0]);
  const review = (proposalId: number, status: "approved" | "rejected" = "approved") =>
    reviewer().reviewProposal({ proposalId, status, note: NOTE, idempotencyKey: key() });
  const approve = (proposalId: number, proposalHash: string, caller = authority()) =>
    caller.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey: key() });
  /** T23 ثم T24: اقتراح قيد الاعتماد. */
  async function underApproval(applicationId: number, extra: Record<string, unknown> = {}) {
    const proposed = await propose(applicationId, extra);
    await review(proposed.proposalId);
    return proposed;
  }

  // ── الختم من المبلغ المقترح، وT25 يفحص كل الرموز ──

  it("تكامليًا بقالب البرنامج (حسم nafaqa-minimum-amount): T25 يقبل 2,700 و1,760 «اعتماد عادي» بلا رمز، و1,120 دون الحد الأدنى يرفضه T23 بـ amount_below_minimum بلا اقتراح ولا رفع إلى 1,200", async () => {
    await nafaqaRule();
    await amountPolicy(TEMPLATE_POLICY);
    for (const table of ["2700.00", "1500.00"]) {
      const app = await decided({ tableAmount: table });
      await outputs(app.id, templateAmountOutput(table));
      const proposed = await underApproval(app.id, { proposedAmount: Number(table) });
      expect(await proposalRow(proposed.proposalId)).toMatchObject({
        proposedAmount: table,
        pendingDecisionCodes: [],
        pendingDecisionCode: null,
      });
      expect((await proposedEvent(app.id)).metadata).toMatchObject({
        approvalTier: "standard",
        pendingDecisionCodes: [],
      });
      await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
        approvalOrder: 1,
        complete: true,
        axes: { grant: "approved" },
      });
    }
    // لا يُعرض طلب دون الحد أصلًا (T13، الاختبار المتقاطع)، ومع ذلك لا يقبل T23 نفقة دون الحد، لا بالمبلغ المقترح ولا بناتج الجدول.
    const low = await decided({ tableAmount: "1100.00" });
    await outputs(low.id, templateAmountOutput("1100.00"));
    expect(await failure(propose(low.id, { proposedAmount: 1100 }))).toMatchObject({
      stops: ["amount_below_minimum"],
      message: expect.stringContaining("1200.00"),
    });
    expect(await failure(propose(low.id))).toMatchObject({ stops: ["amount_below_minimum"] });
    expect(
      await t.db
        .select()
        .from(applicationBenefitProposals)
        .where(eq(applicationBenefitProposals.applicationId, low.id))
    ).toEqual([]);
  });

  it("بأسرة فيها أولاد أقل من المعالين، نسخة بلا حد أدنى وnafaqa-multiplier غير محسوم كما قبل حسم القاعدة: يُرفض بقرار مطلوب ورمز nafaqa-multiplier، ثم يُقبل بعد إفراج الإدارة", async () => {
    await nafaqaRule();
    await amountPolicy();
    await registerBeforeResolution(t.db, "nafaqa-multiplier");
    const app = await decided({ tableAmount: "2700.00" });
    await household(app.id, [
      { relation: "head", isChild: false, isDependent: false },
      ...Array.from({ length: 4 }, () => ({
        relation: "child" as const,
        isChild: true,
        isDependent: true,
      })),
      { relation: "parent", isChild: false, isDependent: true },
      { relation: "parent", isChild: false, isDependent: true },
    ]);
    await outputs(app.id, amountOutput("2700.00", "higher", ["nafaqa-multiplier"]));
    const proposed = await underApproval(app.id, { proposedAmount: 2700 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      pendingDecisionCodes: ["nafaqa-multiplier"],
      pendingDecisionCode: "nafaqa-multiplier",
    });
    const blocked = await failure(approve(proposed.proposalId, proposed.proposalHash));
    expect(blocked).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "nafaqa-multiplier",
    });
    expect(blocked.message).not.toMatch(/[A-Za-z]/);
    await release("nafaqa-multiplier");
    await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
      complete: true,
    });
  });

  it("nafaqa-minimum-amount من المبلغ المقترح لا الجدولي: بقالب البرنامج اقتراح 1,000 من جدولي 1,500 دون الحد الأدنى مرفوض amount_below_minimum؛ ونسخة بلا حد أدنى وnafaqa-minimum-amount غير محسوم: جدولي 1,500 «اعتماد أعلى» بلا رمز، واقتراح 1,000 يُختم nafaqa-minimum-amount و«اعتماد عادي»، فيُحجز حتى إفراج الإدارة", async () => {
    await nafaqaRule();
    await amountPolicy(TEMPLATE_POLICY);
    const templateCase = await decided({ tableAmount: "1500.00" });
    await outputs(templateCase.id, templateAmountOutput("1500.00"));
    expect(await failure(propose(templateCase.id, { proposedAmount: 1000 }))).toMatchObject({
      stops: ["amount_below_minimum"],
      message: expect.stringContaining("1200.00"),
    });
    const atMinimum = await propose(templateCase.id, { proposedAmount: 1200 });
    expect(await proposalRow(atMinimum.proposalId)).toMatchObject({
      proposedAmount: "1200.00",
      pendingDecisionCodes: [],
      pendingDecisionCode: null,
    });
    expect((await proposedEvent(templateCase.id)).metadata).toMatchObject({
      approvalTier: "standard",
      pendingDecisionCodes: [],
    });

    await amountPolicy();
    await registerBeforeResolution(t.db, "nafaqa-minimum-amount");
    const app = await decided({ tableAmount: "1500.00" });
    await outputs(app.id, amountOutput("1500.00", "higher", []));
    const proposed = await underApproval(app.id, { proposedAmount: 1000 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      proposedAmount: "1000.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
    expect((await proposedEvent(app.id)).metadata).toMatchObject({
      approvalTier: "standard",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
    });
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).proposals[0]
    ).toMatchObject({
      approvalTier: "standard",
      decisionCodes: [{ code: "nafaqa-minimum-amount", status: "blocking" }],
    });
    expect(await failure(approve(proposed.proposalId, proposed.proposalHash))).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });
    await release("nafaqa-minimum-amount");
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).proposals[0]
    ).toMatchObject({
      decisionCodes: [{ code: "nafaqa-minimum-amount", status: "released" }],
      pendingDecisionStatus: "released",
    });
    await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
      complete: true,
    });
  });

  it("جدولي 1,100 وتوصية اللجنة 1,400: الخلية حد أعلى فالمعروض 1,100، و1,400 و1,200 مرفوضان amount_exceeds_presented؛ وبقالب البرنامج 1,100 دون الحد الأدنى مرفوض amount_below_minimum فلا نفقة، ونسخة بلا حد أدنى وnafaqa-minimum-amount غير محسوم تختمه nafaqa-minimum-amount وتحجزه حتى إفراج الإدارة", async () => {
    await nafaqaRule();
    await amountPolicy(TEMPLATE_POLICY);
    const app = await decided({ tableAmount: "1100.00", recommendedAmount: "1400.00" });
    await outputs(app.id, templateAmountOutput("1100.00"));
    expect(await failure(propose(app.id, { proposedAmount: 1400 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("1100.00"),
    });
    expect(await failure(propose(app.id, { proposedAmount: 1200 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
    });
    expect(await failure(propose(app.id, { proposedAmount: 1100 }))).toMatchObject({
      stops: ["amount_below_minimum"],
    });
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).amountOutput
    ).toMatchObject({
      tableAmount: "1100.00",
      approvalTier: null,
      minimumAmount: "1200.00",
      belowMinimum: true,
    });

    // نسخة بلا حد أدنى (سلوك المعلّق) وسجل قبل الحسم: الطلب نفسه بمخرجها.
    await amountPolicy();
    await registerBeforeResolution(t.db, "nafaqa-minimum-amount");
    await outputs(app.id, amountOutput("1100.00", "standard", ["nafaqa-minimum-amount"]));
    expect(await failure(propose(app.id, { proposedAmount: 1200 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
    });
    const proposed = await underApproval(app.id, { proposedAmount: 1100 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      proposedAmount: "1100.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
    expect((await proposedEvent(app.id)).metadata).toMatchObject({
      approvalTier: "standard",
      presentedAmount: "1100.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
    });
    const view = await researcher().getForApplication({ applicationId: app.id });
    expect(view.proposals[0]).toMatchObject({
      approvalTier: "standard",
      decisionCodes: [{ code: "nafaqa-minimum-amount", status: "blocking" }],
    });
    expect(view.amountOutput).toMatchObject({ tableAmount: "1100.00", approvalTier: "standard" });
    expect(await failure(approve(proposed.proposalId, proposed.proposalHash))).toMatchObject({
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });
    await release("nafaqa-minimum-amount");
    await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
      complete: true,
    });
  });

  it("الخلية حد أعلى فوق 1,200 أيضًا: جدولي 1,500 وتوصية اللجنة 2,200: المعروض 1,500، و1,500.01 مرفوض، و1,760 «اعتماد أعلى» بلا رمز", async () => {
    await nafaqaRule();
    await amountPolicy();
    const app = await decided({ tableAmount: "1500.00", recommendedAmount: "2200.00" });
    await outputs(app.id, amountOutput("1500.00", "higher", []));
    expect(await failure(propose(app.id, { proposedAmount: 1500.01 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("1500.00"),
    });
    const proposed = await propose(app.id, { proposedAmount: 1500 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      proposedAmount: "1500.00",
      pendingDecisionCodes: [],
      pendingDecisionCode: null,
    });
    expect((await proposedEvent(app.id)).metadata).toMatchObject({
      approvalTier: "higher",
      presentedAmount: "1500.00",
    });
  });

  it("رموز المخرج الأخرى تبقى: مخرج 2,700 بـ nafaqa-multiplier، واقتراح 1,100 يُختم nafaqa-minimum-amount ثم nafaqa-multiplier بهذا الترتيب", async () => {
    await nafaqaRule();
    await amountPolicy();
    const app = await decided({ tableAmount: "2700.00" });
    await outputs(app.id, amountOutput("2700.00", "higher", ["nafaqa-multiplier"]));
    const proposed = await propose(app.id, { proposedAmount: 1100 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      pendingDecisionCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
  });

  for (const [label, values] of [
    ["لجنة ضمن سقف", { benefitType: "committee_amount_within_cap", capAmount: "15000.00" }],
  ] as const) {
    it(`غير النفقة الجدولية (${label}) لا يُختم nafaqa-minimum-amount ولا مستوى ولو حمل مخرج جدول النسخة 1,100 بـ nafaqa-minimum-amount، فاقتراح 2,250 يُعتمد بلا إفراج`, async () => {
      await amountPolicy();
      await rule({ ...values, recipientType: "applicant", period: "one_time" });
      const app = await decided({ tableAmount: "1100.00", recommendedAmount: "2250.00" });
      await outputs(app.id, amountOutput("1100.00", "standard", ["nafaqa-minimum-amount"]));
      const proposed = await underApproval(app.id, { proposedAmount: 2250 });
      expect(await proposalRow(proposed.proposalId)).toMatchObject({
        proposedAmount: "2250.00",
        pendingDecisionCodes: [],
        pendingDecisionCode: null,
      });
      expect((await proposedEvent(app.id)).metadata).toMatchObject({
        approvalTier: null,
        pendingDecisionCodes: [],
      });
      expect(
        (await researcher().getForApplication({ applicationId: app.id })).proposals[0]
      ).toMatchObject({ approvalTier: null, decisionCodes: [] });
      await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
        complete: true,
        axes: { grant: "approved" },
      });
    });
  }

  it("الأنواع الثلاثة القديمة: اقتراح الباحث على مخرج 1,100 بـ nafaqa-minimum-amount يُختم nafaqa-minimum-amount بلا مستوى، فيرفضه T25 بقرار مطلوب ما دام nafaqa-minimum-amount غير محسوم (سجل قبل حسم القاعدة) ثم يقبله بعد الإفراج", async () => {
    await amountPolicy();
    await registerBeforeResolution(t.db, "nafaqa-minimum-amount");
    await rule({
      benefitType: "caseworker_proposal",
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ tableAmount: "1100.00", recommendedAmount: "2250.00" });
    await outputs(app.id, amountOutput("1100.00", "standard", ["nafaqa-minimum-amount"]));
    const proposed = await underApproval(app.id, { proposedAmount: 2250 });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      proposedAmount: "2250.00",
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
      pendingDecisionCode: "nafaqa-minimum-amount",
    });
    expect((await proposedEvent(app.id)).metadata).toMatchObject({
      approvalTier: null,
      pendingDecisionCodes: ["nafaqa-minimum-amount"],
    });
    expect(await failure(approve(proposed.proposalId, proposed.proposalHash))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });
    await release("nafaqa-minimum-amount");
    await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });
  });

  // ── الإيجار التصنيفي ──

  it("الإيجار التصنيفي: بلا قاعدة منفعة لا اقتراح والمخرج تصنيف فقط؛ وبقاعدة القالب (حسم rent-amount-basis) «نصف» = 0.5 × قيمة العقد السنوي الموثق للمؤجر بلا سقف؛ وآلية الحجب باقية: بسقف معلن وrent-cap مُفرَج عنه غير محسوم يُرفض T23، وبعد الحسم نصف الأقل بين العقد والسقف", async () => {
    const bare = await decided({}, { annualContractRent: 26800 });
    await outputs(bare.id, rentOutput("half"));
    expect(await failure(propose(bare.id, { proposedAmount: 1000 }))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    const view = await researcher().getForApplication({ applicationId: bare.id });
    expect(view).toMatchObject({
      rule: null,
      proposals: [],
      amountOutput: null,
      classification: { value: "half" },
    });

    // قاعدة قالب الإيجار كما تُبنى (scripts/ops/templateData.ts): تصنيف مشروط بقيمة العقد السنوي الموثق، للمؤجر، بلا سقف، باعتماد مزدوج.
    const template = TEMPLATE_BENEFIT_RULES.rent!;
    expect(template).toEqual({
      benefitType: "classification_conditional",
      sourceFieldKey: "annualContractRent",
      period: "annual",
      recipientType: "landlord",
      recipientVerificationRequired: true,
      dualApprovalRequired: true,
    });
    if (template.benefitType !== "classification_conditional")
      throw new Error("قاعدة الإيجار في القالب تصنيف مشروط.");
    await rule({
      benefitType: template.benefitType,
      sourceFieldKey: template.sourceFieldKey,
      period: template.period,
      recipientType: template.recipientType,
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
    });
    const proposed = await propose(bare.id);
    // (حسم القاعدة): «نصف الإيجار» 50% من قيمة العقد 26,800، بلا سقف.
    expect(proposed).toMatchObject({
      proposedAmount: "13400.00",
      calculation: { calculatedAmount: 13400, cappedAmount: 13400, capApplied: false },
    });
    expect(proposed.proposalHash).toBe(
      proposalContentHash({
        applicationId: bare.id,
        decisionId: (await fx.appRow(bare.id)).currentDecisionId,
        packageId: (await proposalRow(proposed.proposalId)).packageId,
        proposedAmount: "13400.00",
        recipientType: "landlord",
        rationale: RATIONALE,
      })
    );
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      pendingDecisionCodes: [],
      calculatedAmount: "13400.00",
      cappedAmount: "13400.00",
    });

    // جهة تعلن سقفًا (اختياري، قيمة اختبار) غير محسوم كما قبل الحسم: الإفراج لا يفتح ريال الإيجار، والحسم وحده يفتحه.
    await t.db
      .update(benefitRules)
      .set({ capAmount: "19000.00" })
      .where(eq(benefitRules.policyVersionId, seed.policyVersionId));
    await registerBeforeResolution(t.db, "rent-cap", "rent-half-order");
    const capped = await decided({}, { annualContractRent: 26800 });
    await outputs(capped.id, rentOutput("half"));
    await release("rent-cap");
    const blocked = await failure(propose(capped.id));
    expect(blocked).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "rent-cap",
    });
    expect(
      await t.db
        .select()
        .from(applicationBenefitProposals)
        .where(eq(applicationBenefitProposals.applicationId, capped.id))
    ).toEqual([]);

    await resolve("rent-cap");
    await resolve("rent-half-order");
    const half = await propose(capped.id);
    // 0.5 × الأقل بين العقد 26,800 والسقف 19,000.
    expect(half).toMatchObject({
      proposedAmount: "9500.00",
      calculation: { calculatedAmount: 13400, cappedAmount: 9500, capApplied: true },
    });
    expect(half.proposalHash).toBe(
      proposalContentHash({
        applicationId: capped.id,
        decisionId: (await fx.appRow(capped.id)).currentDecisionId,
        packageId: (await proposalRow(half.proposalId)).packageId,
        proposedAmount: "9500.00",
        recipientType: "landlord",
        rationale: RATIONALE,
      })
    );
    expect(await proposalRow(half.proposalId)).toMatchObject({
      pendingDecisionCodes: [],
      calculatedAmount: "13400.00",
      cappedAmount: "9500.00",
    });
  });

  it("التصنيف «لا يستحق» بلا مبلغ قررته اللجنة يُرفض ببيانات ناقصة", async () => {
    await rule({
      benefitType: "classification_conditional",
      sourceFieldKey: "annualRent",
      capAmount: "18000.00",
      recipientType: "landlord",
    });
    await resolve("rent-cap");
    await resolve("rent-half-order");
    const app = await decided({}, { annualRent: 22500 });
    await outputs(app.id, rentOutput("not_eligible"));
    expect(await failure(propose(app.id))).toMatchObject({
      stops: ["missing_data"],
      message: "التصنيف لا يستحق؛ لا يُقترح مبلغ إلا بمبلغ قررته اللجنة.",
    });
  });

  // ── منتجات: المعروض لا يتجاوز ما صوّتت عليه اللجنة ──

  it("حد السقف: 15,001 في منتج سقفه 15,000 يُمنع ولو أوصت اللجنة بأكثر، و15,000 يُقبل", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "18750.00" });
    expect(await failure(propose(app.id, { proposedAmount: 15001 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("سقف المنفعة (15000.00)"),
    });
    await expect(propose(app.id, { proposedAmount: 15000 })).resolves.toMatchObject({
      proposedAmount: "15000.00",
    });
  });

  it("دين (tpl.debts.delib): رصيده 33,600 وتسويته الموثقة 24,300 وقرار البند 24,300، فالاقتراح 24,300 ضمن سقف 35,000 مقبول للدائن، و24,301 يتجاوز المعروض", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "35000.00",
      recipientType: "creditor",
      period: "one_time",
      dualApprovalRequired: 1,
    });
    const app = await decided();
    await item(app.id, {
      itemType: "debt",
      description: "دين لدى دائن موثق",
      debtBalance: "33600.00",
      debtSettlementAmount: "24300.00",
      counterpartyName: "دائن موثق",
      decision: "approved",
      approvedAmount: "24300.00",
      decidedInRoundId: app.roundId,
    });
    expect(await failure(propose(app.id, { proposedAmount: 24301 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("24300.00"),
    });
    const proposed = await underApproval(app.id, { proposedAmount: 24300 });
    expect(proposed.proposalHash).toBe(
      proposalContentHash({
        applicationId: app.id,
        decisionId: (await fx.appRow(app.id)).currentDecisionId,
        packageId: app.packageId,
        proposedAmount: "24300.00",
        recipientType: "creditor",
        rationale: RATIONALE,
      })
    );
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).recipientPreviews[0]
    ).toMatchObject({ recipientType: "creditor", recipientLabel: "الدائن", amount: "24300.00" });
  });

  it("بند بتقدير 16,400 وعرض 11,900 قرره الرئيس بـ 11,900، فالمعروض 11,900، و15,000 يتجاوز المعروض ولو كان ضمن السقف", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided();
    await item(app.id, {
      itemType: "renovation",
      description: "ترميم دورة المياه",
      estimatedAmount: "16400.00",
      quotedAmount: "11900.00",
      decision: "approved",
      approvedAmount: "11900.00",
      decidedInRoundId: app.roundId,
    });
    expect(await failure(propose(app.id, { proposedAmount: 15000 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("11900.00"),
    });
    await expect(propose(app.id, { proposedAmount: 11900 })).resolves.toMatchObject({
      proposedAmount: "11900.00",
    });
  });

  it("بند ترميم 7,700 مرفوض وبند جهازي تكييف 3,900 معتمد في جولة القرار الساري، فالمعروض الأقل بين 3,900 والموصى به، و3,901 يتجاوزه", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "11600.00" });
    await item(app.id, {
      itemType: "renovation",
      description: "ترميم السقف",
      quotedAmount: "7700.00",
      decision: "rejected",
      approvedAmount: null,
      decisionReason: "عرض السعر منتهي الصلاحية.",
      decidedInRoundId: app.roundId,
    });
    await item(app.id, {
      itemType: "appliance",
      description: "جهازا تكييف",
      quantity: 2,
      quotedAmount: "3900.00",
      decision: "approved",
      approvedQuantity: 2,
      approvedAmount: "3900.00",
      decidedInRoundId: app.roundId,
    });
    expect(await failure(propose(app.id, { proposedAmount: 3901 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("3900.00"),
    });
    await expect(propose(app.id, { proposedAmount: 3900 })).resolves.toMatchObject({
      proposedAmount: "3900.00",
    });
  });

  it("getForApplication يعيد عدد البنود القائمة وما لم يُقرَّر منها في جولة القرار الساري للتنبيه وحده، ولا يمنع T23 (تنبيه لا شرط)، ولا يصل إلى اللجنة", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "11250.00" });
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).itemsStatus
    ).toBeNull();
    await item(app.id, {
      itemType: "appliance",
      description: "جهازا تكييف",
      quotedAmount: "3900.00",
      decision: "approved",
      approvedAmount: "3900.00",
      decidedInRoundId: app.roundId,
    });
    await item(app.id, {
      itemType: "renovation",
      description: "ترميم السقف",
      quotedAmount: "7700.00",
    });
    await item(app.id, {
      itemType: "other",
      description: "بند أزيل",
      quotedAmount: "500.00",
      removedAt: new Date(),
    });
    const view = await researcher().getForApplication({ applicationId: app.id });
    expect(view.itemsStatus).toEqual({ total: 2, undecided: 1 });
    // تنبيه فقط: المعروض من البنود المقررة (3,900) والاقتراح غير ممنوع.
    await expect(propose(app.id, { proposedAmount: 3900 })).resolves.toMatchObject({
      proposedAmount: "3900.00",
    });
  });

  it("المعروض لا يتجاوز ما صوّتت عليه اللجنة: الموصى به 11,250 وبنود مقررة مجموعها 13,500، فالمعروض 11,250 و11,251 يتجاوزه", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "11250.00" });
    await item(app.id, {
      itemType: "furniture",
      description: "أثاث غرفة",
      quotedAmount: "13500.00",
      decision: "approved",
      approvedAmount: "13500.00",
      decidedInRoundId: app.roundId,
    });
    expect(await failure(propose(app.id, { proposedAmount: 11251 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("11250.00"),
    });
    await expect(propose(app.id, { proposedAmount: 11250 })).resolves.toMatchObject({
      proposedAmount: "11250.00",
    });
  });

  it("شروط الصرف: 19,700 يمنعه السقف، و15,000 يُقبل بشرط صرف محفوظ ومعروض، ولا يُفرض 15,000 بلا مبلغ من الدارس", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "19700.00" });
    expect(await failure(propose(app.id, { proposedAmount: 19700 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("سقف المنفعة (15000.00)"),
    });
    expect(await failure(propose(app.id))).toMatchObject({ stops: ["missing_data"] });
    const conditions = [
      "مساهمة خارجية موثقة بمبلغ 4,700 من جهة أخرى",
      "خطة التنفيذ معتمدة من المنفذ",
    ];
    const proposed = await propose(app.id, {
      proposedAmount: 15000,
      disbursementConditions: conditions,
    });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({
      proposedAmount: "15000.00",
      disbursementConditions: conditions,
    });
    expect(
      (await researcher().getForApplication({ applicationId: app.id })).proposals[0]
    ).toMatchObject({ disbursementConditions: conditions });
  });

  it("T25 يقبل اقتراحًا بشروط صرف ببصمته: T24 ثم T25 بلا package_stale، والبصمة المحفوظة هي المعروضة وتشمل الشروط", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "19700.00" });
    const conditions = [
      "مساهمة خارجية موثقة بمبلغ 4,700 من جهة أخرى",
      "خطة التنفيذ معتمدة من المنفذ",
    ];
    const proposed = await underApproval(app.id, {
      proposedAmount: 15000,
      disbursementConditions: conditions,
    });
    const expected = proposalContentHash({
      applicationId: app.id,
      decisionId: (await fx.appRow(app.id)).currentDecisionId,
      packageId: app.packageId,
      proposedAmount: "15000.00",
      recipientType: "service_provider",
      rationale: RATIONALE,
      disbursementConditions: conditions,
    });
    expect(proposed.proposalHash).toBe(expected);
    expect((await proposalRow(proposed.proposalId)).proposalHash).toBe(expected);
    await expect(approve(proposed.proposalId, proposed.proposalHash)).resolves.toMatchObject({
      complete: true,
      axes: { grant: "approved" },
    });
  });

  it("شروط الصرف في المدخل: حتى خمسة نصوص، كلٌّ من 5 إلى 500 حرف، والفارغة لا تُحفظ ولا تدخل البصمة", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "service_provider",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "6750.00" });
    await expect(
      propose(app.id, { proposedAmount: 6750, disbursementConditions: ["قصير"] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      propose(app.id, {
        proposedAmount: 6750,
        disbursementConditions: Array.from(
          { length: 6 },
          (_, index) => `شرط صرف موثق رقم ${index + 1}`
        ),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const proposed = await propose(app.id, { proposedAmount: 6750, disbursementConditions: [] });
    expect(await proposalRow(proposed.proposalId)).toMatchObject({ disbursementConditions: null });
    expect(proposed.proposalHash).toBe(
      proposalContentHash({
        applicationId: app.id,
        decisionId: (await fx.appRow(app.id)).currentDecisionId,
        packageId: app.packageId,
        proposedAmount: "6750.00",
        recipientType: "service_provider",
        rationale: RATIONALE,
      })
    );
  });

  it("الفارق بعد التأمين 11,800 − 3,500 = 8,300، والمبلغ الموصى به إلزامي، والمعروض الأقل بينهما", async () => {
    await rule({
      benefitType: "gap_after_insurance",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const missing = await decided();
    await item(missing.id, {
      itemType: "incident_loss",
      description: "تلف المطبخ من تسرب مياه",
      provenAmount: "11800.00",
      insuranceCompensation: "3500.00",
    });
    expect(await failure(propose(missing.id, { proposedAmount: 8300 }))).toMatchObject({
      stops: ["missing_data"],
    });
    const app = await decided({ recommendedAmount: "9200.00" });
    await item(app.id, {
      itemType: "incident_loss",
      description: "تلف المطبخ من تسرب مياه",
      provenAmount: "11800.00",
      insuranceCompensation: "3500.00",
    });
    expect(await failure(propose(app.id, { proposedAmount: 8301 }))).toMatchObject({
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("8300.00"),
    });
    await expect(propose(app.id)).resolves.toMatchObject({
      proposedAmount: "8300.00",
      calculation: { calculatedAmount: 8300 },
    });
  });

  // ── الاعتماد المزدوج والالتزامات ──

  it("الاعتماد المزدوج معامل: بلا اعتماد ثنائي يكتمل باعتماد واحد، وبه يحتاج اثنين", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
      dualApprovalRequired: 0,
    });
    const single = await decided({ recommendedAmount: "3750.00" });
    const one = await underApproval(single.id, { proposedAmount: 3750 });
    await expect(approve(one.proposalId, one.proposalHash)).resolves.toMatchObject({
      approvalOrder: 1,
      complete: true,
    });
    await t.db
      .update(benefitRules)
      .set({ dualApprovalRequired: 1 })
      .where(eq(benefitRules.policyVersionId, seed.policyVersionId));
    const dual = await decided({ recommendedAmount: "3750.00" });
    const two = await underApproval(dual.id, { proposedAmount: 3750 });
    await expect(approve(two.proposalId, two.proposalHash)).resolves.toMatchObject({
      approvalOrder: 1,
      complete: false,
    });
    await expect(approve(two.proposalId, two.proposalHash, authority2())).resolves.toMatchObject({
      approvalOrder: 2,
      complete: true,
    });
  });

  it("الالتزامات بلا انحدار: pending_approval في T23 ثم approved عند اكتمال T25 من تاريخ الاعتماد ثم released في T22، وفي T24 بالرفض، ولا صف يُحذف، وتكرار T23 بالمفتاح نفسه لا يكتب التزامًا ثانيًا", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "6000.00" });
    const householdId = await household(app.id);
    const sameKey = key();
    const proposed = await propose(app.id, { proposedAmount: 6000 }, sameKey);
    await expect(propose(app.id, { proposedAmount: 6000 }, sameKey)).resolves.toMatchObject({
      proposalId: proposed.proposalId,
    });
    expect(await commitmentsOf(app.id)).toMatchObject([
      {
        householdId,
        proposalId: proposed.proposalId,
        amount: "6000.00",
        status: "pending_approval",
      },
    ]);
    await review(proposed.proposalId);
    const before = new Date(Math.floor(Date.now() / 1000) * 1000);
    await approve(proposed.proposalId, proposed.proposalHash);
    const [approved] = await commitmentsOf(app.id);
    expect(approved.status).toBe("approved");
    expect(approved.countedFrom.getTime()).toBeGreaterThanOrEqual(before.getTime());
    await as.authority.reopenDecision({
      applicationId: app.id,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار وأثره على المنفعة.",
      idempotencyKey: key(),
    });
    expect(await commitmentsOf(app.id)).toMatchObject([
      { id: approved.id, status: "released", releaseReason: "decision_reopened" },
    ]);

    const other = await decided({ recommendedAmount: "6000.00" });
    await household(other.id);
    const rejected = await propose(other.id, { proposedAmount: 6000 });
    await review(rejected.proposalId, "rejected");
    expect(await commitmentsOf(other.id)).toMatchObject([
      { status: "released", releaseReason: "review_rejected" },
    ]);
  });

  // ── ملاحظة السقف في حدث T23 ──

  it("ملاحظة السقف في حدث T23: بلا تفعيل الميزة «لم يُفحص»، ولا يُستدعى capCheck", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "6750.00" });
    await household(app.id);
    // ميزة «الأسرة والسقف» مفعّلة افتراضيًا، فتُعطَّل هنا بالتجاوز ليُختبر الفرع «لم يُفحص» نفسه.
    await withWorkflowFeaturesForTest([], () => propose(app.id, { proposedAmount: 6750 }));
    expect((await proposedEvent(app.id)).metadata).toMatchObject({ cap: "not_checked" });
    expect(cap.capCheck).not.toHaveBeenCalled();
  });

  it("ملاحظة السقف في حدث T23: بالميزة وسقف 15,000 وأسرة لها التزام معتمد 3,750 من طلب آخر، الملاحظة السقف والمحتسب بلا التزام الطلب نفسه، ولا يُستدعى capCheck", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "6750.00" });
    const householdId = await household(app.id);
    const earlier = await fx.submitVerified();
    const earlierProposal = Number(
      (
        await t.db.insert(applicationBenefitProposals).values({
          applicationId: earlier,
          policyVersionId: seed.policyVersionId,
          proposedAmount: "3750.00",
          status: "approved",
          rationale: "منحة سابقة للأسرة نفسها.",
          createdByUserId: seed.users.researcher,
        })
      )[0].insertId
    );
    const [type] = await t.db
      .select({ code: supportTypes.code })
      .from(supportTypes)
      .where(eq(supportTypes.id, seed.supportTypeId));
    await t.db.transaction(async tx => {
      await writePendingCommitment(tx, {
        householdId,
        supportTypeId: seed.supportTypeId,
        needKey: type.code,
        applicationId: earlier,
        proposalId: earlierProposal,
        amount: "3750.00",
        now: new Date(),
      });
      await approveCommitment(tx, { proposalId: earlierProposal, now: new Date() });
    });
    await withWorkflowFeaturesForTest(["household_caps"], () =>
      propose(app.id, { proposedAmount: 6750 })
    );
    expect((await proposedEvent(app.id)).metadata).toMatchObject({
      cap: { capAmount: 15000, committed: 3750 },
    });
    expect(cap.capCheck).not.toHaveBeenCalled();
  });

  it("T23 بلا سقف وبلا أسرة يمر بالميزة بلا التزام، وفي الحدث «لا سقف مضبوط»", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: null,
      recipientType: "applicant",
      period: "one_time",
    });
    const app = await decided({ recommendedAmount: "2250.00" });
    await withWorkflowFeaturesForTest(["household_caps"], () =>
      propose(app.id, { proposedAmount: 2250 })
    );
    expect((await proposedEvent(app.id)).metadata).toMatchObject({ cap: "no_cap_configured" });
    expect(await commitmentsOf(app.id)).toEqual([]);
  });

  // ── وIDOR والقراءة ──

  it("لا كاتب يغيّر مبلغ اقتراح أو مستلمه أو شروط صرفه أو رموزه المختومة بعد إنشائه، بلا تغيير في الحارس", async () => {
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (
          /\.ts$/.test(name) &&
          !/\.test\.ts$|\.support\.ts$/.test(name) &&
          !path.includes(join("server", "test"))
        )
          files.push(path);
      }
    };
    walk(root);
    const frozen =
      /\b(proposedAmount|benefitRuleId|proposalHash|disbursementConditions|pendingDecisionCodes|pendingDecisionCode|recipientType)\s*:/;
    const offenders: string[] = [];
    for (const file of files)
      for (const match of readFileSync(file, "utf8").matchAll(
        /update\(applicationBenefitProposals\)\s*\.set\(\{([^}]*)\}/g
      ))
        if (frozen.test(match[1])) offenders.push(`${relative(root, file)}: ${match[1].trim()}`);
    expect(offenders).toEqual([]);
  });

  it("IDOR: اقتراح لطلب آخر في خطوة على هذا الطلب FORBIDDEN، ولا يُكتب اعتماد", async () => {
    await rule({
      benefitType: "committee_amount_within_cap",
      capAmount: "15000.00",
      recipientType: "applicant",
      period: "one_time",
    });
    const first = await decided({ recommendedAmount: "3000.00" });
    const second = await decided({ recommendedAmount: "3000.00" });
    const foreign = await underApproval(second.id, { proposedAmount: 3000 });
    await underApproval(first.id, { proposedAmount: 3000 });
    const ctx = contextFor(seed.users.approval_authority, ["approval_authority"]);
    await expect(
      runTransitions(ctx, {
        applicationId: first.id,
        idempotencyKey: key(),
        steps: [
          step(
            "approve_benefit",
            { proposalId: foreign.proposalId, proposalHash: foreign.proposalHash, note: NOTE },
            approveBenefitHandler
          ),
        ],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await proposalRow(foreign.proposalId)).status).toBe("approved");
  });

  it("getForApplication: كل الرموز المختومة بحالاتها الثلاث، ومستوى الاعتماد null لغير النفقة الجدولية، وعرض مخرج المبلغ من تقييم حزمة القرار الساري", async () => {
    await nafaqaRule();
    await amountPolicy();
    // نسخة بلا حد أدنى وسجل قبل حسم القاعدة: حاجب، ثم يُحسم في الاختبار.
    await registerBeforeResolution(t.db, "nafaqa-minimum-amount", "nafaqa-multiplier");
    const app = await decided({ tableAmount: "2700.00" });
    await outputs(app.id, amountOutput("2700.00", "higher", ["nafaqa-multiplier"]));
    await propose(app.id, { proposedAmount: 1100 });
    await resolve("nafaqa-multiplier");
    const view = await researcher().getForApplication({ applicationId: app.id });
    expect(view.proposals[0]).toMatchObject({
      approvalTier: "standard",
      decisionCodes: [
        { code: "nafaqa-minimum-amount", status: "blocking" },
        { code: "nafaqa-multiplier", status: "resolved" },
      ],
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionStatus: "blocking",
      pendingDecisionOpen: true,
      disbursementConditions: [],
    });
    expect(view.amountOutput).toMatchObject({
      tableAmount: "2700.00",
      approvalTier: "higher",
      outOfDomain: null,
      estimateAmount: null,
      notes: [
        { code: "nafaqa-minimum-amount", blocking: false },
        { code: "income-government-support", blocking: false },
      ],
    });
    expect(view.classification).toBeNull();
  });
});
