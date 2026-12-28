/**
 * محرك الشروط v2: لكل شرط ثلاثة نواتج (الانطباق والحقيقة وكفاية الدليل)،
 * والجواب «لا» غير عدم الانطباق، والمجهول يبقى مجهولًا، وغير الملزم لا يمنع، والتقويم وتاريخ المرجع قراران صريحان:
 * عند اختلاف التقويمين decision_required، وعند اختلاف التاريخين decision_required.
 */
import { describe, expect, it } from "vitest";
import {
  CALENDAR_DECISION_CODE,
  REFERENCE_DATE_DECISION_CODE,
  type ConditionFactV2,
  type ConditionV2,
  type Predicate,
} from "@shared/rules/conditionsV2";
import {
  CONDITION_PROGRAM_COMMON_CONDITIONS,
  CONDITION_PROGRAM_PRODUCTS,
  CONDITION_PROGRAM_SOURCES,
  conditionProgramTemplates,
} from "@shared/fixtures/programs/conditionPrograms";
import {
  compareDates,
  evaluateCondition,
  evaluatePredicate,
  referenceDatesFor,
  type ConditionInput,
} from "./conditions";
import { policyDataFromFacts } from "../../domain/caseworkWorkflow";
import { conditionReferenceDate } from "../../workflow/conditionContext";
import { outrankedAdoptions, sourcePriority } from "../../domain/evidenceValidity";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);
const fact = (
  id: number,
  fieldKey: string,
  value: unknown,
  evidenceState = "verified",
  extra: Partial<ConditionFactV2> = {}
): ConditionFactV2 => ({
  id,
  fieldKey,
  value,
  evidenceState,
  periodStart: null,
  periodEnd: null,
  sourceKind: "document",
  ...extra,
});
const input = (extra: Partial<ConditionInput> = {}): ConditionInput => ({
  data: {},
  facts: [],
  itemType: null,
  referenceDate: null,
  evaluationDate: null,
  judgments: [],
  ...extra,
});
const condition = (extra: Partial<ConditionV2> & Pick<ConditionV2, "evaluation">): ConditionV2 => ({
  id: "c",
  label: "شرط",
  sourceKey: "tpl.test.1",
  subject: "application",
  strength: "mandatory",
  whenFalse: "block",
  whenUnknown: "request_evidence",
  ...extra,
});
const ageCondition = (
  extra: Partial<Extract<ConditionV2["evaluation"], { kind: "date_compare" }>> = {},
  more: Partial<ConditionV2> = {}
) =>
  condition({
    id: "debt.age",
    evaluation: {
      kind: "date_compare",
      fromFact: "debtStartDate",
      toFact: "reference_date",
      minYears: 1,
      calendar: "undecided",
      ageBasis: "completed_years",
      ...extra,
    },
    strength: "unspecified",
    whenFalse: "refer",
    ...more,
  });

describe("evaluatePredicate: الانطباق ثلاثي، وغياب القيمة unknown لا not_applicable", () => {
  const data = { incidentInsurable: true, housingOwnership: "rent", count: 3 };
  const cases: Array<[string, Predicate | undefined, Partial<ConditionInput>, string]> = [
    ["بلا شرط انطباق", undefined, {}, "applicable"],
    [
      "equals متحقق (منطقي)",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { data },
      "applicable",
    ],
    [
      "equals نصي «true» يساوي true",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { data: { incidentInsurable: "true" } },
      "applicable",
    ],
    [
      "equals غير متحقق",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { data: { incidentInsurable: false } },
      "not_applicable",
    ],
    [
      "equals بقيمة غائبة",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { data: {} },
      "unknown",
    ],
    [
      "equals بقيمة فارغة",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { data: { incidentInsurable: "  " } },
      "unknown",
    ],
    [
      "equals من حقيقة معتمدة لا من البيانات",
      { op: "equals", factKey: "incidentInsurable", value: true },
      { facts: [fact(1, "incidentInsurable", { value: true })] },
      "applicable",
    ],
    [
      "in متحقق",
      { op: "in", factKey: "housingOwnership", values: ["rent", "owned"] },
      { data },
      "applicable",
    ],
    ["in رقمي", { op: "in", factKey: "count", values: [1, 3] }, { data }, "applicable"],
    [
      "in غير متحقق",
      { op: "in", factKey: "housingOwnership", values: ["owned"] },
      { data },
      "not_applicable",
    ],
    [
      "item_type مطابق",
      { op: "item_type", itemTypes: ["renovation"] },
      { itemType: "renovation" },
      "applicable",
    ],
    [
      "item_type غير مطابق",
      { op: "item_type", itemTypes: ["renovation"] },
      { itemType: "appliances" },
      "not_applicable",
    ],
    [
      "item_type بلا نوع بند (قبل الجداول المالية)",
      { op: "item_type", itemTypes: ["renovation"] },
      { itemType: null },
      "unknown",
    ],
    [
      "all: غير منطبق يحسم ولو بقي مجهول",
      {
        op: "all",
        predicates: [
          { op: "equals", factKey: "missing", value: 1 },
          { op: "equals", factKey: "housingOwnership", value: "owned" },
        ],
      },
      { data },
      "not_applicable",
    ],
    [
      "all: مجهول بلا غير منطبق",
      {
        op: "all",
        predicates: [
          { op: "equals", factKey: "missing", value: 1 },
          { op: "equals", factKey: "housingOwnership", value: "rent" },
        ],
      },
      { data },
      "unknown",
    ],
    [
      "any: منطبق يحسم ولو بقي مجهول",
      {
        op: "any",
        predicates: [
          { op: "equals", factKey: "missing", value: 1 },
          { op: "equals", factKey: "housingOwnership", value: "rent" },
        ],
      },
      { data },
      "applicable",
    ],
    [
      "any: مجهول بلا منطبق",
      {
        op: "any",
        predicates: [
          { op: "equals", factKey: "missing", value: 1 },
          { op: "equals", factKey: "housingOwnership", value: "owned" },
        ],
      },
      { data },
      "unknown",
    ],
    [
      "any: كلها غير منطبقة",
      { op: "any", predicates: [{ op: "equals", factKey: "housingOwnership", value: "owned" }] },
      { data },
      "not_applicable",
    ],
    [
      "not يقلب المحسوم",
      { op: "not", predicate: { op: "equals", factKey: "housingOwnership", value: "rent" } },
      { data },
      "not_applicable",
    ],
    [
      "not يبقي المجهول مجهولًا",
      { op: "not", predicate: { op: "equals", factKey: "missing", value: 1 } },
      { data },
      "unknown",
    ],
  ];
  it.each(cases)("%s", (_name, predicate, extra, expected) => {
    expect(evaluatePredicate(predicate, input(extra))).toBe(expected);
  });
});

describe("compareDates: السنوات المكتملة بالتقويمين (age-calendar)", () => {
  it("الميلادي بالسنوات المكتملة: قبل يوم الذكرى لا يكتمل، وفي يومه يكتمل", () => {
    expect(compareDates(day(2023, 10, 10), day(2026, 10, 9), 3, "gregorian")).toEqual({
      result: false,
    });
    expect(compareDates(day(2023, 10, 9), day(2026, 10, 9), 3, "gregorian")).toEqual({
      result: true,
    });
    expect(compareDates(day(2020, 2, 29), day(2023, 2, 28), 3, "gregorian")).toEqual({
      result: false,
    });
    expect(compareDates(day(2020, 2, 29), day(2023, 3, 1), 3, "gregorian")).toEqual({
      result: true,
    });
    expect(compareDates(day(2026, 10, 10), day(2026, 10, 9), 0, "gregorian")).toEqual({
      result: false,
    });
  });

  it("أم القرى عبر Intl: 3 سنوات هجرية (نحو 1063 يومًا) أقصر من 3 ميلادية", () => {
    expect(compareDates(day(2023, 11, 1), day(2026, 10, 9), 3, "hijri_umm_al_qura")).toEqual({
      result: true,
    });
    expect(compareDates(day(2023, 11, 1), day(2026, 10, 9), 3, "gregorian")).toEqual({
      result: false,
    });
  });

  it("undecided: يُحسب بالتقويمين؛ اتفاقهما يعطي النتيجة، واختلافهما result null وdecisionCode age-calendar، ولا يُختار أحدهما", () => {
    expect(compareDates(day(2023, 11, 1), day(2026, 10, 9), 3, "undecided")).toEqual({
      result: null,
      calendar: { gregorian: false, hijri: true },
      decisionCode: CALENDAR_DECISION_CODE,
    });
    expect(compareDates(day(2023, 2, 14), day(2026, 10, 5), 3, "undecided")).toEqual({
      result: true,
      calendar: { gregorian: true, hijri: true },
    });
    expect(compareDates(day(2025, 3, 6), day(2026, 10, 5), 3, "undecided")).toEqual({
      result: false,
      calendar: { gregorian: false, hijri: false },
    });
  });
});

describe("referenceDatesFor: التاريخ المرجعي قرار صريح (condition-reference-date)", () => {
  const evaluation = (
    referenceBasis?: "undecided" | "application_reference_date" | "evaluation_date"
  ) => ({
    kind: "date_compare" as const,
    fromFact: "debtStartDate",
    toFact: "reference_date",
    minYears: 1,
    calendar: "undecided" as const,
    ageBasis: "completed_years" as const,
    ...(referenceBasis ? { referenceBasis } : {}),
  });
  // 21:30 بتوقيت UTC = 00:30 من اليوم التالي بتوقيت الرياض.
  const ref = new Date("2026-04-14T21:30:00Z");
  const evaluationDate = new Date("2026-06-05T09:00:00Z");

  it("undecided أو غياب referenceBasis: [تاريخ الطلب المرجعي، تاريخ التقييم] بيوم الرياض", () => {
    for (const basis of [undefined, "undecided"] as const) {
      const result = referenceDatesFor(
        evaluation(basis),
        input({ referenceDate: ref, evaluationDate })
      );
      expect(result.dates).toEqual([day(2026, 4, 15), day(2026, 6, 5)]);
      expect(result.decisionCode).toBeUndefined();
    }
  });

  it("undecided وغياب أحد التاريخين: [] مع decisionCode condition-reference-date", () => {
    expect(referenceDatesFor(evaluation(), input({ referenceDate: null, evaluationDate }))).toEqual(
      { dates: [], decisionCode: REFERENCE_DATE_DECISION_CODE }
    );
    expect(
      referenceDatesFor(evaluation(), input({ referenceDate: ref, evaluationDate: null }))
    ).toEqual({ dates: [], decisionCode: REFERENCE_DATE_DECISION_CODE });
  });

  it("الصريح تاريخه وحده، وغيابه [] بلا رمز (معلومة ناقصة)", () => {
    expect(
      referenceDatesFor(
        evaluation("application_reference_date"),
        input({ referenceDate: ref, evaluationDate })
      )
    ).toEqual({ dates: [day(2026, 4, 15)] });
    expect(
      referenceDatesFor(
        evaluation("evaluation_date"),
        input({ referenceDate: ref, evaluationDate })
      )
    ).toEqual({ dates: [day(2026, 6, 5)] });
    expect(referenceDatesFor(evaluation("evaluation_date"), input({ referenceDate: ref }))).toEqual(
      { dates: [] }
    );
  });

  it("إلى حقيقة لا إلى reference_date: تاريخ الحقيقة وحده، وغيابها []", () => {
    const toFact = { ...evaluation(), toFact: "incidentDate" };
    expect(referenceDatesFor(toFact, input({ data: { incidentDate: "2026-01-20" } }))).toEqual({
      dates: [day(2026, 1, 20)],
    });
    expect(referenceDatesFor(toFact, input())).toEqual({ dates: [] });
  });
});

describe("دين يُتم سنة بتاريخ التقييم لا بتاريخ الطلب المرجعي", () => {
  const plain = ageCondition({}, { partial: undefined });
  it("يُتمها بتاريخ التقييم وحده: truth unknown وeffect decision_required(condition-reference-date)، والتقويمان متفقان على كل تاريخ", () => {
    const outcome = evaluateCondition(
      plain,
      input({
        data: { debtStartDate: "2025-06-01" },
        facts: [fact(1, "debtStartDate", "2025-06-01")],
        referenceDate: new Date("2026-04-15T08:00:00Z"),
        evaluationDate: new Date("2026-06-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({
      applicability: "applicable",
      truth: "unknown",
      effect: "decision_required",
      decisionCode: REFERENCE_DATE_DECISION_CODE,
    });
  });

  it("يُتمها بالتاريخين: true بلا رمز", () => {
    const outcome = evaluateCondition(
      plain,
      input({
        data: { debtStartDate: "2025-06-01" },
        facts: [fact(1, "debtStartDate", "2025-06-01")],
        referenceDate: new Date("2026-06-02T08:00:00Z"),
        evaluationDate: new Date("2026-06-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({
      truth: "true",
      effect: "none",
      evidence: "sufficient",
      calendar: { gregorian: true, hijri: true },
    });
    expect(outcome.decisionCode).toBeUndefined();
  });

  it("غياب التاريخ المرجعي للطلب (المحاكاة بلا طلب): unknown بالرمز نفسه، لا «لا»", () => {
    const outcome = evaluateCondition(
      plain,
      input({
        data: { debtStartDate: "2025-06-01" },
        evaluationDate: new Date("2026-06-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: REFERENCE_DATE_DECISION_CODE,
    });
  });

  it("الأساس الصريح (بعد الحسم) يستعمل تاريخه وحده", () => {
    const explicit = ageCondition({ referenceBasis: "evaluation_date" }, { partial: undefined });
    const outcome = evaluateCondition(
      explicit,
      input({
        data: { debtStartDate: "2025-06-01" },
        referenceDate: new Date("2026-04-15T08:00:00Z"),
        evaluationDate: new Date("2026-06-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({ truth: "true", effect: "none" });
  });
});

describe("شرط مدة الدين في القالب يُحسب إلى تاريخ تقديم الطلب", () => {
  const age = conditionProgramTemplates.debts.conditions.find(
    item => item.id === "debts.condition.standing.age"
  )!;
  const debt = {
    data: { debtStartDate: "2025-06-01" },
    facts: [fact(1, "debtStartDate", "2025-06-01")],
  };

  it("الدين لم يُتم سنة يوم التقديم وأتمها يوم التقييم: «لا» بتاريخ التقديم، بلا «قرار مطلوب»", () => {
    const outcome = evaluateCondition(
      age,
      input({
        ...debt,
        referenceDate: new Date("2026-04-15T08:00:00Z"),
        evaluationDate: new Date("2026-06-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({ applicability: "applicable", truth: "false" });
    expect(outcome.decisionCode).toBeUndefined();
  });

  it("أتم سنة يوم التقديم: متحقق جزئيًا (المدة جزء من الشرط لا كله) ولو تأخر التقييم", () => {
    const outcome = evaluateCondition(
      age,
      input({
        ...debt,
        referenceDate: new Date("2026-06-02T08:00:00Z"),
        evaluationDate: new Date("2027-01-05T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({ truth: "partial", calendar: { gregorian: true, hijri: true } });
    expect(outcome.decisionCode).toBeUndefined();
  });

  // قيد معلن بانتظار القرار: «تاريخ تقديم الطلب» يقرأ مرجع نسخة الطلب ثم تاريخ تقديمه. في قاعدة «تاريخ التقديم» هما واحد،
  // أما في قاعدة «تاريخ اكتمال التحقق» فمرجع النسخة يوم اكتمال التحقق، فتُقاس المدة إليه. تغيير ذلك قرار للمالك يغيّر هذا الاختبار عمدًا.
  it("قاعدة اكتمال التحقق: المدة تُقاس اليوم إلى يوم اكتمال التحقق لا إلى يوم التقديم (قيد معلن)", () => {
    const submittedAt = new Date("2026-04-15T08:00:00Z");
    const completedAt = new Date("2026-06-05T08:00:00Z");
    expect(conditionReferenceDate({ submittedAt, versionReferenceDate: submittedAt })).toBe(
      submittedAt
    );
    const used = conditionReferenceDate({ submittedAt, versionReferenceDate: completedAt });
    expect(used).toBe(completedAt);
    expect(
      evaluateCondition(
        age,
        input({ ...debt, referenceDate: submittedAt, evaluationDate: completedAt })
      ).truth
    ).toBe("false");
    expect(
      evaluateCondition(age, input({ ...debt, referenceDate: used!, evaluationDate: completedAt }))
        .truth
    ).toBe("partial");
  });

  it("بلا تاريخ تقديم (محاكاة بلا طلب): «غير معروف» بلا رمز، لا «لا»", () => {
    const outcome = evaluateCondition(
      age,
      input({ ...debt, evaluationDate: new Date("2026-06-05T08:00:00Z") })
    );
    expect(outcome.truth).toBe("unknown");
    expect(outcome.decisionCode).toBeUndefined();
  });
});

describe("age-calendar: دين أتم سنة هجرية ولم يُتم سنة ميلادية", () => {
  it("decision_required(age-calendar) ونتيجة التقويمين للعرض، ولا «لا» ولا «نعم»", () => {
    const date = new Date("2026-10-09T08:00:00Z");
    const outcome = evaluateCondition(
      ageCondition(),
      input({
        data: { debtStartDate: "2025-10-15" },
        facts: [fact(1, "debtStartDate", "2025-10-15")],
        referenceDate: date,
        evaluationDate: date,
      })
    );
    expect(outcome).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: CALENDAR_DECISION_CODE,
      calendar: { gregorian: false, hijri: true },
    });
  });

  it("الحاصل الضربي: اختلاف التقويمين على تاريخ واحد يعطي age-calendar ولو اختلف التاريخان أيضًا", () => {
    const outcome = evaluateCondition(
      ageCondition(),
      input({
        data: { debtStartDate: "2025-10-15" },
        referenceDate: new Date("2026-10-09T08:00:00Z"),
        evaluationDate: new Date("2026-11-20T08:00:00Z"),
      })
    );
    expect(outcome).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: CALENDAR_DECISION_CODE,
    });
  });
});

describe("«لا» تبقى «لا»، وغير الملزم لا يمنع", () => {
  const ownership = condition({
    id: "renovation.ownership",
    itemTypes: ["renovation"],
    evaluation: { kind: "fact_boolean", factKey: "ownedPrimaryHome" },
  });
  it("شرط منطبق جوابه «لا» يبقى false منطبقًا ولا يصير not_applicable (مثل الملكية: منطبقة غير متحققة)", () => {
    const outcome = evaluateCondition(
      ownership,
      input({ itemType: "renovation", facts: [fact(1, "ownedPrimaryHome", false)] })
    );
    expect(outcome).toMatchObject({
      applicability: "applicable",
      truth: "false",
      evidence: "sufficient",
      effect: "block",
    });
    // سؤال عام الانطباق جوابه «لا» يبقى «لا» (لا appliesWhen).
    const general = condition({
      id: "general.question",
      strength: "unspecified",
      whenFalse: "refer",
      evaluation: { kind: "fact_boolean", factKey: "secondQuoteAttached" },
    });
    expect(
      evaluateCondition(general, input({ data: { secondQuoteAttached: false } }))
    ).toMatchObject({ applicability: "applicable", truth: "false", effect: "refer" });
  });

  it("الملكية في بند غير الترميم غير منطبقة بأثر none، وبلا نوع بند (قبل الجداول المالية) منطبقة مجهولة: لا تسقط خفية", () => {
    expect(
      evaluateCondition(
        ownership,
        input({ itemType: "appliances", facts: [fact(1, "ownedPrimaryHome", false)] })
      )
    ).toMatchObject({ applicability: "not_applicable", effect: "none", evidence: "not_required" });
    expect(
      evaluateCondition(ownership, input({ facts: [fact(1, "ownedPrimaryHome", false)] }))
    ).toMatchObject({ applicability: "unknown", truth: "false", effect: "request_evidence" });
    expect(
      evaluateCondition(ownership, input({ facts: [fact(1, "ownedPrimaryHome", true)] }))
    ).toMatchObject({ applicability: "unknown", truth: "true", effect: "none" });
  });

  it("الشرط بأي قوة غير «ملزم» لا ينشئ مانعًا حين لا يتحقق: inform، ولو أُعلن block خطأً (control-effects)", () => {
    for (const strength of [
      "non_binding",
      "preferred",
      "if_possible",
      "permissive",
      "unspecified",
    ] as const) {
      const item = condition({
        strength,
        whenFalse: "block",
        evaluation: { kind: "fact_boolean", factKey: "socialSecurityBeneficiary" },
      });
      expect(
        evaluateCondition(item, input({ facts: [fact(1, "socialSecurityBeneficiary", false)] }))
          .effect,
        strength
      ).toBe("inform");
    }
    const mandatory = condition({
      strength: "mandatory",
      whenFalse: "block",
      evaluation: { kind: "fact_boolean", factKey: "x" },
    });
    expect(evaluateCondition(mandatory, input({ facts: [fact(1, "x", false)] })).effect).toBe(
      "block"
    );
  });
});

describe("«غير معروف» لا تصير «لا» (جزء المحرك)", () => {
  const item = condition({
    evaluation: { kind: "fact_boolean", factKey: "socialSecurityBeneficiary" },
  });
  it("غياب القيمة unknown بطلب دليل، وتعذر التحقق unverifiable لا false، والتعارض unknown، والمصرح به وحده دليله غير كافٍ", () => {
    expect(evaluateCondition(item, input())).toMatchObject({
      truth: "unknown",
      evidence: "insufficient",
      effect: "request_evidence",
    });
    expect(
      evaluateCondition(
        item,
        input({
          data: { socialSecurityBeneficiary: false },
          facts: [fact(1, "socialSecurityBeneficiary", false, "unverifiable")],
        })
      )
    ).toMatchObject({ truth: "unverifiable", effect: "request_evidence" });
    expect(
      evaluateCondition(
        item,
        input({ facts: [fact(1, "socialSecurityBeneficiary", true, "conflicting")] })
      )
    ).toMatchObject({ truth: "unknown", effect: "request_evidence" });
    expect(
      evaluateCondition(item, input({ data: { socialSecurityBeneficiary: false } }))
    ).toMatchObject({ truth: "false", evidence: "insufficient", effect: "block" });
    expect(evaluateCondition({ ...item, whenUnknown: "refer" }, input())).toMatchObject({
      effect: "refer",
    });
    // قيمة غير منطقية لا تُقرأ «لا».
    expect(
      evaluateCondition(item, input({ data: { socialSecurityBeneficiary: "ربما" } }))
    ).toMatchObject({ truth: "unknown" });
  });
});

describe("الإقرار لا يغلب الحقيقة المعتمدة (ترجيح المصادر: لا ترجيح صامت)", () => {
  const owned = condition({ id: "owned", evaluation: { kind: "fact_boolean", factKey: "owned" } });
  it("مصرح «نعم» وحقيقة معتمدة «لا»: لا يصير الشرط متحققًا بأثر none، بل تعارض (unknown) يطلب دليلًا", () => {
    const outcome = evaluateCondition(
      owned,
      input({ data: { owned: true }, facts: [fact(1, "owned", false)] })
    );
    expect(outcome.truth).not.toBe("true");
    expect(outcome.effect).not.toBe("none");
    expect(outcome).toMatchObject({
      applicability: "applicable",
      truth: "unknown",
      evidence: "insufficient",
      effect: "request_evidence",
    });
    // والعكس: مصرح «لا» وحقيقة معتمدة «نعم» لا يصير «لا» ولا مانعًا.
    expect(
      evaluateCondition(owned, input({ data: { owned: false }, facts: [fact(1, "owned", true)] }))
    ).toMatchObject({ truth: "unknown", effect: "request_evidence" });
  });

  it("الحقيقة المعتمدة هي القراءة: بيانات فارغة أو مطابقة تعطي قيمتها بدليل كافٍ", () => {
    expect(evaluateCondition(owned, input({ facts: [fact(1, "owned", true)] }))).toMatchObject({
      truth: "true",
      evidence: "sufficient",
      effect: "none",
    });
    expect(
      evaluateCondition(owned, input({ data: { owned: "نعم" }, facts: [fact(1, "owned", true)] }))
    ).toMatchObject({ truth: "true", evidence: "sufficient", effect: "none" });
    // التصحيح ينسخ ما قبله (supersedesFactId) فيستبعده loadConditionContext: الباقي حقيقة واحدة هي القراءة.
    expect(
      evaluateCondition(owned, input({ data: { owned: false }, facts: [fact(2, "owned", false)] }))
    ).toMatchObject({ truth: "false", evidence: "sufficient", effect: "block" });
  });
});

describe("ترتيب المصادر قبل الاختيار (evidence-sources: رسمي ثم مستند ثم إقرار؛ لا ترجيح صامت)", () => {
  const owned = condition({ id: "owned", evaluation: { kind: "fact_boolean", factKey: "owned" } });
  const official = (id: number, value: unknown) =>
    fact(id, "owned", value, "verified", { sourceKind: "official_source" });
  const document = (id: number, value: unknown) =>
    fact(id, "owned", value, "verified", { sourceKind: "document" });
  const declaration = (id: number, value: unknown) =>
    fact(id, "owned", value, "verified", { sourceKind: "declaration" });

  it("(أ) رسمي «لا» ثم مستند «نعم» أحدث: القراءة «لا» الرسمي، لا «نعم» بدليل كافٍ بأثر none", () => {
    expect(
      evaluateCondition(owned, input({ facts: [official(1, false), document(2, true)] }))
    ).toMatchObject({ truth: "false", evidence: "sufficient", effect: "block" });
    expect(
      evaluateCondition(owned, input({ facts: [document(1, false), declaration(2, true)] }))
    ).toMatchObject({ truth: "false", evidence: "sufficient", effect: "block" });
    // ومصرح «نعم» يخالف القراءة الرسمية: تعارض (unknown)، لا «نعم» ولا none.
    const declared = evaluateCondition(
      owned,
      input({ data: { owned: true }, facts: [official(1, false), document(2, true)] })
    );
    expect(declared.truth).not.toBe("true");
    expect(declared).toMatchObject({ truth: "unknown", effect: "request_evidence" });
  });

  it("(ب) الزوج نفسه وdata «لا» (policyDataFromFacts تأخذ الأعلى رتبة): «لا» بدليل كافٍ، لا unknown", () => {
    expect(
      evaluateCondition(
        owned,
        input({ data: { owned: false }, facts: [official(1, false), document(2, true)] })
      )
    ).toMatchObject({ truth: "false", evidence: "sufficient", effect: "block" });
  });

  it("(ج) حقيقتان معتمدتان من الرتبة نفسها تختلفان: تعارض بلا ترجيح (unknown بطلب دليل)، أيًّا كانت data", () => {
    for (const data of [{}, { owned: false }, { owned: true }]) {
      expect(
        evaluateCondition(owned, input({ data, facts: [document(1, true), document(2, false)] })),
        JSON.stringify(data)
      ).toMatchObject({ truth: "unknown", evidence: "insufficient", effect: "request_evidence" });
    }
    // والأدنى رتبة لا يكسر التعادل ولا يصنع التعارض: رسميان متفقان ومستند يخالفهما.
    expect(
      evaluateCondition(
        owned,
        input({ facts: [official(1, true), document(2, false), official(3, "نعم")] })
      )
    ).toMatchObject({ truth: "true", evidence: "sufficient", effect: "none" });
    // والفترة نفسها شرط التعارض: مستندان للفترة نفسها يختلفان تعارض؛ ولفترتين مختلفتين انظر أدناه.
    const jan = { periodStart: new Date(2026, 0, 1), periodEnd: new Date(2026, 0, 31) };
    expect(
      evaluateCondition(
        owned,
        input({ facts: [document(1, true), document(2, false)].map(item => ({ ...item, ...jan })) })
      )
    ).toMatchObject({ truth: "unknown", effect: "request_evidence" });
  });

  it("الحقيقة بلا مصدر لا تُحسب إلا إن لم توجد معتمدة مرتبة، وحينها الأحدث", () => {
    expect(
      evaluateCondition(
        owned,
        input({
          facts: [document(1, false), fact(2, "owned", true, "verified", { sourceKind: null })],
        })
      )
    ).toMatchObject({ truth: "false", evidence: "sufficient" });
    expect(
      evaluateCondition(
        owned,
        input({
          facts: [
            fact(1, "owned", false, "verified", { sourceKind: null }),
            fact(2, "owned", true, "verified", { sourceKind: null }),
          ],
        })
      )
    ).toMatchObject({ truth: "true", evidence: "sufficient" });
  });

  it("شرط الانطباق: مصرح «لا» وحقيقة معتمدة «نعم» لا يعطي not_applicable (لا يُخفى الشرط)", () => {
    const predicate: Predicate = { op: "equals", factKey: "incidentInsurable", value: true };
    expect(
      evaluatePredicate(
        predicate,
        input({ data: { incidentInsurable: false }, facts: [fact(1, "incidentInsurable", true)] })
      )
    ).toBe("unknown");
    const insured = condition({
      id: "insured",
      appliesWhen: predicate,
      evaluation: { kind: "fact_boolean", factKey: "insured" },
    });
    const outcome = evaluateCondition(
      insured,
      input({
        data: { incidentInsurable: false, insured: false },
        facts: [fact(1, "incidentInsurable", true), fact(2, "insured", false)],
      })
    );
    expect(outcome.applicability).not.toBe("not_applicable");
    expect(outcome.effect).not.toBe("none");
  });

  it("date_compare: تاريخ مصرح يخالف تاريخًا معتمدًا لا تُحسب به المدة", () => {
    const outcome = evaluateCondition(
      ageCondition({ calendar: "gregorian", referenceBasis: "evaluation_date" }),
      input({
        data: { debtStartDate: "2020-01-01" },
        facts: [fact(1, "debtStartDate", "2026-01-01")],
        evaluationDate: day(2026, 10, 9),
      })
    );
    expect(outcome.truth).toBe("unknown");
    expect(
      evaluateCondition(
        ageCondition({ calendar: "gregorian", referenceBasis: "evaluation_date" }),
        input({ facts: [fact(1, "debtStartDate", "2020-01-01")], evaluationDate: day(2026, 10, 9) })
      )
    ).toMatchObject({ truth: "true", evidence: "sufficient" });
  });
});

describe("الترجيح بعد مطابقة الفترة في المحرك كما في الدراسة", () => {
  const ssb = condition({
    id: "ssb",
    strength: "non_binding",
    whenFalse: "inform",
    whenUnknown: "refer",
    evaluation: { kind: "fact_boolean", factKey: "ssb" },
  });
  const jan = { periodStart: new Date(2026, 0, 1), periodEnd: new Date(2026, 0, 31) };
  const jun = { periodStart: new Date(2026, 5, 1), periodEnd: new Date(2026, 5, 30) };
  type Kind = ConditionFactV2["sourceKind"];
  const row = (
    id: number,
    value: unknown,
    sourceKind: Kind,
    period: { periodStart: Date | null; periodEnd: Date | null },
    isPolicyValue = 1
  ) => ({
    id,
    fieldKey: "ssb",
    value,
    evidenceState: "verified",
    sourceKind,
    ...period,
    valueKind: "verified" as const,
    applicability: "applicable" as const,
    isPolicyValue,
    recordedAt: new Date(2026, 6, id),
    supersedesFactId: null,
  });
  type Row = ReturnType<typeof row>;
  /** الطرفان على الطلب نفسه: المحرك (data من policyDataFromFacts كما في T12) والدراسة (sourcePriority وoutrankedAdoptions). */
  const both = (rows: Row[]) => {
    const data = policyDataFromFacts({}, rows);
    return {
      data,
      outcome: evaluateCondition(ssb, input({ data, facts: rows })),
      conflicts: sourcePriority(rows).conflicts.length,
      outranked: outrankedAdoptions(rows).length,
    };
  };

  it("مستندان معتمدان لشهرين مختلفين: لا تعارض، والقراءة الشهر الأحدث بدليل كافٍ، كما ترى الدراسة", () => {
    const result = both([row(1, true, "document", jan), row(2, false, "document", jun)]);
    expect(result).toMatchObject({ data: { ssb: false }, conflicts: 0, outranked: 0 });
    expect(result.outcome).toMatchObject({
      truth: "false",
      evidence: "sufficient",
      effect: "inform",
    });
    // والترتيب بالفترة لا بالتسجيل: يونيو مسجل أولًا ويناير بعده، فالقراءة يونيو لا يناير.
    const backfilled = both([row(1, false, "document", jun), row(2, true, "document", jan)]);
    expect(backfilled).toMatchObject({ data: { ssb: false }, conflicts: 0 });
    expect(backfilled.outcome).toMatchObject({ truth: "false", evidence: "sufficient" });
  });

  it("رسمي لفترة أقدم لا يغلب مستندًا لفترة أحدث: القراءة الأحدث فترةً، معتمدةً أو لا (لا ترجيح صامت للقيمة القديمة)", () => {
    for (const adopted of [
      [1, 1],
      [0, 0],
      [0, 1],
    ] as const) {
      const rows = [
        row(1, true, "official_source", jan, adopted[0]),
        row(2, false, "document", jun, adopted[1]),
      ];
      const result = both(rows);
      expect(result.outcome, JSON.stringify(adopted)).toMatchObject({
        truth: "false",
        evidence: "sufficient",
      });
      expect(result.conflicts, JSON.stringify(adopted)).toBe(0);
      expect(result.outranked, JSON.stringify(adopted)).toBe(0);
    }
    // والرسمي القديم وحده معتمد (data = «نعم» من يناير) والمستند الأحدث موثق غير معتمد: لا تُقرأ «نعم» القديمة بدليل كافٍ، بل «غير معروف»
    // (data تخالف القراءة)، ويخرج منه اعتماد قيمة الفترة الأحدث (الحالة [1,1] أعلاه)، فلا طريق مسدود.
    const stale = both([
      row(1, true, "official_source", jan, 1),
      row(2, false, "document", jun, 0),
    ]);
    expect(stale.data).toEqual({ ssb: true });
    expect(stale.outcome.truth).not.toBe("true");
    expect(stale.outcome).toMatchObject({ truth: "unknown", effect: "refer" });
    // وبلا data أصلًا (الحقائق وحدها).
    expect(
      evaluateCondition(
        ssb,
        input({ facts: [row(1, true, "official_source", jan), row(2, false, "document", jun)] })
      )
    ).toMatchObject({ truth: "false", evidence: "sufficient" });
  });

  it("داخل الفترة نفسها يبقى الترجيح بالرتبة، والتعارض في الرتبة نفسها يراه الطرفان", () => {
    const ranked = both([row(1, true, "official_source", jun), row(2, false, "document", jun)]);
    expect(ranked).toMatchObject({ data: { ssb: true }, conflicts: 0, outranked: 0 });
    expect(ranked.outcome).toMatchObject({ truth: "true", evidence: "sufficient" });
    const split = both([row(1, true, "document", jun), row(2, false, "document", jun)]);
    expect(split.conflicts).toBe(1);
    expect(split.outcome).toMatchObject({ truth: "unknown", effect: "refer" });
    // والأقدم فترةً لا يصنع تعارضًا مع خانة أحدث سليمة: تعارض يناير لا يمس قراءة يونيو.
    const oldSplit = both([
      row(1, true, "document", jan),
      row(2, false, "document", jan),
      row(3, true, "document", jun),
    ]);
    expect(oldSplit.outcome).toMatchObject({ truth: "true", evidence: "sufficient" });
  });

  it("الخانة بلا فترة تُقارن بالمؤرخة بترتيب التسجيل (الأحدث تسجيلًا هو القراءة)، وحقيقة بلا مصدر لا تُحسب في خانة فيها مرتبة، في الطرفين", () => {
    const undated = { periodStart: null, periodEnd: null };
    for (const [rows, value] of [
      [[row(1, false, "document", jun), row(2, true, "document", undated)], true],
      [[row(1, true, "document", undated), row(2, false, "document", jun)], false],
      [
        [
          row(1, true, "document", undated),
          row(2, false, "document", jan),
          row(3, true, "document", jun),
        ],
        true,
      ],
    ] as const) {
      const result = both([...rows]);
      expect(result.data, JSON.stringify(rows.map(item => item.id))).toEqual({ ssb: value });
      expect(result.outcome).toMatchObject({ truth: String(value), evidence: "sufficient" });
      expect(result.conflicts).toBe(0);
    }
    // تصحيح أحدث بلا مصدر معتمد في خانة فيها مستند معتمد: لا يدخل data ولا القراءة، فلا «تعارض» في المحرك والدراسة نظيفة.
    const legacy = both([row(1, true, "document", jun), row(2, false, null, jun)]);
    expect(legacy).toMatchObject({ data: { ssb: true }, conflicts: 0, outranked: 0 });
    expect(legacy.outcome).toMatchObject({ truth: "true", evidence: "sufficient" });
  });
});

describe("دين قديم وآخر سداد له حديث", () => {
  const debts = conditionProgramTemplates.debts;
  const age = debts.conditions.find(item => item.id === "debts.condition.standing.age")!;
  const unscheduled = debts.conditions.find(
    item => item.id === "debts.condition.standing.unscheduled"
  )!;
  // بداية الدين 14 فبراير 2023، وآخر سداد 20 يونيو 2026، وتاريخ الدراسة 5 أكتوبر 2026.
  const recentlyPaid = input({
    data: { debtStartDate: "2023-02-14", debtLastPaymentDate: "2026-06-20" },
    facts: [fact(1, "debtStartDate", "2023-02-14"), fact(2, "debtLastPaymentDate", "2026-06-20")],
    referenceDate: new Date("2026-09-01T08:00:00Z"),
    evaluationDate: new Date("2026-10-05T08:00:00Z"),
  });

  it("المدة متحققة بالتقويمين، والناتج partial بمعناه لا تحقق كامل", () => {
    expect(evaluateCondition(age, recentlyPaid)).toMatchObject({
      truth: "partial",
      effect: "inform",
      partialMeaning: age.partial!.meaning,
      calendar: { gregorian: true, hijri: true },
      evidence: "sufficient",
    });
  });

  it("«عدم الجدولة» لا يُستنتج من مدة الدين ولا من تاريخ آخر سداد: unknown بطلب دليل (خطاب الدائن)", () => {
    expect(evaluateCondition(unscheduled, recentlyPaid)).toMatchObject({
      evaluationKind: "human_judgment",
      truth: "unknown",
      effect: "request_evidence",
      evidence: "insufficient",
      judgment: { requiresEvidence: true },
    });
  });
});

describe("شرط التأمين في الإعانة الطارئة يقرأ حقيقته وحدها", () => {
  const emergency = conditionProgramTemplates.emergency;
  const insurance = emergency.conditions.find(item => item.id === "emergency.condition.insured")!;
  it("الحقائق مستقلة: وجود التأمين يحقق الشرط وحده، ولا تدخل فيه المطالبة ولا مبلغ التعويض", () => {
    const facts = [
      fact(1, "incidentInsurable", true),
      fact(2, "insuranceValidAtIncident", true),
      fact(3, "insuranceClaimAccepted", false),
      fact(4, "insuranceCompensationAmount", 0),
    ];
    const outcome = evaluateCondition(insurance, input({ facts }));
    expect(outcome).toMatchObject({ applicability: "applicable", truth: "true", effect: "none" });
    expect(JSON.stringify(outcome)).not.toMatch(
      /insuranceClaimAccepted|insuranceCompensationAmount/
    );
    // ضرر لا يؤمَّن عليه: الشرط غير منطبق، لا «لا».
    expect(
      evaluateCondition(insurance, input({ facts: [fact(1, "incidentInsurable", false)] }))
    ).toMatchObject({ applicability: "not_applicable", effect: "none" });
    // قابلية التأمين غير معروفة: الانطباق مجهول، لا إسقاط.
    expect(
      evaluateCondition(insurance, input({ facts: [fact(2, "insuranceValidAtIncident", false)] }))
    ).toMatchObject({ applicability: "unknown", truth: "false", effect: "request_evidence" });
  });
});

describe("قرار معلّق على الشرط نفسه (pendingDecisions): المدد الفارغة decision_required", () => {
  it("health-wait-duration: الشرط decision_required برمزه بلا حساب، وغير المنطبق يبقى none", () => {
    const waiting = conditionProgramTemplates.health.conditions.find(
      item => item.id === "health.condition.waiting"
    )!;
    const patient = input({
      data: { healthConditionStartDate: "2020-01-01" },
      referenceDate: new Date("2026-06-01T08:00:00Z"),
      evaluationDate: new Date("2026-06-01T08:00:00Z"),
    });
    expect(
      evaluateCondition(waiting, patient, { decisionCode: "health-wait-duration" })
    ).toMatchObject({
      truth: "unknown",
      effect: "decision_required",
      decisionCode: "health-wait-duration",
    });
    // القرار المعلّق وحده سبب «قرار مطلوب»: البيانات نفسها بلا قرار معلّق لا تحمل رمزًا.
    const withoutPending = evaluateCondition(waiting, patient);
    expect(withoutPending.decisionCode).toBeUndefined();
    expect(withoutPending.effect).not.toBe("decision_required");
    const scoped = condition({
      appliesWhen: { op: "equals", factKey: "flag", value: true },
      evaluation: { kind: "fact_boolean", factKey: "x" },
    });
    expect(
      evaluateCondition(scoped, input({ data: { flag: false } }), { decisionCode: "test-decision" })
    ).toMatchObject({ applicability: "not_applicable", effect: "none" });
  });
});

describe("قوالب البرامج الأربعة: كل بند بنصه ومفتاح مصدره، وقوته كما يعلنها القالب", () => {
  const OWN_CONDITIONS = {
    debts: ["documented", "standing", "essential", "no_new_debt"],
    renovation: ["visited", "owned_home", "no_substitute", "safety", "two_quotes"],
    health: ["medical_report", "not_insured", "late_appointment", "waiting"],
    emergency: ["official_record", "insured", "basic_loss"],
  } as const;
  it.each(CONDITION_PROGRAM_PRODUCTS.map(product => [product] as const))(
    "%s: شروط البرنامج ثم الشرطان المشتركان بين البرامج، كلٌّ بنصه ومفتاح مصدره",
    product => {
      const template = conditionProgramTemplates[product];
      const own = CONDITION_PROGRAM_SOURCES[product].specials;
      const rows = [...own, ...CONDITION_PROGRAM_COMMON_CONDITIONS];
      const expectedKeys = [
        ...OWN_CONDITIONS[product].map(key => `tpl.${product}.cond.${key}`),
        "tpl.common.cond.means",
        "tpl.common.cond.social_security",
      ];
      expect(rows.map(row => row.sourceKey)).toEqual(expectedKeys);
      expect(own.map(row => row.number)).toEqual(OWN_CONDITIONS[product].map((_, i) => i + 1));
      for (const row of rows) {
        const items = template.conditions.filter(item => item.sourceKey === row.sourceKey);
        expect(items.length, row.sourceKey).toBeGreaterThanOrEqual(1);
        for (const item of items) expect(item.label.startsWith(row.textAr), item.id).toBe(true);
      }
      expect(new Set(template.conditions.map(item => item.sourceKey))).toEqual(
        new Set(expectedKeys)
      );
      expect(template.assessmentPattern).toBe("conditions_controls_committee");
      expect(template.factors).toEqual([]);
    }
  );

  it.each(CONDITION_PROGRAM_PRODUCTS.map(product => [product] as const))(
    "%s: شرط الضمان الاجتماعي وحده «غير ملزم» ولا يمنع، وقدرة الأسرة حكم بشري، وشروط البرنامج unspecified (condition-strength)",
    product => {
      const template = conditionProgramTemplates[product];
      const bySource = (key: string) => template.conditions.filter(item => item.sourceKey === key);
      const nonBinding = template.conditions.filter(item => item.strength === "non_binding");
      expect(nonBinding.map(item => item.id)).toEqual([`${product}.condition.social_security`]);
      for (const item of nonBinding) {
        expect(item.whenFalse, item.id).toBe("inform");
        expect(
          evaluateCondition(item, input({ facts: [fact(1, "socialSecurityBeneficiary", false)] }))
        ).toMatchObject({ truth: "false", effect: "inform" });
      }
      const means = bySource("tpl.common.cond.means");
      expect(means).toHaveLength(1);
      expect(means[0]).toMatchObject({
        subject: "household",
        evaluation: { kind: "human_judgment" },
      });
      for (const row of CONDITION_PROGRAM_SOURCES[product].specials)
        for (const item of bySource(row.sourceKey)) {
          expect(item.strength, item.id).toBe("unspecified");
          expect(item.whenFalse, item.id).not.toBe("block");
        }
      expect(
        template.conditions.some(
          item => item.strength === "mandatory" || item.whenFalse === "block"
        )
      ).toBe(false);
    }
  );

  it("الديون: مدة الدين date_compare بسنة واحدة وتقويم undecided وpartial، و«عدم الجدولة» و«إثبات الدين» حكمان بدليل", () => {
    const debts = conditionProgramTemplates.debts;
    const age = debts.conditions.find(item => item.id === "debts.condition.standing.age")!;
    // التاريخ المرجعي «تاريخ تقديم الطلب» صريحًا، والتقويم ما زال غير محسوم.
    expect(age.evaluation).toEqual({
      kind: "date_compare",
      fromFact: "debtStartDate",
      toFact: "reference_date",
      minYears: 1,
      calendar: "undecided",
      ageBasis: "completed_years",
      referenceBasis: "application_reference_date",
    });
    expect(age.partial?.meaning).toContain("بلا جدولة");
    expect(
      debts.conditions.find(item => item.id === "debts.condition.standing.unscheduled")!.evaluation
    ).toMatchObject({
      kind: "human_judgment",
      requiresEvidence: true,
      guidanceSourceKey: "tpl.debts.cond.standing",
    });
    expect(
      debts.conditions.find(item => item.sourceKey === "tpl.debts.cond.documented")!.evaluation
    ).toMatchObject({ kind: "human_judgment", requiresEvidence: true });
  });

  it("الترميم: ملكية المسكن لبنود الترميم وحدها (item_type)، وغياب البديل لبنود الأثاث والأجهزة", () => {
    const renovation = conditionProgramTemplates.renovation;
    expect(
      renovation.conditions.find(item => item.sourceKey === "tpl.renovation.cond.owned_home")
    ).toMatchObject({
      subject: "item",
      appliesWhen: { op: "item_type", itemTypes: ["renovation"] },
      evaluation: { kind: "fact_boolean", factKey: "ownedPrimaryHome" },
    });
    expect(
      renovation.conditions.find(item => item.sourceKey === "tpl.renovation.cond.no_substitute")
    ).toMatchObject({ appliesWhen: { op: "item_type", itemTypes: ["furniture", "appliance"] } });
  });

  it("الترميم: ضرر السلامة أو الصحة حكم بشري واحد على نصه كاملًا، لا يُقسم ولا يُحسب من بيانات الطلب", () => {
    const renovation = conditionProgramTemplates.renovation;
    const safety = renovation.conditions.filter(
      item => item.sourceKey === "tpl.renovation.cond.safety"
    );
    expect(safety).toHaveLength(1);
    expect(safety[0]).toEqual({
      id: "renovation.condition.safety",
      label: CONDITION_PROGRAM_SOURCES.renovation.specials.find(row => row.key === "safety")!
        .textAr,
      sourceKey: "tpl.renovation.cond.safety",
      subject: "application",
      strength: "unspecified",
      whenFalse: "refer",
      whenUnknown: "request_evidence",
      evaluation: {
        kind: "human_judgment",
        judgmentKey: "renovation.condition.safety",
        requiresEvidence: false,
        guidanceSourceKey: "tpl.renovation.cond.safety",
      },
    });
    // لا مدة محسوبة في أي شرط من الترميم، ولا قرار تقويم معلّق بلا شرط زمني.
    expect(JSON.stringify(renovation.conditions)).not.toMatch(/date_compare/);
    expect(renovation.pendingDecisions.map(item => item.code)).not.toContain("age-calendar");
    // وفي التقييم: بلا حكم مسجل الشرط unknown بطلب دليل، ولو حملت بيانات الطلب قيمة باسمه.
    expect(
      evaluateCondition(
        safety[0],
        input({
          data: { "renovation.condition.safety": false, ownedPrimaryHome: false },
          itemType: "furniture",
          evaluationDate: day(2026, 10, 9),
        })
      )
    ).toMatchObject({
      applicability: "applicable",
      truth: "unknown",
      effect: "request_evidence",
      judgment: {
        judgmentKey: "renovation.condition.safety",
        guidanceSourceKey: "tpl.renovation.cond.safety",
      },
    });
  });

  it("الطوارئ: التأمين appliesWhen incidentInsurable = true؛ وكل مدة فارغة في القوالب يعلّقها قرار على شرطها، وهي مدة انتظار العلاج وحدها (health-wait-duration)", () => {
    const emergency = conditionProgramTemplates.emergency;
    expect(
      emergency.conditions.find(item => item.id === "emergency.condition.insured")!.appliesWhen
    ).toEqual({ op: "equals", factKey: "incidentInsurable", value: true });
    expect(conditionProgramTemplates.health.pendingDecisions).toEqual(
      expect.arrayContaining([
        { code: "health-wait-duration", affects: ["conditions.health.condition.waiting"] },
      ])
    );
    const blank = CONDITION_PROGRAM_PRODUCTS.flatMap(product =>
      conditionProgramTemplates[product].conditions
        .filter(
          item => item.evaluation.kind === "date_compare" && item.evaluation.minYears === undefined
        )
        .map(item => ({ item, pending: conditionProgramTemplates[product].pendingDecisions }))
    );
    expect(blank.map(({ item }) => item.id)).toEqual(["health.condition.waiting"]);
    for (const { item, pending } of blank) {
      expect(item.evaluation).toMatchObject({
        kind: "date_compare",
        toFact: "reference_date",
        calendar: "undecided",
      });
      expect(
        pending.some(decision => decision.affects.includes(`conditions.${item.id}`)),
        item.id
      ).toBe(true);
    }
  });
});
