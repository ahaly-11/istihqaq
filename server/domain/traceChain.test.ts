/**
 * سلسلة التتبع: البناء النقي من الصفوف. الترتيب والربط
 * بالسابقة والفجوات المسماة وحدها، بلا قاعدة. والقراءة من الجداول مختبرة على MySQL في server/routers/audit.traceChain.integration.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  assembleTraceChain,
  TRACE_GAP_MESSAGES_AR,
  TRACE_LINK_KINDS,
  TRACE_LINK_KIND_LABELS_AR,
  type TraceChainRows,
  type TraceLink,
} from "./traceChain";

const at = (second: number) => new Date(Date.UTC(2026, 9, 1, 8, 0, second));
const kinds = (links: readonly TraceLink[]) => links.map(link => link.kind);
const LATIN = /[A-Za-z]/;

function rows(overrides: Partial<TraceChainRows> = {}): TraceChainRows {
  return {
    householdId: null,
    version: {
      id: 7,
      versionNumber: 2,
      status: "published",
      publishedAt: at(1),
      effectiveFrom: at(1),
      contentHash: "a".repeat(64),
    },
    sources: [],
    facts: [],
    evidence: [],
    evaluations: [],
    snapshots: [],
    decisions: [],
    packages: [],
    rounds: [],
    votes: [],
    itemDecisions: [],
    proposals: [],
    approvals: [],
    commitments: [],
    suspensions: [],
    appeals: [],
    sodExceptions: [],
    ...overrides,
  };
}
const source = (id: number, second: number) => ({
  id,
  sourceKey: `src_${id}`,
  title: `مصدر ${id}`,
  sectionLabel: null,
  clauseReference: null,
  originalText: "نص المصدر",
  institutionalInterpretation: "التفسير المعتمد",
  executionMode: "automatic",
  createdAt: at(second),
});

/** دورة واحدة بجولة: تقييم التحقق (11) في الحزمة، وتقييم القرار T20 (13)، وصوتان أحدهما مبطل، واقتراح باعتمادين والتزام. */
function cycleRows(): Partial<TraceChainRows> {
  return {
    householdId: 5,
    evaluations: [
      { id: 10, outcome: "needs_review", totalScore: "40.00", createdAt: at(10) },
      { id: 11, outcome: "eligible", totalScore: "70.00", createdAt: at(11) },
      { id: 13, outcome: "eligible", totalScore: "70.00", createdAt: at(30) },
    ],
    snapshots: [{ evaluationId: 11, membersCount: 5, dependentsCount: 4, childrenCount: 3 }],
    packages: [
      {
        id: 20,
        evaluationId: 11,
        contentHash: "b".repeat(64),
        supersededAt: null,
        createdAt: at(20),
      },
    ],
    rounds: [
      {
        id: 30,
        roundNumber: 1,
        status: "closed",
        outcome: "decision_ready",
        openedAt: at(21),
        closedAt: at(25),
      },
    ],
    votes: [
      {
        id: 41,
        roundId: 30,
        isCastingVote: 0,
        castAt: at(23),
        invalidatedAt: null,
        invalidationReason: null,
      },
      {
        id: 40,
        roundId: 30,
        isCastingVote: 0,
        castAt: at(22),
        invalidatedAt: at(23),
        invalidationReason: "changed_by_voter",
      },
    ],
    decisions: [
      {
        id: 50,
        result: "approved",
        basis: "committee_vote",
        evaluationId: 13,
        packageId: 20,
        roundId: 30,
        supersedesDecisionId: null,
        decidedAt: at(30),
      },
    ],
    proposals: [
      {
        id: 60,
        decisionId: 50,
        status: "approved",
        proposedAmount: "1000.00",
        codes: ["nafaqa-minimum-amount", "nafaqa-multiplier"],
        dualApprovalRequired: 1,
        createdAt: at(31),
      },
    ],
    approvals: [
      { id: 71, proposalId: 60, approvalOrder: 2, approvedAt: at(34) },
      { id: 70, proposalId: 60, approvalOrder: 1, approvedAt: at(33) },
    ],
    commitments: [
      {
        id: 80,
        proposalId: 60,
        status: "approved",
        source: "workflow",
        countedFrom: at(34),
        countedUntil: at(35),
        releasedAt: null,
        createdAt: at(31),
      },
    ],
  };
}

describe("سلسلة التتبع: البناء النقي", () => {
  it("الأنواع السبعة عشر بتسمياتها العربية بلا حرف لاتيني", () => {
    expect(TRACE_LINK_KINDS).toEqual([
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
    ]);
    for (const kind of TRACE_LINK_KINDS)
      expect(TRACE_LINK_KIND_LABELS_AR[kind], kind).not.toMatch(LATIN);
    for (const message of Object.values(TRACE_GAP_MESSAGES_AR)) expect(message).not.toMatch(LATIN);
  });

  it("رأس النسخة: مصدر ثم تفسيره لكل صف بـ id تصاعديًا ثم النسخة، وكل حلقة تشير إلى سابقتها مباشرة، والأولى بلا سابقة", () => {
    const { links, gaps } = assembleTraceChain(rows({ sources: [source(9, 3), source(4, 5)] }));
    expect(links.map(link => [link.kind, link.id])).toEqual([
      ["source", "ps:4"],
      ["interpretation", "ps:4:i"],
      ["source", "ps:9"],
      ["interpretation", "ps:9:i"],
      ["policy_version", 7],
    ]);
    expect(links[0].prevRef).toBeNull();
    for (let index = 1; index < links.length; index += 1)
      expect(links[index].prevRef).toEqual({
        kind: links[index - 1].kind,
        id: links[index - 1].id,
      });
    expect(links[1]).toMatchObject({
      at: at(5),
      details: { interpretation: "التفسير المعتمد", executionMode: "automatic" },
    });
    expect(links[4]).toMatchObject({
      at: at(1),
      details: { versionNumber: 2, contentHash: "a".repeat(64) },
    });
    expect(gaps).toEqual([]);
  });

  it("نسخة بلا مصدر: تبدأ السلسلة بالنسخة، وفجوتها «لا نص مصدر مسجل لهذه النسخة». وطلب بلا نسخة مثبتة بلا رأس ولا فجوة", () => {
    const { links, gaps } = assembleTraceChain(rows());
    expect(kinds(links)).toEqual(["policy_version"]);
    expect(gaps).toEqual([{ kind: "source", messageAr: "لا نص مصدر مسجل لهذه النسخة" }]);
    expect(assembleTraceChain(rows({ version: null }))).toEqual({ links: [], gaps: [] });
  });

  it("سلسلة التتبع: الحقائق بـ recordedAt ومنها المصحَّحة، بـ (at، id) تصاعديًا، والأولى superseded، وبلا value. والأدلة بعدها، والتاريخ الغائب بعد كل تاريخ", () => {
    const { links } = assembleTraceChain(
      rows({
        facts: [
          {
            id: 3,
            fieldKey: "monthlyIncome",
            valueKind: "verified",
            evidenceState: "verified",
            supersedesFactId: 2,
            recordedAt: at(9),
          },
          {
            id: 2,
            fieldKey: "monthlyIncome",
            valueKind: "declared",
            evidenceState: "declared",
            supersedesFactId: null,
            recordedAt: at(8),
          },
          {
            id: 1,
            fieldKey: "age",
            valueKind: "declared",
            evidenceState: "declared",
            supersedesFactId: null,
            recordedAt: at(9),
          },
        ],
        evidence: [
          {
            id: 6,
            evidenceType: "salary_certificate",
            state: "verified",
            reviewedAt: null,
            createdAt: null,
          },
          {
            id: 5,
            evidenceType: "identity",
            state: "received",
            reviewedAt: at(12),
            createdAt: at(11),
          },
        ],
      })
    );
    expect(links.slice(1).map(link => [link.kind, link.id])).toEqual([
      ["fact", 2],
      ["fact", 1],
      ["fact", 3],
      ["evidence", 5],
      ["evidence", 6],
    ]);
    expect(links[1].details).toEqual({
      fieldKey: "monthlyIncome",
      valueKind: "declared",
      evidenceState: "declared",
      supersedesFactId: null,
      superseded: true,
    });
    expect(links[3].details).toMatchObject({ supersedesFactId: 2, superseded: false });
    expect(links[4].details).toEqual({
      evidenceType: "identity",
      state: "received",
      reviewedAt: at(12).toISOString(),
    });
    for (const link of links.filter(link => link.kind === "fact"))
      expect(Object.keys(link.details)).not.toContain("value");
  });

  it("دورة بجولة: التقييم من الحزمة لا من القرار بأعداد لقطته، ثم الحزمة والجولة والأصوات ومنها المبطلة، ثم القرار والاقتراح والاعتمادات والالتزام", () => {
    const { links, gaps } = assembleTraceChain(rows(cycleRows()));
    expect(links.map(link => [link.kind, link.id])).toEqual([
      ["policy_version", 7],
      ["evaluation", 11],
      ["package", 20],
      ["round", 30],
      ["vote", 40],
      ["vote", 41],
      ["decision", 50],
      ["proposal", 60],
      ["approval", 70],
      ["approval", 71],
      ["commitment", 80],
    ]);
    const evaluation = links[1];
    // التقييمات خارج الدورات (10 قبل تقييم الحزمة) تُعد ولا تُعرض، وتقييم T20 (13) ليس حلقة.
    expect(evaluation.details).toEqual({
      outcome: "eligible",
      totalScore: "70.00",
      membersCount: 5,
      dependentsCount: 4,
      childrenCount: 3,
      supersededEvaluations: 1,
    });
    expect(links[4].details).toMatchObject({
      invalidatedAt: at(23).toISOString(),
      invalidationReason: "changed_by_voter",
    });
    expect(links[6].details).toEqual({
      result: "approved",
      basis: "committee_vote",
      supersedesDecisionId: null,
    });
    expect(links[7].details).toEqual({
      status: "approved",
      proposedAmount: "1000.00",
      pendingDecisionCodes: "nafaqa-minimum-amount,nafaqa-multiplier",
    });
    expect(links[10].details).toEqual({
      proposalId: 60,
      status: "approved",
      source: "workflow",
      countedFrom: at(34).toISOString(),
      countedUntil: at(35).toISOString(),
      releasedAt: null,
    });
    expect(gaps).toEqual([{ kind: "source", messageAr: TRACE_GAP_MESSAGES_AR.noSource }]);
    for (const link of links) expect(link.labelAr, link.kind).not.toMatch(LATIN);
  });

  it("أصوات الجولة المفتوحة لا تُعرض، وتُعرض بعد إغلاقها وحده", () => {
    const base = cycleRows();
    const open = assembleTraceChain(
      rows({ ...base, rounds: [{ ...base.rounds![0], status: "open", closedAt: null }] })
    );
    expect(kinds(open.links)).not.toContain("vote");
  });

  it("قرار T21 بلا جولة: دورته تقييم القرار ثم القرار، بلا حزمة ولا جولة ولا فجوة. وقرار legacy بلا حزمة يعطي فجوته", () => {
    const evaluations = [{ id: 11, outcome: "ineligible", totalScore: "10.00", createdAt: at(11) }];
    const t21 = assembleTraceChain(
      rows({
        sources: [source(1, 1)],
        evaluations,
        decisions: [
          {
            id: 50,
            result: "ineligible",
            basis: "presentation_gate",
            evaluationId: 11,
            packageId: null,
            roundId: null,
            supersedesDecisionId: null,
            decidedAt: at(20),
          },
        ],
      })
    );
    expect(kinds(t21.links)).toEqual([
      "source",
      "interpretation",
      "policy_version",
      "evaluation",
      "decision",
    ]);
    expect(t21.links[3].id).toBe(11);
    expect(t21.gaps).toEqual([]);
    const legacy = assembleTraceChain(
      rows({
        sources: [source(1, 1)],
        decisions: [
          {
            id: 51,
            result: "approved",
            basis: "legacy",
            evaluationId: null,
            packageId: null,
            roundId: null,
            supersedesDecisionId: null,
            decidedAt: at(20),
          },
        ],
      })
    );
    expect(kinds(legacy.links)).toEqual(["source", "interpretation", "policy_version", "decision"]);
    // الفجوة بعبارة الواجهة «قرار بلا ملف عرض».
    expect(legacy.gaps).toEqual([{ kind: "package", messageAr: "قرار بلا ملف عرض" }]);
  });

  it("سلسلة التتبع: دورتان بالترتيب الزمني، والإيقاف والاعتراض والاستثناء في موضعها الزمني: اعتراض قبل الاقتراح الثاني يقع قبله", () => {
    const base = cycleRows();
    const { links } = assembleTraceChain(
      rows({
        ...base,
        packages: [
          ...base.packages!,
          {
            id: 21,
            evaluationId: 14,
            contentHash: "c".repeat(64),
            supersededAt: null,
            createdAt: at(41),
          },
        ],
        evaluations: [
          ...base.evaluations!,
          { id: 14, outcome: "eligible", totalScore: "72.00", createdAt: at(40) },
        ],
        rounds: [
          ...base.rounds!,
          {
            id: 31,
            roundNumber: 2,
            status: "closed",
            outcome: "decision_ready",
            openedAt: at(42),
            closedAt: at(43),
          },
        ],
        // الدورة الثانية مدرجة أولًا في الصفوف: الترتيب بـ (decidedAt، id) لا بترتيب القراءة.
        decisions: [
          {
            id: 52,
            result: "approved",
            basis: "committee_vote",
            evaluationId: null,
            packageId: 21,
            roundId: 31,
            supersedesDecisionId: 50,
            decidedAt: at(44),
          },
          ...base.decisions!,
        ],
        proposals: [
          ...base.proposals!,
          {
            id: 61,
            decisionId: 52,
            status: "proposed",
            proposedAmount: "900.00",
            codes: [],
            dualApprovalRequired: 1,
            createdAt: at(47),
          },
        ],
        commitments: [
          ...base.commitments!,
          {
            id: 81,
            proposalId: 61,
            status: "pending_approval",
            source: "workflow",
            countedFrom: at(47),
            countedUntil: at(48),
            releasedAt: null,
            createdAt: at(47),
          },
        ],
        appeals: [
          {
            id: 90,
            type: "data_correction",
            status: "received",
            resolvedAt: null,
            filedAt: at(45),
          },
        ],
        suspensions: [{ id: 95, reason: "manual", liftedAt: null, raisedAt: at(36) }],
        sodExceptions: [
          { id: 99, keys: ["benefit_approver_reviewed"], transitionKey: "T25", createdAt: at(34) },
        ],
      })
    );
    expect(links.map(link => [link.kind, link.id])).toEqual([
      ["policy_version", 7],
      ["evaluation", 11],
      ["package", 20],
      ["round", 30],
      ["vote", 40],
      ["vote", 41],
      ["decision", 50],
      ["proposal", 60],
      ["approval", 70],
      ["approval", 71],
      ["commitment", 80],
      ["sod_exception", "sae:99"],
      ["suspension", 95],
      ["evaluation", 14],
      ["package", 21],
      ["round", 31],
      ["decision", 52],
      ["appeal", 90],
      ["proposal", 61],
      ["commitment", 81],
    ]);
    // التقييم 13 (T20 للدورة الأولى) ليس خارج الدورات، فلا يُعد في الثانية.
    expect(links[13].details.supersededEvaluations).toBe(0);
    expect(links[11]).toMatchObject({
      labelAr: expect.stringContaining("اعتماد المنفعة ممن راجع اقتراحها"),
      details: { keysAr: "اعتماد المنفعة ممن راجع اقتراحها", transitionKey: "T25" },
    });
    expect(links[11].details.keysAr).not.toMatch(LATIN);
    for (let index = 1; index < links.length; index += 1)
      expect(links[index].prevRef).toEqual({
        kind: links[index - 1].kind,
        id: links[index - 1].id,
      });
  });

  it("سلسلة التتبع: قرارا بنود في الجولة نفسها حلقتان بالترتيب بعد القرار، ويبقيان في دورتهما الأولى بعد إعادة الفتح وجولة ثانية", () => {
    const base = cycleRows();
    const { links } = assembleTraceChain(
      rows({
        ...base,
        rounds: [
          ...base.rounds!,
          {
            id: 31,
            roundNumber: 2,
            status: "closed",
            outcome: "decision_ready",
            openedAt: at(42),
            closedAt: at(43),
          },
        ],
        packages: [
          ...base.packages!,
          {
            id: 21,
            evaluationId: 14,
            contentHash: "c".repeat(64),
            supersededAt: null,
            createdAt: at(41),
          },
        ],
        evaluations: [
          ...base.evaluations!,
          { id: 14, outcome: "eligible", totalScore: "72.00", createdAt: at(40) },
        ],
        decisions: [
          ...base.decisions!,
          {
            id: 52,
            result: "approved",
            basis: "committee_vote",
            evaluationId: null,
            packageId: 21,
            roundId: 31,
            supersedesDecisionId: 50,
            decidedAt: at(44),
          },
        ],
        itemDecisions: [
          { id: 101, roundId: 30, itemsCount: 2, approvedTotal: "11900.00", createdAt: at(31) },
          { id: 100, roundId: 30, itemsCount: 2, approvedTotal: "14250.00", createdAt: at(31) },
          { id: 102, roundId: 99, itemsCount: 1, approvedTotal: "5.00", createdAt: at(31) },
        ],
      })
    );
    const firstCycle = links.slice(
      0,
      links.findIndex(link => link.kind === "evaluation" && link.id === 14)
    );
    expect(
      firstCycle
        .filter(link => link.kind === "item_decision")
        .map(link => [link.id, link.details.approvedTotal])
    ).toEqual([
      [100, "14250.00"],
      [101, "11900.00"],
    ]);
    expect(kinds(firstCycle).slice(-7)).toEqual([
      "decision",
      "item_decision",
      "item_decision",
      "proposal",
      "approval",
      "approval",
      "commitment",
    ]);
    expect(links.filter(link => link.kind === "item_decision")).toHaveLength(2);
  });

  it("سلسلة التتبع: الفجوات المسماة وحدها، ولا فجوة زائفة", () => {
    const proposal = (
      id: number,
      status: string,
      extra: Partial<TraceChainRows["proposals"][number]> = {}
    ) => ({
      id,
      decisionId: null,
      status,
      proposedAmount: "1000.00",
      codes: [],
      dualApprovalRequired: 1,
      createdAt: at(31),
      ...extra,
    });
    const withSources = { sources: [source(1, 1)] };
    // نفقة بلا أسرة: لا التزام ولا فجوة.
    expect(
      assembleTraceChain(rows({ ...withSources, proposals: [proposal(60, "proposed")] })).gaps
    ).toEqual([]);
    // اقتراح proposed لأسرة بلا التزام: فجوته. وreturned وrejected وinvalidated بلا التزام: لا فجوة.
    expect(
      assembleTraceChain(
        rows({ ...withSources, householdId: 5, proposals: [proposal(60, "proposed")] })
      ).gaps
    ).toEqual([{ kind: "commitment", messageAr: "اقتراح لأسرة بلا التزام" }]);
    expect(
      assembleTraceChain(
        rows({
          ...withSources,
          householdId: 5,
          proposals: [
            proposal(60, "returned"),
            proposal(61, "rejected"),
            proposal(62, "invalidated"),
          ],
        })
      ).gaps
    ).toEqual([]);
    // اقتراح approved بانتظار الاعتماد الثاني (under_approval) ليس فجوة اعتماد.
    expect(
      assembleTraceChain(
        rows({
          ...withSources,
          proposals: [proposal(60, "approved")],
          approvals: [{ id: 70, proposalId: 60, approvalOrder: 1, approvedAt: at(33) }],
        })
      ).gaps
    ).toEqual([]);
    expect(
      assembleTraceChain(rows({ ...withSources, proposals: [proposal(60, "approved")] })).gaps
    ).toEqual([]);
    // فجوات متعددة من النوع نفسه تُذكر مرة واحدة.
    const twoLegacy = assembleTraceChain(
      rows({
        ...withSources,
        decisions: [50, 51].map(id => ({
          id,
          result: "approved",
          basis: "legacy",
          evaluationId: null,
          packageId: null,
          roundId: null,
          supersedesDecisionId: null,
          decidedAt: at(id),
        })),
      })
    );
    expect(twoLegacy.gaps).toEqual([
      { kind: "package", messageAr: TRACE_GAP_MESSAGES_AR.decisionWithoutPackage },
    ]);
  });

  it("لا حقل ممنوع في التفاصيل: لا قيمة حقيقة ولا بيانات متقدم ولا بصمة ولا صحة فرد، وكل قيمة نص أو رقم أو منطقي أو فارغ", () => {
    const base = cycleRows();
    const { links } = assembleTraceChain(
      rows({
        ...base,
        sources: [source(1, 1)],
        facts: [
          {
            id: 2,
            fieldKey: "monthlyIncome",
            valueKind: "declared",
            evidenceState: "declared",
            supersedesFactId: null,
            recordedAt: at(8),
          },
        ],
        evidence: [
          {
            id: 5,
            evidenceType: "identity",
            state: "received",
            reviewedAt: null,
            createdAt: at(9),
          },
        ],
      })
    );
    for (const link of links) {
      for (const [name, value] of Object.entries(link.details)) {
        expect(
          [
            "applicantData",
            "verifiedData",
            "value",
            "nationalIdHash",
            "healthCondition",
            "fingerprintHash",
            "snapshot",
            "members",
            "url",
            "storageKey",
            "statement",
            "rationale",
            "note",
          ],
          `${link.kind}.${name}`
        ).not.toContain(name);
        expect(
          value === null || ["string", "number", "boolean"].includes(typeof value),
          `${link.kind}.${name}`
        ).toBe(true);
      }
    }
  });
});
