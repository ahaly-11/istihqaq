/**
 * تقدير تغيّر البيانات: هل غيّرت خطوة أو كتابة بيانات الطلب حزمة اللجنة المجمّدة تغييرًا جوهريًا؟ النتيجة لا شيء، أو انحراف غير جوهري،
 * أو خطوة T18 invalidate_package تلغي الحزمة. يستدعيه المنفّذ (server/workflow/executor.ts) بهذا التوقيع، فلا يلمس أي مسار ملف المنفّذ.
 *
 * يستدعيه المنفّذ وحده، داخل المعاملة وتحت قفل الصف، في مسارين:
 *  1. داخل runTransitions بعد خطوة أعاد معالجها HandlerResult.dataChanged (T05 في in_preparation، وT06، وT11)، بالصف في الذاكرة بعد
 *     الخطوة (أعمدتها وdataRevision بعد الزيادة). trigger = {actorUserId: الفاعل، transitionKey: مفتاح الخطوة، eventId: null}.
 *  2. من bumpDataRevision للكتّاب غير الانتقاليين (الحقائق والأدلة والمرفقات)، بعد الزيادة. trigger = {actorUserId، transitionKey: null،
 *     eventId: حدث الكتابة}.
 * والمنفّذ لا يستدعيه إلا والمداولة ∈ {in_preparation، awaiting_vote، awaiting_decision} (DELIBERATION_WITH_PACKAGE).
 *
 * العقد
 *  - لا حزمة غير منسوخة للطلب: {kind: "none"}.
 *  - forceMaterial: {kind: "material"} بلا إعادة تقييم، وstep.input = {forced: true, reasons: [reason ?? "forced"]}. ولا يعيد "minor" أبدًا
 *    مع forceMaterial (المنفّذ يرفضه بخطأ داخلي). والمنفّذ يمرر forceMaterial = true في حالتين: إشارة المعالج (T05 في in_preparation)،
 *    أو مداولة awaiting_vote/awaiting_decision بعد الخطوة والتحقق ≠ complete (فالتصويت على بيانات لم تكتمل لا يبقى، ولا يتوقف I3 على
 *    تفاصيل المقارنة). requiresForcedInvalidation أدناه هي هذه القاعدة الثانية.
 *  - وإلا: next = currentPackageComparable(tx, app, config) من server/domain/deliberation/packageContent.ts، وهي نفسها
 *    buildPackageContent التي يجمّد بها T13 الحزمة، وتقييمها reevaluateForPackage على مصدر البيانات نفسه الذي قيّمت عليه الحزمة
 *    (packageEvaluationInput). ثم isMaterialChange(pkg, next, config.materialChange) من materialChange.ts.
 *    الجوهري: {kind: "material", step} بـ step.input = {forced: false, reasons} وreasons غير فارغة. وغير الجوهري: {kind: "minor", packageId, reasons}.
 *  - step = step("invalidate_package", InvalidatePackageInput, handler). المعالج ينسخ الحزمة (supersededAt/Reason مرة واحدة)، ويلغي
 *    الجولة المفتوحة (voided)، ويبطل أصواتها (package_superseded)، ويعيد patch: {deliberation: "needs_represent"}.
 * والمنفّذ يجري الخطوة بسياق نظام فرعي (actor:"system")، فتمر بفحص الدخول material_change: على المدخل وحده
 * forced === true أو reasons غير فارغة، لا إعادة تقييم. ويكتب حدثها بـ actorUserId = الكاتب وmetadata.triggerEventId، ويكتب حدث
 * package_minor_divergence (staff) لغير الجوهري. فلا يكتب assessDataChange حدثًا ولا محورًا، ولا يفتح معاملة ولا اتصالًا.
 *
 * assessDataChange وinvalidatePackageHandler منفّذان في هذا الملف بالعقد أعلاه.
 * الجولة المغلقة الجاهزة للقرار (awaiting_decision) لا تُلغى (نتيجتها سجل)، بل يُعلَّم مآلها needs_represent بسبب package_superseded،
 * فلا يُبنى عليها قرار (كما يفعل T19 بـ returned_to_research). وأصواتها تبقى كما هي، ومستلمو round_voters يقرؤونها.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  applicationEvaluations,
  committeeVotes,
  deliberationRounds,
  deliberationPackages,
} from "../../drizzle/schema";
import type { Axes } from "@shared/workflow/axes";
import type { TransitionKey } from "@shared/workflow/transitions";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import {
  step,
  type LockedApplication,
  type TransitionHandler,
  type TransitionStep,
  type Tx,
} from "./contract";
import { currentPackageComparable, evaluationView } from "../domain/deliberation/packageContent";
import { isMaterialChange } from "../domain/deliberation/materialChange";
import {
  appendRoundEvent,
  latestClosedRound,
  latestPackage,
  openRoundFor,
} from "../domain/deliberation/roundEvents";

/** المداولات التي توجد فيها حزمة قد تتقادم. */
export const DELIBERATION_WITH_PACKAGE = [
  "in_preparation",
  "awaiting_vote",
  "awaiting_decision",
] as const;

/**
 * مدخل T18. reasons غير فارغة دائمًا. forced = true للإلغاء المفروض بلا مقارنة (forceMaterial)، وfalse لنتيجة
 * isMaterialChange. triggerTransitionKey وtriggerActorUserId للعرض فقط: المنفّذ يكتب المسبِّب في metadata الحدث من سياق النظام.
 */
export type InvalidatePackageInput = {
  reasons: [string, ...string[]];
  forced: boolean;
  triggerTransitionKey?: TransitionKey | null;
  triggerActorUserId?: number | null;
};
export type InvalidatePackageOutput = {
  packageId: number | null;
  roundId: number | null;
  forced: boolean;
};
declare module "./contract" {
  interface TransitionInputMap {
    invalidate_package: InvalidatePackageInput;
  }
  interface TransitionOutputMap {
    invalidate_package: InvalidatePackageOutput;
  }
}

/**
 * القاعدة الثانية لـ forceMaterial: مداولة awaiting_vote أو awaiting_decision والتحقق ≠ complete بعد الخطوة. الثابت I3 يشترط
 * التحقق المكتمل في awaiting_*، فالخطوة التي تنزله (T11 إلى in_progress أو conflicting) تلغي الحزمة دائمًا.
 */
export const requiresForcedInvalidation = (
  axes: Pick<Axes, "deliberation" | "verification">
): boolean =>
  (axes.deliberation === "awaiting_vote" || axes.deliberation === "awaiting_decision") &&
  axes.verification !== "complete";

/** صحة مدخل T18 المعاد من assessDataChange (يفحصه المنفّذ قبل إجراء الخطوة). يعيد رسالة الخلل أو null. */
export function invalidatePackageInputError(input: unknown, forced: boolean): string | null {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (
    !Array.isArray(value.reasons) ||
    value.reasons.length === 0 ||
    !value.reasons.every(reason => typeof reason === "string" && reason.length > 0)
  )
    return "مدخل invalidate_package يلزمه reasons غير فارغة.";
  if (typeof value.forced !== "boolean") return "مدخل invalidate_package يلزمه forced منطقيًا.";
  if (forced && value.forced !== true)
    return "الإلغاء المفروض (forceMaterial) يلزمه forced = true في مدخل invalidate_package.";
  return null;
}

export type DataChangeTrigger = {
  actorUserId: number | null;
  transitionKey: TransitionKey | null;
  eventId: number | null;
};
export type DataChangeRequest = {
  tx: Tx;
  /** الصف كما يراه المنفّذ بعد التغيير (في الذاكرة داخل runTransitions، أو بعد زيادة bumpDataRevision). */
  app: LockedApplication;
  axes: Axes;
  trigger: DataChangeTrigger;
  forceMaterial: boolean;
  reason: string | null;
  now: Date;
  config: WorkflowConfig;
};
export type DataChangeAssessment =
  | { kind: "none" }
  | { kind: "minor"; packageId: number; reasons: string[] }
  | { kind: "material"; step: TransitionStep<"invalidate_package"> };

/** سبب النسخ في deliberation_packages.supersededReason (varchar 255). */
const supersededReasonOf = (input: InvalidatePackageInput) =>
  `${input.forced ? "forced" : "material"}:${input.reasons.join(",")}`.slice(0, 255);
const affected = (result: unknown) =>
  (result as Array<{ affectedRows: number }>)[0]?.affectedRows ?? 0;

/**
 * T18 invalidate_package: يجريه المنفّذ وحده بسياق نظام فرعي بعد assessDataChange الجوهري أو المفروض. ينسخ الحزمة
 * السارية (supersededAt/Reason مرة واحدة)، ويلغي الجولة المفتوحة (voided، openKey = NULL) ويبطل أصواتها السارية بـ package_superseded
 * مرة واحدة وحدثها voided في سجل الجولة. وفي awaiting_decision تُعلَّم الجولة المغلقة الجاهزة للقرار needs_represent فلا يُبنى عليها
 * قرار. المداولة needs_represent، والإشعار round_needs_represent من البطاقة (round_chair وround_voters لأحدث جولة).
 */
export const invalidatePackageHandler: TransitionHandler<"invalidate_package"> = async ({
  tx,
  app,
  axes,
  input,
  now,
}) => {
  if (!app) throw new Error("هذه الخطوة تحتاج صف الطلب المقفل.");
  const reason = supersededReasonOf(input);
  const pkg = await latestPackage(tx, app.id);
  if (pkg)
    await tx
      .update(deliberationPackages)
      .set({ supersededAt: now, supersededReason: reason })
      .where(and(eq(deliberationPackages.id, pkg.id), isNull(deliberationPackages.supersededAt)));
  const open = await openRoundFor(tx, app.id);
  let roundId: number | null = null;
  if (open) {
    roundId = open.id;
    const voided = await tx
      .update(deliberationRounds)
      .set({ status: "voided", openKey: null, voidedReason: "package_superseded" })
      .where(and(eq(deliberationRounds.id, open.id), eq(deliberationRounds.status, "open")));
    if (affected(voided) !== 1) throw new Error("تغيّرت الجولة المفتوحة أثناء إلغاء ملف العرض.");
    const votes = await tx
      .update(committeeVotes)
      .set({ invalidatedAt: now, invalidationReason: "package_superseded", activeKey: null })
      .where(and(eq(committeeVotes.roundId, open.id), isNull(committeeVotes.invalidatedAt)));
    await appendRoundEvent(tx, {
      roundId: open.id,
      actorUserId: null,
      kind: "voided",
      detail: {
        reason: "package_superseded",
        packageId: pkg?.id ?? open.packageId,
        forced: input.forced,
        invalidatedVotes: affected(votes),
      },
      now,
    });
  } else if (axes.deliberation === "awaiting_decision") {
    const closed = await latestClosedRound(tx, app.id);
    if (closed && closed.outcome === "decision_ready") {
      roundId = closed.id;
      await tx
        .update(deliberationRounds)
        .set({ outcome: "needs_represent", outcomeReason: "package_superseded" })
        .where(
          and(
            eq(deliberationRounds.id, closed.id),
            eq(deliberationRounds.outcome, "decision_ready")
          )
        );
    }
  }
  const message = input.forced
    ? "أُلغي ملف العرض على اللجنة لأن بيانات الطلب تغيّرت قبل اكتمال التحقق، فيلزم إحالة جديدة."
    : "أُلغي ملف العرض على اللجنة لتغيّر جوهري في بيانات الطلب، فيلزم إحالة جديدة وجولة جديدة.";
  return {
    patch: { deliberation: "needs_represent" },
    event: {
      message,
      metadata: {
        packageId: pkg?.id ?? null,
        roundId,
        forced: input.forced,
        reasons: input.reasons,
      },
    },
    result: { packageId: pkg?.id ?? null, roundId, forced: input.forced },
  };
};

/** تقييم الحزمة المحفوظ بالشكل الذي يُقارن به (totalScore بخانتين)، ومعه outputs لمقارنة التصنيف. */
async function packageEvaluationView(tx: Tx, evaluationId: number) {
  const rows = await tx
    .select({
      outcome: applicationEvaluations.outcome,
      totalScore: applicationEvaluations.totalScore,
      factorResults: applicationEvaluations.factorResults,
      outputs: applicationEvaluations.outputs,
    })
    .from(applicationEvaluations)
    .where(eq(applicationEvaluations.id, evaluationId))
    .limit(1);
  if (!rows[0]) throw new Error(`تقييم ملف العرض ${evaluationId} غير موجود.`);
  return { ...evaluationView(rows[0]), outputs: rows[0].outputs };
}

export async function assessDataChange(request: DataChangeRequest): Promise<DataChangeAssessment> {
  const { tx, app } = request;
  const pkg = await latestPackage(tx, app.id);
  if (!pkg) return { kind: "none" };
  const trigger = {
    triggerTransitionKey: request.trigger.transitionKey,
    triggerActorUserId: request.trigger.actorUserId,
  };
  if (request.forceMaterial) {
    return {
      kind: "material",
      step: step(
        "invalidate_package",
        { reasons: [request.reason ?? "forced"], forced: true, ...trigger },
        invalidatePackageHandler
      ),
    };
  }
  const next = await currentPackageComparable(tx, app, pkg, request.config, request.now);
  const change = isMaterialChange(
    { ...pkg, evaluation: await packageEvaluationView(tx, pkg.evaluationId) },
    next,
    request.config.materialChange
  );
  if (change.material) {
    const reasons = change.reasons as [string, ...string[]];
    return {
      kind: "material",
      step: step(
        "invalidate_package",
        { reasons, forced: false, ...trigger },
        invalidatePackageHandler
      ),
    };
  }
  return {
    kind: "minor",
    packageId: pkg.id,
    reasons: change.reasons.length ? change.reasons : ["revision_only"],
  };
}
