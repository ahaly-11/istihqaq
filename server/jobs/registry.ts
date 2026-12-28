/**
 * سجل المهام. أسماء المهام وترتيبها وسياسة الإقلاع والتفعيل، وتوقيع run.
 * التنفيذ في ملفات المهام (scheduler وdeadlineReminders وcompletionExpiry وsmsDispatch)، والمجدول
 * server/jobs/scheduler.ts يمر على JOB_REGISTRY بالترتيب.
 *
 * عقد كل مهمة: متساوية الأثر (تحديثات شرطية، ومفاتيح منع تكرار فريدة: dedupeKey وopenKey وsys:idempotencyKey)، وأقصى
 * ctx.batchLimit عنصر في النبضة، وتعيد عدد ما عالجته. المجدول يكتب صف job_runs لكل مهمة بـ try/catch مستقل.
 */
import type { DbOrTx } from "../db";
import { runActivateScheduledVersions } from "./activateScheduledVersions";
import { runAppealWindowExpiry } from "./appealWindowExpiry";
import { runPeriodicReverification } from "./periodicReverification";
import { runCleanupOrphanUploads } from "./cleanupOrphanUploads";
import { runCompletionExpiry } from "./completionExpiry";
import { runDeadlineReminders } from "./deadlineReminders";
import { runMoveToSuccessorVersion } from "./moveToSuccessorVersion";
import { runSmsDispatch } from "./smsDispatch";

export const JOB_NAMES = [
  "deadline_reminders",
  "completion_expiry",
  "sms_dispatch",
  "appeal_window_expiry",
  "periodic_reverification",
  "activate_scheduled_versions",
  "move_to_successor_version",
  "cleanup_orphan_uploads",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** اسم القفل المسمّى للنبضة (GET_LOCK(..., 0)): نسختان متزامنتان أثناء النشر لا تشغلان المهام معًا. */
export const JOBS_LOCK_NAME = "support_platform_jobs";
export const DEFAULT_JOBS_INTERVAL_SECONDS = 300;
export const DEFAULT_JOB_BATCH_LIMIT = 200;

export type JobContext = {
  db: DbOrTx;
  /** ساعة النبضة. في الطرفي فقط --run-jobs-once --now=<ISO> بشرط ALLOW_CLOCK_OVERRIDE=local-e2e وقاعدة ^support_(local|e2e). */
  now: Date;
  /** أقصى عدد عناصر تعالجها المهمة في هذه النبضة. */
  batchLimit: number;
  /** رقم النبضة منذ الإقلاع (0 = تشغيل الإقلاع). */
  beat: number;
  /** صف job_runs الجاري. */
  runId: number;
  env: NodeJS.ProcessEnv;
  log: (message: string) => void;
};
export type JobResult = { processedCount: number; note?: string };
export type JobRunner = (ctx: JobContext) => Promise<JobResult>;

export type JobDefinition = {
  name: JobName;
  /** مجموعة المهمة، للتوثيق والعرض: دراسة الحالة، الاعتراض والاستحقاق، نسخ السياسة، الصيانة. */
  phase: "casework" | "appeals" | "versioning" | "maintenance";
  /** تعمل عند الإقلاع قبل أول نبضة. */
  runOnStartup: boolean;
  /** إن عُرّف: لا تعمل بعد هذا العدد من النبضات. */
  maxBeat?: number;
  /** مفعّلة لهذه البيئة؟ (sms_dispatch بشرط NOTIFY_SMS_ENABLED=true). */
  enabled: (env: NodeJS.ProcessEnv) => boolean;
  run: JobRunner;
};

const always = () => true;

/** المهام المفعّلة بترتيب التشغيل داخل النبضة: دراسة الحالة، ثم نسخ السياسة المجدولة، ثم الاعتراض والاستحقاق، ثم الصيانة. */
export const JOB_REGISTRY: readonly JobDefinition[] = [
  // لا مهمة تعمل عند الإقلاع: runOnStartup = false لكل المهام.
  {
    name: "deadline_reminders",
    phase: "casework",
    runOnStartup: false,
    enabled: always,
    run: runDeadlineReminders,
  },
  {
    name: "completion_expiry",
    phase: "casework",
    runOnStartup: false,
    enabled: always,
    run: runCompletionExpiry,
  },
  {
    name: "sms_dispatch",
    phase: "casework",
    runOnStartup: false,
    enabled: env => env.NOTIFY_SMS_ENABLED?.trim().toLowerCase() === "true",
    run: runSmsDispatch,
  },
  // تفعيل النسخ المجدولة (التنفيذ في activateScheduledVersions.ts). بعد مهام دراسة الحالة في النبضة.
  {
    name: "activate_scheduled_versions",
    phase: "versioning",
    runOnStartup: false,
    enabled: always,
    run: runActivateScheduledVersions,
  },
  // بعد التفعيل مباشرة، فتنتقل الطلبات المنتظرة إلى النسخة التي فُعّلت في النبضة نفسها (moveToSuccessorVersion.ts).
  {
    name: "move_to_successor_version",
    phase: "versioning",
    runOnStartup: false,
    enabled: always,
    run: runMoveToSuccessorVersion,
  },
  // انقضاء مهلة الاعتراض، وإعادة التحقق الدوري وعلامة إيقاف المنحة (التنفيذ في ملفيهما).
  {
    name: "appeal_window_expiry",
    phase: "appeals",
    runOnStartup: false,
    enabled: always,
    run: runAppealWindowExpiry,
  },
  {
    name: "periodic_reverification",
    phase: "appeals",
    runOnStartup: false,
    enabled: always,
    run: runPeriodicReverification,
  },
  // حذف الملفات التي كُتبت ولم يربطها مستند بعد يوم (cleanupOrphanUploads.ts). آخر النبضة، فلا تؤخر مهام الطلبات.
  {
    name: "cleanup_orphan_uploads",
    phase: "maintenance",
    runOnStartup: false,
    enabled: always,
    run: ctx => runCleanupOrphanUploads(ctx),
  },
];

/** المهام التي تعمل في نبضة بعينها (beat = 0 للإقلاع). */
export function jobsForBeat(beat: number, env: NodeJS.ProcessEnv = process.env): JobDefinition[] {
  return JOB_REGISTRY.filter(
    job =>
      job.enabled(env) &&
      (beat === 0 ? job.runOnStartup : true) &&
      (job.maxBeat === undefined || beat <= job.maxBeat)
  );
}

/** JOBS_ENABLED !== "false" (الافتراضي مفعّل في الإنتاج، والاختبارات تضبطه false). */
export const jobsEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.JOBS_ENABLED?.trim().toLowerCase() !== "false";
export function jobsIntervalSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.JOBS_INTERVAL_SECONDS);
  return Number.isInteger(value) && value >= 30 ? value : DEFAULT_JOBS_INTERVAL_SECONDS;
}
