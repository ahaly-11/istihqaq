/**
 * كاشف الجمود الوحيد (isDeadlock) يقرأ سلسلة cause، فخطأ السائق المغلَّف بطبقتين يُعاد مرة واحدة
 * في المنفّذ (runTransitions) ودراسة الحالة (retryOnDeadlock) معًا. كانت نسخة دراسة الحالة تقرأ طبقة واحدة.
 */
import { describe, expect, it } from "vitest";
import { isDeadlock } from "./executor";

describe("isDeadlock", () => {
  it("يكشف الجمود بالرمز أو الرقم، ولو غلّفته طبقتان", () => {
    expect(isDeadlock({ code: "ER_LOCK_DEADLOCK" })).toBe(true);
    expect(isDeadlock({ errno: 1213 })).toBe(true);
    const driver = { code: "ER_LOCK_DEADLOCK", errno: 1213 };
    expect(
      isDeadlock(
        Object.assign(new Error("Failed query"), {
          cause: Object.assign(new Error("wrapper"), { cause: driver }),
        })
      )
    ).toBe(true);
  });

  it("لا يعد غير الجمود جمودًا", () => {
    expect(isDeadlock(new Error("Failed query"))).toBe(false);
    expect(isDeadlock({ code: "ER_DUP_ENTRY", errno: 1062 })).toBe(false);
    expect(isDeadlock(undefined)).toBe(false);
  });
});
