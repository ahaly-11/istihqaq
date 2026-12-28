/**
 * اختبارات موجّه دراسة الحالة التي لا تحتاج قاعدة (رفض المدخل قبل القاعدة، ومصفوفة الصلاحيات). وما يحتاج قاعدة
 * (لأن الكتابة تحت قفل المنفّذ) في casework.study.integration.test.ts على MySQL حقيقية.
 */
import { describe, expect, it, vi } from "vitest";
import { ROLES, type Role } from "@shared/permissions";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import type { TrpcContext } from "../_core/context";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../db", () => ({ getDb: mocks.getDb }));

import { caseworkRouter } from "./casework";

function staffContext(): TrpcContext {
  const now = new Date();
  return {
    user: {
      id: 1,
      openId: "caseworker",
      name: "دارس حالة",
      email: null,
      loginMethod: null,
      role: "staff",
      roles: ["researcher"],
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("موجه دراسة الحالة", () => {
  it("يرفض تسمية تصريح المتقدم كقيمة موثقة قبل طلب قاعدة البيانات", async () => {
    const caller = caseworkRouter.createCaller(staffContext());
    await expect(
      caller.recordFact({
        applicationId: 1,
        fieldKey: "income",
        fieldLabel: "الدخل",
        valueKind: "declared",
        value: { value: "3500" },
        evidenceState: "verified",
        isPolicyValue: false,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("كسجل مستقل"),
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("يرفض إكمال مهمة بلا نتيجة موثقة قبل طلب قاعدة البيانات", async () => {
    const caller = caseworkRouter.createCaller(staffContext());
    await expect(caller.updateTask({ taskId: 1, status: "completed" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("نتيجة العمل"),
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("يرفض محاولة تحقق متعذرة بلا بديل مطلوب، ومفتاحًا ليس uuid، قبل طلب قاعدة البيانات", async () => {
    const caller = caseworkRouter.createCaller(staffContext());
    await expect(
      caller.recordVerificationAttempt({
        applicationId: 1,
        idempotencyKey: "00000000-0000-4000-8000-000000000000",
        factKey: "monthlyIncome",
        sourceKind: "official_source",
        sourceLabel: "منصة الدخل",
        outcome: "unavailable",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("البديل") });
    await expect(
      caller.recordVerificationAttempt({
        applicationId: 1,
        idempotencyKey: "sys:x",
        sourceKind: "official_source",
        sourceLabel: "منصة الدخل",
        outcome: "confirmed",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});

function roleContext(role: Role | readonly Role[], id = 1): TrpcContext {
  const now = new Date();
  const roles = (Array.isArray(role) ? [...role] : [role]) as Role[];
  return {
    user: {
      id,
      openId: roles.join("+"),
      name: "موظف",
      email: null,
      loginMethod: null,
      role: roles.includes("applicant") ? "applicant" : "staff",
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("مصفوفة الصلاحيات: كل دور مقابل كل إجراء في دراسة الحالة", () => {
  const procedures: Array<{
    name: string;
    allowed: Role[];
    run: (caller: ReturnType<typeof caseworkRouter.createCaller>) => Promise<unknown>;
  }> = [
    {
      name: "overview",
      allowed: [
        "researcher",
        "committee_member",
        "committee_chair",
        "approval_authority",
        "auditor",
      ],
      run: caller => caller.overview({ applicationId: 44 }),
    },
    {
      name: "recordFact",
      allowed: ["researcher"],
      run: caller =>
        caller.recordFact({
          applicationId: 44,
          fieldKey: "monthlyIncome",
          fieldLabel: "الدخل",
          valueKind: "verified",
          value: { value: 3000 },
          evidenceState: "verified",
          isPolicyValue: true,
          policyRationale: "طابق كشف الحساب.",
        }),
    },
    {
      name: "createEvidence",
      allowed: ["researcher"],
      run: caller =>
        caller.createEvidence({ applicationId: 44, evidenceType: "كشف حساب", title: "كشف حساب" }),
    },
    {
      name: "reviewEvidence",
      allowed: ["researcher"],
      run: caller =>
        caller.reviewEvidence({ evidenceId: 5, state: "verified", reviewerNote: "طابق الأصل." }),
    },
    {
      name: "reviewDocument",
      allowed: ["researcher"],
      run: caller =>
        caller.reviewDocument({
          documentId: 9,
          verificationState: "verified",
          reviewerNote: "طابق الأصل.",
        }),
    },
    {
      name: "createTask",
      allowed: ["researcher"],
      run: caller =>
        caller.createTask({
          applicationId: 44,
          taskType: "follow_up",
          title: "متابعة",
          instructions: "اتصل بالمتقدم.",
        }),
    },
    {
      name: "updateTask",
      allowed: ["researcher"],
      run: caller => caller.updateTask({ taskId: 3, status: "in_progress" }),
    },
    {
      name: "applyPolicyFacts",
      allowed: ["researcher"],
      run: caller => caller.applyPolicyFacts({ applicationId: 44, note: "إعادة قراءة السياسة." }),
    },
    {
      name: "recordVerificationAttempt",
      allowed: ["researcher"],
      run: caller =>
        caller.recordVerificationAttempt({
          applicationId: 44,
          idempotencyKey: "00000000-0000-4000-8000-000000000000",
          sourceKind: "document",
          sourceLabel: "تعريف راتب",
          outcome: "confirmed",
        }),
    },
  ];
  const cases = procedures.flatMap(procedure =>
    ROLES.map(role => ({ ...procedure, role, isAllowed: procedure.allowed.includes(role) }))
  );

  it.each(cases)("$name × $role (مسموح: $isAllowed)", async ({ run, role, isAllowed }) => {
    mocks.getDb.mockReset();
    mocks.getDb.mockResolvedValue(null);
    const error = await run(caseworkRouter.createCaller(roleContext(role))).then(
      () => null,
      (failure: unknown) => failure as { code?: string; message?: string }
    );
    if (isAllowed) {
      expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } else {
      expect(error).toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  });
});
