/**
 * إجابات صالحة لحقول البرامج النموذجية (scripts/samples/samplePrograms.ts): قيم تجريبية للتجربة المحلية والاختبارات فقط، وليست بيانات حقيقية.
 * تُكمل بها البذور والاختبارات بياناتها حتى تجتاز الحقول الإلزامية، وما يمرره المستدعي يغلب.
 *
 * لا تُكمل هنا حقول مرحلة المراجعة (يدخلها الباحث) ولا الحقول الاختيارية (مثل القسط السكني وجوال الدائن وتاريخ آخر سداد).
 * رقم الهوية لا قيمة ثابتة له: يمرر كل طلب رقمًا فريدًا، لأن الرقم المشترك يجمع الطلبات في أسرة واحدة.
 */
import type { SampleProduct } from "./samplePrograms";

/** أسرة نموذجية: متزوج يعمل بدخل 3,400 وأربعة معالين، يسكن بالإيجار. */
const COMMON = {
  monthlyIncome: 3400,
  maritalStatus: "married",
  age: 44,
  employment: "employed_full",
  city: "riyadh",
} as const;
/** الإجابات المشتركة في الديون والترميم والعلاج والطوارئ. */
const BASE_ANSWERS = {
  ...COMMON,
  familySize: "size_5_6",
  housingStatus: "rent",
  householdHealthStatus: "healthy",
  socialSecurityBeneficiary: "no",
  governmentAidBeneficiary: "no",
  priorOrgBenefits: ["none"],
} as const;

/** لا دين قائم: يُخفى إجمالي الدين والقسط بشرط الإظهار. */
const NO_EXISTING_DEBT = { debtRepaymentStatus: "no_debt" } as const;

export const SAMPLE_DEMO_ANSWERS: Readonly<
  Record<SampleProduct, Readonly<Record<string, unknown>>>
> = {
  nafaqa: { ...COMMON, dependents: 4, housingOwnership: "rent" },
  rent: { ...COMMON, dependents: 4, householdHealthStatus: "healthy", annualContractRent: 24000 },
  debts: {
    ...BASE_ANSWERS,
    debtType: "consumer_goods",
    debtTotal: 30000,
    debtMonthlyInstallment: 1000,
    creditorCategory: "retailer",
    creditorName: "شركة تقسيط الأجهزة المنزلية",
    debtStartDate: "2023-02-14",
    debtJustification:
      "اشترت الأسرة بالتقسيط ثلاجة وغسالة ومكيفًا بعد انتقالها إلى سكن جديد، وتعثر السداد بعد انخفاض الدخل.",
    requestDescription: "سداد المتبقي من دين الأجهزة المنزلية للدائن مباشرة.",
    requestedAmount: 18000,
  },
  renovation: {
    ...BASE_ANSWERS,
    ...NO_EXISTING_DEBT,
    justification: "تشققت جدران غرفتي النوم وتعطل مكيفان قبل الصيف، والدخل لا يكفي لإصلاحهما.",
    renovationNeeds: [{ id: "flooring_painting" }, { id: "air_conditioners", count: 2 }],
    estimatedValue: 8000,
  },
  health: {
    ...BASE_ANSWERS,
    ...NO_EXISTING_DEBT,
    justification:
      "العلاج غير مغطى بتأمين، وموعده في المستشفى الحكومي بعد أشهر والحالة لا تحتمل الانتظار.",
    conditionCategory: "surgery",
    conditionDescription:
      "الابن الأكبر يحتاج جراحة لإصلاح كسر في الفك بعد حادث، بتقرير طبي من طبيب مختص.",
    estimatedAmount: 15000,
  },
  emergency: {
    ...BASE_ANSWERS,
    ...NO_EXISTING_DEBT,
    justification:
      "احترق المطبخ وتلفت الأجهزة والأثاث، ولا تأمين على المنزل، والدخل لا يكفي لتعويضها.",
    incidentType: "fire",
    incidentDescription:
      "حريق في المطبخ من تماس كهربائي امتد إلى غرفة المعيشة، وتلفت الأجهزة والأثاث.",
    requestedAmount: 10000,
  },
};

/** بيانات الطلب مكتملة بإجابات الحقول الإلزامية الناقصة؛ ما في data يغلب. */
export function completeSampleAnswers(
  product: SampleProduct,
  data: Record<string, unknown> = {}
): Record<string, unknown> {
  return { ...SAMPLE_DEMO_ANSWERS[product], ...data };
}
