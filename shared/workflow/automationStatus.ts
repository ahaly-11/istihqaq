/**
 * حالة الأتمتة لكل منتج. دالة نقية، ويستعملها
 * criteria.automationStatus وقائمة السياسات في /admin. لا تقرأ بيانات طلب: المدخل نسخة السياسة النشطة وقاعدة منفعتها، وحالات
 * بنود السجل (loadDecisionCodeStatuses في server/domain/decisionRegister.ts).
 */
import type { BenefitRuleType } from "./benefitRules";

export const AUTOMATION_STATUSES = ["automated", "partial", "human_study"] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];
export const AUTOMATION_PARTS = ["eligibility", "classification", "amount"] as const;
export type AutomationPart = (typeof AUTOMATION_PARTS)[number];
export type DecisionCodeStatus = "blocking" | "released" | "resolved";

/** رموز بنود السجل الضمنية بنوع قاعدة المنفعة: table_lookup → [nafaqa-minimum-amount, nafaqa-multiplier]، وclassification_conditional → [rent-cap, rent-half-order]. */
export const BENEFIT_TYPE_DECISION_CODES: Readonly<
  Partial<Record<BenefitRuleType, readonly string[]>>
> = {
  table_lookup: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
  classification_conditional: ["rent-cap", "rent-half-order"],
};

/**
 * مجموعة الرموز الحاجبة لحالة الأتمتة: كل رمز بحالة blocking، ورمزا rent-cap وrent-half-order (CLASSIFICATION_DECISION_CODES في benefitApproval.ts) بحالة
 * blocking أو released أيضًا، لأن الإفراج لا يفتح ريال الإيجار والحسم وحده يفتحه (decisionCodeUnresolved).
 */
export function automationBlockingCodes(
  statuses: ReadonlyMap<string, DecisionCodeStatus>
): ReadonlySet<string> {
  const resolveOnly = new Set(BENEFIT_TYPE_DECISION_CODES.classification_conditional ?? []);
  return new Set(
    Array.from(statuses)
      .filter(
        ([code, status]) =>
          status === "blocking" || (status === "released" && resolveOnly.has(code))
      )
      .map(([code]) => code)
  );
}

/** ربط affects بالجزء ونطاقه: amount وclassification ورمز الشريحة factors.* نطاقها «حالة»، وغيرها eligibility بنطاق «منتج». */
function partOf(affect: string): { part: AutomationPart; productWide: boolean } {
  if (affect.startsWith("amount")) return { part: "amount", productWide: false };
  if (affect.startsWith("classification")) return { part: "classification", productWide: false };
  if (affect.startsWith("factors.")) return { part: "eligibility", productWide: false };
  return { part: "eligibility", productWide: true };
}

/**
 * تُحسب حالة الأتمتة من بنود السجل الحاجبة وحدها، من رموز pendingDecisions في النسخة ورموز BENEFIT_TYPE_DECISION_CODES لنوع قاعدتها. ربط affects:
 *   - يبدأ بـ "amount" → amount، وبـ "classification" → classification، ونطاقهما «حالة».
 *   - يبدأ بـ "factors." → eligibility بنطاق «حالة»: رمز شريحة يحيل الطلبات التي تقع فيها وحدها، وغيرها يُؤتمت.
 *   - غير ذلك (مثل "conditions." و"controls." و"eligibility.") → eligibility بنطاق «منتج»: يمس كل طلب في المنتج.
 * human_study: حاجب واحد بنطاق «منتج». partial: حاجب أو أكثر، كلها بنطاق «حالة». automated: لا حاجب.
 * الرمز الضمني لنوع القاعدة يمس المبلغ (ريال النفقة أو الإيجار)، فجزؤه amount بنطاق «حالة». والرموز بترتيب ظهورها الأول بلا تكرار.
 */
export function automationStatusFor(
  input: {
    pendingDecisions: ReadonlyArray<{ code: string; affects: readonly string[] }>;
    benefitType: string | null;
  },
  blockingCodes: ReadonlySet<string>
): {
  status: AutomationStatus;
  blocked: Array<{ code: string; parts: AutomationPart[]; productWide: boolean }>;
} {
  const implicit =
    (input.benefitType
      ? BENEFIT_TYPE_DECISION_CODES[input.benefitType as BenefitRuleType]
      : undefined) ?? [];
  const entries: Array<{ code: string; affects: readonly string[] }> = [
    ...input.pendingDecisions.map(item => ({
      code: item.code,
      affects: Array.isArray(item.affects) ? item.affects : [],
    })),
    ...implicit.map(code => ({ code, affects: ["amount.approved"] })),
  ];
  const byCode = new Map<string, { parts: Set<AutomationPart>; productWide: boolean }>();
  for (const entry of entries) {
    if (!blockingCodes.has(entry.code)) continue;
    const current = byCode.get(entry.code) ?? {
      parts: new Set<AutomationPart>(),
      productWide: false,
    };
    // رمز بلا affects لا يُعرف جزؤه، فيُعد بنطاق «منتج» (التصرف الآمن).
    for (const mapped of entry.affects.length
      ? entry.affects.map(partOf)
      : [{ part: "eligibility" as const, productWide: true }]) {
      current.parts.add(mapped.part);
      current.productWide ||= mapped.productWide;
    }
    byCode.set(entry.code, current);
  }
  const blocked = Array.from(byCode, ([code, value]) => ({
    code,
    parts: AUTOMATION_PARTS.filter(part => value.parts.has(part)),
    productWide: value.productWide,
  }));
  return {
    status:
      blocked.length === 0
        ? "automated"
        : blocked.some(item => item.productWide)
          ? "human_study"
          : "partial",
    blocked,
  };
}
