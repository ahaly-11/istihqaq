/**
 * الضوابط في المحرك v2: لا تتحول إلى نقاط، وتُعرض باتجاهها وقوتها، ولا يمنع إلا الملزم نصًا.
 * الضابط يُقيَّم بالطبقات الثلاث نفسها للشرط (assessItem)، ويُعرض باتجاهه وقوته للباحث واللجنة
 * ولا أثر له: لا effect ولا نقاط ولا منع ولا طلب دليل، ولو كانت قوته ملزمة. عدّاد «نعم» فيه للمعلومة فقط.
 */
import type { ControlOutcomeV2, ControlV2 } from "@shared/rules/conditionsV2";
import {
  assessItem,
  assessmentExplanationAr,
  judgmentRequestOf,
  optionalAssessmentFields,
  type ConditionInput,
  type PendingItemDecision,
} from "./conditions";

export function evaluateControl(
  control: ControlV2,
  input: ConditionInput,
  pending?: PendingItemDecision
): ControlOutcomeV2 {
  const assessment = assessItem(control, input, pending);
  return {
    id: control.id,
    label: control.label,
    sourceKey: control.sourceKey,
    subject: control.subject,
    evaluationKind: control.evaluation?.kind,
    ...judgmentRequestOf(control.evaluation),
    strength: control.strength,
    direction: control.direction,
    applicability: assessment.applicability,
    truth: assessment.truth,
    evidence: assessment.evidence,
    ...optionalAssessmentFields(assessment),
    explanationAr: `${assessmentExplanationAr(assessment)} ضابط يُعرض باتجاهه وقوته، بلا نقاط ولا منع.`,
  };
}
