/**
 * casework.linkHousehold يقفل الطلب ثم الأسرة، فقد يتقاطع مع كاتب أفراد على طلب آخر للأسرة نفسها فيرجع MySQL
 * المعاملة الخاسرة بـ ER_LOCK_DEADLOCK. يُعاد مرة واحدة كبقية كتّاب الأسرة (retryOnDeadlock في server/routers/casework.ts)، فلا يصل
 * INTERNAL_SERVER_ERROR ولا نص السائق إلى العميل. الجمود يُفتعل في المحاولة الأولى من linkApplicationHousehold (الثانية حقيقية على MySQL).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { applicationEvents, supportApplications } from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { contextFor } from "./applicationFlow.contexts.support";
import { appRouter } from "../routers";
import { workflowCauseOf } from "../workflow/contract";

const household = vi.hoisted(() => ({ deadlocks: 0 }));
vi.mock("../domain/household", async importOriginal => {
  const actual = await importOriginal<typeof import("../domain/household")>();
  return {
    ...actual,
    linkApplicationHousehold: async (
      ...args: Parameters<typeof actual.linkApplicationHousehold>
    ) => {
      if (household.deadlocks > 0) {
        household.deadlocks -= 1;
        throw Object.assign(
          new Error("Deadlock found when trying to get lock; try restarting transaction"),
          { code: "ER_LOCK_DEADLOCK", errno: 1213 }
        );
      }
      return actual.linkApplicationHousehold(...args);
    },
  };
});
const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

describeWithMysql("ربط الأسرة يُعاد مرة عند الجمود ولا يصل خطأ داخلي", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const researcher = () =>
    appRouter.createCaller(contextFor(seed.users.researcher, ["researcher"] as Role[])).casework;

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    household.deadlocks = 0;
    await t.reset();
    seed = await t.seed();
  });

  async function studiedApp() {
    const since = new Date(Date.now() - 60_000);
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `HD-${randomUUID().slice(0, 8)}`,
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
        nationalId: "1023456789",
      },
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
  const linkedEvents = (id: number) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "household_linked")
        )
      );

  it("جمود في المحاولة الأولى يُعاد مرة فينجح الربط بحدث واحد وزيادة dataRevision مرة واحدة", async () => {
    const id = await studiedApp();
    household.deadlocks = 1;
    const result = await researcher().linkHousehold({
      applicationId: id,
      idempotencyKey: randomUUID(),
    });
    expect(household.deadlocks).toBe(0);
    expect(result).toMatchObject({ created: true, dataRevision: 1 });
    const [row] = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    expect(row).toMatchObject({ householdId: result.householdId, dataRevision: 1 });
    expect(await linkedEvents(id)).toHaveLength(1);
  });

  it("جمودان متتاليان يُرفضان CONFLICT برمز state_conflict ورسالة عربية، لا INTERNAL_SERVER_ERROR ولا نص السائق، ولا يُكتب شيء", async () => {
    const id = await studiedApp();
    household.deadlocks = 2;
    const error = await researcher()
      .linkHousehold({ applicationId: id, idempotencyKey: randomUUID() })
      .then(
        () => null,
        caught => caught as { code?: string; message: string }
      );
    expect(error).not.toBeNull();
    expect(error!.code).toBe("CONFLICT");
    expect(workflowCauseOf(error)?.stops).toEqual(["state_conflict"]);
    expect(error!.message).not.toMatch(/Deadlock|[A-Za-z]{4,}/);
    const [row] = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    expect(row).toMatchObject({ householdId: null, dataRevision: 0 });
    expect(await linkedEvents(id)).toHaveLength(0);
  });
});
