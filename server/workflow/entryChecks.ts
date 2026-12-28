/**
 * فحوص الدخول وفصل الواجبات لبطاقات الانتقال (الخطوتان 1 و3 في server/workflow/executor.ts).
 * SOD_CHECKS وENTRY_CHECKS سجلان كاملان بالأنواع (SodCheckRegistry وEntryCheckRegistry في ./contract): مفتاح بلا تنفيذ لا يترجم.
 *
 * اصطلاحات المدخل التي تقرؤها الفحوص (تعلنها المسارات بدمج TransitionInputMap، وهذه أسماء حقولها):
 *   deadlineId (T07 وT08 وT08x وT09)، index: 1|2 (T08 وT08x)، completionRequestId (T06)، items[] (T05 وT10)، documents[].documentType (T02).
 * الفحص يعيد { ok: false, stops } لرمز توقف، أو يرمي:
 *   - TRPCError FORBIDDEN لمعرّف مورد يخص طلبًا آخر (IDOR: كل معرّف مورد يأتي من المدخل يُحمَّل في الخادم ويُتحقق من انتمائه للطلب) أو لفاعل ليس طرفًا في الطلب.
 *   - SkipStepSignal: «يتخطى بلا خطأ» (T09 بمهلة مُدّدت أو أُغلقت في الأثناء، وT08 بتذكير أُرسل أو مهلة لم تعد مفتوحة)، فلا كتابة ولا حدث.
 * notInPhase فحص بديل يفشل مغلقًا لأي فحص لم يُكتب بعد. كل فحوص البطاقات المفعّلة منفّذة الآن، ويشترط اختبار العقد ألا يبقى فحص بديل على بطاقة مفعّلة.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  applicationBenefitProposals,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDeadlines,
  applicationDocuments,
  applicationEvents,
  applicationEvidence,
  authorityDelegations,
  benefitRules,
  caseStudyTasks,
  committees,
  committeeVotes,
  completionRequests,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationParticipants,
  humanJudgments,
  users,
  verificationAttempts,
} from "../../drizzle/schema";
import { decisionTitleAr } from "@shared/decisionTitles";
import { hasAnyPermission, type Permission } from "@shared/permissions";
import type { RoundMemberSnapshotEntry, TallyParticipant } from "@shared/workflow/deliberation";
import type { DecisionResult } from "@shared/workflow/legacyState";
import { isDecidableState, isDecisionLockedState } from "@shared/workflow/queues";
import { administrativeCloseEligibleAt } from "@shared/workflow/workflowConfig";
import { STOP_REASONS, type StopReasonCode } from "@shared/workflow/stopReasons";
import { SOD_RULE_STOPS } from "@shared/workflow/transitions";
import {
  decisionVoteConsistency,
  isScoreMappedPolicy,
  votePolicyIssues,
} from "@shared/workflow/votePolicy";
import {
  applicationPartyConflictError,
  autoRecusalReason,
  caseworkActorsFrom,
  CASEWORK_EVENT_TYPES,
  CASEWORK_EXCLUDED_COMPLETION_SOURCE,
  castingVoteError,
  chairMembershipError,
  decisionByResearcherError,
  decisionMatchesVoteError,
  delegationValidError,
  findValidDelegation,
  managerRecusalError,
  reopenByDeciderError,
  sessionManagerError,
  voterRecusalError,
  type DelegationRecord,
} from "../domain/separationOfDuties";
import { caseworkBlockers } from "../domain/caseworkWorkflow";
import { evidenceValidityCheck } from "../domain/evidenceValidity";
import { appealDelegationCheck, appealWindowOpenCheck, noOpenAppealCheck } from "../domain/appeals";
import { entitlementEndDefinedCheck } from "../domain/periodic";
import { isPendingEntryCheck, pendingCheckInfo } from "./pendingChecks";
import { capCheckEntry, capNotExceededCheck, householdLinkedCheck } from "../domain/capAggregation";
import { openAppealReviewerError } from "./appealReviewer";
import { fileDocumentsWhere } from "./fileDocuments";
import { decisionStateError, finalStateMutationError } from "../domain/applicationLifecycle";
import {
  validateApplicationAgainstPolicy,
  type PolicyFieldSchema,
} from "../domain/applicationValidation";
import {
  currentVersionEvidence,
  isVersionPinned,
  policyForIntake,
  versionTransitionOf,
} from "../domain/versionSelection";
import {
  committeeDecisionEligibilityError,
  committeeEvaluationFor,
  committeeForApplication,
  committeeIdByCode,
  committeeMembershipRecords,
  committeeVoteValue,
  decisionRoundOf,
  latestActivePackageOf,
  latestCommittedEvaluationOf,
  latestRoundOf,
  NO_CLOSED_ROUND_MESSAGE,
  roundForApplication,
  roundVoterIdsOf,
  roundVotePolicy,
  type PackageRow,
  type RoundRow,
} from "../domain/decisionWorkflow";
import {
  ACTIVE_PROPOSAL_STATUSES,
  benefitProposalPlan,
  benefitSeparationError,
  CLASSIFICATION_BENEFIT_TYPE,
  CLASSIFICATION_DECISION_CODES,
  currentDecisionWithPackage,
  decisionCodeOpen,
  decisionCodeUnresolved,
  isApprovalDecision,
  presentedAmountError,
  proposalDecisionCodes,
  proposalForApplication,
  proposalHashOf,
} from "../domain/benefitApproval";
import { disbursementConditionsOf } from "../domain/deliberation/packageHash";
import {
  castingChairCanAct,
  castingVoteCheck,
  closeRoundCheck,
  tally,
} from "../domain/deliberation/tally";
import { openRoundMemberCaseworkError } from "../domain/deliberation/roundEvents";
import {
  loadMoreInformationRuleCheck,
  roundCouncilSizeBasis,
} from "../domain/deliberation/votePolicy";
import {
  amountBelowMinimumOf,
  BELOW_MINIMUM_GATE_MESSAGE,
  isV2EvaluationWithoutOutputs,
  preVoteScoreOf,
  presentationGate,
  presentationGateBlocks,
  V2_EVALUATION_WITHOUT_OUTPUTS_MESSAGE,
} from "../rules/v2/gate";
import {
  isSystemContext,
  type ActorContext,
  type EntryCheckContext,
  type EntryCheckFn,
  type EntryCheckRegistry,
  type EntryCheckResult,
  type LockedApplication,
  type SodCheckFn,
  type SodCheckRegistry,
  type Tx,
} from "./contract";

/** «يتخطى بلا خطأ»: يلتقطه المنفّذ فيعيد الخطوة skipped=true بلا كتابة ولا حدث. */
export class SkipStepSignal extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "SkipStepSignal";
  }
}
export const isSkipStepSignal = (error: unknown): error is SkipStepSignal =>
  error instanceof SkipStepSignal;

const OK: EntryCheckResult = { ok: true };
const fail = (
  stops: StopReasonCode[],
  message?: string,
  decisionCode?: string
): EntryCheckResult => ({
  ok: false,
  stops,
  ...(message ? { message } : {}),
  ...(decisionCode ? { decisionCode } : {}),
});
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const positiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
const DAY_MS = 24 * 60 * 60 * 1000;
/** حد حجم المرفق الواحد: 7 ميغابايت، كما في applications.submit. */
export const MAX_UPLOAD_BYTES = 7 * 1024 * 1024;
export const MAX_UPLOADS_PER_COMPLETION = 10;
export const ALLOWED_UPLOAD_MIME_TYPES: readonly string[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];
export const MAX_COMPLETION_ITEMS = 20;
export const ACCESS_DENIED_MESSAGE = "لا تملك صلاحية الوصول إلى هذا الطلب.";

const forbidden = (message = ACCESS_DENIED_MESSAGE) =>
  new TRPCError({ code: "FORBIDDEN", message });
const requireApp = (app: LockedApplication | null): LockedApplication => {
  if (!app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "فحص الدخول يحتاج صف الطلب المقفل.",
    });
  return app;
};

// ── علاقة الفاعل بالطلب ──

const APPLICANT_PERMISSIONS: readonly Permission[] = ["application.submit", "application.read.own"];
const PROXY_PERMISSIONS: readonly Permission[] = [
  "application.submitOnBehalf",
  "application.read.submitted",
];

/** صفة الفاعل في الطلب: صاحبه (بصلاحية المتقدم) أو من أدخله بالنيابة (بصلاحية المدخل)، وإلا null. النظام لا صفة له. */
export function partyRelation(
  actor: ActorContext,
  app: Pick<LockedApplication, "applicantUserId" | "submittedByUserId">
): "applicant" | "proxy" | null {
  if (isSystemContext(actor) || !actor.user) return null;
  const id = actor.user.id;
  if (app.applicantUserId === id && hasAnyPermission(actor.user, APPLICANT_PERMISSIONS))
    return "applicant";
  if (
    app.submittedByUserId !== null &&
    app.submittedByUserId !== undefined &&
    app.submittedByUserId === id &&
    hasAnyPermission(actor.user, PROXY_PERMISSIONS)
  )
    return "proxy";
  return null;
}

// ── قراءات مشتركة داخل القفل ──

/** نسخة السياسة المثبتة للطلب. */
export async function selectedVersionOf(
  tx: Tx,
  app: Pick<LockedApplication, "selectedPolicyVersionId">
) {
  if (!app.selectedPolicyVersionId) return null;
  const rows = await tx
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * النسخة المنشورة التي يُقبل عليها التقديم الآن. تمر بـ policyForIntake في server/domain/versionSelection.ts
 * (يختار النسخة هناك بالتاريخ المرجعي)، وتبقى منشورة فقط. النسخة الموقوف قبولها تُعاد ليتحقق validate_against_policy
 * من البيانات عليها، ويوقف T02 الفحص intake_not_suspended.
 */
export async function activeVersionFor(tx: Tx, supportTypeId: number, at: Date = new Date()) {
  const selection = await policyForIntake(tx, { supportTypeId, at });
  const version =
    selection.ok || selection.stop === "intake_suspended" ? selection.policy.version : null;
  return version && version.status === "published" ? version : null;
}

/**
 * «من درس الطلب» (القاعدتان 2 و7): الباحث المسند، وفاعلو أحداث الدراسة، وطالبو الاستكمال، ومنفذو محاولات التحقق، ومن أوصى في حزمة
 * (deliberation_packages.recommendedByUserId)، ومسجلو الأحكام البشرية (human_judgments.recordedByUserId).
 */
export async function loadCaseworkActors(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "assignedCaseWorkerId">
): Promise<number[]> {
  const [events, requests, attempts, packages, judgments] = await Promise.all([
    tx
      .select({ actorUserId: applicationEvents.actorUserId })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, app.id),
          inArray(applicationEvents.eventType, [...CASEWORK_EVENT_TYPES])
        )
      ),
    tx
      .select({ requestedByUserId: completionRequests.requestedByUserId })
      .from(completionRequests)
      .where(
        and(
          eq(completionRequests.applicationId, app.id),
          ne(completionRequests.source, CASEWORK_EXCLUDED_COMPLETION_SOURCE)
        )
      ),
    tx
      .select({ attemptedByUserId: verificationAttempts.attemptedByUserId })
      .from(verificationAttempts)
      .where(eq(verificationAttempts.applicationId, app.id)),
    tx
      .select({ recommendedByUserId: deliberationPackages.recommendedByUserId })
      .from(deliberationPackages)
      .where(eq(deliberationPackages.applicationId, app.id)),
    tx
      .select({ recordedByUserId: humanJudgments.recordedByUserId })
      .from(humanJudgments)
      .where(eq(humanJudgments.applicationId, app.id)),
  ]);
  return caseworkActorsFrom({
    assignedCaseWorkerId: app.assignedCaseWorkerId,
    eventActorIds: events.map(item => item.actorUserId),
    completionRequesterIds: requests.map(item => item.requestedByUserId),
    verificationAttemptActorIds: attempts.map(item => item.attemptedByUserId),
    packageRecommenderIds: packages.map(item => item.recommendedByUserId),
    judgmentRecorderIds: judgments.map(item => item.recordedByUserId),
  });
}

/** آخر قرار نهائي (result ≠ more_information) بالمعرّف. */
export async function latestFinalDecisionOf(tx: Tx, applicationId: number) {
  const rows = await tx
    .select({
      id: applicationDecisions.id,
      result: applicationDecisions.result,
      decidedByUserId: applicationDecisions.decidedByUserId,
    })
    .from(applicationDecisions)
    .where(eq(applicationDecisions.applicationId, applicationId))
    .orderBy(desc(applicationDecisions.id));
  return rows.find(row => (row.result as DecisionResult) !== "more_information") ?? null;
}

/**
 * حواجب دراسة الحالة: مهام مفتوحة وأدلة غير محسومة (caseworkBlockers) برموزها. المهمة غير الملزمة
 * (blocksDecision = 0، taskBlocksDecision في shared/rules/conditionsV2.ts) لا تحجب، كما في حارس القرار النهائي (finalDecisionGuardError).
 */
async function caseworkBlockerResult(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "selectedPolicyVersionId">
): Promise<EntryCheckResult | null> {
  const applicationId = app.id;
  const [allTasks, allEvidence] = await Promise.all([
    tx
      .select({
        status: caseStudyTasks.status,
        title: caseStudyTasks.title,
        blocksDecision: caseStudyTasks.blocksDecision,
      })
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, applicationId)),
    tx
      .select({
        state: applicationEvidence.state,
        title: applicationEvidence.title,
        externalReference: applicationEvidence.externalReference,
      })
      .from(applicationEvidence)
      .where(eq(applicationEvidence.applicationId, applicationId)),
  ]);
  // الدليل المطلوب بشروط نسخة سابقة ولم يصل لا يحجب بعد نقل الطلب إلى النسخة التالية.
  const evidence = currentVersionEvidence(allEvidence, app.selectedPolicyVersionId);
  const tasks = allTasks.filter(task => task.blocksDecision !== 0);
  const reasons = caseworkBlockers(tasks, evidence);
  if (!reasons.length) return null;
  const stops: StopReasonCode[] = [];
  if (tasks.some(task => task.status === "open" || task.status === "in_progress"))
    stops.push("open_mandatory_task");
  if (
    evidence.some(
      item =>
        item.state === "requested" || item.state === "received" || item.state === "conflicting"
    )
  )
    stops.push("evidence_pending");
  return fail(stops, `أكمل عناصر دراسة الحالة أولًا: ${reasons[0]}`);
}

const isTraceable = (fieldSchema: unknown) =>
  (record(fieldSchema) as { traceabilityVersion?: unknown }).traceabilityVersion === 1;

// ── المهل ──

async function deadlineForInput(context: EntryCheckContext) {
  const app = requireApp(context.app);
  const deadlineId = positiveInt(record(context.input).deadlineId);
  if (!deadlineId) return { app, deadline: null as null, deadlineId: null as null };
  const rows = await context.tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.id, deadlineId))
    .limit(1)
    .for("update");
  const deadline = rows[0] ?? null;
  // IDOR: معرّف المهلة من المدخل يُحمَّل في الخادم، وطلبه المشتق يجب أن يكون الطلب المقفل.
  if (deadline && deadline.applicationId !== app.id)
    throw forbidden("المهلة المطلوبة لا تخص هذا الطلب.");
  return { app, deadline, deadlineId };
}
const reminderIndex = (input: unknown): 1 | 2 | null => {
  const index = record(input).index;
  return index === 1 || index === 2 ? index : null;
};

/** المهلة المفتوحة الحالية من النوع (openKey) تحت القفل. */
export async function currentOpenDeadline(
  tx: Tx,
  applicationId: number,
  kind: "completion" | "appeal_window" | "reverification_due" | "entitlement_end"
) {
  const rows = await tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.openKey, `${applicationId}:${kind}`))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

const reminderDue: EntryCheckFn = async context => {
  const { deadline } = await deadlineForInput(context);
  const index = reminderIndex(context.input);
  if (!deadline || !index)
    return fail(["invalid_from_state"], "التذكير يحتاج معرّف مهلة ورقم تذكير (1 أو 2).");
  if (deadline.kind !== "completion" || deadline.status !== "open")
    throw new SkipStepSignal("المهلة لم تعد مفتوحة.");
  const dueAt = index === 1 ? deadline.reminder1DueAt : deadline.reminder2DueAt;
  const sentAt = index === 1 ? deadline.reminder1SentAt : deadline.reminder2SentAt;
  if (sentAt) throw new SkipStepSignal(`التذكير ${index} أُرسل من قبل.`);
  if (!dueAt || context.now.getTime() < dueAt.getTime())
    return fail(["invalid_from_state"], `لم يحن موعد التذكير ${index} بعد.`);
  return OK;
};

const reminderLateOver24h: EntryCheckFn = async context => {
  const { deadline } = await deadlineForInput(context);
  const index = reminderIndex(context.input);
  if (!deadline || !index)
    return fail(["invalid_from_state"], "التمديد التلقائي يحتاج معرّف مهلة ورقم تذكير.");
  const dueAt = index === 1 ? deadline.reminder1DueAt : deadline.reminder2DueAt;
  if (!dueAt || context.now.getTime() - dueAt.getTime() <= DAY_MS)
    return fail(["invalid_from_state"], "لم يتأخر التذكير أكثر من 24 ساعة، فلا تمديد تلقائي.");
  return OK;
};

const currentOpenDeadlineMatches: EntryCheckFn = async context => {
  const { app, deadline } = await deadlineForInput(context);
  if (!deadline) return fail(["invalid_from_state"], "الإغلاق الإداري يحتاج معرّف المهلة.");
  const current = await currentOpenDeadline(context.tx, app.id, "completion");
  // T09: يشترط أن تكون المهلة الممررة هي المفتوحة الحالية، وإلا «يتخطى بلا خطأ» (مُدّدت أو أُغلقت في الأثناء).
  if (!current || current.id !== deadline.id)
    throw new SkipStepSignal("المهلة الممررة لم تعد المهلة المفتوحة الحالية.");
  return OK;
};

const closeTimeReached: EntryCheckFn = async context => {
  const { deadline } = await deadlineForInput(context);
  if (!deadline) return fail(["invalid_from_state"], "الإغلاق الإداري يحتاج معرّف المهلة.");
  const eligibleAt = administrativeCloseEligibleAt(deadline);
  if (!eligibleAt || context.now.getTime() < eligibleAt.getTime())
    return fail(
      ["invalid_from_state"],
      "لم يحن وقت الإغلاق الإداري: يلزم انقضاء المهلة و24 ساعة على الأقل بعد التذكير الثاني."
    );
  return OK;
};

const bothRemindersSent: EntryCheckFn = async context => {
  const { deadline } = await deadlineForInput(context);
  if (!deadline) return fail(["invalid_from_state"], "الإغلاق الإداري يحتاج معرّف المهلة.");
  if (!deadline.reminder1SentAt || !deadline.reminder2SentAt)
    return fail(["invalid_from_state"], "لا إغلاق إداري قبل إرسال التذكيرين كليهما.");
  return OK;
};

const deadlineBelongsToApplication: EntryCheckFn = async context => {
  const { app, deadline } = await deadlineForInput(context);
  if (!deadline) return fail(["invalid_from_state"], "المهلة غير موجودة.");
  const current = await currentOpenDeadline(context.tx, app.id, "completion");
  if (
    deadline.kind !== "completion" ||
    deadline.status !== "open" ||
    !current ||
    current.id !== deadline.id
  )
    return fail(
      ["invalid_from_state"],
      "المهلة ليست مهلة الاستكمال المفتوحة الحالية لهذا الطلب. حدّث الصفحة."
    );
  return OK;
};

const researcherMayExtend: EntryCheckFn = async context =>
  context.config.completion.researcherMayExtend === true
    ? OK
    : fail(
        ["decision_required"],
        "تمديد مهلة الاستكمال غير مسموح في هذا البرنامج. يفعّله إعداد «للباحث تمديد مهلة الاستكمال» في نسخة جديدة.",
        "deadline-extension"
      );

// ── الاستكمال ──

const completionItemsDefined: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const items = record(context.input).items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_COMPLETION_ITEMS)
    return fail(
      ["unmapped_option"],
      `حدد من 1 إلى ${MAX_COMPLETION_ITEMS} بندًا من القائمة المعرّفة.`
    );
  const version = await selectedVersionOf(context.tx, app);
  const fieldIds = new Set(
    ((record(version?.fieldSchema).fields as Array<{ id?: unknown }> | undefined) ?? []).map(
      field => String(field.id ?? "")
    )
  );
  const codes = new Set<string>();
  for (const raw of items) {
    const item = record(raw);
    const code = typeof item.code === "string" ? item.code.trim() : "";
    const label = typeof item.labelAr === "string" ? item.labelAr.trim() : "";
    const how = typeof item.howToSubmitAr === "string" ? item.howToSubmitAr.trim() : "";
    if (!code || !label || !how || codes.has(code))
      return fail(["unmapped_option"], "لكل بند رمز فريد واسم عربي وطريقة تقديم.");
    codes.add(code);
    const documentType = typeof item.documentType === "string" ? item.documentType.trim() : "";
    const factKey = typeof item.factKey === "string" ? item.factKey.trim() : "";
    // T05: البنود من قائمة معرّفة (نوع مستند، أو حقيقة في النسخة).
    if (!documentType && !factKey)
      return fail(
        ["unmapped_option"],
        `البند «${label}» يجب أن يكون نوع مستند أو حقيقة معرّفة في نسخة السياسة.`
      );
    if (documentType && !/^[a-z][a-z0-9_]{0,63}$/.test(documentType))
      return fail(["unmapped_option"], `نوع المستند في البند «${label}» غير معرّف.`);
    if (factKey && !fieldIds.has(factKey))
      return fail(
        ["unmapped_option"],
        `الحقيقة في البند «${label}» غير معرّفة في نسخة سياسة الطلب.`
      );
  }
  return OK;
};

/**
 * T05 من «ناقص»: لا يُستبدل إلا طلب الاستكمال المرحّل (legacy_migration) وحده؛ طلب الباحث أو القرار المفتوح بمهلته يبقى
 * حتى يُرسل المتقدم المطلوب أو تنقضي المهلة. ومن غير «ناقص» لا قيد (البطاقة تلغي أي طلب مفتوح كما كانت).
 */
export const LEGACY_REPLACE_ONLY_MESSAGE =
  "يوجد طلب استكمال مفتوح بمهلة سارية بانتظار المتقدم. لا يُستبدل إلا طلب الاستكمال المرحّل العام؛ انتظر ما يرسله المتقدم أو انقضاء المهلة.";
const onlyLegacyCompletionOpen: EntryCheckFn = async context => {
  if (context.axes.verification !== "incomplete") return OK;
  const app = requireApp(context.app);
  const open = await context.tx
    .select({ id: completionRequests.id, source: completionRequests.source })
    .from(completionRequests)
    .where(and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open")))
    .for("update");
  if (!open.length || open.some(request => request.source !== "legacy_migration"))
    return fail(["invalid_from_state"], LEGACY_REPLACE_ONLY_MESSAGE);
  return OK;
};

async function completionRequestForInput(context: EntryCheckContext) {
  const app = requireApp(context.app);
  const id = positiveInt(record(context.input).completionRequestId);
  if (!id) return { app, request: null as null };
  const rows = await context.tx
    .select()
    .from(completionRequests)
    .where(eq(completionRequests.id, id))
    .limit(1)
    .for("update");
  const request = rows[0] ?? null;
  if (request && request.applicationId !== app.id)
    throw forbidden("طلب الاستكمال لا يخص هذا الطلب.");
  return { app, request };
}

const completionRequestOpenForApplication: EntryCheckFn = async context => {
  const { request } = await completionRequestForInput(context);
  if (!request) return fail(["invalid_from_state"], "طلب الاستكمال غير موجود.");
  if (request.status !== "open")
    return fail(["invalid_from_state"], "طلب الاستكمال لم يعد مفتوحًا. حدّث الصفحة.");
  return OK;
};

async function stagedUploadsOf(context: EntryCheckContext) {
  const { app, request } = await completionRequestForInput(context);
  if (!request)
    return { app, request, staged: [] as Array<typeof applicationDocuments.$inferSelect> };
  const linked = await context.tx
    .select()
    .from(applicationDocuments)
    .where(eq(applicationDocuments.completionRequestId, request.id));
  if (linked.some(document => document.applicationId !== app.id))
    throw forbidden("مرفق مرحلي لا يخص هذا الطلب.");
  return { app, request, staged: linked.filter(document => document.uploadState === "staged") };
}

const stagedUploadsLinked: EntryCheckFn = async context => {
  const { request, staged } = await stagedUploadsOf(context);
  if (!request) return fail(["invalid_from_state"], "طلب الاستكمال غير موجود.");
  const codes = new Set((request.items ?? []).map(item => item.code));
  const orphan = staged.find(
    document => !document.completionItemCode || !codes.has(document.completionItemCode)
  );
  if (orphan)
    return fail(["invalid_from_state"], "مرفق مرحلي غير مرتبط ببند من بنود طلب الاستكمال.");
  return OK;
};

const uploadLimits: EntryCheckFn = async context => {
  const { staged } = await stagedUploadsOf(context);
  if (staged.length > MAX_UPLOADS_PER_COMPLETION)
    return fail(
      ["invalid_from_state"],
      `الحد الأعلى ${MAX_UPLOADS_PER_COMPLETION} مرفقات لطلب الاستكمال الواحد.`
    );
  const tooLarge = staged.find(
    document =>
      document.sizeBytes > MAX_UPLOAD_BYTES ||
      !ALLOWED_UPLOAD_MIME_TYPES.includes(document.mimeType)
  );
  if (tooLarge)
    return fail(
      ["invalid_from_state"],
      `المرفق «${tooLarge.originalFilename}» يتجاوز 7 ميغابايت أو نوعه غير مقبول (PDF أو JPEG أو PNG).`
    );
  return OK;
};

// ── التقديم ──

const partyOfApplication: EntryCheckFn = async context => {
  if (isSystemContext(context.actor)) throw forbidden("هذا الإجراء للطرف في الطلب وحده.");
  // T01 لطلب جديد: المعالج يدرج الصف باسم الفاعل نفسه، فلا صف يُفحص قبله.
  if (!context.app) return OK;
  if (!partyRelation(context.actor, context.app)) throw forbidden();
  return OK;
};

const proxySubmissionRules: EntryCheckFn = async context => {
  if (!context.app) return OK;
  // المدخل بالنيابة لا يكون صاحب الطلب نفسه (DISJOINT_APPLICANT_SIDE في transitions.ts).
  if (
    context.app.submittedByUserId !== null &&
    context.app.submittedByUserId === context.app.applicantUserId
  )
    return fail(["party_conflict"], "لا يكون مدخل الطلب بالنيابة هو صاحب الطلب نفسه.");
  return OK;
};

const policyEffectiveAtReferenceDate: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const version = await activeVersionFor(context.tx, app.supportTypeId, context.now);
  if (!version)
    return fail(["policy_not_effective"], "لا توجد نسخة سياسة منشورة نشطة لهذا النوع من الدعم.");
  if (version.effectiveFrom && version.effectiveFrom.getTime() > context.now.getTime())
    return fail(["policy_not_effective"], "نسخة السياسة النشطة لم يبدأ سريانها بعد.");
  return OK;
};

const validateAgainstPolicy: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const version = await activeVersionFor(context.tx, app.supportTypeId, context.now);
  if (!version)
    return fail(["policy_not_effective"], "لا توجد نسخة سياسة منشورة نشطة لهذا النوع من الدعم.");
  // ملف الطلب وحده: مرفق اعتراض لم يُقبل لا يستوفي مستندًا مطلوبًا.
  const stored = await context.tx
    .select({
      documentType: applicationDocuments.documentType,
      uploadState: applicationDocuments.uploadState,
    })
    .from(applicationDocuments)
    .where(fileDocumentsWhere(app.id));
  const incoming = record(context.input).documents;
  const documentTypes = [
    ...stored
      .filter(document => document.uploadState !== "staged")
      .map(document => document.documentType),
    ...(Array.isArray(incoming)
      ? incoming.map(document => String(record(document).documentType ?? "")).filter(Boolean)
      : []),
  ];
  const result = validateApplicationAgainstPolicy(
    record(app.applicantData),
    documentTypes,
    record(version.fieldSchema) as PolicyFieldSchema
  );
  if (!result.valid) return fail(["missing_data"], result.message ?? undefined);
  return OK;
};

/** وقف القبول على النسخة السارية (criteria.suspendIntake) يوقف T02 بـ intake_suspended. الاختيار من versionSelection.ts. */
const intakeNotSuspended: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const selection = await policyForIntake(context.tx, {
    supportTypeId: app.supportTypeId,
    at: context.now,
  });
  return !selection.ok && selection.stop === "intake_suspended"
    ? fail(["intake_suspended"], selection.message)
    : OK;
};

/** إشعار المستفيد عند فعل المدخل بالنيابة مضمون بقاعدة beneficiary_if_proxy_actor، ويُحفظ onBehalf=1 في الحدث (المنفّذ). */
const proxyFilingNotice: EntryCheckFn = async () => OK;

// ── الحراس القائمة (T11 وT20i وT22) ──

const rowLockedMutable: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const finalError = finalStateMutationError(app.state);
  if (
    finalError ||
    app.requestStatus === "decided" ||
    app.requestStatus === "withdrawn" ||
    app.requestStatus === "administratively_closed"
  )
    return fail(["final_state_locked"], finalError ?? undefined);
  return OK;
};

const legacyVerifyGuards: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const finalError = finalStateMutationError(app.state);
  if (finalError) return fail(["final_state_locked"], finalError);
  const blockers = await caseworkBlockerResult(context.tx, app);
  if (blockers) return blockers;
  const version = await selectedVersionOf(context.tx, app);
  if (!version) return fail(["policy_not_effective"], "لا توجد نسخة معيار مثبتة لهذا الطلب.");
  if (isTraceable(version.fieldSchema))
    return fail(
      ["invalid_from_state"],
      "هذه سياسة متتبعة. سجّل الحقائق والأدلة في مساحة دراسة الحالة ثم استخدم «اعتماد الحقائق وإعادة قراءة السياسة» بدل شاشة التحقق القديمة."
    );
  return OK;
};

/**
 * الجزء الذي لا يعتمد على المدخل من حراس decide القائمة (في applications.ts): حالة قابلة للقرار، ولا حواجب دراسة، ونسخة مثبتة،
 * وإعادة فتح موثقة للقرار النهائي الأحدث، واعتماد الحقائق للسياسة المتتبعة. أما ما يعتمد على المدخل (التصويت والاستثناء والمرفقات
 * للقرار النهائي وأهلية التقييم) فيبقى في معالج T20i، ويوقفه بـ WorkflowStopError.
 */
const legacyDecisionGuards: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  if (isDecisionLockedState(app.state))
    return fail(["final_state_locked"], decisionStateError(app.state) ?? undefined);
  if (!isDecidableState(app.state))
    return fail(["invalid_from_state"], decisionStateError(app.state) ?? undefined);
  const blockers = await caseworkBlockerResult(context.tx, app);
  if (blockers) return blockers;
  const version = await selectedVersionOf(context.tx, app);
  if (!version) return fail(["policy_not_effective"], "لا يمكن اتخاذ قرار بلا نسخة معيار مثبتة.");
  const latestFinal = await latestFinalDecisionOf(context.tx, app.id);
  if (latestFinal) {
    const open = await context.tx
      .select({ originalDecisionId: applicationDecisionReopenings.originalDecisionId })
      .from(applicationDecisionReopenings)
      .where(
        and(
          eq(applicationDecisionReopenings.applicationId, app.id),
          eq(applicationDecisionReopenings.status, "open")
        )
      )
      .limit(1);
    if (!open[0] || open[0].originalDecisionId !== latestFinal.id)
      return fail(
        ["reopening_required"],
        "لا يمكن تسجيل قرار بديل إلا بعد إعادة فتح موثقة للقرار النهائي الأحدث."
      );
  }
  if (isTraceable(version.fieldSchema)) {
    const applied = await context.tx
      .select({ id: applicationEvents.id })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, app.id),
          eq(applicationEvents.eventType, "casework_policy_applied")
        )
      )
      .limit(1);
    if (!applied[0])
      return fail(
        ["evidence_pending"],
        "لا يمكن اتخاذ قرار لسياسة متتبعة قبل تسجيل الحقائق والأدلة وإعادة قراءة السياسة من مساحة دراسة الحالة."
      );
  }
  return OK;
};

const legacyReopenGuards: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  if (!isDecisionLockedState(app.state))
    return fail(["invalid_from_state"], "لا يعاد فتح القرار إلا بعد وجود حالة نهائية محفوظة.");
  const latestFinal = await latestFinalDecisionOf(context.tx, app.id);
  if (!latestFinal) return fail(["invalid_from_state"], "لا يوجد قرار نهائي محفوظ لإعادة فتحه.");
  const open = await context.tx
    .select({ id: applicationDecisionReopenings.id })
    .from(applicationDecisionReopenings)
    .where(
      and(
        eq(applicationDecisionReopenings.applicationId, app.id),
        eq(applicationDecisionReopenings.status, "open")
      )
    )
    .limit(1);
  if (open[0])
    return fail(
      ["invalid_from_state"],
      "توجد إعادة فتح نشطة لهذه الحالة. أكملها قبل إنشاء إعادة فتح أخرى."
    );
  return OK;
};

/**
 * فحص evidence_validity في server/domain/evidenceValidity.ts، وINCOME_DOCUMENT_TYPES يُصدَّر من هنا لمن يستورده مع الفحوص.
 */
export { INCOME_DOCUMENT_TYPES } from "../domain/evidenceValidity";

/** فحص بديل يفشل مغلقًا لأي فحص لم يُكتب بعد؛ لا تستعمله الآن أي بطاقة مفعّلة. */
const notInPhase: EntryCheckFn = async () =>
  fail(["invalid_from_state"], "هذا الفحص يُفعَّل مع بطاقته في مرحلتها اللاحقة.");

/**
 * T18 material_change: فحص على مدخل الخطوة وحده، لا إعادة تقييم. قرار «جوهري أم لا» يُتخذ في مكان واحد هو
 * assessDataChange (dataChanged.ts)، وT18 لا يجريها إلا المنفّذ بسياق نظام. فيمر الفحص إن كان forced = true (T05 في in_preparation،
 * أو تحقق غير مكتمل في awaiting_*) أو كانت reasons غير فارغة (نتيجة isMaterialChange)، وإلا package_stale.
 */
const materialChange: EntryCheckFn = async ({ input }) => {
  const value = record(input);
  const reasons = Array.isArray(value.reasons)
    ? value.reasons.filter(reason => typeof reason === "string" && reason.length > 0)
    : [];
  if (value.forced === true || reasons.length > 0) return OK;
  return fail(
    ["package_stale"],
    "لا يُلغى ملف العرض إلا لتغيّر جوهري مسبَّب في الطلب أو بإلغاء مفروض."
  );
};

// ── الإحالة والجولة والقرار والمنفعة ──
// اصطلاحات المدخل: packageId (T14 وT15)، roundId (T15 وT16 وT17 وT20)، value وreason (T15 وT17)، closeWithoutResultReason (T16)،
// result وexceptionReason وdelegationId (T20)، recommendedAmount (T13)، proposedAmount (T23)، proposalId وproposalHash (T24 إلى T26).
// كل معرّف مورد يُحمَّل هنا في الخادم ويُشتق منه الطلب، فمعرّف لطلب آخر FORBIDDEN (IDOR).

const actorIdOf = (context: Pick<EntryCheckContext, "actor">): number | null =>
  isSystemContext(context.actor) ? null : (context.actor.user?.id ?? null);
const nonEmptyText = (value: unknown, min: number) =>
  typeof value === "string" && value.trim().length >= min;
const isRecused = (recusal: string | null | undefined) =>
  recusal === "declared" || recusal === "auto";
const memberSnapshotOf = (round: Pick<RoundRow, "memberSnapshot">): RoundMemberSnapshotEntry[] =>
  Array.isArray(round.memberSnapshot) ? (round.memberSnapshot as RoundMemberSnapshotEntry[]) : [];
const activeAt = (row: { effectiveFrom: Date; effectiveTo: Date | null }, now: Date) =>
  row.effectiveFrom.getTime() <= now.getTime() &&
  (!row.effectiveTo || row.effectiveTo.getTime() > now.getTime());

/** الجولة من المدخل (roundId) لطلب الفحص، أو null. */
async function inputRound(context: EntryCheckContext): Promise<RoundRow | null> {
  const app = requireApp(context.app);
  return roundForApplication(context.tx, record(context.input).roundId, app.id);
}

/** صف مشارك الفاعل في الجولة (الحضور والإفصاح والتنحي). */
async function participantOf(tx: Tx, roundId: number, userId: number) {
  const rows = await tx
    .select()
    .from(deliberationParticipants)
    .where(
      and(
        eq(deliberationParticipants.roundId, roundId),
        eq(deliberationParticipants.userId, userId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

/** احتساب الجولة الآن (tally) من لقطة الأعضاء والمشاركين والأصوات السارية، وصوت الترجيح منفصلًا. */
async function roundTallyOf(tx: Tx, round: RoundRow, app: LockedApplication) {
  const [participants, votes, caseworkActors] = await Promise.all([
    tx
      .select()
      .from(deliberationParticipants)
      .where(eq(deliberationParticipants.roundId, round.id)),
    tx
      .select({
        voterUserId: committeeVotes.voterUserId,
        value: committeeVotes.value,
        isCastingVote: committeeVotes.isCastingVote,
      })
      .from(committeeVotes)
      .where(and(eq(committeeVotes.roundId, round.id), isNull(committeeVotes.invalidatedAt))),
    loadCaseworkActors(tx, app),
  ]);
  const policy = roundVotePolicy(round);
  const entries: TallyParticipant[] = memberSnapshotOf(round).map(member => {
    const participant = participants.find(item => item.userId === member.userId);
    const vote = votes.find(item => item.voterUserId === member.userId && item.isCastingVote === 0);
    // من صار طرفًا أو دارسًا بعد الفتح يُحسب متنحيًا هنا كما ينحّيه المعالج تحت القفل قبل احتسابه، فلا يفترق حكم الفحص عن المعالج.
    const late =
      !isRecused(participant?.recusal) &&
      autoRecusalReason(member.userId, { parties: app, caseworkActors, policy }) !== null;
    return {
      userId: member.userId,
      memberRole: member.memberRole,
      attendance: participant?.attendance ?? null,
      recusal: late ? "auto" : (participant?.recusal ?? null),
      vote: vote?.value ?? null,
    };
  });
  const casting = votes.find(item => item.isCastingVote === 1);
  const [committee] = await tx
    .select({ officialSize: committees.officialSize })
    .from(committees)
    .where(eq(committees.id, round.committeeId))
    .limit(1);
  return tally({
    councilSize: round.councilSize,
    participants: entries,
    policy: roundVotePolicy(round),
    castingVote: casting ? { value: casting.value } : null,
    councilSizeBasis: roundCouncilSizeBasis(round, committee ?? null),
  });
}

/** حواجب الدراسة الملزمة (blocksDecision = 1): المهام غير الملزمة لا تحجب. */
async function bindingCaseworkBlockers(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "selectedPolicyVersionId">
): Promise<EntryCheckResult | null> {
  const applicationId = app.id;
  const [tasks, allEvidence] = await Promise.all([
    tx
      .select({
        status: caseStudyTasks.status,
        title: caseStudyTasks.title,
        blocksDecision: caseStudyTasks.blocksDecision,
      })
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, applicationId)),
    tx
      .select({
        state: applicationEvidence.state,
        title: applicationEvidence.title,
        externalReference: applicationEvidence.externalReference,
      })
      .from(applicationEvidence)
      .where(eq(applicationEvidence.applicationId, applicationId)),
  ]);
  // كما في caseworkBlockerResult: الدليل المطلوب بشروط نسخة سابقة لا يحجب.
  const evidence = currentVersionEvidence(allEvidence, app.selectedPolicyVersionId);
  const binding = tasks.filter(task => task.blocksDecision !== 0);
  const reasons = caseworkBlockers(binding, evidence);
  if (!reasons.length) return null;
  const stops: StopReasonCode[] = [];
  if (binding.some(task => task.status === "open" || task.status === "in_progress"))
    stops.push("open_mandatory_task");
  if (
    evidence.some(
      item =>
        item.state === "requested" || item.state === "received" || item.state === "conflicting"
    )
  )
    stops.push("evidence_pending");
  return fail(stops, `أكمل عناصر دراسة الحالة أولًا: ${reasons[0]}`);
}

/** رموز «قرار مطلوب» في مخرج تقييم v2 (outputs.decisionRequired). v1 لا مخرج له. */
const triggeredDecisionCodes = (outputs: unknown): string[] => {
  const list = record(outputs).decisionRequired;
  return Array.isArray(list)
    ? Array.from(
        new Set(
          list
            .map(item => (typeof item === "string" ? item : String(record(item).code ?? "")))
            .filter(Boolean)
        )
      )
    : [];
};

/** لقطة بوابة العرض لآخر تقييم ملتزم، بإعداد البوابة في نسخة الطلب (gate.ts). */
async function currentPresentationGate(context: EntryCheckContext) {
  const app = requireApp(context.app);
  const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
  return presentationGate({
    preVoteScore: evaluation ? preVoteScoreOf(evaluation) : null,
    config: context.config.presentationGate,
    amountBelowMinimum: amountBelowMinimumOf(evaluation),
  });
}

// T13 refer_to_committee

/** لا حواجب دراسة ملزمة، ولا رمز «قرار مطلوب» مفتوح في التقييم الأخير يحجب الإحالة. */
const noDecisionBlockers: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const blockers = await bindingCaseworkBlockers(context.tx, app);
  if (blockers) return blockers;
  const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
  // صف v2 بلا مخرجاته لا يُقرأ «بلا رموز»؛ يُرفض مغلقًا حتى يعيد الباحث قراءة السياسة.
  if (evaluation && isV2EvaluationWithoutOutputs(evaluation))
    return fail(["package_stale"], V2_EVALUATION_WITHOUT_OUTPUTS_MESSAGE);
  for (const code of triggeredDecisionCodes(evaluation?.outputs)) {
    if (await decisionCodeOpen(context.tx, code, context.now))
      return fail(
        ["decision_required"],
        `يتوقف تقييم هذا الطلب على قرار مؤسسي لم يُحسم («${decisionTitleAr(code)}»)، فلا يُحال قبل حسمه.`,
        code
      );
  }
  return OK;
};

const presentationGateReachable: EntryCheckFn = async context => {
  const gate = await currentPresentationGate(context);
  if (!presentationGateBlocks(gate)) return OK;
  return fail(
    ["presentation_gate_below"],
    gate?.amountBelowMinimum
      ? BELOW_MINIMUM_GATE_MESSAGE
      : "لا يبلغ الطلب حد العرض على اللجنة ولو بأقصى نقاط التصويت. يسجّل الرئيس قرار عدم العرض."
  );
};

export const STALE_GATE_EVALUATION_MESSAGE =
  "تغيرت بيانات الطلب بعد آخر تقييم، فلا يُبنى قرار عدم العرض على تقييم قديم. يعيد الباحث قراءة السياسة ثم يُسجَّل القرار.";

/**
 * T21: البوابة تمنع العرض فعلًا (reachable === false) على تقييم ملتزم بمطابقة dataRevision الحالي: قرار سلبي نهائي لا يُبنى
 * على تقييم تغيرت بعده الحقائق أو الأدلة (package_stale). null وmode none ولا تقييم: invalid_from_state.
 */
const presentationGateUnreachable: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
  if (!evaluation) return fail(["invalid_from_state"], STALE_GATE_EVALUATION_MESSAGE);
  // التقييم القديم سببه الأدق package_stale (تغيّرت البيانات بعده)، لا «الوضع لا يسمح».
  if (evaluation.dataRevision !== app.dataRevision)
    return fail(["package_stale"], STALE_GATE_EVALUATION_MESSAGE);
  const gate = presentationGate({
    preVoteScore: preVoteScoreOf(evaluation),
    config: context.config.presentationGate,
    amountBelowMinimum: amountBelowMinimumOf(evaluation),
  });
  return presentationGateBlocks(gate)
    ? OK
    : fail(
        ["invalid_from_state"],
        "قرار عدم العرض لطلب لا يبلغ حد العرض وحده؛ هذا الطلب يُحال إلى اللجنة."
      );
};

/** آخر تقييم غير مبدئي على dataRevision الحالي. */
const evaluationFresh: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
  if (!evaluation || evaluation.dataRevision !== app.dataRevision)
    return fail(
      ["package_stale"],
      "تغيرت بيانات الطلب بعد آخر تقييم. أعد التحقق أو أعد قراءة السياسة قبل الإحالة."
    );
  return OK;
};

/** المبلغ الموصى به إلزامي لأنماط مبلغ اللجنة، وفي النفقة الجدولية حين لا يوجد ناتج جدولي. */
const recommendedAmountRequired: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  if (!app.selectedPolicyVersionId) return OK;
  const rules = await context.tx
    .select({ benefitType: benefitRules.benefitType })
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, app.selectedPolicyVersionId))
    .limit(1);
  const type = String(rules[0]?.benefitType ?? "");
  const amount = record(context.input).recommendedAmount;
  const given = amount !== null && amount !== undefined && amount !== "";
  if (given) return OK;
  if (type === "committee_amount_within_cap" || type === "gap_after_insurance")
    return fail(
      ["missing_data"],
      "المبلغ الموصى به إلزامي في هذا النمط؛ تقرره اللجنة على توصية الباحث."
    );
  if (type === "table_lookup") {
    const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
    if (record(record(evaluation?.outputs).amount).tableAmount == null)
      return fail(
        ["missing_data"],
        "لا ناتج جدوليًا لهذا الطلب (خارج نطاق الجدول)، فالمبلغ الموصى به إلزامي."
      );
  }
  return OK;
};

// T14 open_voting وT20 record_decision: الحزمة

/** حزمة البطاقة: T14 من المدخل packageId (IDOR)، وT20 حزمة جولة القرار. */
async function cardPackage(context: EntryCheckContext): Promise<PackageRow | null> {
  const app = requireApp(context.app);
  if (context.card.key === "open_voting") {
    const id = positiveInt(record(context.input).packageId);
    if (!id) return null;
    const rows = await context.tx
      .select()
      .from(deliberationPackages)
      .where(eq(deliberationPackages.id, id))
      .limit(1);
    const pkg = rows[0] ?? null;
    if (pkg && pkg.applicationId !== app.id) throw forbidden("ملف العرض المطلوب لا يخص هذا الطلب.");
    return pkg;
  }
  return (await decisionRoundOf(context.tx, app, record(context.input).roundId))?.pkg ?? null;
}

const latestPackageNotSuperseded: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const [pkg, latest] = await Promise.all([
    cardPackage(context),
    latestActivePackageOf(context.tx, app.id),
  ]);
  if (!pkg || pkg.supersededAt || !latest || latest.id !== pkg.id)
    return fail(["package_stale"], "استُبدل ملف العرض أو لم يعد الأحدث. يُحيل الباحث الطلب من جديد.");
  return OK;
};

/** القرار لا يصدر على بيانات لم يصوّت عليها الأعضاء: بلا استثناء ولو كان التغيير غير جوهري. */
const packageDataRevisionMatches: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const pkg = await cardPackage(context);
  if (!pkg || pkg.dataRevision !== app.dataRevision)
    return fail(
      ["package_stale"],
      "تغيرت بيانات الطلب بعد تثبيت ملف العرض، فلا يُبنى عليه تصويت ولا قرار. يمر الطلب بإحالة جديدة ثم جولة جديدة."
    );
  return OK;
};

/** N >= 1: الحجم الرسمي للجنة، وإلا عدد العضويات السارية الآن. */
const councilSizePositive: EntryCheckFn = async context => {
  const committeeId = await committeeIdByCode(
    context.tx,
    context.config.voting.committeeCode || "main"
  );
  if (!committeeId) return fail(["committee_empty"], "لجنة سياسة التصويت غير موجودة.");
  const [committee] = await context.tx
    .select({ officialSize: committees.officialSize, isActive: committees.isActive })
    .from(committees)
    .where(eq(committees.id, committeeId))
    .limit(1);
  const active = (await committeeMembershipRecords(context.tx, committeeId)).filter(item =>
    activeAt(item, context.now)
  ).length;
  const size = committee?.officialSize ?? active;
  if (!committee?.isActive || size < 1 || active < 1)
    return fail(
      ["committee_empty"],
      "لا أعضاء سارون في لجنة الجولة. يمنح صاحب الاعتماد العضويات أولًا."
    );
  return OK;
};

const votingPolicyComplete: EntryCheckFn = async context => {
  const issues = votePolicyIssues(context.config.voting);
  return issues.length
    ? fail(["vote_policy_incomplete"], `سياسة التصويت في نسخة الطلب غير مكتملة: ${issues[0]}`)
    : OK;
};

/**
 * نقل الطلبات القائمة إلى النسخة التالية: نسخة الطلب موقوف قبولها بمصير «تُعاد الدراسة على النسخة التالية» (versionTransitionOf).
 *  - قبل سريان النسخة التالية (waiting): لا إحالة ولا تصويت ولا قرار (T13 وT14 وT15 وT16 وT17 وT20 وT20i وT21)، ويستمر جمع الوقائع: T11 وT12
 *    متاحتان وT05 وT06 وT19 وT20b بلا هذا الفحص.
 *  - بعد سريانها وقبل النقل (move_pending): يتوقف معها T11 وT12 أيضًا، فلا يُقرأ الطلب بالنسخة القديمة. تنقله المهمة خلال دقائق.
 * يقرأ صف النسخة بقفل مشترك تحت قفل الطلب، فلا يمر إجراء في الفجوة بين الإيقاف وتشغيل المهمة.
 */
const VERSION_WAITING_ALLOWED: readonly string[] = ["record_verification", "apply_policy"];
const versionTransitionClear: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const state = await versionTransitionOf(context.tx, app, context.now, { lock: true });
  if (state.kind === "none") return OK;
  if (state.kind === "move_pending")
    return fail(["version_move_pending"], STOP_REASONS.version_move_pending.staffMessageAr);
  if (VERSION_WAITING_ALLOWED.includes(context.card.key)) return OK;
  return fail(
    ["awaiting_successor_version"],
    STOP_REASONS.awaiting_successor_version.staffMessageAr
  );
};

const versionPinned: EntryCheckFn = async context =>
  isVersionPinned(requireApp(context.app))
    ? OK
    : fail(["version_not_pinned"], "لم تُثبَّت نسخة السياسة لهذا الطلب بعد، فلا تُفتح جولة عليه.");

// T15 cast_vote

const voterInSnapshot: EntryCheckFn = async context => {
  const round = await inputRound(context);
  if (!round || round.status !== "open") return fail(["round_not_open"], "الجولة ليست مفتوحة.");
  const actorId = actorIdOf(context);
  if (actorId === null || !memberSnapshotOf(round).some(member => member.userId === actorId))
    return fail(["not_round_member"], "لست ضمن أعضاء هذه الجولة عند فتحها.");
  return OK;
};

const accountActive: EntryCheckFn = async context => {
  const actorId = actorIdOf(context);
  if (actorId === null) return fail(["account_inactive"]);
  const rows = await context.tx
    .select({ disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, actorId))
    .limit(1);
  return !rows[0] || rows[0].disabledAt ? fail(["account_inactive"], "الحساب معطّل، فلا يصوّت.") : OK;
};

const voterPresent: EntryCheckFn = async context => {
  const round = await inputRound(context);
  const actorId = actorIdOf(context);
  if (!round || actorId === null) return fail(["invalid_from_state"]);
  const participant = await participantOf(context.tx, round.id, actorId);
  return participant?.attendance === "present"
    ? OK
    : fail(["voter_not_present"], "لم يُسجَّل حضورك في الجولة بعد.");
};

const voterDisclosedNotRecused: EntryCheckFn = async context => {
  const round = await inputRound(context);
  const actorId = actorIdOf(context);
  if (!round || actorId === null) return fail(["invalid_from_state"]);
  const participant = await participantOf(context.tx, round.id, actorId);
  if (isRecused(participant?.recusal))
    return fail(["recused"], "أنت متنحٍّ في هذه الجولة، فلا تصوّت.");
  if (!participant?.disclosedAt)
    return fail(["disclosure_required"], "أفصح عن أي تعارض مصالح قبل التصويت.");
  return OK;
};

/** الصوت على الحزمة المجمّدة نفسها: packageId في المدخل = حزمة الجولة، وغير منسوخة. */
const packageMatchesRound: EntryCheckFn = async context => {
  const round = await inputRound(context);
  if (!round) return fail(["invalid_from_state"]);
  const packageId = positiveInt(record(context.input).packageId);
  const rows = packageId
    ? await context.tx
        .select({ id: deliberationPackages.id, supersededAt: deliberationPackages.supersededAt })
        .from(deliberationPackages)
        .where(eq(deliberationPackages.id, round.packageId))
        .limit(1)
    : [];
  if (!packageId || packageId !== round.packageId || !rows[0] || rows[0].supersededAt)
    return fail(["package_stale"], "ملف العرض الظاهر لديك ليس ملف الجولة الحالية. حدّث الصفحة.");
  return OK;
};

/** القاعدة 7 لحظة التصويت داخل القفل، على الأطراف والدارسين الحاليين. */
async function voterRecusalReason(context: EntryCheckContext): Promise<string | null> {
  const app = requireApp(context.app);
  const actorId = actorIdOf(context);
  const round = await inputRound(context);
  if (actorId === null || !round) return null;
  return voterRecusalError(actorId, {
    parties: app,
    caseworkActors: await loadCaseworkActors(context.tx, app),
    policy: roundVotePolicy(round),
  });
}
const voterRecusalRecheck: EntryCheckFn = async context => {
  const reason = await voterRecusalReason(context);
  return reason ? fail(["recused"], reason) : OK;
};

// T16 close_round وT17 cast_tiebreak

/**
 * هل يستطيع رئيس في لقطة الجولة أن يرجّح الآن ؟ castingChairCanAct بعضويات لجنة الجولة السارية الآن وبالدارسين الحاليين
 * (loadCaseworkActors، المحمّل نفسه في SoD لـ T17)، فيتفق حكم الإغلاق (T16) مع حكم الترجيح (T17). يستورده committee.ts أيضًا.
 */
export async function castingChairCanActFor(
  tx: Tx,
  round: Pick<RoundRow, "id" | "committeeId" | "memberSnapshot" | "votePolicySnapshot">,
  app: Pick<
    LockedApplication,
    "id" | "assignedCaseWorkerId" | "applicantUserId" | "submittedByUserId"
  >,
  now: Date
): Promise<boolean> {
  const [participants, memberships, caseworkActors] = await Promise.all([
    tx
      .select()
      .from(deliberationParticipants)
      .where(eq(deliberationParticipants.roundId, round.id)),
    committeeMembershipRecords(tx, round.committeeId),
    loadCaseworkActors(tx, app),
  ]);
  const entries: TallyParticipant[] = memberSnapshotOf(round as RoundRow).map(member => {
    const participant = participants.find(item => item.userId === member.userId);
    return {
      userId: member.userId,
      memberRole: member.memberRole,
      attendance: participant?.attendance ?? null,
      recusal: participant?.recusal ?? null,
      vote: null,
    };
  });
  return castingChairCanAct({
    participants: entries,
    committeeId: round.committeeId,
    committeeMemberships: memberships,
    parties: {
      applicantUserId: app.applicantUserId,
      submittedByUserId: app.submittedByUserId ?? null,
    },
    caseworkActors,
    policy: roundVotePolicy(round as RoundRow),
    now,
  });
}

const tallyComputed: EntryCheckFn = async context => {
  const round = await inputRound(context);
  if (!round || round.status !== "open") return fail(["round_not_open"], "الجولة ليست مفتوحة.");
  if (nonEmptyText(record(context.input).closeWithoutResultReason, 1)) return OK;
  const result = await roundTallyOf(context.tx, round, requireApp(context.app));
  const canAct =
    result.category === "tie" && result.castingVoteAvailable && !result.castingVoteUsed
      ? await castingChairCanActFor(context.tx, round, requireApp(context.app), context.now)
      : false;
  const check = closeRoundCheck(result, { withoutResult: false, castingChairCanAct: canAct });
  return check.ok ? OK : fail([check.stop], check.messageAr);
};

const closeWithoutResultAllowed: EntryCheckFn = async context => {
  if (!nonEmptyText(record(context.input).closeWithoutResultReason, 1)) return OK;
  const round = await inputRound(context);
  if (!round || round.status !== "open") return fail(["invalid_from_state"]);
  const check = closeRoundCheck(await roundTallyOf(context.tx, round, requireApp(context.app)), {
    withoutResult: true,
  });
  return check.ok ? OK : fail(["close_without_result_refused"], check.messageAr);
};

const castingVoteEnabled: EntryCheckFn = async context => {
  const round = await inputRound(context);
  if (!round || round.status !== "open") return fail(["round_not_open"], "الجولة ليست مفتوحة.");
  const check = castingVoteCheck(await roundTallyOf(context.tx, round, requireApp(context.app)));
  return check.ok ? OK : fail(["tie_no_casting"], check.messageAr);
};

const chairNotRecused: EntryCheckFn = async context => {
  const round = await inputRound(context);
  const actorId = actorIdOf(context);
  if (!round || actorId === null) return fail(["invalid_from_state"]);
  return isRecused((await participantOf(context.tx, round.id, actorId))?.recusal)
    ? fail(["recused"], "الرئيس متنحٍّ في هذه الجولة، فلا يرجّح؛ يُعاد العرض.")
    : OK;
};

/** سبب مكتوب (T17 وT19 وT26): reason بخمسة أحرف على الأقل بعد التشذيب. */
const reasonWritten: EntryCheckFn = async context =>
  nonEmptyText(record(context.input).reason, 5)
    ? OK
    : fail(["missing_data"], "اكتب السبب (5 أحرف على الأقل).");

// T20 record_decision وT20b وT21

const roundClosedWithResult: EntryCheckFn = async context =>
  (await decisionRoundOf(context.tx, requireApp(context.app), record(context.input).roundId))
    ? OK
    : fail(["package_stale"], NO_CLOSED_ROUND_MESSAGE);

const inputResult = (context: EntryCheckContext): DecisionResult => {
  const result = record(context.input).result;
  if (typeof result === "string") return result as DecisionResult;
  return context.card.key === "record_more_information"
    ? "more_information"
    : context.card.key === "record_non_presentation"
      ? "ineligible"
      : ("" as DecisionResult);
};

/** القاعدة 13 بلغة فحص الدخول: decision_vote_mismatch، أو decision_required في نمط النقاط (decisionVoteConsistency). */
const decisionConsistentWithVote: EntryCheckFn = async context => {
  const plan = await decisionRoundOf(
    context.tx,
    requireApp(context.app),
    record(context.input).roundId
  );
  const consistency = decisionVoteConsistency(
    inputResult(context),
    plan?.round.resultCategory ?? null,
    { scoreMapped: plan ? isScoreMappedPolicy(roundVotePolicy(plan.round)) : false }
  );
  return consistency.ok
    ? OK
    : fail([consistency.stop], consistency.messageAr, consistency.decisionCode);
};

async function openCompletionRequestCount(tx: Tx, applicationId: number) {
  const rows = await tx
    .select({ id: completionRequests.id })
    .from(completionRequests)
    .where(
      and(
        eq(completionRequests.applicationId, applicationId),
        eq(completionRequests.status, "open")
      )
    )
    .limit(1);
  return rows.length;
}

/** I3 للقرار: التحقق مكتمل ولا طلب استكمال مفتوح. */
const verificationCompleteNoOpenCompletion: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  if (
    context.axes.verification !== "complete" ||
    (await openCompletionRequestCount(context.tx, app.id))
  )
    return fail(
      ["completion_open"],
      "التحقق غير مكتمل أو يوجد طلب استكمال مفتوح، فلا يُسجَّل القرار."
    );
  return OK;
};

const noOpenCompletion: EntryCheckFn = async context =>
  (await openCompletionRequestCount(context.tx, requireApp(context.app).id))
    ? fail(["completion_open"], "يوجد طلب استكمال مفتوح، فلا يُسجَّل القرار حتى يُغلق.")
    : OK;

/** تقييم اللجنة بفئة الجولة المحقونة (committeeEvaluationFor) أو null مع سبب. */
async function committeeEvaluationOf(context: EntryCheckContext) {
  const app = requireApp(context.app);
  const plan = await decisionRoundOf(context.tx, app, record(context.input).roundId);
  if (!plan) return { plan: null, committee: null };
  return {
    plan,
    committee: await committeeEvaluationFor(context.tx, app, plan.round, plan.pkg, context.now),
  };
}

const committeeEvaluation: EntryCheckFn = async context => {
  const { plan, committee } = await committeeEvaluationOf(context);
  if (!plan) return OK; // round_closed_with_result يوقفه
  if (!committee)
    return fail(
      ["decision_required"],
      "نسخة السياسة التي بُني عليها ملف العرض غير متاحة لتقييم اللجنة."
    );
  if (committeeVoteValue(plan.round.resultCategory, committee.scoreMapped) === null)
    return fail(
      ["decision_required"],
      "لا تُحوَّل فئة الجولة إلى صوت لجنة حتى يُحسم أساس الإجماع.",
      "voting-unanimity-basis"
    );
  if (committee.evaluation.outcome === "incomplete")
    return fail(["decision_required"], "تقييم اللجنة ناقص: عامل مطلوب لم يُستوفَ بعد صوت الجولة.");
  return OK;
};

const decisionEligibility: EntryCheckFn = async context => {
  const { committee } = await committeeEvaluationOf(context);
  if (!committee) return OK;
  const error = committeeDecisionEligibilityError(committee.evaluation, inputResult(context), {
    pattern: committee.pattern,
    exceptionReason: record(context.input).exceptionReason as string | null | undefined,
  });
  return error ? fail(["decision_required"], error) : OK;
};

/**
 * T20 exception_approved (القاعدة 11 للاستعمال): تفويض exception_approval سارٍ للفاعل نفسه، للمنتج أو لكل المنتجات، وحده ≥ مبلغ الحزمة
 * (recommendedAmount ?? tableAmount؛ المبلغ غير المحدد مع حدٍّ مرفوض). delegationId من المدخل يُحمَّل ويجب أن يخص الفاعل.
 * T29 يكتب شقه مالكه.
 */
const delegationValidForException: EntryCheckFn = async context => {
  // فرع T29 (resolve_appeal) في server/domain/appeals.ts، منفذ.
  if (context.card.key === "resolve_appeal") return appealDelegationCheck(context);
  if (context.card.key !== "record_decision")
    return fail(["invalid_from_state"], "فحص التفويض لهذه البطاقة غير معرّف.");
  if (inputResult(context) !== "exception_approved") return OK;
  const app = requireApp(context.app);
  const actorId = actorIdOf(context);
  if (actorId === null) return fail(["delegation_missing"]);
  const plan = await decisionRoundOf(context.tx, app, record(context.input).roundId);
  const raw = plan?.pkg.recommendedAmount ?? plan?.pkg.tableAmount ?? null;
  const use = {
    scope: "exception_approval",
    supportTypeId: app.supportTypeId,
    amount: raw === null ? null : Number(raw),
    now: context.now,
  };
  const delegationId = positiveInt(record(context.input).delegationId);
  const rows = await context.tx
    .select()
    .from(authorityDelegations)
    .where(
      delegationId
        ? eq(authorityDelegations.id, delegationId)
        : and(
            eq(authorityDelegations.delegateUserId, actorId),
            eq(authorityDelegations.scope, "exception_approval")
          )
    );
  const records: DelegationRecord[] = rows.map(row => ({
    id: row.id,
    delegateUserId: row.delegateUserId,
    grantedByUserId: row.grantedByUserId,
    scope: row.scope,
    supportTypeId: row.supportTypeId,
    maxAmount: row.maxAmount,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    revokedAt: row.revokedAt,
  }));
  const error = delegationId
    ? delegationValidError(actorId, records[0] ?? null, use)
    : findValidDelegation(actorId, records, use)
      ? null
      : (delegationValidError(actorId, records[0] ?? null, use) ??
        "لا يوجد تفويض سارٍ لك يغطي هذا الاستثناء.");
  return error
    ? fail(["delegation_missing"], `اعتماد الاستثناء يشترط تفويضًا ساريًا لك: ${error}`)
    : OK;
};

/**
 * T20b: تعريف واحد للقاعدة، loadMoreInformationRuleCheck (votePolicy.ts) بسياسة أحدث جولة وإلا سياسة نسخة الطلب.
 * في awaiting_decision يلزم أولًا جولة القرار المغلقة بنتيجة على الحزمة السارية (decisionRoundOf). وفي needs_represent تحكم القاعدة:
 * جولة مغلقة بلا نتيجة وبلا تعادل (quorum_not_met وغيرها) تُقبل إجراءً، والتعادل تحت block يُرفض، وجولة على حزمة منسوخة لا تُعتبر.
 */
const moreInformationTieRule: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const latest = await latestRoundOf(context.tx, app.id);
  const policy = latest ? roundVotePolicy(latest) : context.config.voting;
  if (
    context.axes.deliberation === "awaiting_decision" &&
    !(await decisionRoundOf(context.tx, app, record(context.input).roundId))
  )
    return fail(["decision_required"], NO_CLOSED_ROUND_MESSAGE, "voting-more-info-tie");
  const check = await loadMoreInformationRuleCheck(context.tx, app.id, policy);
  return check.ok ? OK : fail([check.stop], check.messageAr, check.decisionCode);
};

/**
 * T21: توصية مكتوبة من الباحث مرتبطة بالتقييم الذي تبني عليه البوابة: آخر تقييم ملتزم، وهو نفسه
 * الذي يقرؤه presentation_gate_unreachable. يُقبل حدث T12 (casework_policy_applied) بعشرين حرفًا على الأقل يحمل evaluationId هذا التقييم،
 * أو توصية حزمة سارية (غير منسوخة) مبنية عليه. فالرأي المكتوب على تقييم سابق (قبل T11 غيّر البيانات ونزل بالدرجة تحت الحد) لا يكفي،
 * لأن الإحالة T13 نفسها تُرفض لطلب تحت حد العرض.
 * وفي needs_represent لا تكفي توصية الحزمة، فهي توصية بالعرض قد تداولتها اللجنة: يلزم رأي T12 على التقييم الحالي أحدث من آخر
 * إحالة أو إغلاق جولة أو قرار (T20b) أو إعادة فتح أو إلغاء حزمة أو إعادة للدراسة.
 */
export const RESEARCHER_OPINION_MISSING_MESSAGE =
  "يلزم رأي مكتوب من الباحث على التقييم الحالي قبل قرار عدم العرض (إعادة قراءة السياسة بعشرين حرفًا على الأقل)؛ الرأي المكتوب على تقييم سابق لا يكفي.";
export const RESEARCHER_OPINION_RESTUDY_MESSAGE =
  "بعد إعادة الدراسة يلزم رأي مكتوب جديد من الباحث على التقييم الحالي (إعادة قراءة السياسة بعشرين حرفًا على الأقل) قبل قرار عدم العرض.";
const RE_STUDY_EVENT_TYPES = [
  "referred_to_committee",
  "round_closed",
  "decision_recorded",
  "decision_reopened",
  "package_invalidated",
  "returned_to_research",
];
const researcherRecommendationWritten: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const restudyState = context.axes.deliberation === "needs_represent";
  const evaluation = await latestCommittedEvaluationOf(context.tx, app.id);
  if (!evaluation)
    return fail(
      ["missing_data"],
      restudyState ? RESEARCHER_OPINION_RESTUDY_MESSAGE : RESEARCHER_OPINION_MISSING_MESSAGE
    );
  const [opinions, packages, restudy] = await Promise.all([
    context.tx
      .select({ id: applicationEvents.id, message: applicationEvents.message })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, app.id),
          eq(applicationEvents.eventType, "casework_policy_applied"),
          eq(applicationEvents.evaluationId, evaluation.id)
        )
      )
      .orderBy(desc(applicationEvents.id))
      .limit(1),
    restudyState
      ? Promise.resolve([])
      : context.tx
          .select({ recommendationText: deliberationPackages.recommendationText })
          .from(deliberationPackages)
          .where(
            and(
              eq(deliberationPackages.applicationId, app.id),
              eq(deliberationPackages.evaluationId, evaluation.id),
              isNull(deliberationPackages.supersededAt)
            )
          )
          .orderBy(desc(deliberationPackages.id))
          .limit(1),
    restudyState
      ? context.tx
          .select({ id: applicationEvents.id })
          .from(applicationEvents)
          .where(
            and(
              eq(applicationEvents.applicationId, app.id),
              inArray(applicationEvents.eventType, RE_STUDY_EVENT_TYPES)
            )
          )
          .orderBy(desc(applicationEvents.id))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const opinion = opinions[0] && nonEmptyText(opinions[0].message, 20) ? opinions[0] : null;
  if (restudyState)
    return opinion && (!restudy[0] || opinion.id > restudy[0].id)
      ? OK
      : fail(["missing_data"], RESEARCHER_OPINION_RESTUDY_MESSAGE);
  return opinion || nonEmptyText(packages[0]?.recommendationText, 20)
    ? OK
    : fail(["missing_data"], RESEARCHER_OPINION_MISSING_MESSAGE);
};

// T23 propose_benefit

/** القرار الساري اعتماد، ونسخة مثبتة بقاعدة منفعة، ولا اقتراح نشط. بلا legacy_decision_guards. */
const legacyBenefitGuards: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const { decision } = await currentDecisionWithPackage(context.tx, app);
  if (!decision || !isApprovalDecision(decision.result))
    return fail(
      ["invalid_from_state"],
      "لا تنشأ المنفعة إلا بعد قرار أهلية معتمد ساري؛ وهي ليست جزءًا من القرار أو الصرف."
    );
  if (!(await benefitProposalPlan(context.tx, app, {})))
    return fail(["invalid_from_state"], "لا توجد قاعدة منفعة لنسخة السياسة المثبتة للطلب.");
  const active = await context.tx
    .select({ id: applicationBenefitProposals.id })
    .from(applicationBenefitProposals)
    .where(
      and(
        eq(applicationBenefitProposals.applicationId, app.id),
        inArray(applicationBenefitProposals.status, [...ACTIVE_PROPOSAL_STATUSES])
      )
    )
    .limit(1);
  if (active[0])
    return fail(
      ["invalid_from_state"],
      "يوجد اقتراح منفعة نشط لهذا الطلب؛ لا يُنشأ آخر إلا بعد رفضه أو إعادته."
    );
  return OK;
};

const amountWithinPresented: EntryCheckFn = async context => {
  const plan = await benefitProposalPlan(
    context.tx,
    requireApp(context.app),
    record(context.input)
  );
  if (!plan) return OK;
  if (plan.amountIssue || plan.amount === null)
    return fail([plan.amountIssue?.stop ?? "missing_data"], plan.amountIssue?.message);
  const issue = presentedAmountError({
    amount: plan.amount,
    presentedAmount: plan.presentedAmount,
    benefitType: plan.rule.benefitType,
  });
  return issue ? fail([issue.stop], issue.message) : OK;
};

/** نمط الإيجار التصنيفي لا يُنشئ اقتراحًا ماليًا ما دام أو غير محسوم؛ الإفراج وحده لا يكفي. */
const classificationAmountBlocked: EntryCheckFn = async context => {
  const plan = await benefitProposalPlan(context.tx, requireApp(context.app), {});
  if (!plan || String(plan.rule.benefitType) !== CLASSIFICATION_BENEFIT_TYPE) return OK;
  for (const code of CLASSIFICATION_DECISION_CODES)
    if (await decisionCodeUnresolved(context.tx, code, context.now))
      return fail(
        ["decision_required"],
        "مخرج الإيجار تصنيفي فقط حتى يُحسم أساس المبلغ؛ لا يُنشأ اقتراح مالي.",
        code
      );
  return OK;
};

// T25 approve_benefit

/** proposalHash المعروض = بصمة الاقتراح الآن (والمحفوظة عند الاقتراح)، وإلا package_stale. */
const proposalHashMatches: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const proposal = await proposalForApplication(
    context.tx,
    record(context.input).proposalId,
    app.id
  );
  if (!proposal) return fail(["invalid_from_state"], "اقتراح المنفعة غير موجود.");
  const [rule] = proposal.benefitRuleId
    ? await context.tx
        .select({ recipientType: benefitRules.recipientType })
        .from(benefitRules)
        .where(eq(benefitRules.id, proposal.benefitRuleId))
        .limit(1)
    : [];
  // شروط الصرف المحفوظة تدخل البصمة بالدالة نفسها التي يمررها T23 (disbursementConditionsOf)، فلا يرسب اقتراح بشروط صرف بـ package_stale.
  const current = proposalHashOf({
    applicationId: proposal.applicationId,
    decisionId: proposal.decisionId,
    packageId: proposal.packageId,
    proposedAmount: proposal.proposedAmount,
    recipientType: rule?.recipientType ?? null,
    rationale: proposal.rationale,
    disbursementConditions: disbursementConditionsOf(proposal.disbursementConditions),
  });
  const shown = record(context.input).proposalHash;
  if (shown !== current || (proposal.proposalHash && proposal.proposalHash !== current))
    return fail(["package_stale"], "تغيّر اقتراح المنفعة عمّا عُرض عليك. حدّث الصفحة وراجعه من جديد.");
  return OK;
};

/** رسائل T25 لرموز المبلغ. الرمز في decisionCode، والنص عربي بلا رمز لاتيني (القاعدة 8). */
export const PENDING_DECISION_MESSAGES_AR: Readonly<Record<string, string>> = {
  "nafaqa-minimum-amount":
    "لا يُعتمد هذا المبلغ قبل حسم أقل مبلغ للنفقة في سجل القرارات أو إفراج الإدارة عنه.",
  "nafaqa-multiplier":
    "لا يُعتمد مبلغ يتوقف على العدد المضروب في النفقة قبل حسمه أو إفراج الإدارة عنه.",
};
const PENDING_DECISION_FALLBACK_AR =
  "لا يُعتمد هذا الاقتراح قبل حسم بند معلّق في سجل القرارات أو إفراج الإدارة عنه.";

/**
 * يمر على كل رموز الاقتراح (proposalDecisionCodes) بالترتيب، ويرفض أول رمز يحجب الأتمتة الآن
 * (decisionCodeOpen)، برسالة عربية وبالرمز في decisionCode. الإفراج الإداري (setBlocking = 0) يرفع الحجب عن رمزه وحده.
 */
const pendingDecisionNotBlocking: EntryCheckFn = async context => {
  const app = requireApp(context.app);
  const proposal = await proposalForApplication(
    context.tx,
    record(context.input).proposalId,
    app.id
  );
  if (!proposal) return OK;
  for (const code of proposalDecisionCodes(proposal))
    if (await decisionCodeOpen(context.tx, code, context.now))
      return fail(
        ["decision_required"],
        PENDING_DECISION_MESSAGES_AR[code] ?? PENDING_DECISION_FALLBACK_AR,
        code
      );
  return OK;
};

export const ENTRY_CHECKS: EntryCheckRegistry = {
  party_of_application: partyOfApplication,
  proxy_submission_rules: proxySubmissionRules,
  policy_effective_at_reference_date: policyEffectiveAtReferenceDate,
  validate_against_policy: validateAgainstPolicy,
  intake_not_suspended: intakeNotSuspended,
  completion_items_defined: completionItemsDefined,
  only_legacy_completion_open: onlyLegacyCompletionOpen,
  completion_request_open_for_application: completionRequestOpenForApplication,
  staged_uploads_linked: stagedUploadsLinked,
  upload_limits: uploadLimits,
  deadline_belongs_to_application: deadlineBelongsToApplication,
  researcher_may_extend: researcherMayExtend,
  reminder_due: reminderDue,
  reminder_late_over_24h: reminderLateOver24h,
  current_open_deadline_matches: currentOpenDeadlineMatches,
  close_time_reached: closeTimeReached,
  both_reminders_sent: bothRemindersSent,
  legacy_verify_guards: legacyVerifyGuards,
  row_locked_mutable: rowLockedMutable,
  // التنفيذ في server/domain/evidenceValidity.ts.
  evidence_validity: evidenceValidityCheck,
  legacy_decision_guards: legacyDecisionGuards,
  legacy_reopen_guards: legacyReopenGuards,
  proxy_filing_notice: proxyFilingNotice,
  // فحوص الجولة والقرار والمنفعة. وhousehold_linked وcap_check وcap_not_exceeded خلف الميزة «الأسرة والسقف».
  no_decision_blockers: noDecisionBlockers,
  presentation_gate_reachable: presentationGateReachable,
  presentation_gate_unreachable: presentationGateUnreachable,
  evaluation_fresh: evaluationFresh,
  recommended_amount_required: recommendedAmountRequired,
  latest_package_not_superseded: latestPackageNotSuperseded,
  package_data_revision_matches: packageDataRevisionMatches,
  council_size_positive: councilSizePositive,
  voting_policy_complete: votingPolicyComplete,
  // T14 لا تُفتح جولة قبل تثبيت النسخة (قاعدة completed_at)، بـ isVersionPinned من versionSelection.ts.
  version_pinned: versionPinned,
  version_transition_clear: versionTransitionClear,
  voter_in_snapshot: voterInSnapshot,
  account_active: accountActive,
  voter_present: voterPresent,
  voter_disclosed_not_recused: voterDisclosedNotRecused,
  package_matches_round: packageMatchesRound,
  voter_recusal_recheck: voterRecusalRecheck,
  tally_computed: tallyComputed,
  close_without_result_allowed: closeWithoutResultAllowed,
  casting_vote_enabled: castingVoteEnabled,
  chair_not_recused: chairNotRecused,
  reason_written: reasonWritten,
  // فحص على المدخل وحده.
  material_change: materialChange,
  round_closed_with_result: roundClosedWithResult,
  decision_consistent_with_vote: decisionConsistentWithVote,
  verification_complete_no_open_completion: verificationCompleteNoOpenCompletion,
  committee_evaluation: committeeEvaluation,
  decision_eligibility: decisionEligibility,
  delegation_valid_for_exception: delegationValidForException,
  more_information_tie_rule: moreInformationTieRule,
  researcher_recommendation_written: researcherRecommendationWritten,
  no_open_completion: noOpenCompletion,
  amount_within_presented: amountWithinPresented,
  classification_amount_blocked: classificationAmountBlocked,
  // منفّذان في server/domain/capAggregation.ts، وهما خلف الميزة «الأسرة والسقف».
  household_linked: householdLinkedCheck,
  cap_check: capCheckEntry,
  legacy_benefit_guards: legacyBenefitGuards,
  proposal_hash_matches: proposalHashMatches,
  pending_decision_not_blocking: pendingDecisionNotBlocking,
  // فحوص الاعتراض وإعادة التحقق الدوري منفّذة في server/domain/appeals.ts وperiodic.ts. وcap_not_exceeded خلف الميزة «الأسرة والسقف».
  appeal_window_open: appealWindowOpenCheck,
  no_open_appeal: noOpenAppealCheck,
  cap_not_exceeded: capNotExceededCheck,
  entitlement_end_defined: entitlementEndDefinedCheck,
};

/**
 * لا توجد قوائم بفحوص معلّقة: كل الفحوص منفّذة، واختبار العقد (server/workflow/contract.test.ts) يشترط ألا يبقى
 * على بطاقة مفعّلة فحص يفشل مغلقًا.
 */
/** هل ما زال تنفيذ هذا الفحص يفشل مغلقًا (notInPhase، أو فحص مسار معلّق pendingEntryCheck)؟ لاختبار العقد. */
export const isPhasePlaceholderCheck = (key: keyof EntryCheckRegistry): boolean =>
  ENTRY_CHECKS[key] === notInPhase || isPendingEntryCheck(ENTRY_CHECKS[key]);
/** اسم المسار الذي سينفّذ الفحص المعلّق، أو null. */
export const pendingCheckTrack = (key: keyof EntryCheckRegistry): string | null =>
  pendingCheckInfo(ENTRY_CHECKS[key])?.track ?? null;

/** فحوص أمنية تُجرى قبل منع التكرار أيضًا (مع الصلاحية وفصل الواجبات)، فلا يعيد المنفّذ نتيجة محفوظة لمن ليس طرفًا. */
export const SECURITY_ENTRY_CHECKS: readonly (keyof EntryCheckRegistry)[] = [
  "party_of_application",
];

// ── فصل الواجبات ──

const partyConflict: SodCheckFn = async context =>
  context.actorUserId === null || !context.app
    ? null
    : applicationPartyConflictError(context.actorUserId, context.app);

const researcherNotDecider: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  return decisionByResearcherError(
    context.actorUserId,
    await loadCaseworkActors(context.tx, context.app)
  );
};

/**
 * القاعدة 3 الموسعة: لا يعيد فتح القرار صاحبه (القرار الساري وآخر قرار نهائي)، ولا مصوّت في جولة أي منهما
 * (application_decisions.roundId، كل من صوّت ولو أُبطل صوته، بالافتراض الأشد نفسه في القاعدة 8).
 */
const reopenNotDeciderOrVoter: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const ids = [
    context.app.currentDecisionId,
    (await latestFinalDecisionOf(context.tx, context.app.id))?.id,
  ].filter((id): id is number => typeof id === "number");
  const decisions = ids.length
    ? await context.tx
        .select({
          decidedByUserId: applicationDecisions.decidedByUserId,
          roundId: applicationDecisions.roundId,
        })
        .from(applicationDecisions)
        .where(inArray(applicationDecisions.id, Array.from(new Set(ids))))
    : [];
  for (const decision of decisions) {
    const roundVoterIds = decision.roundId
      ? await roundVoterIdsOf(context.tx, decision.roundId)
      : [];
    const error = reopenByDeciderError(
      context.actorUserId,
      { decidedByUserId: decision.decidedByUserId, roundVoterIds },
      context.sodScope
    );
    if (error) return error;
  }
  return null;
};

/** القاعدة 4: T24 المراجع غير المقترح، وT25 وT26 صاحب الاعتماد غير المقترح والمراجع والمعتمد السابق. الاقتراح من المدخل (IDOR). */
const benefitSeparation: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const proposal = await proposalForApplication(
    context.tx,
    record(context.input).proposalId,
    context.app.id
  );
  if (!proposal) return null;
  // T25: «اعتمد من قبل» يفحصه المعالج تحت القفل بعد منع التكرار (sod_violation)، فتعيد إعادة المحاولة بالمفتاح نفسه النتيجة المحفوظة.
  const stage =
    context.card.key === "review_benefit"
      ? "review"
      : context.card.key === "approve_benefit"
        ? "approve"
        : "resolve";
  // المرشح «المستقل المتاح» يُفحص كاملًا (ومعه «اعتمد من قبل»)، فلا يُحسب مستقلًا من سجّل الاعتماد الأول.
  return benefitSeparationError(context.tx, context.actorUserId, proposal, stage, {
    priorApprovals: context.card.key !== "approve_benefit" || context.independentCandidate === true,
    scope: context.sodScope,
  });
};

/** القاعدة 7 لحظة الصوت (T15 وT17) داخل القفل. */
const voterRecusal: SodCheckFn = async context =>
  context.actorUserId === null ? null : voterRecusalReason(context);

/** القاعدة 9 (T17): الترجيح لرئيس الجولة في لقطتها، غير متنحٍّ. */
const castingVote: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const round = await roundForApplication(
    context.tx,
    record(context.input).roundId,
    context.app.id
  );
  if (!round) return null;
  const member = memberSnapshotOf(round).find(item => item.userId === context.actorUserId);
  const participant = await participantOf(context.tx, round.id, context.actorUserId);
  return castingVoteError(context.actorUserId, {
    recused: isRecused(participant?.recusal),
    isChair: member?.memberRole === "chair",
  });
};

/** لجنة القاعدة 12: لجنة الجولة من المدخل (T16 وT17)، وإلا لجنة أحدث جولة (T19)، وإلا لجنة سياسة التصويت (T14). */
async function sodCommitteeId(
  context: Parameters<SodCheckFn>[0],
  app: LockedApplication
): Promise<number | null> {
  const round = await roundForApplication(context.tx, record(context.input).roundId, app.id);
  if (round) return round.committeeId;
  if (context.card.key === "open_voting")
    return committeeIdByCode(context.tx, context.config.voting.committeeCode || "main");
  return committeeForApplication(context.tx, app.id, context.config.voting);
}

/** القاعدة 12 (T14 وT16 وT17 وT19): رئيس بعضوية chair سارية في لجنة الجولة، وليس طرفًا ولا دارسًا. */
const sessionManager: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const committeeId = await sodCommitteeId(context, context.app);
  if (!committeeId) return "لا توجد لجنة لهذه الجولة.";
  return sessionManagerError(context.actorUserId, {
    round: { committeeId },
    committeeMemberships: await committeeMembershipRecords(context.tx, committeeId),
    parties: context.app,
    caseworkActors: await loadCaseworkActors(context.tx, context.app),
    now: context.now,
  });
};

/** شق العضوية من القاعدة 12 (T20 وT20b وT21): عضوية رئاسة سارية في لجنة جولة الطلب، أو لجنة سياسة التصويت بلا جولة. */
const chairMembership: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const committeeId = await committeeForApplication(
    context.tx,
    context.app.id,
    context.config.voting
  );
  if (!committeeId) return "لا توجد لجنة لهذا الطلب.";
  return chairMembershipError(context.actorUserId, {
    committeeId,
    committeeMemberships: await committeeMembershipRecords(context.tx, committeeId),
    now: context.now,
  });
};

/** القاعدة 13 (T20): FORBIDDEN decision_vote_mismatch. decision_required في نمط النقاط يوقفه فحص decision_consistent_with_vote. */
const decisionMatchesVote: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const plan = await decisionRoundOf(context.tx, context.app, record(context.input).roundId);
  if (!plan) return null; // round_closed_with_result يوقفه بـ package_stale
  return decisionMatchesVoteError(
    record(context.input).result as DecisionResult,
    plan.round.resultCategory,
    { scoreMapped: isScoreMappedPolicy(roundVotePolicy(plan.round)) }
  );
};

/** القاعدة 7 من جهة الدراسة: بطاقات isCasework لا يجريها عضو غير متنحٍّ في لقطة جولة مفتوحة على الطلب. */
const caseworkNotRoundMember: SodCheckFn = async context =>
  context.actorUserId === null || !context.app
    ? null
    : openRoundMemberCaseworkError(context.tx, context.app.id, context.actorUserId);

/**
 * القاعدة 12 مع التنحي: الفاعل غير متنحٍّ في جولة الإجراء: جولة المدخل (T16 وT17 وT20)، وإلا أحدث جولة للطلب (T19 وT20b وT21
 * والقرار بعدها يخص الجولة نفسها أو إعادة عرضها). بلا جولة لا شيء يُفحص.
 */
const managerNotRecused: SodCheckFn = async context => {
  if (context.actorUserId === null || !context.app) return null;
  const round =
    (await roundForApplication(context.tx, record(context.input).roundId, context.app.id)) ??
    (await latestRoundOf(context.tx, context.app.id));
  if (!round) return null;
  return managerRecusalError(
    (await participantOf(context.tx, round.id, context.actorUserId))?.recusal
  );
};

/**
 * القاعدة 8 (T28 وT29): مراجع الاعتراض المفتوح ليس صاحب القرار المعترض عليه، ولا طرفًا، ولا دارسًا، ولا مصوّتًا في جولته
 * ولا صاحب قرار سابق في سلسلته، ولا من أعاد فتحه (appealReviewerContextFor في appealReviewer.ts، الافتراض الأشد). رمزها sod_violation.
 */
const appealReviewer: SodCheckFn = async context =>
  context.actorUserId === null || !context.app
    ? null
    : openAppealReviewerError(
        context.tx,
        context.actorUserId,
        context.app,
        loadCaseworkActors,
        context.sodScope
      );

/** القواعد التي فيها شق قابل للاستثناء المسمى، فتمر بالاحتياطي في runSod. وكل قاعدة أخرى صلبة. */
export const RELAXABLE_SOD_RULES: readonly (keyof SodCheckRegistry)[] = [
  "reopen_not_decider_or_voter",
  "benefit_separation",
  "appeal_reviewer",
];

export const SOD_CHECKS: SodCheckRegistry = {
  party_conflict: partyConflict,
  researcher_not_decider: researcherNotDecider,
  reopen_not_decider_or_voter: reopenNotDeciderOrVoter,
  benefit_separation: benefitSeparation,
  voter_recusal: voterRecusal,
  // القاعدة 8 كاملة.
  appeal_reviewer: appealReviewer,
  casting_vote: castingVote,
  session_manager: sessionManager,
  chair_membership: chairMembership,
  decision_matches_vote: decisionMatchesVote,
  casework_not_round_member: caseworkNotRoundMember,
  manager_not_recused: managerNotRecused,
};

/** رمز التوقف لقاعدة فصل واجبات (SOD_RULE_STOPS): party_conflict وnot_session_manager وmembership_inactive وrecused وdecision_vote_mismatch، والبقية sod_violation. */
export const stopForSodRule = (rule: keyof SodCheckRegistry): StopReasonCode =>
  SOD_RULE_STOPS[rule];
