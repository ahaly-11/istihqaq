import { describe, expect, it, vi } from "vitest";
import { authConfig } from "../_core/env";
import { organizationDisplayName } from "../_core/organization";
import {
  SmsDeliveryError,
  createConsoleSmsSender,
  createSmsSender,
  createWebhookSmsSender,
  otpMessage,
} from "./sms";

const webhook = (
  fetchImpl: (input: string, init: RequestInit) => Promise<Response>,
  timeoutMs?: number
) =>
  createWebhookSmsSender({
    url: "https://sms.example/send",
    token: "sms-token",
    sender: "منصة الدعم",
    fetchImpl,
    timeoutMs,
  });

describe("مزود الرسائل عبر Webhook", () => {
  it("يرسل JSON فيه الرقم والرسالة والمرسل مع Bearer ويمنع إعادة التوجيه", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await webhook(fetchImpl).send("+966512345678", "رمزك 123456");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sms.example/send");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      Authorization: "Bearer sms-token",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      to: "+966512345678",
      message: "رمزك 123456",
      sender: "منصة الدعم",
    });
  });

  it("يفشل مغلقًا عند استجابة غير 2xx", async () => {
    const sender = webhook(async () => new Response("quota exceeded", { status: 429 }));
    await expect(sender.send("+966512345678", "x")).rejects.toBeInstanceOf(SmsDeliveryError);
  });

  it("يفشل مغلقًا عند تجاوز المهلة ويلغي الطلب", async () => {
    let aborted = false;
    const fetchImpl = (_input: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    await expect(webhook(fetchImpl, 20).send("+966512345678", "x")).rejects.toThrow(/timed out/);
    expect(aborted).toBe(true);
  });

  it("يحول خطأ الشبكة إلى خطأ إرسال عام", async () => {
    await expect(
      webhook(async () => {
        throw new TypeError("ECONNREFUSED");
      }).send("+966512345678", "x")
    ).rejects.toBeInstanceOf(SmsDeliveryError);
  });

  it("لا يرسل ترويسة Authorization إذا لم يُضبط رمز", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    await createWebhookSmsSender({
      url: "https://sms.example/send",
      token: "",
      sender: "x",
      fetchImpl,
    }).send("+966512345678", "x");
    expect(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers
    ).not.toHaveProperty("Authorization");
  });
});

describe("مزود الرسائل للتطوير", () => {
  it("يكتب الرمز في السجل مع رقم مقنّع", async () => {
    const log = vi.fn();
    await createConsoleSmsSender({ log, env: { NODE_ENV: "development" } }).send(
      "+966512345678",
      otpMessage("123456", 5)
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining("123456"));
    expect(log.mock.calls[0][0]).toContain("+9665••••5678");
    expect(log.mock.calls[0][0]).not.toContain("+966512345678");
  });

  it("يرفض العمل في الإنتاج حتى لو تجاوز أحد فحص الإقلاع", async () => {
    const log = vi.fn();
    await expect(
      createConsoleSmsSender({ log, env: { NODE_ENV: "production" } }).send(
        "+966512345678",
        "123456"
      )
    ).rejects.toBeInstanceOf(SmsDeliveryError);
    expect(log).not.toHaveBeenCalled();
  });

  it("بلا NODE_ENV أو بقيمة غير معروفة يُعامل كالإنتاج: لا يُكتب رمز في السجل", async () => {
    for (const env of [{}, { NODE_ENV: "prod" }]) {
      const log = vi.fn();
      await expect(
        createConsoleSmsSender({ log, env }).send("+966512345678", "123456")
      ).rejects.toBeInstanceOf(SmsDeliveryError);
      expect(log).not.toHaveBeenCalled();
    }
  });

  it("اسم المرسل من الإعداد إن وُجد، وإلا فاسم المنصة من ملف الجهة", async () => {
    const senderOf = async (env: Record<string, string>) => {
      const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
      vi.stubGlobal("fetch", fetchImpl);
      try {
        await createSmsSender(
          authConfig({ SMS_PROVIDER: "webhook", SMS_WEBHOOK_URL: "https://sms.example", ...env })
        ).send("+966512345678", "رسالة");
      } finally {
        vi.unstubAllGlobals();
      }
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      return JSON.parse(String(init.body)).sender;
    };
    expect(await senderOf({ SMS_SENDER_NAME: "دعم الأسر" })).toBe("دعم الأسر");
    expect(await senderOf({})).toBe(organizationDisplayName());
  });

  it("يختار المزود من الإعداد", () => {
    expect(
      createSmsSender(
        authConfig({ SMS_PROVIDER: "webhook", SMS_WEBHOOK_URL: "https://sms.example" })
      ).name
    ).toBe("webhook");
    expect(createSmsSender(authConfig({})).name).toBe("console");
  });
});
