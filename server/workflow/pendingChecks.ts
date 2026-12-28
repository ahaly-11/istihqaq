/**
 * فحوص دخول معلّقة على مسارها: بديل مؤقت لفحص يُكتب في ملف المسار (مثل server/domain/appeals.ts أو server/domain/periodic.ts)
 * ولم يُكتب بعد. يُسجَّل في ENTRY_CHECKS باسم دالة من ملف المسار، فيستبدل المسار الدالة في ملفه دون أن يمس
 * server/workflow/entryChecks.ts. الدالة المعلّقة تفشل مغلقة (invalid_from_state)، وتحمل وسم مسارها، فيعرفها اختبار العقد
 * (isPhasePlaceholderCheck)، ويشترط ألا يبقى منها شيء على بطاقة مفعّلة. كل الفحوص منفّذة الآن، فلا يستعمله إلا اختبار العقد.
 */
import type { EntryCheckFn, EntryCheckResult } from "./contract";

const PENDING = Symbol.for("istihqaq.pendingEntryCheck");
export type PendingCheckInfo = { track: string; key: string };
type TaggedCheck = EntryCheckFn & { [PENDING]?: PendingCheckInfo };

/** فحص معلّق: يفشل مغلقًا برسالة عربية ويحمل اسم المسار الذي يكتبه. */
export function pendingEntryCheck(track: string, key: string): EntryCheckFn {
  const result: EntryCheckResult = {
    ok: false,
    stops: ["invalid_from_state"],
    message: "هذا الفحص يُفعَّل مع بطاقته حين يكتمل مساره، فلا يُنفَّذ الإجراء قبله.",
  };
  const fn: TaggedCheck = async () => result;
  fn[PENDING] = { track, key };
  return fn;
}

/** وسم الفحص المعلّق (المسار والمفتاح)، أو null لفحص منفذ. */
export const pendingCheckInfo = (fn: EntryCheckFn): PendingCheckInfo | null =>
  (fn as TaggedCheck)[PENDING] ?? null;
export const isPendingEntryCheck = (fn: EntryCheckFn): boolean => pendingCheckInfo(fn) !== null;
