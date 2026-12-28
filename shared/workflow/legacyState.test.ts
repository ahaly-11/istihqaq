import { describe, expect, it } from "vitest";
import {
  AXES_COMBINATION_COUNT,
  AXIS_KEYS,
  AXIS_VALUES,
  INITIAL_AXES,
  allAxesCombinations,
  applyAxisPatch,
  type Axes,
} from "./axes";
import { axisInvariantViolations } from "./axisInvariants";
import { deriveAwaiting } from "./awaiting";
import {
  DECISION_RESULTS,
  LEGACY_APPLICATION_STATES,
  approvalsRequiredFor,
  deriveLegacyState,
  eligibilityFromOutcome,
  grantFromProposals,
  legacyApprovalsRequiredFor,
  mapLegacyApplicationToAxes,
  type DecisionResult,
  type LegacyApplicationFacts,
} from "./legacyState";
import { applicationStateValues, supportApplications } from "../../drizzle/schema";

const RESULTS: Array<DecisionResult | null> = [null, ...DECISION_RESULTS];
const axes = (patch: Partial<Axes>) => applyAxisPatch(INITIAL_AXES, patch);

describe("المحاور: القيم والتركيبات", () => {
  it("عدد التركيبات يُولَّد من القيم نفسها: 5 × 5 × 4 × 6 × 6 × 4 × 7 × 4 = 403,200", () => {
    expect(AXES_COMBINATION_COUNT).toBe(403_200);
    let count = 0;
    for (const _ of allAxesCombinations()) count += 1;
    expect(count).toBe(AXES_COMBINATION_COUNT);
  });

  it("قيم enum الأعمدة في drizzle/schema.ts هي قيم المحاور نفسها، وstate بلا exception_review", () => {
    const columns = supportApplications as unknown as Record<
      string,
      { enumValues?: readonly string[] }
    >;
    const map = {
      request: "requestStatus",
      verification: "verificationStatus",
      eligibility: "eligibilityStatus",
      deliberation: "deliberationStatus",
      grant: "grantStatus",
      funding: "fundingStatus",
      payment: "paymentStatus",
      appeal: "appealStatus",
    } as const;
    for (const axis of AXIS_KEYS)
      expect(columns[map[axis]].enumValues, axis).toEqual([...AXIS_VALUES[axis]]);
    expect([...applicationStateValues]).toEqual([...LEGACY_APPLICATION_STATES]);
    expect(applicationStateValues as readonly string[]).not.toContain("exception_review");
  });

  it("applyAxisPatch يرفض قيمة غير معروفة ولا يعدّل الأصل", () => {
    const base = axes({ request: "submitted" });
    expect(() => applyAxisPatch(base, { request: "approved" as never })).toThrow();
    expect(applyAxisPatch(base, { verification: "complete" }).verification).toBe("complete");
    expect(base.verification).toBe("not_started");
  });
});

describe("اشتقاق الحالة القديمة deriveLegacyState", () => {
  it("خاصية: كاملة لكل تركيبة × كل نتيجة قرار، وتعيد قيمة من enum الجديد فقط", () => {
    const allowed = new Set<string>(LEGACY_APPLICATION_STATES);
    let checked = 0;
    for (const combo of allAxesCombinations()) {
      for (const result of RESULTS) {
        const state = deriveLegacyState(combo, result);
        if (!allowed.has(state))
          throw new Error(`حالة غير معروفة ${state} لـ ${JSON.stringify(combo)}`);
        checked += 1;
      }
    }
    expect(checked).toBe(AXES_COMBINATION_COUNT * RESULTS.length);
  });

  it("الترتيب الأول ينتصر كما في الجدول، وكل حالة قديمة قابلة للبلوغ", () => {
    expect(deriveLegacyState(INITIAL_AXES, null)).toBe("draft");
    expect(deriveLegacyState(axes({ request: "withdrawn" }), null)).toBe("closed");
    expect(
      deriveLegacyState(
        axes({ request: "administratively_closed", verification: "incomplete" }),
        null
      )
    ).toBe("closed");
    expect(deriveLegacyState(axes({ request: "decided" }), "exception_approved")).toBe("approved");
    expect(deriveLegacyState(axes({ request: "decided" }), "rejected")).toBe("rejected");
    expect(deriveLegacyState(axes({ request: "decided" }), "ineligible")).toBe("ineligible");
    expect(deriveLegacyState(axes({ request: "decided" }), null)).toBe("closed");
    expect(
      deriveLegacyState(
        axes({ request: "submitted", verification: "complete", deliberation: "awaiting_vote" }),
        null
      )
    ).toBe("committee_voting");
    expect(
      deriveLegacyState(
        axes({ request: "submitted", verification: "complete", eligibility: "meets" }),
        null
      )
    ).toBe("ready_for_committee");
    expect(
      deriveLegacyState(
        axes({ request: "submitted", verification: "complete", deliberation: "needs_represent" }),
        null
      )
    ).toBe("ready_for_committee");
    // القاعدة 5 تطابق stateAfterVerification: needs_review وineligible تعطيان under_review.
    expect(
      deriveLegacyState(
        axes({ request: "submitted", verification: "complete", eligibility: "needs_study" }),
        null
      )
    ).toBe("under_review");
    expect(
      deriveLegacyState(axes({ request: "submitted", verification: "incomplete" }), null)
    ).toBe("awaiting_documents");
    expect(
      deriveLegacyState(axes({ request: "submitted", verification: "conflicting" }), null)
    ).toBe("under_review");
    expect(deriveLegacyState(axes({ request: "submitted" }), null)).toBe("submitted");
    // بعد إعادة الفتح (T22): التحقق جارٍ والمداولة تحتاج إعادة عرض، فيبقى under_review كما تعرضه شاشة المتقدم.
    expect(
      deriveLegacyState(
        axes({
          request: "submitted",
          verification: "in_progress",
          deliberation: "needs_represent",
          eligibility: "needs_study",
          grant: "cancelled",
        }),
        null
      )
    ).toBe("under_review");
    const reached = new Set<string>();
    for (const combo of allAxesCombinations())
      for (const result of RESULTS) reached.add(deriveLegacyState(combo, result));
    expect([...reached].sort()).toEqual([...LEGACY_APPLICATION_STATES].sort());
  });
});

const facts = (patch: Partial<LegacyApplicationFacts>): LegacyApplicationFacts => ({
  state: "submitted",
  assignedCaseWorkerId: null,
  latestFinalEvaluationOutcome: null,
  earliestFinalEvaluationAt: null,
  latestDecisionResult: null,
  latestFinalDecision: null,
  hasOpenReopening: false,
  draftHasSubmission: false,
  proposals: [],
  ...patch,
});

describe("ربط الحالة القديمة بالمحاور", () => {
  const at = new Date("2026-09-01T10:00:00Z");
  it("كل حالة قديمة (ومعها exception_review) تُربط بمحاور يشتق منها state نفسه، بلا مخالفة ثوابت", () => {
    for (const state of [...LEGACY_APPLICATION_STATES, "exception_review" as const]) {
      for (const outcome of [
        null,
        "eligible",
        "ineligible",
        "needs_review",
        "incomplete",
      ] as const) {
        const decided = state === "approved" || state === "rejected" || state === "ineligible";
        const result: DecisionResult | null =
          state === "approved"
            ? "approved"
            : state === "rejected"
              ? "rejected"
              : state === "ineligible"
                ? "ineligible"
                : null;
        const mapping = mapLegacyApplicationToAxes(
          facts({
            state,
            latestFinalEvaluationOutcome: outcome,
            earliestFinalEvaluationAt: at,
            latestFinalDecision: decided ? { id: 9, result: result! } : null,
            latestDecisionResult: result,
          })
        );
        expect(mapping.state, `${state}/${outcome}`).toBe(
          deriveLegacyState(mapping.axes, decided ? result : null)
        );
        const expectedState =
          state === "exception_review" || state === "committee_voting" ? "under_review" : state;
        expect(mapping.state, state).toBe(expectedState);
        const violations = axisInvariantViolations(mapping.axes, {
          currentDecisionId: mapping.currentDecisionId,
          currentDecisionResult: decided ? result : null,
          openCompletionRequestCount: mapping.needsLegacyCompletionRequest ? 1 : 0,
          openCompletionDeadlineCount: 0,
          stopReasonCode: mapping.stopReasonCode,
        });
        expect(violations, `${state}/${outcome}`).toEqual([]);
      }
    }
  });

  it("جدول الربط تمامًا لكل صف", () => {
    expect(mapLegacyApplicationToAxes(facts({ state: "draft" }))).toMatchObject({
      axes: INITIAL_AXES,
      stopReasonCode: null,
      awaiting: { role: "applicant" },
    });
    expect(
      mapLegacyApplicationToAxes(facts({ state: "draft", draftHasSubmission: true })).stopReasonCode
    ).toBe("missing_data");
    expect(
      mapLegacyApplicationToAxes(
        facts({ state: "submitted", latestFinalEvaluationOutcome: "eligible" })
      ).axes
    ).toMatchObject({
      request: "submitted",
      verification: "not_started",
      eligibility: "undetermined",
    });
    expect(
      mapLegacyApplicationToAxes(
        facts({
          state: "awaiting_documents",
          latestDecisionResult: "more_information",
          latestFinalEvaluationOutcome: "needs_review",
        })
      )
    ).toMatchObject({
      axes: {
        verification: "incomplete",
        deliberation: "needs_represent",
        eligibility: "needs_study",
      },
      stopReasonCode: "missing_documents",
      needsLegacyCompletionRequest: true,
    });
    expect(
      mapLegacyApplicationToAxes(facts({ state: "awaiting_documents" })).axes.deliberation
    ).toBe("not_required");
    expect(
      mapLegacyApplicationToAxes(facts({ state: "under_review", hasOpenReopening: true })).axes
    ).toMatchObject({ verification: "in_progress", deliberation: "needs_represent" });
    expect(
      mapLegacyApplicationToAxes(
        facts({
          state: "ready_for_committee",
          latestFinalEvaluationOutcome: "eligible",
          earliestFinalEvaluationAt: at,
        })
      )
    ).toMatchObject({
      axes: { verification: "complete", eligibility: "meets", deliberation: "in_preparation" },
      completedAt: at,
      awaiting: { role: "committee_chair" },
    });
    expect(
      mapLegacyApplicationToAxes(
        facts({
          state: "approved",
          latestFinalDecision: { id: 4, result: "approved" },
          proposals: [{ status: "approved", approvalCount: 1, approvalsRequired: 2 }],
        })
      )
    ).toMatchObject({
      axes: { request: "decided", deliberation: "concluded", grant: "under_approval" },
      currentDecisionId: 4,
      awaiting: { role: "approval_authority" },
    });
    expect(
      mapLegacyApplicationToAxes(
        facts({ state: "rejected", latestFinalDecision: { id: 5, result: "rejected" } })
      )
    ).toMatchObject({ axes: { request: "decided", grant: "undetermined" }, currentDecisionId: 5 });
    expect(mapLegacyApplicationToAxes(facts({ state: "closed" })).axes).toMatchObject({
      request: "administratively_closed",
      deliberation: "not_required",
    });
    expect(mapLegacyApplicationToAxes(facts({ state: "committee_voting" }))).toMatchObject({
      axes: { verification: "in_progress", deliberation: "in_preparation" },
      state: "under_review",
    });
  });

  it("الأهلية من آخر تقييم غير مبدئي، والمنحة بأعلى رتبة بين الاقتراحات", () => {
    expect([
      eligibilityFromOutcome("eligible"),
      eligibilityFromOutcome("ineligible"),
      eligibilityFromOutcome("needs_review"),
      eligibilityFromOutcome("incomplete"),
      eligibilityFromOutcome(null),
    ]).toEqual(["meets", "does_not_meet", "needs_study", "undetermined", "undetermined"]);
    expect(grantFromProposals([])).toBe("undetermined");
    expect(
      grantFromProposals([
        { status: "rejected", approvalCount: 0, approvalsRequired: 2 },
        { status: "proposed", approvalCount: 0, approvalsRequired: 2 },
      ])
    ).toBe("proposed");
    expect(
      grantFromProposals([
        { status: "approved", approvalCount: 1, approvalsRequired: 2 },
        { status: "approved", approvalCount: 2, approvalsRequired: 2 },
      ])
    ).toBe("approved");
    expect(
      grantFromProposals([{ status: "approved", approvalCount: 0, approvalsRequired: 0 }])
    ).toBe("approved");
  });

  it("من ينتظر الطلب: المتقدم للمسودة والناقص، والرئيس للإعداد والتصويت، والباحث المسند غير ذلك", () => {
    expect(deriveAwaiting(INITIAL_AXES, { assignedCaseWorkerId: 3 })).toEqual({
      role: "applicant",
      userId: null,
    });
    expect(deriveAwaiting(axes({ request: "submitted" }), { assignedCaseWorkerId: 3 })).toEqual({
      role: "researcher",
      userId: 3,
    });
    expect(
      deriveAwaiting(axes({ request: "submitted", verification: "incomplete" }), {
        assignedCaseWorkerId: 3,
      })
    ).toEqual({ role: "applicant", userId: null });
    expect(
      deriveAwaiting(
        axes({ request: "submitted", verification: "complete", deliberation: "awaiting_decision" }),
        { assignedCaseWorkerId: 3 }
      ).role
    ).toBe("committee_chair");
    expect(
      deriveAwaiting(axes({ request: "decided", grant: "proposed" }), { assignedCaseWorkerId: 3 })
        .role
    ).toBe("committee_chair");
    expect(
      deriveAwaiting(axes({ request: "decided", appeal: "received" }), { assignedCaseWorkerId: 3 })
        .role
    ).toBe("approval_authority");
    expect(
      deriveAwaiting(axes({ request: "withdrawn" }), { assignedCaseWorkerId: 3 }).role
    ).toBeNull();
  });
});

describe("ثوابت المحاور I1-I9", () => {
  it("تكشف كل ثابت بمثال مخالف، ولا تخالف المسودة الأولية", () => {
    expect(axisInvariantViolations(INITIAL_AXES)).toEqual([]);
    const codes = (value: Axes, f = {}) => axisInvariantViolations(value, f).map(item => item.code);
    expect(codes(axes({ verification: "in_progress" }))).toContain("I1");
    expect(
      codes(axes({ request: "decided" }), { currentDecisionId: null, currentDecisionResult: null })
    ).toContain("I2");
    expect(
      codes(axes({ request: "submitted" }), {
        currentDecisionId: 3,
        currentDecisionResult: "approved",
      })
    ).toContain("I2");
    expect(
      codes(
        axes({ request: "submitted", verification: "in_progress", deliberation: "awaiting_vote" })
      )
    ).toContain("I3");
    expect(
      codes(
        axes({ request: "submitted", verification: "complete", deliberation: "awaiting_decision" }),
        { openCompletionRequestCount: 1 }
      )
    ).toContain("I3");
    expect(codes(axes({ request: "submitted", grant: "approved" }))).toContain("I4");
    expect(codes(axes({ request: "submitted", grant: "cancelled" }))).not.toContain("I4");
    expect(
      codes(axes({ request: "decided", grant: "approved" }), { currentDecisionResult: "rejected" })
    ).toContain("I4");
    expect(codes(axes({ request: "submitted", appeal: "received" }))).toContain("I5");
    expect(codes(axes({ request: "decided", payment: "approved" }))).toContain("I6");
    expect(
      codes(
        axes({
          request: "administratively_closed",
          verification: "complete",
          deliberation: "awaiting_vote",
        })
      )
    ).toContain("I7");
    expect(
      codes(axes({ request: "submitted", verification: "incomplete" }), {
        openCompletionRequestCount: 0,
        stopReasonCode: null,
      })
    ).toContain("I8");
    expect(
      codes(axes({ request: "submitted", verification: "incomplete" }), {
        openCompletionRequestCount: 0,
        stopReasonCode: "missing_documents",
      })
    ).not.toContain("I8");
    // I8 لطلب مقدَّم فقط: السحب (T03) والإغلاق الإداري (T09) يتركان التحقق ناقصًا بلا طلب استكمال مفتوح.
    for (const request of ["withdrawn", "administratively_closed"] as const)
      expect(
        codes(axes({ request, verification: "incomplete" }), {
          openCompletionRequestCount: 0,
          stopReasonCode: null,
        }),
        request
      ).not.toContain("I8");
    expect(codes(axes({ request: "withdrawn" }), { openCompletionDeadlineCount: 1 })).toContain(
      "I9"
    );
  });
});

describe("الاعتماد المزدوج معامل", () => {
  it("غير الثنائي اعتماد واحد لا صفر في المسار الحي، والربط التاريخي للهجرتين يبقى صفرًا", () => {
    expect([
      approvalsRequiredFor(1),
      approvalsRequiredFor(null),
      approvalsRequiredFor(undefined),
      approvalsRequiredFor(0),
    ]).toEqual([2, 2, 2, 1]);
    expect([
      legacyApprovalsRequiredFor(1),
      legacyApprovalsRequiredFor(null),
      legacyApprovalsRequiredFor(0),
    ]).toEqual([2, 2, 0]);
    expect(
      grantFromProposals([
        { status: "approved", approvalCount: 0, approvalsRequired: approvalsRequiredFor(0) },
      ])
    ).toBe("under_approval");
    expect(
      grantFromProposals([
        { status: "approved", approvalCount: 1, approvalsRequired: approvalsRequiredFor(0) },
      ])
    ).toBe("approved");
    expect(
      grantFromProposals([
        { status: "approved", approvalCount: 0, approvalsRequired: legacyApprovalsRequiredFor(0) },
      ])
    ).toBe("approved");
  });
});
