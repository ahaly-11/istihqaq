/**
 * منفّذ الانتقالات. التوقيعات مطابقة تمامًا لـ ExecutorApi في ./contract.
 * هذا الملف هو الكاتب الوحيد لـ support_applications.state ومحاور الطلب، ولا منطق فيه خاصًا ببطاقة: يقرأ البطاقة
 * من shared/workflow/transitions.ts ويختار مخرجاتها بدوال shared/workflow/outputs.ts.
 *
 * runTransitions يفتح معاملة واحدة، ويقفل الصف مرة واحدة (SELECT ... FOR UPDATE)، ثم:
 *  1. تمريرة أمنية لكل الخطوات: نوع الفاعل والصلاحية، وcard.sod (SOD_CHECKS)، وفحوص الأمن (party_of_application).
 *  2. منع التكرار بعد الصلاحية وفصل الواجبات: (idempotencyActor، idempotencyKey) بالبصمة نفسها يعيد النتيجة المحفوظة دون كتابة،
 *     وبغيرها CONFLICT idempotency_conflict. ⚠ يقع قبل فحص «من» عمدًا: إعادة المحاولة بعد نجاح الإجراء تجد المحاور تغيّرت،
 *     فلو سبقها «من» لرُدّت الضغطة الثانية بخطأ بدل النتيجة المحفوظة («الضغطة المزدوجة على الجوال لا تنشئ طلبين»).
 *  3. لكل خطوة: card.from (allowsNew للطلب الجديد)، ثم card.sod، ثم card.entryChecks (ENTRY_CHECKS، برموز ENTRY_CHECK_STOPS وحدها)، ثم المعالج،
 *     والمحاور في الذاكرة. HandlerResult.dataChanged يزيد dataRevision، وقد تتبعه خطوة T18 بسياق نظام فرعي (assessDataChange
 *     في dataChanged.ts) قبل الخطوة التالية، أو حدث package_minor_divergence. والخطوة التابعة لا تظهر في النتيجة ولا تحمل مفتاح منع التكرار.
 *  4. deriveLegacyState وawaiting، ثم UPDATE ... stateVersion = stateVersion + 1 WHERE id = ? AND stateVersion = ? (زيادة واحدة).
 *  5. حدث لكل خطوة (المفتاح وبصمة المدخل والنتيجة المحفوظة على حدث الخطوة الأخيرة).
 *  6. آثار المهل (deadlines.ts)، ثم assertInvariants على الجداول (I3 وI8 وI9 تتبع آثار المهل)، ثم الإشعارات بـ INSERT IGNORE.
 *  ER_DUP_ENTRY على قيد المفتاح (ضغطتان متزامنتان على طلب جديد): تُلغى المعاملة ويُقرأ الحدث الفائز.
 * WORKFLOW_FREEZE=true يرفض runTransitions وexecuteTransition وbumpDataRevision بـ workflow_frozen.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { applicationEvents, completionRequests, supportApplications } from "../../drizzle/schema";
import { getDb } from "../db";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import {
  hasAnyPermission,
  PERMISSIONS,
  roleForPermission,
  type Permission,
} from "@shared/permissions";
import {
  applyAxisPatch,
  axesFromRow,
  axesToColumns,
  AXIS_COLUMNS,
  AXIS_KEYS,
  INITIAL_AXES,
  axesMatch,
  changedAxes,
  type Axes,
  type AxisPatch,
} from "@shared/workflow/axes";
import { deriveAwaiting, type Awaiting } from "@shared/workflow/awaiting";
import {
  deriveLegacyState,
  type DecisionResult,
  type LegacyApplicationState,
} from "@shared/workflow/legacyState";
import {
  deriveApplicantStatus,
  safeReason,
  type ApplicantStatusContext,
} from "@shared/workflow/applicantStatus";
import {
  APPLICANT_EVENT_MESSAGES,
  isApplicantVisibleEventType,
  NOTIFICATION_TEMPLATES,
  type TemplateValues,
} from "@shared/workflow/notificationTemplates";
import {
  applicantStatusChanged,
  assertHandlerTemplateValues,
  CardOutputError,
  resolveDedupeScope,
  selectDeadlineEffects,
  selectNotificationRules,
} from "@shared/workflow/outputs";
import {
  activeEntryChecksFor,
  entryCheckMayEmit,
  TRANSITIONS,
  isTransitionActive,
  type TransitionCard,
  type TransitionKey,
} from "@shared/workflow/transitions";
import { activeWorkflowFeatures } from "./featureFlags";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import { resolveWorkflowConfig, type WorkflowConfig } from "@shared/workflow/workflowConfig";
import {
  actorUserIdOf,
  assertIdempotencyKeyAllowed,
  canonicalInputHash,
  errorCodeForStop,
  idempotencyActorFor,
  isSystemContext,
  systemContext,
  workflowError,
  workflowFrozen,
  workflowNotImplemented,
  WorkflowStopError,
  type ActorContext,
  type ExecutorApi,
  type HandlerResult,
  type LockedApplication,
  type TransitionResult,
  type TransitionStep,
  type Tx,
  type WorkflowErrorAudience,
} from "./contract";
import {
  activeVersionFor,
  ENTRY_CHECKS,
  isSkipStepSignal,
  partyRelation,
  RELAXABLE_SOD_RULES,
  SECURITY_ENTRY_CHECKS,
  selectedVersionOf,
  SOD_CHECKS,
  stopForSodRule,
} from "./entryChecks";
import { sodExceptionScope, type SodExceptionKey } from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";
import { assertInvariants, decisionResultOf } from "./invariants";
import {
  applyDeadlineEffects,
  completionRequestBaseline,
  linkBasisNotification,
  openDeadlineValues,
} from "./deadlines";
import { basisNotificationOf, insertStepNotifications } from "./notify";
import {
  assessDataChange,
  DELIBERATION_WITH_PACKAGE,
  invalidatePackageInputError,
  requiresForcedInvalidation,
  type DataChangeAssessment,
} from "./dataChanged";

// ── أدوات ──

type AnyHandlerResult = HandlerResult<TransitionKey>;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type CurrentApplication = Mutable<LockedApplication>;

/** أعمدة غير المحاور التي يجوز للمعالج طلب كتابتها في UPDATE نفسه (HandlerResult.applicationColumns). */
const APPLICATION_COLUMN_KEYS = [
  "stopReasonCode",
  "currentDecisionId",
  "withdrawnAt",
  "closedAt",
  "closedReasonCode",
  "completedAt",
  "assignedCaseWorkerId",
  "verifiedData",
  "selectedPolicyVersionId",
  "submittedAt",
  "applicantData",
  "previousApplicationId",
  "resubmissionStatement",
  "answerProvenance",
] as const;
const KNOWN_PERMISSIONS = new Set<string>(PERMISSIONS);

const internal = (message: string, cause?: unknown) =>
  new TRPCError({ code: "INTERNAL_SERVER_ERROR", message, cause });
const audienceOf = (cards: readonly TransitionCard[]): WorkflowErrorAudience =>
  cards.some(card => card.actor === "applicant_party") ? "applicant" : "staff";

function frozenError(cards: readonly TransitionCard[]) {
  return workflowError("SERVICE_UNAVAILABLE", ["workflow_frozen"], { audience: audienceOf(cards) });
}

/**
 * البطاقة القابلة للتنفيذ الآن (isTransitionActive في shared/workflow/transitions.ts): بطاقات المراحل غير المفعّلة معرّفة ولا تُنفَّذ
 * قبل مرحلتها، والبطاقة المؤقتة لا تُنفَّذ بعد سريان إيقافها. والمراحل المفعّلة الآن في WORKFLOW_ACTIVE_PHASES.
 */
function executableCard(key: TransitionKey): TransitionCard {
  const card = TRANSITIONS[key];
  if (!card) throw internal(`بطاقة غير معروفة: ${String(key)}`);
  if (!isTransitionActive(card))
    throw workflowNotImplemented(card.retiredIn ? "هذا الإجراء موقوف" : "هذا الإجراء غير مفعّل بعد");
  return card;
}

/** يحوّل أخطاء الفحوص والمعالجات إلى أخطاء المنفّذ، ويمرر غيرها كما هي. */
function translateError(
  error: unknown,
  card: TransitionCard,
  audience: WorkflowErrorAudience
): unknown {
  if (error instanceof WorkflowStopError) {
    const stops = error.stops.length ? error.stops : (["invalid_from_state"] as StopReasonCode[]);
    return workflowError(errorCodeForStop(stops[0]), stops, {
      message: audience === "staff" ? error.options.message : undefined,
      decisionCode: error.options.decisionCode,
      transitionKey: card.key,
      audience,
    });
  }
  if (error instanceof CardOutputError)
    return internal(`خطأ داخلي في مخرجات البطاقة ${card.code}: ${error.message}`, error);
  return error;
}

/** بصمة المدخل بلا محتوى المرفقات: كل حقل base64 يحل محله طوله وبصمته، فلا تُخزن ميغابايتات ولا تُكشف. */
function hashableInput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hashableInput);
  if (value instanceof Date) return value;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => {
        if (key === "base64" && typeof entry === "string")
          return [
            key,
            `sha256:${createHash("sha256").update(entry).digest("hex")}:${entry.length}`,
          ];
        return [key, hashableInput(entry)];
      })
    );
  }
  return value;
}

function stepPermissions(card: TransitionCard): Permission[] {
  return (card.permissions ?? []).filter((permission): permission is Permission =>
    KNOWN_PERMISSIONS.has(permission)
  );
}

/** نوع الفاعل يطابق البطاقة: النظام لبطاقات النظام وحدها، والإنسان بإحدى صلاحيات البطاقة. */
function assertActorFits(ctx: ActorContext, card: TransitionCard) {
  if (card.actor === "system") {
    if (!isSystemContext(ctx))
      throw new TRPCError({ code: "FORBIDDEN", message: "هذا الانتقال يجريه النظام وحده." });
    return;
  }
  if (isSystemContext(ctx)) throw internal(`البطاقة ${card.code} لا يجريها النظام.`);
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "سجّل الدخول أولًا." });
  if (!hasAnyPermission(ctx.user, stepPermissions(card)))
    throw new TRPCError({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
}

function actorRoleOf(ctx: ActorContext, card: TransitionCard): string | null {
  if (isSystemContext(ctx)) return "system";
  return roleForPermission(ctx.user?.roles, stepPermissions(card));
}

async function loadConfig(tx: Tx, app: LockedApplication | null): Promise<WorkflowConfig> {
  if (!app) return resolveWorkflowConfig(null);
  const version =
    (await selectedVersionOf(tx, app)) ?? (await activeVersionFor(tx, app.supportTypeId));
  try {
    return resolveWorkflowConfig(version?.workflowSchema ?? null);
  } catch (error) {
    throw internal((error as Error).message, error);
  }
}

// ── القفل ──

export const lockApplication: ExecutorApi["lockApplication"] = async (tx, applicationId) => {
  const rows = await tx
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1)
    .for("update");
  const row = rows[0];
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
  return { ...row, axes: axesFromRow(row) };
};

// ── الفحوص ──

type CheckScope = {
  tx: Tx;
  app: LockedApplication | null;
  axes: Axes;
  ctx: ActorContext;
  card: TransitionCard;
  input: unknown;
  now: Date;
  config: WorkflowConfig;
  audience: WorkflowErrorAudience;
};

/**
 * card.sod: يجمع الرفض ويرميه FORBIDDEN برمز كل قاعدة (stopForSodRule = SOD_RULE_STOPS)، ورسالة أول قاعدة للموظف.
 * القاعدة القابلة (RELAXABLE_SOD_RULES) تمر بالاحتياطي sodWithFallback: يُقبل شقها المسمى إن لم يوجد مستقل
 * متاح، والشق الصلب يبقى مرفوضًا. يعيد الرموز المستعملة لتُكتب بعد نجاح المعالج مرة واحدة.
 */
async function runSod(scope: CheckScope): Promise<SodExceptionKey[]> {
  const actorUserId = actorUserIdOf(scope.ctx);
  const stops: StopReasonCode[] = [];
  const used: SodExceptionKey[] = [];
  let message: string | undefined;
  const base = {
    tx: scope.tx,
    app: scope.app,
    axes: scope.axes,
    actor: scope.ctx,
    card: scope.card,
    input: scope.input,
    now: scope.now,
    config: scope.config,
  };
  for (const rule of scope.card.sod) {
    let reason = await SOD_CHECKS[rule]({ ...base, actorUserId });
    if (reason && actorUserId !== null && RELAXABLE_SOD_RULES.includes(rule)) {
      const outcome = await sodWithFallback(scope.tx, {
        actorUserId,
        parties: scope.app,
        check: (userId, sodScope) =>
          SOD_CHECKS[rule]({
            ...base,
            actorUserId: userId,
            sodScope,
            independentCandidate: userId !== actorUserId,
          }),
      });
      reason = outcome.error;
      for (const key of outcome.used) if (!used.includes(key)) used.push(key);
    }
    if (reason) {
      const stop = stopForSodRule(rule);
      if (!stops.includes(stop)) stops.push(stop);
      message ??= reason;
    }
  }
  if (stops.length)
    throw workflowError("FORBIDDEN", stops, {
      message: scope.audience === "staff" ? message : undefined,
      transitionKey: scope.card.key,
      audience: scope.audience,
    });
  return used;
}

/** card.entryChecks (أو بعضها): تُجمع الرموز كلها، وأولها يحدد رمز tRPC والرسالة. SkipStepSignal وTRPCError تمر كما هي. */
async function runEntryChecks(scope: CheckScope, keys: readonly (keyof typeof ENTRY_CHECKS)[]) {
  const stops: StopReasonCode[] = [];
  let message: string | undefined;
  let decisionCode: string | undefined;
  for (const key of keys) {
    const outcome = await ENTRY_CHECKS[key]({
      tx: scope.tx,
      app: scope.app,
      axes: scope.axes,
      actor: scope.ctx,
      card: scope.card,
      input: scope.input,
      now: scope.now,
      config: scope.config,
    });
    if (outcome.ok) continue;
    // عقد الرموز (ENTRY_CHECK_STOPS): رمز لم يعلنه الفحص خطأ داخلي، فلا يصل للواجهة رمز لا تعرفه البطاقة.
    const undeclared = outcome.stops.filter(stop => !entryCheckMayEmit(key, stop));
    if (undeclared.length)
      throw internal(
        `فحص الدخول ${key} أعاد رمزًا خارج عقده (ENTRY_CHECK_STOPS): ${undeclared.join("، ")}.`
      );
    for (const stop of outcome.stops) if (!stops.includes(stop)) stops.push(stop);
    message ??= outcome.message;
    decisionCode ??= outcome.decisionCode;
  }
  if (stops.length)
    throw workflowError(errorCodeForStop(stops[0]), stops, {
      message: scope.audience === "staff" ? message : undefined,
      decisionCode,
      transitionKey: scope.card.key,
      audience: scope.audience,
    });
}

// ── منع التكرار ──

type ReplayStep = {
  key: TransitionKey;
  eventId: number | null;
  skipped: boolean;
  result: unknown;
  axesBefore: Axes;
  axesAfter: Axes;
  state: LegacyApplicationState;
};
type ReplayRecord = { stateVersion: number; applicationId: number; steps: ReplayStep[] };
type IdempotencyContext = {
  key: string;
  actor: string;
  inputHash: string;
  applicationIdArg: number | "new";
  stepKeys: TransitionKey[];
};

/** يعيد النتيجة المحفوظة للمفتاح نفسه بالبصمة نفسها، أو null إن لم يوجد، أو يرمي idempotency_conflict. */
async function findReplay(
  db: Tx,
  idem: IdempotencyContext,
  audience: WorkflowErrorAudience
): Promise<TransitionResult[] | null> {
  const rows = await db
    .select({
      id: applicationEvents.id,
      applicationId: applicationEvents.applicationId,
      transitionKey: applicationEvents.transitionKey,
      inputHash: applicationEvents.inputHash,
      metadata: applicationEvents.metadata,
    })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.idempotencyActor, idem.actor),
        eq(applicationEvents.idempotencyKey, idem.key)
      )
    )
    .limit(1);
  const event = rows[0];
  if (!event) return null;
  const replay = (event.metadata as { replay?: ReplayRecord } | null)?.replay;
  const sameApplication =
    idem.applicationIdArg === "new" || idem.applicationIdArg === event.applicationId;
  if (
    !replay ||
    event.inputHash !== idem.inputHash ||
    !sameApplication ||
    !event.transitionKey ||
    !idem.stepKeys.includes(event.transitionKey as TransitionKey)
  ) {
    throw workflowError("CONFLICT", ["idempotency_conflict"], {
      transitionKey: (event.transitionKey as TransitionKey | null) ?? undefined,
      audience,
    });
  }
  return replay.steps.map(step => ({
    key: step.key,
    applicationId: replay.applicationId,
    eventId: step.eventId ?? event.id,
    axesBefore: step.axesBefore,
    axesAfter: step.axesAfter,
    state: step.state,
    stateVersion: replay.stateVersion,
    replayed: true,
    skipped: step.skipped,
    result: step.result as never,
  }));
}

const DUPLICATE_KEY = "application_events_idempotency_uq";
function sqlErrorChain(
  error: unknown
): Array<{ code?: string; errno?: number; message?: string; sqlMessage?: string }> {
  const chain: Array<{ code?: string; errno?: number; message?: string; sqlMessage?: string }> = [];
  let current = error as { cause?: unknown } | undefined;
  for (let depth = 0; current && depth < 6; depth += 1) {
    chain.push(current as never);
    current = current.cause as { cause?: unknown } | undefined;
  }
  return chain;
}
const isIdempotencyDuplicate = (error: unknown) =>
  sqlErrorChain(error).some(
    item =>
      (item.code === "ER_DUP_ENTRY" || item.errno === 1062) &&
      `${item.sqlMessage ?? ""} ${item.message ?? ""}`.includes(DUPLICATE_KEY)
  );
/** الكاشف الوحيد للجمود (ER_LOCK_DEADLOCK) بسلسلة cause إلى عمق 6؛ تستعمله دراسة الحالة أيضًا (casework.ts retryOnDeadlock). */
export const isDeadlock = (error: unknown) =>
  sqlErrorChain(error).some(item => item.code === "ER_LOCK_DEADLOCK" || item.errno === 1213);

// ── التنفيذ ──

type StepRecord = {
  card: TransitionCard;
  step: TransitionStep;
  /** فاعل الخطوة: سياق الاستدعاء، أو سياق النظام الفرعي لخطوة T18 التابعة. */
  ctx: ActorContext;
  axesBefore: Axes;
  axesAfter: Axes;
  result: AnyHandlerResult;
  skipped: boolean;
  config: WorkflowConfig;
  eventId: number;
  state: LegacyApplicationState;
  /** خطوة T18 أضافها المنفّذ بعد خطوة غيّرت البيانات (HandlerResult.dataChanged). لا تظهر في النتيجة ولا تحمل مفتاح منع التكرار. */
  triggeredBy: StepRecord | null;
  /** تغيير غير جوهري بعد الخطوة: يُكتب بعد حدثها حدث package_minor_divergence. */
  minorDivergence?: { packageId: number; reasons: string[]; reason: string | null };
  /** الاستثناءات المعلنة التي استعملتها الخطوة: metadata.sodExceptions على حدثها، وsod_exception_used مرة واحدة بعده. */
  sodExceptions?: SodExceptionKey[];
};

type QueuedStep = {
  step: TransitionStep;
  card: TransitionCard;
  ctx: ActorContext;
  triggeredBy: StepRecord | null;
};

function awaitingFor(
  card: TransitionCard,
  axes: Axes,
  app: LockedApplication,
  ctx: ActorContext
): Awaiting {
  if (card.awaiting === "derive")
    return deriveAwaiting(axes, { assignedCaseWorkerId: app.assignedCaseWorkerId });
  const userId =
    card.awaiting.user === "assigned_caseworker"
      ? app.assignedCaseWorkerId
      : card.awaiting.user === "actor"
        ? actorUserIdOf(ctx)
        : null;
  return { role: card.awaiting.role, userId: userId ?? null };
}

function mergedPatch(card: TransitionCard, result: AnyHandlerResult): AxisPatch {
  const patch = result.patch ?? {};
  for (const axis of AXIS_KEYS)
    if (patch[axis] !== undefined && !card.mayChange.includes(axis))
      throw new CardOutputError(`${card.key}: المعالج غيّر المحور ${axis} خارج mayChange.`);
  return card.to === "computed" ? patch : { ...card.to, ...patch };
}

function checkedColumns(card: TransitionCard, result: AnyHandlerResult): Record<string, unknown> {
  const columns = (result.applicationColumns ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(columns))
    if (!(APPLICATION_COLUMN_KEYS as readonly string[]).includes(key))
      throw new CardOutputError(
        `${card.key}: العمود ${key} لا يكتبه المعالج عبر applicationColumns.`
      );
  return Object.fromEntries(Object.entries(columns).filter(([, value]) => value !== undefined));
}

/** كاتب الحدث: الإنسان الفاعل، أو الكاتب المسبِّب لخطوة نظام تتبع كتابة بشرية (SystemContext.trigger، T18)، وإلا null. */
const eventActorOf = (ctx: ActorContext): number | null =>
  isSystemContext(ctx) ? (ctx.trigger?.actorUserId ?? null) : actorUserIdOf(ctx);
const hasPackageDeliberation = (axes: Axes): boolean =>
  (DELIBERATION_WITH_PACKAGE as readonly string[]).includes(axes.deliberation);

/** حدث package_minor_divergence: تغيير غير جوهري بعد إعداد الحزمة، يظهر للموظفين ويبقى التصويت. */
async function insertMinorDivergenceEvent(
  tx: Tx,
  input: {
    applicationId: number;
    actorUserId: number | null;
    state: LegacyApplicationState;
    axes: Axes;
    policyVersionId: number | null;
    packageId: number;
    reasons: string[];
    reason: string | null;
    triggerEventId: number | null;
    triggerTransitionKey: TransitionKey | null;
    now: Date;
  }
) {
  await tx.insert(applicationEvents).values({
    applicationId: input.applicationId,
    actorUserId: input.actorUserId,
    eventType: "package_minor_divergence",
    fromState: input.state,
    toState: input.state,
    message:
      "تغيّرت بيانات الطلب بعد إعداد ملف العرض على اللجنة تغيّرًا غير جوهري، فبقي التصويت قائمًا.",
    metadata: {
      packageId: input.packageId,
      reasons: input.reasons,
      reason: input.reason,
      triggerEventId: input.triggerEventId,
      triggerTransitionKey: input.triggerTransitionKey,
      triggerActorUserId: input.actorUserId,
    },
    transitionKey: null,
    actorRole: "system",
    axesBefore: input.axes,
    axesAfter: input.axes,
    policyVersionId: input.policyVersionId,
    visibility: "staff",
    createdAt: input.now,
  });
}

/**
 * عقد نتيجة assessDataChange: الخطوة التابعة invalidate_package وحدها، ومدخلها {reasons غير فارغة، forced}، والإلغاء المفروض
 * لا يعيد "minor" (قد يعيد "none" حين لا حزمة غير منسوخة). يعيد رسالة الخلل أو null.
 */
function assessmentContractError(assessment: DataChangeAssessment, forced: boolean): string | null {
  if (assessment.kind === "minor")
    return forced ? "الإلغاء المفروض (forceMaterial) لا يعيد تغييرًا غير جوهري." : null;
  if (assessment.kind !== "material") return null;
  if (assessment.step.key !== "invalidate_package")
    return "الخطوة التابعة لتغيّر البيانات هي invalidate_package وحدها.";
  return invalidatePackageInputError(assessment.step.input, forced);
}

type ExecuteOptions = { now: Date; idempotency?: IdempotencyContext };

/**
 * now بثوانٍ كاملة: أعمدة timestamp في MySQL 8 تقرّب كسر الثانية إلى أقرب ثانية (لا تقتطعه)، فـ now بكسر ≥500ms يُخزَّن ثانية بعده،
 * فتنحرف المهل المحسوبة منه (T08x) وتسبق الطوابع الزمنية المخزّنة now الذي فحصت به فحوص الدخول. فتأخذ الفحوص والمعالج والكتابة القيمة نفسها.
 */
export const wholeSeconds = (value: Date): Date =>
  new Date(Math.floor(value.getTime() / 1000) * 1000);

/**
 * قلب المنفّذ داخل معاملة قائمة: locked = null لطلب جديد (تقبله البطاقة الأولى allowsNew وحدها، ومعالجها يعيد createdApplicationId).
 * خطوة أعاد معالجها dataChanged تزيد dataRevision في الذاكرة وفي UPDATE نفسه، ثم قد تتبعها خطوة T18 بسياق نظام فرعي
 * (assessDataChange في dataChanged.ts) في المعاملة نفسها وبزيادة stateVersion الواحدة.
 */
async function executeSteps(
  tx: Tx,
  locked: LockedApplication | null,
  ctx: ActorContext,
  steps: readonly TransitionStep[],
  options: ExecuteOptions
): Promise<TransitionResult[]> {
  if (!steps.length) throw new TRPCError({ code: "BAD_REQUEST", message: "لا خطوات للتنفيذ." });
  const cards = steps.map(step => executableCard(step.key));
  const audience = audienceOf(cards);
  if (workflowFrozen()) throw frozenError(cards);
  const now = wholeSeconds(options.now);
  let current: CurrentApplication | null = locked ? { ...locked, axes: { ...locked.axes } } : null;
  const initialConfig = await loadConfig(tx, current);

  // 1. تمريرة أمنية لكل الخطوات قبل منع التكرار.
  for (let index = 0; index < steps.length; index += 1) {
    const card = cards[index];
    assertActorFits(ctx, card);
    const scope: CheckScope = {
      tx,
      app: current,
      axes: current?.axes ?? { ...INITIAL_AXES },
      ctx,
      card,
      input: steps[index].input,
      now,
      config: initialConfig,
      audience,
    };
    await runSod(scope);
    const security = activeEntryChecksFor(card, activeWorkflowFeatures()).filter(key =>
      SECURITY_ENTRY_CHECKS.includes(key)
    );
    if (security.length) await runEntryChecks(scope, security);
  }

  // 2. منع التكرار.
  if (options.idempotency) {
    const replay = await findReplay(tx, options.idempotency, audience);
    if (replay) return replay;
  }

  // 3. الخطوات بالتتابع على المحاور في الذاكرة، ومعها خطوات T18 التابعة لتغيّر البيانات.
  let baselineRequestId = current ? await completionRequestBaseline(tx, current.id) : 0;
  let startVersion = current?.stateVersion ?? 0;
  const originalState: LegacyApplicationState | null = current?.state ?? null;
  let axes: Axes = current ? { ...current.axes } : { ...INITIAL_AXES };
  /** محاور الصف كما قُرئت تحت القفل: لا يكتب UPDATE إلا المحاور التي تغيرت عنها (فلا يمس التمويل والدفع: وحدة الصرف معطّلة في هذا الإصدار). */
  let runStartAxes: Axes = { ...axes };
  /** زيادات dataRevision من HandlerResult.dataChanged.bumpRevision، تُكتب في UPDATE نفسه. */
  let revisionBumps = 0;
  const records: StepRecord[] = [];
  const queue: QueuedStep[] = steps.map((step, index) => ({
    step,
    card: cards[index],
    ctx,
    triggeredBy: null,
  }));
  for (let index = 0; index < queue.length; index += 1) {
    const { step, card, ctx: stepCtx, triggeredBy } = queue[index];
    // الخطوة التابعة لم تمر بالتمريرة الأمنية: يُفحص نوع فاعلها هنا (بطاقة نظام بسياق نظام).
    if (triggeredBy) assertActorFits(stepCtx, card);
    const config = current === null ? initialConfig : await loadConfig(tx, current);
    const fromOk = current === null ? card.allowsNew === true : axesMatch(axes, card.from);
    if (!fromOk)
      throw workflowError("BAD_REQUEST", ["invalid_from_state"], {
        transitionKey: card.key,
        audience,
      });
    const scope: CheckScope = {
      tx,
      app: current,
      axes,
      ctx: stepCtx,
      card,
      input: step.input,
      now,
      config,
      audience,
    };
    let result: AnyHandlerResult;
    let sodUsed: SodExceptionKey[] = [];
    try {
      sodUsed = await runSod(scope);
      // فحوص الميزات غير المفعّلة لا تُجرى (مثل household_linked وcap_check على T23 إن لم تُفعَّل ميزة «الأسرة والسقف»). تُحدَّد الميزات بـ activeWorkflowFeatures،
      // وتفعّل الاختبارات ميزة حول نداء بعينه بـ withWorkflowFeaturesForTest.
      await runEntryChecks(scope, activeEntryChecksFor(card, activeWorkflowFeatures()));
      // الرموز التي قبلتها التمريرة وحدها تُمرر إلى المعالج (scope نفسه)، فلا يقبل المعالج تحت القفل ما لم تقبله.
      const sodExceptions = sodUsed.length ? sodExceptionScope(sodUsed) : undefined;
      result =
        (await (step.handler as (context: unknown) => Promise<AnyHandlerResult>)({
          tx,
          app: current,
          axes: { ...axes },
          actor: stepCtx,
          card,
          input: step.input,
          now,
          config,
          ...(sodExceptions ? { sodExceptions } : {}),
        })) ?? {};
    } catch (error) {
      if (isSkipStepSignal(error)) {
        records.push({
          card,
          step,
          ctx: stepCtx,
          axesBefore: axes,
          axesAfter: axes,
          result: {},
          skipped: true,
          config,
          eventId: 0,
          state: current?.state ?? "draft",
          triggeredBy,
        });
        continue;
      }
      throw translateError(error, card, audience);
    }
    if (result.skip) {
      records.push({
        card,
        step,
        ctx: stepCtx,
        axesBefore: axes,
        axesAfter: axes,
        result,
        skipped: true,
        config,
        eventId: 0,
        state: current?.state ?? "draft",
        triggeredBy,
      });
      continue;
    }
    try {
      if (current === null) {
        if (!result.createdApplicationId)
          throw new CardOutputError(`${card.key}: معالج الطلب الجديد لم يعد createdApplicationId.`);
        const created = await lockApplication(tx, result.createdApplicationId);
        if (
          !isSystemContext(stepCtx) &&
          stepCtx.user &&
          created.applicantUserId !== stepCtx.user.id &&
          created.submittedByUserId !== stepCtx.user.id
        )
          throw new CardOutputError(`${card.key}: الطلب الجديد لا يخص الفاعل.`);
        current = { ...created, axes: { ...created.axes } };
        axes = { ...created.axes };
        runStartAxes = { ...created.axes };
        startVersion = created.stateVersion;
        baselineRequestId = 0;
      } else if (result.createdApplicationId && result.createdApplicationId !== current.id) {
        throw new CardOutputError(`${card.key}: createdApplicationId للطلب الجديد وحده.`);
      }
      const axesAfter = applyAxisPatch(axes, mergedPatch(card, result));
      const columns = checkedColumns(card, result);
      current = { ...current, ...(columns as Partial<CurrentApplication>), axes: axesAfter };
      const record: StepRecord = {
        card,
        step,
        ctx: stepCtx,
        axesBefore: axes,
        axesAfter,
        result,
        skipped: false,
        config,
        eventId: 0,
        state: "draft",
        triggeredBy,
        ...(sodUsed.length ? { sodExceptions: sodUsed } : {}),
      };
      records.push(record);
      axes = axesAfter;

      // تغيّر البيانات داخل الخطوة (HandlerResult.dataChanged، T05 وT06 وT11).
      const signal = result.dataChanged;
      if (signal) {
        if (triggeredBy)
          throw new CardOutputError(`${card.key}: الخطوة التابعة لا تعيد dataChanged.`);
        if (signal.bumpRevision) {
          current = { ...current, dataRevision: current.dataRevision + 1 };
          revisionBumps += 1;
        }
        if (hasPackageDeliberation(axes)) {
          const triggerActor = eventActorOf(stepCtx);
          // الإلغاء مفروض بإشارة المعالج (T05 في in_preparation)، أو حين تبقى المداولة awaiting_* والتحقق ≠ complete.
          const forced = signal.forceMaterial === true || requiresForcedInvalidation(axes);
          const assessment = await assessDataChange({
            tx,
            app: current,
            axes: { ...axes },
            trigger: { actorUserId: triggerActor, transitionKey: card.key, eventId: null },
            forceMaterial: forced,
            reason: signal.reason ?? null,
            now,
            config,
          });
          const assessmentError = assessmentContractError(assessment, forced);
          if (assessmentError) throw new CardOutputError(`${card.key}: ${assessmentError}`);
          if (assessment.kind === "material") {
            const followUp = assessment.step as unknown as TransitionStep;
            queue.splice(index + 1, 0, {
              step: followUp,
              card: executableCard(followUp.key),
              ctx: systemContext(`data_changed:${card.key}`, {
                actorUserId: triggerActor,
                eventId: null,
                transitionKey: card.key,
              }),
              triggeredBy: record,
            });
          } else if (assessment.kind === "minor") {
            record.minorDivergence = {
              packageId: assessment.packageId,
              reasons: assessment.reasons,
              reason: signal.reason ?? null,
            };
          }
        }
      }
    } catch (error) {
      throw translateError(error, card, audience);
    }
  }

  /** الخطوات المطلوبة (بلا التابعة): منها النتيجة ومفتاح منع التكرار والنتيجة المحفوظة. */
  const requested = records.filter(item => !item.triggeredBy);
  const executed = records.filter(item => !item.skipped);
  if (!executed.length || !current) {
    return requested.map(item => ({
      key: item.step.key,
      applicationId: current?.id ?? 0,
      eventId: 0,
      axesBefore: item.axesBefore,
      axesAfter: item.axesAfter,
      state: current?.state ?? item.state,
      stateVersion: current?.stateVersion ?? 0,
      replayed: false,
      skipped: true,
      result: item.result.result as never,
    }));
  }
  const app = current;
  const last = requested.filter(item => !item.skipped).slice(-1)[0];

  try {
    // 4. الحالة القديمة المشتقة ومن ينتظر، ثم UPDATE بشرط stateVersion.
    const decisionResult: DecisionResult | null = await decisionResultOf(tx, app.currentDecisionId);
    for (const item of executed) item.state = deriveLegacyState(item.axesAfter, decisionResult);
    const state = deriveLegacyState(axes, decisionResult);
    const awaiting = awaitingFor(last.card, axes, app, ctx);
    const columns: Record<string, unknown> = {};
    for (const item of executed) Object.assign(columns, checkedColumns(item.card, item.result));
    if (axes.verification === "complete" && !app.completedAt && columns.completedAt === undefined)
      columns.completedAt = now;
    if (axes.request === "withdrawn" && !app.withdrawnAt && columns.withdrawnAt === undefined)
      columns.withdrawnAt = now;
    if (
      axes.request === "administratively_closed" &&
      columns.closedAt === undefined &&
      executed.some(item => item.axesBefore.request !== "administratively_closed")
    )
      columns.closedAt = now;
    const updated = await tx
      .update(supportApplications)
      .set({
        ...(columns as object),
        ...axesToColumns(
          Object.fromEntries(
            changedAxes(runStartAxes, axes).map(axis => [axis, axes[axis]])
          ) as AxisPatch
        ),
        state,
        awaitingRole: awaiting.role,
        awaitingUserId: awaiting.userId,
        ...(revisionBumps
          ? { dataRevision: sql`${supportApplications.dataRevision} + ${revisionBumps}` }
          : {}),
        stateVersion: sql`${supportApplications.stateVersion} + 1`,
      })
      .where(
        and(eq(supportApplications.id, app.id), eq(supportApplications.stateVersion, startVersion))
      );
    const affected = Number(
      (updated as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 0
    );
    if (affected !== 1)
      throw workflowError("CONFLICT", ["state_conflict"], {
        transitionKey: last.card.key,
        audience,
      });
    const stateVersion = startVersion + 1;

    // 5. الأحداث (للإضافة فقط: لا يُحدَّث حدث بعد إدراجه). المفتاح والبصمة والنتيجة المحفوظة على حدث آخر خطوة مطلوبة منفذة،
    // ومعرّفه هو نفسه عند الإعادة (eventId: null في replay يعني «هذا الحدث»). الخطوة التابعة (T18) حدثها بعد حدث الخطوة المسبِّبة.
    const replaySteps: ReplayStep[] = [];
    let previousState: LegacyApplicationState | null = originalState;
    for (const item of records) {
      if (item.skipped) {
        if (!item.triggeredBy)
          replaySteps.push({
            key: item.step.key,
            eventId: 0,
            skipped: true,
            result: item.result.result ?? null,
            axesBefore: item.axesBefore,
            axesAfter: item.axesAfter,
            state: previousState ?? state,
          });
        continue;
      }
      const isLast = item === last;
      const relation = isSystemContext(item.ctx) ? null : partyRelation(item.ctx, app);
      const messageKey =
        item.result.event?.applicantMessageKey ??
        item.card.outputs.applicantEventMessage ??
        item.card.outputs.event;
      if (item.card.applicantVisible && !isApplicantVisibleEventType(messageKey))
        throw new CardOutputError(`${item.card.key}: لا رسالة متقدم للحدث ${messageKey}.`);
      const metadata: Record<string, unknown> = { ...(item.result.event?.metadata ?? {}) };
      if (isSystemContext(item.ctx)) {
        metadata.systemReason = item.ctx.reason;
        if (item.ctx.trigger) {
          metadata.triggerActorUserId = item.ctx.trigger.actorUserId;
          metadata.triggerEventId = item.triggeredBy?.eventId ?? item.ctx.trigger.eventId;
          if (item.ctx.trigger.transitionKey)
            metadata.triggerTransitionKey = item.ctx.trigger.transitionKey;
        }
      }
      if (relation === "proxy") metadata.onBehalf = 1;
      if (item.sodExceptions?.length) metadata.sodExceptions = item.sodExceptions;
      if (isLast) {
        metadata.result = item.result.result ?? null;
        const remaining = records
          .slice(records.indexOf(item) + 1)
          .filter(rest => !rest.triggeredBy)
          .map(rest => ({
            key: rest.step.key,
            eventId: 0,
            skipped: true,
            result: rest.result.result ?? null,
            axesBefore: rest.axesBefore,
            axesAfter: rest.axesAfter,
            state: item.state,
          }));
        const replay: ReplayRecord = {
          stateVersion,
          applicationId: app.id,
          steps: [
            ...replaySteps,
            {
              key: item.step.key,
              eventId: null,
              skipped: false,
              result: item.result.result ?? null,
              axesBefore: item.axesBefore,
              axesAfter: item.axesAfter,
              state: item.state,
            },
            ...remaining,
          ],
        };
        metadata.replay = replay;
      }
      const created = await tx.insert(applicationEvents).values({
        applicationId: app.id,
        actorUserId: eventActorOf(item.ctx),
        eventType: item.card.outputs.event,
        fromState: previousState,
        toState: item.state,
        message: item.result.event?.message?.trim() || item.card.labelAr,
        metadata,
        transitionKey: item.card.key,
        actorRole: actorRoleOf(item.ctx, item.card),
        axesBefore: item.axesBefore,
        axesAfter: item.axesAfter,
        policyVersionId: item.result.event?.policyVersionId ?? app.selectedPolicyVersionId ?? null,
        evaluationId: item.result.event?.evaluationId ?? null,
        correctsEventId: item.result.event?.correctsEventId ?? null,
        reasonCode: item.result.event?.reasonCode ?? null,
        visibility: item.card.applicantVisible ? "applicant" : "staff",
        applicantMessage: item.card.applicantVisible
          ? applicantEventMessageFor(item.card, messageKey, item.result.notificationValues)
          : null,
        ...(isLast && options.idempotency
          ? {
              idempotencyActor: options.idempotency.actor,
              idempotencyKey: options.idempotency.key,
              inputHash: options.idempotency.inputHash,
            }
          : {}),
        createdAt: now,
      });
      item.eventId = Number((created as unknown as Array<{ insertId: number }>)[0].insertId);
      // الأثر مرة واحدة للخطوة المنفذة (إعادة المحاولة بالمفتاح نفسه تعيد النتيجة المحفوظة قبل الوصول إلى هنا، فلا تكتبه ثانية).
      const sodActor = eventActorOf(item.ctx);
      if (item.sodExceptions?.length && sodActor !== null)
        await recordSodExceptions(tx, {
          keys: item.sodExceptions,
          actorUserId: sodActor,
          entityType: "support_application",
          entityId: app.id,
          applicationId: app.id,
          referenceCode: app.referenceCode,
          transitionKey: item.card.key,
          app,
          now,
        });
      if (!item.triggeredBy)
        replaySteps.push({
          key: item.step.key,
          eventId: item.eventId,
          skipped: false,
          result: item.result.result ?? null,
          axesBefore: item.axesBefore,
          axesAfter: item.axesAfter,
          state: item.state,
        });
      if (item.minorDivergence)
        await insertMinorDivergenceEvent(tx, {
          applicationId: app.id,
          actorUserId: eventActorOf(item.ctx),
          state: item.state,
          axes: item.axesAfter,
          policyVersionId: app.selectedPolicyVersionId ?? null,
          ...item.minorDivergence,
          triggerEventId: item.eventId,
          triggerTransitionKey: item.card.key,
          now,
        });
      previousState = item.state;
    }

    // 6. المهل، ثم الثوابت، ثم الإشعارات.
    const opened = new Map<StepRecord, number[]>();
    for (const item of executed) {
      const effects = selectDeadlineEffects(item.card, {
        axesAfter: item.axesAfter,
        handlerDeadlines: item.result.deadlines,
      });
      if (!effects.length) continue;
      const outcome = await applyDeadlineEffects(
        {
          tx,
          applicationId: app.id,
          card: item.card,
          now,
          config: item.config,
          actorUserId: eventActorOf(item.ctx),
          deadline: item.result.deadline,
          completionRequestBaselineId: baselineRequestId,
        },
        effects
      );
      opened.set(
        item,
        outcome.opened.map(entry => entry.id)
      );
    }
    await assertInvariants(
      tx,
      {
        id: app.id,
        currentDecisionId: app.currentDecisionId ?? null,
        stopReasonCode: app.stopReasonCode ?? null,
      },
      axes
    );

    const deadlineValues = await openDeadlineValues(tx, app.id);
    const openRequests = await tx
      .select({ items: completionRequests.items })
      .from(completionRequests)
      .where(
        and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
      );
    const statusContext: ApplicantStatusContext = {
      applicationId: app.id,
      referenceLabel: app.referenceCode,
      openCompletionItemsAr: openRequests.flatMap(request =>
        (request.items ?? []).filter(item => !item.fulfilledAt).map(item => item.labelAr)
      ),
      dueAt: deadlineValues.completion?.dueAt ?? null,
      decisionResult,
      stopReasonCode: app.stopReasonCode ?? null,
      now,
    };
    for (const item of executed) {
      const rules = selectNotificationRules(item.card, {
        axesAfter: item.axesAfter,
        applicantStatusChanged: applicantStatusChanged(
          item.axesBefore,
          item.axesAfter,
          statusContext
        ),
        handlerNotify: item.result.notify,
      });
      const scope = resolveDedupeScope(item.card, item.result.dedupe);
      assertHandlerTemplateValues(item.card, rules, item.result.notificationValues);
      if (!rules.length) continue;
      const values: TemplateValues = {
        ...(item.result.notificationValues ?? {}),
        referenceLabel: app.referenceCode,
        applicationId: app.id,
        statusHeadlineAr: deriveApplicantStatus(item.axesAfter, statusContext).headlineAr,
      };
      delete values.dueAtAr;
      delete values.appealDueAtAr;
      if (deadlineValues.dueAtAr) values.dueAtAr = deadlineValues.dueAtAr;
      if (deadlineValues.appealDueAtAr) values.appealDueAtAr = deadlineValues.appealDueAtAr;
      const stepOpened = opened.get(item) ?? [];
      const variables = new Set(
        rules.flatMap(rule => NOTIFICATION_TEMPLATES[rule.kind].variables as readonly string[])
      );
      const deadlineId =
        "deadlineId" in scope
          ? scope.deadlineId
          : (stepOpened[0] ??
            (variables.has("dueAtAr")
              ? (deadlineValues.completion?.id ?? null)
              : variables.has("appealDueAtAr")
                ? (deadlineValues.appeal?.id ?? null)
                : null));
      const inserted = await insertStepNotifications({
        tx,
        app: {
          id: app.id,
          applicantUserId: app.applicantUserId,
          submittedByUserId: app.submittedByUserId ?? null,
          assignedCaseWorkerId: app.assignedCaseWorkerId ?? null,
        },
        actorUserId: eventActorOf(item.ctx),
        rules,
        scope,
        values,
        eventId: item.eventId,
        now,
        deadlineId,
      });
      const basis = basisNotificationOf(inserted, item.result.deadline?.basisNotificationKind);
      if (basis && stepOpened.length) await linkBasisNotification(tx, stepOpened, basis.id);
    }

    return requested.map(item => ({
      key: item.step.key,
      applicationId: app.id,
      eventId: item.eventId,
      axesBefore: item.axesBefore,
      axesAfter: item.axesAfter,
      state: item.skipped ? state : item.state,
      stateVersion,
      replayed: false,
      skipped: item.skipped,
      result: (item.result.result ?? undefined) as never,
    }));
  } catch (error) {
    throw translateError(error, last.card, audience);
  }
}

// ── واجهة المنفّذ ──

export const runTransitions: ExecutorApi["runTransitions"] = async (ctx, args) => {
  const cards = args.steps.map(step => executableCard(step.key));
  if (workflowFrozen()) throw frozenError(cards);
  if (!args.steps.length)
    throw new TRPCError({ code: "BAD_REQUEST", message: "لا خطوات للتنفيذ." });
  assertIdempotencyKeyAllowed(ctx, args.idempotencyKey);
  const db = await getDb();
  if (!db) throw internal("قاعدة البيانات غير متاحة حاليًا.");
  const now = args.now ?? new Date();
  const audience = audienceOf(cards);
  const idempotency: IdempotencyContext | undefined = args.idempotencyKey
    ? {
        key: args.idempotencyKey,
        actor: idempotencyActorFor(ctx),
        inputHash: canonicalInputHash(
          args.applicationId,
          args.steps.map(step => ({ key: step.key, input: hashableInput(step.input) }))
        ),
        applicationIdArg: args.applicationId,
        stepKeys: args.steps.map(step => step.key),
      }
    : undefined;
  const attempt = () =>
    db.transaction(async tx => {
      const locked =
        args.applicationId === "new" ? null : await lockApplication(tx, args.applicationId);
      // AnyTransitionStep (اتحاد موزَّع) إلى TransitionStep: آمن لأن كل خطوة تُنفَّذ بمدخلها ومعالجها المتطابقين.
      return executeSteps(tx, locked, ctx, args.steps as readonly TransitionStep[], {
        now,
        idempotency,
      });
    });
  // محاولة ثانية واحدة بعد ER_LOCK_DEADLOCK: MySQL أرجع المعاملة الخاسرة كلها، فإعادتها آمنة.
  for (let round = 0; ; round += 1) {
    try {
      return await attempt();
    } catch (error) {
      // ضغطتان متزامنتان بالمفتاح نفسه (طلب جديد لا صف يُقفل قبله): الفائز التزم، فتُقرأ نتيجته.
      if (idempotency && (isIdempotencyDuplicate(error) || isDeadlock(error))) {
        const replay = await findReplay(db, idempotency, audience);
        if (replay) return replay;
        if (isIdempotencyDuplicate(error))
          throw workflowError("CONFLICT", ["idempotency_conflict"], { audience });
      }
      if (!isDeadlock(error)) throw error;
      // لا يصل خطأ السائق (ونص SQL) إلى العميل: تعارض حالة يعيد المستخدم بعده المحاولة.
      if (round >= 1) throw workflowError("CONFLICT", ["state_conflict"], { audience });
    }
  }
};

/** خطوة واحدة داخل معاملة قائمة بعد lockApplication. لا يفتح معاملة، ولا يأخذ مفتاح منع تكرار. لاستدعاء ثانٍ في المعاملة نفسها أعد القفل أولًا. */
export const executeTransition: ExecutorApi["executeTransition"] = async (
  tx,
  locked,
  ctx,
  args
) => {
  const results = await executeSteps(tx, locked, ctx, [args.step as unknown as TransitionStep], {
    now: args.now,
  });
  return results[0] as never;
};

/**
 * للكتابات غير الانتقالية (الحقائق والأدلة والمرفقات والأحكام والبنود والأسرة) بعد lockApplication في المعاملة نفسها
 * يعيد فحص الحالة داخل القفل (finalStateMutationError ومحور الطلب)، ويتحقق أن الحدث المسبِّب للطلب نفسه، ثم يزيد dataRevision.
 * لا يغيّر stateVersion (ليس انتقالًا). ثم، إن كانت المداولة ∈ DELIBERATION_WITH_PACKAGE، assessDataChange (dataChanged.ts) على الصف
 * بعد الزيادة: material ← خطوة T18 بسياق نظام فرعي trigger = {الكاتب، حدث الكتابة} في المعاملة نفسها (زيادة stateVersion واحدة)،
 * وminor ← حدث package_minor_divergence.
 */
export const bumpDataRevision: ExecutorApi["bumpDataRevision"] = async (tx, locked, ctx, cause) => {
  if (workflowFrozen()) throw workflowError("SERVICE_UNAVAILABLE", ["workflow_frozen"]);
  const fresh = await lockApplication(tx, locked.id);
  if (
    fresh.requestStatus === "decided" ||
    fresh.requestStatus === "withdrawn" ||
    fresh.requestStatus === "administratively_closed" ||
    ["approved", "rejected", "ineligible", "closed"].includes(fresh.state)
  )
    throw workflowError("BAD_REQUEST", ["final_state_locked"]);
  if (fresh.requestStatus !== "submitted")
    throw workflowError("BAD_REQUEST", ["invalid_from_state"]);
  const event = await tx
    .select({ applicationId: applicationEvents.applicationId })
    .from(applicationEvents)
    .where(eq(applicationEvents.id, cause.eventId))
    .limit(1);
  if (!event[0] || event[0].applicationId !== locked.id)
    throw internal("حدث التغيير المسبِّب لا يخص هذا الطلب.");
  await tx
    .update(supportApplications)
    .set({ dataRevision: sql`${supportApplications.dataRevision} + 1` })
    .where(eq(supportApplications.id, locked.id));
  const bumped: LockedApplication = { ...fresh, dataRevision: fresh.dataRevision + 1 };
  if (!hasPackageDeliberation(bumped.axes)) return;
  const now = wholeSeconds(new Date());
  const writer = eventActorOf(ctx);
  const forced = requiresForcedInvalidation(bumped.axes);
  const assessment = await assessDataChange({
    tx,
    app: bumped,
    axes: { ...bumped.axes },
    trigger: { actorUserId: writer, transitionKey: null, eventId: cause.eventId },
    forceMaterial: forced,
    reason: null,
    now,
    config: await loadConfig(tx, bumped),
  });
  const assessmentError = assessmentContractError(assessment, forced);
  if (assessmentError) throw internal(assessmentError);
  if (assessment.kind === "minor") {
    await insertMinorDivergenceEvent(tx, {
      applicationId: bumped.id,
      actorUserId: writer,
      state: bumped.state,
      axes: bumped.axes,
      policyVersionId: bumped.selectedPolicyVersionId ?? null,
      packageId: assessment.packageId,
      reasons: assessment.reasons,
      reason: null,
      triggerEventId: cause.eventId,
      triggerTransitionKey: null,
      now,
    });
    return;
  }
  if (assessment.kind !== "material") return;
  await executeSteps(
    tx,
    bumped,
    systemContext(`data_changed:${cause.eventId}`, { actorUserId: writer, eventId: cause.eventId }),
    [assessment.step as unknown as TransitionStep],
    { now }
  );
};

/** للاختبار والقراءة: أعمدة المحاور. */
export const EXECUTOR_AXIS_COLUMNS = AXIS_COLUMNS;

/**
 * رسالة المتقدم في خطه الزمني (decide: applicantReasonAr يعاينه الرئيس قبل الإرسال ويُكتب في applicantMessage): نص القالب الثابت
 * ومعه سطر «السبب: …» حين تعلن البطاقة applicantReasonAr في handlerValues (T20 وT21) وكان السبب آمنًا (safeReason: لا حروف لاتينية تشي برمز
 * داخلي، ويُقص إلى 500). فلا يبقى السبب في الإشعار وحده، ولا يدخل الخط الزمني نص داخلي.
 */
export function applicantEventMessageFor(
  card: Pick<TransitionCard, "outputs">,
  messageKey: string,
  values: { applicantReasonAr?: unknown } | undefined | null
): string {
  const base = APPLICANT_EVENT_MESSAGES[messageKey as keyof typeof APPLICANT_EVENT_MESSAGES];
  if (!card.outputs.handlerValues?.includes("applicantReasonAr")) return base;
  const reason = safeReason(
    typeof values?.applicantReasonAr === "string" ? values.applicantReasonAr : null
  );
  return reason
    ? `${base}
السبب: ${reason}`
    : base;
}
