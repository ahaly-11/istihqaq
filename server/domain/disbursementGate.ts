/**
 * بوابة الصرف (benefits.gateStatus): نقطة امتداد لوحدة الصرف (معطّلة في هذا الإصدار). لا تنشئ أمر صرف ولا
 * دفعة ولا تحويلًا ولا حجز تمويل، ومحورا التمويل والدفع ثابتان. فالبوابة تعيد دائمًا disbursement_disabled أولًا، ومعها ما يمنع
 * الصرف من حالة الطلب نفسه (منحة غير معتمدة، أو طلب غير محسوم)، فتعرف الواجهة ما سيبقى حاجبًا حين تُفعَّل وحدة الصرف.
 *
 * وحدة الصرف تضيف هنا (لا في الموجّه): التحقق من جهة الاستلام، والتمويل المحجوز، وحدود الاعتماد الأعلى، وأي سياسة صرف.
 * ولا تُزال disbursement_disabled إلا بقرار تفعيل صريح، لا بإعداد في نسخة السياسة.
 */
import type { Axes } from "@shared/workflow/axes";
import type { StopReasonCode } from "@shared/workflow/stopReasons";

export const DISBURSEMENT_ENABLED = false as const;

export type DisbursementGateContext = Pick<Axes, "request" | "grant" | "funding" | "payment">;
export type DisbursementGateBlocker = Extract<
  StopReasonCode,
  "disbursement_disabled" | "invalid_from_state"
>;

/** ما يحجب الصرف الآن. disbursement_disabled دائمًا في الإصدار الحالي، ثم invalid_from_state إن لم يكن الطلب محسومًا بمنحة معتمدة. */
export function disbursementGateBlockers(
  context?: DisbursementGateContext | null
): DisbursementGateBlocker[] {
  const blockers: DisbursementGateBlocker[] = [];
  if (!DISBURSEMENT_ENABLED) blockers.push("disbursement_disabled");
  if (context && (context.request !== "decided" || context.grant !== "approved"))
    blockers.push("invalid_from_state");
  return blockers;
}

/** رسائل الحواجب بالعربية للعرض. */
export const DISBURSEMENT_BLOCKER_MESSAGES_AR: Readonly<Record<DisbursementGateBlocker, string>> = {
  disbursement_disabled: "الصرف والتمويل غير مفعّلين بعد. اعتماد المنفعة لا ينشئ أمر صرف ولا دفعة.",
  invalid_from_state: "لا يُصرف إلا لطلب محسوم بمنحة معتمدة اكتمل اعتمادها.",
};
