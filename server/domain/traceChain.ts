/**
 * سلسلة التتبع لطلب. قراءة فقط: لا يكتب هذا الملف شيئًا، وصف سجل الوصول يكتبه الإجراء.
 *
 * السلسلة قائمة واحدة مرتبة حتميًا على ثلاثة أجزاء:
 *   1. رأس النسخة المثبتة للطلب: لكل صف policy_sources بـ id تصاعديًا حلقة source ثم interpretation (التفسير المؤسسي للصف نفسه)، ثم policy_version.
 *   2. حقائق الطلب ثم أدلته، كلٌّ بـ (at، id).
 *   3. دورة لكل قرار بـ (decidedAt، id): evaluation ← package ← round ← vote ← decision ← item_decision ← proposal ← approval ← commitment.
 * ثم suspension وappeal وsod_exception في موضعها الزمني: بعد آخر حلقة في القائمة تاريخها أقدم منها أو مساوٍ.
 * prevRef = الحلقة السابقة مباشرة في القائمة (لا الأب الدلالي). والفجوات للثوابت المسماة الأربعة وحدها.
 * لا تُقرأ قيمة حقيقة ولا applicantData ولا verifiedData ولا nationalIdHash ولا صحة فرد ولا fingerprintHash ولا رابط تخزين.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  applicationAppeals,
  applicationBenefitProposals,
  applicationDecisions,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  applicationHouseholdSnapshots,
  benefitCommitments,
  benefitProposalApprovals,
  benefitRules,
  committeeVotes,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationRounds,
  grantSuspensions,
  policySources,
  supportApplications,
  systemAuditEvents,
} from "../../drizzle/schema";
import {
  APPEAL_STATUS_LABELS_AR,
  APPEAL_TYPE_LABELS_AR,
  BENEFIT_PROPOSAL_STATUS_LABELS_AR,
  COMMITMENT_STATUS_LABELS_AR,
  DECISION_BASIS_LABELS_AR,
  DECISION_RESULT_LABELS_AR,
  GRANT_SUSPENSION_REASON_LABELS_AR,
  ROUND_STATUS_LABELS_AR,
} from "@shared/presentationLabels";
import type { DbOrTx } from "../db";
import { grantFor, proposalDecisionCodes } from "./benefitApproval";
import { isSodExceptionKey, SOD_EXCEPTION_LABELS_AR } from "./separationOfDuties";

export const TRACE_LINK_KINDS = [
  "source",
  "interpretation",
  "policy_version",
  "fact",
  "evidence",
  "evaluation",
  "package",
  "round",
  "vote",
  "decision",
  "item_decision",
  "proposal",
  "approval",
  "commitment",
  "suspension",
  "appeal",
  "sod_exception",
] as const;
export type TraceLinkKind = (typeof TRACE_LINK_KINDS)[number];
export type TraceRef = { kind: TraceLinkKind; id: number | string };
export type TraceDetailValue = string | number | boolean | null;
export type TraceLink = {
  kind: TraceLinkKind;
  id: number | string;
  at: Date | null;
  prevRef: TraceRef | null;
  labelAr: string;
  details: Record<string, TraceDetailValue>;
};
export type TraceGap = { kind: TraceLinkKind; messageAr: string };

/** تسمية كل نوع (عربية بلا حرف لاتيني). */
export const TRACE_LINK_KIND_LABELS_AR: Readonly<Record<TraceLinkKind, string>> = {
  source: "نص المصدر",
  interpretation: "التفسير المؤسسي",
  policy_version: "نسخة السياسة",
  fact: "حقيقة",
  evidence: "دليل",
  evaluation: "تقييم",
  package: "ملف العرض",
  round: "جولة التصويت",
  vote: "صوت",
  decision: "القرار",
  item_decision: "قرار البنود",
  proposal: "اقتراح المنفعة",
  approval: "اعتماد المنفعة",
  commitment: "التزام محتسب على السقف",
  suspension: "إيقاف المنحة",
  appeal: "اعتراض",
  sod_exception: "استثناء معلن من فصل الواجبات",
};

/** الفجوات المسماة، ولا فجوة لحلقة لا تنطبق. */
export const TRACE_GAP_MESSAGES_AR = {
  noSource: "لا نص مصدر مسجل لهذه النسخة",
  decisionWithoutPackage: "قرار بلا ملف عرض",
  grantWithoutApproval: "منحة معتمدة بلا اعتماد مسجل",
  proposalWithoutCommitment: "اقتراح لأسرة بلا التزام",
} as const;

/** لا دفعة: وحدة الصرف معطّلة في هذا الإصدار. */
export const TRACE_PAYMENT_MESSAGE_AR =
  "لا دفعة هنا: ينتهي عمل المنصة باعتماد المنفعة، والصرف خارجها.";

// نتيجة القرار من الملف المشترك (DECISION_RESULT_LABELS_AR)، بتسمية الشاشات نفسها.

/** الصفوف التي تُبنى منها السلسلة، بأعمدتها المسموحة وحدها (لا قيمة ولا بيانات متقدم). */
export type TraceChainRows = {
  householdId: number | null;
  version: {
    id: number;
    versionNumber: number;
    status: string;
    publishedAt: Date | null;
    effectiveFrom: Date | null;
    contentHash: string | null;
  } | null;
  sources: Array<{
    id: number;
    sourceKey: string;
    title: string;
    sectionLabel: string | null;
    clauseReference: string | null;
    originalText: string | null;
    institutionalInterpretation: string;
    executionMode: string;
    createdAt: Date | null;
  }>;
  facts: Array<{
    id: number;
    fieldKey: string;
    valueKind: string;
    evidenceState: string;
    supersedesFactId: number | null;
    recordedAt: Date | null;
  }>;
  evidence: Array<{
    id: number;
    evidenceType: string;
    state: string;
    reviewedAt: Date | null;
    createdAt: Date | null;
  }>;
  evaluations: Array<{
    id: number;
    outcome: string;
    totalScore: string | null;
    createdAt: Date | null;
  }>;
  snapshots: Array<{
    evaluationId: number | null;
    membersCount: number;
    dependentsCount: number;
    childrenCount: number;
  }>;
  decisions: Array<{
    id: number;
    result: string;
    basis: string;
    evaluationId: number | null;
    packageId: number | null;
    roundId: number | null;
    supersedesDecisionId: number | null;
    decidedAt: Date | null;
  }>;
  packages: Array<{
    id: number;
    evaluationId: number;
    contentHash: string;
    supersededAt: Date | null;
    createdAt: Date | null;
  }>;
  rounds: Array<{
    id: number;
    roundNumber: number;
    status: string;
    outcome: string | null;
    openedAt: Date | null;
    closedAt: Date | null;
  }>;
  votes: Array<{
    id: number;
    roundId: number;
    isCastingVote: number;
    castAt: Date | null;
    invalidatedAt: Date | null;
    invalidationReason: string | null;
  }>;
  itemDecisions: Array<{
    id: number;
    roundId: number | null;
    itemsCount: number;
    approvedTotal: string | null;
    createdAt: Date | null;
  }>;
  proposals: Array<{
    id: number;
    decisionId: number | null;
    status: string;
    proposedAmount: string | null;
    codes: string[];
    dualApprovalRequired: number | null;
    createdAt: Date | null;
  }>;
  approvals: Array<{
    id: number;
    proposalId: number;
    approvalOrder: number;
    approvedAt: Date | null;
  }>;
  commitments: Array<{
    id: number;
    proposalId: number | null;
    status: string;
    source: string;
    countedFrom: Date | null;
    countedUntil: Date | null;
    releasedAt: Date | null;
    createdAt: Date | null;
  }>;
  suspensions: Array<{ id: number; reason: string; liftedAt: Date | null; raisedAt: Date | null }>;
  appeals: Array<{
    id: number;
    type: string;
    status: string;
    resolvedAt: Date | null;
    filedAt: Date | null;
  }>;
  sodExceptions: Array<{
    id: number;
    keys: string[];
    transitionKey: string | null;
    createdAt: Date | null;
  }>;
};

type Draft = Omit<TraceLink, "prevRef">;
const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
const time = (value: Date | null) => (value ? value.getTime() : Number.POSITIVE_INFINITY);
/** (at، id) تصاعديًا، والتاريخ الغائب بعد كل تاريخ. */
function byAtThenId<T>(
  rows: readonly T[],
  at: (row: T) => Date | null,
  id: (row: T) => number
): T[] {
  return [...rows].sort((left, right) => time(at(left)) - time(at(right)) || id(left) - id(right));
}
const label = (kind: TraceLinkKind, qualifier?: string | null) =>
  qualifier ? `${TRACE_LINK_KIND_LABELS_AR[kind]}: ${qualifier}` : TRACE_LINK_KIND_LABELS_AR[kind];
const labelOf = (labels: Readonly<Record<string, string>>, value: string | null | undefined) =>
  value && Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : null;
/** أسماء الاستثناءات العربية مجموعة بـ «، » (المفاتيح لاتينية فلا تُعرض). */
export const sodKeysAr = (keys: readonly string[]) =>
  keys
    .filter(isSodExceptionKey)
    .map(key => SOD_EXCEPTION_LABELS_AR[key])
    .join("، ");

/** البناء النقي: يرتب الصفوف ويربط كل حلقة بسابقتها ويحسب الفجوات المسماة. */
export function assembleTraceChain(rows: TraceChainRows): { links: TraceLink[]; gaps: TraceGap[] } {
  const drafts: Draft[] = [];
  const gaps: TraceGap[] = [];
  const gap = (kind: TraceLinkKind, messageAr: string) => {
    if (!gaps.some(item => item.messageAr === messageAr)) gaps.push({ kind, messageAr });
  };

  // 1. رأس النسخة.
  if (rows.version) {
    const version = rows.version;
    for (const source of [...rows.sources].sort((left, right) => left.id - right.id)) {
      drafts.push({
        kind: "source",
        id: `ps:${source.id}`,
        at: source.createdAt,
        labelAr: label("source"),
        details: {
          sourceKey: source.sourceKey,
          title: source.title,
          sectionLabel: source.sectionLabel,
          clauseReference: source.clauseReference,
          originalText: source.originalText,
        },
      });
      drafts.push({
        kind: "interpretation",
        id: `ps:${source.id}:i`,
        at: source.createdAt,
        labelAr: label("interpretation"),
        details: {
          sourceKey: source.sourceKey,
          executionMode: source.executionMode,
          interpretation: source.institutionalInterpretation,
        },
      });
    }
    if (!rows.sources.length) gap("source", TRACE_GAP_MESSAGES_AR.noSource);
    drafts.push({
      kind: "policy_version",
      id: version.id,
      at: version.publishedAt,
      labelAr: label("policy_version"),
      details: {
        versionNumber: version.versionNumber,
        status: version.status,
        contentHash: version.contentHash,
        effectiveFrom: iso(version.effectiveFrom),
      },
    });
  }

  // 2. الحقائق (كلها، ومنها المصحَّحة، بلا value) ثم الأدلة.
  const supersededFacts = new Set(
    rows.facts.map(fact => fact.supersedesFactId).filter((id): id is number => id !== null)
  );
  for (const fact of byAtThenId(
    rows.facts,
    row => row.recordedAt,
    row => row.id
  )) {
    const superseded = supersededFacts.has(fact.id);
    drafts.push({
      kind: "fact",
      id: fact.id,
      at: fact.recordedAt,
      labelAr: label("fact", superseded ? "صُحّحت بحقيقة لاحقة" : null),
      details: {
        fieldKey: fact.fieldKey,
        valueKind: fact.valueKind,
        evidenceState: fact.evidenceState,
        supersedesFactId: fact.supersedesFactId,
        superseded,
      },
    });
  }
  for (const evidence of byAtThenId(
    rows.evidence,
    row => row.createdAt,
    row => row.id
  )) {
    drafts.push({
      kind: "evidence",
      id: evidence.id,
      at: evidence.createdAt,
      labelAr: label("evidence"),
      details: {
        evidenceType: evidence.evidenceType,
        state: evidence.state,
        reviewedAt: iso(evidence.reviewedAt),
      },
    });
  }

  // 3. دورات القرار.
  const packages = new Map(rows.packages.map(row => [row.id, row]));
  const rounds = new Map(rows.rounds.map(row => [row.id, row]));
  const evaluations = new Map(rows.evaluations.map(row => [row.id, row]));
  const snapshots = new Map(
    rows.snapshots.filter(row => row.evaluationId !== null).map(row => [row.evaluationId!, row])
  );
  const decisions = byAtThenId(
    rows.decisions,
    row => row.decidedAt,
    row => row.id
  );
  /** تقييم الدورة: تقييم الحزمة إن كان للقرار حزمة، وإلا تقييم القرار (T21)، وإلا لا حلقة. */
  const cycleEvaluationId = (decision: TraceChainRows["decisions"][number]) =>
    decision.packageId !== null
      ? (packages.get(decision.packageId)?.evaluationId ?? null)
      : decision.evaluationId;
  // التقييمات المبني عليها قرار (تقييم الدورة، وتقييم T20 المسجل على القرار) ليست «خارج الدورات».
  const tiedEvaluations = new Set<number>(
    decisions
      .flatMap(decision => [cycleEvaluationId(decision), decision.evaluationId])
      .filter((id): id is number => id !== null)
  );
  let previousEvaluationId = 0;
  for (const decision of decisions) {
    const evaluationId = cycleEvaluationId(decision);
    const evaluation = evaluationId !== null ? evaluations.get(evaluationId) : undefined;
    if (evaluation) {
      const outside = rows.evaluations.filter(
        row =>
          row.id > previousEvaluationId && row.id < evaluation.id && !tiedEvaluations.has(row.id)
      ).length;
      previousEvaluationId = Math.max(previousEvaluationId, evaluation.id);
      const snapshot = snapshots.get(evaluation.id);
      drafts.push({
        kind: "evaluation",
        id: evaluation.id,
        at: evaluation.createdAt,
        labelAr: label("evaluation"),
        details: {
          outcome: evaluation.outcome,
          totalScore: evaluation.totalScore,
          ...(snapshot
            ? {
                membersCount: snapshot.membersCount,
                dependentsCount: snapshot.dependentsCount,
                childrenCount: snapshot.childrenCount,
              }
            : {}),
          supersededEvaluations: outside,
        },
      });
    }
    const pkg = decision.packageId !== null ? packages.get(decision.packageId) : undefined;
    if (pkg)
      drafts.push({
        kind: "package",
        id: pkg.id,
        at: pkg.createdAt,
        labelAr: label("package", pkg.supersededAt ? "استُبدل بملف عرض أحدث" : null),
        details: { contentHash: pkg.contentHash, supersededAt: iso(pkg.supersededAt) },
      });
    const round = decision.roundId !== null ? rounds.get(decision.roundId) : undefined;
    if (round) {
      drafts.push({
        kind: "round",
        id: round.id,
        at: round.openedAt,
        labelAr: label("round", labelOf(ROUND_STATUS_LABELS_AR, round.status)),
        details: {
          roundNumber: round.roundNumber,
          status: round.status,
          outcome: round.outcome,
          closedAt: iso(round.closedAt),
        },
      });
      // الأصوات بعد إغلاق الجولة وحده، ومنها المبطلة. بلا قيمة الصوت ولا هوية المصوّت.
      if (round.status !== "open") {
        for (const vote of byAtThenId(
          rows.votes.filter(row => row.roundId === round.id),
          row => row.castAt,
          row => row.id
        )) {
          drafts.push({
            kind: "vote",
            id: vote.id,
            at: vote.castAt,
            labelAr: label(
              "vote",
              vote.invalidatedAt ? "مبطل" : vote.isCastingVote ? "صوت ترجيح" : null
            ),
            details: {
              isCastingVote: vote.isCastingVote === 1,
              invalidatedAt: iso(vote.invalidatedAt),
              invalidationReason: vote.invalidationReason,
            },
          });
        }
      }
    }
    drafts.push({
      kind: "decision",
      id: decision.id,
      at: decision.decidedAt,
      labelAr: label(
        "decision",
        [
          labelOf(DECISION_RESULT_LABELS_AR, decision.result),
          labelOf(DECISION_BASIS_LABELS_AR, decision.basis),
        ]
          .filter(Boolean)
          .join("، ") || null
      ),
      details: {
        result: decision.result,
        basis: decision.basis,
        supersedesDecisionId: decision.supersedesDecisionId,
      },
    });
    // قرارات البنود من أحداث items_decided للإضافة فقط: كل حدث لجولة الدورة حلقة، والأخير هو المعروض قرارًا.
    if (decision.roundId !== null) {
      for (const event of byAtThenId(
        rows.itemDecisions.filter(row => row.roundId === decision.roundId),
        row => row.createdAt,
        row => row.id
      )) {
        drafts.push({
          kind: "item_decision",
          id: event.id,
          at: event.createdAt,
          labelAr: label("item_decision"),
          details: {
            roundId: event.roundId,
            itemsCount: event.itemsCount,
            approvedTotal: event.approvedTotal,
          },
        });
      }
    }
    const proposals = byAtThenId(
      rows.proposals.filter(row => row.decisionId === decision.id),
      row => row.createdAt,
      row => row.id
    );
    const proposalIds = new Set(proposals.map(row => row.id));
    for (const proposal of proposals)
      drafts.push({
        kind: "proposal",
        id: proposal.id,
        at: proposal.createdAt,
        labelAr: label("proposal", labelOf(BENEFIT_PROPOSAL_STATUS_LABELS_AR, proposal.status)),
        details: {
          status: proposal.status,
          proposedAmount: proposal.proposedAmount,
          pendingDecisionCodes: proposal.codes.length ? proposal.codes.join(",") : null,
        },
      });
    for (const approval of byAtThenId(
      rows.approvals.filter(row => proposalIds.has(row.proposalId)),
      row => row.approvedAt,
      row => row.id
    ))
      drafts.push({
        kind: "approval",
        id: approval.id,
        at: approval.approvedAt,
        labelAr: label("approval"),
        details: { proposalId: approval.proposalId, approvalOrder: approval.approvalOrder },
      });
    for (const commitment of byAtThenId(
      rows.commitments.filter(row => row.proposalId !== null && proposalIds.has(row.proposalId)),
      row => row.createdAt,
      row => row.id
    )) {
      drafts.push({
        kind: "commitment",
        id: commitment.id,
        at: commitment.createdAt,
        labelAr: label("commitment", labelOf(COMMITMENT_STATUS_LABELS_AR, commitment.status)),
        details: {
          proposalId: commitment.proposalId,
          status: commitment.status,
          source: commitment.source,
          countedFrom: iso(commitment.countedFrom),
          countedUntil: iso(commitment.countedUntil),
          releasedAt: iso(commitment.releasedAt),
        },
      });
    }
  }

  // ما بعد الدورات: في موضعها الزمني بـ (at، id).
  const extras: Draft[] = [
    ...rows.suspensions.map((row): Draft => ({
      kind: "suspension",
      id: row.id,
      at: row.raisedAt,
      labelAr: label("suspension", labelOf(GRANT_SUSPENSION_REASON_LABELS_AR, row.reason)),
      details: { reason: row.reason, liftedAt: iso(row.liftedAt) },
    })),
    ...rows.appeals.map((row): Draft => ({
      kind: "appeal",
      id: row.id,
      at: row.filedAt,
      labelAr: label(
        "appeal",
        [labelOf(APPEAL_TYPE_LABELS_AR, row.type), labelOf(APPEAL_STATUS_LABELS_AR, row.status)]
          .filter(Boolean)
          .join("، ") || null
      ),
      details: { type: row.type, status: row.status, resolvedAt: iso(row.resolvedAt) },
    })),
    ...rows.sodExceptions.map((row): Draft => {
      const keysAr = sodKeysAr(row.keys);
      return {
        kind: "sod_exception",
        id: `sae:${row.id}`,
        at: row.createdAt,
        labelAr: label("sod_exception", keysAr || null),
        details: { keysAr, transitionKey: row.transitionKey },
      };
    }),
  ];
  const numericId = (draft: Draft) =>
    typeof draft.id === "number" ? draft.id : Number(String(draft.id).replace(/\D+/g, "")) || 0;
  for (const extra of extras.sort(
    (left, right) =>
      time(left.at) - time(right.at) ||
      numericId(left) - numericId(right) ||
      TRACE_LINK_KINDS.indexOf(left.kind) - TRACE_LINK_KINDS.indexOf(right.kind)
  )) {
    let position = -1;
    if (extra.at)
      for (let index = drafts.length - 1; index >= 0; index -= 1) {
        const at = drafts[index].at;
        if (at && at.getTime() <= extra.at.getTime()) {
          position = index;
          break;
        }
      }
    drafts.splice(extra.at ? position + 1 : drafts.length, 0, extra);
  }

  // الفجوات المسماة.
  if (rows.decisions.some(decision => decision.basis === "legacy" && decision.packageId === null))
    gap("package", TRACE_GAP_MESSAGES_AR.decisionWithoutPackage);
  const approvalCounts = new Map<number, number>();
  for (const approval of rows.approvals)
    approvalCounts.set(approval.proposalId, (approvalCounts.get(approval.proposalId) ?? 0) + 1);
  if (
    rows.proposals.some(proposal => {
      const approvalCount = approvalCounts.get(proposal.id) ?? 0;
      return (
        approvalCount === 0 &&
        grantFor([
          {
            status: proposal.status,
            approvalCount,
            dualApprovalRequired: proposal.dualApprovalRequired,
          },
        ]) === "approved"
      );
    })
  )
    gap("approval", TRACE_GAP_MESSAGES_AR.grantWithoutApproval);
  if (rows.householdId !== null) {
    const committed = new Set(rows.commitments.map(row => row.proposalId));
    if (
      rows.proposals.some(
        proposal =>
          (proposal.status === "proposed" || proposal.status === "approved") &&
          !committed.has(proposal.id)
      )
    )
      gap("commitment", TRACE_GAP_MESSAGES_AR.proposalWithoutCommitment);
  }

  const links = drafts.map((draft, index): TraceLink => ({
    ...draft,
    prevRef: index === 0 ? null : { kind: drafts[index - 1].kind, id: drafts[index - 1].id },
  }));
  return { links, gaps };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const positiveIntOrNull = (value: unknown): number | null => {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};
const moneyOrNull = (value: unknown): string | null =>
  (typeof value === "string" || typeof value === "number") && String(value).trim() !== ""
    ? String(value)
    : null;

/** يقرأ صفوف السلسلة لطلب بأعمدتها المسموحة وحدها. null إن لم يوجد الطلب. */
export async function loadTraceChainRows(
  db: DbOrTx,
  applicationId: number
): Promise<TraceChainRows | null> {
  const [app] = await db
    .select({
      selectedPolicyVersionId: supportApplications.selectedPolicyVersionId,
      householdId: supportApplications.householdId,
    })
    .from(supportApplications)
    .where(eq(supportApplications.id, applicationId))
    .limit(1);
  if (!app) return null;
  const versionId = app.selectedPolicyVersionId;
  const [
    version,
    sources,
    facts,
    evidence,
    evaluations,
    decisions,
    proposals,
    commitments,
    suspensions,
    appeals,
    itemEvents,
    sodEvents,
  ] = await Promise.all([
    versionId
      ? db
          .select({
            id: criteriaPolicyVersions.id,
            versionNumber: criteriaPolicyVersions.versionNumber,
            status: criteriaPolicyVersions.status,
            publishedAt: criteriaPolicyVersions.publishedAt,
            effectiveFrom: criteriaPolicyVersions.effectiveFrom,
            contentHash: criteriaPolicyVersions.contentHash,
          })
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, versionId))
          .limit(1)
          .then(found => found[0] ?? null)
      : Promise.resolve(null),
    versionId
      ? db
          .select({
            id: policySources.id,
            sourceKey: policySources.sourceKey,
            title: policySources.title,
            sectionLabel: policySources.sectionLabel,
            clauseReference: policySources.clauseReference,
            originalText: policySources.originalText,
            institutionalInterpretation: policySources.institutionalInterpretation,
            executionMode: policySources.executionMode,
            createdAt: policySources.createdAt,
          })
          .from(policySources)
          .where(eq(policySources.policyVersionId, versionId))
          .orderBy(asc(policySources.id))
      : Promise.resolve([]),
    db
      .select({
        id: applicationFacts.id,
        fieldKey: applicationFacts.fieldKey,
        valueKind: applicationFacts.valueKind,
        evidenceState: applicationFacts.evidenceState,
        supersedesFactId: applicationFacts.supersedesFactId,
        recordedAt: applicationFacts.recordedAt,
      })
      .from(applicationFacts)
      .where(eq(applicationFacts.applicationId, applicationId)),
    db
      .select({
        id: applicationEvidence.id,
        evidenceType: applicationEvidence.evidenceType,
        state: applicationEvidence.state,
        reviewedAt: applicationEvidence.reviewedAt,
        createdAt: applicationEvidence.createdAt,
      })
      .from(applicationEvidence)
      .where(eq(applicationEvidence.applicationId, applicationId)),
    db
      .select({
        id: applicationEvaluations.id,
        outcome: applicationEvaluations.outcome,
        totalScore: applicationEvaluations.totalScore,
        createdAt: applicationEvaluations.createdAt,
      })
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, applicationId)),
    db
      .select({
        id: applicationDecisions.id,
        result: applicationDecisions.result,
        basis: applicationDecisions.basis,
        evaluationId: applicationDecisions.evaluationId,
        packageId: applicationDecisions.packageId,
        roundId: applicationDecisions.roundId,
        supersedesDecisionId: applicationDecisions.supersedesDecisionId,
        decidedAt: applicationDecisions.decidedAt,
      })
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, applicationId)),
    db
      .select({
        id: applicationBenefitProposals.id,
        decisionId: applicationBenefitProposals.decisionId,
        status: applicationBenefitProposals.status,
        proposedAmount: applicationBenefitProposals.proposedAmount,
        pendingDecisionCode: applicationBenefitProposals.pendingDecisionCode,
        pendingDecisionCodes: applicationBenefitProposals.pendingDecisionCodes,
        dualApprovalRequired: benefitRules.dualApprovalRequired,
        createdAt: applicationBenefitProposals.createdAt,
      })
      .from(applicationBenefitProposals)
      .leftJoin(benefitRules, eq(benefitRules.id, applicationBenefitProposals.benefitRuleId))
      .where(eq(applicationBenefitProposals.applicationId, applicationId)),
    db
      .select({
        id: benefitCommitments.id,
        proposalId: benefitCommitments.proposalId,
        status: benefitCommitments.status,
        source: benefitCommitments.source,
        countedFrom: benefitCommitments.countedFrom,
        countedUntil: benefitCommitments.countedUntil,
        releasedAt: benefitCommitments.releasedAt,
        createdAt: benefitCommitments.createdAt,
      })
      .from(benefitCommitments)
      .where(eq(benefitCommitments.applicationId, applicationId)),
    db
      .select({
        id: grantSuspensions.id,
        reason: grantSuspensions.reason,
        liftedAt: grantSuspensions.liftedAt,
        raisedAt: grantSuspensions.raisedAt,
      })
      .from(grantSuspensions)
      .where(eq(grantSuspensions.applicationId, applicationId)),
    db
      .select({
        id: applicationAppeals.id,
        type: applicationAppeals.type,
        status: applicationAppeals.status,
        resolvedAt: applicationAppeals.resolvedAt,
        filedAt: applicationAppeals.filedAt,
      })
      .from(applicationAppeals)
      .where(eq(applicationAppeals.applicationId, applicationId)),
    db
      .select({
        id: applicationEvents.id,
        metadata: applicationEvents.metadata,
        createdAt: applicationEvents.createdAt,
      })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, applicationId),
          eq(applicationEvents.eventType, "items_decided")
        )
      ),
    // المصدر الوحيد للاستثناء، بكاتبه الوحيد recordSodExceptions. وmetadata.sodExceptions على أحداث البطاقات ليس مصدرًا ثانيًا.
    db
      .select({
        id: systemAuditEvents.id,
        metadata: systemAuditEvents.metadata,
        createdAt: systemAuditEvents.createdAt,
      })
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.eventType, "sod_exception_used"),
          sql`JSON_UNQUOTE(JSON_EXTRACT(${systemAuditEvents.metadata}, '$.applicationId')) = ${String(applicationId)}`
        )
      ),
  ]);
  const packageIds = decisions.map(row => row.packageId).filter((id): id is number => id !== null);
  const roundIds = decisions.map(row => row.roundId).filter((id): id is number => id !== null);
  const proposalIds = proposals.map(row => row.id);
  const evaluationIds = evaluations.map(row => row.id);
  const [packages, rounds, votes, approvals, snapshots] = await Promise.all([
    packageIds.length
      ? db
          .select({
            id: deliberationPackages.id,
            evaluationId: deliberationPackages.evaluationId,
            contentHash: deliberationPackages.contentHash,
            supersededAt: deliberationPackages.supersededAt,
            createdAt: deliberationPackages.createdAt,
          })
          .from(deliberationPackages)
          .where(
            and(
              eq(deliberationPackages.applicationId, applicationId),
              inArray(deliberationPackages.id, packageIds)
            )
          )
      : Promise.resolve([]),
    roundIds.length
      ? db
          .select({
            id: deliberationRounds.id,
            roundNumber: deliberationRounds.roundNumber,
            status: deliberationRounds.status,
            outcome: deliberationRounds.outcome,
            openedAt: deliberationRounds.openedAt,
            closedAt: deliberationRounds.closedAt,
          })
          .from(deliberationRounds)
          .where(
            and(
              eq(deliberationRounds.applicationId, applicationId),
              inArray(deliberationRounds.id, roundIds)
            )
          )
      : Promise.resolve([]),
    roundIds.length
      ? db
          .select({
            id: committeeVotes.id,
            roundId: committeeVotes.roundId,
            isCastingVote: committeeVotes.isCastingVote,
            castAt: committeeVotes.castAt,
            invalidatedAt: committeeVotes.invalidatedAt,
            invalidationReason: committeeVotes.invalidationReason,
          })
          .from(committeeVotes)
          .where(inArray(committeeVotes.roundId, roundIds))
      : Promise.resolve([]),
    proposalIds.length
      ? db
          .select({
            id: benefitProposalApprovals.id,
            proposalId: benefitProposalApprovals.proposalId,
            approvalOrder: benefitProposalApprovals.approvalOrder,
            approvedAt: benefitProposalApprovals.approvedAt,
          })
          .from(benefitProposalApprovals)
          .where(inArray(benefitProposalApprovals.proposalId, proposalIds))
      : Promise.resolve([]),
    // الأعداد الثلاثة وحدها، لا snapshot ولا صحة الأفراد.
    evaluationIds.length
      ? db
          .select({
            evaluationId: applicationHouseholdSnapshots.evaluationId,
            membersCount: applicationHouseholdSnapshots.membersCount,
            dependentsCount: applicationHouseholdSnapshots.dependentsCount,
            childrenCount: applicationHouseholdSnapshots.childrenCount,
          })
          .from(applicationHouseholdSnapshots)
          .where(
            and(
              eq(applicationHouseholdSnapshots.applicationId, applicationId),
              inArray(applicationHouseholdSnapshots.evaluationId, evaluationIds)
            )
          )
      : Promise.resolve([]),
  ]);
  return {
    householdId: app.householdId ?? null,
    version,
    sources,
    facts,
    evidence,
    evaluations,
    snapshots,
    decisions,
    packages,
    rounds,
    votes,
    itemDecisions: itemEvents.map(event => {
      const metadata = record(event.metadata);
      return {
        id: event.id,
        roundId: positiveIntOrNull(metadata.roundId),
        itemsCount: Array.isArray(metadata.items) ? metadata.items.length : 0,
        approvedTotal: moneyOrNull(metadata.approvedTotal),
        createdAt: event.createdAt,
      };
    }),
    proposals: proposals.map(row => ({
      id: row.id,
      decisionId: row.decisionId,
      status: row.status,
      proposedAmount: row.proposedAmount,
      codes: proposalDecisionCodes(row),
      dualApprovalRequired: row.dualApprovalRequired ?? null,
      createdAt: row.createdAt,
    })),
    approvals,
    commitments,
    suspensions,
    appeals,
    sodExceptions: sodEvents.map(event => {
      const metadata = record(event.metadata);
      return {
        id: event.id,
        keys: Array.isArray(metadata.keys)
          ? metadata.keys.filter((key): key is string => typeof key === "string")
          : [],
        transitionKey: typeof metadata.transitionKey === "string" ? metadata.transitionKey : null,
        createdAt: event.createdAt,
      };
    }),
  };
}

/** السلسلة لطلب (loadTraceChain). طلب غير موجود: سلسلة فارغة بلا فجوة، والإجراء يرفضه NOT_FOUND قبلها. */
export async function loadTraceChain(
  db: DbOrTx,
  applicationId: number
): Promise<{ links: TraceLink[]; gaps: TraceGap[] }> {
  const rows = await loadTraceChainRows(db, applicationId);
  return rows ? assembleTraceChain(rows) : { links: [], gaps: [] };
}
