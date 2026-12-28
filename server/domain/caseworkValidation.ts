import {
  FACT_SOURCE_KINDS,
  type FactChangeKind,
  type FactSourceKind,
} from "@shared/workflow/versioning";

/** سبب تغيير حقيقة بمصدر أدنى: 10 أحرف على الأقل، يُحفظ في حدث الكتابة. */
export const CHANGE_RATIONALE_MIN = 10;

/** قوة المصدر: رسمي 3 ثم مستند 2 ثم إقرار 1، وبلا مصدر 0 (عكس factSourceRank الذي الأصغر فيه أعلى). */
const sourceAuthority = (kind: FactSourceKind | null | undefined): number =>
  kind ? FACT_SOURCE_KINDS.length - FACT_SOURCE_KINDS.indexOf(kind) : 0;

/**
 * إحلال حقيقة محل أخرى (supersedesFactId): المفتاح نفسه، ورتبة المصدر الجديد لا تقل عن رتبة المنسوخة، وإلا لزمت
 * changeKind (تغيّرت الحقيقة أو تصحيح) مع سبب مكتوب، حتى لا ينزل مصدر رسمي إلى إقرار بصمت. الانتماء للطلب وعدم النسخ السابق يفحصهما الموجّه تحت القفل.
 */
export function supersessionIssue(input: {
  superseded: { fieldKey: string; sourceKind: FactSourceKind | null };
  fieldKey: string;
  sourceKind?: FactSourceKind | null;
  changeKind?: FactChangeKind | null;
  changeRationale?: string | null;
}): string | null {
  if (input.superseded.fieldKey !== input.fieldKey)
    return "الحقيقة المراد استبدالها لمفهوم آخر. يُستبدل ما كان لمفتاح الحقيقة نفسه فقط.";
  if (sourceAuthority(input.sourceKind) >= sourceAuthority(input.superseded.sourceKind))
    return null;
  if (!input.changeKind)
    return "مصدر الحقيقة الجديدة أدنى رتبة من مصدر الحقيقة المستبدلة. اختر سبب التغيير (تغيّرت الحقيقة أو تصحيح) واكتب مبرره.";
  if ((input.changeRationale?.trim().length ?? 0) < CHANGE_RATIONALE_MIN)
    return `اكتب مبرر تغيير الحقيقة في ${CHANGE_RATIONALE_MIN} أحرف على الأقل.`;
  return null;
}

export type FactValueKind = "declared" | "verified" | "derived" | "human_judgment";
export type FactEvidenceState = "declared" | "pending_verification" | "verified" | "conflicting";

export function factInputIssue(input: {
  valueKind: FactValueKind;
  evidenceState: FactEvidenceState;
  isPolicyValue: boolean;
  policyRationale?: string | null;
}): string | null {
  if (input.valueKind === "declared" && input.evidenceState === "verified")
    return "لا يمكن وصف قيمة مصرح بها بأنها موثقة؛ سجل القيمة الموثقة كسجل مستقل.";
  if (input.valueKind === "verified" && input.evidenceState === "declared")
    return "القيمة الموثقة تحتاج حالة دليل موثق أو متعارض أو بانتظار تحقق.";
  if (input.isPolicyValue && !["verified", "derived", "human_judgment"].includes(input.valueKind))
    return "لا تعتمد السياسة قيمة مصرحًا بها وحدها؛ أضف تحققًا أو قيمة مشتقة أو حكمًا بشريًا موثقًا.";
  if (input.isPolicyValue && !input.policyRationale?.trim())
    return "اكتب سبب اعتماد هذه القيمة للسياسة حتى يبقى القرار قابلاً للتفسير.";
  return null;
}

export function taskInputIssue(input: {
  status: "open" | "in_progress" | "completed" | "cancelled";
  resultNote?: string | null;
}): string | null {
  if (input.status === "completed" && !input.resultNote?.trim())
    return "لا يمكن إكمال مهمة دراسة الحالة دون توثيق نتيجة العمل.";
  return null;
}

export type VerificationAttemptOutcome = "confirmed" | "mismatch" | "unavailable" | "error";

/** هامش ساعة الجهاز: محاولة «بعد دقائق» من ساعة الخادم تُقبل، وما بعدها مستقبل. */
const ATTEMPT_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * محاولة التحقق: التعذر يُسجَّل ولا يتحول إلى «لا» أو صفر أو رفض. فالنتيجة unavailable تلزم المعلومة
 * التي تعذر التحقق منها (تُكتب حقيقتها «متعذر التحقق») والبديل المطلوب، وعدم التطابق يلزم شرح الفرق.
 */
export function verificationAttemptInputIssue(
  input: {
    outcome: VerificationAttemptOutcome;
    factKey?: string | null;
    alternativeRequested?: string | null;
    note?: string | null;
    attemptedAt?: Date | null;
  },
  now: Date = new Date()
): string | null {
  if (input.attemptedAt && input.attemptedAt.getTime() > now.getTime() + ATTEMPT_CLOCK_SKEW_MS)
    return "لا تُسجل محاولة تحقق بتاريخ في المستقبل.";
  if (input.outcome === "unavailable" && !input.factKey?.trim())
    return "حدد المعلومة التي تعذر التحقق منها، حتى تُسجل «متعذر التحقق» لا صفرًا ولا «لا».";
  if (input.outcome === "unavailable" && !input.alternativeRequested?.trim())
    return "اكتب البديل المطلوب للتحقق (مستند أو مصدر آخر مسموح)، فالتعذر لا يوقف الطلب بلا طريق للاستكمال.";
  if (input.outcome === "mismatch" && !input.note?.trim())
    return "اكتب ملاحظة تشرح الفرق بين المصدر والقيمة المسجلة قبل حفظ عدم التطابق.";
  return null;
}
