/**
 * على MySQL حقيقية: applications.reviewQueue صفحات بمؤشر.
 *  - الصفحة REVIEW_QUEUE_PAGE_SIZE صفًا بترتيب updatedAt ثم id تنازليًا، والمؤشر يكمل بلا تكرار ولا فقد، وآخر صفحة بلا مؤشر.
 *  - الصف بلا أعمدة JSON الثقيلة (الإجابات والموثّق ومصادرها وبيان إعادة التقديم).
 *  - مؤشر بصيغة غير صالحة يُرفض.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { supportApplications } from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { applicationsRouter, REVIEW_QUEUE_PAGE_SIZE } from "./applications";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `rq-${id}`,
    name: `موظف ${id}`,
    email: null,
    loginMethod: "test",
    role: "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

describeWithMysql("قائمة المراجعة صفحات بمؤشر", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  it("صفحة من 30، ثم الباقي بالمؤشر بلا تكرار ولا فقد، بالترتيب الأحدث أولًا، وبلا أعمدة JSON الثقيلة", async () => {
    const total = REVIEW_QUEUE_PAGE_SIZE + 5;
    const base = Date.now() - total * 60_000;
    // نصف الطلبات بوقت تحديث واحد، فيُختبر ترتيب id عند التساوي داخل المؤشر.
    await database.db.insert(supportApplications).values(
      Array.from({ length: total }, (_, index) => ({
        referenceCode: `RQ-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: { note: "إجابة لا تظهر في القائمة" },
        requestStatus: "submitted" as const,
        submittedAt: new Date(),
        stateVersion: 1,
        updatedAt: new Date(index % 2 ? base : base + index * 60_000),
      }))
    );
    const researcher = applicationsRouter.createCaller(
      context(seed.users.researcher, ["researcher"])
    );
    const first = await researcher.reviewQueue();
    expect(first.items).toHaveLength(REVIEW_QUEUE_PAGE_SIZE);
    expect(first.nextCursor).toMatch(/^\d+:\d+$/);
    const second = await researcher.reviewQueue({ cursor: first.nextCursor! });
    expect(second.nextCursor).toBeNull();
    const rows = [...first.items, ...second.items].map(row => row.application);
    expect(new Set(rows.map(row => row.id)).size).toBe(total);
    const order = rows.map(row => [new Date(row.updatedAt).getTime(), row.id] as const);
    expect(order).toEqual([...order].sort((a, b) => b[0] - a[0] || b[1] - a[1]));
    for (const key of [
      "applicantData",
      "verifiedData",
      "answerProvenance",
      "resubmissionStatement",
    ])
      expect(Object.keys(rows[0]), key).not.toContain(key);
    expect(Object.keys(rows[0])).toEqual(
      expect.arrayContaining(["id", "referenceCode", "state", "requestStatus", "updatedAt"])
    );
    await expect(researcher.reviewQueue({ cursor: "غير صالح" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
