/**
 * سجل الجولة ومساعدات القراءة.
 * يستوردها موجّه اللجنة (server/routers/committee.ts) ومعالجات T14..T19، وفحوص الدخول (entryChecks.ts)، ومعالج T18 (dataChanged.ts).
 *
 * - deliberation_round_events للإضافة فقط: appendRoundEvent وحدها تكتبه، وترفض detail يحمل قيمة صوت (approve/reject/abstain) أو مفتاحًا
 *   باسم الصوت، فلا يتسرب اتجاه التصويت قبل الإغلاق عبر السجل.
 * - sensitive_access_log للإضافة فقط: logSensitiveAccess (كل committee.package وكل فتح مرفق من نطاق اللجنة، بالسماح أو الرفض).
 * - القراءات تأخذ المعاملة (أو المجمع) من المستدعي ولا تفتح معاملة. أهلية التصويت من memberSnapshot وقت الفتح، لا من العضوية الحالية.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import {
  committeeMemberships,
  committees,
  committeeVotes,
  deliberationPackages,
  deliberationParticipants,
  deliberationRoundEvents,
  deliberationRounds,
  sensitiveAccessLog,
  type DeliberationPackage,
  type DeliberationRound,
} from "../../../drizzle/schema";
import type { DbOrTx } from "../../db";
import {
  COMMITTEE_MEMBER_ROLES,
  MAIN_COMMITTEE_CODE,
  VOTE_VALUES,
  type CommitteeMemberRole,
  type RoundEventKind,
  type RoundMemberSnapshotEntry,
  type SensitiveAccessResource,
  type TallyParticipant,
  type VoteValue,
} from "@shared/workflow/deliberation";
import { DEFAULT_VOTE_POLICY, type VotePolicy } from "@shared/workflow/votePolicy";
import type { Tx } from "../../workflow/contract";
import type { CommitteeMembershipRecord } from "../separationOfDuties";

// ── السجل للإضافة فقط ──

/** مفاتيح تدل على قيمة صوت؛ ممنوعة في detail أيًا كانت قيمتها. */
const VOTE_KEYS = new Set(["value", "vote", "votes", "voteValue", "castValue"]);
/** يرمي إن حمل detail قيمة صوت (بأي عمق)، أو مفتاحًا باسم الصوت. خطأ برمجي لا رسالة مستخدم. */
export function assertNoVoteValue(detail: unknown, path = "detail"): void {
  if (typeof detail === "string" && (VOTE_VALUES as readonly string[]).includes(detail))
    throw new Error(`سجل الجولة لا يحمل قيمة صوت (${path}).`);
  if (Array.isArray(detail))
    return detail.forEach((item, index) => assertNoVoteValue(item, `${path}[${index}]`));
  if (detail && typeof detail === "object") {
    for (const [key, value] of Object.entries(detail as Record<string, unknown>)) {
      if (VOTE_KEYS.has(key)) throw new Error(`سجل الجولة لا يحمل قيمة صوت (${path}.${key}).`);
      assertNoVoteValue(value, `${path}.${key}`);
    }
  }
}

/** يضيف حدثًا إلى سجل الجولة (إدراج فقط) ويعيد معرّفه. detail بلا قيمة صوت. */
export async function appendRoundEvent(
  tx: Tx,
  e: {
    roundId: number;
    actorUserId: number | null;
    subjectUserId?: number | null;
    kind: RoundEventKind;
    detail?: Record<string, unknown>;
    now?: Date;
  }
): Promise<number> {
  if (e.detail !== undefined) assertNoVoteValue(e.detail);
  const created = await tx.insert(deliberationRoundEvents).values({
    roundId: e.roundId,
    actorUserId: e.actorUserId,
    subjectUserId: e.subjectUserId ?? null,
    kind: e.kind,
    detail: e.detail ?? null,
    ...(e.now ? { createdAt: e.now } : {}),
  });
  return Number(created[0].insertId);
}

/**
 * هل رأى الفاعل أعداد القيم في معاينة هذه الجولة ؟ حدث tally_previewed بـ countsRevealed = true. من رآها لا يصوّت
 * ولا يغيّر صوته بعدها في الجولة نفسها، فلا يغيّر النتيجة بعد رؤيتها. المعاينة المخفية (التصويت غير مكتمل) لا تكشف قيمة فلا تقفل.
 */
export async function hasRevealedPreview(
  tx: DbOrTx,
  roundId: number,
  userId: number
): Promise<boolean> {
  return (await lastRevealedPreview(tx, roundId, userId)) !== null;
}

/**
 * آخر معاينة كشفت الأعداد للفاعل في الجولة، ومعها stateKey حالة التصويت وقتها (null لحدث قديم بلا مفتاح، فيُعامل كحالة مختلفة).
 * تقارن tallyPreview المفتاح بالحالة الحالية: الحالة نفسها تُعرض أعدادها، والمختلفة لا تُكشف لئلا يُستنتج الفرق صوتًا بعينه.
 */
export async function lastRevealedPreview(
  tx: DbOrTx,
  roundId: number,
  userId: number
): Promise<{ stateKey: string | null } | null> {
  const rows = await tx
    .select({ detail: deliberationRoundEvents.detail })
    .from(deliberationRoundEvents)
    .where(
      and(
        eq(deliberationRoundEvents.roundId, roundId),
        eq(deliberationRoundEvents.actorUserId, userId),
        eq(deliberationRoundEvents.kind, "tally_previewed")
      )
    )
    .orderBy(desc(deliberationRoundEvents.id));
  const revealed = rows.find(
    row => (row.detail as { countsRevealed?: unknown } | null)?.countsRevealed !== false
  );
  if (!revealed) return null;
  const stateKey = (revealed.detail as { stateKey?: unknown } | null)?.stateKey;
  return { stateKey: typeof stateKey === "string" ? stateKey : null };
}

/**
 * مفتاح حالة التصويت في الجولة: sha256 لحضور كل مشارك وتنحيه، ومعرّفات الأصوات السارية (لا قيمها)، وصوت الترجيح إلا ما سجّله
 * exceptCastingBy (صاحب المعاينة يعرف ترجيحه). أي صوت جديد أو معدّل أو مبطل، أو حضور أو تنحٍّ متغيّر، يغيّر المفتاح. لا يحمل قيمة صوت.
 */
export async function roundStateKey(
  tx: DbOrTx,
  roundId: number,
  exceptCastingBy?: number
): Promise<string> {
  const [participants, votes] = await Promise.all([
    tx
      .select({
        userId: deliberationParticipants.userId,
        attendance: deliberationParticipants.attendance,
        recusal: deliberationParticipants.recusal,
      })
      .from(deliberationParticipants)
      .where(eq(deliberationParticipants.roundId, roundId)),
    tx
      .select({
        id: committeeVotes.id,
        voterUserId: committeeVotes.voterUserId,
        isCastingVote: committeeVotes.isCastingVote,
      })
      .from(committeeVotes)
      .where(and(eq(committeeVotes.roundId, roundId), isNull(committeeVotes.invalidatedAt))),
  ]);
  const parts = [
    ...participants.map(row => `p:${row.userId}:${row.attendance ?? "-"}:${row.recusal ?? "-"}`),
    ...votes
      .filter(row => !(row.isCastingVote === 1 && row.voterUserId === exceptCastingBy))
      .map(row => `v:${row.voterUserId}:${row.isCastingVote}:${row.id}`),
  ].sort();
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

/** صف في سجل الوصول الحساس (إدراج فقط). scope = نطاق القراءة وقت الوصول، أو "none". */
export async function logSensitiveAccess(
  tx: DbOrTx,
  e: {
    userId: number;
    applicationId: number;
    resource: SensitiveAccessResource;
    resourceId?: number | null;
    roundId?: number | null;
    scope: string;
    allowed: boolean;
  }
): Promise<void> {
  await tx.insert(sensitiveAccessLog).values({
    userId: e.userId,
    applicationId: e.applicationId,
    resource: e.resource,
    resourceId: e.resourceId ?? null,
    roundId: e.roundId ?? null,
    scope: e.scope.slice(0, 32),
    allowed: e.allowed ? 1 : 0,
  });
}

// ── الجولات والحزم ──

export async function loadRound(tx: Tx, roundId: number): Promise<DeliberationRound | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.id, roundId))
    .limit(1);
  return rows[0] ?? null;
}
/** الجولة بقفل الصف (FOR UPDATE)، بعد قفل الطلب دائمًا (ترتيب القفل نفسه في كل مسار، فلا جمود). */
export async function loadRoundForUpdate(
  tx: Tx,
  roundId: number
): Promise<DeliberationRound | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.id, roundId))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}
/** الجولة المفتوحة للطلب بقيد openKey = '{applicationId}' (لا جولتان مفتوحتان لطلب واحد). */
export async function openRoundFor(
  tx: Tx,
  applicationId: number
): Promise<DeliberationRound | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.openKey, String(applicationId)))
    .limit(1);
  return rows[0] ?? null;
}
/** أحدث جولة للطلب برقمها، بأي حالة. */
export async function latestRound(
  tx: Tx,
  applicationId: number
): Promise<DeliberationRound | null> {
  const rows = await tx
    .select()
    .from(deliberationRounds)
    .where(eq(deliberationRounds.applicationId, applicationId))
    .orderBy(desc(deliberationRounds.roundNumber))
    .limit(1);
  return rows[0] ?? null;
}
export async function latestClosedRound(
  tx: Tx,
  applicationId: number
): Promise<DeliberationRound | null> {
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
/** رقم الجولة التالية للطلب. */
export async function nextRoundNumber(tx: Tx, applicationId: number): Promise<number> {
  return ((await latestRound(tx, applicationId))?.roundNumber ?? 0) + 1;
}
export async function loadPackage(tx: Tx, packageId: number): Promise<DeliberationPackage | null> {
  const rows = await tx
    .select()
    .from(deliberationPackages)
    .where(eq(deliberationPackages.id, packageId))
    .limit(1);
  return rows[0] ?? null;
}
/** أحدث حزمة غير منسوخة للطلب (بالمعرّف)، أو null. */
export async function latestPackage(
  tx: Tx,
  applicationId: number
): Promise<DeliberationPackage | null> {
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

// ── اللجان والعضويات ──

const MEMBER_ROLES: readonly string[] = COMMITTEE_MEMBER_ROLES;
/** لقطة الأعضاء كما حُفظت عند الفتح (مدخل غير موثوق من JSON: يُصفّى). */
export function memberSnapshotOf(
  round: Pick<DeliberationRound, "memberSnapshot">
): RoundMemberSnapshotEntry[] {
  const raw = Array.isArray(round.memberSnapshot) ? (round.memberSnapshot as unknown[]) : [];
  return raw.filter(
    (item): item is RoundMemberSnapshotEntry =>
      Boolean(item) &&
      typeof (item as RoundMemberSnapshotEntry).userId === "number" &&
      MEMBER_ROLES.includes((item as RoundMemberSnapshotEntry).memberRole)
  );
}
export const snapshotEntryFor = (
  round: Pick<DeliberationRound, "memberSnapshot">,
  userId: number
): RoundMemberSnapshotEntry | null =>
  memberSnapshotOf(round).find(entry => entry.userId === userId) ?? null;

/** سياسة التصويت المجمّدة في الجولة (votePolicySnapshot)، فوق الافتراضي الآمن لأي حقل غائب. لا تُقرأ من النسخة الحالية. */
export function roundVotePolicy(round: Pick<DeliberationRound, "votePolicySnapshot">): VotePolicy {
  const snapshot =
    round.votePolicySnapshot &&
    typeof round.votePolicySnapshot === "object" &&
    !Array.isArray(round.votePolicySnapshot)
      ? (round.votePolicySnapshot as Partial<VotePolicy>)
      : {};
  return { ...DEFAULT_VOTE_POLICY, ...snapshot };
}

export async function committeeByCode(tx: DbOrTx, code: string) {
  const rows = await tx
    .select()
    .from(committees)
    .where(and(eq(committees.code, code), eq(committees.isActive, 1)))
    .limit(1);
  return rows[0] ?? null;
}
export async function committeeById(tx: DbOrTx, committeeId: number) {
  const rows = await tx.select().from(committees).where(eq(committees.id, committeeId)).limit(1);
  return rows[0] ?? null;
}
/** معرّف اللجنة الرئيسية (committees.code = 'main' التي تدرجها 0018). */
export async function mainCommitteeId(tx: DbOrTx): Promise<number> {
  const rows = await tx
    .select({ id: committees.id })
    .from(committees)
    .where(eq(committees.code, MAIN_COMMITTEE_CODE))
    .limit(1);
  if (!rows[0]) throw new Error("اللجنة الرئيسية (main) غير موجودة؛ طبّق الهجرة 0018.");
  return rows[0].id;
}
/** العضويات السارية في اللجنة لحظة now (نصف مفتوح: effectiveFrom <= now < effectiveTo). */
export async function activeCommitteeMemberships(
  tx: DbOrTx,
  committeeId: number,
  now: Date
): Promise<CommitteeMembershipRecord[]> {
  const rows = await tx
    .select({
      committeeId: committeeMemberships.committeeId,
      userId: committeeMemberships.userId,
      memberRole: committeeMemberships.memberRole,
      effectiveFrom: committeeMemberships.effectiveFrom,
      effectiveTo: committeeMemberships.effectiveTo,
    })
    .from(committeeMemberships)
    .where(
      and(
        eq(committeeMemberships.committeeId, committeeId),
        lte(committeeMemberships.effectiveFrom, now),
        or(isNull(committeeMemberships.effectiveTo), gt(committeeMemberships.effectiveTo, now))
      )
    )
    .orderBy(committeeMemberships.userId, committeeMemberships.id);
  return rows.map(row => ({ ...row, memberRole: row.memberRole as CommitteeMemberRole }));
}
/** لقطة الأعضاء من العضويات السارية: عضو واحد لكل مستخدم (الرئاسة تغلب)، مرتبة بالمعرّف. */
export function snapshotFromMemberships(
  memberships: readonly CommitteeMembershipRecord[]
): RoundMemberSnapshotEntry[] {
  const byUser = new Map<number, CommitteeMemberRole>();
  for (const item of memberships)
    if (byUser.get(item.userId) !== "chair") byUser.set(item.userId, item.memberRole);
  return Array.from(byUser.entries())
    .sort(([a], [b]) => a - b)
    .map(([userId, memberRole]) => ({ userId, memberRole }));
}

// ── المشاركون والأصوات ──

export async function participantOf(tx: Tx, roundId: number, userId: number) {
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
/** الصوت الساري للعضو (أو صوت الترجيح بـ casting = true). */
export async function activeVoteOf(tx: Tx, roundId: number, userId: number, casting = false) {
  const rows = await tx
    .select()
    .from(committeeVotes)
    .where(
      and(
        eq(committeeVotes.roundId, roundId),
        eq(committeeVotes.voterUserId, userId),
        eq(committeeVotes.isCastingVote, casting ? 1 : 0),
        isNull(committeeVotes.invalidatedAt)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}
export async function activeCastingVote(tx: Tx, roundId: number) {
  const rows = await tx
    .select()
    .from(committeeVotes)
    .where(
      and(
        eq(committeeVotes.roundId, roundId),
        eq(committeeVotes.isCastingVote, 1),
        isNull(committeeVotes.invalidatedAt)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}
/** مفتاح الصوت الساري: '{roundId}:{voterUserId}:{isCastingVote}' (قيد committee_votes_active_uq). */
export const voteActiveKey = (roundId: number, voterUserId: number, casting = false) =>
  `${roundId}:${voterUserId}:${casting ? 1 : 0}`;

/** أصحاب الأصوات السارية في الجولة (بلا تكرار، مرتبون). */
export async function roundVoterIds(tx: Tx, roundId: number): Promise<number[]> {
  const rows = await tx
    .selectDistinct({ voterUserId: committeeVotes.voterUserId })
    .from(committeeVotes)
    .where(and(eq(committeeVotes.roundId, roundId), isNull(committeeVotes.invalidatedAt)));
  return rows.map(row => row.voterUserId).sort((a, b) => a - b);
}

/** مدخل tally() لكل عضو في memberSnapshot: الحضور والتنحي من المشاركين، والصوت الساري بلا صوت الترجيح. */
export async function roundParticipants(tx: Tx, roundId: number): Promise<TallyParticipant[]> {
  const round = await loadRound(tx, roundId);
  if (!round) return [];
  const snapshot = memberSnapshotOf(round);
  if (!snapshot.length) return [];
  const ids = snapshot.map(entry => entry.userId);
  const [participants, votes] = await Promise.all([
    tx
      .select({
        userId: deliberationParticipants.userId,
        attendance: deliberationParticipants.attendance,
        recusal: deliberationParticipants.recusal,
      })
      .from(deliberationParticipants)
      .where(
        and(
          eq(deliberationParticipants.roundId, roundId),
          inArray(deliberationParticipants.userId, ids)
        )
      ),
    tx
      .select({ voterUserId: committeeVotes.voterUserId, value: committeeVotes.value })
      .from(committeeVotes)
      .where(
        and(
          eq(committeeVotes.roundId, roundId),
          eq(committeeVotes.isCastingVote, 0),
          isNull(committeeVotes.invalidatedAt),
          inArray(committeeVotes.voterUserId, ids)
        )
      ),
  ]);
  const byUser = new Map(participants.map(row => [row.userId, row]));
  const voteByUser = new Map(votes.map(row => [row.voterUserId, row.value as VoteValue]));
  return snapshot.map(entry => ({
    userId: entry.userId,
    memberRole: entry.memberRole,
    attendance: byUser.get(entry.userId)?.attendance ?? null,
    recusal: byUser.get(entry.userId)?.recusal ?? null,
    vote: voteByUser.get(entry.userId) ?? null,
  }));
}

/** متنحٍّ (معلن أو تلقائي)؟ التنحي لا يُرفع. */
export const isRecusedValue = (recusal: string | null | undefined): boolean =>
  recusal === "declared" || recusal === "auto";

export const OPEN_ROUND_MEMBER_CASEWORK_MESSAGE =
  "أنت عضو في جولة تصويت مفتوحة على هذا الطلب، فلا تدرسه: من درس الطلب لا يصوّت فيه. إن لزمتك دراسته فأفصح بالتعارض في الجولة أولًا فتتنحى عن التصويت، أو يدرسه باحث آخر.";

/**
 * القاعدة 7 من جهة الدراسة: من في memberSnapshot لجولة مفتوحة على الطلب وغير متنحٍّ فيها لا يكتب عمل دراسة عليه (كتّاب casework
 * وبطاقات isCasework)، وإلا صوّت ثم درس فبقي صوته محسوبًا. المتنحي (تلقائيًا لأنه درس، أو بإفصاح) يدرس كما هو. يُستدعى تحت قفل صف الطلب.
 */
export async function openRoundMemberCaseworkError(
  tx: Tx,
  applicationId: number,
  actorUserId: number
): Promise<string | null> {
  const round = await openRoundFor(tx, applicationId);
  if (!round || round.status !== "open" || !snapshotEntryFor(round, actorUserId)) return null;
  const participant = await participantOf(tx, round.id, actorUserId);
  return isRecusedValue(participant?.recusal) ? null : OPEN_ROUND_MEMBER_CASEWORK_MESSAGE;
}
