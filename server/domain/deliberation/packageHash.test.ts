import { describe, expect, it } from "vitest";
import { SAFE_DEFAULT_WORKFLOW_CONFIG } from "@shared/workflow/workflowConfig";
import {
  amountDecisionCodesOf,
  amountOutputOf,
  approvedFactsSnapshot,
  classificationOutputOf,
  disbursementConditionsOf,
  packageBodyFromRows,
  packageContentHash,
  packageContentOfRow,
  packageHashMatches,
  proposalContentHash,
  tableAmountFromOutputs,
  type PackageContent,
  type PackageFactRow,
  type PackageItemRow,
} from "./packageHash";

const content = (): PackageContent => ({
  applicationId: 7,
  policyVersionId: 3,
  evaluationId: 9,
  dataRevision: 2,
  factsSnapshot: [{ key: "monthlyIncome", value: 1200, evidenceState: "verified" }],
  evidenceSummary: [{ id: 3, type: "salary_certificate", state: "verified" }],
  documentSummary: [
    { id: 11, type: "bank_statement", verificationState: "verified", committeeViewable: false },
  ],
  recommendationText: "توصية",
  recommendedAmount: "1500.00",
  tableAmount: null,
  recipientSummary: { type: "beneficiary" },
});
/** يعيد بناء الكائن بترتيب مفاتيح معكوس في كل مستوى. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reversed(item)])
    );
  return value;
};

describe("packageContentHash: sha256 للنص القانوني", () => {
  it("64 حرفًا ست عشريًا، وثابتة لترتيب مفاتيح مختلف في كل مستوى", () => {
    const hash = packageContentHash(content());
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(packageContentHash(reversed(content()) as PackageContent)).toBe(hash);
  });
  it('المبلغ 1500 و"1500" و"1500.00" بصمة واحدة (عمود decimal)، ومفتاح زائد لا يدخل البصمة', () => {
    const hash = packageContentHash(content());
    expect(packageContentHash({ ...content(), recommendedAmount: "1500" })).toBe(hash);
    expect(packageContentHash({ ...content(), recommendedAmount: 1500 as never })).toBe(hash);
    expect(packageContentHash({ ...content(), extra: "x" } as PackageContent)).toBe(hash);
  });
  it("أي تغيير في المحتوى يغيّر البصمة: حالة دليل، ورقم المراجعة، والتوصية، ونوع المستلم، وترتيب العناصر", () => {
    const hash = packageContentHash(content());
    expect(
      packageContentHash({
        ...content(),
        evidenceSummary: [{ id: 3, type: "salary_certificate", state: "rejected" }],
      })
    ).not.toBe(hash);
    expect(packageContentHash({ ...content(), dataRevision: 3 })).not.toBe(hash);
    expect(packageContentHash({ ...content(), recommendationText: "توصية " })).not.toBe(hash);
    expect(packageContentHash({ ...content(), recipientSummary: null })).not.toBe(hash);
    expect(packageContentHash({ ...content(), evaluationId: 10 })).not.toBe(hash);
  });
  it("البصمة تُعاد من صف الحزمة وتطابق contentHash، وصف معدّل لا يطابق", () => {
    const row = {
      ...content(),
      contentHash: packageContentHash(content()),
      id: 1,
      recommendedByUserId: 5,
    };
    expect(packageContentHash(packageContentOfRow(row))).toBe(row.contentHash);
    expect(packageHashMatches(row)).toBe(true);
    expect(packageHashMatches({ ...row, recommendedAmount: "1600.00" })).toBe(false);
  });
});

describe("proposalContentHash: بصمة اقتراح المنفعة (T25)", () => {
  const proposal = {
    applicationId: 7,
    decisionId: 4,
    packageId: 41,
    proposedAmount: "1500.00",
    recipientType: "beneficiary",
    rationale: "مبرر",
  };
  it("ثابتة لتنسيق المبلغ وترتيب المفاتيح، ومتغيرة لأي حقل", () => {
    const hash = proposalContentHash(proposal);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(proposalContentHash({ ...proposal, proposedAmount: 1500 })).toBe(hash);
    expect(proposalContentHash(reversed(proposal) as typeof proposal)).toBe(hash);
    for (const patch of [
      { proposedAmount: "1500.01" },
      { decisionId: 5 },
      { packageId: null },
      { recipientType: null },
      { rationale: "مبرر آخر" },
      { applicationId: 8 },
    ])
      expect(proposalContentHash({ ...proposal, ...patch })).not.toBe(hash);
  });
});

describe("بناء جسم الحزمة من الصفوف: ترتيب ثابت وقائمة سماح", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 10, 0, s));
  const fact = (
    patch: Partial<PackageFactRow> & Pick<PackageFactRow, "id" | "fieldKey">
  ): PackageFactRow => ({
    value: { value: 1 },
    valueKind: "verified",
    applicability: "applicable",
    evidenceState: "verified",
    isPolicyValue: 1,
    recordedAt: at(patch.id),
    periodStart: null,
    periodEnd: null,
    ...patch,
  });

  it("الحقائق المعتمدة وحدها، الأحدث لكل مفتاح بـ (recordedAt، id)، مرتبة بالمفتاح، والقيمة مفردة، والفترة بتاريخ", () => {
    const snapshot = approvedFactsSnapshot([
      fact({ id: 1, fieldKey: "monthlyIncome", value: { value: 1000 } }),
      fact({
        id: 2,
        fieldKey: "monthlyIncome",
        value: { value: 1200 },
        periodStart: new Date("2026-01-01T00:00:00Z"),
        periodEnd: "2026-03-31",
      }),
      fact({ id: 3, fieldKey: "monthlyIncome", value: { value: 9999 }, valueKind: "declared" }),
      fact({ id: 4, fieldKey: "familySize", value: 5, isPolicyValue: 0 }),
      fact({ id: 5, fieldKey: "city", value: "الرياض", applicability: "not_applicable" }),
      fact({
        id: 6,
        fieldKey: "dependents",
        value: 3,
        valueKind: "human_judgment",
        evidenceState: "unverifiable",
      }),
      fact({ id: 8, fieldKey: "rent", value: 2000, recordedAt: at(1) }),
      fact({ id: 7, fieldKey: "rent", value: 2500, recordedAt: at(1) }),
    ]);
    expect(snapshot).toEqual([
      { key: "dependents", value: 3, evidenceState: "unverifiable" },
      {
        key: "monthlyIncome",
        value: 1200,
        evidenceState: "verified",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
      },
      { key: "rent", value: 2000, evidenceState: "verified" },
    ]);
  });

  it("الأدلة والمرفقات بالمعرّف وبالحقول المسموحة، والمرحلي مستبعد، وcommitteeViewable من نسخة الحزمة، والمبالغ بخانتين", () => {
    const body = packageBodyFromRows(
      {
        facts: [],
        evidence: [
          { id: 9, evidenceType: "lease", state: "received" },
          { id: 2, evidenceType: "salary", state: "verified" },
        ],
        documents: [
          { id: 30, documentType: "other", verificationState: "pending", uploadState: "submitted" },
          {
            id: 12,
            documentType: "bank_statement",
            verificationState: "verified",
            uploadState: null,
          },
          {
            id: 31,
            documentType: "bank_statement",
            verificationState: "pending",
            uploadState: "staged",
          },
        ],
      },
      {
        evaluation: { outputs: { amount: { tableAmount: 1800 } } },
        recommendation: {
          recommendationText: "توصية",
          recommendedAmount: "1500",
          recipientType: "beneficiary",
        },
        config: { committeeViewableDocumentTypes: ["bank_statement"] },
      }
    );
    expect(body).toEqual({
      factsSnapshot: [],
      evidenceSummary: [
        { id: 2, type: "salary", state: "verified" },
        { id: 9, type: "lease", state: "received" },
      ],
      documentSummary: [
        { id: 12, type: "bank_statement", verificationState: "verified", committeeViewable: true },
        { id: 30, type: "other", verificationState: "pending", committeeViewable: false },
      ],
      recommendationText: "توصية",
      recommendedAmount: "1500.00",
      tableAmount: "1800.00",
      recipientSummary: { type: "beneficiary" },
    });
    const v1 = packageBodyFromRows(
      { facts: [], evidence: [], documents: [] },
      {
        evaluation: { outputs: null },
        recommendation: { recommendationText: "ت", recommendedAmount: null, recipientType: null },
        config: SAFE_DEFAULT_WORKFLOW_CONFIG,
      }
    );
    expect(v1).toMatchObject({
      recommendedAmount: null,
      tableAmount: null,
      recipientSummary: null,
    });
  });

  it("المبلغ الجدولي من outputs.amount في v2 بأشكاله، وإلا null", () => {
    expect([
      tableAmountFromOutputs(null),
      tableAmountFromOutputs({}),
      tableAmountFromOutputs({ amount: 1200 }),
      tableAmountFromOutputs({ amount: "950.5" }),
      tableAmountFromOutputs({ amount: { value: 700 } }),
      tableAmountFromOutputs({ amount: { amount: "300" } }),
      tableAmountFromOutputs({ amount: { status: "decision_required" } }),
    ]).toEqual([null, null, "1200.00", "950.50", "700.00", "300.00", null]);
  });
});

describe("البنود والأسرة في الحزمة، وشروط الصرف في بصمة الاقتراح، ومخرجات التقييم", () => {
  const item = (patch: Partial<PackageItemRow> & Pick<PackageItemRow, "id">): PackageItemRow => ({
    itemType: "renovation",
    description: "ترميم الحمام",
    quantity: null,
    estimatedAmount: "16400",
    quotedAmount: "11900.00",
    provenAmount: null,
    insuranceCompensation: null,
    debtBalance: null,
    debtSettlementAmount: null,
    counterpartyName: null,
    ...patch,
  });
  it("البنود الفارغة والأسرة الغائبة لا تغيّر البصمة، وبند واحد أو أسرة تغيّرها، والمفتاح يُحذف إن فرغ", () => {
    const hash = packageContentHash(content());
    expect(packageContentHash({ ...content(), items: [] })).toBe(hash);
    expect(packageContentHash({ ...content(), items: undefined, household: undefined })).toBe(hash);
    const withItem = {
      ...content(),
      items: [
        {
          id: 1,
          itemType: "renovation" as const,
          description: "ترميم",
          quantity: null,
          estimatedAmount: "16400.00",
          quotedAmount: "11900.00",
          provenAmount: null,
          insuranceCompensation: null,
          debtBalance: null,
          debtSettlementAmount: null,
          counterpartyName: null,
        },
      ],
    };
    expect(packageContentHash(withItem)).not.toBe(hash);
    expect(
      packageContentHash({
        ...content(),
        household: { membersCount: 7, dependentsCount: 5, childrenCount: 3 },
      })
    ).not.toBe(hash);
    // البصمة تُعاد من صف الحزمة بالعمودين الجديدين، والصف القائم بلا العمودين (NULL) يطابق بصمته القديمة.
    const row = {
      ...content(),
      itemsSummary: withItem.items,
      householdSummary: null,
      contentHash: packageContentHash(withItem),
    };
    expect(packageHashMatches(row)).toBe(true);
    expect(
      packageHashMatches({
        ...content(),
        itemsSummary: null,
        householdSummary: null,
        contentHash: hash,
      })
    ).toBe(true);
    expect(
      packageHashMatches({
        ...content(),
        itemsSummary: [],
        householdSummary: null,
        contentHash: hash,
      })
    ).toBe(true);
  });

  it("جسم الحزمة: البنود غير المزالة بترتيب id وبلا أعمدة القرار، والمبالغ بخانتين، والأسرة بأعدادها الثلاثة، والغائب بلا مفتاح", () => {
    const base = {
      evaluation: { outputs: null },
      recommendation: { recommendationText: "ت", recommendedAmount: null, recipientType: null },
      config: SAFE_DEFAULT_WORKFLOW_CONFIG,
    };
    const body = packageBodyFromRows(
      {
        facts: [],
        evidence: [],
        documents: [],
        items: [
          item({ id: 5, removedAt: new Date() }),
          item({
            id: 4,
            itemType: "appliance",
            description: "مكيفان",
            quantity: 2,
            estimatedAmount: "4100",
            quotedAmount: null,
          }),
          item({ id: 2 }),
        ],
        household: { membersCount: 3, dependentsCount: 2, childrenCount: 1 },
      },
      base
    );
    expect(body.items?.map(row => row.id)).toEqual([2, 4]);
    expect(body.items?.[1]).toEqual({
      id: 4,
      itemType: "appliance",
      description: "مكيفان",
      quantity: 2,
      estimatedAmount: "4100.00",
      quotedAmount: null,
      provenAmount: null,
      insuranceCompensation: null,
      debtBalance: null,
      debtSettlementAmount: null,
      counterpartyName: null,
    });
    expect(body.household).toEqual({ membersCount: 3, dependentsCount: 2, childrenCount: 1 });
    const empty = packageBodyFromRows(
      {
        facts: [],
        evidence: [],
        documents: [],
        items: [item({ id: 9, removedAt: new Date() })],
        household: null,
      },
      base
    );
    expect("items" in empty).toBe(false);
    expect("household" in empty).toBe(false);
  });

  it("بصمة الاقتراح: شروط الصرف الفارغة أو الغائبة لا تغيّرها، وشرط واحد يغيّرها، وdisbursementConditionsOf يعيد undefined لغير المصفوفة وللفارغة", () => {
    const proposal = {
      applicationId: 7,
      decisionId: 4,
      packageId: 41,
      proposedAmount: "15000.00",
      recipientType: "service_provider",
      rationale: "مبرر",
    };
    const hash = proposalContentHash(proposal);
    expect(proposalContentHash({ ...proposal, disbursementConditions: [] })).toBe(hash);
    expect(proposalContentHash({ ...proposal, disbursementConditions: undefined })).toBe(hash);
    const one = proposalContentHash({
      ...proposal,
      disbursementConditions: ["مساهمة خارجية موثقة"],
    });
    expect(one).not.toBe(hash);
    expect(
      proposalContentHash({
        ...proposal,
        disbursementConditions: ["مساهمة خارجية موثقة", "خطة التنفيذ"],
      })
    ).not.toBe(one);
    for (const value of [null, undefined, "نص", 3, {}, []])
      expect(disbursementConditionsOf(value), JSON.stringify(value)).toBeUndefined();
    expect(disbursementConditionsOf(["أ", 2])).toBeUndefined();
    expect(disbursementConditionsOf(["شرط أول", "شرط ثانٍ"])).toEqual(["شرط أول", "شرط ثانٍ"]);
  });

  it("مخرجات التقييم: المبلغ والتصنيف كائنان أو null، والرموز decisionCodes ثم pendingDecisionCode للصف القديم ثم []", () => {
    const amount = {
      tableAmount: "1260.00",
      currency: "SAR",
      period: "monthly",
      tableId: "nafaqa_amount",
      decisionCodes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
      approvalTier: "standard",
      notes: [],
      multiplier: { concept: "dependents", count: 9 },
    };
    expect(amountOutputOf({ amount })).toEqual(amount);
    expect([
      amountOutputOf(null),
      amountOutputOf({ amount: 1200 }),
      amountOutputOf({ amount: null }),
    ]).toEqual([null, null, null]);
    expect(classificationOutputOf({ classification: { value: "full" } })).toEqual({
      value: "full",
    });
    expect(classificationOutputOf({ classification: null })).toBeNull();
    expect(amountDecisionCodesOf({ amount })).toEqual([
      "nafaqa-minimum-amount",
      "nafaqa-multiplier",
    ]);
    expect(
      amountDecisionCodesOf({ amount: { pendingDecisionCode: "nafaqa-minimum-amount" } })
    ).toEqual(["nafaqa-minimum-amount"]);
    expect(
      amountDecisionCodesOf({
        amount: { decisionCodes: ["nafaqa-minimum-amount", 4, "", "nafaqa-minimum-amount"] },
      })
    ).toEqual(["nafaqa-minimum-amount"]);
    expect(amountDecisionCodesOf(null)).toEqual([]);
  });
});
