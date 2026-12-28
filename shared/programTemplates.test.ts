import { describe, expect, it } from "vitest";
import organization from "../config/organization.json";
import { BENEFIT_PERIODS } from "./workflow/benefitRules";
import {
  PROGRAM_TEMPLATES,
  buildTemplateDraft,
  policyValuePathViolations,
  programTemplate,
  type TemplateParams,
} from "./programTemplates";

const scoreParams: TemplateParams = {
  threshold: 55,
  factors: [
    {
      id: "income",
      label: "الدخل",
      dictionaryKey: "monthlyIncome",
      kind: "numeric_band",
      bands: [
        {
          id: "low",
          label: "أقل من حد",
          sourceText: "أقل من الحد المكتوب",
          min: 0,
          max: 1000,
          points: 40,
        },
        { id: "high", label: "أعلى", sourceText: "أعلى من الحد", min: 1000, points: 10 },
      ],
    },
  ],
  benefit: { type: "fixed", fixedAmount: 700 },
};
const committeeParams: TemplateParams = {
  benefit: { type: "committee_amount_within_cap", capAmount: 5000 },
};
const PARAMS: Record<number, TemplateParams> = {
  1: scoreParams,
  2: committeeParams,
  4: { ...committeeParams, itemTypes: ["furniture", "appliance"] },
  5: committeeParams,
};
const draftOf = (id: number, params: TemplateParams = PARAMS[id]) => {
  const built = buildTemplateDraft(id, params);
  if (!built.ok) throw new Error(`فشل بناء القالب ${id}: ${built.reasonAr}`);
  return built.draft;
};

describe("القوالب الخمسة", () => {
  it("العناوين المعتمدة، والثالث وحده معطّل بسبب عربي يذكر أنه غير متاح بعد", () => {
    expect(PROGRAM_TEMPLATES.map(item => [item.id, item.titleAr])).toEqual([
      [1, "نقاط ثم مبلغ"],
      [2, "شروط ثم لجنة ومبلغ"],
      [3, "جدول استحقاق ثم اعتماد"],
      [4, "بنود مع موافقة جزئية"],
      [5, "حالة طارئة بمسار مفوض"],
    ]);
    expect(PROGRAM_TEMPLATES.filter(item => !item.enabled).map(item => item.id)).toEqual([3]);
    // بكلمات المسرد، بلا «المحرك» ولا «المسار المفوض».
    expect(programTemplate(3)?.disabledReasonAr).toMatch(/غير متاح بعد/);
    expect(programTemplate(5)?.noticeAr).toMatch(/التفويض بالقرار دون لجنة غير متاح بعد/);
    for (const item of PROGRAM_TEMPLATES)
      expect(
        [item.summaryAr, item.disabledReasonAr ?? "", item.noticeAr ?? ""].join(" ")
      ).not.toMatch(/المحرك|المسار المفوض|بحد تحدده/);
    for (const template of PROGRAM_TEMPLATES) expect(template.summaryAr.length).toBeGreaterThan(10);
  });

  it("القالب 3 يرفض بسببه ولا يبني مسودة", () => {
    const built = buildTemplateDraft(3, {});
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.reasonAr).toBe(programTemplate(3)!.disabledReasonAr);
  });

  it("قالب غير معروف يرفض", () => {
    expect(buildTemplateDraft(9, {}).ok).toBe(false);
  });

  it("القالب 1: لا حفظ بلا حد النقاط ولا عوامل ولا قاعدة منفعة، والرسالة تسمّي المطلوب", () => {
    // الرسالة تسمّي الحقل باسمه في المسرد «النقاط المطلوبة للقبول».
    expect(buildTemplateDraft(1, { ...scoreParams, threshold: undefined })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("النقاط المطلوبة للقبول"),
    });
    expect(buildTemplateDraft(1, { ...scoreParams, factors: [] })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("عامل"),
    });
    expect(buildTemplateDraft(1, { ...scoreParams, benefit: undefined })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("نوع المنفعة"),
    });
    expect(buildTemplateDraft(1, { ...scoreParams, threshold: -1 }).ok).toBe(false);
  });

  it("رسائل المدخل بكلمات المسرد، بلا «معرّف» ولا مسار إنجليزي ولا «القاموس» وحده", () => {
    const factor = scoreParams.factors![0];
    const duplicate = buildTemplateDraft(1, { ...scoreParams, factors: [factor, factor] });
    expect(duplicate).toMatchObject({
      ok: false,
      reasonAr: "تكرر العامل «الدخل»: احذف أحدهما أو غيّر سؤاله.",
    });
    expect(
      buildTemplateDraft(1, { ...scoreParams, factors: [{ ...factor, bands: [] }] })
    ).toMatchObject({ ok: false, reasonAr: "بيانات «العوامل» في القالب ناقصة أو غير صحيحة." });
    expect(buildTemplateDraft(1, { ...scoreParams, threshold: -1 })).toMatchObject({
      ok: false,
      reasonAr: "بيانات «النقاط المطلوبة للقبول» في القالب ناقصة أو غير صحيحة.",
    });
    expect(buildTemplateDraft(1, { ...scoreParams, factors: [] })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("قاموس المفاهيم"),
    });
    expect(buildTemplateDraft(4, { ...committeeParams })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("مثل: أثاث، أجهزة منزلية، ترميم"),
    });
    const four = draftOf(4).ruleSchema as {
      conditions: Array<{ label: string }>;
      publicDecisionNote: string;
    };
    expect(four.conditions.map(item => item.label)).toEqual(["تحقق الشروط في البند المطلوب"]);
    expect(four.publicDecisionNote).toContain("دون نقاط مطلوبة للقبول");
    expect(four.publicDecisionNote).not.toMatch(/حد قبول/);
  });

  it("القالب 1 يحفظ بمبلغ ثابت أو مبلغ اللجنة، ولا يقبل «مبلغ من الجدول» ولا يخلق جداول", () => {
    const draft = draftOf(1);
    expect(draft.ruleSchema).toMatchObject({
      schemaVersion: 2,
      assessmentPattern: "score_threshold",
      scoring: { threshold: 55 },
      tables: [],
    });
    expect(draft.benefitRule).toMatchObject({ benefitType: "fixed", fixedAmount: 700 });
    expect(
      buildTemplateDraft(1, { ...scoreParams, benefit: { type: "table_lookup" as never } })
    ).toMatchObject({ ok: false, reasonAr: expect.stringContaining("جدول") });
    expect(buildTemplateDraft(1, { ...scoreParams, benefit: { type: "fixed" } })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("المبلغ"),
    });
  });

  it("القوالب 2 و4 و5: لا حفظ بلا سقف حين تكون المنفعة مبلغ اللجنة", () => {
    for (const id of [2, 4, 5]) {
      const withoutCap = {
        ...PARAMS[id],
        benefit: { type: "committee_amount_within_cap" as const },
      };
      expect(buildTemplateDraft(id, withoutCap)).toMatchObject({
        ok: false,
        reasonAr: expect.stringContaining("سقف"),
      });
      expect(buildTemplateDraft(id, { ...PARAMS[id], benefit: undefined })).toMatchObject({
        ok: false,
        reasonAr: expect.stringContaining("سقف"),
      });
    }
    expect(buildTemplateDraft(4, { ...committeeParams })).toMatchObject({
      ok: false,
      reasonAr: expect.stringContaining("بنود"),
    });
  });

  it("الأنماط: 1 نقاط، و2 و4 و5 شروط وضوابط ولجنة؛ والقالب 4 شروطه بالبنود (subject: item) بأنواعها من المدخل، وكلها schemaVersion 2 بلا جداول", () => {
    expect((draftOf(2).ruleSchema as { assessmentPattern: string }).assessmentPattern).toBe(
      "conditions_controls_committee"
    );
    expect((draftOf(5).ruleSchema as { assessmentPattern: string }).assessmentPattern).toBe(
      "conditions_controls_committee"
    );
    const four = draftOf(4).ruleSchema as {
      assessmentPattern: string;
      conditions: Array<{ subject: string; itemTypes?: string[] }>;
    };
    expect(four.assessmentPattern).toBe("conditions_controls_committee");
    expect(four.conditions.length).toBeGreaterThan(0);
    expect(
      four.conditions.every(
        item => item.subject === "item" && item.itemTypes?.join() === "furniture,appliance"
      )
    ).toBe(true);
    for (const id of [1, 2, 4, 5])
      expect(draftOf(id).ruleSchema).toMatchObject({
        schemaVersion: 2,
        boundaryConvention: "lower_inclusive_upper_exclusive",
        tables: [],
      });
  });

  it("كل حقل بمفتاح قاموس، وtraceabilityVersion = 1، والقالب 5 ينبه إلى أن التفويض بالقرار غير متاح بعد", () => {
    for (const id of [1, 2, 4, 5]) {
      const { fieldSchema } = draftOf(id);
      expect(fieldSchema).toMatchObject({ traceabilityVersion: 1 });
      for (const field of (fieldSchema as { fields: Array<{ dictionaryKey?: string }> }).fields)
        expect(field.dictionaryKey).toMatch(/\S/);
    }
    expect(draftOf(5).notices.join(" ")).toMatch(/التفويض بالقرار دون لجنة غير متاح بعد/);
    expect(draftOf(2).notices.join(" ")).not.toMatch(/التفويض/);
  });

  it("تسميات محايدة: لا اسم الجهة ولا نوعها في أي نص من أي قالب", () => {
    const texts = [...[1, 2, 4, 5].map(id => draftOf(id)), ...PROGRAM_TEMPLATES].map(item =>
      JSON.stringify(item)
    );
    for (const text of texts)
      for (const name of [organization.nameAr, organization.shortNameAr, "الجمعية", "المؤسسة"])
        expect(text).not.toContain(name);
  });

  it("لا قيمة سياسة مخترعة: مسارات محددة غائبة ما لم يأتِ بها المدخل", () => {
    for (const id of [1, 2, 4, 5])
      expect(policyValuePathViolations(draftOf(id), PARAMS[id])).toEqual([]);
    // لا تُخترع قيمة غير معلنة: القوالب 2 و4 و5 بلا حد نقاط ولا مقام ولا معاملات مبلغ ولا استثناءات.
    const two = draftOf(2).ruleSchema as Record<string, unknown>;
    for (const key of ["scoring", "amountPolicy", "exceptions"])
      expect(two).not.toHaveProperty(key);
    expect(draftOf(1).ruleSchema).not.toHaveProperty("scoring.scaleMax");
    expect(draftOf(2).benefitRule).not.toHaveProperty("fixedAmount");
    expect(draftOf(1).benefitRule).not.toHaveProperty("capAmount");
  });

  it("اختبار طفرة: حقن 60 في أي مسار ممنوع يُكتشف", () => {
    const mutate = (id: number, edit: (draft: ReturnType<typeof draftOf>) => void) => {
      const draft = structuredClone(draftOf(id));
      edit(draft);
      return policyValuePathViolations(draft, PARAMS[id]);
    };
    expect(
      mutate(2, draft => {
        (draft.ruleSchema as Record<string, unknown>).scoring = { threshold: 60 };
      })
    ).toContain("ruleSchema.scoring");
    expect(
      mutate(1, draft => {
        (draft.ruleSchema as { scoring: Record<string, unknown> }).scoring.scaleMax = 60;
      })
    ).toContain("ruleSchema.scoring.scaleMax");
    expect(
      mutate(1, draft => {
        (draft.benefitRule as Record<string, unknown>).capAmount = 60;
      })
    ).toContain("benefitRule.capAmount");
    expect(
      mutate(2, draft => {
        (draft.benefitRule as Record<string, unknown>).fixedAmount = 60;
      })
    ).toContain("benefitRule.fixedAmount");
    expect(
      mutate(2, draft => {
        (draft.ruleSchema as Record<string, unknown>).amountPolicy = { higherTierAbove: 60 };
      })
    ).toContain("ruleSchema.amountPolicy");
    expect(
      mutate(4, draft => {
        (draft.ruleSchema as { tables: unknown[] }).tables = [{ id: "x" }];
      })
    ).toContain("ruleSchema.tables");
    // وحد النقاط يأتي من المدخل وحده: 55 لا 60.
    expect(
      mutate(1, draft => {
        (draft.ruleSchema as { scoring: { threshold: number } }).scoring.threshold = 60;
      })
    ).toContain("ruleSchema.scoring.threshold");
  });

  it("الفترة تقبل قيم المنفعة المعتمدة وحدها", () => {
    expect(
      buildTemplateDraft(1, {
        ...scoreParams,
        benefit: { type: "fixed", fixedAmount: 700, period: BENEFIT_PERIODS[0] },
      }).ok
    ).toBe(true);
    expect(
      buildTemplateDraft(1, {
        ...scoreParams,
        benefit: { type: "fixed", fixedAmount: 700, period: "weekly" as never },
      }).ok
    ).toBe(false);
  });
});
