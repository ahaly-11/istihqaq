import { describe, expect, it } from "vitest";
import { OTHER_TEXT_MAX, OTHER_TEXT_MIN, otherTextKey } from "@shared/rules/dictionaryV2";
import { evaluateV2, policyTemplates, type RuleSchemaV2 } from "../rulesEngine";
import {
  PROXY_AUTHORIZATION_DOCUMENT_TYPE,
  completionDataPatchIssue,
  completionItemsAr,
  completionReadinessIssue,
  normalizeCompletionItems,
  normalizeCompletionPatch,
  normalizeIntakeData,
  applicantDataBoundsIssue,
  otherSpecifyIssues,
  proxyCapacityIssue,
  proxySubmissionIssue,
  validateApplicationAgainstPolicy,
} from "./applicationValidation";
import { canPublishPolicyVersion, nextPolicyVersion } from "./policyVersioning";

describe("اكتمال الطلب وإصدارات السياسة", () => {
  it("يعامل الحقل المكون من مسافات فقط كقيمة غير مدخلة لا كصفر", () => {
    const schema = {
      fields: [
        {
          id: "monthlyIncome",
          label: "الدخل الشهري",
          kind: "numeric_band" as const,
          stage: "applicant",
          required: true,
        },
      ],
      requiredDocuments: [],
    };
    expect(validateApplicationAgainstPolicy({ monthlyIncome: "   " }, [], schema)).toMatchObject({
      valid: false,
      message: expect.stringContaining("الدخل الشهري"),
    });
    expect(validateApplicationAgainstPolicy({ monthlyIncome: " 2500 " }, [], schema).valid).toBe(
      true
    );
    expect(validateApplicationAgainstPolicy({ monthlyIncome: "abc" }, [], schema)).toMatchObject({
      valid: false,
      message: expect.stringContaining("رقمًا"),
    });
    const optional = { fields: [{ ...schema.fields[0], required: false }], requiredDocuments: [] };
    expect(validateApplicationAgainstPolicy({ monthlyIncome: "  " }, [], optional).valid).toBe(
      true
    );
  });

  it("يرقم النسخ ولا يسمح بنشر نسخة ليست مسودة", () => {
    expect(nextPolicyVersion([])).toBe(1);
    expect(nextPolicyVersion([1, 2, 4])).toBe(5);
    expect(canPublishPolicyVersion("draft")).toBe(true);
    expect(canPublishPolicyVersion("published")).toBe(false);
  });
});

describe("شروط التقديم بالنيابة", () => {
  it("يرفض التقديم بالنيابة بلا مستند إثبات الصفة", () => {
    expect(
      proxySubmissionIssue({ capacity: "relative", documentTypes: ["identity", "family_record"] })
    ).toContain("مستند إثبات الصفة");
  });

  it("يطلب شرح الصفة عند اختيار «أخرى» ويقبل المكتمل", () => {
    expect(
      proxySubmissionIssue({
        capacity: "other",
        capacityNote: " ",
        documentTypes: [PROXY_AUTHORIZATION_DOCUMENT_TYPE],
      })
    ).toContain("اشرح صفتك");
    expect(
      proxySubmissionIssue({
        capacity: "other",
        capacityNote: "جار يرعى الأسرة",
        documentTypes: [PROXY_AUTHORIZATION_DOCUMENT_TYPE],
      })
    ).toBeNull();
    expect(
      proxySubmissionIssue({
        capacity: "guardian",
        documentTypes: ["identity", PROXY_AUTHORIZATION_DOCUMENT_TYPE],
      })
    ).toBeNull();
  });
});

describe("بنود طلب الاستكمال من قائمة معرّفة (T05 وT10 وT20i)", () => {
  const schema = {
    fields: [
      {
        id: "monthlyIncome",
        label: "إجمالي الدخل الشهري",
        kind: "numeric_band" as const,
        stage: "applicant",
        required: true,
      },
      {
        id: "verifiedIncome",
        label: "الدخل الموثق",
        kind: "numeric_band" as const,
        stage: "review",
      },
    ],
    requiredDocuments: [{ id: "identity", label: "صورة الهوية" }, "family_record"],
  };

  it("يأخذ اسم البند من النسخة نفسها لا من الموظف، ويجمع الأسماء بالفاصلة العربية", () => {
    const result = normalizeCompletionItems(schema, [
      { code: "id_copy", documentType: "identity", labelAr: "اسم يكتبه الموظف" },
      { code: "income", factKey: "monthlyIncome" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items.map(item => item.labelAr)).toEqual(["صورة الهوية", "إجمالي الدخل الشهري"]);
    expect(result.items.every(item => item.howToSubmitAr.length > 10)).toBe(true);
    expect(completionItemsAr(result.items)).toBe("صورة الهوية، إجمالي الدخل الشهري");
  });

  it("يقبل نوع مستند خارج القائمة المطلوبة باسم عربي صريح، ويرفض اسمًا فيه رمز لاتيني أو بلا اسم", () => {
    expect(
      normalizeCompletionItems(schema, [
        { code: "lease", documentType: "rent_contract", labelAr: "عقد الإيجار الموثق" },
      ])
    ).toMatchObject({
      ok: true,
      items: [{ labelAr: "عقد الإيجار الموثق", documentType: "rent_contract" }],
    });
    expect(
      normalizeCompletionItems(schema, [
        { code: "lease", documentType: "rent_contract", labelAr: "rent_contract" },
      ])
    ).toMatchObject({ ok: false });
    expect(
      normalizeCompletionItems(schema, [{ code: "lease", documentType: "rent_contract" }])
    ).toMatchObject({ ok: false });
    // مستند مطلوب بلا اسم في النسخة يأخذ اسم الموظف العربي.
    expect(
      normalizeCompletionItems(schema, [
        { code: "family", documentType: "family_record", labelAr: "سجل الأسرة" },
      ])
    ).toMatchObject({ ok: true, items: [{ labelAr: "سجل الأسرة" }] });
  });

  it("يرفض حقيقة لا يملك المتقدم إدخالها، وبندًا بلا نوع مستند ولا حقيقة، والرموز المكررة، وأكثر من 20 بندًا", () => {
    expect(
      normalizeCompletionItems(schema, [{ code: "v", factKey: "verifiedIncome" }])
    ).toMatchObject({ ok: false, message: expect.stringContaining("المتقدم") });
    expect(
      normalizeCompletionItems(schema, [{ code: "x", factKey: "unknownField" }])
    ).toMatchObject({ ok: false });
    expect(normalizeCompletionItems(schema, [{ code: "x" }])).toMatchObject({ ok: false });
    expect(
      normalizeCompletionItems(schema, [
        { code: "a", factKey: "monthlyIncome" },
        { code: "a", documentType: "identity" },
      ])
    ).toMatchObject({ ok: false, message: expect.stringContaining("مكرر") });
    expect(normalizeCompletionItems(schema, [])).toMatchObject({ ok: false });
    expect(
      normalizeCompletionItems(
        schema,
        Array.from({ length: 21 }, (_, index) => ({ code: `d${index}`, documentType: "identity" }))
      )
    ).toMatchObject({ ok: false });
  });

  it("يقصر dataPatch على حقول مرحلة المتقدم في النسخة وبقيم بسيطة", () => {
    expect(completionDataPatchIssue(schema, { monthlyIncome: 2500 })).toBeNull();
    expect(completionDataPatchIssue(schema, { verifiedIncome: 2500 })).toContain("الدخل الموثق");
    expect(completionDataPatchIssue(schema, { injected: "x" })).not.toBeNull();
    expect(completionDataPatchIssue(schema, { monthlyIncome: { nested: true } })).not.toBeNull();
  });

  it("لا يُرسل الاستكمال حتى يكتمل كل بند: مستند مرحلي لكل بند مستند، وقيمة لكل بند حقيقة", () => {
    const items = [
      {
        code: "id_copy",
        labelAr: "صورة الهوية",
        howToSubmitAr: "أرفقها",
        documentType: "identity",
      },
      {
        code: "income",
        labelAr: "إجمالي الدخل الشهري",
        howToSubmitAr: "أدخله",
        factKey: "monthlyIncome",
      },
    ];
    expect(completionReadinessIssue(items, [], {})).toMatchObject({
      code: "missing_documents",
      message: expect.stringContaining("صورة الهوية"),
    });
    expect(completionReadinessIssue(items, [{ completionItemCode: "id_copy" }], {})).toMatchObject({
      code: "missing_data",
      message: expect.stringContaining("إجمالي الدخل الشهري"),
    });
    expect(
      completionReadinessIssue(items, [{ completionItemCode: "id_copy" }], { monthlyIncome: "  " })
    ).toMatchObject({ code: "missing_data" });
    expect(
      completionReadinessIssue(items, [{ completionItemCode: "id_copy" }], { monthlyIncome: 2500 })
    ).toBeNull();
    // البند المرحّل (بلا نوع مستند ولا حقيقة) يكفيه أي مستند مرحلي أو أي قيمة.
    const legacy = [{ code: "legacy_requested_items", labelAr: "المطلوب", howToSubmitAr: "أرسله" }];
    expect(completionReadinessIssue(legacy, [], {})).toMatchObject({ code: "missing_documents" });
    expect(
      completionReadinessIssue(legacy, [{ completionItemCode: "legacy_requested_items" }], {})
    ).toBeNull();
    expect(completionReadinessIssue(legacy, [], { monthlyIncome: 100 })).toBeNull();
  });
});

describe("مسودة المدخل بالنيابة بلا مرفقات", () => {
  it("تفحص المسودة الصفة وشرحها وحدهما، ومستند الصفة يُشترط عند التقديم", () => {
    expect(proxyCapacityIssue({ capacity: "other", capacityNote: "" })).toContain("اشرح صفتك");
    expect(proxyCapacityIssue({ capacity: "relative" })).toBeNull();
    expect(proxySubmissionIssue({ capacity: "relative", documentTypes: [] })).toContain(
      "مستند إثبات الصفة"
    );
  });
});

describe("«أخرى (حدد)» (choice-lists: أسرة من 10 مع قائمة 1 إلى 9)", () => {
  const sizes = Array.from({ length: 9 }, (_, index) => ({
    id: String(index + 1),
    labelAr: String(index + 1),
  }));
  const schema = {
    fields: [
      {
        id: "familySize",
        label: "عدد أفراد الأسرة",
        kind: "select" as const,
        stage: "applicant",
        required: true,
        options: [...sizes, { id: "other", labelAr: "أخرى (حدد)", isOther: true }],
      },
      {
        id: "housingOwnership",
        label: "ملكية السكن",
        kind: "select" as const,
        stage: "applicant",
        required: true,
        options: [
          { id: "rent", labelAr: "إيجار" },
          { id: "x_more", labelAr: "غير ذلك (حدد)", isOther: true },
        ],
      },
      {
        id: "maritalStatus",
        label: "الحالة الاجتماعية",
        kind: "select" as const,
        stage: "applicant",
      },
      { id: "notes", label: "ملاحظات", stage: "applicant" },
    ],
    requiredDocuments: [],
  };
  const complete = { familySize: "4", housingOwnership: "rent" };

  it("«أخرى» بلا نص = بيانات ناقصة (missing_data في T02) برسالة تسمّي الحقل، لا رفض للاستحقاق", () => {
    expect(otherSpecifyIssues(schema, { ...complete, familySize: "other" })).toEqual([
      { fieldId: "familySize", messageAr: expect.stringContaining("عدد أفراد الأسرة") },
    ]);
    expect(
      otherSpecifyIssues(schema, {
        ...complete,
        familySize: "other",
        [otherTextKey("familySize")]: "   ",
      })
    ).toHaveLength(1);
    expect(
      otherSpecifyIssues(schema, { ...complete, familySize: "other", familySizeOtherText: "ا" })
    ).toHaveLength(1);
    expect(
      otherSpecifyIssues(schema, {
        ...complete,
        familySize: "other",
        familySizeOtherText: "ب".repeat(OTHER_TEXT_MAX + 1),
      })[0].messageAr
    ).toContain(String(OTHER_TEXT_MAX));
    // خيار isOther بمعرّف غير «other»، ومعرّف «other» في حقل اختيار لم يعلن خياراته (الاصطلاح نفسه الذي يقرؤه المحرك).
    expect(otherSpecifyIssues(schema, { ...complete, housingOwnership: "x_more" })).toEqual([
      { fieldId: "housingOwnership", messageAr: expect.stringContaining("غير ذلك (حدد)") },
    ]);
    expect(
      otherSpecifyIssues(schema, { ...complete, maritalStatus: "other" }).map(
        issue => issue.fieldId
      )
    ).toEqual(["maritalStatus"]);
    // حقل نص حر قيمته «other» ليس خيار «أخرى».
    expect(otherSpecifyIssues(schema, { ...complete, notes: "other" })).toEqual([]);
    const result = validateApplicationAgainstPolicy(
      { ...complete, familySize: "other" },
      [],
      schema
    );
    expect(result).toMatchObject({ valid: false, message: expect.stringContaining("أخرى (حدد)") });
  });

  it("أسرة من 10 تختار «أخرى (حدد)» وتكتب العدد فيُقبل الطلب (لا يُرفض استحقاق غير منصوص عليه)", () => {
    const data = { ...complete, familySize: "other", familySizeOtherText: " 10 أفراد " };
    expect(otherSpecifyIssues(schema, data)).toEqual([]);
    expect(validateApplicationAgainstPolicy(data, [], schema)).toEqual({
      valid: true,
      message: null,
    });
    expect(
      otherSpecifyIssues(schema, {
        ...complete,
        familySize: "other",
        familySizeOtherText: "ب".repeat(OTHER_TEXT_MIN),
      })
    ).toEqual([]);
    // نص «أخرى» مسموح في dataPatch الاستكمال لحقل اختيار من مرحلة المتقدم، ولا يُقبل لغيره.
    expect(completionDataPatchIssue(schema, { familySizeOtherText: "10 أفراد" })).toBeNull();
    expect(completionDataPatchIssue(schema, { notesOtherText: "x" })).not.toBeNull();
    expect(
      completionDataPatchIssue(schema, { familySizeOtherText: "ب".repeat(OTHER_TEXT_MAX + 1) })
    ).not.toBeNull();
  });

  it("«أخرى» بنصها تُحال [referral] بلا نقاط ولا رمز قرار، والنتيجة مراجعة لا عدم أهلية", () => {
    const rule: RuleSchemaV2 = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 10 },
      factors: [
        {
          id: "family",
          label: "عدد أفراد الأسرة",
          fieldId: "familySize",
          kind: "select",
          stage: "applicant",
          required: true,
          matchPolicy: "unique",
          bands: sizes.map(size => ({
            id: `n${size.id}`,
            label: size.labelAr,
            equals: size.id,
            effects: [{ type: "score" as const, points: Number(size.id) }],
          })),
        },
      ],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      dictionaryMappings: sizes.map(size => ({
        fieldKey: "familySize",
        sourceOptionId: size.id,
        targetBandId: `n${size.id}`,
      })),
    } as unknown as RuleSchemaV2;
    const other = evaluateV2(
      rule,
      { familySize: "other", familySizeOtherText: "10" },
      "applicant",
      { openDecisionCodes: new Set() }
    );
    expect(other.factors[0]).toMatchObject({
      status: "unmatched",
      score: null,
      bandId: null,
      decisionCodes: [],
    });
    expect(other.factors[0].appliedEffects).toEqual([
      expect.objectContaining({ type: "referral", code: "other_specify" }),
    ]);
    expect(other.outputs.decisionRequired).toEqual([]);
    expect(other.outcome).not.toBe("ineligible");
    expect(
      evaluateV2(rule, { familySize: "9" }, "applicant", { openDecisionCodes: new Set() })
        .factors[0]
    ).toMatchObject({ status: "matched", score: 9 });
  });
});

describe("مصدر الخيارات الواحد يفرضه الخادم، ونص «أخرى» في الاستكمال", () => {
  // حقل مربوط من مرحلة المتقدم يعلن [single, married, other]، وشرائح عامله [single, married, widowed]، وصفوف ربط لـ single وmarried.
  const schema = {
    fields: [
      {
        id: "maritalStatus",
        label: "الحالة الاجتماعية",
        kind: "select" as const,
        stage: "applicant",
        required: true,
        options: [
          { id: "single", labelAr: "أعزب" },
          { id: "married", labelAr: "متزوج" },
          { id: "other", labelAr: "أخرى (حدد)", isOther: true },
        ],
      },
      {
        id: "familySize",
        label: "عدد أفراد الأسرة",
        kind: "select" as const,
        stage: "applicant",
        options: [
          { id: "4", labelAr: "4" },
          { id: "other", labelAr: "أخرى (حدد)", isOther: true },
        ],
      },
      {
        id: "healthStatus",
        label: "الحالة الصحية",
        kind: "select" as const,
        stage: "review",
        options: [{ id: "chronic", labelAr: "مزمن" }],
      },
      { id: "employment", label: "العمل", kind: "select" as const, stage: "applicant" },
    ],
    requiredDocuments: [],
  };
  const rule = {
    schemaVersion: 2,
    boundaryConvention: "lower_inclusive_upper_exclusive",
    assessmentPattern: "score_threshold",
    scoring: { threshold: 1 },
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
          label: id,
          equals: id,
          effects: [{ type: "score" as const, points: 1 }],
        })),
      },
    ],
    conditions: [],
    controls: [],
    groups: [],
    tables: [],
    pendingDecisions: [],
    dictionaryMappings: ["single", "married"].map(id => ({
      fieldKey: "maritalStatus",
      sourceOptionId: id,
      targetBandId: id,
    })),
  } as unknown as RuleSchemaV2;

  it("قيمة خارج الخيارات المعلنة (شريحة غير معلنة أو قيمة API عشوائية) لا تُقبل، فلا يصل المحرك category-names الاحتياطي", () => {
    for (const value of ["widowed", "anything", " other_x "]) {
      expect(
        validateApplicationAgainstPolicy({ maritalStatus: value }, [], schema),
        value
      ).toMatchObject({
        valid: false,
        message: expect.stringContaining("«الحالة الاجتماعية» من القائمة"),
      });
    }
    expect(validateApplicationAgainstPolicy({ maritalStatus: "married" }, [], schema)).toEqual({
      valid: true,
      message: null,
    });
    expect(
      validateApplicationAgainstPolicy(
        { maritalStatus: "other", maritalStatusOtherText: "منفصل" },
        [],
        schema
      )
    ).toEqual({ valid: true, message: null });
    // الرقم يقارن بنصه، والحقل الاختياري الفارغ لا يُفحص، وحقل لم يعلن خياراته وحقل مرحلة المراجعة لا يُقيَّدان هنا.
    expect(
      validateApplicationAgainstPolicy({ maritalStatus: "single", familySize: 4 }, [], schema).valid
    ).toBe(true);
    expect(
      validateApplicationAgainstPolicy({ maritalStatus: "single", familySize: "  " }, [], schema)
        .valid
    ).toBe(true);
    expect(
      validateApplicationAgainstPolicy(
        { maritalStatus: "single", employment: "any", healthStatus: "x" },
        [],
        schema
      ).valid
    ).toBe(true);
    expect(
      validateApplicationAgainstPolicy({ maritalStatus: "single", familySize: "9" }, [], schema)
    ).toMatchObject({ valid: false, message: expect.stringContaining("«عدد أفراد الأسرة»") });
    // الثابت: كل قيمة يقبلها الخادم لا يصدر محركها decision_required (الاحتياطي).
    for (const data of [
      { maritalStatus: "single" },
      { maritalStatus: "married" },
      { maritalStatus: "other", maritalStatusOtherText: "منفصل" },
      { maritalStatus: "widowed" },
      { maritalStatus: "anything" },
    ]) {
      if (!validateApplicationAgainstPolicy(data, [], schema).valid) continue;
      expect(
        evaluateV2(rule, data, "applicant", { openDecisionCodes: new Set(["housing-mapping"]) })
          .outputs.decisionRequired,
        JSON.stringify(data)
      ).toEqual([]);
    }
    // والاستكمال (T06) بالقيد نفسه.
    expect(completionDataPatchIssue(schema, { maritalStatus: "widowed" })).toContain(
      "«الحالة الاجتماعية» من القائمة"
    );
    expect(completionDataPatchIssue(schema, { maritalStatus: "married" })).toBeNull();
  });

  it("dataPatch الاستكمال لا يترك «أخرى» بلا نص: لا تحويل إلى «أخرى» بلا نصها، ولا مسح نص قائم أو تقصيره", () => {
    const key = otherTextKey("maritalStatus");
    // التحويل إلى «أخرى» بلا نص في الدفعة نفسها.
    expect(completionDataPatchIssue(schema, { maritalStatus: "other" })).toContain("اكتب ما ينطبق");
    expect(completionDataPatchIssue(schema, { maritalStatus: "other", [key]: " " })).toContain(
      "اكتب ما ينطبق"
    );
    expect(completionDataPatchIssue(schema, { maritalStatus: "other", [key]: "منفصل" })).toBeNull();
    // مسح النص القائم أو تقصيره دون تغيير الاختيار.
    expect(completionDataPatchIssue(schema, { [key]: "" })).toContain("اكتب ما ينطبق");
    expect(completionDataPatchIssue(schema, { [key]: null })).toContain("اكتب ما ينطبق");
    expect(completionDataPatchIssue(schema, { [key]: "x" })).toContain("اكتب ما ينطبق");
    expect(completionDataPatchIssue(schema, { [key]: "ب".repeat(OTHER_TEXT_MAX + 1) })).toContain(
      String(OTHER_TEXT_MAX)
    );
    expect(completionDataPatchIssue(schema, { [key]: "منفصل منذ سنة" })).toBeNull();
    // ترك «أخرى» إلى خيار معلن يسمح بمسح النص في الدفعة نفسها.
    expect(completionDataPatchIssue(schema, { maritalStatus: "married", [key]: "" })).toBeNull();
    expect(completionDataPatchIssue(schema, { maritalStatus: "married", [key]: null })).toBeNull();
  });
});

describe("تطبيع المدخلات والتحقق المشترك", () => {
  const f = (
    id: string,
    label: string,
    answerType: string,
    extra: Record<string, unknown> = {}
  ) => ({
    id,
    dictionaryKey: id,
    label,
    stage: "applicant",
    required: false,
    answerType,
    ...extra,
  });
  const schema = {
    traceabilityVersion: 1,
    requiredDocuments: [],
    fields: [
      f("income", "الدخل", "money", { required: true }),
      f("hasDebt", "دين", "single_choice", {
        required: true,
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "no", labelAr: "لا" },
        ],
      }),
      f("debt", "مبلغ الدين", "money", {
        required: true,
        showWhen: { op: "equals", field: "hasDebt", value: "yes" },
      }),
      f("aids", "المساعدات", "multi_choice", { options: [{ id: "cash", labelAr: "نقدي" }] }),
    ],
  } as never;

  it("الأرقام العربية تُقبل، والمفتاح غير المعلن يُسقط، والمخفي علامة ولا يُطلب", () => {
    const result = normalizeIntakeData(
      { fieldSchema: schema },
      { income: "٢٠٠٠", hasDebt: "no", debt: 5, extra: "x" },
      "submit"
    );
    expect(result).toEqual({
      ok: true,
      data: { income: 2000, hasDebt: "no", debt: "not_applicable" },
    });
    expect(validateApplicationAgainstPolicy({ income: 2000, hasDebt: "no" }, [], schema)).toEqual({
      valid: true,
      message: null,
    });
    expect(
      validateApplicationAgainstPolicy({ income: 2000, hasDebt: "yes" }, [], schema)
    ).toMatchObject({ valid: false, message: expect.stringContaining("مبلغ الدين") });
  });

  it("الخيار المتعدد غير المعلن يُرفض، والمعلن يُقبل في المدقق المشترك", () => {
    expect(
      validateApplicationAgainstPolicy(
        { income: 1, hasDebt: "no", aids: [{ id: "ghost" }] },
        [],
        schema
      )
    ).toMatchObject({ valid: false, message: expect.stringContaining("المساعدات") });
    expect(
      validateApplicationAgainstPolicy(
        { income: 1, hasDebt: "no", aids: [{ id: "cash" }] },
        [],
        schema
      ).valid
    ).toBe(true);
  });

  it("الحدود: عمق وحجم وعدد عقد قبل أي معالجة، برسالة عربية", () => {
    let deep: unknown = "x";
    for (let i = 0; i < 12; i += 1) deep = { n: deep };
    expect(applicantDataBoundsIssue(deep)).toContain("أعمق");
    expect(applicantDataBoundsIssue({ a: "ا".repeat(30_000) })).toContain("حجم البيانات");
    expect(applicantDataBoundsIssue(Array.from({ length: 20_000 }, () => 1))).toContain(
      "حجم البيانات"
    );
    expect(applicantDataBoundsIssue({ a: 1, b: [1, 2, { c: "د" }] })).toBeNull();
    expect(
      normalizeIntakeData(
        { fieldSchema: schema },
        { income: 1, hasDebt: "no", blob: "ا".repeat(30_000) },
        "submit"
      )
    ).toMatchObject({ ok: false, message: expect.stringContaining("حجم البيانات") });
  });

  it("المسودة تقبل النقص وتحفظ المركّب كما كتبه، والتقديم يرفض الخلل الصريح", () => {
    expect(
      normalizeIntakeData({ fieldSchema: schema }, { aids: [{ id: "cash" }] }, "draft")
    ).toEqual({ ok: true, data: { aids: [{ id: "cash" }] } });
    expect(normalizeIntakeData({ fieldSchema: schema }, { income: "abc" }, "draft")).toMatchObject({
      ok: false,
    });
  });

  it("دفعة الاستكمال: تخرج مفاتيح الدفعة المطبَّعة وحدها، والمخفي علامة، والممسوح null، ولا يمسّ المحفوظ", () => {
    const stored = { income: 1, hasDebt: "yes", debt: 7 };
    expect(
      normalizeCompletionPatch({ fieldSchema: schema }, stored, {
        hasDebt: "no",
        debt: 9,
        income: "٣",
      })
    ).toEqual({ ok: true, data: { hasDebt: "no", debt: "not_applicable", income: 3 } });
    expect(normalizeCompletionPatch({ fieldSchema: schema }, stored, { income: null })).toEqual({
      ok: true,
      data: { income: null },
    });
  });
});

describe("حدود ما يقبله التطبيع القديم", () => {
  const MINI = {
    fields: [
      { id: "fullName", label: "الاسم", kind: "select", stage: "applicant", required: true },
      {
        id: "monthlyIncome",
        label: "إجمالي الدخل الشهري",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
      },
    ],
    requiredDocuments: ["identity"],
  } as never;

  it("عامل مرحلة المراجعة لا يمرّ من مدخل المتقدم ولا مفتاح غير معلن", () => {
    const result = normalizeIntakeData(
      { fieldSchema: MINI, ruleSchema: policyTemplates.nafaqa },
      { fullName: "x", monthlyIncome: "١٠٠", healthStatus: "disability", injected: "y" },
      "submit"
    );
    expect(result).toMatchObject({ ok: true });
    const data = (result as { data: Record<string, unknown> }).data;
    expect(data).not.toHaveProperty("healthStatus");
    expect(data).not.toHaveProperty("injected");
    expect(data.monthlyIncome).toBe(100);
  });

  it("نموذج قديم غير صالح للتطبيع لا يفتح الباب: لا يبقى إلا قيم بسيطة لمفاتيح معلنة من المتقدم", () => {
    const bad = {
      fields: [
        { id: "bad id!", kind: "numeric_band", stage: "applicant" },
        { id: "note", kind: "select", stage: "applicant" },
        { id: "internal", kind: "select", stage: "review" },
      ],
    } as never;
    const result = normalizeIntakeData(
      { fieldSchema: bad },
      { injected: "x", deep: { a: 1 }, note: "ok", internal: "z", "bad id!": 5 },
      "submit"
    );
    expect(result).toEqual({ ok: true, data: { note: "ok", "bad id!": 5 } });
    expect(normalizeIntakeData({ fieldSchema: bad }, { note: { a: 1 } }, "submit")).toEqual({
      ok: true,
      data: {},
    });
    expect(
      normalizeIntakeData(
        { fieldSchema: { ...(bad as object), traceabilityVersion: 1 } as never },
        { injected: "x" },
        "submit"
      )
    ).toMatchObject({ ok: false });
  });

  it("رسالة القيمة غير الصالحة تعرض تسمية الحقل العربية لا معرّفه الداخلي", () => {
    const noOptions = {
      fields: [
        { id: "internal_code_7", label: "نوع السكن", kind: "select", stage: "applicant" },
        { id: "no_label_9", kind: "select", stage: "applicant" },
      ],
    } as never;
    const withLabel = normalizeIntakeData(
      { fieldSchema: noOptions },
      { internal_code_7: { a: 1 } },
      "submit"
    );
    expect(withLabel).toMatchObject({ ok: false, message: expect.stringContaining("نوع السكن") });
    expect((withLabel as { message: string }).message).not.toContain("internal_code_7");
    const noLabel = normalizeIntakeData(
      { fieldSchema: noOptions },
      { no_label_9: { a: 1 } },
      "submit"
    );
    expect(noLabel).toMatchObject({ ok: false });
    expect((noLabel as { message: string }).message).not.toContain("no_label_9");
    expect((noLabel as { message: string }).message).toMatch(/[؀-ۿ]/);
  });
});

describe("علامة not_applicable وتبعية البوابة والمسودة المركّبة", () => {
  const f = (
    id: string,
    label: string,
    answerType: string,
    extra: Record<string, unknown> = {}
  ) => ({
    id,
    dictionaryKey: id,
    label,
    stage: "applicant",
    required: false,
    answerType,
    ...extra,
  });
  const gate = { op: "equals", field: "hasDebt", value: "yes" };
  const schema = {
    traceabilityVersion: 1,
    requiredDocuments: [],
    fields: [
      f("hasDebt", "هل عليك دين", "single_choice", {
        required: true,
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "no", labelAr: "لا" },
        ],
      }),
      f("debtType", "نوع الدين", "single_choice", {
        required: true,
        showWhen: gate,
        options: [
          { id: "bank", labelAr: "بنك" },
          { id: "person", labelAr: "شخص" },
          { id: "other", labelAr: "أخرى (حدد)", isOther: true },
        ],
      }),
      {
        id: "debtBand",
        label: "قسط الدين",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
        showWhen: gate,
      },
      f("debtAmount", "مبلغ الدين", "money", { required: true, showWhen: gate }),
      f("children", "الأبناء", "repeating", {
        maxItems: 5,
        itemFields: [
          f("childName", "اسم الابن", "text", { required: true }),
          f("childAge", "عمر الابن", "integer", { required: true }),
        ],
      }),
      f("aids", "المساعدات", "multi_choice", {
        options: [
          { id: "cash", labelAr: "نقدي" },
          { id: "food", labelAr: "غذائي", countable: true },
        ],
      }),
    ],
  } as never;
  const policy = { fieldSchema: schema };

  it("المدقق القديم يقبل علامة not_applicable التي يكتبها التطبيع لحقل مخفي (اختيار مفرد ورقمي قديم وأخرى)", () => {
    const normalized = normalizeIntakeData(policy, { hasDebt: "no" }, "submit");
    expect(normalized).toEqual({
      ok: true,
      data: {
        hasDebt: "no",
        debtType: "not_applicable",
        debtBand: "not_applicable",
        debtAmount: "not_applicable",
      },
    });
    expect(
      validateApplicationAgainstPolicy(
        (normalized as { data: Record<string, unknown> }).data,
        [],
        schema
      )
    ).toEqual({ valid: true, message: null });
    // البوابة المفتوحة تبقى تُطلب وتُفحص كما كانت.
    expect(
      validateApplicationAgainstPolicy(
        { hasDebt: "yes", debtType: "not_applicable", debtBand: 5, debtAmount: 5 },
        [],
        schema
      ).valid
    ).toBe(false);
  });

  it("علامة مرسلة لحقل صار ظاهرًا تُعدّ غائبة: مسودة تقبل وتترك الحقل فارغًا، والتقديم يطلبه", () => {
    const draft = normalizeIntakeData(
      policy,
      { hasDebt: "yes", debtAmount: "not_applicable", debtType: "not_applicable" },
      "draft"
    );
    expect(draft).toEqual({ ok: true, data: { hasDebt: "yes" } });
    expect(
      normalizeIntakeData(policy, { hasDebt: "no", debtAmount: "not_applicable" }, "draft")
    ).toMatchObject({ ok: true, data: { hasDebt: "no", debtAmount: "not_applicable" } });
    const submit = normalizeIntakeData(
      policy,
      { hasDebt: "yes", debtAmount: "not_applicable", debtType: "bank", debtBand: 1 },
      "submit"
    );
    expect(submit).toMatchObject({ ok: true });
    expect(
      validateApplicationAgainstPolicy(
        (submit as { data: Record<string, unknown> }).data,
        [],
        schema
      )
    ).toMatchObject({ valid: false, message: expect.stringContaining("مبلغ الدين") });
  });

  it("المسودة لا تنسخ الخام: المفتاح غير المعلن داخل الصف يسقط، والأرقام العربية تُحوَّل في الصفوف الصالحة، والصف الناقص يبقى", () => {
    const result = normalizeIntakeData(
      policy,
      {
        children: [
          { childName: "ريم", evil: "x", childAge: "٣" },
          { childName: "c", other: { a: 1 } },
        ],
        aids: [{ id: "food", extra: 1 }, "cash"],
      },
      "draft"
    );
    expect(result).toEqual({
      ok: true,
      data: {
        children: [{ childName: "ريم", childAge: 3 }, { childName: "c" }],
        aids: [{ id: "food" }, "cash"],
      },
    });
  });

  it("دفعة الاستكمال: تغيير البوابة يُخرج التابعين: الجديد المخفي علامة، والجديد الظاهر الحامل للعلامة null ويُرفض إن كان مطلوبًا", () => {
    const stored = { hasDebt: "yes", debtType: "bank", debtBand: 1, debtAmount: 5000 };
    expect(normalizeCompletionPatch(policy, stored, { hasDebt: "no" })).toEqual({
      ok: true,
      data: {
        hasDebt: "no",
        debtType: "not_applicable",
        debtBand: "not_applicable",
        debtAmount: "not_applicable",
      },
    });
    const hiddenStored = {
      hasDebt: "no",
      debtType: "not_applicable",
      debtBand: "not_applicable",
      debtAmount: "not_applicable",
    };
    const reopened = normalizeCompletionPatch(policy, hiddenStored, { hasDebt: "yes" });
    expect(reopened).toMatchObject({ ok: false, message: expect.stringContaining("نوع الدين") });
    expect(
      normalizeCompletionPatch(policy, hiddenStored, {
        hasDebt: "yes",
        debtType: "bank",
        debtBand: "٢",
        debtAmount: "٧٠٠",
      })
    ).toEqual({
      ok: true,
      data: { hasDebt: "yes", debtType: "bank", debtBand: 2, debtAmount: 700 },
    });
  });
});
