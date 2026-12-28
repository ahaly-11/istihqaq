/**
 * سياق تقييم الشروط والأحكام. مصدر واحد يحمّل ما يمرره كل مستدعٍ لـ evaluateEligibility
 * في ctx، فلا يختلف تقييم خطوة عن إعادة تقييمها (تقييم T12 المحفوظ في الحزمة مقابل reevaluateForPackage في T18، وتقييم اللجنة في T20):
 *  - judgments: الأحكام البشرية السارية (currentJudgments من shared/rules/conditionsV2.ts) **للنسخة المقيَّمة وحدها**: مفتاح الحكم
 *    معرّف شرط داخل نسخة، فحكم سُجّل على نسخة لا يُطبَّق على شرط بالمفتاح نفسه في نسخة أخرى بعد تغيير النسخة؛ يُسجَّل حكم جديد عليها.
 *  - facts: الحقائق غير المنسوخة بفترتها ومصدرها، بترتيب id.
 *  - referenceDate: التاريخ المرجعي للطلب كما **تحفظه الخطوة نفسها**: المستدعي الذي يكتب مرجع النسخة في الخطوة نفسها (T11 وT12
 *    بقاعدة completed_at: completionPinAfterStep يكتب candidate.referenceDate) يمرره في options.referenceDate، وغيره يُقرأ من الصف المحفوظ
 *    (versionReferenceDate، وإلا submittedAt، وإلا لا يُمرَّر). فما يقيَّم به T11/T12 هو ما تقرؤه إعادة التقييم بعدهما.
 *  - evaluationDate: لحظة التقييم يمررها المستدعي (T11/T12: now، وإعادة تقييم الحزمة: createdAt لتقييمها، وT20: لحظة القرار).
 *  - openDecisionCodes: رموز السجل المفتوحة أو بانتظار التأكيد (loadOpenDecisionCodes)، لـ resolveOptionMapping.
 * التاريخ المرجعي لشروط date_compare قرار مفتوح: لا يختار المحرك أحد التاريخين، بل يحسب بهما معًا ما دام
 * referenceBasis = undecided (shared/rules/conditionsV2.ts)، وdecision_required عند اختلافهما.
 * يستدعيه: T11 (applicationLifecycle.recordVerificationHandler)، وT12 (casework.applyPolicyHandler)، وreevaluateForPackage
 * (packageContent.ts، T13 وT18)، وcommitteeEvaluationFor (decisionWorkflow.ts، T20). قراءة فقط، ولا يضع voteCategory أبدًا.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  applicationEvaluations,
  applicationFacts,
  humanJudgments,
  institutionalDecisions,
  policySources,
  supportApplications,
} from "../../drizzle/schema";
import {
  currentJudgments,
  judgmentTargetsOf,
  type ConditionFactV2,
  type PolicyGuidanceSourceV2,
} from "@shared/rules/conditionsV2";
import { EDITABLE_REGISTER_STATUSES, isEditableRegisterStatus } from "../domain/decisionRegister";
import type { EvaluationContext } from "../rules/v2/evaluate";
import type { LockedApplication, Tx } from "./contract";

export type ConditionContext = Pick<
  EvaluationContext,
  "judgments" | "facts" | "referenceDate" | "evaluationDate" | "openDecisionCodes"
>;

/**
 * policyVersionId: النسخة التي يُقيَّم عليها (الأحكام تُصفّى بها). evaluationDate: لحظة التقييم. referenceDate: التاريخ المرجعي الذي تكتبه
 * الخطوة نفسها (candidate.referenceDate في T11/T12)؛ غيابه = من الصف المحفوظ، وnull صريح = لا تاريخ مرجعي.
 */
export type ConditionContextOptions = {
  policyVersionId: number;
  evaluationDate: Date;
  referenceDate?: Date | null;
};

/** التاريخ المرجعي لشروط date_compare: versionReferenceDate ثم submittedAt، وإلا null. */
export const conditionReferenceDate = (
  app: Partial<Pick<LockedApplication, "versionReferenceDate" | "submittedAt">>
): Date | null => app.versionReferenceDate ?? app.submittedAt ?? null;

/**
 * رموز سجل القرارات غير السارية بعد: المفتوحة أو بانتظار التأكيد (EDITABLE_REGISTER_STATUSES)، والمحسومة بتاريخ سريان لاحق (الحسم لا يسري
 * قبل effectiveFrom، decisionBlocksAutomation). المصدر الواحد للمحرك (ctx.openDecisionCodes) ولمدقق النسخ (criteria.ts).
 */
export async function loadOpenDecisionCodes(
  db: Pick<Tx, "select">,
  now: Date = new Date()
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({
      code: institutionalDecisions.code,
      status: institutionalDecisions.status,
      effectiveFrom: institutionalDecisions.effectiveFrom,
    })
    .from(institutionalDecisions)
    .where(inArray(institutionalDecisions.status, [...EDITABLE_REGISTER_STATUSES, "resolved"]));
  return new Set(
    rows
      .filter(
        row =>
          isEditableRegisterStatus(row.status) ||
          (row.effectiveFrom !== null && row.effectiveFrom.getTime() > now.getTime())
      )
      .map(row => row.code)
  );
}

/**
 * لحظة تقييم محفوظ (createdAt): evaluationDate لإعادة تقييمه في الذاكرة (reevaluateForPackage) فلا يتغير الناتج بمرور الوقت وحده.
 * createdAt يكتبه insertEvaluation من evaluatedAt (now الخطوة نفسها)، لا ساعة قاعدة البيانات.
 */
export async function evaluationInstantOf(
  tx: Tx,
  evaluationId: number | null | undefined
): Promise<Date | null> {
  if (!evaluationId) return null;
  const rows = await tx
    .select({ createdAt: applicationEvaluations.createdAt })
    .from(applicationEvaluations)
    .where(eq(applicationEvaluations.id, evaluationId))
    .limit(1);
  return rows[0]?.createdAt ?? null;
}

/**
 * التفسير المعتمد لأحكام نسخة (يسترشد به الموظف مع أمثلة مرجعية): صفوف policy_sources للنسخة التي مفتاحها
 * guidanceSourceKey لشرط أو ضابط بتقييم human_judgment فيها (judgmentTargetsOf)، بترتيب المفتاح. يستدعيه casework.overview لنطاقي
 * casework وall ويعرضه JudgmentCard قبل درج الحكم. لا بيانات طلب فيه، وقراءة فقط.
 */
export async function loadPolicyGuidance(
  db: Pick<Tx, "select">,
  version: { id: number; ruleSchema: unknown }
): Promise<PolicyGuidanceSourceV2[]> {
  const keys = Array.from(
    new Set(judgmentTargetsOf(version.ruleSchema).map(target => target.guidanceSourceKey))
  ).filter(Boolean);
  if (!keys.length) return [];
  const rows = await db
    .select({
      sourceKey: policySources.sourceKey,
      title: policySources.title,
      clauseReference: policySources.clauseReference,
      originalText: policySources.originalText,
      institutionalInterpretation: policySources.institutionalInterpretation,
    })
    .from(policySources)
    .where(
      and(eq(policySources.policyVersionId, version.id), inArray(policySources.sourceKey, keys))
    )
    .orderBy(asc(policySources.sourceKey));
  return rows.map(row => ({
    sourceKey: row.sourceKey,
    title: row.title,
    clauseReference: row.clauseReference ?? null,
    originalText: row.originalText ?? null,
    institutionalInterpretation: row.institutionalInterpretation,
  }));
}

export async function loadConditionContext(
  tx: Tx,
  app: Pick<LockedApplication, "id">,
  options: ConditionContextOptions
): Promise<ConditionContext> {
  const judgmentRows = await tx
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
        eq(humanJudgments.policyVersionId, options.policyVersionId)
      )
    )
    .orderBy(asc(humanJudgments.id));
  const factRows = await tx
    .select({
      id: applicationFacts.id,
      fieldKey: applicationFacts.fieldKey,
      value: applicationFacts.value,
      evidenceState: applicationFacts.evidenceState,
      periodStart: applicationFacts.periodStart,
      periodEnd: applicationFacts.periodEnd,
      sourceKind: applicationFacts.sourceKind,
      supersedesFactId: applicationFacts.supersedesFactId,
    })
    .from(applicationFacts)
    .where(eq(applicationFacts.applicationId, app.id))
    .orderBy(asc(applicationFacts.id));
  const openDecisionCodes = await loadOpenDecisionCodes(tx, options.evaluationDate);
  let referenceDate: Date | null;
  if (options.referenceDate !== undefined) referenceDate = options.referenceDate;
  else {
    const dates = await tx
      .select({
        versionReferenceDate: supportApplications.versionReferenceDate,
        submittedAt: supportApplications.submittedAt,
      })
      .from(supportApplications)
      .where(eq(supportApplications.id, app.id))
      .limit(1);
    referenceDate = conditionReferenceDate(dates[0] ?? {});
  }
  const supersededFacts = new Set(
    factRows.map(row => row.supersedesFactId).filter((id): id is number => typeof id === "number")
  );
  const facts: ConditionFactV2[] = factRows
    .filter(row => !supersededFacts.has(row.id))
    .map(row => ({
      id: row.id,
      fieldKey: row.fieldKey,
      value: row.value,
      evidenceState: row.evidenceState,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      sourceKind: row.sourceKind,
    }));
  return {
    judgments: currentJudgments(judgmentRows),
    facts,
    ...(referenceDate ? { referenceDate } : {}),
    evaluationDate: options.evaluationDate,
    openDecisionCodes,
  };
}
