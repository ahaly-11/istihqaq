/**
 * صلاحية الأدلة وترجيح المصادر على MySQL 8 حقيقية، عبر البطاقات الحقيقية
 *  - مستند دخل عمره 91 يومًا (من documentDate، وإلا من يوم رفعه) يوقف T12 بـ evidence_expired، و90 يومًا يمر (قوالب v2: 90 يومًا).
 *  - هوية منتهية قبل يوم القرار تمنع T20، وسارية حتى يومه تمر، وT12 لا يفحص الهوية.
 *  - الترجيح بعد مطابقة الفترة: رسمي ثم مستند ثم إقرار؛ والتعارض في الرتبة والفترة نفسيهما data_conflict.
 *  - النسخ القائمة (workflowSchema = NULL) بلا فحص، ومرفق اعتراض لم يُقبل خارج ملف الطلب لا يُحسب حتى يُقبل (fileDocumentsWhere).
 *  - recordFact يقبل periodStart وperiodEnd وsourceKind، وreviewDocument يقبل documentDate وexpiresAt (تواريخ محلية منتصف الليل).
 */
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applicationAppeals,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationFacts,
  criteriaPolicyVersions,
  fieldDefinitions,
  supportApplications,
} from "../../drizzle/schema";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { actors, contextFor, key } from "../routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "../routers/applicationFlow.decision.support";
import { appRouter } from "../routers";
import { workflowCauseOf } from "../workflow/contract";
import {
  documentAgeDays,
  expiredIncomeDocument,
  identityExpiredOn,
  sourcePriority,
  type FactForPriority,
} from "./evidenceValidity";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });

/** يوم الرياض اليوم (منتصف ليل محلي) مزاحًا بأيام. */
const riyadhDay = (offsetDays = 0, instant = new Date()) => {
  const riyadh = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  return new Date(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate() + offsetDays);
};
const EVIDENCE_RULES = { evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" } };
const COMPLETE = {
  fullName: "متقدم",
  monthlyIncome: 1000,
  dependents: 4,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "healthy",
};
const stopsOf = (error: unknown) => workflowCauseOf(error)?.stops ?? [];

describe("evidence-sources نقية: عمر المستند بأيام تقويم الرياض، والهوية يوم القرار، والترجيح", () => {
  const now = new Date();
  const doc = (
    values: Partial<{
      documentType: string;
      verificationState: string;
      uploadState: string | null;
      createdAt: Date;
      documentDate: Date | null;
      expiresAt: Date | null;
    }>
  ) => ({
    documentType: "bank_statement",
    verificationState: "pending",
    uploadState: "submitted",
    createdAt: now,
    documentDate: null,
    expiresAt: null,
    ...values,
  });
  it("مستند الدخل: 90 يومًا يمر و91 منتهٍ، وdocumentDate يتقدم على يوم الرفع، والمرفوض والمرحلي وغير الدخل لا تُحسب", () => {
    expect(documentAgeDays({ documentDate: riyadhDay(-91), createdAt: now }, now)).toBe(91);
    expect(
      documentAgeDays(
        { documentDate: null, createdAt: new Date(now.getTime() - 91 * 86_400_000) },
        now
      )
    ).toBe(91);
    expect(expiredIncomeDocument([doc({ documentDate: riyadhDay(-90) })], now, 90)).toBeNull();
    expect(expiredIncomeDocument([doc({ documentDate: riyadhDay(-91) })], now, 90)).not.toBeNull();
    // رُفع اليوم لكن تاريخه قديم: العمر من تاريخه.
    expect(
      expiredIncomeDocument([doc({ documentDate: riyadhDay(-120), createdAt: now })], now, 90)
    ).not.toBeNull();
    expect(
      expiredIncomeDocument(
        [
          doc({ documentDate: riyadhDay(-91), verificationState: "rejected" }),
          doc({ documentDate: riyadhDay(-91), uploadState: "staged" }),
          doc({ documentType: "identity", documentDate: riyadhDay(-400) }),
        ],
        now,
        90
      )
    ).toBeNull();
  });
  it("الهوية: المنتهية قبل يوم القرار تمنع، والسارية يومه تمر، وهوية سارية أخرى في الملف تكفي، وبلا expiresAt لا تُعد منتهية", () => {
    expect(
      identityExpiredOn([doc({ documentType: "identity", expiresAt: riyadhDay(-1) })], now)
    ).not.toBeNull();
    expect(
      identityExpiredOn([doc({ documentType: "identity", expiresAt: riyadhDay(0) })], now)
    ).toBeNull();
    expect(
      identityExpiredOn(
        [
          doc({ documentType: "identity", expiresAt: riyadhDay(-1) }),
          doc({ documentType: "identity", expiresAt: riyadhDay(30) }),
        ],
        now
      )
    ).toBeNull();
    expect(
      identityExpiredOn(
        [
          doc({
            documentType: "identity",
            expiresAt: riyadhDay(-1),
            verificationState: "rejected",
          }),
        ],
        now
      )
    ).toBeNull();
    expect(identityExpiredOn([doc({ documentType: "identity" })], now)).toBeNull();
  });
  it("الترجيح: الفترة أولًا ثم الرتبة، وقيمتان في الرتبة والفترة نفسيهما تعارض، والمتعذر والمنسوخ وبلا مصدر خارج الترجيح", () => {
    const jan = { periodStart: new Date(2026, 0, 1), periodEnd: new Date(2026, 0, 31) };
    const feb = { periodStart: new Date(2026, 1, 1), periodEnd: new Date(2026, 1, 28) };
    const fact = (
      id: number,
      value: number,
      sourceKind: FactForPriority["sourceKind"],
      period = jan,
      extra: Partial<FactForPriority> = {}
    ): FactForPriority => ({
      id,
      fieldKey: "monthlyIncome",
      value: { value },
      evidenceState: "verified",
      sourceKind,
      ...period,
      ...extra,
    });
    // شهران مختلفان بقيمتين لا تعارض.
    expect(
      sourcePriority([fact(1, 2900, "document"), fact(2, 5600, "document", feb)]).conflicts
    ).toEqual([]);
    // إقرار ومستند للشهر نفسه: يُرجَّح المستند بلا تعارض.
    const declared = sourcePriority([
      fact(1, 2900, "declaration", jan, { evidenceState: "declared" }),
      fact(2, 5600, "document"),
    ]);
    expect(declared.conflicts).toEqual([]);
    expect(declared.preferred.map(item => item.id)).toEqual([2]);
    // مستندان للشهر نفسه بقيمتين: تعارض، والرسمي يحسمه.
    expect(
      sourcePriority([fact(1, 5600, "document"), fact(2, 6100, "document")]).conflicts
    ).toEqual([
      expect.objectContaining({
        fieldKey: "monthlyIncome",
        sourceKind: "document",
        factIds: [1, 2],
      }),
    ]);
    expect(
      sourcePriority([
        fact(1, 5600, "document"),
        fact(2, 6100, "document"),
        fact(3, 5800, "official_source"),
      ])
    ).toMatchObject({ conflicts: [], preferred: [expect.objectContaining({ id: 3 })] });
    // القيمة نفسها من مصدرين بالرتبة نفسها لا تعارض.
    expect(
      sourcePriority([fact(1, 5600, "document"), fact(2, 5600, "document")]).conflicts
    ).toEqual([]);
    // المتعذر لا يدخل (لا «لا» ولا صفر)، والمنسوخ وبلا مصدر كذلك.
    expect(
      sourcePriority([
        fact(1, 5600, "document"),
        fact(2, 0, "document", jan, { evidenceState: "unverifiable" }),
      ]).conflicts
    ).toEqual([]);
    expect(
      sourcePriority([
        fact(1, 5600, "document"),
        fact(2, 6100, "document", jan, { supersedesFactId: 1 }),
      ]).conflicts
    ).toEqual([]);
    expect(sourcePriority([fact(1, 5600, null), fact(2, 6100, null)]).conflicts).toEqual([]);
  });
});

describeWithMysql(
  "evidence-sources على MySQL حقيقية: صلاحية الأدلة في T12 وT20 وترجيح المصادر",
  () => {
    const t = useTestDatabase();
    let seed: MiniSeed;
    let as: ReturnType<typeof actors>;
    const fx = decisionFixture(
      () => t.db,
      () => seed
    );
    let researcher: ReturnType<typeof appRouter.createCaller>["casework"];

    beforeEach(async () => {
      await t.reset();
      seed = await t.seed();
      as = actors(seed);
      researcher = appRouter.createCaller(
        contextFor(seed.users.researcher, ["researcher"])
      ).casework;
      await fx.grantMembership(seed.users.committee_chair, "chair");
      await fx.grantMembership(seed.users.committee_member, "member");
      await t.db.insert(fieldDefinitions).values([
        {
          key: "monthlyIncome",
          name: "إجمالي الدخل الشهري",
          description: "الدخل الشهري للأسرة",
          kind: "numeric_band",
        },
      ]);
    });

    const insertApplication = async () =>
      Number(
        (
          await t.db.insert(supportApplications).values({
            referenceCode: `SUP-EVIDENCE_RULES-${Math.random().toString(36).slice(2, 10)}`,
            applicantUserId: seed.users.applicant,
            supportTypeId: seed.supportTypeId,
            selectedPolicyVersionId: seed.policyVersionId,
            applicantData: COMPLETE,
            state: "submitted",
            requestStatus: "submitted",
            submittedAt: new Date(),
          })
        )[0].insertId
      );
    const insertDocument = async (
      applicationId: number,
      values: Partial<typeof applicationDocuments.$inferInsert>
    ) =>
      Number(
        (
          await t.db.insert(applicationDocuments).values({
            applicationId,
            documentType: "bank_statement",
            originalFilename: "statement.pdf",
            storageKey: `k/${key()}`,
            storageUrl: "/files/x",
            mimeType: "application/pdf",
            sizeBytes: 10,
            uploadedByUserId: seed.users.applicant,
            uploadState: "submitted",
            ...values,
          })
        )[0].insertId
      );
    const apply = (applicationId: number) =>
      researcher.applyPolicyFacts({
        applicationId,
        note: "اعتماد الحقائق وإعادة قراءة السياسة",
        idempotencyKey: key(),
      });
    const income = (
      applicationId: number,
      value: number,
      sourceKind: "official_source" | "document" | "declaration",
      periodStart = "2026-01-01",
      periodEnd = "2026-01-31",
      adopt = false
    ) =>
      researcher.recordFact({
        applicationId,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: sourceKind === "declaration" ? "declared" : "verified",
        value: { value },
        evidenceState: sourceKind === "declaration" ? "declared" : "verified",
        sourceKind,
        periodStart,
        periodEnd,
        ...(adopt
          ? { isPolicyValue: true, policyRationale: "اعتماد قيمة الدخل الموثقة للسياسة" }
          : {}),
        idempotencyKey: key(),
      });
    /** تأخير تسجيل الحقيقة دقيقة: الأحدث تسجيلًا بلا لبس تعادل الثواني. */
    const recordLater = (factId: number) =>
      t.db
        .update(applicationFacts)
        .set({ recordedAt: new Date(Date.now() + 60_000) })
        .where(eq(applicationFacts.id, factId));
    const verifiedDataOf = async (id: number) =>
      ((await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]
        .verifiedData ?? {}) as Record<string, unknown>;

    it("مستند دخل عمره 91 يومًا من تاريخه يوقف T12 بـ evidence_expired، و90 يومًا يمر (evidence-sources، قوالب v2)", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      const old = await insertApplication();
      await insertDocument(old, { documentDate: riyadhDay(-91) });
      const error = await apply(old).catch((failure: unknown) => failure);
      expect(stopsOf(error)).toEqual(["evidence_expired"]);
      expect((error as Error).message).toContain("90");
      const fresh = await insertApplication();
      await insertDocument(fresh, { documentDate: riyadhDay(-90) });
      expect((await apply(fresh)).axes.verification).toBe("complete");
    });

    it("بلا documentDate يُحسب العمر من يوم الرفع، والمرفوض لا يُحسب", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      const id = await insertApplication();
      const uploaded = await insertDocument(id, {
        createdAt: new Date(Date.now() - 100 * 86_400_000),
      });
      expect(stopsOf(await apply(id).catch((failure: unknown) => failure))).toEqual([
        "evidence_expired",
      ]);
      await t.db
        .update(applicationDocuments)
        .set({ verificationState: "rejected" })
        .where(eq(applicationDocuments.id, uploaded));
      expect((await apply(id)).axes.verification).toBe("complete");
    });

    it("(fileDocumentsWhere): مستند دخل قديم مرفق باعتراض لم يُقبل خارج ملف الطلب فلا يوقف T12، وبقبول الاعتراض يدخل الملف فيوقفه بـ evidence_expired", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      const id = await insertApplication();
      const decisionId = Number(
        (
          await t.db.insert(applicationDecisions).values({
            applicationId: id,
            policyVersionId: seed.policyVersionId,
            result: "approved",
            decisionReason: "قرار سابق للاختبار",
            decidedByUserId: seed.users.committee_chair,
          })
        )[0].insertId
      );
      const appealId = Number(
        (
          await t.db.insert(applicationAppeals).values({
            applicationId: id,
            decisionId,
            type: "data_correction",
            status: "under_review",
            statement: "دخلي تغيّر وأرفقت كشف الحساب الذي يثبت ذلك.",
            filedByUserId: seed.users.applicant,
            filedAt: new Date(),
            openKey: `evidence-age-${id}`,
          })
        )[0].insertId
      );
      await insertDocument(id, { appealId, documentDate: riyadhDay(-120) });
      for (const status of ["received", "under_review", "rejected", "withdrawn"] as const) {
        await t.db
          .update(applicationAppeals)
          .set({
            status,
            openKey: status === "rejected" || status === "withdrawn" ? null : `evidence-age-${id}`,
          })
          .where(eq(applicationAppeals.id, appealId));
        expect((await apply(id)).axes.verification).toBe("complete");
      }
      await t.db
        .update(applicationAppeals)
        .set({ status: "accepted", openKey: null })
        .where(eq(applicationAppeals.id, appealId));
      expect(stopsOf(await apply(id).catch((failure: unknown) => failure))).toEqual([
        "evidence_expired",
      ]);
    });

    it("النسخ القائمة (workflowSchema = NULL) بلا فحص: مستند قديم وتعارض المصادر لا يوقفان T12", async () => {
      const id = await insertApplication();
      await insertDocument(id, { documentDate: riyadhDay(-400) });
      await income(id, 5600, "document");
      await income(id, 6100, "document");
      expect((await apply(id)).axes.verification).toBe("complete");
    });

    it("الترجيح والتعارض: شهران مختلفان بلا تعارض، وإقرار ومستند للشهر نفسه يُرجَّح المستند، ومستندان بقيمتين data_conflict يحسمه المصدر الرسمي", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      const months = await insertApplication();
      await income(months, 2900, "document", "2026-01-01", "2026-01-31");
      await income(months, 5600, "document", "2026-02-01", "2026-02-28");
      expect((await apply(months)).axes.verification).toBe("complete");
      expect(
        (
          await t.db
            .select()
            .from(applicationFacts)
            .where(eq(applicationFacts.applicationId, months))
        ).every(fact => fact.evidenceState !== "conflicting")
      ).toBe(true);
      const declared = await insertApplication();
      await income(declared, 2900, "declaration");
      await income(declared, 5600, "document");
      expect((await apply(declared)).axes.verification).toBe("complete");
      const conflict = await insertApplication();
      await income(conflict, 5600, "document");
      await income(conflict, 6100, "document");
      const error = await apply(conflict).catch((failure: unknown) => failure);
      expect(stopsOf(error)).toEqual(["data_conflict"]);
      expect((error as Error).message).not.toMatch(/[A-Za-z]{4,}/);
      await income(conflict, 5800, "official_source");
      expect((await apply(conflict)).axes.verification).toBe("complete");
    });

    it("(evidence-sources): القيمة التي تقيّمها T12 من المصدر الأعلى رتبة لا من الأحدث تسجيلًا، ومعتمد أدنى رتبة يخالف مصدرًا أعلى غير معتمد data_conflict لا ترجيحًا صامتًا", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      // القيمتان معتمدتان: الرسمي 5800 ثم المستند 5600 للشهر نفسه، والمستند أحدث تسجيلًا.
      const ranked = await insertApplication();
      await income(ranked, 5800, "official_source", "2026-01-01", "2026-01-31", true);
      await recordLater(
        (await income(ranked, 5600, "document", "2026-01-01", "2026-01-31", true)).id
      );
      expect((await apply(ranked)).axes.verification).toBe("complete");
      expect(await verifiedDataOf(ranked)).toMatchObject({ monthlyIncome: 5800 });
      // والحقيقة بلا مصدر (القائمة) تبقى على الأحدث تسجيلًا كما كانت.
      const legacy = await insertApplication();
      await researcher.recordFact({
        applicationId: legacy,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 5800 },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "اعتماد قيمة الدخل الموثقة للسياسة",
        idempotencyKey: key(),
      });
      const later = await researcher.recordFact({
        applicationId: legacy,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 5600 },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "تصحيح قيمة الدخل الموثقة للسياسة",
        idempotencyKey: key(),
      });
      await recordLater(later.id);
      await apply(legacy);
      expect(await verifiedDataOf(legacy)).toMatchObject({ monthlyIncome: 5600 });
      // المعتمد مستند 5600 والرسمي 5800 للشهر نفسه غير معتمد: لا يغلب الأدنى صامتًا.
      const silent = await insertApplication();
      await income(silent, 5800, "official_source");
      await recordLater(
        (await income(silent, 5600, "document", "2026-01-01", "2026-01-31", true)).id
      );
      const error = await apply(silent).catch((failure: unknown) => failure);
      expect(stopsOf(error)).toEqual(["data_conflict"]);
      expect((error as Error).message).toContain("أدنى رتبة");
      expect((error as Error).message).not.toMatch(/[A-Za-z]{4,}/);
      // واعتماد القيمة الرسمية يحسمه.
      await income(silent, 5800, "official_source", "2026-01-01", "2026-01-31", true);
      expect((await apply(silent)).axes.verification).toBe("complete");
      expect(await verifiedDataOf(silent)).toMatchObject({ monthlyIncome: 5800 });
    });

    it("تعذر التحقق من معلومة شرط v2 (fact_boolean) يجعل الشرط «متعذر التحقق» في تقييم T12 لا «غير متحقق»، ولا «لا تستوفي» ولا صفر", async () => {
      await t.db.insert(fieldDefinitions).values([
        {
          key: "hasRegularIncome",
          name: "دخل منتظم",
          description: "هل للأسرة دخل منتظم",
          kind: "condition",
        },
      ]);
      const [base] = await t.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const ruleSchema = {
        schemaVersion: 2,
        boundaryConvention: "lower_inclusive_upper_exclusive",
        assessmentPattern: "conditions_controls_committee",
        factors: [],
        conditions: [
          {
            id: "income.regular",
            label: "دخل منتظم",
            sourceKey: "tpl.test.1:income.regular",
            subject: "application",
            evaluation: { kind: "fact_boolean", factKey: "hasRegularIncome" },
            strength: "mandatory",
            whenFalse: "block",
            whenUnknown: "request_evidence",
          },
        ],
        controls: [],
        groups: [],
        tables: [],
        pendingDecisions: [],
        publicDecisionNote: "تُعرض الحالة على اللجنة بعد الدراسة.",
      };
      const versionId = Number(
        (
          await t.db.insert(criteriaPolicyVersions).values({
            policyId: base.policyId,
            versionNumber: base.versionNumber + 50,
            status: "draft",
            fieldSchema: base.fieldSchema,
            ruleSchema,
            workflowSchema: EVIDENCE_RULES,
            explanationSchema: { summary: "نسخة صلاحية الأدلة" },
            createdByUserId: seed.users.policy_officer,
            updatedByUserId: seed.users.policy_officer,
          })
        )[0].insertId
      );
      const id = Number(
        (
          await t.db.insert(supportApplications).values({
            referenceCode: `SUP-Q17-${Math.random().toString(36).slice(2, 10)}`,
            applicantUserId: seed.users.applicant,
            supportTypeId: seed.supportTypeId,
            selectedPolicyVersionId: versionId,
            applicantData: { ...COMPLETE, hasRegularIncome: true },
            state: "submitted",
            requestStatus: "submitted",
            submittedAt: new Date(),
          })
        )[0].insertId
      );
      const latestEvaluation = async () =>
        (
          await t.db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.applicationId, id))
            .orderBy(desc(applicationEvaluations.id))
            .limit(1)
        )[0];
      const truthOf = async () =>
        (
          (await latestEvaluation()).outputs as { conditions: Array<{ id: string; truth: string }> }
        ).conditions.find(item => item.id === "income.regular")?.truth;
      // قبل التعذر: التصريح يُقرأ «متحقق» (بدليل غير كافٍ)، فالمقارنة بعده تميّز أثر المحاولة.
      await apply(id);
      expect(await truthOf()).toBe("true");
      const attempt = await researcher.recordVerificationAttempt({
        applicationId: id,
        idempotencyKey: key(),
        factKey: "hasRegularIncome",
        sourceKind: "official_source",
        sourceLabel: "منصة التحقق من الدخل",
        outcome: "unavailable",
        alternativeRequested: "كشف حساب بنكي لثلاثة أشهر",
      });
      expect(attempt.factId).toEqual(expect.any(Number));
      await apply(id);
      const evaluation = await latestEvaluation();
      expect(await truthOf()).toBe("unverifiable");
      expect(evaluation.outcome).not.toBe("ineligible");
      expect((await fx.appRow(id)).eligibilityStatus).not.toBe("does_not_meet");
      const data = await verifiedDataOf(id);
      expect(data.hasRegularIncome).not.toBe(false);
      expect(data.hasRegularIncome).not.toBe(0);
      expect((evaluation.dataSnapshot as Record<string, unknown>).hasRegularIncome).toBe(true);
    });

    it("هوية منتهية قبل يوم القرار تمنع T20 (evidence_expired)، وT12 لا يفحصها، وسارية حتى يوم القرار تمر", async () => {
      await fx.workflowSchema(EVIDENCE_RULES);
      const decide = (applicationId: number, roundId: number) =>
        as.chair.decide({
          applicationId,
          roundId,
          result: "approved",
          decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
          applicantReasonAr: APPROVAL_REASON,
          idempotencyKey: key(),
        } as Parameters<typeof as.chair.decide>[0]);
      const expired = await fx.submitVerified();
      await t.db
        .update(applicationDocuments)
        .set({ expiresAt: riyadhDay(-1) })
        .where(
          and(
            eq(applicationDocuments.applicationId, expired),
            eq(applicationDocuments.documentType, "identity")
          )
        );
      // T12 لا يعرف يوم القرار: لا يفحص الهوية.
      expect((await apply(expired)).axes.verification).toBe("complete");
      const { roundId } = await fx.closedRound(expired);
      const error = await decide(expired, roundId).catch((failure: unknown) => failure);
      expect(stopsOf(error)).toEqual(["evidence_expired"]);
      expect((error as Error).message).toContain("الهوية");
      expect((await fx.appRow(expired)).requestStatus).toBe("submitted");
      const valid = await fx.submitVerified();
      await t.db
        .update(applicationDocuments)
        .set({ expiresAt: riyadhDay(0) })
        .where(
          and(
            eq(applicationDocuments.applicationId, valid),
            eq(applicationDocuments.documentType, "identity")
          )
        );
      await decide(valid, (await fx.closedRound(valid)).roundId);
      expect((await fx.appRow(valid)).requestStatus).toBe("decided");
    });

    it("recordFact يحفظ الفترة والمصدر تواريخ محلية منتصف الليل، ويرفض فترة معكوسة أو تاريخًا غير صالح؛ وreviewDocument يحفظ documentDate وexpiresAt", async () => {
      const id = await insertApplication();
      const { id: factId } = await income(id, 5600, "document", "2026-03-01", "2026-03-31");
      const [fact] = await t.db
        .select()
        .from(applicationFacts)
        .where(eq(applicationFacts.id, factId));
      expect(fact.sourceKind).toBe("document");
      expect([
        fact.periodStart!.getFullYear(),
        fact.periodStart!.getMonth(),
        fact.periodStart!.getDate(),
      ]).toEqual([2026, 2, 1]);
      expect([
        fact.periodEnd!.getFullYear(),
        fact.periodEnd!.getMonth(),
        fact.periodEnd!.getDate(),
      ]).toEqual([2026, 2, 31]);
      await expect(income(id, 5600, "document", "2026-03-31", "2026-03-01")).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      await expect(income(id, 5600, "document", "2026-02-30", "2026-03-01")).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      const documentId = await insertDocument(id, {});
      await researcher.reviewDocument({
        documentId,
        verificationState: "verified",
        reviewerNote: "طابق الأصل.",
        documentDate: "2026-07-01",
        expiresAt: "2027-07-01",
        idempotencyKey: key(),
      });
      const [document] = await t.db
        .select()
        .from(applicationDocuments)
        .where(eq(applicationDocuments.id, documentId));
      expect([
        document.documentDate!.getFullYear(),
        document.documentDate!.getMonth(),
        document.documentDate!.getDate(),
      ]).toEqual([2026, 6, 1]);
      expect([
        document.expiresAt!.getFullYear(),
        document.expiresAt!.getMonth(),
        document.expiresAt!.getDate(),
      ]).toEqual([2027, 6, 1]);
      // مراجعة لاحقة بلا تاريخين لا تمحوهما.
      await researcher.reviewDocument({
        documentId,
        verificationState: "verified",
        reviewerNote: "أعيدت المطابقة.",
        idempotencyKey: key(),
      });
      const [again] = await t.db
        .select()
        .from(applicationDocuments)
        .where(eq(applicationDocuments.id, documentId));
      expect(again.documentDate?.getTime()).toBe(document.documentDate?.getTime());
    });
  }
);
