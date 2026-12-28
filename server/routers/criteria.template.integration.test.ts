/**
 * criteria.createFromTemplate على MySQL حقيقية. المسودة المنشأة تجتاز draftSaveIssue نفسه الذي
 * يحمي createDraft، ومنع التكرار في القاعدة حتى بلا policyId، والقالب 3 معطّل بسببه.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { PROGRAM_TEMPLATES, type TemplateParams } from "@shared/programTemplates";
import {
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  fieldDefinitions,
  policyDraftCreations,
  supportTypes,
  systemAuditEvents,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `tpl-${id}`,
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

const scoreParams: TemplateParams = {
  threshold: 55,
  factors: [
    {
      id: "income",
      label: "الدخل",
      dictionaryKey: "monthlyIncome",
      kind: "numeric_band",
      valueSchema: { unit: "SAR", precision: 2, min: 0 },
      bands: [
        {
          id: "low",
          label: "أقل من ألف",
          sourceText: "أقل من 1000",
          min: 0,
          max: 1000,
          points: 60,
        },
        { id: "high", label: "ألف فأكثر", sourceText: "1000 فأكثر", min: 1000, points: 20 },
      ],
    },
  ],
  benefit: { type: "fixed", fixedAmount: 700 },
};
const committeeParams: TemplateParams = {
  benefit: { type: "committee_amount_within_cap", capAmount: 5000 },
};
const PARAMS: Record<number, TemplateParams> = {
  1: scoreParams,
  2: committeeParams,
  4: { ...committeeParams, itemTypes: ["furniture"] },
  5: committeeParams,
};

describeWithMysql("إنشاء مسودة من قالب", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let typeId: number;
  const officer = () =>
    criteriaRouter.createCaller(context(seed.users.policy_officer, ["policy_officer"]));
  const create = (templateId: number, overrides: Record<string, unknown> = {}) =>
    officer().createFromTemplate({
      supportTypeId: typeId,
      templateId,
      name: "برنامج تجريبي",
      changeSummary: "مسودة من قالب",
      params: PARAMS[templateId] ?? {},
      idempotencyKey: randomUUID(),
      ...overrides,
    } as never);
  const policiesOfType = (id = typeId) =>
    database.db.select().from(criteriaPolicies).where(eq(criteriaPolicies.supportTypeId, id));
  const allVersions = () => database.db.select().from(criteriaPolicyVersions);

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    typeId = Number(
      (
        await database.db.insert(supportTypes).values({
          code: `tpl_${randomUUID().slice(0, 8)}`,
          name: "برنامج جديد",
          description: "نوع دعم لاختبار القوالب",
        })
      )[0].insertId
    );
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
      valueSchema: { type: "decimal", currency: "SAR", precision: 2 },
    });
  });

  it("القوالب 1 و2 و4 و5 تُنشأ مسودات تجتاز فحص الحفظ، بمنفعتها وسير العمل الافتراضي، ولا أثر لها في الطلبات", async () => {
    for (const id of [1, 2, 4, 5]) {
      const result = await create(id, { name: `برنامج ${id}` });
      expect(result).toMatchObject({ versionNumber: 1, replayed: false });
      const version = (
        await database.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, result.versionId))
      )[0];
      expect(version).toMatchObject({
        status: "draft",
        createdByUserId: seed.users.policy_officer,
      });
      expect(version.fieldSchema).toMatchObject({ traceabilityVersion: 1 });
      expect(version.workflowSchema).toMatchObject({
        evidence: expect.any(Object),
        entitlement: expect.any(Object),
      });
      const rule = (
        await database.db
          .select()
          .from(benefitRules)
          .where(eq(benefitRules.policyVersionId, result.versionId))
      )[0];
      expect(rule.benefitType).toBe(id === 1 ? "fixed" : "committee_amount_within_cap");
      expect(rule[id === 1 ? "fixedAmount" : "capAmount"]).toBe(id === 1 ? "700.00" : "5000.00");
    }
    expect((await policiesOfType()).map(item => item.name).sort()).toEqual([
      "برنامج 1",
      "برنامج 2",
      "برنامج 4",
      "برنامج 5",
    ]);
    const five = await create(5, { name: "برنامج طارئ" });
    expect(five.notices.join(" ")).toMatch(/التفويض بالقرار دون لجنة غير متاح بعد/);
    const events = await database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "policy_draft_created_from_template"));
    expect(events.length).toBe(5);
  });

  it("القالب 1: حد النقاط من المدخل وحده (لا 60 مخترعة)، وبلا جداول، والمقياس غائب", async () => {
    const result = await create(1);
    const version = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, result.versionId))
    )[0];
    const rule = version.ruleSchema as {
      scoring: Record<string, unknown>;
      tables: unknown[];
      amountPolicy?: unknown;
    };
    expect(rule.scoring).toEqual({ threshold: 55 });
    expect(rule.tables).toEqual([]);
    expect(rule.amountPolicy).toBeUndefined();
  });

  it("المدقق الثلاثي لا يجد خطأ يمنع الحفظ في أي قالب جديد", async () => {
    for (const id of [1, 2, 4, 5]) {
      const result = await create(id, { name: `برنامج ${id}` });
      const findings = await officer().validateDraft({ versionId: result.versionId });
      expect(
        findings.filter(item => item.severity === "error" && item.stage !== "publish"),
        `القالب ${id}`
      ).toEqual([]);
    }
  });

  it("القالب 3 BAD_REQUEST بسببه ولا يُنشأ شيء، وكل ما يمنع الحفظ يُرفض عند الإنشاء بلا أثر", async () => {
    expect(PROGRAM_TEMPLATES[2].enabled).toBe(false);
    await expect(create(3)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("غير متاح بعد"),
    });
    await expect(
      create(1, { params: { ...scoreParams, threshold: undefined } })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("النقاط المطلوبة للقبول"),
    }); // اسم الحقل في المسرد
    await expect(
      create(2, { params: { benefit: { type: "committee_amount_within_cap" } } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("سقف") });
    // حد أعلى من أعلى نتيجة ممكنة يمنع الحفظ: يرفضه draftSaveIssue نفسه.
    await expect(create(1, { params: { ...scoreParams, threshold: 500 } })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    // مفهوم قاموس غير موجود يمنع الحفظ.
    await expect(
      create(1, {
        params: {
          ...scoreParams,
          factors: [{ ...scoreParams.factors![0], dictionaryKey: "missingConcept" }],
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await policiesOfType()).toEqual([]);
    expect((await allVersions()).length).toBe(1);
    expect(await database.db.select().from(policyDraftCreations)).toEqual([]);
  });

  it("نوع دعم غير موجود أو مؤرشف يُرفض بلا أثر", async () => {
    await expect(create(2, { supportTypeId: 99999999 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await database.db
      .update(supportTypes)
      .set({ isArchived: 1 })
      .where(eq(supportTypes.id, typeId));
    await expect(create(2)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await policiesOfType()).toEqual([]);
  });

  it("على معيار قائم: النسخة التالية في المعيار نفسه، ولا نقل إلى نوع دعم آخر", async () => {
    const result = await create(2, {
      supportTypeId: seed.supportTypeId,
      policyId: seed.policyId,
      name: "اسم جديد",
    });
    expect(result).toMatchObject({ policyId: seed.policyId, versionNumber: 2 });
    expect(
      (
        await database.db
          .select()
          .from(criteriaPolicies)
          .where(eq(criteriaPolicies.id, seed.policyId))
      )[0].name
    ).toBe("اسم جديد");
    await expect(
      create(2, { supportTypeId: typeId, policyId: seed.policyId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("إعادة الطلب نفسه (المفتاح والمدخل) تعيد النتيجة نفسها، والمفتاح بمدخل مختلف CONFLICT", async () => {
    const key = randomUUID();
    const first = await create(2, { idempotencyKey: key });
    const replay = await create(2, { idempotencyKey: key });
    expect(replay).toMatchObject({
      versionId: first.versionId,
      policyId: first.policyId,
      replayed: true,
    });
    await expect(create(2, { idempotencyKey: key, name: "اسم مختلف" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(create(5, { idempotencyKey: key })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await policiesOfType()).toHaveLength(1);
  });

  it("طلبات متزامنة بالمفتاح نفسه وبلا policyId تنتج معيارًا واحدًا ونسخة واحدة", async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => create(2, { idempotencyKey: key }))
    );
    expect(new Set(results.map(item => item.versionId)).size).toBe(1);
    expect(new Set(results.map(item => item.policyId)).size).toBe(1);
    expect(await policiesOfType()).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(and(eq(criteriaPolicyVersions.policyId, results[0].policyId)))
    ).toHaveLength(1);
    expect(await database.db.select().from(policyDraftCreations)).toHaveLength(1);
  });

  it("من لا يملك policy.edit يُمنع", async () => {
    const researcher = criteriaRouter.createCaller(context(seed.users.researcher, ["researcher"]));
    await expect(
      researcher.createFromTemplate({
        supportTypeId: typeId,
        templateId: 2,
        name: "برنامج",
        changeSummary: "مسودة من قالب",
        params: committeeParams,
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
