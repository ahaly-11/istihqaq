import {
  amountApprovalTier,
  BENEFIT_RECIPIENT_TYPES,
  DEFAULT_HALF_ORDER,
  RENT_CLASSIFICATION_FACTOR,
  type AmountApprovalTier,
  type BenefitPeriod,
  type BenefitRecipientType,
  type BenefitRuleType,
  type HalfOrder,
} from "@shared/workflow/benefitRules";
import type { AmountPolicyV2 } from "../rules/v2/evaluate";

/**
 * الأنواع السبعة والمستلمون الخمسة (الترحيل 0021). الحساب والتحقق للأنواع الأربعة الجديدة:
 *  - table_lookup: المبلغ من جدول النسخة، والمعروض الأقل بين recommendedAmount والجدولي، والختم من المبلغ المقترح.
 *  - classification_conditional: المعامل × قيمة العقد الموثق (والأقل بينها وبين السقف إن أُعلن سقف، بترتيب النصف).
 *  - committee_amount_within_cap: مبلغ تقرره اللجنة ضمن السقف، والمعروض لا يتجاوز ما صوّتت عليه.
 * - gap_after_insurance: الفارق بعد التأمين لبنود خسارة الحادث.
 * الدوال هنا نقية، ويستعملها benefitProposalPlan (server/domain/benefitApproval.ts) والموجّهان benefits.ts وcriteria.ts.
 */
export type BenefitRuleInput = {
  benefitType: BenefitRuleType;
  fixedAmount?: number | null;
  percentageRate?: number | null;
  sourceFieldKey?: string | null;
  capAmount?: number | null;
  period?: BenefitPeriod | null;
  halfOrder?: HalfOrder | null;
  recipientType?: BenefitRecipientType | null;
  recipientVerificationRequired?: boolean;
  dualApprovalRequired?: boolean;
};

export type BenefitCalculation = {
  calculatedAmount: number | null;
  cappedAmount: number | null;
  capApplied: boolean;
  needsCaseworkerAmount: boolean;
};

/**
 * تقريب الهللة من التمثيل العشري لا الثنائي: 1.005×100 في الثنائي 100.4999…، فكان يُقرّب إلى 1.00 بدل 1.01. الأس العشري يتجنبه،
 * والاحتياط القديم لقيمة بصيغة أسية (رقم صغير جدًا أو كبير جدًا).
 */
const money = (value: number) => {
  const decimal = Number(`${Math.round(Number(`${value}e2`))}e-2`);
  return Number.isFinite(decimal) ? decimal : Math.round(value * 100) / 100;
};
const finite = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export function calculateBenefit(
  rule: BenefitRuleInput,
  policyData: Record<string, unknown>
): BenefitCalculation {
  let calculatedAmount: number | null = null;
  if (rule.benefitType === "fixed") calculatedAmount = Number(rule.fixedAmount ?? NaN);
  if (rule.benefitType === "percentage") {
    const base = Number(policyData[rule.sourceFieldKey ?? ""]);
    calculatedAmount = (base * Number(rule.percentageRate ?? NaN)) / 100;
  }
  const cap = rule.capAmount == null ? null : Number(rule.capAmount);
  if (cap !== null && (!Number.isFinite(cap) || cap < 0)) throw new Error("سقف المنفعة غير صالح.");
  if (calculatedAmount === null)
    return {
      calculatedAmount: null,
      cappedAmount: null,
      capApplied: false,
      needsCaseworkerAmount: true,
    };
  if (!Number.isFinite(calculatedAmount) || calculatedAmount < 0)
    throw new Error("قاعدة المنفعة لا تنتج مبلغًا صالحًا.");
  const rounded = money(calculatedAmount);
  return {
    calculatedAmount: rounded,
    cappedAmount: cap === null ? rounded : money(Math.min(rounded, cap)),
    capApplied: cap !== null && rounded > cap,
    needsCaseworkerAmount: false,
  };
}

export function validateBenefitRule(rule: BenefitRuleInput) {
  if (
    rule.capAmount != null &&
    (!Number.isFinite(Number(rule.capAmount)) || Number(rule.capAmount) < 0)
  )
    return "سقف المنفعة يجب أن يكون رقمًا موجبًا أو صفرًا.";
  if (
    rule.benefitType === "fixed" &&
    (!Number.isFinite(Number(rule.fixedAmount)) || Number(rule.fixedAmount) < 0)
  )
    return "المنفعة الثابتة تحتاج مبلغًا صالحًا.";
  if (
    rule.benefitType === "percentage" &&
    (!Number.isFinite(Number(rule.percentageRate)) ||
      Number(rule.percentageRate) < 0 ||
      !rule.sourceFieldKey)
  )
    return "المنفعة النسبية تحتاج نسبة غير سالبة ومفتاح قيمة أساس.";
  // الأساس قيمة العقد الموثق، كاملة أو نصفها، والسقف اختياري (بلا سقف = قيمة العقد نفسها).
  if (rule.benefitType === "classification_conditional" && !rule.sourceFieldKey)
    return "قاعدة التصنيف المشروط تحتاج مفتاح قيمة العقد الموثق.";
  if (rule.halfOrder != null && rule.benefitType !== "classification_conditional")
    return "ترتيب النصف مع السقف لقاعدة التصنيف المشروط وحدها.";
  // جدول النفقة مبلغ شهري.
  if (rule.benefitType === "table_lookup" && rule.period !== "monthly")
    return "مبلغ النفقة من الجدول شهري؛ اختر الفترة «شهري».";
  if (
    !rule.recipientType ||
    !(BENEFIT_RECIPIENT_TYPES as readonly string[]).includes(rule.recipientType)
  )
    return "اختر نوع المستفيد المتوقع من المنفعة.";
  // ريال الإيجار يُصرف للمؤجر بعد التحقق منه، فلا مستلم غيره لقاعدة التصنيف المشروط.
  if (rule.benefitType === "classification_conditional" && rule.recipientType !== "landlord")
    return "قاعدة التصنيف المشروط للإيجار تُصرف للمؤجر بعد التحقق منه؛ اختر المستفيد «المؤجر».";
  if (rule.recipientVerificationRequired !== true)
    return "يتطلب نطاق الصرف المستقبلي التحقق من جهة الاستلام قبل أي أمر صرف.";
  return null;
}

/**
 * السقف المعروف لا يُتجاوز أبدًا ولا يوجد تجاوز بنص حر.
 * capAmount سقف القاعدة ويُفرض على كل أنواع المنفعة بما فيها الاقتراح اليدوي،
 * وcappedAmount ناتج القاعدة المحسوبة بعد السقف (لا يوجد للاقتراح اليدوي).
 */
export function proposedAmountWithinCap(input: {
  amount: number;
  cappedAmount: number | null;
  capAmount?: number | null;
}) {
  if (!Number.isFinite(input.amount) || input.amount < 0)
    return "المبلغ المقترح يجب أن يكون رقمًا غير سالب.";
  const cap = input.capAmount == null ? null : Number(input.capAmount);
  if (cap !== null && (!Number.isFinite(cap) || cap < 0)) return "سقف المنفعة غير صالح.";
  if (cap !== null && input.amount > cap)
    return `لا يجوز تجاوز سقف المنفعة (${cap.toFixed(2)}) بأي سبب نصي؛ لا يتغير السقف إلا بنسخة سياسة جديدة معتمدة.`;
  if (input.cappedAmount !== null && input.amount > input.cappedAmount)
    return `لا يجوز أن يتجاوز المبلغ المقترح ناتج قاعدة المنفعة بعد السقف (${input.cappedAmount.toFixed(2)}) بأي سبب نصي؛ لا تتغير القاعدة أو السقف إلا بنسخة سياسة جديدة معتمدة.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// الأنواع الأربعة
// ---------------------------------------------------------------------------------------------

/** الأنواع التي يحكم المعروضُ سقفَ اقتراحها (لا ناتج القاعدة بعد السقف): المقترح قد يزيد عن الجدولي بتوصية اللجنة. */
export const PRESENTED_CEILING_BENEFIT_TYPES = [
  "table_lookup",
  "classification_conditional",
  "committee_amount_within_cap",
  "gap_after_insurance",
] as const;
export const usesPresentedCeiling = (benefitType: string): boolean =>
  (PRESENTED_CEILING_BENEFIT_TYPES as readonly string[]).includes(benefitType);

/**
 * ريال الإيجار: المعامل (كامل 1، ونصف 0.5، ولا يستحق 0) مع السقف بترتيب النصف. half_of_min (الافتراض المعتمد)
 * المعامل × الأقل بين العقد والسقف. min_of_half: الأقل بين (المعامل × العقد) والسقف. calculatedAmount = المعامل × العقد قبل السقف.
 * null: لا تصنيف أو لا قيمة عقد صالحة.
 */
export function classificationAmount(input: {
  classification: string | null | undefined;
  sourceValue: unknown;
  capAmount: number | null;
  halfOrder: HalfOrder | null | undefined;
}): { factor: number; calculatedAmount: number; cappedAmount: number; capApplied: boolean } | null {
  const factor =
    input.classification &&
    Object.prototype.hasOwnProperty.call(RENT_CLASSIFICATION_FACTOR, input.classification)
      ? RENT_CLASSIFICATION_FACTOR[input.classification as keyof typeof RENT_CLASSIFICATION_FACTOR]
      : null;
  const contract = finite(input.sourceValue);
  if (factor === null || contract === null || contract < 0) return null;
  const cap =
    input.capAmount === null || !Number.isFinite(input.capAmount) ? null : input.capAmount;
  const calculatedAmount = money(factor * contract);
  const cappedAmount =
    cap === null
      ? calculatedAmount
      : (input.halfOrder ?? DEFAULT_HALF_ORDER) === "min_of_half"
        ? money(Math.min(factor * contract, cap))
        : money(factor * Math.min(contract, cap));
  return { factor, calculatedAmount, cappedAmount, capApplied: cappedAmount < calculatedAmount };
}

type ItemAmounts = {
  itemType: string;
  provenAmount: string | null;
  insuranceCompensation: string | null;
  removedAt: Date | null;
};
/** الفارق بعد التأمين: max(0، Σ المثبت − Σ التعويض) لبنود incident_loss غير المزالة ذات مبلغ مثبت. null: لا بند مثبت. */
export function gapAfterInsurance(items: readonly ItemAmounts[]): number | null {
  const losses = items.filter(
    item =>
      item.itemType === "incident_loss" && !item.removedAt && finite(item.provenAmount) !== null
  );
  if (!losses.length) return null;
  const proven = losses.reduce((sum, item) => sum + (finite(item.provenAmount) ?? 0), 0);
  const insured = losses.reduce((sum, item) => sum + (finite(item.insuranceCompensation) ?? 0), 0);
  return money(Math.max(0, proven - insured));
}

type DecidedItem = {
  decision: string;
  approvedAmount: string | null;
  decidedInRoundId: number | null;
  removedAt: Date | null;
};
/**
 * المعروض لـ committee_amount_within_cap («ضمن السقف» والقاعدة 13): إن وُجدت بنود قررتها جولة القرار الساري
 * (decidedInRoundId = roundId) فالأقل بين مجموع approvedAmount للمعتمد منها والمبلغ الموصى به في الحزمة إن وُجد، وإلا الموصى به.
 */
export function committeePresentedAmount(input: {
  recommendedAmount: string | number | null;
  roundId: number | null;
  items: readonly DecidedItem[];
}): string | null {
  const recommended = finite(input.recommendedAmount);
  const decided =
    input.roundId === null
      ? []
      : input.items.filter(item => !item.removedAt && item.decidedInRoundId === input.roundId);
  if (!decided.length) return recommended === null ? null : recommended.toFixed(2);
  const approved = money(
    decided
      .filter(item => item.decision === "approved")
      .reduce((sum, item) => sum + (finite(item.approvedAmount) ?? 0), 0)
  );
  return (recommended === null ? approved : Math.min(approved, recommended)).toFixed(2);
}

/** معاملات المبلغ في النسخة (ruleSchema.amountPolicy): العتبة رقم أو null، والمضروب أحد المفهومين، والحد الأدنى إن أُعلن. وإلا null. */
export function amountPolicyOf(ruleSchema: unknown): AmountPolicyV2 | null {
  const policy =
    ruleSchema && typeof ruleSchema === "object"
      ? (ruleSchema as { amountPolicy?: unknown }).amountPolicy
      : null;
  if (!policy || typeof policy !== "object") return null;
  const { higherTierAbove, multiplierConcept, minimumAmount } = policy as Record<string, unknown>;
  if (!(
    higherTierAbove === null ||
    (typeof higherTierAbove === "number" && Number.isFinite(higherTierAbove))
  ))
    return null;
  if (!(
    minimumAmount === undefined ||
    minimumAmount === null ||
    (typeof minimumAmount === "number" && Number.isFinite(minimumAmount))
  ))
    return null;
  if (multiplierConcept !== "dependents" && multiplierConcept !== "children") return null;
  return {
    higherTierAbove,
    multiplierConcept,
    ...(typeof minimumAmount === "number" ? { minimumAmount } : {}),
  };
}

/**
 * ما يُختم على الاقتراح في T23: للنفقة الجدولية بمعاملات مبلغ في النسخة، المستوى من المبلغ المقترح
 * [nafaqa-minimum-amount إن كان minimumPending] ثم رموز المخرج، بلا تكرار، ولو كانت مُفرَجًا عنها (T25 يفحصها وقت الاعتماد). المخرج (خلية دون 1,200) يبقى
 * أيًّا كان المقترح («المبلغ الجدولي أقل من 1,200 → يحمل nafaqa-minimum-amount»)، والمعروض لا يتجاوز الخلية أصلًا.
 * والأنواع الجديدة غير الجدولية لا مستوى ولا nafaqa-minimum-amount: المحرك يشتق nafaqa-minimum-amount من جدول مبلغ النسخة أيًّا كان نوع القاعدة، فيُسقط هنا وتبقى رموز المخرج الأخرى.
 * والأنواع الثلاثة القديمة: رموز المخرج كما هي بلا مستوى.
 * والنفقة الجدولية بلا معاملات مبلغ في النسخة: رموز المخرج كما هي بلا مستوى.
 */
const NEW_NON_TABLE_BENEFIT_TYPES: readonly string[] = [
  "classification_conditional",
  "committee_amount_within_cap",
  "gap_after_insurance",
];
export function stampedDecisionCodes(input: {
  benefitType: string;
  proposedAmount: number;
  amountPolicy: AmountPolicyV2 | null;
  outputCodes: readonly string[];
}): { codes: string[]; approvalTier: AmountApprovalTier | null } {
  if (NEW_NON_TABLE_BENEFIT_TYPES.includes(input.benefitType))
    return {
      codes: Array.from(
        new Set(input.outputCodes.filter(code => code !== "nafaqa-minimum-amount"))
      ),
      approvalTier: null,
    };
  if (input.benefitType !== "table_lookup")
    return { codes: Array.from(new Set(input.outputCodes)), approvalTier: null };
  if (!input.amountPolicy)
    return { codes: Array.from(new Set(input.outputCodes)), approvalTier: null };
  const tier = amountApprovalTier(
    input.proposedAmount,
    input.amountPolicy.higherTierAbove,
    input.amountPolicy.minimumAmount
  ); // 1,200
  return {
    codes: Array.from(
      new Set([...(tier.minimumPending ? ["nafaqa-minimum-amount"] : []), ...input.outputCodes])
    ),
    approvalTier: tier.approvalTier,
  };
}

/** مستوى اعتماد اقتراح محفوظ عند القراءة (لا عمود له): بالدالة نفسها، للنفقة الجدولية بمعاملات مبلغ وحدها، وإلا null. */
export function proposalApprovalTier(input: {
  benefitType: string | null | undefined;
  proposedAmount: string | number | null;
  amountPolicy: AmountPolicyV2 | null;
}): AmountApprovalTier | null {
  const amount = finite(input.proposedAmount);
  if (input.benefitType !== "table_lookup" || !input.amountPolicy || amount === null) return null;
  return amountApprovalTier(
    amount,
    input.amountPolicy.higherTierAbove,
    input.amountPolicy.minimumAmount
  ).approvalTier;
}

/** benefit_table_missing (criteria.publish): المنطق المشترك مع المحرر في shared/benefitTables.ts. */
export { benefitTableIssue } from "@shared/benefitTables";
