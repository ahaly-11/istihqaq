import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, Loader2, ShieldAlert, UserRound } from "lucide-react";
import { Link, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import {
  ACTION_BAR_PADDING,
  ACTION_BAR_SCROLL_MARGIN,
  ActionBar,
  ActionSheet,
  StopReasonList,
  revealInvalid,
} from "@/components/workflow";
import {
  APPLICANT_DECISION_RESULT_LABEL,
  RiyadhDateTime,
  toApplicantDetail,
} from "@/lib/applicantWorkflow";
import { hasAnyPermission } from "@shared/permissions";
import { otherTextKey, OTHER_TEXT_MAX } from "@shared/rules/dictionaryV2";
import { RESUBMISSION_STATEMENT_MAX, RESUBMISSION_STATEMENT_MIN } from "@shared/workflow/appeals";
import {
  STOP_REASONS,
  isStopReasonCode,
  stopReasonApplicantMessage,
} from "@shared/workflow/stopReasons";
import {
  answerProblem,
  applicantDataFromForm,
  choicesFor,
  chosenOtherOption,
  factorHelpText,
  formFromApplicantData,
  isAnswered,
  otherTextProblem,
  uiTypeOf,
  visibleFieldsOf,
  type FieldDefinition,
  type FieldOption,
  type RuleFactor,
} from "@/lib/policyChoices";
import { parseArabicNumber } from "@shared/rules/programFields";
import { FieldHelpText, fieldHelpId } from "@/components/PolicyQuestion";
import { AnswerInput, isGroupControl } from "@/components/AnswerInput";
import {
  ApplicantFailure,
  AttachmentPicker,
  TextCounter,
  documentTypeLabel,
  failureOf,
  useAttachments,
  useAttemptKey,
  type Failure,
} from "./AppealApplication";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { LoadingState } from "@/components/states";

/**
 * إعادة التقديم بعد الرفض بدليل جديد (/application/:id/resubmit).
 * applications.resubmissionContext أولًا: غير المؤهل يرى رسالة الخادم العربية ورمز التوقف بلا نموذج. والمؤهل يرى حقول النسخة السارية لنوع
 * الدعم نفسه (criteria.publishedForType) معبأة من الطلب السابق، ونص «ما الجديد» (20..4000 بعداد)، ومستندًا جديدًا واحدًا على الأقل (والمستندات
 * التي تشترطها النسخة)، وإجراءً واحدًا في ActionBar («أعد التقديم») بدرج تأكيد يستدعي applications.resubmit بمفتاح منع تكرار لكل محاولة.
 * الحارس هنا للعرض فقط (application.submit أو application.submitOnBehalf)، والخادم هو السلطة (resubmissionEligibility تحت القفل).
 */

type RequiredDocument = string | { id: string; label?: string };
type ContextView = {
  eligible: boolean;
  stop: string | null;
  messageAr: string | null;
  previous: {
    applicationId: number;
    referenceCode: string;
    supportTypeId: number;
    supportTypeName: string;
    decisionResult: string | null;
    decidedAt: string | Date | null;
  };
};
const MAX_DOCUMENTS = 10;
const PROXY_AUTHORIZATION = "proxy_authorization";
const LIMIT_MESSAGE = `الحد الأعلى للمرفقات في الطلب الواحد ${MAX_DOCUMENTS} مرفقات. أزل مرفقًا قبل إضافة آخر.`;
const PROXY_NOTICE =
  "تعيد التقديم بالنيابة عن المستفيد بالصفة نفسها، وسيصل المستفيدَ إشعار بالطلب الجديد.";
const card = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";
const inputClass =
  "mt-2 h-12 min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base outline-none focus:border-brand-500 aria-[invalid=true]:border-rose-400";
const documentIdOf = (document: RequiredDocument) =>
  typeof document === "string" ? document : document.id;
const requiredDocumentLabel = (document: RequiredDocument) =>
  typeof document === "string"
    ? documentTypeLabel(document)
    : (document.label ?? documentTypeLabel(document.id));
const fieldErrorId = (id: string) => `resubmit-field-${id}-error`;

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
    <div
      dir="rtl"
      className={`min-h-screen overflow-x-clip bg-surface ${bottomPad ? ACTION_BAR_PADDING : "pb-14"}`}
    >
      <ApplicantHeader
        backHref={applicationId ? `/application/${applicationId}` : "/my-applications"}
        backLabel="صفحة الطلب"
      />
      <main className="container max-w-2xl space-y-4 pt-4">{children}</main>
    </div>
  );
}

export default function ResubmitApplication() {
  const [, params] = useRoute("/application/:id/resubmit");
  const { user, loading, isAuthenticated } = useAuth();
  const applicationId = Number(params?.id);
  const validId = Number.isInteger(applicationId) && applicationId > 0;
  const allowed = hasAnyPermission(user, ["application.submit", "application.submitOnBehalf"]);
  const canRead = hasAnyPermission(user, ["application.read.own", "application.read.submitted"]);
  const enabled = validId && allowed && canRead;
  const context = trpc.applications.resubmissionContext.useQuery(
    { applicationId },
    { enabled, retry: false }
  );
  const ctx = context.data as ContextView | undefined;
  const details = trpc.applications.details.useQuery(
    { applicationId },
    { enabled: enabled && Boolean(ctx?.eligible) }
  );
  const policy = trpc.criteria.publishedForType.useQuery(
    { supportTypeId: ctx?.previous.supportTypeId ?? 0 },
    { enabled: enabled && Boolean(ctx?.eligible) }
  );
  const resubmit = trpc.applications.resubmit.useMutation();
  const attachments = useAttachments(MAX_DOCUMENTS, LIMIT_MESSAGE);
  const attempt = useAttemptKey();
  const [form, setForm] = useState<Record<string, string>>({});
  const [statement, setStatement] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [created, setCreated] = useState<{ applicationId: number } | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const hydrated = useRef(false);
  const fieldRefs = useRef<Record<string, HTMLInputElement | HTMLSelectElement | null>>({});
  const statementRef = useRef<HTMLTextAreaElement>(null);
  const documentsRef = useRef<HTMLButtonElement>(null);
  const detail = toApplicantDetail(details.data);

  // تعبئة الحقول مرة واحدة من بيانات الطلب السابق بحقول النسخة السارية، مع حفظ المصفوفات والكائنات (قوائم الاختيار والصفوف)، فيعدّل المتقدم ما تغيّر فقط.
  const hydrateFields = (
    (policy.data?.version as { fieldSchema?: { fields?: FieldDefinition[] } } | undefined)
      ?.fieldSchema?.fields ?? []
  ).filter(field => (field.stage ?? "applicant") === "applicant");
  const hydrateFactors = (
    policy.data?.version as { ruleSchema?: { factors?: RuleFactor[] } } | undefined
  )?.ruleSchema?.factors;
  useEffect(() => {
    if (hydrated.current || !detail || !policy.data) return;
    hydrated.current = true;
    setForm(formFromApplicantData(hydrateFields, hydrateFactors, detail.application.applicantData));
  });

  const title = <h1 className="text-2xl font-black text-slate-900">إعادة التقديم بدليل جديد</h1>;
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
          سجّل الدخول لإعادة التقديم
        </button>
      </Shell>
    );
  if (!allowed || !canRead)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <p
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm leading-6 text-rose-950"
        >
          إعادة التقديم لصاحب الطلب أو لمن أدخله بالنيابة عنه.
        </p>
      </Shell>
    );
  if (context.isLoading)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <LoadingState label="جارٍ التحقق من إمكان إعادة التقديم" />
      </Shell>
    );
  if (context.error || !ctx)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <section
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
        >
          <ShieldAlert className="h-6 w-6 text-amber-700" aria-hidden />
          <p className="mt-2 font-black">
            {context.error?.data?.code === "FORBIDDEN"
              ? "لا يمكنك إعادة تقديم هذا الطلب"
              : "تعذر التحقق من إمكان إعادة التقديم"}
          </p>
          <p className="mt-1 text-sm leading-6">
            {context.error?.data?.code === "FORBIDDEN"
              ? context.error.message
              : "تحقق من اتصالك ثم أعد المحاولة."}
          </p>
          <button
            type="button"
            onClick={() => void context.refetch()}
            className="mt-3 min-h-11 w-full rounded-xl bg-amber-800 px-4 text-sm font-black text-white"
          >
            إعادة المحاولة
          </button>
        </section>
      </Shell>
    );

  const { previous } = ctx;
  const back = (
    <Link
      href={`/application/${applicationId}`}
      className="flex min-h-11 w-full items-center justify-center rounded-xl border border-brand-800 px-4 text-sm font-black text-brand-900"
    >
      العودة إلى الطلب
    </Link>
  );
  const previousCard = (open: boolean) => (
    <details data-testid="resubmit-previous" open={open} className={`${card} group`}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-black">
        <span className="min-w-0 break-words">الطلب السابق: {previous.supportTypeName}</span>
        <span className="shrink-0 text-xs font-bold text-brand-800 group-open:hidden">
          التفاصيل
        </span>
      </summary>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-xs text-slate-500">نوع الدعم</dt>
          <dd className="break-words font-bold">{previous.supportTypeName}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-slate-500">نتيجة القرار</dt>
          <dd className="font-bold">
            {previous.decisionResult
              ? (APPLICANT_DECISION_RESULT_LABEL[previous.decisionResult] ?? "قرار مسجل")
              : "لم يصدر قرار"}
          </dd>
        </div>
        {previous.decidedAt && (
          <div className="min-w-0">
            <dt className="text-xs text-slate-500">تاريخ القرار</dt>
            <dd className="font-bold">
              <RiyadhDateTime value={previous.decidedAt} />
            </dd>
          </div>
        )}
      </dl>
    </details>
  );

  if (created)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <section
          role="status"
          aria-label="قدّمنا طلبك الجديد"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-5 text-brand-950"
        >
          <CheckCircle2 className="h-7 w-7 text-brand-700" aria-hidden />
          <h2 className="mt-2 text-xl font-black">قدّمنا طلبك الجديد</h2>
          <p className="mt-2 text-sm leading-6">
            رُبط الطلب الجديد بطلبك السابق، ويدرسه فريق الدراسة من البداية بمستنداتك الجديدة. تصلك
            التحديثات في الإشعارات.
          </p>
          <Link
            href={`/application/${created.applicationId}`}
            className="mt-4 flex min-h-11 w-full items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white"
          >
            متابعة الطلب الجديد
          </Link>
        </section>
      </Shell>
    );

  if (!ctx.eligible) {
    const stop = ctx.stop && isStopReasonCode(ctx.stop) ? ctx.stop : null;
    const stopMessage = stop ? stopReasonApplicantMessage(stop) : undefined;
    return (
      <Shell applicationId={applicationId}>
        {title}
        {previousCard(true)}
        <section
          aria-labelledby="resubmit-blocked-heading"
          className="rounded-2xl border border-slate-200 bg-white p-5"
        >
          <h2 id="resubmit-blocked-heading" className="font-black">
            لا يمكن إعادة التقديم على هذا الطلب
          </h2>
          {ctx.messageAr && ctx.messageAr !== stopMessage && (
            <p className="mt-2 text-sm font-bold leading-6 text-slate-800">{ctx.messageAr}</p>
          )}
          {stop && (
            <div className="mt-3">
              <StopReasonList stops={[stop]} audience="applicant" />
            </div>
          )}
          <div
            data-testid="resubmit-next-step"
            className="mt-4 rounded-xl bg-slate-50 p-3 text-sm leading-6"
          >
            <p className="font-black">الخطوة التالية</p>
            <p className="mt-1">
              يمكنك متابعة حالة الطلب من صفحته، أو الاطلاع على بقية طلباتك. وإن تغيّر وضعك لاحقًا فقدّم
              طلبًا جديدًا من صفحة الدعم.
            </p>
            <Link
              href="/my-applications"
              className="mt-2 flex min-h-11 items-center font-black text-brand-800 underline"
            >
              طلباتي
            </Link>
          </div>
          <div className="mt-3">{back}</div>
        </section>
      </Shell>
    );
  }

  if (details.isLoading || policy.isLoading)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <LoadingState label="جارٍ تحميل أسئلة المعيار النشط" />
      </Shell>
    );
  if (policy.error || details.error)
    return (
      <Shell applicationId={applicationId}>
        {title}
        <section
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
        >
          <p className="font-black">تعذر تحميل أسئلة المعيار</p>
          <p className="mt-1 text-sm leading-6">تحقق من اتصالك ثم أعد المحاولة.</p>
          <button
            type="button"
            onClick={() => {
              void policy.refetch();
              void details.refetch();
            }}
            className="mt-3 min-h-11 w-full rounded-xl bg-amber-800 px-4 text-sm font-black text-white"
          >
            إعادة المحاولة
          </button>
        </section>
      </Shell>
    );
  if (!policy.data)
    return (
      <Shell applicationId={applicationId}>
        {title}
        {previousCard(true)}
        <section
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"
        >
          <p className="font-black">لا يوجد معيار نشط لهذا الدعم الآن</p>
          <p className="mt-1 text-sm leading-6">
            لا يمكن إعادة التقديم حتى تنشر الإدارة معيارًا نشطًا لـ«{previous.supportTypeName}».
          </p>
          <div className="mt-4">{back}</div>
        </section>
      </Shell>
    );

  const version = policy.data.version as {
    versionNumber?: number;
    intakeSuspended?: boolean;
    fieldSchema?: unknown;
    ruleSchema?: unknown;
  };
  const schema = (version.fieldSchema ?? {}) as {
    fields?: FieldDefinition[];
    requiredDocuments?: RequiredDocument[];
  };
  const rule = (version.ruleSchema ?? {}) as { factors?: RuleFactor[] };
  const allFields = (schema.fields ?? []).filter(
    field =>
      (field.stage ?? "applicant") === "applicant" &&
      uiTypeOf(
        field,
        rule.factors?.find(item => item.fieldId === field.id)
      ).type !== "attachment"
  );
  const requiredDocuments = schema.requiredDocuments ?? [];
  const factorOf = (field: FieldDefinition) =>
    rule.factors?.find(item => item.fieldId === field.id);
  const fields = visibleFieldsOf(allFields, rule.factors, form);
  // خيارات الحقل من المصدر نفسه الذي يتحقق منه الخادم (otherSpecifyIssues) وتعرضه Apply: options المعلنة في النسخة أولًا (خيارات القاموس ومنها
  // «أخرى» بـ isOther)، وإلا شرائح عامل الاختيار. القائمة الفارغة تُعامل حقلَ إدخال حتى لا يعلق سؤال مطلوب بلا إجابة ممكنة.
  const choicesOf = (field: FieldDefinition): FieldOption[] | null => {
    const choices = choicesFor(field, factorOf(field));
    return choices && choices.length ? choices : null;
  };
  // قيمة الحقل كما تُعرض وتُرسل: قيمة سابقة ليست من خيارات النسخة السارية تُعامل فارغة، فيختار المتقدم من جديد ولا تُرسل قيمة لا يعرفها المعيار.
  const typeOf = (field: FieldDefinition) => uiTypeOf(field, factorOf(field)).type;
  const valueOf = (field: FieldDefinition) => {
    const raw = (form[field.id] ?? "").trim();
    const choices = choicesOf(field);
    return typeOf(field) === "single_choice" &&
      choices &&
      raw &&
      raw !== "unknown" &&
      !choices.some(option => option.id === raw)
      ? ""
      : raw;
  };
  const isNumeric = (field: FieldDefinition) =>
    ["integer", "money", "percent"].includes(typeOf(field));
  const otherOptionOf = (field: FieldDefinition) =>
    choicesOf(field)
      ? chosenOtherOption(field, factorOf(field), valueOf(field) || undefined)
      : null;
  const viewerIsProxy = Boolean(
    user &&
    detail?.application.submittedByUserId === user.id &&
    detail?.application.applicantUserId !== user.id
  );
  const trimmed = statement.trim();
  const uploadedTypes = new Set(attachments.items.map(item => item.documentType));
  const missingDocuments = requiredDocuments.filter(
    document => !uploadedTypes.has(documentIdOf(document))
  );
  // المدخل بالنيابة يرفق مستند إثبات الصفة كما في التقديم بالنيابة (proxySubmissionIssue في الخادم يرفض بدونه).
  const proxyDocumentMissing = viewerIsProxy && !uploadedTypes.has(PROXY_AUTHORIZATION);
  const typeOptions = [
    ...requiredDocuments.map(document => ({
      value: documentIdOf(document),
      label: requiredDocumentLabel(document),
    })),
    ...(viewerIsProxy &&
    !requiredDocuments.some(document => documentIdOf(document) === PROXY_AUTHORIZATION)
      ? [{ value: PROXY_AUTHORIZATION, label: documentTypeLabel(PROXY_AUTHORIZATION) }]
      : []),
    ...(requiredDocuments.some(document => documentIdOf(document) === "other")
      ? []
      : [{ value: "other", label: "مستند جديد يوضح ما تغيّر" }]),
  ];
  const update = (key: string, value: string) =>
    setForm(previousForm => ({ ...previousForm, [key]: value }));
  // تغيير الاختيار يحذف نص «أخرى» من النموذج (كما في PolicyQuestion عند العدول عنها)، فلا يظهر نص قديم من الطلب السابق حين تُختار «أخرى» من جديد.
  const choose = (field: FieldDefinition, value: string) =>
    setForm(previousForm => {
      const next = { ...previousForm, [field.id]: value };
      if (previousForm[field.id] !== value) delete next[otherTextKey(field.id)];
      return next;
    });

  const buildApplicantData = () => {
    const data: Record<string, unknown> = {};
    const known = new Set(allFields.flatMap(field => [field.id, otherTextKey(field.id)]));
    // ما في الطلب السابق خارج حقول النسخة يبقى كما كان (لا يُحذف بصمت)، وحقول النسخة من النموذج بالمحوّل المشترك (الأرقام اللاتينية، والمصفوفات محفوظة،
    // ونص «أخرى» لحقل لم يعد «أخرى» مختارًا فيه لا يُرسل، والقيمة السابقة الغريبة عن خيارات النسخة تُعد فارغة).
    for (const [key, value] of Object.entries(detail?.application.applicantData ?? {}))
      if (
        !known.has(key) &&
        value !== null &&
        value !== undefined &&
        value !== "" &&
        value !== "not_applicable"
      )
        data[key] = value;
    const cleaned = { ...form };
    for (const field of allFields) {
      const value = valueOf(field);
      if (value === "") delete cleaned[field.id];
      else cleaned[field.id] = value;
    }
    return { ...data, ...applicantDataFromForm(allFields, rule.factors, cleaned) };
  };

  const validate = () => {
    const next: Record<string, string> = {};
    let focus: (() => void) | null = null;
    const first = (fn: () => void) => {
      if (!focus) focus = fn;
    };
    for (const field of fields) {
      const value = valueOf(field);
      // revealInvalid يمرّر حاوية الحقل إلى وسط الشاشة فوق ActionBar ثم يركّز عليه.
      if (
        field.required &&
        (!value || !isAnswered(field, factorOf(field), { ...form, [field.id]: value }))
      ) {
        next[field.id] = choicesOf(field) ? `اختر «${field.label}».` : `أكمل «${field.label}».`;
        first(() => revealInvalid(fieldRefs.current[field.id]));
      } else if (
        isNumeric(field) &&
        value &&
        value !== "unknown" &&
        (parseArabicNumber(value) === null || (parseArabicNumber(value) ?? 0) < 0)
      ) {
        next[field.id] = `اكتب «${field.label}» رقمًا غير سالب.`;
        first(() => revealInvalid(fieldRefs.current[field.id]));
      } else if (value && answerProblem(field, factorOf(field), value)) {
        next[field.id] = answerProblem(field, factorOf(field), value) as string;
        first(() => revealInvalid(fieldRefs.current[field.id]));
      }
      if (otherOptionOf(field)) {
        const problem = otherTextProblem(form[otherTextKey(field.id)]);
        if (problem) {
          next[otherTextKey(field.id)] = problem;
          first(() => revealInvalid(fieldRefs.current[otherTextKey(field.id)]));
        }
      }
    }
    if (trimmed.length < RESUBMISSION_STATEMENT_MIN) {
      next.statement = `اكتب ما الجديد في ${RESUBMISSION_STATEMENT_MIN} حرفًا على الأقل.`;
      first(() => revealInvalid(statementRef.current));
    }
    if (!attachments.items.length) {
      next.documents = STOP_REASONS.new_evidence_required.applicantMessageAr;
      first(() => revealInvalid(documentsRef.current));
    } else if (missingDocuments.length) {
      next.documents = `ينقص مستند يشترطه المعيار: «${missingDocuments.map(requiredDocumentLabel).join("» و«")}».`;
      first(() => revealInvalid(documentsRef.current));
    } else if (proxyDocumentMissing) {
      next.documents = `أرفق «${documentTypeLabel(PROXY_AUTHORIZATION)}» (وكالة أو صك ولاية أو خطاب الجهة)، فإعادة التقديم بالنيابة لا تُقبل بدونه.`;
      first(() => revealInvalid(documentsRef.current));
    }
    setErrors(next);
    (focus as (() => void) | null)?.();
    return Object.keys(next).length === 0;
  };
  const openConfirm = () => {
    if (attachments.busy || version.intakeSuspended) return;
    setFailure(null);
    if (validate()) setConfirming(true);
  };
  const send = async () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setFailure(null);
    const applicantData = buildApplicantData();
    const documents = attachments.payload;
    const idempotencyKey = attempt.keyFor(
      JSON.stringify({
        applicantData,
        statement: trimmed,
        documents: attachments.items.map(item => [item.id, item.documentType]),
      })
    );
    try {
      const result = await resubmit.mutateAsync({
        previousApplicationId: applicationId,
        resubmissionStatement: trimmed,
        applicantData,
        documents,
        idempotencyKey,
      });
      attempt.clear();
      setConfirming(false);
      setCreated({
        applicationId: Number((result as { applicationId?: number } | undefined)?.applicationId),
      });
    } catch (error) {
      setFailure(failureOf(error, "تعذر إعادة التقديم. أعد المحاولة."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const errorOf = (key: string) => errors[key];
  const statementError =
    errors.statement && trimmed.length < RESUBMISSION_STATEMENT_MIN ? errors.statement : undefined;
  const documentsError =
    errors.documents &&
    (attachments.items.length === 0 || missingDocuments.length > 0 || proxyDocumentMissing)
      ? errors.documents
      : undefined;
  // ملخص ما ينقص في ActionBar بترتيب الصفحة، من الأخطاء الظاهرة نفسها.
  const missingLabels = [
    ...fields.flatMap(field => [
      errorOf(field.id) ? field.label : "",
      errorOf(otherTextKey(field.id)) ? `توضيح «${field.label}»` : "",
    ]),
    statementError ? "ما الجديد" : "",
    documentsError ? "المستندات" : "",
  ].filter(Boolean);

  return (
    <>
      <Shell applicationId={applicationId} bottomPad>
        <div>
          {title}
          <p className="mt-1 text-sm leading-6 text-slate-600">
            يُنشأ طلب جديد يُدرس من البداية على المعيار النشط
            {version.versionNumber ? (
              <>
                {" "}
                (الإصدار{" "}
                <span dir="ltr" className="tabular-nums">
                  {version.versionNumber}
                </span>
                )
              </>
            ) : null}
            .
          </p>
        </div>
        {viewerIsProxy && (
          <p
            data-testid="proxy-resubmit-notice"
            className="flex items-start gap-2 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm font-bold leading-6 text-sky-950"
          >
            <UserRound className="mt-1 h-4 w-4 shrink-0" aria-hidden />
            {PROXY_NOTICE}
          </p>
        )}
        {version.intakeSuspended && (
          <p
            role="alert"
            className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold leading-6 text-amber-950"
          >
            القبول في هذا الدعم موقوف مؤقتًا، فلا يمكن إعادة التقديم الآن. أعد المحاولة لاحقًا.
          </p>
        )}

        {fields.length > 0 && (
          <section aria-labelledby="resubmit-fields-heading" className={card}>
            <h2 id="resubmit-fields-heading" className="font-black">
              بيانات حالتك
            </h2>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              عبّأنا ما في طلبك السابق. حدّث ما تغيّر فقط.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {fields.map(field => {
                const numeric = isNumeric(field);
                const otherOption = otherOptionOf(field);
                const id = `resubmit-field-${field.id}`;
                const label = `${field.label}${field.required ? " *" : ""}`;
                const error = errorOf(field.id);
                const otherKey = otherTextKey(field.id);
                const otherError = errorOf(otherKey);
                // نص العامل المساعد (ج): نص تحت حقل الدخل كما في التقديم، مربوطًا مع معرّف الخطأ.
                const describedBy =
                  [
                    factorHelpText(factorOf(field), field) ? fieldHelpId(field.id) : "",
                    error ? fieldErrorId(field.id) : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined;
                return (
                  <div key={field.id} data-reveal className={`min-w-0 ${ACTION_BAR_SCROLL_MARGIN}`}>
                    <label htmlFor={id} className="block text-sm font-bold text-slate-800">
                      {label}
                    </label>
                    <AnswerInput
                      field={field}
                      factor={factorOf(field)}
                      id={id}
                      value={
                        typeOf(field) === "single_choice" ? valueOf(field) : (form[field.id] ?? "")
                      }
                      onChange={value =>
                        typeOf(field) === "single_choice"
                          ? choose(field, value)
                          : update(field.id, value)
                      }
                      controlRef={element => {
                        fieldRefs.current[field.id] = element;
                      }}
                      invalid={Boolean(error)}
                      describedBy={describedBy}
                      ariaLabel={isGroupControl(field, factorOf(field)) ? label : undefined}
                      className={`${inputClass} ${numeric ? "text-right tabular-nums" : ""}`}
                      showProblems={false}
                    />
                    <FieldHelpText fieldId={field.id} factor={factorOf(field)} field={field} />
                    {error && (
                      <p
                        id={fieldErrorId(field.id)}
                        role="alert"
                        className="mt-1 text-sm font-bold text-rose-700"
                      >
                        {error}
                      </p>
                    )}
                    {otherOption && (
                      <div
                        data-testid="other-specify"
                        data-reveal
                        className={`mt-2 min-w-0 rounded-xl border border-amber-200 bg-amber-50 p-3 ${ACTION_BAR_SCROLL_MARGIN}`}
                      >
                        <label
                          htmlFor={`${id}-other`}
                          className="block text-sm font-bold text-slate-800"
                        >
                          حدّد: {field.label}
                        </label>
                        <p
                          id={`${id}-other-hint`}
                          className="mt-1 text-xs leading-5 text-slate-600"
                        >
                          اخترت «{otherOption.labelAr}». اكتب ما ينطبق عليك؛ لا يُرفض طلبك لأن خيارك
                          ليس في القائمة، ويراجعه الباحث.
                        </p>
                        <input
                          id={`${id}-other`}
                          ref={element => {
                            fieldRefs.current[otherKey] = element;
                          }}
                          value={form[otherKey] ?? ""}
                          onChange={event => update(otherKey, event.target.value)}
                          maxLength={OTHER_TEXT_MAX}
                          aria-invalid={otherError ? true : undefined}
                          aria-describedby={[
                            `${id}-other-hint`,
                            otherError ? fieldErrorId(otherKey) : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          className={inputClass}
                        />
                        {otherError && (
                          <p
                            id={fieldErrorId(otherKey)}
                            role="alert"
                            className="mt-1 text-sm font-bold text-rose-700"
                          >
                            {otherError}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {previousCard(false)}

        <section data-reveal className={`${card} ${ACTION_BAR_SCROLL_MARGIN}`}>
          <label htmlFor="resubmit-statement" className="block font-black">
            ما الجديد منذ القرار السابق؟
          </label>
          <p id="resubmit-statement-hint" className="mt-1 text-sm leading-6 text-slate-600">
            اذكر ما تغيّر في وضعك، مثل دخل أقل أو فرد جديد في الأسرة، وما المستند الذي يثبته.
          </p>
          <textarea
            id="resubmit-statement"
            ref={statementRef}
            value={statement}
            onChange={event => setStatement(event.target.value)}
            maxLength={RESUBMISSION_STATEMENT_MAX}
            rows={5}
            aria-required="true"
            aria-invalid={statementError ? true : undefined}
            aria-describedby={[
              "resubmit-statement-hint",
              "resubmit-statement-counter",
              statementError ? "resubmit-statement-error" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            className={`mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-base leading-7 outline-none focus:border-brand-500 ${ACTION_BAR_SCROLL_MARGIN}`}
          />
          <TextCounter
            id="resubmit-statement-counter"
            length={trimmed.length}
            min={RESUBMISSION_STATEMENT_MIN}
            max={RESUBMISSION_STATEMENT_MAX}
          />
          {statementError && (
            <p
              id="resubmit-statement-error"
              role="alert"
              className="mt-1 text-sm font-bold text-rose-700"
            >
              {statementError}
            </p>
          )}
        </section>

        <section
          aria-labelledby="resubmit-documents-heading"
          data-reveal
          className={`${card} ${ACTION_BAR_SCROLL_MARGIN}`}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id="resubmit-documents-heading" className="font-black">
              المستندات
            </h2>
            <FileText className="h-5 w-5 shrink-0 text-slate-400" aria-hidden />
          </div>
          <p className="mb-3 mt-1 text-sm leading-6 text-slate-600">
            {requiredDocuments.length ? (
              <>يشترط المعيار: {requiredDocuments.map(requiredDocumentLabel).join("، ")}. </>
            ) : null}
            {viewerIsProxy ? <>ومستند إثبات صفتك. </> : null}ومعها مستند جديد واحد على الأقل يوضح ما
            تغيّر.
          </p>
          <AttachmentPicker
            idPrefix="resubmit"
            attachments={attachments}
            max={MAX_DOCUMENTS}
            typeOptions={typeOptions}
            defaultType={typeOptions[0]?.value ?? "other"}
            errorId="resubmit-documents-error"
            error={documentsError}
            pickerRef={documentsRef}
          />
        </section>
        {!confirming && <ApplicantFailure failure={failure} />}
      </Shell>
      <ActionBar
        label="أعد التقديم"
        onAction={openConfirm}
        disabled={attachments.busy || Boolean(version.intakeSuspended)}
        busy={sending}
        hint={
          version.intakeSuspended
            ? "القبول موقوف مؤقتًا لهذا الدعم."
            : attachments.busy
              ? "انتظر حتى تجهز المرفقات."
              : "راجع البيانات والمستندات، ثم أكّد الإرسال."
        }
        missing={missingLabels}
      />
      <ActionSheet
        open={confirming}
        onOpenChange={open => {
          if (!open) setConfirming(false);
        }}
        title="تأكيد إعادة التقديم"
        description="يُنشأ طلب جديد مرتبط بطلبك السابق، ولا يتغير قرار الطلب السابق."
        stops={failure?.stops ?? []}
        audience="applicant"
      >
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-xs text-slate-500">ما الجديد</dt>
            <dd className="max-h-40 overflow-y-auto whitespace-pre-line break-words rounded-xl bg-slate-50 p-3 leading-6">
              {trimmed}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المستندات</dt>
            <dd className="font-bold">
              <span dir="ltr" className="tabular-nums">
                {attachments.payload.length}
              </span>{" "}
              {attachments.payload.length === 1 ? "مستند" : "مستندات"}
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
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أرسل الطلب الجديد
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
