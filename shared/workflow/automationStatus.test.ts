import { describe, expect, it } from "vitest";
import {
  automationBlockingCodes,
  automationStatusFor,
  type DecisionCodeStatus,
} from "./automationStatus";

/** قائمتا pendingDecisions لقالبي v2 بعد إضافة الجداول، مكتوبتان تمامًا لا من القالب. */
const BANDS = [
  { code: "band-income-ceiling", affects: ["factors.income"] },
  { code: "band-zero-dependents", affects: ["factors.dependents"] },
  { code: "band-minimum-age", affects: ["factors.age"] },
];
const NAFAQA = [
  ...BANDS,
  { code: "nafaqa-minimum-amount", affects: ["amount.approved"] },
  { code: "nafaqa-multiplier", affects: ["amount.approved"] },
];
const RENT = [
  ...BANDS,
  { code: "rent-cap", affects: ["amount.approved"] },
  { code: "rent-half-order", affects: ["amount.approved"] },
];
const statuses = (entries: Record<string, DecisionCodeStatus>) =>
  automationBlockingCodes(new Map(Object.entries(entries)));
const SEEDED: Record<string, DecisionCodeStatus> = {
  "band-income-ceiling": "blocking",
  "band-zero-dependents": "blocking",
  "band-minimum-age": "blocking",
  "nafaqa-minimum-amount": "blocking",
  "nafaqa-multiplier": "blocking",
  "rent-cap": "blocking",
  "rent-half-order": "blocking",
};

describe("حالة الأتمتة لكل منتج", () => {
  it("النفقة ببذور السجل: partial برموز الشرائح (eligibility بنطاق حالة) ورمزي المبلغ، ثم بالإفراج عن رمزي المبلغ تبقى partial، ثم automated", () => {
    const before = automationStatusFor(
      { pendingDecisions: NAFAQA, benefitType: "table_lookup" },
      statuses(SEEDED)
    );
    expect(before.status).toBe("partial");
    expect(before.blocked).toEqual([
      { code: "band-income-ceiling", parts: ["eligibility"], productWide: false },
      { code: "band-zero-dependents", parts: ["eligibility"], productWide: false },
      { code: "band-minimum-age", parts: ["eligibility"], productWide: false },
      { code: "nafaqa-minimum-amount", parts: ["amount"], productWide: false },
      { code: "nafaqa-multiplier", parts: ["amount"], productWide: false },
    ]);
    const amountReleased = automationStatusFor(
      { pendingDecisions: NAFAQA, benefitType: "table_lookup" },
      statuses({ ...SEEDED, "nafaqa-minimum-amount": "released", "nafaqa-multiplier": "released" })
    );
    expect(amountReleased.status).toBe("partial");
    expect(amountReleased.blocked.map(item => item.code)).toEqual([
      "band-income-ceiling",
      "band-zero-dependents",
      "band-minimum-age",
    ]);
    const allReleased = automationStatusFor(
      { pendingDecisions: NAFAQA, benefitType: "table_lookup" },
      statuses(Object.fromEntries(Object.keys(SEEDED).map(code => [code, "released" as const])))
    );
    expect(allReleased).toEqual({ status: "automated", blocked: [] });
  });

  it("الإيجار: rent-amount-basis مُفرَج عنه غير محسوم يبقى حاجبًا، والحسم وحده يفتحه", () => {
    const bandsReleased = {
      "band-income-ceiling": "released",
      "band-zero-dependents": "released",
      "band-minimum-age": "released",
    } as const;
    expect(
      automationStatusFor(
        { pendingDecisions: RENT, benefitType: "classification_conditional" },
        statuses(SEEDED)
      ).status
    ).toBe("partial");
    const released = automationStatusFor(
      { pendingDecisions: RENT, benefitType: "classification_conditional" },
      statuses({
        ...SEEDED,
        ...bandsReleased,
        "rent-cap": "released",
        "rent-half-order": "released",
      })
    );
    expect(released.status).toBe("partial");
    expect(released.blocked.map(item => item.code)).toEqual(["rent-cap", "rent-half-order"]);
    expect(
      automationStatusFor(
        { pendingDecisions: RENT, benefitType: "classification_conditional" },
        statuses({
          ...SEEDED,
          ...bandsReleased,
          "rent-cap": "resolved",
          "rent-half-order": "resolved",
        })
      )
    ).toEqual({ status: "automated", blocked: [] });
    // الإفراج يرفع غير من مجموعة الحاجب.
    expect(
      Array.from(
        statuses({
          "nafaqa-minimum-amount": "released",
          "rent-cap": "released",
          "band-minimum-age": "blocking",
          "income-government-support": "resolved",
        })
      ).sort()
    ).toEqual(["rent-cap", "band-minimum-age"].sort());
  });

  it("رمز الشرط أو الضابط أو الأهلية بنطاق «منتج»: human_study، ورمز factors.* وحده partial، والرمز الضمني لنوع القاعدة يُحسب ولو غاب عن النسخة", () => {
    expect(
      automationStatusFor(
        {
          pendingDecisions: [{ code: "alternate-recipient-x", affects: ["conditions.c1"] }],
          benefitType: null,
        },
        new Set(["alternate-recipient-x"])
      )
    ).toEqual({
      status: "human_study",
      blocked: [{ code: "alternate-recipient-x", parts: ["eligibility"], productWide: true }],
    });
    expect(
      automationStatusFor(
        { pendingDecisions: [{ code: "ض1", affects: ["controls.k1"] }], benefitType: null },
        new Set(["ض1"])
      ).status
    ).toBe("human_study");
    expect(
      automationStatusFor(
        {
          pendingDecisions: [{ code: "band-minimum-age", affects: ["factors.age"] }],
          benefitType: null,
        },
        new Set(["band-minimum-age"])
      ).status
    ).toBe("partial");
    expect(
      automationStatusFor(
        { pendingDecisions: [{ code: "ت", affects: ["classification.value"] }], benefitType: null },
        new Set(["ت"])
      ).blocked
    ).toEqual([{ code: "ت", parts: ["classification"], productWide: false }]);
    // ضمني لـ table_lookup ولو لم تعلنه النسخة؛ والرمز غير الحاجب لا يظهر.
    expect(
      automationStatusFor(
        { pendingDecisions: [], benefitType: "table_lookup" },
        new Set(["nafaqa-minimum-amount"])
      )
    ).toEqual({
      status: "partial",
      blocked: [{ code: "nafaqa-minimum-amount", parts: ["amount"], productWide: false }],
    });
    expect(
      automationStatusFor({ pendingDecisions: NAFAQA, benefitType: "fixed" }, new Set())
    ).toEqual({ status: "automated", blocked: [] });
    // رمز يمس جزأين: يُجمع بلا تكرار، والنطاق «منتج» إن مس أحدها المنتج كله.
    expect(
      automationStatusFor(
        {
          pendingDecisions: [
            { code: "م", affects: ["amount.approved", "eligibility.x"] },
            { code: "م", affects: ["factors.income"] },
          ],
          benefitType: null,
        },
        new Set(["م"])
      ).blocked
    ).toEqual([{ code: "م", parts: ["eligibility", "amount"], productWide: true }]);
  });
});
