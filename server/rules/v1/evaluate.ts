/**
 * مسار v1 للمحرك: منطق v1 منقول من server/rulesEngine.ts بلا أي تعديل في الدلالة. كل نسخة ruleSchema بلا
 * schemaVersion (أو بـ 1) تُقرأ هنا، واصطلاحها legacy_closed دائمًا: [0,1200] و[1201,2400]، و1,200.50 يُحال، و40 سنة تعطي 6.
 * الثبات مثبت باختبار اللقطة الذهبي (golden.v1.test.ts) على golden.v1.json الذي كُتب من المحرك القديم قبل نقله.
 */
export type SupportType = "nafaqa" | "rent" | "emergency" | "marriage" | "other";
import { matchesNumericRange } from "@shared/numericRange";
import { addPoints } from "../points";

export type EvaluationStage = "applicant" | "review" | "committee";

export type CriterionBand = {
  id: string;
  label: string;
  min?: number;
  max?: number;
  minInclusive?: boolean;
  maxInclusive?: boolean;
  equals?: string;
  score: number;
  explanation: string;
  effect?: RuleEffect;
};

export type RuleEffect = {
  type: "score" | "hard_block" | "referral" | "evidence_request";
  message: string;
};

export type CriterionFactor = {
  id: string;
  label: string;
  fieldId: string;
  kind: "numeric_band" | "select";
  stage: EvaluationStage;
  required: boolean;
  bands: CriterionBand[];
  sourceKey?: string;
  matchPolicy?: "unique" | "collect" | "priority";
};

export type ExceptionRule = {
  id: string;
  label: string;
  fieldId: string;
  operator: "gt" | "lt" | "equals";
  value: string | number;
  explanation: string;
};

export type EligibilityRuleSchema = {
  threshold: number;
  factors: CriterionFactor[];
  exceptions?: ExceptionRule[];
  publicDecisionNote: string;
};

export type FactorResult = {
  factorId: string;
  label: string;
  value: unknown;
  score: number | null;
  maxScore: number;
  status: "matched" | "missing" | "unmatched" | "not_applicable";
  explanation: string;
  effectType: RuleEffect["type"];
  effectMessage: string;
};

export type AppliedRuleEffect = {
  factorId: string;
  label: string;
  type: RuleEffect["type"];
  message: string;
};

export type EligibilityEvaluation = {
  outcome: "eligible" | "ineligible" | "needs_review" | "incomplete";
  totalScore: number;
  possibleAdditionalScore: number;
  threshold: number;
  factors: FactorResult[];
  exceptions: string[];
  effects: AppliedRuleEffect[];
  explanation: string;
  isPreliminary: boolean;
};

const includedAtStage = (factorStage: EvaluationStage, stage: EvaluationStage) => {
  const order: Record<EvaluationStage, number> = { applicant: 0, review: 1, committee: 2 };
  return order[factorStage] <= order[stage];
};

const readNumber = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
    return Number(value);
  return null;
};

const matchesBand = (factor: CriterionFactor, value: unknown, band: CriterionBand) => {
  if (factor.kind === "select") return String(value) === band.equals;
  const numericValue = readNumber(value);
  if (numericValue === null) return false;
  return matchesNumericRange(numericValue, band);
};

const appliesException = (data: Record<string, unknown>, exception: ExceptionRule) => {
  const raw = data[exception.fieldId];
  if (exception.operator === "equals") return String(raw) === String(exception.value);
  const value = readNumber(raw);
  const comparison = readNumber(exception.value);
  if (value === null || comparison === null) return false;
  return exception.operator === "gt" ? value > comparison : value < comparison;
};

export function evaluateV1(
  rule: EligibilityRuleSchema,
  data: Record<string, unknown>,
  stage: EvaluationStage = "applicant"
): EligibilityEvaluation {
  if (rule.factors.length === 0) {
    return {
      outcome: "needs_review",
      totalScore: 0,
      possibleAdditionalScore: 0,
      threshold: rule.threshold,
      factors: [],
      exceptions: [],
      effects: [],
      explanation: "لا يحتوي المعيار على عوامل تقييم منشورة، ولذلك لا يمكن إصدار تأهيل آلي.",
      isPreliminary: stage === "applicant",
    };
  }
  const factorResults: FactorResult[] = [];
  let totalScore = 0;
  let possibleAdditionalScore = 0;
  let hasMissingRequired = false;
  const effects: AppliedRuleEffect[] = [];
  let hasHardBlock = false;
  let hasReferral = false;
  let hasEvidenceRequest = false;

  for (const factor of rule.factors) {
    const value = data[factor.fieldId];
    const maxScore = Math.max(...factor.bands.map(band => band.score));
    const included = includedAtStage(factor.stage, stage);

    if (!included) {
      possibleAdditionalScore = addPoints(possibleAdditionalScore, maxScore);
      factorResults.push({
        factorId: factor.id,
        label: factor.label,
        value: null,
        score: null,
        maxScore,
        status: "not_applicable",
        explanation: "يُستكمل هذا العامل في مرحلة التحقق أو التصويت الداخلي.",
        effectType: "score",
        effectMessage: "لا يطبق الأثر قبل الوصول إلى مرحلته المسؤولة.",
      });
      continue;
    }

    const isEmpty =
      value === undefined || value === null || (typeof value === "string" && value.trim() === "");
    // القيمة الرقمية غير المقروءة (نص أو NaN) معلومة ناقصة تحتاج تصحيحًا، لا قيمة خارج الشرائح.
    const isUnreadable = !isEmpty && factor.kind === "numeric_band" && readNumber(value) === null;
    if (isEmpty || isUnreadable) {
      if (factor.required) hasMissingRequired = true;
      factorResults.push({
        factorId: factor.id,
        label: factor.label,
        value,
        score: null,
        maxScore,
        status: "missing",
        explanation: isUnreadable
          ? "القيمة المدخلة ليست رقمًا مقروءًا؛ تُعامل معلومة ناقصة حتى تُصحح."
          : factor.required
            ? "هذه المعلومة مطلوبة لإكمال التقييم."
            : "لم تُدخل هذه المعلومة بعد.",
        effectType: "score",
        effectMessage: "لا يطبق أثر قبل توفر القيمة المطلوبة.",
      });
      continue;
    }

    const matched = factor.bands.find(band => matchesBand(factor, value, band));
    if (!matched) {
      // القيمة المدخلة خارج كل الشرائح ليست نقصًا ولا تُقرّب لأقرب شريحة؛ تُرصد وتُحال إحالة معتمدة.
      const unmatchedMessage =
        "القيمة المدخلة تقع خارج الشرائح المنشورة لهذا العامل؛ لا تُقرّب إلى أقرب شريحة ولا تُحتسب لها نقاط، وتحتاج إحالة معتمدة قبل أي قرار.";
      hasReferral = true;
      effects.push({
        factorId: factor.id,
        label: factor.label,
        type: "referral",
        message: unmatchedMessage,
      });
      factorResults.push({
        factorId: factor.id,
        label: factor.label,
        value,
        score: null,
        maxScore,
        status: "unmatched",
        explanation: "القيمة خارج الشرائح المنشورة وتحتاج إحالة معتمدة دون تقريب.",
        effectType: "referral",
        effectMessage: unmatchedMessage,
      });
      continue;
    }

    const effect = matched.effect ?? { type: "score" as const, message: matched.explanation };
    if (effect.type === "score") totalScore = addPoints(totalScore, matched.score);
    if (effect.type === "hard_block") hasHardBlock = true;
    if (effect.type === "referral") hasReferral = true;
    if (effect.type === "evidence_request") hasEvidenceRequest = true;
    effects.push({
      factorId: factor.id,
      label: factor.label,
      type: effect.type,
      message: effect.message,
    });
    factorResults.push({
      factorId: factor.id,
      label: factor.label,
      value,
      score: effect.type === "score" ? matched.score : 0,
      maxScore,
      status: "matched",
      explanation: matched.explanation,
      effectType: effect.type,
      effectMessage: effect.message,
    });
  }

  const exceptions = (rule.exceptions ?? [])
    .filter(exception => appliesException(data, exception))
    .map(exception => exception.explanation);
  let outcome: EligibilityEvaluation["outcome"];
  if (hasMissingRequired || hasEvidenceRequest) outcome = "incomplete";
  else if (hasHardBlock) outcome = "ineligible";
  else if (exceptions.length > 0 || hasReferral) outcome = "needs_review";
  else if ((stage === "applicant" || stage === "review") && possibleAdditionalScore > 0)
    outcome = "needs_review";
  else if (totalScore >= rule.threshold) outcome = "eligible";
  else outcome = "ineligible";

  const resultLabel: Record<EligibilityEvaluation["outcome"], string> = {
    eligible: "تبدو البيانات مستوفية للحد الحسابي وفق المعيار المنشور.",
    ineligible: "لا تبلغ البيانات المدخلة الحد الحسابي للمعيار المنشور.",
    needs_review: "النتيجة تحتاج تحققًا أو استكمال مرحلة داخلية قبل إصدار أي قرار.",
    incomplete: "لا يمكن إصدار تأهيل مبدئي قبل استكمال البيانات المطلوبة.",
  };

  return {
    outcome,
    totalScore,
    possibleAdditionalScore,
    threshold: rule.threshold,
    factors: factorResults,
    exceptions,
    effects,
    explanation: `${resultLabel[outcome]} ${rule.publicDecisionNote}`.trim(),
    isPreliminary: stage === "applicant",
  };
}
