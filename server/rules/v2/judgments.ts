/**
 * الأحكام البشرية كما يقرؤها المحرك v2.
 * currentJudgments (الأحدث غير المنسوخ لكل مفتاح ونطاق ومرجع) في shared/rules/conditionsV2.ts للمنسق، ولا تُكتب هنا مرة ثانية؛ والأحكام
 * تصل في ctx.judgments من loadConditionContext للنسخة المقيَّمة وحدها. هنا القراءة وحدها: الحكم يُقرأ بـ (judgmentKey، موضوع
 * الشرط، null) لأن المحرك بلا جداول أفراد ولا بنود، فحكم بنطاق آخر أو بمرجع لفرد لا يُطبَّق على الشرط.
 */
import {
  judgmentTruth,
  type ConditionSubject,
  type EvidenceSufficiency,
  type JudgmentForEngine,
  type Truth,
} from "@shared/rules/conditionsV2";

/** الحكم الساري بالمفتاح والنطاق والمرجع معًا (null = بلا مرجع)، أو null إن لم يُسجَّل. */
export function judgmentFor(
  judgments: readonly JudgmentForEngine[],
  judgmentKey: string,
  scope: ConditionSubject,
  scopeRefId: number | null
): JudgmentForEngine | null {
  return (
    judgments.find(
      judgment =>
        judgment.judgmentKey === judgmentKey &&
        judgment.scope === scope &&
        (judgment.scopeRefId ?? null) === scopeRefId
    ) ?? null
  );
}

/**
 * ما يعطيه الحكم للشرط أو الضابط: الحقيقة (judgmentTruth، وبلا حكم unknown: «لا تكفي علامة نعم»، ولا تُفترض)، وكفاية الدليل
 * (requiresEvidence: دليل واحد على الأقل وإلا insufficient، وغيره not_required: الحكم المسبب نفسه هو المعتمد)، ومعرّف الحكم للتتبع.
 */
export function judgmentAssessment(
  judgment: JudgmentForEngine | null,
  requiresEvidence: boolean
): { truth: Truth; evidence: EvidenceSufficiency; judgmentId?: number } {
  const evidence: EvidenceSufficiency = !requiresEvidence
    ? "not_required"
    : judgment && judgment.evidenceCount > 0
      ? "sufficient"
      : "insufficient";
  if (!judgment) return { truth: "unknown", evidence };
  return { truth: judgmentTruth(judgment.result), evidence, judgmentId: judgment.id };
}
