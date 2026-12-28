/** نتائج الحقول على MySQL حقيقية: مسودة غير مكتملة بطبيعة البناء (اختيار بلا خيارات) تُحفظ، والنشر يرفضها؛ والخطأ البنيوي يرفض الحفظ. */
import { beforeEach, expect } from "vitest";
import { it } from "vitest";
import type { TrpcContext } from "../_core/context";
import { policyTemplates } from "../rulesEngine";
import { describeWithMysql, MINI_FIELD_SCHEMA, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";

const ctx = (id: number, role: "policy_officer" | "approval_authority"): TrpcContext => ({
  user: {
    id,
    openId: `ff-${id}`,
    name: `مستخدم ${id}`,
    email: null,
    loginMethod: "test",
    role: "staff",
    roles: [role],
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});
const field = (extra: Record<string, unknown>) => ({
  id: "housing",
  dictionaryKey: "",
  label: "السكن",
  stage: "applicant",
  required: true,
  ...extra,
});

describeWithMysql("نتائج الحقول عند الحفظ والنشر", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });
  const input = (fields: unknown[]) => ({
    supportTypeId: seed.supportTypeId,
    name: "مسودة المعالج",
    changeSummary: "حفظ وسط المعالج",
    fieldSchema: { ...MINI_FIELD_SCHEMA, fields },
    ruleSchema: policyTemplates.nafaqa,
    explanationSchema: { summary: "ملخص" },
  });

  it("اختيار بلا خيارات: يُحفظ، ثم يرفضه النشر برسالة الخيارات", async () => {
    const officer = criteriaRouter.createCaller(ctx(seed.users.policy_officer, "policy_officer"));
    const created = await officer.createDraft(input([field({ answerType: "single_choice" })]));
    const versionId = (created as unknown as { versionId: number }).versionId;
    expect(versionId).toBeGreaterThan(0);
    const authority = criteriaRouter.createCaller(
      ctx(seed.users.approval_authority, "approval_authority")
    );
    await expect(authority.publish({ versionId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("بلا خيارات"),
    });
  });

  it("نوع إجابة مجهول: يُرفض الحفظ نفسه", async () => {
    const officer = criteriaRouter.createCaller(ctx(seed.users.policy_officer, "policy_officer"));
    await expect(
      officer.createDraft(input([field({ answerType: "colour" })]))
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("غير معروف") });
  });
});
