/**
 * اختبار عقد الإسقاط (projection): ما يصل إلى اللجنة والمتقدم والمدخل بالنيابة من حقول كل إجراء قراءة.
 *
 * 1) اختبارات نقية لدوال shared/workflow/projections.ts: الافتراض رفض، وكل قائمة سماح مطابقة لأعمدة drizzle/schema.ts.
 * 2) اختبار الإسقاط على MySQL حقيقية: يُعدّد كل إجراء قراءة (query) من appRouter نفسه، ويستدعيه بحساب committee_member وحده،
 *    ثم بحساب متقدم، ثم بحساب مدخل بالنيابة، على طلب مزروع بقيم «سرّ» مميزة في كل عمود حساس. ويفشل عند:
 *    - ظهور أي مسار مفتاح خارج قائمة السماح المعلنة للإجراء والجمهور (keyPaths بعمق).
 *    - ظهور قيمة سرّ محرمة على هذا الجمهور في الإرجاع أو في رسالة الخطأ (فحص بالقيمة يكمل فحص المفاتيح).
 *    - إجراء قراءة يتجاوز فيه الجمهور بوابة الصلاحية ولا تصنيف له هنا (فإجراء قراءة جديد لا يمر صامتًا).
 *    - قبول معرّف طلب لا يخص الجمهور (IDOR): يجب FORBIDDEN أو NOT_FOUND.
 *    ما لم يُنفَّذ بعد من إجراءات العقد يظهر it.todo، ويفشل عند ضبط STRICT_GATE=1.
 * شكل الإرجاع لكل إجراء موثق في رأس shared/workflow/projections.ts.
 */
import { getTableConfig, type MySqlTable } from "drizzle-orm/mysql-core";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { UNAUTHED_ERR_MSG } from "@shared/const";
import type { Role } from "@shared/permissions";
import { INITIAL_AXES, applyAxisPatch } from "@shared/workflow/axes";
import { deriveApplicantStatus } from "@shared/workflow/applicantStatus";
import {
  QUEUE_TABS,
  QUEUE_TAB_KEYS,
  queueTabsForScope,
  type QueueTab,
} from "@shared/workflow/queues";
import {
  APPLICANT_APPLICATION_KEYS,
  APPLICANT_COMPLETION_ITEM_KEYS,
  APPLICANT_COMPLETION_REQUEST_KEYS,
  APPLICANT_DEADLINE_KEYS,
  APPLICANT_DECISION_KEYS,
  APPLICANT_DOCUMENT_KEYS,
  APPLICANT_EVALUATION_KEYS,
  APPLICANT_EVENT_KEYS,
  APPLICANT_FACTOR_RESULT_KEYS,
  APPLICANT_STATUS_PATHS,
  AVAILABLE_CARD_KEYS,
  COMMITTEE_APPLICATION_KEYS,
  COMMITTEE_BENEFIT_PROPOSAL_KEYS,
  COMMITTEE_MY_ROUND_KEYS,
  COMMITTEE_MY_ROUND_ME_KEYS,
  COMMITTEE_PACKAGE_ME_KEYS,
  COMMITTEE_PACKAGE_MY_VOTE_KEYS,
  COMMITTEE_PACKAGE_PARTICIPANT_KEYS,
  COMMITTEE_PACKAGE_ROUND_KEYS,
  COMMITTEE_BENEFIT_RULE_KEYS,
  COMMITTEE_BENEFIT_VIEW_KEYS,
  COMMITTEE_DEADLINE_KEYS,
  COMMITTEE_DECISION_KEYS,
  COMMITTEE_DOCUMENT_KEYS,
  COMMITTEE_EVALUATION_KEYS,
  COMMITTEE_EVENT_KEYS,
  COMMITTEE_FACTOR_RESULT_KEYS,
  COMMITTEE_QUEUE_ROW_KEYS,
  COMMITTEE_REOPENING_KEYS,
  COMMITTEE_TIMELINE_EVENT_TYPES,
  FINANCE_APPROVED_BENEFIT_KEYS,
  NOTIFICATION_CURSOR_KEYS,
  NOTIFICATION_KEYS,
  PROXY_BENEFICIARY_KEYS,
  QUEUE_CURSOR_KEYS,
  COMMITTEE_PACKAGE_ITEM_DECISION_KEYS,
  COMMITTEE_PACKAGE_ITEM_DECISION_ROW_KEYS,
  COMMITTEE_PACKAGE_ITEM_KEYS,
  COMMITTEE_PACKAGE_HOUSEHOLD_KEYS,
  COMMITTEE_PACKAGE_AMOUNT_KEYS,
  COMMITTEE_PACKAGE_CLASSIFICATION_KEYS,
  COMMITTEE_FORBIDDEN_HOUSEHOLD_KEYS,
  COMMITTEE_FORBIDDEN_HOUSEHOLD_KEY_PREFIXES,
  applicantDetailsProjection,
  applicantListRowProjection,
  availableCardsView,
  committeeBenefitProjection,
  committeeCaseworkOverviewProjection,
  committeeDetailsProjection,
  committeeQueuePageProjection,
  committeeReviewQueueRowProjection,
  documentOpenableInScope,
  fieldPaths,
  financeApprovedBenefitProjection,
  keyPaths,
  notificationsPageProjection,
  projectApplicationDetails,
  projectionViolations,
  proxyListRowProjection,
} from "@shared/workflow/projections";
import { TRANSITIONS } from "@shared/workflow/transitions";
import {
  applicationAppeals,
  applicationBenefitProposals,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDeadlines,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  applicationHouseholdSnapshots,
  applicationItems,
  benefitCommitments,
  benefitRules,
  caseStudyTasks,
  claimFingerprints,
  claimLinks,
  committeeMemberships,
  committees,
  completionRequests,
  deliberationPackages,
  deliberationRounds,
  householdMembers,
  households,
  supportApplications,
  userNotifications,
  users,
} from "../drizzle/schema";
import {
  COMMITTEE_PACKAGE_FIELDS,
  COMMITTEE_PACKAGE_ITEM_FIELDS,
  committeePackageProjection,
} from "./domain/deliberation/packageView";
import type { TrpcContext } from "./_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "./_core/trpc";
import { canReadDocument } from "./domain/applicationAccess";
import { COMMITTEE_TIMELINE_EVENT_TYPES as WORKFLOW_COMMITTEE_TIMELINE_EVENT_TYPES } from "./routers/workflow";
import { APPLICANT_APPEAL_ROW_KEYS } from "@shared/workflow/projections";
import { RESUBMISSION_CONTEXT_KEYS, RESUBMISSION_PREVIOUS_KEYS } from "./domain/resubmission";
import { effectTaskKeys } from "./workflow/effectTasks";
import { appRouter } from "./routers";
import { describeWithMysql, useTestDatabase, type MiniSeed, type TestDb } from "./test/db";

const GATE = ["1", "true", "yes"].includes((process.env.STRICT_GATE ?? "").trim().toLowerCase());
type Row = Record<string, unknown>;
const columnsOf = (table: MySqlTable) =>
  new Set(getTableConfig(table).columns.map(column => column.name));

// ───────────────────────────── 1) اختبارات نقية ─────────────────────────────

describe("الإسقاط بقائمة سماح: دوال shared/workflow/projections.ts", () => {
  it("projectionViolations: المسار الحرفي وأصوله، والشجرة المعتمة .**، والمصفوفة في الجذر", () => {
    const value = {
      application: { id: 1, applicantData: { a: { b: 1 } }, verifiedData: { x: 1 } },
      events: [{ id: 1, message: "سر" }],
      rows: [],
    };
    expect(
      projectionViolations(value, [
        "application.id",
        "application.applicantData.**",
        "events[].id",
        "rows",
      ])
    ).toEqual(["application.verifiedData", "application.verifiedData.x", "events[].message"]);
    expect(projectionViolations([{ id: 1, secret: 2 }], ["[].id"])).toEqual(["[].secret"]);
    expect(projectionViolations({ a: [{ b: [{ c: 1 }] }] }, ["a[].b[].c"])).toEqual([]);
    expect(projectionViolations({ applicantDataX: 1 }, ["applicantData.**"])).toEqual([
      "applicantDataX",
    ]);
    expect(fieldPaths("", ["id"])).toEqual(["id"]);
  });

  it("قوائم السماح مطابقة لأعمدة الجداول (لا خطأ إملائي يفتح ثغرة أو يخفي حقلًا)، والمشتق منها مذكور صراحة", () => {
    const derived = new Set(["supportTypeName", "downloadPath", "applicantReasonAr"]);
    const check = (keys: readonly string[], table: MySqlTable, label: string) => {
      const columns = columnsOf(table);
      for (const key of keys)
        if (!derived.has(key)) expect(columns.has(key), `${label}.${key}`).toBe(true);
    };
    check(APPLICANT_APPLICATION_KEYS, supportApplications, "applicant.application");
    check(COMMITTEE_APPLICATION_KEYS, supportApplications, "committee.application");
    check(APPLICANT_DOCUMENT_KEYS, applicationDocuments, "applicant.document");
    check(COMMITTEE_DOCUMENT_KEYS, applicationDocuments, "committee.document");
    check(APPLICANT_EVENT_KEYS, applicationEvents, "applicant.event");
    check(COMMITTEE_EVENT_KEYS, applicationEvents, "committee.event");
    check(APPLICANT_EVALUATION_KEYS, applicationEvaluations, "applicant.evaluation");
    check(COMMITTEE_EVALUATION_KEYS, applicationEvaluations, "committee.evaluation");
    check(APPLICANT_DECISION_KEYS, applicationDecisions, "applicant.decision");
    check(COMMITTEE_DECISION_KEYS, applicationDecisions, "committee.decision");
    check(COMMITTEE_REOPENING_KEYS, applicationDecisionReopenings, "committee.reopening");
    check(APPLICANT_DEADLINE_KEYS, applicationDeadlines, "applicant.deadline");
    check(COMMITTEE_DEADLINE_KEYS, applicationDeadlines, "committee.deadline");
    check(APPLICANT_COMPLETION_REQUEST_KEYS, completionRequests, "applicant.completionRequest");
    check(NOTIFICATION_KEYS, userNotifications, "notification");
    check(COMMITTEE_BENEFIT_RULE_KEYS, benefitRules, "committee.benefitRule");
    check(
      COMMITTEE_BENEFIT_PROPOSAL_KEYS,
      applicationBenefitProposals,
      "committee.benefitProposal"
    );
  });

  it("الأعمدة الحساسة خارج قوائم المتقدم واللجنة صراحة", () => {
    const applicantForbidden = [
      "verifiedData",
      "assignedCaseWorkerId",
      "requestStatus",
      "verificationStatus",
      "eligibilityStatus",
      "deliberationStatus",
      "grantStatus",
      "fundingStatus",
      "paymentStatus",
      "appealStatus",
      "stopReasonCode",
      "closedReasonCode",
      "awaitingRole",
      "awaitingUserId",
      "stateVersion",
      "dataRevision",
      "currentDecisionId",
    ];
    for (const key of applicantForbidden)
      expect(APPLICANT_APPLICATION_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["storageUrl", "storageKey", "uploadedByUserId", "visibility"])
      expect(APPLICANT_DOCUMENT_KEYS as readonly string[], key).not.toContain(key);
    for (const key of [
      "message",
      "metadata",
      "actorUserId",
      "actorRole",
      "axesBefore",
      "axesAfter",
      "idempotencyKey",
      "inputHash",
    ])
      expect(APPLICANT_EVENT_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["internalNote", "requestedByUserId", "fulfilledByUserId"])
      expect(APPLICANT_COMPLETION_REQUEST_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["dataSnapshot", "calculatedByUserId", "presentationGate"])
      expect(APPLICANT_EVALUATION_KEYS as readonly string[], key).not.toContain(key);
    for (const key of [
      "decisionReason",
      "exceptionReason",
      "voteSnapshot",
      "decidedByUserId",
      "approvedAmount",
    ])
      expect(APPLICANT_DECISION_KEYS as readonly string[], key).not.toContain(key);
    expect(APPLICANT_FACTOR_RESULT_KEYS as readonly string[]).not.toContain("value");
    for (const key of [
      "applicantData",
      "verifiedData",
      "assignedCaseWorkerId",
      "applicantUserId",
      "submittedByUserId",
      "proxyCapacityNote",
      "fundingStatus",
      "paymentStatus",
    ])
      expect(COMMITTEE_APPLICATION_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["storageUrl", "storageKey", "originalFilename", "uploadedByUserId"])
      expect(COMMITTEE_DOCUMENT_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["message", "metadata", "actorUserId", "axesBefore", "axesAfter"])
      expect(COMMITTEE_EVENT_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["dataSnapshot", "calculatedByUserId"])
      expect(COMMITTEE_EVALUATION_KEYS as readonly string[], key).not.toContain(key);
    expect(COMMITTEE_FACTOR_RESULT_KEYS as readonly string[]).not.toContain("value");
    for (const key of ["voteSnapshot", "decidedByUserId"])
      expect(COMMITTEE_DECISION_KEYS as readonly string[], key).not.toContain(key);
    for (const key of [
      "recipientGuidance",
      "recipientType",
      "recipientVerificationRequired",
      "dualApprovalRequired",
      "formulaSchema",
    ])
      expect(COMMITTEE_BENEFIT_RULE_KEYS as readonly string[], key).not.toContain(key);
    for (const key of ["recipientUserId", "dedupeKey", "deadlineId"])
      expect(NOTIFICATION_KEYS as readonly string[], key).not.toContain(key);
  });

  it("(privacy-and-retention): أقسام الحزمة الجديدة بقائمة سماح، وبنودها من أعمدة application_items، ولا مفتاح أسرة أو بصمة أو مطالبة أو التزام يصل إلى اللجنة", () => {
    const itemColumns = columnsOf(applicationItems);
    for (const key of COMMITTEE_PACKAGE_ITEM_KEYS)
      expect(itemColumns.has(key), `committee.package.items.${key}`).toBe(true);
    // البند في الحزمة بلا أعمدة القرار ولا الإزالة ولا الفاعلين.
    for (const key of [
      "decision",
      "approvedAmount",
      "approvedQuantity",
      "decisionReason",
      "decidedInRoundId",
      "decidedByUserId",
      "removedAt",
      "removedReason",
      "createdByUserId",
      "applicationId",
    ])
      expect(COMMITTEE_PACKAGE_ITEM_KEYS as readonly string[], key).not.toContain(key);
    expect([...COMMITTEE_PACKAGE_HOUSEHOLD_KEYS]).toEqual([
      "membersCount",
      "dependentsCount",
      "childrenCount",
    ]);
    const lists = [
      COMMITTEE_PACKAGE_FIELDS,
      COMMITTEE_PACKAGE_ITEM_KEYS,
      COMMITTEE_PACKAGE_HOUSEHOLD_KEYS,
      COMMITTEE_PACKAGE_AMOUNT_KEYS,
      COMMITTEE_PACKAGE_CLASSIFICATION_KEYS,
      COMMITTEE_BENEFIT_PROPOSAL_KEYS,
      COMMITTEE_BENEFIT_VIEW_KEYS,
      COMMITTEE_APPLICATION_KEYS,
      APPLICANT_APPLICATION_KEYS,
    ] as ReadonlyArray<readonly string[]>;
    for (const list of lists)
      for (const key of list) {
        expect(COMMITTEE_FORBIDDEN_HOUSEHOLD_KEYS as readonly string[], key).not.toContain(key);
        for (const prefix of COMMITTEE_FORBIDDEN_HOUSEHOLD_KEY_PREFIXES)
          expect(key.startsWith(prefix), key).toBe(false);
      }
    // الإسقاط نفسه: صف حزمة ملوث بأعمدة وقيم ممنوعة لا يمرر منها شيئًا (بالمفتاح وبالقيمة).
    const polluted = {
      id: 1,
      contentHash: "a".repeat(64),
      createdAt: new Date(),
      supersededAt: null,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: "توصية",
      recommendedAmount: "11250.00",
      tableAmount: null,
      recipientSummary: { type: "creditor" },
      itemsSummary: [
        {
          id: 3,
          itemType: "debt",
          description: "دين",
          quantity: null,
          estimatedAmount: "33600",
          quotedAmount: null,
          provenAmount: null,
          insuranceCompensation: null,
          debtBalance: "33600.00",
          debtSettlementAmount: "24300.00",
          counterpartyName: "الدائن",
          decision: "approved",
          approvedAmount: "24300.00",
          nationalIdHash: "سر_البصمة",
          fingerprintHash: "سر_المطالبة",
        },
      ],
      householdSummary: {
        membersCount: 7,
        dependentsCount: 5,
        childrenCount: 3,
        members: [{ healthCondition: "disabled", nationalIdHash: "سر_البصمة" }],
        householdId: 9,
      },
    };
    const view = committeePackageProjection(polluted as never, {
      outcome: "eligible",
      totalScore: "70",
      presentationGate: null,
      outputs: {
        amount: {
          tableAmount: "2700.00",
          approvalTier: "higher",
          decisionCodes: ["nafaqa-multiplier"],
          notes: [{ code: "nafaqa-minimum-amount", blocking: false, text: "سر" }],
          multiplier: { household: { membersCount: 7 } },
          secret: "سر_المخرج",
        },
        classification: {
          value: "full",
          needAmount: "8000",
          savingAmount: "0",
          count: 6,
          incomeBandCode: "r1",
          decisionCodes: [],
        },
      },
    });
    const allow = [
      ...COMMITTEE_PACKAGE_FIELDS,
      ...fieldPaths("items[]", COMMITTEE_PACKAGE_ITEM_KEYS),
      ...fieldPaths("household", COMMITTEE_PACKAGE_HOUSEHOLD_KEYS),
      ...fieldPaths("amount", COMMITTEE_PACKAGE_AMOUNT_KEYS),
      ...fieldPaths("amount.notes[]", ["code", "blocking"]),
      ...fieldPaths("classification", COMMITTEE_PACKAGE_CLASSIFICATION_KEYS),
      ...fieldPaths("evaluation", COMMITTEE_PACKAGE_ITEM_FIELDS.evaluation),
      "evaluation.presentationGate",
    ];
    expect(projectionViolations(view, allow)).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/سر_|"سر"/);
    expect(view.items).toEqual([
      {
        id: 3,
        itemType: "debt",
        description: "دين",
        quantity: null,
        estimatedAmount: "33600.00",
        quotedAmount: null,
        provenAmount: null,
        insuranceCompensation: null,
        debtBalance: "33600.00",
        debtSettlementAmount: "24300.00",
        counterpartyName: "الدائن",
      },
    ]);
    expect(view.household).toEqual({ membersCount: 7, dependentsCount: 5, childrenCount: 3 });
    expect(view.amount).toEqual({
      tableAmount: "2700.00",
      approvalTier: "higher",
      outOfDomain: null,
      decisionCodes: ["nafaqa-multiplier"],
      notes: [{ code: "nafaqa-minimum-amount", blocking: false }],
    });
    expect(view.classification).toEqual({
      value: "full",
      needAmount: "8000.00",
      savingAmount: "0.00",
      outOfDomain: null,
    });
    // حزمة قائمة بلا بنود ولا أسرة ولا مخرجات: أقسام فارغة.
    const legacy = committeePackageProjection(
      { ...polluted, itemsSummary: null, householdSummary: null } as never,
      { outcome: "eligible", totalScore: "70" }
    );
    expect({
      items: legacy.items,
      household: legacy.household,
      amount: legacy.amount,
      classification: legacy.classification,
    }).toEqual({ items: [], household: null, amount: null, classification: null });
  });

  const status = deriveApplicantStatus(
    applyAxisPatch(INITIAL_AXES, { request: "submitted", verification: "incomplete" }),
    { applicationId: 1, referenceLabel: "مرجع" }
  );
  const details = {
    application: {
      id: 1,
      referenceCode: "مرجع",
      applicantUserId: 5,
      submittedByUserId: 6,
      applicantData: { a: 1 },
      verifiedData: { b: 2 },
      assignedCaseWorkerId: 9,
      deliberationStatus: "in_preparation",
      stopReasonCode: "data_conflict",
      proxyCapacityNote: "نص حر",
      futureColumn: "جديد",
      state: "under_review",
      requestStatus: "submitted",
    },
    applicantStatus: status,
    documents: [
      {
        id: 1,
        documentType: "identity",
        visibility: "applicant",
        uploadedByUserId: 5,
        storageUrl: "/files/support-applications/1/a.pdf",
        storageKey: "support-applications/1/a.pdf",
        originalFilename: "هوية.pdf",
        futureColumn: 1,
      },
      {
        id: 2,
        documentType: "other",
        visibility: "staff",
        uploadedByUserId: 9,
        storageUrl: "/files/x",
        storageKey: "x",
      },
      {
        id: 3,
        documentType: "rent_contract",
        visibility: "applicant",
        uploadState: "staged",
        uploadedByUserId: 6,
        storageUrl: "/files/y",
        storageKey: "y",
      },
      {
        id: 4,
        documentType: "identity",
        visibility: "applicant",
        uploadedByUserId: 5,
        storageUrl: "https://bucket.example/signed?sig=1",
        storageKey: "z",
      },
      {
        id: 5,
        documentType: "identity",
        uploadedByUserId: 5,
        storageUrl: "/files/w",
        storageKey: "w",
      },
      // رفعه الباحث عبر uploadDocument، فحمل افتراضي 0017 'applicant' بلا تعبئة.
      {
        id: 6,
        documentType: "other",
        visibility: "applicant",
        uploadState: "submitted",
        uploadedByUserId: 9,
        storageUrl: "/files/legacy",
        storageKey: "legacy",
        originalFilename: "مرفق الباحث.pdf",
      },
    ],
    evaluations: [
      {
        id: 1,
        isPreliminary: 1,
        outcome: "eligible",
        dataSnapshot: { a: 1 },
        calculatedByUserId: 5,
        factorResults: [
          {
            factorId: "income",
            label: "الدخل",
            value: 3000,
            score: 10,
            maxScore: 20,
            status: "matched",
            explanation: "ضمن الفئة",
            effectType: "referral",
            effectMessage: "يحال",
            futureKey: 1,
          },
          "ليس كائنًا",
        ],
      },
      {
        id: 2,
        isPreliminary: 0,
        outcome: "eligible",
        dataSnapshot: { a: 1 },
        calculatedByUserId: 9,
        factorResults: [],
      },
    ],
    decisions: [
      {
        id: 1,
        result: "approved",
        decisionReason: "داخلي",
        exceptionReason: "داخلي",
        voteSnapshot: { approve: 3 },
        decidedByUserId: 7,
        approvedAmount: "500.00",
        decidedAt: new Date(),
      },
    ],
    events: [
      {
        id: 1,
        eventType: "submitted",
        visibility: "applicant",
        message: "ملاحظة",
        applicantMessage: "استلمنا طلبك.",
        metadata: { x: 1 },
        actorUserId: 9,
        transitionKey: "submit",
        createdAt: new Date(),
      },
      {
        id: 2,
        eventType: "case_fact_recorded",
        visibility: "staff",
        message: "سر",
        createdAt: new Date(),
      },
      { id: 3, eventType: "note", message: "بلا رؤية" },
      {
        id: 4,
        eventType: "referred_to_committee",
        visibility: "staff",
        message: "سر",
        metadata: { x: 1 },
        actorUserId: 9,
        transitionKey: "refer_to_committee",
        createdAt: new Date(),
      },
    ],
    reopenings: [
      {
        id: 1,
        originalDecisionId: 1,
        status: "closed",
        requestReason: "سبب",
        requestedByUserId: 8,
        reopenedByUserId: 8,
      },
    ],
    completionRequests: [
      {
        id: 1,
        status: "open",
        deadlineId: 3,
        items: [
          { code: "rent", labelAr: "عقد الإيجار", howToSubmitAr: "ارفع العقد", internal: "سر" },
        ],
        applicantInstructions: "أرسل",
        internalNote: "سر",
        requestedByUserId: 9,
        source: "researcher",
      },
      { id: 2, status: "fulfilled", items: [] },
    ],
    deadlines: [
      {
        id: 3,
        kind: "completion",
        status: "open",
        dueAt: new Date(),
        reminder1DueAt: new Date(),
        extensionReason: "سر",
        createdByUserId: 9,
      },
      { id: 4, kind: "completion", status: "superseded", dueAt: new Date() },
    ],
  };

  it("تفاصيل المتقدم: لا محور خام ولا verifiedData ولا هوية الباحث، والأحداث والمرفقات المسموحة وحدها، والمرحلي لمن رفعه", () => {
    const view = applicantDetailsProjection({ ...details, viewerUserId: 5 });
    expect(Object.keys(view.application).sort()).toEqual([
      "applicantData",
      "applicantUserId",
      "id",
      "proxyCapacityNote",
      "referenceCode",
      "state",
      "submittedByUserId",
    ]);
    expect(view.events).toEqual([
      {
        id: 1,
        eventType: "submitted",
        applicantMessage: "استلمنا طلبك.",
        createdAt: details.events[0].createdAt,
      },
    ]);
    // 1 مرئي بمساره المحمي، و4 مرئي بلا رابط (رابط مطلق لا يُعاد)، و2 للموظف، و3 مرحلي لغير الرافع، و5 بلا رؤية معلنة، و6 رفعه الباحث.
    expect(view.documents.map(item => item.id)).toEqual([1, 4]);
    expect(view.documents[0].downloadPath).toBe("/files/support-applications/1/a.pdf");
    expect(view.documents[1]).not.toHaveProperty("downloadPath");
    expect(
      applicantDetailsProjection({ ...details, viewerUserId: 6 }).documents.map(item => item.id)
    ).toEqual([1, 3, 4]);
    expect(applicantDetailsProjection(details).documents.map(item => item.id)).toEqual([1, 4]);
    // الافتراض رفض: صف طلب بلا طرفيه لا يُظهر أي مرفق.
    expect(
      applicantDetailsProjection({ ...details, application: { id: 1 }, viewerUserId: 5 }).documents
    ).toEqual([]);
    expect(view.evaluations).toEqual([
      {
        id: 1,
        isPreliminary: 1,
        outcome: "eligible",
        factorResults: [
          {
            factorId: "income",
            label: "الدخل",
            score: 10,
            maxScore: 20,
            status: "matched",
            explanation: "ضمن الفئة",
          },
        ],
      },
    ]);
    expect(view.decisions).toEqual([
      { id: 1, result: "approved", decidedAt: details.decisions[0].decidedAt },
    ]);
    expect(view.completionRequests).toEqual([
      {
        id: 1,
        status: "open",
        deadlineId: 3,
        items: [{ code: "rent", labelAr: "عقد الإيجار", howToSubmitAr: "ارفع العقد" }],
        applicantInstructions: "أرسل",
      },
    ]);
    expect(view.deadlines).toEqual([
      { id: 3, kind: "completion", dueAt: details.deadlines[0].dueAt },
    ]);
    expect(view.reopenings).toEqual([]);
    expect(
      keyPaths(view).filter(
        path =>
          /verifiedData|storageUrl|storageKey|internalNote|message$|metadata|dataSnapshot|decisionReason|voteSnapshot|futureColumn|futureKey|\.value$|extensionReason|uploadedByUserId|Status$/.test(
            path
          ) && !path.startsWith("applicantStatus")
      )
    ).toEqual([]);
  });

  it("metadata.sodExceptions على حدث الطلب لا يصل إلى المتقدم، ورقم المرجع هو رقم طلبه نفسه (UI-reference-number)", () => {
    const events = details.events.map(event => ({
      ...event,
      metadata: { sodExceptions: ["benefit_approver_in_decision"] },
    }));
    const view = applicantDetailsProjection({
      ...details,
      events,
      application: { ...details.application, referenceCode: "SUP-2026-0OWN01" },
      viewerUserId: 5,
    });
    expect(JSON.stringify(view)).not.toContain("sodException");
    expect(JSON.stringify(view)).not.toContain("benefit_approver_in_decision");
    expect(view.application.referenceCode).toBe("SUP-2026-0OWN01");
    expect(APPLICANT_EVENT_KEYS as readonly string[]).not.toContain("metadata");
  });

  it("صفوف mine وsubmittedByMe: صف المتقدم المسقط، والمستفيد باسمه وآخر أربعة أرقام فقط", () => {
    const row = applicantListRowProjection({
      application: details.application,
      supportTypeName: "نفقة",
      applicantStatus: status,
    });
    expect(Object.keys(row).sort()).toEqual(["applicantStatus", "application", "supportTypeName"]);
    expect(row.application).not.toHaveProperty("verifiedData");
    const proxy = proxyListRowProjection({
      application: details.application,
      supportTypeName: "نفقة",
      beneficiary: { name: "مستفيد", phoneLast4: "1234", phone: "+966500001234", id: 3 },
    });
    expect(proxy.beneficiary).toEqual({ name: "مستفيد", phoneLast4: "1234" });
  });

  it("تفاصيل اللجنة: بلا applicantData وverifiedData وstorageUrl واسم الملف، وبلا message وmetadata، وبلا قيمة العامل الخام وdataSnapshot وvoteSnapshot", () => {
    const view = committeeDetailsProjection(details);
    expect(view.application).toEqual({
      id: 1,
      referenceCode: "مرجع",
      deliberationStatus: "in_preparation",
      state: "under_review",
      requestStatus: "submitted",
    });
    expect(view.documents.map(item => item.id)).toEqual([1, 2, 4, 5, 6]);
    expect(view.documents[0]).toEqual({ id: 1, documentType: "identity" });
    // أحداث الإحالة والجولات والقرار وحدها، كما في workflow.timeline (لا case_fact_recorded ولا submitted ولا note).
    expect(view.events).toEqual([
      {
        id: 4,
        eventType: "referred_to_committee",
        transitionKey: "refer_to_committee",
        createdAt: details.events[3].createdAt,
      },
    ]);
    expect(view.evaluations[0].factorResults).toEqual([
      {
        factorId: "income",
        label: "الدخل",
        score: 10,
        maxScore: 20,
        status: "matched",
        explanation: "ضمن الفئة",
        effectType: "referral",
        effectMessage: "يحال",
      },
    ]);
    expect(view.decisions[0]).not.toHaveProperty("voteSnapshot");
    expect(view.reopenings[0]).toEqual({
      id: 1,
      originalDecisionId: 1,
      status: "closed",
      requestReason: "سبب",
    });
    expect(view).not.toHaveProperty("completionRequests");
    expect(
      keyPaths(view).filter(path =>
        /applicantData|verifiedData|storageUrl|storageKey|originalFilename|message$|metadata|dataSnapshot|voteSnapshot|\.value$|ByUserId|future/.test(
          path
        )
      )
    ).toEqual([]);
  });

  it("دراسة الحالة والمنفعة وقائمة اللجنة: الطلب المختزل فقط، والمبلغ والسقف بلا المستلم ولا شروط الصرف", () => {
    const overview = committeeCaseworkOverviewProjection(details.application);
    expect(overview).toEqual({
      scope: "committee",
      application: {
        id: 1,
        referenceCode: "مرجع",
        deliberationStatus: "in_preparation",
        state: "under_review",
        requestStatus: "submitted",
      },
      facts: [],
      evidence: [],
      tasks: [],
      documents: [],
      verificationAttempts: [],
    });
    const benefit = committeeBenefitProjection({
      applicationState: "approved",
      policyVersionId: 3,
      decisionResult: "approved",
      rule: {
        id: 1,
        benefitType: "fixed",
        fixedAmount: "500.00",
        capAmount: "900.00",
        recipientType: "landlord",
        recipientGuidance: "سر",
        formulaSchema: {},
        dualApprovalRequired: 1,
      },
      proposals: [
        {
          id: 1,
          status: "proposed",
          proposedAmount: "500.00",
          rationale: "مبرر",
          createdByUserId: 9,
        },
      ],
      approvals: [{ approvedByUserId: 7 }],
      recipientPreviews: [{ recipientLabel: "المؤجر" }],
    });
    expect(benefit).toEqual({
      applicationState: "approved",
      policyVersionId: 3,
      decisionResult: "approved",
      rule: { id: 1, benefitType: "fixed", fixedAmount: "500.00", capAmount: "900.00" },
      proposals: [{ id: 1, status: "proposed", proposedAmount: "500.00", rationale: "مبرر" }],
      approvals: [],
      recipientPreviews: [],
    });
    expect(committeeBenefitProjection({ rule: null, proposals: [] }).rule).toBeNull();
    expect(
      committeeReviewQueueRowProjection({
        application: { ...details.application, supportTypeName: "x" },
        supportTypeName: "نفقة",
      })
    ).toEqual({
      application: {
        id: 1,
        referenceCode: "مرجع",
        deliberationStatus: "in_preparation",
        state: "under_review",
        requestStatus: "submitted",
        supportTypeName: "x",
      },
      supportTypeName: "نفقة",
    });
    const page = committeeQueuePageProjection({
      tab: "committee_in_preparation",
      items: [details.application],
      nextCursor: { updatedAt: new Date(0), id: 1, secret: 1 },
    });
    expect(page.nextCursor).toEqual({ updatedAt: new Date(0), id: 1 });
    expect([page.tab, page.scope]).toEqual(["committee_in_preparation", "committee"]);
    expect(committeeQueuePageProjection({ items: [] }).nextCursor).toBeNull();
    expect(page.items[0]).not.toHaveProperty("applicantData");
  });

  it("الموظف يرى كل شيء عدا المرحلي، ونطاق مجهول يُرفض صراحة", () => {
    const staff = projectApplicationDetails("casework", { ...details, viewerUserId: 9 });
    expect(staff.application).toBe(details.application);
    expect((staff.documents as Row[]).map(item => item.id)).toEqual([1, 2, 4, 5, 6]);
    expect(staff).not.toHaveProperty("viewerUserId");
    expect(Object.keys(projectApplicationDetails("own", details).application as Row)).not.toContain(
      "verifiedData"
    );
    expect(
      Object.keys(projectApplicationDetails("committee", details).application as Row)
    ).not.toContain("applicantData");
    expect(() => projectApplicationDetails("x" as never, details)).toThrow();
  });

  it("فتح المرفق بحسب النطاق: المتقدم ما رفعه طرف في الطلب، والمرحلي لرافعه، واللجنة ما أعلنته النسخة فقط (الافتراضي [])، والموظف غير المرحلي", () => {
    const parties = { applicantUserId: 5, submittedByUserId: 6 };
    const visible = { visibility: "applicant", documentType: "identity", uploadedByUserId: 5 };
    const staffDoc = { visibility: "staff", documentType: "other", uploadedByUserId: 9 };
    const legacyResearcherDoc = {
      visibility: "applicant",
      documentType: "other",
      uploadState: "submitted",
      uploadedByUserId: 9,
    };
    const staged = {
      visibility: "applicant",
      documentType: "rent_contract",
      uploadState: "staged",
      uploadedByUserId: 6,
    };
    expect(documentOpenableInScope("own", visible, { viewerUserId: 5, parties })).toBe(true);
    expect(documentOpenableInScope("own", visible, { viewerUserId: 5 })).toBe(false);
    expect(documentOpenableInScope("own", staffDoc, { viewerUserId: 5, parties })).toBe(false);
    expect(documentOpenableInScope("own", legacyResearcherDoc, { viewerUserId: 5, parties })).toBe(
      false
    );
    expect(
      documentOpenableInScope("submitted", legacyResearcherDoc, { viewerUserId: 6, parties })
    ).toBe(false);
    expect(
      documentOpenableInScope(
        "own",
        { ...visible, uploadedByUserId: null },
        { viewerUserId: 5, parties }
      )
    ).toBe(false);
    expect(documentOpenableInScope("own", staged, { viewerUserId: 5, parties })).toBe(false);
    expect(documentOpenableInScope("submitted", staged, { viewerUserId: 6, parties })).toBe(true);
    expect(documentOpenableInScope("casework", legacyResearcherDoc)).toBe(true);
    expect(documentOpenableInScope("committee", visible)).toBe(false);
    expect(documentOpenableInScope("committee", visible, { committeeDocumentVisible: true })).toBe(
      true
    );
    expect(documentOpenableInScope("committee", visible, { committeeDocumentVisible: false })).toBe(
      false
    );
    expect(
      documentOpenableInScope(
        "committee",
        { ...staged, documentType: "identity" },
        { committeeDocumentVisible: true }
      )
    ).toBe(false);
    expect(documentOpenableInScope("casework", staffDoc)).toBe(true);
    expect(documentOpenableInScope("all", staged)).toBe(false);
    expect(documentOpenableInScope("x" as never, visible)).toBe(false);
  });

  it("الإشعارات والبطاقات المتاحة والمالية: بلا dedupeKey ولا المستلم، وبلا الصلاحيات وفحوص الدخول، وبلا من اعتمد", () => {
    const page = notificationsPageProjection({
      items: [
        {
          id: 1,
          title: "ع",
          body: "ن",
          dedupeKey: "t:1:2",
          recipientUserId: 2,
          audience: "applicant",
          deadlineId: 3,
          kind: "legacy",
        },
      ],
      nextCursor: "abc",
    });
    expect(page).toEqual({
      items: [{ id: 1, title: "ع", body: "ن", kind: "legacy", audience: "applicant" }],
      nextCursor: "abc",
    });
    const cards = availableCardsView([TRANSITIONS.submit, TRANSITIONS.withdraw]);
    expect(cards[0]).toEqual({
      key: "submit",
      code: "T02",
      labelAr: "تقديم الطلب",
      actor: "applicant_party",
    });
    expect(projectionViolations(cards, fieldPaths("[]", AVAILABLE_CARD_KEYS))).toEqual([]);
    const finance = financeApprovedBenefitProjection({
      proposalId: 1,
      referenceCode: "م",
      applicantName: "مستفيد",
      amount: "500.00",
      approvals: { recorded: 2, required: 2, complete: true, approvedBy: [7] },
      approvalDates: [{ approvalOrder: 1, approvedAt: new Date(0), approvedByUserId: 7 }],
      applicantData: { a: 1 },
    });
    expect(finance).toEqual({
      proposalId: 1,
      referenceCode: "م",
      applicantName: "مستفيد",
      amount: "500.00",
      approvals: { recorded: 2, required: 2, complete: true },
      approvalDates: [{ approvalOrder: 1, approvedAt: new Date(0) }],
    });
    expect(FINANCE_APPROVED_BENEFIT_KEYS as readonly string[]).not.toContain("applicantData");
  });
});

/**
 * فحوص على ملفات مسارات أخرى تطبّق القاعدة نفسها (storageProxy عبر canReadDocument، والمخطط الزمني في workflow.ts). تُحسب عند الجمع:
 * المطابق اختبار عادي، وغير المطابق it.todo، ويفشل صراحة عند ضبط STRICT_GATE=1، كما في إجراءات العقد التي لم تُنفَّذ بعد.
 */
const CROSS_TRACK_CHECKS: Array<{ title: string; owner: string; failure: () => string | null }> = [
  {
    title:
      "storageProxy لا يفتح للمتقدم ولا للمدخل مرفقًا رفعه الباحث ولو حمل افتراضي 0017 visibility='applicant'",
    owner: "server/domain/applicationAccess.ts (documentVisibleInScope)",
    failure: () => {
      const application = { applicantUserId: 5, submittedByUserId: 6, state: "submitted" };
      const legacy = {
        visibility: "applicant" as const,
        uploadState: "submitted" as const,
        documentType: "other",
        uploadedByUserId: 9,
      };
      const opened = [
        canReadDocument({ id: 5, roles: ["applicant"] }, application, legacy) && "المتقدم",
        canReadDocument({ id: 6, roles: ["proxy_applicant"] }, application, legacy) &&
          "المدخل بالنيابة",
      ].filter(Boolean);
      return opened.length ? `يفتحه ${opened.join(" و")}` : null;
    },
  },
  {
    title:
      "قائمة أحداث اللجنة في workflow.timeline هي COMMITTEE_TIMELINE_EVENT_TYPES في projections.ts نفسها",
    owner: "server/routers/workflow.ts",
    failure: () => {
      const mine = [...COMMITTEE_TIMELINE_EVENT_TYPES].sort().join(",");
      const theirs = [...WORKFLOW_COMMITTEE_TIMELINE_EVENT_TYPES].sort().join(",");
      return mine === theirs ? null : `workflow.ts: ${theirs}، وprojections.ts: ${mine}`;
    },
  },
];

describe("تطبيق الإسقاط في مسارات أخرى", () => {
  for (const check of CROSS_TRACK_CHECKS) {
    const failure = check.failure();
    if (!failure) it(check.title, () => expect(check.failure()).toBeNull());
    else if (GATE) it(`${check.title} (${check.owner})`, () => expect(failure).toBeNull());
    else it.todo(`${check.title} (${check.owner}): ${failure}`);
  }
});

// ───────────────────────────── 2) فحص الإسقاط على MySQL ─────────────────────────────

type Audience = "applicant" | "proxy" | "committee";
const AUDIENCES: readonly Audience[] = ["committee", "applicant", "proxy"];
const AUDIENCE_LABEL: Record<Audience, string> = {
  committee: "عضو اللجنة",
  applicant: "المتقدم",
  proxy: "المدخل بالنيابة",
};

/** قيم «سرّ» عربية مميزة (تمر بـ arabicSafeText دون استبدال)، في كل عمود حساس. */
const TAG = String(Math.floor(Math.random() * 9_000_000) + 1_000_000);
const SECRET_NAMES = [
  "بيانات_المتقدم",
  "بيانات_موثقة",
  "ملاحظة_صفة",
  "رسالة_داخلية_لحدث_مرئي",
  "رسالة_حدث_داخلي",
  "بيانات_وصفية",
  "مرفق_المتقدم",
  "مرفق_الموظف",
  "مرفق_مرحلي",
  "مفتاح_مرفق_المتقدم",
  "مفتاح_مرفق_الموظف",
  "مفتاح_مرفق_مرحلي",
  "ملاحظة_الاستكمال",
  "سبب_القرار",
  "سبب_الاستثناء",
  "لقطة_الأصوات",
  "سبب_إعادة_الفتح",
  "سبب_التمديد",
  "لقطة_البيانات",
  "قيمة_العامل",
  "قيمة_الحقيقة",
  "ملاحظة_الدليل",
  "نتيجة_المهمة",
  "إرشاد_المستلم",
  "مبرر_المنفعة",
  "إشعار_المتقدم",
  "إشعار_المدخل",
  "إشعار_اللجنة",
  "مفتاح_الإشعار",
  "طلب_آخر",
  "اسم_المتقدم",
  "اسم_الباحث",
  "مرفق_باحث_قديم",
  "مفتاح_مرفق_باحث_قديم",
  "رسالة_الإحالة",
  // نص الاعتراض وسبب الفصل الداخلي في application_appeals (appeals.mine بلا أي منهما).
  "نص_الاعتراض",
  "سبب_فصل_الاعتراض",
  // وصف البند تراه اللجنة في الحزمة المجمّدة لا المتقدم، وسبب قرار البند لمدير الجولة وحده، وسبب الإزالة وملاحظة مراجعة
  // المطالبة وشرط الصرف للموظف وحده.
  "وصف_البند",
  "سبب_قرار_البند",
  "سبب_إزالة_البند",
  "ملاحظة_المطالبة",
  "شرط_الصرف",
] as const;
type SecretName = (typeof SECRET_NAMES)[number];
const SECRET = Object.fromEntries(
  SECRET_NAMES.map(name => [name, `سرّ ${name.replace(/_/g, " ")} ${TAG}`])
) as Record<SecretName, string>;

/** ما يحرم على كل جمهور رؤيته بالقيمة، مهما كان المفتاح. */
const COMMON_FORBIDDEN: readonly SecretName[] = [
  "سبب_إزالة_البند",
  "ملاحظة_المطالبة",
  "شرط_الصرف",
  "بيانات_موثقة",
  "رسالة_داخلية_لحدث_مرئي",
  "رسالة_حدث_داخلي",
  "رسالة_الإحالة",
  "بيانات_وصفية",
  "مرفق_الموظف",
  "مفتاح_مرفق_الموظف",
  "مرفق_باحث_قديم",
  "مفتاح_مرفق_باحث_قديم",
  "ملاحظة_الاستكمال",
  "لقطة_الأصوات",
  "سبب_التمديد",
  "لقطة_البيانات",
  "قيمة_العامل",
  "قيمة_الحقيقة",
  "ملاحظة_الدليل",
  "نتيجة_المهمة",
  "مفتاح_الإشعار",
  "طلب_آخر",
];
/** إرشاد المستلم نص في قاعدة المنفعة بالنسخة (policy.read يقرؤه عبر criteria.getVersion)، فهو للموظف لا للمتقدم، ويُستبعد من منفعة اللجنة بالمفتاح. */
const STAFF_ONLY: readonly SecretName[] = [
  "سبب_القرار",
  "سبب_الاستثناء",
  "مبرر_المنفعة",
  "سبب_إعادة_الفتح",
  "اسم_الباحث",
  "إرشاد_المستلم",
];
/** صف الاعتراض: لا يعيد appeals.mine نص الاعتراض ولا سبب الفصل الداخلي، ولا تبلغ اللجنة أيًّا منهما. */
const APPEAL_SECRETS: readonly SecretName[] = ["نص_الاعتراض", "سبب_فصل_الاعتراض"];
const FORBIDDEN: Record<Audience, readonly SecretName[]> = {
  applicant: [
    ...COMMON_FORBIDDEN,
    ...STAFF_ONLY,
    ...APPEAL_SECRETS,
    "مرفق_مرحلي",
    "مفتاح_مرفق_مرحلي",
    "إشعار_المدخل",
    "إشعار_اللجنة",
    "وصف_البند",
    "سبب_قرار_البند",
  ],
  proxy: [
    ...COMMON_FORBIDDEN,
    ...STAFF_ONLY,
    ...APPEAL_SECRETS,
    "إشعار_المتقدم",
    "إشعار_اللجنة",
    "وصف_البند",
    "سبب_قرار_البند",
  ],
  committee: [
    ...COMMON_FORBIDDEN,
    ...APPEAL_SECRETS,
    "سبب_قرار_البند",
    "بيانات_المتقدم",
    "ملاحظة_صفة",
    "مرفق_المتقدم",
    "مرفق_مرحلي",
    "مفتاح_مرفق_المتقدم",
    "مفتاح_مرفق_مرحلي",
    "إشعار_المتقدم",
    "إشعار_المدخل",
    "اسم_المتقدم",
  ],
};

/**
 * قيم الأسرة والمطالبة التي لا تصل إلى اللجنة ولا إلى المتقدم في أي قراءة، تُفحص بالقيمة (لا بالمفتاح وحده)
 * بصمتا هوية الفردين وبصمة المطالبة (64 خانة ست عشرية عشوائية)، وتاريخ ميلاد الفرد، وصحته الفردية "disabled" (قيمة HEALTH_CONDITIONS
 * لا يعرفها القالب، فخيار القالب "disability"، فظهورها نصًا = تسرب صحة الفرد).
 */
const HOUSEHOLD_SENSITIVE_VALUES: Readonly<Record<string, string>> = {
  "بصمة هوية الرأس": randomBytes(32).toString("hex"),
  "بصمة هوية الفرد": randomBytes(32).toString("hex"),
  "بصمة المطالبة": randomBytes(32).toString("hex"),
  "تاريخ ميلاد الفرد": "1937-03-17",
  "صحة الفرد": '"disabled"',
};

type Fixture = {
  seed: MiniSeed;
  appA: number;
  appB: number;
  deadlineId: number;
  completionRequestId: number;
  roundId: number;
  foreignRoundId: number;
  appealId: number;
  escalationTaskId: number;
  itemId: number;
  householdId: number;
};
type Outcome =
  { ok: true; value: unknown } | { ok: false; error: { code?: string; message?: string } };

// مسارات السماح لكل إجراء وجمهور، من ثوابت projections.ts نفسها (لا نسخة ثانية تنحرف عنها).
const applicantStatusPaths = (prefix: string) => fieldPaths(prefix, APPLICANT_STATUS_PATHS);
const applicantApplicationPaths = (prefix: string) => [
  ...fieldPaths(prefix, APPLICANT_APPLICATION_KEYS),
  `${prefix}.applicantData.**`,
];
const applicantEventPaths = fieldPaths("events[]", APPLICANT_EVENT_KEYS);
const applicantDeadlinePaths = fieldPaths("deadlines[]", APPLICANT_DEADLINE_KEYS);
const applicantCompletionPaths = [
  ...fieldPaths("completionRequests[]", APPLICANT_COMPLETION_REQUEST_KEYS),
  ...fieldPaths("completionRequests[].items[]", APPLICANT_COMPLETION_ITEM_KEYS),
];
const applicantListPaths = [
  ...applicantApplicationPaths("[].application"),
  "[].supportTypeName",
  ...applicantStatusPaths("[].applicantStatus"),
];
const notificationRowPaths = (prefix: string) => fieldPaths(prefix, NOTIFICATION_KEYS);

const ALLOW = {
  applicantDetails: [
    ...applicantApplicationPaths("application"),
    ...applicantStatusPaths("applicantStatus"),
    ...fieldPaths("documents[]", APPLICANT_DOCUMENT_KEYS),
    ...fieldPaths("evaluations[]", APPLICANT_EVALUATION_KEYS),
    ...fieldPaths("evaluations[].factorResults[]", APPLICANT_FACTOR_RESULT_KEYS),
    ...fieldPaths("decisions[]", APPLICANT_DECISION_KEYS),
    ...applicantEventPaths,
    "reopenings",
    ...applicantCompletionPaths,
    ...applicantDeadlinePaths,
  ],
  committeeDetails: [
    ...fieldPaths("application", COMMITTEE_APPLICATION_KEYS),
    ...fieldPaths("documents[]", COMMITTEE_DOCUMENT_KEYS),
    ...fieldPaths("evaluations[]", COMMITTEE_EVALUATION_KEYS),
    ...fieldPaths("evaluations[].factorResults[]", COMMITTEE_FACTOR_RESULT_KEYS),
    ...fieldPaths("decisions[]", COMMITTEE_DECISION_KEYS),
    ...fieldPaths("events[]", COMMITTEE_EVENT_KEYS),
    ...fieldPaths("reopenings[]", COMMITTEE_REOPENING_KEYS),
    ...fieldPaths("deadlines[]", COMMITTEE_DEADLINE_KEYS),
  ],
  available: fieldPaths("[]", AVAILABLE_CARD_KEYS),
  notificationsMine: notificationRowPaths("[]"),
  notificationsPage: [
    ...notificationRowPaths("items[]"),
    "nextCursor",
    ...fieldPaths("nextCursor", NOTIFICATION_CURSOR_KEYS),
  ],
  unreadCount: ["count"],
  // قراءات اللجنة: غلاف committee.myRounds وcommittee.package من projections.ts، والحزمة من COMMITTEE_PACKAGE_FIELDS (packageView.ts).
  myRounds: [
    ...fieldPaths("[]", COMMITTEE_MY_ROUND_KEYS),
    ...fieldPaths("[].me", COMMITTEE_MY_ROUND_ME_KEYS),
  ],
  committeePackage: [
    ...fieldPaths("round", COMMITTEE_PACKAGE_ROUND_KEYS),
    ...fieldPaths("package", COMMITTEE_PACKAGE_FIELDS),
    ...fieldPaths("package.facts[]", COMMITTEE_PACKAGE_ITEM_FIELDS.facts),
    ...fieldPaths("package.evidence[]", COMMITTEE_PACKAGE_ITEM_FIELDS.evidence),
    ...fieldPaths("package.documents[]", COMMITTEE_PACKAGE_ITEM_FIELDS.documents),
    ...fieldPaths("package.evaluation", COMMITTEE_PACKAGE_ITEM_FIELDS.evaluation),
    ...fieldPaths(
      "package.evaluation.presentationGate",
      COMMITTEE_PACKAGE_ITEM_FIELDS.presentationGate
    ),
    ...fieldPaths("me", COMMITTEE_PACKAGE_ME_KEYS),
    ...fieldPaths("me.myVote", COMMITTEE_PACKAGE_MY_VOTE_KEYS),
    ...fieldPaths("participants[]", COMMITTEE_PACKAGE_PARTICIPANT_KEYS),
    // البنود وأعداد الأسرة والتصنيف والمبلغ الجدولي بقوائم سماحها.
    ...fieldPaths("package.items[]", COMMITTEE_PACKAGE_ITEM_KEYS),
    ...fieldPaths("package.household", COMMITTEE_PACKAGE_HOUSEHOLD_KEYS),
    ...fieldPaths("package.classification", COMMITTEE_PACKAGE_CLASSIFICATION_KEYS),
    ...fieldPaths("package.amount", COMMITTEE_PACKAGE_AMOUNT_KEYS),
    ...fieldPaths("package.amount.notes[]", ["code", "blocking"]),
    // حال قرار البنود لمدير الجولة وحده.
    ...fieldPaths("itemDecision", COMMITTEE_PACKAGE_ITEM_DECISION_KEYS),
    ...fieldPaths("itemDecision.decisions[]", COMMITTEE_PACKAGE_ITEM_DECISION_ROW_KEYS),
  ],
} as const;

type AudienceRule = {
  allow: readonly string[];
  /**
   * رفض مقبول لهذا المدخل بعينه (تبويب غير مفعّل): يعيد null إن كان الرفض هو المتوقع بالرمز والرسالة، أو رسالة الفشل.
   * بلا هذا الحقل كل رفض فشل. ويُفحص التسرب في رسالة الرفض دائمًا.
   */
  refusal?: (input: unknown, error: { code?: string; message?: string }) => string | null;
  /** فحص أن الإرجاع يحمل بيانات فعلًا (لا يمر الاختبار على إرجاع فارغ). يعيد رسالة الفشل أو null. */
  expect?: (value: unknown, fixture: Fixture, input: unknown) => string | null;
};
type ContractEntry = {
  inputs: (fixture: Fixture) => unknown[];
  /** مدخل بطلب لا يخص أي جمهور (طلب متقدم آخر، مسودة خارج حزمة اللجنة): يجب الرفض. */
  foreign?: (fixture: Fixture) => unknown;
  audiences: Partial<Record<Audience, AudienceRule>>;
};

const hasApplication = (id: (fixture: Fixture) => number) => (value: unknown, fixture: Fixture) =>
  (value as { application?: { id?: unknown } } | null)?.application?.id === id(fixture)
    ? null
    : "لم يُعِد الطلب المطلوب";
const listHasApplication = (value: unknown, fixture: Fixture) =>
  Array.isArray(value) &&
  value.some(row => (row as { application?: { id?: unknown } }).application?.id === fixture.appA)
    ? null
    : "لم تتضمن القائمة الطلب المزروع";
const nonEmptyArray = (value: unknown) =>
  Array.isArray(value) && value.length > 0 ? null : "أعاد قائمة فارغة";
type ExpectFn = NonNullable<AudienceRule["expect"]>;
const allOf =
  (...checks: ExpectFn[]): ExpectFn =>
  (value, fixture, input) =>
    checks.map(check => check(value, fixture, input)).find(Boolean) ?? null;
const eventsOf = (value: unknown) =>
  (value as { events?: Array<{ eventType?: unknown }> } | null)?.events ?? [];
/** أحداث اللجنة: أنواع COMMITTEE_TIMELINE_EVENT_TYPES وحدها، ومنها حدث الإحالة المزروع (لا يمر الفحص على قائمة فارغة). */
const committeeEventsOnly: ExpectFn = value => {
  const outside = eventsOf(value)
    .map(event => String(event.eventType))
    .filter(type => !(COMMITTEE_TIMELINE_EVENT_TYPES as readonly string[]).includes(type));
  if (outside.length)
    return `أعاد للجنة أحداثًا خارج أحداث الإحالة والجولات والقرار: ${Array.from(new Set(outside)).join("، ")}`;
  return eventsOf(value).some(event => event.eventType === "referred_to_committee")
    ? null
    : "لم يُعِد حدث الإحالة المزروع";
};
const applicantSubmittedEvent: ExpectFn = value =>
  eventsOf(value).some(event => event.eventType === "submitted")
    ? null
    : "لم يُعِد حدث التقديم المرئي للمتقدم";
const openDeadline: ExpectFn = (value, fixture) =>
  ((value as { deadlines?: Array<{ id?: unknown }> } | null)?.deadlines ?? []).some(
    item => item.id === fixture.deadlineId
  )
    ? null
    : "لم يُعِد المهلة المفتوحة المزروعة";

/**
 * workflow.queue لنطاق اللجنة: كل تبويب نطاقه committee أيًّا كانت مرحلته، ومعه تبويبا الباحث awaiting_me وnew رفضًا متوقعًا.
 * المفعّل منها حاليًا queueTabsForScope("committee") بالمرحلة الافتراضية نفسها التي يستعملها الخادم (server/routers/workflow.ts)، فإن فُعّلت
 * تبويبات اللجنة صار رفضها فشلًا ويُفحص إسقاط صفوفها ببيانات تلقائيًا. والرفض المقبول BAD_REQUEST برسالة «غير متاح» وحدها.
 */
const COMMITTEE_QUEUE_TABS = QUEUE_TAB_KEYS.filter(key =>
  (QUEUE_TABS[key] as QueueTab).scopes.includes("committee")
);
const committeeQueueEnabled = (tab: unknown) =>
  (queueTabsForScope("committee") as readonly unknown[]).includes(tab);
/** رسالة server/routers/workflow.ts للتبويب غير المتاح (غير مصدّرة هناك). */
const QUEUE_TAB_REFUSED_MESSAGE = "هذا التبويب غير متاح لنطاقك أو لم يُفعَّل بعد.";
const queueRefusal: NonNullable<AudienceRule["refusal"]> = (input, error) => {
  const tab = (input as { tab?: unknown }).tab;
  if (committeeQueueEnabled(tab))
    return `رُفض تبويب مفعّل لنطاق اللجنة (${error.code ?? "?"}: ${error.message ?? ""})`;
  return error.code === "BAD_REQUEST" && error.message === QUEUE_TAB_REFUSED_MESSAGE
    ? null
    : `رُفض تبويب غير مفعّل برمز أو رسالة غير متوقعين (${error.code ?? "?"}: ${error.message ?? ""})`;
};
const queueAccepted: ExpectFn = (value, fixture, input) => {
  const tab = (input as { tab?: unknown }).tab;
  if (!committeeQueueEnabled(tab)) return `قَبِل تبويبًا غير مفعّل لنطاق اللجنة (${String(tab)})`;
  const page = value as { scope?: unknown; items?: Array<{ id?: unknown }> } | null;
  if (page?.scope !== "committee") return "لم يُعِد الصفحة بنطاق اللجنة";
  return tab === "committee_in_preparation" &&
    !(page.items ?? []).some(item => item.id === fixture.appA)
    ? "لم تتضمن قائمة «قيد الإعداد» الطلب المزروع"
    : null;
};
/** appeals.mine: الاعتراض المرفوض المزروع على appA بحالته ونتيجته (يُفحص التسرب بالقيمة على صف حقيقي). */
const seededRejectedAppeal: ExpectFn = (value, fixture) => {
  const rows = Array.isArray(value)
    ? (value as Array<{ appealId?: unknown; status?: unknown; outcome?: unknown }>)
    : [];
  return rows.some(
    row =>
      row.appealId === fixture.appealId && row.status === "rejected" && row.outcome === "rejected"
  )
    ? null
    : "لم يُعِد الاعتراض المرفوض المزروع";
};
const byApplication = (fixture: Fixture) => [{ applicationId: fixture.appA }];
const foreignApplication = (fixture: Fixture) => ({ applicationId: fixture.appB });
const applicantRule = (
  allow: readonly string[],
  expectFn?: AudienceRule["expect"]
): Pick<ContractEntry["audiences"], "applicant" | "proxy"> => ({
  applicant: { allow, expect: expectFn },
  proxy: { allow, expect: expectFn },
});
const everyone = (rule: AudienceRule): ContractEntry["audiences"] => ({
  applicant: rule,
  proxy: rule,
  committee: rule,
});

/** عقد الإسقاط لكل إجراء قراءة يبلغه عضو اللجنة أو المتقدم أو المدخل بالنيابة. */
const READ_CONTRACT: Record<string, ContractEntry> = {
  "applications.mine": {
    inputs: () => [undefined],
    audiences: { applicant: { allow: applicantListPaths, expect: listHasApplication } },
  },
  "applications.submittedByMe": {
    inputs: () => [undefined],
    audiences: {
      proxy: {
        allow: [...applicantListPaths, ...fieldPaths("[].beneficiary", PROXY_BENEFICIARY_KEYS)],
        expect: listHasApplication,
      },
    },
  },
  "applications.priorAnswers": {
    inputs: f => [{ supportTypeId: f.seed.supportTypeId }],
    audiences: {
      applicant: {
        allow: fieldPaths("[]", [
          "fieldId",
          "value",
          "answeredAt",
          "programName",
          "sourceApplicationId",
        ]),
      },
    },
  },
  "applications.details": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      ...applicantRule(
        ALLOW.applicantDetails,
        hasApplication(f => f.appA)
      ),
      committee: {
        allow: ALLOW.committeeDetails,
        expect: allOf(
          hasApplication(f => f.appA),
          committeeEventsOnly
        ),
      },
    },
  },
  // القائمة صفحات { items, nextCursor }، والصف كما كان.
  "applications.reviewQueue": {
    inputs: () => [undefined],
    audiences: {
      committee: {
        allow: [
          "items",
          ...fieldPaths("items[].application", COMMITTEE_QUEUE_ROW_KEYS),
          "items[].supportTypeName",
          "nextCursor",
        ],
        expect: (value: unknown, fixture: Fixture) =>
          listHasApplication((value as { items?: unknown }).items, fixture),
      },
    },
  },
  // لا جمهور من الثلاثة يقرأ اقتراحات الإقرارات؛ بوابة الصلاحية ترفضه، وأي عبور تسرّب يُفشل الاختبار.
  "casework.declarationProposals": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {},
  },
  "casework.overview": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      committee: {
        allow: [
          ...fieldPaths("application", COMMITTEE_APPLICATION_KEYS),
          "scope",
          "facts",
          "evidence",
          "tasks",
          "documents",
          "verificationAttempts",
          "queueTabs",
        ],
        expect: hasApplication(f => f.appA),
      },
    },
  },
  "benefits.getForApplication": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      committee: {
        allow: [
          ...COMMITTEE_BENEFIT_VIEW_KEYS,
          "rule",
          ...fieldPaths("rule", COMMITTEE_BENEFIT_RULE_KEYS),
          ...fieldPaths("proposals[]", COMMITTEE_BENEFIT_PROPOSAL_KEYS),
          "approvals",
          "recipientPreviews",
        ],
        expect: value =>
          (value as { proposals?: unknown[] })?.proposals?.length
            ? null
            : "لم يُعِد اقتراح المنفعة المزروع",
      },
    },
  },
  "workflow.available": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: everyone({ allow: ALLOW.available }),
  },
  "workflow.timeline": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      ...applicantRule(
        ["view", ...applicantStatusPaths("applicantStatus"), ...applicantEventPaths],
        applicantSubmittedEvent
      ),
      committee: {
        allow: ["view", ...fieldPaths("events[]", COMMITTEE_EVENT_KEYS)],
        expect: committeeEventsOnly,
      },
    },
  },
  "workflow.deadlines": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      ...applicantRule(
        ["view", ...applicantDeadlinePaths, ...applicantCompletionPaths],
        openDeadline
      ),
      committee: {
        allow: ["view", ...fieldPaths("deadlines[]", COMMITTEE_DEADLINE_KEYS)],
        expect: openDeadline,
      },
    },
  },
  "workflow.queue": {
    inputs: () =>
      [...new Set([...COMMITTEE_QUEUE_TABS, "awaiting_me", "new"])].map(tab => ({ tab })),
    audiences: {
      committee: {
        allow: [
          "tab",
          "scope",
          ...fieldPaths("items[]", COMMITTEE_QUEUE_ROW_KEYS),
          "nextCursor",
          ...fieldPaths("nextCursor", QUEUE_CURSOR_KEYS),
        ],
        refusal: queueRefusal,
        expect: queueAccepted,
      },
    },
  },
  "notifications.mine": {
    inputs: () => [undefined],
    audiences: everyone({ allow: ALLOW.notificationsMine, expect: nonEmptyArray }),
  },
  "notifications.page": {
    inputs: () => [{ limit: 30 }],
    audiences: everyone({ allow: ALLOW.notificationsPage }),
  },
  "notifications.unreadCount": {
    inputs: () => [undefined],
    audiences: everyone({ allow: ALLOW.unreadCount }),
  },
  // قراءات اللجنة التي يبلغها عضو اللجنة.
  "committee.myRounds": {
    inputs: () => [{ tab: "awaiting_my_vote" }, { tab: "open" }, { tab: "closed" }],
    audiences: {
      committee: {
        allow: ALLOW.myRounds,
        expect: (value, fixture, input) =>
          (input as { tab: string }).tab !== "closed" ||
          (Array.isArray(value) &&
            value.some(row => (row as { roundId?: unknown }).roundId === fixture.roundId))
            ? null
            : "لم تتضمن «المغلقة» الجولة المزروعة",
      },
    },
  },
  "committee.package": {
    inputs: fixture => [{ roundId: fixture.roundId }],
    foreign: fixture => ({ roundId: fixture.foreignRoundId }),
    audiences: {
      committee: {
        allow: ALLOW.committeePackage,
        expect: (value, fixture) => {
          const view = value as {
            round?: { id?: unknown };
            package?: { items?: Array<{ id?: unknown }>; household?: unknown };
          } | null;
          if (view?.round?.id !== fixture.roundId) return "لم يُعِد الجولة المطلوبة";
          // البند المجمّد وأعداد الأسرة الثلاثة تصل، فيُفحص إسقاطها فعلًا لا على حزمة فارغة.
          if (!(view.package?.items ?? []).some(item => item.id === fixture.itemId))
            return "لم يُعِد البند المجمّد في الحزمة";
          return view.package?.household ? null : "لم يُعِد أعداد الأسرة";
        },
      },
    },
  },
  "benefits.gateStatus": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: {
      committee: {
        allow: ["blockers"],
        expect: value =>
          ((value as { blockers?: unknown[] } | null)?.blockers ?? []).includes(
            "disbursement_disabled"
          )
            ? null
            : "لم يُعِد حاجز disbursement_disabled",
      },
    },
  },
  // قراءات الاعتراض وإعادة التقديم للطرف. اللجنة لا تبلغهما (appeal.file، وapplication.read.own أو submitted).
  "appeals.mine": {
    inputs: () => [undefined],
    audiences: applicantRule(
      fieldPaths("[]", APPLICANT_APPEAL_ROW_KEYS),
      allOf(nonEmptyArray, seededRejectedAppeal)
    ),
  },
  "applications.resubmissionContext": {
    inputs: byApplication,
    foreign: foreignApplication,
    audiences: applicantRule(
      [...RESUBMISSION_CONTEXT_KEYS, ...fieldPaths("previous", RESUBMISSION_PREVIOUS_KEYS)],
      (value, fixture) =>
        (value as { previous?: { applicationId?: unknown } } | null)?.previous?.applicationId ===
        fixture.appA
          ? null
          : "لم يُعِد سياق الطلب المطلوب"
    ),
  },
};

/**
 * إجراءات قراءة يبلغها أحد الجماهير الثلاثة ولا تحمل بيانات طلب (كتالوج عام، أو سياسة منشورة، أو المستخدم نفسه، أو سجل القرارات المؤسسية).
 * لا قائمة مفاتيح لها، لكن يُفحص فيها التسرب بالقيمة (لا تظهر فيها قيمة سرّ من الطلب المزروع). إضافة إجراء هنا تحتاج سببًا.
 */
const NON_APPLICATION_READS: Record<
  string,
  { reason: string; inputs?: (fixture: Fixture) => unknown[] }
> = {
  "system.health": { reason: "صحة الخادم", inputs: () => [{ timestamp: 0 }] },
  "organization.profile": {
    reason:
      "هوية الجهة العامة (الاسم والشعار والألوان وبيانات التواصل والترخيص) من config/organization.json مع طبقة مصطلحات المؤسسة من organization_settings، بلا بيانات طلب أو مستخدم",
  },
  "auth.me": { reason: "المستخدم الحالي نفسه (SessionUser)" },
  "auth.demoOptions": { reason: "خيارات العرض التجريبي الثابتة" },
  "criteria.list": { reason: "السياسات المنشورة للعموم" },
  "criteria.publishedForType": {
    reason: "النسخة المنشورة لنوع الدعم",
    inputs: fixture => [{ supportTypeId: fixture.seed.supportTypeId }],
  },
  "criteria.listVersions": {
    reason: "نسخ السياسة (policy.read)",
    inputs: fixture => [{ policyId: fixture.seed.policyId }],
  },
  "criteria.getVersion": {
    reason: "نسخة السياسة (policy.read)",
    inputs: fixture => [{ versionId: fixture.seed.policyVersionId }],
  },
  "criteria.compareVersions": {
    reason: "مقارنة نسختين (policy.read)",
    inputs: fixture => [
      {
        baselineVersionId: fixture.seed.policyVersionId,
        comparisonVersionId: fixture.seed.policyVersionId,
      },
    ],
  },
  "supportTypes.list": { reason: "أنواع الدعم للعموم" },
  "policyCatalog.listFields": { reason: "قاموس الحقول للعموم" },
  "policyCatalog.listFieldCards": {
    reason: "قاموس الحقول ببطاقاته (policy.read أو dictionary.manage)، لا بيانات طلب",
  },
  "policyCatalog.fieldUsage": {
    reason: "أين يُستعمل مفهوم القاموس (policy.read)، لا بيانات طلب",
    inputs: () => [{ key: "monthlyIncome" }],
  },
  "decisionRegister.list": { reason: "سجل القرارات المؤسسية (policy.read)، لا بيانات طلب" },
  "decisionRegister.get": {
    reason: "بند في سجل القرارات المؤسسية",
    inputs: () => [{ code: "acceptance-threshold" }],
  },
  "decisionRegister.history": {
    reason: "تاريخ بند في سجل القرارات المؤسسية",
    inputs: () => [{ code: "acceptance-threshold" }],
  },
  // قراءات policy.read بلا بيانات طلب.
  "criteria.validateDraft": {
    reason: "نتائج المدقق لنسخة (policy.read)",
    inputs: fixture => [{ versionId: fixture.seed.policyVersionId }],
  },
  "criteria.simulate": {
    reason: "محاكاة بلا كتابة على بيانات يدخلها المحرر (policy.read)",
    inputs: fixture => [{ versionId: fixture.seed.policyVersionId, data: {} }],
  },
  "criteria.versionRules": {
    reason: "قواعد اختيار النسخة للمنتج (policy.read)",
    inputs: fixture => [{ supportTypeId: fixture.seed.supportTypeId }],
  },
  // جدول ربط القاموس لنسخة. ناتجه خمسة مفاتيح من السياسة وحدها (fieldKey وsourceOptionId وtargetBandId
  // وdecisionCode وdecisionOpen)، لا بيانات طلب؛ ويبلغه عضو اللجنة بـ policy.read.
  "criteria.dictionaryMappings": {
    reason: "جدول ربط القاموس لنسخة (policy.read، category-names)، لا بيانات طلب",
    inputs: fixture => [{ versionId: fixture.seed.policyVersionId }],
  },
  // حالة الأتمتة لكل منتج من النسخة النشطة وقاعدة منفعتها وحالات السجل، بلا بيانات طلب.
  "criteria.automationStatus": { reason: "حالة الأتمتة لكل منتج (policy.read)، لا بيانات طلب" },
};

type ProcedureDef = { _def: { type: "query" | "mutation" | "subscription" } };
const procedures = (appRouter as unknown as { _def: { procedures: Record<string, ProcedureDef> } })
  ._def.procedures;
const queryNames = Object.keys(procedures)
  .filter(name => procedures[name]._def.type === "query")
  .sort();
const pendingContract = Object.keys(READ_CONTRACT)
  .filter(name => !procedures[name])
  .sort();

const isGateRejection = (error: { code?: string; message?: string }) =>
  (error.code === "UNAUTHORIZED" && error.message === UNAUTHED_ERR_MSG) ||
  (error.code === "FORBIDDEN" && error.message === FORBIDDEN_PERMISSION_MESSAGE);

function contextFor(fixture: Fixture, audience: Audience): TrpcContext {
  const { users: seeded } = fixture.seed;
  const subject = {
    applicant: { id: seeded.applicant, roles: ["applicant"] as Role[], role: "applicant" as const },
    proxy: {
      id: seeded.proxy_applicant,
      roles: ["proxy_applicant"] as Role[],
      role: "staff" as const,
    },
    committee: {
      id: seeded.committee_member,
      roles: ["committee_member"] as Role[],
      role: "staff" as const,
    },
  }[audience];
  const now = new Date();
  return {
    user: {
      id: subject.id,
      openId: `projection-${audience}-${TAG}`,
      name: `حساب ${AUDIENCE_LABEL[audience]}`,
      email: null,
      phone: null,
      loginMethod: subject.role === "staff" ? "password" : "otp",
      role: subject.role,
      roles: subject.roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: {
      protocol: "https",
      headers: {},
      ip: "203.0.113.10",
      socket: { remoteAddress: "203.0.113.10" },
      cookies: {},
    } as unknown as TrpcContext["req"],
    res: { clearCookie: () => undefined, cookie: () => undefined } as unknown as TrpcContext["res"],
  };
}

async function call(
  fixture: Fixture,
  audience: Audience,
  path: string,
  input: unknown
): Promise<Outcome> {
  const caller = appRouter.createCaller(contextFor(fixture, audience)) as unknown as Record<
    string,
    unknown
  >;
  const procedure = path
    .split(".")
    .reduce<unknown>(
      (node, segment) => (node as Record<string, unknown> | undefined)?.[segment],
      caller
    ) as ((input?: unknown) => Promise<unknown>) | undefined;
  if (typeof procedure !== "function")
    return { ok: false, error: { code: "NOT_FOUND", message: `لا إجراء بالمسار ${path}` } };
  try {
    return { ok: true, value: await procedure(input) };
  } catch (error) {
    return { ok: false, error: error as { code?: string; message?: string } };
  }
}

function leakedSecrets(audience: Audience, payload: unknown): string[] {
  let text: string;
  try {
    text = typeof payload === "string" ? payload : (JSON.stringify(payload) ?? "");
  } catch {
    text = String(payload);
  }
  return [
    ...FORBIDDEN[audience].filter(name => text.includes(SECRET[name])),
    ...Object.keys(HOUSEHOLD_SENSITIVE_VALUES).filter(name =>
      text.includes(HOUSEHOLD_SENSITIVE_VALUES[name])
    ),
  ];
}

/** يفحص إجراءً لجمهور واحد ويعيد قائمة الإخفاقات (فارغة = مطابق للعقد). */
async function auditProcedure(
  fixture: Fixture,
  name: string,
  audience: Audience
): Promise<string[]> {
  const failures: string[] = [];
  const who = AUDIENCE_LABEL[audience];
  const entry = READ_CONTRACT[name];
  const rule = entry?.audiences[audience];
  const exempt = NON_APPLICATION_READS[name];
  const inputs = entry ? entry.inputs(fixture) : (exempt?.inputs?.(fixture) ?? [undefined]);
  for (const input of inputs) {
    const label = `${name} (${who}${input === undefined ? "" : `، ${JSON.stringify(input)}`})`;
    const outcome = await call(fixture, audience, name, input);
    if (!outcome.ok && isGateRejection(outcome.error)) {
      if (rule) failures.push(`${label}: رفضته بوابة الصلاحية، والعقد يعدّه مسموحًا لهذا الجمهور`);
      continue;
    }
    const leaks = leakedSecrets(audience, outcome.ok ? outcome.value : outcome.error.message);
    if (leaks.length) failures.push(`${label}: تسربت قيم محرمة: ${leaks.join("، ")}`);
    if (!rule && !exempt) {
      failures.push(
        `${label}: إجراء قراءة يتجاوز فيه ${who} بوابة الصلاحية بلا تصنيف في READ_CONTRACT أو NON_APPLICATION_READS (أضف قائمة سماحه في shared/workflow/projections.ts)`
      );
      continue;
    }
    if (!rule) continue;
    if (!outcome.ok) {
      const refused = rule.refusal
        ? rule.refusal(input, outcome.error)
        : `فشل الاستدعاء (${outcome.error.code ?? "?"}: ${outcome.error.message ?? ""})`;
      if (refused) failures.push(`${label}: ${refused}`);
      continue;
    }
    const violations = projectionViolations(outcome.value, rule.allow);
    if (violations.length)
      failures.push(`${label}: مفاتيح خارج قائمة السماح: ${violations.join("، ")}`);
    const missing = rule.expect?.(outcome.value, fixture, input);
    if (missing) failures.push(`${label}: ${missing}`);
  }
  if (rule && entry.foreign) {
    const input = entry.foreign(fixture);
    const outcome = await call(fixture, audience, name, input);
    if (outcome.ok)
      failures.push(`${name} (${who}): قَبِل طلبًا لا يخصه (IDOR) ${JSON.stringify(input)}`);
    else {
      if (!["FORBIDDEN", "NOT_FOUND"].includes(outcome.error.code ?? ""))
        failures.push(
          `${name} (${who}): رفض الطلب الأجنبي برمز ${outcome.error.code} لا FORBIDDEN أو NOT_FOUND`
        );
      const leaks = leakedSecrets(audience, outcome.error.message);
      if (leaks.length)
        failures.push(
          `${name} (${who}): تسربت قيم في رسالة رفض الطلب الأجنبي: ${leaks.join("، ")}`
        );
    }
  }
  return failures;
}

/** طلب كامل الأسطح بقيم سرّ: مرفقات بأربع حالات (منها مرفق باحث قديم بافتراضي 'applicant')، وأحداث بثلاثة أنواع، وتقييمان، وقرار، وإعادة فتح، ومهلة وطلب استكمال، وحقائق وأدلة ومهام، ومنفعة، وإشعارات. */
async function seedProjectionFixture(db: TestDb, seed: MiniSeed): Promise<Fixture> {
  const { users: u } = seed;
  await db.update(users).set({ name: SECRET.اسم_المتقدم }).where(eq(users.id, u.applicant));
  await db.update(users).set({ name: SECRET.اسم_الباحث }).where(eq(users.id, u.researcher));
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const insertId = (result: unknown) => Number((result as [{ insertId: number }])[0].insertId);
  const appA = insertId(
    await db.insert(supportApplications).values({
      referenceCode: `SUP-PRJ-A-${TAG}`,
      applicantUserId: u.applicant,
      submittedByUserId: u.proxy_applicant,
      proxyCapacity: "relative",
      proxyCapacityNote: SECRET.ملاحظة_صفة,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: SECRET.بيانات_المتقدم, monthlyIncome: 1000 },
      verifiedData: { note: SECRET.بيانات_موثقة },
      state: "ready_for_committee",
      submittedAt: now,
      assignedCaseWorkerId: u.researcher,
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "in_preparation",
    })
  );
  const appB = insertId(
    await db.insert(supportApplications).values({
      referenceCode: `SUP-PRJ-B-${TAG}`,
      applicantUserId: u.otherApplicant,
      supportTypeId: seed.supportTypeId,
      applicantData: { fullName: SECRET.طلب_آخر },
      verifiedData: { note: SECRET.طلب_آخر },
    })
  );

  const deadlineId = insertId(
    await db.insert(applicationDeadlines).values({
      applicationId: appA,
      kind: "completion",
      status: "open",
      startsAt: now,
      dueAt: new Date(now.getTime() + 30 * 86_400_000),
      policySnapshot: { windowDays: 30, reminderDaysBeforeDue: [7, 1] },
      reminder1DueAt: new Date(now.getTime() + 23 * 86_400_000),
      extensionReason: SECRET.سبب_التمديد,
      createdByUserId: u.researcher,
      openKey: `${appA}:completion`,
    })
  );
  const completionRequestId = insertId(
    await db.insert(completionRequests).values({
      applicationId: appA,
      deadlineId,
      source: "researcher",
      items: [
        {
          code: "rent",
          labelAr: "عقد الإيجار",
          howToSubmitAr: "ارفع صورة واضحة من العقد",
          documentType: "rent_contract",
        },
      ],
      applicantInstructions: "أرسل عقد الإيجار الساري",
      internalNote: SECRET.ملاحظة_الاستكمال,
      status: "open",
      requestedByUserId: u.researcher,
    })
  );
  await db.insert(applicationDocuments).values([
    {
      applicationId: appA,
      documentType: "identity",
      originalFilename: `${SECRET.مرفق_المتقدم}.pdf`,
      storageKey: `support-applications/${appA}/${SECRET.مفتاح_مرفق_المتقدم}.pdf`,
      storageUrl: `/files/support-applications/${appA}/${SECRET.مفتاح_مرفق_المتقدم}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 1200,
      uploadedByUserId: u.applicant,
      visibility: "applicant",
    },
    {
      applicationId: appA,
      documentType: "other",
      originalFilename: `${SECRET.مرفق_الموظف}.pdf`,
      storageKey: `support-applications/${appA}/${SECRET.مفتاح_مرفق_الموظف}.pdf`,
      storageUrl: `/files/support-applications/${appA}/${SECRET.مفتاح_مرفق_الموظف}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 900,
      uploadedByUserId: u.researcher,
      visibility: "staff",
    },
    // مرفق رفعه الباحث عبر uploadDocument (casework.verify)، فحمل افتراضي 0017 visibility='applicant' بلا تعبئة.
    {
      applicationId: appA,
      documentType: "other",
      originalFilename: `${SECRET.مرفق_باحث_قديم}.pdf`,
      storageKey: `support-applications/${appA}/${SECRET.مفتاح_مرفق_باحث_قديم}.pdf`,
      storageUrl: `/files/support-applications/${appA}/${SECRET.مفتاح_مرفق_باحث_قديم}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 700,
      uploadedByUserId: u.researcher,
      visibility: "applicant",
      uploadState: "submitted",
    },
    {
      applicationId: appA,
      documentType: "rent_contract",
      originalFilename: `${SECRET.مرفق_مرحلي}.pdf`,
      storageKey: `support-applications/${appA}/${SECRET.مفتاح_مرفق_مرحلي}.pdf`,
      storageUrl: `/files/support-applications/${appA}/${SECRET.مفتاح_مرفق_مرحلي}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 800,
      uploadedByUserId: u.proxy_applicant,
      visibility: "applicant",
      uploadState: "staged",
      completionRequestId,
      completionItemCode: "rent",
    },
  ]);
  const axesAfter = applyAxisPatch(INITIAL_AXES, { request: "submitted" });
  await db.insert(applicationEvents).values([
    {
      applicationId: appA,
      actorUserId: u.proxy_applicant,
      eventType: "submitted",
      toState: "submitted",
      message: SECRET.رسالة_داخلية_لحدث_مرئي,
      metadata: { note: SECRET.بيانات_وصفية },
      transitionKey: "submit",
      actorRole: "proxy_applicant",
      axesBefore: INITIAL_AXES,
      axesAfter,
      visibility: "applicant",
      applicantMessage: "استلمنا طلبك.",
    },
    {
      applicationId: appA,
      actorUserId: u.researcher,
      eventType: "case_fact_recorded",
      message: SECRET.رسالة_حدث_داخلي,
      metadata: { note: SECRET.بيانات_وصفية },
      actorRole: "researcher",
      visibility: "staff",
    },
    // حدث تراه اللجنة بنوعه وتاريخه فقط (COMMITTEE_TIMELINE_EVENT_TYPES)، بلا رسالته ولا بياناته الوصفية.
    {
      applicationId: appA,
      actorUserId: u.researcher,
      eventType: "referred_to_committee",
      message: SECRET.رسالة_الإحالة,
      metadata: { note: SECRET.بيانات_وصفية },
      transitionKey: "refer_to_committee",
      actorRole: "researcher",
      visibility: "staff",
    },
  ]);
  const factorResults = [
    {
      factorId: "monthlyIncome",
      label: "إجمالي الدخل الشهري",
      value: SECRET.قيمة_العامل,
      score: 10,
      maxScore: 20,
      status: "matched",
      explanation: "الدخل ضمن الفئة الثانية",
      effectType: "score",
      effectMessage: "تحتسب الدرجة",
    },
  ];
  await db.insert(applicationEvaluations).values([
    {
      applicationId: appA,
      policyVersionId: seed.policyVersionId,
      dataSnapshot: { fullName: SECRET.لقطة_البيانات },
      factorResults,
      totalScore: "10.00",
      outcome: "eligible",
      explanation: "نتيجة مبدئية",
      isPreliminary: 1,
      calculatedByUserId: u.applicant,
    },
    {
      applicationId: appA,
      policyVersionId: seed.policyVersionId,
      dataSnapshot: { fullName: SECRET.لقطة_البيانات },
      factorResults,
      totalScore: "10.00",
      outcome: "eligible",
      explanation: "نتيجة الدراسة",
      isPreliminary: 0,
      calculatedByUserId: u.researcher,
      dataRevision: 0,
      changeKind: "initial",
    },
  ]);
  const decisionId = insertId(
    await db.insert(applicationDecisions).values({
      applicationId: appA,
      policyVersionId: seed.policyVersionId,
      result: "more_information",
      decisionReason: SECRET.سبب_القرار,
      exceptionReason: SECRET.سبب_الاستثناء,
      voteSnapshot: { note: SECRET.لقطة_الأصوات },
      decidedByUserId: u.committee_chair,
    })
  );
  await db.insert(applicationDecisionReopenings).values({
    applicationId: appA,
    originalDecisionId: decisionId,
    requestReason: SECRET.سبب_إعادة_الفتح,
    status: "closed",
    requestedByUserId: u.approval_authority,
    reopenedByUserId: u.approval_authority,
    closedAt: now,
  });
  const factId = insertId(
    await db.insert(applicationFacts).values({
      applicationId: appA,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "verified",
      value: { amount: SECRET.قيمة_الحقيقة },
      evidenceState: "verified",
      recordedByUserId: u.researcher,
    })
  );
  await db.insert(applicationEvidence).values({
    applicationId: appA,
    factId,
    evidenceType: "كشف حساب",
    title: "كشف الحساب",
    state: "verified",
    reviewerNote: SECRET.ملاحظة_الدليل,
    reviewedByUserId: u.researcher,
    reviewedAt: now,
  });
  await db.insert(caseStudyTasks).values({
    applicationId: appA,
    factId,
    taskType: "follow_up",
    title: "متابعة",
    instructions: "تحقق من الدخل",
    status: "completed",
    resultNote: SECRET.نتيجة_المهمة,
    createdByUserId: u.researcher,
    completedByUserId: u.researcher,
    completedAt: now,
  });
  const ruleId = insertId(
    await db.insert(benefitRules).values({
      policyVersionId: seed.policyVersionId,
      benefitType: "fixed",
      fixedAmount: "500.00",
      capAmount: "900.00",
      formulaSchema: { kind: "fixed" },
      recipientGuidance: SECRET.إرشاد_المستلم,
      recipientType: "landlord",
      createdByUserId: u.policy_officer,
    })
  );
  await db.insert(applicationBenefitProposals).values({
    applicationId: appA,
    policyVersionId: seed.policyVersionId,
    benefitRuleId: ruleId,
    calculatedAmount: "500.00",
    cappedAmount: "500.00",
    proposedAmount: "500.00",
    status: "proposed",
    rationale: SECRET.مبرر_المنفعة,
    disbursementConditions: [SECRET.شرط_الصرف],
    createdByUserId: u.researcher,
  });
  await db.insert(userNotifications).values([
    {
      recipientUserId: u.applicant,
      applicationId: appA,
      title: SECRET.إشعار_المتقدم,
      body: "تحديث على طلبك",
      dedupeKey: `t:${SECRET.مفتاح_الإشعار}:a`,
      kind: "legacy",
      audience: "applicant",
      deadlineId,
    },
    {
      recipientUserId: u.proxy_applicant,
      applicationId: appA,
      title: SECRET.إشعار_المدخل,
      body: "تحديث على طلب أدخلته",
      dedupeKey: `t:${SECRET.مفتاح_الإشعار}:p`,
      kind: "legacy",
      audience: "applicant",
    },
    {
      recipientUserId: u.committee_member,
      applicationId: appA,
      title: SECRET.إشعار_اللجنة,
      body: "طلب جاهز للجنة",
      dedupeKey: `t:${SECRET.مفتاح_الإشعار}:c`,
      kind: "legacy",
      audience: "staff",
    },
  ]);
  // حزمة مجمّدة وجولة مغلقة لـ appA، عضو اللجنة في لقطتها (committee.myRounds وcommittee.package)، وجولة لطلب آخر ليس في لقطتها.
  const evaluationId = Number(
    (
      await db
        .select({ id: applicationEvaluations.id })
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, appA))
    )[1].id
  );
  const committeeId = (
    await db.select({ id: committees.id }).from(committees).where(eq(committees.code, "main"))
  )[0].id;
  // أسرة appA بفردين ببصمتي هوية وصحة فردية، ولقطتها مع التقييم، وبند في الحزمة المجمّدة وبند مزال، وبصمة
  // مطالبة ورابطها مع appB بملاحظة مراجعة، والتزام محتسب. كل قيمة منها تُفحص بالقيمة في كل قراءة للجنة والمتقدم والمدخل.
  const householdId = insertId(
    await db.insert(households).values({ createdByUserId: u.researcher })
  );
  await db.update(supportApplications).set({ householdId }).where(eq(supportApplications.id, appA));
  const headMemberId = insertId(
    await db.insert(householdMembers).values({
      householdId,
      nationalIdHash: HOUSEHOLD_SENSITIVE_VALUES["بصمة هوية الرأس"],
      relation: "head",
      isDependent: 0,
      isChild: 0,
      birthDate: new Date(`${HOUSEHOLD_SENSITIVE_VALUES["تاريخ ميلاد الفرد"]}T00:00:00Z`),
      healthCondition: "disabled",
      effectiveFrom: new Date("2026-01-01"),
      recordedByUserId: u.researcher,
    })
  );
  await db.insert(householdMembers).values({
    householdId,
    nationalIdHash: HOUSEHOLD_SENSITIVE_VALUES["بصمة هوية الفرد"],
    relation: "child",
    isDependent: 1,
    isChild: 1,
    healthCondition: "chronic",
    effectiveFrom: new Date("2026-01-01"),
    recordedByUserId: u.researcher,
  });
  await db.insert(applicationHouseholdSnapshots).values({
    applicationId: appA,
    householdId,
    evaluationId,
    snapshot: {
      version: 1,
      members: [
        {
          memberId: headMemberId,
          relation: "head",
          isDependent: false,
          isChild: false,
          healthCondition: "disabled",
          birthDate: HOUSEHOLD_SENSITIVE_VALUES["تاريخ ميلاد الفرد"],
        },
      ],
    },
    membersCount: 2,
    dependentsCount: 1,
    childrenCount: 1,
    healthTopMemberId: headMemberId,
  });
  const itemId = insertId(
    await db.insert(applicationItems).values({
      applicationId: appA,
      itemType: "renovation",
      description: SECRET.وصف_البند,
      quotedAmount: "11900.00",
      estimatedAmount: "16400.00",
      counterpartyName: "مؤسسة الترميم",
      createdByUserId: u.researcher,
    })
  );
  await db.insert(applicationItems).values({
    applicationId: appA,
    itemType: "appliance",
    description: "بند مزال",
    quotedAmount: "900.00",
    removedAt: now,
    removedByUserId: u.researcher,
    removedReason: SECRET.سبب_إزالة_البند,
    createdByUserId: u.researcher,
  });
  const [frozenItem] = await db
    .select()
    .from(applicationItems)
    .where(eq(applicationItems.id, itemId));
  const itemsSummary = [
    {
      id: itemId,
      itemType: frozenItem.itemType,
      description: frozenItem.description,
      quantity: frozenItem.quantity,
      estimatedAmount: frozenItem.estimatedAmount,
      quotedAmount: frozenItem.quotedAmount,
      provenAmount: frozenItem.provenAmount,
      insuranceCompensation: frozenItem.insuranceCompensation,
      debtBalance: frozenItem.debtBalance,
      debtSettlementAmount: frozenItem.debtSettlementAmount,
      counterpartyName: frozenItem.counterpartyName,
    },
  ];
  await db.insert(claimFingerprints).values({
    applicationId: appA,
    itemId,
    kind: "invoice",
    fingerprintHash: HOUSEHOLD_SENSITIVE_VALUES["بصمة المطالبة"],
    createdByUserId: u.researcher,
  });
  await db.insert(claimFingerprints).values({
    applicationId: appB,
    kind: "quote",
    fingerprintHash: HOUSEHOLD_SENSITIVE_VALUES["بصمة المطالبة"],
    createdByUserId: u.researcher,
  });
  await db.insert(claimLinks).values({
    fingerprintHash: HOUSEHOLD_SENSITIVE_VALUES["بصمة المطالبة"],
    applicationIdA: Math.min(appA, appB),
    applicationIdB: Math.max(appA, appB),
    status: "confirmed_duplicate",
    reviewedByUserId: u.researcher,
    reviewedAt: now,
    note: SECRET.ملاحظة_المطالبة,
  });
  const [proposal] = await db
    .select({ id: applicationBenefitProposals.id })
    .from(applicationBenefitProposals)
    .where(eq(applicationBenefitProposals.applicationId, appA));
  await db.insert(benefitCommitments).values({
    householdId,
    supportTypeId: seed.supportTypeId,
    needKey: "projection",
    applicationId: appA,
    proposalId: proposal.id,
    amount: "500.00",
    status: "pending_approval",
    countedFrom: now,
    countedUntil: new Date(now.getTime() + 365 * 86_400_000),
  });
  const packageFor = async (
    applicationId: number,
    overrides: Partial<typeof deliberationPackages.$inferInsert> = {}
  ) =>
    insertId(
      await db.insert(deliberationPackages).values({
        ...overrides,
        applicationId,
        policyVersionId: seed.policyVersionId,
        evaluationId,
        dataRevision: 0,
        factsSnapshot: [{ key: "monthlyIncome", value: 1000, evidenceState: "verified" }],
        evidenceSummary: [{ id: 1, type: "كشف حساب", state: "verified" }],
        documentSummary: [
          { id: 1, type: "identity", verificationState: "verified", committeeViewable: false },
        ],
        recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
        recommendedByUserId: u.researcher,
        recommendedAmount: "500.00",
        recipientSummary: { type: "applicant" },
        contentHash: "c".repeat(64),
      })
    );
  const roundFor = async (applicationId: number, packageId: number, members: number[]) =>
    insertId(
      await db.insert(deliberationRounds).values({
        applicationId,
        roundNumber: 1,
        committeeId,
        packageId,
        status: "closed",
        votePolicySnapshot: {},
        memberSnapshot: members.map((userId, index) => ({
          userId,
          memberRole: index === 0 ? "chair" : "member",
        })),
        councilSize: members.length,
        presentCount: members.length,
        recusedCount: 0,
        eligibleVoterCount: members.length,
        approveCount: members.length,
        rejectCount: 0,
        abstainCount: 0,
        quorumMet: 1,
        resultCategory: "unanimous",
        outcome: "decision_ready",
        openedByUserId: u.committee_chair,
        openedAt: now,
        closedByUserId: u.committee_chair,
        closedAt: now,
      })
    );
  const roundId = await roundFor(
    appA,
    await packageFor(appA, {
      itemsSummary,
      householdSummary: { membersCount: 2, dependentsCount: 1, childrenCount: 1 },
    }),
    [u.committee_chair, u.committee_member]
  );
  // قرار البند في الجولة (أعمدة القرار): سببه لمدير الجولة وحده في itemDecision، ولا يصل إلى عضو اللجنة ولا إلى المتقدم.
  await db
    .update(applicationItems)
    .set({
      decision: "approved",
      approvedAmount: "11900.00",
      decisionReason: SECRET.سبب_قرار_البند,
      decidedInRoundId: roundId,
      decidedByUserId: u.committee_chair,
      decidedAt: now,
    })
    .where(eq(applicationItems.id, itemId));
  const foreignRoundId = await roundFor(appB, await packageFor(appB), [u.committee_chair]);
  // اعتراض مرفوض على قرار appA، بنص وسبب فصل سرّيين ومراجع وفاصل (appeals.mine يعيده بلا أي منها).
  const appealId = insertId(
    await db.insert(applicationAppeals).values({
      applicationId: appA,
      decisionId,
      type: "rule_application",
      status: "rejected",
      statement: SECRET.نص_الاعتراض,
      filedByUserId: u.applicant,
      filedOnBehalf: 0,
      filedAt: now,
      reviewerUserId: u.approval_authority,
      assignedAt: now,
      resolution: SECRET.سبب_فصل_الاعتراض,
      resolvedByUserId: u.approval_authority,
      resolvedAt: now,
      openKey: null,
    })
  );
  // تصعيد حكم مُجاب على appA رفعه الباحث (casework.escalations لمسؤول السياسة بلا بيانات الطلب ولا هوية الباحث).
  const escalationTaskId = insertId(
    await db.insert(caseStudyTasks).values({
      applicationId: appA,
      taskType: "escalation",
      title: "حكم ملاءمة المسكن",
      instructions: "ما التفسير المعتمد لملاءمة المسكن حين يتعدد السكان؟",
      status: "completed",
      outcome: "done",
      resultNote: "يُقرأ الشرط على السكن الحالي وحده وفق التفسير المعتمد.",
      createdByUserId: u.researcher,
      completedByUserId: u.policy_officer,
      completedAt: now,
      effectKey: effectTaskKeys.escalation("projection.judgment", randomUUID()),
      strength: "mandatory",
      blocksDecision: 1,
    })
  );
  return {
    seed,
    appA,
    appB,
    deadlineId,
    completionRequestId,
    roundId,
    foreignRoundId,
    appealId,
    escalationTaskId,
    itemId,
    householdId,
  };
}

describeWithMysql(
  "كل إجراء قراءة بحساب اللجنة وحده ثم بحساب متقدم لا يعيد مفتاحًا خارج قائمة السماح",
  () => {
    const database = useTestDatabase();
    let fixture: Fixture;
    beforeAll(async () => {
      await database.reset();
      fixture = await seedProjectionFixture(database.db, await database.seed());
    }, 120_000);

    it("التصنيفان لا يتداخلان، وكل إجراء في العقد من نوع query إن وُجد", () => {
      for (const name of Object.keys(NON_APPLICATION_READS))
        expect(READ_CONTRACT[name], name).toBeUndefined();
      for (const name of Object.keys(READ_CONTRACT))
        if (procedures[name]) expect(procedures[name]._def.type, name).toBe("query");
    });

    // صفة الطرف تحدد الإسقاط. المدخل بالنيابة الذي يحمل أيضًا دور باحث أو عضو لجنة (roleSetError يجيزهما) يرى ما أدخله
    // بعرض المتقدم وحده، ولا يبلغه من طوابير الموظفين ولا من ملف دراسة الحالة ولا من مرفقات الموظفين.
    for (const roles of [
      ["proxy_applicant", "researcher"],
      ["proxy_applicant", "committee_member"],
    ] as Role[][]) {
      it(`${roles.join("+")} على طلب أدخله بنفسه يأخذ إسقاط المدخل بالنيابة لا عرض الموظف`, async () => {
        const base = contextFor(fixture, "proxy");
        const ctx = { ...base, user: { ...base.user!, roles } } as TrpcContext;
        const caller = appRouter.createCaller(ctx);
        const failures: string[] = [];
        const leaks = (label: string, value: unknown) => {
          const found = leakedSecrets("proxy", value);
          if (found.length) failures.push(`${label}: تسربت ${found.join("، ")}`);
        };
        const details = await caller.applications.details({ applicationId: fixture.appA });
        failures.push(
          ...projectionViolations(details, ALLOW.applicantDetails).map(path => `details: ${path}`)
        );
        leaks("details", details);
        const timeline = await caller.workflow.timeline({ applicationId: fixture.appA });
        expect(timeline.view).toBe("applicant");
        failures.push(
          ...projectionViolations(timeline, [
            "view",
            ...applicantStatusPaths("applicantStatus"),
            ...applicantEventPaths,
          ]).map(path => `timeline: ${path}`)
        );
        leaks("timeline", timeline);
        const deadlines = await caller.workflow.deadlines({ applicationId: fixture.appA });
        expect(deadlines.view).toBe("applicant");
        leaks("deadlines", deadlines);
        await expect(
          caller.casework.overview({ applicationId: fixture.appA })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(
          caller.benefits.getForApplication({ applicationId: fixture.appA })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        const queue = await caller.applications.reviewQueue();
        expect(queue.items.map(row => row.application.id)).not.toContain(fixture.appA);
        for (const tab of QUEUE_TAB_KEYS) {
          const page = await caller.workflow.queue({ tab }).catch(() => null);
          if (page)
            expect(
              (page.items as Array<{ id: number }>).map(item => item.id),
              tab
            ).not.toContain(fixture.appA);
        }
        const app = {
          applicantUserId: fixture.seed.users.applicant,
          submittedByUserId: fixture.seed.users.proxy_applicant,
          state: "ready_for_committee",
        };
        expect(
          canReadDocument(
            { id: fixture.seed.users.proxy_applicant, roles },
            app,
            {
              visibility: "staff",
              uploadState: "submitted",
              documentType: "other",
              uploadedByUserId: fixture.seed.users.researcher,
            },
            { committeeDocumentVisible: true }
          )
        ).toBe(false);
        expect(failures).toEqual([]);
      }, 60_000);
    }

    // casework.overview بنطاق اللجنة بلا الأحكام والشروط والتصعيد والتفسير المعتمد.
    it("casework.overview بنطاق اللجنة: مفاتيحه إسقاط اللجنة وحده، بلا judgments ولا conditions ولا escalations ولا guidance", async () => {
      const overview = (await appRouter
        .createCaller(contextFor(fixture, "committee"))
        .casework.overview({ applicationId: fixture.appA })) as Record<string, unknown>;
      expect(overview.scope).toBe("committee");
      for (const key of [
        "judgments",
        "conditions",
        "escalations",
        "guidance",
        "legacyCompletionOpen",
      ])
        expect(Object.keys(overview), key).not.toContain(key);
      expect(Object.keys(overview).sort()).toEqual([
        "application",
        "documents",
        "evidence",
        "facts",
        "queueTabs",
        "scope",
        "tasks",
        "verificationAttempts",
      ]);
      expect(overview.tasks).toEqual([]);
      expect(leakedSecrets("committee", overview)).toEqual([]);
    });

    // casework.escalations لمسؤول السياسة بمفاتيح العقد تمامًا، بلا applicationId ولا مرجع الطلب ولا بيانات المتقدم ولا هوية الباحث.
    it("casework.escalations لمسؤول السياسة: مفاتيح البند تمامًا، والتصعيد المزروع بلا بيانات الطلب", async () => {
      const base = contextFor(fixture, "committee");
      const ctx = {
        ...base,
        user: {
          ...base.user!,
          id: fixture.seed.users.policy_officer,
          openId: `projection-policy-${TAG}`,
          roles: ["policy_officer"] as Role[],
        },
      } as TrpcContext;
      const page = await appRouter.createCaller(ctx).casework.escalations({ status: "answered" });
      expect(Object.keys(page).sort()).toEqual(["items", "nextCursor"]);
      // sourceTitle وguidanceSourceTitle (اسم المصدر في النسخة) وversionNumber (رقم النسخة) لعرضها بدل المفتاح الداخلي ومعرّف قاعدة البيانات؛ لا بيانات طلب فيها.
      const ESCALATION_ITEM_KEYS = [
        "taskId",
        "judgmentKey",
        "conditionLabel",
        "sourceKey",
        "guidanceSourceKey",
        "sourceTitle",
        "guidanceSourceTitle",
        "questionAr",
        "supportTypeName",
        "policyVersionId",
        "versionNumber",
        "createdAt",
        "status",
        "answerAr",
        "answeredAt",
      ];
      expect(page.items.length).toBeGreaterThan(0);
      for (const item of page.items)
        expect(Object.keys(item).sort()).toEqual([...ESCALATION_ITEM_KEYS].sort());
      expect(
        projectionViolations(page, [
          "items",
          ...fieldPaths("items[]", ESCALATION_ITEM_KEYS),
          "nextCursor",
        ])
      ).toEqual([]);
      expect(page.items.find(item => item.taskId === fixture.escalationTaskId)).toMatchObject({
        judgmentKey: "projection.judgment",
        status: "answered",
        policyVersionId: fixture.seed.policyVersionId,
      });
      const text = JSON.stringify(page);
      const forbidden: readonly SecretName[] = [
        "بيانات_المتقدم",
        "بيانات_موثقة",
        "ملاحظة_صفة",
        "اسم_المتقدم",
        "اسم_الباحث",
        "قيمة_الحقيقة",
        "طلب_آخر",
        "نص_الاعتراض",
        "سبب_فصل_الاعتراض",
      ];
      expect(forbidden.filter(name => text.includes(SECRET[name]))).toEqual([]);
      expect(text).not.toContain(`SUP-PRJ-A-${TAG}`);
      expect(text).not.toContain("applicationId");
    });

    // قراءات الأسرة والبنود والمطالبات للباحث وحده، والبصمة لا تغادر الخادم ولو للباحث.
    it("casework.household وitems وclaims يرفضها عضو اللجنة والمتقدم والمدخل ببوابة الصلاحية، والباحث يقرؤها بلا بصمة هوية ولا بصمة مطالبة", async () => {
      for (const audience of AUDIENCES)
        for (const name of [
          "casework.household",
          "casework.items",
          "casework.claims",
          "casework.declarationProposals",
        ]) {
          const outcome = await call(fixture, audience, name, { applicationId: fixture.appA });
          expect(
            outcome.ok ? "قُبل" : isGateRejection(outcome.error) ? "بوابة" : outcome.error.code,
            `${name} (${AUDIENCE_LABEL[audience]})`
          ).toBe("بوابة");
        }
      const base = contextFor(fixture, "committee");
      const staff = appRouter.createCaller({
        ...base,
        user: {
          ...base.user!,
          id: fixture.seed.users.researcher,
          openId: `projection-researcher-${TAG}`,
          roles: ["researcher"] as Role[],
        },
      } as TrpcContext);
      const household = await staff.casework.household({ applicationId: fixture.appA });
      const items = await staff.casework.items({ applicationId: fixture.appA });
      const claims = await staff.casework.claims({ applicationId: fixture.appA });
      expect(household.householdId).toBe(fixture.householdId);
      expect(household.members.map(item => item.hasNationalId)).toEqual([true, true]);
      // صحة الفرد للباحث (القاعدة 7)، والبصمتان لا تظهران بالقيمة ولا بالمفتاح.
      expect(household.members.map(item => item.healthCondition).sort()).toEqual([
        "chronic",
        "disabled",
      ]);
      expect(items.items.map(item => item.id)).toEqual([fixture.itemId]);
      expect(claims.links).toHaveLength(1);
      const text = JSON.stringify({ household, items, claims });
      for (const name of ["بصمة هوية الرأس", "بصمة هوية الفرد", "بصمة المطالبة"])
        expect(text, name).not.toContain(HOUSEHOLD_SENSITIVE_VALUES[name]);
      for (const path of [...keyPaths(household), ...keyPaths(claims)])
        expect(path).not.toMatch(/nationalIdHash|fingerprintHash|hashKeyVersion/);
    });

    // مدير الجولة يقرأ مع الحزمة حال قرار البنود بقائمة سماحها، وسبب قرار البند يصله هو وحده، وبلا قيم الأسرة والمطالبة.
    it("committee.package لرئيس الجولة يعيد itemDecision بقائمة سماحه، وعضو اللجنة لا يأخذه، ولا تسرب بالقيمة", async () => {
      const committeeId = (
        await database.db
          .select({ id: committees.id })
          .from(committees)
          .where(eq(committees.code, "main"))
      )[0].id;
      const since = new Date(Date.now() - 86_400_000);
      await database.db.insert(committeeMemberships).values({
        committeeId,
        userId: fixture.seed.users.committee_chair,
        memberRole: "chair",
        effectiveFrom: since,
        grantedByUserId: fixture.seed.users.authority2,
        grantedAt: since,
        activeKey: `${committeeId}:${fixture.seed.users.committee_chair}`,
      });
      const base = contextFor(fixture, "committee");
      const chairView = (await appRouter
        .createCaller({
          ...base,
          user: {
            ...base.user!,
            id: fixture.seed.users.committee_chair,
            openId: `projection-chair-${TAG}`,
            roles: ["committee_chair"] as Role[],
          },
        } as TrpcContext)
        .committee.package({ roundId: fixture.roundId })) as Record<string, unknown> & {
        itemDecision?: { decisions: Array<{ itemId: number; decisionReason: string | null }> };
      };
      expect(projectionViolations(chairView, ALLOW.committeePackage)).toEqual([]);
      expect(chairView.itemDecision?.decisions).toEqual([
        expect.objectContaining({ itemId: fixture.itemId, decisionReason: SECRET.سبب_قرار_البند }),
      ]);
      const chairText = JSON.stringify(chairView);
      const chairForbidden = FORBIDDEN.committee.filter(name => name !== "سبب_قرار_البند");
      expect([
        ...chairForbidden.filter(name => chairText.includes(SECRET[name])),
        ...Object.keys(HOUSEHOLD_SENSITIVE_VALUES).filter(name =>
          chairText.includes(HOUSEHOLD_SENSITIVE_VALUES[name])
        ),
      ]).toEqual([]);
      const memberView = (await appRouter
        .createCaller(contextFor(fixture, "committee"))
        .committee.package({ roundId: fixture.roundId })) as Record<string, unknown>;
      expect(Object.keys(memberView)).not.toContain("itemDecision");
      expect(leakedSecrets("committee", memberView)).toEqual([]);
    });

    for (const name of pendingContract) {
      if (GATE)
        it(`${name}: إجراء قراءة في العقد غير موجود في appRouter`, () => {
          throw new Error(`البوابة الصارمة تشترط وجود ${name}`);
        });
      else it.todo(`${name}: لم يُنفَّذ بعد؛ يُفحص إسقاطه تلقائيًا فور إضافته إلى appRouter`);
    }

    for (const name of queryNames) {
      it(`${name}: ${AUDIENCES.map(audience => AUDIENCE_LABEL[audience]).join(" ثم ")}`, async () => {
        const failures: string[] = [];
        for (const audience of AUDIENCES)
          failures.push(...(await auditProcedure(fixture, name, audience)));
        expect(failures).toEqual([]);
      }, 60_000);
    }
  }
);
