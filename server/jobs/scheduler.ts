/**
 * المجدول داخل العملية لنسخة خادم واحدة. يبدأ بعد server.listen في server/_core/index.ts.
 * - يعمل إن كان JOBS_ENABLED !== "false" (jobsEnabled)، كل JOBS_INTERVAL_SECONDS (الافتراضي 300). النبضة 0 عند الإقلاع
 *   (لا مهمة تعمل فيها)، ثم نبضة بعد كل فترة. لا تتداخل نبضتان: المؤقت التالي يُضبط بعد انتهاء الجارية.
 * - كل نبضة: اتصال مخصص (لا من المجمع) ينفذ SELECT GET_LOCK(JOBS_LOCK_NAME, 0)؛ إن أعاد 0 يُسجَّل skipped_locked لكل مهمة مستحقة
 *   وتنتهي النبضة (نسختان متزامنتان أثناء النشر المتدرج). ثم تُعلَّم صفوف job_runs التي بقيت running أقدم من مهلة النبضة abandoned،
 *   ويُحذف منها ما تجاوز JOB_RUNS_RETENTION_DAYS،
 *   وتُشغَّل المهام بالتتابع (jobsForBeat)، لكل منها صف job_runs وtry/catch مستقل وأقصى DEFAULT_JOB_BATCH_LIMIT عنصر، ثم RELEASE_LOCK.
 * - stop(): يوقف المؤقت، وينتظر النبضة الجارية ضمن المهلة (لا تبدأ مهمة جديدة بعد الطلب)، والقفل يُحرر بنهاية النبضة أو بإغلاق الاتصال.
 * - الطرفي: node dist/index.js --run-jobs-once [--now=<ISO>] ينفذ نبضة واحدة ثم يخرج. --now مقبول فقط مع ALLOW_CLOCK_OVERRIDE=local-e2e
 *   وقاعدة ^support_(local|e2e) (clockOverrideProblem في env.ts)، ولا يُقرأ أي متغير ساعة في خادم الويب.
 */
import mysql from "mysql2/promise";
import { and, desc, eq, lt, ne } from "drizzle-orm";
import { jobRuns } from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import { getDb } from "../db";
import { databaseLockName } from "../_core/databaseLock";
import { clockOverrideProblem } from "../_core/env";
import { safeErrorText } from "../_core/safeError";
import {
  DEFAULT_JOB_BATCH_LIMIT,
  JOBS_LOCK_NAME,
  jobsEnabled,
  jobsForBeat,
  jobsIntervalSeconds,
  type JobDefinition,
  type JobName,
} from "./registry";
import type { JobRun } from "../../drizzle/schema";
import { truncateSeconds } from "./deadlineReminders";

export { jobOutcome, truncateSeconds } from "./deadlineReminders";

// ── وضع التشغيل من الطرفي ──

export class JobsCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobsCliError";
  }
}
export type JobsCliMode = { mode: "server" } | { mode: "once"; now: Date | null };
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** يقرأ --run-jobs-once و--now=<ISO>. --now بلا --run-jobs-once، أو بلا السماح الصريح، أو بتاريخ بلا منطقة زمنية: خطأ. */
export function resolveJobsCliMode(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env
): JobsCliMode {
  const once = argv.includes("--run-jobs-once");
  const nowArgs = argv.filter(arg => arg === "--now" || arg.startsWith("--now="));
  if (!once) {
    if (nowArgs.length) throw new JobsCliError("--now is accepted only with --run-jobs-once");
    return { mode: "server" };
  }
  if (!nowArgs.length) return { mode: "once", now: null };
  if (nowArgs.length > 1 || nowArgs[0] === "--now")
    throw new JobsCliError("use a single --now=<ISO-8601 with zone>");
  const problem = clockOverrideProblem(env);
  if (problem) throw new JobsCliError(problem);
  const raw = nowArgs[0].slice("--now=".length).trim();
  const parsed = new Date(raw);
  if (!ISO_WITH_ZONE.test(raw) || Number.isNaN(parsed.getTime()))
    throw new JobsCliError(
      `--now must be an ISO-8601 date-time with a zone, e.g. 2026-10-05T09:00:00Z (got "${raw}")`
    );
  return { mode: "once", now: parsed };
}

// ── المجدول ──

export type JobRunReport = {
  name: JobName;
  status: "succeeded" | "failed" | "skipped_locked";
  processedCount: number;
  note?: string;
  error?: string;
};
export type BeatReport = {
  beat: number;
  now: string;
  status: "ran" | "skipped_locked" | "no_database" | "idle" | "stopped";
  abandoned: number;
  jobs: JobRunReport[];
};

export type SchedulerOptions = {
  env?: NodeJS.ProcessEnv;
  /** اتصال القفل المخصص (الافتراضي DATABASE_URL). */
  databaseUrl?: string;
  getDb?: () => Promise<DbOrTx | null>;
  /** ساعة النبضة (ctx.now). الساعة الحقيقية دائمًا لأوقات job_runs. */
  clock?: () => Date;
  lockName?: string;
  batchLimit?: number;
  intervalSeconds?: number;
  /** المهام لنبضة (الافتراضي jobsForBeat من السجل). */
  jobsFor?: (beat: number, env: NodeJS.ProcessEnv) => readonly JobDefinition[];
  log?: (message: string) => void;
};

export type Scheduler = {
  /** يبدأ بنبضة الإقلاع ثم كل فترة. لا يفعل شيئًا إن كان JOBS_ENABLED=false. */
  start(): void;
  /** يوقف المؤقت وينتظر النبضة الجارية حتى timeoutMs. يعيد true إن انتهت ضمن المهلة. */
  stop(timeoutMs?: number): Promise<boolean>;
  /** نبضة واحدة الآن (للطرفي والاختبارات). */
  runBeat(beat: number, now?: Date): Promise<BeatReport>;
  readonly running: boolean;
};

/**
 * مدة الاحتفاظ بسجل تشغيل المهام. تكتب كل نبضة نحو ستة صفوف كل خمس دقائق، فبلا تنظيف ينمو الجدول بلا حد. والحذف بحد في النبضة
 * (بفهرس job_runs_started_idx)، فلا يقفل الجدول طويلًا، ولا يمس صفًا ما زال running.
 */
export const JOB_RUNS_RETENTION_DAYS = 90;
const JOB_RUNS_PRUNE_LIMIT = 5000;
const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const insertIdOf = (result: unknown) =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { insertId?: number } | undefined)?.insertId ??
      0
  );

export function createScheduler(options: SchedulerOptions = {}): Scheduler {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.log(`[Jobs] ${message}`));
  const clock = options.clock ?? (() => new Date());
  const lockName =
    options.lockName ?? databaseLockName(JOBS_LOCK_NAME, options.databaseUrl ?? env.DATABASE_URL);
  const batchLimit = options.batchLimit ?? DEFAULT_JOB_BATCH_LIMIT;
  const intervalMs = (options.intervalSeconds ?? jobsIntervalSeconds(env)) * 1000;
  const resolveDb = options.getDb ?? (getDb as () => Promise<DbOrTx | null>);
  const jobsFor =
    options.jobsFor ?? ((beat: number, source: NodeJS.ProcessEnv) => jobsForBeat(beat, source));
  let timer: NodeJS.Timeout | null = null;
  let current: Promise<BeatReport> | null = null;
  let stopping = false;
  let nextBeat = 0;

  async function recordSkipped(db: DbOrTx, jobs: readonly JobDefinition[]) {
    const at = truncateSeconds(new Date());
    if (jobs.length)
      await db.insert(jobRuns).values(
        jobs.map(job => ({
          jobName: job.name,
          startedAt: at,
          finishedAt: at,
          status: "skipped_locked" as const,
          processedCount: 0,
        }))
      );
  }

  async function markAbandoned(db: DbOrTx): Promise<number> {
    const result = await db
      .update(jobRuns)
      .set({
        status: "abandoned",
        finishedAt: truncateSeconds(new Date()),
        errorMessage: "النبضة لم تكتمل (إعادة تشغيل أو انقطاع).",
      })
      .where(
        and(eq(jobRuns.status, "running"), lt(jobRuns.startedAt, new Date(Date.now() - intervalMs)))
      );
    const header = Array.isArray(result) ? result[0] : result;
    return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
  }

  async function pruneJobRuns(db: DbOrTx): Promise<number> {
    const cutoff = new Date(Date.now() - JOB_RUNS_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const result = await db
      .delete(jobRuns)
      .where(and(lt(jobRuns.startedAt, cutoff), ne(jobRuns.status, "running")))
      .limit(JOB_RUNS_PRUNE_LIMIT);
    const header = Array.isArray(result) ? result[0] : result;
    return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
  }

  async function runJob(
    db: DbOrTx,
    job: JobDefinition,
    beat: number,
    now: Date
  ): Promise<JobRunReport> {
    const inserted = await db.insert(jobRuns).values({
      jobName: job.name,
      startedAt: truncateSeconds(new Date()),
      status: "running",
      processedCount: 0,
    });
    const runId = insertIdOf(inserted);
    try {
      const result = await job.run({
        db,
        now,
        batchLimit,
        beat,
        runId,
        env,
        log: message => log(`${job.name}#${runId}: ${message}`),
      });
      await db
        .update(jobRuns)
        .set({
          status: "succeeded",
          finishedAt: truncateSeconds(new Date()),
          processedCount: result.processedCount,
          errorMessage: null,
        })
        .where(eq(jobRuns.id, runId));
      return {
        name: job.name,
        status: "succeeded",
        processedCount: result.processedCount,
        note: result.note,
      };
    } catch (error) {
      const message = truncate(safeErrorText(error), 1000);
      const processedCount = Number((error as { processedCount?: number })?.processedCount ?? 0);
      log(`${job.name}#${runId} failed: ${message}`);
      await db
        .update(jobRuns)
        .set({
          status: "failed",
          finishedAt: truncateSeconds(new Date()),
          processedCount,
          errorMessage: message,
        })
        .where(eq(jobRuns.id, runId))
        .catch(() => undefined);
      return { name: job.name, status: "failed", processedCount, error: message };
    }
  }

  async function runBeat(beat: number, now: Date = clock()): Promise<BeatReport> {
    const report: BeatReport = {
      beat,
      now: now.toISOString(),
      status: "idle",
      abandoned: 0,
      jobs: [],
    };
    const jobs = jobsFor(beat, env);
    if (!jobs.length) return report;
    const db = await resolveDb();
    const databaseUrl = options.databaseUrl ?? env.DATABASE_URL;
    if (!db || !databaseUrl) return { ...report, status: "no_database" };
    const connection = await mysql.createConnection({ uri: databaseUrl });
    try {
      const [rows] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT GET_LOCK(?, 0) AS acquired",
        [lockName]
      );
      if (Number(rows[0]?.acquired) !== 1) {
        await recordSkipped(db, jobs);
        log(`beat ${beat}: another instance holds ${lockName}; skipped`);
        return {
          ...report,
          status: "skipped_locked",
          jobs: jobs.map(job => ({ name: job.name, status: "skipped_locked", processedCount: 0 })),
        };
      }
      try {
        report.abandoned = await markAbandoned(db);
        // فشل التنظيف لا يوقف مهام النبضة؛ يُعاد في النبضة التالية.
        const pruned = await pruneJobRuns(db).catch(error => {
          log(`beat ${beat}: job_runs prune failed: ${(error as Error)?.message ?? error}`);
          return 0;
        });
        if (pruned)
          log(`beat ${beat}: pruned ${pruned} job_runs older than ${JOB_RUNS_RETENTION_DAYS} days`);
        report.status = "ran";
        for (const job of jobs) {
          if (stopping) {
            report.status = "stopped";
            break;
          }
          report.jobs.push(await runJob(db, job, beat, now));
        }
        return report;
      } finally {
        await connection.query("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => undefined);
      }
    } finally {
      await connection.end().catch(() => undefined);
    }
  }

  const schedule = (delayMs: number) => {
    if (stopping) return;
    timer = setTimeout(() => {
      timer = null;
      const beat = nextBeat++;
      current = runBeat(beat).catch(error => {
        log(`beat ${beat} failed: ${(error as Error)?.message ?? error}`);
        return {
          beat,
          now: new Date().toISOString(),
          status: "idle",
          abandoned: 0,
          jobs: [],
        } satisfies BeatReport;
      });
      void current.finally(() => {
        current = null;
        schedule(intervalMs);
      });
    }, delayMs);
    timer.unref?.();
  };

  return {
    start() {
      if (!jobsEnabled(env)) {
        log("JOBS_ENABLED=false; scheduler not started");
        return;
      }
      if (timer || current || stopping) return;
      log(`scheduler started (every ${intervalMs / 1000}s, lock ${lockName})`);
      schedule(0);
    },
    async stop(timeoutMs = 5000) {
      stopping = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (!current) return true;
      let timeout: NodeJS.Timeout | undefined;
      const finished = await Promise.race([
        current.then(() => true),
        new Promise<boolean>(resolve => {
          timeout = setTimeout(() => resolve(false), timeoutMs);
          timeout.unref?.();
        }),
      ]);
      if (timeout) clearTimeout(timeout);
      return finished;
    },
    runBeat,
    get running() {
      return current !== null;
    },
  };
}

/** نبضة واحدة للطرفي (--run-jobs-once): رقمها 1، فتشمل كل المهام المفعّلة (والرسائل إن فُعّلت). لا يشترط JOBS_ENABLED. */
export async function runJobsOnce(
  options: SchedulerOptions & { now?: Date | null } = {}
): Promise<BeatReport> {
  const scheduler = createScheduler(options);
  return scheduler.runBeat(1, options.now ?? (options.clock ?? (() => new Date()))());
}

/** رمز خروج الطرفي: 0 نجاح، و1 فشل مهمة أو لا قاعدة، و3 القفل محجوز لنسخة أخرى. */
export function exitCodeForBeat(report: BeatReport): number {
  if (report.status === "skipped_locked") return 3;
  if (report.status === "no_database") return 1;
  return report.jobs.some(job => job.status === "failed") ? 1 : 0;
}

/**
 * سجل تشغيل المهام لإجراء audit.jobRuns (audit.read): الأحدث أولًا، بأعمدة job_runs وحدها (لا بيانات طلب ولا مستخدم؛
 * errorMessage يحمل معرّفات المهل ورسائل الموظفين فقط). الإجراء نفسه في server/routers/audit.ts.
 */
export async function listJobRuns(db: DbOrTx, input: { limit?: number; jobName?: JobName } = {}) {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
  const rows = await db
    .select()
    .from(jobRuns)
    .where(input.jobName ? eq(jobRuns.jobName, input.jobName) : undefined)
    .orderBy(desc(jobRuns.startedAt), desc(jobRuns.id))
    .limit(limit);
  return rows.map((row: JobRun) => ({
    id: row.id,
    jobName: row.jobName,
    status: row.status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    processedCount: row.processedCount,
    errorMessage: row.errorMessage,
  }));
}
