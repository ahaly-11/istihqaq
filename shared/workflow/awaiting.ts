/**
 * من ينتظر الطلب الآن (support_applications.awaitingRole وawaitingUserId). يكتبهما المنفّذ وحده مع كل انتقال
 * بالقاعدة الافتراضية أدناه ما لم تحدد البطاقة غيرها، وتكتبهما تعبئة 0017 بالقاعدة نفسها، فيعمل تبويب «بانتظاري» بفهرس واحد.
 */
import type { Axes } from "./axes";

export const AWAITING_ROLES = [
  "applicant",
  "researcher",
  "committee_chair",
  "approval_authority",
] as const;
export type AwaitingRole = (typeof AWAITING_ROLES)[number];
export type Awaiting = { role: AwaitingRole | null; userId: number | null };

/**
 * القاعدة الافتراضية:
 * - مسودة أو تحقق ناقص: المتقدم. مسحوب أو مغلق إداريًا: لا أحد (الاستئناف يبدأ بطلب من المتقدم).
 * - محسوم: اقتراح منفعة (رئيس اللجنة يراجع)، أو قيد الاعتماد أو اعتراض مفتوح (صاحب الاعتماد)، وإلا لا أحد.
 * - مقدَّم: المداولة قيد الإعداد أو بانتظار تصويت أو قرار (رئيس اللجنة)، وإلا الباحث المسند إن وُجد.
 */
export function deriveAwaiting(
  axes: Axes,
  context: { assignedCaseWorkerId: number | null }
): Awaiting {
  const researcher: Awaiting = { role: "researcher", userId: context.assignedCaseWorkerId ?? null };
  switch (axes.request) {
    case "draft":
      return { role: "applicant", userId: null };
    case "withdrawn":
    case "administratively_closed":
      return { role: null, userId: null };
    case "decided":
      if (axes.appeal === "received" || axes.appeal === "under_review")
        return { role: "approval_authority", userId: null };
      if (axes.grant === "proposed") return { role: "committee_chair", userId: null };
      if (axes.grant === "under_approval") return { role: "approval_authority", userId: null };
      return { role: null, userId: null };
    case "submitted":
      if (axes.verification === "incomplete") return { role: "applicant", userId: null };
      if (
        axes.deliberation === "in_preparation" ||
        axes.deliberation === "awaiting_vote" ||
        axes.deliberation === "awaiting_decision"
      )
        return { role: "committee_chair", userId: null };
      return researcher;
  }
}
