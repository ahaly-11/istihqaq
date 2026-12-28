/**
 * قوالب v1 (شرائح مغلقة الحدين). يقرؤها محرك v1 وحده، وتبقى لإثبات أن نتائجه ثابتة. القوالب التي تُبنى منها البرامج الجديدة هي قوالب v2
 * من shared/fixtures/programs/scoringPrograms.ts.
 */
import type { EligibilityRuleSchema, SupportType } from "./evaluate";

/** شريحة مغلقة الحدين [min, max]، أو مفتوحة النهاية بلا max. */
const closedBand = (
  id: string,
  subject: string,
  label: string,
  min: number,
  max: number | undefined,
  score: number
) => ({
  id,
  label,
  min,
  ...(max === undefined ? {} : { max }),
  score,
  explanation: `${subject} ${label}: ${score} نقطة.`,
});

const incomeBands = (scores: readonly [number, number, number, number]) => [
  closedBand("income-1", "الدخل الشهري", "من 0 إلى 2,000", 0, 2000, scores[0]),
  closedBand("income-2", "الدخل الشهري", "من 2,001 إلى 5,000", 2001, 5000, scores[1]),
  closedBand("income-3", "الدخل الشهري", "من 5,001 إلى 9,600", 5001, 9600, scores[2]),
  closedBand("income-4", "الدخل الشهري", "أكثر من 9,600", 9601, undefined, scores[3]),
];

const dependentBands = (scores: readonly [number, number, number]) => [
  closedBand("dep-1", "عدد المعالين", "من 1 إلى 2", 1, 2, scores[0]),
  closedBand("dep-2", "عدد المعالين", "من 3 إلى 5", 3, 5, scores[1]),
  closedBand("dep-3", "عدد المعالين", "6 فأكثر", 6, undefined, scores[2]),
];

const ageBands = [
  closedBand("age-1", "العمر", "من 18 إلى 39", 18, 39, 5),
  closedBand("age-2", "العمر", "من 40 إلى 59", 40, 59, 7),
  closedBand("age-3", "العمر", "60 فأكثر", 60, undefined, 10),
];

export const policyTemplates: Record<SupportType, EligibilityRuleSchema> = {
  nafaqa: {
    threshold: 65,
    publicDecisionNote:
      "القرار النهائي يتطلب تحقق المستندات واستكمال التصويت وفق النسخة المعتمدة من المعيار.",
    exceptions: [
      {
        id: "high-income",
        label: "دخل مرتفع",
        fieldId: "monthlyIncome",
        operator: "gt",
        value: 9600,
        explanation: "الدخل أعلى من 9,600؛ لا يحسب مبلغ نفقة تلقائيًا، ويدرسه الباحث أولًا.",
      },
    ],
    factors: [
      {
        id: "income",
        label: "إجمالي الدخل الشهري",
        fieldId: "monthlyIncome",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: incomeBands([25, 20, 10, 5]),
      },
      {
        id: "dependents",
        label: "عدد المعالين",
        fieldId: "dependents",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: dependentBands([5, 10, 15]),
      },
      {
        id: "age",
        label: "عمر المتقدم",
        fieldId: "age",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: ageBands,
      },
      {
        id: "housing",
        label: "ملكية السكن",
        fieldId: "housingOwnership",
        kind: "select",
        stage: "applicant",
        required: true,
        bands: [
          {
            id: "rent",
            label: "إيجار",
            equals: "rent",
            score: 10,
            explanation: "السكن بالإيجار: 10 نقاط.",
          },
          {
            id: "installment",
            label: "مشترى بالتقسيط",
            equals: "installment",
            score: 7,
            explanation: "سكن مشترى بالتقسيط: 7 نقاط.",
          },
          {
            id: "owned",
            label: "ملك",
            equals: "owned",
            score: 0,
            explanation: "السكن ملك: 0 نقطة.",
          },
        ],
      },
      {
        id: "health",
        label: "الحالة الصحية في الأسرة",
        fieldId: "healthStatus",
        kind: "select",
        stage: "review",
        required: true,
        bands: [
          {
            id: "disability",
            label: "إعاقة",
            equals: "disability",
            score: 10,
            explanation: "إعاقة مثبتة: 10 نقاط.",
          },
          {
            id: "chronic",
            label: "مرض مزمن",
            equals: "chronic",
            score: 4,
            explanation: "مرض مزمن مثبت: 4 نقاط.",
          },
          {
            id: "healthy",
            label: "سليم",
            equals: "healthy",
            score: 0,
            explanation: "لا حالة صحية مؤثرة مثبتة: 0 نقطة.",
          },
        ],
      },
      {
        id: "committeeVote",
        label: "تصويت اللجنة",
        fieldId: "committeeVote",
        kind: "select",
        stage: "committee",
        required: true,
        bands: [
          {
            id: "unanimous",
            label: "كامل",
            equals: "unanimous",
            score: 25,
            explanation: "تصويت كامل: 25 نقطة.",
          },
          {
            id: "majority",
            label: "أغلبية",
            equals: "majority",
            score: 12,
            explanation: "تصويت أغلبية أكثر من النصف: 12 نقطة.",
          },
          {
            id: "minority",
            label: "أقل من النصف",
            equals: "minority",
            score: 0,
            explanation: "تصويت أقل من النصف: 0 نقطة.",
          },
        ],
      },
    ],
  },
  rent: {
    threshold: 65,
    publicDecisionNote:
      "النتيجة لا تحدد مبلغ الإيجار أو مدة الصرف؛ يظل ذلك رهن عقد الإيجار والتحقق والقرار الموثق.",
    exceptions: [
      {
        id: "high-income",
        label: "دخل مرتفع",
        fieldId: "monthlyIncome",
        operator: "gt",
        value: 9600,
        explanation: "الدخل أعلى من 9,600؛ لا يُحسب له وفر آليًا، ويدرسه الباحث أولًا.",
      },
    ],
    factors: [
      {
        id: "income",
        label: "إجمالي الدخل الشهري",
        fieldId: "monthlyIncome",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: incomeBands([40, 30, 20, 10]),
      },
      {
        id: "dependents",
        label: "عدد المعالين",
        fieldId: "dependents",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: dependentBands([10, 15, 20]),
      },
      {
        id: "age",
        label: "عمر المتقدم",
        fieldId: "age",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        bands: ageBands,
      },
      {
        id: "committeeVote",
        label: "تصويت اللجنة",
        fieldId: "committeeVote",
        kind: "select",
        stage: "committee",
        required: true,
        bands: [
          {
            id: "unanimous",
            label: "كامل",
            equals: "unanimous",
            score: 25,
            explanation: "تصويت كامل: 25 نقطة.",
          },
          {
            id: "majority",
            label: "أغلبية",
            equals: "majority",
            score: 12,
            explanation: "تصويت أغلبية أكثر من النصف: 12 نقطة.",
          },
          {
            id: "minority",
            label: "أقل من النصف",
            equals: "minority",
            score: 0,
            explanation: "تصويت أقل من النصف: 0 نقطة.",
          },
        ],
      },
    ],
  },
  emergency: {
    threshold: 0,
    publicDecisionNote:
      "لم ينشر المسؤول معيارًا نهائيًا للطوارئ بعد؛ تعرض الحالة للمراجعة دون قرار آلي.",
    factors: [],
  },
  marriage: {
    threshold: 0,
    publicDecisionNote:
      "لم ينشر المسؤول معيارًا نهائيًا للزواج بعد؛ تعرض الحالة للمراجعة دون قرار آلي.",
    factors: [],
  },
  other: {
    threshold: 0,
    publicDecisionNote:
      "لم ينشر المسؤول معيارًا نهائيًا لهذا النوع بعد؛ تعرض الحالة للمراجعة دون قرار آلي.",
    factors: [],
  },
};
