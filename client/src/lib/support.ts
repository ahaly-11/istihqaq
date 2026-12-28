import { caseworkStatusLabel } from "@shared/presentationLabels";
import type { ApplicantStatus } from "@shared/workflow/applicantStatus";
import type { AxisKey, AxisValue } from "@shared/workflow/axes";
import { isStopReasonCode, type StopReasonCode } from "@shared/workflow/stopReasons";

export { caseworkStatusLabel };

export const statusMeta: Record<string, { label: string; className: string }> = {
  draft: { label: "مسودة", className: "bg-slate-100 text-slate-700" },
  submitted: { label: "تم التقديم", className: "bg-blue-100 text-blue-700" },
  awaiting_documents: { label: "بانتظار مستندات", className: "bg-amber-100 text-amber-800" },
  under_review: { label: "قيد الدراسة", className: "bg-indigo-100 text-indigo-700" },
  ready_for_committee: { label: "جاهز للجنة", className: "bg-violet-100 text-violet-700" },
  committee_voting: { label: "قيد التصويت", className: "bg-fuchsia-100 text-fuchsia-700" },
  approved: { label: "معتمد", className: "bg-brand-100 text-brand-700" },
  rejected: { label: "مرفوض", className: "bg-rose-100 text-rose-700" },
  ineligible: { label: "غير مؤهل", className: "bg-rose-100 text-rose-700" },
  // حُذفت من enum في 0017؛ تبقى التسمية لعرض أي نص تاريخي فقط.
  exception_review: { label: "استثناء مسبب", className: "bg-orange-100 text-orange-700" },
  closed: { label: "مغلق", className: "bg-slate-100 text-slate-600" },
};

// ---------------------------------------------------------------------------------------------
// أدوات عرض سير العمل المشتركة بين صفحتي المتقدم والموظف.
// الخادم هو السلطة؛ هذه للإظهار فقط.
// ---------------------------------------------------------------------------------------------

export type WorkflowTone = "neutral" | "info" | "action" | "success" | "warning" | "danger";
export const workflowToneClass: Record<WorkflowTone, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  info: "bg-sky-50 text-sky-900 border-sky-200",
  action: "bg-amber-50 text-amber-950 border-amber-200",
  success: "bg-brand-50 text-brand-900 border-brand-200",
  warning: "bg-orange-50 text-orange-900 border-orange-200",
  danger: "bg-rose-50 text-rose-900 border-rose-200",
};
export const applicantStatusToneClass: Record<ApplicantStatus["tone"], string> = {
  info: workflowToneClass.info,
  action: workflowToneClass.action,
  success: workflowToneClass.success,
  neutral: workflowToneClass.neutral,
};

const AXIS_TONES: { [K in AxisKey]: Partial<Record<AxisValue<K>, WorkflowTone>> } = {
  request: {
    draft: "neutral",
    submitted: "info",
    withdrawn: "neutral",
    administratively_closed: "warning",
    decided: "success",
  },
  verification: {
    not_started: "neutral",
    incomplete: "action",
    in_progress: "info",
    conflicting: "danger",
    complete: "success",
  },
  eligibility: {
    undetermined: "neutral",
    meets: "success",
    does_not_meet: "danger",
    needs_study: "warning",
  },
  deliberation: {
    not_required: "neutral",
    in_preparation: "info",
    awaiting_vote: "action",
    awaiting_decision: "action",
    needs_represent: "warning",
    concluded: "success",
  },
  grant: {
    undetermined: "neutral",
    proposed: "info",
    under_approval: "action",
    approved: "success",
    amended: "info",
    cancelled: "danger",
  },
  funding: { unallocated: "neutral" },
  payment: { not_created: "neutral" },
  appeal: { none: "neutral", received: "action", under_review: "info", resolved: "success" },
};
export const axisTone = <K extends AxisKey>(axis: K, value: AxisValue<K>): WorkflowTone =>
  (AXIS_TONES[axis] as Record<string, WorkflowTone>)[value] ?? "neutral";

/** رموز التوقف من خطأ tRPC (data.workflow.stops، server/_core/trpc.ts errorFormatter). */
/**
 * تنبيه الشق القابل من فصل الواجبات: الواجهة لا تحجب الإجراء بشق قابل، فالخادم وحده يقرر بالاحتياطي.
 * يُعرض بعد نص القاعدة الصارمة نفسها، ويُعرض رفض الخادم (الذي يسمّي الدور المتاح) عند وجود مستقل.
 */
export const SOD_FALLBACK_NOTE =
  "وإن لم يوجد صاحب صلاحية مستقل متاح قُبل الإجراء منك وسُجّل استثناءً معلنًا يُشعَر به أصحاب الاعتماد والمدقق؛ وإن وُجد رفضه الخادم وسمّى دوره.";

/**
 * بعد محاولة حفظ نموذج غير صالح في درج (ActionSheet)، ينتقل التركيز إلى أول حقل aria-invalid ويُمرَّر إليه بعد إعادة الرسم، فلا يبدو
 * الحفظ صامتًا حين يكون الخطأ فوق الجزء الظاهر من درج طويل على الجوال.
 */
/**
 * خيارات كل استعلام يكتب صفًا في sensitive_access_log (committee.package وaudit.traceChain
 * ومصدر T21 للرئيس في applications.details وdecisionContext وreviewQueue): لا إعادة محاولة ولا إعادة جلب عند التركيز أو عودة الاتصال،
 * فلا يُكتب صف بلا فتح حقيقي. والتحديث بعد الأفعال أو بزر صريح.
 */
export const ACCESS_LOGGED_QUERY_OPTIONS = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export function focusFirstInvalidField(): void {
  setTimeout(() => {
    const element = document.querySelector<HTMLElement>('[role="dialog"] [aria-invalid="true"]');
    if (!element) return;
    element.focus();
    element.scrollIntoView?.({ block: "center" });
  }, 0);
}

export function workflowStopsFromError(error: unknown): StopReasonCode[] {
  const stops = (error as { data?: { workflow?: { stops?: unknown } } } | null)?.data?.workflow
    ?.stops;
  return Array.isArray(stops) ? stops.filter(isStopReasonCode) : [];
}

/** مفتاح منع تكرار جديد لكل فعل كاتب (idempotencyKey: uuid). يُحفظ مع النموذج حتى تنجح الإرسالة، فإعادة المحاولة بالمفتاح نفسه. */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoApi?.getRandomValues) cryptoApi.getRandomValues(bytes);
  else for (let index = 0; index < 16; index++) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
