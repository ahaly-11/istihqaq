/**
 * سياق القاعدة 8 (مراجع الاعتراض) محمّلًا من الجداول. مصدر واحد يستعمله
 *  - SOD_CHECKS.appeal_reviewer في server/workflow/entryChecks.ts (T28 وT29 تحت قفل الصف).
 *  - مستلمو appeal_reviewers في server/workflow/recipients.ts (T27: لا يصل إشعار الاعتراض إلى من يُمنع من مراجعته).
 *  - طابور appeals.queue: «يستثني ما يمنعه فصل الواجبات عن المستخدم».
 * الاعتراض المعني هو الاعتراض المفتوح للطلب (openKey = '{applicationId}')، أو صف تمرره صراحة (appeals.detail بعد الفصل للعرض).
 * لا يكتب شيئًا. loadCaseworkActors يُمرَّر معاملًا (من entryChecks.ts) حتى لا تنشأ حلقة استيراد.
 */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDecisionReopenings,
  applicationDecisions,
  committeeVotes,
  userRoles,
  users,
} from "../../drizzle/schema";
import { ROLE_LABELS_AR, ROLE_PERMISSIONS, STAFF_ROLES } from "@shared/permissions";
import { independentAvailableMessage } from "../domain/sodExceptions";
import { appealOpenKey } from "@shared/workflow/appeals";
import {
  appealReviewerError,
  sodExceptionScope,
  type AppealReviewerContext,
  type SodExceptionScope,
} from "../domain/separationOfDuties";
import type { LockedApplication, Tx } from "./contract";

export type AppealReviewerApplication = Pick<
  LockedApplication,
  "id" | "applicantUserId" | "submittedByUserId" | "assignedCaseWorkerId"
>;
export type CaseworkActorsLoader = (
  tx: Tx,
  app: Pick<LockedApplication, "id" | "assignedCaseWorkerId">
) => Promise<number[]>;
/** أقصى عمق لسلسلة القرارات البديلة (حماية من دوران بيانات تالفة). */
const MAX_SUPERSEDES_CHAIN = 20;

/** الاعتراض المفتوح للطلب (received أو under_review)، أو null. */
export async function openAppealOf(tx: Tx, applicationId: number) {
  const rows = await tx
    .select()
    .from(applicationAppeals)
    .where(eq(applicationAppeals.openKey, appealOpenKey(applicationId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * سياق القاعدة 8 لاعتراض على قرار: صاحب القرار، وأطراف الطلب، ودارسوه، وكل من صوّت في جولة القرار (ولو أُبطل صوته، الافتراض الأشد كما
 * في القاعدة 3)، وأصحاب القرارات التي حلّ محلها (supersedesDecisionId)، ومن طلب أو نفّذ إعادة الفتح التي أنتجته، ومن راجع أو فصل في اعتراض
 * سابق مغلق على هذا القرار أو على قرار في سلسلته (الافتراض الأشد: لا يراجع أحد الطعن في فصله هو).
 * currentAppealId: الاعتراض المعني نفسه، يُستثنى من «السابقة» (appeals.detail لاعتراض مغلق). الاعتراض المفتوح لا يُعد سابقًا أبدًا (openKey).
 */
export async function appealReviewerContextFor(
  tx: Tx,
  app: AppealReviewerApplication,
  decisionId: number,
  loadCaseworkActors: CaseworkActorsLoader,
  currentAppealId?: number
): Promise<AppealReviewerContext> {
  const [decision] = await tx
    .select({
      id: applicationDecisions.id,
      decidedByUserId: applicationDecisions.decidedByUserId,
      roundId: applicationDecisions.roundId,
      supersedesDecisionId: applicationDecisions.supersedesDecisionId,
    })
    .from(applicationDecisions)
    .where(
      and(eq(applicationDecisions.id, decisionId), eq(applicationDecisions.applicationId, app.id))
    )
    .limit(1);
  const priorDeciderIds: number[] = [];
  const chainDecisionIds: number[] = decision ? [decision.id] : [];
  let previousId = decision?.supersedesDecisionId ?? null;
  for (let depth = 0; previousId !== null && depth < MAX_SUPERSEDES_CHAIN; depth += 1) {
    const [previous] = await tx
      .select({
        id: applicationDecisions.id,
        decidedByUserId: applicationDecisions.decidedByUserId,
        supersedesDecisionId: applicationDecisions.supersedesDecisionId,
      })
      .from(applicationDecisions)
      .where(
        and(eq(applicationDecisions.id, previousId), eq(applicationDecisions.applicationId, app.id))
      )
      .limit(1);
    if (!previous) break;
    priorDeciderIds.push(previous.decidedByUserId);
    chainDecisionIds.push(previous.id);
    previousId = previous.supersedesDecisionId;
  }
  const [voters, reopenings, caseworkActors, priorAppeals] = await Promise.all([
    decision?.roundId
      ? tx
          .selectDistinct({ voterUserId: committeeVotes.voterUserId })
          .from(committeeVotes)
          .where(eq(committeeVotes.roundId, decision.roundId))
      : Promise.resolve([] as Array<{ voterUserId: number }>),
    decision
      ? tx
          .select({
            requestedByUserId: applicationDecisionReopenings.requestedByUserId,
            reopenedByUserId: applicationDecisionReopenings.reopenedByUserId,
          })
          .from(applicationDecisionReopenings)
          .where(
            and(
              eq(applicationDecisionReopenings.applicationId, app.id),
              eq(applicationDecisionReopenings.replacementDecisionId, decision.id)
            )
          )
      : Promise.resolve(
          [] as Array<{ requestedByUserId: number; reopenedByUserId: number | null }>
        ),
    loadCaseworkActors(tx, app),
    chainDecisionIds.length
      ? tx
          .select({
            id: applicationAppeals.id,
            reviewerUserId: applicationAppeals.reviewerUserId,
            resolvedByUserId: applicationAppeals.resolvedByUserId,
          })
          .from(applicationAppeals)
          .where(
            and(
              eq(applicationAppeals.applicationId, app.id),
              inArray(applicationAppeals.decisionId, chainDecisionIds),
              isNull(applicationAppeals.openKey)
            )
          )
      : Promise.resolve(
          [] as Array<{
            id: number;
            reviewerUserId: number | null;
            resolvedByUserId: number | null;
          }>
        ),
  ]);
  return {
    decidedByUserId: decision?.decidedByUserId ?? null,
    parties: { applicantUserId: app.applicantUserId, submittedByUserId: app.submittedByUserId },
    caseworkActors,
    roundVoterIds: voters.map(item => item.voterUserId),
    priorDeciderIds,
    reopenerIds: reopenings.flatMap(item => [item.requestedByUserId, item.reopenedByUserId]),
    priorAppealReviewerIds: priorAppeals
      .filter(item => item.id !== currentAppealId)
      .flatMap(item => [item.reviewerUserId, item.resolvedByUserId]),
  };
}

/** سبب منع الفاعل من مراجعة الاعتراض المفتوح للطلب، أو null. بلا اعتراض مفتوح لا شيء يُمنع هنا (فحص «من» يوقف البطاقة). */
export async function openAppealReviewerError(
  tx: Tx,
  actorUserId: number,
  app: AppealReviewerApplication,
  loadCaseworkActors: CaseworkActorsLoader,
  scope?: SodExceptionScope
): Promise<string | null> {
  const appeal = await openAppealOf(tx, app.id);
  if (!appeal) return null;
  return appealReviewerError(
    actorUserId,
    await appealReviewerContextFor(tx, app, appeal.decisionId, loadCaseworkActors),
    scope
  );
}

/**
 * من المرشحين، من يستطيع مراجعة اعتراض على هذا القرار (للمستلمين والطابور)، الأشد أولًا: من يستوفي القاعدة 8
 * كاملة؛ فإن لم يوجد منهم مسجَّل في تطبيق المصادقة، فمن لا يمنعه إلا شق أشد (appeal_reviewer_extended)، وهو احتياطي يُسجَّل عند الفصل. صاحب القرار والطرف لا يُعادان أبدًا.
 */
export async function eligibleAppealReviewers(
  tx: Tx,
  candidates: readonly number[],
  app: AppealReviewerApplication,
  decisionId: number,
  loadCaseworkActors: CaseworkActorsLoader
): Promise<number[]> {
  if (!candidates.length) return [];
  const context = await appealReviewerContextFor(tx, app, decisionId, loadCaseworkActors);
  const strict = candidates.filter(id => appealReviewerError(id, context) === null);
  // الأشد يحجب الاحتياطي فقط إن كان فيه مسجَّل في تطبيق المصادقة، كما في المنفّذ (independentHolderAvailable) والطابور
  // وإلا لذهب الإشعار وحده إلى من لا يستطيع الدخول، وغاب عن المراجع الذي يفصل فعلًا بالاستثناء. والأشد غير المسجَّل يبقى ضمن الاحتياطي.
  const enrolled = strict.length
    ? await tx
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, strict), isNotNull(users.totpEnabledAt)))
        .limit(1)
    : [];
  if (enrolled.length) return strict;
  return candidates.filter(
    id => appealReviewerError(id, context, sodExceptionScope(["appeal_reviewer_extended"])) === null
  );
}

export const APPEAL_REVIEW_BLOCKED_AR =
  "لا يوجد صاحب صلاحية يجوز له مراجعة هذا الاعتراض: صاحب القرار لا يراجعه، والطرف لا يتعامل مع طلبه. يظهر هنا حتى لا يبقى صامتًا؛ أضف صاحب اعتماد آخر لم يقرر فيه.";
export type AppealReviewAccess = {
  allowed: boolean;
  viaException: boolean;
  blockedForAll: boolean;
  reasonAr: string | null;
};

/**
 * وصول المراجع إلى اعتراض بمنطق T28 نفسه (SOD_CHECKS.appeal_reviewer مع الاحتياطي): الأشد؛ أو الاحتياطي
 * appeal_reviewer_extended حين لا يوجد مستقل مسجَّل غيره يستوفي الأشد. وblockedForAll: لا أحد من حاملي appeal.review غير الأطراف يستطيع ولو
 * بالاستثناء، فيظهر الاعتراض في طابورهم معلَّمًا بالسبب («لا اعتراض صامت»). للطابور والتفاصيل؛ والسلطة الأخيرة تحت القفل في المنفّذ.
 */
export async function appealReviewAccess(
  tx: Tx,
  actorUserId: number,
  app: AppealReviewerApplication,
  decisionId: number,
  loadCaseworkActors: CaseworkActorsLoader,
  currentAppealId?: number
): Promise<AppealReviewAccess> {
  const context = await appealReviewerContextFor(
    tx,
    app,
    decisionId,
    loadCaseworkActors,
    currentAppealId
  );
  const strict = appealReviewerError(actorUserId, context);
  if (!strict) return { allowed: true, viaException: false, blockedForAll: false, reasonAr: null };
  const extended = (userId: number) =>
    appealReviewerError(userId, context, sodExceptionScope(["appeal_reviewer_extended"])) === null;
  const rows = await tx
    .select({ id: users.id, enrolled: users.totpEnabledAt })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(
          userRoles.role,
          STAFF_ROLES.filter(role => ROLE_PERMISSIONS[role].includes("appeal.review"))
        ),
        eq(users.role, "staff"),
        isNull(users.disabledAt)
      )
    );
  const holders = rows.filter(
    row => row.id !== app.applicantUserId && row.id !== app.submittedByUserId
  );
  if (extended(actorUserId)) {
    const independent = holders.find(
      row => row.id !== actorUserId && row.enrolled && appealReviewerError(row.id, context) === null
    );
    return independent
      ? {
          allowed: false,
          viaException: false,
          blockedForAll: false,
          reasonAr: `${strict} ${independentAvailableMessage(ROLE_LABELS_AR.approval_authority)}`,
        }
      : { allowed: true, viaException: true, blockedForAll: false, reasonAr: null };
  }
  const anyone = holders.some(
    row => appealReviewerError(row.id, context) === null || extended(row.id)
  );
  return { allowed: false, viaException: false, blockedForAll: !anyone, reasonAr: strict };
}
