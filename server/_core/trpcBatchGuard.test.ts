import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  trpcBatchGuard,
  trpcBatchViolation,
  trpcProcedurePaths,
  TRPC_MAX_BATCH_SIZE,
} from "./trpcBatchGuard";

describe("حماية الطلبات المجمّعة في tRPC", () => {
  it("يستخرج أسماء الإجراءات من المسار المجمّع والمرمّز", () => {
    expect(trpcProcedurePaths("/auth.me,supportTypes.list")).toEqual([
      "auth.me",
      "supportTypes.list",
    ]);
    expect(trpcProcedurePaths("/auth.staffLogin%2Cauth.staffLogin")).toEqual([
      "auth.staffLogin",
      "auth.staffLogin",
    ]);
    expect(trpcProcedurePaths("/")).toEqual([]);
  });

  it("يرفض خلط إجراء دخول حساس بغيره ويقبله منفردًا", () => {
    expect(trpcBatchViolation(["auth.staffLogin", "auth.staffLogin"])).toContain("منفردًا");
    expect(trpcBatchViolation(["auth.verifyOtp", "auth.me"])).toContain("منفردًا");
    expect(trpcBatchViolation(["auth.staffLogin"])).toBeNull();
    expect(trpcBatchViolation(["auth.me", "supportTypes.list", "criteria.list"])).toBeNull();
  });

  it("حد الطلب المجمّع معقول لصفحات الواجهة", () => {
    expect(TRPC_MAX_BATCH_SIZE).toBeGreaterThanOrEqual(5);
    expect(TRPC_MAX_BATCH_SIZE).toBeLessThanOrEqual(20);
  });

  it("يعيد خطأ tRPC بصيغة المصفوفة للطلب المجمّع ويمرر الطلب السليم", async () => {
    const app = express();
    app.use("/api/trpc", trpcBatchGuard, (_req, res) => res.json({ passed: true }));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
      const blocked = await fetch(`${base}/auth.staffLogin,auth.staffLogin?batch=1`, {
        method: "POST",
      });
      expect(blocked.status).toBe(400);
      const body = await blocked.json();
      expect(Array.isArray(body) && body).toHaveLength(2);
      expect(body[0].error.json.data.code).toBe("BAD_REQUEST");
      const allowed = await fetch(`${base}/auth.staffLogin?batch=1`, { method: "POST" });
      expect(await allowed.json()).toEqual({ passed: true });
    } finally {
      server.close();
    }
  });
});
