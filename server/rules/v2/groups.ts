/**
 * مجموعات الشروط (منطق all وany وk_of_n) ونتيجة نمط conditions_controls_committee. دوال نقية.
 *
 * جدول المجموعات بعد استبعاد غير المنطبق (العضو بانطباق مجهول أو حقيقة جزئية أو قرار مطلوب «غير محسوم»):
 *  - all: true إن كانت كلها true، وfalse إن كان أي عضو ملزم false (مانع حاسم ولو بقي مجهول)، وnot_satisfied_non_blocking إن لم يبق مجهول
 * وبعض غير الملزمين false، وإلا unknown.
 *  - any: true إن كان أي عضو true، وfalse إن كانت كلها false، وإلا unknown.
 *  - k_of_n: true إن كان عدد true ≥ k، وfalse إن كان عدد true + غير المحسوم < k، وإلا unknown.
 * - الفارغة (كل أعضائها غير منطبقين) تطبق emptyPolicy ولا تُعد ناجحة لخلوها؛ optional_skip = غير متحققة لكنها غير مانعة
 *    وrequires_study = unknown (دراسة)، وineligible = false.
 */
import {
  strengthMayBlock,
  type ConditionGroupV2,
  type ConditionOutcomeV2,
  type ConditionsPatternResult,
  type ConditionV2,
  type GroupOutcomeV2,
  type GroupResult,
} from "@shared/rules/conditionsV2";

type MemberValue = "true" | "false" | "unknown";

const memberValue = (outcome: ConditionOutcomeV2 | undefined): MemberValue | "excluded" => {
  if (!outcome) return "unknown";
  if (outcome.applicability === "not_applicable") return "excluded";
  if (outcome.applicability === "unknown" || outcome.decisionCode) return "unknown";
  return outcome.truth === "true" ? "true" : outcome.truth === "false" ? "false" : "unknown";
};

const EMPTY_RESULT: Record<ConditionGroupV2["emptyPolicy"], GroupResult> = {
  optional_skip: "not_satisfied_non_blocking",
  requires_study: "unknown",
  ineligible: "false",
};
const RESULT_AR: Record<GroupResult, string> = {
  true: "المجموعة متحققة",
  false: "المجموعة غير متحققة",
  unknown: "المجموعة غير محسومة لنقص المعلومة أو لحاجتها إلى دراسة",
  not_satisfied_non_blocking: "المجموعة غير متحققة لكنها غير مانعة",
};
const EMPTY_AR: Record<ConditionGroupV2["emptyPolicy"], string> = {
  optional_skip: "اختيارية يجوز تجاوزها",
  requires_study: "تستوجب دراسة",
  ineligible: "تستوجب عدم الأهلية",
};

export function evaluateGroup(
  group: ConditionGroupV2,
  outcomes: ReadonlyMap<string, ConditionOutcomeV2>,
  conditions: ReadonlyMap<string, ConditionV2>
): GroupOutcomeV2 {
  const base = {
    id: group.id,
    mode: group.mode,
    ...(group.mode === "k_of_n" && group.k !== undefined ? { k: group.k } : {}),
  };
  const members = (group.members ?? []).map(id => ({
    id,
    value: memberValue(outcomes.get(id)),
    strength: conditions.get(id)?.strength ?? outcomes.get(id)?.strength,
  }));
  const applicable = members.filter(member => member.value !== "excluded");
  const applicableMembers = applicable.map(member => member.id);
  if (!applicable.length) {
    const result = EMPTY_RESULT[group.emptyPolicy] ?? "unknown";
    return {
      ...base,
      result,
      applicableMembers,
      emptyPolicyApplied: group.emptyPolicy,
      explanationAr: `لا عضو منطبق في المجموعة، فتُطبق سياستها المعلنة: ${EMPTY_AR[group.emptyPolicy] ?? "دراسة"}؛ ولا تُقبل مجموعة فارغة ضمنًا.`,
    };
  }
  const trues = applicable.filter(member => member.value === "true").length;
  const falses = applicable.filter(member => member.value === "false");
  const unknowns = applicable.filter(member => member.value === "unknown").length;
  let result: GroupResult;
  if (group.mode === "all") {
    if (trues === applicable.length) result = "true";
    else if (
      falses.some(member => member.strength !== undefined && strengthMayBlock(member.strength))
    )
      result = "false";
    else if (!unknowns && falses.length) result = "not_satisfied_non_blocking";
    else result = "unknown";
  } else if (group.mode === "any") {
    result = trues > 0 ? "true" : falses.length === applicable.length ? "false" : "unknown";
  } else {
    const k = group.k;
    if (typeof k !== "number" || !Number.isInteger(k) || k < 1) result = "unknown";
    else result = trues >= k ? "true" : trues + unknowns < k ? "false" : "unknown";
  }
  const counts = `نعم ${trues}، ولا ${falses.length}، وغير محسوم ${unknowns} من ${applicable.length} منطبق`;
  return {
    ...base,
    result,
    applicableMembers,
    emptyPolicyApplied: null,
    explanationAr: `${RESULT_AR[result]} (${counts}).`,
  };
}

/** «لا» حاسمة: شرط ملزم منطبق بأثر block وحقيقته false ودليله كافٍ (أو حكم مسبب لا يُشترط له دليل). */
const decisiveFalse = (outcome: ConditionOutcomeV2 | undefined): boolean =>
  Boolean(outcome) &&
  outcome!.applicability === "applicable" &&
  outcome!.effect === "block" &&
  outcome!.truth === "false" &&
  strengthMayBlock(outcome!.strength) &&
  (outcome!.evidence === "sufficient" || outcome!.evidence === "not_required");

/**
 * نتيجة نمط conditions_controls_committee، ولا eligible آليًا أبدًا:
 *  - ineligible: «لا» حاسمة لشرط ليس بديلًا في مجموعة any أو k_of_n؛ أو مجموعة بدائل false كل أعضائها المنطبقين «لا» حاسمة؛ أو مجموعة
 *    فارغة سياستها ineligible. قراءة لا قرار: يسجل الرئيس عدم الأهلية بشريًا.
 * - incomplete: شرط unknown بأثر request_evidence، إلا بديلًا في مجموعة any أو k_of_n تحققت بغيره (فلا يُطلب دليل لا لزوم له).
 *  - needs_review: ما عدا ذلك، أي يُعرض على اللجنة.
 */
export function conditionsPatternResult(
  outcomes: readonly ConditionOutcomeV2[],
  groups: readonly GroupOutcomeV2[]
): ConditionsPatternResult {
  const byId = new Map(outcomes.map(outcome => [outcome.id, outcome]));
  const alternatives = groups.filter(group => group.mode === "any" || group.mode === "k_of_n");
  const alternativeMembers = new Set(alternatives.flatMap(group => group.applicableMembers));
  const satisfiedAlternatives = new Set(
    alternatives.filter(group => group.result === "true").flatMap(group => group.applicableMembers)
  );
  if (outcomes.some(outcome => !alternativeMembers.has(outcome.id) && decisiveFalse(outcome)))
    return "ineligible";
  if (
    alternatives.some(
      group =>
        group.result === "false" &&
        group.applicableMembers.length > 0 &&
        group.applicableMembers.every(id => decisiveFalse(byId.get(id)))
    )
  )
    return "ineligible";
  if (groups.some(group => group.emptyPolicyApplied === "ineligible")) return "ineligible";
  if (
    outcomes.some(
      outcome => outcome.effect === "request_evidence" && !satisfiedAlternatives.has(outcome.id)
    )
  )
    return "incomplete";
  return "needs_review";
}
