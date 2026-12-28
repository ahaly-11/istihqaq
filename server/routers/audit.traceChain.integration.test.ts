/**
 * سلسلة التتبع على MySQL حقيقية: audit.traceChain للمدقق وحده
 * بصف trace_chain في sensitive_access_log لكل استدعاء، وقراءة فقط عدا ذلك. الطلبات تمر بالمنفّذ الحقيقي (التقديم والتحقق والقرار والاقتراح
 * والاعتماد)، والحزمة والجولة بمثبّت decisionFixture. والأسرة تُكتب مباشرة في الاختبار، والالتزام يُكتب مباشرة كذلك، فلا يعتمد الاختبار على مسار
 * الأسرة ولا خطة المنفعة. وأحداث items_decided تُكتب مباشرة بشكل عقد قرار البنود (roundId وitems وapprovedTotal)، والاستثناء بكاتبه الوحيد recordSodExceptions.
 */
import { and, count, desc, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  applicationAppeals,
  applicationBenefitProposals,
  applicationDecisions,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  applicationHouseholdSnapshots,
  deliberationPackages,
  households,
  policySources,
  sensitiveAccessLog,
  supportApplications,
  systemAuditEvents,
} from "../../drizzle/schema";
import { ROLE_PERMISSIONS, ROLES, type Role } from "@shared/permissions";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { recordSodExceptions } from "../domain/sodExceptions";
import {
  TRACE_GAP_MESSAGES_AR,
  TRACE_PAYMENT_MESSAGE_AR,
  type TraceLink,
} from "../domain/traceChain";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { COMPLETE_DATA, actors, contextFor, key } from "./applicationFlow.contexts.support";
import {
  APPLICANT_REASON,
  APPROVAL_REASON,
  decisionFixture,
} from "./applicationFlow.decision.support";
import { auditRouter } from "./audit";
import { benefitsRouter } from "./benefits";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const RATIONALE = "اقتراح منفعة ثابتة بحسب قاعدة النسخة بعد القرار.";
const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";
const LATIN = /[A-Za-z]/;
const FORBIDDEN_KEYS = [
  "applicantData",
  "verifiedData",
  "nationalIdHash",
  "healthCondition",
  "fingerprintHash",
  "snapshot",
  "members",
  "value",
  "dataSnapshot",
  "factorResults",
  "url",
  "storageKey",
  "fileKey",
  "statement",
  "rationale",
  "note",
];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const kinds = (links: readonly TraceLink[]) => links.map(link => link.kind);
const expectLinked = (links: readonly TraceLink[]) => {
  expect(links[0]?.prevRef).toBeNull();
  for (let index = 1; index < links.length; index += 1)
    expect(links[index].prevRef, `${index}`).toEqual({
      kind: links[index - 1].kind,
      id: links[index - 1].id,
    });
};
/** كل المفاتيح في الإخراج بعمق. */
function deepKeys(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) deepKeys(item, into);
  else if (value && typeof value === "object" && !(value instanceof Date))
    for (const [name, inner] of Object.entries(value)) {
      into.push(name);
      deepKeys(inner, into);
    }
  return into;
}

describeWithMysql("سلسلة التتبع: audit.traceChain للمدقق وحده", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const audit = (id = seed.users.auditor, roles: Role[] = ["auditor"]) =>
    auditRouter.createCaller(contextFor(id, roles));
  const benefits = (id: number, roles: Role[]) =>
    benefitsRouter.createCaller(contextFor(id, roles));
  const traceRows = async () =>
    (
      await t.db
        .select({ total: count() })
        .from(sensitiveAccessLog)
        .where(eq(sensitiveAccessLog.resource, "trace_chain"))
    )[0].total;

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
    await fx.benefitRule();
  });

  const decide = (id: number, result: "approved" | "ineligible" = "approved") =>
    as.chair.decide({
      applicationId: id,
      result,
      decisionReason: "قرار موثق على نتيجة الجولة للاختبار.",
      applicantReasonAr: result === "approved" ? APPROVAL_REASON : APPLICANT_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
  const propose = (id: number) =>
    benefits(seed.users.researcher, ["researcher"]).propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    } as Parameters<ReturnType<typeof benefits>["propose"]>[0]);
  const review = (proposalId: number) =>
    benefits(seed.users.chair2, ["committee_chair"]).reviewProposal({
      proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
  const approve = (proposalId: number, proposalHash: string, userId: number) =>
    benefits(userId, ["approval_authority"]).recordApproval({
      proposalId,
      proposalHash,
      note: NOTE,
      idempotencyKey: key(),
    });
  const sources = async (total: number) => {
    for (let index = 1; index <= total; index += 1)
      await t.db.insert(policySources).values({
        policyVersionId: seed.policyVersionId,
        sourceKey: `referenceCases_${index}`,
        title: `البند ${index} من جداول السياسة`,
        institutionalInterpretation: `التفسير المعتمد للبند ${index}.`,
        originalText: `نص البند ${index}.`,
        createdByUserId: seed.users.policy_officer,
      });
  };
  const household = async (id: number) => {
    const householdId = Number(
      (await t.db.insert(households).values({ createdByUserId: seed.users.researcher }))[0].insertId
    );
    await t.db
      .update(supportApplications)
      .set({ householdId })
      .where(eq(supportApplications.id, id));
    return householdId;
  };
  /** حقيقة وتصحيحها ودليل، مكتوبة مباشرة بتواريخ متتابعة (casework.recordFact مختبر في مساره). */
  const factsOf = async (id: number) => {
    const base = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    const first = Number(
      (
        await t.db.insert(applicationFacts).values({
          applicationId: id,
          fieldKey: "monthlyIncome",
          fieldLabel: "إجمالي الدخل الشهري",
          valueKind: "declared",
          value: { value: 1000 },
          evidenceState: "declared",
          recordedByUserId: seed.users.researcher,
          recordedAt: base,
        })
      )[0].insertId
    );
    const second = Number(
      (
        await t.db.insert(applicationFacts).values({
          applicationId: id,
          fieldKey: "monthlyIncome",
          fieldLabel: "إجمالي الدخل الشهري",
          valueKind: "verified",
          value: { value: 1200 },
          evidenceState: "verified",
          supersedesFactId: first,
          changeKind: "correction",
          recordedByUserId: seed.users.researcher,
          recordedAt: new Date(base.getTime() + 1000),
        })
      )[0].insertId
    );
    const evidence = Number(
      (
        await t.db.insert(applicationEvidence).values({
          applicationId: id,
          factId: second,
          evidenceType: "salary_certificate",
          title: "تعريف بالراتب",
          state: "verified",
          reviewedByUserId: seed.users.researcher,
          reviewedAt: new Date(base.getTime() + 3000),
          createdAt: new Date(base.getTime() + 2000),
        })
      )[0].insertId
    );
    return { first, second, evidence };
  };

  /** دورة كاملة: تقديم، ثم تحقق، ثم حزمة وجولة مغلقة، ثم قرار، ثم أسرة، ثم اقتراح (والتزام من الوصل)، ثم مراجعة واعتمادان. */
  async function fullCycle(options: { household?: boolean } = {}) {
    const id = await fx.submitVerified();
    const facts = await factsOf(id);
    const { packageId, roundId } = await fx.closedRound(id);
    await decide(id);
    const householdId = options.household === false ? null : await household(id);
    const proposal = await propose(id);
    await review(proposal.proposalId);
    await approve(proposal.proposalId, proposal.proposalHash, seed.users.approval_authority);
    await approve(proposal.proposalId, proposal.proposalHash, seed.users.authority2);
    const [pkg] = await t.db
      .select()
      .from(deliberationPackages)
      .where(eq(deliberationPackages.id, packageId));
    const [decision] = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, id));
    return {
      id,
      facts,
      packageId,
      roundId,
      householdId,
      proposalId: proposal.proposalId,
      pkg,
      decision,
    };
  }

  it("سلسلة التتبع: دورة كاملة بحلقات مرتبة، وكل حلقة تشير إلى سابقتها بـ prevRef", async () => {
    await sources(2);
    const cycle = await fullCycle();
    // لقطة أسرة لتقييم الحزمة (يكتبها insertEvaluation في T11 لطلب له أسرة؛ هنا ربطت الأسرة بعد القرار فتُكتب مباشرة).
    await t.db.insert(applicationHouseholdSnapshots).values({
      applicationId: cycle.id,
      householdId: cycle.householdId!,
      evaluationId: cycle.pkg.evaluationId,
      snapshot: { version: 1, members: [] },
      membersCount: 5,
      dependentsCount: 4,
      childrenCount: 3,
    });
    const result = await audit().traceChain({ applicationId: cycle.id });
    const [app] = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, cycle.id));
    expect(result.application).toEqual({
      id: cycle.id,
      referenceCode: app.referenceCode,
      supportTypeName: "نفقة (بذرة)",
    });
    expect(kinds(result.links)).toEqual([
      "source",
      "interpretation",
      "source",
      "interpretation",
      "policy_version",
      "fact",
      "fact",
      "evidence",
      "evaluation",
      "package",
      "round",
      "vote",
      "decision",
      "proposal",
      "approval",
      "approval",
      "commitment",
    ]);
    expectLinked(result.links);
    const [firstSource] = await t.db
      .select({ id: policySources.id })
      .from(policySources)
      .where(eq(policySources.policyVersionId, seed.policyVersionId))
      .orderBy(policySources.id)
      .limit(1);
    expect(result.links.slice(0, 5).map(link => link.id)).toEqual([
      `ps:${firstSource.id}`,
      `ps:${firstSource.id}:i`,
      `ps:${firstSource.id + 1}`,
      `ps:${firstSource.id + 1}:i`,
      seed.policyVersionId,
    ]);
    // تقييم الدورة من الحزمة بأعداد لقطته، لا تقييم القرار T20.
    const evaluation = result.links.find(link => link.kind === "evaluation")!;
    expect(evaluation.id).toBe(cycle.pkg.evaluationId);
    expect(cycle.decision.evaluationId).not.toBe(cycle.pkg.evaluationId);
    expect(evaluation.details).toMatchObject({
      membersCount: 5,
      dependentsCount: 4,
      childrenCount: 3,
      supersededEvaluations: expect.any(Number),
    });
    expect(result.links.find(link => link.kind === "package")!.id).toBe(cycle.packageId);
    expect(result.links.find(link => link.kind === "round")!.id).toBe(cycle.roundId);
    expect(result.links.find(link => link.kind === "decision")!).toMatchObject({
      id: cycle.decision.id,
      details: { result: "approved", basis: "committee_vote" },
    });
    expect(result.links.find(link => link.kind === "proposal")!).toMatchObject({
      id: cycle.proposalId,
      details: { status: "approved" },
    });
    expect(result.links.at(-1)).toMatchObject({
      kind: "commitment",
      details: { proposalId: cycle.proposalId, status: "approved", source: "workflow" },
    });
    for (const link of result.links) expect(link.labelAr, link.kind).not.toMatch(LATIN);
    expect(result.gaps).toEqual([]);
    expect(result.payment).toEqual({ status: "not_created", messageAr: TRACE_PAYMENT_MESSAGE_AR });
  });

  it("سلسلة التتبع: الحقائق بـ recordedAt ومنها المصحَّحة: حلقتان بالترتيب، والأولى superseded، وبلا value", async () => {
    const id = await fx.submitVerified();
    const facts = await factsOf(id);
    const { links } = await audit().traceChain({ applicationId: id });
    const factLinks = links.filter(link => link.kind === "fact");
    expect(factLinks.map(link => link.id)).toEqual([facts.first, facts.second]);
    expect(factLinks[0].details).toEqual({
      fieldKey: "monthlyIncome",
      valueKind: "declared",
      evidenceState: "declared",
      supersedesFactId: null,
      superseded: true,
    });
    expect(factLinks[1].details).toMatchObject({
      supersedesFactId: facts.first,
      superseded: false,
    });
    expect(links.find(link => link.kind === "evidence")).toMatchObject({
      id: facts.evidence,
      details: {
        evidenceType: "salary_certificate",
        state: "verified",
        reviewedAt: expect.any(String),
      },
    });
    expect(JSON.stringify(links)).not.toContain("1200");
    // طلب لم يصل إلى قرار ينتهي عند حقائقه وأدلته.
    expect(kinds(links).at(-1)).toBe("evidence");
  });

  it("سلسلة التتبع: صف trace_chain في سجل الوصول لكل استدعاء، ولا كتابة غيره", async () => {
    const id = await fx.submitVerified();
    const events = async () =>
      (await t.db.select({ total: count() }).from(applicationEvents))[0].total;
    const systemEvents = async () =>
      (await t.db.select({ total: count() }).from(systemAuditEvents))[0].total;
    const before = { events: await events(), system: await systemEvents() };
    await audit().traceChain({ applicationId: id });
    await audit().traceChain({ applicationId: id });
    const rows = await t.db
      .select()
      .from(sensitiveAccessLog)
      .where(eq(sensitiveAccessLog.resource, "trace_chain"));
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({
        userId: seed.users.auditor,
        applicationId: id,
        resource: "trace_chain",
        resourceId: null,
        roundId: null,
        scope: "audit",
        allowed: 1,
      });
    expect({ events: await events(), system: await systemEvents() }).toEqual(before);
  });

  it("سلسلة التتبع: غير المدقق مرفوض بالصلاحية، والرفض في وسيط الصلاحية قبل الإجراء فلا يُكتب له صف، ولا audit.read لغير المدقق", async () => {
    const id = await fx.submitVerified();
    expect(ROLES.filter(role => ROLE_PERMISSIONS[role].includes("audit.read"))).toEqual([
      "auditor",
    ]);
    const others: Array<[number, Role[]]> = [
      [seed.users.applicant, ["applicant"]],
      [seed.users.proxy_applicant, ["proxy_applicant"]],
      [seed.users.researcher, ["researcher"]],
      [seed.users.committee_member, ["committee_member"]],
      [seed.users.committee_chair, ["committee_chair"]],
      [seed.users.approval_authority, ["approval_authority"]],
      [seed.users.policy_officer, ["policy_officer"]],
      [seed.users.finance, ["finance"]],
      [seed.users.system_admin, ["system_admin"]],
      [seed.users.system_admin, ["system_admin", "approval_authority"]],
    ];
    for (const [userId, roles] of others)
      await expect(
        audit(userId, roles).traceChain({ applicationId: id }),
        roles.join("+")
      ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    expect(await traceRows()).toBe(0);
    await audit().traceChain({ applicationId: id });
    expect(await traceRows()).toBe(1);
  });

  it("IDOR: طلب غير موجود NOT_FOUND بلا صف وصول، وسلسلة طلب لا تحمل حلقة طلب آخر", async () => {
    await expect(audit().traceChain({ applicationId: 99_999_999 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await traceRows()).toBe(0);
    const id = await fx.submitVerified();
    const other = await fx.submitVerified();
    const facts = await factsOf(other);
    const { links } = await audit().traceChain({ applicationId: id });
    expect(links.filter(link => link.kind === "fact" || link.kind === "evidence")).toEqual([]);
    expect(
      (await audit().traceChain({ applicationId: other })).links
        .filter(link => link.kind === "fact")
        .map(link => link.id)
    ).toEqual([facts.first, facts.second]);
  });

  it("سلسلة التتبع: دورتان بعد إعادة الفتح بالترتيب الزمني، واعتراض قبل الاقتراح الثاني يقع قبله، وقرارا بنود في الجولة نفسها حلقتان تبقيان في الدورة الأولى", async () => {
    const id = await fx.submitVerified();
    const first = await fx.closedRound(id);
    await decide(id);
    // قرار البنود مرتين في جولة القرار الساري، بشكل حدث items_decided في عقد قرار البنود.
    const itemsEvent = async (approvedAmount: string) =>
      Number(
        (
          await t.db.insert(applicationEvents).values({
            applicationId: id,
            actorUserId: seed.users.committee_chair,
            eventType: "items_decided",
            message: "سُجّل قرار البنود في جولة القرار.",
            metadata: {
              roundId: first.roundId,
              items: [
                {
                  itemId: 1,
                  decision: "approved",
                  approvedQuantity: null,
                  approvedAmount,
                  reasonAr: "البند ثابت بعرض سعر موثق.",
                },
              ],
              approvedTotal: approvedAmount,
            },
          })
        )[0].insertId
      );
    const itemsFirst = await itemsEvent("14250.00");
    const itemsSecond = await itemsEvent("11900.00");
    const firstProposal = await propose(id);
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار مع إبقاء تاريخه.",
      idempotencyKey: key(),
    });
    await t.raw.query(
      "UPDATE support_applications SET verificationStatus = 'complete' WHERE id = ?",
      [id]
    );
    const second = await fx.closedRound(id);
    await decide(id);
    const decisions = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, id))
      .orderBy(applicationDecisions.id);
    expect(decisions).toHaveLength(2);
    const appeal = Number(
      (
        await t.db.insert(applicationAppeals).values({
          applicationId: id,
          decisionId: decisions[1].id,
          type: "data_correction",
          status: "received",
          statement: "بياناتي في الدخل تحتاج تصحيحًا بمستند جديد.",
          filedByUserId: seed.users.applicant,
          filedAt: decisions[1].decidedAt,
        })
      )[0].insertId
    );
    await sleep(1100);
    const secondProposal = await propose(id);
    const { links } = await audit().traceChain({ applicationId: id });
    expect(
      links
        .filter(link => link.kind !== "source" && link.kind !== "interpretation")
        .map(
          link =>
            `${link.kind}:${["decision", "proposal", "appeal", "item_decision", "round"].includes(link.kind) ? link.id : ""}`
        )
    ).toEqual([
      "policy_version:",
      "evaluation:",
      "package:",
      `round:${first.roundId}`,
      "vote:",
      `decision:${decisions[0].id}`,
      `item_decision:${itemsFirst}`,
      `item_decision:${itemsSecond}`,
      `proposal:${firstProposal.proposalId}`,
      "evaluation:",
      "package:",
      `round:${second.roundId}`,
      "vote:",
      `decision:${decisions[1].id}`,
      `appeal:${appeal}`,
      `proposal:${secondProposal.proposalId}`,
    ]);
    expect(
      links.find(link => link.id === itemsSecond && link.kind === "item_decision")!.details
    ).toEqual({ roundId: first.roundId, itemsCount: 1, approvedTotal: "11900.00" });
    expect(
      links.find(link => link.kind === "decision" && link.id === decisions[1].id)!.details
    ).toMatchObject({ supersedesDecisionId: decisions[0].id });
    expect(
      links.find(link => link.kind === "proposal" && link.id === firstProposal.proposalId)!.details
    ).toMatchObject({ status: "invalidated" });
    expectLinked(links);
  });

  it("سلسلة التتبع: الفجوات المسماة وحدها: نسخة بلا مصدر، ونفقة بلا أسرة بلا فجوة التزام، واقتراح proposed لأسرة بلا التزام", async () => {
    const plain = await fullCycle({ household: false });
    const noSource = await audit().traceChain({ applicationId: plain.id });
    expect(kinds(noSource.links)[0]).toBe("policy_version");
    expect(noSource.gaps).toEqual([{ kind: "source", messageAr: "لا نص مصدر مسجل لهذه النسخة" }]);
    expect(kinds(noSource.links)).not.toContain("commitment");
    await sources(1);
    expect((await audit().traceChain({ applicationId: plain.id })).gaps).toEqual([]);
    // اقتراح proposed مكتوب مباشرة لطلب له أسرة، بلا صف التزام.
    const id = await fx.submitVerified();
    await household(id);
    await t.db.insert(applicationBenefitProposals).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      proposedAmount: "1000.00",
      status: "proposed",
      rationale: RATIONALE,
      createdByUserId: seed.users.researcher,
    });
    expect((await audit().traceChain({ applicationId: id })).gaps).toEqual([
      { kind: "commitment", messageAr: "اقتراح لأسرة بلا التزام" },
    ]);
  });

  it("سلسلة التتبع: لا فجوة زائفة: قرار T21 بلا حزمة، واقتراح approved بانتظار الاعتماد الثاني، واقتراح returned لأسرة بلا التزام. وقرار legacy بلا حزمة يعطي فجوته", async () => {
    await sources(1);
    // T21: تقييم الدورة = تقييم القرار، بلا حزمة ولا جولة ولا فجوة.
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    const t21 = await fx.submitVerified();
    const [latest] = await t.db
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, t21),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      )
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    await t.db.insert(applicationEvents).values({
      applicationId: t21,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message: "رأي الباحث: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      evaluationId: latest.id,
      metadata: {},
    });
    await decide(t21, "ineligible");
    const [t21Decision] = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, t21));
    expect(t21Decision).toMatchObject({ basis: "presentation_gate", packageId: null });
    const gate = await audit().traceChain({ applicationId: t21 });
    expect(kinds(gate.links).slice(-2)).toEqual(["evaluation", "decision"]);
    expect(gate.links.at(-2)!.id).toBe(t21Decision.evaluationId);
    expect(gate.gaps).toEqual([]);
    await fx.workflowSchema({});

    // اقتراح approved باعتماد واحد من اثنين (under_approval)، بلا أسرة.
    const awaiting = await fx.submitVerified();
    await fx.closedRound(awaiting);
    await decide(awaiting);
    const proposal = await propose(awaiting);
    await review(proposal.proposalId);
    await approve(proposal.proposalId, proposal.proposalHash, seed.users.approval_authority);
    expect((await audit().traceChain({ applicationId: awaiting })).gaps).toEqual([]);

    // اقتراح returned لأسرة بلا التزام.
    const returned = await fx.submitVerified();
    await household(returned);
    await t.db.insert(applicationBenefitProposals).values({
      applicationId: returned,
      policyVersionId: seed.policyVersionId,
      proposedAmount: "1000.00",
      status: "returned",
      rationale: RATIONALE,
      createdByUserId: seed.users.researcher,
    });
    expect((await audit().traceChain({ applicationId: returned })).gaps).toEqual([]);

    // قرار legacy بلا حزمة: فجوته.
    const legacy = await fx.submitVerified();
    await t.db.insert(applicationDecisions).values({
      applicationId: legacy,
      policyVersionId: seed.policyVersionId,
      result: "approved",
      decisionReason: "قرار قديم.",
      decidedByUserId: seed.users.approval_authority,
    });
    const legacyChain = await audit().traceChain({ applicationId: legacy });
    expect(legacyChain.gaps).toEqual([
      { kind: "package", messageAr: TRACE_GAP_MESSAGES_AR.decisionWithoutPackage },
    ]);
    expect(kinds(legacyChain.links).at(-1)).toBe("decision");
  });

  it("سلسلة التتبع: sod_exception_used يظهر حلقة واحدة في موضعها الزمني بأسمائه العربية والبطاقة، وصف طلب آخر وصف بلا طلب لا يظهران", async () => {
    await sources(1);
    const cycle = await fullCycle({ household: false });
    const other = await fx.submitVerified();
    const [app] = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, cycle.id));
    await sleep(1100);
    const recorded = await recordSodExceptions(t.db, {
      keys: ["benefit_approver_reviewed"],
      actorUserId: seed.users.approval_authority,
      entityType: "benefit_proposal",
      entityId: cycle.proposalId,
      applicationId: cycle.id,
      referenceCode: app.referenceCode,
      transitionKey: "T25",
      now: new Date(),
    });
    await recordSodExceptions(t.db, {
      keys: ["benefit_approver_reviewed"],
      actorUserId: seed.users.approval_authority,
      entityType: "benefit_proposal",
      entityId: null,
      applicationId: other,
      transitionKey: "T25",
      now: new Date(),
    });
    await recordSodExceptions(t.db, {
      keys: ["admin_self_roles"],
      actorUserId: seed.users.system_admin,
      entityType: "user",
      entityId: seed.users.system_admin,
      now: new Date(),
    });
    const { links } = await audit().traceChain({ applicationId: cycle.id });
    const exceptions = links.filter(link => link.kind === "sod_exception");
    expect(exceptions).toEqual([
      expect.objectContaining({
        id: `sae:${recorded!.auditEventId}`,
        details: { keysAr: "اعتماد المنفعة ممن راجع اقتراحها", transitionKey: "T25" },
      }),
    ]);
    expect(exceptions[0].details.keysAr).not.toMatch(LATIN);
    expect(exceptions[0].labelAr).not.toMatch(LATIN);
    // أحدث حلقة زمنيًا: بعد الاعتمادين.
    expect(kinds(links).slice(-3)).toEqual(["approval", "approval", "sod_exception"]);
    expectLinked(links);
  });

  it("مفاتيح الإخراج بلا الحقول الممنوعة (فحص بعمق)، ولا بيانات متقدم ولا قيمة حقيقة", async () => {
    await sources(1);
    const cycle = await fullCycle();
    const result = await audit().traceChain({ applicationId: cycle.id });
    const names = deepKeys(result);
    for (const name of FORBIDDEN_KEYS) expect(names, name).not.toContain(name);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(String(COMPLETE_DATA.fullName));
    expect(serialized).not.toContain("/files/");
  });

  it("audit.list يضيف applicationId لأحداث الطلبات وحدها، ولا يعيد metadata", async () => {
    const id = await fx.submitVerified();
    await recordSodExceptions(t.db, {
      keys: ["admin_self_roles"],
      actorUserId: seed.users.system_admin,
      entityType: "user",
      entityId: seed.users.system_admin,
      now: new Date(),
    });
    const { items } = await audit().list({ limit: 20 });
    const applicationItems = items.filter(item => item.source === "application");
    expect(applicationItems.length).toBeGreaterThan(0);
    for (const item of applicationItems) expect(item.applicationId).toBe(id);
    for (const item of items.filter(item => item.source === "system"))
      expect(item.applicationId).toBeNull();
    expect(deepKeys(items)).not.toContain("metadata");
  });
});
