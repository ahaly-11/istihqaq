/**
 * لغة الشروط والضوابط في RuleSchemaV2.
 * أنواع وقيم مشتركة: يستوردها المحرك (server/rules/v2/{conditions,groups,controls,judgments}.ts)، والمدقق
 * (server/domain/policyValidationV2.ts)، والأحكام والمهام (casework.ts)، والواجهة (ConditionsBuilder وJudgmentCard). لا منطق
 * تقييم هنا: دوال نقية صغيرة لقواعد وحدها، فلا يكتبها كل مسار بطريقته.
 *
 * لكل شرط ثلاثة نواتج منفصلة: هل ينطبق، وما الحقيقة، وهل يكفي دليلها. فالجواب «لا» غير عدم الانطباق، والمجهول يبقى مجهولًا
 * حتى يُعرف، والشرط غير الملزم يُسأل عنه ولا يمنع.
 */
import type {
  FactSourceKind,
  FieldSubject,
  JudgmentResult,
  Strength,
} from "../workflow/versioning";

export type { Strength } from "../workflow/versioning";

/** اتجاه الضابط: داعم، أو معاكس، أو مختلط، أو غير محدد إلى أن يُعتمد (الضوابط الملتبسة تبقى unspecified). */
export const DIRECTIONS = ["supporting", "opposing", "mixed", "unspecified"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** موضوع الشرط (الشخص أو الأسرة أو الطلب أو بند معين)، بقيم field_definitions.subject نفسها. */
export type ConditionSubject = FieldSubject;

/**
 * التقويم وأساس العمر: إعدادان مُصدَّران في
 * النسخة لكل شرط زمني، لا قيمة حرفية في الكود. undecided (رمز قراره age-calendar): يُحسب الشرط بالتقويمين، فإن اتفقا استُعملت النتيجة
 * وإن اختلفا صدر decision_required بدل اختيار أحدهما (مثل عقد «مضت عليه سنتان» يتحقق هجريًا لا ميلاديًا).
 */
export const CALENDARS = ["gregorian", "hijri_umm_al_qura", "undecided"] as const;
export type Calendar = (typeof CALENDARS)[number];
export const AGE_BASES = ["completed_years"] as const;
export type AgeBasis = (typeof AGE_BASES)[number];
/** رمز قرار التقويم في السجل حين يختلف التقويمان. */
export const CALENDAR_DECISION_CODE = "age-calendar";

/**
 * التاريخ المرجعي لشرط date_compare بـ toFact = "reference_date". إعداد
 * مُصدَّر في النسخة لكل شرط زمني كالتقويم، لا قيمة حرفية في الكود:
 *  - undecided (الافتراضي حين يغيب، ورمز قراره condition-reference-date): يُحسب الشرط بتاريخين، التاريخ المرجعي للطلب (ctx.referenceDate) وتاريخ
 *    التقييم (ctx.evaluationDate)، فإن اتفقا استُعملت النتيجة، وإن اختلفا صدر decision_required بدل اختيار أحدهما
 *    وإن غاب أحدهما فالحقيقة unknown بالرمز نفسه.
 *  - application_reference_date: التاريخ المرجعي للطلب وحده (versionReferenceDate، وإلا submittedAt)، وعنوانه في الواجهة «تاريخ تقديم الطلب».
 *    حُسم إلى تاريخ تقديم الطلب، فهذه قيمة كل شرط زمني جديد. والقيمتان متطابقتان لقاعدة اختيار
 *    النسخة submitted_at؛ أما قاعدة completed_at فتكتب versionReferenceDate تاريخ اكتمال التحقق (server/domain/versionSelection.ts).
 *  - evaluation_date: تاريخ التقييم وحده (يوم الرياض لـ ctx.evaluationDate).
 * القيمتان الصريحتان لا تُنشران ما دام مفتوحًا في السجل (المدقق)، فلا يختار مسار ولا محرر قيمة قرار مفتوح.
 */
export const REFERENCE_BASES = [
  "undecided",
  "application_reference_date",
  "evaluation_date",
] as const;
export type ReferenceBasis = (typeof REFERENCE_BASES)[number];
/** رمز قرار التاريخ المرجعي في السجل حين يختلف التاريخان. */
export const REFERENCE_DATE_DECISION_CODE = "condition-reference-date";
/**
 * رمز قرار قوة الشروط واتجاه الضوابط في السجل (تصرفه الآمن «unspecified»). ما دام
 * مفتوحًا لا يختار محرر ولا مسار قوة أو منعًا أو اتجاهًا للبنود المعنية (conditionProgramStrengthDecisionFields في shared/fixtures/programs/conditionPrograms.ts).
 */
export const STRENGTH_SPECIALS_DECISION_CODE = "condition-strength";

/**
 * شرط الانطباق (appliesWhen): مستقل عن الحقيقة. يُقرأ من بيانات الطلب أو الحقائق المعتمدة، أو من نوع البند (الملكية شرط
 * لبند الترميم وحده). عدم معرفة قيمة الانطباق يعطي applicability = unknown، لا not_applicable.
 */
export type Predicate =
  | { op: "equals"; factKey: string; value: string | number | boolean }
  | { op: "in"; factKey: string; values: ReadonlyArray<string | number> }
  | { op: "item_type"; itemTypes: readonly string[] }
  | { op: "all"; predicates: readonly Predicate[] }
  | { op: "any"; predicates: readonly Predicate[] }
  | { op: "not"; predicate: Predicate };

/** طريقة تقييم الشرط أو الضابط. factKey مفتاح حقيقة (application_facts.fieldKey) أو حقل في بيانات الطلب. */
export type ConditionEvaluationV2 =
  | { kind: "fact_boolean"; factKey: string }
  | {
      kind: "date_compare";
      fromFact: string;
      toFact: string | "reference_date";
      minYears?: number;
      calendar: Calendar;
      ageBasis: AgeBasis;
      /** لـ toFact = "reference_date" وحده؛ غيابه = undecided. */ referenceBasis?: ReferenceBasis;
    }
  | {
      kind: "human_judgment";
      judgmentKey: string;
      requiresEvidence: boolean;
      guidanceSourceKey: string;
    };
export type ConditionEvaluationKind = ConditionEvaluationV2["kind"];

/** أثر «لا» (whenFalse): block مسموح فقط إن كانت القوة mandatory، والمدقق يرفض غيره (strengthMayBlock). */
export const WHEN_FALSE_EFFECTS = ["block", "inform", "refer"] as const;
export type WhenFalseEffect = (typeof WHEN_FALSE_EFFECTS)[number];
/** أثر «غير معروف» (whenUnknown): طلب دليل أو إحالة؛ لا تتحول «غير معروف» إلى «لا» أبدًا. */
export const WHEN_UNKNOWN_EFFECTS = ["request_evidence", "refer"] as const;
export type WhenUnknownEffect = (typeof WHEN_UNKNOWN_EFFECTS)[number];

/**
 * الشرط. sourceKey يربطه بنص المصدر الذي اشتُق منه الشرط (مثل "template:2:id"). general = شرط عام لا يدخل مجموعات البدائل (والمدقق
 * يرفض إدخاله). partial: حقيقة جزئية تثبت جزء الشرط وحده (مثلًا: تاريخ الدين يثبت المدة ولا يثبت أنه بلا جدولة).
 */
export type ConditionV2 = {
  id: string;
  label: string;
  sourceKey: string;
  subject: ConditionSubject;
  itemTypes?: readonly string[];
  appliesWhen?: Predicate;
  evaluation: ConditionEvaluationV2;
  strength: Strength;
  whenFalse: WhenFalseEffect;
  whenUnknown: WhenUnknownEffect;
  partial?: { factKey: string; meaning: string };
  general?: boolean;
};

/** الضابط: لا نقاط ولا منع، ويُعرض باتجاهه وقوته دائمًا للباحث واللجنة. */
export type ControlV2 = {
  id: string;
  label: string;
  sourceKey: string;
  subject: ConditionSubject;
  appliesWhen?: Predicate;
  direction: Direction;
  strength: Strength;
  evaluation: ConditionEvaluationV2;
};

/** تجميع الشروط: جميعها، أو أحدها، أو عدد منها. emptyPolicy إلزامي: لا قبول تلقائي لمجموعة بلا عنصر منطبق. */
export const GROUP_MODES = ["all", "any", "k_of_n"] as const;
export type GroupMode = (typeof GROUP_MODES)[number];
export const EMPTY_GROUP_POLICIES = ["optional_skip", "requires_study", "ineligible"] as const;
export type EmptyGroupPolicy = (typeof EMPTY_GROUP_POLICIES)[number];
export type ConditionGroupV2 = {
  id: string;
  label?: string;
  mode: GroupMode;
  k?: number;
  members: readonly string[];
  emptyPolicy: EmptyGroupPolicy;
};

/**
 * توجيه المداولة: توصية مثل «يفضل التفاوض» أو «إذا أمكن السداد للدائن» أو «يمكن البحث عن عروض أقل» تتحول إلى
 * مهمة ذات مسؤول ونتيجة وسبب لعدم التنفيذ. تنشئ مهمة بالقوة نفسها وblocksDecision بحسب taskBlocksDecision،
 * ولا تصير شرطًا قاطعًا إلا بقرار تعديل سياسة. السقف (مبلغ كل برنامج) ليس توجيهًا: هو قاعدة المبلغ mandatory في الجداول المالية.
 */
export const GUIDANCE_TASK_TYPES = ["negotiation", "lower_quote", "follow_up"] as const;
export type GuidanceTaskType = (typeof GUIDANCE_TASK_TYPES)[number];
export type DeliberationGuidanceV2 = {
  id: string;
  label: string;
  sourceKey: string;
  strength: Strength;
  taskType: GuidanceTaskType | null;
  appliesWhen?: Predicate;
};

// ── ناتج التقييم (يكتبه المحرك في outputs، وتعرضه الواجهة، ويقرؤه مسار الأحكام والمهام للآثار) ──

export const APPLICABILITY_VALUES = ["applicable", "not_applicable", "unknown"] as const;
export type Applicability = (typeof APPLICABILITY_VALUES)[number];
export const TRUTH_VALUES = ["true", "false", "unknown", "unverifiable", "partial"] as const;
export type Truth = (typeof TRUTH_VALUES)[number];
export const EVIDENCE_SUFFICIENCY_VALUES = ["sufficient", "insufficient", "not_required"] as const;
export type EvidenceSufficiency = (typeof EVIDENCE_SUFFICIENCY_VALUES)[number];

/** الأثر الذي أعطاه ناتج الشرط (للعرض والآثار): none عند التحقق أو عدم الانطباق. */
export const CONDITION_EFFECTS = [
  "none",
  "block",
  "inform",
  "refer",
  "request_evidence",
  "decision_required",
] as const;
export type ConditionEffect = (typeof CONDITION_EFFECTS)[number];

/** نتيجة التقويمين لشرط date_compare بتقويم undecided (للعرض: «ميلاديًا لا، هجريًا نعم»). */
export type CalendarComparison = { gregorian: boolean | null; hijri: boolean | null };

/**
 * ما تحتاجه بطاقة الحكم البشري لتسجيل الحكم: مفتاحه في النسخة، وهل الدليل إلزامي، ومفتاح التفسير المعتمد
 * policy_sources (يعرضه casework.overview في guidance قبل درج الحكم). يملؤه المحرك من condition.evaluation حين kind = human_judgment.
 */
export type JudgmentRequestV2 = {
  judgmentKey: string;
  requiresEvidence: boolean;
  guidanceSourceKey: string;
};

export type ConditionOutcomeV2 = {
  id: string;
  label: string;
  sourceKey: string;
  /** موضوع الشرط في النسخة: نطاق الحكم الوحيد المقبول في recordJudgment (judgmentScopeError). */
  subject: ConditionSubject;
  /** طريقة التقييم: الواجهة تعرض درج الحكم لـ human_judgment وحده. */
  evaluationKind: ConditionEvaluationKind;
  /** لتقييم human_judgment وحده (وغيابه لغيره). */
  judgment?: JudgmentRequestV2;
  strength: Strength;
  applicability: Applicability;
  truth: Truth;
  evidence: EvidenceSufficiency;
  effect: ConditionEffect;
  decisionCode?: string;
  calendar?: CalendarComparison;
  /** الحكم البشري الذي بُني عليه الناتج (human_judgments.id)، إن كان التقييم حكمًا. */
  judgmentId?: number;
  /** نص الجزء المثبت حين truth = partial. */
  partialMeaning?: string;
  /** شرح عربي قصير للباحث واللجنة. */
  explanationAr: string;
};
export type ControlOutcomeV2 = Omit<ConditionOutcomeV2, "effect"> & { direction: Direction };

/**
 * نتيجة المجموعة (أربع قيم): «غير محسوم لنقص المعلومة» (unknown) غير «معلوم وغير متحقق لكنه غير مانع»
 * (not_satisfied_non_blocking)، فلا يولّد طلب دليل لا لزوم له. مثال البوابة: عضو غير ملزم false في مجموعة all يعطي
 * not_satisfied_non_blocking لا unknown.
 */
export const GROUP_RESULTS = ["true", "false", "unknown", "not_satisfied_non_blocking"] as const;
export type GroupResult = (typeof GROUP_RESULTS)[number];
// label لا يكتبه المحرك؛ تضيفه قراءة casework.overview من اسم المجموعة في إصدار السياسة ليراه الباحث.
export type GroupOutcomeV2 = {
  id: string;
  label?: string;
  mode: GroupMode;
  k?: number;
  result: GroupResult;
  applicableMembers: string[];
  emptyPolicyApplied: EmptyGroupPolicy | null;
  explanationAr: string;
};

/**
 * نتيجة نمط conditions_controls_committee: ineligible لشرط mandatory بأثر block وحقيقته false ودليله كافٍ (ولا يُعد قرارًا
 * يسجل الرئيس عدم الأهلية بشريًا)، وincomplete لـ unknown بأثر request_evidence، وneeds_review لما عدا ذلك. لا eligible آليًا أبدًا.
 */
export const CONDITIONS_PATTERN_RESULTS = ["ineligible", "incomplete", "needs_review"] as const;
export type ConditionsPatternResult = (typeof CONDITIONS_PATTERN_RESULTS)[number];

/** ملخص الشروط في outputs (evaluate.ts: EvaluationOutputs.conditions وconditionsSummary). عدّاد «نعم» للمعلومة فقط. */
export type ConditionsSummaryV2 = {
  controls: ControlOutcomeV2[];
  groups: GroupOutcomeV2[];
  patternResult: ConditionsPatternResult | null;
  yesCount: number;
  noCount: number;
  unknownCount: number;
};

// ── الأحكام البشرية (human_judgments) ──

/** كل حكم يحفظ نتيجته ومبرره وأدلته وصاحبه وتاريخه ونطاقه؛ والمبرر 20 حرفًا على الأقل يفرضها الخادم. */
export const JUDGMENT_RATIONALE_MIN = 20;
export const JUDGMENT_RATIONALE_MAX = 4000;
/** الحكم كما يقرؤه المحرك (ctx.judgments): الأحدث غير المنسوخ لكل (judgmentKey، scope، scopeRefId). */
export type JudgmentForEngine = {
  id: number;
  judgmentKey: string;
  scope: ConditionSubject;
  scopeRefId: number | null;
  result: JudgmentResult;
  evidenceCount: number;
};
/** صف human_judgments كما يقرؤه currentJudgments (evidenceIds من عمود json: مصفوفة معرّفات، وغيرها يُعد بلا دليل). */
export type JudgmentRowV2 = {
  id: number;
  judgmentKey: string;
  scope: ConditionSubject;
  scopeRefId: number | null;
  result: JudgmentResult;
  evidenceIds: unknown;
  supersedesJudgmentId: number | null;
};
/**
 * الأحكام السارية للمحرك (نقية، يستعملها loadConditionContext في server/workflow/conditionContext.ts): يُستبعد كل حكم نسخه حكم
 * لاحق (supersedesJudgmentId)، ثم يؤخذ الأحدث (أكبر id) لكل (judgmentKey، scope، scopeRefId). الترتيب الناتج بالمفتاح ثم النطاق ثم المرجع،
 * فيبقى evaluate حتميًا. لا محو: التصحيح حكم جديد، والقديم باقٍ للتدقيق.
 */
export function currentJudgments(rows: readonly JudgmentRowV2[]): JudgmentForEngine[] {
  const superseded = new Set(
    rows.map(row => row.supersedesJudgmentId).filter((id): id is number => typeof id === "number")
  );
  const latest = new Map<string, JudgmentRowV2>();
  for (const row of rows) {
    if (superseded.has(row.id)) continue;
    const slot = `${row.judgmentKey}|${row.scope}|${row.scopeRefId ?? ""}`;
    const current = latest.get(slot);
    if (!current || row.id > current.id) latest.set(slot, row);
  }
  return Array.from(latest.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => ({
      id: row.id,
      judgmentKey: row.judgmentKey,
      scope: row.scope,
      scopeRefId: row.scopeRefId,
      result: row.result,
      evidenceCount: Array.isArray(row.evidenceIds) ? row.evidenceIds.length : 0,
    }));
}

/**
 * الحقيقة كما يقرؤها المحرك (ctx.facts): مفتاحها وقيمتها وحالة دليلها، وفترتها (لا تعارض قبل مطابقة الفترة) ومصدرها
 * (رسمي ثم مستند ثم إقرار). التواريخ Date محلية منتصف الليل. الحقائق المنسوخة (supersedesFactId) مستبعدة.
 */
export type ConditionFactV2 = {
  id: number;
  fieldKey: string;
  value: unknown;
  evidenceState: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  sourceKind: FactSourceKind | null;
};

/** حقيقة الحكم: متحقق → true، وغير متحقق → false، وجزئي → partial، وغير معروف → unknown. */
export function judgmentTruth(result: JudgmentResult): Truth {
  switch (result) {
    case "satisfied":
      return "true";
    case "not_satisfied":
      return "false";
    case "partial":
      return "partial";
    case "unknown":
      return "unknown";
  }
}

// ── هدف الحكم ونطاقه: مصدر واحد لـ recordJudgment والمحرك والواجهة ──

/** الشرط أو الضابط الذي يُسجَّل عليه الحكم في نسخة: من تعريفه في ruleSchema، لا من مدخل المستخدم. */
export type JudgmentTargetV2 = {
  judgmentKey: string;
  kind: "condition" | "control";
  id: string;
  label: string;
  sourceKey: string;
  subject: ConditionSubject;
  strength: Strength;
  requiresEvidence: boolean;
  guidanceSourceKey: string;
};

const judgmentEvaluationOf = (item: {
  evaluation?: unknown;
}): Extract<ConditionEvaluationV2, { kind: "human_judgment" }> | null => {
  const evaluation = item.evaluation as { kind?: unknown; judgmentKey?: unknown } | undefined;
  return evaluation &&
    evaluation.kind === "human_judgment" &&
    typeof evaluation.judgmentKey === "string"
    ? (evaluation as Extract<ConditionEvaluationV2, { kind: "human_judgment" }>)
    : null;
};

/**
 * أهداف الحكم في نسخة (شروطها ثم ضوابطها بتقييم human_judgment)، بترتيب التعريف. ruleSchema غير v2 أو بلا شروط = []. المفتاح المكرر بموضوع
 * أو إلزام دليل مختلف خطأ في المدقق، فلا يختار judgmentTargetFor بين تعريفين متعارضين إلا الأشد: requiresEvidence إن طلبه أيهما.
 */
export function judgmentTargetsOf(ruleSchema: unknown): JudgmentTargetV2[] {
  const rule = (ruleSchema ?? {}) as {
    schemaVersion?: unknown;
    conditions?: unknown;
    controls?: unknown;
  };
  if (rule.schemaVersion !== 2) return [];
  const collect = (items: unknown, kind: JudgmentTargetV2["kind"]): JudgmentTargetV2[] =>
    (Array.isArray(items) ? (items as Array<ConditionV2 | ControlV2>) : []).flatMap(item => {
      const evaluation = judgmentEvaluationOf(item);
      return evaluation
        ? [
            {
              judgmentKey: evaluation.judgmentKey,
              kind,
              id: item.id,
              label: item.label,
              sourceKey: item.sourceKey,
              subject: item.subject,
              strength: item.strength,
              requiresEvidence: evaluation.requiresEvidence === true,
              guidanceSourceKey: evaluation.guidanceSourceKey,
            },
          ]
        : [];
    });
  return [...collect(rule.conditions, "condition"), ...collect(rule.controls, "control")];
}

/** هدف الحكم بمفتاحه في النسخة، أو null إن لم يعرّفه شرط ولا ضابط بتقييم human_judgment (recordJudgment: BAD_REQUEST). */
export function judgmentTargetFor(
  ruleSchema: unknown,
  judgmentKey: string
): JudgmentTargetV2 | null {
  const matches = judgmentTargetsOf(ruleSchema).filter(
    target => target.judgmentKey === judgmentKey
  );
  if (!matches.length) return null;
  return { ...matches[0], requiresEvidence: matches.some(target => target.requiresEvidence) };
}

/**
 * نطاق الحكم المقبول: يساوي موضوع الشرط في النسخة، وscopeRefId = null دائمًا. لا جداول للأفراد ولا للبنود قبل
 * الجداول المالية، والمحرك يقيّم كل شرط مرة واحدة ويقرأ حكمه بـ (judgmentKey، subject، null)، فمرجع لا يُحمَّل في الخادم يُرفض ولا يُخزَّن.
 * يعيد رسالة عربية (BAD_REQUEST في recordJudgment) أو null.
 */
export function judgmentScopeError(
  target: Pick<JudgmentTargetV2, "subject" | "label"> | null,
  input: { scope: ConditionSubject; scopeRefId?: number | null }
): string | null {
  if (!target) return "لا يعرّف إصدار السياسة المطبق على هذا الطلب حكمًا بشريًا بهذا المفتاح.";
  if (input.scope !== target.subject)
    return `نطاق الحكم يجب أن يطابق موضوع الشرط «${target.label}» في إصدار السياسة.`;
  if (input.scopeRefId !== undefined && input.scopeRefId !== null)
    return "لا يُقبل مرجع لفرد أو بند في الحكم قبل تفعيل جداول الأفراد والبنود؛ سجّل الحكم على موضوع الشرط دون مرجع.";
  return null;
}

/** التفسير المعتمد الذي يسترشد به الموظف قبل الحكم: صف policy_sources لنسخة الطلب (loadPolicyGuidance). */
export type PolicyGuidanceSourceV2 = {
  sourceKey: string;
  title: string;
  clauseReference: string | null;
  originalText: string | null;
  institutionalInterpretation: string;
};

// ── القواعد المشتركة (المدقق والمحرك والمهام) ──

/** hard_block أو whenFalse = block لا يصدر إلا من شرط قوته mandatory. */
export const strengthMayBlock = (strength: Strength): boolean => strength === "mandatory";
/**
 * ربط القوة بالمهام: المهمة الملزمة المفتوحة تحجب القرار (caseworkBlockers)، وغير الملزمة (يفضل، إذا أمكن، يمكن، غير ملزم
 * غير محدد) لا تحجب (blocksDecision = 0). المهام القائمة بلا قوة تبقى حاجبة كما كانت (0019: الافتراضي 1).
 */
export const taskBlocksDecision = (strength: Strength | null | undefined): 0 | 1 =>
  strength === null || strength === undefined || strength === "mandatory" ? 1 : 0;
/** القوى التي تظهر للباحث واللجنة شارةً بنصها الأصلي (تظل قوة النص ظاهرة): كلها، ومنها unspecified. */
export const STRENGTH_SOURCE_PHRASES_AR: Readonly<Record<Strength, string>> = {
  mandatory: "ملزم",
  non_binding: "غير ملزم",
  preferred: "يفضل",
  if_possible: "إذا أمكن",
  permissive: "يمكن",
  unspecified: "غير محدد",
};
