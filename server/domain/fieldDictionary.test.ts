import { describe, expect, it } from "vitest";
import { ANSWER_TYPES, fallbackAnswerType } from "@shared/rules/programFields";
import { FIELD_DEFINITION_KINDS } from "@shared/workflow/versioning";
import {
  DEFAULT_MONEY_VALUE_SCHEMA,
  FieldChangeConflict,
  classifyFieldChange,
  deriveFieldKind,
  fieldChangeMeaningLabelsAr,
  effectiveAnswerType,
  fieldUsageCauseOf,
  fieldUsageOf,
  validateFieldDefinition,
  type FieldSnapshot,
} from "./fieldDictionary";

const snapshot = (over: Partial<FieldSnapshot> = {}): FieldSnapshot => ({
  name: "نوع السكن",
  description: "وضع سكن الأسرة كما يظهر في الطلب.",
  unitLabel: null,
  defaultStage: "applicant",
  answerType: "single_choice",
  valueSchema: null,
  subject: null,
  options: [
    { id: "own", labelAr: "ملك" },
    { id: "rent", labelAr: "إيجار" },
  ],
  card: null,
  ...over,
});

describe("اشتقاق kind وnوع الإجابة الفعلي", () => {
  it("كل نوع إجابة يُشتق له kind صالح، والنص والمرفق والمتكرر لا يُجبرون على numeric_band أو select", () => {
    for (const type of ANSWER_TYPES)
      expect(FIELD_DEFINITION_KINDS).toContain(deriveFieldKind(type));
    for (const type of ["text", "attachment", "repeating"] as const)
      expect(["numeric_band", "select"]).not.toContain(deriveFieldKind(type));
    expect(deriveFieldKind("date")).toBe("date_compare");
    expect(deriveFieldKind("money")).toBe("numeric_band");
    expect(deriveFieldKind("multi_choice")).toBe("multi_select");
  });

  it("الاحتياطي شامل للأنواع الثمانية: كل صف بلا answerType يحسم نوعه أو يُعلن دور قواعد (null)", () => {
    for (const kind of FIELD_DEFINITION_KINDS) {
      const resolved = effectiveAnswerType({ kind, answerType: null, valueSchema: null });
      expect(resolved === null || ANSWER_TYPES.includes(resolved), kind).toBe(true);
      expect(resolved).toBe(fallbackAnswerType(kind, null).answerType);
    }
    expect(
      effectiveAnswerType({
        kind: "numeric_band",
        answerType: null,
        valueSchema: { type: "decimal", currency: "SAR" },
      })
    ).toBe("money");
    expect(
      effectiveAnswerType({
        kind: "numeric_band",
        answerType: null,
        valueSchema: { type: "integer" },
      })
    ).toBe("integer");
    expect(effectiveAnswerType({ kind: "select", answerType: "multi_choice" })).toBe(
      "multi_choice"
    );
  });
});

describe("التحقق من تعريف المفهوم", () => {
  it("يقبل تعريفًا متسقًا ويرفض تعارض kind مع answerType والخيارات المحجوزة والمكررة وغير المناسبة", () => {
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "single_choice",
        options: [{ id: "own", labelAr: "ملك" }],
        valueSchema: null,
      })
    ).toBeNull();
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "integer",
        options: null,
        valueSchema: null,
      })
    ).toMatch(/لا يناسب/);
    expect(
      validateFieldDefinition({
        kind: "control",
        answerType: "single_choice",
        options: null,
        valueSchema: null,
      })
    ).toMatch(/خيارًا واحدًا/);
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "single_choice",
        options: [{ id: "unknown", labelAr: "؟" }],
        valueSchema: null,
      })
    ).toMatch(/محجوز/);
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "single_choice",
        options: [
          { id: "a1", labelAr: "أ" },
          { id: "a1", labelAr: "ب" },
        ],
        valueSchema: null,
      })
    ).toMatch(/مكرر/);
    expect(
      validateFieldDefinition({
        kind: "numeric_band",
        answerType: "integer",
        options: [{ id: "a1", labelAr: "أ" }],
        valueSchema: null,
      })
    ).toMatch(/اختيار/);
    expect(
      validateFieldDefinition({
        kind: "numeric_band",
        answerType: "money",
        options: null,
        valueSchema: { type: "decimal", min: 5, max: 1 },
      })
    ).toMatch(/أكبر/);
  });
  it("شكل القيمة يجب أن يناسب نوع الإجابة الفعلي: المال عددي بعملة، والعدد والنسبة عدديان، والتاريخ date، والنص text", () => {
    const check = (
      answerType: "money" | "integer" | "percent" | "date" | "text",
      valueSchema: Parameters<typeof validateFieldDefinition>[0]["valueSchema"]
    ) =>
      validateFieldDefinition({
        kind: deriveFieldKind(answerType),
        answerType,
        options: null,
        valueSchema,
      });
    const MISMATCH = "شكل القيمة لا يناسب نوع الإجابة";
    expect(check("money", { type: "text" })).toContain(MISMATCH);
    expect(check("money", { type: "integer" })).toContain(MISMATCH);
    expect(check("money", { type: "date", currency: "SAR" })).toContain(MISMATCH);
    expect(check("date", { type: "integer" })).toContain(MISMATCH);
    expect(check("integer", { type: "text" })).toContain(MISMATCH);
    expect(check("percent", { type: "date" })).toContain(MISMATCH);
    expect(check("text", { type: "integer" })).toContain(MISMATCH);
    expect(check("money", { type: "integer", currency: "SAR" })).toBeNull();
    expect(check("money", { type: "decimal", unit: "SAR" })).toBeNull();
    expect(check("money", DEFAULT_MONEY_VALUE_SCHEMA)).toBeNull();
    expect(check("integer", { type: "integer", min: 0 })).toBeNull();
    expect(check("percent", { type: "decimal", max: 100 })).toBeNull();
    expect(check("date", { type: "date" })).toBeNull();
    expect(check("text", { type: "text" })).toBeNull();
    // النوع الفعلي المشتق (answerType NULL في صف قديم) يُفحص كذلك: numeric_band بعملة = money.
    expect(
      validateFieldDefinition({
        kind: "numeric_band",
        answerType: null,
        options: null,
        valueSchema: DEFAULT_MONEY_VALUE_SCHEMA,
      })
    ).toBeNull();
  });
});

describe("سجل الأثر وتصنيف التعديل", () => {
  const versions = [
    {
      versionId: 1,
      policyId: 1,
      policyName: "سياسة",
      versionNumber: 1,
      status: "published" as const,
      fieldSchema: {
        fields: [
          { id: "housing", dictionaryKey: "housingType" },
          { id: "x", itemFields: [{ id: "inner", dictionaryKey: "housingType" }] },
        ],
      },
      ruleSchema: {
        factors: [{ id: "f1", fieldId: "housingType" }],
        dictionaryMappings: [{ fieldKey: "housingType" }],
        conditions: [{ id: "c1", evaluation: { kind: "fact_boolean", factKey: "housingType" } }],
        controls: [],
      },
    },
    {
      versionId: 2,
      policyId: 1,
      policyName: "سياسة",
      versionNumber: 2,
      status: "draft" as const,
      fieldSchema: { fields: [{ id: "housingType" }] },
      ruleSchema: {},
    },
    {
      versionId: 3,
      policyId: 2,
      policyName: "أخرى",
      versionNumber: 1,
      status: "draft" as const,
      fieldSchema: { fields: [{ id: "age" }] },
      ruleSchema: { factors: [{ id: "a", fieldId: "age" }] },
    },
  ];
  it("يجمع الحقول والعوامل والشروط والربط لكل نسخة تشير إلى المفتاح، ولا يعدّ غيرها", () => {
    const usage = fieldUsageOf("housingType", versions);
    expect(usage.versions.map(v => v.versionId)).toEqual([1, 2]);
    expect(usage.versions[0]).toMatchObject({
      fields: ["housing", "inner"],
      factors: ["f1"],
      conditions: ["c1"],
      mappings: 1,
    });
    expect(usage).toMatchObject({ publishedCount: 1, draftCount: 1 });
    expect(fieldUsageOf("unused", versions).versions).toEqual([]);
  });

  it("نسخة منشورة تشير إلى المفتاح عبر الاستثناء أو محور الجدول أو الإرشاد أو مفتاح الحكم البشري فقط تُعدّ مستعملة", () => {
    const published = (ruleSchema: unknown) => [
      {
        versionId: 9,
        policyId: 5,
        policyName: "س",
        versionNumber: 1,
        status: "published" as const,
        fieldSchema: { fields: [] },
        ruleSchema,
      },
    ];
    const cases: Array<[string, unknown]> = [
      ["exceptions", { exceptions: [{ id: "e1", fieldId: "monthlyIncome" }] }],
      ["tables", { tables: [{ id: "t1", axes: [{ fieldKey: "monthlyIncome" }] }] }],
      ["guidance", { guidance: [{ id: "g1", appliesWhen: { factKey: "monthlyIncome" } }] }],
      [
        "judgment",
        {
          conditions: [
            { id: "j1", evaluation: { kind: "human_judgment", judgmentKey: "monthlyIncome" } },
          ],
        },
      ],
      [
        "judgmentControl",
        {
          controls: [
            { id: "j2", evaluation: { kind: "human_judgment", judgmentKey: "monthlyIncome" } },
          ],
        },
      ],
    ];
    for (const [name, rule] of cases) {
      const usage = fieldUsageOf("monthlyIncome", published(rule));
      expect(usage.publishedCount, name).toBe(1);
      expect(usage.versions[0].fields).toEqual([]);
    }
    expect(
      fieldUsageOf("monthlyIncome", published({ exceptions: [{ id: "e1", fieldId: "age" }] }))
        .publishedCount
    ).toBe(0);
  });
  it("خصوصية البطاقة (الحساسية والتعبئة المسبقة والصلاحية والجمهور) معنى لا عرض، وصياغة الغرض والمصدر والتصحيح وحدها عرض", () => {
    const withCard = (card: FieldSnapshot["card"]) => snapshot({ card });
    const base = withCard({
      purposeAr: "قراءة الاحتياج",
      sourceAr: "إقرار المتقدم",
      audienceAr: "الباحث",
      sensitivity: "sensitive",
      validityDays: 365,
      prefillable: false,
    });
    const after = (card: FieldSnapshot["card"]) => classifyFieldChange(base, withCard(card));
    const keep = {
      purposeAr: "قراءة الاحتياج",
      sourceAr: "إقرار المتقدم",
      audienceAr: "الباحث",
      sensitivity: "sensitive" as const,
      validityDays: 365,
      prefillable: false,
    };
    expect(after({ ...keep, sensitivity: "normal" })).toMatchObject({
      meaning: ["card.sensitivity"],
      display: [],
    });
    expect(after({ ...keep, prefillable: true })).toMatchObject({
      meaning: ["card.prefillable"],
      display: [],
    });
    expect(after({ ...keep, validityDays: 30 })).toMatchObject({
      meaning: ["card.validityDays"],
      display: [],
    });
    expect(after({ ...keep, audienceAr: "اللجنة" })).toMatchObject({
      meaning: ["card.audienceAr"],
      display: [],
    });
    // غياب prefillable يعادل false (إغلاق)، فلا يُعدّ تغييرًا؛ والانتقال منه إلى true معنى.
    const { prefillable: _drop, ...noPrefill } = keep;
    expect(classifyFieldChange(withCard(noPrefill), withCard(keep)).meaning).toEqual([]);
    expect(
      classifyFieldChange(withCard(noPrefill), withCard({ ...keep, prefillable: true })).meaning
    ).toEqual(["card.prefillable"]);
    // بطاقة جديدة من null بحساسية صريحة: معنى.
    expect(
      classifyFieldChange(snapshot(), withCard({ purposeAr: "غرض", sensitivity: "normal" })).meaning
    ).toEqual(["card.sensitivity"]);
    // الغرض والمصدر والتصحيح نصوص عرض (المصدر يبقى عرضًا صراحةً).
    expect(after({ ...keep, purposeAr: "صياغة أوضح للغرض" })).toMatchObject({
      display: ["card"],
      meaning: [],
    });
    expect(after({ ...keep, sourceAr: "مستند رسمي" })).toMatchObject({
      display: ["card"],
      meaning: [],
    });
    expect(after({ ...keep, correctionAr: "يصحح عبر الموظف" })).toMatchObject({
      display: ["card"],
      meaning: [],
    });
  });
  it("النسخة المتقاعدة تُعدّ في retiredCount (ما زالت سارية على الطلبات المثبتة عليها)، لا في المنشورة ولا المسودات", () => {
    const rows = [
      {
        versionId: 4,
        policyId: 3,
        policyName: "س",
        versionNumber: 1,
        status: "retired" as const,
        fieldSchema: { fields: [{ id: "oldKey" }] },
        ruleSchema: {},
      },
    ];
    expect(fieldUsageOf("oldKey", rows)).toMatchObject({
      publishedCount: 0,
      retiredCount: 1,
      draftCount: 0,
    });
  });
  it("قراءة صيغة الاستحقاق: sourceFieldKey في benefit_rules يجعل النسخة مستعملة للمفتاح", () => {
    const rows = [
      {
        versionId: 9,
        policyId: 5,
        policyName: "س",
        versionNumber: 1,
        status: "published" as const,
        fieldSchema: { fields: [] },
        ruleSchema: {},
        benefitSourceFieldKey: "annualRent",
      },
    ];
    const usage = fieldUsageOf("annualRent", rows);
    expect(usage).toMatchObject({ publishedCount: 1, draftCount: 0 });
    expect(usage.versions[0].other).toEqual(["benefit:sourceFieldKey"]);
    expect(fieldUsageOf("monthlyIncome", rows).versions).toEqual([]);
  });
  it("تعديل الاسم والبطاقة وتسمية الخيار عرض، والوصف والنوع وحذف الخيار وعلامة «أخرى» معنى، والإضافة تُرصد", () => {
    const base = snapshot();
    expect(classifyFieldChange(base, snapshot({ name: "وضع السكن" }))).toMatchObject({
      display: ["name"],
      meaning: [],
    });
    expect(classifyFieldChange(base, snapshot({ card: { purposeAr: "غرض" } })).display).toEqual([
      "card",
    ]);
    expect(
      classifyFieldChange(
        base,
        snapshot({
          options: [
            { id: "own", labelAr: "ملك خاص" },
            { id: "rent", labelAr: "إيجار" },
          ],
        })
      ).display
    ).toEqual(["optionLabel:own"]);
    expect(
      classifyFieldChange(base, snapshot({ description: "وصف آخر تمامًا للمفهوم." })).meaning
    ).toEqual(["description"]);
    expect(classifyFieldChange(base, snapshot({ answerType: "multi_choice" })).meaning).toEqual([
      "answerType",
    ]);
    expect(
      classifyFieldChange(base, snapshot({ options: [{ id: "own", labelAr: "ملك" }] }))
    ).toMatchObject({ meaning: ["optionRemoved"], removedOptions: ["rent"] });
    expect(
      classifyFieldChange(
        base,
        snapshot({ options: [...base.options, { id: "other", labelAr: "أخرى", isOther: true }] })
      )
    ).toMatchObject({ addedOptions: ["other"], meaning: [] });
    expect(
      classifyFieldChange(
        base,
        snapshot({ options: [{ id: "own", labelAr: "ملك", isOther: true }, base.options[1]] })
      ).meaning
    ).toEqual(["optionOther:own"]);
    expect(classifyFieldChange(base, snapshot())).toEqual({
      display: [],
      meaning: [],
      addedOptions: [],
      removedOptions: [],
    });
  });

  it("خطأ التعارض يحمل سجل الأثر ويُستخرج من cause", () => {
    const usage = fieldUsageOf("housingType", versions);
    expect(fieldUsageCauseOf({ cause: new FieldChangeConflict("x", usage) })).toBe(usage);
    expect(fieldUsageCauseOf({ cause: new Error("x") })).toBeNull();
    expect(fieldUsageCauseOf(null)).toBeNull();
  });
});

// رسالة رفض تعديل المعنى بأسماء عربية، والرموز في سجل التدقيق وحده.
describe("أسماء تغيير المعنى في رسالة الرفض", () => {
  it("يسمي كل رمز باسم عربي، ويسمي علامة «أخرى» بنص الخيار، بلا تكرار ولا حرف لاتيني", () => {
    const labels = fieldChangeMeaningLabelsAr(
      [
        "card.sensitivity",
        "card.prefillable",
        "card.validityDays",
        "card.audienceAr",
        "description",
        "answerType",
        "valueSchema",
        "subject",
        "optionRemoved",
        "optionOther:own",
        "optionOther:gone",
        "description",
      ],
      [{ id: "own", labelAr: "ملك" }]
    );
    expect(labels).toEqual([
      "حساسية البيانات",
      "التعبئة المسبقة",
      "مدة الصلاحية",
      "من يرى القيمة",
      "الوصف",
      "نوع الإجابة",
      "شكل القيمة",
      "الموضوع",
      "حذف خيار",
      "علامة «أخرى» في خيار «ملك»",
      "علامة «أخرى» في خيار",
    ]);
    expect(labels.join(" ")).not.toMatch(/[A-Za-z]/);
    expect(fieldChangeMeaningLabelsAr(["somethingNew"])).toEqual(["تعريف المفهوم"]);
  });
  it("رسالتا الخيار بلغة العمل بلا كلمة إنجليزية", () => {
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "single_choice",
        options: [{ id: "Bad id", labelAr: "أ" }],
        valueSchema: null,
      })
    ).not.toMatch(/[A-Za-z]/);
    expect(
      validateFieldDefinition({
        kind: "select",
        answerType: "single_choice",
        options: [{ id: "x1", labelAr: "أخرى", isOther: true }],
        valueSchema: null,
      })
    ).toContain("خيار «أخرى (حدد)» يُضاف من زر");
  });
});
