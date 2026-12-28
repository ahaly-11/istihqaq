/**
 * اختبار وصل versionPinOnCompletion في معالجَي T11 (applications.verify) وT12 (casework.applyPolicyFacts)
 * وكذلك insertEvaluation يحفظ outputs ناتج المحرك v2 ولو لم يمررها الكاتب (T11). على MySQL حقيقية وعبر الموجّه الحقيقي.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import {
  applicationEvaluations,
  criteriaPolicyVersions,
  supportApplications,
  supportTypeVersionRules,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { appRouter } from "../routers";
import { policyTemplates, policyTemplatesV2 } from "../rulesEngine";
import { preVoteScoreOf } from "../rules/v2/gate";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";

function context(id: number, roles: Role[]): TrpcContext {
  const now = new Date();
  return {
    user: {
      id,
      openId: `vp-${id}`,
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
}
const wholeSecond = (offsetMs = 0) => new Date(Math.floor((Date.now() + offsetMs) / 1000) * 1000);
const DAY = 24 * 60 * 60 * 1000;
const DATA = {
  fullName: "متقدم",
  monthlyIncome: 2500,
  dependents: 6,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "chronic",
};
type Caller = Record<string, Record<string, (input: unknown) => Promise<any>>>;

describeWithMysql(
  "تثبيت النسخة عند اكتمال التحقق (completed_at) في T11 وT12، ومخرجات v2 في T11",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    let researcher: Caller;
    let v2: number;

    beforeEach(async () => {
      await database.reset();
      seed = await database.seed();
      researcher = appRouter.createCaller(
        context(seed.users.researcher, ["researcher"])
      ) as unknown as Caller;
      // نسختان متعاقبتان للمنتج: البذرة [قبل يومين، أمس)، والثانية [أمس، ∞) بقاعدة التقديم نفسها (v1 غير متتبعة فيمر T11).
      const boundary = wholeSecond(-DAY);
      await database.db
        .update(criteriaPolicyVersions)
        .set({ effectiveFrom: wholeSecond(-2 * DAY), effectiveTo: boundary })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const [base] = await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      v2 = Number(
        (
          await database.db.insert(criteriaPolicyVersions).values({
            policyId: base.policyId,
            versionNumber: 2,
            status: "published",
            effectiveFrom: boundary,
            publishedAt: boundary,
            fieldSchema: base.fieldSchema,
            ruleSchema: policyTemplates.nafaqa,
            explanationSchema: { summary: "النسخة الثانية" },
            createdByUserId: seed.users.policy_officer,
            updatedByUserId: seed.users.policy_officer,
          })
        )[0].insertId
      );
      await database.db.insert(supportTypeVersionRules).values({
        supportTypeId: seed.supportTypeId,
        rule: "completed_at",
        effectiveFrom: wholeSecond(-3 * DAY),
        documentReference: "قرار اختبار completed_at",
        setByUserId: seed.users.policy_officer,
      });
    });

    /** طلب قُدّم قبل الحد على البذرة بقاعدة completed_at، فالاختيار مؤقت (versionPinnedAt فارغ) والتحقق جارٍ. */
    async function provisionalApplication(
      extra: Partial<typeof supportApplications.$inferInsert> = {}
    ) {
      const submittedAt = wholeSecond(-1.5 * DAY);
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `VP-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: DATA,
        requestStatus: "submitted",
        verificationStatus: "in_progress",
        state: "under_review",
        submittedAt,
        versionSelectionRule: "completed_at",
        versionReferenceDate: submittedAt,
        versionPinnedAt: null,
        ...extra,
      });
      return Number(created[0].insertId);
    }
    const appRow = async (id: number) =>
      (
        await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
      )[0];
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

    it("T11: اكتمال التحقق يثبّت النسخة السارية لحظته (الثانية)، ويقيّم عليها بـ version_reselected، ولا يعيد التثبيت بعده", async () => {
      const id = await provisionalApplication();
      const before = Date.now();
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: DATA,
        note: "تحقق مكتمل",
        documentChecks: [],
      });
      const row = await appRow(id);
      expect(row).toMatchObject({
        verificationStatus: "complete",
        selectedPolicyVersionId: v2,
        versionSelectionRule: "completed_at",
      });
      expect(row.versionPinnedAt).not.toBeNull();
      expect(row.versionPinnedAt!.getTime()).toBeGreaterThanOrEqual(
        Math.floor(before / 1000) * 1000
      );
      expect(row.versionReferenceDate?.getTime()).toBe(row.versionPinnedAt!.getTime());
      const evaluation = await latestCommitted(id);
      expect(evaluation).toMatchObject({ policyVersionId: v2, changeKind: "version_reselected" });

      // التثبيت لا يُكتب فوق تثبيت قائم، وإعادة التحقق لا تغيّر النسخة.
      const pinnedAt = row.versionPinnedAt!.getTime();
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: { ...DATA, monthlyIncome: 2400 },
        note: "تحقق ثانٍ",
        documentChecks: [],
      });
      const again = await appRow(id);
      expect(again.versionPinnedAt!.getTime()).toBe(pinnedAt);
      expect(again.selectedPolicyVersionId).toBe(v2);
      expect((await latestCommitted(id)).changeKind).toBe("changed_fact");
    });

    it("T11 بتحقق غير مكتمل (بيانات ناقصة): المرجع يبقى مؤقتًا (versionPinnedAt فارغ) ويتبع النسخة السارية الآن، فيرفض T14 بـ version_not_pinned حتى الاكتمال", async () => {
      const id = await provisionalApplication();
      const partial = { fullName: "متقدم", monthlyIncome: 2500 };
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: partial,
        note: "تحقق ناقص",
        documentChecks: [],
      });
      const row = await appRow(id);
      expect(row.verificationStatus).not.toBe("complete");
      expect(row).toMatchObject({
        selectedPolicyVersionId: v2,
        versionPinnedAt: null,
        versionSelectionRule: "completed_at",
      });
      expect((await latestCommitted(id)).policyVersionId).toBe(v2);
    });

    it("T12: قراءة السياسة التي تكمل التحقق تثبّت النسخة السارية لحظتها وتقيّم عليها", async () => {
      const id = await provisionalApplication();
      await researcher.casework.applyPolicyFacts({
        applicationId: id,
        note: "قراءة السياسة بعد التحقق",
      });
      const row = await appRow(id);
      expect(row).toMatchObject({ verificationStatus: "complete", selectedPolicyVersionId: v2 });
      expect(row.versionPinnedAt).not.toBeNull();
      expect(await latestCommitted(id)).toMatchObject({
        policyVersionId: v2,
        changeKind: "version_reselected",
      });
    });

    it("قاعدة submitted_at: T11 لا يغيّر النسخة المثبتة عند التقديم ولو سرت نسخة أحدث", async () => {
      const pinned = wholeSecond(-1.5 * DAY);
      const id = await provisionalApplication({
        versionSelectionRule: "submitted_at",
        versionPinnedAt: pinned,
      });
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: DATA,
        note: "تحقق",
        documentChecks: [],
      });
      const row = await appRow(id);
      expect(row).toMatchObject({
        selectedPolicyVersionId: seed.policyVersionId,
        verificationStatus: "complete",
      });
      expect(row.versionPinnedAt?.getTime()).toBe(pinned.getTime());
      expect(await latestCommitted(id)).toMatchObject({
        policyVersionId: seed.policyVersionId,
        changeKind: "changed_fact",
      });
    });

    it("T11 على نسخة v2 يحفظ outputs المحرك، فتعمل بوابة acceptance-threshold الحقيقية في T13 (presentation_gate_below لا بوابة null)", async () => {
      const id = await provisionalApplication({
        versionSelectionRule: "submitted_at",
        versionPinnedAt: wholeSecond(-1.5 * DAY),
      });
      await database.db
        .update(criteriaPolicyVersions)
        .set({
          ruleSchema: policyTemplatesV2.nafaqa,
          workflowSchema: {
            presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
          },
        })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const below = {
        fullName: "متقدم",
        monthlyIncome: 9000,
        dependents: 1,
        age: 25,
        housingOwnership: "owned",
        healthStatus: "healthy",
      };
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: below,
        note: "تحقق من الشاشة القديمة",
        documentChecks: [],
      });
      const evaluation = await latestCommitted(id);
      expect(evaluation).toMatchObject({ engineVersion: "2.0" });
      expect(evaluation.outputs).toMatchObject({
        schemaVersion: 2,
        eligibility: { preVoteDeterminate: true },
      });
      const preVote = preVoteScoreOf(evaluation);
      expect(preVote).not.toBeNull();
      expect(preVote! + 25).toBeLessThan(65);
      await database.db
        .update(supportApplications)
        .set({ verificationStatus: "complete" })
        .where(eq(supportApplications.id, id));
      const refused = await researcher.casework
        .referToCommittee({
          applicationId: id,
          recommendationText: "توصية الباحث: لا يبلغ الطلب حد العرض ولو بأقصى نقاط التصويت.",
          idempotencyKey: randomUUID(),
        })
        .catch(caught => caught);
      expect(workflowCauseOf(refused)?.stops).toContain("presentation_gate_below");
      expect((await appRow(id)).deliberationStatus).toBe("not_required");
    });

    it("no_decision_blockers يرفض مغلقًا صف v2 بلا مخرجاته (package_stale) بدل أن يقرأه «بلا رموز»", async () => {
      const id = await provisionalApplication({
        versionSelectionRule: "submitted_at",
        versionPinnedAt: wholeSecond(-1.5 * DAY),
      });
      await database.db
        .update(criteriaPolicyVersions)
        .set({ ruleSchema: policyTemplatesV2.nafaqa })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: DATA,
        note: "تحقق",
        documentChecks: [],
      });
      const evaluation = await latestCommitted(id);
      await database.db
        .update(applicationEvaluations)
        .set({ outputs: null })
        .where(eq(applicationEvaluations.id, evaluation.id));
      const { ENTRY_CHECKS } = await import("../workflow/entryChecks");
      const app = await appRow(id);
      const result = await database.db.transaction(async tx =>
        ENTRY_CHECKS.no_decision_blockers({
          tx,
          app,
          input: {},
          now: new Date(),
          config: {},
        } as never)
      );
      expect(result).toMatchObject({ ok: false, stops: ["package_stale"] });
    });
  }
);
