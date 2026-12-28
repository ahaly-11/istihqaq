/**
 * دراسة الحالة (T12 وإجراءات casework).
 * - applyPolicyFacts = البطاقة apply_policy (T12) عبر runTransitions: المحاور والحالة القديمة والحدث والإشعار يكتبها المنفّذ وحده،
 *   والمعالج يكتب الآثار بمفتاح فريد (ensureEffectTask) فلا يُعاد فتح مهمة مغلقة، ولا يكتب إشعارًا ولا مهلة.
 * - كل كاتب غير انتقالي (الحقائق والأدلة والمرفقات والمهام ومحاولات التحقق): معاملة واحدة، lockApplication ثم فحص فصل الواجبات
 *   والحالة النهائية داخل القفل، ثم الكتابة والحدث، ثم bumpDataRevision. فلا يبقى «فحص خارج المعاملة ثم كتابة».
 * - overview لنطاق اللجنة يمر بإسقاط اللجنة (committeeApplicationProjection) بلا حقائق ولا أدلة ولا مهام ولا مرفقات.
 * - referToCommittee = البطاقة refer_to_committee (T13): حزمة مجمّدة من buildPackageContent وبصمتها، ونسخ السابقة.
 * - خطافات تغيّر البيانات: recordFact وcreateEvidence وreviewEvidence وreviewDocument (وكل كاتب يمر بـ caseworkWrite) تزيد
 *   dataRevision بـ bumpDataRevision بحدث الكتابة، فيقدّر المنفّذ الحزمة (assessDataChange) ويجري T18 في المعاملة نفسها إن كان جوهريًا.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import {
  applicationDocuments,
  applicationEvidence,
  applicationEvents,
  applicationEvaluations,
  applicationFacts,
  applicationItems,
  benefitRecipientTypeValues,
  caseStudyTasks,
  completionRequests,
  criteriaPolicyVersions,
  deliberationPackages,
  fieldDefinitions,
  humanJudgments,
  policySources,
  supportApplications,
  supportTypes,
  userRoles,
  users,
  verificationAttempts,
  type SupportApplication,
} from "../../drizzle/schema";
import {
  JUDGMENT_RATIONALE_MAX,
  JUDGMENT_RATIONALE_MIN,
  STRENGTH_SOURCE_PHRASES_AR,
  currentJudgments,
  judgmentScopeError,
  judgmentTargetFor,
  taskBlocksDecision,
  type ConditionOutcomeV2,
  type ConditionsSummaryV2,
  type PolicyGuidanceSourceV2,
} from "@shared/rules/conditionsV2";
import {
  FACT_CHANGE_KINDS,
  FACT_SOURCE_KINDS,
  JUDGMENT_RESULTS,
  JUDGMENT_SCOPES,
  NOT_POSSIBLE_REASON_MIN,
  STRENGTHS,
  TASK_OUTCOMES,
} from "@shared/workflow/versioning";
import { dedupeKeys, renderNotification } from "@shared/workflow/notificationTemplates";
import { isRuleSchemaV2 } from "../rules/v2/evaluate";
import { evaluatePredicate } from "../rules/v2/conditions";
import { insertNotificationIgnore } from "../workflow/notify";
import { staffRecipientAllowed, staffRolesWith } from "../workflow/recipients";
import {
  buildPackageContent,
  evaluationView,
  type PackageEvaluationBasis,
} from "../domain/deliberation/packageContent";
import { openRoundMemberCaseworkError } from "../domain/deliberation/roundEvents";
import { packageContentHash } from "../domain/deliberation/packageHash";
import {
  amountBelowMinimumOf,
  BELOW_MINIMUM_GATE_MESSAGE,
  isV2EvaluationWithoutOutputs,
  presentationGate,
  V2_EVALUATION_WITHOUT_OUTPUTS_MESSAGE,
  presentationGateBlocks,
  preVoteScoreOf,
} from "../rules/v2/gate";
import type { PresentationGateSnapshot } from "../workflow/insertEvaluation";
import { loadConditionContext, loadPolicyGuidance } from "../workflow/conditionContext";
import { loadHouseholdContext, withHouseholdData } from "../workflow/householdContext";
import { fileDocumentsWhere } from "../workflow/fileDocuments";
import { appealReopeningChangeKind } from "../domain/appeals";
import {
  factInputIssue,
  supersessionIssue,
  taskInputIssue,
  verificationAttemptInputIssue,
} from "../domain/caseworkValidation";
import { loadDeclarationProposals } from "../domain/declarations";
import {
  isDecisiveFactKey,
  policyApplicationAxes,
  policyDataFromFacts,
  unverifiableHoldReference,
} from "../domain/caseworkWorkflow";
import { finalStateMutationError } from "../domain/applicationLifecycle";
import {
  completionPinAfterStep,
  currentVersionEvidence,
  versionForCompletionStep,
} from "../domain/versionSelection";
import { versionTransitionView } from "../workflow/versionMove";
import { applicationPartyConflictError, escalationAnswerError } from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";
import {
  applicationReadScope,
  documentVisibleInScope,
  isStaffReadScope,
} from "../domain/applicationAccess";
import { getDb } from "../db";
import { permissionProcedure, router } from "../_core/trpc";
import {
  evaluateEligibility,
  type EligibilityEvaluation,
  type EligibilityRuleSchema,
} from "../rulesEngine";
import {
  bumpDataRevision,
  isDeadlock,
  lockApplication,
  runTransitions,
} from "../workflow/executor";
import {
  WorkflowStopError,
  actorUserIdOf,
  idempotencyKeyInput,
  step,
  workflowError,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import {
  LEGACY_EFFECT_TASK_TITLES,
  effectTaskKeys,
  ensureEffectTask,
  escalationJudgmentKey,
  type EnsureEffectTaskResult,
} from "../workflow/effectTasks";
import { insertEvaluation } from "../workflow/insertEvaluation";
// الكاتب المقفل مشترك مع قرار البنود؛ وهنا caseworkWrite وcaseworkGuard فوقه.
import {
  lockedApplicationWrite,
  type LockedWrite,
  type StaffContext,
} from "../workflow/lockedWrite";
import { roleForPermission } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import {
  COMMITTEE_APPLICATION_KEYS,
  committeeApplicationProjection,
} from "@shared/workflow/projections";
import { matchesQueueTab, queueTabsForScope, type QueueTabKey } from "@shared/workflow/queues";
import {
  CLAIM_DUPLICATE_NOTICE_AR,
  CLAIM_KIND_LABELS_AR,
  CLAIM_LINK_STATUS_LABELS_AR,
  EVIDENCE_SYSTEM_TYPE_LABELS_AR,
  HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR,
  HOUSEHOLD_RELATION_LABELS_AR,
  ITEM_TYPE_LABELS_AR,
  arabicSafeText,
  arabicSystemLabel,
  authoredText,
} from "@shared/presentationLabels";
// الأسرة والبنود والمطالبات.
import {
  CLAIM_KINDS,
  CLAIM_REVIEW_OUTCOMES,
  HEALTH_CONDITIONS,
  HOUSEHOLD_RELATIONS,
  ITEM_TYPES,
  MAX_ITEMS_PER_APPLICATION,
} from "@shared/workflow/household";
import {
  calendarKey,
  endHouseholdMember,
  householdView,
  linkApplicationHousehold,
  nationalIdFingerprint,
  normalizeNationalId,
  upsertHouseholdMember,
} from "../domain/household";
import { claimFingerprint, claimsView, registerClaim, reviewClaimLink } from "../domain/claims";

export type ApplyPolicyResult = {
  evaluation: EligibilityEvaluation;
  evaluationId: number;
  blockerCount: number;
  /** أدلة وآثار أُنشئت في هذا التطبيق. */
  createdEvidence: number;
  createdTasks: number;
  /** مهام قديمة بلا مفتاح تبناها ensureEffectTask بعنوانها، بحالتها كما هي. */
  adoptedTasks: number;
  /** آثار وُجدت مهمتها مغلقة فبقيت مغلقة (لا يُعاد فتح ما أُغلق). */
  closedTasksKept: number;
};

export type BenefitRecipientType = (typeof benefitRecipientTypeValues)[number];
/** مدخل T13: التوصية 20..4000، والمبلغ المقترح بالريال (يُجمَّد بخانتين)، ونوع المستلم وحده. */
export type ReferToCommitteeInput = {
  recommendationText: string;
  recommendedAmount?: number | null;
  recipientType?: BenefitRecipientType | null;
};
export type ReferToCommitteeResult = { packageId: number; contentHash: string };

declare module "../workflow/contract" {
  interface TransitionInputMap {
    apply_policy: { note: string };
    refer_to_committee: ReferToCommitteeInput;
  }
  interface TransitionOutputMap {
    apply_policy: ApplyPolicyResult;
    refer_to_committee: ReferToCommitteeResult;
  }
}

const applicationId = z.number().int().positive();
const positiveId = z.number().int().positive();
/** المبالغ: بمخطط money القائم في benefits.ts وcriteria.ts، وتُكتب بخانتين (moneyText). */
const money = z.number().finite().min(0).max(10_000_000);
const jsonValue = z.record(z.string(), z.unknown());
const valueKind = z.enum(["declared", "verified", "derived", "human_judgment"]);
const evidenceState = z.enum(["declared", "pending_verification", "verified", "conflicting"]);
const taskStatus = z.enum(["open", "in_progress", "completed", "cancelled"]);
/** الكتّاب القائمون يقبلون المفتاح اختياريًا (توافق الواجهة الحالية)، والجديدة تلزمه. */
const optionalIdempotencyKey = idempotencyKeyInput.optional();
const attemptSourceKind = z.enum([
  "official_source",
  "document",
  "declaration",
  "field_visit",
  "other",
]);
const attemptOutcome = z.enum(["confirmed", "mismatch", "unavailable", "error"]);

/** تاريخ تقويمي بلا وقت: «سنة-شهر-يوم» صالح في التقويم، يُكتب Date محلية منتصف الليل. */
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const localCalendarDate = (text: string): Date => {
  const [, year, month, day] = CALENDAR_DATE.exec(text)!;
  return new Date(Number(year), Number(month) - 1, Number(day));
};
const calendarDateInput = z
  .string()
  .trim()
  .regex(CALENDAR_DATE, "اكتب التاريخ بالصيغة سنة-شهر-يوم.")
  .refine(text => {
    const date = localCalendarDate(text);
    return (
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` ===
      text
    );
  }, "التاريخ غير موجود في التقويم.");
/** الفترة: بدايتها ونهايتها معًا أو لا فترة، والبداية لا تتأخر عن النهاية. النص بالصيغة نفسها فالمقارنة النصية مقارنة تاريخ. */
const periodIssue = (start: string | undefined, end: string | undefined): string | null => {
  if (Boolean(start) !== Boolean(end))
    return "سجّل فترة الحقيقة ببدايتها ونهايتها معًا، أو اتركهما معًا.";
  if (start && end && start > end) return "بداية فترة الحقيقة بعد نهايتها.";
  return null;
};
/** المخرج مع الإغلاق وحده، وتعذر التنفيذ يلزمه سبب من 10 أحرف على الأقل. */
export { NOT_POSSIBLE_REASON_MIN };
const taskOutcomeIssue = (input: {
  status: string;
  outcome?: string;
  notPossibleReason?: string;
}): string | null => {
  if (input.outcome && input.status !== "completed")
    return "يُسجَّل مخرج المهمة عند إغلاقها مكتملة وحده.";
  if (
    input.outcome === "not_possible" &&
    (input.notPossibleReason?.trim().length ?? 0) < NOT_POSSIBLE_REASON_MIN
  )
    return `اكتب سبب تعذر تنفيذ المهمة في ${NOT_POSSIBLE_REASON_MIN} أحرف على الأقل.`;
  return null;
};

/** حالات الدليل التي تُسند حكمًا بشريًا: وصل الدليل. والمستلم غير الموثق يبقى حاجبًا للقرار في caseworkBlockers حتى يُراجع. */
const JUDGMENT_EVIDENCE_STATES: readonly string[] = ["received", "verified"];
const ATTEMPT_SOURCE_LABELS: Record<z.infer<typeof attemptSourceKind>, string> = {
  official_source: "مصدر رسمي",
  document: "مستند",
  declaration: "إقرار",
  field_visit: "زيارة ميدانية",
  other: "مصدر آخر",
};
const ATTEMPT_OUTCOME_LABELS: Record<z.infer<typeof attemptOutcome>, string> = {
  confirmed: "تأكدت القيمة",
  mismatch: "لم تتطابق القيمة",
  unavailable: "تعذر التحقق",
  error: "خطأ تقني في المصدر",
};

function arabicPresentationValue(value: unknown): unknown {
  if (typeof value === "string") return arabicSafeText(value, "قيمة مسجلة");
  if (Array.isArray(value)) return value.map(arabicPresentationValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        arabicPresentationValue(entry),
      ])
    );
  return value;
}

async function dbOrFail() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة بيانات دراسة الحالة غير متاحة حاليًا.",
    });
  return db;
}
type Db = Awaited<ReturnType<typeof dbOrFail>>;

async function requireApplication(db: Db, id: number) {
  const rows = await db
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, id))
    .limit(1);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
  return rows[0];
}

/**
 * قراءات (الأسرة والبنود والمطالبات): نطاقا الباحث (casework وall) وحدهما. اللجنة والمتقدم لا يحملان الصلاحية أصلًا، وأي نطاق
 * آخر FORBIDDEN كما في overview.
 */
async function caseworkScopeApplication(ctx: StaffContext, id: number) {
  const db = await dbOrFail();
  const application = await requireApplication(db, id);
  const scope = applicationReadScope(ctx.user, application);
  if (scope !== "casework" && scope !== "all")
    throw new TRPCError({ code: "FORBIDDEN", message: OUT_OF_SCOPE_MESSAGE });
  return { db, application };
}

/** نسخة الطلب المختارة (الأحكام تُسجَّل وتُقرأ عليها وحدها)، أو undefined بلا نسخة. */
/**
 * هل الدليل مرتبط بحكم بشري سارٍ (currentJudgments: غير منسوخ، الأحدث لمفتاحه ونطاقه) على نسخة الطلب المختارة؟
 * المحرك يعد أدلة الحكم (evidenceCount) فيراه «بدليل كافٍ»، فلا يُرفض دليله صامتًا: يُصحَّح الحكم أولًا. وحكم نسخة سابقة لا يُقرأ.
 */
async function linkedToCurrentJudgment(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "selectedPolicyVersionId">,
  evidenceId: number
): Promise<boolean> {
  if (!app.selectedPolicyVersionId) return false;
  const rows = await tx
    .select({
      id: humanJudgments.id,
      judgmentKey: humanJudgments.judgmentKey,
      scope: humanJudgments.scope,
      scopeRefId: humanJudgments.scopeRefId,
      result: humanJudgments.result,
      evidenceIds: humanJudgments.evidenceIds,
      supersedesJudgmentId: humanJudgments.supersedesJudgmentId,
    })
    .from(humanJudgments)
    .where(
      and(
        eq(humanJudgments.applicationId, app.id),
        eq(humanJudgments.policyVersionId, app.selectedPolicyVersionId)
      )
    );
  const current = new Set(currentJudgments(rows).map(judgment => judgment.id));
  return rows.some(
    row =>
      current.has(row.id) &&
      Array.isArray(row.evidenceIds) &&
      (row.evidenceIds as unknown[]).some(id => Number(id) === evidenceId)
  );
}

async function selectedVersionOf(tx: Tx, app: Pick<LockedApplication, "selectedPolicyVersionId">) {
  if (!app.selectedPolicyVersionId) return undefined;
  return (
    await tx
      .select({ id: criteriaPolicyVersions.id, ruleSchema: criteriaPolicyVersions.ruleSchema })
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
      .limit(1)
  )[0];
}

/** مسؤولو السياسة النشطون (حاملو policy.edit من الموظفين غير المعطلين)، لإشعار judgment_escalated. */
async function activePolicyOfficers(tx: Tx): Promise<number[]> {
  const rows = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(userRoles.role, staffRolesWith("policy.edit")),
        eq(users.role, "staff"),
        isNull(users.disabledAt)
      )
    );
  return rows.map(row => row.id).sort((a, b) => a - b);
}

/** حجم صفحة casework.escalations. */
export const ESCALATIONS_PAGE_SIZE = 50;

export const CASEWORK_NOT_SUBMITTED_MESSAGE =
  "لا تبدأ دراسة الحالة إلا على طلب مقدَّم. المسودة يكملها صاحبها أو من يقدّمه بالنيابة.";

/**
 * يُفحص تحت قفل الصف: القاعدة 1 (لا يدرس صاحب الطلب ولا من أدخله بالنيابة طلبه)، ثم قفل الحالة النهائية حتى إعادة فتح
 * موثقة، ثم أن يكون الطلب مقدَّمًا. يُصدَّر لأن معالج T12 يعيد فحص القاعدة 1 دفاعًا ثانيًا بعد sod المنفّذ.
 */
export function caseworkMutationError(
  actorUserId: number,
  application: Pick<LockedApplication, "applicantUserId" | "submittedByUserId" | "state" | "axes">
): ReturnType<typeof workflowError> | null {
  const conflict = applicationPartyConflictError(actorUserId, application);
  if (conflict) return workflowError("FORBIDDEN", ["party_conflict"], { message: conflict });
  const finalStateError = finalStateMutationError(application.state);
  if (finalStateError)
    return workflowError("BAD_REQUEST", ["final_state_locked"], { message: finalStateError });
  if (application.axes.request !== "submitted")
    return workflowError("BAD_REQUEST", ["invalid_from_state"], {
      message: CASEWORK_NOT_SUBMITTED_MESSAGE,
    });
  return null;
}

/** حارس الدراسة تحت القفل: caseworkMutationError (القاعدة 1 والحالة النهائية والتقديم)، ثم القاعدة 7 من جهة الدراسة. */
async function caseworkGuard(tx: Tx, locked: LockedApplication, actorUserId: number) {
  const blocked = caseworkMutationError(actorUserId, locked);
  if (blocked) throw blocked;
  // (القاعدة 7 من جهة الدراسة): عضو غير متنحٍّ في جولة مفتوحة على الطلب لا يدرسه، وإلا بقي صوته محسوبًا وهو دارس.
  const roundMember = await openRoundMemberCaseworkError(tx, locked.id, actorUserId);
  if (roundMember) throw workflowError("FORBIDDEN", ["recused"], { message: roundMember });
}

/**
 * الكاتب غير الانتقالي (bumpDataRevision): معاملة واحدة، lockApplication، ثم caseworkMutationError، ثم منع التكرار
 * (المفتاح نفسه بالمدخل نفسه يعيد النتيجة المحفوظة في metadata.result دون كتابة، وغيره CONFLICT idempotency_conflict)،
 * ثم الكتابة والحدث (visibility الافتراضية staff)، ثم bumpDataRevision بمعرّف الحدث لكاتب بيانات الحزمة وحده (bumpsData).
 */
function caseworkWrite<R>(ctx: StaffContext, args: LockedWrite<R>): Promise<R> {
  return lockedApplicationWrite(ctx, args, (tx, locked) => caseworkGuard(tx, locked, ctx.user.id));
}

/**
 * كاتب أفراد الأسرة يقفل طلبين أو أكثر، فقد يتقاطع مع كاتب مماثل عبر طلب آخر للأسرة نفسها، وregisterClaim يقفل فجوة البصمة عبر
 * الطلبات. MySQL يرجع المعاملة الخاسرة كلها
 * فإعادتها مرة واحدة آمنة (كما في runTransitions)، ومنع التكرار يعيد نتيجة الفائز. ولا يصل نص السائق إلى العميل.
 */
async function retryOnDeadlock<R>(run: () => Promise<R>): Promise<R> {
  for (let round = 0; ; round += 1) {
    try {
      return await run();
    } catch (error) {
      // كاشف المنفّذ نفسه (isDeadlock) لا نسخة أقل عمقًا، فلا تتوقف إعادة المحاولة بصمت إن غلّف السائق الخطأ بطبقة أخرى.
      if (!isDeadlock(error)) throw error;
      if (round >= 1) throw workflowError("CONFLICT", ["state_conflict"]);
    }
  }
}

/**
 * الأسرة مشتركة بين طلباتها، فتعديل أفرادها يقادم كل طلب مربوط بها لا الطلب المسمى وحده.
 * قبل قفل الأسرة (ترتيب الأقفال: الطلب المسمى، ثم طلبات الأسرة تصاعديًا، ثم الأسرة، كترتيب الربط: الطلب ثم الأسرة): قراءة مقفلة على فهرس
 * householdId، فلا يُربط بالأسرة طلب جديد حتى الالتزام. والنهائي وغير المقدَّم لا يُقادم (bumpDataRevision يرفضهما). وعلى الباقي حارس
 * الدراسة نفسه: القاعدة 1 (طرف الطلب) والقاعدة 7 (عضو جولة مفتوحة)، لأن الكتابة تغيّر بياناته.
 */
async function lockHouseholdPeers(
  tx: Tx,
  locked: LockedApplication,
  actorUserId: number
): Promise<LockedApplication[]> {
  if (locked.householdId === null || locked.householdId === undefined) return [];
  const rows = await tx
    .select({ id: supportApplications.id })
    .from(supportApplications)
    .where(
      and(
        eq(supportApplications.householdId, locked.householdId),
        ne(supportApplications.id, locked.id)
      )
    )
    .orderBy(asc(supportApplications.id))
    .for("update");
  const peers: LockedApplication[] = [];
  for (const row of rows) {
    const peer = await lockApplication(tx, row.id);
    if (peer.requestStatus !== "submitted" || finalStateMutationError(peer.state)) continue;
    const conflict = applicationPartyConflictError(actorUserId, peer);
    if (conflict) throw workflowError("FORBIDDEN", ["party_conflict"], { message: conflict });
    const roundMember = await openRoundMemberCaseworkError(tx, peer.id, actorUserId);
    if (roundMember) throw workflowError("FORBIDDEN", ["recused"], { message: roundMember });
    peers.push(peer);
  }
  return peers;
}

/** بعد كتابة الفرد: حدث على كل طلب آخر للأسرة بالكاتب نفسه (فيُحسب دارسًا له، لأنه غيّر بياناته)، ثم bumpDataRevision فيجري assessDataChange وT18. */
async function propagateHouseholdChange(
  tx: Tx,
  ctx: StaffContext,
  peers: readonly LockedApplication[],
  source: LockedApplication,
  event: {
    eventType: "household_member_upserted" | "household_member_ended";
    message: string;
    metadata: Record<string, unknown>;
  }
) {
  for (const peer of peers) {
    const created = await tx.insert(applicationEvents).values({
      applicationId: peer.id,
      actorUserId: ctx.user.id,
      actorRole: roleForPermission(ctx.user.roles, "casework.verify"),
      eventType: event.eventType,
      message: event.message,
      metadata: { ...event.metadata, viaReferenceCode: source.referenceCode },
    });
    await bumpDataRevision(tx, peer, ctx, { eventId: Number(created[0].insertId) });
  }
}

async function activeDefinition(tx: Tx, fieldKey: string) {
  const rows = await tx
    .select()
    .from(fieldDefinitions)
    .where(and(eq(fieldDefinitions.key, fieldKey), eq(fieldDefinitions.isActive, 1)))
    .limit(1);
  return rows[0] ?? null;
}

/** المرحلي (staged) لا يراه الموظف ولا يدخل التقييم حتى الإرسال النهائي. */
const isStagedUpload = (document: { uploadState?: string | null }) =>
  document.uploadState === "staged";

// ── T12: apply_policy ──

/**
 * معالج T12: يقيّم الحقائق المعتمدة، وينشئ الآثار مرة واحدة بمفتاحها (ensureEffectTask)، ويحسب المحاور بـ policyApplicationAxes
 * ويكتب التقييم بـ insertEvaluation. لا يكتب الحالة ولا الحدث ولا الإشعار ولا المهل: يكتبها المنفّذ من البطاقة
 * (إشعار المتقدم فقط إن تغيّرت عبارته، وإلغاء مهلة الاستكمال إن خرج التحقق من «ناقص»).
 */
export const applyPolicyHandler: TransitionHandler<"apply_policy"> = async ({
  tx,
  app,
  axes,
  actor,
  input,
  now,
}) => {
  if (!app) throw new Error("apply_policy يعمل على طلب قائم.");
  const actorId = actorUserIdOf(actor);
  if (actorId === null) throw new Error("apply_policy إجراء موظف لا نظام.");
  const conflict = applicationPartyConflictError(actorId, app);
  if (conflict) throw new WorkflowStopError(["party_conflict"], { message: conflict });
  if (!app.selectedPolicyVersionId)
    throw new TRPCError({ code: "BAD_REQUEST", message: "لا توجد نسخة سياسة مثبتة لهذا الطلب." });
  // قاعدة completed_at تقيّم على النسخة السارية الآن، وتُثبَّت إن اكتمل التحقق بهذه الخطوة.
  const versionStep = await versionForCompletionStep(tx, app, now);
  const version = versionStep.version;
  if (!version)
    throw new TRPCError({ code: "NOT_FOUND", message: "نسخة السياسة المرتبطة بالطلب غير موجودة." });
  const facts = await tx
    .select()
    .from(applicationFacts)
    .where(eq(applicationFacts.applicationId, app.id))
    .orderBy(desc(applicationFacts.recordedAt));
  const rule = version.ruleSchema as EligibilityRuleSchema;
  const policyData = policyDataFromFacts(app.applicantData as Record<string, unknown>, facts);
  // سياق الشروط نفسه في T11 وT13/T18 وT20 (server/workflow/conditionContext.ts)، فلا يختلف التقييم المحفوظ عن إعادة تقييمه
  // على النسخة المقيَّمة، وبالتاريخ المرجعي الذي تكتبه هذه الخطوة (versionStep.candidate.referenceDate).
  const conditionCtx = await loadConditionContext(tx, app, {
    policyVersionId: version.id,
    evaluationDate: now,
    ...(versionStep.candidate ? { referenceDate: versionStep.candidate.referenceDate } : {}),
  });
  // سياق الأسرة بتاريخ التقييم، والصحة المدموجة في البيانات المقيَّمة، واللقطة مع التقييم. بلا أسرة: كما قبل.
  const household = await loadHouseholdContext(tx, app, { evaluationDate: now });
  const evaluatedData = withHouseholdData(policyData, household);
  const evaluation = evaluateEligibility(rule, evaluatedData, "review", {
    ...conditionCtx,
    household: household?.engine ?? null,
  });

  const tally = { createdEvidence: 0, createdTasks: 0, adoptedTasks: 0, closedTasksKept: 0 };
  const count = (outcome: EnsureEffectTaskResult) => {
    if (outcome.outcome === "created") tally.createdTasks += 1;
    if (outcome.outcome === "adopted") tally.adoptedTasks += 1;
    if (
      outcome.outcome !== "created" &&
      (outcome.status === "completed" || outcome.status === "cancelled")
    )
      tally.closedTasksKept += 1;
  };
  const taskValues = (values: {
    taskType: "evidence_request" | "verify_fact" | "human_judgment" | "follow_up";
    title: string;
    instructions: string;
    evidenceId?: number;
  }) => ({
    ...values,
    priority: "high" as const,
    status: "open" as const,
    createdByUserId: actorId,
    assignedToUserId: actorId,
  });

  for (const effect of evaluation.effects) {
    if (effect.type !== "evidence_request" && effect.type !== "referral") continue;
    const effectKey = effectTaskKeys.ruleEffect(version.id, effect.factorId, effect.type);
    const factor = rule.factors.find(item => item.id === effect.factorId);
    let evidenceId: number | undefined;
    if (effect.type === "evidence_request") {
      const existing = await tx
        .select({ id: applicationEvidence.id })
        .from(applicationEvidence)
        .where(
          and(
            eq(applicationEvidence.applicationId, app.id),
            eq(applicationEvidence.externalReference, effectKey)
          )
        )
        .limit(1);
      if (existing[0]) evidenceId = existing[0].id;
      else {
        const created = await tx.insert(applicationEvidence).values({
          applicationId: app.id,
          evidenceType: "policy_effect",
          title: `دليل مطلوب للتحقق من: ${effect.label}`.slice(0, 180),
          externalReference: effectKey,
          state: "requested",
        });
        evidenceId = Number(created[0].insertId);
        tally.createdEvidence += 1;
      }
    }
    const title = LEGACY_EFFECT_TASK_TITLES[effect.type](effect.label).slice(0, 180);
    count(
      await ensureEffectTask(tx, {
        applicationId: app.id,
        effectKey,
        legacyTitle: title,
        values: taskValues({
          evidenceId,
          taskType: effect.type === "evidence_request" ? "evidence_request" : "follow_up",
          title,
          instructions: `${effect.message}${factor ? ` راجع مفهوم «${factor.label}» قبل إعادة قراءة السياسة.` : ""}`,
        }),
      })
    );
  }
  for (const factor of evaluation.factors.filter(item => item.status === "missing")) {
    const title = LEGACY_EFFECT_TASK_TITLES.missingFactor(factor.label).slice(0, 180);
    count(
      await ensureEffectTask(tx, {
        applicationId: app.id,
        effectKey: effectTaskKeys.missingFactor(version.id, factor.factorId),
        legacyTitle: title,
        values: taskValues({ taskType: "verify_fact", title, instructions: factor.explanation }),
      })
    );
  }
  for (const exception of evaluation.exceptions) {
    const title = LEGACY_EFFECT_TASK_TITLES.exception(exception).slice(0, 180);
    count(
      await ensureEffectTask(tx, {
        applicationId: app.id,
        effectKey: effectTaskKeys.exception(version.id, exception),
        legacyTitle: title,
        values: taskValues({
          taskType: "human_judgment",
          title,
          instructions:
            "وثق الحكم البشري والمبرر والأدلة الداعمة لهذا الاستثناء قبل إحالة الحالة للقرار.",
        }),
      })
    );
  }

  // توجيهات المداولة في النسخة مهام بقوتها، مرة واحدة لكل نسخة وتوجيه (effectTaskKeys.guidance)، والمهمة غير
  // الملزمة لا تحجب (taskBlocksDecision). التوجيه غير المنطبق (appliesWhen = not_applicable) لا ينشئ مهمة، وغير المعروف ينشئها فلا يُسقط بنقص.
  // الانطباق بدلالة المحرك نفسها (evaluatePredicate) على السياق الذي قيّم به T12: حالة الحقيقة (المتعذرة والمتعارضة غير
  // معروفة) وترجيح المصادر والقراءة المنطقية («نعم» = true)؛ والبند بلا نوع قبل الجداول المالية فـ item_type غير معروف.
  if (isRuleSchemaV2(rule)) {
    const guidanceInput = {
      data: evaluatedData,
      facts: conditionCtx.facts,
      itemType: null,
      referenceDate: conditionCtx.referenceDate ?? null,
      evaluationDate: now,
      judgments: conditionCtx.judgments ?? [],
    };
    for (const guidance of rule.guidance ?? []) {
      if (evaluatePredicate(guidance.appliesWhen, guidanceInput) === "not_applicable") continue;
      const title = guidance.label.slice(0, 180);
      const instructions = `توجيه من السياسة بقوة «${STRENGTH_SOURCE_PHRASES_AR[guidance.strength]}»: ${title}. ${taskBlocksDecision(guidance.strength) ? "مهمة ملزمة تحجب القرار حتى تُغلق بنتيجة." : "لا تحجب القرار؛ وثّق النتيجة، أو سبب التعذر إن لم تُنفَّذ."}`;
      count(
        await ensureEffectTask(tx, {
          applicationId: app.id,
          effectKey: effectTaskKeys.guidance(version.id, guidance.id),
          legacyTitle: null,
          values: {
            taskType: guidance.taskType ?? "follow_up",
            title,
            instructions,
            priority: "normal",
            status: "open",
            createdByUserId: actorId,
            assignedToUserId: actorId,
            strength: guidance.strength,
            blocksDecision: taskBlocksDecision(guidance.strength),
          },
        })
      );
    }
  }

  const [tasks, evidence, previous, openRequests] = await Promise.all([
    tx
      .select({
        status: caseStudyTasks.status,
        title: caseStudyTasks.title,
        blocksDecision: caseStudyTasks.blocksDecision,
      })
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, app.id)),
    tx
      .select({
        state: applicationEvidence.state,
        title: applicationEvidence.title,
        externalReference: applicationEvidence.externalReference,
      })
      .from(applicationEvidence)
      .where(eq(applicationEvidence.applicationId, app.id)),
    tx
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, app.id),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      )
      .limit(1),
    // طلب الاستكمال المفتوح بانتظار المتقدم حاجب (T05/T06): T12 لا تسحبه منه ضمنًا. والمرحّل (legacy_migration) ليس حاجبًا (isApplicantPendingCompletion).
    tx
      .select({ source: completionRequests.source })
      .from(completionRequests)
      .where(
        and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
      ),
  ]);
  // رموز «قرار مطلوب» للتقييم، ومنها رمز ربط القاموس لخيار بلا ربط معتمد → unmapped_option.
  const decisionCodes = (
    (evaluation.outputs as { decisionRequired?: Array<{ code: string }> } | undefined)
      ?.decisionRequired ?? []
  ).map(item => item.code);
  // الدليل المطلوب بشروط نسخة سابقة ولم يصل لا يحجب على النسخة التي يُقرأ عليها الطلب الآن (currentVersionEvidence).
  const computed = policyApplicationAxes({
    currentVerification: axes.verification,
    outcome: evaluation.outcome,
    tasks,
    evidence: currentVersionEvidence(evidence, version.id),
    openCompletionRequests: openRequests,
    decisionCodes,
  });
  // outputs (v2: eligibility.preVoteScore وdecisionRequired وamount.tableAmount) تُحفظ مع التقييم، فتقرؤها بوابة وحواجب T13 والحزمة. v1 بلا outputs ← NULL.
  const versionPin = completionPinAfterStep(
    versionStep.candidate,
    computed.verification === "complete"
  );
  // (appeals.resolve): ما دامت إعادة فتح بقبول اعتراض مفتوحة فالتقييم changeKind = appeal.
  const changeKind =
    (await appealReopeningChangeKind(tx, app.id)) ??
    (versionStep.candidate?.versionChanged
      ? "version_reselected"
      : previous[0]
        ? "changed_fact"
        : "initial");
  const inserted = await insertEvaluation(tx, {
    applicationId: app.id,
    policyVersionId: version.id,
    ruleSchema: version.ruleSchema,
    evaluation,
    dataSnapshot: evaluatedData,
    isPreliminary: false,
    calculatedByUserId: actorId,
    dataRevision: app.dataRevision,
    evaluatedAt: now,
    changeKind,
    outputs: evaluation.outputs ?? null,
    versionPin,
    householdSnapshot: household?.snapshot ?? null,
  });
  const result: ApplyPolicyResult = {
    evaluation,
    evaluationId: inserted.id,
    blockerCount: computed.blockers.length,
    ...tally,
  };
  return {
    patch: { eligibility: computed.eligibility, verification: computed.verification },
    applicationColumns: {
      verifiedData: policyData,
      assignedCaseWorkerId: actorId,
      ...(versionStep.candidate?.versionChanged ? { selectedPolicyVersionId: version.id } : {}),
      ...(computed.stopReasonCode !== undefined ? { stopReasonCode: computed.stopReasonCode } : {}),
      ...(computed.verification === "complete" && !app.completedAt ? { completedAt: now } : {}),
    },
    event: {
      message: input.note,
      evaluationId: inserted.id,
      policyVersionId: version.id,
      metadata: {
        acceptedFactKeys: facts.filter(item => item.isPolicyValue === 1).map(item => item.fieldKey),
        effects: evaluation.effects,
        evaluationOutcome: evaluation.outcome,
        blockerCount: computed.blockers.length,
        stopReasonCode: computed.stopReasonCode ?? null,
        decisionCodes,
        ...tally,
      },
    },
    result,
  };
};

// ── T13: refer_to_committee ──

/** سبب نسخ الحزمة السابقة عند إحالة جديدة (supersededReason، مرة واحدة). وT18 يكتب سببه الخاص. */
export const PACKAGE_SUPERSEDED_BY_REFERRAL = "re_referred";
/** المبلغ كعمود decimal(12,2): 1500 و1500.5 → "1500.00" و"1500.50". */
const moneyText = (value: number | null | undefined): string | null =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : null;
/** آخر تقييم ملتزم (غير مبدئي) على مراجعة البيانات الحالية، أو undefined. */
async function freshCommittedEvaluation(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "dataRevision">
) {
  const rows = await tx
    .select()
    .from(applicationEvaluations)
    .where(
      and(
        eq(applicationEvaluations.applicationId, app.id),
        eq(applicationEvaluations.isPreliminary, 0)
      )
    )
    .orderBy(desc(applicationEvaluations.id))
    .limit(1);
  return rows[0] && rows[0].dataRevision === app.dataRevision ? rows[0] : undefined;
}

/**
 * معالج T13. فحوص الدخول (no_decision_blockers وpresentation_gate_reachable وevaluation_fresh
 * وrecommended_amount_required) يجريها المنفّذ قبله؛ والمعالج يعيد فحص ما يبني عليه دفاعًا ثانيًا (الطرف، والتقييم الحديث،
 * والبوابة) لأنه يكتب الحزمة. ثم:
 *  1. التقييم المحفوظ هو آخر تقييم ملتزم بمطابقة dataRevision، بالشكل {...evaluationView(row), policyVersionId, outputs}.
 *  2. البوابة من presentationGate على preVoteScoreOf(التقييم)، وتُحفظ في التقييم مرة واحدة إن غابت (presentationGate IS NULL).
 *  3. المحتوى من buildPackageContent وحدها، والبصمة packageContentHash، فلا يختلف التجميد عن مقارنة T18.
 *  4. الحزمة السابقة غير المنسوخة تُنسخ (supersededAt IS NULL في الشرط، مرة واحدة)، ثم تُدرج الجديدة بـ recommendedByUserId.
 * لا يكتب محورًا ولا حالة ولا إشعارًا: البطاقة ثابتة إلى in_preparation، وإشعار package_ready لرؤساء اللجنة من البطاقة.
 */
export const referToCommitteeHandler: TransitionHandler<"refer_to_committee"> = async ({
  tx,
  app,
  actor,
  input,
  now,
  config,
}) => {
  if (!app) throw new Error("refer_to_committee يعمل على طلب قائم.");
  const actorId = actorUserIdOf(actor);
  if (actorId === null) throw new Error("refer_to_committee إجراء موظف لا نظام.");
  const conflict = applicationPartyConflictError(actorId, app);
  if (conflict) throw new WorkflowStopError(["party_conflict"], { message: conflict });
  const row = await freshCommittedEvaluation(tx, app);
  if (!row)
    throw new WorkflowStopError(["package_stale"], {
      message: "تغيّرت بيانات الطلب بعد آخر قراءة للسياسة. أعد قراءة السياسة ثم أحل الطلب.",
    });
  // (دفاع ثانٍ): تقييم v2 محفوظ بلا outputs (مثل T11 القديم) لا تُبنى عليه بوابة ولا حواجب «قرار مطلوب»؛ فلا تُجمَّد عليه حزمة.
  if (isV2EvaluationWithoutOutputs(row))
    throw new WorkflowStopError(["package_stale"], {
      message: V2_EVALUATION_WITHOUT_OUTPUTS_MESSAGE,
    });
  const gate =
    (row.presentationGate as PresentationGateSnapshot | null) ??
    presentationGate({
      preVoteScore: preVoteScoreOf(row),
      config: config.presentationGate,
      amountBelowMinimum: amountBelowMinimumOf(row),
    });
  if (presentationGateBlocks(gate))
    throw new WorkflowStopError(
      ["presentation_gate_below"],
      gate?.amountBelowMinimum ? { message: BELOW_MINIMUM_GATE_MESSAGE } : {}
    );
  if (gate && row.presentationGate === null)
    await tx
      .update(applicationEvaluations)
      .set({ presentationGate: gate })
      .where(
        and(eq(applicationEvaluations.id, row.id), isNull(applicationEvaluations.presentationGate))
      );

  const evaluation: PackageEvaluationBasis = {
    ...evaluationView(row),
    policyVersionId: row.policyVersionId,
    outputs: row.outputs ?? null,
  };
  const recommendation = {
    recommendationText: input.recommendationText,
    recommendedAmount: moneyText(input.recommendedAmount),
    recipientType: input.recipientType ?? null,
  };
  const content = await buildPackageContent(tx, app, {
    evaluationId: row.id,
    evaluation,
    recommendation,
    config,
  });
  const contentHash = packageContentHash(content);

  const previous = await tx
    .select({ id: deliberationPackages.id })
    .from(deliberationPackages)
    .where(
      and(eq(deliberationPackages.applicationId, app.id), isNull(deliberationPackages.supersededAt))
    )
    .for("update");
  if (previous.length)
    await tx
      .update(deliberationPackages)
      .set({ supersededAt: now, supersededReason: PACKAGE_SUPERSEDED_BY_REFERRAL })
      .where(
        and(
          eq(deliberationPackages.applicationId, app.id),
          isNull(deliberationPackages.supersededAt)
        )
      );
  const created = await tx.insert(deliberationPackages).values({
    applicationId: app.id,
    policyVersionId: content.policyVersionId,
    evaluationId: content.evaluationId,
    dataRevision: content.dataRevision,
    factsSnapshot: content.factsSnapshot,
    evidenceSummary: content.evidenceSummary,
    documentSummary: content.documentSummary,
    recommendationText: content.recommendationText,
    recommendedByUserId: actorId,
    recommendedAmount: content.recommendedAmount,
    tableAmount: content.tableAmount,
    recipientSummary: content.recipientSummary ?? null,
    // من الجسم نفسه الذي حُسبت منه البصمة، وNULL إن غاب المفتاح.
    itemsSummary: content.items ?? null,
    householdSummary: content.household ?? null,
    contentHash,
    createdAt: now,
  });
  const packageId = Number(created[0].insertId);
  return {
    event: {
      message: `أحال الباحث الطلب إلى اللجنة بملف عرض ثابت رقم ${packageId}.`,
      evaluationId: row.id,
      policyVersionId: content.policyVersionId,
      metadata: {
        packageId,
        contentHashPrefix: contentHash.slice(0, 12),
        dataRevision: content.dataRevision,
        supersededPackageIds: previous.map(item => item.id),
        presentationGate: gate,
      },
    },
    result: { packageId, contentHash },
  };
};

// ── القراءة ──

type CommitteeKey = Extract<(typeof COMMITTEE_APPLICATION_KEYS)[number], keyof SupportApplication>;
/** طلب اللجنة: مفاتيح قائمة السماح وحدها، وبقية الأعمدة غائبة (undefined) في النوع والقيمة. */
export type CommitteeOverviewApplication = Pick<SupportApplication, CommitteeKey> & {
  [K in Exclude<keyof SupportApplication, CommitteeKey>]?: undefined;
};

function staffQueueTabs(
  scope: "casework" | "all",
  application: SupportApplication,
  viewerUserId: number
): QueueTabKey[] {
  const row = {
    axes: axesFromRow(application),
    awaitingRole: application.awaitingRole,
    awaitingUserId: application.awaitingUserId,
  };
  return queueTabsForScope(scope).filter(tab => matchesQueueTab(tab, row, viewerUserId));
}

export const OUT_OF_SCOPE_MESSAGE =
  "هذا الطلب خارج نطاق اطلاعك الحالي. لا تعرض «طلبات اللجنة» إلا الطلبات الجاهزة للقرار والمحسومة.";

export const caseworkRouter = router({
  /**
   * ملف دراسة الحالة للموظف فقط: الباحث وصاحب الاعتماد والمدقق لكل الطلبات بالعرض الكامل ومعه تبويبات الطابور التي يقع فيها الطلب
   * (queues.ts)، واللجنة للحالات الجاهزة للقرار والنهائية بإسقاط اللجنة وحده: بلا الحقائق والأدلة والمهام والمرفقات ومحاولات التحقق.
   */
  overview: permissionProcedure(
    "application.read.casework",
    "application.read.committee",
    "application.read.all"
  )
    .input(z.object({ applicationId }))
    .query(async ({ ctx, input }) => {
      const db = await dbOrFail();
      const application = await requireApplication(db, input.applicationId);
      const scope = applicationReadScope(ctx.user, application);
      if (!isStaffReadScope(scope))
        throw new TRPCError({ code: "FORBIDDEN", message: OUT_OF_SCOPE_MESSAGE });
      if (scope === "committee") {
        return {
          scope,
          application: committeeApplicationProjection(application) as CommitteeOverviewApplication,
          facts: [] as FactView[],
          evidence: [] as EvidenceView[],
          tasks: [] as TaskView[],
          documents: [] as DocumentView[],
          verificationAttempts: [] as AttemptView[],
          queueTabs: undefined,
        };
      }
      const [
        facts,
        evidence,
        tasks,
        documents,
        attempts,
        openRequests,
        judgmentRows,
        latestEvaluation,
        versionRows,
      ] = await Promise.all([
        db
          .select()
          .from(applicationFacts)
          .where(eq(applicationFacts.applicationId, application.id))
          .orderBy(desc(applicationFacts.recordedAt)),
        db
          .select()
          .from(applicationEvidence)
          .where(eq(applicationEvidence.applicationId, application.id))
          .orderBy(desc(applicationEvidence.updatedAt)),
        db
          .select()
          .from(caseStudyTasks)
          .where(eq(caseStudyTasks.applicationId, application.id))
          .orderBy(desc(caseStudyTasks.updatedAt)),
        db
          .select()
          .from(applicationDocuments)
          .where(fileDocumentsWhere(application.id))
          .orderBy(desc(applicationDocuments.createdAt)),
        db
          .select()
          .from(verificationAttempts)
          .where(eq(verificationAttempts.applicationId, application.id))
          .orderBy(desc(verificationAttempts.attemptedAt), desc(verificationAttempts.id)),
        db
          .select({ source: completionRequests.source })
          .from(completionRequests)
          .where(
            and(
              eq(completionRequests.applicationId, application.id),
              eq(completionRequests.status, "open")
            )
          ),
        db
          .select()
          .from(humanJudgments)
          .where(eq(humanJudgments.applicationId, application.id))
          .orderBy(humanJudgments.id),
        db
          .select({ id: applicationEvaluations.id, outputs: applicationEvaluations.outputs })
          .from(applicationEvaluations)
          .where(
            and(
              eq(applicationEvaluations.applicationId, application.id),
              eq(applicationEvaluations.isPreliminary, 0)
            )
          )
          .orderBy(desc(applicationEvaluations.id))
          .limit(1),
        application.selectedPolicyVersionId
          ? db
              .select({
                id: criteriaPolicyVersions.id,
                ruleSchema: criteriaPolicyVersions.ruleSchema,
              })
              .from(criteriaPolicyVersions)
              .where(eq(criteriaPolicyVersions.id, application.selectedPolicyVersionId))
              .limit(1)
          : Promise.resolve([]),
      ]);
      // الأحكام والشروط والتصعيد والتفسير المعتمد للموظف وحده (نطاق اللجنة أعلاه بلا أي منها).
      const version = versionRows[0];
      const guidance: PolicyGuidanceSourceV2[] = version
        ? await loadPolicyGuidance(db, { id: version.id, ruleSchema: version.ruleSchema })
        : [];
      return {
        scope,
        /** («مصير الطلبات القائمة» فعلي): انتظار النسخة الجديدة من البرنامج، أو الانتقال إليها وما تغيّر، في رأس صفحة الدراسة. */
        versionTransition: await versionTransitionView(db, application, new Date()),
        judgments: judgmentViews(judgmentRows, application.selectedPolicyVersionId ?? null),
        conditions: conditionsView(latestEvaluation[0], version?.ruleSchema),
        escalations: tasks.filter(task => task.taskType === "escalation").map(escalationView),
        guidance,
        /** طلب الاستكمال المفتوح مرحّل وحده (0017): يستبدله الباحث ببنود محددة عبر T05 من «ناقص» (only_legacy_completion_open). */
        legacyCompletionOpen:
          openRequests.length > 0 &&
          openRequests.every(request => request.source === "legacy_migration"),
        application,
        facts: facts.map(factView),
        evidence: evidence.map(evidenceView),
        tasks: tasks.map(taskView),
        documents: documents
          .filter(document => documentVisibleInScope(scope, ctx.user.id, document))
          .map(documentView),
        verificationAttempts: attempts.map(attemptView),
        queueTabs: staffQueueTabs(scope, application, ctx.user.id),
      };
    }),

  recordFact: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        fieldKey: z.string().trim().min(1).max(96),
        fieldLabel: z.string().trim().min(1).max(180),
        valueKind,
        value: jsonValue,
        applicability: z.enum(["applicable", "not_applicable", "unknown"]).default("applicable"),
        evidenceState: evidenceState.default("declared"),
        isPolicyValue: z.boolean().default(false),
        policyRationale: z.string().trim().max(2000).optional(),
        // فترة الحقيقة ومصدرها، فلا يُعلن تعارض قبل مطابقة الفترة، ويُرجَّح المصدر الرسمي ثم المستند ثم الإقرار.
        periodStart: calendarDateInput.optional(),
        periodEnd: calendarDateInput.optional(),
        sourceKind: z.enum(FACT_SOURCE_KINDS).optional(),
        // إحلال حقيقة محل أخرى لمفتاحها نفسه في الطلب نفسه، وتلزم changeKind ومبررها حين ينزل المصدر رتبة.
        supersedesFactId: z.number().int().positive().optional(),
        changeKind: z.enum(FACT_CHANGE_KINDS).optional(),
        changeRationale: z.string().trim().max(2000).optional(),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const issue =
        factInputIssue(input) ??
        periodIssue(input.periodStart, input.periodEnd) ??
        (input.changeKind && !input.supersedesFactId
          ? "سبب التغيير يخص حقيقة مستبدلة؛ اختر الحقيقة التي تستبدلها أو احذف سبب التغيير."
          : null);
      if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "recordFact",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const definition = await activeDefinition(tx, input.fieldKey);
          if (!definition)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "اختر مفهومًا نشطًا من قاموس المفاهيم قبل تسجيل الحقيقة؛ لا تحفظ المنصة رمزًا حرًا لا تعرف السياسة معناه.",
            });
          if (definition.name !== input.fieldLabel)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "اسم الحقيقة لا يطابق المفهوم المعتمد في القاموس. اختر المفهوم من القائمة بدل كتابة الاسم يدويًا.",
            });
          const {
            idempotencyKey: _key,
            periodStart,
            periodEnd,
            sourceKind,
            supersedesFactId,
            changeKind,
            changeRationale,
            ...values
          } = input;
          if (supersedesFactId !== undefined) {
            // تحت قفل الطلب: الحقيقة المستبدلة من هذا الطلب نفسه (لا IDOR عبر الطلبات) وغير منسوخة سلفًا، ومفتاحها ورتبة مصدرها.
            const target = (
              await tx
                .select({
                  id: applicationFacts.id,
                  fieldKey: applicationFacts.fieldKey,
                  sourceKind: applicationFacts.sourceKind,
                })
                .from(applicationFacts)
                .where(
                  and(
                    eq(applicationFacts.id, supersedesFactId),
                    eq(applicationFacts.applicationId, locked.id)
                  )
                )
                .limit(1)
            )[0];
            if (!target)
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "الحقيقة المراد استبدالها غير موجودة في هذا الطلب.",
              });
            const taken = await tx
              .select({ id: applicationFacts.id })
              .from(applicationFacts)
              .where(
                and(
                  eq(applicationFacts.applicationId, locked.id),
                  eq(applicationFacts.supersedesFactId, target.id)
                )
              )
              .limit(1);
            if (taken[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "هذه الحقيقة استُبدلت بحقيقة أحدث. استبدل الأحدث.",
              });
            const rank = supersessionIssue({
              superseded: target,
              fieldKey: input.fieldKey,
              sourceKind: sourceKind ?? null,
              changeKind: changeKind ?? null,
              changeRationale,
            });
            if (rank) throw new TRPCError({ code: "BAD_REQUEST", message: rank });
          }
          const created = await tx.insert(applicationFacts).values({
            ...values,
            applicationId: locked.id,
            isPolicyValue: input.isPolicyValue ? 1 : 0,
            periodStart: periodStart ? localCalendarDate(periodStart) : null,
            periodEnd: periodEnd ? localCalendarDate(periodEnd) : null,
            sourceKind: sourceKind ?? null,
            supersedesFactId: supersedesFactId ?? null,
            changeKind: changeKind ?? null,
            recordedByUserId: ctx.user.id,
          });
          const factId = Number(created[0].insertId);
          const supersession =
            supersedesFactId !== undefined
              ? {
                  supersedesFactId,
                  changeKind: changeKind ?? null,
                  changeRationale: changeRationale?.trim() || null,
                }
              : {};
          return {
            event: {
              eventType: "case_fact_recorded",
              message: `سُجلت حقيقة «${input.fieldLabel}» من نوع ${arabicSystemLabel(input.valueKind, "قيمة مسجلة")}.`,
              metadata: {
                factId,
                fieldKey: input.fieldKey,
                valueKind: input.valueKind,
                evidenceState: input.evidenceState,
                isPolicyValue: input.isPolicyValue,
                periodStart: periodStart ?? null,
                periodEnd: periodEnd ?? null,
                sourceKind: sourceKind ?? null,
                ...supersession,
              },
            },
            result: { id: factId, success: true as const },
          };
        },
      });
    }),

  /**
   * إقرارات المتقدم المقترحة حقائق: حقول مرحلة المتقدم المرئية في نسخة الطلب المثبتة بمفتاح قاموس نشط، بلا مفاتيح لها حقيقة غير منسوخة.
   * القيمة تُقرأ في الخادم؛ والحساس (وبطاقة الحقل الفارغة) مقنَّع فلا قيمة له في الاستجابة. نطاقا الباحث (casework وall) وحدهما، وطرف الطلب FORBIDDEN.
   */
  declarationProposals: permissionProcedure("application.read.casework", "application.read.all")
    .input(z.object({ applicationId }))
    .query(async ({ ctx, input }) => {
      const { db, application } = await caseworkScopeApplication(ctx, input.applicationId);
      const { proposals } = await loadDeclarationProposals(db as unknown as Tx, application);
      return { applicationId: application.id, proposals };
    }),

  /**
   * تبنّي إقرارات المتقدم حقائق declared. الخادم يعيد حساب الاقتراحات تحت القفل ويرفض كل مفتاح خارجها (لا قيمة من العميل)، ويكتب القيمة
   * من بيانات المتقدم. الحقيقة declared وisPolicyValue=0 فلا تغيّر مخرجات المقيّم، وحدثها من أحداث الدراسة فالمتبنّي يُعد دارسًا (القاعدة 2).
   */
  adoptDeclarations: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        fieldKeys: z
          .array(z.string().trim().min(1).max(96))
          .min(1, "اختر إقرارًا واحدًا على الأقل.")
          .max(100),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (new Set(input.fieldKeys).size !== input.fieldKeys.length)
        throw new TRPCError({ code: "BAD_REQUEST", message: "تكرّر إقرار في الاختيار." });
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "adoptDeclarations",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const { proposals, raw } = await loadDeclarationProposals(tx, locked);
          const allowed = new Map(proposals.map(proposal => [proposal.fieldKey, proposal]));
          const outside = input.fieldKeys.filter(fieldKey => !allowed.has(fieldKey));
          if (outside.length)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "بعض الإقرارات المختارة ليست ضمن المقترح لهذا الطلب (قد تغيّر الطلب أو سُجلت لها حقيقة). حدّث القائمة ثم اختر من جديد.",
            });
          const factIds: number[] = [];
          for (const fieldKey of input.fieldKeys) {
            const proposal = allowed.get(fieldKey)!;
            const created = await tx.insert(applicationFacts).values({
              recordedByUserId: ctx.user.id,
              applicationId: locked.id,
              fieldKey,
              fieldLabel: proposal.fieldLabel,
              valueKind: "declared",
              evidenceState: "declared",
              sourceKind: "declaration",
              applicability: "applicable",
              isPolicyValue: 0,
              value: { value: raw.get(fieldKey) },
            });
            factIds.push(Number(created[0].insertId));
          }
          const fieldKeys = [...input.fieldKeys].sort();
          return {
            event: {
              eventType: "case_declarations_adopted",
              message: `تُبنّيت ${input.fieldKeys.length} من إقرارات المتقدم حقائق مصرحًا بها بلا اعتماد للسياسة.`,
              metadata: { fieldKeys, factIds },
            },
            result: { adopted: factIds.length, factIds, success: true as const },
          };
        },
      });
    }),

  createEvidence: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        factId: z.number().int().positive().optional(),
        documentId: z.number().int().positive().optional(),
        evidenceType: z.string().trim().min(1).max(96),
        title: z.string().trim().min(1).max(180),
        externalReference: z.string().trim().max(255).optional(),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "createEvidence",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          if (input.factId) {
            const fact = await tx
              .select({ id: applicationFacts.id })
              .from(applicationFacts)
              .where(
                and(
                  eq(applicationFacts.id, input.factId),
                  eq(applicationFacts.applicationId, locked.id)
                )
              )
              .limit(1);
            if (!fact[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "لا يمكن ربط الدليل بحقيقة تخص طلبًا آخر.",
              });
          }
          if (input.documentId) {
            const document = await tx
              .select({
                id: applicationDocuments.id,
                uploadState: applicationDocuments.uploadState,
              })
              .from(applicationDocuments)
              .where(
                and(eq(applicationDocuments.id, input.documentId), fileDocumentsWhere(locked.id))
              )
              .limit(1);
            if (!document[0] || isStagedUpload(document[0]))
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "لا يمكن ربط الدليل بمرفق يخص طلبًا آخر أو لم يُرسل بعد.",
              });
          }
          const { idempotencyKey: _key, ...values } = input;
          const created = await tx
            .insert(applicationEvidence)
            .values({ ...values, applicationId: locked.id });
          const evidenceId = Number(created[0].insertId);
          return {
            event: {
              eventType: "case_evidence_requested",
              message: `أضيف دليل مطلوب: ${input.title}.`,
              metadata: {
                evidenceId,
                evidenceType: input.evidenceType,
                factId: input.factId ?? null,
              },
            },
            result: { id: evidenceId, success: true as const },
          };
        },
      });
    }),

  reviewEvidence: permissionProcedure("casework.verify")
    .input(
      z.object({
        evidenceId: z.number().int().positive(),
        state: z.enum(["received", "verified", "rejected", "conflicting"]),
        reviewerNote: z.string().trim().min(3).max(2000),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrFail();
      const located = await db
        .select({ applicationId: applicationEvidence.applicationId })
        .from(applicationEvidence)
        .where(eq(applicationEvidence.id, input.evidenceId))
        .limit(1);
      if (!located[0]) throw new TRPCError({ code: "NOT_FOUND", message: "الدليل غير موجود." });
      return caseworkWrite(ctx, {
        applicationId: located[0].applicationId,
        permission: "casework.verify",
        action: "reviewEvidence",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const rows = await tx
            .select()
            .from(applicationEvidence)
            .where(
              and(
                eq(applicationEvidence.id, input.evidenceId),
                eq(applicationEvidence.applicationId, locked.id)
              )
            )
            .limit(1)
            .for("update");
          const evidence = rows[0];
          if (!evidence) throw new TRPCError({ code: "NOT_FOUND", message: "الدليل غير موجود." });
          // ضغطة ثانية على الإجراء نفسه (بلا مفتاح التكرار نفسه) لا تكتب قيدًا ثانيًا في السجل الدائم.
          if (evidence.state === input.state)
            throw new TRPCError({
              code: "CONFLICT",
              message: `الدليل «${evidence.title}» بهذه الحالة فعلًا. حدّث الصفحة لترى آخر ما سُجّل.`,
            });
          if (
            input.state === "rejected" &&
            evidence.state !== "rejected" &&
            (await linkedToCurrentJudgment(tx, locked, evidence.id))
          ) {
            throw workflowError("BAD_REQUEST", ["judgment_evidence_required"], {
              message:
                "هذا الدليل يسند حكمًا بشريًا ساريًا؛ صحّح الحكم أولًا بحكم جديد لا يستند إليه، ثم ارفض الدليل. وإلى ذلك اجعله «مستلمًا» أو «متعارضًا» فيبقى القرار محجوبًا.",
            });
          }
          await tx
            .update(applicationEvidence)
            .set({
              state: input.state,
              reviewerNote: input.reviewerNote,
              reviewedByUserId: ctx.user.id,
              reviewedAt: new Date(),
            })
            .where(eq(applicationEvidence.id, evidence.id));
          return {
            event: {
              eventType: "case_evidence_reviewed",
              message: `حالة الدليل «${evidence.title}»: ${arabicSystemLabel(input.state, "راجعت")}.`,
              metadata: { evidenceId: evidence.id, state: input.state },
            },
            result: { success: true as const },
          };
        },
      });
    }),

  /** مراجعة المرفق، ومعها تاريخ المستند نفسه (documentDate، لعمر مستند الدخل) وتاريخ انتهائه (expiresAt، للهوية يوم القرار). الغائب لا يُمحى. */
  reviewDocument: permissionProcedure("casework.verify")
    .input(
      z.object({
        documentId: z.number().int().positive(),
        verificationState: z.enum(["verified", "rejected"]),
        reviewerNote: z.string().trim().min(3).max(2000),
        documentDate: calendarDateInput.optional(),
        expiresAt: calendarDateInput.optional(),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrFail();
      const located = await db
        .select({ applicationId: applicationDocuments.applicationId })
        .from(applicationDocuments)
        .where(eq(applicationDocuments.id, input.documentId))
        .limit(1);
      if (!located[0]) throw new TRPCError({ code: "NOT_FOUND", message: "المرفق غير موجود." });
      return caseworkWrite(ctx, {
        applicationId: located[0].applicationId,
        permission: "casework.verify",
        action: "reviewDocument",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const rows = await tx
            .select()
            .from(applicationDocuments)
            .where(
              and(eq(applicationDocuments.id, input.documentId), fileDocumentsWhere(locked.id))
            )
            .limit(1)
            .for("update");
          const document = rows[0];
          if (!document || isStagedUpload(document))
            throw new TRPCError({ code: "NOT_FOUND", message: "المرفق غير موجود أو لم يُرسل بعد." });
          await tx
            .update(applicationDocuments)
            .set({
              verificationState: input.verificationState,
              ...(input.documentDate
                ? { documentDate: localCalendarDate(input.documentDate) }
                : {}),
              ...(input.expiresAt ? { expiresAt: localCalendarDate(input.expiresAt) } : {}),
            })
            .where(eq(applicationDocuments.id, document.id));
          return {
            event: {
              eventType: "case_document_reviewed",
              message: `حالة مرفق «${document.originalFilename}»: ${input.verificationState === "verified" ? "تم التحقق" : "مرفوض"}.`,
              metadata: {
                documentId: document.id,
                verificationState: input.verificationState,
                reviewerNote: input.reviewerNote,
                documentDate: input.documentDate ?? null,
                expiresAt: input.expiresAt ?? null,
              },
            },
            result: { success: true as const },
          };
        },
      });
    }),

  /** مهمة دراسة يدوية. strength: قوة النص الذي أنشأها؛ blocksDecision = taskBlocksDecision(strength)، فغير الملزمة لا تحجب، وبلا قوة تُعد ملزمة حاجبة. */
  createTask: permissionProcedure("casework.recommend")
    .input(
      z.object({
        applicationId,
        factId: z.number().int().positive().optional(),
        evidenceId: z.number().int().positive().optional(),
        taskType: z.enum([
          "evidence_request",
          "verify_fact",
          "human_judgment",
          "follow_up",
          "committee_brief",
        ]),
        title: z.string().trim().min(1).max(180),
        instructions: z.string().trim().min(3).max(4000),
        priority: z.enum(["normal", "high"]).default("normal"),
        strength: z.enum(STRENGTHS).optional(),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.recommend",
        action: "createTask",
        input,
        bumpsData: false,
        write: async (tx, locked) => {
          if (input.factId) {
            const fact = await tx
              .select({ id: applicationFacts.id })
              .from(applicationFacts)
              .where(
                and(
                  eq(applicationFacts.id, input.factId),
                  eq(applicationFacts.applicationId, locked.id)
                )
              )
              .limit(1);
            if (!fact[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "لا يمكن ربط المهمة بحقيقة تخص طلبًا آخر.",
              });
          }
          if (input.evidenceId) {
            const evidence = await tx
              .select({ id: applicationEvidence.id })
              .from(applicationEvidence)
              .where(
                and(
                  eq(applicationEvidence.id, input.evidenceId),
                  eq(applicationEvidence.applicationId, locked.id)
                )
              )
              .limit(1);
            if (!evidence[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "لا يمكن ربط المهمة بدليل يخص طلبًا آخر.",
              });
          }
          const { idempotencyKey: _key, ...values } = input;
          // المهمة اليدوية بلا effectKey (NULL لا يتعارض مع القيد الفريد)؛ مفاتيح الآثار يكتبها ensureEffectTask وحده.
          const blocksDecision = taskBlocksDecision(input.strength);
          const created = await tx.insert(caseStudyTasks).values({
            ...values,
            applicationId: locked.id,
            createdByUserId: ctx.user.id,
            assignedToUserId: ctx.user.id,
            strength: input.strength ?? null,
            blocksDecision,
          });
          const taskId = Number(created[0].insertId);
          return {
            event: {
              eventType: "case_task_created",
              message: `أُنشئت مهمة دراسة: ${input.title}.`,
              metadata: {
                taskId,
                taskType: input.taskType,
                priority: input.priority,
                strength: input.strength ?? null,
                blocksDecision,
              },
            },
            result: { id: taskId, success: true as const },
          };
        },
      });
    }),

  /**
   * تحديث المهمة. outcome: مخرج الإغلاق (done أو not_possible أو not_needed) مع completed وحده، وnot_possible يلزمه سبب
   * التعذر (notPossibleReason ≥ 10). إعادة الفتح تمسح المخرج. مهمة التصعيد مرفوضة.
   */
  updateTask: permissionProcedure("casework.recommend")
    .input(
      z.object({
        taskId: z.number().int().positive(),
        status: taskStatus,
        resultNote: z.string().trim().max(4000).optional(),
        outcome: z.enum(TASK_OUTCOMES).optional(),
        notPossibleReason: z.string().trim().max(2000).optional(),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const issue = taskInputIssue(input) ?? taskOutcomeIssue(input);
      if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
      const db = await dbOrFail();
      const located = await db
        .select({ applicationId: caseStudyTasks.applicationId })
        .from(caseStudyTasks)
        .where(eq(caseStudyTasks.id, input.taskId))
        .limit(1);
      if (!located[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "مهمة الدراسة غير موجودة." });
      return caseworkWrite(ctx, {
        applicationId: located[0].applicationId,
        permission: "casework.recommend",
        action: "updateTask",
        input,
        bumpsData: false,
        write: async (tx, locked) => {
          const rows = await tx
            .select()
            .from(caseStudyTasks)
            .where(
              and(eq(caseStudyTasks.id, input.taskId), eq(caseStudyTasks.applicationId, locked.id))
            )
            .limit(1)
            .for("update");
          const task = rows[0];
          if (!task)
            throw new TRPCError({ code: "NOT_FOUND", message: "مهمة الدراسة غير موجودة." });
          // مهمة التصعيد لا تُغلق ولا تُلغى ولا تُعاد فتحها من هنا. يغلقها جواب مسؤول السياسة وحده (casework.answerEscalation
          // escalationAnswerError: المجيب غير الرافع)، فلا يرفع رافعها حاجب القرار (blocksDecision = 1) بلا تفسير.
          if (task.taskType === "escalation")
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "مهمة تصعيد الحكم تُغلق بجواب مسؤول السياسة وحده، لا بتحديث حالتها من مساحة الدراسة.",
            });
          // كما في reviewEvidence، تكرار الحالة نفسها لا يكتب قيدًا ثانيًا.
          if (task.status === input.status)
            throw new TRPCError({
              code: "CONFLICT",
              message: `مهمة الدراسة «${task.title}» بهذه الحالة فعلًا. حدّث الصفحة لترى آخر ما سُجّل.`,
            });
          const done = input.status === "completed";
          const outcome = done ? (input.outcome ?? null) : null;
          await tx
            .update(caseStudyTasks)
            .set({
              status: input.status,
              resultNote: input.resultNote,
              completedByUserId: done ? ctx.user.id : null,
              completedAt: done ? new Date() : null,
              outcome,
              notPossibleReason:
                outcome === "not_possible" ? (input.notPossibleReason ?? null) : null,
            })
            .where(eq(caseStudyTasks.id, task.id));
          return {
            event: {
              eventType: "case_task_updated",
              message: `تغيرت حالة مهمة الدراسة «${task.title}» إلى ${arabicSystemLabel(input.status)}.`,
              metadata: { taskId: task.id, status: input.status, outcome },
            },
            result: { success: true as const },
          };
        },
      });
    }),

  /**
   * محاولة تحقق: تُحفظ في verification_attempts بحدث verification_attempt_recorded. والنتيجة unavailable تكتب حقيقة
   * «متعذر التحقق» (evidenceState='unverifiable'، applicability='unknown'، غير معتمدة للسياسة)، فلا تصير «لا» ولا صفرًا ولا رفضًا،
   * ويبقى تصريح المتقدم كما هو في قراءة السياسة. البديل المطلوب يُحفظ مع المحاولة.
   * وإن كانت المعلومة شرطًا للحسم في هذه المرحلة (isDecisiveFactKey على النسخة المثبتة) يُعلَّق القرار المعتمد عليها فقط
   * بدليل بديل «مطلوب» (unverifiableHoldReference)، فيوقف اكتمال T12 (evidence_pending) والقرار (caseworkBlockerResult) حتى يُراجَع البديل.
   * يُعاد استعمال دليل البديل القائم غير المرفوض، ولا يُنشأ ثانٍ؛ والمرفوض لا يرفع التعليق فيُطلب بديل جديد. وغير الحاسمة لا تعلّق شيئًا.
   */
  recordVerificationAttempt: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        idempotencyKey: idempotencyKeyInput,
        factKey: z.string().trim().min(1).max(96).optional(),
        sourceKind: attemptSourceKind,
        sourceLabel: z.string().trim().min(2).max(180),
        outcome: attemptOutcome,
        attemptedAt: z.date().optional(),
        alternativeRequested: z.string().trim().max(255).optional(),
        note: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const issue = verificationAttemptInputIssue(input, now);
      if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "recordVerificationAttempt",
        input,
        bumpsData: (result: { factId: number | null }) => result.factId !== null,
        write: async (tx, locked) => {
          const definition = input.factKey ? await activeDefinition(tx, input.factKey) : null;
          if (input.factKey && !definition)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "اختر المعلومة من قاموس المفاهيم النشط؛ لا تُسجل محاولة تحقق على رمز حر.",
            });
          const created = await tx.insert(verificationAttempts).values({
            applicationId: locked.id,
            factKey: input.factKey ?? null,
            sourceKind: input.sourceKind,
            sourceLabel: input.sourceLabel,
            outcome: input.outcome,
            attemptedAt: input.attemptedAt ?? now,
            attemptedByUserId: ctx.user.id,
            alternativeRequested: input.alternativeRequested || null,
            note: input.note || null,
          });
          const attemptId = Number(created[0].insertId);
          let factId: number | null = null;
          let decisive = false;
          let holdEvidenceId: number | null = null;
          if (input.outcome === "unavailable" && definition) {
            const fact = await tx.insert(applicationFacts).values({
              applicationId: locked.id,
              fieldKey: definition.key,
              fieldLabel: definition.name,
              valueKind: "declared",
              value: { state: "unverifiable", verificationAttemptId: attemptId },
              applicability: "unknown",
              evidenceState: "unverifiable",
              isPolicyValue: 0,
              recordedByUserId: ctx.user.id,
            });
            factId = Number(fact[0].insertId);
            const version = locked.selectedPolicyVersionId
              ? (
                  await tx
                    .select({
                      id: criteriaPolicyVersions.id,
                      ruleSchema: criteriaPolicyVersions.ruleSchema,
                    })
                    .from(criteriaPolicyVersions)
                    .where(eq(criteriaPolicyVersions.id, locked.selectedPolicyVersionId))
                    .limit(1)
                )[0]
              : undefined;
            decisive = Boolean(
              version &&
              isDecisiveFactKey(version.ruleSchema as EligibilityRuleSchema, definition.key)
            );
            if (version && decisive) {
              const reference = unverifiableHoldReference(version.id, definition.key);
              const standing = await tx
                .select({ id: applicationEvidence.id })
                .from(applicationEvidence)
                .where(
                  and(
                    eq(applicationEvidence.applicationId, locked.id),
                    eq(applicationEvidence.externalReference, reference),
                    inArray(applicationEvidence.state, [
                      "requested",
                      "received",
                      "conflicting",
                      "verified",
                    ])
                  )
                )
                .orderBy(desc(applicationEvidence.id))
                .limit(1)
                .for("update");
              if (standing[0]) holdEvidenceId = standing[0].id;
              else {
                const hold = await tx.insert(applicationEvidence).values({
                  applicationId: locked.id,
                  factId,
                  evidenceType: "verification_alternative",
                  title:
                    `بديل تحقق مطلوب لـ«${definition.name}»: ${input.alternativeRequested}`.slice(
                      0,
                      180
                    ),
                  externalReference: reference,
                  state: "requested",
                });
                holdEvidenceId = Number(hold[0].insertId);
              }
            }
          }
          const subject = definition ? ` لـ«${definition.name}»` : "";
          const hold =
            input.outcome !== "unavailable"
              ? ""
              : decisive
                ? " المعلومة شرط للحسم في هذه المرحلة، فعُلّق القرار المعتمد عليها حتى يُراجَع البديل."
                : " المعلومة غير حاسمة في هذه المرحلة، فتُستكمل بقية الأعمال.";
          const alternative =
            input.outcome === "unavailable"
              ? ` سُجلت المعلومة «متعذرة التحقق» لا صفرًا، والبديل المطلوب: ${input.alternativeRequested}.${hold}`
              : "";
          return {
            event: {
              eventType: "verification_attempt_recorded",
              message: `محاولة تحقق${subject} من ${ATTEMPT_SOURCE_LABELS[input.sourceKind]} «${input.sourceLabel}»: ${ATTEMPT_OUTCOME_LABELS[input.outcome]}.${alternative}`,
              metadata: {
                attemptId,
                factKey: input.factKey ?? null,
                sourceKind: input.sourceKind,
                outcome: input.outcome,
                factId,
                decisive,
                holdEvidenceId,
              },
            },
            result: { id: attemptId, factId, decisive, holdEvidenceId, success: true as const },
          };
        },
      });
    }),

  /**
   * بطاقة الحكم البشري: النتيجة والمبرر (20..4000) والأدلة والصاحب والتاريخ والنطاق، عبر caseworkWrite
   * (القفل، والقاعدة 1 والحالة النهائية والتقديم، والقاعدة 7، ومنع التكرار؛ وهي معًا judgmentRecorderError) وحدث judgment_recorded، ثم
   * bumpDataRevision (فيجري T18 إن كان تغييرًا جوهريًا). على نسخة الطلب المختارة، وهدفه من تعريف النسخة (judgmentTargetFor)
   * والنطاق = موضوع الشرط بلا مرجع (judgmentScopeError، فيُكتب scopeRefId = NULL). كل معرّف في المدخل يُحمَّل ويُطابق الطلب
   * الأدلة والحكم المنسوخ ومهمة التصعيد. إدراج فقط: التصحيح حكم جديد ينسخ الساري (supersedesJudgmentId)، ولا يُعدَّل حكم أبدًا.
   */
  recordJudgment: permissionProcedure("casework.recommend")
    .input(
      z.object({
        applicationId,
        judgmentKey: z.string().trim().min(1).max(96),
        scope: z.enum(JUDGMENT_SCOPES),
        scopeRefId: z.number().int().positive().nullable().optional(),
        result: z.enum(JUDGMENT_RESULTS),
        rationale: z
          .string()
          .trim()
          .min(
            JUDGMENT_RATIONALE_MIN,
            `اكتب مبرر الحكم في ${JUDGMENT_RATIONALE_MIN} حرفًا على الأقل؛ لا تكفي علامة نعم.`
          )
          .max(JUDGMENT_RATIONALE_MAX),
        evidenceIds: z
          .array(z.number().int().positive())
          .max(20, "لا يُربط الحكم بأكثر من 20 دليلًا."),
        supersedesJudgmentId: z.number().int().positive().optional(),
        escalationTaskId: z.number().int().positive().optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const evidenceIds = Array.from(new Set(input.evidenceIds)).sort((a, b) => a - b);
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.recommend",
        action: "recordJudgment",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const version = await selectedVersionOf(tx, locked);
          if (!version)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "لا توجد نسخة سياسة مثبتة لهذا الطلب؛ لا يُسجَّل حكم بشري بلا نسخة يُقرأ عليها.",
            });
          const target = judgmentTargetFor(version.ruleSchema, input.judgmentKey);
          const scopeError = judgmentScopeError(target, {
            scope: input.scope,
            scopeRefId: input.scopeRefId,
          });
          if (scopeError || !target)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                scopeError ?? "لا يعرّف إصدار السياسة المطبق على هذا الطلب حكمًا بشريًا بهذا المفتاح.",
            });
          if (evidenceIds.length) {
            const rows = await tx
              .select({
                id: applicationEvidence.id,
                applicationId: applicationEvidence.applicationId,
                state: applicationEvidence.state,
              })
              .from(applicationEvidence)
              .where(inArray(applicationEvidence.id, evidenceIds));
            if (
              rows.length !== evidenceIds.length ||
              rows.some(row => row.applicationId !== locked.id)
            )
              throw workflowError("FORBIDDEN", ["out_of_scope"], {
                message: "دليل الحكم لا يخص هذا الطلب.",
              });
            // الحكم يحمل دليله، والمحرك يعد الأدلة المرتبطة (evidenceCount). فلا يُربط إلا دليل وصل (مستلم أو موثق)
            // «مطلوب» لم يصل (كطلب الدليل الذي تنشئه T12) أو «مرفوض» أو «متعارض» لا يسند حكمًا ولا يُعد دليلًا كافيًا.
            if (rows.some(row => !JUDGMENT_EVIDENCE_STATES.includes(row.state)))
              throw workflowError("BAD_REQUEST", ["judgment_evidence_required"], {
                message:
                  "لا يُسند الحكم إلا بدليل مستلم أو موثق؛ الدليل المطلوب الذي لم يصل والمرفوض والمتعارض لا تُربط بالحكم.",
              });
          }
          // الحكم الذي يدّعي نتيجة (متحقق أو غير متحقق أو جزئي) يحمل دليله حين يشترطه الشرط. و«غير معروف» لا يدّعي شيئًا فلا يشترطه
          // هو المخرج الصادق حين يتبيّن عيب الدليل الوحيد ولا بديل، فيُصحَّح الحكم إليه ثم يُرفض الدليل، والمحرك يقرؤه unknown
          // فأثره whenUnknown؛ لا يُوثَّق دليل معيب ولا يُنشأ دليل وهمي.
          if (target.requiresEvidence && !evidenceIds.length && input.result !== "unknown")
            throw workflowError("BAD_REQUEST", ["judgment_evidence_required"]);
          if (input.supersedesJudgmentId) {
            const prior = (
              await tx
                .select()
                .from(humanJudgments)
                .where(eq(humanJudgments.id, input.supersedesJudgmentId))
                .limit(1)
            )[0];
            if (!prior || prior.applicationId !== locked.id)
              throw workflowError("FORBIDDEN", ["out_of_scope"], {
                message: "الحكم المراد تصحيحه لا يخص هذا الطلب.",
              });
            if (
              prior.judgmentKey !== input.judgmentKey ||
              prior.scope !== input.scope ||
              prior.policyVersionId !== version.id
            )
              throw new TRPCError({
                code: "BAD_REQUEST",
                message:
                  "يُصحَّح الحكم بحكم على الشرط نفسه ونطاقه في نسخة الطلب الحالية؛ حكم النسخة السابقة لا يُصحَّح بل يُسجَّل حكم جديد.",
              });
            const already = await tx
              .select({ id: humanJudgments.id })
              .from(humanJudgments)
              .where(eq(humanJudgments.supersedesJudgmentId, prior.id))
              .limit(1);
            if (already[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "هذا الحكم صُحّح من قبل؛ صحّح الحكم الساري الأحدث.",
              });
          }
          if (input.escalationTaskId) {
            const task = (
              await tx
                .select({
                  applicationId: caseStudyTasks.applicationId,
                  taskType: caseStudyTasks.taskType,
                })
                .from(caseStudyTasks)
                .where(eq(caseStudyTasks.id, input.escalationTaskId))
                .limit(1)
            )[0];
            if (!task || task.applicationId !== locked.id || task.taskType !== "escalation")
              throw workflowError("FORBIDDEN", ["out_of_scope"], {
                message: "مهمة التصعيد لا تخص هذا الطلب.",
              });
          }
          const created = await tx.insert(humanJudgments).values({
            applicationId: locked.id,
            policyVersionId: version.id,
            judgmentKey: input.judgmentKey,
            scope: input.scope,
            scopeRefId: null,
            result: input.result,
            rationale: input.rationale,
            evidenceIds,
            recordedByUserId: ctx.user.id,
            recordedAt: new Date(),
            supersedesJudgmentId: input.supersedesJudgmentId ?? null,
            escalationTaskId: input.escalationTaskId ?? null,
          });
          const judgmentId = Number(created[0].insertId);
          return {
            event: {
              eventType: "judgment_recorded",
              message: `${input.supersedesJudgmentId ? "صُحّح" : "سُجّل"} حكم بشري على «${arabicSafeText(target.label, "شرط في السياسة")}».`,
              metadata: {
                judgmentId,
                judgmentKey: input.judgmentKey,
                scope: input.scope,
                result: input.result,
                policyVersionId: version.id,
                evidenceCount: evidenceIds.length,
                supersedesJudgmentId: input.supersedesJudgmentId ?? null,
                escalationTaskId: input.escalationTaskId ?? null,
              },
            },
            // bumpDataRevision بعد الحدث يزيد المراجعة واحدًا تحت القفل نفسه.
            result: { judgmentId, dataRevision: locked.dataRevision + 1 },
          };
        },
      });
    }),

  /**
   * تصعيد حكم غير مغطى لمسؤول السياسة («يستطيع تصعيد الحالات غير المغطاة»): مهمة escalation عبر ensureEffectTask بمفتاح
   * effectTaskKeys.escalation(judgmentKey, idempotencyKey)، غير مسندة، ملزمة حاجبة حتى يُجاب (الافتراض الأشد عن قصد)، والحدث
   * case_task_created، والإشعار judgment_escalated لمسؤولي السياسة بلا مرجع الطلب. القاعدة نفسها لمسجل الحكم (caseworkWrite).
   */
  escalateJudgment: permissionProcedure("casework.recommend")
    .input(
      z.object({
        applicationId,
        judgmentKey: z.string().trim().min(1).max(96),
        questionAr: z
          .string()
          .trim()
          .min(
            20,
            "اكتب سؤال التصعيد في 20 حرفًا على الأقل حتى يجيب عنه مسؤول السياسة بلا بيانات الطلب."
          )
          .max(2000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.recommend",
        action: "escalateJudgment",
        input,
        bumpsData: false,
        write: async (tx, locked) => {
          const version = await selectedVersionOf(tx, locked);
          const target = version ? judgmentTargetFor(version.ruleSchema, input.judgmentKey) : null;
          if (!version || !target)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "لا يعرّف إصدار السياسة المطبق على هذا الطلب حكمًا بشريًا بهذا المفتاح؛ لا يُصعَّد سؤال لا شرط له.",
            });
          const title = target.label.slice(0, 180);
          const ensured = await ensureEffectTask(tx, {
            applicationId: locked.id,
            effectKey: effectTaskKeys.escalation(input.judgmentKey, input.idempotencyKey),
            legacyTitle: null,
            values: {
              taskType: "escalation",
              title,
              instructions: input.questionAr,
              priority: "high",
              status: "open",
              createdByUserId: ctx.user.id,
              assignedToUserId: null,
              strength: "mandatory",
              blocksDecision: 1,
            },
          });
          const now = new Date();
          const rendered = renderNotification("judgment_escalated", {});
          for (const recipientUserId of await activePolicyOfficers(tx)) {
            if (!staffRecipientAllowed(recipientUserId, locked, ctx.user.id)) continue;
            // بلا applicationId في الإشعار، فلا يربط مسؤول السياسة السؤال بطلب بعينه.
            await insertNotificationIgnore(tx, {
              recipientUserId,
              applicationId: null,
              title: rendered.title,
              body: rendered.body,
              kind: rendered.kind,
              audience: rendered.audience,
              actionPath: rendered.actionPath,
              sentAt: now,
              createdAt: now,
              dedupeKey: dedupeKeys.escalation(ensured.taskId, "q", recipientUserId),
              deadlineId: null,
            });
          }
          return {
            event: {
              eventType: "case_task_created",
              message: `صُعّد سؤال الحكم «${arabicSafeText(title, "حكم بشري")}» إلى مسؤول السياسة.`,
              metadata: {
                taskId: ensured.taskId,
                taskType: "escalation",
                judgmentKey: input.judgmentKey,
                policyVersionId: version.id,
              },
            },
            result: { taskId: ensured.taskId },
          };
        },
      });
    }),

  /**
   * تصعيدات الأحكام لمسؤول السياسة: السؤال والشرط ومصدره والمنتج والنسخة، بلا applicationId ولا مرجع الطلب ولا بيانات المتقدم ولا
   * هوية الباحث. المصدر case_study_tasks بـ taskType = escalation؛ completed = answered وغيره open. الأحدث أولًا، وcursor = آخر taskId.
   */
  escalations: permissionProcedure("policy.edit")
    .input(
      z
        .object({
          status: z.enum(["open", "answered"]).optional(),
          cursor: z.number().int().positive().optional(),
        })
        .default({})
    )
    .query(async ({ input }) => {
      const db = await dbOrFail();
      const filters = [eq(caseStudyTasks.taskType, "escalation")];
      if (input.status === "answered") filters.push(eq(caseStudyTasks.status, "completed"));
      if (input.status === "open") filters.push(ne(caseStudyTasks.status, "completed"));
      if (input.cursor) filters.push(lt(caseStudyTasks.id, input.cursor));
      const rows = await db
        .select({
          taskId: caseStudyTasks.id,
          effectKey: caseStudyTasks.effectKey,
          title: caseStudyTasks.title,
          instructions: caseStudyTasks.instructions,
          status: caseStudyTasks.status,
          resultNote: caseStudyTasks.resultNote,
          completedAt: caseStudyTasks.completedAt,
          createdAt: caseStudyTasks.createdAt,
          policyVersionId: supportApplications.selectedPolicyVersionId,
          versionNumber: criteriaPolicyVersions.versionNumber,
          ruleSchema: criteriaPolicyVersions.ruleSchema,
          supportTypeName: supportTypes.name,
        })
        .from(caseStudyTasks)
        .innerJoin(supportApplications, eq(supportApplications.id, caseStudyTasks.applicationId))
        .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
        .leftJoin(
          criteriaPolicyVersions,
          eq(criteriaPolicyVersions.id, supportApplications.selectedPolicyVersionId)
        )
        .where(and(...filters))
        .orderBy(desc(caseStudyTasks.id))
        .limit(ESCALATIONS_PAGE_SIZE + 1);
      const page = rows.slice(0, ESCALATIONS_PAGE_SIZE);
      // اسم المصدر من policy_sources للنسخة نفسها: الصفحة تعرض اسم البند لا مفتاحه الداخلي (مفتاح المصدر الداخلي بصيغة W:<سطر>)، والمفتاح للمدقق وحده.
      const versionIds = Array.from(
        new Set(page.map(row => row.policyVersionId).filter((id): id is number => id !== null))
      );
      const sourceRows = versionIds.length
        ? await db
            .select({
              policyVersionId: policySources.policyVersionId,
              sourceKey: policySources.sourceKey,
              title: policySources.title,
            })
            .from(policySources)
            .where(inArray(policySources.policyVersionId, versionIds))
        : [];
      const sourceTitle = (versionId: number | null, key: string | null | undefined) =>
        versionId !== null && key
          ? (sourceRows.find(
              source => source.policyVersionId === versionId && source.sourceKey === key
            )?.title ?? null)
          : null;
      const items = page.map(row => {
        const judgmentKey = escalationJudgmentKey(row.effectKey);
        const target =
          judgmentKey && row.ruleSchema ? judgmentTargetFor(row.ruleSchema, judgmentKey) : null;
        const answered = row.status === "completed";
        return {
          taskId: row.taskId,
          judgmentKey,
          conditionLabel: target?.label ?? row.title,
          sourceKey: target?.sourceKey ?? null,
          guidanceSourceKey: target?.guidanceSourceKey ?? null,
          sourceTitle: sourceTitle(row.policyVersionId, target?.sourceKey),
          guidanceSourceTitle: sourceTitle(row.policyVersionId, target?.guidanceSourceKey),
          questionAr: row.instructions,
          supportTypeName: row.supportTypeName,
          policyVersionId: row.policyVersionId,
          versionNumber: row.versionNumber ?? null,
          createdAt: row.createdAt,
          status: answered ? ("answered" as const) : ("open" as const),
          answerAr: answered ? row.resultNote : null,
          answeredAt: answered ? row.completedAt : null,
        };
      });
      return {
        items,
        nextCursor: rows.length > ESCALATIONS_PAGE_SIZE ? page[page.length - 1].taskId : null,
      };
    }),

  /**
   * جواب مسؤول السياسة عن التصعيد: escalationAnswerError (ليس رافعه وليس طرفًا في الطلب المشتق من المهمة في الخادم). يغلق المهمة
   * (completed، outcome = done، resultNote = الجواب) بتحديث شرطي على status <> 'completed' مرة واحدة، والحدث escalation_answered (ليس من
   * أحداث الدراسة: المجيب لا يصير «دارسًا»)، والإشعار escalation_answered لرافعه. لا bumpDataRevision: الجواب تفسير، والحكم يُسجَّل بعده.
   */
  answerEscalation: permissionProcedure("policy.edit")
    .input(
      z.object({
        taskId: z.number().int().positive(),
        answerAr: z.string().trim().min(20, "اكتب الجواب المعتمد في 20 حرفًا على الأقل.").max(4000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrFail();
      const located = await db
        .select({ applicationId: caseStudyTasks.applicationId })
        .from(caseStudyTasks)
        .where(and(eq(caseStudyTasks.id, input.taskId), eq(caseStudyTasks.taskType, "escalation")))
        .limit(1);
      if (!located[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "تصعيد الحكم غير موجود." });
      // لا حارس الدراسة: الجواب ليس دراسة. فحص escalationAnswerError على المهمة المقفلة داخل الكتابة، بعد منع التكرار.
      return lockedApplicationWrite(
        ctx,
        {
          applicationId: located[0].applicationId,
          permission: "policy.edit",
          action: "answerEscalation",
          input,
          bumpsData: false,
          write: async (tx, locked) => {
            const task = (
              await tx
                .select()
                .from(caseStudyTasks)
                .where(
                  and(
                    eq(caseStudyTasks.id, input.taskId),
                    eq(caseStudyTasks.applicationId, locked.id),
                    eq(caseStudyTasks.taskType, "escalation")
                  )
                )
                .limit(1)
                .for("update")
            )[0];
            if (!task)
              throw new TRPCError({ code: "NOT_FOUND", message: "تصعيد الحكم غير موجود." });
            // escalation_self_answer: الرافع يجيب احتياطًا حين لا يوجد مسؤول سياسة مستقل متاح؛ والطرف صلب.
            const sod = await sodWithFallback(tx, {
              actorUserId: ctx.user.id,
              parties: locked,
              allowed: ["escalation_self_answer"],
              check: (userId, scope) =>
                escalationAnswerError(
                  userId,
                  { escalatedByUserId: task.createdByUserId, parties: locked },
                  scope
                ),
            });
            if (sod.error) throw new TRPCError({ code: "FORBIDDEN", message: sod.error });
            if (task.status === "completed")
              throw new TRPCError({ code: "CONFLICT", message: "أُجيب عن هذا التصعيد من قبل." });
            const now = new Date();
            const updated = await tx
              .update(caseStudyTasks)
              .set({
                status: "completed",
                outcome: "done",
                resultNote: input.answerAr,
                completedByUserId: ctx.user.id,
                completedAt: now,
              })
              .where(and(eq(caseStudyTasks.id, task.id), ne(caseStudyTasks.status, "completed")));
            if ((updated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
              throw new TRPCError({ code: "CONFLICT", message: "أُجيب عن هذا التصعيد من قبل." });
            if (
              task.createdByUserId !== null &&
              staffRecipientAllowed(task.createdByUserId, locked, ctx.user.id)
            ) {
              const rendered = renderNotification("escalation_answered", {
                referenceLabel: locked.referenceCode,
                applicationId: locked.id,
              });
              await insertNotificationIgnore(tx, {
                recipientUserId: task.createdByUserId,
                applicationId: locked.id,
                title: rendered.title,
                body: rendered.body,
                kind: rendered.kind,
                audience: rendered.audience,
                actionPath: rendered.actionPath,
                sentAt: now,
                createdAt: now,
                dedupeKey: dedupeKeys.escalation(task.id, "a", task.createdByUserId),
                deadlineId: null,
              });
            }
            await recordSodExceptions(tx, {
              keys: sod.used,
              actorUserId: ctx.user.id,
              entityType: "case_study_task",
              entityId: task.id,
              applicationId: locked.id,
              referenceCode: locked.referenceCode,
              app: locked,
              now,
            });
            return {
              event: {
                eventType: "escalation_answered" as const,
                message: `أجاب مسؤول السياسة عن تصعيد الحكم «${arabicSafeText(task.title, "حكم بشري")}».`,
                metadata: {
                  taskId: task.id,
                  judgmentKey: escalationJudgmentKey(task.effectKey),
                  ...(sod.used.length ? { sodException: sod.used } : {}),
                },
              },
              result: { ok: true as const },
            };
          },
        },
        async () => undefined
      );
    }),

  /** T12 عبر المنفّذ. القيمة المعادة (state والتقييم والعدّادات) ومعها المحاور بعد الخطوة. */
  applyPolicyFacts: permissionProcedure("casework.recommend")
    .input(
      z.object({
        applicationId,
        note: z.string().trim().min(3).max(2000),
        idempotencyKey: optionalIdempotencyKey,
      })
    )
    .mutation(async ({ ctx, input }) => {
      await dbOrFail();
      const results = await runTransitions(ctx, {
        applicationId: input.applicationId,
        steps: [step("apply_policy", { note: input.note }, applyPolicyHandler)],
        idempotencyKey: input.idempotencyKey,
      });
      const last = results[results.length - 1];
      const result = last.result as ApplyPolicyResult;
      return {
        success: true as const,
        evaluation: result.evaluation,
        state: last.state,
        axes: last.axesAfter,
        replayed: last.replayed,
        blockerCount: result.blockerCount,
        createdEvidence: result.createdEvidence,
        createdTasks: result.createdTasks,
        adoptedTasks: result.adoptedTasks,
        closedTasksKept: result.closedTasksKept,
      };
    }),

  /**
   * T13 عبر المنفّذ (casework.referToCommittee). المعرّف الوحيد في المدخل هو الطلب: المنفّذ يقفله ويجري الصلاحية والقاعدة 1
   * وفحوص الدخول، والمعالج يجمّد الحزمة. المفتاح إلزامي (إجراء جديد)، وتكراره بالمدخل نفسه يعيد الحزمة نفسها بلا كتابة.
   */
  referToCommittee: permissionProcedure("casework.recommend")
    .input(
      z.object({
        applicationId,
        recommendationText: z
          .string()
          .trim()
          .min(20, "اكتب توصية الباحث في 20 حرفًا على الأقل.")
          .max(4000),
        recommendedAmount: z.number().finite().positive().max(9_999_999_999.99).optional(),
        recipientType: z.enum(benefitRecipientTypeValues).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      await dbOrFail();
      const stepInput: ReferToCommitteeInput = {
        recommendationText: input.recommendationText,
        ...(input.recommendedAmount !== undefined
          ? { recommendedAmount: input.recommendedAmount }
          : {}),
        ...(input.recipientType !== undefined ? { recipientType: input.recipientType } : {}),
      };
      const results = await runTransitions(ctx, {
        applicationId: input.applicationId,
        steps: [step("refer_to_committee", stepInput, referToCommitteeHandler)],
        idempotencyKey: input.idempotencyKey,
      });
      const last = results[results.length - 1];
      const result = last.result as ReferToCommitteeResult;
      return {
        success: true as const,
        packageId: result.packageId,
        contentHash: result.contentHash,
        state: last.state,
        axes: last.axesAfter,
        replayed: last.replayed,
      };
    }),
  // ── الأسرة والبنود والمطالبات. القراءة لنطاقي الباحث (casework وall) وحده، والكتابة عبر caseworkWrite ──

  /** الأسرة: بلا nationalIdHash، والصحة لكل فرد للباحث، و«طلب آخر للأسرة نفسها» برقم مرجعه وحده. */
  household: permissionProcedure("application.read.casework", "application.read.all")
    .input(z.object({ applicationId }))
    .query(async ({ ctx, input }) => {
      const { db, application } = await caseworkScopeApplication(ctx, input.applicationId);
      return householdView(db as unknown as Tx, application, new Date());
    }),

  /** ربط الطلب بأسرة (household_linked). يزيد dataRevision حين تتغير أسرة الطلب وحدها. */
  // يقفل الطلب ثم الأسرة فقد يتقاطع مع كاتب أفراد عبر طلب آخر للأسرة نفسها؛ يُعاد مرة واحدة عند الجمود كبقية كتّاب الأسرة.
  linkHousehold: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        householdId: positiveId.optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      let changed = false;
      return retryOnDeadlock(() =>
        caseworkWrite(ctx, {
          applicationId: input.applicationId,
          permission: "casework.verify",
          action: "linkHousehold",
          input,
          bumpsData: () => changed,
          write: async (tx, locked) => {
            changed = false;
            const linked = await linkApplicationHousehold(tx, locked, {
              ...(input.householdId !== undefined ? { householdId: input.householdId } : {}),
              actorUserId: ctx.user.id,
              now: new Date(),
            });
            changed = linked.changed === true;
            const others = linked.otherReferenceCodes.length
              ? ` ${HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR}.`
              : "";
            const message = changed
              ? linked.created
                ? `رُبط الطلب بأسرة جديدة.${others}`
                : `رُبط الطلب بأسرة قائمة.${others}`
              : `الطلب مربوط بهذه الأسرة من قبل.${others}`;
            const result = {
              householdId: linked.householdId,
              created: linked.created,
              matchedBy: linked.matchedBy,
              otherApplications: linked.otherReferenceCodes.map(referenceCode => ({
                referenceCode,
              })),
              dataRevision: locked.dataRevision + (changed ? 1 : 0),
            };
            return {
              event: {
                eventType: "household_linked",
                message,
                metadata: {
                  householdId: linked.householdId,
                  created: linked.created,
                  matchedBy: linked.matchedBy,
                  changed,
                  otherApplicationCount: linked.otherReferenceCodes.length,
                },
              },
              result,
            };
          },
        })
      );
    }),

  /**
   * فرد الأسرة (household_member_upserted). رقم الهوية يُطبَّع ويُبصم ولا يُكتب في الحدث ولا في metadata ولا في بصمة المدخل (منع التكرار
   * يحفظ بصمته المفتاحية بدله)، ولا يُعاد عرضه.
   */
  upsertHouseholdMember: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        memberId: positiveId.optional(),
        relation: z.enum(HOUSEHOLD_RELATIONS),
        isDependent: z.boolean(),
        isChild: z.boolean(),
        birthDate: calendarDateInput.optional(),
        healthCondition: z.enum(HEALTH_CONDITIONS).default("unknown"),
        nationalId: z.string().trim().max(20).optional(),
        effectiveFrom: calendarDateInput,
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { nationalId, ...rest } = input;
      const hasNationalId = Boolean(nationalId);
      if (nationalId && !normalizeNationalId(nationalId))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "رقم الهوية عشرة أرقام تبدأ بالرقم 1 أو 2.",
        });
      const writeInput = {
        ...rest,
        ...(nationalId ? { nationalIdFingerprint: nationalIdFingerprint(nationalId).hash } : {}),
      };
      return retryOnDeadlock(() =>
        caseworkWrite(ctx, {
          applicationId: input.applicationId,
          permission: "casework.verify",
          action: "upsertHouseholdMember",
          input: writeInput,
          bumpsData: true,
          write: async (tx, locked) => {
            const peers = await lockHouseholdPeers(tx, locked, ctx.user.id);
            const saved = await upsertHouseholdMember(tx, locked, {
              ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
              relation: input.relation,
              isDependent: input.isDependent,
              isChild: input.isChild,
              birthDate: input.birthDate ? localCalendarDate(input.birthDate) : null,
              healthCondition: input.healthCondition,
              ...(nationalId ? { nationalId } : {}),
              effectiveFrom: localCalendarDate(input.effectiveFrom),
              actorUserId: ctx.user.id,
              now: new Date(),
            });
            const others = saved.matchedOtherHousehold
              ? ` ${HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR}.`
              : "";
            const message = `${input.memberId !== undefined ? "عُدّل" : "سُجّل"} فرد في الأسرة بصفة «${HOUSEHOLD_RELATION_LABELS_AR[input.relation]}».${others}`;
            const result = {
              memberId: saved.memberId,
              householdId: locked.householdId as number,
              dataRevision: locked.dataRevision + 1,
              matchedOtherHousehold: saved.matchedOtherHousehold,
              otherApplications: saved.otherReferenceCodes.map(referenceCode => ({
                referenceCode,
              })),
            };
            const metadata = {
              memberId: saved.memberId,
              householdId: locked.householdId,
              relation: input.relation,
              created: input.memberId === undefined,
              withIdentity: hasNationalId,
              matchedOtherHousehold: saved.matchedOtherHousehold,
            };
            await propagateHouseholdChange(tx, ctx, peers, locked, {
              eventType: "household_member_upserted",
              message: `${input.memberId !== undefined ? "عُدّل" : "سُجّل"} فرد في أسرة الطلب بصفة «${HOUSEHOLD_RELATION_LABELS_AR[input.relation]}» عبر طلب آخر للأسرة نفسها.`,
              metadata,
            });
            return { event: { eventType: "household_member_upserted", message, metadata }, result };
          },
        })
      );
    }),

  /** إنهاء عضوية فرد (household_member_ended): effectiveTo مرة واحدة ولا يسبق البداية. */
  endHouseholdMember: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        memberId: positiveId,
        effectiveTo: calendarDateInput,
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return retryOnDeadlock(() =>
        caseworkWrite(ctx, {
          applicationId: input.applicationId,
          permission: "casework.verify",
          action: "endHouseholdMember",
          input,
          bumpsData: true,
          write: async (tx, locked) => {
            const peers = await lockHouseholdPeers(tx, locked, ctx.user.id);
            const ended = await endHouseholdMember(tx, locked, {
              memberId: input.memberId,
              effectiveTo: localCalendarDate(input.effectiveTo),
            });
            const metadata = {
              memberId: ended.memberId,
              householdId: locked.householdId,
              effectiveTo: input.effectiveTo,
            };
            await propagateHouseholdChange(tx, ctx, peers, locked, {
              eventType: "household_member_ended",
              message: `أُنهيت عضوية فرد في أسرة الطلب عبر طلب آخر للأسرة نفسها.`,
              metadata,
            });
            return {
              event: {
                eventType: "household_member_ended",
                message: "أُنهيت عضوية فرد في الأسرة.",
                metadata,
              },
              result: { memberId: ended.memberId, dataRevision: locked.dataRevision + 1 },
            };
          },
        })
      );
    }),

  /** بنود الطلب: القائمة والمزالة، بكل أعمدة البند، والقرار ومبلغه للقراءة. */
  items: permissionProcedure("application.read.casework", "application.read.all")
    .input(z.object({ applicationId }))
    .query(async ({ ctx, input }) => {
      const { db, application } = await caseworkScopeApplication(ctx, input.applicationId);
      const rows = await db
        .select()
        .from(applicationItems)
        .where(eq(applicationItems.applicationId, application.id))
        .orderBy(asc(applicationItems.id));
      return {
        items: rows.filter(row => row.removedAt === null).map(itemView),
        removed: rows.filter(row => row.removedAt !== null).map(itemView),
      };
    }),

  /** بند (item_upserted): إدراج أو حفظ كامل لأعمدة المحتوى. itemId من طلب آخر FORBIDDEN، والمزال لا يُعدَّل، والحد MAX_ITEMS_PER_APPLICATION. */
  upsertItem: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        itemId: positiveId.optional(),
        itemType: z.enum(ITEM_TYPES),
        description: z.string().trim().min(3).max(500),
        quantity: z.number().int().min(1).max(1000).optional(),
        estimatedAmount: money.optional(),
        quotedAmount: money.optional(),
        provenAmount: money.optional(),
        counterpartyName: z.string().trim().min(2).max(180).optional(),
        debtOriginalAmount: money.optional(),
        debtBalance: money.optional(),
        debtSettlementAmount: money.optional(),
        debtStartDate: calendarDateInput.optional(),
        debtLastPaymentDate: calendarDateInput.optional(),
        insuranceCompensation: money.optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "upsertItem",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const content = {
            itemType: input.itemType,
            description: input.description,
            quantity: input.quantity ?? null,
            estimatedAmount: moneyText(input.estimatedAmount),
            quotedAmount: moneyText(input.quotedAmount),
            provenAmount: moneyText(input.provenAmount),
            counterpartyName: input.counterpartyName ?? null,
            debtOriginalAmount: moneyText(input.debtOriginalAmount),
            debtBalance: moneyText(input.debtBalance),
            debtSettlementAmount: moneyText(input.debtSettlementAmount),
            debtStartDate: input.debtStartDate ? localCalendarDate(input.debtStartDate) : null,
            debtLastPaymentDate: input.debtLastPaymentDate
              ? localCalendarDate(input.debtLastPaymentDate)
              : null,
            insuranceCompensation: moneyText(input.insuranceCompensation),
          };
          let itemId: number;
          if (input.itemId !== undefined) {
            const [item] = await tx
              .select({
                id: applicationItems.id,
                applicationId: applicationItems.applicationId,
                removedAt: applicationItems.removedAt,
              })
              .from(applicationItems)
              .where(eq(applicationItems.id, input.itemId))
              .limit(1)
              .for("update");
            if (!item || item.applicationId !== locked.id)
              throw new TRPCError({ code: "FORBIDDEN", message: "البند لا يخص هذا الطلب." });
            if (item.removedAt !== null)
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "لا يُعدَّل بند مُزال؛ أضف بندًا جديدًا.",
              });
            await tx
              .update(applicationItems)
              .set({
                itemType: content.itemType,
                description: content.description,
                quantity: content.quantity,
                estimatedAmount: content.estimatedAmount,
                quotedAmount: content.quotedAmount,
                provenAmount: content.provenAmount,
                counterpartyName: content.counterpartyName,
                debtOriginalAmount: content.debtOriginalAmount,
                debtBalance: content.debtBalance,
                debtSettlementAmount: content.debtSettlementAmount,
                debtStartDate: content.debtStartDate,
                debtLastPaymentDate: content.debtLastPaymentDate,
                insuranceCompensation: content.insuranceCompensation,
              })
              .where(and(eq(applicationItems.id, item.id), isNull(applicationItems.removedAt)));
            itemId = item.id;
          } else {
            const active = await tx
              .select({ id: applicationItems.id })
              .from(applicationItems)
              .where(
                and(
                  eq(applicationItems.applicationId, locked.id),
                  isNull(applicationItems.removedAt)
                )
              )
              .for("update");
            if (active.length >= MAX_ITEMS_PER_APPLICATION)
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `لا يتسع الطلب لأكثر من ${MAX_ITEMS_PER_APPLICATION} بندًا قائمًا.`,
              });
            const created = await tx.insert(applicationItems).values({
              applicationId: locked.id,
              itemType: content.itemType,
              description: content.description,
              quantity: content.quantity,
              estimatedAmount: content.estimatedAmount,
              quotedAmount: content.quotedAmount,
              provenAmount: content.provenAmount,
              counterpartyName: content.counterpartyName,
              debtOriginalAmount: content.debtOriginalAmount,
              debtBalance: content.debtBalance,
              debtSettlementAmount: content.debtSettlementAmount,
              debtStartDate: content.debtStartDate,
              debtLastPaymentDate: content.debtLastPaymentDate,
              insuranceCompensation: content.insuranceCompensation,
              createdByUserId: ctx.user.id,
            });
            itemId = Number(created[0].insertId);
          }
          const message = `${input.itemId !== undefined ? "عُدّل" : "أُضيف"} بند من نوع «${ITEM_TYPE_LABELS_AR[input.itemType]}».`;
          return {
            event: {
              eventType: "item_upserted",
              message,
              metadata: { itemId, itemType: input.itemType, created: input.itemId === undefined },
            },
            result: { itemId, dataRevision: locked.dataRevision + 1 },
          };
        },
      });
    }),

  /** إزالة بند بلا محو (item_removed): مرة واحدة بشرط removedAt IS NULL، والمزال خارج الحزمة. */
  removeItem: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        itemId: positiveId,
        reasonAr: z.string().trim().min(5).max(500),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "removeItem",
        input,
        bumpsData: true,
        write: async (tx, locked) => {
          const [item] = await tx
            .select({
              id: applicationItems.id,
              applicationId: applicationItems.applicationId,
              itemType: applicationItems.itemType,
              removedAt: applicationItems.removedAt,
            })
            .from(applicationItems)
            .where(eq(applicationItems.id, input.itemId))
            .limit(1)
            .for("update");
          if (!item || item.applicationId !== locked.id)
            throw new TRPCError({ code: "FORBIDDEN", message: "البند لا يخص هذا الطلب." });
          const removed =
            item.removedAt === null
              ? await tx
                  .update(applicationItems)
                  .set({
                    removedAt: new Date(),
                    removedByUserId: ctx.user.id,
                    removedReason: input.reasonAr,
                  })
                  .where(and(eq(applicationItems.id, item.id), isNull(applicationItems.removedAt)))
              : null;
          if (
            !removed ||
            (removed as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1
          )
            throw new TRPCError({ code: "CONFLICT", message: "أُزيل هذا البند من قبل." });
          return {
            event: {
              eventType: "item_removed",
              message: `أُزيل بند من نوع «${ITEM_TYPE_LABELS_AR[item.itemType]}» من الطلب بسبب مكتوب.`,
              metadata: { itemId: item.id, itemType: item.itemType },
            },
            result: { itemId: item.id, dataRevision: locked.dataRevision + 1 },
          };
        },
      });
    }),

  /** المطالبات: البصمات بلا مورّد ولا رقم، والروابط برقم مرجع الطلب الآخر وحده. */
  claims: permissionProcedure("application.read.casework", "application.read.all")
    .input(z.object({ applicationId }))
    .query(async ({ ctx, input }) => {
      const { db, application } = await caseworkScopeApplication(ctx, input.applicationId);
      return claimsView(db as unknown as Tx, application.id);
    }),

  /**
   * مرجع فاتورة (claim_registered): ربط وتنبيه فقط، بلا خصم ولا حظر ولا أثر على مبلغ، ولا dataRevision. المورّد والرقم لا يُكتبان
   * في الحدث ولا في بصمة المدخل (منع التكرار يحفظ بصمتهما المفتاحية).
   */
  registerClaim: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        itemId: positiveId.optional(),
        kind: z.enum(CLAIM_KINDS),
        supplier: z.string().trim().min(2).max(180),
        invoiceNumber: z.string().trim().min(1).max(64),
        amount: money.positive(),
        invoiceDate: calendarDateInput,
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const reference = {
        supplier: input.supplier,
        invoiceNumber: input.invoiceNumber,
        amount: input.amount,
        invoiceDate: localCalendarDate(input.invoiceDate),
      };
      const writeInput = {
        applicationId: input.applicationId,
        itemId: input.itemId ?? null,
        kind: input.kind,
        claimFingerprint: claimFingerprint(reference).hash,
        idempotencyKey: input.idempotencyKey,
      };
      // registerClaim يقفل البصمة عبر الطلبات، فتسجيلان متزامنان للمرجع نفسه قد ينتهيان بـ deadlock تُعاد خاسرته مرة.
      return retryOnDeadlock(() =>
        caseworkWrite(ctx, {
          applicationId: input.applicationId,
          permission: "casework.verify",
          action: "registerClaim",
          input: writeInput,
          bumpsData: false,
          write: async (tx, locked) => {
            const saved = await registerClaim(tx, locked, {
              ...reference,
              kind: input.kind,
              ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
              actorUserId: ctx.user.id,
              now: new Date(),
            });
            const message = saved.duplicate
              ? `سُجّل مرجع ${CLAIM_KIND_LABELS_AR[input.kind]}. ${CLAIM_DUPLICATE_NOTICE_AR}`
              : `سُجّل مرجع ${CLAIM_KIND_LABELS_AR[input.kind]} بلا تطابق مع طلب آخر.`;
            return {
              event: {
                eventType: "claim_registered",
                message,
                metadata: {
                  fingerprintId: saved.fingerprintId,
                  kind: input.kind,
                  itemId: input.itemId ?? null,
                  duplicate: saved.duplicate,
                  linkIds: saved.links.map(link => link.id),
                },
              },
              result: saved,
            };
          },
        })
      );
    }),

  /** مراجعة رابط مطالبة (claim_reviewed): مرة واحدة من flagged، والفاعل ليس طرفًا في أي من الطلبين، ولا dataRevision ولا أثر مالي. */
  reviewClaim: permissionProcedure("casework.verify")
    .input(
      z.object({
        applicationId,
        claimLinkId: positiveId,
        status: z.enum(CLAIM_REVIEW_OUTCOMES),
        note: z.string().trim().min(10).max(2000),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return caseworkWrite(ctx, {
        applicationId: input.applicationId,
        permission: "casework.verify",
        action: "reviewClaim",
        input,
        bumpsData: false,
        write: async (tx, locked) => {
          const reviewed = await reviewClaimLink(tx, locked, {
            claimLinkId: input.claimLinkId,
            status: input.status,
            note: input.note,
            actorUserId: ctx.user.id,
            now: new Date(),
          });
          return {
            event: {
              eventType: "claim_reviewed",
              message: `رُوجع رابط مطالبة مكررة: ${CLAIM_LINK_STATUS_LABELS_AR[input.status]}. هذا ربط وتنبيه فقط، بلا خصم ولا حظر.`,
              metadata: {
                claimLinkId: reviewed.claimLinkId,
                status: reviewed.status,
                reviewedNow: reviewed.reviewedNow,
              },
            },
            result: { claimLinkId: reviewed.claimLinkId, status: reviewed.status },
          };
        },
      });
    }),
});

// ── عروض الموظف (casework وall) ──

type FactRow = typeof applicationFacts.$inferSelect;
type EvidenceRow = typeof applicationEvidence.$inferSelect;
type TaskRow = typeof caseStudyTasks.$inferSelect;
type DocumentRow = typeof applicationDocuments.$inferSelect;
type AttemptRow = typeof verificationAttempts.$inferSelect;
type ItemRow = typeof applicationItems.$inferSelect;

const factView = (fact: FactRow) => ({
  ...fact,
  fieldLabel: arabicSafeText(fact.fieldLabel, "معلومة دراسة"),
  value: arabicPresentationValue(fact.value),
  policyRationale: fact.policyRationale
    ? authoredText(fact.policyRationale, "سبب اعتماد مسجل")
    : null,
});
/**
 * نمط عرض ما يكتبه الإنسان: ما كتبه إنسان (الباحث أو المتقدم أو مسؤول السياسة: عنوان الدليل ونوعه وملاحظته ومرجعه، وعنوان المهمة وتعليماتها
 * ونتيجتها، واسم المرفق، ومصدر المحاولة وبديلها وملاحظتها، ومبرر الحكم وسبب الاعتماد) يُعاد كما خُزّن ولو بحروف لاتينية («كشف STC Pay»)،
 * وReact يهرّبه، وauthoredText يبدّل الفارغ وحده. وarabicSafeText يبقى لما يكتبه النظام برمز: نوع الدليل النظامي يُترجم
 * (EVIDENCE_SYSTEM_TYPE_LABELS_AR) ومرجعه (مفتاح الأثر) يُخفى، واسم الحقل وقيمه من القاموس.
 */
const isSystemEvidence = (item: Pick<EvidenceRow, "evidenceType">) =>
  Object.prototype.hasOwnProperty.call(EVIDENCE_SYSTEM_TYPE_LABELS_AR, item.evidenceType);
const evidenceView = (item: EvidenceRow) => ({
  ...item,
  evidenceType: isSystemEvidence(item)
    ? EVIDENCE_SYSTEM_TYPE_LABELS_AR[item.evidenceType]
    : authoredText(item.evidenceType, "دليل مسجل"),
  title: authoredText(item.title, "دليل مسجل"),
  externalReference: item.externalReference
    ? isSystemEvidence(item)
      ? arabicSafeText(item.externalReference, "مرجع مسجل")
      : item.externalReference
    : null,
  reviewerNote: item.reviewerNote ? authoredText(item.reviewerNote, "ملاحظة مراجعة مسجلة") : null,
});
const taskView = (task: TaskRow) => ({
  ...task,
  title: authoredText(task.title, "مهمة دراسة"),
  instructions: authoredText(task.instructions, "إجراء دراسة مسجل"),
  resultNote: task.resultNote ? authoredText(task.resultNote, "نتيجة دراسة مسجلة") : null,
});
const documentView = (document: DocumentRow) => ({
  ...document,
  originalFilename: authoredText(document.originalFilename, "اسم مرفق مسجل"),
});
const attemptView = (attempt: AttemptRow) => ({
  ...attempt,
  sourceLabel: authoredText(attempt.sourceLabel, "مصدر تحقق مسجل"),
  sourceKindLabel: ATTEMPT_SOURCE_LABELS[attempt.sourceKind],
  outcomeLabel: ATTEMPT_OUTCOME_LABELS[attempt.outcome],
  alternativeRequested: attempt.alternativeRequested
    ? authoredText(attempt.alternativeRequested, "بديل مطلوب مسجل")
    : null,
  note: attempt.note ? authoredText(attempt.note, "ملاحظة تحقق مسجلة") : null,
});
type JudgmentRow = typeof humanJudgments.$inferSelect;
/**
 * الأحكام للموظف: كل صفوف الطلب (السارية والمنسوخة وأحكام النسخ السابقة) للتدقيق. superseded: نسخه حكم لاحق؛ current: من الأحكام
 * السارية التي يقرؤها المحرك لنسخة الطلب المختارة (currentJudgments).
 */
function judgmentViews(rows: readonly JudgmentRow[], selectedVersionId: number | null) {
  const superseded = new Set(
    rows.map(row => row.supersedesJudgmentId).filter((id): id is number => typeof id === "number")
  );
  const current = new Set(
    currentJudgments(rows.filter(row => row.policyVersionId === selectedVersionId)).map(
      item => item.id
    )
  );
  return rows.map(row => ({
    id: row.id,
    policyVersionId: row.policyVersionId,
    judgmentKey: row.judgmentKey,
    scope: row.scope,
    result: row.result,
    rationale: authoredText(row.rationale, "مبرر حكم مسجل"),
    evidenceIds: Array.isArray(row.evidenceIds) ? (row.evidenceIds as number[]) : [],
    recordedByUserId: row.recordedByUserId,
    recordedAt: row.recordedAt,
    supersedesJudgmentId: row.supersedesJudgmentId,
    escalationTaskId: row.escalationTaskId,
    superseded: superseded.has(row.id),
    current: current.has(row.id),
  }));
}
/** نواتج الشروط لآخر تقييم ملتزم (outputs.conditions وconditionsSummary)، أو فارغة لتقييم v1 أو بلا تقييم. */
function conditionsView(
  row: { id: number; outputs: unknown } | undefined,
  ruleSchema?: unknown
): {
  evaluationId: number | null;
  outcomes: ConditionOutcomeV2[];
  summary: ConditionsSummaryV2 | null;
} {
  const outputs = (row?.outputs ?? null) as {
    conditions?: ConditionOutcomeV2[];
    conditionsSummary?: ConditionsSummaryV2 | null;
  } | null;
  const summary = outputs?.conditionsSummary ?? null;
  // اسم مجموعة البدائل من إصدار السياسة المختار (قراءة فقط، بلا تغيير في ناتج التقييم المحفوظ) ليراه الباحث بدل نص عام.
  const groupDefs = (ruleSchema as { groups?: unknown } | null | undefined)?.groups;
  const labels = new Map(
    Array.isArray(groupDefs)
      ? groupDefs.flatMap(group =>
          group &&
          typeof group.id === "string" &&
          typeof group.label === "string" &&
          group.label.trim()
            ? [[group.id, group.label.trim()] as const]
            : []
        )
      : []
  );
  const withLabels =
    summary && Array.isArray(summary.groups)
      ? {
          ...summary,
          groups: summary.groups.map(group =>
            labels.has(group.id) ? { ...group, label: labels.get(group.id) } : group
          ),
        }
      : summary;
  return {
    evaluationId: row?.id ?? null,
    outcomes: Array.isArray(outputs?.conditions) ? outputs.conditions : [],
    summary: withLabels,
  };
}
/** تصعيدات الطلب للباحث: السؤال والجواب وحالته (completed = أُجيب). */
const escalationView = (task: TaskRow) => ({
  taskId: task.id,
  judgmentKey: escalationJudgmentKey(task.effectKey),
  questionAr: task.instructions,
  status: task.status === "completed" ? ("answered" as const) : ("open" as const),
  answerAr: task.status === "completed" ? task.resultNote : null,
  answeredAt: task.status === "completed" ? task.completedAt : null,
  createdAt: task.createdAt,
  createdByUserId: task.createdByUserId,
});

type FactView = ReturnType<typeof factView>;
type EvidenceView = ReturnType<typeof evidenceView>;
type TaskView = ReturnType<typeof taskView>;
type DocumentView = ReturnType<typeof documentView>;
type AttemptView = ReturnType<typeof attemptView>;
/** البند للباحث: كل الأعمدة، والتواريخ التقويمية بصيغة سنة-شهر-يوم. */
const itemView = (item: ItemRow) => ({
  ...item,
  debtStartDate: item.debtStartDate ? calendarKey(item.debtStartDate) : null,
  debtLastPaymentDate: item.debtLastPaymentDate ? calendarKey(item.debtLastPaymentDate) : null,
});
