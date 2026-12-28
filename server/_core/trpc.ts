import { UNAUTHED_ERR_MSG } from "@shared/const";
import { type Permission, hasAnyPermission, isStaffRole } from "@shared/permissions";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { isDevelopmentOrTest } from "./env";
import { applicantSafeWorkflowError, workflowCauseOf } from "../workflow/contract";
import { fieldUsageCauseOf } from "../domain/fieldDictionary";

/**
 * كل إجراء يعلن صلاحيته في meta (صلاحية مستقلة لكل فعل)، فتُفحص مصفوفة الصلاحيات آليًا
 * "public" للزائر، و"authenticated" لأي مستخدم مسجل (ويقتصر على بياناته)، و{ anyOf } لمن يحمل إحدى الصلاحيات.
 */
export type ProcedureAccess = "public" | "authenticated" | { anyOf: readonly Permission[] };
export type ProcedureMeta = { access: ProcedureAccess };

const t = initTRPC
  .context<TrpcContext>()
  .meta<ProcedureMeta>()
  .create({
    // تتبع الخطأ يحمل نص الاستعلام ومعاملاته: يصل المتصفح في التطوير والاختبار فقط، لا عند غياب NODE_ENV.
    isDev: isDevelopmentOrTest(),
    transformer: superjson,
    // أخطاء المنفّذ تحمل رموز التوقف، فتعرضها الواجهة (StopReasonList) من data.workflow. لا تحمل غير الرموز.
    // المتقدم (أو خطأ بطاقة جمهورها المتقدم) يأخذ الرسالة الآمنة والرموز التي لها رسالة متقدم فقط، بلا decisionCode ولا transitionKey.
    errorFormatter: ({ shape, error, ctx }) => {
      const formatted = formatWorkflowErrorShape(shape, error, ctx?.user?.roles);
      // تعارض تعديل مفهوم قاموس يحمل سجل الأثر (النسخ والعوامل والشروط) ليعرضه المحرر. إجراء dictionary.manage وحده يرميه.
      const fieldUsage = fieldUsageCauseOf(error);
      return fieldUsage ? { ...formatted, data: { ...formatted.data, fieldUsage } } : formatted;
    },
  });

/** شكل خطأ tRPC بعد إضافة رموز المنفّذ (مصدَّر للاختبار). المتقدم يأخذ الرسالة الآمنة والرموز ذات الرسالة للمتقدم فقط. */
export function formatWorkflowErrorShape<S extends { message: string; data: object }>(
  shape: S,
  error: unknown,
  roles: readonly string[] | null | undefined
): S {
  const workflow = workflowCauseOf(error);
  if (!workflow)
    return isUnexpectedServerError(error)
      ? { ...shape, message: UNEXPECTED_SERVER_ERROR_MESSAGE }
      : shape;
  if (workflow.audience === "applicant" || !isStaffCaller(roles)) {
    const safe = applicantSafeWorkflowError(workflow);
    return { ...shape, message: safe.message, data: { ...shape.data, workflow: safe.workflow } };
  }
  return { ...shape, data: { ...shape.data, workflow } };
}

export const UNEXPECTED_SERVER_ERROR_MESSAGE =
  "تعذر إكمال العملية بسبب خطأ غير متوقع. حدّث الصفحة ثم أعد المحاولة، وإن تكرر فتواصل مع فريق الدعم.";

/**
 * خطأ لم يرمه الكود عمدًا (خطأ السائق أو Drizzle مثلًا): tRPC يلفه في TRPCError برمز INTERNAL_SERVER_ERROR ورسالته رسالة السبب،
 * وقد تحمل نص SQL ومعاملاته. يُستبدل برسالة عامة فلا يصل نص الاستعلام إلى العميل، ويبقى الأصل في سجل الخادم.
 * أخطاء INTERNAL_SERVER_ERROR المقصودة (رسالة عربية صريحة) لا تتغير.
 */
export function isUnexpectedServerError(error: unknown): boolean {
  if (!(error instanceof TRPCError) || error.code !== "INTERNAL_SERVER_ERROR") return false;
  const cause = error.cause;
  if (!cause || cause instanceof TRPCError) return false;
  return error.message === (cause as { message?: unknown }).message;
}

/** موظف لأغراض عرض الأخطاء: يحمل دورًا من أدوار الموظفين غير proxy_applicant (المدخل بالنيابة طرف في الطلب لا موظف). */
export function isStaffCaller(roles: readonly string[] | null | undefined): boolean {
  return (roles ?? []).some(role => isStaffRole(role) && role !== "proxy_applicant");
}

export const FORBIDDEN_PERMISSION_MESSAGE =
  "لا تملك صلاحية تنفيذ هذه العملية. إن كانت من مهامك فاطلب الدور المناسب من مدير النظام.";

export const router = t.router;
export const publicProcedure = t.procedure.meta({ access: "public" });

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure.meta({ access: "authenticated" }).use(requireUser);

/**
 * يتطلب مستخدمًا مسجلًا يحمل إحدى الصلاحيات (anyOf). الصلاحيات تُحفظ في الإغلاق لا في meta،
 * فلا يُضعف فحصها إن استدعى إجراء ما .meta() لاحقًا. الخادم هو السلطة؛ الواجهة تُخفي فقط.
 */
export function permissionProcedure(...permissions: [Permission, ...Permission[]]) {
  const anyOf = Object.freeze([...permissions]);
  return t.procedure
    .meta({ access: { anyOf } })
    .use(requireUser)
    .use(({ ctx, next }) => {
      if (!hasAnyPermission(ctx.user, anyOf))
        throw new TRPCError({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
      return next();
    });
}
