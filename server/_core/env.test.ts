import { describe, expect, it, vi } from "vitest";
import {
  authConfig,
  decodeDataEncryptionKey,
  isDemoLoginEnabled,
  storageConfig,
  validateStartupEnv,
} from "./env";

const strongSecret = "s".repeat(32);
const encryptionKey = Buffer.alloc(32, 7).toString("base64");
const productionBase = {
  NODE_ENV: "production",
  JWT_SECRET: strongSecret,
  DATABASE_URL: "mysql://db",
  DATA_ENCRYPTION_KEY: encryptionKey,
  SMS_PROVIDER: "webhook",
  SMS_WEBHOOK_URL: "https://sms.example/send",
};

describe("التحقق من متغيرات البيئة عند الإقلاع", () => {
  it("يفشل فورًا في الإنتاج عند غياب JWT_SECRET", () => {
    expect(() =>
      validateStartupEnv({ NODE_ENV: "production", DATABASE_URL: "mysql://db" }, vi.fn())
    ).toThrow(/JWT_SECRET is missing/);
  });

  it("يفشل في الإنتاج عند سر أقصر من 32 حرفًا", () => {
    expect(() =>
      validateStartupEnv(
        { NODE_ENV: "production", JWT_SECRET: "short", DATABASE_URL: "mysql://db" },
        vi.fn()
      )
    ).toThrow(/at least 32/);
  });

  it("يفشل في الإنتاج عند غياب DATABASE_URL", () => {
    expect(() =>
      validateStartupEnv({ NODE_ENV: "production", JWT_SECRET: strongSecret }, vi.fn())
    ).toThrow(/DATABASE_URL is missing/);
  });

  it("يمر في الإنتاج عند اكتمال الإعداد دون تحذير", () => {
    const warn = vi.fn();
    expect(validateStartupEnv(productionBase, warn)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("يكتفي بالتحذير في التطوير ولا يرمي", () => {
    const warn = vi.fn();
    expect(validateStartupEnv({ NODE_ENV: "development" }, warn)).toEqual([
      "JWT_SECRET is missing",
      "DATABASE_URL is missing",
      "DATA_ENCRYPTION_KEY is missing (32 random bytes, base64)",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("غياب NODE_ENV أو قيمة غير معروفة يُعامل كالإنتاج، فلا يُقلع خادم حقيقي بإعداد ناقص", () => {
    for (const NODE_ENV of [undefined, "", "prod", "staging"]) {
      expect(() => validateStartupEnv({ NODE_ENV }, vi.fn())).toThrow(/JWT_SECRET is missing/);
      expect(() =>
        validateStartupEnv({ ...productionBase, NODE_ENV, SMS_PROVIDER: "console" }, vi.fn())
      ).toThrow(/SMS_PROVIDER must not be "console"/);
      expect(validateStartupEnv({ ...productionBase, NODE_ENV }, vi.fn())).toEqual([]);
    }
  });
});

describe("تفعيل الدخول التجريبي", () => {
  it("معطل عند غياب العلم ومعطل في الإنتاج حتى مع العلم ومفعل في التطوير مع العلم فقط", () => {
    expect(isDemoLoginEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(isDemoLoginEnabled({ NODE_ENV: "development", ENABLE_DEMO_LOGIN: "1" })).toBe(false);
    expect(isDemoLoginEnabled({ NODE_ENV: "production", ENABLE_DEMO_LOGIN: "true" })).toBe(false);
    expect(isDemoLoginEnabled({ NODE_ENV: "development", ENABLE_DEMO_LOGIN: "true" })).toBe(true);
  });
});

describe("إعدادات الاستضافة المستقلة (hosting-model وsign-in-method)", () => {
  it("يمنع مزود الرسائل التجريبي في الإنتاج لأن الرمز يُكتب في السجل فقط", () => {
    expect(() =>
      validateStartupEnv({ ...productionBase, SMS_PROVIDER: "console" }, vi.fn())
    ).toThrow(/SMS_PROVIDER must not be "console"/);
    expect(() =>
      validateStartupEnv({ ...productionBase, SMS_PROVIDER: undefined }, vi.fn())
    ).toThrow(/SMS_PROVIDER must not be "console"/);
  });

  it("يشترط https لعنوان مزود الرسائل إلا على الجهاز المحلي", () => {
    expect(() =>
      validateStartupEnv({ ...productionBase, SMS_WEBHOOK_URL: "http://sms.example/send" }, vi.fn())
    ).toThrow(/must use https/);
    expect(
      validateStartupEnv(
        { ...productionBase, SMS_WEBHOOK_URL: "http://127.0.0.1:4777/sms" },
        vi.fn()
      )
    ).toEqual([]);
    expect(() =>
      validateStartupEnv({ ...productionBase, SMS_WEBHOOK_URL: undefined }, vi.fn())
    ).toThrow(/SMS_WEBHOOK_URL is missing/);
  });

  it("يشترط مفتاح تشفير بطول 32 بايت بالضبط", () => {
    expect(() =>
      validateStartupEnv({ ...productionBase, DATA_ENCRYPTION_KEY: undefined }, vi.fn())
    ).toThrow(/DATA_ENCRYPTION_KEY is missing/);
    expect(() =>
      validateStartupEnv(
        { ...productionBase, DATA_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") },
        vi.fn()
      )
    ).toThrow(/exactly 32 bytes/);
    expect(decodeDataEncryptionKey(encryptionKey)?.length).toBe(32);
    expect(decodeDataEncryptionKey("not base64!!")).toBeNull();
  });

  it("يشترط بيانات S3 كاملة عند اختيار محرك s3 ويرفض محركًا غير معروف", () => {
    expect(() => validateStartupEnv({ ...productionBase, STORAGE_DRIVER: "s3" }, vi.fn())).toThrow(
      /S3_ENDPOINT is missing/
    );
    expect(
      validateStartupEnv(
        {
          ...productionBase,
          STORAGE_DRIVER: "s3",
          S3_ENDPOINT: "http://minio:9000",
          S3_BUCKET: "docs",
          S3_ACCESS_KEY_ID: "k",
          S3_SECRET_ACCESS_KEY: "s",
        },
        vi.fn()
      )
    ).toEqual([]);
    expect(() => validateStartupEnv({ ...productionBase, STORAGE_DRIVER: "ftp" }, vi.fn())).toThrow(
      /STORAGE_DRIVER must be/
    );
  });

  it("يعطي قيمًا افتراضية آمنة في التطوير", () => {
    expect(storageConfig({})).toMatchObject({
      driver: "local",
      localDir: "./data/uploads",
      s3: { region: "us-east-1", forcePathStyle: true },
    });
    expect(authConfig({})).toMatchObject({
      smsProvider: "console",
      applicantSessionDays: 30,
      staffSessionHours: 12,
    });
    expect(authConfig({ APPLICANT_SESSION_DAYS: "7", STAFF_SESSION_HOURS: "-1" })).toMatchObject({
      applicantSessionDays: 7,
      staffSessionHours: 12,
    });
  });
});
