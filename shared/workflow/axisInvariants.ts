/**
 * ثوابت المحاور I1 إلى I9، دالة نقية. server/workflow/invariants.ts يقرأ الحقائق من الجداول داخل قفل الصف
 * ثم يستدعيها قبل كل كتابة؛ وسكربت workflow-axes --verify وتعبئة 0017 واختبارات الخاصية يستدعونها بالحقائق نفسها.
 * الحقيقة غير الممررة (undefined) لا تُفحص: مثلًا الجولات قبل مرحلة اللجنة.
 */
import type { Axes } from "./axes";
import { INITIAL_AXES, AXIS_KEYS } from "./axes";
import { isMissingStopReason } from "./stopReasons";
import { isFinalDecisionResult, type DecisionResult } from "./legacyState";

export type InvariantCode = "I1" | "I2" | "I3" | "I4" | "I5" | "I6" | "I7" | "I8" | "I9";
export type InvariantViolation = { code: InvariantCode; messageAr: string };

export type InvariantFacts = {
  currentDecisionId?: number | null;
  currentDecisionResult?: DecisionResult | null;
  /** عدد الجولات المفتوحة للطلب. */
  openRoundCount?: number;
  /** توجد جولة مغلقة نتيجتها decision_ready. */
  hasDecisionReadyRound?: boolean;
  openCompletionRequestCount?: number;
  openCompletionDeadlineCount?: number;
  stopReasonCode?: string | null;
};

const AWAITING = ["awaiting_vote", "awaiting_decision"] as const;
const isAwaiting = (value: string) => (AWAITING as readonly string[]).includes(value);

export function axisInvariantViolations(
  axes: Axes,
  facts: InvariantFacts = {}
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const add = (code: InvariantCode, messageAr: string) => violations.push({ code, messageAr });

  if (
    axes.request === "draft" &&
    AXIS_KEYS.some(axis => axis !== "request" && axes[axis] !== INITIAL_AXES[axis])
  )
    add("I1", "المسودة لا تحمل محورًا غير قيمته الأولية.");

  if (facts.currentDecisionId !== undefined) {
    const hasFinal =
      facts.currentDecisionId !== null &&
      Boolean(facts.currentDecisionResult) &&
      isFinalDecisionResult(facts.currentDecisionResult!);
    if ((axes.request === "decided") !== hasFinal)
      add("I2", "الطلب محسوم إذا وفقط إذا ارتبط بقرار نهائي سارٍ.");
  }

  if (isAwaiting(axes.deliberation)) {
    if (axes.request !== "submitted") add("I3", "المداولة بانتظار تصويت أو قرار لطلب مقدَّم فقط.");
    if (axes.verification !== "complete")
      add("I3", "المداولة بانتظار تصويت أو قرار تشترط تحققًا مكتملًا.");
    if (
      axes.deliberation === "awaiting_vote" &&
      facts.openRoundCount !== undefined &&
      facts.openRoundCount < 1
    )
      add("I3", "المداولة بانتظار تصويت بلا جولة مفتوحة.");
    if (axes.deliberation === "awaiting_decision" && facts.hasDecisionReadyRound === false)
      add("I3", "المداولة بانتظار قرار بلا جولة مغلقة جاهزة للقرار.");
    if (axes.deliberation === "awaiting_decision" && (facts.openCompletionRequestCount ?? 0) > 0)
      add("I3", "لا يُنتظر قرار ويوجد طلب استكمال مفتوح.");
  }

  if (axes.grant !== "undetermined" && axes.grant !== "cancelled") {
    if (axes.request !== "decided") add("I4", "المنحة لا تتجاوز «غير محددة» قبل القرار.");
    if (
      facts.currentDecisionResult !== undefined &&
      facts.currentDecisionResult !== "approved" &&
      facts.currentDecisionResult !== "exception_approved"
    )
      add("I4", "المنحة تشترط قرار اعتماد أو اعتماد استثناء.");
  }

  if ((axes.appeal === "received" || axes.appeal === "under_review") && axes.request !== "decided")
    add("I5", "الاعتراض المفتوح لطلب محسوم فقط.");

  if (axes.funding !== INITIAL_AXES.funding || axes.payment !== INITIAL_AXES.payment)
    add("I6", "التمويل والدفع على قيمتيهما الأوليين دائمًا: وحدة الصرف معطّلة في هذا الإصدار.");

  if (
    (axes.request === "withdrawn" || axes.request === "administratively_closed") &&
    isAwaiting(axes.deliberation)
  )
    add("I7", "الطلب المسحوب أو المغلق إداريًا لا تكون مداولته بانتظار تصويت أو قرار.");
  if (
    (axes.request === "withdrawn" || axes.request === "administratively_closed") &&
    (facts.openRoundCount ?? 0) > 0
  )
    add("I7", "الطلب المسحوب أو المغلق إداريًا بلا جولة مفتوحة.");

  // I8 لطلب مقدَّم فقط: T03 (سحب) وT09 (إغلاق إداري بانقضاء المهلة) تُنهيان الطلب وتتركان التحقق «ناقصًا» بعد إلغاء طلب الاستكمال
  // أو انقضائه (I9 وأثر close: expired)، فلا معنى لاشتراط طلب استكمال مفتوح لطلب منتهٍ.
  if (
    axes.request === "submitted" &&
    axes.verification === "incomplete" &&
    facts.openCompletionRequestCount !== undefined &&
    facts.openCompletionRequestCount < 1 &&
    !isMissingStopReason(facts.stopReasonCode)
  )
    add("I8", "التحقق الناقص يشترط طلب استكمال مفتوحًا أو سبب توقف من نوع ناقص.");

  if (
    (axes.request === "decided" || axes.request === "withdrawn") &&
    ((facts.openCompletionDeadlineCount ?? 0) > 0 || (facts.openCompletionRequestCount ?? 0) > 0)
  )
    add("I9", "الطلب المحسوم أو المسحوب لا تبقى له مهلة استكمال ولا طلب استكمال مفتوح.");

  return violations;
}

/** صيغة مختصرة: هل المحاور (مع الحقائق المعطاة) سليمة؟ */
export const axesSatisfyInvariants = (axes: Axes, facts: InvariantFacts = {}) =>
  axisInvariantViolations(axes, facts).length === 0;
