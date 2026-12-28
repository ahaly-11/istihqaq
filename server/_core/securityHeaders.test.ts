import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  registerSecurityHeaders,
  type SecurityHeadersOptions,
} from "./securityHeaders";

const directives = (policy: string) =>
  new Map(policy.split("; ").map(item => [item.split(" ")[0], item.split(" ").slice(1)]));

async function headersFor(
  options: SecurityHeadersOptions,
  path: string,
  requestHeaders: Record<string, string> = {}
) {
  const app = express();
  app.set("trust proxy", 1);
  registerSecurityHeaders(app, options);
  app.get("*", (_req, res) => res.send("ok"));
  const server = app.listen(0);
  try {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
      { headers: requestHeaders }
    );
    return response.headers;
  } finally {
    server.close();
  }
}

describe("ترويسات الحماية", () => {
  it("CSP تمنع التأطير والسكربت الخارجي وeval، وتسمح بـ WebAssembly لمولّد PDF وحده", () => {
    const policy = directives(contentSecurityPolicy());
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("default-src")).toEqual(["'self'"]);
    expect(policy.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(policy.get("connect-src")).toEqual(["'self'", "data:"]);
  });

  it("أصل التحليلات وحده يُضاف إلى السكربت والإرسال، والرابط غير الصالح يُتجاهل", () => {
    const policy = directives(contentSecurityPolicy("https://stats.example.org/path/"));
    expect(policy.get("script-src")).toContain("https://stats.example.org");
    expect(policy.get("connect-src")).toContain("https://stats.example.org");
    expect(contentSecurityPolicy("not a url")).toBe(contentSecurityPolicy());
    expect(contentSecurityPolicy("javascript:alert(1)")).toBe(contentSecurityPolicy());
  });

  it("كل استجابة بلا x-powered-by ومعها منع التأطير وnosniff، وCSP خارج التطوير", async () => {
    const headers = await headersFor({ contentSecurityPolicy: true }, "/casework");
    expect(headers.get("x-powered-by")).toBeNull();
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("same-origin");
    expect(headers.get("content-security-policy")).toBe(contentSecurityPolicy());
    expect(
      (await headersFor({ contentSecurityPolicy: false }, "/casework")).get(
        "content-security-policy"
      )
    ).toBeNull();
  });

  it("HSTS على HTTPS وحده (خلف الوكيل)", async () => {
    expect(
      (await headersFor({ contentSecurityPolicy: true }, "/")).get("strict-transport-security")
    ).toBeNull();
    expect(
      (
        await headersFor({ contentSecurityPolicy: true }, "/", { "X-Forwarded-Proto": "https" })
      ).get("strict-transport-security")
    ).toBe("max-age=31536000; includeSubDomains");
  });

  it("ملفات التخزين بلا CSP حتى يعمل عارض PDF، ومنع التأطير يبقى", async () => {
    const headers = await headersFor(
      { contentSecurityPolicy: true, filePathPrefixes: ["/files/"] },
      "/files/support-applications/1/a.pdf"
    );
    expect(headers.get("content-security-policy")).toBeNull();
    expect(headers.get("x-frame-options")).toBe("DENY");
  });
});
