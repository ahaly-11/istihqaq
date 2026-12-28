/**
 * مستلمو الإشعارات (RECIPIENT_RULE_KEYS في shared/workflow/transitions.ts). resolveRecipients يحوّل مفتاح القاعدة إلى
 * معرّفات مستخدمين، ويطبق فصل الواجبات على كل مستلم موظف: لا يصل إشعار موظف إلى صاحب الطلب ولا إلى من أدخله بالنيابة (القاعدة 1)،
 * ولا إلى الفاعل نفسه، ولا إلى حساب معطل. فلا يصل إشعار إجراء إلى من يُمنع منه.
 * جهة المتقدم: applicant وproxy_submitter وacting_party (الطرف الفاعل وحده) وbeneficiary_if_proxy_actor (صاحب الطلب حين يكون الفاعل مدخله)،
 * بحساب نشط، والمدخل بالنيابة بصفته الحالية.
 * مستلمو الجولة والمقترح: الجولة المرجعية = أحدث جولة للطلب برقمها (المفتوحة إن وُجدت، لأن الجولة المفتوحة أحدثها دائمًا
 * وإلا التي أُغلقت أو أُلغيت للتو في T16 وT17 وT18). round_members = أعضاء memberSnapshot عدا المتنحين تلقائيًا (T14)
 * وround_chair = الرؤساء في اللقطة، وround_voters = أصحاب الأصوات في الجولة (وإن أُبطلت بإلغاء الحزمة). وproposer_or_chair = منشئ
 * أحدث اقتراح أُعيد أو رُفض، وإلا رؤساء اللجنة (T26).
 * مستلمو الاعتراض: appeal_reviewers = حاملو appeal.review النشطون الذين لا تمنعهم القاعدة 8 من مراجعة الاعتراض المفتوح
 * للطلب (T27)، بسياق appealReviewerContextFor نفسه الذي يفحصه SOD_CHECKS.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  applicationBenefitProposals,
  committeeVotes,
  deliberationParticipants,
  deliberationRounds,
  userRoles,
  users,
} from "../../drizzle/schema";
import {
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  type Permission,
  type StaffRole,
} from "@shared/permissions";
import { isApplicantSideRecipient, type RecipientRuleKey } from "@shared/workflow/transitions";
import type { Tx } from "./contract";
import { eligibleAppealReviewers, openAppealOf } from "./appealReviewer";
import { loadCaseworkActors } from "./entryChecks";

export type RecipientApplication = {
  id: number;
  applicantUserId: number;
  submittedByUserId: number | null;
  assignedCaseWorkerId: number | null;
};
export type RecipientContext = { tx: Tx; app: RecipientApplication; actorUserId: number | null };

/** أدوار الموظفين التي تمنح الصلاحية. */
export const staffRolesWith = (permission: Permission): StaffRole[] =>
  STAFF_ROLES.filter(role => ROLE_PERMISSIONS[role].includes(permission));

/** هل يجوز إشعار هذا الموظف بإجراء على الطلب؟ ليس طرفًا (القاعدة 1) وليس الفاعل نفسه. */
export function staffRecipientAllowed(
  userId: number,
  app: RecipientApplication,
  actorUserId: number | null
): boolean {
  if (userId === app.applicantUserId) return false;
  if (app.submittedByUserId !== null && userId === app.submittedByUserId) return false;
  if (actorUserId !== null && userId === actorUserId) return false;
  return true;
}

/** موظفون نشطون يحملون أحد الأدوار. */
async function activeStaffWithRoles(tx: Tx, roles: readonly StaffRole[]): Promise<number[]> {
  if (!roles.length) return [];
  const rows = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(inArray(userRoles.role, [...roles]), eq(users.role, "staff"), isNull(users.disabledAt))
    );
  return rows.map(row => row.id).sort((a, b) => a - b);
}

async function activeStaffSubset(
  tx: Tx,
  ids: readonly number[],
  roles: readonly StaffRole[]
): Promise<number[]> {
  if (!ids.length) return [];
  const rows = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(users.id, [...ids]),
        inArray(userRoles.role, [...roles]),
        eq(users.role, "staff"),
        isNull(users.disabledAt)
      )
    );
  return rows.map(row => row.id);
}

const RESEARCHER_ROLES = staffRolesWith("casework.verify");
/** أدوار من يصوّت في اللجنة (عضو ورئيس). */
const VOTER_ROLES = staffRolesWith("committee.vote");
/** أدوار من يقترح المنفعة. */
const PROPOSER_ROLES = staffRolesWith("benefit.propose");

type RoundSnapshotEntry = { userId: number; memberRole: string };
const snapshotEntries = (value: unknown): RoundSnapshotEntry[] =>
  (Array.isArray(value) ? value : []).filter(
    (item): item is RoundSnapshotEntry =>
      Boolean(item) && typeof (item as RoundSnapshotEntry).userId === "number"
  );

/** الجولة المرجعية لمستلمي الجولة: أحدث جولة للطلب برقمها. */
async function referenceRound(tx: Tx, applicationId: number) {
  const rows = await tx
    .select({ id: deliberationRounds.id, memberSnapshot: deliberationRounds.memberSnapshot })
    .from(deliberationRounds)
    .where(eq(deliberationRounds.applicationId, applicationId))
    .orderBy(desc(deliberationRounds.roundNumber))
    .limit(1);
  return rows[0] ?? null;
}

/** مستلمو الجولة (round_members وround_chair وround_voters) قبل تصفية الأطراف. */
async function roundRecipients(
  tx: Tx,
  applicationId: number,
  rule: "round_members" | "round_chair" | "round_voters"
): Promise<number[]> {
  const round = await referenceRound(tx, applicationId);
  if (!round) return [];
  const snapshot = snapshotEntries(round.memberSnapshot);
  let ids: number[];
  if (rule === "round_members") {
    const autoRecused = await tx
      .select({ userId: deliberationParticipants.userId })
      .from(deliberationParticipants)
      .where(
        and(
          eq(deliberationParticipants.roundId, round.id),
          eq(deliberationParticipants.recusal, "auto")
        )
      );
    const excluded = new Set(autoRecused.map(item => item.userId));
    ids = snapshot.map(item => item.userId).filter(id => !excluded.has(id));
  } else if (rule === "round_chair") {
    ids = snapshot.filter(item => item.memberRole === "chair").map(item => item.userId);
  } else {
    const votes = await tx
      .selectDistinct({ voterUserId: committeeVotes.voterUserId })
      .from(committeeVotes)
      .where(eq(committeeVotes.roundId, round.id));
    ids = votes.map(item => item.voterUserId);
  }
  return activeStaffSubset(tx, Array.from(new Set(ids)), VOTER_ROLES);
}
/** أدوار صفة المدخل بالنيابة (application.read.submitted): بدونها لا يبقى طرفًا يُشعر (partyCapacityOf). */
const PROXY_ROLES = staffRolesWith("application.read.submitted");

/** الحسابات النشطة (غير المعطلة) من هذه المعرّفات. */
async function activeUsers(tx: Tx, ids: readonly number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, [...ids]), isNull(users.disabledAt)));
  return new Set(rows.map(row => row.id));
}

/**
 * جهة المتقدم بعد فحص السلطة الحالية: صاحب الطلب ما دام حسابه نشطًا، والمدخل بالنيابة ما دام نشطًا ويحمل صفته
 * (دور يمنح application.read.submitted)، كما تشترط partyCapacityOf لأي إجراء طرف. فلا يتلقى من سُحب دوره أو عُطّل حسابه إشعارات
 * الطلب (البنود والمواعيد والقرار) ولا رسائلها النصية.
 */
async function applicantSideRecipients(
  rule: RecipientRuleKey,
  context: RecipientContext
): Promise<number[]> {
  const { app, actorUserId, tx } = context;
  const submittedBy =
    app.submittedByUserId !== null && app.submittedByUserId !== app.applicantUserId
      ? app.submittedByUserId
      : null;
  let wanted: number[];
  switch (rule) {
    case "applicant":
      wanted = [app.applicantUserId];
      break;
    case "proxy_submitter":
      wanted = submittedBy !== null ? [submittedBy] : [];
      break;
    case "acting_party":
      wanted =
        actorUserId !== null && (actorUserId === app.applicantUserId || actorUserId === submittedBy)
          ? [actorUserId]
          : [];
      break;
    case "beneficiary_if_proxy_actor":
      wanted =
        actorUserId !== null && submittedBy !== null && actorUserId === submittedBy
          ? [app.applicantUserId]
          : [];
      break;
    default:
      throw new Error(`مفتاح مستلمين من جهة المتقدم غير معروف: ${String(rule)}`);
  }
  if (!wanted.length) return [];
  const active = await activeUsers(tx, wanted);
  const proxyWithCapacity =
    submittedBy !== null && wanted.includes(submittedBy)
      ? new Set(await activeStaffSubset(tx, [submittedBy], PROXY_ROLES))
      : new Set<number>();
  return wanted.filter(id => active.has(id) && (id !== submittedBy || proxyWithCapacity.has(id)));
}

/** يحل مفتاح المستلمين إلى معرّفات (بلا تكرار)، بعد تصفية فصل الواجبات للموظفين. */
export async function resolveRecipients(
  rule: RecipientRuleKey,
  context: RecipientContext
): Promise<number[]> {
  const { app, actorUserId, tx } = context;
  if (isApplicantSideRecipient(rule)) return applicantSideRecipients(rule, context);
  let candidates: number[];
  switch (rule) {
    case "researcher_pool":
      candidates = await activeStaffWithRoles(tx, RESEARCHER_ROLES);
      break;
    case "assigned_researcher":
      candidates =
        app.assignedCaseWorkerId !== null
          ? await activeStaffSubset(tx, [app.assignedCaseWorkerId], RESEARCHER_ROLES)
          : [];
      break;
    case "assigned_researcher_or_pool": {
      // الباحث المسند إن كان صالحًا للإشعار، وإلا مجمع الباحثين (T06).
      const assigned =
        app.assignedCaseWorkerId !== null
          ? await activeStaffSubset(tx, [app.assignedCaseWorkerId], RESEARCHER_ROLES)
          : [];
      const usable = assigned.filter(id => staffRecipientAllowed(id, app, actorUserId));
      candidates = usable.length ? usable : await activeStaffWithRoles(tx, RESEARCHER_ROLES);
      break;
    }
    case "committee_chairs":
      candidates = await activeStaffWithRoles(tx, ["committee_chair"]);
      break;
    case "decision_recorders":
      candidates = await activeStaffWithRoles(tx, staffRolesWith("decision.record"));
      break;
    case "approval_authorities":
      candidates = await activeStaffWithRoles(tx, staffRolesWith("benefit.approve"));
      break;
    case "policy_officers":
      candidates = await activeStaffWithRoles(tx, ["policy_officer"]);
      break;
    case "round_members":
    case "round_chair":
    case "round_voters":
      candidates = await roundRecipients(tx, app.id, rule);
      break;
    case "proposer_or_chair": {
      // T26: المقترح أو الرئيس. منشئ أحدث اقتراح أُعيد أو رُفض إن كان صالحًا للإشعار، وإلا رؤساء اللجنة.
      const latest = await tx
        .select({ createdByUserId: applicationBenefitProposals.createdByUserId })
        .from(applicationBenefitProposals)
        .where(
          and(
            eq(applicationBenefitProposals.applicationId, app.id),
            inArray(applicationBenefitProposals.status, ["returned", "rejected"])
          )
        )
        .orderBy(desc(applicationBenefitProposals.id))
        .limit(1);
      const proposer = latest[0]
        ? await activeStaffSubset(tx, [latest[0].createdByUserId], PROPOSER_ROLES)
        : [];
      const usable = proposer.filter(id => staffRecipientAllowed(id, app, actorUserId));
      candidates = usable.length ? usable : await activeStaffWithRoles(tx, ["committee_chair"]);
      break;
    }
    case "appeal_reviewers": {
      // بلا اعتراض مفتوح (لا يقع بعد T27 في المعاملة نفسها) لا مستلم: الإشعار يخص الاعتراض المفتوح وحده.
      const appeal = await openAppealOf(tx, app.id);
      const holders = appeal ? await activeStaffWithRoles(tx, staffRolesWith("appeal.review")) : [];
      candidates = appeal
        ? await eligibleAppealReviewers(tx, holders, app, appeal.decisionId, loadCaseworkActors)
        : [];
      // لا يبقى اعتراض صامتًا: إن لم يوجد مراجع مؤهل ولو بالاستثناء، يُشعَر حاملو appeal.review غير الأطراف
      // عدا الفاعل، فيظهر الاعتراض في طابورهم معلَّمًا reviewBlockedAr، ويُعالج بإضافة صاحب اعتماد آخر.
      if (appeal && !candidates.length) candidates = holders;
      break;
    }
    default:
      throw new Error(`مفتاح مستلمين غير معروف: ${String(rule)}`);
  }
  return Array.from(new Set(candidates.filter(id => staffRecipientAllowed(id, app, actorUserId))));
}
