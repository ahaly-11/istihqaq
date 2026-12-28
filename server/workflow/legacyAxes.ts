/**
 * قراءة حقائق الترحيل من القاعدة وتطبيق الربط الواحد mapLegacyApplicationToAxes.
 * مشترك: يستعمله سكربت scripts/ops/axes.ts (--report و--verify) واختبارات الترحيل على MySQL حقيقية
 * (server/test/migration0017.integration.test.ts وما بعدها). قراءة فقط: لا مزامنة ولا كتابة في أعمدة الطلب،
 * فالمنفّذ وحده يكتب state.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import {
  applicationBenefitProposals,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDeadlines,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  benefitProposalApprovals,
  benefitRules,
  completionRequests,
  supportApplications,
} from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import { axesFromRow, AXIS_KEYS, type Axes } from "@shared/workflow/axes";
import {
  axisInvariantViolations,
  type InvariantFacts,
  type InvariantViolation,
} from "@shared/workflow/axisInvariants";
import {
  legacyApprovalsRequiredFor,
  deriveLegacyState,
  mapLegacyApplicationToAxes,
  type DecisionResult,
  type EvaluationOutcome,
  type LegacyApplicationFacts,
  type LegacyAxesMapping,
  type PreMigrationApplicationState,
  type ProposalForGrant,
} from "@shared/workflow/legacyState";

/**
 * أعمدة الطلب التي يقرؤها التقرير والتحقق، صريحة لا select() كاملًا: أداة --report تعمل من الصورة الجديدة على نسخة القاعدة قبل
 * الترقية، فلو قرأت كل أعمدة المخطط لفشلت بأعمدة هجرات لاحقة لم تُطبَّق بعد (مثل 0019: versionReferenceDate).
 */
const CURRENT_AXES_COLUMNS = {
  id: supportApplications.id,
  state: supportApplications.state,
  stateVersion: supportApplications.stateVersion,
  assignedCaseWorkerId: supportApplications.assignedCaseWorkerId,
  currentDecisionId: supportApplications.currentDecisionId,
  stopReasonCode: supportApplications.stopReasonCode,
  completedAt: supportApplications.completedAt,
  awaitingRole: supportApplications.awaitingRole,
  awaitingUserId: supportApplications.awaitingUserId,
  requestStatus: supportApplications.requestStatus,
  verificationStatus: supportApplications.verificationStatus,
  eligibilityStatus: supportApplications.eligibilityStatus,
  deliberationStatus: supportApplications.deliberationStatus,
  grantStatus: supportApplications.grantStatus,
  fundingStatus: supportApplications.fundingStatus,
  paymentStatus: supportApplications.paymentStatus,
  appealStatus: supportApplications.appealStatus,
};
export type LoadedApplicationRow = Pick<
  typeof supportApplications.$inferSelect,
  keyof typeof CURRENT_AXES_COLUMNS
>;
export type LegacyFactsById = Map<number, { applicationId: number; facts: LegacyApplicationFacts }>;
export type CurrentAxesById = Map<
  number,
  {
    row: LoadedApplicationRow;
    invariantFacts: InvariantFacts;
    currentDecisionResult: DecisionResult | null;
  }
>;
type LoadOptions = {
  applicationIds?: readonly number[];
  preMigrationStates?: ReadonlyMap<number, PreMigrationApplicationState>;
};

const groupBy = <T, K>(items: readonly T[], key: (item: T) => K) => {
  const map = new Map<K, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
};
const countBy = (rows: ReadonlyArray<{ applicationId: number }>) => {
  const map = new Map<number, number>();
  for (const row of rows) map.set(row.applicationId, (map.get(row.applicationId) ?? 0) + 1);
  return map;
};
const filterFor = (ids: number[] | null) => (column: AnyMySqlColumn) =>
  ids ? inArray(column, ids) : sql`1 = 1`;

/**
 * حقائق الربط لكل طلب من أعمدة الإصدار السابق وحدها، فيصلح على قاعدة قبل 0017 (--report من الصورة الجديدة بـ RUN_MIGRATIONS=false)
 * وبعدها. preMigrationStates اختياري: الحالة قبل 0017 لصفوف أعادت 0017 كتابة state لها (exception_review وcommittee_voting).
 */
export async function loadLegacyApplicationFacts(
  db: DbOrTx,
  options: LoadOptions = {}
): Promise<LegacyFactsById> {
  const ids = options.applicationIds ? [...options.applicationIds] : null;
  if (ids && ids.length === 0) return new Map();
  const forApps = filterFor(ids);
  const [
    apps,
    evaluations,
    decisions,
    reopenings,
    submittedEvents,
    documents,
    proposals,
    approvals,
    rules,
  ] = await Promise.all([
    db
      .select({
        id: supportApplications.id,
        state: supportApplications.state,
        assignedCaseWorkerId: supportApplications.assignedCaseWorkerId,
      })
      .from(supportApplications)
      .where(forApps(supportApplications.id)),
    db
      .select({
        id: applicationEvaluations.id,
        applicationId: applicationEvaluations.applicationId,
        outcome: applicationEvaluations.outcome,
        createdAt: applicationEvaluations.createdAt,
      })
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.isPreliminary, 0),
          forApps(applicationEvaluations.applicationId)
        )
      ),
    db
      .select({
        id: applicationDecisions.id,
        applicationId: applicationDecisions.applicationId,
        result: applicationDecisions.result,
      })
      .from(applicationDecisions)
      .where(forApps(applicationDecisions.applicationId)),
    db
      .select({ applicationId: applicationDecisionReopenings.applicationId })
      .from(applicationDecisionReopenings)
      .where(
        and(
          eq(applicationDecisionReopenings.status, "open"),
          forApps(applicationDecisionReopenings.applicationId)
        )
      ),
    db
      .select({ applicationId: applicationEvents.applicationId })
      .from(applicationEvents)
      .where(
        and(eq(applicationEvents.eventType, "submitted"), forApps(applicationEvents.applicationId))
      ),
    db
      .select({ applicationId: applicationDocuments.applicationId })
      .from(applicationDocuments)
      .where(forApps(applicationDocuments.applicationId)),
    db
      .select({
        id: applicationBenefitProposals.id,
        applicationId: applicationBenefitProposals.applicationId,
        status: applicationBenefitProposals.status,
        benefitRuleId: applicationBenefitProposals.benefitRuleId,
      })
      .from(applicationBenefitProposals)
      .where(forApps(applicationBenefitProposals.applicationId)),
    db.select({ proposalId: benefitProposalApprovals.proposalId }).from(benefitProposalApprovals),
    db
      .select({ id: benefitRules.id, dualApprovalRequired: benefitRules.dualApprovalRequired })
      .from(benefitRules),
  ]);
  const evaluationsByApp = groupBy(evaluations, item => item.applicationId);
  const decisionsByApp = groupBy(decisions, item => item.applicationId);
  const proposalsByApp = groupBy(proposals, item => item.applicationId);
  const approvalCount = new Map<number, number>();
  for (const approval of approvals)
    approvalCount.set(approval.proposalId, (approvalCount.get(approval.proposalId) ?? 0) + 1);
  const ruleDual = new Map(rules.map(rule => [rule.id, rule.dualApprovalRequired]));
  const reopened = new Set(reopenings.map(item => item.applicationId));
  const withSubmission = new Set([
    ...submittedEvents.map(item => item.applicationId),
    ...documents.map(item => item.applicationId),
  ]);

  const result: LegacyFactsById = new Map();
  for (const row of apps) {
    const appEvaluations = [...(evaluationsByApp.get(row.id) ?? [])].sort((a, b) => a.id - b.id);
    const appDecisions = [...(decisionsByApp.get(row.id) ?? [])].sort((a, b) => a.id - b.id);
    const latestFinal =
      [...appDecisions].reverse().find(item => item.result !== "more_information") ?? null;
    const earliest = appEvaluations.reduce<Date | null>(
      (min, item) => (!min || item.createdAt < min ? item.createdAt : min),
      null
    );
    const facts: LegacyApplicationFacts = {
      state: options.preMigrationStates?.get(row.id) ?? (row.state as PreMigrationApplicationState),
      assignedCaseWorkerId: row.assignedCaseWorkerId,
      latestFinalEvaluationOutcome:
        (appEvaluations.at(-1)?.outcome as EvaluationOutcome | undefined) ?? null,
      earliestFinalEvaluationAt: earliest,
      latestDecisionResult: (appDecisions.at(-1)?.result as DecisionResult | undefined) ?? null,
      latestFinalDecision: latestFinal
        ? { id: latestFinal.id, result: latestFinal.result as DecisionResult }
        : null,
      hasOpenReopening: reopened.has(row.id),
      draftHasSubmission: withSubmission.has(row.id),
      proposals: (proposalsByApp.get(row.id) ?? []).map((proposal): ProposalForGrant => ({
        status: proposal.status as ProposalForGrant["status"],
        approvalCount: approvalCount.get(proposal.id) ?? 0,
        approvalsRequired: legacyApprovalsRequiredFor(
          proposal.benefitRuleId === null ? null : (ruleDual.get(proposal.benefitRuleId) ?? null)
        ),
      })),
    };
    result.set(row.id, { applicationId: row.id, facts });
  }
  return result;
}

/** الأعمدة الحالية (بعد 0017) وحقائق الثوابت لكل طلب: نتيجة القرار الحالي، وطلبات الاستكمال والمهل المفتوحة. */
export async function loadCurrentAxes(
  db: DbOrTx,
  options: { applicationIds?: readonly number[] } = {}
): Promise<CurrentAxesById> {
  const ids = options.applicationIds ? [...options.applicationIds] : null;
  if (ids && ids.length === 0) return new Map();
  const forApps = filterFor(ids);
  const [apps, decisions, openRequests, openDeadlines] = await Promise.all([
    db
      .select(CURRENT_AXES_COLUMNS)
      .from(supportApplications)
      .where(forApps(supportApplications.id)),
    db
      .select({ id: applicationDecisions.id, result: applicationDecisions.result })
      .from(applicationDecisions)
      .where(forApps(applicationDecisions.applicationId)),
    db
      .select({ applicationId: completionRequests.applicationId })
      .from(completionRequests)
      .where(and(eq(completionRequests.status, "open"), forApps(completionRequests.applicationId))),
    db
      .select({ applicationId: applicationDeadlines.applicationId })
      .from(applicationDeadlines)
      .where(
        and(
          eq(applicationDeadlines.status, "open"),
          eq(applicationDeadlines.kind, "completion"),
          forApps(applicationDeadlines.applicationId)
        )
      ),
  ]);
  const decisionResult = new Map(decisions.map(item => [item.id, item.result as DecisionResult]));
  const openRequestCount = countBy(openRequests);
  const openDeadlineCount = countBy(openDeadlines);
  const result: CurrentAxesById = new Map();
  for (const row of apps) {
    const currentDecisionResult =
      row.currentDecisionId === null ? null : (decisionResult.get(row.currentDecisionId) ?? null);
    result.set(row.id, {
      row,
      currentDecisionResult,
      invariantFacts: {
        currentDecisionId: row.currentDecisionId,
        currentDecisionResult,
        openCompletionRequestCount: openRequestCount.get(row.id) ?? 0,
        openCompletionDeadlineCount: openDeadlineCount.get(row.id) ?? 0,
        stopReasonCode: row.stopReasonCode,
      },
    });
  }
  return result;
}

/** الربط في الذاكرة لكل صف (لتقرير --report قبل الهجرة). */
export async function computeLegacyMappings(
  db: DbOrTx,
  options: LoadOptions = {}
): Promise<Map<number, LegacyAxesMapping>> {
  const loaded = await loadLegacyApplicationFacts(db, options);
  return new Map(
    Array.from(
      loaded.values(),
      item => [item.applicationId, mapLegacyApplicationToAxes(item.facts)] as const
    )
  );
}

export type LegacyAxesVerification = {
  checked: number;
  /** صفوف تختلف أعمدتها الفعلية عن الربط المحسوب (stateVersion = 0 فقط). */
  mappingMismatches: Array<{ applicationId: number; fields: string[] }>;
  /** صفوف deriveLegacyState(axes) فيها لا يساوي state. */
  legacyStateMismatches: Array<{ applicationId: number; state: string; derived: string }>;
  invariantViolations: Array<{ applicationId: number; violations: InvariantViolation[] }>;
  /** عدد الصفوف لكل تركيبة (حالة قديمة ← محاور)، لتقرير --report. */
  combinations: Map<string, number>;
};

const sameDate = (left: Date | null, right: Date | null) =>
  (left?.getTime() ?? null) === (right?.getTime() ?? null);

/** فحص ما بعد الهجرة: الشرط صفر في القوائم الثلاث. */
export async function verifyLegacyAxes(
  db: DbOrTx,
  options: LoadOptions = {}
): Promise<LegacyAxesVerification> {
  const [legacy, current] = await Promise.all([
    loadLegacyApplicationFacts(db, options),
    loadCurrentAxes(db, { applicationIds: options.applicationIds }),
  ]);
  const verification: LegacyAxesVerification = {
    checked: 0,
    mappingMismatches: [],
    legacyStateMismatches: [],
    invariantViolations: [],
    combinations: new Map(),
  };
  for (const [applicationId, { row, invariantFacts, currentDecisionResult }] of Array.from(
    current.entries()
  )) {
    verification.checked += 1;
    const axes: Axes = axesFromRow(row);
    const derived = deriveLegacyState(axes, currentDecisionResult);
    if (derived !== row.state)
      verification.legacyStateMismatches.push({ applicationId, state: row.state, derived });
    const violations = axisInvariantViolations(axes, invariantFacts);
    if (violations.length) verification.invariantViolations.push({ applicationId, violations });
    const facts = legacy.get(applicationId)?.facts;
    const comboKey = `${facts?.state ?? row.state} → ${AXIS_KEYS.map(axis => axes[axis]).join("/")}`;
    verification.combinations.set(comboKey, (verification.combinations.get(comboKey) ?? 0) + 1);
    if (row.stateVersion !== 0 || !facts) continue;
    // صف committee_voting أعادت 0017 كتابة state له إلى under_review؛ بلا preMigrationStates يُقبل ربطه بأي من الحالتين.
    const candidates: PreMigrationApplicationState[] =
      facts.state === "under_review" && !options.preMigrationStates?.has(applicationId)
        ? ["under_review", "committee_voting"]
        : [facts.state];
    const mismatchFor = (expected: LegacyAxesMapping) => [
      ...AXIS_KEYS.filter(axis => expected.axes[axis] !== axes[axis]).map(axis => `axis:${axis}`),
      ...(expected.state !== row.state ? ["state"] : []),
      ...(expected.currentDecisionId !== row.currentDecisionId ? ["currentDecisionId"] : []),
      ...(expected.stopReasonCode !== row.stopReasonCode ? ["stopReasonCode"] : []),
      ...(!sameDate(expected.completedAt, row.completedAt) ? ["completedAt"] : []),
      ...(expected.awaiting.role !== row.awaitingRole ? ["awaitingRole"] : []),
      ...(expected.awaiting.userId !== row.awaitingUserId ? ["awaitingUserId"] : []),
    ];
    const attempts = candidates.map(state =>
      mismatchFor(mapLegacyApplicationToAxes({ ...facts, state }))
    );
    if (attempts.every(fields => fields.length))
      verification.mappingMismatches.push({ applicationId, fields: attempts[0] });
  }
  return verification;
}
