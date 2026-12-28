import { createHash } from "node:crypto";
import { canonicalJson } from "../workflow/contract";

export type PolicyVersionStatus = "draft" | "published" | "retired";

export function nextPolicyVersion(history: number[]) {
  return Math.max(0, ...history) + 1;
}

export function canPublishPolicyVersion(status: PolicyVersionStatus) {
  return status === "draft";
}

/**
 * بصمة محتوى النسخة المنشورة (criteria_policy_versions.contentHash، الترحيل 0019): sha256 للـ JSON المعياري (مفاتيح مرتبة
 * بلا undefined) للأجزاء الأربعة المنشورة. الجداول المشتركة تُنسخ داخل ruleSchema عند الحفظ، فتعديل المكوّن المشترك بعدها لا يغيّر هذه
 * البصمة؛ وترتيب المفاتيح لا يغيّرها. workflowSchema = NULL يُحسب null صريحًا (الافتراضيات الآمنة جزء من معنى النسخة).
 */
export function policyContentHash(version: {
  fieldSchema: unknown;
  ruleSchema: unknown;
  explanationSchema: unknown;
  workflowSchema: unknown;
}): string {
  const content = {
    fieldSchema: version.fieldSchema ?? null,
    ruleSchema: version.ruleSchema ?? null,
    explanationSchema: version.explanationSchema ?? null,
    workflowSchema: version.workflowSchema ?? null,
  };
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

/**
 * بصمة مرافقات النسخة: قاعدة المنفعة ومصادر النص، وهما خارج policyContentHash (البصمة المخزنة لا تتغير بهما). يقارنها النشر
 * بين لحظة الفحص وإعادة القراءة تحت قفل صف النسخة، فتعديل قاعدة المنفعة أو المصادر من محرر ثالث بعد الفحص يرفض النشر كتعديل المحتوى نفسه.
 * الطوابع الزمنية لا تدخلها، والمصادر مرتبة بالمعرّف.
 */
export function policyCompanionHash(companions: {
  benefitRule: Record<string, unknown> | null | undefined;
  sources: ReadonlyArray<Record<string, unknown>>;
}): string {
  const strip = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== "createdAt" && key !== "updatedAt")
    );
  const sources = [...companions.sources]
    .sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0))
    .map(strip);
  return createHash("sha256")
    .update(
      canonicalJson({
        benefitRule: companions.benefitRule ? strip(companions.benefitRule) : null,
        sources,
      })
    )
    .digest("hex");
}

export type EffectiveWindow = { effectiveFrom: Date; effectiveTo: Date | null };

/** نافذة السريان نصف مفتوحة [effectiveFrom, effectiveTo) و effectiveTo = null بلا نهاية. النافذة الصفرية (from >= to) لا تحوي شيئًا. */
export const windowIsEmpty = (window: EffectiveWindow) =>
  window.effectiveTo !== null && window.effectiveTo.getTime() <= window.effectiveFrom.getTime();
export const windowContains = (window: EffectiveWindow, at: Date) =>
  !windowIsEmpty(window) &&
  window.effectiveFrom.getTime() <= at.getTime() &&
  (window.effectiveTo === null || at.getTime() < window.effectiveTo.getTime());

/** تداخل نافذتين (criteria.publish يمنعه): a.from < b.to و b.from < a.to. التعاقب a.to = b.from ليس تداخلًا، والصفرية لا تتداخل. */
export function windowsOverlap(a: EffectiveWindow, b: EffectiveWindow): boolean {
  if (windowIsEmpty(a) || windowIsEmpty(b)) return false;
  const aEndsAfterBStarts =
    a.effectiveTo === null || a.effectiveTo.getTime() > b.effectiveFrom.getTime();
  const bEndsAfterAStarts =
    b.effectiveTo === null || b.effectiveTo.getTime() > a.effectiveFrom.getTime();
  return aEndsAfterBStarts && bEndsAfterAStarts;
}
