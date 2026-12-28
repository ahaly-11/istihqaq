import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, RotateCcw, WifiOff } from "lucide-react";
import { Link, useRoute } from "wouter";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import {
  ActionBar,
  ActionBarSpacer,
  DeadlineBadge,
  StatusCard,
  StopReasonList,
} from "@/components/workflow";
import ApplicantHeader from "@/components/ApplicantHeader";
import { ErrorState, LoadingState } from "@/components/states";
import { arabicSafeText, withoutQuotedLatin } from "@shared/presentationLabels";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  applicantApi,
  isStagedForOpenRequest,
  RiyadhDateTime,
  toApplicantDetail,
  type CompletionItemView,
  type StagedFileInput,
} from "@/lib/applicantWorkflow";
import { prepareUpload } from "@/lib/uploads";
import { DocumentPickerButtons } from "@/components/DocumentPickerButtons";
import {
  answerProblem,
  applicantDataFromForm,
  choicesFor,
  chosenOtherOption,
  factorHelpText,
  isAnswered,
  otherTextProblem,
  uiTypeOf,
  type FieldDefinition,
  type FieldOption,
  type RuleFactor,
} from "@/lib/policyChoices";
import { FieldHelpText, fieldHelpId, OtherSpecifyInput } from "@/components/PolicyQuestion";
import { AnswerInput } from "@/components/AnswerInput";
import { otherTextKey } from "@shared/rules/dictionaryV2";

/** قيمة المعلومة: الرقم الصريح (بالأرقام العربية أو اللاتينية، بلا صفر بادئ كالجوال) يُرسل رقمًا كما يفعل نموذج التقديم، وغيره نصًا. */
export function patchValue(raw: string): string | number {
  const value = raw
    .trim()
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/٫/g, ".");
  return /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(value) ? Number(value) : raw.trim();
}

type Upload = {
  id: string;
  itemCode: string;
  filename: string;
  source: File;
  prepared?: StagedFileInput;
  idempotencyKey: string;
  status: "preparing" | "uploading" | "failed" | "done";
  progress: number;
  error?: string;
};
const isNetworkError = (error: unknown) =>
  error instanceof TypeError ||
  /fetch|network|timeout/i.test(error instanceof Error ? error.message : "");
/**
 * رسالة الرفض: رسالة الخادم الآمنة إن كانت عربية، وإلا رسالة الشبكة. لا تُعرض رسالة إنجليزية خام.
 * اسم الملف اللاتيني بين «» يُسقط قبل الفحص، فرسالة الحجم تصل والبطاقة تعرض الاسم.
 */
const uploadErrorMessage = (error: unknown) => {
  if (isNetworkError(error))
    return "تعذر الرفع لانقطاع الاتصال. ما رُفع سابقًا محفوظ، وسنعيد المحاولة عند عودة الاتصال.";
  const message = withoutQuotedLatin(error instanceof Error ? error.message : "");
  return message && !/[A-Za-z]/.test(message)
    ? `تعذر الرفع: ${message}`
    : "تعذر الرفع. أعد المحاولة.";
};

function ItemUpload({
  item,
  uploads,
  staged,
  onFiles,
  onRetry,
  rejection,
}: {
  item: CompletionItemView;
  uploads: Upload[];
  staged: string[];
  onFiles: (item: CompletionItemView, files: FileList | null) => void;
  onRetry: (upload: Upload) => void;
  rejection?: string;
}) {
  const done = [
    ...staged,
    ...uploads.filter(upload => upload.status === "done").map(upload => upload.filename),
  ];
  return (
    <>
      <DocumentPickerButtons
        className="mt-3 grid grid-cols-2 gap-2"
        onFiles={files => onFiles(item, files)}
        cameraTestId={`camera-input-${item.code}`}
        fileTestId={`file-input-${item.code}`}
      />
      {rejection && (
        <p
          role="alert"
          className="mt-2 rounded-xl bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-800"
        >
          {rejection}
        </p>
      )}
      <ul className="mt-2 space-y-2">
        {uploads
          .filter(upload => upload.status !== "done")
          .map(upload => (
            <li key={upload.id} className="min-w-0 rounded-xl border border-slate-200 p-2 text-xs">
              <p className="truncate font-bold">{upload.filename}</p>
              {upload.status === "failed" ? (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-bold leading-5 text-rose-800">{upload.error}</span>
                  <button
                    type="button"
                    onClick={() => onRetry(upload)}
                    className="flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-rose-300 px-3 font-black text-rose-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    إعادة المحاولة
                  </button>
                </div>
              ) : (
                <div className="mt-1">
                  <span className="font-bold text-slate-600">
                    {upload.status === "preparing" ? "يجهّز الملف…" : "جارٍ الرفع…"}
                  </span>
                  {upload.status === "preparing" ? (
                    <progress
                      max={100}
                      value={upload.progress}
                      aria-label={`تجهيز ${upload.filename}`}
                      className="mt-1 h-2 w-full"
                    />
                  ) : (
                    <progress aria-label={`رفع ${upload.filename}`} className="mt-1 h-2 w-full" />
                  )}
                </div>
              )}
            </li>
          ))}
      </ul>
      {done.length > 0 && (
        <p className="mt-2 flex items-start gap-1.5 text-xs font-bold leading-5 text-brand-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            تم الرفع
            {done.length > 1 ? (
              <>
                {" "}
                (عدد الملفات: <bdi className="tabular-nums">{done.length}</bdi>)
              </>
            ) : null}
          </span>
        </p>
      )}
    </>
  );
}

/**
 * الاستكمال (/application/:id/complete): البنود المطلوبة واحدًا واحدًا، ورفع مرحلي لكل ملف عبر stageCompletionUpload
 * (ضغط الصورة إن أمكن، وتقدم، وإعادة محاولة بالمفتاح نفسه، واستئناف تلقائي عند عودة الاتصال)، ثم إرسال نهائي واحد خفيف
 * provideCompletion في ActionBar. ما رُفع يبقى في الخادم مرحليًا (uploadState='staged') فيظهر بعد إعادة فتح الصفحة.
 */
export default function CompleteApplication() {
  const [, params] = useRoute("/application/:id/complete");
  const api = applicantApi();
  const applicationId = Number(params?.id);
  const validId = Number.isInteger(applicationId) && applicationId > 0;
  const details = trpc.applications.details.useQuery({ applicationId }, { enabled: validId });
  const stage = api.stageCompletionUpload.useMutation();
  const provide = api.provideCompletion.useMutation();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [rejections, setRejections] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitKey, setSubmitKey] = useState(() => newIdempotencyKey());
  const [submitError, setSubmitError] = useState<{
    message: string;
    stops: StopReasonCode[];
  } | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false
  );
  const inFlight = useRef(new Set<string>());
  const submitting = useRef(false);
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;

  const detail = toApplicantDetail(details.data);
  const request = detail?.completionRequests[0];
  const requestId = request?.id;
  // بند المعلومة لحقل اختيار: خيارات النسخة المعلنة (choicesFor) ومعها نص «أخرى (حدد)»، كما يفرضها الخادم على dataPatch. المصدر
  // نسخة الطلب المثبتة حين تكون هي المنشورة (publishedForType إجراء عام)؛ وإلا يبقى الحقل نصًا والخادم هو الحكم.
  const supportTypeId = detail?.application.supportTypeId ?? 0;
  const hasFactItems = Boolean(request?.items.some(item => item.factKey && !item.documentType));
  const policy = trpc.criteria.publishedForType.useQuery(
    { supportTypeId },
    { enabled: supportTypeId > 0 && hasFactItems, retry: false }
  );
  const [justChoseOther, setJustChoseOther] = useState<string | null>(null);
  const patch = (id: string, change: Partial<Upload>) =>
    setUploads(previous =>
      previous.map(upload => (upload.id === id ? { ...upload, ...change } : upload))
    );

  const runUpload = useCallback(
    async (upload: Upload) => {
      if (!requestId || inFlight.current.has(upload.id)) return;
      inFlight.current.add(upload.id);
      try {
        let prepared = upload.prepared;
        if (!prepared) {
          patch(upload.id, { status: "preparing", progress: 0, error: undefined });
          const result = await prepareUpload(upload.source, progress =>
            patch(upload.id, { progress })
          );
          if (!result.ok) {
            setUploads(previous => previous.filter(item => item.id !== upload.id));
            setRejections(previous => ({ ...previous, [upload.itemCode]: result.message }));
            return;
          }
          prepared = result.file;
        }
        patch(upload.id, {
          status: "uploading",
          prepared,
          filename: prepared.filename,
          error: undefined,
        });
        // المفتاح نفسه في كل إعادة محاولة لهذا الملف، فلا يتكرر في الخادم إن وصل الرفع الأول وانقطع الرد.
        await stage.mutateAsync({
          completionRequestId: requestId,
          itemCode: upload.itemCode,
          filename: prepared.filename,
          mimeType: prepared.mimeType,
          base64: prepared.base64,
          idempotencyKey: upload.idempotencyKey,
        });
        patch(upload.id, { status: "done", progress: 100 });
        void details.refetch();
      } catch (error) {
        patch(upload.id, { status: "failed", error: uploadErrorMessage(error) });
      } finally {
        inFlight.current.delete(upload.id);
      }
    },
    [requestId, stage, details]
  );

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      for (const upload of uploadsRef.current)
        if (upload.status === "failed") void runUpload(upload);
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [runUpload]);

  const onFiles = (item: CompletionItemView, files: FileList | null) => {
    const chosen = Array.from(files ?? []);
    if (!chosen.length) return;
    setRejections(previous => {
      const next = { ...previous };
      delete next[item.code];
      return next;
    });
    const created = chosen.map(file => ({
      id: newIdempotencyKey(),
      itemCode: item.code,
      filename: file.name || "مرفق",
      source: file,
      idempotencyKey: newIdempotencyKey(),
      status: "preparing" as const,
      progress: 0,
    }));
    setUploads(previous => [...previous, ...created]);
    for (const upload of created) void runUpload(upload);
  };

  const shell = (children: React.ReactNode, bottomPad = false) => (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface">
      <ApplicantHeader backHref={`/application/${applicationId}`} backLabel="صفحة الطلب" />
      <main className="container max-w-2xl space-y-4 pt-4">{children}</main>
      {bottomPad ? <ActionBarSpacer /> : <div className="h-14" aria-hidden />}
    </div>
  );

  if (!validId) return shell(<ErrorState message="تعذر العثور على الطلب." />);
  if (details.isLoading) return shell(<LoadingState label="جارٍ تحميل المطلوب" />);
  if (details.error) {
    const forbidden = details.error.data?.code === "FORBIDDEN";
    return shell(
      <ErrorState
        message={
          forbidden
            ? `لا يمكنك عرض هذا الطلب. ${details.error.message}`
            : "تعذر تحميل المطلوب. تحقق من اتصالك ثم أعد المحاولة."
        }
        onRetry={forbidden ? undefined : () => void details.refetch()}
      />
    );
  }
  if (!detail) return shell(<ErrorState message="تعذر العثور على الطلب." />);

  if (submitted)
    return shell(
      <section
        role="status"
        className="rounded-2xl border border-brand-200 bg-brand-50 p-5 text-brand-950"
      >
        <CheckCircle2 className="h-7 w-7 text-brand-700" />
        <h1 className="mt-2 text-xl font-black">استلمنا ما أرسلته</h1>
        <p className="mt-2 text-sm leading-6">
          سيراجعه فريق الدراسة، وتصلك التحديثات في الإشعارات.
        </p>
        <Link
          href={`/application/${applicationId}`}
          className="mt-4 flex min-h-11 w-full items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white"
        >
          العودة إلى الطلب
        </Link>
      </section>
    );

  if (!request) {
    const closed = detail.status.code === "administratively_closed";
    return shell(
      <>
        <StatusCard audience="applicant" status={{ ...detail.status, nextAction: undefined }} />
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
          <p className="font-black">
            {closed ? "أُغلق الطلب ولا يُقبل الاستكمال مباشرة" : "لا يوجد ما نحتاجه منك الآن"}
          </p>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            {closed
              ? "اطلب استئناف الطلب أولًا، وسيحدد فريق الدراسة ما تبقى منك."
              : "سنرسل لك إشعارًا إن احتجنا منك مستندات أو معلومات."}
          </p>
          <Link
            href={`/application/${applicationId}`}
            className="mt-4 flex min-h-11 w-full items-center justify-center rounded-xl border border-brand-800 px-4 text-sm font-black text-brand-900"
          >
            {closed ? "اطلب الاستئناف من صفحة الطلب" : "العودة إلى الطلب"}
          </Link>
        </section>
      </>
    );
  }

  const deadline = detail.deadlines.find(item => item.kind === "completion");
  const isDataItem = (item: CompletionItemView) => Boolean(item.factKey) && !item.documentType;
  const version = policy.data?.version;
  const versionMatches = Boolean(
    version &&
    detail.application.selectedPolicyVersionId != null &&
    version.id === detail.application.selectedPolicyVersionId
  );
  const versionFields = versionMatches
    ? (((version?.fieldSchema ?? {}) as { fields?: FieldDefinition[] }).fields ?? [])
    : [];
  const versionFactors = versionMatches
    ? (((version?.ruleSchema ?? {}) as { factors?: RuleFactor[] }).factors ?? [])
    : [];
  const choiceOf = (
    item: CompletionItemView
  ): { field: FieldDefinition; factor: RuleFactor | undefined; choices: FieldOption[] } | null => {
    const field = item.factKey ? versionFields.find(entry => entry.id === item.factKey) : undefined;
    if (!field) return null;
    const factor = versionFactors.find(entry => entry.fieldId === field.id);
    const choices = choicesFor(field, factor);
    return choices && choices.length ? { field, factor, choices } : null;
  };
  // نص العامل المساعد: بند معلومة لحقل له helpAr (نص تحت الدخل) يعرضه تحت حقله بمعرّف رمز البند.
  // dataPatch في الخادم قيم بسيطة فقط (نص أو رقم أو منطقي)، فبند المعلومة لحقل مركّب (اختيار متعدد أو صفوف) يبقى حقلًا نصيًا كما كان.
  const fieldOfItem = (item: CompletionItemView): FieldDefinition | undefined => {
    const field = item.factKey ? versionFields.find(entry => entry.id === item.factKey) : undefined;
    return field &&
      !["multi_choice", "repeating"].includes(
        uiTypeOf(
          field,
          versionFactors.find(entry => entry.fieldId === field.id)
        ).type
      )
      ? field
      : undefined;
  };
  const factorOfItem = (item: CompletionItemView): RuleFactor | undefined => {
    const field = fieldOfItem(item);
    return field ? versionFactors.find(entry => entry.fieldId === field.id) : undefined;
  };
  const helpIdOf = (item: CompletionItemView) =>
    factorHelpText(factorOfItem(item), fieldOfItem(item)) ? fieldHelpId(item.code) : undefined;
  /** حقل البند كما يُقرأ هنا: مطلوب (البند طلب صريح) ولا شرط إظهار (بوابته ليست في هذه الشاشة)، والمحوّل المشترك يقرؤه بنوعه. */
  const askedField = (field: FieldDefinition): FieldDefinition => ({
    ...field,
    required: true,
    showWhen: undefined,
  });
  const formOfItem = (
    item: CompletionItemView,
    field: FieldDefinition
  ): Record<string, string> => ({
    [field.id]: values[item.code] ?? "",
    ...(values[`${item.code}::other`] !== undefined
      ? { [otherTextKey(field.id)]: values[`${item.code}::other`] as string }
      : {}),
  });
  const otherKeyOf = (item: CompletionItemView) => `${item.code}::other`;
  const otherOf = (item: CompletionItemView) => {
    const choice = choiceOf(item);
    return choice
      ? chosenOtherOption(choice.field, choice.factor, values[item.code] || undefined)
      : null;
  };
  // مرحلي هذا الطلب وحده: ما رُفع لطلب سابق انتهى أو أُلغي بالرمز نفسه لا يُحسب (الخادم يرفضه عند الإرسال).
  const stagedFor = (code: string) =>
    detail.documents
      .filter(
        document =>
          isStagedForOpenRequest(document, [request]) && document.completionItemCode === code
      )
      .map(document => document.originalFilename);
  // كقاعدة الخادم (completionReadinessIssue): بند المستند يحتاج ملفًا مرحليًا، وبند المعلومة يحتاج قيمة.
  const dataItemDone = (item: CompletionItemView) => {
    const field = fieldOfItem(item);
    const filled = field
      ? isAnswered(askedField(field), factorOfItem(item), {
          [field.id]: values[item.code] ?? "",
        }) && !answerProblem(field, factorOfItem(item), values[item.code])
      : Boolean(values[item.code]?.trim());
    return filled && (!otherOf(item) || otherTextProblem(values[otherKeyOf(item)]) === null);
  };
  const itemDone = (item: CompletionItemView) =>
    isDataItem(item)
      ? dataItemDone(item)
      : stagedFor(item.code).length > 0 ||
        uploads.some(upload => upload.itemCode === item.code && upload.status === "done");
  const remaining = request.items.filter(item => !itemDone(item)).length;
  const busy = uploads.some(
    upload => upload.status === "preparing" || upload.status === "uploading"
  );
  // قيمة الاختيار معرّف الخيار كما هو (لا تحويل رقمي)، ونص «أخرى» في الدفعة نفسها بمفتاحه (otherTextKey) كما يشترط الخادم.
  const dataPatch = Object.fromEntries(
    request.items
      .filter(item => isDataItem(item) && values[item.code]?.trim())
      .flatMap(item => {
        const key = item.factKey as string;
        const field = fieldOfItem(item);
        // حقل النسخة المعلن: المحوّل المشترك يقرؤه بنوعه (رقم لاتيني، ومصفوفة، وتاريخ، وخيار) ونص «أخرى» بمفتاحه.
        if (field)
          return Object.entries(
            applicantDataFromForm(
              [askedField(field)],
              factorOfItem(item) ? [factorOfItem(item) as RuleFactor] : undefined,
              formOfItem(item, field)
            )
          ).filter((entry): entry is [string, string | number | boolean] =>
            ["string", "number", "boolean"].includes(typeof entry[1])
          );
        if (!choiceOf(item)) return [[key, patchValue(values[item.code])]];
        return otherOf(item)
          ? [
              [key, values[item.code]],
              [otherTextKey(key), (values[otherKeyOf(item)] ?? "").trim()],
            ]
          : [[key, values[item.code]]];
      })
  );

  const submit = async () => {
    if (remaining > 0 || busy || submitting.current) return;
    submitting.current = true;
    setSubmitError(null);
    try {
      await provide.mutateAsync({
        applicationId,
        completionRequestId: request.id,
        ...(Object.keys(dataPatch).length ? { dataPatch } : {}),
        idempotencyKey: submitKey,
      });
      setSubmitted(true);
      setSubmitKey(newIdempotencyKey());
      void details.refetch();
    } catch (error) {
      setSubmitError({
        message:
          error instanceof Error && error.message ? error.message : "تعذر الإرسال. أعد المحاولة.",
        stops: workflowStopsFromError(error),
      });
    } finally {
      submitting.current = false;
    }
  };

  return (
    <>
      {shell(
        <>
          <div>
            <h1 className="text-2xl font-black">أرسل المطلوب</h1>
            <p className="mt-1 break-words text-sm text-slate-500">
              {detail.application.supportTypeName ?? "طلب دعم"} ·{" "}
              <bdi dir="ltr" className="whitespace-nowrap">
                {detail.application.referenceCode}
              </bdi>
            </p>
          </div>
          {deadline && (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
              <DeadlineBadge dueAt={deadline.dueAt} />
              <p className="mt-2 text-sm font-bold leading-6">
                آخر موعد <RiyadhDateTime value={deadline.dueAt} />
              </p>
            </section>
          )}
          {!online && (
            <p
              role="status"
              className="flex items-start gap-2 rounded-2xl border border-slate-300 bg-slate-100 p-3 text-sm font-bold leading-6 text-slate-800"
            >
              <WifiOff className="mt-1 h-4 w-4 shrink-0" />
              لا يوجد اتصال الآن. ما رُفع محفوظ، وسنكمل الرفع عند عودة الاتصال.
            </p>
          )}
          {request.applicantInstructions && (
            <details className="group rounded-2xl bg-white px-4 text-sm leading-6 text-slate-700 ring-1 ring-slate-200">
              <summary className="flex min-h-11 min-w-0 cursor-pointer list-none items-center justify-between gap-2 py-2.5 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 truncate group-open:whitespace-normal">
                  {arabicSafeText(
                    request.applicantInstructions,
                    "أرسل البنود التالية لإكمال دراسة طلبك."
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-black text-slate-600">
                  <span className="group-open:hidden">المزيد</span>
                  <span className="hidden group-open:inline">إخفاء</span>
                  <ChevronDown
                    className="h-4 w-4 transition-transform group-open:rotate-180"
                    aria-hidden
                  />
                </span>
              </summary>
            </details>
          )}
          <ol className="space-y-3">
            {request.items.map((item, index) => {
              const label = arabicSafeText(item.labelAr, "بند مطلوب");
              const complete = itemDone(item);
              return (
                <li
                  key={item.code}
                  aria-label={label}
                  className={`min-w-0 rounded-2xl border bg-white p-4 ${complete ? "border-brand-300" : "border-slate-200"}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words font-black">
                      <span className="tabular-nums text-slate-400">{index + 1}. </span>
                      {label}
                    </p>
                    {complete && (
                      <CheckCircle2
                        aria-label="مكتمل"
                        className="h-5 w-5 shrink-0 text-brand-700"
                      />
                    )}
                  </div>
                  {item.howToSubmitAr && (
                    <p className="mt-1 text-sm leading-6 text-slate-600">
                      {arabicSafeText(item.howToSubmitAr, "")}
                    </p>
                  )}
                  {isDataItem(item) ? (
                    (() => {
                      const choice = choiceOf(item);
                      const other = otherOf(item);
                      const field = fieldOfItem(item);
                      const inputClassName =
                        "h-12 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-4 text-base outline-none focus:border-brand-500";
                      if (!field)
                        return (
                          <div className="mt-3 min-w-0">
                            <label className="block">
                              <input
                                aria-label={label}
                                aria-describedby={helpIdOf(item)}
                                value={values[item.code] ?? ""}
                                onChange={event =>
                                  setValues(previous => ({
                                    ...previous,
                                    [item.code]: event.target.value,
                                  }))
                                }
                                maxLength={500}
                                className="h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base outline-none focus:border-brand-500"
                              />
                            </label>
                            <FieldHelpText fieldId={item.code} factor={factorOfItem(item)} />
                          </div>
                        );
                      const choose = (value: string) => {
                        setJustChoseOther(
                          chosenOtherOption(field, factorOfItem(item), value || undefined)
                            ? item.code
                            : null
                        );
                        setValues(previous => ({ ...previous, [item.code]: value }));
                      };
                      return (
                        <div className="mt-3 min-w-0">
                          <AnswerInput
                            field={askedField(field)}
                            factor={factorOfItem(item)}
                            id={`complete-${item.code}`}
                            ariaLabel={label}
                            describedBy={helpIdOf(item)}
                            value={values[item.code] ?? ""}
                            onChange={choose}
                            className={inputClassName}
                          />
                          <FieldHelpText
                            fieldId={item.code}
                            factor={factorOfItem(item)}
                            field={field}
                          />
                          {other && choice && (
                            <OtherSpecifyInput
                              field={choice.field}
                              option={other}
                              value={values[otherKeyOf(item)] ?? ""}
                              onChange={value =>
                                setValues(previous => ({ ...previous, [otherKeyOf(item)]: value }))
                              }
                              focusOnMount={justChoseOther === item.code}
                            />
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <ItemUpload
                      item={item}
                      uploads={uploads.filter(upload => upload.itemCode === item.code)}
                      staged={stagedFor(item.code)}
                      onFiles={onFiles}
                      onRetry={upload => void runUpload(upload)}
                      rejection={rejections[item.code]}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          {submitError && (
            <div className="space-y-2">
              <StopReasonList stops={submitError.stops} audience="applicant" />
              {!submitError.stops.length && (
                <p
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
                >
                  {submitError.message}
                </p>
              )}
            </div>
          )}
        </>,
        true
      )}
      <ActionBar
        label="أرسل المطلوب"
        onAction={() => void submit()}
        disabled={remaining > 0 || busy}
        busy={provide.isPending}
        hint={
          busy
            ? "انتظر حتى يكتمل الرفع."
            : remaining > 0
              ? `بقي ${remaining} من ${request.items.length} قبل الإرسال.`
              : "كل البنود جاهزة للإرسال."
        }
      />
    </>
  );
}
