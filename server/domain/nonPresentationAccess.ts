/**
 * امتداد قراءة الرئيس لمصدر T21 (قرار عدم العرض) مضيَّقًا (اللجنة لا ترى الطلب قبل الإحالة، والاطلاع بقدر الحاجة). يرى صاحب decision.record بنطاق اللجنة طلبًا لم يُحل (awaitingNonPresentationDecision) بثلاثة شروط معًا:
 *  1. آخر تقييم ملتزم على dataRevision الحالي، وبوابة العرض فيه لا تبلغ الحد (reachable === false) بإعداد نسخة الطلب: الشرط نفسه في فحص
 *     دخول T21 presentation_gate_unreachable. فلا يراه الرئيس لطلب فوق الحد لم يُحله الباحث بعد، ولا للإيجار (mode none)، ولا على تقييم قديم.
 *  2. عضوية رئاسة سارية في لجنة الطلب (لجنة أحدث جولة، وإلا لجنة سياسة التصويت)، كشق العضوية في T21 (chair_membership)، لا الدور وحده.
 *  3. ليس طرفًا في الطلب (applicationReadScopesFor يستبعد نطاقات الموظف للطرف أصلًا).
 * يحسبه المستدعي هنا ويمرره في ApplicationAccessTarget.nonPresentationCandidate؛ غيابه = لا امتداد (الرفض الآمن).
 *
 * (الترحيل 0020 وسّع sensitive_access_log.resource بالقيمة non_presentation_source): كل قراءة يمنحها هذا الامتداد وحده (المستخدم
 * لا يحمل نطاق casework ولا all أوسع منه) تُكتب صفًا للإضافة فقط في sensitive_access_log بنطاق committee: قراءة طلب واحد (details
 * وdecisionContext وworkflow.*) بالسماح أو الرفض، وكل طلب يدخل طابور الرئيس (applications.reviewQueue) بالسماح. فلا تمر قراءة اللجنة قبل
 * الإحالة بلا أثر في السجل.
 */
import { eq } from "drizzle-orm";
import { criteriaPolicyVersions, sensitiveAccessLog } from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import {
  amountBelowMinimumOf,
  presentationGate,
  presentationGateBlocks,
  preVoteScoreOf,
} from "../rules/v2/gate";
import type { Tx } from "../workflow/contract";
import {
  applicationReadScopes,
  awaitingNonPresentationDecision,
  committeeCanSee,
  holdsDecisionRecord,
  isApplicationParty,
  type AccessUser,
  type ApplicationAccessTarget,
} from "./applicationAccess";
import {
  committeeForApplication,
  committeeMembershipRecords,
  latestCommittedEvaluationOf,
} from "./decisionWorkflow";
import { chairMembershipError, type CommitteeMembershipRecord } from "./separationOfDuties";

export type NonPresentationTarget = ApplicationAccessTarget & {
  id: number;
  dataRevision: number;
  selectedPolicyVersionId: number | null;
};

/** هل يحتاج الطلب فحص الامتداد أصلًا لهذا المستخدم (بلا قراءة)؟ */
const needsCheck = (user: AccessUser, app: NonPresentationTarget) =>
  holdsDecisionRecord(user) &&
  !committeeCanSee(app) &&
  awaitingNonPresentationDecision(app) &&
  !isApplicationParty(user.id, app);

/** لفحص طلبات صفحة طابور معًا: إعداد كل نسخة وعضويات كل لجنة تُقرأ مرة لا لكل طلب (الطلبات تتشارك نسخًا ولجانًا قليلة). */
type CandidateCache = {
  configs: Map<number | null, ReturnType<typeof resolveWorkflowConfig>>;
  memberships: Map<number, CommitteeMembershipRecord[]>;
};

async function isNonPresentationCandidate(
  db: DbOrTx,
  userId: number,
  app: NonPresentationTarget,
  now: Date,
  cache?: CandidateCache
): Promise<boolean> {
  const tx = db as unknown as Tx;
  const evaluation = await latestCommittedEvaluationOf(tx, app.id);
  if (!evaluation || evaluation.dataRevision !== app.dataRevision) return false;
  let config = cache?.configs.get(app.selectedPolicyVersionId);
  if (!config) {
    const versions = app.selectedPolicyVersionId
      ? await db
          .select({ workflowSchema: criteriaPolicyVersions.workflowSchema })
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
          .limit(1)
      : [];
    config = resolveWorkflowConfig(versions[0]?.workflowSchema ?? null);
    cache?.configs.set(app.selectedPolicyVersionId, config);
  }
  if (
    !presentationGateBlocks(
      presentationGate({
        preVoteScore: preVoteScoreOf(evaluation),
        config: config.presentationGate,
        amountBelowMinimum: amountBelowMinimumOf(evaluation),
      })
    )
  )
    return false;
  const committeeId = await committeeForApplication(tx, app.id, config.voting);
  if (!committeeId) return false;
  let memberships = cache?.memberships.get(committeeId);
  if (!memberships) {
    memberships = await committeeMembershipRecords(tx, committeeId);
    cache?.memberships.set(committeeId, memberships);
  }
  return (
    chairMembershipError(userId, { committeeId, committeeMemberships: memberships, now }) === null
  );
}

/** هل يمنح الامتداد وحده هذه القراءة؟ أوسع نطاق قراءة للمستخدم هو نطاق اللجنة (لا casework ولا all يغنيه عنه). */
const extensionIsTheGrant = (user: AccessUser) =>
  applicationReadScopes(user).find(
    scope => scope === "all" || scope === "casework" || scope === "committee"
  ) === "committee";

/** صف للإضافة فقط في sensitive_access_log لقراءة منحها امتداد مصدر T21 (أو رفضها). */
async function logNonPresentationAccess(
  db: DbOrTx,
  userId: number,
  applicationIds: readonly number[],
  allowed: boolean
): Promise<void> {
  if (!applicationIds.length) return;
  await db.insert(sensitiveAccessLog).values(
    applicationIds.map(applicationId => ({
      userId,
      applicationId,
      resource: "non_presentation_source" as const,
      resourceId: null,
      roundId: null,
      scope: "committee",
      allowed: allowed ? 1 : 0,
    }))
  );
}

/** معرّفات الطلبات التي يغطيها امتداد T21 لهذا المستخدم (للطوابير). كل طلب يدخل الطابور بالامتداد وحده صف في sensitive_access_log. */
export async function nonPresentationCandidateIds(
  db: DbOrTx,
  user: AccessUser,
  applications: readonly NonPresentationTarget[],
  now = new Date()
): Promise<Set<number>> {
  const ids = new Set<number>();
  const cache: CandidateCache = { configs: new Map(), memberships: new Map() };
  for (const app of applications)
    if (needsCheck(user, app) && (await isNonPresentationCandidate(db, user.id, app, now, cache)))
      ids.add(app.id);
  if (extensionIsTheGrant(user)) await logNonPresentationAccess(db, user.id, Array.from(ids), true);
  return ids;
}

/**
 * هدف الوصول نفسه ومعه nonPresentationCandidate محسوبًا (لقراءة طلب واحد: details وdecisionContext وworkflow.*). حين يُفحص الامتداد لمستخدم
 * نطاقه الأوسع اللجنة، تُكتب المحاولة في sensitive_access_log بالسماح أو الرفض.
 */
export async function withNonPresentationAccess<T extends NonPresentationTarget>(
  db: DbOrTx,
  user: AccessUser,
  app: T,
  now = new Date()
): Promise<T & { nonPresentationCandidate: boolean }> {
  if (!needsCheck(user, app)) return { ...app, nonPresentationCandidate: false };
  const candidate = await isNonPresentationCandidate(db, user.id, app, now);
  if (extensionIsTheGrant(user)) await logNonPresentationAccess(db, user.id, [app.id], candidate);
  return { ...app, nonPresentationCandidate: candidate };
}
