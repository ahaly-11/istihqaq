/**
 * كاتب الالتزامات الوحيد (server/workflow/commitments.ts) على MySQL حقيقية: الكتابة المعلّقة متساوية الأثر
 * بـ proposalId، والاعتماد يبدأ النافذة من تاريخه لـ 12 شهرًا، والتحرير مرة واحدة بلا حذف، والمجموع المحتسب يستبعد المحرَّر والمنتهي.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationBenefitProposals,
  benefitCommitments,
  households,
  supportApplications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import type { Tx } from "./contract";
import {
  activeCommitmentsTotal,
  approveCommitment,
  countedUntilFor,
  insertBackfilledCommitment,
  releaseCommitments,
  writePendingCommitment,
} from "./commitments";

describeWithMysql("كاتب الالتزامات (commitments.ts) على MySQL", () => {
  const database = useTestDatabase({ bindAppDatabase: false });
  let seed: MiniSeed;
  const tx = () => database.db as unknown as Tx;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const household = async () =>
    Number(
      (await database.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0]
        .insertId
    );
  const application = async (householdId: number) =>
    Number(
      (
        await database.db.insert(supportApplications).values({
          referenceCode: `SUP-W4C-${randomUUID().slice(0, 8)}`,
          applicantUserId: seed.users.applicant,
          supportTypeId: seed.supportTypeId,
          selectedPolicyVersionId: seed.policyVersionId,
          applicantData: {},
          householdId,
        })
      )[0].insertId
    );
  const proposal = async (applicationId: number) =>
    Number(
      (
        await database.db.insert(applicationBenefitProposals).values({
          applicationId,
          policyVersionId: seed.policyVersionId,
          proposedAmount: "1000.00",
          status: "proposed",
          rationale: "مبرر",
          createdByUserId: seed.users.researcher,
        })
      )[0].insertId
    );
  const rows = (applicationId: number) =>
    database.db
      .select()
      .from(benefitCommitments)
      .where(eq(benefitCommitments.applicationId, applicationId));
  const scope = (householdId: number, now: Date, excludeApplicationId?: number) => ({
    householdId,
    supportTypeId: seed.supportTypeId,
    needKey: "need",
    now,
    ...(excludeApplicationId !== undefined ? { excludeApplicationId } : {}),
  });

  it("countedUntilFor: 12 شهرًا بالوقت نفسه، وبتثبيت آخر الشهر", () => {
    expect(countedUntilFor(new Date("2026-03-31T09:30:00Z")).toISOString()).toBe(
      "2027-03-31T09:30:00.000Z"
    );
    expect(countedUntilFor(new Date("2028-02-29T10:00:00Z")).toISOString()).toBe(
      "2029-02-28T10:00:00.000Z"
    );
  });

  it("الكتابة المعلّقة متساوية الأثر بـ proposalId، والاعتماد يكتب countedFrom = now وcountedUntil بعد 12 شهرًا، والتحرير مرة واحدة ولا حذف", async () => {
    const householdId = await household();
    const applicationId = await application(householdId);
    const proposalId = await proposal(applicationId);
    const written = new Date("2026-10-01T08:00:00Z");
    const input = {
      householdId,
      supportTypeId: seed.supportTypeId,
      needKey: "need",
      applicationId,
      proposalId,
      amount: "1500",
      now: written,
    };
    const id = await writePendingCommitment(tx(), input);
    expect(await writePendingCommitment(tx(), { ...input, amount: "9999", now: new Date() })).toBe(
      id
    );
    expect(await rows(applicationId)).toMatchObject([
      {
        id,
        status: "pending_approval",
        source: "workflow",
        amount: "1500.00",
        countedFrom: written,
        countedUntil: new Date("2027-10-01T08:00:00Z"),
        releasedAt: null,
      },
    ]);
    const approvedAt = new Date("2026-11-15T12:00:00Z");
    expect(await approveCommitment(tx(), { proposalId, now: approvedAt })).toBe(true);
    expect(await approveCommitment(tx(), { proposalId, now: new Date() })).toBe(false);
    expect(await rows(applicationId)).toMatchObject([
      {
        status: "approved",
        countedFrom: approvedAt,
        countedUntil: new Date("2027-11-15T12:00:00Z"),
      },
    ]);
    const releasedAt = new Date("2026-12-01T00:00:00Z");
    expect(
      await releaseCommitments(tx(), {
        proposalIds: [proposalId],
        reason: "decision_reopened",
        now: releasedAt,
      })
    ).toBe(1);
    expect(
      await releaseCommitments(tx(), {
        proposalIds: [proposalId],
        reason: "proposal_rejected",
        now: new Date(),
      })
    ).toBe(0);
    expect(
      await releaseCommitments(tx(), {
        proposalIds: [],
        reason: "proposal_rejected",
        now: new Date(),
      })
    ).toBe(0);
    expect(await rows(applicationId)).toMatchObject([
      { id, status: "released", releasedAt, releaseReason: "decision_reopened" },
    ]);
    // المحرَّر لا يعود إلى الاعتماد.
    expect(await approveCommitment(tx(), { proposalId, now: new Date() })).toBe(false);
  });

  it("activeCommitmentsTotal يجمع المعلّق والمعتمد الساري، ويستبعد المحرَّر وما انتهت نافذته والطلب المستثنى، والتعبئة متساوية الأثر", async () => {
    const householdId = await household();
    const other = await household();
    const now = new Date("2026-10-10T10:00:00Z");
    const write = async (amount: string, at: Date, target = householdId) => {
      const applicationId = await application(target);
      const proposalId = await proposal(applicationId);
      await writePendingCommitment(tx(), {
        householdId: target,
        supportTypeId: seed.supportTypeId,
        needKey: "need",
        applicationId,
        proposalId,
        amount,
        now: at,
      });
      return { applicationId, proposalId };
    };
    const pending = await write("1000", now);
    const approved = await write("2000", now);
    await approveCommitment(tx(), { proposalId: approved.proposalId, now });
    const released = await write("4000", now);
    await releaseCommitments(tx(), {
      proposalIds: [released.proposalId],
      reason: "review_rejected",
      now,
    });
    await write("8000", new Date("2025-10-09T10:00:00Z"));
    await write("16000", now, other);
    expect(await activeCommitmentsTotal(tx(), scope(householdId, now))).toBe(3000);
    expect(await activeCommitmentsTotal(tx(), scope(householdId, now, pending.applicationId))).toBe(
      2000
    );
    expect(
      await activeCommitmentsTotal(tx(), { ...scope(householdId, now), needKey: "another" })
    ).toBe(0);
    // التعبئة (--households): source = backfill، ولا يكتب فوق الالتزام القائم.
    const legacyApp = await application(householdId);
    const legacyProposal = await proposal(legacyApp);
    const backfill = {
      householdId,
      supportTypeId: seed.supportTypeId,
      needKey: "need",
      applicationId: legacyApp,
      proposalId: legacyProposal,
      amount: "500.00",
      status: "approved" as const,
      countedFrom: new Date("2026-06-01T00:00:00Z"),
    };
    expect(await insertBackfilledCommitment(tx(), backfill)).toBe(true);
    expect(await insertBackfilledCommitment(tx(), { ...backfill, amount: "900.00" })).toBe(false);
    expect(await rows(legacyApp)).toMatchObject([
      {
        source: "backfill",
        status: "approved",
        amount: "500.00",
        countedUntil: new Date("2027-06-01T00:00:00Z"),
      },
    ]);
    expect(await activeCommitmentsTotal(tx(), scope(householdId, now))).toBe(3500);
    expect(
      await insertBackfilledCommitment(tx(), { ...backfill, proposalId: pending.proposalId })
    ).toBe(false);
  });
});
