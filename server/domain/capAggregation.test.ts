/**
 * ما لا يحتاج قاعدة بيانات من السقف المجمّع. الفحص على MySQL
 * capAggregation.integration.test.ts.
 */
import { describe, expect, it } from "vitest";
import { isPendingEntryCheck } from "../workflow/pendingChecks";
import type { Tx } from "../workflow/contract";
import {
  CAP_SCOPE_UNRESOLVED_MESSAGE,
  capCheck,
  capCheckEntry,
  capExceededMessage,
  capNotExceededCheck,
  householdLinkedCheck,
} from "./capAggregation";

/** معاملة تفشل إن لُمست: no_cap وscope_unresolved لا يقرآن شيئًا. */
const untouchable = new Proxy(
  {},
  {
    get: () => {
      throw new Error("لا قراءة متوقعة");
    },
  }
) as unknown as Tx;
const base = { supportTypeId: 1, needKey: "debts", amount: 3750, now: new Date() };

describe("capCheck بلا قاعدة بيانات", () => {
  it("بلا سقف: no_cap ولو بلا أسرة (لا شيء يُفحص)", async () => {
    expect(await capCheck(untouchable, { ...base, householdId: null, capAmount: null })).toEqual({
      kind: "no_cap",
    });
    expect(await capCheck(untouchable, { ...base, householdId: 7, capAmount: null })).toEqual({
      kind: "no_cap",
    });
  });
  it("بسقف وبلا أسرة: scope_unresolved", async () => {
    expect(await capCheck(untouchable, { ...base, householdId: null, capAmount: 15000 })).toEqual({
      kind: "scope_unresolved",
    });
  });
});

describe("نصوص السقف عربية بلا حرف لاتيني، والأرقام بخانتين", () => {
  it("رسالة cap_exceeded تذكر السقف والافتراض المعتمد مؤقتًا (تعريف الحاجة ونافذة الاثني عشر شهرًا)", () => {
    const message = capExceededMessage(15000);
    expect(message).toBe(
      "يتجاوز مجموع المحتسب للأسرة في هذا البرنامج خلال 12 شهرًا السقف (15000.00). الافتراض المعتمد مؤقتًا: حاجة واحدة لكل برنامج، والنافذة من تاريخ الاعتماد."
    );
    expect(message).not.toMatch(/[A-Za-z]/);
    expect(CAP_SCOPE_UNRESOLVED_MESSAGE).toBe(
      "اربط الطلب بأسرة قبل اقتراح مبلغ في برنامج له سقف للأسرة."
    );
  });
});

describe("فحوص «الأسرة والسقف» الثلاثة منفذة (لا معلّقة)", () => {
  it("household_linked وcap_check وcap_not_exceeded ليست pendingEntryCheck", () => {
    for (const check of [householdLinkedCheck, capCheckEntry, capNotExceededCheck])
      expect(isPendingEntryCheck(check)).toBe(false);
  });
});
