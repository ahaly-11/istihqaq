/**
 * مدقق الربط dictionaryFindings، وسلوك «ملك بالتقسيط» بلا ربط معتمد في housingOwnership: يُحال بلا نقاط «ملك»
 * من المحرك إلى رمز التوقف في T12.
 */
import { describe, expect, it } from "vitest";
import type { PolicyFinding } from "@shared/workflow/versioning";
import { policyTemplatesV2, evaluateV2, type RuleSchemaV2 } from "../rulesEngine";
import { decisionTitleAr, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { validatePolicyDraft } from "./policyValidation";
import { policyApplicationAxes } from "./caseworkWorkflow";
import {
  dictionaryFindings,
  dictionaryMappingsView,
  withDictionaryOptions,
} from "./dictionaryMapping";

const OPEN = new Set([
  "housing-mapping",
  "band-income-ceiling",
  "band-zero-dependents",
  "band-minimum-age",
  "nafaqa-minimum-amount",
  "rent-cap",
]);
const registry = { openDecisionCodes: OPEN };

/** قالب للنفقة ومعه جدول ربط لحقل السكن الفعلي housingOwnership والحقول المعطاة. */
function nafaqaWith(mappings: RuleSchemaV2["dictionaryMappings"]): RuleSchemaV2 {
  return { ...policyTemplatesV2.nafaqa, dictionaryMappings: mappings };
}
const HOUSING_MAPPED = [
  { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
  { fieldKey: "housingOwnership", sourceOptionId: "installment", targetBandId: "installment" },
  { fieldKey: "housingOwnership", sourceOptionId: "owned", targetBandId: "owned" },
];
const fieldSchema = (
  options: Record<string, Array<{ id: string; labelAr: string; isOther?: boolean }>> = {}
) => ({
  fields: [
    {
      id: "housingOwnership",
      label: "ملكية السكن",
      kind: "select",
      stage: "applicant",
      required: true,
      ...(options.housingOwnership ? { options: options.housingOwnership } : {}),
    },
    {
      id: "healthStatus",
      label: "الحالة الصحية",
      kind: "select",
      stage: "review",
      required: true,
      ...(options.healthStatus ? { options: options.healthStatus } : {}),
    },
  ],
});
const codes = (findings: readonly PolicyFinding[]) =>
  findings.map(finding => [finding.severity, finding.code, finding.decisionCode ?? null]);

describe("dictionaryFindings (category-names)", () => {
  it("حقل غير مربوط (بلا صف ربط) لا يُفحص: قالبا كما هما بلا أي نتيجة", () => {
    expect(dictionaryFindings(fieldSchema(), policyTemplatesV2.nafaqa, registry)).toEqual([]);
  });

  it("كل خيار في الحقل المربوط له هدف بلا رمز: لا نتيجة", () => {
    expect(dictionaryFindings(fieldSchema(), nafaqaWith(HOUSING_MAPPED), registry)).toEqual([]);
  });

  it("«ملك بالتقسيط» في القاموس بلا صف في housingOwnership يأخذ housing-mapping المفتوح: decision_required لا خطأ", () => {
    const schema = fieldSchema({
      housingOwnership: [
        { id: "rent", labelAr: "إيجار" },
        { id: "owned_installments", labelAr: "ملك بالتقسيط" },
        { id: "other", labelAr: "أخرى (حدد)", isOther: true },
      ],
    });
    const findings = dictionaryFindings(schema, nafaqaWith(HOUSING_MAPPED), registry);
    expect(codes(findings)).toEqual([
      ["decision_required", "dictionary_option_unmapped", "housing-mapping"],
    ]);
    expect(findings[0].messageAr).toContain("ملك بالتقسيط");
    expect(findings[0].path).toContain("owned_installments");
  });

  it("صف بهدف NULL بلا رمز في حقل السكن: decision_required بـ housing-mapping (لا يكرر خطأ مدقق السياسة v2 لأنه لا خطأ هنا)", () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      { fieldKey: "housingOwnership", sourceOptionId: "owned_installments", targetBandId: null },
    ]);
    expect(codes(dictionaryFindings(fieldSchema(), rule, registry))).toEqual([
      ["decision_required", "dictionary_option_unmapped", "housing-mapping"],
    ]);
    // ومدقق السياسة v2 لا يقول فيه شيئًا، فالنتيجة واحدة في مجموع المدققين.
    const all = [
      ...validatePolicyDraft(
        { ruleSchema: rule, fieldSchema: fieldSchema(), workflowSchema: null },
        registry
      ),
      ...dictionaryFindings(fieldSchema(), rule, registry),
    ];
    expect(
      all.filter(
        finding =>
          finding.path.includes("owned_installments") || finding.code.startsWith("dictionary_")
      )
    ).toHaveLength(1);
  });

  it("healthStatus مربوط فيه خيار بلا صف (الصحة بلا بند ربط في السجل): خطأ يمنع النشر يطلب الربط أو بند السجل", () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      { fieldKey: "healthStatus", sourceOptionId: "disability", targetBandId: "disability" },
      { fieldKey: "healthStatus", sourceOptionId: "chronic", targetBandId: "chronic" },
    ]);
    // «سليم» خيار شريحة في العامل (equals) بلا صف: لا يُقرأ بعد الربط إلا بصف، فيُعدّ خيارًا.
    const findings = dictionaryFindings(fieldSchema(), rule, registry);
    expect(codes(findings)).toEqual([["error", "dictionary_option_code_missing", null]]);
    expect(findings[0].messageAr).toContain("سجّل بند ربط في السجل");
    expect(findings[0].path).toContain("healthStatus");
  });

  it("خيار من القاموس للصحة بلا صف خطأ أيضًا، و«أخرى (حدد)» مستثناة (تُحال بنصها، choice-lists)", () => {
    const rule = nafaqaWith([
      { fieldKey: "healthStatus", sourceOptionId: "disability", targetBandId: "disability" },
      { fieldKey: "healthStatus", sourceOptionId: "chronic", targetBandId: "chronic" },
      { fieldKey: "healthStatus", sourceOptionId: "healthy", targetBandId: "healthy" },
    ]);
    const schema = fieldSchema({
      healthStatus: [
        { id: "sick", labelAr: "مريض" },
        { id: "other", labelAr: "أخرى (حدد)", isOther: true },
      ],
    });
    expect(codes(dictionaryFindings(schema, rule, registry))).toEqual([
      ["error", "dictionary_option_code_missing", null],
    ]);
  });

  it("صف برمز غير قائم أو محسوم في السجل خطأ decision_code_unregistered، وصف بـ housing-mapping المفتوح بهدف (معلّق) decision_required", () => {
    const rule = nafaqaWith([
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "rent",
        targetBandId: "rent",
        decisionCode: "category-names",
      },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "installment",
        targetBandId: "installment",
        decisionCode: "housing-mapping",
      },
      { fieldKey: "housingOwnership", sourceOptionId: "owned", targetBandId: "owned" },
    ]);
    expect(codes(dictionaryFindings(fieldSchema(), rule, registry))).toEqual([
      ["error", "decision_code_unregistered", "category-names"],
      ["decision_required", "dictionary_option_unmapped", "housing-mapping"],
    ]);
  });

  it("رسائل الربط لا تحمل رمزًا داخليًا: العنوان العربي في النص والرمز في decisionCode وحده", () => {
    const unregistered = dictionaryFindings(
      fieldSchema(),
      nafaqaWith([
        {
          fieldKey: "housingOwnership",
          sourceOptionId: "rent",
          targetBandId: "rent",
          decisionCode: "category-names",
        },
      ]),
      registry
    ).filter(finding => finding.code === "decision_code_unregistered");
    const viaD2a = validatePolicyDraft(
      {
        ruleSchema: nafaqaWith([
          {
            fieldKey: "housingOwnership",
            sourceOptionId: "owned_installments",
            targetBandId: null,
            decisionCode: "category-names-invented",
          },
        ]),
        fieldSchema: fieldSchema(),
        workflowSchema: null,
      },
      registry
    ).filter(finding => finding.code === "decision_code_unregistered");
    expect(unregistered.length + viaD2a.length).toBeGreaterThanOrEqual(2);
    for (const item of [...unregistered, ...viaD2a]) {
      expect(item.messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
      expect(item.messageAr).not.toMatch(/W\d/);
      expect(item.messageAr).toContain(decisionTitleAr(item.decisionCode as string));
    }
    expect(unregistered[0].decisionCode).toBe("category-names");
    const missing = dictionaryFindings(
      fieldSchema(),
      nafaqaWith(HEALTH_MAPPED.slice(0, 2)),
      registry
    ).concat(dictionaryFindings(fieldSchema(), nafaqaWith([]), registry));
    for (const item of missing.filter(finding => finding.code.endsWith("code_missing")))
      expect(item.messageAr).not.toMatch(/W\d/);
  });

  it("صف بهدف NULL ورمز غير قائم: يتركه لمدقق السياسة v2 (decision_code_unregistered مرة واحدة في المجموع)", () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "owned_installments",
        targetBandId: null,
        decisionCode: "category-names-invented",
      },
    ]);
    expect(dictionaryFindings(fieldSchema(), rule, registry)).toEqual([]);
    const fromD2a = validatePolicyDraft(
      { ruleSchema: rule, fieldSchema: fieldSchema(), workflowSchema: null },
      registry
    ).filter(
      finding =>
        finding.code === "decision_code_unregistered" &&
        finding.decisionCode === "category-names-invented"
    );
    expect(fromD2a).toHaveLength(1);
  });

  // مصدر خيارات واحد. الشاشة (choicesFor) والخادم (otherSpecifyIssues) يقرآن options المعلنة في نموذج الحقول وإلا الشرائح، فلا
  // يفحص المدقق خيارًا لا يراه أحد، وخيار القاموس غير المعلن في النسخة خطأ يمنع النشر بدل أن يُفحص ربطه وهو لا يُعرض.
  const HEALTH_MAPPED = ["disability", "chronic", "healthy"].map(option => ({
    fieldKey: "healthStatus",
    sourceOptionId: option,
    targetBandId: option,
  }));

  it("withDictionaryOptions يعلّق خيارات القاموس ولا يغيّر options المعلنة (ما تعرضه الشاشة ويتحقق منه الخادم)", () => {
    const definitions = [
      { key: "healthStatus", options: [{ id: "sick", labelAr: "مريض" }] },
      { key: "housingOwnership", options: [{ id: "gift", labelAr: "هبة" }] },
    ];
    const source = fieldSchema({ housingOwnership: [{ id: "rent", labelAr: "إيجار" }] });
    const schema = withDictionaryOptions(source, definitions) as {
      fields: Array<{
        id: string;
        options?: Array<{ id: string }>;
        dictionaryOptions?: Array<{ id: string }>;
      }>;
    };
    const field = (id: string) => schema.fields.find(item => item.id === id)!;
    expect(field("housingOwnership").options!.map(option => option.id)).toEqual(["rent"]);
    expect(field("healthStatus").options).toBeUndefined();
    expect(field("healthStatus").dictionaryOptions!.map(option => option.id)).toEqual(["sick"]);
    expect((source.fields[1] as Record<string, unknown>).dictionaryOptions).toBeUndefined();
  });

  it("خيار في القاموس غير معلن في نموذج الحقول خطأ dictionary_options_undeclared يمنع النشر، ولا يُفحص ربط ما لا يراه المتقدم", () => {
    const definitions = [
      { key: "healthStatus", options: [{ id: "sick", labelAr: "مريض" }] },
      {
        key: "housingOwnership",
        options: [
          { id: "rent", labelAr: "إيجار" },
          { id: "gift", labelAr: "هبة" },
        ],
      },
    ];
    const schema = withDictionaryOptions(
      fieldSchema({ housingOwnership: [{ id: "rent", labelAr: "إيجار" }] }),
      definitions
    );
    const findings = dictionaryFindings(
      schema,
      nafaqaWith([...HOUSING_MAPPED, ...HEALTH_MAPPED]),
      registry
    );
    // «مريض» في القاموس وحده: لا decision_required ولا code_missing عليه (لا يُعرض)، بل خطأ إعلانه؛ و«هبة» كذلك في حقل يعلن خياراته.
    expect(codes(findings)).toEqual([
      ["error", "dictionary_options_undeclared", null],
      ["error", "dictionary_options_undeclared", null],
    ]);
    expect(findings.map(finding => finding.path)).toEqual([
      "fieldSchema.fields[0].options",
      "fieldSchema.fields[1].options",
    ]);
    expect(findings[0].messageAr).toContain("«هبة»");
    expect(findings[1].messageAr).toContain("«مريض»");
    // ولحقل غير مربوط أيضًا: «أخرى (حدد)» في القاموس لا تصل إلى المتقدم إلا معلنة.
    const unmapped = withDictionaryOptions(fieldSchema(), [
      { key: "housingOwnership", options: [{ id: "other", labelAr: "أخرى (حدد)", isOther: true }] },
    ]);
    expect(codes(dictionaryFindings(unmapped, policyTemplatesV2.nafaqa, registry))).toEqual([
      ["error", "dictionary_options_undeclared", null],
    ]);
  });

  it("بعد إعلان خيارات القاموس يُفحص ربطها كما يراها المتقدم، و«أخرى» في القاموس تبقى «أخرى» في النسخة، واختلاف التسمية تحذير", () => {
    const definitions = [
      {
        key: "housingOwnership",
        options: [
          { id: "rent", labelAr: "إيجار" },
          { id: "owned_installments", labelAr: "ملك بالتقسيط" },
          { id: "other", labelAr: "أخرى (حدد)", isOther: true },
          { id: "x_more", labelAr: "غير ذلك", isOther: true },
        ],
      },
    ];
    const declared = [
      { id: "rent", labelAr: "إيجار" },
      { id: "owned_installments", labelAr: "ملك بالتقسيط" },
      { id: "other", labelAr: "أخرى (حدد)", isOther: true },
    ];
    // «x_more» في القاموس «أخرى» معلنة خيارًا عاديًا: خطأ (لن يُطلب نصها). والحقل غير مربوط هنا.
    const lost = withDictionaryOptions(
      fieldSchema({ housingOwnership: [...declared, { id: "x_more", labelAr: "غير ذلك" }] }),
      definitions
    );
    const lostFindings = dictionaryFindings(lost, policyTemplatesV2.nafaqa, registry);
    // والحقل غير مربوط بمرحلة المتقدم، فـ«ملك بالتقسيط» و«غير ذلك» المعلنان بلا شريحة، والشريحتان «مشترى بالتقسيط» و«ملك» بلا خيار معلن، خطآن أيضًا.
    expect(codes(lostFindings)).toEqual([
      ["error", "dictionary_options_undeclared", null],
      ["error", "choice_option_without_band", null],
      ["error", "choice_band_undeclared", null],
    ]);
    expect(lostFindings[0].messageAr).toContain("«غير ذلك»");
    // المعلنة كما في القاموس في حقل مربوط: «ملك بالتقسيط» decision_required، والشرائح المربوطة لا نتيجة لها.
    const exact = withDictionaryOptions(fieldSchema({ housingOwnership: declared }), [
      { key: "housingOwnership", options: declared },
    ]);
    expect(codes(dictionaryFindings(exact, nafaqaWith(HOUSING_MAPPED), registry))).toEqual([
      ["decision_required", "dictionary_option_unmapped", "housing-mapping"],
    ]);
    // (الحقل يعلن كل شرائحه، فلا يبقى إلا تحذير التسمية.)
    const renamed = withDictionaryOptions(
      fieldSchema({
        housingOwnership: [
          { id: "rent", labelAr: "سكن مستأجر" },
          { id: "installment", labelAr: "مشترى بالتقسيط" },
          { id: "owned", labelAr: "ملك" },
        ],
      }),
      [{ key: "housingOwnership", options: [{ id: "rent", labelAr: "إيجار" }] }]
    );
    expect(codes(dictionaryFindings(renamed, policyTemplatesV2.nafaqa, registry))).toEqual([
      ["warning", "dictionary_option_label_differs", null],
    ]);
  });

  it("حقل مرحلة المراجعة يعلن خياراته يُفحص بالخيارات والشرائح معًا (شاشة إدخاله لا تقرأ choicesFor)", () => {
    const schema = fieldSchema({
      healthStatus: [
        { id: "disability", labelAr: "إعاقة" },
        { id: "chronic", labelAr: "مرض مزمن" },
      ],
    });
    // «سليم» شريحة بلا صف في حقل مربوط بمرحلة المراجعة: خطأ (الصحة بلا بند ربط في السجل).
    expect(
      codes(dictionaryFindings(schema, nafaqaWith(HEALTH_MAPPED.slice(0, 2)), registry))
    ).toEqual([["error", "dictionary_option_code_missing", null]]);
  });

  it("شريحة غير معلنة في حقل مربوط من مرحلة المتقدم تبقى مفحوصة (تصل من شاشة تعرض الشرائح أو من بيانات التحقق)، فلا تنجو نسخة يصدر محركها category-names الاحتياطي", () => {
    // مثال: maritalStatus يعلن [single, married, other]، وشرائحه [single, married, widowed]، وصفوف لـ single وmarried وحدهما.
    const schema = {
      fields: [
        {
          id: "maritalStatus",
          label: "الحالة الاجتماعية",
          kind: "select",
          stage: "applicant",
          required: true,
          options: [
            { id: "single", labelAr: "أعزب" },
            { id: "married", labelAr: "متزوج" },
            { id: "other", labelAr: "أخرى (حدد)", isOther: true },
          ],
        },
      ],
    };
    const rule = {
      ...policyTemplatesV2.nafaqa,
      factors: [
        {
          id: "marital",
          label: "الحالة الاجتماعية",
          fieldId: "maritalStatus",
          kind: "select",
          stage: "applicant",
          required: true,
          matchPolicy: "unique",
          bands: ["single", "married", "widowed"].map(id => ({
            id,
            label: id === "widowed" ? "أرمل" : id,
            equals: id,
            effects: [{ type: "score", points: 1 }],
          })),
        },
      ],
      dictionaryMappings: ["single", "married"].map(id => ({
        fieldKey: "maritalStatus",
        sourceOptionId: id,
        targetBandId: id,
      })),
    } as unknown as RuleSchemaV2;
    const findings = dictionaryFindings(schema, rule, registry);
    // conceptDecisionCode("maritalStatus") = null: خطأ يطلب ربط «أرمل» أو تسجيل بند، لا [].
    expect(codes(findings)).toEqual([["error", "dictionary_option_code_missing", null]]);
    expect(findings[0].messageAr).toContain("«أرمل»");
    // وبعد ربطها لا نتيجة، ولا يصدر المحرك لأي خيار معلن أو شريحة.
    const mapped = {
      ...rule,
      dictionaryMappings: ["single", "married", "widowed"].map(id => ({
        fieldKey: "maritalStatus",
        sourceOptionId: id,
        targetBandId: id,
      })),
    } as RuleSchemaV2;
    expect(dictionaryFindings(schema, mapped, registry)).toEqual([]);
    for (const value of ["single", "married", "widowed"])
      expect(
        evaluateV2(mapped, { maritalStatus: value }, "applicant", { openDecisionCodes: OPEN })
          .outputs.decisionRequired
      ).toEqual([]);
  });

  it("«أخرى (حدد)» في حقل مربوط بمعرّف غير «other» خطأ: المحرك يقرأ الحقل المربوط بالمعرّف وحده فكان سيحيلها بـ category-names لا بنصها", () => {
    const schema = fieldSchema({
      housingOwnership: [
        { id: "rent", labelAr: "إيجار" },
        { id: "x_more", labelAr: "غير ذلك (حدد)", isOther: true },
      ],
    });
    expect(codes(dictionaryFindings(schema, nafaqaWith(HOUSING_MAPPED), registry))).toEqual([
      ["error", "other_option_id_unsupported", null],
    ]);
    // والحقل غير المربوط لا يُفحص بالربط (يُقرأ بـ equals)، فلا other_option_id_unsupported؛ ويبقى فحص الشرائح بلا خيار معلن: شريحتان بلا خيار.
    expect(codes(dictionaryFindings(schema, policyTemplatesV2.nafaqa, registry))).toEqual([
      ["error", "choice_band_undeclared", null],
    ]);
  });

  it("حقل اختيار غير مربوط بمرحلة المتقدم يعلن خيارًا بلا شريحة equals تطابقه، أو شريحة بلا خيار معلن: خطأ يمنع النشر", () => {
    // حالة ينتجها المحرر عند تعديل تسمية شريحة: «rent» عُدّلت فصار equals = التسمية، والخيار المعلن بقي «rent».
    const rule = structuredClone(policyTemplatesV2.nafaqa) as RuleSchemaV2;
    const housing = rule.factors.find(factor => factor.fieldId === "housingOwnership")!;
    housing.bands = housing.bands.map(band =>
      band.id === "rent" ? { ...band, label: "إيجار بعقد موثق", equals: "إيجار بعقد موثق" } : band
    );
    const declared = [
      { id: "rent", labelAr: "إيجار" },
      { id: "installment", labelAr: "مشترى بالتقسيط" },
      { id: "owned", labelAr: "ملك" },
      { id: "other", labelAr: "أخرى (حدد)", isOther: true },
    ];
    const findings = dictionaryFindings(
      fieldSchema({ housingOwnership: declared }),
      rule,
      registry
    );
    expect(codes(findings)).toEqual([
      ["error", "choice_option_without_band", null],
      ["error", "choice_band_undeclared", null],
    ]);
    expect(findings.map(finding => finding.path)).toEqual([
      "fieldSchema.fields[0].options",
      "fieldSchema.fields[0].options",
    ]);
    expect(findings[0].messageAr).toContain("«إيجار»");
    expect(findings[1].messageAr).toContain("«إيجار بعقد موثق»");
    // والمحرك فعلًا لا يطابق «rent» في هذه النسخة: يُحال بلا نقاط.
    const result = evaluateV2(rule, { housingOwnership: "rent" }, "applicant", {
      openDecisionCodes: OPEN,
    });
    expect(result.factors.find(item => item.factorId === housing.id)?.status).toBe("unmatched");
    // المتسق (كل شريحة لها خيار بمعرّف equals و«أخرى» مستثناة): لا نتيجة، وكذلك حقل لا يعلن خياراته أو حقل مرحلة المراجعة.
    expect(
      dictionaryFindings(
        fieldSchema({ housingOwnership: declared }),
        policyTemplatesV2.nafaqa,
        registry
      )
    ).toEqual([]);
    expect(dictionaryFindings(fieldSchema(), rule, registry)).toEqual([]);
    expect(
      dictionaryFindings(
        fieldSchema({ healthStatus: [{ id: "sick", labelAr: "مريض" }] }),
        policyTemplatesV2.nafaqa,
        registry
      )
    ).toEqual([]);
  });

  it("صف أطول من أعمدة النسخة المرجعية خطأ، فلا يفشل النشر في منتصف معاملته", () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      { fieldKey: "housingOwnership", sourceOptionId: "x".repeat(65), targetBandId: "rent" },
    ]);
    expect(codes(dictionaryFindings(fieldSchema(), rule, registry))).toContainEqual([
      "error",
      "dictionary_mapping_too_long",
      null,
    ]);
  });

  it("مدخل مشوّه لا يرمي", () => {
    expect(dictionaryFindings(null, null, registry)).toEqual([]);
    expect(
      dictionaryFindings(
        { fields: "x" },
        { schemaVersion: 2, dictionaryMappings: [null, 3, { fieldKey: 1 }] },
        registry
      )
    ).toEqual([]);
  });
});

describe("«ملك بالتقسيط» بلا ربط معتمد (category-names)", () => {
  const data = { monthlyIncome: 2500, dependents: 4, age: 40 };
  const housing = (rule: RuleSchemaV2, value: string, open: ReadonlySet<string> = OPEN) => {
    const evaluation = evaluateV2(rule, { ...data, housingOwnership: value }, "applicant", {
      openDecisionCodes: open,
    });
    return {
      evaluation,
      factor: evaluation.factors.find(factor => factor.factorId === "housing")!,
    };
  };

  it("في housingOwnership المربوط يُحال بـ [referral، decision_required(housing-mapping)] بلا نقاط «ملك»، ويوقف T12 بـ unmapped_option", () => {
    const rule = nafaqaWith(HOUSING_MAPPED);
    // «ملك» شريحته owned (نقاطها في صفر)، و«تمليك بقسط» installment بسبع: «ملك بالتقسيط» لا يُساوى بأيهما.
    expect(housing(rule, "owned").factor).toMatchObject({
      status: "matched",
      bandId: "owned",
      score: 0,
    });
    expect(housing(rule, "installment").factor).toMatchObject({
      status: "matched",
      bandId: "installment",
      score: 7,
    });
    const installments = housing(rule, "owned_installments");
    expect(installments.factor).toMatchObject({
      score: null,
      status: "unmatched",
      bandId: null,
      decisionCodes: ["housing-mapping"],
    });
    expect(installments.factor.appliedEffects.map(effect => effect.type)).toEqual([
      "referral",
      "decision_required",
    ]);
    expect(installments.evaluation.outputs?.decisionRequired.map(item => item.code)).toEqual([
      "housing-mapping",
    ]);
    expect(installments.evaluation.outcome).not.toBe("ineligible");
    const axes = policyApplicationAxes({
      currentVerification: "in_progress",
      outcome: installments.evaluation.outcome,
      tasks: [],
      evidence: [],
      openCompletionRequests: [],
      decisionCodes: installments.evaluation.outputs!.decisionRequired.map(item => item.code),
    });
    expect(axes).toMatchObject({ verification: "complete", stopReasonCode: "unmapped_option" });
  });

  it("صف بهدف «ملك» معلّق برمز housing-mapping المفتوح لا يعطي نقاط «ملك» حتى يُحسم", () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "owned_installments",
        targetBandId: "owned",
        decisionCode: "housing-mapping",
      },
    ]);
    expect(housing(rule, "owned_installments").factor).toMatchObject({
      score: null,
      bandId: null,
      decisionCodes: ["housing-mapping"],
    });
    // وبعد حسمه (الرمز غير مفتوح) يُقرأ الربط المعتمد إلى «ملك».
    expect(housing(rule, "owned_installments", new Set()).factor).toMatchObject({
      status: "matched",
      bandId: "owned",
    });
  });
});

describe("dictionaryMappingsView: الرمز الفعلي", () => {
  it("صف بلا هدف ولا رمز يُظهر رمز الحقل الذي يحيل به المحرك، وdecisionOpen على الرمز الفعلي، وdecisionCode كما في الصف", async () => {
    const rule = nafaqaWith([
      ...HOUSING_MAPPED,
      { fieldKey: "housingOwnership", sourceOptionId: "owned_installments", targetBandId: null },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "dev",
        targetBandId: "installment",
        decisionCode: "housing-mapping",
      },
      { fieldKey: "workStatus", sourceOptionId: "retired", targetBandId: null },
    ]);
    const view = await dictionaryMappingsView(
      null as never,
      { id: 1, status: "draft", ruleSchema: rule },
      new Set(["housing-mapping"])
    );
    const byOption = new Map(view.map(row => [row.sourceOptionId, row]));
    expect(byOption.get("owned_installments")).toEqual({
      fieldKey: "housingOwnership",
      sourceOptionId: "owned_installments",
      targetBandId: null,
      decisionCode: null,
      effectiveDecisionCode: "housing-mapping",
      decisionOpen: true,
    });
    expect(byOption.get("dev")).toMatchObject({
      decisionCode: "housing-mapping",
      effectiveDecisionCode: "housing-mapping",
      decisionOpen: true,
    });
    expect(byOption.get("rent")).toMatchObject({
      decisionCode: null,
      effectiveDecisionCode: null,
      decisionOpen: false,
    });
    // حقل لا بند ربط لمفهومه: الرمز الاحتياطي كما يحيل به المحرك (unmappedDecisionCode)، ومحسوم فليس مفتوحًا.
    expect(byOption.get("retired")).toMatchObject({
      decisionCode: null,
      effectiveDecisionCode: "category-names",
      decisionOpen: false,
    });
    // المحرك يحيل بالرمز نفسه.
    expect(
      evaluateV2(
        rule,
        {
          monthlyIncome: 3500,
          dependents: 6,
          age: 45,
          housingOwnership: "owned_installments",
          healthStatus: "healthy",
        },
        "review"
      ).factors.find(item => item.factorId === "housing")!.decisionCodes
    ).toEqual([byOption.get("owned_installments")!.effectiveDecisionCode]);
  });
});
