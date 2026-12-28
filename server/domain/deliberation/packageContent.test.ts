import { describe, expect, it } from "vitest";
import {
  buildPackageBody,
  evaluationView,
  normalizeScore,
  packageRecommendationOf,
} from "./packageContent";

describe("محتوى الحزمة: التنسيق المشترك بين التجميد والمقارنة", () => {
  it("المجموع بتنسيق عمود decimal(10,2) سواء جاء رقمًا من المحرك أو نصًا من القاعدة", () => {
    expect(normalizeScore(47)).toBe("47.00");
    expect(normalizeScore("47")).toBe("47.00");
    expect(normalizeScore("47.00")).toBe("47.00");
    expect(normalizeScore(47.5)).toBe("47.50");
    expect(normalizeScore(null)).toBeNull();
    expect(normalizeScore("غير رقم")).toBeNull();
    // المحفوظ والمحسوب يتطابقان بعد التنسيق.
    expect(
      evaluationView({ outcome: "eligible", totalScore: "62.00", factorResults: [{ id: "a" }] })
    ).toEqual(evaluationView({ outcome: "eligible", totalScore: 62, factors: [{ id: "a" }] }));
  });

  it("التوصية المجمّدة تُقرأ من الحزمة كما هي، ونوع المستلم من recipientSummary.type", () => {
    expect(
      packageRecommendationOf({
        recommendationText: "توصية",
        recommendedAmount: "1500.00",
        recipientSummary: { type: "beneficiary" },
      })
    ).toEqual({
      recommendationText: "توصية",
      recommendedAmount: "1500.00",
      recipientType: "beneficiary",
    });
    expect(
      packageRecommendationOf({
        recommendationText: "توصية",
        recommendedAmount: null,
        recipientSummary: null,
      })
    ).toEqual({ recommendationText: "توصية", recommendedAmount: null, recipientType: null });
  });

  it("buildPackageBody موصولة بـ loadPackageBody: تبدأ بقراءة نسخة الحزمة في المعاملة", async () => {
    const reads: string[] = [];
    const tx = {
      select: () => {
        reads.push("select");
        throw new Error("معاملة وهمية");
      },
    };
    await expect(
      buildPackageBody(
        tx as never,
        { id: 1, dataRevision: 0, applicantData: {}, verifiedData: null } as never,
        {
          evaluation: {
            outcome: "eligible",
            totalScore: null,
            factorResults: [],
            policyVersionId: 1,
            outputs: null,
          },
          recommendation: { recommendationText: "x", recommendedAmount: null, recipientType: null },
          config: {} as never,
        }
      )
    ).rejects.toThrow("معاملة وهمية");
    expect(reads).toEqual(["select"]);
  });
});
