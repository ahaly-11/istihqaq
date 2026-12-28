/**
 * حساب اللقطة الذهبية لمحرك v1 (يستعمله اختبار golden.v1.test.ts، وبه كُتب golden.v1.json).
 * المقارنة على JSON.stringify نفسه (ترتيب المفاتيح جزء من التطابق الحرفي)، وتُحفظ بصمة sha256 مختصرة لكل مدخل، والنتيجة كاملة
 * لحدود النفقة والإيجار في مرحلة المتقدم.
 */
import { createHash } from "node:crypto";
import type { EligibilityEvaluation, EligibilityRuleSchema, EvaluationStage } from "./evaluate";
import {
  BOUNDARY_INPUTS,
  EDGE_RULE,
  GOLDEN_SEED,
  GOLDEN_STAGES,
  GAP_RULE,
  randomGoldenInputs,
  SEED_LOCAL_NAFAQA_RULE,
  SEED_LOCAL_RENT_RULE,
} from "./goldenInputs";

export type GoldenEvaluator = (
  rule: EligibilityRuleSchema,
  data: Record<string, unknown>,
  stage?: EvaluationStage
) => EligibilityEvaluation;
export type GoldenSnapshot = {
  seed: number;
  inputCount: number;
  hashes: Record<string, Record<string, string[]>>;
  full: Record<string, unknown[]>;
};

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

export function computeGolden(
  evaluate: GoldenEvaluator,
  templates: Record<string, EligibilityRuleSchema>
): GoldenSnapshot {
  const rules: Record<string, EligibilityRuleSchema> = {
    ...Object.fromEntries(
      Object.entries(templates).map(([key, rule]) => [`template:${key}`, rule])
    ),
    "seed-local:nafaqa": SEED_LOCAL_NAFAQA_RULE,
    "seed-local:rent": SEED_LOCAL_RENT_RULE,
    "test:gap": GAP_RULE,
    "test:edge": EDGE_RULE,
  };
  const inputs = [...BOUNDARY_INPUTS, ...randomGoldenInputs(200, GOLDEN_SEED)];
  const hashes: GoldenSnapshot["hashes"] = {};
  for (const [key, rule] of Object.entries(rules)) {
    hashes[key] = {};
    for (const stage of GOLDEN_STAGES)
      hashes[key][stage] = inputs.map(data => digest(evaluate(rule, structuredClone(data), stage)));
  }
  const full = Object.fromEntries(
    ["template:nafaqa", "template:rent"].map(key => [
      key,
      BOUNDARY_INPUTS.map(data =>
        JSON.parse(JSON.stringify(evaluate(rules[key], structuredClone(data), "applicant")))
      ),
    ])
  );
  return { seed: GOLDEN_SEED, inputCount: inputs.length, hashes, full };
}
