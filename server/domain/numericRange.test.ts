import { describe, expect, it } from "vitest";
import {
  describeNumericRange,
  matchesNumericRange,
  numericRangesHaveGap,
  numericRangesOverlap,
} from "@shared/numericRange";

describe("دلالات النطاقات الرقمية", () => {
  it("يفرق بين ستة فأكثر وأكبر من ستة", () => {
    expect(matchesNumericRange(6, { min: 6 })).toBe(true);
    expect(matchesNumericRange(6, { min: 6, minInclusive: false })).toBe(false);
    expect(matchesNumericRange(7, { min: 6, minInclusive: false })).toBe(true);
    expect(describeNumericRange({ min: 6 })).toContain("فأكثر");
    expect(describeNumericRange({ min: 6, minInclusive: false })).toContain("أكثر من");
  });

  it("يرصد تداخل الشرائح والفجوة عند الحدود بدقة", () => {
    expect(numericRangesOverlap({ min: 0, max: 6 }, { min: 5, max: 10 })).toBe(true);
    expect(numericRangesOverlap({ min: 0, max: 6 }, { min: 6, minInclusive: false, max: 10 })).toBe(
      false
    );
    expect(
      numericRangesHaveGap(
        { min: 0, max: 6, maxInclusive: false },
        { min: 6, minInclusive: false, max: 10 }
      )
    ).toBe(true);
    expect(numericRangesHaveGap({ min: 0, max: 6 }, { min: 6, minInclusive: false, max: 10 })).toBe(
      false
    );
  });

  it("يرصد الفجوة الصحيحة التي تتركها الحدود غير الشاملة", () => {
    expect(numericRangesHaveGap({ min: 0, max: 6, maxInclusive: false }, { min: 7 })).toBe(true);
    expect(numericRangesHaveGap({ min: 0, max: 6 }, { min: 7, minInclusive: false })).toBe(true);
    expect(numericRangesHaveGap({ min: 0, max: 6, maxInclusive: false }, { min: 6 })).toBe(false);
    expect(numericRangesHaveGap({ min: 0, max: 6 }, { min: 7 })).toBe(false);
    expect(numericRangesHaveGap({ min: 0, max: 6 }, { min: 6, minInclusive: false })).toBe(false);
    expect(numericRangesHaveGap({ min: 0, max: 6 }, { min: 8 })).toBe(true);
    expect(numericRangesHaveGap({ min: 0 }, { max: 10 })).toBe(false);
  });
});
