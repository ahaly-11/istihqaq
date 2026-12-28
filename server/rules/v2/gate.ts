/**
 * بوابة العرض: تقرر حسابيًا هل يمكن لطلب أن يبلغ حد القبول بعد التصويت، فلا يُعرض على اللجنة طلب لا يبلغه مهما صوّتت.
 * عليها يقوم فحصا الدخول presentation_gate_reachable (T13) وpresentation_gate_unreachable (T21)، وتُحفظ لقطتها في الحزمة
 * وفي التقييم. التنفيذ حسابي صريح (preVoteScoreOf ثم presentationGate)، ولا يتغير شكل PresentationGateSnapshot.
 *
 * يُعرض على اللجنة كل من يستطيع بلوغ الحد بعد إضافة أقصى نقاط التصويت (40 فأكثر قبل التصويت في النفقة)، ويُطبق حد 65 على
 * المجموع النهائي من 100. والقرار النهائي بشري دائمًا: البوابة لا تقرر، بل تفتح T13 أو T21.
 */
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import { voteCategoryScore, type VotePolicy } from "@shared/workflow/votePolicy";
import type { PresentationGateConfig } from "@shared/workflow/workflowConfig";
import type { PresentationGateSnapshot } from "../../workflow/insertEvaluation";
import { addPoints } from "../points";
import { V2_BOUNDARY_CONVENTION } from "./evaluate";

const finite = (value: unknown): number | null => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
};

/** فئات الجولة التي يحقنها T20 قيمةً لعامل التصويت في v1 (committeeVoteValue)، فتُعرف بها نتيجة عامل التصويت في factorResults. */
const V1_VOTE_VALUES = new Set(["unanimous", "majority", "minority"]);

/** آثار شريحة v1 المطابقة التي يبقى معها المجموع محسومًا: score تُحتسب نقاطها، وhard_block يمنع ولا يُنقص رقمًا يُبنى عليه عرض. */
const V1_DETERMINATE_EFFECTS = new Set(["score", "hard_block"]);

type StoredFactorResult = {
  factorId?: unknown;
  value?: unknown;
  score?: unknown;
  status?: unknown;
  effectType?: unknown;
};

/** صف تقييم v2 بحسب سياق المحرك المحفوظ (0019): engineVersion يبدأ بـ 2، أو الاصطلاح نصف المفتوح المعلن. */
const isV2Row = (evaluation: {
  engineVersion?: string | null;
  boundaryConvention?: string | null;
}) =>
  (typeof evaluation.engineVersion === "string" &&
    evaluation.engineVersion.trim().startsWith("2")) ||
  evaluation.boundaryConvention === V2_BOUNDARY_CONVENTION;

/**
 * صف تقييم v2 محفوظ بلا outputs بمخطط 2: بوابته null وحواجب «قرار مطلوب» فيه غير مرئية، فلا تُبنى عليه إحالة ولا حجب.
 * يشتق insertEvaluation المخرجات من ناتج المحرك، فلا ينشأ هذا الصف إلا من كاتب قديم أو outputs:null صريح؛ ويُرفض مغلقًا
 * في T13 (casework.referToCommittee) وفي no_decision_blockers.
 */
export const V2_EVALUATION_WITHOUT_OUTPUTS_MESSAGE =
  "آخر تقييم لهذا الطلب لا يحمل مخرجات محرك السياسة الحالي. أعد قراءة السياسة من مساحة دراسة الحالة ثم أحل الطلب.";
export const isV2EvaluationWithoutOutputs = (row: {
  engineVersion?: string | null;
  boundaryConvention?: string | null;
  outputs?: unknown;
}): boolean =>
  isV2Row(row) &&
  (row.outputs as { schemaVersion?: unknown } | null | undefined)?.schemaVersion !== 2;

/**
 * مجموع النقاط قبل التصويت من تقييم محفوظ أو محسوب. لا يُرجع رقمًا إلا وهو محسوم، وإلا null (T13 يقبل وT21 لا يقبل):
 *  - v2 بمخرجاته: outputs.eligibility.preVoteScore (المجموع بعد استبعاد عامل التصويت صراحة) إن كان preVoteDeterminate، وإلا null.
 *  - v2 محفوظ بلا outputs (مستدعٍ لم يمرر outputs إلى insertEvaluation): null دائمًا، لا totalScore، لأن شرائح القرارات المعلقة
 *    تعطي 0 نقطة ولا يُعرف من totalScore وحده أنها لم تُحسم. يُعرف الصف من engineVersion أو boundaryConvention.
 *  - v1: totalScore ناقصًا نقاط عامل التصويت إن حملها التقييم: T20 يحفظ تقييم مرحلة اللجنة غير مبدئي، فيكون أحدث تقييم
 *    ملتزم بعد إعادة الفتح (T22) وفيه نقاط التصويت. عامل التصويت في v1 هو committeeVote أو ما قيمته فئة جولة محقونة (unanimous/majority/
 *    minority)، والمدقق لا ينشر عامل لجنة إلا على حقل committeeVote ولا بوابة لـ v1 إلا بعامل معرّفه committeeVote.
 * ومثل preVoteDeterminate في v2: أي عامل غير التصويت ليس matched (missing، أو unmatched كعمر 19 خارج الشرائح
 * أو not_applicable لمرحلة لم تحن، أو حالة مجهولة) = null لا رقم مخمَّن. factorResults أو factors غير مصفوفة = null.
 *    وكذلك عامل مطابق أثر شريحته evidence_request أو referral أو مجهول: مقيّم v1 يُسقط نقاطه فالمجموع ناقص، وإلا حجبت
 *    البوابة وفُتح T21 (عدم عرض نهائي) على رقم أقل من حقيقته؛ T21 لا يفحص الأدلة المعلقة ولا الإحالات (بطاقة T21 في shared/workflow/transitions.ts).
 * الحقول الإضافية اختيارية، فالتوقيع لم يتغير للمستدعين (يمررون صف application_evaluations كاملًا أو التقييم المحسوب).
 */
export function preVoteScoreOf(evaluation: {
  totalScore: number | string | null | undefined;
  outputs?: unknown;
  engineVersion?: string | null;
  boundaryConvention?: string | null;
  factorResults?: unknown;
  factors?: unknown;
}): number | null {
  const outputs = evaluation.outputs as
    | {
        schemaVersion?: unknown;
        eligibility?: { preVoteScore?: unknown; preVoteDeterminate?: unknown };
      }
    | null
    | undefined;
  if (outputs?.schemaVersion === 2)
    return outputs.eligibility?.preVoteDeterminate === true
      ? finite(outputs.eligibility.preVoteScore)
      : null;
  if (isV2Row(evaluation)) return null;
  const total = finite(evaluation.totalScore);
  if (total === null) return null;
  const factors = evaluation.factors ?? evaluation.factorResults;
  if (factors === undefined || factors === null) return total;
  if (!Array.isArray(factors)) return null;
  let voteScore = 0;
  for (const item of factors as StoredFactorResult[]) {
    if (!item || typeof item !== "object") return null;
    const isVote =
      item.factorId === "committeeVote" ||
      (item.status === "matched" &&
        typeof item.value === "string" &&
        V1_VOTE_VALUES.has(item.value));
    if (isVote) {
      if (item.status === "matched") voteScore = addPoints(voteScore, finite(item.score) ?? 0);
      continue;
    }
    // عامل ما قبل التصويت غير مطابق (missing أو unmatched أو not_applicable لمرحلة لم تحن أو حالة مجهولة) = المجموع غير محسوم.
    if (item.status !== "matched") return null;
    // مطابق بأثر غير نقطي (evidence_request أو referral أو مجهول) يُسقط مقيّم v1 نقاط شريحته (v1/evaluate.ts score=0)، فالمجموع
    // ناقص لا محسوم. hard_block محسوم (أثره المنع)، وغياب effectType (صفوف سبقت الآثار) = نقاط.
    if (
      item.effectType !== undefined &&
      item.effectType !== null &&
      !V1_DETERMINATE_EFFECTS.has(item.effectType as string)
    )
      return null;
  }
  return addPoints(total, -voteScore);
}

/** رسالة رفض الإحالة (T13) حين يمنع العرضَ مبلغُ النفقة دون الحد الأدنى، لا النقاط. */
export const BELOW_MINIMUM_GATE_MESSAGE =
  "مبلغ النفقة حسب الجدول دون أقل مبلغ للنفقة في المعيار، فلا تستحق الأسرة النفقة ولا يُعرض الطلب على اللجنة. يسجّل الرئيس قرار عدم العرض بهذا السبب.";

/** هل مبلغ النفقة الجدولي في مخرج التقييم دون الحد الأدنى للنسخة (outputs.amount.belowMinimum)؟ */
export function amountBelowMinimumOf(
  evaluation: { outputs?: unknown } | null | undefined
): boolean {
  const outputs = evaluation?.outputs as
    { schemaVersion?: unknown; amount?: { belowMinimum?: unknown } | null } | null | undefined;
  return outputs?.schemaVersion === 2 && outputs.amount?.belowMinimum === true;
}

/**
 * لقطة البوابة لتقييم (تُحفظ في application_evaluations.presentationGate عبر insertEvaluation، وتُجمَّد في الحزمة).
 * mode none: لا بوابة (المنتجات بلا نقاط)، فـ reachable = true دائمًا.
 * score_reachable: reachable = preVoteScore + maxVoteScore >= finalThreshold.
 * null: البوابة مفعّلة والنقاط غير محسوبة؛ T13 يقبلها (reachable !== false) وT21 لا يقبلها (reachable === false)، فلا يُرفض طلب بلا رقم.
 * amountBelowMinimum: مبلغ النفقة دون الحد الأدنى يمنع العرض أيًا كانت النقاط، فيُفتح T21 (قرار عدم عرض بشري بسببه).
 */
export function presentationGate(input: {
  preVoteScore: number | null;
  config: PresentationGateConfig;
  amountBelowMinimum?: boolean;
}): PresentationGateSnapshot | null {
  if (input.amountBelowMinimum) {
    const scored =
      input.config.mode === "score_reachable"
        ? input.config
        : { maxVoteScore: 0, finalThreshold: 0 };
    return {
      mode: input.config.mode,
      preVoteScore: input.preVoteScore ?? 0,
      maxVoteScore: scored.maxVoteScore,
      finalThreshold: scored.finalThreshold,
      reachable: false,
      amountBelowMinimum: true,
    };
  }
  if (input.config.mode === "none")
    return {
      mode: "none",
      preVoteScore: input.preVoteScore ?? 0,
      maxVoteScore: 0,
      finalThreshold: 0,
      reachable: true,
    };
  if (input.preVoteScore === null) return null;
  const { maxVoteScore, finalThreshold } = input.config;
  return {
    mode: "score_reachable",
    preVoteScore: input.preVoteScore,
    maxVoteScore,
    finalThreshold,
    reachable: addPoints(input.preVoteScore, maxVoteScore) >= finalThreshold,
  };
}

/** هل تمنع البوابة العرض؟ (T13 يرفض بـ presentation_gate_below، وT21 يشترطه). null وmode none لا يمنعان. */
export const presentationGateBlocks = (
  snapshot: PresentationGateSnapshot | null | undefined
): boolean => snapshot?.reachable === false;

/**
 * المجموع النهائي بعد التصويت: preVoteScore + نقاط فئة الجولة من scoreMapping. null إن لم تُحوَّل الفئة إلى نقاط (تعادل، أو
 * نصاب، أو أساس إجماع غير محسوم: decision_required)، أو بلا scoreMapping، أو بلا نقاط قبل التصويت.
 */
export function finalScoreWithVote(
  preVoteScore: number | null,
  category: RoundResultCategory | null | undefined,
  scoreMapping: VotePolicy["scoreMapping"]
): number | null {
  const vote = voteCategoryScore(category, scoreMapping);
  return preVoteScore === null || vote === null ? null : addPoints(preVoteScore, vote);
}

/** هل يبلغ المجموع النهائي حد البوابة؟ null لمجموع غير محسوب أو بوابة بلا حد (mode none). */
export function meetsFinalThreshold(
  finalScore: number | null,
  config: PresentationGateConfig
): boolean | null {
  if (config.mode === "none" || finalScore === null) return null;
  return finalScore >= config.finalThreshold;
}
