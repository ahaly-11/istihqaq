/**
 * مركز الإشعارات على MySQL حقيقية («notifications»): لإشعارات المستخدم وحده، وmine مصفوفة كما هي، والصفحة بالمؤشر
 * وack يكتب deliveredAt مرة واحدة، والعدّاد وmarkAllRead.
 */
import { asc, eq, like } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { userNotifications } from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { notificationsRouter } from "./notifications";

function contextFor(id: number | null, roles: string[] = ["applicant"]): TrpcContext {
  return {
    user:
      id === null
        ? null
        : ({
            id,
            openId: `n-${id}`,
            name: "مستخدم",
            email: null,
            loginMethod: "test",
            role: roles.includes("applicant") ? "applicant" : "staff",
            roles,
            createdAt: new Date(),
            updatedAt: new Date(),
            lastSignedIn: new Date(),
          } as never),
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}

describe("مركز الإشعارات: الزائر مرفوض", () => {
  it("كل الإجراءات تتطلب تسجيل الدخول", async () => {
    const anonymous = notificationsRouter.createCaller(contextFor(null));
    await expect(anonymous.mine()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.page()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.unreadCount()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.markRead({ notificationId: 1 })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(anonymous.markAllRead()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.ack({ ids: [1] })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describeWithMysql("مركز الإشعارات على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });
  const insert = async (
    recipientUserId: number,
    count: number,
    createdAt = new Date("2026-10-01T09:00:00Z")
  ) => {
    // إدراج واحد متعدد الصفوف لا 50 إدراجًا متتابعًا: الأخير تجاوز مهلة الاختبار (5 ثوانٍ) على خادم مشغول في التشغيل الكامل للاختبارات.
    const tag = `test:${recipientUserId}:${Math.random().toString(36).slice(2)}:`;
    await database.db.insert(userNotifications).values(
      Array.from({ length: count }, (_, index) => ({
        recipientUserId,
        title: `إشعار ${index}`,
        body: "نص",
        kind: "application_submitted",
        audience: "applicant" as const,
        sentAt: createdAt,
        createdAt,
        dedupeKey: `${tag}${index}`,
        actionPath: "/my-applications",
      }))
    );
    const rows = await database.db
      .select({ id: userNotifications.id })
      .from(userNotifications)
      .where(like(userNotifications.dedupeKey, `${tag}%`))
      .orderBy(asc(userNotifications.id));
    return rows.map(row => row.id);
  };

  it("mine مصفوفة لإشعارات المستخدم وحده (حد 50) بلا dedupeKey، وmarkRead لا يمس إشعار غيره", async () => {
    const mine = await insert(seed.users.applicant, 52);
    const others = await insert(seed.users.otherApplicant, 2);
    const caller = notificationsRouter.createCaller(contextFor(seed.users.applicant));
    const list = await caller.mine();
    expect(Array.isArray(list)).toBe(true);
    expect(list).toHaveLength(50);
    expect(list.every(item => mine.includes(item.id))).toBe(true);
    expect(list[0]).not.toHaveProperty("dedupeKey");
    expect(list[0]).not.toHaveProperty("recipientUserId");
    await caller.markRead({ notificationId: others[0] });
    expect(
      (
        await database.db
          .select()
          .from(userNotifications)
          .where(eq(userNotifications.id, others[0]))
      )[0].readAt
    ).toBeNull();
    await caller.markRead({ notificationId: mine[0] });
    expect(
      (
        await database.db.select().from(userNotifications).where(eq(userNotifications.id, mine[0]))
      )[0].readAt
    ).toBeInstanceOf(Date);
  });

  it("page بالمؤشر (createdAt، id) وبتصفية الطلب، وunreadCount وmarkAllRead، وack يكتب deliveredAt مرة واحدة لما يملكه المستخدم", async () => {
    const ids = await insert(seed.users.applicant, 25);
    const foreign = await insert(seed.users.otherApplicant, 1);
    const caller = notificationsRouter.createCaller(contextFor(seed.users.applicant));
    const first = await caller.page({ limit: 20 });
    expect(first.items).toHaveLength(20);
    expect(first.items[0].id).toBe(Math.max(...ids));
    const second = await caller.page({ limit: 20, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map(item => item.id))).toEqual(new Set(ids));
    expect((await caller.page({ applicationId: 999 })).items).toEqual([]);
    await expect(caller.page({ cursor: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.page({ limit: 31 })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await caller.unreadCount()).toEqual({ count: 25 });
    expect(await caller.ack({ ids: [ids[0], ids[1], foreign[0]] })).toEqual({ acknowledged: 2 });
    expect(await caller.ack({ ids: [ids[0]] })).toEqual({ acknowledged: 0 });
    const foreignRow = (
      await database.db.select().from(userNotifications).where(eq(userNotifications.id, foreign[0]))
    )[0];
    expect(foreignRow.deliveredAt).toBeNull();
    expect(await caller.markAllRead()).toEqual({ success: true, updated: 25 });
    expect(await caller.unreadCount()).toEqual({ count: 0 });
    expect(
      await notificationsRouter.createCaller(contextFor(seed.users.otherApplicant)).unreadCount()
    ).toEqual({ count: 1 });
  });

  it("الموظف يرى إشعاراته فقط، ومدير النظام بلا إشعارات طلبات", async () => {
    await insert(seed.users.researcher, 2);
    expect(
      await notificationsRouter
        .createCaller(contextFor(seed.users.researcher, ["researcher"]))
        .unreadCount()
    ).toEqual({ count: 2 });
    expect(
      await notificationsRouter
        .createCaller(contextFor(seed.users.system_admin, ["system_admin"]))
        .mine()
    ).toEqual([]);
  });
});
