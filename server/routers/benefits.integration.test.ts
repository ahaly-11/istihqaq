/**
 * أوصاف المنفعة التي لا تحتاج المنفّذ (قاعدة المنفعة في المسودة، والصلاحية قبل أي قراءة، ونطاق القراءة) على قاعدة وهمية.
 * سلسلة الاقتراح والمراجعة والاعتماد (T23 إلى T26) وفصل المهام والسقف والاقتراح النشط الواحد صارت على MySQL حقيقية عبر المنفّذ
 * في benefits.chain.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  transaction: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks) }));
import { OUT_OF_SCOPE_BENEFIT_MESSAGE, benefitsRouter } from "./benefits";

function context(userId: number, roles: Role[] = ["approval_authority"]): TrpcContext {
  return {
    user: {
      id: userId,
      openId: `staff-${userId}`,
      name: `موظف ${userId}`,
      email: `staff-${userId}@test.local`,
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
const policyOfficer = (id: number) => context(id, ["policy_officer"]);

const rowSelect = (rows: unknown[]) => ({
  from: () => ({ where: () => ({ limit: vi.fn().mockResolvedValue(rows) }) }),
});
/** سلسلة استعلام مرنة: كل دالة تعيد السلسلة نفسها، وانتظارها يعيد الصفوف. */
function chain(rows: unknown[]) {
  const query: Record<string, unknown> = {};
  for (const method of ["from", "where", "limit", "orderBy", "innerJoin", "leftJoin", "for"])
    query[method] = vi.fn(() => query);
  query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  return query;
}

function resetMocks() {
  vi.clearAllMocks();
  for (const mock of [mocks.select, mocks.transaction, mocks.insert, mocks.update])
    mock.mockReset();
}

const approvedApplication = {
  id: 30001,
  applicantUserId: 50,
  submittedByUserId: null,
  state: "approved",
  requestStatus: "decided",
  deliberationStatus: "concluded",
  currentDecisionId: 9,
  selectedPolicyVersionId: 4,
  applicantData: {},
  verifiedData: null,
};
const rationale = "مبرر موثق للاقتراح بعد مراجعة الحالة وضوابط القاعدة.";

function ruleTransaction(lockedStatus = "draft") {
  const where = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn(() => ({ where }));
  const values = vi.fn().mockResolvedValue(undefined);
  // صف النسخة مقفلًا (FOR UPDATE) ثم قاعدة المنفعة القائمة، داخل المعاملة.
  const select = vi
    .fn()
    .mockImplementationOnce(() => chain([{ status: lockedStatus }]))
    .mockImplementationOnce(() => chain([]));
  const tx = { select, insert: vi.fn(() => ({ values })), update: vi.fn(() => ({ set })) };
  mocks.transaction.mockImplementation(
    async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)
  );
  return { tx, values, set };
}

describe("قاعدة المنفعة لا تعدل إلا في نسخة مسودة", () => {
  beforeEach(resetMocks);
  const ruleInput = {
    policyVersionId: 4,
    benefitType: "fixed" as const,
    fixedAmount: 1000,
    capAmount: 2000,
  };

  it("يرفض تعديل قاعدة منفعة نسخة منشورة أو سابقة ويطلب نسخة مسودة جديدة", async () => {
    for (const status of ["published", "retired"]) {
      mocks.select.mockImplementationOnce(() => rowSelect([{ id: 4, status }]));
      await expect(
        benefitsRouter.createCaller(policyOfficer(8)).upsertRule(ruleInput)
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("نسخة مسودة جديدة"),
      });
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("يحفظ مسؤول السياسة قاعدة المنفعة لنسخة مسودة ويُسجَّل آخر محرر للنسخة (القاعدة 5)", async () => {
    mocks.select.mockImplementationOnce(() => rowSelect([{ id: 4, status: "draft" }]));
    const { tx, values, set } = ruleTransaction();
    await expect(
      benefitsRouter.createCaller(policyOfficer(8)).upsertRule(ruleInput)
    ).resolves.toEqual({ success: true });
    expect(values.mock.calls[0][0]).toMatchObject({
      policyVersionId: 4,
      capAmount: "2000.00",
      createdByUserId: 8,
    });
    expect(values.mock.calls[1][0]).toMatchObject({
      actorUserId: 8,
      eventType: "benefit_rule_updated",
      entityId: 4,
    });
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ updatedByUserId: 8 });
  });

  it("نسخة نُشرت بين الفحص الأول وقفل صفها: CONFLICT ولا كتابة", async () => {
    mocks.select.mockImplementationOnce(() => rowSelect([{ id: 4, status: "draft" }]));
    const { tx } = ruleTransaction("published");
    await expect(
      benefitsRouter.createCaller(policyOfficer(8)).upsertRule(ruleInput)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });
});

describe("صلاحية كل إجراء في المنفعة", () => {
  beforeEach(resetMocks);
  const forbidden = async (
    roles: Role[],
    call: (caller: ReturnType<typeof benefitsRouter.createCaller>) => Promise<unknown>
  ) => {
    await expect(call(benefitsRouter.createCaller(context(7, roles)))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
  };

  it("يرفض الأدوار غير المخولة قبل أي قراءة من قاعدة البيانات", async () => {
    const note = "ملاحظة كافية الطول لاختبار الصلاحية فقط.";
    const idempotencyKey = "00000000-0000-4000-8000-000000000000";
    const proposalHash = "a".repeat(64);
    const reason = "سبب كافٍ لاختبار الصلاحية فقط.";
    for (const roles of [
      ["researcher"],
      ["committee_chair"],
      ["committee_member"],
      ["finance"],
      ["policy_officer"],
      ["auditor"],
      ["system_admin"],
      ["proxy_applicant"],
      ["applicant"],
    ] as Role[][])
      await forbidden(roles, caller =>
        caller.recordApproval({ proposalId: 71, proposalHash, note, idempotencyKey })
      );
    for (const roles of [
      ["researcher"],
      ["committee_chair"],
      ["committee_member"],
      ["finance"],
      ["policy_officer"],
      ["auditor"],
      ["system_admin"],
      ["applicant"],
    ] as Role[][]) {
      await forbidden(roles, caller =>
        caller.returnProposal({ proposalId: 71, reason, idempotencyKey })
      );
      await forbidden(roles, caller =>
        caller.rejectProposal({ proposalId: 71, reason, idempotencyKey })
      );
    }
    for (const roles of [
      ["system_admin"],
      ["policy_officer"],
      ["proxy_applicant"],
      ["applicant"],
    ] as Role[][])
      await forbidden(roles, caller => caller.gateStatus({ applicationId: 30001 }));
    for (const roles of [
      ["researcher"],
      ["committee_member"],
      ["approval_authority"],
      ["finance"],
      ["auditor"],
      ["system_admin"],
    ] as Role[][])
      await forbidden(roles, caller =>
        caller.reviewProposal({ proposalId: 72, status: "approved", note, idempotencyKey })
      );
    for (const roles of [
      ["committee_chair"],
      ["approval_authority"],
      ["finance"],
      ["auditor"],
      ["system_admin"],
      ["policy_officer"],
    ] as Role[][])
      await forbidden(roles, caller =>
        caller.propose({ applicationId: 30001, proposedAmount: 1, rationale, idempotencyKey })
      );
    for (const roles of [
      ["researcher"],
      ["approval_authority"],
      ["committee_chair"],
      ["auditor"],
      ["system_admin"],
    ] as Role[][])
      await forbidden(roles, caller =>
        caller.upsertRule({
          policyVersionId: 4,
          benefitType: "fixed",
          fixedAmount: 1,
          capAmount: 2,
        })
      );
    for (const roles of [
      ["system_admin"],
      ["policy_officer"],
      ["proxy_applicant"],
      ["applicant"],
    ] as Role[][])
      await forbidden(roles, caller => caller.getForApplication({ applicationId: 30001 }));
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("يطلب تسجيل الدخول قبل أي إجراء منفعة", async () => {
    const anonymous = { ...context(1), user: null };
    await expect(
      benefitsRouter.createCaller(anonymous).getForApplication({ applicationId: 30001 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("قراءة المنفعة تتبع نطاق قراءة الطلب (privacy-and-retention)", () => {
  beforeEach(resetMocks);
  const prepareRead = (application: unknown) => {
    mocks.select
      .mockImplementationOnce(() => chain([application]))
      .mockImplementationOnce(() =>
        chain([
          {
            id: 6,
            recipientType: "landlord",
            dualApprovalRequired: 1,
            recipientVerificationRequired: 1,
            recipientGuidance: null,
          },
        ])
      )
      .mockImplementationOnce(() => chain([]))
      .mockImplementationOnce(() => chain([{ result: "approved" }]))
      // بنود الطلب القائمة (itemsStatus)، ولا بنود هنا.
      .mockImplementationOnce(() => chain([]));
  };

  it("يقرأ الباحث وصاحب الاعتماد والمدقق منفعة أي طلب", async () => {
    for (const roles of [["researcher"], ["approval_authority"], ["auditor"]] as Role[][]) {
      prepareRead({ ...approvedApplication, state: "under_review" });
      await expect(
        benefitsRouter.createCaller(context(7, roles)).getForApplication({ applicationId: 30001 })
      ).resolves.toMatchObject({ applicationState: "under_review", decisionResult: "approved" });
    }
  });

  it("يقرأ عضو اللجنة منفعة الطلب المحال أو المقرر فيه فقط", async () => {
    prepareRead(approvedApplication);
    await expect(
      benefitsRouter
        .createCaller(context(7, ["committee_member"]))
        .getForApplication({ applicationId: 30001 })
    ).resolves.toMatchObject({ applicationState: "approved" });
    // قبل الإحالة وبلا قرار لا نطاق للجنة.
    mocks.select.mockImplementationOnce(() =>
      chain([
        {
          ...approvedApplication,
          state: "submitted",
          requestStatus: "submitted",
          deliberationStatus: "not_required",
          currentDecisionId: null,
        },
      ])
    );
    await expect(
      benefitsRouter
        .createCaller(context(7, ["committee_member"]))
        .getForApplication({ applicationId: 30001 })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: OUT_OF_SCOPE_BENEFIT_MESSAGE });
    expect(mocks.select).toHaveBeenCalledTimes(6); // خمسة للقراءة المسموحة (ومنها بنود الطلب)، وواحد للمرفوضة قبل أي قراءة أخرى.
  });

  it("لا تقرأ المالية تفاصيل منفعة الطلب؛ عرضها المنافع المعتمدة فقط", async () => {
    mocks.select.mockImplementationOnce(() => chain([approvedApplication]));
    await expect(
      benefitsRouter
        .createCaller(context(7, ["finance"]))
        .getForApplication({ applicationId: 30001 })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: OUT_OF_SCOPE_BENEFIT_MESSAGE });
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
});
