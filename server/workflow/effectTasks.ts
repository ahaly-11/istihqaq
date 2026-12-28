/**
 * مهام آثار القاعدة بمفتاح فريد: يُنشأ كل أثر مرة واحدة بـ effectKey فريد، ولا يُعاد فتح ما أُغلق.
 * يستدعيه casework.applyPolicyFacts لكل أثر بعد lockApplication، بدل البحث بالعنوان.
 *
 * المهام القديمة (قبل 0017): تعبئة 0017 تعطي مفتاحًا لمهام evidence_request وحدها (عبر application_evidence.externalReference).
 * مهام الإحالة (follow_up) والمعلومة الناقصة (verify_fact) والاستثناء (human_judgment) تبقى effectKey = NULL، فيتبناها ensureEffectTask
 * بعنوانها القديم الحرفي (LEGACY_EFFECT_TASK_TITLES) ويكتب المفتاح عليها دون تغيير حالتها، فلا تُنشأ مهمة مفتوحة مكررة بجوار المغلقة.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { caseStudyTasks } from "../../drizzle/schema";
import type { Tx } from "./contract";

export type RuleEffectType = "evidence_request" | "referral";

/** صيغ effectKey (≤ 160). rule-effect تطابق تعبئة 0017 وcasework.ts الحالية تمامًا. */
export const effectTaskKeys = {
  ruleEffect: (versionId: number, factorId: string, effectType: RuleEffectType) =>
    `rule-effect:${versionId}:${factorId}:${effectType}`,
  missingFactor: (versionId: number, factorId: string) => `missing-factor:${versionId}:${factorId}`,
  exception: (versionId: number, label: string) =>
    `exception:${versionId}:${createHash("sha1").update(label).digest("hex").slice(0, 16)}`,
  // ── مفاتيح آثار إعادة التحقق والشروط والأحكام، كلها عبر ensureEffectTask (كاتب effectKey الوحيد). ──
  /** T30 reverification_due: مهمة إعادة التحقق الواحدة لكل قرار (effectKey='reverification:{decisionId}'). */
  reverification: (decisionId: number) => `reverification:${decisionId}`,
  /** T12: مهمة توجيه المداولة (DeliberationGuidanceV2) مرة واحدة لكل نسخة وتوجيه. */
  guidance: (versionId: number, guidanceId: string) => `guidance:${versionId}:${guidanceId}`,
  /** casework.escalateJudgment: تصعيد حكم بمفتاح منع تكرار طلب التصعيد (uuid)، فيتعدد التصعيد للحكم نفسه بعد الإجابة. ≤ 11+96+1+36 = 144. */
  escalation: (judgmentKey: string, idempotencyKey: string) =>
    `escalation:${judgmentKey}:${idempotencyKey}`,
} as const;

/** مفتاح الحكم من effectKey مهمة التصعيد (casework.escalations يعرضه بلا مرجع الطلب)، أو null لمهمة غيرها. */
export function escalationJudgmentKey(effectKey: string | null | undefined): string | null {
  const match = /^escalation:(.+):[0-9a-f-]{36}$/i.exec(effectKey ?? "");
  return match ? match[1] : null;
}

/** العناوين الحرفية التي كتبتها casework.applyPolicyFacts سابقًا قبل وجود مفاتيح الآثار (casework.ts)، للتبني. */
export const LEGACY_EFFECT_TASK_TITLES = {
  evidence_request: (label: string) => `تحقق مطلوب: ${label}`,
  referral: (label: string) => `مراجعة إحالة: ${label}`,
  missingFactor: (label: string) => `استكمال أو مراجعة معلومة: ${label}`,
  exception: (label: string) => `مراجعة استثناء: ${label}`,
} as const;

export type EnsureEffectTaskInput = {
  applicationId: number;
  effectKey: string;
  /** العنوان القديم الحرفي لهذا الأثر (LEGACY_EFFECT_TASK_TITLES)، أو null إن لم يكن للأثر مهمة قديمة ممكنة. */
  legacyTitle: string | null;
  /** قيم المهمة الجديدة إن لم توجد (بلا applicationId وeffectKey). */
  values: Omit<typeof caseStudyTasks.$inferInsert, "applicationId" | "effectKey" | "id">;
};
export type EnsureEffectTaskResult = {
  taskId: number;
  outcome: "existing" | "adopted" | "created";
  status: "open" | "in_progress" | "completed" | "cancelled";
};

/**
 * يعيد مهمة الأثر أو ينشئها، ولا يعيد فتح مهمة مغلقة أبدًا. يفترض أن المستدعي قفل صف الطلب (lockApplication) في المعاملة نفسها،
 * فلا يتسابق كاتبان على الطلب نفسه؛ ومع ذلك يقرأ FOR UPDATE ويعتمد على القيد الفريد (applicationId, effectKey) حارسًا أخيرًا.
 * ترتيب البحث: بالمفتاح؛ ثم مهمة قديمة بلا مفتاح بالعنوان نفسه (المفتوحة أولًا ثم الأحدث) فيُكتب المفتاح عليها؛ ثم الإنشاء.
 */
export async function ensureEffectTask(
  tx: Tx,
  input: EnsureEffectTaskInput
): Promise<EnsureEffectTaskResult> {
  const keyed = await tx
    .select({ id: caseStudyTasks.id, status: caseStudyTasks.status })
    .from(caseStudyTasks)
    .where(
      and(
        eq(caseStudyTasks.applicationId, input.applicationId),
        eq(caseStudyTasks.effectKey, input.effectKey)
      )
    )
    .limit(1)
    .for("update");
  if (keyed[0]) return { taskId: keyed[0].id, outcome: "existing", status: keyed[0].status };
  if (input.legacyTitle) {
    const legacy = await tx
      .select({ id: caseStudyTasks.id, status: caseStudyTasks.status })
      .from(caseStudyTasks)
      .where(
        and(
          eq(caseStudyTasks.applicationId, input.applicationId),
          isNull(caseStudyTasks.effectKey),
          eq(caseStudyTasks.title, input.legacyTitle)
        )
      )
      .orderBy(
        sql`CASE WHEN ${caseStudyTasks.status} IN ('open', 'in_progress') THEN 0 ELSE 1 END`,
        desc(caseStudyTasks.id)
      )
      .limit(1)
      .for("update");
    if (legacy[0]) {
      // يُكتب المفتاح وحده: الحالة والنتيجة والإسناد كما هي (لا إعادة فتح)، وupdatedAt لا يتغير لأن الحقل ليس من بيانات المهمة.
      await tx
        .update(caseStudyTasks)
        .set({ effectKey: input.effectKey, updatedAt: sql`${caseStudyTasks.updatedAt}` })
        .where(and(eq(caseStudyTasks.id, legacy[0].id), isNull(caseStudyTasks.effectKey)));
      return { taskId: legacy[0].id, outcome: "adopted", status: legacy[0].status };
    }
  }
  const created = await tx
    .insert(caseStudyTasks)
    .values({ ...input.values, applicationId: input.applicationId, effectKey: input.effectKey });
  return {
    taskId: Number(created[0].insertId),
    outcome: "created",
    status: (input.values.status ?? "open") as EnsureEffectTaskResult["status"],
  };
}

/** بادئات مفاتيح الآثار التي تنشئها شروط نسخة بعينها (rule-effect وmissing-factor وexception وguidance). */
export const versionEffectKeyPrefixes = (versionId: number): string[] => [
  `rule-effect:${versionId}:`,
  `missing-factor:${versionId}:`,
  `exception:${versionId}:`,
  `guidance:${versionId}:`,
];

/**
 * T31 move_to_successor_version: عند نقل الطلب إلى النسخة التالية تُلغى مهامه المفتوحة أو الجارية التي أنشأتها شروط
 * النسخة القديمة (بمفاتيح أثرها)، فلا تحجب القرار على النسخة الجديدة، وتنشئ قراءة الشروط الجديدة مهامها بمفاتيح النسخة الجديدة.
 * تتغير الحالة إلى cancelled مع resultNote، ولا يُمس effectKey (عقد «كاتب واحد للمفتاح» سليم). المهام اليدوية والتصعيد وإعادة التحقق تبقى.
 */
export async function cancelVersionEffectTasks(
  tx: Tx,
  input: { applicationId: number; versionId: number; note: string }
): Promise<number[]> {
  const prefixes = versionEffectKeyPrefixes(input.versionId);
  const rows = await tx
    .select({ id: caseStudyTasks.id, effectKey: caseStudyTasks.effectKey })
    .from(caseStudyTasks)
    .where(
      and(
        eq(caseStudyTasks.applicationId, input.applicationId),
        inArray(caseStudyTasks.status, ["open", "in_progress"])
      )
    )
    .for("update");
  const ids = rows
    .filter(row => row.effectKey && prefixes.some(prefix => row.effectKey!.startsWith(prefix)))
    .map(row => row.id);
  if (ids.length)
    await tx
      .update(caseStudyTasks)
      .set({ status: "cancelled", resultNote: input.note })
      .where(
        and(
          inArray(caseStudyTasks.id, ids),
          inArray(caseStudyTasks.status, ["open", "in_progress"])
        )
      );
  return ids;
}
