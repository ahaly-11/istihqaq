import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  authorityDelegations,
  supportTypes,
  systemAuditEvents,
  userNotifications,
  userRoles,
  users,
} from "../../drizzle/schema";
import { permissionProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { canonicalJson, idempotencyKeyInput } from "../workflow/contract";
import { delegationGrantError } from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";
import { PUBLISH_BACKDATE_TOLERANCE_MS } from "@shared/workflow/versioning";
import { dedupeKeys, renderNotification } from "@shared/workflow/notificationTemplates";

/** قراءة سجلات الحوكمة صلاحية مستقلة عن اعتمادها (المدقق يقرأ ولا يعتمد). */
const governanceRead = () => permissionProcedure("governance.read");
const governanceApprove = () => permissionProcedure("governance.approve");

// ---------------------------------------------------------------------------------------------
// سجل التفويضات (authority_delegations، والقاعدة 11، وgovernance). لا يُقبل إلا نطاق
// exception_approval (cap_override وurgent_path محجوزان). المنح والإلغاء في systemAuditEvents مع إشعار بقية أصحاب الاعتماد
// (delegation_changed، dedupeKeys.governance). الإجراءان متساويا الأثر بمفتاح منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد النتيجة
// المحفوظة في حدث التدقيق دون كتابة، وبمدخل مختلف CONFLICT. والتفويض لا يُحذف ولا يُعدَّل إلا revokedAt مرة واحدة (الجدول للإضافة فقط).
// ---------------------------------------------------------------------------------------------

const DELEGATION_GRANTED = "delegation_granted";
const DELEGATION_REVOKED = "delegation_revoked";
const delegationInputHash = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
const delegationDb = async () => {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "سجل التفويضات غير متاح حاليًا.",
    });
  return db;
};
type DelegationTx = Parameters<
  Parameters<Awaited<ReturnType<typeof delegationDb>>["transaction"]>[0]
>[0];

/** نتيجة محفوظة لمفتاح منع التكرار نفسه لهذا الفاعل، أو CONFLICT إن اختلف الإجراء أو المدخل. */
async function priorGovernanceResult(
  tx: DelegationTx,
  actorUserId: number,
  eventType: string,
  idempotencyKey: string,
  inputHash: string
): Promise<Record<string, unknown> | null> {
  const rows = await tx
    .select({ eventType: systemAuditEvents.eventType, metadata: systemAuditEvents.metadata })
    .from(systemAuditEvents)
    .where(
      and(
        eq(systemAuditEvents.actorUserId, actorUserId),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${systemAuditEvents.metadata}, '$.idempotencyKey')) = ${idempotencyKey}`
      )
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const metadata = (row.metadata ?? {}) as { inputHash?: string; result?: Record<string, unknown> };
  if (row.eventType !== eventType || metadata.inputHash !== inputHash)
    throw new TRPCError({
      code: "CONFLICT",
      message: "مفتاح منع التكرار استُعمل لإجراء أو مدخل مختلف. أعد تحميل الصفحة.",
    });
  return metadata.result ?? {};
}

/** إشعار بقية أصحاب الاعتماد النشطين غير الفاعل بتغيير التفويض. */
async function notifyOtherAuthorities(
  tx: DelegationTx,
  actorUserId: number,
  auditEventId: number,
  now: Date
) {
  const rows = await tx
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        eq(userRoles.role, "approval_authority"),
        isNull(users.disabledAt),
        ne(userRoles.userId, actorUserId)
      )
    );
  const recipients = Array.from(new Set(rows.map(row => row.userId)));
  if (!recipients.length) return;
  const rendered = renderNotification("delegation_changed", {});
  await tx
    .insert(userNotifications)
    .ignore()
    .values(
      recipients.map(recipientUserId => ({
        recipientUserId,
        title: rendered.title,
        body: rendered.body,
        kind: rendered.kind,
        audience: rendered.audience,
        actionPath: rendered.actionPath,
        sentAt: now,
        createdAt: now,
        dedupeKey: dedupeKeys.governance(auditEventId, recipientUserId),
      }))
    );
}

const delegationRow = {
  id: authorityDelegations.id,
  delegateUserId: authorityDelegations.delegateUserId,
  delegateName: users.name,
  scope: authorityDelegations.scope,
  supportTypeId: authorityDelegations.supportTypeId,
  maxAmount: authorityDelegations.maxAmount,
  effectiveFrom: authorityDelegations.effectiveFrom,
  effectiveTo: authorityDelegations.effectiveTo,
  documentReference: authorityDelegations.documentReference,
  grantedByUserId: authorityDelegations.grantedByUserId,
  grantedAt: authorityDelegations.grantedAt,
  revokedAt: authorityDelegations.revokedAt,
  revokedByUserId: authorityDelegations.revokedByUserId,
};

export const delegationsRouter = router({
  /** القائمة (governance.read: صاحب الاعتماد والمدقق). active = غير ملغى وسارٍ الآن. */
  list: governanceRead()
    .input(z.object({ includeRevoked: z.boolean().optional() }).optional())
    .query(async ({ input }) => {
      const db = await delegationDb();
      const rows = await db
        .select(delegationRow)
        .from(authorityDelegations)
        .leftJoin(users, eq(users.id, authorityDelegations.delegateUserId))
        .where(input?.includeRevoked ? undefined : isNull(authorityDelegations.revokedAt))
        .orderBy(desc(authorityDelegations.grantedAt), desc(authorityDelegations.id));
      const now = Date.now();
      return rows.map(row => ({
        ...row,
        delegateName: row.delegateName ?? "حساب مسجل",
        active:
          !row.revokedAt &&
          row.effectiveFrom.getTime() <= now &&
          (!row.effectiveTo || row.effectiveTo.getTime() > now),
      }));
    }),

  /** المرشحون للتفويض: أصحاب approval_authority النشطون غير الفاعل، بالاسم وحده (بلا بريد ولا هاتف). */
  candidates: governanceApprove().query(async ({ ctx }) => {
    const db = await delegationDb();
    const rows = await db
      .select({ userId: users.id, name: users.name })
      .from(userRoles)
      .innerJoin(users, eq(users.id, userRoles.userId))
      .where(
        and(
          eq(userRoles.role, "approval_authority"),
          isNull(users.disabledAt),
          ne(users.id, ctx.user.id)
        )
      )
      .orderBy(users.id);
    const seen = new Set<number>();
    return rows
      .filter(row => (seen.has(row.userId) ? false : (seen.add(row.userId), true)))
      .map(row => ({ userId: row.userId, name: row.name ?? "حساب مسجل" }));
  }),

  /** المنح (القاعدة 11): لا للنفس، ولا دائري، والمفوَّض صاحب اعتماد، والمرجع إلزامي، ولا أثر رجعي، ونطاق exception_approval وحده. */
  grant: governanceApprove()
    .input(
      z
        .object({
          delegateUserId: z.number().int().positive(),
          scope: z.literal("exception_approval"),
          supportTypeId: z.number().int().positive().optional(),
          maxAmount: z.number().finite().min(0).max(10_000_000).optional(),
          effectiveFrom: z.coerce.date(),
          effectiveTo: z.coerce.date().optional(),
          documentReference: z.string().trim().min(1, "مرجع قرار التفويض إلزامي.").max(255),
          idempotencyKey: idempotencyKeyInput,
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      const db = await delegationDb();
      const now = new Date();
      const { idempotencyKey, ...content } = input;
      const inputHash = delegationInputHash({
        ...content,
        effectiveFrom: content.effectiveFrom.toISOString(),
        effectiveTo: content.effectiveTo?.toISOString() ?? null,
      });
      return db.transaction(async tx => {
        // تسلسل المنح بين الطرفين: قفل صفَّي حسابَي المانح والمفوَّض بترتيب المعرّف، فلا تكتب ضغطتان بالمفتاح نفسه تفويضين
        // ولا يقرأ منحان متعاكسان (أ إلى ب، وب إلى أ) «لا تفويض إليّ» معًا فيكتبان دائرة؛ والترتيب الثابت يمنع الجمود بينهما.
        for (const userId of Array.from(new Set([ctx.user.id, input.delegateUserId])).sort(
          (a, b) => a - b
        ))
          await tx
            .select({ id: users.id })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1)
            .for("update");
        const prior = await priorGovernanceResult(
          tx,
          ctx.user.id,
          DELEGATION_GRANTED,
          idempotencyKey,
          inputHash
        );
        if (prior) return { delegationId: Number(prior.delegationId), replayed: true };
        if (input.effectiveFrom.getTime() < now.getTime() - PUBLISH_BACKDATE_TOLERANCE_MS)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "لا يُمنح تفويض بأثر رجعي: «يسري من» لا يسبق الآن.",
          });
        if (input.effectiveTo && input.effectiveTo.getTime() <= input.effectiveFrom.getTime())
          throw new TRPCError({ code: "BAD_REQUEST", message: "«يسري حتى» بعد «يسري من»." });
        const [delegate] = await tx
          .select({ id: users.id, disabledAt: users.disabledAt })
          .from(users)
          .where(eq(users.id, input.delegateUserId))
          .limit(1);
        if (!delegate || delegate.disabledAt)
          throw new TRPCError({ code: "BAD_REQUEST", message: "المفوَّض غير موجود أو حسابه معطّل." });
        if (input.supportTypeId) {
          const types = await tx
            .select({ id: supportTypes.id })
            .from(supportTypes)
            .where(eq(supportTypes.id, input.supportTypeId))
            .limit(1);
          if (!types[0])
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "نوع الدعم المحدد في التفويض غير موجود.",
            });
        }
        const [roles, toActor] = await Promise.all([
          tx
            .select({ role: userRoles.role })
            .from(userRoles)
            .where(eq(userRoles.userId, input.delegateUserId)),
          tx
            .select({
              grantedByUserId: authorityDelegations.grantedByUserId,
              scope: authorityDelegations.scope,
              effectiveFrom: authorityDelegations.effectiveFrom,
              effectiveTo: authorityDelegations.effectiveTo,
            })
            .from(authorityDelegations)
            .where(
              and(
                eq(authorityDelegations.delegateUserId, ctx.user.id),
                isNull(authorityDelegations.revokedAt)
              )
            ),
        ]);
        // القاعدة 11 (ب) بالمدد لا بلحظة المنح: كل تفويض غير ملغى إلى الفاعل تتداخل مدته [، حتى) مع مدة المنح المطلوب
        // ولو كان مستقبليًا، لأن المدتين ستسريان معًا فتقوم الدائرة. وغير المتداخل (انتهى قبل البدء أو يبدأ بعد الانتهاء) لا يمنع.
        const overlappingToActor = toActor.filter(
          item =>
            (!input.effectiveTo || item.effectiveFrom.getTime() < input.effectiveTo.getTime()) &&
            (!item.effectiveTo ||
              item.effectiveTo.getTime() > Math.max(input.effectiveFrom.getTime(), now.getTime()))
        );
        // delegation_self_record: التفويض للنفس احتياطًا فقط، بحد وأجل إلزاميين، ويُسجَّل استعماله ويُشعَر به.
        const grantContext = {
          delegateUserId: input.delegateUserId,
          delegateRoles: roles.map(item => item.role),
          delegateIsParty: false,
          activeDelegationsToActor: overlappingToActor,
          documentReference: input.documentReference,
          scope: input.scope,
          maxAmount: input.maxAmount ?? null,
          effectiveTo: input.effectiveTo ?? null,
        };
        const sod = await sodWithFallback(tx, {
          actorUserId: ctx.user.id,
          allowed: ["delegation_self_record"],
          check: (userId, exceptions) => delegationGrantError(userId, grantContext, exceptions),
        });
        if (sod.error) throw new TRPCError({ code: "FORBIDDEN", message: sod.error });
        const created = await tx.insert(authorityDelegations).values({
          delegateUserId: input.delegateUserId,
          scope: input.scope,
          supportTypeId: input.supportTypeId ?? null,
          maxAmount: input.maxAmount === undefined ? null : input.maxAmount.toFixed(2),
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          documentReference: input.documentReference,
          grantedByUserId: ctx.user.id,
          grantedAt: now,
        });
        const delegationId = Number(created[0].insertId);
        const audit = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: DELEGATION_GRANTED,
          entityType: "authority_delegation",
          entityId: delegationId,
          message: `مُنح تفويض اعتماد الاستثناء للحساب ${input.delegateUserId} بمرجع ${input.documentReference}.`,
          metadata: {
            idempotencyKey,
            inputHash,
            result: { delegationId },
            delegateUserId: input.delegateUserId,
            scope: input.scope,
            supportTypeId: input.supportTypeId ?? null,
            maxAmount: input.maxAmount ?? null,
            effectiveFrom: input.effectiveFrom.toISOString(),
            effectiveTo: input.effectiveTo?.toISOString() ?? null,
            documentReference: input.documentReference,
            ...(sod.used.length ? { sodException: sod.used } : {}),
          },
          createdAt: now,
        });
        await notifyOtherAuthorities(tx, ctx.user.id, Number(audit[0].insertId), now);
        await recordSodExceptions(tx, {
          keys: sod.used,
          actorUserId: ctx.user.id,
          entityType: "authority_delegation",
          entityId: delegationId,
          now,
        });
        return { delegationId, replayed: false };
      });
    }),

  /** الإلغاء مرة واحدة (revokedAt IS NULL)، بسبب يُحفظ في التدقيق، وإشعار بقية أصحاب الاعتماد. */
  revoke: governanceApprove()
    .input(
      z
        .object({
          delegationId: z.number().int().positive(),
          reason: z.string().trim().min(5, "اكتب سبب الإلغاء (5 أحرف على الأقل).").max(500),
          idempotencyKey: idempotencyKeyInput,
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      const db = await delegationDb();
      const now = new Date();
      const inputHash = delegationInputHash({
        delegationId: input.delegationId,
        reason: input.reason,
      });
      return db.transaction(async tx => {
        const rows = await tx
          .select()
          .from(authorityDelegations)
          .where(eq(authorityDelegations.id, input.delegationId))
          .limit(1)
          .for("update");
        const prior = await priorGovernanceResult(
          tx,
          ctx.user.id,
          DELEGATION_REVOKED,
          input.idempotencyKey,
          inputHash
        );
        if (prior) return { ok: true as const, replayed: true };
        const delegation = rows[0];
        if (!delegation) throw new TRPCError({ code: "NOT_FOUND", message: "التفويض غير موجود." });
        if (delegation.revokedAt)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "التفويض ملغى من قبل؛ الإلغاء يُكتب مرة واحدة.",
          });
        const updated = await tx
          .update(authorityDelegations)
          .set({ revokedAt: now, revokedByUserId: ctx.user.id })
          .where(
            and(eq(authorityDelegations.id, delegation.id), isNull(authorityDelegations.revokedAt))
          );
        if (
          Number((updated as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 0) !==
          1
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "تغيّر التفويض أثناء الإلغاء. حدّث الصفحة.",
          });
        const audit = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: DELEGATION_REVOKED,
          entityType: "authority_delegation",
          entityId: delegation.id,
          message: `أُلغي تفويض اعتماد الاستثناء رقم ${delegation.id}: ${input.reason}`,
          metadata: {
            idempotencyKey: input.idempotencyKey,
            inputHash,
            result: { delegationId: delegation.id },
            reason: input.reason,
            delegateUserId: delegation.delegateUserId,
          },
          createdAt: now,
        });
        await notifyOtherAuthorities(tx, ctx.user.id, Number(audit[0].insertId), now);
        return { ok: true as const, replayed: false };
      });
    }),
});

export const governanceRouter = router({
  delegations: delegationsRouter,
});
