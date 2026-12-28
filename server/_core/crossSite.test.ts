import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { CROSS_SITE_MESSAGE, isCrossSiteRequest, rejectCrossSiteTrpc } from "./crossSite";
import { createStorageProxyHandler, STORAGE_CROSS_SITE_MESSAGE_AR } from "./storageProxy";

const withSite = (site?: string) => ({ headers: site ? { "sec-fetch-site": site } : {} });

describe("الطلبات القادمة من موقع آخر", () => {
  it("يعدّ cross-site وsame-site من موقع آخر، ويقبل same-origin وnone وغياب الترويسة", () => {
    expect(isCrossSiteRequest(withSite("cross-site"))).toBe(true);
    expect(isCrossSiteRequest(withSite("same-site"))).toBe(true);
    expect(isCrossSiteRequest(withSite("same-origin"))).toBe(false);
    expect(isCrossSiteRequest(withSite("none"))).toBe(false);
    expect(isCrossSiteRequest(withSite())).toBe(false);
  });

  it("tRPC يرفض الطلب القادم من موقع آخر بخطأ FORBIDDEN، مفردًا ومجمّعًا، قبل الإجراء", async () => {
    let reached = 0;
    const app = express();
    app.use("/api/trpc", rejectCrossSiteTrpc, (_req, res) => {
      reached += 1;
      res.json({ passed: true });
    });
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
      const single = await fetch(`${base}/committee.package?input=%7B%7D`, {
        headers: { "Sec-Fetch-Site": "cross-site" },
      });
      expect(single.status).toBe(403);
      expect((await single.json()).error.json).toMatchObject({
        message: CROSS_SITE_MESSAGE,
        data: { code: "FORBIDDEN", httpStatus: 403 },
      });
      const batch = await fetch(`${base}/auth.me,committee.package?batch=1`, {
        headers: { "Sec-Fetch-Site": "same-site" },
      });
      expect(await batch.json()).toHaveLength(2);
      expect(reached).toBe(0);
      expect(
        await (
          await fetch(`${base}/auth.me`, { headers: { "Sec-Fetch-Site": "same-origin" } })
        ).json()
      ).toEqual({ passed: true });
      expect(await (await fetch(`${base}/auth.me`)).json()).toEqual({ passed: true });
    } finally {
      server.close();
    }
  });

  it("رابط ملف من موقع آخر لا يفتح المرفق ولا يمر بالتحقق من الجلسة ولا يكتب صف وصول", async () => {
    const calls: string[] = [];
    const handler = createStorageProxyHandler({
      authenticate: async () => {
        calls.push("authenticate");
        return null;
      },
      findDocumentOwner: async () => {
        calls.push("findDocumentOwner");
        return null;
      },
      getObject: async () => {
        calls.push("getObject");
        return null;
      },
      logStaffAccess: async () => {
        calls.push("log");
      },
    });
    const app = express();
    app.get("/files/*", handler);
    const server = app.listen(0);
    try {
      const response = await fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/files/support-applications/1/a.pdf`,
        { headers: { "Sec-Fetch-Site": "cross-site" } }
      );
      expect(response.status).toBe(403);
      expect(await response.text()).toContain(STORAGE_CROSS_SITE_MESSAGE_AR);
      expect(calls).toEqual([]);
    } finally {
      server.close();
    }
  });
});
