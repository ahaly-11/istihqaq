/**
 * أدوات scripts/ops/axes.ts («الأمان والتراجع»، وحُذف --resync): عدّ الاقتراحات التي تُبطلها 0018
 * (legacy_reopened_decision) دالةً نقية. يُشغَّل بـ vitest على ملف خارج include الافتراضي.
 */
import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applicationBenefitProposals,
  benefitCommitments,
  benefitProposalApprovals,
  benefitRules,
  householdMembers,
  households,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../../server/test/db";
import { nationalIdFingerprint } from "../../server/domain/household";
import { verifyLegacyAxes } from "../../server/workflow/legacyAxes";
import {
  backfillHouseholds,
  legacyReopenedProposalIds,
  plannedPolicyWindows,
  reportHouseholds,
  verifyHouseholds,
} from "./axesTools";

const at = (iso: string) => new Date(iso);

describe("عدّ اقتراحات القرارات المعاد فتحها (legacy_reopened_decision)", () => {
  const decisions = [
    { id: 1, applicationId: 10, result: "approved", decidedAt: at("2026-09-01T10:00:00Z") },
    { id: 2, applicationId: 11, result: "approved", decidedAt: at("2026-09-01T10:00:00Z") },
    { id: 3, applicationId: 12, result: "approved", decidedAt: at("2026-09-01T10:00:00Z") },
    { id: 4, applicationId: 12, result: "approved", decidedAt: at("2026-09-10T10:00:00Z") },
    { id: 5, applicationId: 13, result: "more_information", decidedAt: at("2026-09-01T10:00:00Z") },
  ];
  const current = new Map<number, number | null>([
    [10, 1],
    [11, null],
    [12, 4],
    [13, null],
  ]);

  it("الاقتراح المرتبط بالقرار الحالي يبقى، والمرتبط بقرار أعيد فتحه أو استُبدل يُبطل", () => {
    const proposals = [
      { id: 100, applicationId: 10, status: "approved", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 101, applicationId: 11, status: "proposed", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 102, applicationId: 12, status: "approved", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 103, applicationId: 12, status: "proposed", createdAt: at("2026-09-11T00:00:00Z") },
    ];
    expect(legacyReopenedProposalIds(proposals, decisions, current)).toEqual([101, 102]);
  });

  it("غير النشط (draft وrejected) لا يُعد، والاقتراح النشط بلا قرار اعتماد سابق يُبطل ولو كان القرار الحالي فارغًا (نص 0018)", () => {
    const proposals = [
      { id: 200, applicationId: 11, status: "rejected", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 201, applicationId: 11, status: "draft", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 202, applicationId: 13, status: "proposed", createdAt: at("2026-09-02T00:00:00Z") },
    ];
    expect(legacyReopenedProposalIds(proposals, decisions, current)).toEqual([202]);
  });

  it("exception_approved قرار اعتماد كما في 0018، والأحدث بالمعرّف عند تساوي الوقت", () => {
    const withException = [
      ...decisions,
      {
        id: 6,
        applicationId: 14,
        result: "exception_approved",
        decidedAt: at("2026-09-01T10:00:00Z"),
      },
      { id: 7, applicationId: 15, result: "approved", decidedAt: at("2026-09-01T10:00:00Z") },
      {
        id: 8,
        applicationId: 15,
        result: "exception_approved",
        decidedAt: at("2026-09-01T10:00:00Z"),
      },
    ];
    const currentWithException = new Map<number, number | null>([...current, [14, 6], [15, 8]]);
    const proposals = [
      { id: 400, applicationId: 14, status: "proposed", createdAt: at("2026-09-02T00:00:00Z") },
      { id: 401, applicationId: 15, status: "approved", createdAt: at("2026-09-02T00:00:00Z") },
    ];
    expect(legacyReopenedProposalIds(proposals, withException, currentWithException)).toEqual([]);
    expect(
      legacyReopenedProposalIds(
        proposals,
        withException,
        new Map([...currentWithException, [15, 7]])
      )
    ).toEqual([401]);
  });

  it("القرار اللاحق للاقتراح لا يُنسب إليه (آخر قرار اعتماد سابق للاقتراح فقط)", () => {
    const proposals = [
      { id: 300, applicationId: 12, status: "approved", createdAt: at("2026-09-05T00:00:00Z") },
    ];
    expect(legacyReopenedProposalIds(proposals, decisions, current)).toEqual([300]);
  });
});

describe("نوافذ 0019 بالمؤشر النشط (--report)", () => {
  const version = (id: number, supportTypeId: number, status: string, publishedAt: string) => ({
    id,
    supportTypeId,
    status,
    publishedAt: at(publishedAt),
    effectiveFrom: at(publishedAt),
    effectiveTo: null,
  });
  const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

  it("(أ) نشران في الثانية نفسها والنشطة معرّفها أصغر: النشطة مفتوحة، والمتقاعدة صفرية", () => {
    const plan = plannedPolicyWindows(
      [
        version(1, 7, "retired", "2026-09-01T08:00:00Z"),
        version(2, 7, "published", "2026-09-01T09:00:00Z"),
        version(3, 7, "retired", "2026-09-01T09:00:00Z"),
      ],
      new Map([[7, 2]])
    );
    expect(iso(plan.windows.get(1)!.effectiveTo)).toBe("2026-09-01T09:00:00.000Z");
    expect(plan.windows.get(2)!.effectiveTo).toBeNull();
    expect(iso(plan.windows.get(3)!.effectiveTo)).toBe("2026-09-01T09:00:00.000Z");
    expect(plan.correctedIds).toEqual([]);
    expect(plan.retiredIds).toEqual([]);
  });

  it("(ب) نمط 0002 (النشطة MAX(id) لا آخر منشورة): المتقاعدة الأحدث نشرًا صفرية، ومنشورة غير نشطة بعدها تُقاعد", () => {
    const plan = plannedPolicyWindows(
      [
        version(2, 8, "retired", "2026-09-01T10:00:00Z"),
        version(3, 8, "published", "2026-09-01T09:00:00Z"),
        version(4, 8, "published", "2026-09-01T11:00:00Z"),
      ],
      new Map([[8, 3]])
    );
    expect(plan.windows.get(3)!.effectiveTo).toBeNull();
    expect(iso(plan.windows.get(2)!.effectiveTo)).toBe("2026-09-01T10:00:00.000Z");
    expect(iso(plan.windows.get(4)!.effectiveTo)).toBe("2026-09-01T11:00:00.000Z");
    expect(plan.correctedIds).toEqual([2, 4]);
    expect(plan.retiredIds).toEqual([4]);
  });

  it("منتج بلا مؤشر نشط: LEAD وحده، والأخيرة مفتوحة", () => {
    const plan = plannedPolicyWindows(
      [
        version(5, 9, "retired", "2026-09-01T08:00:00Z"),
        version(6, 9, "published", "2026-09-02T08:00:00Z"),
      ],
      new Map()
    );
    expect(iso(plan.windows.get(5)!.effectiveTo)).toBe("2026-09-02T08:00:00.000Z");
    expect(plan.windows.get(6)!.effectiveTo).toBeNull();
    expect(plan.correctedIds).toEqual([]);
  });
});

describeWithMysql("--households على MySQL حقيقية (التعبئة والتقرير والتحقق)", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const DAY = 86_400_000;
  const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
  const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
  });

  async function application(
    nationalId: unknown,
    values: Partial<typeof supportApplications.$inferInsert> = {}
  ) {
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `SUP-H-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: nationalId === undefined ? {} : { nationalId },
      state: "submitted",
      requestStatus: "submitted",
      verificationStatus: "not_started",
      submittedAt: ago(40),
      ...values,
    });
    return Number(created[0].insertId);
  }
  let ruleId = 0;
  async function proposal(
    applicationId: number,
    status: "proposed" | "approved" | "invalidated" | "rejected",
    options: { createdAt?: Date; approvals?: Date[]; amount?: string } = {}
  ) {
    const created = await t.db.insert(applicationBenefitProposals).values({
      applicationId,
      policyVersionId: seed.policyVersionId,
      benefitRuleId: ruleId,
      proposedAmount: options.amount ?? "1000.00",
      status,
      rationale: "اقتراح قبل الترقية",
      createdByUserId: seed.users.researcher,
      createdAt: options.createdAt ?? ago(30),
    });
    const id = Number(created[0].insertId);
    const approvers = [seed.users.approval_authority, seed.users.authority2];
    for (const [index, approvedAt] of (options.approvals ?? []).entries())
      await t.db.insert(benefitProposalApprovals).values({
        proposalId: id,
        approvalOrder: index + 1,
        approvedByUserId: approvers[index],
        note: "اعتماد قبل الترقية",
        approvedAt,
      });
    return id;
  }
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const commitmentOf = async (proposalId: number) =>
    (
      await t.db
        .select()
        .from(benefitCommitments)
        .where(eq(benefitCommitments.proposalId, proposalId))
    )[0];
  const snapshot = async () => ({
    households: await t.db.select().from(households).orderBy(asc(households.id)),
    members: await t.db.select().from(householdMembers).orderBy(asc(householdMembers.id)),
    commitments: await t.db.select().from(benefitCommitments).orderBy(asc(benefitCommitments.id)),
    links: await t.db
      .select({
        id: supportApplications.id,
        householdId: supportApplications.householdId,
        dataRevision: supportApplications.dataRevision,
      })
      .from(supportApplications)
      .orderBy(asc(supportApplications.id)),
  });

  it("--report قبل التعبئة، ثم --households يربط ويكتب الالتزامات، ثم تشغيل ثانٍ بلا تغيير، و--households --verify ok، و--verify القديم بلا تغيير", async () => {
    ruleId = Number(
      (
        await t.db.insert(benefitRules).values({
          policyVersionId: seed.policyVersionId,
          benefitType: "fixed",
          fixedAmount: "1000.00",
          formulaSchema: { kind: "fixed" },
          recipientType: "applicant",
          recipientVerificationRequired: 1,
          dualApprovalRequired: 1,
        })
      )[0].insertId
    );
    const [type] = await t.db
      .select({ code: supportTypes.code })
      .from(supportTypes)
      .where(eq(supportTypes.id, seed.supportTypeId));
    const a1 = await application("1023456789");
    const a2 = await application("١٠٢٣٤٥٦٧٨٩", { submittedAt: ago(20) });
    const a3 = await application(null, { verifiedData: { nationalId: "2034567891" } });
    const noId = await application("12");
    const draftNoId = await application(undefined, { requestStatus: "draft" });
    // طلب مربوط قبل التعبئة (بيد الباحث بعد النشر): لا يُمس، والتزامه القائم لا يتكرر.
    const existingHousehold = Number(
      (await t.db.insert(households).values({ createdByUserId: null }))[0].insertId
    );
    await t.db.insert(householdMembers).values({
      householdId: existingHousehold,
      nationalIdHash: nationalIdFingerprint("1111111119").hash,
      relation: "head",
      isDependent: 0,
      isChild: 0,
      effectiveFrom: ago(5),
    });
    const linked = await application("1111111119", { householdId: existingHousehold });

    const approvedRecent = await proposal(a1, "approved", {
      createdAt: ago(60),
      approvals: [ago(50), ago(45)],
      amount: "2700.00",
    });
    const approvedOld = await proposal(a1, "approved", {
      createdAt: ago(500),
      approvals: [ago(400), ago(390)],
    });
    const pending = await proposal(a2, "proposed", { createdAt: ago(10), amount: "2040.00" });
    const awaitingApprovals = await proposal(a3, "approved", {
      createdAt: ago(8),
      approvals: [ago(7)],
    });
    const invalidated = await proposal(a3, "invalidated");
    const rejected = await proposal(a2, "rejected");
    const withoutHousehold = await proposal(noId, "proposed");
    const linkedProposal = await proposal(linked, "proposed", { createdAt: ago(3) });
    await t.db.insert(benefitCommitments).values({
      householdId: existingHousehold,
      supportTypeId: seed.supportTypeId,
      needKey: type.code,
      applicationId: linked,
      proposalId: linkedProposal,
      amount: "1000.00",
      status: "pending_approval",
      source: "workflow",
      countedFrom: ago(3),
      countedUntil: new Date(ago(3).getTime() + 365 * DAY),
    });

    const legacyBefore = await verifyLegacyAxes(t.db);
    expect(await reportHouseholds(t.db, { now: NOW })).toEqual({
      mode: "households_report",
      applications: 6,
      applicationsWithNationalId: 4,
      unlinkedWithNationalId: 3,
      expectedNewHouseholds: 2,
      expectedCommitments: 3,
    });
    expect(await verifyHouseholds(t.db, { now: NOW })).toMatchObject({ ok: false });
    const dry = await backfillHouseholds(t.db, { now: NOW, dryRun: true });
    expect(dry).toEqual({
      mode: "households",
      dryRun: true,
      linkedApplications: 3,
      createdHouseholds: 2,
      commitments: 3,
      skippedWithoutAmount: 0,
    });
    expect((await snapshot()).households).toHaveLength(1);

    const result = await backfillHouseholds(t.db, { now: NOW });
    expect(result).toEqual({ ...dry, dryRun: false });
    const [r1, r2, r3, rNoId, rDraft, rLinked] = await Promise.all(
      [a1, a2, a3, noId, draftNoId, linked].map(appRow)
    );
    expect(r1.householdId).not.toBeNull();
    expect(r2.householdId).toBe(r1.householdId);
    expect(r3.householdId).not.toBe(r1.householdId);
    expect([rNoId.householdId, rDraft.householdId, rLinked.householdId]).toEqual([
      null,
      null,
      existingHousehold,
    ]);
    expect(r1.dataRevision).toBe(0);
    expect(
      await t.db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.householdId, r1.householdId!))
    ).toMatchObject([
      {
        relation: "head",
        nationalIdHash: nationalIdFingerprint("1023456789").hash,
        hashKeyVersion: "v1",
        effectiveTo: null,
        recordedByUserId: null,
      },
    ]);
    expect(await commitmentOf(approvedRecent)).toMatchObject({
      householdId: r1.householdId,
      supportTypeId: seed.supportTypeId,
      needKey: type.code,
      applicationId: a1,
      amount: "2700.00",
      status: "approved",
      source: "backfill",
      countedFrom: ago(45),
    });
    expect(await commitmentOf(pending)).toMatchObject({
      householdId: r1.householdId,
      status: "pending_approval",
      source: "backfill",
      amount: "2040.00",
      countedFrom: ago(10),
    });
    expect(await commitmentOf(awaitingApprovals)).toMatchObject({
      householdId: r3.householdId,
      status: "pending_approval",
      countedFrom: ago(8),
    });
    for (const id of [approvedOld, invalidated, rejected, withoutHousehold])
      expect(await commitmentOf(id), String(id)).toBeUndefined();
    expect(await commitmentOf(linkedProposal)).toMatchObject({ source: "workflow" });

    const after = await snapshot();
    expect(await backfillHouseholds(t.db, { now: NOW })).toEqual({
      mode: "households",
      dryRun: false,
      linkedApplications: 0,
      createdHouseholds: 0,
      commitments: 0,
      skippedWithoutAmount: 0,
    });
    expect(await snapshot()).toEqual(after);
    expect(await reportHouseholds(t.db, { now: NOW })).toMatchObject({
      unlinkedWithNationalId: 0,
      expectedNewHouseholds: 0,
      expectedCommitments: 0,
    });
    expect(await verifyHouseholds(t.db, { now: NOW })).toEqual({
      mode: "households_verify",
      ok: true,
      checked: { applications: 4, households: 3, proposals: 4 },
      issues: [],
    });
    const legacyAfter = await verifyLegacyAxes(t.db);
    expect({
      mappingMismatches: legacyAfter.mappingMismatches,
      legacyStateMismatches: legacyAfter.legacyStateMismatches,
      invariantViolations: legacyAfter.invariantViolations,
    }).toEqual({
      mappingMismatches: legacyBefore.mappingMismatches,
      legacyStateMismatches: legacyBefore.legacyStateMismatches,
      invariantViolations: legacyBefore.invariantViolations,
    });
  });

  it("--households --verify يسرد كل خلل: طلب بهوية بلا أسرة، ورأسان ساريان، والتزام ناقص أو بحالة أخرى، والتزام غير محرَّر لاقتراح مبطل", async () => {
    ruleId = Number(
      (
        await t.db.insert(benefitRules).values({
          policyVersionId: seed.policyVersionId,
          benefitType: "fixed",
          fixedAmount: "1000.00",
          formulaSchema: { kind: "fixed" },
          recipientType: "applicant",
          recipientVerificationRequired: 1,
          dualApprovalRequired: 0,
        })
      )[0].insertId
    );
    const unlinked = await application("1023456789");
    const householdId = Number(
      (await t.db.insert(households).values({ createdByUserId: null }))[0].insertId
    );
    await t.db.insert(householdMembers).values([
      {
        householdId,
        nationalIdHash: nationalIdFingerprint("2034567891").hash,
        relation: "head",
        isDependent: 0,
        isChild: 0,
        effectiveFrom: ago(5),
      },
      {
        householdId,
        nationalIdHash: null,
        relation: "head",
        isDependent: 0,
        isChild: 0,
        effectiveFrom: ago(5),
      },
    ]);
    const app = await application("2034567891", { householdId });
    const missing = await proposal(app, "proposed");
    const approved = await proposal(app, "approved", { approvals: [ago(2)] });
    const invalidated = await proposal(app, "invalidated");
    const [type] = await t.db
      .select({ code: supportTypes.code })
      .from(supportTypes)
      .where(eq(supportTypes.id, seed.supportTypeId));
    const row = (proposalId: number, status: "pending_approval" | "approved") => ({
      householdId,
      supportTypeId: seed.supportTypeId,
      needKey: type.code,
      applicationId: app,
      proposalId,
      amount: "1000.00",
      status,
      source: "workflow" as const,
      countedFrom: ago(2),
      countedUntil: new Date(ago(2).getTime() + 365 * DAY),
    });
    await t.db
      .insert(benefitCommitments)
      .values([row(approved, "pending_approval"), row(invalidated, "pending_approval")]);
    const verification = await verifyHouseholds(t.db, { now: NOW });
    expect(verification.ok).toBe(false);
    expect(verification.issues).toEqual(
      expect.arrayContaining([
        { kind: "application_without_household", applicationId: unlinked },
        { kind: "multiple_active_heads", householdId },
        { kind: "commitment_missing", applicationId: app, proposalId: missing },
        {
          kind: "commitment_status_mismatch",
          applicationId: app,
          proposalId: approved,
          expected: "approved",
          actual: "pending_approval",
        },
        { kind: "commitment_for_inactive_proposal", applicationId: app, proposalId: invalidated },
      ])
    );
    expect(verification.issues).toHaveLength(5);
  });
});
