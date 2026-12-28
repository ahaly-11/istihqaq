import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  applicationEvents,
  sensitiveAccessLog,
  supportApplications,
  supportTypes,
  systemAuditEvents,
  users,
} from "../../drizzle/schema";
import { permissionProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { TRPCError } from "@trpc/server";
import { arabicSafeText } from "@shared/presentationLabels";
import { JOB_NAMES } from "../jobs/registry";
import { listJobRuns } from "../jobs/scheduler";
import { loadTraceChain, TRACE_PAYMENT_MESSAGE_AR } from "../domain/traceChain";

const positiveId = z.number().int().positive();

async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "سجل التدقيق غير متاح حاليًا." });
  return db;
}

export const auditRouter = router({
  list: permissionProcedure("audit.read")
    .input(
      z
        .object({
          limit: z.number().int().min(10).max(150).default(80),
          timeRange: z.enum(["all", "day", "week", "month"]).optional(),
          referenceCode: z.string().trim().max(32).optional(),
          eventType: z.string().trim().max(96).optional(),
        })
        .default({ limit: 80 })
    )
    .query(async ({ input }) => {
      const db = await database();
      const rangeHours = { day: 24, week: 24 * 7, month: 24 * 30 } as const;
      const selectedTimeRange = input.timeRange ?? "all";
      const startAt =
        selectedTimeRange === "all"
          ? undefined
          : new Date(Date.now() - rangeHours[selectedTimeRange] * 60 * 60 * 1000);
      const applicationFilter = [
        input.referenceCode
          ? eq(supportApplications.referenceCode, input.referenceCode)
          : undefined,
        input.eventType ? eq(applicationEvents.eventType, input.eventType) : undefined,
        startAt ? gte(applicationEvents.createdAt, startAt) : undefined,
      ].filter(Boolean);
      // أحداث الحوكمة المرتبطة بطلب (sod_exception_used بفئة الطلبات) تحمل metadata.applicationId: تُربط بالطلب فيظهر مرجعه الفعلي
      // ويصلح مرشح «مرجع الطلب» لها؛ وما لا يحمله يبقى بلا مرجع ويُستبعد عند الترشيح بالمرجع.
      const systemApplicationId = sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${systemAuditEvents.metadata}, '$.applicationId')) AS UNSIGNED)`;
      const systemFilter = [
        input.referenceCode
          ? eq(supportApplications.referenceCode, input.referenceCode)
          : undefined,
        input.eventType ? eq(systemAuditEvents.eventType, input.eventType) : undefined,
        startAt ? gte(systemAuditEvents.createdAt, startAt) : undefined,
      ].filter(Boolean);
      const [applicationRows, systemRows] = await Promise.all([
        db
          .select({
            id: applicationEvents.id,
            applicationId: applicationEvents.applicationId,
            eventType: applicationEvents.eventType,
            message: applicationEvents.message,
            createdAt: applicationEvents.createdAt,
            referenceCode: supportApplications.referenceCode,
            actorName: users.name,
            actorRole: users.role,
          })
          .from(applicationEvents)
          .innerJoin(
            supportApplications,
            eq(applicationEvents.applicationId, supportApplications.id)
          )
          .leftJoin(users, eq(applicationEvents.actorUserId, users.id))
          .where(applicationFilter.length ? and(...applicationFilter) : undefined)
          .orderBy(desc(applicationEvents.createdAt))
          .limit(input.limit),
        db
          .select({
            id: systemAuditEvents.id,
            eventType: systemAuditEvents.eventType,
            message: systemAuditEvents.message,
            createdAt: systemAuditEvents.createdAt,
            entityType: systemAuditEvents.entityType,
            referenceCode: supportApplications.referenceCode,
            actorName: users.name,
            actorRole: users.role,
          })
          .from(systemAuditEvents)
          .leftJoin(supportApplications, eq(supportApplications.id, systemApplicationId))
          .leftJoin(users, eq(systemAuditEvents.actorUserId, users.id))
          .where(systemFilter.length ? and(...systemFilter) : undefined)
          .orderBy(desc(systemAuditEvents.createdAt))
          .limit(input.limit),
      ]);
      const items = [
        // رقم المرجع الفعلي، فيصلح مرشح «مرجع الطلب»؛ والمدقق يقرأ كل الطلبات أصلًا (application.read.all).
        // applicationId لأحداث الطلبات وحدها: زر «سلسلة التتبع» لكل حدث طلب. ولا metadata.
        ...applicationRows.map(row => ({
          id: `application-${row.id}`,
          source: "application" as const,
          scope: "طلب دعم",
          eventType: row.eventType,
          message: row.message,
          createdAt: row.createdAt,
          referenceCode: row.referenceCode,
          applicationId: row.applicationId as number | null,
          actorName: arabicSafeText(row.actorName, "إجراء نظامي"),
          actorRole: row.actorRole ?? null,
        })),
        ...systemRows.map(row => ({
          id: `system-${row.id}`,
          source: "system" as const,
          scope: row.entityType === "demo_admin" ? "بيئة التجربة" : "حوكمة المنصة",
          eventType: row.eventType,
          message: row.message,
          createdAt: row.createdAt,
          referenceCode: row.referenceCode ?? null,
          applicationId: null as number | null,
          actorName: arabicSafeText(row.actorName, "إجراء نظامي"),
          actorRole: row.actorRole ?? null,
        })),
      ]
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .slice(0, input.limit);
      return {
        items,
        summary: {
          total: items.length,
          matchedEvents: items.length,
          preDisbursementApprovals: items.filter(
            item => item.eventType === "benefit_pre_disbursement_approved"
          ).length,
          systemEvents: items.filter(item => item.source === "system").length,
        },
      };
    }),
  /**
   * سجل الوصول الحساس: كل قراءة لحزمة اللجنة وكل محاولة فتح مرفق بنطاق اللجنة
   * بالسماح أو الرفض. الأحدث أولًا بمؤشر المعرّف، و limit حتى 50. أعمدة الجدول وحدها مع اسم الفاعل ورمز الطلب، بلا بيانات المتقدم.
   */
  accessLog: permissionProcedure("audit.read")
    .input(
      z
        .object({
          applicationId: z.number().int().positive().optional(),
          userId: z.number().int().positive().optional(),
          cursor: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(50).default(30),
        })
        .default({ limit: 30 })
    )
    .query(async ({ input }) => {
      const db = await database();
      const conditions: SQL[] = [];
      if (input.applicationId)
        conditions.push(eq(sensitiveAccessLog.applicationId, input.applicationId));
      if (input.userId) conditions.push(eq(sensitiveAccessLog.userId, input.userId));
      if (input.cursor) conditions.push(lt(sensitiveAccessLog.id, input.cursor));
      const rows = await db
        .select({
          id: sensitiveAccessLog.id,
          userId: sensitiveAccessLog.userId,
          actorName: users.name,
          applicationId: sensitiveAccessLog.applicationId,
          referenceCode: supportApplications.referenceCode,
          resource: sensitiveAccessLog.resource,
          resourceId: sensitiveAccessLog.resourceId,
          roundId: sensitiveAccessLog.roundId,
          scope: sensitiveAccessLog.scope,
          allowed: sensitiveAccessLog.allowed,
          createdAt: sensitiveAccessLog.createdAt,
        })
        .from(sensitiveAccessLog)
        .innerJoin(
          supportApplications,
          eq(supportApplications.id, sensitiveAccessLog.applicationId)
        )
        .leftJoin(users, eq(users.id, sensitiveAccessLog.userId))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(sensitiveAccessLog.id))
        .limit(input.limit + 1);
      const page = rows.slice(0, input.limit);
      return {
        items: page.map(row => ({
          ...row,
          actorName: arabicSafeText(row.actorName, "مستخدم"),
          referenceCode: row.referenceCode,
          allowed: row.allowed === 1,
        })),
        nextCursor: rows.length > input.limit ? page[page.length - 1].id : null,
      };
    }),
  /**
   * سلسلة التتبع لطلب: للمدقق وحده (audit.read)، والرفض في وسيط الصلاحية قبل الإجراء بلا صف.
   * قراءة فقط عدا صف واحد في sensitive_access_log لكل استدعاء (trace_chain، audit، مسموح). والطلب غير الموجود NOT_FOUND بلا صف. بلا بيانات
   * المتقدم ولا قيم الحقائق (server/domain/traceChain.ts). ولا تقبل إلا طلبًا واحدًا في كل استدعاء.
   */
  traceChain: permissionProcedure("audit.read")
    .input(z.object({ applicationId: positiveId }))
    .query(async ({ ctx, input }) => {
      const db = await database();
      const [application] = await db
        .select({
          id: supportApplications.id,
          referenceCode: supportApplications.referenceCode,
          supportTypeName: supportTypes.name,
        })
        .from(supportApplications)
        .innerJoin(supportTypes, eq(supportTypes.id, supportApplications.supportTypeId))
        .where(eq(supportApplications.id, input.applicationId))
        .limit(1);
      if (!application) throw new TRPCError({ code: "NOT_FOUND", message: "الطلب غير موجود." });
      await db.insert(sensitiveAccessLog).values({
        userId: ctx.user.id,
        applicationId: application.id,
        resource: "trace_chain",
        resourceId: null,
        roundId: null,
        scope: "audit",
        allowed: 1,
      });
      const { links, gaps } = await loadTraceChain(db, application.id);
      return {
        application: {
          id: application.id,
          referenceCode: application.referenceCode,
          supportTypeName: application.supportTypeName,
        },
        links,
        gaps,
        payment: { status: "not_created" as const, messageAr: TRACE_PAYMENT_MESSAGE_AR },
      };
    }),
  jobRuns: permissionProcedure("audit.read")
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(200).default(50),
          jobName: z.enum(JOB_NAMES).optional(),
        })
        .default({ limit: 50 })
    )
    .query(async ({ input }) => ({ items: await listJobRuns(await database(), input) })),
});
