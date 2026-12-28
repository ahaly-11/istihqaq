/**
 * أول اتصال لمستخدم قاعدة بيانات جديد، بعنوان DATABASE_URL كما تنشره ملفات التشغيل.
 * MySQL 8 يحفظ توثيق المستخدم بعد أول دخول ناجح، فالخادم الذي سبق الاتصال به يخفي عنوانًا لا يصلح للتشغيل الأول؛
 * لذلك ينشئ كل اختبار هنا مستخدمًا لم يتصل من قبل.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { expect, it } from "vitest";
import { describeWithMysql, getTestMysql } from "../test/db";

const root = path.resolve(import.meta.dirname, "../..");
const FILES = [
  "docker-compose.local.yml",
  "docker-compose.prod.yml",
  ".devcontainer/compose.yml",
  ".env.example",
];
/** ما بعد «?» في السطر غير المعلّق الذي يضبط DATABASE_URL. */
function publishedQuery(file: string): string {
  const line = readFileSync(path.join(root, file), "utf8")
    .split(/\r?\n/)
    .find(item => /^\s*DATABASE_URL\s*[:=]\s*mysql:/.test(item));
  if (!line) throw new Error(`لا DATABASE_URL في ${file}`);
  return /\/[^/?]*(\?\S*)?$/.exec(line.replace(/\$\{[^}]*\}/g, "x"))?.[1] ?? "";
}

describeWithMysql("أول اتصال بقاعدة جديدة", () => {
  it.each(FILES)("العنوان المنشور في %s يتصل من أول مرة", async file => {
    const probe = await getTestMysql();
    const admin = await mysql.createConnection({ uri: probe.url });
    const user = `istihqaq_t_${randomBytes(6).toString("hex")}`;
    const password = randomBytes(12).toString("hex");
    try {
      await admin.query("CREATE USER ?@'%' IDENTIFIED WITH caching_sha2_password BY ?", [
        user,
        password,
      ]);
      const url = new URL(probe.url);
      url.username = user;
      url.password = password;
      url.search = publishedQuery(file);
      const connection = await mysql.createConnection(url.toString());
      try {
        const [rows] = await connection.query<mysql.RowDataPacket[]>("SELECT 1 AS ok");
        expect(rows[0]?.ok).toBe(1);
      } finally {
        await connection.end();
      }
    } finally {
      await admin.query("DROP USER IF EXISTS ?@'%'", [user]);
      await admin.end();
    }
  });
});
