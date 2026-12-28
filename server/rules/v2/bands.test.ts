import { describe, expect, it } from "vitest";
import { continuousGap, halfOpenRangesOverlap } from "@shared/numericRange";
import {
  DEPENDENT_POINTS,
  INCOME_POINTS,
  NAFAQA_AMOUNT_TABLE,
  NAFAQA_PER_PERSON,
  RENT_CLASSIFICATION_EXCEPTIONS,
  RENT_INCOME_BANDS,
  RENT_NEED_BY_COUNT,
  RENT_SAVING_TABLE,
  SCORING_PROGRAM_CELL_COUNT,
  VOTE_POINTS,
} from "@shared/fixtures/programs/scoringPrograms";
import { VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import {
  encodeHalfOpenBands,
  findHalfOpenBands,
  scoringProgramAgeBands,
  scoringProgramDependentBands,
  scoringProgramIncomeBands,
  type WrittenBandSpec,
} from "./bands";
import type { BandV2 } from "./evaluate";

const ranges = (bands: readonly BandV2[]) =>
  bands.map(band => [band.min ?? null, band.max ?? null]);
const contiguous = (bands: readonly BandV2[]) =>
  bands.every(
    (band, index) =>
      index === 0 ||
      (!continuousGap(bands[index - 1], band) && !halfOpenRangesOverlap(bands[index - 1], band))
  );

describe("ترميز band-boundaries للشرائح كما كُتبت في الجدول", () => {
  it("الدخل: خمس شرائح ثم الكسور [9600.01, 9601) ثم [9601, ∞)، بلا فجوة ولا تداخل", () => {
    const bands = scoringProgramIncomeBands("nafaqa");
    expect(ranges(bands)).toEqual([
      [0, 1401],
      [1401, 3201],
      [3201, 5601],
      [5601, 8001],
      [8001, 9600.01],
      [9600.01, 9601],
      [9601, null],
    ]);
    expect(contiguous(bands)).toBe(true);
    expect(
      bands.map(
        band =>
          band.effects
            .filter(effect => effect.type === "score")
            .map(effect => (effect as { points: number }).points)[0] ?? null
      )
    ).toEqual([24, 20, 15, 12, 10, null, 5]);
    expect(
      scoringProgramIncomeBands("rent").map(band =>
        band.effects.find(effect => effect.type === "score")
      )
    ).toEqual(
      [38, 35, 30, 25, 15, undefined, 10].map(points =>
        points === undefined ? undefined : { type: "score", points }
      )
    );
    expect(bands[5].effects).toEqual(
      expect.arrayContaining([{ type: "decision_required", code: "band-income-ceiling" }])
    );
  });

  it("المعالون: [0,1) صريحة، ثم النفقة [1,3) [3,5) [5,8) [8,11) [11,∞)، والإيجار [1,2) [2,4) [4,7) [7,11) [11,∞)", () => {
    const nafaqa = scoringProgramDependentBands("nafaqa");
    expect(ranges(nafaqa)).toEqual([
      [0, 1],
      [1, 3],
      [3, 5],
      [5, 8],
      [8, 11],
      [11, null],
    ]);
    expect(nafaqa.slice(1).map(band => band.effects)).toEqual(
      [5, 10, 15, 21, 21].map(points => [{ type: "score", points }])
    );
    const rent = scoringProgramDependentBands("rent");
    expect(ranges(rent)).toEqual([
      [0, 1],
      [1, 2],
      [2, 4],
      [4, 7],
      [7, 11],
      [11, null],
    ]);
    expect(rent.slice(1).map(band => band.effects)).toEqual(
      [10, 15, 20, 27, 27].map(points => [{ type: "score", points }])
    );
    expect(contiguous(nafaqa) && contiguous(rent)).toBe(true);
    for (const [product, bands] of [
      ["nafaqa", nafaqa],
      ["rent", rent],
    ] as const)
      for (let count = 1; count <= 10; count++) {
        const [band] = findHalfOpenBands(bands, count);
        expect(band.effects[0], `${product} ${count}`).toEqual({
          type: "score",
          points: DEPENDENT_POINTS[product].byCount[count - 1],
        });
      }
    // حدا الشريحة الأخيرة باليد: 10 معالين في صف الجدول، و11 أول عدد بعده.
    for (const [bands, points] of [
      [nafaqa, 21],
      [rent, 27],
    ] as const) {
      expect(findHalfOpenBands(bands, 10)).toMatchObject([
        { id: "dep-4", effects: [{ type: "score", points }] },
      ]);
      expect(findHalfOpenBands(bands, 11)).toMatchObject([
        { id: "dep-5", effects: [{ type: "score", points }] },
      ]);
    }
  });

  it("العمر: [0,18) صريحة، ثم [18,30) [30,45) [45,65) [65,∞) بنقاط 4 و6 و8 و10", () => {
    const bands = scoringProgramAgeBands();
    expect(ranges(bands)).toEqual([
      [0, 18],
      [18, 30],
      [30, 45],
      [45, 65],
      [65, null],
    ]);
    expect(bands.slice(1).map(band => band.effects)).toEqual(
      [4, 6, 8, 10].map(points => [{ type: "score", points }])
    );
    expect(bands[0].effects).toEqual(
      expect.arrayContaining([{ type: "decision_required", code: "band-minimum-age" }])
    );
  });

  it("المرمِّز يرفض ترتيبًا غير تصاعدي، وفجوة كسور بلا أثر معلن", () => {
    const row = (writtenMin: number, extra: Partial<WrittenBandSpec> = {}): WrittenBandSpec => ({
      id: `r${writtenMin}`,
      writtenMin,
      writtenMax: null,
      labelAr: String(writtenMin),
      effects: [{ type: "score", points: 1 }],
      ...extra,
    });
    expect(() => encodeHalfOpenBands([row(10), row(5)], { precision: 0 })).toThrow("تصاعدية");
    expect(() =>
      encodeHalfOpenBands([row(0), row(101, { moreThan: 100 })], { precision: 2 })
    ).toThrow("أعلن أثرها");
    expect(
      ranges(encodeHalfOpenBands([row(0), row(101, { moreThan: 100 })], { precision: 0 }))
    ).toEqual([
      [0, 101],
      [101, null],
    ]);
  });
});

describe("جداول scoringPrograms.ts تطابق الصيغ خلية خلية", () => {
  it("النفقة: 70 خلية = العدد × مبلغ الفرد (n1..n7)، وأمثلة بالحساب اليدوي (2,700 و1,500 و1,100)", () => {
    let cells = 0;
    NAFAQA_AMOUNT_TABLE.forEach((row, index) =>
      row.forEach((cell, column) => {
        cells++;
        expect(cell, `${index + 1}×${NAFAQA_PER_PERSON[column].code}`).toBe(
          (index + 1) * NAFAQA_PER_PERSON[column].perPerson
        );
      })
    );
    expect(cells).toBe(70);
    expect(SCORING_PROGRAM_CELL_COUNT.nafaqa).toBe(70);
    expect(NAFAQA_PER_PERSON.map(band => band.perPerson)).toEqual([
      800, 680, 540, 420, 300, 220, 140,
    ]);
    // 5 معالين مع n3 (مبلغ الفرد 540): 5 × 540 = 2,700؛ ومع n5 (300): 5 × 300 = 1,500؛ ومع n6 (220): 5 × 220 = 1,100.
    expect(NAFAQA_AMOUNT_TABLE[4][2]).toBe(2700);
    expect(NAFAQA_AMOUNT_TABLE[4][4]).toBe(1500);
    expect(NAFAQA_AMOUNT_TABLE[4][5]).toBe(1100);
  });

  it("الإيجار: 45 خلية = max(0, سقف الشريحة − الاحتياج)، والتصنيف «كامل» عدا ست خلايا", () => {
    let cells = 0;
    RENT_SAVING_TABLE.forEach((row, index) =>
      row.forEach((cell, column) => {
        cells++;
        expect(cell).toBe(
          Math.max(0, RENT_INCOME_BANDS[column].ceiling - RENT_NEED_BY_COUNT[index + 2])
        );
      })
    );
    expect(cells).toBe(45);
    expect(SCORING_PROGRAM_CELL_COUNT.rent).toBe(45);
    // آخر عدد في الفئة الأولى: 5 × 1,400 + 1,000 = 8,000؛ وأول عدد في الثانية: 6 × 1,000 + 2,800 = 8,800. فلا يهبط الاحتياج بينهما.
    expect(RENT_NEED_BY_COUNT[5]).toBe(8000);
    expect(RENT_NEED_BY_COUNT[6]).toBe(8800);
    // معالان مع r4: 8,400 − 3,800 = 4,600؛ و3 مع r3: 6,800 − 5,200 = 1,600؛ و6 مع r5: 9,600 − 8,800 = 800.
    expect(RENT_SAVING_TABLE[0][3]).toBe(4600);
    expect(RENT_SAVING_TABLE[1][2]).toBe(1600);
    expect(RENT_SAVING_TABLE[4][4]).toBe(800);
    expect(RENT_CLASSIFICATION_EXCEPTIONS).toHaveLength(6);
  });

  it("الدخل ست شرائح مكتوبة، ونقاط التصويت 25 و12 و0 تطابق VOTE_SCORE_MAPPING", () => {
    expect(INCOME_POINTS).toHaveLength(6);
    expect(VOTE_POINTS).toEqual({ unanimous: 25, majority: 12, minority: 0 });
    expect(VOTE_POINTS).toEqual(VOTE_SCORE_MAPPING);
  });
});
