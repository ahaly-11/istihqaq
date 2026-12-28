import { type AuthConfig, authConfig, isDevelopmentOrTest } from "../_core/env";
import { organizationDisplayName } from "../_core/organization";
import { maskPhone } from "./phone";

/** رسالة عامة عند تعذر الإرسال؛ لا تكشف سبب الفشل ولا حالة الحساب. */
export const SMS_FAILURE_MESSAGE = "تعذر إرسال رمز التحقق الآن. حاول مرة أخرى بعد قليل.";
export const SMS_WEBHOOK_TIMEOUT_MS = 10_000;

export class SmsDeliveryError extends Error {}

export interface SmsSender {
  readonly name: "console" | "webhook";
  /** يرمي SmsDeliveryError عند أي فشل؛ المتصل يعامل الفشل كرفض (fail closed). */
  send(to: string, message: string): Promise<void>;
}

/** مزود التطوير: يكتب الرسالة في سجل الخادم. لا يعمل في الإنتاج حتى لو تجاوز أحد فحص الإقلاع. */
export function createConsoleSmsSender(
  options: { log?: (line: string) => void; env?: Record<string, string | undefined> } = {}
): SmsSender {
  const log = options.log ?? (line => console.info(line));
  const env = options.env ?? process.env;
  return {
    name: "console",
    async send(to, message) {
      if (!isDevelopmentOrTest(env))
        throw new SmsDeliveryError("console SMS provider is not allowed in production");
      log(`[SMS:console] to=${maskPhone(to)} | ${message}`);
    },
  };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** مزود عام عبر Webhook: POST بصيغة JSON { to, message, sender } مع Bearer اختياري ومهلة قصوى. */
export function createWebhookSmsSender(options: {
  url: string;
  token: string;
  sender: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): SmsSender {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? SMS_WEBHOOK_TIMEOUT_MS;
  return {
    name: "webhook",
    async send(to, message) {
      if (!options.url) throw new SmsDeliveryError("SMS webhook URL is not configured");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (options.token) headers.Authorization = `Bearer ${options.token}`;
        // redirect: "error" يمنع تسرب الرمز السري إلى مضيف آخر عبر إعادة التوجيه.
        const response = await fetchImpl(options.url, {
          method: "POST",
          headers,
          body: JSON.stringify({ to, message, sender: options.sender }),
          signal: controller.signal,
          redirect: "error",
        });
        await response.text().catch(() => "");
        if (!response.ok)
          throw new SmsDeliveryError(`SMS webhook responded with status ${response.status}`);
      } catch (error) {
        if (error instanceof SmsDeliveryError) throw error;
        throw new SmsDeliveryError(
          controller.signal.aborted
            ? `SMS webhook timed out after ${timeoutMs}ms`
            : "SMS webhook request failed"
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createSmsSender(
  config: AuthConfig = authConfig(),
  deps: {
    fetchImpl?: FetchLike;
    log?: (line: string) => void;
    env?: Record<string, string | undefined>;
  } = {}
): SmsSender {
  if (config.smsProvider === "webhook")
    return createWebhookSmsSender({
      url: config.smsWebhookUrl,
      token: config.smsWebhookToken,
      sender: config.smsSenderName || organizationDisplayName(),
      fetchImpl: deps.fetchImpl,
    });
  return createConsoleSmsSender({ log: deps.log, env: deps.env });
}

/** نص رسالة رمز التحقق، باسم المنصة من ملف الجهة. */
export function otpMessage(code: string, minutes: number): string {
  return `رمز الدخول إلى ${organizationDisplayName()}: ${code}\nصالح ${minutes} دقائق. لا تشاركه مع أحد.`;
}
