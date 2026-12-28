/**
 * موجّه سير العمل للقراءة («workflow»). الصلاحيات المعتمدة في server/authorization.matrix.test.ts:
 *   available({applicationId})   أي من صلاحيات القراءة الخمس مع applicationReadScope: البطاقات المتاحة للمستخدم بعد «من» والصلاحية
 *                                وفصل الواجبات، دون فحوص الدخول الثقيلة. للإظهار فقط؛ الخادم يفحص كل شيء عند التنفيذ.
 *   timeline({applicationId})    الأحداث: المتقدم أحداثه المسموحة (visibility='applicant' برسالتها الآمنة) والعبارة المشتقة، واللجنة
 *                                أحداث الإحالة والجولات والقرار بلا message ولا metadata، والموظف كاملة مع فروق المحاور.
 *   deadlines({applicationId})   المهل: المتقدم المفتوحة بنوعها وموعدها فقط، واللجنة المفتوحة، والموظف كلها.
 *   queue({tab, cursor?})        any(application.read.casework|committee|all): قوائم العمل من QUEUE_TABS بالمؤشر (updatedAt DESC، id DESC)،
 *                                و«بانتظاري» من awaitingRole وawaitingUserId، وصفوف اللجنة مختزلة (committeeQueueRowProjection).
 * كل معرّف طلب يُحمَّل في الخادم ويُطبَّق عليه نطاق القراءة (IDOR)، وكل إرجاع يمر بإسقاط نطاقه (قائمة سماح).
 */
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  applicationDeadlines,
  applicationEvents,
  completionRequests,
  grantSuspensions,
  supportApplications,
} from "../../drizzle/schema";
import { getDb, type DbOrTx } from "../db";
import { permissionProcedure, router } from "../_core/trpc";
import { hasAnyPermission, PERMISSIONS, type Permission } from "@shared/permissions";
import {
  AXIS_COLUMNS,
  AXIS_KEYS,
  axesFromRow,
  axesMatch,
  changedAxes,
  type Axes,
  type AxisKey,
} from "@shared/workflow/axes";
import { deriveApplicantStatus, type ApplicantStatus } from "@shared/workflow/applicantStatus";
import {
  APPLICANT_DEADLINE_KEYS,
  applicantEventsProjection,
  committeeDeadlinesProjection,
  committeeEventsProjection,
  committeeQueueRowProjection,
  COMMITTEE_TIMELINE_EVENT_TYPES as SHARED_COMMITTEE_TIMELINE_EVENT_TYPES,
  pickAllowlisted,
} from "@shared/workflow/projections";
import {
  QUEUE_TAB_KEYS,
  QUEUE_TABS,
  queueTabsForScope,
  type QueueTab,
  type QueueTabKey,
} from "@shared/workflow/queues";
import { ACTIVE_TRANSITIONS, TRANSITIONS, type TransitionCard } from "@shared/workflow/transitions";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import {
  applicationReadScope,
  applicationViewFor,
  committeeVisibleCondition,
  notPartyOf,
  reviewQueueScope,
  type AccessUser,
  type ApplicationReadScope,
} from "../domain/applicationAccess";
import { withNonPresentationAccess } from "../domain/nonPresentationAccess";
import { applicationPartyConflictError } from "../domain/separationOfDuties";
import { partyRelation, SOD_CHECKS } from "../workflow/entryChecks";
import { decisionResultOf } from "../workflow/invariants";
import { loadDecisionApplicantReasons } from "../domain/applicationLifecycle";
import { awaitingNewVersionIds } from "../domain/versionSelection";
import type { LockedApplication } from "../workflow/contract";
import type { TrpcContext } from "../_core/context";

const READ_ANY = [
  "application.read.own",
  "application.read.submitted",
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
] as const satisfies readonly Permission[];
const READ_STAFF = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
] as const satisfies readonly Permission[];
export const WORKFLOW_ACCESS_DENIED_MESSAGE = "لا تملك صلاحية الوصول إلى هذا الطلب.";
export const QUEUE_PAGE_SIZE = 30;
/** ما تراه اللجنة من المخطط الزمني: أحداث الإحالة والجولات والقرار، بلا نص ولا بيانات وصفية. القائمة من projections.ts نفسها (لا نسخة ثانية تنحرف). */
export const COMMITTEE_TIMELINE_EVENT_TYPES: readonly string[] =
  SHARED_COMMITTEE_TIMELINE_EVENT_TYPES;
/** أعمدة الحدث الداخلية التي لا تعود حتى للموظف (مفاتيح منع التكرار وبصمة المدخل). */
const INTERNAL_EVENT_KEYS = ["idempotencyActor", "idempotencyKey", "inputHash"] as const;

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

const applicationInput = z.object({ applicationId: z.number().int().positive() });

/** يحمل الطلب من الخادم ويحدد نطاق قراءته (IDOR): غير موجود NOT_FOUND، وخارج النطاق FORBIDDEN. */
async function readableApplication(user: AccessUser, applicationId: number) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1);
  const app = rows[0];
  if (!app) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
  const scope = applicationReadScope(user, await withNonPresentationAccess(db, user, app));
  if (!scope) throw new TRPCError({ code: "FORBIDDEN", message: WORKFLOW_ACCESS_DENIED_MESSAGE });
  return { db, app: { ...app, axes: axesFromRow(app) } as LockedApplication, scope };
}

/** العبارة المشتقة للمتقدم من المحاور وطلب الاستكمال المفتوح والمهل المفتوحة ونتيجة القرار الحالي. */
export async function applicantStatusFor(
  db: DbOrTx,
  app: LockedApplication,
  now = new Date()
): Promise<ApplicantStatus> {
  const [requests, deadlines, decisionResult, suspensions, reasons, awaitingNewVersion] =
    await Promise.all([
      db
        .select({ items: completionRequests.items })
        .from(completionRequests)
        .where(
          and(eq(completionRequests.applicationId, app.id), eq(completionRequests.status, "open"))
        ),
      db
        .select({ kind: applicationDeadlines.kind, dueAt: applicationDeadlines.dueAt })
        .from(applicationDeadlines)
        .where(
          and(
            eq(applicationDeadlines.applicationId, app.id),
            eq(applicationDeadlines.status, "open")
          )
        ),
      decisionResultOf(db, app.currentDecisionId),
      // (القاعدة 6): علامة إيقاف قائمة.
      db
        .select({ id: grantSuspensions.id })
        .from(grantSuspensions)
        .where(
          and(eq(grantSuspensions.applicationId, app.id), isNotNull(grantSuspensions.activeKey))
        )
        .limit(1),
      app.currentDecisionId
        ? loadDecisionApplicantReasons(db as never, [app.id])
        : Promise.resolve(new Map<number, string>()),
      // ينتظر الطلب النسخة الجديدة من البرنامج أو ينتقل إليها.
      awaitingNewVersionIds(db, [app], now),
    ]);
  return deriveApplicantStatus(app.axes, {
    applicationId: app.id,
    referenceLabel: app.referenceCode,
    openCompletionItemsAr: requests.flatMap(request =>
      (request.items ?? []).filter(item => !item.fulfilledAt).map(item => item.labelAr)
    ),
    dueAt: deadlines.find(item => item.kind === "completion")?.dueAt ?? null,
    appealWindowEndsAt: deadlines.find(item => item.kind === "appeal_window")?.dueAt ?? null,
    decisionResult,
    applicantReasonAr: app.currentDecisionId ? (reasons.get(app.currentDecisionId) ?? null) : null,
    hasActiveSuspension: suspensions.length > 0,
    stopReasonCode: app.stopReasonCode,
    awaitingNewProgramVersion: awaitingNewVersion.has(app.id),
    now,
  });
}

const KNOWN_PERMISSIONS = new Set<string>(PERMISSIONS);
const cardPermissions = (card: TransitionCard): Permission[] =>
  (card.permissions ?? []).filter((permission): permission is Permission =>
    KNOWN_PERMISSIONS.has(permission)
  );

/** هل البطاقة متاحة لهذا المستخدم الآن (للإظهار): الصلاحية، و«من»، وصفة الطرف أو القاعدة 1، وبقية قواعد فصل الواجبات. */
async function cardAvailable(
  db: DbOrTx,
  ctx: TrpcContext,
  app: LockedApplication,
  card: TransitionCard
): Promise<boolean> {
  if (!hasAnyPermission(ctx.user, cardPermissions(card))) return false;
  if (!axesMatch(app.axes, card.from)) return false;
  if (card.actor === "applicant_party" && !partyRelation(ctx, app)) return false;
  if (card.actor === "staff" && applicationPartyConflictError(ctx.user!.id, app)) return false;
  const config = resolveWorkflowConfig(null);
  for (const rule of card.sod) {
    const reason = await SOD_CHECKS[rule]({
      tx: db,
      app,
      axes: app.axes,
      actor: ctx,
      card,
      input: {},
      now: new Date(),
      config,
      actorUserId: ctx.user!.id,
    });
    if (reason) return false;
  }
  return true;
}

function staffEvent(event: typeof applicationEvents.$inferSelect) {
  const copy: Record<string, unknown> = { ...event };
  for (const key of INTERNAL_EVENT_KEYS) delete copy[key];
  const before = event.axesBefore as Axes | null;
  const after = event.axesAfter as Axes | null;
  copy.changedAxes = before && after ? changedAxes(before, after) : [];
  return copy;
}

// ── قوائم العمل ──

const queueCursorInput = z.string().regex(/^\d{1,15}:\d{1,10}$/, "مؤشر القائمة غير صالح.");
const QUEUE_ROW_COLUMNS = {
  id: supportApplications.id,
  referenceCode: supportApplications.referenceCode,
  supportTypeId: supportApplications.supportTypeId,
  state: supportApplications.state,
  updatedAt: supportApplications.updatedAt,
  submittedAt: supportApplications.submittedAt,
  requestStatus: supportApplications.requestStatus,
  verificationStatus: supportApplications.verificationStatus,
  eligibilityStatus: supportApplications.eligibilityStatus,
  deliberationStatus: supportApplications.deliberationStatus,
  grantStatus: supportApplications.grantStatus,
  appealStatus: supportApplications.appealStatus,
  stopReasonCode: supportApplications.stopReasonCode,
  assignedCaseWorkerId: supportApplications.assignedCaseWorkerId,
  awaitingRole: supportApplications.awaitingRole,
  awaitingUserId: supportApplications.awaitingUserId,
} as const;

function tabConditions(tab: QueueTab, viewerUserId: number): SQL[] {
  const conditions: SQL[] = [];
  for (const axis of AXIS_KEYS) {
    const allowed = tab.predicate[axis as AxisKey] as readonly string[] | undefined;
    if (allowed)
      conditions.push(inArray(supportApplications[AXIS_COLUMNS[axis]], [...allowed] as never));
  }
  if (tab.awaiting)
    conditions.push(
      eq(supportApplications.awaitingRole, tab.awaiting.role),
      eq(supportApplications.awaitingUserId, viewerUserId)
    );
  return conditions;
}

export const workflowRouter = router({
  available: permissionProcedure(...READ_ANY)
    .input(applicationInput)
    .query(async ({ ctx, input }) => {
      const { db, app } = await readableApplication(ctx.user, input.applicationId);
      // كل البطاقات المنفَّذة الآن (بلا T20i الموقوفة)، لا قائمة مرحلة الدراسة وحدها.
      const candidates = ACTIVE_TRANSITIONS.map(key => TRANSITIONS[key]).filter(
        card => card.actor !== "system" && !card.allowsNew
      );
      const available: Array<{
        key: string;
        code: string;
        labelAr: string;
        actor: TransitionCard["actor"];
      }> = [];
      for (const card of candidates)
        if (await cardAvailable(db, ctx, app, card))
          available.push({
            key: card.key,
            code: card.code,
            labelAr: card.labelAr,
            actor: card.actor,
          });
      return available;
    }),

  timeline: permissionProcedure(...READ_ANY)
    .input(applicationInput)
    .query(async ({ ctx, input }) => {
      const { db, app, scope } = await readableApplication(ctx.user, input.applicationId);
      const events = await db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, app.id))
        .orderBy(asc(applicationEvents.createdAt), asc(applicationEvents.id));
      const view = applicationViewFor(scope);
      if (view === "applicant")
        return {
          view,
          applicantStatus: await applicantStatusFor(db, app),
          events: applicantEventsProjection(events),
        };
      if (view === "committee")
        return {
          view,
          events: committeeEventsProjection(
            events.filter(event => COMMITTEE_TIMELINE_EVENT_TYPES.includes(event.eventType))
          ),
        };
      return {
        view,
        applicantStatus: await applicantStatusFor(db, app),
        events: events.map(staffEvent),
      };
    }),

  deadlines: permissionProcedure(...READ_ANY)
    .input(applicationInput)
    .query(async ({ ctx, input }) => {
      const { db, app, scope } = await readableApplication(ctx.user, input.applicationId);
      const rows = await db
        .select()
        .from(applicationDeadlines)
        .where(eq(applicationDeadlines.applicationId, app.id))
        .orderBy(desc(applicationDeadlines.id));
      const view = applicationViewFor(scope);
      if (view === "applicant")
        return {
          view,
          deadlines: rows
            .filter(row => row.status === "open")
            .map(row => pickAllowlisted(row, APPLICANT_DEADLINE_KEYS)),
        };
      if (view === "committee")
        return {
          view,
          deadlines: committeeDeadlinesProjection(rows.filter(row => row.status === "open")),
        };
      return { view, deadlines: rows };
    }),

  queue: permissionProcedure(...READ_STAFF)
    .input(
      z.object({
        tab: z.enum(QUEUE_TAB_KEYS as [QueueTabKey, ...QueueTabKey[]]),
        cursor: queueCursorInput.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const scope = reviewQueueScope(ctx.user);
      if (!scope)
        throw new TRPCError({ code: "FORBIDDEN", message: WORKFLOW_ACCESS_DENIED_MESSAGE });
      if (!queueTabsForScope(scope).includes(input.tab))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "هذا التبويب غير متاح لنطاقك أو لم يُفعَّل بعد.",
        });
      const db = await requiredDb();
      const conditions = tabConditions(QUEUE_TABS[input.tab] as QueueTab, ctx.user.id);
      // الطرف (صاحب الطلب أو مدخله بالنيابة) لا يرى طلبه في طابور الموظفين (القاعدة 1).
      conditions.push(notPartyOf(ctx.user.id));
      // تبويبات اللجنة كلها على مداولة ≠ not_required، فالشرط الضيق وحده (بلا امتداد T21).
      if (scope === "committee") conditions.push(committeeVisibleCondition());
      if (input.cursor) {
        const [ms, id] = input.cursor.split(":").map(Number);
        const at = new Date(ms);
        conditions.push(
          or(
            lt(supportApplications.updatedAt, at),
            and(eq(supportApplications.updatedAt, at), lt(supportApplications.id, id))
          )!
        );
      }
      const rows = await db
        .select(QUEUE_ROW_COLUMNS)
        .from(supportApplications)
        .where(conditions.length ? and(...conditions) : sql`1 = 1`)
        .orderBy(desc(supportApplications.updatedAt), desc(supportApplications.id))
        .limit(QUEUE_PAGE_SIZE + 1);
      const page = rows.slice(0, QUEUE_PAGE_SIZE);
      const last = page[page.length - 1];
      const items =
        scope === "committee" ? page.map(row => committeeQueueRowProjection(row)) : page;
      return {
        tab: input.tab,
        scope: scope as ApplicationReadScope,
        items,
        nextCursor:
          rows.length > QUEUE_PAGE_SIZE && last ? `${last.updatedAt.getTime()}:${last.id}` : null,
      };
    }),
});
