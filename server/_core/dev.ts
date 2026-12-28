/**
 * مدخل التطوير (`pnpm dev`). يضبط NODE_ENV قبل تحميل الخادم، لأن server/_core/env.ts يقرؤه عند التحميل،
 * فيعمل الأمر نفسه على Windows وmacOS وLinux دون صيغة `NODE_ENV=... cmd` الخاصة بالصدفات المتوافقة مع POSIX.
 */
process.env.NODE_ENV = "development";
void import("./index");
