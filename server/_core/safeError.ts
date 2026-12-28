/**
 * نص خطأ يصلح للسجل: رسالة Drizzle تحمل الاستعلام ومعاملاته (جوال، اسم، بصمة كلمة مرور)، ورسالة MySQL قد تحمل القيمة نفسها
 * («Duplicate entry '…'»). فيُكتب لخطأ قاعدة البيانات رمزه ورقمه وحدهما، ولغيره رسالته.
 */
type DatabaseErrorShape = { code?: unknown; errno?: unknown; sqlState?: unknown; query?: unknown };

const asShape = (error: unknown): DatabaseErrorShape | null =>
  error && typeof error === "object" ? (error as DatabaseErrorShape) : null;

function databaseError(error: unknown): DatabaseErrorShape | null {
  let isQuery = false;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && asShape(current); depth++) {
    const shape = asShape(current)!;
    if (typeof shape.errno === "number" && typeof shape.sqlState === "string") return shape;
    if (typeof shape.query === "string") isQuery = true;
    const cause = (current as { cause?: unknown }).cause;
    if (!cause) return isQuery ? shape : null;
    current = cause;
  }
  return isQuery ? {} : null;
}

export function safeErrorText(error: unknown): string {
  const db = databaseError(error);
  if (db) {
    const code = typeof db.code === "string" ? db.code : "UNKNOWN";
    return typeof db.errno === "number"
      ? `database error ${code} (${db.errno})`
      : `database error ${code}`;
  }
  return error instanceof Error ? error.message : String(error);
}
