/**
 * الميزات المفعّلة في المنفّذ. المصدر الثابت WORKFLOW_ACTIVE_FEATURES في
 * shared/workflow/transitions.ts، والتجاوز للاختبار وحده: اختبارات الأسرة وقرار البنود تفعّل «الأسرة والسقف» حول
 * نداء بعينه، دون تفعيلها للنظام كله. خارج NODE_ENV=test يرمي التجاوز، فلا تفعّله صورة الإنتاج ولا الطرفي.
 */
import { WORKFLOW_ACTIVE_FEATURES, type WorkflowFeature } from "@shared/workflow/transitions";

let override: readonly WorkflowFeature[] | null = null;

/** WORKFLOW_ACTIVE_FEATURES، أو التجاوز في الاختبار. يقرؤه المنفّذ في كل خطوة (activeEntryChecksFor). */
export function activeWorkflowFeatures(): readonly WorkflowFeature[] {
  return override ?? WORKFLOW_ACTIVE_FEATURES;
}

/** NODE_ENV=test وحده؛ في غيره يرمي. يعيد التجاوز السابق بعد fn ولو رمت. */
export async function withWorkflowFeaturesForTest<T>(
  features: readonly WorkflowFeature[],
  fn: () => Promise<T>
): Promise<T> {
  if (process.env.NODE_ENV !== "test")
    throw new Error("تجاوز ميزات المنفّذ للاختبار وحده (NODE_ENV=test).");
  const previous = override;
  override = [...features];
  try {
    return await fn();
  } finally {
    override = previous;
  }
}
