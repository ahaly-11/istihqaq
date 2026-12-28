/**
 * إعادة التحقق الدوري وعلامة إيقاف المنحة (T30).
 *
 *  - entitlementPeriodFor: مدة الاستحقاق من workflowSchema.entitlement.months، يكتبها معالج T20 (decisionWorkflow.ts) على القرار المعتمد.
 * months = null (النسخ القائمة، وقوالب v2 عدا النفقة) = بلا مدة، فلا إعادة تحقق ولا إيقاف (لا مدد مخترعة).
 *  - entitlementEndDefinedCheck: فحص دخول T30، يفشل مغلقًا؛ مكتوب أدناه.
 *  - liftSuspensionsOnDecision: رفع العلامة السارية حين يُسجَّل قرار نهائي بديل (T20 وT21 بعد إعادة الفتح)، أي بعد إعادة التحقق المكتملة.
 *    T11 وT12 تشترطان طلبًا مقدَّمًا، فإعادة التحقق لطلب محسوم تمر بإعادة الفتح (T22) ثم الدراسة ثم القرار البديل.
 * يكتب هذا الملف: الفحص، ومعالجي T30 (reverification_due وentitlement_ended، وكلاهما يُنشئ مهمة إعادة
 * التحقق بالمفتاح نفسه effectTaskKeys.reverification(decisionId)، فالانقضاء بلا مهلة مسبقة يُنشئها أيضًا). وتستدعيهما المهمة
 * server/jobs/periodicReverification.ts. ولا يكتب رفعًا للعلامة: رفعها في T20 وT21 وحدهما (liftSuspensionsOnDecision أعلاه).
 * العلامة لا تغيّر الأهلية ولا المحاور: انقضاء الاستحقاق لا يغيّر الأهلية.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { applicationDecisions, grantSuspensions } from "../../drizzle/schema";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { suspensionActiveKey } from "@shared/workflow/appeals";
import {
  WorkflowStopError,
  type EntryCheckFn,
  type HandlerContext,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import { effectTaskKeys, ensureEffectTask } from "../workflow/effectTasks";

/** القرارات التي تنشئ استحقاقًا ذا مدة: الاعتماد والاعتماد الاستثنائي وحدهما. */
export const ENTITLEMENT_DECISION_RESULTS = ["approved", "exception_approved"] as const;

/**
 * تاريخ تقويمي بلا وقت كما يُكتب في عمود date: منتصف الليل بالتوقيت المحلي للعملية، فيرسله mysql2 بالتاريخ المقصود أيًا كانت منطقة الخادم،
 * ويُقرأ بالقاعدة نفسها (getFullYear وgetMonth وgetDate). المصدر يوم الرياض لا يوم UTC.
 */
export function riyadhCalendarDate(instant: Date): Date {
  const riyadh = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  return new Date(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate());
}

/** إضافة أشهر تقويمية مع تثبيت اليوم عند آخر الشهر (31 يناير + شهر = 28 أو 29 فبراير، لا 3 مارس). */
export function addCalendarMonths(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), lastDay));
}

/**
 * مدة الاستحقاق للقرار (T20): من يوم القرار بتوقيت الرياض لمدة entitlement.months شهرًا. null إن لم تُعرّف مدة في النسخة أو لم يكن
 * القرار اعتمادًا. entitlementEnd هو آخر يوم مشمول (نهاية المدة ناقص يوم)، فيقع الانقضاء في اليوم التالي له.
 */
export function entitlementPeriodFor(
  config: Pick<WorkflowConfig, "entitlement">,
  decidedAt: Date,
  result: string
): { entitlementStart: Date; entitlementEnd: Date } | null {
  const months = config.entitlement.months;
  if (months === null || months === undefined || !Number.isInteger(months) || months < 1)
    return null;
  if (!(ENTITLEMENT_DECISION_RESULTS as readonly string[]).includes(result)) return null;
  const start = riyadhCalendarDate(decidedAt);
  const afterEnd = addCalendarMonths(start, months);
  return {
    entitlementStart: start,
    entitlementEnd: new Date(afterEnd.getFullYear(), afterEnd.getMonth(), afterEnd.getDate() - 1),
  };
}

// ── بطاقتا T30 وفحص دخولهما ومهمة إعادة التحقق ──

declare module "../workflow/contract" {
  interface TransitionInputMap {
    reverification_due: { decisionId: number };
    entitlement_ended: { decisionId: number };
  }
  interface TransitionOutputMap {
    reverification_due: { taskId: number };
    entitlement_ended: { suspensionId: number | null; taskId: number };
  }
}

const DAY_MS = 86_400_000;
/** رقم اليوم التقويمي لتاريخ بلا وقت (Date محلية منتصف الليل)، للمقارنة والطرح بالأيام بلا أثر لمنطقة الخادم. */
export const calendarDayNumber = (date: Date): number =>
  Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
/** "YYYY-MM-DD" لتاريخ بلا وقت بمكوناته المحلية، لمقارنة عمود date في SQL ولبيانات الحدث. */
export const calendarDateString = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** المهلة المسبقة الصالحة (عدد أيام صحيح غير سالب) أو null = لا مهمة مبكرة (الافتراضي حتى تُضبط المهلة). */
export const reverificationLeadDaysOf = (
  config: Pick<WorkflowConfig, "entitlement">
): number | null => {
  const lead = config.entitlement.reverificationLeadDays;
  return typeof lead === "number" && Number.isInteger(lead) && lead >= 0 ? lead : null;
};

/**
 * توقيت T30 لقرار بيوم الرياض لـ now: ended = اليوم بعد entitlementEnd (آخر يوم مشمول)، وdue = مهلة مسبقة معرّفة
 * واليوم ≥ entitlementEnd − المهلة. بلا مهلة (null) لا due أبدًا، والانقضاء وحده يُنشئ المهمة.
 */
export function entitlementTiming(
  entitlementEnd: Date,
  reverificationLeadDays: number | null,
  now: Date
): { due: boolean; ended: boolean } {
  const today = calendarDayNumber(riyadhCalendarDate(now));
  const end = calendarDayNumber(entitlementEnd);
  return {
    ended: today > end,
    due: reverificationLeadDays !== null && today >= end - reverificationLeadDays,
  };
}

type EntitlementDecision = { id: number; result: string; entitlementEnd: Date };

/** القرار الساري للطلب إن كان هو decisionId المدخل، اعتمادًا (أو اعتمادًا استثنائيًا) بمدة استحقاق معرّفة؛ وإلا null. */
async function currentEntitlementDecision(
  tx: Tx,
  app: LockedApplication | null | undefined,
  input: unknown
): Promise<EntitlementDecision | null> {
  const decisionId = (input as { decisionId?: unknown } | null | undefined)?.decisionId;
  if (
    !app ||
    typeof decisionId !== "number" ||
    !Number.isInteger(decisionId) ||
    decisionId !== app.currentDecisionId
  )
    return null;
  const rows = await tx
    .select({
      id: applicationDecisions.id,
      applicationId: applicationDecisions.applicationId,
      result: applicationDecisions.result,
      entitlementEnd: applicationDecisions.entitlementEnd,
    })
    .from(applicationDecisions)
    .where(eq(applicationDecisions.id, decisionId))
    .limit(1);
  const decision = rows[0];
  if (
    !decision ||
    decision.applicationId !== app.id ||
    !(ENTITLEMENT_DECISION_RESULTS as readonly string[]).includes(decision.result) ||
    !decision.entitlementEnd
  )
    return null;
  return { id: decision.id, result: decision.result, entitlementEnd: decision.entitlementEnd };
}

export const ENTITLEMENT_END_UNDEFINED_MESSAGE =
  "إعادة التحقق الدوري للقرار الساري وحده، اعتمادًا بمدة استحقاق معرّفة في نسخته.";

/** T30 (reverification_due وentitlement_ended): decisionId هو القرار الساري (currentDecisionId)، والقرار approved أو exception_approved بـ entitlementEnd. */
export const entitlementEndDefinedCheck: EntryCheckFn = async context => {
  const decision = await currentEntitlementDecision(context?.tx, context?.app, context?.input);
  return decision
    ? { ok: true }
    : { ok: false, stops: ["invalid_from_state"], message: ENTITLEMENT_END_UNDEFINED_MESSAGE };
};

/** عنوان مهمة إعادة التحقق وتعليماتها: نص عربي ثابت بلا بيانات صحية ولا مالية ولا أي بيانات للمتقدم. */
export const REVERIFICATION_TASK_TITLE_AR = "إعادة التحقق الدوري من استمرار الاستحقاق";
export const REVERIFICATION_TASK_INSTRUCTIONS_AR =
  "حان موعد إعادة التحقق الدوري لهذا الطلب بانتهاء مدة استحقاقه أو باقتراب نهايتها. راجع مع المتقدم بياناته ومستنداته المحدّثة، ثم تُعاد الدراسة بإعادة فتح القرار من صاحب الاعتماد وصدور قرار بديل. انقضاء المدة لا يغيّر الأهلية.";

/** قيم مهمة إعادة التحقق (T30): النظام منشئها (NULL)، ملزمة حاجبة عالية الأولوية، مسندة إلى باحث الطلب أو بلا إسناد. */
export const reverificationTaskValues = (app: Pick<LockedApplication, "assignedCaseWorkerId">) => ({
  taskType: "reverification" as const,
  title: REVERIFICATION_TASK_TITLE_AR,
  instructions: REVERIFICATION_TASK_INSTRUCTIONS_AR,
  status: "open" as const,
  priority: "high" as const,
  strength: "mandatory" as const,
  blocksDecision: 1,
  createdByUserId: null,
  assignedToUserId: app.assignedCaseWorkerId ?? null,
});

/** المهمة الواحدة لكل قرار (effectKey = reverification:{decisionId})، يشترك فيها reverification_due وentitlement_ended. */
const ensureReverificationTask = (tx: Tx, app: LockedApplication, decisionId: number) =>
  ensureEffectTask(tx, {
    applicationId: app.id,
    effectKey: effectTaskKeys.reverification(decisionId),
    legacyTitle: null,
    values: reverificationTaskValues(app),
  });

const stopT30 = (message: string): never => {
  throw new WorkflowStopError(["invalid_from_state"], { message });
};
/** القرار الساري بمدته، بفحص الدخول نفسه تحت القفل (دفاعًا). */
async function decisionFor<K extends "reverification_due" | "entitlement_ended">(
  context: HandlerContext<K>
): Promise<{ app: LockedApplication; decision: EntitlementDecision }> {
  const app = context.app;
  if (!app) throw new Error("هذه البطاقة تحتاج صف الطلب مقفلًا.");
  const decision = await currentEntitlementDecision(context.tx, app, context.input);
  return decision ? { app, decision } : stopT30(ENTITLEMENT_END_UNDEFINED_MESSAGE);
}

/** ER_DUP_ENTRY على قيد بعينه في سلسلة الأسباب (drizzle يلف خطأ mysql2). */
function isDuplicateKey(error: unknown, keyName: string): boolean {
  let current = error as
    | { code?: string; errno?: number; sqlMessage?: string; message?: string; cause?: unknown }
    | undefined;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (
      (current.code === "ER_DUP_ENTRY" || current.errno === 1062) &&
      `${current.sqlMessage ?? ""} ${current.message ?? ""}`.includes(keyName)
    )
      return true;
    current = current.cause as typeof current;
  }
  return false;
}

/**
 * T30 reverification_due (المهلة المسبقة): مهمة إعادة التحقق عبر ensureEffectTask، ولا تغيير في المحاور. يعيد dedupe periodic، فإشعار
 * «حان موعد إعادة التحقق» للباحث مرة واحدة لكل قرار ومستلم. يرفض قبل موعده أو بلا مهلة مسبقة (لا مهمة مبكرة مخترعة).
 */
export const reverificationDueHandler: TransitionHandler<"reverification_due"> = async context => {
  const { app, decision } = await decisionFor(context);
  const lead = reverificationLeadDaysOf(context.config);
  if (!entitlementTiming(decision.entitlementEnd, lead, context.now).due)
    return stopT30("لم يحن موعد إعادة التحقق المبكر لهذا القرار، أو لا مهلة مسبقة معرّفة في نسخته.");
  const task = await ensureReverificationTask(context.tx, app, decision.id);
  return {
    dedupe: { scheme: "periodic", decisionId: decision.id },
    event: {
      message:
        "حان موعد إعادة التحقق الدوري قبل انتهاء مدة الاستحقاق، ومهمة إعادة التحقق للباحث قائمة.",
      metadata: {
        decisionId: decision.id,
        entitlementEnd: calendarDateString(decision.entitlementEnd),
        reverificationLeadDays: lead,
        taskId: task.taskId,
        taskOutcome: task.outcome,
      },
    },
    result: { taskId: task.taskId },
  };
};

/**
 * T30 entitlement_ended (يوم الرياض بعد entitlementEnd): علامة إيقاف واحدة سارية (activeKey = '{applicationId}': يُقرأ الساري أولًا ثم يُدرج،
 * وER_DUP_ENTRY على القيد يعيد suspensionId = null)، ومعها مهمة إعادة التحقق نفسها. لا applicationColumns ولا stopReasonCode
 * والأهلية والمحاور كما هي. لا يرفع هذا المعالج العلامة: يرفعها القرار البديل في T20 وT21 (liftSuspensionsOnDecision).
 */
export const entitlementEndedHandler: TransitionHandler<"entitlement_ended"> = async context => {
  const { app, decision } = await decisionFor(context);
  if (!entitlementTiming(decision.entitlementEnd, null, context.now).ended)
    return stopT30("لم تنقضِ مدة الاستحقاق لهذا القرار بعد بتوقيت الرياض.");
  const activeKey = suspensionActiveKey(app.id);
  const active = await context.tx
    .select({ id: grantSuspensions.id })
    .from(grantSuspensions)
    .where(eq(grantSuspensions.activeKey, activeKey))
    .limit(1)
    .for("update");
  let suspensionId: number | null = null;
  if (!active[0]) {
    try {
      const created = await context.tx.insert(grantSuspensions).values({
        applicationId: app.id,
        decisionId: decision.id,
        reason: "entitlement_ended",
        raisedByUserId: null,
        raisedAt: context.now,
        activeKey,
      });
      suspensionId = Number(created[0].insertId);
    } catch (error) {
      if (!isDuplicateKey(error, "grant_suspensions_active_key_uq")) throw error;
    }
  }
  const task = await ensureReverificationTask(context.tx, app, decision.id);
  return {
    event: {
      message:
        "انقضت مدة الاستحقاق، فعُلّقت المنحة بعلامة إيقاف حتى تكتمل إعادة التحقق، ومهمة إعادة التحقق للباحث قائمة. الأهلية لا تتغير بانقضاء المدة.",
      metadata: {
        decisionId: decision.id,
        entitlementEnd: calendarDateString(decision.entitlementEnd),
        suspensionId,
        taskId: task.taskId,
        taskOutcome: task.outcome,
      },
    },
    result: { suspensionId, taskId: task.taskId },
  };
};

/**
 * رفع علامة الإيقاف السارية للطلب عند تسجيل قرار نهائي جديد (T20 وT21، decisionWorkflow.ts) في المعاملة نفسها: liftedAt وliftedByUserId
 * وactiveKey = NULL ومعها note، مرة واحدة (بشرط activeKey غير فارغ). العلامة تخص القرار السابق الذي انقضت مدته، والقرار الجديد يحمل مدته.
 * لا تغيّر الأهلية ولا المحاور. يعيد عدد ما رُفع.
 */
export async function liftSuspensionsOnDecision(
  tx: Tx,
  applicationId: number,
  decisionId: number,
  now: Date,
  actorUserId: number | null
): Promise<number> {
  const result = await tx
    .update(grantSuspensions)
    .set({
      liftedAt: now,
      liftedByUserId: actorUserId,
      activeKey: null,
      note: `رُفعت بقرار نهائي بديل رقم ${decisionId} بعد إعادة التحقق.`,
    })
    .where(
      and(eq(grantSuspensions.applicationId, applicationId), isNotNull(grantSuspensions.activeKey))
    );
  return Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
}
