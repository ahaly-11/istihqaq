import { describe, expect, it } from "vitest";
import { staticCacheControl } from "./staticCache";

describe("سياسة التخزين المؤقت للملفات الثابتة", () => {
  it("يخزن الملفات ذات البصمة سنة كاملة", () => {
    expect(staticCacheControl("/srv/dist/public/assets/index-bb9tRiaE.js")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(staticCacheControl("C:\\app\\dist\\public\\assets\\index-BucGxHDd.css")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(staticCacheControl("/srv/dist/public/assets/react-pdf.browser-DC2t7KKv.js")).toBe(
      "public, max-age=31536000, immutable"
    );
  });

  it("يتحقق من الصفحة والعامل الخدمي والبيان مع كل زيارة حتى يصل التحديث فورًا", () => {
    expect(staticCacheControl("/srv/dist/public/index.html")).toBe("no-cache");
    expect(staticCacheControl("/srv/dist/public/sw.js")).toBe("no-cache");
    expect(staticCacheControl("/srv/dist/public/manifest.webmanifest")).toBe("no-cache");
    expect(staticCacheControl("/srv/dist/public/pwa-icon.svg")).toBe("no-cache");
  });
});
