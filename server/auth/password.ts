import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";
import { randomToken } from "./crypto";

export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt يتجاهل ما بعد 72 بايتًا، فنرفض الأطول بدل قبول كلمة مرور لا يُتحقق إلا من جزئها. */
export const PASSWORD_MAX_BYTES = 72;
export const BCRYPT_COST = 12;
/**
 * القفل: 5 محاولات خاطئة (كلمة مرور أو رمز TOTP) تقفل الحساب 15 دقيقة، وتُحجز كل محاولة ذريًا قبل فحصها.
 * قرار مقبول عن قصد (الأمان مقدم على التوفر): من يعرف بريد موظف يستطيع قفل حسابه مؤقتًا بمحاولات خاطئة.
 * الجلسات القائمة لا تتأثر، والحد من ذلك يكون بحد الطلبات لكل عنوان IP وبإخفاء بريد الموظفين.
 */
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

/** أقصى عدد عمليات bcrypt متزامنة، وأقصى انتظار وطول طابور قبل الرفض برسالة عامة. */
export const BCRYPT_MAX_CONCURRENCY = 2;
export const BCRYPT_QUEUE_TIMEOUT_MS = 5_000;
export const BCRYPT_MAX_QUEUE = 32;

/** الخادم مشغول بعمليات تجزئة كثيرة؛ تُعرض للمستخدم رسالة عامة ولا تُحتسب محاولة خاطئة. */
export class PasswordHashingBusyError extends Error {}

/** محدد تزامن بسيط (semaphore) بطابور محدود ومهلة انتظار. */
export function createConcurrencyLimiter(options: {
  max: number;
  timeoutMs: number;
  maxQueue: number;
}) {
  let active = 0;
  const queue: Array<{ start: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.start();
    }
  };
  return {
    get active() {
      return active;
    },
    get queued() {
      return queue.length;
    },
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active >= options.max) {
        if (queue.length >= options.maxQueue)
          throw new PasswordHashingBusyError("Password hashing queue is full");
        await new Promise<void>((resolve, reject) => {
          const entry = {
            start: () => {
              active += 1;
              resolve();
            },
            timer: setTimeout(() => {
              const index = queue.indexOf(entry);
              if (index >= 0) queue.splice(index, 1);
              reject(new PasswordHashingBusyError("Timed out waiting for a password hashing slot"));
            }, options.timeoutMs),
          };
          queue.push(entry);
        });
      } else {
        active += 1;
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

const bcryptSlots = createConcurrencyLimiter({
  max: BCRYPT_MAX_CONCURRENCY,
  timeoutMs: BCRYPT_QUEUE_TIMEOUT_MS,
  maxQueue: BCRYPT_MAX_QUEUE,
});

/** يعيد سبب الرفض بالعربية، أو null إذا وافقت كلمة المرور السياسة. */
export function passwordPolicyProblem(password: string): string | null {
  if (typeof password !== "string" || Array.from(password).length < PASSWORD_MIN_LENGTH)
    return `كلمة المرور يجب ألا تقل عن ${PASSWORD_MIN_LENGTH} حرفًا.`;
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES)
    return "كلمة المرور أطول من المسموح. اختر كلمة مرور لا تتجاوز 72 حرفًا لاتينيًا (أو 36 حرفًا عربيًا).";
  if (password.trim().length !== password.length) return "لا تبدأ كلمة المرور أو تنتهي بمسافة.";
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  return bcryptSlots.run(() => bcrypt.hash(password, BCRYPT_COST));
}

/** يقارن كلمة المرور. يرمي PasswordHashingBusyError عند الازدحام (لا يعيد false)، فلا يُحتسب الازدحام محاولة خاطئة. */
export async function verifyPassword(
  password: string,
  hash: string | null | undefined
): Promise<boolean> {
  if (!hash) return false;
  return bcryptSlots.run(async () => {
    try {
      return await bcrypt.compare(password, hash);
    } catch {
      return false;
    }
  });
}

let dummyHash: Promise<string> | null = null;

/** يقارن مع بصمة وهمية بالكلفة نفسها حين لا يوجد حساب، فلا يكشف زمن الاستجابة وجود البريد. */
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomToken(24)).catch(error => {
    dummyHash = null;
    throw error;
  });
  await verifyPassword(password, await dummyHash);
}

const TEMP_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/** كلمة مرور مؤقتة: 20 رمزًا من أبجدية بلا أحرف ملتبسة (~116 بت)، مقسمة بشرطات لسهولة النقل. */
export function generateTemporaryPassword(): string {
  const chars = Array.from(
    { length: 20 },
    () => TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)]
  );
  return [0, 5, 10, 15].map(start => chars.slice(start, start + 5).join("")).join("-");
}
