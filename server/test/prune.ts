/**
 * تنظيف خادم الاختبار يدويًا (pnpm test:db:prune): يحذف قواعد الاختبار اليتيمة والقوالب غير المستعملة بالقواعد نفسها في templates.ts.
 * --force يحذف كل قاعدة istihqaq_t_ وكل قالب غير محجوز الآن عدا قالب البصمة الحالية (لا تشغّله أثناء تشغيل جناح في نسخة عمل أخرى).
 */
import mysql from "mysql2/promise";
import { DEFAULT_TEST_MYSQL_URL, dropStaleDatabases } from "./templates";

async function main() {
  const url = new URL(process.env.TEST_MYSQL_URL?.trim() || DEFAULT_TEST_MYSQL_URL);
  url.pathname = "/";
  const admin = await mysql.createConnection({
    uri: url.toString().replace(/\/$/, ""),
    allowPublicKeyRetrieval: true,
  });
  try {
    const dropped = await dropStaleDatabases(admin, { force: process.argv.includes("--force") });
    console.log(
      dropped.length
        ? `حُذفت ${dropped.length} قاعدة: ${dropped.join("، ")}`
        : "لا قواعد اختبار أو قوالب تستحق الحذف."
    );
  } finally {
    await admin.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
