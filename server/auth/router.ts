import { type StaffRole, sortRoles } from "@shared/permissions";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { User } from "../../drizzle/schema";
import { isDemoLoginEnabled } from "../_core/env";
import { safeErrorText } from "../_core/safeError";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { demoCaseWorker, secondDemoAdmin } from "../domain/demoAccounts";
import { requestOtp, verifyOtp } from "./otp";
import { PasswordHashingBusyError } from "./password";
import { type AuthRateLimitName, enforceAuthRateLimit } from "./rateLimit";
import { createSession, endSession, revokeAllUserSessions, sessionIdFromRequest } from "./sessions";
import {
  changePassword,
  completeRequiredPasswordChange,
  staffLogin,
  staffVerifyTotp,
} from "./staff";
import { drizzleAuthStore } from "./store";

const GENERIC_FAILURE = "تعذر إكمال الطلب الآن بسبب خلل مؤقت في الخادم. حاول مرة أخرى بعد قليل.";
export const SERVER_BUSY_MESSAGE =
  "الخادم مشغول بطلبات دخول كثيرة الآن. انتظر لحظات ثم حاول مجددًا.";

/** المسؤول الأول (تجربة): حساب مخصص يُنشأ عند الطلب في التطوير فقط، ولا يُختار أي مسؤول حقيقي بدلًا منه أبدًا. */
export const primaryDemoAdmin = {
  openId: "support-demo-admin-1",
  name: "المسؤول الأول (تجربة)",
  loginMethod: "internal_demo",
} as const;

/** أخطاء الإعداد وقاعدة البيانات لا تُعرض تفاصيلها للمستخدم؛ تُسجل في الخادم وتظهر رسالة عامة. */
async function guarded<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof PasswordHashingBusyError) {
      console.warn(`[Auth] ${operation} refused: ${error.message}`);
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: SERVER_BUSY_MESSAGE });
    }
    console.error(`[Auth] ${operation} failed:`, safeErrorText(error));
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: GENERIC_FAILURE });
  }
}

/** حد لكل عنوان IP قبل تحليل المدخلات وقبل أي await، فحتى دفعة طلبات متوازية تُحتسب واحدًا واحدًا. */
const ipLimited = (name: AuthRateLimitName) =>
  publicProcedure.use(({ ctx, next }) => {
    enforceAuthRateLimit(name, ctx.req);
    return next();
  });

// حدود الطول فقط؛ التحقق الدلالي ورسائله العربية داخل الخدمات.
const phoneInput = z.string().max(32);
const codeInput = z.string().max(16);
const passwordInput = z.string().min(1).max(256);
const pendingTokenInput = z.string().min(1).max(4096);

type DemoSlot = "primary" | "second" | "case_worker";
/**
 * أدوار حسابات التجربة (التطوير فقط). المسؤول الثاني صاحب اعتماد فقط، فيمكن تجربة الاعتماد الثاني
 * وإعادة الفتح بشخص غير صاحب القرار؛ ودارس الحالة باحث فقط.
 */
export const DEMO_SLOT_ROLES: Readonly<Record<DemoSlot, readonly StaffRole[]>> = {
  primary: ["system_admin", "policy_officer", "approval_authority", "committee_chair"],
  second: ["approval_authority"],
  case_worker: ["researcher"],
};
const demoSlots: Record<DemoSlot, { openId: string; label: string; missing: string }> = {
  primary: {
    openId: primaryDemoAdmin.openId,
    label: "المسؤول الأول",
    missing: "تعذر تجهيز حساب التجربة للمسؤول الأول.",
  },
  second: {
    openId: secondDemoAdmin.openId,
    label: "المسؤول الثاني",
    missing: "لم يُجهز المسؤول الثاني بعد. جهّزه من مركز سجل التدقيق أولًا.",
  },
  case_worker: {
    openId: demoCaseWorker.openId,
    label: "دارس الحالة",
    missing: "لم يُجهز حساب التجربة لدارس الحالة بعد. جهّزه من مركز سجل التدقيق أولًا.",
  },
};

/** حساب تجربة صالح للفتح: حساب موظف غير معطّل. حساب صار متقدمًا أو عُطّل لا يُفتح أبدًا. */
const demoAccountUsable = (account: User | undefined): account is User =>
  Boolean(account && account.role === "staff" && !account.disabledAt);

async function findOrCreatePrimaryDemoAdmin(): Promise<User | undefined> {
  const existing = await drizzleAuthStore.findUserByOpenId(primaryDemoAdmin.openId);
  if (existing) return existing;
  const now = new Date();
  try {
    const id = await drizzleAuthStore.insertUser({
      openId: primaryDemoAdmin.openId,
      name: primaryDemoAdmin.name,
      email: null,
      loginMethod: primaryDemoAdmin.loginMethod,
      role: "staff",
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    });
    await drizzleAuthStore.replaceUserRoles(id, DEMO_SLOT_ROLES.primary, null, now);
  } catch (error) {
    // طلب متزامن أنشأه أولًا؛ نقرأه من جديد.
    console.warn(
      "[Auth] Demo admin insert raced:",
      error instanceof Error ? error.message : String(error)
    );
  }
  return drizzleAuthStore.findUserByOpenId(primaryDemoAdmin.openId);
}

/** يضبط أدوار حساب التجربة المخصص على أدوار خانته (مثلًا بعد ترحيل admin القديم إلى أربعة أدوار). */
async function ensureDemoRoles(account: User, slot: DemoSlot): Promise<void> {
  const wanted = sortRoles(DEMO_SLOT_ROLES[slot]);
  const current = await drizzleAuthStore.listUserRoles(account.id);
  if (current.length === wanted.length && current.every((role, index) => role === wanted[index]))
    return;
  await drizzleAuthStore.replaceUserRoles(account.id, wanted, null, new Date());
}

export const authRouter = router({
  me: publicProcedure.query(opts => opts.ctx.user),
  logout: publicProcedure.mutation(({ ctx }) =>
    guarded("logout", async () => {
      await endSession(ctx.req, ctx.res);
      return { success: true } as const;
    })
  ),
  /** يبطل كل جلسات المستخدم الأخرى ويبقي الجلسة الحالية. */
  revokeOtherSessions: protectedProcedure.mutation(({ ctx }) =>
    guarded("revokeOtherSessions", async () => {
      const revoked = await revokeAllUserSessions(ctx.user.id, {
        exceptId: sessionIdFromRequest(ctx.req),
      });
      return { success: true as const, revoked };
    })
  ),

  requestOtp: ipLimited("requestOtp")
    .input(z.object({ phone: phoneInput }))
    .mutation(({ ctx, input }) => guarded("requestOtp", () => requestOtp(input, ctx))),
  verifyOtp: ipLimited("verifyOtp")
    .input(z.object({ phone: phoneInput, code: codeInput, name: z.string().max(200).optional() }))
    .mutation(({ ctx, input }) => guarded("verifyOtp", () => verifyOtp(input, ctx))),

  staffLogin: ipLimited("staffLogin")
    .input(z.object({ email: z.string().max(320), password: passwordInput }))
    .mutation(({ input }) => guarded("staffLogin", () => staffLogin(input))),
  staffVerifyTotp: ipLimited("staffVerifyTotp")
    .input(z.object({ pendingToken: pendingTokenInput, code: codeInput }))
    .mutation(({ ctx, input }) => guarded("staffVerifyTotp", () => staffVerifyTotp(input, ctx))),
  /** تغيير كلمة المرور المؤقتة إلزاميًا قبل فتح أول جلسة. */
  completePasswordChange: ipLimited("completePasswordChange")
    .input(z.object({ pendingToken: pendingTokenInput, newPassword: passwordInput }))
    .mutation(({ ctx, input }) =>
      guarded("completePasswordChange", () => completeRequiredPasswordChange(input, ctx))
    ),
  changePassword: protectedProcedure
    .use(({ ctx, next }) => {
      enforceAuthRateLimit("changePassword", ctx.req);
      return next();
    })
    .input(z.object({ currentPassword: passwordInput, newPassword: passwordInput }))
    .mutation(({ ctx, input }) =>
      guarded("changePassword", () =>
        changePassword(input, { req: ctx.req, res: ctx.res, userId: ctx.user.id })
      )
    ),

  demoOptions: publicProcedure.query(async () => {
    if (!isDemoLoginEnabled())
      return { enabled: false, primaryReady: false, secondReady: false, caseWorkerReady: false };
    try {
      const [second, caseWorker] = await Promise.all([
        drizzleAuthStore.findUserByOpenId(secondDemoAdmin.openId),
        drizzleAuthStore.findUserByOpenId(demoCaseWorker.openId),
      ]);
      // المسؤول الأول يُنشأ عند أول دخول تجريبي، فهو جاهز متى توفرت قاعدة البيانات.
      return {
        enabled: true,
        primaryReady: true,
        secondReady: demoAccountUsable(second),
        caseWorkerReady: demoAccountUsable(caseWorker),
      };
    } catch {
      return { enabled: true, primaryReady: false, secondReady: false, caseWorkerReady: false };
    }
  }),
  demoSignIn: publicProcedure
    .input(
      z.object({ slot: z.enum(["primary", "second", "case_worker"]).default("primary") }).optional()
    )
    .mutation(async ({ ctx, input }) => {
      if (!isDemoLoginEnabled())
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "الدخول التجريبي معطّل. يتاح في بيئة التطوير فقط وبعد تفعيله صراحة عبر ENABLE_DEMO_LOGIN=true.",
        });
      const slotName = input?.slot ?? "primary";
      const slot = demoSlots[slotName];
      const account = await guarded("demoSignIn", () =>
        slotName === "primary"
          ? findOrCreatePrimaryDemoAdmin()
          : drizzleAuthStore.findUserByOpenId(slot.openId)
      );
      if (!account) throw new TRPCError({ code: "NOT_FOUND", message: slot.missing });
      // حساب تجربة صار متقدمًا أو عُطّل لا يُفتح؛ ولا يُستبدل بأي حساب آخر. وأدواره تُعاد إلى أدوار خانته دائمًا.
      if (!demoAccountUsable(account))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `حساب التجربة (${slot.label}) لم يعد حساب موظف فعّالًا، فلن يُفتح.`,
        });
      await guarded("demoSignIn", () => ensureDemoRoles(account, slotName));
      // جلسة موظف عادية عبر خدمة الجلسات نفسها (12 ساعة، قابلة للإبطال من الخادم).
      await guarded("demoSignIn", () =>
        createSession({ user: account, kind: "staff", req: ctx.req, res: ctx.res })
      );
      return {
        success: true,
        message: `فُتحت جلسة تجربة بحساب ${slot.label}. هذا المسار يعمل في التطوير فقط.`,
      };
    }),
});
