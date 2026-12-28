/**
 * البوابة المشتركة بين مرحلة اللجنة وبوابة العرض، ثم الجولة، ثم المجموع النهائي
 * بالإجراءات الحقيقية كلها على MySQL حقيقية: T12 (applyPolicyFacts) بمحرك v2 وقالب النفقة، وT13 بالبوابة من outputs، وT14 إلى T16
 * بموجّه اللجنة، وT20 أو T21 بقرار الرئيس. لا محاكاة لفحص ولا لمعالج.
 *   - 54 قبل التصويت: 54 + 25 ≥ 65 فيُعرض. والمجموع النهائي بالأغلبية 66 وبالإجماع 79 فيُعتمد، وبالأقلية 54 فلا اعتماد (القاعدة 13).
 *   - 33 قبل التصويت: 33 + 25 < 65 فلا يُحال (presentation_gate_below)، ويُسجَّل قرار عدم العرض (T21) بعد رأي الباحث.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import {
  applicationDecisions,
  applicationEvaluations,
  committeeMemberships,
  committees,
  criteriaPolicyVersions,
  supportApplications,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { appRouter } from "../routers";
import { policyTemplatesV2 } from "../rulesEngine";
import { preVoteScoreOf } from "../rules/v2/gate";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "./contract";

vi.setConfig({ testTimeout: 90_000 });

type Caller = Record<string, Record<string, (input: unknown) => Promise<any>>>;
const context = (id: number, roles: Role[]): TrpcContext => {
  const now = new Date();
  return {
    user: {
      id,
      openId: `gate-${id}`,
      name: "موظف",
      email: null,
      loginMethod: "password",
      role: "staff",
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: { headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } as TrpcContext;
};
const GATE = { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 };
/** 20 (دخل 2,500 في الشريحة الثانية) + 10 (أربعة معالين) + 10 (عمر 65) + 10 (إيجار) + 4 (مرض مزمن) = 54. والمبلغ 4 × 680 = 2,720 فوق الحد الأدنى. */
const AT_54 = {
  fullName: "متقدم",
  monthlyIncome: 2500,
  dependents: 4,
  age: 65,
  housingOwnership: "rent",
  healthStatus: "chronic",
};
/** 15 (دخل 5,000 في الشريحة الثالثة) + 10 (ثلاثة معالين) + 8 (عمر 45) + 0 + 0 = 33. والمبلغ 3 × 420 = 1,260 فوق الحد الأدنى، فالحجب بالنقاط وحدها. */
const AT_33 = {
  fullName: "متقدم",
  monthlyIncome: 5000,
  dependents: 3,
  age: 45,
  housingOwnership: "owned",
  healthStatus: "healthy",
};
const RECOMMENDATION = "توصية الباحث: درست الحالة وأوصي بعرضها على اللجنة بحسب بوابة العرض.";
const APPROVAL_REASON = "استوفت الحالة معيار النفقة بعد الدراسة وتصويت اللجنة.";
const REJECTION_REASON = "لم تستوفِ الحالة معيار النفقة بعد الدراسة وتصويت اللجنة.";

describeWithMysql(
  "البوابة المشتركة: بوابة العرض acceptance-threshold ثم الجولة ثم المجموع النهائي (v2، بالإجراءات الحقيقية)",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    let researcher: Caller;
    let chair: Caller;
    let voters: Array<[Caller, number]>;

    beforeEach(async () => {
      await database.reset();
      seed = await database.seed();
      await database.db
        .update(criteriaPolicyVersions)
        .set({
          ruleSchema: policyTemplatesV2.nafaqa,
          workflowSchema: {
            presentationGate: GATE,
            voting: { ...DEFAULT_VOTE_POLICY, scoreMapping: { ...VOTE_SCORE_MAPPING } },
          },
        })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const committeeId = (
        await database.db
          .select({ id: committees.id })
          .from(committees)
          .where(eq(committees.code, "main"))
      )[0].id;
      const since = new Date(Date.now() - 60_000);
      const members = [
        [seed.users.committee_chair, "chair"],
        [seed.users.committee_member, "member"],
        [seed.users.chair2, "member"],
      ] as const;
      await database.db.insert(committeeMemberships).values(
        members.map(([userId, memberRole]) => ({
          committeeId,
          userId,
          memberRole,
          effectiveFrom: since,
          grantedByUserId: seed.users.approval_authority,
          grantedAt: since,
          activeKey: `${committeeId}:${userId}`,
        }))
      );
      const callerOf = (userId: number, roles: Role[]) =>
        appRouter.createCaller(context(userId, roles)) as unknown as Caller;
      researcher = callerOf(seed.users.researcher, ["researcher"]);
      chair = callerOf(seed.users.committee_chair, ["committee_chair"]);
      voters = [
        [chair, seed.users.committee_chair],
        [callerOf(seed.users.committee_member, ["committee_member"]), seed.users.committee_member],
        [callerOf(seed.users.chair2, ["committee_chair"]), seed.users.chair2],
      ];
    });

    const latestCommitted = async (id: number) =>
      (
        await database.db
          .select()
          .from(applicationEvaluations)
          .where(
            and(
              eq(applicationEvaluations.applicationId, id),
              eq(applicationEvaluations.isPreliminary, 0)
            )
          )
          .orderBy(desc(applicationEvaluations.id))
          .limit(1)
      )[0];
    const appRow = async (id: number) =>
      (
        await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
      )[0];

    /** طلب مقدَّم بنسخة مثبتة وتحقق جارٍ، ثم T12 الحقيقي يقرأ السياسة v2 ويحفظ outputs. */
    async function studied(data: Record<string, unknown>) {
      const since = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `Q08-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: data,
        requestStatus: "submitted",
        verificationStatus: "in_progress",
        state: "under_review",
        submittedAt: since,
        versionPinnedAt: since,
        versionReferenceDate: since,
        versionSelectionRule: "submitted_at",
      });
      const id = Number(created[0].insertId);
      await researcher.casework.applyPolicyFacts({
        applicationId: id,
        note: "رأي الباحث بعد قراءة السياسة: النقاط قبل التصويت كما تظهر في التقييم.",
        idempotencyKey: randomUUID(),
      });
      return id;
    }

    /** ثم الجولة: إحالة (T13)، وفتح (T14)، وحضور وإفصاح وأصوات (T15)، وإغلاق (T16). */
    async function deliberated(id: number, values: Array<"approve" | "reject">) {
      const referred = await researcher.casework.referToCommittee({
        applicationId: id,
        recommendationText: RECOMMENDATION,
        recommendedAmount: 1500,
        idempotencyKey: randomUUID(),
      });
      const opened = await chair.committee.openRound({
        applicationId: id,
        packageId: referred.packageId,
        idempotencyKey: randomUUID(),
      });
      for (const [, userId] of voters)
        await chair.committee.recordAttendance({
          roundId: opened.roundId,
          userId,
          attendance: "present",
          idempotencyKey: randomUUID(),
        });
      for (const [caller] of voters)
        await caller.committee.disclose({
          roundId: opened.roundId,
          conflict: false,
          idempotencyKey: randomUUID(),
        });
      for (let index = 0; index < values.length; index += 1)
        await voters[index][0].committee.castVote({
          roundId: opened.roundId,
          packageId: referred.packageId,
          value: values[index],
          idempotencyKey: randomUUID(),
        });
      const closed = await chair.committee.closeRound({
        roundId: opened.roundId,
        idempotencyKey: randomUUID(),
      });
      return {
        roundId: opened.roundId as number,
        packageId: referred.packageId as number,
        category: closed.category as string,
      };
    }
    const decide = (
      id: number,
      roundId: number,
      result: "approved" | "rejected",
      applicantReasonAr: string
    ) =>
      chair.applications.decide({
        applicationId: id,
        roundId,
        result,
        decisionReason: "قرار الرئيس بحسب نتيجة الجولة والمجموع النهائي.",
        applicantReasonAr,
        idempotencyKey: randomUUID(),
      });

    it("54 قبل التصويت يُعرض (54 + 25 ≥ 65)، وبالأغلبية المجموع النهائي 66 (54 + 12) فيُعتمد", async () => {
      const id = await studied(AT_54);
      const evaluation = await latestCommitted(id);
      expect(evaluation).toMatchObject({ engineVersion: "2.0" });
      expect(preVoteScoreOf(evaluation)).toBe(54);
      const round = await deliberated(id, ["approve", "approve", "reject"]);
      expect(round.category).toBe("majority");
      // البوابة مجمّدة على التقييم المحال: 54 + 25 ≥ 65.
      expect(
        (
          await database.db
            .select()
            .from(applicationEvaluations)
            .where(eq(applicationEvaluations.id, evaluation.id))
        )[0].presentationGate
      ).toEqual({ ...GATE, mode: "score_reachable", preVoteScore: 54, reachable: true });
      await expect(decide(id, round.roundId, "approved", APPROVAL_REASON)).resolves.toMatchObject({
        success: true,
        transition: "record_decision",
      });
      const final = await latestCommitted(id);
      expect(Number(final.totalScore)).toBe(66);
      expect(final.outcome).toBe("eligible");
      expect(await appRow(id)).toMatchObject({
        requestStatus: "decided",
        deliberationStatus: "concluded",
      });
      expect(
        (
          await database.db
            .select()
            .from(applicationDecisions)
            .where(eq(applicationDecisions.applicationId, id))
        )[0]
      ).toMatchObject({ result: "approved", evaluationId: final.id });
    });

    it("وبالإجماع المجموع النهائي 79 (54 + 25) فيُعتمد", async () => {
      const id = await studied(AT_54);
      const round = await deliberated(id, ["approve", "approve", "approve"]);
      expect(round.category).toBe("unanimous");
      await expect(decide(id, round.roundId, "approved", APPROVAL_REASON)).resolves.toMatchObject({
        success: true,
      });
      expect(Number((await latestCommitted(id)).totalScore)).toBe(79);
    });

    it("وبالأقلية المجموع النهائي 54 فلا اعتماد (القاعدة 13 والحد 65)، ويُسجَّل الرفض", async () => {
      const id = await studied(AT_54);
      const round = await deliberated(id, ["approve", "reject", "reject"]);
      expect(round.category).toBe("minority");
      const refused = await decide(id, round.roundId, "approved", APPROVAL_REASON).then(
        () => null,
        (error: unknown) => error
      );
      expect(refused).not.toBeNull();
      expect(workflowCauseOf(refused)?.stops).toContain("decision_vote_mismatch");
      expect(
        await database.db
          .select()
          .from(applicationDecisions)
          .where(eq(applicationDecisions.applicationId, id))
      ).toEqual([]);
      await expect(decide(id, round.roundId, "rejected", REJECTION_REASON)).resolves.toMatchObject({
        success: true,
        transition: "record_decision",
      });
      const final = await latestCommitted(id);
      expect(Number(final.totalScore)).toBe(54);
      expect(final.outcome).not.toBe("eligible");
    });

    it("امتداد الرئيس لمصدر T21 لا يتعدى طلبًا تحت حد العرض فعلًا على تقييم حديث، ولرئيس بعضوية رئاسة سارية", async () => {
      const queueIds = async (caller: Caller) =>
        (
          (await caller.applications.reviewQueue(undefined)).items as Array<{
            application: { id: number };
          }>
        ).map(row => row.application.id);
      // فوق الحد ولم يُحل بعد: لا يراه الرئيس قبل الإحالة، ولا يظهر في طابوره.
      const above = await studied(AT_54);
      await expect(chair.applications.details({ applicationId: above })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        chair.applications.decisionContext({ applicationId: above })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      // تحت الحد: يراه الرئيس بعضوية رئاسة سارية في لجنة السياسة، ولا يراه حامل دور الرئيس بلا عضوية رئاسة (chair2 عضو في اللجنة).
      const below = await studied(AT_33);
      await expect(chair.applications.details({ applicationId: below })).resolves.toBeTruthy();
      expect(await queueIds(chair)).toEqual(expect.arrayContaining([below]));
      expect(await queueIds(chair)).not.toContain(above);
      await expect(
        voters[2][0].applications.details({ applicationId: below })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await queueIds(voters[2][0])).not.toContain(below);
      // تقييم قديم (تغيّرت البيانات بعده): لا يُبنى عليه قرار عدم العرض، فلا امتداد.
      await database.db
        .update(supportApplications)
        .set({ dataRevision: (await appRow(below)).dataRevision + 1 })
        .where(eq(supportApplications.id, below));
      await expect(chair.applications.details({ applicationId: below })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await queueIds(chair)).not.toContain(below);
    });

    it("33 قبل التصويت لا يُعرض (33 + 25 < 65): الإحالة presentation_gate_below، وقرار عدم العرض (T21) بعد رأي الباحث", async () => {
      const id = await studied(AT_33);
      expect(preVoteScoreOf(await latestCommitted(id))).toBe(33);
      const refused = await researcher.casework
        .referToCommittee({
          applicationId: id,
          recommendationText: RECOMMENDATION,
          idempotencyKey: randomUUID(),
        })
        .then(
          () => null,
          (error: unknown) => error
        );
      expect(workflowCauseOf(refused)?.stops).toContain("presentation_gate_below");
      // بوابة: الطلب غير المحال لا يقرؤه عضو اللجنة، ويقرؤه الرئيس (صاحب decision.record) لأنه مصدر T21.
      await expect(voters[1][0].applications.details({ applicationId: id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        chair.applications.decisionContext({ applicationId: id })
      ).resolves.toMatchObject({ roundId: null });
      const decided = await chair.applications.decide({
        applicationId: id,
        result: "ineligible",
        decisionReason: "لا يبلغ حد العرض ولو بأقصى نقاط التصويت.",
        applicantReasonAr: "لا تبلغ حالتك حد العرض على اللجنة بحسب معيار النفقة.",
        idempotencyKey: randomUUID(),
      });
      expect(decided).toMatchObject({
        success: true,
        transition: "record_non_presentation",
        axes: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
      });
      expect(
        (
          await database.db
            .select()
            .from(applicationDecisions)
            .where(eq(applicationDecisions.applicationId, id))
        )[0]
      ).toMatchObject({ result: "ineligible", basis: "presentation_gate" });
    });
  }
);
