/**
 * القاموس الموحد وجدول الربط وخيار «أخرى (حدد)».
 * يستورده server/domain/dictionaryMapping.ts وapplicationValidation.ts وApply/ProxyApply والمحرك والمدقق.
 *
 * قوائم الاختيار إرشادية، ومعها «أخرى (حدد)» يُحال للمراجعة ولا يُرفض (مدينة ليست في القائمة).
 * الربط بين خيار القاموس وشريحة النقاط صريح منشور داخل النسخة (ruleSchema.dictionaryMappings)، وله نسخة مرجعية
 * dictionary_mappings للعرض والتدقيق. الخيار غير المربوط، أو المربوط برمز قرار مفتوح، يعطي [referral، decision_required(أو رمز الصف)]
 * بلا نقاط، ورمز التوقف unmapped_option (فلا تُساوى «ملك بالتقسيط» بفئة أخرى دون ربط معتمد).
 */

/** خيار حقل اختيار (field_definitions.options). isOther = «أخرى (حدد)» يتطلب نصًا حرًا ويُحال. */
export type FieldOptionV2 = { id: string; labelAr: string; isOther?: boolean };

/** معرّف خيار «أخرى (حدد)» الاصطلاحي، والنص الحر في مفتاح مجاور من بيانات الطلب (otherTextKey). */
export const OTHER_OPTION_ID = "other";
export const otherTextKey = (fieldId: string): string => `${fieldId}OtherText`;
/** حدود النص الحر لـ «أخرى (حدد)». فارغ مع اختيار «أخرى» = بيانات ناقصة (missing_data)، لا رفض. */
export const OTHER_TEXT_MIN = 2;
export const OTHER_TEXT_MAX = 200;
export const isOtherOption = (
  option: Pick<FieldOptionV2, "id" | "isOther"> | null | undefined
): boolean => Boolean(option && (option.isOther === true || option.id === OTHER_OPTION_ID));

/**
 * صف الربط (ruleSchema.dictionaryMappings ونسخته المرجعية dictionary_mappings): خيار المصدر → شريحة الهدف. targetBandId = null يعني
 * «غير مربوط» فيُحال ولا يأخذ نقاطًا. decisionCode رمز السجل الذي يحسم الربط إن كان مفتوحًا (مثل housing-mapping)، فالربط معلّق حتى حسمه.
 */
export type DictionaryMappingV2 = {
  fieldKey: string;
  sourceOptionId: string;
  targetBandId: string | null;
  decisionCode?: string | null;
};
/**
 * المفاهيم التي لها بند ربط في السجل. المفهوم يُعرف من مفتاح الحقل الفعلي، لا من اسم اصطلاحي: قالب يسمّي حقل السكن
 * housingOwnership (server/rulesEngine.ts)، ومفهوم البداية بالمفتاح نفسه؛ وhousingType ليس من مفاهيم البداية، ومفتاحه هنا لجهة أنشأت مفهومًا به. ولا بند في السجل اليوم إلا للسكن (housing-mapping)،
 * فالصحة والعمل والحالة الاجتماعية بلا بند ربط حتى يضيفه مسؤول السياسة، ولا يخترع
 * الكود رمزًا لها.
 */
export const DICTIONARY_CONCEPT_DECISION_CODES = Object.freeze({
  housing: "housing-mapping",
} as const);
export type DictionaryConcept = keyof typeof DICTIONARY_CONCEPT_DECISION_CODES;
export const DICTIONARY_FIELD_CONCEPTS: Readonly<Record<string, DictionaryConcept>> = Object.freeze(
  { housingOwnership: "housing", housingType: "housing" }
);
/** رمز الأصل category-names (قاموس موحد مع جدول ربط صريح): الرمز الاحتياطي لخيار غير مربوط في حقل لا بند ربط لمفهومه. */
export const DICTIONARY_DECISION_CODE = "category-names";

/** رمز بند الربط في السجل لمفهوم الحقل، أو null إن لم يكن لمفهومه بند (فلا يُنشر خيار غير مربوط فيه: dictionaryFindings). */
export const conceptDecisionCode = (fieldKey: string): string | null => {
  const concept = Object.prototype.hasOwnProperty.call(DICTIONARY_FIELD_CONCEPTS, fieldKey)
    ? DICTIONARY_FIELD_CONCEPTS[fieldKey]
    : undefined;
  return concept ? DICTIONARY_CONCEPT_DECISION_CODES[concept] : null;
};
/**
 * رمز القرار للخيار غير المربوط في حقل مربوط: بند مفهومه (لـ housingOwnership وhousingType)، وإلا الأصل. كلاهما بند قائم في
 * السجل، فلا يصدر المحرك decision_required برمز لا بند له. والاحتياطي لا يبلغ نسخة منشورة: المدقق يرفض نشر حقل مربوط فيه خيار
 * بلا صف ربط أو بهدف NULL بلا decisionCode صريح ولا بند لمفهومه.
 */
export const unmappedDecisionCode = (fieldKey: string): string =>
  conceptDecisionCode(fieldKey) ?? DICTIONARY_DECISION_CODE;
/** رمز قرار يخص الربط (category-names أو category-names-...): منه يشتق T12 رمز التوقف unmapped_option (policyApplicationAxes). */
export const isDictionaryDecisionCode = (code: string): boolean =>
  code === DICTIONARY_DECISION_CODE ||
  (Object.values(DICTIONARY_CONCEPT_DECISION_CODES) as string[]).includes(code);

/** حالة ربط خيار كما يقرؤها المحرك والمدقق (resolveOptionMapping). */
export type OptionMappingResolution =
  | { kind: "mapped"; targetBandId: string }
  | { kind: "unmapped"; decisionCode: string }
  | { kind: "pending_decision"; targetBandId: string | null; decisionCode: string }
  | { kind: "other_specify"; text: string | null };
