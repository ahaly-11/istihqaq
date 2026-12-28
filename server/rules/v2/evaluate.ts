/**
 * المحرك v2: دالة نقية تقيّم الأهلية لنسخة سياسة بمخطط ruleSchema.schemaVersion = 2. يقوم على الشرائح نصف المفتوحة [min, max) باصطلاح
 * معلن في النسخة (boundaryConvention)، والأثر المركب (نقاط وإحالة معًا)، وdecision_required الذي يوقف أتمتة الجزء المتأثر، والمخرجات
 * المستقلة {eligibility, conditions, classification, amount, decisionRequired[]}، لأن النقاط لا تضمن الصرف.
 *
 * نُفّذ حاليًا نمط score_threshold. والأنماط الأخرى لا تعطي eligible آليًا أبدًا. والجداول المالية تُقرأ من
 * ruleSchema.tables للنسخة وحدها في tables.ts (مخرجا amount وclassification، ولا يُحسبان من بيانات القالب). مسار v1 لا يمر من هنا أبدًا (server/rules/v1/evaluate.ts).
 *
 * الشروط والضوابط ومجموعاتها تُقرأ في conditions.ts وcontrols.ts وgroups.ts وjudgments.ts
 * من ConditionInput المبني هنا من data وctx (لا يحمّل المحرك شيئًا)، فيُملأ outputs.conditions وconditionsSummary، ونمط
 * conditions_controls_committee يعطي ineligible أو incomplete أو needs_review وحدها. وفرع عامل الاختيار المربوط بجدول الربط
 * (أي حقل له صف واحد على الأقل في dictionaryMappings) يُقرأ بـ resolveOptionMapping لا بـ equals. وما لا شروط فيه ولا ربط يعمل بسلوك المحرك قبل إضافتهما
 * تمامًا (لقطتان ذهبيتان: golden.v1.test.ts وconditionContext.golden.test.ts).
 */
import { decisionTitleAr } from "@shared/decisionTitles";
import type {
  ConditionFactV2,
  ConditionGroupV2,
  ConditionOutcomeV2,
  ConditionsSummaryV2,
  ConditionV2,
  ControlOutcomeV2,
  ControlV2,
  DeliberationGuidanceV2,
  JudgmentForEngine,
} from "@shared/rules/conditionsV2";
import {
  OTHER_OPTION_ID,
  otherTextKey,
  type DictionaryMappingV2,
} from "@shared/rules/dictionaryV2";
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import type { RentClassification } from "@shared/fixtures/programs/scoringPrograms";
import type { HouseholdCounts } from "@shared/workflow/household";
import type { AssessmentPattern } from "@shared/workflow/versioning";
import type {
  AppliedRuleEffect,
  EligibilityEvaluation,
  EvaluationStage,
  ExceptionRule,
  FactorResult,
  RuleEffect,
} from "../v1/evaluate";
import { resolveOptionMapping } from "../../domain/dictionaryMapping";
import { decimalPlaces, findHalfOpenBands } from "./bands";
import { evaluateCondition, type ConditionInput, type PendingItemDecision } from "./conditions";
import { evaluateControl } from "./controls";
import { conditionsPatternResult, evaluateGroup } from "./groups";
import { addPoints } from "../points";
import { nafaqaAmountOutput, rentClassificationOutput } from "./tables";

export const V2_BOUNDARY_CONVENTION = "lower_inclusive_upper_exclusive" as const;

/** الأثر المركب للشريحة. hard_block من شرط mandatory وحده، فالمدقق يرفضه في شريحة. */
export type EffectV2 =
  | { type: "score"; points: number }
  | { type: "referral"; code: string; message: string }
  | { type: "evidence_request"; evidenceType: string; message: string }
  | { type: "hard_block"; message: string }
  | { type: "decision_required"; code: string; message?: string };

/** شريحة v2: رقمية نصف مفتوحة [min, max)، أو اختيار بـ equals. sourceText نص الشريحة كما كُتب («من 1,401 إلى 3,200»). */
export type BandV2 = {
  id: string;
  label: string;
  sourceText: string;
  min?: number;
  max?: number;
  equals?: string;
  effects: EffectV2[];
};

/** مجال قيمة الحقل: يبدأ الجدول من min أو 0 وينتهي بـ ∞ أو max، وprecision إلزامية للحقل المالي. */
export type ValueSchemaV2 = {
  min?: number;
  max?: number;
  precision?: number;
  unit?: "SAR" | "count" | "years";
};

export type FactorV2 = {
  id: string;
  label: string;
  fieldId: string;
  kind: "numeric_band" | "select";
  stage: EvaluationStage;
  required: boolean;
  sourceKey?: string;
  matchPolicy?: "unique";
  valueSchema?: ValueSchemaV2;
  bands: BandV2[];
  /** ج: نص مساعد للحقل للعرض وحده (PolicyQuestion). لا يقرؤه المحرك، ولا يدخل أي حساب ولا مخرج تقييم. */
  helpAr?: string;
};

/** رمز قرار معلّق تعلنه النسخة، والجزء المتأثر لا يُؤتمت، مثل { code: "nafaqa-minimum-amount", affects: ["amount.approved"] } (اعتماد المبلغ). */
export type PendingDecisionV2 = { code: string; affects: string[] };

export type RuleSchemaV2 = {
  schemaVersion: 2;
  boundaryConvention: typeof V2_BOUNDARY_CONVENTION;
  assessmentPattern: AssessmentPattern;
  /**
   * لنمط النقاط فقط. threshold هو حد المجموع النهائي من 100. scaleMax المقام الثابت المعلن (100 في قالبي)
   * إن أُعلن فمجموع أقصى نقاط العوامل يساويه وإلا لا تُنشر النسخة (score_scale_mismatch)، فلا يتغير معنى الحد صامتًا.
   */
  scoring?: { threshold: number; voteFactorId?: string; scaleMax?: number };
  factors: FactorV2[];
  /**
   * الشروط والضوابط ومجموعاتها، يقرؤها المحرك في server/rules/v2/{conditions,groups,
   * controls,judgments}.ts، ويدققها server/domain/policyValidationV2.ts (لنمط conditions_controls_committee وحده). وقرار معلّق في
   * pendingDecisions يضم "conditions.{id}" أو "controls.{id}" في affects يجعل ذلك البند decision_required برمزه (مثل المدد الفارغة).
   */
  conditions: ConditionV2[];
  controls: ControlV2[];
  groups: ConditionGroupV2[];
  /** توجيهات المداولة («المداولة») بقوتها، تنشئ مهامًا غير حاجبة (taskBlocksDecision). اختياري للتوافق. */
  guidance?: DeliberationGuidanceV2[];
  /** جدول الربط المنشور داخل النسخة، ونسخته المرجعية في dictionary_mappings. اختياري للتوافق. */
  dictionaryMappings?: DictionaryMappingV2[];
  /** الجداول المضمّنة في النسخة ببصمتها. المبلغ والتصنيف يُحسبان منها وحدها، و[] يبقيهما null. */
  tables: LookupTableV2[];
  /** معاملات المبلغ في النسخة لا في الجدول، فلا تتغير بصمته. */
  amountPolicy?: AmountPolicyV2;
  pendingDecisions: PendingDecisionV2[];
  exceptions?: ExceptionRule[];
  publicDecisionNote: string;
};

/** قرار مطلوب صدر عن التقييم برمز السجل: من شريحة مطابقة، أو من فئة تصويت لا تُحوَّل إلى نقاط. */
export type TriggeredDecision = {
  code: string;
  source: "band" | "vote";
  factorId?: string;
  bandId?: string;
  messageAr: string;
};

// ── الأنواع للمنسق، والتنفيذ في جداول المحرك (tables.ts: nafaqaAmountOutput وrentClassificationOutput). ──
/** ما خارج مجال الجدول. */
export type AmountOutOfDomain =
  "undefined_in_version" | "estimate_unapproved" | "committee_determined";
export type AmountNoteCode =
  | "nafaqa-minimum-amount"
  | "nafaqa-multiplier"
  | "dependents_mismatch"
  | "income-government-support"
  | "no_household_snapshot"
  | "nafaqa_below_minimum";
/** النص من AMOUNT_NOTE_LABELS_AR (shared/presentationLabels.ts)، لا يُخزَّن نص. */
export type AmountNote = { code: AmountNoteCode; blocking: false };
/**
 * محور جدول. bands = أعمدة الجدول (أو صفوفه) وحدها بترتيب الخلايا، بترميز encodeHalfOpenBands القائم. وما دون bands[0].min
 * يأخذ below. وشريحة الكسور [9600.01، 9601) في fraction برمزها، محفوظة في الجدول المنشور لا في الكود. وما بلغ حد الشريحة الطرفية
 * (fraction.max إن وُجدت، وإلا max آخر شريحة) يأخذ above. وقيمة بدقة أكبر من دقة المحور (precision) تأخذ undefined_in_version.
 */
export type TableAxisV2 = {
  key: "count" | "income";
  fieldKey: string;
  label: string;
  precision: number;
  /** effects: [] لكل شريحة؛ المحور لا يحمل نقاطًا. */
  bands: BandV2[];
  below: AmountOutOfDomain;
  above: AmountOutOfDomain;
  fraction?: {
    min: number;
    max: number;
    outOfDomain: "undefined_in_version";
    decisionCode: "band-income-ceiling";
  };
};
export type LookupTableV2 = {
  id: "nafaqa_amount" | "rent_saving" | "rent_classification";
  kind: "amount" | "saving" | "classification";
  /** sourceRef: مرجع الجدول في المصدر المعتمد. */
  titleAr: string;
  sourceRef: string;
  /** [العدد، الدخل]. */
  axes: readonly [TableAxisV2, TableAxisV2];
  /** [صف العدد][عمود الشريحة]؛ null = غير معرّف في النسخة. */
  cells: ReadonlyArray<ReadonlyArray<number | string | null>>;
  currency?: "SAR";
  period?: "monthly" | "annual" | "one_time";
  formula?: {
    expr: "count_times_per_person" | "max0_band_ceiling_minus_need";
    params: Record<string, unknown>;
  };
  /** sha256(canonicalJson(الجدول بلا contentHash)). */
  contentHash: string;
};
/** معاملات المبلغ في النسخة (لا في الجدول، فلا تتغير بصمته): higherTierAbove عتبة المستوى الأعلى للاعتماد، وmultiplierConcept المفهوم الذي يُضرب فيه حد الفرد. */
export type AmountPolicyV2 = {
  higherTierAbove: number | null;
  multiplierConcept: "dependents" | "children";
  /** أقل مبلغ للنفقة. مبلغ جدولي دونه = لا تستحق الأسرة النفقة. غيابه = سلوك المعلّق. */
  minimumAmount?: number | null;
};
/** المبلغ الجدولي. الشكل ثابت (tableAmount من outputs.amount في v2)، والحقول الجديدة تُكتب في tables.ts. */
export type AmountOutputV2 = {
  tableAmount: string | null;
  currency: "SAR";
  period: "monthly" | "annual" | "one_time";
  tableId: string;
  /** توافق مع الحزمة والاقتراح القائمين: = decisionCodes[0]. */
  pendingDecisionCode?: string;
  /** كل رموز السجل التي تحجب اعتماد هذا المبلغ (T25 يفحصها كلها). لا تدخل outputs.decisionRequired، فلا تحجب T13. */
  decisionCodes: string[];
  /** مستوى المبلغ الجدولي للعرض والحزمة، بـ amountApprovalTier(tableAmount). أما الملزم فمستوى المبلغ المقترح في T23. */
  approvalTier: "standard" | "higher" | null;
  outOfDomain?: AmountOutOfDomain;
  /** estimate_unapproved وحده: رقم تقديري موسوم، وtableAmount = null. */
  estimateAmount?: string | null;
  /** المبلغ الجدولي دون minimumAmount في النسخة: لا تستحق الأسرة النفقة، فتمنع بوابة العرض الإحالة (gate.ts) ويُسجَّل عدم العرض بسببه. */
  belowMinimum?: true;
  /** الحد الأدنى المعلن في النسخة بصيغة المبلغ، متى أُعلن. */
  minimumAmount?: string;
  notes: AmountNote[];
  multiplier: {
    concept: "dependents" | "children";
    count: number | null;
    household?: HouseholdCounts;
  };
};
export type ClassificationOutputV2 = {
  value: RentClassification | null;
  tableId: string;
  count: number | null;
  incomeBandCode: string | null;
  needAmount: string | null;
  savingAmount: string | null;
  outOfDomain?: AmountOutOfDomain;
  decisionCodes: string[];
  notes: AmountNote[];
};
/** سياق الأسرة للمحرك (يحمّله في المستدعين الأربعة بـ loadHouseholdContext). */
export type HouseholdContextV2 = HouseholdCounts & {
  healthStatus: "disability" | "chronic" | "healthy" | null;
};

export type EvaluationOutputs = {
  schemaVersion: 2;
  boundaryConvention: typeof V2_BOUNDARY_CONVENTION;
  assessmentPattern: AssessmentPattern;
  eligibility: {
    outcome: EligibilityEvaluation["outcome"];
    totalScore: number;
    preVoteScore: number;
    /** كل عوامل ما قبل التصويت المنطبقة في مرحلتها مطابقة بلا قرار مطلوب. */ preVoteDeterminate: boolean;
    voteScore: number | null;
    threshold: number | null;
    possibleAdditionalScore: number;
  };
  /** ناتج كل شرط (ConditionOutcomeV2)، و[] في v1 وللنسخ بلا شروط. الصفوف المحفوظة قبل الشروط والأحكام تحمل [] فتبقى صالحة. */
  conditions: ConditionOutcomeV2[];
  /** الضوابط والمجموعات ونتيجة النمط وعدادات «نعم» للمعلومة. غيابه = لا شروط. */
  conditionsSummary?: ConditionsSummaryV2 | null;
  classification: ClassificationOutputV2 | null;
  amount: AmountOutputV2 | null;
  decisionRequired: TriggeredDecision[];
  pendingDecisions: PendingDecisionV2[];
};

export type FactorResultV2 = FactorResult & {
  bandId: string | null;
  appliedEffects: EffectV2[];
  decisionCodes: string[];
};
export type EligibilityEvaluationV2 = Omit<EligibilityEvaluation, "factors"> & {
  factors: FactorResultV2[];
  outputs: EvaluationOutputs;
};
/**
 * سياق التقييم (نقي؛ يحمّله المستدعي ويمرره، فيبقى evaluate دالة نقية). كل المستدعين (T11 وT12 وT13/T18 وT20) يأخذونه من
 * loadConditionContext (server/workflow/conditionContext.ts)، فلا يختلف تقييم الحزمة عن إعادة تقييمها
 * - judgments: الأحكام البشرية السارية للطلب في النسخة المقيَّمة وحدها (currentJudgments على صفوف policyVersionId = النسخة).
 * - facts: الحقائق غير المنسوخة بفترتها ومصدرها، والقيم نفسها مدموجة في data كما في v1 (policyDataFromFacts).
 * - referenceDate: التاريخ المرجعي للطلب الذي تحفظه الخطوة نفسها (versionReferenceDate بعد تثبيتها، وإلا submittedAt).
 * - evaluationDate: لحظة التقييم (T11/T12: now، وإعادة تقييم الحزمة: createdAt لتقييمها، وT20: لحظة القرار).
 * referenceDate وevaluationDate معًا لشرط date_compare بـ toFact = "reference_date" (ReferenceBasis).
 * - openDecisionCodes: رموز السجل المفتوحة أو بانتظار التأكيد، لـ resolveOptionMapping (ربط برمز قرار مفتوح = معلّق).
 * v1 ونمط النقاط في v2 بلا dictionaryMappings لا تقرأ judgments ولا facts ولا evaluationDate ولا openDecisionCodes (لقطة ذهبية:
 * النتائج تمامًا كما قبل، server/rules/v2/conditionContext.golden.test.ts).
 */
export type EvaluationContext = {
  referenceDate?: Date;
  evaluationDate?: Date;
  voteCategory?: RoundResultCategory | null;
  judgments?: readonly JudgmentForEngine[];
  facts?: readonly ConditionFactV2[];
  openDecisionCodes?: ReadonlySet<string>;
  /** الأعداد والصحة المدموجة من لقطة الأسرة، أو null بلا أسرة. يقرؤه محرك الجداول لمخرج المبلغ وحده. */ household?: HouseholdContextV2 | null;
};

const includedAtStage = (factorStage: EvaluationStage, stage: EvaluationStage) => {
  const order: Record<EvaluationStage, number> = { applicant: 0, review: 1, committee: 2 };
  return order[factorStage] <= order[stage];
};

const readNumber = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
    return Number(value);
  return null;
};

const appliesException = (data: Record<string, unknown>, exception: ExceptionRule) => {
  const raw = data[exception.fieldId];
  if (exception.operator === "equals") return String(raw) === String(exception.value);
  const value = readNumber(raw);
  const comparison = readNumber(exception.value);
  if (value === null || comparison === null) return false;
  return exception.operator === "gt" ? value > comparison : value < comparison;
};

/** نقاط الشريحة = مجموع آثار score فيها (الأثر المركب). */
export const bandPoints = (band: Pick<BandV2, "effects">) =>
  addPoints(...band.effects.map(effect => (effect.type === "score" ? effect.points : 0)));
export const factorMaxPoints = (factor: Pick<FactorV2, "bands">) =>
  factor.bands.length ? Math.max(0, ...factor.bands.map(bandPoints)) : 0;

/** أشد أثر في الشريحة للعرض في FactorResult.effectType (نوع v1 الضيق): المانع ثم الدليل ثم الإحالة (ومعها decision_required) ثم النقاط. */
function primaryEffectType(effects: readonly EffectV2[]): RuleEffect["type"] {
  if (effects.some(effect => effect.type === "hard_block")) return "hard_block";
  if (effects.some(effect => effect.type === "evidence_request")) return "evidence_request";
  if (effects.some(effect => effect.type === "referral" || effect.type === "decision_required"))
    return "referral";
  return "score";
}

const decisionMessage = (code: string, message?: string) =>
  message?.trim() ||
  `يتطلب قرارًا مؤسسيًا معتمدًا («${decisionTitleAr(code)}») قبل أتمتة هذا الجزء؛ يُحال دون تقريب ولا افتراض.`;
const UNMATCHED_MESSAGE =
  "القيمة المدخلة تقع خارج الشرائح المنشورة لهذا العامل؛ لا تُقرّب إلى أقرب شريحة ولا تُحتسب لها نقاط، وتحتاج إحالة معتمدة قبل أي قرار.";
const AMBIGUOUS_MESSAGE =
  "القيمة تطابق أكثر من شريحة منشورة؛ لا يُختار أحدها ضمنيًا، وتحتاج إحالة معتمدة وتصحيح النسخة.";

const UNMAPPED_OPTION_MESSAGE = (label: string, option: string) =>
  `الخيار «${option}» في «${label}» غير مربوط بشريحة معتمدة في هذه النسخة؛ لا يأخذ نقاطًا ولا يُساوى بفئة أخرى، ويُحال حتى يُعتمد الربط.`;
const OTHER_SPECIFY_MESSAGE = (label: string) =>
  `اختير «أخرى (حدد)» في «${label}»؛ يُحال للمراجعة بنصه ولا يُرفض، ولا تُحتسب له نقاط.`;
/** عبارات نمط conditions_controls_committee: لا أهلية آلية، و«غير مؤهل» قراءة لا قرار. */
const CONDITIONS_RESULT_LABELS: Record<EligibilityEvaluation["outcome"], string> = {
  eligible: "تُعرض الشروط والضوابط على اللجنة.",
  ineligible:
    "شرط ملزم منطبق غير متحقق بدليل كافٍ؛ هذه قراءة لا قرار، ويسجّل الرئيس عدم الأهلية بشريًا.",
  needs_review:
    "تُعرض الشروط والضوابط على الدراسة البشرية واللجنة؛ لا أهلية آلية ولا عدد «نعم» يوجب القبول.",
  incomplete: "بعض الشروط تنقصه معلومة أو مستند يلزم استكماله، والسؤال بلا جواب لا يُحسب رفضًا.",
};

/** سبب ظاهر لمبلغ نفقة دون الحد الأدنى، بالمبلغين من مخرج الجدول. */
const riyals = (value: string | null | undefined) =>
  value != null && Number.isFinite(Number(value))
    ? Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })
    : "—";
const BELOW_MINIMUM_EXPLANATION = (tableAmount: string | null, minimumAmount: string | undefined) =>
  `مبلغ النفقة حسب الجدول (${riyals(tableAmount)} ريال) دون أقل مبلغ للنفقة (${riyals(minimumAmount)} ريال)، فلا تستحق الأسرة النفقة وفق المعيار.`;

const PRECISION_MESSAGE = (precision: number) =>
  `القيمة المدخلة بمنازل عشرية أكثر من الدقة المعلنة للحقل (${precision})؛ لا تُقرّب ولا تُصنَّف في أي شريحة، وتحتاج تصحيحًا أو إحالة معتمدة.`;
/** عدد المنازل العشرية الفعلية (تعريفه في bands.ts ليقرأه محور الجدول في tables.ts بلا استيراد دائري). */
export { decimalPlaces } from "./bands";

/** هل تتجاوز القيمة valueSchema.precision المعلنة؟ لا فحص بلا precision (المدقق يشترطها للحقل المالي). */
const exceedsPrecision = (factor: FactorV2, value: unknown) => {
  const precision = factor.valueSchema?.precision;
  if (precision === undefined || factor.kind !== "numeric_band") return false;
  const places = decimalPlaces(value);
  return places === null || places > precision;
};

/** عامل التصويت: scoring.voteFactorId، أو حقل committeeVote بمرحلة اللجنة (للأنماط بلا scoring). */
const isVoteFactor = (rule: RuleSchemaV2, factor: FactorV2) =>
  factor.id === rule.scoring?.voteFactorId ||
  (factor.stage === "committee" && factor.fieldId === "committeeVote");

/**
 * القيمة المقروءة للعامل. عامل التصويت: متى حمل السياق voteCategory (ولو null) فهي وحدها المصدر، وتُتجاهل
 * data.committeeVote، لأن بيانات الطلب JSON حرّ يكتبه مقدم الطلب (applicantData/verifiedData) وقد يحمل «unanimous» مزوّرة. فالتعادل والنصاب
 * يبقيان بلا نقاط، وunanimity_undetermined يبقى. بلا سياق (المحاكاة وT20i الذي يحقن القيمة من الخادم) تُقرأ البيانات.
 */
function factorValue(
  rule: RuleSchemaV2,
  factor: FactorV2,
  data: Record<string, unknown>,
  ctx: EvaluationContext | undefined
): unknown {
  if (isVoteFactor(rule, factor) && ctx && "voteCategory" in ctx) return ctx.voteCategory ?? null;
  return data[factor.fieldId];
}

export function evaluateV2(
  rule: RuleSchemaV2,
  data: Record<string, unknown>,
  stage: EvaluationStage = "applicant",
  ctx?: EvaluationContext
): EligibilityEvaluationV2 {
  const threshold =
    rule.assessmentPattern === "score_threshold" ? (rule.scoring?.threshold ?? 0) : null;
  const factorResults: FactorResultV2[] = [];
  const effects: AppliedRuleEffect[] = [];
  const decisionRequired: TriggeredDecision[] = [];
  let totalScore = 0;
  let voteScore: number | null = null;
  let possibleAdditionalScore = 0;
  let hasMissingRequired = false;
  let hasHardBlock = false;
  let hasReferral = false;
  let hasEvidenceRequest = false;
  const mappedFields = new Set((rule.dictionaryMappings ?? []).map(row => row.fieldKey));

  for (const factor of rule.factors) {
    const maxScore = factorMaxPoints(factor);
    const base = { factorId: factor.id, label: factor.label, maxScore };
    if (!includedAtStage(factor.stage, stage)) {
      possibleAdditionalScore = addPoints(possibleAdditionalScore, maxScore);
      factorResults.push({
        ...base,
        value: null,
        score: null,
        status: "not_applicable",
        explanation: "يُستكمل هذا العامل في مرحلة التحقق أو التصويت الداخلي.",
        effectType: "score",
        effectMessage: "لا يطبق الأثر قبل الوصول إلى مرحلته المسؤولة.",
        bandId: null,
        appliedEffects: [],
        decisionCodes: [],
      });
      continue;
    }
    const value = factorValue(rule, factor, data, ctx);
    const isEmpty =
      value === undefined || value === null || (typeof value === "string" && value.trim() === "");
    const numeric = factor.kind === "numeric_band" ? readNumber(value) : null;
    const isUnreadable = !isEmpty && factor.kind === "numeric_band" && numeric === null;
    if (isEmpty || isUnreadable) {
      if (factor.required) hasMissingRequired = true;
      factorResults.push({
        ...base,
        value,
        score: null,
        status: "missing",
        explanation: isUnreadable
          ? "القيمة المدخلة ليست رقمًا مقروءًا؛ تُعامل معلومة ناقصة حتى تُصحح."
          : factor.required
            ? "هذه المعلومة مطلوبة لإكمال التقييم."
            : "لم تُدخل هذه المعلومة بعد.",
        effectType: "score",
        effectMessage: "لا يطبق أثر قبل توفر القيمة المطلوبة.",
        bandId: null,
        appliedEffects: [],
        decisionCodes: [],
      });
      continue;
    }
    if (exceedsPrecision(factor, value)) {
      const message = PRECISION_MESSAGE(factor.valueSchema!.precision!);
      hasReferral = true;
      effects.push({ factorId: factor.id, label: factor.label, type: "referral", message });
      factorResults.push({
        ...base,
        value,
        score: null,
        status: "unmatched",
        explanation: "القيمة بدقة أكبر من المعلنة للحقل، فلا تُصنَّف في شريحة ولا تُقرّب.",
        effectType: "referral",
        effectMessage: message,
        bandId: null,
        appliedEffects: [],
        decisionCodes: [],
      });
      continue;
    }
    let matches: BandV2[];
    if (
      factor.kind === "select" &&
      mappedFields.has(factor.fieldId) &&
      !isVoteFactor(rule, factor)
    ) {
      // حقل مربوط في النسخة يُقرأ بجدول الربط وحده، لا بـ equals ولا بالاسم ولا بأقرب فئة.
      const otherText = data[otherTextKey(factor.fieldId)];
      const resolution = resolveOptionMapping({
        mappings: rule.dictionaryMappings ?? [],
        fieldKey: factor.fieldId,
        optionId: String(value),
        otherText: typeof otherText === "string" ? otherText : null,
        openDecisionCodes: ctx?.openDecisionCodes ?? new Set<string>(),
      });
      if (resolution.kind !== "mapped") {
        const decisionCode = resolution.kind === "other_specify" ? null : resolution.decisionCode;
        const appliedEffects: EffectV2[] = decisionCode
          ? [
              {
                type: "referral",
                code: "unmapped_option",
                message: UNMAPPED_OPTION_MESSAGE(factor.label, String(value)),
              },
              {
                type: "decision_required",
                code: decisionCode,
                message: decisionMessage(decisionCode),
              },
            ]
          : [
              {
                type: "referral",
                code: "other_specify",
                message: OTHER_SPECIFY_MESSAGE(factor.label),
              },
            ];
        hasReferral = true;
        for (const effect of appliedEffects)
          effects.push({
            factorId: factor.id,
            label: factor.label,
            type: "referral",
            message:
              effect.type === "referral" ? effect.message : decisionMessage(decisionCode as string),
          });
        if (decisionCode)
          decisionRequired.push({
            code: decisionCode,
            source: "band",
            factorId: factor.id,
            messageAr: decisionMessage(decisionCode),
          });
        factorResults.push({
          ...base,
          value,
          score: null,
          status: "unmatched",
          explanation: decisionCode
            ? "الخيار غير مربوط بشريحة معتمدة في هذه النسخة، فلا تُحتسب له نقاط ويُحال."
            : "اختير «أخرى (حدد)»، فيُحال للمراجعة بنصه ولا يُرفض ولا تُحتسب له نقاط.",
          effectType: "referral",
          effectMessage: (appliedEffects[0] as { message: string }).message,
          bandId: null,
          appliedEffects,
          decisionCodes: decisionCode ? [decisionCode] : [],
        });
        continue;
      }
      matches = factor.bands.filter(band => band.id === resolution.targetBandId);
    } else
      matches =
        factor.kind === "select"
          ? factor.bands.filter(band => String(value) === band.equals)
          : findHalfOpenBands(factor.bands, numeric as number);
    if (matches.length !== 1) {
      // فئة جولة لا تُحوَّل إلى نقاط (تعادل، أو أساس إجماع غير محسوم) ليست قيمة خارج الشرائح: تبقى قرارًا مطلوبًا برمزه.
      if (isVoteFactor(rule, factor) && value === "unanimity_undetermined")
        decisionRequired.push({
          code: "voting-unanimity-basis",
          source: "vote",
          factorId: factor.id,
          messageAr: decisionMessage("voting-unanimity-basis"),
        });
      // رسالة OTHER-unmapped-message: «أخرى (حدد)» في حقل اختيار غير مربوط تُشرح برسالتها لا بـ«خارج الشرائح». النص وحده
      // يتغير: النقاط والحالة والآثار والرموز وdecisionRequired والنتيجة كما في أي قيمة خارج الشرائح.
      const otherSpecify =
        matches.length === 0 &&
        factor.kind === "select" &&
        !isVoteFactor(rule, factor) &&
        String(value) === OTHER_OPTION_ID;
      const message =
        matches.length > 1
          ? AMBIGUOUS_MESSAGE
          : otherSpecify
            ? OTHER_SPECIFY_MESSAGE(factor.label)
            : UNMATCHED_MESSAGE;
      hasReferral = true;
      effects.push({ factorId: factor.id, label: factor.label, type: "referral", message });
      factorResults.push({
        ...base,
        value,
        score: null,
        status: "unmatched",
        explanation: otherSpecify
          ? "اختير «أخرى (حدد)»، فيُحال للمراجعة بنصه ولا يُرفض ولا تُحتسب له نقاط."
          : "القيمة خارج الشرائح المنشورة وتحتاج إحالة معتمدة دون تقريب.",
        effectType: "referral",
        effectMessage: message,
        bandId: null,
        appliedEffects: [],
        decisionCodes: [],
      });
      continue;
    }
    const band = matches[0];
    const points = bandPoints(band);
    const decisionCodes: string[] = [];
    const messages: string[] = [];
    for (const effect of band.effects) {
      if (effect.type === "score") continue;
      if (effect.type === "hard_block") hasHardBlock = true;
      if (effect.type === "evidence_request") hasEvidenceRequest = true;
      if (effect.type === "referral" || effect.type === "decision_required") hasReferral = true;
      const message =
        effect.type === "decision_required"
          ? decisionMessage(effect.code, effect.message)
          : effect.message;
      if (effect.type === "decision_required") {
        decisionCodes.push(effect.code);
        decisionRequired.push({
          code: effect.code,
          source: "band",
          factorId: factor.id,
          bandId: band.id,
          messageAr: message,
        });
      }
      messages.push(message);
      effects.push({
        factorId: factor.id,
        label: factor.label,
        type: effect.type === "decision_required" ? "referral" : effect.type,
        message,
      });
    }
    if (points > 0 || !messages.length)
      effects.push({
        factorId: factor.id,
        label: factor.label,
        type: "score",
        message: `${band.sourceText}: ${points} نقطة.`,
      });
    totalScore = addPoints(totalScore, points);
    if (isVoteFactor(rule, factor)) voteScore = points;
    factorResults.push({
      ...base,
      value,
      score: points,
      status: "matched",
      explanation: `${band.label} (${band.sourceText}): ${points} نقطة.`,
      effectType: primaryEffectType(band.effects),
      effectMessage: messages[0] ?? `${points} نقطة وفق الشريحة.`,
      bandId: band.id,
      appliedEffects: band.effects.map(effect => ({ ...effect })),
      decisionCodes,
    });
  }

  const exceptions = (rule.exceptions ?? [])
    .filter(exception => appliesException(data, exception))
    .map(exception => exception.explanation);
  let outcome: EligibilityEvaluation["outcome"];
  if (hasMissingRequired || hasEvidenceRequest) outcome = "incomplete";
  else if (hasHardBlock) outcome = "ineligible";
  else if (rule.assessmentPattern !== "score_threshold" || threshold === null)
    outcome = "needs_review";
  else if (exceptions.length > 0 || hasReferral || decisionRequired.length > 0)
    outcome = "needs_review";
  else if ((stage === "applicant" || stage === "review") && possibleAdditionalScore > 0)
    outcome = "needs_review";
  else if (totalScore >= threshold) outcome = "eligible";
  else outcome = "ineligible";

  // الشروط والضوابط ومجموعاتها. تُقرأ متى حملتها النسخة أو كان نمطها conditions_controls_committee، وإلا يبقى الناتج كما كان قبل إضافتها.
  const conditionLanguage =
    rule.assessmentPattern === "conditions_controls_committee" ||
    [rule.conditions, rule.controls, rule.groups].some(
      list => Array.isArray(list) && list.length > 0
    );
  let conditionOutcomes: ConditionOutcomeV2[] = [];
  let conditionsSummary: ConditionsSummaryV2 | null = null;
  if (conditionLanguage) {
    const input: ConditionInput = {
      data,
      facts: ctx?.facts ?? [],
      itemType: null,
      referenceDate: ctx?.referenceDate ?? null,
      evaluationDate: ctx?.evaluationDate ?? null,
      judgments: ctx?.judgments ?? [],
    };
    const pendingFor = (
      area: "conditions" | "controls",
      id: string
    ): PendingItemDecision | undefined => {
      const item = (rule.pendingDecisions ?? []).find(
        decision => Array.isArray(decision.affects) && decision.affects.includes(`${area}.${id}`)
      );
      return item ? { decisionCode: item.code } : undefined;
    };
    const conditions = rule.conditions ?? [];
    conditionOutcomes = conditions.map(condition =>
      evaluateCondition(condition, input, pendingFor("conditions", condition.id))
    );
    const controlOutcomes: ControlOutcomeV2[] = (rule.controls ?? []).map(control =>
      evaluateControl(control, input, pendingFor("controls", control.id))
    );
    const byId = new Map(conditionOutcomes.map(item => [item.id, item]));
    const definitions = new Map(conditions.map(item => [item.id, item]));
    const groups = (rule.groups ?? []).map(group => evaluateGroup(group, byId, definitions));
    const patternResult =
      rule.assessmentPattern === "conditions_controls_committee"
        ? conditionsPatternResult(conditionOutcomes, groups)
        : null;
    // عدّاد «نعم» للمعلومة فقط: المنطبق المحسوم، وغير المحسوم أو مجهول الانطباق «غير معروف»، وغير المنطبق لا يُعد.
    const counted = [...conditionOutcomes, ...controlOutcomes].filter(
      item => item.applicability !== "not_applicable"
    );
    const settled = (truth: "true" | "false") =>
      counted.filter(item => item.applicability === "applicable" && item.truth === truth).length;
    const yesCount = settled("true");
    const noCount = settled("false");
    conditionsSummary = {
      controls: controlOutcomes,
      groups,
      patternResult,
      yesCount,
      noCount,
      unknownCount: counted.length - yesCount - noCount,
    };
    if (patternResult)
      outcome =
        patternResult === "ineligible"
          ? "ineligible"
          : outcome === "incomplete" || patternResult === "incomplete"
            ? "incomplete"
            : outcome === "ineligible"
              ? "ineligible"
              : "needs_review";
    // شروط في نمط آخر لا تُنشر (المدقق: conditions_outside_conditions_pattern)؛ وإن قُيّمت مسودةً فلا ترفع النتيجة إلى eligible.
    else if (outcome === "eligible") outcome = "needs_review";
  }

  // من جداول النسخة المقيَّمة وحدها، وtables: [] (أو صف قبل إضافة الجداول بلا المفتاح) يبقيهما null.
  const amount = nafaqaAmountOutput(rule.tables ?? [], rule.amountPolicy, data, ctx?.household);
  // مبلغ النفقة دون الحد الأدنى = لا تستحق الأسرة النفقة، فلا تبلغ أي نقاط «مؤهل». والبوابة تمنع العرض قبل اللجنة.
  if (amount?.belowMinimum && outcome === "eligible") outcome = "ineligible";
  const resultLabel: Record<EligibilityEvaluation["outcome"], string> =
    rule.assessmentPattern === "conditions_controls_committee"
      ? CONDITIONS_RESULT_LABELS
      : {
          eligible: "تبدو البيانات مستوفية للحد الحسابي وفق المعيار المنشور.",
          ineligible: "لا تبلغ البيانات المدخلة الحد الحسابي للمعيار المنشور.",
          needs_review: "النتيجة تحتاج تحققًا أو استكمال مرحلة داخلية قبل إصدار أي قرار.",
          incomplete: "لا يمكن إصدار تأهيل مبدئي قبل استكمال البيانات المطلوبة.",
        };
  const preVoteScore = addPoints(totalScore, -(voteScore ?? 0));
  const preVoteDeterminate = factorResults.every(
    result =>
      rule.factors.some(factor => factor.id === result.factorId && isVoteFactor(rule, factor)) ||
      (result.status === "matched" && result.decisionCodes.length === 0) ||
      (result.status === "not_applicable" &&
        rule.factors.find(factor => factor.id === result.factorId)?.stage === "committee")
  );
  return {
    outcome,
    totalScore,
    possibleAdditionalScore,
    threshold: threshold ?? 0,
    factors: factorResults,
    exceptions,
    effects,
    explanation:
      `${resultLabel[outcome]}${amount?.belowMinimum ? ` ${BELOW_MINIMUM_EXPLANATION(amount.tableAmount, amount.minimumAmount)}` : ""} ${rule.publicDecisionNote}`.trim(),
    isPreliminary: stage === "applicant",
    outputs: {
      schemaVersion: 2,
      boundaryConvention: V2_BOUNDARY_CONVENTION,
      assessmentPattern: rule.assessmentPattern,
      eligibility: {
        outcome,
        totalScore,
        preVoteScore,
        preVoteDeterminate,
        voteScore,
        threshold,
        possibleAdditionalScore,
      },
      conditions: conditionOutcomes,
      ...(conditionLanguage ? { conditionsSummary } : {}),
      classification: rentClassificationOutput(rule.tables ?? [], data),
      amount,
      decisionRequired,
      pendingDecisions: rule.pendingDecisions.map(item => ({
        code: item.code,
        affects: [...item.affects],
      })),
    },
  };
}

/** هل ruleSchema نسخة v2؟ (التوزيع في rulesEngine.ts بحسب schemaVersion) */
export const isRuleSchemaV2 = (rule: unknown): rule is RuleSchemaV2 =>
  Boolean(rule) &&
  typeof rule === "object" &&
  (rule as { schemaVersion?: unknown }).schemaVersion === 2;
