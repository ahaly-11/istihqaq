import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";

const mocks = vi.hoisted(() => ({ select: vi.fn(), insert: vi.fn(), transaction: vi.fn() }));
const roleStore = vi.hoisted(() => ({
  replaceUserRoles: vi.fn(),
  listUserRoles: vi.fn(),
  listRolesForUsers: vi.fn(),
}));
const sessions = vi.hoisted(() => ({ revokeAllUserSessions: vi.fn() }));
const provisioning = vi.hoisted(() => ({ provisionStaffUser: vi.fn() }));
vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks), ...roleStore }));
vi.mock("../auth/sessions", () => sessions);
vi.mock("../auth/staffAccounts", async importOriginal => ({
  ...(await importOriginal<typeof import("../auth/staffAccounts")>()),
  ...provisioning,
}));
vi.mock("../auth/password", async importOriginal => ({
  ...(await importOriginal<typeof import("../auth/password")>()),
  hashPassword: vi.fn(async (password: string) => `hash:${password}`),
}));

import { ProvisionError, STAFF_EMAIL_TAKEN_MESSAGE } from "../auth/staffAccounts";
import { SELF_ROLES_KEEP_ADMIN_MESSAGE } from "../domain/separationOfDuties";
import { SELF_CREDENTIALS_RESET_MESSAGE, usersRouter } from "./users";

function contextFor(roles: Role[], id = 1): TrpcContext {
  return {
    user: {
      id,
      openId: `user-${id}`,
      name: "مدير النظام",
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
const admin = () => usersRouter.createCaller(contextFor(["system_admin"], 1));

/** سلسلة استعلام drizzle وهمية: كل دالة تعيدها نفسها، وانتظارها يعطي الصفوف. */
function chain(rows: unknown[]) {
  const proxy: unknown = new Proxy(() => undefined, {
    get: (_target, key) =>
      key === "then"
        ? (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
            Promise.resolve(rows).then(resolve, reject)
        : () => proxy,
  });
  return proxy;
}

type Target = {
  id: number;
  kind: "staff" | "applicant";
  email: string | null;
  disabledAt: Date | null;
  totpResetByAdminAt?: Date | null;
  totpEnabledAt?: Date | null;
};
const staffTarget = (id = 5, extra: Partial<Target> = {}): Target => ({
  id,
  kind: "staff",
  email: `staff${id}@test.local`,
  disabledAt: null,
  ...extra,
});

/**
 * معاملة وهمية: أول select يقفل الحساب المستهدف، والثاني يقفل مديري النظام النشطين (أو جلسات الهدف في إعادة التهيئة)، ثم more بالترتيب
 * (المستقل المتاح، ومستلمو الإشعار...)، وما بعدها فارغ. insert يعيد معرّفًا، ويقبل.ignore للإشعارات.
 */
function transactionWith(
  target: Target | null,
  activeAdminIds: number[] = [],
  more: unknown[][] = []
) {
  const values = vi.fn().mockResolvedValue([{ insertId: 99 }]);
  const where = vi.fn().mockResolvedValue([{ affectedRows: 1 }]);
  const set = vi.fn(() => ({ where }));
  const select = vi
    .fn()
    .mockReturnValue(chain([]))
    .mockReturnValueOnce(chain(target ? [target] : []))
    .mockReturnValueOnce(chain(activeAdminIds.map(id => ({ id }))));
  for (const rows of more) select.mockReturnValueOnce(chain(rows));
  const tx = {
    select,
    selectDistinct: select,
    insert: vi.fn(() => ({ values, ignore: () => ({ values }) })),
    update: vi.fn(() => ({ set })),
  };
  let rolledBack = false;
  mocks.transaction.mockImplementation(
    async (callback: (transaction: typeof tx) => Promise<unknown>) => {
      try {
        return await callback(tx);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    }
  );
  return { tx, values, set, rolledBack: () => rolledBack };
}

const NON_ADMIN_ROLES: Role[][] = [
  ["policy_officer"],
  ["approval_authority"],
  ["committee_chair"],
  ["committee_member"],
  ["researcher"],
  ["finance"],
  ["auditor"],
  ["proxy_applicant"],
  ["applicant"],
];

beforeEach(() => {
  vi.clearAllMocks();
  sessions.revokeAllUserSessions.mockResolvedValue(2);
  roleStore.listUserRoles.mockResolvedValue(["researcher"]);
  roleStore.replaceUserRoles.mockResolvedValue(undefined);
});

describe("إدارة المستخدمين: الصلاحية لمدير النظام وحده", () => {
  it("يرفض كل إجراءات إدارة الحسابات لغير مدير النظام، ولا يلمس قاعدة البيانات", async () => {
    for (const roles of NON_ADMIN_ROLES) {
      const caller = usersRouter.createCaller(contextFor(roles, 7));
      await expect(caller.list()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: FORBIDDEN_PERMISSION_MESSAGE,
      });
      await expect(
        caller.createStaff({ email: "new@test.local", name: "موظف جديد", roles: ["researcher"] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.setRoles({ userId: 5, roles: ["researcher"] })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller.setDisabled({ userId: 5, disabled: true })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller.resetCredentials({ userId: 5, resetTotp: true })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(provisioning.provisionStaffUser).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });
});

describe("قائمة المستخدمين", () => {
  it("تعرض الموظفين بأدوارهم ونوع الحساب والتعطيل وآخر دخول، ولا تقرأ أي سر", async () => {
    const rows = [
      {
        id: 1,
        name: "مدير",
        email: "a@test.local",
        kind: "staff",
        createdAt: new Date(0),
        lastSignedIn: new Date(1),
        disabledAt: null,
        mustChangePassword: 0,
        totpEnabledAt: new Date(2),
      },
      {
        id: 5,
        name: "باحث",
        email: "r@test.local",
        kind: "staff",
        createdAt: new Date(0),
        lastSignedIn: new Date(1),
        disabledAt: new Date(3),
        mustChangePassword: 1,
        totpEnabledAt: null,
        totpResetByAdminAt: new Date(4),
      },
    ];
    mocks.select.mockReturnValue(chain(rows));
    roleStore.listRolesForUsers.mockResolvedValue(
      new Map([
        [1, ["system_admin"]],
        [5, ["researcher"]],
      ])
    );
    const result = await admin().list();
    expect(result).toEqual([
      expect.objectContaining({
        id: 1,
        kind: "staff",
        roles: ["system_admin"],
        disabled: false,
        mustChangePassword: false,
        totpEnrolled: true,
        totpResetByAdmin: false,
        lastSignedIn: new Date(1),
      }),
      expect.objectContaining({
        id: 5,
        kind: "staff",
        roles: ["researcher"],
        disabled: true,
        mustChangePassword: true,
        totpEnrolled: false,
        totpResetByAdmin: true,
      }),
    ]);
    const columns = Object.keys(mocks.select.mock.calls[0][0]);
    for (const secret of [
      "passwordHash",
      "totpSecretEncrypted",
      "totpLastUsedStep",
      "failedLoginCount",
      "lockedUntil",
      "phone",
    ])
      expect(columns).not.toContain(secret);
    expect(JSON.stringify(result)).not.toMatch(/passwordHash|totpSecret/);
    expect(roleStore.listRolesForUsers).toHaveBeenCalledWith(mocks, [1, 5]);
  });

  it("لا يسرد حسابات المتقدمين (وجودها يكشف من طلب دعمًا، privacy-and-retention): القائمة مقيدة بالموظفين وkind غير staff مرفوضة", async () => {
    const where = vi.fn(() => chain([]));
    mocks.select.mockReturnValue({ from: () => ({ where }) });
    roleStore.listRolesForUsers.mockResolvedValue(new Map());
    await admin().list();
    expect(where).toHaveBeenCalledTimes(1);
    const filter = new MySqlDialect().sqlToQuery((where.mock.calls[0] as unknown as [SQL])[0]);
    expect(filter).toMatchObject({ sql: "`users`.`role` = ?", params: ["staff"] });
    for (const kind of ["applicant", "all"]) {
      await expect(admin().list({ kind } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
});

describe("إنشاء حساب موظف", () => {
  it("ينشئ الحساب بأدواره وكلمة مرور مؤقتة تعود مرة واحدة ويلزم تغييرها، ويسجل حدث تدقيق بلا كلمة المرور", async () => {
    mocks.select.mockReturnValue(chain([]));
    // حدث التدقيق وإشعار الدور الحساس في معاملة واحدة.
    const { values } = transactionWith(null);
    provisioning.provisionStaffUser.mockResolvedValue({
      action: "created",
      userId: 40,
      email: "new@test.local",
      roles: ["committee_chair", "researcher"],
      temporaryPassword: "ABCDE-FGHJK-LMNPQ-RSTUV",
      revokedSessions: 0,
      totpReset: true,
      disabled: false,
    });
    const result = await admin().createStaff({
      email: " New@Test.local ",
      name: "موظف جديد",
      roles: ["researcher", "committee_chair"],
    });
    expect(result).toMatchObject({
      success: true,
      userId: 40,
      roles: ["committee_chair", "researcher"],
      temporaryPassword: "ABCDE-FGHJK-LMNPQ-RSTUV",
      mustChangePassword: true,
    });
    expect(provisioning.provisionStaffUser).toHaveBeenCalledWith({
      email: "new@test.local",
      name: "موظف جديد",
      roles: ["researcher", "committee_chair"],
      grantedByUserId: 1,
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 1,
        eventType: "user_staff_created",
        entityType: "user",
        entityId: 40,
      })
    );
    expect(JSON.stringify(values.mock.calls[0][0])).not.toContain("ABCDE-FGHJK");
  });

  it("لا يعيد تعيين حساب قائم بالبريد نفسه (ذلك يتجاوز قيود الأدوار والتعطيل)", async () => {
    mocks.select.mockReturnValue(chain([{ id: 5 }]));
    await expect(
      admin().createStaff({ email: "staff5@test.local", name: "موظف", roles: ["researcher"] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(provisioning.provisionStaffUser).not.toHaveBeenCalled();
  });

  it("يرفض جمع المدقق مع دور آخر برسالة عربية", async () => {
    await expect(
      admin().createStaff({ email: "x@test.local", name: "مدقق", roles: ["auditor", "researcher"] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المدقق") });
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("يحول خطأ التجهيز إلى طلب غير صالح برسالته العربية", async () => {
    mocks.select.mockReturnValue(chain([]));
    provisioning.provisionStaffUser.mockRejectedValue(
      new ProvisionError("البريد الإلكتروني غير صالح.")
    );
    await expect(
      admin().createStaff({ email: "bad@", name: "موظف", roles: ["researcher"] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "البريد الإلكتروني غير صالح." });
  });

  it("إنشاء متزامن بالبريد نفسه بعد الفحص يرده الفهرس الفريد، فيصل CONFLICT برسالة الفحص نفسها", async () => {
    mocks.select.mockReturnValue(chain([]));
    provisioning.provisionStaffUser.mockRejectedValue(
      new ProvisionError(STAFF_EMAIL_TAKEN_MESSAGE)
    );
    await expect(
      admin().createStaff({ email: "race@test.local", name: "موظف", roles: ["researcher"] })
    ).rejects.toMatchObject({ code: "CONFLICT", message: STAFF_EMAIL_TAKEN_MESSAGE });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("تغيير أدوار الموظف (القاعدة 6)", () => {
  it("يستبدل الأدوار داخل معاملة ويسجل ما قبل وما بعد، ثم يبطل جلسات صاحبها", async () => {
    const { tx, values } = transactionWith(staffTarget(5), [1]);
    await expect(
      admin().setRoles({ userId: 5, roles: ["committee_chair", "researcher"] })
    ).resolves.toEqual({
      success: true,
      before: ["researcher"],
      roles: ["researcher", "committee_chair"],
      revokedSessions: 2,
    });
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(
      tx,
      5,
      ["researcher", "committee_chair"],
      1
    );
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 1,
        eventType: "user_roles_changed",
        entityId: 5,
        metadata: { before: ["researcher"], after: ["researcher", "committee_chair"] },
      })
    );
    expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(5);
  });

  it("لا يغير مدير النظام أدوار حسابه ما دام يوجد مدير نظام آخر نشط مسجَّل، والرسالة تسمّي الدور المتاح (admin_self_roles احتياطي)", async () => {
    const { values, rolledBack } = transactionWith(
      staffTarget(1),
      [1, 2],
      [[{ id: 2, role: "system_admin" }]]
    );
    roleStore.listUserRoles.mockResolvedValue(["system_admin"]);
    await expect(
      admin().setRoles({ userId: 1, roles: ["system_admin", "policy_officer"] })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/لا يجوز لمدير النظام تغيير أدوار حسابه.*«مدير النظام»/),
    });
    expect(values).not.toHaveBeenCalled();
    expect(rolledBack()).toBe(true);
    expect(roleStore.replaceUserRoles).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("لا يزيل المدير دور مدير النظام عن حسابه أبدًا (شق صلب قبل أي قراءة)", async () => {
    await expect(admin().setRoles({ userId: 1, roles: ["policy_officer"] })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: SELF_ROLES_KEEP_ADMIN_MESSAGE,
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("مدير نظام وحيد يضيف لحسابه دورًا مع بقاء مدير النظام: يُقبل ويُسجَّل الاستثناء وsensitive_role_granted دائمًا للنفس", async () => {
    const { values } = transactionWith(
      staffTarget(1),
      [1],
      [[], [{ id: 30 }], [{ id: 30 }, { id: 31 }]]
    );
    roleStore.listUserRoles.mockResolvedValue(["system_admin"]);
    await expect(
      admin().setRoles({ userId: 1, roles: ["system_admin", "policy_officer"] })
    ).resolves.toMatchObject({ success: true, roles: ["policy_officer", "system_admin"] });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "user_roles_changed",
        entityId: 1,
        metadata: {
          before: ["system_admin"],
          after: ["policy_officer", "system_admin"],
          selfChange: true,
          sodException: ["admin_self_roles"],
        },
      })
    );
    const audit = values.mock.calls
      .map(call => call[0])
      .find(row => !Array.isArray(row) && row.eventType === "sod_exception_used");
    expect(audit).toMatchObject({
      actorUserId: 1,
      entityType: "user",
      entityId: 1,
      metadata: { keys: ["admin_self_roles"] },
    });
    expect(audit.message).not.toMatch(/[A-Za-z]/);
    const notes = values.mock.calls
      .map(call => call[0])
      .filter(Array.isArray)
      .flat() as Array<{ kind: string; recipientUserId: number; applicationId: number | null }>;
    expect(
      notes.filter(note => note.kind === "sensitive_role_granted").map(note => note.recipientUserId)
    ).toEqual([30]);
    expect(
      notes.filter(note => note.kind === "sod_exception_used").map(note => note.recipientUserId)
    ).toEqual([30, 31]);
    expect(notes.every(note => note.applicationId === null)).toBe(true);
  });

  it("لا يزيل دور آخر مدير نظام نشط، ولا يبطل جلساته", async () => {
    const { rolledBack } = transactionWith(staffTarget(5), [5]);
    roleStore.listUserRoles.mockResolvedValue(["system_admin"]);
    await expect(admin().setRoles({ userId: 5, roles: ["researcher"] })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("آخر مدير نظام"),
    });
    expect(rolledBack()).toBe(true);
    expect(roleStore.replaceUserRoles).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("يجوز إزالة دور مدير النظام من أحد مديرين نشطين", async () => {
    const { tx } = transactionWith(staffTarget(5), [1, 5]);
    await expect(admin().setRoles({ userId: 5, roles: ["policy_officer"] })).resolves.toMatchObject(
      { success: true, roles: ["policy_officer"] }
    );
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(tx, 5, ["policy_officer"], 1);
  });

  it("يرفض مجموعة أدوار غير صالحة: مدقق مع غيره، أو دور المتقدم، أو مجموعة فارغة", async () => {
    await expect(
      admin().setRoles({ userId: 5, roles: ["auditor", "finance"] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المدقق") });
    await expect(admin().setRoles({ userId: 5, roles: ["applicant"] })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("الموظفين فقط"),
    });
    await expect(admin().setRoles({ userId: 5, roles: [] })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("دورًا واحدًا"),
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("لا يمنح أدوارًا لحساب متقدم، ويعيد غير موجود لحساب مجهول", async () => {
    transactionWith(staffTarget(9, { kind: "applicant", email: null }));
    await expect(admin().setRoles({ userId: 9, roles: ["researcher"] })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("حساب متقدم"),
    });
    transactionWith(null);
    await expect(admin().setRoles({ userId: 99, roles: ["researcher"] })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(roleStore.replaceUserRoles).not.toHaveBeenCalled();
  });
});

describe("sensitive-role-grants: إشعار منح دور حساس (sensitive_role_granted)", () => {
  const sensitiveNotes = (values: ReturnType<typeof vi.fn>) =>
    (
      values.mock.calls
        .map(call => call[0])
        .filter(Array.isArray)
        .flat() as Array<{
        kind: string;
        recipientUserId: number;
        dedupeKey: string;
        applicationId: number | null;
      }>
    ).filter(note => note.kind === "sensitive_role_granted");

  it("منح المالية لحساب يُشعر أصحاب الاعتماد والمدقق عدا الفاعل والمستهدف، بمفتاح يحمل صف التدقيق", async () => {
    const { values } = transactionWith(staffTarget(5), [1], [[{ id: 20 }, { id: 1 }, { id: 5 }]]);
    await expect(admin().setRoles({ userId: 5, roles: ["finance"] })).resolves.toMatchObject({
      success: true,
    });
    expect(
      sensitiveNotes(values).map(note => [note.recipientUserId, note.dedupeKey, note.applicationId])
    ).toEqual([[20, "role:99:20", null]]);
  });

  it("منح الباحث يُشعر أيضًا (الحساسية من المصفوفة لا من قائمة ثابتة)، وخفض الأدوار إلى مدخل بالنيابة لا يُشعر", async () => {
    roleStore.listUserRoles.mockResolvedValue(["proxy_applicant"]);
    const up = transactionWith(staffTarget(5), [1], [[{ id: 20 }]]);
    await admin().setRoles({ userId: 5, roles: ["researcher"] });
    expect(sensitiveNotes(up.values).map(note => note.recipientUserId)).toEqual([20]);
    roleStore.listUserRoles.mockResolvedValue(["researcher"]);
    const down = transactionWith(staffTarget(5), [1], [[{ id: 20 }]]);
    await admin().setRoles({ userId: 5, roles: ["proxy_applicant"] });
    expect(sensitiveNotes(down.values)).toEqual([]);
  });

  it("إنشاء حساب بدور حساس يُشعر في معاملة حدث الإنشاء", async () => {
    mocks.select.mockReturnValue(chain([]));
    // معاملة الإنشاء لا تقفل هدفًا: أول select فيها مستلمو الإشعار.
    const { values } = transactionWith({ id: 20 } as unknown as Target);
    provisioning.provisionStaffUser.mockResolvedValue({
      action: "created",
      userId: 41,
      email: "fin@test.local",
      roles: ["finance"],
      temporaryPassword: "ABCDE-FGHJK-LMNPQ-RSTUV",
      revokedSessions: 0,
      totpReset: true,
      disabled: false,
    });
    await admin().createStaff({ email: "fin@test.local", name: "موظف مالية", roles: ["finance"] });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "user_staff_created", entityId: 41 })
    );
    expect(sensitiveNotes(values).map(note => note.recipientUserId)).toEqual([20]);
  });
});

describe("تعطيل الحساب وتفعيله (القاعدة 6)", () => {
  it("يعطل الحساب ويسجل الحدث ويبطل كل جلساته فورًا", async () => {
    const { set, values } = transactionWith(staffTarget(5), [1]);
    await expect(admin().setDisabled({ userId: 5, disabled: true })).resolves.toEqual({
      success: true,
      changed: true,
      disabled: true,
      revokedSessions: 2,
    });
    expect(set).toHaveBeenCalledWith({ disabledAt: expect.any(Date) });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "user_disabled", entityId: 5 })
    );
    expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(5);
  });

  it("لا يعطل مدير النظام حسابه، ولا يعطل آخر مدير نظام نشط", async () => {
    await expect(admin().setDisabled({ userId: 1, disabled: true })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("تعطيله"),
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    const { set } = transactionWith(staffTarget(5), [5]);
    await expect(admin().setDisabled({ userId: 5, disabled: true })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("آخر مدير نظام"),
    });
    expect(set).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("إعادة التفعيل تمسح التعطيل دون فحص المديرين، والطلب المكرر لا يغير شيئًا", async () => {
    const enabled = transactionWith(staffTarget(5, { disabledAt: new Date(0) }));
    await expect(admin().setDisabled({ userId: 5, disabled: false })).resolves.toEqual({
      success: true,
      changed: true,
      disabled: false,
      revokedSessions: 0,
    });
    expect(enabled.set).toHaveBeenCalledWith({ disabledAt: null });
    expect(enabled.values).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "user_enabled" })
    );
    expect(enabled.tx.select).toHaveBeenCalledTimes(1);
    const again = transactionWith(staffTarget(5));
    await expect(admin().setDisabled({ userId: 5, disabled: false })).resolves.toMatchObject({
      changed: false,
    });
    expect(again.set).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });
});

describe("إعادة تهيئة بيانات الدخول", () => {
  it("يضع كلمة مرور مؤقتة جديدة يلزم تغييرها ويعيد تسجيل TOTP عند طلبه ويبطل الجلسات (حساب مدخل بالنيابة)", async () => {
    roleStore.listUserRoles.mockResolvedValue(["proxy_applicant"]);
    const { set, values } = transactionWith(staffTarget(5));
    const result = await admin().resetCredentials({ userId: 5, resetTotp: true });
    expect(result).toMatchObject({
      success: true,
      mustChangePassword: true,
      totpReset: true,
      revokedSessions: 2,
    });
    expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        passwordHash: `hash:${result.temporaryPassword}`,
        mustChangePassword: 1,
        failedLoginCount: 0,
        lockedUntil: null,
        totpSecretEncrypted: null,
        totpEnabledAt: null,
        totpLastUsedStep: null,
        totpResetByAdminAt: expect.any(Date),
      })
    );
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "user_credentials_reset",
        entityId: 5,
        metadata: { totpReset: true },
      })
    );
    expect(JSON.stringify(values.mock.calls[0][0])).not.toContain(result.temporaryPassword);
    expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(5);
  });

  it("لا يحصل مدير نظام وحده على بيانات دخول صالحة لحساب ذي صلاحيات: إعادة TOTP مرفوضة ولا يُكتب شيء ولا تعود كلمة مرور", async () => {
    for (const roles of [
      ["approval_authority"],
      ["committee_chair"],
      ["system_admin"],
      ["auditor"],
      ["researcher"],
      ["committee_member"],
      ["finance"],
      ["policy_officer"],
      ["proxy_applicant", "researcher"],
    ]) {
      roleStore.listUserRoles.mockResolvedValue(roles);
      const { set, values, rolledBack } = transactionWith(staffTarget(5));
      const error = await admin()
        .resetCredentials({ userId: 5, resetTotp: true })
        .then(
          () => null,
          (failure: unknown) => failure as { code?: string; message?: string }
        );
      expect([roles.join("+"), error?.code]).toEqual([roles.join("+"), "FORBIDDEN"]);
      expect(error?.message).toContain("create-staff-user");
      expect(set).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(rolledBack()).toBe(true);
    }
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("إعادة كلمة المرور وحدها تبقى متاحة لحساب ذي صلاحيات سجّل تطبيق المصادقة، لأن التطبيق المسجل يبقى شرطًا للدخول", async () => {
    roleStore.listUserRoles.mockResolvedValue(["approval_authority"]);
    const { set } = transactionWith(staffTarget(5, { totpEnabledAt: new Date() }));
    await expect(admin().resetCredentials({ userId: 5, resetTotp: false })).resolves.toMatchObject({
      success: true,
      totpReset: false,
    });
    expect((set.mock.calls[0] as unknown as [Record<string, unknown>])[0]).not.toHaveProperty(
      "totpEnabledAt"
    );
  });

  it("يبقي تسجيل TOTP إن لم يُطلب إعادته", async () => {
    const { set } = transactionWith(staffTarget(5, { totpEnabledAt: new Date() }));
    await admin().resetCredentials({ userId: 5, resetTotp: false });
    const patch = (set.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(patch).not.toHaveProperty("totpSecretEncrypted");
    expect(patch).not.toHaveProperty("totpResetByAdminAt");
    expect(patch).toMatchObject({ mustChangePassword: 1 });
  });

  it("الحساب الذي لم يسجّل تطبيق المصادقة بعد: إعادة كلمة مروره وحدها تعامل كإعادة TOTP (لا يستلم مدير وحيد هوية ذات صلاحيات)", async () => {
    for (const roles of [
      ["approval_authority"],
      ["committee_chair"],
      ["researcher"],
      ["auditor"],
    ]) {
      roleStore.listUserRoles.mockResolvedValue(roles);
      const { set, values, rolledBack } = transactionWith(staffTarget(5, { totpEnabledAt: null }));
      const error = await admin()
        .resetCredentials({ userId: 5, resetTotp: false })
        .then(
          () => null,
          (failure: unknown) => failure as { code?: string }
        );
      expect([roles.join("+"), error?.code]).toEqual([roles.join("+"), "FORBIDDEN"]);
      expect(set).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(rolledBack()).toBe(true);
    }
    roleStore.listUserRoles.mockResolvedValue(["proxy_applicant"]);
    const proxy = transactionWith(staffTarget(6, { totpEnabledAt: null }));
    await expect(admin().resetCredentials({ userId: 6, resetTotp: false })).resolves.toMatchObject({
      success: true,
      totpReset: true,
    });
    expect((proxy.set.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({
      totpResetByAdminAt: expect.any(Date),
    });
  });

  const CREATED_BY_ACTOR = [{ eventType: "user_staff_created", actorUserId: 1 }];

  it("admin_unenrolled_credential_reset: حساب صاحب اعتماد جديد لم يُستعمل قط وكل أدواره منحها الفاعل يُعاد بلا علامة إعادة المدير، ويُسجَّل الاستثناء", async () => {
    roleStore.listUserRoles.mockResolvedValue(["approval_authority"]);
    // الترتيب: الهدف، ثم جلساته (لا جلسة)، ثم مانحو أدواره (الفاعل وحده)، ثم سجل إنشائه (أنشأه الفاعل ولم يتغير)، ثم مستلمو الإشعار.
    const { set, values } = transactionWith(
      staffTarget(5, { totpEnabledAt: null, totpResetByAdminAt: null }),
      [],
      [[{ grantedByUserId: 1 }], CREATED_BY_ACTOR, [{ id: 30 }]]
    );
    await expect(admin().resetCredentials({ userId: 5, resetTotp: false })).resolves.toMatchObject({
      success: true,
      totpReset: true,
    });
    const patch = (set.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(patch).toMatchObject({ totpEnabledAt: null, totpSecretEncrypted: null });
    expect(patch).not.toHaveProperty("totpResetByAdminAt");
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "user_credentials_reset",
        metadata: { totpReset: true, sodException: ["admin_unenrolled_credential_reset"] },
      })
    );
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "sod_exception_used",
        metadata: { keys: ["admin_unenrolled_credential_reset"] },
      })
    );
  });

  it("الاستثناء المضيَّق لا يشمل حسابًا دخل مرة، ولا حسابًا منح أدواره غير الفاعل (ومنه أداة الخادم)، ولا حسابًا لم ينشئه الفاعل أو تغيرت أدواره بعد إنشائه أو أعادت الأداة تجهيزه، ولا المدقق ولا مدير النظام، ولا حسابًا عليه علامة إعادة", async () => {
    const refused = async (
      roles: string[],
      target: Target,
      more: unknown[][],
      signedIn: number[] = []
    ) => {
      roleStore.listUserRoles.mockResolvedValue(roles);
      const { set, values, rolledBack } = transactionWith(target, signedIn, more);
      const error = await admin()
        .resetCredentials({ userId: 5, resetTotp: false })
        .then(
          () => null,
          (failure: unknown) => failure as { code?: string; message?: string }
        );
      expect([roles.join("+"), error?.code]).toEqual([roles.join("+"), "FORBIDDEN"]);
      expect(error?.message).toContain("create-staff-user");
      expect(set).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(rolledBack()).toBe(true);
    };
    await refused(
      ["approval_authority"],
      staffTarget(5),
      [[{ grantedByUserId: 1 }], CREATED_BY_ACTOR],
      [7]
    );
    await refused(["approval_authority"], staffTarget(5), [
      [{ grantedByUserId: null }],
      CREATED_BY_ACTOR,
    ]);
    await refused(["approval_authority"], staffTarget(5), [
      [{ grantedByUserId: 1 }, { grantedByUserId: 9 }],
      CREATED_BY_ACTOR,
    ]);
    // غسل المنح: كل الأدوار الآن من الفاعل، لكن السجل الإلحاقي يقول إنه لم ينشئه، أو عدّل أدواره، أو أعادت الأداة تجهيزه.
    await refused(["approval_authority"], staffTarget(5), [[{ grantedByUserId: 1 }], []]);
    await refused(["approval_authority"], staffTarget(5), [
      [{ grantedByUserId: 1 }],
      [{ eventType: "user_staff_created", actorUserId: 9 }],
    ]);
    await refused(["approval_authority"], staffTarget(5), [
      [{ grantedByUserId: 1 }],
      [...CREATED_BY_ACTOR, { eventType: "user_roles_changed", actorUserId: 1 }],
    ]);
    await refused(["approval_authority"], staffTarget(5), [
      [{ grantedByUserId: 1 }],
      [...CREATED_BY_ACTOR, { eventType: "user_staff_provisioned_cli", actorUserId: null }],
    ]);
    await refused(["auditor"], staffTarget(5), [[{ grantedByUserId: 1 }], CREATED_BY_ACTOR]);
    await refused(["system_admin"], staffTarget(5), [[{ grantedByUserId: 1 }], CREATED_BY_ACTOR]);
    await refused(["approval_authority"], staffTarget(5, { totpResetByAdminAt: new Date(0) }), [
      [{ grantedByUserId: 1 }],
      CREATED_BY_ACTOR,
    ]);
  });

  it("لا يعيد مدير النظام تهيئة حسابه، ولا تُعاد تهيئة حساب متقدم أو موظف بلا بريد", async () => {
    await expect(admin().resetCredentials({ userId: 1, resetTotp: true })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: SELF_CREDENTIALS_RESET_MESSAGE,
    });
    transactionWith(staffTarget(9, { kind: "applicant", email: null }));
    await expect(admin().resetCredentials({ userId: 9, resetTotp: false })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("رمز الجوال"),
    });
    transactionWith(staffTarget(8, { email: null }));
    await expect(admin().resetCredentials({ userId: 8, resetTotp: false })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("لا بريد"),
    });
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });
});

describe("القاعدة 6: لا التفاف على حظر إعادة TOTP بخفض الأدوار ثم رفعها", () => {
  it("مدير وحيد يخفض صاحب اعتماد إلى مدخل بالنيابة ويعيد TOTP، ثم يُرفض رفعه إلى صاحب اعتماد ولا تتغير أدواره ولا تُبطل جلساته", async () => {
    // 1) خفض صاحب الاعتماد إلى مدخل بالنيابة: مسموح (لا علامة إعادة TOTP بعد).
    roleStore.listUserRoles.mockResolvedValue(["approval_authority"]);
    transactionWith(staffTarget(5), [1]);
    await expect(
      admin().setRoles({ userId: 5, roles: ["proxy_applicant"] })
    ).resolves.toMatchObject({ success: true, roles: ["proxy_applicant"] });
    // 2) إعادة كلمة المرور وTOTP لحساب مدخل بالنيابة: مسموحة، وتضع علامة إعادة المدير.
    roleStore.listUserRoles.mockResolvedValue(["proxy_applicant"]);
    const reset = transactionWith(staffTarget(5));
    await expect(admin().resetCredentials({ userId: 5, resetTotp: true })).resolves.toMatchObject({
      success: true,
      totpReset: true,
    });
    const marker = (reset.set.mock.calls[0] as unknown as [Record<string, unknown>])[0]
      .totpResetByAdminAt;
    expect(marker).toBeInstanceOf(Date);
    // 3) رفعه إلى صاحب اعتماد (أو أي دور ذي صلاحيات): مرفوض ما دامت العلامة قائمة.
    vi.clearAllMocks();
    for (const roles of [
      ["approval_authority"],
      ["committee_chair"],
      ["auditor"],
      ["system_admin"],
      ["proxy_applicant", "researcher"],
    ] as const) {
      const { values, rolledBack } = transactionWith(
        staffTarget(5, { totpResetByAdminAt: marker as Date }),
        [1]
      );
      const error = await admin()
        .setRoles({ userId: 5, roles: [...roles] })
        .then(
          () => null,
          (failure: unknown) => failure as { code?: string; message?: string }
        );
      expect([roles.join("+"), error?.code]).toEqual([roles.join("+"), "FORBIDDEN"]);
      expect(error?.message).toContain("create-staff-user");
      expect(values).not.toHaveBeenCalled();
      expect(rolledBack()).toBe(true);
    }
    expect(roleStore.replaceUserRoles).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("يبقى تعديل أدوار الحساب الموسوم ضمن مدخل بالنيابة مسموحًا، والحساب غير الموسوم يُرفع كالمعتاد", async () => {
    const marked = transactionWith(staffTarget(5, { totpResetByAdminAt: new Date(0) }), [1]);
    roleStore.listUserRoles.mockResolvedValue(["proxy_applicant"]);
    await expect(
      admin().setRoles({ userId: 5, roles: ["proxy_applicant"] })
    ).resolves.toMatchObject({ success: true });
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(marked.tx, 5, ["proxy_applicant"], 1);
    const clean = transactionWith(staffTarget(6, { totpResetByAdminAt: null }), [1]);
    await expect(
      admin().setRoles({ userId: 6, roles: ["approval_authority"] })
    ).resolves.toMatchObject({ success: true });
    expect(roleStore.replaceUserRoles).toHaveBeenCalledWith(clean.tx, 6, ["approval_authority"], 1);
  });
});
