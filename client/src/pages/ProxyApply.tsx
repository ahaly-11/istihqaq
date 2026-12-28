import React, { useEffect, useRef, useState } from "react";
import { DOCUMENT_TYPE_LABELS_AR } from "@shared/presentationLabels";
import { CheckCircle2, CircleAlert, Eye, Loader2, UserRound } from "lucide-react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { applicantStatusToneClass, newIdempotencyKey } from "@/lib/support";
import { hasPermission } from "@shared/permissions";
import { AccessGate, PageShell } from "./UsersManagement";
import { applicantApi, statusOf, type StagedFileInput } from "@/lib/applicantWorkflow";
import {
  DEFAULT_SECTION_AR,
  answerProblem,
  applicantDataFromForm,
  attachmentTypeOf,
  fieldGap,
  firstOtherSpecifyGap,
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
import { ActionBar, ActionBarSpacer } from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { DocumentPickerButtons } from "@/components/DocumentPickerButtons";
import { ADDITIONAL_DOCUMENT_TYPE, defaultDocumentType, prepareUpload } from "@/lib/uploads";

/**
 * التقديم بالنيابة: يُنسب الطلب إلى المستفيد صاحب رقم الجوال، ويُحفظ المدخل وصفته ومستند إثبات الصفة.
 * يتبع أنماط Apply.tsx (نوع الدعم ← أسئلة المعيار النشط ← المرفقات)، ويستعمل سؤاله نفسه (PolicyQuestion، ومعه «أخرى (حدد)»)
 * والخادم يعيد التحقق من كل شيء.
 */
type RequiredDocument = string | { id: string; label?: string };
type UploadedDocument = StagedFileInput & { type: string };
type Capacity = "relative" | "guardian" | "social_worker" | "other";

/** يطابق PROXY_AUTHORIZATION_DOCUMENT_TYPE في server/domain/applicationValidation.ts. */
export const PROXY_AUTHORIZATION_DOCUMENT = "proxy_authorization";
export const PROXY_CAPACITY_LABELS: Record<Capacity, string> = {
  relative: "قريب",
  guardian: "ولي أو وصي",
  social_worker: "أخصائي اجتماعي",
  other: "أخرى",
};
const capacities = Object.keys(PROXY_CAPACITY_LABELS) as Capacity[];
const maxDocuments = 10;
/** نوع الدعم يقبل طلبات جديدة؟ الخادم يحدده (supportTypes.list)؛ غياب الحقل لا يمنع، والخادم هو الحكم عند الإرسال. */
const isAvailable = (type: { acceptingApplications?: boolean }) =>
  type.acceptingApplications !== false;
const UNAVAILABLE_MESSAGE = "هذا البرنامج لا يستقبل طلبات حاليًا.";
const inputClass =
  "mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
/** أسماء المستندات من الملف المشترك، ومنها «مستند إثبات الصفة». */ const commonDocumentLabels: Readonly<
  Record<string, string>
> = DOCUMENT_TYPE_LABELS_AR;
const documentId = (document: RequiredDocument) =>
  typeof document === "string" ? document : document.id;
const documentLabel = (document: RequiredDocument) =>
  typeof document === "string"
    ? (commonDocumentLabels[document] ?? "مرفق يحدده المعيار")
    : (document.label ?? commonDocumentLabels[document.id] ?? "مرفق يحدده المعيار");

/** فحص أولي لرقم الجوال السعودي (05xxxxxxxx أو 9665xxxxxxxx أو +9665xxxxxxxx، بالأرقام العربية أو الفارسية أو اللاتينية)؛ الخادم يوحّده ويتحقق منه. */
export function looksLikeSaudiMobile(raw: string): boolean {
  const compact = raw
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[\s-]/g, "");
  const local = compact.startsWith("+966")
    ? compact.slice(4)
    : compact.startsWith("966")
      ? compact.slice(3)
      : compact.startsWith("05")
        ? compact.slice(1)
        : compact;
  return /^5\d{8}$/.test(local);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm font-bold text-slate-800">
      {label}
      {children}
    </label>
  );
}

type SubmittedRow = {
  application: {
    id: number;
    state: string;
    referenceCode: string;
    proxyCapacity?: string | null;
    createdAt?: Date | string | null;
  };
  supportTypeName: string;
  applicantStatus?: unknown;
  beneficiary?: { name: string | null; phoneLast4: string | null } | null;
};

function SubmittedList({ enabled }: { enabled: boolean }) {
  const [, setLocation] = useLocation();
  const submitted = trpc.applications.submittedByMe.useQuery(undefined, { enabled });
  const rows = (submitted.data ?? []) as SubmittedRow[];
  return (
    <section className="mt-8">
      <h2 className="text-lg font-black">الطلبات التي أدخلتها ({rows.length})</h2>
      <p className="mt-1 text-sm text-slate-500">
        تظهر هنا الطلبات التي قدمتها بالنيابة عن مستفيدين فقط.
      </p>
      {submitted.isLoading ? (
        <Loader2 className="mt-6 h-6 w-6 animate-spin text-brand-700" />
      ) : submitted.error ? (
        <p
          role="alert"
          className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-800"
        >
          {submitted.error.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          لم تُدخل أي طلب بالنيابة بعد.
        </p>
      ) : (
        <div className="mt-3 grid gap-3">
          {rows.map(row => {
            const status = statusOf(
              row as unknown as Record<string, unknown>,
              row.application as unknown as Record<string, unknown>
            );
            return (
              <article
                key={row.application.id}
                aria-label={`طلب مدخل ${row.supportTypeName}${row.beneficiary?.name ? ` للمستفيد ${row.beneficiary.name}` : ""}`}
                className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-black">{row.supportTypeName}</p>
                    {row.beneficiary && (row.beneficiary.name || row.beneficiary.phoneLast4) ? (
                      <p className="mt-0.5 break-words text-sm font-bold text-slate-700">
                        المستفيد: {row.beneficiary.name ?? "بلا اسم"}
                        {row.beneficiary.phoneLast4 ? (
                          <>
                            {" "}
                            · <span dir="ltr">••••{row.beneficiary.phoneLast4}</span>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                    <p className="mt-0.5 text-xs text-slate-500">
                      <bdi dir="ltr" className="whitespace-nowrap">
                        {row.application.referenceCode}
                      </bdi>
                      {row.application.proxyCapacity
                        ? ` · صفتك: ${PROXY_CAPACITY_LABELS[row.application.proxyCapacity as Capacity] ?? "أخرى"}`
                        : ""}
                    </p>
                  </div>
                </div>
                <p
                  data-testid="proxy-row-status"
                  className={`mt-2 rounded-xl border px-3 py-2 text-xs font-bold leading-5 ${applicantStatusToneClass[status.tone]}`}
                >
                  {status.headlineAr}
                </p>
                <button
                  onClick={() => setLocation(`/application/${row.application.id}`)}
                  className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold sm:w-auto"
                >
                  <Eye className="h-4 w-4" />
                  متابعة الطلب
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default function ProxyApply() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasPermission(user, "application.submitOnBehalf");
  const canList = hasPermission(user, "application.read.submitted");
  const supportTypes = trpc.supportTypes.list.useQuery(undefined, { enabled: allowed });
  const [supportTypeId, setSupportTypeId] = useState<number | null>(null);
  const policy = trpc.criteria.publishedForType.useQuery(
    { supportTypeId: supportTypeId ?? 0 },
    { enabled: allowed && supportTypeId !== null }
  );
  const api = applicantApi();
  const submit = api.submitOnBehalf.useMutation();
  /** مفتاح منع التكرار لكل فعل كاتب: ثابت لإعادة المحاولة بالمدخل نفسه، وجديد إن تغيّر المدخل، ويُمحى بعد النجاح. */
  const keys = useRef<Record<string, { signature: string; key: string }>>({});
  const keyFor = (action: string, signature: string) => {
    const current = keys.current[action];
    if (current?.signature === signature) return current.key;
    const key = newIdempotencyKey();
    keys.current[action] = { signature, key };
    return key;
  };
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  /**
   * استثناء معلن لتدفق النيابة وحده من حفظ المسودات عند «التالي»: خطوات القسم تبقى في ذاكرة العميل، فلا حفظ مسودة ولا تقديم مسودة على الخادم.
   * الإرسال الوحيد عبر submitOnBehalf الذي يربط المستفيد بمستند إثبات الصفة في عملية واحدة (المتقدم بنفسه في Apply.tsx يبقى على مسودات «التالي»).
   */
  const utils = trpc.useUtils();
  const [phone, setPhone] = useState("");
  const [beneficiaryName, setBeneficiaryName] = useState("");
  const [capacity, setCapacity] = useState<Capacity | "">("");
  const [capacityNote, setCapacityNote] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [nextDocumentType, setNextDocumentType] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [formError, setFormError] = useState("");
  const [done, setDone] = useState<{
    referenceCode: string;
    beneficiaryCreated: boolean | null;
  } | null>(null);
  const [step, setStep] = useState(0);
  const stepMounted = useRef(false);

  useEffect(() => {
    // أول نوع متاح فقط (القائمة مرتبة: المتاح أولًا).
    const firstAvailable = supportTypes.data?.find(isAvailable);
    if (supportTypeId === null && firstAvailable) setSupportTypeId(firstAvailable.id);
  }, [supportTypeId, supportTypes.data]);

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
  const fields = visibleFieldsOf(allFields, rule.factors, form);
  const visibleIds = new Set(fields.map(field => field.id));
  const steps = stepsOf(allFields, fields);
  const stepCount = Math.max(steps.length, 1);
  const current = Math.min(step, stepCount - 1);
  const isLast = current === stepCount - 1;
  const stepFields = steps[current]?.fields ?? [];
  const stepTitle = steps[current]?.titleAr ?? DEFAULT_SECTION_AR;
  const policyDocuments = (schema.requiredDocuments ?? []).filter(
    document => documentId(document) !== PROXY_AUTHORIZATION_DOCUMENT
  );
  const requiredDocuments: RequiredDocument[] = [PROXY_AUTHORIZATION_DOCUMENT, ...policyDocuments];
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
  const phoneValid = looksLikeSaudiMobile(phone);
  // التعبئة من إجابات سابقة أدخلتها أنت لهذا المستفيد وحده (نطاق النيابة في الخادم).
  const priorEnabled = allowed && supportTypeId !== null && Boolean(policy.data) && phoneValid;
  const priorQuery = applicantApi().priorAnswers.useQuery(
    { supportTypeId: supportTypeId ?? 0, beneficiaryPhone: phone.trim() },
    { enabled: priorEnabled, retry: false }
  );
  const prior = usePriorPrefill({
    answers: priorQuery.data as readonly PriorAnswerRow[] | undefined,
    scopeKey: `proxy:${supportTypeId ?? 0}:${phone.trim()}`,
    fields: allFields,
    form,
    setForm,
    enabled: priorEnabled,
  });
  const prefilledActive = prior.activeIds(visibleIds);
  const needsConfirm = prefilledActive.length > 0 && !prior.confirmed;
  const guidance = !phoneValid
    ? {
        state: "waiting",
        text: "أدخل رقم جوال المستفيد السعودي (يبدأ بـ 05). يُنسب الطلب إليه ويستطيع متابعته بالدخول برقمه.",
      }
    : beneficiaryName.trim().length < 2
      ? { state: "waiting", text: "أدخل اسم المستفيد كما في هويته." }
      : !capacity
        ? { state: "waiting", text: "اختر صفتك تجاه المستفيد." }
        : capacity === "other" && capacityNote.trim().length < 3
          ? { state: "waiting", text: "اشرح صفتك تجاه المستفيد عند اختيار «أخرى»." }
          : !selectedType
            ? { state: "waiting", text: "اختر نوع الدعم." }
            : !isAvailable(selectedType)
              ? { state: "blocked", text: `${UNAVAILABLE_MESSAGE} اختر برنامجًا آخر متاحًا.` }
              : policy.isLoading
                ? { state: "waiting", text: "نقرأ المعيار النشط لهذا النوع." }
                : !policy.data
                  ? { state: "blocked", text: `${UNAVAILABLE_MESSAGE} فلا يمكن تقديم الطلب الآن.` }
                  : missingField
                    ? {
                        state: "waiting",
                        text: `أكمل «${missingField.label}» لأن المعيار النشط يحتاجه.`,
                      }
                    : invalidField
                      ? {
                          state: "waiting",
                          text: `راجع «${invalidField.label}»: ${answerProblem(invalidField, factorOf(invalidField), form[invalidField.id]) ?? "القيمة المكتوبة غير صالحة."}`,
                        }
                      : firstUndecided
                        ? {
                            state: "waiting",
                            text: `أجب عن «${firstUndecided.gates[0]?.label ?? firstUndecided.field.label}»؛ إجابته تحدد هل يلزم «${firstUndecided.field.label}».`,
                          }
                        : otherGap
                          ? {
                              state: "waiting",
                              text: `اختير «${otherGap.option.labelAr}» في «${otherGap.field.label}»؛ اكتب ما ينطبق على المستفيد ليكتمل الطلب. لا يُرفض الطلب لأن الخيار ليس في القائمة، ويراجعه الباحث.`,
                            }
                          : missingDocument
                            ? {
                                state: "waiting",
                                text: `أضف «${documentLabel(missingDocument)}»${documentId(missingDocument) === PROXY_AUTHORIZATION_DOCUMENT ? " (وكالة أو صك ولاية أو خطاب الجهة)؛ لا يُقبل التقديم بالنيابة بدونه" : " لأن المعيار النشط يشترطه"}.`,
                              }
                            : needsConfirm
                              ? {
                                  state: "waiting",
                                  text: "عبّأنا بعض الإجابات من طلب سابق أدخلته لهذا المستفيد. راجعها ثم علّم «راجعت الإجابات المعبأة».",
                                }
                              : {
                                  state: "ready",
                                  text: "البيانات جاهزة. سيُنسب الطلب إلى المستفيد ويُسجَّل أنك أدخلته بصفتك المختارة.",
                                };
  const guidanceTone =
    guidance.state === "ready"
      ? "border-brand-200 bg-brand-50 text-brand-950"
      : guidance.state === "blocked"
        ? "border-rose-200 bg-rose-50 text-rose-950"
        : "border-amber-200 bg-amber-50 text-amber-950";

  const chooseType = (id: number) => {
    setSupportTypeId(id);
    setForm({});
    setFormError("");
    setStep(0);
    setDocuments(previous =>
      previous.filter(document => document.type === PROXY_AUTHORIZATION_DOCUMENT)
    );
  };
  /** كل ملف يمر بـ prepareUpload (ضغط الصورة، وفحص الصيغة والحجم)؛ الرفض برسالة عربية ظاهرة لا إسقاط صامت. بلا نوع مختار: أول مستند مطلوب ناقص وإلا «مرفق إضافي». */
  const addFiles = (files: FileList | null, forcedType?: string) => {
    const file = files?.[0];
    if (!file) return;
    if (documents.length >= maxDocuments)
      return setFormError(
        `الحد الأعلى للمرفقات في الطلب الواحد ${maxDocuments} مرفقات. أزل مرفقًا قبل إضافة آخر.`
      );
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
    cameraTestId: `proxy-camera-${field.id}`,
    fileTestId: `proxy-file-${field.id}`,
  });
  /** ما ينقص الخطوة الأولى من بيانات المستفيد وصفتك ونوع الدعم، وما ينقص حقول الخطوة الحالية، لتلميح الشريط السفلي. */
  const headGaps =
    current > 0
      ? []
      : [
          ...(phoneValid ? [] : ["رقم جوال المستفيد"]),
          ...(beneficiaryName.trim().length < 2 ? ["اسم المستفيد"] : []),
          ...(!capacity
            ? ["صفتك"]
            : capacity === "other" && capacityNote.trim().length < 3
              ? ["شرح الصفة"]
              : []),
          ...(!selectedType || !isAvailable(selectedType) || !policy.data ? ["نوع الدعم"] : []),
        ];
  const stepFieldGaps = stepFields.filter(field => gapOf(field) !== null).map(field => field.label);
  const stepGaps = [
    ...headGaps,
    ...stepFieldGaps,
    ...undecidedGateLabels(stepFields).filter(label => !stepFieldGaps.includes(label)),
    ...(otherGap && stepFields.some(field => field.id === otherGap.field.id)
      ? [otherGap.field.label]
      : []),
  ];
  const finalGaps = [
    ...(phoneValid ? [] : ["رقم جوال المستفيد"]),
    ...(beneficiaryName.trim().length < 2 ? ["اسم المستفيد"] : []),
    ...(!capacity ? ["صفتك"] : []),
    ...fields.filter(field => gapOf(field) !== null).map(field => field.label),
    ...undecidedGateLabels().filter(
      label => !fields.some(field => field.label === label && gapOf(field) !== null)
    ),
    ...(otherGap ? [otherGap.field.label] : []),
    ...(missingDocument ? [documentLabel(missingDocument)] : []),
    ...(needsConfirm ? ["مراجعة الإجابات المعبأة"] : []),
  ];
  const sentence = (labels: string[]) =>
    `ينقصك: ${labels.slice(0, 3).join("، ")}${labels.length > 3 ? "…" : ""}`;
  const barHint =
    guidance.state === "blocked"
      ? guidance.text
      : isLast
        ? finalGaps.length
          ? sentence(finalGaps)
          : guidance.state === "ready"
            ? "راجع البيانات ثم أرسل الطلب."
            : guidance.text
        : stepGaps.length
          ? sentence(stepGaps)
          : `الخطوة ${current + 1} من ${stepCount}`;
  const canAdvance = stepGaps.length === 0 && Boolean(policy.data);
  /** عملية كاتبة واحدة في كل مرة: الضغطة المزدوجة على الجوال لا ترسل مرتين. */
  const guarded = async (run: () => Promise<void>) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFormError("");
    try {
      await run();
    } catch (error) {
      setFormError(
        error instanceof Error && error.message ? error.message : "تعذر حفظ الطلب. حاول مرة أخرى."
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  /** «التالي»: تُفتح الخطوة التالية بعد بوابة الخطوة، والإجابات باقية في الذاكرة؛ لا كتابة على الخادم. */
  const handleNext = () => {
    if (!canAdvance || submitting.current) return;
    setFormError("");
    setStep(current + 1);
  };
  // عند تغيّر الخطوة ينتقل التركيز إلى عنوانها فيُعلَن لقارئ الشاشة ويرى المدخل أول الخطوة.
  useEffect(() => {
    if (!stepMounted.current) {
      stepMounted.current = true;
      return;
    }
    const heading = document.getElementById("proxy-step-heading");
    heading?.scrollIntoView?.({ block: "start" });
    heading?.focus({ preventScroll: true });
  }, [current]);
  const handleSubmit = () => {
    if (
      !supportTypeId ||
      !policy.data ||
      guidance.state !== "ready" ||
      !capacity ||
      submitting.current
    )
      return;
    void guarded(async () => {
      const applicantData = applicantDataFromForm(allFields, rule.factors, form);
      const claims = prior.claimsFor(applicantData);
      const claimsPart = claims.length ? { prefillClaims: claims } : {};
      const payloadDocuments = documents.map(document => ({
        documentType: document.type,
        filename: document.filename,
        mimeType: document.mimeType,
        base64: document.base64,
      }));
      // المفتاح نفسه لإعادة المحاولة بالمدخل نفسه، فلا تنشئ الضغطة المزدوجة أو الانقطاع طلبين.
      const signature = JSON.stringify({
        phone: phone.trim(),
        beneficiaryName: beneficiaryName.trim(),
        capacity,
        capacityNote: capacityNote.trim(),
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
      const result = await submit.mutateAsync({
        beneficiaryPhone: phone.trim(),
        beneficiaryName: beneficiaryName.trim(),
        capacity,
        capacityNote: capacityNote.trim() || undefined,
        supportTypeId,
        applicantData,
        documents: payloadDocuments,
        ...claimsPart,
        idempotencyKey: keyFor("submit", signature),
      });
      delete keys.current.submit;
      const created = {
        referenceCode: result.referenceCode,
        beneficiaryCreated: result.beneficiaryCreated,
      };
      setDone(created);
      setPhone("");
      setBeneficiaryName("");
      setCapacity("");
      setCapacityNote("");
      setForm({});
      setDocuments([]);
      setNextDocumentType("");
      setStep(0);
      await utils.applications.submittedByMe.invalidate();
    });
  };

  return (
    <PageShell
      title="التقديم بالنيابة عن مستفيد"
      subtitle="يُنسب الطلب إلى المستفيد ويُسجَّل أنك أدخلته."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="التقديم بالنيابة لمن يحمل هذا الدور فقط"
        forbiddenDetail="حسابك لا يحمل صلاحية التقديم بالنيابة عن مستفيد. إن كنت تريد التقديم لنفسك فادخل برقم جوالك من صفحة التقديم."
        home={homePathFor(user)}
      >
        {done && (
          <section
            role="status"
            className="mb-6 rounded-2xl border border-brand-200 bg-brand-50 p-5 text-brand-950"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-black">أُرسل الطلب بالنيابة عن المستفيد.</p>
                <p className="mt-1 text-sm leading-6">
                  <bdi dir="ltr" className="whitespace-nowrap">
                    {done.referenceCode}
                  </bdi>
                  .{" "}
                  {done.beneficiaryCreated === null
                    ? "يتابع المستفيد طلبه بالدخول برقم جواله برمز يصله عليه."
                    : done.beneficiaryCreated
                      ? "أُنشئ للمستفيد حساب برقم جواله، ويستطيع الدخول برمز يصله على جواله لمتابعة طلبه."
                      : "المستفيد مسجل مسبقًا، ووصله إشعار بالطلب في حسابه."}
                </p>
                <button
                  onClick={() => setDone(null)}
                  className="mt-3 min-h-11 rounded-xl border border-brand-300 bg-white px-4 text-sm font-black"
                >
                  تقديم طلب آخر
                </button>
              </div>
            </div>
          </section>
        )}
        {!done && (
          <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-8">
            {stepCount > 1 && (
              <div data-testid="proxy-steps" className="mb-5">
                <p className="text-xs font-black text-brand-700">
                  الخطوة <span className="tabular-nums">{current + 1}</span> من{" "}
                  <span className="tabular-nums">{stepCount}</span>
                </p>
                <div className="mt-2 flex gap-1" aria-hidden>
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
              <>
                <section>
                  <div className="flex items-center gap-2">
                    <UserRound className="h-5 w-5 text-brand-800" />
                    <h2 className="text-lg font-black">1. المستفيد وصفتك</h2>
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
                    <div>
                      <Field label="رقم جوال المستفيد *">
                        <input
                          value={phone}
                          onChange={event => {
                            setPhone(event.target.value);
                          }}
                          type="tel"
                          inputMode="tel"
                          dir="ltr"
                          autoComplete="off"
                          placeholder="05xxxxxxxx"
                          aria-invalid={phone.length > 0 && !phoneValid}
                          aria-describedby={
                            phone.length > 0 && !phoneValid ? "proxy-phone-hint" : undefined
                          }
                          className={`${inputClass} text-left`}
                        />
                      </Field>
                      {phone.length > 0 && !phoneValid && (
                        <p id="proxy-phone-hint" className="mt-1 text-xs font-bold text-rose-700">
                          رقم جوال سعودي يبدأ بـ 05 ويتكون من 10 أرقام.
                        </p>
                      )}
                    </div>
                    <Field label="اسم المستفيد *">
                      <input
                        value={beneficiaryName}
                        onChange={event => {
                          setBeneficiaryName(event.target.value);
                        }}
                        maxLength={120}
                        className={inputClass}
                      />
                    </Field>
                    <Field label="صفتك تجاه المستفيد *">
                      <select
                        value={capacity}
                        onChange={event => {
                          setCapacity(event.target.value as Capacity | "");
                        }}
                        className={inputClass}
                      >
                        <option value="">اختر الصفة</option>
                        {capacities.map(item => (
                          <option key={item} value={item}>
                            {PROXY_CAPACITY_LABELS[item]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label={capacity === "other" ? "شرح الصفة *" : "ملاحظة عن الصفة (اختيارية)"}
                    >
                      <input
                        value={capacityNote}
                        onChange={event => {
                          setCapacityNote(event.target.value);
                        }}
                        maxLength={500}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                </section>
                <section className="mt-5 border-t border-slate-100 pt-5">
                  <h2 className="text-lg font-black">2. نوع الدعم</h2>
                  {supportTypes.isLoading ? (
                    <LoadingState label="جارٍ تحميل أنواع الدعم" />
                  ) : supportTypes.error ? (
                    <ErrorState
                      message={
                        supportTypes.error.message || "تعذر تحميل أنواع الدعم. حاول مرة أخرى."
                      }
                      onRetry={() => void supportTypes.refetch()}
                    />
                  ) : null}
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {supportTypes.data?.map(type => {
                      const available = isAvailable(type);
                      return (
                        <button
                          key={type.id}
                          type="button"
                          disabled={!available}
                          aria-pressed={supportTypeId === type.id}
                          onClick={() => chooseType(type.id)}
                          className={`min-h-11 rounded-2xl border p-3 text-right transition ${!available ? "cursor-not-allowed border-slate-200 bg-slate-50 opacity-70" : supportTypeId === type.id ? "border-brand-700 bg-brand-50 ring-2 ring-brand-100" : "border-slate-200"}`}
                        >
                          <span className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-black">{type.name}</span>
                            {!available && (
                              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-black text-amber-900">
                                غير متاح حاليًا
                              </span>
                            )}
                          </span>
                          {type.description && (
                            <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">
                              {type.description}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {!supportTypes.isLoading &&
                    !supportTypes.error &&
                    supportTypes.data &&
                    supportTypes.data.length === 0 && (
                      <EmptyState message="لا توجد أنواع دعم متاحة حاليًا." />
                    )}
                </section>
              </>
            )}
            {current === 0 && prior.count > 0 && (
              <div className="mt-6">
                <PriorAnswersBanner
                  proxy
                  count={prefilledActive.length}
                  confirmed={prior.confirmed}
                  onConfirmedChange={prior.setConfirmed}
                  showConfirm={stepCount === 1}
                />
              </div>
            )}
            <section className="mt-5 border-t border-slate-100 pt-5">
              <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                <h2
                  id="proxy-step-heading"
                  tabIndex={-1}
                  className="text-lg font-black outline-none"
                >
                  {stepTitle === DEFAULT_SECTION_AR ? "بيانات حالة المستفيد" : stepTitle}
                </h2>
                {policy.data && current === 0 ? (
                  <span className="text-xs font-bold text-brand-700">
                    المعيار النشط: الإصدار {policy.data.version.versionNumber}
                  </span>
                ) : null}
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {stepFields.map(field => (
                  <PolicyQuestion
                    key={field.id}
                    field={field}
                    factor={factorOf(field)}
                    form={form}
                    setForm={setForm}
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
                <p className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
                  {UNAVAILABLE_MESSAGE}
                </p>
              )}
            </section>
            {isLast && (
              <>
                <section className="mt-5 border-t border-slate-100 pt-5">
                  <h2 className="text-lg font-black">المرفقات</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    المطلوب: {requiredDocuments.map(documentLabel).join("، ")}.{" "}
                    <span className="text-xs font-bold">
                      ({documents.length} من {maxDocuments})
                    </span>
                  </p>
                  <div className="mt-3 grid gap-3">
                    <select
                      aria-label="نوع المرفق"
                      value={nextDocumentType}
                      onChange={event => setNextDocumentType(event.target.value)}
                      className="h-12 min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold"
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
                      cameraTestId="proxy-camera-input"
                      fileTestId="proxy-document-input"
                    />
                  </div>
                  {preparing && (
                    <p role="status" className="mt-3 text-xs font-bold text-slate-600">
                      يجهّز الملف…
                    </p>
                  )}
                  {documents.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {documents.map((document, index) => {
                        const known = requiredDocuments.find(
                          item => documentId(item) === document.type
                        );
                        return (
                          <div
                            key={`${document.filename}-${index}`}
                            data-testid="proxy-attachment"
                            className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2 text-sm"
                          >
                            <span className="min-w-0 truncate">
                              {known ? documentLabel(known) : "مرفق إضافي"} — {document.filename}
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
                        );
                      })}
                    </div>
                  )}
                </section>
                <section className="mt-4">
                  <div
                    className={`flex gap-3 rounded-2xl border p-3 text-sm leading-6 ${guidanceTone}`}
                  >
                    {guidance.state === "ready" ? (
                      <CheckCircle2 className="mt-1 h-5 w-5 shrink-0" />
                    ) : (
                      <CircleAlert className="mt-1 h-5 w-5 shrink-0" />
                    )}
                    <p data-testid="proxy-guidance">{guidance.text}</p>
                  </div>
                </section>
                {prior.count > 0 && stepCount > 1 && (
                  <div className="mt-6">
                    <PriorAnswersBanner
                      proxy
                      count={prefilledActive.length}
                      confirmed={prior.confirmed}
                      onConfirmedChange={prior.setConfirmed}
                      showInfo={false}
                    />
                  </div>
                )}
              </>
            )}
            <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
              {isLast ? (
                <p className="max-w-xl text-xs leading-5 text-slate-500">
                  لا تشارك في دراسة هذا الطلب أو قراره بعد إدخاله (فصل الواجبات).
                </p>
              ) : (
                <span />
              )}
              {current > 0 && (
                <button
                  type="button"
                  onClick={() => setStep(current - 1)}
                  disabled={busy}
                  className="flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700"
                >
                  السابق
                </button>
              )}
            </div>
            {formError && (
              <p role="alert" className="mt-4 text-sm font-bold text-rose-700">
                {formError}
              </p>
            )}
          </div>
        )}
        {!done && (
          <ActionBar
            label={isLast ? "إرسال الطلب بالنيابة" : "التالي"}
            onAction={isLast ? handleSubmit : handleNext}
            disabled={
              isLast ? busy || preparing || guidance.state !== "ready" : !canAdvance || preparing
            }
            busy={busy}
            hint={barHint}
          />
        )}
        {canList && <SubmittedList enabled={canList} />}
        {!done && <ActionBarSpacer />}
      </AccessGate>
    </PageShell>
  );
}
