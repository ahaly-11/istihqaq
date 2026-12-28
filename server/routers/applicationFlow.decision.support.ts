/**
 * دعم اختبارات القرار والمنفعة على MySQL حقيقية. لا يستورده أي ملف إنتاج.
 * الإحالة (T13) وفتح الجولة وإغلاقها (T14 وT16) تُكتب في مسارات موازية، فيبني هذا الملف حالة «بانتظار القرار» مباشرة في الجداول
 * بالشكل الذي تتركه تلك البطاقات: حزمة مجمّدة على dataRevision الحالي، وجولة مغلقة بنتيجة، ومحور المداولة awaiting_decision.
 * ثم يمر القرار نفسه (T20 وT20b وT21) والمنفعة (T23 إلى T26) وإعادة الفتح (T22) بالمنفّذ الحقيقي.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  applicationDocuments,
  applicationEvaluations,
  authorityDelegations,
  benefitRules,
  committeeMemberships,
  committees,
  committeeVotes,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  households,
  institutionalDecisions,
  supportApplications,
} from "../../drizzle/schema";
import { axesFromRow } from "@shared/workflow/axes";
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import { deriveLegacyState } from "@shared/workflow/legacyState";
import {
  DEFAULT_VOTE_POLICY,
  roundOutcomeFor,
  VOTE_SCORE_MAPPING,
  type VotePolicy,
} from "@shared/workflow/votePolicy";
import type { MiniSeed, TestDb } from "../test/db";
import { COMPLETE_DATA, STUDY_NOTE, actors } from "./applicationFlow.contexts.support";

export const APPLICANT_REASON = "لم تستوفِ الحالة شروط البرنامج بحسب تقييم اللجنة المعتمد.";
export const APPROVAL_REASON = "استوفت الحالة شروط البرنامج بحسب تقييم اللجنة وتصويتها.";

export function decisionFixture(db: () => TestDb, seedOf: () => MiniSeed) {
  const appRow = async (id: number) =>
    (await db().select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const mainCommitteeId = async () =>
    (
      await db().select({ id: committees.id }).from(committees).where(eq(committees.code, "main"))
    )[0]!.id;

  /** عضوية سارية في اللجنة الرئيسة، بمانح غير صاحبها (القاعدة 10). */
  const grantMembership = async (
    userId: number,
    memberRole: "member" | "chair" = "chair",
    effectiveFrom = new Date(Date.now() - 86_400_000)
  ) => {
    const committeeId = await mainCommitteeId();
    await db()
      .insert(committeeMemberships)
      .values({
        committeeId,
        userId,
        memberRole,
        effectiveFrom,
        grantedByUserId: seedOf().users.authority2,
        grantedAt: effectiveFrom,
        activeKey: `${committeeId}:${userId}`,
      });
  };

  /** تقديم ثم تحقق (T01 وT02 ثم T04 وT11) بالمنفّذ الحقيقي: التحقق مكتمل والمداولة غير مطلوبة. */
  const submitVerified = async (data: Record<string, unknown> = COMPLETE_DATA) => {
    const as = actors(seedOf());
    const { applicationId } = await as.applicant.submit({
      supportTypeId: seedOf().supportTypeId,
      applicantData: data,
      documents: [
        {
          documentType: "identity",
          filename: "identity.pdf",
          mimeType: "application/pdf",
          base64: "data:application/pdf;base64,JVBERi0xLjQKJcTl8uXr",
        },
      ],
      idempotencyKey: randomUUID(),
    });
    const documents = await db()
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, applicationId));
    // عامل المراجعة (الحالة الصحية) لا يحمله مدخل المتقدم بعد تطبيع المدخلات؛ يضعه الباحث في بيانات الطلب قبل التحقق، فتبقى حالة الاختبار «تحقق مكتمل» كما كانت.
    const reviewOnly = Object.fromEntries(
      Object.entries(data).filter(([name]) => name === "healthStatus")
    );
    if (Object.keys(reviewOnly).length)
      await db()
        .update(supportApplications)
        .set({
          applicantData: {
            ...((await appRow(applicationId)).applicantData as Record<string, unknown>),
            ...reviewOnly,
          },
        })
        .where(eq(supportApplications.id, applicationId));
    await as.researcher.verify({
      applicationId,
      verifiedData: data,
      note: STUDY_NOTE,
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: randomUUID(),
    });
    return applicationId;
  };

  /**
   * ما تتركه T13 ثم T14 ثم T16 (أو T17): حزمة على dataRevision الحالي بتقييم التحقق، وجولة مغلقة بالفئة المطلوبة ونتيجتها من roundOutcomeFor،
   * وأصوات «أوافق» من voters (لا تُعرض قيمها في أي مخرج)، ومحور المداولة بحسب النتيجة.
   */
  const closedRound = async (
    id: number,
    options: {
      category?: RoundResultCategory;
      scoreMapped?: boolean;
      policy?: Partial<VotePolicy>;
      recommendedAmount?: string | null;
      tableAmount?: string | null;
      voters?: number[];
      chair?: number;
    } = {}
  ) => {
    const seed = seedOf();
    const app = await appRow(id);
    const [evaluation] = await db()
      .select()
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, id),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      )
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    const committeeId = await mainCommitteeId();
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    await db()
      .update(deliberationPackages)
      .set({ supersededAt: now, supersededReason: "test_rereferral" })
      .where(
        and(
          eq(deliberationPackages.applicationId, id),
          sql`${deliberationPackages.supersededAt} IS NULL`
        )
      );
    const createdPackage = await db()
      .insert(deliberationPackages)
      .values({
        applicationId: id,
        policyVersionId: app.selectedPolicyVersionId!,
        evaluationId: evaluation.id,
        dataRevision: app.dataRevision,
        factsSnapshot: [],
        evidenceSummary: [],
        documentSummary: [],
        recommendationText: "توصية الباحث بعرض الحالة على اللجنة بعد اكتمال التحقق.",
        recommendedByUserId: seed.users.researcher,
        recommendedAmount: options.recommendedAmount ?? null,
        tableAmount: options.tableAmount ?? null,
        recipientSummary: { type: "applicant" },
        contentHash: "0".repeat(64),
        createdAt: now,
      });
    const packageId = Number(createdPackage[0].insertId);
    const category = options.category ?? "unanimous";
    const rule = roundOutcomeFor(category);
    const policy: VotePolicy = {
      ...DEFAULT_VOTE_POLICY,
      ...(options.scoreMapped ? { scoreMapping: VOTE_SCORE_MAPPING } : {}),
      ...options.policy,
    };
    const chair = options.chair ?? seed.users.committee_chair;
    const voters = options.voters ?? [seed.users.committee_member];
    const previous = await db()
      .select({ id: deliberationRounds.id })
      .from(deliberationRounds)
      .where(eq(deliberationRounds.applicationId, id));
    const createdRound = await db()
      .insert(deliberationRounds)
      .values({
        applicationId: id,
        roundNumber: previous.length + 1,
        committeeId,
        packageId,
        status: "closed",
        openKey: null,
        votePolicySnapshot: policy,
        memberSnapshot: [
          { userId: chair, memberRole: "chair" },
          ...voters.map(userId => ({ userId, memberRole: "member" as const })),
        ],
        councilSize: voters.length + 1,
        presentCount: voters.length + 1,
        recusedCount: 0,
        eligibleVoterCount: voters.length + 1,
        approveCount: voters.length,
        rejectCount: 0,
        abstainCount: 0,
        quorumMet: 1,
        resultCategory: category,
        castingVoteUsed: 0,
        outcome: rule.outcome,
        openedByUserId: chair,
        openedAt: now,
        closedByUserId: chair,
        closedAt: now,
      });
    const roundId = Number(createdRound[0].insertId);
    for (const voterUserId of voters)
      await db()
        .insert(committeeVotes)
        .values({
          roundId,
          packageId,
          voterUserId,
          value: "approve",
          castAt: now,
          activeKey: `${roundId}:${voterUserId}:0`,
        });
    const axes = { ...axesFromRow(app), deliberation: rule.deliberation };
    await db()
      .update(supportApplications)
      .set({
        deliberationStatus: rule.deliberation,
        state: deriveLegacyState(axes, null),
        stateVersion: sql`${supportApplications.stateVersion} + 1`,
      })
      .where(eq(supportApplications.id, id));
    return { packageId, roundId };
  };

  /**
   * قاعدة منفعة لنسخة البذرة (منشورة: تُدرج مباشرة لأن upsertRule للمسودات وحدها). بلا سقف افتراضيًا: فحص «الأسرة والسقف» مفعّل
   * والسقف بلا أسرة يرفضه household_linked بـ cap_scope_unresolved، فأي اختبار يضع سقفًا يربط الطلب بأسرة (household أدناه).
   */
  const benefitRule = async (values: Partial<typeof benefitRules.$inferInsert> = {}) => {
    await db()
      .insert(benefitRules)
      .values({
        policyVersionId: seedOf().policyVersionId,
        benefitType: "fixed",
        fixedAmount: "1000.00",
        capAmount: null,
        formulaSchema: { kind: "fixed" },
        recipientType: "applicant",
        recipientVerificationRequired: 1,
        dualApprovalRequired: 1,
        ...values,
      });
  };

  /** أسرة للطلب كما تتركها --households أو casework.linkHousehold: صف households وsupport_applications.householdId. لاختبارات السقف المجمّع. */
  const household = async (applicationId: number) => {
    const householdId = Number(
      (await db().insert(households).values({ createdByUserId: seedOf().users.researcher }))[0]
        .insertId
    );
    await db()
      .update(supportApplications)
      .set({ householdId })
      .where(eq(supportApplications.id, applicationId));
    return householdId;
  };

  /** تفويض exception_approval مدرج مباشرة (المنح عبر الإجراء في governance.delegations.integration.test.ts). */
  const delegation = async (
    delegateUserId: number,
    values: Partial<typeof authorityDelegations.$inferInsert> = {}
  ) => {
    const created = await db()
      .insert(authorityDelegations)
      .values({
        delegateUserId,
        scope: "exception_approval",
        effectiveFrom: new Date(Date.now() - 86_400_000),
        documentReference: "قرار تفويض رقم 1/1448",
        grantedByUserId: seedOf().users.authority2,
        grantedAt: new Date(),
        ...values,
      });
    return Number(created[0].insertId);
  };

  /** إعداد سير العمل لنسخة البذرة (بوابة العرض وسياسة التصويت). */
  const workflowSchema = async (schema: Record<string, unknown>) => {
    await db()
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: schema })
      .where(eq(criteriaPolicyVersions.id, seedOf().policyVersionId));
  };

  return {
    appRow,
    mainCommitteeId,
    grantMembership,
    submitVerified,
    closedRound,
    benefitRule,
    household,
    delegation,
    workflowSchema,
  };
}

/** حالة بنود المبلغ والإيجار في البذور قبل بانتظار التأكيد، والبقية مفتوحة، وكلها حاجبة. */
export const REGISTER_BEFORE_RESOLUTION = {
  "nafaqa-minimum-amount": "pending_confirmation",
  "nafaqa-multiplier": "open",
  "rent-presentation-gate": "open",
  "rent-cap": "open",
  "rent-half-order": "open",
} as const;
export type ResolvedDefaultCode = keyof typeof REGISTER_BEFORE_RESOLUTION;

/**
 * مثبّت السجل في قاعدة الاختبار وحدها: يعيد البنود إلى حالتها قبل الحسم (البذور اليوم محسومة)، لتبقى آلية الختم والحجب
 * والإفراج والحسم مختبرة على نسخة بلا حد أدنى (سلوك المعلّق) كما يعمل السجل لأي رمز غير محسوم. لا مسار في المنصة يعيد بندًا محسومًا
 * إلى الحجب (decisionRegister.setBlocking يرفضه)، فالمثبّت كتابة مباشرة كمثبّت الحسم في الاختبارات.
 */
export async function registerBeforeResolution(db: TestDb, ...codes: ResolvedDefaultCode[]) {
  for (const code of codes) {
    await db
      .update(institutionalDecisions)
      .set({
        status: REGISTER_BEFORE_RESOLUTION[code],
        blocksAutomation: 1,
        resolvedValue: null,
        approvedByUserId: null,
        approvedAt: null,
        effectiveFrom: null,
      })
      .where(eq(institutionalDecisions.code, code));
  }
}
