import { describe, expect, it } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { safeErrorText } from "./safeError";

const mysqlError = Object.assign(
  new Error("Duplicate entry '+966500000099' for key 'users.phone'"),
  { code: "ER_DUP_ENTRY", errno: 1062, sqlState: "23000", sql: "insert into users ..." }
);

describe("نص الخطأ في السجل", () => {
  it("خطأ قاعدة البيانات يُكتب برمزه ورقمه، بلا استعلام ولا قيم", () => {
    const wrapped = new DrizzleQueryError(
      "select * from users where phone = ?",
      ["+966500000099"],
      mysqlError
    );
    expect(wrapped.message).toContain("+966500000099");
    for (const error of [wrapped, mysqlError, new Error("outer", { cause: wrapped })])
      expect(safeErrorText(error)).toBe("database error ER_DUP_ENTRY (1062)");
  });

  it("انقطاع الاتصال داخل استعلام يحمل رمزه وحده", () => {
    const lost = new DrizzleQueryError(
      "select ?",
      ["سر"],
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    );
    expect(safeErrorText(lost)).toBe("database error ECONNREFUSED");
    expect(safeErrorText(new DrizzleQueryError("select ?", ["سر"]))).toBe("database error UNKNOWN");
  });

  it("غيره تبقى رسالته", () => {
    expect(safeErrorText(new Error("SMS gateway refused the message"))).toBe(
      "SMS gateway refused the message"
    );
    expect(safeErrorText("text")).toBe("text");
    expect(safeErrorText(undefined)).toBe("undefined");
  });
});
