/**
 * القوالب الخمسة لمسودة برنامج جديد. دوال نقية بلا خادم ولا قاعدة بيانات:
 * buildTemplateDraft يبني fieldSchema وruleSchema وexplanationSchema وقاعدة المنفعة من مدخل المسؤول وحده.
 *
 *  - لا قيمة سياسة مخترعة: حد النقاط والمبلغ والسقف وأنواع البنود وشرائح العوامل كلها من المدخل، وغيابها رفض بسبب عربي
 *    (كل قيمة يمنع غيابُها حفظ المسودة تُطلب عند الإنشاء)؛ policyValuePathViolations يحرس المسارات المحصورة.
 *  - بلا جداول: لا محاور فارغة تمنع الحفظ (table_axis_invalid)؛ والمنفعة مبلغ ثابت أو مبلغ تقرره اللجنة ضمن سقف أو اقتراح الباحث، و«مبلغ من
 *    الجدول» معطّل ما لم يوجد جدول.
 *  - القالب 3 معطّل: نمط eligibility_table غير مفعّل في المحرك (server/domain/policyValidation.ts، الخطأ assessment_pattern_not_enabled) ولا يُستبدل بنمط آخر.
 *  - نصوص الواجهة والرسائل بكلمات المسرد: لا «المحرك» ولا «معرّف» ولا مسار إنجليزي يصل الموظف.
 *  - تسميات محايدة («تصويت اللجنة» لا اسم جهة).
 */
import { z } from "zod";
import { BENEFIT_PERIODS } from "./workflow/benefitRules";

export type TemplateId = 1 | 2 | 3 | 4 | 5;

export type ProgramTemplateInfo = {
  id: TemplateId;
  titleAr: string;
  summaryAr: string;
  enabled: boolean;
  /** سبب التعطيل (القالب المعطّل وحده). */
  disabledReasonAr?: string;
  /** تنبيه يظهر مع القالب القابل للإنشاء. */
  noticeAr?: string;
};

export const TEMPLATE_3_DISABLED_REASON_AR =
  "هذا القالب غير متاح بعد: نتيجته تُقرأ من جدول استحقاق لم يُجهَّز في النظام. اختر قالبًا آخر.";
export const TEMPLATE_5_NOTICE_AR =
  "تُنشأ مسودة بالشروط واللجنة كالمعتاد. التفويض بالقرار دون لجنة غير متاح بعد.";

export const PROGRAM_TEMPLATES: readonly ProgramTemplateInfo[] = [
  {
    id: 1,
    titleAr: "نقاط ثم مبلغ",
    summaryAr:
      "تُجمع نقاط عوامل تختارها، ويُقارن المجموع بالنقاط المطلوبة للقبول، ثم يُحدد المبلغ ثابتًا أو تقترحه اللجنة ضمن سقف.",
    enabled: true,
  },
  {
    id: 2,
    titleAr: "شروط ثم لجنة ومبلغ",
    summaryAr: "تُدرس الشروط والضوابط دراسة بشرية ثم تقرر اللجنة المبلغ ضمن سقف تحدده.",
    enabled: true,
  },
  {
    id: 3,
    titleAr: "جدول استحقاق ثم اعتماد",
    summaryAr: "يُقرأ الاستحقاق من جدول ثم يعتمد صاحب الصلاحية. غير متاح حاليًا.",
    enabled: false,
    disabledReasonAr: TEMPLATE_3_DISABLED_REASON_AR,
  },
  {
    id: 4,
    titleAr: "بنود مع موافقة جزئية",
    summaryAr: "تُدرس الشروط لكل بند من البنود المطلوبة، وتوافق اللجنة على بعضها وترفض بعضها.",
    enabled: true,
  },
  {
    id: 5,
    titleAr: "حالة طارئة بمسار مفوض",
    summaryAr: "دراسة حالة طارئة بشروط ولجنة ومبلغ ضمن سقف.",
    enabled: true,
    noticeAr: TEMPLATE_5_NOTICE_AR,
  },
];

export const programTemplate = (id: number): ProgramTemplateInfo | undefined =>
  PROGRAM_TEMPLATES.find(item => item.id === id);

const text = (max: number) => z.string().trim().min(1).max(max);
const positiveNumber = z.number().finite().min(0);

export const TEMPLATE_BENEFIT_TYPES = [
  "fixed",
  "committee_amount_within_cap",
  "caseworker_proposal",
] as const;
export type TemplateBenefitType = (typeof TEMPLATE_BENEFIT_TYPES)[number];

const bandParam = z.object({
  id: text(64),
  label: text(180),
  sourceText: text(400),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  equals: text(96).optional(),
  points: z.number().finite().min(0).max(1000),
});
const factorParam = z.object({
  id: text(64),
  label: text(180),
  dictionaryKey: text(96),
  kind: z.enum(["numeric_band", "select"]),
  valueSchema: z
    .object({
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      precision: z.number().int().min(0).max(6).optional(),
      unit: z.enum(["SAR", "count", "years"]).optional(),
    })
    .optional(),
  bands: z.array(bandParam).min(1),
});
const fieldParam = z.object({
  dictionaryKey: text(96),
  label: text(180),
  kind: z.enum(["numeric_band", "select"]),
  required: z.boolean().optional(),
});

/** مدخل القالب، يختاره المسؤول عند الإنشاء. كل قيمة سياسة منه، فلا قيمة مخترعة في القالب. */
export const templateParamsSchema = z.object({
  fields: z.array(fieldParam).max(60).optional(),
  threshold: positiveNumber.optional(),
  scaleMax: z.number().finite().positive().optional(),
  factors: z.array(factorParam).max(40).optional(),
  benefit: z
    .object({
      type: z.string(),
      fixedAmount: positiveNumber.optional(),
      capAmount: positiveNumber.optional(),
      period: z.enum(BENEFIT_PERIODS).optional(),
    })
    .optional(),
  itemTypes: z.array(text(96)).max(30).optional(),
  conditions: z
    .array(z.object({ label: text(240) }))
    .max(30)
    .optional(),
  publicDecisionNote: text(1000).optional(),
});
export type TemplateParams = z.input<typeof templateParamsSchema>;

export type TemplateBenefitRule = {
  benefitType: TemplateBenefitType;
  fixedAmount?: number;
  capAmount?: number;
  period?: (typeof BENEFIT_PERIODS)[number];
  recipientType: "applicant";
  recipientVerificationRequired: true;
  dualApprovalRequired: true;
};
export type TemplateDraft = {
  fieldSchema: {
    traceabilityVersion: 1;
    fields: Array<Record<string, unknown>>;
    requiredDocuments: [];
  };
  ruleSchema: Record<string, unknown>;
  explanationSchema: Record<string, unknown>;
  benefitRule: TemplateBenefitRule;
  notices: string[];
};
export type TemplateBuild = { ok: true; draft: TemplateDraft } | { ok: false; reasonAr: string };

const DEFAULT_PUBLIC_NOTE =
  "نتيجة أولية بحسب البيانات المقدمة، والقرار النهائي للجنة وصاحب الصلاحية.";
const COMMITTEE_NOTE =
  "تدرس اللجنة الشروط والضوابط وتحكم بقرار مسبب، دون نقاط مطلوبة للقبول. واللجنة تقترح المبلغ ضمن السقف، ويعتمده صاحب الصلاحية.";
const fail = (reasonAr: string): TemplateBuild => ({ ok: false, reasonAr });

function benefitOf(
  templateId: TemplateId,
  params: z.output<typeof templateParamsSchema>
): { benefit: TemplateBenefitRule } | { reasonAr: string } {
  const given = params.benefit;
  // 2 و4 و5: مبلغ اللجنة ضمن سقف هو الأصل، فغياب النوع يعني ذلك ويُطلب السقف.
  const type = given?.type ?? (templateId === 1 ? undefined : "committee_amount_within_cap");
  if (!type)
    return {
      reasonAr: "حدد نوع المنفعة: مبلغ ثابت، أو مبلغ تقرره اللجنة ضمن سقف، أو اقتراح من الباحث.",
    };
  if (type === "table_lookup" || type === "classification_conditional")
    return {
      reasonAr:
        "«مبلغ من الجدول» غير متاح في القالب: لا جدول فيه. اختر مبلغًا ثابتًا أو مبلغًا تقرره اللجنة ضمن سقف.",
    };
  if (!(TEMPLATE_BENEFIT_TYPES as readonly string[]).includes(type))
    return {
      reasonAr:
        "نوع المنفعة غير متاح في القالب: اختر مبلغًا ثابتًا، أو مبلغًا تقرره اللجنة ضمن سقف، أو اقتراحًا من الباحث.",
    };
  const base = {
    recipientType: "applicant" as const,
    recipientVerificationRequired: true as const,
    dualApprovalRequired: true as const,
    ...(given?.period ? { period: given.period } : {}),
  };
  if (type === "fixed") {
    if (given?.fixedAmount === undefined) return { reasonAr: "حدد المبلغ الثابت للمنفعة." };
    return {
      benefit: {
        benefitType: "fixed",
        fixedAmount: given.fixedAmount,
        ...(given.capAmount !== undefined ? { capAmount: given.capAmount } : {}),
        ...base,
      },
    };
  }
  if (type === "committee_amount_within_cap") {
    if (!(given?.capAmount !== undefined && given.capAmount > 0))
      return { reasonAr: "حدد سقف المبلغ الذي تقرره اللجنة: لا مبلغ بلا سقف معلن." };
    return {
      benefit: { benefitType: "committee_amount_within_cap", capAmount: given.capAmount, ...base },
    };
  }
  return {
    benefit: {
      benefitType: "caseworker_proposal",
      ...(given?.capAmount !== undefined ? { capAmount: given.capAmount } : {}),
      ...base,
    },
  };
}

const fieldOf = (item: {
  dictionaryKey: string;
  label: string;
  kind: "numeric_band" | "select";
  required?: boolean;
}): Record<string, unknown> => ({
  id: item.dictionaryKey,
  dictionaryKey: item.dictionaryKey,
  label: item.label,
  kind: item.kind,
  stage: "applicant",
  required: item.required ?? true,
});

function fieldSchemaOf(
  params: z.output<typeof templateParamsSchema>
): TemplateDraft["fieldSchema"] {
  const fields = new Map<string, Record<string, unknown>>();
  for (const item of params.fields ?? []) fields.set(item.dictionaryKey, fieldOf(item));
  for (const factor of params.factors ?? [])
    if (!fields.has(factor.dictionaryKey))
      fields.set(
        factor.dictionaryKey,
        fieldOf({ dictionaryKey: factor.dictionaryKey, label: factor.label, kind: factor.kind })
      );
  return { traceabilityVersion: 1, fields: Array.from(fields.values()), requiredDocuments: [] };
}

const BASE_RULE = {
  schemaVersion: 2,
  boundaryConvention: "lower_inclusive_upper_exclusive",
} as const;

function scoreRule(
  params: z.output<typeof templateParamsSchema>
): { rule: Record<string, unknown> } | { reasonAr: string } {
  if (params.threshold === undefined)
    return {
      reasonAr:
        "اكتب «النقاط المطلوبة للقبول» التي يقارن بها مجموع النقاط؛ لا تُحفظ مسودة نقاط بدونها.",
    };
  if (!params.factors?.length)
    return {
      reasonAr: "أضف عاملًا واحدًا على الأقل للنقاط: سؤالًا من قاموس المفاهيم، مع شرائحه ونقاطه.",
    };
  const ids = new Set<string>();
  for (const factor of params.factors) {
    if (ids.has(factor.id))
      return { reasonAr: `تكرر العامل «${factor.label}»: احذف أحدهما أو غيّر سؤاله.` };
    ids.add(factor.id);
  }
  const factors = params.factors.map(factor => ({
    id: factor.id,
    label: factor.label,
    fieldId: factor.dictionaryKey,
    kind: factor.kind,
    stage: "applicant",
    required: true,
    ...(factor.valueSchema ? { valueSchema: factor.valueSchema } : {}),
    bands: factor.bands.map(band => ({
      id: band.id,
      label: band.label,
      sourceText: band.sourceText,
      ...(band.min !== undefined ? { min: band.min } : {}),
      ...(band.max !== undefined ? { max: band.max } : {}),
      ...(band.equals !== undefined ? { equals: band.equals } : {}),
      effects: [{ type: "score", points: band.points }],
    })),
  }));
  return {
    rule: {
      ...BASE_RULE,
      assessmentPattern: "score_threshold",
      scoring: {
        threshold: params.threshold,
        ...(params.scaleMax !== undefined ? { scaleMax: params.scaleMax } : {}),
      },
      factors,
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      publicDecisionNote: params.publicDecisionNote ?? DEFAULT_PUBLIC_NOTE,
    },
  };
}

type ConditionRow = Record<string, unknown>;
function judged(
  id: string,
  label: string,
  templateId: TemplateId,
  subject: "application" | "item",
  itemTypes?: readonly string[]
): ConditionRow {
  return {
    id,
    label,
    sourceKey: `template:${templateId}:${id}`,
    subject,
    ...(itemTypes ? { itemTypes: [...itemTypes] } : {}),
    // القوة غير محددة حتى يعتمدها المسؤول: لا منع ولا قوة مخترعة، و«لا» تُحال و«غير معروف» يطلب دليلًا.
    strength: "unspecified",
    whenFalse: "refer",
    whenUnknown: "request_evidence",
    evaluation: {
      kind: "human_judgment",
      judgmentKey: id,
      requiresEvidence: false,
      guidanceSourceKey: `template:${templateId}:${id}`,
    },
  };
}

function committeeRule(
  templateId: 2 | 4 | 5,
  params: z.output<typeof templateParamsSchema>
): { rule: Record<string, unknown> } | { reasonAr: string } {
  let conditions: ConditionRow[];
  if (templateId === 4) {
    if (!params.itemTypes?.length)
      return {
        reasonAr:
          "حدد أنواع البنود التي تُدرس كل منها على حدة، مثل: أثاث، أجهزة منزلية، ترميم. لا موافقة جزئية بلا بنود.",
      };
    conditions = [
      judged(
        "item.condition.1",
        "تحقق الشروط في البند المطلوب",
        templateId,
        "item",
        params.itemTypes
      ),
    ];
  } else {
    conditions = (params.conditions ?? []).map((item, index) =>
      judged(`condition.${index + 1}`, item.label, templateId, "application")
    );
  }
  return {
    rule: {
      ...BASE_RULE,
      assessmentPattern: "conditions_controls_committee",
      factors: [],
      conditions,
      controls: [],
      groups: [],
      guidance: [],
      tables: [],
      pendingDecisions: [],
      publicDecisionNote: params.publicDecisionNote ?? COMMITTEE_NOTE,
    },
  };
}

/** اسم القسم بكلمة المسرد لأول جزء من مسار خطأ المدخل، فلا يرى الموظف مسارًا إنجليزيًا مثل factors.0.bands. */
const PARAM_SECTION_LABELS_AR: Readonly<Record<string, string>> = {
  fields: "الأسئلة",
  factors: "العوامل",
  benefit: "المبلغ",
  itemTypes: "أنواع البنود",
  conditions: "الشروط",
  threshold: "النقاط المطلوبة للقبول",
  scaleMax: "الدرجة الكاملة",
  publicDecisionNote: "ملاحظة القرار",
};
const invalidParamsReasonAr = (path: readonly unknown[] | undefined): string => {
  const label = PARAM_SECTION_LABELS_AR[String(path?.[0] ?? "")];
  return label
    ? `بيانات «${label}» في القالب ناقصة أو غير صحيحة.`
    : "بعض بيانات القالب ناقصة أو غير صحيحة.";
};

/** يبني مسودة قالب من مدخله. لا يكتب شيئًا ولا يفحص القاموس (يفحصه الخادم عند الحفظ بـ draftSaveIssue). */
export function buildTemplateDraft(templateId: number, rawParams: TemplateParams): TemplateBuild {
  const template = programTemplate(templateId);
  if (!template) return fail("قالب غير معروف: اختر أحد القوالب المعروضة.");
  if (!template.enabled) return fail(template.disabledReasonAr ?? "هذا القالب غير متاح حاليًا.");
  const parsed = templateParamsSchema.safeParse(rawParams ?? {});
  if (!parsed.success) return fail(invalidParamsReasonAr(parsed.error.issues[0]?.path));
  const params = parsed.data;
  const id = template.id;
  const benefit = benefitOf(id, params);
  if ("reasonAr" in benefit) return fail(benefit.reasonAr);
  const built = id === 1 ? scoreRule(params) : committeeRule(id as 2 | 4 | 5, params);
  if ("reasonAr" in built) return fail(built.reasonAr);
  return {
    ok: true,
    draft: {
      fieldSchema: fieldSchemaOf(params),
      ruleSchema: built.rule,
      explanationSchema: {
        summary: `مسودة من قالب «${template.titleAr}»؛ راجع الأسئلة والشروط والمبالغ قبل الاختبار والنشر.`,
      },
      benefitRule: benefit.benefit,
      notices: template.noticeAr ? [template.noticeAr] : [],
    },
  };
}

const read = (root: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
      root
    );

/**
 * المسارات المحصورة: قيمة السياسة فيها من المدخل وحده، وغيابه يعني غيابها. تعيد المسارات المخالفة (الفارغة = سليمة).
 * قائمة صريحة لا مسح عام لأرقام، واختبار طفرة يحقن 60 فيها فيُكتشف.
 */
export function policyValuePathViolations(
  draft: Pick<TemplateDraft, "ruleSchema" | "benefitRule">,
  rawParams: TemplateParams,
  templateId?: number
): string[] {
  const params = rawParams ?? {};
  const isScore =
    templateId === undefined
      ? (draft.ruleSchema as { assessmentPattern?: unknown }).assessmentPattern ===
        "score_threshold"
      : templateId === 1;
  const given = params.benefit;
  const expectations: Array<[string, unknown]> = [
    ["ruleSchema.scoring", isScore ? read(draft, "ruleSchema.scoring") : undefined],
    ["ruleSchema.scoring.threshold", isScore ? params.threshold : undefined],
    ["ruleSchema.scoring.scaleMax", isScore ? params.scaleMax : undefined],
    ["ruleSchema.scoring.voteFactorId", undefined],
    ["ruleSchema.amountPolicy", undefined],
    ["ruleSchema.exceptions", undefined],
    ["ruleSchema.tables", []],
    ["ruleSchema.pendingDecisions", []],
    ["benefitRule.fixedAmount", given?.type === "fixed" ? given.fixedAmount : undefined],
    ["benefitRule.capAmount", given?.capAmount],
    ["benefitRule.percentageRate", undefined],
    ["benefitRule.sourceFieldKey", undefined],
  ];
  return expectations
    .filter(([path, expected]) => JSON.stringify(read(draft, path)) !== JSON.stringify(expected))
    .map(([path]) => path);
}
