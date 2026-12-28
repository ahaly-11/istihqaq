// مدخل التشغيل الإنتاجي خارج Docker (`pnpm start` بعد `pnpm build`). يضبط NODE_ENV قبل تحميل الخادم المبني،
// فيعمل الأمر نفسه على Windows وmacOS وLinux. صورة Docker لا تمر به: تضبط NODE_ENV في Dockerfile وتشغّل dist/index.js مباشرة.
import { existsSync } from "node:fs";

const entry = new URL("../dist/index.js", import.meta.url);
if (!existsSync(entry)) {
  console.error(
    "dist/index.js غير موجود. شغّل pnpm build أولًا. (dist/index.js is missing: run `pnpm build` first.)"
  );
  process.exit(1);
}
process.env.NODE_ENV = "production";
await import(entry.href);
