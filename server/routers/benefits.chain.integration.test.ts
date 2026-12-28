/**
 * سلسلة المنفعة بعد القرار على MySQL حقيقية عبر المنفّذ (T23 إلى T26، والقاعدتان 1 و4، وموجّه benefits):
 * الاقتراح مرتبط بالقرار الساري وحزمته ولا يتجاوز ما قررته اللجنة ولا السقف، والمراجعة لغير المقترح، والاعتماد بثلاث نتائج من صاحب
 * الاعتماد ببصمة المعروض، ورمز القرار المفتوح يحجب الاعتماد، وبوابة الصرف (وحدة الصرف معطّلة في هذا الإصدار)، وإسقاط اللجنة بلا المستلم، وعرض المالية
 * بالمحاور، وإعادة الفتح تبطل المنفعة المعتمدة، وحارس عدم تغيير الاقتراح بعد إنشائه، والتزامن.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  applicationBenefitProposals,
  applicationEvaluations,
  applicationEvents,
  benefitProposalApprovals,
  caseStudyTasks,
  institutionalDecisions,
  supportApplications,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { proposalContentHash } from "../domain/deliberation/packageHash";
import { actors, contextFor, key } from "./applicationFlow.contexts.support";
import {
  APPLICANT_REASON,
  APPROVAL_REASON,
  decisionFixture,
} from "./applicationFlow.decision.support";
import { benefitsRouter } from "./benefits";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const RATIONALE = "اقتراح منفعة ثابتة بحسب قاعدة النسخة بعد القرار.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";

describeWithMysql("المنفعة: الاقتراح والمراجعة والاعتماد بثلاث نتائج وبوابة الصرف", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const benefits = (id: number, roles: Role[]) =>
    benefitsRouter.createCaller(contextFor(id, roles));
  let researcher: ReturnType<typeof benefits>;
  let reviewer: ReturnType<typeof benefits>;
  let authority: ReturnType<typeof benefits>;
  let authority2: ReturnType<typeof benefits>;

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
    researcher = benefits(seed.users.researcher, ["researcher"]);
    reviewer = benefits(seed.users.chair2, ["committee_chair"]);
    authority = benefits(seed.users.approval_authority, ["approval_authority"]);
    authority2 = benefits(seed.users.authority2, ["approval_authority"]);
  });

  const stopsOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (failure: unknown) => failure
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      ...workflowCauseOf(error),
    };
  };
  const proposalsOf = (id: number) =>
    t.db
      .select()
      .from(applicationBenefitProposals)
      .where(eq(applicationBenefitProposals.applicationId, id));
  const approvalsOf = (proposalId: number) =>
    t.db
      .select()
      .from(benefitProposalApprovals)
      .where(eq(benefitProposalApprovals.proposalId, proposalId));

  /** طلب محسوم بالاعتماد (T20) على جولة إجماع، بقاعدة منفعة النسخة. */
  async function approvedApplication(round: Parameters<typeof fx.closedRound>[1] = {}) {
    const id = await fx.submitVerified();
    const { roundId, packageId } = await fx.closedRound(id, round);
    await as.chair.decide({
      applicationId: id,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
    return { id, roundId, packageId };
  }
  const propose = (id: number, extra: Record<string, unknown> = {}, caller = researcher) =>
    caller.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof researcher.propose>[0]);
  const review = (
    proposalId: number,
    status: "approved" | "rejected" = "approved",
    caller = reviewer
  ) => caller.reviewProposal({ proposalId, status, note: NOTE, idempotencyKey: key() });
  const approve = (proposalId: number, proposalHash: string, caller = authority) =>
    caller.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey: key() });
  /** اقتراح روجع وأُحيل للاعتماد (المنحة under_approval). */
  async function underApproval(round: Parameters<typeof fx.closedRound>[1] = {}) {
    const app = await approvedApplication(round);
    const proposed = await propose(app.id);
    await review(proposed.proposalId);
    return { ...app, ...proposed };
  }

  // ── T23 ──

  it("T23 بعد قرار approved يمر بلا final_state_locked، وhousehold_linked وcap_check (مفعّلان) يمران لقاعدة بلا سقف وطلب بلا أسرة، مرتبطًا بالقرار الساري وحزمته وببصمة المعروض", async () => {
    await fx.benefitRule();
    const { id, packageId } = await approvedApplication();
    const app = await fx.appRow(id);
    expect(app).toMatchObject({ requestStatus: "decided", grantStatus: "undetermined" });
    const proposed = await propose(id);
    expect(proposed).toMatchObject({
      success: true,
      proposedAmount: "1000.00",
      axes: { request: "decided", grant: "proposed" },
    });
    const [row] = await proposalsOf(id);
    expect(row).toMatchObject({
      status: "proposed",
      decisionId: app.currentDecisionId,
      packageId,
      proposedAmount: "1000.00",
      policyCapAmount: null,
      proposalHash: proposed.proposalHash,
      pendingDecisionCode: null,
      createdByUserId: seed.users.researcher,
    });
    // لا سقف ولا أسرة: لا التزام، ولا cap_scope_unresolved.
    expect(app.householdId).toBeNull();
    expect(proposed.proposalHash).toBe(
      proposalContentHash({
        applicationId: id,
        decisionId: app.currentDecisionId,
        packageId,
        proposedAmount: "1000.00",
        recipientType: "applicant",
        rationale: RATIONALE,
      })
    );
    const [event] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "benefit_proposed")
        )
      );
    expect(event.metadata).toMatchObject({
      proposalId: row.id,
      decisionId: app.currentDecisionId,
      packageId,
      proposalHash: proposed.proposalHash,
    });
    expect(event.applicantMessage ?? "").not.toContain("1000");
  });

  it("T23 لا يتجاوز ما قررته اللجنة (amount_exceeds_presented) ولا السقف ولو بسبب استثناء نصي، وما ضمنهما يُقبل", async () => {
    await fx.benefitRule({
      benefitType: "caseworker_proposal",
      fixedAmount: null,
      capAmount: "2000.00",
    });
    const { id } = await approvedApplication({ recommendedAmount: "800.00" });
    // منتج بسقف: بلا أسرة cap_scope_unresolved، ثم بأسرة تُفحص المبالغ.
    expect(await stopsOf(propose(id, { proposedAmount: 750 }))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["cap_scope_unresolved"],
    });
    await fx.household(id);
    expect(await stopsOf(propose(id))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    expect(await stopsOf(propose(id, { proposedAmount: 900 }))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["amount_exceeds_presented"],
      message: expect.stringContaining("800.00"),
    });
    // فوق سقف القاعدة: amount_exceeds_presented، ومعه cap_exceeded من السقف المجمّع للأسرة (cap_check).
    expect(
      await stopsOf(
        propose(id, {
          proposedAmount: 2500,
          exceptionReason: "ضرورة موثقة تتجاوز السقف الاعتيادي للقاعدة.",
        })
      )
    ).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["amount_exceeds_presented", "cap_exceeded"],
      message: expect.stringContaining("سقف المنفعة (2000.00)"),
    });
    expect(await proposalsOf(id)).toHaveLength(0);
    await expect(propose(id, { proposedAmount: 750 })).resolves.toMatchObject({
      proposedAmount: "750.00",
    });
  });

  it("T23 يُرفض قبل القرار وبعد قرار رفض وبلا قاعدة منفعة، ولا يُنشأ اقتراح ثانٍ ما دام الأول نشطًا", async () => {
    const pending = await fx.submitVerified();
    expect(await stopsOf(propose(pending))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    const noRule = await approvedApplication();
    expect(await stopsOf(propose(noRule.id))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    await fx.benefitRule();
    const rejected = await fx.submitVerified();
    await fx.closedRound(rejected, { category: "minority" });
    await as.chair.decide({
      applicationId: rejected,
      result: "rejected",
      decisionReason: "رفض موثق على نتيجة الجولة.",
      applicantReasonAr: APPLICANT_REASON,
      idempotencyKey: key(),
    });
    expect(await stopsOf(propose(rejected))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    await propose(noRule.id);
    expect(await stopsOf(propose(noRule.id))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    expect(await proposalsOf(noRule.id)).toHaveLength(1);
  });

  it("القاعدة 1: لا صاحب الطلب ولا من أدخله بالنيابة يقترح منفعته أو يراجعها أو يعتمدها (FORBIDDEN قبل المنفّذ وتحته)", async () => {
    await fx.benefitRule();
    const { id } = await approvedApplication();
    await t.db
      .update(supportApplications)
      .set({ submittedByUserId: seed.users.chair2 })
      .where(eq(supportApplications.id, id));
    await expect(
      propose(id, {}, benefits(seed.users.applicant, ["researcher"]))
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("صاحب الطلب") });
    const { proposalId, proposalHash } = await propose(id);
    await expect(
      review(proposalId, "approved", benefits(seed.users.chair2, ["committee_chair"]))
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("بالنيابة") });
    await review(proposalId, "approved", benefits(seed.users.committee_chair, ["committee_chair"]));
    await expect(
      approve(proposalId, proposalHash, benefits(seed.users.applicant, ["approval_authority"]))
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("صاحب الطلب") });
    await expect(
      approve(proposalId, proposalHash, benefits(seed.users.chair2, ["approval_authority"]))
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("بالنيابة") });
    expect(await approvalsOf(proposalId)).toHaveLength(0);
  });

  // ── T24 ──

  it("T24: المقترح لا يراجع اقتراحه (القاعدة 4، sod_violation)، والمراجعة المستقلة تحيله للاعتماد، والرفض يعيد المنحة غير محددة", async () => {
    await fx.benefitRule();
    const { id } = await approvedApplication();
    const { proposalId } = await propose(id);
    expect(
      await stopsOf(
        review(
          proposalId,
          "approved",
          benefits(seed.users.researcher, ["researcher", "committee_chair"])
        )
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    await expect(review(proposalId)).resolves.toMatchObject({
      status: "approved",
      axes: { grant: "under_approval" },
    });
    expect((await proposalsOf(id))[0]).toMatchObject({
      status: "approved",
      reviewedByUserId: seed.users.chair2,
    });
    expect(await stopsOf(review(proposalId))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["invalid_from_state"],
    });
    const other = await approvedApplication();
    const second = await propose(other.id);
    await expect(review(second.proposalId, "rejected")).resolves.toMatchObject({
      status: "rejected",
      axes: { grant: "undetermined" },
    });
  });

  // ── T25 ──

  it("T25: اعتمادان مستقلان ببصمة المعروض؛ البصمة المختلفة package_stale، والمقترح والمراجع والمعتمد الأول لا يعتمدون، والثالث بعد الاكتمال يُرفض", async () => {
    await fx.benefitRule();
    const { id, proposalId, proposalHash } = await underApproval();
    expect(await stopsOf(approve(proposalId, "f".repeat(64)))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["package_stale"],
    });
    expect(
      await stopsOf(
        approve(
          proposalId,
          proposalHash,
          benefits(seed.users.researcher, ["researcher", "approval_authority"])
        )
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(
      await stopsOf(
        approve(
          proposalId,
          proposalHash,
          benefits(seed.users.chair2, ["committee_chair", "approval_authority"])
        )
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    await expect(approve(proposalId, proposalHash)).resolves.toMatchObject({
      approvalOrder: 1,
      complete: false,
      axes: { grant: "under_approval" },
    });
    expect(await stopsOf(approve(proposalId, proposalHash))).toMatchObject({
      code: "FORBIDDEN",
      stops: ["sod_violation"],
    });
    await expect(approve(proposalId, proposalHash, authority2)).resolves.toMatchObject({
      approvalOrder: 2,
      complete: true,
      axes: { request: "decided", grant: "approved" },
    });
    expect(await approvalsOf(proposalId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ approvalOrder: 1, proposalHash }),
        expect.objectContaining({ approvalOrder: 2, proposalHash }),
      ])
    );
    // صاحب القرار (committee_chair) لا يعتمد أصلًا، فيُختبر «الثالث بعد الاكتمال» بصاحب اعتماد لم يقرر ولم يصوّت.
    expect(
      await stopsOf(
        approve(proposalId, proposalHash, benefits(seed.users.auditor, ["approval_authority"]))
      )
    ).toMatchObject({ code: "BAD_REQUEST", stops: ["invalid_from_state"] });
    expect((await fx.appRow(id)).grantStatus).toBe("approved");
  });

  it("المعتمد مستقل عن قرار اللجنة: لا يعتمد المنفعة من سجّل القرار (T20) ولا مصوّت في جولة القرار (sod_violation)، ويعتمدها غيرهما", async () => {
    await fx.benefitRule();
    const { proposalId, proposalHash } = await underApproval();
    const decider = await stopsOf(
      approve(
        proposalId,
        proposalHash,
        benefits(seed.users.committee_chair, ["committee_chair", "approval_authority"])
      )
    );
    expect(decider).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(decider.message).toContain("سجّل قرار اللجنة");
    const voter = await stopsOf(
      approve(
        proposalId,
        proposalHash,
        benefits(seed.users.committee_member, ["committee_member", "approval_authority"])
      )
    );
    expect(voter).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(voter.message).toContain("صوّت في جولة القرار");
    expect(await approvalsOf(proposalId)).toEqual([]);
    await expect(approve(proposalId, proposalHash)).resolves.toMatchObject({ approvalOrder: 1 });
  });

  it("T25 وnafaqa-minimum-amount: اقتراح يحمل رمز قرار مفتوحًا على المبلغ من تقييم الحزمة لا يُعتمد decision_required(nafaqa-minimum-amount)، ولو كانت البصمة صحيحة", async () => {
    await fx.benefitRule();
    const app = await approvedApplication();
    const [pkgEvaluation] = await t.db
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, app.id));
    await t.raw.query("UPDATE application_evaluations SET outputs = ? WHERE applicationId = ?", [
      JSON.stringify({
        amount: { tableAmount: 1000, pendingDecisionCode: "nafaqa-minimum-amount" },
      }),
      app.id,
    ]);
    expect(pkgEvaluation).toBeDefined();
    const { proposalId, proposalHash } = await propose(app.id);
    expect((await proposalsOf(app.id))[0].pendingDecisionCode).toBe("nafaqa-minimum-amount");
    await review(proposalId);
    expect(await stopsOf(approve(proposalId, proposalHash))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "nafaqa-minimum-amount",
    });
    expect(await approvalsOf(proposalId)).toHaveLength(0);
    // getForApplication يحمل pendingDecisionOpen حيًا من سجل القرارات (decisionCodeOpen نفسه في T25): مفتوح الآن، ثم
    // يصير false بعد حسم، فتفتح الواجهة «اعتماد» دون اقتراح جديد. واللجنة لا تراه (قائمة السماح).
    const before = await researcher.getForApplication({ applicationId: app.id });
    expect(before.proposals.find(proposal => proposal.id === proposalId)).toMatchObject({
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionOpen: true,
    });
    const past = new Date(Date.now() - 60_000);
    const resolved = {
      status: "resolved" as const,
      blocksAutomation: 0,
      resolutionAr: "حُسم في الاختبار",
      approvedByUserId: seed.users.approval_authority,
      approvedAt: past,
      effectiveFrom: past,
    };
    const [existing] = await t.db
      .select({ id: institutionalDecisions.id })
      .from(institutionalDecisions)
      .where(eq(institutionalDecisions.code, "nafaqa-minimum-amount"));
    if (existing)
      await t.db
        .update(institutionalDecisions)
        .set(resolved)
        .where(eq(institutionalDecisions.id, existing.id));
    else
      await t.db.insert(institutionalDecisions).values({
        code: "nafaqa-minimum-amount",
        titleAr: "الحد الأدنى للنفقة",
        questionAr: "سؤال nafaqa-minimum-amount",
        safeConductAr: "التصرف الآمن",
        status: "resolved",
        blocksAutomation: 0,
        resolutionAr: "حُسم في الاختبار",
        ownerLabel: "صاحب الاعتماد",
        sourceRef: "اختبار",
        affectedAreas: ["amount.approved"],
        approvedByUserId: seed.users.approval_authority,
        approvedAt: past,
        effectiveFrom: past,
      });
    const after = await researcher.getForApplication({ applicationId: app.id });
    expect(after.proposals.find(proposal => proposal.id === proposalId)).toMatchObject({
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionOpen: false,
    });
  });

  // ── T26 ──

  it("T26 إعادة: بسبب مكتوب، والاقتراح returned ومهمة غير حاجبة للمقترح، والمنحة غير محددة، ثم اقتراح جديد يغلق المهمة", async () => {
    await fx.benefitRule();
    const { id, proposalId } = await underApproval();
    await expect(
      authority.returnProposal({ proposalId, reason: "قصير", idempotencyKey: key() } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await stopsOf(authority.returnProposal({ proposalId, reason: "    ", idempotencyKey: key() }))
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await stopsOf(
        benefits(seed.users.chair2, ["approval_authority"]).returnProposal({
          proposalId,
          reason: "إعادة من المراجع نفسه لا تُقبل.",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    await expect(
      authority.returnProposal({
        proposalId,
        reason: "المبرر لا يذكر أساس المبلغ؛ أعد صياغته.",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { grant: "undetermined" } });
    expect((await proposalsOf(id))[0]).toMatchObject({
      status: "returned",
      returnReason: "المبرر لا يذكر أساس المبلغ؛ أعد صياغته.",
      returnedAt: expect.any(Date),
    });
    const [task] = await t.db
      .select()
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, id));
    expect(task).toMatchObject({
      status: "open",
      assignedToUserId: seed.users.researcher,
      blocksDecision: 0,
      effectKey: `benefit_return:${proposalId}`,
    });
    await propose(id);
    expect(
      (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, task.id)))[0].status
    ).toBe("completed");
  });

  it("T26 رفض: بيد صاحب الاعتماد بسبب مكتوب، والاقتراح rejected والمنحة غير محددة، ولا يُرفض اقتراح لم يُحل للاعتماد", async () => {
    await fx.benefitRule();
    const { id, proposalId } = await underApproval();
    await expect(
      authority.rejectProposal({
        proposalId,
        reason: "المبلغ لا يتسق مع ما قررته اللجنة.",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { grant: "undetermined" } });
    expect((await proposalsOf(id))[0]).toMatchObject({
      status: "rejected",
      rejectedByAuthorityUserId: seed.users.approval_authority,
    });
    const fresh = await propose(id);
    expect(
      await stopsOf(
        authority.rejectProposal({
          proposalId: fresh.proposalId,
          reason: "رفض قبل المراجعة لا يُقبل.",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST", stops: ["invalid_from_state"] });
  });

  it("IDOR: معرّف الاقتراح يُحمَّل في الخادم ويُشتق منه الطلب؛ غير الموجود NOT_FOUND، وصاحب طلب آخر يُفحص على طلب الاقتراح لا على ما يدّعيه", async () => {
    await fx.benefitRule();
    const { proposalId, proposalHash } = await underApproval();
    await expect(approve(999_999, proposalHash)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      authority.returnProposal({
        proposalId: 999_999,
        reason: "إعادة اقتراح غير موجود.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      approve(proposalId, proposalHash, benefits(seed.users.applicant, ["approval_authority"]))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      authority.recordApproval({
        proposalId,
        proposalHash,
        note: NOTE,
        idempotencyKey: key(),
        applicationId: 1,
      } as never)
    ).resolves.toMatchObject({ approvalOrder: 1 });
  });

  // ── القراءة وبوابة الصرف ──

  it("gateStatus: disbursement_disabled دائمًا، ومعه invalid_from_state قبل اكتمال الاعتماد؛ المالية بعد الاكتمال فقط، وغير المخول FORBIDDEN", async () => {
    await fx.benefitRule();
    const { id, proposalId, proposalHash } = await underApproval();
    const finance = benefits(seed.users.finance, ["finance"]);
    await expect(researcher.gateStatus({ applicationId: id })).resolves.toEqual({
      blockers: ["disbursement_disabled", "invalid_from_state"],
    });
    await expect(finance.gateStatus({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      benefits(seed.users.applicant, ["applicant"]).gateStatus({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await approve(proposalId, proposalHash);
    await approve(proposalId, proposalHash, authority2);
    await expect(finance.gateStatus({ applicationId: id })).resolves.toEqual({
      blockers: ["disbursement_disabled"],
    });
    await expect(authority.gateStatus({ applicationId: id })).resolves.toEqual({
      blockers: ["disbursement_disabled"],
    });
    await expect(finance.gateStatus({ applicationId: 999_999 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("getForApplication بنطاق اللجنة: المبلغ والسقف والحالة فقط، بلا المستلم ولا شروط الصرف ولا الاعتمادات ولا البصمة؛ والباحث يرى المعاينة", async () => {
    await fx.benefitRule({
      recipientType: "landlord",
      recipientGuidance: "يصرف للمؤجر بعقد موثق.",
    });
    const { id, proposalId, proposalHash } = await underApproval();
    await approve(proposalId, proposalHash);
    const member = benefits(seed.users.committee_member, ["committee_member"]);
    const view = await member.getForApplication({ applicationId: id });
    expect(view.recipientPreviews).toEqual([]);
    expect(view.approvals).toEqual([]);
    expect(Object.keys(view.rule ?? {}).sort()).toEqual([
      "benefitType",
      "capAmount",
      "fixedAmount",
      "id",
      "percentageRate",
    ]);
    expect(Object.keys(view.proposals[0]).sort()).toEqual([
      "calculatedAmount",
      "cappedAmount",
      "createdAt",
      "exceptionReason",
      "id",
      "proposedAmount",
      "rationale",
      "reviewedAt",
      "status",
    ]);
    expect(JSON.stringify(view)).not.toMatch(
      /landlord|المؤجر|recipientType|recipientLabel|recipientGuidance|proposalHash|dualApproval|يصرف للمؤجر/
    );
    const full = await researcher.getForApplication({ applicationId: id });
    expect(full.recipientPreviews[0]).toMatchObject({
      proposalId,
      recipientType: "landlord",
      recipientLabel: "المؤجر",
    });
    await expect(
      benefits(seed.users.finance, ["finance"]).getForApplication({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("معاينة المستلم لقاعدة مستلمها الدائن تقول «الدائن» من التسميات المشتركة لا «مقدم الطلب»", async () => {
    await fx.benefitRule({ recipientType: "creditor" });
    const { id, proposalId, proposalHash } = await underApproval();
    await approve(proposalId, proposalHash);
    const full = await researcher.getForApplication({ applicationId: id });
    expect(full.recipientPreviews[0]).toMatchObject({
      proposalId,
      recipientType: "creditor",
      recipientLabel: "الدائن",
    });
  });

  it("approvedList بالمحاور: منحة approved وطلب decided فقط؛ ولا تُعرض منحة cancelled لطلب حالته القديمة approved", async () => {
    await fx.benefitRule();
    const finance = benefits(seed.users.finance, ["finance"]);
    const done = await underApproval();
    await approve(done.proposalId, done.proposalHash);
    await expect(finance.approvedList()).resolves.toMatchObject({ items: [] });
    await approve(done.proposalId, done.proposalHash, authority2);
    const legacy = await underApproval();
    await approve(legacy.proposalId, legacy.proposalHash);
    await approve(legacy.proposalId, legacy.proposalHash, authority2);
    await t.db
      .update(supportApplications)
      .set({ grantStatus: "cancelled", state: "approved" })
      .where(eq(supportApplications.id, legacy.id));
    const listed = await finance.approvedList();
    expect(listed.items.map(item => item.proposalId)).toEqual([done.proposalId]);
    expect(listed.items[0]).toMatchObject({
      amount: "1000.00",
      approvals: { recorded: 2, required: 2, complete: true },
    });
    expect(JSON.stringify(listed)).not.toMatch(/applicantData|verifiedData|iban|bank/i);
  });

  // ── إعادة الفتح ──

  it("إعادة الفتح بعد اكتمال الاعتماد تبطل المنفعة المعتمدة واعتماداتها لا تُحذف، والمنحة cancelled، وتختفي من عرض المالية", async () => {
    await fx.benefitRule();
    const { id, proposalId, proposalHash } = await underApproval();
    await approve(proposalId, proposalHash);
    await approve(proposalId, proposalHash, authority2);
    const reopened = await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار وأثره على المنفعة.",
      idempotencyKey: key(),
    });
    expect(reopened.axes).toMatchObject({ request: "submitted", grant: "cancelled" });
    expect((await proposalsOf(id))[0]).toMatchObject({
      status: "invalidated",
      invalidatedReason: "decision_reopened",
    });
    expect(await approvalsOf(proposalId)).toHaveLength(2);
    await expect(benefits(seed.users.finance, ["finance"]).approvedList()).resolves.toMatchObject({
      items: [],
    });
    // صاحب اعتماد لم يقرر ولم يصوّت (صاحب القرار يُرفض بفصل الواجبات قبل الحالة).
    expect(
      await stopsOf(
        approve(proposalId, proposalHash, benefits(seed.users.auditor, ["approval_authority"]))
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("حارس: لا كاتب في الخادم يغيّر مبلغ اقتراح أو مستلمه أو بصمته بعد إنشائه؛ والتغيير الوحيد إبطال ثم اقتراح جديد", async () => {
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (
          /\.ts$/.test(name) &&
          !/\.test\.ts$|\.support\.ts$/.test(name) &&
          !path.includes(`${join("server", "test")}`)
        )
          files.push(path);
      }
    };
    walk(root);
    const frozen =
      /\b(proposedAmount|calculatedAmount|cappedAmount|benefitRuleId|proposalHash|decisionId|packageId|applicationId|policyCapAmount|tableAmount|rationale)\s*:/;
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(
        /update\(applicationBenefitProposals\)\s*\.set\(\{([^}]*)\}/g
      ))
        if (frozen.test(match[1])) offenders.push(`${relative(root, file)}: ${match[1].trim()}`);
      for (const match of source.matchAll(
        /UPDATE\s+`?application_benefit_proposals`?\s+SET([^;]*?)WHERE/gi
      ))
        if (
          /proposedAmount|cappedAmount|calculatedAmount|proposalHash|benefitRuleId/.test(match[1])
        )
          offenders.push(`${relative(root, file)}: ${match[1].trim()}`);
    }
    expect(offenders).toEqual([]);
    expect(files.some(file => file.endsWith(join("domain", "benefitApproval.ts")))).toBe(true);
  });

  // ── التزامن ──

  it("التزامن: اعتمادان متوازيان من معتمدين مستقلين يكتبان الترتيبين 1 و2 بلا تكرار، والاعتماد والإعادة المتوازيان يتسلسلان تحت القفل بحالة متسقة، والاقتراح المزدوج يكتب واحدًا", async () => {
    await fx.benefitRule();
    const first = await underApproval();
    const outcomes = await Promise.allSettled([
      approve(first.proposalId, first.proposalHash),
      approve(first.proposalId, first.proposalHash, authority2),
    ]);
    expect(outcomes.every(item => item.status === "fulfilled")).toBe(true);
    expect((await approvalsOf(first.proposalId)).map(item => item.approvalOrder).sort()).toEqual([
      1, 2,
    ]);
    expect((await fx.appRow(first.id)).grantStatus).toBe("approved");

    const second = await underApproval();
    const raced = await Promise.allSettled([
      approve(second.proposalId, second.proposalHash),
      authority2.returnProposal({
        proposalId: second.proposalId,
        reason: "إعادة متزامنة مع اعتماد آخر.",
        idempotencyKey: key(),
      }),
    ]);
    expect(raced.filter(item => item.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const [row] = await proposalsOf(second.id);
    const approvals = await approvalsOf(second.proposalId);
    if (row.status === "returned")
      expect((await fx.appRow(second.id)).grantStatus).toBe("undetermined");
    else expect(approvals).toHaveLength(1);

    const third = await approvedApplication();
    const doubled = await Promise.allSettled([propose(third.id), propose(third.id)]);
    expect(doubled.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await proposalsOf(third.id)).toHaveLength(1);
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد الاعتماد المحفوظ بلا سجل ثانٍ", async () => {
    await fx.benefitRule();
    const { proposalId, proposalHash } = await underApproval();
    const idempotencyKey = key();
    const once = await authority.recordApproval({
      proposalId,
      proposalHash,
      note: NOTE,
      idempotencyKey,
    });
    await expect(
      authority.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey })
    ).resolves.toMatchObject({ approvalOrder: once.approvalOrder });
    expect(await approvalsOf(proposalId)).toHaveLength(1);
  });
});
