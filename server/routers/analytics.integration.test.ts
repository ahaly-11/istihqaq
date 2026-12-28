/**
 * مؤشرات الطلبات على MySQL حقيقية. الاستثناء ليس حالة للطلب (الحالة exception_review حُذفت في الهجرة 0017)،
 * فيُعرَّف بنوعين منفصلين:
 *   exceptionCount        قرارات «اعتماد استثناء مسبب» السارية: طلب محسوم وقراره الحالي (currentDecisionId) exception_approved.
 *   exceptionStudyCount   إحالات استثناء تحت الدراسة: طلب مقدَّم له مهمة أثر استثناء مفتوحة (effectKey 'exception:…' أو عنوانها القديم).
 */
import { beforeEach, expect, it } from "vitest";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import {
  applicationDecisions,
  applicationEvaluations,
  caseStudyTasks,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { LEGACY_EFFECT_TASK_TITLES, effectTaskKeys } from "../workflow/effectTasks";
import { analyticsRouter } from "./analytics";

const contextFor = (id: number, roles: string[]): TrpcContext => ({
  user: {
    id,
    openId: `u${id}`,
    name: "موظف",
    email: null,
    loginMethod: "password",
    role: "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  } as unknown as TrpcContext["user"],
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

describeWithMysql("analytics.overview: إعادة تعريف مؤشر الاستثناء على المحاور", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const createApplication = async (
    values: Partial<typeof supportApplications.$inferInsert> = {}
  ) => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-A-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: {},
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      ...values,
    });
    return Number(created[0].insertId);
  };
  const decide = async (
    applicationId: number,
    result: "approved" | "exception_approved" | "rejected",
    current = true
  ) => {
    const created = await database.db.insert(applicationDecisions).values({
      applicationId,
      policyVersionId: seed.policyVersionId,
      result,
      decisionReason: "سبب قرار موثق للاختبار",
      exceptionReason: result === "exception_approved" ? "سبب استثناء موثق" : null,
      decidedByUserId: seed.users.committee_chair,
    });
    const decisionId = Number(created[0].insertId);
    if (current)
      await database.raw.query(
        "UPDATE support_applications SET currentDecisionId = ? WHERE id = ?",
        [decisionId, applicationId]
      );
    return decisionId;
  };
  const task = (applicationId: number, values: Partial<typeof caseStudyTasks.$inferInsert>) =>
    database.db.insert(caseStudyTasks).values({
      applicationId,
      taskType: "human_judgment",
      title: "مهمة",
      instructions: "تعليمات",
      createdByUserId: seed.users.researcher,
      ...values,
    });
  const overview = (roles = ["committee_chair"]) =>
    analyticsRouter.createCaller(contextFor(seed.users.committee_chair, roles)).overview();

  it("exceptionCount يعد القرارات السارية «اعتماد استثناء» فقط، لا القرار الذي حل محله غيره ولا الاعتماد العادي", async () => {
    const current = await createApplication({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await decide(current, "exception_approved");
    // قرار استثناء قديم حل محله قرار بديل بعد إعادة فتح: القرار الحالي «اعتماد» عادي.
    const replaced = await createApplication({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await decide(replaced, "exception_approved", false);
    await decide(replaced, "approved");
    // أُعيد فتحه ولم يُحسم بعد: لم يعد محسومًا، فلا يُعد استثناءً ساريًا ولو بقي مؤشر القرار.
    const reopened = await createApplication({
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      deliberationStatus: "needs_represent",
    });
    await decide(reopened, "exception_approved");
    const result = await overview();
    expect(result.exceptionCount).toBe(1);
  });

  it("exceptionStudyCount يعد الطلبات المقدمة التي لها مهمة استثناء مفتوحة مرة واحدة لكل طلب، بالمفتاح أو بالعنوان القديم", async () => {
    const keyed = await createApplication();
    await task(keyed, {
      effectKey: effectTaskKeys.exception(seed.policyVersionId, "حالة طارئة"),
      title: LEGACY_EFFECT_TASK_TITLES.exception("حالة طارئة"),
      status: "open",
    });
    await task(keyed, {
      effectKey: effectTaskKeys.exception(seed.policyVersionId, "إعاقة"),
      title: LEGACY_EFFECT_TASK_TITLES.exception("إعاقة"),
      status: "in_progress",
    });
    const legacy = await createApplication();
    await task(legacy, {
      title: LEGACY_EFFECT_TASK_TITLES.exception("دخل خارج الشرائح"),
      status: "open",
    });
    // لا تُعد: مهمة استثناء مغلقة، وإحالة ليست استثناءً، وطلب محسوم، وطلب مغلق إداريًا.
    const closedTask = await createApplication();
    await task(closedTask, {
      effectKey: effectTaskKeys.exception(seed.policyVersionId, "مغلقة"),
      status: "completed",
    });
    const referral = await createApplication();
    await task(referral, {
      effectKey: effectTaskKeys.ruleEffect(seed.policyVersionId, "rent", "referral"),
      title: LEGACY_EFFECT_TASK_TITLES.referral("الإيجار"),
      status: "open",
    });
    const decided = await createApplication({
      state: "rejected",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await task(decided, {
      effectKey: effectTaskKeys.exception(seed.policyVersionId, "بعد القرار"),
      status: "open",
    });
    const closed = await createApplication({
      state: "closed",
      requestStatus: "administratively_closed",
      verificationStatus: "incomplete",
    });
    await task(closed, {
      title: LEGACY_EFFECT_TASK_TITLES.exception("مغلق إداريًا"),
      status: "open",
    });
    const result = await overview();
    expect(result.exceptionStudyCount).toBe(2);
    expect(result.exceptionCount).toBe(0);
  });

  it("يحفظ بقية المؤشرات: الإجمالي وحسب النوع والحالة ومتوسط النتيجة (القيمة الفارغة صفر)", async () => {
    const second = await database.db
      .insert(supportTypes)
      .values({ code: `second_${Date.now()}`, name: "سداد إيجار (بذرة)", description: "نوع ثان" });
    const secondTypeId = Number(second[0].insertId);
    const first = await createApplication();
    await createApplication({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
    });
    await createApplication({
      supportTypeId: secondTypeId,
      state: "draft",
      requestStatus: "draft",
      verificationStatus: "not_started",
    });
    const evaluation = {
      applicationId: first,
      policyVersionId: seed.policyVersionId,
      dataSnapshot: {},
      factorResults: [],
      outcome: "eligible" as const,
      explanation: "تقييم",
    };
    await database.db.insert(applicationEvaluations).values([
      { ...evaluation, totalScore: "70" },
      { ...evaluation, totalScore: "45.5" },
      { ...evaluation, totalScore: null },
    ]);
    const result = await overview(["auditor"]);
    expect(result.totalApplications).toBe(3);
    expect(result.byType).toEqual({ "نفقة (بذرة)": 2, "سداد إيجار (بذرة)": 1 });
    expect(result.byState).toEqual({ under_review: 1, approved: 1, draft: 1 });
    expect(result.averageScore).toBe(38.5);
  });

  it("قاعدة فارغة: كل المؤشرات صفر ولا قسمة على صفر", async () => {
    expect(await overview()).toEqual({
      totalApplications: 0,
      byType: {},
      byState: {},
      exceptionCount: 0,
      exceptionStudyCount: 0,
      averageScore: 0,
    });
  });

  it("يُتاح لكل من يحمل analytics.read ويُرفض غيره (يحل محل اختبار السلاسل المحاكاة في audit.integration.test.ts)", async () => {
    for (const roles of [
      ["auditor"],
      ["approval_authority"],
      ["committee_chair"],
      ["policy_officer"],
    ])
      await expect(overview(roles)).resolves.toMatchObject({ totalApplications: 0 });
    for (const roles of [
      ["system_admin"],
      ["researcher"],
      ["finance"],
      ["committee_member"],
      ["proxy_applicant"],
      ["applicant"],
    ])
      await expect(overview(roles)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: FORBIDDEN_PERMISSION_MESSAGE,
      });
  });
});
