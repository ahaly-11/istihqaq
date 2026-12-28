/**
 * منطق الاعتراض (T27-T29).
 *
 * فحوص الدخول مكتوبة هنا بدوال مُعلنة (function) لا ثوابت: entryChecks.ts يقرؤها عند تحميله في ENTRY_CHECKS، وبين الملفين
 * دوران استيراد (entryChecks → appeals → applicationLifecycle → … → entryChecks)، والدالة المعلنة مهيأة قبل تقييم أي وحدة فلا TDZ.
 *  - appealWindowOpenCheck (T27، appeal_window_open): مهلة appeal_window مفتوحة للطلب (openKey '{applicationId}:appeal_window') وnow < dueAt،
 *    وإلا appeal_window_closed. اعتراض متأخر يُرفض ولو لم تعمل مهمة الانقضاء بعد (الفحص يقارن dueAt بـ now)، ولا تمديد له.
 *    dueAt نهاية يوم الرياض (23:59:59)، والمهمة تنهي المهلة عند dueAt ≤ now، فالحد نفسه في الموضعين.
 *  - noOpenAppealCheck (T27، no_open_appeal): لا اعتراض مفتوح (openAppealOf)، وإلا appeal_open.
 *  - appealDelegationCheck (T29 فرع delegation_valid_for_exception): لقبول نوع exception_request وحده: delegationId من المدخل يُحمَّل في
 *    الخادم، وdelegationValidError للفاعل نفسه بالنطاق والمنتج والحد والسريان وعدم الإلغاء، والمبلغ = مبلغ حزمة القرار المعترض عليه
 *    (recommendedAmount ?? tableAmount؛ المبلغ غير المحدد مع حدٍّ مرفوض). وإلا delegation_missing (FORBIDDEN).
 * وقاعدة فصل الواجبات 8 (appeal_reviewer) في SOD_CHECKS (appealReviewer.ts)، فلا تُكرَّر هنا.
 *
 * المعالجات (يستدعيها server/routers/appeals.ts بـ runTransitions):
 *  - fileAppealHandler(stored) (T27): صف application_appeals (received، openKey، filedOnBehalf لصفة المدخل، deadlineId) ثم المرفقات
 *    (appealId، visibility = applicant، uploadState = submitted؛ خارج ملف الطلب حتى القبول، fileDocuments.ts). لا يغيّر dataRevision.
 *  - startAppealReviewHandler (T28): status = under_review وreviewerUserId وassignedAt مرة واحدة.
 *  - resolveAppealHandler (T29): status والفصل والتفويض المستعمل وopenKey = NULL مرة واحدة، وapplicantReasonAr للإشعار والخط الزمني.
 *    المقبول يتبعه T22 بمصدر appeal في المعاملة نفسها (الموجّه).
 * الكتابة في application_appeals بأعمدة دورته وحدها (يفرضه appendOnly.contract.test.ts)، وكل تحديث شرطي «مرة واحدة».
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDecisionReopenings,
  applicationDeadlines,
  applicationDecisions,
  applicationDocuments,
  authorityDelegations,
  deliberationPackages,
  type ApplicationAppeal,
} from "../../drizzle/schema";
import {
  appealOpenKey,
  isOpenAppealStatus,
  type AppealOutcome,
  type AppealType,
} from "@shared/workflow/appeals";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  delegationValidError,
  findValidDelegation,
  type DelegationRecord,
} from "./separationOfDuties";
import {
  partyCapacityOf,
  type PreparedDocument,
  type StoredDocument,
} from "./applicationLifecycle";
import { openAppealOf } from "../workflow/appealReviewer";
import {
  WorkflowStopError,
  isSystemContext,
  type ActorContext,
  type EntryCheckContext,
  type EntryCheckResult,
  type LockedApplication,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";

export type FileAppealInput = {
  type: AppealType;
  statement: string;
  documents: PreparedDocument[];
};
export type StartAppealReviewInput = { appealId: number };
export type ResolveAppealInput = {
  appealId: number;
  outcome: AppealOutcome;
  resolution: string;
  applicantReasonAr: string;
  delegationId: number | null;
};

declare module "../workflow/contract" {
  interface TransitionInputMap {
    file_appeal: FileAppealInput;
    start_appeal_review: StartAppealReviewInput;
    resolve_appeal: ResolveAppealInput;
  }
  interface TransitionOutputMap {
    file_appeal: { appealId: number };
    start_appeal_review: { appealId: number };
    resolve_appeal: { appealId: number; outcome: AppealOutcome };
  }
}

// ── أدوات ──

const OK: EntryCheckResult = { ok: true };
const fail = (stops: StopReasonCode[], message?: string): EntryCheckResult => ({
  ok: false,
  stops,
  ...(message ? { message } : {}),
});
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const positiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
const stop = (stops: StopReasonCode[], message?: string): never => {
  throw new WorkflowStopError(stops, { message });
};
const internal = (message: string) => new TRPCError({ code: "INTERNAL_SERVER_ERROR", message });
const forbidden = (message = "لا تملك صلاحية الوصول إلى هذا الاعتراض.") =>
  new TRPCError({ code: "FORBIDDEN", message });
const affectedRows = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );

function requireApp(app: LockedApplication | null): LockedApplication {
  if (!app) throw internal("خطوة الاعتراض تحتاج صف الطلب المقفل.");
  return app;
}
function humanUser(actor: ActorContext) {
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  return actor.user;
}

/** رسائل التوقف (للموظف، والمتقدم يرى رسالة الرمز الآمنة). */
export const APPEAL_WINDOW_CLOSED_MESSAGE =
  "انتهت مهلة الاعتراض على هذا القرار، ولا يُقبل اعتراض بعدها.";
export const APPEAL_OPEN_MESSAGE =
  "يوجد اعتراض مفتوح على هذا الطلب، فلا يُقدَّم اعتراض آخر حتى يُفصل فيه.";
export const APPEAL_DELEGATION_PREFIX = "قبول طلب الاستثناء يشترط تفويضًا ساريًا لك: ";

/** مفتاح المهلة المفتوحة لنافذة الاعتراض (deadlines.ts: '{applicationId}:{kind}'). */
export const appealWindowOpenKey = (applicationId: number): string =>
  `${applicationId}:appeal_window`;

/** المهلة appeal_window المفتوحة للطلب، أو null. lock: FOR UPDATE تحت قفل الطلب (فحص الدخول). */
export async function openAppealWindowOf(
  tx: Tx,
  applicationId: number,
  options: { lock?: boolean } = {}
) {
  const query = tx
    .select()
    .from(applicationDeadlines)
    .where(eq(applicationDeadlines.openKey, appealWindowOpenKey(applicationId)))
    .limit(1);
  const rows = options.lock ? await query.for("update") : await query;
  const row = rows[0];
  return row && row.kind === "appeal_window" && row.status === "open" ? row : null;
}

/** هل المهلة مفتوحة عند now؟ نقية: now < dueAt (المهمة تنهيها عند dueAt ≤ now). */
export const appealWindowOpenAt = (
  deadline: { dueAt: Date } | null | undefined,
  now: Date
): boolean => Boolean(deadline && now.getTime() < deadline.dueAt.getTime());

/** صف الاعتراض لهذا الطلب وحده (IDOR: اعتراض طلب آخر = null). */
export async function appealOfApplication(
  tx: Tx,
  applicationId: number,
  appealId: number,
  options: { lock?: boolean } = {}
): Promise<ApplicationAppeal | null> {
  const query = tx
    .select()
    .from(applicationAppeals)
    .where(
      and(eq(applicationAppeals.id, appealId), eq(applicationAppeals.applicationId, applicationId))
    )
    .limit(1);
  const rows = options.lock ? await query.for("update") : await query;
  return rows[0] ?? null;
}

// ── فحوص الدخول ──

/** T27 appeal_window_open. */
export async function appealWindowOpenCheck(context: EntryCheckContext): Promise<EntryCheckResult> {
  if (!context.app) throw internal("فحص مهلة الاعتراض يحتاج صف الطلب المقفل.");
  const deadline = await openAppealWindowOf(context.tx, context.app.id, { lock: true });
  return appealWindowOpenAt(deadline, context.now)
    ? OK
    : fail(["appeal_window_closed"], APPEAL_WINDOW_CLOSED_MESSAGE);
}

/** T27 no_open_appeal. */
export async function noOpenAppealCheck(context: EntryCheckContext): Promise<EntryCheckResult> {
  if (!context.app) throw internal("فحص الاعتراض المفتوح يحتاج صف الطلب المقفل.");
  return (await openAppealOf(context.tx, context.app.id))
    ? fail(["appeal_open"], APPEAL_OPEN_MESSAGE)
    : OK;
}

/**
 * التفويض الذي يُقبل به طلب الاستثناء (القاعدة 11، T29): المبلغ من حزمة القرار المعترض عليه، وdelegationId إن أُرسل يُحمَّل ويُفحص
 * وحده (لا يُستبدل بغيره)، وإلا أول تفويض صالح للفاعل. يعيد المعرّف أو سبب الرفض.
 */
export async function appealDelegationFor(
  tx: Tx,
  input: {
    app: Pick<LockedApplication, "id" | "supportTypeId">;
    appeal: Pick<ApplicationAppeal, "decisionId">;
    actorUserId: number;
    delegationId: number | null;
    now: Date;
  }
): Promise<{ ok: true; delegationId: number } | { ok: false; error: string }> {
  const [decision] = await tx
    .select({ packageId: applicationDecisions.packageId })
    .from(applicationDecisions)
    .where(
      and(
        eq(applicationDecisions.id, input.appeal.decisionId),
        eq(applicationDecisions.applicationId, input.app.id)
      )
    )
    .limit(1);
  const [pkg] = decision?.packageId
    ? await tx
        .select({
          recommendedAmount: deliberationPackages.recommendedAmount,
          tableAmount: deliberationPackages.tableAmount,
        })
        .from(deliberationPackages)
        .where(
          and(
            eq(deliberationPackages.id, decision.packageId),
            eq(deliberationPackages.applicationId, input.app.id)
          )
        )
        .limit(1)
    : [];
  const raw = pkg?.recommendedAmount ?? pkg?.tableAmount ?? null;
  const use = {
    scope: "exception_approval",
    supportTypeId: input.app.supportTypeId,
    amount: raw === null ? null : Number(raw),
    now: input.now,
  };
  const rows = await tx
    .select()
    .from(authorityDelegations)
    .where(
      input.delegationId
        ? eq(authorityDelegations.id, input.delegationId)
        : and(
            eq(authorityDelegations.delegateUserId, input.actorUserId),
            eq(authorityDelegations.scope, "exception_approval")
          )
    );
  const records: DelegationRecord[] = rows.map(row => ({
    id: row.id,
    delegateUserId: row.delegateUserId,
    grantedByUserId: row.grantedByUserId,
    scope: row.scope,
    supportTypeId: row.supportTypeId,
    maxAmount: row.maxAmount,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    revokedAt: row.revokedAt,
  }));
  if (input.delegationId) {
    const error = delegationValidError(input.actorUserId, records[0] ?? null, use);
    return error ? { ok: false, error } : { ok: true, delegationId: input.delegationId };
  }
  const found = findValidDelegation(input.actorUserId, records, use);
  if (found?.id) return { ok: true, delegationId: found.id };
  return {
    ok: false,
    error:
      delegationValidError(input.actorUserId, records[0] ?? null, use) ??
      "لا يوجد تفويض سارٍ لك يغطي هذا الاستثناء.",
  };
}

/** T29 فرع delegation_valid_for_exception: قبول exception_request وحده يحتاج تفويضًا؛ الرفض وبقية الأنواع تمر. */
export async function appealDelegationCheck(context: EntryCheckContext): Promise<EntryCheckResult> {
  if (context.card.key !== "resolve_appeal")
    return fail(["invalid_from_state"], "فحص تفويض الاعتراض لبطاقة الفصل وحدها.");
  const input = record(context.input);
  if (input.outcome !== "accepted") return OK;
  if (!context.app) throw internal("فحص تفويض الاعتراض يحتاج صف الطلب المقفل.");
  const appealId = positiveInt(input.appealId);
  const appeal = appealId ? await appealOfApplication(context.tx, context.app.id, appealId) : null;
  if (!appeal) throw forbidden();
  if (appeal.type !== "exception_request") return OK;
  const actorUserId = isSystemContext(context.actor) ? null : (context.actor.user?.id ?? null);
  if (actorUserId === null) return fail(["delegation_missing"]);
  const outcome = await appealDelegationFor(context.tx, {
    app: context.app,
    appeal,
    actorUserId,
    delegationId: positiveInt(input.delegationId),
    now: context.now,
  });
  return outcome.ok
    ? OK
    : fail(["delegation_missing"], `${APPEAL_DELEGATION_PREFIX}${outcome.error}`);
}

// ── المعالجات ──

const OPEN_KEY_UNIQUE = "application_appeals_open_key_uq";
/** ER_DUP_ENTRY على openKey (اعتراضان مفتوحان): قيد القاعدة الأخير بعد no_open_appeal تحت القفل. */
function isOpenKeyDuplicate(error: unknown): boolean {
  let current = error as
    | { cause?: unknown; code?: string; errno?: number; message?: string; sqlMessage?: string }
    | undefined;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (
      (current.code === "ER_DUP_ENTRY" || current.errno === 1062) &&
      `${current.sqlMessage ?? ""} ${current.message ?? ""}`.includes(OPEN_KEY_UNIQUE)
    )
      return true;
    current = current.cause as typeof current;
  }
  return false;
}

/**
 * T27 file_appeal: الطرف وحده (party_of_application قبله). القرار محل الاعتراض currentDecisionId، والمهلة المفتوحة appeal_window. المرفقات
 * مرفوعة قبل المعاملة (storeDocuments في الموجّه) وتُمرَّر في الإغلاق، ومدخل الخطوة بصماتها (PreparedDocument) فيُطابق بينهما.
 * لا نص الاعتراض في الحدث ولا في رسالة المتقدم (القالب الثابت appeal_filed).
 */
export function fileAppealHandler(
  stored: readonly StoredDocument[]
): TransitionHandler<"file_appeal"> {
  return async ({ tx, app: locked, actor, input, now }) => {
    const app = requireApp(locked);
    const user = humanUser(actor);
    const capacity = partyCapacityOf(user, app);
    if (!capacity)
      throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية الوصول إلى هذا الطلب." });
    if (
      stored.length !== input.documents.length ||
      stored.some((document, index) => document.sha256 !== input.documents[index]?.sha256)
    )
      throw internal("مرفقات الاعتراض المرفوعة لا تطابق مدخل الخطوة.");
    const decisionId = app.currentDecisionId;
    if (!decisionId) return stop(["invalid_from_state"], "لا يوجد قرار نهائي محفوظ يُعترض عليه.");
    const window = await openAppealWindowOf(tx, app.id);
    if (!appealWindowOpenAt(window, now))
      return stop(["appeal_window_closed"], APPEAL_WINDOW_CLOSED_MESSAGE);
    const filedOnBehalf = capacity === "submitted" ? 1 : 0;
    let appealId: number;
    try {
      const created = await tx.insert(applicationAppeals).values({
        applicationId: app.id,
        decisionId,
        type: input.type,
        status: "received",
        statement: input.statement,
        filedByUserId: user.id,
        filedOnBehalf,
        filedAt: now,
        deadlineId: window!.id,
        openKey: appealOpenKey(app.id),
      });
      appealId = Number(created[0].insertId);
    } catch (error) {
      if (isOpenKeyDuplicate(error)) return stop(["appeal_open"], APPEAL_OPEN_MESSAGE);
      throw error;
    }
    if (stored.length) {
      await tx.insert(applicationDocuments).values(
        stored.map(document => ({
          applicationId: app.id,
          documentType: document.documentType,
          originalFilename: document.filename,
          storageKey: document.storageKey,
          storageUrl: document.storageUrl,
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
          uploadedByUserId: user.id,
          visibility: "applicant" as const,
          uploadState: "submitted" as const,
          appealId,
        }))
      );
    }
    return {
      event: {
        message: filedOnBehalf
          ? `قدّم مدخل الطلب بالنيابة اعتراضًا على القرار رقم ${decisionId}، ويُشعَر المستفيد.`
          : `قُدّم اعتراض على القرار رقم ${decisionId}.`,
        metadata: {
          appealId,
          decisionId,
          type: input.type,
          deadlineId: window!.id,
          filedOnBehalf,
          documentCount: stored.length,
        },
      },
      result: { appealId },
    };
  };
}

/** يحمّل الاعتراض المفتوح المطلوب تحت القفل، أو يوقف الخطوة. اعتراض طلب آخر FORBIDDEN (IDOR). */
async function openAppealForStep(
  tx: Tx,
  app: LockedApplication,
  appealId: number,
  status: "received" | "under_review"
): Promise<ApplicationAppeal> {
  const appeal = await appealOfApplication(tx, app.id, appealId, { lock: true });
  if (!appeal) throw forbidden();
  // القاعدة 8 في SOD_CHECKS تفحص الاعتراض المفتوح للطلب (openKey)، فالخطوة على الاعتراض المفتوح نفسه وحده.
  if (
    appeal.status !== status ||
    appeal.openKey !== appealOpenKey(app.id) ||
    !isOpenAppealStatus(appeal.status)
  ) {
    return stop(
      ["invalid_from_state"],
      status === "received"
        ? "بدأت مراجعة هذا الاعتراض من قبل أو فُصل فيه."
        : "ابدأ مراجعة الاعتراض قبل الفصل فيه، أو فُصل فيه من قبل."
    );
  }
  return appeal;
}

/** T28 start_appeal_review: إسناد المراجع مرة واحدة (reviewerUserId IS NULL). القاعدة 8 في SOD_CHECKS قبله. */
export const startAppealReviewHandler: TransitionHandler<"start_appeal_review"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const user = humanUser(actor);
  const appeal = await openAppealForStep(tx, app, input.appealId, "received");
  const result = await tx
    .update(applicationAppeals)
    .set({ status: "under_review", reviewerUserId: user.id, assignedAt: now })
    .where(
      and(
        eq(applicationAppeals.id, appeal.id),
        eq(applicationAppeals.status, "received"),
        isNull(applicationAppeals.reviewerUserId)
      )
    );
  if (affectedRows(result) !== 1)
    return stop(["invalid_from_state"], "بدأت مراجعة هذا الاعتراض من قبل.");
  return {
    event: {
      message: `بدأت مراجعة الاعتراض رقم ${appeal.id} على القرار رقم ${appeal.decisionId}.`,
      metadata: { appealId: appeal.id, decisionId: appeal.decisionId, reviewerUserId: user.id },
    },
    result: { appealId: appeal.id },
  };
};

/**
 * T29 resolve_appeal: الفصل مرة واحدة (resolvedAt IS NULL)، وopenKey = NULL فيُقبل اعتراض لاحق في المهلة. resolution داخلي في الصف والحدث،
 * وapplicantReasonAr المعاين للإشعار وللخط الزمني. التفويض المستعمل يُكتب لقبول طلب الاستثناء وحده (بعد appealDelegationCheck).
 */
export const resolveAppealHandler: TransitionHandler<"resolve_appeal"> = async ({
  tx,
  app: locked,
  actor,
  input,
  now,
}) => {
  const app = requireApp(locked);
  const user = humanUser(actor);
  const appeal = await openAppealForStep(tx, app, input.appealId, "under_review");
  let delegationId: number | null = null;
  if (input.outcome === "accepted" && appeal.type === "exception_request") {
    const delegation = await appealDelegationFor(tx, {
      app,
      appeal,
      actorUserId: user.id,
      delegationId: input.delegationId,
      now,
    });
    if (!delegation.ok)
      return stop(["delegation_missing"], `${APPEAL_DELEGATION_PREFIX}${delegation.error}`);
    delegationId = delegation.delegationId;
  }
  const result = await tx
    .update(applicationAppeals)
    .set({
      status: input.outcome,
      resolution: input.resolution,
      resolvedByUserId: user.id,
      resolvedAt: now,
      delegationId,
      openKey: null,
    })
    .where(
      and(
        eq(applicationAppeals.id, appeal.id),
        eq(applicationAppeals.status, "under_review"),
        isNull(applicationAppeals.resolvedAt)
      )
    );
  if (affectedRows(result) !== 1)
    return stop(["invalid_from_state"], "فُصل في هذا الاعتراض من قبل.");
  return {
    notificationValues: { applicantReasonAr: input.applicantReasonAr },
    event: {
      message: `${input.outcome === "accepted" ? "قُبل" : "رُفض"} الاعتراض رقم ${appeal.id} على القرار رقم ${appeal.decisionId}: ${input.resolution}`,
      metadata: {
        appealId: appeal.id,
        decisionId: appeal.decisionId,
        type: appeal.type,
        outcome: input.outcome,
        delegationId,
        applicantReasonAr: input.applicantReasonAr,
      },
    },
    result: { appealId: appeal.id, outcome: input.outcome },
  };
};

/**
 * (يستعمله T12 وT11): ما دام للطلب إعادة فتح مفتوحة مصدرها قبول اعتراض (source = appeal)
 * فالتقييم الجديد changeKind = 'appeal' (appeals.resolve: «ثم تقييم بـ changeKind='appeal'، ثم إعادة عرض»)، وإلا null فيبقى المستدعي
 * على قيمته. قراءة فقط.
 */
export async function appealReopeningChangeKind(
  tx: Tx,
  applicationId: number
): Promise<"appeal" | null> {
  const rows = await tx
    .select({ id: applicationDecisionReopenings.id })
    .from(applicationDecisionReopenings)
    .where(
      and(
        eq(applicationDecisionReopenings.applicationId, applicationId),
        eq(applicationDecisionReopenings.status, "open"),
        eq(applicationDecisionReopenings.source, "appeal")
      )
    )
    .limit(1);
  return rows[0] ? "appeal" : null;
}

/** اعتراضات الطلب الأحدث أولًا (appeals.detail: previousAppeals). */
export async function appealsOfApplication(tx: Tx, applicationId: number) {
  return tx
    .select()
    .from(applicationAppeals)
    .where(eq(applicationAppeals.applicationId, applicationId))
    .orderBy(desc(applicationAppeals.filedAt), desc(applicationAppeals.id));
}
