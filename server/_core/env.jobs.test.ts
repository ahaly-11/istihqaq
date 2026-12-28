/**
 * متغيرات المجدول وسير العمل في env.ts: قيم صريحة فقط، ولا ساعة مزاحة في خادم الويب.
 */
import { describe, expect, it } from "vitest";
import {
  clockOverrideProblem,
  databaseNameFromUrl,
  jobsEnvProblems,
  validateStartupEnv,
} from "./env";

const VALID_PRODUCTION = {
  NODE_ENV: "production",
  JWT_SECRET: "x".repeat(40),
  DATABASE_URL: "mysql://u:p@db:3306/support_platform",
  SMS_PROVIDER: "webhook",
  SMS_WEBHOOK_URL: "https://sms.example.test/send",
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};

describe("متغيرات المجدول (env.ts)", () => {
  it("القيم الغائبة والصريحة مقبولة، والملتبسة مرفوضة", () => {
    expect(jobsEnvProblems({})).toEqual([]);
    expect(
      jobsEnvProblems({
        JOBS_ENABLED: "false",
        JOBS_INTERVAL_SECONDS: "60",
        NOTIFY_SMS_ENABLED: "TRUE",
        WORKFLOW_FREEZE: "false",
        ALLOW_CLOCK_OVERRIDE: "false",
      })
    ).toEqual([]);
    const problems = jobsEnvProblems({
      JOBS_ENABLED: "no",
      JOBS_INTERVAL_SECONDS: "5",
      NOTIFY_SMS_ENABLED: "1",
      WORKFLOW_FREEZE: "yes",
      ALLOW_CLOCK_OVERRIDE: "true",
    });
    expect(problems).toHaveLength(5);
    for (const name of [
      "JOBS_ENABLED",
      "JOBS_INTERVAL_SECONDS",
      "NOTIFY_SMS_ENABLED",
      "WORKFLOW_FREEZE",
      "ALLOW_CLOCK_OVERRIDE",
    ])
      expect(problems.some(problem => problem.startsWith(name))).toBe(true);
  });

  it("خادم الويب يرفض أي متغير ساعة، وALLOW_CLOCK_OVERRIDE على قاعدة غير محلية", () => {
    expect(jobsEnvProblems({ FAKE_NOW: "2026-11-01T00:00:00Z" })[0]).toMatch(
      /FAKE_NOW must not be set/
    );
    expect(
      jobsEnvProblems({
        ALLOW_CLOCK_OVERRIDE: "local-e2e",
        DATABASE_URL: "mysql://u:p@db/support_platform",
      })[0]
    ).toMatch(/non-local database/);
    expect(
      jobsEnvProblems({
        ALLOW_CLOCK_OVERRIDE: "local-e2e",
        DATABASE_URL: "mysql://u:p@db/support_e2e",
      })
    ).toEqual([]);
    expect(() =>
      validateStartupEnv(
        { ...VALID_PRODUCTION, WORKFLOW_NOW: "2026-11-01T00:00:00Z" },
        () => undefined
      )
    ).toThrow(/WORKFLOW_NOW must not be set/);
    expect(() =>
      validateStartupEnv({ ...VALID_PRODUCTION, WORKFLOW_FREEZE: "1" }, () => undefined)
    ).toThrow(/WORKFLOW_FREEZE/);
    expect(
      validateStartupEnv(
        { ...VALID_PRODUCTION, WORKFLOW_FREEZE: "true", JOBS_ENABLED: "true" },
        () => undefined
      )
    ).toEqual([]);
  });

  it("اسم القاعدة من DATABASE_URL، وشرط تقديم الساعة", () => {
    expect(databaseNameFromUrl("mysql://u:p@db:3306/support_local?charset=utf8mb4")).toBe(
      "support_local"
    );
    expect(databaseNameFromUrl("mysql://u:p@db:3306/")).toBeNull();
    expect(databaseNameFromUrl("not a url")).toBeNull();
    expect(
      clockOverrideProblem({
        ALLOW_CLOCK_OVERRIDE: "local-e2e",
        DATABASE_URL: "mysql://u:p@db/support_local",
      })
    ).toBeNull();
    expect(clockOverrideProblem({ DATABASE_URL: "mysql://u:p@db/support_local" })).toMatch(
      /ALLOW_CLOCK_OVERRIDE/
    );
  });
});
