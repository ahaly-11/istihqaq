/**
 * العبارة التي يراها المتقدم. دالة نقية تعطي عبارة لكل تركيبة محاور (deriveApplicantStatus)،
 * وتفحص الحالات بالترتيب المرقّم داخلها فتُعاد أول عبارة تنطبق.
 * لا تُظهر قيمة محور ولا رمزًا داخليًا، ولا تذكر التصويت أو الأصوات أو الباحث، ولا مبلغًا (وحدة الصرف معطّلة في هذا الإصدار).
 * المتغير النصي الحر الوحيد applicantReasonAr (سبب القرار المعدّ للمتقدم، يعاينه الرئيس قبل الإرسال).
 */
import type { Axes } from "./axes";
import type { DecisionResult } from "./legacyState";
import { STOP_REASONS, isMissingStopReason } from "./stopReasons";

export type ApplicantStatusCode =
  | "draft"
  | "draft_incomplete"
  | "withdrawn"
  | "administratively_closed"
  | "appeal_in_review"
  | "completion_required"
  | "reverification_due"
  | "approved_awaiting_disbursement"
  | "approved_amount_in_approval"
  | "decided"
  | "with_committee"
  | "under_review"
  | "received";

export type ApplicantNextActionKind =
  "complete_draft" | "request_resume" | "provide_completion" | "file_appeal";
export type ApplicantStatus = {
  code: ApplicantStatusCode;
  headlineAr: string;
  detailAr?: string;
  nextAction?: { kind: ApplicantNextActionKind; labelAr: string; path: string };
  tone: "info" | "action" | "success" | "neutral";
};

export type ApplicantStatusContext = {
  applicationId: number;
  /** ما يُعرض رقمًا للمرجع (مثل arabicReferenceLabel أو رقم المرجع نفسه). */
  referenceLabel: string;
  /** أسماء البنود المفتوحة في طلب الاستكمال (labelAr من قائمة معرّفة: نوع مستند أو حقيقة في النسخة). */
  openCompletionItemsAr?: readonly string[];
  dueAt?: Date | null;
  decisionResult?: DecisionResult | null;
  /** applicantReasonAr: سبب القرار للمتقدم (20 إلى 500 حرف)، لا decisionReason الداخلي. */
  applicantReasonAr?: string | null;
  appealWindowEndsAt?: Date | null;
  hasActiveSuspension?: boolean;
  /** support_applications.stopReasonCode. لمسودة رمزها missing_* (ومنها المسودات المرحّلة التي قُدّمت فعلًا) تظهر «أكمل بيانات طلبك». */
  stopReasonCode?: string | null;
  /**
   * نسخة الطلب أُوقف قبولها بمصير «تُعاد الدراسة على النسخة التالية»، والطلب ينتظرها أو ينتقل إليها
   * (awaitingNewVersionIds في server/domain/versionSelection.ts). تضاف عبارة الانتظار إلى «قيد الدراسة» دون رمز حالة جديد.
   */
  awaitingNewProgramVersion?: boolean;
  now?: Date;
};

/** المتغيرات التي تدخل نص العبارة، والحر منها applicantReasonAr وحده. */
export const APPLICANT_STATUS_VARIABLES = [
  "referenceLabel",
  "openCompletionItemsAr",
  "dueAt",
  "applicantReasonAr",
] as const;
export const APPLICANT_STATUS_FREE_TEXT = ["applicantReasonAr"] as const;

const riyadhDate = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  timeZone: "Asia/Riyadh",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const riyadhTime = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  timeZone: "Asia/Riyadh",
  hour: "numeric",
  minute: "2-digit",
});

/** التاريخ والساعة بتوقيت الرياض (العرض بالتاريخ والساعة معًا). */
export function formatRiyadhDateTime(date: Date): { dateAr: string; timeAr: string } {
  return { dateAr: riyadhDate.format(date), timeAr: riyadhTime.format(date) };
}
/** التاريخ والوقت في سطر واحد، بصيغة واحدة في كل الشاشات. نص عربي: يُعرض باتجاه الصفحة لا داخل dir="ltr". */
export function riyadhDateTimeText(date: Date): string {
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return `${dateAr}، ${timeAr}`;
}

/** الرياض بلا توقيت صيفي: UTC+3 دائمًا. */
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;

/**
 * قيمة حقل datetime-local (بلا منطقة زمنية) تُقرأ بتوقيت الرياض، كما تُعرض المواعيد في كل الشاشات، لا بتوقيت الجهاز.
 * فجهاز بمنطقة أخرى لا يجدول التغيير بساعة خاطئة. null لقيمة فارغة أو غير صالحة.
 */
export function fromRiyadhLocalInput(value: string): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?$/.exec(value.trim());
  if (!match) return null;
  const date = new Date(`${match[1]}${match[2] ?? ":00"}+03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Date إلى قيمة حقل datetime-local بتوقيت الرياض (عكس fromRiyadhLocalInput). */
export function riyadhLocalInputValue(date: Date): string {
  return new Date(date.getTime() + RIYADH_OFFSET_MS).toISOString().slice(0, 16);
}

/** رسالة رفض سبب المتقدم الذي فيه حرف لاتيني (يُسقطه safeReason)، بدل إسقاطه بصمت. */
export const APPLICANT_REASON_LATIN_MESSAGE =
  "اكتب السبب الموجّه للمتقدم بالعربية بلا حروف لاتينية ولا رموز داخلية؛ لا يصل إليه نص فيه حرف لاتيني.";

/** سبب القرار يُعرض كما كتبه الرئيس، إلا إن حوى حروفًا لاتينية (رمزًا داخليًا محتملًا) فيُسقط احتياطًا. يستعمله المنفّذ أيضًا في applicantMessage. */
export function safeReason(reason: string | null | undefined): string | null {
  const text = reason?.trim();
  if (!text || /[A-Za-z_]/.test(text)) return null;
  return text.slice(0, 500);
}

/** عبارة القرار السلبي لكل نتيجة (ثابتة، لا نص حر). unknown: نتيجة غير معروفة للعبارة (قرار بلا صف أو نتيجة غير نهائية). */
export const DECIDED_HEADLINE_AR = {
  rejected: "صدر القرار في طلبك بعدم الموافقة",
  ineligible: "صدر القرار: طلبك غير مستوفٍ لشروط هذا الدعم",
  unknown: "صدر القرار في طلبك",
} as const;
export const DECISION_REASON_CONTACT_AR = "لمعرفة سبب القرار أو طلب مراجعته تواصل مع فريق الدعم";
/** مع مهلة اعتراض قائمة لا يُوجَّه المتقدم إلى فريق الدعم لطلب المراجعة، فالاعتراض داخل التطبيق هو طريقها. */
export const DECISION_REASON_APPEAL_AR =
  "لمعرفة سبب القرار تواصل مع فريق الدعم، ويمكنك الاعتراض عليه من صفحة الطلب قبل انتهاء المهلة";

export function deriveApplicantStatus(
  axes: Axes,
  context: ApplicantStatusContext
): ApplicantStatus {
  const base = `/application/${context.applicationId}`;
  const now = context.now ?? new Date();

  // 1. مسودة: الناقصة (stopReasonCode من missing_*) تطلب الإكمال صراحة («أكمل بيانات طلبك» لا «طلب جديد»)، وغيرها محفوظة لم تُقدَّم
  if (axes.request === "draft" && isMissingStopReason(context.stopReasonCode))
    return {
      code: "draft_incomplete",
      headlineAr: "أكمل بيانات طلبك",
      detailAr: STOP_REASONS.missing_data.applicantMessageAr,
      nextAction: {
        kind: "complete_draft",
        labelAr: "أكمل التقديم",
        path: `/apply?draft=${context.applicationId}`,
      },
      tone: "action",
    };
  if (axes.request === "draft")
    return {
      code: "draft",
      headlineAr: "طلبك محفوظ ولم يُقدَّم بعد",
      nextAction: {
        kind: "complete_draft",
        labelAr: "أكمل التقديم",
        path: `/apply?draft=${context.applicationId}`,
      },
      tone: "action",
    };
  // 2. مسحوب
  if (axes.request === "withdrawn")
    return { code: "withdrawn", headlineAr: "سحبتَ هذا الطلب", tone: "neutral" };
  // 3. مغلق إداريًا
  if (axes.request === "administratively_closed")
    return {
      code: "administratively_closed",
      headlineAr: "أُغلق طلبك إداريًا لأن المطلوب لم يصل خلال المهلة، ولم يُرفض",
      nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف", path: base },
      tone: "action",
    };
  // 4. اعتراض مستلم أو قيد المراجعة
  if (axes.appeal === "received" || axes.appeal === "under_review")
    return {
      code: "appeal_in_review",
      headlineAr: "اعتراضك قيد المراجعة لدى شخص غير من سجّل القرار",
      tone: "info",
    };
  // 5. التحقق ناقص
  if (axes.verification === "incomplete") {
    const items = (context.openCompletionItemsAr ?? []).map(item => item.trim()).filter(Boolean);
    const need = items.length
      ? `نحتاج منك: ${items.join("، ")}`
      : "نحتاج منك مستندات أو معلومات إضافية";
    const due = context.dueAt ? formatRiyadhDateTime(context.dueAt) : null;
    return {
      code: "completion_required",
      headlineAr: due ? `${need}. آخر موعد ${due.dateAr} الساعة ${due.timeAr}` : need,
      nextAction: { kind: "provide_completion", labelAr: "أرسل المطلوب", path: `${base}/complete` },
      tone: "action",
    };
  }
  // 6. علامة إيقاف قائمة (قبل «المنحة معتمدة»، فالإيقاف لا يقع إلا على منحة معتمدة)
  if (context.hasActiveSuspension)
    return {
      code: "reverification_due",
      headlineAr: "حان موعد إعادة التحقق من بياناتك",
      tone: "action",
    };
  if (axes.request === "decided") {
    const approved =
      context.decisionResult === "approved" || context.decisionResult === "exception_approved";
    // 7. محسوم بالاعتماد والمنحة معتمدة
    if (approved && axes.grant === "approved")
      return {
        code: "approved_awaiting_disbursement",
        headlineAr: "وافقنا على طلبك، وستتواصل معك الجهة لتسليم الدعم",
        tone: "success",
      };
    // 8. محسوم بالاعتماد والمنحة لم تُعتمد بعد
    if (approved)
      return {
        code: "approved_amount_in_approval",
        headlineAr: "وافقت اللجنة على طلبك، ويجري اعتماد مبلغ الدعم",
        tone: "success",
      };
    // 9. محسوم بالرفض أو عدم الأهلية (أو بلا نتيجة معروفة): السبب المعدّ للمتقدم وحده. وإن لم يُسجَّل applicantReasonAr (يكتبه الرئيس عند T20)
    // تُذكر النتيجة نفسها بعبارة ثابتة لكل نتيجة، ومعها طريق معرفة السبب، فلا يبقى «صدر القرار» بلا نتيجة.
    const reason = safeReason(context.applicantReasonAr);
    const canAppeal = Boolean(
      context.appealWindowEndsAt && context.appealWindowEndsAt.getTime() > now.getTime()
    );
    const appeal = canAppeal
      ? {
          nextAction: {
            kind: "file_appeal" as const,
            labelAr: "قدّم اعتراضًا",
            path: `${base}/appeal`,
          },
        }
      : {};
    if (reason)
      return {
        code: "decided",
        headlineAr: `صدر القرار في طلبك: ${reason}`,
        ...appeal,
        tone: "neutral",
      };
    const outcome =
      context.decisionResult === "rejected" || context.decisionResult === "ineligible"
        ? context.decisionResult
        : "unknown";
    return {
      code: "decided",
      headlineAr: DECIDED_HEADLINE_AR[outcome],
      detailAr: canAppeal ? DECISION_REASON_APPEAL_AR : DECISION_REASON_CONTACT_AR,
      ...appeal,
      tone: "neutral",
    };
  }
  // انتظار النسخة الجديدة من البرنامج يُذكر بكلمات بسيطة في «قيد الدراسة» (10 و11 و12)، بلا ذكر لجنة ولا إجراء مطلوب.
  const waiting = context.awaitingNewProgramVersion
    ? { detailAr: STOP_REASONS.awaiting_successor_version.applicantMessageAr }
    : {};
  // 10. المداولة في أي حالة غير «غير مطلوبة»: لا تُكشف تفاصيل التصويت ولا إعادة العرض
  if (axes.deliberation !== "not_required")
    return {
      code: "with_committee",
      headlineAr: "طلبك مكتمل وهو قيد دراسة اللجنة",
      ...waiting,
      tone: "info",
    };
  // 11. التحقق جارٍ أو متعارض أو مكتمل
  if (
    axes.verification === "in_progress" ||
    axes.verification === "conflicting" ||
    axes.verification === "complete"
  ) {
    return {
      code: "under_review",
      headlineAr: "نراجع بيانات طلبك ومستنداته",
      ...(axes.verification === "conflicting"
        ? { detailAr: "وقد نتواصل معك لتوضيح بعض البيانات" }
        : {}),
      ...waiting,
      tone: "info",
    };
  }
  // 12. غير ذلك
  return {
    code: "received",
    headlineAr: `استلمنا طلبك برقم ${context.referenceLabel}`,
    ...waiting,
    tone: "info",
  };
}
