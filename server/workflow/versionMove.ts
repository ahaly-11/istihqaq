/**
 * نقل الطلبات القائمة إلى النسخة التالية فعلي لا مجرد ملاحظة محفوظة. البطاقة T31 move_to_successor_version ومعالجها، والمشغّل الجماعي الذي
 * تستدعيه المهمة move_to_successor_version (server/jobs/moveToSuccessorVersion.ts) والنشر الفوري (criteria.publish).
 *
 * من يُنقل: طلب على نسخة V أُوقف قبولها بمصير «تُعاد الدراسة على النسخة التالية» (المحفوظ أو الافتراضي، shared/workflow/versioning.ts)،
 * وحالته مقدَّم أو مغلق إداريًا، ولم يصدر فيه قرار نهائي قط (hasFinalDecisionRow). وإلى أين: النسخة التالية السارية الآن من البرنامج نفسه
 * (successorVersionFor في server/domain/versionSelection.ts). قبل سريانها ينتظر الطلب (فحص version_transition_clear في entryChecks.ts).
 *
 * ما يفعله المعالج تحت قفل الطلب، وكل كتابة على الطلب عبر المنفّذ (الكاتب الوحيد للحالة):
 *  - يعيد قراءة V بقفل مشترك والنسخة التالية، ويتخطى بلا خطأ إن تغيّر شيء (استؤنف القبول، أو صار المصير «تستمر»، أو صدر قرار، أو نُقل).
 *  - يلغي مهام الآثار التي أنشأتها شروط V (cancelVersionEffectTasks في effectTasks.ts)، ولا يمس المهام اليدوية.
 *  - يثبّت النسخة الجديدة (repinVersion في insertEvaluation.ts، الكاتب الوحيد لأعمدة التثبيت)، ولا يغيّر التاريخ المرجعي.
 *  - يعيد الأهلية «غير محددة» والتحقق المكتمل «جارٍ»، ويكتب selectedPolicyVersionId، ويزيد مراجعة البيانات بإلغاء مفروض (forceMaterial)، فيُلغي
 *    المنفّذ ملف العرض والجولة المفتوحة بخطوة T18 (invalidate_package) في المعاملة نفسها، ولا يُبنى قرار على تقييم قديم (evaluation_fresh).
 *  - يحفظ في الحدث ملخص ما تغيّر بين النسختين (comparePolicyVersions)، ويُشعر المتقدم والباحث.
 * الوقائع والأدلة والمرفقات والبنود والأسرة تبقى للطلب كما هي. والتقييمات السابقة لا تُمحى («تبقى النتيجة السابقة محفوظة»).
 * والأحكام البشرية مقيدة بالنسخة في قراءتها، فيُطلب الحكم من جديد على شروط النسخة الجديدة.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  applicationDecisions,
  applicationEvents,
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  policySources,
  supportApplications,
  type CriteriaPolicyVersion,
} from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import { comparePolicyVersions } from "../domain/policyComparison";
import {
  successorVersionFor,
  versionTransitionOf,
  VERSION_MOVE_REQUEST_STATUSES,
} from "../domain/versionSelection";
import {
  step,
  systemContext,
  systemIdempotencyKey,
  workflowCauseOf,
  workflowFrozen,
  type AnyTransitionStep,
  type TransitionHandler,
} from "./contract";
import { STOP_REASONS } from "@shared/workflow/stopReasons";
import { cancelVersionEffectTasks } from "./effectTasks";
import { runTransitions } from "./executor";
import { repinVersion } from "./insertEvaluation";

export type MoveToSuccessorInput = { fromVersionId: number; toVersionId: number };
export type MoveToSuccessorOutput = {
  fromVersionId: number;
  toVersionId: number;
  cancelledTaskIds: number[];
  repinned: boolean;
};
declare module "./contract" {
  interface TransitionInputMap {
    move_to_successor_version: MoveToSuccessorInput;
  }
  interface TransitionOutputMap {
    move_to_successor_version: MoveToSuccessorOutput;
  }
}

/** سبب الإلغاء المفروض لملف العرض (deliberation_packages.supersededReason = forced:policy_version_moved). */
export const VERSION_MOVED_REASON = "policy_version_moved";
export const VERSION_MOVED_TASK_NOTE =
  "أُلغيت لأن الطلب انتقل إلى النسخة الجديدة من البرنامج؛ تنشئ قراءة الشروط الجديدة ما يلزم منها.";
export const VERSION_MOVED_STAFF_MESSAGE =
  "انتقل الطلب إلى النسخة الجديدة من البرنامج بعد إيقاف القبول على نسخته، فيُقرأ بشروطها وجداولها ومبالغها. أعد قراءة الشروط عليه وراجع ما تغيّر.";
/** أقصى عدد عناوين التغييرات المحفوظة في الحدث (الملخص بالأعداد كاملًا). */
const MAX_CHANGE_LABELS = 20;

/** ملخص ما تغيّر بين النسختين بلغة العمل (comparePolicyVersions)، للحدث وشارة الباحث. */
export async function versionChangeSummary(
  db: DbOrTx,
  from: CriteriaPolicyVersion,
  to: CriteriaPolicyVersion
) {
  const [fromSources, toSources, fromBenefit, toBenefit] = await Promise.all([
    db.select().from(policySources).where(eq(policySources.policyVersionId, from.id)),
    db.select().from(policySources).where(eq(policySources.policyVersionId, to.id)),
    db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, from.id)).limit(1),
    db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, to.id)).limit(1),
  ]);
  const comparison = comparePolicyVersions({
    baseline: from,
    comparison: to,
    baselineSources: fromSources,
    comparisonSources: toSources,
    baselineBenefit: fromBenefit[0] ?? null,
    comparisonBenefit: toBenefit[0] ?? null,
  });
  return {
    counts: comparison.summary,
    labels: comparison.changes
      .slice(0, MAX_CHANGE_LABELS)
      .map(change => `${change.section}: ${change.label}`),
    fromVersionNumber: from.versionNumber,
    toVersionNumber: to.versionNumber,
  };
}

export const moveToSuccessorHandler: TransitionHandler<"move_to_successor_version"> = async ({
  tx,
  app,
  axes,
  input,
  now,
}) => {
  if (!app) throw new Error("نقل الطلب إلى النسخة التالية يعمل على طلب قائم.");
  if (app.selectedPolicyVersionId !== input.fromVersionId) return { skip: true };
  // القراءة تحت قفل الطلب، ونسخته بقفل مشترك: لا إيقاف ولا استئناف بين القراءة والكتابة.
  const state = await versionTransitionOf(tx, app, now, { lock: true });
  if (state.kind !== "move_pending" || state.successor.id !== input.toVersionId)
    return { skip: true };
  const cancelledTaskIds = await cancelVersionEffectTasks(tx, {
    applicationId: app.id,
    versionId: input.fromVersionId,
    note: VERSION_MOVED_TASK_NOTE,
  });
  const repinned = await repinVersion(tx, app.id, input.fromVersionId, now);
  const changes = await versionChangeSummary(tx, state.fromVersion, state.successor);
  const verificationAfter = axes.verification === "complete" ? "in_progress" : axes.verification;
  // سبب توقف قديم يخص قراءة النسخة السابقة يُمسح، إلا «ناقص» وسبب الإغلاق الإداري، فيبقيان كما هما.
  const clearStop = app.requestStatus === "submitted" && verificationAfter !== "incomplete";
  return {
    patch: {
      eligibility: "undetermined",
      ...(verificationAfter !== axes.verification ? { verification: verificationAfter } : {}),
    },
    applicationColumns: {
      selectedPolicyVersionId: state.successor.id,
      ...(clearStop ? { stopReasonCode: null } : {}),
    },
    dataChanged: { bumpRevision: true, forceMaterial: true, reason: VERSION_MOVED_REASON },
    event: {
      message: VERSION_MOVED_STAFF_MESSAGE,
      policyVersionId: state.successor.id,
      reasonCode: VERSION_MOVED_REASON,
      metadata: {
        fromVersionId: input.fromVersionId,
        toVersionId: state.successor.id,
        suspendedAt: state.fromVersion.intakeSuspendedAt?.toISOString() ?? null,
        cancelledTaskIds,
        repinned,
        changes,
      },
    },
    result: {
      fromVersionId: input.fromVersionId,
      toVersionId: state.successor.id,
      cancelledTaskIds,
      repinned,
    },
  };
};

export const moveToSuccessorSteps = (input: MoveToSuccessorInput): readonly AnyTransitionStep[] => [
  step("move_to_successor_version", input, moveToSuccessorHandler),
];
export const versionMoveIdempotencyKey = (applicationId: number, input: MoveToSuccessorInput) =>
  systemIdempotencyKey("vmove", applicationId, input.fromVersionId, input.toVersionId);

/**
 * النسخ التي تُنقل طلباتها الآن مع نسخها التالية: موقوفة بمصير «تُعاد» (أو بلا مصير محفوظ فالافتراضي)، ونافذتها انتهت (effectiveTo ≤ now)،
 * ولها نسخة تالية صالحة الآن. تُستبعد قبل اختيار الطلبات النسخ التي لا تالية لها (السلسلة)، فلا تملأ طلباتها حد النبضة فتحجب غيرها.
 */
async function movableVersions(
  db: DbOrTx,
  input: { now: Date; supportTypeId?: number }
): Promise<Map<number, CriteriaPolicyVersion>> {
  const versions = await db
    .select({ version: criteriaPolicyVersions })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
    .where(
      and(
        isNotNull(criteriaPolicyVersions.intakeSuspendedAt),
        lte(criteriaPolicyVersions.intakeSuspendedAt, input.now),
        or(
          isNull(criteriaPolicyVersions.existingFilesDisposition),
          eq(criteriaPolicyVersions.existingFilesDisposition, "reassess_on_successor")
        ),
        isNotNull(criteriaPolicyVersions.effectiveTo),
        lte(criteriaPolicyVersions.effectiveTo, input.now),
        ...(input.supportTypeId ? [eq(criteriaPolicies.supportTypeId, input.supportTypeId)] : [])
      )
    );
  const movable = new Map<number, CriteriaPolicyVersion>();
  for (const { version } of versions) {
    const successor = await successorVersionFor(db, version, input.now);
    if (successor) movable.set(version.id, successor);
  }
  return movable;
}

/** الطلبات المرشحة على تلك النسخ (ترشيح، والقرار يعاد تحت القفل): مقدَّمة أو مغلقة إداريًا، ولا قرار نهائي فيها. */
async function moveCandidates(db: DbOrTx, versionIds: number[], limit: number) {
  return db
    .select({ id: supportApplications.id, versionId: supportApplications.selectedPolicyVersionId })
    .from(supportApplications)
    .where(
      and(
        inArray(supportApplications.selectedPolicyVersionId, versionIds),
        inArray(supportApplications.requestStatus, [...VERSION_MOVE_REQUEST_STATUSES]),
        notExists(
          db
            .select({ one: sql`1` })
            .from(applicationDecisions)
            .where(
              and(
                eq(applicationDecisions.applicationId, supportApplications.id),
                ne(applicationDecisions.result, "more_information")
              )
            )
        )
      )
    )
    .orderBy(asc(supportApplications.id))
    .limit(limit);
}

/** سباق حميد بين الترشيح والقفل (تغيّر الطلب أو نُقل): لا يُعد فشلًا. */
const BENIGN_STOPS = ["invalid_from_state", "state_conflict"];

export type MoveOutcome = {
  moved: number;
  skipped: number;
  failures: string[];
  candidates: number;
};

/**
 * ينقل حتى `limit` طلبًا إلى نسخها التالية، طلبًا طلبًا في معاملة لكل طلب (runTransitions بمفتاح منع تكرار ثابت للطلب والنسختين، فالتشغيل
 * المكرر أو المتزامن يعطي حدثًا واحدًا). يتخطى كل شيء مع تجميد سير العمل (WORKFLOW_FREEZE).
 */
export async function moveApplicationsToSuccessor(
  db: DbOrTx,
  input: { now: Date; limit: number; supportTypeId?: number; env?: NodeJS.ProcessEnv }
): Promise<MoveOutcome> {
  if (workflowFrozen(input.env)) return { moved: 0, skipped: 0, failures: [], candidates: 0 };
  // المنفّذ يقطع now إلى ثانية كاملة، فيُرشَّح بالقيمة نفسها التي تفحص بها الخطوة.
  const now = new Date(Math.floor(input.now.getTime() / 1000) * 1000);
  const successors = await movableVersions(db, { now, supportTypeId: input.supportTypeId });
  const rows = successors.size
    ? await moveCandidates(db, Array.from(successors.keys()), input.limit)
    : [];
  const outcome: MoveOutcome = { moved: 0, skipped: 0, failures: [], candidates: rows.length };
  for (const row of rows) {
    const successor = row.versionId === null ? undefined : successors.get(row.versionId);
    if (!successor || row.versionId === null) {
      outcome.skipped += 1;
      continue;
    }
    const moveInput = { fromVersionId: row.versionId, toVersionId: successor.id };
    try {
      const results = await runTransitions(systemContext("version_move"), {
        applicationId: row.id,
        idempotencyKey: versionMoveIdempotencyKey(row.id, moveInput),
        steps: moveToSuccessorSteps(moveInput),
        now,
      });
      if (results.at(-1)?.skipped || results.at(-1)?.replayed) outcome.skipped += 1;
      else outcome.moved += 1;
    } catch (error) {
      const stops = workflowCauseOf(error)?.stops ?? [];
      if (stops.some(stop => BENIGN_STOPS.includes(stop))) outcome.skipped += 1;
      else outcome.failures.push(`application ${row.id}: ${(error as Error).message}`);
    }
  }
  return outcome;
}

/** للعرض (criteria.listVersions): عدد الطلبات التي نُقلت من كل نسخة (أحداث T31 بنسخة المصدر في metadata). */
export async function movedCountsByVersion(
  db: DbOrTx,
  versionIds: readonly number[]
): Promise<Map<number, number>> {
  if (!versionIds.length) return new Map();
  const from = sql<number>`CAST(JSON_UNQUOTE(JSON_EXTRACT(${applicationEvents.metadata}, '$.fromVersionId')) AS UNSIGNED)`;
  const rows = await db
    .select({
      versionId: from,
      count: sql<number>`COUNT(DISTINCT ${applicationEvents.applicationId})`,
    })
    .from(applicationEvents)
    .where(and(eq(applicationEvents.eventType, "version_moved"), inArray(from, [...versionIds])))
    .groupBy(from);
  return new Map(rows.map(row => [Number(row.versionId), Number(row.count)]));
}

/** ما يراه الباحث في رأس صفحة الدراسة: الانتظار، أو الانتقال قيد التنفيذ، أو «انتقل، راجع ما تغيّر» حتى أول قراءة للشروط بعده. */
export type VersionTransitionView =
  | { kind: "none" }
  | { kind: "waiting" | "move_pending"; messageAr: string }
  | { kind: "moved"; messageAr: string; changes: string[] };
export const VERSION_MOVED_REVIEW_MESSAGE =
  "انتقل الطلب إلى النسخة الجديدة من البرنامج. راجع ما تغيّر، ثم أعد قراءة الشروط عليه وأكمل ما تطلبه.";

export async function versionTransitionView(
  db: DbOrTx,
  app: { id: number; selectedPolicyVersionId: number | null; requestStatus: string },
  now: Date
): Promise<VersionTransitionView> {
  const state = await versionTransitionOf(db, app, now);
  if (state.kind === "waiting")
    return { kind: "waiting", messageAr: STOP_REASONS.awaiting_successor_version.staffMessageAr };
  if (state.kind === "move_pending")
    return { kind: "move_pending", messageAr: STOP_REASONS.version_move_pending.staffMessageAr };
  const latest = (
    await db
      .select({ eventType: applicationEvents.eventType, metadata: applicationEvents.metadata })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, app.id),
          inArray(applicationEvents.eventType, ["version_moved", "casework_policy_applied"])
        )
      )
      .orderBy(desc(applicationEvents.id))
      .limit(1)
  )[0];
  if (latest?.eventType !== "version_moved") return { kind: "none" };
  const changes = (latest.metadata as { changes?: { labels?: unknown } } | null)?.changes?.labels;
  return {
    kind: "moved",
    messageAr: VERSION_MOVED_REVIEW_MESSAGE,
    changes: Array.isArray(changes)
      ? changes.filter((item): item is string => typeof item === "string")
      : [],
  };
}
