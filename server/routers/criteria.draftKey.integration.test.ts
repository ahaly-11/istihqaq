/**
 * حفظ المحرر عند كل «التالي» يمر بـ criteria.createDraft بمفتاح منع تكرار. على MySQL حقيقية:
 *  - مسودة فارغة (بلا عوامل ولا حد نقاط ولا مصادر) تُحفظ، فيبدأ المعالج دون قيم مفترضة.
 *  - سؤال عادي بلا عامل يُحفظ في نموذج الحقول، وسؤال اختيار بلا خيارات يُحفظ ويمنعه النشر وحده (مرحلة publish ووسم خطوة الأسئلة).
 *  - المفتاح نفسه بالمدخل نفسه يعيد المسودة نفسها (إعادة المحاولة بعد فشل ملتبس)، وبمدخل مختلف CONFLICT، وطلبات متزامنة تنتج مسودة واحدة.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import {
  criteriaPolicies,
  criteriaPolicyVersions,
  policyDraftCreations,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `dk-${id}`,
    name: `مستخدم ${id}`,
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

describeWithMysql("حفظ مسودة المعالج بمفتاح منع تكرار", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const officer = () =>
    criteriaRouter.createCaller(context(seed.users.policy_officer, ["policy_officer"]));
  const blankRule = () => ({
    assessmentPattern: "score_threshold",
    conditions: [],
    controls: [],
    groups: [],
    tables: [],
    pendingDecisions: [],
    schemaVersion: 2,
    boundaryConvention: "lower_inclusive_upper_exclusive",
    scoring: {},
    factors: [],
    publicDecisionNote: "قراءة أولية.",
  });
  const payload = (overrides: Record<string, unknown> = {}) => ({
    supportTypeId: seed.supportTypeId,
    name: "برنامج المعالج",
    changeSummary: "إنشاء مسودة من المعالج",
    fieldSchema: { traceabilityVersion: 1, fields: [], requiredDocuments: [] },
    ruleSchema: blankRule(),
    explanationSchema: { mode: "safe-public-summary", publicDisclaimer: "قراءة أولية." },
    sources: [],
    benefitRule: null,
    workflowSchema: null,
    ...overrides,
  });
  const create = (overrides: Record<string, unknown> = {}) =>
    officer().createDraft(payload(overrides) as never);
  const policiesNamed = (name: string) =>
    database.db.select().from(criteriaPolicies).where(eq(criteriaPolicies.name, name));

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  it("المسودة الفارغة (بلا عوامل ولا حد ولا مصادر) تُحفظ، وسؤال عادي بلا عامل يبقى في نموذج الحقول", async () => {
    const blank = await create({ idempotencyKey: randomUUID() });
    expect(blank).toMatchObject({ versionNumber: expect.any(Number) });
    const plain = {
      id: "city",
      dictionaryKey: "city",
      label: "المدينة",
      stage: "applicant",
      required: true,
      answerType: "text",
      sectionAr: "بيانات السكن",
    };
    const second = await create({
      name: "برنامج بسؤال عادي",
      fieldSchema: { traceabilityVersion: 1, fields: [plain], requiredDocuments: [] },
    });
    const stored = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, second.versionId))
    )[0];
    expect(stored.fieldSchema).toMatchObject({ fields: [plain] });
    expect((stored.ruleSchema as { factors: unknown[] }).factors).toEqual([]);
  });

  it("سؤال اختيار بلا خيارات يُحفظ في المسودة ويمنعه النشر وحده، موسومًا بخطوة الأسئلة", async () => {
    // سؤال اختيار حر (بلا مفهوم قاموس يعلن خياراته): خياراته لم تُكتب بعد.
    const choice = {
      id: "housing",
      label: "السكن",
      stage: "applicant",
      required: true,
      answerType: "single_choice",
      sectionAr: "بيانات السكن",
    };
    const created = await create({
      name: "برنامج اختيار",
      fieldSchema: { traceabilityVersion: 1, fields: [choice], requiredDocuments: [] },
    });
    const findings = await officer().validateDraft({ versionId: created.versionId });
    const missing = findings.find(item => item.code === "field_options_missing");
    expect(missing).toMatchObject({ severity: "error", stage: "publish", step: "questions" });
  });

  it("المفتاح نفسه بالمدخل نفسه يعيد المسودة نفسها، وبمدخل مختلف CONFLICT، وبلا مفتاح تتعدد المسودات", async () => {
    const key = randomUUID();
    const first = await create({ idempotencyKey: key, name: "برنامج مفتاحه واحد" });
    const replay = await create({ idempotencyKey: key, name: "برنامج مفتاحه واحد" });
    expect(replay).toMatchObject({ versionId: first.versionId, policyId: first.policyId });
    await expect(create({ idempotencyKey: key, name: "اسم مختلف" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await policiesNamed("برنامج مفتاحه واحد")).toHaveLength(1);
    await create({ name: "بلا مفتاح" });
    await create({ name: "بلا مفتاح" });
    expect(await policiesNamed("بلا مفتاح")).toHaveLength(2);
  });

  it("طلبات متزامنة بالمفتاح نفسه تنتج مسودة واحدة (ضغطتان على «التالي»)", async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => create({ idempotencyKey: key, name: "ضغطات متزامنة" }))
    );
    expect(new Set(results.map(item => item.versionId)).size).toBe(1);
    expect(await policiesNamed("ضغطات متزامنة")).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(policyDraftCreations)
        .where(eq(policyDraftCreations.creationKey, key))
    ).toHaveLength(1);
  });

  it("رفض الحفظ (نوع دعم غير موجود) لا يترك صف منع تكرار ولا معيارًا", async () => {
    const key = randomUUID();
    await expect(
      create({ idempotencyKey: key, supportTypeId: 99999999, name: "مرفوضة" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await policiesNamed("مرفوضة")).toHaveLength(0);
    expect(
      await database.db
        .select()
        .from(policyDraftCreations)
        .where(eq(policyDraftCreations.creationKey, key))
    ).toHaveLength(0);
  });
});
