import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";

const mocks = vi.hoisted(() => ({ select: vi.fn(), transaction: vi.fn() }));
vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks) }));
import { benefitsRouter } from "./benefits";

function context(roles: Role[] | null): TrpcContext {
  return {
    user: roles
      ? {
          id: 40,
          openId: "finance",
          name: "المالية",
          email: "finance@test.local",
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
/** سلسلة استعلام مرنة تسجل استدعاءاتها، وانتظارها يعيد الصفوف. */
function chain(rows: unknown[]) {
  const query: Record<string, ReturnType<typeof vi.fn> | unknown> = {};
  for (const method of ["from", "where", "limit", "orderBy", "innerJoin", "leftJoin"])
    query[method] = vi.fn(() => query);
  query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  return query as Record<string, ReturnType<typeof vi.fn>> & PromiseLike<unknown[]>;
}

const approvedRow = {
  proposalId: 71,
  referenceCode: "SUP-2026-0001",
  applicantName: "مستفيد تجريبي",
  proposedAmount: "11250.00",
  cappedAmount: "15000.00",
  calculatedAmount: "19700.00",
  reviewedAt: new Date("2026-09-01T10:00:00Z"),
  recipientType: "landlord",
  recipientVerificationRequired: 1,
  dualApprovalRequired: 1,
};
const pendingRow = {
  ...approvedRow,
  proposalId: 72,
  referenceCode: "SUP-2026-0002",
  proposedAmount: null,
  cappedAmount: "6750.00",
};

describe("عرض المالية للمنافع المعتمدة (benefits.approvedList)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.select.mockReset();
  });

  it("تعرض المالية المنافع المعتمدة مع تقدم الاعتمادين وبأقل بيانات لازمة", async () => {
    const list = chain([approvedRow, pendingRow]);
    const approvals = chain([
      {
        proposalId: 71,
        approvalOrder: 1,
        approvedByUserId: 8,
        approvedAt: new Date("2026-09-02T10:00:00Z"),
      },
      {
        proposalId: 71,
        approvalOrder: 2,
        approvedByUserId: 9,
        approvedAt: new Date("2026-09-03T10:00:00Z"),
      },
    ]);
    mocks.select.mockImplementationOnce(() => list).mockImplementationOnce(() => approvals);
    const result = await benefitsRouter.createCaller(context(["finance"])).approvedList();
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toEqual({
      proposalId: 71,
      referenceCode: "SUP-2026-0001",
      applicantName: "مستفيد تجريبي",
      amount: "11250.00",
      recipientType: "landlord",
      recipientVerificationRequired: true,
      approvals: { recorded: 2, required: 2, complete: true },
      approvalDates: [
        { approvalOrder: 1, approvedAt: new Date("2026-09-02T10:00:00Z") },
        { approvalOrder: 2, approvedAt: new Date("2026-09-03T10:00:00Z") },
      ],
      reviewedAt: approvedRow.reviewedAt,
    });
    expect(result.items[1]).toMatchObject({
      proposalId: 72,
      amount: "6750.00",
      approvals: { recorded: 0, required: 2, complete: false },
      approvalDates: [],
    });
    // لا بيانات الطلب ولا المستندات ولا هوية المعتمدين ولا أي بنية دفع.
    expect(JSON.stringify(result)).not.toMatch(
      /applicantData|verifiedData|phone|nationalId|storageUrl|approvedByUserId|bankAccount|iban|paymentId|transferId|disbursementId/i
    );
    expect(result.notice).toContain("لا ينشئ أمر صرف");
    expect(list.where).toHaveBeenCalledTimes(1);
    expect(list.limit).toHaveBeenCalledWith(100);
  });

  it("لا تستعلم عن الاعتمادات عندما لا توجد منافع معتمدة", async () => {
    mocks.select.mockImplementationOnce(() => chain([]));
    await expect(
      benefitsRouter.createCaller(context(["finance"])).approvedList({ limit: 20 })
    ).resolves.toMatchObject({ items: [] });
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });

  it("يقتصر العرض على المالية؛ يُرفض غيرها حتى صاحب الاعتماد ومدير النظام والمدقق", async () => {
    for (const roles of [
      ["researcher"],
      ["committee_member"],
      ["committee_chair"],
      ["approval_authority"],
      ["policy_officer"],
      ["auditor"],
      ["system_admin"],
      ["proxy_applicant"],
      ["applicant"],
    ] as Role[][]) {
      await expect(
        benefitsRouter.createCaller(context(roles)).approvedList()
      ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    }
    await expect(benefitsRouter.createCaller(context(null)).approvedList()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
