/**
 * القاموس الموحد وجدول الربط وخيار «أخرى (حدد)».
 *
 * resolveOptionMapping دالة نقية يستوردها المحرك. وبقية الملف:
 * syncDictionaryMappings (النسخة المرجعية عند النشر)، وdictionaryFindings (decision_required لخيار غير مربوط برمز مفتوح قائم، وerror لخيار بلا
 * رمز قائم)، وwithDictionaryOptions (خيارات القاموس للمدقق)، وdictionaryMappingsView (criteria.dictionaryMappings). و«أخرى (حدد)»
 * في الطلب نفسه: otherSpecifyIssues في applicationValidation.ts.
 *
 * مصدر الخيارات واحد: ما تعلنه النسخة في fieldSchema.fields[].options، وإلا شرائح العامل. منه تعرض Apply وProxyApply الخيارات
 * (choicesFor)، ومنه يتحقق الخادم من «أخرى (حدد)» (otherSpecifyIssues) ويقصر المتقدم عليه، ومنه ومن الشرائح يفحص المدقق الربط. وخيارات القاموس (field_definitions.options)
 * لا تُقرأ حيًّا عند التقديم (القاموس يتغير والنسخة مجمّدة)، بل يُشترط إعلانها في نموذج الحقول قبل النشر (dictionary_options_undeclared).
 */
import { asc, eq } from "drizzle-orm";
import { decisionTitleAr } from "@shared/decisionTitles";
import {
  OTHER_OPTION_ID,
  conceptDecisionCode,
  isOtherOption,
  unmappedDecisionCode,
  type DictionaryMappingV2,
  type FieldOptionV2,
  type OptionMappingResolution,
} from "@shared/rules/dictionaryV2";
import type { PolicyFinding } from "@shared/workflow/versioning";
import { dictionaryMappings } from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import type { PolicyDecisionRegistryView } from "./policyValidation";

/**
 * ربط خيار في حقل اختيار بشريحة الهدف: «أخرى (حدد)» تُحال دائمًا بنصها ولا تأخذ نقاطًا؛ وخيار بلا صف ربط أو بهدف NULL
 * غير مربوط فيُحال بـ decision_required برمز الحقل (unmappedDecisionCode)؛ وصف ربط برمز قرار ما زال مفتوحًا معلّق حتى حسمه. لا ربط ضمني
 * بالاسم ولا بأقرب فئة.
 */
export function resolveOptionMapping(input: {
  mappings: readonly DictionaryMappingV2[];
  fieldKey: string;
  optionId: string;
  option?: Pick<FieldOptionV2, "id" | "isOther"> | null;
  otherText?: string | null;
  openDecisionCodes: ReadonlySet<string>;
}): OptionMappingResolution {
  if (isOtherOption(input.option ?? { id: input.optionId })) {
    const text =
      typeof input.otherText === "string" && input.otherText.trim() ? input.otherText.trim() : null;
    return { kind: "other_specify", text };
  }
  const row = input.mappings.find(
    item => item.fieldKey === input.fieldKey && item.sourceOptionId === input.optionId
  );
  if (!row || row.targetBandId === null)
    return {
      kind: "unmapped",
      decisionCode: row?.decisionCode ?? unmappedDecisionCode(input.fieldKey),
    };
  if (row.decisionCode && input.openDecisionCodes.has(row.decisionCode))
    return {
      kind: "pending_decision",
      targetBandId: row.targetBandId,
      decisionCode: row.decisionCode,
    };
  return { kind: "mapped", targetBandId: row.targetBandId };
}

// ── أدوات قراءة نقية لمدخل قد يكون مشوّهًا (ruleSchema وfieldSchema JSON حر) ──

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** أطوال أعمدة dictionary_mappings (drizzle/schema.ts): INSERT IGNORE يقصّ الأطول بصمت، فيمنعه المدقق قبل النشر. */
export const DICTIONARY_MAPPING_COLUMN_LIMITS = Object.freeze({
  fieldKey: 96,
  sourceOptionId: 64,
  targetBandId: 64,
  decisionCode: 32,
});

/**
 * صفوف ruleSchema.dictionaryMappings الصالحة بنيويًا بترتيبها (ما يقرؤه المحرك)، والأول وحده لكل (حقل، خيار): التكرار خطأ في مدقق السياسة v2.
 * decisionCode الفارغ = null.
 */
function mappingRowsOf(ruleSchema: unknown): Array<DictionaryMappingV2 & { index: number }> {
  const rows: Array<DictionaryMappingV2 & { index: number }> = [];
  const seen = new Set<string>();
  listOf(isRecord(ruleSchema) ? ruleSchema.dictionaryMappings : undefined).forEach((raw, index) => {
    if (!isRecord(raw) || !nonEmpty(raw.fieldKey) || !nonEmpty(raw.sourceOptionId)) return;
    if (raw.targetBandId !== null && !nonEmpty(raw.targetBandId)) return;
    if (
      raw.decisionCode !== undefined &&
      raw.decisionCode !== null &&
      typeof raw.decisionCode !== "string"
    )
      return;
    const slot = `${raw.fieldKey}\u0000${raw.sourceOptionId}`;
    if (seen.has(slot)) return;
    seen.add(slot);
    rows.push({
      fieldKey: raw.fieldKey,
      sourceOptionId: raw.sourceOptionId,
      targetBandId: raw.targetBandId as string | null,
      decisionCode: nonEmpty(raw.decisionCode) ? raw.decisionCode : null,
      index,
    });
  });
  return rows;
}

/** حقول عوامل الاختيار (غير التصويت) في النسخة: الحقل «مربوط» إن كان منها وله صف ربط، كما يقرؤه فرع select في المحرك. */
function selectFactorsOf(
  ruleSchema: unknown
): Map<string, { label: string | null; bands: Array<{ id: string; labelAr: string | null }> }> {
  const factors = new Map<
    string,
    { label: string | null; bands: Array<{ id: string; labelAr: string | null }> }
  >();
  if (!isRecord(ruleSchema)) return factors;
  const voteFactorId = isRecord(ruleSchema.scoring) ? ruleSchema.scoring.voteFactorId : undefined;
  for (const raw of listOf(ruleSchema.factors)) {
    if (
      !isRecord(raw) ||
      raw.kind !== "select" ||
      !nonEmpty(raw.fieldId) ||
      raw.id === voteFactorId ||
      raw.fieldId === "committeeVote" ||
      factors.has(raw.fieldId)
    )
      continue;
    const bands = listOf(raw.bands)
      .filter(isRecord)
      .filter(band => nonEmpty(band.equals))
      .map(band => ({
        id: String(band.equals),
        labelAr: nonEmpty(band.label) ? band.label : null,
      }));
    factors.set(raw.fieldId, { label: nonEmpty(raw.label) ? raw.label : null, bands });
  }
  return factors;
}

type OptionView = Pick<FieldOptionV2, "id" | "isOther"> & { labelAr: string | null };
const optionsOf = (raw: unknown): OptionView[] =>
  listOf(raw)
    .filter(isRecord)
    .filter(option => nonEmpty(option.id))
    .map(option => ({
      id: String(option.id),
      isOther: option.isOther === true,
      labelAr: nonEmpty(option.labelAr) ? option.labelAr : null,
    }));

/** حقل نموذج الحقول بمعرّفه، وخياراته المعلنة في النسخة (options وحدها، لا خيارات القاموس المعلّقة)، ومرحلته. */
function schemaFieldOf(
  fieldSchema: unknown,
  fieldKey: string
): { label: string | null; stage: string; options: OptionView[] } | null {
  const field = listOf(isRecord(fieldSchema) ? fieldSchema.fields : undefined).find(
    item => isRecord(item) && item.id === fieldKey
  );
  if (!isRecord(field)) return null;
  return {
    label: nonEmpty(field.label) ? field.label : null,
    stage: nonEmpty(field.stage) ? field.stage : "applicant",
    options: optionsOf(field.options),
  };
}

/** مفتاح تعليق خيارات القاموس على حقل نموذج الحقول: يضعه withDictionaryOptions للمدقق وحده، ولا يُحفظ في النسخة. */
const DICTIONARY_OPTIONS_KEY = "dictionaryOptions";

/**
 * يعلّق خيارات القاموس (field_definitions.options) على كل حقل في نموذج الحقول له مفهوم بخيارات، بمفتاح القاموس (dictionaryKey) أو
 * بمعرّف الحقل، تحت dictionaryOptions. لا يمس options المعلنة: هي وحدها ما يُعرض للمتقدم ويتحقق منه الخادم. نسخة جديدة لا
 * تعدّل المدخل. يستعملها criteria.ts قبل dictionaryFindings، فيبقى توقيعها نقيًا.
 */
export function withDictionaryOptions(
  fieldSchema: unknown,
  definitions: ReadonlyArray<{ key: string; options: unknown }>
): unknown {
  if (!isRecord(fieldSchema) || !Array.isArray(fieldSchema.fields)) return fieldSchema;
  const byKey = new Map(
    definitions
      .filter(definition => Array.isArray(definition.options) && definition.options.length > 0)
      .map(definition => [definition.key, definition.options as unknown[]])
  );
  return {
    ...fieldSchema,
    fields: fieldSchema.fields.map(field => {
      if (!isRecord(field)) return field;
      const key = nonEmpty(field.dictionaryKey)
        ? field.dictionaryKey
        : nonEmpty(field.id)
          ? field.id
          : null;
      const options = key ? byKey.get(key) : undefined;
      return options ? { ...field, [DICTIONARY_OPTIONS_KEY]: options } : field;
    }),
  };
}

/**
 * خيارات القاموس غير المعلنة في النسخة: كل حقل علّق عليه withDictionaryOptions خيارات القاموس يجب أن تعلن options فيه كل خيار
 * منها بمعرّفه، و«أخرى (حدد)» في القاموس تبقى «أخرى» في النسخة. وإلا error: الخيار الغائب لا يراه المتقدم ولا يُفحص ربطه، و«أخرى» بلا
 * علامتها لا يُطلب نصها. واختلاف التسمية تحذير: الشاشة تعرض تسمية النسخة.
 */
function undeclaredDictionaryOptionFindings(fieldSchema: unknown): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  listOf(isRecord(fieldSchema) ? fieldSchema.fields : undefined).forEach((field, index) => {
    if (!isRecord(field) || !nonEmpty(field.id)) return;
    const dictionary = optionsOf(field[DICTIONARY_OPTIONS_KEY]);
    if (!dictionary.length) return;
    const declared = new Map(optionsOf(field.options).map(option => [option.id, option]));
    const label = nonEmpty(field.label) ? field.label : field.id;
    const names = (
      options: OptionView[],
      pick: (option: OptionView) => string | null = option => option.labelAr
    ) => options.map(option => `«${pick(option) ?? option.id}»`).join("، ");
    const path = `fieldSchema.fields[${index}].options`;
    const missing = dictionary.filter(option => !declared.has(option.id));
    if (missing.length)
      findings.push({
        severity: "error",
        code: "dictionary_options_undeclared",
        path,
        messageAr: `خيارات «${label}» في القاموس غير معلنة في نموذج الحقول لهذه النسخة: ${names(missing)}. أعلنها في خيارات الحقل كما في القاموس حتى تُعرض للمتقدم وتُجمَّد مع النسخة ويُفحص ربطها؛ القاموس لا يُقرأ حيًّا عند التقديم.`,
      });
    const lostOther = dictionary.filter(
      option =>
        declared.has(option.id) && isOtherOption(option) && !isOtherOption(declared.get(option.id)!)
    );
    if (lostOther.length)
      findings.push({
        severity: "error",
        code: "dictionary_options_undeclared",
        path,
        messageAr: `${names(lostOther)} في «${label}» خيار «أخرى (حدد)» في القاموس، ونموذج الحقول يعلنه خيارًا عاديًا؛ علّمه «أخرى» حتى يُطلب نصه ويُحال للمراجعة بلا رفض.`,
      });
    const renamed = dictionary.filter(option => {
      const own = declared.get(option.id)?.labelAr;
      return Boolean(option.labelAr && own && own.trim() !== option.labelAr.trim());
    });
    if (renamed.length)
      findings.push({
        severity: "warning",
        code: "dictionary_option_label_differs",
        path,
        messageAr: `تسمية ${names(renamed, option => declared.get(option.id)!.labelAr)} في «${label}» تختلف عن القاموس (${names(renamed)})؛ المتقدم يرى تسمية النسخة.`,
      });
  });
  return findings;
}

/**
 * خيارات حقل اختيار غير مربوط في مرحلة المتقدم. المحرك يطابق قيمته بـ equals الشريحة وحده
 * (evaluateV2، فرع select غير المربوط)، والخادم يقصر المتقدم على options المعلنة. فإن أعلن الحقل خياراته
 * - خيار معلن (غير «أخرى») بلا شريحة equals تساويه: إجابة لا يطابقها المحرك أبدًا، فيُحال كل من يختارها «خارج الشرائح» بلا نقاط ولا رمز
 * (لا مساواة بلا ربط معتمد): error choice_option_without_band.
 * - شريحة بلا خيار معلن بمعرّفها: لا يصلها المتقدم أبدًا = error choice_band_undeclared.
 * ولا يُفحص حقل لا يعلن خياراته (الشاشة تعرض شرائحه نفسها، choicesFor)، ولا حقل مرحلة المراجعة (شاشة إدخاله لا تقرأ choicesFor)، ولا
 * المربوط (يفحصه dictionaryFindings بالربط). ومحرر المعايير يبني الخيارات المعلنة من الشرائح (fieldSchemaForSave)، فلا تصل منه نسخة بهذا الخلل.
 */
function unmappedChoiceFindings(
  fieldSchema: unknown,
  ruleSchema: unknown,
  mappedFieldKeys: ReadonlySet<string>
): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const fields = listOf(isRecord(fieldSchema) ? fieldSchema.fields : undefined);
  for (const [fieldKey, factor] of Array.from(selectFactorsOf(ruleSchema).entries())) {
    if (mappedFieldKeys.has(fieldKey)) continue;
    const field = schemaFieldOf(fieldSchema, fieldKey);
    if (!field || field.stage !== "applicant" || !field.options.length) continue;
    const label = field.label ?? factor.label ?? fieldKey;
    const path = `fieldSchema.fields[${fields.findIndex(item => isRecord(item) && item.id === fieldKey)}].options`;
    const bandIds = new Set(factor.bands.map(band => band.id));
    const declaredIds = new Set(field.options.map(option => option.id));
    const orphanOptions = field.options.filter(
      option => !isOtherOption(option) && !bandIds.has(option.id)
    );
    const hiddenBands = factor.bands.filter(band => !declaredIds.has(band.id));
    if (orphanOptions.length)
      findings.push({
        severity: "error",
        code: "choice_option_without_band",
        path,
        messageAr: `${orphanOptions.map(option => `«${option.labelAr ?? option.id}»`).join("، ")} في «${label}» خيار معلن للمتقدم بلا شريحة تطابقه، فيُحال كل من يختاره بلا نقاط؛ أضف له شريحة، أو اربط الحقل بجدول الربط، أو احذفه من الخيارات.`,
      });
    if (hiddenBands.length)
      findings.push({
        severity: "error",
        code: "choice_band_undeclared",
        path,
        messageAr: `الشريحة ${hiddenBands.map(band => `«${band.labelAr ?? band.id}»`).join("، ")} في «${label}» بلا خيار معلن بمعرّفها، فلا يصلها المتقدم أبدًا؛ أعلن خيارها في الحقل أو احذف الشريحة.`,
      });
  }
  return findings;
}

/**
 * مدقق جدول الربط. لكل حقل «مربوط» (عامل اختيار في النسخة له صف واحد على الأقل
 * ruleSchema.dictionaryMappings)، ولكل خيار قد يصل إلى المحرك فيه (options المعلنة في fieldSchema وشرائح العامل equals معًا، لأي مرحلة، ومعها
 * صفوف الربط؛ الخادم يقصر المتقدم على المعلنة، والشرائح تبقى مفحوصة لما يُدخل من غير شاشة التقديم): صف بهدف وبلا رمز = مربوط؛ وإلا الرمز الفعلي row.decisionCode ?? conceptDecisionCode(fieldKey): null = error (اربط الخيار أو سجّل
 * بند ربط)، ورمز غير مفتوح في السجل = error decision_code_unregistered، وإلا decision_required بالرمز. «أخرى (حدد)» مستثناة.
 *
 * تنسيق مع مدقق السياسة v2 (policyValidationV2.mappingFindings): صف الربط بهدف NULL يرفضه إن كان رمزه الفعلي غائبًا أو غير مفتوح، فلا يُعاد هنا
 * (لا تكرار)، ويُكتب هنا decision_required وحده لرمزه المفتوح. وما لا يراه مدقق السياسة v2 هنا كاملًا: خيار بلا صف، وصف بهدف ورمز (معلّق). ويُرفض الصف
 * الأطول من أعمدة النسخة المرجعية (dictionary_mapping_too_long). وخيارات القاموس (المعلّقة بـ withDictionaryOptions) تُشترط معلنة في نموذج
 * الحقول لكل حقل (dictionary_options_undeclared)، فيُفحص ربط كل خيار في القاموس من خلال options المعلنة. نقية، ولا ترمي لمدخل مشوّه.
 */
export function dictionaryFindings(
  fieldSchema: unknown,
  ruleSchema: unknown,
  registry: Pick<PolicyDecisionRegistryView, "openDecisionCodes">
): PolicyFinding[] {
  const findings: PolicyFinding[] = undeclaredDictionaryOptionFindings(fieldSchema);
  const push = (
    severity: PolicyFinding["severity"],
    code: string,
    messageAr: string,
    path: string,
    decisionCode?: string | null
  ) => {
    findings.push({ severity, code, messageAr, path, ...(decisionCode ? { decisionCode } : {}) });
  };
  const rows = mappingRowsOf(ruleSchema);
  for (const row of rows) {
    const long = (
      Object.keys(DICTIONARY_MAPPING_COLUMN_LIMITS) as Array<
        keyof typeof DICTIONARY_MAPPING_COLUMN_LIMITS
      >
    ).find(column => (row[column]?.length ?? 0) > DICTIONARY_MAPPING_COLUMN_LIMITS[column]);
    if (long)
      push(
        "error",
        "dictionary_mapping_too_long",
        `قيمة «${long}» في صف ربط الخيار أطول من ${DICTIONARY_MAPPING_COLUMN_LIMITS[long]} حرفًا؛ اختصرها حتى تُحفظ النسخة المرجعية للربط كما هي.`,
        `ruleSchema.dictionaryMappings[${row.index}].${long}`
      );
  }
  const factors = selectFactorsOf(ruleSchema);
  const mappedFields = Array.from(new Set(rows.map(row => row.fieldKey))).filter(fieldKey =>
    factors.has(fieldKey)
  );
  findings.push(...unmappedChoiceFindings(fieldSchema, ruleSchema, new Set(mappedFields)));
  for (const fieldKey of mappedFields) {
    const factor = factors.get(fieldKey)!;
    const field = schemaFieldOf(fieldSchema, fieldKey);
    const fieldLabel = field?.label ?? factor.label ?? fieldKey;
    const rowsByOption = new Map(
      rows.filter(row => row.fieldKey === fieldKey).map(row => [row.sourceOptionId, row])
    );
    const options = new Map<string, { isOther: boolean; labelAr: string | null }>();
    const addOption = (id: string, isOther: boolean, labelAr: string | null) => {
      const current = options.get(id);
      if (!current) options.set(id, { isOther, labelAr });
      else
        options.set(id, {
          isOther: current.isOther || isOther,
          labelAr: current.labelAr ?? labelAr,
        });
    };
    // كل ما قد يصل إلى المحرك: options المعلنة (ما تعرضه choicesFor ويفرضه الخادم على المتقدم) وشرائح العامل معًا، لأي مرحلة.
    // فالشريحة غير المعلنة قد تصل من شاشة تعرض الشرائح (إعادة التقديم، بيانات التحقق)، فتُربط أو يُسجَّل لها بند، ولا تُترك للرمز الاحتياطي category-names.
    for (const option of field?.options ?? [])
      addOption(option.id, option.isOther === true, option.labelAr);
    for (const band of factor.bands) addOption(band.id, false, band.labelAr);
    for (const row of Array.from(rowsByOption.values())) addOption(row.sourceOptionId, false, null);
    for (const [optionId, option] of Array.from(options.entries())) {
      if (isOtherOption({ id: optionId, isOther: option.isOther })) {
        // المحرك يقرأ الحقل المربوط بمعرّف الخيار وحده (resolveOptionMapping بلا option)، فـ«أخرى» بمعرّف آخر تصير «غير مربوط» برمز
        // بدل الإحالة بنصها. فيُشترط المعرّف الاصطلاحي OTHER_OPTION_ID في الحقل المربوط.
        if (optionId !== OTHER_OPTION_ID)
          push(
            "error",
            "other_option_id_unsupported",
            `الخيار «${option.labelAr ?? optionId}» في «${fieldLabel}» من نوع «أخرى (حدد)» والحقل مربوط بجدول الربط؛ اجعل معرّفه «${OTHER_OPTION_ID}» حتى يُحال بنصه للمراجعة بلا نقاط، لا بقرار ربط.`,
            `ruleSchema.dictionaryMappings.${fieldKey}.${optionId}`
          );
        continue;
      }
      const row = rowsByOption.get(optionId);
      const name = option.labelAr ?? optionId;
      if (row && row.targetBandId !== null && !row.decisionCode) continue;
      const code = row?.decisionCode ?? conceptDecisionCode(fieldKey);
      const path = row
        ? `ruleSchema.dictionaryMappings[${row.index}]`
        : `ruleSchema.dictionaryMappings.${fieldKey}.${optionId}`;
      if (row && row.targetBandId === null && (!code || !registry.openDecisionCodes.has(code)))
        continue; // يرفضه مدقق السياسة v2 (mappingFindings).
      if (!code) {
        push(
          "error",
          "dictionary_option_code_missing",
          `الخيار «${name}» في «${fieldLabel}» بلا ربط بشريحة، ولا بند ربط في السجل لمفهوم هذا الحقل؛ اربط الخيار، أو سجّل بند ربط في السجل وضعه في الصف. لا يُنشر خيار يُحال برمز لا بند له.`,
          path
        );
        continue;
      }
      if (!registry.openDecisionCodes.has(code)) {
        push(
          "error",
          "decision_code_unregistered",
          `بند الربط «${decisionTitleAr(code)}» للخيار «${name}» في «${fieldLabel}» غير قائم مفتوحًا في سجل القرارات؛ القرار المحسوم يُطبَّق ربطًا صريحًا في النسخة (صف بهدف بلا رمز).`,
          path,
          code
        );
        continue;
      }
      push(
        "decision_required",
        "dictionary_option_unmapped",
        row && row.targetBandId !== null
          ? `ربط الخيار «${name}» في «${fieldLabel}» معلّق على القرار «${decisionTitleAr(code)}» المفتوح؛ يُحال بلا نقاط حتى يُحسم.`
          : `الخيار «${name}» في «${fieldLabel}» غير مربوط بشريحة معتمدة؛ يُحال بلا نقاط ولا يُساوى بفئة أخرى حتى يُحسم «${decisionTitleAr(code)}».`,
        path,
        code
      );
    }
  }
  return findings;
}

/**
 * النسخة المرجعية لجدول الربط عند النشر: صفوف ruleSchema.dictionaryMappings للنسخة في dictionary_mappings، داخل معاملة النشر
 * نفسها بعد قفل صف النسخة. INSERT IGNORE على القيد الفريد (النسخة، الحقل، الخيار)، فتكرار الاستدعاء لا يكتب صفًا ثانيًا ولا يغيّر صفًا قائمًا
 * (لا تحديث ولا حذف: الجدول للعرض والتدقيق). يعيد عدد الصفوف المكتوبة الآن.
 */
export async function syncDictionaryMappings(
  tx: DbOrTx,
  version: { id: number; ruleSchema: unknown }
): Promise<number> {
  const rows = mappingRowsOf(version.ruleSchema);
  if (!rows.length) return 0;
  const result = await tx
    .insert(dictionaryMappings)
    .ignore()
    .values(
      rows.map(row => ({
        policyVersionId: version.id,
        fieldKey: row.fieldKey,
        sourceOptionId: row.sourceOptionId,
        targetBandId: row.targetBandId,
        decisionCode: row.decisionCode ?? null,
      }))
    );
  return Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
}

/**
 * effectiveDecisionCode: الرمز الذي يحيل به المحرك فعلًا (resolveOptionMapping): للصف غير المربوط
 * (targetBandId = NULL) رمزه الصريح أو رمز مفهوم الحقل (unmappedDecisionCode، مثل housing-mapping للسكن)، وللمربوط رمزه كما هو. وdecisionCode كما في الصف.
 */
export type DictionaryMappingView = {
  fieldKey: string;
  sourceOptionId: string;
  targetBandId: string | null;
  decisionCode: string | null;
  effectiveDecisionCode: string | null;
  decisionOpen: boolean;
};

/**
 * criteria.dictionaryMappings: للنسخة غير المسودة (منشورة أو متقاعدة) من النسخة المرجعية في dictionary_mappings، وللمسودة من
 * ruleSchema.dictionaryMappings (لم تُنشر فلا نسخة مرجعية لها). decisionCode كما نُشر في الصف، وeffectiveDecisionCode الرمز الذي يحيل به المحرك،
 * وdecisionOpen = الرمز الفعلي مفتوح في السجل الآن.
 * بترتيب الحقل ثم الخيار. لا بيانات طلب.
 */
export async function dictionaryMappingsView(
  db: DbOrTx,
  version: { id: number; status: string; ruleSchema: unknown },
  openDecisionCodes: ReadonlySet<string>
): Promise<DictionaryMappingView[]> {
  const source =
    version.status === "draft"
      ? mappingRowsOf(version.ruleSchema)
      : await db
          .select({
            fieldKey: dictionaryMappings.fieldKey,
            sourceOptionId: dictionaryMappings.sourceOptionId,
            targetBandId: dictionaryMappings.targetBandId,
            decisionCode: dictionaryMappings.decisionCode,
          })
          .from(dictionaryMappings)
          .where(eq(dictionaryMappings.policyVersionId, version.id))
          .orderBy(
            asc(dictionaryMappings.fieldKey),
            asc(dictionaryMappings.sourceOptionId),
            asc(dictionaryMappings.id)
          );
  return source
    .map(row => {
      const targetBandId = row.targetBandId ?? null;
      const decisionCode = row.decisionCode ?? null;
      const effectiveDecisionCode =
        targetBandId === null ? (decisionCode ?? unmappedDecisionCode(row.fieldKey)) : decisionCode;
      return {
        fieldKey: row.fieldKey,
        sourceOptionId: row.sourceOptionId,
        targetBandId,
        decisionCode,
        effectiveDecisionCode,
        decisionOpen: Boolean(
          effectiveDecisionCode && openDecisionCodes.has(effectiveDecisionCode)
        ),
      };
    })
    .sort((a, b) =>
      a.fieldKey === b.fieldKey
        ? a.sourceOptionId < b.sourceOptionId
          ? -1
          : a.sourceOptionId > b.sourceOptionId
            ? 1
            : 0
        : a.fieldKey < b.fieldKey
          ? -1
          : 1
    );
}
