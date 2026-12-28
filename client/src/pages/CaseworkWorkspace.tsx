import { useAuth } from "@/_core/hooks/useAuth";
import DashboardLayout from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import {
  ActionBar,
  ActionBarSpacer,
  ActionSheet,
  DeadlineBadge,
  StatusCard,
} from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState, PageNav, useCursorPages } from "@/components/states";
import { ConditionsPanel, conditionsOverviewOf } from "@/components/JudgmentCard";
import {
  DeclarationProposals,
  CHANGE_RATIONALE_MIN_CLIENT,
  sourceDowngrades,
  type FactLike,
} from "@/components/casework/DeclarationProposals";
import { HouseholdTab } from "@/components/HouseholdTab";
import { ItemsTab } from "@/components/ItemsTab";
import { trpc } from "@/lib/trpc";
import {
  axisTone,
  caseworkStatusLabel,
  newIdempotencyKey,
  statusMeta,
  workflowStopsFromError,
  workflowToneClass,
  ACCESS_LOGGED_QUERY_OPTIONS,
} from "@/lib/support";
import {
  CalendarClock,
  ClipboardCheck,
  FileCheck2,
  FilePlus2,
  ListTodo,
  Plus,
  RotateCcw,
  Scale,
  SearchX,
  Send,
  ShieldCheck,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { type Permission, hasAnyPermission, hasPermission } from "@shared/permissions";
import {
  AXIS_NAMES_AR,
  BENEFIT_RECIPIENT_LABELS_AR,
  CASE_TASK_TYPE_LABELS_AR,
  FACT_SOURCE_KIND_LABELS_AR,
  TASK_OUTCOME_LABELS_AR,
  axisValueLabel,
} from "@shared/presentationLabels";
import { BENEFIT_RECIPIENT_TYPES, type BenefitRecipientType } from "@shared/workflow/benefitRules";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import {
  type Axes,
  type AxesRow,
  axesFromRow,
  axesMatch,
  INITIAL_AXES,
} from "@shared/workflow/axes";
import {
  QUEUE_TABS,
  type QueueScope,
  type QueueTabKey,
  isCaseworkActionableState,
  isDecisionLockedState,
  matchesQueueTab,
  queueTabsForScope,
} from "@shared/workflow/queues";
import { stopReasonStaffMessage, type StopReasonCode } from "@shared/workflow/stopReasons";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { RIYADH_UTC_OFFSET_MS, resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import { IDENTITY_DOCUMENT_TYPES, INCOME_DOCUMENT_TYPES } from "@shared/workflow/documentValidity";
import {
  FACT_SOURCE_KINDS,
  NOT_POSSIBLE_REASON_MIN,
  TASK_OUTCOMES,
  type FactChangeKind,
  type FactSourceKind,
  type TaskOutcome,
} from "@shared/workflow/versioning";

/** قراءة مساحة دراسة الحالة تطابق casework.overview في الخادم؛ والإجراءات تُعرض لصاحب صلاحيتها فقط والخادم هو الحكم. */
const CASEWORK_READ_PERMISSIONS: readonly Permission[] = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
];
const touch = "min-h-11 h-auto whitespace-normal";
const input =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none ring-brand-600 transition focus:ring-2";
const labels = {
  declared: "قيمة صرّح بها المتقدم",
  verified: "قيمة موثقة بعد التحقق",
  derived: "قيمة مشتقة تلقائيًا",
  human_judgment: "حكم بشري موثق",
  requested: caseworkStatusLabel.requested,
  received: caseworkStatusLabel.received,
  verifiedEvidence: caseworkStatusLabel.verified,
  rejected: caseworkStatusLabel.rejected,
  conflicting: caseworkStatusLabel.conflicting,
  open: caseworkStatusLabel.open,
  in_progress: caseworkStatusLabel.in_progress,
  completed: caseworkStatusLabel.completed,
  cancelled: caseworkStatusLabel.cancelled,
} as const;

// ── المحاور وتبويبات الطابور (وshared/workflow/queues.ts مصدرًا وحيدًا للتبويبات) ──

/**
 * محاور صف الطلب كما يعيده الخادم. إسقاط اللجنة لا يحمل التمويل والدفع (وحدة الصرف معطّلة في هذا الإصدار، فلا يُكتب فيهما غير القيمة الأولية)
 * فيؤخذان من القيمة الأولية. صف بلا أعمدة المحاور (خادم أقدم) يعيد null ولا يُخمَّن له محور.
 */
export function axesOfRow(row: unknown): Axes | null {
  if (!row || typeof row !== "object") return null;
  try {
    return axesFromRow({
      fundingStatus: INITIAL_AXES.funding,
      paymentStatus: INITIAL_AXES.payment,
      ...(row as Partial<AxesRow>),
    } as AxesRow);
  } catch {
    return null;
  }
}

/** تبويبات الباحث بترتيب العرض كما في queueTabsForScope("casework") (للاختبار وللتوثيق؛ التبويبات الفعلية بحسب نطاق المشاهد). */
export const CASEWORK_TABS = queueTabsForScope("casework");
export type CaseworkTabKey = QueueTabKey;
const TAB_STORAGE_KEY = "istihqaq.casework.queueTab";

/** نطاق قائمة المراجعة كما يحسبه الخادم (reviewQueueScope: الأوسع أولًا)، فلا تطلب الواجهة تبويبًا يرفضه workflow.queue لنطاقها. */
export function viewerQueueScope(user: Parameters<typeof hasPermission>[0]): QueueScope | null {
  if (hasPermission(user, "application.read.all")) return "all";
  if (hasPermission(user, "application.read.casework")) return "casework";
  if (hasPermission(user, "application.read.committee")) return "committee";
  return null;
}

type QueueRowLike = {
  application: {
    id: number;
    state: string;
    awaitingRole?: string | null;
    awaitingUserId?: number | null;
  };
};
/** بطاقة الطابور: صف workflow.queue (أعمدة مختصرة) أو صف reviewQueue في الحل المؤقت، مع اسم نوع الدعم. */
type QueueItem = {
  application: QueueRowLike["application"] & { referenceCode: string; supportTypeId?: number };
  supportTypeName: string;
};

/**
 * حل مؤقت: صفوف reviewQueue التي لا يقع فيها الطلب المقدَّم في أي تبويب من QUEUE_TABS لنطاق المشاهد، مثل تحقق جارٍ لدى باحث آخر
 * أو غير مسند (صفوف under_review المرحّلة بلا باحث). لا يُعرَّف هنا تبويب موازٍ: القائمة لا تُحمَّل إلا بطلب صريح من الموظف، وتُحذف حين
 * يضيف تبويب «قيد الدراسة» إلى queues.ts. والصف بلا محاور يُعرض إن كانت حالته القديمة قابلة للدراسة (CASEWORK_ACTIONABLE_STATES).
 */
export function rowsOutsideQueueTabs<R extends QueueRowLike>(
  rows: readonly R[],
  tabs: readonly QueueTabKey[],
  viewerUserId: number
): { unmatched: R[]; withoutAxes: R[] } {
  const unmatched: R[] = [];
  const withoutAxes: R[] = [];
  for (const row of rows) {
    const axes = axesOfRow(row.application);
    if (!axes) {
      if (isCaseworkActionableState(row.application.state)) withoutAxes.push(row);
      continue;
    }
    if (axes.request !== "submitted") continue;
    if (
      !tabs.some(key =>
        matchesQueueTab(
          key,
          {
            axes,
            awaitingRole: row.application.awaitingRole ?? null,
            awaitingUserId: row.application.awaitingUserId ?? null,
          },
          viewerUserId
        )
      )
    )
      unmatched.push(row);
  }
  return { unmatched, withoutAxes };
}

const isQueueTab = (value: unknown): value is QueueTabKey =>
  typeof value === "string" && value in QUEUE_TABS;
/** التبويب محفوظ في localStorage، وكل قراءة وكتابة محمية: الوضع الخاص أو منع التخزين لا يكسر الصفحة. */
function readStoredTab(): QueueTabKey | null {
  try {
    const value = window.localStorage.getItem(TAB_STORAGE_KEY);
    return isQueueTab(value) ? value : null;
  } catch {
    return null;
  }
}
function storeTab(tab: QueueTabKey) {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    /* التخزين غير متاح: يبقى التبويب للجلسة فقط. */
  }
}
const TAB_EMPTY_TEXT: Partial<Record<QueueTabKey, string>> = {
  awaiting_me: "لا شيء بانتظارك الآن: لا استكمال وصل ولا طلب مسند إليك ينتظر إجراءك.",
  new: "لا توجد طلبات جديدة لم يبدأ التحقق منها.",
  awaiting_applicant: "لا توجد طلبات بانتظار استكمال من المتقدم.",
  ready_for_referral: "لا توجد طلبات اكتمل تحققها وتنتظر الإحالة.",
  administratively_closed: "لا توجد طلبات مغلقة إداريًا.",
};

/** شارات المحاور الثلاثة التي يقرأ بها الباحث الطابور؛ المداولة تظهر فقط إن بدأت. الشارات الكاملة في StatusCard. */
function QueueAxisChips({ axes }: { axes: Axes }) {
  const keys = (["verification", "eligibility", "deliberation"] as const).filter(
    axis => axis !== "deliberation" || axes.deliberation !== "not_required"
  );
  return (
    <span className="mt-2 flex flex-wrap gap-1">
      {keys.map(axis => (
        <span
          key={axis}
          data-testid={`queue-axis-${axis}`}
          className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${workflowToneClass[axisTone(axis, axes[axis] as never)]}`}
        >
          {AXIS_NAMES_AR[axis]}: {axisValueLabel(axis, axes[axis] as never)}
        </span>
      ))}
    </span>
  );
}

// ── المهلة المفتوحة (workflow.deadlines) ──

/** يقرأ موعد مهلة الاستكمال المفتوحة من استجابة workflow.deadlines (مصفوفة أو {deadlines}) دون افتراض حقول غير kind وdueAt وstatus. */
export function openCompletionDueAt(data: unknown): Date | null {
  const list = Array.isArray(data)
    ? data
    : Array.isArray((data as { deadlines?: unknown } | null)?.deadlines)
      ? (data as { deadlines: unknown[] }).deadlines
      : [];
  for (const item of list) {
    const deadline = item as { kind?: unknown; status?: unknown; dueAt?: unknown } | null;
    if (
      !deadline ||
      deadline.kind !== "completion" ||
      (deadline.status !== undefined && deadline.status !== "open")
    )
      continue;
    const due =
      deadline.dueAt instanceof Date
        ? deadline.dueAt
        : typeof deadline.dueAt === "string"
          ? new Date(deadline.dueAt)
          : null;
    if (due && !Number.isNaN(due.getTime())) return due;
  }
  return null;
}

// ── تمديد مهلة الاستكمال (applications.extendCompletion) ──

/** مهلة الاستكمال المفتوحة برقمها وموعدها (نظرة الموظف تحمل id)، فيُرسل رقمها للتمديد؛ بلا رقم صالح لا يُعرض التمديد. */
export function openCompletionDeadline(data: unknown): { id: number; dueAt: Date } | null {
  const list = Array.isArray(data)
    ? data
    : Array.isArray((data as { deadlines?: unknown } | null)?.deadlines)
      ? (data as { deadlines: unknown[] }).deadlines
      : [];
  for (const item of list) {
    const deadline = item as { id?: unknown; kind?: unknown; status?: unknown } | null;
    if (
      !deadline ||
      deadline.kind !== "completion" ||
      (deadline.status !== undefined && deadline.status !== "open")
    )
      continue;
    const dueAt = openCompletionDueAt([deadline]);
    if (
      dueAt &&
      typeof deadline.id === "number" &&
      Number.isInteger(deadline.id) &&
      deadline.id > 0
    )
      return { id: deadline.id, dueAt };
  }
  return null;
}

/**
 * هل تسمح نسخة السياسة للباحث بتمديد المهلة؟ تُقرأ كما يقرؤها الخادم (resolveWorkflowConfig ثم completion.researcherMayExtend،
 * وغيابها = لا تمديد). إعدادات لا تُقرأ = null (غير معروف): يُعرض الإجراء ويحكم الخادم برسالته.
 */
export function researcherMayExtendFrom(workflowSchema: unknown): boolean | null {
  try {
    return resolveWorkflowConfig(workflowSchema ?? null).completion.researcherMayExtend === true;
  } catch {
    return null;
  }
}

/** تاريخ اليوم بتوقيت الرياض بصيغة حقل التاريخ (YYYY-MM-DD). */
export function riyadhDateInput(instant: Date): string {
  return new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/** الموعد الجديد نهاية اليوم المختار بتوقيت الرياض (23:59:59)، كما تُحسب مواعيد المهل في الخادم (endOfRiyadhDay). */
export function extensionDueAt(dateText: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = Date.UTC(year, month - 1, day, 23, 59, 59, 0);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    return null;
  return new Date(utc - RIYADH_UTC_OFFSET_MS);
}

/** حدا سبب التمديد كما يشترطهما applications.extendCompletion. */
export const EXTENSION_REASON_MIN = 5;
export const EXTENSION_REASON_MAX = 500;

/** خلل نموذج التمديد قبل الإرسال، أو null. الخادم يعيد الفحص نفسه (موعد بعد الموعد الحالي وبعد الآن، وسبب مكتوب). */
export function extensionFormIssue(form: {
  dateText: string;
  reason: string;
  currentDueAt: Date;
  now?: Date;
}): string | null {
  const newDueAt = extensionDueAt(form.dateText);
  if (!newDueAt) return "اختر الموعد الجديد للمهلة.";
  if (
    newDueAt.getTime() <= form.currentDueAt.getTime() ||
    newDueAt.getTime() <= (form.now ?? new Date()).getTime()
  )
    return "اختر موعدًا بعد الموعد الحالي للمهلة.";
  if (form.reason.trim().length < EXTENSION_REASON_MIN)
    return `اكتب سبب التمديد في ${EXTENSION_REASON_MIN} أحرف على الأقل.`;
  return null;
}

// ── إجراءات مرحلة الدراسة (applications.requestCompletion وresumeClosed، وcasework.recordVerificationAttempt، وworkflow.deadlines) ──

/** بند استكمال كما في completion_requests.items (drizzle/schema.ts CompletionItem) ومدخل requestCompletion. */
export type CompletionItemInput = {
  code: string;
  labelAr: string;
  howToSubmitAr: string;
  documentType?: string;
  factKey?: string;
};
type VerificationAttemptInput = Parameters<
  ReturnType<typeof trpc.casework.recordVerificationAttempt.useMutation>["mutateAsync"]
>[0];
export const VERIFICATION_SOURCE_KINDS = [
  "official_source",
  "document",
  "declaration",
  "field_visit",
  "other",
] as const satisfies readonly VerificationAttemptInput["sourceKind"][];
export const VERIFICATION_OUTCOMES = [
  "confirmed",
  "mismatch",
  "unavailable",
  "error",
] as const satisfies readonly VerificationAttemptInput["outcome"][];

/** المستندات العامة التي يطلبها الباحث إن لم تسمّها النسخة (أنواع applicationDocuments.documentType نفسها)، بالنص الذي يراه المتقدم. */
export const COMPLETION_DOCUMENT_OPTIONS = [
  { documentType: "identity", labelAr: "صورة الهوية الوطنية" },
  { documentType: "family_record", labelAr: "صورة سجل الأسرة" },
  { documentType: "salary_certificate", labelAr: "تعريف بالراتب حديث" },
  { documentType: "bank_statement", labelAr: "كشف حساب بنكي لآخر ثلاثة أشهر" },
  { documentType: "rent_contract", labelAr: "عقد الإيجار الساري" },
  { documentType: "marriage_contract", labelAr: "عقد الزواج" },
  { documentType: "emergency_evidence", labelAr: "ما يثبت الحالة الطارئة" },
] as const;
/** طريقة التقديم كما يكتبها الخادم افتراضيًا (normalizeCompletionItems)، فتطابق المعاينة ما يصل المتقدم تمامًا. */
export const HOW_TO_SUBMIT = {
  document: "صوّر المستند أو اختر ملفه، ثم أرسله من زر «أرسل المطلوب» في صفحة الطلب.",
  fact: "أدخل القيمة المطلوبة في صفحة الاستكمال، ثم أرسلها من زر «أرسل المطلوب».",
} as const;
export const DEFAULT_APPLICANT_INSTRUCTIONS =
  "نحتاج منك ما يلي لإكمال دراسة طلبك. أرسل كل بند من صفحة الطلب قبل انتهاء المهلة.";
export const MAX_COMPLETION_ITEMS = 20;

/** نص يظهر للمتقدم: عربي بلا رموز داخلية لاتينية ولا أرقام طويلة (القاعدة نفسها في الخادم). */
const isSafeApplicantText = (text: unknown): text is string =>
  typeof text === "string" &&
  text.trim().length >= 2 &&
  text.trim().length <= 120 &&
  !/[A-Za-z_]/.test(text) &&
  !/\d{5,}/.test(text);
/** رمز البند بالصيغة التي يقبلها الخادم ([a-z0-9_-]، حتى 64 حرفًا). */
const itemCode = (prefix: "doc" | "fact", id: string) =>
  `${prefix}_${id.toLowerCase().replace(/[^a-z0-9_-]+/g, "_")}`.slice(0, 64);

/**
 * بنود الاستكمال من نسخة سياسة الطلب («قائمة مستندات النسخة وحقائقها»): مستنداتها المطلوبة بأسمائها، ثم المستندات العامة التي
 * لم تسمّها، وحقول مرحلة المتقدم وحدها (ما يثبته الباحث من مصدره لا يُطلب من المتقدم). بلا تكرار للرمز.
 * الاسم بقاعدة الخادم نفسها (normalizeCompletionItems): اسم النسخة أولًا إن عرّفته، وإلا الاسم العام. فإن عرّفت النسخة اسمًا لا يصلح
 * للمتقدم (لاتيني أو برقم طويل) حُجب المستند كله ولم يُستبدل باسم عام، لأن الخادم يرفضه فيفشل الطلب؛ ويُعرض للموظف في blockedDocuments.
 */
export function completionItemOptions(fieldSchema: unknown): {
  documents: CompletionItemInput[];
  facts: CompletionItemInput[];
  blockedDocuments: Array<{ documentType: string; label: string }>;
} {
  const schema = (fieldSchema && typeof fieldSchema === "object" ? fieldSchema : {}) as {
    fields?: unknown;
    requiredDocuments?: unknown;
  };
  const seen = new Set<string>();
  const unique = (item: CompletionItemInput) => {
    if (seen.has(item.code)) return [];
    seen.add(item.code);
    return [item];
  };
  const defaults = new Map<string, string>(
    COMPLETION_DOCUMENT_OPTIONS.map(option => [option.documentType, option.labelAr])
  );
  const blockedDocuments: Array<{ documentType: string; label: string }> = [];
  const blockedTypes = new Set<string>();
  const versionTypes = new Set<string>(); // الخادم يقرأ أول تعريف للنوع في النسخة (find)، فيُتجاهل المكرر بعده.
  const versionDocuments = (
    Array.isArray(schema.requiredDocuments) ? schema.requiredDocuments : []
  ).flatMap(entry => {
    const id = typeof entry === "string" ? entry : (entry as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !/^[a-z0-9_]{1,64}$/.test(id) || versionTypes.has(id)) return [];
    versionTypes.add(id);
    const rawLabel = typeof entry === "string" ? undefined : (entry as { label?: unknown }).label;
    const definedLabel = typeof rawLabel === "string" ? rawLabel.trim() : "";
    if (definedLabel && !isSafeApplicantText(definedLabel)) {
      blockedTypes.add(id);
      blockedDocuments.push({ documentType: id, label: definedLabel });
      return [];
    }
    const labelAr = definedLabel || defaults.get(id);
    return labelAr
      ? unique({
          code: itemCode("doc", id),
          labelAr,
          howToSubmitAr: HOW_TO_SUBMIT.document,
          documentType: id,
        })
      : [];
  });
  const generalDocuments = COMPLETION_DOCUMENT_OPTIONS.flatMap(option =>
    blockedTypes.has(option.documentType)
      ? []
      : unique({
          code: itemCode("doc", option.documentType),
          labelAr: option.labelAr,
          howToSubmitAr: HOW_TO_SUBMIT.document,
          documentType: option.documentType,
        })
  );
  const facts = (Array.isArray(schema.fields) ? schema.fields : []).flatMap(field => {
    const { id, label, stage } = (field ?? {}) as {
      id?: unknown;
      label?: unknown;
      stage?: unknown;
    };
    if (
      typeof id !== "string" ||
      !id ||
      (stage ?? "applicant") !== "applicant" ||
      !isSafeApplicantText(label)
    )
      return [];
    return unique({
      code: itemCode("fact", id),
      labelAr: label.trim(),
      howToSubmitAr: HOW_TO_SUBMIT.fact,
      factKey: id,
    });
  });
  return { documents: [...versionDocuments, ...generalDocuments], facts, blockedDocuments };
}

/** المعلومات التي تُسجّل عليها محاولة تحقق: مفاهيم القاموس النشط (الخادم يرفض رمزًا خارجه)، والمسجلة في الدراسة أولًا. */
export function attemptFactChoices(
  facts: ReadonlyArray<{ fieldKey: string; fieldLabel: string }>,
  catalog: ReadonlyArray<{ key: string; name: string }>
): Array<{ key: string; label: string }> {
  const seen = new Set<string>();
  return [
    ...facts.map(fact => ({ key: fact.fieldKey, label: fact.fieldLabel })),
    ...catalog.map(field => ({ key: field.key, label: field.name })),
  ].filter(choice => choice.key && !seen.has(choice.key) && Boolean(seen.add(choice.key)));
}

/** لماذا لا يُرسل النموذج بعد؟ (null = جاهز). الخادم يعيد الفحص نفسه وأكثر. */
export function completionFormIssue(
  form: { items: readonly CompletionItemInput[]; applicantInstructions: string; reason?: string },
  mode: "request" | "resume"
): string | null {
  if (!form.items.length) return "اختر بندًا واحدًا على الأقل.";
  if (form.items.length > MAX_COMPLETION_ITEMS)
    return `الحد الأقصى ${MAX_COMPLETION_ITEMS} بندًا في الطلب الواحد.`;
  if (form.applicantInstructions.trim().length < 10)
    return "اكتب للمتقدم نصًا واضحًا لا يقل عن 10 أحرف.";
  if (mode === "resume" && (form.reason ?? "").trim().length < 5)
    return "اكتب سبب الاستئناف (5 أحرف على الأقل).";
  return null;
}

const sourceKindLabel: Record<VerificationAttemptInput["sourceKind"], string> = {
  official_source: "مصدر رسمي",
  document: "مستند",
  declaration: "إقرار",
  field_visit: "زيارة ميدانية",
  other: "مصدر آخر",
};
const outcomeLabel: Record<VerificationAttemptInput["outcome"], { label: string; hint: string }> = {
  confirmed: { label: "تأكدت المعلومة", hint: "طابق المصدر ما صرّح به المتقدم." },
  mismatch: {
    label: "لم تطابق",
    hint: "خالف المصدر التصريح؛ سجّل القيمة الموثقة في «حقيقة جديدة».",
  },
  unavailable: {
    label: "تعذر الوصول إلى المصدر",
    hint: "تُسجّل المعلومة «متعذر التحقق»، ولا تتحول إلى صفر أو «غير مستوفية». اطلب بديلًا.",
  },
  error: {
    label: "خطأ تقني في المصدر",
    hint: "عطل تشغيلي لا يُحمَّل على المتقدم. أعد المحاولة لاحقًا أو اطلب بديلًا.",
  },
};

type SheetFailure = { message: string; stops: StopReasonCode[] };
/** قيمة الحقيقة كما يقرؤها الباحث: المنطقية «نعم»/«لا» والقائمة بفاصلة عربية، لا true/false. */
const factValueAr = (value: unknown): string =>
  typeof value === "boolean"
    ? value
      ? "نعم"
      : "لا"
    : Array.isArray(value)
      ? value.map(factValueAr).join("، ")
      : String(value ?? "");
const failureOf = (error: unknown, fallback: string): SheetFailure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
const checkRow =
  "flex min-h-11 items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm leading-6";

/**
 * درج «طلب استكمال» (T05) أو «استئناف طلب مغلق إداريًا» (T10): البنود من قائمة معرّفة، ونص للمتقدم يُعاين قبل الإرسال.
 * مفتاح منع التكرار يُنشأ عند فتح الدرج ويبقى حتى تنجح الإرسالة، فإعادة المحاولة بعد انقطاع لا تنشئ طلبين.
 */
function CompletionSheet({
  open,
  onOpenChange,
  mode,
  applicationId,
  policyVersionId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "request" | "resume";
  applicationId: number;
  policyVersionId: number | null;
  onDone: (message: string) => void;
}) {
  const requestCompletion = trpc.applications.requestCompletion.useMutation();
  const resumeClosed = trpc.applications.resumeClosed.useMutation();
  // بنود النسخة تُقرأ عند فتح الدرج فقط (criteria.getVersion بصلاحية policy.read التي يحملها الباحث).
  const version = trpc.criteria.getVersion.useQuery(
    { versionId: policyVersionId ?? 0 },
    { enabled: open && policyVersionId !== null, retry: false }
  );
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  // تُحفظ رموز البنود المختارة لا نسخها: البند المرسل يُشتق من خيارات النسخة الحالية، فيتبع اسمها ويسقط ما حُجب بعد اختياره.
  const [selectedCodes, setSelectedCodes] = useState<ReadonlySet<string>>(() => new Set());
  const [applicantInstructions, setApplicantInstructions] = useState(
    DEFAULT_APPLICANT_INSTRUCTIONS
  );
  const [internalNote, setInternalNote] = useState("");
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<SheetFailure | null>(null);
  // قبل وصول النسخة لا تُعرض بنود: القائمة العامة قد تخالف ما تسميه النسخة أو تحجبه (الخادم يأخذ اسم النسخة أولًا).
  const versionPending = policyVersionId !== null && version.isLoading;
  const options = completionItemOptions(version.data?.version.fieldSchema);
  const items = versionPending
    ? []
    : [...options.documents, ...options.facts].filter(item => selectedCodes.has(item.code));
  const issue = completionFormIssue({ items, applicantInstructions, reason }, mode);
  const pending = requestCompletion.isPending || resumeClosed.isPending;
  const toggle = (code: string) =>
    setSelectedCodes(previous => {
      const next = new Set(previous);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  const reset = () => {
    setSelectedCodes(new Set());
    setApplicantInstructions(DEFAULT_APPLICANT_INSTRUCTIONS);
    setInternalNote("");
    setReason("");
    setFailure(null);
    setIdempotencyKey(newIdempotencyKey());
  };
  async function submit() {
    if (issue) return;
    setFailure(null);
    try {
      if (mode === "request")
        await requestCompletion.mutateAsync({
          applicationId,
          items,
          applicantInstructions: applicantInstructions.trim(),
          internalNote: internalNote.trim() || undefined,
          idempotencyKey,
        });
      else
        await resumeClosed.mutateAsync({
          applicationId,
          reason: reason.trim(),
          items,
          applicantInstructions: applicantInstructions.trim(),
          idempotencyKey,
        });
      reset();
      onOpenChange(false);
      onDone(
        mode === "request"
          ? `أُرسل طلب الاستكمال للمتقدم (${items.length} ${items.length === 1 ? "بند" : "بنود"})، وبدأت مهلته وتذكيراه تلقائيًا.`
          : "استُؤنف الطلب، وأُرسلت للمتقدم البنود المطلوبة بمهلة جديدة."
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذر إرسال الطلب."));
    }
  }
  const optionList = (title: string, list: CompletionItemInput[]) =>
    list.length > 0 && (
      <fieldset className="mt-4">
        <legend className="text-xs font-black text-slate-700">{title}</legend>
        <div className="mt-2 grid gap-2">
          {list.map(item => (
            <label key={item.code} className={checkRow}>
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 shrink-0"
                checked={selectedCodes.has(item.code)}
                onChange={() => toggle(item.code)}
              />
              <span className="min-w-0 break-words font-bold text-slate-900">{item.labelAr}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "request" ? "طلب استكمال من المتقدم" : "استئناف طلب مغلق إداريًا"}
      description={
        mode === "request"
          ? "اختر ما ينقص الطلب. يصل المتقدم إشعار بالبنود وموعد المهلة، ويُذكَّر مرتين قبل انتهائها."
          : "الإغلاق الإداري ليس رفضًا. الاستئناف يعيد الطلب إلى «بانتظار المتقدم» بمهلة جديدة."
      }
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      {mode === "resume" && (
        <label className="block text-xs font-bold">
          سبب الاستئناف (داخلي)
          <textarea
            className={input}
            value={reason}
            onChange={event => setReason(event.target.value)}
            placeholder="مثال: طلب المتقدم الاستئناف وأفاد بتوفر المستندات"
          />
        </label>
      )}
      {versionPending ? (
        <p role="status" className="mt-4 text-xs font-bold text-slate-600">
          يجري تحميل بنود نسخة السياسة…
        </p>
      ) : (
        <>
          {optionList("المستندات", options.documents)}
          {options.blockedDocuments.length > 0 && (
            <p
              role="status"
              data-testid="completion-blocked-documents"
              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
            >
              لم تُعرض{" "}
              {options.blockedDocuments.length === 1
                ? "وثيقة واحدة"
                : `${options.blockedDocuments.length} وثائق`}{" "}
              من نسخة السياسة لأن اسمها لا يصلح لإشعار المتقدم (
              <span dir="ltr">{options.blockedDocuments.map(item => item.label).join("، ")}</span>).
              يصحح مدير السياسة اسمها بالعربية في النسخة، ثم تُطلب.
            </p>
          )}
          {optionList("معلومات يدخلها المتقدم (من نسخة السياسة)", options.facts)}
        </>
      )}
      {(policyVersionId === null || version.error) && (
        <p
          role="status"
          data-testid="completion-version-unavailable"
          className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
        >
          تعذر قراءة حقول نسخة سياسة الطلب، فتُعرض المستندات العامة فقط.
        </p>
      )}
      <label className="mt-4 block text-xs font-bold">
        نص للمتقدم
        <textarea
          className={input}
          value={applicantInstructions}
          maxLength={1000}
          onChange={event => setApplicantInstructions(event.target.value)}
        />
      </label>
      {mode === "request" && (
        <label className="mt-3 block text-xs font-bold">
          ملاحظة داخلية (لا يراها المتقدم)
          <textarea
            className={input}
            value={internalNote}
            onChange={event => setInternalNote(event.target.value)}
            placeholder="اختياري"
          />
        </label>
      )}
      <section
        data-testid="completion-preview"
        aria-label="معاينة ما سيراه المتقدم"
        className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm leading-6 text-brand-950"
      >
        <p className="text-xs font-black text-brand-800">معاينة ما سيراه المتقدم</p>
        <p className="mt-1 break-words">{applicantInstructions.trim() || "—"}</p>
        {items.length ? (
          <ol className="mt-2 list-decimal space-y-1 pr-5">
            {items.map(item => (
              <li key={item.code}>
                <b>{item.labelAr}</b>
                <span className="block text-xs text-brand-900">{item.howToSubmitAr}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-xs">لم يُختر بند بعد.</p>
        )}
        <p className="mt-2 text-xs">
          تُحسب المهلة من وقت الإرسال بحسب إعدادات نسخة السياسة، وتظهر للمتقدم بالتاريخ والساعة.
        </p>
      </section>
      {issue && (
        <p role="status" className="mt-3 text-xs font-bold text-amber-900">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={Boolean(issue) || pending}
      >
        {pending
          ? "يجري الإرسال…"
          : mode === "request"
            ? `إرسال طلب الاستكمال (${items.length})`
            : "استئناف الطلب وإرسال المطلوب"}
      </Button>
    </ActionSheet>
  );
}

/** حد توصية الباحث في الإحالة كما يشترطه casework.referToCommittee في الخادم. */
export const RECOMMENDATION_MIN = 20;
/** خلل نموذج الإحالة قبل الإرسال، أو null: توصية مكتوبة، ومبلغ موصى به موجب بصيغة واضحة إن كُتب. */
export function referralFormIssue(form: {
  recommendationText: string;
  amountText: string;
}): string | null {
  if (form.recommendationText.trim().length < RECOMMENDATION_MIN)
    return `اكتب توصيتك للجنة في ${RECOMMENDATION_MIN} حرفًا على الأقل.`;
  const amount = parseAmountInput(form.amountText);
  if (amount.error === "ambiguous") return AMOUNT_AMBIGUOUS_MESSAGE;
  if (amount.error || (amount.value !== undefined && amount.value <= 0))
    return "اكتب المبلغ الموصى به رقمًا موجبًا، أو اتركه فارغًا.";
  return null;
}

/**
 * درج «إحالة إلى اللجنة» (T13): توصية الباحث المكتوبة، والمبلغ الموصى به ومستلمه المتوقع. تُجمَّد بيانات الطلب وتقييمه في حزمة، ويفتح
 * رئيس اللجنة جولة التصويت عليها. الخادم هو الحكم: بوابة العرض (ومنها مبلغ نفقة دون الحد الأدنى في المعيار)، والموصى به الإلزامي في برامج
 * المبلغ الذي تقرره اللجنة، وحواجب الدراسة المفتوحة. ورسالته وسبب توقفه يظهران في الدرج كما هما. ومفتاح منع التكرار يبقى حتى تنجح الإحالة.
 */
function ReferralSheet({
  open,
  onOpenChange,
  applicationId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  onDone: (message: string) => void;
}) {
  const refer = trpc.casework.referToCommittee.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [recommendationText, setRecommendationText] = useState("");
  const [amountText, setAmountText] = useState("");
  const [recipientType, setRecipientType] = useState<BenefitRecipientType | "">("");
  const [failure, setFailure] = useState<SheetFailure | null>(null);
  const issue = referralFormIssue({ recommendationText, amountText });
  async function submit() {
    if (issue) return;
    setFailure(null);
    const amount = parseAmountInput(amountText).value;
    try {
      await refer.mutateAsync({
        applicationId,
        recommendationText: recommendationText.trim(),
        ...(amount !== undefined ? { recommendedAmount: amount } : {}),
        ...(recipientType ? { recipientType } : {}),
        idempotencyKey,
      });
      setRecommendationText("");
      setAmountText("");
      setRecipientType("");
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(
        "أُحيل الطلب إلى اللجنة بملف عرض ثابت؛ يفتح رئيس اللجنة جولة التصويت عليه من «طلبات اللجنة»."
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذرت إحالة الطلب."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="إحالة الطلب إلى اللجنة"
      description="اكتب توصيتك للجنة. تُحفظ بيانات الطلب وتقييمه في ملف عرض ثابت لا يتغير، ويفتح رئيس اللجنة جولة التصويت عليه."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && (
        <p
          role="alert"
          data-testid="referral-failure"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <label className="block text-xs font-bold">
        توصية الباحث للجنة
        <textarea
          className={input}
          value={recommendationText}
          maxLength={4000}
          onChange={event => setRecommendationText(event.target.value)}
          placeholder="مثال: تحققت من الدخل والمعالين والمرفقات، وأوصي بعرض الحالة على اللجنة."
        />
      </label>
      <label className="mt-3 block text-xs font-bold">
        المبلغ الموصى به بالريال (اختياري)
        <input
          className={input}
          type="text"
          inputMode="decimal"
          dir="ltr"
          value={amountText}
          onChange={event => setAmountText(event.target.value)}
          placeholder="12,000"
          aria-describedby="referral-amount-help"
        />
        <span id="referral-amount-help" className="mt-1 block font-normal leading-5 text-slate-500">
          يلزم في البرامج التي تقرر اللجنة مبلغها (سداد الديون والترميم والعلاج والطوارئ). وفي
          النفقة والإيجار يُحسب المبلغ من المعيار، فاتركه فارغًا إلا لتوصية بأقل منه.
        </span>
      </label>
      <label className="mt-3 block text-xs font-bold">
        مستلم المنفعة المتوقع (اختياري)
        <select
          className={input}
          value={recipientType}
          onChange={event => setRecipientType(event.target.value as BenefitRecipientType | "")}
        >
          <option value="">بحسب قاعدة المنفعة في المعيار</option>
          {BENEFIT_RECIPIENT_TYPES.map(type => (
            <option key={type} value={type}>
              {BENEFIT_RECIPIENT_LABELS_AR[type]}
            </option>
          ))}
        </select>
      </label>
      {issue && (
        <p role="status" className="mt-3 text-xs font-bold text-amber-900">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={Boolean(issue) || refer.isPending}
      >
        {refer.isPending ? "يجري الإرسال…" : "إحالة إلى اللجنة"}
      </Button>
    </ActionSheet>
  );
}

/** درج «تسجيل محاولة تحقق»: التعذر يُسجَّل «متعذر التحقق» ولا يتحول إلى قيمة صفرية، ويُطلب له بديل. */
function VerificationAttemptSheet({
  open,
  onOpenChange,
  applicationId,
  facts,
  catalog,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  facts: ReadonlyArray<{ fieldKey: string; fieldLabel: string }>;
  catalog: ReadonlyArray<{ key: string; name: string }>;
  onDone: (message: string) => void;
}) {
  const recordAttempt = trpc.casework.recordVerificationAttempt.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [form, setForm] = useState({
    factKey: "",
    sourceKind: "official_source" as VerificationAttemptInput["sourceKind"],
    sourceLabel: "",
    outcome: "" as VerificationAttemptInput["outcome"] | "",
    alternativeRequested: "",
    note: "",
  });
  const [failure, setFailure] = useState<SheetFailure | null>(null);
  const factChoices = attemptFactChoices(facts, catalog);
  const needsAlternative = form.outcome === "unavailable" || form.outcome === "error";
  const issue =
    form.sourceLabel.trim().length < 3
      ? "اكتب اسم المصدر (3 أحرف على الأقل)."
      : !form.outcome
        ? "اختر نتيجة المحاولة."
        : null;
  async function submit() {
    if (issue || !form.outcome) return;
    setFailure(null);
    try {
      await recordAttempt.mutateAsync({
        applicationId,
        factKey: form.factKey || undefined,
        sourceKind: form.sourceKind,
        sourceLabel: form.sourceLabel.trim(),
        outcome: form.outcome,
        alternativeRequested:
          needsAlternative && form.alternativeRequested.trim()
            ? form.alternativeRequested.trim()
            : undefined,
        note: form.note.trim() || undefined,
        idempotencyKey,
      });
      setForm({
        factKey: "",
        sourceKind: "official_source",
        sourceLabel: "",
        outcome: "",
        alternativeRequested: "",
        note: "",
      });
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(
        form.outcome === "unavailable"
          ? "سُجّل تعذر التحقق؛ المعلومة «متعذر التحقق» ولا تُحسب صفرًا."
          : "سُجّلت محاولة التحقق في سجل دراسة الحالة."
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل المحاولة."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="تسجيل محاولة تحقق"
      description="سجّل كل محاولة تحقق ونتيجتها، ولو تعذر الوصول إلى المصدر."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <label className="block text-xs font-bold">
        المعلومة المتحقق منها
        <select
          className={input}
          value={form.factKey}
          onChange={event => setForm({ ...form, factKey: event.target.value })}
        >
          <option value="">الطلب عمومًا</option>
          {factChoices.map(choice => (
            <option key={choice.key} value={choice.key}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-3 block text-xs font-bold">
        نوع المصدر
        <select
          className={input}
          value={form.sourceKind}
          onChange={event =>
            setForm({
              ...form,
              sourceKind: event.target.value as VerificationAttemptInput["sourceKind"],
            })
          }
        >
          {VERIFICATION_SOURCE_KINDS.map(kind => (
            <option key={kind} value={kind}>
              {sourceKindLabel[kind]}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-3 block text-xs font-bold">
        اسم المصدر
        <input
          className={input}
          value={form.sourceLabel}
          maxLength={180}
          onChange={event => setForm({ ...form, sourceLabel: event.target.value })}
          placeholder="مثال: منصة التحقق من الدخل"
        />
      </label>
      <fieldset className="mt-4">
        <legend className="text-xs font-black text-slate-700">النتيجة</legend>
        <div role="radiogroup" aria-label="نتيجة محاولة التحقق" className="mt-2 grid gap-2">
          {VERIFICATION_OUTCOMES.map(outcome => (
            <label
              key={outcome}
              className={`${checkRow} ${form.outcome === outcome ? "border-brand-500 bg-brand-50" : ""}`}
            >
              <input
                type="radio"
                name="verification-outcome"
                className="mt-1 h-5 w-5 shrink-0"
                checked={form.outcome === outcome}
                onChange={() => setForm({ ...form, outcome })}
              />
              <span className="min-w-0">
                <b className="block text-slate-900">{outcomeLabel[outcome].label}</b>
                <span className="block text-xs text-slate-600">{outcomeLabel[outcome].hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {needsAlternative && (
        <label className="mt-3 block text-xs font-bold">
          البديل المطلوب من المتقدم
          <input
            className={input}
            value={form.alternativeRequested}
            maxLength={255}
            onChange={event => setForm({ ...form, alternativeRequested: event.target.value })}
            placeholder="مثال: كشف حساب مختوم من البنك"
          />
        </label>
      )}
      <label className="mt-3 block text-xs font-bold">
        ملاحظة
        <textarea
          className={input}
          value={form.note}
          onChange={event => setForm({ ...form, note: event.target.value })}
          placeholder="اختياري"
        />
      </label>
      {issue && (
        <p role="status" className="mt-3 text-xs font-bold text-amber-900">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={Boolean(issue) || recordAttempt.isPending}
      >
        {recordAttempt.isPending ? "يجري التسجيل…" : "تسجيل المحاولة"}
      </Button>
    </ActionSheet>
  );
}

/**
 * درج «تمديد المهلة» (applications.extendCompletion): موعد جديد بعد الموعد الحالي وسبب مكتوب. الخادم هو الحكم (إعداد البرنامج،
 * والمهلة ما زالت مفتوحة)، ورسالته وسبب توقفه يظهران في الدرج كما هما. مفتاح منع التكرار يبقى حتى ينجح التمديد، فإعادة المحاولة لا تمدد مرتين.
 */
function ExtendCompletionSheet({
  open,
  onOpenChange,
  deadlineId,
  currentDueAt,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deadlineId: number;
  currentDueAt: Date;
  onDone: (message: string) => void;
}) {
  const extend = trpc.applications.extendCompletion.useMutation();
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [dateText, setDateText] = useState("");
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<SheetFailure | null>(null);
  const issue = extensionFormIssue({ dateText, reason, currentDueAt });
  // أقرب يوم يُقبل: اليوم التالي للموعد الحالي بتوقيت الرياض، أو الغد إن مضى الموعد.
  const minDate = riyadhDateInput(
    new Date(Math.max(currentDueAt.getTime(), Date.now()) + 24 * 60 * 60 * 1000)
  );
  async function submit() {
    const newDueAt = extensionDueAt(dateText);
    if (issue || !newDueAt) return;
    setFailure(null);
    try {
      await extend.mutateAsync({ deadlineId, newDueAt, reason: reason.trim(), idempotencyKey });
      setDateText("");
      setReason("");
      setIdempotencyKey(newIdempotencyKey());
      onOpenChange(false);
      onDone(
        "مُدّدت مهلة الاستكمال، وأُعيدت مواعيد التذكير على الموعد الجديد، ويصل المتقدم إشعار به."
      );
    } catch (error) {
      setFailure(failureOf(error, "تعذر تمديد المهلة."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="تمديد مهلة الاستكمال"
      description="اختر موعدًا جديدًا بعد الموعد الحالي واكتب سبب التمديد. يُحفظ السبب في سجل الطلب."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && (
        <p
          role="alert"
          data-testid="extension-failure"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <div className="mt-1 text-xs font-bold text-slate-700">
        الموعد الحالي: <DeadlineBadge dueAt={currentDueAt} />
      </div>
      <label className="mt-3 block text-xs font-bold">
        الموعد الجديد للمهلة
        <input
          className={input}
          type="date"
          dir="ltr"
          min={minDate}
          value={dateText}
          onChange={event => setDateText(event.target.value)}
          aria-describedby="extension-date-help"
        />
      </label>
      <p id="extension-date-help" className="mt-1 text-xs leading-5 text-slate-500">
        تنتهي المهلة في آخر اليوم المختار بتوقيت الرياض.
      </p>
      <label className="mt-3 block text-xs font-bold">
        سبب التمديد
        <textarea
          className={input}
          value={reason}
          maxLength={EXTENSION_REASON_MAX}
          onChange={event => setReason(event.target.value)}
          placeholder="مثال: تأخرت الجهة المصدرة للمستند في إصداره."
        />
      </label>
      {issue && (
        <p role="status" className="mt-3 text-xs font-bold text-amber-900">
          {issue}
        </p>
      )}
      <Button
        type="button"
        className={`mt-4 w-full ${touch}`}
        onClick={submit}
        disabled={Boolean(issue) || extend.isPending}
      >
        {extend.isPending ? "يجري التمديد…" : "تمديد المهلة"}
      </Button>
    </ActionSheet>
  );
}

/**
 * مهام إعادة التحقق المفتوحة الحاجبة (T30): تُنشئها المهمة الدورية بقوة ملزمة، فتحجب القرار البديل بعد إعادة الفتح حتى تُغلق بنتيجة
 * موثقة من قائمة المهام. «مكتملة» و«ملغاة» لا تحجب، ولا غير الحاجبة (blocksDecision = 0).
 */
export function openBlockingReverificationTasks<
  T extends { taskType?: string | null; status?: string | null; blocksDecision?: number | null },
>(tasks: readonly T[]): T[] {
  return tasks.filter(
    task =>
      task.taskType === "reverification" &&
      (task.status === "open" || task.status === "in_progress") &&
      task.blocksDecision !== 0
  );
}

/** اسم نوع المهمة بكلمات العمل؛ النوع غير المعروف يُعرض «مهمة دراسة» لا رمزه. */
export function taskTypeLabel(taskType: string | null | undefined): string {
  return (
    (taskType && (CASE_TASK_TYPE_LABELS_AR as Readonly<Record<string, string>>)[taskType]) ||
    "مهمة دراسة"
  );
}
type TaskRow = {
  id: number;
  title: string;
  status: string;
  priority?: string | null;
  taskType?: string | null;
  outcome?: string | null;
  notPossibleReason?: string | null;
};
export type TaskUpdate = {
  taskId: number;
  status: "in_progress" | "completed";
  resultNote?: string;
  outcome?: TaskOutcome;
  notPossibleReason?: string;
};

/**
 * ما يمنع إغلاق المهمة قبل الإرسال (كما يرفضه الخادم): توثيق ما انتُهي إليه لكل مهمة (taskInputIssue)، ولمهمة إعادة التحقق مخرج من
 * TASK_OUTCOMES، و«تعذّر تنفيذها» بسبب لا يقل عن الحد.
 */
export function taskCloseIssue(
  task: Pick<TaskRow, "taskType">,
  note: string,
  outcome: TaskOutcome | "",
  reason: string
): string | null {
  if (!note.trim()) return "وثّق ما انتهيت إليه قبل إكمال المهمة.";
  if (task.taskType !== "reverification") return null;
  if (!outcome)
    return "اختر نتيجة إعادة التحقق قبل إغلاق المهمة؛ لا تُغلق مهمة إعادة التحقق بلا نتيجة موثقة.";
  if (outcome === "not_possible" && reason.trim().length < NOT_POSSIBLE_REASON_MIN)
    return `اكتب سبب تعذّر التنفيذ في ${NOT_POSSIBLE_REASON_MIN} أحرف على الأقل.`;
  return null;
}

/**
 * إجراءات مهمة واحدة في قائمة «المهام». مهمة التصعيد لا تُبدأ ولا تُغلق من هنا (updateTask يرفضها): يغلقها جواب مسؤول السياسة
 * وحده. ومهمة إعادة التحقق (T30، ملزمة تحجب القرار البديل) تُغلق بنتيجة موثقة من TASK_OUTCOMES، و«تعذّر تنفيذها» بسبب مكتوب.
 */
export function TaskActions({
  task,
  canAct,
  busy = false,
  onUpdate,
}: {
  task: TaskRow;
  canAct: boolean;
  busy?: boolean;
  onUpdate: (update: TaskUpdate) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState<TaskOutcome | "">("");
  const [reason, setReason] = useState("");
  const [attempted, setAttempted] = useState(false);
  if (task.taskType === "escalation")
    return task.status === "completed" ? null : (
      <p
        data-testid={`task-escalation-note-${task.id}`}
        className="mt-2 text-xs leading-5 text-violet-950"
      >
        يغلقها جواب مسؤول السياسة من صفحة تصعيدات الأحكام، لا تحديث حالتها من هنا. تبقى حاجبة للقرار
        حتى يُجاب.
      </p>
    );
  if (!canAct) return null;
  if (task.status === "open")
    return (
      <Button
        size="sm"
        className={`mt-2 ${touch}`}
        variant="outline"
        disabled={busy}
        onClick={() => onUpdate({ taskId: task.id, status: "in_progress" })}
      >
        بدء المهمة
      </Button>
    );
  if (task.status !== "in_progress") return null;
  const reverification = task.taskType === "reverification";
  const issue = taskCloseIssue(task, note, outcome, reason);
  const errorId = `task-close-issue-${task.id}`;
  const close = async () => {
    setAttempted(true);
    if (issue) return;
    await onUpdate({
      taskId: task.id,
      status: "completed",
      resultNote: note.trim(),
      ...(reverification && outcome
        ? { outcome, ...(outcome === "not_possible" ? { notPossibleReason: reason.trim() } : {}) }
        : {}),
    });
  };
  return (
    <div className="mt-2 space-y-2">
      {reverification && (
        <label className="block text-xs font-bold text-slate-800">
          نتيجة إعادة التحقق
          <select
            className={input}
            value={outcome}
            onChange={event => setOutcome(event.target.value as TaskOutcome | "")}
            aria-invalid={attempted && Boolean(note.trim()) && !outcome}
            aria-describedby={attempted && issue ? errorId : undefined}
          >
            <option value="">اختر النتيجة</option>
            {TASK_OUTCOMES.map(item => (
              <option key={item} value={item}>
                {TASK_OUTCOME_LABELS_AR[item]}
              </option>
            ))}
          </select>
        </label>
      )}
      {reverification && outcome === "not_possible" && (
        <label className="block text-xs font-bold text-slate-800">
          سبب تعذّر التنفيذ
          <textarea
            className={input}
            value={reason}
            onChange={event => setReason(event.target.value)}
            aria-invalid={attempted && Boolean(issue)}
            aria-describedby={attempted && issue ? errorId : undefined}
          />
        </label>
      )}
      <label className="block text-xs font-bold text-slate-800">
        ما انتهيت إليه
        <textarea
          className={input}
          value={note}
          onChange={event => setNote(event.target.value)}
          placeholder="وثق ما انتهيت إليه"
          aria-invalid={attempted && !note.trim()}
          aria-describedby={attempted && issue ? errorId : undefined}
        />
      </label>
      {attempted && issue && (
        <p id={errorId} role="alert" className="text-xs font-bold leading-5 text-rose-800">
          {issue}
        </p>
      )}
      <Button size="sm" className={touch} disabled={busy} onClick={close}>
        إكمال وتوثيق
      </Button>
    </div>
  );
}

// ── نموذج «حقيقة جديدة»: المصدر والفترة ومفتاح منع التكرار، وإحلال حقيقة (ترقية إقرار بمستند) ──

export type FactForm = {
  fieldKey: string;
  fieldLabel: string;
  value: string;
  valueKind: "declared" | "verified" | "derived" | "human_judgment";
  evidenceState: "declared" | "pending_verification" | "verified" | "conflicting";
  isPolicyValue: boolean;
  policyRationale: string;
  /** «» = بلا مصدر محدد: لا يُرسل المصدر فيبقى NULL كما كان، فلا يُوسم مشتق أو حكم بشري بـ«مستند» بصمت. */
  sourceKind: FactSourceKind | "";
  periodStart: string;
  periodEnd: string;
  /** الحقيقة التي يحلّ محلها هذا التسجيل (ترقية إقرار)، ومصدرها لتقدير هبوط الرتبة. */
  supersedesFactId: number | null;
  supersedesLabel: string;
  supersededSource: string | null;
  changeKind: FactChangeKind | "";
  changeRationale: string;
};
export const EMPTY_FACT_FORM: FactForm = {
  fieldKey: "",
  fieldLabel: "",
  value: "",
  valueKind: "verified",
  evidenceState: "verified",
  isPolicyValue: false,
  policyRationale: "",
  sourceKind: "",
  periodStart: "",
  periodEnd: "",
  supersedesFactId: null,
  supersedesLabel: "",
  supersededSource: null,
  changeKind: "",
  changeRationale: "",
};

/** لماذا لا يُحفظ نموذج الحقيقة بعد؟ (null = جاهز). الخادم يعيد الفحص نفسه. */
export function factFormIssue(form: FactForm): string | null {
  if (Boolean(form.periodStart) !== Boolean(form.periodEnd))
    return "سجّل فترة الحقيقة ببدايتها ونهايتها معًا، أو اتركهما معًا.";
  if (form.periodStart && form.periodEnd && form.periodStart > form.periodEnd)
    return "بداية فترة الحقيقة بعد نهايتها.";
  if (form.supersedesFactId !== null && sourceDowngrades(form.supersededSource, form.sourceKind)) {
    if (!form.changeKind)
      return "مصدر الحقيقة الجديدة أدنى رتبة من مصدر ما تستبدله. اختر سبب التغيير واكتب مبرره.";
    if (form.changeRationale.trim().length < CHANGE_RATIONALE_MIN_CLIENT)
      return `اكتب مبرر تغيير الحقيقة في ${CHANGE_RATIONALE_MIN_CLIENT} أحرف على الأقل.`;
  }
  return null;
}

/** حمولة casework.recordFact من النموذج: المصدر دائمًا، والفترة والإحلال حين تُعبّأ، ومبرر التغيير حين يلزم. */
export function recordFactInput(applicationId: number, form: FactForm, idempotencyKey: string) {
  const downgrades =
    form.supersedesFactId !== null && sourceDowngrades(form.supersededSource, form.sourceKind);
  return {
    applicationId,
    fieldKey: form.fieldKey,
    fieldLabel: form.fieldLabel,
    valueKind: form.valueKind,
    value: { value: form.value },
    evidenceState: form.evidenceState,
    isPolicyValue: form.isPolicyValue,
    policyRationale: form.policyRationale || undefined,
    ...(form.sourceKind ? { sourceKind: form.sourceKind } : {}),
    ...(form.periodStart && form.periodEnd
      ? { periodStart: form.periodStart, periodEnd: form.periodEnd }
      : {}),
    ...(form.supersedesFactId !== null
      ? {
          supersedesFactId: form.supersedesFactId,
          ...(downgrades && form.changeKind
            ? { changeKind: form.changeKind, changeRationale: form.changeRationale.trim() }
            : {}),
        }
      : {}),
    idempotencyKey,
  };
}

/** موعد مهلة الاستكمال المفتوحة لطلب في الطابور (تبويب «بانتظار المتقدم» وحده). */
function RowDeadline({ applicationId }: { applicationId: number }) {
  const deadlines = trpc.workflow.deadlines.useQuery({ applicationId }, { retry: false });
  const dueAt = openCompletionDueAt(deadlines.data);
  return dueAt ? (
    <span className="mt-2 block">
      <DeadlineBadge dueAt={dueAt} />
    </span>
  ) : null;
}

/**
 * مفتاح منع تكرار لكل نموذج إنشاء (دليل أو مهمة). يبقى للمدخل نفسه، فالضغطة الثانية أو إعادة المحاولة بعد رد ضائع تعيد النتيجة
 * المحفوظة ولا تكتب قيدًا ثانيًا. ويتجدد إن تغيّر المدخل (وإلا ردّ الخادم idempotency_conflict) أو بعد نجاح الحفظ.
 */
function useFormIdempotencyKeys() {
  const keys = useRef(new Map<string, { key: string; signature: string }>());
  return {
    keyFor(form: string, input: unknown) {
      const signature = JSON.stringify(input);
      const current = keys.current.get(form);
      if (current?.signature === signature) return current.key;
      const key = newIdempotencyKey();
      keys.current.set(form, { key, signature });
      return key;
    },
    reset(form: string) {
      keys.current.delete(form);
    },
  };
}

/** يُرسل تاريخ المستند إن مُلئ، وتاريخ انتهاء الهوية لمرفق الهوية وحده إن مُلئ؛ الفارغ لا يُرسل فلا يمحو ما سُجّل. */
export function documentDatesPayload(
  dates: { documentDate?: string; expiresAt?: string } | undefined,
  isIdentity: boolean
): { documentDate?: string; expiresAt?: string } {
  const documentDate = dates?.documentDate?.trim();
  const expiresAt = isIdentity ? dates?.expiresAt?.trim() : undefined;
  return { ...(documentDate ? { documentDate } : {}), ...(expiresAt ? { expiresAt } : {}) };
}

/**
 * التاريخ المسجل على المرفق (عمود date يصل منتصف ليل UTC) بصيغة «سنة-شهر-يوم»، أو null. يُعرض للباحث حتى لا يظن أن الحقل
 * الفارغ يعني «لا تاريخ مسجل»؛ فالخادم لا يمحو المسجل حين يُترك الحقل فارغًا.
 */
export function recordedDocumentDate(value: unknown): string | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return null;
}

/**
 * سطر أثر «تاريخ المستند» بحسب نوع المرفق: عمر المستند يُحسب لمستند الدخل وحده (server/domain/evidenceValidity.ts)،
 * وغيره يُحفظ للرجوع إليه. إن كان للمرفق تاريخ مسجل فالحقل الفارغ يُبقيه.
 */
export function documentDateHint(isIncome: boolean, recorded: string | null): string {
  if (!isIncome) return "يُحفظ مع المرفق للرجوع إليه، ولا يغيّر نتيجة الطلب.";
  return recorded
    ? "عمر مستند الدخل يُحسب من هذا التاريخ، وإن تُرك الحقل فارغًا يبقى التاريخ المسجل."
    : "عمر مستند الدخل يُحسب من هذا التاريخ، وإن تُرك فارغًا يُحسب من يوم رفع المرفق.";
}

/** حقلا التاريخ في مراجعة المرفق، ولكل منهما سطر يشرح أثره والتاريخ المسجل إن وُجد. تاريخ الانتهاء لمرفق الهوية وحده. */
function DocumentDateFields({
  documentId,
  isIdentity,
  isIncome,
  recorded,
  value,
  onChange,
}: {
  documentId: number;
  isIdentity: boolean;
  isIncome: boolean;
  recorded: { documentDate: string | null; expiresAt: string | null };
  value: { documentDate?: string; expiresAt?: string };
  onChange: (next: { documentDate?: string; expiresAt?: string }) => void;
}) {
  return (
    <div className="mt-2 grid gap-2">
      <label
        className="block text-xs font-bold text-slate-700"
        htmlFor={`document-date-${documentId}`}
      >
        تاريخ المستند (اختياري)
      </label>
      <input
        id={`document-date-${documentId}`}
        type="date"
        className={input}
        value={value.documentDate ?? ""}
        onChange={event => onChange({ ...value, documentDate: event.target.value })}
        aria-describedby={`document-date-hint-${documentId}`}
      />
      <p id={`document-date-hint-${documentId}`} className="text-xs leading-5 text-slate-600">
        {recorded.documentDate && (
          <span
            data-testid={`document-date-recorded-${documentId}`}
            className="block font-bold text-slate-700"
          >
            المسجل حاليًا: <bdi dir="ltr">{recorded.documentDate}</bdi>
          </span>
        )}
        {documentDateHint(isIncome, recorded.documentDate)}
      </p>
      {isIdentity && (
        <>
          <label
            className="block text-xs font-bold text-slate-700"
            htmlFor={`identity-expiry-${documentId}`}
          >
            تاريخ انتهاء الهوية (اختياري)
          </label>
          <input
            id={`identity-expiry-${documentId}`}
            type="date"
            className={input}
            value={value.expiresAt ?? ""}
            onChange={event => onChange({ ...value, expiresAt: event.target.value })}
            aria-describedby={`identity-expiry-hint-${documentId}`}
          />
          <p id={`identity-expiry-hint-${documentId}`} className="text-xs leading-5 text-slate-600">
            {recorded.expiresAt && (
              <span
                data-testid={`identity-expiry-recorded-${documentId}`}
                className="block font-bold text-slate-700"
              >
                المسجل حاليًا: <bdi dir="ltr">{recorded.expiresAt}</bdi>
              </span>
            )}
            إذا انتهت الهوية قبل يوم القرار فلن يُسجَّل القرار حتى تُرفق هوية سارية.
          </p>
        </>
      )}
    </div>
  );
}

export default function CaseworkWorkspace() {
  const [, setLocation] = useLocation();
  const { user, logout } = useAuth();
  const canRead = hasAnyPermission(user, CASEWORK_READ_PERMISSIONS);
  const canVerify = hasPermission(user, "casework.verify");
  const canRecommend = hasPermission(user, "casework.recommend");
  // الطابور من workflow.queue({tab}) (من QUEUE_TABS بفهارس 0017 ومؤشر صفحات): التبويب المختار وحده، بأعمدة الصف المختصرة لا الصف الكامل.
  const queueScope = viewerQueueScope(user);
  const tabs = queueScope ? queueTabsForScope(queueScope) : [];
  const [storedTab, setStoredTab] = useState<QueueTabKey | null>(readStoredTab);
  const tab = storedTab && tabs.includes(storedTab) ? storedTab : (tabs[0] ?? null);
  const queuePage = trpc.workflow.queue.useInfiniteQuery(
    { tab: tab ?? "new" },
    {
      enabled: canRead && tab !== null,
      getNextPageParam: last => last?.nextCursor ?? undefined,
      retry: false,
    }
  );
  const supportTypeList = trpc.supportTypes.list.useQuery(undefined, {
    enabled: canRead && tab !== null,
  });
  const [showOutside, setShowOutside] = useState(false);
  // حل مؤقت لما لا يقع في أي تبويب: لا يُحمَّل إلا بطلب صريح (انظر rowsOutsideQueueTabs).
  const outsidePages = useCursorPages();
  const outsideQueue = trpc.applications.reviewQueue.useQuery(
    { cursor: outsidePages.cursor },
    { enabled: canRead && showOutside, ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  const fieldCatalog = trpc.policyCatalog.listFields.useQuery(undefined, {
    enabled: canRead && canVerify,
  });
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const value = new URLSearchParams(window.location.search).get("applicationId");
    return value && Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
  });
  const workspace = trpc.casework.overview.useQuery(
    { applicationId: selectedId ?? 0 },
    { enabled: canRead && selectedId !== null }
  );
  // الطابور مطوي ما دام طلب مختارًا (يبقى الطلب المختار و«تغيير الطلب»)، فيبدأ التفصيل من أعلى الشاشة لا بعد طابور طويل.
  const [queueOpen, setQueueOpen] = useState(selectedId === null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedId !== null) detailRef.current?.scrollIntoView?.({ block: "start" });
  }, [selectedId]);
  const [factOpen, setFactOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [fact, setFact] = useState<FactForm>(EMPTY_FACT_FORM);
  // مفتاح منع التكرار يُنشأ مع النموذج ويبقى حتى تنجح الإرسالة، فإعادة المحاولة بعد انقطاع لا تسجل حقيقتين.
  const [factKey, setFactKey] = useState(newIdempotencyKey);
  const factFormRef = useRef<HTMLDetailsElement>(null);
  const factValueRef = useRef<HTMLTextAreaElement>(null);
  const [evidence, setEvidence] = useState({
    evidenceType: "",
    title: "",
    externalReference: "",
    factId: "",
    documentId: "",
  });
  const [task, setTask] = useState({
    taskType: "verify_fact" as const,
    title: "",
    instructions: "",
    priority: "normal" as const,
    factId: "",
    evidenceId: "",
  });
  const [documentNotes, setDocumentNotes] = useState<Record<number, string>>({});
  // تاريخ المستند وتاريخ انتهاء الهوية لكل مرفق، اختياريان ويُرسلان مع المراجعة إن مُلئا فقط.
  const [documentDates, setDocumentDates] = useState<
    Record<number, { documentDate?: string; expiresAt?: string }>
  >({});
  const formKeys = useFormIdempotencyKeys();

  const refresh = async () => {
    await workspace.refetch();
    await queuePage.refetch();
    if (showOutside) await outsideQueue.refetch();
  };
  const recordFact = trpc.casework.recordFact.useMutation();
  const createEvidence = trpc.casework.createEvidence.useMutation();
  const reviewEvidence = trpc.casework.reviewEvidence.useMutation();
  const reviewDocument = trpc.casework.reviewDocument.useMutation();
  const createTask = trpc.casework.createTask.useMutation();
  const updateTask = trpc.casework.updateTask.useMutation();
  const applyPolicyFacts = trpc.casework.applyPolicyFacts.useMutation();
  const isParty = Boolean(
    user &&
    workspace.data &&
    (user.id === workspace.data.application.applicantUserId ||
      user.id === workspace.data.application.submittedByUserId)
  );
  const mayVerify = canVerify && !isParty;
  const mayRecommend = canRecommend && !isParty;
  const [sheet, setSheet] = useState<
    "referral" | "completion" | "resume" | "attempt" | "extend" | null
  >(null);
  const typeNames = new Map(
    (supportTypeList.data ?? []).map(type => [type.id, type.name] as const)
  );
  const tabRows: QueueItem[] = (queuePage.data?.pages ?? [])
    .flatMap(page => (page?.items ?? []) as readonly unknown[])
    .map(row => {
      const application = row as QueueItem["application"] & { supportTypeName?: unknown };
      return {
        application,
        supportTypeName:
          typeof application.supportTypeName === "string"
            ? application.supportTypeName
            : (typeNames.get(application.supportTypeId ?? -1) ?? "نوع دعم غير متاح في القائمة"),
      };
    });
  const outside = showOutside
    ? rowsOutsideQueueTabs(
        (outsideQueue.data?.items ?? []) as unknown as QueueItem[],
        tabs,
        user?.id ?? 0
      )
    : null;
  const chooseTab = (key: QueueTabKey) => {
    setStoredTab(key);
    storeTab(key);
  };
  const selectedAxes = axesOfRow(workspace.data?.application);
  // T05 من «ناقص» لاستبدال الطلب المرحّل العام وحده؛ طلب الاستكمال الجاري بمهلته لا يُستبدل.
  const canRequestCompletion = Boolean(
    selectedAxes &&
    axesMatch(selectedAxes, TRANSITIONS.request_completion.from) &&
    (selectedAxes.verification !== "incomplete" ||
      (workspace.data &&
        "legacyCompletionOpen" in workspace.data &&
        workspace.data.legacyCompletionOpen))
  );
  const canResume = Boolean(
    selectedAxes && axesMatch(selectedAxes, TRANSITIONS.resume_closed.from)
  );
  // T13: الطلب المكتمل تحققه والمقروءة سياسته يُحال من هنا (محاور البطاقة نفسها)، والخادم يعيد فحص البوابة والحواجب.
  const canRefer = Boolean(
    selectedAxes && axesMatch(selectedAxes, TRANSITIONS.refer_to_committee.from)
  );
  const canRecordAttempt = selectedAxes?.request === "submitted";
  const awaitingApplicant =
    selectedAxes?.request === "submitted" && selectedAxes.verification === "incomplete";
  const selectedDeadlines = trpc.workflow.deadlines.useQuery(
    { applicationId: selectedId ?? 0 },
    { enabled: canRead && selectedId !== null && awaitingApplicant, retry: false }
  );
  const selectedDueAt = awaitingApplicant ? openCompletionDueAt(selectedDeadlines.data) : null;
  // التمديد لمهلة مفتوحة برقمها، وبحسب إعداد «للباحث تمديد مهلة الاستكمال» في نسخة سياسة الطلب كما يقرؤه الخادم. إن تعذر
  // معرفة الإعداد (لا نسخة مختارة أو تعذرت قراءتها) يُعرض الإجراء ويظهر رفض الخادم برسالته.
  const openDeadline = awaitingApplicant ? openCompletionDeadline(selectedDeadlines.data) : null;
  const selectedPolicyVersionId =
    (workspace.data?.application as { selectedPolicyVersionId?: number | null } | undefined)
      ?.selectedPolicyVersionId ?? null;
  const extensionVersion = trpc.criteria.getVersion.useQuery(
    { versionId: selectedPolicyVersionId ?? 0 },
    {
      enabled: canVerify && openDeadline !== null && selectedPolicyVersionId !== null,
      retry: false,
    }
  );
  const extensionAllowed: boolean | null =
    selectedPolicyVersionId === null || extensionVersion.error
      ? null
      : extensionVersion.data
        ? researcherMayExtendFrom(
            (extensionVersion.data.version as { workflowSchema?: unknown }).workflowSchema
          )
        : false;
  const stopReasonCode =
    (workspace.data?.application as { stopReasonCode?: string | null } | undefined)
      ?.stopReasonCode ?? null;
  const facts = workspace.data?.facts ?? [];
  const supersededFactIds = new Set(
    facts
      .map(item => (item as { supersedesFactId?: number | null }).supersedesFactId)
      .filter((id): id is number => typeof id === "number")
  );
  const policyVersionId =
    (workspace.data?.application as { selectedPolicyVersionId?: number | null } | undefined)
      ?.selectedPolicyVersionId ?? null;
  const catalog = fieldCatalog.data ?? [];
  // بطاقات الشروط والضوابط من casework.overview لنطاق الموظف وحده (نطاق اللجنة لا يحملها)، ومهام إعادة التحقق الحاجبة.
  const conditionsOverview = conditionsOverviewOf(workspace.data);
  // الأسرة والبنود لنطاق الباحث (casework أو all) وحده، كما يحرسهما الخادم (caseworkScopeApplication). تُركَّب بعد
  // وصول نطاق الطلب من casework.overview، فلا تُطلب قراءة يرفضها الخادم لعضو اللجنة، ولا قبل معرفة النطاق.
  const caseworkScope = workspace.data?.scope === "casework" || workspace.data?.scope === "all";
  // نسخة الطلب أُوقف قبولها بمصير «تُعاد الدراسة»: ينتظر النسخة التالية، أو انتقل إليها فيراجع الباحث ما تغيّر.
  const versionTransition = (
    workspace.data as
      { versionTransition?: { kind: string; messageAr?: string; changes?: string[] } } | undefined
  )?.versionTransition;
  // الحالة النهائية تقفل كتابة الأسرة والبنود في الخادم (caseworkMutationError: final_state_locked)، فلا تُعرض أزرارها ويُشرح السبب.
  const finalLocked = isDecisionLockedState(
    String((workspace.data?.application as { state?: string } | undefined)?.state ?? "")
  );
  const sectionLockReason =
    mayVerify && finalLocked ? stopReasonStaffMessage("final_state_locked") : null;
  const reverificationTasks = openBlockingReverificationTasks(
    (workspace.data?.tasks ?? []) as ReadonlyArray<{
      taskType?: string | null;
      status?: string | null;
      blocksDecision?: number | null;
    }>
  );
  const judgmentBlockedReason = isParty
    ? "لا يسجّل صاحب الطلب ولا من أدخله بالنيابة حكمًا عليه ولا يصعّد سؤاله؛ يلزم باحث آخر لا صلة له بالطلب."
    : !canRecommend
      ? "عرض فقط: تسجيل الحكم والتصعيد لمن يملك صلاحية التوصية في دراسة الحالة."
      : null;
  const factDirty = fact.fieldKey !== "" || fact.supersedesFactId !== null;
  const completionActions = [
    {
      key: "referral" as const,
      label: "إحالة إلى اللجنة",
      icon: <Send className="h-4 w-4" />,
      show: mayRecommend && canRefer,
    },
    {
      key: "completion" as const,
      label: "طلب استكمال",
      icon: <FilePlus2 className="h-4 w-4" />,
      show: mayVerify && canRequestCompletion,
    },
    {
      key: "attempt" as const,
      label: "تسجيل محاولة تحقق",
      icon: <SearchX className="h-4 w-4" />,
      show: mayVerify && canRecordAttempt,
    },
    {
      key: "extend" as const,
      label: "تمديد المهلة",
      icon: <CalendarClock className="h-4 w-4" />,
      show: mayVerify && openDeadline !== null && extensionAllowed !== false,
    },
    {
      key: "resume" as const,
      label: "استئناف الطلب",
      icon: <RotateCcw className="h-4 w-4" />,
      show: mayVerify && canResume,
    },
  ].filter(action => action.show);
  // الإجراء الرئيسي واحد في ActionBar: الحقيقة قيد التسجيل أولًا، وإلا أول إجراء متاح (الإحالة بعد اكتمال الدراسة، ثم طلب استكمال ثم محاولة
  // التحقق ثم الاستئناف)؛ والباقي أزرار ثانوية.
  const primarySheet = !factDirty ? (completionActions[0] ?? null) : null;
  const secondaryActions = completionActions.filter(action => action !== primarySheet);
  const factIssue = factFormIssue(fact);
  const sheetDone = async (message: string) => {
    setNotice(message);
    await refresh();
  };
  // بعد التمديد يُغلق الخادم المهلة القديمة ويفتح مهلة جديدة برقم وموعد جديدين، فتُعاد قراءة مهل الطلب المختار
  // ليظهر الموعد الجديد في «بانتظار المتقدم» ويُرسل أي تمديد تالٍ برقم المهلة المفتوحة لا القديمة.
  const extendDone = async (message: string) => {
    await sheetDone(message);
    await selectedDeadlines.refetch();
  };
  const queueButton = (item: QueueItem, showDeadline = false) => {
    const axes = axesOfRow(item.application);
    return (
      <button
        key={item.application.id}
        onClick={() => {
          setSelectedId(item.application.id);
          setNotice("");
          setQueueOpen(false);
        }}
        className={`min-h-11 w-full rounded-2xl border p-3 text-right transition ${selectedId === item.application.id ? "border-brand-500 bg-brand-50" : "border-slate-200 hover:border-slate-300"}`}
      >
        <b className="block break-words text-sm text-slate-900">
          <bdi dir="ltr" className="whitespace-nowrap">
            {item.application.referenceCode}
          </bdi>
        </b>
        <span className="mt-1 block text-xs text-slate-600">
          {item.supportTypeName} · طلب رقم <span dir="ltr">{item.application.id}</span>
        </span>
        <span className="mt-2 inline-block rounded-full bg-slate-100 px-2 py-1 text-[11px] text-slate-600">
          حالة الطلب: {statusMeta[item.application.state]?.label ?? "حالة تحتاج مراجعة"}
        </span>
        {axes && <QueueAxisChips axes={axes} />}
        {showDeadline && <RowDeadline applicationId={item.application.id} />}
      </button>
    );
  };

  // ضغطتان في اللحظة نفسها تسبقان تعطّل الزر (isPending يتأخر إلى الرسم التالي)، فالثانية لا تُرسل ما دامت الأولى جارية.
  const acting = useRef(false);
  async function act(action: () => Promise<void>) {
    if (acting.current) return;
    acting.current = true;
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر حفظ الإجراء.");
    } finally {
      acting.current = false;
    }
  }
  async function saveFact() {
    if (!selectedId || factFormIssue(fact)) return;
    try {
      await recordFact.mutateAsync(recordFactInput(selectedId, fact, factKey));
      setFact(EMPTY_FACT_FORM);
      setFactKey(newIdempotencyKey());
      setNotice(
        fact.supersedesFactId !== null
          ? "حُفظت الحقيقة الموثقة وحلّت محل الإقرار؛ يبقى الإقرار في السجل."
          : "حُفظت الحقيقة كسجل مستقل؛ لم تستبدل تصريح المتقدم أو القرار."
      );
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر حفظ الحقيقة.");
    }
  }
  /** «رقِّ بمستند»: يفتح نموذج الحقيقة الجديدة بمفهوم الإقرار ومصدر «مستند» ويحلّ محله، ثم يقود الباحث إلى حقل القيمة. */
  function upgradeDeclaration(declared: FactLike) {
    setFact({
      ...EMPTY_FACT_FORM,
      fieldKey: declared.fieldKey,
      fieldLabel: catalog.find(item => item.key === declared.fieldKey)?.name ?? declared.fieldLabel,
      sourceKind: "document",
      supersedesFactId: declared.id,
      supersedesLabel: declared.fieldLabel,
      supersededSource: declared.sourceKind ?? null,
    });
    setFactKey(newIdempotencyKey());
    setFactOpen(true);
    factFormRef.current?.scrollIntoView?.({ block: "start" });
    factValueRef.current?.focus({ preventScroll: true });
  }
  async function saveEvidence() {
    if (!selectedId) return;
    const input = {
      applicationId: selectedId,
      evidenceType: evidence.evidenceType,
      title: evidence.title,
      externalReference: evidence.externalReference || undefined,
      factId: evidence.factId ? Number(evidence.factId) : undefined,
      documentId: evidence.documentId ? Number(evidence.documentId) : undefined,
    };
    try {
      await createEvidence.mutateAsync({
        ...input,
        idempotencyKey: formKeys.keyFor("evidence", input),
      });
      formKeys.reset("evidence");
      setEvidence({
        evidenceType: "",
        title: "",
        externalReference: "",
        factId: "",
        documentId: "",
      });
      setNotice("أضيف الدليل بحالة «مطلوب»؛ لا يعني ذلك التحقق منه.");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر إضافة الدليل.");
    }
  }
  async function saveTask() {
    if (!selectedId) return;
    const input = {
      applicationId: selectedId,
      taskType: task.taskType,
      title: task.title,
      instructions: task.instructions,
      priority: task.priority,
      factId: task.factId ? Number(task.factId) : undefined,
      evidenceId: task.evidenceId ? Number(task.evidenceId) : undefined,
    };
    try {
      await createTask.mutateAsync({ ...input, idempotencyKey: formKeys.keyFor("task", input) });
      formKeys.reset("task");
      setTask({
        taskType: "verify_fact",
        title: "",
        instructions: "",
        priority: "normal",
        factId: "",
        evidenceId: "",
      });
      setNotice("أنشئت مهمة دراسة واضحة ولا تغير قرار الطلب أو مبلغ الدعم.");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر إنشاء المهمة.");
    }
  }

  return (
    <DashboardLayout>
      <main className="group/page mx-auto w-full max-w-7xl space-y-5 p-3 pb-10 sm:p-6" dir="rtl">
        <header className="rounded-3xl bg-slate-950 p-4 text-white shadow-xl sm:p-7">
          <p className="text-sm font-bold text-brand-300">دراسة الحالة</p>
          <h1 className="mt-1 text-xl font-black sm:text-3xl">
            حقائق وأدلة ومهام، لا قرار آلي جديد
          </h1>
          <details className="mt-2">
            <summary className="flex min-h-11 cursor-pointer items-center text-xs font-bold text-brand-300">
              عن هذه المساحة
            </summary>
            <p className="max-w-3xl text-sm leading-6 text-slate-300">
              تسجل هذه المساحة ما قاله المتقدم، وما تحقق منه الدارس، وما اشتقته المنصة، وما يحتاج
              حكمًا بشريًا. لا تنشر سياسة ولا تقرر قبولًا ولا تحدد مبلغ دعم.
            </p>
            <div className="mt-3 rounded-2xl border border-slate-700 bg-slate-900/70 p-3 text-xs leading-5 text-slate-200">
              <ShieldCheck className="mb-1 h-5 w-5 text-brand-300" />
              لا تحذف تصريح المتقدم عند ظهور قيمة موثقة؛ يحتفظ النظام بالسجلين وسبب القيمة المعتمدة.
              {user?.loginMethod === "internal_demo" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={logout}
                  className="mt-3 min-h-11 w-full border-slate-500 bg-slate-800 text-white hover:bg-slate-700"
                >
                  إنهاء الجلسة التجريبية
                </Button>
              )}
            </div>
          </details>
        </header>
        {!canRead ? (
          <section
            role="alert"
            className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
          >
            <h2 className="font-black">لا تملك صلاحية الاطلاع على دراسة الحالة</h2>
            <p className="mt-1 text-sm leading-6">
              هذه المساحة للباحث (دارس الحالة) ولمن يملك صلاحية الاطلاع على الطلبات. إن كان هذا خطأ
              فاطلب من مدير النظام مراجعة أدوارك.
            </p>
          </section>
        ) : (
          <>
            <details className="rounded-2xl border border-sky-200 bg-sky-50 px-4">
              <summary className="flex min-h-11 cursor-pointer items-center font-black text-sky-950">
                لا ترى طلبًا هنا؟ هذه ليست نهاية الطريق
              </summary>
              <p className="text-sm leading-6 text-sky-900">
                تظهر هنا الطلبات المفتوحة القابلة للدراسة فقط. إذا كانت القائمة فارغة، افتح «طلبات
                المراجعة» لمعرفة حالة الطلبات.
              </p>
              <div className="my-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  className={touch}
                  onClick={() => setLocation("/admin?tab=requests")}
                >
                  فتح طلبات المراجعة
                </Button>
              </div>
            </details>
            {!canVerify && !canRecommend && (
              <p
                role="status"
                className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-bold leading-6 text-slate-700"
              >
                عرض للاطلاع فقط: دورك يقرأ سجلات دراسة الحالة دون تسجيل حقائق أو أدلة أو مهام أو
                إعادة قراءة السياسة.
              </p>
            )}
            <div className="grid gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]">
              <aside className="min-w-0 rounded-3xl border border-slate-200 bg-white p-3 shadow-sm">
                {!queueOpen && selectedId !== null ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="casework-change-application"
                    className={`${touch} w-full`}
                    onClick={() => setQueueOpen(true)}
                  >
                    تغيير الطلب
                  </Button>
                ) : (
                  <>
                    <h2 className="px-2 py-2 text-base font-black text-slate-900">طابور الباحث</h2>
                    <p className="px-2 text-xs leading-5 text-slate-500">اختر طلبًا لعرض سجلاته.</p>
                    {tab === null ? (
                      <p
                        data-testid="casework-no-tabs"
                        className="mt-3 rounded-2xl bg-slate-50 p-4 text-sm leading-6 text-slate-600"
                      >
                        لا تبويبات لطابور الباحث في نطاق دورك. تجد طلبات اللجنة في صفحة «طلبات
                        اللجنة»، ويمكن فتح طلب محدد من رابطه.
                      </p>
                    ) : (
                      <>
                        <div
                          role="tablist"
                          aria-label="تبويبات طابور الباحث"
                          className="mt-3 grid grid-cols-2 gap-2"
                        >
                          {tabs.map(key => (
                            <button
                              key={key}
                              type="button"
                              role="tab"
                              aria-selected={tab === key}
                              onClick={() => chooseTab(key)}
                              className={`min-h-11 h-auto rounded-xl border px-2 py-2 text-xs font-black leading-5 transition ${tab === key ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300"}`}
                            >
                              {QUEUE_TABS[key].labelAr}
                              {tab === key && queuePage.data && (
                                <>
                                  {" "}
                                  <span dir="ltr" className="tabular-nums">
                                    ({tabRows.length}
                                    {queuePage.hasNextPage ? "+" : ""})
                                  </span>
                                </>
                              )}
                            </button>
                          ))}
                        </div>
                        <div
                          role="tabpanel"
                          aria-label={QUEUE_TABS[tab].labelAr}
                          className="mt-3 space-y-2"
                        >
                          {queuePage.isLoading ? (
                            <LoadingState label="يجري تحميل الطلبات…" />
                          ) : queuePage.error ? (
                            <ErrorState
                              message={`تعذر تحميل الطابور: ${queuePage.error.message}`}
                              onRetry={() => void queuePage.refetch()}
                            />
                          ) : tabRows.length === 0 ? (
                            <EmptyState
                              message={TAB_EMPTY_TEXT[tab] ?? "لا توجد طلبات في هذا التبويب."}
                            />
                          ) : (
                            tabRows.map(item => queueButton(item, tab === "awaiting_applicant"))
                          )}
                          {queuePage.hasNextPage && (
                            <Button
                              type="button"
                              variant="outline"
                              className={`${touch} w-full`}
                              disabled={queuePage.isFetchingNextPage}
                              onClick={() => void queuePage.fetchNextPage()}
                            >
                              {queuePage.isFetchingNextPage ? "يجري تحميل المزيد…" : "عرض المزيد"}
                            </Button>
                          )}
                        </div>
                      </>
                    )}
                    <div className="mt-4 border-t border-slate-100 pt-3">
                      {!showOutside ? (
                        <Button
                          type="button"
                          variant="ghost"
                          data-testid="casework-outside-toggle"
                          className={`${touch} w-full justify-start text-right text-xs font-bold text-slate-700`}
                          onClick={() => setShowOutside(true)}
                        >
                          عرض الطلبات المفتوحة خارج التبويبات
                        </Button>
                      ) : (
                        <div data-testid="casework-outside">
                          <h3 className="px-2 text-sm font-black text-amber-900">
                            طلبات مفتوحة خارج التبويبات (مؤقت)
                          </h3>
                          <p className="px-2 text-xs leading-5 text-slate-500">
                            طلبات مقدَّمة لا يقع أي منها في تبويب، مثل تحقق جارٍ لدى باحث آخر أو طلب
                            غير مسند. تُعرض هنا حتى يُضاف تبويبها في الطابور.
                          </p>
                          {outsideQueue.isLoading ? (
                            <LoadingState label="يجري التحميل…" />
                          ) : outsideQueue.error ? (
                            <ErrorState
                              message={`تعذر التحميل: ${outsideQueue.error.message}`}
                              onRetry={() => void outsideQueue.refetch()}
                            />
                          ) : outside &&
                            outside.unmatched.length + outside.withoutAxes.length === 0 ? (
                            <EmptyState message="كل الطلبات المفتوحة في تبويباتها." />
                          ) : (
                            outside && (
                              <div className="mt-2 space-y-2">
                                {outside.unmatched.map(item => queueButton(item))}
                                {outside.withoutAxes.length > 0 && (
                                  <>
                                    <h4 className="px-2 pt-2 text-xs font-black text-amber-900">
                                      تنتظر مزامنة المحاور ({outside.withoutAxes.length})
                                    </h4>
                                    {outside.withoutAxes.map(item => queueButton(item))}
                                  </>
                                )}
                              </div>
                            )
                          )}
                          <PageNav
                            page={outsidePages.page}
                            nextCursor={outsideQueue.data?.nextCursor}
                            onOlder={outsidePages.older}
                            onNewer={outsidePages.newer}
                          />
                        </div>
                      )}
                    </div>
                  </>
                )}
              </aside>
              <section className="min-w-0 space-y-5">
                {selectedId === null ? (
                  <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">
                    <ClipboardCheck className="mx-auto h-9 w-9 text-brand-700" />
                    <h2 className="mt-3 font-black text-slate-900">ابدأ باختيار طلب</h2>
                    <p className="mt-2 text-sm leading-6">
                      ستظهر بعدها سجلات الحقيقة والدليل والمهمة، وكل واحد منها له هدف مستقل.
                    </p>
                  </div>
                ) : (
                  <>
                    <div
                      ref={detailRef}
                      className="scroll-mt-20 rounded-3xl border border-brand-200 bg-brand-50 p-4"
                    >
                      <b className="text-brand-950">
                        الطلب المختار:{" "}
                        {workspace.data?.application.referenceCode ? (
                          <bdi dir="ltr" className="whitespace-nowrap">
                            {workspace.data.application.referenceCode}
                          </bdi>
                        ) : workspace.error ? (
                          "غير متاح"
                        ) : (
                          "يجري التحميل…"
                        )}
                      </b>
                      {workspace.isLoading && <LoadingState label="يجري تحميل دراسة الطلب…" />}
                      {workspace.error && (
                        <div data-testid="casework-overview-error">
                          <ErrorState
                            message={
                              workspace.error.data?.code === "FORBIDDEN"
                                ? `لا يمكنك الاطلاع على دراسة هذا الطلب: ${workspace.error.message}`
                                : workspace.error.message
                            }
                            onRetry={() => void workspace.refetch()}
                          />
                        </div>
                      )}
                      {isParty && (
                        <p
                          data-testid="casework-party-note"
                          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-900"
                        >
                          لا يجوز لصاحب الطلب أو لمن أدخله بالنيابة عنه أن يدرسه أو يتحقق منه؛ يلزم
                          باحث آخر لا صلة له بالطلب.
                        </p>
                      )}
                      {versionTransition &&
                        versionTransition.kind !== "none" &&
                        versionTransition.messageAr && (
                          <div
                            role="note"
                            data-testid="casework-version-transition"
                            className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                          >
                            <p>{versionTransition.messageAr}</p>
                            {versionTransition.changes && versionTransition.changes.length > 0 && (
                              <>
                                <p className="mt-1">ما تغيّر في النسخة الجديدة:</p>
                                <ul className="mt-1 list-disc space-y-0.5 ps-4 font-normal">
                                  {versionTransition.changes.map(change => (
                                    <li key={change} className="[overflow-wrap:anywhere]">
                                      {change}
                                    </li>
                                  ))}
                                </ul>
                              </>
                            )}
                          </div>
                        )}
                      {(mayVerify || mayRecommend) && secondaryActions.length > 0 && (
                        <div className="mt-3 grid gap-2 sm:grid-cols-3">
                          {secondaryActions.map(action => (
                            <Button
                              key={action.key}
                              size="sm"
                              variant="outline"
                              className={touch}
                              onClick={() => setSheet(action.key)}
                            >
                              {action.icon}
                              {action.label}
                            </Button>
                          ))}
                        </div>
                      )}
                      {stopReasonCode && (
                        <p
                          data-testid="casework-stop-reason"
                          className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                        >
                          سبب التوقف: {stopReasonStaffMessage(stopReasonCode)}
                        </p>
                      )}
                      {awaitingApplicant && (
                        <div
                          data-testid="casework-awaiting-applicant"
                          className="mt-3 rounded-lg border border-amber-200 bg-white p-2 text-xs font-bold leading-6 text-amber-950"
                        >
                          يوجد طلب استكمال مفتوح بانتظار المتقدم.{" "}
                          {selectedDueAt ? (
                            <DeadlineBadge dueAt={selectedDueAt} />
                          ) : (
                            <span className="font-normal">
                              يظهر موعد المهلة هنا متى أتاحه الخادم.
                            </span>
                          )}
                          {mayVerify && openDeadline && extensionAllowed === false && (
                            <span
                              data-testid="casework-extension-disabled"
                              className="mt-1 block font-normal"
                            >
                              لا يسمح إعداد هذا البرنامج للباحث بتمديد المهلة.
                            </span>
                          )}
                        </div>
                      )}
                      {reverificationTasks.length > 0 && (
                        <div
                          role="alert"
                          data-testid="casework-reverification-notice"
                          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-6 text-rose-950"
                        >
                          <p>
                            حان موعد إعادة التحقق الدوري لهذا الطلب:{" "}
                            {reverificationTasks.length === 1 ? (
                              "مهمة إعادة تحقق مفتوحة"
                            ) : (
                              <>
                                <span dir="ltr" className="tabular-nums">
                                  {reverificationTasks.length}
                                </span>{" "}
                                مهام إعادة تحقق مفتوحة
                              </>
                            )}{" "}
                            تحجب القرار البديل.
                          </p>
                          <p className="font-normal">
                            أعد دراسة الحالة بعد إعادة فتح القرار، ثم أغلق المهمة من قائمة «المهام»
                            بنتيجة موثقة («نُفذت» أو «تعذّر تنفيذها» بسببه أو «لم تعد لازمة»). لا يُسجَّل
                            القرار البديل قبل إغلاقها، وانقضاء المدة وحده لا يغيّر الأهلية.
                          </p>
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {mayRecommend && (
                          <Button
                            size="sm"
                            className={touch}
                            onClick={async () => {
                              try {
                                const result = await applyPolicyFacts.mutateAsync({
                                  applicationId: selectedId,
                                  note: "أعيدت قراءة السياسة باستخدام الحقائق المعتمدة في دراسة الحالة.",
                                });
                                setNotice(
                                  `أعيدت قراءة السياسة. أنشئ ${result.createdEvidence} دليل و${result.createdTasks} مهمة؛ عناصر المنع المفتوحة: ${result.blockerCount}.`
                                );
                                await refresh();
                              } catch (error) {
                                setNotice(
                                  error instanceof Error
                                    ? error.message
                                    : "تعذرت إعادة قراءة السياسة."
                                );
                              }
                            }}
                            disabled={applyPolicyFacts.isPending}
                          >
                            {applyPolicyFacts.isPending
                              ? "يجري إعادة القراءة…"
                              : "اعتماد الحقائق وإعادة قراءة السياسة"}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className={touch}
                          onClick={() => setLocation(`/application/${selectedId}`)}
                        >
                          فتح بطاقة الطلب والقرار
                        </Button>
                      </div>
                      {selectedAxes && (
                        <div className="mt-3">
                          <StatusCard audience="staff" axes={selectedAxes} />
                        </div>
                      )}
                      <details className="mt-2">
                        <summary className="flex min-h-11 cursor-pointer items-center text-xs font-bold text-brand-900">
                          عن القيمة المعتمدة للسياسة
                        </summary>
                        <p className="text-sm leading-6 text-brand-900">
                          القيمة المعتمدة للسياسة لا تسجل إلا بعد تحقق أو اشتقاق أو حكم بشري مع سبب
                          واضح. عند إعادة القراءة، تتحول آثار طلب الدليل والإحالة إلى عناصر دراسة
                          محفوظة وتمنع القرار حتى تغلق.
                        </p>
                      </details>
                    </div>
                    {notice && (
                      <div
                        role="status"
                        className="rounded-2xl border border-sky-200 bg-sky-50 p-3 text-sm leading-6 text-sky-950"
                      >
                        {notice}
                      </div>
                    )}
                    {mayVerify && (
                      <details
                        ref={factFormRef}
                        data-testid="fact-form"
                        open={factOpen || factDirty}
                        onToggle={event => setFactOpen(event.currentTarget.open)}
                        className="scroll-mt-24 rounded-3xl border border-slate-200 bg-white px-4 pb-4 shadow-sm"
                      >
                        <summary className="flex min-h-11 cursor-pointer items-center gap-2">
                          <Scale className="h-5 w-5 text-brand-700" />
                          <h2 className="font-black">حقيقة جديدة</h2>
                        </summary>
                        {fact.supersedesFactId !== null && (
                          <div
                            data-testid="fact-supersedes-banner"
                            className="mt-3 rounded-xl border border-brand-200 bg-brand-50 p-3 text-xs font-bold leading-5 text-brand-950"
                          >
                            <p>
                              ترقية إقرار «{fact.supersedesLabel}»: ما تسجله هنا يحلّ محل الإقرار،
                              ويبقى الإقرار في السجل.
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className={`mt-2 ${touch}`}
                              onClick={() => {
                                setFact(EMPTY_FACT_FORM);
                                setFactKey(newIdempotencyKey());
                              }}
                            >
                              إلغاء الترقية
                            </Button>
                          </div>
                        )}
                        <p className="mt-2 text-xs leading-5 text-slate-500">
                          سجل القيمة دون استبدال قيمة سابقة. اختر المفهوم من القاموس حتى يمكن
                          للسياسة قراءته لاحقًا.
                        </p>
                        <label className="mt-3 block text-xs font-bold">
                          مفهوم من القاموس
                          <select
                            className={input}
                            value={fact.fieldKey}
                            disabled={fact.supersedesFactId !== null}
                            onChange={e => {
                              const selected = fieldCatalog.data?.find(
                                item => item.key === e.target.value
                              );
                              setFact({
                                ...fact,
                                fieldKey: selected?.key ?? "",
                                fieldLabel: selected?.name ?? "",
                              });
                            }}
                          >
                            <option value="">اختر مفهومًا</option>
                            {fieldCatalog.data?.map(item => (
                              <option key={item.id} value={item.key}>
                                {item.name}
                                {item.unitLabel ? ` — ${item.unitLabel}` : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <p className="mt-2 text-xs text-slate-500">
                          الاسم المحفوظ: {fact.fieldLabel || "سيظهر بعد اختيار مفهوم"}
                        </p>
                        <label className="mt-3 block text-xs font-bold">
                          القيمة
                          <textarea
                            ref={factValueRef}
                            className={input}
                            value={fact.value}
                            onChange={e => setFact({ ...fact, value: e.target.value })}
                            placeholder="اكتب القيمة أو خلاصة الحكم"
                          />
                        </label>
                        <label className="mt-3 block text-xs font-bold">
                          نوع القيمة
                          <select
                            className={input}
                            value={fact.valueKind}
                            onChange={e =>
                              setFact({
                                ...fact,
                                valueKind: e.target.value as typeof fact.valueKind,
                              })
                            }
                          >
                            {Object.entries(labels)
                              .filter(([key]) =>
                                ["declared", "verified", "derived", "human_judgment"].includes(key)
                              )
                              .map(([key, label]) => (
                                <option key={key} value={key}>
                                  {label}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label className="mt-3 block text-xs font-bold">
                          حالة الدليل
                          <select
                            className={input}
                            value={fact.evidenceState}
                            onChange={e =>
                              setFact({
                                ...fact,
                                evidenceState: e.target.value as typeof fact.evidenceState,
                              })
                            }
                          >
                            <option value="declared">مصرح به</option>
                            <option value="pending_verification">بانتظار تحقق</option>
                            <option value="verified">موثق</option>
                            <option value="conflicting">متعارض</option>
                          </select>
                        </label>
                        <label className="mt-3 block text-xs font-bold">
                          مصدر القيمة
                          <select
                            className={input}
                            value={fact.sourceKind}
                            onChange={e =>
                              setFact({
                                ...fact,
                                sourceKind: e.target.value as FactSourceKind | "",
                              })
                            }
                          >
                            <option value="">بلا مصدر محدد</option>
                            {FACT_SOURCE_KINDS.map(kind => (
                              <option key={kind} value={kind}>
                                {FACT_SOURCE_KIND_LABELS_AR[kind]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <fieldset className="mt-3">
                          <legend className="text-xs font-bold">فترة القيمة (اختياري)</legend>
                          <div className="mt-1 grid grid-cols-2 gap-2">
                            <label className="block text-xs">
                              من
                              <input
                                type="date"
                                className={input}
                                value={fact.periodStart}
                                onChange={e => setFact({ ...fact, periodStart: e.target.value })}
                              />
                            </label>
                            <label className="block text-xs">
                              إلى
                              <input
                                type="date"
                                className={input}
                                value={fact.periodEnd}
                                onChange={e => setFact({ ...fact, periodEnd: e.target.value })}
                              />
                            </label>
                          </div>
                        </fieldset>
                        <label className="mt-3 flex min-h-11 items-center gap-2 text-xs font-bold">
                          <input
                            type="checkbox"
                            checked={fact.isPolicyValue}
                            onChange={e => setFact({ ...fact, isPolicyValue: e.target.checked })}
                          />
                          تعتمد هذه القيمة في قراءة السياسة
                        </label>
                        {fact.isPolicyValue && (
                          <label className="mt-3 block text-xs font-bold">
                            سبب الاعتماد
                            <textarea
                              className={input}
                              value={fact.policyRationale}
                              onChange={e => setFact({ ...fact, policyRationale: e.target.value })}
                              placeholder="مثال: طابق تعريف الراتب المرفوع"
                            />
                          </label>
                        )}
                        {fact.supersedesFactId !== null &&
                          sourceDowngrades(fact.supersededSource, fact.sourceKind) && (
                            <div
                              data-testid="fact-change-reason"
                              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3"
                            >
                              <label className="block text-xs font-bold">
                                سبب التغيير
                                <select
                                  className={input}
                                  value={fact.changeKind}
                                  onChange={e =>
                                    setFact({
                                      ...fact,
                                      changeKind: e.target.value as FactChangeKind | "",
                                    })
                                  }
                                >
                                  <option value=""></option>
                                  <option value="changed_fact">تغيّرت الحقيقة</option>
                                  <option value="correction">تصحيح</option>
                                </select>
                              </label>
                              <label className="mt-3 block text-xs font-bold">
                                مبرر التغيير
                                <textarea
                                  className={input}
                                  value={fact.changeRationale}
                                  onChange={e =>
                                    setFact({ ...fact, changeRationale: e.target.value })
                                  }
                                  placeholder="اكتب لماذا انخفض مصدر القيمة"
                                />
                              </label>
                            </div>
                          )}
                        {factFormIssue(fact) && (
                          <p
                            role="status"
                            data-testid="fact-form-issue"
                            className="mt-3 text-xs font-bold leading-5 text-amber-900"
                          >
                            {factFormIssue(fact)}
                          </p>
                        )}
                        <Button
                          className={`mt-4 w-full ${touch}`}
                          onClick={saveFact}
                          disabled={
                            recordFact.isPending || !fact.fieldKey || Boolean(factFormIssue(fact))
                          }
                        >
                          <Plus className="h-4 w-4" /> حفظ الحقيقة
                        </Button>
                      </details>
                    )}
                    {conditionsOverview && (
                      <ConditionsPanel
                        key={`conditions-${selectedId}`}
                        overview={conditionsOverview}
                        applicationId={selectedId}
                        canRecord={mayRecommend}
                        blockedReason={judgmentBlockedReason}
                        onDone={sheetDone}
                      />
                    )}
                    {caseworkScope && (
                      <details className="rounded-3xl border border-slate-200 bg-white px-4 pb-1 shadow-sm">
                        <summary className="flex min-h-11 cursor-pointer items-center font-black text-slate-900">
                          إقرارات المتقدم
                        </summary>
                        <DeclarationProposals
                          key={`declarations-${selectedId}`}
                          applicationId={selectedId}
                          facts={facts as unknown as readonly FactLike[]}
                          canAdopt={mayVerify && !finalLocked}
                          lockedReason={sectionLockReason}
                          onAdopted={sheetDone}
                          onUpgrade={upgradeDeclaration}
                        />
                      </details>
                    )}
                    {caseworkScope && (
                      <details className="rounded-3xl border border-slate-200 bg-white px-4 pb-4 shadow-sm">
                        <summary className="flex min-h-11 cursor-pointer items-center font-black text-slate-900">
                          الأسرة والبنود
                        </summary>
                        <div className="grid min-w-0 gap-5 xl:grid-cols-2">
                          <HouseholdTab
                            key={`household-${selectedId}`}
                            applicationId={selectedId}
                            canWrite={mayVerify && !finalLocked}
                            lockedReason={sectionLockReason}
                            onChanged={() => void refresh()}
                          />
                          <ItemsTab
                            key={`items-${selectedId}`}
                            applicationId={selectedId}
                            canWrite={mayVerify && !finalLocked}
                            lockedReason={sectionLockReason}
                            onChanged={() => void refresh()}
                          />
                        </div>
                      </details>
                    )}
                    <details className="rounded-3xl border border-amber-200 bg-amber-50 px-4 pb-4 shadow-sm">
                      <summary className="flex min-h-11 cursor-pointer items-center gap-2">
                        <FileCheck2 className="h-5 w-5 text-amber-700" />
                        <h2 className="font-black text-amber-950">توثيق مرفقات الطلب</h2>
                      </summary>
                      <p className="mt-2 text-xs leading-5 text-amber-900">
                        حالة المرفق لا تحفظ لمجرد تغيير قائمة. وثق نتيجة المراجعة هنا لتظهر في سجل
                        الطلب وليسمح النظام بالقرار النهائي. إذا رُفض مرفق ثم ظهر تحقق جديد، سجّل
                        مراجعة ثانية؛ لا يُحذف الرفض السابق من سجل الأحداث.
                      </p>
                      <div className="mt-3 grid gap-3 md:grid-cols-3">
                        {workspace.data && workspace.data.documents.length === 0 ? (
                          <EmptyState message="لا توجد مرفقات مرفوعة في هذا الطلب." />
                        ) : (
                          workspace.data?.documents.map(document => (
                            <article
                              key={document.id}
                              className="rounded-2xl border border-amber-200 bg-white p-3"
                            >
                              <b className="block break-words text-sm text-slate-900">
                                <bdi>{document.originalFilename}</bdi>
                              </b>
                              <p className="mt-1 text-xs text-slate-600">
                                الحالة الحالية:{" "}
                                {document.verificationState === "verified"
                                  ? "تم التحقق"
                                  : document.verificationState === "rejected"
                                    ? "مرفوض"
                                    : "بانتظار التحقق"}
                              </p>
                              {mayVerify && document.verificationState !== "verified" && (
                                <>
                                  <textarea
                                    className={`${input} mt-2`}
                                    value={documentNotes[document.id] ?? ""}
                                    onChange={event =>
                                      setDocumentNotes({
                                        ...documentNotes,
                                        [document.id]: event.target.value,
                                      })
                                    }
                                    placeholder={
                                      document.verificationState === "rejected"
                                        ? "سبب المراجعة الثانية والتصحيح"
                                        : "سبب التحقق أو الرفض"
                                    }
                                  />
                                  <DocumentDateFields
                                    documentId={document.id}
                                    isIdentity={IDENTITY_DOCUMENT_TYPES.includes(
                                      document.documentType ?? ""
                                    )}
                                    isIncome={INCOME_DOCUMENT_TYPES.includes(
                                      document.documentType ?? ""
                                    )}
                                    recorded={{
                                      documentDate: recordedDocumentDate(
                                        (document as { documentDate?: unknown }).documentDate
                                      ),
                                      expiresAt: recordedDocumentDate(
                                        (document as { expiresAt?: unknown }).expiresAt
                                      ),
                                    }}
                                    value={documentDates[document.id] ?? {}}
                                    onChange={next =>
                                      setDocumentDates({ ...documentDates, [document.id]: next })
                                    }
                                  />
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    <Button
                                      size="sm"
                                      className={touch}
                                      onClick={async () => {
                                        try {
                                          await reviewDocument.mutateAsync({
                                            documentId: document.id,
                                            verificationState: "verified",
                                            reviewerNote: documentNotes[document.id] ?? "",
                                            ...documentDatesPayload(
                                              documentDates[document.id],
                                              IDENTITY_DOCUMENT_TYPES.includes(
                                                document.documentType ?? ""
                                              )
                                            ),
                                          });
                                          setNotice(
                                            document.verificationState === "rejected"
                                              ? "حُفظت مراجعة ثانية واعتماد المرفق في سجل دراسة الحالة."
                                              : "حُفظ تحقق المرفق في سجل دراسة الحالة."
                                          );
                                          await refresh();
                                        } catch (error) {
                                          setNotice(
                                            error instanceof Error
                                              ? error.message
                                              : "تعذر حفظ تحقق المرفق."
                                          );
                                        }
                                      }}
                                      disabled={
                                        reviewDocument.isPending ||
                                        (documentNotes[document.id] ?? "").trim().length < 3
                                      }
                                    >
                                      {document.verificationState === "rejected"
                                        ? "إعادة التوثيق واعتماد المرفق"
                                        : "توثيق المرفق"}
                                    </Button>
                                    {document.verificationState === "pending" && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className={touch}
                                        onClick={async () => {
                                          try {
                                            await reviewDocument.mutateAsync({
                                              documentId: document.id,
                                              verificationState: "rejected",
                                              reviewerNote: documentNotes[document.id] ?? "",
                                              ...documentDatesPayload(
                                                documentDates[document.id],
                                                IDENTITY_DOCUMENT_TYPES.includes(
                                                  document.documentType ?? ""
                                                )
                                              ),
                                            });
                                            setNotice("حُفظ رفض المرفق في سجل دراسة الحالة.");
                                            await refresh();
                                          } catch (error) {
                                            setNotice(
                                              error instanceof Error
                                                ? error.message
                                                : "تعذر حفظ رفض المرفق."
                                            );
                                          }
                                        }}
                                        disabled={
                                          reviewDocument.isPending ||
                                          (documentNotes[document.id] ?? "").trim().length < 3
                                        }
                                      >
                                        رفض المرفق
                                      </Button>
                                    )}
                                  </div>
                                </>
                              )}
                            </article>
                          ))
                        )}
                      </div>
                    </details>
                    {(mayVerify || mayRecommend) && (
                      <div className="grid gap-3 xl:grid-cols-2">
                        {mayVerify && (
                          <details className="rounded-3xl border border-slate-200 bg-white px-4 pb-4 shadow-sm">
                            <summary className="flex min-h-11 cursor-pointer items-center gap-2">
                              <FileCheck2 className="h-5 w-5 text-sky-700" />
                              <h2 className="font-black">دليل مطلوب</h2>
                            </summary>
                            <p className="mt-2 text-xs leading-5 text-slate-500">
                              الطلب أو الاستلام لا يساوي التوثيق. اربطه بالحقيقة أو المرفق إن كان
                              ذلك هو سببه.
                            </p>
                            <label className="mt-3 block text-xs font-bold">
                              نوع الدليل
                              <input
                                className={input}
                                value={evidence.evidenceType}
                                onChange={e =>
                                  setEvidence({ ...evidence, evidenceType: e.target.value })
                                }
                                placeholder="مثال: تعريف راتب"
                              />
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              العنوان
                              <input
                                className={input}
                                value={evidence.title}
                                onChange={e => setEvidence({ ...evidence, title: e.target.value })}
                                placeholder="مثال: تعريف راتب حديث"
                              />
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              حقيقة مرتبطة
                              <select
                                className={input}
                                value={evidence.factId}
                                onChange={e => setEvidence({ ...evidence, factId: e.target.value })}
                              >
                                <option value="">لا توجد حقيقة محددة</option>
                                {workspace.data?.facts.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {item.fieldLabel}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              مرفق مرتبط
                              <select
                                className={input}
                                value={evidence.documentId}
                                onChange={e =>
                                  setEvidence({ ...evidence, documentId: e.target.value })
                                }
                              >
                                <option value="">لا يوجد مرفق محدد</option>
                                {workspace.data?.documents.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {item.originalFilename}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              مرجع خارجي اختياري
                              <input
                                className={input}
                                value={evidence.externalReference}
                                onChange={e =>
                                  setEvidence({ ...evidence, externalReference: e.target.value })
                                }
                                placeholder="رقم مرجعي أو ملاحظة"
                              />
                            </label>
                            <Button
                              className={`mt-4 w-full ${touch}`}
                              variant="outline"
                              onClick={saveEvidence}
                              disabled={createEvidence.isPending}
                            >
                              <Plus className="h-4 w-4" /> إضافة دليل
                            </Button>
                          </details>
                        )}
                        {mayRecommend && (
                          <details className="rounded-3xl border border-slate-200 bg-white px-4 pb-4 shadow-sm">
                            <summary className="flex min-h-11 cursor-pointer items-center gap-2">
                              <ListTodo className="h-5 w-5 text-violet-700" />
                              <h2 className="font-black">مهمة دراسة</h2>
                            </summary>
                            <p className="mt-2 text-xs leading-5 text-slate-500">
                              تجعل العمل البشري قابلاً للمتابعة بلا افتراض قرار. اربطها بما تحتاجه
                              حتى لا تصبح عنوانًا عامًا.
                            </p>
                            <label className="mt-3 block text-xs font-bold">
                              نوع المهمة
                              <select
                                className={input}
                                value={task.taskType}
                                onChange={e =>
                                  setTask({
                                    ...task,
                                    taskType: e.target.value as typeof task.taskType,
                                  })
                                }
                              >
                                <option value="verify_fact">تحقق من حقيقة</option>
                                <option value="evidence_request">طلب دليل</option>
                                <option value="human_judgment">حكم بشري</option>
                                <option value="follow_up">متابعة</option>
                                <option value="committee_brief">مذكرة لجنة</option>
                              </select>
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              حقيقة مرتبطة
                              <select
                                className={input}
                                value={task.factId}
                                onChange={e => setTask({ ...task, factId: e.target.value })}
                              >
                                <option value="">لا توجد حقيقة محددة</option>
                                {workspace.data?.facts.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {item.fieldLabel}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              دليل مرتبط
                              <select
                                className={input}
                                value={task.evidenceId}
                                onChange={e => setTask({ ...task, evidenceId: e.target.value })}
                              >
                                <option value="">لا يوجد دليل محدد</option>
                                {workspace.data?.evidence.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {item.title}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              العنوان
                              <input
                                className={input}
                                value={task.title}
                                onChange={e => setTask({ ...task, title: e.target.value })}
                                placeholder="مثال: تحقق من مصدر الدخل"
                              />
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              ما المطلوب؟
                              <textarea
                                className={input}
                                value={task.instructions}
                                onChange={e => setTask({ ...task, instructions: e.target.value })}
                                placeholder="اكتب الإجراء المطلوب والنتيجة المنتظرة"
                              />
                            </label>
                            <label className="mt-3 block text-xs font-bold">
                              الأولوية
                              <select
                                className={input}
                                value={task.priority}
                                onChange={e =>
                                  setTask({
                                    ...task,
                                    priority: e.target.value as typeof task.priority,
                                  })
                                }
                              >
                                <option value="normal">عادية</option>
                                <option value="high">عالية</option>
                              </select>
                            </label>
                            <Button
                              className={`mt-4 w-full ${touch}`}
                              variant="secondary"
                              onClick={saveTask}
                              disabled={createTask.isPending}
                            >
                              <Plus className="h-4 w-4" /> إنشاء مهمة
                            </Button>
                          </details>
                        )}
                      </div>
                    )}
                    <details className="rounded-3xl border border-slate-200 bg-white px-4 pb-4 shadow-sm">
                      <summary className="flex min-h-11 cursor-pointer items-center">
                        <h2 className="font-black">سجل الحقائق والأدلة والمهام</h2>
                      </summary>
                      <div className="mt-4 grid gap-4 lg:grid-cols-3">
                        <div>
                          <h3 className="text-sm font-black text-brand-800">الحقائق</h3>
                          <div className="mt-2 space-y-2">
                            {workspace.data?.facts.length ? (
                              workspace.data.facts.map(item => (
                                <article
                                  key={item.id}
                                  className="rounded-2xl bg-brand-50 p-3 text-sm"
                                >
                                  <b>{item.fieldLabel}</b>
                                  <p className="mt-1 text-xs text-slate-700">
                                    {labels[item.valueKind]} · حالة الدليل:{" "}
                                    {caseworkStatusLabel[item.evidenceState] ?? "حالة تحتاج مراجعة"}
                                    {item.sourceKind
                                      ? ` · المصدر: ${FACT_SOURCE_KIND_LABELS_AR[item.sourceKind as FactSourceKind] ?? "مصدر مسجل"}`
                                      : ""}
                                  </p>
                                  {supersededFactIds.has(item.id) && (
                                    <p
                                      data-testid="fact-superseded"
                                      className="mt-1 text-xs font-bold text-amber-900"
                                    >
                                      استُبدلت بحقيقة أحدث ويبقى هذا السجل للتدقيق.
                                    </p>
                                  )}
                                  {item.supersedesFactId ? (
                                    <p className="mt-1 text-xs font-bold text-brand-800">
                                      حلّت محل حقيقة سابقة.
                                    </p>
                                  ) : null}
                                  <p
                                    data-testid="fact-value"
                                    className="mt-1 break-words text-slate-800"
                                  >
                                    {factValueAr((item.value as { value?: unknown }).value)}
                                  </p>
                                  {item.isPolicyValue === 1 && (
                                    <p className="mt-1 text-xs font-bold text-brand-800">
                                      قيمة معتمدة للسياسة: {item.policyRationale}
                                    </p>
                                  )}
                                </article>
                              ))
                            ) : (
                              <p className="text-sm text-slate-500">لا توجد حقائق مسجلة.</p>
                            )}
                          </div>
                        </div>
                        <div>
                          <h3 className="text-sm font-black text-sky-800">الأدلة</h3>
                          <div className="mt-2 space-y-2">
                            {workspace.data?.evidence.length ? (
                              workspace.data.evidence.map(item => (
                                <article
                                  key={item.id}
                                  className="rounded-2xl bg-sky-50 p-3 text-sm"
                                >
                                  <b className="break-words">
                                    <bdi>{item.title}</bdi>
                                  </b>
                                  <p className="mt-1 break-words text-xs text-slate-700">
                                    <bdi>{item.evidenceType}</bdi> ·{" "}
                                    {
                                      labels[
                                        item.state === "verified" ? "verifiedEvidence" : item.state
                                      ]
                                    }
                                  </p>
                                  {mayVerify && item.state === "requested" && (
                                    <Button
                                      size="sm"
                                      className={`mt-2 ${touch}`}
                                      variant="outline"
                                      disabled={reviewEvidence.isPending}
                                      onClick={() =>
                                        act(async () => {
                                          await reviewEvidence.mutateAsync({
                                            evidenceId: item.id,
                                            state: "received",
                                            reviewerNote: "سُجل استلام الدليل وينتظر التحقق.",
                                            idempotencyKey: newIdempotencyKey(),
                                          });
                                          await refresh();
                                        })
                                      }
                                    >
                                      تسجيل الاستلام
                                    </Button>
                                  )}
                                  {mayVerify && item.state === "received" && (
                                    <Button
                                      size="sm"
                                      className={`mt-2 ${touch}`}
                                      variant="outline"
                                      disabled={reviewEvidence.isPending}
                                      onClick={() =>
                                        act(async () => {
                                          await reviewEvidence.mutateAsync({
                                            evidenceId: item.id,
                                            state: "verified",
                                            reviewerNote:
                                              "تمت مراجعة الدليل وتوثيقه في دراسة الحالة.",
                                            idempotencyKey: newIdempotencyKey(),
                                          });
                                          await refresh();
                                        })
                                      }
                                    >
                                      توثيق الدليل
                                    </Button>
                                  )}
                                </article>
                              ))
                            ) : (
                              <p className="text-sm text-slate-500">لا توجد أدلة مضافة.</p>
                            )}
                          </div>
                        </div>
                        <div>
                          <h3 className="text-sm font-black text-violet-800">المهام</h3>
                          <div className="mt-2 space-y-2">
                            {workspace.data?.tasks.length ? (
                              workspace.data.tasks.map(item => (
                                <article
                                  key={item.id}
                                  className="rounded-2xl bg-violet-50 p-3 text-sm"
                                >
                                  <b className="break-words">
                                    <bdi>{item.title}</bdi>
                                  </b>
                                  {/* نوع المهمة بكلمات العمل على كل بطاقة */}
                                  <p
                                    data-testid={`task-type-${item.id}`}
                                    className="mt-1 text-xs font-bold text-violet-950"
                                  >
                                    نوع المهمة: {taskTypeLabel(item.taskType)}
                                  </p>
                                  <p className="mt-1 text-xs text-slate-700">
                                    {labels[item.status]} ·{" "}
                                    {item.priority === "high" ? "أولوية عالية" : "أولوية عادية"}
                                  </p>
                                  {item.taskType === "reverification" &&
                                    item.status === "completed" &&
                                    item.outcome && (
                                      <p className="mt-1 text-xs font-bold text-violet-950">
                                        نتيجة إعادة التحقق:{" "}
                                        {TASK_OUTCOME_LABELS_AR[item.outcome as TaskOutcome] ??
                                          "نتيجة مسجلة"}
                                      </p>
                                    )}
                                  <TaskActions
                                    task={item}
                                    canAct={mayRecommend}
                                    busy={updateTask.isPending}
                                    onUpdate={update =>
                                      act(async () => {
                                        await updateTask.mutateAsync({
                                          ...update,
                                          idempotencyKey: newIdempotencyKey(),
                                        });
                                        await refresh();
                                      })
                                    }
                                  />
                                </article>
                              ))
                            ) : (
                              <p className="text-sm text-slate-500">لا توجد مهام دراسة.</p>
                            )}
                          </div>
                        </div>
                      </div>
                    </details>
                  </>
                )}
              </section>
            </div>
          </>
        )}
        {(mayVerify || mayRecommend) &&
          selectedId !== null &&
          sheet === null &&
          (factDirty || primarySheet) && (
            <>
              <div className="group-has-[details[open]_[data-testid=declaration-proposals]_[data-testid=action-bar]]/page:hidden">
                {factDirty ? (
                  <ActionBar
                    label={recordFact.isPending ? "يجري الحفظ…" : "حفظ الحقيقة"}
                    onAction={() => void saveFact()}
                    disabled={!fact.fieldKey || Boolean(factIssue)}
                    busy={recordFact.isPending}
                    hint={factIssue ?? undefined}
                  />
                ) : (
                  primarySheet && (
                    <ActionBar
                      label={primarySheet.label}
                      onAction={() => setSheet(primarySheet.key)}
                    />
                  )
                )}
              </div>
              <ActionBarSpacer />
            </>
          )}
        {mayRecommend && selectedId !== null && (
          <ReferralSheet
            key={`referral-${selectedId}`}
            open={sheet === "referral"}
            onOpenChange={open => setSheet(open ? "referral" : null)}
            applicationId={selectedId}
            onDone={sheetDone}
          />
        )}
        {mayVerify && selectedId !== null && (
          <>
            <CompletionSheet
              key={`completion-${selectedId}`}
              open={sheet === "completion"}
              onOpenChange={open => setSheet(open ? "completion" : null)}
              mode="request"
              applicationId={selectedId}
              policyVersionId={policyVersionId}
              onDone={sheetDone}
            />
            <CompletionSheet
              key={`resume-${selectedId}`}
              open={sheet === "resume"}
              onOpenChange={open => setSheet(open ? "resume" : null)}
              mode="resume"
              applicationId={selectedId}
              policyVersionId={policyVersionId}
              onDone={sheetDone}
            />
            <VerificationAttemptSheet
              key={`attempt-${selectedId}`}
              open={sheet === "attempt"}
              onOpenChange={open => setSheet(open ? "attempt" : null)}
              applicationId={selectedId}
              facts={facts}
              catalog={catalog}
              onDone={sheetDone}
            />
            {openDeadline && extensionAllowed !== false && (
              <ExtendCompletionSheet
                key={`extend-${selectedId}-${openDeadline.id}`}
                open={sheet === "extend"}
                onOpenChange={open => setSheet(open ? "extend" : null)}
                deadlineId={openDeadline.id}
                currentDueAt={openDeadline.dueAt}
                onDone={extendDone}
              />
            )}
          </>
        )}
      </main>
    </DashboardLayout>
  );
}
