import { DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  applicationEvaluations,
  committees,
  deliberationPackages,
  deliberationRounds,
  supportApplications,
} from "../../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../../test/db";
import type { Tx } from "../../workflow/contract";
import {
  DEFAULT_VOTE_POLICY,
  VOTE_SCORE_MAPPING,
  votePolicyIssues,
} from "@shared/workflow/votePolicy";
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import {
  councilSizeFor,
  councilSizeOf,
  loadMoreInformationRuleCheck,
  moreInformationRuleCheck,
  roundCouncilSizeBasis,
  scoreMappedFromSnapshot,
  votePolicyForVersion,
  votePolicySnapshotOf,
} from "./votePolicy";
import { tally } from "./tally";

describe("votePolicyForVersion: سياسة التصويت من workflowSchema المنشور", () => {
  it("NULL يعطي الافتراضي الآمن كاملًا بلا مشكلات", () => {
    expect(votePolicyForVersion({ workflowSchema: null })).toEqual({
      policy: { ...DEFAULT_VOTE_POLICY },
      issues: [],
    });
  });
  it("الحقول المضبوطة تُدمج فوق الافتراضي، ونمط النقاط بالقيم المعتمدة كامل", () => {
    const { policy, issues } = votePolicyForVersion({
      workflowSchema: {
        voting: {
          chairCastingVote: true,
          unanimityBasis: "all_present_eligible",
          scoreMapping: { ...VOTE_SCORE_MAPPING },
        },
      },
    });
    expect(issues).toEqual([]);
    expect(policy).toMatchObject({
      chairCastingVote: true,
      unanimityBasis: "all_present_eligible",
      quorumCountsRecused: false,
      moreInformationTieRule: "block",
      scoreMapping: VOTE_SCORE_MAPPING,
    });
  });
  it("قيمة غير مسموحة (حساب المتنحي في النصاب، نقاط مخترعة، أساس إجماع مجهول) تظهر مشكلة عربية فيرفض T14", () => {
    const { issues } = votePolicyForVersion({
      workflowSchema: {
        voting: {
          quorumCountsRecused: true,
          unanimityBasis: "half",
          scoreMapping: { unanimous: 20, majority: 15, minority: 0 },
        },
      },
    });
    expect(issues.length).toBe(3);
    expect(issues.join(" ")).toMatch(/حساب المتنحي في النصاب/);
    expect(issues.join(" ")).toMatch(/أساس الإجماع/);
    expect(issues.join(" ")).toMatch(/25 للإجماع و12 للأغلبية/);
    expect(issues.join(" ")).not.toMatch(/حd|W:d/);
  });
  it("workflowSchema غير صالح كليًا لا يرمي: يعود بالافتراضي ومعه المشكلة", () => {
    const result = votePolicyForVersion({ workflowSchema: "نص" });
    expect(result.policy).toEqual({ ...DEFAULT_VOTE_POLICY });
    expect(result.issues).toHaveLength(1);
    expect(
      votePolicyForVersion({
        workflowSchema: { completion: { windowDays: 3, reminderDaysBeforeDue: [5, 1] } },
      }).issues
    ).toHaveLength(1);
  });
  it("نمط النقاط من لقطة الجولة لا من النسخة الحالية", () => {
    expect(
      scoreMappedFromSnapshot({ ...DEFAULT_VOTE_POLICY, scoreMapping: VOTE_SCORE_MAPPING })
    ).toBe(true);
    expect(scoreMappedFromSnapshot(DEFAULT_VOTE_POLICY)).toBe(false);
    expect(scoreMappedFromSnapshot(null)).toBe(false);
    expect(scoreMappedFromSnapshot("x")).toBe(false);
  });
});

describe("councilSizeFor: N (voting-council-size)", () => {
  it("الحجم الرسمي إن ضُبط، وإلا العضويات السارية موسومة بالرمز", () => {
    expect(councilSizeFor({ officialSize: 7 }, 5)).toBe(7);
    expect(councilSizeFor({ officialSize: null }, 5)).toBe(5);
    expect(councilSizeOf({ officialSize: null }, 5)).toEqual({
      councilSize: 5,
      basis: "active_memberships",
      decisionCode: "voting-council-size",
    });
    expect(councilSizeOf({ officialSize: 7 }, 5)).toEqual({ councilSize: 7, basis: "official" });
  });
  it("لجنة بلا أعضاء أو حجم رسمي غير صالح: 0، فيرفض T14 بـ committee_empty ولا يُخترع N", () => {
    expect(councilSizeFor({ officialSize: null }, 0)).toBe(0);
    expect(councilSizeFor({ officialSize: 0 }, 5)).toBe(0);
    expect(councilSizeFor({ officialSize: -3 }, 5)).toBe(0);
    expect(councilSizeFor({ officialSize: 2.5 }, 5)).toBe(0);
  });
  it("الأساس يصل إلى tally فيوسم النصاب غير المكتمل بـ voting-council-size", () => {
    const size = councilSizeOf({ officialSize: null }, 5);
    const participants = [1, 2, 3, 4, 5].map(userId => ({
      userId,
      memberRole: "member" as const,
      attendance: userId <= 2 ? ("present" as const) : ("absent" as const),
      recusal: "none" as const,
      vote: "approve" as const,
    }));
    expect(
      tally({
        councilSize: size.councilSize,
        councilSizeBasis: size.basis,
        participants,
        policy: DEFAULT_VOTE_POLICY,
      })
    ).toMatchObject({ category: "quorum_not_met", decisionCode: "voting-council-size" });
  });
});

describe("أساس N مجمّد في لقطة الجولة (T14) ومقروء عند الإغلاق (T16)، بفشل مغلق", () => {
  it("votePolicySnapshotOf يحفظ الأساس بجانب السياسة، والسياسة تبقى كاملة عند votePolicyIssues", () => {
    const snapshot = votePolicySnapshotOf(DEFAULT_VOTE_POLICY, "active_memberships");
    expect(snapshot).toMatchObject({
      ...DEFAULT_VOTE_POLICY,
      councilSizeBasis: "active_memberships",
    });
    expect(votePolicyIssues(snapshot)).toEqual([]);
    expect(
      roundCouncilSizeBasis(
        { votePolicySnapshot: JSON.parse(JSON.stringify(snapshot)), councilSize: 5 },
        { officialSize: 5 }
      )
    ).toBe("active_memberships");
    expect(
      roundCouncilSizeBasis(
        {
          votePolicySnapshot: votePolicySnapshotOf(DEFAULT_VOTE_POLICY, "official"),
          councilSize: 5,
        },
        { officialSize: null }
      )
    ).toBe("official");
  });
  it("بلا أساس محفوظ: official فقط حين يطابق الحجم الرسمي الحالي N المحفوظ، وإلا active_memberships", () => {
    const round = { votePolicySnapshot: DEFAULT_VOTE_POLICY, councilSize: 7 };
    expect(roundCouncilSizeBasis(round, { officialSize: 7 })).toBe("official");
    expect(roundCouncilSizeBasis(round, { officialSize: 9 })).toBe("active_memberships");
    expect(roundCouncilSizeBasis(round, { officialSize: null })).toBe("active_memberships");
    expect(roundCouncilSizeBasis(round, null)).toBe("active_memberships");
    expect(
      roundCouncilSizeBasis({ votePolicySnapshot: null, councilSize: 7 }, { officialSize: 7 })
    ).toBe("official");
    expect(
      roundCouncilSizeBasis(
        { votePolicySnapshot: { councilSizeBasis: "nonsense" }, councilSize: 7 },
        { officialSize: 3 }
      )
    ).toBe("active_memberships");
  });
});

describe("moreInformationRuleCheck: voting-more-info-tie بكل بديل خلف الإعداد", () => {
  const categories: Array<RoundResultCategory | null> = [
    "unanimous",
    "majority",
    "minority",
    "unanimity_undetermined",
    "tie",
    "quorum_not_met",
    "no_eligible_voters",
    "incomplete",
    null,
  ];
  const table: Record<
    "block" | "tie_favors_more_information" | "procedural_no_vote",
    Record<string, "committee_vote" | "procedural" | "blocked">
  > = {
    block: {
      unanimous: "committee_vote",
      majority: "committee_vote",
      minority: "committee_vote",
      unanimity_undetermined: "committee_vote",
      tie: "blocked",
      quorum_not_met: "procedural",
      no_eligible_voters: "procedural",
      incomplete: "procedural",
      null: "blocked",
    },
    tie_favors_more_information: {
      unanimous: "committee_vote",
      majority: "committee_vote",
      minority: "committee_vote",
      unanimity_undetermined: "committee_vote",
      tie: "committee_vote",
      quorum_not_met: "procedural",
      no_eligible_voters: "procedural",
      incomplete: "procedural",
      null: "blocked",
    },
    procedural_no_vote: {
      unanimous: "committee_vote",
      majority: "committee_vote",
      minority: "committee_vote",
      unanimity_undetermined: "committee_vote",
      tie: "procedural",
      quorum_not_met: "procedural",
      no_eligible_voters: "procedural",
      incomplete: "procedural",
      null: "procedural",
    },
  };
  for (const [rule, expected] of Object.entries(table)) {
    it(`${rule}`, () => {
      for (const category of categories) {
        const result = moreInformationRuleCheck(
          { moreInformationTieRule: rule as keyof typeof table },
          category === null ? null : { category, packageId: 7 },
          { currentPackageId: category === null ? null : 7 }
        );
        const want = expected[String(category)];
        if (want === "blocked")
          expect(result, String(category)).toMatchObject({
            ok: false,
            stop: "decision_required",
            decisionCode: "voting-more-info-tie",
          });
        else expect(result, String(category)).toEqual({ ok: true, basis: want });
      }
    });
  }
  it("الافتراضي block في needs_represent: جولة أُغلقت بلا نصاب أو بلا مؤهلين أو دون اكتمال تقبل طلب المعلومات إجراءً، ولا تُوسم voting-more-info-tie", () => {
    for (const category of ["quorum_not_met", "no_eligible_voters", "incomplete"] as const)
      expect(
        moreInformationRuleCheck(
          DEFAULT_VOTE_POLICY,
          { category, packageId: 7 },
          { currentPackageId: 7 }
        )
      ).toEqual({ ok: true, basis: "procedural" });
    const none = moreInformationRuleCheck(DEFAULT_VOTE_POLICY, null, { currentPackageId: 7 });
    expect(none).toMatchObject({ ok: false, decisionCode: "voting-more-info-tie" });
    if (!none.ok) expect(none.messageAr).not.toMatch(/تعادل/);
  });
  it("أحدث جولة على حزمة غير سارية (بعد T18 أو T19) تُعامل كأن لا جولة: لا أساس تصويت من جولة قديمة", () => {
    const decided = { category: "majority" as const, packageId: 7 };
    expect(moreInformationRuleCheck(DEFAULT_VOTE_POLICY, decided, { currentPackageId: 7 })).toEqual(
      { ok: true, basis: "committee_vote" }
    );
    for (const currentPackageId of [8, null]) {
      const stale = moreInformationRuleCheck(DEFAULT_VOTE_POLICY, decided, { currentPackageId });
      expect(stale).toMatchObject({
        ok: false,
        stop: "decision_required",
        decisionCode: "voting-more-info-tie",
      });
      // الرسالة بعبارة الواجهة: «ملف عرض لم يعد ساريًا».
      if (!stale.ok) expect(stale.messageAr).toMatch(/لم يعد ساريًا/);
      expect(
        moreInformationRuleCheck({ moreInformationTieRule: "procedural_no_vote" }, decided, {
          currentPackageId,
        })
      ).toEqual({ ok: true, basis: "procedural" });
    }
    // جولة بلا معرّف حزمة مع حزمة سارية معلومة: لا يُفترض أنها على الحزمة الحالية.
    expect(
      moreInformationRuleCheck(
        DEFAULT_VOTE_POLICY,
        { category: "majority" },
        { currentPackageId: 7 }
      )
    ).toMatchObject({ ok: false });
    // الحزمة السارية إلزامية في النوع، فلا يُقبل أساس التصويت بلا تحقق منها.
    void (() =>
      // @ts-expect-error currentPackageId إلزامي.
      moreInformationRuleCheck(DEFAULT_VOTE_POLICY, { category: "majority", packageId: 1 }));
    void (() =>
      // @ts-expect-error currentPackageId إلزامي ولو مُرّر الكائن.
      moreInformationRuleCheck(DEFAULT_VOTE_POLICY, { category: "majority", packageId: 1 }, {}));
  });
  it("الافتراضي block: جولة 3 مقابل 2 تقبل طلب المعلومات، والتعادل يُحجب برسالة عربية", () => {
    expect(
      moreInformationRuleCheck(
        DEFAULT_VOTE_POLICY,
        { category: "majority", packageId: 7 },
        { currentPackageId: 7 }
      )
    ).toEqual({ ok: true, basis: "committee_vote" });
    const blocked = moreInformationRuleCheck(
      DEFAULT_VOTE_POLICY,
      { category: "tie", packageId: 7 },
      { currentPackageId: 7 }
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.messageAr).toMatch(/تعادلت الأصوات/);
      expect(blocked.messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
    }
  });
});

describeWithMysql(
  "loadMoreInformationRuleCheck على MySQL: voting-more-info-tie من أحدث جولة مغلقة والحزمة السارية",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    let committeeId: number;
    const tx = () => database.db as unknown as Tx;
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

    /** طلب في needs_represent بتقييم وحزمة سارية. */
    async function application() {
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `B1V-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: { fullName: "متقدم" },
        verifiedData: { fullName: "متقدم" },
        requestStatus: "submitted",
        verificationStatus: "complete",
        eligibilityStatus: "meets",
        deliberationStatus: "needs_represent",
        state: "ready_for_committee",
        assignedCaseWorkerId: seed.users.researcher,
        submittedAt: now(),
        stateVersion: 1,
      });
      const id = Number(created[0].insertId);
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
      return { id, evaluationId: Number(evaluation[0].insertId) };
    }
    async function packageFor(applicationId: number, evaluationId: number) {
      const pkg = await database.db.insert(deliberationPackages).values({
        applicationId,
        policyVersionId: seed.policyVersionId,
        evaluationId,
        dataRevision: 0,
        factsSnapshot: [],
        evidenceSummary: [],
        documentSummary: [],
        recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
        recommendedByUserId: seed.users.researcher,
        contentHash: "b".repeat(64),
      });
      return Number(pkg[0].insertId);
    }
    const closedRound = (
      applicationId: number,
      packageId: number,
      roundNumber: number,
      resultCategory: "quorum_not_met" | "tie" | "majority"
    ) =>
      database.db.insert(deliberationRounds).values({
        applicationId,
        roundNumber,
        committeeId,
        packageId,
        status: "closed",
        openKey: null,
        votePolicySnapshot: {},
        memberSnapshot: [{ userId: seed.users.committee_chair, memberRole: "chair" }],
        councilSize: 5,
        openedByUserId: seed.users.committee_chair,
        openedAt: now(),
        closedAt: now(),
        closedByUserId: seed.users.committee_chair,
        outcome: resultCategory === "majority" ? "decision_ready" : "needs_represent",
        resultCategory,
      });

    it("block: لا جولة مغلقة يُرفض voting-more-info-tie، وجولة quorum_not_met مغلقة على الحزمة السارية تُقبل إجراءً (فرع needs_represent في T20b)", async () => {
      const { id, evaluationId } = await application();
      const packageId = await packageFor(id, evaluationId);
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toMatchObject({
        ok: false,
        decisionCode: "voting-more-info-tie",
      });
      await closedRound(id, packageId, 1, "quorum_not_met");
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toEqual({
        ok: true,
        basis: "procedural",
      });
    });

    it("block: تعادل على الحزمة السارية يُرفض voting-more-info-tie، وtie_favors_more_information يقبله بأساس التصويت", async () => {
      const { id, evaluationId } = await application();
      const packageId = await packageFor(id, evaluationId);
      await closedRound(id, packageId, 1, "tie");
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toMatchObject({
        ok: false,
        stop: "decision_required",
        decisionCode: "voting-more-info-tie",
      });
      expect(
        await loadMoreInformationRuleCheck(tx(), id, {
          moreInformationTieRule: "tie_favors_more_information",
        })
      ).toEqual({ ok: true, basis: "committee_vote" });
    });

    it("جولة أغلبية على حزمة نُسخت (T18 أو T19) لا تُعد أساس تصويت، وأحدث جولة مغلقة هي المعتبرة لا أقدمها", async () => {
      const { id, evaluationId } = await application();
      const first = await packageFor(id, evaluationId);
      await closedRound(id, first, 1, "majority");
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toEqual({
        ok: true,
        basis: "committee_vote",
      });
      await database.db
        .update(deliberationPackages)
        .set({ supersededAt: now(), supersededReason: "returned_to_research" })
        .where(eq(deliberationPackages.id, first));
      const stale = await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY);
      expect(stale).toMatchObject({ ok: false, decisionCode: "voting-more-info-tie" });
      // الرسالة بعبارة الواجهة: «ملف عرض لم يعد ساريًا».
      if (!stale.ok) expect(stale.messageAr).toMatch(/لم يعد ساريًا/);
      // حزمة جديدة بلا جولة عليها: ما زالت الجولة القديمة غير معتبرة.
      const second = await packageFor(id, evaluationId);
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toMatchObject({
        ok: false,
        decisionCode: "voting-more-info-tie",
      });
      await closedRound(id, second, 2, "tie");
      expect(await loadMoreInformationRuleCheck(tx(), id, DEFAULT_VOTE_POLICY)).toMatchObject({
        ok: false,
        decisionCode: "voting-more-info-tie",
      });
      expect(
        await loadMoreInformationRuleCheck(tx(), id, {
          moreInformationTieRule: "procedural_no_vote",
        })
      ).toEqual({ ok: true, basis: "procedural" });
    });
  }
);
