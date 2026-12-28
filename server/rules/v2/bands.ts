/**
 * ترميز الشرائح المكتوبة «من A إلى B» إلى نصف مفتوح [A, A_التالي)، ومطابقتها، وشرائح لقوالب v2 من الملف
 * المرجعي الواحد shared/fixtures/programs/scoringPrograms.ts. لا يمس مسار v1.
 *
 * قاعدة الترميز:
 *   - min = الحد الأدنى المكتوب للصف، وmax = الحد الأدنى المكتوب للصف التالي.
 *   - «أكثر من X» آخرًا: [X_next, ∞) حيث X_next حدها الأدنى المكتوب. وإن كانت أصغر قيمة «أكثر من X» بدقة الحقل (X + 10^-precision) أقل
 *     من X_next، صارت بينهما شريحة كسور صريحة بأثر إحالة وdecision_required، فلا تُصنَّف صامتة في الشريحة الأدنى (الدخل: [9600.01, 9601)).
 *   - ما قبل أول حد مكتوب (صفر معالين، وما دون 18 سنة) شريحة صريحة بأثرها المعلّق، لا أقرب فئة.
 */
import { matchesHalfOpenRange } from "@shared/numericRange";
import {
  AGE_POINTS,
  DEPENDENT_POINTS,
  INCOME_POINTS,
  INCOME_PRECISION,
  MAX_DEPENDENTS_ROW,
  VOTE_POINTS,
  type WrittenRange,
} from "@shared/fixtures/programs/scoringPrograms";
import type { BandV2, EffectV2 } from "./evaluate";

/** الشرائح الرقمية التي تطابق القيمة بنصف المفتوح. أكثر من واحدة = تداخل (المدقق يمنعه)، فلا يختار المحرك ضمنيًا. */
export function findHalfOpenBands(bands: readonly BandV2[], value: number): BandV2[] {
  return bands.filter(
    band =>
      band.equals === undefined &&
      (band.min !== undefined || band.max !== undefined) &&
      matchesHalfOpenRange(value, band)
  );
}

const DECIMAL_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e([+-]?\d+))?$/i;

/**
 * عدد المنازل العشرية الفعلية للقيمة كما أُدخلت، بلا حساب عائم: للرقم من تمثيله الأقصر الذي يُرجعه (String)، وللنص
 * نصه، مع حذف الأصفار اللاحقة («9600.010» منزلتان) واعتبار الأس. null لنص لا يُقرأ عشريًا (مثل «0x10» الذي يقبله Number).
 */
export function decimalPlaces(value: unknown): number | null {
  const text =
    typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : ""
      : typeof value === "string"
        ? value.trim()
        : "";
  const match = DECIMAL_TEXT.exec(text);
  if (!match) return null;
  const mantissa = text.replace(/e.*$/i, "");
  const dot = mantissa.indexOf(".");
  const fraction = dot < 0 ? "" : mantissa.slice(dot + 1).replace(/0+$/, "");
  return Math.max(0, fraction.length - Number(match[1] ?? 0));
}

export type WrittenBandSpec = WrittenRange & { id: string; effects: EffectV2[] };
export type EncodeOptions = {
  /** دقة الحقل (عدد الخانات العشرية): 2 للدخل، و0 للأعداد والأعمار. */
  precision: number;
  /** شريحة صريحة لما قبل أول حد مكتوب، تبدأ من domainMin (الافتراضي 0). */
  below?: {
    id: string;
    label: string;
    sourceText: string;
    effects: EffectV2[];
    domainMin?: number;
  };
  /** أثر شريحة الكسور بين X + 10^-precision و X_next لصف «أكثر من X». إلزامي إن نشأت الشريحة. */
  fraction?: { id: string; label: string; effects: EffectV2[] };
};

const roundTo = (value: number, precision: number) => Number(value.toFixed(precision));

/** ترميز الشرائح نصف المفتوحة لصفوف مرتبة تصاعديًا. يرمي خطأً صريحًا لترتيب غير تصاعدي أو لشريحة كسور بلا أثر معلن. */
export function encodeHalfOpenBands(
  rows: readonly WrittenBandSpec[],
  options: EncodeOptions
): BandV2[] {
  const bands: BandV2[] = [];
  if (options.below && rows.length) {
    const domainMin = options.below.domainMin ?? 0;
    if (rows[0].writtenMin > domainMin)
      bands.push({
        id: options.below.id,
        label: options.below.label,
        sourceText: options.below.sourceText,
        min: domainMin,
        max: rows[0].writtenMin,
        effects: options.below.effects,
      });
  }
  rows.forEach((row, index) => {
    const next = rows[index + 1];
    if (next && next.writtenMin <= row.writtenMin)
      throw new Error(`صفوف الشرائح غير تصاعدية عند «${next.labelAr}».`);
    let max = next?.writtenMin;
    if (next?.moreThan !== undefined) {
      const smallest = roundTo(next.moreThan + 10 ** -options.precision, options.precision);
      if (smallest < next.writtenMin) {
        if (!options.fraction)
          throw new Error(
            `بين ${next.moreThan} و${next.writtenMin} قيم «${next.labelAr}» بلا شريحة صريحة؛ أعلن أثرها.`
          );
        max = smallest;
      }
    }
    bands.push({
      id: row.id,
      label: row.labelAr,
      sourceText: row.labelAr,
      min: row.writtenMin,
      ...(max === undefined ? {} : { max }),
      effects: row.effects,
    });
    if (
      next?.moreThan !== undefined &&
      max !== undefined &&
      max < next.writtenMin &&
      options.fraction
    ) {
      bands.push({
        id: options.fraction.id,
        label: options.fraction.label,
        sourceText: next.labelAr,
        min: max,
        max: next.writtenMin,
        effects: options.fraction.effects,
      });
    }
  });
  return bands;
}

// ── شرائح (النقاط) لقوالب v2 ────────────────────────────────────────────────────────────

export type ScoringProgramProduct = "nafaqa" | "rent";
const score = (points: number): EffectV2 => ({ type: "score", points });
const STUDY_FIRST: EffectV2 = {
  type: "referral",
  code: "income_above_ceiling",
  message: "الدخل أكثر من 9,600: يدرسه الباحث أولًا، ولا يُحسم آليًا.",
};

/** نقاط الدخل: الشرائح المكتوبة، ثم الكسور [9600.01, 9601) بإحالة بلا نقاط، ثم [9601, ∞) بنقاط وإحالة للدراسة أولًا. */
export function scoringProgramIncomeBands(product: ScoringProgramProduct): BandV2[] {
  const rows: WrittenBandSpec[] = INCOME_POINTS.map((row, index) => ({
    ...row,
    id: `income-${index + 1}`,
    effects: row.studyFirst ? [score(row[product]), STUDY_FIRST] : [score(row[product])],
  }));
  return encodeHalfOpenBands(rows, {
    precision: INCOME_PRECISION,
    fraction: {
      id: "income-ceiling-fraction",
      label: "أكثر من 9,600 وأقل من 9,601",
      effects: [
        {
          type: "referral",
          code: "income_ceiling_fraction",
          message: "دخل بين 9,600 و9,601: نصًّا «أكثر من 9,600»، فلا يُصنَّف في الشريحة الأدنى.",
        },
        { type: "decision_required", code: "band-income-ceiling" },
      ],
    },
  });
}

/** نقاط المعالين: الأعداد المتتالية بالنقاط نفسها تُدمج، وصفر معالين شريحة صريحة، وما زاد على آخر صف [11, ∞) بلا إحالة. */
export function scoringProgramDependentBands(product: ScoringProgramProduct): BandV2[] {
  const { byCount, moreThanMax } = DEPENDENT_POINTS[product];
  const rows: WrittenBandSpec[] = [];
  byCount.forEach((points, index) => {
    const count = index + 1;
    const last = rows[rows.length - 1];
    if (last && (last.effects[0] as { points: number }).points === points) {
      last.writtenMax = count;
      last.labelAr = `من ${last.writtenMin} إلى ${count}`;
    } else
      rows.push({
        id: `dep-${rows.length + 1}`,
        writtenMin: count,
        writtenMax: count,
        labelAr: String(count),
        effects: [score(points)],
      });
  });
  rows.push({
    id: `dep-${rows.length + 1}`,
    writtenMin: MAX_DEPENDENTS_ROW + 1,
    writtenMax: null,
    moreThan: MAX_DEPENDENTS_ROW,
    labelAr: `أكثر من ${MAX_DEPENDENTS_ROW}`,
    effects: [score(moreThanMax)],
  });
  return encodeHalfOpenBands(rows, {
    precision: 0,
    below: {
      id: "dep-0",
      label: "صفر معالين",
      sourceText: "صفر معالين (غير وارد في المصدر)",
      effects: [
        {
          type: "referral",
          code: "zero_dependents",
          message: "صفر معالين: الشريحة غير محددة في المصدر، فتُحال.",
        },
        { type: "decision_required", code: "band-zero-dependents" },
      ],
    },
  });
}

/** العمر: [0, 18) شريحة صريحة بلا نقاط، ثم الشرائح المكتوبة. */
export function scoringProgramAgeBands(): BandV2[] {
  const rows: WrittenBandSpec[] = AGE_POINTS.map((row, index) => ({
    ...row,
    id: `age-${index + 1}`,
    effects: [score(row.points)],
  }));
  return encodeHalfOpenBands(rows, {
    precision: 0,
    below: {
      id: "age-0",
      label: "أقل من 18 سنة",
      sourceText: "أقل من 18 (غير وارد في المصدر)",
      effects: [
        {
          type: "referral",
          code: "age_below_first_band",
          message: "العمر أقل من 18: الشريحة غير محددة في المصدر، فتُحال.",
        },
        { type: "decision_required", code: "band-minimum-age" },
      ],
    },
  });
}

/** تصويت اللجنة: select بالفئات الثلاث المحوَّلة إلى نقاط. */
export function scoringProgramVoteBands(): BandV2[] {
  return [
    {
      id: "unanimous",
      label: "كامل",
      sourceText: "تصويت كامل أعضاء اللجنة",
      equals: "unanimous",
      effects: [score(VOTE_POINTS.unanimous)],
    },
    {
      id: "majority",
      label: "أغلبية",
      sourceText: "تصويت الأغلبية «أكثر من النصف»",
      equals: "majority",
      effects: [score(VOTE_POINTS.majority)],
    },
    {
      id: "minority",
      label: "أقل من النصف",
      sourceText: "تصويت أقل من النصف",
      equals: "minority",
      effects: [score(VOTE_POINTS.minority)],
    },
  ];
}
