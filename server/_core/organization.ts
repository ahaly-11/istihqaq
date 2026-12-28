import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import {
  mergeOrganizationTerms,
  organizationCssVariables,
  organizationProfileSchema,
  organizationTermsSchema,
  publicOrganizationProfile,
  withoutRetiredTerms,
  type OrganizationProfile,
  type OrganizationTerms,
} from "@shared/organization";
import { organizationSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { safeErrorText } from "./safeError";

type EnvSource = Record<string, string | undefined>;

/**
 * ملف هوية الجهة. المنصة عامة والهوية بيانات:
 * ORGANIZATION_PROFILE_PATH إن ضُبط، وإلا أول config/organization.json يوجد في: ../../config (التطوير: server/_core)،
 * ثم ../config (الصورة: dist/index.js بجوار /app/config)، ثم ./config من مجلد التشغيل. فاسد أو غائب = فشل الإقلاع بسبب واضح.
 */
export function resolveOrganizationProfilePath(
  env: EnvSource = process.env,
  baseDir: string = import.meta.dirname,
  cwd: string = process.cwd()
): string {
  const explicit = env.ORGANIZATION_PROFILE_PATH?.trim();
  if (explicit) return path.resolve(cwd, explicit);
  const candidates = [
    path.resolve(baseDir, "../..", "config", "organization.json"),
    path.resolve(baseDir, "..", "config", "organization.json"),
    path.resolve(cwd, "config", "organization.json"),
  ];
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (!found)
    throw new Error(
      `Organization profile not found (looked for config/organization.json in: ${candidates.join(", ")}). Set ORGANIZATION_PROFILE_PATH.`
    );
  return found;
}

export function loadOrganizationProfile(
  env: EnvSource = process.env,
  baseDir: string = import.meta.dirname,
  cwd: string = process.cwd()
): OrganizationProfile {
  const file = resolveOrganizationProfilePath(env, baseDir, cwd);
  const where = env.ORGANIZATION_PROFILE_PATH?.trim() ? `ORGANIZATION_PROFILE_PATH=${file}` : file;
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`Cannot read organization profile (${where}): ${(error as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Organization profile is not valid JSON (${where})`);
  }
  // ملف هوية يحمل المفتاح الملغى «تسمية التصويت» لا يُفشل الإقلاع بسبب مفتاحها؛ يُحذف المفتاح الملغى عند القراءة فقط.
  if (data && typeof data === "object" && "terms" in data)
    data = {
      ...(data as Record<string, unknown>),
      terms: withoutRetiredTerms((data as { terms: unknown }).terms),
    };
  const result = organizationProfileSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map(issue => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Organization profile is invalid (${where}): ${issues}`);
  }
  return result.data;
}

let cached: OrganizationProfile | null = null;
/** الملف يُقرأ مرة واحدة لكل عملية (يتغير بإعادة التشغيل لا أثناءه). يستدعيه الإقلاع أولًا فيفشل مبكرًا. */
export function getOrganizationProfile(): OrganizationProfile {
  cached ??= loadOrganizationProfile();
  return cached;
}
export function resetOrganizationProfileCacheForTests(): void {
  cached = null;
}

/** الاسم الذي يراه المستخدم خارج الموقع (الرسائل النصية وتطبيق المصادقة): اسم المنصة إن وُضع، وإلا الاسم المختصر للجهة. */
export function organizationDisplayName(): string {
  const profile = getOrganizationProfile();
  return profile.platformNameAr ?? profile.shortNameAr;
}

/**
 * طبقة مصطلحات المؤسسة: صف organization_settings (id=1) فوق ملف الهوية. تُقرأ بشكل غير متزامن وتُخزَّن مؤقتًا لثوانٍ قليلة
 * وتُبطَل فور التحديث في هذه العملية (organization.updateTerms)، فيظهر التغيير في organization.profile وفي الصفحة المحقونة بلا إعادة تشغيل.
 * صف فاسد أو قاعدة غير متاحة = لا طبقة (تبقى مصطلحات الملف) ولا يتعطل شيء.
 */
const TERMS_CACHE_MS = 15_000;
let termsCache: { terms: OrganizationTerms | undefined; at: number } | null = null;
export function invalidateOrganizationTermsCache(): void {
  termsCache = null;
}
async function loadTermsOverlay(): Promise<OrganizationTerms | undefined> {
  if (termsCache && Date.now() - termsCache.at < TERMS_CACHE_MS) return termsCache.terms;
  try {
    const db = await getDb();
    if (!db) return undefined;
    const row = (
      await db
        .select({ terms: organizationSettings.terms })
        .from(organizationSettings)
        .where(eq(organizationSettings.id, 1))
        .limit(1)
    )[0];
    // صف حُفظ قبل إلغاء «تسمية التصويت» يبقى صالحًا لبقية المصطلحات (يُتجاهل voteAr ولا يُكتب).
    const parsed = row ? organizationTermsSchema.safeParse(withoutRetiredTerms(row.terms)) : null;
    if (parsed && !parsed.success)
      console.warn("[Organization] organization_settings.terms invalid; ignored");
    const terms = parsed?.success ? parsed.data : undefined;
    termsCache = { terms, at: Date.now() };
    return terms;
  } catch (error) {
    console.warn("[Organization] terms overlay unavailable:", safeErrorText(error));
    return undefined;
  }
}
/** الهوية الفعلية: ملف الجهة + مصطلحات القاعدة (القاعدة تغلب لكل مفتاح). تستعملها organization.profile وحقن الصفحة. */
export async function getEffectiveOrganizationProfile(): Promise<OrganizationProfile> {
  const base = getOrganizationProfile();
  const terms = mergeOrganizationTerms(base.terms, await loadTermsOverlay());
  const { terms: _fileTerms, ...rest } = base;
  return terms ? { ...rest, terms } : rest;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
/** JSON داخل <script>: كل < تصبح u003c بصيغة JSON (فلا </script> ولا <!--)، وJSON.parse يعيدها < كما كانت. */
const BACKSLASH = String.fromCharCode(92);
const jsonForScript = (value: unknown) =>
  JSON.stringify(value).split("<").join(`${BACKSLASH}u003c`);
const COLOR = /^#[0-9A-Fa-f]{6}$/;

/**
 * يحقن الهوية في index.html قبل إرساله: العنوان، وtheme-color، واسم تطبيق الآيفون، وكتلة <style> بمتغيرات --org-* (فلا وميض بألوان
 * خاطئة قبل وصول الواجهة)، والملف العام كـJSON تقرؤه useOrganization. الألوان تُفحص هنا مرة ثانية لأنها تُكتب في CSS.
 */
export function injectOrganizationIntoHtml(html: string, profile: OrganizationProfile): string {
  for (const [name, value] of Object.entries(profile.colors))
    if (!COLOR.test(value)) throw new Error(`Invalid organization color ${name}: ${value}`);
  // اسم المنصة (إن ضُبط) ثم اسم الجهة: «<اسم المنصة> | <اسم الجهة>».
  const title = `<title>${escapeHtml(profile.platformNameAr ? `${profile.platformNameAr} | ${profile.nameAr}` : profile.nameAr)}</title>`;
  let out = /<title>[\s\S]*?<\/title>/i.test(html)
    ? html.replace(/<title>[\s\S]*?<\/title>/i, () => title)
    : html.replace(/<\/head>/i, () => `${title}</head>`);
  const meta = (name: string, content: string) =>
    `<meta name="${name}" content="${escapeHtml(content)}" />`;
  const replaceMeta = (name: string, content: string) => {
    const pattern = new RegExp(String.raw`<meta\s+name="${name}"\s+content="[^"]*"\s*/?>`, "i");
    out = pattern.test(out)
      ? out.replace(pattern, () => meta(name, content))
      : out.replace(/<\/head>/i, () => `${meta(name, content)}</head>`);
  };
  replaceMeta("theme-color", profile.colors.primary);
  replaceMeta("apple-mobile-web-app-title", profile.platformNameAr ?? profile.shortNameAr);
  // أيقونة الصفحة من الشعار المربع للجهة (القيمة مفحوصة بمخطط الملف: مسار آمن أو https)
  const iconType = /[.]png$/i.test(profile.logos.square)
    ? "image/png"
    : /[.]svg$/i.test(profile.logos.square)
      ? "image/svg+xml"
      : "image/jpeg";
  const icon = `<link rel="icon" href="${escapeHtml(profile.logos.square)}" type="${iconType}" />`;
  const iconPattern = /<link\s+rel="icon"[^>]*>/i;
  out = iconPattern.test(out)
    ? out.replace(iconPattern, () => icon)
    : out.replace(/<\/head>/i, () => `${icon}</head>`);
  // أيقونة الشاشة الرئيسية في iOS من الشعار نفسه، وإلا وضع iOS لقطة من الصفحة. iOS لا يقبل SVG هنا، فيُترك لاحتياطه حينها.
  if (iconType !== "image/svg+xml")
    out = out.replace(
      /<\/head>/i,
      () => `<link rel="apple-touch-icon" href="${escapeHtml(profile.logos.square)}" /></head>`
    );
  // html:root (خصوصية أعلى من :root في index.css) فتغلب متغيرات الجهة افتراضات الملف أيًّا كان ترتيب الإدراج، ومنه Vite في التطوير
  const theme = `<style id="org-theme">html:root{${organizationCssVariables(profile.colors)}}</style>`;
  const data = `<script id="org-profile" type="application/json">${jsonForScript(publicOrganizationProfile(profile))}</script>`;
  return out.replace(/<\/head>/i, () => `${theme}${data}</head>`);
}

/** بيان PWA: اسم الجهة وألوانها فوق بيان الأساس في client/public/manifest.webmanifest. */
export function buildOrganizationManifest(
  base: Record<string, unknown>,
  profile: OrganizationProfile
): Record<string, unknown> {
  const icons = Array.isArray(base.icons) ? base.icons : [];
  const squareType = /\.svg$/i.test(profile.logos.square)
    ? "image/svg+xml"
    : /\.png$/i.test(profile.logos.square)
      ? "image/png"
      : "image/jpeg";
  return {
    ...base,
    name: profile.platformNameAr ? `${profile.platformNameAr} — ${profile.nameAr}` : profile.nameAr,
    short_name: profile.platformNameAr ?? profile.shortNameAr,
    theme_color: profile.colors.primary,
    background_color: profile.colors.surface,
    icons: [{ src: profile.logos.square, type: squareType, purpose: "any" }, ...icons],
  };
}
