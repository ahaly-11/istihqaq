/**
 * دورة حياة الطلب: الدوال النقية القديمة، ومعالجات بطاقات الطلب التي يشغلها المنفّذ
 * (server/workflow/executor.ts) داخل معاملته: T01 وT02 وT03 وT04 وT05 وT06 وT07 وT10 وT11.
 * المعالج يكتب كيانات بطاقته (المرفقات، والتقييم، وطلب الاستكمال) ويعيد المحاور والأعمدة والحدث والنتيجة؛
 * أما state والمحاور وstateVersion والأحداث والإشعارات وآثار المهل فيكتبها المنفّذ وحده.
 * الحارس القديم legacyVerifyGuards مصدّر بالرسائل القائمة نفسها: فحوص الدخول في entryChecks.ts تفحص ما لا يعتمد على المدخل،
 * والمعالج يعيده كاملًا تحت قفل الصف. حراس القرار المرحلي وإعادة الفتح (legacy_decision_guards وlegacy_reopen_guards) في entryChecks.ts وحدها.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { customAlphabet } from "nanoid";
import {
  applicationDecisions,
  applicationDeadlines,
  applicationDocuments,
  applicationEvents,
  applicationEvidence,
  caseStudyTasks,
  completionRequests,
  criteriaPolicyVersions,
  grantSuspensions,
  supportApplications,
  type proxyCapacityValues,
} from "../../drizzle/schema";
import {
  evaluateEligibility,
  type EligibilityEvaluation,
  type EligibilityRuleSchema,
} from "../rulesEngine";
import { insertEvaluation } from "../workflow/insertEvaluation";
import { loadConditionContext } from "../workflow/conditionContext";
import { loadHouseholdContext, withHouseholdData } from "../workflow/householdContext";
import { fileDocumentsWhere } from "../workflow/fileDocuments";
import { appealReopeningChangeKind } from "./appeals";
import {
  completionPinAfterStep,
  currentVersionEvidence,
  policyForIntake,
  versionForCompletionStep,
} from "./versionSelection";
import {
  WorkflowStopError,
  isSystemContext,
  type ActorContext,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import type { VerificationStatus } from "@shared/workflow/axes";
import { eligibilityFromOutcome } from "@shared/workflow/legacyState";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { hasPermission } from "@shared/permissions";
import { safeReason } from "@shared/workflow/applicantStatus";
import { caseworkBlockers } from "./caseworkWorkflow";
import { DECIDABLE_STATES, DECISION_LOCKED_STATES } from "@shared/workflow/queues";
import { applicationPartyConflictError } from "./separationOfDuties";
import {
  completionDataPatchIssue,
  completionItemsAr,
  completionReadinessIssue,
  missingApplicantFieldLabels,
  normalizeCompletionItems,
  otherSpecifyIssues,
  proxySubmissionIssue,
  undeclaredChoiceIssueIn,
  validateApplicationAgainstPolicy,
  type CompletionItemInput,
  type CompletionItemRecord,
  type PolicyFieldSchema,
} from "./applicationValidation";
import { answerProvenanceFor, type PrefillClaim } from "./priorAnswers";

type EvaluationOutcome = EligibilityEvaluation["outcome"];
type DecisionResult =
  "approved" | "rejected" | "ineligible" | "exception_approved" | "more_information";

/** الحالات النهائية: لا يعدل الطلب فيها تحققًا أو دراسةً أو قرارًا إلا بعد إعادة فتح موثقة للقرار. */
export const finalApplicationStates = DECISION_LOCKED_STATES;
/** الحالات التي اكتملت فيها دراسة الحالة وصار يجوز تثبيت قرار فيها: DECIDABLE_STATES المشتركة (exception_review حُذفت في 0017). */
export const decidableApplicationStates = DECIDABLE_STATES;

export function isFinalApplicationState(state: string) {
  return (finalApplicationStates as readonly string[]).includes(state);
}

export function isDecidableApplicationState(state: string) {
  return (decidableApplicationStates as readonly string[]).includes(state);
}

/** يمنع أي تحقق أو عمل دراسة على طلب محسوم قبل إعادة فتح قراره بمسار موثق. */
export function finalStateMutationError(state: string) {
  if (!isFinalApplicationState(state)) return null;
  return "الطلب في حالة نهائية محفوظة، فلا يعدل تحققه أو دراسته مباشرة. يلزم أولًا «إعادة فتح قرار موثقة» من شاشة الطلب ثم متابعة الدراسة.";
}

/** لا يقبل القرار إلا بعد التحقق ودراسة الحالة؛ المسودة والمقدم والمنتظر للمستندات ليست جاهزة للقرار. */
export function decisionStateError(state: string) {
  if (isFinalApplicationState(state))
    return "يوجد قرار نهائي محفوظ لهذه الحالة. افتح مسار مراجعة أو طلبًا جديدًا بدل إضافة قرار ثانٍ مباشرة.";
  if (!isDecidableApplicationState(state))
    return "الطلب ليس جاهزًا للقرار بعد: يلزم أولًا إكمال التحقق ودراسة الحالة وإعادة قراءة السياسة حتى ينتقل إلى «قيد الدراسة» أو «جاهز للجنة».";
  return null;
}

/** يبقى للتوافق مع القراء القدامى؛ T11 تكتب المحاور بـ verificationAfterReview ويُشتق منها state المطابق. */
export function stateAfterVerification(outcome: EvaluationOutcome) {
  if (outcome === "incomplete") return "awaiting_documents";
  if (outcome === "needs_review" || outcome === "ineligible") return "under_review";
  return "ready_for_committee";
}

export function decisionEligibilityError(
  outcome: EvaluationOutcome,
  result: DecisionResult,
  exceptionCount: number
) {
  if (outcome === "incomplete") return "لا يمكن إصدار القرار قبل استكمال عوامل التحقق أو اللجنة.";
  if (result === "approved" && outcome === "ineligible")
    return "لا يمكن اعتماد حالة غير مؤهلة حسابيًا دون اختيار اعتماد استثناء وتوثيق سببه.";
  if (result === "approved" && exceptionCount > 0)
    return "انطبق على الحالة استثناء في قراءة اللجنة، فلا تعتمد اعتمادًا عاديًا. اختر «اعتماد استثناء» ووثق سبب الاستثناء.";
  return null;
}

// ---------------------------------------------------------------------------------------------
// دوال نقية لمحاور بطاقات الطلب
// ---------------------------------------------------------------------------------------------

/**
 * محور التحقق بعد T11 (التحقق القديم بالبيانات الموثقة)، بدلالة T12 نفسها (policyApplicationAxes في caseworkWorkflow.ts):
 * التقييم الناقص لا يجعل الطلب «بانتظار المتقدم» لأن الناقص من بيانات التحقق عمل الباحث، فيبقى «جارٍ» بسبب missing_data،
 * إلا إن كان التحقق ناقصًا أصلًا (طلب استكمال مفتوح) فيبقى كذلك. وغير ذلك «مكتمل»، والأهلية من التقييم.
 * فتبقى الحالة القديمة المشتقة كما كانت: eligible ← جاهز للجنة، وneeds_review وineligible ← قيد الدراسة.
 */
export function verificationAfterReview(
  current: VerificationStatus,
  outcome: EvaluationOutcome
): { verification: VerificationStatus; stopReasonCode: StopReasonCode | null | undefined } {
  if (outcome === "incomplete")
    return current === "incomplete"
      ? { verification: "incomplete", stopReasonCode: undefined }
      : { verification: "in_progress", stopReasonCode: "missing_data" };
  return { verification: "complete", stopReasonCode: null };
}

export type PartyCapacity = "own" | "submitted";
/**
 * صفة الفاعل الطرف في الطلب: صاحبه (own) أو من أدخله بالنيابة (submitted)، بالصلاحيات نفسها التي تمنح نطاق القراءة أو التقديم.
 * null يعني أنه ليس طرفًا. يستعمله كل معالج actor:"applicant_party" تحت القفل (دفاعًا بعد party_of_application).
 */
export function partyCapacityOf(
  user: { id: number; roles?: readonly string[] | null } | null | undefined,
  app: { applicantUserId: number; submittedByUserId?: number | null }
): PartyCapacity | null {
  if (!user) return null;
  if (
    app.applicantUserId === user.id &&
    (hasPermission(user, "application.read.own") || hasPermission(user, "application.submit"))
  )
    return "own";
  if (
    app.submittedByUserId !== null &&
    app.submittedByUserId !== undefined &&
    app.submittedByUserId === user.id &&
    (hasPermission(user, "application.read.submitted") ||
      hasPermission(user, "application.submitOnBehalf"))
  )
    return "submitted";
  return null;
}

/** حروف رقم المرجع: كبيرة وأرقام بلا المتشابه (0 وO و1 وI)، فيُقرأ في الهاتف ويُكتب باليد بلا لبس. */
const referenceSuffix = customAlphabet("23456789ABCDEFGHJKLMNPQRSTUVWXYZ", 7);
/** رقم المرجع الداخلي للطلب الجديد. */
export const newReferenceCode = (now: Date) => `SUP-${now.getUTCFullYear()}-${referenceSuffix()}`;

// ---------------------------------------------------------------------------------------------
// مدخلات البطاقات ومخرجاتها (عقد المنفّذ)
// ---------------------------------------------------------------------------------------------

export type ProxyCapacity = (typeof proxyCapacityValues)[number];
export type AllowedMimeType = "application/pdf" | "image/jpeg" | "image/png";
/** وصف المرفق في مدخل الخطوة: الاسم والحجم والبصمة بدل base64 (canonicalInputHash لا يحسب على الميغابايتات). */
export type PreparedDocument = {
  documentType: string;
  filename: string;
  mimeType: AllowedMimeType;
  sizeBytes: number;
  sha256: string;
};
/** المرفق بعد رفعه إلى التخزين (خارج المعاملة)، يمرره الموجّه إلى معالج T02 في الإغلاق لا في المدخل. */
export type StoredDocument = PreparedDocument & { storageKey: string; storageUrl: string };

/**
 * حقول إعادة التقديم على T01. غيابها = مسودة عادية (saveDraftHandler يتجاهلها). resubmitDraftHandler (server/domain/resubmission.ts) يشترطها: الطلب السابق، ونص «ما الجديد» (20..4000)، وعدد المستندات الجديدة المرفقة بخطوة T02 (≥ 1 وإلا new_evidence_required).
 */
export type ResubmissionDraftFields = {
  previousApplicationId: number;
  resubmissionStatement: string;
  newDocumentCount: number;
};
export type SaveDraftInput = {
  supportTypeId: number;
  applicantData: Record<string, unknown>;
  applicantUserId: number;
  proxy?: { capacity: ProxyCapacity; capacityNote: string | null };
  resubmission?: ResubmissionDraftFields;
};
export type SubmitStepInput = {
  documents: PreparedDocument[];
  /** ادعاءات التعبئة المسبقة من العميل؛ يتحقق منها الخادم (answerProvenanceFor) ولا يثق بها. */ prefillClaims?: PrefillClaim[];
};
export type WithdrawInput = { reason: string };
export type RequestCompletionInput = {
  items: CompletionItemInput[];
  applicantInstructions: string;
  internalNote: string | null;
};
export type ProvideCompletionInput = {
  completionRequestId: number;
  dataPatch: Record<string, string | number | boolean | null>;
};
export type ExtendCompletionInput = { deadlineId: number; newDueAt: string; reason: string };
export type ResumeClosedInput = {
  reason: string;
  items: CompletionItemInput[];
  applicantInstructions: string;
};
export type RecordVerificationInput = {
  verifiedData: Record<string, unknown>;
  note: string;
  documentChecks: Array<{
    documentId: number;
    verificationState: "pending" | "verified" | "rejected";
  }>;
};
export type InterimDecisionInput = {
  result: DecisionResult;
  decisionReason: string;
  exceptionReason: string | null;
  voteSnapshot: Record<string, unknown> | null;
  completionItems: CompletionItemInput[] | null;
};
/**
 * source = appeal حين يستدعي موجّه الاعتراضات (server/routers/appeals.ts) خطوة T22 بعد T29 المقبول في المعاملة نفسها، ومعه appealId. الغياب = staff
 * (applications.reopenDecision كما هو).
 */
export type ReopenDecisionInput = {
  reason: string;
  source?: "staff" | "appeal";
  appealId?: number | null;
};

declare module "../workflow/contract" {
  interface TransitionInputMap {
    save_draft: SaveDraftInput;
    submit: SubmitStepInput;
    withdraw: WithdrawInput;
    start_verification: Record<string, never>;
    request_completion: RequestCompletionInput;
    provide_completion: ProvideCompletionInput;
    extend_completion: ExtendCompletionInput;
    resume_closed: ResumeClosedInput;
    record_verification: RecordVerificationInput;
    record_decision_interim: InterimDecisionInput;
    reopen_decision: ReopenDecisionInput;
  }
  interface TransitionOutputMap {
    save_draft: { applicationId: number; referenceCode: string };
    submit: { applicationId: number; referenceCode: string; evaluation: EligibilityEvaluation };
    withdraw: { applicationId: number };
    start_verification: { applicationId: number };
    request_completion: { completionRequestId: number; itemsAr: string };
    provide_completion: {
      completionRequestId: number;
      evaluationId: number;
      evaluationOutcome: EvaluationOutcome;
    };
    extend_completion: { deadlineId: number; newDueAt: string };
    resume_closed: { completionRequestId: number; itemsAr: string };
    record_verification: { evaluationId: number; evaluation: EligibilityEvaluation };
    record_decision_interim: {
      decisionId: number;
      result: DecisionResult;
      reopeningClosedId: number | null;
      completionRequestId: number | null;
    };
    reopen_decision: { reopeningId: number; originalDecisionId: number };
  }
}

// ---------------------------------------------------------------------------------------------
// أدوات مشتركة للمعالجات
// ---------------------------------------------------------------------------------------------

const stop = (stops: StopReasonCode[], message?: string, decisionCode?: string): never => {
  throw new WorkflowStopError(stops, { message, decisionCode });
};

function requireApp(app: LockedApplication | null): LockedApplication {
  if (!app)
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "خطوة الطلب تحتاج صفًا مقفلًا." });
  return app;
}

function humanActor(actor: ActorContext) {
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  return actor.user;
}

/** القاعدة 1 للموظف تحت القفل (بعد SOD_CHECKS في المنفّذ): رسالة القاعدة نفسها. */
function assertStaffNotParty(actor: ActorContext, app: LockedApplication) {
  const conflict = applicationPartyConflictError(humanActor(actor).id, app);
  if (conflict) stop(["party_conflict"], conflict);
}

/** الطرف وحده (party_of_application) تحت القفل. */
function assertParty(actor: ActorContext, app: LockedApplication): PartyCapacity {
  const capacity = partyCapacityOf(humanActor(actor), app);
  if (!capacity)
    throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
  return capacity;
}

export type ActivePolicy = {
  version: typeof criteriaPolicyVersions.$inferSelect;
  supportTypeName: string;
};
/**
 * النسخة التي يُقرأ عليها طلب جديد أو مسودة الآن. تمر بـ policyForIntake في server/domain/versionSelection.ts
 * فيختار هناك النسخة بالتاريخ المرجعي. النسخة الموقوف قبولها تُعاد للعرض والمسودات (T01)، ويوقف T02
 * فحص الدخول intake_not_suspended. `at` الافتراضي الآن.
 */
export async function activePolicyFor(
  db: Tx,
  supportTypeId: number,
  at: Date = new Date()
): Promise<ActivePolicy | null> {
  const selection = await policyForIntake(db, { supportTypeId, at });
  return selection.ok || selection.stop === "intake_suspended" ? selection.policy : null;
}
export const NO_ACTIVE_POLICY_MESSAGE =
  "لا يوجد معيار نشط لهذا النوع من الدعم. لا يمكن قراءة الطلب قبل نشر معيار واحد واضح له.";

async function versionOf(tx: Tx, app: LockedApplication) {
  if (!app.selectedPolicyVersionId) return null;
  const rows = await tx
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
    .limit(1);
  return rows[0] ?? null;
}

/** المرفقات التي تدخل الملف (ليست مرحلية لم تُرسل بعد، ولا مرفق اعتراض لم يُقبل). */
async function fileDocuments(tx: Tx, applicationId: number) {
  const rows = await tx
    .select()
    .from(applicationDocuments)
    .where(fileDocumentsWhere(applicationId));
  return rows.filter(document => document.uploadState !== "staged");
}

/**
 * dataRevision + 1 داخل معاملة البطاقة (T06 وT11): تغيّر البيانات أو المرفقات. المسار الرسمي: المعالج يعيد
 * HandlerResult.dataChanged = REVISION_BUMPED، فيزيد المنفّذ العدّاد في UPDATE نفسه ويستدعي T18 إن لزم. وهذه الدالة تعطي
 * القيمة بعد الزيادة لتقييم الخطوة (insertEvaluation.dataRevision)، ولا تكتب شيئًا.
 */
function bumpRevisionInTransition(app: LockedApplication): number {
  return app.dataRevision + 1;
}
const REVISION_BUMPED = { bumpRevision: true } as const;

/** يلغي طلبات الاستكمال المفتوحة الأخرى ثم ينشئ الطلب الجديد مفتوحًا (deadlines.ts يربطه بمهلته بأثر open). */
async function openCompletionRequest(
  tx: Tx,
  input: {
    applicationId: number;
    source: (typeof completionRequests.$inferInsert)["source"];
    items: CompletionItemRecord[];
    applicantInstructions: string;
    internalNote: string | null;
    requestedByUserId: number | null;
  }
): Promise<number> {
  await tx
    .update(completionRequests)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(completionRequests.applicationId, input.applicationId),
        eq(completionRequests.status, "open")
      )
    );
  const created = await tx.insert(completionRequests).values({
    applicationId: input.applicationId,
    source: input.source,
    items: input.items,
    applicantInstructions: input.applicantInstructions,
    internalNote: input.internalNote,
    status: "open",
    requestedByUserId: input.requestedByUserId,
  });
  return Number(created[0].insertId);
}

async function normalizedItemsFor(
  tx: Tx,
  app: LockedApplication,
  inputs: readonly CompletionItemInput[]
) {
  const version = await versionOf(tx, app);
  const normalized = normalizeCompletionItems(
    (version?.fieldSchema ?? {}) as PolicyFieldSchema,
    inputs
  );
  if (!normalized.ok) throw new TRPCError({ code: "BAD_REQUEST", message: normalized.message });
  return normalized.items;
}

// ---------------------------------------------------------------------------------------------
// T01 save_draft و T02 submit
// ---------------------------------------------------------------------------------------------

/** T01: ينشئ المسودة (طلب جديد) أو يحدّث بياناتها. لا مرفقات في المسودة، ولا state: القيمة الافتراضية draft يشتقها المنفّذ. */
export const saveDraftHandler: TransitionHandler<"save_draft"> = async ({
  tx,
  app,
  actor,
  input,
  now,
}) => {
  const user = humanActor(actor);
  const policy = await activePolicyFor(tx, input.supportTypeId);
  if (!policy) return stop(["policy_not_effective"], NO_ACTIVE_POLICY_MESSAGE);
  if (!app) {
    // من يدخل لنفسه صاحب الطلب، والمدخل بالنيابة لا يكون صاحب الطلب (proxy_submission_rules، والفحص الأخير هنا).
    if (input.proxy) {
      if (!hasPermission(user, "application.submitOnBehalf") || input.applicantUserId === user.id)
        throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
    } else if (!hasPermission(user, "application.submit") || input.applicantUserId !== user.id) {
      throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
    }
    const referenceCode = newReferenceCode(now);
    const created = await tx.insert(supportApplications).values({
      referenceCode,
      applicantUserId: input.applicantUserId,
      supportTypeId: input.supportTypeId,
      selectedPolicyVersionId: policy.version.id,
      applicantData: input.applicantData,
      ...(input.proxy
        ? {
            submittedByUserId: user.id,
            proxyCapacity: input.proxy.capacity,
            proxyCapacityNote: input.proxy.capacityNote,
          }
        : {}),
    });
    const applicationId = Number(created[0].insertId);
    return {
      createdApplicationId: applicationId,
      event: {
        message: input.proxy ? "حُفظت مسودة طلب بالنيابة عن المستفيد." : "حُفظت مسودة الطلب.",
        policyVersionId: policy.version.id,
        metadata: input.proxy ? { proxyCapacity: input.proxy.capacity } : {},
      },
      result: { applicationId, referenceCode },
    };
  }
  assertParty(actor, app);
  if (app.supportTypeId !== input.supportTypeId)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "لا يتغير نوع الدعم في مسودة محفوظة. ابدأ طلبًا جديدًا للنوع الآخر.",
    });
  return {
    applicationColumns: {
      applicantData: input.applicantData,
      selectedPolicyVersionId: policy.version.id,
    },
    event: { message: "حُدّثت بيانات المسودة.", policyVersionId: policy.version.id },
    result: { applicationId: app.id, referenceCode: app.referenceCode },
  };
};

/**
 * T02: يعيد اختيار النسخة النشطة (version_changed إن تغيرت ولم تعد البيانات تكفيها)، ويتحقق من البيانات والمرفقات عليها،
 * ويحفظ المرفقات المرفوعة والتقييم المبدئي. النقص في معلومة مطلوبة يوقف التقديم بـ missing_data (يُستأنف بتعديل المسودة)؛
 * وطلب الدليل وحده (evidence_request) لا يوقفه، فالدليل عمل الباحث، والأهلية تبقى غير محسومة. الإشعارات من البطاقة.
 */
export function submitHandler(stored: readonly StoredDocument[]): TransitionHandler<"submit"> {
  return async ({ tx, app: locked, actor, input, now }) => {
    const app = requireApp(locked);
    const user = humanActor(actor);
    const capacity = assertParty(actor, app);
    // اختيار النسخة وتثبيتها من versionSelection.ts؛ التثبيت يكتبه insertEvaluation مع التقييم المبدئي.
    const selection = await policyForIntake(tx, { supportTypeId: app.supportTypeId, at: now });
    if (!selection.ok)
      return selection.stop === "intake_suspended"
        ? stop(["intake_suspended"], selection.message)
        : stop(["policy_not_effective"], NO_ACTIVE_POLICY_MESSAGE);
    const policy = selection.policy;
    const versionChanged =
      app.selectedPolicyVersionId !== null && app.selectedPolicyVersionId !== policy.version.id;
    const applicantData = (app.applicantData ?? {}) as Record<string, unknown>;
    const existing = await fileDocuments(tx, app.id);
    const documentTypes = [
      ...existing.map(document => document.documentType),
      ...stored.map(document => document.documentType),
    ];
    const schema = policy.version.fieldSchema as PolicyFieldSchema;
    const validation = validateApplicationAgainstPolicy(applicantData, documentTypes, schema);
    if (!validation.valid)
      return stop([versionChanged ? "version_changed" : "missing_data"], validation.message);
    if (capacity === "submitted") {
      const issue = proxySubmissionIssue({
        capacity: app.proxyCapacity ?? "other",
        capacityNote: app.proxyCapacityNote,
        documentTypes,
      });
      if (issue) return stop(["missing_documents"], issue);
    }
    const evaluation = evaluateEligibility(
      policy.version.ruleSchema as EligibilityRuleSchema,
      applicantData,
      "applicant"
    );
    if (
      evaluation.factors.some(
        factor => factor.status === "missing" && evaluation.outcome === "incomplete"
      )
    ) {
      const missing = missingApplicantFieldLabels(schema, applicantData);
      const labels = missing.length
        ? missing
        : evaluation.factors
            .filter(factor => factor.status === "missing")
            .map(factor => factor.label);
      return stop(
        ["missing_data"],
        `أكمل «${labels.join("» و«")}» لأن المعيار النشط يحتاجه لقراءة طلبك.`
      );
    }
    if (stored.length) {
      await tx.insert(applicationDocuments).values(
        stored.map(document => ({
          applicationId: app.id,
          documentType: document.documentType,
          originalFilename: document.filename,
          storageKey: document.storageKey,
          storageUrl: document.storageUrl,
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
          uploadedByUserId: user.id,
        }))
      );
    }
    // مصدر كل إجابة يُشتق هنا في المعاملة نفسها؛ ادعاء مزوَّر يُرفض فتتراجع الخطوتان معًا.
    const answerProvenance = await answerProvenanceFor(tx, {
      applicantUserId: app.applicantUserId,
      submittedByUserId: app.submittedByUserId ?? null,
      applicantData,
      fieldSchema: schema,
      claims: input.prefillClaims ?? [],
      now,
    });
    const inserted = await insertEvaluation(tx, {
      applicationId: app.id,
      policyVersionId: policy.version.id,
      ruleSchema: policy.version.ruleSchema,
      evaluation,
      dataSnapshot: applicantData,
      isPreliminary: true,
      calculatedByUserId: user.id,
      dataRevision: app.dataRevision,
      evaluatedAt: now,
      changeKind: versionChanged ? "version_reselected" : "initial",
      versionPin: selection.pin,
    });
    const onBehalf = capacity === "submitted";
    return {
      patch: {
        request: "submitted",
        verification: "not_started",
        eligibility: eligibilityFromOutcome(evaluation.outcome),
      },
      applicationColumns: {
        submittedAt: now,
        selectedPolicyVersionId: policy.version.id,
        stopReasonCode: null,
        answerProvenance,
      },
      event: {
        message: onBehalf
          ? "قُدّم الطلب بالنيابة عن المستفيد مع مستند إثبات الصفة، وحُفظت نتيجة التأهيل المبدئي."
          : "تم حفظ الطلب ونتيجة التأهيل المبدئي.",
        metadata: {
          ...(onBehalf ? { proxyCapacity: app.proxyCapacity } : {}),
          evaluationOutcome: evaluation.outcome,
          documentCount: stored.length,
          versionChanged,
        },
        evaluationId: inserted.id,
        policyVersionId: policy.version.id,
      },
      result: { applicationId: app.id, referenceCode: app.referenceCode, evaluation },
    };
  };
}

// ---------------------------------------------------------------------------------------------
// T03 withdraw
// ---------------------------------------------------------------------------------------------

/** T03: الطرف وحده يسحب طلبًا مقدَّمًا قبل فتح التصويت. إلغاء المهل وطلبات الاستكمال وإشعار المستفيد من البطاقة. */
export const withdrawHandler: TransitionHandler<"withdraw"> = async ({
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const capacity = assertParty(actor, app);
  const onBehalf = capacity === "submitted";
  return {
    applicationColumns: { withdrawnAt: now },
    // onBehalf=1 يكتبه المنفّذ في الحدث لكل فعل يجريه المدخل بالنيابة.
    event: {
      message: `${onBehalf ? "سحب مدخل الطلب بالنيابة" : "سحب صاحب الطلب"} الطلب. السبب: ${input.reason}`,
      metadata: { reason: input.reason },
    },
    result: { applicationId: app.id },
  };
};

// ---------------------------------------------------------------------------------------------
// T04 start_verification و T11 record_verification (verify)
// ---------------------------------------------------------------------------------------------

/** T04: يبدأ التحقق ويُسند الطلب إلى المنفذ (awaiting: الباحث نفسه). */
export const startVerificationHandler: TransitionHandler<"start_verification"> = async ({
  app: locked,
  actor,
}) => {
  const app = requireApp(locked);
  assertStaffNotParty(actor, app);
  return {
    applicationColumns: { assignedCaseWorkerId: humanActor(actor).id },
    event: { message: "بدأ التحقق من بيانات الطلب ومستنداته." },
    result: { applicationId: app.id },
  };
};

type GuardResult =
  { ok: true } | { ok: false; stops: StopReasonCode[]; message: string; decisionCode?: string };
const guardFail = (
  stops: StopReasonCode[],
  message: string,
  decisionCode?: string
): GuardResult => ({ ok: false, stops, message, ...(decisionCode ? { decisionCode } : {}) });
const throwIfFailed = (result: GuardResult) => {
  if (!result.ok) stop(result.stops, result.message, result.decisionCode);
};

/**
 * legacy_verify_guards (T11): حراس verify القائمة كما هي. يستدعيها entryChecks.ts والمعالج نفسه:
 * لا تجاوز لعناصر دراسة الحالة المفتوحة، ونسخة معيار مثبتة موجودة، ولا تحقق قديم لسياسة متتبعة.
 */
export async function legacyVerifyGuards(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "selectedPolicyVersionId">
): Promise<GuardResult> {
  const [tasks, evidence] = await Promise.all([
    tx.select().from(caseStudyTasks).where(eq(caseStudyTasks.applicationId, app.id)),
    tx.select().from(applicationEvidence).where(eq(applicationEvidence.applicationId, app.id)),
  ]);
  // الدليل المطلوب بشروط نسخة سابقة لا يحجب بعد نقل الطلب (currentVersionEvidence).
  const current = currentVersionEvidence(evidence, app.selectedPolicyVersionId);
  const blockers = caseworkBlockers(tasks, current);
  if (blockers.length)
    return guardFail(
      [
        current.some(
          item =>
            item.state === "requested" || item.state === "received" || item.state === "conflicting"
        )
          ? "evidence_pending"
          : "open_mandatory_task",
      ],
      `لا يمكن تجاوز دراسة الحالة عبر شاشة التحقق القديمة: ${blockers[0]} أكملها من مساحة دراسة الحالة ثم أعد قراءة السياسة.`
    );
  if (!app.selectedPolicyVersionId)
    return guardFail(["policy_not_effective"], "لا توجد نسخة معيار مثبتة لهذا الطلب.");
  const version = await tx
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
    .limit(1);
  if (!version[0])
    return guardFail(["policy_not_effective"], "نسخة المعيار المستخدمة لم تعد متاحة.");
  if ((version[0].fieldSchema as { traceabilityVersion?: unknown }).traceabilityVersion === 1)
    return guardFail(
      ["open_mandatory_task"],
      "هذه سياسة متتبعة. سجّل الحقائق والأدلة في مساحة دراسة الحالة ثم استخدم «اعتماد الحقائق وإعادة قراءة السياسة» بدل تجاوزها من شاشة التحقق القديمة."
    );
  return { ok: true };
}

/** نسخة متتبعة (traceabilityVersion = 1) لا تُقرأ من شاشة التحقق القديمة، ولو صارت نسخة الطلب بتثبيت completed_at. */
function traceableVersionGuard(version: { fieldSchema: unknown }): GuardResult {
  if ((version.fieldSchema as { traceabilityVersion?: unknown } | null)?.traceabilityVersion === 1)
    return guardFail(
      ["open_mandatory_task"],
      "النسخة السارية الآن لهذا الطلب سياسة متتبعة. سجّل الحقائق والأدلة في مساحة دراسة الحالة ثم استخدم «اعتماد الحقائق وإعادة قراءة السياسة»."
    );
  return { ok: true };
}

/** T11: verify القائم عبر المنفّذ. يحفظ البيانات الموثقة وحالات المرفقات وتقييم المراجعة، ويزيد dataRevision. لا إشعار داخلي: البطاقة تشعر المتقدم بنص القالب إن تغيرت عبارته. */
export const recordVerificationHandler: TransitionHandler<"record_verification"> = async ({
  tx,
  app: locked,
  axes,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  assertStaffNotParty(actor, app);
  throwIfFailed(await legacyVerifyGuards(tx, app));
  // قاعدة completed_at تقيّم على النسخة السارية الآن، وتُثبَّت إن اكتمل التحقق بهذه الخطوة.
  const step = await versionForCompletionStep(tx, app, now);
  const version = step.version ?? (await versionOf(tx, app))!;
  if (step.candidate?.versionChanged) throwIfFailed(traceableVersionGuard(version));
  const choiceIssue = undeclaredChoiceIssueIn(
    version.fieldSchema as PolicyFieldSchema,
    input.verifiedData
  );
  if (choiceIssue) throw new TRPCError({ code: "BAD_REQUEST", message: choiceIssue });
  const user = humanActor(actor);
  // سياق الشروط نفسه الذي يمرره T12 وT20 وإعادة تقييم الحزمة (loadConditionContext)، على النسخة المقيَّمة، وبالتاريخ
  // المرجعي الذي تكتبه هذه الخطوة نفسها (completionPinAfterStep يكتب candidate.referenceDate)، فتقرأ إعادة التقييم بعدها ما قُيّم به.
  const conditionCtx = await loadConditionContext(tx, app, {
    policyVersionId: version.id,
    evaluationDate: now,
    ...(step.candidate ? { referenceDate: step.candidate.referenceDate } : {}),
  });
  // سياق الأسرة بتاريخ التقييم، والصحة المدموجة في البيانات المقيَّمة، واللقطة مع التقييم. بلا أسرة: كما قبل تمامًا.
  const household = await loadHouseholdContext(tx, app, { evaluationDate: now });
  const evaluatedData = withHouseholdData(input.verifiedData, household);
  const evaluated = evaluateEligibility(
    version.ruleSchema as EligibilityRuleSchema,
    evaluatedData,
    "review",
    { ...conditionCtx, household: household?.engine ?? null }
  );
  const documents = await fileDocuments(tx, app.id);
  const ownIds = new Set(documents.map(document => document.id));
  for (const check of input.documentChecks) {
    // IDOR: لا يُغيَّر إلا مرفق في ملف هذا الطلب.
    if (!ownIds.has(check.documentId))
      throw new TRPCError({ code: "BAD_REQUEST", message: "مرفق غير موجود في ملف هذا الطلب." });
    await tx
      .update(applicationDocuments)
      .set({ verificationState: check.verificationState })
      .where(
        and(
          eq(applicationDocuments.id, check.documentId),
          eq(applicationDocuments.applicationId, app.id)
        )
      );
  }
  const dataRevision = bumpRevisionInTransition(app);
  const next = verificationAfterReview(axes.verification, evaluated.outcome);
  const versionPin = completionPinAfterStep(step.candidate, next.verification === "complete");
  // outputs (v2) يشتقها insertEvaluation من evaluated، فتقرأ بوابة وحواجب T13 هذا التقييم كما تقرأ تقييم T12.
  const inserted = await insertEvaluation(tx, {
    applicationId: app.id,
    policyVersionId: version.id,
    ruleSchema: version.ruleSchema,
    evaluation: evaluated,
    dataSnapshot: evaluatedData,
    isPreliminary: false,
    calculatedByUserId: user.id,
    dataRevision,
    evaluatedAt: now,
    changeKind:
      (await appealReopeningChangeKind(tx, app.id)) ??
      (step.candidate?.versionChanged ? "version_reselected" : "changed_fact"),
    versionPin,
    householdSnapshot: household?.snapshot ?? null,
  });
  return {
    patch: {
      verification: next.verification,
      eligibility: eligibilityFromOutcome(evaluated.outcome),
    },
    applicationColumns: {
      verifiedData: input.verifiedData,
      assignedCaseWorkerId: user.id,
      ...(step.candidate?.versionChanged ? { selectedPolicyVersionId: version.id } : {}),
      ...(next.stopReasonCode !== undefined ? { stopReasonCode: next.stopReasonCode } : {}),
      ...(next.verification === "complete" && !app.completedAt ? { completedAt: now } : {}),
    },
    event: {
      message: input.note,
      metadata: {
        verifiedFields: Object.keys(input.verifiedData),
        documentChecks: input.documentChecks,
        evaluationOutcome: evaluated.outcome,
      },
      evaluationId: inserted.id,
      policyVersionId: version.id,
    },
    result: { evaluationId: inserted.id, evaluation: evaluated },
    dataChanged: REVISION_BUMPED,
  };
};

// ---------------------------------------------------------------------------------------------
// T05 request_completion و T06 provide_completion و T07 extend_completion و T10 resume_closed
// ---------------------------------------------------------------------------------------------

/** T05: طلب استكمال ببنود من قائمة معرّفة. المهلة تفتحها البطاقة (open completion)، والإشعار بنص القالب ومعه itemsAr. */
export const requestCompletionHandler: TransitionHandler<"request_completion"> = async ({
  tx,
  app: locked,
  axes,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  assertStaffNotParty(actor, app);
  const user = humanActor(actor);
  const items = await normalizedItemsFor(tx, app, input.items);
  const itemsAr = completionItemsAr(items);
  const completionRequestId = await openCompletionRequest(tx, {
    applicationId: app.id,
    source: "researcher",
    items,
    applicantInstructions: input.applicantInstructions,
    internalNote: input.internalNote,
    requestedByUserId: user.id,
  });
  return {
    applicationColumns: {
      stopReasonCode: items.some(item => item.documentType) ? "missing_documents" : "missing_data",
      ...(app.assignedCaseWorkerId ? {} : { assignedCaseWorkerId: user.id }),
    },
    notificationValues: { itemsAr },
    event: {
      message: `طُلب من المتقدم استكمال: ${itemsAr}.${input.internalNote ? ` ملاحظة داخلية: ${input.internalNote}` : ""}`,
      metadata: { completionRequestId, itemCodes: items.map(item => item.code) },
    },
    deadline: { startsAt: now },
    result: { completionRequestId, itemsAr },
    // إن كانت المداولة in_preparation يُستدعى T18 بالمعاملة نفسها فتُنسخ الحزمة: صار التحقق ناقصًا، فالتغيير جوهري بالتعريف.
    ...(axes.deliberation === "in_preparation"
      ? { dataChanged: { forceMaterial: true, reason: "completion_requested" } }
      : {}),
  };
};

/** يحمّل طلب الاستكمال ويتحقق أنه يخص الطلب المقفل (IDOR) وأنه مفتوح. */
async function openRequestFor(tx: Tx, app: LockedApplication, completionRequestId: number) {
  const rows = await tx
    .select()
    .from(completionRequests)
    .where(eq(completionRequests.id, completionRequestId))
    .limit(1)
    .for("update");
  const request = rows[0];
  if (!request || request.applicationId !== app.id)
    throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
  if (request.status === "expired") return stop(["completion_timeout"]);
  if (request.status !== "open")
    return stop(
      ["invalid_from_state"],
      "طلب الاستكمال هذا لم يعد مفتوحًا. حدّث الصفحة لترى المطلوب الآن."
    );
  return request;
}

/**
 * T06: الإرسال النهائي الخفيف بلا ملفات: يتحقق من اكتمال البنود، ويحوّل المرفقات المرحلية إلى submitted، ويطبق dataPatch على
 * حقول مرحلة المتقدم، ويغلق طلب الاستكمال، ويزيد dataRevision، ويحفظ تقييمًا مبدئيًا جديدًا (changed_fact). المهلة تُغلق من البطاقة.
 */
export const provideCompletionHandler: TransitionHandler<"provide_completion"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  assertParty(actor, app);
  const user = humanActor(actor);
  const request = await openRequestFor(tx, app, input.completionRequestId);
  const version = await versionOf(tx, app);
  if (!version) return stop(["policy_not_effective"], "لا توجد نسخة معيار مثبتة لهذا الطلب.");
  const schema = version.fieldSchema as PolicyFieldSchema;
  const patchIssue = completionDataPatchIssue(schema, input.dataPatch);
  if (patchIssue) throw new TRPCError({ code: "BAD_REQUEST", message: patchIssue });
  const staged = await tx
    .select()
    .from(applicationDocuments)
    .where(
      and(
        eq(applicationDocuments.applicationId, app.id),
        eq(applicationDocuments.completionRequestId, request.id),
        eq(applicationDocuments.uploadState, "staged")
      )
    );
  const items = request.items as CompletionItemRecord[];
  const readiness = completionReadinessIssue(items, staged, input.dataPatch);
  if (readiness) return stop([readiness.code], readiness.message);
  // احتياطًا تحت القفل: البيانات المدمجة تُبنى قبل أي كتابة، و«أخرى (حدد)» فيها بلا نص = missing_data، فلا يعتمد الثابت على
  // فحص الدفعة في الموجّه وحده (completionDataPatchIssue) ولا على سلامة المحفوظ.
  const applicantData = {
    ...((app.applicantData ?? {}) as Record<string, unknown>),
    ...input.dataPatch,
  };
  const otherIssue = otherSpecifyIssues(schema, applicantData)[0];
  if (otherIssue) return stop(["missing_data"], otherIssue.messageAr);
  if (staged.length)
    await tx
      .update(applicationDocuments)
      .set({ uploadState: "submitted" })
      .where(
        and(
          eq(applicationDocuments.completionRequestId, request.id),
          inArray(
            applicationDocuments.id,
            staged.map(document => document.id)
          )
        )
      );
  const fulfilledAt = now.toISOString();
  await tx
    .update(completionRequests)
    .set({
      status: "fulfilled",
      fulfilledAt: now,
      fulfilledByUserId: user.id,
      items: items.map(item => ({ ...item, fulfilledAt })),
    })
    .where(and(eq(completionRequests.id, request.id), eq(completionRequests.status, "open")));
  const dataRevision = bumpRevisionInTransition(app);
  const evaluation = evaluateEligibility(
    version.ruleSchema as EligibilityRuleSchema,
    applicantData,
    "applicant"
  );
  const inserted = await insertEvaluation(tx, {
    applicationId: app.id,
    policyVersionId: version.id,
    ruleSchema: version.ruleSchema,
    evaluation,
    dataSnapshot: applicantData,
    isPreliminary: true,
    calculatedByUserId: user.id,
    dataRevision,
    evaluatedAt: now,
    changeKind: "changed_fact",
  });
  return {
    applicationColumns: {
      stopReasonCode: null,
      ...(Object.keys(input.dataPatch).length ? { applicantData } : {}),
    },
    event: {
      message: "أرسل الطرف ما طُلب منه في طلب الاستكمال.",
      metadata: {
        completionRequestId: request.id,
        submittedDocumentIds: staged.map(document => document.id),
        dataPatchKeys: Object.keys(input.dataPatch),
      },
      evaluationId: inserted.id,
      policyVersionId: version.id,
    },
    result: {
      completionRequestId: request.id,
      evaluationId: inserted.id,
      evaluationOutcome: evaluation.outcome,
    },
    dataChanged: REVISION_BUMPED,
  };
};

/** T07: تمديد يدوي معطل افتراضيًا (researcherMayExtend=false). الطلب مشتق من المهلة في الموجّه. */
export const extendCompletionHandler: TransitionHandler<"extend_completion"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  config,
}) => {
  const app = requireApp(locked);
  assertStaffNotParty(actor, app);
  if (!config.completion.researcherMayExtend)
    return stop(
      ["decision_required"],
      "تمديد مهلة الاستكمال غير مسموح في هذا البرنامج. يفعّله إعداد «للباحث تمديد مهلة الاستكمال» في نسخة جديدة.",
      "deadline-extension"
    );
  const rows = await tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.id, input.deadlineId))
    .limit(1)
    .for("update");
  const deadline = rows[0];
  if (!deadline || deadline.applicationId !== app.id)
    throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
  if (deadline.kind !== "completion" || deadline.status !== "open")
    return stop(["invalid_from_state"], "هذه المهلة لم تعد مفتوحة.");
  const newDueAt = new Date(input.newDueAt);
  if (!(newDueAt.getTime() > deadline.dueAt.getTime()) || !(newDueAt.getTime() > now.getTime()))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "الموعد الجديد يجب أن يكون بعد الموعد الحالي وبعد الآن.",
    });
  return {
    deadline: { newDueAt, extensionReason: input.reason },
    event: {
      message: `مُدّدت مهلة الاستكمال. السبب: ${input.reason}`,
      metadata: {
        deadlineId: deadline.id,
        previousDueAt: deadline.dueAt.toISOString(),
        newDueAt: newDueAt.toISOString(),
      },
    },
    result: { deadlineId: deadline.id, newDueAt: newDueAt.toISOString() },
  };
};

/** T10: استئناف طلب مغلق إداريًا: طلب استكمال جديد بمهلة جديدة (من البطاقة)، ويُمسح سبب الإغلاق. لا حد زمني مخترع. */
export const resumeClosedHandler: TransitionHandler<"resume_closed"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  assertStaffNotParty(actor, app);
  const user = humanActor(actor);
  const items = await normalizedItemsFor(tx, app, input.items);
  const itemsAr = completionItemsAr(items);
  const completionRequestId = await openCompletionRequest(tx, {
    applicationId: app.id,
    source: "researcher",
    items,
    applicantInstructions: input.applicantInstructions,
    internalNote: input.reason,
    requestedByUserId: user.id,
  });
  return {
    applicationColumns: {
      closedAt: null,
      closedReasonCode: null,
      stopReasonCode: items.some(item => item.documentType) ? "missing_documents" : "missing_data",
    },
    notificationValues: { itemsAr },
    event: {
      message: `استُؤنف الطلب بعد إغلاقه إداريًا. السبب: ${input.reason}`,
      metadata: {
        completionRequestId,
        itemCodes: items.map(item => item.code),
        reason: input.reason,
      },
    },
    deadline: { startsAt: now },
    result: { completionRequestId, itemsAr },
  };
};

/** أحداث التحقق التي يُحفظ معها تقييم مرحلة المراجعة على dataRevision الحالي: T11 (verify) وT12 (اعتماد الحقائق وإعادة قراءة السياسة). */
export const VERIFICATION_EVENT_TYPES = [
  "verified_data_updated",
  "casework_policy_applied",
] as const;
export const STALE_VERIFICATION_MESSAGE =
  "تغيرت بيانات الطلب أو مرفقاته بعد آخر تحقق (أرسل المتقدم ما طُلب منه أو أُضيف إلى الملف). أعد التحقق أو أعد قراءة السياسة قبل تثبيت قرار نهائي.";

/**
 * القرار النهائي يُبنى على تحقق حديث: آخر تقييم لحدث تحقق (T11 أو T12) على dataRevision الحالي. T06 وT11 والكتّاب غير الانتقاليين
 * يزيدون dataRevision، فبيانات أرسلها المتقدم بعد آخر تحقق تمنع القرار حتى يعيد الباحث التحقق (لا يُقيَّم القرار على verifiedData قديمة).
 * طلب قديم بلا تقييم تحقق مرقّم يُقبل ما دام dataRevision صفرًا (لم يتغير شيء منذ الترحيل). يقابل شرط T20 «تقييم حديث» في مرحلة اللجنة.
 */
export function staleVerificationError(
  appDataRevision: number,
  verifiedDataRevision: number | null
): string | null {
  if (verifiedDataRevision === null) return appDataRevision > 0 ? STALE_VERIFICATION_MESSAGE : null;
  return verifiedDataRevision < appDataRevision ? STALE_VERIFICATION_MESSAGE : null;
}

// ---------------------------------------------------------------------------------------------
// قراءة سياق العبارة للمتقدم (deriveApplicantStatus) من الجداول
// ---------------------------------------------------------------------------------------------

/** hasActiveSuspension من grant_suspensions (activeKey غير فارغ)، فتظهر للمتقدم «حان موعد إعادة التحقق». */
export type ApplicantStatusFacts = {
  openItemsAr: string[];
  dueAt: Date | null;
  appealWindowEndsAt: Date | null;
  decisionResult: DecisionResult | null;
  applicantReasonAr: string | null;
  hasActiveSuspension: boolean;
};

/** انتقالات القرار التي يحمل حدثها applicantReasonAr المعاين (T20 وT21 والقرار المرحلي) مع decisionId. */
export const DECISION_EVENT_TRANSITIONS = [
  "record_decision",
  "record_non_presentation",
  "record_decision_interim",
] as const;

/**
 * سبب القرار المعدّ للمتقدم لكل قرار، من metadata حدث القرار (لا عمود في application_decisions)، بعد safeReason (يُسقط ما فيه حروف
 * لاتينية). هو النص نفسه الذي يصل المتقدم في إشعار القرار وسطر «السبب» في خطه الزمني (applicantEventMessageFor)، فلا يكشف جديدًا.
 */
export function applicantReasonsFromEvents(
  events: ReadonlyArray<{ transitionKey?: string | null; metadata?: unknown }>
): Map<number, string> {
  const reasons = new Map<number, string>();
  for (const event of events) {
    if (
      !event.transitionKey ||
      !(DECISION_EVENT_TRANSITIONS as readonly string[]).includes(event.transitionKey)
    )
      continue;
    const metadata =
      event.metadata && typeof event.metadata === "object"
        ? (event.metadata as Record<string, unknown>)
        : {};
    const reason = safeReason(
      typeof metadata.applicantReasonAr === "string" ? metadata.applicantReasonAr : null
    );
    if (typeof metadata.decisionId === "number" && reason) reasons.set(metadata.decisionId, reason);
  }
  return reasons;
}

/** أسباب القرارات المعدة للمتقدم لعدة طلبات (decisionId ← السبب الآمن). */
export async function loadDecisionApplicantReasons(
  db: Tx,
  applicationIds: readonly number[]
): Promise<Map<number, string>> {
  if (!applicationIds.length) return new Map();
  const events = await db
    .select({
      transitionKey: applicationEvents.transitionKey,
      metadata: applicationEvents.metadata,
    })
    .from(applicationEvents)
    .where(
      and(
        inArray(applicationEvents.applicationId, [...applicationIds]),
        inArray(applicationEvents.transitionKey, [...DECISION_EVENT_TRANSITIONS])
      )
    );
  return applicantReasonsFromEvents(events);
}

/** بنود الاستكمال المفتوحة ومواعيد المهل المفتوحة ونتيجة القرار الحالي لعدة طلبات دفعة واحدة. */
export async function loadApplicantStatusFacts(
  db: Tx,
  rows: ReadonlyArray<{ id: number; currentDecisionId: number | null }>
): Promise<Map<number, ApplicantStatusFacts>> {
  const ids = rows.map(row => row.id);
  const facts = new Map<number, ApplicantStatusFacts>(
    ids.map(id => [
      id,
      {
        openItemsAr: [],
        dueAt: null,
        appealWindowEndsAt: null,
        decisionResult: null,
        applicantReasonAr: null,
        hasActiveSuspension: false,
      },
    ])
  );
  if (!ids.length) return facts;
  const decisionIds = rows
    .map(row => row.currentDecisionId)
    .filter((id): id is number => typeof id === "number");
  const [requests, deadlines, decisions, suspensions, reasons] = await Promise.all([
    db
      .select({ applicationId: completionRequests.applicationId, items: completionRequests.items })
      .from(completionRequests)
      .where(
        and(inArray(completionRequests.applicationId, ids), eq(completionRequests.status, "open"))
      ),
    db
      .select({
        applicationId: applicationDeadlines.applicationId,
        kind: applicationDeadlines.kind,
        dueAt: applicationDeadlines.dueAt,
      })
      .from(applicationDeadlines)
      .where(
        and(
          inArray(applicationDeadlines.applicationId, ids),
          eq(applicationDeadlines.status, "open")
        )
      ),
    decisionIds.length
      ? db
          .select({ id: applicationDecisions.id, result: applicationDecisions.result })
          .from(applicationDecisions)
          .where(inArray(applicationDecisions.id, decisionIds))
      : Promise.resolve([] as Array<{ id: number; result: DecisionResult }>),
    db
      .select({ applicationId: grantSuspensions.applicationId })
      .from(grantSuspensions)
      .where(
        and(inArray(grantSuspensions.applicationId, ids), isNotNull(grantSuspensions.activeKey))
      ),
    decisionIds.length
      ? loadDecisionApplicantReasons(db, ids)
      : Promise.resolve(new Map<number, string>()),
  ]);
  for (const suspension of suspensions) {
    const entry = facts.get(suspension.applicationId);
    if (entry) entry.hasActiveSuspension = true;
  }
  for (const request of requests)
    facts
      .get(request.applicationId)
      ?.openItemsAr.push(
        ...((request.items ?? []) as CompletionItemRecord[])
          .filter(item => !item.fulfilledAt)
          .map(item => item.labelAr)
      );
  for (const deadline of deadlines) {
    const entry = facts.get(deadline.applicationId);
    if (!entry) continue;
    if (deadline.kind === "completion") entry.dueAt = deadline.dueAt;
    if (deadline.kind === "appeal_window") entry.appealWindowEndsAt = deadline.dueAt;
  }
  const resultOf = new Map(decisions.map(decision => [decision.id, decision.result]));
  for (const row of rows) {
    if (row.currentDecisionId === null) continue;
    const entry = facts.get(row.id)!;
    entry.decisionResult = resultOf.get(row.currentDecisionId) ?? null;
    entry.applicantReasonAr = reasons.get(row.currentDecisionId) ?? null;
  }
  return facts;
}
