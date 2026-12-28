/**
 * بيانات برامج الشروط النموذجية الأربعة: سداد الديون، والترميم والتجهيز، والعلاج، والإعانة الطارئة.
 * النصوص والأرقام أمثلة كُتبت لتجربة المنصة، وليست سياسة جهة بعينها، والجهة تعدّلها في محرر البرنامج.
 *
 * ما يلتزم به القالب:
 * - كل شرط بلا قوة محددة (unspecified) حتى تعتمدها الجهة، عدا شروط الاطلاع فهي «غير ملزم» (non_binding). فلا شرط مانع في القوالب.
 * - اتجاه كل ضابط وقوته unspecified: تحدده الجهة، فلا يختار القالب «داعمًا» أو «معاكسًا».
 * - البرامج الأربعة تعرض معًا قدرات محرك الشروط: مدة تُحسب من تاريخ (date_compare)، وإجابة موثقة (fact_boolean)، وحكم بشري بدليل أو بلا
 *   دليل، وشرط لنوع بند واحد (item_type)، وشرط لا ينطبق إلا عند إجابة معينة، ومجموعة يكفي أحد شروطها، ومدة تنتظر قرار الجهة.
 * - توجيهات المداولة لا تمنع القرار. والسقف ليس توجيهًا بل قاعدة مبلغ في conditionProgramBenefitRules.
 *
 * مفتاح مصدر كل بند ثابت: tpl.<البرنامج>.cond.<اسم> للشرط، وtpl.common.cond.<اسم> للشرط المشترك بين البرامج، وtpl.<البرنامج>.ctl.<اسم>
 * للضابط، وtpl.<البرنامج>.delib للمداولة.
 */
import {
  STRENGTH_SPECIALS_DECISION_CODE,
  type ConditionGroupV2,
  type ConditionV2,
  type ControlV2,
  type DeliberationGuidanceV2,
} from "../../rules/conditionsV2";
import { DEFAULT_VOTE_POLICY } from "../../workflow/votePolicy";
import { V2_TEMPLATE_WORKFLOW_DEFAULTS } from "../../workflow/workflowConfig";
import type { BenefitRecipientType } from "../../workflow/benefitRules";

export const CONDITION_PROGRAM_PRODUCTS = ["debts", "renovation", "health", "emergency"] as const;
export type ConditionProgramProduct = (typeof CONDITION_PROGRAM_PRODUCTS)[number];

/** بند في القالب بنصه ومفتاح مصدره. key = اسم البند، وnumber = ترتيبه في قائمته (null للمداولة). */
export type ConditionProgramSourceRow = {
  key: string;
  number: number | null;
  textAr: string;
  sourceKey: string;
};
const rowsOf = (
  prefix: string,
  texts: Readonly<Record<string, string>>
): ConditionProgramSourceRow[] =>
  Object.entries(texts).map(([key, textAr], index) => ({
    key,
    number: index + 1,
    textAr,
    sourceKey: `${prefix}.${key}`,
  }));
const deliberationOf = (
  product: ConditionProgramProduct,
  textAr: string
): ConditionProgramSourceRow => ({
  key: "deliberation",
  number: null,
  textAr,
  sourceKey: `tpl.${product}.delib`,
});

// ── الشروط المشتركة بين البرامج الأربعة ─────────────────────────────────────────────────────────

export const CONDITION_PROGRAM_COMMON_CONDITIONS: readonly ConditionProgramSourceRow[] = rowsOf(
  "tpl.common.cond",
  {
    means: "لا تستطيع الأسرة تغطية الحاجة من دخلها ومدخراتها.",
    social_security: "الأسرة تتلقى معاشًا من الضمان الاجتماعي.",
  }
);

// ── شروط كل برنامج وضوابطه وتوجيهات مداولته ────────────────────────────────────────────────────

export type ConditionProgramSources = {
  specials: readonly ConditionProgramSourceRow[];
  controls: readonly ConditionProgramSourceRow[];
  deliberation: ConditionProgramSourceRow;
};

export const CONDITION_PROGRAM_SOURCES: Readonly<
  Record<ConditionProgramProduct, ConditionProgramSources>
> = {
  debts: {
    specials: rowsOf("tpl.debts.cond", {
      documented: "الدين مثبت بعقد أو حكم قضائي أو كشف حساب.",
      standing: "مضت سنة على الأقل على الدين، ولم تُتفق له جدولة مع الدائن.",
      essential: "صُرف مبلغ الدين في سكن أو تعليم أو علاج.",
      no_new_debt: "لم تقترض الأسرة مبلغًا جديدًا في الأشهر الستة الماضية.",
    }),
    controls: rowsOf("tpl.debts.ctl", {
      lost_income: "بدأ التأخر في السداد بعد فقدان مصدر دخل.",
      luxury: "صُرف معظم المبلغ في كماليات.",
      creditor_discount: "يقبل الدائن خصم جزء من المبلغ عند السداد دفعة واحدة.",
      sellable_assets: "تملك الأسرة ما يمكن بيعه لسداد الدين.",
      guarantor: "للدين كفيل قادر على السداد.",
    }),
    deliberation: deliberationOf(
      "debts",
      "يُطلب من الدائن خصم قبل اعتماد المبلغ. ويُحوَّل المبلغ إلى حساب الدائن متى توفرت بياناته. ويمكن تحويل الأسرة إلى جهة تقدم إرشادًا ماليًا."
    ),
  },
  renovation: {
    specials: rowsOf("tpl.renovation.cond", {
      visited: "زار الباحث المسكن ووثّق حالته بالصور.",
      owned_home: "«لأعمال الترميم» المسكن ملك للأسرة وتسكنه طوال السنة.",
      no_substitute: "«للأثاث والأجهزة» ليس لدى الأسرة بديل يعمل.",
      safety: "بقاء الوضع كما هو يضر بسلامة الأسرة أو صحتها.",
      two_quotes: "أُرفق عرضا سعر من منفذين مختلفين.",
    }),
    controls: rowsOf("tpl.renovation.ctl", {
      vulnerable_member: "يسكن المنزل طفل أو كبير سن أو شخص من ذوي الإعاقة.",
      cosmetic: "العمل المطلوب تحسين للشكل فقط.",
      repeated: "دُعم إصلاح الجزء نفسه من قبل.",
    }),
    deliberation: deliberationOf(
      "renovation",
      "يُفضَّل البدء بالأعمال التي تمس السلامة. ويُدفع للمنفذ على مراحل متى أمكن ذلك."
    ),
  },
  health: {
    specials: rowsOf("tpl.health.cond", {
      medical_report: "يوصي تقرير طبي حديث بالعلاج المطلوب.",
      not_insured: "لا يغطي تأمين المريض هذا العلاج.",
      late_appointment: "أقرب موعد في المستشفيات الحكومية بعد التاريخ الذي حدده الطبيب.",
      waiting: "ينتظر المريض العلاج منذ المدة التي تحددها الجهة.",
    }),
    controls: rowsOf("tpl.health.ctl", {
      equivalent_treatment: "يوجد علاج مكافئ بتكلفة أقل.",
      recurring: "العلاج متكرر ويحتاج إلى أكثر من دفعة.",
      companion: "يحتاج المريض إلى مرافق أو نقل أثناء العلاج.",
      elective: "العلاج اختياري ويمكن تأجيله دون ضرر.",
    }),
    deliberation: deliberationOf(
      "health",
      "يمكن طلب تسعيرة من مركز طبي ثانٍ. ويُدفع للمركز الطبي متى قبل ذلك. ويُتابَع المريض بعد العلاج."
    ),
  },
  emergency: {
    specials: rowsOf("tpl.emergency.cond", {
      official_record: "وثّقت الحادث جهة رسمية كالدفاع المدني أو الشرطة.",
      insured: "«إذا كان الضرر مما يؤمَّن عليه» كان لدى الأسرة تأمين يغطيه.",
      basic_loss: "فقدت الأسرة مأواها أو طعامها أو مصدر دخلها.",
    }),
    controls: rowsOf("tpl.emergency.ctl", {
      insurance_payout: "«إذا كان الضرر مما يؤمَّن عليه» ستعوض شركة التأمين جزءًا منه.",
      other_aid: "حصلت الأسرة على مساعدة أخرى للحادث نفسه.",
      deliberate: "وقع الضرر بفعل متعمد من أحد أفراد الأسرة.",
    }),
    deliberation: deliberationOf(
      "emergency",
      "يُفضَّل تأمين مأوى مؤقت قبل صرف المبلغ. ويُسلَّم المبلغ للمستفيد مباشرة متى أمكن."
    ),
  },
};

// ── حراسة قرار قوة الشروط ────────────────────────────────────────────────────────────────────

/**
 * مفاتيح مصدر البنود التي يعلّق قرار القوة (STRENGTH_SPECIALS_DECISION_CODE) قوتها: شروط البرامج الأربعة وشرط قدرة الأسرة المشترك، لا شرط
 * الاطلاع «غير ملزم». ومفاتيح كل الضوابط (اتجاهها وقوتها تحددهما الجهة).
 */
export const CONDITION_PROGRAM_STRENGTH_DECISION_CONDITION_KEYS: ReadonlySet<string> = new Set([
  ...CONDITION_PROGRAM_PRODUCTS.flatMap(product =>
    CONDITION_PROGRAM_SOURCES[product].specials.map(item => item.sourceKey)
  ),
  "tpl.common.cond.means",
]);
export const CONDITION_PROGRAM_STRENGTH_DECISION_CONTROL_KEYS: ReadonlySet<string> = new Set(
  CONDITION_PROGRAM_PRODUCTS.flatMap(product =>
    CONDITION_PROGRAM_SOURCES[product].controls.map(item => item.sourceKey)
  )
);

/**
 * الحقول التي تقرر ما يعلّقه قرار القوة في بند القوالب (المدقق في الخادم والمنشئ في الواجهة، مصدر واحد): قوة غير «غير محدد»، أو منع
 * عند «لا» للشرط، أو اتجاه غير «غير محدد» للضابط. قائمة فارغة لبند خارج القوالب أو بند لا يعلّقه القرار.
 */
export function conditionProgramStrengthDecisionFields(
  kind: "condition" | "control",
  item: { sourceKey?: unknown; strength?: unknown; whenFalse?: unknown; direction?: unknown }
): Array<"strength" | "whenFalse" | "direction"> {
  const keys =
    kind === "condition"
      ? CONDITION_PROGRAM_STRENGTH_DECISION_CONDITION_KEYS
      : CONDITION_PROGRAM_STRENGTH_DECISION_CONTROL_KEYS;
  if (typeof item.sourceKey !== "string" || !keys.has(item.sourceKey.trim())) return [];
  const fields: Array<"strength" | "whenFalse" | "direction"> = [];
  if (item.strength !== "unspecified") fields.push("strength");
  if (kind === "condition" && item.whenFalse === "block") fields.push("whenFalse");
  if (kind === "control" && item.direction !== "unspecified") fields.push("direction");
  return fields;
}

// ── القوالب ──────────────────────────────────────────────────────────────────────────────────

/** شكل RuleSchemaV2 (server/rules/v2/evaluate.ts) لنمط الشروط: بلا عوامل ولا نقاط ولا جداول (المبلغ والسقف في conditionProgramBenefitRules). */
export type ConditionProgramRuleSchema = {
  schemaVersion: 2;
  boundaryConvention: "lower_inclusive_upper_exclusive";
  assessmentPattern: "conditions_controls_committee";
  factors: [];
  conditions: ConditionV2[];
  controls: ControlV2[];
  groups: ConditionGroupV2[];
  guidance: DeliberationGuidanceV2[];
  tables: [];
  pendingDecisions: Array<{ code: string; affects: string[] }>;
  publicDecisionNote: string;
};

const textOf = (rows: readonly ConditionProgramSourceRow[], key: string) => {
  const row = rows.find(item => item.key === key);
  if (!row) throw new Error(`لا بند باسم «${key}» في هذا البرنامج.`);
  return row;
};
const judged = (judgmentKey: string, guidanceSourceKey: string, requiresEvidence = false) => ({
  kind: "human_judgment" as const,
  judgmentKey,
  requiresEvidence,
  guidanceSourceKey,
});
/** شرط زمني إلى تاريخ تقديم الطلب (application_reference_date)، والتقويم ما زال غير محسوم. */
const sinceReferenceDate = (fromFact: string, minYears?: number) => ({
  kind: "date_compare" as const,
  fromFact,
  toFact: "reference_date",
  ...(minYears !== undefined ? { minYears } : {}),
  calendar: "undecided" as const,
  ageBasis: "completed_years" as const,
  referenceBasis: "application_reference_date" as const,
});
const itemTypes = (...types: string[]) => ({ op: "item_type" as const, itemTypes: types });

type SpecialOptions = {
  /** جزء من شرط له أكثر من جزء (مثل standing.age): يُضاف إلى المعرّف، وlabelSuffix يصفه في الاسم. */
  part?: string;
  labelSuffix?: string;
  requiresEvidence?: boolean;
  extra?: Partial<ConditionV2>;
};
/** شرط من شروط البرنامج: قوته غير محددة (unspecified)، فلا يمنع؛ «لا» تُحال، والمجهول يُطلب دليله. */
function special(
  product: ConditionProgramProduct,
  key: string,
  options: SpecialOptions = {}
): ConditionV2 {
  const source = textOf(CONDITION_PROGRAM_SOURCES[product].specials, key);
  const id = `${product}.condition.${key}${options.part ? `.${options.part}` : ""}`;
  return {
    id,
    label: `${source.textAr}${options.labelSuffix ?? ""}`,
    sourceKey: source.sourceKey,
    subject: "application",
    strength: "unspecified",
    whenFalse: "refer",
    whenUnknown: "request_evidence",
    evaluation: judged(id, source.sourceKey, options.requiresEvidence),
    ...options.extra,
  };
}

/** الشرطان المشتركان: قدرة الأسرة حكم بشري، والضمان الاجتماعي للاطلاع (لا يمنع ولا يوقف الطلب على دليل). */
function commonConditions(product: ConditionProgramProduct): ConditionV2[] {
  const means = textOf(CONDITION_PROGRAM_COMMON_CONDITIONS, "means");
  const socialSecurity = textOf(CONDITION_PROGRAM_COMMON_CONDITIONS, "social_security");
  const meansId = `${product}.condition.means`;
  return [
    {
      id: meansId,
      label: means.textAr,
      sourceKey: means.sourceKey,
      subject: "household",
      strength: "unspecified",
      whenFalse: "refer",
      whenUnknown: "request_evidence",
      evaluation: judged(meansId, means.sourceKey),
    },
    {
      id: `${product}.condition.social_security`,
      label: socialSecurity.textAr,
      sourceKey: socialSecurity.sourceKey,
      subject: "application",
      strength: "non_binding",
      whenFalse: "inform",
      whenUnknown: "refer",
      evaluation: { kind: "fact_boolean", factKey: "socialSecurityBeneficiary" },
    },
  ];
}

/** الضوابط: حكم بشري باتجاه وقوة unspecified حتى يُعتمدا (STRENGTH_SPECIALS_DECISION_CODE). */
function controlsOf(
  product: ConditionProgramProduct,
  appliesWhen: Readonly<Record<string, ControlV2["appliesWhen"]>> = {}
): ControlV2[] {
  return CONDITION_PROGRAM_SOURCES[product].controls.map(source => {
    const id = `${product}.control.${source.key}`;
    return {
      id,
      label: source.textAr,
      sourceKey: source.sourceKey,
      subject: "application",
      ...(appliesWhen[source.key] ? { appliesWhen: appliesWhen[source.key] } : {}),
      direction: "unspecified",
      strength: "unspecified",
      evaluation: judged(id, source.sourceKey),
    };
  });
}

/**
 * القرار المفتوح لكل شرط زمني إلى reference_date: التقويم. affects لا يطابق "conditions.{id}" فلا يعلّق الشرط كله. والتاريخ
 * المرجعي محسوم في القيم المبدئية، ويُطبَّق صريحًا في sinceReferenceDate.
 */
const dateDecisions = (conditionId: string) => [
  { code: "age-calendar", affects: [`conditions.${conditionId}.calendar`] },
];
const STRENGTH_DECISION = {
  code: STRENGTH_SPECIALS_DECISION_CODE,
  affects: ["conditions.strength", "controls.direction"],
};
const PUBLIC_NOTE =
  "لا يعتمد هذا البرنامج على النقاط. تدرس اللجنة الشروط والضوابط وتكتب سبب قرارها، ثم تقترح مبلغًا لا يتجاوز السقف ويعتمده صاحب الصلاحية.";

function template(
  conditions: ConditionV2[],
  controls: ControlV2[],
  guidance: DeliberationGuidanceV2[],
  pendingDecisions: ConditionProgramRuleSchema["pendingDecisions"],
  groups: ConditionGroupV2[] = []
): ConditionProgramRuleSchema {
  return {
    schemaVersion: 2,
    boundaryConvention: "lower_inclusive_upper_exclusive",
    assessmentPattern: "conditions_controls_committee",
    factors: [],
    conditions,
    controls,
    groups,
    guidance,
    tables: [],
    pendingDecisions,
    publicDecisionNote: PUBLIC_NOTE,
  };
}

const guidance = (
  product: ConditionProgramProduct,
  id: string,
  label: string,
  strength: DeliberationGuidanceV2["strength"],
  taskType: DeliberationGuidanceV2["taskType"]
): DeliberationGuidanceV2 => ({
  id: `${product}.guidance.${id}`,
  label,
  sourceKey: CONDITION_PROGRAM_SOURCES[product].deliberation.sourceKey,
  strength,
  taskType,
});

function debtsTemplate(): ConditionProgramRuleSchema {
  const p = "debts" as const;
  return template(
    [
      special(p, "documented", { requiresEvidence: true }),
      // شرط من جزأين: المدة تُحسب من التاريخ، وعدم الجدولة يحكم به الباحث من خطاب الدائن.
      special(p, "standing", {
        part: "age",
        labelSuffix: " (المدة)",
        extra: {
          evaluation: sinceReferenceDate("debtStartDate", 1),
          partial: {
            factKey: "debtStartDate",
            meaning:
              "تاريخ الدين يثبت المدة وحدها، ولا يثبت أن الدين بلا جدولة. ولعدم الجدولة شرط مستقل يحكم به الباحث.",
          },
        },
      }),
      special(p, "standing", {
        part: "unscheduled",
        labelSuffix: " (عدم الجدولة، بخطاب من الدائن)",
        requiresEvidence: true,
      }),
      special(p, "essential"),
      special(p, "no_new_debt"),
      ...commonConditions(p),
    ],
    controlsOf(p),
    [
      guidance(
        p,
        "discount",
        "يُفضَّل طلب خصم من الدائن قبل اعتماد المبلغ",
        "preferred",
        "negotiation"
      ),
      guidance(
        p,
        "pay_creditor",
        "يُحوَّل المبلغ إلى حساب الدائن متى توفرت بياناته",
        "if_possible",
        null
      ),
      guidance(
        p,
        "budget_advice",
        "يمكن تحويل الأسرة إلى جهة تقدم إرشادًا ماليًا",
        "permissive",
        "follow_up"
      ),
    ],
    [...dateDecisions("debts.condition.standing.age"), STRENGTH_DECISION]
  );
}

function renovationTemplate(): ConditionProgramRuleSchema {
  const p = "renovation" as const;
  // شرطا البنود يحالان إلى الباحث عند غياب المعلومة، ولا يُطلب لهما دليل من المتقدم.
  const perItem = { subject: "item" as const, whenUnknown: "refer" as const };
  return template(
    [
      special(p, "visited", { requiresEvidence: true }),
      special(p, "owned_home", {
        extra: {
          ...perItem,
          appliesWhen: itemTypes("renovation"),
          evaluation: { kind: "fact_boolean", factKey: "ownedPrimaryHome" },
        },
      }),
      // أنواع البنود من القائمة الرسمية ITEM_TYPES (shared/workflow/household.ts): «appliance» بالمفرد كما في عمود itemType.
      special(p, "no_substitute", {
        extra: { ...perItem, appliesWhen: itemTypes("furniture", "appliance") },
      }),
      special(p, "safety"),
      special(p, "two_quotes"),
      ...commonConditions(p),
    ],
    controlsOf(p),
    [
      guidance(p, "safety_first", "يُفضَّل البدء بالأعمال التي تمس السلامة", "preferred", null),
      guidance(p, "staged_payment", "يُدفع للمنفذ على مراحل متى أمكن ذلك", "if_possible", null),
    ],
    [STRENGTH_DECISION]
  );
}

function healthTemplate(): ConditionProgramRuleSchema {
  const p = "health" as const;
  const patient = { subject: "person" as const };
  return template(
    [
      special(p, "medical_report", { requiresEvidence: true, extra: patient }),
      special(p, "not_insured", { requiresEvidence: true, extra: patient }),
      special(p, "late_appointment", { requiresEvidence: true, extra: patient }),
      special(p, "waiting", {
        extra: { ...patient, evaluation: sinceReferenceDate("healthConditionStartDate") },
      }),
      ...commonConditions(p),
    ],
    controlsOf(p),
    [
      guidance(p, "second_quote", "يمكن طلب تسعيرة من مركز طبي ثانٍ", "permissive", "lower_quote"),
      guidance(p, "pay_provider", "يُدفع للمركز الطبي متى قبل ذلك", "if_possible", null),
      guidance(p, "after_care", "يُفضَّل أن يتابع الباحث المريض بعد العلاج", "preferred", "follow_up"),
    ],
    [
      ...dateDecisions("health.condition.waiting"),
      { code: "health-wait-duration", affects: ["conditions.health.condition.waiting"] },
      { code: "health-alternatives", affects: ["groups.health.alternatives"] },
      STRENGTH_DECISION,
    ],
    [
      {
        id: "health.alternatives",
        label: "تعذّر العلاج دون دعم: يكفي أحد السببين",
        mode: "any",
        members: ["health.condition.not_insured", "health.condition.late_appointment"],
        emptyPolicy: "requires_study",
      },
    ]
  );
}

function emergencyTemplate(): ConditionProgramRuleSchema {
  const p = "emergency" as const;
  const insurable = { op: "equals" as const, factKey: "incidentInsurable", value: true };
  return template(
    [
      special(p, "official_record", { requiresEvidence: true }),
      special(p, "insured", {
        extra: {
          appliesWhen: insurable,
          evaluation: { kind: "fact_boolean", factKey: "insuranceValidAtIncident" },
        },
      }),
      special(p, "basic_loss"),
      ...commonConditions(p),
    ],
    controlsOf(p, { insurance_payout: insurable }),
    [
      guidance(p, "shelter_first", "يُفضَّل تأمين مأوى مؤقت قبل صرف المبلغ", "preferred", "follow_up"),
      guidance(p, "pay_beneficiary", "يُسلَّم المبلغ للمستفيد مباشرة متى أمكن", "if_possible", null),
    ],
    [STRENGTH_DECISION]
  );
}

/** قوالب v2 للبرامج الأربعة. لا تُنشر تلقائيًا؛ تُبنى منها برامج بـ workflowSchema قالبها. */
export const conditionProgramTemplates: Readonly<
  Record<ConditionProgramProduct, ConditionProgramRuleSchema>
> = {
  debts: debtsTemplate(),
  renovation: renovationTemplate(),
  health: healthTemplate(),
  emergency: emergencyTemplate(),
};

/**
 * workflowSchema القوالب: يبدأ من V2_TEMPLATE_WORKFLOW_DEFAULTS (90 يومًا والهوية يوم القرار) بلا مدة استحقاق ولا مهلة مسبقة، وبلا بوابة
 * عرض بالنقاط (لا نقاط)، وسياسة التصويت الافتراضية كاملة بلا scoreMapping (لا عامل تصويت).
 */
function conditionProgramWorkflow(): Record<string, unknown> {
  return {
    evidence: { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence },
    entitlement: { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.entitlement },
    presentationGate: { mode: "none" },
    voting: { ...DEFAULT_VOTE_POLICY },
  };
}
export const conditionProgramTemplateWorkflows: Readonly<
  Record<ConditionProgramProduct, Record<string, unknown>>
> = {
  debts: conditionProgramWorkflow(),
  renovation: conditionProgramWorkflow(),
  health: conditionProgramWorkflow(),
  emergency: conditionProgramWorkflow(),
};

/**
 * قاعدة المبلغ في البرامج الأربعة: تقترح اللجنة مبلغًا لا يتجاوز السقف، ويُصرف مرة واحدة بعد التحقق من المستلم. السقف والمستلم
 * قيمتان مبدئيتان تغيّرهما الجهة في محرر البرنامج.
 */
export type ConditionProgramBenefitRuleTemplate = {
  benefitType: "committee_amount_within_cap";
  capAmount: number;
  period: "one_time";
  recipientType: BenefitRecipientType;
  recipientVerificationRequired: true;
};
const benefitRule = (
  capAmount: number,
  recipientType: BenefitRecipientType
): ConditionProgramBenefitRuleTemplate => ({
  benefitType: "committee_amount_within_cap",
  capAmount,
  period: "one_time",
  recipientType,
  recipientVerificationRequired: true,
});
export const conditionProgramBenefitRules: Readonly<
  Record<ConditionProgramProduct, ConditionProgramBenefitRuleTemplate>
> = {
  debts: benefitRule(35000, "creditor"),
  renovation: benefitRule(15000, "service_provider"),
  health: benefitRule(25000, "service_provider"),
  emergency: benefitRule(10000, "applicant"),
};
