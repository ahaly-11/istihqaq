import { and, eq, inArray, ne } from "drizzle-orm";
import {
  applicationEvents,
  completionRequests,
  deliberationPackages,
  humanJudgments,
  verificationAttempts,
  type completionRequestSourceValues,
} from "../../drizzle/schema";
import { isDictionaryDecisionCode } from "@shared/rules/dictionaryV2";
import type { EligibilityStatus, VerificationStatus } from "@shared/workflow/axes";
import type { FactSourceKind } from "@shared/workflow/versioning";
import { currentPeriodSlot, factSlotKey, factSourceRank } from "../rules/v2/factPriority";
import { eligibilityFromOutcome, type EvaluationOutcome } from "@shared/workflow/legacyState";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import type { DbOrTx } from "../db";
import {
  CASEWORK_EVENT_TYPES,
  CASEWORK_EXCLUDED_COMPLETION_SOURCE,
  caseworkActorsFrom,
} from "./separationOfDuties";

export type PolicyFact = {
  fieldKey: string;
  value: unknown;
  valueKind: "declared" | "verified" | "derived" | "human_judgment";
  applicability: "applicable" | "not_applicable" | "unknown";
  isPolicyValue: number;
  recordedAt: Date;
  /** المصدر والفترة (الترحيل 0020)؛ غيابهما (الحقائق القائمة) = بلا ترجيح بالمصدر، فيبقى الأحدث تسجيلًا. */
  id?: number;
  sourceKind?: FactSourceKind | null;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  supersedesFactId?: number | null;
};

/** blocksDecision (الترحيل 0019): 0 للمهمة غير الملزمة فلا تحجب اكتمال الدراسة ولا القرار؛ غيابه أو 1 = حاجبة (القائم). */
export type CaseworkTask = {
  status: "open" | "in_progress" | "completed" | "cancelled";
  title: string;
  blocksDecision?: number | null;
};
export type CaseworkEvidence = {
  state: "requested" | "received" | "verified" | "rejected" | "conflicting";
  title: string;
};

export function factScalarValue(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "value" in value)
    return (value as { value: unknown }).value;
  return value;
}

/** خانة الترجيح ورتبة المصدر من المصدر الواحد الذي يقرؤه المحرك أيضًا (server/rules/v2/factPriority.ts). */
export { factPeriodKey, factSlotKey, factSourceRank } from "../rules/v2/factPriority";

/**
 * الحقائق المعتمدة للسياسة بترتيب تطبيقها: وافق الدارس صراحة على استعمالها (isPolicyValue)، منطبقة، غير مصرح بها وحدها، وغير منسوخة.
 * بعد مطابقة الفترة، بالترجيح نفسه الذي يقرأ به المحرك (factPriority.ts):
 *  - في الخانة الواحدة (المفهوم والفترة) تبقى المعتمدة الأعلى رتبة وحدها، فلا يغلب مستندٌ أحدث تسجيلًا مصدرًا رسميًا معتمدًا للفترة نفسها؛
 *    وما بلا مصدر (القائم) لا يُحسب في خانة فيها معتمدة مرتبة، وفي خانة كلها بلا مصدر يبقى على ترتيب السجل كما كان.
 *  - الخانة الجارية لكل مفهوم (currentPeriodSlot، كما يقرأ المحرك: الأحدث فترةً بين المؤرخة، والخانة بلا فترة بترتيب التسجيل) في آخر
 *    الترتيب، وكل ما عداها قبلها بوقت التسجيل ثم المعرّف؛ فآخر قيمة للمفهوم (ما يدمجه policyDataFromFacts) من الخانة الجارية، لا الأحدث
 *    تسجيلًا من فترة أقدم. وداخل الخانة الترتيب بالتسجيل (outrankedAdoptions يأخذ آخرها).
 */
export function adoptedPolicyFacts<T extends PolicyFact>(facts: readonly T[]): T[] {
  const superseded = new Set(
    facts.map(fact => fact.supersedesFactId).filter((id): id is number => typeof id === "number")
  );
  const accepted = facts.filter(
    fact =>
      fact.isPolicyValue === 1 &&
      fact.applicability === "applicable" &&
      ["verified", "derived", "human_judgment"].includes(fact.valueKind) &&
      !(typeof fact.id === "number" && superseded.has(fact.id))
  );
  const best = new Map<string, number>();
  for (const fact of accepted) {
    if (!fact.sourceKind) continue;
    const slot = factSlotKey(fact);
    const rank = factSourceRank(fact.sourceKind);
    if (!best.has(slot) || rank < best.get(slot)!) best.set(slot, rank);
  }
  const kept = accepted.filter(fact =>
    fact.sourceKind
      ? factSourceRank(fact.sourceKind) === best.get(factSlotKey(fact))
      : !best.has(factSlotKey(fact))
  );
  const recordOrder = (left: T, right: T) =>
    left.recordedAt.getTime() - right.recordedAt.getTime() || (left.id ?? 0) - (right.id ?? 0);
  const current = new Set<T>();
  for (const fieldKey of Array.from(new Set(kept.map(fact => fact.fieldKey))))
    for (const fact of currentPeriodSlot(
      kept.filter(item => item.fieldKey === fieldKey),
      recordOrder
    ))
      current.add(fact);
  return kept.sort(
    (left, right) =>
      Number(current.has(left)) - Number(current.has(right)) || recordOrder(left, right)
  );
}

/**
 * لا تستبدل البيانات المصرح بها إلا بقيمة وافق الدارس صراحة على استعمالها في قراءة السياسة (adoptedPolicyFacts).
 * لكل مفهوم القيمة الأخيرة في ترتيب adoptedPolicyFacts: من الخانة الجارية، وفيها الأعلى رتبة ثم الأحدث تسجيلًا (بعد مطابقة الفترة).
 */
export function policyDataFromFacts(
  applicantData: Record<string, unknown>,
  facts: PolicyFact[]
): Record<string, unknown> {
  return adoptedPolicyFacts(facts).reduce<Record<string, unknown>>(
    (data, fact) => ({ ...data, [fact.fieldKey]: factScalarValue(fact.value) }),
    { ...applicantData }
  );
}

/** المهمة الحاجبة: مفتوحة أو جارية، وليست غير ملزمة (blocksDecision = 0: «يفضل» و«يمكن» لا تصير شرطًا قاطعًا). */
export const isBindingOpenTask = (task: CaseworkTask) =>
  (task.status === "open" || task.status === "in_progress") && task.blocksDecision !== 0;

/** لا يجوز تثبيت قرار نهائي بينما توجد مهمة ملزمة أو حالة دليل تحتاج عملًا بشريًا. المهمة غير الملزمة (blocksDecision = 0) لا تحجب. */
export function caseworkBlockers(tasks: CaseworkTask[], evidence: CaseworkEvidence[]): string[] {
  const openTasks = tasks.filter(isBindingOpenTask);
  const openEvidence = evidence.filter(
    item => item.state === "requested" || item.state === "received" || item.state === "conflicting"
  );
  const reasons = [
    ...openTasks.map(task => `المهمة «${task.title}» لم تُغلق بنتيجة موثقة.`),
    ...openEvidence.map(
      item =>
        `الدليل «${item.title}» حالته ${item.state === "requested" ? "مطلوب" : item.state === "received" ? "مستلم ولم يوثق" : "متعارض"}.`
    ),
  ];
  return reasons;
}

/** سبب التوقف الذي تكتبه T12 حين لا يكتمل التحقق: الأدق أولًا (التعارض، ثم الدليل المطلوب، ثم المهمة، ثم الاستكمال المفتوح، ثم المعلومة الناقصة). */
export type PolicyStopReason = Extract<
  StopReasonCode,
  | "data_conflict"
  | "evidence_pending"
  | "open_mandatory_task"
  | "missing_documents"
  | "missing_data"
  | "unmapped_option"
>;

export const OPEN_COMPLETION_BLOCKER =
  "طلب استكمال مفتوح بانتظار المتقدم؛ لا يكتمل التحقق قبل استكماله أو انقضاء مهلته.";

/**
 * هل طلب الاستكمال المفتوح «بانتظار المتقدم» فيحجب T12؟ نعم لكل مصدر له مهلة ومسار خروج (T06، أو T09 عند انقضاء المهلة، أو T07):
 * researcher وdecision_more_information وcommittee_return وappeal. ولا لـ legacy_migration (0017): بند عام بلا مهلة ولا إغلاق
 * وسببه الأصلي مهام الباحث وأدلته، فلو حجب لبقي الطلب «ناقصًا» أبدًا. فتخرج T12 منه حين تزول الحواجب
 * وتلغيه البطاقة (CANCEL_COMPLETION_WHEN_LEFT_INCOMPLETE: cancel_open يلغي الطلب المفتوح ولو بلا مهلة).
 */
type CompletionRequestSource = (typeof completionRequestSourceValues)[number];
export const isApplicantPendingCompletion = (request: { source: CompletionRequestSource }) =>
  request.source !== "legacy_migration";

/**
 * محاور T12: الأهلية من التقييم، والتحقق مكتمل إن لم توجد حواجب. دالة نقية يستدعيها معالج apply_policy بعد إنشاء الآثار.
 * - الأهلية من نتيجة التقييم (eligibilityFromOutcome).
 * - التحقق: «مكتمل» إن لم يبق حاجب ولم يكن التقييم ناقصًا؛ و«متعارض» مع دليل متعارض؛ وإلا «جارٍ». فحاجب جديد يعيد المكتمل إلى «جارٍ».
 * - طلب الاستكمال المفتوح بانتظار المتقدم (isApplicantPendingCompletion) حاجب: T12 لا تسحبه منه ضمنًا. التحقق الناقص يبقى ناقصًا ما بقي
 *   حاجب أو نقص، ولا يُلمس سبب توقفه (stopReasonCode = undefined)، فيبقى الثابت I8 محققًا. ويخرج منه T06 (استكمال المتقدم)، أو T09 عند
 *   انقضاء المهلة ثم T10، أو انسحاب المتقدم. ولا إجراء موظف لإلغاء طلب استكمال في مرحلة الدراسة.
 * - الطلب المرحّل (legacy_migration) ليس حاجبًا: تخرج T12 من «ناقص» بلا حاجب آخر، فتلغي البطاقة الطلب المرحّل.
 * - stopReasonCode: null يمسح السبب عند الاكتمال، وundefined يتركه كما هو.
 * - المهمة غير الملزمة (blocksDecision = 0) لا تحجب الاكتمال ولا تعطي open_mandatory_task.
 * - decisionCodes رموز outputs.decisionRequired للتقييم. حين يكون الناتج غير ذلك «مكتمل» بلا سبب، ورمز منها رمز
 *   ربط القاموس (isDictionaryDecisionCode: category-names أو category-names-...)، فالسبب unmapped_option والتحقق مكتمل (والإحالة من needs_review): خيار بلا ربط
 * معتمد يُحال ولا يأخذ نقاطًا. ورموز القرار الأخرى لا يمسها (يوقفها T13 بـ decision_required).
 */
export function policyApplicationAxes(input: {
  currentVerification: VerificationStatus;
  outcome: EvaluationOutcome;
  tasks: CaseworkTask[];
  evidence: CaseworkEvidence[];
  openCompletionRequests: ReadonlyArray<{ source: CompletionRequestSource }>;
  decisionCodes?: readonly string[];
}): {
  eligibility: EligibilityStatus;
  verification: VerificationStatus;
  stopReasonCode: PolicyStopReason | null | undefined;
  blockers: string[];
} {
  const completionOpen = input.openCompletionRequests.some(isApplicantPendingCompletion);
  const blockers = [
    ...caseworkBlockers(input.tasks, input.evidence),
    ...(completionOpen ? [OPEN_COMPLETION_BLOCKER] : []),
  ];
  const eligibility = eligibilityFromOutcome(input.outcome);
  const incompleteEvaluation = input.outcome === "incomplete";
  if (input.currentVerification === "incomplete" && (blockers.length > 0 || incompleteEvaluation))
    return { eligibility, verification: "incomplete", stopReasonCode: undefined, blockers };
  if (input.evidence.some(item => item.state === "conflicting"))
    return { eligibility, verification: "conflicting", stopReasonCode: "data_conflict", blockers };
  if (input.evidence.some(item => item.state === "requested" || item.state === "received"))
    return {
      eligibility,
      verification: "in_progress",
      stopReasonCode: "evidence_pending",
      blockers,
    };
  if (input.tasks.some(isBindingOpenTask))
    return {
      eligibility,
      verification: "in_progress",
      stopReasonCode: "open_mandatory_task",
      blockers,
    };
  // طلب مفتوح والتحقق غير «ناقص» (خرق للثابت I8 لا ينتجه مسار سليم): لا اكتمال، ولا تدخل T12 «ناقص» بنفسها.
  if (completionOpen)
    return {
      eligibility,
      verification: "in_progress",
      stopReasonCode: "missing_documents",
      blockers,
    };
  if (incompleteEvaluation)
    return { eligibility, verification: "in_progress", stopReasonCode: "missing_data", blockers };
  if ((input.decisionCodes ?? []).some(isDictionaryDecisionCode))
    return { eligibility, verification: "complete", stopReasonCode: "unmapped_option", blockers };
  return { eligibility, verification: "complete", stopReasonCode: null, blockers };
}

type DecisiveRule = {
  factors: ReadonlyArray<{ fieldId: string; stage: string }>;
  exceptions?: ReadonlyArray<{ fieldId: string }>;
};

/**
 * هل المعلومة «شرط للحسم في هذه المرحلة»؟ نعم إن قرأها عامل في مرحلة المتقدم أو الدراسة من النسخة المثبتة، أو قرأها استثناء.
 * عوامل مرحلة اللجنة (التصويت) لا تُقرأ عند الدراسة، والمعلومة خارج القاعدة غير حاسمة: تستكمل الأعمال الأخرى ولا يُعلَّق شيء.
 */
export function isDecisiveFactKey(rule: DecisiveRule, factKey: string): boolean {
  return (
    rule.factors.some(
      factor =>
        factor.fieldId === factKey && (factor.stage === "applicant" || factor.stage === "review")
    ) || (rule.exceptions ?? []).some(exception => exception.fieldId === factKey)
  );
}

/** مرجع دليل البديل الذي يعلّق القرار المعتمد على معلومة متعذرة التحقق، في application_evidence.externalReference (≤ 255). */
export const unverifiableHoldReference = (versionId: number, factKey: string) =>
  `unverifiable:${versionId}:${factKey}`;

/**
 * «من درس الطلب» لهذا الطلب (القاعدتان 2 و7) عبر caseworkActorsFrom: الباحث المسند، وفاعلو أحداث CASEWORK_EVENT_TYPES
 * ومن طلب استكمالًا، ومن سجّل محاولة تحقق. يُستدعى داخل معاملة المنفّذ (tx) أو بقاعدة القراءة. ويُضاف إليهم منشئو الحزم والأحكام البشرية.
 */
export async function loadCaseworkActors(
  db: DbOrTx,
  application: { id: number; assignedCaseWorkerId?: number | null }
): Promise<number[]> {
  const [events, requests, attempts, packages, judgments] = await Promise.all([
    db
      .select({ actorUserId: applicationEvents.actorUserId })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, application.id),
          inArray(applicationEvents.eventType, [...CASEWORK_EVENT_TYPES])
        )
      ),
    db
      .select({ requestedByUserId: completionRequests.requestedByUserId })
      .from(completionRequests)
      .where(
        and(
          eq(completionRequests.applicationId, application.id),
          ne(completionRequests.source, CASEWORK_EXCLUDED_COMPLETION_SOURCE)
        )
      ),
    db
      .select({ attemptedByUserId: verificationAttempts.attemptedByUserId })
      .from(verificationAttempts)
      .where(eq(verificationAttempts.applicationId, application.id)),
    db
      .select({ recommendedByUserId: deliberationPackages.recommendedByUserId })
      .from(deliberationPackages)
      .where(eq(deliberationPackages.applicationId, application.id)),
    // مسجل الحكم البشري دارس، كما في loadCaseworkActors في entryChecks.ts.
    db
      .select({ recordedByUserId: humanJudgments.recordedByUserId })
      .from(humanJudgments)
      .where(eq(humanJudgments.applicationId, application.id)),
  ]);
  return caseworkActorsFrom({
    assignedCaseWorkerId: application.assignedCaseWorkerId ?? null,
    eventActorIds: events.map(row => row.actorUserId),
    completionRequesterIds: requests.map(row => row.requestedByUserId),
    verificationAttemptActorIds: attempts.map(row => row.attemptedByUserId),
    packageRecommenderIds: packages.map(row => row.recommendedByUserId),
    judgmentRecorderIds: judgments.map(row => row.recordedByUserId),
  });
}
