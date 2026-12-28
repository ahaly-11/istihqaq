import "./processTimeZone"; // first: everything after it reads the clock in UTC
import "dotenv/config";
import compression from "compression";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerStorageProxy, STORAGE_PROXY_ROUTES } from "./storageProxy";
import { bodyTooLargeHandler, DEFAULT_BODY_LIMIT, jsonBodyParser } from "./bodyLimits";
import { registerSecurityHeaders } from "./securityHeaders";
import { rejectCrossSiteTrpc } from "./crossSite";
import { sdk } from "./sdk";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { getOrganizationProfile } from "./organization";
import { serveStatic, setupVite } from "./vite";
import { resolveListenHost, validateStartupEnv } from "./env";
import { registerHealthRoutes, resolveTrustProxy } from "./health";
import { resolveMigrationMode, runMigrations } from "./migrate";
import { TRPC_MAX_BATCH_SIZE, trpcBatchGuard } from "./trpcBatchGuard";
import {
  createScheduler,
  exitCodeForBeat,
  JobsCliError,
  resolveJobsCliMode,
  runJobsOnce,
  type Scheduler,
} from "../jobs/scheduler";

function isPortAvailable(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, host, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(host: string, startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port, host)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function applyMigrations() {
  try {
    await runMigrations();
  } catch (error) {
    console.error("[Migrate] Migration failed; exiting without starting the server");
    throw error;
  }
}

/**
 * `--run-jobs-once [--now=<ISO>]`: نبضة مجدول واحدة ثم خروج، للتشغيل اليدوي أو مهمة مجدولة في منصة النشر، وللطرفي بساعة مزاحة
 * (--now بشرط ALLOW_CLOCK_OVERRIDE=local-e2e وقاعدة محلية). يطبع تقرير النبضة JSON، ورمز الخروج من exitCodeForBeat.
 */
async function runJobsOnceAndExit(now: Date | null) {
  validateStartupEnv();
  const report = await runJobsOnce({ now });
  console.log(JSON.stringify(report));
  process.exit(exitCodeForBeat(report));
}

async function startServer() {
  let jobsMode: ReturnType<typeof resolveJobsCliMode>;
  try {
    jobsMode = resolveJobsCliMode();
  } catch (error) {
    if (error instanceof JobsCliError) {
      console.error(`[Jobs] ${error.message}`);
      process.exit(2);
    }
    throw error;
  }
  if (jobsMode.mode === "once") {
    await runJobsOnceAndExit(jobsMode.now);
    return;
  }
  const migrationMode = resolveMigrationMode();
  // `--migrate-only`: apply migrations against DATABASE_URL and exit (pnpm db:migrate, or inside the container).
  if (migrationMode === "only") {
    await applyMigrations();
    process.exit(0);
  }
  // fail fast in production on missing/weak critical secrets; warn only elsewhere
  validateStartupEnv();
  // هوية الجهة (config/organization.json أو ORGANIZATION_PROFILE_PATH): تُحمَّل وتُتحقق قبل أي شيء آخر، فالفاسد يوقف الإقلاع بسبب واضح.
  try {
    getOrganizationProfile();
  } catch (error) {
    console.error(`[Organization] ${(error as Error).message}`);
    process.exit(1);
  }
  // Apply pending migrations before accepting traffic (default in production; RUN_MIGRATIONS=false disables).
  if (migrationMode === "startup") {
    await applyMigrations();
  }
  const app = express();
  // Behind a reverse proxy: trust X-Forwarded-* so req.secure/req.protocol/req.ip reflect the client (secure cookies).
  app.set("trust proxy", resolveTrustProxy());
  const server = createServer(app);
  registerSecurityHeaders(app, {
    contentSecurityPolicy: process.env.NODE_ENV !== "development",
    analyticsEndpoint: process.env.VITE_ANALYTICS_ENDPOINT,
    filePathPrefixes: STORAGE_PROXY_ROUTES.map(route => route.replace(/\*$/, "")),
  });
  registerHealthRoutes(app);
  // Compress HTML, JS, CSS and API JSON: most users are on mobile networks.
  app.use(compression());
  // A small body limit by default; the larger one only for signed-in upload procedures (bodyLimits.ts).
  app.use(jsonBodyParser(req => sdk.authenticateRequest(req)));
  app.use(express.urlencoded({ limit: DEFAULT_BODY_LIMIT, extended: true, inflate: false }));
  app.use(bodyTooLargeHandler);
  registerStorageProxy(app);
  // tRPC API: no cross-site requests, batches are capped, and sensitive sign-in calls must travel alone in their request.
  app.use(
    "/api/trpc",
    // ردود البيانات لا تُخزَّن في المتصفح ولا في وكيل أو CDN بينهما.
    (_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    rejectCrossSiteTrpc,
    trpcBatchGuard,
    createExpressMiddleware({
      router: appRouter,
      createContext,
      maxBatchSize: TRPC_MAX_BATCH_SIZE,
      // الواجهة ترسل الاستعلامات بـ POST كي لا تظهر مدخلاتها في العنوان (client/src/main.tsx).
      allowMethodOverride: true,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // Development only: if the port is taken, use the next free one. Elsewhere a proxy or a health check expects this
  // exact port, so a busy port stops the server with an error instead of moving it silently.
  const host = resolveListenHost();
  const preferredPort = parseInt(process.env.PORT || "3000");
  const port =
    process.env.NODE_ENV === "development"
      ? await findAvailablePort(host, preferredPort)
      : preferredPort;

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // المجدول بعد الاستماع: JOBS_ENABLED=false يعطله، وGET_LOCK يمنع نسختين متزامنتين من تشغيل المهام معًا.
  const scheduler = createScheduler();
  server.listen(port, host, () => {
    console.log(`Server running on http://${host}:${port}/`);
    scheduler.start();
  });
  installGracefulShutdown(server, scheduler);
}

/**
 * On redeploy Docker sends SIGTERM and waits ~10s before SIGKILL: stop accepting
 * connections, let in-flight requests (uploads, multi-step writes) finish, then exit cleanly.
 * المجدول: يتوقف مؤقته فورًا، وتُنتظر النبضة الجارية ضمن المهلة نفسها، ولا تبدأ مهمة جديدة. والقفل يُحرر بنهاية النبضة
 * أو بإغلاق اتصاله عند الخروج، والمهمة المقطوعة يعلّمها الإقلاع التالي abandoned.
 */
function installGracefulShutdown(
  server: ReturnType<typeof createServer>,
  scheduler: Scheduler,
  graceMs = 8000
) {
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] ${signal} received; closing gracefully`);
    const httpClosed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();
    setTimeout(() => {
      console.warn("[Server] Forcing exit after grace period");
      process.exit(0);
    }, graceMs).unref();
    void Promise.all([httpClosed, scheduler.stop(graceMs - 1000)]).then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

startServer().catch(error => {
  console.error(error);
  process.exit(1);
});
