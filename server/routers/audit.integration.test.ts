import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";

const mocks = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks) }));
import { auditRouter } from "./audit";

function context(roles: Role[] = ["auditor"]): TrpcContext {
  return {
    user: {
      id: 1,
      openId: "auditor",
      name: "المدقق",
      email: "auditor@test.local",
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
const applicationRows = (rows: unknown[]) => ({
  from: () => ({
    innerJoin: () => ({
      leftJoin: () => ({
        where: () => ({ orderBy: () => ({ limit: vi.fn().mockResolvedValue(rows) }) }),
      }),
    }),
  }),
});
// أحداث الحوكمة تُربط بالطلب عبر metadata.applicationId، ثم بالفاعل.
const systemRows = (rows: unknown[]) => ({
  from: () => ({
    leftJoin: () => ({
      leftJoin: () => ({
        where: () => ({ orderBy: () => ({ limit: vi.fn().mockResolvedValue(rows) }) }),
      }),
    }),
  }),
});

describe("مركز سجل التدقيق", () => {
  beforeEach(() => vi.clearAllMocks());

  it("يجمع أحداث الطلب والحوكمة في تسلسل واحد دون إرجاع بيانات خام حساسة", async () => {
    mocks.select
      .mockImplementationOnce(() =>
        applicationRows([
          {
            id: 3,
            eventType: "benefit_pre_disbursement_approved",
            message: "سجل اعتماد مستقل رقم 1 دون إنشاء أمر صرف.",
            createdAt: new Date("2026-08-25T10:00:00Z"),
            referenceCode: "SUP-DEMO-1",
            actorName: "المسؤول الأول",
            actorRole: "admin",
          },
        ])
      )
      .mockImplementationOnce(() =>
        systemRows([
          {
            id: 8,
            eventType: "demo_admin_second_created",
            message: "جُهّز حساب تجربة لصاحب اعتماد ثانٍ في بيئة التطوير، لتجربة اعتمادين مستقلين.",
            createdAt: new Date("2026-08-25T11:00:00Z"),
            entityType: "demo_admin",
            actorName: "المسؤول الأول",
            actorRole: "admin",
          },
        ])
      );
    const result = await auditRouter.createCaller(context()).list({ limit: 20 });
    expect(result.summary).toEqual({
      total: 2,
      matchedEvents: 2,
      preDisbursementApprovals: 1,
      systemEvents: 1,
    });
    expect(result.items[0]).toMatchObject({
      source: "system",
      scope: "بيئة التجربة",
      eventType: "demo_admin_second_created",
    });
    // رقم المرجع الفعلي، فيصلح مرشح «مرجع الطلب».
    expect(result.items[1]).toMatchObject({
      source: "application",
      referenceCode: "SUP-DEMO-1",
      eventType: "benefit_pre_disbursement_approved",
    });
    expect(JSON.stringify(result)).not.toMatch(/bankAccount|paymentId|transferId|disbursementId/i);
  });

  it("يقصر السجل على مرجع الطلب ويستبعد أحداث الحوكمة غير المرتبطة به", async () => {
    // مع المرجع يُستعلم عن أحداث الحوكمة المربوطة بالطلب أيضًا؛ والترشيح نفسه في SQL مختبر على MySQL في sodExceptions.integration.
    mocks.select
      .mockImplementationOnce(() =>
        applicationRows([
          {
            id: 9,
            eventType: "submitted",
            message: "تم حفظ الطلب.",
            createdAt: new Date(),
            referenceCode: "SUP-2026-0QUDZUJ",
            actorName: "المسؤول",
            actorRole: "admin",
          },
        ])
      )
      .mockImplementationOnce(() => systemRows([]));
    const result = await auditRouter
      .createCaller(context())
      .list({ limit: 20, timeRange: "week", referenceCode: "SUP-2026-0QUDZUJ" });
    expect(result.summary).toEqual({
      total: 1,
      matchedEvents: 1,
      preDisbursementApprovals: 0,
      systemEvents: 0,
    });
    expect(result.items[0]).toMatchObject({
      source: "application",
      referenceCode: "SUP-2026-0QUDZUJ",
    });
    expect(mocks.select).toHaveBeenCalledTimes(2);
  });

  it("يقبل مرشح نوع الحدث ويعيد عدادًا يساوي عدد النتائج المطابقة", async () => {
    mocks.select
      .mockImplementationOnce(() =>
        applicationRows([
          {
            id: 11,
            eventType: "submitted",
            message: "تم حفظ الطلب.",
            createdAt: new Date(),
            referenceCode: "SUP-2026-1",
            actorName: "المسؤول",
            actorRole: "admin",
          },
        ])
      )
      .mockImplementationOnce(() => systemRows([]));
    const result = await auditRouter
      .createCaller(context())
      .list({ limit: 20, eventType: "submitted" });
    expect(result.summary).toMatchObject({ total: 1, matchedEvents: 1 });
    expect(result.items[0]?.eventType).toBe("submitted");
  });

  it("يقتصر سجل التدقيق على المدقق؛ يُرفض مدير النظام وصاحب الاعتماد وغيرهما", async () => {
    for (const roles of [
      ["system_admin"],
      ["approval_authority"],
      ["policy_officer"],
      ["committee_chair"],
      ["researcher"],
      ["finance"],
      ["applicant"],
    ] as Role[][]) {
      await expect(
        auditRouter.createCaller(context(roles)).list({ limit: 20 })
      ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    }
    expect(mocks.select).not.toHaveBeenCalled();
  });
});

// صلاحية المؤشرات (analytics.read) مختبرة على MySQL حقيقية في analytics.integration.test.ts (الاختبار الأخير فيه)، وفي مصفوفة
// server/authorization.matrix.test.ts.
