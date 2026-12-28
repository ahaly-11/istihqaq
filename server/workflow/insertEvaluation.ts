/**
 * الكاتب الوحيد لصفوف application_evaluations. يستدعيه applications.ts وcasework.ts
 * داخل معاملة المنفّذ أو بعد lockApplication، فلا يكتب كل مسار أعمدة التقييم بطريقته.
 * ويكتب معها dataRevision وpreviousEvaluationId وchangeKind وpresentationGate، وengineVersion وboundaryConvention من ruleSchema
 * (evaluationEngineInfo، الهجرة 0019) في كل تقييم، وoutputs إن قدّمه المحرك v2،
 * وتثبيت النسخة على الطلب (versionReferenceDate وversionSelectionRule وversionPinnedAt) إن مُرِّر versionPin، فلا يكتبها مسار اختيار النسخة ولا
 * applications.ts بطريقتهما. التثبيت لا يُكتب فوق تثبيت قائم (versionPinnedAt IS NULL).
 * الكاتب الوحيد لـ application_household_snapshots أيضًا: صف واحد لكل تقييم (UNIQUE evaluationId) إن مُرِّر
 * householdSnapshot (T11 وT12 من loadHouseholdContext)، وللإضافة فقط.
 */
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  applicationEvaluations,
  applicationHouseholdSnapshots,
  supportApplications,
} from "../../drizzle/schema";
import type { VersionPin } from "@shared/workflow/versioning";
import type { EligibilityEvaluation } from "../rulesEngine";
import type { Tx } from "./contract";
import type { HouseholdSnapshotInput } from "./householdContext";

export const EVALUATION_CHANGE_KINDS = [
  "initial",
  "changed_fact",
  "correction",
  "reverification",
  "appeal",
  "version_reselected",
] as const;
export type EvaluationChangeKind = (typeof EVALUATION_CHANGE_KINDS)[number];

/**
 * بوابة العرض كما تُحفظ في presentationGate. amountBelowMinimum: مبلغ النفقة الجدولي دون الحد
 * الأدنى في النسخة، فلا تستحق الأسرة النفقة ولا يُعرض الطلب أيًا كانت النقاط (reachable = false).
 */
export type PresentationGateSnapshot = {
  preVoteScore: number;
  maxVoteScore: number;
  finalThreshold: number;
  reachable: boolean;
  mode: "none" | "score_reachable";
  amountBelowMinimum?: true;
};

export type InsertEvaluationInput = {
  applicationId: number;
  policyVersionId: number;
  /** ruleSchema للنسخة: يُشتق منه إصدار المحرك واصطلاح الحدود. */
  ruleSchema: unknown;
  /** ناتج المحرك. إن حمل outputs (v2) ولم يُمرَّر outputs صراحة أُخذ منه: فلا يُحفظ تقييم v2 بلا مخرجاته لأن كاتبه نسي تمريرها. */
  evaluation: Pick<EligibilityEvaluation, "factors" | "totalScore" | "outcome" | "explanation"> & {
    outputs?: unknown;
  };
  /** البيانات التي قُيّمت فعلًا (applicantData أو verifiedData أو بيانات الحقائق). */
  dataSnapshot: Record<string, unknown>;
  isPreliminary: boolean;
  /** null للنظام. */
  calculatedByUserId: number | null;
  /** support_applications.dataRevision الذي قُيّمت عليه البيانات (شرط «تقييم حديث» في T13 وT20). */
  dataRevision: number;
  changeKind: EvaluationChangeKind;
  /**
   * لحظة التقييم: now الخطوة نفسها التي مُرِّرت evaluationDate لـ loadConditionContext، وتُكتب createdAt بثوانٍ كاملة
   * (wholeSeconds، كما يفعل المنفّذ). evaluationInstantOf يقرؤها لإعادة تقييم الحزمة (T13 وT18)، فلا تُقيَّم إعادة التقييم بساعة قاعدة
   * البيانات (defaultNow) حين تختلف عن now (انحراف الساعتين، أو now محقون في runTransitions والمهام والاختبارات).
   */
  evaluatedAt: Date;
  /** "latest" (الافتراضي): آخر تقييم للطلب نفسه بالمعرّف، أو null للأول. */
  previousEvaluationId?: number | null | "latest";
  presentationGate?: PresentationGateSnapshot | null;
  /**
   * ناتج المحرك v2 بأجزائه المستقلة {eligibility, conditions, classification, amount, decisionRequired[]}. NULL لـ v1.
   * إن غاب (undefined) يُشتق من evaluation.outputs (الجذر في T11 وT20i)؛ وnull الصريح يبقى null.
   */
  outputs?: unknown;
  /**
   * تثبيت النسخة على الطلب مع هذا التقييم: T02 من versionSelection.policyForIntake، ولقاعدة completed_at أول اكتمال للتحقق.
   * pinnedAt = null: مرجع مؤقت يُحدَّث حتى التثبيت. لا يُكتب إن كانت النسخة مثبتة من قبل.
   */
  versionPin?: VersionPin | null;
  /** لقطة الأسرة بتاريخ التقييم (loadHouseholdContext(...).snapshot)، تُكتب بـ evaluationId هذا التقييم. غيابها = طلب بلا أسرة. */
  householdSnapshot?: HouseholdSnapshotInput | null;
};

export type EngineInfo = { engineVersion: string; boundaryConvention: string };

/** v1 تعني legacy_closed دائمًا، وv2 تعلن اصطلاحها في ruleSchema.boundaryConvention. */
export function evaluationEngineInfo(ruleSchema: unknown): EngineInfo {
  const schema = (ruleSchema ?? {}) as { schemaVersion?: unknown; boundaryConvention?: unknown };
  if (schema.schemaVersion === 2)
    return {
      engineVersion: "2.0",
      boundaryConvention:
        typeof schema.boundaryConvention === "string"
          ? schema.boundaryConvention
          : "lower_inclusive_upper_exclusive",
    };
  return { engineVersion: "1", boundaryConvention: "legacy_closed" };
}

/** المخرجات المحفوظة: outputs الممرر صراحة، وإلا outputs ناتج المحرك نفسه، وإلا NULL. */
export function evaluationOutputsOf(
  input: Pick<InsertEvaluationInput, "outputs" | "evaluation">
): unknown {
  if (input.outputs !== undefined) return input.outputs;
  return input.evaluation.outputs ?? null;
}

export async function insertEvaluation(
  tx: Tx,
  input: InsertEvaluationInput
): Promise<{
  id: number;
  previousEvaluationId: number | null;
  engine: EngineInfo;
  versionPinned: boolean;
}> {
  if (!Number.isInteger(input.dataRevision) || input.dataRevision < 0)
    throw new Error("dataRevision للتقييم عدد صحيح غير سالب.");
  if (!(input.evaluatedAt instanceof Date) || Number.isNaN(input.evaluatedAt.getTime()))
    throw new Error("evaluatedAt للتقييم تاريخ صالح (now الخطوة).");
  let previousEvaluationId: number | null;
  if (input.previousEvaluationId === undefined || input.previousEvaluationId === "latest") {
    const latest = await tx
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, input.applicationId))
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    previousEvaluationId = latest[0]?.id ?? null;
  } else previousEvaluationId = input.previousEvaluationId;
  const engine = evaluationEngineInfo(input.ruleSchema);
  const created = await tx.insert(applicationEvaluations).values({
    applicationId: input.applicationId,
    policyVersionId: input.policyVersionId,
    dataSnapshot: input.dataSnapshot,
    factorResults: input.evaluation.factors,
    totalScore: Number(input.evaluation.totalScore ?? 0).toFixed(2),
    outcome: input.evaluation.outcome,
    explanation: input.evaluation.explanation,
    isPreliminary: input.isPreliminary ? 1 : 0,
    calculatedByUserId: input.calculatedByUserId,
    dataRevision: input.dataRevision,
    previousEvaluationId,
    changeKind: input.changeKind,
    presentationGate: input.presentationGate ?? null,
    engineVersion: engine.engineVersion,
    boundaryConvention: engine.boundaryConvention,
    outputs: evaluationOutputsOf(input),
    createdAt: new Date(Math.floor(input.evaluatedAt.getTime() / 1000) * 1000),
  });
  const id = Number((created as unknown as Array<{ insertId: number }>)[0].insertId);
  const household = input.householdSnapshot;
  if (household)
    await tx.insert(applicationHouseholdSnapshots).values({
      applicationId: input.applicationId,
      householdId: household.householdId,
      evaluationId: id,
      snapshot: household.snapshot,
      membersCount: household.membersCount,
      dependentsCount: household.dependentsCount,
      childrenCount: household.childrenCount,
      regularMonthlyIncome: null,
      healthTopMemberId: household.healthTopMemberId,
      createdAt: new Date(Math.floor(input.evaluatedAt.getTime() / 1000) * 1000),
    });
  const versionPinned = input.versionPin
    ? await writeVersionPin(tx, input.applicationId, input.versionPin)
    : false;
  return { id, previousEvaluationId, engine, versionPinned };
}

/**
 * يكتب مراجع اختيار النسخة على الطلب ما لم تكن مثبتة (versionPinnedAt IS NULL). يعيد true إن كتب. لا يمس state ولا المحاور، فلا يخالف
 * عقد كتّاب support_applications (server/appendOnly.contract.test.ts). selectedPolicyVersionId يكتبه معالج البطاقة عبر applicationColumns.
 */
export async function writeVersionPin(
  tx: Tx,
  applicationId: number,
  pin: VersionPin
): Promise<boolean> {
  const result = await tx
    .update(supportApplications)
    .set({
      versionReferenceDate: pin.referenceDate,
      versionSelectionRule: pin.rule,
      versionPinnedAt: pin.pinnedAt,
    })
    .where(
      and(eq(supportApplications.id, applicationId), isNull(supportApplications.versionPinnedAt))
    );
  const header = (Array.isArray(result) ? result[0] : result) as { affectedRows?: number };
  return Number(header?.affectedRows ?? 0) === 1;
}

/**
 * T31 move_to_successor_version: استثناء صريح من «التثبيت لا يُكتب فوق تثبيت قائم» لهذا
 * المسار وحده: نقل الطلب إلى النسخة التالية بعد إيقاف القبول على نسخته بمصير «تُعاد الدراسة». يبقى هذا الملف الكاتب الوحيد لأعمدة التثبيت:
 *  - versionReferenceDate لا يتغير: المدد تُحسب إلى تاريخ تقديم الطلب، فالنقل لا يغيّر التاريخ المرجعي.
 *  - versionPinnedAt = now للطلب المثبت من قبل (التثبيت على النسخة الجديدة الآن)، ويبقى null لطلب قاعدة completed_at المؤقت.
 * الشرط: الطلب ما زال على fromVersionId (selectedPolicyVersionId يكتبه المعالج عبر applicationColumns في UPDATE المنفّذ نفسه). يعيد true إن كتب.
 */
export async function repinVersion(
  tx: Tx,
  applicationId: number,
  fromVersionId: number,
  now: Date
): Promise<boolean> {
  const result = await tx
    .update(supportApplications)
    .set({ versionPinnedAt: new Date(Math.floor(now.getTime() / 1000) * 1000) })
    .where(
      and(
        eq(supportApplications.id, applicationId),
        eq(supportApplications.selectedPolicyVersionId, fromVersionId),
        isNotNull(supportApplications.versionPinnedAt)
      )
    );
  const header = (Array.isArray(result) ? result[0] : result) as { affectedRows?: number };
  return Number(header?.affectedRows ?? 0) === 1;
}
