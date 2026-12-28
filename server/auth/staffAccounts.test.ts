import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createMemoryAuthStore } from "./memoryStore";
import { verifyPassword } from "./password";
import {
  ProvisionError,
  STAFF_EMAIL_TAKEN_MESSAGE,
  parseRoleArgument,
  provisionStaffUser,
} from "./staffAccounts";

// bcrypt (كلفة 12) بطيء تحت حمل تشغيل الاختبارات المتوازي؛ مهلة أطول لهذا الملف.
vi.setConfig({ testTimeout: 30_000 });

const T0 = new Date("2026-10-03T08:00:00.000Z");

describe("أمر تجهيز حسابات الموظفين", () => {
  it("ينشئ موظفًا بأدواره في user_roles وكلمة مرور مؤقتة لا تُخزن إلا بصمتها، ويلزمه بتغييرها", async () => {
    const memory = createMemoryAuthStore();
    const result = await provisionStaffUser(
      {
        email: " Admin@Example.org ",
        name: "مدير النظام",
        roles: ["system_admin", "policy_officer"],
      },
      { store: memory.store, now: T0 }
    );
    expect(result).toMatchObject({
      action: "created",
      email: "admin@example.org",
      roles: ["policy_officer", "system_admin"],
      revokedSessions: 0,
      disabled: false,
    });
    const user = memory.users.get(result.userId)!;
    expect(user).toMatchObject({
      email: "admin@example.org",
      name: "مدير النظام",
      role: "staff",
      mustChangePassword: 1,
      loginMethod: "password",
      totpEnabledAt: null,
    });
    expect(memory.roles.get(result.userId)).toEqual(["policy_officer", "system_admin"]);
    expect(user.openId).toMatch(/^usr_/);
    expect(user.passwordHash).not.toContain(result.temporaryPassword);
    await expect(verifyPassword(result.temporaryPassword, user.passwordHash)).resolves.toBe(true);
  });

  it("إعادة التعيين تستبدل الأدوار وتغير كلمة المرور وتعيد تسجيل TOTP وتفك القفل وتبطل كل الجلسات", async () => {
    const memory = createMemoryAuthStore({
      users: [
        {
          id: 3,
          role: "staff",
          roles: ["researcher"],
          email: "cw@example.org",
          passwordHash: "old",
          totpSecretEncrypted: "enc",
          totpEnabledAt: T0,
          totpLastUsedStep: 99,
          failedLoginCount: 4,
          lockedUntil: new Date(T0.getTime() + 60_000),
        },
      ],
    });
    await memory.store.insertSession({
      id: "s1",
      userId: 3,
      kind: "staff",
      createdAt: T0,
      expiresAt: new Date(T0.getTime() + 3_600_000),
      lastSeenAt: T0,
    });
    const result = await provisionStaffUser(
      { email: "cw@example.org", roles: ["committee_chair"] },
      { store: memory.store, now: T0 }
    );
    expect(result).toMatchObject({
      action: "reset",
      userId: 3,
      roles: ["committee_chair"],
      revokedSessions: 1,
      totpReset: true,
    });
    expect(memory.roles.get(3)).toEqual(["committee_chair"]);
    expect(memory.users.get(3)).toMatchObject({
      role: "staff",
      mustChangePassword: 1,
      failedLoginCount: 0,
      lockedUntil: null,
      totpSecretEncrypted: null,
      totpEnabledAt: null,
      totpLastUsedStep: null,
    });
    expect(memory.sessions.get("s1")!.revokedAt).toEqual(T0);
    const keep = await provisionStaffUser(
      { email: "cw@example.org", roles: ["committee_chair"], keepTotp: true },
      { store: memory.store, now: T0 }
    );
    expect(keep.totpReset).toBe(false);
  });

  it("القاعدة 6: إعادة تسجيل TOTP بيد المشغّل تمسح علامة إعادة المدير له، ومع keepTotp تبقى العلامة لأن التسجيل نفسه باقٍ", async () => {
    const memory = createMemoryAuthStore({
      users: [
        {
          id: 3,
          role: "staff",
          roles: ["proxy_applicant"],
          email: "px@example.org",
          totpSecretEncrypted: "enc",
          totpEnabledAt: T0,
          totpResetByAdminAt: T0,
        },
      ],
    });
    await provisionStaffUser(
      { email: "px@example.org", roles: ["proxy_applicant"], keepTotp: true },
      { store: memory.store, now: T0 }
    );
    expect(memory.users.get(3)!.totpResetByAdminAt).toEqual(T0);
    await provisionStaffUser(
      { email: "px@example.org", roles: ["approval_authority"] },
      { store: memory.store, now: T0 }
    );
    expect(memory.users.get(3)).toMatchObject({
      totpResetByAdminAt: null,
      totpEnabledAt: null,
      totpSecretEncrypted: null,
    });
  });

  it("الحساب المعطّل يبقى معطلًا عند إعادة التعيين إلا مع enable صراحة", async () => {
    const memory = createMemoryAuthStore({
      users: [
        { id: 3, role: "staff", roles: ["researcher"], email: "cw@example.org", disabledAt: T0 },
      ],
    });
    await expect(
      provisionStaffUser(
        { email: "cw@example.org", roles: ["researcher"] },
        { store: memory.store, now: T0 }
      )
    ).resolves.toMatchObject({ disabled: true });
    expect(memory.users.get(3)!.disabledAt).toEqual(T0);
    await expect(
      provisionStaffUser(
        { email: "cw@example.org", roles: ["researcher"], enable: true },
        { store: memory.store, now: T0 }
      )
    ).resolves.toMatchObject({ disabled: false });
    expect(memory.users.get(3)!.disabledAt).toBeNull();
  });

  it("لا يحول حساب متقدم إلى موظف إلا بطلب صريح، ويرفض البريد المكرر والمدخلات الناقصة ومجموعات الأدوار غير الصالحة", async () => {
    const memory = createMemoryAuthStore({
      users: [
        { id: 4, role: "applicant", email: "person@example.org" },
        { id: 5, role: "staff", roles: ["system_admin"], email: "dup@example.org" },
        { id: 6, role: "staff", roles: ["system_admin"], email: "DUP@example.org" },
      ],
    });
    await expect(
      provisionStaffUser(
        { email: "person@example.org", roles: ["researcher"] },
        { store: memory.store }
      )
    ).rejects.toBeInstanceOf(ProvisionError);
    expect(memory.users.get(4)!.role).toBe("applicant");
    await expect(
      provisionStaffUser(
        { email: "person@example.org", roles: ["researcher"], promoteApplicant: true },
        { store: memory.store }
      )
    ).resolves.toMatchObject({ action: "reset", roles: ["researcher"] });
    expect(memory.users.get(4)!.role).toBe("staff");
    await expect(
      provisionStaffUser(
        { email: "dup@example.org", roles: ["system_admin"] },
        { store: memory.store }
      )
    ).rejects.toThrow(/أكثر من حساب/);
    await expect(
      provisionStaffUser(
        { email: "new@example.org", roles: ["system_admin"] },
        { store: memory.store }
      )
    ).rejects.toThrow(/الاسم مطلوب/);
    await expect(
      provisionStaffUser(
        { email: "not-an-email", name: "x", roles: ["system_admin"] },
        { store: memory.store }
      )
    ).rejects.toThrow(/البريد/);
    await expect(
      provisionStaffUser({ email: "x@example.org", name: "x", roles: [] }, { store: memory.store })
    ).rejects.toThrow(/الأدوار/);
    await expect(
      provisionStaffUser(
        { email: "x@example.org", name: "x", roles: ["applicant" as never] },
        { store: memory.store }
      )
    ).rejects.toThrow(/الأدوار/);
    await expect(
      provisionStaffUser(
        { email: "x@example.org", name: "x", roles: ["auditor", "researcher"] },
        { store: memory.store }
      )
    ).rejects.toThrow(/المدقق/);
    await expect(
      provisionStaffUser(
        { email: "x@example.org", name: "x", roles: ["admin" as never] },
        { store: memory.store }
      )
    ).rejects.toThrow(/غير معروف/);
  });

  it("سبقه إنشاء متزامن بالبريد نفسه (رفض الفهرس الفريد): ProvisionError برسالة البريد القائم، ولا أدوار", async () => {
    const memory = createMemoryAuthStore();
    const store = {
      ...memory.store,
      insertUser: async () => {
        throw Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY", errno: 1062 });
      },
    };
    await expect(
      provisionStaffUser(
        { email: "race@example.org", name: "موظف", roles: ["researcher"] },
        { store, now: T0 }
      )
    ).rejects.toMatchObject({ message: STAFF_EMAIL_TAKEN_MESSAGE });
    expect(memory.roles.size).toBe(0);
  });
});

describe("sensitive-role-grants: أثر أداة الخادم", () => {
  it("مسار الأداة (بلا مانح من المنصة) يستبدل الأدوار ويكتب أثر user_staff_provisioned_cli بالأدوار قبل وبعد وإعادة TOTP والتفعيل", async () => {
    const memory = createMemoryAuthStore({
      users: [
        { id: 3, role: "staff", roles: ["researcher"], email: "cw@example.org", disabledAt: T0 },
      ],
    });
    await provisionStaffUser(
      { email: "cw@example.org", roles: ["approval_authority"], enable: true },
      { store: memory.store, now: T0 }
    );
    const created = await provisionStaffUser(
      { email: "new@example.org", name: "موظف جديد", roles: ["finance"] },
      { store: memory.store, now: T0 }
    );
    expect(memory.cliAudits).toEqual([
      {
        userId: 3,
        action: "reset",
        rolesBefore: ["researcher"],
        rolesAfter: ["approval_authority"],
        totpReset: true,
        enabled: true,
        at: T0,
      },
      {
        userId: created.userId,
        action: "created",
        rolesBefore: [],
        rolesAfter: ["finance"],
        totpReset: true,
        enabled: true,
        at: T0,
      },
    ]);
  });

  it("المنح من المنصة (users.createStaff بمانح) لا يكتب أثر الأداة؛ أثره user_staff_created في الموجّه", async () => {
    const memory = createMemoryAuthStore();
    await provisionStaffUser(
      { email: "x@example.org", name: "موظف", roles: ["researcher"], grantedByUserId: 1 },
      { store: memory.store, now: T0 }
    );
    expect(memory.cliAudits).toEqual([]);
  });
});

describe("قيمة --role في أمر سطر الأوامر", () => {
  it("تقبل رموز الأدوار مفصولة بفواصل (لاتينية أو عربية) وترتبها بلا تكرار", () => {
    expect(parseRoleArgument("researcher,committee_chair")).toEqual({
      roles: ["researcher", "committee_chair"],
    });
    expect(parseRoleArgument(" committee_chair ، researcher,researcher ")).toEqual({
      roles: ["researcher", "committee_chair"],
    });
  });

  it("لا اسم مختصر يمنح عدة أدوار دفعة واحدة: admin وcase_worker ليسا دورين", () => {
    for (const alias of ["admin", "case_worker"])
      expect(parseRoleArgument(alias)).toMatchObject({ error: expect.stringMatching(/غير معروف/) });
  });

  it("ترفض القيمة الفارغة والدور المجهول والمتقدم والمدقق مع غيره برسالة عربية", () => {
    expect(parseRoleArgument("")).toMatchObject({ error: expect.stringMatching(/دورًا واحدًا/) });
    expect(parseRoleArgument("superuser")).toMatchObject({
      error: expect.stringMatching(/غير معروف/),
    });
    expect(parseRoleArgument("applicant")).toMatchObject({
      error: expect.stringMatching(/أدوار موظفين/),
    });
    expect(parseRoleArgument("auditor,researcher")).toMatchObject({
      error: expect.stringMatching(/المدقق/),
    });
    expect(parseRoleArgument("auditor")).toEqual({ roles: ["auditor"] });
  });

  it("نص الاستخدام يعرض أمر الإنتاج المجمّع وأمر التطوير وكل الأدوار", () => {
    const source = readFileSync(path.resolve("scripts/create-staff-user.ts"), "utf8");
    expect(source).toContain("node dist/create-staff-user.js ${args}");
    expect(source).toContain("pnpm staff:create ${args}");
    expect(source).toContain("parseRoleArgument(values.role)");
    expect(source).toContain("STAFF_ROLES.map(");
  });
});
