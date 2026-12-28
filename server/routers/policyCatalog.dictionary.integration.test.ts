/**
 * قاموس المفاهيم الموسَّع على MySQL حقيقية بلا محاكاة.
 *  - createField بكل أنواع الإجابة العشرة وأنواع القاموس الثمانية، واشتقاق kind، ورفض التعارض.
 *  - listFields العام بلا card، وlistFieldCards (policy.read أو dictionary.manage) بها ونوع الإجابة الفعلي.
 *  - updateField: تعديل العرض مسموح بتدقيق وسبب، وتعديل المعنى أو حذف خيار على مفتاح تستعمله نسخة منشورة CONFLICT يحمل سجل الأثر،
 *    وإضافة خيار مسموحة وتعيد المسودات المتأثرة (وتُثبت أنها فعلًا تظهر dictionary_options_undeclared)، وتكرار المفتاح يعيد النتيجة بلا كتابة.
 *  - fieldUsage لقارئ السياسات.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { ANSWER_TYPES } from "@shared/rules/programFields";
import { FIELD_DEFINITION_KINDS } from "@shared/workflow/versioning";
import {
  benefitRules,
  criteriaPolicyVersions,
  fieldDefinitions,
  systemAuditEvents,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { effectiveAnswerType, fieldUsageCauseOf } from "../domain/fieldDictionary";
import { policyTemplatesV2 } from "../rulesEngine";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";
import { policyCatalogRouter } from "./policyCatalog";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `pc-${id}`,
    name: `مستخدم ${id}`,
    email: null,
    loginMethod: "test",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});
const visitor = (): TrpcContext => ({
  user: null,
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});
const DESCRIPTION = "وصف مفهوم لاختبار القاموس الموسَّع.";
const CARD = {
  purposeAr: "قراءة الاحتياج",
  sourceAr: "إقرار المتقدم",
  audienceAr: "الباحث",
  sensitivity: "personal" as const,
  validityDays: 365,
  prefillable: false,
};
/** نصوص صياغة فقط: الغرض والمصدر (المصدر عرض صراحةً)؛ لا حساسية ولا تعبئة مسبقة ولا صلاحية ولا جمهور. */
const DISPLAY_CARD = { purposeAr: "قراءة الاحتياج", sourceAr: "إقرار المتقدم" };
const OPTIONS = [
  { id: "own", labelAr: "ملك" },
  { id: "rent", labelAr: "إيجار" },
];

describeWithMysql("قاموس المفاهيم الموسَّع", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const as = (role: Role, id: number) => policyCatalogRouter.createCaller(context(id, [role]));
  const officer = () => as("policy_officer", seed.users.policy_officer);
  const fieldRow = async (id: number) =>
    (await database.db.select().from(fieldDefinitions).where(eq(fieldDefinitions.id, id)))[0];
  const auditFor = (fieldId: number, eventType: string) =>
    database.db
      .select()
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.entityType, "field_definition"),
          eq(systemAuditEvents.entityId, fieldId),
          eq(systemAuditEvents.eventType, eventType)
        )
      );
  const create = async (
    input: Partial<Parameters<ReturnType<typeof officer>["createField"]>[0]> & { name: string }
  ) =>
    (
      await officer().createField({
        description: DESCRIPTION,
        defaultStage: "applicant",
        ...input,
      } as Parameters<ReturnType<typeof officer>["createField"]>[0])
    ).id;
  /** مفهومان تستعملهما نسخة البذرة المنشورة: الدخل (حقل وعامل) والسكن (عامل). */
  const seedUsedConcepts = async () => {
    const income = await create({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      kind: "numeric_band",
      answerType: "money",
    });
    const housing = await create({
      key: "housingOwnership",
      name: "ملكية السكن",
      kind: "select",
      options: OPTIONS,
    });
    return { income, housing };
  };
  const draftUsing = async (fieldKey: string, declared: typeof OPTIONS) => {
    const created = await database.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 7,
      status: "draft",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      fieldSchema: {
        fields: [
          {
            id: fieldKey,
            dictionaryKey: fieldKey,
            label: "السكن",
            kind: "select",
            stage: "applicant",
            required: true,
            options: declared,
          },
        ],
        requiredDocuments: ["identity"],
      },
      ruleSchema: policyTemplatesV2.nafaqa,
      explanationSchema: { summary: "مسودة" },
    });
    return Number(created[0].insertId);
  };
  const undeclaredIn = async (versionId: number) => {
    const findings = (await criteriaRouter
      .createCaller(context(seed.users.researcher, ["researcher"]))
      .validateDraft({ versionId })) as unknown;
    return JSON.stringify(findings).includes("dictionary_options_undeclared");
  };

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  it("ينشئ مفهومًا بكل نوع إجابة من العشرة، ويشتق kind صالحًا، ويحفظ الخيارات والبطاقة والموضوع ويدوّن حدث تدقيق", async () => {
    for (const answerType of ANSWER_TYPES) {
      const choice = answerType === "single_choice" || answerType === "multi_choice";
      const id = await create({
        name: `مفهوم ${answerType}`,
        answerType,
        ...(choice
          ? { options: [...OPTIONS, { id: "other", labelAr: "أخرى", isOther: true }] }
          : {}),
        card: CARD,
        subject: "household",
        unitLabel: "وحدة",
      });
      const row = await fieldRow(id);
      expect(row.answerType).toBe(answerType);
      expect(FIELD_DEFINITION_KINDS).toContain(row.kind);
      expect(row.card).toEqual(CARD);
      expect(row.subject).toBe("household");
      expect(row.options).toEqual(
        choice ? [...OPTIONS, { id: "other", labelAr: "أخرى", isOther: true }] : null
      );
      if (answerType === "money")
        expect(row.valueSchema).toMatchObject({ type: "decimal", currency: "SAR", precision: 2 });
      expect(row.key).toMatch(/^field_/);
      expect(await auditFor(id, "dictionary_field_created")).toHaveLength(1);
    }
    // النص والتاريخ لا يُجبران على numeric_band أو select.
    const kinds = Object.fromEntries(
      (await database.db.select().from(fieldDefinitions)).map(row => [row.answerType, row.kind])
    );
    expect(kinds.text).not.toBe("numeric_band");
    expect(kinds.text).not.toBe("select");
    expect(kinds.date).toBe("date_compare");
  });

  it("يقبل الأنواع الثمانية صراحة بلا answerType (يبقى NULL فيُشتق احتياطيًا)، ويرفض التعارض والخيارات المحجوزة وحقل الاختيار بلا خيارات وغياب النوعين", async () => {
    for (const kind of FIELD_DEFINITION_KINDS) {
      const id = await create({ name: `مفهوم قديم ${kind}`, kind });
      expect((await fieldRow(id)).answerType).toBeNull();
      expect((await fieldRow(id)).kind).toBe(kind);
    }
    const bad = async (input: Parameters<typeof create>[0]) =>
      create(input).catch((error: { code?: string; message?: string }) => error);
    expect(await bad({ name: "تعارض نوعين", kind: "select", answerType: "integer" })).toMatchObject(
      { code: "BAD_REQUEST" }
    );
    expect(await bad({ name: "اختيار بلا خيارات", answerType: "single_choice" })).toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(
      await bad({
        name: "معرّف محجوز",
        answerType: "single_choice",
        options: [{ id: "unknown", labelAr: "؟" }],
      })
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await bad({ name: "خيارات لعدد", answerType: "integer", options: OPTIONS })
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(await bad({ name: "بلا نوع أبدًا" })).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await bad({
        name: "بطاقة بحقل مجهول",
        answerType: "text",
        card: { ...CARD, secret: "x" } as never,
      })
    ).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("listFields العام بلا card ولو كانت محفوظة، وlistFieldCards لـ policy.read وdictionary.manage بها ونوع الإجابة الفعلي، ويُرفض غيرهما", async () => {
    const id = await create({ name: "مفهوم ببطاقة", answerType: "text", card: CARD });
    const legacy = await create({
      name: "مفهوم قديم دخل",
      kind: "numeric_band",
      valueSchema: { type: "decimal", currency: "SAR" },
    });
    const publicRows = await policyCatalogRouter.createCaller(visitor()).listFields();
    expect(publicRows).toHaveLength(2);
    for (const row of publicRows) expect(Object.keys(row)).not.toContain("card");
    expect(JSON.stringify(publicRows)).not.toContain("القراءة");
    expect(JSON.stringify(publicRows)).not.toContain("إقرار المتقدم");
    expect(publicRows.find(row => row.id === id)).toMatchObject({ answerType: "text" });
    for (const [role, userId] of [
      ["policy_officer", seed.users.policy_officer],
      ["researcher", seed.users.researcher],
    ] as const) {
      const rows = await as(role, userId).listFieldCards();
      expect(rows.find(row => row.id === id)).toMatchObject({
        card: CARD,
        effectiveAnswerType: "text",
      });
      expect(rows.find(row => row.id === legacy)).toMatchObject({
        card: null,
        answerType: null,
        effectiveAnswerType: "money",
      });
    }
    await expect(
      policyCatalogRouter.createCaller(visitor()).listFieldCards()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(as("applicant", seed.users.applicant).listFieldCards()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as("finance", seed.users.finance).listFieldCards()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("fieldUsage: النسخ المنشورة والمسودات والعوامل والحقول، لقارئ السياسات وحده", async () => {
    await seedUsedConcepts();
    const draftId = await draftUsing("housingOwnership", OPTIONS);
    const usage = await as("researcher", seed.users.researcher).fieldUsage({
      key: "monthlyIncome",
    });
    expect(usage).toMatchObject({ key: "monthlyIncome", publishedCount: 1, draftCount: 1 });
    expect(usage.versions[0]).toMatchObject({
      versionId: seed.policyVersionId,
      status: "published",
      fields: ["monthlyIncome"],
      factors: ["income"],
    });
    const housing = await as("researcher", seed.users.researcher).fieldUsage({
      key: "housingOwnership",
    });
    expect(housing.versions.map(version => [version.versionId, version.status])).toEqual(
      expect.arrayContaining([
        [seed.policyVersionId, "published"],
        [draftId, "draft"],
      ])
    );
    expect(
      (await as("researcher", seed.users.researcher).fieldUsage({ key: "neverUsed" })).versions
    ).toEqual([]);
    await expect(
      as("applicant", seed.users.applicant).fieldUsage({ key: "monthlyIncome" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      policyCatalogRouter.createCaller(visitor()).fieldUsage({ key: "monthlyIncome" })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("تعديل العرض (الاسم والبطاقة وتسمية الخيار) على مفتاح منشور مسموح بسبب وتدقيق، ولا تظهر نتائج جديدة على النسخة المنشورة", async () => {
    const { income, housing } = await seedUsedConcepts();
    const before = await criteriaRouter
      .createCaller(context(seed.users.researcher, ["researcher"]))
      .validateDraft({ versionId: seed.policyVersionId });
    const result = await officer().updateField({
      fieldId: income,
      idempotencyKey: randomUUID(),
      reason: "تحسين صياغة الاسم للموظفين",
      name: "إجمالي الدخل الشهري للأسرة",
      card: DISPLAY_CARD,
    });
    expect(result).toMatchObject({
      changed: true,
      display: ["name", "card"],
      meaning: [],
      addedOptions: [],
      removedOptions: [],
    });
    const row = await fieldRow(income);
    expect(row).toMatchObject({
      name: "إجمالي الدخل الشهري للأسرة",
      description: DESCRIPTION,
      key: "monthlyIncome",
    });
    expect(row.card).toEqual(DISPLAY_CARD);
    const [event] = await auditFor(income, "dictionary_field_updated");
    expect(event).toMatchObject({ actorUserId: seed.users.policy_officer });
    expect(event.metadata).toMatchObject({
      reason: "تحسين صياغة الاسم للموظفين",
      key: "monthlyIncome",
      display: ["name", "card"],
      nameBefore: "إجمالي الدخل الشهري",
      nameAfter: "إجمالي الدخل الشهري للأسرة",
      publishedUsage: 1,
    });
    expect(event.metadata).toMatchObject({
      before: { name: "إجمالي الدخل الشهري", card: null },
      after: { name: "إجمالي الدخل الشهري للأسرة", card: DISPLAY_CARD },
    });
    expect(Object.keys((event.metadata as { before: object }).before).sort()).toEqual([
      "card",
      "name",
    ]);
    const labels = await officer().updateField({
      fieldId: housing,
      idempotencyKey: randomUUID(),
      reason: "توحيد تسمية الخيار",
      options: [{ id: "own", labelAr: "ملك خاص" }, OPTIONS[1]],
    });
    expect(labels).toMatchObject({ changed: true, display: ["optionLabel:own"], meaning: [] });
    expect(
      await criteriaRouter
        .createCaller(context(seed.users.researcher, ["researcher"]))
        .validateDraft({ versionId: seed.policyVersionId })
    ).toEqual(before);
  });

  it("تعديل الوصف أو نوع الإجابة أو شكل القيمة أو حذف خيار على مفتاح تستعمله نسخة منشورة: CONFLICT يحمل سجل الأثر، ولا شيء يُكتب", async () => {
    const { income, housing } = await seedUsedConcepts();
    const attempts: Array<[number, Record<string, unknown>]> = [
      [income, { description: "وصف جديد يغيّر معنى الدخل تمامًا." }],
      [income, { answerType: "integer" }],
      [income, { valueSchema: { type: "decimal", min: 0, precision: 0, currency: "SAR" } }],
      [housing, { options: [OPTIONS[0]] }],
    ];
    for (const [fieldId, change] of attempts) {
      const error = await officer()
        .updateField({
          fieldId,
          idempotencyKey: randomUUID(),
          reason: "محاولة تغيير المعنى",
          ...change,
        } as never)
        .catch((e: unknown) => e);
      expect(error, JSON.stringify(change)).toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("مفهومًا جديدًا"),
      });
      const usage = fieldUsageCauseOf(error);
      expect(usage, JSON.stringify(change)).toMatchObject({ publishedCount: 1 });
      expect(usage?.versions[0]).toMatchObject({
        versionId: seed.policyVersionId,
        status: "published",
      });
    }
    expect((await fieldRow(income)).description).toBe(DESCRIPTION);
    expect((await fieldRow(income)).answerType).toBe("money");
    expect((await fieldRow(housing)).options).toEqual(OPTIONS);
    expect(await auditFor(income, "dictionary_field_updated")).toHaveLength(0);
    expect(await auditFor(housing, "dictionary_field_updated")).toHaveLength(0);
  });

  it("تعديل خصوصية البطاقة (الحساسية والتعبئة المسبقة والصلاحية) على مفتاح تستعمله نسخة منشورة: CONFLICT يحمل fieldUsage ولا شيء يُكتب، وصياغة الغرض والمصدر وحدها مسموحة", async () => {
    const { income } = await seedUsedConcepts();
    // المفتاح مستعمل في seed.policyVersionId المنشورة؛ ضع بطاقة حساسة مباشرة بالقاعدة ثم حاول تخفيف الخصوصية.
    await database.db
      .update(fieldDefinitions)
      .set({
        card: { ...DISPLAY_CARD, sensitivity: "sensitive", prefillable: false, validityDays: 365 },
      })
      .where(eq(fieldDefinitions.id, income));
    const attempts: Array<Record<string, unknown>> = [
      { sensitivity: "normal", prefillable: true },
      { sensitivity: "normal" },
      { prefillable: true },
      { validityDays: 9999 },
    ];
    for (const change of attempts) {
      const error = await officer()
        .updateField({
          fieldId: income,
          idempotencyKey: randomUUID(),
          reason: "تخفيف الخصوصية",
          card: {
            ...DISPLAY_CARD,
            sensitivity: "sensitive",
            prefillable: false,
            validityDays: 365,
            ...change,
          },
        } as never)
        .catch((e: unknown) => e);
      expect(error, JSON.stringify(change)).toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("مفهومًا جديدًا"),
      });
      expect(fieldUsageCauseOf(error), JSON.stringify(change)).toMatchObject({ publishedCount: 1 });
      expect(fieldUsageCauseOf(error)?.versions[0]).toMatchObject({
        versionId: seed.policyVersionId,
        status: "published",
      });
    }
    expect((await fieldRow(income)).card).toEqual({
      ...DISPLAY_CARD,
      sensitivity: "sensitive",
      prefillable: false,
      validityDays: 365,
    });
    expect(await auditFor(income, "dictionary_field_updated")).toHaveLength(0);
    const ok = await officer().updateField({
      fieldId: income,
      idempotencyKey: randomUUID(),
      reason: "توضيح الغرض والمصدر",
      card: {
        purposeAr: "قراءة الاحتياج بدقة",
        sourceAr: "مستند رسمي",
        sensitivity: "sensitive",
        prefillable: false,
        validityDays: 365,
      },
    });
    expect(ok).toMatchObject({ changed: true, display: ["card"], meaning: [] });
  });

  it("مفتاح تقرأه صيغة استحقاق نسخة منشورة فقط (benefit_rules.sourceFieldKey): تعديل نوع الإجابة أو شكل القيمة CONFLICT ويحمل سجل الأثر", async () => {
    const rentId = await create({
      key: "benefitOnlyRent",
      name: "الإيجار السنوي للصيغة",
      answerType: "money",
    });
    const inserted = await database.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 9,
      status: "published",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      fieldSchema: { fields: [] },
      ruleSchema: {},
      explanationSchema: { summary: "منشورة" },
    });
    const versionId = Number(inserted[0].insertId);
    await database.db.insert(benefitRules).values({
      policyVersionId: versionId,
      benefitType: "classification_conditional",
      capAmount: "24000.00",
      sourceFieldKey: "benefitOnlyRent",
      period: "annual",
      formulaSchema: { kind: "classification_conditional" },
      recipientType: "landlord",
    });
    for (const change of [
      { answerType: "integer" },
      { valueSchema: { type: "decimal", min: 0, precision: 0, currency: "SAR" } },
    ] as Array<Record<string, unknown>>) {
      const error = await officer()
        .updateField({
          fieldId: rentId,
          idempotencyKey: randomUUID(),
          reason: "محاولة تغيير المعنى",
          ...change,
        } as never)
        .catch((e: unknown) => e);
      expect(error, JSON.stringify(change)).toMatchObject({ code: "CONFLICT" });
      const usage = fieldUsageCauseOf(error);
      expect(usage, JSON.stringify(change)).toMatchObject({ publishedCount: 1 });
      expect(usage?.versions[0]).toMatchObject({
        versionId,
        status: "published",
        fields: [],
        factors: [],
        other: ["benefit:sourceFieldKey"],
      });
    }
    expect((await fieldRow(rentId)).answerType).toBe("money");
    const listed = await as("researcher", seed.users.researcher).fieldUsage({
      key: "benefitOnlyRent",
    });
    expect(listed.versions.map(version => version.versionId)).toEqual([versionId]);
  });

  it("مفتاح تستعمله نسخة منشورة في محور جدول أو استثناء فقط: تعديل الوصف أو نوع الإجابة CONFLICT ويحمل سجل الأثر", async () => {
    const axis = await create({ key: "axisOnlyKey", name: "مفتاح محور", answerType: "integer" });
    const exception = await create({
      key: "exceptionOnlyKey",
      name: "مفتاح استثناء",
      answerType: "money",
    });
    const rule = {
      ...(policyTemplatesV2.nafaqa as object),
      tables: [{ id: "t1", axes: [{ fieldKey: "axisOnlyKey" }] }],
      exceptions: [{ id: "e1", fieldId: "exceptionOnlyKey" }],
    };
    const inserted = await database.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 8,
      status: "published",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      fieldSchema: { fields: [] },
      ruleSchema: rule,
      explanationSchema: { summary: "منشورة" },
    });
    const versionId = Number(inserted[0].insertId);
    for (const [fieldId, change] of [
      [axis, { description: "وصف جديد يغيّر معنى المحور تمامًا." }],
      [axis, { answerType: "money" }],
      [exception, { description: "وصف جديد يغيّر معنى الاستثناء." }],
      [exception, { answerType: "integer" }],
    ] as Array<[number, Record<string, unknown>]>) {
      const error = await officer()
        .updateField({
          fieldId,
          idempotencyKey: randomUUID(),
          reason: "محاولة تغيير المعنى",
          ...change,
        } as never)
        .catch((e: unknown) => e);
      expect(error, JSON.stringify(change)).toMatchObject({ code: "CONFLICT" });
      const usage = fieldUsageCauseOf(error);
      expect(usage, JSON.stringify(change)).toMatchObject({ publishedCount: 1 });
      expect(usage?.versions[0]).toMatchObject({
        versionId,
        status: "published",
        fields: [],
        factors: [],
      });
      expect(usage?.versions[0].other).toHaveLength(1);
    }
  });

  it("مفتاح لا تستعمله إلا نسخة متقاعدة (ما زالت سارية على الطلبات المثبتة): تعديل الوصف أو نوع الإجابة CONFLICT يحمل سجل الأثر ولا شيء يُكتب، وتعديل العرض مسموح", async () => {
    const retiredKey = await create({
      key: "retiredOnlyKey",
      name: "مفتاح نسخة متقاعدة",
      answerType: "integer",
    });
    const inserted = await database.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 10,
      status: "retired",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      fieldSchema: {
        fields: [
          {
            id: "retiredOnlyKey",
            dictionaryKey: "retiredOnlyKey",
            label: "مفتاح",
            kind: "numeric_band",
            stage: "applicant",
            required: true,
          },
        ],
      },
      ruleSchema: {},
      explanationSchema: { summary: "متقاعدة" },
    });
    const versionId = Number(inserted[0].insertId);
    const before = await fieldRow(retiredKey);
    for (const change of [
      { description: "وصف جديد يغيّر معنى المفهوم المتقاعد." },
      { answerType: "money" },
    ] as Array<Record<string, unknown>>) {
      const error = await officer()
        .updateField({
          fieldId: retiredKey,
          idempotencyKey: randomUUID(),
          reason: "محاولة تغيير المعنى",
          ...change,
        } as never)
        .catch((e: unknown) => e);
      expect(error, JSON.stringify(change)).toMatchObject({ code: "CONFLICT" });
      expect(String((error as { message?: string }).message)).toContain("متقاعدة");
      const usage = fieldUsageCauseOf(error);
      expect(usage, JSON.stringify(change)).toMatchObject({ publishedCount: 0, retiredCount: 1 });
      expect(usage?.versions[0]).toMatchObject({
        versionId,
        status: "retired",
        fields: ["retiredOnlyKey"],
      });
    }
    expect(await fieldRow(retiredKey)).toEqual(before);
    expect(await auditFor(retiredKey, "dictionary_field_updated")).toHaveLength(0);
    const ok = await officer().updateField({
      fieldId: retiredKey,
      idempotencyKey: randomUUID(),
      reason: "توضيح التسمية",
      name: "مفتاح نسخة متقاعدة (موضح)",
    });
    expect(ok).toMatchObject({ changed: true, display: ["name"], meaning: [] });
    expect((await fieldRow(retiredKey)).name).toBe("مفتاح نسخة متقاعدة (موضح)");
    expect(await auditFor(retiredKey, "dictionary_field_updated")).toHaveLength(1);
  });

  it("صف قديم answerType فيه NULL ويُشتق money من شكل القيمة: الطلب بلا عملة BAD_REQUEST بلا كتابة، و{valueSchema:integer+SAR, answerType:money} يحفظ money صراحةً، والنوع الفعلي بعد الكتابة يطابق after في التدقيق", async () => {
    const inserted = await database.db.insert(fieldDefinitions).values({
      key: "legacyMoneyKey",
      name: "مبلغ قديم",
      description: DESCRIPTION,
      kind: "numeric_band",
      defaultStage: "applicant",
      valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR" },
      createdByUserId: seed.users.policy_officer,
    });
    const fieldId = Number(inserted[0].insertId);
    expect((await fieldRow(fieldId)).answerType).toBeNull();
    expect(effectiveAnswerType(await fieldRow(fieldId))).toBe("money");
    await draftUsing("legacyMoneyKey", OPTIONS);
    const before = await fieldRow(fieldId);
    const incoherent = await officer()
      .updateField({
        fieldId,
        idempotencyKey: randomUUID(),
        reason: "شكل قيمة مالي بلا عملة",
        valueSchema: { type: "integer" },
        answerType: "money",
      } as never)
      .catch((e: unknown) => e);
    expect(incoherent).toMatchObject({ code: "BAD_REQUEST" });
    expect(String((incoherent as { message?: string }).message)).toContain(
      "شكل القيمة لا يناسب نوع الإجابة"
    );
    expect(await fieldRow(fieldId)).toEqual(before);
    expect(await auditFor(fieldId, "dictionary_field_updated")).toHaveLength(0);
    const result = await officer().updateField({
      fieldId,
      idempotencyKey: randomUUID(),
      reason: "تثبيت النوع قبل تغيير شكل القيمة",
      valueSchema: { type: "integer", min: 0, currency: "SAR" },
      answerType: "money",
    } as never);
    expect(result).toMatchObject({ changed: true });
    const row = await fieldRow(fieldId);
    expect(row.answerType).toBe("money");
    expect(row.valueSchema).toEqual({ type: "integer", min: 0, currency: "SAR" });
    const [event] = await auditFor(fieldId, "dictionary_field_updated");
    const after = (event.metadata as { after: Record<string, unknown> }).after;
    expect(effectiveAnswerType(row)).toBe(after.answerType ?? "money");
    expect(effectiveAnswerType(row)).toBe("money");
  });

  it("إضافة خيار مسموحة ولو استعمل المفتاح نسخة منشورة، وتُعاد المسودات المفتوحة المتأثرة، وهي فعلًا تظهر dictionary_options_undeclared حتى تعلن الخيار", async () => {
    const { housing } = await seedUsedConcepts();
    const draftId = await draftUsing("housingOwnership", OPTIONS);
    expect(await undeclaredIn(draftId)).toBe(false);
    const result = await officer().updateField({
      fieldId: housing,
      idempotencyKey: randomUUID(),
      reason: "إضافة خيار سكن حكومي",
      options: [...OPTIONS, { id: "gov", labelAr: "سكن حكومي" }],
    });
    expect(result).toMatchObject({ changed: true, addedOptions: ["gov"], meaning: [] });
    expect(
      (result as { affectedDrafts: Array<{ versionId: number }> }).affectedDrafts.map(
        item => item.versionId
      )
    ).toEqual([draftId]);
    expect((await fieldRow(housing)).options).toEqual([
      ...OPTIONS,
      { id: "gov", labelAr: "سكن حكومي" },
    ]);
    expect(await undeclaredIn(draftId)).toBe(true);
    const [event] = await auditFor(housing, "dictionary_field_updated");
    expect(event.metadata).toMatchObject({
      addedOptions: ["gov"],
      affectedDraftVersionIds: [draftId],
    });
  });

  it("تعديل المعنى على مفتاح لا تستعمله إلا مسودات أو لا شيء مسموح، وتُعاد المسودات المتأثرة", async () => {
    const free = await create({ name: "مفهوم حر", answerType: "text" });
    const changed = await officer().updateField({
      fieldId: free,
      idempotencyKey: randomUUID(),
      reason: "تصحيح الوصف قبل الاستعمال",
      description: "وصف مصحح للمفهوم الحر.",
      answerType: "date",
    });
    expect(changed).toMatchObject({
      changed: true,
      meaning: ["description", "answerType"],
      affectedDrafts: [],
    });
    expect(await fieldRow(free)).toMatchObject({
      description: "وصف مصحح للمفهوم الحر.",
      answerType: "date",
    });
    const housing = await create({
      key: "draftOnlyHousing",
      name: "سكن مسودة",
      kind: "select",
      options: OPTIONS,
    });
    const draftId = await draftUsing("draftOnlyHousing", OPTIONS);
    const result = (await officer().updateField({
      fieldId: housing,
      idempotencyKey: randomUUID(),
      reason: "حذف خيار لم يعد قائمًا",
      options: [OPTIONS[0]],
    })) as { removedOptions: string[]; affectedDrafts: Array<{ versionId: number }> };
    expect(result.removedOptions).toEqual(["rent"]);
    expect(result.affectedDrafts.map(item => item.versionId)).toEqual([draftId]);
  });

  it("تكرار المفتاح نفسه بالمدخل نفسه يعيد النتيجة بلا كتابة ثانية، وبمدخل آخر CONFLICT، والمتزامن يكتب مرة واحدة", async () => {
    const id = await create({ name: "مفهوم للتكرار", answerType: "text" });
    const key = randomUUID();
    const input = {
      fieldId: id,
      idempotencyKey: key,
      reason: "تعديل الاسم مرة واحدة",
      name: "اسم معدل أول",
    };
    const first = await officer().updateField(input);
    const second = await officer().updateField(input);
    expect(first).toMatchObject({ changed: true });
    expect(second).toMatchObject({ changed: true, replayed: true });
    expect(await auditFor(id, "dictionary_field_updated")).toHaveLength(1);
    await expect(officer().updateField({ ...input, name: "اسم آخر مختلف" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await fieldRow(id)).name).toBe("اسم معدل أول");
    const concurrentKey = randomUUID();
    const racing = {
      fieldId: id,
      idempotencyKey: concurrentKey,
      reason: "تعديل متزامن للاسم",
      name: "اسم متزامن واحد",
    };
    const results = await Promise.allSettled([
      officer().updateField(racing),
      officer().updateField(racing),
      officer().updateField(racing),
    ]);
    expect(results.every(item => item.status === "fulfilled")).toBe(true);
    expect(
      (await auditFor(id, "dictionary_field_updated")).filter(
        event => (event.metadata as { idempotencyKey?: string }).idempotencyKey === concurrentKey
      )
    ).toHaveLength(1);
  });

  it("لا تغيير فعلي = changed:false بلا تدقيق، والسبب إلزامي، والمعرّف المجهول NOT_FOUND، وللمسؤول وحده", async () => {
    const id = await create({ name: "مفهوم بلا تغيير", answerType: "text" });
    expect(
      await officer().updateField({
        fieldId: id,
        idempotencyKey: randomUUID(),
        reason: "لا شيء يتغير فعلًا",
        name: "مفهوم بلا تغيير",
      })
    ).toMatchObject({ changed: false });
    expect(await auditFor(id, "dictionary_field_updated")).toHaveLength(0);
    await expect(
      officer().updateField({
        fieldId: id,
        idempotencyKey: randomUUID(),
        reason: "",
        name: "اسم جديد صالح",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      officer().updateField({
        fieldId: 99999999,
        idempotencyKey: randomUUID(),
        reason: "مفهوم غير موجود أصلًا",
        name: "اسم جديد صالح",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const [role, userId] of [
      ["researcher", seed.users.researcher],
      ["system_admin", seed.users.system_admin],
      ["approval_authority", seed.users.approval_authority],
      ["applicant", seed.users.applicant],
    ] as const) {
      await expect(
        as(role, userId).updateField({
          fieldId: id,
          idempotencyKey: randomUUID(),
          reason: "محاولة بلا صلاحية",
          name: "اسم جديد صالح",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await fieldRow(id)).name).toBe("مفهوم بلا تغيير");
  });
});
