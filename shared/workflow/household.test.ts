import { describe, expect, it } from "vitest";
import {
  COMMITMENT_WINDOW_MONTHS,
  HEALTH_CONDITION_TO_TEMPLATE,
  HEALTH_SEVERITY_ORDER,
  itemAmountCeiling,
  needKeyFor,
  type PackageItemSummary,
} from "./household";

const item = (patch: Partial<PackageItemSummary>): PackageItemSummary => ({
  id: 1,
  itemType: "renovation",
  description: "بند",
  quantity: null,
  estimatedAmount: null,
  quotedAmount: null,
  provenAmount: null,
  insuranceCompensation: null,
  debtBalance: null,
  debtSettlementAmount: null,
  counterpartyName: null,
  ...patch,
});

describe("قيم الأسرة والبنود", () => {
  it("سقف مبلغ البند: التسوية الموثقة للدين ولا تتجاوز الرصيد، والعرض يسبق التقدير، وبلا مبالغ null", () => {
    // دين رصيده 33,600 وتسويته الموثقة 24,300.
    expect(
      itemAmountCeiling(
        item({
          itemType: "debt",
          debtBalance: "33600.00",
          debtSettlementAmount: "24300.00",
          estimatedAmount: "33600.00",
        })
      )
    ).toBe(24300);
    // تسوية أكبر من الرصيد: الرصيد.
    expect(
      itemAmountCeiling(
        item({ itemType: "debt", debtBalance: "22500.00", debtSettlementAmount: "24300.00" })
      )
    ).toBe(22500);
    // ترميم بتقدير 16,400 وعرض 11,900.
    expect(
      itemAmountCeiling(
        item({ itemType: "renovation", estimatedAmount: "16400.00", quotedAmount: "11900.00" })
      )
    ).toBe(11900);
    expect(
      itemAmountCeiling(
        item({
          itemType: "renovation",
          estimatedAmount: "16400.00",
          quotedAmount: "11900.00",
          provenAmount: "11700.00",
        })
      )
    ).toBe(11700);
    // الرصيد وحده ليس مبلغًا موثقًا، والتسوية لا تُقرأ لغير الدين.
    expect(itemAmountCeiling(item({ itemType: "debt", debtBalance: "33600.00" }))).toBeNull();
    expect(
      itemAmountCeiling(item({ itemType: "appliance", debtSettlementAmount: "3750.00" }))
    ).toBeNull();
    expect(itemAmountCeiling(item({}))).toBeNull();
  });

  it("insurance-gap: سقف بند خسارة الحادث الفارق غير المغطى بعد التعويض المعروف، والتعويض المجهول لا يُفترض", () => {
    expect(
      itemAmountCeiling(
        item({
          itemType: "incident_loss",
          provenAmount: "11800.00",
          insuranceCompensation: "3500.00",
        })
      )
    ).toBe(8300);
    expect(
      itemAmountCeiling(
        item({
          itemType: "incident_loss",
          provenAmount: "2600.00",
          insuranceCompensation: "3500.00",
        })
      )
    ).toBe(0);
    expect(itemAmountCeiling(item({ itemType: "incident_loss", provenAmount: "11800.00" }))).toBe(
      11800
    );
    // التعويض لا يُقرأ لغير خسارة الحادث.
    expect(
      itemAmountCeiling(
        item({ itemType: "renovation", quotedAmount: "6750.00", insuranceCompensation: "3000.00" })
      )
    ).toBe(6750);
  });

  it("health-scoring: الأشد إعاقة ثم مزمن ثم سليم، وunknown لا يُحسب. وcap-scope: نافذة 12 شهرًا وحاجة واحدة لكل منتج", () => {
    expect(HEALTH_SEVERITY_ORDER).toEqual(["healthy", "chronic", "disability"]);
    expect(HEALTH_CONDITION_TO_TEMPLATE).toEqual({
      disabled: "disability",
      chronic: "chronic",
      healthy: "healthy",
      unknown: null,
    });
    expect(COMMITMENT_WINDOW_MONTHS).toBe(12);
    expect(needKeyFor("debts")).toBe("debts");
  });
});
