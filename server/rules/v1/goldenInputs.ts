/**
 * مدخلات اختبار اللقطة الذهبية لمحرك v1: النتائج المحفوظة في golden.v1.json يجب أن تبقى كما هي تمامًا مهما تغيّر الكود حول المحرك.
 * - القوالب: policyTemplates كلها، وقاعدتان صغيرتان للنفقة والإيجار، وقاعدتان لحالات الحدود.
 * - المدخلات: قيم حدود ثابتة، ثم 200 مدخل من مولّد mulberry32 ببذرة ثابتة.
 */
import type { EligibilityRuleSchema, EvaluationStage } from "./evaluate";

const seedBand = (
  id: string,
  label: string,
  min: number,
  max: number | undefined,
  score: number,
  explanation: string
) => ({
  id,
  label,
  min,
  ...(max === undefined ? {} : { max }),
  score,
  explanation,
  effect: { type: "score" as const, message: `تضاف ${score} نقطة وفق هذه الشريحة.` },
});

const SEED_NOTE = "هذه قراءة أولية فقط، والقرار النهائي بعد دراسة الحالة وقرار اللجنة.";

/** قاعدة نفقة صغيرة بشريحتين لكل عامل. */
export const SEED_LOCAL_NAFAQA_RULE: EligibilityRuleSchema = {
  threshold: 65,
  exceptions: [],
  publicDecisionNote: SEED_NOTE,
  factors: [
    {
      id: "income",
      fieldId: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      sourceKey: "local-trial-nafaqa",
      matchPolicy: "unique",
      bands: [
        seedBand(
          "income-low",
          "حتى 2,800 ريال",
          0,
          2800,
          40,
          "الدخل المنخفض يرفع الاحتياج للنفقة الشهرية."
        ),
        seedBand(
          "income-high",
          "2,801 ريال فأكثر",
          2801,
          undefined,
          15,
          "الدخل الأعلى يقلل الاحتياج دون أن يمنعه."
        ),
      ],
    },
    {
      id: "dependents",
      fieldId: "dependents",
      label: "عدد المعالين",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      sourceKey: "local-trial-nafaqa",
      matchPolicy: "unique",
      bands: [
        seedBand("dep-low", "حتى 3 معالين", 0, 3, 10, "أسرة صغيرة نسبيًا."),
        seedBand(
          "dep-high",
          "4 معالين فأكثر",
          4,
          undefined,
          25,
          "كثرة المعالين ترفع الاحتياج الشهري."
        ),
      ],
    },
  ],
};

/** قاعدة إيجار صغيرة بشريحتين لكل عامل. */
export const SEED_LOCAL_RENT_RULE: EligibilityRuleSchema = {
  threshold: 50,
  exceptions: [],
  publicDecisionNote: SEED_NOTE,
  factors: [
    {
      id: "rent-income",
      fieldId: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      sourceKey: "local-trial-rent",
      matchPolicy: "unique",
      bands: [
        seedBand(
          "rent-income-low",
          "حتى 4,000 ريال",
          0,
          4000,
          40,
          "الدخل المنخفض يصعّب سداد الإيجار."
        ),
        seedBand(
          "rent-income-high",
          "4,001 ريال فأكثر",
          4001,
          undefined,
          10,
          "الدخل الأعلى يقلل الحاجة لدعم الإيجار."
        ),
      ],
    },
    {
      id: "rent-amount",
      fieldId: "rentAmount",
      label: "قيمة الإيجار السنوي",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      sourceKey: "local-trial-rent",
      matchPolicy: "unique",
      bands: [
        seedBand("rent-amount-low", "حتى 12,000 ريال", 0, 12000, 10, "إيجار منخفض نسبيًا."),
        seedBand(
          "rent-amount-high",
          "12,001 ريال فأكثر",
          12001,
          undefined,
          25,
          "إيجار مرتفع يرفع العبء على الأسرة."
        ),
      ],
    },
  ],
};

/** شريحتان بحدود مغلقة، بينهما فجوة للكسور (2,000 إلى 2,001). */
export const GAP_RULE: EligibilityRuleSchema = {
  threshold: 10,
  publicDecisionNote: "",
  factors: [
    {
      id: "income",
      label: "الدخل",
      fieldId: "monthlyIncome",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      bands: [
        { id: "low", label: "0–2,000", min: 0, max: 2000, score: 20, explanation: "دخل محدود." },
        {
          id: "mid",
          label: "2,001–4,000",
          min: 2001,
          max: 4000,
          score: 10,
          explanation: "دخل متوسط.",
        },
      ],
    },
  ],
};

/** قاعدة بحدود غير شاملة واستثناءات بالمعاملات الثلاثة وآثار غير النقاط، لتغطية فروع matchesNumericRange وappliesException. */
export const EDGE_RULE: EligibilityRuleSchema = {
  threshold: 15,
  publicDecisionNote: "ملاحظة عامة.",
  exceptions: [
    {
      id: "lt",
      label: "أقل",
      fieldId: "monthlyIncome",
      operator: "lt",
      value: 100,
      explanation: "دخل أقل من 100.",
    },
    {
      id: "eq",
      label: "يساوي",
      fieldId: "housingOwnership",
      operator: "equals",
      value: "owned",
      explanation: "سكن ملك.",
    },
  ],
  factors: [
    {
      id: "income",
      label: "الدخل",
      fieldId: "monthlyIncome",
      kind: "numeric_band",
      stage: "applicant",
      required: false,
      bands: [
        {
          id: "a",
          label: "أقل من 2",
          max: 2,
          maxInclusive: false,
          score: 20,
          explanation: "أقل من 2.",
        },
        {
          id: "b",
          label: "من 2 إلى 6",
          min: 2,
          max: 6,
          score: 15,
          explanation: "بين 2 و6.",
          effect: { type: "evidence_request", message: "أرفق كشفًا." },
        },
        {
          id: "c",
          label: "أكثر من 6",
          min: 6,
          minInclusive: false,
          max: 5000,
          score: 10,
          explanation: "أكثر من 6.",
          effect: { type: "referral", message: "إحالة." },
        },
        {
          id: "d",
          label: "أكثر من 5000",
          min: 5000,
          minInclusive: false,
          score: 0,
          explanation: "مرتفع.",
          effect: { type: "hard_block", message: "منع." },
        },
      ],
    },
    {
      id: "housing",
      label: "السكن",
      fieldId: "housingOwnership",
      kind: "select",
      stage: "review",
      required: true,
      bands: [
        { id: "rent", label: "إيجار", equals: "rent", score: 10, explanation: "إيجار." },
        { id: "owned", label: "ملك", equals: "owned", score: 0, explanation: "ملك." },
      ],
    },
  ],
};

export const GOLDEN_STAGES: readonly EvaluationStage[] = ["applicant", "review", "committee"];

/** mulberry32: مولّد ثابت البذرة، فلا تختلف المدخلات بين تشغيلين أو جهازين. */
export function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const GOLDEN_SEED = 20261005;

/** حدود معلنة في القوالب تُقرأ بكل قالب. */
export const BOUNDARY_INPUTS: ReadonlyArray<Record<string, unknown>> = [
  {
    monthlyIncome: 2000,
    dependents: 2,
    age: 39,
    housingOwnership: "rent",
    healthStatus: "healthy",
    committeeVote: "unanimous",
    rentAmount: 12000,
  },
  {
    monthlyIncome: 2001,
    dependents: 3,
    age: 40,
    housingOwnership: "installment",
    healthStatus: "chronic",
    committeeVote: "majority",
    rentAmount: 12001,
  },
  {
    monthlyIncome: 2000.5,
    dependents: 5,
    age: 59,
    housingOwnership: "owned",
    healthStatus: "disability",
    committeeVote: "minority",
    rentAmount: 12000.5,
  },
  {
    monthlyIncome: 9600,
    dependents: 6,
    age: 60,
    housingOwnership: "rent",
    healthStatus: "healthy",
    committeeVote: "unanimous",
    rentAmount: 0,
  },
  {
    monthlyIncome: 9600.4,
    dependents: 10,
    age: 66,
    housingOwnership: "rent",
    healthStatus: "healthy",
    committeeVote: "unanimous",
  },
  {
    monthlyIncome: 9601,
    dependents: 0,
    age: 17,
    housingOwnership: "rent",
    healthStatus: "healthy",
    committeeVote: "unanimous",
  },
  { monthlyIncome: 3500, dependents: 6, age: 45, housingOwnership: "rent" },
  {
    monthlyIncome: 1000,
    dependents: 4,
    age: 45,
    housingOwnership: "rent",
    healthStatus: "healthy",
  },
  { monthlyIncome: "3000", dependents: "3", age: "20", housingOwnership: "rent" },
  { monthlyIncome: "   ", dependents: 6, age: 45, housingOwnership: "  " },
  { monthlyIncome: "abc", dependents: Number.NaN, age: null, housingOwnership: "shared" },
  { monthlyIncome: -1, dependents: -1, age: 0, housingOwnership: 1 },
  { monthlyIncome: 1.999, dependents: 2, age: 31 },
  { monthlyIncome: 6, dependents: 6.5, age: 50.5, housingOwnership: "owned" },
  { monthlyIncome: 5000.01, rentAmount: 99999 },
  {},
];

const pick = <T>(random: () => number, values: readonly T[]): T =>
  values[Math.floor(random() * values.length)];

/** 200 مدخل ببذرة ثابتة: أرقام صحيحة وعشرية وسالبة ونصوص وفراغ وقيم غير منشورة، ومفاتيح غائبة أحيانًا. */
export function randomGoldenInputs(
  count = 200,
  seed = GOLDEN_SEED
): Array<Record<string, unknown>> {
  const random = mulberry32(seed);
  const number = (low: number, high: number, decimals: boolean) => {
    const value = low + random() * (high - low);
    return decimals ? Math.round(value * 100) / 100 : Math.round(value);
  };
  const numeric = (low: number, high: number) =>
    pick(random, [
      "int",
      "int",
      "int",
      "decimal",
      "string",
      "blank",
      "absent",
      "garbage",
    ] as const) satisfies string;
  const valueFor = (low: number, high: number): unknown => {
    const kind = numeric(low, high);
    if (kind === "int") return number(low, high, false);
    if (kind === "decimal") return number(low, high, true);
    if (kind === "string") return String(number(low, high, false));
    if (kind === "blank") return "";
    if (kind === "garbage") return pick(random, ["غير معروف", "NaN", null] as const);
    return undefined;
  };
  const inputs: Array<Record<string, unknown>> = [];
  for (let index = 0; index < count; index++) {
    const data: Record<string, unknown> = {
      monthlyIncome: valueFor(-50, 14000),
      dependents: valueFor(-1, 16),
      age: valueFor(10, 95),
      housingOwnership: pick(random, [
        "rent",
        "installment",
        "owned",
        "shared",
        "",
        undefined,
      ] as const),
      healthStatus: pick(random, ["disability", "chronic", "healthy", "other", undefined] as const),
      committeeVote: pick(random, ["unanimous", "majority", "minority", "tie", undefined] as const),
      rentAmount: valueFor(0, 30000),
    };
    for (const key of Object.keys(data)) if (data[key] === undefined) delete data[key];
    inputs.push(data);
  }
  return inputs;
}
