/**
 * أرقام برنامجي النفقة والإيجار النموذجيين: جداول النقاط، وجدول مبلغ النفقة، وجدول الإيجار.
 * الأرقام أمثلة وُضعت لتجربة المنصة، وليست سياسة جهة بعينها، والجهة تعدّلها في محرر البرنامج.
 *
 * منه تُبنى قوالب v2 واختباراتها، فلا يُكتب رقم منها في مكان ثانٍ. تُكتب الشريحة هنا بحديها كما تُقرأ («من 1,401 إلى 3,200»)،
 * ويشتق منها server/rules/v2/bands.ts الشكل الذي يحسب به المحرك: من الحد الأدنى إلى ما قبل بداية الشريحة التالية.
 *
 * مفاتيح المصدر تُبنى في scripts/ops/templateData.ts: tpl.income.<رقم>، وtpl.age.<رقم>، وtpl.dependents.<عدد>، وtpl.dependents.more،
 * وtpl.vote، وtpl.housing، وtpl.health.status، وtpl.nafaqa.amount، وtpl.nafaqa.perPerson، وtpl.rent.saving، وtpl.rent.classification.
 */

/** شريحة مكتوبة: «من A إلى B» (writtenMax = B)، أو مفتوحة النهاية «أكثر من X» (moreThan = X، وwrittenMax = null). */
export type WrittenRange = {
  writtenMin: number;
  writtenMax: number | null;
  moreThan?: number;
  labelAr: string;
};

// ── نقاط الدخل ───────────────────────────────────────────────────────────────────────────────

export type IncomePointsRow = WrittenRange & { nafaqa: number; rent: number; studyFirst: boolean };
/** ما زاد على 9,600 يُدرس قبل القرار في البرنامجين (studyFirst). */
export const INCOME_POINTS: readonly IncomePointsRow[] = [
  {
    writtenMin: 0,
    writtenMax: 1400,
    labelAr: "من صفر إلى 1,400",
    nafaqa: 24,
    rent: 38,
    studyFirst: false,
  },
  {
    writtenMin: 1401,
    writtenMax: 3200,
    labelAr: "من 1,401 إلى 3,200",
    nafaqa: 20,
    rent: 35,
    studyFirst: false,
  },
  {
    writtenMin: 3201,
    writtenMax: 5600,
    labelAr: "من 3,201 إلى 5,600",
    nafaqa: 15,
    rent: 30,
    studyFirst: false,
  },
  {
    writtenMin: 5601,
    writtenMax: 8000,
    labelAr: "من 5,601 إلى 8,000",
    nafaqa: 12,
    rent: 25,
    studyFirst: false,
  },
  {
    writtenMin: 8001,
    writtenMax: 9600,
    labelAr: "من 8,001 إلى 9,600",
    nafaqa: 10,
    rent: 15,
    studyFirst: false,
  },
  {
    writtenMin: 9601,
    writtenMax: null,
    moreThan: 9600,
    labelAr: "أكثر من 9,600",
    nafaqa: 5,
    rent: 10,
    studyFirst: true,
  },
];

/** دقة حقل الدخل (هللتان): أصغر قيمة «أكثر من 9,600» هي 9,600.01. */
export const INCOME_PRECISION = 2;

// ── نقاط عدد المعالين ────────────────────────────────────────────────────────────────────────

/** نقاط كل عدد من 1 إلى 10 (الفهرس 0 = معال واحد)، ثم moreThanMax لما زاد على 10. */
export const DEPENDENT_POINTS = {
  nafaqa: { byCount: [5, 5, 10, 10, 15, 15, 15, 21, 21, 21], moreThanMax: 21 },
  rent: { byCount: [10, 15, 15, 20, 20, 20, 27, 27, 27, 27], moreThanMax: 27 },
} as const;
/** أكبر عدد معالين له صف مستقل في الجداول. */
export const MAX_DEPENDENTS_ROW = 10;

// ── العمر والتصويت والسكن والصحة ─────────────────────────────────────────────────────────────

export const AGE_POINTS: readonly (WrittenRange & { points: number })[] = [
  { writtenMin: 18, writtenMax: 29, labelAr: "العمر من 18 إلى 29", points: 4 },
  { writtenMin: 30, writtenMax: 44, labelAr: "العمر من 30 إلى 44", points: 6 },
  { writtenMin: 45, writtenMax: 64, labelAr: "العمر من 45 إلى 64", points: 8 },
  { writtenMin: 65, writtenMax: null, moreThan: 64, labelAr: "العمر 65 فأكثر", points: 10 },
];

/** تصويت اللجنة، مشترك بين البرنامجين، ويطابق VOTE_SCORE_MAPPING في shared/workflow/votePolicy.ts. */
export const VOTE_POINTS = { unanimous: 25, majority: 12, minority: 0 } as const;
/** السكن (النفقة فقط). */
export const HOUSING_POINTS_NAFAQA = { rent: 10, installment: 7, owned: 0 } as const;
/** الصحة (النفقة فقط). وجودها في بيانات الإيجار لا يضيف نقاطًا. */
export const HEALTH_POINTS_NAFAQA = { disability: 10, chronic: 4, healthy: 0 } as const;

/** النقاط المطلوبة للقبول من 100، وأعلى نقاط التصويت. */
export const FINAL_THRESHOLD = 65;
export const MAX_VOTE_POINTS = VOTE_POINTS.unanimous;

// ── مبلغ النفقة ──────────────────────────────────────────────────────────────────────────────

export type NafaqaAmountBand = WrittenRange & { code: string; perPerson: number };
/** المبلغ الشهري للفرد بالريال في كل شريحة دخل (n1..n7). وهي غير شرائح النقاط، وتغطي الدخل من صفر إلى 9,600 بلا فجوة. */
export const NAFAQA_PER_PERSON: readonly NafaqaAmountBand[] = [
  { code: "n1", writtenMin: 0, writtenMax: 1300, labelAr: "من صفر إلى 1,300", perPerson: 800 },
  { code: "n2", writtenMin: 1301, writtenMax: 2900, labelAr: "من 1,301 إلى 2,900", perPerson: 680 },
  { code: "n3", writtenMin: 2901, writtenMax: 4600, labelAr: "من 2,901 إلى 4,600", perPerson: 540 },
  { code: "n4", writtenMin: 4601, writtenMax: 6100, labelAr: "من 4,601 إلى 6,100", perPerson: 420 },
  { code: "n5", writtenMin: 6101, writtenMax: 7400, labelAr: "من 6,101 إلى 7,400", perPerson: 300 },
  { code: "n6", writtenMin: 7401, writtenMax: 8700, labelAr: "من 7,401 إلى 8,700", perPerson: 220 },
  { code: "n7", writtenMin: 8701, writtenMax: 9600, labelAr: "من 8,701 إلى 9,600", perPerson: 140 },
];

/** جدول النفقة: الصف = عدد المعالين من 1 إلى 10، والعمود = n1..n7. الخلية = العدد × مبلغ الفرد (3 معالين في n3: 3 × 540 = 1,620). */
export const NAFAQA_AMOUNT_TABLE: readonly (readonly number[])[] = [
  [800, 680, 540, 420, 300, 220, 140],
  [1600, 1360, 1080, 840, 600, 440, 280],
  [2400, 2040, 1620, 1260, 900, 660, 420],
  [3200, 2720, 2160, 1680, 1200, 880, 560],
  [4000, 3400, 2700, 2100, 1500, 1100, 700],
  [4800, 4080, 3240, 2520, 1800, 1320, 840],
  [5600, 4760, 3780, 2940, 2100, 1540, 980],
  [6400, 5440, 4320, 3360, 2400, 1760, 1120],
  [7200, 6120, 4860, 3780, 2700, 1980, 1260],
  [8000, 6800, 5400, 4200, 3000, 2200, 1400],
];
export const NAFAQA_TABLE_COUNTS = { min: 1, max: MAX_DEPENDENTS_ROW } as const;
/**
 * أقل نفقة تُصرف. إذا كان المبلغ المحسوب أقل منها فالأسرة لا تستحق النفقة، ولا يُرفع المبلغ إليها. تُحفظ في النسخة
 * (amountPolicy.minimumAmount) لا في الجدول.
 */
export const NAFAQA_MINIMUM_AMOUNT = 1200;

// ── احتياج الأسرة ووفر الإيجار ───────────────────────────────────────────────────────────────

/** شرائح دخل جدول الإيجار (r1..r5) وسقف كل منها. */
export const RENT_INCOME_BANDS: readonly (WrittenRange & { code: string; ceiling: number })[] = [
  { code: "r1", writtenMin: 0, writtenMax: 2000, ceiling: 2000, labelAr: "من صفر إلى 2,000" },
  { code: "r2", writtenMin: 2001, writtenMax: 4400, ceiling: 4400, labelAr: "من 2,001 إلى 4,400" },
  { code: "r3", writtenMin: 4401, writtenMax: 6800, ceiling: 6800, labelAr: "من 4,401 إلى 6,800" },
  { code: "r4", writtenMin: 6801, writtenMax: 8400, ceiling: 8400, labelAr: "من 6,801 إلى 8,400" },
  { code: "r5", writtenMin: 8401, writtenMax: 9600, ceiling: 9600, labelAr: "من 8,401 إلى 9,600" },
];

/** ما تحتاجه الأسرة شهريًا لكل عدد معالين من 2 إلى 10. وما خارج ذلك غير معرّف في النسخة. */
export const RENT_NEED_BY_COUNT: Readonly<Record<number, number>> = {
  2: 3800,
  3: 5200,
  4: 6600,
  5: 8000,
  6: 8800,
  7: 9800,
  8: 10800,
  9: 11800,
  10: 12800,
};
export const RENT_TABLE_COUNTS = { min: 2, max: MAX_DEPENDENTS_ROW } as const;
/** احتياج الأسرة = عدد المعالين × مبلغ الفرد + مبلغ ثابت للبيت. والوفر = سقف شريحة الدخل − الاحتياج، ولا يقل عن صفر. */
export const RENT_NEED_FORMULA: ReadonlyArray<{
  fromCount: number;
  toCount: number;
  ratePerPerson: number;
  houseAmount: number;
}> = [
  { fromCount: 2, toCount: 5, ratePerPerson: 1400, houseAmount: 1000 },
  { fromCount: 6, toCount: 10, ratePerPerson: 1000, houseAmount: 2800 },
];

/**
 * الوفر الشهري: الصف = عدد المعالين من 2 إلى 10، والعمود = r1..r5. وليس مبلغ دعم.
 * مثال: احتياج معالَين 2 × 1,400 + 1,000 = 3,800، فالوفر في r4 = 8,400 − 3,800 = 4,600.
 */
export const RENT_SAVING_TABLE: readonly (readonly number[])[] = [
  [0, 600, 3000, 4600, 5800],
  [0, 0, 1600, 3200, 4400],
  [0, 0, 200, 1800, 3000],
  [0, 0, 0, 400, 1600],
  [0, 0, 0, 0, 800],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
];

export type RentClassification = "full" | "half" | "not_eligible";
/**
 * تصنيف كل خلية في الجدول: إيجار كامل، عدا الخلايا الآتية. الوفر من 3,000 إلى أقل من 5,500 يعطي نصف الإيجار، و5,500 فأكثر لا
 * يستحق. والتصنيف يُقرأ من الخلية نفسها، ولا يُحسب من هذه الحدود وقت التقييم.
 */
export const RENT_CLASSIFICATION_EXCEPTIONS: ReadonlyArray<{
  count: number;
  band: string;
  classification: RentClassification;
}> = [
  { count: 2, band: "r3", classification: "half" },
  { count: 2, band: "r4", classification: "half" },
  { count: 2, band: "r5", classification: "not_eligible" },
  { count: 3, band: "r4", classification: "half" },
  { count: 3, band: "r5", classification: "half" },
  { count: 4, band: "r5", classification: "half" },
];

/** عدد خلايا كل جدول. */
export const SCORING_PROGRAM_CELL_COUNT = { nafaqa: 70, rent: 45 } as const;

// ── حالات مرجعية تقرأ هذه الجداول ───────────────────────────────────────────────────────────

/**
 * كل رقم هنا محسوب يدويًا من الجداول أعلاه، لا من ناتج المحرك. نقاط ما قبل التصويت = الدخل + المعالون + العمر، ومعها السكن والصحة
 * في النفقة، ثم 25 نقطة عند الإجماع.
 *  - five-dependents-nafaqa: دخل 3,400 يعطي 15 + 5 معالين 15 + عمر 52 يعطي 8 + إيجار 10 + سليم 0 = 48، ثم 73. والمبلغ 5 × 540 = 2,700.
 *  - five-dependents-disability: الحالة نفسها مع إعاقة 10 = 58، ثم 83.
 *  - five-dependents-rent: دخل 3,400 يعطي 30 + 5 معالين 20 + عمر 8 = 58، ثم 83. والاحتياج 5 × 1,400 + 1,000 = 8,000، والوفر صفر.
 *  - top-income-rent: دخل 9,200 يعطي 15 + معالان 15 + عمر 66 يعطي 10 = 40، ثم 65. والوفر 9,600 − 3,800 = 5,800، فلا يستحق رغم اكتمال النقاط.
 *  - half-rent: دخل 7,600 يعطي 25 + ثلاثة معالين 15 + عمر 8 = 48، ثم 73. والوفر 8,400 − 5,200 = 3,200، أي نصف الإيجار.
 *  - half-rent-elder: دخل 7,900 يعطي 25 + معالان 15 + عمر 71 يعطي 10 = 50، ثم 75. والوفر 4,600، أي نصف الإيجار.
 *  - above-minimum وbelow-minimum: دخل 7,400 (n5) و7,401 (n6): 12 + 5 معالين 15 + عمر 10 + قسط سكن 7 + إعاقة 10 = 54، ثم 79.
 *    المبلغ 5 × 300 = 1,500 فوق أقل نفقة، ثم 5 × 220 = 1,100 تحتها.
 */
export type ReferenceCase = {
  code: string;
  product: "nafaqa" | "rent";
  data: Record<string, unknown>;
  preVote: number;
  afterUnanimous: number;
};
export const REFERENCE_CASES: readonly ReferenceCase[] = [
  {
    code: "five-dependents-nafaqa",
    product: "nafaqa",
    data: {
      monthlyIncome: 3400,
      dependents: 5,
      age: 52,
      housingOwnership: "rent",
      healthStatus: "healthy",
    },
    preVote: 48,
    afterUnanimous: 73,
  },
  {
    code: "five-dependents-disability",
    product: "nafaqa",
    data: {
      monthlyIncome: 3400,
      dependents: 5,
      age: 52,
      housingOwnership: "rent",
      healthStatus: "disability",
    },
    preVote: 58,
    afterUnanimous: 83,
  },
  {
    code: "five-dependents-rent",
    product: "rent",
    data: {
      monthlyIncome: 3400,
      dependents: 5,
      age: 52,
      housingOwnership: "rent",
      healthStatus: "healthy",
    },
    preVote: 58,
    afterUnanimous: 83,
  },
  {
    code: "top-income-rent",
    product: "rent",
    data: { monthlyIncome: 9200, dependents: 2, age: 66 },
    preVote: 40,
    afterUnanimous: 65,
  },
  {
    code: "half-rent",
    product: "rent",
    data: { monthlyIncome: 7600, dependents: 3, age: 47 },
    preVote: 48,
    afterUnanimous: 73,
  },
  {
    code: "half-rent-elder",
    product: "rent",
    data: { monthlyIncome: 7900, dependents: 2, age: 71 },
    preVote: 50,
    afterUnanimous: 75,
  },
  {
    code: "above-minimum",
    product: "nafaqa",
    data: {
      monthlyIncome: 7400,
      dependents: 5,
      age: 68,
      housingOwnership: "installment",
      healthStatus: "disability",
    },
    preVote: 54,
    afterUnanimous: 79,
  },
  {
    code: "below-minimum",
    product: "nafaqa",
    data: {
      monthlyIncome: 7401,
      dependents: 5,
      age: 68,
      housingOwnership: "installment",
      healthStatus: "disability",
    },
    preVote: 54,
    afterUnanimous: 79,
  },
];
