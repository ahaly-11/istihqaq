/**
 * مهمة periodic_reverification (T30)، مسجّلة في server/jobs/registry.ts.
 * العقد:
 *  - لكل قرار ساري (currentDecisionId) نتيجته approved أو exception_approved، والمنحة approved، وentitlementEnd معرّف:
 *    1) إن عُرّف workflowSchema.entitlement.reverificationLeadDays ووصل now إلى entitlementEnd − المدة: خطوة reverification_due (T30) بسياق
 *       systemContext('periodic_reverification') ومفتاح systemIdempotencyKey('periodic', decisionId, 'due')، ومعالجها يُنشئ مهمة
 *       case_study_tasks عبر ensureEffectTask بـ effectKey = effectTaskKeys.reverification(decisionId) (server/workflow/effectTasks.ts)
 *       وlegacyTitle = null، والقيم: taskType = 'reverification'، وstrength = 'mandatory'، وblocksDecision = 1، وstatus = 'open'،
 *       وcreatedByUserId = NULL (النظام، 0020)، وassignedToUserId = assignedCaseWorkerId للطلب أو NULL؛ ويعيد dedupe = {scheme: 'periodic',
 *       decisionId}. null (الافتراضي) = لا مهمة مبكرة.
 *    2) إن تجاوز يوم الرياض entitlementEnd: خطوة entitlement_ended (T30) بمفتاح systemIdempotencyKey('periodic', decisionId, 'ended')،
 *       ومعالجها يدرج grant_suspensions (reason = entitlement_ended، activeKey = '{applicationId}'؛ يُقرأ الساري أولًا ثم يُدرج، وER_DUP_ENTRY
 *       يعيد suspensionId = null)، **ويُنشئ مهمة إعادة التحقق نفسها** بـ ensureEffectTask والمفتاح والقيم نفسيهما في (1) («مهمة إعادة
 *       تحقق للباحث» في T30 «ثم إعادة تحقق»؛ المفتاح الواحد يجعلها مهمة واحدة ولو سبقتها مهمة مبكرة)، ولا يغيّر الأهلية ولا أي محور.
 *  - أقصى ctx.batchLimit قرار في النبضة، وتعيد عدد ما عالجته فعلًا. متساوية الأثر: الاختيار يستثني ما له حدث بمفتاح النظام (الفهرس الفريد
 *    application_events_idempotency_uq)، والمنفّذ يعيد النتيجة المحفوظة بالمفتاح نفسه، وactiveKey وeffectKey حارسان أخيران.
 *  - المعالجات في server/domain/periodic.ts تعيد فحص التوقيت تحت القفل، فلا إيقاف قبل الانقضاء ولا مهمة مبكرة بلا مهلة بيد أي مستدعٍ.
 *  - لا رفع للعلامة هنا: يرفعها القرار البديل في T20 وT21 (liftSuspensionsOnDecision). وWORKFLOW_FREEZE=true يتخطى النبضة.
 */
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  applicationDecisions,
  applicationEvents,
  caseStudyTasks,
  criteriaPolicyVersions,
  supportApplications,
} from "../../drizzle/schema";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import { runTransitions } from "../workflow/executor";
import {
  SYSTEM_IDEMPOTENCY_PREFIX,
  step,
  systemContext,
  systemIdempotencyKey,
  workflowFrozen,
  type AnyTransitionStep,
} from "../workflow/contract";
import {
  ENTITLEMENT_DECISION_RESULTS,
  calendarDateString,
  entitlementEndedHandler,
  entitlementTiming,
  reverificationDueHandler,
  reverificationLeadDaysOf,
  riyadhCalendarDate,
} from "../domain/periodic";
import type { JobContext, JobResult } from "./registry";
import { jobOutcome, truncateSeconds } from "./deadlineReminders";

export const PERIODIC_JOB_REASON = "periodic_reverification";
export type PeriodicPhase = "due" | "ended";

/** مفتاح النظام لخطوة T30 (≤ 64 حرفًا): 'sys:periodic:{decisionId}:due' أو ':ended'. */
export const periodicIdempotencyKey = (decisionId: number, phase: PeriodicPhase) =>
  systemIdempotencyKey("periodic", decisionId, phase);

export const periodicSteps = (
  decisionId: number,
  phase: PeriodicPhase
): readonly AnyTransitionStep[] =>
  phase === "due"
    ? [step("reverification_due", { decisionId }, reverificationDueHandler)]
    : [step("entitlement_ended", { decisionId }, entitlementEndedHandler)];

type Candidate = {
  applicationId: number;
  decisionId: number;
  entitlementEnd: Date;
  workflowSchema: unknown;
};

/** لم تُنفَّذ هذه الخطوة (due أو ended) للقرار بعد (لا حدث بمفتاح النظام نفسه، بصيغة periodicIdempotencyKey). */
const notYetRun = (phase: PeriodicPhase): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${applicationEvents} WHERE ${applicationEvents.idempotencyActor} = 'system' AND ${applicationEvents.idempotencyKey} = CONCAT(${`${SYSTEM_IDEMPOTENCY_PREFIX}periodic:`}, ${applicationDecisions.id}, ${`:${phase}`}))`;
/** المهلة المسبقة من workflowSchema النسخة (JSON)، صحيحة. null = لا مهمة مبكرة. */
const leadDaysJson = sql`JSON_EXTRACT(${criteriaPolicyVersions.workflowSchema}, '$.entitlement.reverificationLeadDays')`;

/** القرارات السارية بمدة، لطلب محسوم منحته معتمدة، مرتبة بنهاية المدة ثم القرار. */
async function candidates(
  ctx: JobContext,
  phase: PeriodicPhase,
  today: string,
  limit: number
): Promise<Candidate[]> {
  if (limit <= 0) return [];
  const timing =
    phase === "ended"
      ? [sql`${applicationDecisions.entitlementEnd} < ${today}`]
      : [
          sql`${applicationDecisions.entitlementEnd} >= ${today}`,
          sql`JSON_TYPE(${leadDaysJson}) IN ('INTEGER', 'UNSIGNED INTEGER')`,
          sql`DATE_SUB(${applicationDecisions.entitlementEnd}, INTERVAL CAST(${leadDaysJson} AS SIGNED) DAY) <= ${today}`,
          sql`NOT EXISTS (SELECT 1 FROM ${caseStudyTasks} WHERE ${caseStudyTasks.applicationId} = ${supportApplications.id} AND ${caseStudyTasks.effectKey} = CONCAT('reverification:', ${applicationDecisions.id}))`,
        ];
  const rows = await ctx.db
    .select({
      applicationId: supportApplications.id,
      decisionId: applicationDecisions.id,
      entitlementEnd: applicationDecisions.entitlementEnd,
      workflowSchema: criteriaPolicyVersions.workflowSchema,
    })
    .from(supportApplications)
    .innerJoin(
      applicationDecisions,
      eq(applicationDecisions.id, supportApplications.currentDecisionId)
    )
    .leftJoin(
      criteriaPolicyVersions,
      eq(criteriaPolicyVersions.id, supportApplications.selectedPolicyVersionId)
    )
    .where(
      and(
        eq(supportApplications.requestStatus, "decided"),
        eq(supportApplications.grantStatus, "approved"),
        eq(applicationDecisions.applicationId, supportApplications.id),
        inArray(applicationDecisions.result, [...ENTITLEMENT_DECISION_RESULTS]),
        sql`${applicationDecisions.entitlementEnd} IS NOT NULL`,
        ...timing,
        notYetRun(phase)
      )
    )
    .orderBy(asc(applicationDecisions.entitlementEnd), asc(applicationDecisions.id))
    .limit(limit);
  return rows.filter((row): row is Candidate => row.entitlementEnd instanceof Date);
}

/** هل ما زال القرار ساريًا والمنحة معتمدة (بعد خطأ، لتمييز السباق الحميد من الفشل الحقيقي)؟ */
async function stillCandidate(ctx: JobContext, candidate: Candidate): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: supportApplications.id })
    .from(supportApplications)
    .where(
      and(
        eq(supportApplications.id, candidate.applicationId),
        eq(supportApplications.currentDecisionId, candidate.decisionId),
        eq(supportApplications.requestStatus, "decided"),
        eq(supportApplications.grantStatus, "approved")
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function runPeriodicReverification(ctx: JobContext): Promise<JobResult> {
  if (workflowFrozen(ctx.env)) return { processedCount: 0, note: "workflow_frozen" };
  const now = truncateSeconds(ctx.now);
  const today = calendarDateString(riyadhCalendarDate(now));
  const failures: string[] = [];
  const counts = { due: 0, ended: 0, skipped: 0 };
  const run = async (candidate: Candidate, phase: PeriodicPhase) => {
    try {
      const results = await runTransitions(systemContext(PERIODIC_JOB_REASON), {
        applicationId: candidate.applicationId,
        idempotencyKey: periodicIdempotencyKey(candidate.decisionId, phase),
        steps: periodicSteps(candidate.decisionId, phase),
        now,
      });
      const last = results.at(-1);
      if (!last || last.replayed || last.skipped) counts.skipped += 1;
      else counts[phase] += 1;
    } catch (error) {
      // سباق حميد: صدر قرار بديل أو أُعيد فتح القرار (المنحة ملغاة) بين الاختيار والقفل، فرفض فحص الدخول الخطوة. لا يُعد فشلًا.
      if (!(await stillCandidate(ctx, candidate))) counts.skipped += 1;
      else
        failures.push(`decision ${candidate.decisionId} (${phase}): ${(error as Error).message}`);
    }
  };

  // الانقضاء أولًا (الإيقاف ومهمته)، ثم المهام المبكرة لما لم ينقضِ بعد، في حدود الدفعة الواحدة.
  for (const candidate of await candidates(ctx, "ended", today, ctx.batchLimit)) {
    if (!entitlementTiming(candidate.entitlementEnd, null, now).ended) continue;
    await run(candidate, "ended");
  }
  const remaining = ctx.batchLimit - counts.ended - counts.skipped - failures.length;
  for (const candidate of await candidates(ctx, "due", today, remaining)) {
    let lead: number | null;
    try {
      lead = reverificationLeadDaysOf(resolveWorkflowConfig(candidate.workflowSchema));
    } catch (error) {
      failures.push(`decision ${candidate.decisionId} (due): ${(error as Error).message}`);
      continue;
    }
    if (!entitlementTiming(candidate.entitlementEnd, lead, now).due) continue;
    await run(candidate, "due");
  }
  const processed = counts.due + counts.ended;
  ctx.log(
    `periodic reverification due=${counts.due} ended=${counts.ended} skipped=${counts.skipped} failed=${failures.length}`
  );
  return jobOutcome(
    processed,
    failures,
    `due=${counts.due} ended=${counts.ended} skipped=${counts.skipped}`
  );
}
