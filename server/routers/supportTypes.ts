import { and, asc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import { criteriaPolicies, supportTypes } from "../../drizzle/schema";
import { getDb } from "../db";
import { permissionProcedure, publicProcedure, router } from "../_core/trpc";
import { policyForIntake } from "../domain/versionSelection";

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

export const supportTypesRouter = router({
  /**
   * أنواع الدعم غير المؤرشفة، ومعها acceptingApplications: هل يقبل النوع طلبات جديدة الآن؟ بالدالة نفسها التي يمر بها التقديم (policyForIntake:
   * نسخة سارية في نافذتها وغير موقوف قبولها)، فلا يعرض المتقدم نوعًا سيرفضه الخادم. المتاح أولًا ثم بالاسم. الأنواع غير المتاحة تبقى ظاهرة.
   */
  list: publicProcedure.query(async () => {
    const db = await requiredDb();
    // أعمدة عامة فقط: القائمة متاحة للزوار، فلا يخرج منها createdByUserId ولا تواريخ الإدارة.
    const rows = await db
      .select({
        id: supportTypes.id,
        code: supportTypes.code,
        name: supportTypes.name,
        description: supportTypes.description,
        isArchived: supportTypes.isArchived,
      })
      .from(supportTypes)
      .where(eq(supportTypes.isArchived, 0))
      .orderBy(asc(supportTypes.name));
    const at = new Date();
    const withAvailability = await Promise.all(
      rows.map(async row => ({
        ...row,
        acceptingApplications: (await policyForIntake(db, { supportTypeId: row.id, at })).ok,
      }))
    );
    return [
      ...withAvailability.filter(row => row.acceptingApplications),
      ...withAvailability.filter(row => !row.acceptingApplications),
    ];
  }),

  create: permissionProcedure("supportType.manage")
    .input(
      z.object({
        name: z.string().trim().min(3).max(180),
        description: z.string().trim().min(8).max(2000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requiredDb();
      const created = await db.insert(supportTypes).values({
        code: `support-${nanoid(8).toLowerCase()}`,
        name: input.name,
        description: input.description,
        createdByUserId: ctx.user.id,
      });
      return {
        id: Number(created[0].insertId),
        message: "تم إنشاء نوع الدعم. يمكنك الآن بناء أول مسودة معيار له.",
      };
    }),

  /** إزالة نوع لا تستعمله الجهة من القوائم. نوع له معيار لا يُؤرشف: تختفي معه نسخه وطلباته من شاشات الإدارة. */
  archive: permissionProcedure("supportType.manage")
    .input(z.object({ supportTypeId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await requiredDb();
      return db.transaction(async tx => {
        const type = (
          await tx
            .select({ id: supportTypes.id })
            .from(supportTypes)
            .where(and(eq(supportTypes.id, input.supportTypeId), eq(supportTypes.isArchived, 0)))
            .limit(1)
            .for("update")
        )[0];
        if (!type)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "نوع الدعم غير موجود أو أُزيل من قبل.",
          });
        const policy = (
          await tx
            .select({ id: criteriaPolicies.id })
            .from(criteriaPolicies)
            .where(eq(criteriaPolicies.supportTypeId, type.id))
            .limit(1)
        )[0];
        if (policy)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "لهذا النوع معيار محفوظ، فلا يُزال. لإيقاف التقديم عليه استعمل «إيقاف القبول على هذه النسخة».",
          });
        await tx.update(supportTypes).set({ isArchived: 1 }).where(eq(supportTypes.id, type.id));
        return { success: true };
      });
    }),
});
