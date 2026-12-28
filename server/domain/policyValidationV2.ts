/**
 * مدقق v2 لِلغة الشروط والضوابط ومجموعاتها وتوجيهات المداولة وجدول الربط.
 * يستدعيه validatePolicyDraft (policyValidation.ts) لكل مسودة v2 لأن المحرك يقرأ الشروط،
 * فلا يُرفض بـ «conditions_not_enabled». دالة نقية: لا ترمي لمدخل مشوّه (تعيده error)، وترتيب النتائج ترتيب الفحص.
 *
 * التصنيف الثلاثي: error يمنع النشر، وdecision_required لا يمنعه إن أعلنته النسخة في pendingDecisions ووُجد رمزه مفتوحًا في السجل
 * وwarning قابل للتفسير. لا قيمة لقرار مفتوح يختارها محرر ولا مسار: التقويم الصريح والتاريخ المرجعي الصريح ممنوعان ما دام بندهما مفتوحًا.
 * وخيارات الحقول المربوطة غير المغطاة في fieldSchema لـ dictionaryFindings؛ وهنا صفوف ruleSchema.dictionaryMappings التي يقرؤها المحرك.
 */
import {
  AGE_BASES,
  CALENDAR_DECISION_CODE,
  CALENDARS,
  DIRECTIONS,
  EMPTY_GROUP_POLICIES,
  GROUP_MODES,
  GUIDANCE_TASK_TYPES,
  REFERENCE_BASES,
  REFERENCE_DATE_DECISION_CODE,
  STRENGTH_SPECIALS_DECISION_CODE,
  WHEN_FALSE_EFFECTS,
  WHEN_UNKNOWN_EFFECTS,
  strengthMayBlock,
} from "@shared/rules/conditionsV2";
import { decisionTitleAr } from "@shared/decisionTitles";
import { conceptDecisionCode, isOtherOption } from "@shared/rules/dictionaryV2";
import { conditionProgramStrengthDecisionFields } from "@shared/fixtures/programs/conditionPrograms";
import { FIELD_SUBJECTS, STRENGTHS, type PolicyFinding } from "@shared/workflow/versioning";
import type { RuleSchemaV2 } from "../rulesEngine";

type Push = (
  severity: PolicyFinding["severity"],
  code: string,
  messageAr: string,
  path: string,
  decisionCode?: string
) => void;
type Registry = { openDecisionCodes: ReadonlySet<string> };
type Context = {
  push: Push;
  registry: Registry;
  declared: ReadonlySet<string>;
  pendingItems: ReadonlySet<string>;
  factKeys: Array<{ key: string; path: string }>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const oneOf = (values: readonly string[], value: unknown): boolean =>
  typeof value === "string" && values.includes(value);
const hasKey = (record: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key);

/** شرط الانطباق صالح بنيويًا (عمق محدود حتى لا يدور مدخل مشوّه). */
function predicateValid(raw: unknown, depth = 0): boolean {
  if (!isRecord(raw) || depth > 12) return false;
  switch (raw.op) {
    case "equals":
      return (
        nonEmpty(raw.factKey) &&
        (typeof raw.value === "string" ||
          typeof raw.value === "boolean" ||
          (typeof raw.value === "number" && Number.isFinite(raw.value)))
      );
    case "in":
      return (
        nonEmpty(raw.factKey) &&
        Array.isArray(raw.values) &&
        raw.values.length > 0 &&
        raw.values.every(
          value =>
            typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
        )
      );
    case "item_type":
      return (
        Array.isArray(raw.itemTypes) && raw.itemTypes.length > 0 && raw.itemTypes.every(nonEmpty)
      );
    case "all":
    case "any":
      return (
        Array.isArray(raw.predicates) &&
        raw.predicates.length > 0 &&
        raw.predicates.every(item => predicateValid(item, depth + 1))
      );
    case "not":
      return predicateValid(raw.predicate, depth + 1);
    default:
      return false;
  }
}
function predicateFactKeys(raw: unknown, path: string, out: Context["factKeys"], depth = 0) {
  if (!isRecord(raw) || depth > 12) return;
  if ((raw.op === "equals" || raw.op === "in") && nonEmpty(raw.factKey))
    out.push({ key: raw.factKey, path: `${path}.factKey` });
  listOf(raw.predicates).forEach((item, index) =>
    predicateFactKeys(item, `${path}.predicates[${index}]`, out, depth + 1)
  );
  if (raw.op === "not") predicateFactKeys(raw.predicate, `${path}.predicate`, out, depth + 1);
}

/** رمز قرار يعلّق جزءًا من شرط: معلن وقائم مفتوحًا = decision_required، وإلا error (كما bandEffectFindings في policyValidation.ts). */
function decisionFinding(
  code: string,
  code_: "calendar_undecided" | "reference_date_undecided",
  messageAr: string,
  path: string,
  ctx: Context
) {
  if (!ctx.declared.has(code))
    return ctx.push(
      "error",
      "decision_code_undeclared",
      `البند «${decisionTitleAr(code)}» غير معلن في القرارات المعلّقة لهذه النسخة، وأحد شروطها يتوقف عليه.`,
      path,
      code
    );
  if (!ctx.registry.openDecisionCodes.has(code))
    return ctx.push(
      "error",
      "decision_code_unregistered",
      `البند «${decisionTitleAr(code)}» غير قائم في سجل القرارات بقرار غير محسوم؛ طبّق قراره المحسوم صراحة في النسخة.`,
      path,
      code
    );
  ctx.push("decision_required", code_, messageAr, path, code);
}

/** تقييم شرط أو ضابط. itemId لمعرفة القرار المعلّق على البند نفسه ("conditions.{id}" أو "controls.{id}"). */
function evaluationFindings(
  raw: unknown,
  name: string,
  path: string,
  itemKey: string,
  ctx: Context
) {
  const { push } = ctx;
  if (!isRecord(raw) || !oneOf(["fact_boolean", "date_compare", "human_judgment"], raw.kind))
    return push(
      "error",
      "evaluation_kind_invalid",
      `حدد طريقة تقييم «${name}»: حقيقة نعم/لا، أو مقارنة تاريخين، أو حكم بشري.`,
      path
    );
  if (hasKey(raw, "scopeRefId"))
    push(
      "error",
      "scope_ref_not_supported",
      `«${name}» يحمل مرجعًا لفرد أو بند (scopeRefId)، وتقييم الشروط على فرد أو بند بعينه غير مدعوم بعد؛ يُقيَّم الشرط على موضوعه دون مرجع.`,
      `${path}.scopeRefId`
    );
  if (raw.kind === "fact_boolean") {
    if (!nonEmpty(raw.factKey))
      return push(
        "error",
        "fact_key_missing",
        `«${name}» يحتاج مفتاح الحقيقة التي يقرؤها.`,
        `${path}.factKey`
      );
    ctx.factKeys.push({ key: raw.factKey, path: `${path}.factKey` });
    return;
  }
  if (raw.kind === "human_judgment") {
    if (!nonEmpty(raw.judgmentKey))
      push(
        "error",
        "judgment_key_missing",
        `الحكم البشري في «${name}» يحتاج مفتاحًا.`,
        `${path}.judgmentKey`
      );
    if (typeof raw.requiresEvidence !== "boolean")
      push(
        "error",
        "judgment_requires_evidence_invalid",
        `حدد هل يشترط الحكم في «${name}» دليلًا.`,
        `${path}.requiresEvidence`
      );
    if (!nonEmpty(raw.guidanceSourceKey))
      push(
        "error",
        "judgment_guidance_missing",
        `الحكم البشري في «${name}» يحتاج مفتاح التفسير المعتمد الذي يسترشد به الموظف.`,
        `${path}.guidanceSourceKey`
      );
    return;
  }
  // date_compare
  if (!nonEmpty(raw.fromFact) || !nonEmpty(raw.toFact))
    return push(
      "error",
      "date_compare_invalid",
      `مقارنة التاريخين في «${name}» تحتاج حقيقة البداية وتاريخ المقارنة.`,
      path
    );
  ctx.factKeys.push({ key: raw.fromFact, path: `${path}.fromFact` });
  const toReference = raw.toFact === "reference_date";
  if (!toReference) ctx.factKeys.push({ key: raw.toFact, path: `${path}.toFact` });
  const minYears = raw.minYears;
  if (
    minYears !== undefined &&
    (typeof minYears !== "number" || !Number.isInteger(minYears) || minYears < 0)
  )
    push(
      "error",
      "date_compare_invalid",
      `المدة في «${name}» عدد سنوات صحيح غير سالب.`,
      `${path}.minYears`
    );
  else if (minYears === undefined && toReference && !ctx.pendingItems.has(itemKey))
    push(
      "error",
      "date_compare_duration_missing",
      `«${name}» يقارن إلى التاريخ المرجعي بلا مدة؛ المدة الفارغة «(...)» قرار مطلوب يُعلن على الشرط نفسه في pendingDecisions، لا مقارنة ضمنية.`,
      `${path}.minYears`
    );
  if (!oneOf(AGE_BASES, raw.ageBasis))
    push(
      "error",
      "age_basis_invalid",
      `أساس العمر في «${name}» السنوات المكتملة (completed_years).`,
      `${path}.ageBasis`
    );
  if (!oneOf(CALENDARS, raw.calendar))
    push(
      "error",
      "calendar_invalid",
      `التقويم في «${name}» ميلادي أو هجري (أم القرى) أو غير محسوم.`,
      `${path}.calendar`
    );
  else if (raw.calendar === "undecided")
    decisionFinding(
      CALENDAR_DECISION_CODE,
      "calendar_undecided",
      `«${name}» يُحسب بالتقويمين حتى يُحسم «${decisionTitleAr(CALENDAR_DECISION_CODE)}»، وعند اختلافهما قرار مطلوب.`,
      `${path}.calendar`,
      ctx
    );
  else if (ctx.registry.openDecisionCodes.has(CALENDAR_DECISION_CODE))
    push(
      "error",
      "calendar_decision_open",
      `التقويم في «${name}» قرار صريح وبنده «${decisionTitleAr(CALENDAR_DECISION_CODE)}» مفتوح في السجل؛ اتركه «غير محسوم» حتى يُحسم.`,
      `${path}.calendar`,
      CALENDAR_DECISION_CODE
    );
  const basis = raw.referenceBasis;
  if (basis !== undefined && !oneOf(REFERENCE_BASES, basis))
    return push(
      "error",
      "reference_basis_invalid",
      `أساس التاريخ المرجعي في «${name}» غير معروف.`,
      `${path}.referenceBasis`
    );
  if (!toReference) {
    if (basis !== undefined)
      push(
        "error",
        "reference_basis_without_reference_date",
        `أساس التاريخ المرجعي في «${name}» للمقارنة إلى التاريخ المرجعي وحدها.`,
        `${path}.referenceBasis`
      );
    return;
  }
  // بعد حسم البند في السجل لا يبقى الشرط «غير محسوم»؛ رسالة تدل على الإصلاح (اختيار التاريخ كما حُسم) بدل «غير معلن» أو «غير قائم».
  if (
    (basis === undefined || basis === "undecided") &&
    !ctx.registry.openDecisionCodes.has(REFERENCE_DATE_DECISION_CODE)
  )
    push(
      "error",
      "reference_basis_decision_resolved",
      `حُسم «${decisionTitleAr(REFERENCE_DATE_DECISION_CODE)}» في سجل القرارات، فلا يبقى التاريخ المرجعي في «${name}» «غير محسوم»؛ اختر التاريخ كما حُسم (مثل «تاريخ تقديم الطلب»).`,
      `${path}.referenceBasis`,
      REFERENCE_DATE_DECISION_CODE
    );
  else if (basis === undefined || basis === "undecided")
    decisionFinding(
      REFERENCE_DATE_DECISION_CODE,
      "reference_date_undecided",
      `«${name}» يُحسب بتاريخ تقديم الطلب وتاريخ التقييم حتى يُحسم «${decisionTitleAr(REFERENCE_DATE_DECISION_CODE)}»، وعند اختلافهما قرار مطلوب.`,
      `${path}.referenceBasis`,
      ctx
    );
  else if (ctx.registry.openDecisionCodes.has(REFERENCE_DATE_DECISION_CODE))
    push(
      "error",
      "reference_basis_decision_open",
      `التاريخ المرجعي في «${name}» قرار صريح وبنده «${decisionTitleAr(REFERENCE_DATE_DECISION_CODE)}» مفتوح في السجل؛ لا يُختار قبل حسمه.`,
      `${path}.referenceBasis`,
      REFERENCE_DATE_DECISION_CODE
    );
}

/**
 * ما دام مفتوحًا في السجل، فقوة الشروط ومنعها، واتجاه الضوابط وقوتها، قيم قرار مفتوح
 * لا يختارها محرر؛ تبقى «غير محدد» كتصرفه الآمن، كما يُمنع التقويم
 * والتاريخ المرجعي الصريحان ما دام بندهما مفتوحًا.
 */
function strengthDecisionFindings(
  item: Record<string, unknown>,
  kind: "condition" | "control",
  name: string,
  path: string,
  ctx: Context
) {
  if (!ctx.registry.openDecisionCodes.has(STRENGTH_SPECIALS_DECISION_CODE)) return;
  const code = STRENGTH_SPECIALS_DECISION_CODE;
  for (const field of conditionProgramStrengthDecisionFields(kind, item)) {
    // قيمة غير صالحة لها خطؤها (strength_invalid وdirection_invalid)، فلا يتكرر الخطأ هنا.
    if (
      (field === "strength" && !oneOf(STRENGTHS, item.strength)) ||
      (field === "direction" && !oneOf(DIRECTIONS, item.direction))
    )
      continue;
    if (field === "strength")
      ctx.push(
        "error",
        "strength_decision_open",
        `قوة «${name}» قرار مفتوح في سجل القرارات («${decisionTitleAr(code)}»)؛ تبقى «غير محدد» حتى يُحسم، ويُطبَّق الحسم في نسخة جديدة.`,
        `${path}.strength`,
        code
      );
    else if (field === "whenFalse")
      ctx.push(
        "error",
        "strength_decision_open",
        `«${name}» يمنع عند «لا» ودرجة إلزام الشروط قرار مفتوح («${decisionTitleAr(code)}»)؛ اجعل أثره إحالة للدراسة أو للعلم حتى يُحسم.`,
        `${path}.whenFalse`,
        code
      );
    else
      ctx.push(
        "error",
        "strength_decision_open",
        `اتجاه الضابط «${name}» قرار مفتوح في سجل القرارات («${decisionTitleAr(code)}»)؛ يبقى «غير محدد» حتى يُعتمد تعريفه.`,
        `${path}.direction`,
        code
      );
  }
}

/** الحقول المشتركة للشرط والضابط: الهوية والموضوع والقوة والانطباق والتقييم. */
function itemFindings(
  item: Record<string, unknown>,
  kind: "condition" | "control",
  path: string,
  ctx: Context
): string {
  const { push } = ctx;
  const name = nonEmpty(item.label) ? item.label : nonEmpty(item.id) ? item.id : path;
  if (!nonEmpty(item.id) || !nonEmpty(item.label) || !nonEmpty(item.sourceKey))
    push(
      "error",
      `${kind}_identity_missing`,
      `كل ${kind === "condition" ? "شرط" : "ضابط"} يحتاج معرّفًا ونصًا ومفتاح مصدره في السياسة.`,
      path
    );
  if (!oneOf(FIELD_SUBJECTS, item.subject))
    push(
      "error",
      `${kind}_subject_invalid`,
      `حدد موضوع «${name}»: الطلب أو الأسرة أو الشخص أو البند.`,
      `${path}.subject`
    );
  if (!oneOf(STRENGTHS, item.strength))
    push(
      "error",
      "strength_invalid",
      `حدد قوة «${name}» بنص المصدر: ملزم، أو غير ملزم، أو يفضل، أو إذا أمكن، أو يمكن، أو غير محدد.`,
      `${path}.strength`
    );
  if (hasKey(item, "scopeRefId"))
    push(
      "error",
      "scope_ref_not_supported",
      `«${name}» يحمل مرجعًا لفرد أو بند (scopeRefId)، وتقييم الشروط على فرد أو بند بعينه غير مدعوم بعد.`,
      `${path}.scopeRefId`
    );
  if (item.appliesWhen !== undefined) {
    if (!predicateValid(item.appliesWhen))
      push(
        "error",
        "predicate_invalid",
        `شرط انطباق «${name}» غير صالح: مقارنة بحقيقة، أو قائمة قيم، أو نوع بند، أو تجميعها.`,
        `${path}.appliesWhen`
      );
    else predicateFactKeys(item.appliesWhen, `${path}.appliesWhen`, ctx.factKeys);
  }
  evaluationFindings(
    item.evaluation,
    name,
    `${path}.evaluation`,
    `${kind === "condition" ? "conditions" : "controls"}.${String(item.id)}`,
    ctx
  );
  strengthDecisionFindings(item, kind, name, path, ctx);
  return name;
}

function conditionFindings(raw: unknown, index: number, ctx: Context) {
  const path = `ruleSchema.conditions[${index}]`;
  const item = isRecord(raw) ? raw : {};
  const name = itemFindings(item, "condition", path, ctx);
  const { push } = ctx;
  const whenFalseValid = oneOf(WHEN_FALSE_EFFECTS, item.whenFalse);
  if (!whenFalseValid)
    push(
      "error",
      "when_false_invalid",
      `حدد أثر «لا» في «${name}»: منع (للملزم وحده)، أو للمعلومة، أو إحالة.`,
      `${path}.whenFalse`
    );
  if (!oneOf(WHEN_UNKNOWN_EFFECTS, item.whenUnknown))
    push(
      "error",
      "when_unknown_invalid",
      `حدد أثر «غير معروف» في «${name}»: طلب دليل أو إحالة؛ لا يصير «لا» أبدًا.`,
      `${path}.whenUnknown`
    );
  if (
    whenFalseValid &&
    item.whenFalse === "block" &&
    oneOf(STRENGTHS, item.strength) &&
    !strengthMayBlock(item.strength as never)
  )
    push(
      "error",
      "block_requires_mandatory",
      `«${name}» يمنع عند «لا» وقوته ليست «ملزم»؛ لا يمنع إلا الملزم نصًا، فاجعل أثره للمعلومة أو إحالة.`,
      `${path}.whenFalse`
    );
  if (
    item.itemTypes !== undefined &&
    (!Array.isArray(item.itemTypes) || !item.itemTypes.length || !item.itemTypes.every(nonEmpty))
  )
    push(
      "error",
      "item_types_invalid",
      `أنواع البنود في «${name}» قائمة أسماء غير فارغة.`,
      `${path}.itemTypes`
    );
  if (
    item.partial !== undefined &&
    (!isRecord(item.partial) || !nonEmpty(item.partial.factKey) || !nonEmpty(item.partial.meaning))
  )
    push(
      "error",
      "partial_invalid",
      `الحقيقة الجزئية في «${name}» تحتاج مفتاحها ومعناها (ما تثبته وما لا تثبته).`,
      `${path}.partial`
    );
  if (item.general !== undefined && typeof item.general !== "boolean")
    push(
      "error",
      "condition_general_invalid",
      `علامة الشرط العام في «${name}» نعم أو لا.`,
      `${path}.general`
    );
}

const CONTROL_EFFECT_KEYS = [
  "effects",
  "effect",
  "points",
  "score",
  "whenFalse",
  "hardBlock",
  "block",
];
function controlFindings(raw: unknown, index: number, ctx: Context) {
  const path = `ruleSchema.controls[${index}]`;
  const item = isRecord(raw) ? raw : {};
  const name = itemFindings(item, "control", path, ctx);
  if (!oneOf(DIRECTIONS, item.direction))
    ctx.push(
      "error",
      "direction_invalid",
      `حدد اتجاه الضابط «${name}»: داعم، أو معاكس، أو مختلط، أو غير محدد.`,
      `${path}.direction`
    );
  const effectKey = CONTROL_EFFECT_KEYS.find(key => hasKey(item, key));
  if (effectKey)
    ctx.push(
      "error",
      "control_has_effect",
      `الضابط «${name}» يحمل أثرًا (${effectKey})؛ الضوابط لا تتحول إلى نقاط ولا تمنع، وتُعرض باتجاهها وقوتها.`,
      `${path}.${effectKey}`
    );
}

/** مفتاح الحكم الواحد بهدف واحد في النسخة (judgmentTargetFor): الموضوع وإلزام الدليل ومفتاح الإرشاد نفسها. */
function judgmentKeyFindings(rule: Record<string, unknown>, push: Push) {
  const seen = new Map<
    string,
    { subject: unknown; requiresEvidence: unknown; guidanceSourceKey: unknown; path: string }
  >();
  for (const area of ["conditions", "controls"] as const)
    listOf(rule[area]).forEach((raw, index) => {
      const item = isRecord(raw) ? raw : {};
      const evaluation = isRecord(item.evaluation) ? item.evaluation : {};
      if (evaluation.kind !== "human_judgment" || !nonEmpty(evaluation.judgmentKey)) return;
      const path = `ruleSchema.${area}[${index}].evaluation.judgmentKey`;
      const current = {
        subject: item.subject,
        requiresEvidence: evaluation.requiresEvidence === true,
        guidanceSourceKey: evaluation.guidanceSourceKey,
        path,
      };
      const first = seen.get(evaluation.judgmentKey);
      if (!first) return void seen.set(evaluation.judgmentKey, current);
      const differs = (["subject", "requiresEvidence", "guidanceSourceKey"] as const).filter(
        field => first[field] !== current[field]
      );
      if (differs.length)
        push(
          "error",
          "judgment_key_conflict",
          `مفتاح الحكم «${evaluation.judgmentKey}» معرّف مرتين بهدفين مختلفين (${differs.join("، ")})؛ الحكم الواحد يُسجَّل على هدف واحد. وحّد التعريف أو غيّر المفتاح.`,
          path
        );
    });
}

function groupFindings(
  rule: Record<string, unknown>,
  conditions: Map<string, Record<string, unknown>>,
  push: Push
) {
  const ids = new Set<string>();
  listOf(rule.groups).forEach((raw, index) => {
    const path = `ruleSchema.groups[${index}]`;
    const group = isRecord(raw) ? raw : {};
    const name = nonEmpty(group.label)
      ? group.label
      : nonEmpty(group.id)
        ? group.id
        : `المجموعة ${index + 1}`;
    if (!nonEmpty(group.id))
      push("error", "group_identity_missing", "كل مجموعة تحتاج معرّفًا.", path);
    else if (ids.has(group.id))
      push("error", "group_id_duplicate", `تكرر معرّف المجموعة «${group.id}».`, path);
    else ids.add(group.id);
    const modeValid = oneOf(GROUP_MODES, group.mode);
    if (!modeValid)
      push(
        "error",
        "group_mode_invalid",
        `حدد نمط «${name}»: جميعها، أو أحدها، أو عدد منها.`,
        `${path}.mode`
      );
    if (!oneOf(EMPTY_GROUP_POLICIES, group.emptyPolicy))
      push(
        "error",
        "group_empty_policy_missing",
        `«${name}» بلا سياسة للمجموعة الفارغة: حدد ما يحدث حين لا ينطبق أي بند منها: يُتجاوز، أو يُدرس، أو يُعد غير مستحق.`,
        `${path}.emptyPolicy`
      );
    const members = Array.isArray(group.members) ? group.members : [];
    if (!members.length)
      push("error", "group_members_missing", `«${name}» بلا أعضاء.`, `${path}.members`);
    const seen = new Set<string>();
    members.forEach((member, memberIndex) => {
      const memberPath = `${path}.members[${memberIndex}]`;
      if (typeof member !== "string" || !conditions.has(member))
        return push(
          "error",
          "group_member_unknown",
          `في «${name}» عضو ليس شرطًا قائمًا في النسخة (حُذف، أو هو ضابط، والضوابط لا تدخل المجموعات): أعد اختيار أعضائها.`,
          memberPath
        );
      const memberLabel = nonEmpty(conditions.get(member)!.label)
        ? String(conditions.get(member)!.label)
        : "شرط بلا نص";
      if (seen.has(member))
        return push(
          "error",
          "group_member_duplicate",
          `تكرر الشرط «${memberLabel}» في «${name}».`,
          memberPath
        );
      seen.add(member);
      if (conditions.get(member)!.general === true)
        push(
          "error",
          "general_condition_in_group",
          `الشرط العام «${memberLabel}» لا يدخل مجموعات البدائل.`,
          memberPath
        );
    });
    if (modeValid && group.mode === "k_of_n") {
      if (
        typeof group.k !== "number" ||
        !Number.isInteger(group.k) ||
        group.k < 1 ||
        group.k > members.length
      )
        push(
          "error",
          "group_k_invalid",
          `العدد المطلوب في «${name}» عدد صحيح من 1 إلى عدد الأعضاء (${members.length}).`,
          `${path}.k`
        );
    } else if (group.k !== undefined)
      push(
        "error",
        "group_k_invalid",
        `العدد المطلوب في «${name}» لنمط «عدد منها» وحده.`,
        `${path}.k`
      );
  });
}

function guidanceFindings(rule: Record<string, unknown>, push: Push) {
  const ids = new Set<string>();
  listOf(rule.guidance).forEach((raw, index) => {
    const path = `ruleSchema.guidance[${index}]`;
    const item = isRecord(raw) ? raw : {};
    const name = nonEmpty(item.label) ? item.label : `التوجيه ${index + 1}`;
    if (!oneOf(STRENGTHS, item.strength))
      push(
        "error",
        "strength_invalid",
        `حدد قوة التوجيه «${name}» بنص المصدر (يفضل، إذا أمكن، يمكن...).`,
        `${path}.strength`
      );
    if (!nonEmpty(item.id) || !nonEmpty(item.label) || !nonEmpty(item.sourceKey))
      push(
        "error",
        "guidance_identity_missing",
        "كل توجيه مداولة يحتاج معرّفًا ونصًا ومفتاح مصدره.",
        path
      );
    else if (ids.has(item.id))
      push(
        "error",
        "guidance_id_duplicate",
        `التوجيه «${name}» يحمل المعرّف الداخلي لتوجيه آخر؛ احذف المكرر وأضفه من جديد.`,
        path
      );
    else ids.add(item.id);
    if (
      item.taskType !== undefined &&
      item.taskType !== null &&
      !oneOf(GUIDANCE_TASK_TYPES, item.taskType)
    )
      push(
        "error",
        "guidance_task_type_invalid",
        `نوع مهمة التوجيه «${name}» تفاوض، أو عرض أقل، أو متابعة، أو بلا مهمة.`,
        `${path}.taskType`
      );
    if (item.appliesWhen !== undefined && !predicateValid(item.appliesWhen))
      push(
        "error",
        "predicate_invalid",
        `شرط انطباق التوجيه «${name}» غير صالح.`,
        `${path}.appliesWhen`
      );
  });
}

/**
 * صفوف جدول الربط في النسخة كما يقرؤها فرع عامل الاختيار في المحرك: لعامل اختيار قائم (غير التصويت)، وهدفه شريحة فيه أو NULL
 * بلا تكرار. والصف غير المربوط (هدف NULL) يُصدر المحرك له decision_required برمز الصف أو بند مفهوم الحقل: فإن لم يوجد أيهما (الصحة والعمل
 * والحالة الاجتماعية بلا بند) لاحتياطي الأصل الذي لا يُنشر، فخطأ؛ ورمز صريح غير مفتوح في السجل خطأ. لا يخترع الكود رمزًا.
 */
function mappingFindings(rule: Record<string, unknown>, registry: Registry, push: Push) {
  const scoring = isRecord(rule.scoring) ? rule.scoring : {};
  const selects = new Map<string, Set<string>>();
  listOf(rule.factors).forEach(raw => {
    if (
      isRecord(raw) &&
      raw.kind === "select" &&
      nonEmpty(raw.fieldId) &&
      raw.id !== scoring.voteFactorId &&
      raw.fieldId !== "committeeVote"
    )
      selects.set(
        raw.fieldId,
        new Set(
          listOf(raw.bands)
            .filter(isRecord)
            .map(band => String(band.id))
        )
      );
  });
  const seen = new Set<string>();
  listOf(rule.dictionaryMappings).forEach((raw, index) => {
    const path = `ruleSchema.dictionaryMappings[${index}]`;
    const row = isRecord(raw) ? raw : {};
    if (
      !nonEmpty(row.fieldKey) ||
      !nonEmpty(row.sourceOptionId) ||
      (row.targetBandId !== null && !nonEmpty(row.targetBandId)) ||
      (row.decisionCode !== undefined && row.decisionCode !== null && !nonEmpty(row.decisionCode))
    )
      return push(
        "error",
        "dictionary_mapping_invalid",
        "صف الربط يحتاج مفتاح الحقل وخيار المصدر وشريحة الهدف (أو فارغًا لغير المربوط).",
        path
      );
    const bands = selects.get(row.fieldKey);
    if (!bands)
      return push(
        "error",
        "dictionary_mapping_field_unknown",
        `صف الربط لحقل «${row.fieldKey}» وليس في النسخة عامل اختيار بهذا الحقل.`,
        `${path}.fieldKey`
      );
    const slot = `${row.fieldKey}\u0000${row.sourceOptionId}`;
    if (seen.has(slot))
      return push(
        "error",
        "dictionary_mapping_duplicate",
        `تكرر ربط الخيار «${row.sourceOptionId}» في «${row.fieldKey}»؛ لكل خيار ربط واحد.`,
        path
      );
    seen.add(slot);
    if (row.targetBandId !== null && !bands.has(row.targetBandId as string))
      push(
        "error",
        "dictionary_mapping_target_unknown",
        `الشريحة الهدف «${String(row.targetBandId)}» ليست شريحة في عامل «${row.fieldKey}».`,
        `${path}.targetBandId`
      );
    if (isOtherOption({ id: row.sourceOptionId }))
      return push(
        "warning",
        "dictionary_mapping_other_ignored",
        `«أخرى (حدد)» تُحال بنصها دائمًا، فلا يقرأ المحرك ربطها.`,
        path
      );
    if (row.targetBandId !== null) return;
    const explicit = nonEmpty(row.decisionCode) ? row.decisionCode : null;
    const code = explicit ?? conceptDecisionCode(row.fieldKey);
    if (!code)
      push(
        "error",
        "dictionary_mapping_code_missing",
        `الخيار «${row.sourceOptionId}» في «${row.fieldKey}» غير مربوط ولا بند ربط في السجل لمفهوم الحقل؛ اربطه بشريحة، أو سجّل بند ربط في السجل وضعه في الصف.`,
        path
      );
    else if (!registry.openDecisionCodes.has(code))
      push(
        "error",
        "decision_code_unregistered",
        `بند الربط «${decisionTitleAr(code)}» للخيار «${row.sourceOptionId}» غير قائم مفتوحًا في سجل القرارات؛ والمحسوم يُطبَّق ربطًا في نسخة جديدة.`,
        `${path}.decisionCode`,
        code
      );
  });
}

export function validateConditionsV2(
  rule: RuleSchemaV2,
  fieldSchema: unknown,
  registry: { openDecisionCodes: ReadonlySet<string> }
): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const push: Push = (severity, code, messageAr, path, decisionCode) => {
    findings.push({ severity, code, messageAr, path, ...(decisionCode ? { decisionCode } : {}) });
  };
  const record = (isRecord(rule) ? rule : {}) as Record<string, unknown>;
  const conditions = listOf(record.conditions);
  const controls = listOf(record.controls);
  if (
    record.assessmentPattern !== "conditions_controls_committee" &&
    (conditions.length || controls.length || listOf(record.groups).length)
  )
    push(
      "error",
      "conditions_outside_conditions_pattern",
      "الشروط والضوابط ومجموعاتها تُقرأ في نمط «شروط وضوابط ولجنة» وحده في هذه المرحلة: التصميم يعرّف أثرها في نتيجة ذلك النمط فقط، ولا يعرّف جمعها مع حد النقاط؛ فلا تُنشر في نمط آخر حتى يُعتمد ذلك.",
      "ruleSchema.assessmentPattern"
    );
  const pending = listOf(record.pendingDecisions).filter(isRecord);
  const ctx: Context = {
    push,
    registry,
    declared: new Set(pending.map(item => item.code).filter(nonEmpty)),
    pendingItems: new Set(pending.flatMap(item => listOf(item.affects).filter(nonEmpty))),
    factKeys: [],
  };
  const ids = new Set<string>();
  const conditionsById = new Map<string, Record<string, unknown>>();
  conditions.forEach((raw, index) => {
    if (isRecord(raw) && nonEmpty(raw.id)) {
      if (ids.has(raw.id))
        push(
          "error",
          "condition_id_duplicate",
          `الشرط «${nonEmpty(raw.label) ? raw.label : "بلا نص"}» يحمل المعرّف الداخلي لعنصر آخر؛ احذف المكرر وأضفه من جديد.`,
          `ruleSchema.conditions[${index}].id`
        );
      ids.add(raw.id);
      conditionsById.set(raw.id, raw);
    }
    conditionFindings(raw, index, ctx);
  });
  controls.forEach((raw, index) => {
    if (isRecord(raw) && nonEmpty(raw.id)) {
      if (ids.has(raw.id))
        push(
          "error",
          "condition_id_duplicate",
          `الضابط «${nonEmpty(raw.label) ? raw.label : "بلا نص"}» يحمل المعرّف الداخلي لعنصر آخر؛ احذف المكرر وأضفه من جديد.`,
          `ruleSchema.controls[${index}].id`
        );
      ids.add(raw.id);
    }
    controlFindings(raw, index, ctx);
  });
  judgmentKeyFindings(record, push);
  groupFindings(record, conditionsById, push);
  guidanceFindings(record, push);
  mappingFindings(record, registry, push);
  const fields = isRecord(fieldSchema) ? listOf(fieldSchema.fields) : [];
  if (fields.length) {
    const declaredFields = new Set(
      fields
        .filter(isRecord)
        .map(field => field.id)
        .filter(nonEmpty)
    );
    // العنصر باسمه من مسار الحقيقة (ruleSchema.conditions[i] أو controls[i])، والمفتاح الإنجليزي في path وحده.
    const ownerOf = (path: string) => {
      const match = /^ruleSchema\.(conditions|controls)\[(\d+)\]/.exec(path);
      const item = match
        ? (match[1] === "conditions" ? conditions : controls)[Number(match[2])]
        : undefined;
      const label = isRecord(item) && nonEmpty(item.label) ? item.label : "بلا نص";
      return match ? `${match[1] === "conditions" ? "الشرط" : "الضابط"} «${label}»` : "شرط أو ضابط";
    };
    for (const { key, path } of ctx.factKeys)
      if (!declaredFields.has(key))
        push(
          "warning",
          "condition_fact_undeclared",
          `معلومة يقرؤها ${ownerOf(path)} ليست بين الأسئلة في خطوة «الأسئلة»؛ فلا تُطلب من المتقدم، ويسجّلها الباحث في دراسة الحالة.`,
          path
        );
  }
  return findings;
}
