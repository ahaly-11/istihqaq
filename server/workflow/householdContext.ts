/**
 * سياق الأسرة للتقييم: يحمّل أفراد الأسرة الساريين ويوصلهم إلى المحرك (loadHouseholdContext وwithHouseholdData)
 * في المستدعين الأربعة، فلا يحمّل مسار السياق بنفسه:
 *  - T11 recordVerificationHandler (applicationLifecycle.ts) وT12 applyPolicyHandler (casework.ts): evaluationDate = now، ويكتبان اللقطة
 *    مع التقييم (insertEvaluation({ householdSnapshot })).
 *  - reevaluateForPackage وبناء الحزمة (packageContent.ts): T13 بلحظة تقييم الحزمة (evaluationInstantOf)، وassessDataChange بلحظة
 *    التغيير request.now، فيُرى فرد أُضيف أو أُنهي بعد تقييم الحزمة.
 *  - committeeEvaluationFor (decisionWorkflow.ts، T20): evaluationDate = now.
 * كل مستدعٍ يمرر withHouseholdData(data, household) إلى المحرك، ومعه ctx.household = household?.engine ?? null. وبلا أسرة (householdId
 * NULL) لا قراءة ولا تغيير: التقييم والبيانات والمخرجات تمامًا كما قبل. قراءة فقط.
 */
import { asc, eq } from "drizzle-orm";
import { householdMembers } from "../../drizzle/schema";
import {
  HEALTH_CONDITION_TO_TEMPLATE,
  HEALTH_SEVERITY_ORDER,
  type HealthSeverity,
  type HouseholdCounts,
  type HouseholdSnapshotV1,
} from "@shared/workflow/household";
import type { HouseholdContextV2 } from "../rules/v2/evaluate";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import type { LockedApplication, Tx } from "./contract";

/** لقطة الأسرة كما يكتبها insertEvaluation في application_household_snapshots (householdId عمود NOT NULL فيها). */
export type HouseholdSnapshotInput = {
  householdId: number;
  snapshot: HouseholdSnapshotV1;
  healthTopMemberId: number | null;
} & HouseholdCounts;
export type LoadedHouseholdContext = {
  householdId: number;
  /** يمر إلى المحرك في ctx.household. */
  engine: HouseholdContextV2;
  /** يكتبه insertEvaluation (T11 وT12). */
  snapshot: HouseholdSnapshotInput;
};

/** تاريخ تقويمي (عمود date يُقرأ Date محلية منتصف الليل، periodic.ts) بصيغة سنة-شهر-يوم. */
const calendarKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
/** يوم الرياض للحظة بصيغة سنة-شهر-يوم (riyadhCalendarDate في periodic.ts بلا استيراده، فلا دوران بين ملفات المنفّذ). */
const riyadhDayKey = (instant: Date): string =>
  new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS).toISOString().slice(0, 10);
const severityOf = (value: unknown): number =>
  (HEALTH_SEVERITY_ORDER as readonly unknown[]).indexOf(value);

/** الأفراد الساريون بتاريخ التقييم: effectiveFrom ≤ اليوم ≤ effectiveTo (أو بلا نهاية)، بيوم الرياض. بلا أسرة: null. */
export async function loadHouseholdContext(
  tx: Tx,
  app: Pick<LockedApplication, "id" | "householdId">,
  options: { evaluationDate: Date }
): Promise<LoadedHouseholdContext | null> {
  if (app.householdId === null || app.householdId === undefined) return null;
  const householdId = app.householdId;
  const day = riyadhDayKey(options.evaluationDate);
  const rows = await tx
    .select({
      id: householdMembers.id,
      relation: householdMembers.relation,
      isDependent: householdMembers.isDependent,
      isChild: householdMembers.isChild,
      birthDate: householdMembers.birthDate,
      healthCondition: householdMembers.healthCondition,
      effectiveFrom: householdMembers.effectiveFrom,
      effectiveTo: householdMembers.effectiveTo,
    })
    .from(householdMembers)
    .where(eq(householdMembers.householdId, householdId))
    .orderBy(asc(householdMembers.id));
  const members = rows.filter(
    row =>
      calendarKey(row.effectiveFrom) <= day &&
      (row.effectiveTo === null || day <= calendarKey(row.effectiveTo))
  );
  let top: { memberId: number; severity: number } | null = null;
  for (const member of members) {
    const severity = severityOf(HEALTH_CONDITION_TO_TEMPLATE[member.healthCondition]);
    if (severity >= 0 && (!top || severity > top.severity)) top = { memberId: member.id, severity };
  }
  const counts: HouseholdCounts = {
    membersCount: members.length,
    dependentsCount: members.filter(member => member.isDependent === 1).length,
    childrenCount: members.filter(member => member.isChild === 1).length,
  };
  const snapshot: HouseholdSnapshotV1 = {
    version: 1,
    members: members.map(member => ({
      memberId: member.id,
      relation: member.relation,
      isDependent: member.isDependent === 1,
      isChild: member.isChild === 1,
      healthCondition: member.healthCondition,
      birthDate: member.birthDate ? calendarKey(member.birthDate) : null,
    })),
  };
  const healthStatus = top ? HEALTH_SEVERITY_ORDER[top.severity] : null;
  return {
    householdId,
    engine: { ...counts, healthStatus },
    snapshot: { householdId, snapshot, healthTopMemberId: top?.memberId ?? null, ...counts },
  };
}

/**
 * healthStatus في البيانات = الأشد بين الحقيقة القائمة وأفراد الأسرة (HEALTH_SEVERITY_ORDER)، ولا يُخفض أبدًا. dependents لا
 * يُمس (من الحقائق). بلا أسرة، أو بلا حالة معروفة لأي فرد، أو بحقيقة أشد أو مساوية: البيانات نفسها بلا نسخ.
 */
export function withHouseholdData(
  data: Record<string, unknown>,
  household: LoadedHouseholdContext | null
): Record<string, unknown> {
  const fromHousehold: HealthSeverity | null = household?.engine.healthStatus ?? null;
  if (!fromHousehold) return data;
  return severityOf(fromHousehold) > severityOf(data.healthStatus)
    ? { ...data, healthStatus: fromHousehold }
    : data;
}
