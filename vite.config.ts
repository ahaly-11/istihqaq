import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, loadEnv, type HtmlTagDescriptor, type Plugin } from "vite";
import { analyticsScriptTag } from "./vite.analytics";

const PROJECT_ROOT = import.meta.dirname;

// =============================================================================
// Analytics (Umami) - injected only when both env vars are defined, so an
// unconfigured build never requests "%VITE_ANALYTICS_ENDPOINT%/umami".
// =============================================================================

function vitePluginAnalytics(): Plugin {
  let tag: HtmlTagDescriptor | null = null;
  return {
    name: "conditional-analytics",
    config(userConfig, { mode }) {
      tag = analyticsScriptTag(
        loadEnv(mode, userConfig.envDir ? String(userConfig.envDir) : PROJECT_ROOT, "VITE_")
      );
    },
    transformIndexHtml(html) {
      return tag ? { html, tags: [tag] } : html;
    },
  };
}

// Preload the Arabic body (400) and heading (700) faces so text does not flash from the system font on slow
// mobile networks. Their hashed names are known only after bundling, so the tags go into the built index.html.
export const PRELOADED_FONT =
  /^assets\/ibm-plex-sans-arabic-arabic-(400|700)-normal-[\w-]+\.woff2$/;
function preloadArabicFonts(): Plugin {
  return {
    name: "preload-arabic-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (_html, ctx): HtmlTagDescriptor[] =>
        Object.keys(ctx.bundle ?? {})
          .filter(file => PRELOADED_FONT.test(file))
          .sort()
          .map(file => ({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "font",
              type: "font/woff2",
              href: `/${file}`,
              crossorigin: true,
            },
            injectTo: "head",
          })),
    },
  };
}

const plugins = [react(), tailwindcss(), vitePluginAnalytics(), preloadArabicFonts()];

export default defineConfig({
  plugins,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
    },
  },
  envDir: path.resolve(import.meta.dirname),
  root: path.resolve(import.meta.dirname, "client"),
  publicDir: path.resolve(import.meta.dirname, "client", "public"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    host: true,
    allowedHosts: ["localhost", "127.0.0.1"],
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
