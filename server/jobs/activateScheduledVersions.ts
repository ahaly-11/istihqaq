/**
 * مهمة activate_scheduled_versions، مسجّلة في server/jobs/registry.ts.
 * العقد: النسخة المنشورة التي effectiveFrom <= ctx.now وليست في المؤشر النشط
 * (active_support_type_policies) يصير المؤشر إليها وتتقاعد السابقة، في معاملة وبتحديث شرطي (متساوية الأثر)، وأقصى ctx.batchLimit منتج
 * في النبضة، وتعيد عدد ما فعّلته. لا تكتب effectiveTo لنسخة منشورة بقيمة قبل now (criteria.publish).
 *
 * التنفيذ: النافذة [effectiveFrom, effectiveTo) كتبها النشر سلفًا (criteria.publish)، فالمهمة لا تكتب أي نافذة: تنقل المؤشر إلى النسخة
 * المنشورة التي تحوي نافذتها now، وتُقاعد كل منشورة انتهت نافذتها (ومنها نسخة مجدولة فات موعدها وتجاوزتها التالية قبل أن تعمل المهمة).
 * activateEffectiveVersion مشتركة مع النشر الفوري، وكلاهما يقفل صف نوع الدعم (FOR UPDATE) فلا يتسابق نشر ومهمة على المنتج نفسه.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import {
  activeSupportTypePolicies,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportTypes,
  systemAuditEvents,
} from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import type { JobRunner } from "./registry";
import { jobOutcome } from "./deadlineReminders";

const affectedRows = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );

/** يقفل صف نوع الدعم حتى نهاية المعاملة: كل كتابة على نوافذ نسخ المنتج ومؤشره تمر به (النشر والمهمة وقاعدة الاختيار). */
export async function lockSupportType(tx: DbOrTx, supportTypeId: number): Promise<boolean> {
  const rows = await tx
    .select({ id: supportTypes.id })
    .from(supportTypes)
    .where(eq(supportTypes.id, supportTypeId))
    .limit(1)
    .for("update");
  return rows.length === 1;
}

const policyIdsOf = (tx: DbOrTx, supportTypeId: number) =>
  tx
    .select({ id: criteriaPolicies.id })
    .from(criteriaPolicies)
    .where(eq(criteriaPolicies.supportTypeId, supportTypeId));

/**
 * داخل معاملة قفلت صف المنتج: ينقل المؤشر إلى النسخة المنشورة السارية عند now (إن وُجدت وليست هي المؤشر)، ويُقاعد المنشورة التي انتهت
 * نافذتها. التحديث شرطي على قيمة المؤشر المقروءة، فلا يكتب فوق تغيير متزامن. يعيد ما فعّله، أو null إن لم يتغير المؤشر.
 */
export async function activateEffectiveVersion(
  tx: DbOrTx,
  supportTypeId: number,
  now: Date,
  actorUserId: number | null
): Promise<{ activatedVersionId: number; previousVersionId: number | null } | null> {
  const effective = (
    await tx
      .select({ id: criteriaPolicyVersions.id })
      .from(criteriaPolicyVersions)
      .where(
        and(
          inArray(criteriaPolicyVersions.policyId, policyIdsOf(tx, supportTypeId)),
          eq(criteriaPolicyVersions.status, "published"),
          lte(criteriaPolicyVersions.effectiveFrom, now),
          or(
            isNull(criteriaPolicyVersions.effectiveTo),
            gt(criteriaPolicyVersions.effectiveTo, now)
          )
        )
      )
      .orderBy(desc(criteriaPolicyVersions.effectiveFrom), desc(criteriaPolicyVersions.id))
      .limit(1)
  )[0];
  const current = (
    await tx
      .select()
      .from(activeSupportTypePolicies)
      .where(eq(activeSupportTypePolicies.supportTypeId, supportTypeId))
      .limit(1)
      .for("update")
  )[0];
  let activated: { activatedVersionId: number; previousVersionId: number | null } | null = null;
  if (effective && current?.policyVersionId !== effective.id) {
    if (current) {
      const moved = await tx
        .update(activeSupportTypePolicies)
        .set({ policyVersionId: effective.id, activatedByUserId: actorUserId, activatedAt: now })
        .where(
          and(
            eq(activeSupportTypePolicies.supportTypeId, supportTypeId),
            eq(activeSupportTypePolicies.policyVersionId, current.policyVersionId)
          )
        );
      if (affectedRows(moved) !== 1) return null;
      await tx
        .update(criteriaPolicyVersions)
        .set({ status: "retired" })
        .where(
          and(
            eq(criteriaPolicyVersions.id, current.policyVersionId),
            eq(criteriaPolicyVersions.status, "published")
          )
        );
    } else {
      await tx.insert(activeSupportTypePolicies).values({
        supportTypeId,
        policyVersionId: effective.id,
        activatedByUserId: actorUserId,
        activatedAt: now,
      });
    }
    activated = {
      activatedVersionId: effective.id,
      previousVersionId: current?.policyVersionId ?? null,
    };
  }
  // المنشورة التي انتهت نافذتها (≤ now) تتقاعد؛ نوافذها باقية كما هي، فيبقى اختيار النسخة بالتاريخ المرجعي لطلباتها كما كان.
  const pointerId = activated?.activatedVersionId ?? current?.policyVersionId ?? 0;
  await tx
    .update(criteriaPolicyVersions)
    .set({ status: "retired" })
    .where(
      and(
        inArray(criteriaPolicyVersions.policyId, policyIdsOf(tx, supportTypeId)),
        eq(criteriaPolicyVersions.status, "published"),
        ne(criteriaPolicyVersions.id, pointerId),
        isNotNull(criteriaPolicyVersions.effectiveTo),
        lte(criteriaPolicyVersions.effectiveTo, now)
      )
    );
  return activated;
}

export const runActivateScheduledVersions: JobRunner = async ctx => {
  // منتجات لها نسخة منشورة سارية عند now ليست في المؤشر. الاستعلام خارج المعاملة للترشيح فقط؛ القرار يعاد تحت القفل.
  const candidates = await ctx.db
    .selectDistinct({ supportTypeId: criteriaPolicies.supportTypeId })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
    .leftJoin(
      activeSupportTypePolicies,
      eq(activeSupportTypePolicies.supportTypeId, criteriaPolicies.supportTypeId)
    )
    .where(
      and(
        eq(criteriaPolicyVersions.status, "published"),
        lte(criteriaPolicyVersions.effectiveFrom, ctx.now),
        or(
          isNull(criteriaPolicyVersions.effectiveTo),
          gt(criteriaPolicyVersions.effectiveTo, ctx.now)
        ),
        or(
          isNull(activeSupportTypePolicies.policyVersionId),
          ne(activeSupportTypePolicies.policyVersionId, criteriaPolicyVersions.id)
        )
      )
    )
    .orderBy(criteriaPolicies.supportTypeId)
    .limit(ctx.batchLimit);
  let processedCount = 0;
  const failures: string[] = [];
  for (const { supportTypeId } of candidates) {
    // معاملة لكل منتج، وفشل منتج يُجمع ولا يوقف تفعيل ما بعده؛ ثم تفشل المهمة بعددها في job_runs (jobOutcome).
    let activated: Awaited<ReturnType<typeof activateEffectiveVersion>>;
    try {
      activated = await ctx.db.transaction(async tx => {
        if (!(await lockSupportType(tx, supportTypeId))) return null;
        const result = await activateEffectiveVersion(tx, supportTypeId, ctx.now, null);
        if (result)
          await tx.insert(systemAuditEvents).values({
            actorUserId: null,
            eventType: "policy_version_activated",
            entityType: "criteria_policy_version",
            entityId: result.activatedVersionId,
            message:
              "حلّ موعد سريان نسخة السياسة المجدولة، فصارت النسخة النشطة لنوع الدعم وتقاعدت السابقة.",
            metadata: {
              supportTypeId,
              previousVersionId: result.previousVersionId,
              activatedAt: ctx.now.toISOString(),
              runId: ctx.runId,
            },
          });
        return result;
      });
    } catch (error) {
      failures.push(`supportType ${supportTypeId}: ${(error as Error).message}`);
      continue;
    }
    if (activated) {
      processedCount += 1;
      ctx.log(
        `activate_scheduled_versions: المنتج ${supportTypeId} صار على النسخة ${activated.activatedVersionId}`
      );
    }
  }
  return jobOutcome(processedCount, failures);
};
