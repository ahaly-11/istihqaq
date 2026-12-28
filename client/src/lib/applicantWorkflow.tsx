/**
 * أدوات واجهة المتقدم المشتركة: إجراءات المتقدم بأنواع AppRouter، وقراءة عرض المتقدم بدفاع ضد الأشكال الانتقالية، وعرض
 * التاريخ بتوقيت الرياض. وهي في ملف مستقل عن client/src/pages/ApplicantApplicationView.tsx لأن صفحات أخرى تستوردها
 * (Apply وProxyApply وMyApplications وNotifications وCompleteApplication).
 */
import React from "react";
import { trpc } from "@/lib/trpc";
import { statusMeta } from "@/lib/support";
import {
  formatRiyadhDateTime,
  safeReason,
  type ApplicantStatus,
} from "@shared/workflow/applicantStatus";

// =============================================================================================
// إجراءات المتقدم بأنواع AppRouter نفسها. إن غاب الإجراء عن كائن trpc (محاكاة اختبار
// جزئية لصفحة أخرى) يُستعمل بديل خامل: لا بيانات، والكتابة ترفض برسالة عامة. في التشغيل الحقيقي trpc وكيل يعيد كل إجراء.
// الخادم هو السلطة في كل شيء؛ هذا للإظهار فقط.
// =============================================================================================

type Api = typeof trpc;
export type StagedFileInput = {
  filename: string;
  mimeType: "application/pdf" | "image/jpeg" | "image/png";
  base64: string;
};
export type NotificationRow = {
  id: number;
  title: string;
  body: string;
  readAt?: Date | string | null;
  deliveredAt?: Date | string | null;
  createdAt: Date | string;
  actionPath?: string | null;
  applicationId?: number | null;
};

const UNAVAILABLE_MESSAGE = "هذه الخدمة غير متاحة الآن. أعد المحاولة لاحقًا.";
const idleProcedure = {
  useQuery: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  }),
  useMutation: () => ({
    mutateAsync: async () => {
      throw new Error(UNAVAILABLE_MESSAGE);
    },
    isPending: false,
    error: null,
    reset: () => undefined,
  }),
  useInfiniteQuery: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    refetch: async () => undefined,
    fetchNextPage: async () => undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
  }),
};
function procedure<T>(...path: string[]): T {
  let node: unknown = trpc;
  for (const key of path) node = node == null ? undefined : (node as Record<string, unknown>)[key];
  return (node ?? idleProcedure) as T;
}

/** إجراءات المتقدم ومدخل الطلب بالنيابة. */
export function applicantApi() {
  return {
    details: procedure<Api["applications"]["details"]>("applications", "details"),
    saveDraft: procedure<Api["applications"]["saveDraft"]>("applications", "saveDraft"),
    submitDraft: procedure<Api["applications"]["submitDraft"]>("applications", "submitDraft"),
    submit: procedure<Api["applications"]["submit"]>("applications", "submit"),
    submitOnBehalf: procedure<Api["applications"]["submitOnBehalf"]>(
      "applications",
      "submitOnBehalf"
    ),
    priorAnswers: procedure<Api["applications"]["priorAnswers"]>("applications", "priorAnswers"),
    withdraw: procedure<Api["applications"]["withdraw"]>("applications", "withdraw"),
    stageCompletionUpload: procedure<Api["applications"]["stageCompletionUpload"]>(
      "applications",
      "stageCompletionUpload"
    ),
    provideCompletion: procedure<Api["applications"]["provideCompletion"]>(
      "applications",
      "provideCompletion"
    ),
    requestResume: procedure<Api["applications"]["requestResume"]>("applications", "requestResume"),
    available: procedure<Api["workflow"]["available"]>("workflow", "available"),
    notificationsPage: procedure<Api["notifications"]["page"]>("notifications", "page"),
    unreadCount: procedure<Api["notifications"]["unreadCount"]>("notifications", "unreadCount"),
    ack: procedure<Api["notifications"]["ack"]>("notifications", "ack"),
    markRead: procedure<Api["notifications"]["markRead"]>("notifications", "markRead"),
    markAllRead: procedure<Api["notifications"]["markAllRead"]>("notifications", "markAllRead"),
  };
}

// ── قراءة عرض المتقدم (applicantApplicationProjection، shared/workflow/projections.ts) بدفاع ضد الأشكال الانتقالية ──

export type CompletionItemView = {
  code: string;
  labelAr: string;
  howToSubmitAr: string;
  documentType?: string;
  factKey?: string;
  fulfilledAt?: string;
};
export type CompletionRequestView = {
  id: number;
  items: CompletionItemView[];
  applicantInstructions: string;
  status?: string;
};
export type ApplicantDocumentView = {
  id: number;
  documentType: string;
  originalFilename: string;
  verificationState?: string;
  uploadState?: string | null;
  completionRequestId?: number | null;
  completionItemCode?: string | null;
  downloadPath?: string;
  createdAt?: string | Date;
};
export type ApplicantEventView = {
  id: number;
  createdAt: string | Date;
  applicantMessage?: string | null;
};
export type ApplicantDeadlineView = { id: number; kind: string; dueAt: string | Date };
export type ApplicantApplicationRow = {
  id: number;
  referenceCode: string;
  supportTypeId?: number;
  supportTypeName?: string;
  state?: string;
  applicantData?: Record<string, unknown> | null;
  applicantUserId?: number | null;
  submittedByUserId?: number | null;
  proxyCapacity?: string | null;
  proxyCapacityNote?: string | null;
  selectedPolicyVersionId?: number | null;
};
type FactorResultView = { factorId?: string; label?: string; explanation?: string };
type EvaluationView = {
  outcome?: string;
  explanation?: string;
  factorResults?: FactorResultView[];
};
/** قرار في إسقاط المتقدم (APPLICANT_DECISION_KEYS: id وresult وdecidedAt وapplicantReasonAr المشتق)، الأحدث أولًا. reasonAr بعد safeReason. */
export type ApplicantDecisionView = {
  id: number;
  result: string;
  decidedAt: string;
  reasonAr?: string;
};
export type ApplicantDetail = {
  application: ApplicantApplicationRow;
  status: ApplicantStatus;
  events: ApplicantEventView[];
  documents: ApplicantDocumentView[];
  completionRequests: CompletionRequestView[];
  deadlines: ApplicantDeadlineView[];
  evaluations: EvaluationView[];
  decisions: ApplicantDecisionView[];
};

/** نتيجة القرار بالعربية للمتقدم. النتيجة غير المعروفة لا تُعرض. */
export const APPLICANT_DECISION_RESULT_LABEL: Readonly<Record<string, string>> = {
  approved: "الموافقة على طلبك",
  exception_approved: "الموافقة على طلبك استثناءً",
  rejected: "عدم الموافقة على طلبك",
  ineligible: "طلبك غير مستوفٍ لشروط هذا الدعم",
  more_information: "طلب معلومات إضافية منك",
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.map(record).filter((item): item is Record<string, unknown> => item !== null)
    : [];
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const STATUS_TONES = new Set(["info", "action", "success", "neutral"]);
/** مسار داخلي نسبي فقط (downloadPath من الإسقاط يخدمه storageProxy بإعادة فحص الوصول)؛ الرابط المطلق يُسقط. */
const safeInternalPath = (path: string | undefined) =>
  path && path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") ? path : undefined;

export function isApplicantStatus(value: unknown): value is ApplicantStatus {
  const status = record(value);
  return Boolean(
    status &&
    typeof status.code === "string" &&
    typeof status.headlineAr === "string" &&
    STATUS_TONES.has(String(status.tone))
  );
}

/** بديل انتقالي إلى أن يعيد الخادم applicantStatus: تسمية الحالة القديمة وحدها، ولا شيء من المحاور. */
export function fallbackApplicantStatus(
  state: string | undefined,
  applicationId: number
): ApplicantStatus {
  if (state === "draft")
    return {
      code: "draft",
      headlineAr: "طلبك محفوظ ولم يُقدَّم بعد",
      nextAction: {
        kind: "complete_draft",
        labelAr: "أكمل التقديم",
        path: `/apply?draft=${applicationId}`,
      },
      tone: "action",
    };
  return {
    code: "received",
    headlineAr: statusMeta[state ?? ""]?.label ?? "استلمنا طلبك",
    tone: "info",
  };
}

export function statusOf(
  row: Record<string, unknown> | null,
  application: Record<string, unknown> | null
): ApplicantStatus {
  const candidate = row?.applicantStatus ?? application?.applicantStatus;
  return isApplicantStatus(candidate)
    ? candidate
    : fallbackApplicantStatus(text(application?.state), Number(application?.id));
}

export function toApplicantDetail(data: unknown): ApplicantDetail | null {
  const root = record(data);
  const application = record(root?.application);
  if (!root || !application || typeof application.id !== "number") return null;
  const completionRequests = list(root.completionRequests)
    .filter(item => item.status === undefined || item.status === "open")
    .map(item => ({
      id: Number(item.id),
      status: text(item.status),
      applicantInstructions: text(item.applicantInstructions) ?? "",
      items: list(item.items)
        .filter(entry => typeof entry.code === "string")
        .map(entry => ({
          code: String(entry.code),
          labelAr: text(entry.labelAr) ?? "بند مطلوب",
          howToSubmitAr: text(entry.howToSubmitAr) ?? "",
          documentType: text(entry.documentType),
          factKey: text(entry.factKey),
          fulfilledAt: text(entry.fulfilledAt),
        })),
    }))
    .filter(item => Number.isFinite(item.id));
  return {
    application: {
      ...(application as ApplicantApplicationRow),
      referenceCode: text(application.referenceCode) ?? "طلب مسجل",
    },
    status: statusOf(root, application),
    // عرض المتقدم برسالته الآمنة applicantMessage وحدها؛ لا تُقرأ message الداخلية أبدًا.
    events: list(root.events).map(event => ({
      id: Number(event.id),
      createdAt: event.createdAt as string,
      applicantMessage: text(event.applicantMessage) ?? null,
    })),
    documents: list(root.documents).map(document => ({
      id: Number(document.id),
      documentType: text(document.documentType) ?? "other",
      originalFilename: text(document.originalFilename) ?? "",
      verificationState: text(document.verificationState),
      uploadState: text(document.uploadState) ?? null,
      completionRequestId:
        typeof document.completionRequestId === "number" ? document.completionRequestId : null,
      completionItemCode: text(document.completionItemCode) ?? null,
      downloadPath: safeInternalPath(text(document.downloadPath)),
      createdAt: document.createdAt as string | undefined,
    })),
    completionRequests,
    deadlines: list(root.deadlines)
      .filter(item => item.status === undefined || item.status === "open")
      .map(item => ({
        id: Number(item.id),
        kind: text(item.kind) ?? "",
        dueAt: item.dueAt as string,
      }))
      .filter(item => Boolean(item.dueAt)),
    evaluations: list(root.evaluations) as EvaluationView[],
    decisions: list(root.decisions)
      .map(decision => ({
        id: Number(decision.id),
        result: text(decision.result) ?? "",
        decidedAt:
          typeof decision.decidedAt === "string"
            ? decision.decidedAt
            : decision.decidedAt instanceof Date
              ? decision.decidedAt.toISOString()
              : "",
        ...(safeReason(text(decision.applicantReasonAr))
          ? { reasonAr: safeReason(text(decision.applicantReasonAr))! }
          : {}),
      }))
      .filter(
        decision =>
          Number.isFinite(decision.id) &&
          Boolean(APPLICANT_DECISION_RESULT_LABEL[decision.result]) &&
          Boolean(decision.decidedAt)
      ),
  };
}

/**
 * المرحلي يُحسب لطلب الاستكمال الذي رُفع له وحده، كقاعدة الخادم (completionReadinessIssue تعد مرحلي الطلب الحالي فقط).
 * مرحلي طلب انتهى أو أُلغي أو استُبدل يبقى uploadState='staged' ولا يُرسل أبدًا، فلا يُعرض كأنه سيُرسل.
 */
export const isStagedForOpenRequest = (
  document: ApplicantDocumentView,
  openRequests: { id: number }[]
) =>
  document.uploadState === "staged" &&
  document.completionRequestId != null &&
  openRequests.some(request => request.id === document.completionRequestId);

/** التاريخ والساعة بتوقيت الرياض داخل نص عربي معزول (bdi) فلا ينعكس ترتيبه. */
export function RiyadhDateTime({ value }: { value: string | Date | null | undefined }) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return (
    <bdi className="tabular-nums">
      {dateAr} الساعة {timeAr}
    </bdi>
  );
}

/** عدد غير المقروء لجرس الترويسة (notifications.unreadCount): رقم أو {count}. */
export const unreadCountOf = (value: unknown): number =>
  typeof value === "number" ? value : Number(record(value)?.count ?? 0) || 0;

/** المفاتيح المتاحة من workflow.available بأي شكل معقول، أو null إن لم تُعرف بعد. */
export function availableKeysOf(value: unknown): string[] | null {
  const wrapper = record(value);
  const items = Array.isArray(value)
    ? value
    : ((["cards", "transitions", "available"].map(key => wrapper?.[key]).find(Array.isArray) as
        unknown[] | undefined) ?? null);
  if (!items) return null;
  return items
    .map(item =>
      typeof item === "string"
        ? item
        : (text(record(item)?.key) ?? text(record(item)?.transitionKey) ?? "")
    )
    .filter(Boolean);
}
