/**
 * دوال household.ts داخل معاملة على MySQL 8 حقيقية، بلا الموجّه (الإجراءات في casework.household.integration.test.ts):
 * عرض الطلب بلا أسرة، وحد الأفراد الساريين MAX_MEMBERS_PER_HOUSEHOLD (المنتهون لا يُعدّون)، وربط أسرة جديدة بلا بصمة حين تتعذر الهوية.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { householdMembers, supportApplications } from "../../drizzle/schema";
import { MAX_MEMBERS_PER_HOUSEHOLD } from "@shared/workflow/household";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { lockApplication } from "../workflow/executor";
import type { Tx } from "../workflow/contract";
import { householdView, linkApplicationHousehold, upsertHouseholdMember } from "./household";

describeWithMysql("household.ts على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
  });

  async function application(applicantData: Record<string, unknown>) {
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `HD-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData,
      requestStatus: "submitted",
      state: "under_review",
    });
    return Number(created[0].insertId);
  }
  const inTx = <R>(
    id: number,
    fn: (tx: Tx, locked: Awaited<ReturnType<typeof lockApplication>>) => Promise<R>
  ) =>
    t.db.transaction(async tx =>
      fn(tx as unknown as Tx, await lockApplication(tx as unknown as Tx, id))
    );

  it("عرض طلب بلا أسرة: لا أفراد ولا أعداد ولا طلبات أخرى، ومعال الحقيقة يُقرأ بلا مقارنة", async () => {
    const id = await application({ dependents: 3 });
    const now = new Date();
    expect(await inTx(id, (tx, locked) => householdView(tx, locked, now))).toEqual({
      householdId: null,
      members: [],
      counts: { membersCount: 0, dependentsCount: 0, childrenCount: 0 },
      healthTop: null,
      dependentsFact: 3,
      dependentsMismatch: false,
      otherApplications: [],
    });
  });

  it("بلا هوية صالحة: أسرة جديدة ورأس بلا بصمة، ومطابقة لا تقع. والحد MAX_MEMBERS_PER_HOUSEHOLD للساريين وحدهم", async () => {
    const id = await application({ nationalId: "غير صالح" });
    const now = new Date();
    const linked = await inTx(id, (tx, locked) =>
      linkApplicationHousehold(tx, locked, { actorUserId: seed.users.researcher, now })
    );
    expect(linked).toEqual({
      householdId: expect.any(Number),
      created: true,
      matchedBy: null,
      otherReferenceCodes: [],
      changed: true,
    });
    const rows = await t.db
      .select()
      .from(householdMembers)
      .where(eq(householdMembers.householdId, linked.householdId));
    expect(rows).toMatchObject([{ relation: "head", nationalIdHash: null }]);
    // 29 فردًا ساريًا آخر = 30 مع الرأس، ثم فرد منتهٍ لا يُعد.
    await t.db.insert(householdMembers).values(
      Array.from({ length: MAX_MEMBERS_PER_HOUSEHOLD - 1 }, () => ({
        householdId: linked.householdId,
        relation: "child" as const,
        isDependent: 1,
        isChild: 1,
        effectiveFrom: new Date(2026, 0, 1),
      }))
    );
    const input = {
      relation: "other" as const,
      isDependent: false,
      isChild: false,
      healthCondition: "unknown" as const,
      effectiveFrom: new Date(2026, 0, 1),
      actorUserId: seed.users.researcher,
      now,
    };
    await expect(
      inTx(id, (tx, locked) => upsertHouseholdMember(tx, locked, input))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const [anyChild] = await t.db
      .select({ id: householdMembers.id })
      .from(householdMembers)
      .where(eq(householdMembers.relation, "child"))
      .limit(1);
    await t.db
      .update(householdMembers)
      .set({ effectiveTo: new Date(2026, 1, 1) })
      .where(eq(householdMembers.id, anyChild.id));
    expect(await inTx(id, (tx, locked) => upsertHouseholdMember(tx, locked, input))).toMatchObject({
      memberId: expect.any(Number),
      matchedOtherHousehold: false,
    });
  });
});
