import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { SAFE_DEFAULT_WORKFLOW_CONFIG } from "@shared/workflow/workflowConfig";
import {
  applicationDocuments,
  applicationEvaluations,
  committees,
  deliberationPackages,
  deliberationRounds,
  supportApplications,
} from "../../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../../test/db";
import {
  COMMITTEE_PACKAGE_FIELDS,
  COMMITTEE_PACKAGE_ITEM_FIELDS,
  committeeDocumentVisible,
  committeePackageProjection,
  committeeViewableDocumentIds,
  decimal2,
  isCommitteeViewableDocument,
  loadCommitteeDocumentVisible,
} from "./packageView";

/** صف حزمة «ملوّث» بمفاتيح يجب ألا تصل إلى اللجنة، داخل JSON وخارجه. */
const pollutedRow = () => ({
  id: 41,
  applicationId: 7,
  policyVersionId: 3,
  evaluationId: 9,
  dataRevision: 2,
  contentHash: "abcdef0123456789".repeat(4),
  createdAt: new Date("2026-10-01T10:00:00Z"),
  supersededAt: null,
  recommendedByUserId: 99,
  supersededReason: null,
  applicantData: { nationalId: "1000000001", phone: "+966500000000" },
  verifiedData: { monthlyIncome: 1200 },
  factsSnapshot: [
    {
      key: "monthlyIncome",
      value: 1200,
      evidenceState: "verified",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      recordedByUserId: 5,
      policyRationale: "ملاحظة داخلية",
    },
    { key: "fullName", value: "متقدم", evidenceState: "declared" },
    "ليس كائنًا",
  ],
  evidenceSummary: [
    {
      id: 3,
      type: "salary_certificate",
      state: "verified",
      reviewerNote: "ملاحظة المراجع",
      externalReference: "REF-1",
    },
  ],
  documentSummary: [
    {
      id: 11,
      type: "bank_statement",
      verificationState: "verified",
      committeeViewable: true,
      storageUrl: "https://x/doc",
      originalFilename: "كشف.pdf",
      storageKey: "k",
    },
    { id: 12, type: "other", verificationState: "pending", committeeViewable: "true" },
  ],
  recommendationText: "توصية الباحث",
  recommendedAmount: "1500.00",
  tableAmount: null,
  recipientSummary: { type: "beneficiary", iban: "SA0000", name: "مستلم" },
});

/** يجمع كل المفاتيح بعمق. */
const deepKeys = (value: unknown, prefix = ""): string[] => {
  if (Array.isArray(value)) return value.flatMap(item => deepKeys(item, `${prefix}[]`));
  if (value && typeof value === "object" && !(value instanceof Date))
    return Object.entries(value).flatMap(([key, item]) => [
      `${prefix}${key}`,
      ...deepKeys(item, `${prefix}${key}.`),
    ]);
  return [];
};

describe("إسقاط الحزمة للجنة: قائمة سماح", () => {
  const view = committeePackageProjection(
    pollutedRow() as never,
    {
      outcome: "eligible",
      totalScore: "62",
      presentationGate: {
        preVoteScore: 62,
        maxVoteScore: 25,
        finalThreshold: 65,
        reachable: true,
        mode: "score_reachable",
        secret: 1,
      },
      dataSnapshot: { nationalId: "x" },
    } as never
  );

  it("المفاتيح العليا هي COMMITTEE_PACKAGE_FIELDS وحدها، والعناصر بقوائمها", () => {
    expect(Object.keys(view).sort()).toEqual([...COMMITTEE_PACKAGE_FIELDS].sort());
    for (const fact of view.facts)
      expect(
        Object.keys(fact).every(key =>
          (COMMITTEE_PACKAGE_ITEM_FIELDS.facts as readonly string[]).includes(key)
        )
      ).toBe(true);
    expect(Object.keys(view.evidence[0]).sort()).toEqual(
      [...COMMITTEE_PACKAGE_ITEM_FIELDS.evidence].sort()
    );
    expect(Object.keys(view.documents[0]).sort()).toEqual(
      [...COMMITTEE_PACKAGE_ITEM_FIELDS.documents].sort()
    );
    expect(Object.keys(view.evaluation).sort()).toEqual(
      [...COMMITTEE_PACKAGE_ITEM_FIELDS.evaluation].sort()
    );
    expect(Object.keys(view.evaluation.presentationGate ?? {}).sort()).toEqual(
      [...COMMITTEE_PACKAGE_ITEM_FIELDS.presentationGate].sort()
    );
  });

  it("لا يمر applicantData ولا verifiedData ولا storageUrl ولا اسم الملف ولا المستلم ولا ملاحظات المراجع ولا من أوصى، بأي عمق", () => {
    const keys = deepKeys(view).map(key =>
      key
        .split(/[.[\]]+/)
        .filter(Boolean)
        .pop()
    );
    for (const forbidden of [
      "applicantData",
      "verifiedData",
      "storageUrl",
      "storageKey",
      "originalFilename",
      "iban",
      "name",
      "reviewerNote",
      "externalReference",
      "recordedByUserId",
      "policyRationale",
      "recommendedByUserId",
      "dataSnapshot",
      "secret",
      "nationalId",
      "phone",
    ])
      expect(keys).not.toContain(forbidden);
    expect(JSON.stringify(view)).not.toMatch(/1000000001|https:\/\/x|SA0000|ملاحظة/);
  });

  it("القيم: بادئة البصمة 12، والمبالغ والمجموع بخانتين، ونوع المستلم وحده، وcommitteeViewable صحيح فقط بالقيمة true", () => {
    expect(view).toMatchObject({
      packageId: 41,
      contentHashPrefix: "abcdef012345",
      recommendedAmount: "1500.00",
      tableAmount: null,
      recipientType: "beneficiary",
      evaluation: { outcome: "eligible", totalScore: "62.00" },
    });
    expect(view.facts).toEqual([
      {
        key: "monthlyIncome",
        value: 1200,
        evidenceState: "verified",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
      },
      { key: "fullName", value: "متقدم", evidenceState: "declared" },
    ]);
    expect(view.documents.map(item => item.committeeViewable)).toEqual([true, false]);
    expect(committeeViewableDocumentIds(pollutedRow() as never)).toEqual([11]);
  });

  it("قيمة الحقيقة مفردة أو قائمة مفردات فقط: الكائن المتداخل لا يمر", () => {
    const facts = [
      { key: "a", value: { value: 5, note: "سري" }, evidenceState: "verified" },
      { key: "b", value: { bank: { iban: "SA1" } }, evidenceState: "verified" },
      { key: "c", value: ["x", "y"], evidenceState: "verified" },
      { key: "d", value: [{ iban: "SA2" }], evidenceState: "verified" },
      { key: "e", value: true, evidenceState: "declared" },
    ];
    const projected = committeePackageProjection(
      { ...pollutedRow(), factsSnapshot: facts } as never,
      null
    ).facts.map(fact => fact.value);
    expect(projected).toEqual([5, null, ["x", "y"], null, true]);
  });

  it("JSON تالف أو تقييم غائب لا يرمي ولا يمرر شيئًا", () => {
    const broken = committeePackageProjection(
      {
        ...pollutedRow(),
        factsSnapshot: null,
        evidenceSummary: { x: 1 },
        documentSummary: "x",
        recipientSummary: null,
      } as never,
      null
    );
    expect(broken).toMatchObject({
      facts: [],
      evidence: [],
      documents: [],
      recipientType: null,
      evaluation: { outcome: "", totalScore: null, presentationGate: null },
    });
  });
});

describe("isCommitteeViewableDocument: الافتراضي false", () => {
  it("لا نوع يُفتح بالإعداد الآمن، ومنه other الذي قد يحمل تقريرًا طبيًا، ونوع غير معلن", () => {
    for (const type of ["other", "medical_report", "bank_statement", "identity", "", "  "])
      expect(isCommitteeViewableDocument(type, SAFE_DEFAULT_WORKFLOW_CONFIG)).toBe(false);
  });
  it("نوع معلن صراحة في workflowSchema يُفتح بمطابقة حرفية بعد التشذيب، وغيره لا", () => {
    const config = { committeeViewableDocumentTypes: ["bank_statement"] };
    expect(isCommitteeViewableDocument("bank_statement", config)).toBe(true);
    expect(isCommitteeViewableDocument(" bank_statement ", config)).toBe(true);
    expect(isCommitteeViewableDocument("Bank_Statement", config)).toBe(false);
    expect(isCommitteeViewableDocument("other", config)).toBe(false);
  });
  it("fieldSchema.requiredDocuments[].committeeViewable = true يُعلن النوع، والنص المجرد أو القيمة غير true لا", () => {
    const fieldSchema = {
      requiredDocuments: [
        "identity",
        { type: "salary_certificate", committeeViewable: true },
        { id: "lease", committeeViewable: "true" },
        { type: "medical", committeeViewable: false },
      ],
    };
    expect(
      isCommitteeViewableDocument("salary_certificate", SAFE_DEFAULT_WORKFLOW_CONFIG, fieldSchema)
    ).toBe(true);
    for (const type of ["identity", "lease", "medical"])
      expect(isCommitteeViewableDocument(type, SAFE_DEFAULT_WORKFLOW_CONFIG, fieldSchema)).toBe(
        false
      );
  });
  it("decimal2 كعمود decimal", () => {
    expect([
      decimal2(1500),
      decimal2("1500"),
      decimal2("1500.5"),
      decimal2(" 7 "),
      decimal2(null),
      decimal2(""),
      decimal2("x"),
      decimal2({}),
    ]).toEqual(["1500.00", "1500.00", "1500.50", "7.00", null, null, null, null]);
  });
});

describe("committeeDocumentVisible: نطاق committee للمرفق من الحزمة المجمّدة ولقطة الجولة", () => {
  const pkg = {
    documentSummary: [
      { id: 11, type: "bank_statement", verificationState: "verified", committeeViewable: true },
      { id: 12, type: "other", verificationState: "pending", committeeViewable: false },
      { id: 13, type: "identity", verificationState: "pending", committeeViewable: "true" },
    ],
  };
  const round = (status: "open" | "closed" | "voided", members: number[]) => ({
    round: {
      status,
      memberSnapshot: members.map((userId, index) => ({
        userId,
        memberRole: index === 0 ? "chair" : "member",
      })),
    },
    pkg,
  });
  // [الوصف، الجولات، المرفق، الفاعل، يُفتح]
  const rows: Array<[string, ReturnType<typeof round>[], number, number, boolean]> = [
    [
      "عضو في لقطة جولة مفتوحة، والمرفق مدرج بـ committeeViewable = true",
      [round("open", [1, 2])],
      11,
      2,
      true,
    ],
    ["عضو في لقطة جولة مغلقة", [round("closed", [1, 2])], 11, 1, true],
    ["عضو خارج اللقطة (الدور وحده لا يكفي)", [round("open", [1, 2])], 11, 3, false],
    ["مرفق مدرج بـ committeeViewable = false (other)", [round("open", [1, 2])], 12, 2, false],
    ["committeeViewable نص لا true", [round("open", [1, 2])], 13, 2, false],
    ["مرفق غير مدرج في الحزمة (رُفع بعد التجميد)", [round("open", [1, 2])], 99, 2, false],
    ["جولة ملغاة", [round("voided", [1, 2])], 11, 2, false],
    ["لا جولة للطلب", [], 11, 2, false],
    ["معرّف مرفق غير صالح", [round("open", [1, 2])], 0, 2, false],
  ];
  it.each(rows)("%s", (_label, rounds, documentId, userId, expected) => {
    expect(committeeDocumentVisible(rounds as never, { documentId, userId })).toBe(expected);
  });
  it("لقطة JSON تالفة لا تفتح شيئًا", () => {
    expect(
      committeeDocumentVisible([{ round: { status: "open", memberSnapshot: "x" }, pkg }] as never, {
        documentId: 11,
        userId: 1,
      })
    ).toBe(false);
    expect(
      committeeDocumentVisible(
        [
          {
            round: { status: "open", memberSnapshot: [{ userId: 1, memberRole: "chair" }] },
            pkg: { documentSummary: null },
          },
        ] as never,
        { documentId: 11, userId: 1 }
      )
    ).toBe(false);
  });
});

describeWithMysql("loadCommitteeDocumentVisible على MySQL: عضو خارج اللقطة لا يفتح المرفق", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let committeeId: number;
  const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
  });

  async function applicationWithPackage() {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `B1D-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم" },
      verifiedData: { fullName: "متقدم" },
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "awaiting_vote",
      state: "ready_for_committee",
      assignedCaseWorkerId: seed.users.researcher,
      submittedAt: now(),
      stateVersion: 1,
    });
    const id = Number(created[0].insertId);
    const doc = async (documentType: string) =>
      Number(
        (
          await database.db.insert(applicationDocuments).values({
            applicationId: id,
            documentType,
            originalFilename: `${documentType}.pdf`,
            storageKey: `k-${randomUUID().slice(0, 8)}`,
            storageUrl: "https://storage/secret",
            mimeType: "application/pdf",
            sizeBytes: 10,
            uploadedByUserId: seed.users.applicant,
          })
        )[0].insertId
      );
    const viewable = await doc("bank_statement");
    const hidden = await doc("other");
    const evaluation = await database.db.insert(applicationEvaluations).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      dataSnapshot: {},
      factorResults: [],
      totalScore: "70.00",
      outcome: "eligible",
      explanation: "تقييم",
      isPreliminary: 0,
      dataRevision: 0,
      changeKind: "initial",
    });
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      evaluationId: Number(evaluation[0].insertId),
      dataRevision: 0,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [
        {
          id: viewable,
          type: "bank_statement",
          verificationState: "pending",
          committeeViewable: true,
        },
        { id: hidden, type: "other", verificationState: "pending", committeeViewable: false },
      ],
      recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      contentHash: "c".repeat(64),
    });
    const packageId = Number(pkg[0].insertId);
    const round = await database.db.insert(deliberationRounds).values({
      applicationId: id,
      roundNumber: 1,
      committeeId,
      packageId,
      status: "open",
      openKey: String(id),
      votePolicySnapshot: {},
      memberSnapshot: [
        { userId: seed.users.committee_chair, memberRole: "chair" },
        { userId: seed.users.committee_member, memberRole: "member" },
      ],
      councilSize: 5,
      openedByUserId: seed.users.committee_chair,
      openedAt: now(),
    });
    return { id, viewable, hidden, roundId: Number(round[0].insertId) };
  }

  it("عضو اللقطة يفتح المدرج المعلن، ولا يفتح other، وعضو لجنة بالدور خارج اللقطة (chair2) لا يفتح شيئًا، ولا يفتح مرفق طلب آخر", async () => {
    const { id, viewable, hidden, roundId } = await applicationWithPackage();
    expect(
      await loadCommitteeDocumentVisible(database.db, {
        applicationId: id,
        documentId: viewable,
        userId: seed.users.committee_member,
      })
    ).toBe(true);
    expect(
      await loadCommitteeDocumentVisible(database.db, {
        applicationId: id,
        documentId: hidden,
        userId: seed.users.committee_member,
      })
    ).toBe(false);
    expect(
      await loadCommitteeDocumentVisible(database.db, {
        applicationId: id,
        documentId: viewable,
        userId: seed.users.chair2,
      })
    ).toBe(false);
    const other = await applicationWithPackage();
    expect(
      await loadCommitteeDocumentVisible(database.db, {
        applicationId: other.id,
        documentId: viewable,
        userId: seed.users.committee_member,
      })
    ).toBe(false);
    // الجولة الملغاة لا تفتح.
    await database.db
      .update(deliberationRounds)
      .set({ status: "voided", openKey: null, voidedReason: "material_change" })
      .where(eq(deliberationRounds.id, roundId));
    expect(
      await loadCommitteeDocumentVisible(database.db, {
        applicationId: id,
        documentId: viewable,
        userId: seed.users.committee_member,
      })
    ).toBe(false);
  });
});
