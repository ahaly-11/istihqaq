import { describe, expect, it } from "vitest";
import {
  continuousGap,
  describeHalfOpenRange,
  halfOpenRangesOverlap,
  isEmptyHalfOpenRange,
  matchesHalfOpenRange,
} from "@shared/numericRange";

describe("النطاقات نصف المفتوحة (band-boundaries)", () => {
  it("الحد الأدنى شامل والأعلى غير شامل", () => {
    expect(matchesHalfOpenRange(1400, { min: 0, max: 1401 })).toBe(true);
    expect(matchesHalfOpenRange(1400.99, { min: 0, max: 1401 })).toBe(true);
    expect(matchesHalfOpenRange(1401, { min: 0, max: 1401 })).toBe(false);
    expect(matchesHalfOpenRange(1401, { min: 1401 })).toBe(true);
    expect(isEmptyHalfOpenRange({ min: 5, max: 5 })).toBe(true);
  });

  it("الحد المشترك ليس تداخلًا ولا فجوة، والفجوة المتصلة right.min > left.max وحدها", () => {
    expect(halfOpenRangesOverlap({ min: 0, max: 1401 }, { min: 1401, max: 3201 })).toBe(false);
    expect(halfOpenRangesOverlap({ min: 0, max: 1402 }, { min: 1401 })).toBe(true);
    expect(continuousGap({ min: 0, max: 1401 }, { min: 1401 })).toBe(false);
    expect(continuousGap({ min: 0, max: 1400 }, { min: 1401 })).toBe(true);
    expect(continuousGap({ min: 8001, max: 9600.01 }, { min: 9600.01 })).toBe(false);
    expect(describeHalfOpenRange({ min: 1401, max: 3201 })).toContain("إلى أقل من");
  });
});
