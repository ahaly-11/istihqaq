/**
 * سياسة التخزين المؤقت للملفات الثابتة: الملفات ذات البصمة (التي يتغير اسمها مع كل بناء)
 * تُخزن سنة كاملة على الجوال فلا تُنزّل مرة أخرى، وما عداها يُتحقق منه مع كل زيارة
 * حتى يصل التحديث الجديد فورًا (index.html وsw.js وmanifest).
 */
const FINGERPRINTED_ASSET =
  /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|ttf|otf|png|jpe?g|webp|avif|svg)$/;

export function staticCacheControl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return FINGERPRINTED_ASSET.test(normalized) ? "public, max-age=31536000, immutable" : "no-cache";
}
