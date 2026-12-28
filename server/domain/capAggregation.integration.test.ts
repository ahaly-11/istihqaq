/**
 * السقف المجمّع للأسرة على MySQL 8 حقيقية
 *  - capCheck: يقفل الأسرة ثم يجمع المحتسب (pending_approval وapproved داخل النافذة) ويقارن. المحرَّر وما انتهت نافذته لا يُحسبان.
 *  - T23 عبر المنفّذ بـ withWorkflowFeaturesForTest (ميزة الأسرة والسقف مفعّلة): household_linked (cap_scope_unresolved بسقف وبلا أسرة فقط) وcap_check
 *    (cap_exceeded بما يتجاوز المتبقي)، واقتراحان متزامنان لطلبين في أسرة واحدة: واحد يُكتب والآخر cap_exceeded.
 *  - T29 cap_not_exceeded لقبول «طلب استثناء» وحده بمبلغ حزمة القرار المعترض عليه وexcludeApplicationId.
 * مثبّتات الاختبار: قاعدة caseworker_proposal بسقف 15,000، والالتزامات بوصل الأساس (commitments.ts).
 */
import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  applicationAppeals,
  applicationBenefitProposals,
  benefitCommitments,
  benefitRules,
  households,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { actors, contextFor, key } from "../routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "../routers/applicationFlow.decision.support";
import { benefitsRouter } from "../routers/benefits";
import { withWorkflowFeaturesForTest } from "../workflow/featureFlags";
import {
  insertBackfilledCommitment,
  releaseCommitments,
  writePendingCommitment,
} from "../workflow/commitments";
import { lockApplication } from "../workflow/executor";
import { workflowCauseOf, type Tx } from "../workflow/contract";
import {
  CAP_SCOPE_UNRESOLVED_MESSAGE,
  capCheck,
  capExceededMessage,
  capNotExceededCheck,
} from "./capAggregation";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 180_000 });

const RATIONALE = "اقتراح منفعة بمبلغ يحدده الدارس ضمن سقف المنتج.";
/** سقف البرنامج في هذه الاختبارات. */
const CAP = "15000.00";
const DAY = 86_400_000;

describeWithMysql("السقف المجمّع للأسرة (cap-scope) على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const researcher = () =>
    benefitsRouter.createCaller(contextFor(seed.users.researcher, ["researcher"] as Role[]));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const newHousehold = async () =>
    Number(
      (await t.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0].insertId
    );
  const typeCode = async () =>
    (
      await t.db
        .select({ code: supportTypes.code })
        .from(supportTypes)
        .where(eq(supportTypes.id, seed.supportTypeId))
    )[0].code;
  /** طلب محسوم بالاعتماد (T20)، ومرتبط بأسرة إن أُعطيت (مثبّت: الربط الحقيقي في casework.household.integration.test.ts). */
  async function decided(
    householdId: number | null,
    roundOptions: Parameters<typeof fx.closedRound>[1] = {}
  ) {
    const id = await fx.submitVerified();
    await fx.closedRound(id, roundOptions);
    await as.chair.decide({
      applicationId: id,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
    if (householdId !== null)
      await t.db
        .update(supportApplications)
        .set({ householdId })
        .where(eq(supportApplications.id, id));
    return id;
  }
  const propose = (applicationId: number, proposedAmount?: number) =>
    researcher().propose({
      applicationId,
      rationale: RATIONALE,
      idempotencyKey: key(),
      ...(proposedAmount !== undefined ? { proposedAmount } : {}),
    });
  const proposeGated = (applicationId: number, proposedAmount?: number) =>
    withWorkflowFeaturesForTest(["household_caps"], () => propose(applicationId, proposedAmount));
  const rejection = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      caught => caught
    );
    expect(error, "يُتوقع رفض").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      ...(workflowCauseOf(error) ?? {}),
      message: (error as Error).message,
    };
  };

  it("capCheck بمجموع ثلاثة بنود فوق السقف exceeded، وعند السقف بالضبط ok بمتبقٍّ صفر (لا سقف مستقل لكل بند)", async () => {
    const householdId = await newHousehold();
    const items = [6000, 5250, 4500];
    const now = new Date();
    const check = (amount: number) =>
      t.db.transaction(tx =>
        capCheck(tx as unknown as Tx, {
          householdId,
          supportTypeId: seed.supportTypeId,
          needKey: "x",
          amount,
          capAmount: Number(CAP),
          now,
        })
      );
    expect(await check(items.reduce((sum, value) => sum + value, 0))).toEqual({
      kind: "exceeded",
      capAmount: 15000,
      committed: 0,
      requested: 15750,
      messageAr: capExceededMessage(15000),
    });
    expect(await check(15000)).toEqual({
      kind: "ok",
      capAmount: 15000,
      committed: 0,
      remaining: 0,
    });
  });

  it("الالتزام المحرَّر لا يُحسب، وما انتهت نافذته (12 شهرًا، cap-window) لا يُحسب، والمعلّق والمعتمد داخل النافذة يُحسبان", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: CAP,
      formulaSchema: { kind: "caseworker_proposal" },
    });
    const householdId = await newHousehold();
    const needKey = await typeCode();
    const appIds = [
      await decided(householdId),
      await decided(householdId),
      await decided(householdId),
      await decided(householdId),
    ];
    const proposalIds: number[] = [];
    for (const [index, id] of appIds.entries())
      proposalIds.push((await propose(id, 750 * (index + 1))).proposalId);
    // الصفوف من وصل الأساس (T23 بأسرة)؛ يُحرَّر الأول، ويُعاد كتابة الثاني تعبئةً قديمة بنافذة منتهية على اقتراح منفصل.
    await t.db.transaction(async tx => {
      await releaseCommitments(tx as unknown as Tx, {
        proposalIds: [proposalIds[0]],
        reason: "review_rejected",
        now: new Date(),
      });
    });
    const stale = await t.db.insert(applicationBenefitProposals).values({
      applicationId: appIds[1],
      policyVersionId: seed.policyVersionId,
      proposedAmount: "6750.00",
      status: "approved",
      rationale: RATIONALE,
      createdByUserId: seed.users.researcher,
      createdAt: new Date(Date.now() - 400 * DAY),
    });
    await t.db.transaction(tx =>
      insertBackfilledCommitment(tx as unknown as Tx, {
        householdId,
        supportTypeId: seed.supportTypeId,
        needKey,
        applicationId: appIds[1],
        proposalId: Number(stale[0].insertId),
        amount: "6750.00",
        status: "approved",
        countedFrom: new Date(Date.now() - 400 * DAY),
      })
    );
    const result = await t.db.transaction(tx =>
      capCheck(tx as unknown as Tx, {
        householdId,
        supportTypeId: seed.supportTypeId,
        needKey,
        amount: 0,
        capAmount: 15000,
        now: new Date(),
      })
    );
    // المحتسب = 1,500 + 2,250 + 3,000 (المحرَّر 750 والقديم 6,750 خارج المجموع).
    expect(result).toEqual({ kind: "ok", capAmount: 15000, committed: 6750, remaining: 8250 });
    // excludeApplicationId (T29) يستبعد التزامات الطلب نفسه.
    expect(
      await t.db.transaction(tx =>
        capCheck(tx as unknown as Tx, {
          householdId,
          supportTypeId: seed.supportTypeId,
          needKey,
          amount: 0,
          capAmount: 15000,
          now: new Date(),
          excludeApplicationId: appIds[3],
        })
      )
    ).toMatchObject({ committed: 3750 });
    // منتج آخر أو حاجة أخرى نطاق آخر.
    expect(
      await t.db.transaction(tx =>
        capCheck(tx as unknown as Tx, {
          householdId,
          supportTypeId: seed.supportTypeId,
          needKey: "حاجة_أخرى",
          amount: 0,
          capAmount: 15000,
          now: new Date(),
        })
      )
    ).toMatchObject({ committed: 0 });
  });

  it("طلبان للأسرة نفسها في المنتج خلال 12 شهرًا: الثاني cap_exceeded في T23 بما يتجاوز المتبقي، وبالمتبقي بالضبط يُقبل", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: CAP,
      formulaSchema: { kind: "caseworker_proposal" },
    });
    const householdId = await newHousehold();
    const first = await decided(householdId);
    const second = await decided(householdId);
    await proposeGated(first, 11250);
    const refused = await rejection(proposeGated(second, 4500));
    expect(refused).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_exceeded"],
      message: capExceededMessage(15000),
    });
    expect(
      await t.db
        .select()
        .from(applicationBenefitProposals)
        .where(eq(applicationBenefitProposals.applicationId, second))
    ).toEqual([]);
    const accepted = await proposeGated(second, 3750);
    expect(accepted.proposedAmount).toBe("3750.00");
    const rows = await t.db
      .select({
        applicationId: benefitCommitments.applicationId,
        status: benefitCommitments.status,
        amount: benefitCommitments.amount,
      })
      .from(benefitCommitments)
      .where(eq(benefitCommitments.householdId, householdId));
    expect(rows.sort((a, b) => a.applicationId - b.applicationId)).toEqual([
      { applicationId: first, status: "pending_approval", amount: "11250.00" },
      { applicationId: second, status: "pending_approval", amount: "3750.00" },
    ]);
    // «الأسرة والسقف» مفعّلة بالقيمة الثابتة: طلب ثالث بلا تجاوز يُرفض cap_exceeded (المتبقي صفر)، ولا يمر إلا بتعطيل الميزة.
    const third = await decided(householdId);
    expect(await rejection(propose(third, 750))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_exceeded"],
    });
    expect((await withWorkflowFeaturesForTest([], () => propose(third, 750))).proposedAmount).toBe(
      "750.00"
    );
  });

  it("cap_scope_unresolved فقط حين يكون للقاعدة سقف: بسقف وبلا أسرة يُرفض برسالة الربط، وبلا سقف وبلا أسرة يمر", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: CAP,
      formulaSchema: { kind: "caseworker_proposal" },
    });
    const noHousehold = await decided(null);
    const refused = await rejection(proposeGated(noHousehold, 750));
    expect(refused).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_scope_unresolved"],
      message: CAP_SCOPE_UNRESOLVED_MESSAGE,
    });
    await t.db
      .update(benefitRules)
      .set({ capAmount: null })
      .where(eq(benefitRules.policyVersionId, seed.policyVersionId));
    expect((await proposeGated(noHousehold, 750)).proposedAmount).toBe("750.00");
    expect(
      await t.db
        .select()
        .from(benefitCommitments)
        .where(eq(benefitCommitments.applicationId, noHousehold))
    ).toEqual([]);
  });

  it("التزامن: اقتراحان متزامنان (Promise.all) لطلبين في أسرة واحدة مجموعهما فوق السقف: واحد يُكتب والآخر cap_exceeded (قفل households FOR UPDATE)", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: CAP,
      formulaSchema: { kind: "caseworker_proposal" },
    });
    const householdId = await newHousehold();
    const a = await decided(householdId);
    const b = await decided(householdId);
    const outcomes = await withWorkflowFeaturesForTest(["household_caps"], () =>
      Promise.allSettled([propose(a, 9000), propose(b, 9000)])
    );
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failed = outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult;
    expect(workflowCauseOf(failed.reason)?.stops).toEqual(["cap_exceeded"]);
    const rows = await t.db
      .select({ amount: benefitCommitments.amount })
      .from(benefitCommitments)
      .where(eq(benefitCommitments.householdId, householdId));
    expect(rows).toEqual([{ amount: "9000.00" }]);
  });

  it("T29 cap_not_exceeded: قبول «طلب استثناء» بمبلغ حزمة القرار فوق المتبقي يُرفض، ويستبعد التزامات الطلب نفسه، وغير ذلك يمر", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: CAP,
      formulaSchema: { kind: "caseworker_proposal" },
    });
    const householdId = await newHousehold();
    const other = await decided(householdId);
    await propose(other, 11250);
    const appealed = await decided(householdId, { recommendedAmount: "4500.00" });
    const [row] = await t.db
      .select({ currentDecisionId: supportApplications.currentDecisionId })
      .from(supportApplications)
      .where(eq(supportApplications.id, appealed));
    const appeal = async (type: "exception_request" | "data_correction") =>
      Number(
        (
          await t.db.insert(applicationAppeals).values({
            applicationId: appealed,
            decisionId: row.currentDecisionId!,
            type,
            status: "under_review",
            statement: "أطلب استثناءً من القاعدة لظرف الأسرة.",
            filedByUserId: seed.users.applicant,
            filedAt: new Date(),
            openKey: null,
          })
        )[0].insertId
      );
    const exceptionId = await appeal("exception_request");
    const correctionId = await appeal("data_correction");
    const run = (input: Record<string, unknown>) =>
      t.db.transaction(async tx => {
        const locked = await lockApplication(tx as unknown as Tx, appealed);
        return capNotExceededCheck({
          tx: tx as unknown as Tx,
          app: locked,
          axes: locked.axes,
          actor: contextFor(seed.users.approval_authority, ["approval_authority"]),
          card: TRANSITIONS.resolve_appeal,
          input,
          now: new Date(),
          config: {} as never,
        });
      });
    expect(await run({ appealId: exceptionId, outcome: "accepted" })).toEqual({
      ok: false,
      stops: ["cap_exceeded"],
      message: capExceededMessage(15000),
    });
    expect(await run({ appealId: exceptionId, outcome: "rejected" })).toEqual({ ok: true });
    expect(await run({ appealId: correctionId, outcome: "accepted" })).toEqual({ ok: true });
    // التزام الطلب المعترض نفسه لا يُحسب عليه (excludeApplicationId): بعد تحرير التزام الطلب الآخر، التزام سابق للطلب نفسه بـ 11,250 لا يمنع
    // قبول استثنائه بـ 4,500 (ولو حُسب لبلغ 15,750).
    const [otherProposal] = await t.db
      .select({ id: applicationBenefitProposals.id })
      .from(applicationBenefitProposals)
      .where(eq(applicationBenefitProposals.applicationId, other));
    await t.db.transaction(tx =>
      releaseCommitments(tx as unknown as Tx, {
        proposalIds: [otherProposal.id],
        reason: "review_rejected",
        now: new Date(),
      })
    );
    const own = await t.db.insert(applicationBenefitProposals).values({
      applicationId: appealed,
      policyVersionId: seed.policyVersionId,
      proposedAmount: "11250.00",
      status: "proposed",
      rationale: RATIONALE,
      createdByUserId: seed.users.researcher,
      createdAt: new Date(),
    });
    await t.db.transaction(async tx => {
      await writePendingCommitment(tx as unknown as Tx, {
        householdId,
        supportTypeId: seed.supportTypeId,
        needKey: await typeCode(),
        applicationId: appealed,
        proposalId: Number(own[0].insertId),
        amount: "11250.00",
        now: new Date(),
      });
    });
    expect(await run({ appealId: exceptionId, outcome: "accepted" })).toEqual({ ok: true });
    // معرّف اعتراض لا يخص الطلب: لا يُقرأ (IDOR)، فيُرفض.
    await expect(run({ appealId: exceptionId + 750, outcome: "accepted" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
