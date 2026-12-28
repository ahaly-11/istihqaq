import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateEligibility, policyTemplates } from "../../rulesEngine";
import { computeGolden, type GoldenSnapshot } from "./goldenCompute";
import { evaluateV1 } from "./evaluate";

/** golden.v1.json نتائج محفوظة لمحرك v1 على قوالب v1، بالمدخلات نفسها في goldenInputs.ts. */
const golden = JSON.parse(
  readFileSync(new URL("./golden.v1.json", import.meta.url), "utf8")
) as GoldenSnapshot;

describe("اللقطة الذهبية لمسار v1 (النسخ المنشورة تعطي النتائج المحفوظة نفسها تمامًا)", () => {
  it("الموزّع evaluateEligibility يطابق اللقطة المحفوظة تمامًا: كل القوالب وقالبا seed-local و216 مدخلًا في المراحل الثلاث", () => {
    const now = computeGolden(evaluateEligibility, policyTemplates);
    expect(now.inputCount).toBe(216);
    expect(Object.keys(now.hashes).sort()).toEqual(Object.keys(golden.hashes).sort());
    for (const [rule, stages] of Object.entries(golden.hashes))
      for (const [stage, hashes] of Object.entries(stages)) {
        const mismatched = hashes
          .map((hash, index) => (hash === now.hashes[rule][stage][index] ? null : index))
          .filter(index => index !== null);
        expect(mismatched, `${rule} / ${stage}`).toEqual([]);
      }
    expect(now.full).toEqual(golden.full);
  });

  it("evaluateV1 المباشر والموزّع متطابقان، وschemaVersion: 1 الصريح يمر بمسار v1 نفسه", () => {
    expect(computeGolden(evaluateV1, policyTemplates).hashes).toEqual(golden.hashes);
    const explicitV1 = Object.fromEntries(
      Object.entries(policyTemplates).map(([key, rule]) => [key, { ...rule, schemaVersion: 1 }])
    );
    expect(
      computeGolden(evaluateEligibility, explicitV1 as unknown as typeof policyTemplates).hashes[
        "template:nafaqa"
      ]
    ).toEqual(golden.hashes["template:nafaqa"]);
  });

  it("v1 بحدود مغلقة (legacy_closed): 2,000 و2,001 في شريحتين، و2,000.50 يُحال، و39 تعطي 5 و40 تعطي 7، و59 تعطي 7 و60 تعطي 10", () => {
    const factor = (data: Record<string, unknown>, id: string) =>
      evaluateEligibility(policyTemplates.nafaqa, {
        monthlyIncome: 3500,
        dependents: 6,
        age: 45,
        housingOwnership: "rent",
        ...data,
      }).factors.find(item => item.factorId === id);
    expect(factor({ monthlyIncome: 2000 }, "income")).toMatchObject({
      status: "matched",
      score: 25,
      explanation: expect.stringContaining("من 0 إلى 2,000"),
    });
    expect(factor({ monthlyIncome: 2001 }, "income")).toMatchObject({
      status: "matched",
      score: 20,
      explanation: expect.stringContaining("من 2,001 إلى 5,000"),
    });
    expect(factor({ monthlyIncome: 2000.5 }, "income")).toMatchObject({
      status: "unmatched",
      effectType: "referral",
    });
    expect(factor({ age: 39 }, "age")).toMatchObject({ score: 5 });
    expect(factor({ age: 40 }, "age")).toMatchObject({ score: 7 });
    expect(factor({ age: 59 }, "age")).toMatchObject({ score: 7 });
    expect(factor({ age: 60 }, "age")).toMatchObject({ score: 10 });
  });
});
