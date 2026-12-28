import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  ROLES,
  STAFF_ROLES,
  type Role,
  type StaffRole,
  isStaffRole,
  roleSetError,
  sensitiveRolesAdded,
  sortRoles,
} from "@shared/permissions";
import { authSessions, systemAuditEvents, userRoles, users } from "../../drizzle/schema";
import { type DbOrTx, getDb, listRolesForUsers, listUserRoles, replaceUserRoles } from "../db";
import { permissionProcedure, router } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { demoCaseWorker, secondDemoAdmin } from "../domain/demoAccounts";
import {
  elevationAfterAdminTotpResetError,
  lastSystemAdminError,
  privilegedTotpResetError,
  selfAdministrationError,
  selfRoleChangeError,
  sodExceptionScope,
  type SodExceptionKey,
} from "../domain/separationOfDuties";
import {
  notifySensitiveRoleGranted,
  recordSodExceptions,
  sodWithFallback,
} from "../domain/sodExceptions";
import { revokeAllUserSessions } from "../auth/sessions";
import { DEMO_SLOT_ROLES } from "../auth/router";
import { generateTemporaryPassword, hashPassword } from "../auth/password";
import { normalizeEmail } from "../auth/staff";
import {
  ProvisionError,
  STAFF_EMAIL_TAKEN_MESSAGE,
  provisionStaffUser,
} from "../auth/staffAccounts";

async function requiredDb() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
  return db;
}

const userId = z.number().int().positive();
const staffRolesInput = z.array(z.enum(STAFF_ROLES)).min(1).max(STAFF_ROLES.length);
const forbidden = (message: string | null) => {
  if (message) throw new TRPCError({ code: "FORBIDDEN", message });
};
const insertedId = (result: unknown) =>
  Number((result as Array<{ insertId?: number }> | undefined)?.[0]?.insertId ?? 0);

export const SELF_CREDENTIALS_RESET_MESSAGE =
  "لا تُعاد تهيئة بيانات دخول حسابك من شاشة إدارة المستخدمين. غيّر كلمة مرورك من حسابك، أو اطلب ذلك من مدير نظام آخر.";
export const USER_NOT_FOUND_MESSAGE = "الحساب غير موجود.";

/**
 * يقفل صفوف مديري النظام النشطين (SELECT ... FOR UPDATE) ويعيد معرّفاتهم، فلا يُزيل طلبان متوازيان
 * آخرَ مديرَي نظام كلٌّ منهما الآخر (القاعدة 6): الطلب الثاني ينتظر الأول ثم يقرأ العدد بعد تغييره.
 */
async function lockActiveSystemAdminIds(tx: DbOrTx): Promise<number[]> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(eq(userRoles.role, "system_admin"), eq(users.role, "staff"), isNull(users.disabledAt))
    )
    .for("update");
  return Array.from(new Set(rows.map(row => row.id)));
}

async function lockTarget(tx: DbOrTx, id: number) {
  const rows = await tx
    .select({
      id: users.id,
      kind: users.role,
      email: users.email,
      disabledAt: users.disabledAt,
      totpResetByAdminAt: users.totpResetByAdminAt,
      totpEnabledAt: users.totpEnabledAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1)
    .for("update");
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: USER_NOT_FOUND_MESSAGE });
  return rows[0];
}

/**
 * إدارة الحسابات (القاعدة 6): مدير النظام يدير الحسابات تقنيًا ولا يطّلع على بيانات الطلبات.
 * لا يعود أي سر (بصمة كلمة المرور، سر TOTP، عدادات القفل) من أي إجراء؛ كلمة المرور المؤقتة تعود مرة واحدة عند إنشائها فقط.
 */
export const usersRouter = router({
  /**
   * قائمة حسابات الموظفين فقط. وجود حساب متقدم يكشف أن صاحبه طلب دعمًا، وهو من بيانات الطلبات التي لا يطّلع عليها
   * مدير النظام؛ فلا تُسرد حسابات المتقدمين ولا تُقبل kind غير "staff".
   */
  list: permissionProcedure("users.read")
    .input(
      z
        .object({ kind: z.literal("staff").default("staff") })
        .strict()
        .optional()
    )
    .query(async () => {
      const db = await requiredDb();
      const columns = {
        id: users.id,
        name: users.name,
        email: users.email,
        kind: users.role,
        createdAt: users.createdAt,
        lastSignedIn: users.lastSignedIn,
        disabledAt: users.disabledAt,
        mustChangePassword: users.mustChangePassword,
        totpEnabledAt: users.totpEnabledAt,
        totpResetByAdminAt: users.totpResetByAdminAt,
      };
      const rows = await db
        .select(columns)
        .from(users)
        .where(eq(users.role, "staff"))
        .orderBy(asc(users.createdAt));
      const staffIds = rows.filter(row => row.kind === "staff").map(row => row.id);
      const rolesById = await listRolesForUsers(db, staffIds);
      return rows.map(row => ({
        id: row.id,
        name: row.name,
        email: row.email,
        kind: row.kind,
        roles: (row.kind === "staff" ? (rolesById.get(row.id) ?? []) : ["applicant"]) as Role[],
        disabled: Boolean(row.disabledAt),
        disabledAt: row.disabledAt ?? null,
        mustChangePassword: Boolean(row.mustChangePassword),
        totpEnrolled: Boolean(row.totpEnabledAt),
        totpResetByAdmin: Boolean(row.totpResetByAdminAt),
        createdAt: row.createdAt,
        lastSignedIn: row.lastSignedIn,
      }));
    }),

  /** ينشئ حساب موظف جديدًا بكلمة مرور مؤقتة تُعرض مرة واحدة ويلزم تغييرها عند أول دخول، ثم تسجيل TOTP. */
  createStaff: permissionProcedure("users.manage")
    .input(
      z.object({
        email: z.string().trim().min(3).max(320),
        name: z.string().trim().min(2).max(180),
        roles: staffRolesInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const roleProblem = roleSetError(input.roles);
      if (roleProblem) throw new TRPCError({ code: "BAD_REQUEST", message: roleProblem });
      const db = await requiredDb();
      const email = normalizeEmail(input.email);
      // لا يعيد الإنشاء تعيين حساب قائم: ذلك يتجاوز قيود تغيير الأدوار والتعطيل وإعادة التهيئة.
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing[0])
        throw new TRPCError({ code: "CONFLICT", message: STAFF_EMAIL_TAKEN_MESSAGE });
      let result;
      try {
        result = await provisionStaffUser({
          email,
          name: input.name,
          roles: input.roles,
          grantedByUserId: ctx.user.id,
        });
      } catch (error) {
        // إنشاء متزامن بالبريد نفسه بعد الفحص أعلاه يرده الفهرس الفريد، فيصل CONFLICT برسالة الفحص نفسها.
        if (error instanceof ProvisionError)
          throw new TRPCError({
            code: error.message === STAFF_EMAIL_TAKEN_MESSAGE ? "CONFLICT" : "BAD_REQUEST",
            message: error.message,
          });
        throw error;
      }
      // sensitive-role-grants: منح دور حساس عند الإنشاء يُشعَر به أصحاب الاعتماد والمدقق عدا الفاعل، في معاملة حدث التدقيق نفسها.
      await db.transaction(async tx => {
        const created = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "user_staff_created",
          entityType: "user",
          entityId: result.userId,
          message: "أُنشئ حساب موظف بكلمة مرور مؤقتة يلزم تغييرها عند أول دخول.",
          metadata: { roles: result.roles },
        });
        const sensitive = sensitiveRolesAdded([], result.roles);
        if (sensitive.length)
          await notifySensitiveRoleGranted(tx, {
            auditEventId: insertedId(created),
            actorUserId: ctx.user.id,
            targetUserId: result.userId,
            roles: sensitive,
            now: new Date(),
          });
      });
      return {
        success: true,
        userId: result.userId,
        email: result.email,
        roles: result.roles,
        temporaryPassword: result.temporaryPassword,
        mustChangePassword: true,
        message: "سلّم كلمة المرور المؤقتة لصاحب الحساب بقناة آمنة؛ لن تظهر مرة أخرى.",
      };
    }),

  /**
   * يستبدل أدوار موظف (القاعدة 6): لا يُزال آخر مدير نظام نشط، ثم تُبطل جلسات صاحبه. وتعديل المدير أدوار حسابه (admin_self_roles، قرارات حوكمة
   * الإطلاق) احتياطًا فقط حين لا يوجد مدير نظام آخر نشط مسجَّل، مع بقاء system_admin ضمنها، ويُسجَّل ويُشعَر به. وsensitive_role_granted
   * عند إضافة دور حساس، ودائمًا حين يكون الهدف هو الفاعل.
   */
  setRoles: permissionProcedure("users.manage")
    .input(z.object({ userId, roles: z.array(z.enum(ROLES)).max(ROLES.length) }))
    .mutation(async ({ ctx, input }) => {
      const roleProblem = roleSetError(input.roles);
      if (roleProblem) throw new TRPCError({ code: "BAD_REQUEST", message: roleProblem });
      if (!input.roles.every(isStaffRole))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "الأدوار هنا لحسابات الموظفين فقط؛ دور المتقدم ضمني لحسابه ولا يُمنح لحساب موظف.",
        });
      const roles = sortRoles(input.roles as StaffRole[]);
      // شق صلب قبل أي قراءة: لا يزيل المدير دور مدير النظام عن حسابه.
      if (ctx.user.id === input.userId)
        forbidden(
          selfRoleChangeError(
            ctx.user.id,
            input.userId,
            roles,
            sodExceptionScope(["admin_self_roles"])
          )
        );
      const db = await requiredDb();
      const before = await db.transaction(async tx => {
        const target = await lockTarget(tx, input.userId);
        if (target.kind !== "staff")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "هذا حساب متقدم. أنشئ حساب موظف مستقلًا ببريد العمل بدل منح أدوار لحساب متقدم.",
          });
        // القاعدة 6: لا يُرفع حساب أعاد المدير تسجيل TOTP له إلى أدوار ذات صلاحيات (يسد مسار: خفض ← إعادة TOTP ← رفع).
        forbidden(
          elevationAfterAdminTotpResetError({
            totpResetByAdmin: Boolean(target.totpResetByAdminAt),
            roles,
          })
        );
        const adminIds = await lockActiveSystemAdminIds(tx);
        forbidden(
          lastSystemAdminError({
            activeSystemAdmins: adminIds.length,
            targetIsActiveSystemAdmin: adminIds.includes(target.id),
            remainsActiveSystemAdmin: roles.includes("system_admin"),
          })
        );
        const selfChange = target.id === ctx.user.id;
        const sod = selfChange
          ? await sodWithFallback(tx, {
              actorUserId: ctx.user.id,
              allowed: ["admin_self_roles"],
              check: (userId, scope) => selfRoleChangeError(userId, target.id, roles, scope),
            })
          : { error: null, used: [] as SodExceptionKey[] };
        forbidden(sod.error);
        const current = await listUserRoles(tx, target.id);
        await replaceUserRoles(tx, target.id, roles, ctx.user.id);
        const created = await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "user_roles_changed",
          entityType: "user",
          entityId: target.id,
          message: "عُدّلت أدوار حساب موظف وأُبطلت جلساته.",
          metadata: {
            before: current,
            after: roles,
            ...(selfChange ? { selfChange: true } : {}),
            ...(sod.used.length ? { sodException: sod.used } : {}),
          },
        });
        const now = new Date();
        const sensitive = sensitiveRolesAdded(current, roles);
        if (sensitive.length || selfChange)
          await notifySensitiveRoleGranted(tx, {
            auditEventId: insertedId(created),
            actorUserId: ctx.user.id,
            targetUserId: target.id,
            roles: sensitive.length ? sensitive : roles,
            now,
          });
        await recordSodExceptions(tx, {
          keys: sod.used,
          actorUserId: ctx.user.id,
          entityType: "user",
          entityId: target.id,
          targetUserId: target.id,
          now,
        });
        return current;
      });
      // الأدوار تُقرأ في كل طلب فيسري التغيير فورًا؛ وإبطال الجلسات يلزم صاحبها بدخول جديد بأدواره الجديدة.
      const revokedSessions = await revokeAllUserSessions(input.userId);
      return { success: true, before, roles, revokedSessions };
    }),

  /** يعطّل حسابًا أو يعيد تفعيله (القاعدة 6): لا يعطل المدير حسابه ولا آخر مدير نظام نشط؛ التعطيل يبطل الجلسات فورًا. */
  setDisabled: permissionProcedure("users.manage")
    .input(z.object({ userId, disabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      forbidden(selfAdministrationError(ctx.user.id, input.userId));
      const db = await requiredDb();
      const changed = await db.transaction(async tx => {
        const target = await lockTarget(tx, input.userId);
        if (Boolean(target.disabledAt) === input.disabled) return false;
        if (input.disabled) {
          const adminIds = await lockActiveSystemAdminIds(tx);
          forbidden(
            lastSystemAdminError({
              activeSystemAdmins: adminIds.length,
              targetIsActiveSystemAdmin: adminIds.includes(target.id),
              remainsActiveSystemAdmin: false,
            })
          );
        }
        await tx
          .update(users)
          .set({ disabledAt: input.disabled ? new Date() : null })
          .where(eq(users.id, target.id));
        await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: input.disabled ? "user_disabled" : "user_enabled",
          entityType: "user",
          entityId: target.id,
          message: input.disabled ? "عُطّل الحساب وأُبطلت جلساته." : "أُعيد تفعيل الحساب.",
          metadata: { kind: target.kind },
        });
        return true;
      });
      const revokedSessions =
        changed && input.disabled ? await revokeAllUserSessions(input.userId) : 0;
      return { success: true, changed, disabled: input.disabled, revokedSessions };
    }),

  /** كلمة مرور مؤقتة جديدة لموظف (تُعرض مرة واحدة) مع إعادة تسجيل TOTP اختياريًا، وإبطال كل جلساته. */
  resetCredentials: permissionProcedure("users.manage")
    .input(z.object({ userId, resetTotp: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.id === input.userId)
        throw new TRPCError({ code: "FORBIDDEN", message: SELF_CREDENTIALS_RESET_MESSAGE });
      const db = await requiredDb();
      const temporaryPassword = generateTemporaryPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      let effectiveTotpReset = input.resetTotp;
      await db.transaction(async tx => {
        const target = await lockTarget(tx, input.userId);
        if (target.kind !== "staff")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "حساب المتقدم يدخل برمز الجوال ولا يملك كلمة مرور تُعاد تهيئتها.",
          });
        if (!target.email)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "لا بريد لهذا الحساب فلا يمكنه الدخول بكلمة مرور. أنشئ له حساب موظف ببريد العمل.",
          });
        // القاعدة 6: لا يحصل مدير واحد على كلمة مرور مؤقتة مع إلغاء TOTP لحساب ذي صلاحيات، وإلا دخل باسم صاحبه.
        // والحساب الذي لم يسجّل تطبيق المصادقة بعد يعامل كذلك: كلمة المرور وحدها تكفي من يستلمها ليسجّل تطبيقه هو.
        effectiveTotpReset = input.resetTotp || !target.totpEnabledAt;
        // admin_unenrolled_credential_reset: الاستثناء لحساب جديد لم يُستعمل قط فقط: لم يسجّل TOTP ولا علامة
        // إعادة عليه، ولا صف له في auth_sessions، وكل أدواره منحها الفاعل، وأنشأه الفاعل نفسه (user_staff_created) ولم تتغير أدواره بعدها
        // (user_roles_changed) ولا أعادت الأداة تجهيزه (user_staff_provisioned_cli). الشرط الأخير من سجل التدقيق الإلحاقي، فلا يُغسل بتبديل الدور
        // وإعادته. ولا تُكتب علامة totpResetByAdminAt حينئذ (خطره خطر إنشاء الحساب نفسه).
        const exceptions = sodExceptionScope(["admin_unenrolled_credential_reset"]);
        if (effectiveTotpReset) {
          const roles = await listUserRoles(tx, target.id);
          if (privilegedTotpResetError(roles)) {
            const signedIn = await tx
              .select({ id: authSessions.id })
              .from(authSessions)
              .where(eq(authSessions.userId, target.id))
              .limit(1);
            const grants = await tx
              .select({ grantedByUserId: userRoles.grantedByUserId })
              .from(userRoles)
              .where(eq(userRoles.userId, target.id));
            const history = await tx
              .select({
                eventType: systemAuditEvents.eventType,
                actorUserId: systemAuditEvents.actorUserId,
              })
              .from(systemAuditEvents)
              .where(
                and(
                  eq(systemAuditEvents.entityType, "user"),
                  eq(systemAuditEvents.entityId, target.id),
                  inArray(systemAuditEvents.eventType, [
                    "user_staff_created",
                    "user_roles_changed",
                    "user_staff_provisioned_cli",
                  ])
                )
              );
            const createdByActorUnchanged =
              history.some(
                row => row.eventType === "user_staff_created" && row.actorUserId === ctx.user.id
              ) && history.every(row => row.eventType === "user_staff_created");
            forbidden(
              privilegedTotpResetError(roles, {
                totpEverEnrolled: Boolean(target.totpEnabledAt || target.totpResetByAdminAt),
                hasEverSignedIn: signedIn.length > 0,
                allRolesGrantedByActor:
                  grants.length > 0 && grants.every(grant => grant.grantedByUserId === ctx.user.id),
                createdByActorUnchanged,
                scope: exceptions,
              })
            );
          }
        }
        const used = exceptions.used;
        await tx
          .update(users)
          .set({
            passwordHash,
            mustChangePassword: 1,
            failedLoginCount: 0,
            lockedUntil: null,
            loginMethod: "password",
            ...(effectiveTotpReset
              ? {
                  totpSecretEncrypted: null,
                  totpEnabledAt: null,
                  totpLastUsedStep: null,
                  ...(used.length ? {} : { totpResetByAdminAt: new Date() }),
                }
              : {}),
          })
          .where(eq(users.id, target.id));
        await tx.insert(systemAuditEvents).values({
          actorUserId: ctx.user.id,
          eventType: "user_credentials_reset",
          entityType: "user",
          entityId: target.id,
          message: effectiveTotpReset
            ? "أُعيدت تهيئة كلمة المرور وتسجيل TOTP وأُبطلت الجلسات."
            : "أُعيدت تهيئة كلمة المرور وأُبطلت الجلسات.",
          metadata: {
            totpReset: effectiveTotpReset,
            ...(used.length ? { sodException: used } : {}),
          },
        });
        await recordSodExceptions(tx, {
          keys: used,
          actorUserId: ctx.user.id,
          entityType: "user",
          entityId: target.id,
          targetUserId: target.id,
          now: new Date(),
        });
      });
      const revokedSessions = await revokeAllUserSessions(input.userId);
      return {
        success: true,
        temporaryPassword,
        mustChangePassword: true,
        totpReset: effectiveTotpReset,
        revokedSessions,
        message: "سلّم كلمة المرور المؤقتة لصاحب الحساب بقناة آمنة؛ لن تظهر مرة أخرى.",
      };
    }),

  demoSecondStatus: permissionProcedure("demo.manage").query(async () => {
    const db = await requiredDb();
    const rows = await db
      .select({ id: users.id, name: users.name, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.openId, secondDemoAdmin.openId))
      .limit(1);
    return rows[0]
      ? { isReady: true, name: rows[0].name ?? secondDemoAdmin.name, createdAt: rows[0].createdAt }
      : { isReady: false, name: null, createdAt: null };
  }),
  createSecondDemoAdmin: permissionProcedure("demo.manage").mutation(async ({ ctx }) => {
    if (process.env.NODE_ENV !== "development")
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "تجهيز حسابات التجربة متاح في بيئة التطوير فقط.",
      });
    const db = await requiredDb();
    const existing = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.openId, secondDemoAdmin.openId))
      .limit(1);
    if (existing[0])
      return {
        success: true,
        created: false,
        userId: existing[0].id,
        name: existing[0].name ?? secondDemoAdmin.name,
      };
    const result = await db.transaction(async tx => {
      const created = await tx.insert(users).values({
        openId: secondDemoAdmin.openId,
        name: secondDemoAdmin.name,
        email: null,
        loginMethod: secondDemoAdmin.loginMethod,
        role: "staff",
      });
      const userId = Number(created[0].insertId);
      await replaceUserRoles(tx, userId, DEMO_SLOT_ROLES.second, ctx.user.id);
      await tx.insert(systemAuditEvents).values({
        actorUserId: ctx.user.id,
        eventType: "demo_admin_second_created",
        entityType: "demo_admin",
        entityId: userId,
        message: "جُهّز حساب تجربة لصاحب اعتماد ثانٍ في بيئة التطوير، لتجربة اعتمادين مستقلين.",
        metadata: { demoSlot: "second", roles: [...DEMO_SLOT_ROLES.second] },
      });
      return { userId };
    });
    return { success: true, created: true, userId: result.userId, name: secondDemoAdmin.name };
  }),
  demoCaseWorkerStatus: permissionProcedure("demo.manage").query(async () => {
    const db = await requiredDb();
    const rows = await db
      .select({ id: users.id, name: users.name, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.openId, demoCaseWorker.openId))
      .limit(1);
    return rows[0]
      ? { isReady: true, name: rows[0].name ?? demoCaseWorker.name, createdAt: rows[0].createdAt }
      : { isReady: false, name: null, createdAt: null };
  }),
  createDemoCaseWorker: permissionProcedure("demo.manage").mutation(async ({ ctx }) => {
    if (process.env.NODE_ENV !== "development")
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "تجهيز حساب التجربة لدارس الحالة متاح في بيئة التطوير فقط.",
      });
    const db = await requiredDb();
    const existing = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.openId, demoCaseWorker.openId))
      .limit(1);
    if (existing[0])
      return {
        success: true,
        created: false,
        userId: existing[0].id,
        name: existing[0].name ?? demoCaseWorker.name,
      };
    const result = await db.transaction(async tx => {
      const created = await tx.insert(users).values({
        openId: demoCaseWorker.openId,
        name: demoCaseWorker.name,
        email: null,
        loginMethod: demoCaseWorker.loginMethod,
        role: "staff",
      });
      const userId = Number(created[0].insertId);
      await replaceUserRoles(tx, userId, DEMO_SLOT_ROLES.case_worker, ctx.user.id);
      await tx.insert(systemAuditEvents).values({
        actorUserId: ctx.user.id,
        eventType: "demo_case_worker_created",
        entityType: "demo_case_worker",
        entityId: userId,
        message: "جُهّز حساب تجربة لدارس حالة في بيئة التطوير، لتجربة مسار الدراسة.",
        metadata: { demoSlot: "case_worker", roles: [...DEMO_SLOT_ROLES.case_worker] },
      });
      return { userId };
    });
    return { success: true, created: true, userId: result.userId, name: demoCaseWorker.name };
  }),
});
