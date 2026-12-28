/**
 * حالة الأتمتة لكل منتج وقاعدة المنفعة في المسودة والنشر، على MySQL حقيقية.
 *  - criteria.automationStatus: للنسخة النشطة لكل منتج وقاعدة منفعتها، من بنود السجل الحاجبة (loadDecisionCodeStatuses)، ورمزا حاجبان
 *    حتى الحسم ولو أُفرج عنهما. بلا بيانات طلب. والنسخ مكتوبة في الاختبار بقائمتي pendingDecisions كما هما تمامًا
 *    (لا من القالب، لأن القالب يُعدَّل بالتوازي)، وببذور السجل كما هي. وبنود المبلغ والإيجار محسومة في البذور منذ الحسم، فيعيدها
 *    registerBeforeResolution إلى حالتها قبله حيث تُختبر آلية الحجب والإفراج.
 *  - criteria.createDraft/updateDraft: مدخل قاعدة المنفعة الواحد (benefitRuleFields من benefits.ts) بالأنواع السبعة، وvalidateBenefitRule.
 *  - criteria.publish: benefit_table_missing لنسخة قاعدتها «مبلغ من الجدول» بلا جدول مبلغ، أو «تصنيف مشروط» بلا جدول تصنيف.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  activeSupportTypePolicies,
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  institutionalDecisions,
  supportTypes,
} from "../../drizzle/schema";
import { DECISION_TITLES_AR } from "@shared/decisionTitles";
import type { Role } from "@shared/permissions";
import { seedDecisionRegister } from "../../scripts/seed-decision-register";
import { policyTemplates } from "../rulesEngine";
import { describeWithMysql, MINI_FIELD_SCHEMA, useTestDatabase, type MiniSeed } from "../test/db";
import { contextFor } from "./applicationFlow.contexts.support";
import { registerBeforeResolution } from "./applicationFlow.decision.support";
import { criteriaRouter } from "./criteria";
import { decisionRegisterRouter } from "./decisionRegister";

/** رموز الشرائح باقية ويُضاف رمز المبلغ. */
const NAFAQA_PENDING = [
  { code: "band-income-ceiling", affects: ["factors.income"] },
  { code: "band-zero-dependents", affects: ["factors.dependents"] },
  { code: "band-minimum-age", affects: ["factors.age"] },
  { code: "nafaqa-minimum-amount", affects: ["amount.approved"] },
  { code: "nafaqa-multiplier", affects: ["amount.approved"] },
];
const RENT_PENDING = [
  { code: "band-income-ceiling", affects: ["factors.income"] },
  { code: "band-zero-dependents", affects: ["factors.dependents"] },
  { code: "band-minimum-age", affects: ["factors.age"] },
  { code: "rent-cap", affects: ["amount.approved"] },
  { code: "rent-half-order", affects: ["amount.approved"] },
];
const BANDS = ["band-income-ceiling", "band-zero-dependents", "band-minimum-age"];

describeWithMysql("حالة الأتمتة وقاعدة المنفعة في المسودة والنشر", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const criteria = (id: number, roles: Role[]) =>
    criteriaRouter.createCaller(contextFor(id, roles));
  const officer = () => criteria(seed.users.policy_officer, ["policy_officer"]);
  const authority = () => criteria(seed.users.approval_authority, ["approval_authority"]);
  const register = () =>
    decisionRegisterRouter.createCaller(contextFor(seed.users.authority2, ["approval_authority"]));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    await seedDecisionRegister(t.db);
  });

  /** منتج بنسخة منشورة نشطة، بقائمة pendingDecisions مكتوبة تمامًا، وقاعدة منفعة اختيارية. */
  async function product(
    name: string,
    pendingDecisions: Array<{ code: string; affects: string[] }>,
    benefitType: "table_lookup" | "classification_conditional" | null
  ) {
    const supportTypeId = Number(
      (
        await t.db.insert(supportTypes).values({
          code: `w4_${randomUUID().slice(0, 8)}`,
          name,
          description: "منتج لاختبار حالة الأتمتة",
        })
      )[0].insertId
    );
    const policyId = Number(
      (await t.db.insert(criteriaPolicies).values({ supportTypeId, name: `سياسة ${name}` }))[0]
        .insertId
    );
    const now = new Date();
    const versionId = Number(
      (
        await t.db.insert(criteriaPolicyVersions).values({
          policyId,
          versionNumber: 1,
          status: "published",
          effectiveFrom: now,
          publishedAt: now,
          createdByUserId: seed.users.policy_officer,
          updatedByUserId: seed.users.policy_officer,
          fieldSchema: MINI_FIELD_SCHEMA,
          ruleSchema: { schemaVersion: 2, pendingDecisions },
          explanationSchema: { summary: name },
        })
      )[0].insertId
    );
    await t.db
      .insert(activeSupportTypePolicies)
      .values({ supportTypeId, policyVersionId: versionId });
    if (benefitType)
      await t.db.insert(benefitRules).values({
        policyVersionId: versionId,
        benefitType,
        capAmount: benefitType === "classification_conditional" ? "24000.00" : null,
        sourceFieldKey: benefitType === "classification_conditional" ? "annualRent" : null,
        period: benefitType === "table_lookup" ? "monthly" : "annual",
        formulaSchema: { kind: benefitType },
        recipientType: benefitType === "table_lookup" ? "applicant" : "landlord",
        recipientVerificationRequired: 1,
        dualApprovalRequired: 1,
      });
    return { supportTypeId, versionId };
  }
  const statusOf = async (supportTypeId: number) =>
    (await officer().automationStatus()).find(row => row.supportTypeId === supportTypeId)!;
  const release = (code: string) =>
    register().setBlocking({
      code,
      blocksAutomation: false,
      reason: "مسار دراسة بشرية معلن حتى الحسم.",
    });
  const resolve = (code: string) => {
    const past = new Date(Date.now() - 60_000);
    return t.db
      .update(institutionalDecisions)
      .set({
        status: "resolved",
        blocksAutomation: 0,
        effectiveFrom: past,
        approvedAt: past,
        approvedByUserId: seed.users.authority2,
        resolutionAr: "حُسم في الاختبار.",
      })
      .where(eq(institutionalDecisions.code, code));
  };

  it("النفقة: بعد حسم nafaqa-minimum-amount وnafaqa-multiplier «مؤتمت جزئيًا» برموز الشرائح الثلاثة وحدها ولو بقي رمزا المبلغ في قائمة النسخة؛ وفي سجل قبل الحسم برموز الشرائح وnafaqa-minimum-amount وnafaqa-multiplier في المبلغ، وبعد إفراجهما تبقى جزئية بالشرائح، وبعد إفراج الشرائح «مؤتمت»", async () => {
    const nafaqa = await product("نفقة", NAFAQA_PENDING, "table_lookup");
    const decided = await statusOf(nafaqa.supportTypeId);
    expect(decided).toMatchObject({
      supportTypeName: "نفقة",
      policyVersionId: nafaqa.versionId,
      status: "partial",
    });
    expect(decided.blocked).toEqual(
      BANDS.map(code => ({ code, titleAr: expect.any(String), parts: ["eligibility"] }))
    );

    await registerBeforeResolution(t.db, "nafaqa-minimum-amount", "nafaqa-multiplier");
    const first = await statusOf(nafaqa.supportTypeId);
    expect(first).toMatchObject({ status: "partial" });
    expect(first.blocked).toEqual([
      ...BANDS.map(code => ({ code, titleAr: expect.any(String), parts: ["eligibility"] })),
      {
        code: "nafaqa-minimum-amount",
        titleAr: DECISION_TITLES_AR["nafaqa-minimum-amount"],
        parts: ["amount"],
      },
      {
        code: "nafaqa-multiplier",
        titleAr: DECISION_TITLES_AR["nafaqa-multiplier"],
        parts: ["amount"],
      },
    ]);
    await release("nafaqa-minimum-amount");
    await release("nafaqa-multiplier");
    const second = await statusOf(nafaqa.supportTypeId);
    expect(second.status).toBe("partial");
    expect(second.blocked.map(item => item.code)).toEqual(BANDS);
    for (const code of BANDS) await release(code);
    expect(await statusOf(nafaqa.supportTypeId)).toMatchObject({
      status: "automated",
      blocked: [],
    });
  });

  it("الإيجار: بعد حسم rent-cap وrent-half-order «مؤتمت جزئيًا» بالشرائح وحدها؛ وفي سجل قبل الحسم الإفراج عن rent-cap لا يفتح ريال الإيجار فتبقى جزئية به، وبعد حسم rent-cap وrent-half-order وإفراج الشرائح «مؤتمت»", async () => {
    const rent = await product("إيجار", RENT_PENDING, "classification_conditional");
    const decided = await statusOf(rent.supportTypeId);
    expect(decided).toMatchObject({ status: "partial" });
    expect(decided.blocked.map(item => item.code)).toEqual(BANDS);

    await registerBeforeResolution(t.db, "rent-cap", "rent-half-order");
    const before = await statusOf(rent.supportTypeId);
    expect(before.status).toBe("partial");
    expect(before.blocked.map(item => item.code)).toEqual([
      ...BANDS,
      "rent-cap",
      "rent-half-order",
    ]);
    await release("rent-cap");
    const released = await statusOf(rent.supportTypeId);
    expect(released.status).toBe("partial");
    expect(released.blocked.map(item => item.code)).toEqual([
      ...BANDS,
      "rent-cap",
      "rent-half-order",
    ]);
    await resolve("rent-cap");
    await resolve("rent-half-order");
    for (const code of BANDS) await release(code);
    expect(await statusOf(rent.supportTypeId)).toMatchObject({ status: "automated", blocked: [] });
  });

  it("رمز حاجب على شرط يمس كل طلب في المنتج «دراسة بشرية»، ومنتج بلا نسخة نشطة بلا رقم نسخة", async () => {
    const study = await product(
      "منتج بشرط معلّق",
      [{ code: "probe-98-condition", affects: ["conditions.c1"] }],
      null
    );
    expect(await statusOf(study.supportTypeId)).toMatchObject({
      status: "human_study",
      blocked: [{ code: "probe-98-condition", parts: ["eligibility"] }],
    });
    const bare = Number(
      (
        await t.db.insert(supportTypes).values({
          code: `w4_${randomUUID().slice(0, 8)}`,
          name: "منتج بلا نسخة",
          description: "بلا سياسة نشطة",
        })
      )[0].insertId
    );
    expect(await statusOf(bare)).toMatchObject({
      policyVersionId: null,
      status: "human_study",
      blocked: [],
    });
  });

  it("حالة الأتمتة لا تحمل بيانات طلب، ولا يقرؤها بلا صلاحية قراءة السياسات", async () => {
    await product("نفقة", NAFAQA_PENDING, "table_lookup");
    const rows = await officer().automationStatus();
    for (const row of rows)
      expect(Object.keys(row).sort()).toEqual([
        "blocked",
        "policyVersionId",
        "status",
        "supportTypeId",
        "supportTypeName",
      ]);
    await expect(
      criteria(seed.users.applicant, ["applicant"]).automationStatus()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // ── قاعدة المنفعة في المسودة والنشر ──

  const draftInput = (
    benefitRule: NonNullable<
      Parameters<ReturnType<typeof officer>["createDraft"]>[0]["benefitRule"]
    >,
    ruleSchema: Record<string, unknown> = policyTemplates.nafaqa as unknown as Record<
      string,
      unknown
    >
  ) =>
    ({
      supportTypeId: seed.supportTypeId,
      policyId: seed.policyId,
      name: "سياسة البذرة",
      changeSummary: "مسودة بقاعدة منفعة من الأنواع الجديدة",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema,
      explanationSchema: { summary: "مسودة" },
      benefitRule,
    }) as Parameters<ReturnType<typeof officer>["createDraft"]>[0];

  it("مدخل قاعدة المنفعة في المسودة بالأنواع السبعة والدائن والفترة وترتيب النصف، وvalidateBenefitRule: التصنيف المشروط بلا سقف مقبول (حسم rent-cap)، وبلا مفتاح قيمة العقد أو بسقف سالب مرفوض", async () => {
    const { versionId } = await officer().createDraft(
      draftInput({ benefitType: "table_lookup", period: "monthly", recipientType: "applicant" })
    );
    expect(
      (await t.db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, versionId)))[0]
    ).toMatchObject({ benefitType: "table_lookup", period: "monthly", currency: "SAR" });
    const rent = await officer().createDraft(
      draftInput({
        benefitType: "classification_conditional",
        sourceFieldKey: "annualRent",
        capAmount: 24000,
        halfOrder: "min_of_half",
        recipientType: "landlord",
        period: "annual",
      })
    );
    expect(
      (
        await t.db
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, rent.versionId))
      )[0]
    ).toMatchObject({
      benefitType: "classification_conditional",
      capAmount: "24000.00",
      formulaSchema: expect.objectContaining({
        kind: "classification_conditional",
        halfOrder: "min_of_half",
      }),
    });
    // حسم rent-cap: «قيمة العقد كاملة أو نصفها» بلا سقف إضافي، فالقاعدة بلا سقف صالحة، ومفتاح قيمة العقد إلزامي.
    const uncapped = await officer().createDraft(
      draftInput({
        benefitType: "classification_conditional",
        sourceFieldKey: "annualContractRent",
        recipientType: "landlord",
        period: "annual",
      })
    );
    expect(
      (
        await t.db
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, uncapped.versionId))
      )[0]
    ).toMatchObject({
      benefitType: "classification_conditional",
      sourceFieldKey: "annualContractRent",
      capAmount: null,
      recipientType: "landlord",
      period: "annual",
    });
    await expect(
      officer().createDraft(
        draftInput({
          benefitType: "classification_conditional",
          recipientType: "landlord",
          period: "annual",
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("مفتاح") });
    await expect(
      officer().createDraft(
        draftInput({
          benefitType: "classification_conditional",
          sourceFieldKey: "annualContractRent",
          capAmount: -1,
          recipientType: "landlord",
          period: "annual",
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // بلا مستلم يصير الافتراض «applicant»، فتُرفض قاعدة ريال الإيجار؛ وكذلك مستلم غير المؤجر في التعديل.
    await expect(
      officer().createDraft(
        draftInput({
          benefitType: "classification_conditional",
          sourceFieldKey: "annualRent",
          capAmount: 24000,
          period: "annual",
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المؤجر") });
    await expect(
      officer().updateDraft({
        ...draftInput({
          benefitType: "classification_conditional",
          sourceFieldKey: "annualRent",
          capAmount: 24000,
          period: "annual",
          recipientType: "creditor",
        }),
        versionId: rent.versionId,
      } as Parameters<ReturnType<typeof officer>["updateDraft"]>[0])
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المؤجر") });
    expect(
      (
        await t.db
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, rent.versionId))
      )[0]
    ).toMatchObject({ recipientType: "landlord" });
    await expect(
      officer().updateDraft({
        ...draftInput({
          benefitType: "committee_amount_within_cap",
          capAmount: 35000,
          period: "one_time",
          recipientType: "creditor",
        }),
        versionId,
      } as Parameters<ReturnType<typeof officer>["updateDraft"]>[0])
    ).resolves.toMatchObject({ success: true });
    expect(
      (await t.db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, versionId)))[0]
    ).toMatchObject({
      benefitType: "committee_amount_within_cap",
      recipientType: "creditor",
      capAmount: "35000.00",
      period: "one_time",
    });
  });

  it("benefit_table_missing: لا تُنشر نسخة قاعدتها «مبلغ من الجدول» بلا جدول مبلغ، ويظهر الرمز في التدقيق، ويغيب عن نسخة فيها جدول مبلغ", async () => {
    const { versionId } = await officer().createDraft(
      draftInput({ benefitType: "table_lookup", period: "monthly", recipientType: "applicant" })
    );
    expect((await officer().validateDraft({ versionId })).map(finding => finding.code)).toContain(
      "benefit_table_missing"
    );
    await expect(authority().publish({ versionId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("جدول مبلغ"),
    });
    expect(
      (
        await t.db
          .select({ status: criteriaPolicyVersions.status })
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, versionId))
      )[0].status
    ).toBe("draft");
    const withTable = Number(
      (
        await t.db.insert(criteriaPolicyVersions).values({
          policyId: seed.policyId,
          versionNumber: 90,
          status: "draft",
          createdByUserId: seed.users.policy_officer,
          updatedByUserId: seed.users.policy_officer,
          changeSummary: "مسودة بجدول مبلغ",
          fieldSchema: MINI_FIELD_SCHEMA,
          ruleSchema: {
            ...policyTemplates.nafaqa,
            tables: [{ id: "nafaqa_amount", kind: "amount" }],
          },
          explanationSchema: { summary: "مسودة" },
        })
      )[0].insertId
    );
    await t.db.insert(benefitRules).values({
      policyVersionId: withTable,
      benefitType: "table_lookup",
      period: "monthly",
      formulaSchema: { kind: "table_lookup" },
      recipientType: "applicant",
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
    });
    expect(
      (await officer().validateDraft({ versionId: withTable })).map(finding => finding.code)
    ).not.toContain("benefit_table_missing");
  });
});
