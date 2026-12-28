/**
 * عقد المنفّذ. الأنواع، والأخطاء، ومفاتيح منع التكرار، وسياق النظام، وتوقيعات المعالجات وفحوص الدخول.
 * التنفيذ في server/workflow/executor.ts، والمستدعون (applications وcasework وjobs) يبنون عليه
 * ويختبرون على المنفّذ الحقيقي وMySQL حقيقية.
 *
 * تدفق runTransitions: قفل الصف FOR UPDATE مرة واحدة ← لكل خطوة: from ثم sod ثم entryChecks ← منع التكرار (بعد الصلاحية
 * وفصل الواجبات) ← handler يكتب كيانات البطاقة ويعيد AxisPatch ← assertInvariants ← deriveLegacyState وawaiting ← UPDATE بشرط
 * stateVersion (زيادة واحدة مهما تعددت الخطوات) ← حدث لكل خطوة (المفتاح على حدث الخطوة الأخيرة) ← المهل بـ openKey ← الإشعارات بـ dedupeKey
 * (المهل قبل الإشعارات، فيحمل الإشعار الموعد الجديد ويُربط basisNotificationId بعد الإدراج).
 * اختيار الإشعارات وآثار المهل ونطاق منع التكرار لكل خطوة بالدوال النقية في shared/workflow/outputs.ts (selectNotificationRules
 * وselectDeadlineEffects وresolveDedupeScope وassertHandlerTemplateValues)، من البطاقة وHandlerResult.notify/deadlines/dedupe/notificationValues،
 * فلا يحتاج مسار إلى تعديل البطاقات.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { TrpcContext } from "../_core/context";
import type { DbOrTx } from "../db";
import type { SupportApplication } from "../../drizzle/schema";
import type { Axes, AxisPatch } from "@shared/workflow/axes";
import type {
  DeadlineEffect,
  EntryCheckKey,
  SodRuleKey,
  TransitionCard,
  TransitionKey,
} from "@shared/workflow/transitions";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { stopReasonApplicantMessage, stopReasonStaffMessage } from "@shared/workflow/stopReasons";
import type {
  ApplicantVisibleEventType,
  NotificationDedupeScope,
  NotificationKind,
  TemplateValues,
} from "@shared/workflow/notificationTemplates";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import type { LegacyApplicationState } from "@shared/workflow/legacyState";
import type { SodExceptionScope } from "../domain/separationOfDuties";

/** مقبض المعاملة: drizzle MySqlTransaction (نوع فرعي من MySqlDatabase). executeTransition وbumpDataRevision لا يفتحان معاملة أبدًا. */
export type Tx = DbOrTx;

// ── السياق ──

/**
 * الفاعل المسبِّب لخطوة نظام تتبع كتابة بشرية (T18): الحدث يحمل actorUserId الكاتب وtriggerEventId، لا system وحده.
 * eventId = حدث الكتابة المسبِّبة (bumpDataRevision)، أو null داخل runTransitions فيملؤه المنفّذ بحدث الخطوة المسبِّبة عند الإدراج.
 */
export type SystemTrigger = {
  actorUserId: number | null;
  eventId: number | null;
  transitionKey?: TransitionKey;
};
/**
 * سياق النظام للمهام: actorUserId = null وactorRole = 'system'، وقواعد فصل الواجبات تعامل null بأنه لا تعارض.
 * trigger: يكتب المنفّذ actorUserId الحدث = trigger.actorUserId، ومعه metadata.triggerActorUserId وtriggerEventId، وactorRole = 'system'.
 */
export type SystemContext = {
  kind: "system";
  actorUserId: null;
  actorRole: "system";
  /** اسم المهمة أو السبب، يُحفظ في metadata.systemReason. */ reason: string;
  trigger?: SystemTrigger;
};
export type ActorContext = TrpcContext | SystemContext;
export const systemContext = (reason: string, trigger?: SystemTrigger): SystemContext => ({
  kind: "system",
  actorUserId: null,
  actorRole: "system",
  reason,
  ...(trigger ? { trigger } : {}),
});
export const isSystemContext = (ctx: ActorContext): ctx is SystemContext =>
  (ctx as SystemContext).kind === "system";
/** معرّف الفاعل البشري أو null للنظام. */
export const actorUserIdOf = (ctx: ActorContext): number | null =>
  isSystemContext(ctx) ? null : (ctx.user?.id ?? null);

/** صف الطلب كما قُرئ بـ SELECT ... FOR UPDATE داخل المعاملة، ومعه محاوره. لا يُقرأ خارج المعاملة ثم يُكتب. */
export type LockedApplication = Readonly<SupportApplication> & { readonly axes: Readonly<Axes> };

// ── منع التكرار (الخطوة 2 في executor.ts) ──

/** مدخل العميل: uuid فقط. أي قيمة تبدأ بـ sys: ليست uuid فتُرفض تلقائيًا. تُستعمل في كل إجراء كاتب. */
export const idempotencyKeyInput = z
  .string()
  .uuid("مفتاح منع التكرار يجب أن يكون معرّفًا فريدًا (uuid).");
export const SYSTEM_IDEMPOTENCY_PREFIX = "sys:";
/** مفتاح النظام، مثل systemIdempotencyKey("deadline", 42, "expire") = 'sys:deadline:42:expire'. ≤ 64 حرفًا. */
export function systemIdempotencyKey(...parts: Array<string | number>): string {
  const key = `${SYSTEM_IDEMPOTENCY_PREFIX}${parts.join(":")}`;
  if (key.length > 64) throw new Error("مفتاح منع تكرار النظام أطول من 64 حرفًا.");
  return key;
}
/** فضاء المفتاح لكل فاعل (idempotencyActor): 'u:{id}' أو 'system'، فلا يحجز مستخدم مفتاح النظام ولا يرى نتيجة غيره. */
export const idempotencyActorFor = (ctx: ActorContext): string =>
  isSystemContext(ctx) ? "system" : `u:${ctx.user?.id ?? 0}`;
/** يرفض مفتاح نظام يأتي من مستخدم، ومفتاح مستخدم ليس uuid. */
export function assertIdempotencyKeyAllowed(ctx: ActorContext, key: string | undefined): void {
  if (key === undefined) return;
  if (isSystemContext(ctx)) {
    if (!key.startsWith(SYSTEM_IDEMPOTENCY_PREFIX)) throw new Error("مفاتيح النظام تبدأ بـ sys:.");
    return;
  }
  if (!idempotencyKeyInput.safeParse(key).success)
    throw new TRPCError({ code: "BAD_REQUEST", message: "مفتاح منع التكرار غير صالح." });
}

/** JSON معياري (مفاتيح مرتبة، بلا undefined) لبصمة المدخل وبصمة الحزمة. */
export function canonicalJson(value: unknown): string {
  const normalise = (item: unknown): unknown => {
    if (item instanceof Date) return item.toISOString();
    if (Array.isArray(item)) return item.map(normalise);
    if (item && typeof item === "object") {
      return Object.fromEntries(
        Object.keys(item as Record<string, unknown>)
          .sort()
          .filter(key => (item as Record<string, unknown>)[key] !== undefined)
          .map(key => [key, normalise((item as Record<string, unknown>)[key])])
      );
    }
    return item;
  };
  return JSON.stringify(normalise(value));
}
/**
 * inputHash (char(64)): sha256 لـ {applicationId, steps:[{key, input}]} المعياري. المفتاح نفسه مع البصمة نفسها يعيد النتيجة المحفوظة
 * (metadata.result في حدث الخطوة الأخيرة) دون كتابة، ومع بصمة أو إجراء مختلف يعطي CONFLICT بالرمز idempotency_conflict.
 * المرفقات (base64) تُستبعد من البصمة ويحل محلها اسمها وحجمها وبصمتها، فلا تُحسب بصمة على ميغابايتات.
 */
export function canonicalInputHash(
  applicationId: number | "new",
  steps: ReadonlyArray<{ key: TransitionKey; input: unknown }>
): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        applicationId,
        steps: steps.map(step => ({ key: step.key, input: step.input })),
      })
    )
    .digest("hex");
}

// ── الأخطاء ──

/**
 * ما تحمله أخطاء المنفّذ في cause، ويعرضه errorFormatter في data.workflow للواجهة (server/_core/trpc.ts).
 * audience: "applicant" لبطاقات actor: "applicant_party" (يضبطه المنفّذ من البطاقة)، فلا تصل رسالة الموظف ولا رمز القرار إلى المتقدم.
 */
export type WorkflowErrorAudience = "staff" | "applicant";
export type WorkflowErrorCause = {
  kind: "workflow";
  stops: StopReasonCode[];
  decisionCode?: string;
  transitionKey?: TransitionKey;
  audience?: WorkflowErrorAudience;
};
export type WorkflowErrorCode =
  | "BAD_REQUEST"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PRECONDITION_FAILED"
  | "PAYLOAD_TOO_LARGE"
  | "INTERNAL_SERVER_ERROR"
  | "NOT_IMPLEMENTED"
  | "SERVICE_UNAVAILABLE";

class WorkflowCause extends Error {
  constructor(readonly payload: WorkflowErrorCause) {
    super(payload.stops.join(","));
    this.name = "WorkflowCause";
  }
}

/**
 * خطأ المنفّذ: رسالة عربية (أول رمز توقف إن لم تُعطَ)، وكل رموز التوقف في cause.
 * الربط المعتمد للرموز: invalid_from_state → BAD_REQUEST، وparty_conflict وsod_violation وrecused وnot_session_manager → FORBIDDEN،
 * وstate_conflict وidempotency_conflict → CONFLICT، وworkflow_frozen → SERVICE_UNAVAILABLE، وبقية رموز التوقف → BAD_REQUEST.
 */
export function workflowError(
  code: WorkflowErrorCode,
  stops: readonly StopReasonCode[],
  options: {
    message?: string;
    decisionCode?: string;
    transitionKey?: TransitionKey;
    audience?: WorkflowErrorAudience;
  } = {}
): TRPCError {
  const list = stops.length ? [...stops] : (["invalid_from_state"] as StopReasonCode[]);
  const message =
    options.message ??
    (options.audience === "applicant"
      ? applicantSafeWorkflowMessage(list)
      : stopReasonStaffMessage(list[0]));
  return new TRPCError({
    code,
    message,
    cause: new WorkflowCause({
      kind: "workflow",
      stops: list,
      decisionCode: options.decisionCode,
      transitionKey: options.transitionKey,
      audience: options.audience,
    }),
  });
}
/** رسالة عامة آمنة حين لا يكون لأي رمز رسالة للمتقدم (رموز فصل الواجبات والتصويت). */
export const APPLICANT_GENERIC_WORKFLOW_MESSAGE =
  "تعذر تنفيذ هذا الإجراء على طلبك الآن. راجع حالة الطلب، أو تواصل مع فريق الدعم.";
/** أول رسالة متقدم آمنة بين الرموز، وإلا الرسالة العامة. */
export function applicantSafeWorkflowMessage(stops: readonly StopReasonCode[]): string {
  for (const stop of stops) {
    const message = stopReasonApplicantMessage(stop);
    if (message) return message;
  }
  return APPLICANT_GENERIC_WORKFLOW_MESSAGE;
}
/**
 * ما يصل المتقدم من خطأ المنفّذ (errorFormatter): الرموز التي لها رسالة متقدم فقط، بلا decisionCode ولا transitionKey، ورسالة آمنة.
 * القاعدة: يُعامل المستدعي متقدمًا ما لم يحمل دورًا من أدوار الموظفين غير proxy_applicant، أو كان الخطأ لبطاقة جمهورها المتقدم.
 */
export function applicantSafeWorkflowError(cause: WorkflowErrorCause): {
  message: string;
  workflow: Pick<WorkflowErrorCause, "kind" | "stops">;
} {
  return {
    message: applicantSafeWorkflowMessage(cause.stops),
    workflow: {
      kind: "workflow",
      stops: cause.stops.filter(stop => stopReasonApplicantMessage(stop) !== null),
    },
  };
}
/** يستخرج سبب المنفّذ من أي خطأ (للاختبارات وerrorFormatter). */
export function workflowCauseOf(error: unknown): WorkflowErrorCause | null {
  const cause = (error as { cause?: unknown })?.cause;
  return cause instanceof WorkflowCause ? cause.payload : null;
}
// not_round_member وaccount_inactive (T15) وdelegation_missing (T20 وT29: تفويض لغير الفاعل أو منتهٍ أو ملغى) رفض صلاحية.
const FORBIDDEN_STOPS: readonly StopReasonCode[] = [
  "party_conflict",
  "sod_violation",
  "recused",
  "not_session_manager",
  "membership_inactive",
  "decision_vote_mismatch",
  "not_round_member",
  "account_inactive",
  "delegation_missing",
];
const CONFLICT_STOPS: readonly StopReasonCode[] = ["state_conflict", "idempotency_conflict"];
/** رمز tRPC الافتراضي لرمز توقف. */
export function errorCodeForStop(stop: StopReasonCode): WorkflowErrorCode {
  if (FORBIDDEN_STOPS.includes(stop)) return "FORBIDDEN";
  if (CONFLICT_STOPS.includes(stop)) return "CONFLICT";
  if (stop === "workflow_frozen") return "SERVICE_UNAVAILABLE";
  return "BAD_REQUEST";
}
/** خطأ تلقيه المعالجات وفحوص الدخول لإيقاف الخطوة برموز توقف (المنفّذ يحوّله إلى workflowError). */
export class WorkflowStopError extends Error {
  constructor(
    readonly stops: StopReasonCode[],
    readonly options: { message?: string; decisionCode?: string } = {}
  ) {
    super(options.message ?? stopReasonStaffMessage(stops[0]));
    this.name = "WorkflowStopError";
  }
}
export const workflowNotImplemented = (what: string) =>
  new TRPCError({ code: "NOT_IMPLEMENTED", message: what });

/** WORKFLOW_FREEZE=true: runTransitions وbumpDataRevision وdecide وcastVote ترفض برسالة صيانة. يتحقق env.ts من القيمة. */
export const workflowFrozen = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.WORKFLOW_FREEZE?.trim().toLowerCase() === "true";

// ── المعالجات والخطوات ──

/**
 * مدخلات البطاقات ومخرجاتها: تضيفها المسارات بدمج الواجهات (declaration merging) في ملفاتها دون تعديل هذا الملف:
 *   declare module "../workflow/contract" { interface TransitionInputMap { submit: { documents: PreparedDocument[] } } }
 * البطاقة غير المذكورة مدخلها Record<string, unknown>.
 */
export interface TransitionInputMap {}
export interface TransitionOutputMap {}
export type TransitionInput<K extends TransitionKey> = K extends keyof TransitionInputMap
  ? TransitionInputMap[K]
  : Record<string, unknown>;
export type TransitionOutput<K extends TransitionKey> = K extends keyof TransitionOutputMap
  ? TransitionOutputMap[K]
  : Record<string, unknown> | undefined;

export type HandlerContext<K extends TransitionKey> = {
  tx: Tx;
  /** null فقط للخطوة الأولى save_draft على طلب جديد ("new")؛ المعالج يدرج الصف ويعيد createdApplicationId. */
  app: LockedApplication | null;
  /** المحاور بعد الخطوات السابقة في runTransitions نفسها (في الذاكرة). */
  axes: Axes;
  actor: ActorContext;
  card: TransitionCard;
  input: TransitionInput<K>;
  now: Date;
  /** resolveWorkflowConfig(نسخة الطلب.workflowSchema). */
  config: WorkflowConfig;
  /**
   * الرموز التي قبلتها تمريرة card.sod احتياطًا لهذه الخطوة (allowed)، يمررها المعالج إلى فحوصه تحت القفل
   * (benefitSeparationError وفحص legacy_reopen_guards في server/workflow/entryChecks.ts) فلا يرفض ما قبلته التمريرة. غيابها = صارم.
   */
  sodExceptions?: SodExceptionScope;
};

/** ما يعيده المعالج. patch يجب أن يقتصر على card.mayChange (وإلا خطأ داخلي)، وللبطاقة الثابتة يدمجه المنفّذ مع card.to. */
export type HandlerResult<K extends TransitionKey> = {
  patch?: AxisPatch;
  /** لطلب جديد فقط (save_draft). */
  createdApplicationId?: number;
  /**
   * message: رسالة الموظف. applicantMessageKey: رسالة الحدث للمتقدم من APPLICANT_EVENT_MESSAGES إن خالفت card.outputs.applicantEventMessage
   * أو نوع الحدث (فرع طلب المعلومات في T20i: "completion_requested"). لا يُكتب نص حر في applicantMessage أبدًا.
   */
  event?: {
    message: string;
    metadata?: Record<string, unknown>;
    evaluationId?: number | null;
    policyVersionId?: number | null;
    reasonCode?: string | null;
    correctsEventId?: number | null;
    applicantMessageKey?: ApplicantVisibleEventType;
  };
  /**
   * قيم متغيرات قوالب الإشعار التي لا يعرفها المنفّذ، وهي card.outputs.handlerValues بالضبط: itemsAr (أسماء البنود من القائمة المعرّفة،
   * labelAr مفصولة بـ «، »)، وapplicantReasonAr (يعاينه الرئيس قبل الإرسال). يتحقق منها assertHandlerTemplateValues للقواعد المختارة.
   * المنفّذ يملأ (shared/workflow/outputs.ts): referenceLabel وapplicationId وstatusHeadlineAr (deriveApplicantStatus بعد الخطوة)، و
   * DEADLINE_TEMPLATE_VARIABLES من المهلة المفتوحة الحالية بعد تطبيق آثار المهل للخطوة (dueAtAr من openKey='{applicationId}:completion'،
   * وappealDueAtAr من '{applicationId}:appeal_window'، تُقرأ في المعاملة نفسها، بـ formatRiyadhDateTime) سواء فتحتها الخطوة أم لا
   * (تذكيرا T08 يأخذان موعد المهلة القائمة، وT08x الموعد بعد التمديد). ثم pickTemplateValues(kind, …) لكل قالب. قيمة يمررها المعالج
   * لمتغير يملؤه المنفّذ تُتجاهل (المنفّذ يكتب فوقها).
   */
  notificationValues?: TemplateValues;
  /**
   * اختيار الإشعارات (selectNotificationRules في shared/workflow/outputs.ts): undefined = قواعد البطاقة غير optional التي يطابق when فيها
   * المحاور بعد الخطوة؛ وقائمة أنواع = تلك الأنواع وحدها (من المعلنة في البطاقة، وإلا خطأ داخلي)؛ و[] = بلا إشعار. T08 يسمّي
   * completion_reminder_1 أو completion_reminder_2.
   */
  notify?: readonly NotificationKind[];
  /**
   * اختيار آثار المهل (selectDeadlineEffects): undefined = المعلنة غير optional التي يطابق when فيها المحاور بعد الخطوة؛ وغيره = هذه وحدها،
   * وكل أثر يطابق معلنًا (T20 وT21 يعيدان [cancel_open completion، open appeal_window] مع notify: ["decision_recorded_appealable"]).
   */
  deadlines?: readonly DeadlineEffect[];
  /** نطاق مفتاح منع تكرار الإشعار (resolveDedupeScope): إلزامي بالصيغة المعلنة لبطاقات card.outputs.dedupe ≠ transition (T08 وT08x وT09 وT30). */
  dedupe?: NotificationDedupeScope;
  /**
   * أعمدة غير المحاور في support_applications يكتبها المنفّذ في UPDATE نفسه (stopReasonCode، currentDecisionId، closedAt…). state والمحاور ممنوعة هنا.
   * previousApplicationId وresubmissionStatement يكتبهما معالج T01 لإعادة التقديم (applications.resubmit) على الطلب الجديد وحده.
   */
  applicationColumns?: Partial<
    Pick<
      SupportApplication,
      | "stopReasonCode"
      | "currentDecisionId"
      | "withdrawnAt"
      | "closedAt"
      | "closedReasonCode"
      | "completedAt"
      | "assignedCaseWorkerId"
      | "verifiedData"
      | "selectedPolicyVersionId"
      | "submittedAt"
      | "applicantData"
      | "previousApplicationId"
      | "resubmissionStatement"
      | "answerProvenance"
    >
  >;
  /**
   * لآثار المهل (يكتبها server/workflow/deadlines.ts): startsAt وbasisNotificationKind لـ open، وnewDueAt وextensionReason لـ
   * supersede_and_open (T07) وextend (T08x: newDueAt = dueAt + تأخر التذكير، وextensionReason = 'auto_extended_late_reminder').
   */
  deadline?: {
    startsAt?: Date;
    basisNotificationKind?: string;
    extensionReason?: string;
    newDueAt?: Date;
  };
  /** يُحفظ في metadata.result لحدث الخطوة الأخيرة، ويُعاد كما هو عند إعادة المحاولة بالمفتاح نفسه. يجب أن يكون JSON. */
  result?: TransitionOutput<K>;
  /** T09: «يتخطى بلا خطأ» إن مُدّدت المهلة أو أُغلقت في الأثناء: لا كتابة ولا حدث. */
  skip?: true;
  /**
   * (T05 وT06 وT11): الخطوة غيّرت بيانات الطلب. هذا المسار الرسمي الوحيد لزيادة dataRevision داخل انتقال، ولاستدعاء T18
   * في المعاملة نفسها (DataChangedSignal). لا يكتب المعالج dataRevision بنفسه.
   */
  dataChanged?: DataChangedSignal;
};

/**
 * إشارة تغيّر البيانات من معالج (HandlerResult.dataChanged). بعد تطبيق محاور الخطوة في الذاكرة، يفعل المنفّذ ما يلي:
 *  1. bumpRevision: يزيد dataRevision بواحد. الزيادة في الذاكرة فورًا (app.dataRevision للخطوات التالية)، وفي UPDATE الصف نفسه
 *     بزيادة stateVersion الواحدة. فالمعالج يقيّم على app.dataRevision + 1 (insertEvaluation.dataRevision).
 *  2. إن كانت المداولة بعد الخطوة ∈ {in_preparation، awaiting_vote، awaiting_decision}، يستدعي assessDataChange (dataChanged.ts).
 *     - النتيجة material: يجري خطوة T18 التي أعادتها فورًا بعد الخطوة المسبِّبة، بسياق نظام فرعي systemContext("data_changed:{key}",
 *       trigger)، وتحت القفل نفسه وفي المعاملة نفسها، وبزيادة stateVersion الواحدة نفسها. تمر الخطوة بنوع الفاعل و«من» وفصل الواجبات
 *       وفحوص الدخول. حدثها بعد حدث الخطوة المسبِّبة، وactorUserId = الكاتب، وmetadata.triggerEventId = حدث الخطوة المسبِّبة.
 *       لا تظهر في نتيجة runTransitions، ولا تحمل مفتاح منع التكرار.
 *     - النتيجة minor: حدث package_minor_divergence للموظفين بعد حدث الخطوة، ويبقى التصويت.
 *  forceMaterial: التغيير جوهري بالتعريف، فلا تُعاد قراءة السياسة. مثاله T05 في in_preparation: صار التحقق ناقصًا، فلم تعد الحزمة تمثل الطلب.
 */
export type DataChangedSignal = {
  bumpRevision?: boolean;
  forceMaterial?: boolean;
  /** سبب قصير يُمرَّر إلى assessDataChange ويُحفظ في الحدث. */ reason?: string;
};
export type TransitionHandler<K extends TransitionKey> = (
  context: HandlerContext<K>
) => Promise<HandlerResult<K>>;

/** خطوة في runTransitions: مالك الإجراء يقدّم معالج بطاقته (موجّه الطلبات لبطاقات الطلب، ودراسة الحالة للدراسة، والمهام والمنفّذ للنظام). */
export type TransitionStep<K extends TransitionKey = TransitionKey> = {
  key: K;
  input: TransitionInput<K>;
  handler: TransitionHandler<K>;
};
/**
 * خطوة لأي بطاقة بمدخلها ومعالجها المتطابقين (اتحاد موزَّع على المفاتيح). RunTransitionsArgs.steps يقبلها مباشرة، فتُجمع خطوات بطاقات
 * مختلفة في مصفوفة واحدة دون توسيع: TransitionStep<"submit"> لا يُسند إلى TransitionStep (اتحاد المفاتيح) مع strictFunctionTypes
 * لأن معامل المعالج يضيق، أما إلى AnyTransitionStep فيُسند.
 */
export type AnyTransitionStep = { [K in TransitionKey]: TransitionStep<K> }[TransitionKey];
/** يبني خطوة بأنواعها: step("submit", input, handler). */
export const step = <K extends TransitionKey>(
  key: K,
  input: TransitionInput<K>,
  handler: TransitionHandler<K>
): TransitionStep<K> => ({ key, input, handler });

export type TransitionResult<K extends TransitionKey = TransitionKey> = {
  key: K;
  applicationId: number;
  eventId: number;
  axesBefore: Axes;
  axesAfter: Axes;
  state: LegacyApplicationState;
  stateVersion: number;
  /** true: أُعيدت النتيجة المحفوظة بالمفتاح نفسه دون كتابة. */
  replayed: boolean;
  /** true: تخطت الخطوة بلا كتابة (HandlerResult.skip). */
  skipped: boolean;
  result: TransitionOutput<K>;
};

export type RunTransitionsArgs = {
  applicationId: number | "new";
  steps: readonly AnyTransitionStep[];
  /** من العميل uuid، ومن النظام sys:…. اختياري للإجراءات القائمة (submit) وإلزامي في الجديدة. */
  idempotencyKey?: string;
  now?: Date;
};

// ── فحوص الدخول وفصل الواجبات (server/workflow/entryChecks.ts) ──

export type EntryCheckContext = {
  tx: Tx;
  app: LockedApplication | null;
  axes: Axes;
  actor: ActorContext;
  card: TransitionCard;
  input: unknown;
  now: Date;
  config: WorkflowConfig;
};
export type EntryCheckResult =
  { ok: true } | { ok: false; stops: StopReasonCode[]; message?: string; decisionCode?: string };
export type EntryCheckFn = (context: EntryCheckContext) => Promise<EntryCheckResult>;
/** سجل كامل بالأنواع: كل مفتاح في ENTRY_CHECK_KEYS له تنفيذ (يُفرض وقت الترجمة). */
export type EntryCheckRegistry = { readonly [K in EntryCheckKey]: EntryCheckFn };

/**
 * sodScope: تمرره تمريرة card.sod لقواعدها القابلة (RELAXABLE_SOD_RULES) إلى الدوال النقية. independentCandidate: الفحص الصارم لمرشح
 * «مستقل متاح» لا للفاعل (sodWithFallback)، فيُفحص كاملًا (مثل «اعتمد من قبل» في T25) لأن نتيجته لا تسبق منع التكرار.
 */
export type SodCheckContext = EntryCheckContext & {
  actorUserId: number | null;
  sodScope?: SodExceptionScope;
  independentCandidate?: boolean;
};
/** يعيد سبب الرفض بالعربية أو null، ويُحوَّل إلى FORBIDDEN برمز القاعدة (stopForSodRule في entryChecks.ts، وSOD_RULE_STOPS في shared/workflow/transitions.ts). */
export type SodCheckFn = (context: SodCheckContext) => Promise<string | null>;
export type SodCheckRegistry = { readonly [K in SodRuleKey]: SodCheckFn };

// ── واجهة المنفّذ (يُكتب التنفيذ في executor.ts بهذه التوقيعات تمامًا) ──

export type ExecutorApi = {
  runTransitions(ctx: ActorContext, args: RunTransitionsArgs): Promise<TransitionResult[]>;
  executeTransition<K extends TransitionKey>(
    tx: Tx,
    locked: LockedApplication,
    ctx: ActorContext,
    args: { step: TransitionStep<K>; now: Date }
  ): Promise<TransitionResult<K>>;
  bumpDataRevision(
    tx: Tx,
    locked: LockedApplication,
    ctx: ActorContext,
    cause: { eventId: number }
  ): Promise<void>;
  lockApplication(tx: Tx, applicationId: number): Promise<LockedApplication>;
};
