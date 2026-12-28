/**
 * جدول الربط والقاموس على MySQL حقيقية
 *  - النشر يكتب النسخة المرجعية لجدول الربط في dictionary_mappings مرة واحدة، في معاملة النشر بعد قفل النسخة.
 *  - مدقق الربط في criteria.validateDraft وcriteria.publish: خيار بلا ربط ولا بند (الصحة) يمنع النشر، ورمز محسوم يمنعه
 *    و«ملك بالتقسيط» برمز housing-mapping المفتوح في السجل الحقيقي قرار مطلوب لا يمنعه.
 *  - criteria.dictionaryMappings: المسودة من ruleSchema، والمنشورة من الجدول، وdecisionOpen من السجل، وpolicy.read وحدها، وIDOR.
 *  - «ملك بالتقسيط» بلا ربط يُحال برمز housing-mapping من رموز السجل الحقيقية؛ و«أخرى (حدد)» بلا نص missing_data، وبنصه يُقبل ويُحال.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import {
  activeSupportTypePolicies,
  applicationEvaluations,
  completionRequests,
  criteriaPolicies,
  criteriaPolicyVersions,
  dictionaryMappings,
  fieldDefinitions,
  institutionalDecisions,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import {
  evaluateV2,
  policyTemplateWorkflowsV2,
  policyTemplatesV2,
  type RuleSchemaV2,
} from "../rulesEngine";
import { criteriaRouter } from "../routers/criteria";
import { ENTRY_CHECKS } from "../workflow/entryChecks";
import { workflowCauseOf } from "../workflow/contract";
import { loadOpenDecisionCodes } from "../workflow/conditionContext";
import { COMPLETE_DATA, actors, key, pdf } from "../routers/applicationFlow.contexts.support";
import { policyApplicationAxes } from "./caseworkWorkflow";
import { syncDictionaryMappings } from "./dictionaryMapping";
import { DECISION_REGISTER_SEEDS, seedRowValues } from "./decisionRegister";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 60_000 });

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `d2d-${id}`,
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

const HOUSING_MAPPED = [
  { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
  { fieldKey: "housingOwnership", sourceOptionId: "installment", targetBandId: "installment" },
  { fieldKey: "housingOwnership", sourceOptionId: "owned", targetBandId: "owned" },
  // «ملك بالتقسيط» بلا شريحة معتمدة: يُحال برمز housing-mapping (بند مفهوم الحقل المفتوح في السجل).
  { fieldKey: "housingOwnership", sourceOptionId: "owned_installments", targetBandId: null },
];
const NAFAQA_FIELDS = {
  fields: [
    {
      id: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
    },
    {
      id: "dependents",
      label: "عدد المعالين",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
    },
    { id: "age", label: "عمر المتقدم", kind: "numeric_band", stage: "applicant", required: true },
    {
      id: "housingOwnership",
      label: "ملكية السكن",
      kind: "select",
      stage: "applicant",
      required: true,
      options: [
        { id: "rent", labelAr: "إيجار" },
        { id: "installment", labelAr: "مشترى بالتقسيط" },
        { id: "owned", labelAr: "ملك" },
        { id: "owned_installments", labelAr: "ملك بالتقسيط" },
        { id: "other", labelAr: "أخرى (حدد)", isOther: true },
      ],
    },
    { id: "healthStatus", label: "الحالة الصحية", kind: "select", stage: "review", required: true },
  ],
  requiredDocuments: ["identity"],
};
const nafaqa = (mappings: RuleSchemaV2["dictionaryMappings"]): RuleSchemaV2 => ({
  ...policyTemplatesV2.nafaqa,
  dictionaryMappings: mappings,
});

describeWithMysql("«أخرى (حدد)» والقاموس على MySQL", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const caller = (id: number, roles: Role[]) => criteriaRouter.createCaller(context(id, roles));
  const authority = () => caller(seed.users.approval_authority, ["approval_authority"]);
  const authority2 = () => caller(seed.users.authority2, ["approval_authority"]);
  const officer = () => caller(seed.users.policy_officer, ["policy_officer"]);
  const mappingRows = async (versionId: number) =>
    database.db
      .select()
      .from(dictionaryMappings)
      .where(eq(dictionaryMappings.policyVersionId, versionId))
      .orderBy(dictionaryMappings.sourceOptionId);
  const statusOf = async (versionId: number) =>
    (
      await database.db
        .select({ status: criteriaPolicyVersions.status })
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, versionId))
    )[0]?.status;
  let versionNumber = 10;
  async function draft(ruleSchema: unknown, fieldSchema: unknown = NAFAQA_FIELDS) {
    versionNumber += 1;
    const created = await database.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber,
      status: "draft",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      changeSummary: "مسودة ربط القاموس",
      fieldSchema,
      ruleSchema,
      explanationSchema: { summary: "مسودة" },
      workflowSchema: policyTemplateWorkflowsV2.nafaqa,
    });
    return Number(created[0].insertId);
  }

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    // سجل القرارات الحقيقي (مفتوح، الأصل محسوم، وبنود لقالب) كما تبذره شاشة السجل.
    await database.db
      .insert(institutionalDecisions)
      .values(DECISION_REGISTER_SEEDS.map(seedRowValues));
    storage.storagePut.mockClear();
  });

  it("النشر يكتب النسخة المرجعية لجدول الربط مرة واحدة: إعادة المزامنة ونشر ثانٍ ونشران متوازيان لا يكتبون صفًا آخر", async () => {
    const id = await draft(nafaqa(HOUSING_MAPPED));
    // قبل النشر: لا نسخة مرجعية، والمدقق يعلن «ملك بالتقسيط» قرارًا مطلوبًا برمز السجل المفتوح (لا خطأ).
    expect(await mappingRows(id)).toEqual([]);
    const findings = await officer().validateDraft({ versionId: id });
    expect(findings.filter(finding => finding.severity === "error")).toEqual([]);
    expect(
      findings
        .filter(finding => finding.code === "dictionary_option_unmapped")
        .map(finding => [finding.severity, finding.decisionCode])
    ).toEqual([["decision_required", "housing-mapping"]]);
    await authority().publish({ versionId: id });
    const rows = await mappingRows(id);
    expect(
      rows.map(row => [row.fieldKey, row.sourceOptionId, row.targetBandId, row.decisionCode])
    ).toEqual([
      ["housingOwnership", "installment", "installment", null],
      ["housingOwnership", "owned", "owned", null],
      ["housingOwnership", "owned_installments", null, null],
      ["housingOwnership", "rent", "rent", null],
    ]);
    // المزامنة مرة ثانية (INSERT IGNORE على القيد الفريد) لا تكتب شيئًا ولا تغيّر صفًا.
    const published = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, id))
    )[0];
    expect(await syncDictionaryMappings(database.db, published)).toBe(0);
    await expect(authority2().publish({ versionId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await mappingRows(id)).toEqual(rows);
    // نشران متوازيان للمسودة نفسها: واحد ينجح، والصفوف مرة واحدة.
    const twin = await draft(nafaqa(HOUSING_MAPPED));
    const results = await Promise.allSettled([
      authority().publish({ versionId: twin }),
      authority2().publish({ versionId: twin }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await mappingRows(twin)).toHaveLength(4);
  });

  it("النشر المجدول يكتب النسخة المرجعية أيضًا، والنسخة بلا ربط لا تكتب شيئًا", async () => {
    const scheduled = await draft(nafaqa(HOUSING_MAPPED.slice(0, 3)));
    await authority().publish({
      versionId: scheduled,
      effectiveFrom: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    expect(await mappingRows(scheduled)).toHaveLength(3);
    // نسخة بلا ربط تعلن «ملك بالتقسيط» بلا شريحة تطابقه (المحرك يطابق الحقل غير المربوط بـ equals) لا تُنشر ولا تكتب شيئًا…
    const orphan = await draft(policyTemplatesV2.nafaqa);
    await expect(
      authority().publish({
        versionId: orphan,
        effectiveFrom: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("«ملك بالتقسيط»"),
    });
    expect(await statusOf(orphan)).toBe("draft");
    expect(await mappingRows(orphan)).toEqual([]);
    // …وبخيارات تطابق شرائحه (و«أخرى (حدد)») تُنشر مجدولة بلا صف ربط.
    const consistent = {
      ...NAFAQA_FIELDS,
      fields: NAFAQA_FIELDS.fields.map(field =>
        field.id === "housingOwnership"
          ? {
              ...field,
              options: field.options!.filter(option => option.id !== "owned_installments"),
            }
          : field
      ),
    };
    const plain = await draft(policyTemplatesV2.nafaqa, consistent);
    await authority().publish({
      versionId: plain,
      effectiveFrom: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    expect(await mappingRows(plain)).toEqual([]);
  });

  it("healthStatus مربوط فيه خيار بلا صف خطأ يمنع النشر، ولا نسخة مرجعية تُكتب والنسخة تبقى مسودة", async () => {
    const id = await draft(
      nafaqa([
        ...HOUSING_MAPPED.slice(0, 3),
        { fieldKey: "healthStatus", sourceOptionId: "disability", targetBandId: "disability" },
        { fieldKey: "healthStatus", sourceOptionId: "chronic", targetBandId: "chronic" },
      ])
    );
    const errors = (await officer().validateDraft({ versionId: id })).filter(
      finding => finding.severity === "error"
    );
    expect(errors.map(finding => finding.code)).toEqual(["dictionary_option_code_missing"]);
    await expect(authority().publish({ versionId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("سجّل بند ربط في السجل"),
    });
    expect(await statusOf(id)).toBe("draft");
    expect(await mappingRows(id)).toEqual([]);
  });

  it("خيار من القاموس (field_definitions.options) غير معلن في نموذج الحقول يمنع النشر، وبعد إعلانه يُفحص ربطه كما يراه المتقدم", async () => {
    await database.db.insert(fieldDefinitions).values({
      key: "healthStatus",
      name: "الحالة الصحية",
      description: "حالة صحية مؤثرة في دراسة الدعم.",
      kind: "select",
      defaultStage: "review",
      options: [{ id: "sick", labelAr: "مريض" }],
    });
    const healthRows = ["disability", "chronic", "healthy"].map(option => ({
      fieldKey: "healthStatus",
      sourceOptionId: option,
      targetBandId: option,
    }));
    const id = await draft(nafaqa([...HOUSING_MAPPED.slice(0, 3), ...healthRows]));
    // الشاشة والخادم لا يقرآن القاموس حيًّا، فـ«مريض» لا يصل إلى أحد: خطأ إعلانه، لا ربطه.
    const errors = (await officer().validateDraft({ versionId: id })).filter(
      finding => finding.severity === "error"
    );
    expect(errors.map(finding => [finding.code, finding.messageAr.includes("«مريض»")])).toEqual([
      ["dictionary_options_undeclared", true],
    ]);
    await expect(authority().publish({ versionId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("غير معلنة في نموذج الحقول"),
    });
    expect(await statusOf(id)).toBe("draft");
    expect(await mappingRows(id)).toEqual([]);
    // بعد إعلانه في نموذج الحقول (كما في القاموس) يُعرض ويُفحص: «مريض» بلا صف ولا بند لمفهوم الصحة خطأ ربط.
    const declaredFields = {
      ...NAFAQA_FIELDS,
      fields: NAFAQA_FIELDS.fields.map(field =>
        field.id === "healthStatus"
          ? { ...field, options: [{ id: "sick", labelAr: "مريض" }] }
          : field
      ),
    };
    const declared = await draft(
      nafaqa([...HOUSING_MAPPED.slice(0, 3), ...healthRows]),
      declaredFields
    );
    const declaredErrors = (await officer().validateDraft({ versionId: declared })).filter(
      finding => finding.severity === "error"
    );
    expect(
      declaredErrors.map(finding => [finding.code, finding.messageAr.includes("مريض")])
    ).toEqual([["dictionary_option_code_missing", true]]);
  });

  it("صف برمز محسوم أو غير قائم في السجل خطأ، وصف بـ housing-mapping المفتوح قرار مطلوب لا يمنع النشر", async () => {
    const closed = await draft(
      nafaqa([{ ...HOUSING_MAPPED[0], decisionCode: "category-names" }, ...HOUSING_MAPPED.slice(1)])
    );
    const closedErrors = (await officer().validateDraft({ versionId: closed })).filter(
      finding => finding.severity === "error"
    );
    expect(closedErrors.map(finding => [finding.code, finding.decisionCode])).toEqual([
      ["decision_code_unregistered", "category-names"],
    ]);
    await expect(authority().publish({ versionId: closed })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const invented = await draft(
      nafaqa([
        ...HOUSING_MAPPED.slice(0, 3),
        {
          fieldKey: "housingOwnership",
          sourceOptionId: "owned_installments",
          targetBandId: null,
          decisionCode: "category-names-invented",
        },
      ])
    );
    expect(
      (await officer().validateDraft({ versionId: invented }))
        .filter(finding => finding.severity === "error")
        .map(finding => finding.decisionCode)
    ).toEqual(["category-names-invented"]);
    const pending = await draft(
      nafaqa([
        ...HOUSING_MAPPED.slice(0, 3),
        {
          fieldKey: "housingOwnership",
          sourceOptionId: "owned_installments",
          targetBandId: "owned",
          decisionCode: "housing-mapping",
        },
      ])
    );
    await authority().publish({ versionId: pending });
    expect(
      (await mappingRows(pending)).find(row => row.sourceOptionId === "owned_installments")
    ).toMatchObject({ targetBandId: "owned", decisionCode: "housing-mapping" });
  });

  it("criteria.dictionaryMappings: المسودة من ruleSchema والمنشورة من الجدول، وdecisionOpen من السجل، وpolicy.read وحدها، والنسخة غير الموجودة NOT_FOUND", async () => {
    const id = await draft(
      nafaqa([
        ...HOUSING_MAPPED.slice(0, 3),
        {
          fieldKey: "housingOwnership",
          sourceOptionId: "owned_installments",
          targetBandId: "owned",
          decisionCode: "housing-mapping",
        },
      ])
    );
    const expected = [
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "installment",
        targetBandId: "installment",
        decisionCode: null,
        effectiveDecisionCode: null,
        decisionOpen: false,
      },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "owned",
        targetBandId: "owned",
        decisionCode: null,
        effectiveDecisionCode: null,
        decisionOpen: false,
      },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "owned_installments",
        targetBandId: "owned",
        decisionCode: "housing-mapping",
        effectiveDecisionCode: "housing-mapping",
        decisionOpen: true,
      },
      {
        fieldKey: "housingOwnership",
        sourceOptionId: "rent",
        targetBandId: "rent",
        decisionCode: null,
        effectiveDecisionCode: null,
        decisionOpen: false,
      },
    ];
    expect(await officer().dictionaryMappings({ versionId: id })).toEqual(expected);
    await authority().publish({ versionId: id });
    expect(
      await caller(seed.users.auditor, ["auditor"]).dictionaryMappings({ versionId: id })
    ).toEqual(expected);
    // المنشورة تُقرأ من النسخة المرجعية لا من ruleSchema: منشورة بربط في ruleSchema بلا صفوف في الجدول تعيد [].
    const legacy = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          policyId: seed.policyId,
          versionNumber: 99,
          status: "retired",
          createdByUserId: seed.users.policy_officer,
          fieldSchema: NAFAQA_FIELDS,
          ruleSchema: nafaqa(HOUSING_MAPPED),
          explanationSchema: { summary: "متقاعدة" },
        })
      )[0].insertId
    );
    expect(await officer().dictionaryMappings({ versionId: legacy })).toEqual([]);
    // المسودة بلا ربط: [].
    expect(
      await officer().dictionaryMappings({ versionId: await draft(policyTemplatesV2.nafaqa) })
    ).toEqual([]);
    await expect(officer().dictionaryMappings({ versionId: 987_654_321 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // policy.read وحدها: الباحث يقرأ السياسة (لا بيانات طلب في الناتج)، والمتقدم ومدير النظام والمالية والمدخل بالنيابة لا.
    expect(
      await caller(seed.users.researcher, ["researcher"]).dictionaryMappings({ versionId: id })
    ).toEqual(expected);
    expect(Object.keys((await officer().dictionaryMappings({ versionId: id }))[0]).sort()).toEqual([
      "decisionCode",
      "decisionOpen",
      "effectiveDecisionCode",
      "fieldKey",
      "sourceOptionId",
      "targetBandId",
    ]);
    for (const [user, roles] of [
      [seed.users.applicant, ["applicant"]],
      [seed.users.system_admin, ["system_admin"]],
      [seed.users.finance, ["finance"]],
      [seed.users.proxy_applicant, ["proxy_applicant"]],
    ] as Array<[number, Role[]]>) {
      await expect(
        caller(user, roles).dictionaryMappings({ versionId: id }),
        roles.join()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("القاموس: الرمز الفعلي لخيار غير مربوط: صف بلا هدف ولا رمز يعطي رمز الحقل، وdecisionOpen بحالته", async () => {
    const id = await draft(nafaqa(HOUSING_MAPPED));
    const unmapped = (
      rows: Awaited<ReturnType<ReturnType<typeof officer>["dictionaryMappings"]>>
    ) => rows.find(row => row.sourceOptionId === "owned_installments");
    // المسودة: الصف كما هو (decisionCode null)، والرمز الفعلي الذي يحيل به المحرك المفتوح في السجل الحقيقي.
    expect(unmapped(await officer().dictionaryMappings({ versionId: id }))).toEqual({
      fieldKey: "housingOwnership",
      sourceOptionId: "owned_installments",
      targetBandId: null,
      decisionCode: null,
      effectiveDecisionCode: "housing-mapping",
      decisionOpen: true,
    });
    // المنشورة من النسخة المرجعية بالقيمة نفسها، والمربوط بلا رمز يبقى null.
    await authority().publish({ versionId: id });
    const published = await officer().dictionaryMappings({ versionId: id });
    expect(unmapped(published)).toMatchObject({
      decisionCode: null,
      effectiveDecisionCode: "housing-mapping",
      decisionOpen: true,
    });
    expect(published.find(row => row.sourceOptionId === "rent")).toMatchObject({
      effectiveDecisionCode: null,
      decisionOpen: false,
    });
    // بعد حسم البند: الرمز الفعلي باقٍ، وdecisionOpen يتبع السجل.
    await database.db
      .update(institutionalDecisions)
      .set({ status: "resolved" })
      .where(eq(institutionalDecisions.code, "housing-mapping"));
    expect(unmapped(await officer().dictionaryMappings({ versionId: id }))).toMatchObject({
      effectiveDecisionCode: "housing-mapping",
      decisionOpen: false,
    });
  });

  it("«ملك بالتقسيط» بلا ربط معتمد في housingOwnership يُحال بـ housing-mapping من رموز السجل الحقيقية، ولا يأخذ نقاط «ملك»، وT12 يوقفه بـ unmapped_option", async () => {
    const open = await loadOpenDecisionCodes(database.db);
    expect(open.has("housing-mapping")).toBe(true);
    const rule = nafaqa(HOUSING_MAPPED);
    const evaluation = evaluateV2(
      rule,
      { monthlyIncome: 2500, dependents: 4, age: 40, housingOwnership: "owned_installments" },
      "applicant",
      { openDecisionCodes: open }
    );
    const housing = evaluation.factors.find(factor => factor.factorId === "housing")!;
    expect(housing).toMatchObject({
      status: "unmatched",
      score: null,
      bandId: null,
      decisionCodes: ["housing-mapping"],
    });
    expect(evaluation.outputs.decisionRequired.map(item => item.code)).toEqual(["housing-mapping"]);
    expect(
      policyApplicationAxes({
        currentVerification: "in_progress",
        outcome: evaluation.outcome,
        tasks: [],
        evidence: [],
        openCompletionRequests: [],
        decisionCodes: ["housing-mapping"],
      }).stopReasonCode
    ).toBe("unmapped_option");
  });

  it("«أخرى (حدد)» بلا نص missing_data ولا يُنشأ طلب، وبنصها (أسرة من 10 وقائمة 1 إلى 9) يُقبل التقديم ويُحال للمراجعة بلا نقاط", async () => {
    const sizes = Array.from({ length: 9 }, (_, index) => String(index + 1));
    const ruleSchema = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 5 },
      factors: [
        {
          id: "family",
          label: "عدد أفراد الأسرة",
          fieldId: "familySize",
          kind: "select",
          stage: "applicant",
          required: true,
          matchPolicy: "unique",
          bands: sizes.map(size => ({
            id: `n${size}`,
            label: size,
            equals: size,
            effects: [{ type: "score", points: Number(size) }],
          })),
        },
      ],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      dictionaryMappings: sizes.map(size => ({
        fieldKey: "familySize",
        sourceOptionId: size,
        targetBandId: `n${size}`,
      })),
    };
    const fieldSchema = {
      fields: [
        { id: "fullName", label: "الاسم", stage: "applicant", required: true },
        {
          id: "familySize",
          label: "عدد أفراد الأسرة",
          kind: "select",
          stage: "applicant",
          required: true,
          options: [
            ...sizes.map(size => ({ id: size, labelAr: size })),
            { id: "other", labelAr: "أخرى (حدد)", isOther: true },
          ],
        },
      ],
      requiredDocuments: ["identity"],
    };
    const type = Number(
      (
        await database.db.insert(supportTypes).values({
          code: `family_${randomUUID().slice(0, 8)}`,
          name: "دعم الأسرة",
          description: "دعم الأسرة",
        })
      )[0].insertId
    );
    const policyId = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId: type, name: "سياسة دعم الأسرة" })
      )[0].insertId
    );
    const from = new Date(Date.now() - 60_000);
    const versionId = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          policyId,
          versionNumber: 1,
          status: "published",
          effectiveFrom: from,
          publishedAt: from,
          createdByUserId: seed.users.policy_officer,
          fieldSchema,
          ruleSchema,
          explanationSchema: { summary: "دعم الأسرة" },
        })
      )[0].insertId
    );
    await database.db
      .insert(activeSupportTypePolicies)
      .values({ supportTypeId: type, policyVersionId: versionId });
    const as = actors(seed);
    const data = { fullName: "أسرة كبيرة", familySize: "other" };
    await expect(
      as.applicant.submit({
        supportTypeId: type,
        applicantData: data,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("أخرى (حدد)"),
    });
    expect(
      await database.db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.supportTypeId, type))
    ).toHaveLength(0);
    expect(storage.storagePut).not.toHaveBeenCalled();
    // فحص T02 نفسه (validate_against_policy) يوقفه بـ missing_data لا برفض.
    const check = await ENTRY_CHECKS.validate_against_policy({
      tx: database.db,
      app: { id: 0, supportTypeId: type, applicantData: data } as never,
      input: { documents: [{ documentType: "identity" }] },
      now: new Date(),
    } as never);
    expect(check).toMatchObject({
      ok: false,
      stops: ["missing_data"],
      message: expect.stringContaining("عدد أفراد الأسرة"),
    });
    const accepted = await as.applicant.submit({
      supportTypeId: type,
      applicantData: { ...data, familySizeOtherText: "10 أفراد" },
      documents: [pdf("identity")],
      idempotencyKey: key(),
    });
    expect(accepted.evaluation.outcome).toBe("needs_review");
    const family = (
      accepted.evaluation.factors as Array<{
        factorId: string;
        status: string;
        score: number | null;
        appliedEffects?: Array<{ type: string; code?: string }>;
      }>
    ).find(factor => factor.factorId === "family")!;
    expect(family).toMatchObject({ status: "unmatched", score: null });
    expect(family.appliedEffects).toEqual([
      expect.objectContaining({ type: "referral", code: "other_specify" }),
    ]);
    const app = (
      await database.db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.id, accepted.applicationId))
    )[0];
    expect(app.applicantData).toMatchObject({
      familySize: "other",
      familySizeOtherText: "10 أفراد",
    });
  });

  it("قيمة خارج الخيارات المعلنة (شريحة غير معلنة أو قيمة API عشوائية) لا تُقدَّم ولا يُنشأ طلب، والمقبول لا يصدر محركه category-names الاحتياطي", async () => {
    const ruleSchema = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 1 },
      factors: [
        {
          id: "marital",
          label: "الحالة الاجتماعية",
          fieldId: "maritalStatus",
          kind: "select",
          stage: "applicant",
          required: true,
          matchPolicy: "unique",
          bands: ["single", "married", "widowed"].map(id => ({
            id,
            label: id,
            equals: id,
            effects: [{ type: "score", points: 1 }],
          })),
        },
      ],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      dictionaryMappings: ["single", "married"].map(id => ({
        fieldKey: "maritalStatus",
        sourceOptionId: id,
        targetBandId: id,
      })),
    };
    const fieldSchema = {
      fields: [
        { id: "fullName", label: "الاسم", stage: "applicant", required: true },
        {
          id: "maritalStatus",
          label: "الحالة الاجتماعية",
          kind: "select",
          stage: "applicant",
          required: true,
          options: [
            { id: "single", labelAr: "أعزب" },
            { id: "married", labelAr: "متزوج" },
            { id: "other", labelAr: "أخرى (حدد)", isOther: true },
          ],
        },
      ],
      requiredDocuments: ["identity"],
    };
    const type = Number(
      (
        await database.db.insert(supportTypes).values({
          code: `mapping_${randomUUID().slice(0, 8)}`,
          name: "دعم الحالة",
          description: "نوع دعم لاختبار الربط",
        })
      )[0].insertId
    );
    const policyId = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId: type, name: "سياسة الربط" })
      )[0].insertId
    );
    const from = new Date(Date.now() - 60_000);
    const versionId = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          policyId,
          versionNumber: 1,
          status: "published",
          effectiveFrom: from,
          publishedAt: from,
          createdByUserId: seed.users.policy_officer,
          fieldSchema,
          ruleSchema,
          explanationSchema: { summary: "نوع دعم لاختبار الربط" },
        })
      )[0].insertId
    );
    await database.db
      .insert(activeSupportTypePolicies)
      .values({ supportTypeId: type, policyVersionId: versionId });
    const as = actors(seed);
    for (const value of ["widowed", "anything"]) {
      const applicantData = { fullName: "متقدم", maritalStatus: value };
      await expect(
        as.applicant.submit({
          supportTypeId: type,
          applicantData,
          documents: [pdf("identity")],
          idempotencyKey: key(),
        }),
        value
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("«الحالة الاجتماعية» من القائمة"),
      });
      const check = await ENTRY_CHECKS.validate_against_policy({
        tx: database.db,
        app: { id: 0, supportTypeId: type, applicantData } as never,
        input: { documents: [{ documentType: "identity" }] },
        now: new Date(),
      } as never);
      expect(check).toMatchObject({ ok: false, stops: ["missing_data"] });
    }
    expect(
      await database.db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.supportTypeId, type))
    ).toHaveLength(0);
    expect(storage.storagePut).not.toHaveBeenCalled();
    const accepted = await as.applicant.submit({
      supportTypeId: type,
      applicantData: { fullName: "متقدم", maritalStatus: "married" },
      documents: [pdf("identity")],
      idempotencyKey: key(),
    });
    const evaluations = await database.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, accepted.applicationId));
    expect(evaluations.length).toBeGreaterThan(0);
    expect(JSON.stringify(evaluations.map(row => row.factorResults))).not.toContain(
      "category-names"
    );
  });

  it("الاستكمال (T06) لا يحوّل إلى «أخرى (حدد)» بلا نص، ولا يمسح نصها القائم، ولا يُكتب شيء عند الرفض", async () => {
    // نسخة البذرة تعلن ملكية السكن بخيار «أخرى (حدد)» (حقل من مرحلة المتقدم).
    const seeded = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId))
    )[0];
    const base = seeded.fieldSchema as { fields: unknown[]; requiredDocuments: unknown[] };
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        fieldSchema: {
          ...base,
          fields: [
            ...base.fields,
            {
              id: "housingOwnership",
              label: "ملكية السكن",
              kind: "select",
              stage: "applicant",
              options: [
                { id: "rent", labelAr: "إيجار" },
                { id: "owned", labelAr: "ملك" },
                { id: "other", labelAr: "أخرى (حدد)", isOther: true },
              ],
            },
          ],
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const as = actors(seed);
    const id = (
      await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).applicationId;
    const openRequest = async () =>
      (
        await database.db
          .select()
          .from(completionRequests)
          .where(
            and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open"))
          )
      )[0]!;
    const dataOf = async () =>
      (
        await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
      )[0].applicantData as Record<string, unknown>;
    await as.researcher.requestCompletion({
      applicationId: id,
      items: [{ code: "housing", factKey: "housingOwnership" }],
      applicantInstructions: "حدّث ملكية السكن.",
      internalNote: "ملاحظة داخلية",
      idempotencyKey: key(),
    });
    let request = await openRequest();
    const provide = (dataPatch: Record<string, unknown>) =>
      as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: dataPatch as never,
        idempotencyKey: key(),
      });
    // التحويل إلى «أخرى» بلا نصها: مرفوض، والطلب مفتوح والبيانات كما هي.
    await expect(provide({ housingOwnership: "other" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("اكتب ما ينطبق"),
    });
    expect((await openRequest()).id).toBe(request.id);
    expect((await dataOf()).housingOwnership).toBe("rent");
    await expect(
      provide({ housingOwnership: "other", housingOwnershipOtherText: "سكن مع الأقارب" })
    ).resolves.toMatchObject({ success: true });
    expect(await dataOf()).toMatchObject({
      housingOwnership: "other",
      housingOwnershipOtherText: "سكن مع الأقارب",
    });
    // طلب استكمال آخر لمعلومة غير السكن: مسح نص «أخرى» القائم أو تقصيره مرفوض، والنص باقٍ.
    await as.researcher.requestCompletion({
      applicationId: id,
      items: [{ code: "income", factKey: "monthlyIncome" }],
      applicantInstructions: "حدّث الدخل الشهري.",
      internalNote: "ملاحظة داخلية",
      idempotencyKey: key(),
    });
    request = await openRequest();
    for (const text of ["", "x", null]) {
      await expect(
        provide({ monthlyIncome: 900, housingOwnershipOtherText: text }),
        String(text)
      ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("لا تمسح") });
    }
    expect(await dataOf()).toMatchObject({
      housingOwnership: "other",
      housingOwnershipOtherText: "سكن مع الأقارب",
      monthlyIncome: COMPLETE_DATA.monthlyIncome,
    });
    await expect(provide({ monthlyIncome: 900 })).resolves.toMatchObject({ success: true });
    expect(await dataOf()).toMatchObject({
      housingOwnershipOtherText: "سكن مع الأقارب",
      monthlyIncome: 900,
    });
  });

  it("احتياط تحت القفل: provideCompletionHandler يفحص البيانات المدمجة، فـ«أخرى» محفوظة بلا نص (كتابة خارج الموجّه) توقف T06 بـ missing_data ولا يُكتب شيء", async () => {
    const seeded = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId))
    )[0];
    const base = seeded.fieldSchema as { fields: unknown[]; requiredDocuments: unknown[] };
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        fieldSchema: {
          ...base,
          fields: [
            ...base.fields,
            {
              id: "housingOwnership",
              label: "ملكية السكن",
              kind: "select",
              stage: "applicant",
              options: [
                { id: "rent", labelAr: "إيجار" },
                { id: "other", labelAr: "أخرى (حدد)", isOther: true },
              ],
            },
          ],
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const as = actors(seed);
    const id = (
      await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: {
          ...COMPLETE_DATA,
          housingOwnership: "other",
          housingOwnershipOtherText: "سكن مع الأقارب",
        },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).applicationId;
    // كتابة خارج الموجّه (تعديل مباشر أو مستدعٍ آخر للمعالج): «أخرى» محفوظة بلا نصها.
    const stored = (
      await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
    )[0];
    const { housingOwnershipOtherText: _dropped, ...withoutText } = stored.applicantData as Record<
      string,
      unknown
    >;
    await database.db
      .update(supportApplications)
      .set({ applicantData: withoutText })
      .where(eq(supportApplications.id, id));
    await as.researcher.requestCompletion({
      applicationId: id,
      items: [{ code: "income", factKey: "monthlyIncome" }],
      applicantInstructions: "حدّث الدخل الشهري.",
      internalNote: "ملاحظة داخلية",
      idempotencyKey: key(),
    });
    const request = (
      await database.db
        .select()
        .from(completionRequests)
        .where(and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open")))
    )[0]!;
    // الدفعة نفسها سليمة (completionDataPatchIssue يقبلها)، والخلل في المدمج وحده.
    const error = await as.applicant
      .provideCompletion({
        applicationId: id,
        completionRequestId: request.id,
        dataPatch: { monthlyIncome: 900 },
        idempotencyKey: key(),
      })
      .catch(caught => caught);
    expect(workflowCauseOf(error)?.stops).toContain("missing_data");
    // المتقدم يرى رسالة رمز التوقف كما في بقية توقفات T06 (رسالة المعالج للموظفين والسجل).
    expect(String(error?.message)).toContain("أكمل بيانات طلبك");
    const after = (
      await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
    )[0];
    expect(after.applicantData).toEqual(withoutText);
    expect(
      (
        await database.db
          .select()
          .from(completionRequests)
          .where(eq(completionRequests.id, request.id))
      )[0].status
    ).toBe("open");
  });
});
