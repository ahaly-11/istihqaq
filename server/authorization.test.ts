import type { Role } from "@shared/permissions";
import { describe, expect, it } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import {
  FORBIDDEN_PERMISSION_MESSAGE,
  permissionProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";

function contextFor(roles: Role[] | null): TrpcContext {
  return {
    user: roles
      ? {
          id: 99,
          openId: "test",
          name: "Test",
          email: "test@example.com",
          loginMethod: "test",
          role: roles.includes("applicant") ? "applicant" : "staff",
          roles,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        }
      : null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}

// موجّه صغير يختبر بناة الإجراءات نفسها بمعزل عن قاعدة البيانات.
const probe = router({
  open: publicProcedure.query(() => "ok"),
  signedIn: protectedProcedure.query(() => "ok"),
  publishPolicy: permissionProcedure("policy.publish").query(() => "ok"),
  readAnyApplication: permissionProcedure(
    "application.read.casework",
    "application.read.committee",
    "application.read.all"
  ).query(() => "ok"),
  // .meta() لاحقة لا تُضعف الفحص: الصلاحيات محفوظة في الإغلاق.
  relabelled: permissionProcedure("users.manage")
    .meta({ access: "public" })
    .query(() => "ok"),
});

describe("بناة الإجراءات والصلاحية لكل فعل", () => {
  it("permissionProcedure: يرفض الزائر بـ UNAUTHORIZED ومن لا يحمل أي صلاحية مطلوبة بـ FORBIDDEN برسالة عربية", async () => {
    await expect(probe.createCaller(contextFor(null)).publishPolicy()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      probe.createCaller(contextFor(["policy_officer"])).publishPolicy()
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    await expect(
      probe.createCaller(contextFor(["approval_authority"])).publishPolicy()
    ).resolves.toBe("ok");
  });

  it("anyOf: تكفي أي صلاحية من القائمة، ومدير النظام لا يقرأ الطلبات (privacy-and-retention)", async () => {
    for (const roles of [
      ["researcher"],
      ["committee_member"],
      ["auditor"],
      ["approval_authority"],
    ] as Role[][]) {
      await expect(probe.createCaller(contextFor(roles)).readAnyApplication()).resolves.toBe("ok");
    }
    for (const roles of [
      ["system_admin"],
      ["finance"],
      ["proxy_applicant"],
      ["applicant"],
      ["policy_officer"],
    ] as Role[][]) {
      await expect(
        probe.createCaller(contextFor(roles)).readAnyApplication()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("المستخدم بلا أدوار محمّلة لا يُمنح شيئًا، وتغيير meta لاحقًا لا يتجاوز الفحص", async () => {
    const legacy = {
      ...contextFor(["system_admin"]),
      user: { ...contextFor(["system_admin"]).user!, roles: undefined as unknown as Role[] },
    };
    await expect(probe.createCaller(legacy).relabelled()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(probe.createCaller(contextFor(["researcher"])).relabelled()).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    await expect(probe.createCaller(contextFor(["system_admin"])).relabelled()).resolves.toBe("ok");
    await expect(probe.createCaller(contextFor(null)).open()).resolves.toBe("ok");
    await expect(probe.createCaller(contextFor(null)).signedIn()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("كل إجراء في المنصة يعلن صلاحيته في meta.access", () => {
    const procedures = (
      appRouter as unknown as {
        _def: { procedures: Record<string, { _def: { meta?: { access?: unknown } } }> };
      }
    )._def.procedures;
    const names = Object.keys(procedures);
    expect(names.length).toBeGreaterThan(50);
    const missing = names.filter(name => {
      const access = procedures[name]._def.meta?.access;
      return !(
        access === "public" ||
        access === "authenticated" ||
        (typeof access === "object" &&
          access !== null &&
          Array.isArray((access as { anyOf?: unknown }).anyOf) &&
          (access as { anyOf: unknown[] }).anyOf.length > 0)
      );
    });
    expect(missing).toEqual([]);
    expect(procedures["auth.me"]._def.meta?.access).toBe("public");
    expect(procedures["auth.revokeOtherSessions"]._def.meta?.access).toBe("authenticated");
  });
});

describe("صلاحيات منصة الدعم", () => {
  it("يمنع المتقدم من الوصول إلى قائمة المراجعة وإدارة المستخدمين", async () => {
    const caller = appRouter.createCaller(contextFor(["applicant"]));
    await expect(caller.applications.reviewQueue()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.users.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("يمنع الباحث من إصدار معيار أو نشره", async () => {
    const caller = appRouter.createCaller(contextFor(["researcher"]));
    await expect(caller.criteria.publish({ versionId: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("يمنع المستخدم غير المسجل من قراءة طلباته", async () => {
    const caller = appRouter.createCaller(contextFor(null));
    await expect(caller.applications.mine()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("يمنع المتقدم والمالية والمدقق من التحقق أو تثبيت قرار على طلب", async () => {
    for (const roles of [["applicant"], ["finance"], ["auditor"]] as Role[][]) {
      const caller = appRouter.createCaller(contextFor(roles));
      await expect(
        caller.applications.verify({
          applicationId: 1,
          verifiedData: {},
          note: "مراجعة اختبارية",
          documentChecks: [],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.applications.decide({
          applicationId: 1,
          result: "rejected",
          decisionReason: "سبب اختبار صالح",
          applicantReasonAr: "سبب القرار للمتقدم في اختبار الصلاحيات",
          idempotencyKey: "00000000-0000-4000-8000-000000000001",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});
