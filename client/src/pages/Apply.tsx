import React, { useEffect, useRef, useState } from "react";
import { DOCUMENT_TYPE_LABELS_AR } from "@shared/presentationLabels";
import { CheckCircle2, CircleAlert, LockKeyhole, Save } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { startLogin } from "@/const";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { ActionBar, ActionBarSpacer, StopReasonList } from "@/components/workflow";
import { ApplicantHeader } from "@/components/ApplicantHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { applicantApi, toApplicantDetail, type StagedFileInput } from "@/lib/applicantWorkflow";
import {
  DEFAULT_SECTION_AR,
  answerProblem,
  attachmentTypeOf,
  applicantDataFromForm,
  fieldGap,
  firstOtherSpecifyGap,
  formFromApplicantData,
  stepsOf,
  uiTypeOf,
  undecidedGatesOf,
  undecidedRequiredOf,
  visibleFieldsOf,
  type FieldDefinition,
  type RuleFactor,
} from "@/lib/policyChoices";
import { PolicyQuestion } from "@/components/PolicyQuestion";
import {
  PriorAnswersBanner,
  usePriorPrefill,
  type PriorAnswerRow,
} from "@/components/PriorAnswersBanner";
import { DocumentPickerButtons } from "@/components/DocumentPickerButtons";
import { ADDITIONAL_DOCUMENT_TYPE, defaultDocumentType, prepareUpload } from "@/lib/uploads";

type RequiredDocument = string | { id: string; label?: string };
type UploadedDocument = StagedFileInput & { type: string };

/** أسماء المستندات من الملف المشترك، فالمستند الواحد باسم واحد في كل الشاشات. */ const commonDocumentLabels: Readonly<
  Record<string, string>
> = DOCUMENT_TYPE_LABELS_AR;
const documentLabel = (document: RequiredDocument) =>
  typeof document === "string"
    ? (commonDocumentLabels[document] ?? "مرفق يحدده المعيار")
    : (document.label ?? commonDocumentLabels[document.id] ?? "مرفق يحدده المعيار");
const documentId = (document: RequiredDocument) =>
  typeof document === "string" ? document : document.id;
const maxDocuments = 10;
/** نوع الدعم يقبل طلبات جديدة؟ الخادم يحدده (supportTypes.list)؛ غياب الحقل لا يمنع، والخادم هو الحكم عند الإرسال. */
const isAvailable = (type: { acceptingApplications?: boolean }) =>
  type.acceptingApplications !== false;
const UNAVAILABLE_MESSAGE = "هذا البرنامج لا يستقبل طلبات حاليًا.";

/** رقم المسودة من ?draft= (رابط «أكمل التقديم» في العبارة المشتقة)، أو null. */
const draftIdFrom = (search: string) => {
  const raw = new URLSearchParams(search).get("draft");
  const id = Number(raw);
  return raw && Number.isInteger(id) && id > 0 ? id : null;
};
const isDraftCode = (code: string | undefined) => code === "draft" || code === "draft_incomplete";

export default function Apply() {
  const [, setLocation] = useLocation();
  const { isAuthenticated, loading } = useAuth();
  const supportTypes = trpc.supportTypes.list.useQuery();
  const [supportTypeId, setSupportTypeId] = useState<number | null>(null);
  const policy = trpc.criteria.publishedForType.useQuery(
    { supportTypeId: supportTypeId ?? 0 },
    { enabled: supportTypeId !== null }
  );
  const api = applicantApi();
  const submit = api.submit.useMutation();
  const saveDraft = api.saveDraft.useMutation();
  const submitDraft = api.submitDraft.useMutation();
  const resumeId = draftIdFrom(useSearch());
  const resumed = api.details.useQuery(
    { applicationId: resumeId ?? 0 },
    { enabled: isAuthenticated && resumeId !== null }
  );
  const resumedDetail = toApplicantDetail(resumed.data);
  const resumedIsDraft = resumedDetail ? isDraftCode(resumedDetail.status.code) : false;
  const [draftId, setDraftId] = useState<number | null>(null);
  const [draftNotice, setDraftNotice] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  /** بيانات المسودة المستأنفة تنتظر وصول حقول النسخة لتُحوَّل إلى النموذج بلا إسقاط مصفوفة أو كائن. */
  const [pendingResume, setPendingResume] = useState<Record<string, unknown> | null>(null);
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [nextDocumentType, setNextDocumentType] = useState("");
  const [formError, setFormError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [stops, setStops] = useState<StopReasonCode[]>([]);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const busyRef = useRef(false);
  const hydrated = useRef(false);
  const stepMounted = useRef(false);
  /** مفتاح منع التكرار لكل فعل كاتب: ثابت لإعادة المحاولة بالمدخل نفسه، وجديد إن تغيّر المدخل، ويُمحى بعد النجاح. */
  const keys = useRef<Record<string, { signature: string; key: string }>>({});
  const keyFor = (action: string, signature: string) => {
    const current = keys.current[action];
    if (current?.signature === signature) return current.key;
    const key = newIdempotencyKey();
    keys.current[action] = { signature, key };
    return key;
  };

  useEffect(() => {
    // يُختار تلقائيًا أول نوع متاح فقط (القائمة مرتبة: المتاح أولًا)، فلا يبدأ المتقدم بنوع لا يقبل طلبات.
    const firstAvailable = supportTypes.data?.find(isAvailable);
    if (supportTypeId === null && firstAvailable && resumeId === null)
      setSupportTypeId(firstAvailable.id);
  }, [supportTypeId, supportTypes.data, resumeId]);

  // استئناف المسودة مرة واحدة: نوع الدعم وبياناتها (المسودة بلا مرفقات).
  useEffect(() => {
    if (hydrated.current || !resumedDetail || !resumedIsDraft) return;
    hydrated.current = true;
    const { application } = resumedDetail;
    if (typeof application.supportTypeId === "number") setSupportTypeId(application.supportTypeId);
    setPendingResume(application.applicantData ?? {});
    setDraftId(application.id);
  }, [resumedDetail, resumedIsDraft]);

  const selectedType = supportTypes.data?.find(type => type.id === supportTypeId) ?? null;
  const schema = (policy.data?.version.fieldSchema ?? {}) as {
    fields?: FieldDefinition[];
    requiredDocuments?: RequiredDocument[];
  };
  const rule = (policy.data?.version.ruleSchema ?? {}) as { factors?: RuleFactor[] };
  const allFields = (schema.fields ?? []).filter(
    field => (field.stage ?? "applicant") === "applicant"
  );
  const factorOf = (field: FieldDefinition) =>
    rule.factors?.find(item => item.fieldId === field.id);
  const requiredDocuments = schema.requiredDocuments ?? [];

  useEffect(() => {
    if (!pendingResume || !policy.data || supportTypeId === null) return;
    setForm(formFromApplicantData(allFields, rule.factors, pendingResume));
    setPendingResume(null);
  });

  const fields = visibleFieldsOf(allFields, rule.factors, form);
  const visibleIds = new Set(fields.map(field => field.id));
  const steps = stepsOf(allFields, fields);
  const stepCount = Math.max(steps.length, 1);
  const current = Math.min(step, stepCount - 1);
  const isLast = current === stepCount - 1;
  const stepFields = steps[current]?.fields ?? [];
  const stepTitle = steps[current]?.titleAr ?? DEFAULT_SECTION_AR;

  const documentsOfField = (field: FieldDefinition) =>
    documents.filter(document => document.type === attachmentTypeOf(field));
  const gapOf = (field: FieldDefinition) =>
    uiTypeOf(field, factorOf(field)).type === "attachment"
      ? field.required && documentsOfField(field).length === 0
        ? ("missing" as const)
        : null
      : fieldGap(field, factorOf(field), form);
  const missingField = fields.find(field => gapOf(field) === "missing");
  const invalidField = fields.find(field => gapOf(field) === "invalid");
  const otherGap = firstOtherSpecifyGap(fields, rule.factors, form);
  /** مطلوب لم يُحسم انطباقه (بوابته فارغة أو «لا أعرف»): الخادم يرفضه، فنقصه يُنسب إلى بوابته الظاهرة ويسمّيها. */
  const undecided = undecidedRequiredOf(allFields, rule.factors, form).map(field => ({
    field,
    gates: undecidedGatesOf(field, allFields, fields),
  }));
  const undecidedGateLabels = (inStep?: readonly FieldDefinition[]) =>
    Array.from(
      new Set(
        undecided.flatMap(item =>
          item.gates.length
            ? item.gates
                .filter(gate => !inStep || inStep.some(field => field.id === gate.id))
                .map(gate => gate.label)
            : inStep
              ? []
              : [item.field.label]
        )
      )
    );
  const firstUndecided = undecided[0] ?? null;
  const missingDocument = requiredDocuments.find(
    document => !documents.some(item => item.type === documentId(document))
  );
  const noneAvailable = Boolean(supportTypes.data?.length) && !supportTypes.data?.some(isAvailable);

  // التعبئة من الإجابات السابقة: ما يقرؤه الخادم لهذا المتقدم، وللحقول الفارغة وحدها.
  /** عند الاستئناف تُسجَّل مصادر التعبئة بعد أن تُحمَّل بيانات المسودة في النموذج. */
  const formReady = resumeId === null || (draftId !== null && pendingResume === null);
  const priorQuery = api.priorAnswers.useQuery(
    { supportTypeId: supportTypeId ?? 0 },
    {
      enabled: isAuthenticated && supportTypeId !== null && Boolean(policy.data) && formReady,
      retry: false,
    }
  );
  const prior = usePriorPrefill({
    answers: priorQuery.data as readonly PriorAnswerRow[] | undefined,
    scopeKey: `own:${supportTypeId ?? 0}`,
    fields: allFields,
    form,
    setForm,
    enabled: isAuthenticated && supportTypeId !== null && Boolean(policy.data) && formReady,
    adoptOnly: resumeId !== null,
  });
  const prefilledActive = prior.activeIds(visibleIds);
  const needsConfirm = prefilledActive.length > 0 && !prior.confirmed;

  const guidance = !selectedType
    ? noneAvailable
      ? { state: "blocked", title: UNAVAILABLE_MESSAGE, detail: "عد لاحقًا حين يُفتح التقديم." }
      : {
          state: "waiting",
          title: "اختر نوع الدعم",
          detail: "تظهر الأسئلة والمرفقات من المعيار النشط بعد اختيار نوع الدعم.",
        }
    : !isAvailable(selectedType)
      ? {
          state: "blocked",
          title: UNAVAILABLE_MESSAGE,
          detail: "اختر برنامجًا آخر متاحًا، أو عد لاحقًا.",
        }
      : policy.isLoading
        ? {
            state: "waiting",
            title: "نقرأ المعيار النشط",
            detail: "تظهر الأسئلة التي يعتمدها هذا النوع حالما تكتمل القراءة.",
          }
        : !policy.data
          ? {
              state: "blocked",
              title: UNAVAILABLE_MESSAGE,
              detail: "اختر برنامجًا آخر متاحًا، أو عد لاحقًا.",
            }
          : missingField
            ? {
                state: "waiting",
                title: "تحتاج الصورة إلى بيان إضافي",
                detail: `أكمل «${missingField.label}» لأن المعيار النشط يحتاجه لقراءة طلبك.`,
              }
            : invalidField
              ? {
                  state: "waiting",
                  title: `راجع «${invalidField.label}»`,
                  detail:
                    answerProblem(invalidField, factorOf(invalidField), form[invalidField.id]) ??
                    "القيمة المكتوبة غير صالحة.",
                }
              : firstUndecided
                ? {
                    state: "waiting",
                    title: `أجب عن «${firstUndecided.gates[0]?.label ?? firstUndecided.field.label}»`,
                    detail: `إجابتك عنه تحدد هل يلزمك «${firstUndecided.field.label}»، فاختر الإجابة التي تنطبق عليك ليكتمل الطلب.`,
                  }
                : otherGap
                  ? {
                      state: "waiting",
                      title: `اكتب تفاصيل «${otherGap.option.labelAr}»`,
                      detail: `اخترت «${otherGap.option.labelAr}» في «${otherGap.field.label}»؛ اكتب ما ينطبق عليك ليكتمل الطلب. لا يُرفض طلبك لأن خيارك ليس في القائمة، ويراجعه الباحث.`,
                    }
                  : missingDocument
                    ? {
                        state: "waiting",
                        title: "تحتاج الصورة إلى مرفق",
                        detail: `أضف «${documentLabel(missingDocument)}» لأن المعيار النشط يشترطه.`,
                      }
                    : needsConfirm
                      ? {
                          state: "waiting",
                          title: "راجع الإجابات المعبأة",
                          detail:
                            "عبّأنا بعض الإجابات من طلبك السابق. راجعها ثم علّم «راجعت الإجابات المعبأة» ليكتمل الطلب.",
                        }
                      : {
                          state: "ready",
                          title: "أصبحت البيانات جاهزة للقراءة الأولية",
                          detail:
                            "سيُربط طلبك بالنسخة النشطة الآن. هذه قراءة أولية ولا تحل محل دراسة الحالة والقرار البشري.",
                        };
  const guidanceTone =
    guidance.state === "ready"
      ? "border-brand-200 bg-brand-50 text-brand-950"
      : guidance.state === "blocked"
        ? "border-rose-200 bg-rose-50 text-rose-950"
        : "border-amber-200 bg-amber-50 text-amber-950";

  /** ما ينقص لإكمال الخطوة الحالية (تسميات الحقول)، ليظهر في تلميح الشريط السفلي. */
  const stepGaps = stepFields.filter(field => gapOf(field) !== null).map(field => field.label);
  const waitingLabels = [
    ...stepGaps,
    ...undecidedGateLabels(stepFields).filter(label => !stepGaps.includes(label)),
    ...(otherGap && stepFields.some(field => field.id === otherGap.field.id)
      ? [otherGap.field.label]
      : []),
  ];
  const fieldGapLabels = fields.filter(field => gapOf(field) !== null).map(field => field.label);
  const finalGaps = [
    ...fieldGapLabels,
    ...undecidedGateLabels().filter(label => !fieldGapLabels.includes(label)),
    ...(otherGap ? [otherGap.field.label] : []),
    ...(missingDocument ? [documentLabel(missingDocument)] : []),
    ...(needsConfirm ? ["مراجعة الإجابات المعبأة"] : []),
  ];
  const sentence = (labels: string[]) =>
    `ينقصك: ${labels.slice(0, 3).join("، ")}${labels.length > 3 ? "…" : ""}`;
  const barHint =
    guidance.state === "blocked"
      ? guidance.title
      : !selectedType
        ? "ينقصك: نوع الدعم"
        : isLast
          ? finalGaps.length
            ? sentence(finalGaps)
            : guidance.state === "ready"
              ? "راجع بياناتك ثم أرسل الطلب."
              : guidance.title
          : waitingLabels.length
            ? sentence(waitingLabels)
            : `الخطوة ${current + 1} من ${stepCount}`;
  const canAdvance = Boolean(selectedType && policy.data) && waitingLabels.length === 0;

  const buildApplicantData = () => applicantDataFromForm(allFields, rule.factors, form);
  /** عملية كاتبة واحدة في كل مرة: الضغطة المزدوجة على الجوال لا ترسل مرتين. */
  const guarded = async (run: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFormError("");
    setStops([]);
    try {
      await run();
    } catch (error) {
      setStops(workflowStopsFromError(error));
      setFormError(
        error instanceof Error && error.message ? error.message : "تعذر الإرسال. حاول مرة أخرى."
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  /** يحفظ المسودة ويعيد رقمها. المسودة بلا مرفقات. */
  const persistDraft = async (applicantData: Record<string, unknown>) => {
    if (!supportTypeId) return null;
    const signature = JSON.stringify({ draftId, supportTypeId, applicantData });
    const saved = await saveDraft.mutateAsync({
      ...(draftId ? { applicationId: draftId } : {}),
      supportTypeId,
      applicantData,
      idempotencyKey: keyFor("saveDraft", signature),
    });
    delete keys.current.saveDraft;
    const id = saved?.applicationId ?? draftId;
    if (id) setDraftId(id);
    return id ?? null;
  };
  const handleSaveDraft = () => {
    if (!isAuthenticated) return startLogin();
    if (!supportTypeId) return;
    void guarded(async () => {
      await persistDraft(buildApplicantData());
      setDraftNotice(
        "حُفظت المسودة. تجدها في «طلباتي» وتكملها متى شئت. المرفقات لا تُحفظ في المسودة، فأضفها عند الإرسال."
      );
    });
  };
  /** «التالي»: تُحفظ المسودة بما كُتب (بمفتاح منع تكرار) ثم تُفتح الخطوة التالية؛ بلا دخول يُنتقل فقط. */
  const handleNext = () => {
    if (!canAdvance || busyRef.current) return;
    if (!isAuthenticated) {
      setStep(current + 1);
      return;
    }
    void guarded(async () => {
      await persistDraft(buildApplicantData());
      setDraftNotice("حفظنا إجاباتك في مسودة. تجدها في «طلباتي».");
      setStep(current + 1);
    });
  };
  const handleSubmit = () => {
    if (!isAuthenticated) return startLogin();
    if (!supportTypeId || !policy.data || guidance.state !== "ready") return;
    void guarded(async () => {
      const applicantData = buildApplicantData();
      const claims = prior.claimsFor(applicantData);
      const claimsPart = claims.length ? { prefillClaims: claims } : {};
      const signature = JSON.stringify({
        draftId,
        supportTypeId,
        applicantData,
        claims,
        documents: documents.map(document => [
          document.type,
          document.filename,
          document.base64.length,
          document.base64.slice(-48),
        ]),
      });
      const payloadDocuments = documents.map(document => ({
        documentType: document.type,
        filename: document.filename,
        mimeType: document.mimeType,
        base64: document.base64,
      }));
      if (draftId) {
        // المسودة: تُحفظ بياناتها الأخيرة أولًا، ثم تُقدَّم بمرفقاتها.
        const id = (await persistDraft(applicantData)) ?? draftId;
        await submitDraft.mutateAsync({
          applicationId: id,
          documents: payloadDocuments,
          ...claimsPart,
          idempotencyKey: keyFor("submitDraft", signature),
        });
        delete keys.current.submitDraft;
      } else {
        await submit.mutateAsync({
          supportTypeId,
          applicantData,
          documents: payloadDocuments,
          ...claimsPart,
          idempotencyKey: keyFor("submit", signature),
        });
        delete keys.current.submit;
      }
      setLocation("/my-applications?submitted=1");
    });
  };
  /** كل ملف يمر بـ prepareUpload (ضغط الصورة، وفحص الصيغة والحجم)؛ الرفض برسالة عربية ظاهرة لا إسقاط صامت. بلا نوع مختار: أول مستند مطلوب ناقص وإلا «مرفق إضافي». forcedType لحقل مرفق بنوعه. */
  const addFiles = (files: FileList | null, forcedType?: string) => {
    const file = files?.[0];
    if (!file) return;
    if (documents.length >= maxDocuments) {
      setFormError(
        `الحد الأعلى للمرفقات في الطلب الواحد ${maxDocuments} مرفقات. أزل مرفقًا قبل إضافة آخر.`
      );
      return;
    }
    setFormError("");
    setPreparing(true);
    const chosenType = forcedType ?? nextDocumentType;
    void prepareUpload(file)
      .then(result => {
        if (!result.ok) {
          setFormError(result.message);
          return;
        }
        setDocuments(previous =>
          previous.length >= maxDocuments
            ? previous
            : [
                ...previous,
                {
                  ...result.file,
                  type:
                    chosenType ||
                    defaultDocumentType(
                      requiredDocuments.map(documentId),
                      previous.map(item => item.type)
                    ),
                },
              ]
        );
        if (!forcedType) setNextDocumentType("");
      })
      .finally(() => setPreparing(false));
  };
  const attachmentFor = (field: FieldDefinition) => ({
    items: documentsOfField(field),
    busy: preparing,
    onFiles: (files: FileList | null) => addFiles(files, attachmentTypeOf(field)),
    onRemove: (index: number) =>
      setDocuments(previous => {
        const target = previous.filter(document => document.type === attachmentTypeOf(field))[
          index
        ];
        return previous.filter(document => document !== target);
      }),
    cameraTestId: `apply-camera-${field.id}`,
    fileTestId: `apply-file-${field.id}`,
  });
  const chooseType = (id: number) => {
    if (draftId && id !== supportTypeId) setDraftId(null);
    setSupportTypeId(id);
    setDocuments([]);
    setForm({});
    setFormError("");
    setStops([]);
    setNextDocumentType("");
    setStep(0);
    setPendingResume(null);
  };

  // عند تغيّر الخطوة ينتقل التركيز إلى عنوانها فيُعلَن لقارئ الشاشة ويرى المتقدم أول الخطوة.
  useEffect(() => {
    if (!stepMounted.current) {
      stepMounted.current = true;
      return;
    }
    const heading = document.getElementById("apply-step-heading");
    heading?.scrollIntoView?.({ block: "start" });
    heading?.focus({ preventScroll: true });
  }, [current]);

  const showAttachments = isLast;
  const typesFailed = supportTypes.isError && !supportTypes.data;
  const banner = "mb-3 rounded-xl border px-3 py-2 text-sm leading-6";
  return (
    <div dir="rtl" className="min-h-screen overflow-x-clip bg-surface">
      <ApplicantHeader backHref="/" backLabel="الرئيسية" />
      <main className="container max-w-4xl pt-3">
        <h1 className="mb-3 text-xl font-black text-brand-950">طلب دعم جديد</h1>
        {resumeId !== null && resumedDetail && !resumedIsDraft && (
          <div className={`${banner} border-sky-200 bg-sky-50 text-sky-950`}>
            <p className="font-black">هذا الطلب قُدّم ولم يعد مسودة.</p>
            <Link
              href={`/application/${resumedDetail.application.id}`}
              className="inline-flex min-h-11 items-center font-black underline underline-offset-4"
            >
              متابعة الطلب
            </Link>
          </div>
        )}
        {draftId !== null && (
          <p className={`${banner} border-amber-200 bg-amber-50 font-bold text-amber-950`}>
            تكمل مسودة محفوظة. راجع البيانات وأضف المرفقات ثم أرسل الطلب.
          </p>
        )}
        {!loading && !isAuthenticated && (
          <div
            className={`${banner} flex items-center justify-between gap-3 border-amber-200 bg-amber-50 text-amber-950`}
          >
            <span className="flex items-center gap-2">
              <LockKeyhole className="h-4 w-4 shrink-0" />
              سجّل الدخول أولًا لحفظ طلبك.
            </span>
            <button onClick={() => startLogin()} className="min-h-11 shrink-0 font-black underline">
              تسجيل الدخول
            </button>
          </div>
        )}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-8">
          {stepCount > 1 && (
            <div data-testid="apply-steps" className="mb-3">
              <p className="text-xs font-black text-brand-700">
                الخطوة <span className="tabular-nums">{current + 1}</span> من{" "}
                <span className="tabular-nums">{stepCount}</span>
              </p>
              <div className="mt-1.5 flex gap-1" aria-hidden>
                {steps.map((item, index) => (
                  <span
                    key={item.titleAr}
                    className={`h-1.5 flex-1 rounded-full ${index <= current ? "bg-brand-700" : "bg-slate-200"}`}
                  />
                ))}
              </div>
            </div>
          )}
          {current === 0 && (
            <section>
              <h2 className="text-base font-black">اختر نوع الدعم</h2>
              <p className="mt-1 text-xs text-slate-500">اختر البرنامج الذي تريد التقديم عليه.</p>
              {supportTypes.isLoading && !supportTypes.data ? (
                <LoadingState label="نقرأ أنواع الدعم" />
              ) : typesFailed ? (
                <ErrorState
                  message="تعذّر تحميل أنواع الدعم. تحقق من الاتصال ثم أعد المحاولة."
                  onRetry={() => void supportTypes.refetch()}
                />
              ) : supportTypes.data && supportTypes.data.length === 0 ? (
                <EmptyState message={UNAVAILABLE_MESSAGE} />
              ) : (
                <>
                  <div data-testid="apply-type-picker" className="mt-3 grid grid-cols-2 gap-2">
                    {supportTypes.data?.map(type => {
                      const available = isAvailable(type);
                      return (
                        <button
                          key={type.id}
                          type="button"
                          disabled={!available}
                          aria-pressed={supportTypeId === type.id}
                          onClick={() => chooseType(type.id)}
                          className={`flex min-h-11 flex-col items-start justify-center gap-0.5 rounded-xl border px-3 py-2 text-right text-sm font-black leading-5 transition ${!available ? "cursor-not-allowed border-slate-200 bg-slate-50 opacity-70" : supportTypeId === type.id ? "border-brand-700 bg-brand-50 ring-2 ring-brand-100" : "border-slate-200 hover:border-brand-300"}`}
                        >
                          <span className="min-w-0 break-words">{type.name}</span>
                          {!available && (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-black text-amber-900">
                              غير متاح حاليًا
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {selectedType?.description ? (
                    <p className="mt-2 text-xs leading-5 text-slate-600">
                      {selectedType.description}
                    </p>
                  ) : null}
                </>
              )}
            </section>
          )}
          {current === 0 && prior.count > 0 && (
            <div className="mt-4">
              <PriorAnswersBanner
                count={prefilledActive.length}
                confirmed={prior.confirmed}
                onConfirmedChange={prior.setConfirmed}
                showConfirm={stepCount === 1}
              />
            </div>
          )}
          <section className={current === 0 ? "mt-4 border-t border-slate-100 pt-4" : ""}>
            <div className="flex items-center justify-between gap-2">
              <h2
                id="apply-step-heading"
                tabIndex={-1}
                className="text-base font-black outline-none"
              >
                {stepTitle}
              </h2>
              {policy.data && current === 0 ? (
                <span className="shrink-0 text-xs font-bold text-brand-700">
                  المعيار النشط: الإصدار{" "}
                  <span className="tabular-nums">{policy.data.version.versionNumber}</span>
                </span>
              ) : null}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3">
              {stepFields.map(field => (
                <PolicyQuestion
                  key={field.id}
                  field={field}
                  factor={factorOf(field)}
                  form={form}
                  setForm={setForm}
                  span="auto"
                  attachment={
                    uiTypeOf(field, factorOf(field)).type === "attachment"
                      ? attachmentFor(field)
                      : undefined
                  }
                  prior={prior.chipFor(field.id)}
                />
              ))}
            </div>
            {selectedType && !policy.isLoading && !policy.data && (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                {UNAVAILABLE_MESSAGE}
              </div>
            )}
          </section>
          {isLast && (
            <section className="mt-4">
              <div className={`rounded-xl border p-3 ${guidanceTone}`}>
                <div className="flex gap-2">
                  {guidance.state === "ready" ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
                  ) : (
                    <CircleAlert className="mt-0.5 h-5 w-5 shrink-0" />
                  )}
                  <div>
                    <p className="text-sm font-black">{guidance.title}</p>
                    <p className="mt-0.5 text-xs leading-5 opacity-85">{guidance.detail}</p>
                  </div>
                </div>
              </div>
            </section>
          )}
          {showAttachments && (
            <section className="mt-4 border-t border-slate-100 pt-4">
              <h2 className="text-base font-black">المرفقات</h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                المرفقات التي يطلبها هذا المعيار:{" "}
                {requiredDocuments.length
                  ? requiredDocuments.map(documentLabel).join("، ")
                  : "لا توجد مرفقات إلزامية في المعيار الحالي"}
                .{" "}
                <span className="font-bold">
                  يمكنك إرفاق {maxDocuments} مرفقات كحد أعلى في الطلب الواحد ({documents.length} من{" "}
                  {maxDocuments}).
                </span>
              </p>
              <div className="mt-3 grid gap-2">
                <select
                  aria-label="نوع المرفق"
                  value={nextDocumentType}
                  onChange={event => setNextDocumentType(event.target.value)}
                  className="h-12 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold"
                >
                  <option value="">نوع المرفق (اختياري)</option>
                  {requiredDocuments.map(document => (
                    <option key={documentId(document)} value={documentId(document)}>
                      {documentLabel(document)}
                    </option>
                  ))}
                  <option value={ADDITIONAL_DOCUMENT_TYPE}>مرفق إضافي</option>
                </select>
                <DocumentPickerButtons
                  onFiles={files => addFiles(files)}
                  cameraTestId="apply-camera-input"
                  fileTestId="apply-file-input"
                />
              </div>
              {preparing && (
                <p role="status" className="mt-2 text-xs font-bold text-slate-600">
                  يجهّز الملف…
                </p>
              )}
              {documents.length > 0 && (
                <div className="mt-2 space-y-2">
                  {documents.map((document, index) => (
                    <div
                      key={`${document.filename}-${index}`}
                      data-testid="apply-attachment"
                      className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-1 text-sm"
                    >
                      <span className="min-w-0 truncate">
                        {requiredDocuments.find(item => documentId(item) === document.type)
                          ? documentLabel(
                              requiredDocuments.find(item => documentId(item) === document.type)!
                            )
                          : "مرفق إضافي"}{" "}
                        — {document.filename}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDocuments(previous =>
                            previous.filter((_, itemIndex) => itemIndex !== index)
                          )
                        }
                        className="min-h-11 shrink-0 px-2 font-bold text-rose-600"
                      >
                        إزالة
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
          {isLast && prior.count > 0 && stepCount > 1 && (
            <div className="mt-4">
              <PriorAnswersBanner
                count={prefilledActive.length}
                confirmed={prior.confirmed}
                onConfirmedChange={prior.setConfirmed}
                showInfo={false}
              />
            </div>
          )}
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <p className="min-w-0 text-xs leading-5 text-slate-500">
              القراءة الأولية ليست قرار اعتماد ولا مبلغًا نهائيًا.
            </p>
            <div className="flex shrink-0 gap-2">
              {current > 0 && (
                <button
                  type="button"
                  onClick={() => setStep(current - 1)}
                  disabled={busy}
                  className="flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 disabled:opacity-50"
                >
                  السابق
                </button>
              )}
              <button
                disabled={busy || !supportTypeId || !isAuthenticated}
                onClick={handleSaveDraft}
                className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                حفظ مسودة
              </button>
            </div>
          </div>
          {draftNotice && !formError && (
            <p
              role="status"
              className="mt-3 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold leading-6 text-brand-950"
            >
              {draftNotice}
            </p>
          )}
          {stops.length > 0 && (
            <div className="mt-3">
              <StopReasonList stops={stops} audience="applicant" />
            </div>
          )}
          {formError && !stops.length && (
            <p role="alert" className="mt-3 text-sm font-bold text-rose-700">
              {formError}
            </p>
          )}
        </div>
      </main>
      <ActionBarSpacer />
      <ActionBar
        label={isLast ? "إرسال الطلب" : "التالي"}
        onAction={isLast ? handleSubmit : handleNext}
        disabled={isLast ? preparing || guidance.state !== "ready" : !canAdvance || preparing}
        busy={busy}
        hint={barHint}
      />
    </div>
  );
}
