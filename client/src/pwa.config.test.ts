import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const pageShell = readFileSync(new URL("../index.html", import.meta.url), "utf8");

describe("إعداد تجربة الجوال وPWA", () => {
  it("يعلن اسم التطبيق واتجاهه العربي وطريقة تشغيله المستقلة", () => {
    const parsed = JSON.parse(manifest) as {
      name: string;
      dir: string;
      display: string;
      icons: unknown[];
    };
    // الأساس عام؛ الخادم يستبدل الاسم والألوان بهوية الجهة (server/_core/organization.ts، ومغطى في organization.test.ts)
    expect(parsed.name).toBe("منصة الدعم");
    expect(parsed.dir).toBe("rtl");
    expect(parsed.display).toBe("standalone");
    expect(parsed.icons.length).toBeGreaterThan(0);
    expect(pageShell).toContain('rel="manifest"');
  });

  it("product-name: وصف محايد مؤقت واحد في البيان وفي الصفحة، عربي بلا لاتيني، لا يسمّي منتجًا نهائيًا ولا يصف المنصة «تعليمية» أو «مختبرًا»", () => {
    const parsed = JSON.parse(manifest) as {
      description: string;
      name: string;
      short_name: string;
    };
    const meta = /<meta name="description" content="([^"]+)" \/>/.exec(pageShell);
    expect(meta, "وصف الصفحة").not.toBeNull();
    expect(meta![1]).toBe(parsed.description);
    expect(parsed.description).not.toMatch(/[A-Za-z]/);
    expect(parsed.description).not.toMatch(/تعليمية|داخلية|مختبر|تجريبي/);
    // لا اسم منتج في الوصف: الاسم النهائي ووصفه يحددهما كل مشغّل، فلا يكرر الوصف اسمًا من البيان.
    for (const name of [parsed.short_name, ...parsed.name.split(/\s+—\s+/)])
      expect(parsed.description).not.toContain(name);
  });

  it("رمز SVG الاحتياطي محايد (رمادي) لا يحمل لون جهة معينة؛ أيقونة الجهة تأتي من شعارها المربع", () => {
    const icon = readFileSync(new URL("../public/pwa-icon.svg", import.meta.url), "utf8");
    const profile = readFileSync(
      new URL("../../config/organization.json", import.meta.url),
      "utf8"
    );
    for (const color of profile.match(/#[0-9A-Fa-f]{6}/g) ?? [])
      expect(icon.toLowerCase(), color).not.toContain(color.toLowerCase());
    expect(icon).not.toMatch(/emerald|047857|064e3b/i);
  });

  it("يخزن غلاف الواجهة فقط ولا يعترض واجهات الطلبات البرمجية", () => {
    expect(serviceWorker).toContain('request.url.includes("/api/")');
    expect(serviceWorker).toContain('request.mode === "navigate"');
    expect(serviceWorker).toContain("CACHE_NAME");
    expect(serviceWorker).toContain('request.method !== "GET"');
  });

  it("لا يستبدل نسخة الغلاف المحفوظة بصفحة خطأ من الخادم", async () => {
    const sw = loadServiceWorker(
      async () => new Response("خطأ", { status: 500, headers: { "content-type": "text/html" } })
    );
    await sw.navigate("/admin");
    expect(sw.cached).toHaveLength(0);
  });

  it("يحفظ صفحة HTML ناجحة فقط كنسخة للعمل دون اتصال", async () => {
    const sw = loadServiceWorker(
      async () =>
        new Response("<!doctype html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })
    );
    await sw.navigate("/apply");
    expect(sw.cached).toEqual(["/"]);
  });

  it("لا يعترض مستندات المتقدمين ولا يحفظها في ذاكرة المتصفح (privacy-and-retention)", async () => {
    const sw = loadServiceWorker(
      async () =>
        new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } })
    );
    expect(sw.navigate("/files/support-applications/31/id.pdf")).toBeNull();
    expect(sw.cached).toHaveLength(0);
  });

  it("لا يحفظ ردًا غير HTML حتى لو كان تنقلًا ناجحًا", async () => {
    const sw = loadServiceWorker(
      async () =>
        new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } })
    );
    await sw.navigate("/some-download");
    expect(sw.cached).toHaveLength(0);
  });
});

/** يشغّل sw.js في بيئة محاكاة ويعيد دالة تنقل تُرجع null إن لم يعترض العامل الطلب. */
function loadServiceWorker(fetchImpl: (request: unknown) => Promise<Response>) {
  const listeners: Record<string, (event: any) => void> = {};
  const cached: string[] = [];
  const pending: Promise<unknown>[] = [];
  const cache = {
    put: (key: string) => {
      cached.push(key);
      return Promise.resolve();
    },
    addAll: () => Promise.resolve(),
  };
  const sandbox = {
    self: {
      location: { origin: "https://app.example" },
      addEventListener: (type: string, fn: (event: any) => void) => {
        listeners[type] = fn;
      },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
    },
    caches: {
      open: () => {
        const opened = Promise.resolve(cache);
        pending.push(opened);
        return opened;
      },
      keys: () => Promise.resolve([]),
      delete: () => Promise.resolve(true),
      match: () => Promise.resolve(undefined),
    },
    fetch: fetchImpl,
    URL,
  };
  new Function("self", "caches", "fetch", "URL", serviceWorker)(
    sandbox.self,
    sandbox.caches,
    sandbox.fetch,
    sandbox.URL
  );
  return {
    cached,
    navigate(path: string) {
      let responded: Promise<unknown> | null = null;
      listeners.fetch({
        request: { method: "GET", mode: "navigate", url: `https://app.example${path}` },
        respondWith: (value: Promise<unknown>) => {
          responded = value;
        },
      });
      if (!responded) return null;
      return (responded as Promise<unknown>)
        .then(() => Promise.all(pending))
        .then(() => new Promise(resolve => setTimeout(resolve, 0)));
    },
  };
}
