import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  transaction: vi.fn(),
  update: vi.fn(),
}));

vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks) }));

import { criteriaRouter } from "./criteria";
import { INTAKE_TOO_LARGE_MESSAGE } from "../domain/applicationValidation";

function contextFor(roles: Role[], id = 1): TrpcContext {
  return {
    user: {
      id,
      openId: `user-${id}`,
      name: "موظف",
      email: "staff@test.local",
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
/** مسؤول السياسة يحرر، وصاحب الاعتماد ينشر (القاعدة 5: المحرر غير الناشر). */
const editorContext = () => contextFor(["policy_officer"], 1);

const validRule = {
  threshold: 20,
  publicDecisionNote: "نتيجة أولية فقط.",
  factors: [
    {
      id: "income",
      fieldId: "income",
      label: "الدخل",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
      bands: [
        { id: "low", label: "حتى 100", min: 0, max: 100, score: 20, explanation: "يزيد الاحتياج." },
      ],
    },
  ],
  exceptions: [],
};

/** النشر نفسه (النوافذ والتعاقب والقاعدة 5 والتزامن) على MySQL حقيقية في criteria.publishing.integration.test.ts. */
describe("تكامل نشر نسخ المعايير", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ينشئ السياسة والنسخة والمصادر وقاعدة المنفعة داخل معاملة واحدة ولا يكتب خارجها", async () => {
    mocks.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({ limit: vi.fn().mockResolvedValue([{ id: 1, isArchived: 0 }]) }),
      }),
    });
    const tx = {
      select: vi
        .fn()
        .mockReturnValueOnce({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })
        .mockReturnValueOnce({
          from: () => ({ where: () => ({ limit: vi.fn().mockResolvedValue([]) }) }),
        }),
      insert: vi
        .fn()
        .mockReturnValueOnce({ values: vi.fn().mockResolvedValue([{ insertId: 7 }]) })
        .mockReturnValueOnce({ values: vi.fn().mockResolvedValue([{ insertId: 21 }]) })
        .mockReturnValue({ values: vi.fn().mockResolvedValue([{ insertId: 1 }]) }),
      delete: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
      update: vi.fn(),
    };
    mocks.transaction.mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
    );
    const result = await criteriaRouter.createCaller(editorContext()).createDraft({
      supportTypeId: 1,
      name: "معيار الإيجار",
      changeSummary: "مسودة أولى للمعيار",
      fieldSchema: {},
      ruleSchema: validRule,
      explanationSchema: {},
      sources: [
        {
          sourceKey: "rent-policy",
          title: "لائحة الإيجار",
          institutionalInterpretation: "تحدد أثر الدخل.",
          executionMode: "automatic",
        },
      ],
      benefitRule: {
        benefitType: "fixed",
        fixedAmount: 1000,
        capAmount: 1000,
        recipientType: "applicant",
        recipientVerificationRequired: true,
        dualApprovalRequired: true,
      },
    });
    expect(result).toMatchObject({ policyId: 7, versionId: 21, versionNumber: 1 });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(tx.insert).toHaveBeenCalledTimes(4);
    expect(tx.delete).toHaveBeenCalledTimes(1);
  });

  it("يرفض المسودة كاملة عند فشل قاعدة المنفعة داخل المعاملة حتى لا تبقى نسخة يتيمة", async () => {
    mocks.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({ limit: vi.fn().mockResolvedValue([{ id: 1, isArchived: 0 }]) }),
      }),
    });
    const tx = {
      select: vi.fn(() => ({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })),
      insert: vi.fn(() => ({ values: vi.fn().mockResolvedValue([{ insertId: 7 }]) })),
      delete: vi.fn(),
      update: vi.fn(),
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
    await expect(
      criteriaRouter.createCaller(editorContext()).createDraft({
        supportTypeId: 1,
        name: "معيار الإيجار",
        changeSummary: "مسودة أولى للمعيار",
        fieldSchema: {},
        ruleSchema: validRule,
        explanationSchema: {},
        benefitRule: {
          benefitType: "percentage",
          recipientType: "applicant",
          recipientVerificationRequired: true,
          dualApprovalRequired: true,
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rolledBack).toBe(true);
    expect(tx.insert).toHaveBeenCalledTimes(2);
  });

  it("يعيد تعارضًا واضحًا بدل خطأ داخلي عند تصادم رقم النسخة مع الفهرس الفريد", async () => {
    mocks.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({ limit: vi.fn().mockResolvedValue([{ id: 1, isArchived: 0 }]) }),
      }),
    });
    const duplicate = Object.assign(new Error("Duplicate entry '7-1'"), {
      code: "ER_DUP_ENTRY",
      errno: 1062,
    });
    const tx = {
      select: vi.fn(() => ({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })),
      insert: vi
        .fn()
        .mockReturnValueOnce({ values: vi.fn().mockResolvedValue([{ insertId: 7 }]) })
        .mockReturnValueOnce({
          values: vi.fn().mockRejectedValue(new Error("Failed query", { cause: duplicate })),
        }),
      delete: vi.fn(),
      update: vi.fn(),
    };
    mocks.transaction.mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
    );
    await expect(
      criteriaRouter.createCaller(editorContext()).createDraft({
        supportTypeId: 1,
        name: "معيار الإيجار",
        changeSummary: "مسودة أولى للمعيار",
        fieldSchema: {},
        ruleSchema: validRule,
        explanationSchema: {},
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("أعد حفظ المسودة"),
    });
    expect(tx.insert).toHaveBeenCalledTimes(2);
  });

  it("يقارن نسختين من السياسة نفسها ويعرض تغير السقف ضمن المنفعة فقط", async () => {
    const first = {
      id: 31,
      policyId: 7,
      versionNumber: 1,
      status: "retired" as const,
      changeSummary: "نسخة أولى",
      fieldSchema: { requiredDocuments: [] },
      ruleSchema: { ...validRule, threshold: 20 },
    };
    const second = {
      ...first,
      id: 32,
      versionNumber: 2,
      status: "draft" as const,
      changeSummary: "سقف أحدث",
      ruleSchema: { ...validRule, threshold: 25 },
    };
    mocks.select
      .mockReturnValueOnce({ from: () => ({ where: vi.fn().mockResolvedValue([first, second]) }) })
      .mockReturnValueOnce({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })
      .mockReturnValueOnce({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([
              {
                benefitType: "fixed",
                fixedAmount: "19700.00",
                capAmount: "15000.00",
                recipientGuidance: "إرشاد",
              },
            ]),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([
              {
                benefitType: "fixed",
                fixedAmount: "19700.00",
                capAmount: "13500.00",
                recipientGuidance: "إرشاد",
              },
            ]),
          }),
        }),
      });

    const result = await criteriaRouter
      .createCaller(contextFor(["auditor"]))
      .compareVersions({ baselineVersionId: 31, comparisonVersionId: 32 });
    expect(result.summary.modifications).toBeGreaterThanOrEqual(2);
    expect(result.changes.find(change => change.section === "المنفعة والسقف")?.after).toContain(
      "السقف 13500.00"
    );
    expect(JSON.stringify(result)).not.toContain("صرف");
  });
});

describe("صلاحيات المعايير وفصل التحرير عن النشر", () => {
  beforeEach(() => vi.clearAllMocks());

  it("لا ينشر مسؤول السياسة ولا الباحث ولا مدير النظام ولا المدقق ولا رئيس اللجنة", async () => {
    for (const roles of [
      ["policy_officer"],
      ["researcher"],
      ["system_admin"],
      ["auditor"],
      ["committee_chair"],
      ["applicant"],
    ] as Role[][]) {
      await expect(
        criteriaRouter.createCaller(contextFor(roles, 5)).publish({ versionId: 14 })
      ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    }
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("التحرير لمسؤول السياسة وحده: صاحب الاعتماد ومدير النظام والباحث والمدقق لا ينشئون مسودة ولا يعدلونها", async () => {
    for (const roles of [
      ["approval_authority"],
      ["system_admin"],
      ["researcher"],
      ["auditor"],
    ] as Role[][]) {
      await expect(
        criteriaRouter.createCaller(contextFor(roles, 5)).createDraft({
          supportTypeId: 1,
          name: "معيار الإيجار",
          changeSummary: "مسودة أولى للمعيار",
          fieldSchema: {},
          ruleSchema: validRule,
          explanationSchema: {},
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        criteriaRouter.createCaller(contextFor(roles, 5)).updateDraft({
          versionId: 14,
          supportTypeId: 1,
          name: "معيار الإيجار",
          changeSummary: "تعديل المسودة",
          fieldSchema: {},
          ruleSchema: validRule,
          explanationSchema: {},
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("قراءة نسخ السياسة لمن يحمل policy.read، ومدير النظام والمالية ممنوعان (privacy-and-retention)", async () => {
    mocks.select.mockReturnValue({
      from: () => ({ where: () => ({ orderBy: vi.fn().mockResolvedValue([{ id: 1 }]) }) }),
    });
    for (const roles of [
      ["researcher"],
      ["committee_member"],
      ["policy_officer"],
      ["approval_authority"],
      ["auditor"],
    ] as Role[][]) {
      await expect(
        criteriaRouter.createCaller(contextFor(roles)).listVersions({ policyId: 7 })
      ).resolves.toEqual([{ id: 1 }]);
    }
    for (const roles of [
      ["system_admin"],
      ["finance"],
      ["proxy_applicant"],
      ["applicant"],
    ] as Role[][]) {
      await expect(
        criteriaRouter.createCaller(contextFor(roles)).listVersions({ policyId: 7 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("يسجل إنشاء المسودة منشئها وآخر محرر لها", async () => {
    mocks.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({ limit: vi.fn().mockResolvedValue([{ id: 1, isArchived: 0 }]) }),
      }),
    });
    const versionValues = vi.fn().mockResolvedValue([{ insertId: 21 }]);
    const tx = {
      select: vi.fn(() => ({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) })),
      insert: vi
        .fn()
        .mockReturnValueOnce({ values: vi.fn().mockResolvedValue([{ insertId: 7 }]) })
        .mockReturnValueOnce({ values: versionValues }),
      delete: vi.fn(),
      update: vi.fn(),
    };
    mocks.transaction.mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
    );
    await criteriaRouter.createCaller(contextFor(["policy_officer"], 4)).createDraft({
      supportTypeId: 1,
      name: "معيار الإيجار",
      changeSummary: "مسودة أولى للمعيار",
      fieldSchema: {},
      ruleSchema: validRule,
      explanationSchema: {},
    });
    expect(versionValues).toHaveBeenCalledWith(
      expect.objectContaining({ createdByUserId: 4, updatedByUserId: 4, status: "draft" })
    );
  });

  function updateDraftMocks(affectedRows: number) {
    mocks.select.mockReturnValueOnce({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([
              {
                version: { id: 14, status: "draft", createdByUserId: 1 },
                policy: { id: 7, supportTypeId: 1 },
              },
            ]),
          }),
        }),
      }),
    });
    const versionSet = vi.fn(() => ({ where: vi.fn().mockResolvedValue([{ affectedRows }]) }));
    const tx = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn(() => ({ where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]) })),
        })
        .mockReturnValueOnce({ set: versionSet }),
      insert: vi.fn(),
      delete: vi.fn(),
      select: vi.fn(),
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
    return { versionSet, rolledBack: () => rolledBack };
  }

  it("يسجل تعديل المسودة آخر محرر لها فيمنعه من نشرها لاحقًا", async () => {
    const { versionSet } = updateDraftMocks(1);
    await expect(
      criteriaRouter.createCaller(contextFor(["policy_officer"], 6)).updateDraft({
        versionId: 14,
        supportTypeId: 1,
        name: "معيار الإيجار",
        changeSummary: "تعديل المسودة",
        fieldSchema: {},
        ruleSchema: validRule,
        explanationSchema: {},
      })
    ).resolves.toMatchObject({ success: true });
    expect(versionSet).toHaveBeenCalledWith(
      expect.objectContaining({ updatedByUserId: 6, changeSummary: "تعديل المسودة" })
    );
  });

  it("يرفض بتعارض تعديل مسودة نُشرت أثناء الحفظ ويتراجع عن المعاملة", async () => {
    const { rolledBack } = updateDraftMocks(0);
    await expect(
      criteriaRouter.createCaller(contextFor(["policy_officer"], 6)).updateDraft({
        versionId: 14,
        supportTypeId: 1,
        name: "معيار الإيجار",
        changeSummary: "تعديل المسودة",
        fieldSchema: {},
        ruleSchema: validRule,
        explanationSchema: {},
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(rolledBack()).toBe(true);
  });
});

describe("حدود مدخلات المعايير", () => {
  beforeEach(() => vi.clearAllMocks());
  const visitor = (): TrpcContext => ({
    user: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  });

  it("المعاينة العامة ترفض بيانات أكبر من حدود التقديم قبل أي استعلام", async () => {
    const data = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`field${index}`, "س".repeat(200)])
    );
    await expect(
      criteriaRouter.createCaller(visitor()).preview({ supportTypeId: 1, data })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(INTAKE_TOO_LARGE_MESSAGE),
    });
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("المسودة ترفض مخططًا أكبر من السقف أو مصادر فوق 200 قبل أي استعلام", async () => {
    const base = {
      supportTypeId: 1,
      name: "معيار الإيجار",
      changeSummary: "مسودة أولى للمعيار",
      fieldSchema: {},
      ruleSchema: validRule,
      explanationSchema: {},
    };
    await expect(
      criteriaRouter
        .createCaller(editorContext())
        .createDraft({ ...base, fieldSchema: { note: "x".repeat(300 * 1024) } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const source = {
      sourceKey: "SRC-1",
      title: "مصدر الاختبار",
      institutionalInterpretation: "تفسير مؤسسي",
      executionMode: "automatic" as const,
    };
    await expect(
      criteriaRouter
        .createCaller(editorContext())
        .createDraft({ ...base, sources: Array.from({ length: 201 }, () => source) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
