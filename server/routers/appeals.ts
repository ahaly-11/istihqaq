/**
 * موجّه الاعتراض («appeals»).
 * الصلاحيات المعتمدة في server/authorization.matrix.test.ts (APPEALS_ACCESS):
 *   قراءة: mine (appeal.file، إسقاط المتقدم بلا هوية المراجع ولا الفصل الداخلي) وqueue وdetail (appeal.review، يستثني ما تمنعه القاعدة 8).
 *   انتقالات (المنفّذ runTransitions، والمعالجات في server/domain/appeals.ts): file (T27) وstartReview (T28) وresolve (T29، والمقبول T29 ثم T22
 *   بمصدر appeal في المعاملة نفسها).
 * الضوابط: IDOR لكل appealId (يُحمَّل في الخادم ويُشتق الطلب)، والقاعدة 8 في SOD_CHECKS، وكل كاتب بـ idempotencyKey. الفحوص هنا
 * قبل المنفّذ «للرفض المبكر» فقط (رسالة واضحة، وألا يُرفع ملف لاعتراض سيُرفض)؛ والسلطة الأخيرة فحوص المنفّذ تحت القفل.
 */
import { and, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  applicationAppeals,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  deliberationPackages,
  deliberationRounds,
  supportApplications,
  supportTypes,
  type ApplicationAppeal,
  type SupportApplication,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { permissionProcedure, router } from "../_core/trpc";
import type { TrpcContext } from "../_core/context";
import {
  APPEAL_OUTCOMES,
  APPEAL_RESOLUTION_MAX,
  APPEAL_RESOLUTION_MIN,
  APPEAL_STATEMENT_MAX,
  APPEAL_STATEMENT_MIN,
  APPEAL_TYPES,
  APPLICANT_REASON_MAX,
  APPLICANT_REASON_MIN,
  MAX_APPEAL_DOCUMENTS,
  type AppealOutcome,
} from "@shared/workflow/appeals";
import { hasPermission } from "@shared/permissions";
import { APPLICANT_REASON_LATIN_MESSAGE, safeReason } from "@shared/workflow/applicantStatus";
import { APPLICANT_APPEAL_ROW_KEYS } from "@shared/workflow/projections";
import {
  applicationReadScope,
  isStaffReadScope,
  notPartyOf,
  type AccessUser,
} from "../domain/applicationAccess";
import { partyCapacityOf } from "../domain/applicationLifecycle";
import { reopenDecisionWithBenefitsHandler } from "../domain/decisionWorkflow";
import {
  committeePackageProjection,
  type CommitteePackageView,
} from "../domain/deliberation/packageView";
import {
  appealWindowOpenAt,
  appealsOfApplication,
  fileAppealHandler,
  openAppealWindowOf,
  resolveAppealHandler,
  startAppealReviewHandler,
} from "../domain/appeals";
import {
  APPEAL_REVIEW_BLOCKED_AR,
  appealReviewAccess,
  openAppealOf,
} from "../workflow/appealReviewer";
import { loadCaseworkActors } from "../workflow/entryChecks";
import { runTransitions } from "../workflow/executor";
import {
  idempotencyActorFor,
  idempotencyKeyInput,
  step,
  workflowError,
  type AnyTransitionStep,
  type TransitionResult,
  type Tx,
} from "../workflow/contract";
import type { TransitionKey } from "@shared/workflow/transitions";
import { documentInput, prepareDocuments, storeDocuments } from "./applications";

// ── أدوات ──

const APPLICATION_DENIED = "لا تملك صلاحية الوصول إلى هذا الطلب.";
const APPEAL_DENIED = "لا تملك صلاحية الوصول إلى هذا الاعتراض.";
const forbidden = (message = APPEAL_DENIED) => new TRPCError({ code: "FORBIDDEN", message });
const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const QUEUE_PAGE_SIZE = 20;
/** أقصى ما يُفحص من صفوف الاعتراض في صفحة واحدة بعد استثناء القاعدة 8 (حماية من مسح الجدول كله لمراجع ممنوع من أغلبه). */
const QUEUE_SCAN_LIMIT = 200;
const queueCursorInput = z.string().regex(/^\d{1,15}:\d{1,10}$/, "مؤشر القائمة غير صالح.");
const appealIdInput = z.number().int().positive();
const DECISION_TRANSITIONS: readonly TransitionKey[] = [
  "record_decision",
  "record_non_presentation",
  "record_decision_interim",
];

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

const lastResult = <K extends TransitionKey>(results: TransitionResult[]) =>
  results[results.length - 1] as TransitionResult<K>;

/** إن سبق تنفيذ المفتاح نفسه لهذا الفاعل يُعاد بالمنفّذ (النتيجة المحفوظة) بدل أن ترفضه فحوص الرفض المبكر هنا. */
async function alreadyExecuted(db: Tx, ctx: TrpcContext, idempotencyKey: string): Promise<boolean> {
  const rows = await db
    .select({ id: applicationEvents.id })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.idempotencyActor, idempotencyActorFor(ctx)),
        eq(applicationEvents.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  return rows.length > 0;
}

async function loadApplication(db: Tx, applicationId: number): Promise<SupportApplication> {
  const rows = await db
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
  return rows[0];
}

/**
 * IDOR: الاعتراض يُحمَّل في الخادم ويُشتق منه الطلب، ثم نطاق القراءة: صاحب appeal.review موظف بنطاق قراءة للطلب (read.all).
 * الطرف في الطلب لا يرى تفاصيل اعتراضه الداخلية من هذا الإجراء (القاعدة 1)، والانتقالات تمر بفصل الواجبات في المنفّذ.
 */
async function staffAppeal(db: Tx, user: AccessUser, appealId: number) {
  const rows = await db
    .select()
    .from(applicationAppeals)
    .where(eq(applicationAppeals.id, appealId))
    .limit(1);
  const appeal = rows[0];
  if (!appeal) throw new TRPCError({ code: "NOT_FOUND", message: "الاعتراض غير موجود." });
  const application = await loadApplication(db, appeal.applicationId);
  if (!isStaffReadScope(applicationReadScope(user, application))) throw forbidden();
  return { appeal, application };
}

const appealApp = (
  application: Pick<
    SupportApplication,
    "id" | "applicantUserId" | "submittedByUserId" | "assignedCaseWorkerId"
  >
) => ({
  id: application.id,
  applicantUserId: application.applicantUserId,
  submittedByUserId: application.submittedByUserId,
  assignedCaseWorkerId: application.assignedCaseWorkerId,
});

/** سبب المتقدم المعاين من رسالة حدث T29 في خطه الزمني («…\nالسبب: …»، applicantEventMessageFor)، لا من الفصل الداخلي. */
function applicantReasonFromMessage(message: string | null | undefined): string | null {
  const match = /\nالسبب: ([\s\S]+)$/.exec(message ?? "");
  return match ? match[1].trim() || null : null;
}
const metadataOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// ── المخرجات ──

/** صف appeals.mine (إسقاط المتقدم والمدخل، قائمة سماح): بلا reviewerUserId ولا resolvedByUserId ولا resolution ولا نص الاعتراض. */
export type ApplicantAppealRow = {
  appealId: number;
  applicationId: number;
  referenceCode: string;
  supportTypeName: string;
  type: ApplicationAppeal["type"];
  status: ApplicationAppeal["status"];
  filedAt: Date;
  filedOnBehalf: boolean;
  resolvedAt: Date | null;
  outcome: AppealOutcome | null;
  applicantReasonAr: string | null;
};
/** قائمة السماح في shared/workflow/projections.ts مع بقية القوائم؛ وتطابقها مع الصف مفروض هنا بالنوعين معًا. */
export { APPLICANT_APPEAL_ROW_KEYS };
const _appealRowKeysMatch: readonly (keyof ApplicantAppealRow)[] = APPLICANT_APPEAL_ROW_KEYS;
void _appealRowKeysMatch;
/** reviewBlockedAr («لا اعتراض صامت»): الاعتراض بلا مراجع مؤهل ولو بالاستثناء يظهر لحاملي appeal.review غير الأطراف معلَّمًا بالسبب. */
export type AppealQueueRow = {
  appealId: number;
  applicationId: number;
  referenceCode: string;
  supportTypeName: string;
  type: ApplicationAppeal["type"];
  status: ApplicationAppeal["status"];
  filedAt: Date;
  filedOnBehalf: boolean;
  reviewerUserId: number | null;
  assignedToMe: boolean;
  reviewBlockedAr: string | null;
};
export type AppealDocumentView = {
  id: number;
  documentType: string;
  mimeType: string;
  verificationState: string;
  uploadState: string | null;
  createdAt: Date;
};
export type AppealDetail = {
  /** الطلب المعترض على قراره بقدر ما يحتاجه المراجع المنتج لتصفية تفويض اعتماد الاستثناء به (القاعدة 11)، والمرجع كما في الطابور. */
  application: {
    id: number;
    referenceCode: string;
    supportTypeId: number;
    supportTypeName: string;
  };
  appeal: Omit<ApplicationAppeal, "openKey" | "filedOnBehalf"> & {
    filedOnBehalf: boolean;
    documents: AppealDocumentView[];
  };
  decision: {
    id: number;
    result: string;
    basis: string;
    decidedAt: Date;
    decisionReason: string;
    applicantReasonAr: string | null;
    roundId: number | null;
    packageId: number | null;
    supersedesDecisionId: number | null;
  };
  round: { resultCategory: string | null; outcome: string | null } | null;
  package: CommitteePackageView | null;
  reviewerBlockedReason: string | null;
  previousAppeals: Array<{
    appealId: number;
    type: ApplicationAppeal["type"];
    status: ApplicationAppeal["status"];
    filedAt: Date;
    resolvedAt: Date | null;
  }>;
};

const outcomeOf = (status: ApplicationAppeal["status"]): AppealOutcome | null =>
  status === "accepted" || status === "rejected" ? status : null;

export const appealsRouter = router({
  /**
   * T27: الطرف وحده (صاحب الطلب أو مدخله بصفته، party_of_application). المدخل بالنيابة عن طلب أدخله فقط (بتصرفه الآمن)
   * filedOnBehalf = 1 وإشعار المستفيد appeal_filed_notice إلزامي من البطاقة. المرفقات تُفحص وتُرفع قبل المعاملة.
   */
  file: permissionProcedure("appeal.file")
    .input(
      z.object({
        applicationId: z.number().int().positive(),
        type: z.enum(APPEAL_TYPES),
        statement: z
          .string()
          .trim()
          .min(APPEAL_STATEMENT_MIN, `اكتب سبب الاعتراض في ${APPEAL_STATEMENT_MIN} حرفًا على الأقل.`)
          .max(APPEAL_STATEMENT_MAX),
        documents: z
          .array(documentInput)
          .max(MAX_APPEAL_DOCUMENTS, `الحد الأعلى لمرفقات الاعتراض ${MAX_APPEAL_DOCUMENTS} مرفقات.`)
          .optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const application = await loadApplication(db, input.applicationId);
      if (!partyCapacityOf(ctx.user, application)) throw forbidden(APPLICATION_DENIED);
      if (!(await alreadyExecuted(db, ctx, input.idempotencyKey))) {
        if (application.requestStatus !== "decided" || !application.currentDecisionId)
          throw workflowError("BAD_REQUEST", ["invalid_from_state"], {
            audience: "applicant",
            message: "لا يُقدَّم اعتراض إلا على قرار نهائي صادر في الطلب.",
          });
        if (await openAppealOf(db, application.id))
          throw workflowError("BAD_REQUEST", ["appeal_open"], { audience: "applicant" });
        if (!appealWindowOpenAt(await openAppealWindowOf(db, application.id), new Date()))
          throw workflowError("BAD_REQUEST", ["appeal_window_closed"], { audience: "applicant" });
      }
      const prepared = prepareDocuments(input.documents ?? []);
      const stored = await storeDocuments(db, ctx.user.id, input.idempotencyKey, prepared);
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [
          step(
            "file_appeal",
            {
              type: input.type,
              statement: input.statement,
              documents: prepared.map(item => item.meta),
            },
            fileAppealHandler(stored)
          ),
        ],
      });
      const filed = lastResult<"file_appeal">(results);
      return { appealId: filed.result.appealId, axes: filed.axesAfter };
    }),

  /**
   * اعتراضات طلباته (صاحبًا) أو ما أدخله (مدخلًا)، بقائمة سماح: بلا هوية المراجع ولا من فصل ولا سبب الفصل الداخلي. applicantReasonAr
   * من رسالة حدث T29 في الخط الزمني (السبب المعاين وحده).
   */
  mine: permissionProcedure("appeal.file").query(async ({ ctx }): Promise<ApplicantAppealRow[]> => {
    const db = await requiredDb();
    const sides: SQL[] = [];
    if (
      hasPermission(ctx.user, "application.read.own") ||
      hasPermission(ctx.user, "application.submit")
    )
      sides.push(eq(supportApplications.applicantUserId, ctx.user.id));
    if (
      hasPermission(ctx.user, "application.read.submitted") ||
      hasPermission(ctx.user, "application.submitOnBehalf")
    )
      sides.push(eq(supportApplications.submittedByUserId, ctx.user.id));
    if (!sides.length) return [];
    const rows = await db
      .select({
        appeal: applicationAppeals,
        application: {
          id: supportApplications.id,
          referenceCode: supportApplications.referenceCode,
          applicantUserId: supportApplications.applicantUserId,
          submittedByUserId: supportApplications.submittedByUserId,
        },
        supportTypeName: supportTypes.name,
      })
      .from(applicationAppeals)
      .innerJoin(supportApplications, eq(supportApplications.id, applicationAppeals.applicationId))
      .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
      .where(sides.length === 1 ? sides[0] : or(...sides))
      .orderBy(desc(applicationAppeals.filedAt), desc(applicationAppeals.id));
    const visible = rows.filter(row => partyCapacityOf(ctx.user, row.application) !== null);
    const applicationIds = Array.from(new Set(visible.map(row => row.application.id)));
    const events = applicationIds.length
      ? await db
          .select({
            applicantMessage: applicationEvents.applicantMessage,
            metadata: applicationEvents.metadata,
          })
          .from(applicationEvents)
          .where(
            and(
              inArray(applicationEvents.applicationId, applicationIds),
              eq(applicationEvents.transitionKey, "resolve_appeal")
            )
          )
      : [];
    const reasons = new Map<number, string | null>();
    for (const event of events) {
      const appealId = metadataOf(event.metadata).appealId;
      if (typeof appealId === "number")
        reasons.set(appealId, applicantReasonFromMessage(event.applicantMessage));
    }
    return visible.map(({ appeal, application, supportTypeName }) => ({
      appealId: appeal.id,
      applicationId: application.id,
      referenceCode: application.referenceCode,
      supportTypeName,
      type: appeal.type,
      status: appeal.status,
      filedAt: appeal.filedAt,
      filedOnBehalf: appeal.filedOnBehalf === 1,
      resolvedAt: appeal.resolvedAt ?? null,
      outcome: outcomeOf(appeal.status),
      applicantReasonAr: outcomeOf(appeal.status) ? (reasons.get(appeal.id) ?? null) : null,
    }));
  }),

  /**
   * طابور المراجعة: يستثني الخادم ما تمنعه القاعدة 8 عن المستخدم (eligibleAppealReviewers، ومنها كونه طرفًا)، بالمؤشر (filedAt DESC، id DESC)
   * على الفهرس application_appeals_status_filed_idx. resolved = المقبول والمرفوض.
   */
  queue: permissionProcedure("appeal.review")
    .input(
      z
        .object({
          status: z.enum(["received", "under_review", "resolved"]).optional(),
          cursor: queueCursorInput.optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await requiredDb();
      const me = ctx.user.id;
      const base: SQL[] = [notPartyOf(me)];
      if (input?.status === "resolved")
        base.push(inArray(applicationAppeals.status, ["accepted", "rejected"]));
      else if (input?.status) base.push(eq(applicationAppeals.status, input.status));
      let cursor = input?.cursor
        ? {
            at: new Date(Number(input.cursor.split(":")[0])),
            id: Number(input.cursor.split(":")[1]),
          }
        : null;
      const items: AppealQueueRow[] = [];
      let scanned = 0;
      let exhausted = false;
      let lastScanned: { filedAt: Date; id: number } | null = null;
      while (items.length <= QUEUE_PAGE_SIZE && scanned < QUEUE_SCAN_LIMIT) {
        const conditions = [
          ...base,
          ...(cursor
            ? [
                or(
                  lt(applicationAppeals.filedAt, cursor.at),
                  and(
                    eq(applicationAppeals.filedAt, cursor.at),
                    lt(applicationAppeals.id, cursor.id)
                  )
                )!,
              ]
            : []),
        ];
        const batchSize = Math.min(QUEUE_PAGE_SIZE + 1, QUEUE_SCAN_LIMIT - scanned);
        const rows = await db
          .select({
            appeal: applicationAppeals,
            application: {
              id: supportApplications.id,
              referenceCode: supportApplications.referenceCode,
              applicantUserId: supportApplications.applicantUserId,
              submittedByUserId: supportApplications.submittedByUserId,
              assignedCaseWorkerId: supportApplications.assignedCaseWorkerId,
            },
            supportTypeName: supportTypes.name,
          })
          .from(applicationAppeals)
          .innerJoin(
            supportApplications,
            eq(supportApplications.id, applicationAppeals.applicationId)
          )
          .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
          .where(and(...conditions))
          .orderBy(desc(applicationAppeals.filedAt), desc(applicationAppeals.id))
          .limit(batchSize);
        for (const row of rows) {
          scanned += 1;
          lastScanned = { filedAt: row.appeal.filedAt, id: row.appeal.id };
          // الأشد أولًا ثم الاحتياطي بمنطق T28 نفسه (appealReviewAccess)، والاعتراض الذي لا يستطيعه أحد يظهر معلَّمًا بالسبب.
          const access = await appealReviewAccess(
            db,
            me,
            appealApp(row.application),
            row.appeal.decisionId,
            loadCaseworkActors,
            row.appeal.id
          );
          if (!access.allowed && !access.blockedForAll) continue;
          items.push({
            appealId: row.appeal.id,
            applicationId: row.application.id,
            referenceCode: row.application.referenceCode,
            supportTypeName: row.supportTypeName,
            type: row.appeal.type,
            status: row.appeal.status,
            filedAt: row.appeal.filedAt,
            filedOnBehalf: row.appeal.filedOnBehalf === 1,
            reviewerUserId: row.appeal.reviewerUserId ?? null,
            assignedToMe: row.appeal.reviewerUserId === me,
            reviewBlockedAr: access.allowed ? null : APPEAL_REVIEW_BLOCKED_AR,
          });
          if (items.length > QUEUE_PAGE_SIZE) break;
        }
        if (rows.length < batchSize) {
          exhausted = true;
          break;
        }
        cursor = lastScanned ? { at: lastScanned.filedAt, id: lastScanned.id } : cursor;
      }
      const page = items.slice(0, QUEUE_PAGE_SIZE);
      // صفحة ممتلئة وبعدها عنصر مسموح: المؤشر بعد آخر عنصر فيها. وإن توقف المسح عند حده قبل نهاية الجدول: المؤشر بعد آخر صف فُحص.
      const tail =
        items.length > QUEUE_PAGE_SIZE
          ? page[page.length - 1]
          : !exhausted && lastScanned
            ? { filedAt: lastScanned.filedAt, appealId: lastScanned.id }
            : null;
      return {
        items: page,
        nextCursor: tail ? `${tail.filedAt.getTime()}:${tail.appealId}` : null,
      };
    }),

  /**
   * «القرار الأول وأسبابه وحزمته، ثم النتيجة». الاعتراض بلا openKey ومعه مرفقاته (بمعرّف الاعتراض appealId صراحة)، والقرار المعترض عليه
   * وجولته وحزمته (إسقاط اللجنة)، وسبب منع الفاعل من المراجعة للعرض (القاعدة 8؛ الخادم يمنع الفعل في T28 وT29)، والاعتراضات السابقة.
   */
  detail: permissionProcedure("appeal.review")
    .input(z.object({ appealId: appealIdInput }))
    .query(async ({ ctx, input }): Promise<AppealDetail> => {
      const db = await requiredDb();
      const { appeal, application } = await staffAppeal(db, ctx.user, input.appealId);
      if (
        partyCapacityOf(ctx.user, application) ||
        application.applicantUserId === ctx.user.id ||
        application.submittedByUserId === ctx.user.id
      )
        throw forbidden();
      const [decision] = await db
        .select()
        .from(applicationDecisions)
        .where(
          and(
            eq(applicationDecisions.id, appeal.decisionId),
            eq(applicationDecisions.applicationId, application.id)
          )
        )
        .limit(1);
      if (!decision)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "القرار المعترض عليه غير موجود.",
        });
      const [documents, decisionEvents, rounds, pkgs, appeals, access, types] = await Promise.all([
        db
          .select({
            id: applicationDocuments.id,
            documentType: applicationDocuments.documentType,
            mimeType: applicationDocuments.mimeType,
            verificationState: applicationDocuments.verificationState,
            uploadState: applicationDocuments.uploadState,
            createdAt: applicationDocuments.createdAt,
          })
          .from(applicationDocuments)
          .where(
            and(
              eq(applicationDocuments.applicationId, application.id),
              eq(applicationDocuments.appealId, appeal.id)
            )
          )
          .orderBy(applicationDocuments.id),
        db
          .select({ metadata: applicationEvents.metadata })
          .from(applicationEvents)
          .where(
            and(
              eq(applicationEvents.applicationId, application.id),
              inArray(applicationEvents.transitionKey, [...DECISION_TRANSITIONS])
            )
          ),
        decision.roundId
          ? db
              .select({
                resultCategory: deliberationRounds.resultCategory,
                outcome: deliberationRounds.outcome,
              })
              .from(deliberationRounds)
              .where(
                and(
                  eq(deliberationRounds.id, decision.roundId),
                  eq(deliberationRounds.applicationId, application.id)
                )
              )
              .limit(1)
          : Promise.resolve([]),
        decision.packageId
          ? db
              .select()
              .from(deliberationPackages)
              .where(
                and(
                  eq(deliberationPackages.id, decision.packageId),
                  eq(deliberationPackages.applicationId, application.id)
                )
              )
              .limit(1)
          : Promise.resolve([]),
        appealsOfApplication(db, application.id),
        appealReviewAccess(
          db,
          ctx.user.id,
          appealApp(application),
          appeal.decisionId,
          loadCaseworkActors,
          appeal.id
        ),
        db
          .select({ name: supportTypes.name })
          .from(supportTypes)
          .where(eq(supportTypes.id, application.supportTypeId))
          .limit(1),
      ]);
      const pkg = pkgs[0] ?? null;
      const [evaluation] = pkg
        ? await db
            .select({
              outcome: applicationEvaluations.outcome,
              totalScore: applicationEvaluations.totalScore,
              presentationGate: applicationEvaluations.presentationGate,
            })
            .from(applicationEvaluations)
            .where(
              and(
                eq(applicationEvaluations.id, pkg.evaluationId),
                eq(applicationEvaluations.applicationId, application.id)
              )
            )
            .limit(1)
        : [];
      const decisionMetadata =
        decisionEvents
          .map(event => metadataOf(event.metadata))
          .find(metadata => metadata.decisionId === decision.id) ?? {};
      const { openKey: _openKey, filedOnBehalf, ...row } = appeal;
      return {
        application: {
          id: application.id,
          referenceCode: application.referenceCode,
          supportTypeId: application.supportTypeId,
          supportTypeName: types[0]?.name ?? "",
        },
        appeal: {
          ...row,
          filedOnBehalf: filedOnBehalf === 1,
          documents: documents.map(document => ({
            ...document,
            uploadState: document.uploadState ?? null,
          })),
        },
        decision: {
          id: decision.id,
          result: decision.result,
          basis: decision.basis,
          decidedAt: decision.decidedAt,
          decisionReason: decision.decisionReason,
          applicantReasonAr:
            typeof decisionMetadata.applicantReasonAr === "string"
              ? decisionMetadata.applicantReasonAr
              : null,
          roundId: decision.roundId ?? null,
          packageId: decision.packageId ?? null,
          supersedesDecisionId: decision.supersedesDecisionId ?? null,
        },
        round: rounds[0]
          ? { resultCategory: rounds[0].resultCategory ?? null, outcome: rounds[0].outcome ?? null }
          : null,
        package: pkg ? committeePackageProjection(pkg, evaluation ?? null) : null,
        reviewerBlockedReason: access.allowed
          ? null
          : access.blockedForAll
            ? `${access.reasonAr} ${APPEAL_REVIEW_BLOCKED_AR}`
            : access.reasonAr,
        previousAppeals: appeals
          .filter(item => item.id !== appeal.id)
          .map(item => ({
            appealId: item.id,
            type: item.type,
            status: item.status,
            filedAt: item.filedAt,
            resolvedAt: item.resolvedAt ?? null,
          })),
      };
    }),

  /** T28: إسناد المراجع. القاعدة 8 والقاعدة 1 في SOD_CHECKS (FORBIDDEN sod_violation أو party_conflict) قبل «من». */
  startReview: permissionProcedure("appeal.review")
    .input(z.object({ appealId: appealIdInput, idempotencyKey: idempotencyKeyInput }))
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const { appeal, application } = await staffAppeal(db, ctx.user, input.appealId);
      if (!(await alreadyExecuted(db, ctx, input.idempotencyKey)) && appeal.status !== "received")
        throw badRequest("بدأت مراجعة هذا الاعتراض من قبل أو فُصل فيه.");
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps: [step("start_appeal_review", { appealId: appeal.id }, startAppealReviewHandler)],
      });
      return { axes: lastResult<"start_appeal_review">(results).axesAfter };
    }),

  /**
   * T29، والمقبول T29 ثم T22 بمصدر appeal في معاملة واحدة: المداولة needs_represent والتحقق in_progress والمنحة cancelled إن تحددت.
   * delegationId يُحمَّل في الخادم (appealDelegationCheck)، ولا يُقبل تفويض غير الفاعل؛ ويُستعمل لقبول طلب الاستثناء وحده.
   */
  resolve: permissionProcedure("appeal.review")
    .input(
      z.object({
        appealId: appealIdInput,
        outcome: z.enum(APPEAL_OUTCOMES),
        resolution: z
          .string()
          .trim()
          .min(
            APPEAL_RESOLUTION_MIN,
            `اكتب سبب الفصل الداخلي في ${APPEAL_RESOLUTION_MIN} حرفًا على الأقل.`
          )
          .max(APPEAL_RESOLUTION_MAX),
        // REASON-latin-server: السبب الذي يُسقطه safeReason لا يصل المتقدم، فيُرفض برسالة عربية بدل إسقاطه بصمت.
        applicantReasonAr: z
          .string()
          .trim()
          .min(
            APPLICANT_REASON_MIN,
            `اكتب السبب الموجّه للمتقدم في ${APPLICANT_REASON_MIN} حرفًا على الأقل.`
          )
          .max(APPLICANT_REASON_MAX)
          .refine(value => safeReason(value) !== null, APPLICANT_REASON_LATIN_MESSAGE),
        delegationId: z.number().int().positive().nullable().optional(),
        idempotencyKey: idempotencyKeyInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const { appeal, application } = await staffAppeal(db, ctx.user, input.appealId);
      const delegationId = input.delegationId ?? null;
      if (!(await alreadyExecuted(db, ctx, input.idempotencyKey))) {
        if (appeal.status !== "under_review")
          throw badRequest(
            appeal.status === "received"
              ? "ابدأ مراجعة الاعتراض قبل الفصل فيه."
              : "فُصل في هذا الاعتراض من قبل."
          );
        if (
          delegationId !== null &&
          !(input.outcome === "accepted" && appeal.type === "exception_request")
        )
          throw badRequest("التفويض يُستعمل لقبول طلب الاستثناء وحده.");
      }
      const steps: AnyTransitionStep[] = [
        step(
          "resolve_appeal",
          {
            appealId: appeal.id,
            outcome: input.outcome,
            resolution: input.resolution,
            applicantReasonAr: input.applicantReasonAr,
            delegationId,
          },
          resolveAppealHandler
        ),
      ];
      if (input.outcome === "accepted")
        steps.push(
          step(
            "reopen_decision",
            {
              reason: `قُبل الاعتراض رقم ${appeal.id}: ${input.resolution}`,
              source: "appeal",
              appealId: appeal.id,
            },
            reopenDecisionWithBenefitsHandler
          )
        );
      const results = await runTransitions(ctx, {
        applicationId: application.id,
        idempotencyKey: input.idempotencyKey,
        steps,
      });
      const reopened = results.find(result => result.key === "reopen_decision") as
        TransitionResult<"reopen_decision"> | undefined;
      return {
        outcome: input.outcome,
        reopeningId: reopened?.result.reopeningId ?? null,
        axes: lastResult(results).axesAfter,
      };
    }),
});
