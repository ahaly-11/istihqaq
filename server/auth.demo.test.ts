import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import type { AuthStore } from "./auth/store";

// الدخول التجريبي يفتح جلسة موظف عادية (12 ساعة، قابلة للإبطال) لحساب مخصص يُنشأ عند الطلب (support-demo-admin-1)،
// ولا يفتح أبدًا حساب مسؤول حقيقيًا موجودًا في قاعدة البيانات.
const mocks = vi.hoisted(() => ({ store: null as AuthStore | null }));
vi.mock("./auth/store", async importOriginal => {
  const actual = await importOriginal<typeof import("./auth/store")>();
  return {
    ...actual,
    drizzleAuthStore: new Proxy(
      {},
      { get: (_target, prop) => (mocks.store as unknown as Record<string | symbol, unknown>)[prop] }
    ),
  };
});

import { appRouter } from "./routers";
import { sha256Hex } from "./auth/crypto";
import { createMemoryAuthStore } from "./auth/memoryStore";
import { primaryDemoAdmin } from "./auth/router";

function context(cookie: ReturnType<typeof vi.fn>): TrpcContext {
  return {
    user: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { cookie, clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}

describe("الدخول التجريبي", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalDemoFlag = process.env.ENABLE_DEMO_LOGIN;
  let memory: ReturnType<typeof createMemoryAuthStore>;

  beforeEach(() => {
    // مسؤول حقيقي (أنشأه أمر التجهيز) موجود قبل الدخول التجريبي: يجب ألا يُفتح بالدخول التجريبي أبدًا.
    // المسؤول الثاني بأدوار admin القديمة بعد الترحيل 0015؛ الدخول التجريبي يعيده إلى أدوار خانته (صاحب اعتماد فقط).
    memory = createMemoryAuthStore({
      users: [
        {
          id: 7,
          openId: "usr_real_admin",
          name: "مسؤول حقيقي",
          role: "staff",
          roles: ["system_admin"],
          email: "admin@example.org",
          passwordHash: "$2b$12$x",
        },
        {
          id: 22,
          openId: "support-demo-admin-2",
          name: "صاحب اعتماد ثانٍ (تجربة)",
          role: "staff",
          roles: ["system_admin", "policy_officer", "approval_authority", "committee_chair"],
        },
      ],
    });
    mocks.store = memory.store;
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    if (originalDemoFlag === undefined) delete process.env.ENABLE_DEMO_LOGIN;
    else process.env.ENABLE_DEMO_LOGIN = originalDemoFlag;
    vi.clearAllMocks();
  });

  const enableDemo = () => {
    process.env.NODE_ENV = "development";
    process.env.ENABLE_DEMO_LOGIN = "true";
  };
  const sessionOf = (cookie: ReturnType<typeof vi.fn>) =>
    memory.sessions.get(sha256Hex(cookie.mock.calls[0][1] as string));

  it("ينشئ حساب التجربة المخصص عند الطلب ويفتح له جلسة موظف عادية، ولا يفتح المسؤول الحقيقي", async () => {
    enableDemo();
    const cookie = vi.fn();
    await expect(appRouter.createCaller(context(cookie)).auth.demoSignIn()).resolves.toMatchObject({
      success: true,
    });
    expect(cookie).toHaveBeenCalledWith(
      "app_session_id",
      expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      { httpOnly: true, path: "/", sameSite: "lax", secure: true, maxAge: 12 * 60 * 60 * 1000 }
    );
    const demoAdmin = Array.from(memory.users.values()).find(
      user => user.openId === primaryDemoAdmin.openId
    )!;
    expect(demoAdmin).toMatchObject({
      openId: "support-demo-admin-1",
      role: "staff",
      loginMethod: "internal_demo",
      passwordHash: null,
    });
    expect(memory.roles.get(demoAdmin.id)).toEqual([
      "committee_chair",
      "approval_authority",
      "policy_officer",
      "system_admin",
    ]);
    expect(sessionOf(cookie)).toMatchObject({
      userId: demoAdmin.id,
      kind: "staff",
      revokedAt: null,
    });
    expect(Array.from(memory.sessions.values()).some(session => session.userId === 7)).toBe(false);
    const again = vi.fn();
    await appRouter.createCaller(context(again)).auth.demoSignIn({ slot: "primary" });
    expect(
      Array.from(memory.users.values()).filter(user => user.openId === primaryDemoAdmin.openId)
    ).toHaveLength(1);
  });

  it("يرفض حساب تجربة صار متقدمًا أو عُطّل بدل فتحه أو استبداله بحساب آخر", async () => {
    enableDemo();
    memory.addUser({ id: 30, openId: primaryDemoAdmin.openId, role: "applicant" });
    await expect(appRouter.createCaller(context(vi.fn())).auth.demoSignIn()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    memory.users.get(22)!.disabledAt = new Date();
    await expect(
      appRouter.createCaller(context(vi.fn())).auth.demoSignIn({ slot: "second" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض فتح جلسة التجربة خارج بيئة التطوير حتى مع العلم، ولا ينشئ حسابًا", async () => {
    process.env.NODE_ENV = "production";
    process.env.ENABLE_DEMO_LOGIN = "true";
    await expect(appRouter.createCaller(context(vi.fn())).auth.demoSignIn()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(memory.users.size).toBe(2);
    expect(memory.sessions.size).toBe(0);
  });

  it("يرفض فتح جلسة التجربة في التطوير عند غياب ENABLE_DEMO_LOGIN", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.ENABLE_DEMO_LOGIN;
    const cookie = vi.fn();
    await expect(appRouter.createCaller(context(cookie)).auth.demoSignIn()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(cookie).not.toHaveBeenCalled();
    expect(memory.users.size).toBe(2);
  });

  it("تعرض حالة الدخول التجريبي حقل enabled حسب التفعيل وجاهزية الحسابات المخصصة", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.ENABLE_DEMO_LOGIN;
    await expect(appRouter.createCaller(context(vi.fn())).auth.demoOptions()).resolves.toEqual({
      enabled: false,
      primaryReady: false,
      secondReady: false,
      caseWorkerReady: false,
    });
    process.env.ENABLE_DEMO_LOGIN = "true";
    await expect(appRouter.createCaller(context(vi.fn())).auth.demoOptions()).resolves.toEqual({
      enabled: true,
      primaryReady: true,
      secondReady: true,
      caseWorkerReady: false,
    });
  });

  it("يفتح جلسة المسؤول الثاني عند اختياره صراحة بعد تهيئته، ويرفض دارس الحالة قبل تجهيزه", async () => {
    enableDemo();
    const cookie = vi.fn();
    await expect(
      appRouter.createCaller(context(cookie)).auth.demoSignIn({ slot: "second" })
    ).resolves.toMatchObject({ success: true });
    expect(sessionOf(cookie)).toMatchObject({ userId: 22, kind: "staff" });
    // المسؤول الثاني صاحب اعتماد فقط، فيمكن تجربة الاعتماد الثاني وإعادة الفتح بشخص غير صاحب القرار.
    expect(memory.roles.get(22)).toEqual(["approval_authority"]);
    await expect(
      appRouter.createCaller(context(vi.fn())).auth.demoSignIn({ slot: "case_worker" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    memory.addUser({ id: 23, openId: "support-demo-case-worker-1", role: "staff" });
    const caseWorkerCookie = vi.fn();
    await expect(
      appRouter.createCaller(context(caseWorkerCookie)).auth.demoSignIn({ slot: "case_worker" })
    ).resolves.toMatchObject({ success: true });
    expect(memory.roles.get(23)).toEqual(["researcher"]);
    expect(sessionOf(caseWorkerCookie)).toMatchObject({ userId: 23, kind: "staff" });
  });
});
