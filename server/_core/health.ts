import { sql } from "drizzle-orm";
import type { Express, Request, Response } from "express";
import { getDb } from "../db";

/**
 * التشغيل خلف وكيل عكسي (Traefik أو Caddy أو nginx): فحص الصحة وإعداد الثقة بالوكيل.
 */

type EnvSource = Record<string, string | undefined>;

export type TrustProxySetting = boolean | number | string;

/**
 * قيمة "trust proxy" في Express حتى يعكس req.secure وreq.protocol وreq.ip رأس X-Forwarded-* من الوكيل.
 * TRUST_PROXY: عدد القفزات (1 لوكيل واحد، 2 إن كان أمامه شبكة توزيع محتوى)، أو true/false،
 * أو قائمة عناوين/شبكات يقبلها Express (مثل "loopback, 10.0.0.0/8").
 * الافتراضي: قفزة واحدة في الإنتاج، ومعطل في غيره.
 */
export function resolveTrustProxy(env: EnvSource = process.env): TrustProxySetting {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw) return env.NODE_ENV === "production" ? 1 : false;
  const lowered = raw.toLowerCase();
  if (lowered === "true") return true;
  if (lowered === "false") return false;
  if (/^\d+$/.test(raw)) return Number(raw) === 0 ? false : Number(raw);
  return raw;
}

export const HEALTH_PATH = "/healthz";
export const HEALTH_DB_TIMEOUT_MS = 2000;

export type HealthDeps = {
  /** ينفّذ استعلامًا تافهًا على قاعدة البيانات، ويرمي عند الفشل. */
  pingDatabase: () => Promise<void>;
  timeoutMs?: number;
  warn?: (message: string) => void;
};

async function pingDatabase(): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  await db.execute(sql`SELECT 1`);
}

function withTimeout(task: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

/** 200 عند استجابة قاعدة البيانات خلال المهلة، وإلا 503. بلا مصادقة ولا بيانات شخصية ولا تخزين مؤقت. */
export function createHealthHandler(deps: HealthDeps = { pingDatabase }) {
  const timeoutMs = deps.timeoutMs ?? HEALTH_DB_TIMEOUT_MS;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  return async (_req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    try {
      await withTimeout(deps.pingDatabase(), timeoutMs);
      res.status(200).json({ status: "ok" });
    } catch (error) {
      warn(
        `[Health] database check failed: ${error instanceof Error ? error.message : String(error)}`
      );
      res.status(503).json({ status: "unavailable" });
    }
  };
}

export function registerHealthRoutes(app: Express, deps?: HealthDeps) {
  app.get(HEALTH_PATH, createHealthHandler(deps));
}
