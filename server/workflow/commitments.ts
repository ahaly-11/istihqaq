/**
 * الكاتب الوحيد لجدول benefit_commitments.
 * كما يملك ensureEffectTask كتابة المهام: المسارات تستدعيه ولا تكتب الجدول بنفسها (يحرسه server/appendOnly.contract.test.ts).
 *  - T23 (proposeBenefitHandler): writePendingCommitment، وT24 بالرفض وT26 وT22 (invalidateActiveProposals): releaseCommitments، وT25 حين
 *    تكتمل الاعتمادات: approveCommitment. الوصل في server/domain/benefitApproval.ts.
 *  - التعبئة (workflow-axes --households): insertBackfilledCommitment.
 *  - capCheck (capAggregation.ts): activeCommitmentsTotal بفهرس benefit_commitments_scope_idx.
 * لا محو: التحديث محصور بـ status وcountedFrom وcountedUntil وreleasedAt وreleaseReason، والتحرير مرة واحدة. ويُكتب الالتزام فقط حين يكون
 * للطلب أسرة (المستدعي يتحقق من app.householdId)، فالطلب بلا أسرة ولا سقف يمر بلا التزام.
 */
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { benefitCommitments } from "../../drizzle/schema";
import { COMMITMENT_WINDOW_MONTHS, type CommitmentReleaseReason } from "@shared/workflow/household";
import type { Tx } from "./contract";

export type { CommitmentReleaseReason };

const affected = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
const money = (value: string | number): string => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("مبلغ الالتزام رقم غير سالب.");
  return amount.toFixed(2);
};

/** countedFrom + COMMITMENT_WINDOW_MONTHS شهرًا بتثبيت آخر الشهر (31 مارس + 12 شهرًا = 31 مارس، و29 فبراير = 28 فبراير)، بالوقت نفسه. */
export const countedUntilFor = (from: Date): Date => {
  const target = new Date(
    Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth() + COMMITMENT_WINDOW_MONTHS,
      1,
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds()
    )
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return target;
};

async function commitmentIdFor(tx: Tx, proposalId: number): Promise<number | null> {
  const rows = await tx
    .select({ id: benefitCommitments.id })
    .from(benefitCommitments)
    .where(eq(benefitCommitments.proposalId, proposalId))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** T23: صف pending_approval (countedFrom = now). متساوي الأثر بـ UNIQUE(proposalId): التكرار لا يكتب شيئًا ويعيد المعرّف القائم. */
export async function writePendingCommitment(
  tx: Tx,
  input: {
    householdId: number;
    supportTypeId: number;
    needKey: string;
    applicationId: number;
    proposalId: number;
    amount: string;
    now: Date;
  }
): Promise<number> {
  const existing = await commitmentIdFor(tx, input.proposalId);
  if (existing !== null) return existing;
  const created = await tx.insert(benefitCommitments).values({
    householdId: input.householdId,
    supportTypeId: input.supportTypeId,
    needKey: input.needKey,
    applicationId: input.applicationId,
    proposalId: input.proposalId,
    amount: money(input.amount),
    status: "pending_approval",
    source: "workflow",
    countedFrom: input.now,
    countedUntil: countedUntilFor(input.now),
  });
  return Number((created as unknown as Array<{ insertId: number }>)[0].insertId);
}

/** T25 حين تكتمل الاعتمادات: approved، وcountedFrom = now (من تاريخ الاعتماد)، وcountedUntil = countedUntilFor(now). مرة واحدة من pending_approval. */
export async function approveCommitment(
  tx: Tx,
  input: { proposalId: number; now: Date }
): Promise<boolean> {
  return (
    affected(
      await tx
        .update(benefitCommitments)
        .set({
          status: "approved",
          countedFrom: input.now,
          countedUntil: countedUntilFor(input.now),
        })
        .where(
          and(
            eq(benefitCommitments.proposalId, input.proposalId),
            eq(benefitCommitments.status, "pending_approval")
          )
        )
    ) === 1
  );
}

/** T24 بالرفض، وT26، وT22 (invalidateActiveProposals): released مرة واحدة بالسبب. لا حذف. يعيد عدد الصفوف المحررة الآن. */
export async function releaseCommitments(
  tx: Tx,
  input: { proposalIds: readonly number[]; reason: CommitmentReleaseReason; now: Date }
): Promise<number> {
  if (!input.proposalIds.length) return 0;
  return affected(
    await tx
      .update(benefitCommitments)
      .set({ status: "released", releasedAt: input.now, releaseReason: input.reason })
      .where(
        and(
          inArray(benefitCommitments.proposalId, [...input.proposalIds]),
          ne(benefitCommitments.status, "released")
        )
      )
  );
}

/** التعبئة (--households): source = backfill، متساوية الأثر بـ UNIQUE(proposalId). true إن كُتب الآن. */
export async function insertBackfilledCommitment(
  tx: Tx,
  input: {
    householdId: number;
    supportTypeId: number;
    needKey: string;
    applicationId: number;
    proposalId: number;
    amount: string;
    status: "pending_approval" | "approved";
    countedFrom: Date;
  }
): Promise<boolean> {
  if ((await commitmentIdFor(tx, input.proposalId)) !== null) return false;
  await tx.insert(benefitCommitments).values({
    householdId: input.householdId,
    supportTypeId: input.supportTypeId,
    needKey: input.needKey,
    applicationId: input.applicationId,
    proposalId: input.proposalId,
    amount: money(input.amount),
    status: input.status,
    source: "backfill",
    countedFrom: input.countedFrom,
    countedUntil: countedUntilFor(input.countedFrom),
  });
  return true;
}

/** مجموع المحتسب: status IN (pending_approval, approved) وcountedUntil > now، بفهرس benefit_commitments_scope_idx. excludeApplicationId لـ T29. */
export async function activeCommitmentsTotal(
  tx: Tx,
  input: {
    householdId: number;
    supportTypeId: number;
    needKey: string;
    now: Date;
    excludeApplicationId?: number;
  }
): Promise<number> {
  const conditions = [
    eq(benefitCommitments.householdId, input.householdId),
    eq(benefitCommitments.supportTypeId, input.supportTypeId),
    eq(benefitCommitments.needKey, input.needKey),
    inArray(benefitCommitments.status, ["pending_approval", "approved"]),
    gt(benefitCommitments.countedUntil, input.now),
  ];
  if (input.excludeApplicationId !== undefined)
    conditions.push(ne(benefitCommitments.applicationId, input.excludeApplicationId));
  const rows = await tx
    .select({ total: sql<string | null>`COALESCE(SUM(${benefitCommitments.amount}), 0)` })
    .from(benefitCommitments)
    .where(and(...conditions));
  return Number(rows[0]?.total ?? 0);
}
