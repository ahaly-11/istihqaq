import { and, count, countDistinct, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { permissionProcedure, router } from "../_core/trpc";
import {
  applicationDecisions,
  applicationEvaluations,
  caseStudyTasks,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import { LEGACY_EFFECT_TASK_TITLES } from "../workflow/effectTasks";
import { TRPCError } from "@trpc/server";

/** بادئة مفتاح أثر الاستثناء (effectTaskKeys.exception) وبادئة عنوانه القديم قبل 0017 (مهام لم يتبنها applyPolicyFacts بعد). */
const EXCEPTION_EFFECT_KEY_PREFIX = "exception:";
const LEGACY_EXCEPTION_TITLE_PREFIX = LEGACY_EFFECT_TASK_TITLES.exception("");
/** الإحالة تحت الدراسة: مهمة لم تُغلق على طلب مقدَّم لم يُحسم بعد. */
const OPEN_TASK_STATUSES = ["open", "in_progress"] as const;
/** LIKE بقيمة حرفية: لا تعمل % و_ في البادئة عمل الأنماط. */
const likePrefix = (prefix: string) =>
  `${prefix.replace(/[\\%_]/g, character => `\\${character}`)}%`;

/**
 * مؤشرات مجمعة للقراءة فقط بصلاحية analytics.read. الحساب كله في قاعدة البيانات (GROUP BY وCOUNT)، فلا تُنقل صفوف الطلبات
 * ولا بياناتها الشخصية إلى الخادم لعدّها، ولا يعاد إلا أعداد.
 *
 * مؤشر الاستثناء: الاستثناء نتيجة قرار أو نوع اعتراض وليس حالة للطلب (الحالة exception_review حُذفت في الهجرة 0017)،
 * فيُعرَّف بنوعي الاستثناء: «إحالة للدراسة منصوص عليها» و«خروج مصرح به عن حكم معين»، ولا يُجمعان في رقم واحد:
 * - exceptionCount: قرارات اعتماد الاستثناء السارية: طلب محسوم (requestStatus='decided') قراره الحالي (currentDecisionId) exception_approved.
 *   القرار الذي حل محله قرار بديل، أو أُعيد فتح طلبه، لا يُعد.
 * - exceptionStudyCount: الطلبات المقدَّمة (requestStatus='submitted') التي لها مهمة أثر استثناء لم تُغلق، بمفتاح الأثر 'exception:…'
 *   أو بعنوانها القديم «مراجعة استثناء: …». يُعد الطلب مرة واحدة مهما تعددت مهامه.
 */
export const analyticsRouter = router({
  overview: permissionProcedure("analytics.read").query(async () => {
    const db = await getDb();
    if (!db)
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "قاعدة البيانات غير متاحة حاليًا.",
      });
    const [typeRows, stateRows, scoreRows, exceptionRows, studyRows] = await Promise.all([
      db
        .select({ name: supportTypes.name, total: count() })
        .from(supportApplications)
        .innerJoin(supportTypes, eq(supportApplications.supportTypeId, supportTypes.id))
        .groupBy(supportTypes.name),
      db
        .select({ state: supportApplications.state, total: count() })
        .from(supportApplications)
        .groupBy(supportApplications.state),
      // المتوسط: كل التقييمات المحفوظة، والنتيجة الفارغة صفر.
      db
        .select({
          average: sql<string | null>`AVG(COALESCE(${applicationEvaluations.totalScore}, 0))`,
        })
        .from(applicationEvaluations),
      db
        .select({ total: count() })
        .from(supportApplications)
        .innerJoin(
          applicationDecisions,
          eq(applicationDecisions.id, supportApplications.currentDecisionId)
        )
        .where(
          and(
            eq(supportApplications.requestStatus, "decided"),
            eq(applicationDecisions.result, "exception_approved"),
            eq(applicationDecisions.applicationId, supportApplications.id)
          )
        ),
      db
        .select({ total: countDistinct(caseStudyTasks.applicationId) })
        .from(caseStudyTasks)
        .innerJoin(supportApplications, eq(supportApplications.id, caseStudyTasks.applicationId))
        .where(
          and(
            eq(supportApplications.requestStatus, "submitted"),
            inArray(caseStudyTasks.status, [...OPEN_TASK_STATUSES]),
            or(
              like(caseStudyTasks.effectKey, likePrefix(EXCEPTION_EFFECT_KEY_PREFIX)),
              and(
                isNull(caseStudyTasks.effectKey),
                like(caseStudyTasks.title, likePrefix(LEGACY_EXCEPTION_TITLE_PREFIX))
              )
            )
          )
        ),
    ]);
    const byType = Object.fromEntries(typeRows.map(row => [row.name, Number(row.total)]));
    const byState = Object.fromEntries(stateRows.map(row => [row.state, Number(row.total)]));
    const average = Number(scoreRows[0]?.average ?? 0);
    return {
      totalApplications: stateRows.reduce((sum, row) => sum + Number(row.total), 0),
      byType,
      byState,
      exceptionCount: Number(exceptionRows[0]?.total ?? 0),
      exceptionStudyCount: Number(studyRows[0]?.total ?? 0),
      averageScore: Number.isFinite(average) ? Math.round(average * 100) / 100 : 0,
    };
  }),
});
