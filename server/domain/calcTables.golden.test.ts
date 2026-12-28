/**
 * فحص الجداول المالية خلية خلية: كل خلية من الخلايا الـ70 للنفقة
 * والـ45 لوفر الإيجار والـ45 تصنيفًا تُقرأ عبر lookupTable من الجداول المنشورة في القالبين، وتطابق الصيغة خلية خلية، ثم
 * الحدود: كل حد شريحة حتى 9,600/9,601، والكسر 9,600.01، وطرف الدخل، والمعالون 0 و1 و2 و10 و11 و2.5.
 */
import { describe, expect, it } from "vitest";
import {
  NAFAQA_AMOUNT_TABLE,
  NAFAQA_PER_PERSON,
  RENT_CLASSIFICATION_EXCEPTIONS,
  RENT_INCOME_BANDS,
  RENT_NEED_FORMULA,
  RENT_SAVING_TABLE,
  SCORING_PROGRAM_CELL_COUNT,
} from "@shared/fixtures/programs/scoringPrograms";
import { policyTemplatesV2 } from "../rulesEngine";
import type { LookupTableV2 } from "../rules/v2/evaluate";
import { lookupTable, nafaqaAmountOutput, rentClassificationOutput } from "../rules/v2/tables";
import { validatePolicyDraft } from "./policyValidation";
import { DECISION_REGISTER_SEEDS } from "./decisionRegister";

const NAFAQA = policyTemplatesV2.nafaqa;
const RENT = policyTemplatesV2.rent;
const tableOf = (rule: typeof NAFAQA, id: LookupTableV2["id"]) =>
  rule.tables.find(table => table.id === id)!;
const AMOUNT = tableOf(NAFAQA, "nafaqa_amount");
const SAVING = tableOf(RENT, "rent_saving");
const CLASSIFICATION = tableOf(RENT, "rent_classification");
/** قيم تمثيلية داخل كل شريحة نصف مفتوحة [min, max): الحد الأدنى، وآخر قيمة بدقة الهللة قبل الحد الأعلى. */
const insideBand = (band: { min?: number; max?: number }) => [
  band.min!,
  Number(((band.max ?? band.min! + 1) - 0.01).toFixed(2)),
];
const needFor = (count: number) => {
  const group = RENT_NEED_FORMULA.find(item => count >= item.fromCount && count <= item.toCount)!;
  return count * group.ratePerPerson + group.houseAmount;
};
const POLICY = { higherTierAbove: 1200, multiplierConcept: "dependents" } as const;

describe("الخلايا الـ115 والتصنيفات الـ45 عبر lookupTable ", () => {
  it("النفقة: 70 خلية = العدد × مبلغ الفرد، وكل خلية تُقرأ من طرفي شريحتها", () => {
    let cells = 0;
    AMOUNT.axes[0].bands.forEach((countBand, row) =>
      AMOUNT.axes[1].bands.forEach((incomeBand, column) => {
        const count = countBand.min!;
        const expected = count * NAFAQA_PER_PERSON[column].perPerson;
        expect(NAFAQA_AMOUNT_TABLE[row][column], `${count} × ${incomeBand.id}`).toBe(expected);
        for (const income of insideBand(incomeBand))
          expect(
            lookupTable(AMOUNT, { monthlyIncome: income, dependents: count }),
            `${count} × ${income}`
          ).toEqual({
            kind: "cell",
            value: expected,
            countIndex: row,
            bandIndex: column,
            bandCode: incomeBand.id,
          });
        cells += 1;
      })
    );
    expect(cells).toBe(70);
    expect(SCORING_PROGRAM_CELL_COUNT.nafaqa).toBe(70);
    // أركان الجدول باليد: 1 × 800، و1 × 140، و10 × 800، و10 × 140.
    for (const [monthlyIncome, dependents, value] of [
      [0, 1, 800],
      [9600, 1, 140],
      [1300, 10, 8000],
      [8701, 10, 1400],
    ])
      expect(lookupTable(AMOUNT, { monthlyIncome, dependents })).toMatchObject({ value });
  });

  it("وفر الإيجار: 45 خلية = max(0، سقف الشريحة − الاحتياج)، والاحتياج = العدد × المعدل + مبلغ البيت (tpl.rent.need)", () => {
    let cells = 0;
    SAVING.axes[0].bands.forEach((countBand, row) =>
      SAVING.axes[1].bands.forEach((incomeBand, column) => {
        const count = countBand.min!;
        const expected = Math.max(0, RENT_INCOME_BANDS[column].ceiling - needFor(count));
        expect(RENT_SAVING_TABLE[row][column], `${count} × ${incomeBand.id}`).toBe(expected);
        for (const income of insideBand(incomeBand))
          expect(lookupTable(SAVING, { monthlyIncome: income, dependents: count })).toMatchObject({
            kind: "cell",
            value: expected,
          });
        cells += 1;
      })
    );
    expect(cells).toBe(45);
    expect(SCORING_PROGRAM_CELL_COUNT.rent).toBe(45);
    // الاحتياج باليد من معالَين إلى عشرة: العدد × 1,400 + 1,000 حتى 5، ثم العدد × 1,000 + 2,800.
    expect([2, 3, 4, 5, 6, 7, 8, 9, 10].map(needFor)).toEqual([
      3800, 5200, 6600, 8000, 8800, 9800, 10800, 11800, 12800,
    ]);
  });

  it("التصنيف: 45 خلية كلها «كامل» عدا ست (tpl.rent.classification)، ومخرج التصنيف يطابقها مع الاحتياج والوفر", () => {
    let cells = 0;
    const exceptions: Array<[number, string, unknown]> = [];
    CLASSIFICATION.axes[0].bands.forEach((countBand, row) =>
      CLASSIFICATION.axes[1].bands.forEach((incomeBand, column) => {
        const count = countBand.min!;
        const expected =
          RENT_CLASSIFICATION_EXCEPTIONS.find(
            item => item.count === count && item.band === incomeBand.id
          )?.classification ?? "full";
        expect(
          lookupTable(CLASSIFICATION, { monthlyIncome: incomeBand.min, dependents: count })
        ).toMatchObject({ kind: "cell", value: expected, countIndex: row, bandIndex: column });
        expect(
          rentClassificationOutput(RENT.tables, {
            monthlyIncome: incomeBand.min,
            dependents: count,
          })
        ).toMatchObject({
          value: expected,
          needAmount: needFor(count).toFixed(2),
          savingAmount: RENT_SAVING_TABLE[row][column].toFixed(2),
          incomeBandCode: incomeBand.id,
        });
        if (CLASSIFICATION.cells[row][column] !== "full")
          exceptions.push([count, incomeBand.id, CLASSIFICATION.cells[row][column]]);
        cells += 1;
      })
    );
    expect(cells).toBe(45);
    // الوفر من 3,000 إلى أقل من 5,500 نصف الإيجار، و5,800 (معالان في r5) لا يستحق.
    expect(exceptions).toEqual([
      [2, "r3", "half"],
      [2, "r4", "half"],
      [2, "r5", "not_eligible"],
      [3, "r4", "half"],
      [3, "r5", "half"],
      [4, "r5", "half"],
    ]);
  });

  it("المدقق: الجداول المنشورة في القالبين بلا table_formula_mismatch، وخلية معدّلة تعطي خطأ واحدًا بموضعها", () => {
    const registry = {
      openDecisionCodes: new Set(
        DECISION_REGISTER_SEEDS.filter(seed => seed.status !== "resolved").map(seed => seed.code)
      ),
    };
    const codes = (ruleSchema: unknown) =>
      validatePolicyDraft({ ruleSchema, fieldSchema: {}, workflowSchema: null }, registry).filter(
        item => item.code === "table_formula_mismatch"
      );
    expect(codes(NAFAQA)).toEqual([]);
    expect(codes(RENT)).toEqual([]);
    const edited = structuredClone(NAFAQA) as typeof NAFAQA & {
      tables: Array<{ cells: number[][] }>;
    };
    // 9 معالين في n6: القيمة الصحيحة 9 × 220 = 1,980.
    edited.tables[0].cells[8][5] = 2000;
    expect(codes(edited).map(item => item.path)).toEqual(["ruleSchema.tables[0].cells[8][5]"]);
  });
});

describe("الحدود: نصف المفتوح وطرف الدخل", () => {
  const nafaqaBand = (monthlyIncome: number) =>
    lookupTable(AMOUNT, { monthlyIncome, dependents: 1 });
  const rentBand = (monthlyIncome: number) => lookupTable(SAVING, { monthlyIncome, dependents: 2 });

  it("كل حد شريحة: الحد المكتوب في شريحته، وما بعده بريال في التالية، و1,300.50 في الأولى", () => {
    const edges: Array<[number, string, string]> = [
      [1300, "n1", "n2"],
      [2900, "n2", "n3"],
      [4600, "n3", "n4"],
      [6100, "n4", "n5"],
      [7400, "n5", "n6"],
      [8700, "n6", "n7"],
    ];
    for (const [edge, at, after] of edges) {
      expect(nafaqaBand(edge), String(edge)).toMatchObject({ kind: "cell", bandCode: at });
      expect(nafaqaBand(edge + 1), String(edge + 1)).toMatchObject({
        kind: "cell",
        bandCode: after,
      });
    }
    expect(nafaqaBand(1300.5)).toMatchObject({ bandCode: "n1" });
    expect(nafaqaBand(8700.5)).toMatchObject({ bandCode: "n6" });
    for (const [edge, at, after] of [
      [2000, "r1", "r2"],
      [4400, "r2", "r3"],
      [6800, "r3", "r4"],
      [8400, "r4", "r5"],
    ] as const) {
      expect(rentBand(edge)).toMatchObject({ kind: "cell", bandCode: at });
      expect(rentBand(edge + 1)).toMatchObject({ kind: "cell", bandCode: after });
    }
  });

  it("طرف الدخل للجدولين: 9,600.00 ← n7/r5، و9,600.01 ← الكسر بـ band-income-ceiling، و9,601 و12,000 ← committee_determined بلا رقم", () => {
    expect(nafaqaBand(9600)).toMatchObject({ kind: "cell", bandCode: "n7", value: 140 });
    expect(rentBand(9600)).toMatchObject({ kind: "cell", bandCode: "r5", value: 5800 });
    for (const lookup of [nafaqaBand, rentBand]) {
      expect(lookup(9600.01)).toEqual({
        kind: "out_of_domain",
        outOfDomain: "undefined_in_version",
        axis: "income",
        decisionCode: "band-income-ceiling",
      });
      expect(lookup(9600.99)).toMatchObject({
        outOfDomain: "undefined_in_version",
        decisionCode: "band-income-ceiling",
      });
      for (const income of [9601, 12000])
        expect(lookup(income)).toEqual({
          kind: "out_of_domain",
          outOfDomain: "committee_determined",
          axis: "income",
        });
    }
    expect(
      nafaqaAmountOutput(NAFAQA.tables, POLICY, { monthlyIncome: 9600.01, dependents: 1 }, null)
    ).toMatchObject({ tableAmount: null, decisionCodes: ["band-income-ceiling"] });
    expect(
      nafaqaAmountOutput(NAFAQA.tables, POLICY, { monthlyIncome: 12000, dependents: 1 }, null)
    ).toMatchObject({ tableAmount: null, outOfDomain: "committee_determined", decisionCodes: [] });
  });

  it("المبلغ حول 1,200: 1,200 «عادي» بلا nafaqa-minimum-amount، و1,260 «أعلى»، و1,100 «عادي» بـ nafaqa-minimum-amount", () => {
    const amount = (monthlyIncome: number, dependents: number) =>
      nafaqaAmountOutput(NAFAQA.tables, POLICY, { monthlyIncome, dependents }, null)!;
    // 4 معالين مع n5 (300): 4 × 300 = 1,200؛ و3 مع n4 (420): 3 × 420 = 1,260؛ و5 مع n6 (220): 5 × 220 = 1,100.
    expect(amount(7000, 4)).toMatchObject({
      tableAmount: "1200.00",
      approvalTier: "standard",
      decisionCodes: [],
    });
    expect(amount(5000, 3)).toMatchObject({
      tableAmount: "1260.00",
      approvalTier: "higher",
      decisionCodes: [],
    });
    expect(amount(8000, 5)).toMatchObject({
      tableAmount: "1100.00",
      approvalTier: "standard",
      decisionCodes: ["nafaqa-minimum-amount"],
    });
  });

  it("المعالون: 0 undefined_in_version، و1 و2 و10 خلايا، و11 estimate_unapproved، و2.5 undefined_in_version", () => {
    const at = (dependents: number) => lookupTable(AMOUNT, { monthlyIncome: 1000, dependents });
    expect(at(0)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
    // دخل 1,000 ضمن n1 (800 للفرد): 800 و1,600 و8,000.
    expect(at(1)).toMatchObject({ kind: "cell", value: 800 });
    expect(at(2)).toMatchObject({ kind: "cell", value: 1600 });
    expect(at(10)).toMatchObject({ kind: "cell", value: 8000 });
    expect(at(11)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "estimate_unapproved",
      axis: "count",
    });
    expect(at(2.5)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
  });
});
