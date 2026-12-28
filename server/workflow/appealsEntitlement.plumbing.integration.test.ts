/**
 * أساس على MySQL حقيقية عبر المنفّذ والموجّهات الحقيقية
 * 1) T20 بعد تفعيل مرحلة المنفعة: إشعار decision_recorded_appealable بالسبب والموعد، ومهلة appeal_window مفتوحة مربوطة بالإشعار، ومدة الاستحقاق
 *    من entitlement.months للاعتماد وحده (null = بلا مدة).
 * 2) القاعدة 8 محمّلة من الجداول (appealReviewer.ts): صاحب القرار والمصوّت والدارس والطرف ومن أعاد فتح القرار ممنوعون، وصاحب اعتماد
 *    مستقل مسموح؛ ومستلمو appeal_reviewers هم المسموحون وحدهم؛ وT28 بيد ممنوع FORBIDDEN sod_violation قبل «من».
 * 3) T22 بمصدر appeal: يشترط اعتراضًا مقبولًا على الطلب نفسه، ويكتب source وreopeningId، والقرار البديل يرتبط بالاعتراض (appealId
 *    وreplacementDecisionId) وبالأصل (supersedesDecisionId)، ويرفع علامة الإيقاف السارية.
 * 4): قراءة الرئيس لمصدر T21 بالامتداد وحده صف non_presentation_source في sensitive_access_log بالسماح، والرفض كذلك.
 * 5) علامة الإيقاف السارية تظهر للمتقدم «حان موعد إعادة التحقق» (القاعدة 6).
 * 6) سياق الشروط (conditionContext.ts): الأحكام السارية للنسخة المقيَّمة وحدها والحقائق غير المنسوخة والتاريخ المرجعي من الصف
 *    المحفوظ ولحظة التقييم ورموز السجل المفتوحة؛ وexpireAppealWindow (deadlines.ts) شرطية متساوية الأثر؛ ومهمة إعادة
 *    التحقق بمنشئ NULL (النظام) عبر ensureEffectTask.
 * 7): مهمة التصعيد لا تُغلق ولا تُلغى بـ casework.updateTask (يغلقها answerEscalation وحده)، فتبقى حاجبة.
 * 8): مرفق اعتراض لم يُقبل خارج ملف الطلب (evidence_validity وحواجب القرار النهائي)، ويدخله بقبول الاعتراض.
 * 9): applications.details للموظف بمرفقات الملف وحدها، فـ T11 بـ documentChecks مبنية منها ينجح، وبقبول الاعتراض يظهر ويُقبل.
 * 10): loadPolicyGuidance يعيد التفسير المعتمد لمفاتيح guidanceSourceKey في النسخة وحدها، بلا بيانات طلب.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDeadlines,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDocuments,
  applicationEvents,
  applicationEvaluations,
  applicationFacts,
  caseStudyTasks,
  criteriaPolicyVersions,
  grantSuspensions,
  humanJudgments,
  institutionalDecisions,
  policySources,
  sensitiveAccessLog,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import {
  COMPLETE_DATA,
  STUDY_NOTE,
  actors,
  contextFor,
  key,
  pdf,
} from "../routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "../routers/applicationFlow.decision.support";
import { appealOpenKey } from "@shared/workflow/appeals";
import { axesFromRow } from "@shared/workflow/axes";
import { reopenDecisionWithBenefitsHandler } from "../domain/decisionWorkflow";
import { openAppealReviewerError } from "./appealReviewer";
import { loadCaseworkActors } from "./entryChecks";
import { resolveRecipients } from "./recipients";
import { runTransitions } from "./executor";
import { step, workflowCauseOf, type LockedApplication } from "./contract";
import { loadConditionContext, loadPolicyGuidance } from "./conditionContext";
import { expireAppealWindow } from "./deadlines";
import { effectTaskKeys, ensureEffectTask } from "./effectTasks";
import { appRouter } from "../routers";
import { DECISION_REGISTER_SEEDS, seedRowValues } from "../domain/decisionRegister";
import { evidenceValidityCheck } from "../domain/evidenceValidity";
import { finalDecisionGuardError } from "../domain/decisionWorkflow";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import type { EntryCheckContext } from "./contract";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });

describeWithMysql(
  "أساس: مهلة الاعتراض والقاعدة 8 وإعادة الفتح بالاعتراض وسجل مصدر T21 وعلامة الإيقاف",
  () => {
    const t = useTestDatabase();
    let seed: MiniSeed;
    let as: ReturnType<typeof actors>;
    const fx = decisionFixture(
      () => t.db,
      () => seed
    );
    beforeEach(async () => {
      await t.reset();
      seed = await t.seed();
      as = actors(seed);
      await fx.grantMembership(seed.users.committee_chair, "chair");
      await fx.grantMembership(seed.users.committee_member, "member");
    });

    const approve = (id: number, roundId: number) =>
      as.chair.decide({
        applicationId: id,
        roundId,
        result: "approved",
        decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
        applicantReasonAr: APPROVAL_REASON,
        idempotencyKey: key(),
      } as Parameters<typeof as.chair.decide>[0]);
    const decided = async () => {
      const id = await fx.submitVerified();
      const { roundId } = await fx.closedRound(id);
      await approve(id, roundId);
      const [decision] = await t.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, id))
        .orderBy(desc(applicationDecisions.id))
        .limit(1);
      return { id, roundId, decision };
    };
    const fileAppealRow = async (
      applicationId: number,
      decisionId: number,
      status: "received" | "under_review" | "accepted" = "received"
    ) => {
      const created = await t.db.insert(applicationAppeals).values({
        applicationId,
        decisionId,
        type: "data_correction",
        status,
        statement: "بياناتي في الطلب غير صحيحة وأرفقت ما يثبت ذلك.",
        filedByUserId: seed.users.applicant,
        filedAt: new Date(),
        openKey: status === "accepted" ? null : appealOpenKey(applicationId),
      });
      return Number(created[0].insertId);
    };
    const locked = async (id: number): Promise<LockedApplication> => {
      const [row] = await t.db
        .select()
        .from(supportApplications)
        .where(eq(supportApplications.id, id));
      return { ...row, axes: axesFromRow(row) } as LockedApplication;
    };

    it("T20 بعد تفعيل مرحلة المنفعة: إشعار القرار بمهلة الاعتراض، والمهلة مفتوحة من الإرسال ومربوطة بالإشعار، والاستحقاق بلا مدة في النسخ القائمة وبمدتها حين تُعرّف", async () => {
      const { id, decision } = await decided();
      const [notice] = await t.db
        .select()
        .from(userNotifications)
        .where(
          and(
            eq(userNotifications.applicationId, id),
            eq(userNotifications.kind, "decision_recorded_appealable")
          )
        );
      expect(notice.body).toContain(APPROVAL_REASON);
      expect(notice.body).toContain("يحق لك الاعتراض حتى");
      expect(
        await t.db
          .select()
          .from(userNotifications)
          .where(
            and(
              eq(userNotifications.applicationId, id),
              eq(userNotifications.kind, "decision_recorded")
            )
          )
      ).toEqual([]);
      const [window] = await t.db
        .select()
        .from(applicationDeadlines)
        .where(
          and(
            eq(applicationDeadlines.applicationId, id),
            eq(applicationDeadlines.kind, "appeal_window")
          )
        );
      expect(window).toMatchObject({
        status: "open",
        openKey: `${id}:appeal_window`,
        basisNotificationId: notice.id,
        policySnapshot: { windowDays: 30, clockStart: "decision_notification_sent" },
      });
      // 30 يومًا من الإرسال إلى نهاية يوم الرياض: بين 30 و31 يومًا من الآن.
      const days = (window.dueAt.getTime() - window.startsAt.getTime()) / 86_400_000;
      expect(days).toBeGreaterThan(30);
      expect(days).toBeLessThanOrEqual(31);
      expect(decision).toMatchObject({
        entitlementStart: null,
        entitlementEnd: null,
        appealId: null,
      });

      await fx.workflowSchema({ entitlement: { months: 12, reverificationLeadDays: null } });
      const { decision: withEntitlement } = await decided();
      expect(withEntitlement.entitlementStart).toBeInstanceOf(Date);
      expect(withEntitlement.entitlementEnd).toBeInstanceOf(Date);
      const months =
        (withEntitlement.entitlementEnd!.getFullYear() -
          withEntitlement.entitlementStart!.getFullYear()) *
          12 +
        withEntitlement.entitlementEnd!.getMonth() -
        withEntitlement.entitlementStart!.getMonth();
      expect([11, 12]).toContain(months);
    });

    it("القاعدة 8 من الجداول: صاحب القرار والمصوّت والدارس والطرف ومن أعاد الفتح ممنوعون، والمستلمون المسموحون وحدهم، وT28 بيد ممنوع FORBIDDEN", async () => {
      const { id, decision } = await decided();
      const appealId = await fileAppealRow(id, decision.id);
      const app = await locked(id);
      const errorFor = (userId: number) =>
        t.db.transaction(tx => openAppealReviewerError(tx, userId, app, loadCaseworkActors));
      expect(await errorFor(seed.users.committee_chair)).toContain("صاحب القرار");
      expect(await errorFor(seed.users.committee_member)).toContain("صوّت");
      expect(await errorFor(seed.users.researcher)).toContain("درس");
      expect(await errorFor(seed.users.applicant)).toContain("صاحب الطلب");
      expect(await errorFor(seed.users.approval_authority)).toBeNull();
      expect(await errorFor(seed.users.authority2)).toBeNull();
      const reviewers = () =>
        t.db.transaction(tx =>
          resolveRecipients("appeal_reviewers", {
            tx,
            app: {
              id,
              applicantUserId: app.applicantUserId,
              submittedByUserId: app.submittedByUserId,
              assignedCaseWorkerId: app.assignedCaseWorkerId,
            },
            actorUserId: seed.users.applicant,
          })
        );
      expect((await reviewers()).sort()).toEqual(
        [seed.users.approval_authority, seed.users.authority2].sort()
      );
      // من أعاد فتح القرار الذي أنتج القرار المعترض عليه (الافتراض الأشد) يخرج من المراجعين ومن المستلمين.
      await t.db.insert(applicationDecisionReopenings).values({
        applicationId: id,
        originalDecisionId: decision.id,
        requestReason: "إعادة فتح سابقة أنتجت القرار المعترض عليه.",
        status: "closed",
        requestedByUserId: seed.users.authority2,
        reopenedByUserId: seed.users.authority2,
        closedAt: new Date(),
        replacementDecisionId: decision.id,
      });
      expect(await errorFor(seed.users.authority2)).toContain("أعاد فتح");
      expect(await reviewers()).toEqual([seed.users.approval_authority]);
      // T28 بيد صاحب القرار الممنوع: فصل الواجبات قبل «من» (المحور ما زال none لأن الصف أُدرج مباشرة)، وبلا كتابة.
      const blocked = await runTransitions(
        contextFor(seed.users.authority2, ["approval_authority"]),
        {
          applicationId: id,
          idempotencyKey: key(),
          steps: [step("start_appeal_review", { appealId } as never, async () => ({}))],
        }
      ).catch(error => error);
      expect(blocked).toMatchObject({ code: "FORBIDDEN" });
      expect(workflowCauseOf(blocked)).toMatchObject({ stops: ["sod_violation"] });
      // بلا اعتراض مفتوح لا مستلمين.
      await t.db
        .update(applicationAppeals)
        .set({ status: "rejected", openKey: null })
        .where(eq(applicationAppeals.id, appealId));
      expect(await reviewers()).toEqual([]);
    });

    it("T22 بمصدر appeal: يشترط اعتراضًا مقبولًا على الطلب نفسه، ويكتب source وreopeningId، والقرار البديل يرتبط بالاعتراض والأصل", async () => {
      const { id, decision } = await decided();
      const pending = await fileAppealRow(id, decision.id, "under_review");
      const authority = contextFor(seed.users.approval_authority, ["approval_authority"]);
      const reopen = (appealId: number) =>
        runTransitions(authority, {
          applicationId: id,
          idempotencyKey: key(),
          steps: [
            step(
              "reopen_decision",
              { reason: "قبول الاعتراض على صحة البيانات.", source: "appeal", appealId },
              reopenDecisionWithBenefitsHandler
            ),
          ],
        });
      // اعتراض غير مقبول، أو لطلب آخر: خطأ داخلي يلغي المعاملة كلها.
      await expect(reopen(pending)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      const other = await decided();
      const foreign = await fileAppealRow(other.id, other.decision.id, "accepted");
      await expect(reopen(foreign)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(
        await t.db
          .select()
          .from(applicationDecisionReopenings)
          .where(eq(applicationDecisionReopenings.applicationId, id))
      ).toEqual([]);
      await t.db
        .update(applicationAppeals)
        .set({
          status: "accepted",
          openKey: null,
          resolvedAt: new Date(),
          resolvedByUserId: seed.users.approval_authority,
        })
        .where(eq(applicationAppeals.id, pending));
      // علامة إيقاف سارية على القرار الأصل: يرفعها القرار البديل (periodic.ts liftSuspensionsOnDecision).
      await t.db.insert(grantSuspensions).values({
        applicationId: id,
        decisionId: decision.id,
        reason: "entitlement_ended",
        raisedAt: new Date(),
        activeKey: String(id),
      });
      await reopen(pending);
      const [reopening] = await t.db
        .select()
        .from(applicationDecisionReopenings)
        .where(eq(applicationDecisionReopenings.applicationId, id));
      expect(reopening).toMatchObject({
        source: "appeal",
        status: "open",
        originalDecisionId: decision.id,
      });
      expect(
        (await t.db.select().from(applicationAppeals).where(eq(applicationAppeals.id, pending)))[0]
      ).toMatchObject({ reopeningId: reopening.id, replacementDecisionId: null });
      // إعادة الفتح بإجراء موظف (applications.reopenDecision) تبقى staff.
      expect(
        await t.db
          .select({ source: applicationDecisionReopenings.source })
          .from(applicationDecisionReopenings)
          .where(eq(applicationDecisionReopenings.applicationId, other.id))
      ).toEqual([]);

      // إعادة الدراسة ثم جولة جديدة ثم القرار البديل.
      const [evaluation] = await t.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
        .orderBy(desc(applicationEvaluations.id))
        .limit(1);
      expect(evaluation).toBeDefined();
      await as.researcher.verify({
        applicationId: id,
        verifiedData: {
          fullName: "متقدم اختبار",
          monthlyIncome: 1000,
          dependents: 4,
          age: 45,
          housingOwnership: "rent",
          healthStatus: "healthy",
        },
        note: "إعادة التحقق بعد قبول الاعتراض على صحة البيانات.",
        documentChecks: [],
        idempotencyKey: key(),
      });
      // إعادة الفتح بقبول اعتراض مفتوحة: تقييم T11 changeKind = appeal (appealReopeningChangeKind موصولة في T11 وT12).
      const [restudy] = await t.db
        .select()
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
        .orderBy(desc(applicationEvaluations.id))
        .limit(1);
      expect(restudy.changeKind).toBe("appeal");
      expect(restudy.id).toBeGreaterThan(evaluation.id);
      const { roundId } = await fx.closedRound(id);
      await approve(id, roundId);
      const [replacement] = await t.db
        .select()
        .from(applicationDecisions)
        .where(eq(applicationDecisions.applicationId, id))
        .orderBy(desc(applicationDecisions.id))
        .limit(1);
      expect(replacement).toMatchObject({ appealId: pending, supersedesDecisionId: decision.id });
      expect(
        (await t.db.select().from(applicationAppeals).where(eq(applicationAppeals.id, pending)))[0]
      ).toMatchObject({ replacementDecisionId: replacement.id });
      expect(
        (
          await t.db.select().from(grantSuspensions).where(eq(grantSuspensions.applicationId, id))
        )[0]
      ).toMatchObject({
        activeKey: null,
        liftedAt: expect.any(Date),
        liftedByUserId: seed.users.committee_chair,
      });
      const [event] = await t.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, id),
            eq(applicationEvents.eventType, "decision_reopened")
          )
        );
      expect(event.metadata).toMatchObject({ source: "appeal", appealId: pending });
    });

    it("قراءة الرئيس لمصدر T21 بالامتداد وحده تُكتب non_presentation_source بالسماح، والرفض كذلك، ولا يُكتب لمن يحمل نطاقًا أوسع", async () => {
      await fx.workflowSchema({
        presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
      });
      const source = await fx.submitVerified();
      await as.chair.decisionContext({ applicationId: source });
      const logged = await t.db
        .select()
        .from(sensitiveAccessLog)
        .where(
          and(
            eq(sensitiveAccessLog.applicationId, source),
            eq(sensitiveAccessLog.resource, "non_presentation_source")
          )
        );
      expect(logged).toMatchObject([
        { userId: seed.users.committee_chair, scope: "committee", allowed: 1 },
      ]);
      // طلب فوق الحد ليس مصدر T21: رفض مسجّل.
      await fx.workflowSchema({
        presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 1 },
      });
      const reachable = await fx.submitVerified();
      await expect(as.chair.decisionContext({ applicationId: reachable })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(
        await t.db
          .select({ allowed: sensitiveAccessLog.allowed })
          .from(sensitiveAccessLog)
          .where(
            and(
              eq(sensitiveAccessLog.applicationId, reachable),
              eq(sensitiveAccessLog.resource, "non_presentation_source")
            )
          )
      ).toEqual([{ allowed: 0 }]);
      // صاحب الاعتماد (application.read.all) لا يمر بالامتداد، فلا صف.
      await as.authority.details({ applicationId: source }).catch(() => undefined);
      expect(
        await t.db
          .select()
          .from(sensitiveAccessLog)
          .where(
            and(
              eq(sensitiveAccessLog.applicationId, source),
              eq(sensitiveAccessLog.userId, seed.users.approval_authority)
            )
          )
      ).toEqual([]);
    });

    it("علامة الإيقاف السارية تظهر للمتقدم «حان موعد إعادة التحقق»، ورفعها يعيد العبارة السابقة، والمحاور لا تتغير", async () => {
      const { id, decision } = await decided();
      const before = await locked(id);
      const statusOf = async () =>
        (await as.applicant.mine()).find(
          row => (row as { application: { id: number } }).application.id === id
        ) as { applicantStatus: { code: string } } | undefined;
      expect((await statusOf())?.applicantStatus.code).not.toBe("reverification_due");
      const created = await t.db.insert(grantSuspensions).values({
        applicationId: id,
        decisionId: decision.id,
        reason: "entitlement_ended",
        raisedAt: new Date(),
        activeKey: String(id),
      });
      await t.db
        .update(supportApplications)
        .set({ grantStatus: "approved" })
        .where(eq(supportApplications.id, id));
      expect((await statusOf())?.applicantStatus.code).toBe("reverification_due");
      await t.db
        .update(grantSuspensions)
        .set({ liftedAt: new Date(), activeKey: null })
        .where(eq(grantSuspensions.id, Number(created[0].insertId)));
      expect((await statusOf())?.applicantStatus.code).not.toBe("reverification_due");
      const after = await locked(id);
      expect({ ...after.axes, grant: before.axes.grant }).toEqual(before.axes);
      expect(after.eligibilityStatus).toBe(before.eligibilityStatus);
    });

    it("سياق الشروط: الأحكام السارية للنسخة المقيَّمة وحدها بلا المنسوخ، والحقائق غير المنسوخة بفترتها ومصدرها، والتاريخ المرجعي من الصف المحفوظ، ولحظة التقييم ورموز السجل المفتوحة", async () => {
      const { id } = await decided();
      const app = await locked(id);
      const versionId = app.selectedPolicyVersionId!;
      // نسخة ثانية للسياسة نفسها، وحكم عليها بالمفتاح نفسه لا يُطبَّق على النسخة الأولى (والعكس).
      const [base] = await t.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, versionId));
      const otherVersion = Number(
        (
          await t.db.insert(criteriaPolicyVersions).values({
            policyId: base.policyId,
            versionNumber: base.versionNumber + 1,
            status: "draft",
            fieldSchema: base.fieldSchema,
            ruleSchema: base.ruleSchema,
            explanationSchema: { summary: "نسخة أخرى" },
            createdByUserId: seed.users.policy_officer,
            updatedByUserId: seed.users.policy_officer,
          })
        )[0].insertId
      );
      const judgment = (values: Partial<typeof humanJudgments.$inferInsert>) =>
        t.db
          .insert(humanJudgments)
          .values({
            applicationId: id,
            policyVersionId: versionId,
            judgmentKey: "debt.default",
            scope: "application",
            result: "unknown",
            rationale: "مبرر الحكم البشري الموثق للاختبار.",
            evidenceIds: [],
            recordedByUserId: seed.users.researcher,
            recordedAt: new Date(),
            ...values,
          })
          .then(result => Number(result[0].insertId));
      const first = await judgment({});
      const second = await judgment({
        result: "satisfied",
        evidenceIds: [11, 12],
        supersedesJudgmentId: first,
      });
      await judgment({ judgmentKey: "luxury", scope: "person", scopeRefId: 4, result: "partial" });
      const foreign = await judgment({ policyVersionId: otherVersion, result: "not_satisfied" });
      // رمز مفتوح في السجل يصل إلى المحرك (ctx.openDecisionCodes)، والمحسوم لا.
      const registerRow = (code: string) =>
        seedRowValues(DECISION_REGISTER_SEEDS.find(item => item.code === code)!);
      const evaluationDate = new Date(2026, 9, 9, 10, 30);
      // condition-reference-date محسوم في البذرة بتاريخ سريان 2026-02-01 (سابق للتقييم)، فلا يظهر بين المفتوحة؛ والمفتوحان housing-mapping وage-calendar يظهران.
      // المحسوم لا يسري قبل effectiveFrom (decisionBlocksAutomation): حسم يسري بعد لحظة التقييم يبقى مفتوحًا لها.
      await t.db.insert(institutionalDecisions).values([
        registerRow("condition-reference-date"),
        registerRow("age-calendar"),
        registerRow("housing-mapping"),
        registerRow("band-boundaries"),
        {
          ...registerRow("nafaqa-minimum-amount"),
          status: "resolved",
          resolutionAr: "حسم اختباري يسري لاحقًا.",
          approvedAt: evaluationDate,
          effectiveFrom: new Date(evaluationDate.getTime() + 86_400_000),
        },
      ]);
      const fact = (values: Partial<typeof applicationFacts.$inferInsert>) =>
        t.db
          .insert(applicationFacts)
          .values({
            applicationId: id,
            fieldKey: "monthlyIncome",
            fieldLabel: "الدخل",
            valueKind: "verified",
            value: 1000,
            evidenceState: "verified",
            ...values,
          })
          .then(result => Number(result[0].insertId));
      const oldFact = await fact({
        periodStart: new Date(2026, 0, 1),
        periodEnd: new Date(2026, 0, 31),
        sourceKind: "document",
      });
      const newFact = await fact({
        value: 1200,
        supersedesFactId: oldFact,
        sourceKind: "official_source",
        changeKind: "correction",
      });
      const context = await t.db.transaction(tx =>
        loadConditionContext(tx, { id }, { policyVersionId: versionId, evaluationDate })
      );
      expect(context.judgments).toEqual([
        {
          id: second,
          judgmentKey: "debt.default",
          scope: "application",
          scopeRefId: null,
          result: "satisfied",
          evidenceCount: 2,
        },
        expect.objectContaining({
          judgmentKey: "luxury",
          scope: "person",
          scopeRefId: 4,
          result: "partial",
          evidenceCount: 0,
        }),
      ]);
      const onOther = await t.db.transaction(tx =>
        loadConditionContext(tx, { id }, { policyVersionId: otherVersion, evaluationDate })
      );
      expect(onOther.judgments).toEqual([
        {
          id: foreign,
          judgmentKey: "debt.default",
          scope: "application",
          scopeRefId: null,
          result: "not_satisfied",
          evidenceCount: 0,
        },
      ]);
      expect(context.evaluationDate).toBe(evaluationDate);
      expect([...context.openDecisionCodes!].sort()).toEqual([
        "age-calendar",
        "housing-mapping",
        "nafaqa-minimum-amount",
      ]);
      expect(
        [
          ...(
            await t.db.transaction(tx =>
              loadConditionContext(
                tx,
                { id },
                {
                  policyVersionId: versionId,
                  evaluationDate: new Date(evaluationDate.getTime() + 2 * 86_400_000),
                }
              )
            )
          ).openDecisionCodes!,
        ].sort()
      ).toEqual(["age-calendar", "housing-mapping"]);
      // تاريخ مرجعي تكتبه الخطوة نفسها يتقدم على الصف المحفوظ، وnull الصريح = بلا تاريخ.
      const pinned = new Date(2026, 9, 9, 9, 0);
      expect(
        (
          await t.db.transaction(tx =>
            loadConditionContext(
              tx,
              { id },
              { policyVersionId: versionId, evaluationDate, referenceDate: pinned }
            )
          )
        ).referenceDate
      ).toBe(pinned);
      expect(
        "referenceDate" in
          (await t.db.transaction(tx =>
            loadConditionContext(
              tx,
              { id },
              { policyVersionId: versionId, evaluationDate, referenceDate: null }
            )
          ))
      ).toBe(false);
      const facts = context.facts!.filter(item => item.fieldKey === "monthlyIncome");
      expect(facts.map(item => item.id)).toContain(newFact);
      expect(facts.map(item => item.id)).not.toContain(oldFact);
      expect(facts.find(item => item.id === newFact)).toMatchObject({
        value: 1200,
        sourceKind: "official_source",
        periodStart: null,
      });
      const [row] = await t.db
        .select({
          versionReferenceDate: supportApplications.versionReferenceDate,
          submittedAt: supportApplications.submittedAt,
        })
        .from(supportApplications)
        .where(eq(supportApplications.id, id));
      expect(context.referenceDate?.getTime()).toBe(
        (row.versionReferenceDate ?? row.submittedAt)!.getTime()
      );
      expect("voteCategory" in context).toBe(false);
    });

    it("expireAppealWindow: لا تنهي مهلة قبل موعدها، وتنهيها بعده مرة واحدة (openKey = NULL)، ومهمة إعادة التحقق بمنشئ النظام (NULL) مرة واحدة", async () => {
      const { id, decision } = await decided();
      const [window] = await t.db
        .select()
        .from(applicationDeadlines)
        .where(
          and(
            eq(applicationDeadlines.applicationId, id),
            eq(applicationDeadlines.kind, "appeal_window")
          )
        );
      expect(
        await t.db.transaction(tx =>
          expireAppealWindow(tx, window.id, new Date(window.dueAt.getTime() - 60_000))
        )
      ).toBe(false);
      const after = new Date(window.dueAt.getTime() + 60_000);
      expect(await t.db.transaction(tx => expireAppealWindow(tx, window.id, after))).toBe(true);
      expect(await t.db.transaction(tx => expireAppealWindow(tx, window.id, after))).toBe(false);
      expect(
        (
          await t.db
            .select()
            .from(applicationDeadlines)
            .where(eq(applicationDeadlines.id, window.id))
        )[0]
      ).toMatchObject({ status: "expired", openKey: null, closedReason: "expired" });
      const values = {
        taskType: "reverification" as const,
        title: "إعادة تحقق دورية",
        instructions: "انقضت مدة الاستحقاق؛ أعد التحقق.",
        status: "open" as const,
        priority: "high" as const,
        strength: "mandatory" as const,
        blocksDecision: 1,
        createdByUserId: null,
        assignedToUserId: null,
      };
      const created = await t.db.transaction(tx =>
        ensureEffectTask(tx, {
          applicationId: id,
          effectKey: effectTaskKeys.reverification(decision.id),
          legacyTitle: null,
          values,
        })
      );
      const again = await t.db.transaction(tx =>
        ensureEffectTask(tx, {
          applicationId: id,
          effectKey: effectTaskKeys.reverification(decision.id),
          legacyTitle: null,
          values,
        })
      );
      expect(created.outcome).toBe("created");
      expect(again).toMatchObject({ outcome: "existing", taskId: created.taskId });
      expect(
        (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, created.taskId)))[0]
      ).toMatchObject({
        createdByUserId: null,
        effectKey: `reverification:${decision.id}`,
        blocksDecision: 1,
      });
    });
    it("رافع التصعيد لا يغلقه ولا يلغيه بـ casework.updateTask (FORBIDDEN)، فيبقى مفتوحًا حاجبًا حتى جواب مسؤول السياسة", async () => {
      const id = await fx.submitVerified();
      const created = await t.db.insert(caseStudyTasks).values({
        applicationId: id,
        effectKey: `escalation:debt.default:${key()}`,
        taskType: "escalation",
        title: "تفسير «بلا جدولة»",
        instructions: "هل يكفي إقرار شفهي من الدائن لإثبات أن الدين بلا جدولة؟",
        status: "open",
        priority: "high",
        strength: "mandatory",
        blocksDecision: 1,
        createdByUserId: seed.users.researcher,
        assignedToUserId: null,
      });
      const taskId = Number(created[0].insertId);
      const researcher = appRouter.createCaller(contextFor(seed.users.researcher, ["researcher"]));
      for (const status of ["completed", "cancelled", "in_progress"] as const) {
        await expect(
          researcher.casework.updateTask({
            taskId,
            status,
            resultNote: "أغلقتها بنفسي بلا جواب من مسؤول السياسة.",
            idempotencyKey: key(),
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(
        (await t.db.select().from(caseStudyTasks).where(eq(caseStudyTasks.id, taskId)))[0]
      ).toMatchObject({
        status: "open",
        resultNote: null,
        completedByUserId: null,
        blocksDecision: 1,
      });
      // المهمة العادية تبقى قابلة للتحديث كما كانت.
      const ordinary = Number(
        (
          await t.db.insert(caseStudyTasks).values({
            applicationId: id,
            taskType: "follow_up",
            title: "متابعة",
            instructions: "متابعة عادية.",
            status: "open",
            priority: "normal",
            createdByUserId: seed.users.researcher,
            assignedToUserId: seed.users.researcher,
          })
        )[0].insertId
      );
      await researcher.casework.updateTask({
        taskId: ordinary,
        status: "completed",
        resultNote: "تمت المتابعة.",
        idempotencyKey: key(),
      });
      expect(
        (
          await t.db
            .select({ status: caseStudyTasks.status })
            .from(caseStudyTasks)
            .where(eq(caseStudyTasks.id, ordinary))
        )[0].status
      ).toBe("completed");
    });

    it("مرفق اعتراض لم يُقبل لا يدخل ملف الطلب (evidence_validity وحواجب القرار النهائي)، ويدخله بقبول الاعتراض", async () => {
      const { id, decision } = await decided();
      const appealId = Number(
        (
          await t.db.insert(applicationAppeals).values({
            applicationId: id,
            decisionId: decision.id,
            type: "data_correction",
            status: "rejected",
            statement: "دخلي تغيّر وأرفقت كشف الحساب الذي يثبت ذلك.",
            filedByUserId: seed.users.applicant,
            filedAt: new Date(),
            openKey: null,
          })
        )[0].insertId
      );
      const old = new Date(Date.now() - 200 * 86_400_000);
      await t.db.insert(applicationDocuments).values({
        applicationId: id,
        documentType: "bank_statement",
        originalFilename: "statement.pdf",
        storageKey: `appeal/${key()}.pdf`,
        storageUrl: "/files/x",
        mimeType: "application/pdf",
        sizeBytes: 10,
        uploadedByUserId: seed.users.applicant,
        createdAt: old,
        visibility: "applicant",
        uploadState: "submitted",
        appealId,
      });
      const app = await locked(id);
      const config = resolveWorkflowConfig({
        evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      });
      const check = () =>
        t.db.transaction(tx =>
          evidenceValidityCheck({
            tx,
            app,
            now: new Date(),
            config,
            input: {},
            axes: app.axes,
          } as unknown as EntryCheckContext)
        );
      const guard = () => t.db.transaction(tx => finalDecisionGuardError(tx, app));
      // اعتراض مرفوض: مرفقه خارج الملف، فلا evidence_expired ولا evidence_pending بسببه (والحاجب الباقي إعادة الفتح وحدها).
      expect(await check()).toEqual({ ok: true });
      expect((await guard())?.stops).toEqual(["reopening_required"]);
      // اعتراض مقبول: المرفق في الملف، مرسل غير متحقق منه وأقدم من 90 يومًا.
      await t.db
        .update(applicationAppeals)
        .set({ status: "accepted" })
        .where(eq(applicationAppeals.id, appealId));
      expect(await check()).toMatchObject({ ok: false, stops: ["evidence_expired"] });
      expect((await guard())?.stops).toEqual(["evidence_pending"]);
    });

    it("applications.details للموظف بمرفقات الملف وحدها، فـ T11 بـ documentChecks مبنية منها ينجح؛ وبقبول الاعتراض يظهر مرفقه ويقبله T11", async () => {
      /** طلب قيد التحقق عليه قرار سابق واعتراض بحالة status ومرفقه (كما يتركه اعتراض رُفض ثم إعادة فتح من الموظفين). */
      const withAppealDocument = async (status: "rejected" | "accepted") => {
        const { applicationId: id } = await as.applicant.submit({
          supportTypeId: seed.supportTypeId,
          applicantData: COMPLETE_DATA,
          documents: [pdf("identity")],
          idempotencyKey: key(),
        });
        const decisionId = Number(
          (
            await t.db.insert(applicationDecisions).values({
              applicationId: id,
              policyVersionId: seed.policyVersionId,
              result: "rejected",
              decisionReason: "قرار سابق للاختبار.",
              decidedByUserId: seed.users.committee_chair,
              decidedAt: new Date(Date.now() - 10 * 86_400_000),
            })
          )[0].insertId
        );
        const appealId = Number(
          (
            await t.db.insert(applicationAppeals).values({
              applicationId: id,
              decisionId,
              type: "data_correction",
              status,
              statement: "دخلي تغيّر وأرفقت كشف الحساب الذي يثبت ذلك.",
              filedByUserId: seed.users.applicant,
              filedAt: new Date(),
              openKey: null,
            })
          )[0].insertId
        );
        const documentId = Number(
          (
            await t.db.insert(applicationDocuments).values({
              applicationId: id,
              documentType: "bank_statement",
              originalFilename: "statement.pdf",
              storageKey: `appeal/${key()}.pdf`,
              storageUrl: "/files/x",
              mimeType: "application/pdf",
              sizeBytes: 10,
              uploadedByUserId: seed.users.applicant,
              visibility: "applicant",
              uploadState: "submitted",
              appealId,
            })
          )[0].insertId
        );
        return { id, documentId };
      };
      const verifyFromDetails = async (id: number) => {
        const view = (await as.researcher.details({ applicationId: id })) as unknown as {
          documents: Array<{ id: number }>;
        };
        await as.researcher.verify({
          applicationId: id,
          verifiedData: COMPLETE_DATA,
          note: STUDY_NOTE,
          documentChecks: view.documents.map(document => ({
            documentId: document.id,
            verificationState: "verified" as const,
          })),
          idempotencyKey: key(),
        });
        return view.documents.map(document => document.id);
      };
      const rejected = await withAppealDocument("rejected");
      expect(await verifyFromDetails(rejected.id)).not.toContain(rejected.documentId);
      expect(
        (
          await t.db
            .select({ verificationStatus: supportApplications.verificationStatus })
            .from(supportApplications)
            .where(eq(supportApplications.id, rejected.id))
        )[0].verificationStatus
      ).toBe("complete");
      expect(
        (
          await t.db
            .select({ verificationState: applicationDocuments.verificationState })
            .from(applicationDocuments)
            .where(eq(applicationDocuments.id, rejected.documentId))
        )[0].verificationState
      ).not.toBe("verified");
      // المتقدم يرى ما رفعه كما كان (إسقاطه بلا مسار التخزين).
      expect(
        (
          (await as.applicant.details({ applicationId: rejected.id })) as unknown as {
            documents: Array<{ id: number }>;
          }
        ).documents.map(document => document.id)
      ).toContain(rejected.documentId);
      const accepted = await withAppealDocument("accepted");
      expect(await verifyFromDetails(accepted.id)).toContain(accepted.documentId);
      expect(
        (
          await t.db
            .select({ verificationState: applicationDocuments.verificationState })
            .from(applicationDocuments)
            .where(eq(applicationDocuments.id, accepted.documentId))
        )[0].verificationState
      ).toBe("verified");
    });

    it("loadPolicyGuidance يعيد التفسير المعتمد لمفاتيح guidanceSourceKey في شروط النسخة وضوابطها وحدها، بترتيب المفتاح وبلا بيانات طلب", async () => {
      const [base] = await t.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const judgmentCondition = (
        id: string,
        guidanceSourceKey: string,
        subject: "application" | "household" = "application"
      ) => ({
        id,
        label: `شرط ${id}`,
        sourceKey: `tpl.debts.cond.4:${id}`,
        subject,
        evaluation: {
          kind: "human_judgment",
          judgmentKey: id,
          requiresEvidence: true,
          guidanceSourceKey,
        },
        strength: "mandatory",
        whenFalse: "block",
        whenUnknown: "request_evidence",
      });
      const ruleSchema = {
        schemaVersion: 2,
        boundaryConvention: "lower_inclusive_upper_exclusive",
        assessmentPattern: "conditions_controls_committee",
        factors: [],
        conditions: [
          judgmentCondition("debt.unscheduled", "tpl.debts.cond.4:debt.unscheduled"),
          {
            ...judgmentCondition("debt.age", "x"),
            evaluation: { kind: "fact_boolean", factKey: "debtOld" },
          },
        ],
        controls: [
          {
            ...judgmentCondition("luxury", "tpl.debts.ctl.1:luxury", "household"),
            direction: "unspecified",
          },
        ],
        groups: [],
        tables: [],
        pendingDecisions: [],
        publicDecisionNote: "ملاحظة",
      };
      const versionId = Number(
        (
          await t.db.insert(criteriaPolicyVersions).values({
            policyId: base.policyId,
            versionNumber: base.versionNumber + 1,
            status: "draft",
            fieldSchema: base.fieldSchema,
            ruleSchema,
            explanationSchema: { summary: "ديون" },
            createdByUserId: seed.users.policy_officer,
            updatedByUserId: seed.users.policy_officer,
          })
        )[0].insertId
      );
      const source = (sourceKey: string, policyVersionId = versionId) => ({
        policyVersionId,
        sourceKey,
        title: `مصدر ${sourceKey}`,
        originalText: "نص المصدر الحرفي.",
        institutionalInterpretation: `تفسير ${sourceKey} المعتمد.`,
        executionMode: "human_judgment" as const,
      });
      await t.db
        .insert(policySources)
        .values([
          source("tpl.debts.ctl.1:luxury"),
          source("tpl.debts.cond.4:debt.unscheduled"),
          source("tpl.debts.cond.4:other"),
          source("tpl.debts.cond.4:debt.unscheduled", seed.policyVersionId),
        ]);
      const guidance = await t.db.transaction(tx =>
        loadPolicyGuidance(tx, { id: versionId, ruleSchema })
      );
      expect(guidance).toEqual([
        {
          sourceKey: "tpl.debts.cond.4:debt.unscheduled",
          title: "مصدر tpl.debts.cond.4:debt.unscheduled",
          clauseReference: null,
          originalText: "نص المصدر الحرفي.",
          institutionalInterpretation: "تفسير tpl.debts.cond.4:debt.unscheduled المعتمد.",
        },
        {
          sourceKey: "tpl.debts.ctl.1:luxury",
          title: "مصدر tpl.debts.ctl.1:luxury",
          clauseReference: null,
          originalText: "نص المصدر الحرفي.",
          institutionalInterpretation: "تفسير tpl.debts.ctl.1:luxury المعتمد.",
        },
      ]);
      expect(
        await t.db.transaction(tx =>
          loadPolicyGuidance(tx, { id: seed.policyVersionId, ruleSchema: base.ruleSchema })
        )
      ).toEqual([]);
    });
  }
);
