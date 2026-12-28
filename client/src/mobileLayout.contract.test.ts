import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const home = readFileSync(new URL("./pages/Home.tsx", import.meta.url), "utf8");
const apply = readFileSync(new URL("./pages/Apply.tsx", import.meta.url), "utf8");
const admin = readFileSync(new URL("./pages/AdminDashboard.tsx", import.meta.url), "utf8");
/** المسافات المتتالية وفواصل الأسطر مسافة واحدة: يفحص العقد القاعدة لا طريقة تنسيقها. */
const oneLine = (source: string) => source.replace(/\s+/g, " ");
const css = oneLine(readFileSync(new URL("./index.css", import.meta.url), "utf8"));
const pageShell = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const viteConfig = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");

describe("عقد عدم القص والتمرير الأفقي على الجوال", () => {
  it("يحمي الصفحات الأساسية من امتداد أفقي ويستخدم شبكات متجاوبة بدل أعمدة ثابتة", () => {
    // clip يقص الأفقي كما يقص hidden، لكنه لا يجعل الغلاف حاوية تمرير فتعمل ترويسة المتقدم sticky. فالمطلوب منع الامتداد الأفقي بأي منهما، لا اسم hidden بعينه.
    expect(home).toMatch(/overflow-(x-)?(hidden|clip)/);
    expect(home).toContain("sm:grid-cols-2");
    expect(apply).toMatch(/max-w-[\w-]+/);
    expect(admin).toContain("max-w-7xl");
    expect(admin).toContain("sm:flex-row");
    expect(home).not.toMatch(/min-w-\[[4-9]\d{2}px\]/);
    expect(apply).not.toMatch(/min-w-\[[4-9]\d{2}px\]/);
    expect(admin).not.toMatch(/min-w-\[[4-9]\d{2}px\]/);
    expect(
      readFileSync(new URL("./components/DashboardLayout.tsx", import.meta.url), "utf8")
    ).toContain("min-w-0 flex-1 overflow-x-hidden");
  });

  it("قسما الأسرة والبنود: بطاقات لا جداول، بلا عرض أدنى ثابت يسبب تمريرًا أفقيًا، وأهداف لمس 44px صريحة", () => {
    for (const path of ["./components/HouseholdTab.tsx", "./components/ItemsTab.tsx"]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source, path).not.toMatch(/min-w-\[[3-9]\d{2}px\]/);
      expect(source, path).not.toMatch(/<table\b/);
      expect(source, path).toContain("min-h-11");
    }
  });

  it("يفرض حجم لمس ونص مناسبين على الجوال بدل تصغير العناصر حتى تختفي", () => {
    expect(css).toContain("button { min-height: 44px; }");
    expect(css).toContain("input, select, textarea { font-size: 16px; }");
    // وقاعدة خارج الطبقات تغلب text-sm وtext-xs على الحقول، فلا يكبّر iPhone الصفحة عند اللمس.
    const fieldRule = css.indexOf(
      ":is(input, select, textarea):is(.text-xs, .text-sm) { font-size: 16px; }"
    );
    expect(fieldRule).toBeGreaterThan(-1);
    const before = css.slice(0, fieldRule);
    // عمق الأقواس 1: داخل @media وحده، لا داخل @layer.
    expect((before.match(/{/g) ?? []).length - (before.match(/}/g) ?? []).length).toBe(1);
    expect(css).toContain("max-width: 100%");
    expect(css).toContain("html, body, #root");
  });

  it("يبني واجهات الإدارة من الصلاحيات لا من اسم الدور، وبأهداف لمس 44 بكسل صريحة", () => {
    const owned = [
      "./components/DashboardLayout.tsx",
      "./pages/AdminDashboard.tsx",
      "./pages/AuditCenter.tsx",
      "./pages/AdminAnalytics.tsx",
      "./components/AnalyticsOverview.tsx",
    ].map(path => readFileSync(new URL(path, import.meta.url), "utf8"));
    for (const source of owned) {
      expect(source).not.toMatch(/role\s*[!=]==\s*"(admin|case_worker)"/);
      expect(source).not.toMatch(/role\s*\)?\s*===?\s*"(admin|case_worker)"/);
    }
    const layout = owned[0];
    expect(oneLine(layout)).toContain(
      'SidebarTrigger aria-label="فتح القائمة" className="h-11 w-11'
    );
    expect(layout).toContain("min-h-11 transition-all");
    // قاعدة .flex{min-height:0} العامة تُسقط حد الأزرار في CSS، فتُفرض min-h-11 صراحة على أزرار الإجراءات.
    // «نشر الآن» في ActionBar الثابت، وزره بحد لمس 44px صريح (min-h-11).
    expect(oneLine(admin)).toMatch(/<ActionBar label="نشر الآن"/);
    const workflow = readFileSync(
      new URL("./components/workflow/index.tsx", import.meta.url),
      "utf8"
    );
    expect(workflow).toContain('const touch = "min-h-11 min-w-11";');
    expect(workflow).toMatch(/data-testid="action-bar"[\s\S]*className=\{`\$\{touch\}/);
    expect(owned[2]).toContain("min-h-11 w-full bg-brand-900");
  });

  it("يسمح بتكبير الشاشة بالأصابع ويمتد خلف الحواف الآمنة دون منع التكبير", () => {
    const viewport = pageShell.match(/<meta name="viewport" content="([^"]+)"/)?.[1] ?? "";
    expect(viewport).toContain("width=device-width");
    expect(viewport).toContain("viewport-fit=cover");
    expect(viewport).not.toMatch(/maximum-scale/);
    expect(viewport).not.toMatch(/user-scalable\s*=\s*(no|0)/);
  });

  it("لا يحمّل سكربت التحليلات دون إعداد صريح لمتغيراته", async () => {
    expect(pageShell).not.toContain("umami");
    expect(pageShell).not.toContain("%VITE_ANALYTICS_");
    expect(viteConfig).toContain("vitePluginAnalytics()");
    const { analyticsScriptTag } = await import("../../vite.analytics");
    expect(analyticsScriptTag({})).toBeNull();
    expect(analyticsScriptTag({ VITE_ANALYTICS_ENDPOINT: "https://stats.example" })).toBeNull();
    expect(analyticsScriptTag({ VITE_ANALYTICS_WEBSITE_ID: "site-1" })).toBeNull();
    expect(
      analyticsScriptTag({ VITE_ANALYTICS_ENDPOINT: "  ", VITE_ANALYTICS_WEBSITE_ID: "site-1" })
    ).toBeNull();
    expect(
      analyticsScriptTag({
        VITE_ANALYTICS_ENDPOINT: "https://stats.example/",
        VITE_ANALYTICS_WEBSITE_ID: "site-1",
      })
    ).toEqual({
      tag: "script",
      attrs: { defer: true, src: "https://stats.example/umami", "data-website-id": "site-1" },
      injectTo: "body",
    });
  });

  it("يوفر أدوات الحواف الآمنة والارتفاع الديناميكي مع بديل للمتصفحات القديمة", () => {
    expect(css).toContain("env(safe-area-inset-bottom, 0px)");
    expect(css).toContain("env(safe-area-inset-top, 0px)");
    expect(css).toMatch(
      /@utility sticky-bottom-safe \{[^}]*position: sticky;[^}]*bottom: 0;[^}]*safe-area-inset-bottom/
    );
    expect(css).toMatch(
      /@utility sticky-top-safe \{[^}]*position: sticky;[^}]*top: 0;[^}]*safe-area-inset-top/
    );
    // البديل 100vh يبقى خارج @supports حتى لا يدمجه المصغّر مع قيمة dvh فيسقط في المتصفحات القديمة.
    expect(css).toMatch(
      /@utility min-h-screen-safe \{\s*min-height: 100vh;\s*@supports \(min-height: 100dvh\) \{\s*min-height: 100dvh;\s*\}\s*\}/
    );
    expect(css).toMatch(
      /@utility h-screen-safe \{\s*height: 100vh;\s*@supports \(height: 100dvh\) \{\s*height: 100dvh;\s*\}\s*\}/
    );
  });
});
