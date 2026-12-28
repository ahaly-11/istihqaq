import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";

vi.mock("../db", () => ({ getDb: vi.fn() }));

import { getDb } from "../db";
import { HEALTH_PATH, registerHealthRoutes, type HealthDeps } from "./health";
import { systemRouter } from "./systemRouter";

const servers: Server[] = [];

async function startApp(deps?: HealthDeps): Promise<string> {
  const app = express();
  registerHealthRoutes(app, deps);
  const server = await new Promise<Server>(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${HEALTH_PATH}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(resolve => s.close(resolve))));
  vi.mocked(getDb).mockReset();
});

describe("فحص صحة الخادم /healthz", () => {
  it("يعيد 200 مع status=ok وبلا تخزين مؤقت حين تجيب قاعدة البيانات", async () => {
    const url = await startApp({
      pingDatabase: vi.fn().mockResolvedValue(undefined),
      warn: vi.fn(),
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("يعيد 503 دون كشف تفاصيل الخطأ حين تفشل قاعدة البيانات", async () => {
    const warn = vi.fn();
    const url = await startApp({
      pingDatabase: vi.fn().mockRejectedValue(new Error("ECONNREFUSED 10.0.0.9:3306 user=root")),
      warn,
    });
    const res = await fetch(url);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ status: "unavailable" });
    expect(body).not.toContain("ECONNREFUSED");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ECONNREFUSED"));
  });

  it("يعيد 503 حين لا تجيب قاعدة البيانات خلال المهلة", async () => {
    const started = Date.now();
    const url = await startApp({
      pingDatabase: () => new Promise(() => undefined),
      timeoutMs: 50,
      warn: vi.fn(),
    });
    const res = await fetch(url);
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("ينفذ SELECT 1 على قاعدة البيانات افتراضيًا، ويعيد 503 إن لم تُضبط", async () => {
    const execute = vi.fn().mockResolvedValue([[{ 1: 1 }], []]);
    vi.mocked(getDb).mockResolvedValue({ execute } as never);
    const url = await startApp();
    expect((await fetch(url)).status).toBe(200);
    const query = execute.mock.calls[0]?.[0] as { queryChunks: Array<{ value?: string[] }> };
    expect(query.queryChunks.flatMap(chunk => chunk.value ?? []).join("")).toBe("SELECT 1");

    vi.mocked(getDb).mockResolvedValue(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await fetch(url)).status).toBe(503);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("DATABASE_URL is not configured"));
    warn.mockRestore();
  });
});

describe("موجّه النظام", () => {
  it("يبقي system.health عاملًا", async () => {
    const caller = systemRouter.createCaller({ user: null, req: {}, res: {} } as never);
    expect(await caller.health({ timestamp: Date.now() })).toEqual({ ok: true });
  });

  it("الموجّه العام لا يعرض إلا فحص السلامة", () => {
    expect(Object.keys(systemRouter._def.procedures)).toEqual(["health"]);
  });
});
