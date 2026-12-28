export const ENV = {
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  isProduction: process.env.NODE_ENV === "production",
};

type EnvSource = Record<string, string | undefined>;

/**
 * التساهل للتطوير والاختبار المعلنين وحدهما. أي قيمة أخرى، ومنها غياب NODE_ENV أو خطأ في كتابته، تُعامل معاملة الإنتاج:
 * خادم حقيقي نُسي ضبطه لا يعمل بأسرار منشورة ولا يكتب رموز الدخول في السجل.
 */
export function isDevelopmentOrTest(env: EnvSource = process.env): boolean {
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

/** الدخول التجريبي لا يعمل إلا في بيئة التطوير ومع تفعيل صريح عبر ENABLE_DEMO_LOGIN=true. */
export function isDemoLoginEnabled(env: EnvSource = process.env): boolean {
  return env.NODE_ENV === "development" && env.ENABLE_DEMO_LOGIN === "true";
}

/** عنوان الربط: HOST إن وُجد، وإلا 127.0.0.1 في التطوير و0.0.0.0 في غيره. */
export function resolveListenHost(env: EnvSource = process.env): string {
  const host = env.HOST?.trim();
  if (host) return host;
  return env.NODE_ENV === "development" ? "127.0.0.1" : "0.0.0.0";
}

export const MIN_JWT_SECRET_LENGTH = 32;

// =============================================================================
// Self-hosting configuration: storage, sign-in and encryption.
// Read through these functions (not process.env directly) so tests can inject values.
// =============================================================================

export type StorageDriver = "local" | "s3";
export type SmsProvider = "console" | "webhook";

export type StorageConfig = {
  driver: StorageDriver;
  /** Persistent directory for the "local" driver (mount it as a persistent volume). */
  localDir: string;
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  };
};

export function storageConfig(env: EnvSource = process.env): StorageConfig {
  return {
    driver: env.STORAGE_DRIVER?.trim() === "s3" ? "s3" : "local",
    localDir: env.STORAGE_LOCAL_DIR?.trim() || "./data/uploads",
    s3: {
      endpoint: env.S3_ENDPOINT?.trim() ?? "",
      region: env.S3_REGION?.trim() || "us-east-1",
      bucket: env.S3_BUCKET?.trim() ?? "",
      accessKeyId: env.S3_ACCESS_KEY_ID?.trim() ?? "",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
      forcePathStyle: env.S3_FORCE_PATH_STYLE?.trim() !== "false",
    },
  };
}

export type AuthConfig = {
  smsProvider: SmsProvider;
  smsWebhookUrl: string;
  smsWebhookToken: string;
  /** فارغ = اسم المنصة من ملف الجهة (createSmsSender). */
  smsSenderName: string;
  /** 32-byte key (base64) used to encrypt secrets at rest, e.g. staff TOTP secrets. */
  dataEncryptionKey: string;
  applicantSessionDays: number;
  staffSessionHours: number;
  /** مهلة الخمول: جلسة لم تُستعمل هذه المدة تنتهي ولو بقي من عمرها. */
  applicantIdleDays: number;
  staffIdleMinutes: number;
};

function positiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function authConfig(env: EnvSource = process.env): AuthConfig {
  return {
    smsProvider: env.SMS_PROVIDER?.trim() === "webhook" ? "webhook" : "console",
    smsWebhookUrl: env.SMS_WEBHOOK_URL?.trim() ?? "",
    smsWebhookToken: env.SMS_WEBHOOK_TOKEN ?? "",
    smsSenderName: env.SMS_SENDER_NAME?.trim() ?? "",
    dataEncryptionKey: env.DATA_ENCRYPTION_KEY?.trim() ?? "",
    applicantSessionDays: positiveNumber(env.APPLICANT_SESSION_DAYS, 30),
    staffSessionHours: positiveNumber(env.STAFF_SESSION_HOURS, 12),
    applicantIdleDays: positiveNumber(env.APPLICANT_SESSION_IDLE_DAYS, 7),
    staffIdleMinutes: positiveNumber(env.STAFF_SESSION_IDLE_MINUTES, 60),
  };
}

/** Decodes DATA_ENCRYPTION_KEY; returns null unless it is exactly 32 bytes of base64. */
export function decodeDataEncryptionKey(raw: string): Buffer | null {
  if (!raw) return null;
  try {
    const key = Buffer.from(raw, "base64");
    return key.length === 32 && key.toString("base64") === raw ? key : null;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function selfHostingProblems(env: EnvSource): string[] {
  const problems: string[] = [];
  const production = !isDevelopmentOrTest(env);
  const storage = storageConfig(env);
  const rawDriver = env.STORAGE_DRIVER?.trim();
  if (rawDriver && rawDriver !== "local" && rawDriver !== "s3")
    problems.push(`STORAGE_DRIVER must be "local" or "s3" (got "${rawDriver}")`);
  if (storage.driver === "s3") {
    for (const [name, value] of [
      ["S3_ENDPOINT", storage.s3.endpoint],
      ["S3_BUCKET", storage.s3.bucket],
      ["S3_ACCESS_KEY_ID", storage.s3.accessKeyId],
      ["S3_SECRET_ACCESS_KEY", storage.s3.secretAccessKey],
    ] as const) {
      if (!value) problems.push(`${name} is missing (required when STORAGE_DRIVER=s3)`);
    }
  }
  const auth = authConfig(env);
  const rawProvider = env.SMS_PROVIDER?.trim();
  if (rawProvider && rawProvider !== "console" && rawProvider !== "webhook")
    problems.push(`SMS_PROVIDER must be "console" or "webhook" (got "${rawProvider}")`);
  if (production && auth.smsProvider === "console")
    problems.push(
      'SMS_PROVIDER must not be "console" in production (codes would only be written to the server log)'
    );
  if (auth.smsProvider === "webhook") {
    if (!auth.smsWebhookUrl)
      problems.push("SMS_WEBHOOK_URL is missing (required when SMS_PROVIDER=webhook)");
    else {
      try {
        const url = new URL(auth.smsWebhookUrl);
        if (
          url.protocol !== "https:" &&
          !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
        )
          problems.push("SMS_WEBHOOK_URL must use https (http is allowed only for localhost)");
      } catch {
        problems.push("SMS_WEBHOOK_URL is not a valid URL");
      }
    }
  }
  if (!auth.dataEncryptionKey)
    problems.push("DATA_ENCRYPTION_KEY is missing (32 random bytes, base64)");
  else if (!decodeDataEncryptionKey(auth.dataEncryptionKey))
    problems.push("DATA_ENCRYPTION_KEY must be exactly 32 bytes encoded as base64");
  return problems;
}

// =============================================================================
// المجدول وسير العمل: JOBS_* وNOTIFY_SMS_ENABLED وWORKFLOW_FREEZE وALLOW_CLOCK_OVERRIDE.
// القراءة نفسها في server/jobs/registry.ts (jobsEnabled وjobsIntervalSeconds) وserver/workflow/contract.ts (workflowFrozen)؛
// هنا التحقق من القيم عند الإقلاع، فلا يعمل خادم بقيمة ملتبسة مثل JOBS_ENABLED=no أو WORKFLOW_FREEZE=1.
// =============================================================================

/** القيمة الوحيدة التي تسمح بـ --run-jobs-once --now=<ISO>. */
export const CLOCK_OVERRIDE_ALLOW_VALUE = "local-e2e";
/** اسم القاعدة المحلية أو قاعدة الطرفي التي يُقبل عليها تقديم الساعة. */
export const CLOCK_OVERRIDE_DATABASE_PATTERN = /^support_(local|e2e)/;
/** متغيرات ساعة يرفضها خادم الويب دائمًا: الساعة المزاحة للطرفي وحده عبر --now («لا بمتغير في خادم الويب»). */
export const WEB_SERVER_CLOCK_VARIABLES = [
  "JOBS_NOW",
  "FAKE_NOW",
  "CLOCK_NOW",
  "APP_NOW",
  "WORKFLOW_NOW",
  "FAKETIME",
] as const;
export const MIN_JOBS_INTERVAL_SECONDS = 30;
const BOOLEAN_FLAGS = ["JOBS_ENABLED", "NOTIFY_SMS_ENABLED", "WORKFLOW_FREEZE"] as const;

/** اسم القاعدة من DATABASE_URL (mysql://user:pass@host:port/name?…)، أو null. */
export function databaseNameFromUrl(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const name = decodeURIComponent(
      new URL(raw.trim()).pathname.replace(/^\/+/, "").split("/")[0] ?? ""
    );
    return name || null;
  } catch {
    return null;
  }
}

/** null إن جاز تقديم الساعة لهذا التشغيل (ALLOW_CLOCK_OVERRIDE=local-e2e وقاعدة محلية)، وإلا السبب. لا علاقة له بـ NODE_ENV: الصورة المحلية إنتاجية. */
export function clockOverrideProblem(env: EnvSource = process.env): string | null {
  if (env.ALLOW_CLOCK_OVERRIDE?.trim() !== CLOCK_OVERRIDE_ALLOW_VALUE)
    return `--now requires ALLOW_CLOCK_OVERRIDE=${CLOCK_OVERRIDE_ALLOW_VALUE}`;
  const name = databaseNameFromUrl(env.DATABASE_URL);
  if (!name || !CLOCK_OVERRIDE_DATABASE_PATTERN.test(name))
    return `--now is allowed only on a local/e2e database (name matching ${CLOCK_OVERRIDE_DATABASE_PATTERN.source}; got "${name ?? ""}")`;
  return null;
}

/** مشكلات متغيرات المجدول وسير العمل (تُضم إلى validateStartupEnv). */
export function jobsEnvProblems(env: EnvSource = process.env): string[] {
  const problems: string[] = [];
  for (const name of BOOLEAN_FLAGS) {
    const raw = env[name]?.trim().toLowerCase();
    if (raw && raw !== "true" && raw !== "false")
      problems.push(`${name} must be "true" or "false" (got "${env[name]}")`);
  }
  const interval = env.JOBS_INTERVAL_SECONDS?.trim();
  if (
    interval &&
    !(Number.isInteger(Number(interval)) && Number(interval) >= MIN_JOBS_INTERVAL_SECONDS)
  )
    problems.push(
      `JOBS_INTERVAL_SECONDS must be an integer ≥ ${MIN_JOBS_INTERVAL_SECONDS} (got "${interval}")`
    );
  const allow = env.ALLOW_CLOCK_OVERRIDE?.trim();
  if (allow && allow !== "false" && allow !== CLOCK_OVERRIDE_ALLOW_VALUE)
    problems.push(
      `ALLOW_CLOCK_OVERRIDE must be "${CLOCK_OVERRIDE_ALLOW_VALUE}" or unset (got "${allow}")`
    );
  if (allow === CLOCK_OVERRIDE_ALLOW_VALUE) {
    const name = databaseNameFromUrl(env.DATABASE_URL);
    if (!name || !CLOCK_OVERRIDE_DATABASE_PATTERN.test(name))
      problems.push(
        `ALLOW_CLOCK_OVERRIDE=${CLOCK_OVERRIDE_ALLOW_VALUE} is set on a non-local database ("${name ?? ""}")`
      );
  }
  for (const name of WEB_SERVER_CLOCK_VARIABLES)
    if (env[name]?.trim())
      problems.push(
        `${name} must not be set: the clock is never shifted in the web server (use --run-jobs-once --now=<ISO>)`
      );
  return problems;
}

/**
 * القيم السرية المنشورة في هذا المستودع (.env.example وملفات compose للتجربة والتطوير). يعرفها كل من قرأ المستودع، ومن يعرف JWT_SECRET
 * يستطيع تزوير جلسة أي موظف؛ فيرفضها الخادم في الإنتاج. القائمة مطابقة للملفات باختبار env.publishedSecrets.contract.test.ts.
 */
export const PUBLISHED_SECRETS: Readonly<
  Record<"JWT_SECRET" | "DATA_ENCRYPTION_KEY", readonly string[]>
> = {
  JWT_SECRET: [
    "change-me-to-a-long-random-secret-of-32-plus-chars",
    "local-trial-only-jwt-secret-do-not-use-in-production",
    "devcontainer-only-jwt-secret-do-not-use-in-production",
  ],
  DATA_ENCRYPTION_KEY: ["Q6D/2vaDwJPEWMkQxo51iax5AoWmq+Z008RJ6bSpUrI="],
};

/** هل عنوان مزود الرسائل على هذا الجهاز نفسه؟ هذا ما يميز بيئة التجربة من خادم يرسل إلى هواتف حقيقية. */
function smsStaysOnThisMachine(env: EnvSource): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(env.SMS_WEBHOOK_URL?.trim() ?? "").hostname);
  } catch {
    return false;
  }
}

/**
 * في الإنتاج تُرفض القيم المنشورة. والاستثناء الوحيد بيئة التجربة المحلية (docker-compose.local.yml)، فصورتها إنتاجية:
 * LOCAL_TRIAL=true، ولا يُقبل إلا ورسائل الدخول تبقى على الجهاز نفسه، فلا يفتح خادمًا حقيقيًا بالخطأ.
 */
function publishedSecretProblems(env: EnvSource): string[] {
  const problems: string[] = [];
  const trial = env.LOCAL_TRIAL?.trim() === "true";
  if (trial && !smsStaysOnThisMachine(env))
    problems.push(
      "LOCAL_TRIAL is only for the local trial stack, where SMS_WEBHOOK_URL points to this machine; remove it on a real server"
    );
  if (isDevelopmentOrTest(env) || trial) return problems;
  for (const [name, values] of Object.entries(PUBLISHED_SECRETS))
    if (values.includes(env[name]?.trim() ?? ""))
      problems.push(
        `${name} is a value published in the repository; generate your own (docs/deployment.md, section 3)`
      );
  return problems;
}

/** يتحقق من متغيرات البيئة الحرجة: يحذّر فقط في التطوير والاختبار، ويفشل فورًا في غيرهما. يعيد قائمة المشكلات. */
export function validateStartupEnv(
  env: EnvSource = process.env,
  warn: (message: string) => void = console.warn
): string[] {
  const problems: string[] = [];
  const secret = env.JWT_SECRET ?? "";
  if (!secret) problems.push("JWT_SECRET is missing");
  else if (secret.length < MIN_JWT_SECRET_LENGTH)
    problems.push(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
  if (!env.DATABASE_URL) problems.push("DATABASE_URL is missing");
  problems.push(...selfHostingProblems(env));
  problems.push(...jobsEnvProblems(env));
  problems.push(...publishedSecretProblems(env));
  if (problems.length === 0) return problems;
  if (!isDevelopmentOrTest(env))
    throw new Error(`[Env] Invalid production configuration: ${problems.join("; ")}`);
  warn(`[Env] Configuration warnings: ${problems.join("; ")}`);
  return problems;
}
