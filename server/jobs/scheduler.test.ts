/**
 * وضع الطرفي للمجدول: --run-jobs-once و--now=<ISO> المحروس، وأدوات النبضة. دوال نقية بلا قاعدة.
 */
import { describe, expect, it } from "vitest";
import {
  exitCodeForBeat,
  jobOutcome,
  JobsCliError,
  resolveJobsCliMode,
  truncateSeconds,
} from "./scheduler";
import { LATE_REMINDER_THRESHOLD_MS, reminderSteps } from "./deadlineReminders";
import { smsRetryDelayMs, smsTextFor, SMS_KINDS } from "./smsDispatch";

const LOCAL = {
  ALLOW_CLOCK_OVERRIDE: "local-e2e",
  DATABASE_URL: "mysql://support:pw@mysql:3306/support_e2e",
};

describe("--run-jobs-once و--now", () => {
  it("بلا الأمر: وضع الخادم، و--now وحده مرفوض", () => {
    expect(resolveJobsCliMode(["node", "dist/index.js"], {})).toEqual({ mode: "server" });
    expect(() =>
      resolveJobsCliMode(["node", "dist/index.js", "--now=2026-10-05T09:00:00Z"], LOCAL)
    ).toThrow(JobsCliError);
  });

  it("--run-jobs-once بلا --now: الساعة الحقيقية، ويجوز في الإنتاج", () => {
    expect(
      resolveJobsCliMode(["node", "dist/index.js", "--run-jobs-once"], {
        NODE_ENV: "production",
        DATABASE_URL: "mysql://u:p@db/support_platform",
      })
    ).toEqual({ mode: "once", now: null });
  });

  it("--now يُقبل فقط مع ALLOW_CLOCK_OVERRIDE=local-e2e وقاعدة ^support_(local|e2e)، ولو كانت الصورة إنتاجية", () => {
    const argv = ["node", "dist/index.js", "--run-jobs-once", "--now=2026-11-04T21:00:00Z"];
    expect(resolveJobsCliMode(argv, { ...LOCAL, NODE_ENV: "production" })).toEqual({
      mode: "once",
      now: new Date("2026-11-04T21:00:00Z"),
    });
    expect(
      resolveJobsCliMode(argv, {
        ...LOCAL,
        DATABASE_URL: "mysql://u:p@db:3306/support_local?ssl=false",
      })
    ).toMatchObject({ mode: "once" });
    expect(() => resolveJobsCliMode(argv, { DATABASE_URL: LOCAL.DATABASE_URL })).toThrow(
      /ALLOW_CLOCK_OVERRIDE=local-e2e/
    );
    expect(() => resolveJobsCliMode(argv, { ...LOCAL, ALLOW_CLOCK_OVERRIDE: "true" })).toThrow(
      /ALLOW_CLOCK_OVERRIDE=local-e2e/
    );
    expect(() =>
      resolveJobsCliMode(argv, { ...LOCAL, DATABASE_URL: "mysql://u:p@db:3306/support_platform" })
    ).toThrow(/local\/e2e database/);
    expect(() =>
      resolveJobsCliMode(argv, { ...LOCAL, DATABASE_URL: "mysql://u:p@db:3306/prod_support_local" })
    ).toThrow(/local\/e2e database/);
    expect(() => resolveJobsCliMode(argv, { ...LOCAL, DATABASE_URL: "" })).toThrow(
      /local\/e2e database/
    );
  });

  it("--now يشترط تاريخًا ISO بمنطقة زمنية صريحة، وقيمة واحدة", () => {
    const run = (now: string) => resolveJobsCliMode(["node", "x", "--run-jobs-once", now], LOCAL);
    expect(run("--now=2026-11-04T21:00:00.250+03:00")).toEqual({
      mode: "once",
      now: new Date("2026-11-04T18:00:00.250Z"),
    });
    for (const bad of [
      "--now=2026-11-04",
      "--now=2026-11-04T21:00:00",
      "--now=غدًا",
      "--now=2026-13-40T99:00:00Z",
      "--now",
    ])
      expect(() => run(bad), bad).toThrow(JobsCliError);
    expect(() =>
      resolveJobsCliMode(
        [
          "node",
          "x",
          "--run-jobs-once",
          "--now=2026-11-04T21:00:00Z",
          "--now=2026-11-05T21:00:00Z",
        ],
        LOCAL
      )
    ).toThrow(JobsCliError);
  });

  it("رمز الخروج: 0 نجاح، و1 فشل مهمة أو لا قاعدة، و3 القفل محجوز", () => {
    const base = { beat: 1, now: "", abandoned: 0 };
    expect(
      exitCodeForBeat({
        ...base,
        status: "ran",
        jobs: [{ name: "deadline_reminders", status: "succeeded", processedCount: 1 }],
      })
    ).toBe(0);
    expect(
      exitCodeForBeat({
        ...base,
        status: "ran",
        jobs: [{ name: "deadline_reminders", status: "failed", processedCount: 0 }],
      })
    ).toBe(1);
    expect(exitCodeForBeat({ ...base, status: "no_database", jobs: [] })).toBe(1);
    expect(exitCodeForBeat({ ...base, status: "skipped_locked", jobs: [] })).toBe(3);
  });
});

describe("أدوات المهام", () => {
  it("ساعة النبضة بثوانٍ كاملة، ونتيجة المهمة ترمي عند أي عنصر متعذر ومعها عدد ما عولج", () => {
    expect(truncateSeconds(new Date("2026-10-05T09:00:00.999Z")).toISOString()).toBe(
      "2026-10-05T09:00:00.000Z"
    );
    expect(jobOutcome(3, [], "ok")).toEqual({ processedCount: 3, note: "ok" });
    expect(() => jobOutcome(2, ["deadline 9: x"])).toThrow(
      expect.objectContaining({ processedCount: 2 })
    );
  });

  it("خطوات التذكير: تمديد تلقائي أولًا فقط إن تجاوز التأخر 24 ساعة", () => {
    const due = new Date("2026-10-28T20:59:59Z");
    expect(
      reminderSteps(
        { deadlineId: 1, index: 1 },
        due,
        new Date(due.getTime() + LATE_REMINDER_THRESHOLD_MS)
      ).map(item => item.key)
    ).toEqual(["send_reminder"]);
    expect(
      reminderSteps(
        { deadlineId: 1, index: 2 },
        due,
        new Date(due.getTime() + LATE_REMINDER_THRESHOLD_MS + 1000)
      ).map(item => item.key)
    ).toEqual(["auto_extend_deadline", "send_reminder"]);
  });

  it("الرسائل النصية: أنواع للمتقدم وحدها، ونص ثابت بلا أرقام، وتأخير أسي", () => {
    expect([...SMS_KINDS].sort()).toEqual(
      [
        "administratively_closed",
        "application_resumed",
        "completion_reminder_1",
        "completion_reminder_2",
        "completion_requested",
        "decision_recorded",
        "decision_recorded_appealable",
        "decision_recorded_generic",
        "more_information_requested",
      ].sort()
    );
    expect(smsTextFor("application_submitted")).toBeNull();
    expect(smsTextFor("new_application")).toBeNull();
    for (const kind of SMS_KINDS) expect(smsTextFor(kind)).not.toMatch(/\d|https?:|\{/);
    expect([1, 2].map(smsRetryDelayMs)).toEqual([120_000, 240_000]);
  });
});
