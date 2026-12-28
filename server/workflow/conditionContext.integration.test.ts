/**
 * تحت قاعدة completed_at تكتب خطوة T11 أو T12 مرجع النسخة (versionReferenceDate =
 * candidate.referenceDate) في الخطوة نفسها؛ فالسياق الذي تقيّم به هو التاريخ الذي تكتبه، لا القديم في الصف قبلها. وإعادة التقييم بعدها
 * (reevaluateForPackage في T13/T18 وcommitteeEvaluationFor في T20) تحمّل التاريخ نفسه من الصف، فلا يختلف تقييم الحزمة عن إعادة تقييمها
 * حين يبدأ المحرك بقراءة ctx.referenceDate. على MySQL حقيقية وعبر الموجّهات الحقيقية.
 * لحظة التقييم المحفوظة (createdAt) هي now الخطوة لا ساعة قاعدة البيانات، فتعيد إعادة تقييم الحزمة التقييم بها ولو حُقن now.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import {
  applicationEvaluations,
  criteriaPolicyVersions,
  supportApplications,
  supportTypeVersionRules,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import type { EvaluationContext } from "../rules/v2/evaluate";

const spy = vi.hoisted(() => ({ contexts: [] as Array<EvaluationContext | undefined> }));
vi.mock("../rulesEngine", async importOriginal => {
  const actual = await importOriginal<typeof import("../rulesEngine")>();
  return {
    ...actual,
    evaluateEligibility: (...args: Parameters<typeof actual.evaluateEligibility>) => {
      spy.contexts.push(args[3]);
      return actual.evaluateEligibility(...args);
    },
  };
});
vi.setConfig({ testTimeout: 90_000 });

const { appRouter } = await import("../routers");
const { policyTemplates } = await import("../rulesEngine");
const { loadConditionContext } = await import("./conditionContext");
const { runTransitions } = await import("./executor");
const { step } = await import("./contract");
const { applyPolicyHandler } = await import("../routers/casework");
const { reevaluateForPackage } = await import("../domain/deliberation/packageContent");

function context(id: number, roles: Role[]): TrpcContext {
  const now = new Date();
  return {
    user: {
      id,
      openId: `cc-${id}`,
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
/** timestamp بلا كسور ثوانٍ: MySQL تقرّب أجزاء الثانية أو تقتطعها، فالتطابق في حدود ثانية (وتاريخ التقديم أقدم بيوم ونصف). */
const sameSecond = (a: Date | undefined, b: Date) =>
  expect(Math.abs(a!.getTime() - b.getTime())).toBeLessThan(1000);

describeWithMysql(
  "سياق الشروط بقاعدة completed_at: التاريخ المرجعي الذي تقيّم به الخطوة هو الذي تكتبه، وتقرؤه إعادة التقييم بعدها",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    let researcher: Caller;
    let v2: number;

    beforeEach(async () => {
      await database.reset();
      seed = await database.seed();
      spy.contexts.length = 0;
      researcher = appRouter.createCaller(
        context(seed.users.researcher, ["researcher"])
      ) as unknown as Caller;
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

    async function provisionalApplication() {
      const submittedAt = wholeSecond(-1.5 * DAY);
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `CC-${randomUUID().slice(0, 8)}`,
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
      });
      return { id: Number(created[0].insertId), submittedAt };
    }
    const appRow = async (id: number) =>
      (
        await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
      )[0];
    /** ما تحمّله إعادة التقييم بعد الخطوة (reevaluateForPackage وcommitteeEvaluationFor) من الصف المحفوظ. */
    const reloaded = (id: number, policyVersionId: number) =>
      database.db.transaction(tx =>
        loadConditionContext(tx, { id }, { policyVersionId, evaluationDate: new Date() })
      );

    it("T11 يكمل التحقق ويثبّت النسخة: السياق المقيَّم به يحمل التاريخ المرجعي المكتوب (لا تاريخ التقديم)، وتحمّل إعادة التقييم الشيء نفسه", async () => {
      const { id, submittedAt } = await provisionalApplication();
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: DATA,
        note: "تحقق مكتمل",
        documentChecks: [],
      });
      const row = await appRow(id);
      expect(row).toMatchObject({ verificationStatus: "complete", selectedPolicyVersionId: v2 });
      const written = row.versionReferenceDate!;
      expect(written.getTime()).toBeGreaterThan(submittedAt.getTime());
      const used = spy.contexts.at(-1)!;
      sameSecond(used.referenceDate, written);
      expect(used.evaluationDate).toBeInstanceOf(Date);
      sameSecond((await reloaded(id, v2)).referenceDate, written);
      const [evaluation] = await database.db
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
      expect(evaluation).toMatchObject({ policyVersionId: v2, changeKind: "version_reselected" });
    });

    it("T12 بتحقق غير مكتمل يحدّث المرجع المؤقت: السياق المقيَّم به هو المرجع المؤقت الجديد المكتوب، وإعادة التقييم تحمّله نفسه", async () => {
      const { id, submittedAt } = await provisionalApplication();
      await database.db
        .update(supportApplications)
        .set({ applicantData: { fullName: "متقدم" } })
        .where(eq(supportApplications.id, id));
      await researcher.casework.applyPolicyFacts({
        applicationId: id,
        note: "قراءة السياسة قبل اكتمال البيانات",
      });
      const row = await appRow(id);
      expect(row.verificationStatus).not.toBe("complete");
      expect(row.versionPinnedAt).toBeNull();
      const written = row.versionReferenceDate!;
      expect(written.getTime()).toBeGreaterThan(submittedAt.getTime());
      const used = spy.contexts.at(-1)!;
      sameSecond(used.referenceDate, written);
      sameSecond((await reloaded(id, v2)).referenceDate, written);
    });

    it("لحظة التقييم المحفوظة هي now الخطوة لا ساعة قاعدة البيانات: T12 بـ now محقون قبل نصف يوم يحفظ createdAt = now، وإعادة تقييم الحزمة تقيّم بها", async () => {
      const { id } = await provisionalApplication();
      const now = wholeSecond(-0.5 * DAY);
      await runTransitions(context(seed.users.researcher, ["researcher"]), {
        applicationId: id,
        steps: [step("apply_policy", { note: "قراءة السياسة بلحظة محقونة" }, applyPolicyHandler)],
        now,
      });
      expect(spy.contexts.at(-1)!.evaluationDate!.getTime()).toBe(now.getTime());
      const [evaluation] = await database.db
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
      expect(evaluation.createdAt.getTime()).toBe(now.getTime());
      await database.db.transaction(async tx =>
        reevaluateForPackage(tx, (await appRow(id)) as never, {
          policyVersionId: evaluation.policyVersionId,
          evaluationId: evaluation.id,
        })
      );
      expect(spy.contexts.at(-1)!.evaluationDate!.getTime()).toBe(now.getTime());
    });

    it("بلا تثبيت في الخطوة (قاعدة submitted_at أو نسخة مثبتة) يُقرأ التاريخ المرجعي من الصف المحفوظ كما هو", async () => {
      const { id, submittedAt } = await provisionalApplication();
      await database.db
        .update(supportApplications)
        .set({ versionSelectionRule: "submitted_at", versionPinnedAt: submittedAt })
        .where(eq(supportApplications.id, id));
      await researcher.applications.verify({
        applicationId: id,
        verifiedData: DATA,
        note: "تحقق",
        documentChecks: [],
      });
      expect(spy.contexts.at(-1)!.referenceDate!.getTime()).toBe(submittedAt.getTime());
    });
  }
);
