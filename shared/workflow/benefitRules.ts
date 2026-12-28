/**
 * قيم قاعدة المنفعة المشتركة.
 * يستوردها drizzle/schema.ts لأعمدة benefit_rules (الهجرة 0021 توسّع benefitType وrecipientType)، والخادم والواجهة
 * معًا.
 */

export const BENEFIT_RULE_TYPES = [
  "fixed",
  "percentage",
  "caseworker_proposal",
  "table_lookup",
  "classification_conditional",
  "committee_amount_within_cap",
  "gap_after_insurance",
] as const;
export type BenefitRuleType = (typeof BENEFIT_RULE_TYPES)[number];
export const BENEFIT_RECIPIENT_TYPES = [
  "applicant",
  "landlord",
  "service_provider",
  "committee_designated",
  "creditor",
] as const;
export type BenefitRecipientType = (typeof BENEFIT_RECIPIENT_TYPES)[number];
/** فترة المبلغ المعتمد: شهري أو سنوي أو دفعة واحدة. */
export const BENEFIT_PERIODS = ["monthly", "annual", "one_time"] as const;
export type BenefitPeriod = (typeof BENEFIT_PERIODS)[number];
/** «نصف» = 0.5 × min(العقد، السقف) افتراضًا معتمدًا، والبديل معامل. */
export const HALF_ORDERS = ["half_of_min", "min_of_half"] as const;
export type HalfOrder = (typeof HALF_ORDERS)[number];
export const DEFAULT_HALF_ORDER: HalfOrder = "half_of_min";
/** عنوان الجدول «عدد المعالين»، وقاعدة المصدر «الأولاد». */
export const MULTIPLIER_CONCEPTS = ["dependents", "children"] as const;
export type MultiplierConcept = (typeof MULTIPLIER_CONCEPTS)[number];
/** formulaSchema المحفوظ في benefit_rules (يكتبه مسار إعداد قاعدة المنفعة). halfOrder لنمط الإيجار وحده. */
export type BenefitFormulaSchema = {
  kind: BenefitRuleType;
  sourceFieldKey: string | null;
  recipientType: BenefitRecipientType;
  recipientVerificationRequired: boolean;
  dualApprovalRequired: boolean;
  halfOrder?: HalfOrder;
};
/** «كامل» = العقد حتى السقف، و«نصف» = 50%، و«لا يستحق» = 0. */
export const RENT_CLASSIFICATION_FACTOR = { full: 1, half: 0.5, not_eligible: 0 } as const;

export type AmountApprovalTier = "standard" | "higher";
/** حد أدنى معلن في النسخة (amountPolicy.minimumAmount): رقم محدود، وإلا null (لا حد). */
const declaredMinimum = (minimumAmount: number | null | undefined): number | null =>
  typeof minimumAmount === "number" && Number.isFinite(minimumAmount) ? minimumAmount : null;
/**
 * مستوى اعتماد مبلغ نفقة. الدالة الواحدة لمخرج الجدول (للعرض) وللمبلغ المقترح (في T23
 * وهو الملزم) ولقراءة الاقتراح (getForApplication). تعيد معه minimumPending: هل يبقى بند السجل nafaqa-minimum-amount (حد النفقة) معلقًا على المبلغ.
 *  - نسخة تعلن حدًا أدنى (minimumAmount): المسألة محسومة فلا nafaqa-minimum-amount (minimumPending = false). المستوى higher فوق higherTierAbove إن أُعلن، وإلا
 *    standard. وما دون الحد لا يُعتمد أصلًا (belowAmountMinimum)، لا مستوى له.
 *  - بلا حد أدنى (نسخة أقدم): فوق العتبة higher، وعندها standard، ودونها standard مع minimumPending. والعتبة null: standard مع minimumPending لكل مبلغ.
 */
export function amountApprovalTier(
  amount: number,
  higherTierAbove: number | null,
  minimumAmount?: number | null
): { approvalTier: AmountApprovalTier; minimumPending: boolean } {
  const higher =
    higherTierAbove !== null && Number.isFinite(higherTierAbove) && amount > higherTierAbove;
  if (declaredMinimum(minimumAmount) !== null)
    return { approvalTier: higher ? "higher" : "standard", minimumPending: false };
  if (higherTierAbove === null || !Number.isFinite(higherTierAbove))
    return { approvalTier: "standard", minimumPending: true };
  if (higher) return { approvalTier: "higher", minimumPending: false };
  return { approvalTier: "standard", minimumPending: amount < higherTierAbove };
}
/** مبلغ نفقة دون الحد الأدنى المعلن في النسخة لا يُعتمد، فلا تستحق الأسرة النفقة. بلا حد: false. */
export function belowAmountMinimum(
  amount: number,
  minimumAmount: number | null | undefined
): boolean {
  const minimum = declaredMinimum(minimumAmount);
  return minimum !== null && Number.isFinite(amount) && amount < minimum;
}
