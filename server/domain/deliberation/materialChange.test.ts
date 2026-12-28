import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  criteriaPolicyVersions,
  deliberationPackages,
  householdMembers,
  households,
  supportApplications,
} from "../../../drizzle/schema";
import { SAFE_DEFAULT_WORKFLOW_CONFIG, type WorkflowConfig } from "@shared/workflow/workflowConfig";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../../test/db";
import { evaluateEligibility, policyTemplates } from "../../rulesEngine";
import { policyDataFromFacts } from "../caseworkWorkflow";
import type { Tx } from "../../workflow/contract";
import { assessDataChange } from "../../workflow/dataChanged";
import {
  buildPackageContent,
  currentPackageComparable,
  evaluationView,
  type PackageComparable,
} from "./packageContent";
import { loadPackageBody, packageContentHash, packageHashMatches } from "./packageHash";
import { isMaterialChange, type MaterialChangePackage } from "./materialChange";

const strict = SAFE_DEFAULT_WORKFLOW_CONFIG.materialChange;
const base = (): MaterialChangePackage => ({
  factsSnapshot: [{ key: "monthlyIncome", value: 1000, evidenceState: "verified" }],
  evidenceSummary: [
    { id: 3, type: "salary", state: "received" },
    { id: 4, type: "lease", state: "verified" },
  ],
  documentSummary: [
    { id: 11, type: "bank_statement", verificationState: "pending", committeeViewable: false },
  ],
  recommendationText: "توصية",
  recommendedAmount: "1500.00",
  tableAmount: null,
  recipientSummary: { type: "beneficiary" },
  evaluation: {
    outcome: "needs_review",
    totalScore: "58.00",
    factorResults: [
      {
        factorId: "income",
        status: "matched",
        score: 25,
        effectType: "score",
        value: 1000,
        explanation: "x",
      },
      { factorId: "age", status: "matched", score: 10, effectType: "score" },
    ],
  },
});
/** الوسيط الثاني كما تبنيه currentPackageComparable: الشكل نفسه بعد رحلة JSON (أرقام بدل نصوص في المجموع مثلًا). */
const comparableOf = (
  pkg: MaterialChangePackage,
  patch: Partial<PackageComparable> = {}
): PackageComparable => ({
  factsSnapshot: structuredClone(pkg.factsSnapshot),
  evidenceSummary: structuredClone(pkg.evidenceSummary),
  documentSummary: structuredClone(pkg.documentSummary),
  recommendationText: pkg.recommendationText,
  recommendedAmount: pkg.recommendedAmount,
  tableAmount: pkg.tableAmount,
  recipientSummary: structuredClone(pkg.recipientSummary),
  evaluation: structuredClone(pkg.evaluation),
  ...patch,
});

describe("isMaterialChange: الأشد افتراضيًا حتى material-change-definition", () => {
  it('لا تغيير: غير جوهري بلا أسباب، و"58" و58 و"58.00" مجموع واحد، وترتيب المفاتيح لا يهم', () => {
    expect(isMaterialChange(base(), comparableOf(base()), strict)).toEqual({
      material: false,
      reasons: [],
    });
    const next = comparableOf(base(), { evaluation: { ...base().evaluation, totalScore: "58" } });
    expect(isMaterialChange(base(), next, strict)).toEqual({ material: false, reasons: [] });
    const reordered = comparableOf(base(), {
      evaluation: {
        ...base().evaluation,
        factorResults: [
          { effectType: "score", score: 10.0, status: "matched", factorId: "age" },
          {
            explanation: "y",
            value: 1000,
            effectType: "score",
            score: "25",
            status: "matched",
            factorId: "income",
          },
        ],
      },
    });
    expect(isMaterialChange(base(), reordered, strict)).toEqual({ material: false, reasons: [] });
  });

  // [الوصف، التعديل، الأسباب الجوهرية المتوقعة]
  const material: Array<[string, (pkg: MaterialChangePackage) => PackageComparable, string[]]> = [
    [
      "النتيجة الكلية",
      pkg => comparableOf(pkg, { evaluation: { ...pkg.evaluation, outcome: "eligible" } }),
      ["outcome"],
    ],
    [
      "المجموع",
      pkg => comparableOf(pkg, { evaluation: { ...pkg.evaluation, totalScore: "63.00" } }),
      ["total_score"],
    ],
    [
      "نتيجة عامل (النقاط)",
      pkg =>
        comparableOf(pkg, {
          evaluation: {
            ...pkg.evaluation,
            factorResults: [
              { factorId: "income", status: "matched", score: 20, effectType: "score" },
              { factorId: "age", status: "matched", score: 10, effectType: "score" },
            ],
          },
        }),
      ["factor:income"],
    ],
    [
      "نتيجة عامل (الحالة)",
      pkg =>
        comparableOf(pkg, {
          evaluation: {
            ...pkg.evaluation,
            factorResults: [
              { factorId: "income", status: "matched", score: 25, effectType: "score" },
              { factorId: "age", status: "missing", score: 10, effectType: "score" },
            ],
          },
        }),
      ["factor:age"],
    ],
    [
      "نتيجة عامل (نوع الأثر: إحالة)",
      pkg =>
        comparableOf(pkg, {
          evaluation: {
            ...pkg.evaluation,
            factorResults: [
              { factorId: "income", status: "matched", score: 25, effectType: "referral" },
              { factorId: "age", status: "matched", score: 10, effectType: "score" },
            ],
          },
        }),
      ["factor:income"],
    ],
    [
      "عامل جديد أو مفقود",
      pkg =>
        comparableOf(pkg, {
          evaluation: {
            ...pkg.evaluation,
            factorResults: [
              { factorId: "income", status: "matched", score: 25, effectType: "score" },
              { factorId: "health", status: "matched", score: 0, effectType: "score" },
            ],
          },
        }),
      ["factor:age", "factor:health"],
    ],
    [
      "المبلغ المقترح",
      pkg => comparableOf(pkg, { recommendedAmount: "1600.00" }),
      ["recommended_amount"],
    ],
    ["المبلغ الجدولي", pkg => comparableOf(pkg, { tableAmount: "900.00" }), ["table_amount"]],
    [
      "نوع المستلم",
      pkg => comparableOf(pkg, { recipientSummary: { type: "guardian" } }),
      ["recipient"],
    ],
    [
      "حالة دليل مدرج",
      pkg =>
        comparableOf(pkg, {
          evidenceSummary: [
            { id: 3, type: "salary", state: "verified" },
            { id: 4, type: "lease", state: "verified" },
          ],
        }),
      ["evidence_state:3"],
    ],
    [
      "دليل مدرج اختفى",
      pkg => comparableOf(pkg, { evidenceSummary: [{ id: 4, type: "lease", state: "verified" }] }),
      ["evidence_state:3"],
    ],
  ];
  it.each(material)("جوهري: %s", (_label, change, expected) => {
    const result = isMaterialChange(base(), change(base()), strict);
    expect(result.material).toBe(true);
    expect(
      result.reasons.filter(
        reason => !["facts", "documents", "evidence_added", "recommendation_text"].includes(reason)
      )
    ).toEqual(expected);
  });

  const minor: Array<[string, (pkg: MaterialChangePackage) => PackageComparable, string[]]> = [
    [
      "قيمة حقيقة لا تغيّر نتيجة عامل",
      pkg =>
        comparableOf(pkg, {
          factsSnapshot: [{ key: "monthlyIncome", value: 1100, evidenceState: "verified" }],
          evaluation: {
            ...pkg.evaluation,
            factorResults: [
              {
                factorId: "income",
                status: "matched",
                score: 25,
                effectType: "score",
                value: 1100,
                explanation: "نص آخر",
              },
              { factorId: "age", status: "matched", score: 10, effectType: "score" },
            ],
          },
        }),
      ["facts"],
    ],
    [
      "مرفق جديد أو حالة تحقق مرفق",
      pkg =>
        comparableOf(pkg, {
          documentSummary: [
            {
              id: 11,
              type: "bank_statement",
              verificationState: "verified",
              committeeViewable: false,
            },
            { id: 12, type: "other", verificationState: "pending", committeeViewable: false },
          ],
        }),
      ["documents"],
    ],
    [
      "دليل جديد غير مدرج في الحزمة",
      pkg =>
        comparableOf(pkg, {
          evidenceSummary: [
            ...structuredClone(pkg.evidenceSummary as object[]),
            { id: 9, type: "x", state: "requested" },
          ],
        }),
      ["evidence_added"],
    ],
  ];
  it.each(minor)("غير جوهري: %s", (_label, change, expected) => {
    expect(isMaterialChange(base(), change(base()), strict)).toEqual({
      material: false,
      reasons: expected,
    });
  });

  it("علم مضبوط false في JSON غير مدقق لا يخفف الفحص: يبقى جوهريًا (يفشل مغلقًا حتى material-change-definition)", () => {
    const relaxed = {
      amount: false,
      recipient: false,
      factorResult: false,
      outcome: false,
      packageEvidenceState: false,
      allowChairConfirmMinor: true,
    } as unknown as WorkflowConfig["materialChange"];
    expect(
      isMaterialChange(base(), comparableOf(base(), { recommendedAmount: "1.00" }), relaxed)
        .material
    ).toBe(true);
    expect(
      isMaterialChange(
        base(),
        comparableOf(base(), { evaluation: { ...base().evaluation, outcome: "eligible" } }),
        relaxed
      ).material
    ).toBe(true);
  });

  it("الجوهري يحمل الأسباب الجوهرية أولًا ثم غير الجوهرية", () => {
    const next = comparableOf(base(), { recommendedAmount: "1.00", factsSnapshot: [] });
    expect(isMaterialChange(base(), next, strict)).toEqual({
      material: true,
      reasons: ["recommended_amount", "facts"],
    });
  });

  // التصنيف والبنود والأسرة.
  const classified = (value: string | null) => ({
    classification:
      value === null
        ? null
        : {
            value,
            tableId: "rent_classification",
            count: 4,
            incomeBandCode: value === "full" ? "r4" : "r5",
            needAmount: "6600.00",
            savingAmount: value === "full" ? "1800.00" : "3000.00",
            decisionCodes: [],
            notes: [],
          },
    amount: null,
  });
  const item = {
    id: 3,
    itemType: "renovation",
    description: "ترميم",
    quantity: null,
    estimatedAmount: "16400.00",
    quotedAmount: "11900.00",
    provenAmount: null,
    insuranceCompensation: null,
    debtBalance: null,
    debtSettlementAmount: null,
    counterpartyName: null,
  } as const;
  it("تغيّر التصنيف وحده جوهري بسبب classification (4 معالين بدخل 8,400 كامل ثم 8,401 نصف، والنقاط نفسها في الحالتين)", () => {
    const pkg = { ...base(), evaluation: { ...base().evaluation, outputs: classified("full") } };
    expect(
      isMaterialChange(
        pkg,
        comparableOf(pkg, { evaluation: { ...pkg.evaluation, outputs: classified("half") } }),
        strict
      )
    ).toEqual({ material: true, reasons: ["classification"] });
    // إعادة تقييم بلا تصنيف لتقييم مجمّد مصنّف: جوهري.
    expect(
      isMaterialChange(
        pkg,
        comparableOf(pkg, { evaluation: { ...pkg.evaluation, outputs: classified(null) } }),
        strict
      ).reasons
    ).toEqual(["classification"]);
    // لا تصنيف في أي منهما، أو التصنيف نفسه: لا سبب. وتغيّر رموز المبلغ ليس سببًا.
    expect(
      isMaterialChange(
        base(),
        comparableOf(base(), { evaluation: { ...base().evaluation, outputs: classified(null) } }),
        strict
      )
    ).toEqual({ material: false, reasons: [] });
    expect(
      isMaterialChange(
        pkg,
        comparableOf(pkg, {
          evaluation: {
            ...pkg.evaluation,
            outputs: {
              ...classified("full"),
              amount: { decisionCodes: ["nafaqa-minimum-amount"] },
            },
          },
        }),
        strict
      )
    ).toEqual({ material: false, reasons: [] });
  });
  it("تغيير مبلغ بند واحد بعد التجميد جوهري بسبب items، وإضافة فرد تغيّر الأعداد جوهرية بسبب household", () => {
    const pkg = {
      ...base(),
      itemsSummary: [item],
      householdSummary: { membersCount: 5, dependentsCount: 4, childrenCount: 3 },
    };
    const same = comparableOf(pkg, {
      items: [structuredClone(item)],
      household: { membersCount: 5, dependentsCount: 4, childrenCount: 3 },
    });
    expect(isMaterialChange(pkg, same, strict)).toEqual({ material: false, reasons: [] });
    expect(
      isMaterialChange(pkg, { ...same, items: [{ ...item, quotedAmount: "11700.00" }] }, strict)
    ).toEqual({ material: true, reasons: ["items"] });
    expect(isMaterialChange(pkg, { ...same, items: [] }, strict)).toEqual({
      material: true,
      reasons: ["items"],
    });
    expect(
      isMaterialChange(
        pkg,
        { ...same, household: { membersCount: 6, dependentsCount: 5, childrenCount: 3 } },
        strict
      )
    ).toEqual({ material: true, reasons: ["household"] });
    expect(isMaterialChange(pkg, { ...same, household: undefined }, strict)).toEqual({
      material: true,
      reasons: ["household"],
    });
  });
  it("بنود فارغة في الحزمة وغائبة في إعادة البناء (أو العكس) ليست تغييرًا، والحزمة القائمة بلا العمودين كما قبل", () => {
    expect(
      isMaterialChange(
        { ...base(), itemsSummary: [], householdSummary: null },
        comparableOf(base()),
        strict
      )
    ).toEqual({ material: false, reasons: [] });
    expect(
      isMaterialChange(
        { ...base(), itemsSummary: null },
        comparableOf(base(), { items: [] }),
        strict
      )
    ).toEqual({ material: false, reasons: [] });
    expect(
      isMaterialChange(
        base(),
        comparableOf(base(), { items: undefined, household: undefined }),
        strict
      )
    ).toEqual({ material: false, reasons: [] });
  });
});

describeWithMysql(
  "الحزمة على MySQL: البناء ثم المقارنة بلا تغيير غير جوهري، وتغيّر حالة دليل جوهري",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    const config: WorkflowConfig = {
      ...structuredClone(SAFE_DEFAULT_WORKFLOW_CONFIG),
      committeeViewableDocumentTypes: ["bank_statement"],
    } as WorkflowConfig;
    const verified = {
      fullName: "متقدم",
      monthlyIncome: 1000,
      dependents: 4,
      age: 45,
      housingOwnership: "rent",
      healthStatus: "healthy",
    };
    const tx = () => database.db as unknown as Tx;
    const appRow = async (id: number) =>
      (
        await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
      )[0];

    beforeEach(async () => {
      await database.reset();
      seed = await database.seed();
    });

    /** طلب بتقييم ملتزم وأدلة ومرفقات، ثم حزمة مجمّدة بالدالة الحقيقية التي يستدعيها T13 (buildPackageContent). */
    async function frozenPackage(
      source: "verified_data" | "facts",
      options: { householdId?: number; evaluatedAt?: Date } = {}
    ) {
      const created = await database.db.insert(supportApplications).values({
        householdId: options.householdId ?? null,
        referenceCode: `B1-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: { ...verified, monthlyIncome: 900 },
        verifiedData: verified,
        requestStatus: "submitted",
        verificationStatus: "complete",
        eligibilityStatus: "meets",
        deliberationStatus: "in_preparation",
        state: "ready_for_committee",
        assignedCaseWorkerId: seed.users.researcher,
        submittedAt: new Date(),
        stateVersion: 1,
      });
      const id = Number(created[0].insertId);
      const fact = await database.db.insert(applicationFacts).values({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "الدخل",
        value: { value: 1000 },
        valueKind: "verified",
        isPolicyValue: 1,
        applicability: "applicable",
        evidenceState: "verified",
        recordedByUserId: seed.users.researcher,
        periodStart: new Date("2026-01-01T00:00:00Z"),
        periodEnd: new Date("2026-03-31T00:00:00Z"),
      });
      await database.db.insert(applicationFacts).values({
        applicationId: id,
        fieldKey: "note",
        fieldLabel: "تصريح",
        value: "تصريح غير معتمد",
        valueKind: "declared",
        isPolicyValue: 0,
        recordedByUserId: seed.users.researcher,
      });
      const doc = await database.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "bank_statement",
        originalFilename: "كشف.pdf",
        storageKey: "k1",
        storageUrl: "https://storage/secret-1",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
        uploadState: "submitted",
      });
      await database.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "other",
        originalFilename: "تقرير طبي.pdf",
        storageKey: "k2",
        storageUrl: "https://storage/secret-2",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
      });
      await database.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "bank_statement",
        originalFilename: "مرحلي.pdf",
        storageKey: "k3",
        storageUrl: "https://storage/secret-3",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
        uploadState: "staged",
      });
      const evidence = await database.db.insert(applicationEvidence).values({
        applicationId: id,
        factId: Number(fact[0].insertId),
        documentId: Number(doc[0].insertId),
        evidenceType: "salary_certificate",
        title: "شهادة راتب",
        state: "received",
        reviewerNote: "ملاحظة داخلية",
      });
      const evidenceId = Number(evidence[0].insertId);
      const facts = await database.db
        .select()
        .from(applicationFacts)
        .where(eq(applicationFacts.applicationId, id));
      const data = source === "facts" ? policyDataFromFacts(verified, facts) : verified;
      const evaluated = evaluateEligibility(policyTemplates.nafaqa, data, "review");
      const inserted = await database.db.insert(applicationEvaluations).values({
        applicationId: id,
        policyVersionId: seed.policyVersionId,
        dataSnapshot: data,
        factorResults: evaluated.factors,
        totalScore: String(evaluated.totalScore),
        outcome: evaluated.outcome,
        explanation: evaluated.explanation,
        isPreliminary: 0,
        dataRevision: 0,
        changeKind: "initial",
        ...(options.evaluatedAt ? { createdAt: options.evaluatedAt } : {}),
      });
      const evaluationId = Number(inserted[0].insertId);
      if (source === "facts")
        await database.db.insert(applicationEvents).values({
          applicationId: id,
          actorUserId: seed.users.researcher,
          eventType: "casework_policy_applied",
          transitionKey: "apply_policy",
          message: "قراءة السياسة",
          visibility: "staff",
          evaluationId,
        });
      const row = (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.id, evaluationId))
      )[0];
      const app = await appRow(id);
      const evaluation = {
        ...evaluationView(row),
        policyVersionId: row.policyVersionId,
        outputs: row.outputs ?? null,
      };
      const recommendation = {
        recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
        recommendedAmount: "1500.00",
        recipientType: "beneficiary",
      };
      const content = await buildPackageContent(tx(), app, {
        evaluationId,
        evaluation,
        recommendation,
        config,
      });
      const contentHash = packageContentHash(content);
      const pkgInsert = await database.db.insert(deliberationPackages).values({
        applicationId: id,
        policyVersionId: content.policyVersionId,
        evaluationId,
        dataRevision: content.dataRevision,
        factsSnapshot: content.factsSnapshot,
        evidenceSummary: content.evidenceSummary,
        documentSummary: content.documentSummary,
        recommendationText: content.recommendationText,
        recommendedByUserId: seed.users.researcher,
        recommendedAmount: content.recommendedAmount,
        tableAmount: content.tableAmount,
        recipientSummary: content.recipientSummary ?? null,
        itemsSummary: content.items ?? null,
        householdSummary: content.household ?? null,
        contentHash,
      });
      const packageId = Number(pkgInsert[0].insertId);
      return { id, evaluationId, evidenceId, packageId, content, contentHash };
    }

    /** ما تفعله assessDataChange: الحزمة المخزنة ومعها evaluationView(تقييمها المحفوظ)، ثم الدالة الحقيقية currentPackageComparable. */
    async function compare(applicationId: number, packageId: number) {
      const pkg = (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, packageId))
      )[0];
      const stored = (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.id, pkg.evaluationId))
      )[0];
      const next = await currentPackageComparable(tx(), await appRow(applicationId), pkg, config);
      return {
        pkg,
        next,
        result: isMaterialChange(
          { ...pkg, evaluation: evaluationView(stored) },
          next,
          config.materialChange
        ),
      };
    }

    it("المحتوى المجمّد: الحقائق المعتمدة وحدها، والأدلة والمرفقات بلا روابط ولا ملاحظات، والمرحلي مستبعد، وcommitteeViewable من النسخة", async () => {
      const { content, evidenceId } = await frozenPackage("verified_data");
      expect(content.factsSnapshot).toEqual([
        {
          key: "monthlyIncome",
          value: 1000,
          evidenceState: "verified",
          periodStart: "2026-01-01",
          periodEnd: "2026-03-31",
        },
      ]);
      expect(content.evidenceSummary).toEqual([
        { id: evidenceId, type: "salary_certificate", state: "received" },
      ]);
      expect(
        (content.documentSummary as Array<{ type: string; committeeViewable: boolean }>).map(
          item => [item.type, item.committeeViewable]
        )
      ).toEqual([
        ["bank_statement", true],
        ["other", false],
      ]);
      expect(JSON.stringify(content)).not.toMatch(
        /secret|storage|\.pdf|ملاحظة داخلية|تصريح غير معتمد/
      );
      expect(content).toMatchObject({
        recommendedAmount: "1500.00",
        tableAmount: null,
        recipientSummary: { type: "beneficiary" },
      });
    });

    for (const source of ["verified_data", "facts"] as const) {
      it(`بلا تغيير في البيانات (مصدر التقييم ${source}): material = false بلا أسباب، والبصمة تُعاد من الصف بعد رحلة MySQL`, async () => {
        const { id, packageId, contentHash } = await frozenPackage(source);
        const { pkg, result } = await compare(id, packageId);
        expect(result).toEqual({ material: false, reasons: [] });
        expect(pkg.contentHash).toBe(contentHash);
        expect(packageHashMatches(pkg)).toBe(true);
      });
    }

    it("تغيّر حالة دليل مدرج في الحزمة جوهري", async () => {
      const { id, packageId, evidenceId } = await frozenPackage("verified_data");
      await database.db
        .update(applicationEvidence)
        .set({ state: "verified" })
        .where(eq(applicationEvidence.id, evidenceId));
      expect((await compare(id, packageId)).result).toEqual({
        material: true,
        reasons: [`evidence_state:${evidenceId}`],
      });
    });

    it("حقيقة معتمدة جديدة في الشريحة نفسها غير جوهرية، وفي شريحة أخرى جوهرية (مصدر الحقائق)", async () => {
      const { id, packageId } = await frozenPackage("facts");
      const later = (seconds: number) => new Date(Date.now() + seconds * 1000);
      await database.db.insert(applicationFacts).values({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "الدخل",
        value: { value: 1100 },
        valueKind: "verified",
        isPolicyValue: 1,
        applicability: "applicable",
        evidenceState: "verified",
        recordedByUserId: seed.users.researcher,
        recordedAt: later(5),
      });
      expect((await compare(id, packageId)).result).toEqual({
        material: false,
        reasons: ["facts"],
      });
      await database.db.insert(applicationFacts).values({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "الدخل",
        value: { value: 9000 },
        valueKind: "verified",
        isPolicyValue: 1,
        applicability: "applicable",
        evidenceState: "verified",
        recordedByUserId: seed.users.researcher,
        recordedAt: later(10),
      });
      const { result } = await compare(id, packageId);
      expect(result.material).toBe(true);
      expect(result.reasons).toContain("factor:income");
      expect(result.reasons).toContain("total_score");
    });

    it("committeeViewable من إعلان fieldSchema لنسخة الحزمة يُقرأ من القاعدة حين لا يُمرَّر، وother لا يُعلن", async () => {
      const version = (
        await database.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, seed.policyVersionId))
      )[0];
      const fieldSchema = {
        ...(version.fieldSchema as Record<string, unknown>),
        requiredDocuments: [
          { type: "identity", committeeViewable: true },
          { type: "other", committeeViewable: false },
        ],
      };
      await database.db
        .update(criteriaPolicyVersions)
        .set({ fieldSchema })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const { id } = await frozenPackage("verified_data");
      await database.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "identity",
        originalFilename: "هوية.pdf",
        storageKey: "k5",
        storageUrl: "https://storage/secret-5",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
      });
      const recommendation = {
        recommendationText: "x",
        recommendedAmount: null,
        recipientType: null,
      };
      const body = await loadPackageBody(tx(), await appRow(id), {
        evaluation: { outputs: null, policyVersionId: seed.policyVersionId },
        recommendation,
        config: { committeeViewableDocumentTypes: [] },
      });
      expect(
        (body.documentSummary as Array<{ type: string; committeeViewable: boolean }>).map(item => [
          item.type,
          item.committeeViewable,
        ])
      ).toEqual([
        ["bank_statement", false],
        ["other", false],
        ["identity", true],
      ]);
      // fieldSchema الممرَّر صراحة يغلب، وبلا نسخة ولا fieldSchema لا إعلان (فشل مغلق).
      const explicit = await loadPackageBody(tx(), await appRow(id), {
        evaluation: { outputs: null, policyVersionId: seed.policyVersionId },
        recommendation,
        config: { committeeViewableDocumentTypes: [] },
        fieldSchema: {},
      });
      expect(
        (explicit.documentSummary as Array<{ committeeViewable: boolean }>).every(
          item => !item.committeeViewable
        )
      ).toBe(true);
      const noVersion = await loadPackageBody(tx(), await appRow(id), {
        evaluation: { outputs: null },
        recommendation,
        config: { committeeViewableDocumentTypes: [] },
      });
      expect(
        (noVersion.documentSummary as Array<{ committeeViewable: boolean }>).every(
          item => !item.committeeViewable
        )
      ).toBe(true);
      await expect(
        loadPackageBody(tx(), await appRow(id), {
          evaluation: { outputs: null, policyVersionId: 999999 },
          recommendation,
          config: { committeeViewableDocumentTypes: [] },
        })
      ).rejects.toThrow(/غير موجودة/);
    });

    it("الدوال الحقيقية: buildPackageContent يطابق loadPackageBody والمعرّفات، وcurrentPackageComparable يعيد الجسم المجمّد نفسه", async () => {
      for (const source of ["verified_data", "facts"] as const) {
        const { id, packageId, content, evaluationId } = await frozenPackage(source);
        const app = await appRow(id);
        const stored = (
          await database.db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.id, evaluationId))
        )[0];
        const evaluation = {
          ...evaluationView(stored),
          policyVersionId: stored.policyVersionId,
          outputs: stored.outputs ?? null,
        };
        const recommendation = {
          recommendationText: content.recommendationText,
          recommendedAmount: content.recommendedAmount,
          recipientType: "beneficiary",
        };
        const manual = {
          applicationId: id,
          policyVersionId: stored.policyVersionId,
          evaluationId,
          dataRevision: app.dataRevision,
          ...(await loadPackageBody(tx(), app, { evaluation, recommendation, config })),
        };
        expect(packageContentHash(content)).toBe(packageContentHash(manual));
        const { next, result } = await compare(id, packageId);
        expect(result).toEqual({ material: false, reasons: [] });
        const { evaluation: _evaluation, ...nextBody } = next;
        expect(nextBody).toEqual({
          factsSnapshot: content.factsSnapshot,
          evidenceSummary: content.evidenceSummary,
          documentSummary: content.documentSummary,
          recommendationText: content.recommendationText,
          recommendedAmount: content.recommendedAmount,
          tableAmount: content.tableAmount,
          recipientSummary: content.recipientSummary,
        });
      }
    });

    /**
     * assessDataChange الحقيقية ترى الأسرة بلحظة التغيير (request.now) لا بلحظة تقييم الحزمة. الحزمة قُيّمت يوم D
     * (2026-09-01 بالرياض) وجُمّدت بأعدادها؛ فرد يبدأ D+1 وتغيير يوم D+1، أو عضوية تنتهي D+1 وتغيير يوم D+2: جوهري بسبب household،
     * فيعيد العرض بـ T18 بدل أن يُعد غير جوهري ثم يرسب T20 بـ package_stale. وبلا تغيير في الأسرة: غير جوهري.
     */
    it("تغيّر الأسرة بعد يوم تقييم الحزمة جوهري بلحظة التغيير: فرد يبدأ غدًا، وعضوية تنتهي بعد التقييم", async () => {
      const day = (text: string) => {
        const [y, m, d] = text.split("-").map(Number);
        return new Date(y, m - 1, d);
      };
      const evaluatedAt = new Date("2026-09-01T09:00:00Z");
      const linkedPackage = async () => {
        const householdId = Number(
          (
            await database.db.insert(households).values({ createdByUserId: seed.users.researcher })
          )[0].insertId
        );
        const head = Number(
          (
            await database.db.insert(householdMembers).values({
              householdId,
              relation: "head",
              isDependent: 0,
              isChild: 0,
              healthCondition: "healthy",
              effectiveFrom: day("2020-01-01"),
              recordedByUserId: seed.users.researcher,
            })
          )[0].insertId
        );
        const child = Number(
          (
            await database.db.insert(householdMembers).values({
              householdId,
              relation: "child",
              isDependent: 1,
              isChild: 1,
              healthCondition: "healthy",
              effectiveFrom: day("2020-01-01"),
              recordedByUserId: seed.users.researcher,
            })
          )[0].insertId
        );
        const frozen = await frozenPackage("verified_data", { householdId, evaluatedAt });
        expect(frozen.content.household).toEqual({
          membersCount: 2,
          dependentsCount: 1,
          childrenCount: 1,
        });
        return { ...frozen, householdId, head, child };
      };
      const assess = async (applicationId: number, now: Date) => {
        const app = {
          ...(await appRow(applicationId)),
          axes: { deliberation: "awaiting_vote", verification: "complete" },
        } as never;
        const assessment = await assessDataChange({
          tx: tx(),
          app,
          axes: { deliberation: "awaiting_vote", verification: "complete" } as never,
          trigger: { actorUserId: seed.users.researcher, transitionKey: null, eventId: null },
          forceMaterial: false,
          reason: null,
          now,
          config,
        });
        return assessment.kind === "material"
          ? { kind: "material", reasons: assessment.step.input.reasons }
          : assessment.kind === "minor"
            ? { kind: "minor", reasons: assessment.reasons }
            : { kind: "none", reasons: [] };
      };

      // بلا تغيير في الأسرة بعد أيام: غير جوهري (لا جوهري زائف بمرور الوقت).
      const unchanged = await linkedPackage();
      expect(await assess(unchanged.id, new Date("2026-09-05T09:00:00Z"))).toEqual({
        kind: "minor",
        reasons: ["revision_only"],
      });

      // فرد يبدأ D+1 (upsertHouseholdMember بـ «من اليوم») والتغيير يوم D+1.
      const added = await linkedPackage();
      await database.db.insert(householdMembers).values({
        householdId: added.householdId,
        relation: "child",
        isDependent: 1,
        isChild: 1,
        healthCondition: "healthy",
        effectiveFrom: day("2026-09-02"),
        recordedByUserId: seed.users.researcher,
      });
      expect(await assess(added.id, new Date("2026-09-02T09:00:00Z"))).toEqual({
        kind: "material",
        reasons: ["household"],
      });

      // عضوية تنتهي D+1 (endHouseholdMember) والتغيير يوم D+2.
      const ended = await linkedPackage();
      await database.db
        .update(householdMembers)
        .set({ effectiveTo: day("2026-09-02") })
        .where(eq(householdMembers.id, ended.child));
      // يوم D+1 ما زال ساريًا (النهاية شاملة): غير جوهري. فاللحظة لحظة التغيير الممررة لا ساعة الخادم.
      expect(await assess(ended.id, new Date("2026-09-02T09:00:00Z"))).toEqual({
        kind: "minor",
        reasons: ["revision_only"],
      });
      expect(await assess(ended.id, new Date("2026-09-03T09:00:00Z"))).toEqual({
        kind: "material",
        reasons: ["household"],
      });
    });

    it("مرفق جديد وحالة تحقق مرفق غير جوهريين، والتصويت يبقى", async () => {
      const { id, packageId } = await frozenPackage("verified_data");
      await database.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "identity",
        originalFilename: "هوية.pdf",
        storageKey: "k4",
        storageUrl: "https://storage/secret-4",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
      });
      expect((await compare(id, packageId)).result).toEqual({
        material: false,
        reasons: ["documents"],
      });
    });
  }
);
