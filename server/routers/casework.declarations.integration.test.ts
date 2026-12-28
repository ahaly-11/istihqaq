/**
 * إقرارات المتقدم على MySQL 8 حقيقية عبر الموجّه:
 *  - casework.declarationProposals: حقول مرحلة المتقدم المرئية بمفاتيح قاموس نشطة، بلا مفاتيح لها حقيقة غير منسوخة، والقيمة تُقرأ من الخادم،
 *    والحساس مقنَّع ما لم تصرّح البطاقة بـ sensitivity:"normal" (البطاقة الفارغة = مقنَّعة)، ولا يقرؤها غير الباحث وصاحب الاعتماد.
 *  - casework.adoptDeclarations: يعيد الخادم حساب الاقتراحات ويرفض ما خارجها، ويكتب حقائق declared بمسجّل ctx.user.id، ويُعد المتبنّي دارسًا.
 *  - casework.recordFact supersedesFactId: لا عبر طلبات (IDOR) ولا عبر مفاتيح ولا منسوخة مرتين، والرتبة الأدنى تلزمها changeKind وسبب.
 *  - التبنّي وحده لا يغيّر مخرجات المقيّم (بايتًا ببايت)، ومسار الترقية: قيمة موثقة تخالف قيمة المتقدم = conflicting ظاهر لا مخفي.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applicationEvents,
  applicationFacts,
  criteriaPolicyVersions,
  fieldDefinitions,
  supportApplications,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import type { ConditionV2 } from "@shared/rules/conditionsV2";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { contextFor } from "./applicationFlow.contexts.support";
import { appRouter } from "../routers";
import { workflowCauseOf, type Tx } from "../workflow/contract";
import { loadConditionContext } from "../workflow/conditionContext";
import { evaluateCondition } from "../rules/v2/conditions";
import { evaluateEligibility, type EligibilityRuleSchema } from "../rulesEngine";
import { policyDataFromFacts } from "../domain/caseworkWorkflow";
import {
  CASEWORK_EVENT_TYPES,
  caseworkActorsFrom,
  decisionByResearcherError,
} from "../domain/separationOfDuties";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 180_000 });

const key = () => randomUUID();
const DESCRIPTION = "مفهوم اختبار لإقرارات المتقدم";
const FIELD_SCHEMA = {
  traceabilityVersion: 1,
  requiredDocuments: [],
  fields: [
    {
      id: "monthlyIncome",
      dictionaryKey: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      stage: "applicant",
      required: false,
      answerType: "money",
    },
    {
      id: "dependents",
      dictionaryKey: "dependents",
      label: "عدد المعالين",
      stage: "applicant",
      required: false,
      answerType: "integer",
    },
    {
      id: "healthStatus",
      dictionaryKey: "healthStatus",
      label: "الحالة الصحية",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
    {
      id: "socialSecurityBeneficiary",
      dictionaryKey: "socialSecurityBeneficiary",
      label: "مستفيد من الضمان",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
    {
      id: "rentAmount",
      dictionaryKey: "rentAmount",
      label: "قيمة الإيجار",
      stage: "applicant",
      required: false,
      answerType: "money",
      showWhen: { op: "equals", field: "housingOwnership", value: "rent" },
    },
    {
      id: "housingOwnership",
      dictionaryKey: "housingOwnership",
      label: "ملكية السكن",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
    {
      id: "reviewOnly",
      dictionaryKey: "reviewOnly",
      label: "تقدير الباحث",
      stage: "review",
      required: false,
      answerType: "text",
    },
    {
      id: "noDefinition",
      dictionaryKey: "noDefinition",
      label: "بلا قاموس",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
    {
      id: "blankAnswer",
      dictionaryKey: "blankAnswer",
      label: "إجابة فارغة",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
    {
      id: "unknownAnswer",
      dictionaryKey: "unknownAnswer",
      label: "إجابة غير معروفة",
      stage: "applicant",
      required: false,
      answerType: "text",
    },
  ],
};
/** المفهوم ← بطاقته (null = بلا بطاقة = مقنَّع). */
const DEFINITIONS: Record<string, { name: string; card: Record<string, unknown> | null }> = {
  monthlyIncome: { name: "إجمالي الدخل الشهري", card: { sensitivity: "normal" } },
  dependents: { name: "عدد المعالين", card: null },
  healthStatus: { name: "الحالة الصحية", card: { sensitivity: "sensitive" } },
  socialSecurityBeneficiary: { name: "مستفيد من الضمان", card: { sensitivity: "normal" } },
  rentAmount: { name: "قيمة الإيجار", card: { sensitivity: "normal" } },
  housingOwnership: { name: "ملكية السكن", card: { sensitivity: "normal" } },
  reviewOnly: { name: "تقدير الباحث", card: { sensitivity: "normal" } },
  blankAnswer: { name: "إجابة فارغة", card: { sensitivity: "normal" } },
  unknownAnswer: { name: "إجابة غير معروفة", card: { sensitivity: "normal" } },
};
const CONDITION: ConditionV2 = {
  id: "c.ss",
  label: "الضمان",
  sourceKey: "tpl.test.1",
  subject: "application",
  strength: "mandatory",
  whenFalse: "block",
  whenUnknown: "request_evidence",
  evaluation: { kind: "fact_boolean", factKey: "socialSecurityBeneficiary" },
};
const APPLICANT_DATA = {
  monthlyIncome: 2500,
  dependents: 6,
  healthStatus: "chronic",
  socialSecurityBeneficiary: true,
  housingOwnership: "own",
  rentAmount: 900,
  reviewOnly: "x",
  noDefinition: "y",
  blankAnswer: "  ",
  unknownAnswer: "unknown",
};

describeWithMysql("إقرارات المتقدم كحقائق مقترحة على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const caller = (id: number, roles: Role[]) => appRouter.createCaller(contextFor(id, roles));
  const researcher = () => caller(seed.users.researcher, ["researcher"]).casework;

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    await t.db
      .update(criteriaPolicyVersions)
      .set({ fieldSchema: FIELD_SCHEMA })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await t.db
      .delete(fieldDefinitions)
      .where(inArray(fieldDefinitions.key, Object.keys(DEFINITIONS)));
    for (const [definitionKey, definition] of Object.entries(DEFINITIONS)) {
      await t.db.insert(fieldDefinitions).values({
        key: definitionKey,
        name: definition.name,
        description: DESCRIPTION,
        kind: "select",
        defaultStage: "applicant",
        isActive: 1,
        card: definition.card,
      });
    }
  });

  async function studiedApp(
    data: Record<string, unknown> = APPLICANT_DATA,
    extra: Record<string, unknown> = {}
  ) {
    const since = new Date(Date.now() - 60_000);
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `DC-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: data,
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      submittedAt: since,
      versionPinnedAt: since,
      versionReferenceDate: since,
      versionSelectionRule: "submitted_at",
      ...extra,
    } as never);
    return Number(created[0].insertId);
  }
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const factsOf = (id: number) =>
    t.db
      .select()
      .from(applicationFacts)
      .where(eq(applicationFacts.applicationId, id))
      .orderBy(applicationFacts.id);
  const eventsOf = (id: number, eventType: string) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(
        and(eq(applicationEvents.applicationId, id), eq(applicationEvents.eventType, eventType))
      )
      .orderBy(applicationEvents.id);
  const proposalKeys = async (id: number) =>
    (await researcher().declarationProposals({ applicationId: id })).proposals.map(
      item => item.fieldKey
    );
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      caught => caught
    );
    expect(error, "يُتوقع رفض").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      stops: workflowCauseOf(error)?.stops,
    };
  };
  const adopt = (applicationId: number, fieldKeys: string[], idempotencyKey = key()) =>
    researcher().adoptDeclarations({ applicationId, fieldKeys, idempotencyKey });
  const verified = (applicationId: number, extra: Record<string, unknown> = {}) =>
    researcher().recordFact({
      applicationId,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "verified",
      value: { value: 3000 },
      evidenceState: "verified",
      sourceKind: "document",
      idempotencyKey: key(),
      ...extra,
    } as never);

  it("الاقتراحات: حقول المتقدم المرئية بمفاتيح قاموس نشطة وقيمة معلنة فقط (لا مخفي بـ showWhen ولا مراجعة ولا بلا قاموس ولا فراغ ولا «غير معروف»)", async () => {
    const id = await studiedApp();
    expect((await proposalKeys(id)).sort()).toEqual([
      "dependents",
      "healthStatus",
      "housingOwnership",
      "monthlyIncome",
      "socialSecurityBeneficiary",
    ]);
    // المفهوم المعطّل لا يُقترح.
    await t.db
      .update(fieldDefinitions)
      .set({ isActive: 0 })
      .where(eq(fieldDefinitions.key, "housingOwnership"));
    expect(await proposalKeys(id)).not.toContain("housingOwnership");
    // وبصير الحقل المخفي ظاهرًا إن تغيّرت بوابته.
    const renting = await studiedApp({ ...APPLICANT_DATA, housingOwnership: "rent" });
    expect(await proposalKeys(renting)).toContain("rentAmount");
  });

  it("الاقتراحات تستبعد المفاتيح التي لها حقيقة غير منسوخة، وتعيد المنسوخة", async () => {
    const id = await studiedApp();
    await adopt(id, ["monthlyIncome"]);
    expect(await proposalKeys(id)).not.toContain("monthlyIncome");
    const [declared] = await factsOf(id);
    await verified(id, { supersedesFactId: declared.id, sourceKind: "document" });
    expect(await proposalKeys(id)).not.toContain("monthlyIncome");
    // حقيقة بمفتاح آخر مسجلة مباشرة (بلا تبنٍّ) تستبعد مفتاحها أيضًا.
    await researcher().recordFact({
      applicationId: id,
      fieldKey: "dependents",
      fieldLabel: "عدد المعالين",
      valueKind: "verified",
      value: { value: 5 },
      evidenceState: "verified",
      sourceKind: "document",
      idempotencyKey: key(),
    } as never);
    expect(await proposalKeys(id)).not.toContain("dependents");
  });

  it("الحساس مقنَّع ما لم تصرّح البطاقة بـ normal، والبطاقة الفارغة مقنَّعة، والقيمة لا تظهر في أي موضع من الاستجابة", async () => {
    const id = await studiedApp();
    const { proposals } = await researcher().declarationProposals({ applicationId: id });
    const by = Object.fromEntries(proposals.map(item => [item.fieldKey, item]));
    expect(by.monthlyIncome).toMatchObject({
      masked: false,
      value: 2500,
      fieldLabel: "إجمالي الدخل الشهري",
    });
    expect(by.dependents).toMatchObject({ masked: true, value: null });
    expect(by.healthStatus).toMatchObject({ masked: true, value: null });
    const masked = JSON.stringify([by.dependents, by.healthStatus]);
    expect(masked).not.toContain("chronic");
    expect(masked).not.toMatch(/\b6\b/);
    // البطاقة الصريحة بـ personal مقنَّعة أيضًا (لا يُرفع القناع إلا بـ normal).
    await t.db
      .update(fieldDefinitions)
      .set({ card: { sensitivity: "personal" } })
      .where(eq(fieldDefinitions.key, "monthlyIncome"));
    expect(
      (await researcher().declarationProposals({ applicationId: id })).proposals.find(
        item => item.fieldKey === "monthlyIncome"
      )
    ).toMatchObject({ masked: true, value: null });
  });

  it("عضو اللجنة (ولو متنحيًا) والمتقدم والمدخل بالنيابة وغيرهم يُحجبون ببوابة الصلاحية، وطرف الطلب من الباحثين FORBIDDEN، وصاحب الاعتماد يقرأ", async () => {
    const id = await studiedApp();
    const blocked: Array<[string, Role[], number]> = [
      ["committee_member", ["committee_member"], seed.users.committee_member],
      ["committee_chair", ["committee_chair"], seed.users.committee_chair],
      ["applicant", ["applicant"], seed.users.applicant],
      ["proxy_applicant", ["proxy_applicant"], seed.users.proxy_applicant],
      ["finance", ["finance"], seed.users.finance],
      ["system_admin", ["system_admin"], seed.users.system_admin],
    ];
    for (const [label, roles, userId] of blocked) {
      const error = await failure(
        caller(userId, roles).casework.declarationProposals({ applicationId: id })
      );
      expect(error.code, label).toBe("FORBIDDEN");
    }
    const asParty = await studiedApp(APPLICANT_DATA, { applicantUserId: seed.users.researcher });
    expect(
      (await failure(researcher().declarationProposals({ applicationId: asParty }))).code
    ).toBe("FORBIDDEN");
    const proxied = await studiedApp(APPLICANT_DATA, { submittedByUserId: seed.users.researcher });
    expect(
      (await failure(researcher().declarationProposals({ applicationId: proxied }))).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await caller(seed.users.approval_authority, [
          "approval_authority",
        ]).casework.declarationProposals({ applicationId: id })
      ).proposals.length
    ).toBeGreaterThan(0);
  });

  it("التبنّي: يكتب حقائق declared بقيمة الخادم ومسجّلها ctx.user.id (ولو كانت مقنَّعة) ويزيد dataRevision، والحدث بلا قيم", async () => {
    const id = await studiedApp();
    const before = await appRow(id);
    const result = await adopt(id, ["monthlyIncome", "healthStatus"]);
    expect(result).toMatchObject({ adopted: 2, success: true });
    const facts = await factsOf(id);
    expect(facts).toHaveLength(2);
    const income = facts.find(fact => fact.fieldKey === "monthlyIncome")!;
    const health = facts.find(fact => fact.fieldKey === "healthStatus")!;
    expect(income).toMatchObject({
      valueKind: "declared",
      evidenceState: "declared",
      sourceKind: "declaration",
      isPolicyValue: 0,
      applicability: "applicable",
      recordedByUserId: seed.users.researcher,
      fieldLabel: "إجمالي الدخل الشهري",
      supersedesFactId: null,
    });
    expect(income.value).toEqual({ value: 2500 });
    expect(health.value).toEqual({ value: "chronic" });
    expect((await appRow(id)).dataRevision).toBe(before.dataRevision + 1);
    const [event] = await eventsOf(id, "case_declarations_adopted");
    expect(event.actorUserId).toBe(seed.users.researcher);
    expect(JSON.stringify(event)).not.toContain("chronic");
    expect(JSON.stringify(event)).not.toContain("2500");
    expect(event.metadata).toMatchObject({ fieldKeys: ["healthStatus", "monthlyIncome"].sort() });
  });

  it("التبنّي يرفض ما خارج الاقتراحات (مخفي، مراجعة، بلا قاموس، فارغ، لديه حقيقة، مجهول المفتاح، مكرر) ولا يكتب شيئًا", async () => {
    const id = await studiedApp();
    await adopt(id, ["dependents"]);
    const baseline = (await factsOf(id)).length;
    for (const fieldKeys of [
      ["rentAmount"],
      ["reviewOnly"],
      ["noDefinition"],
      ["blankAnswer"],
      ["unknownAnswer"],
      ["dependents"],
      ["notAKey"],
      ["monthlyIncome", "rentAmount"],
      ["monthlyIncome", "monthlyIncome"],
      [],
    ]) {
      const error = await failure(adopt(id, fieldKeys));
      expect(error.code, JSON.stringify(fieldKeys)).toBe("BAD_REQUEST");
    }
    expect(await factsOf(id)).toHaveLength(baseline);
    expect(await eventsOf(id, "case_declarations_adopted")).toHaveLength(1);
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد النتيجة بلا كتابة ثانية، وبمدخل آخر CONFLICT idempotency_conflict", async () => {
    const id = await studiedApp();
    const idempotencyKey = key();
    const first = await adopt(id, ["monthlyIncome"], idempotencyKey);
    const replay = await adopt(id, ["monthlyIncome"], idempotencyKey);
    expect(replay).toEqual(first);
    expect(await factsOf(id)).toHaveLength(1);
    expect(await eventsOf(id, "case_declarations_adopted")).toHaveLength(1);
    expect(await failure(adopt(id, ["dependents"], idempotencyKey))).toMatchObject({
      code: "CONFLICT",
      stops: ["idempotency_conflict"],
    });
    expect(await factsOf(id)).toHaveLength(1);
  });

  it("التبنّي يحترم حراس الدراسة: طرف الطلب والحالة النهائية وغير المقدَّم", async () => {
    const asParty = await studiedApp(APPLICANT_DATA, { applicantUserId: seed.users.researcher });
    expect((await failure(adopt(asParty, ["monthlyIncome"]))).code).toBe("FORBIDDEN");
    const draft = await studiedApp(APPLICANT_DATA, { requestStatus: "draft", state: "draft" });
    expect((await failure(adopt(draft, ["monthlyIncome"]))).code).toMatch(/FORBIDDEN|BAD_REQUEST/);
    expect(await factsOf(draft)).toHaveLength(0);
    const asCommittee = await failure(
      caller(seed.users.committee_member, ["committee_member"]).casework.adoptDeclarations({
        applicationId: await studiedApp(),
        fieldKeys: ["monthlyIncome"],
        idempotencyKey: key(),
      })
    );
    expect(asCommittee.code).toBe("FORBIDDEN");
  });

  it("فصل الواجبات: المتبنّي يُعد دارسًا (حدثه من أحداث الدراسة) فلا يسجل قرار اللجنة في الطلب نفسه", async () => {
    const id = await studiedApp();
    await adopt(id, ["monthlyIncome"]);
    expect(CASEWORK_EVENT_TYPES as readonly string[]).toContain("case_declarations_adopted");
    const events = await t.db
      .select({
        eventType: applicationEvents.eventType,
        actorUserId: applicationEvents.actorUserId,
      })
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id));
    const actors = caseworkActorsFrom({
      eventActorIds: events
        .filter(event => (CASEWORK_EVENT_TYPES as readonly string[]).includes(event.eventType))
        .map(event => event.actorUserId),
    });
    expect(actors).toContain(seed.users.researcher);
    expect(decisionByResearcherError(seed.users.researcher, actors)).not.toBeNull();
  });

  describe("supersedesFactId في recordFact", () => {
    it("حقيقة طلب آخر أو مفتاح آخر أو منسوخة سلفًا = BAD_REQUEST بلا كتابة (IDOR)", async () => {
      const a = await studiedApp();
      const b = await studiedApp();
      await adopt(a, ["monthlyIncome", "dependents"]);
      await adopt(b, ["monthlyIncome"]);
      const [aIncome, aDependents] = await factsOf(a);
      const [bIncome] = await factsOf(b);
      const count = (await factsOf(a)).length;
      expect((await failure(verified(a, { supersedesFactId: bIncome.id }))).code).toBe(
        "BAD_REQUEST"
      );
      expect((await failure(verified(a, { supersedesFactId: aDependents.id }))).code).toBe(
        "BAD_REQUEST"
      );
      expect((await failure(verified(a, { supersedesFactId: 99_999_999 }))).code).toBe(
        "BAD_REQUEST"
      );
      expect(await factsOf(a)).toHaveLength(count);
      expect(await factsOf(b)).toHaveLength(1);
      await verified(a, { supersedesFactId: aIncome.id });
      expect(
        (await failure(verified(a, { supersedesFactId: aIncome.id, value: { value: 3100 } }))).code
      ).toBe("BAD_REQUEST");
      expect(await factsOf(a)).toHaveLength(count + 1);
    });

    it("رتبة المصدر لا تقل عن رتبة المنسوخة، وإلا لزمت changeKind وسبب؛ وchangeKind بلا إحلال مرفوضة", async () => {
      const id = await studiedApp();
      await researcher().recordFact({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 2600 },
        evidenceState: "verified",
        sourceKind: "official_source",
        idempotencyKey: key(),
      } as never);
      const [official] = await factsOf(id);
      const lower = {
        supersedesFactId: official.id,
        sourceKind: "declaration",
        valueKind: "declared",
        evidenceState: "declared",
        value: { value: 2700 },
      };
      expect((await failure(verified(id, lower))).code).toBe("BAD_REQUEST");
      expect((await failure(verified(id, { ...lower, changeKind: "correction" }))).code).toBe(
        "BAD_REQUEST"
      );
      expect(
        (
          await failure(
            verified(id, { ...lower, changeKind: "correction", changeRationale: "قصير" })
          )
        ).code
      ).toBe("BAD_REQUEST");
      await verified(id, {
        ...lower,
        changeKind: "correction",
        changeRationale: "المصدر الرسمي أخطأ في الرقم وصُحح بمستند",
      });
      const facts = await factsOf(id);
      expect(facts).toHaveLength(2);
      expect(facts[1]).toMatchObject({ supersedesFactId: official.id, changeKind: "correction" });
      const [event] = (await eventsOf(id, "case_fact_recorded")).slice(-1);
      expect(event.metadata).toMatchObject({
        supersedesFactId: official.id,
        changeKind: "correction",
        changeRationale: "المصدر الرسمي أخطأ في الرقم وصُحح بمستند",
      });
      // changeKind بلا إحلال.
      expect(
        (
          await failure(
            verified(id, { changeKind: "correction", changeRationale: "سبب كافٍ للتصحيح هنا" })
          )
        ).code
      ).toBe("BAD_REQUEST");
    });

    it("الحقيقة المنسوخة تختفي من loadConditionContext، ولا تمنع الارتقاء بالرتبة بلا changeKind", async () => {
      const id = await studiedApp();
      await adopt(id, ["monthlyIncome"]);
      const [declared] = await factsOf(id);
      const ctxBefore = await loadConditionContext(
        t.db as unknown as Tx,
        { id },
        { policyVersionId: seed.policyVersionId, evaluationDate: new Date() }
      );
      expect(ctxBefore.facts!.map(fact => fact.id)).toEqual([declared.id]);
      await verified(id, { supersedesFactId: declared.id, sourceKind: "document" });
      const ctxAfter = await loadConditionContext(
        t.db as unknown as Tx,
        { id },
        { policyVersionId: seed.policyVersionId, evaluationDate: new Date() }
      );
      expect(ctxAfter.facts!.map(fact => fact.id)).not.toContain(declared.id);
      expect(ctxAfter.facts).toHaveLength(1);
    });
  });

  describe("التبنّي ومسار الترقية", () => {
    const evaluate = async (id: number) => {
      const app = await appRow(id);
      const version = (
        await t.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, seed.policyVersionId))
      )[0];
      const at = new Date("2026-10-01T09:00:00Z");
      const conditionCtx = await loadConditionContext(
        t.db as unknown as Tx,
        { id },
        { policyVersionId: seed.policyVersionId, evaluationDate: at, referenceDate: at }
      );
      const facts = await factsOf(id);
      const data = policyDataFromFacts(
        app.applicantData as Record<string, unknown>,
        facts as never
      );
      const engine = evaluateEligibility(
        version.ruleSchema as EligibilityRuleSchema,
        data,
        "review",
        { ...conditionCtx, household: null }
      );
      const outcome = evaluateCondition(CONDITION, {
        data,
        facts: conditionCtx.facts,
        referenceDate: at,
        evaluationDate: at,
        judgments: conditionCtx.judgments!,
      });
      return { json: JSON.stringify({ engine, outcome }), outcome };
    };

    it("تبنّي كل الاقتراحات لا يغيّر مخرجات المقيّم بايتًا ببايت", async () => {
      const id = await studiedApp();
      const before = await evaluate(id);
      expect(before.outcome).toMatchObject({ truth: "true", evidence: "insufficient" });
      await adopt(id, await proposalKeys(id));
      expect((await factsOf(id)).length).toBeGreaterThan(3);
      const after = await evaluate(id);
      expect(after.json).toBe(before.json);
    });

    it("التبنّي يفشل مغلقًا: حقل معرّفه يخالف مفتاح قاموسه وشرط v2 يقرأ المفتاح لا يُقترح ولا يُتبنّى، ومخرجات المقيّم بلا تغيير", async () => {
      const aliased = {
        ...FIELD_SCHEMA,
        fields: [
          ...FIELD_SCHEMA.fields.filter(item => item.id !== "socialSecurityBeneficiary"),
          {
            id: "ssAnswer",
            dictionaryKey: "socialSecurityBeneficiary",
            label: "مستفيد من الضمان",
            stage: "applicant",
            required: false,
            answerType: "text",
          },
        ],
      };
      await t.db
        .update(criteriaPolicyVersions)
        .set({ fieldSchema: aliased })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const { socialSecurityBeneficiary: _omit, ...rest } = APPLICANT_DATA;
      const id = await studiedApp({ ...rest, ssAnswer: true });
      const before = await evaluate(id);
      expect(await proposalKeys(id)).not.toContain("socialSecurityBeneficiary");
      expect((await failure(adopt(id, ["socialSecurityBeneficiary"]))).code).toBe("BAD_REQUEST");
      expect(await factsOf(id)).toHaveLength(0);
      expect((await evaluate(id)).json).toBe(before.json);
    });

    it("المفتاح المشترك: حقل سابق مخفي بـ showWhen أو مراجعة لا يُتبنّى منه شيء، والحقيقة تساوي ما عرضه الاقتراح ولا تكون not_applicable", async () => {
      const shared = {
        ...FIELD_SCHEMA,
        fields: [
          {
            id: "incomeIfRenting",
            dictionaryKey: "monthlyIncome",
            label: "دخل المستأجر",
            stage: "applicant",
            required: false,
            answerType: "money",
            showWhen: { op: "equals", field: "housingOwnership", value: "rent" },
          },
          {
            id: "incomeReview",
            dictionaryKey: "monthlyIncome",
            label: "دخل الباحث",
            stage: "review",
            required: false,
            answerType: "money",
          },
          ...FIELD_SCHEMA.fields,
        ],
      };
      await t.db
        .update(criteriaPolicyVersions)
        .set({ fieldSchema: shared })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const id = await studiedApp({
        ...APPLICANT_DATA,
        incomeIfRenting: "not_applicable",
        incomeReview: 111,
      });
      const proposal = (
        await researcher().declarationProposals({ applicationId: id })
      ).proposals.find(item => item.fieldKey === "monthlyIncome")!;
      expect(proposal).toMatchObject({ masked: false, value: 2500 });
      await adopt(id, ["monthlyIncome"]);
      const [fact] = await factsOf(id);
      expect(fact.value).toEqual({ value: proposal.value });
      expect(JSON.stringify(fact.value)).not.toContain("not_applicable");
    });

    it("الترقية: قيمة موثقة تخالف قيمة المتقدم = conflicting ظاهر (لا يُخفى ولا يرجّح صامتًا)، وتطابقها = بدليل كافٍ", async () => {
      const id = await studiedApp();
      await adopt(id, ["socialSecurityBeneficiary"]);
      const [declared] = await factsOf(id);
      await researcher().recordFact({
        applicationId: id,
        fieldKey: "socialSecurityBeneficiary",
        fieldLabel: "مستفيد من الضمان",
        valueKind: "verified",
        value: { value: false },
        evidenceState: "verified",
        sourceKind: "official_source",
        supersedesFactId: declared.id,
        idempotencyKey: key(),
      } as never);
      const conflicting = await evaluate(id);
      expect(conflicting.outcome).toMatchObject({ truth: "unknown", effect: "request_evidence" });
      expect(JSON.stringify(conflicting.outcome)).not.toContain('"truth":"false"');
      const [, upgrade] = await factsOf(id);
      expect(upgrade.supersedesFactId).toBe(declared.id);
      const other = await studiedApp();
      await adopt(other, ["socialSecurityBeneficiary"]);
      const [declaredOther] = await factsOf(other);
      await researcher().recordFact({
        applicationId: other,
        fieldKey: "socialSecurityBeneficiary",
        fieldLabel: "مستفيد من الضمان",
        valueKind: "verified",
        value: { value: true },
        evidenceState: "verified",
        sourceKind: "official_source",
        supersedesFactId: declaredOther.id,
        idempotencyKey: key(),
      } as never);
      expect((await evaluate(other)).outcome).toMatchObject({
        truth: "true",
        evidence: "sufficient",
      });
    });
  });
});
