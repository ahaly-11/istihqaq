/**
 * وصل الالتزامات في T23-T26 وT22 على MySQL حقيقية عبر المنفّذ: الطلب له أسرة مكتوبة مباشرة في الاختبار.
 * T23 يكتب pending_approval بمفتاح حاجة رمز المنتج، وT25 المكتمل approved بنافذة من تاريخ الاعتماد، وT24 بالرفض وT26
 * وT22 released مرة واحدة بالسبب. وبلا أسرة لا صف. ولا صف يُحذف. والفحوص household_linked وcap_check خلف «الأسرة والسقف» غير المفعّلة هنا.
 */
import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  benefitCommitments,
  households,
  supportApplications,
  supportTypes,
} from "../drizzle/schema";
import type { Role } from "@shared/permissions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "./test/db";
import { actors, contextFor, key } from "./routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./routers/applicationFlow.decision.support";
import { benefitsRouter } from "./routers/benefits";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("./storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const RATIONALE = "اقتراح منفعة ثابتة بحسب قاعدة النسخة بعد القرار.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";
const REASON = "يحتاج الاقتراح إلى تعديل المبلغ بعد مراجعة المستندات الداعمة.";

describeWithMysql("وصل الالتزامات بالبطاقات T23-T26 وT22", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const benefits = (id: number, roles: Role[]) =>
    benefitsRouter.createCaller(contextFor(id, roles));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
    await fx.benefitRule();
  });

  const researcher = () => benefits(seed.users.researcher, ["researcher"]);
  const reviewer = () => benefits(seed.users.chair2, ["committee_chair"]);
  const authority = () => benefits(seed.users.approval_authority, ["approval_authority"]);
  const authority2 = () => benefits(seed.users.authority2, ["approval_authority"]);
  const commitmentsOf = (applicationId: number) =>
    t.db
      .select()
      .from(benefitCommitments)
      .where(eq(benefitCommitments.applicationId, applicationId));

  /** طلب محسوم بالاعتماد (T20)، ومعه أسرة مكتوبة مباشرة إن طُلبت، ثم اقتراح (T23). */
  async function proposed(withHousehold: boolean) {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
    let householdId: number | null = null;
    if (withHousehold) {
      householdId = Number(
        (await t.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0]
          .insertId
      );
      await t.db
        .update(supportApplications)
        .set({ householdId })
        .where(eq(supportApplications.id, id));
    }
    const result = await researcher().propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    } as Parameters<ReturnType<typeof researcher>["propose"]>[0]);
    return { id, householdId, ...result };
  }
  const review = (proposalId: number, status: "approved" | "rejected" = "approved") =>
    reviewer().reviewProposal({ proposalId, status, note: NOTE, idempotencyKey: key() });
  const approve = (proposalId: number, proposalHash: string, caller = authority()) =>
    caller.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey: key() });

  it("T23 بأسرة يكتب pending_approval بمفتاح حاجة رمز المنتج ومبلغ الاقتراح، ثم T25 المكتمل approved من تاريخ الاعتماد، ثم T22 released، ولا حذف. وبلا أسرة لا صف", async () => {
    const [type] = await t.db
      .select({ code: supportTypes.code })
      .from(supportTypes)
      .where(eq(supportTypes.id, seed.supportTypeId));
    const app = await proposed(true);
    const [pending] = await commitmentsOf(app.id);
    expect(pending).toMatchObject({
      householdId: app.householdId,
      supportTypeId: seed.supportTypeId,
      needKey: type.code,
      proposalId: app.proposalId,
      amount: app.proposedAmount,
      status: "pending_approval",
      source: "workflow",
      releasedAt: null,
    });
    await review(app.proposalId);
    await approve(app.proposalId, app.proposalHash);
    expect((await commitmentsOf(app.id))[0].status).toBe("pending_approval");
    const before = new Date(Math.floor(Date.now() / 1000) * 1000);
    await approve(app.proposalId, app.proposalHash, authority2());
    const [approved] = await commitmentsOf(app.id);
    expect(approved.status).toBe("approved");
    expect(approved.countedFrom.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(approved.countedUntil.getUTCFullYear() - approved.countedFrom.getUTCFullYear()).toBe(1);
    await as.authority.reopenDecision({
      applicationId: app.id,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار وأثره على المنفعة.",
      idempotencyKey: key(),
    });
    const released = await commitmentsOf(app.id);
    expect(released).toHaveLength(1);
    expect(released[0]).toMatchObject({
      id: pending.id,
      status: "released",
      releaseReason: "decision_reopened",
    });

    const plain = await proposed(false);
    expect(await commitmentsOf(plain.id)).toEqual([]);
  });

  it("T24 بالرفض يحرر بسبب review_rejected، وT26 بالإعادة proposal_returned وبالرفض proposal_rejected، ثم اقتراح جديد التزام جديد", async () => {
    const rejectedInReview = await proposed(true);
    await review(rejectedInReview.proposalId, "rejected");
    expect(await commitmentsOf(rejectedInReview.id)).toMatchObject([
      { status: "released", releaseReason: "review_rejected" },
    ]);

    const returned = await proposed(true);
    await review(returned.proposalId);
    await authority().returnProposal({
      proposalId: returned.proposalId,
      reason: REASON,
      idempotencyKey: key(),
    });
    expect(await commitmentsOf(returned.id)).toMatchObject([
      { status: "released", releaseReason: "proposal_returned" },
    ]);
    // اقتراح جديد بعد الإعادة: التزام ثانٍ معلّق، والأول محرَّر باقٍ.
    const again = await researcher().propose({
      applicationId: returned.id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    } as Parameters<ReturnType<typeof researcher>["propose"]>[0]);
    expect((await commitmentsOf(returned.id)).map(row => [row.proposalId, row.status])).toEqual([
      [returned.proposalId, "released"],
      [again.proposalId, "pending_approval"],
    ]);

    const rejected = await proposed(true);
    await review(rejected.proposalId);
    await authority().rejectProposal({
      proposalId: rejected.proposalId,
      reason: REASON,
      idempotencyKey: key(),
    });
    expect(await commitmentsOf(rejected.id)).toMatchObject([
      { status: "released", releaseReason: "proposal_rejected" },
    ]);
  });
});
