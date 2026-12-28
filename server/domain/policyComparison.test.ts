import { describe, expect, it } from "vitest";
import { comparePolicyVersions } from "./policyComparison";

describe("مقارنة نسخ السياسة والمنفعة", () => {
  it("يفصل تغيير المنفعة والسقف عن تغييرات الأهلية ولا يصفه بصرف", () => {
    const baseline = {
      id: 1,
      versionNumber: 1,
      status: "published",
      changeSummary: "النسخة الأولى",
      fieldSchema: { requiredDocuments: [{ id: "identity", label: "الهوية" }] },
      ruleSchema: {
        threshold: 65,
        factors: [
          { id: "income", fieldId: "income", label: "الدخل", bands: [{ id: "low", score: 20 }] },
        ],
        exceptions: [],
      },
    };
    const comparison = {
      ...baseline,
      id: 2,
      versionNumber: 2,
      status: "draft",
      changeSummary: "سقف جديد",
      ruleSchema: { ...baseline.ruleSchema, threshold: 70 },
    };
    const result = comparePolicyVersions({
      baseline,
      comparison,
      baselineSources: [
        {
          sourceKey: "policy",
          title: "لائحة",
          executionMode: "automatic",
          institutionalInterpretation: "التفسير الأول",
        },
      ],
      comparisonSources: [
        {
          sourceKey: "policy",
          title: "لائحة",
          executionMode: "automatic",
          institutionalInterpretation: "التفسير الثاني",
        },
      ],
      baselineBenefit: {
        benefitType: "fixed",
        fixedAmount: "19700.00",
        capAmount: "15000.00",
        recipientGuidance: "إرشاد داخلي",
        recipientType: "applicant",
        recipientVerificationRequired: 1,
        dualApprovalRequired: 1,
      },
      comparisonBenefit: {
        benefitType: "fixed",
        fixedAmount: "19700.00",
        capAmount: "13500.00",
        recipientGuidance: "إرشاد داخلي",
        recipientType: "landlord",
        recipientVerificationRequired: 1,
        dualApprovalRequired: 1,
      },
    });

    expect(
      result.changes.some(
        change => change.section === "الأهلية" && change.label === "النقاط المطلوبة للقبول"
      )
    ).toBe(true);
    const benefit = result.changes.find(change => change.section === "المنفعة والسقف");
    expect(benefit?.after).toContain("السقف 13500.00");
    expect(benefit?.after).toContain("جهة الاستلام: المؤجر");
    expect(benefit?.after).toContain("اعتمادان مستقلان مطلوبان");
    expect(JSON.stringify(result)).not.toContain("صرف");
  });

  it("الشرائح ونمط التنفيذ بلغة العمل: لا JSON ولا رمز قرار ولا كلمة إنجليزية (دليل اللغة)", () => {
    const factor = (bands: unknown[]) => ({
      id: "dependents",
      fieldId: "dependents",
      label: "عدد المعالين",
      bands,
    });
    const before = [
      {
        id: "dep-0",
        label: "صفر معالين",
        min: 0,
        max: 1,
        effects: [{ type: "decision_required", code: "band-zero-dependents" }],
      },
      { id: "dep-1", label: "معال واحد", min: 1, max: 2, effects: [{ type: "score", points: 10 }] },
    ];
    const after = [before[0], { ...before[1], effects: [{ type: "score", points: 15 }] }];
    const version = (id: number, bands: unknown[]) => ({
      id,
      versionNumber: id,
      status: "draft",
      changeSummary: "النسخة",
      fieldSchema: {},
      ruleSchema: { threshold: 65, factors: [factor(bands)], exceptions: [] },
    });
    const source = (executionMode: string) => ({
      sourceKey: "tpl.dependents.1",
      title: "نقاط عدد المعالين: عدد المعالين 1",
      executionMode,
      institutionalInterpretation: "تُحسب آليًا.",
    });
    const result = comparePolicyVersions({
      baseline: version(1, before),
      comparison: version(2, after),
      baselineSources: [source("automatic")],
      comparisonSources: [source("human_judgment")],
      baselineBenefit: null as never,
      comparisonBenefit: null as never,
    });
    const question = result.changes.find(change => change.label === "سؤال: عدد المعالين")!;
    expect(question.before).toContain("معال واحد · من 1 إلى أقل من 2 · 10 نقاط");
    expect(question.after).toContain("15 نقطة");
    expect(question.after).toContain("قرار مطلوب «");
    const sourceChange = result.changes.find(change => change.section === "المصادر")!;
    expect(sourceChange.before).toContain("آلي بالكامل");
    expect(sourceChange.after).toContain("حكم دارس الحالة");
    for (const change of [question, sourceChange])
      for (const value of [change.before, change.after])
        expect(value, value).not.toMatch(/[{}"]|[A-Za-z]{3,}/);
  });

  it("قاعدة بلا اعتماد ثنائي توصف «اعتماد واحد من صاحب الصلاحية»", () => {
    const version = {
      id: 1,
      versionNumber: 1,
      status: "published",
      changeSummary: "النسخة",
      fieldSchema: {},
      ruleSchema: { threshold: 65, factors: [], exceptions: [] },
    };
    const benefit = {
      benefitType: "fixed",
      fixedAmount: "1000.00",
      capAmount: "2000.00",
      recipientGuidance: "إرشاد",
      recipientType: "applicant",
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
    };
    const result = comparePolicyVersions({
      baseline: version,
      comparison: { ...version, id: 2, versionNumber: 2 },
      baselineSources: [],
      comparisonSources: [],
      baselineBenefit: benefit,
      comparisonBenefit: { ...benefit, dualApprovalRequired: 0 },
    });
    expect(result.changes.find(change => change.section === "المنفعة والسقف")?.after).toContain(
      "اعتماد واحد من صاحب الصلاحية"
    );
  });

  it("تغيير النوع إلى مبلغ من الجدول والمستلم إلى الدائن والفترة والعملة يظهر في المقارنة بتسميات", () => {
    const version = {
      id: 1,
      versionNumber: 1,
      status: "published",
      changeSummary: "النسخة",
      fieldSchema: {},
      ruleSchema: { threshold: 65, factors: [], exceptions: [] },
    };
    const benefit = {
      benefitType: "caseworker_proposal",
      capAmount: "30000.00",
      recipientGuidance: "إرشاد",
      recipientType: "applicant",
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
      period: "monthly",
      currency: "SAR",
    };
    const compare = (after: Record<string, unknown>) =>
      comparePolicyVersions({
        baseline: version,
        comparison: { ...version, id: 2, versionNumber: 2 },
        baselineSources: [],
        comparisonSources: [],
        baselineBenefit: benefit,
        comparisonBenefit: { ...benefit, ...after },
      }).changes.filter(change => change.section === "المنفعة والسقف");
    const changed = compare({ benefitType: "table_lookup", recipientType: "creditor" });
    expect(changed).toHaveLength(1);
    expect(changed[0].before).toContain("اقتراح يدوي من الدارس");
    expect(changed[0].after).toContain("مبلغ من الجدول");
    expect(changed[0].after).toContain("جهة الاستلام: الدائن");
    expect(compare({ period: "annual" })[0]?.after).toContain("الفترة: سنوي");
    expect(compare({ period: null })[0]?.after).toContain("الفترة: غير محددة");
    expect(compare({ currency: "USD" })).toHaveLength(1);
    for (const type of [
      "classification_conditional",
      "committee_amount_within_cap",
      "gap_after_insurance",
    ])
      expect(compare({ benefitType: type })).toHaveLength(1);
    expect(
      compare({ benefitType: "unknown_kind", recipientType: "unknown_party" })[0]?.after
    ).toMatch(/نوع غير معروف.*جهة الاستلام: جهة غير محددة/);
    expect(compare({})).toEqual([]);
  });
});
