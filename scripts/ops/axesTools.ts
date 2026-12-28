/**
 * منطق أداة المحاور (scripts/ops/axes.ts) القابل للاختبار
 * (لا يوجد --resync ولا مزامنة لصفوف الحالة القديمة: كل طلب يُنشأ بـ stateVersion أكبر من صفر.)
 * - legacyReopenedProposalIds: ما ستُبطله 0018 بالسبب legacy_reopened_decision، ليعدّه --report قبل الترقية.
 * - plannedPolicyWindows: نوافذ السريان التي ستكتبها 0019 (الخطوات 1 و2 و2ب و3)، وما ستصححه بالمؤشر النشط وما ستُقاعده.
 * - backfillHouseholds وreportHouseholds وverifyHouseholds: --households لـ 0021: الأسر بالبصمة والالتزامات.
 */
import { asc, eq, inArray } from "drizzle-orm";
import {
  activeSupportTypePolicies,
  applicationBenefitProposals,
  applicationDecisions,
  benefitCommitments,
  benefitProposalApprovals,
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  householdMembers,
  households,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import type { DbOrTx } from "../../server/db";
// --households: قاعدة الربط نفسها في casework.linkHousehold، وكاتب الالتزامات الوحيد.
import { needKeyFor } from "../../shared/workflow/household";
import {
  attachHouseholdByHeadHash,
  headNationalIdOf,
  nationalIdFingerprint,
  riyadhDay,
} from "../../server/domain/household";
import { grantFor } from "../../server/domain/benefitApproval";
import { countedUntilFor, insertBackfilledCommitment } from "../../server/workflow/commitments";

// ── 0018: اقتراحات القرارات المعاد فتحها ──

export type ProposalFact = { id: number; applicationId: number; status: string; createdAt: Date };
export type DecisionFact = { id: number; applicationId: number; result: string; decidedAt: Date };
const ACTIVE_PROPOSAL_STATUSES = new Set(["proposed", "approved"]);

/** نتائج القرار التي تُعد «قرار اعتماد» في تعبئة 0018 (الخطوة 2: `d.result IN ('approved', 'exception_approved')`). */
const APPROVAL_RESULTS = new Set(["approved", "exception_approved"]);

/**
 * تحاكي تعبئة 0018 كما هي في الهجرة، فيطابق عدّ --report ما تُبطله الهجرة فعلًا:
 *  - decisionId لكل اقتراح = MAX(id) لقرارات الاعتماد (approved أو exception_approved) للطلب نفسه التي decidedAt فيها ≤ createdAt للاقتراح.
 *  - يُبطل كل اقتراح proposed أو approved إذا كان decisionId فارغًا، أو currentDecisionId للطلب فارغًا، أو اختلفا.
 * ومنه: اقتراح بلا قرار اعتماد سابق يُبطل دائمًا، ولو كان الطلب بلا قرار حالي.
 */
export function legacyReopenedProposalIds(
  proposals: readonly ProposalFact[],
  decisions: readonly DecisionFact[],
  currentDecisionIdByApplication: ReadonlyMap<number, number | null>
): number[] {
  const approvals = new Map<number, DecisionFact[]>();
  for (const decision of decisions) {
    if (!APPROVAL_RESULTS.has(decision.result)) continue;
    const list = approvals.get(decision.applicationId) ?? [];
    list.push(decision);
    approvals.set(decision.applicationId, list);
  }
  const invalidated: number[] = [];
  for (const proposal of proposals) {
    if (!ACTIVE_PROPOSAL_STATUSES.has(proposal.status)) continue;
    const prior = (approvals.get(proposal.applicationId) ?? []).filter(
      decision => decision.decidedAt.getTime() <= proposal.createdAt.getTime()
    );
    const decisionId = prior.length ? Math.max(...prior.map(decision => decision.id)) : null;
    const currentDecisionId = currentDecisionIdByApplication.get(proposal.applicationId) ?? null;
    if (decisionId === null || currentDecisionId === null || decisionId !== currentDecisionId)
      invalidated.push(proposal.id);
  }
  return invalidated.sort((a, b) => a - b);
}

/** يحمّل الاقتراحات والقرارات ويعد ما ستُبطله 0018. currentDecisionId من العمود إن وُجد (بعد 0017)، وإلا من الربط المحسوب. */
export async function countLegacyReopenedProposals(
  db: DbOrTx,
  fallbackCurrentDecisionIds: ReadonlyMap<number, number | null>
): Promise<{
  count: number;
  proposalIds: number[];
  currentDecisionSource: "column" | "computed_mapping";
}> {
  const proposals = await db
    .select({
      id: applicationBenefitProposals.id,
      applicationId: applicationBenefitProposals.applicationId,
      status: applicationBenefitProposals.status,
      createdAt: applicationBenefitProposals.createdAt,
    })
    .from(applicationBenefitProposals);
  if (!proposals.length)
    return { count: 0, proposalIds: [], currentDecisionSource: "computed_mapping" };
  const applicationIds = Array.from(new Set(proposals.map(item => item.applicationId)));
  const decisions = await db
    .select({
      id: applicationDecisions.id,
      applicationId: applicationDecisions.applicationId,
      result: applicationDecisions.result,
      decidedAt: applicationDecisions.decidedAt,
    })
    .from(applicationDecisions)
    .where(inArray(applicationDecisions.applicationId, applicationIds));
  let current: ReadonlyMap<number, number | null> = fallbackCurrentDecisionIds;
  let source: "column" | "computed_mapping" = "computed_mapping";
  try {
    const rows = await db
      .select({
        id: supportApplications.id,
        currentDecisionId: supportApplications.currentDecisionId,
      })
      .from(supportApplications)
      .where(inArray(supportApplications.id, applicationIds));
    current = new Map(rows.map(row => [row.id, row.currentDecisionId]));
    source = "column";
  } catch {
    // قبل 0017 لا يوجد العمود: الربط المحسوب في الذاكرة هو ما ستكتبه 0017.
  }
  const proposalIds = legacyReopenedProposalIds(proposals, decisions, current);
  return { count: proposalIds.length, proposalIds, currentDecisionSource: source };
}

// ── 0019: نوافذ السريان ──

export type PolicyVersionFact = {
  id: number;
  supportTypeId: number;
  status: string;
  publishedAt: Date | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};
export type PlannedPolicyWindows = {
  /** النافذة بعد 0019 لكل نسخة منشورة أو متقاعدة لها بداية. */
  windows: Map<number, { effectiveFrom: Date; effectiveTo: Date | null }>;
  /** نسخ صححت الخطوة 3 نهايتها بالمؤشر النشط (تختلف عما يكتبه LEAD وحده). */
  correctedIds: number[];
  /** نسخ منشورة غير نشطة ستصير retired (نافذة صفرية). */
  retiredIds: number[];
};
const WINDOWED = new Set(["published", "retired"]);
const timeOf = (value: Date | null) => (value ? value.getTime() : null);

/**
 * محاكاة تعبئة 0019 كما هي في الهجرة على صفوف لم تُطبَّق عليها (effectiveTo فارغ):
 *  1. effectiveFrom = COALESCE(effectiveFrom, publishedAt).
 *  2. LEAD مرتبة بـ (publishedAt، النشطة أخيرًا، id) لكل منتج، ولا نهاية للنشطة.
 *  3. لكل منتج له مؤشر نشط F = بداية النشطة: النشطة [F,∞)، وغير النشطة من F فصاعدًا صفرية، وما قبله ويتجاوزه ينتهي عند F.
 *  4. المنشورة غير النشطة ذات النافذة الصفرية تُقاعد.
 */
export function plannedPolicyWindows(
  versions: readonly PolicyVersionFact[],
  activeVersionIdByType: ReadonlyMap<number, number>
): PlannedPolicyWindows {
  const activeIds = new Set(activeVersionIdByType.values());
  const rows = versions
    .filter(version => WINDOWED.has(version.status))
    .map(version => ({ ...version, effectiveFrom: version.effectiveFrom ?? version.publishedAt }))
    .filter(
      (version): version is PolicyVersionFact & { effectiveFrom: Date } =>
        version.effectiveFrom !== null
    );
  const windows = new Map<number, { effectiveFrom: Date; effectiveTo: Date | null }>();
  for (const version of rows)
    windows.set(version.id, {
      effectiveFrom: version.effectiveFrom,
      effectiveTo: version.effectiveTo,
    });
  const byType = new Map<number, typeof rows>();
  for (const version of rows)
    if (version.publishedAt)
      byType.set(version.supportTypeId, [...(byType.get(version.supportTypeId) ?? []), version]);
  for (const list of Array.from(byType.values())) {
    const ordered = [...list].sort(
      (a, b) =>
        a.publishedAt!.getTime() - b.publishedAt!.getTime() ||
        Number(activeIds.has(a.id)) - Number(activeIds.has(b.id)) ||
        a.id - b.id
    );
    ordered.forEach((version, index) => {
      const next = ordered[index + 1];
      const window = windows.get(version.id)!;
      if (window.effectiveTo === null && next && !activeIds.has(version.id))
        window.effectiveTo = next.effectiveFrom;
    });
  }
  const afterLead = new Map(
    Array.from(windows.entries()).map(([id, window]) => [id, timeOf(window.effectiveTo)])
  );
  for (const [supportTypeId, activeId] of Array.from(activeVersionIdByType.entries())) {
    const active = windows.get(activeId);
    if (!active) continue;
    const from = active.effectiveFrom;
    for (const version of rows.filter(item => item.supportTypeId === supportTypeId)) {
      const window = windows.get(version.id)!;
      if (version.id === activeId) window.effectiveTo = null;
      else if (window.effectiveFrom.getTime() >= from.getTime())
        window.effectiveTo = window.effectiveFrom;
      else if (window.effectiveTo === null || window.effectiveTo.getTime() > from.getTime())
        window.effectiveTo = from;
    }
  }
  const correctedIds = Array.from(windows.entries())
    .filter(([id, window]) => afterLead.get(id) !== timeOf(window.effectiveTo))
    .map(([id]) => id)
    .sort((a, b) => a - b);
  const retiredIds = rows
    .filter(version => version.status === "published" && !activeIds.has(version.id))
    .filter(version => {
      const window = windows.get(version.id)!;
      return (
        window.effectiveTo !== null &&
        window.effectiveTo.getTime() <= window.effectiveFrom.getTime()
      );
    })
    .map(version => version.id)
    .sort((a, b) => a - b);
  return { windows, correctedIds, retiredIds };
}

/** يحمّل النسخ والمؤشرات ويحاكي 0019 (--report قبل الترقية). effectiveTo قبل 0019 غير موجود فيُعد فارغًا. */
export async function reportPolicyWindows(db: DbOrTx): Promise<PlannedPolicyWindows> {
  const versions = await db
    .select({
      id: criteriaPolicyVersions.id,
      supportTypeId: criteriaPolicies.supportTypeId,
      status: criteriaPolicyVersions.status,
      publishedAt: criteriaPolicyVersions.publishedAt,
      effectiveFrom: criteriaPolicyVersions.effectiveFrom,
    })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId));
  let effectiveTo = new Map<number, Date | null>();
  try {
    const rows = await db
      .select({ id: criteriaPolicyVersions.id, effectiveTo: criteriaPolicyVersions.effectiveTo })
      .from(criteriaPolicyVersions);
    effectiveTo = new Map(rows.map(row => [row.id, row.effectiveTo]));
  } catch {
    // قبل 0019 لا يوجد العمود: كل النهايات فارغة.
  }
  const active = await db
    .select({
      supportTypeId: activeSupportTypePolicies.supportTypeId,
      policyVersionId: activeSupportTypePolicies.policyVersionId,
    })
    .from(activeSupportTypePolicies);
  return plannedPolicyWindows(
    versions.map(version => ({ ...version, effectiveTo: effectiveTo.get(version.id) ?? null })),
    new Map(active.map(row => [row.supportTypeId, row.policyVersionId]))
  );
}

/** للعرض في --report: عدد صفوف كل state (يُستعمل قبل 0017 وبعدها). */
export async function stateCounts(db: DbOrTx): Promise<Record<string, number>> {
  const rows = await db.select({ state: supportApplications.state }).from(supportApplications);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.state] = (counts[row.state] ?? 0) + 1;
  return counts;
}

// ── --households ──

/**
 * الهجرة 0021 بلا DML لأن البصمة تحتاج المفتاح، فالتعبئة هنا بخطوتين متساويتي الأثر:
 *  1. الأسر: كل طلب householdId IS NULL له هوية صالحة (headNationalIdOf) يُربط بأقدم أسرة يطابق فرد فيها رأسه، أو بأسرة جديدة ورأس ببصمته
 *     (attachHouseholdByHeadHash، القاعدة نفسها في casework.linkHousehold). بلا dataRevision: الربط تعبئة لا تغيير بيانات.
 *  2. الالتزامات: لكل اقتراح غير مبطل لطلب له أسرة: grantFor = approved وآخر اعتماد خلال 12 شهرًا → approved من آخر
 *     اعتماد، وproposed أو approved بانتظار الاعتمادات → pending_approval من createdAt. بالكاتب الوحيد insertBackfilledCommitment، ومفتاح
 *     الحاجة needKeyFor(رمز المنتج)، والمبلغ proposedAmount ثم cappedAmount ثم calculatedAmount.
 * --report قراءة فقط قبل التعبئة («غير مؤكد»)، و--verify شرط فتح الاستقبال في النشر.
 */
type HouseholdsOptions = { now?: Date; env?: Record<string, string | undefined> };
type ApplicationHouseholdFact = {
  id: number;
  householdId: number | null;
  supportTypeId: number;
  headHash: string | null;
  since: Date;
};
type PlannedCommitment = {
  proposalId: number;
  applicationId: number;
  householdId: number;
  supportTypeId: number;
  needKey: string;
  amount: string | null;
  status: "pending_approval" | "approved";
  countedFrom: Date;
};

async function applicationHouseholdFacts(
  db: DbOrTx,
  env: Record<string, string | undefined> | undefined
): Promise<ApplicationHouseholdFact[]> {
  const rows = await db
    .select({
      id: supportApplications.id,
      householdId: supportApplications.householdId,
      supportTypeId: supportApplications.supportTypeId,
      applicantData: supportApplications.applicantData,
      verifiedData: supportApplications.verifiedData,
      submittedAt: supportApplications.submittedAt,
      createdAt: supportApplications.createdAt,
    })
    .from(supportApplications)
    .orderBy(asc(supportApplications.id));
  return rows.map(row => {
    const nationalId = headNationalIdOf(row);
    return {
      id: row.id,
      householdId: row.householdId,
      supportTypeId: row.supportTypeId,
      headHash: nationalId ? nationalIdFingerprint(nationalId, env).hash : null,
      since: row.submittedAt ?? row.createdAt,
    };
  });
}

/** الالتزامات المتوقعة للاقتراحات النشطة لطلبات لها أسرة (householdOf)، بقواعد الأسرة والالتزامات. */
async function plannedCommitments(
  db: DbOrTx,
  householdOf: ReadonlyMap<number, number | null>,
  supportTypeOf: ReadonlyMap<number, number>,
  now: Date
): Promise<PlannedCommitment[]> {
  const proposals = await db
    .select({
      id: applicationBenefitProposals.id,
      applicationId: applicationBenefitProposals.applicationId,
      status: applicationBenefitProposals.status,
      createdAt: applicationBenefitProposals.createdAt,
      proposedAmount: applicationBenefitProposals.proposedAmount,
      cappedAmount: applicationBenefitProposals.cappedAmount,
      calculatedAmount: applicationBenefitProposals.calculatedAmount,
      dualApprovalRequired: benefitRules.dualApprovalRequired,
    })
    .from(applicationBenefitProposals)
    .leftJoin(benefitRules, eq(benefitRules.id, applicationBenefitProposals.benefitRuleId))
    .where(inArray(applicationBenefitProposals.status, ["proposed", "approved"]))
    .orderBy(asc(applicationBenefitProposals.id));
  if (!proposals.length) return [];
  const approvals = await db
    .select({
      proposalId: benefitProposalApprovals.proposalId,
      approvedAt: benefitProposalApprovals.approvedAt,
    })
    .from(benefitProposalApprovals)
    .where(
      inArray(
        benefitProposalApprovals.proposalId,
        proposals.map(row => row.id)
      )
    );
  const types = await db
    .select({ id: supportTypes.id, code: supportTypes.code })
    .from(supportTypes);
  const codeOf = new Map(types.map(row => [row.id, row.code]));
  const planned: PlannedCommitment[] = [];
  for (const proposal of proposals) {
    const householdId = householdOf.get(proposal.applicationId) ?? null;
    const supportTypeId = supportTypeOf.get(proposal.applicationId);
    if (householdId === null || supportTypeId === undefined) continue;
    const own = approvals.filter(row => row.proposalId === proposal.id);
    let status: PlannedCommitment["status"] = "pending_approval";
    let countedFrom = proposal.createdAt;
    if (
      proposal.status === "approved" &&
      grantFor([
        {
          status: "approved",
          approvalCount: own.length,
          dualApprovalRequired: proposal.dualApprovalRequired,
        },
      ]) === "approved"
    ) {
      const last = new Date(Math.max(...own.map(row => row.approvedAt.getTime())));
      if (countedUntilFor(last).getTime() <= now.getTime()) continue;
      status = "approved";
      countedFrom = last;
    }
    planned.push({
      proposalId: proposal.id,
      applicationId: proposal.applicationId,
      householdId,
      supportTypeId,
      needKey: needKeyFor(codeOf.get(supportTypeId) ?? String(supportTypeId)),
      amount: proposal.proposedAmount ?? proposal.cappedAmount ?? proposal.calculatedAmount ?? null,
      status,
      countedFrom,
    });
  }
  return planned;
}

export type HouseholdsBackfillResult = {
  mode: "households";
  dryRun: boolean;
  linkedApplications: number;
  createdHouseholds: number;
  commitments: number;
  skippedWithoutAmount: number;
};

/** --households [--dry-run]: الخطوتان بالترتيب، كل طلب وكل التزام في معاملته. تشغيل ثانٍ لا يكتب شيئًا. */
export async function backfillHouseholds(
  db: DbOrTx,
  options: HouseholdsOptions & { dryRun?: boolean; log?: (message: string) => void } = {}
): Promise<HouseholdsBackfillResult> {
  const now = options.now ?? new Date();
  const log = options.log ?? (() => undefined);
  const dryRun = Boolean(options.dryRun);
  const apps = await applicationHouseholdFacts(db, options.env);
  const householdOf = new Map(apps.map(app => [app.id, app.householdId] as const));
  let linkedApplications = 0;
  let createdHouseholds = 0;
  const simulated = new Set<string>();
  for (const app of apps) {
    if (app.householdId !== null || !app.headHash) continue;
    const headHash = app.headHash;
    if (dryRun) {
      const exists =
        simulated.has(headHash) ||
        (
          await db
            .select({ id: householdMembers.id })
            .from(householdMembers)
            .where(eq(householdMembers.nationalIdHash, headHash))
            .limit(1)
        ).length > 0;
      if (!exists) createdHouseholds += 1;
      simulated.add(headHash);
      linkedApplications += 1;
      householdOf.set(app.id, -1);
      continue;
    }
    await db.transaction(async tx => {
      const [row] = await tx
        .select({ householdId: supportApplications.householdId })
        .from(supportApplications)
        .where(eq(supportApplications.id, app.id))
        .limit(1)
        .for("update");
      if (!row || row.householdId !== null) return;
      const attached = await attachHouseholdByHeadHash(tx, {
        applicationId: app.id,
        headHash,
        actorUserId: null,
        effectiveFrom: riyadhDay(app.since),
      });
      linkedApplications += 1;
      if (attached.created) createdHouseholds += 1;
      householdOf.set(app.id, attached.householdId);
    });
  }
  log(`الأسر: ربط ${linkedApplications} طلبًا، منها ${createdHouseholds} أسرة جديدة.`);
  const planned = await plannedCommitments(
    db,
    householdOf,
    new Map(apps.map(app => [app.id, app.supportTypeId])),
    now
  );
  const existing = new Set(
    (await db.select({ proposalId: benefitCommitments.proposalId }).from(benefitCommitments)).map(
      row => row.proposalId
    )
  );
  let commitments = 0;
  let skippedWithoutAmount = 0;
  for (const item of planned) {
    if (existing.has(item.proposalId)) continue;
    if (item.amount === null) {
      skippedWithoutAmount += 1;
      continue;
    }
    if (dryRun) {
      commitments += 1;
      continue;
    }
    const amount = item.amount;
    const written = await db.transaction(tx =>
      insertBackfilledCommitment(tx, {
        householdId: item.householdId,
        supportTypeId: item.supportTypeId,
        needKey: item.needKey,
        applicationId: item.applicationId,
        proposalId: item.proposalId,
        amount,
        status: item.status,
        countedFrom: item.countedFrom,
      })
    );
    if (written) commitments += 1;
  }
  log(`الالتزامات: ${commitments} مكتوبة، و${skippedWithoutAmount} بلا مبلغ.`);
  return {
    mode: "households",
    dryRun,
    linkedApplications,
    createdHouseholds,
    commitments,
    skippedWithoutAmount,
  };
}

export type HouseholdsReport = {
  mode: "households_report";
  applications: number;
  applicationsWithNationalId: number;
  unlinkedWithNationalId: number;
  expectedNewHouseholds: number;
  expectedCommitments: number;
};

/** --households --report: قراءة فقط. الطلبات ذات الهوية القابلة للبصمة، والأسر الجديدة والالتزامات المتوقعة (تشغيل جاف). */
export async function reportHouseholds(
  db: DbOrTx,
  options: HouseholdsOptions = {}
): Promise<HouseholdsReport> {
  const apps = await applicationHouseholdFacts(db, options.env);
  const withId = apps.filter(app => app.headHash !== null);
  const dry = await backfillHouseholds(db, { ...options, dryRun: true });
  return {
    mode: "households_report",
    applications: apps.length,
    applicationsWithNationalId: withId.length,
    unlinkedWithNationalId: withId.filter(app => app.householdId === null).length,
    expectedNewHouseholds: dry.createdHouseholds,
    expectedCommitments: dry.commitments,
  };
}

export type HouseholdsIssue =
  | { kind: "application_without_household"; applicationId: number }
  | { kind: "head_member_mismatch"; applicationId: number; householdId: number }
  | { kind: "multiple_active_heads"; householdId: number }
  | { kind: "commitment_missing"; applicationId: number; proposalId: number }
  | {
      kind: "commitment_status_mismatch";
      applicationId: number;
      proposalId: number;
      expected: string;
      actual: string;
    }
  | { kind: "commitment_for_inactive_proposal"; applicationId: number; proposalId: number };
export type HouseholdsVerification = {
  mode: "households_verify";
  ok: boolean;
  checked: { applications: number; households: number; proposals: number };
  issues: HouseholdsIssue[];
};

/**
 * --households --verify: ok حين لكل طلب بهوية صالحة أسرة فيها فرده بالبصمة (صف واحد ساري على الأكثر)، ولكل أسرة رأس ساري واحد على الأكثر،
 * ولكل اقتراح مؤهل التزام واحد بحالته، ولا التزام غير محرَّر لاقتراح غير نشط (مبطل أو مرفوض أو معاد). وغير ذلك ok = false برمز خروج 1.
 */
export async function verifyHouseholds(
  db: DbOrTx,
  options: HouseholdsOptions = {}
): Promise<HouseholdsVerification> {
  const now = options.now ?? new Date();
  const apps = await applicationHouseholdFacts(db, options.env);
  const members = await db
    .select({
      householdId: householdMembers.householdId,
      hash: householdMembers.nationalIdHash,
      relation: householdMembers.relation,
      effectiveTo: householdMembers.effectiveTo,
    })
    .from(householdMembers);
  const householdCount = (await db.select({ id: households.id }).from(households)).length;
  const issues: HouseholdsIssue[] = [];
  const withId = apps.filter(app => app.headHash !== null);
  for (const app of withId) {
    if (app.householdId === null) {
      issues.push({ kind: "application_without_household", applicationId: app.id });
      continue;
    }
    const matches = members.filter(
      row => row.householdId === app.householdId && row.hash === app.headHash
    );
    if (!matches.length || matches.filter(row => row.effectiveTo === null).length > 1)
      issues.push({
        kind: "head_member_mismatch",
        applicationId: app.id,
        householdId: app.householdId,
      });
  }
  const activeHeads = new Map<number, number>();
  for (const row of members)
    if (row.relation === "head" && row.effectiveTo === null)
      activeHeads.set(row.householdId, (activeHeads.get(row.householdId) ?? 0) + 1);
  for (const [householdId, count] of Array.from(activeHeads.entries()).sort((a, b) => a[0] - b[0]))
    if (count > 1) issues.push({ kind: "multiple_active_heads", householdId });
  const planned = await plannedCommitments(
    db,
    new Map(apps.map(app => [app.id, app.householdId])),
    new Map(apps.map(app => [app.id, app.supportTypeId])),
    now
  );
  const commitments = await db
    .select({
      proposalId: benefitCommitments.proposalId,
      applicationId: benefitCommitments.applicationId,
      status: benefitCommitments.status,
      proposalStatus: applicationBenefitProposals.status,
    })
    .from(benefitCommitments)
    .leftJoin(
      applicationBenefitProposals,
      eq(applicationBenefitProposals.id, benefitCommitments.proposalId)
    );
  const byProposal = new Map(commitments.map(row => [row.proposalId, row]));
  for (const item of planned) {
    const found = byProposal.get(item.proposalId);
    if (!found)
      issues.push({
        kind: "commitment_missing",
        applicationId: item.applicationId,
        proposalId: item.proposalId,
      });
    else if (found.status !== item.status)
      issues.push({
        kind: "commitment_status_mismatch",
        applicationId: item.applicationId,
        proposalId: item.proposalId,
        expected: item.status,
        actual: found.status,
      });
  }
  for (const row of commitments) {
    if (
      row.status !== "released" &&
      row.proposalId !== null &&
      row.proposalStatus !== "proposed" &&
      row.proposalStatus !== "approved"
    )
      issues.push({
        kind: "commitment_for_inactive_proposal",
        applicationId: row.applicationId,
        proposalId: row.proposalId,
      });
  }
  return {
    mode: "households_verify",
    ok: issues.length === 0,
    checked: { applications: withId.length, households: householdCount, proposals: planned.length },
    issues,
  };
}
