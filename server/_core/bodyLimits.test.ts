import express from "express";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { appRouter } from "../routers";
import {
  BODY_TOO_LARGE_MESSAGE,
  bodyTooLargeHandler,
  isUploadRequest,
  jsonBodyParser,
  MAX_PARALLEL_UPLOADS_PER_USER,
  PARALLEL_UPLOADS_MESSAGE,
  UPLOAD_PROCEDURES,
} from "./bodyLimits";

type ZodNode = {
  _zod?: {
    def?: {
      type?: string;
      shape?: Record<string, ZodNode>;
      element?: ZodNode;
      innerType?: ZodNode;
      in?: ZodNode;
      out?: ZodNode;
      options?: ZodNode[];
    };
  };
};

/** هل في المدخل حقل base64 (مرفق)؟ يمشي كائنات zod ومصفوفاتها وأغلفتها. */
function carriesFile(schema: ZodNode | undefined): boolean {
  const def = schema?._zod?.def;
  if (!def) return false;
  if (def.type === "object")
    return Object.entries(def.shape ?? {}).some(
      ([key, child]) => key === "base64" || carriesFile(child)
    );
  return [def.element, def.innerType, def.in, def.out, ...(def.options ?? [])].some(child =>
    carriesFile(child)
  );
}

async function post(
  path: string,
  bytes: number,
  authenticate: () => Promise<unknown> = () => Promise.reject(new Error("no session"))
) {
  const app = express();
  app.use(jsonBodyParser(authenticate));
  app.use(bodyTooLargeHandler);
  app.post("*", (req, res) => res.json({ received: JSON.stringify(req.body).length }));
  const server = app.listen(0);
  try {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ json: { padding: "x".repeat(bytes) } }),
      }
    );
    return { status: response.status, body: await response.json() };
  } finally {
    server.close();
  }
}

describe("حدود جسم الطلب", () => {
  it("يتعرف على إجراء الرفع منفردًا ومجمّعًا، وفي POST وحده", () => {
    expect(isUploadRequest({ method: "POST", path: "/api/trpc/applications.submit" })).toBe(true);
    expect(isUploadRequest({ method: "POST", path: "/api/trpc/auth.me,appeals.file" })).toBe(true);
    expect(isUploadRequest({ method: "GET", path: "/api/trpc/applications.submit" })).toBe(false);
    expect(isUploadRequest({ method: "POST", path: "/api/trpc/criteria.preview" })).toBe(false);
    expect(isUploadRequest({ method: "POST", path: "/files/applications.submit" })).toBe(false);
  });

  it("قائمة الرفع تطابق كل إجراء في appRouter يقبل ملفًا (base64)، فلا يُنسى إجراء رفع جديد", () => {
    const procedures = (
      appRouter as unknown as {
        _def: { procedures: Record<string, { _def: { inputs: ZodNode[] } }> };
      }
    )._def.procedures;
    const withFiles = Object.entries(procedures)
      .filter(([, procedure]) => procedure._def.inputs.some(carriesFile))
      .map(([name]) => name)
      .sort();
    expect(withFiles).toEqual([...UPLOAD_PROCEDURES].sort());
  });

  it("الحد الافتراضي يرفض أكثر من 1MB بخطأ tRPC عربي، مفردًا ومجمّعًا", async () => {
    expect((await post("/api/trpc/criteria.preview", 512 * 1024)).status).toBe(200);
    const single = await post("/api/trpc/criteria.preview", 2 * 1024 * 1024);
    expect(single.status).toBe(413);
    expect(single.body.error.json).toMatchObject({
      message: BODY_TOO_LARGE_MESSAGE,
      data: { code: "PAYLOAD_TOO_LARGE", httpStatus: 413 },
    });
    const batch = await post("/api/trpc/auth.me,criteria.preview?batch=1", 2 * 1024 * 1024);
    expect(batch.status).toBe(413);
    expect(batch.body).toHaveLength(2);
  });

  it("الحد الأكبر لطلب رفع من جلسة صالحة وحدها", async () => {
    expect((await post("/api/trpc/applications.submit", 2 * 1024 * 1024)).status).toBe(413);
    expect(
      (
        await post("/api/trpc/applications.submit", 2 * 1024 * 1024, () =>
          Promise.resolve({ id: 1 })
        )
      ).status
    ).toBe(200);
    expect(
      (
        await post("/api/trpc/applications.submit", 51 * 1024 * 1024, () =>
          Promise.resolve({ id: 1 })
        )
      ).status
    ).toBe(413);
  });

  it("الجسم المضغوط مرفوض قبل فك ضغطه، حتى من جلسة صالحة", async () => {
    const app = express();
    app.use(jsonBodyParser(() => Promise.resolve({ id: 1 })));
    let parsed = 0;
    app.post("*", (_req, res) => {
      parsed++;
      res.json({});
    });
    const server = app.listen(0);
    try {
      const bomb = gzipSync(JSON.stringify(Array.from({ length: 200_000 }, () => ({}))));
      expect(bomb.length).toBeLessThan(5000);
      for (const path of ["/api/trpc/auth.requestOtp", "/api/trpc/applications.submit"]) {
        const response = await fetch(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
            body: new Uint8Array(bomb),
          }
        );
        expect([path, response.status]).toEqual([path, 415]);
      }
      expect(parsed).toBe(0);
    } finally {
      server.close();
    }
  });

  it("لا يحجز مستخدم واحد الذاكرة برفع متوازٍ، ولا يتأثر غيره، ويعود له الرفع بعد انتهاء ما سبق", async () => {
    const app = express();
    app.use(jsonBodyParser(async req => ({ id: req.headers["x-user"] })));
    const waiting: Array<() => void> = [];
    app.post("*", (_req, res) => {
      waiting.push(() => res.json({ ok: true }));
    });
    const server = app.listen(0);
    const body = JSON.stringify({ json: "x".repeat(2 * 1024 * 1024) });
    const upload = (user: string) =>
      fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc/applications.submit`,
        { method: "POST", headers: { "Content-Type": "application/json", "x-user": user }, body }
      );
    const reached = async (count: number) => {
      for (let i = 0; i < 500 && waiting.length < count; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      expect(waiting).toHaveLength(count);
    };
    try {
      const running = Array.from({ length: MAX_PARALLEL_UPLOADS_PER_USER }, () => upload("1"));
      await reached(MAX_PARALLEL_UPLOADS_PER_USER);
      const refused = await upload("1");
      expect(refused.status).toBe(429);
      expect((await refused.json()).error.json.message).toBe(PARALLEL_UPLOADS_MESSAGE);
      running.push(upload("2"));
      await reached(MAX_PARALLEL_UPLOADS_PER_USER + 1);
      waiting.splice(0).forEach(finish => finish());
      for (const response of await Promise.all(running)) {
        expect(response.status).toBe(200);
        await response.text();
      }
      const again = upload("1");
      await reached(1);
      waiting.splice(0).forEach(finish => finish());
      expect((await again).status).toBe(200);
    } finally {
      server.close();
    }
  });
});
