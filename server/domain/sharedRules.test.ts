/**
 * دوال نقية مشتركة: ربط خيار القاموس، ومدة
 * الاستحقاق، وقواعد control-effects المشتركة، وقيم الاعتراض.
 */
import { describe, expect, it } from "vitest";
import {
  judgmentTruth,
  strengthMayBlock,
  taskBlocksDecision,
  STRENGTH_SOURCE_PHRASES_AR,
  GROUP_RESULTS,
} from "@shared/rules/conditionsV2";
import { OTHER_OPTION_ID, otherTextKey, unmappedDecisionCode } from "@shared/rules/dictionaryV2";
import {
  APPEAL_OPEN_STATUSES,
  appealOpenKey,
  isOpenAppealStatus,
  isResubmittableDecisionResult,
  suspensionActiveKey,
} from "@shared/workflow/appeals";
import { STRENGTHS } from "@shared/workflow/versioning";
import { resolveOptionMapping } from "./dictionaryMapping";
import { addCalendarMonths, entitlementPeriodFor, riyadhCalendarDate } from "./periodic";

describe("ربط خيار القاموس (choice-lists وcategory-names)", () => {
  const mappings = [
    { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "housing_rent" },
    {
      fieldKey: "housingOwnership",
      sourceOptionId: "owned_installments",
      targetBandId: null,
      decisionCode: "housing-mapping",
    },
    {
      fieldKey: "housingOwnership",
      sourceOptionId: "development",
      targetBandId: "housing_owned",
      decisionCode: "category-names-development",
    },
  ];
  const open = new Set(["housing-mapping", "category-names-development"]);
  it("المربوط يعطي شريحته، وغير المربوط يُحال برمز مفهوم الحقل (housingOwnership → housing-mapping)، والمربوط برمز مفتوح معلّق، و«أخرى (حدد)» يُحال بنصه ولا يُرفض", () => {
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "rent",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "mapped", targetBandId: "housing_rent" });
    // «ملك بالتقسيط» بلا ربط معتمد لا يأخذ نقاط «ملك».
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "owned_installments",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "unmapped", decisionCode: "housing-mapping" });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "gift",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "unmapped", decisionCode: "housing-mapping" });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "development",
        openDecisionCodes: open,
      })
    ).toEqual({
      kind: "pending_decision",
      targetBandId: "housing_owned",
      decisionCode: "category-names-development",
    });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: "development",
        openDecisionCodes: new Set(),
      })
    ).toEqual({ kind: "mapped", targetBandId: "housing_owned" });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "housingOwnership",
        optionId: OTHER_OPTION_ID,
        otherText: "  سكن وقفي  ",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "other_specify", text: "سكن وقفي" });
    expect(
      resolveOptionMapping({
        mappings,
        fieldKey: "dependents_list",
        optionId: "x10",
        option: { id: "x10", isOther: true },
        otherText: "",
        openDecisionCodes: open,
      })
    ).toEqual({ kind: "other_specify", text: null });
    // حقل لا بند ربط لمفهومه يأخذ الأصل (بند قائم في السجل)، ولا يُخترع رمز بصيغة category-names-{fieldKey}.
    expect(unmappedDecisionCode("maritalStatus")).toBe("category-names");
    expect(otherTextKey("housingOwnership")).toBe("housingOwnershipOtherText");
  });
});

describe("مدة الاستحقاق (entitlement-duration، T20)", () => {
  it("بلا مدة في النسخ القائمة، وللاعتماد وحده، ويوم الرياض لا يوم UTC، ونهاية الشهر مثبتة", () => {
    const decidedAt = new Date("2026-01-30T22:30:00Z"); // 31 يناير 01:30 بتوقيت الرياض
    expect(
      entitlementPeriodFor(
        { entitlement: { months: null, reverificationLeadDays: null } },
        decidedAt,
        "approved"
      )
    ).toBeNull();
    expect(
      entitlementPeriodFor(
        { entitlement: { months: 12, reverificationLeadDays: null } },
        decidedAt,
        "rejected"
      )
    ).toBeNull();
    expect(
      entitlementPeriodFor(
        { entitlement: { months: 0, reverificationLeadDays: null } },
        decidedAt,
        "approved"
      )
    ).toBeNull();
    const period = entitlementPeriodFor(
      { entitlement: { months: 1, reverificationLeadDays: null } },
      decidedAt,
      "exception_approved"
    )!;
    expect([
      period.entitlementStart.getFullYear(),
      period.entitlementStart.getMonth(),
      period.entitlementStart.getDate(),
    ]).toEqual([2026, 0, 31]);
    // 31 يناير + شهر = 28 فبراير (مثبت)، وآخر يوم مشمول قبله.
    expect([
      period.entitlementEnd.getFullYear(),
      period.entitlementEnd.getMonth(),
      period.entitlementEnd.getDate(),
    ]).toEqual([2026, 1, 27]);
    const year = entitlementPeriodFor(
      { entitlement: { months: 12, reverificationLeadDays: null } },
      new Date("2026-10-06T09:00:00Z"),
      "approved"
    )!;
    expect([
      year.entitlementEnd.getFullYear(),
      year.entitlementEnd.getMonth(),
      year.entitlementEnd.getDate(),
    ]).toEqual([2027, 9, 5]);
    expect(riyadhCalendarDate(new Date("2026-10-06T21:30:00Z")).getDate()).toBe(7);
    expect(addCalendarMonths(new Date(2028, 0, 31), 1).getDate()).toBe(29);
  });
});

describe("قواعد control-effects المشتركة والأحكام", () => {
  it("المانع من الملزم وحده، والمهمة غير الملزمة لا تحجب والقائمة بلا قوة تبقى حاجبة، وحقيقة الحكم بلا تحويل «غير معروف» إلى «لا»", () => {
    expect(STRENGTHS.filter(strengthMayBlock)).toEqual(["mandatory"]);
    expect(STRENGTHS.map(taskBlocksDecision)).toEqual([1, 0, 0, 0, 0, 0]);
    expect(taskBlocksDecision(null)).toBe(1);
    expect(taskBlocksDecision(undefined)).toBe(1);
    expect(
      ["satisfied", "not_satisfied", "partial", "unknown"].map(result =>
        judgmentTruth(result as never)
      )
    ).toEqual(["true", "false", "partial", "unknown"]);
    expect(STRENGTH_SOURCE_PHRASES_AR).toMatchObject({
      mandatory: "ملزم",
      non_binding: "غير ملزم",
      preferred: "يفضل",
      if_possible: "إذا أمكن",
    });
    // المخرج الرابع للمجموعة.
    expect(GROUP_RESULTS).toContain("not_satisfied_non_blocking");
  });
});

describe("قيم الاعتراض وإعادة التقديم", () => {
  it("المفتوح received وunder_review، والمفاتيح بمعرّف الطلب، وإعادة التقديم بعد الرفض أو عدم الأهلية وحدهما (entitlement-duration)", () => {
    expect([...APPEAL_OPEN_STATUSES]).toEqual(["received", "under_review"]);
    expect(
      ["received", "under_review", "accepted", "rejected", "withdrawn"].filter(isOpenAppealStatus)
    ).toEqual(["received", "under_review"]);
    expect(appealOpenKey(42)).toBe("42");
    expect(suspensionActiveKey(42)).toBe("42");
    expect(
      ["approved", "exception_approved", "rejected", "ineligible", "more_information", null].map(
        isResubmittableDecisionResult
      )
    ).toEqual([false, false, true, true, false, false]);
  });
});
