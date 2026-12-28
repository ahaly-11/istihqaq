/**
 * القرار (T20 وT20b وT21 وT22، والقواعد 2 و3 و12 و13).
 * - القرار لا يُسجَّل إلا من نتيجة جولة مغلقة محتسبة (decisionRoundOf)، ولا voteSnapshot حرًا: تُشتق لقطته من الجولة للعرض الداخلي.
 * - اتجاه القرار يتبع فئة الجولة (القاعدة 13، decisionVoteConsistency)، وتقييم اللجنة يُحقن فيه صوت الجولة لا رقم يكتبه الرئيس.
 * - طلب المعلومات على التعادل: تعريف واحد في server/domain/deliberation/votePolicy.ts (moreInformationRuleCheck وloadMoreInformationRuleCheck)، بالتصرف الآمن block افتراضيًا.
 * - إعادة الفتح (T22) تبطل الاقتراحات النشطة (invalidateActiveProposals) فتُقبل بعدها سلسلة منفعة جديدة.
 * فحوص الدخول التي تقرأ هذه الدوال في server/workflow/entryChecks.ts، والمعالجات هنا يشغلها المنفّذ داخل معاملته.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  applicationAppeals,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationEvidence,
  caseStudyTasks,
  committeeMemberships,
  committees,
  committeeVotes,
  completionRequests,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
} from "../../drizzle/schema";
import type { AxisPatch, Axes } from "@shared/workflow/axes";
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import {
  LEGACY_COMPLETION_REQUEST,
  isFinalDecisionResult as isFinalResult,
  type DecisionResult as SharedDecisionResult,
} from "@shared/workflow/legacyState";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  TRANSITIONS,
  isWorkflowPhaseActive,
  type DeadlineEffect,
} from "@shared/workflow/transitions";
import type { NotificationKind } from "@shared/workflow/notificationTemplates";
import {
  DEFAULT_VOTE_POLICY,
  isScoreMappedPolicy,
  roundOutcomeFor,
  type VotePolicy,
} from "@shared/workflow/votePolicy";
import type { AssessmentPattern } from "@shared/workflow/versioning";
import {
  evaluateEligibility,
  type EligibilityEvaluation,
  type EligibilityRuleSchema,
  type EvaluationOutputs,
  type RuleSchemaV2,
} from "../rulesEngine";
import { insertEvaluation } from "../workflow/insertEvaluation";
import { loadConditionContext } from "../workflow/conditionContext";
import { loadHouseholdContext, withHouseholdData } from "../workflow/householdContext";
import { fileDocumentsWhere } from "../workflow/fileDocuments";
import {
  isSystemContext,
  WorkflowStopError,
  type ActorContext,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import {
  completionItemsAr,
  normalizeCompletionItems,
  type CompletionItemInput,
  type CompletionItemRecord,
  type PolicyFieldSchema,
} from "./applicationValidation";
import { packageEvaluationInput, packageEvaluationSource } from "./deliberation/packageContent";
import { loadMoreInformationRuleCheck } from "./deliberation/votePolicy";
import {
  applicationPartyConflictError,
  type CommitteeMembershipRecord,
} from "./separationOfDuties";
import { REOPEN_INVALIDATION_REASON, invalidateActiveProposals } from "./benefitApproval";
import { caseworkBlockers } from "./caseworkWorkflow";
import { currentVersionEvidence } from "./versionSelection";
import { entitlementPeriodFor, liftSuspensionsOnDecision } from "./periodic";

export type DecisionResult =
  "approved" | "rejected" | "ineligible" | "exception_approved" | "more_information";
export type VoteValue = "unanimous" | "majority" | "minority";

// ---------------------------------------------------------------------------------------------
// دوال نقية
// ---------------------------------------------------------------------------------------------

export type DecisionCardKey =
  "record_decision" | "record_more_information" | "record_non_presentation";

/** مداولات T21 كما في بطاقتها (from.deliberation)، فلا تفترق خريطة decide عن البطاقة. */
const NON_PRESENTATION_DELIBERATIONS: readonly string[] =
  TRANSITIONS.record_non_presentation.from.deliberation ?? [];

/**
 * بطاقة decide بحسب النتيجة والمحاور: طلب المعلومات T20b، وعدم الأهلية قبل العرض T21 بشرط البوابة في كل مداولة تقبلها بطاقته
 * (not_required وin_preparation، وneeds_represent حين يكون سببها إعادة فتح ثم تقييم تحت حد العرض)، وكل قرار نهائي غيره T20
 * على جولة مغلقة بنتيجة. فلا طريق لقرار نهائي بلا جولة إلا قرار عدم العرض.
 */
export function decisionCardFor(
  result: DecisionResult,
  axes: Pick<Axes, "deliberation">
): DecisionCardKey {
  if (result === "more_information") return "record_more_information";
  if (result === "ineligible" && NON_PRESENTATION_DELIBERATIONS.includes(axes.deliberation))
    return "record_non_presentation";
  return "record_decision";
}

export const NO_CLOSED_ROUND_MESSAGE =
  "لا يُسجَّل قرار نهائي إلا على نتيجة جولة تصويت مغلقة محتسبة. أحِل الطلب إلى اللجنة وافتح جولة ثم أغلقها أولًا.";

/** نمط التقييم: v2 تعلنه، وv1 كلها نمط نقاط بحد (score_threshold). */
export function assessmentPatternOf(ruleSchema: unknown): AssessmentPattern {
  const schema = (ruleSchema ?? {}) as { schemaVersion?: unknown; assessmentPattern?: unknown };
  return schema.schemaVersion === 2 && typeof schema.assessmentPattern === "string"
    ? (schema.assessmentPattern as AssessmentPattern)
    : "score_threshold";
}

/** سياسة التصويت المجمّدة في الجولة (votePolicySnapshot)، فوق الافتراضي للحقول الغائبة. */
export const roundVotePolicy = (round: { votePolicySnapshot: unknown }): VotePolicy => ({
  ...DEFAULT_VOTE_POLICY,
  ...((round.votePolicySnapshot ?? {}) as Partial<VotePolicy>),
});

/**
 * قيمة عامل التصويت المحقونة في تقييم اللجنة (v1: committeeVote): الإجماع والأغلبية والأقلية كما هي. unanimity_undetermined في نمط
 * بلا نقاط تُعامل أغلبية، وفي نمط النقاط لا قيمة لها حتى يُحسم. وبقية الفئات لا يُبنى عليها قرار.
 */
export function committeeVoteValue(
  category: RoundResultCategory | null | undefined,
  scoreMapped: boolean
): VoteValue | null {
  if (category === "unanimous" || category === "majority" || category === "minority")
    return category;
  if (category === "unanimity_undetermined" && !scoreMapped) return "majority";
  return null;
}

/**
 * decisionEligibilityError المشدد: لا قرار على تقييم لجنة ناقص، ولا اعتماد عادي لتقييم «غير مؤهل» أو انطبق عليه استثناء، وفي
 * نمط النقاط لا اعتماد عادي إلا بتقييم لجنة نتيجته «مؤهل» (مع القاعدة 13 معًا). واعتماد الاستثناء يشترط سببه الموثق.
 */
export function committeeDecisionEligibilityError(
  evaluation: Pick<EligibilityEvaluation, "outcome" | "exceptions">,
  result: DecisionResult,
  options: { pattern: AssessmentPattern; exceptionReason: string | null | undefined }
): string | null {
  if (result === "more_information") return null;
  if (evaluation.outcome === "incomplete")
    return "لا يُسجَّل القرار قبل اكتمال عوامل التقييم بمرحلة اللجنة.";
  if (result === "exception_approved")
    return options.exceptionReason?.trim()
      ? null
      : "يجب توثيق سبب الاستثناء عند اعتماد حالة استثنائية.";
  if (result !== "approved") return null;
  if (evaluation.outcome === "ineligible")
    return "لا يمكن اعتماد حالة غير مؤهلة حسابيًا دون اختيار اعتماد استثناء وتوثيق سببه.";
  if (evaluation.exceptions.length > 0)
    return "انطبق على الحالة استثناء في قراءة اللجنة، فلا تعتمد اعتمادًا عاديًا. اختر «اعتماد استثناء» ووثق سبب الاستثناء.";
  if (options.pattern === "score_threshold" && evaluation.outcome !== "eligible")
    return "في نمط النقاط لا اعتماد عادي إلا بتقييم لجنة نتيجته «مؤهل» بعد احتساب صوت الجولة.";
  return null;
}

export type RoundRow = typeof deliberationRounds.$inferSelect;
export type PackageRow = typeof deliberationPackages.$inferSelect;

/** لقطة التصويت المشتقة من الجولة للعرض الداخلي (application_decisions.voteSnapshot): أعداد بلا هوية المصوتين ولا قيم أصواتهم. */
export function roundVoteSnapshot(round: RoundRow) {
  const category = round.resultCategory;
  return {
    source: "deliberation_round",
    roundId: round.id,
    roundNumber: round.roundNumber,
    packageId: round.packageId,
    resultCategory: category,
    councilSize: round.councilSize,
    presentCount: round.presentCount,
    recusedCount: round.recusedCount,
    eligibleVoterCount: round.eligibleVoterCount,
    approveCount: round.approveCount,
    rejectCount: round.rejectCount,
    abstainCount: round.abstainCount,
    castingVoteUsed: round.castingVoteUsed === 1,
    decisionCode: category ? (roundOutcomeFor(category).decisionRequired ?? null) : null,
  };
}

/** محاور T22: إعادة دراسة، والمنحة ملغاة بإجراء إن كانت قد تحددت. */
export function reopenPatchFor(axes: Pick<Axes, "grant">): AxisPatch {
  return {
    request: "submitted",
    verification: "in_progress",
    deliberation: "needs_represent",
    eligibility: "needs_study",
    ...(axes.grant !== "undetermined" ? { grant: "cancelled" as const } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// قراءات داخل القفل (يستوردها entryChecks.ts والمعالجات وapplications.decisionContext)
// ---------------------------------------------------------------------------------------------

const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
const positiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

/** أحدث جولة للطلب برقمها (مفتوحة أو مغلقة أو ملغاة). */
export async function latestRoundOf(tx: Tx, applicationId: number): Promise<RoundRow | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.applicationId, applicationId))
    .orderBy(desc(deliberationRounds.roundNumber))
    .limit(1);
  return rows[0] ?? null;
}

/** أحدث جولة مغلقة للطلب برقمها. */
export async function latestClosedRoundOf(tx: Tx, applicationId: number): Promise<RoundRow | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(
      and(
        eq(deliberationRounds.applicationId, applicationId),
        eq(deliberationRounds.status, "closed")
      )
    )
    .orderBy(desc(deliberationRounds.roundNumber))
    .limit(1);
  return rows[0] ?? null;
}

/** IDOR: الجولة من المدخل تُحمَّل في الخادم ويجب أن تخص الطلب المقفل. null إن لم توجد. */
export async function roundForApplication(
  tx: Tx,
  roundId: unknown,
  applicationId: number
): Promise<RoundRow | null> {
  const id = positiveInt(roundId);
  if (!id) return null;
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.id, id))
    .limit(1);
  const round = rows[0] ?? null;
  if (round && round.applicationId !== applicationId)
    throw forbidden("الجولة المطلوبة لا تخص هذا الطلب.");
  return round;
}

export async function packageById(tx: Tx, packageId: number): Promise<PackageRow | null> {
  const rows = await tx
    .select()
    .from(deliberationPackages)
    .where(eq(deliberationPackages.id, packageId))
    .limit(1);
  return rows[0] ?? null;
}

/** أحدث حزمة غير منسوخة للطلب. */
export async function latestActivePackageOf(
  tx: Tx,
  applicationId: number
): Promise<PackageRow | null> {
  const rows = await tx
    .select()
    .from(deliberationPackages)
    .where(
      and(
        eq(deliberationPackages.applicationId, applicationId),
        isNull(deliberationPackages.supersededAt)
      )
    )
    .orderBy(desc(deliberationPackages.id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * جولة القرار (T20 round_closed_with_result): أحدث جولة للطلب، مغلقة بنتيجة decision_ready وفئة محتسبة، ومعها حزمتها. وإن جاء roundId في
 * المدخل فيجب أن يكون هذه الجولة نفسها (جولة أقدم أو ملغاة لا يُقرر عليها). null = لا جولة يُبنى عليها قرار (package_stale).
 */
export async function decisionRoundOf(
  tx: Tx,
  app: Pick<LockedApplication, "id">,
  roundId?: unknown
): Promise<{ round: RoundRow; pkg: PackageRow } | null> {
  const latest = await latestRoundOf(tx, app.id);
  if (roundId !== undefined && roundId !== null) {
    const requested = await roundForApplication(tx, roundId, app.id);
    if (!requested || !latest || requested.id !== latest.id) return null;
  }
  if (
    !latest ||
    latest.status !== "closed" ||
    latest.outcome !== "decision_ready" ||
    !latest.resultCategory
  )
    return null;
  const pkg = await packageById(tx, latest.packageId);
  return pkg ? { round: latest, pkg } : null;
}

/** معرّف اللجنة برمزها (سياسة التصويت committeeCode، والافتراضي main). */
export async function committeeIdByCode(tx: Tx, code: string): Promise<number | null> {
  const rows = await tx
    .select({ id: committees.id })
    .from(committees)
    .where(eq(committees.code, code))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** عضويات اللجنة (السارية والمنتهية؛ chairMembershipError وsessionManagerError يفحصان السريان بتاريخ الفعل). */
export async function committeeMembershipRecords(
  tx: Tx,
  committeeId: number
): Promise<CommitteeMembershipRecord[]> {
  return tx
    .select({
      committeeId: committeeMemberships.committeeId,
      userId: committeeMemberships.userId,
      memberRole: committeeMemberships.memberRole,
      effectiveFrom: committeeMemberships.effectiveFrom,
      effectiveTo: committeeMemberships.effectiveTo,
    })
    .from(committeeMemberships)
    .where(eq(committeeMemberships.committeeId, committeeId));
}

/** لجنة الإجراء: لجنة أحدث جولة للطلب إن وُجدت، وإلا لجنة سياسة التصويت. */
export async function committeeForApplication(
  tx: Tx,
  applicationId: number,
  policy: Pick<VotePolicy, "committeeCode">
): Promise<number | null> {
  const round = await latestRoundOf(tx, applicationId);
  return round?.committeeId ?? committeeIdByCode(tx, policy.committeeCode || "main");
}

/** كل من صوّت في الجولات (ولو أُبطل صوته): الشق الثاني من القاعدة 3 الموسعة بالافتراض الأشد. */
export async function roundVoterIdsOf(tx: Tx, roundId: number): Promise<number[]> {
  const rows = await tx
    .select({ voterUserId: committeeVotes.voterUserId })
    .from(committeeVotes)
    .where(eq(committeeVotes.roundId, roundId));
  return Array.from(new Set(rows.map(row => row.voterUserId)));
}

/** آخر تقييم غير مبدئي للطلب (للبوابة وحداثة التقييم). */
export async function latestCommittedEvaluationOf(tx: Tx, applicationId: number) {
  const rows = await tx
    .select()
    .from(applicationEvaluations)
    .where(
      and(
        eq(applicationEvaluations.applicationId, applicationId),
        eq(applicationEvaluations.isPreliminary, 0)
      )
    )
    .orderBy(desc(applicationEvaluations.id))
    .limit(1);
  return rows[0] ?? null;
}

export type CommitteeEvaluation = {
  version: typeof criteriaPolicyVersions.$inferSelect;
  data: Record<string, unknown>;
  evaluation: EligibilityEvaluation & { outputs?: EvaluationOutputs };
  pattern: AssessmentPattern;
  scoreMapped: boolean;
};

/**
 * تقييم اللجنة (T20): تقييم بمرحلة committee تُحقن فيه فئة التصويت، على نسخة الحزمة، ومن مصدر بيانات تقييمها نفسه
 * (packageEvaluationSource)، وفئة الجولة في committeeVote (v1) وفي ctx.voteCategory (v2). لا يقرؤه الرئيس من مدخل.
 */
export async function committeeEvaluationFor(
  tx: Tx,
  app: LockedApplication,
  round: RoundRow,
  pkg: PackageRow,
  now: Date
): Promise<CommitteeEvaluation | null> {
  const versions = await tx
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, pkg.policyVersionId))
    .limit(1);
  const version = versions[0];
  if (!version) return null;
  const scoreMapped = isScoreMappedPolicy(roundVotePolicy(round));
  const vote = committeeVoteValue(round.resultCategory, scoreMapped);
  // سياق الأسرة بلحظة القرار، والصحة المدموجة في البيانات. بلا أسرة: كما قبل تمامًا.
  const household = await loadHouseholdContext(tx, app, { evaluationDate: now });
  const base = withHouseholdData(
    await packageEvaluationInput(tx, app, await packageEvaluationSource(tx, pkg.evaluationId)),
    household
  );
  const data = vote ? { ...base, committeeVote: vote } : { ...base };
  const evaluation = evaluateEligibility(
    version.ruleSchema as EligibilityRuleSchema | RuleSchemaV2,
    data,
    "committee",
    {
      ...(await loadConditionContext(tx, app, {
        policyVersionId: version.id,
        evaluationDate: now,
      })),
      voteCategory: round.resultCategory,
      household: household?.engine ?? null,
    }
  );
  return {
    version,
    data,
    evaluation,
    pattern: assessmentPatternOf(version.ruleSchema),
    scoreMapped,
  };
}

/** إعادة الفتح المفتوحة للطلب (القرار البديل يغلقها ويرتبط بالأصل). */
async function openReopeningOf(tx: Tx, applicationId: number) {
  const rows = await tx
    .select()
    .from(applicationDecisionReopenings)
    .where(
      and(
        eq(applicationDecisionReopenings.applicationId, applicationId),
        eq(applicationDecisionReopenings.status, "open")
      )
    )
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// البطاقات T20 وT20b وT21 وT22
// ---------------------------------------------------------------------------------------------

export type FinalCommitteeResult = Exclude<DecisionResult, "more_information">;
/** T20: لا voteSnapshot حر؛ roundId اختياري للتحقق أن الرئيس يقرر على الجولة التي يراها. */
export type RecordDecisionInput = {
  roundId: number | null;
  result: FinalCommitteeResult;
  decisionReason: string;
  applicantReasonAr: string;
  exceptionReason: string | null;
  delegationId: number | null;
};
export type RecordMoreInformationInput = {
  roundId: number | null;
  result: "more_information";
  decisionReason: string;
  items: CompletionItemInput[] | null;
};
export type RecordNonPresentationInput = {
  result: "ineligible";
  decisionReason: string;
  applicantReasonAr: string;
};
export type DecisionStepOutput = {
  decisionId: number;
  result: DecisionResult;
  reopeningClosedId: number | null;
  completionRequestId: number | null;
};

declare module "../workflow/contract" {
  interface TransitionInputMap {
    record_decision: RecordDecisionInput;
    record_more_information: RecordMoreInformationInput;
    record_non_presentation: RecordNonPresentationInput;
  }
  interface TransitionOutputMap {
    record_decision: DecisionStepOutput;
    record_more_information: DecisionStepOutput;
    record_non_presentation: DecisionStepOutput;
  }
}

const stop = (stops: StopReasonCode[], message?: string, decisionCode?: string): never => {
  throw new WorkflowStopError(stops, { message, decisionCode });
};
const requireApp = (app: LockedApplication | null): LockedApplication => {
  if (!app)
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "خطوة القرار تحتاج صفًا مقفلًا." });
  return app;
};
function humanActorId(actor: ActorContext): number {
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  return actor.user.id;
}
function assertNotParty(actorUserId: number, app: LockedApplication) {
  const conflict = applicationPartyConflictError(actorUserId, app);
  if (conflict) stop(["party_conflict"], conflict);
}

/** رسالة المرفق غير الموثق كما في حارس T20i، فلا تتغير رسالة المستعمل. */
export const UNVERIFIED_DOCUMENT_DECISION_MESSAGE =
  "لا يمكن تثبيت قرار نهائي بينما يوجد مرفق بانتظار التحقق أو مرفوض. وثق حالته أولًا.";
export const REPLACEMENT_WITHOUT_REOPENING_MESSAGE =
  "لا يمكن تسجيل قرار بديل إلا بعد إعادة فتح موثقة للقرار النهائي الأحدث.";

/**
 * حراس القرار النهائي الباقية من T20i تحت القفل، لـ T20 وT21: لا قرار نهائي مع مرفق في الملف غير موثق أو مرفوض، ولا مع عنصر
 * دراسة ملزم مفتوح (مهمة أو دليل) نشأ بعد الإحالة، ولا قرار بديل إلا وإعادة فتح مفتوحة تشير إلى القرار النهائي الأحدث. بطاقتا مرحلة اللجنة
 * بلا legacy_decision_guards، فتبقى هذه الضمانات هنا لا في البطاقة.
 */
export async function finalDecisionGuardError(
  tx: Tx,
  app: Pick<LockedApplication, "id"> & Partial<Pick<LockedApplication, "selectedPolicyVersionId">>
): Promise<{ stops: StopReasonCode[]; message: string } | null> {
  const [documents, tasks, evidence, finals, reopenings] = await Promise.all([
    tx
      .select({
        verificationState: applicationDocuments.verificationState,
        uploadState: applicationDocuments.uploadState,
      })
      .from(applicationDocuments)
      .where(fileDocumentsWhere(app.id)),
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
      .select({ id: applicationDecisions.id, result: applicationDecisions.result })
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, app.id))
      .orderBy(desc(applicationDecisions.id)),
    tx
      .select({ originalDecisionId: applicationDecisionReopenings.originalDecisionId })
      .from(applicationDecisionReopenings)
      .where(
        and(
          eq(applicationDecisionReopenings.applicationId, app.id),
          eq(applicationDecisionReopenings.status, "open")
        )
      )
      .limit(1),
  ]);
  const binding = tasks.filter(task => task.blocksDecision !== 0);
  // دليل طلبته شروط نسخة سابقة ولم يصل لا يحجب بعد نقل الطلب إلى النسخة التالية (currentVersionEvidence).
  const blockers = caseworkBlockers(
    binding,
    currentVersionEvidence(evidence, app.selectedPolicyVersionId)
  );
  if (blockers.length)
    return {
      stops: [
        binding.some(task => task.status === "open" || task.status === "in_progress")
          ? "open_mandatory_task"
          : "evidence_pending",
      ],
      message: `لا يمكن تثبيت القرار قبل إغلاق عناصر دراسة الحالة: ${blockers[0]}`,
    };
  if (
    documents.some(
      document => document.uploadState !== "staged" && document.verificationState !== "verified"
    )
  )
    return { stops: ["evidence_pending"], message: UNVERIFIED_DOCUMENT_DECISION_MESSAGE };
  const latestFinal = finals.find(decision =>
    isFinalResult(decision.result as SharedDecisionResult)
  );
  if (latestFinal && reopenings[0]?.originalDecisionId !== latestFinal.id)
    return { stops: ["reopening_required"], message: REPLACEMENT_WITHOUT_REOPENING_MESSAGE };
  return null;
}

async function assertFinalDecisionGuards(tx: Tx, app: LockedApplication) {
  const error = await finalDecisionGuardError(tx, app);
  if (error) stop(error.stops, error.message);
}

/** القرار البديل يغلق إعادة الفتح المفتوحة ويرتبط بالقرار الأصل (supersedesDecisionId، لا محو). */
async function closeReopeningWith(
  tx: Tx,
  reopening: Awaited<ReturnType<typeof openReopeningOf>>,
  decisionId: number,
  now: Date
): Promise<number | null> {
  if (!reopening) return null;
  await tx
    .update(applicationDecisionReopenings)
    .set({ status: "closed", closedAt: now, replacementDecisionId: decisionId })
    .where(
      and(
        eq(applicationDecisionReopenings.id, reopening.id),
        eq(applicationDecisionReopenings.status, "open")
      )
    );
  // قرار بديل مرتبط بالأصل: إعادة فتح بقبول اعتراض تربط الاعتراض بالقرار البديل مرة واحدة.
  const appealId = await appealOfReopening(tx, reopening);
  if (appealId !== null)
    await tx
      .update(applicationAppeals)
      .set({ replacementDecisionId: decisionId })
      .where(
        and(eq(applicationAppeals.id, appealId), isNull(applicationAppeals.replacementDecisionId))
      );
  return reopening.id;
}

/** الاعتراض الذي أنتج إعادة الفتح (source = appeal، وapplication_appeals.reopeningId)، أو null لإعادة فتح بإجراء موظف. */
async function appealOfReopening(
  tx: Tx,
  reopening: Awaited<ReturnType<typeof openReopeningOf>>
): Promise<number | null> {
  if (!reopening || reopening.source !== "appeal") return null;
  const rows = await tx
    .select({ id: applicationAppeals.id })
    .from(applicationAppeals)
    .where(
      and(
        eq(applicationAppeals.applicationId, reopening.applicationId),
        eq(applicationAppeals.reopeningId, reopening.id)
      )
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * مخرجات القرار النهائي (T20 وT21): متى كانت ميزة الاعتراضات مفعّلة (isWorkflowPhaseActive("appeals")) يسمّي المعالج القالب
 * decision_recorded_appealable (السبب ومهلة الاعتراض) وأثر فتح appeal_window، فتبدأ المهلة من إرسال إشعار القرار
 * ويملأ المنفّذ appealDueAtAr منها. وإلا يبقى الاختيار الافتراضي للبطاقة (decision_recorded وإلغاء مهلة الاستكمال).
 */
export const APPEALABLE_DECISION_NOTIFY: readonly NotificationKind[] = [
  "decision_recorded_appealable",
];
export const APPEALABLE_DECISION_DEADLINES: readonly DeadlineEffect[] = [
  { op: "cancel_open", kinds: ["completion"] },
  { op: "open", kind: "appeal_window" },
];
function appealableDecisionOutputs(now: Date): {
  notify?: readonly NotificationKind[];
  deadlines?: readonly DeadlineEffect[];
  deadline?: { startsAt: Date; basisNotificationKind: string };
} {
  if (!isWorkflowPhaseActive("appeals")) return {};
  return {
    notify: APPEALABLE_DECISION_NOTIFY,
    deadlines: APPEALABLE_DECISION_DEADLINES,
    deadline: { startsAt: now, basisNotificationKind: "decision_recorded_appealable" },
  };
}

/**
 * T20 record_decision: قرار نهائي على جولة مغلقة بنتيجة. فحوص الدخول (entryChecks.ts) سبقته تحت القفل نفسه: الجولة والحزمة غير المنسوخة
 * ومطابقة dataRevision والقاعدة 13 والتحقق المكتمل وأهلية تقييم اللجنة والتفويض للاستثناء. المعالج يحفظ تقييم اللجنة ويكتب القرار
 * بـ basis = committee_vote ومعه evaluationId وroundId وpackageId، ويغلق إعادة الفتح المفتوحة. المهل والإشعار من البطاقة.
 */
export const recordDecisionHandler: TransitionHandler<"record_decision"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  config,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  if (!isFinalResult(input.result as SharedDecisionResult))
    return stop(["invalid_from_state"], "هذه الخطوة للقرار النهائي وحده.");
  const plan = await decisionRoundOf(tx, app, input.roundId);
  if (!plan) return stop(["package_stale"], NO_CLOSED_ROUND_MESSAGE);
  await assertFinalDecisionGuards(tx, app);
  const committee = await committeeEvaluationFor(tx, app, plan.round, plan.pkg, now);
  if (!committee)
    return stop(
      ["decision_required"],
      "نسخة السياسة التي بُني عليها ملف العرض غير متاحة لتقييم اللجنة."
    );
  const evaluation = await insertEvaluation(tx, {
    applicationId: app.id,
    policyVersionId: committee.version.id,
    ruleSchema: committee.version.ruleSchema,
    evaluation: committee.evaluation,
    dataSnapshot: committee.data,
    isPreliminary: false,
    calculatedByUserId: actorUserId,
    dataRevision: app.dataRevision,
    evaluatedAt: now,
    changeKind: "changed_fact",
    outputs: committee.evaluation.outputs ?? null,
  });
  const reopening = await openReopeningOf(tx, app.id);
  const voteSnapshot = roundVoteSnapshot(plan.round);
  // مدة الاستحقاق (entitlement.months) للاعتماد وحده، وربط القرار البديل بالاعتراض الذي أعاد فتحه.
  const entitlement = isWorkflowPhaseActive("appeals")
    ? entitlementPeriodFor(config, now, input.result)
    : null;
  const appealId = await appealOfReopening(tx, reopening);
  const created = await tx.insert(applicationDecisions).values({
    applicationId: app.id,
    policyVersionId: committee.version.id,
    result: input.result,
    decisionReason: input.decisionReason,
    exceptionReason: input.exceptionReason,
    voteSnapshot,
    decidedByUserId: actorUserId,
    decidedAt: now,
    evaluationId: evaluation.id,
    roundId: plan.round.id,
    packageId: plan.pkg.id,
    basis: "committee_vote",
    supersedesDecisionId: reopening?.originalDecisionId ?? null,
    ...(entitlement ?? {}),
    appealId,
  });
  const decisionId = Number(created[0].insertId);
  const reopeningClosedId = await closeReopeningWith(tx, reopening, decisionId, now);
  // القرار البديل بعد إعادة التحقق يرفع علامة الإيقاف السارية (periodic.ts).
  await liftSuspensionsOnDecision(tx, app.id, decisionId, now, actorUserId);
  return {
    applicationColumns: {
      currentDecisionId: decisionId,
      stopReasonCode: null,
      ...(!app.completedAt ? { completedAt: now } : {}),
    },
    notificationValues: { applicantReasonAr: input.applicantReasonAr },
    event: {
      message: input.decisionReason,
      metadata: {
        decisionId,
        result: input.result,
        basis: "committee_vote",
        roundId: plan.round.id,
        packageId: plan.pkg.id,
        vote: voteSnapshot,
        finalScore: committee.evaluation.totalScore,
        finalOutcome: committee.evaluation.outcome,
        applicantReasonAr: input.applicantReasonAr,
        delegationId: input.delegationId,
        reopeningId: reopening?.id ?? null,
        supersedesDecisionId: reopening?.originalDecisionId ?? null,
        appealId,
        entitlementEnd: entitlement?.entitlementEnd ?? null,
      },
      evaluationId: evaluation.id,
      policyVersionId: committee.version.id,
    },
    ...appealableDecisionOutputs(now),
    result: { decisionId, result: input.result, reopeningClosedId, completionRequestId: null },
  };
};

/**
 * T20b record_more_information: قرار more_information (ليس نهائيًا) بـ basis = committee_vote على جولة مغلقة بنتيجة، وإلا procedural
 * حين تجيزه. يفتح طلب استكمال بالبنود (أو بند الترحيل العام)، والمهلة والإشعار من البطاقة. requestedByUserId = الرئيس، ومصدره
 * decision_more_information مستبعد من «من درس الطلب» (القاعدة 2)، فلا يُمنع الرئيس من القرار النهائي بعد الاستكمال.
 */
export const recordMoreInformationHandler: TransitionHandler<"record_more_information"> = async ({
  tx,
  app: locked,
  axes,
  actor,
  input,
  now,
  config,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const plan =
    axes.deliberation === "awaiting_decision"
      ? await decisionRoundOf(tx, app, input.roundId)
      : null;
  const versions = app.selectedPolicyVersionId
    ? await tx
        .select({ id: criteriaPolicyVersions.id, fieldSchema: criteriaPolicyVersions.fieldSchema })
        .from(criteriaPolicyVersions)
        .where(
          eq(criteriaPolicyVersions.id, plan?.pkg.policyVersionId ?? app.selectedPolicyVersionId)
        )
        .limit(1)
    : [];
  const version = versions[0];
  if (!version)
    return stop(["decision_required"], "لا يمكن تسجيل طلب المعلومات بلا نسخة معيار مثبتة.");
  let items: CompletionItemRecord[] = [{ ...LEGACY_COMPLETION_REQUEST.item }];
  if (input.items?.length) {
    const normalized = normalizeCompletionItems(
      (version.fieldSchema ?? {}) as PolicyFieldSchema,
      input.items
    );
    if (!normalized.ok) throw new TRPCError({ code: "BAD_REQUEST", message: normalized.message });
    items = normalized.items;
  }
  // الأساس من تعريف الواحد: جولة القرار في awaiting_decision، وإلا ما تقرره القاعدة (التعادل مع tie_favors بأساس التصويت).
  const latest = plan ? null : await latestRoundOf(tx, app.id);
  const rule = plan
    ? null
    : await loadMoreInformationRuleCheck(
        tx,
        app.id,
        latest ? roundVotePolicy(latest) : config.voting
      );
  if (rule && !rule.ok) return stop([rule.stop], rule.messageAr, rule.decisionCode);
  const voteRound =
    plan?.round ??
    (rule?.ok && rule.basis === "committee_vote" ? await latestClosedRoundOf(tx, app.id) : null);
  const basis = voteRound ? "committee_vote" : "procedural";
  const created = await tx.insert(applicationDecisions).values({
    applicationId: app.id,
    policyVersionId: version.id,
    result: "more_information",
    decisionReason: input.decisionReason,
    voteSnapshot: voteRound ? roundVoteSnapshot(voteRound) : null,
    decidedByUserId: actorUserId,
    decidedAt: now,
    roundId: voteRound?.id ?? null,
    packageId: plan?.pkg.id ?? voteRound?.packageId ?? null,
    basis,
  });
  const decisionId = Number(created[0].insertId);
  await tx
    .update(completionRequests)
    .set({ status: "cancelled" })
    .where(
      and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
    );
  const request = await tx.insert(completionRequests).values({
    applicationId: app.id,
    source: "decision_more_information",
    items,
    applicantInstructions: LEGACY_COMPLETION_REQUEST.applicantInstructions,
    internalNote: input.decisionReason,
    status: "open",
    requestedByUserId: actorUserId,
  });
  const completionRequestId = Number(request[0].insertId);
  const itemsAr = completionItemsAr(items);
  return {
    applicationColumns: {
      stopReasonCode:
        items.some(item => item.documentType) || !items.some(item => item.factKey)
          ? "missing_documents"
          : "missing_data",
    },
    notificationValues: { itemsAr },
    event: {
      message: input.decisionReason,
      metadata: {
        decisionId,
        result: "more_information",
        basis,
        roundId: voteRound?.id ?? null,
        packageId: plan?.pkg.id ?? voteRound?.packageId ?? null,
        completionRequestId,
        itemCodes: items.map(item => item.code),
      },
      policyVersionId: version.id,
    },
    deadline: { startsAt: now },
    result: {
      decisionId,
      result: "more_information",
      reopeningClosedId: null,
      completionRequestId,
    },
  };
};

/**
 * T21 record_non_presentation: قرار «غير مؤهل» بشري لطلب لا تبلغ بوابته حد العرض، بـ basis = presentation_gate، على آخر
 * تقييم ملتزم. والحزمة غير المنسوخة إن وُجدت (in_preparation) تُنسخ مرة واحدة، فلا تبقى حزمة سارية لطلب لم يُعرض.
 */
export const recordNonPresentationHandler: TransitionHandler<"record_non_presentation"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const evaluation = await latestCommittedEvaluationOf(tx, app.id);
  const policyVersionId = evaluation?.policyVersionId ?? app.selectedPolicyVersionId;
  if (!policyVersionId)
    return stop(["invalid_from_state"], "لا يمكن تسجيل قرار عدم العرض بلا نسخة معيار مثبتة.");
  await assertFinalDecisionGuards(tx, app);
  const reopening = await openReopeningOf(tx, app.id);
  const appealId = await appealOfReopening(tx, reopening);
  const created = await tx.insert(applicationDecisions).values({
    applicationId: app.id,
    policyVersionId,
    result: "ineligible",
    decisionReason: input.decisionReason,
    decidedByUserId: actorUserId,
    decidedAt: now,
    evaluationId: evaluation?.id ?? null,
    basis: "presentation_gate",
    supersedesDecisionId: reopening?.originalDecisionId ?? null,
    appealId,
  });
  const decisionId = Number(created[0].insertId);
  const reopeningClosedId = await closeReopeningWith(tx, reopening, decisionId, now);
  await liftSuspensionsOnDecision(tx, app.id, decisionId, now, actorUserId);
  const active = await latestActivePackageOf(tx, app.id);
  if (active)
    await tx
      .update(deliberationPackages)
      .set({ supersededAt: now, supersededReason: "non_presentation_decision" })
      .where(
        and(eq(deliberationPackages.id, active.id), isNull(deliberationPackages.supersededAt))
      );
  return {
    applicationColumns: {
      currentDecisionId: decisionId,
      stopReasonCode: null,
      ...(!app.completedAt ? { completedAt: now } : {}),
    },
    notificationValues: { applicantReasonAr: input.applicantReasonAr },
    event: {
      message: input.decisionReason,
      metadata: {
        decisionId,
        result: "ineligible",
        basis: "presentation_gate",
        evaluationId: evaluation?.id ?? null,
        supersededPackageId: active?.id ?? null,
        applicantReasonAr: input.applicantReasonAr,
        reopeningId: reopening?.id ?? null,
        appealId,
      },
      evaluationId: evaluation?.id ?? null,
      policyVersionId,
    },
    ...appealableDecisionOutputs(now),
    result: { decisionId, result: "ineligible", reopeningClosedId, completionRequestId: null },
  };
};

/** الاعتراض المقبول الذي يُعاد بسببه فتح القرار (T29 ثم T22 في المعاملة نفسها). يخص الطلب نفسه، وإلا خطأ داخلي يلغي المعاملة. */
async function acceptedAppealFor(
  tx: Tx,
  applicationId: number,
  appealId: number | null
): Promise<number> {
  if (!appealId)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "إعادة الفتح بقبول اعتراض تحتاج معرّف الاعتراض.",
    });
  const rows = await tx
    .select({ id: applicationAppeals.id, status: applicationAppeals.status })
    .from(applicationAppeals)
    .where(
      and(eq(applicationAppeals.id, appealId), eq(applicationAppeals.applicationId, applicationId))
    )
    .limit(1);
  if (!rows[0] || rows[0].status !== "accepted")
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "إعادة الفتح بقبول اعتراض تشترط اعتراضًا مقبولًا على الطلب نفسه في المعاملة نفسها.",
    });
  return rows[0].id;
}

/**
 * T22 reopen_decision: إعادة فتح موثقة لا تمس القرار التاريخي، بيد صاحب اعتماد لم يقرر ولم يصوّت في جولة القرار (القاعدة 3
 * الموسعة في SOD_CHECKS). تبطل الاقتراحات النشطة (invalidated)، وتُلغى المنحة إن تحددت (reopenPatchFor)، فيُقبل بعد القرار البديل
 * اقتراح جديد. المهل والإشعارات من البطاقة.
 */
export const reopenDecisionWithBenefitsHandler: TransitionHandler<"reopen_decision"> = async ({
  tx,
  app: locked,
  axes,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  assertNotParty(actorUserId, app);
  const decisions = await tx
    .select({ id: applicationDecisions.id, result: applicationDecisions.result })
    .from(applicationDecisions)
    .where(eq(applicationDecisions.applicationId, app.id))
    .orderBy(desc(applicationDecisions.id));
  const original =
    decisions.find(decision => decision.id === app.currentDecisionId) ??
    decisions.find(decision => decision.result !== "more_information");
  if (!original) return stop(["invalid_from_state"], "لا يوجد قرار نهائي محفوظ لإعادة فتحه.");
  if (await openReopeningOf(tx, app.id))
    return stop(
      ["invalid_from_state"],
      "توجد إعادة فتح نشطة لهذه الحالة. أكملها قبل إنشاء إعادة فتح أخرى."
    );
  // بعد T29: إعادة الفتح بقبول اعتراض (source = appeal) تخص اعتراضًا مقبولًا على الطلب نفسه، وتُكتب في صفه مرة واحدة.
  const source = input.source ?? "staff";
  const appealId =
    source === "appeal" ? await acceptedAppealFor(tx, app.id, input.appealId ?? null) : null;
  const created = await tx.insert(applicationDecisionReopenings).values({
    applicationId: app.id,
    originalDecisionId: original.id,
    requestReason: input.reason,
    status: "open",
    requestedByUserId: actorUserId,
    reopenedByUserId: actorUserId,
    openedAt: now,
    source,
  });
  const reopeningId = Number(created[0].insertId);
  if (appealId !== null)
    await tx
      .update(applicationAppeals)
      .set({ reopeningId })
      .where(and(eq(applicationAppeals.id, appealId), isNull(applicationAppeals.reopeningId)));
  const invalidatedProposalIds = await invalidateActiveProposals(
    tx,
    app.id,
    REOPEN_INVALIDATION_REASON,
    now
  );
  return {
    patch: reopenPatchFor(axes),
    applicationColumns: { currentDecisionId: null },
    event: {
      message: `أعيد فتح القرار رقم ${original.id} للمراجعة: ${input.reason}`,
      metadata: {
        reopeningId,
        originalDecisionId: original.id,
        reason: input.reason,
        invalidatedProposalIds,
        source,
        appealId,
      },
    },
    result: { reopeningId, originalDecisionId: original.id },
  };
};
