/**
 * audit.jobRuns على MySQL حقيقية: المدقق وحده يقرأ سجل تشغيل المهام، الأحدث أولًا، بأعمدة job_runs وحدها.
 */
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { jobRuns } from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { auditRouter } from "./audit";

const contextFor = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `u${id}`,
    name: "مستخدم",
    email: null,
    loginMethod: "password",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

describeWithMysql("audit.jobRuns: سجل تشغيل المهام للمدقق", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    await database.db.insert(jobRuns).values([
      {
        jobName: "reconcile_legacy_axes",
        startedAt: new Date("2026-10-05T08:00:00Z"),
        finishedAt: new Date("2026-10-05T08:00:01Z"),
        status: "succeeded",
        processedCount: 3,
      },
      {
        jobName: "deadline_reminders",
        startedAt: new Date("2026-10-05T08:05:00Z"),
        finishedAt: new Date("2026-10-05T08:05:02Z"),
        status: "failed",
        processedCount: 0,
        errorMessage: "deadline 7: خطأ",
      },
      {
        jobName: "completion_expiry",
        startedAt: new Date("2026-10-05T08:10:00Z"),
        status: "running",
        processedCount: 0,
      },
    ]);
  });

  it("المدقق يقرأ الأحدث أولًا، ويُرشّح بالاسم ويُحدّ العدد، ولا يعود إلا بأعمدة job_runs", async () => {
    const caller = auditRouter.createCaller(contextFor(seed.users.auditor, ["auditor"]));
    const all = await caller.jobRuns();
    expect(all.items.map(item => item.jobName)).toEqual([
      "completion_expiry",
      "deadline_reminders",
      "reconcile_legacy_axes",
    ]);
    expect(Object.keys(all.items[0]).sort()).toEqual([
      "errorMessage",
      "finishedAt",
      "id",
      "jobName",
      "processedCount",
      "startedAt",
      "status",
    ]);
    const filtered = await caller.jobRuns({ limit: 50, jobName: "deadline_reminders" });
    expect(filtered.items).toEqual([
      expect.objectContaining({
        jobName: "deadline_reminders",
        status: "failed",
        errorMessage: "deadline 7: خطأ",
      }),
    ]);
    expect((await caller.jobRuns({ limit: 1 })).items).toHaveLength(1);
    await expect(caller.jobRuns({ limit: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("المتقدم وعضو اللجنة ومدير النظام والباحث مرفوضون بـ FORBIDDEN", async () => {
    for (const [id, roles] of [
      [seed.users.applicant, ["applicant"]],
      [seed.users.committee_member, ["committee_member"]],
      [seed.users.system_admin, ["system_admin"]],
      [seed.users.researcher, ["researcher"]],
    ] as Array<[number, Role[]]>) {
      await expect(auditRouter.createCaller(contextFor(id, roles)).jobRuns()).rejects.toMatchObject(
        { code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE }
      );
    }
  });
});
