/**
 * بيانات قوالب v2 لصورة الإنتاج. وحدة نقية مشتركة بين scripts/seed-local.ts والأداة scripts/ops/templates.ts
 * (dist/workflow-templates.js)، فيُنشئ الطرفان بها نسخًا حقيقية عبر criteria.createDraft من صورة بلا tsx.
 *
 * - scoringProgramFieldSchema وconditionProgramFieldSchema: نماذج الحقول (تعميم لنموذج حقول النفقة في seed-local).
 * - scoringProgramBandSourceKeys: مفاتيح المصدر لكل شريحة في policyTemplatesV2[product] مكتوبة هنا صراحة (bands.ts لا يتغير). والشرائح المصنوعة
 *   الثلاث بلا مفتاح، فهي في SCORING_PROGRAM_SYNTHETIC_BANDS برمز القرار الذي يحمله أثرها decision_required.
 * - scoringProgramSources وconditionProgramSources: صف مصدر لكل مفتاح، بنصه من بيانات البرامج (scoringPrograms.ts وconditionPrograms.ts).
 * - benefitRules: النفقة table_lookup شهرية، والإيجار قيمة العقد كاملة أو نصفها للمؤجر بلا سقف، وبرامج الشروط الأربعة من conditionProgramBenefitRules. والاعتماد
 *   المزدوج true افتراض المحرر (benefitRuleFields في server/routers/benefits.ts)، لا قيمة سياسة.
 * لا رقم يُكتب مرتين: الأرقام تُقرأ من scoringPrograms.ts ومن القوالب نفسها.
 *
 * مفاتيح المصدر معرّفات محايدة ثابتة: tpl.income.<رقم> وtpl.age.<رقم> وtpl.dependents.<عدد> وtpl.dependents.more وtpl.vote وtpl.housing
 * وtpl.health.status وtpl.nafaqa.amount وtpl.rent.saving وtpl.rent.classification، ولقوالب البرامج الأربعة المفاتيح المعرّفة في conditionPrograms.ts.
 */
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "../../server/rulesEngine";
import type { BandV2 } from "../../server/rules/v2/evaluate";
import {
  AGE_POINTS,
  DEPENDENT_POINTS,
  HEALTH_POINTS_NAFAQA,
  HOUSING_POINTS_NAFAQA,
  INCOME_POINTS,
  MAX_DEPENDENTS_ROW,
  RENT_CLASSIFICATION_EXCEPTIONS,
  RENT_INCOME_BANDS,
  SCORING_PROGRAM_CELL_COUNT,
} from "../../shared/fixtures/programs/scoringPrograms";
import {
  CONDITION_PROGRAM_COMMON_CONDITIONS,
  CONDITION_PROGRAM_PRODUCTS,
  CONDITION_PROGRAM_SOURCES,
  conditionProgramBenefitRules,
  conditionProgramTemplateWorkflows,
  conditionProgramTemplates,
  type ConditionProgramProduct,
  type ConditionProgramSourceRow,
} from "../../shared/fixtures/programs/conditionPrograms";
import { OTHER_OPTION_ID } from "../../shared/rules/dictionaryV2";

export type ScoringProgramTemplateProduct = "nafaqa" | "rent";
export type TemplateProduct = ScoringProgramTemplateProduct | ConditionProgramProduct;
export const TEMPLATE_PRODUCTS: readonly TemplateProduct[] = [
  "nafaqa",
  "rent",
  ...CONDITION_PROGRAM_PRODUCTS,
];

export type TemplateSource = {
  sourceKey: string;
  title: string;
  sectionLabel: string;
  clauseReference: string;
  originalText: string;
  institutionalInterpretation: string;
  executionMode: "automatic" | "after_verification" | "human_judgment";
};

const IDENTITY_DOCUMENT = { id: "identity", label: "صورة الهوية الوطنية" };

// ── نماذج الحقول ─────────────────────────────────────────────────────────────────────────────

/**
 * حقول نسخة من عوامل القالب نفسه (لا عامل التصويت: مرحلة اللجنة لا يدخلها أحد). حقول الاختيار تعلن خياراتها من شرائح القالب (القيمة
 * غير المعلنة تُرفض)، و«ملكية السكن» يضيف «أخرى (حدد)» (يُحال بنصه ولا يُرفض). ruleSchema نفسه لا يتغير.
 */
export function scoringProgramFieldSchema(product: ScoringProgramTemplateProduct) {
  return {
    fields: policyTemplatesV2[product].factors
      .filter(factor => factor.stage !== "committee")
      .map(factor => ({
        id: factor.fieldId,
        dictionaryKey: factor.fieldId,
        label: factor.label,
        kind: factor.kind,
        stage: factor.stage,
        required: factor.required,
        ...(factor.kind === "select"
          ? {
              options: [
                ...factor.bands.map(item => ({
                  id: String((item as { equals?: unknown }).equals ?? item.id),
                  labelAr: item.label,
                })),
                ...(factor.fieldId === "housingOwnership"
                  ? [{ id: OTHER_OPTION_ID, labelAr: "أخرى (حدد)", isOther: true }]
                  : []),
              ],
            }
          : {}),
      })),
    requiredDocuments: [{ ...IDENTITY_DOCUMENT }],
  };
}

/**
 * قوالب شروط وضوابط بحكم مسبب بلا حقول إدخال، والمستند الإلزامي الهوية. البرامج الفعلية تُبنى بحقولها من نماذجها
 * وهذا النموذج احتياط لتشغيلات الفحص الشامل التي لا تجد أداة حقول البرامج.
 */
export function conditionProgramFieldSchema(_product: ConditionProgramProduct) {
  return { fields: [] as never[], requiredDocuments: [{ ...IDENTITY_DOCUMENT }] };
}

// ── مراجع شرائح ──────────────────────────────────────────────────────────────────────────

/** الشرائح المصنوعة: بلا سطر في المصدر، فمرجعها رمز القرار الذي يحمله أثرها decision_required (server/rules/v2/bands.ts). */
export const SCORING_PROGRAM_SYNTHETIC_BANDS = {
  "dep-0": "band-zero-dependents",
  "age-0": "band-minimum-age",
  "income-ceiling-fraction": "band-income-ceiling",
} as const;

/** مفاتيح المصدر الثابتة لصفوف السكن والصحة والتصويت وما زاد على آخر صف في عدد المعالين. */
const HOUSING_REF = "tpl.housing";
const HEALTH_REF = "tpl.health.status";
const VOTE_REF = "tpl.vote";
const DEPENDENTS_MORE_REF = "tpl.dependents.more";
/** مفتاح العدد n في جدول نقاط المعالين. */
const dependentCountRef = (count: number) => `tpl.dependents.${count}`;

const isFabricated = (bandId: string) =>
  Object.prototype.hasOwnProperty.call(SCORING_PROGRAM_SYNTHETIC_BANDS, bandId);

function dependentBandRefs(band: BandV2): string[] {
  if (band.min === undefined) throw new Error(`شريحة المعالين «${band.id}» بلا حد أدنى.`);
  if (band.max === undefined) return [DEPENDENTS_MORE_REF];
  const refs: string[] = [];
  for (
    let count = Math.max(1, band.min);
    count < band.max && count <= MAX_DEPENDENTS_ROW;
    count += 1
  )
    refs.push(dependentCountRef(count));
  return refs;
}

/** { [factorId]: { [bandId]: مفاتيح المصدر } } لكل شريحة في policyTemplatesV2[product] عدا المصنوعة. شريحة بلا مرجع معروف خطأ صريح. */
export function scoringProgramBandSourceKeys(
  product: ScoringProgramTemplateProduct
): Record<string, Record<string, string[]>> {
  const incomeById = new Map(
    INCOME_POINTS.map((_row, index) => [`income-${index + 1}`, `tpl.income.${index + 1}`])
  );
  const ageById = new Map(
    AGE_POINTS.map((_row, index) => [`age-${index + 1}`, `tpl.age.${index + 1}`])
  );
  const out: Record<string, Record<string, string[]>> = {};
  for (const factor of policyTemplatesV2[product].factors) {
    const byBand: Record<string, string[]> = {};
    for (const band of factor.bands) {
      if (isFabricated(band.id)) continue;
      let refs: string[] | undefined;
      if (factor.id === "income")
        refs = incomeById.has(band.id) ? [incomeById.get(band.id)!] : undefined;
      else if (factor.id === "age")
        refs = ageById.has(band.id) ? [ageById.get(band.id)!] : undefined;
      else if (factor.id === "dependents") refs = dependentBandRefs(band);
      else if (factor.id === "housing") refs = [HOUSING_REF];
      else if (factor.id === "health") refs = [HEALTH_REF];
      else if (factor.id === "committeeVote") refs = [VOTE_REF];
      if (!refs?.length)
        throw new Error(
          `شريحة «${factor.id}/${band.id}» في قالب ${product} بلا مفتاح مصدر ولا رمز شريحة مصنوعة.`
        );
      byBand[band.id] = refs;
    }
    out[factor.id] = byBand;
  }
  return out;
}

// ── مصادر ────────────────────────────────────────────────────────────────────────────────

/**
 * التفسير الثابت لمصادر النفقة والإيجار: لا تفسير مخترع. والنص بلغة العمل: الموظف لا يرى سجل القرارات، فلا رمز في العنوان ولا في التفسير؛
 * المفتاح tpl.* باقٍ في sourceKey وحده، ولا يراه إلا المدقق في سلسلة التتبع.
 */
export const SCORING_PROGRAM_INTERPRETATION_AR =
  "تُحسب هذه النقاط آليًا كما وردت في المعيار المعتمد، بلا تفسير إضافي من المؤسسة.";

/** أسماء أقسام النفقة والإيجار بلغة العمل. */
const SCORING_SECTIONS = {
  income: "نقاط الدخل الشهري",
  dependents: "نقاط عدد المعالين",
  age: "نقاط عمر المتقدم",
  vote: "نقاط تصويت اللجنة",
  housing: "نقاط نوع السكن",
  health: "نقاط الحالة الصحية",
  nafaqaAmount: "جدول مبلغ النفقة الشهري",
  rent: "جدول دعم الإيجار",
} as const;
const PRODUCT_AR: Readonly<Record<ScoringProgramTemplateProduct, string>> = {
  nafaqa: "النفقة",
  rent: "الإيجار",
};
/** أسماء صفوف السكن والصحة (النقاط من scoringPrograms.ts). */
const HOUSING_ROWS_AR = {
  rent: "مسكن مستأجر",
  installment: "مسكن مشترى بالتقسيط",
  owned: "مسكن ملك",
} as const;
const HEALTH_ROWS_AR = { disability: "إعاقة", chronic: "مرض مزمن", healthy: "سليم" } as const;
/** شريحة دخل الإيجار بمداها لا برمز عمودها (r1..r5). */
const rentBandAr = (code: string) => {
  const band = RENT_INCOME_BANDS.find(item => item.code === code);
  if (!band) throw new Error(`شريحة دخل الإيجار ${code} غير معرّفة.`);
  return `دخل ${band.labelAr}`;
};
const COUNT_AR: Readonly<Record<number, string>> = { 2: "معالان", 3: "ثلاثة معالين" };
/** نص التصنيف، والأعمدة بمدى الدخل بدل رموزها (من RENT_CLASSIFICATION_EXCEPTIONS نفسها). */
const RENT_CLASSIFICATION_TEXT_AR = `كل خلايا الجدول «إيجار كامل» عدا ما يأتي: ${RENT_CLASSIFICATION_EXCEPTIONS.map(item => `${COUNT_AR[item.count] ?? `${item.count} معالين`} مع ${rentBandAr(item.band)} = ${item.classification === "half" ? "نصف الإيجار" : "لا يستحق"}`).join("؛ ")}.`;

const scorePoints = (band: BandV2) =>
  band.effects.find(effect => effect.type === "score") as { points: number } | undefined;
/** ترتيب المفاتيح ترتيبًا طبيعيًا (tpl.dependents.2 قبل tpl.dependents.10). */
const byKey = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

type ScoringProgramText = { sectionLabel: string; clauseReference: string; originalText: string };
/** نص كل مرجع واسم قسمه وبنده بلغة العمل لمنتج. */
function scoringProgramSourceTexts(
  product: ScoringProgramTemplateProduct
): Map<string, ScoringProgramText> {
  const texts = new Map<string, ScoringProgramText>();
  const productAr = PRODUCT_AR[product];
  // تمييز العدد: من 3 إلى 10 «نقاط»، وما عداها «نقطة».
  const points = (value: number) => `${value} ${value >= 3 && value <= 10 ? "نقاط" : "نقطة"}`;
  INCOME_POINTS.forEach((row, index) =>
    texts.set(`tpl.income.${index + 1}`, {
      sectionLabel: SCORING_SECTIONS.income,
      clauseReference: `الدخل ${row.labelAr}`,
      originalText: `الدخل الشهري ${row.labelAr} — ${productAr}: ${points(row[product])}${row.studyFirst ? "، ويدرسه الباحث أولًا" : ""}`,
    })
  );
  const { byCount, moreThanMax } = DEPENDENT_POINTS[product];
  byCount.forEach((value, index) =>
    texts.set(dependentCountRef(index + 1), {
      sectionLabel: SCORING_SECTIONS.dependents,
      clauseReference: `عدد المعالين ${index + 1}`,
      originalText: `عدد المعالين ${index + 1} — ${productAr}: ${points(value)}`,
    })
  );
  texts.set(DEPENDENTS_MORE_REF, {
    sectionLabel: SCORING_SECTIONS.dependents,
    clauseReference: `عدد المعالين أكثر من ${MAX_DEPENDENTS_ROW}`,
    originalText: `عدد المعالين أكثر من ${MAX_DEPENDENTS_ROW} — ${productAr}: ${points(moreThanMax)}`,
  });
  AGE_POINTS.forEach((row, index) =>
    texts.set(`tpl.age.${index + 1}`, {
      sectionLabel: SCORING_SECTIONS.age,
      clauseReference: row.labelAr,
      originalText: `${row.labelAr}: ${points(row.points)}`,
    })
  );
  const vote = policyTemplatesV2[product].factors.find(factor => factor.id === "committeeVote");
  if (vote)
    texts.set(VOTE_REF, {
      sectionLabel: SCORING_SECTIONS.vote,
      clauseReference: "تصويت اللجنة",
      originalText: vote.bands
        .map(band => `${band.sourceText}: ${points(scorePoints(band)?.points ?? 0)}`)
        .join("؛ "),
    });
  if (product === "nafaqa") {
    texts.set(HOUSING_REF, {
      sectionLabel: SCORING_SECTIONS.housing,
      clauseReference: "نوع السكن",
      originalText: (Object.keys(HOUSING_ROWS_AR) as Array<keyof typeof HOUSING_ROWS_AR>)
        .map(key => `${HOUSING_ROWS_AR[key]}: ${points(HOUSING_POINTS_NAFAQA[key])}`)
        .join("؛ "),
    });
    texts.set(HEALTH_REF, {
      sectionLabel: SCORING_SECTIONS.health,
      clauseReference: "الحالة الصحية",
      originalText: (Object.keys(HEALTH_ROWS_AR) as Array<keyof typeof HEALTH_ROWS_AR>)
        .map(key => `${HEALTH_ROWS_AR[key]}: ${points(HEALTH_POINTS_NAFAQA[key])}`)
        .join("؛ "),
    });
  }
  for (const table of policyTemplatesV2[product].tables ?? []) {
    if (table.kind === "amount")
      texts.set(table.sourceRef, {
        sectionLabel: SCORING_SECTIONS.nafaqaAmount,
        clauseReference: table.titleAr,
        originalText: `${table.titleAr} (${SCORING_PROGRAM_CELL_COUNT.nafaqa} قيمة). المبلغ الشهري = عدد المعالين × مبلغ الفرد في شريحة الدخل.`,
      });
    else if (table.kind === "saving")
      texts.set(table.sourceRef, {
        sectionLabel: SCORING_SECTIONS.rent,
        clauseReference: table.titleAr,
        originalText: `أعمدة الجدول شرائح الدخل الشهري: ${RENT_INCOME_BANDS.map(band => band.labelAr).join("؛ ")}. والقيم فيه الوفر الشهري للأسرة، وليست مبالغ الإعانة.`,
      });
    else if (table.kind === "classification")
      texts.set(table.sourceRef, {
        sectionLabel: SCORING_SECTIONS.rent,
        clauseReference: table.titleAr,
        originalText: RENT_CLASSIFICATION_TEXT_AR,
      });
  }
  return texts;
}

/** صف مصدر لكل مرجع في scoringProgramBandSourceKeys(product) ولكل LookupTableV2.sourceRef في القالب، مرتبة بترتيب المفاتيح. العنوان «القسم: البند». */
export function scoringProgramSources(product: ScoringProgramTemplateProduct): TemplateSource[] {
  const texts = scoringProgramSourceTexts(product);
  const keys = new Set<string>();
  for (const byBand of Object.values(scoringProgramBandSourceKeys(product)))
    for (const refs of Object.values(byBand)) refs.forEach(ref => keys.add(ref));
  for (const table of policyTemplatesV2[product].tables ?? []) keys.add(table.sourceRef);
  return Array.from(keys)
    .sort(byKey)
    .map(sourceKey => {
      const text = texts.get(sourceKey);
      if (!text)
        throw new Error(
          `مرجع ${sourceKey} في قالب ${product} بلا نص في بيانات البرامج (scoringPrograms.ts).`
        );
      return {
        sourceKey,
        title:
          text.clauseReference === text.sectionLabel
            ? text.sectionLabel
            : `${text.sectionLabel}: ${text.clauseReference}`,
        sectionLabel: text.sectionLabel,
        clauseReference: text.clauseReference,
        originalText: text.originalText,
        institutionalInterpretation: SCORING_PROGRAM_INTERPRETATION_AR,
        executionMode: "automatic" as const,
      };
    });
}

// ── مصادر ────────────────────────────────────────────────────────────────────────────────

/**
 * اسم البرنامج بلغة العمل عنوانًا لقسم مصادره. هو اسم البرنامج المعتمد نفسه: معنى واحد بكلمة واحدة. لا يُستورد من مكان آخر لأن ذلك
 * الملف يستورد هذا، ويحرس اختبار templates.test.ts تطابق الاسمين.
 */
export const CONDITION_PROGRAM_PROGRAM_AR: Readonly<Record<ConditionProgramProduct, string>> = {
  debts: "سداد الديون",
  renovation: "ترميم المنزل وتجهيزه",
  health: "المساعدة العلاجية",
  emergency: "إعانة طارئة",
};
/** التفسير الثابت لمصادر قوالب البرامج بلغة العمل: لا تفسير مؤسسي مخترع، ولا رمز بند السجل في نص يراه الموظف. */
export const CONDITION_PROGRAM_INTERPRETATION_AR =
  "لم تعتمد المؤسسة تفسيرًا خاصًا لهذا النص بعد، فيُطبَّق بنصه كما ورد. وما لا يغطيه النص يرفعه الباحث سؤالًا إلى مسؤول السياسة من بطاقة الشرط نفسها.";

type ConditionProgramText = {
  sectionLabel: string;
  clauseReference: string;
  title: string;
  originalText: string;
};
/** نص كل مرجع واسم قسمه وبنده: «الشرط الخاص 1» و«الشرط المشترك 6» و«الضابط 1» و«توجيهات مداولة اللجنة». */
function conditionProgramSourceTexts(
  product: ConditionProgramProduct
): Map<string, ConditionProgramText> {
  const meta = CONDITION_PROGRAM_SOURCES[product];
  const programAr = CONDITION_PROGRAM_PROGRAM_AR[product];
  const texts = new Map<string, ConditionProgramText>();
  const add = (rows: readonly ConditionProgramSourceRow[], groupAr: string, clauseAr: string) => {
    for (const row of rows) {
      const clauseReference = row.number === null ? clauseAr : `${clauseAr} ${row.number}`;
      texts.set(row.sourceKey, {
        sectionLabel: `${programAr} — ${groupAr}`,
        clauseReference,
        title: row.number === null ? clauseReference : `${clauseReference}: ${row.textAr}`,
        originalText: row.textAr,
      });
    }
  };
  add(meta.specials, "الشروط الخاصة", "الشرط الخاص");
  add(CONDITION_PROGRAM_COMMON_CONDITIONS, "الشروط المشتركة", "الشرط المشترك");
  add(meta.controls, "الضوابط", "الضابط");
  add([meta.deliberation], "مداولة اللجنة", "توجيهات مداولة اللجنة");
  return texts;
}

/**
 * مصادر نسخة: كل مفتاح مصدر يذكره القالب (sourceKey وguidanceSourceKey)، بنصه الأصلي من بيانات البرامج (conditionPrograms.ts) واسم بنده بلغة
 * العمل. لا تفسير مؤسسي مخترع: الحقل يقول إنه لم يُعتمد بعد، فيُقرأ النص كما ورد ويُصعَّد ما لا يغطيه.
 */
export function conditionProgramSources(product: ConditionProgramProduct): TemplateSource[] {
  const texts = conditionProgramSourceTexts(product);
  const template = conditionProgramTemplates[product];
  const judged = new Set<string>();
  const keys = new Set<string>();
  for (const item of [...template.conditions, ...template.controls]) {
    keys.add(item.sourceKey);
    if (item.evaluation.kind === "human_judgment") {
      judged.add(item.sourceKey);
      keys.add(item.evaluation.guidanceSourceKey);
      judged.add(item.evaluation.guidanceSourceKey);
    }
  }
  for (const item of template.guidance) keys.add(item.sourceKey);
  return Array.from(keys)
    .sort(byKey)
    .map(sourceKey => {
      const text = texts.get(sourceKey);
      if (!text)
        throw new Error(
          `مفتاح المصدر ${sourceKey} في القالب بلا نص في بيانات البرامج (conditionPrograms.ts).`
        );
      return {
        sourceKey,
        title: text.title,
        sectionLabel: text.sectionLabel,
        clauseReference: text.clauseReference,
        originalText: text.originalText,
        institutionalInterpretation: CONDITION_PROGRAM_INTERPRETATION_AR,
        executionMode: judged.has(sourceKey)
          ? ("human_judgment" as const)
          : ("after_verification" as const),
      };
    });
}

// ── قواعد المنفعة ────────────────────────────────────────────────────────────────────────────

export type TemplateBenefitRule =
  | {
      benefitType: "table_lookup";
      period: "monthly";
      recipientType: "applicant";
      dualApprovalRequired: true;
    }
  | {
      benefitType: "classification_conditional";
      sourceFieldKey: string;
      period: "annual";
      recipientType: "landlord";
      recipientVerificationRequired: true;
      dualApprovalRequired: true;
    }
  | {
      benefitType: "committee_amount_within_cap";
      capAmount: number;
      period: "one_time";
      recipientType: string;
      recipientVerificationRequired: true;
      dualApprovalRequired: true;
    };

function conditionProgramBenefitRule(product: ConditionProgramProduct): TemplateBenefitRule {
  const rule = conditionProgramBenefitRules[product];
  return {
    benefitType: rule.benefitType,
    capAmount: rule.capAmount,
    period: rule.period,
    recipientType: rule.recipientType,
    recipientVerificationRequired: rule.recipientVerificationRequired,
    dualApprovalRequired: true,
  };
}

/**
 * قاعدة المبلغ لكل برنامج. الإيجار (rent-amount-basis): قيمة العقد السنوي الموثق كاملة أو نصفها بتصنيف الميزان، وتُدفع للمؤجر بعد
 * التحقق منه، ولا سقف إضافي. وقيمة العقد في الحقل annualContractRent.
 */
export const benefitRules: Readonly<Record<TemplateProduct, TemplateBenefitRule | null>> = {
  nafaqa: {
    benefitType: "table_lookup",
    period: "monthly",
    recipientType: "applicant",
    dualApprovalRequired: true,
  },
  rent: {
    benefitType: "classification_conditional",
    sourceFieldKey: "annualContractRent",
    period: "annual",
    recipientType: "landlord",
    recipientVerificationRequired: true,
    dualApprovalRequired: true,
  },
  debts: conditionProgramBenefitRule("debts"),
  renovation: conditionProgramBenefitRule("renovation"),
  health: conditionProgramBenefitRule("health"),
  emergency: conditionProgramBenefitRule("emergency"),
};

// ── JSON الأداة ──────────────────────────────────────────────────────────────────────────────

const isScoringProgram = (product: TemplateProduct): product is ScoringProgramTemplateProduct =>
  product === "nafaqa" || product === "rent";

/** ما تطبعه dist/workflow-templates.js: سبعة مفاتيح، والحقول والمصادر وقواعد المنفعة بمفاتيح المنتجات الستة. */
export function templatesPayload() {
  const byProduct = <T>(build: (product: TemplateProduct) => T): Record<TemplateProduct, T> =>
    Object.fromEntries(TEMPLATE_PRODUCTS.map(product => [product, build(product)])) as Record<
      TemplateProduct,
      T
    >;
  return {
    policyTemplatesV2,
    policyTemplateWorkflowsV2,
    conditionProgramTemplates,
    conditionProgramTemplateWorkflows,
    fieldSchemas: byProduct(product =>
      isScoringProgram(product)
        ? scoringProgramFieldSchema(product)
        : conditionProgramFieldSchema(product)
    ),
    sources: byProduct(product =>
      isScoringProgram(product) ? scoringProgramSources(product) : conditionProgramSources(product)
    ),
    benefitRules: byProduct(product => benefitRules[product]),
  };
}
