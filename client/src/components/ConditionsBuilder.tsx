/**
 * منشئ الشروط والضوابط ومجموعاتها وتوجيهات المداولة لنسخة v2 بنمط conditions_controls_committee. مكوّن متحكَّم به بلا أي استدعاء للخادم: يأخذ المسودة ويعيدها، ويأخذ رموز السجل المفتوحة ونتائج
 * المدقق من صاحبه (PolicyRuleV2Sections)، فيعمل في المحرر وفي المرشد التعليمي بلا حفظ.
 *
 * لا سياسة مخترعة: القوة بنص المصدر (القيم الست)، و«المنع» للشرط الملزم وحده، والتقويم «غير محسوم» افتراضيًا، والتاريخ
 * المرجعي الصريح معطّل ما دام مفتوحًا، وسياسة المجموعة الفارغة إلزامية بلا قيمة افتراضية. والمدقق
 * في الخادم هو الحكم: ما يُعرض هنا تنبيه مبكر، ونتائج criteria.validateDraft بثلاثة ألوان بجواره.
 */
import React, { createContext, useContext, useEffect, useId, useState } from "react";
import { ChevronDown, ChevronLeft, Plus, Trash2, Undo2 } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { HelpTip } from "@/components/HelpTip";
import { SubSteps, type SubStepItem } from "@/components/programEditor/SubSteps";
import { DecisionCode, useCanSeeCodes } from "@/components/DecisionCode";
import { decisionTitleAr } from "@shared/decisionTitles";
import {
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
  type Calendar,
  type ConditionEvaluationKind,
  type ConditionEvaluationV2,
  type ConditionGroupV2,
  type ConditionSubject,
  type ConditionV2,
  type ControlV2,
  type DeliberationGuidanceV2,
  type Direction,
  type EmptyGroupPolicy,
  type GroupMode,
  type GuidanceTaskType,
  type Predicate,
  type ReferenceBasis,
  type Strength,
  type WhenFalseEffect,
  type WhenUnknownEffect,
} from "@shared/rules/conditionsV2";
import {
  CONDITION_PROGRAM_STRENGTH_DECISION_CONDITION_KEYS,
  CONDITION_PROGRAM_STRENGTH_DECISION_CONTROL_KEYS,
  conditionProgramStrengthDecisionFields,
} from "@shared/fixtures/programs/conditionPrograms";
import {
  FIELD_SUBJECTS,
  POLICY_FINDING_SEVERITIES,
  STRENGTHS,
  type PolicyFinding,
  type PolicyFindingSeverity,
} from "@shared/workflow/versioning";
import {
  CALENDAR_LABELS_AR,
  CASE_TASK_TYPE_LABELS_AR,
  CONDITION_EFFECT_LABELS_AR,
  DIRECTION_LABELS_AR,
  EMPTY_GROUP_POLICY_LABELS_AR,
  EVALUATION_KIND_LABELS_AR,
  GROUP_MODE_LABELS_AR,
  ITEM_TYPE_LABELS_AR,
  JUDGMENT_SCOPE_LABELS_AR,
  POLICY_FINDING_SEVERITY_LABELS_AR,
  REFERENCE_BASIS_LABELS_AR,
  STRENGTH_LABELS_AR,
} from "@shared/presentationLabels";

// ── الشكل ──

/** المجموعة في المحرر: emptyPolicy قد يغيب في مجموعة جديدة حتى يختاره مسؤول السياسة صراحة (لا قيمة افتراضية). */
export type GroupDraft = Omit<ConditionGroupV2, "emptyPolicy" | "members"> & {
  members: string[];
  emptyPolicy?: EmptyGroupPolicy;
};
export type ConditionsDraft = {
  conditions: ConditionV2[];
  controls: ControlV2[];
  groups: GroupDraft[];
  guidance: DeliberationGuidanceV2[];
};
/**
 * بند في «نصوص البنود وتفسيرها» كما يحرره المنشئ: اسمه ونصه وشرح تطبيقه ومرجعه. الشرح يُكتب داخل بطاقة الشرط نفسها
 * (InlineExplanation) ويُحفظ هنا بمفتاح البند، بلا ربط يدوي.
 */
export type SourceRecord = {
  sourceKey: string;
  title: string;
  clauseReference?: string;
  originalText?: string;
  institutionalInterpretation?: string;
  executionMode?: string;
};
export type SourceOption = SourceRecord;
/** مفتاح البند الخاص بالعنصر حين لا يُختار بند قائم: به يُربط الشرط بشرحه المكتوب في بطاقته. والمفتاح داخلي لا يُعرض. */
export const ownSourceKey = (itemId: string) => `item:${itemId}`;
const isOwnSourceKey = (key: string) => key.startsWith("item:") || key.startsWith("template:");
/** حقيقة من قاموس المفاهيم (policyCatalog.listFields) باسمها العربي. */
export type FactOption = { key: string; name: string };
export type DraftIssue = { path: string; messageAr: string };

/**
 * أسماء الحقائق للمنشئ: المفتاح الإنجليزي (incidentInsurable) لا يُعرض لغير المدقق، فالحقل قائمة بأسماء القاموس. بلا قاموس
 * (المرشد التعليمي والاختبارات، أو قبل تحميله) يبقى الحقل نصيًا كما كان.
 */
const FactNamesContext = createContext<readonly FactOption[]>([]);
const ITEM_TYPES = Object.keys(ITEM_TYPE_LABELS_AR) as Array<keyof typeof ITEM_TYPE_LABELS_AR>;
const itemTypeAr = (type: string) =>
  (ITEM_TYPE_LABELS_AR as Readonly<Record<string, string>>)[type] ?? "نوع بند غير معرّف";

const recordsOf = <T,>(value: unknown): T[] =>
  Array.isArray(value)
    ? (value.filter(item => item && typeof item === "object" && !Array.isArray(item)) as T[])
    : [];
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** المسودة من ruleSchema المحفوظ كما هو (لا تُملأ قيمة غائبة: سياسة المجموعة الفارغة الغائبة تبقى غائبة ويظهر نقصها). */
export function conditionsDraftFrom(ruleSchema: unknown): ConditionsDraft {
  const rule = asRecord(ruleSchema);
  return {
    conditions: structuredClone(recordsOf<ConditionV2>(rule.conditions)),
    controls: structuredClone(recordsOf<ControlV2>(rule.controls)),
    groups: structuredClone(recordsOf<GroupDraft>(rule.groups)).map(group => ({
      ...group,
      members: Array.isArray(group.members) ? [...group.members] : [],
    })),
    guidance: structuredClone(recordsOf<DeliberationGuidanceV2>(rule.guidance)),
  };
}

/** يكتب المسودة فوق ruleSchema المحفوظ، فلا يسقط شيء لا يعرضه المنشئ (العوامل والجداول والقرارات المعلقة وجدول الربط). */
export function withConditionsDraft(
  ruleSchema: Record<string, unknown>,
  draft: ConditionsDraft
): Record<string, unknown> {
  const { guidance: _savedGuidance, ...rest } = ruleSchema;
  return {
    ...rest,
    conditions: draft.conditions,
    controls: draft.controls,
    groups: draft.groups,
    ...(draft.guidance.length || "guidance" in ruleSchema ? { guidance: draft.guidance } : {}),
  };
}

/**
 * رموز السجل المفتوحة كما يقرؤها المحرك والمدقق (loadOpenDecisionCodes): مفتوح أو بانتظار التأكيد، أو محسوم لم يسرِ بعد. null حين لم يُقرأ
 * السجل (تحميل أو خطأ): المنشئ يعامل كل رمز مفتوحًا (الافتراض الأشد)، فلا يتاح خيار صريح قبل التحقق من حسم قراره.
 */
export function openDecisionCodesFrom(
  items:
    | ReadonlyArray<{ code: string; status: string; effectiveFrom?: Date | string | null }>
    | null
    | undefined,
  now: Date = new Date()
): ReadonlySet<string> | null {
  if (!items) return null;
  return new Set(
    items
      .filter(
        item =>
          item.status === "open" ||
          item.status === "pending_confirmation" ||
          (item.status === "resolved" &&
            item.effectiveFrom &&
            new Date(item.effectiveFrom).getTime() > now.getTime())
      )
      .map(item => item.code)
  );
}
export const decisionIsOpen = (codes: ReadonlySet<string> | null, code: string) =>
  codes === null || codes.has(code);

/** أنواع التقييم بالعربية من shared/presentationLabels؛ مفتاحها النوع المشترك نفسه فلا تنحرف القائمة. */
export { EVALUATION_KIND_LABELS_AR };
const EVALUATION_KINDS = Object.keys(EVALUATION_KIND_LABELS_AR) as ConditionEvaluationKind[];

export const BLOCK_REQUIRES_MANDATORY =
  "«المنع» للشرط الملزم وحده: اجعل درجة الإلزام «ملزم» إن كان النص ملزمًا، وإلا اختر «إحالة للدراسة» أو «للعلم».";
export const REFERENCE_BASIS_OPEN_REASON = `التاريخ المرجعي قرار مفتوح في سجل القرارات (بند «${decisionTitleAr(REFERENCE_DATE_DECISION_CODE)}»)؛ يبقى «غير محسوم» فيُحسب بالتاريخين حتى يُحسم القرار، ويُطبَّق الحسم في نسخة جديدة.`;

/** درجة إلزام الشروط ومنعها وأثر الضوابط على الطلب قرار مفتوح؛ تصرفه الآمن «غير محدد». */
export const STRENGTH_DECISION_OPEN_REASON = `درجة إلزام هذا البند (والمنع به، وأثر الضابط على الطلب) قرار مفتوح في سجل القرارات (بند «${decisionTitleAr(STRENGTH_SPECIALS_DECISION_CODE)}»)؛ يبقى «غير محدد» حتى يُحسم، ويُطبَّق الحسم في نسخة جديدة.`;
/** هل يحرس المفتوح (أو السجل غير المقروء) قوة هذا البند واتجاهه؟ */
export function strengthDecisionGuarded(
  kind: "condition" | "control",
  sourceKey: string,
  openCodes: ReadonlySet<string> | null
): boolean {
  return (
    decisionIsOpen(openCodes, STRENGTH_SPECIALS_DECISION_CODE) &&
    (kind === "condition"
      ? CONDITION_PROGRAM_STRENGTH_DECISION_CONDITION_KEYS
      : CONDITION_PROGRAM_STRENGTH_DECISION_CONTROL_KEYS
    ).has(sourceKey.trim())
  );
}

/** خيارات «أثر لا» لقوة معينة: «المنع» معطّل لغير الملزم ومعه سببه، ولبند ما دام مفتوحًا. */
export function whenFalseChoices(
  strength: Strength,
  strengthDecisionOpen = false
): Array<{ value: WhenFalseEffect; disabled: boolean; reason: string | null }> {
  return WHEN_FALSE_EFFECTS.map(value => {
    const reason =
      value !== "block"
        ? null
        : strengthDecisionOpen
          ? STRENGTH_DECISION_OPEN_REASON
          : !strengthMayBlock(strength)
            ? BLOCK_REQUIRES_MANDATORY
            : null;
    return { value, disabled: reason !== null, reason };
  });
}
/** خيارات التاريخ المرجعي: الصريحان معطلان ما دام مفتوحًا أو لم يُقرأ السجل. */
export function referenceBasisChoices(
  openCodes: ReadonlySet<string> | null
): Array<{ value: ReferenceBasis; disabled: boolean; reason: string | null }> {
  const open = decisionIsOpen(openCodes, REFERENCE_DATE_DECISION_CODE);
  return REFERENCE_BASES.map(value => ({
    value,
    disabled: value !== "undecided" && open,
    reason: value !== "undecided" && open ? REFERENCE_BASIS_OPEN_REASON : null,
  }));
}

/**
 * وصف عربي لشرط الانطباق (للمراجعة والمركّب المحفوظ). factName يحوّل مفتاح الحقيقة إلى اسمها في القاموس، وبلا قاموس يبقى المفتاح؛ ونوع البند
 * و«نعم/لا» بالعربية دائمًا.
 */
export function describePredicate(
  predicate: Predicate | undefined,
  factName: (key: string) => string = key => key
): string {
  if (!predicate) return "على كل طلب";
  const shown = (value: unknown) =>
    value === true ? "نعم" : value === false ? "لا" : String(value);
  const nested = (item: Predicate) => describePredicate(item, factName);
  switch (predicate.op) {
    case "equals":
      return `«${factName(predicate.factKey)}» تساوي ${shown(predicate.value)}`;
    case "in":
      return `«${factName(predicate.factKey)}» إحدى القيم: ${predicate.values.join("، ")}`;
    case "item_type":
      return `نوع البند: ${predicate.itemTypes.map(itemTypeAr).join("، ")}`;
    case "all":
      return `كل ما يلي: ${predicate.predicates.map(nested).join(" و")}`;
    case "any":
      return `أحد ما يلي: ${predicate.predicates.map(nested).join(" أو ")}`;
    case "not":
      return `ليس (${nested(predicate.predicate)})`;
  }
}

/**
 * تنبيهات المنشئ المبكرة (لا تحل محل المدقق): المنع لغير الملزم، والتاريخ الصريح مع القرار المفتوح، والمجموعة بلا سياسة فارغة أو بعدد خارج
 * أعضائها أو بعضو غير معرّف أو بشرط عام، والحكم البشري بلا مفتاح تفسير، والمعرّف المكرر أو الفارغ.
 */
export function conditionsDraftIssues(
  draft: ConditionsDraft,
  openCodes: ReadonlySet<string> | null
): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const ids = new Map<string, number>();
  const countId = (id: string) => ids.set(id, (ids.get(id) ?? 0) + 1);
  const evaluationIssues = (path: string, evaluation: ConditionEvaluationV2) => {
    if (evaluation.kind === "human_judgment") {
      // الرابط بأحكام الباحث يُنشأ تلقائيًا بمعرّف العنصر (evaluationOfKind)، ولا يُحرَّر؛ فغيابه لا يكون إلا في مسودة مستوردة.
      if (!evaluation.judgmentKey.trim())
        issues.push({
          path: `${path}.evaluation.judgmentKey`,
          messageAr:
            "هذا البند بلا رابط بأحكام الباحث: اختر في «كيف يُعرف أن الشرط تحقق؟» خيارًا آخر، ثم أعده إلى «يحكم فيه الباحث بمبرر مكتوب» فيُنشأ الرابط تلقائيًا.",
        });
      if (!evaluation.guidanceSourceKey.trim())
        issues.push({
          path: `${path}.evaluation.guidanceSourceKey`,
          messageAr: "الحكم البشري يسترشد بتفسير معتمد: اختر مصدر التفسير.",
        });
    }
    if (evaluation.kind === "fact_boolean" && !evaluation.factKey.trim())
      issues.push({
        path: `${path}.evaluation.factKey`,
        messageAr: "اختر مفتاح الحقيقة التي يُقرأ منها الشرط.",
      });
    if (evaluation.kind === "date_compare") {
      if (!evaluation.fromFact.trim())
        issues.push({
          path: `${path}.evaluation.fromFact`,
          messageAr: "اختر تاريخ البداية الذي يُحسب منه العمر.",
        });
      if (
        evaluation.toFact === "reference_date" &&
        evaluation.referenceBasis &&
        evaluation.referenceBasis !== "undecided" &&
        decisionIsOpen(openCodes, REFERENCE_DATE_DECISION_CODE)
      )
        issues.push({
          path: `${path}.evaluation.referenceBasis`,
          messageAr: REFERENCE_BASIS_OPEN_REASON,
        });
    }
  };
  draft.conditions.forEach((condition, index) => {
    const path = `conditions.${index}`;
    countId(condition.id);
    if (!condition.label.trim())
      issues.push({ path: `${path}.label`, messageAr: "اكتب نص الشرط." });
    if (condition.whenFalse === "block" && !strengthMayBlock(condition.strength))
      issues.push({ path: `${path}.whenFalse`, messageAr: BLOCK_REQUIRES_MANDATORY });
    if (decisionIsOpen(openCodes, STRENGTH_SPECIALS_DECISION_CODE))
      for (const field of conditionProgramStrengthDecisionFields("condition", condition))
        issues.push({ path: `${path}.${field}`, messageAr: STRENGTH_DECISION_OPEN_REASON });
    evaluationIssues(path, condition.evaluation);
  });
  draft.controls.forEach((control, index) => {
    countId(control.id);
    if (!control.label.trim())
      issues.push({ path: `controls.${index}.label`, messageAr: "اكتب نص الضابط." });
    if (decisionIsOpen(openCodes, STRENGTH_SPECIALS_DECISION_CODE))
      for (const field of conditionProgramStrengthDecisionFields("control", control))
        issues.push({
          path: `controls.${index}.${field}`,
          messageAr: STRENGTH_DECISION_OPEN_REASON,
        });
    evaluationIssues(`controls.${index}`, control.evaluation);
  });
  const conditionById = new Map(
    draft.conditions.map(condition => [condition.id, condition] as const)
  );
  draft.groups.forEach((group, index) => {
    const path = `groups.${index}`;
    countId(group.id);
    if (!group.emptyPolicy)
      issues.push({
        path: `${path}.emptyPolicy`,
        messageAr: "اختر ماذا يحدث إن لم ينطبق أي عضو في المجموعة: لا قبول تلقائي لمجموعة فارغة.",
      });
    if (group.members.length < 2)
      issues.push({ path: `${path}.members`, messageAr: "المجموعة تجمع شرطين أو أكثر." });
    for (const member of group.members) {
      const condition = conditionById.get(member);
      if (!condition)
        issues.push({
          path: `${path}.members`,
          messageAr: "في المجموعة عضو لم يعد بين الشروط (حُذف أو استُبدل): أعد اختيار أعضائها.",
        });
      else if (condition.general)
        issues.push({
          path: `${path}.members`,
          messageAr: `الشرط العام «${condition.label}» لا يدخل مجموعات البدائل.`,
        });
    }
    if (
      group.mode === "k_of_n" &&
      (!Number.isInteger(group.k) || (group.k ?? 0) < 1 || (group.k ?? 0) > group.members.length)
    )
      issues.push({
        path: `${path}.k`,
        messageAr: `العدد المطلوب بين 1 وعدد الأعضاء (${group.members.length}).`,
      });
  });
  draft.guidance.forEach((item, index) => {
    countId(item.id);
    if (!item.label.trim())
      issues.push({ path: `guidance.${index}.label`, messageAr: "اكتب نص التوجيه." });
  });
  // المعرّف داخلي لا يُعرض: الرسالة تسمي العناصر المتكررة بنصها.
  const labelsOf = (id: string) =>
    [...draft.conditions, ...draft.controls, ...draft.groups, ...draft.guidance]
      .filter(item => item.id === id)
      .map(item => `«${item.label || "بلا نص بعد"}»`)
      .join(" و");
  for (const [id, count] of Array.from(ids.entries())) {
    if (!id.trim())
      issues.push({
        path: "ids",
        messageAr: "في المسودة عنصر بلا معرّف داخلي: احذفه وأضفه من جديد.",
      });
    else if (count > 1)
      issues.push({
        path: "ids",
        messageAr: `هذه العناصر تحمل المعرّف الداخلي نفسه: ${labelsOf(id)}؛ احذف المكرر منها وأضفه من جديد.`,
      });
  }
  return issues;
}

// ── عناصر جديدة (قيم آمنة ظاهرة، لا قيمة سياسة مخفية) ──

const nextId = (prefix: string, taken: ReadonlySet<string>) => {
  let index = 1;
  while (taken.has(`${prefix}.${index}`)) index++;
  return `${prefix}.${index}`;
};
const takenIds = (draft: ConditionsDraft) =>
  new Set(
    [...draft.conditions, ...draft.controls, ...draft.groups, ...draft.guidance].map(
      item => item.id
    )
  );
/** شرط جديد: قوته «غير محدد» حتى يُنص عليها، وأثر «لا» إحالة وأثر المجهول طلب دليل (لا منع ولا «لا» من المجهول). */
/** بلا بند مختار يأخذ العنصر بنده الخاص (ownSourceKey)، فلا يبقى مفتاح مصدره فارغًا ولا يُربط ببند لا يخصه. */
export function newCondition(draft: ConditionsDraft, sourceKey = ""): ConditionV2 {
  const id = nextId("condition", takenIds(draft));
  const key = sourceKey || ownSourceKey(id);
  return {
    id,
    label: "",
    sourceKey: key,
    subject: "application",
    evaluation: {
      kind: "human_judgment",
      judgmentKey: id,
      requiresEvidence: false,
      guidanceSourceKey: key,
    },
    strength: "unspecified",
    whenFalse: "refer",
    whenUnknown: "request_evidence",
  };
}
export function newControl(draft: ConditionsDraft, sourceKey = ""): ControlV2 {
  const id = nextId("control", takenIds(draft));
  const key = sourceKey || ownSourceKey(id);
  return {
    id,
    label: "",
    sourceKey: key,
    subject: "application",
    direction: "unspecified",
    strength: "unspecified",
    evaluation: {
      kind: "human_judgment",
      judgmentKey: id,
      requiresEvidence: false,
      guidanceSourceKey: key,
    },
  };
}
export const newGroup = (draft: ConditionsDraft): GroupDraft => ({
  id: nextId("group", takenIds(draft)),
  mode: "any",
  members: [],
});
export const newGuidance = (draft: ConditionsDraft, sourceKey = ""): DeliberationGuidanceV2 => {
  const id = nextId("guidance", takenIds(draft));
  return {
    id,
    label: "",
    sourceKey: sourceKey || ownSourceKey(id),
    strength: "unspecified",
    taskType: null,
  };
};
/** مفتاح البند الذي يقرأ منه الباحث شرح البند: المختار، أو بند العنصر نفسه، أو بنده الخاص. */
const guidanceKeyOf = (
  item: { id: string; sourceKey: string },
  evaluation: ConditionEvaluationV2
) =>
  (evaluation.kind === "human_judgment" && evaluation.guidanceSourceKey) ||
  item.sourceKey ||
  ownSourceKey(item.id);
/** عدد البنود التي تقرأ شرحها من كل بند: الشرح المشترك يُنبَّه عليه قبل تعديله. */
export function sharedGuidanceCounts(draft: ConditionsDraft): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of [...draft.conditions, ...draft.controls])
    if (item.evaluation.kind === "human_judgment") {
      const key = guidanceKeyOf(item, item.evaluation);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return counts;
}
/** البنود التي يحكم فيها الباحث بلا شرح مكتوب له (تنبيه المراجعة، لا يمنع النشر). */
export function itemsWithoutExplanation(
  draft: ConditionsDraft,
  sources: readonly SourceRecord[]
): Array<{ id: string; label: string }> {
  const explained = new Set(
    sources
      .filter(source => (source.institutionalInterpretation ?? "").trim())
      .map(source => source.sourceKey)
  );
  return [...draft.conditions, ...draft.controls]
    .filter(
      item =>
        item.evaluation.kind === "human_judgment" &&
        !explained.has(guidanceKeyOf(item, item.evaluation))
    )
    .map(item => ({ id: item.id, label: item.label }));
}
/**
 * التاريخ المرجعي الافتراضي لشرط زمني جديد: «تاريخ تقديم الطلب» متى حُسم بنده في السجل، وإلا غائب (= غير محسوم)
 * كتصرفه الآمن ما دام مفتوحًا أو لم يُقرأ السجل.
 */
export const defaultReferenceBasis = (
  openCodes: ReadonlySet<string> | null = null
): { referenceBasis?: ReferenceBasis } =>
  decisionIsOpen(openCodes, REFERENCE_DATE_DECISION_CODE)
    ? {}
    : { referenceBasis: "application_reference_date" };
/** تقييم جديد عند تغيير نوعه: التقويم «غير محسوم» والتاريخ المرجعي defaultReferenceBasis، والحكم بمفتاح العنصر وتفسير مصدره. */
export function evaluationOfKind(
  kind: ConditionEvaluationKind,
  item: { id: string; sourceKey: string },
  openCodes: ReadonlySet<string> | null = null
): ConditionEvaluationV2 {
  if (kind === "fact_boolean") return { kind, factKey: "" };
  if (kind === "date_compare")
    return {
      kind,
      fromFact: "",
      toFact: "reference_date",
      calendar: "undecided",
      ageBasis: "completed_years",
      ...defaultReferenceBasis(openCodes),
    };
  return { kind, judgmentKey: item.id, requiresEvidence: false, guidanceSourceKey: item.sourceKey };
}

// ── العرض ──

const input =
  "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none ring-brand-600 transition focus:ring-2 disabled:bg-slate-100";
const choiceRow =
  "flex min-h-11 w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-start text-sm leading-6";
const badge = "inline-flex min-w-0 items-center rounded-full border px-2.5 py-1 text-xs font-bold";
const smallButton =
  "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl border px-3 text-xs font-black";

/** شارة القوة بنص المصدر («تظل قوة النص ظاهرة»). */
export function StrengthBadge({ strength }: { strength: Strength }) {
  return (
    <span
      data-testid="strength-badge"
      className={`${badge} ${strength === "mandatory" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-800"}`}
    >
      درجة الإلزام: {STRENGTH_LABELS_AR[strength]}
    </span>
  );
}
/** شارة اتجاه الضابط. */
export function DirectionBadge({ direction }: { direction: Direction }) {
  return (
    <span
      data-testid="direction-badge"
      className={`${badge} border-violet-200 bg-violet-50 text-violet-900`}
    >
      أثره على الطلب: {DIRECTION_LABELS_AR[direction]}
    </span>
  );
}

const FINDING_TONES: Record<PolicyFindingSeverity, string> = {
  error: "border-rose-200 bg-rose-50 text-rose-950",
  decision_required: "border-amber-200 bg-amber-50 text-amber-950",
  warning: "border-sky-200 bg-sky-50 text-sky-950",
};
const FINDING_DOTS: Record<PolicyFindingSeverity, string> = {
  error: "bg-rose-600",
  decision_required: "bg-amber-500",
  warning: "bg-sky-600",
};
/** نتائج criteria.validateDraft بثلاثة ألوان: خطأ يمنع النشر، وقرار مطلوب، وتنبيه. */
/** فشل criteria.validateDraft على نسخة محفوظة: تنبيه بالسبب وإعادة محاولة، ولا يُعرض غياب الملاحظات كأنه نجاح. */
export function FindingsErrorAlert({
  message,
  onRetry,
  className = "",
}: {
  message: string;
  onRetry?: () => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      role="alert"
      aria-labelledby={`${id}-title`}
      className={`min-w-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-950 ${className}`}
    >
      <p id={`${id}-title`} className="font-black">
        تعذر فحص النسخة: <span className="break-words font-bold">{message}</span>
      </p>
      <p className="mt-1">لا تُعرف نتائج المدقق الآن، فلا تعدّ النسخة سليمة حتى ينجح الفحص.</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className={`${smallButton} mt-2 w-full border-rose-300 bg-white text-rose-900 sm:w-auto`}
        >
          أعد المحاولة
        </button>
      )}
    </div>
  );
}

export function ValidatorFindings({
  findings,
  loading,
  title,
  emptyText = "لا ملاحظات من المدقق على هذا القسم في آخر حفظ.",
  unavailableText,
  errorMessage,
  onRetry,
}: {
  findings: readonly PolicyFinding[] | null | undefined;
  loading?: boolean;
  title: string;
  emptyText?: string;
  unavailableText?: string;
  errorMessage?: string | null;
  onRetry?: () => void;
}) {
  if (loading)
    return (
      <p role="status" className="text-xs text-slate-600">
        يجري فحص النسخة…
      </p>
    );
  if (errorMessage) return <FindingsErrorAlert message={errorMessage} onRetry={onRetry} />;
  if (!findings)
    return unavailableText ? (
      <p
        role="status"
        className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700"
      >
        {unavailableText}
      </p>
    ) : null;
  return (
    <section
      aria-label={title}
      data-testid="validator-findings"
      className="min-w-0 rounded-xl border border-slate-200 bg-white p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-black text-slate-800">{title}</p>
        <div className="flex flex-wrap gap-1">
          {POLICY_FINDING_SEVERITIES.map(severity => (
            <span key={severity} className={`${badge} ${FINDING_TONES[severity]}`}>
              <span className={`ml-1 h-2 w-2 rounded-full ${FINDING_DOTS[severity]}`} />
              {POLICY_FINDING_SEVERITY_LABELS_AR[severity]}:{" "}
              <span dir="ltr" className="tabular-nums">
                {findings.filter(item => item.severity === severity).length}
              </span>
            </span>
          ))}
        </div>
      </div>
      {findings.length ? (
        <ul className="mt-2 space-y-2">
          {findings.map((item, index) => (
            <li
              key={`${item.code}-${index}`}
              data-severity={item.severity}
              className={`break-words rounded-lg border p-2 text-xs leading-5 ${FINDING_TONES[item.severity]}`}
            >
              <b>
                {POLICY_FINDING_SEVERITY_LABELS_AR[item.severity]}
                {item.decisionCode ? (
                  <>
                    {" "}
                    (<DecisionCode code={item.decisionCode} />)
                  </>
                ) : null}
                :
              </b>{" "}
              {item.messageAr}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-brand-800">{emptyText}</p>
      )}
    </section>
  );
}

/**
 * نتائج المدقق مطوية بسطر عدّ بألوانها الثلاثة (العرض المضغوط): التحميل والفشل وغياب النسخة المحفوظة ظاهرة دائمًا، والقائمة نفسها
 * تُفتح بلمسة؛ وما يخص كل عنصر يظهر عدده في صفه.
 */
export function CollapsedValidatorFindings({
  findings,
  loading,
  title,
  unavailableText,
  errorMessage,
  onRetry,
}: {
  findings: readonly PolicyFinding[] | null | undefined;
  loading?: boolean;
  title: string;
  unavailableText?: string;
  errorMessage?: string | null;
  onRetry?: () => void;
}) {
  if (loading || errorMessage || !findings)
    return (
      <ValidatorFindings
        findings={findings}
        loading={loading}
        title={title}
        unavailableText={unavailableText}
        errorMessage={errorMessage}
        onRetry={onRetry}
      />
    );
  const errors = findings.filter(item => item.severity === "error").length;
  return (
    <details
      data-testid="validator-findings"
      aria-label={title}
      className={`min-w-0 rounded-xl border px-3 ${errors ? "border-rose-200 bg-rose-50" : "border-slate-200 bg-white"}`}
    >
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-1 text-xs font-black text-slate-800">
        <span>{title}:</span>
        {findings.length ? (
          POLICY_FINDING_SEVERITIES.map(severity => (
            <span key={severity} className={`${badge} ${FINDING_TONES[severity]}`}>
              <span className={`ml-1 h-2 w-2 rounded-full ${FINDING_DOTS[severity]}`} />
              {POLICY_FINDING_SEVERITY_LABELS_AR[severity]}:{" "}
              <span dir="ltr" className="tabular-nums">
                {findings.filter(item => item.severity === severity).length}
              </span>
            </span>
          ))
        ) : (
          <span className="text-brand-800">لا ملاحظات</span>
        )}
      </summary>
      {findings.length > 0 && (
        <ul className="space-y-2 pb-3">
          {findings.map((item, index) => (
            <li
              key={`${item.code}-${index}`}
              data-severity={item.severity}
              className={`break-words rounded-lg border p-2 text-xs leading-5 ${FINDING_TONES[item.severity]}`}
            >
              <b>
                {POLICY_FINDING_SEVERITY_LABELS_AR[item.severity]}
                {item.decisionCode ? (
                  <>
                    {" "}
                    (<DecisionCode code={item.decisionCode} />)
                  </>
                ) : null}
                :
              </b>{" "}
              {item.messageAr}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** نتائج المدقق الخاصة ببطاقة واحدة (مسارها ruleSchema.<قسم>[<رقم>]). */
const cardFindingsOf = (findings: readonly PolicyFinding[] | null | undefined, prefix: string) =>
  (findings ?? []).filter(
    item =>
      item.path === prefix ||
      item.path.startsWith(`${prefix}.`) ||
      item.path.startsWith(`${prefix}[`)
  );
/** نتائج المدقق الخاصة ببطاقة واحدة، بألوانها الثلاثة. */
function CardFindings({
  findings,
  prefix,
}: {
  findings: readonly PolicyFinding[] | null | undefined;
  prefix: string;
}) {
  const own = cardFindingsOf(findings, prefix);
  if (!own.length) return null;
  return (
    <ul aria-label="نتائج المدقق لهذا العنصر" className="space-y-1">
      {own.map((item, index) => (
        <li
          key={`${item.code}-${index}`}
          data-severity={item.severity}
          className={`break-words rounded-lg border p-2 text-xs leading-5 ${FINDING_TONES[item.severity]}`}
        >
          <b>{POLICY_FINDING_SEVERITY_LABELS_AR[item.severity]}:</b> {item.messageAr}
        </li>
      ))}
    </ul>
  );
}

function IssueList({ issues, id }: { issues: readonly DraftIssue[]; id?: string }) {
  if (!issues.length) return null;
  return (
    <ul
      id={id}
      role="alert"
      className="mt-2 list-disc space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 pr-6 text-xs leading-5 text-rose-950"
    >
      {issues.map(issue => (
        <li key={`${issue.path}-${issue.messageAr}`}>{issue.messageAr}</li>
      ))}
    </ul>
  );
}

/**
 * المصدر باسمه من «مصادر السياسة وتفسيرها». مفتاحه الداخلي (W:<سطر> مثلًا) لا يظهر لغير المدقق: المحفوظ الغائب عن القائمة خيار باسم عام
 * يبقى حتى يُستبدل. وبلا مصادر في النسخة (المرشد التعليمي) يبقى الحقل نصيًا.
 */
/** help: مفتاح بطاقة «؟»؛ يختلف باختلاف العنصر (شرط، ضابط، توجيه، شرح). */
function SourceField({
  label,
  help,
  value,
  sources,
  onChange,
  disabled,
  inline = false,
}: {
  label: string;
  help: string;
  value: string;
  sources: readonly SourceOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  /** المحرر بالشرح داخل البطاقة: قائمة دائمًا، والبند الخاص بالعنصر خيار باسمه لا بمفتاحه. */ inline?: boolean;
}) {
  const audit = useCanSeeCodes();
  const known = sources.some(source => source.sourceKey === value);
  const missing = !value
    ? "اختر البند"
    : isOwnSourceKey(value)
      ? "بند هذا العنصر نفسه (يُنشأ حين تكتب شرحه)"
      : `بند محفوظ غير موجود في «نصوص البنود وتفسيرها»${audit ? ` (${value})` : ""}`;
  return (
    <label className="block min-w-0 text-xs font-black text-slate-700">
      {label}
      <HelpTip k={help} />
      {sources.length || inline ? (
        <select
          className={input}
          value={value}
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
        >
          {!known && <option value={value}>{missing}</option>}
          {sources.map(source => (
            <option key={source.sourceKey} value={source.sourceKey}>
              {source.title}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={input}
          dir="auto"
          value={value}
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
          placeholder="اسم البند"
        />
      )}
    </label>
  );
}

/** حقيقة من القاموس باسمها العربي؛ والمفتاح المحفوظ غير المعرّف خيار باسم عام يبقى حتى يُستبدل (FactNamesContext). help: مفتاح بطاقة «؟». */
function FactKeyField({
  label,
  help,
  value,
  onChange,
  disabled,
}: {
  label: string;
  help: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const facts = useContext(FactNamesContext);
  const audit = useCanSeeCodes();
  if (!facts.length)
    return (
      <label className="block min-w-0 text-xs font-black text-slate-700">
        {label}
        <HelpTip k={help} />
        <input
          className={input}
          dir="ltr"
          value={value}
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
        />
      </label>
    );
  const known = facts.some(fact => fact.key === value);
  return (
    <label className="block min-w-0 text-xs font-black text-slate-700">
      {label}
      <HelpTip k={help} />
      <select
        className={input}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      >
        {!known && (
          <option value={value}>
            {value
              ? `معلومة غير موجودة في قاموس المفاهيم${audit ? ` (${value})` : ""}`
              : "اختر من قاموس المفاهيم"}
          </option>
        )}
        {facts.map(fact => (
          <option key={fact.key} value={fact.key}>
            {fact.name}
          </option>
        ))}
      </select>
    </label>
  );
}
const useFactName = () => {
  const facts = useContext(FactNamesContext);
  return (key: string) =>
    facts.length
      ? (facts.find(fact => fact.key === key)?.name ?? "معلومة غير معرّفة في القاموس")
      : key;
};

/** guarded: بند مفتوح، فلا يُختار إلا «غير محدد» (والقيمة الحالية تبقى ظاهرة ليصححها المحرر). */
function StrengthField({
  value,
  onChange,
  disabled,
  guarded = false,
  help,
}: {
  value: Strength;
  onChange: (value: Strength) => void;
  disabled?: boolean;
  guarded?: boolean;
  /** بطاقة «؟»: أثر الإلزام يختلف بين الشرط والضابط والتوجيه. */ help: string;
}) {
  return (
    <label className="block min-w-0 text-xs font-black text-slate-700">
      هل هذا البند ملزم؟
      <HelpTip k={help} />
      <select
        aria-label="هل هذا البند ملزم؟"
        className={input}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value as Strength)}
      >
        {STRENGTHS.map(strength => (
          <option
            key={strength}
            value={strength}
            disabled={guarded && strength !== "unspecified" && strength !== value}
          >
            {STRENGTH_LABELS_AR[strength]}
          </option>
        ))}
      </select>
      {guarded ? (
        <span
          data-testid="strength-decision-open"
          className="mt-1 block font-bold leading-5 text-amber-900"
        >
          {STRENGTH_DECISION_OPEN_REASON}
        </span>
      ) : (
        <span className="mt-1 block font-normal leading-5 text-slate-600">
          اختر اللفظ الذي ورد في النص. وحده «ملزم» يجوز أن يمنع الطلب أو يوقف قراره؛ وما سواه لا
          يمنع ولا يوقف، لكن أثر «غير معروف» الذي تختاره للشرط يبقى نافذًا.
        </span>
      )}
    </label>
  );
}

function SubjectField({
  value,
  onChange,
  disabled,
}: {
  value: ConditionSubject;
  onChange: (value: ConditionSubject) => void;
  disabled?: boolean;
}) {
  return (
    <label className="block min-w-0 text-xs font-black text-slate-700">
      موضوع الشرط
      <HelpTip k="conditions.subject" />
      <select
        aria-label="موضوع الشرط"
        className={input}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value as ConditionSubject)}
      >
        {FIELD_SUBJECTS.map(subject => (
          <option key={subject} value={subject}>
            {JUDGMENT_SCOPE_LABELS_AR[subject]}
          </option>
        ))}
      </select>
    </label>
  );
}

/** الانطباق (Predicate): مستقل عن الحقيقة. البسيط يُحرَّر هنا، والمركّب المحفوظ يُعرض بوصفه ويبقى ما لم يُستبدل صراحة. */
function PredicateField({
  value,
  onChange,
  disabled,
  help,
}: {
  value: Predicate | undefined;
  onChange: (value: Predicate | undefined) => void;
  disabled?: boolean;
  /** بطاقة «؟» للسؤال: أثر الانطباق في التوجيه (المهمة) غيره في الشرط والضابط. */ help: string;
}) {
  const id = useId();
  const factName = useFactName();
  const kind = !value
    ? "none"
    : value.op === "equals" || value.op === "in" || value.op === "item_type"
      ? value.op
      : "compound";
  const list = (text: string) =>
    text
      .split(/[،,]/)
      .map(item => item.trim())
      .filter(Boolean);
  const valueType = value?.op === "equals" ? typeof value.value : "string";
  const castValue = (text: string, type: string): string | number | boolean =>
    type === "number" ? Number(text) : type === "boolean" ? text === "true" : text;
  return (
    <fieldset className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <legend className="px-1 text-xs font-black text-slate-800">
        على أي طلبات يُطبَّق هذا الشرط؟
        <HelpTip k={help} />
      </legend>
      <p className="text-xs leading-5 text-slate-600">
        هذا يحدد هل يخص الشرط الطلب أصلًا، لا هل تحقق. الشرط الذي لا يخص الطلب يسقط عنه؛ أما «لا»
        فتعني أنه يخصه ولم يتحقق. وإن كانت المعلومة غير معروفة بقي الشرط قائمًا حتى تُعرف.
      </p>
      {kind === "compound" ? (
        <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2 text-xs leading-5 text-slate-800">
          <b>قاعدة تطبيق مركّبة محفوظة:</b>{" "}
          <span dir="auto" className="break-words">
            {describePredicate(value, factName)}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(undefined)}
            className={`${smallButton} mt-2 w-full border-slate-300 bg-white text-slate-800`}
          >
            استبدلها بقاعدة بسيطة
          </button>
        </div>
      ) : (
        <>
          <label htmlFor={`${id}-kind`} className="mt-2 block text-xs font-black text-slate-700">
            متى يُطبَّق؟
            <HelpTip k="conditions.appliesWhenKind" />
          </label>
          <select
            id={`${id}-kind`}
            className={input}
            value={kind}
            disabled={disabled}
            onChange={event => {
              const next = event.target.value;
              onChange(
                next === "none"
                  ? undefined
                  : next === "equals"
                    ? { op: "equals", factKey: "", value: "" }
                    : next === "in"
                      ? { op: "in", factKey: "", values: [] }
                      : { op: "item_type", itemTypes: [] }
              );
            }}
          >
            <option value="none">على كل طلب</option>
            <option value="equals">حين تكون معلومة بقيمة محددة</option>
            <option value="in">حين تكون معلومة إحدى عدة قيم</option>
            <option value="item_type">لأنواع بنود محددة</option>
          </select>
          {value?.op === "equals" && (
            <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-3">
              <FactKeyField
                label="المعلومة"
                help="conditions.predicateFact"
                value={value.factKey}
                disabled={disabled}
                onChange={factKey => onChange({ ...value, factKey })}
              />
              <label className="block min-w-0 text-xs font-black text-slate-700">
                نوع القيمة
                <HelpTip k="conditions.predicateValueType" />
                <select
                  className={input}
                  value={valueType}
                  disabled={disabled}
                  onChange={event =>
                    onChange({
                      ...value,
                      value: castValue(String(value.value), event.target.value),
                    })
                  }
                >
                  <option value="string">نص</option>
                  <option value="number">رقم</option>
                  <option value="boolean">نعم أو لا</option>
                </select>
              </label>
              <label className="block min-w-0 text-xs font-black text-slate-700">
                القيمة
                <HelpTip k="conditions.predicateValue" />
                {valueType === "boolean" ? (
                  <select
                    className={input}
                    value={String(value.value)}
                    disabled={disabled}
                    onChange={event => onChange({ ...value, value: event.target.value === "true" })}
                  >
                    <option value="true">نعم</option>
                    <option value="false">لا</option>
                  </select>
                ) : (
                  <input
                    className={input}
                    dir="auto"
                    inputMode={valueType === "number" ? "decimal" : undefined}
                    value={String(value.value)}
                    disabled={disabled}
                    onChange={event =>
                      onChange({ ...value, value: castValue(event.target.value, valueType) })
                    }
                  />
                )}
              </label>
            </div>
          )}
          {value?.op === "in" && (
            <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
              <FactKeyField
                label="المعلومة"
                help="conditions.predicateFact"
                value={value.factKey}
                disabled={disabled}
                onChange={factKey => onChange({ ...value, factKey })}
              />
              <label className="block min-w-0 text-xs font-black text-slate-700">
                القيم (افصل بفاصلة)
                <HelpTip k="conditions.predicateValues" />
                <input
                  className={input}
                  dir="auto"
                  value={value.values.join("، ")}
                  disabled={disabled}
                  onChange={event => onChange({ ...value, values: list(event.target.value) })}
                />
              </label>
            </div>
          )}
          {value?.op === "item_type" && (
            <fieldset className="mt-2 min-w-0">
              <legend className="text-xs font-black text-slate-700">
                أنواع البنود
                <HelpTip k="conditions.predicateItemTypes" />
              </legend>
              <div className="mt-1 grid min-w-0 gap-2 sm:grid-cols-2">
                {[
                  ...ITEM_TYPES,
                  ...value.itemTypes.filter(type => !(ITEM_TYPES as string[]).includes(type)),
                ].map(type => {
                  const checked = value.itemTypes.includes(type);
                  return (
                    <label
                      key={type}
                      data-help="none"
                      className={`${choiceRow} ${checked ? "border-brand-500 bg-brand-50" : ""}`}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-5 w-5 shrink-0"
                        checked={checked}
                        disabled={disabled}
                        onChange={event =>
                          onChange({
                            ...value,
                            itemTypes: event.target.checked
                              ? [...value.itemTypes, type]
                              : value.itemTypes.filter(item => item !== type),
                          })
                        }
                      />
                      <span className="min-w-0 break-words font-bold text-slate-900">
                        {itemTypeAr(type)}
                      </span>
                    </label>
                  );
                })}
              </div>
              <span className="mt-1 block text-xs font-normal text-slate-600">
                إن لم يُعرف نوع البند بعد بقي الشرط قائمًا ولم يسقط.
              </span>
            </fieldset>
          )}
        </>
      )}
    </fieldset>
  );
}

function RadioChoices<T extends string>({
  name,
  legend,
  help,
  value,
  choices,
  onChange,
  disabled,
  describedBy,
}: {
  name: string;
  legend: string;
  /** مفتاح بطاقة «؟» للسؤال كله؛ صفوف الخيارات بلا بطاقة. */ help?: string;
  value: T | undefined;
  choices: ReadonlyArray<{ value: T; label: string; disabled?: boolean; reason?: string | null }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const id = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="text-xs font-black text-slate-800">
        {legend}
        {help && <HelpTip k={help} />}
      </legend>
      <div
        role="radiogroup"
        aria-label={legend}
        aria-describedby={describedBy}
        className="mt-1 grid min-w-0 gap-2"
      >
        {choices.map(choice => {
          const reasonId = choice.reason ? `${id}-${choice.value}-reason` : undefined;
          return (
            <label
              key={choice.value}
              data-help="none"
              className={`${choiceRow} ${value === choice.value ? "border-brand-500 bg-brand-50" : ""} ${choice.disabled ? "opacity-70" : ""}`}
            >
              <input
                type="radio"
                name={`${name}-${id}`}
                className="mt-1 h-5 w-5 shrink-0"
                checked={value === choice.value}
                disabled={disabled || choice.disabled}
                aria-describedby={reasonId}
                onChange={() => onChange(choice.value)}
              />
              <span className="min-w-0">
                <b className="block break-words text-slate-900">{choice.label}</b>
                {choice.reason && (
                  <span id={reasonId} className="block text-xs font-bold leading-5 text-amber-900">
                    {choice.reason}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * الشرح داخل بطاقة البند: «كيف يطبّق الباحث هذا البند؟» و«المرجع في لائحتكم» يُكتبان هنا ويُحفظان
 * في «نصوص البنود وتفسيرها» بمفتاح البند بلا ربط يدوي، وهما ما يقرؤه الباحث في بطاقة الحكم قبل أن يحكم. المؤسسة التي نظامها هذا البرنامج
 * نفسه تترك المرجع فارغًا. والشرح غير إلزامي: تنبيه في المراجعة فقط.
 */
function InlineExplanation({
  itemLabel,
  sourceKey,
  source,
  sharedCount,
  onSourceChange,
  disabled,
}: {
  itemLabel: string;
  sourceKey: string;
  source: SourceRecord | undefined;
  sharedCount: number;
  onSourceChange: (source: SourceRecord) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const label = itemLabel.trim();
  // اسم البند الجديد نص الشرط نفسه (3 أحرف على الأقل كما يشترط الخادم)، ونصه الأصلي نص الشرط.
  const titleOf = () => source?.title || (label.length >= 3 ? label : `شرح «${label || "بند"}»`);
  const upsert = (patch: Partial<SourceRecord>) =>
    onSourceChange({
      sourceKey,
      title: titleOf(),
      originalText: source?.originalText ?? (label || undefined),
      clauseReference: source?.clauseReference,
      institutionalInterpretation: source?.institutionalInterpretation ?? "",
      executionMode: source?.executionMode ?? "human_judgment",
      ...patch,
    });
  return (
    <div
      data-testid="inline-explanation"
      className="min-w-0 space-y-2 rounded-xl border border-brand-200 bg-brand-50/60 p-3"
    >
      <label htmlFor={`${id}-how`} className="block text-xs font-black text-slate-800">
        كيف يطبّق الباحث هذا البند؟
        <HelpTip k="conditions.howToApply" />
      </label>
      <textarea
        id={`${id}-how`}
        aria-describedby={`${id}-how-hint`}
        className={input}
        rows={3}
        maxLength={6000}
        value={source?.institutionalInterpretation ?? ""}
        disabled={disabled}
        placeholder="مثال: «نعم» إذا أثبتت المستندات الحاجة، و«لا» إذا كان الطلب لتحسين غير ضروري. وارفع سؤالًا إذا لم تكفِ المستندات."
        onChange={event => upsert({ institutionalInterpretation: event.target.value })}
      />
      <p id={`${id}-how-hint`} className="text-xs leading-5 text-slate-600">
        يراه الباحث في بطاقة الحكم قبل أن يحكم. اكتب ما يُعدّ «نعم»، وما يُعدّ «لا»، ومتى يرفع سؤالًا إلى
        مسؤول السياسة.
      </p>
      <label htmlFor={`${id}-ref`} className="block text-xs font-black text-slate-800">
        المرجع في لائحتكم (إن وُجد)
        <HelpTip k="conditions.clauseReference" />
      </label>
      <input
        id={`${id}-ref`}
        aria-describedby={`${id}-ref-hint`}
        className={input}
        maxLength={96}
        value={source?.clauseReference ?? ""}
        disabled={disabled}
        placeholder="مثال: المادة 5 من لائحة المساعدات"
        onChange={event => upsert({ clauseReference: event.target.value })}
      />
      <p id={`${id}-ref-hint`} className="text-xs leading-5 text-slate-600">
        اتركه فارغًا إن كان هذا البرنامج نفسه هو نظامكم.
      </p>
      {sharedCount > 1 && (
        <p
          data-testid="shared-explanation"
          className="rounded-lg bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
        >
          هذا الشرح مشترك بين{" "}
          <span dir="ltr" className="tabular-nums">
            {sharedCount}
          </span>{" "}
          بنود؛ تعديله يغيّره فيها كلها.
        </p>
      )}
    </div>
  );
}

/** طريقة التقييم: نوعها ثم حقولها. date_compare بالتقويم (الافتراضي «غير محسوم») والتاريخ المرجعي المحروس بالسجل. */
function EvaluationField({
  item,
  evaluation,
  onChange,
  sources,
  openCodes,
  disabled,
  onSourceChange,
  sharedCounts,
}: {
  item: { id: string; sourceKey: string; label: string };
  evaluation: ConditionEvaluationV2;
  onChange: (value: ConditionEvaluationV2) => void;
  sources: readonly SourceOption[];
  openCodes: ReadonlySet<string> | null;
  disabled?: boolean;
  onSourceChange?: (source: SourceRecord) => void;
  sharedCounts?: ReadonlyMap<string, number>;
}) {
  const guidanceKey = guidanceKeyOf(item, evaluation);
  return (
    <div className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3">
      <RadioChoices
        name="evaluation-kind"
        legend="كيف يُعرف أن الشرط تحقق؟"
        help="conditions.evaluationKind"
        value={evaluation.kind}
        disabled={disabled}
        choices={EVALUATION_KINDS.map(kind => ({
          value: kind,
          label: EVALUATION_KIND_LABELS_AR[kind],
        }))}
        onChange={kind =>
          kind !== evaluation.kind && onChange(evaluationOfKind(kind, item, openCodes))
        }
      />
      {evaluation.kind === "fact_boolean" && (
        <FactKeyField
          label="المعلومة التي يُقرأ منها الشرط (نعم أو لا)"
          help="conditions.factBoolean"
          value={evaluation.factKey}
          disabled={disabled}
          onChange={factKey => onChange({ ...evaluation, factKey })}
        />
      )}
      {evaluation.kind === "human_judgment" && (
        <>
          {/* مفتاح الحكم (judgmentKey) رابط داخلي بأحكام الباحث يُنشأ تلقائيًا بمعرّف العنصر (evaluationOfKind)، فلا يُعرض ولا يُحرَّر: تغييره بعد النشر يفصل الأحكام المسجلة عن شرطها. */}
          <p
            data-testid="judgment-explainer"
            className="rounded-lg bg-slate-50 p-2 text-xs leading-5 text-slate-700"
          >
            يدرس الباحث هذا البند في مساحة دراسة الحالة، ويسجل حكمه بـ«نعم» أو «لا» أو «غير معروف»
            مع مبرر مكتوب. ويُربط الحكم بالبند تلقائيًا، ويقرأ الباحث الشرح أدناه قبل أن يحكم.
          </p>
          {onSourceChange ? (
            <>
              <InlineExplanation
                itemLabel={item.label}
                sourceKey={guidanceKey}
                source={sources.find(source => source.sourceKey === guidanceKey)}
                sharedCount={sharedCounts?.get(guidanceKey) ?? 1}
                disabled={disabled}
                onSourceChange={source => {
                  if (evaluation.guidanceSourceKey !== guidanceKey)
                    onChange({ ...evaluation, guidanceSourceKey: guidanceKey });
                  onSourceChange(source);
                }}
              />
              {sources.length > 0 && (
                <details className="min-w-0 rounded-xl border border-slate-200 bg-white px-3">
                  <summary className="flex min-h-11 cursor-pointer items-center text-xs font-black text-slate-700">
                    اقرأ الشرح من بند آخر (اختياري)
                  </summary>
                  <div className="pb-3">
                    <SourceField
                      inline
                      label="البند الذي يقرأ الباحث شرحه"
                      help="conditions.explanationFrom"
                      value={evaluation.guidanceSourceKey}
                      sources={sources}
                      disabled={disabled}
                      onChange={guidanceSourceKey => onChange({ ...evaluation, guidanceSourceKey })}
                    />
                  </div>
                </details>
              )}
            </>
          ) : (
            <SourceField
              label="الشرح الذي يقرؤه الباحث قبل أن يحكم"
              help="conditions.explanationSource"
              value={evaluation.guidanceSourceKey}
              sources={sources}
              disabled={disabled}
              onChange={guidanceSourceKey => onChange({ ...evaluation, guidanceSourceKey })}
            />
          )}
          <label className="flex min-h-11 items-start gap-2 text-xs font-black text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5 h-5 w-5 shrink-0"
              checked={evaluation.requiresEvidence}
              disabled={disabled}
              onChange={event =>
                onChange({ ...evaluation, requiresEvidence: event.target.checked })
              }
            />
            <span>
              يشترط الحكم دليلًا مرفقًا
              <HelpTip k="conditions.requiresEvidence" />
              <span className="block font-normal text-slate-600">
                الحكم «غير معروف» وحده يُسجَّل بلا دليل.
              </span>
            </span>
          </label>
        </>
      )}
      {evaluation.kind === "date_compare" && (
        <>
          <div className="grid min-w-0 gap-2 sm:grid-cols-3">
            <FactKeyField
              label="تاريخ البداية (من قاموس المفاهيم)"
              help="conditions.fromDate"
              value={evaluation.fromFact}
              disabled={disabled}
              onChange={fromFact => onChange({ ...evaluation, fromFact })}
            />
            <label className="block min-w-0 text-xs font-black text-slate-700">
              يُقارن بـ
              <HelpTip k="conditions.compareTo" />
              <select
                className={input}
                value={evaluation.toFact === "reference_date" ? "reference_date" : "fact"}
                disabled={disabled}
                onChange={event => {
                  const { referenceBasis: _basis, ...rest } = evaluation;
                  onChange(
                    event.target.value === "reference_date"
                      ? { ...rest, toFact: "reference_date", ...defaultReferenceBasis(openCodes) }
                      : { ...rest, toFact: "" }
                  );
                }}
              >
                <option value="reference_date">التاريخ المرجعي</option>
                <option value="fact">تاريخ من حقيقة أخرى</option>
              </select>
            </label>
            <label className="block min-w-0 text-xs font-black text-slate-700">
              أقل مدة بالسنوات المكتملة
              <HelpTip k="conditions.minYears" />
              <input
                className={input}
                dir="ltr"
                type="number"
                min="0"
                inputMode="numeric"
                value={evaluation.minYears ?? ""}
                disabled={disabled}
                onChange={event => {
                  const { minYears: _min, ...rest } = evaluation;
                  onChange(
                    event.target.value === ""
                      ? rest
                      : { ...rest, minYears: Number(event.target.value) }
                  );
                }}
              />
            </label>
          </div>
          {evaluation.toFact !== "reference_date" && (
            <FactKeyField
              label="تاريخ النهاية (من قاموس المفاهيم)"
              help="conditions.toDate"
              value={evaluation.toFact}
              disabled={disabled}
              onChange={toFact => onChange({ ...evaluation, toFact })}
            />
          )}
          <RadioChoices<Calendar>
            name="calendar"
            legend="التقويم"
            help="conditions.calendar"
            value={evaluation.calendar}
            disabled={disabled}
            choices={CALENDARS.map(calendar => ({
              value: calendar,
              label: CALENDAR_LABELS_AR[calendar],
            }))}
            onChange={calendar => onChange({ ...evaluation, calendar })}
          />
          {evaluation.calendar === "undecided" && (
            <p className="text-xs leading-5 text-slate-600">
              يبقى التقويم قرارًا مفتوحًا في سجل القرارات: يُحسب الشرط بالتقويمين، فإن اختلفا صدر «قرار
              مطلوب» بدل اختيار أحدهما.
            </p>
          )}
          {evaluation.toFact === "reference_date" && (
            <RadioChoices<ReferenceBasis>
              name="reference-basis"
              legend="التاريخ المرجعي"
              help="conditions.referenceBasis"
              value={evaluation.referenceBasis ?? "undecided"}
              disabled={disabled}
              choices={referenceBasisChoices(openCodes).map(choice => ({
                ...choice,
                label: REFERENCE_BASIS_LABELS_AR[choice.value],
              }))}
              onChange={referenceBasis => {
                const { referenceBasis: _basis, ...rest } = evaluation;
                onChange(referenceBasis === "undecided" ? rest : { ...rest, referenceBasis });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * بطاقة عنصر في المنشئ: مطوية افتراضيًا بنصها وشاراتها وعدد تنبيهاتها، فلا يصير منشئ نسخة عشرات آلاف البكسلات على الجوال
 * وتُفتح تلقائيًا ما دام فيها تنبيه أو نتيجة مدقق (ولا تُطوى وحدها حين يُصحَّح ما فيها أثناء التحرير). الحذف في جسمها المفتوح، ويُتراجع عنه.
 */
function CardShell({
  kindLabel,
  title,
  badges,
  onRemove,
  removeLabel,
  disabled,
  alertCount = 0,
  children,
}: {
  kindLabel: string;
  title: string;
  badges: React.ReactNode;
  onRemove: () => void;
  removeLabel: string;
  disabled?: boolean;
  alertCount?: number;
  children: React.ReactNode;
}) {
  const hasAlerts = alertCount > 0;
  const [open, setOpen] = useState(hasAlerts);
  useEffect(() => {
    if (hasAlerts) setOpen(true);
  }, [hasAlerts]);
  return (
    <details
      data-testid="builder-card"
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
      className="group min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4"
    >
      <summary className="flex min-h-11 min-w-0 cursor-pointer list-none items-start justify-between gap-2 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">
          <p className="text-[11px] font-black text-brand-800">{kindLabel}</p>
          <h4 className="break-words text-sm font-black text-slate-950">{title || "بلا نص بعد"}</h4>
          <div className="mt-2 flex flex-wrap gap-1">
            {badges}
            {hasAlerts && (
              <span
                data-testid="card-alert-count"
                className={`${badge} border-rose-200 bg-rose-50 text-rose-900`}
              >
                تنبيهات:{" "}
                <span dir="ltr" className="tabular-nums">
                  {alertCount}
                </span>
              </span>
            )}
          </div>
        </div>
        <span className="flex min-h-11 shrink-0 items-center gap-1 text-xs font-black text-slate-600">
          <span className="group-open:hidden">افتح</span>
          <span className="hidden group-open:inline">اطوِ</span>
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
        </span>
      </summary>
      <div className="mt-3 min-w-0 space-y-3">
        {children}
        <button
          type="button"
          aria-label={removeLabel}
          disabled={disabled}
          onClick={onRemove}
          className={`${smallButton} w-full border-rose-200 bg-rose-50 text-rose-800 disabled:opacity-50`}
        >
          <Trash2 className="h-4 w-4" aria-hidden />
          {REMOVE_TEXT_AR[kindLabel] ?? "احذف"}
        </button>
      </div>
    </details>
  );
}

const REMOVE_TEXT_AR: Readonly<Record<string, string>> = {
  شرط: "احذف هذا الشرط",
  ضابط: "احذف هذا الضابط",
  مجموعة: "احذف هذه المجموعة",
  توجيه: "احذف هذا التوجيه",
};
type RemovedItem = {
  section: "conditions" | "controls" | "groups" | "guidance";
  index: number;
  label: string;
  kindLabel: string;
  item: unknown;
  memberOf: string[];
};
/** «حُذف الشرط · تراجع» مكان البطاقة المحذوفة: حذف بلمسة واحدة يُسترد بلمسة. */
function UndoRemoval({
  removed,
  onUndo,
  onDismiss,
}: {
  removed: RemovedItem;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="undo-removal"
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-950"
    >
      <span className="min-w-0 break-words">
        {removed.section === "groups" ? "حُذفت" : "حُذف"} {removed.kindLabel} «{removed.label}»
      </span>
      <span className="flex gap-2">
        <button
          type="button"
          onClick={onUndo}
          className={`${smallButton} border-amber-300 bg-white text-amber-950`}
        >
          <Undo2 className="h-4 w-4" aria-hidden />
          تراجع
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className={`${smallButton} border-transparent bg-transparent text-slate-600`}
        >
          إخفاء
        </button>
      </span>
    </div>
  );
}

type CompactPart = "conditions" | "controls" | "groups";
const COMPACT_KIND_AR: Readonly<Record<RemovedItem["section"], string>> = {
  conditions: "شرط",
  controls: "ضابط",
  groups: "مجموعة",
  guidance: "توجيه",
};
const COMPACT_REMOVED_AR: Readonly<Record<RemovedItem["section"], string>> = {
  conditions: "الشرط",
  controls: "الضابط",
  groups: "المجموعة",
  guidance: "التوجيه",
};
const pathIssues = (issues: readonly DraftIssue[], prefix: string) =>
  issues.filter(issue => issue.path === prefix || issue.path.startsWith(`${prefix}.`));
const COMPACT_PART_SECTIONS: ReadonlyArray<
  readonly [CompactPart, ReadonlyArray<RemovedItem["section"]>]
> = [
  ["conditions", ["conditions"]],
  ["controls", ["controls"]],
  ["groups", ["groups", "guidance"]],
];
/** عدد تنبيهات قسم: تنبيهات ما قبل الحفظ ونتائج المدقق على عناصره. */
const sectionAlertCount = (
  value: ConditionsDraft,
  issues: readonly DraftIssue[],
  findings: readonly PolicyFinding[] | null | undefined,
  section: RemovedItem["section"]
) =>
  (value[section] as unknown[]).reduce<number>(
    (sum, _item, index) =>
      sum +
      pathIssues(issues, `${section}.${index}`).length +
      cardFindingsOf(findings, `ruleSchema.${section}[${index}]`).length,
    0
  );
/** الجزء الذي يُفتح أولًا في العرض المضغوط: أول جزء عليه تنبيه بالترتيب (الشروط ← الضوابط ← المجموعات والتوجيهات)، وإلا الشروط. */
const initialCompactPart = (
  value: ConditionsDraft,
  issues: readonly DraftIssue[],
  findings: readonly PolicyFinding[] | null | undefined
): CompactPart =>
  COMPACT_PART_SECTIONS.find(([, sections]) =>
    sections.some(section => sectionAlertCount(value, issues, findings, section) > 0)
  )?.[0] ?? "conditions";

export type ConditionsBuilderProps = {
  value: ConditionsDraft;
  onChange: (value: ConditionsDraft) => void;
  /** رموز السجل المفتوحة (openDecisionCodesFrom)، وnull = لم يُقرأ السجل: كل رمز يُعامل مفتوحًا. */
  openDecisionCodes: ReadonlySet<string> | null;
  sources?: readonly SourceOption[];
  findings?: readonly PolicyFinding[] | null;
  findingsLoading?: boolean;
  /** نص يُعرض مكان نتائج المدقق حين لا نسخة محفوظة (المرشد التعليمي أو مسودة لم تُحفظ). */
  findingsUnavailableText?: string;
  /** رسالة فشل criteria.validateDraft لنسخة محفوظة، وإعادة المحاولة (refetch). */
  findingsError?: string | null;
  onRetryFindings?: () => void;
  readOnly?: boolean;
  /**
   * العرض المضغوط للمحرر على الجوال: أجزاء (الشروط، الضوابط، المجموعات والتوجيهات)، وكل عنصر صف من سطر بنصه وقوته وأثر «لا»
   * وعدد تنبيهاته، يفتح درجًا سفليًا بالحقول الكاملة نفسها. بلا هذا الخيار يبقى العرض الكامل بالبطاقات المطوية التي تُفتح وحدها عند التنبيه.
   */
  compact?: boolean;
  /** أسماء الحقائق من قاموس المفاهيم: بها تُختار الحقيقة باسمها لا بمفتاحها. بلا قاموس يبقى حقل الحقيقة نصيًا. */
  facts?: readonly FactOption[];
  /**
   * يحفظ شرح البند المكتوب في بطاقته في «نصوص البنود وتفسيرها». بوجوده يُكتب الشرح داخل البطاقة؛ وبدونه (الاختبارات القديمة)
   * يبقى اختيار البند من قائمة كما كان.
   */
  onSourceChange?: (source: SourceRecord) => void;
};

/** منشئ الشروط والضوابط بالبطاقات. */
export default function ConditionsBuilder({ facts = [], ...props }: ConditionsBuilderProps) {
  return (
    <FactNamesContext.Provider value={facts}>
      <ConditionsBuilderView {...props} />
    </FactNamesContext.Provider>
  );
}

function ConditionsBuilderView({
  value,
  onChange,
  openDecisionCodes,
  sources = [],
  findings,
  findingsLoading,
  findingsUnavailableText,
  findingsError,
  onRetryFindings,
  readOnly = false,
  compact = false,
  onSourceChange,
}: Omit<ConditionsBuilderProps, "facts">) {
  const issues = conditionsDraftIssues(value, openDecisionCodes);
  // بالشرح داخل البطاقة يأخذ كل عنصر جديد بنده الخاص؛ وبدونه يُربط بأول بند في القائمة كما كان.
  const defaultSource = onSourceChange ? "" : (sources[0]?.sourceKey ?? "");
  const sharedCounts = sharedGuidanceCounts(value);
  const [removed, setRemoved] = useState<RemovedItem | null>(null);
  const [part, setPart] = useState<CompactPart>(() => initialCompactPart(value, issues, findings));
  const [editing, setEditing] = useState<{ section: RemovedItem["section"]; index: number } | null>(
    null
  );
  const alertsOf = (issuePrefix: string, findingPrefix: string) =>
    pathIssues(issues, issuePrefix).length + cardFindingsOf(findings, findingPrefix).length;
  /** حذف عنصر من قسم مع حفظه للتراجع. حذف شرط يحذفه من عضوية المجموعات أيضًا، فلا يبقى عضو غير معرّف، والتراجع يعيدها. */
  const removeAt = (section: RemovedItem["section"], index: number, kindLabel: string) => {
    const list = value[section] as Array<{ id: string; label?: string }>;
    const item = list[index];
    if (!item) return;
    const memberOf =
      section === "conditions"
        ? value.groups.filter(group => group.members.includes(item.id)).map(group => group.id)
        : [];
    setRemoved({ section, index, label: item.label || "بلا نص بعد", kindLabel, item, memberOf });
    const next = { ...value, [section]: list.filter((_, at) => at !== index) } as ConditionsDraft;
    onChange(
      section === "conditions"
        ? {
            ...next,
            groups: value.groups.map(group => ({
              ...group,
              members: group.members.filter(member => member !== item.id),
            })),
          }
        : next
    );
  };
  const undoRemove = () => {
    if (!removed) return;
    const list = [...(value[removed.section] as unknown[])];
    list.splice(Math.min(removed.index, list.length), 0, removed.item);
    const id = (removed.item as { id: string }).id;
    const next = { ...value, [removed.section]: list } as ConditionsDraft;
    onChange(
      removed.memberOf.length
        ? {
            ...next,
            groups: next.groups.map(group =>
              removed.memberOf.includes(group.id) && !group.members.includes(id)
                ? { ...group, members: [...group.members, id] }
                : group
            ),
          }
        : next
    );
    setRemoved(null);
  };
  const undoAt = (section: RemovedItem["section"], index: number) =>
    removed &&
    removed.section === section &&
    Math.min(removed.index, (value[section] as unknown[]).length) === index ? (
      <UndoRemoval
        key={`undo-${section}`}
        removed={removed}
        onUndo={undoRemove}
        onDismiss={() => setRemoved(null)}
      />
    ) : null;
  const setCondition = (index: number, patch: Partial<ConditionV2>) =>
    onChange({
      ...value,
      conditions: value.conditions.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    });
  const setControl = (index: number, patch: Partial<ControlV2>) =>
    onChange({
      ...value,
      controls: value.controls.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    });
  const setGroup = (index: number, patch: Partial<GroupDraft>) =>
    onChange({
      ...value,
      groups: value.groups.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    });
  const setGuidance = (index: number, patch: Partial<DeliberationGuidanceV2>) =>
    onChange({
      ...value,
      guidance: value.guidance.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    });
  const conditionFindings = findings
    ? findings.filter(
        item =>
          /^ruleSchema\.(conditions|controls|groups|guidance)/.test(item.path) ||
          item.code.startsWith("condition") ||
          item.code.startsWith("group") ||
          item.code.startsWith("control") ||
          item.code.startsWith("judgment")
      )
    : findings;

  // أجسام البطاقات: تُعرض في البطاقة المطوية (العرض الكامل) أو في الدرج السفلي (العرض المضغوط) بالحقول نفسها.
  const conditionBody = (condition: ConditionV2, index: number) => (
    <>
      <label className="block min-w-0 text-xs font-black text-slate-700">
        نص الشرط
        <HelpTip k="conditions.label" />
        <textarea
          className={input}
          value={condition.label}
          disabled={readOnly}
          onChange={event => setCondition(index, { label: event.target.value })}
        />
      </label>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <SourceField
          inline={Boolean(onSourceChange)}
          label="البند الذي يستند إليه الشرط"
          help="conditions.conditionSource"
          value={condition.sourceKey}
          sources={sources}
          disabled={readOnly}
          onChange={sourceKey => setCondition(index, { sourceKey })}
        />
        <SubjectField
          value={condition.subject}
          disabled={readOnly}
          onChange={subject => setCondition(index, { subject })}
        />
      </div>
      <StrengthField
        help="conditions.strength"
        value={condition.strength}
        disabled={readOnly}
        guarded={strengthDecisionGuarded("condition", condition.sourceKey, openDecisionCodes)}
        onChange={strength => setCondition(index, { strength })}
      />
      <PredicateField
        help="conditions.appliesWhen"
        value={condition.appliesWhen}
        disabled={readOnly}
        onChange={appliesWhen => {
          const { appliesWhen: _old, ...rest } = condition;
          onChange({
            ...value,
            conditions: value.conditions.map((item, at) =>
              at === index ? (appliesWhen ? { ...rest, appliesWhen } : rest) : item
            ),
          });
        }}
      />
      <EvaluationField
        item={condition}
        evaluation={condition.evaluation}
        sources={sources}
        openCodes={openDecisionCodes}
        disabled={readOnly}
        onSourceChange={onSourceChange}
        sharedCounts={sharedCounts}
        onChange={evaluation => setCondition(index, { evaluation })}
      />
      <RadioChoices<WhenFalseEffect>
        name="when-false"
        legend="ماذا يحدث إن كان «لا» (منطبق وغير متحقق)؟"
        help="conditions.whenFalse"
        value={condition.whenFalse}
        disabled={readOnly}
        choices={whenFalseChoices(
          condition.strength,
          strengthDecisionGuarded("condition", condition.sourceKey, openDecisionCodes)
        ).map(choice => ({ ...choice, label: CONDITION_EFFECT_LABELS_AR[choice.value] }))}
        onChange={whenFalse => setCondition(index, { whenFalse })}
      />
      <RadioChoices<WhenUnknownEffect>
        name="when-unknown"
        legend="ماذا يحدث إن كان «غير معروف»؟"
        help="conditions.whenUnknown"
        value={condition.whenUnknown}
        disabled={readOnly}
        choices={WHEN_UNKNOWN_EFFECTS.map(effect => ({
          value: effect,
          label: CONDITION_EFFECT_LABELS_AR[effect],
        }))}
        onChange={whenUnknown => setCondition(index, { whenUnknown })}
      />
      <label className="flex min-h-11 items-start gap-2 text-xs font-black text-slate-700">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0"
          checked={Boolean(condition.general)}
          disabled={readOnly}
          onChange={event => {
            const { general: _general, ...rest } = condition;
            onChange({
              ...value,
              conditions: value.conditions.map((item, at) =>
                at === index ? (event.target.checked ? { ...rest, general: true } : rest) : item
              ),
            });
          }}
        />
        <span>
          شرط عام
          <HelpTip k="conditions.general" />
          <span className="block font-normal text-slate-600">
            شرط مستقل لا يدخل مجموعات البدائل.
          </span>
        </span>
      </label>
      <IssueList issues={pathIssues(issues, `conditions.${index}`)} />
      <CardFindings findings={findings} prefix={`ruleSchema.conditions[${index}]`} />
    </>
  );
  const controlBody = (control: ControlV2, index: number) => (
    <>
      <label className="block min-w-0 text-xs font-black text-slate-700">
        نص الضابط
        <HelpTip k="conditions.controlLabel" />
        <textarea
          className={input}
          value={control.label}
          disabled={readOnly}
          onChange={event => setControl(index, { label: event.target.value })}
        />
      </label>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <SourceField
          inline={Boolean(onSourceChange)}
          label="البند الذي يستند إليه الضابط"
          help="conditions.controlSource"
          value={control.sourceKey}
          sources={sources}
          disabled={readOnly}
          onChange={sourceKey => setControl(index, { sourceKey })}
        />
        <SubjectField
          value={control.subject}
          disabled={readOnly}
          onChange={subject => setControl(index, { subject })}
        />
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <StrengthField
          help="conditions.controlStrength"
          value={control.strength}
          disabled={readOnly}
          guarded={strengthDecisionGuarded("control", control.sourceKey, openDecisionCodes)}
          onChange={strength => setControl(index, { strength })}
        />
        <label className="block min-w-0 text-xs font-black text-slate-700">
          هل يقوّي الطلب أم يضعفه؟
          <HelpTip k="conditions.direction" />
          <select
            aria-label="هل يقوّي الطلب أم يضعفه؟"
            className={input}
            value={control.direction}
            disabled={readOnly}
            onChange={event => setControl(index, { direction: event.target.value as Direction })}
          >
            {DIRECTIONS.map(direction => (
              <option
                key={direction}
                value={direction}
                disabled={
                  strengthDecisionGuarded("control", control.sourceKey, openDecisionCodes) &&
                  direction !== "unspecified" &&
                  direction !== control.direction
                }
              >
                {DIRECTION_LABELS_AR[direction]}
              </option>
            ))}
          </select>
          <span className="mt-1 block font-normal text-slate-600">
            اتركه «غير محدد» ما لم تحدده المؤسسة.
          </span>
        </label>
      </div>
      <PredicateField
        help="conditions.appliesWhen"
        value={control.appliesWhen}
        disabled={readOnly}
        onChange={appliesWhen => {
          const { appliesWhen: _old, ...rest } = control;
          onChange({
            ...value,
            controls: value.controls.map((item, at) =>
              at === index ? (appliesWhen ? { ...rest, appliesWhen } : rest) : item
            ),
          });
        }}
      />
      <EvaluationField
        item={control}
        evaluation={control.evaluation}
        sources={sources}
        openCodes={openDecisionCodes}
        disabled={readOnly}
        onSourceChange={onSourceChange}
        sharedCounts={sharedCounts}
        onChange={evaluation => setControl(index, { evaluation })}
      />
      <IssueList issues={pathIssues(issues, `controls.${index}`)} />
      <CardFindings findings={findings} prefix={`ruleSchema.controls[${index}]`} />
    </>
  );
  const groupBody = (group: GroupDraft, index: number) => (
    <>
      <label className="block min-w-0 text-xs font-black text-slate-700">
        اسم المجموعة
        <HelpTip k="conditions.groupLabel" />
        <input
          className={input}
          value={group.label ?? ""}
          disabled={readOnly}
          onChange={event => setGroup(index, { label: event.target.value })}
        />
      </label>
      <RadioChoices<GroupMode>
        name="group-mode"
        legend="متى تتحقق المجموعة؟"
        help="conditions.groupMode"
        value={group.mode}
        disabled={readOnly}
        choices={GROUP_MODES.map(mode => ({ value: mode, label: GROUP_MODE_LABELS_AR[mode] }))}
        onChange={mode => {
          const { k: _k, ...rest } = group;
          onChange({
            ...value,
            groups: value.groups.map((item, at) =>
              at === index
                ? mode === "k_of_n"
                  ? {
                      ...rest,
                      mode,
                      k: Math.min(Math.max(1, group.k ?? 1), Math.max(1, group.members.length)),
                    }
                  : { ...rest, mode }
                : item
            ),
          });
        }}
      />
      {group.mode === "k_of_n" && (
        <label className="block min-w-0 text-xs font-black text-slate-700">
          العدد المطلوب من الأعضاء
          <HelpTip k="conditions.groupK" />
          <input
            className={input}
            dir="ltr"
            type="number"
            min="1"
            max={Math.max(1, group.members.length)}
            inputMode="numeric"
            value={group.k ?? ""}
            disabled={readOnly}
            onChange={event => setGroup(index, { k: Number(event.target.value) })}
          />
        </label>
      )}
      <fieldset className="min-w-0">
        <legend className="text-xs font-black text-slate-800">
          الأعضاء
          <HelpTip k="conditions.groupMembers" />
        </legend>
        <div className="mt-1 grid min-w-0 gap-2">
          {value.conditions.map(condition => {
            const checked = group.members.includes(condition.id);
            return (
              <label
                key={condition.id}
                data-help="none"
                className={`${choiceRow} ${condition.general && !checked ? "opacity-70" : ""}`}
              >
                <input
                  type="checkbox"
                  className="mt-1 h-5 w-5 shrink-0"
                  checked={checked}
                  disabled={readOnly || (Boolean(condition.general) && !checked)}
                  onChange={event =>
                    setGroup(index, {
                      members: event.target.checked
                        ? [...group.members, condition.id]
                        : group.members.filter(member => member !== condition.id),
                    })
                  }
                />
                <span className="min-w-0">
                  <b className="block break-words text-slate-900">
                    {condition.label || "شرط بلا نص بعد"}
                  </b>
                  {condition.general && (
                    <span className="block text-xs font-bold text-amber-900">
                      شرط عام لا يدخل مجموعات البدائل.
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          {value.conditions.length === 0 && (
            <p className="text-xs text-slate-600">أضف شروطًا أولًا.</p>
          )}
        </div>
      </fieldset>
      <RadioChoices<EmptyGroupPolicy>
        name="empty-policy"
        legend="إن لم ينطبق أي عضو (اختيار إلزامي)"
        help="conditions.emptyPolicy"
        value={group.emptyPolicy}
        disabled={readOnly}
        choices={EMPTY_GROUP_POLICIES.map(policy => ({
          value: policy,
          label: EMPTY_GROUP_POLICY_LABELS_AR[policy],
        }))}
        onChange={emptyPolicy => setGroup(index, { emptyPolicy })}
      />
      <IssueList issues={pathIssues(issues, `groups.${index}`)} />
      <CardFindings findings={findings} prefix={`ruleSchema.groups[${index}]`} />
    </>
  );
  const guidanceBody = (item: DeliberationGuidanceV2, index: number) => (
    <>
      <label className="block min-w-0 text-xs font-black text-slate-700">
        نص التوجيه
        <HelpTip k="conditions.guidanceLabel" />
        <textarea
          className={input}
          value={item.label}
          disabled={readOnly}
          onChange={event => setGuidance(index, { label: event.target.value })}
        />
      </label>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <SourceField
          inline={Boolean(onSourceChange)}
          label="البند الذي يستند إليه التوجيه"
          help="conditions.guidanceSource"
          value={item.sourceKey}
          sources={sources}
          disabled={readOnly}
          onChange={sourceKey => setGuidance(index, { sourceKey })}
        />
        <label className="block min-w-0 text-xs font-black text-slate-700">
          المهمة التي ينشئها
          <HelpTip k="conditions.guidanceTask" />
          <select
            className={input}
            value={item.taskType ?? ""}
            disabled={readOnly}
            onChange={event =>
              setGuidance(index, {
                taskType: (event.target.value || null) as GuidanceTaskType | null,
              })
            }
          >
            <option value="">متابعة (الافتراضي)</option>
            {GUIDANCE_TASK_TYPES.filter(
              type => type !== "follow_up" || item.taskType === "follow_up"
            ).map(type => (
              <option key={type} value={type}>
                {CASE_TASK_TYPE_LABELS_AR[type]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <StrengthField
        help="conditions.guidanceStrength"
        value={item.strength}
        disabled={readOnly}
        onChange={strength => setGuidance(index, { strength })}
      />
      <PredicateField
        help="conditions.guidanceAppliesWhen"
        value={item.appliesWhen}
        disabled={readOnly}
        onChange={appliesWhen => {
          const { appliesWhen: _old, ...rest } = item;
          onChange({
            ...value,
            guidance: value.guidance.map((entry, at) =>
              at === index ? (appliesWhen ? { ...rest, appliesWhen } : rest) : entry
            ),
          });
        }}
      />
      <IssueList issues={pathIssues(issues, `guidance.${index}`)} />
      <CardFindings findings={findings} prefix={`ruleSchema.guidance[${index}]`} />
    </>
  );
  const groupBadges = (group: GroupDraft) => (
    <>
      <span className={`${badge} border-sky-200 bg-sky-50 text-sky-900`}>
        {GROUP_MODE_LABELS_AR[group.mode]}
        {group.mode === "k_of_n" && group.k ? (
          <>
            {" "}
            (<span dir="ltr">{group.k}</span>)
          </>
        ) : null}
      </span>
      {group.emptyPolicy ? (
        <span className={`${badge} border-slate-200 bg-white text-slate-700`}>
          إن لم ينطبق أي عضو: {EMPTY_GROUP_POLICY_LABELS_AR[group.emptyPolicy]}
        </span>
      ) : (
        <span className={`${badge} border-rose-200 bg-rose-50 text-rose-900`}>
          سياسة المجموعة الفارغة لم تُختر
        </span>
      )}
    </>
  );
  const add = (section: RemovedItem["section"]) => {
    const next =
      section === "conditions"
        ? { ...value, conditions: [...value.conditions, newCondition(value, defaultSource)] }
        : section === "controls"
          ? { ...value, controls: [...value.controls, newControl(value, defaultSource)] }
          : section === "groups"
            ? { ...value, groups: [...value.groups, newGroup(value)] }
            : { ...value, guidance: [...value.guidance, newGuidance(value, defaultSource)] };
    onChange(next);
    // في العرض المضغوط يُفتح درج العنصر الجديد مباشرة ليُكتب نصه.
    if (compact) setEditing({ section, index: (value[section] as unknown[]).length });
  };
  const addButton = (section: RemovedItem["section"], label: string, tone: string) =>
    !readOnly && (
      <button type="button" onClick={() => add(section)} className={`${smallButton} ${tone}`}>
        <Plus className="h-4 w-4" aria-hidden />
        {label}
      </button>
    );

  if (compact) {
    const sectionAlerts = (section: RemovedItem["section"]) =>
      sectionAlertCount(value, issues, findings, section);
    const tabs: Array<SubStepItem<CompactPart>> = [
      {
        key: "conditions",
        label: "الشروط",
        count: value.conditions.length,
        alerts: sectionAlerts("conditions"),
      },
      {
        key: "controls",
        label: "الضوابط",
        count: value.controls.length,
        alerts: sectionAlerts("controls"),
      },
      {
        key: "groups",
        label: "المجموعات والتوجيهات",
        count: value.groups.length + value.guidance.length,
        alerts: sectionAlerts("groups") + sectionAlerts("guidance"),
      },
    ];
    /** صف من سطر: النص، وتحته ملخص القوة والأثر، وعدد التنبيهات؛ يفتح درج التحرير الكامل. */
    const row = (
      section: RemovedItem["section"],
      index: number,
      kindLabel: string,
      title: string,
      summary: string,
      alertCount: number
    ) => (
      <React.Fragment key={`${section}-${index}`}>
        {undoAt(section, index)}
        <li>
          <button
            type="button"
            data-testid="builder-row"
            onClick={() => setEditing({ section, index })}
            aria-label={`${kindLabel} ${index + 1}: ${title || "بلا نص بعد"}${alertCount ? `، تنبيهات ${alertCount}` : ""}`}
            className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-start ${alertCount ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-black text-slate-900">
                {title || "بلا نص بعد"}
              </span>
              <span className="block truncate text-xs text-slate-600">{summary}</span>
            </span>
            {alertCount > 0 && (
              <span
                data-testid="row-alert-count"
                className={`${badge} shrink-0 border-rose-200 bg-white text-rose-900`}
              >
                <span dir="ltr" className="tabular-nums">
                  {alertCount}
                </span>
              </span>
            )}
            <ChevronLeft className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
          </button>
        </li>
      </React.Fragment>
    );
    const list = (section: RemovedItem["section"], rows: React.ReactNode[], empty: string) => (
      <>
        {rows.length ? (
          <ul className="space-y-2">{rows}</ul>
        ) : (
          <p className="rounded-xl bg-white p-3 text-xs text-slate-600">{empty}</p>
        )}
        {undoAt(section, (value[section] as unknown[]).length)}
      </>
    );
    const sheetItem = editing
      ? (value[editing.section] as Array<{ id: string; label?: string }>)[editing.index]
      : undefined;
    const sheetKind = editing ? COMPACT_KIND_AR[editing.section] : "";
    const sheetBody =
      !editing || !sheetItem
        ? null
        : editing.section === "conditions"
          ? conditionBody(sheetItem as ConditionV2, editing.index)
          : editing.section === "controls"
            ? controlBody(sheetItem as ControlV2, editing.index)
            : editing.section === "groups"
              ? groupBody(sheetItem as GroupDraft, editing.index)
              : guidanceBody(sheetItem as DeliberationGuidanceV2, editing.index);
    return (
      <section
        aria-label="منشئ الشروط والضوابط"
        data-testid="conditions-builder"
        data-compact="true"
        className="min-w-0 space-y-3 rounded-2xl border border-brand-200 bg-brand-50/50 p-3 sm:p-4"
      >
        <div>
          <h3 className="font-black text-brand-950">الشروط والضوابط والمجموعات والتوجيهات</h3>
          <p className="mt-1 text-xs leading-5 text-slate-700">
            «غير معروف» لا تصير «لا»، والضابط لا يعطي نقاطًا ولا يمنع، والقرار لأصحابه.
          </p>
        </div>
        <CollapsedValidatorFindings
          title="نتائج المدقق للشروط (آخر حفظ)"
          findings={conditionFindings}
          loading={findingsLoading}
          unavailableText={findingsUnavailableText}
          errorMessage={findingsError}
          onRetry={onRetryFindings}
        />
        {issues.length > 0 && (
          <details
            open
            data-testid="builder-issues"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs text-rose-950"
          >
            <summary className="flex min-h-11 cursor-pointer items-center font-black">
              تنبيهات قبل الحفظ (
              <span dir="ltr" className="tabular-nums">
                {issues.length}
              </span>
              )
            </summary>
            <div className="pb-3">
              <IssueList issues={issues} />
            </div>
          </details>
        )}
        <SubSteps label="أجزاء الشروط والضوابط" items={tabs} current={part} onChange={setPart} />
        {part === "conditions" && (
          <section aria-label="الشروط" className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-black text-slate-900">
                الشروط (
                <span dir="ltr" className="tabular-nums">
                  {value.conditions.length}
                </span>
                )
              </h4>
              {addButton("conditions", "أضف شرطًا", "border-brand-300 bg-white text-brand-900")}
            </div>
            {list(
              "conditions",
              value.conditions.map((condition, index) =>
                row(
                  "conditions",
                  index,
                  "شرط",
                  condition.label,
                  `الإلزام: ${STRENGTH_LABELS_AR[condition.strength]} · أثر «لا»: ${CONDITION_EFFECT_LABELS_AR[condition.whenFalse]}${condition.general ? " · شرط عام" : ""}`,
                  alertsOf(`conditions.${index}`, `ruleSchema.conditions[${index}]`)
                )
              ),
              "لا شروط بعد."
            )}
          </section>
        )}
        {part === "controls" && (
          <section aria-label="الضوابط" className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-black text-slate-900">
                الضوابط (
                <span dir="ltr" className="tabular-nums">
                  {value.controls.length}
                </span>
                )
              </h4>
              {addButton("controls", "أضف ضابطًا", "border-violet-300 bg-white text-violet-900")}
            </div>
            <p className="text-xs leading-5 text-slate-600">
              يُعرض الضابط بأثره على الطلب ودرجة إلزامه، بلا نقاط ولا منع.
            </p>
            {list(
              "controls",
              value.controls.map((control, index) =>
                row(
                  "controls",
                  index,
                  "ضابط",
                  control.label,
                  `الإلزام: ${STRENGTH_LABELS_AR[control.strength]} · أثره: ${DIRECTION_LABELS_AR[control.direction]}`,
                  alertsOf(`controls.${index}`, `ruleSchema.controls[${index}]`)
                )
              ),
              "لا ضوابط بعد."
            )}
          </section>
        )}
        {part === "groups" && (
          <>
            <section aria-label="المجموعات" className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-black text-slate-900">
                  مجموعات البدائل (
                  <span dir="ltr" className="tabular-nums">
                    {value.groups.length}
                  </span>
                  )
                </h4>
                {addButton("groups", "أضف مجموعة", "border-sky-300 bg-white text-sky-900")}
              </div>
              {list(
                "groups",
                value.groups.map((group, index) =>
                  row(
                    "groups",
                    index,
                    "مجموعة",
                    group.label || "مجموعة بلا اسم",
                    `${GROUP_MODE_LABELS_AR[group.mode]}${group.mode === "k_of_n" && group.k ? ` (${group.k})` : ""} · ${group.emptyPolicy ? `إن لم ينطبق أي عضو: ${EMPTY_GROUP_POLICY_LABELS_AR[group.emptyPolicy]}` : "سياسة المجموعة الفارغة لم تُختر"}`,
                    alertsOf(`groups.${index}`, `ruleSchema.groups[${index}]`)
                  )
                ),
                "لا مجموعات بعد."
              )}
            </section>
            <section aria-label="توجيهات المداولة" className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-black text-slate-900">
                  توجيهات المداولة (
                  <span dir="ltr" className="tabular-nums">
                    {value.guidance.length}
                  </span>
                  )
                </h4>
                {addButton("guidance", "أضف توجيهًا", "border-amber-300 bg-white text-amber-900")}
              </div>
              {list(
                "guidance",
                value.guidance.map((item, index) =>
                  row(
                    "guidance",
                    index,
                    "توجيه",
                    item.label,
                    `الإلزام: ${STRENGTH_LABELS_AR[item.strength]} · ${CASE_TASK_TYPE_LABELS_AR[item.taskType ?? "follow_up"]}`,
                    alertsOf(`guidance.${index}`, `ruleSchema.guidance[${index}]`)
                  )
                ),
                "لا توجيهات بعد."
              )}
            </section>
          </>
        )}
        <ActionSheet
          open={Boolean(editing && sheetItem)}
          onOpenChange={open => {
            if (!open) setEditing(null);
          }}
          title={`${sheetKind}: ${sheetItem?.label || "بلا نص بعد"}`}
        >
          {editing && sheetItem && (
            <div data-testid="builder-sheet" className="min-w-0 space-y-3">
              {editing.section === "groups" && (
                <div className="flex flex-wrap gap-1">{groupBadges(sheetItem as GroupDraft)}</div>
              )}
              {sheetBody}
              <button
                type="button"
                aria-label={`حذف ${sheetKind} ${sheetItem.label || "بلا نص بعد"}`}
                disabled={readOnly}
                onClick={() => {
                  const at = editing;
                  setEditing(null);
                  removeAt(at.section, at.index, COMPACT_REMOVED_AR[at.section]);
                }}
                className={`${smallButton} w-full border-rose-200 bg-rose-50 text-rose-800 disabled:opacity-50`}
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                {REMOVE_TEXT_AR[sheetKind] ?? "احذف"}
              </button>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className={`${smallButton} w-full border-brand-900 bg-brand-900 text-white`}
              >
                تم
              </button>
            </div>
          )}
        </ActionSheet>
      </section>
    );
  }

  return (
    <section
      aria-label="منشئ الشروط والضوابط"
      data-testid="conditions-builder"
      className="min-w-0 space-y-4 rounded-2xl border border-brand-200 bg-brand-50/50 p-3 sm:p-4"
    >
      <div>
        <h3 className="font-black text-brand-950">الشروط والضوابط والمجموعات والتوجيهات</h3>
        <p className="mt-1 text-xs leading-5 text-slate-700">
          يُقرأ كل شرط بثلاثة أسئلة بالترتيب: هل يخص هذا الطلب؟ ثم هل تحقق؟ ثم هل الدليل كافٍ؟ «غير
          معروف» لا تصير «لا» أبدًا، والضابط لا يعطي نقاطًا ولا يمنع. ولا يصير الطلب «مستوفيًا» آليًا:
          القرار للجنة.
        </p>
      </div>
      <ValidatorFindings
        title="نتائج المدقق للشروط (آخر حفظ)"
        findings={conditionFindings}
        loading={findingsLoading}
        unavailableText={findingsUnavailableText}
        errorMessage={findingsError}
        onRetry={onRetryFindings}
      />
      {issues.length > 0 && (
        <div>
          <p className="text-xs font-black text-rose-900">
            تنبيهات قبل الحفظ (
            <span dir="ltr" className="tabular-nums">
              {issues.length}
            </span>
            )
          </p>
          <IssueList issues={issues} />
        </div>
      )}

      <section aria-label="الشروط" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-black text-slate-900">
            الشروط (
            <span dir="ltr" className="tabular-nums">
              {value.conditions.length}
            </span>
            )
          </h4>
          {addButton("conditions", "أضف شرطًا", "border-brand-300 bg-white text-brand-900")}
        </div>
        {value.conditions.length === 0 && (
          <p className="rounded-xl bg-white p-3 text-xs text-slate-600">لا شروط بعد.</p>
        )}
        {value.conditions.map((condition, index) => (
          <React.Fragment key={`${condition.id}-${index}`}>
            {undoAt("conditions", index)}
            <CardShell
              kindLabel="شرط"
              title={condition.label}
              disabled={readOnly}
              alertCount={alertsOf(`conditions.${index}`, `ruleSchema.conditions[${index}]`)}
              removeLabel={`حذف الشرط ${condition.label || "بلا نص بعد"}`}
              onRemove={() => removeAt("conditions", index, "الشرط")}
              badges={
                <>
                  <StrengthBadge strength={condition.strength} />
                  <span className={`${badge} border-slate-200 bg-white text-slate-700`}>
                    أثر «لا»: {CONDITION_EFFECT_LABELS_AR[condition.whenFalse]}
                  </span>
                  {condition.general && (
                    <span className={`${badge} border-sky-200 bg-sky-50 text-sky-900`}>
                      شرط عام
                    </span>
                  )}
                </>
              }
            >
              {conditionBody(condition, index)}
            </CardShell>
          </React.Fragment>
        ))}
        {undoAt("conditions", value.conditions.length)}
      </section>

      <section aria-label="الضوابط" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-black text-slate-900">
            الضوابط (
            <span dir="ltr" className="tabular-nums">
              {value.controls.length}
            </span>
            )
          </h4>
          {addButton("controls", "أضف ضابطًا", "border-violet-300 bg-white text-violet-900")}
        </div>
        <p className="text-xs leading-5 text-slate-600">
          يُعرض الضابط للباحث في دراسة الحالة بأثره على الطلب ودرجة إلزامه، بلا نقاط ولا منع.
        </p>
        {value.controls.map((control, index) => (
          <React.Fragment key={`${control.id}-${index}`}>
            {undoAt("controls", index)}
            <CardShell
              kindLabel="ضابط"
              title={control.label}
              disabled={readOnly}
              alertCount={alertsOf(`controls.${index}`, `ruleSchema.controls[${index}]`)}
              removeLabel={`حذف الضابط ${control.label || "بلا نص بعد"}`}
              onRemove={() => removeAt("controls", index, "الضابط")}
              badges={
                <>
                  <StrengthBadge strength={control.strength} />
                  <DirectionBadge direction={control.direction} />
                </>
              }
            >
              {controlBody(control, index)}
            </CardShell>
          </React.Fragment>
        ))}
        {undoAt("controls", value.controls.length)}
      </section>

      <section aria-label="المجموعات" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-black text-slate-900">
            مجموعات البدائل (
            <span dir="ltr" className="tabular-nums">
              {value.groups.length}
            </span>
            )
          </h4>
          {addButton("groups", "أضف مجموعة", "border-sky-300 bg-white text-sky-900")}
        </div>
        {value.groups.map((group, index) => (
          <React.Fragment key={`${group.id}-${index}`}>
            {undoAt("groups", index)}
            <CardShell
              kindLabel="مجموعة"
              title={group.label || "مجموعة بلا اسم"}
              disabled={readOnly}
              alertCount={alertsOf(`groups.${index}`, `ruleSchema.groups[${index}]`)}
              removeLabel={`حذف المجموعة ${group.label || "بلا اسم"}`}
              onRemove={() => removeAt("groups", index, "المجموعة")}
              badges={groupBadges(group)}
            >
              {groupBody(group, index)}
            </CardShell>
          </React.Fragment>
        ))}
        {undoAt("groups", value.groups.length)}
      </section>

      <section aria-label="توجيهات المداولة" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-black text-slate-900">
            توجيهات المداولة (
            <span dir="ltr" className="tabular-nums">
              {value.guidance.length}
            </span>
            )
          </h4>
          {addButton("guidance", "أضف توجيهًا", "border-amber-300 bg-white text-amber-900")}
        </div>
        <p className="text-xs leading-5 text-slate-600">
          يُنشئ التوجيه مهمة في دراسة الحالة لكل طلب يخصه. مهمة التوجيه الملزم توقف القرار حتى تُغلق،
          وغير الملزم لا يوقفه ويُكتب سبب عدم تنفيذه.
        </p>
        {value.guidance.map((item, index) => (
          <React.Fragment key={`${item.id}-${index}`}>
            {undoAt("guidance", index)}
            <CardShell
              kindLabel="توجيه"
              title={item.label}
              disabled={readOnly}
              alertCount={alertsOf(`guidance.${index}`, `ruleSchema.guidance[${index}]`)}
              removeLabel={`حذف التوجيه ${item.label || "بلا نص بعد"}`}
              onRemove={() => removeAt("guidance", index, "التوجيه")}
              badges={<StrengthBadge strength={item.strength} />}
            >
              {guidanceBody(item, index)}
            </CardShell>
          </React.Fragment>
        ))}
        {undoAt("guidance", value.guidance.length)}
      </section>
    </section>
  );
}
