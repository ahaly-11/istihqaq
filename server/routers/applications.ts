/**
 * موجّه الطلبات. كل إجراء كاتب يمر بالمنفّذ (runTransitions) ببطاقته، ومعالجاتها
 * server/domain/applicationLifecycle.ts؛ فلا يكتب هذا الملف state ولا المحاور. الفحوص هنا قبل المنفّذ «للرفض المبكر» فقط:
 * رسالة واضحة للمتقدم (أخطاء المنفّذ تُخفى عنه برسالة آمنة)، وألا يُرفع ملف لطلب سيُرفض. والسلطة الأخيرة فحوص المنفّذ تحت القفل.
 * القراءة تمر بإسقاط النطاق (shared/workflow/projections.ts): المتقدم والمدخل بقائمة سماح، واللجنة بإسقاطها، والموظف كاملًا.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, getTableColumns, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  applicationDecisions,
  applicationDecisionReopenings,
  applicationDeadlines,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  completionRequests,
  criteriaPolicies,
  criteriaPolicyVersions,
  decisionResultValues,
  grantSuspensions,
  proxyCapacityValues,
  supportApplications,
  supportTypes,
  userNotifications,
  userRoles,
  users,
  type ApplicationDeadline,
  type ApplicationEvent,
  type CompletionRequest,
  type SupportApplication,
} from "../../drizzle/schema";
import { getDb, type DbOrTx } from "../db";
import { putTrackedFiles } from "../storageLedger";
import { sniffFileType } from "../domain/fileSignature";
import { awaitingNewVersionIds } from "../domain/versionSelection";
import { FORBIDDEN_PERMISSION_MESSAGE, permissionProcedure, router } from "../_core/trpc";
import { loadPriorAnswers, type PrefillClaim } from "../domain/priorAnswers";
import type { TrpcContext } from "../_core/context";
import { evaluateEligibility, type EligibilityRuleSchema } from "../rulesEngine";
import {
  applicantDataBoundsIssue,
  completionDataPatchIssue,
  completionReadinessIssue,
  missingApplicantFieldLabels,
  normalizeCompletionItems,
  normalizeCompletionPatch,
  normalizeIntakeData,
  proxyCapacityIssue,
  proxySubmissionIssue,
  validateApplicationAgainstPolicy,
  type CompletionItemInput,
  type CompletionItemRecord,
  type PolicyFieldSchema,
} from "../domain/applicationValidation";
import {
  NO_ACTIVE_POLICY_MESSAGE,
  activePolicyFor,
  decisionStateError,
  extendCompletionHandler,
  finalStateMutationError,
  isFinalApplicationState,
  loadApplicantStatusFacts,
  applicantReasonsFromEvents,
  partyCapacityOf,
  provideCompletionHandler,
  recordVerificationHandler,
  requestCompletionHandler,
  resumeClosedHandler,
  saveDraftHandler,
  startVerificationHandler,
  submitHandler,
  withdrawHandler,
  type ActivePolicy,
  type PreparedDocument,
  type StoredDocument,
} from "../domain/applicationLifecycle";
import {
  applicationPartyConflictError,
  decisionByResearcherError,
} from "../domain/separationOfDuties";
import {
  decisionCardFor,
  latestClosedRoundOf,
  latestCommittedEvaluationOf,
  NO_CLOSED_ROUND_MESSAGE,
  packageById,
  recordDecisionHandler,
  recordMoreInformationHandler,
  recordNonPresentationHandler,
  reopenDecisionWithBenefitsHandler,
  roundVotePolicy,
  type DecisionCardKey,
  type FinalCommitteeResult,
} from "../domain/decisionWorkflow";
import { decisionCodeStatus, pendingAmountDecisionCode } from "../domain/benefitApproval";
import { amountBelowMinimumOf, preVoteScoreOf, presentationGate } from "../rules/v2/gate";
import {
  allowedDecisionResults,
  isScoreMappedPolicy,
  roundOutcomeFor,
} from "@shared/workflow/votePolicy";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import type { DecisionResult as SharedDecisionResult } from "@shared/workflow/legacyState";
import {
  applicationReadScope,
  applicationReadScopesFor,
  committeeVisibleCondition,
  isApplicationParty,
  isStaffReadScope,
  notPartyOf,
  reviewQueueFilter,
  reviewQueueScope,
  type AccessUser,
} from "../domain/applicationAccess";
import { drizzleAuthStore } from "../auth/store";
import { INVALID_PHONE_MESSAGE, normalizeSaudiPhone } from "../auth/phone";
import { bumpDataRevision, lockApplication, runTransitions } from "../workflow/executor";
import { fileDocumentsWhere } from "../workflow/fileDocuments";
import {
  idempotencyActorFor,
  idempotencyKeyInput,
  step,
  workflowError,
  type Tx,
  type TransitionResult,
} from "../workflow/contract";
import { openRoundMemberCaseworkError } from "../domain/deliberation/roundEvents";
import {
  nonPresentationCandidateIds,
  withNonPresentationAccess,
} from "../domain/nonPresentationAccess";
import { hasPermission, permissionsForRoles, STAFF_ROLES } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import {
  APPLICANT_REASON_LATIN_MESSAGE,
  deriveApplicantStatus,
  safeReason,
  type ApplicantStatus,
} from "@shared/workflow/applicantStatus";
import { dedupeKeys, renderNotification } from "@shared/workflow/notificationTemplates";
import { STOP_REASONS, type StopReasonCode } from "@shared/workflow/stopReasons";
import { RESUBMISSION_STATEMENT_MAX, RESUBMISSION_STATEMENT_MIN } from "@shared/workflow/appeals";
import {
  RESUBMISSION_MESSAGES_AR,
  resubmissionEligibility,
  resubmitDraftHandler,
  type ResubmissionContextView,
} from "../domain/resubmission";
import type { TransitionKey } from "@shared/workflow/transitions";
import {
  applicantDetailsProjection,
  applicantListRowProjection,
  committeeDetailsProjection,
  committeeReviewQueueRowProjection,
  proxyListRowProjection,
  staffDocumentsProjection,
  type APPLICANT_APPLICATION_KEYS,
  type APPLICANT_COMPLETION_ITEM_KEYS,
  type APPLICANT_COMPLETION_REQUEST_KEYS,
  type APPLICANT_DEADLINE_KEYS,
  type APPLICANT_DECISION_KEYS,
  type APPLICANT_DOCUMENT_KEYS,
  type APPLICANT_EVALUATION_KEYS,
  type APPLICANT_EVENT_KEYS,
  type APPLICANT_FACTOR_RESULT_KEYS,
  type COMMITTEE_APPLICATION_KEYS,
  type COMMITTEE_DEADLINE_KEYS,
  type COMMITTEE_DECISION_KEYS,
  type COMMITTEE_DOCUMENT_KEYS,
  type COMMITTEE_EVALUATION_KEYS,
  type COMMITTEE_EVENT_KEYS,
  type COMMITTEE_FACTOR_RESULT_KEYS,
  type COMMITTEE_QUEUE_ROW_KEYS,
  type COMMITTEE_REOPENING_KEYS,
} from "@shared/workflow/projections";

/** حدود الحجم والعمق في zod نفسه: حد الجسم 50mb لا يسمح ببيانات متقدم بلا سقف. */
const boundedRecord = z.record(z.string().max(96), z.unknown()).superRefine((value, ctx) => {
  const issue = applicantDataBoundsIssue(value);
  if (issue) ctx.addIssue({ code: "custom", message: issue });
});
const jsonValue = boundedRecord;
const documentTypeInput = z.string().trim().min(1).max(64);
export const maxSubmittedDocuments = 10;
const MAX_FILE_BYTES = 7 * 1024 * 1024;
const mimeTypeInput = z.enum(["application/pdf", "image/jpeg", "image/png"]);

/** documentInput وSubmittedDocument وprepareDocuments وstoreDocuments مصدّرة لمرفقات الاعتراض (appeals.ts) دون نسخها، فتغييرها يغيّر سلوك الموجّهين معًا. */
export const documentInput = z.object({
  documentType: documentTypeInput,
  filename: z.string().trim().min(1).max(255),
  mimeType: mimeTypeInput,
  base64: z.string().min(16),
});
const submittedDocumentsInput = z
  .array(documentInput)
  .min(1)
  .max(
    maxSubmittedDocuments,
    `الحد الأعلى للمرفقات في الطلب الواحد ${maxSubmittedDocuments} مرفقات.`
  );
export type SubmittedDocument = z.infer<typeof documentInput>;

const completionItemInput = z.object({
  code: z.string().trim().min(1).max(64),
  documentType: documentTypeInput.optional(),
  factKey: z.string().trim().min(1).max(96).optional(),
  labelAr: z.string().trim().min(2).max(120).optional(),
  howToSubmitAr: z.string().trim().min(2).max(300).optional(),
});
const completionItemsInput = z.array(completionItemInput).min(1).max(20);
/**
 * دفعة الاستكمال: قيم بسيطة وحدها: المركّب (مصفوفة أو كائن) يُرفض في zod برسالة عربية، فلا تتسع عقدة الانتقال T06 له ولا يتجاوز
 * الحد. حقول الاختيار المتعدد والصفوف تُعدَّل من «أعد التقديم» أو المسودة (saveDraft) وهي تحفظ المركّب كاملًا.
 */
const dataPatchInput = z
  .record(
    z.string().max(96),
    z.union([z.string().max(500), z.number(), z.boolean(), z.null()], {
      error:
        "دفعة الاستكمال تقبل قيمًا بسيطة (نص أو رقم أو نعم/لا) فقط. عدّل الأسئلة المركّبة من صفحة إعادة التقديم.",
    })
  )
  .superRefine((value, ctx) => {
    const issue = applicantDataBoundsIssue(value);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });
/** ادعاء التعبئة المسبقة من العميل (محدود)؛ الخادم يتحقق منه ويقرر المصدر، فلا يقبل «typed» ولا «proxy_typed» من العميل. */
const prefillClaimsInput = z
  .array(
    z
      .object({
        fieldId: z.string().trim().min(1).max(96),
        sourceApplicationId: z.number().int().positive(),
      })
      .strict()
  )
  .max(60)
  .optional();
const withClaims = (claims: PrefillClaim[] | undefined) =>
  claims?.length ? { prefillClaims: claims } : {};
const proxyDraftInput = z.object({
  beneficiaryPhone: z.string().trim().min(1).max(32),
  beneficiaryName: z.string().trim().min(2).max(120),
  capacity: z.enum(proxyCapacityValues),
  capacityNote: z.string().trim().max(500).optional(),
});

export const APPLICATION_ACCESS_DENIED_MESSAGE = "لا تملك صلاحية الوصول إلى هذا الطلب.";
/** رسالة موحدة لا تكشف هل الرقم لموظف أو لحساب معطل. */
export const PROXY_BENEFICIARY_REFUSED_MESSAGE =
  "لا يمكن تقديم طلب بالنيابة على رقم الجوال هذا. تحقق من رقم جوال المستفيد، أو اطلب منه التقديم بنفسه.";
/** المتقدم لا يرفع مرفقًا خارج طلب استكمال: الرفع الحر لا يعيد التقييم ولا يصل إلى الباحث (uploadDocument). */
export const PARTY_UPLOAD_REDIRECT_MESSAGE =
  "تُرسل المستندات المطلوبة من زر «أرسل المطلوب» في صفحة الطلب حين نطلبها منك، حتى تصل إلى الباحث ويُعاد تقييم طلبك بها.";
export const RESUME_ALREADY_REQUESTED_MESSAGE =
  "أرسلنا طلب الاستئناف إلى فريق الدراسة. يمكنك إعادة الطلب بعد 24 ساعة إن لم يصلك رد.";

// ── أدوات ──

const forbidden = (message = APPLICATION_ACCESS_DENIED_MESSAGE) =>
  new TRPCError({ code: "FORBIDDEN", message });
const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

async function loadApplication(applicationId: number) {
  const db = await requiredDb();
  const app = await db
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1);
  if (!app[0]) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
  return { db, application: app[0] };
}

/** يحمل الطلب ويحدد نطاق قراءته لهذا المستخدم (applicationAccess)؛ خارج النطاق FORBIDDEN. امتداد T21 للرئيس محسوب. */
async function readableApplication(applicationId: number, user: AccessUser) {
  const loaded = await loadApplication(applicationId);
  const scope = applicationReadScope(
    user,
    await withNonPresentationAccess(loaded.db, user, loaded.application)
  );
  if (!scope) throw forbidden();
  return { ...loaded, scope };
}

/** الطرف وحده (صاحب الطلب أو من أدخله بالنيابة) بالصلاحية التي تمنح صفته؛ وإلا FORBIDDEN بلا كشف لوجود الطلب. */
function assertPartyOf(user: AccessUser, application: SupportApplication) {
  const capacity = partyCapacityOf(user, application);
  if (!capacity) throw forbidden();
  return capacity;
}

/** القاعدة 1 للموظف برسالتها، قبل المنفّذ (والمنفّذ يعيد فحصها بـ SOD_CHECKS). */
function assertStaffNotParty(user: AccessUser, application: SupportApplication) {
  const conflict = applicationPartyConflictError(user.id, application);
  if (conflict) throw forbidden(conflict);
}

const lastResult = <K extends TransitionKey>(results: TransitionResult[]) =>
  results[results.length - 1] as TransitionResult<K>;

/**
 * إن سبق تنفيذ المفتاح نفسه لهذا الفاعل، تُعاد الخطوات نفسها التي نُفذت (من metadata.replay)، فيعيد المنفّذ النتيجة المحفوظة
 * بدل أن ترفضها فحوص الرفض المبكر هنا (الطلب تغيّر بعد الضغطة الأولى). null إن لم يُنفَّذ بعد.
 */
async function priorStepKeys(
  db: Tx,
  ctx: TrpcContext,
  idempotencyKey: string | undefined
): Promise<TransitionKey[] | null> {
  if (!idempotencyKey) return null;
  const rows = await db
    .select({ metadata: applicationEvents.metadata })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.idempotencyActor, idempotencyActorFor(ctx)),
        eq(applicationEvents.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  if (!rows[0]) return null;
  const steps =
    (rows[0].metadata as { replay?: { steps?: Array<{ key: TransitionKey }> } } | null)?.replay
      ?.steps ?? [];
  return steps.map(item => item.key);
}

/** مفاتيح دفعة الاستكمال كما سجّلها حدث الخطوة المنفّذة بمفتاح منع التكرار نفسه، أو null إن لم يُنفَّذ. */
async function priorDataPatchKeys(
  db: Tx,
  ctx: TrpcContext,
  idempotencyKey: string | undefined
): Promise<string[] | null> {
  if (!idempotencyKey) return null;
  const rows = await db
    .select({ metadata: applicationEvents.metadata })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.idempotencyActor, idempotencyActorFor(ctx)),
        eq(applicationEvents.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  const keys = (rows[0]?.metadata as { dataPatchKeys?: unknown } | null | undefined)?.dataPatchKeys;
  return Array.isArray(keys) && keys.every(key => typeof key === "string")
    ? (keys as string[])
    : null;
}

export const UNRECOGNIZED_FILE_MESSAGE =
  "هذا الملف ليس مستندًا ولا صورة بصيغة مقبولة. ارفع الملف الأصلي من جهازك.";
/** يفك base64 ويحسب البصمة، ويرفض ما فوق 7 ميغابايت وما ليس PDF أو صورة قبل أي رفع. النوع من المحتوى لا مما يعلنه العميل. */
export function prepareDocuments(documents: readonly SubmittedDocument[]) {
  return documents.map(document => {
    const bytes = Buffer.from(document.base64.replace(/^data:[^;]+;base64,/, ""), "base64");
    // الاسم بين «» كما في entryChecks: الواجهة تُسقط الاسم اللاتيني المقتبس وتعرض بقية الرسالة.
    if (bytes.length > MAX_FILE_BYTES)
      throw new TRPCError({
        code: "PAYLOAD_TOO_LARGE",
        message: `حجم المرفق «${document.filename}» يتجاوز 7 ميغابايت.`,
      });
    const mimeType = sniffFileType(bytes);
    // عربية خالصة بلا اسم الملف: الواجهة لا تعرض رسالة فيها حرف لاتيني (CompleteApplication.tsx uploadErrorMessage).
    if (!mimeType) throw badRequest(UNRECOGNIZED_FILE_MESSAGE);
    const meta: PreparedDocument = {
      documentType: document.documentType,
      filename: document.filename,
      mimeType,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    return { meta, bytes };
  });
}

const cleanFilename = (filename: string) => filename.replace(/[^\w.\-؀-ۿ]/g, "_");
/** مجلد واحد لمفتاح منع التكرار نفسه. اسم كل ملف يحمل لاحقة عشوائية، وما لا يُربط بمستند تحذفه مهمة cleanup_orphan_uploads. */
function storageFolder(actorUserId: number, idempotencyKey: string | undefined) {
  return `support-applications/u${actorUserId}/${idempotencyKey ?? `${Date.now()}-${nanoid(8)}`}`;
}
export async function storeDocuments(
  db: DbOrTx,
  actorUserId: number,
  idempotencyKey: string | undefined,
  prepared: ReturnType<typeof prepareDocuments>
): Promise<StoredDocument[]> {
  const folder = storageFolder(actorUserId, idempotencyKey);
  const stored = await putTrackedFiles(
    db,
    actorUserId,
    prepared.map(({ meta, bytes }, index) => ({
      relKey: `${folder}/${index}-${meta.sha256.slice(0, 16)}-${cleanFilename(meta.filename)}`,
      bytes,
      contentType: meta.mimeType,
    }))
  );
  return prepared.map(({ meta }, index) => ({
    ...meta,
    storageKey: stored[index].key,
    storageUrl: stored[index].url,
  }));
}

async function requireActivePolicy(db: Tx, supportTypeId: number): Promise<ActivePolicy> {
  const policy = await activePolicyFor(db, supportTypeId);
  if (!policy) throw badRequest(NO_ACTIVE_POLICY_MESSAGE);
  return policy;
}

/** الرفض المبكر للتقديم برسالة المتقدم الواضحة (ما يفحصه validate_against_policy ومعالج T02 تحت القفل). */
function assertSubmittable(
  policy: ActivePolicy,
  applicantData: Record<string, unknown>,
  documentTypes: string[]
) {
  const schema = policy.version.fieldSchema as PolicyFieldSchema;
  const validation = validateApplicationAgainstPolicy(applicantData, documentTypes, schema);
  if (!validation.valid) throw badRequest(validation.message);
  const evaluation = evaluateEligibility(
    policy.version.ruleSchema as EligibilityRuleSchema,
    applicantData,
    "applicant"
  );
  if (
    evaluation.outcome === "incomplete" &&
    evaluation.factors.some(factor => factor.status === "missing")
  ) {
    const missing = missingApplicantFieldLabels(schema, applicantData);
    const labels = missing.length
      ? missing
      : evaluation.factors
          .filter(factor => factor.status === "missing")
          .map(factor => factor.label);
    throw badRequest(`أكمل «${labels.join("» و«")}» لأن المعيار النشط يحتاجه لقراءة طلبك.`);
  }
}

/** تطبيع بيانات المتقدم على نسخة المعيار قبل أي كتابة؛ يرفض بـ BAD_REQUEST برسالة عربية. */
function intakeData(
  policy: ActivePolicy,
  applicantData: Record<string, unknown>,
  mode: "submit" | "draft"
) {
  const result = normalizeIntakeData(
    { fieldSchema: policy.version.fieldSchema, ruleSchema: policy.version.ruleSchema },
    applicantData,
    mode
  );
  if (!result.ok) throw badRequest(result.message);
  return result.data;
}

/** المستفيد في التقديم بالنيابة: حساب متقدم برقم جواله (يُنشأ إن لم يوجد)، لا موظف ولا معطل ولا المدخل نفسه. */
async function resolveBeneficiary(
  actorUserId: number,
  input: { beneficiaryPhone: string; beneficiaryName: string }
) {
  const phone = normalizeSaudiPhone(input.beneficiaryPhone);
  if (!phone) throw badRequest(INVALID_PHONE_MESSAGE);
  const refused = (user: { id: number; role: string; disabledAt?: Date | null }) =>
    user.role !== "applicant" || Boolean(user.disabledAt) || user.id === actorUserId;
  const existing = await drizzleAuthStore.findUserByPhone(phone);
  if (existing && refused(existing)) throw badRequest(PROXY_BENEFICIARY_REFUSED_MESSAGE);
  return { phone, existing, refused };
}
async function ensureBeneficiary(
  actorUserId: number,
  input: { beneficiaryPhone: string; beneficiaryName: string }
) {
  const { phone, existing, refused } = await resolveBeneficiary(actorUserId, input);
  const name = input.beneficiaryName
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120);
  const beneficiary =
    existing ??
    (await drizzleAuthStore.createApplicant({
      openId: `usr_${nanoid()}`,
      phone,
      name: name || null,
      now: new Date(),
    }));
  // createApplicant يعيد الحساب الموجود إن سبقه طلب متزامن بالرقم نفسه، فيُعاد الفحص.
  if (refused(beneficiary)) throw badRequest(PROXY_BENEFICIARY_REFUSED_MESSAGE);
  return { beneficiary, created: !existing };
}

/** بنود الاستكمال من قائمة معرّفة في نسخة الطلب (يُمرَّر الناتج في مدخل الخطوة كاملًا بالاسم وطريقة التقديم). */
async function normalizeItemsFor(
  db: Tx,
  application: SupportApplication,
  items: readonly CompletionItemInput[]
): Promise<CompletionItemRecord[]> {
  const versions = application.selectedPolicyVersionId
    ? await db
        .select({ fieldSchema: criteriaPolicyVersions.fieldSchema })
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, application.selectedPolicyVersionId))
        .limit(1)
    : [];
  const normalized = normalizeCompletionItems(
    (versions[0]?.fieldSchema ?? {}) as PolicyFieldSchema,
    items
  );
  if (!normalized.ok) throw badRequest(normalized.message);
  return normalized.items;
}

// ── القراءة والإسقاط ──

/** آخر أربعة أرقام من الجوال فقط، أو null إن لم يوجد. */
export function phoneLast4(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** العبارة المشتقة لكل طلب (deriveApplicantStatus) من المحاور وحقائق الجداول. */
async function applicantStatusesFor(
  db: Tx,
  rows: readonly SupportApplication[]
): Promise<Map<number, ApplicantStatus>> {
  const facts = await loadApplicantStatusFacts(db, rows);
  const now = new Date();
  // الطلبات التي تنتظر النسخة الجديدة من البرنامج (أو تنتقل إليها) تحمل عبارة الانتظار.
  const awaitingNewVersion = await awaitingNewVersionIds(db, rows, now);
  return new Map(
    rows.map(row => {
      const fact = facts.get(row.id)!;
      // رقم المرجع نفسه كما في إشعارات المنفّذ وworkflow.timeline: هو مرجع الطرف لطلبه.
      return [
        row.id,
        deriveApplicantStatus(axesFromRow(row), {
          applicationId: row.id,
          referenceLabel: row.referenceCode,
          openCompletionItemsAr: fact.openItemsAr,
          dueAt: fact.dueAt,
          decisionResult: fact.decisionResult,
          applicantReasonAr: fact.applicantReasonAr,
          appealWindowEndsAt: fact.appealWindowEndsAt,
          hasActiveSuspension: fact.hasActiveSuspension,
          stopReasonCode: row.stopReasonCode,
          awaitingNewProgramVersion: awaitingNewVersion.has(row.id),
          now,
        }),
      ];
    })
  );
}

/**
 * رقم المرجع الفعلي يُعرض (داخل <bdi dir="ltr"> في الواجهة) بدل العبارة الثابتة، فهو
 * مرجع الطرف لطلبه ومرشح «مرجع الطلب» في مركز التدقيق، وحالة المتقدم وإشعاراته تستعمله أصلًا. والقوائم مقيدة بنطاق القارئ، فلا يصل إلى المتقدم
 * رقم طلب غيره. ويبقى إخفاء النصوص اللاتينية الأخرى (arabicSafeText) كما هو.
 */
const labelled = <T extends { referenceCode: string }>(row: T): T => row;

/** صفحة قائمة المراجعة، ومؤشرها «updatedAt بالملّي ثانية:id» كمؤشر workflow.queue. */
export const REVIEW_QUEUE_PAGE_SIZE = 30;
const reviewQueueCursorInput = z.string().regex(/^\d{1,15}:\d{1,10}$/, "مؤشر القائمة غير صالح.");
const reviewQueueAfter = (cursor: string | undefined) => {
  if (!cursor) return undefined;
  const [ms, id] = cursor.split(":").map(Number);
  const at = new Date(ms);
  return or(
    lt(supportApplications.updatedAt, at),
    and(eq(supportApplications.updatedAt, at), lt(supportApplications.id, id))
  );
};
/** صف القائمة بلا أعمدة JSON والنص الطويل (الإجابات والموثّق ومصادرها وبيان إعادة التقديم): لا تعرضها القائمة، وتثقل كل صفحة. */
const {
  applicantData: _applicantData,
  verifiedData: _verifiedData,
  answerProvenance: _answerProvenance,
  resubmissionStatement: _resubmissionStatement,
  ...REVIEW_QUEUE_COLUMNS
} = getTableColumns(supportApplications);

/**
 * أنواع الإسقاط: دوال shared/workflow/projections.ts تنسخ المفاتيح المسموحة وحدها (قائمة سماح)، فالنتيجة Pick دقيق للصف الأصلي.
 * تُعلن هنا بأنواع الأعمدة نفسها حتى تقرأها الواجهة بأنواعها لا unknown؛ ولا تُضاف مفاتيح غير ما تعيده الدوال.
 */
type Keys<T extends readonly string[]> = T[number];
type Projected<T, K extends string> = Pick<T, Extract<K, keyof T>>;
type DocumentRow = typeof applicationDocuments.$inferSelect;
type EvaluationRow = typeof applicationEvaluations.$inferSelect;
type DecisionRow = typeof applicationDecisions.$inferSelect;
type ReopeningRow = typeof applicationDecisionReopenings.$inferSelect;
type FactorResultRow = ReturnType<typeof evaluateEligibility>["factors"][number];
type EnrichedApplication = SupportApplication & { supportTypeName: string };
type ApplicantApplicationRow = Projected<
  EnrichedApplication,
  Keys<typeof APPLICANT_APPLICATION_KEYS>
>;
type ApplicantListRow = {
  application: ApplicantApplicationRow;
  supportTypeName: string;
  applicantStatus: ApplicantStatus;
};
type ProxyListRow = ApplicantListRow & {
  beneficiary: { name: string | null; phoneLast4: string | null } | null;
};
type CommitteeQueueRow = {
  application: Projected<SupportApplication, Keys<typeof COMMITTEE_QUEUE_ROW_KEYS>>;
  supportTypeName: string;
};
type ApplicantDetails = {
  application: ApplicantApplicationRow;
  applicantStatus: ApplicantStatus;
  events: Projected<ApplicationEvent, Keys<typeof APPLICANT_EVENT_KEYS>>[];
  documents: Array<
    Projected<DocumentRow, Keys<typeof APPLICANT_DOCUMENT_KEYS>> & { downloadPath?: string }
  >;
  completionRequests: Array<
    Omit<Projected<CompletionRequest, Keys<typeof APPLICANT_COMPLETION_REQUEST_KEYS>>, "items"> & {
      items: Array<Projected<CompletionItemRecord, Keys<typeof APPLICANT_COMPLETION_ITEM_KEYS>>>;
    }
  >;
  deadlines: Projected<ApplicationDeadline, Keys<typeof APPLICANT_DEADLINE_KEYS>>[];
  evaluations: Array<
    Omit<Projected<EvaluationRow, Keys<typeof APPLICANT_EVALUATION_KEYS>>, "factorResults"> & {
      factorResults: Array<Projected<FactorResultRow, Keys<typeof APPLICANT_FACTOR_RESULT_KEYS>>>;
    }
  >;
  decisions: Projected<DecisionRow, Keys<typeof APPLICANT_DECISION_KEYS>>[];
  reopenings: never[];
};
type CommitteeDetails = {
  application: Projected<EnrichedApplication, Keys<typeof COMMITTEE_APPLICATION_KEYS>>;
  documents: Projected<DocumentRow, Keys<typeof COMMITTEE_DOCUMENT_KEYS>>[];
  evaluations: Array<
    Omit<Projected<EvaluationRow, Keys<typeof COMMITTEE_EVALUATION_KEYS>>, "factorResults"> & {
      factorResults: Array<Projected<FactorResultRow, Keys<typeof COMMITTEE_FACTOR_RESULT_KEYS>>>;
    }
  >;
  decisions: Projected<DecisionRow, Keys<typeof COMMITTEE_DECISION_KEYS>>[];
  events: Projected<ApplicationEvent, Keys<typeof COMMITTEE_EVENT_KEYS>>[];
  reopenings: Projected<ReopeningRow, Keys<typeof COMMITTEE_REOPENING_KEYS>>[];
  deadlines: Projected<ApplicationDeadline, Keys<typeof COMMITTEE_DEADLINE_KEYS>>[];
};

export const applicationsRouter = router({
  /** طلبات المتقدم بإسقاط المتقدم (قائمة سماح) والعبارة المشتقة، لا الصف الخام. المسودات أولًا. */
  mine: permissionProcedure("application.read.own").query(async ({ ctx }) => {
    const db = await requiredDb();
    const rows = await db
      .select({ application: supportApplications, supportTypeName: supportTypes.name })
      .from(supportApplications)
      .innerJoin(supportTypes, eq(supportApplications.supportTypeId, supportTypes.id))
      .where(eq(supportApplications.applicantUserId, ctx.user.id))
      .orderBy(desc(supportApplications.updatedAt), desc(supportApplications.id));
    const own = rows.filter(row => row.application.applicantUserId === ctx.user.id);
    const statuses = await applicantStatusesFor(
      db,
      own.map(row => row.application)
    );
    const drafts = own.filter(row => row.application.requestStatus === "draft");
    const rest = own.filter(row => row.application.requestStatus !== "draft");
    return [...drafts, ...rest].map(
      row =>
        applicantListRowProjection({
          application: labelled({ ...row.application, supportTypeName: row.supportTypeName }),
          supportTypeName: row.supportTypeName,
          applicantStatus: statuses.get(row.application.id)!,
        }) as unknown as ApplicantListRow
    );
  }),

  /**
   * ما أدخله مدخل الطلب بالنيابة فقط (سجل لما أدخله)، بإسقاط المتقدم. يُرفق اسم المستفيد وآخر أربعة أرقام
   * من جواله فقط (أدخلهما مدخل الطلب بنفسه، فهما الحد الأدنى اللازم ليميّز طلبات مستفيديه بعضها من بعض).
   */
  submittedByMe: permissionProcedure("application.read.submitted").query(async ({ ctx }) => {
    const db = await requiredDb();
    const rows = await db
      .select({
        application: supportApplications,
        supportTypeName: supportTypes.name,
        beneficiaryName: users.name,
        beneficiaryPhone: users.phone,
      })
      .from(supportApplications)
      .innerJoin(supportTypes, eq(supportApplications.supportTypeId, supportTypes.id))
      .innerJoin(users, eq(users.id, supportApplications.applicantUserId))
      .where(eq(supportApplications.submittedByUserId, ctx.user.id))
      .orderBy(desc(supportApplications.updatedAt), desc(supportApplications.id));
    const mine = rows.filter(row => row.application.submittedByUserId === ctx.user.id);
    const statuses = await applicantStatusesFor(
      db,
      mine.map(row => row.application)
    );
    return mine.map(
      row =>
        proxyListRowProjection({
          application: labelled({ ...row.application, supportTypeName: row.supportTypeName }),
          supportTypeName: row.supportTypeName,
          applicantStatus: statuses.get(row.application.id)!,
          beneficiary: {
            name: row.beneficiaryName ?? null,
            phoneLast4: phoneLast4(row.beneficiaryPhone),
          },
        }) as unknown as ProxyListRow
    );
  }),

  /**
   * قائمة المراجعة: الباحث وصاحب الاعتماد والمدقق لكل الطلبات، واللجنة لما أُحيل إليها أو قُرر فيه بصفوف مختزلة (في مرحلة اللجنة).
   * صفحات من REVIEW_QUEUE_PAGE_SIZE بمؤشر «updatedAt:id» كطابور التبويبات (workflow.queue)، وصفوف بلا أعمدة JSON الثقيلة، فلا تبطؤ
   * الشاشة مع نمو الطلبات. وفحص مرشحي T21 وصفوف سجل الوصول للصفحة المعروضة وحدها لا لكل الطلبات.
   */
  reviewQueue: permissionProcedure(
    "application.read.casework",
    "application.read.committee",
    "application.read.all"
  )
    .input(z.object({ cursor: reviewQueueCursorInput.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const scope = reviewQueueScope(ctx.user);
      if (!scope) throw forbidden();
      const visibleTo = reviewQueueFilter(scope, ctx.user);
      const db = await requiredDb();
      const rows = await db
        .select({ application: REVIEW_QUEUE_COLUMNS, supportTypeName: supportTypes.name })
        .from(supportApplications)
        .innerJoin(supportTypes, eq(supportApplications.supportTypeId, supportTypes.id))
        .where(
          and(
            notPartyOf(ctx.user.id),
            visibleTo ? committeeVisibleCondition(ctx.user) : undefined,
            reviewQueueAfter(input?.cursor)
          )
        )
        .orderBy(desc(supportApplications.updatedAt), desc(supportApplications.id))
        .limit(REVIEW_QUEUE_PAGE_SIZE + 1);
      const page = rows.slice(0, REVIEW_QUEUE_PAGE_SIZE);
      const last = page[page.length - 1];
      const nextCursor =
        rows.length > REVIEW_QUEUE_PAGE_SIZE && last
          ? `${last.application.updatedAt.getTime()}:${last.application.id}`
          : null;
      // الاستعلام يضم مرشحي T21 على المحاور، ويُضيَّقون هنا إلى ما لا يبلغ حد العرض على تقييم حديث ولرئيس بعضوية رئاسة سارية.
      const t21 = visibleTo
        ? await nonPresentationCandidateIds(
            db,
            ctx.user,
            page.map(row => row.application)
          )
        : new Set<number>();
      // تصفية ثانية في الذاكرة: لا تعتمد حزمة اللجنة على صحة الاستعلام وحده، ولا يظهر للطرف طلبه في طابور الموظفين.
      const visible = page.filter(
        row =>
          (!visibleTo ||
            visibleTo({
              ...row.application,
              nonPresentationCandidate: t21.has(row.application.id),
            })) &&
          !isApplicationParty(ctx.user.id, row.application)
      );
      if (scope === "committee")
        return {
          items: visible.map(
            row =>
              committeeReviewQueueRowProjection({
                application: labelled(row.application),
                supportTypeName: row.supportTypeName,
              }) as unknown as CommitteeQueueRow
          ),
          nextCursor,
        };
      return {
        items: visible.map(row => ({
          application: labelled(row.application),
          supportTypeName: row.supportTypeName,
        })),
        nextCursor,
      };
    }),

  /**
   * تفاصيل الطلب بإسقاط النطاق: المتقدم والمدخل بقائمة السماح (العبارة، والبنود المفتوحة بلا الملاحظة الداخلية، والموعد
   * والأحداث المسموحة برسالتها الآمنة، ومرفقات المتقدم بلا مسار التخزين)، واللجنة بإسقاطها، والموظف كاملًا ومعه العبارة والمهل.
   */
  details: permissionProcedure(
    "application.read.own",
    "application.read.submitted",
    "application.read.casework",
    "application.read.committee",
    "application.read.all"
  )
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const { db, application, scope } = await readableApplication(input.applicationId, ctx.user);
      const [type, statuses] = await Promise.all([
        db
          .select({ name: supportTypes.name })
          .from(supportTypes)
          .where(eq(supportTypes.id, application.supportTypeId))
          .limit(1),
        applicantStatusesFor(db, [application]),
      ]);
      const enriched = labelled({
        ...application,
        supportTypeName: type[0]?.name ?? "نوع دعم محفوظ",
      });
      const applicantStatus = statuses.get(application.id)!;
      // (ملف الطلب): الموظف واللجنة يقرآن مرفقات الملف وحدها (fileDocumentsWhere)، فلا يظهر مرفق اعتراض لم
      // يُقبل في صفحة الموظف ولا يُرسل في documentChecks لـ T11 (الذي يقبل مرفقات الملف وحدها). المتقدم والمدخل يريان ما رفعاه.
      const fileOnly = scope === "committee" || isStaffReadScope(scope);
      const [documents, evaluations, decisions, events, reopenings, requests, deadlines] =
        await Promise.all([
          db
            .select()
            .from(applicationDocuments)
            .where(
              fileOnly
                ? fileDocumentsWhere(application.id)
                : eq(applicationDocuments.applicationId, application.id)
            )
            .orderBy(desc(applicationDocuments.createdAt), desc(applicationDocuments.id)),
          db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.applicationId, application.id))
            .orderBy(desc(applicationEvaluations.createdAt), desc(applicationEvaluations.id)),
          db
            .select()
            .from(applicationDecisions)
            .where(eq(applicationDecisions.applicationId, application.id))
            .orderBy(desc(applicationDecisions.decidedAt), desc(applicationDecisions.id)),
          db
            .select()
            .from(applicationEvents)
            .where(eq(applicationEvents.applicationId, application.id))
            .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id)),
          db
            .select()
            .from(applicationDecisionReopenings)
            .where(eq(applicationDecisionReopenings.applicationId, application.id))
            .orderBy(
              desc(applicationDecisionReopenings.openedAt),
              desc(applicationDecisionReopenings.id)
            ),
          db
            .select()
            .from(completionRequests)
            .where(eq(completionRequests.applicationId, application.id))
            .orderBy(desc(completionRequests.id)),
          db
            .select()
            .from(applicationDeadlines)
            .where(eq(applicationDeadlines.applicationId, application.id))
            .orderBy(desc(applicationDeadlines.id)),
        ]);
      if (scope === "committee")
        return committeeDetailsProjection({
          application: enriched,
          documents,
          evaluations,
          decisions,
          events,
          reopenings,
          deadlines,
        }) as unknown as CommitteeDetails;
      if (!isStaffReadScope(scope)) {
        // سبب كل قرار المعدّ للمتقدم (الآمن) لبطاقة «نتيجة القرار» وصفحة الاعتراض؛ هو نفسه في إشعاره وخطه الزمني.
        const reasons = applicantReasonsFromEvents(events);
        const withReasons = decisions.map(decision => ({
          ...decision,
          applicantReasonAr: reasons.get(decision.id) ?? null,
        }));
        return applicantDetailsProjection({
          application: enriched,
          applicantStatus,
          documents,
          evaluations,
          decisions: withReasons,
          events,
          reopenings,
          completionRequests: requests,
          deadlines,
          viewerUserId: ctx.user.id,
        }) as unknown as ApplicantDetails;
      }
      // المرحلي لم يُرسل بعد، فلا يراه الموظف ولا يدخل الملف.
      return {
        application: enriched,
        applicantStatus,
        documents: staffDocumentsProjection(documents),
        evaluations,
        decisions,
        events,
        reopenings,
        completionRequests: requests,
        deadlines,
      };
    }),

  // ── الإجابات السابقة ──

  /**
   * الإجابات السابقة المقترحة للتعبئة (قراءة فقط). الذاتي: طلباتي التي لم يدخلها غيري. النيابة (beneficiaryPhone): ما أدخلتُه أنا لهذا
   * المستفيد وحده، فلا يبلغني سجله الذاتي ولا ما أدخله مدخل آخر. المصدر applicantData المقدَّم فقط، والبطاقة المصرَّحة بالتعبئة وحدها، والمنتهية تُهمل.
   */
  priorAnswers: permissionProcedure("application.submit", "application.submitOnBehalf")
    .input(
      z
        .object({
          supportTypeId: z.number().int().positive().optional(),
          versionId: z.number().int().positive().optional(),
          beneficiaryPhone: z.string().trim().min(1).max(32).optional(),
        })
        .refine(value => (value.supportTypeId === undefined) !== (value.versionId === undefined), {
          message: "حدّد نوع الدعم أو نسخة المعيار.",
        })
    )
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      let supportTypeId = input.supportTypeId;
      if (supportTypeId === undefined) {
        const rows = await db
          .select({ supportTypeId: criteriaPolicies.supportTypeId })
          .from(criteriaPolicyVersions)
          .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
          .where(eq(criteriaPolicyVersions.id, input.versionId!))
          .limit(1);
        if (!rows[0]) throw badRequest(NO_ACTIVE_POLICY_MESSAGE);
        supportTypeId = rows[0].supportTypeId;
      }
      const policy = await requireActivePolicy(db, supportTypeId);
      if (input.versionId !== undefined && policy.version.id !== input.versionId)
        throw badRequest(NO_ACTIVE_POLICY_MESSAGE);
      const now = new Date();
      if (input.beneficiaryPhone === undefined) {
        if (!hasPermission(ctx.user, "application.submit"))
          throw new TRPCError({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
        return loadPriorAnswers(
          db,
          { kind: "own", userId: ctx.user.id },
          policy.version.fieldSchema as PolicyFieldSchema,
          now
        );
      }
      if (!hasPermission(ctx.user, "application.submitOnBehalf"))
        throw new TRPCError({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
      const { existing } = await resolveBeneficiary(ctx.user.id, {
        beneficiaryPhone: input.beneficiaryPhone,
        beneficiaryName: "",
      });
      if (!existing) return [];
      return loadPriorAnswers(
        db,
        { kind: "proxy", proxyUserId: ctx.user.id, beneficiaryUserId: existing.id },
        policy.version.fieldSchema as PolicyFieldSchema,
        now
      );
    }),

  // ── التقديم (T01 ثم T02) ──

  /** التقديم الذاتي: save_draft ثم submit في معاملة واحدة. الواجهة ترسل المفتاح دائمًا، فالضغطة المزدوجة لا تنشئ طلبين. */
  submit: permissionProcedure("application.submit")
    .input(
      z.object({
        supportTypeId: z.number().int().positive(),
        applicantData: jsonValue,
        documents: submittedDocumentsInput,
        prefillClaims: prefillClaimsInput,
        idempotencyKey: idempotencyKeyInput.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const policy = await requireActivePolicy(db, input.supportTypeId);
      const applicantData = intakeData(policy, input.applicantData, "submit");
      assertSubmittable(
        policy,
        applicantData,
        input.documents.map(document => document.documentType)
      );
      const prepared = prepareDocuments(input.documents);
      const stored = await storeDocuments(db, ctx.user.id, input.idempotencyKey, prepared);
      const results = await runTransitions(ctx, {
        applicationId: "new",
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "save_draft",
            { supportTypeId: input.supportTypeId, applicantData, applicantUserId: ctx.user.id },
            saveDraftHandler
          ),
          step(
            "submit",
            { documents: prepared.map(item => item.meta), ...withClaims(input.prefillClaims) },
            submitHandler(stored)
          ),
        ],
      });
      const submitted = lastResult<"submit">(results);
      return { ...submitted.result, axes: submitted.axesAfter };
    }),

  /**
   * التقديم بالنيابة: يثبت المدخل صفته ومستند الصفة، ويُنسب الطلب إلى المستفيد صاحب رقم الجوال
   * (يُنشأ حسابه متقدمًا إن لم يوجد، فيدخل لاحقًا برمز الجوال ويرى طلبه)، ويُحفظ المدخل في submittedByUserId.
   * إشعار المستفيد «قُدّم باسمك» من البطاقة (beneficiary_if_proxy_actor).
   */
  submitOnBehalf: permissionProcedure("application.submitOnBehalf")
    .input(
      z.object({
        beneficiaryPhone: z.string().trim().min(1).max(32),
        beneficiaryName: z.string().trim().min(2).max(120),
        capacity: z.enum(proxyCapacityValues),
        capacityNote: z.string().trim().max(500).optional(),
        supportTypeId: z.number().int().positive(),
        applicantData: jsonValue,
        documents: submittedDocumentsInput,
        prefillClaims: prefillClaimsInput,
        idempotencyKey: idempotencyKeyInput.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const issue = proxySubmissionIssue({
        capacity: input.capacity,
        capacityNote: input.capacityNote,
        documentTypes: input.documents.map(document => document.documentType),
      });
      if (issue) throw badRequest(issue);
      if (!normalizeSaudiPhone(input.beneficiaryPhone)) throw badRequest(INVALID_PHONE_MESSAGE);
      const db = await requiredDb();
      const policy = await requireActivePolicy(db, input.supportTypeId);
      const applicantData = intakeData(policy, input.applicantData, "submit");
      assertSubmittable(
        policy,
        applicantData,
        input.documents.map(document => document.documentType)
      );
      const { beneficiary, created } = await ensureBeneficiary(ctx.user.id, input);
      const capacityNote = input.capacityNote?.trim() ? input.capacityNote.trim() : null;
      const prepared = prepareDocuments(input.documents);
      const stored = await storeDocuments(db, ctx.user.id, input.idempotencyKey, prepared);
      const results = await runTransitions(ctx, {
        applicationId: "new",
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "save_draft",
            {
              supportTypeId: input.supportTypeId,
              applicantData,
              applicantUserId: beneficiary.id,
              proxy: { capacity: input.capacity, capacityNote },
            },
            saveDraftHandler
          ),
          step(
            "submit",
            { documents: prepared.map(item => item.meta), ...withClaims(input.prefillClaims) },
            submitHandler(stored)
          ),
        ],
      });
      const submitted = lastResult<"submit">(results);
      return { ...submitted.result, axes: submitted.axesAfter, beneficiaryCreated: created };
    }),

  /** T01: حفظ المسودة أو تحديثها. لا رفع ملفات في المسودة. المدخل بالنيابة يذكر المستفيد عند إنشاء المسودة. */
  saveDraft: permissionProcedure("application.submit", "application.submitOnBehalf")
    .input(
      z.object({
        applicationId: z.number().int().positive().optional(),
        supportTypeId: z.number().int().positive(),
        applicantData: jsonValue,
        proxy: proxyDraftInput.optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      if (input.applicationId) {
        const { application } = await loadApplication(input.applicationId);
        assertPartyOf(ctx.user, application);
        const applicantData = intakeData(
          await requireActivePolicy(db, input.supportTypeId),
          input.applicantData,
          "draft"
        );
        const results = await runTransitions(ctx, {
          applicationId: application.id,
          idempotencyKey: input.idempotencyKey,
          steps: [
            step(
              "save_draft",
              {
                supportTypeId: input.supportTypeId,
                applicantData,
                applicantUserId: application.applicantUserId,
              },
              saveDraftHandler
            ),
          ],
        });
        const saved = lastResult<"save_draft">(results);
        return { ...saved.result, axes: saved.axesAfter };
      }
      const draftPolicy = await requireActivePolicy(db, input.supportTypeId);
      const applicantData = intakeData(draftPolicy, input.applicantData, "draft");
      let applicantUserId = ctx.user.id;
      let proxy:
        { capacity: (typeof proxyCapacityValues)[number]; capacityNote: string | null } | undefined;
      if (input.proxy) {
        if (!hasPermission(ctx.user, "application.submitOnBehalf")) throw forbidden();
        const issue = proxyCapacityIssue(input.proxy);
        if (issue) throw badRequest(issue);
        const { beneficiary } = await ensureBeneficiary(ctx.user.id, input.proxy);
        applicantUserId = beneficiary.id;
        proxy = {
          capacity: input.proxy.capacity,
          capacityNote: input.proxy.capacityNote?.trim() ? input.proxy.capacityNote.trim() : null,
        };
      } else if (!hasPermission(ctx.user, "application.submit")) {
        throw badRequest("اذكر رقم جوال المستفيد واسمه وصفتك تجاهه لحفظ مسودة بالنيابة عنه.");
      }
      const results = await runTransitions(ctx, {
        applicationId: "new",
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "save_draft",
            {
              supportTypeId: input.supportTypeId,
              applicantData,
              applicantUserId,
              ...(proxy ? { proxy } : {}),
            },
            saveDraftHandler
          ),
        ],
      });
      const saved = lastResult<"save_draft">(results);
      return { ...saved.result, axes: saved.axesAfter };
    }),

  /** T02 على مسودة محفوظة: يعيد اختيار النسخة النشطة. المرفقات اختيارية إن كانت المطلوبة محفوظة (مسودات 0017 المرحّلة). */
  submitDraft: permissionProcedure("application.submit", "application.submitOnBehalf")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        documents: z
          .array(documentInput)
          .max(
            maxSubmittedDocuments,
            `الحد الأعلى للمرفقات في الطلب الواحد ${maxSubmittedDocuments} مرفقات.`
          )
          .optional(),
        prefillClaims: prefillClaimsInput,
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      const capacity = assertPartyOf(ctx.user, application);
      const documents = input.documents ?? [];
      if (!(await priorStepKeys(db, ctx, input.idempotencyKey))) {
        if (application.requestStatus !== "draft")
          throw badRequest("قُدّم هذا الطلب من قبل، فلا يُقدَّم مرة أخرى. تابع حالته من صفحة طلباتك.");
        const policy = await requireActivePolicy(db, application.supportTypeId);
        const existing = (
          await db
            .select({
              documentType: applicationDocuments.documentType,
              uploadState: applicationDocuments.uploadState,
            })
            .from(applicationDocuments)
            .where(fileDocumentsWhere(application.id))
        ).filter(document => document.uploadState !== "staged");
        const documentTypes = [
          ...existing.map(document => document.documentType),
          ...documents.map(document => document.documentType),
        ];
        if (
          application.selectedPolicyVersionId !== null &&
          application.selectedPolicyVersionId !== policy.version.id
        ) {
          const validation = validateApplicationAgainstPolicy(
            (application.applicantData ?? {}) as Record<string, unknown>,
            documentTypes,
            policy.version.fieldSchema as PolicyFieldSchema
          );
          if (!validation.valid)
            throw badRequest(
              `${STOP_REASONS.version_changed.applicantMessageAr} ${validation.message}`
            );
        }
        // المسودة المحفوظة تُطبَّع بقواعد التقديم نفسها قبل أي رفع (لا تُكتب هنا: المحفوظ مطبَّع منذ saveDraft، والفحص الأخير تحت القفل بالقواعد نفسها).
        const draftData = (application.applicantData ?? {}) as Record<string, unknown>;
        const normalizedDraft = intakeData(policy, draftData, "submit");
        // المسودة تُخزَّن مطبَّعة من saveDraft؛ خام يتغير بالتطبيع (أرقام عربية، علامة المخفي) لا يُقدَّم كما هو لأن المنفّذ لا يعيد كتابته: تُعاد الحفظة أولًا.
        // MySQL JSON يعيد ترتيب مفاتيح الكائن، فالمقارنة بترتيب مرتب للمفاتيح.
        const canonical = (value: unknown): unknown =>
          Array.isArray(value)
            ? value.map(canonical)
            : value && typeof value === "object"
              ? Object.fromEntries(
                  Object.entries(value as Record<string, unknown>)
                    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
                    .map(([k, v]) => [k, canonical(v)])
                )
              : (value ?? null);
        const sameJson = (left: unknown, right: unknown) =>
          JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
        // مفتاح محفوظ يُسقطه التطبيع (غير معلن أو من مرحلة المراجعة) يستلزم إعادة الحفظ أيضًا، فلا يبلغ الفحص تحت القفل ولا لقطة التقييم.
        // الاكتمال قبل فحص إعادة الحفظ: نص «أخرى» القصير يحفظه وضع المسودة ويُسقطه وضع التقديم، فإعادة الحفظ لا تغيّره؛ يُبلَّغ المتقدم برسالة «حدد» لا بأمر إعادة الحفظ.
        assertSubmittable(policy, normalizedDraft, documentTypes);
        if (
          Object.keys(normalizedDraft).some(
            field => !sameJson(normalizedDraft[field], draftData[field])
          ) ||
          Object.keys(draftData).some(field => !(field in normalizedDraft))
        )
          throw badRequest(
            "بيانات مسودتك تحتاج إلى حفظ جديد قبل التقديم. أعد حفظ المسودة من صفحة الطلب ثم قدّمها."
          );
        if (capacity === "submitted") {
          const issue = proxySubmissionIssue({
            capacity: application.proxyCapacity ?? "other",
            capacityNote: application.proxyCapacityNote,
            documentTypes,
          });
          if (issue) throw badRequest(issue);
        }
      }
      const prepared = prepareDocuments(documents);
      const stored = await storeDocuments(db, ctx.user.id, input.idempotencyKey, prepared);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "submit",
            { documents: prepared.map(item => item.meta), ...withClaims(input.prefillClaims) },
            submitHandler(stored)
          ),
        ],
      });
      const submitted = lastResult<"submit">(results);
      return { ...submitted.result, axes: submitted.axesAfter };
    }),

  /** T03: الطرف وحده يسحب طلبه المقدَّم قبل فتح التصويت (التصرف الآمن). المدخل بالنيابة يُشعَر مستفيده إلزاميًا. */
  withdraw: permissionProcedure("application.submit", "application.submitOnBehalf")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        reason: z.string().trim().min(5).max(500),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertPartyOf(ctx.user, application);
      if (!(await priorStepKeys(db, ctx, input.idempotencyKey))) {
        if (application.requestStatus === "decided")
          throw badRequest(STOP_REASONS.final_state_locked.applicantMessageAr);
        if (application.requestStatus === "withdrawn") throw badRequest("سُحب هذا الطلب من قبل.");
        if (application.requestStatus === "draft")
          throw badRequest("هذه مسودة لم تُقدَّم بعد، فلا حاجة إلى سحبها.");
        if (application.requestStatus !== "submitted")
          throw badRequest(STOP_REASONS.invalid_from_state.applicantMessageAr);
        if (
          application.deliberationStatus === "awaiting_vote" ||
          application.deliberationStatus === "awaiting_decision"
        )
          throw badRequest(
            "طلبك قيد نظر اللجنة الآن، فلا يُسحب في هذه المرحلة. تواصل مع فريق الدعم إن احتجت ذلك."
          );
      }
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [step("withdraw", { reason: input.reason }, withdrawHandler)],
      });
      const last = lastResult<"withdraw">(results);
      return { success: true as const, state: last.state, axes: last.axesAfter };
    }),

  // ── إعادة التقديم بعد الرفض بدليل جديد وعلامات إيقاف المنحة (T30) ──

  /**
   * إعادة التقديم: T01 بـ resubmitDraftHandler ثم T02 بـ submitHandler(stored) في معاملة واحدة على طلب جديد مرتبط
   * بالسابق. الطرف وحده بصفته في الطلب السابق (المدخل بالنيابة لطلب أدخله وحده، وإشعار المستفيد proxy_submitted_notice من بطاقة T02).
   * نوع الدعم والمستفيد وصفة المدخل من الطلب السابق لا من المدخل. الرفض المبكر هنا للرسالة الواضحة وألا يُرفع ملف لطلب سيُرفض، والسلطة
   * الأخيرة معالج T01 تحت قفل الطلب السابق (resubmissionEligibility).
   */
  resubmit: permissionProcedure("application.submit", "application.submitOnBehalf")
    .input(
      z.object({
        previousApplicationId: z.number().int().positive(),
        resubmissionStatement: z
          .string()
          .trim()
          .min(RESUBMISSION_STATEMENT_MIN, RESUBMISSION_MESSAGES_AR.statementLength)
          .max(RESUBMISSION_STATEMENT_MAX, RESUBMISSION_MESSAGES_AR.statementLength),
        applicantData: jsonValue,
        // بلا مستند يُرفض بـ new_evidence_required (لا خطأ تحقق عام)، فالحد الأدنى في الخادم لا في zod.
        documents: z
          .array(documentInput)
          .max(
            maxSubmittedDocuments,
            `الحد الأعلى للمرفقات في الطلب الواحد ${maxSubmittedDocuments} مرفقات.`
          ),
        prefillClaims: prefillClaimsInput,
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application: previous } = await loadApplication(input.previousApplicationId);
      const capacity = assertPartyOf(ctx.user, previous);
      const documentTypes = input.documents.map(document => document.documentType);
      let applicantData = input.applicantData;
      if (await priorStepKeys(db, ctx, input.idempotencyKey)) {
        // إعادة المحاولة بالمفتاح نفسه: بصمة المدخل محسوبة على البيانات المطبَّعة، فتُطبَّع هنا إن أمكن (وإلا يحكم المنفّذ بالتكرار).
        const replayPolicy = await activePolicyFor(db, previous.supportTypeId);
        const replayed = replayPolicy
          ? normalizeIntakeData(
              {
                fieldSchema: replayPolicy.version.fieldSchema,
                ruleSchema: replayPolicy.version.ruleSchema,
              },
              input.applicantData,
              "submit"
            )
          : null;
        if (replayed?.ok) applicantData = replayed.data;
      } else {
        const eligibility = await resubmissionEligibility(db, ctx.user, previous.id, {
          lock: false,
        });
        if (!eligibility.ok)
          throw workflowError("BAD_REQUEST", [eligibility.stop], {
            message: eligibility.messageAr,
            transitionKey: "save_draft",
            audience: "applicant",
          });
        if (!input.documents.length)
          throw workflowError("BAD_REQUEST", ["new_evidence_required"], {
            message: RESUBMISSION_MESSAGES_AR.newEvidence,
            transitionKey: "save_draft",
            audience: "applicant",
          });
        const resubmitPolicy = await requireActivePolicy(db, previous.supportTypeId);
        applicantData = intakeData(resubmitPolicy, input.applicantData, "submit");
        assertSubmittable(resubmitPolicy, applicantData, documentTypes);
        if (capacity === "submitted") {
          const issue = proxySubmissionIssue({
            capacity: previous.proxyCapacity ?? "other",
            capacityNote: previous.proxyCapacityNote,
            documentTypes,
          });
          if (issue) throw badRequest(issue);
        }
      }
      const prepared = prepareDocuments(input.documents);
      const stored = await storeDocuments(db, ctx.user.id, input.idempotencyKey, prepared);
      const proxy =
        capacity === "submitted"
          ? {
              capacity: previous.proxyCapacity ?? ("other" as const),
              capacityNote: previous.proxyCapacityNote ?? null,
            }
          : null;
      const results = await runTransitions(ctx, {
        applicationId: "new",
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "save_draft",
            {
              supportTypeId: previous.supportTypeId,
              applicantData,
              applicantUserId: previous.applicantUserId,
              ...(proxy ? { proxy } : {}),
              resubmission: {
                previousApplicationId: previous.id,
                resubmissionStatement: input.resubmissionStatement,
                newDocumentCount: prepared.length,
              },
            },
            resubmitDraftHandler
          ),
          step(
            "submit",
            { documents: prepared.map(item => item.meta), ...withClaims(input.prefillClaims) },
            submitHandler(stored)
          ),
        ],
      });
      const submitted = lastResult<"submit">(results);
      return { ...submitted.result, axes: submitted.axesAfter, previousApplicationId: previous.id };
    }),

  /**
   * سياق إعادة التقديم للطرف (إسقاط المتقدم): هل يُعاد التقديم على هذا الطلب، ورمز السبب ورسالته الآمنة، والطلب السابق بنتيجة قراره
   * وتاريخه. بلا السبب الداخلي للقرار ولا هوية الموظف. غير الطرف FORBIDDEN.
   */
  resubmissionContext: permissionProcedure("application.read.own", "application.read.submitted")
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }): Promise<ResubmissionContextView> => {
      const { db, application } = await loadApplication(input.applicationId);
      assertPartyOf(ctx.user, application);
      const eligibility = await resubmissionEligibility(db, ctx.user, application.id, {
        lock: false,
      });
      const type = await db
        .select({ name: supportTypes.name })
        .from(supportTypes)
        .where(eq(supportTypes.id, application.supportTypeId))
        .limit(1);
      const stop: StopReasonCode | null = eligibility.ok ? null : eligibility.stop;
      return {
        eligible: eligibility.ok,
        stop,
        messageAr: eligibility.ok ? null : eligibility.messageAr,
        previous: {
          applicationId: application.id,
          referenceCode: application.referenceCode,
          supportTypeId: application.supportTypeId,
          supportTypeName: type[0]?.name ?? "نوع دعم محفوظ",
          decisionResult: eligibility.decision?.result ?? null,
          decidedAt: eligibility.decision?.decidedAt ?? null,
        },
      };
    }),

  /**
   * علامات إيقاف المنحة للطلب (T30): نطاق القراءة للباحث وصاحب الاعتماد والمدقق (casework أو all، ولا يقرأ الطرف طلبه بنطاق
   * الموظف)، والمالية على طلب محسوم منحته approved فقط (نمط benefits.gateStatus). اللجنة لا تصل. بلا هوية من رفعها أو رفعها.
   */
  grantSuspensions: permissionProcedure(
    "application.read.casework",
    "application.read.all",
    "application.read.approvedBenefits"
  )
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      const staffScope = applicationReadScopesFor(ctx.user, application).some(
        scope => scope === "casework" || scope === "all"
      );
      const axes = axesFromRow(application);
      const financeScope =
        hasPermission(ctx.user, "application.read.approvedBenefits") &&
        axes.request === "decided" &&
        axes.grant === "approved" &&
        !applicationPartyConflictError(ctx.user.id, application);
      if (!staffScope && !financeScope) throw forbidden();
      const rows = await db
        .select()
        .from(grantSuspensions)
        .where(eq(grantSuspensions.applicationId, application.id))
        .orderBy(desc(grantSuspensions.raisedAt), desc(grantSuspensions.id));
      return rows.map(row => ({
        id: row.id,
        decisionId: row.decisionId,
        reason: row.reason,
        raisedAt: row.raisedAt,
        liftedAt: row.liftedAt,
        note: row.note,
        active: row.activeKey !== null,
      }));
    }),

  // ── الاستكمال (T05 وT06 وT07 وT10، والرفع المرحلي وطلب الاستئناف) ──

  /** T05: طلب استكمال ببنود من قائمة معرّفة في نسخة الطلب. المهلة والإشعار للمتقدم والمدخل من البطاقة. */
  requestCompletion: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        items: completionItemsInput,
        applicantInstructions: z.string().trim().min(5).max(1000),
        internalNote: z.string().trim().max(2000).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertStaffNotParty(ctx.user, application);
      const items = await normalizeItemsFor(db, application, input.items);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "request_completion",
            {
              items,
              applicantInstructions: input.applicantInstructions,
              internalNote: input.internalNote?.trim() || null,
            },
            requestCompletionHandler
          ),
        ],
      });
      const last = lastResult<"request_completion">(results);
      return { success: true as const, ...last.result, state: last.state, axes: last.axesAfter };
    }),

  /**
   * رفع مرحلي لملف واحد لبند واحد (ليس انتقالًا): الطلب مفتوح ويخص طلبًا للفاعل صفة فيه، ويُحفظ المرفق staged فلا يراه الموظف
   * ولا يدخل التقييم حتى الإرسال النهائي. إعادة المحاولة بالمفتاح نفسه تعيد المرفق نفسه ولا تكرره.
   */
  stageCompletionUpload: permissionProcedure("application.read.own", "application.read.submitted")
    .input(
      z.object({
        completionRequestId: z.number().int().positive(),
        itemCode: z.string().trim().min(1).max(64),
        /** للبند المرحّل بلا نوع مستند فقط: رمز نوع من حروف لاتينية صغيرة، لا نص حر. */
        documentType: z
          .string()
          .trim()
          .regex(/^[a-z][a-z0-9_]{0,63}$/, "نوع المستند غير صالح.")
          .optional(),
        filename: z.string().trim().min(1).max(255),
        mimeType: mimeTypeInput,
        base64: z.string().min(16),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const requestRows = await db
        .select()
        .from(completionRequests)
        .where(eq(completionRequests.id, input.completionRequestId))
        .limit(1);
      const request = requestRows[0];
      if (!request) throw forbidden();
      const { application } = await loadApplication(request.applicationId);
      assertPartyOf(ctx.user, application);
      const item = (request.items as CompletionItemRecord[]).find(
        entry => entry.code === input.itemCode
      );
      if (!item) throw badRequest("البند المحدد ليس من بنود طلب الاستكمال هذا.");
      const [prepared] = prepareDocuments([
        {
          documentType: item.documentType ?? input.documentType ?? "completion_item",
          filename: input.filename,
          mimeType: input.mimeType,
          base64: input.base64,
        },
      ]);
      const storageKey = `support-applications/${application.id}/completion/${request.id}/${input.idempotencyKey}-${cleanFilename(input.filename)}`;
      // storagePut يضيف لاحقة عشوائية إلى المفتاح (server/storage.ts appendHashSuffix)، فالمحفوظ لا يساوي storageKey تمامًا. لذلك تُطابق
      // إعادة المحاولة على البادئة الحتمية «.../{completionRequestId}/{idempotencyKey}-» (المفتاح UUID)، وإلا كرر كل استئناف المرفق.
      const keyPrefix = `support-applications/${application.id}/completion/${request.id}/${input.idempotencyKey}-`;
      const existing = async (tx: Tx) =>
        (
          await tx
            .select()
            .from(applicationDocuments)
            .where(
              and(
                eq(applicationDocuments.completionRequestId, request.id),
                sql`LEFT(${applicationDocuments.storageKey}, ${keyPrefix.length}) = ${keyPrefix}`
              )
            )
            .limit(1)
        )[0];
      const view = (document: typeof applicationDocuments.$inferSelect) => ({
        documentId: document.id,
        completionRequestId: request.id,
        itemCode: document.completionItemCode,
        documentType: document.documentType,
        originalFilename: document.originalFilename,
        sizeBytes: document.sizeBytes,
        uploadState: document.uploadState,
      });
      const already = await existing(db);
      if (already) return view(already);
      const openForUploads = (
        current: typeof request,
        app: { requestStatus: string; verificationStatus: string }
      ) =>
        current.status === "open" &&
        app.requestStatus === "submitted" &&
        app.verificationStatus === "incomplete";
      if (!openForUploads(request, application))
        throw badRequest(
          application.requestStatus === "administratively_closed"
            ? "أُغلق طلبك إداريًا، فاطلب استئنافه أولًا من صفحة الطلب."
            : "طلب الاستكمال هذا لم يعد مفتوحًا. حدّث الصفحة لترى المطلوب الآن."
        );
      const stagedCount = async (tx: Tx) =>
        (
          await tx
            .select({ id: applicationDocuments.id })
            .from(applicationDocuments)
            .where(
              and(
                eq(applicationDocuments.completionRequestId, request.id),
                eq(applicationDocuments.uploadState, "staged")
              )
            )
        ).length;
      const UPLOAD_LIMIT_MESSAGE = `الحد الأعلى ${maxSubmittedDocuments} مرفقات لطلب الاستكمال الواحد.`;
      // قبل الرفع أيضًا، فلا يبقى في التخزين ملف رُفض حفظه.
      if ((await stagedCount(db)) >= maxSubmittedDocuments) throw badRequest(UPLOAD_LIMIT_MESSAGE);
      const [stored] = await putTrackedFiles(db, ctx.user.id, [
        { relKey: storageKey, bytes: prepared.bytes, contentType: prepared.meta.mimeType },
      ]);
      return db.transaction(async tx => {
        // ترتيب الأقفال كترتيب المنفّذ: صف الطلب أولًا (lockApplication) ثم طلب الاستكمال. العكس (completion_requests ثم قيد FK
        // من إدراج المرفق على support_applications) كان يُحدث ER_LOCK_DEADLOCK مع T06/T05/T10 المتزامنة.
        const app = await lockApplication(tx, application.id);
        // قفل طلب الاستكمال يسلسل الرفع مع الإرسال النهائي (provideCompletion يقفله أيضًا).
        const locked = (
          await tx
            .select()
            .from(completionRequests)
            .where(eq(completionRequests.id, request.id))
            .limit(1)
            .for("update")
        )[0];
        if (!locked || !openForUploads(locked, app))
          throw badRequest("طلب الاستكمال هذا لم يعد مفتوحًا. حدّث الصفحة لترى المطلوب الآن.");
        const again = await existing(tx);
        if (again) return view(again);
        if ((await stagedCount(tx)) >= maxSubmittedDocuments)
          throw badRequest(UPLOAD_LIMIT_MESSAGE);
        const created = await tx.insert(applicationDocuments).values({
          applicationId: application.id,
          documentType: prepared.meta.documentType,
          originalFilename: input.filename,
          storageKey: stored.key,
          storageUrl: stored.url,
          mimeType: prepared.meta.mimeType,
          sizeBytes: prepared.meta.sizeBytes,
          uploadedByUserId: ctx.user.id,
          completionRequestId: request.id,
          completionItemCode: item.code,
          uploadState: "staged",
          visibility: "applicant",
        });
        const document = (
          await tx
            .select()
            .from(applicationDocuments)
            .where(eq(applicationDocuments.id, Number(created[0].insertId)))
            .limit(1)
        )[0]!;
        return view(document);
      });
    }),

  /** T06: الإرسال النهائي الخفيف بلا ملفات. لطلب مغلق إداريًا: «اطلب الاستئناف» (requestResume ثم T10) لا الاستكمال المباشر. */
  provideCompletion: permissionProcedure("application.read.own", "application.read.submitted")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        completionRequestId: z.number().int().positive(),
        dataPatch: dataPatchInput.optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const request = (
        await db
          .select()
          .from(completionRequests)
          .where(eq(completionRequests.id, input.completionRequestId))
          .limit(1)
      )[0];
      // IDOR: الطلب يُشتق من طلب الاستكمال في الخادم، ويجب أن يطابق المدخل.
      if (!request || request.applicationId !== input.applicationId) throw forbidden();
      const { application } = await loadApplication(request.applicationId);
      assertPartyOf(ctx.user, application);
      let dataPatch = input.dataPatch ?? {};
      const version = application.selectedPolicyVersionId
        ? (
            await db
              .select({
                fieldSchema: criteriaPolicyVersions.fieldSchema,
                ruleSchema: criteriaPolicyVersions.ruleSchema,
              })
              .from(criteriaPolicyVersions)
              .where(eq(criteriaPolicyVersions.id, application.selectedPolicyVersionId))
              .limit(1)
          )[0]
        : undefined;
      const replaying = Boolean(await priorStepKeys(db, ctx, input.idempotencyKey));
      if (replaying) {
        // إعادة المحاولة بالمفتاح نفسه: البصمة على الدفعة المطبَّعة، فتُطبَّع هنا إن أمكن (وإلا يحكم المنفّذ بالتكرار).
        const current = (application.applicantData ?? {}) as Record<string, unknown>;
        const replayed =
          version && Object.keys(dataPatch).length
            ? normalizeCompletionPatch(version, current, dataPatch)
            : null;
        if (replayed?.ok) {
          dataPatch = replayed.data as typeof dataPatch;
          // مفاتيح التابعين التي أخرجها تغيير البوابة (وسم المخفي أو مسح الظاهر) لا تُعاد حسابها بعد التنفيذ (الحالة تغيّرت)؛ فتُستعاد من مفاتيح الدفعة
          // المسجلة في الحدث بقيمها المحفوظة، شرط أن تطابق الدفعة المطبَّعة الآن في مفاتيحها، فلا يُبتلع مدخل مختلف بالمفتاح نفسه (يبقى التعارض).
          const recorded = await priorDataPatchKeys(db, ctx, input.idempotencyKey);
          if (recorded && Object.keys(replayed.data).every(key => recorded.includes(key))) {
            const rebuilt = Object.fromEntries(
              recorded.map(key => [
                key,
                Object.prototype.hasOwnProperty.call(current, key) ? current[key] : null,
              ])
            );
            if (
              Object.entries(replayed.data).every(
                ([key, value]) => JSON.stringify(rebuilt[key]) === JSON.stringify(value)
              )
            )
              dataPatch = rebuilt as typeof dataPatch;
          }
        }
      } else {
        if (application.requestStatus === "administratively_closed")
          throw badRequest(
            "أُغلق طلبك إداريًا لأن المطلوب لم يصل خلال المهلة، ولم يُرفض. اطلب استئنافه من صفحة الطلب، ثم أرسل المطلوب بعد أن يستأنفه فريق الدراسة."
          );
        if (
          request.status !== "open" ||
          application.requestStatus !== "submitted" ||
          application.verificationStatus !== "incomplete"
        )
          throw badRequest("طلب الاستكمال هذا لم يعد مفتوحًا. حدّث الصفحة لترى المطلوب الآن.");
        const patchIssue = completionDataPatchIssue(
          (version?.fieldSchema ?? {}) as PolicyFieldSchema,
          dataPatch
        );
        if (patchIssue) throw badRequest(patchIssue);
        if (Object.keys(dataPatch).length) {
          const normalized = normalizeCompletionPatch(
            version ?? { fieldSchema: {} },
            (application.applicantData ?? {}) as Record<string, unknown>,
            dataPatch
          );
          if (!normalized.ok) throw badRequest(normalized.message);
          dataPatch = normalized.data as typeof dataPatch;
        }
        const staged = await db
          .select({ completionItemCode: applicationDocuments.completionItemCode })
          .from(applicationDocuments)
          .where(
            and(
              eq(applicationDocuments.completionRequestId, request.id),
              eq(applicationDocuments.uploadState, "staged")
            )
          );
        const readiness = completionReadinessIssue(
          request.items as CompletionItemRecord[],
          staged,
          dataPatch
        );
        if (readiness) throw badRequest(readiness.message);
      }
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "provide_completion",
            { completionRequestId: request.id, dataPatch },
            provideCompletionHandler
          ),
        ],
      });
      const last = lastResult<"provide_completion">(results);
      return { success: true as const, state: last.state, axes: last.axesAfter };
    }),

  /** T07: تمديد مهلة الاستكمال. الطلب يُشتق من المهلة في الخادم (IDOR)، ومعطل حتى يُحسم. */
  extendCompletion: permissionProcedure("casework.verify")
    .input(
      z.object({
        deadlineId: z.number().int().positive(),
        newDueAt: z.coerce.date(),
        reason: z.string().trim().min(5).max(500),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const deadline = (
        await db
          .select({
            id: applicationDeadlines.id,
            applicationId: applicationDeadlines.applicationId,
          })
          .from(applicationDeadlines)
          .where(eq(applicationDeadlines.id, input.deadlineId))
          .limit(1)
      )[0];
      if (!deadline) throw new TRPCError({ code: "NOT_FOUND", message: "المهلة غير موجودة." });
      const { application } = await loadApplication(deadline.applicationId);
      assertStaffNotParty(ctx.user, application);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "extend_completion",
            {
              deadlineId: deadline.id,
              newDueAt: input.newDueAt.toISOString(),
              reason: input.reason,
            },
            extendCompletionHandler
          ),
        ],
      });
      const last = lastResult<"extend_completion">(results);
      return { success: true as const, ...last.result, state: last.state, axes: last.axesAfter };
    }),

  /** T10: استئناف طلب مغلق إداريًا بطلب استكمال جديد ومهلة جديدة. */
  resumeClosed: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        reason: z.string().trim().min(5).max(2000),
        items: completionItemsInput,
        applicantInstructions: z.string().trim().min(5).max(1000).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertStaffNotParty(ctx.user, application);
      const items = await normalizeItemsFor(db, application, input.items);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "resume_closed",
            {
              reason: input.reason,
              items,
              applicantInstructions:
                input.applicantInstructions ??
                "استُؤنف طلبك. أرسل المطلوب لإكمال دراسته قبل الموعد.",
            },
            resumeClosedHandler
          ),
        ],
      });
      const last = lastResult<"resume_closed">(results);
      return { success: true as const, ...last.result, state: last.state, axes: last.axesAfter };
    }),

  /**
   * طلب الاستئناف من الطرف (ليس انتقالًا): حدث للموظفين وإشعار resume_requested للباحث المسند أو لمجمع الباحثين
   * طلبًا واحدًا على الأكثر كل 24 ساعة، ومفتاح الإشعار resume:{applicationId}:{يوم الرياض}:{المستلم}.
   */
  requestResume: permissionProcedure("application.read.own", "application.read.submitted")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        note: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertPartyOf(ctx.user, application);
      if (application.requestStatus !== "administratively_closed")
        throw badRequest("لا يُطلب الاستئناف إلا لطلب أُغلق إداريًا.");
      const now = new Date();
      return db.transaction(async tx => {
        // قفل الصف يسلسل الطلبين المتزامنين، فلا يُكتب حدثان في اليوم نفسه.
        await tx
          .select({ id: supportApplications.id })
          .from(supportApplications)
          .where(eq(supportApplications.id, application.id))
          .limit(1)
          .for("update");
        const recent = await tx
          .select({ id: applicationEvents.id })
          .from(applicationEvents)
          .where(
            and(
              eq(applicationEvents.applicationId, application.id),
              eq(applicationEvents.eventType, "resume_requested"),
              gt(applicationEvents.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000))
            )
          )
          .limit(1);
        if (recent[0])
          return {
            success: true as const,
            alreadyRequested: true,
            message: RESUME_ALREADY_REQUESTED_MESSAGE,
          };
        const created = await tx.insert(applicationEvents).values({
          applicationId: application.id,
          actorUserId: ctx.user.id,
          eventType: "resume_requested",
          fromState: application.state,
          toState: application.state,
          message: input.note?.trim()
            ? `طلب الطرف استئناف الطلب: ${input.note.trim()}`
            : "طلب الطرف استئناف الطلب بعد إغلاقه إداريًا.",
          metadata: { capacity: partyCapacityOf(ctx.user, application) },
          visibility: "staff",
          createdAt: now,
        });
        const eventId = Number(created[0].insertId);
        const recipients = await resumeRecipients(tx, application);
        const rendered = renderNotification("resume_requested", {
          referenceLabel: application.referenceCode,
          applicationId: application.id,
        });
        const riyadhDate = new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (recipients.length) {
          await tx
            .insert(userNotifications)
            .ignore()
            .values(
              recipients.map(recipientUserId => ({
                recipientUserId,
                applicationId: application.id,
                title: rendered.title,
                body: rendered.body,
                kind: rendered.kind,
                audience: rendered.audience,
                actionPath: rendered.actionPath,
                sentAt: now,
                createdAt: now,
                dedupeKey: dedupeKeys.resume(application.id, riyadhDate, recipientUserId),
              }))
            );
        }
        return {
          success: true as const,
          alreadyRequested: false,
          eventId,
          message: RESUME_ALREADY_REQUESTED_MESSAGE,
        };
      });
    }),

  /**
   * المرفقات خارج طلب الاستكمال: للباحث وحده (casework.verify) بعد مرحلة الدراسة، ومرفقه visibility='staff' ويزيد dataRevision تحت القفل.
   * الطرف يُوجَّه إلى «أرسل المطلوب»، لأن الرفع الحر لا يعيد التقييم ولا يصل إلى الباحث.
   */
  uploadDocument: permissionProcedure(
    "application.read.own",
    "application.read.submitted",
    "casework.verify"
  )
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        documentType: documentTypeInput,
        filename: z.string().trim().min(1).max(255),
        mimeType: mimeTypeInput,
        base64: z.string().min(16),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      if (partyCapacityOf(ctx.user, application)) {
        if (application.requestStatus === "decided" || isFinalApplicationState(application.state))
          throw badRequest(
            "صدر قرار نهائي في هذا الطلب، فلا تضاف إليه مرفقات جديدة. تواصل مع فريق الدعم إن احتجت مراجعة القرار."
          );
        throw badRequest(PARTY_UPLOAD_REDIRECT_MESSAGE);
      }
      if (!hasPermission(ctx.user, "casework.verify")) throw forbidden();
      assertStaffNotParty(ctx.user, application);
      const finalError = finalStateMutationError(application.state);
      if (finalError || application.requestStatus !== "submitted")
        throw badRequest(finalError ?? "لا تضاف مرفقات إلا لطلب مقدَّم قيد الدراسة.");
      const [prepared] = prepareDocuments([input]);
      const [stored] = await putTrackedFiles(db, ctx.user.id, [
        {
          relKey: `support-applications/${application.id}/${Date.now()}-${cleanFilename(input.filename)}`,
          bytes: prepared.bytes,
          contentType: prepared.meta.mimeType,
        },
      ]);
      return db.transaction(async tx => {
        const locked = await lockApplication(tx, application.id);
        if (locked.requestStatus !== "submitted")
          throw badRequest(
            finalStateMutationError(locked.state) ?? "لا تضاف مرفقات إلا لطلب مقدَّم قيد الدراسة."
          );
        // مرفق الباحث عمل دراسة (case_document_uploaded)، فلا يرفعه عضو غير متنحٍّ في جولة مفتوحة على الطلب (القاعدة 7).
        const roundMember = await openRoundMemberCaseworkError(tx, locked.id, ctx.user.id);
        if (roundMember) throw workflowError("FORBIDDEN", ["recused"], { message: roundMember });
        const created = await tx.insert(applicationDocuments).values({
          applicationId: application.id,
          documentType: input.documentType,
          originalFilename: input.filename,
          storageKey: stored.key,
          storageUrl: stored.url,
          mimeType: prepared.meta.mimeType,
          sizeBytes: prepared.meta.sizeBytes,
          uploadedByUserId: ctx.user.id,
          visibility: "staff",
          uploadState: "submitted",
        });
        const documentId = Number(created[0].insertId);
        const event = await tx.insert(applicationEvents).values({
          applicationId: application.id,
          actorUserId: ctx.user.id,
          eventType: "case_document_uploaded",
          fromState: locked.state,
          toState: locked.state,
          message: `أضاف الباحث مرفقًا (${input.documentType}) إلى ملف الطلب.`,
          metadata: { documentId, documentType: input.documentType },
          visibility: "staff",
        });
        await bumpDataRevision(tx, locked, ctx, { eventId: Number(event[0].insertId) });
        return { id: documentId, url: stored.url };
      });
    }),

  // ── التحقق والقرار وإعادة الفتح (T04 وT11 وT20i وT22) ──

  /** T11 (ويسبقه T04 إن لم يبدأ التحقق): verify القائم عبر المنفّذ بحراسه الحالية. */
  verify: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        verifiedData: jsonValue,
        note: z.string().trim().min(3).max(2000),
        documentChecks: z
          .array(
            z.object({
              documentId: z.number().int().positive(),
              verificationState: z.enum(["pending", "verified", "rejected"]),
            })
          )
          .max(500),
        idempotencyKey: idempotencyKeyInput.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertStaffNotParty(ctx.user, application);
      const prior = await priorStepKeys(db, ctx, input.idempotencyKey);
      if (!prior) {
        const finalError = finalStateMutationError(application.state);
        if (finalError) throw badRequest(finalError);
      }
      const startFirst = prior
        ? prior.includes("start_verification")
        : application.verificationStatus === "not_started";
      const verifyInput = {
        verifiedData: input.verifiedData,
        note: input.note,
        documentChecks: input.documentChecks,
      };
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          ...(startFirst ? [step("start_verification", {}, startVerificationHandler)] : []),
          step("record_verification", verifyInput, recordVerificationHandler),
        ],
      });
      const last = lastResult<"record_verification">(results);
      return {
        success: true as const,
        evaluation: last.result.evaluation,
        state: last.state,
        axes: last.axesAfter,
      };
    }),

  /**
   * T22: إعادة فتح موثقة بيد صاحب اعتماد لم يقرر ولم يصوّت في جولة القرار (القاعدة 3 الموسعة)، وتبطل الاقتراحات النشطة
   * وتُلغى المنحة إن تحددت، فيُقبل بعد القرار البديل اقتراح جديد. idempotencyKey إلزامي (قاعدة).
   */
  reopenDecision: permissionProcedure("decision.reopen")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        reason: z.string().trim().min(20).max(4000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertStaffNotParty(ctx.user, application);
      if (
        !(await priorStepKeys(db, ctx, input.idempotencyKey)) &&
        (application.requestStatus !== "decided" || !isFinalApplicationState(application.state))
      ) {
        throw badRequest(
          "لا يعاد فتح القرار إلا بعد وجود حالة نهائية محفوظة. أكمل الدراسة أو اللجنة أولًا."
        );
      }
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step("reopen_decision", { reason: input.reason }, reopenDecisionWithBenefitsHandler),
        ],
      });
      const last = lastResult<"reopen_decision">(results);
      return {
        success: true as const,
        reopeningId: last.result.reopeningId,
        state: last.state,
        axes: last.axesAfter,
      };
    }),

  /**
   * decide: T20 أو T20b أو T21 بحسب النتيجة والمحاور (decisionCardFor). لا voteSnapshot حر: القرار النهائي من نتيجة
   * جولة مغلقة محتسبة، واتجاهه يتبع فئتها (القاعدة 13)، ولقطة التصويت تُشتق من الجولة. decisionReason داخلي، وapplicantReasonAr
   * (20..500، إلزامي للنهائي) يُعاين قبل الإرسال ويصل المتقدم في إشعار القرار. المدخل strict: أي حقل غير معلن (ومنه voteSnapshot) يُرفض.
   */
  decide: permissionProcedure("decision.record")
    .input(
      z
        .object({
          applicationId: z.number().int().positive(),
          roundId: z.number().int().positive().optional(),
          result: z.enum(decisionResultValues),
          decisionReason: z.string().trim().min(5).max(4000),
          applicantReasonAr: z
            .string()
            .trim()
            .min(20, "سبب القرار للمتقدم من 20 حرفًا على الأقل.")
            .max(500)
            .optional(),
          exceptionReason: z.string().trim().min(10).max(4000).optional(),
          delegationId: z.number().int().positive().optional(),
          items: completionItemsInput.optional(),
          idempotencyKey: idempotencyKeyInput,
        })
        .strict()
        .superRefine((value, issue) => {
          const final = value.result !== "more_information";
          if (final && !value.applicantReasonAr)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["applicantReasonAr"],
              message: "اكتب سبب القرار للمتقدم (20 حرفًا على الأقل) وعاينه قبل الإرسال.",
            });
          // REASON-latin-server: السبب الذي يُسقطه safeReason (حرف لاتيني يشي برمز داخلي) لا يصل المتقدم، فيُرفض صراحةً لا يُسقط بصمت.
          if (value.applicantReasonAr && safeReason(value.applicantReasonAr) === null)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["applicantReasonAr"],
              message: APPLICANT_REASON_LATIN_MESSAGE,
            });
          if (value.result === "exception_approved" && !value.exceptionReason)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["exceptionReason"],
              message: "يجب توثيق سبب الاستثناء عند اعتماد حالة استثنائية.",
            });
          if (value.result !== "exception_approved" && value.delegationId !== undefined)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["delegationId"],
              message: "التفويض لاعتماد الاستثناء وحده.",
            });
          if (value.result !== "more_information" && value.items !== undefined)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["items"],
              message: "بنود الاستكمال لطلب المعلومات وحده.",
            });
        })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, application } = await loadApplication(input.applicationId);
      assertStaffNotParty(ctx.user, application);
      // القاعدة 2: التوصية غير القرار؛ الباحث المسند لا يسجل قرار اللجنة (وبقية «من درس الطلب» في SOD_CHECKS تحت القفل).
      const researcher = decisionByResearcherError(ctx.user.id, application.assignedCaseWorkerId);
      if (researcher) throw forbidden(researcher);
      const prior = await priorStepKeys(db, ctx, input.idempotencyKey);
      const axes = axesFromRow(application);
      const card =
        (prior?.[0] as DecisionCardKey | undefined) ?? decisionCardFor(input.result, axes);
      if (!prior) {
        if (application.requestStatus === "decided")
          throw badRequest(
            decisionStateError(application.state) ??
              "صدر قرار نهائي في هذا الطلب. يلزم إعادة فتح موثقة قبل أي قرار بديل."
          );
        if (card === "record_decision" && axes.deliberation !== "awaiting_decision")
          throw badRequest(NO_CLOSED_ROUND_MESSAGE);
      }
      const base = { decisionReason: input.decisionReason };
      const steps =
        card === "record_more_information"
          ? [
              step(
                "record_more_information",
                {
                  ...base,
                  roundId: input.roundId ?? null,
                  result: "more_information" as const,
                  items: input.items ?? null,
                },
                recordMoreInformationHandler
              ),
            ]
          : card === "record_non_presentation"
            ? [
                step(
                  "record_non_presentation",
                  {
                    ...base,
                    result: "ineligible" as const,
                    applicantReasonAr: input.applicantReasonAr!,
                  },
                  recordNonPresentationHandler
                ),
              ]
            : [
                step(
                  "record_decision",
                  {
                    ...base,
                    roundId: input.roundId ?? null,
                    result: input.result as FinalCommitteeResult,
                    applicantReasonAr: input.applicantReasonAr!,
                    exceptionReason: input.exceptionReason ?? null,
                    delegationId: input.delegationId ?? null,
                  },
                  recordDecisionHandler
                ),
              ];
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps,
      });
      const last = results[results.length - 1] as TransitionResult<DecisionCardKey>;
      return {
        success: true as const,
        transition: card,
        decisionId: last.result.decisionId,
        state: last.state,
        axes: last.axesAfter,
      };
    }),

  /**
   * decisionContext: سياق أزرار القرار للرئيس من أحدث جولة مغلقة، بلا قيم الأصوات ولا هوية المصوتين. allowedResults
   * allowedDecisionResults(فئة الجولة، نمطها) في الخادم، وpendingDecisionCode رمز قرار غير محسوم على مبلغ الحزمة مع حالته الحية pendingDecisionStatus، وبوابة العرض.
   * نطاق القراءة applicationReadScope للموظف وحده، والطرف في الطلب FORBIDDEN.
   */
  decisionContext: permissionProcedure("decision.record")
    .input(z.object({ applicationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const { db, application, scope } = await readableApplication(input.applicationId, ctx.user);
      if (!isStaffReadScope(scope)) throw forbidden();
      assertStaffNotParty(ctx.user, application);
      const round = await latestClosedRoundOf(db, application.id);
      const versions = application.selectedPolicyVersionId
        ? await db
            .select({ workflowSchema: criteriaPolicyVersions.workflowSchema })
            .from(criteriaPolicyVersions)
            .where(eq(criteriaPolicyVersions.id, application.selectedPolicyVersionId))
            .limit(1)
        : [];
      const config = resolveWorkflowConfig(versions[0]?.workflowSchema ?? null);
      const evaluation = await latestCommittedEvaluationOf(db, application.id);
      const gate = presentationGate({
        preVoteScore: evaluation ? preVoteScoreOf(evaluation) : null,
        config: config.presentationGate,
        amountBelowMinimum: amountBelowMinimumOf(evaluation),
      });
      const presentationGateReachable = gate ? gate.reachable : null;
      // حسم: سبب عدم العرض الظاهر للرئيس حين يكون مبلغ النفقة دون الحد الأدنى، بمبلغَي الجدول والحد من مخرج التقييم.
      const belowMinimum = gate?.amountBelowMinimum ? belowMinimumView(evaluation?.outputs) : null;
      if (!round)
        return {
          roundId: null,
          packageId: null,
          resultCategory: null,
          outcome: null,
          scoreMapped: false,
          castingVoteUsed: false,
          allowedResults: [] as SharedDecisionResult[],
          decisionCode: null,
          pendingDecisionCode: null,
          pendingDecisionStatus: null,
          presentationGateReachable,
          belowMinimum,
        };
      const scoreMapped = isScoreMappedPolicy(roundVotePolicy(round));
      const pkg = await packageById(db, round.packageId);
      const category = round.outcome === "decision_ready" ? round.resultCategory : null;
      const now = new Date();
      const pendingDecisionCode = await pendingAmountDecisionCode(db, pkg, now);
      return {
        roundId: round.id as number | null,
        packageId: round.packageId as number | null,
        resultCategory: round.resultCategory,
        outcome: round.outcome,
        scoreMapped,
        castingVoteUsed: round.castingVoteUsed === 1,
        allowedResults: allowedDecisionResults(category, { scoreMapped }),
        decisionCode: round.resultCategory
          ? (roundOutcomeFor(round.resultCategory).decisionRequired ?? null)
          : null,
        pendingDecisionCode,
        pendingDecisionStatus: pendingDecisionCode
          ? await decisionCodeStatus(db, pendingDecisionCode, now)
          : null,
        presentationGateReachable,
        belowMinimum,
      };
    }),
});

/** حسم: مبلغا الجدول والحد الأدنى من مخرج التقييم (outputs.amount) لعرض سبب عدم العرض للرئيس، أو null. */
function belowMinimumView(outputs: unknown): {
  tableAmount: string | null;
  minimumAmount: string | null;
} {
  const amount = (
    outputs as
      { amount?: { tableAmount?: unknown; minimumAmount?: unknown } | null } | null | undefined
  )?.amount;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return { tableAmount: text(amount?.tableAmount), minimumAmount: text(amount?.minimumAmount) };
}

/** مستلمو resume_requested: الباحث المسند إن كان نشطًا وغير طرف، وإلا مجمع الباحثين (كل حامل casework.verify غير طرف وغير معطل). */
async function resumeRecipients(tx: Tx, application: SupportApplication): Promise<number[]> {
  const researcherRoles = STAFF_ROLES.filter(role =>
    permissionsForRoles([role]).has("casework.verify")
  );
  const rows = await tx
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(inArray(userRoles.role, researcherRoles), isNull(users.disabledAt)));
  const pool = Array.from(new Set(rows.map(row => row.userId))).filter(
    id => !applicationPartyConflictError(id, application)
  );
  if (application.assignedCaseWorkerId && pool.includes(application.assignedCaseWorkerId))
    return [application.assignedCaseWorkerId];
  return pool;
}
