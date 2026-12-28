import express from "express";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { organizationProfileSchema } from "../../shared/organization";
import { serveStatic } from "./vite";

const root = path.resolve(import.meta.dirname, "../..");
const profile = organizationProfileSchema.parse(
  JSON.parse(readFileSync(path.join(root, "config/organization.json"), "utf8"))
);
let server: Server | null = null;

function distWithShell() {
  const dist = mkdtempSync(path.join(tmpdir(), "dist-public-"));
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(
    path.join(dist, "index.html"),
    readFileSync(path.join(root, "client/index.html"), "utf8"),
    "utf8"
  );
  writeFileSync(
    path.join(dist, "manifest.webmanifest"),
    readFileSync(path.join(root, "client/public/manifest.webmanifest"), "utf8"),
    "utf8"
  );
  writeFileSync(path.join(dist, "assets", "app.js"), "console.log(1)", "utf8");
  return dist;
}

async function start(dist: string, org: Parameters<typeof serveStatic>[2] = profile) {
  const app = express();
  serveStatic(app, dist, org);
  server = createServer(app);
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

describe("الخدمة الثابتة في الإنتاج تحقن هوية الجهة", () => {
  it("الصفحة الرئيسية / ومسار تطبيق عميق كلاهما يحمل العنوان واللون والمتغيرات من الملف", async () => {
    const base = await start(distWithShell());
    for (const url of ["/", "/index.html", "/apply", "/some/deep/route"]) {
      const response = await fetch(base + url);
      const html = await response.text();
      expect(response.status, url).toBe(200);
      expect(response.headers.get("cache-control"), url).toBe("no-cache");
      // اسم المنصة «استحقاق» من ملف الجهة (platformNameAr) قبل اسم الجهة.
      expect(html, url).toContain("<title>استحقاق | جمعية النموذج الخيرية</title>");
      expect(html, url).toContain('<meta name="theme-color" content="#2C4A8A" />');
      expect(html, url).toContain("--org-primary:#2C4A8A");
    }
  });

  it("جهة أخرى: بتغيير الملف وحده يتغير كل شيء (بلا تعديل برمجي)", async () => {
    // جهة أخرى بلا اسم منصة: العنوان اسمها وحده.
    const { platformNameAr: _platformName, ...withoutPlatform } = profile;
    const other = {
      ...withoutPlatform,
      nameAr: "جمعية الخير",
      shortNameAr: "الخير",
      colors: { ...profile.colors, primary: "#7A1F2B" },
    };
    const html = await (await fetch((await start(distWithShell(), other)) + "/")).text();
    expect(html).toContain("<title>جمعية الخير</title>");
    expect(html).toContain("--org-primary:#7A1F2B");
    expect(html).not.toContain("جمعية النموذج الخيرية");
  });

  it("الملفات الثابتة كما هي، والبيان يحمل اسم الجهة", async () => {
    const base = await start(distWithShell());
    expect(await (await fetch(`${base}/assets/app.js`)).text()).toBe("console.log(1)");
    const manifest = (await (await fetch(`${base}/manifest.webmanifest`)).json()) as {
      name: string;
      short_name: string;
      theme_color: string;
    };
    expect(manifest).toMatchObject({
      name: "استحقاق — جمعية النموذج الخيرية",
      short_name: "استحقاق",
      theme_color: "#2C4A8A",
    });
  });

  it("مصدر هوية غير متزامن يُقرأ عند كل طلب: تغيّر المصطلحات يظهر في الصفحة والبيان بلا إعادة تشغيل", async () => {
    let terms: { committeeAr?: string } | undefined; // اسم اللجنة بدل تسمية التصويت الملغاة
    const base = await start(distWithShell(), async () => ({
      ...profile,
      ...(terms ? { terms } : {}),
    }));
    const read = async () => {
      const html = await (await fetch(`${base}/`)).text();
      const raw =
        /<script id="org-profile" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1] ??
        "";
      return JSON.parse(raw) as { terms?: { committeeAr?: string } };
    };
    expect((await read()).terms).toBeUndefined();
    terms = { committeeAr: "المجلس" };
    expect((await read()).terms).toEqual({ committeeAr: "المجلس" });
    terms = { committeeAr: "الهيئة" };
    expect((await read()).terms).toEqual({ committeeAr: "الهيئة" });
  });
});
