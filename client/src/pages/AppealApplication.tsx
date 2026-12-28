import React, { useRef, useState } from "react";
import { CheckCircle2, ChevronDown, Loader2, Scale, Trash2, UserRound } from "lucide-react";
import { Link, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import {
  ACTION_BAR_SCROLL_MARGIN,
  ActionBar,
  ActionBarSpacer,
  ActionSheet,
  DeadlineBadge,
  StopReasonList,
  revealInvalid,
} from "@/components/workflow";
import {
  APPLICANT_DECISION_RESULT_LABEL,
  RiyadhDateTime,
  toApplicantDetail,
  type StagedFileInput,
} from "@/lib/applicantWorkflow";
import { prepareUpload } from "@/lib/uploads";
import { DocumentPickerButtons } from "@/components/DocumentPickerButtons";
import { hasPermission } from "@shared/permissions";
import {
  APPEAL_STATUS_LABELS_AR,
  APPEAL_TYPE_APPLICANT_LABELS_AR,
  DOCUMENT_TYPE_LABELS_AR,
  withoutQuotedLatin,
} from "@shared/presentationLabels";
import {
  APPEAL_STATEMENT_MAX,
  APPEAL_STATEMENT_MIN,
  APPEAL_TYPES,
  MAX_APPEAL_DOCUMENTS,
  isOpenAppealStatus,
  type AppealType,
} from "@shared/workflow/appeals";
import { STOP_REASONS, type StopReasonCode } from "@shared/workflow/stopReasons";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { ErrorState, LoadingState } from "@/components/states";

/**
 * اعتراض المتقدم ومدخل الطلب بالنيابة (/application/:id/appeal).
 * ثلاث بطاقات بلغة مبسطة (APPEAL_TYPE_APPLICANT_LABELS_AR) في radiogroup، ثم النص (20..4000 بعداد) والمرفقات بزرّي «صوّر الآن» و«اختر ملفًا»
 * كشاشة الاستكمال (≤ 5، 7MB لكل ملف)، وموعد انتهاء المهلة من workflow.deadlines (appeal_window)، وإجراء واحد في ActionBar («قدّم الاعتراض»)
 * بدرج تأكيد يستدعي appeals.file بمفتاح منع تكرار لكل محاولة. للمدخل بالنيابة تنبيه ثابت أن المستفيد يُشعَر (filedOnBehalf).
 * لا يرى المتقدم هوية المراجع ولا الفصل الداخلي (appeals.mine بقائمة سماح، ويُقرأ منه النوع والحالة وحدهما هنا).
 * الحارس هنا للعرض فقط (appeal.file)، والخادم هو السلطة: الطرف وحده، والمهلة السارية، ولا اعتراض مفتوح (T27).
 */

// ── المرفقات (مشتركة مع إعادة التقديم ResubmitApplication.tsx) ──

/** أنواع المستند المعروضة للمتقدم بأسمائها العربية (أسماء أنواع المستند، لا قائمة حالات). */
export const DOCUMENT_TYPE_LABELS: Readonly<Record<string, string>> = DOCUMENT_TYPE_LABELS_AR;
export const documentTypeLabel = (type: string) => DOCUMENT_TYPE_LABELS[type] ?? "مرفق إضافي";
export type AttachmentItem = {
  id: string;
  documentType: string;
  filename: string;
  status: "preparing" | "ready";
  file?: StagedFileInput;
};
export type SubmittedAttachment = {
  documentType: string;
  filename: string;
  mimeType: StagedFileInput["mimeType"];
  base64: string;
};

/** حالة المرفقات: يجهّز كل ملف عند اختياره (ضغط الصورة وفحص الصيغة والحجم، prepareUpload من شاشة الاستكمال)، ويرفض ما زاد على الحد. */
export function useAttachments(max: number, limitMessage: string) {
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const [rejection, setRejection] = useState("");
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const add = (files: FileList | File[] | null, documentType: string) => {
    const chosen = Array.from(files ?? []);
    if (!chosen.length) return;
    setRejection("");
    const room = Math.max(0, max - itemsRef.current.length);
    const accepted = chosen.slice(0, room);
    if (accepted.length < chosen.length) setRejection(limitMessage);
    const created = accepted.map(file => ({
      id: newIdempotencyKey(),
      documentType,
      filename: file.name || "مرفق",
      status: "preparing" as const,
    }));
    itemsRef.current = [...itemsRef.current, ...created];
    setItems(itemsRef.current);
    created.forEach((item, index) => {
      void prepareUpload(accepted[index]).then(result => {
        if (!result.ok) {
          setItems(previous => previous.filter(entry => entry.id !== item.id));
          setRejection(result.message);
          return;
        }
        setItems(previous =>
          previous.map(entry =>
            entry.id === item.id
              ? { ...entry, status: "ready", file: result.file, filename: result.file.filename }
              : entry
          )
        );
      });
    });
  };
  const remove = (id: string) => {
    setRejection("");
    setItems(previous => previous.filter(item => item.id !== id));
  };
  const ready = items.filter(
    (item): item is AttachmentItem & { file: StagedFileInput } =>
      item.status === "ready" && Boolean(item.file)
  );
  const payload: SubmittedAttachment[] = ready.map(item => ({
    documentType: item.documentType,
    filename: item.file.filename,
    mimeType: item.file.mimeType,
    base64: item.file.base64,
  }));
  return {
    items,
    add,
    remove,
    rejection,
    busy: items.some(item => item.status === "preparing"),
    payload,
  };
}

/** منتقي المرفقات كشاشة الاستكمال: نوع المستند ثم «صوّر الآن» (capture يفتح الكاميرا مباشرة) أو «اختر ملفًا» (صورة أو PDF). */
export function AttachmentPicker({
  idPrefix,
  attachments,
  max,
  typeOptions,
  defaultType,
  errorId,
  error,
  pickerRef,
}: {
  idPrefix: string;
  attachments: ReturnType<typeof useAttachments>;
  max: number;
  typeOptions: ReadonlyArray<{ value: string; label: string }>;
  defaultType: string;
  errorId?: string;
  error?: string;
  pickerRef?: React.Ref<HTMLButtonElement>;
}) {
  const [documentType, setDocumentType] = useState(defaultType);
  const full = attachments.items.length >= max;
  return (
    <div>
      <label
        htmlFor={`${idPrefix}-document-type`}
        className="block text-sm font-bold text-slate-800"
      >
        نوع المستند
      </label>
      <select
        id={`${idPrefix}-document-type`}
        value={documentType}
        onChange={event => setDocumentType(event.target.value)}
        className="mt-2 h-12 min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-bold"
      >
        {typeOptions.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <DocumentPickerButtons
        className="mt-3 grid grid-cols-2 gap-2"
        onFiles={files => attachments.add(files, documentType)}
        cameraTestId={`${idPrefix}-camera-input`}
        fileTestId={`${idPrefix}-file-input`}
        multiple
        disabled={full}
        cameraButtonRef={pickerRef}
        describedBy={error ? errorId : undefined}
      />
      <p className="mt-2 text-xs leading-5 text-slate-500">
        صورة JPG أو PNG أو ملف PDF، وحجم الملف حتى{" "}
        <span dir="ltr" className="tabular-nums">
          7
        </span>{" "}
        ميغابايت. المرفقات{" "}
        <span dir="ltr" className="tabular-nums">
          {attachments.items.length}
        </span>{" "}
        من{" "}
        <span dir="ltr" className="tabular-nums">
          {max}
        </span>
        .
      </p>
      {full && (
        <p className="mt-1 text-xs font-bold text-slate-600">
          بلغت الحد الأعلى للمرفقات. أزل مرفقًا لتضيف غيره.
        </p>
      )}
      {attachments.rejection && (
        <p
          role="alert"
          className="mt-2 rounded-xl bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-800"
        >
          {attachments.rejection}
        </p>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className="mt-2 rounded-xl bg-rose-50 p-2 text-sm font-bold leading-6 text-rose-800"
        >
          {error}
        </p>
      )}
      {attachments.items.length > 0 && (
        <ul className="mt-3 space-y-2">
          {attachments.items.map(item => (
            <li
              key={item.id}
              data-testid="attachment-item"
              className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2 ps-3"
            >
              <span className="min-w-0 text-sm">
                <span className="block truncate font-bold">
                  {documentTypeLabel(item.documentType)} — {item.filename}
                </span>
                <span
                  className={`text-xs font-bold ${item.status === "ready" ? "text-brand-800" : "text-slate-500"}`}
                >
                  {item.status === "ready" ? "جاهز للإرسال" : "يجهّز الملف…"}
                </span>
              </span>
              <button
                type="button"
                onClick={() => attachments.remove(item.id)}
                aria-label={`أزل ${item.filename}`}
                className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** عداد النص: المكتوب (بعد حذف الفراغ الطرفي كما يفعل الخادم) من الحد الأعلى، والحد الأدنى. الأرقام في dir="ltr". */
export function TextCounter({
  id,
  length,
  min,
  max,
  testId,
}: {
  id: string;
  length: number;
  min: number;
  max: number;
  testId?: string;
}) {
  return (
    <p
      id={id}
      data-testid={testId}
      className={`mt-1 text-xs ${length > 0 && length < min ? "font-bold text-amber-800" : "text-slate-500"}`}
    >
      المكتوب{" "}
      <span dir="ltr" className="tabular-nums">
        {length}
      </span>{" "}
      من{" "}
      <span dir="ltr" className="tabular-nums">
        {max}
      </span>{" "}
      حرف، والحد الأدنى{" "}
      <span dir="ltr" className="tabular-nums">
        {min}
      </span>
      .
    </p>
  );
}

/** مفتاح منع التكرار لكل محاولة: ثابت لإعادة المحاولة بالمدخل نفسه، وجديد إن تغيّر المدخل، ويُمحى بعد النجاح. */
export function useAttemptKey() {
  const current = useRef<{ signature: string; key: string } | null>(null);
  return {
    keyFor: (signature: string) => {
      if (current.current?.signature !== signature)
        current.current = { signature, key: newIdempotencyKey() };
      return current.current.key;
    },
    clear: () => {
      current.current = null;
    },
  };
}

export type Failure = { message: string; stops: StopReasonCode[] };
export const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
/** الرفض للمتقدم: رسائل رموز التوقف الآمنة، وإلا رسالة الخادم العربية (والإنجليزية الخام لا تُعرض). اسم الملف اللاتيني بين «» يُسقط أولًا. */
export function ApplicantFailure({
  failure,
  inSheet = false,
}: {
  failure: Failure | null;
  inSheet?: boolean;
}) {
  if (!failure) return null;
  const message = withoutQuotedLatin(failure.message);
  const safe = message && !/[A-Za-z]/.test(message) ? message : "تعذر الإرسال. أعد المحاولة.";
  if (failure.stops.length)
    return inSheet ? null : (
      <div className="mt-3">
        <StopReasonList stops={failure.stops} audience="applicant" />
      </div>
    );
  return (
    <p
      role="alert"
      className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
    >
      {safe}
    </p>
  );
}

// ── الصفحة ──

/** شرح كل نوع بلغة مبسطة («بطاقات بلغة مبسطة»): متى يختاره المتقدم وماذا يكتب. */
const APPEAL_TYPE_EXPLANATIONS_AR: Readonly<Record<AppealType, string>> = {
  data_correction:
    "معلومة في طلبك سُجّلت خطأً، مثل الدخل أو عدد أفراد الأسرة أو السكن. اذكر الصحيح وأرفق ما يثبته.",
  rule_application:
    "بياناتك صحيحة، لكنك ترى أن شرطًا من شروط الدعم طُبّق عليها خطأً. اذكر الشرط ولماذا ترى ذلك.",
  exception_request:
    "لا تنطبق عليك الشروط كلها، وتطلب النظر في حالتك استثناءً لظرف خاص. اشرح الظرف وأرفق ما يوضحه.",
};
const APPEAL_DOCUMENT_TYPES = [
  "other",
  "bank_statement",
  "salary_certificate",
  "identity",
  "family_record",
  "rent_contract",
].map(value => ({
  value,
  label: value === "other" ? "مستند داعم للاعتراض" : documentTypeLabel(value),
}));
const PROXY_NOTICE =
  "تقدّم هذا الاعتراض بالنيابة عن المستفيد، وسيصل المستفيدَ إشعار بأن اعتراضًا قُدّم باسمه.";
const LIMIT_MESSAGE = `الحد الأعلى لمرفقات الاعتراض ${MAX_APPEAL_DOCUMENTS} مرفقات. أزل مرفقًا قبل إضافة آخر.`;
type MineRow = {
  appealId: number;
  applicationId: number;
  type: AppealType;
  status: keyof typeof APPEAL_STATUS_LABELS_AR;
  filedAt: string | Date;
};
const card = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";

function Shell({
  applicationId,
  children,
  bottomPad = false,
}: {
  applicationId: number | null;
  children: React.ReactNode;
  bottomPad?: boolean;
}) {
  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface pb-8">
      <ApplicantHeader
        backHref={applicationId ? `/application/${applicationId}` : "/my-applications"}
        backLabel={applicationId ? "العودة إلى الطلب" : "العودة إلى طلباتي"}
      />
      <main className="container max-w-2xl space-y-3 pt-3">
        {children}
        {bottomPad && <ActionBarSpacer />}
      </main>
    </div>
  );
}

export default function AppealApplication() {
  const [, params] = useRoute("/application/:id/appeal");
  const { user, loading, isAuthenticated } = useAuth();
  const applicationId = Number(params?.id);
  const validId = Number.isInteger(applicationId) && applicationId > 0;
  const allowed = hasPermission(user, "appeal.file");
  const enabled = validId && allowed;
  const details = trpc.applications.details.useQuery({ applicationId }, { enabled });
  const deadlines = trpc.workflow.deadlines.useQuery({ applicationId }, { enabled, retry: false });
  const mine = trpc.appeals.mine.useQuery(undefined, { enabled });
  const fileAppeal = trpc.appeals.file.useMutation();
  const attachments = useAttachments(MAX_APPEAL_DOCUMENTS, LIMIT_MESSAGE);
  const attempt = useAttemptKey();
  const [type, setType] = useState<AppealType | null>(null);
  const [statement, setStatement] = useState("");
  const [errors, setErrors] = useState<{ type?: string; statement?: string }>({});
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [filed, setFiled] = useState<{ appealId: number } | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const firstRadio = useRef<HTMLInputElement>(null);
  const statementRef = useRef<HTMLTextAreaElement>(null);

  const title = <h1 className="text-2xl font-black text-slate-900">الاعتراض على القرار</h1>;
  if (!validId)
    return (
      <Shell applicationId={null}>
        {title}
        <p role="alert" className="text-sm text-slate-700">
          تعذر العثور على الطلب.
        </p>
      </Shell>
    );
  if (loading)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <LoadingState label="جارٍ التحقق من الحساب" />
      </Shell>
    );
  if (!isAuthenticated)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <button
          type="button"
          onClick={() => startLogin()}
          className="min-h-11 rounded-xl bg-brand-900 px-5 text-sm font-black text-white"
        >
          سجّل الدخول لتقديم الاعتراض
        </button>
      </Shell>
    );
  if (!allowed)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <p
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm leading-6 text-rose-950"
        >
          تقديم الاعتراض لصاحب الطلب أو لمن أدخله بالنيابة عنه.
        </p>
      </Shell>
    );
  if (details.isLoading)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <LoadingState label="جارٍ تحميل الطلب" />
      </Shell>
    );
  if (details.error) {
    const forbidden = details.error.data?.code === "FORBIDDEN";
    return (
      <Shell applicationId={applicationId}>
        {title}
        <ErrorState
          message={
            forbidden
              ? `لا يمكنك عرض هذا الطلب. ${details.error.message}`
              : "تعذر تحميل الطلب. تحقق من اتصالك ثم أعد المحاولة."
          }
          onRetry={forbidden ? undefined : () => void details.refetch()}
        />
      </Shell>
    );
  }
  const detail = toApplicantDetail(details.data);
  if (!detail)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <p role="alert" className="text-sm text-slate-700">
          تعذر العثور على الطلب.
        </p>
      </Shell>
    );

  const { application } = detail;
  const header = (
    <div>
      {title}
      <p className="mt-1 break-words text-sm text-slate-500">
        {application.supportTypeName ?? "طلب دعم"} ·{" "}
        <span dir="ltr" className="whitespace-nowrap">
          {application.referenceCode}
        </span>
      </p>
    </div>
  );
  const viewerIsProxy = Boolean(
    user && application.submittedByUserId === user.id && application.applicantUserId !== user.id
  );
  const mineRows = (Array.isArray(mine.data) ? (mine.data as unknown as MineRow[]) : []).filter(
    row => row.applicationId === applicationId
  );
  const back = (
    <Link
      href={`/application/${applicationId}`}
      className="flex min-h-11 w-full items-center justify-center rounded-xl border border-brand-800 px-4 text-sm font-black text-brand-900"
    >
      العودة إلى الطلب
    </Link>
  );

  if (filed) {
    const row = mineRows.find(item => item.appealId === filed.appealId);
    return (
      <Shell applicationId={applicationId}>
        {header}
        <section
          role="status"
          aria-label="استلمنا اعتراضك"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-5 text-brand-950"
        >
          <CheckCircle2 className="h-7 w-7 text-brand-700" aria-hidden />
          <h2 className="mt-2 text-xl font-black">استلمنا اعتراضك</h2>
          <p className="mt-2 text-sm font-bold">
            حالة الاعتراض: {APPEAL_STATUS_LABELS_AR[row?.status ?? "received"]}
          </p>
          <p className="mt-2 text-sm leading-6">
            يراجعه صاحب اعتماد غير من سجّل القرار، ويصلك إشعار بالنتيجة وسببها.
            {viewerIsProxy ? " وأُشعر المستفيد بأن اعتراضًا قُدّم باسمه." : ""}
          </p>
          <div className="mt-4">{back}</div>
        </section>
      </Shell>
    );
  }

  const openAppeal = mineRows.find(row => isOpenAppealStatus(row.status));
  if (openAppeal || detail.status.code === "appeal_in_review") {
    return (
      <Shell applicationId={applicationId}>
        {header}
        <section
          role="status"
          aria-label={STOP_REASONS.appeal_open.applicantMessageAr}
          className="rounded-2xl border border-sky-200 bg-sky-50 p-5 text-sky-950"
        >
          <Scale className="h-6 w-6 text-sky-700" aria-hidden />
          <h2 className="mt-2 text-lg font-black">{STOP_REASONS.appeal_open.applicantMessageAr}</h2>
          {openAppeal && (
            <dl className="mt-3 grid gap-2 text-sm">
              <div>
                <dt className="text-xs text-sky-800">سبب الاعتراض</dt>
                <dd className="font-bold">{APPEAL_TYPE_APPLICANT_LABELS_AR[openAppeal.type]}</dd>
              </div>
              <div>
                <dt className="text-xs text-sky-800">الحالة</dt>
                <dd className="font-bold">{APPEAL_STATUS_LABELS_AR[openAppeal.status]}</dd>
              </div>
              <div>
                <dt className="text-xs text-sky-800">تاريخ التقديم</dt>
                <dd className="font-bold">
                  <RiyadhDateTime value={openAppeal.filedAt} />
                </dd>
              </div>
            </dl>
          )}
          <p className="mt-3 text-sm leading-6">
            لا يُقدَّم اعتراض ثانٍ على الطلب نفسه حتى يُفصل في هذا. يصلك إشعار بالنتيجة.
          </p>
          <div className="mt-4">{back}</div>
        </section>
      </Shell>
    );
  }

  const decision = detail.decisions.find(item => item.result !== "more_information");
  if (!decision)
    return (
      <Shell applicationId={applicationId}>
        {header}
        <section
          role="alert"
          className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-800"
        >
          <p className="font-black">لا يُقدَّم اعتراض إلا على قرار نهائي صادر في الطلب.</p>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            تابع حالة طلبك، وإن صدر قرار فيه ستجد هنا خطوات الاعتراض عليه.
          </p>
          <div className="mt-4">{back}</div>
        </section>
      </Shell>
    );
  if (deadlines.isLoading)
    return (
      <Shell applicationId={applicationId}>
        {header}
        <LoadingState label="جارٍ قراءة موعد الاعتراض" />
      </Shell>
    );
  if (deadlines.error)
    return (
      <Shell applicationId={applicationId}>
        {header}
        <ErrorState
          message="تعذر قراءة موعد الاعتراض. تحقق من اتصالك ثم أعد المحاولة."
          onRetry={() => void deadlines.refetch()}
        />
      </Shell>
    );
  const deadlineRows =
    (deadlines.data as { deadlines?: Array<{ kind?: string; dueAt?: string | Date }> } | undefined)
      ?.deadlines ?? [];
  const appealWindow = deadlineRows.find(
    item =>
      item.kind === "appeal_window" && item.dueAt && new Date(item.dueAt).getTime() > Date.now()
  );
  if (!appealWindow?.dueAt)
    return (
      <Shell applicationId={applicationId}>
        {header}
        <section
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-950"
        >
          <p className="font-black">{STOP_REASONS.appeal_window_closed.applicantMessageAr}</p>
          <p className="mt-2 text-sm leading-6">
            مهلة الاعتراض محددة من تاريخ إشعارك بالقرار. إن تغيّر وضعك يمكنك إعادة التقديم بدليل جديد
            من صفحة الطلب.
          </p>
          <div className="mt-4">{back}</div>
        </section>
      </Shell>
    );

  const trimmed = statement.trim();
  const validate = () => {
    const next: typeof errors = {};
    if (!type) next.type = "اختر سبب الاعتراض.";
    if (trimmed.length < APPEAL_STATEMENT_MIN)
      next.statement = `اكتب سبب اعتراضك في ${APPEAL_STATEMENT_MIN} حرفًا على الأقل.`;
    setErrors(next);
    // الحاوية إلى وسط الشاشة فوق الشريط الثابت، ثم التركيز.
    if (next.type) revealInvalid(firstRadio.current);
    else if (next.statement) revealInvalid(statementRef.current);
    return !next.type && !next.statement;
  };
  const openConfirm = () => {
    if (attachments.busy) return;
    setFailure(null);
    if (validate()) setConfirming(true);
  };
  const send = async () => {
    if (!type || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setFailure(null);
    const documents = attachments.payload;
    const idempotencyKey = attempt.keyFor(
      JSON.stringify({
        type,
        statement: trimmed,
        documents: attachments.items.map(item => [item.id, item.documentType]),
      })
    );
    try {
      const result = await fileAppeal.mutateAsync({
        applicationId,
        type,
        statement: trimmed,
        ...(documents.length ? { documents } : {}),
        idempotencyKey,
      });
      attempt.clear();
      setConfirming(false);
      setFiled({ appealId: Number((result as { appealId?: number } | undefined)?.appealId) });
      void mine.refetch();
      void details.refetch();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تقديم الاعتراض. أعد المحاولة."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const typeError = errors.type && type === null ? errors.type : undefined;
  const statementError =
    errors.statement && trimmed.length < APPEAL_STATEMENT_MIN ? errors.statement : undefined;
  const remaining = (type ? 0 : 1) + (trimmed.length < APPEAL_STATEMENT_MIN ? 1 : 0);
  const statementDescribedBy = [
    "appeal-statement-hint",
    "appeal-statement-counter",
    statementError ? "appeal-statement-error" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <Shell applicationId={applicationId} bottomPad>
        {header}
        {viewerIsProxy && (
          <p
            data-testid="proxy-appeal-notice"
            className="flex items-start gap-2 rounded-2xl border border-sky-200 bg-sky-50 p-3 text-sm font-bold leading-6 text-sky-950"
          >
            <UserRound className="mt-1 h-4 w-4 shrink-0" aria-hidden />
            {PROXY_NOTICE}
          </p>
        )}
        <details
          data-testid="appeal-decision-summary"
          className="group rounded-2xl border border-amber-200 bg-amber-50 text-amber-950"
        >
          <summary className="flex min-h-11 cursor-pointer list-none [&::-webkit-details-marker]:hidden flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm font-black">
            <span>القرار: {APPLICANT_DECISION_RESULT_LABEL[decision.result]}</span>
            <DeadlineBadge dueAt={appealWindow.dueAt} />
            <span className="flex items-center gap-1 text-xs font-bold text-amber-900">
              التفاصيل
              <ChevronDown
                className="h-4 w-4 transition-transform group-open:rotate-180"
                aria-hidden
              />
            </span>
          </summary>
          <div className="space-y-1 border-t border-amber-200 px-4 py-3">
            <p id="appeal-deadline-heading" className="text-sm font-bold leading-6">
              قدّم اعتراضك قبل <RiyadhDateTime value={appealWindow.dueAt} /> بتوقيت الرياض.
            </p>
            {decision.reasonAr ? (
              <p
                data-testid="appeal-decision-reason"
                className="break-words text-sm leading-6 text-slate-800"
              >
                <span className="font-bold">السبب: </span>
                {decision.reasonAr}
              </p>
            ) : (
              <p className="text-sm leading-6 text-slate-700">
                لم يصلنا سبب مكتوب لهذا القرار. اذكر في اعتراضك ما تراه غير صحيح.
              </p>
            )}
            <p className="text-xs text-slate-600">
              تاريخ القرار: <RiyadhDateTime value={decision.decidedAt} />
            </p>
          </div>
        </details>

        <section data-reveal className={`${card} ${ACTION_BAR_SCROLL_MARGIN}`}>
          <h2 id="appeal-type-heading" className="font-black">
            ما سبب اعتراضك؟
          </h2>
          {/* رسالة النوع تحت العنوان وفوق البطاقات الثلاث، فتظهر مع أول البطاقات لا بعد آخرها. */}
          {typeError && (
            <p id="appeal-type-error" role="alert" className="mt-2 text-sm font-bold text-rose-700">
              {typeError}
            </p>
          )}
          <div
            role="radiogroup"
            aria-labelledby="appeal-type-heading"
            aria-required="true"
            aria-invalid={typeError ? true : undefined}
            aria-describedby={typeError ? "appeal-type-error" : undefined}
            className="mt-2 grid gap-2"
          >
            {APPEAL_TYPES.map((value, index) => (
              <label
                key={value}
                className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border-2 p-3 ${type === value ? "border-brand-600 bg-brand-50 text-brand-950" : "border-slate-200 bg-white text-slate-800"}`}
              >
                <input
                  ref={index === 0 ? firstRadio : undefined}
                  type="radio"
                  name="appeal-type"
                  value={value}
                  checked={type === value}
                  onChange={() => setType(value)}
                  aria-labelledby={`appeal-type-${value}-label`}
                  aria-describedby={`appeal-type-${value}-hint`}
                  className="mt-1 h-5 w-5 shrink-0 accent-brand-700"
                />
                <span className="min-w-0">
                  <span id={`appeal-type-${value}-label`} className="block text-base font-black">
                    {APPEAL_TYPE_APPLICANT_LABELS_AR[value]}
                  </span>
                  <span
                    id={`appeal-type-${value}-hint`}
                    className="mt-0.5 block text-xs leading-5 text-slate-600"
                  >
                    {APPEAL_TYPE_EXPLANATIONS_AR[value]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </section>

        <section data-reveal className={`${card} ${ACTION_BAR_SCROLL_MARGIN}`}>
          <label htmlFor="appeal-statement" className="block font-black">
            اشرح اعتراضك
          </label>
          <p id="appeal-statement-hint" className="mt-1 text-xs leading-5 text-slate-600">
            اكتب ما تراه غير صحيح وما تطلبه، بلغتك ومن دون أرقام سرية.
          </p>
          <textarea
            id="appeal-statement"
            ref={statementRef}
            value={statement}
            onChange={event => setStatement(event.target.value)}
            maxLength={APPEAL_STATEMENT_MAX}
            rows={5}
            aria-required="true"
            aria-invalid={statementError ? true : undefined}
            aria-describedby={statementDescribedBy}
            className={`mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-base leading-7 outline-none focus:border-brand-500 ${ACTION_BAR_SCROLL_MARGIN}`}
          />
          <TextCounter
            id="appeal-statement-counter"
            testId="statement-counter"
            length={trimmed.length}
            min={APPEAL_STATEMENT_MIN}
            max={APPEAL_STATEMENT_MAX}
          />
          {statementError && (
            <p
              id="appeal-statement-error"
              role="alert"
              className="mt-1 text-sm font-bold text-rose-700"
            >
              {statementError}
            </p>
          )}
        </section>

        <section aria-labelledby="appeal-attachments-heading" className={card}>
          <h2 id="appeal-attachments-heading" className="font-black">
            مرفقات تدعم اعتراضك (اختيارية)
          </h2>
          <p className="mb-3 mt-1 text-xs leading-5 text-slate-600">
            أرفق ما يثبت كلامك، مثل كشف حساب حديث. يراها مراجع الاعتراض، ولا تدخل ملف طلبك إلا إن
            قُبل الاعتراض.
          </p>
          <AttachmentPicker
            idPrefix="appeal"
            attachments={attachments}
            max={MAX_APPEAL_DOCUMENTS}
            typeOptions={APPEAL_DOCUMENT_TYPES}
            defaultType="other"
          />
        </section>
        {!confirming && <ApplicantFailure failure={failure} />}
      </Shell>
      <ActionBar
        label="قدّم الاعتراض"
        onAction={openConfirm}
        disabled={attachments.busy}
        busy={sending}
        hint={
          attachments.busy
            ? "انتظر حتى تجهز المرفقات."
            : remaining > 0
              ? `بقي ${remaining} قبل الإرسال.`
              : "راجع اختيارك ونصك، ثم أكّد الإرسال."
        }
        missing={[typeError ? "سبب الاعتراض" : "", statementError ? "نص الاعتراض" : ""].filter(
          Boolean
        )}
      />
      <ActionSheet
        open={confirming}
        onOpenChange={open => {
          if (!open) setConfirming(false);
        }}
        title="تأكيد تقديم الاعتراض"
        description="بعد الإرسال لا يُعدَّل الاعتراض، ويصلك إشعار بنتيجته."
        stops={failure?.stops ?? []}
        audience="applicant"
      >
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-xs text-slate-500">سبب الاعتراض</dt>
            <dd className="font-black">{type ? APPEAL_TYPE_APPLICANT_LABELS_AR[type] : ""}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">نص الاعتراض</dt>
            <dd className="max-h-40 overflow-y-auto whitespace-pre-line break-words rounded-xl bg-slate-50 p-3 leading-6">
              {trimmed}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المرفقات</dt>
            <dd className="font-bold">
              {attachments.payload.length ? (
                <>
                  <span dir="ltr" className="tabular-nums">
                    {attachments.payload.length}
                  </span>{" "}
                  {attachments.payload.length === 1 ? "مرفق" : "مرفقات"}
                </>
              ) : (
                "بلا مرفقات"
              )}
            </dd>
          </div>
        </dl>
        {viewerIsProxy && (
          <p className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm font-bold leading-6 text-sky-950">
            {PROXY_NOTICE}
          </p>
        )}
        <ApplicantFailure failure={failure} inSheet />
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending}
            className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
          >
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أرسل الاعتراض
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-bold"
          >
            رجوع للتعديل
          </button>
        </div>
      </ActionSheet>
    </>
  );
}
