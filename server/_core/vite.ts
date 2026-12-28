import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { pathToFileURL } from "url";
import type { InlineConfig } from "vite";
import type { OrganizationProfile } from "@shared/organization";
import {
  buildOrganizationManifest,
  getEffectiveOrganizationProfile,
  injectOrganizationIntoHtml,
} from "./organization";
import { staticCacheControl } from "./staticCache";

/**
 * Vite وإعداده وإضافاته من اعتماديات التطوير، فلا تُحمَّل إلا هنا (في التطوير فقط) وباستيراد ديناميكي.
 * مسار الإعداد يُحسب وقت التشغيل عمدًا حتى لا يضمّه esbuild إلى dist/index.js فيرفع استيراداته إلى رأس الحزمة،
 * وبذلك يعمل `node dist/index.js` بعد `pnpm install --prod`.
 */
async function loadDevViteConfig(): Promise<InlineConfig> {
  const configPath = path.resolve(import.meta.dirname, "../..", "vite.config.ts");
  const configModule = (await import(pathToFileURL(configPath).href)) as { default: InlineConfig };
  return configModule.default;
}

/** هوية ثابتة (الاختبارات) أو مصدر غير متزامن يُقرأ عند كل طلب (الافتراضي: الملف + مصطلحات القاعدة)، فيظهر التحديث بلا إعادة تشغيل. */
export type OrganizationSource = OrganizationProfile | (() => Promise<OrganizationProfile>);
const resolveOrganization = (source: OrganizationSource): Promise<OrganizationProfile> =>
  typeof source === "function" ? source() : Promise.resolve(source);

/** بيان PWA بهوية الجهة: يُقرأ بيان الأساس من القرص (client/public أو dist/public) ويُركَّب عليه اسم الجهة وألوانها. */
function serveOrganizationManifest(app: Express, manifestPath: string, source: OrganizationSource) {
  app.get("/manifest.webmanifest", (_req, res, next) => {
    Promise.all([fs.promises.readFile(manifestPath, "utf-8"), resolveOrganization(source)])
      .then(([raw, profile]) => {
        const manifest = buildOrganizationManifest(
          JSON.parse(raw) as Record<string, unknown>,
          profile
        );
        res
          .status(200)
          .set({
            "Content-Type": "application/manifest+json; charset=utf-8",
            "Cache-Control": "no-cache",
          })
          .end(JSON.stringify(manifest));
      })
      .catch(next);
  });
}

/**
 * أسماء المضيف التي يقبلها خادم التطوير غير localhost وعناوين IP (يقبلهما Vite أصلًا). فحص الاسم يمنع موقعًا خبيثًا من قراءة خادمك
 * المحلي بحيلة DNS rebinding. GitHub Codespaces يُضاف وحده، وغيره عبر DEV_ALLOWED_HOSTS (أسماء مفصولة بفواصل، والنقطة أولًا تشمل الفرعية).
 */
export function devAllowedHosts(env: Record<string, string | undefined> = process.env): string[] {
  const listed = (env.DEV_ALLOWED_HOSTS ?? "").split(",").map(host => host.trim());
  return [...(env.CODESPACES === "true" ? [".app.github.dev"] : []), ...listed].filter(Boolean);
}

export async function setupVite(
  app: Express,
  server: Server,
  profile: OrganizationSource = getEffectiveOrganizationProfile
) {
  const { createServer: createViteServer } = await import("vite");
  const viteConfig = await loadDevViteConfig();
  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: devAllowedHosts(),
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  serveOrganizationManifest(
    app,
    path.resolve(import.meta.dirname, "../..", "client", "public", "manifest.webmanifest"),
    profile
  );
  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(import.meta.dirname, "../..", "client", "index.html");

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(`src="/src/main.tsx"`, `src="/src/main.tsx?v=${nanoid()}"`);
      const page = injectOrganizationIntoHtml(
        await vite.transformIndexHtml(url, template),
        await resolveOrganization(profile)
      );
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(
  app: Express,
  distPath: string = process.env.NODE_ENV === "development"
    ? path.resolve(import.meta.dirname, "../..", "dist", "public")
    : path.resolve(import.meta.dirname, "public"),
  profile: OrganizationSource = getEffectiveOrganizationProfile
) {
  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  serveOrganizationManifest(app, path.resolve(distPath, "manifest.webmanifest"), profile);
  // الصفحة بهويتها المحقونة تُخدم لكل ما ليس ملفًا ثابتًا، ولـ /index.html الصريح أيضًا (وإلا خرج خامًا وخزّنه العامل الخدمي)
  const sendPage: express.RequestHandler = (_req, res, next) => {
    Promise.all([
      fs.promises.readFile(path.resolve(distPath, "index.html"), "utf-8"),
      resolveOrganization(profile),
    ])
      .then(([html, organization]) => {
        res
          .status(200)
          .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" })
          .end(injectOrganizationIntoHtml(html, organization));
      })
      .catch(next);
  };
  app.get("/index.html", sendPage);
  // index:false حتى لا تخدم express.static الصفحة الرئيسية خامة قبل حقن هوية الجهة
  app.use(
    express.static(distPath, {
      index: false,
      setHeaders: (res, filePath) => res.setHeader("Cache-Control", staticCacheControl(filePath)),
    })
  );
  app.use("*", sendPage);
}
