import { decisionTitleAr } from "@shared/decisionTitles";
import {
  compareHalfOpenStarts,
  compareNumericRangeStarts,
  continuousGap,
  describeHalfOpenRange,
  describeNumericRange,
  halfOpenRangesOverlap,
  isEmptyHalfOpenRange,
  isEmptyNumericRange,
  numericRangesHaveGap,
  numericRangesOverlap,
  type HalfOpenRange,
} from "@shared/numericRange";
import {
  ASSESSMENT_PATTERNS,
  type PolicyFinding,
  type PolicyFindingStep,
} from "@shared/workflow/versioning";
import {
  ANSWER_TYPES,
  answerTypeOf,
  validateProgramFieldSchema,
  type AnswerType,
  type ProgramField,
  type SchemaIssueCode,
} from "@shared/rules/programFields";
import { VOTE_SCORE_MAPPING, votePolicyIssues } from "@shared/workflow/votePolicy";
import {
  resolveWorkflowConfig,
  workflowConfigIssues,
  type WorkflowConfig,
} from "@shared/workflow/workflowConfig";
import type {
  BandV2,
  CriterionBand,
  CriterionFactor,
  EligibilityRuleSchema,
  ExceptionRule,
  FactorV2,
  RuleEffect,
  RuleSchemaV2,
} from "../rulesEngine";
import { validateConditionsV2 } from "./policyValidationV2";
import { tableFindings } from "../rules/v2/tables";

export type PolicySourceDraft = {
  sourceKey: string;
  title: string;
  sectionLabel?: string;
  clauseReference?: string;
  originalText?: string;
  institutionalInterpretation: string;
  executionMode: "automatic" | "after_verification" | "human_judgment" | "committee" | "approval";
};

const numberOrUndefined = (value: unknown) =>
  value === undefined || value === null || value === "" ? undefined : Number(value);

const describeBand = (band: CriterionBand) => `«${band.label.trim() || "نطاق غير مسمى"}»`;

function validateNumericBands(factor: CriterionFactor): string | null {
  const normalized = factor.bands.map(band => ({
    band,
    min: numberOrUndefined(band.min),
    max: numberOrUndefined(band.max),
    minInclusive: band.minInclusive,
    maxInclusive: band.maxInclusive,
  }));
  for (const { band, min, max } of normalized) {
    if (min === undefined && max === undefined)
      return `النطاق ${describeBand(band)} في سؤال «${factor.label}» يحتاج حدًا أدنى أو حدًا أعلى على الأقل.`;
    if (
      (min !== undefined && (!Number.isFinite(min) || !Number.isInteger(min))) ||
      (max !== undefined && (!Number.isFinite(max) || !Number.isInteger(max)))
    )
      return `حدود النطاق ${describeBand(band)} في سؤال «${factor.label}» يجب أن تكون أعدادًا صحيحة بلا كسور.`;
    if (
      isEmptyNumericRange({
        min,
        max,
        minInclusive: band.minInclusive,
        maxInclusive: band.maxInclusive,
      })
    )
      return `النطاق ${describeBand(band)} غير صحيح أو فارغ. راجع الحدين وخيار «يشمل الحد»؛ فالنطاق ذو الحدين المتساويين يحتاج أن يشملهما معًا.`;
  }
  const ordered = [...normalized].sort(compareNumericRangeStarts);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (numericRangesOverlap(previous, current))
      return `يوجد تداخل بين النطاقين ${describeBand(previous.band)} (${describeNumericRange(previous)}) و${describeBand(current.band)} (${describeNumericRange(current)}) في سؤال «${factor.label}». عدّل الحد أو خيار «يشمل الحد» حتى تقرأ كل قيمة بطريقة واحدة.`;
  }
  return null;
}

function validateChoiceBands(factor: CriterionFactor): string | null {
  const values = new Set<string>();
  for (const band of factor.bands) {
    const choice = String(band.equals ?? "").trim();
    if (!choice) return `كل إجابة في سؤال «${factor.label}» تحتاج قيمة اختيار عربية واضحة.`;
    if (values.has(choice))
      return `تكررت الإجابة «${band.label}» في سؤال «${factor.label}». اترك لكل إجابة أثرًا واحدًا فقط.`;
    values.add(choice);
    if (band.min !== undefined || band.max !== undefined)
      return `الإجابة «${band.label}» في سؤال «${factor.label}» هي اختيار وليست نطاقًا رقميًا؛ أزل الحدين منها.`;
  }
  return null;
}

function numericGapWarning(factor: CriterionFactor): string | null {
  if (factor.kind !== "numeric_band") return null;
  const ranges = factor.bands
    .map(band => ({
      band,
      min: numberOrUndefined(band.min),
      max: numberOrUndefined(band.max),
      minInclusive: band.minInclusive,
      maxInclusive: band.maxInclusive,
    }))
    .filter(range => range.min !== undefined || range.max !== undefined)
    .sort(compareNumericRangeStarts);
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    const current = ranges[index];
    if (numericRangesHaveGap(previous, current))
      return `توجد فجوة بين ${describeBand(previous.band)} (${describeNumericRange(previous)}) و${describeBand(current.band)} (${describeNumericRange(current)}) في سؤال «${factor.label}». توجد قيم لا تملك أثرًا منشورًا؛ غطّها بنطاق أو اجعل الفجوة مقصودة ضمن سياسة موثقة.`;
  }
  return null;
}

const effectTypes: RuleEffect["type"][] = ["score", "hard_block", "referral", "evidence_request"];

export function validatePolicyRule(rule: EligibilityRuleSchema): string | null {
  if (!Number.isFinite(rule.threshold) || rule.threshold < 0)
    return "النقاط المطلوبة للقبول يجب أن تكون رقمًا غير سالب.";
  if (!rule.factors.length) return "يجب أن يحتوي المعيار على عامل تقييم واحد على الأقل.";
  const ids = new Set<string>();
  let maximumTotal = 0;
  for (const factor of rule.factors) {
    if (!factor.id.trim() || !factor.fieldId.trim() || !factor.label.trim())
      return "كل سؤال يحتاج معرّفًا واسمًا وحقلًا واضحًا.";
    if (ids.has(factor.id) || ids.has(factor.fieldId))
      return "لا يمكن تكرار معرّف السؤال أو الحقل داخل المعيار.";
    ids.add(factor.id);
    ids.add(factor.fieldId);
    if (!["applicant", "review", "committee"].includes(factor.stage))
      return `حدد مسؤول المعلومة في سؤال «${factor.label}».`;
    if (factor.stage === "committee" && factor.fieldId !== "committeeVote")
      return `لا يمكن نشر سؤال «${factor.label}» كعامل قرار الآن؛ بطاقة القرار الحالية تسجل نتيجة تصويت اللجنة فقط. انقله إلى تحقق دارس الحالة أو استخدم مفهوم «نتيجة تصويت اللجنة».`;
    if (!factor.bands.length) return `السؤال «${factor.label}» لا يحتوي على أي نطاق أو إجابة.`;
    for (const band of factor.bands) {
      if (!band.label.trim())
        return `أدخل اسمًا مفهومًا لكل نطاق أو إجابة في سؤال «${factor.label}».`;
      if (!band.explanation.trim())
        return `اشرح سبب أثر ${describeBand(band)} في سؤال «${factor.label}» قبل الحفظ.`;
      if (!Number.isFinite(band.score) || band.score < 0)
        return `نقاط ${describeBand(band)} في سؤال «${factor.label}» يجب أن تكون رقمًا غير سالب.`;
      if (band.effect && (!effectTypes.includes(band.effect.type) || !band.effect.message.trim()))
        return `الأثر في ${describeBand(band)} يحتاج نوعًا ورسالة عربية واضحة.`;
    }
    const bandError =
      factor.kind === "numeric_band" ? validateNumericBands(factor) : validateChoiceBands(factor);
    if (bandError) return bandError;
    maximumTotal += Math.max(...factor.bands.map(band => band.score));
  }
  if (rule.threshold > maximumTotal)
    return `النقاط المطلوبة للقبول (${rule.threshold}) أعلى من أعلى نتيجة ممكنة (${maximumTotal}). خفّضها أو راجع نقاط الأسئلة.`;
  const factorIds = new Set(rule.factors.map(factor => factor.fieldId));
  for (const exception of rule.exceptions ?? []) {
    if (!exception.id.trim() || !exception.label.trim() || !exception.explanation.trim())
      return "كل سبب إحالة يحتاج اسمًا وشرحًا واضحًا.";
    if (!factorIds.has(exception.fieldId))
      return `سبب الإحالة «${exception.label}» مرتبط بسؤال غير موجود في المعيار.`;
    if (!["gt", "lt", "equals"].includes(exception.operator))
      return `اختر طريقة صحيحة لتفعيل سبب الإحالة «${exception.label}».`;
  }
  return null;
}

export function getPolicyQualityWarnings(rule: EligibilityRuleSchema): string[] {
  return rule.factors
    .map(numericGapWarning)
    .filter((warning): warning is string => Boolean(warning));
}

/** حارس النشر: يربط كل سؤال بمصدر وكل شريحة بأثر واضح. */
export function validatePolicyTraceability(
  rule: EligibilityRuleSchema,
  sources: PolicySourceDraft[]
): string | null {
  if (!sources.length)
    return "لا يمكن نشر السياسة قبل إضافة مصدر واحد على الأقل يوضح أصل القواعد وتفسيرها المؤسسي.";
  const keys = new Set<string>();
  for (const source of sources) {
    if (
      !source.sourceKey.trim() ||
      !source.title.trim() ||
      !source.institutionalInterpretation.trim()
    )
      return "كل مصدر يحتاج اسمًا وتفسيرًا مؤسسيًا واضحًا؛ ينشئ النظام مرجعه الداخلي تلقائيًا.";
    if (keys.has(source.sourceKey))
      return "تكرر مرجع داخلي لمصدرين. احفظ كل مصدر على حدة حتى ينشئ النظام مرجعًا مختلفًا.";
    keys.add(source.sourceKey);
  }
  for (const factor of rule.factors) {
    if (!factor.sourceKey || !keys.has(factor.sourceKey))
      return `السؤال «${factor.label}» يحتاج ربطًا بمصدر سياسة موجود قبل النشر.`;
    if (factor.matchPolicy && factor.matchPolicy !== "unique")
      return `نمط المطابقة «${factor.matchPolicy}» في سؤال «${factor.label}» غير متاح في هذا الإصدار؛ استخدم «قراءة واحدة لكل إجابة» حتى لا ينسب النظام أثرًا غير منفذ.`;
    for (const band of factor.bands)
      if (!band.effect)
        return `الشريحة ${describeBand(band)} في سؤال «${factor.label}» تحتاج تحديد أثرها: نقاط أو مانع أو إحالة أو طلب دليل.`;
  }
  return getPolicyQualityWarnings(rule)[0] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// المدقق الثلاثي: error يمنع النشر (findingsBlockPublish)، وdecision_required لا يمنعه إن أعلنته
// النسخة في pendingDecisions ووُجد رمزه في السجل، وwarning قابل للتفسير. v1: validatePolicyRule كما هو (التوافق)، وv2: قواعد RuleSchemaV2.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** سجل القرارات كما يراه المدقق: الرموز غير المحسومة (open أو pending_confirmation) التي يجوز أن تعلّق النسخة عليها جزءًا. */
/**
 * ما يقرؤه المدقق من القاعدة: رموز «قرار مطلوب» غير المحسومة، ومفاهيم القاموس المالية مفهوم يعلن عملة
 * field_definitions.valueSchema.currency. والدخل الشهري مالي دائمًا ولو غاب القاموس، فلا يُنشر حقله بلا دقة معلنة.
 */
export type PolicyDecisionRegistryView = {
  openDecisionCodes: ReadonlySet<string>;
  moneyFieldKeys?: ReadonlySet<string>;
};
/** مفاهيم مالية معروفة: يُشترط لها precision ولو لم يُعلن unit='SAR' على السؤال ولا عملة في القاموس. */
export const BUILTIN_MONEY_FIELD_KEYS: ReadonlySet<string> = new Set(["monthlyIncome"]);
/** هل العامل مالي؟ وحدته المعلنة SAR، أو مفهومه مالي في القاموس. */
export const isMoneyFactor = (
  factor: { fieldId?: unknown; valueSchema?: { unit?: unknown } | null },
  registry: Pick<PolicyDecisionRegistryView, "moneyFieldKeys">
): boolean =>
  factor.valueSchema?.unit === "SAR" ||
  (typeof factor.fieldId === "string" &&
    (BUILTIN_MONEY_FIELD_KEYS.has(factor.fieldId) ||
      Boolean(registry.moneyFieldKeys?.has(factor.fieldId))));

type Push = (
  severity: PolicyFinding["severity"],
  code: string,
  messageAr: string,
  path: string,
  decisionCode?: string
) => void;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const effectPoints = (effects: unknown) =>
  listOf(effects).reduce<number>(
    (sum, effect) =>
      sum +
      (isRecord(effect) && effect.type === "score" && finiteNumber(effect.points)
        ? effect.points
        : 0),
    0
  );

function workflowFindings(workflowSchema: unknown, push: Push): WorkflowConfig | null {
  const issues = workflowConfigIssues(workflowSchema);
  issues.forEach((messageAr, index) =>
    push("error", "workflow_config_invalid", messageAr, `workflowSchema[${index}]`)
  );
  if (issues.length) return null;
  const config = resolveWorkflowConfig(workflowSchema);
  votePolicyIssues(config.voting).forEach((messageAr, index) =>
    push(
      "error",
      "vote_policy_incomplete",
      `سياسة التصويت غير مكتملة: ${messageAr}`,
      `workflowSchema.voting[${index}]`
    )
  );
  return config;
}

/**
 * بوابة على نسخة v1: الشروط نفسها في v2، فلا تُفعَّل بوابة لا تطابق القاعدة. عامل التصويت معرّفه committeeVote بمرحلة
 * اللجنة حصرًا، لأن preVoteScoreOf في gate.ts يعرفه بهذا المعرّف في factorResults (لا تحمل الحقل ولا المرحلة)، والحد النهائي حد القاعدة،
 * وأقصى نقاط التصويت أعلى شرائح ذلك العامل.
 */
function v1PresentationGateFindings(
  rule: Record<string, unknown>,
  config: WorkflowConfig | null,
  push: Push
) {
  const gate = config?.presentationGate;
  if (!gate || gate.mode !== "score_reachable") return;
  const vote = listOf(rule.factors).find(
    factor =>
      isRecord(factor) &&
      factor.id === "committeeVote" &&
      factor.fieldId === "committeeVote" &&
      factor.stage === "committee"
  );
  const voteBands = isRecord(vote) ? listOf(vote.bands).filter(isRecord) : [];
  if (
    !finiteNumber(rule.threshold) ||
    !voteBands.length ||
    !voteBands.every(band => finiteNumber(band.score))
  )
    return push(
      "error",
      "presentation_gate_without_scoring",
      "شرط العرض على اللجنة بالنقاط في نسخة بالمخطط القديم يحتاج النقاط المطلوبة للقبول وعامل «نتيجة تصويت اللجنة» بمرحلة اللجنة.",
      "workflowSchema.presentationGate"
    );
  const voteMax = Math.max(...voteBands.map(band => band.score as number));
  if (gate.finalThreshold !== rule.threshold)
    push(
      "error",
      "presentation_gate_threshold_mismatch",
      `الحد النهائي في شرط العرض على اللجنة (${gate.finalThreshold}) يخالف النقاط المطلوبة للقبول في القاعدة (${rule.threshold}).`,
      "workflowSchema.presentationGate.finalThreshold"
    );
  if (gate.maxVoteScore !== voteMax)
    push(
      "error",
      "presentation_gate_vote_mismatch",
      `أقصى نقاط التصويت في شرط العرض على اللجنة (${gate.maxVoteScore}) يخالف أعلى شريحة لعامل التصويت (${voteMax}).`,
      "workflowSchema.presentationGate.maxVoteScore"
    );
}

function validateV1Draft(rule: unknown, config: WorkflowConfig | null, push: Push) {
  if (
    !isRecord(rule) ||
    !Array.isArray(rule.factors) ||
    !(rule.factors as unknown[]).every(isRecord)
  )
    return push(
      "error",
      "rule_schema_invalid",
      "قاعدة المعيار غير مقروءة: تحتاج النقاط المطلوبة للقبول وقائمة عوامل.",
      "ruleSchema"
    );
  const legacy = rule as unknown as EligibilityRuleSchema;
  let error: string | null;
  try {
    error = validatePolicyRule(legacy);
  } catch {
    error = "قاعدة المعيار غير مقروءة: راجع العوامل وشرائحها.";
  }
  if (error) push("error", "v1_rule_invalid", error, "ruleSchema");
  else
    getPolicyQualityWarnings(legacy).forEach((messageAr, index) =>
      push("warning", "band_gap", messageAr, `ruleSchema.factors[${index}]`)
    );
  push(
    "warning",
    "legacy_schema_v1",
    "نسخة بالمخطط القديم الذي يُدخل حدَّي الشريحة كليهما فيها. للنسخ الجديدة استعمل المخطط الجديد: الحد الأدنى للشريحة داخلها والحد الأعلى خارجها.",
    "ruleSchema.schemaVersion"
  );
  v1PresentationGateFindings(rule, config, push);
}

const V2_EFFECT_TYPES: readonly unknown[] = [
  "score",
  "referral",
  "evidence_request",
  "hard_block",
  "decision_required",
];

/** القرارات المعلّقة: كل رمز معلن قائم في السجل غير محسوم، فيُعرض decision_required لا يمنع النشر. يعيد الرموز المعلنة. */
function pendingDecisionFindings(
  rule: Record<string, unknown>,
  registry: PolicyDecisionRegistryView,
  push: Push
): Set<string> {
  const declared = new Set<string>();
  if (rule.pendingDecisions !== undefined && !Array.isArray(rule.pendingDecisions))
    push("error", "rule_schema_invalid", "القرارات المعلّقة قائمة.", "ruleSchema.pendingDecisions");
  listOf(rule.pendingDecisions).forEach((item, index) => {
    const path = `ruleSchema.pendingDecisions[${index}]`;
    const entry = isRecord(item) ? item : {};
    const affects = listOf(entry.affects);
    if (!nonEmpty(entry.code) || !affects.length || !affects.every(nonEmpty))
      return push(
        "error",
        "pending_decision_invalid",
        "كل قرار معلّق يحتاج رمزًا وقائمة بالأجزاء المتأثرة.",
        path
      );
    declared.add(entry.code);
    if (!registry.openDecisionCodes.has(entry.code))
      push(
        "error",
        "decision_code_unregistered",
        `البند «${decisionTitleAr(entry.code)}» غير قائم في سجل القرارات بقرار غير محسوم؛ سجّله، أو طبّق قراره المحسوم في نسخة جديدة.`,
        path,
        entry.code
      );
    else
      push(
        "decision_required",
        "pending_decision",
        `الجزء المتأثر (${(affects as string[]).map(part => affectedPartAr(rule, part)).join("، ")}) لا يُحسب آليًا حتى يُحسم «${decisionTitleAr(entry.code)}» في سجل القرارات.`,
        path,
        entry.code
      );
  });
  return declared;
}

/**
 * الجزء المتأثر بلغة العمل (دليل اللغة): مسار affects الداخلي (مثل conditions.debts.condition.standing.age.calendar) يُعرض باسم عنصره في
 * النسخة. المعرّف قد يحمل نقاطًا، فيُطابَق أطول معرّف يبدأ به المسار. والمسار نفسه باقٍ في path للمدقق.
 */
function affectedPartAr(rule: Record<string, unknown>, part: string): string {
  const named = (section: string, kindAr: string) => {
    if (!part.startsWith(`${section}.`)) return null;
    const rest = part.slice(section.length + 1);
    const match = listOf(rule[section])
      .filter(isRecord)
      .filter(item => nonEmpty(item.id) && (rest === item.id || rest.startsWith(`${item.id}.`)))
      .sort((a, b) => String(b.id).length - String(a.id).length)[0];
    if (!match) return null;
    const tail = rest.slice(String(match.id).length);
    const aspect =
      tail === ".calendar"
        ? " من جهة التقويم"
        : tail === ".referenceDate"
          ? " من جهة التاريخ المرجعي"
          : "";
    return `${kindAr} «${nonEmpty(match.label) ? match.label : "بلا نص"}»${aspect}`;
  };
  // كلمات المسرد المعتمد: «درجة الإلزام» بدل «القوة»، و«الأثر على الطلب» بدل «الاتجاه».
  const general: Readonly<Record<string, string>> = {
    "conditions.strength": "درجة إلزام الشروط",
    "controls.direction": "أثر الضوابط على الطلب",
    "conditions.age": "شرط العمر",
    "conditions.age.calendar": "تقويم شرط العمر",
    "conditions.age.referenceDate": "التاريخ المرجعي لشرط العمر",
  };
  return (
    named("conditions", "الشرط") ??
    named("controls", "الضابط") ??
    named("groups", "المجموعة") ??
    named("factors", "عامل") ??
    general[part] ??
    (part.startsWith("amount")
      ? "المبلغ"
      : part.startsWith("classification")
        ? "التصنيف"
        : "جزء من النسخة")
  );
}

function bandEffectFindings(
  effects: unknown[],
  name: string,
  bandPath: string,
  declared: Set<string>,
  registry: PolicyDecisionRegistryView,
  push: Push
) {
  effects.forEach((raw, index) => {
    const path = `${bandPath}.effects[${index}]`;
    const effect = isRecord(raw) ? raw : {};
    if (!V2_EFFECT_TYPES.includes(effect.type))
      return push("error", "effect_type_invalid", `نوع أثر غير معروف في «${name}».`, path);
    if (effect.type === "score" && (!finiteNumber(effect.points) || effect.points < 0))
      push("error", "effect_points_invalid", `نقاط الشريحة في «${name}» رقم غير سالب.`, path);
    if (effect.type === "hard_block")
      push(
        "error",
        "hard_block_requires_mandatory_condition",
        `المانع في «${name}» لا يصدر إلا من شرط قوته «ملزم»، لا من شريحة.`,
        path
      );
    if (effect.type === "referral" && (!nonEmpty(effect.code) || !nonEmpty(effect.message)))
      push("error", "referral_incomplete", `الإحالة في «${name}» تحتاج رمزًا ورسالة عربية.`, path);
    if (
      effect.type === "evidence_request" &&
      (!nonEmpty(effect.evidenceType) || !nonEmpty(effect.message))
    )
      push(
        "error",
        "evidence_request_incomplete",
        `طلب الدليل في «${name}» يحتاج نوع الدليل ورسالة عربية.`,
        path
      );
    if (effect.type === "decision_required") {
      if (!nonEmpty(effect.code))
        push(
          "error",
          "decision_code_missing",
          `القرار المطلوب في «${name}» يحتاج رمزه في السجل.`,
          path
        );
      else if (!declared.has(effect.code))
        push(
          "error",
          "decision_code_undeclared",
          `البند «${decisionTitleAr(effect.code)}» في «${name}» غير معلن في القرارات المعلّقة للنسخة.`,
          path,
          effect.code
        );
      else if (!registry.openDecisionCodes.has(effect.code))
        push(
          "error",
          "decision_code_unregistered",
          `البند «${decisionTitleAr(effect.code)}» غير قائم في سجل القرارات بقرار غير محسوم.`,
          path,
          effect.code
        );
    }
  });
}

/** تداخل نصف المفتوح خطأ، والفجوة المتصلة تحذير (القيمة فيها تُحال)، وطرفا المجال من valueSchema.min أو 0 إلى ∞ أو valueSchema.max، والحقل المالي بدقة معلنة. */
function numericBandFindings(
  factor: FactorV2,
  name: string,
  bands: BandV2[],
  path: string,
  push: Push,
  money: boolean
) {
  const ordered = [...bands].sort(compareHalfOpenStarts);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (halfOpenRangesOverlap(previous, current))
      push(
        "error",
        "bands_overlap",
        `تداخل بين «${previous.label}» (${describeHalfOpenRange(previous)}) و«${current.label}» (${describeHalfOpenRange(current)}) في «${name}».`,
        `${path}.bands`
      );
    else if (continuousGap(previous, current))
      push(
        "warning",
        "bands_gap",
        `فجوة بين «${previous.label}» (${describeHalfOpenRange(previous)}) و«${current.label}» (${describeHalfOpenRange(current)}) في «${name}»: القيم فيها تُحال بلا نقاط، فاجعلها مقصودة بإحالة مسماة.`,
        `${path}.bands`
      );
  }
  const domainMin = factor.valueSchema?.min ?? 0;
  const domainMax = factor.valueSchema?.max;
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first.min !== undefined && first.min > domainMin)
    push(
      "error",
      "domain_start_uncovered",
      `الشرائح في «${name}» تبدأ من ${first.min} لا من ${domainMin}؛ القيم الأدنى بلا أثر منشور. أضف شريحة صريحة بأثرها.`,
      `${path}.bands`
    );
  if (last.max !== undefined && (domainMax === undefined || last.max < domainMax))
    push(
      "error",
      "domain_end_uncovered",
      `الشرائح في «${name}» تنتهي عند ${last.max} دون ∞ أو الحد الأعلى المعلن للحقل.`,
      `${path}.bands`
    );
  // المالية من المفهوم لا من وحدة السؤال وحدها، فمسودة تُرسل مباشرة بسؤال مربوط بالدخل بلا valueSchema تُرفض كذلك.
  if (money && !Number.isInteger(factor.valueSchema?.precision))
    push(
      "error",
      "money_precision_missing",
      `الحقل المالي «${name}» يحتاج دقة معلنة (عدد الخانات العشرية) حتى تُرمَّز شرائح الكسور بلا فجوة.`,
      `${path}.valueSchema.precision`
    );
}

/** عامل التصويت: اختيار بمرحلة اللجنة بالفئات الثلاث ونقاطها المعتمدة 25 و12 و0. */
function voteFactorFindings(factor: FactorV2, name: string, path: string, push: Push) {
  if (factor.kind !== "select" || factor.stage !== "committee")
    push("error", "vote_factor_invalid", `عامل التصويت «${name}» اختيار بمرحلة اللجنة.`, path);
  const expected: Record<string, number> = { ...VOTE_SCORE_MAPPING };
  const bands = listOf(factor.bands).filter(isRecord);
  const ok =
    bands.length === 3 &&
    bands.every(
      band =>
        nonEmpty(band.equals) &&
        band.equals in expected &&
        listOf(band.effects).length === 1 &&
        effectPoints(band.effects) === expected[band.equals] &&
        isRecord(listOf(band.effects)[0]) &&
        (listOf(band.effects)[0] as Record<string, unknown>).type === "score"
    );
  if (!ok)
    push(
      "error",
      "vote_factor_mapping_invalid",
      `شرائح عامل التصويت «${name}» هي الإجماع 20 والأغلبية 10 والأقلية 0.`,
      `${path}.bands`
    );
}

/** يفحص عاملًا واحدًا في v2 ويعيد أعلى نقاط شرائحه. */
function factorFindings(
  raw: unknown,
  index: number,
  context: {
    voteFactorId: string | null;
    ids: Set<string>;
    declared: Set<string>;
    registry: PolicyDecisionRegistryView;
    push: Push;
  }
): number {
  const { push } = context;
  const path = `ruleSchema.factors[${index}]`;
  const factor = (isRecord(raw) ? raw : {}) as Record<string, unknown>;
  const name = nonEmpty(factor.label) ? factor.label : `العامل ${index + 1}`;
  if (!nonEmpty(factor.id) || !nonEmpty(factor.fieldId) || !nonEmpty(factor.label)) {
    push("error", "factor_identity_missing", "كل عامل يحتاج معرّفًا واسمًا وحقلًا واضحًا.", path);
    return 0;
  }
  if (context.ids.has(factor.id) || context.ids.has(factor.fieldId))
    push("error", "factor_duplicate", `تكرر معرّف العامل أو حقله في «${name}».`, path);
  context.ids.add(factor.id);
  context.ids.add(factor.fieldId);
  if ("weight" in factor)
    push(
      "error",
      "weight_not_supported",
      `العامل «${name}» يحمل وزنًا: النقاط تؤخذ من الجدول مباشرة مرة واحدة، ولا يُخلط أسلوب الوزن بالنقاط المباشرة.`,
      `${path}.weight`
    );
  if (!["applicant", "review", "committee"].includes(factor.stage as string))
    push("error", "factor_stage_invalid", `حدد مسؤول المعلومة في «${name}».`, `${path}.stage`);
  if (factor.stage === "committee" && factor.id !== context.voteFactorId)
    push(
      "error",
      "committee_factor_not_vote",
      `«${name}» بمرحلة اللجنة وليس عامل التصويت المعلن؛ بطاقة القرار تسجل نتيجة تصويت اللجنة فقط.`,
      `${path}.stage`
    );
  if (factor.kind !== "numeric_band" && factor.kind !== "select")
    push(
      "error",
      "factor_kind_not_enabled",
      `نوع العامل «${String(factor.kind)}» في «${name}» لا يقرؤه المحرك في هذا الإصدار.`,
      `${path}.kind`
    );
  if (factor.matchPolicy !== undefined && factor.matchPolicy !== "unique")
    push(
      "error",
      "match_policy_not_unique",
      `نمط المطابقة في «${name}» «قراءة واحدة لكل قيمة» وحده في المخطط الجديد.`,
      `${path}.matchPolicy`
    );
  // النص المساعد للعرض وحده (PolicyQuestion)، عربي بلا حرف لاتيني (يُعرض كما هو)، وحتى 500 حرف.
  if (
    factor.helpAr !== undefined &&
    (typeof factor.helpAr !== "string" ||
      factor.helpAr.length > 500 ||
      /[A-Za-z]/.test(factor.helpAr))
  )
    push(
      "error",
      "factor_help_invalid",
      `النص المساعد في «${name}» نص عربي حتى 500 حرف بلا حروف لاتينية.`,
      `${path}.helpAr`
    );
  const bands = listOf(factor.bands);
  if (!bands.length) {
    push("error", "factor_bands_missing", `«${name}» بلا شرائح أو إجابات.`, `${path}.bands`);
    return 0;
  }
  const numericBands: BandV2[] = [];
  const choices = new Set<string>();
  let maximum = 0;
  bands.forEach((rawBand, bandIndex) => {
    const bandPath = `${path}.bands[${bandIndex}]`;
    const band = (isRecord(rawBand) ? rawBand : {}) as Record<string, unknown>;
    const label = nonEmpty(band.label) ? band.label : "";
    if (!nonEmpty(band.id) || !nonEmpty(band.label) || !nonEmpty(band.sourceText))
      push(
        "error",
        "band_identity_missing",
        `كل شريحة في «${name}» تحتاج معرّفًا واسمًا ونص المصدر الحرفي.`,
        bandPath
      );
    const effects = listOf(band.effects);
    if (!effects.length)
      push(
        "error",
        "band_effects_missing",
        `حدد أثر الشريحة «${label}» في «${name}»: نقاط أو إحالة أو طلب دليل أو قرار مطلوب.`,
        `${bandPath}.effects`
      );
    bandEffectFindings(effects, name, bandPath, context.declared, context.registry, push);
    maximum = Math.max(maximum, effectPoints(effects));
    if (factor.kind === "select") {
      if (!nonEmpty(band.equals))
        push("error", "choice_value_missing", `كل إجابة في «${name}» تحتاج قيمة اختيار.`, bandPath);
      else if (choices.has(band.equals))
        push("error", "choice_duplicate", `تكررت الإجابة «${band.equals}» في «${name}».`, bandPath);
      else choices.add(band.equals);
      if (band.min !== undefined || band.max !== undefined)
        push(
          "error",
          "choice_has_range",
          `الإجابة «${label}» اختيار لا نطاق؛ أزل الحدين.`,
          bandPath
        );
    } else if (factor.kind === "numeric_band") {
      if (
        (band.min !== undefined && !finiteNumber(band.min)) ||
        (band.max !== undefined && !finiteNumber(band.max)) ||
        (band.min === undefined && band.max === undefined)
      )
        push(
          "error",
          "band_bounds_invalid",
          `حدا الشريحة «${label}» في «${name}» رقمان، وأحدهما على الأقل معرّف.`,
          bandPath
        );
      else if (isEmptyHalfOpenRange(band as HalfOpenRange))
        push(
          "error",
          "band_empty",
          `الشريحة «${label}» في «${name}» فارغة: الحد الأدنى يجب أن يقل عن الأعلى.`,
          bandPath
        );
      else numericBands.push(band as unknown as BandV2);
    }
  });
  if (factor.kind === "numeric_band" && numericBands.length)
    numericBandFindings(
      factor as unknown as FactorV2,
      name,
      numericBands,
      path,
      push,
      isMoneyFactor(
        factor as { fieldId?: unknown; valueSchema?: { unit?: unknown } | null },
        context.registry
      )
    );
  if (factor.id === context.voteFactorId)
    voteFactorFindings(factor as unknown as FactorV2, name, path, push);
  return maximum;
}

/** أسماء الحقول القائمة بالعربية لرسالة «الحقل … قائمة». */
const LIST_FIELDS_AR: Readonly<Record<string, string>> = {
  conditions: "الشروط",
  controls: "الضوابط",
  groups: "المجموعات",
  guidance: "الإرشادات",
  dictionaryMappings: "ربط مفاهيم القاموس",
};

function validateV2Draft(
  rule: Record<string, unknown>,
  config: WorkflowConfig | null,
  registry: PolicyDecisionRegistryView,
  push: Push,
  fieldSchema: unknown
) {
  if (rule.boundaryConvention !== "lower_inclusive_upper_exclusive")
    push(
      "error",
      "boundary_convention_invalid",
      "اصطلاح الحدود في المخطط الجديد «الأدنى شامل والأعلى غير شامل» ويُعلن في النسخة.",
      "ruleSchema.boundaryConvention"
    );
  const pattern = rule.assessmentPattern;
  const isScore = pattern === "score_threshold";
  if (!(ASSESSMENT_PATTERNS as readonly unknown[]).includes(pattern))
    push(
      "error",
      "assessment_pattern_invalid",
      "حدد نمط التقييم: نقاط، أو شروط وضوابط ولجنة، أو جدول أهلية، أو بنود جزئية.",
      "ruleSchema.assessmentPattern"
    );
  if (pattern === "eligibility_table" || pattern === "items_partial")
    push(
      "error",
      "assessment_pattern_not_enabled",
      "نمط التقييم هذا لا يُنفَّذ في هذا الإصدار، فلا تُنشر نسخة لا يقرؤها المحرك.",
      "ruleSchema.assessmentPattern"
    );
  if (pattern === "conditions_controls_committee")
    push(
      "warning",
      "conditions_by_human",
      "نمط الشروط والضوابط لا ينتج أهلية آلية أبدًا: تُعرض الشروط والضوابط على الدراسة البشرية واللجنة، ولا عدد «نعم» يوجب القبول.",
      "ruleSchema.assessmentPattern"
    );
  // الشروط والضوابط ومجموعاتها يقرؤها المحرك فلا تُرفض، والتدقيق بقواعدها في policyValidationV2.ts.
  for (const key of ["conditions", "controls", "groups", "guidance", "dictionaryMappings"]) {
    if (rule[key] !== undefined && !Array.isArray(rule[key]))
      push(
        "error",
        "rule_schema_invalid",
        `الحقل «${LIST_FIELDS_AR[key] ?? key}» قائمة.`,
        `ruleSchema.${key}`
      );
  }
  validateConditionsV2(rule as unknown as RuleSchemaV2, fieldSchema, registry).forEach(finding =>
    push(finding.severity, finding.code, finding.messageAr, finding.path, finding.decisionCode)
  );
  // تُفحص الجداول المضمّنة ومعاملات المبلغ (tables.ts).
  tableFindings(rule as unknown as RuleSchemaV2).forEach(finding =>
    push(finding.severity, finding.code, finding.messageAr, finding.path)
  );
  const declared = pendingDecisionFindings(rule, registry, push);
  if (!Array.isArray(rule.factors))
    return push(
      "error",
      "rule_schema_invalid",
      "قائمة العوامل مطلوبة (ولو فارغة لنمط غير النقاط).",
      "ruleSchema.factors"
    );
  const factors = rule.factors as unknown[];
  const scoring = isRecord(rule.scoring) ? rule.scoring : null;
  if (!isScore && rule.scoring !== undefined)
    push(
      "error",
      "scoring_outside_score_pattern",
      "النقاط المطلوبة للقبول لنمط النقاط وحده؛ لا تخلط نمطين في نسخة واحدة، فلا يُخترع في نمط الشروط والضوابط حد قبول رقمي.",
      "ruleSchema.scoring"
    );
  if (isScore && (!scoring || !finiteNumber(scoring.threshold) || scoring.threshold < 0))
    push(
      "error",
      "score_threshold_missing",
      "نمط النقاط يحتاج تحديد النقاط المطلوبة للقبول برقم غير سالب.",
      "ruleSchema.scoring.threshold"
    );
  if (isScore && !factors.length)
    push(
      "error",
      "score_factors_missing",
      "نمط النقاط يحتاج عاملًا واحدًا على الأقل.",
      "ruleSchema.factors"
    );
  const voteFactorId = scoring && nonEmpty(scoring.voteFactorId) ? scoring.voteFactorId : null;
  const ids = new Set<string>();
  const fieldIds = new Set<string>();
  let maximumTotal = 0;
  let voteMax = 0;
  factors.forEach((raw, index) => {
    const maximum = factorFindings(raw, index, { voteFactorId, ids, declared, registry, push });
    maximumTotal += maximum;
    if (isRecord(raw) && raw.id === voteFactorId) voteMax = maximum;
    if (isRecord(raw) && nonEmpty(raw.fieldId)) fieldIds.add(raw.fieldId);
  });
  if (isScore && scoring && finiteNumber(scoring.threshold) && scoring.threshold > maximumTotal)
    push(
      "error",
      "threshold_unreachable",
      `النقاط المطلوبة للقبول (${scoring.threshold}) أعلى من أعلى نتيجة ممكنة (${maximumTotal}).`,
      "ruleSchema.scoring.threshold"
    );
  // المقام الثابت المعلن. لا يُفرض على نمط لا يعلنه (ولا على المنتجات بلا نقاط)، ومع إعلانه يساويه مجموع أقصى النقاط
  // وإلا تغيّر معنى الحد (65 من 100) وبوابة العرض (40 قبل التصويت) صامتين.
  if (isScore && scoring && scoring.scaleMax !== undefined) {
    if (!finiteNumber(scoring.scaleMax) || scoring.scaleMax <= 0)
      push(
        "error",
        "score_scale_invalid",
        "الدرجة الكاملة رقم موجب، مثل 100.",
        "ruleSchema.scoring.scaleMax"
      );
    else if (maximumTotal !== scoring.scaleMax)
      push(
        "error",
        "score_scale_mismatch",
        `مجموع أعلى نقاط العوامل (${maximumTotal}) يخالف الدرجة الكاملة المعلنة (${scoring.scaleMax})؛ فيتغير معنى النقاط المطلوبة للقبول (${String(scoring.threshold)}) وشرط العرض على اللجنة. صحّح النقاط أو الدرجة الكاملة قبل النشر.`,
        "ruleSchema.scoring.scaleMax"
      );
  }
  if (voteFactorId && !ids.has(voteFactorId))
    push(
      "error",
      "vote_factor_missing",
      `عامل التصويت المعلن «${voteFactorId}» غير موجود.`,
      "ruleSchema.scoring.voteFactorId"
    );
  if (config) {
    if (voteFactorId && !config.voting.scoreMapping)
      push(
        "error",
        "vote_score_mapping_missing",
        "عامل تصويت بالنقاط يحتاج في سياسة التصويت ربط نتيجة الجولة بنقاطها، فتتطابق فئة الجولة مع القرار.",
        "workflowSchema.voting.scoreMapping"
      );
    if (!voteFactorId && config.voting.scoreMapping)
      push(
        "error",
        "vote_factor_missing",
        "سياسة التصويت بالنقاط تحتاج نمط النقاط وعامل تصويت معلنًا في إعداد النقاط.",
        "ruleSchema.scoring.voteFactorId"
      );
    const gate = config.presentationGate;
    if (gate.mode === "score_reachable") {
      if (!isScore || !voteFactorId)
        push(
          "error",
          "presentation_gate_without_scoring",
          "شرط العرض على اللجنة بالنقاط يحتاج نمط النقاط وعامل تصويت.",
          "workflowSchema.presentationGate"
        );
      else {
        if (scoring && gate.finalThreshold !== scoring.threshold)
          push(
            "error",
            "presentation_gate_threshold_mismatch",
            `الحد النهائي في شرط العرض على اللجنة (${gate.finalThreshold}) يخالف النقاط المطلوبة للقبول في القاعدة (${String(scoring.threshold)}).`,
            "workflowSchema.presentationGate.finalThreshold"
          );
        if (gate.maxVoteScore !== voteMax)
          push(
            "error",
            "presentation_gate_vote_mismatch",
            `أقصى نقاط التصويت في شرط العرض على اللجنة (${gate.maxVoteScore}) يخالف أعلى شريحة لعامل التصويت (${voteMax}).`,
            "workflowSchema.presentationGate.maxVoteScore"
          );
      }
    }
  }
  listOf(rule.exceptions).forEach((raw, index) => {
    const path = `ruleSchema.exceptions[${index}]`;
    const exception = (isRecord(raw) ? raw : {}) as Partial<ExceptionRule>;
    if (!nonEmpty(exception.id) || !nonEmpty(exception.label) || !nonEmpty(exception.explanation))
      push("error", "exception_incomplete", "كل سبب إحالة يحتاج اسمًا وشرحًا واضحًا.", path);
    else if (!nonEmpty(exception.fieldId) || !fieldIds.has(exception.fieldId))
      push(
        "error",
        "exception_field_missing",
        `سبب الإحالة «${exception.label}» مرتبط بحقل غير موجود.`,
        path
      );
    else if (!["gt", "lt", "equals"].includes(exception.operator as string))
      push(
        "error",
        "exception_operator_invalid",
        `اختر طريقة صحيحة لتفعيل سبب الإحالة «${exception.label}».`,
        path
      );
  });
  if (!nonEmpty(rule.publicDecisionNote))
    push(
      "warning",
      "public_note_missing",
      "لا توجد ملاحظة عامة تشرح أن النتيجة قراءة أولية.",
      "ruleSchema.publicDecisionNote"
    );
}

const FIELD_ISSUE_AR: Partial<Record<SchemaIssueCode, string>> = {
  show_when_unknown_field: "شرط الإظهار يشير إلى سؤال غير موجود.",
  show_when_forward_reference: "شرط الإظهار يجب أن يشير إلى سؤال سابق فقط.",
  derivation_invalid: "الاشتقاق يحتاج مصدرًا سابقًا وتقويمًا ومرجعًا معلنين صراحةً.",
  item_other_unsupported: "خيار «أخرى» غير مدعوم في حقول الصف.",
  numeric_bounds_invalid: "حدود السؤال الرقمية غير صالحة.",
  options_missing: "سؤال الاختيار بلا خيارات معلنة.",
};
const NUMERIC_ANSWER_TYPES: readonly AnswerType[] = ["integer", "money", "percent", "derived"];

/**
 * نتائج نموذج الحقول (كلها، لا أولها). الأخطاء البنيوية stage=save؛ وما هو غير مكتمل بطبيعة البناء (خيارات لم تُكتب بعد)
 * خطأ stage=publish: يُحفظ في المسودة ويمنعه النشر. الحقل المربوط بقاموس قد يأتي بخياراته منه فلا يُحكم عليه هنا.
 */
export function fieldSchemaFindings(fieldSchema: unknown, rule: unknown): PolicyFinding[] {
  const out: PolicyFinding[] = [];
  if (!isRecord(fieldSchema) || !Array.isArray(fieldSchema.fields)) return out;
  const fields = fieldSchema.fields.filter(
    (field): field is ProgramField => isRecord(field) && nonEmpty(field.id)
  );
  const step: PolicyFindingStep = "questions";
  const emit = (
    severity: PolicyFinding["severity"],
    code: string,
    messageAr: string,
    path: string,
    stage: "save" | "publish" = "save",
    at: PolicyFindingStep = step
  ) => {
    out.push({ severity, code, messageAr, path, stage, step: at });
  };
  const labelOf = (field: ProgramField) =>
    nonEmpty(field.label) ? `«${field.label}»` : `«${field.id}»`;
  const byId = new Map(fields.map(field => [field.id, field] as const));
  const known = (type: unknown): boolean =>
    (ANSWER_TYPES as readonly string[]).includes(type as string);
  const usable: ProgramField[] = [];
  fields.forEach((field, index) => {
    const path = `fieldSchema.fields[${index}]`;
    if (field.answerType !== undefined && !known(field.answerType))
      emit(
        "error",
        "field_answer_type_unknown",
        `نوع الإجابة (${String(field.answerType)}) في سؤال ${labelOf(field)} غير معروف.`,
        `${path}.answerType`
      );
    else usable.push(field);
  });
  for (const issue of validateProgramFieldSchema({
    traceabilityVersion: 1,
    fields: usable,
    requiredDocuments: [],
  })) {
    const field = byId.get(issue.fieldId.split(".")[0]);
    const index = field ? fields.indexOf(field) : -1;
    const path = index >= 0 ? `fieldSchema.fields[${index}]` : "fieldSchema.fields";
    const name = field ? labelOf(field) : `«${issue.fieldId}»`;
    if (issue.code === "options_missing") {
      // حقل قديم بـkind فقط أو مربوط بقاموس: خياراته من القاموس (dictionaryFindings)؛ لا يُحكم عليه هنا.
      if (
        field &&
        issue.fieldId === field.id &&
        (nonEmpty(field.dictionaryKey) || field.answerType === undefined)
      )
        continue;
      emit(
        "error",
        "field_options_missing",
        `سؤال الاختيار ${name} بلا خيارات؛ أضف خيارًا واحدًا على الأقل قبل النشر.`,
        `${path}.options`,
        "publish"
      );
    } else if (
      issue.code === "show_when_unknown_field" ||
      issue.code === "show_when_forward_reference"
    ) {
      emit(
        "error",
        `field_${issue.code}`,
        `${FIELD_ISSUE_AR[issue.code]} (${name})`,
        `${path}.showWhen`
      );
    } else if (issue.code === "derivation_invalid") {
      emit(
        "error",
        "field_derivation_invalid",
        `${FIELD_ISSUE_AR.derivation_invalid} (${name})`,
        `${path}.derive`
      );
    } else if (issue.code === "item_other_unsupported") {
      emit(
        "error",
        "field_item_other_unsupported",
        `${FIELD_ISSUE_AR.item_other_unsupported} (${name})`,
        `${path}.itemFields`
      );
    } else if (issue.code === "numeric_bounds_invalid") {
      emit(
        "error",
        "field_numeric_bounds_invalid",
        `${FIELD_ISSUE_AR.numeric_bounds_invalid} (${name})`,
        path
      );
    } else {
      // بقية رموز validateProgramFieldSchema (معرّف مكرر/غير آمن/محجوز، showWhen لغير المتقدم، maxItems، حقول الصف...): normalizeAnswers
      // يرفض كل تقديم (schema_invalid) عند أي منها، فلا يجوز أن يمر برنامج بها؛ تُظهر كلها خطأً حافظًا بنص المشكلة نفسها.
      emit("error", `field_${issue.code}`, `${issue.messageAr} (${name})`, path);
    }
  }
  if (isRecord(rule))
    listOf(rule.factors).forEach((factor, index) => {
      if (!isRecord(factor) || !nonEmpty(factor.fieldId) || factor.stage === "committee") return;
      const field = byId.get(factor.fieldId);
      if (!field || !known(field.answerType ?? "text")) return;
      const type = answerTypeOf(field);
      const bad =
        (factor.kind === "numeric_band" && !NUMERIC_ANSWER_TYPES.includes(type)) ||
        (factor.kind === "select" && type !== "single_choice");
      if (bad)
        emit(
          "error",
          "factor_field_type_incompatible",
          `عامل «${nonEmpty(factor.label) ? factor.label : factor.id}» (${factor.kind === "select" ? "اختيار" : "نطاق رقمي"}) مربوط بسؤال ${labelOf(field)} من نوع لا يناسبه.`,
          `ruleSchema.factors[${index}].fieldId`,
          "save",
          "decision"
        );
    });
  return out;
}

/**
 * المدقق الثلاثي لمسودة (criteria.validateDraft وcriteria.publish). v1 (بلا schemaVersion): validatePolicyRule كما هو خطأً، والفجوات
 * تحذيرًا، وتحذير «قالب v1 قديم»، وبوابة مطابقة للقاعدة. v2: قواعد الشروط والضوابط. وفي الحالين: workflowConfigIssues وvotePolicyIssues أخطاء.
 * ترتيب النتائج ثابت (ترتيب الفحص)، ولا يرمي لمدخل مشوّه: يعيده error.
 */
export function validatePolicyDraft(
  version: { ruleSchema: unknown; fieldSchema: unknown; workflowSchema: unknown },
  registry: PolicyDecisionRegistryView
): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const push: Push = (severity, code, messageAr, path, decisionCode) => {
    findings.push({ severity, code, messageAr, path, ...(decisionCode ? { decisionCode } : {}) });
  };
  const config = workflowFindings(version.workflowSchema, push);
  const schemaVersion = isRecord(version.ruleSchema) ? version.ruleSchema.schemaVersion : undefined;
  if (schemaVersion === undefined || schemaVersion === null || schemaVersion === 1)
    validateV1Draft(version.ruleSchema, config, push);
  else if (schemaVersion === 2)
    validateV2Draft(
      version.ruleSchema as Record<string, unknown>,
      config,
      registry,
      push,
      version.fieldSchema
    );
  else
    push(
      "error",
      "schema_version_unknown",
      `إصدار مخطط القاعدة (${String(schemaVersion)}) غير معروف للمحرك.`,
      "ruleSchema.schemaVersion"
    );
  findings.push(...fieldSchemaFindings(version.fieldSchema, version.ruleSchema));
  // حد النقاط الغائب وغياب العوامل حالتان غير مكتملتين بطبيعة البناء (قالب يؤجل الحد، ومعالج لم يبلغ خطوة القرار بعد): تُحفظان في المسودة ويمنعهما النشر.
  for (const finding of findings)
    if (finding.code === "score_threshold_missing" || finding.code === "score_factors_missing") {
      finding.stage = "publish";
      finding.step = "decision";
    }
  const fields = isRecord(version.fieldSchema) ? listOf(version.fieldSchema.fields) : [];
  const declaredFields = new Set<string>();
  fields.forEach(field => {
    if (isRecord(field) && nonEmpty(field.id)) declaredFields.add(field.id);
  });
  if (fields.length && isRecord(version.ruleSchema))
    listOf(version.ruleSchema.factors).forEach((factor, index) => {
      if (
        isRecord(factor) &&
        nonEmpty(factor.fieldId) &&
        factor.stage !== "committee" &&
        !declaredFields.has(factor.fieldId)
      )
        push(
          "warning",
          "factor_field_undeclared",
          `حقل العامل «${factor.fieldId}» غير معلن في نموذج الحقول؛ لن يُطلب من المتقدم أو الباحث.`,
          `ruleSchema.factors[${index}].fieldId`
        );
    });
  return findings;
}
