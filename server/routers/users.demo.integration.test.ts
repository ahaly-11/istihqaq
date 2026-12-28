import { afterEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";

const mocks = vi.hoisted(() => ({ select: vi.fn(), transaction: vi.fn(), update: vi.fn() }));
const sessions = vi.hoisted(() => ({ revokeAllUserSessions: vi.fn() }));
const roleStore = vi.hoisted(() => ({
  replaceUserRoles: vi.fn(),
  listUserRoles: vi.fn(),
  listRolesForUsers: vi.fn(),
}));
vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks), ...roleStore }));
vi.mock("../auth/sessions", () => sessions);
import { usersRouter } from "./users";

function context(roles: Role[] = ["system_admin"]): TrpcContext {
  return {
    user: {
      id: 1,
      openId: "primary-admin",
      name: "المسؤول الأول",
      email: "admin@test.local",
      loginMethod: "test",
      role: roles.includes("applicant") ? "applicant" : "staff",
      roles,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}
const rowSelect = (rows: unknown[]) => ({
  from: () => ({ where: () => ({ limit: vi.fn().mockResolvedValue(rows) }) }),
});

describe("تجهيز صاحب الاعتماد الثاني (تجربة)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    vi.clearAllMocks();
  });

  it("ينشئ حساب تجربة لصاحب اعتماد ثانٍ مرة واحدة كحساب موظف بدوره فقط ويسجل حدث حوكمة بلا بيانات مالية", async () => {
    process.env.NODE_ENV = "development";
    mocks.select.mockImplementationOnce(() => rowSelect([]));
    const values = vi
      .fn()
      .mockResolvedValueOnce([{ insertId: 22 }])
      .mockResolvedValueOnce(undefined);
    const tx = { insert: vi.fn(() => ({ values })) };
    mocks.transaction.mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
    );
    await expect(
      usersRouter.createCaller(context()).createSecondDemoAdmin()
    ).resolves.toMatchObject({ success: true, created: true, userId: 22 });
    expect(values.mock.calls[0][0]).toMatchObject({
      openId: "support-demo-admin-2",
      role: "staff",
      loginMethod: "internal_demo",
    });
    // يُكتب الدور عند الإنشاء داخل المعاملة نفسها، فلا يبقى حساب موظف بلا أدوار (يُرفض دخوله).
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(tx, 22, ["approval_authority"], 1);
    expect(values.mock.calls[1][0]).toMatchObject({
      eventType: "demo_admin_second_created",
      entityType: "demo_admin",
      metadata: { demoSlot: "second" },
    });
    expect(JSON.stringify(values.mock.calls[1][0])).not.toMatch(
      /bankAccount|paymentId|transferId|disbursementId/i
    );
  });

  it("لا ينشئ حسابًا مكررًا إذا كان صاحب الاعتماد الثاني (تجربة) موجودًا", async () => {
    process.env.NODE_ENV = "development";
    mocks.select.mockImplementationOnce(() =>
      rowSelect([{ id: 22, name: "صاحب اعتماد ثانٍ (تجربة)" }])
    );
    await expect(
      usersRouter.createCaller(context()).createSecondDemoAdmin()
    ).resolves.toMatchObject({ success: true, created: false, userId: 22 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("يحظر تجهيز حساب التجربة خارج بيئة التطوير", async () => {
    process.env.NODE_ENV = "production";
    await expect(usersRouter.createCaller(context()).createSecondDemoAdmin()).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("تغيير الأدوار عبر setRoles وحده، ولا إجراء يكتب دورًا في نوع الحساب", () => {
    expect("setRole" in usersRouter._def.procedures).toBe(false);
    expect("setRoles" in usersRouter._def.procedures).toBe(true);
  });

  it("تجهيز حسابات التجربة وحالتها لمن يحمل demo.manage فقط (مدير النظام)", async () => {
    process.env.NODE_ENV = "development";
    for (const roles of [
      ["policy_officer"],
      ["approval_authority"],
      ["committee_chair"],
      ["researcher"],
      ["auditor"],
      ["applicant"],
    ] as Role[][]) {
      const caller = usersRouter.createCaller(context(roles));
      await expect(caller.createSecondDemoAdmin()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.createDemoCaseWorker()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.demoSecondStatus()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.demoCaseWorkerStatus()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(mocks.select).not.toHaveBeenCalled();
    mocks.select.mockImplementationOnce(() =>
      rowSelect([{ id: 22, name: "صاحب اعتماد (تجربة)", createdAt: new Date(0) }])
    );
    await expect(usersRouter.createCaller(context()).demoSecondStatus()).resolves.toMatchObject({
      isReady: true,
    });
  });

  it("ينشئ حساب تجربة لباحث بدور الباحث فقط ويسجل حدثًا غير مالي", async () => {
    process.env.NODE_ENV = "development";
    mocks.select.mockImplementationOnce(() => rowSelect([]));
    const values = vi
      .fn()
      .mockResolvedValueOnce([{ insertId: 31 }])
      .mockResolvedValueOnce(undefined);
    const tx = { insert: vi.fn(() => ({ values })) };
    mocks.transaction.mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
    );
    await expect(usersRouter.createCaller(context()).createDemoCaseWorker()).resolves.toMatchObject(
      { success: true, created: true, userId: 31 }
    );
    expect(values.mock.calls[0][0]).toMatchObject({
      openId: "support-demo-case-worker-1",
      role: "staff",
      loginMethod: "internal_demo",
    });
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(tx, 31, ["researcher"], 1);
    expect(values.mock.calls[1][0]).toMatchObject({
      eventType: "demo_case_worker_created",
      entityType: "demo_case_worker",
      metadata: { demoSlot: "case_worker" },
    });
    expect(JSON.stringify(values.mock.calls[1][0])).not.toMatch(
      /bankAccount|paymentId|transferId|disbursementId/i
    );
  });
});
