/**
 * جداول المالية المنشورة داخل النسخة ببصمتها، والمحاور نصف المفتوحة بطرف
 * الدخل وشريحة الكسور، وما خارج المجال لكل محور، وأن المبلغ والتصنيف يُحسبان من جداول النسخة وحدها، وأن تعديل أرقام
 * scoringPrograms.ts لا يغيّر بصمة جدول مضمّن في نسخة.
 */
import { describe, expect, it } from "vitest";
import {
  INCOME_POINTS,
  NAFAQA_AMOUNT_TABLE,
  NAFAQA_PER_PERSON,
  RENT_INCOME_BANDS,
  RENT_SAVING_TABLE,
} from "@shared/fixtures/programs/scoringPrograms";
import { canonicalJson } from "../../workflow/contract";
import { createHash } from "node:crypto";
import type { LookupTableV2 } from "./evaluate";
import {
  lookupTable,
  nafaqaAmountOutput,
  rentClassificationOutput,
  scoringProgramTables,
  tableContentHash,
} from "./tables";

const [AMOUNT] = scoringProgramTables("nafaqa");
const [SAVING, CLASSIFICATION] = scoringProgramTables("rent");
const at = (table: LookupTableV2, monthlyIncome: unknown, dependents: unknown) =>
  lookupTable(table, { monthlyIncome, dependents });

describe("جداول المنشورة: المحاور والخلايا والبصمة", () => {
  it("النفقة جدول مبلغ واحد، والإيجار وفر ثم تصنيف، بالعملة والفترة والمرجع", () => {
    expect(scoringProgramTables("nafaqa").map(table => [table.id, table.kind])).toEqual([
      ["nafaqa_amount", "amount"],
    ]);
    expect(scoringProgramTables("rent").map(table => [table.id, table.kind])).toEqual([
      ["rent_saving", "saving"],
      ["rent_classification", "classification"],
    ]);
    expect(AMOUNT).toMatchObject({
      currency: "SAR",
      period: "monthly",
      sourceRef: "tpl.nafaqa.amount",
      formula: { expr: "count_times_per_person" },
    });
    expect(SAVING).toMatchObject({
      currency: "SAR",
      period: "monthly",
      sourceRef: "tpl.rent.saving",
      formula: { expr: "max0_band_ceiling_minus_need" },
    });
    expect(CLASSIFICATION).toMatchObject({ sourceRef: "tpl.rent.classification" });
    expect(CLASSIFICATION.formula).toBeUndefined();
  });

  it("محور دخل النفقة: n1..n7 وآخرها [8701، 9600.01)، والكسور [9600.01، 9601) برمزها، وما بعدها committee_determined", () => {
    const income = AMOUNT.axes[1];
    expect(income).toMatchObject({
      key: "income",
      fieldKey: "monthlyIncome",
      precision: 2,
      below: "undefined_in_version",
      above: "committee_determined",
    });
    expect(income.bands.map(band => band.id)).toEqual(NAFAQA_PER_PERSON.map(band => band.code));
    expect(income.bands.map(band => [band.min, band.max])).toEqual([
      [0, 1301],
      [1301, 2901],
      [2901, 4601],
      [4601, 6101],
      [6101, 7401],
      [7401, 8701],
      [8701, 9600.01],
    ]);
    expect(income.bands.every(band => band.effects.length === 0)).toBe(true);
    expect(income.fraction).toEqual({
      min: 9600.01,
      max: 9601,
      outOfDomain: "undefined_in_version",
      decisionCode: "band-income-ceiling",
    });
    // الصف الطرفي من INCOME_POINTS نفسه، لا رقم جديد.
    expect(income.fraction!.max).toBe(INCOME_POINTS[INCOME_POINTS.length - 1].writtenMin);
  });

  it("محور دخل الإيجار r1..r5 بالطرف نفسه، ومحورا العدد: النفقة 1-10 والإيجار 2-10 بطرفيهما", () => {
    const income = SAVING.axes[1];
    expect(income.bands.map(band => band.id)).toEqual(RENT_INCOME_BANDS.map(band => band.code));
    expect(income.bands.map(band => [band.min, band.max])).toEqual([
      [0, 2001],
      [2001, 4401],
      [4401, 6801],
      [6801, 8401],
      [8401, 9600.01],
    ]);
    expect(income.fraction).toMatchObject({
      min: 9600.01,
      max: 9601,
      decisionCode: "band-income-ceiling",
    });
    expect(income.above).toBe("committee_determined");
    expect(AMOUNT.axes[0]).toMatchObject({
      key: "count",
      fieldKey: "dependents",
      precision: 0,
      below: "undefined_in_version",
      above: "estimate_unapproved",
    });
    expect(AMOUNT.axes[0].bands.map(band => [band.min, band.max])).toEqual(
      Array.from({ length: 10 }, (_, index) => [index + 1, index + 2])
    );
    expect(SAVING.axes[0]).toMatchObject({
      key: "count",
      below: "undefined_in_version",
      above: "undefined_in_version",
    });
    expect(SAVING.axes[0].bands.map(band => band.min)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(CLASSIFICATION.axes).toEqual(SAVING.axes);
  });

  it("الخلايا من scoringPrograms.ts (70 و45 و45)، نسخة عميقة لا مرجع مشترك", () => {
    expect([AMOUNT, SAVING, CLASSIFICATION].map(table => table.cells.flat().length)).toEqual([
      70, 45, 45,
    ]);
    expect(AMOUNT.cells).toEqual(NAFAQA_AMOUNT_TABLE);
    expect(AMOUNT.cells).not.toBe(NAFAQA_AMOUNT_TABLE);
    expect(AMOUNT.cells[0]).not.toBe(NAFAQA_AMOUNT_TABLE[0]);
    expect(SAVING.cells).toEqual(RENT_SAVING_TABLE);
    expect(CLASSIFICATION.cells.flat().filter(value => value === "half")).toHaveLength(5);
    expect(CLASSIFICATION.cells.flat().filter(value => value === "not_eligible")).toHaveLength(1);
    expect(CLASSIFICATION.cells.flat().filter(value => value === "full")).toHaveLength(39);
  });

  it("البصمة sha256(canonicalJson(الجدول بلا contentHash))، ثابتة بين الاستدعاءات، وتتغير بتغيير خلية", () => {
    const { contentHash, ...rest } = AMOUNT;
    expect(contentHash).toBe(createHash("sha256").update(canonicalJson(rest)).digest("hex"));
    expect(tableContentHash(rest)).toBe(contentHash);
    expect(tableContentHash(AMOUNT)).toBe(contentHash);
    expect(scoringProgramTables("nafaqa")[0].contentHash).toBe(contentHash);
    const changed = structuredClone(rest);
    (changed.cells[5] as (string | number | null)[])[2] = 3241;
    expect(tableContentHash(changed as never)).not.toBe(contentHash);
  });

  it("تعديل scoringPrograms.ts بعد بناء الجدول لا يغيّر جدولًا مضمّنًا في نسخة ولا بصمته", () => {
    const embedded = scoringProgramTables("nafaqa")[0];
    const frozen = structuredClone(embedded);
    const source = NAFAQA_AMOUNT_TABLE as unknown as number[][];
    const original = source[5][2];
    try {
      source[5][2] = 9999;
      expect(embedded).toEqual(frozen);
      expect(tableContentHash(embedded)).toBe(embedded.contentHash);
      expect(scoringProgramTables("nafaqa")[0].contentHash).not.toBe(embedded.contentHash);
    } finally {
      source[5][2] = original;
    }
    expect(scoringProgramTables("nafaqa")[0].contentHash).toBe(embedded.contentHash);
  });
});

describe("lookupTable: نصف المفتوح وما خارج المجال لكل محور (band-boundaries)", () => {
  it("الخلية بفهرسيها ورمز الشريحة", () => {
    // 3,400 ضمن n3 (2,901–4,600، مبلغ الفرد 540): 5 × 540 = 2,700؛ و9,000 ضمن r5 (8,401–9,600) مع معالَين: الوفر 9,600 − 3,800 = 5,800 «لا يستحق».
    expect(at(AMOUNT, 3400, 5)).toEqual({
      kind: "cell",
      value: 2700,
      countIndex: 4,
      bandIndex: 2,
      bandCode: "n3",
    });
    expect(at(CLASSIFICATION, 9000, 2)).toEqual({
      kind: "cell",
      value: "not_eligible",
      countIndex: 0,
      bandIndex: 4,
      bandCode: "r5",
    });
    expect(at(AMOUNT, "3400", "5")).toMatchObject({ kind: "cell", value: 2700 });
  });

  it("ما دون المحور below، وما فوقه above، والكسور برمزها، والدقة الزائدة undefined_in_version", () => {
    expect(at(AMOUNT, 3400, 0)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
    // 10 معالين آخر صف (10 × 540)، و11 أول عدد خارجه.
    expect(at(AMOUNT, 3400, 10)).toMatchObject({ kind: "cell", value: 5400, countIndex: 9 });
    expect(at(SAVING, 3400, 10)).toMatchObject({ kind: "cell", value: 0, countIndex: 8 });
    expect(at(AMOUNT, 3400, 11)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "estimate_unapproved",
      axis: "count",
    });
    expect(at(SAVING, 3400, 11)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
    expect(at(SAVING, 3400, 1)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
    expect(at(AMOUNT, 9600.01, 6)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "income",
      decisionCode: "band-income-ceiling",
    });
    expect(at(AMOUNT, 9601, 6)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "committee_determined",
      axis: "income",
    });
    expect(at(AMOUNT, 9600.005, 6)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "income",
    });
    expect(at(AMOUNT, 3400, 2.5)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "count",
    });
    expect(at(AMOUNT, -1, 6)).toEqual({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "income",
    });
    expect(at(AMOUNT, "نص", 6)).toMatchObject({
      kind: "out_of_domain",
      outOfDomain: "undefined_in_version",
      axis: "income",
    });
  });

  it("countOverride يحل محل حقل العدد (مفهوم الأولاد)", () => {
    expect(lookupTable(AMOUNT, { monthlyIncome: 3400, dependents: 5 }, 3)).toMatchObject({
      kind: "cell",
      value: 1620,
      countIndex: 2,
    });
  });
});

describe("المبلغ والتصنيف من جداول النسخة المقيَّمة وحدها", () => {
  it("tables فارغة: لا مبلغ ولا تصنيف", () => {
    expect(
      nafaqaAmountOutput(
        [],
        { higherTierAbove: 1200, multiplierConcept: "dependents" },
        { monthlyIncome: 3400, dependents: 5 },
        null
      )
    ).toBeNull();
    expect(rentClassificationOutput([], { monthlyIncome: 3400, dependents: 5 })).toBeNull();
    expect(rentClassificationOutput([SAVING], { monthlyIncome: 3400, dependents: 5 })).toBeNull();
  });

  it("الخلية المنشورة هي المبلغ ولو خالفت scoringPrograms.ts (لا قراءة منه وقت التقييم)", () => {
    const edited = structuredClone(AMOUNT) as LookupTableV2 & { cells: number[][] };
    edited.cells[4][2] = 2600;
    expect(
      nafaqaAmountOutput(
        [edited],
        { higherTierAbove: 1200, multiplierConcept: "dependents" },
        { monthlyIncome: 3400, dependents: 5 },
        null
      )?.tableAmount
    ).toBe("2600.00");
  });

  it("بيانات ناقصة: لا مخرج (المبلغ لا يُحسب قبل توفر العدد والدخل)", () => {
    expect(
      nafaqaAmountOutput(
        [AMOUNT],
        { higherTierAbove: 1200, multiplierConcept: "dependents" },
        { dependents: 6 },
        null
      )
    ).toBeNull();
    expect(
      nafaqaAmountOutput(
        [AMOUNT],
        { higherTierAbove: 1200, multiplierConcept: "dependents" },
        { monthlyIncome: 3400, dependents: "" },
        null
      )
    ).toBeNull();
    expect(rentClassificationOutput([SAVING, CLASSIFICATION], { monthlyIncome: 3400 })).toBeNull();
  });
});
