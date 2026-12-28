/**
 * نقل استدعاءات منفّذ بناء البرامج (scripts/samples/buildSamplePrograms.ts) داخل العملية نفسها: يستدعي إجراءات appRouter الحقيقية بسياق مستخدم
 * حقيقي من القاعدة، فتسري الصلاحيات وفصل الواجبات والتدقيق كما في الطلب الحقيقي. لا يُختلق مستخدم: يُقرأ بالبريد ودوره من user_roles.
 * منفصل عن buildSamplePrograms.ts كي لا يحمّل seed-local جذر الخادم كله (يُستورد ديناميكيًا من سطر الأوامر وحده).
 */
import { and, eq } from "drizzle-orm";
import type { Role } from "../../shared/permissions";
import { userRoles, users } from "../../drizzle/schema";
import type { SessionUser } from "../../server/auth/sessions";
import type { TrpcContext } from "../../server/_core/context";
import { appRouter } from "../../server/routers";
import type { getDb } from "../../server/db";
import { SampleBuildRefusal, type SampleActor, type SampleTransport } from "./buildSamplePrograms";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** سياق خادم بمستخدم، بلا طلب HTTP (الإجراءات المستعملة لا تقرأ req ولا res). */
export const contextOf = (user: SessionUser): TrpcContext => ({
  user,
  req: { protocol: "https", headers: {} } as unknown as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

/** حساب موظف موجود وغير معطّل ويحمل الدور المطلوب؛ وإلا رفض عربي يسمّي ما ينقص (لا حساب يُختلق). */
export async function loadSessionUser(db: Db, email: string, role: Role): Promise<SessionUser> {
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const row = rows[0];
  if (!row)
    throw new SampleBuildRefusal(
      `لا حساب بالبريد ${email} في القاعدة المحلية. أنشئ الحسابات (بذور التجربة المحلية) أو مرر بريدًا آخر.`
    );
  if (row.disabledAt) throw new SampleBuildRefusal(`حساب ${email} معطّل.`);
  const roles = (
    await db
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(and(eq(userRoles.userId, row.id)))
  ).map(item => item.role as Role);
  if (!roles.includes(role))
    throw new SampleBuildRefusal(`حساب ${email} لا يحمل دور ${role} المطلوب لهذه الخطوة.`);
  return {
    id: row.id,
    openId: row.openId,
    name: row.name,
    email: row.email,
    phone: row.phone ?? null,
    loginMethod: row.loginMethod,
    role: row.role,
    roles,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastSignedIn: row.lastSignedIn,
  };
}

/** ينقل: المحرر يكتب، والناشر ينشر؛ مسار «router.procedure» يُنادى على مستدعي appRouter بسياق صاحبه. */
export function buildInProcessTransport(
  editor: SessionUser,
  publisher: SessionUser
): SampleTransport {
  const callers: Record<
    SampleActor,
    Record<string, Record<string, (input?: unknown) => Promise<unknown>>>
  > = {
    editor: appRouter.createCaller(contextOf(editor)) as never,
    publisher: appRouter.createCaller(contextOf(publisher)) as never,
  };
  return {
    call: async (actor, _kind, path, input) => {
      const [routerName, procedure] = path.split(".");
      const target = callers[actor][routerName]?.[procedure];
      if (typeof target !== "function") throw new Error(`إجراء غير معروف: ${path}`);
      return target(input);
    },
  };
}

/** يغلق مجمع اتصالات drizzle ليخرج الأمر فورًا. */
export async function closeDatabase(db: Db): Promise<void> {
  const pool = (db as unknown as { $client?: { end?: (callback: () => void) => unknown } }).$client;
  if (pool?.end)
    await new Promise<void>(resolve => {
      try {
        pool.end!(() => resolve());
      } catch {
        resolve();
      }
    });
}
