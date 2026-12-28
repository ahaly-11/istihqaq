import type { HtmlTagDescriptor } from "vite";

// Analytics (Umami) - injected only when both env vars are defined, so an
// unconfigured build never requests "%VITE_ANALYTICS_ENDPOINT%/umami".
// Kept in its own module so tests can import it without loading the Vite plugins.
export function analyticsScriptTag(
  env: Record<string, string | undefined>
): HtmlTagDescriptor | null {
  const endpoint = env.VITE_ANALYTICS_ENDPOINT?.trim();
  const websiteId = env.VITE_ANALYTICS_WEBSITE_ID?.trim();
  if (!endpoint || !websiteId) return null;
  return {
    tag: "script",
    attrs: {
      defer: true,
      src: `${endpoint.replace(/\/+$/, "")}/umami`,
      "data-website-id": websiteId,
    },
    injectTo: "body",
  };
}
