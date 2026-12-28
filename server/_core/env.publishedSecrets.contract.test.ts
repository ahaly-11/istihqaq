import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PUBLISHED_SECRETS, validateStartupEnv } from "./env";

const root = path.resolve(import.meta.dirname, "../..");
const production = {
  NODE_ENV: "production",
  DATABASE_URL: "mysql://db",
  JWT_SECRET: "s".repeat(40),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  SMS_PROVIDER: "webhook",
  SMS_WEBHOOK_URL: "https://sms.example/send",
};

/** ملفات الإعداد المنشورة: جذر المستودع، والحاوية التطويرية، والسكربتات، والفحص الآلي. وملفات .env المحلية غير المنشورة لا تُقرأ. */
const configFiles = [".", ".devcontainer", ".github/workflows", "scripts"].flatMap(folder =>
  readdirSync(path.join(root, folder))
    .filter(name => /\.(ya?ml|sh|ps1|json)$|^\.env.*\.example$/.test(name))
    .map(name => path.join(root, folder, name))
);

/** كل قيمة صريحة لمتغير سري فيها (لا المراجع ${...} ولا الفارغة). */
function publishedValues(name: string): string[] {
  const pattern = new RegExp(`^\\s*(?:-\\s*)?(?:export\\s+)?${name}\\s*[:=][ \\t]*(\\S+)`, "gm");
  return configFiles.flatMap(file =>
    Array.from(readFileSync(file, "utf8").matchAll(pattern), match =>
      match[1].replace(/^["']|["']$/g, "")
    ).filter(value => !value.includes("$"))
  );
}

describe("الأسرار المنشورة في المستودع لا تشغّل خادمًا حقيقيًا", () => {
  it.each(Object.keys(PUBLISHED_SECRETS) as Array<keyof typeof PUBLISHED_SECRETS>)(
    "كل قيمة %s مكتوبة في ملفات الإعداد موجودة في قائمة الرفض",
    name => {
      const values = publishedValues(name);
      expect(values.length).toBeGreaterThan(0);
      expect(values.filter(value => !PUBLISHED_SECRETS[name].includes(value))).toEqual([]);
    }
  );

  it("يرفض الإنتاج كل قيمة منشورة، ويقبل قيمة خاصة، ولا يمنع التطوير", () => {
    expect(validateStartupEnv(production, vi.fn())).toEqual([]);
    for (const [name, values] of Object.entries(PUBLISHED_SECRETS))
      for (const value of values) {
        expect(() => validateStartupEnv({ ...production, [name]: value }, vi.fn())).toThrow(
          `${name} is a value published in the repository`
        );
        expect(
          validateStartupEnv({ ...production, NODE_ENV: "development", [name]: value }, vi.fn())
        ).toEqual([]);
      }
  });

  it("بيئة التجربة المحلية وحدها تقبلها: LOCAL_TRIAL=true والرسائل تبقى على الجهاز نفسه", () => {
    const trial = {
      ...production,
      JWT_SECRET: PUBLISHED_SECRETS.JWT_SECRET[1],
      DATA_ENCRYPTION_KEY: PUBLISHED_SECRETS.DATA_ENCRYPTION_KEY[0],
      SMS_WEBHOOK_URL: "http://127.0.0.1:4999/sms",
      LOCAL_TRIAL: "true",
    };
    expect(validateStartupEnv(trial, vi.fn())).toEqual([]);
    expect(() => validateStartupEnv({ ...trial, LOCAL_TRIAL: undefined }, vi.fn())).toThrow(
      /published in the repository/
    );
    expect(() =>
      validateStartupEnv({ ...trial, SMS_WEBHOOK_URL: "https://sms.example/send" }, vi.fn())
    ).toThrow(/LOCAL_TRIAL is only for the local trial stack/);
  });
});
