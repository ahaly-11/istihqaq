/**
 * موزّع المحرك: التوقيع نفسه للمستدعين (applications.ts وcasework.ts وbenefits.ts وcriteria.ts وtraining.ts وpackageContent.ts)
 * والتوزيع بـ ruleSchema.schemaVersion: غيابه أو 1 = مسار v1 الحرفي (server/rules/v1/evaluate.ts، اصطلاح legacy_closed)، و2 = v2
 * (server/rules/v2/evaluate.ts، نصف المفتوح). أي قيمة أخرى خطأ صريح، فلا تُقرأ نسخة بمحرك لم تُكتب له.
 * الأنواع وقوالب v1 يعاد تصديرها من هنا، فتبقى الاستيرادات القائمة صالحة.
 */
import {
  evaluateV1,
  type EligibilityEvaluation,
  type EligibilityRuleSchema,
  type EvaluationStage,
} from "./rules/v1/evaluate";
import {
  evaluateV2,
  V2_BOUNDARY_CONVENTION,
  type EvaluationContext,
  type EvaluationOutputs,
  type FactorV2,
  type RuleSchemaV2,
} from "./rules/v2/evaluate";
import {
  scoringProgramAgeBands,
  scoringProgramDependentBands,
  scoringProgramIncomeBands,
  scoringProgramVoteBands,
  type ScoringProgramProduct,
} from "./rules/v2/bands";
import { scoringProgramTables } from "./rules/v2/tables";
import {
  FINAL_THRESHOLD,
  HEALTH_POINTS_NAFAQA,
  HOUSING_POINTS_NAFAQA,
  NAFAQA_MINIMUM_AMOUNT,
} from "@shared/fixtures/programs/scoringPrograms";
import { GOVERNMENT_SUPPORT_HELP_AR } from "@shared/presentationLabels";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { V2_TEMPLATE_WORKFLOW_DEFAULTS } from "@shared/workflow/workflowConfig";

export type {
  AppliedRuleEffect,
  CriterionBand,
  CriterionFactor,
  EligibilityEvaluation,
  EligibilityRuleSchema,
  EvaluationStage,
  ExceptionRule,
  FactorResult,
  RuleEffect,
  SupportType,
} from "./rules/v1/evaluate";
export type {
  AmountOutputV2,
  AmountPolicyV2,
  BandV2,
  ClassificationOutputV2,
  EffectV2,
  EligibilityEvaluationV2,
  EvaluationContext,
  EvaluationOutputs,
  FactorResultV2,
  FactorV2,
  LookupTableV2,
  PendingDecisionV2,
  RuleSchemaV2,
  TriggeredDecision,
} from "./rules/v2/evaluate";
export { evaluateV1 } from "./rules/v1/evaluate";
export { evaluateV2, isRuleSchemaV2 } from "./rules/v2/evaluate";
export { policyTemplates } from "./rules/v1/templates";

/** إصدار المخطط: غيابه = 1 (النسخ المنشورة قبل الإصدارات المجدولة). يرمي لقيمة غير 1 و2. */
export function ruleSchemaVersion(rule: unknown): 1 | 2 {
  const version = (rule as { schemaVersion?: unknown } | null | undefined)?.schemaVersion;
  if (version === undefined || version === null || version === 1) return 1;
  if (version === 2) return 2;
  throw new Error(`إصدار مخطط القاعدة غير معروف (${String(version)}): لا يُقرأ بمحرك لم يُكتب له.`);
}

export function evaluateEligibility(
  rule: EligibilityRuleSchema | RuleSchemaV2,
  data: Record<string, unknown>,
  stage: EvaluationStage = "applicant",
  /** السياق الكامل (EvaluationContext: judgments وfacts وreferenceDate وvoteCategory) يمر إلى v2 كما هو؛ v1 لا يقرؤه. */
  ctx?: EvaluationContext
): EligibilityEvaluation & { outputs?: EvaluationOutputs } {
  return ruleSchemaVersion(rule) === 2
    ? evaluateV2(rule as RuleSchemaV2, data, stage, ctx)
    : evaluateV1(rule as EligibilityRuleSchema, data, stage);
}

// ── قوالب v2 من بيانات البرامج في shared/fixtures/programs. لا تُنشر تلقائيًا؛ يبدأ منها مسؤول السياسة نسخة جديدة. ──

const selectBands = (points: Record<string, number>, labels: Record<string, string>) =>
  Object.entries(points).map(([key, value]) => ({
    id: key,
    label: labels[key],
    sourceText: labels[key],
    equals: key,
    effects: [{ type: "score" as const, points: value }],
  }));

/** المقام الثابت لقالبي: «المجموع النهائي من 100». */
export const SCORE_SCALE_MAX = 100;

function scoringProgramRuleV2(product: ScoringProgramProduct): RuleSchemaV2 {
  const factors: FactorV2[] = [
    // نص الدخل المساعد للعرض وحده، لا يقرؤه المحرك ولا يغيّر الشرائح ولا النقاط.
    {
      id: "income",
      label: "إجمالي الدخل الشهري",
      fieldId: "monthlyIncome",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      matchPolicy: "unique",
      valueSchema: { min: 0, precision: 2, unit: "SAR" },
      bands: scoringProgramIncomeBands(product),
      helpAr: GOVERNMENT_SUPPORT_HELP_AR,
    },
    {
      id: "dependents",
      label: "عدد المعالين",
      fieldId: "dependents",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      matchPolicy: "unique",
      valueSchema: { min: 0, precision: 0, unit: "count" },
      bands: scoringProgramDependentBands(product),
    },
    {
      id: "age",
      label: "عمر المتقدم",
      fieldId: "age",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      matchPolicy: "unique",
      valueSchema: { min: 0, precision: 0, unit: "years" },
      bands: scoringProgramAgeBands(),
    },
  ];
  if (product === "nafaqa") {
    factors.push(
      {
        id: "housing",
        label: "ملكية السكن",
        fieldId: "housingOwnership",
        kind: "select",
        stage: "applicant",
        required: true,
        matchPolicy: "unique",
        bands: selectBands(HOUSING_POINTS_NAFAQA, {
          rent: "إيجار",
          installment: "مشترى بالتقسيط",
          owned: "ملك",
        }),
      },
      {
        id: "health",
        label: "الحالة الصحية في الأسرة",
        fieldId: "healthStatus",
        kind: "select",
        stage: "review",
        required: true,
        matchPolicy: "unique",
        bands: selectBands(HEALTH_POINTS_NAFAQA, {
          disability: "إعاقة",
          chronic: "مرض مزمن",
          healthy: "سليم",
        }),
      }
    );
  }
  factors.push({
    id: "committeeVote",
    label: "تصويت اللجنة",
    fieldId: "committeeVote",
    kind: "select",
    stage: "committee",
    required: true,
    matchPolicy: "unique",
    bands: scoringProgramVoteBands(),
  });
  return {
    schemaVersion: 2,
    boundaryConvention: V2_BOUNDARY_CONVENTION,
    assessmentPattern: "score_threshold",
    scoring: {
      threshold: FINAL_THRESHOLD,
      voteFactorId: "committeeVote",
      scaleMax: SCORE_SCALE_MAX,
    },
    factors,
    conditions: [],
    controls: [],
    groups: [],
    // الجداول ببصمتها من بيانات البرامج. أما أقل نفقة تُصرف والعدد الذي يُضرب فيه المبلغ فمن إعدادات النسخة لا من الجدول.
    tables: scoringProgramTables(product),
    ...(product === "nafaqa"
      ? {
          amountPolicy: {
            higherTierAbove: null,
            minimumAmount: NAFAQA_MINIMUM_AMOUNT,
            multiplierConcept: "dependents" as const,
          },
        }
      : {}),
    pendingDecisions: [
      { code: "band-income-ceiling", affects: ["factors.income"] },
      { code: "band-zero-dependents", affects: ["factors.dependents"] },
      { code: "band-minimum-age", affects: ["factors.age"] },
    ],
    publicDecisionNote:
      product === "nafaqa"
        ? "القرار النهائي يتطلب تحقق المستندات واستكمال التصويت وفق النسخة المعتمدة من المعيار."
        : "مبلغ الإيجار قيمة العقد السنوي الموثق كاملة أو نصفها بحسب تصنيف الحالة، ويُصرف للمؤجر بعد التحقق من العقد والقرار الموثق.",
  };
}

/** قالبا v2 للنفقة والإيجار بشرائح نصف المفتوحة. */
export const policyTemplatesV2: Readonly<Record<ScoringProgramProduct, RuleSchemaV2>> = {
  nafaqa: scoringProgramRuleV2("nafaqa"),
  rent: scoringProgramRuleV2("rent"),
};

/**
 * workflowSchema لقالبي النفقة والإيجار: القيم المشتركة (V2_TEMPLATE_WORKFLOW_DEFAULTS) وما يخص القالب بيانات فيه لا تفرّعًا في الكود.
 * النفقة 12 شهرًا، وكلاهما يُعرض على اللجنة إذا أمكن أن يبلغ النقاط المطلوبة بعد التصويت (score_reachable)، ولا مهمة إعادة تحقق مبكرة.
 */
function scoringProgramWorkflowV2(product: ScoringProgramProduct): Record<string, unknown> {
  return {
    evidence: { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence },
    entitlement: {
      ...V2_TEMPLATE_WORKFLOW_DEFAULTS.entitlement,
      ...(product === "nafaqa" ? { months: 12 } : {}),
    },
    presentationGate: {
      mode: "score_reachable",
      maxVoteScore: 25,
      finalThreshold: FINAL_THRESHOLD,
    },
    // الإجماع هنا موافقة كل الحاضرين الذين يحق لهم التصويت، وتغيّره الجهة من إعدادات التصويت.
    voting: {
      ...DEFAULT_VOTE_POLICY,
      scoreMapping: { ...VOTE_SCORE_MAPPING },
      unanimityBasis: "all_present_eligible",
    },
  };
}
export const policyTemplateWorkflowsV2: Readonly<
  Record<ScoringProgramProduct, Record<string, unknown>>
> = { nafaqa: scoringProgramWorkflowV2("nafaqa"), rent: scoringProgramWorkflowV2("rent") };
