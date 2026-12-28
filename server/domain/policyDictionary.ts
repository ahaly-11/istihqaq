import type { EligibilityRuleSchema } from "../rulesEngine";

export type ActiveFieldDefinition = { key: string; name: string; kind: "numeric_band" | "select" };

export function validatePolicyDictionaryBindings(
  definitions: ActiveFieldDefinition[],
  rule: EligibilityRuleSchema
): string | null {
  const byKey = new Map(definitions.map(definition => [definition.key, definition]));
  for (const factor of rule.factors) {
    const definition = byKey.get(factor.fieldId);
    if (!definition)
      return `السؤال «${factor.label}» مرتبط بمفهوم غير موجود أو موقوف في قاموس المفاهيم. اختر مفهومًا نشطًا أو اطلب إضافته إلى القاموس.`;
    if (definition.kind !== factor.kind)
      return `نوع السؤال «${factor.label}» لا يطابق مفهوم «${definition.name}» في القاموس. استخدم سؤالًا رقميًا أو اختياريًا وفق تعريف المفهوم.`;
  }
  return null;
}
