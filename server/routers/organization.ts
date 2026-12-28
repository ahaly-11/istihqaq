import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  organizationTermsSchema,
  publicOrganizationProfile,
  type OrganizationTerms,
} from "@shared/organization";
import { organizationSettings, systemAuditEvents } from "../../drizzle/schema";
import { getDb } from "../db";
import {
  getEffectiveOrganizationProfile,
  invalidateOrganizationTermsCache,
} from "../_core/organization";
import { permissionProcedure, publicProcedure, router } from "../_core/trpc";
import { canonicalJson, idempotencyKeyInput } from "../workflow/contract";

const ORGANIZATION_EVENT_TERMS_UPDATED = "organization_terms_updated";
const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

const updateTermsInput = z
  .object({ terms: organizationTermsSchema, idempotencyKey: idempotencyKeyInput })
  .strict();

/**
 * هوية الجهة العامة: ملف config/organization.json (الاسم والشعار والألوان والتواصل والترخيص: للقراءة فقط)
 * وفوقه طبقة مصطلحات من organization_settings تحرّرها organization.manage وتظهر فور حفظها بلا إعادة تشغيل.
 */
export const organizationRouter = router({
  profile: publicProcedure.query(async () =>
    publicOrganizationProfile(await getEffectiveOrganizationProfile())
  ),
  /**
   * استبدال كامل لمصطلحات المؤسسة (تسميات الأدوار واسم اللجنة؛ أُلغيت تسمية التصويت): الغائب يعود إلى الاحتياط المحايد أو إلى مصطلحات الملف.
   * صف واحد (id = 1)؛ كل تعديل بمفتاح منع تكرار وسجل تدقيق، وتكراره بالمدخل نفسه يعيد النتيجة بلا كتابة ثانية.
   */
  updateTerms: permissionProcedure("organization.manage")
    .input(updateTermsInput)
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "قاعدة البيانات غير متاحة حاليًا.",
        });
      const { idempotencyKey, terms } = input;
      const inputHash = sha256({ terms });
      const result = await db.transaction(async tx => {
        // الصف يُنشأ إن غاب؛ وعند وجوده يأخذ الإدراج قفلًا حصريًا مباشرة (ON DUPLICATE KEY UPDATE) لا قفلًا مشتركًا
        // كما يفعل INSERT IGNORE، فلا يتبادل تعديلان متزامنان ترقية القفل (جمود)، بل يتسلسلان ويُفحص المفتاح تحت القفل
        await tx
          .insert(organizationSettings)
          .values({ id: 1, terms: {} })
          .onDuplicateKeyUpdate({ set: { id: sql`id` } });
        const current = (
          await tx
            .select()
            .from(organizationSettings)
            .where(eq(organizationSettings.id, 1))
            .limit(1)
            .for("update")
        )[0];
        const prior = (
          await tx
            .select({
              eventType: systemAuditEvents.eventType,
              metadata: systemAuditEvents.metadata,
            })
            .from(systemAuditEvents)
            .where(
              and(
                eq(systemAuditEvents.actorUserId, ctx.user.id),
                sql`JSON_UNQUOTE(JSON_EXTRACT(${systemAuditEvents.metadata}, '$.idempotencyKey')) = ${idempotencyKey}`
              )
            )
            .limit(1)
        )[0];
        if (prior) {
          const metadata = (prior.metadata ?? {}) as {
            inputHash?: string;
            result?: { terms: OrganizationTerms };
          };
          if (
            prior.eventType !== ORGANIZATION_EVENT_TERMS_UPDATED ||
            metadata.inputHash !== inputHash
          )
            throw new TRPCError({
              code: "CONFLICT",
              message: "مفتاح منع التكرار استُعمل لإجراء أو مدخل مختلف. أعد تحميل الصفحة.",
            });
          return { terms: metadata.result?.terms ?? terms, replayed: true as const };
        }
        await tx
          .update(organizationSettings)
          .set({ terms, updatedByUserId: ctx.user.id, updatedAt: sql`CURRENT_TIMESTAMP(3)` })
          .where(eq(organizationSettings.id, 1));
        const saved = { terms };
        await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: ORGANIZATION_EVENT_TERMS_UPDATED,
          entityType: "organization_settings",
          entityId: 1,
          message: "حُدّثت مصطلحات المؤسسة (تسميات الأدوار واسم اللجنة).",
          metadata: { idempotencyKey, inputHash, before: current?.terms ?? {}, result: saved },
        });
        return saved;
      });
      invalidateOrganizationTermsCache();
      return result;
    }),
});
