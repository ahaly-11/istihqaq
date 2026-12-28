/**
 * موجّه اللجنة («committee») وسجل الجولة.
 * الصلاحيات المعتمدة في server/authorization.matrix.test.ts (COMMITTEE_ACCESS):
 *   قراءة: myRounds وpreparationQueue وpackage وmemberships.list وmemberships.candidates.
 *   انتقالات (المنفّذ runTransitions، والمعالجات هنا): openRound (T14) وcastVote (T15) وcloseRound (T16) وcastTiebreak (T17) وreturnToResearch (T19).
 *   كتّاب غير انتقاليين (معاملة بقفل صف الطلب ثم الجولة، ومتساوو الأثر): tallyPreview وrecordAttendance وdisclose وmemberships.grant وmemberships.end.
 *   decideItems بالكاتب المقفل المشترك (lockedWrite.ts)، وcommittee.package
 *   يقرأ مخرجات تقييم الحزمة (التصنيف والمبلغ وملاحظاته) ويعيد لمدير الجولة وحده حال قرار البنود (itemDecision).
 *
 * الضوابط
 *  - IDOR: كل معرّف (roundId وpackageId وmembershipId) يُحمَّل في الخادم ويُشتق منه الطلب، ثم نطاق القراءة (نطاق موظف فقط؛ الطرف لا يأخذه)
 *    وعضوية لقطة الجولة. applicationId في المدخل يطابق المشتق وإلا FORBIDDEN.
 *  - القاعدة 12 (sessionManagerError): من يفتح ويغلق ويرجّح ويعيد للدراسة ويسجل حضور غيره ويعاين النتيجة رئيس بعضوية رئاسة سارية في لجنة
 *    الجولة، ليس طرفًا ولا دارسًا. تُفحص في المعالج تحت القفل (دفاع ثانٍ مع SOD_CHECKS.session_manager في المنفّذ).
 *  - القاعدة 7: تنحٍّ تلقائي عند الفتح (autoRecusalReason)، ويُعاد حسابه لحظة التصويت والترجيح.
 *  - القاعدة 13 لا تُنفَّذ هنا: القرار في applications.decide. هنا تُحسب الفئة في الخادم (tally) وتُجمَّد في الجولة، ومنها تقرأ القاعدة 13.
 *  - سرية الأصوات: لا قيمة صوت في حدث الطلب ولا في سجل الجولة ولا في بصمة المدخل (voteSeal: HMAC بمفتاح الخادم بدل القيمة)، ولا يرى
 *    عضو ولا رئيس صوت فرد بعينه قبل الإغلاق ولا بعده عبر هذا الموجّه، والمتقدم لا يصل إلى أي إجراء هنا. tallyPreview يعرض الأعداد الإجمالية
 *    («النتيجة المحتسبة») بعد اكتمال التصويت فقط ومرة لكل حالة تصويت، وقد تدل في لجنة صغيرة على القيم كما يدل الإغلاق. ومن رآها
 *    يُقفل صوته وكل تغيير حضور منه في الجولة.
 *  - التزامن: كل كاتب يقفل صف الطلب أولًا ثم الجولة، والصوت الساري فريد بـ activeKey، والإغلاق بشرط status = 'open'.
 */
import { createHmac, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  applicationDecisions,
  applicationItems,
  benefitRules,
  committeeMemberships,
  committeeVotes,
  completionRequests,
  deliberationPackages,
  deliberationParticipants,
  deliberationRounds,
  applicationEvaluations,
  supportApplications,
  supportTypes,
  systemAuditEvents,
  userRoles,
  users,
  type DeliberationRound,
} from "../../drizzle/schema";
import { getDb, type DbOrTx } from "../db";
import { ENV } from "../_core/env";
import { permissionProcedure, router } from "../_core/trpc";
import { hasPermission, type StaffRole } from "@shared/permissions";
import type { AxisPatch } from "@shared/workflow/axes";
import {
  COMMITTEE_MEMBER_ROLES,
  VOTE_VALUES,
  type CommitteeMemberRole,
  type RoundOutcome,
  type RoundResultCategory,
  type TallyResult,
  type VoteValue,
} from "@shared/workflow/deliberation";
import {
  isScoreMappedPolicy,
  roundOutcomeFor,
  votePolicyIssues,
  type RoundOutcomeRule,
} from "@shared/workflow/votePolicy";
import {
  renderNotification,
  dedupeKeys,
  type NotificationKind,
} from "@shared/workflow/notificationTemplates";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { PUBLISH_BACKDATE_TOLERANCE_MS } from "@shared/workflow/versioning";
import {
  ITEM_DECIDABLE,
  itemAmountCeiling,
  type ItemDecidable,
  type ItemDecision,
  type PackageItemSummary,
} from "@shared/workflow/household";
import {
  applicationReadScope,
  isApplicationParty,
  isStaffReadScope,
  notPartyOf,
  type AccessUser,
} from "../domain/applicationAccess";
import {
  autoRecusalReason,
  caseworkActorsFrom,
  castingVoteError,
  managerRecusalError,
  membershipGrantError,
  sessionManagerError,
  voterRecusalError,
} from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";
import {
  completionItemsAr,
  normalizeCompletionItems,
  type CompletionItemInput,
  type PolicyFieldSchema,
} from "../domain/applicationValidation";
import {
  castingVoteCheck,
  closeRoundCheck,
  tally,
  type CouncilSizeBasis,
} from "../domain/deliberation/tally";
import {
  councilSizeOf,
  roundCouncilSizeBasis,
  votePolicySnapshotOf,
} from "../domain/deliberation/votePolicy";
import {
  committeePackageProjection,
  CONTENT_HASH_PREFIX_LENGTH,
} from "../domain/deliberation/packageView";
import {
  activeCastingVote,
  activeCommitteeMemberships,
  activeVoteOf,
  appendRoundEvent,
  committeeByCode,
  committeeById,
  hasRevealedPreview,
  lastRevealedPreview,
  isRecusedValue,
  latestPackage,
  latestRound,
  loadPackage,
  loadRound,
  loadRoundForUpdate,
  logSensitiveAccess,
  mainCommitteeId,
  memberSnapshotOf,
  nextRoundNumber,
  participantOf,
  roundParticipants,
  roundStateKey,
  roundVotePolicy,
  snapshotEntryFor,
  snapshotFromMemberships,
  voteActiveKey,
} from "../domain/deliberation/roundEvents";
import { lockApplication, runTransitions, wholeSeconds } from "../workflow/executor";
import {
  castingChairCanActFor,
  loadCaseworkActors,
  selectedVersionOf,
} from "../workflow/entryChecks";
import { staffRolesWith } from "../workflow/recipients";
import { insertNotificationIgnore } from "../workflow/notify";
import { lockedApplicationWrite, type StaffContext } from "../workflow/lockedWrite";
import {
  errorCodeForStop,
  idempotencyKeyInput,
  isSystemContext,
  step,
  workflowError,
  workflowFrozen,
  WorkflowStopError,
  type ActorContext,
  type LockedApplication,
  type TransitionHandler,
  type TransitionResult,
  type Tx,
} from "../workflow/contract";

// ── عقود البطاقات ──

/** T15: بصمة الصوت المختومة بدل القيمة، فبصمة المدخل في application_events لا تكشف اتجاه الصوت. القيمة تصل المعالج بالإغلاق. */
export type CastVoteStepInput = { roundId: number; packageId: number; voteSeal: string };
export type CloseRoundInput = { roundId: number; closeWithoutResultReason?: string | null };
export type CastTiebreakInput = { roundId: number; value: "approve" | "reject"; reason: string };
export type ReturnToResearchInput = {
  reason: string;
  completionItems?: CompletionItemInput[] | null;
};
export type RoundCloseResult = { category: RoundResultCategory; outcome: RoundOutcome };

declare module "../workflow/contract" {
  interface TransitionInputMap {
    open_voting: { packageId: number };
    cast_vote: CastVoteStepInput;
    close_round: CloseRoundInput;
    cast_tiebreak: CastTiebreakInput;
    return_to_research: ReturnToResearchInput;
  }
  interface TransitionOutputMap {
    open_voting: { roundId: number; roundNumber: number };
    cast_vote: { voteId: number; changed: boolean };
    close_round: RoundCloseResult;
    cast_tiebreak: RoundCloseResult;
    return_to_research: { completionRequestId: number | null; itemsAr: string | null };
  }
}

// ── أدوات ──

export const COMMITTEE_ACCESS_DENIED_MESSAGE = "لا تملك صلاحية الوصول إلى هذه الجولة أو الطلب.";
export const COMMITTEE_PAGE_SIZE = 30;
const forbidden = (message = COMMITTEE_ACCESS_DENIED_MESSAGE) =>
  new TRPCError({ code: "FORBIDDEN", message });
const notFound = (message: string) => new TRPCError({ code: "NOT_FOUND", message });
/** خطأ برمز توقف لكاتب غير انتقالي (الشكل نفسه الذي يعرضه StopReasonList). */
const stopError = (stop: StopReasonCode, message?: string) =>
  workflowError(errorCodeForStop(stop), [stop], message ? { message } : {});
/** إيقاف داخل معالج بطاقة (يحوّله المنفّذ إلى خطأ برمزه). */
const halt = (stops: StopReasonCode[], message?: string, decisionCode?: string): never => {
  throw new WorkflowStopError(stops, { message, decisionCode });
};

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}
function requireApp(app: LockedApplication | null): LockedApplication {
  if (!app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "خطوة اللجنة تحتاج صف الطلب المقفل.",
    });
  return app;
}
function humanActorId(actor: ActorContext): number {
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  return actor.user.id;
}
const partiesOf = (app: Pick<LockedApplication, "applicantUserId" | "submittedByUserId">) => ({
  applicantUserId: app.applicantUserId,
  submittedByUserId: app.submittedByUserId,
});
const lastResult = <K extends TransitionResult["key"]>(results: TransitionResult[]) =>
  results[results.length - 1] as TransitionResult<K>;

/** «من درس الطلب» (القاعدتان 7 و12): loadCaseworkActors ومعها موصو حزم الطلب (deliberation_packages.recommendedByUserId). */
export async function caseworkActorsFor(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "assignedCaseWorkerId">
): Promise<number[]> {
  const [actors, packages] = await Promise.all([
    loadCaseworkActors(tx, app),
    tx
      .select({ recommendedByUserId: deliberationPackages.recommendedByUserId })
      .from(deliberationPackages)
      .where(eq(deliberationPackages.applicationId, app.id)),
  ]);
  return caseworkActorsFrom({
    eventActorIds: actors,
    packageRecommenderIds: packages.map(row => row.recommendedByUserId),
  });
}

type ManagerRefusal = { stop: StopReasonCode; message: string };
/**
 * القاعدة 12 للجولة (أو للجنة بلا جولة): سبب الرفض برمزه أو null. ومع roundId: الرئيس المتنحي في الجولة (declared أو auto)
 * لا يديرها ولا يعاين نتيجتها ولا يغيّر حضور غيره ولا يغلقها ولا يعيدها للدراسة (recused)، ويديرها رئيس آخر.
 */
async function sessionManagerReason(
  tx: Tx,
  actorUserId: number,
  app: Pick<
    LockedApplication,
    "id" | "assignedCaseWorkerId" | "applicantUserId" | "submittedByUserId"
  >,
  committeeId: number,
  now: Date,
  roundId?: number | null
): Promise<ManagerRefusal | null> {
  const [memberships, caseworkActors] = await Promise.all([
    activeCommitteeMemberships(tx, committeeId, now),
    caseworkActorsFor(tx, app),
  ]);
  const manager = sessionManagerError(actorUserId, {
    round: { committeeId },
    committeeMemberships: memberships,
    parties: partiesOf(app),
    caseworkActors,
    now,
  });
  if (manager) return { stop: "not_session_manager", message: manager };
  const recused = roundId
    ? managerRecusalError((await participantOf(tx, roundId, actorUserId))?.recusal)
    : null;
  return recused ? { stop: "recused", message: recused } : null;
}

/**
 * (دفاع ثانٍ للقاعدة 7): قبل كل احتساب تحت القفل (T16 وT17 والمعاينة) يُعاد حساب الأطراف و«من درس الطلب» لكل عضو في اللقطة غير متنحٍّ.
 * فمن صار منهم دارسًا أثناء الجولة (عمل دراسة بعد صوته عبر مسار لا يحرسه casework_not_round_member) يُنحّى تلقائيًا (recusal = auto وحدث
 * auto_recused) ويُبطل صوته الساري (recused_after_vote وحدث vote_invalidated)، فلا يدخل الاحتساب صوت من درس الطلب.
 */
async function recuseLateCaseworkers(
  tx: Tx,
  round: DeliberationRound,
  app: LockedApplication,
  actorUserId: number,
  now: Date
) {
  const [caseworkActors, participants] = await Promise.all([
    caseworkActorsFor(tx, app),
    tx
      .select()
      .from(deliberationParticipants)
      .where(eq(deliberationParticipants.roundId, round.id)),
  ]);
  const policy = roundVotePolicy(round);
  for (const entry of memberSnapshotOf(round)) {
    const participant = participants.find(item => item.userId === entry.userId);
    if (isRecusedValue(participant?.recusal)) continue;
    const reason = autoRecusalReason(entry.userId, {
      parties: partiesOf(app),
      caseworkActors,
      policy,
    });
    if (!reason) continue;
    if (participant)
      await tx
        .update(deliberationParticipants)
        .set({ recusal: "auto" })
        .where(eq(deliberationParticipants.id, participant.id));
    else
      await tx
        .insert(deliberationParticipants)
        .values({ roundId: round.id, userId: entry.userId, recusal: "auto" });
    await appendRoundEvent(tx, {
      roundId: round.id,
      actorUserId,
      subjectUserId: entry.userId,
      kind: "auto_recused",
      detail: { reason, afterOpening: true },
      now,
    });
    const vote = await activeVoteOf(tx, round.id, entry.userId);
    if (!vote) continue;
    await tx
      .update(committeeVotes)
      .set({ invalidatedAt: now, invalidationReason: "recused_after_vote", activeKey: null })
      .where(and(eq(committeeVotes.id, vote.id), isNull(committeeVotes.invalidatedAt)));
    await appendRoundEvent(tx, {
      roundId: round.id,
      actorUserId,
      subjectUserId: entry.userId,
      kind: "vote_invalidated",
      detail: { voteId: vote.id, reason: "recused_after_vote" },
      now,
    });
  }
}

/** لجنة سياسة التصويت (votePolicy.committeeCode)، وإلا اللجنة الرئيسية. null إن لم توجد لجنة فعالة بالرمز. */
async function policyCommittee(tx: Tx, committeeCode: string) {
  return committeeByCode(tx, committeeCode);
}

/** الجولة المحمّلة تحت القفل وتخص الطلب (IDOR داخل المعاملة). */
async function roundOfApp(
  tx: Tx,
  app: LockedApplication,
  roundId: number
): Promise<DeliberationRound> {
  const round = await loadRoundForUpdate(tx, roundId);
  if (!round || round.applicationId !== app.id) throw forbidden();
  return round;
}

// ── سرية الصوت في بصمة المدخل ──

const sealKey =
  ENV.cookieSecret && ENV.cookieSecret.length >= 16
    ? ENV.cookieSecret
    : randomBytes(32).toString("hex");
/** ختم الصوت: HMAC بمفتاح الخادم لـ (المفتاح، الجولة، الحزمة، القيمة، السبب). المفتاح نفسه بالقيمة نفسها يعطي الختم نفسه (إعادة المحاولة)، وبغيرها idempotency_conflict. */
export function voteSeal(input: {
  idempotencyKey: string;
  roundId: number;
  packageId: number;
  value: VoteValue;
  reason: string | null;
}): string {
  return createHmac("sha256", `committee-vote:${sealKey}`)
    .update(
      JSON.stringify([
        input.idempotencyKey,
        input.roundId,
        input.packageId,
        input.value,
        input.reason ?? "",
      ])
    )
    .digest("hex");
}

// ── كتابة نتيجة الجولة (T16 وT17) ──

const CLOSE_WITHOUT_RESULT: readonly RoundResultCategory[] = ["incomplete", "quorum_not_met"];

/** يكتب نتيجة الجولة مرة واحدة (WHERE status = 'open')، فالإغلاق المتوازي لا يكتب مرتين. */
async function writeRoundResult(
  tx: Tx,
  round: DeliberationRound,
  result: TallyResult,
  close: { outcome: RoundOutcome; outcomeReason: string | null; closedByUserId: number; now: Date }
) {
  const updated = await tx
    .update(deliberationRounds)
    .set({
      status: "closed",
      openKey: null,
      presentCount: result.presentCount,
      recusedCount: result.recusedCount,
      eligibleVoterCount: result.eligibleVoterCount,
      approveCount: result.approveCount,
      rejectCount: result.rejectCount,
      abstainCount: result.abstainCount,
      quorumMet: result.quorumMet ? 1 : 0,
      resultCategory: result.category,
      castingVoteUsed: result.castingVoteUsed ? 1 : 0,
      outcome: close.outcome,
      outcomeReason: close.outcomeReason,
      closedByUserId: close.closedByUserId,
      closedAt: close.now,
    })
    .where(and(eq(deliberationRounds.id, round.id), eq(deliberationRounds.status, "open")));
  if ((updated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
    halt(["round_not_open"]);
}

async function councilBasisOf(tx: Tx, round: DeliberationRound): Promise<CouncilSizeBasis> {
  // أساس N المجمّد في لقطة الجولة عند T14 أولًا، فلا يتبدّل بتغيّر officialSize بعد الفتح؛ وللجولات الأقدم فشل مغلق.
  const committee = await committeeById(tx, round.committeeId);
  return roundCouncilSizeBasis(round, committee ?? null);
}

/** الاحتساب في الخادم لجولة: لقطة الأعضاء والحضور والتنحي والأصوات السارية والسياسة المجمّدة، ومعها صوت الترجيح إن وُجد. */
export async function roundTally(tx: Tx, round: DeliberationRound) {
  const [participants, casting, basis] = await Promise.all([
    roundParticipants(tx, round.id),
    activeCastingVote(tx, round.id),
    councilBasisOf(tx, round),
  ]);
  return tally({
    councilSize: round.councilSize,
    participants,
    policy: roundVotePolicy(round),
    castingVote: casting ? { value: casting.value as VoteValue } : null,
    councilSizeBasis: basis,
  });
}
const tallySummary = (result: TallyResult) => ({
  councilSize: result.councilSize,
  presentCount: result.presentCount,
  recusedCount: result.recusedCount,
  eligibleVoterCount: result.eligibleVoterCount,
  approveCount: result.approveCount,
  rejectCount: result.rejectCount,
  abstainCount: result.abstainCount,
  quorumMet: result.quorumMet,
  category: result.category,
  castingVoteAvailable: result.castingVoteAvailable,
  castingVoteUsed: result.castingVoteUsed,
  ...(result.decisionCode ? { decisionCode: result.decisionCode } : {}),
  ...(result.decisionCodes?.length ? { decisionCodes: [...result.decisionCodes] } : {}),
});

// ---------------------------------------------------------------------------------------------
// المعالجات (يشغلها المنفّذ داخل معاملته وتحت قفل صف الطلب)
// ---------------------------------------------------------------------------------------------

/**
 * T14 open_voting: الحزمة تخص الطلب وهي أحدث حزمة غير منسوخة وdataRevision يطابق، والسياسة كاملة، واللجنة غير فارغة، والفاعل مدير جولة
 * (القاعدة 12). يدرج الجولة برقمها التالي بلقطة الأعضاء والسياسة وN، ومشاركًا لكل عضو (التنحي التلقائي للطرف والدارس، القاعدة 7)،
 * وحدث opened وauto_recused. الإشعار voting_opened من البطاقة (round_members عدا المتنحين تلقائيًا)، فتُدرج الجولة قبل العودة.
 */
export const openVotingHandler: TransitionHandler<"open_voting"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
  config,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  const pkg = await loadPackage(tx, input.packageId);
  if (!pkg || pkg.applicationId !== app.id) throw forbidden();
  const latest = await latestPackage(tx, app.id);
  if (pkg.supersededAt || !latest || latest.id !== pkg.id)
    halt(
      ["package_stale"],
      "ملف العرض هذا ليس أحدث ملف عرض للطلب، أو استُبدل. يُحيل الباحث الطلب من جديد."
    );
  if (pkg.dataRevision !== app.dataRevision) halt(["package_stale"]);
  const policy = config.voting;
  const issues = votePolicyIssues(policy);
  if (issues.length)
    halt(["vote_policy_incomplete"], `سياسة التصويت في نسخة الطلب غير مكتملة: ${issues.join(" ")}`);
  const committee = await policyCommittee(tx, policy.committeeCode);
  if (!committee) halt(["committee_empty"], "لجنة سياسة التصويت غير موجودة أو غير فعالة.");
  const memberships = await activeCommitteeMemberships(tx, committee!.id, now);
  const caseworkActors = await caseworkActorsFor(tx, app);
  const managerError = sessionManagerError(actorUserId, {
    round: { committeeId: committee!.id },
    committeeMemberships: memberships,
    parties: partiesOf(app),
    caseworkActors,
    now,
  });
  if (managerError) halt(["not_session_manager"], managerError);
  const snapshot = snapshotFromMemberships(memberships);
  const sized = councilSizeOf({ officialSize: committee!.officialSize }, snapshot.length);
  const councilSize = sized.councilSize;
  if (!snapshot.length || councilSize < 1) halt(["committee_empty"]);
  const roundNumber = await nextRoundNumber(tx, app.id);
  const created = await tx.insert(deliberationRounds).values({
    applicationId: app.id,
    roundNumber,
    committeeId: committee!.id,
    packageId: pkg.id,
    status: "open",
    openKey: String(app.id),
    votePolicySnapshot: votePolicySnapshotOf(policy, sized.basis),
    memberSnapshot: snapshot,
    councilSize,
    openedByUserId: actorUserId,
    openedAt: now,
  });
  const roundId = Number(created[0].insertId);
  const recusals = snapshot.map(entry => ({
    entry,
    reason: autoRecusalReason(entry.userId, { parties: partiesOf(app), caseworkActors, policy }),
  }));
  await tx.insert(deliberationParticipants).values(
    recusals.map(({ entry, reason }) => ({
      roundId,
      userId: entry.userId,
      recusal: reason ? ("auto" as const) : null,
    }))
  );
  await appendRoundEvent(tx, {
    roundId,
    actorUserId,
    kind: "opened",
    detail: { packageId: pkg.id, roundNumber, councilSize, memberCount: snapshot.length },
    now,
  });
  for (const { entry, reason } of recusals)
    if (reason)
      await appendRoundEvent(tx, {
        roundId,
        actorUserId,
        subjectUserId: entry.userId,
        kind: "auto_recused",
        detail: { reason },
        now,
      });
  return {
    event: {
      message: `فُتح التصويت في الجولة ${roundNumber} على ملف العرض رقم ${pkg.id}.`,
      metadata: {
        roundId,
        roundNumber,
        packageId: pkg.id,
        councilSize,
        memberCount: snapshot.length,
        autoRecused: recusals.filter(item => item.reason).length,
      },
    },
    result: { roundId, roundNumber },
  };
};

/** رمز التوقف لصوت أو حضور أو معاينة ثانية بعد معاينة كشفت الأعداد (رمز خاص بدل sod_violation العام). */
export const PREVIEW_LOCK_STOP: StopReasonCode = "vote_locked_after_preview";
const PREVIEW_LOCK_MESSAGE =
  "رأيت أعداد الأصوات في معاينة هذه الجولة، فلا تصوّت ولا تغيّر صوتك بعدها فيها.";
/** من رأى الأعداد لا يغيّر حضور أحد (ولا حضوره) في الجولة، فلا يغيّر المقام D بعد رؤية النتيجة. */
const PREVIEW_ATTENDANCE_LOCK_MESSAGE =
  "رأيت أعداد الأصوات في معاينة هذه الجولة، فلا تغيّر حضور أحد فيها بعد ذلك. يسجّل العضو حضوره بنفسه، أو يديره رئيس آخر.";
/** معاينة كاشفة ثانية بعد تغيّر الأصوات أو الحضور تعطي الفرق صوتًا بعينه، فتُرفض والنتيجة تظهر بالإغلاق. */
const PREVIEW_DIFF_MESSAGE =
  "تغيّرت الأصوات أو الحضور بعد أن رأيت النتيجة المحتسبة في هذه الجولة، فلا تُعرض معاينة ثانية تكشف الفرق. أغلق الجولة لتظهر النتيجة.";

/**
 * T15 cast_vote: الجولة مفتوحة وتخص الطلب، والعضو في اللقطة، وحسابه نشط، والحزمة حزمة الجولة غير منسوخة، وحاضر
 * وأفصح ولم يتنحَّ، والقاعدة 7 تُعاد لحظة التصويت. تغيير الصوت يبطل السابق بـ changed_by_voter مرة واحدة، والصوت نفسه مكررًا لا يكتب
 * شيئًا (skip). لا قيمة صوت في الحدث ولا في النتيجة المحفوظة.
 * - لا يُشترط تطابق dataRevision هنا: التغيير غير الجوهري يكتب package_minor_divergence ويبقى التصويت، والجوهري يجري
 *   T18 فتُنسخ الحزمة وتُلغى الجولة. حارس dataRevision في T14 وT20 (قبل T20 «بلا استثناء»).
 * - من رأى أعداد القيم في معاينة الجولة لا يصوّت ولا يغيّر صوته بعدها («لا يستطيع من يرى النتيجة أن يغيّرها»).
 */
export function castVoteHandler(vote: {
  value: VoteValue;
  reason: string | null;
}): TransitionHandler<"cast_vote"> {
  return async ({ tx, app: locked, actor, input, now }) => {
    const app = requireApp(locked);
    const actorUserId = humanActorId(actor);
    const round = await roundOfApp(tx, app, input.roundId);
    if (round.status !== "open") halt(["round_not_open"]);
    if (!snapshotEntryFor(round, actorUserId)) halt(["not_round_member"]);
    const account = await tx
      .select({ disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, actorUserId))
      .limit(1);
    if (!account[0] || account[0].disabledAt) halt(["account_inactive"]);
    const pkg = await loadPackage(tx, round.packageId);
    if (input.packageId !== round.packageId || !pkg || pkg.supersededAt)
      halt(
        ["package_stale"],
        "ملف العرض الظاهر لديك ليس ملف الجولة السارية، أو استُبدل بعد تغيّر جوهري في الطلب. حدّث الصفحة."
      );
    const participant = await participantOf(tx, round.id, actorUserId);
    if (participant?.attendance !== "present") halt(["voter_not_present"]);
    if (isRecusedValue(participant?.recusal))
      halt(["recused"], "أنت متنحٍّ في هذه الجولة، فلا يُقبل صوتك.");
    if (!participant?.disclosedAt) halt(["disclosure_required"]);
    const recusal = voterRecusalError(actorUserId, {
      parties: partiesOf(app),
      caseworkActors: await caseworkActorsFor(tx, app),
      policy: roundVotePolicy(round),
    });
    if (recusal) halt(["recused"], recusal);
    const current = await activeVoteOf(tx, round.id, actorUserId);
    if (current && current.value === vote.value && (current.reason ?? null) === vote.reason)
      return { skip: true };
    if (await hasRevealedPreview(tx, round.id, actorUserId))
      halt([PREVIEW_LOCK_STOP], PREVIEW_LOCK_MESSAGE);
    if (current) {
      const invalidated = await tx
        .update(committeeVotes)
        .set({ invalidatedAt: now, invalidationReason: "changed_by_voter", activeKey: null })
        .where(and(eq(committeeVotes.id, current.id), isNull(committeeVotes.invalidatedAt)));
      if ((invalidated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
        halt(["state_conflict"]);
    }
    const created = await tx.insert(committeeVotes).values({
      roundId: round.id,
      packageId: round.packageId,
      voterUserId: actorUserId,
      value: vote.value,
      isCastingVote: 0,
      reason: vote.reason,
      castAt: now,
      activeKey: voteActiveKey(round.id, actorUserId),
    });
    const voteId = Number(created[0].insertId);
    const changed = Boolean(current);
    await appendRoundEvent(tx, {
      roundId: round.id,
      actorUserId,
      subjectUserId: actorUserId,
      kind: changed ? "vote_changed" : "vote_cast",
      detail: { voteId, ...(current ? { previousVoteId: current.id } : {}) },
      now,
    });
    return {
      event: {
        message: changed ? "عدّل عضو في اللجنة صوته." : "سجّل عضو في اللجنة صوته.",
        metadata: { roundId: round.id, voteId, changed },
      },
      result: { voteId, changed },
    };
  };
}

/** يغلق الجولة بنتيجتها ويعيد المحاور والحدث (T16 وT17 معًا). */
async function closeWithResult(
  tx: Tx,
  round: DeliberationRound,
  result: TallyResult,
  actorUserId: number,
  now: Date,
  options: { withoutResultReason: string | null; viaCastingVote: boolean }
) {
  const rule: RoundOutcomeRule = options.withoutResultReason
    ? { deliberation: "needs_represent", outcome: "needs_represent" }
    : roundOutcomeFor(result.category);
  const outcomeReason = options.withoutResultReason ?? rule.decisionRequired ?? null;
  await writeRoundResult(tx, round, result, {
    outcome: rule.outcome,
    outcomeReason,
    closedByUserId: actorUserId,
    now,
  });
  const decisionCode = rule.decisionRequired ?? result.decisionCode;
  await appendRoundEvent(tx, {
    roundId: round.id,
    actorUserId,
    kind: options.withoutResultReason ? "closed_without_result" : "closed",
    detail: {
      category: result.category,
      outcome: rule.outcome,
      castingVoteUsed: result.castingVoteUsed,
      ...(decisionCode ? { decisionCode } : {}),
    },
    now,
  });
  const message = options.withoutResultReason
    ? `أُغلقت الجولة ${round.roundNumber} دون نتيجة: ${options.withoutResultReason}`
    : `أُغلقت الجولة ${round.roundNumber}${options.viaCastingVote ? " بصوت الترجيح" : ""}.`;
  return {
    patch: { deliberation: rule.deliberation } satisfies AxisPatch,
    event: {
      message,
      metadata: {
        roundId: round.id,
        ...tallySummary(result),
        outcome: rule.outcome,
        ...(decisionCode ? { decisionCode } : {}),
      },
      reasonCode: decisionCode ?? null,
    },
    result: { category: result.category, outcome: rule.outcome },
  };
}

/**
 * T16 close_round: القاعدة 12، ثم tally في الخادم. الإغلاق «دون نتيجة» لـ incomplete أو quorum_not_met وحدهما (closeRoundCheck)
 * والنتيجة من roundOutcomeFor: decision_ready ← awaiting_decision، وغيرها needs_represent. unanimity_undetermined تُغلق بالرمز.
 */
export const closeRoundHandler: TransitionHandler<"close_round"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  const round = await roundOfApp(tx, app, input.roundId);
  if (round.status !== "open") halt(["round_not_open"]);
  const manager = await sessionManagerReason(
    tx,
    actorUserId,
    app,
    round.committeeId,
    now,
    round.id
  );
  if (manager) halt([manager.stop], manager.message);
  await recuseLateCaseworkers(tx, round, app, actorUserId, now);
  const result = await roundTally(tx, round);
  const reason = input.closeWithoutResultReason?.trim() || null;
  // رئيس اللقطة الذي لا يستطيع T17 الآن (عضويته انتهت، أو صار طرفًا أو دارسًا) لا يُطلب ترجيحه، فتُغلق tie ويُعاد العرض.
  const canAct =
    reason === null &&
    result.category === "tie" &&
    result.castingVoteAvailable &&
    !result.castingVoteUsed
      ? await castingChairCanActFor(tx, round, app, now)
      : false;
  const check = closeRoundCheck(result, {
    withoutResult: reason !== null,
    castingChairCanAct: canAct,
  });
  // ترجيح معلّق (casting_vote_pending) ليس قرارًا مؤسسيًا مطلوبًا، فلا يُرفق به رمز (يخص طلب المعلومات على التعادل).
  if (!check.ok)
    halt(
      [check.stop],
      check.messageAr,
      "reason" in check && check.reason === "casting_vote_pending" ? undefined : result.decisionCode
    );
  return closeWithResult(tx, round, result, actorUserId, now, {
    withoutResultReason: reason,
    viaCastingVote: false,
  });
};

/**
 * T17 cast_tiebreak: القاعدة 12 والقاعدة 9 (الرئيس في اللقطة وغير متنحٍّ، والقاعدة 7 تُعاد لحظتها)، والتعادل قائم والترجيح متاح في السياسة
 * المجمّدة (castingVoteCheck)، وسبب مكتوب. صوت ترجيح منفصل (isCastingVote = 1)، ثم تُغلق الجولة بالفئة بعده كما في T16.
 */
export const castTiebreakHandler: TransitionHandler<"cast_tiebreak"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const actorUserId = humanActorId(actor);
  const round = await roundOfApp(tx, app, input.roundId);
  if (round.status !== "open") halt(["round_not_open"]);
  const manager = await sessionManagerReason(
    tx,
    actorUserId,
    app,
    round.committeeId,
    now,
    round.id
  );
  if (manager) halt([manager.stop], manager.message);
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5) halt(["missing_data"], "اكتب سبب صوت الترجيح.");
  await recuseLateCaseworkers(tx, round, app, actorUserId, now);
  const policy = roundVotePolicy(round);
  const entry = snapshotEntryFor(round, actorUserId);
  const participant = await participantOf(tx, round.id, actorUserId);
  const recheck = voterRecusalError(actorUserId, {
    parties: partiesOf(app),
    caseworkActors: await caseworkActorsFor(tx, app),
    policy,
  });
  const castingError = castingVoteError(actorUserId, {
    recused: isRecusedValue(participant?.recusal) || recheck !== null,
    isChair: entry?.memberRole === "chair",
  });
  if (castingError) halt(["recused"], castingError);
  if (!policy.chairCastingVote) halt(["tie_no_casting"]);
  // (التصرف الآمن حتى تحدد اللائحة): الترجيح يرجّح الجانب الذي صوّت فيه الرئيس نفسه، فلا يرجّح ممتنع
  // ولا من لم يصوّت، ولا بقيمة تخالف صوته (فيُحسب شخص واحد في اتجاهين). يُعاد العرض بإغلاق tie.
  const own = await activeVoteOf(tx, round.id, actorUserId);
  if (!own || (own.value !== "approve" && own.value !== "reject"))
    halt(["tie_no_casting"], CASTING_SEMANTICS_ABSTAINED_MESSAGE, CASTING_SEMANTICS_CODE);
  if (own!.value !== input.value)
    halt(["tie_no_casting"], CASTING_SEMANTICS_OPPOSITE_MESSAGE, CASTING_SEMANTICS_CODE);
  const before = await roundTally(tx, round);
  const check = castingVoteCheck(before);
  if (!check.ok) halt([check.stop], check.messageAr, before.decisionCode);
  const created = await tx.insert(committeeVotes).values({
    roundId: round.id,
    packageId: round.packageId,
    voterUserId: actorUserId,
    value: input.value,
    isCastingVote: 1,
    reason,
    castAt: now,
    activeKey: voteActiveKey(round.id, actorUserId, true),
  });
  await appendRoundEvent(tx, {
    roundId: round.id,
    actorUserId,
    subjectUserId: actorUserId,
    kind: "vote_cast",
    detail: { voteId: Number(created[0].insertId), casting: true },
    now,
  });
  const after = await roundTally(tx, round);
  if (!after.castingVoteUsed) halt(["tie_no_casting"]);
  return closeWithResult(tx, round, after, actorUserId, now, {
    withoutResultReason: null,
    viaCastingVote: true,
  });
};

const CASTING_SEMANTICS_CODE = "voting-casting-vote";
const CASTING_SEMANTICS_ABSTAINED_MESSAGE =
  "الترجيح يرجّح الجانب الذي صوّت فيه الرئيس، ولا صوت موافقة أو رفض ساريًا لك في هذه الجولة؛ فلا ترجيح ويُغلق التعادل ويُعاد العرض.";
const CASTING_SEMANTICS_OPPOSITE_MESSAGE =
  "الترجيح يرجّح الجانب الذي صوّت فيه الرئيس، فلا يخالف صوتك في الجولة؛ رجّح بقيمة صوتك أو أغلق التعادل ليُعاد العرض.";

const COMMITTEE_RETURN_INSTRUCTIONS =
  "طلبت لجنة الدراسة استكمال ما يلي قبل إعادة عرض طلبك. أرسله من زر «أرسل المطلوب» في صفحة الطلب.";

/**
 * T19 return_to_research: القاعدة 12 على لجنة أحدث جولة (أو لجنة السياسة بلا جولة)، وسبب مكتوب. المداولة needs_represent
 * والحزمة السارية منسوخة (returned_to_research) فتلزم إحالة جديدة، والجولة الجاهزة للقرار تُوسم returned_to_research فلا يُبنى عليها قرار.
 * ومع بنود: التحقق ناقص وطلب استكمال بمصدر committee_return، والمهلة والإشعار من البطاقة.
 */
export const returnToResearchHandler: TransitionHandler<"return_to_research"> = async ({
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
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5) halt(["missing_data"], "اكتب سبب الإعادة للدراسة.");
  const round = await latestRound(tx, app.id);
  const committeeId =
    round?.committeeId ??
    (await policyCommittee(tx, config.voting.committeeCode))?.id ??
    (await mainCommitteeId(tx));
  const manager = await sessionManagerReason(
    tx,
    actorUserId,
    app,
    committeeId,
    now,
    round?.id ?? null
  );
  if (manager) halt([manager.stop], manager.message);
  const pkg = await latestPackage(tx, app.id);
  if (pkg)
    await tx
      .update(deliberationPackages)
      .set({ supersededAt: now, supersededReason: "returned_to_research" })
      .where(and(eq(deliberationPackages.id, pkg.id), isNull(deliberationPackages.supersededAt)));
  if (
    axes.deliberation === "awaiting_decision" &&
    round &&
    round.status === "closed" &&
    round.outcome === "decision_ready"
  ) {
    await tx
      .update(deliberationRounds)
      .set({ outcome: "returned_to_research", outcomeReason: reason })
      .where(
        and(eq(deliberationRounds.id, round.id), eq(deliberationRounds.outcome, "decision_ready"))
      );
  }
  const items = input.completionItems?.length
    ? await normalizedItems(tx, app, input.completionItems)
    : null;
  let completionRequestId: number | null = null;
  let itemsAr: string | null = null;
  if (items) {
    itemsAr = completionItemsAr(items);
    await tx
      .update(completionRequests)
      .set({ status: "cancelled" })
      .where(
        and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
      );
    // requestedByUserId = null: طلب اللجنة ليس دراسة، فلا يجعل الرئيس «دارسًا» يُمنع من إدارة الجولة التالية (القاعدة 12). الفاعل في حدث البطاقة.
    const created = await tx.insert(completionRequests).values({
      applicationId: app.id,
      source: "committee_return",
      items,
      applicantInstructions: COMMITTEE_RETURN_INSTRUCTIONS,
      internalNote: reason,
      status: "open",
      requestedByUserId: null,
    });
    completionRequestId = Number(created[0].insertId);
  }
  return {
    patch: {
      deliberation: "needs_represent",
      ...(items ? { verification: "incomplete" as const } : {}),
    },
    ...(items
      ? {
          applicationColumns: {
            stopReasonCode:
              items.some(item => item.documentType) || !items.some(item => item.factKey)
                ? "missing_documents"
                : "missing_data",
          },
          notificationValues: { itemsAr: itemsAr! },
          deadline: { startsAt: now },
        }
      : {}),
    event: {
      message: `أعاد رئيس اللجنة الطلب للدراسة: ${reason}`,
      metadata: {
        roundId: round?.id ?? null,
        packageId: pkg?.id ?? null,
        completionRequestId,
        itemCodes: items?.map(item => item.code) ?? [],
      },
    },
    result: { completionRequestId, itemsAr },
  };
};

async function normalizedItems(
  tx: Tx,
  app: LockedApplication,
  inputs: readonly CompletionItemInput[]
) {
  const version = await selectedVersionOf(tx, app);
  const normalized = normalizeCompletionItems(
    (version?.fieldSchema ?? {}) as PolicyFieldSchema,
    inputs
  );
  if (!normalized.ok) throw new TRPCError({ code: "BAD_REQUEST", message: normalized.message });
  return normalized.items;
}

// ---------------------------------------------------------------------------------------------
// تحميل الجولة والطلب للإجراءات (IDOR قبل المنفّذ، والمنفّذ يعيد الفحص تحت القفل)
// ---------------------------------------------------------------------------------------------

type AppRow = typeof supportApplications.$inferSelect;
async function loadApp(db: DbOrTx, applicationId: number): Promise<AppRow> {
  const rows = await db
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1);
  if (!rows[0]) throw notFound("الطلب غير موجود.");
  return rows[0];
}
/** نطاق موظف على الطلب، وإلا FORBIDDEN (الطرف يأخذ نطاق الطرف لا نطاق اللجنة، فلا يصل إلى جولات طلبه). */
function staffScopeOf(user: AccessUser, app: AppRow) {
  const scope = applicationReadScope(user, app);
  if (!isStaffReadScope(scope)) throw forbidden();
  return scope;
}
async function roundForUser(user: AccessUser, roundId: number, options: { member: boolean }) {
  const db = await requiredDb();
  const round = await loadRound(db, roundId);
  if (!round) throw notFound("الجولة غير موجودة.");
  const app = await loadApp(db, round.applicationId);
  const scope = staffScopeOf(user, app);
  if (options.member && !snapshotEntryFor(round, user.id)) throw stopError("not_round_member");
  return { db, round, app, scope };
}

const roundIdInput = z.number().int().positive();
const reasonInput = (min: number, max: number, message: string) =>
  z.string().trim().min(min, message).max(max);
const completionItemInput = z.object({
  code: z.string().trim().min(1).max(64),
  documentType: z.string().trim().min(1).max(64).optional(),
  factKey: z.string().trim().min(1).max(96).optional(),
  labelAr: z.string().trim().min(2).max(120).optional(),
  howToSubmitAr: z.string().trim().min(2).max(300).optional(),
});

// ---------------------------------------------------------------------------------------------
// قرار البنود (القاعدة 12)
// ---------------------------------------------------------------------------------------------

/** مخطط money القائم (benefits.ts وcriteria.ts) بخانتين عشريتين على الأكثر، فلا يضيع كسر الهللة عند الكتابة في decimal(12,2). */
const itemMoney = z
  .number()
  .finite()
  .min(0)
  .max(10_000_000)
  .refine(
    value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
    "المبلغ بخانتين عشريتين على الأكثر."
  );
const decideItemsInput = z.object({
  roundId: roundIdInput,
  items: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        decision: z.enum(ITEM_DECIDABLE),
        approvedQuantity: z.number().int().min(0).max(1000).nullish(),
        approvedAmount: itemMoney.nullish(),
        reasonAr: z.string().trim().min(10, "اكتب سبب قرار البند (عشرة أحرف على الأقل).").max(1000),
      })
    )
    .min(1)
    .max(50)
    .superRefine((items, issue) => {
      if (new Set(items.map(item => item.itemId)).size !== items.length)
        issue.addIssue({ code: z.ZodIssueCode.custom, message: "كل بند مرة واحدة في القرار." });
    }),
  idempotencyKey: idempotencyKeyInput,
});
type DecideItemsInput = z.infer<typeof decideItemsInput>;
export type DecidedItem = {
  itemId: number;
  decision: ItemDecidable;
  approvedAmount: string | null;
};
export type DecideItemsResult = { roundId: number; decided: DecidedItem[]; approvedTotal: string };
/** ما يقرؤه مدير الجولة مع الحزمة (committee.package): حال قرار البنود، وسقف القاعدة لشريط المجموع، والقرار القائم في هذه الجولة لكل بند. */
export type ItemDecisionView = {
  allowed: boolean;
  reasonAr: string | null;
  capAmount: string | null;
  decisions: Array<{
    itemId: number;
    decision: ItemDecision;
    approvedQuantity: number | null;
    approvedAmount: string | null;
    decisionReason: string | null;
  }>;
};

export const ITEM_DECISION_ROUND_NOT_DECIDED = "لا تُقرر البنود إلا بعد إغلاق جولة القرار بنتيجة.";
export const ITEM_DECISION_NOT_CURRENT_ROUND = "لا تُقرر البنود إلا في جولة القرار الساري.";
export const ITEM_DECISION_AFTER_PROPOSAL = "قرار البنود قبل اقتراح المنفعة؛ يُعاد الاقتراح أولًا.";
export const ITEM_DECISION_NOT_APPROVED = "لا تُقرر البنود إلا لطلب قررت اللجنة اعتماده.";
/** القاعدة 13: قرار اللجنة الساري اعتماد أو اعتماد استثناء؛ غيرهما لا بنود تُقرر بعده. */
const ITEM_DECIDABLE_RESULTS: readonly string[] = ["approved", "exception_approved"];
/** المنحة قبل T23 (undetermined) أو بعد إعادة الاقتراح (cancelled): الفحص 5. */
const ITEM_DECIDABLE_GRANTS: readonly string[] = ["undetermined", "cancelled"];

/** المبلغ بالهللات (عدد صحيح)، فلا خطأ تقريب في الجمع والمقارنة. غير الرقم null. */
const centsOf = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : null;
};
const amountText = (cents: number) => (cents / 100).toFixed(2);
const amountAr = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const itemRefusal = (stop: StopReasonCode, message: string) =>
  workflowError("BAD_REQUEST", [stop], { message });

/** شروط قرار البند: الجولة مغلقة decision_ready، وهي جولة القرار الساري، وقراره اعتماد، والمنحة قبل T23. السبب العربي أو null. */
async function itemDecisionWindowError(
  tx: DbOrTx,
  app: Pick<AppRow, "currentDecisionId" | "grantStatus">,
  round: Pick<DeliberationRound, "id" | "status" | "outcome">
): Promise<string | null> {
  if (round.status !== "closed" || round.outcome !== "decision_ready")
    return ITEM_DECISION_ROUND_NOT_DECIDED;
  const decision = app.currentDecisionId
    ? (
        await tx
          .select({ roundId: applicationDecisions.roundId, result: applicationDecisions.result })
          .from(applicationDecisions)
          .where(eq(applicationDecisions.id, app.currentDecisionId))
          .limit(1)
      )[0]
    : undefined;
  if (!decision || decision.roundId !== round.id) return ITEM_DECISION_NOT_CURRENT_ROUND;
  if (!ITEM_DECIDABLE_RESULTS.includes(decision.result)) return ITEM_DECISION_NOT_APPROVED;
  if (!ITEM_DECIDABLE_GRANTS.includes(app.grantStatus)) return ITEM_DECISION_AFTER_PROPOSAL;
  return null;
}

/** سقف قاعدة المنفعة لنسخة الطلب المثبتة بالهللات (السقف مجمّع لا لكل بند)، أو null بلا قاعدة أو بلا سقف. */
async function ruleCapCents(
  tx: DbOrTx,
  app: Pick<AppRow, "selectedPolicyVersionId">
): Promise<number | null> {
  if (!app.selectedPolicyVersionId) return null;
  const rows = await tx
    .select({ capAmount: benefitRules.capAmount })
    .from(benefitRules)
    .where(eq(benefitRules.policyVersionId, app.selectedPolicyVersionId))
    .limit(1);
  return centsOf(rows[0]?.capAmount ?? null);
}

/** البنود المعروضة في حزمة الجولة (itemsSummary المجمّد بإسقاط packageView)، بالمعرّف. */
const presentedItemsOf = (
  pkg: NonNullable<Awaited<ReturnType<typeof loadPackage>>>
): Map<number, PackageItemSummary> =>
  new Map(committeePackageProjection(pkg, null).items.map(item => [item.id, item]));

/**
 * الكتابة (الفحوص 6 إلى 11 ثم UPDATE لكل بند وحدث items_decided)، تحت قفل الطلب وبعد حارس الجولة. السقف وسقف البند من الحزمة المعروضة
 * («اللجنة تقرر على ما عُرض»). المجموع: البنود الواردة بقيمها الجديدة، وغيرها بقرارها المعتمد القائم في هذه الجولة.
 */
async function writeItemDecisions(
  tx: Tx,
  locked: LockedApplication,
  round: DeliberationRound,
  actorUserId: number,
  input: DecideItemsInput,
  now: Date
) {
  const pkg = await loadPackage(tx, round.packageId);
  if (!pkg || pkg.applicationId !== locked.id) throw forbidden();
  const presented = presentedItemsOf(pkg);
  const rows = await tx
    .select()
    .from(applicationItems)
    .where(eq(applicationItems.applicationId, locked.id));
  const rowOf = new Map(rows.map(row => [row.id, row]));
  // الفحص 6 (IDOR): البند للطلب نفسه، وغير مزال، ومعروض في حزمة الجولة.
  for (const item of input.items) {
    const row = rowOf.get(item.itemId);
    if (!row || row.removedAt || !presented.has(item.itemId)) throw forbidden();
  }
  // الفحوص 7 إلى 9 لكل بند.
  const decided = input.items.map(item => {
    const summary = presented.get(item.itemId)!;
    const quantity = item.approvedQuantity ?? null;
    if (item.decision !== "approved") {
      if (item.approvedAmount !== null && item.approvedAmount !== undefined)
        throw itemRefusal("missing_data", "البند المرفوض أو المؤجل بلا مبلغ.");
      if (quantity !== null)
        throw itemRefusal("missing_data", "البند المرفوض أو المؤجل بلا كمية معتمدة.");
      return {
        itemId: item.itemId,
        decision: item.decision,
        approvedQuantity: null,
        cents: null as number | null,
        reasonAr: item.reasonAr,
      };
    }
    const ceiling = itemAmountCeiling(summary); // الدين بالتسوية الموثقة أولًا، وغيره المثبت ثم العرض ثم التقدير.
    if (ceiling === null) throw itemRefusal("missing_data", "لا مبلغ موثق للبند.");
    const cents = centsOf(item.approvedAmount);
    if (cents === null || cents <= 0)
      throw itemRefusal("missing_data", "اكتب المبلغ المعتمد للبند، أكبر من صفر.");
    if (cents > Math.round(ceiling * 100))
      throw itemRefusal("amount_exceeds_presented", "المبلغ المعتمد للبند أكبر من مبلغه الموثق.");
    if (quantity !== null && summary.quantity !== null && quantity > summary.quantity)
      throw itemRefusal(
        "amount_exceeds_presented",
        "الكمية المعتمدة للبند أكبر من كميته المعروضة."
      );
    return {
      itemId: item.itemId,
      decision: item.decision,
      approvedQuantity: quantity,
      cents: cents as number | null,
      reasonAr: item.reasonAr,
    };
  });
  const incoming = new Map(decided.map(item => [item.itemId, item]));
  let totalCents = 0;
  for (const row of rows) {
    if (row.removedAt || !presented.has(row.id)) continue;
    const next = incoming.get(row.id);
    if (next) totalCents += next.cents ?? 0;
    else if (row.decision === "approved" && row.decidedInRoundId === round.id)
      totalCents += centsOf(row.approvedAmount) ?? 0;
  }
  // الفحص 10 (والقاعدة 13): الرئيس وحده لا يرفع ما صوّتت عليه اللجنة.
  const recommended = centsOf(pkg.recommendedAmount);
  if (recommended !== null && totalCents > recommended)
    throw itemRefusal(
      "amount_exceeds_presented",
      "مجموع البنود أكبر من المبلغ الذي صوّتت عليه اللجنة."
    );
  // الفحص 11 (لا سقف مستقل لكل بند، والسقف للمجموع): سقف قاعدة المنفعة لنسخة الطلب.
  const cap = await ruleCapCents(tx, locked);
  if (cap !== null && totalCents > cap)
    throw itemRefusal(
      "cap_exceeded",
      `مجموع البنود المعتمدة ${amountAr(totalCents)} أكبر من سقف البرنامج ${amountAr(cap)}.`
    );
  for (const item of decided) {
    const updated = await tx
      .update(applicationItems)
      .set({
        decision: item.decision,
        approvedQuantity: item.approvedQuantity,
        approvedAmount: item.cents === null ? null : amountText(item.cents),
        decisionReason: item.reasonAr,
        decidedInRoundId: round.id,
        decidedByUserId: actorUserId,
        decidedAt: now,
      })
      .where(
        and(
          eq(applicationItems.id, item.itemId),
          eq(applicationItems.applicationId, locked.id),
          isNull(applicationItems.removedAt)
        )
      );
    if ((updated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
      throw stopError("state_conflict");
  }
  const approvedTotal = amountText(totalCents);
  const result: DecideItemsResult = {
    roundId: round.id,
    decided: decided.map(item => ({
      itemId: item.itemId,
      decision: item.decision,
      approvedAmount: item.cents === null ? null : amountText(item.cents),
    })),
    approvedTotal,
  };
  return {
    event: {
      eventType: "items_decided" as const,
      message: `سجّل رئيس اللجنة قرار البنود في الجولة ${round.roundNumber}.`,
      metadata: {
        roundId: round.id,
        items: decided.map(item => ({
          itemId: item.itemId,
          decision: item.decision,
          approvedQuantity: item.approvedQuantity,
          approvedAmount: item.cents === null ? null : amountText(item.cents),
          reasonAr: item.reasonAr,
        })),
        approvedTotal,
      },
    },
    result,
  };
}

/** حال قرار البنود لمدير الجولة في committee.package (قراءة بلا قفل؛ الكتابة تعيد الفحص تحت القفل). */
async function itemDecisionView(
  db: DbOrTx,
  app: AppRow,
  round: DeliberationRound,
  pkg: NonNullable<Awaited<ReturnType<typeof loadPackage>>>
): Promise<ItemDecisionView | undefined> {
  const presented = presentedItemsOf(pkg);
  if (!presented.size) return undefined;
  const [reasonAr, cap, rows] = await Promise.all([
    itemDecisionWindowError(db, app, round),
    ruleCapCents(db, app),
    db.select().from(applicationItems).where(eq(applicationItems.applicationId, app.id)),
  ]);
  const decisions = rows
    .filter(
      row =>
        presented.has(row.id) &&
        !row.removedAt &&
        row.decidedInRoundId === round.id &&
        row.decision !== "pending"
    )
    .sort((left, right) => left.id - right.id)
    .map(row => ({
      itemId: row.id,
      decision: row.decision,
      approvedQuantity: row.approvedQuantity ?? null,
      approvedAmount: row.approvedAmount ?? null,
      decisionReason: row.decisionReason ?? null,
    }));
  return {
    allowed: reasonAr === null,
    reasonAr,
    capAmount: cap === null ? null : amountText(cap),
    decisions,
  };
}

// ---------------------------------------------------------------------------------------------
// العضويات (القاعدة 10) والتدقيق والإشعار
// ---------------------------------------------------------------------------------------------

const ROLE_FOR_MEMBER: Readonly<Record<CommitteeMemberRole, StaffRole>> = {
  member: "committee_member",
  chair: "committee_chair",
};
const MEMBERSHIP_MANAGER_ROLES = staffRolesWith("committee.membership.manage");

/** إشعار بقية أصحاب صلاحية العضويات (غير الفاعل) بقالب ثابت بلا متغيرات، ومفتاح gov:{auditEventId}:{recipient} وINSERT IGNORE. */
async function notifyGovernance(
  tx: Tx,
  auditEventId: number,
  actorUserId: number,
  kind: NotificationKind,
  now: Date
) {
  const recipients = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(userRoles.role, [...MEMBERSHIP_MANAGER_ROLES]),
        eq(users.role, "staff"),
        isNull(users.disabledAt)
      )
    );
  const rendered = renderNotification(kind, {});
  for (const { id } of recipients) {
    if (id === actorUserId) continue;
    await insertNotificationIgnore(tx, {
      recipientUserId: id,
      applicationId: null,
      title: rendered.title,
      body: rendered.body,
      kind,
      audience: rendered.audience,
      sentAt: now,
      dedupeKey: dedupeKeys.governance(auditEventId, id),
      actionPath: rendered.actionPath,
      deadlineId: null,
      createdAt: now,
    });
  }
}

const isActiveAt = (row: { effectiveFrom: Date; effectiveTo: Date | null }, now: Date) =>
  row.effectiveFrom.getTime() <= now.getTime() &&
  (!row.effectiveTo || row.effectiveTo.getTime() > now.getTime());
const isDuplicateKey = (error: unknown) => {
  let current = error as { code?: string; errno?: number; cause?: unknown } | undefined;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current.code === "ER_DUP_ENTRY" || current.errno === 1062) return true;
    current = current.cause as typeof current;
  }
  return false;
};

const membershipsRouter = router({
  /** العضويات السارية والمنتهية في اللجنة (الافتراضي main)، بأسماء الأعضاء فقط. */
  list: permissionProcedure("committee.membership.manage", "governance.read")
    .input(z.object({ committeeId: z.number().int().positive().optional() }).optional())
    .query(async ({ input }) => {
      const db = await requiredDb();
      const committeeId = input?.committeeId ?? (await mainCommitteeId(db));
      const committee = await committeeById(db, committeeId);
      if (!committee) throw notFound("اللجنة غير موجودة.");
      const now = new Date();
      const rows = await db
        .select({
          id: committeeMemberships.id,
          userId: committeeMemberships.userId,
          name: users.name,
          memberRole: committeeMemberships.memberRole,
          effectiveFrom: committeeMemberships.effectiveFrom,
          effectiveTo: committeeMemberships.effectiveTo,
          grantedByUserId: committeeMemberships.grantedByUserId,
          endReason: committeeMemberships.endReason,
        })
        .from(committeeMemberships)
        .innerJoin(users, eq(users.id, committeeMemberships.userId))
        .where(eq(committeeMemberships.committeeId, committeeId))
        .orderBy(desc(committeeMemberships.id));
      return {
        committee: {
          id: committee.id,
          code: committee.code,
          nameAr: committee.nameAr,
          officialSize: committee.officialSize,
          isActive: committee.isActive === 1,
        },
        memberships: rows.map(row => ({
          ...row,
          name: row.name ?? "",
          active: isActiveAt(row, now),
        })),
      };
    }),

  /** من يحمل دور اللجنة في user_roles بحساب موظف نشط، بلا بريد ولا هاتف. */
  candidates: permissionProcedure("committee.membership.manage")
    .input(z.object({ committeeId: z.number().int().positive().optional() }).optional())
    .query(async () => {
      const db = await requiredDb();
      const rows = await db
        .select({ userId: users.id, name: users.name, role: userRoles.role })
        .from(userRoles)
        .innerJoin(users, eq(users.id, userRoles.userId))
        .where(
          and(
            inArray(userRoles.role, ["committee_member", "committee_chair"]),
            eq(users.role, "staff"),
            isNull(users.disabledAt)
          )
        )
        .orderBy(users.id);
      const byUser = new Map<
        number,
        { userId: number; name: string; roles: ("committee_member" | "committee_chair")[] }
      >();
      for (const row of rows) {
        const item = byUser.get(row.userId) ?? {
          userId: row.userId,
          name: row.name ?? "",
          roles: [],
        };
        item.roles.push(row.role as "committee_member" | "committee_chair");
        byUser.set(row.userId, item);
      }
      return Array.from(byUser.values());
    }),

  /**
   * منح عضوية (القاعدة 10): الدور المقابل في user_roles شرط، ومانح الدور لا يمنح العضوية، ولا يمنح أحد نفسه. activeKey فريد للعضو في اللجنة،
   * فتكرار المدخل نفسه يعيد العضوية القائمة بلا كتابة. ويُكتب في systemAuditEvents ويُشعَر بقية أصحاب الصلاحية.
   */
  grant: permissionProcedure("committee.membership.manage")
    .input(
      z.object({
        committeeId: z.number().int().positive(),
        userId: z.number().int().positive(),
        memberRole: z.enum(COMMITTEE_MEMBER_ROLES),
        effectiveFrom: z.coerce.date(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const now = wholeSeconds(new Date());
      const effectiveFrom = wholeSeconds(input.effectiveFrom);
      if (effectiveFrom.getTime() < now.getTime() - PUBLISH_BACKDATE_TOLERANCE_MS)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "لا تُمنح عضوية بأثر رجعي؛ اختر تاريخ سريان من الآن فصاعدًا.",
        });
      return db.transaction(async tx => {
        const committee = await committeeById(tx, input.committeeId);
        if (!committee || committee.isActive !== 1)
          throw notFound("اللجنة غير موجودة أو غير فعالة.");
        const target = await tx
          .select({ id: users.id, role: users.role, disabledAt: users.disabledAt })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1);
        if (!target[0] || target[0].role !== "staff" || target[0].disabledAt)
          throw new TRPCError({ code: "BAD_REQUEST", message: "العضوية لحساب موظف نشط فقط." });
        const roleRow = await tx
          .select({ grantedByUserId: userRoles.grantedByUserId })
          .from(userRoles)
          .where(
            and(
              eq(userRoles.userId, input.userId),
              eq(userRoles.role, ROLE_FOR_MEMBER[input.memberRole])
            )
          )
          .limit(1);
        if (!roleRow[0])
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              input.memberRole === "chair"
                ? "يلزم أن يحمل الحساب دور رئيس اللجنة قبل منحه عضوية الرئاسة."
                : "يلزم أن يحمل الحساب دور عضو اللجنة قبل منحه العضوية.",
          });
        // committee_membership_single_manager: احتياطًا فقط حين لا يوجد مدير عضويات مستقل متاح.
        const grantContext = {
          memberUserId: input.userId,
          roleGrantedByUserId: roleRow[0].grantedByUserId,
          managesSessionsInCommittee: false,
          action: "grant" as const,
        };
        const rule10 = await sodWithFallback(tx, {
          actorUserId: ctx.user.id,
          allowed: ["committee_membership_single_manager"],
          check: (userId, scope) => membershipGrantError(userId, grantContext, scope),
        });
        if (rule10.error) throw forbidden(rule10.error);
        const activeKey = `${input.committeeId}:${input.userId}`;
        const existing = await tx
          .select()
          .from(committeeMemberships)
          .where(eq(committeeMemberships.activeKey, activeKey))
          .limit(1)
          .for("update");
        if (existing[0]) {
          if (
            existing[0].memberRole === input.memberRole &&
            existing[0].grantedByUserId === ctx.user.id
          )
            return { membershipId: existing[0].id };
          throw new TRPCError({
            code: "CONFLICT",
            message: "للحساب عضوية سارية في هذه اللجنة؛ أنهها أولًا ثم امنح الجديدة.",
          });
        }
        let membershipId: number;
        try {
          const created = await tx.insert(committeeMemberships).values({
            committeeId: input.committeeId,
            userId: input.userId,
            memberRole: input.memberRole,
            effectiveFrom,
            effectiveTo: null,
            grantedByUserId: ctx.user.id,
            grantedAt: now,
            activeKey,
          });
          membershipId = Number(created[0].insertId);
        } catch (error) {
          if (isDuplicateKey(error))
            throw new TRPCError({
              code: "CONFLICT",
              message: "مُنحت عضوية لهذا الحساب في اللحظة نفسها. حدّث الصفحة.",
            });
          throw error;
        }
        const audit = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "committee_membership_granted",
          entityType: "committee_membership",
          entityId: membershipId,
          message: "مُنحت عضوية في اللجنة.",
          metadata: {
            committeeId: input.committeeId,
            userId: input.userId,
            memberRole: input.memberRole,
            effectiveFrom: effectiveFrom.toISOString(),
            ...(rule10.used.length ? { sodException: rule10.used } : {}),
          },
        });
        await notifyGovernance(
          tx,
          Number(audit[0].insertId),
          ctx.user.id,
          "committee_membership_changed",
          now
        );
        await recordSodExceptions(tx, {
          keys: rule10.used,
          actorUserId: ctx.user.id,
          entityType: "committee_membership",
          entityId: membershipId,
          targetUserId: input.userId,
          now,
        });
        return { membershipId };
      });
    }),

  /**
   * إنهاء عضوية (القاعدة 10، action: "end"): effectiveTo >= الآن، ولا ينهيها صاحبها ولا من يدير جولات اللجنة نفسها. لا يمس جولة فُتحت قبل
   * effectiveTo (الأهلية من memberSnapshot). الكتابة مرة واحدة بشرط activeKey IS NOT NULL، وتكرار الإنهاء نفسه لا يكتب شيئًا.
   */
  end: permissionProcedure("committee.membership.manage")
    // effectiveTo اختياري: غيابه إنهاء فوري بوقت الخادم نفسه (ثانية كاملة)، فلا هامش شبكة تبقى فيه العضوية سارية
    // وتدخل لقطة جولة تُفتح خلاله. والنافذة نصف مفتوحة [من، إلى)، فالعضوية غير سارية من تلك الثانية.
    .input(
      z.object({
        membershipId: z.number().int().positive(),
        effectiveTo: z.coerce.date().optional(),
        reason: reasonInput(5, 255, "اكتب سبب إنهاء العضوية."),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const now = wholeSeconds(new Date());
      const effectiveTo = input.effectiveTo
        ? new Date(Math.ceil(input.effectiveTo.getTime() / 1000) * 1000)
        : now;
      if (effectiveTo.getTime() < now.getTime())
        throw new TRPCError({ code: "BAD_REQUEST", message: "تاريخ نهاية العضوية لا يسبق الآن." });
      return db.transaction(async tx => {
        const rows = await tx
          .select()
          .from(committeeMemberships)
          .where(eq(committeeMemberships.id, input.membershipId))
          .limit(1)
          .for("update");
        const membership = rows[0];
        if (!membership) throw notFound("العضوية غير موجودة.");
        if (membership.activeKey === null) {
          if (membership.endedByUserId === ctx.user.id && membership.endReason === input.reason)
            return { ok: true as const };
          throw new TRPCError({ code: "BAD_REQUEST", message: "أُنهيت هذه العضوية من قبل." });
        }
        if (membership.effectiveTo && membership.effectiveTo.getTime() <= now.getTime())
          throw new TRPCError({ code: "BAD_REQUEST", message: "انتهت هذه العضوية من قبل." });
        const chairs = (await activeCommitteeMemberships(tx, membership.committeeId, now))
          .filter(item => item.memberRole === "chair")
          .map(item => item.userId);
        const managed =
          chairs.includes(ctx.user.id) && hasPermission(ctx.user, "committee.session.manage");
        // الاحتياطي (committee_membership_single_manager): المرشح المستقل لا يرأس جولات هذه اللجنة؛ وإنهاء المرء عضويته بنفسه صلب.
        const rule10 = await sodWithFallback(tx, {
          actorUserId: ctx.user.id,
          allowed: ["committee_membership_single_manager"],
          check: (userId, scope) =>
            membershipGrantError(
              userId,
              {
                memberUserId: membership.userId,
                roleGrantedByUserId: null,
                managesSessionsInCommittee:
                  userId === ctx.user.id ? managed : chairs.includes(userId),
                action: "end",
              },
              scope
            ),
        });
        if (rule10.error) throw forbidden(rule10.error);
        const finalTo =
          membership.effectiveFrom.getTime() > effectiveTo.getTime()
            ? membership.effectiveFrom
            : effectiveTo;
        const updated = await tx
          .update(committeeMemberships)
          .set({
            effectiveTo: finalTo,
            endedByUserId: ctx.user.id,
            endReason: input.reason,
            activeKey: null,
          })
          .where(
            and(
              eq(committeeMemberships.id, membership.id),
              isNotNull(committeeMemberships.activeKey)
            )
          );
        if ((updated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "تغيّرت العضوية أثناء الإنهاء. حدّث الصفحة.",
          });
        const audit = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "committee_membership_ended",
          entityType: "committee_membership",
          entityId: membership.id,
          message: "أُنهيت عضوية في اللجنة.",
          metadata: {
            committeeId: membership.committeeId,
            userId: membership.userId,
            effectiveTo: finalTo.toISOString(),
            reason: input.reason,
            ...(rule10.used.length ? { sodException: rule10.used } : {}),
          },
        });
        await notifyGovernance(
          tx,
          Number(audit[0].insertId),
          ctx.user.id,
          "committee_membership_changed",
          now
        );
        await recordSodExceptions(tx, {
          keys: rule10.used,
          actorUserId: ctx.user.id,
          entityType: "committee_membership",
          entityId: membership.id,
          targetUserId: membership.userId,
          now,
        });
        return { ok: true as const };
      });
    }),
});

// ---------------------------------------------------------------------------------------------
// الموجّه
// ---------------------------------------------------------------------------------------------

const MY_ROUND_TABS = ["awaiting_my_vote", "open", "closed"] as const;

export const committeeRouter = router({
  /**
   * جولاتي: الجولات التي الفاعل في memberSnapshot لها فقط، عدا طلبات هو طرف فيها. «بانتظار صوتي» = مفتوحة، وغير متنحٍّ، وبلا صوت سارٍ.
   * resultCategory بعد الإغلاق فقط. بلا بيانات المتقدم.
   */
  myRounds: permissionProcedure("committee.vote", "committee.session.manage")
    .input(z.object({ tab: z.enum(MY_ROUND_TABS), cursor: z.number().int().positive().optional() }))
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      const userId = ctx.user.id;
      const conditions: SQL[] = [
        sql`JSON_CONTAINS(${deliberationRounds.memberSnapshot}, JSON_OBJECT('userId', ${userId}))`,
        notPartyOf(userId),
      ];
      if (input.tab === "closed")
        conditions.push(inArray(deliberationRounds.status, ["closed", "voided"]));
      else conditions.push(eq(deliberationRounds.status, "open"));
      if (input.tab === "awaiting_my_vote") {
        conditions.push(
          sql`(${deliberationParticipants.recusal} IS NULL OR ${deliberationParticipants.recusal} = 'none')`
        );
        conditions.push(
          sql`NOT EXISTS (SELECT 1 FROM committee_votes cv WHERE cv.roundId = ${deliberationRounds.id} AND cv.voterUserId = ${userId} AND cv.isCastingVote = 0 AND cv.invalidatedAt IS NULL)`
        );
      }
      if (input.cursor) conditions.push(lt(deliberationRounds.id, input.cursor));
      const rows = await db
        .select({
          roundId: deliberationRounds.id,
          applicationId: deliberationRounds.applicationId,
          roundNumber: deliberationRounds.roundNumber,
          status: deliberationRounds.status,
          openedAt: deliberationRounds.openedAt,
          closedAt: deliberationRounds.closedAt,
          resultCategory: deliberationRounds.resultCategory,
          supportTypeName: supportTypes.name,
          packageId: deliberationRounds.packageId,
          contentHash: deliberationPackages.contentHash,
          attendance: deliberationParticipants.attendance,
          recusal: deliberationParticipants.recusal,
        })
        .from(deliberationRounds)
        .innerJoin(
          supportApplications,
          eq(supportApplications.id, deliberationRounds.applicationId)
        )
        .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
        .innerJoin(deliberationPackages, eq(deliberationPackages.id, deliberationRounds.packageId))
        .leftJoin(
          deliberationParticipants,
          and(
            eq(deliberationParticipants.roundId, deliberationRounds.id),
            eq(deliberationParticipants.userId, userId)
          )
        )
        .where(and(...conditions))
        .orderBy(desc(deliberationRounds.id))
        .limit(COMMITTEE_PAGE_SIZE);
      const ids = rows.map(row => row.roundId);
      const voted = ids.length
        ? new Set(
            (
              await db
                .select({ roundId: committeeVotes.roundId })
                .from(committeeVotes)
                .where(
                  and(
                    inArray(committeeVotes.roundId, ids),
                    eq(committeeVotes.voterUserId, userId),
                    eq(committeeVotes.isCastingVote, 0),
                    isNull(committeeVotes.invalidatedAt)
                  )
                )
            ).map(row => row.roundId)
          )
        : new Set<number>();
      return rows.map(row => ({
        roundId: row.roundId,
        applicationId: row.applicationId,
        roundNumber: row.roundNumber,
        status: row.status,
        openedAt: row.openedAt,
        closedAt: row.closedAt,
        supportTypeName: row.supportTypeName,
        packageId: row.packageId,
        contentHashPrefix: row.contentHash.slice(0, CONTENT_HASH_PREFIX_LENGTH),
        me: {
          attendance: row.attendance ?? null,
          recusal: row.recusal ?? null,
          voted: voted.has(row.roundId),
        },
        ...(row.status === "closed" ? { resultCategory: row.resultCategory } : {}),
      }));
    }),

  /** قيد الإعداد: الطلبات في in_preparation بحزمة غير منسوخة، ليفتح منها الرئيس التصويت. dataRevisionMatches يبيّن رفض T14 مسبقًا. */
  preparationQueue: permissionProcedure("committee.session.manage")
    .input(z.object({ cursor: z.number().int().positive().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      const conditions: SQL[] = [
        eq(supportApplications.deliberationStatus, "in_preparation"),
        eq(supportApplications.requestStatus, "submitted"),
        isNull(deliberationPackages.supersededAt),
        notPartyOf(ctx.user.id),
        sql`${deliberationPackages.id} = (SELECT MAX(p2.id) FROM deliberation_packages p2 WHERE p2.applicationId = ${supportApplications.id} AND p2.supersededAt IS NULL)`,
      ];
      if (input?.cursor) conditions.push(lt(supportApplications.id, input.cursor));
      const rows = await db
        .select({
          application: supportApplications,
          supportTypeName: supportTypes.name,
          packageId: deliberationPackages.id,
          contentHash: deliberationPackages.contentHash,
          packageCreatedAt: deliberationPackages.createdAt,
          packageDataRevision: deliberationPackages.dataRevision,
        })
        .from(supportApplications)
        .innerJoin(
          deliberationPackages,
          eq(deliberationPackages.applicationId, supportApplications.id)
        )
        .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
        .where(and(...conditions))
        .orderBy(desc(supportApplications.id))
        .limit(COMMITTEE_PAGE_SIZE);
      return rows
        .filter(row => isStaffReadScope(applicationReadScope(ctx.user, row.application)))
        .map(row => ({
          applicationId: row.application.id,
          referenceCode: row.application.referenceCode,
          supportTypeName: row.supportTypeName,
          packageId: row.packageId,
          contentHashPrefix: row.contentHash.slice(0, CONTENT_HASH_PREFIX_LENGTH),
          packageCreatedAt: row.packageCreatedAt,
          dataRevisionMatches: row.packageDataRevision === row.application.dataRevision,
        }));
    }),

  /**
   * الحزمة المجمّدة للجولة: الفاعل في memberSnapshot وبنطاق موظف، وإلا FORBIDDEN مع صف رفض في سجل الوصول الحساس.
   * الإسقاط بقائمة السماح (committeePackageProjection). me: حضوره وتنحيه وإفصاحه وصوته هو وحده. participants للرئيس المدير وحده،
   * بلا قيمة صوت لأحد. scoreMapped وcastingVoteEnabled من لقطة الجولة لا من النسخة الحالية. كل استدعاء صف في السجل.
   */
  package: permissionProcedure("committee.vote", "committee.session.manage")
    .input(z.object({ roundId: roundIdInput }))
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      const round = await loadRound(db, input.roundId);
      if (!round) throw notFound("الجولة غير موجودة.");
      const app = await loadApp(db, round.applicationId);
      const scope = applicationReadScope(ctx.user, app);
      const entry = snapshotEntryFor(round, ctx.user.id);
      const log = (allowed: boolean) =>
        logSensitiveAccess(db, {
          userId: ctx.user.id,
          applicationId: app.id,
          resource: "package",
          resourceId: round.packageId,
          roundId: round.id,
          scope: scope ?? "none",
          allowed,
        });
      if (!isStaffReadScope(scope) || !entry) {
        await log(false);
        throw entry ? forbidden() : stopError("not_round_member");
      }
      const pkg = await loadPackage(db, round.packageId);
      if (!pkg) throw notFound("ملف العرض غير موجود.");
      // outputs لتصنيف الإيجار والمبلغ الجدولي بملاحظاته، تُقرأ منه وحده بقائمة السماح في packageView.
      const evaluation =
        (
          await db
            .select({
              outcome: applicationEvaluations.outcome,
              totalScore: applicationEvaluations.totalScore,
              presentationGate: applicationEvaluations.presentationGate,
              outputs: applicationEvaluations.outputs,
            })
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.id, pkg.evaluationId))
            .limit(1)
        )[0] ?? null;
      const policy = roundVotePolicy(round);
      const [participant, myVote] = await Promise.all([
        participantOf(db, round.id, ctx.user.id),
        activeVoteOf(db, round.id, ctx.user.id),
      ]);
      const now = new Date();
      const managerError = hasPermission(ctx.user, "committee.session.manage")
        ? await sessionManagerReason(db, ctx.user.id, app, round.committeeId, now, round.id)
        : { stop: "not_session_manager" as const, message: "ليس مدير جولة" };
      let participants:
        | Array<{
            userId: number;
            name: string;
            memberRole: CommitteeMemberRole;
            attendance: string | null;
            recusal: string | null;
            disclosed: boolean;
            voted: boolean;
          }>
        | undefined;
      if (managerError === null) {
        const snapshot = memberSnapshotOf(round);
        const ids = snapshot.map(item => item.userId);
        const [rows, names, votes] = await Promise.all([
          db
            .select()
            .from(deliberationParticipants)
            .where(eq(deliberationParticipants.roundId, round.id)),
          ids.length
            ? db
                .select({ id: users.id, name: users.name })
                .from(users)
                .where(inArray(users.id, ids))
            : Promise.resolve([] as Array<{ id: number; name: string | null }>),
          db
            .select({ voterUserId: committeeVotes.voterUserId })
            .from(committeeVotes)
            .where(
              and(
                eq(committeeVotes.roundId, round.id),
                eq(committeeVotes.isCastingVote, 0),
                isNull(committeeVotes.invalidatedAt)
              )
            ),
        ]);
        const byUser = new Map(rows.map(row => [row.userId, row]));
        const nameOf = new Map(names.map(row => [row.id, row.name ?? ""]));
        const voters = new Set(votes.map(row => row.voterUserId));
        participants = snapshot.map(item => ({
          userId: item.userId,
          name: nameOf.get(item.userId) ?? "",
          memberRole: item.memberRole,
          attendance: byUser.get(item.userId)?.attendance ?? null,
          recusal: byUser.get(item.userId)?.recusal ?? null,
          disclosed: Boolean(byUser.get(item.userId)?.disclosedAt),
          voted: voters.has(item.userId),
        }));
      }
      // حال قرار البنود لمدير الجولة وحده (كالمشاركين)، ولحزمة فيها بنود فقط.
      const itemDecision =
        managerError === null ? await itemDecisionView(db, app, round, pkg) : undefined;
      await log(true);
      const closed = round.status === "closed";
      return {
        round: {
          id: round.id,
          applicationId: round.applicationId,
          roundNumber: round.roundNumber,
          status: round.status,
          councilSize: round.councilSize,
          openedAt: round.openedAt,
          closedAt: round.closedAt,
          ...(closed ? { resultCategory: round.resultCategory, outcome: round.outcome } : {}),
          scoreMapped: isScoreMappedPolicy(policy),
          castingVoteEnabled: policy.chairCastingVote === true,
        },
        package: committeePackageProjection(pkg, evaluation),
        me: {
          memberRole: entry.memberRole,
          attendance: participant?.attendance ?? null,
          recusal: participant?.recusal ?? null,
          disclosedAt: participant?.disclosedAt ?? null,
          myVote: myVote ? { value: myVote.value as VoteValue, castAt: myVote.castAt } : null,
        },
        ...(participants ? { participants } : {}),
        ...(itemDecision ? { itemDecision } : {}),
      };
    }),

  /**
   * معاينة النتيجة المحتسبة قبل الإغلاق: القاعدة 12، والجولة مفتوحة، وحدث tally_previewed. كاتب لأنه يسجّل.
   * - ما دام التصويت غير مكتمل أو النصاب ناقصًا (incomplete وquorum_not_met، ولا يتوقفان على القيم) تُخفى أعداد القيم
   *   (approve/reject/abstain = 0 وvotesHidden = true) ويظهر التقدّم وحده (votedCount والنصاب والمقام)، فلا تُستنتج قيمة صوت بمعاينة بعد كل صوت.
   * - حين تُكشف الأعداد يُسجَّل countsRevealed = true وstateKey (roundStateKey: الحضور والتنحي ومعرّفات الأصوات بلا قيمها)، فيُقفل
   *   صوت المعاين (T15) وكل تغيير حضور منه (recordAttendance) في هذه الجولة. صوت الترجيح T17 غير مقفل لأنه يحسم التعادل الذي رآه.
   * - الكشف مرة لكل حالة تصويت. إعادة المعاينة بالحالة نفسها تعرض الأعداد نفسها، وبعد تغيّر صوت أو حضور أو تنحٍّ تُرفض
   *   المعاينة الكاشفة (PREVIEW_LOCK_STOP) فلا يعطي فرق معاينتين قيمة صوت بعينه، والنتيجة تظهر بالإغلاق. والمخفية تبقى مسموحة.
   * - الأعداد الإجمالية المكشوفة أول مرة هي «النتيجة المحتسبة»، وقد تدل في لجنة صغيرة (إجماع مثلًا) على قيم الأصوات كما يدل
   *   عليها الإغلاق نفسه. الممنوع عرض صوت فرد بعينه، وتغيير النتيجة بعد رؤيتها، وكلاهما مقفل هنا.
   */
  tallyPreview: permissionProcedure("committee.session.manage")
    .input(z.object({ roundId: roundIdInput }))
    .mutation(async ({ ctx, input }) => {
      const { db, round } = await roundForUser(ctx.user, input.roundId, { member: false });
      return db.transaction(async tx => {
        const locked = await lockApplication(tx, round.applicationId);
        const current = await loadRoundForUpdate(tx, round.id);
        if (!current) throw notFound("الجولة غير موجودة.");
        const now = new Date();
        const manager = await sessionManagerReason(
          tx,
          ctx.user.id,
          locked,
          current.committeeId,
          now,
          current.id
        );
        if (manager) throw stopError(manager.stop, manager.message);
        if (current.status !== "open") throw stopError("round_not_open");
        await recuseLateCaseworkers(tx, current, locked, ctx.user.id, now);
        const result = await roundTally(tx, current);
        const votesHidden = CLOSE_WITHOUT_RESULT.includes(result.category);
        const votedCount = result.approveCount + result.rejectCount + result.abstainCount;
        const stateKey = votesHidden ? null : await roundStateKey(tx, current.id, ctx.user.id);
        if (stateKey) {
          const prior = await lastRevealedPreview(tx, current.id, ctx.user.id);
          if (prior && prior.stateKey !== stateKey)
            throw stopError(PREVIEW_LOCK_STOP, PREVIEW_DIFF_MESSAGE);
        }
        await appendRoundEvent(tx, {
          roundId: current.id,
          actorUserId: ctx.user.id,
          kind: "tally_previewed",
          detail: {
            category: result.category,
            eligibleVoterCount: result.eligibleVoterCount,
            presentCount: result.presentCount,
            votedCount,
            countsRevealed: !votesHidden,
            ...(stateKey ? { stateKey } : {}),
          },
        });
        const summary = tallySummary(result);
        return {
          ...summary,
          ...(votesHidden ? { approveCount: 0, rejectCount: 0, abstainCount: 0 } : {}),
          votedCount,
          votesHidden,
          closeWithoutResultAllowed: votesHidden,
        };
      });
    }),

  /** T14 فتح التصويت على حزمة مجمّدة. الحزمة تُحمَّل في الخادم ويطابق طلبها applicationId المدخل (IDOR). */
  openRound: permissionProcedure("committee.session.manage")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        packageId: z.number().int().positive(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const pkg = await loadPackage(db, input.packageId);
      if (!pkg) throw notFound("ملف العرض غير موجود.");
      if (pkg.applicationId !== input.applicationId) throw forbidden();
      staffScopeOf(ctx.user, await loadApp(db, pkg.applicationId));
      const results = await runTransitions(ctx, {
        applicationId: pkg.applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [step("open_voting", { packageId: pkg.id }, openVotingHandler)],
      });
      const opened = lastResult<"open_voting">(results);
      return { ...opened.result, axes: opened.axesAfter };
    }),

  /**
   * الحضور: لغيره committee.session.manage بالقاعدة 12، ولنفسه committee.vote بقيمة present فقط. الفاعل والهدف في اللقطة
   * ولا يُغيَّر حضور من له صوت سارٍ إلى غير present، ويُرفض بعد الإغلاق. كل تغيير حدث attendance_set، والقيمة نفسها لا تكتب شيئًا.
   * من كشفت له المعاينة الأعداد في الجولة لا يغيّر بعدها حضور أحد ولا حضوره (PREVIEW_LOCK_STOP)، فلا يغيّر D بعد رؤية النتيجة.
   * العضو الذي لم يعاين يسجّل حضوره بنفسه كما هو.
   */
  recordAttendance: permissionProcedure("committee.session.manage", "committee.vote")
    .input(
      z.object({
        roundId: roundIdInput,
        userId: z.number().int().positive(),
        attendance: z.enum(["present", "excused", "absent"]),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (workflowFrozen()) throw stopError("workflow_frozen");
      const { db, round } = await roundForUser(ctx.user, input.roundId, { member: true });
      return db.transaction(async tx => {
        const locked = await lockApplication(tx, round.applicationId);
        const current = await loadRoundForUpdate(tx, round.id);
        if (!current) throw notFound("الجولة غير موجودة.");
        if (current.status !== "open") throw stopError("round_not_open");
        if (!snapshotEntryFor(current, ctx.user.id) || !snapshotEntryFor(current, input.userId))
          throw stopError("not_round_member");
        const now = wholeSeconds(new Date());
        const self = input.userId === ctx.user.id;
        const managerReason = hasPermission(ctx.user, "committee.session.manage")
          ? await sessionManagerReason(
              tx,
              ctx.user.id,
              locked,
              current.committeeId,
              now,
              current.id
            )
          : { stop: "not_session_manager" as const, message: "ليس مدير جولة" };
        if (!self && managerReason)
          throw stopError(
            managerReason.stop,
            hasPermission(ctx.user, "committee.session.manage")
              ? managerReason.message
              : "تسجيل حضور غيرك لمدير الجولة وحده."
          );
        if (
          self &&
          managerReason &&
          (input.attendance !== "present" || !hasPermission(ctx.user, "committee.vote"))
        )
          throw stopError(
            "not_session_manager",
            "تسجّل حضورك بنفسك بقيمة «حاضر» فقط؛ الغياب والاعتذار يسجلهما مدير الجولة."
          );
        const participant = await participantOf(tx, current.id, input.userId);
        const previous = participant?.attendance ?? null;
        if (previous === input.attendance)
          return { userId: input.userId, attendance: input.attendance };
        if (await hasRevealedPreview(tx, current.id, ctx.user.id))
          throw stopError(PREVIEW_LOCK_STOP, PREVIEW_ATTENDANCE_LOCK_MESSAGE);
        if (input.attendance !== "present" && (await activeVoteOf(tx, current.id, input.userId)))
          throw stopError("attendance_locked_by_vote");
        if (participant)
          await tx
            .update(deliberationParticipants)
            .set({
              attendance: input.attendance,
              attendanceRecordedByUserId: ctx.user.id,
              attendanceRecordedAt: now,
            })
            .where(eq(deliberationParticipants.id, participant.id));
        else
          await tx.insert(deliberationParticipants).values({
            roundId: current.id,
            userId: input.userId,
            attendance: input.attendance,
            attendanceRecordedByUserId: ctx.user.id,
            attendanceRecordedAt: now,
          });
        await appendRoundEvent(tx, {
          roundId: current.id,
          actorUserId: ctx.user.id,
          subjectUserId: input.userId,
          kind: "attendance_set",
          detail: { attendance: input.attendance, previous },
          now,
        });
        return { userId: input.userId, attendance: input.attendance };
      });
    }),

  /**
   * الإفصاح عن تعارض المصالح: مرة واحدة لكل (جولة، عضو)، والتنحي لا يُرفع. التعارض إلزامي السبب ويجعل recusal = declared (والتلقائي
   * يبقى auto)، ويبطل صوتًا ساريًا بـ recused_after_vote. تكرار المدخل نفسه يعيد النتيجة بلا كتابة، وغيره disclosure_already_recorded.
   */
  disclose: permissionProcedure("committee.vote")
    .input(
      z
        .object({
          roundId: roundIdInput,
          conflict: z.boolean(),
          reason: z.string().trim().max(500).optional(),
          idempotencyKey: idempotencyKeyInput,
        })
        .superRefine((value, issue) => {
          if (value.conflict && (value.reason?.length ?? 0) < 5)
            issue.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["reason"],
              message: "اكتب سبب التعارض (خمسة أحرف على الأقل).",
            });
        })
    )
    .mutation(async ({ ctx, input }) => {
      if (workflowFrozen()) throw stopError("workflow_frozen");
      const { db, round } = await roundForUser(ctx.user, input.roundId, { member: true });
      return db.transaction(async tx => {
        await lockApplication(tx, round.applicationId);
        const current = await loadRoundForUpdate(tx, round.id);
        if (!current) throw notFound("الجولة غير موجودة.");
        if (current.status !== "open") throw stopError("round_not_open");
        if (!snapshotEntryFor(current, ctx.user.id)) throw stopError("not_round_member");
        const now = wholeSeconds(new Date());
        const reason = input.conflict ? input.reason!.trim() : null;
        const participant = await participantOf(tx, current.id, ctx.user.id);
        if (participant?.disclosedAt) {
          const same = (participant.disclosureReason ?? null) === reason;
          if (same) return { recusal: participant.recusal ?? "none" };
          throw stopError("disclosure_already_recorded");
        }
        const recusal =
          participant?.recusal === "auto"
            ? ("auto" as const)
            : input.conflict
              ? ("declared" as const)
              : ("none" as const);
        if (participant) {
          const updated = await tx
            .update(deliberationParticipants)
            .set({ recusal, disclosureReason: reason, disclosedAt: now })
            .where(
              and(
                eq(deliberationParticipants.id, participant.id),
                isNull(deliberationParticipants.disclosedAt)
              )
            );
          if ((updated as unknown as Array<{ affectedRows: number }>)[0].affectedRows !== 1)
            throw stopError("disclosure_already_recorded");
        } else {
          await tx.insert(deliberationParticipants).values({
            roundId: current.id,
            userId: ctx.user.id,
            recusal,
            disclosureReason: reason,
            disclosedAt: now,
          });
        }
        await appendRoundEvent(tx, {
          roundId: current.id,
          actorUserId: ctx.user.id,
          subjectUserId: ctx.user.id,
          kind: "disclosed",
          detail: { conflict: input.conflict, recusal },
          now,
        });
        if (isRecusedValue(recusal)) {
          const vote = await activeVoteOf(tx, current.id, ctx.user.id);
          if (vote) {
            await tx
              .update(committeeVotes)
              .set({
                invalidatedAt: now,
                invalidationReason: "recused_after_vote",
                activeKey: null,
              })
              .where(and(eq(committeeVotes.id, vote.id), isNull(committeeVotes.invalidatedAt)));
            await appendRoundEvent(tx, {
              roundId: current.id,
              actorUserId: ctx.user.id,
              subjectUserId: ctx.user.id,
              kind: "vote_invalidated",
              detail: { voteId: vote.id, reason: "recused_after_vote" },
              now,
            });
          }
        }
        return { recusal };
      });
    }),

  /** T15 تسجيل الصوت أو تغييره حتى الإغلاق. القيمة لا تدخل بصمة المدخل (voteSeal). */
  castVote: permissionProcedure("committee.vote")
    .input(
      z.object({
        roundId: roundIdInput,
        packageId: z.number().int().positive(),
        value: z.enum(VOTE_VALUES),
        reason: z.string().trim().max(1000).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { db, round } = await roundForUser(ctx.user, input.roundId, { member: true });
      const reason = input.reason?.length ? input.reason : null;
      const seal = voteSeal({
        idempotencyKey: input.idempotencyKey,
        roundId: round.id,
        packageId: input.packageId,
        value: input.value,
        reason,
      });
      const results = await runTransitions(ctx, {
        applicationId: round.applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "cast_vote",
            { roundId: round.id, packageId: input.packageId, voteSeal: seal },
            castVoteHandler({ value: input.value, reason })
          ),
        ],
      });
      const cast = lastResult<"cast_vote">(results);
      if (cast.result) return { voteId: cast.result.voteId };
      const existing = await activeVoteOf(db, round.id, ctx.user.id);
      if (!existing) throw stopError("state_conflict");
      return { voteId: existing.id };
    }),

  /** T17 صوت الترجيح، ويغلق الجولة بالفئة بعده. */
  castTiebreak: permissionProcedure("committee.session.manage")
    .input(
      z.object({
        roundId: roundIdInput,
        value: z.enum(["approve", "reject"]),
        reason: reasonInput(5, 1000, "اكتب سبب صوت الترجيح."),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { round } = await roundForUser(ctx.user, input.roundId, { member: true });
      const results = await runTransitions(ctx, {
        applicationId: round.applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "cast_tiebreak",
            { roundId: round.id, value: input.value, reason: input.reason },
            castTiebreakHandler
          ),
        ],
      });
      return { category: lastResult<"cast_tiebreak">(results).result.category };
    }),

  /** T16 إغلاق الجولة بالنتيجة المحتسبة في الخادم، أو دون نتيجة لـ incomplete وquorum_not_met وحدهما. */
  closeRound: permissionProcedure("committee.session.manage")
    .input(
      z.object({
        roundId: roundIdInput,
        closeWithoutResultReason: z
          .string()
          .trim()
          .min(5, "اكتب سبب الإغلاق دون نتيجة.")
          .max(1000)
          .optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { round } = await roundForUser(ctx.user, input.roundId, { member: false });
      const results = await runTransitions(ctx, {
        applicationId: round.applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "close_round",
            { roundId: round.id, closeWithoutResultReason: input.closeWithoutResultReason ?? null },
            closeRoundHandler
          ),
        ],
      });
      const closed = lastResult<"close_round">(results);
      return { ...closed.result, axes: closed.axesAfter };
    }),

  /** T19 الإعادة للدراسة (ليست قرارًا، فلا تصويت)، ومعها طلب استكمال committee_return إن لزم. */
  returnToResearch: permissionProcedure("committee.session.manage")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        reason: reasonInput(5, 1000, "اكتب سبب الإعادة للدراسة."),
        completionItems: z.array(completionItemInput).min(1).max(20).optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      staffScopeOf(ctx.user, await loadApp(db, input.applicationId));
      const results = await runTransitions(ctx, {
        applicationId: input.applicationId,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "return_to_research",
            { reason: input.reason, completionItems: input.completionItems ?? null },
            returnToResearchHandler
          ),
        ],
      });
      return { axes: lastResult<"return_to_research">(results).axesAfter };
    }),

  /**
   * قرار البنود: لرئيس جولة القرار الساري بعد إغلاقها decision_ready وقبل T23. تُقرأ الجولة بلا قفل ليُشتق الطلب
   * (IDOR: نطاق موظف عليه)، ثم lockedApplicationWrite المشتركة (2.15): الحارس تحت قفل الطلب (الفحوص 2 إلى 5، والقاعدة 12 غير قابلة
   * للاستثناء)، ثم منع التكرار، ثم الكتابة (الفحوص 6 إلى 11) وحدث items_decided للإضافة فقط، بلا dataRevision ولا أثر على الجولة.
   */
  decideItems: permissionProcedure("committee.session.manage")
    .input(decideItemsInput)
    .mutation(async ({ ctx, input }): Promise<DecideItemsResult> => {
      if (workflowFrozen()) throw stopError("workflow_frozen");
      const db = await requiredDb();
      const round = await loadRound(db, input.roundId);
      if (!round) throw notFound("الجولة غير موجودة.");
      staffScopeOf(ctx.user, await loadApp(db, round.applicationId));
      const now = wholeSeconds(new Date());
      let guarded: DeliberationRound | null = null;
      return lockedApplicationWrite(
        ctx as StaffContext,
        {
          applicationId: round.applicationId,
          permission: "committee.session.manage",
          action: "committee.decideItems",
          input,
          bumpsData: false,
          write: (tx, locked) => writeItemDecisions(tx, locked, guarded!, ctx.user.id, input, now),
        },
        async (tx, locked) => {
          const current = await loadRoundForUpdate(tx, input.roundId);
          if (!current || current.applicationId !== locked.id) throw forbidden();
          if (isApplicationParty(ctx.user.id, locked))
            throw workflowError("FORBIDDEN", ["party_conflict"]);
          const manager = await sessionManagerReason(
            tx,
            ctx.user.id,
            locked,
            current.committeeId,
            now,
            current.id
          );
          if (manager) throw stopError(manager.stop, manager.message);
          const windowError = await itemDecisionWindowError(tx, locked, current);
          if (windowError) throw new TRPCError({ code: "BAD_REQUEST", message: windowError });
          guarded = current;
        }
      );
    }),

  memberships: membershipsRouter,
});
