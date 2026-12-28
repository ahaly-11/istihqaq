/**
 * الاستثناءات المسماة من فصل الواجبات على MySQL حقيقية:
 * 1) الاحتياطي: يُقبل الإجراء ويُكتب sod_exception_used (رسالة عربية بلا لاتيني، metadata) ويُشعَر به حين لا يوجد مستقل متاح؛ ويُرفض برسالة
 *    تسمّي الدور المتاح حين يوجد. والمستقل المعطّل أو غير المسجَّل في تطبيق المصادقة لا يُحسب.
 * 2) القواعد الصلبة تبقى مرفوضة ولو لم يوجد أحد. وإعادة المحاولة بالمفتاح نفسه لا تكتب الأثر مرتين.
 * 3) إعادة بيانات الدخول المضيَّقة: حساب جديد لم يُستعمل قط وحده؛ والمستعمل والمعاد تجهيزه بالأداة مرفوضان. والأداة تكتب أثرها.
 * 4) التفويض للنفس بحد وأجل. وإشعار مدير النظام بلا applicationId، ولا يصل إليه رمز طلب. والمتقدم لا يرى الاستثناء.
 * 5) «لا اعتراض صامت»، والإفراج وإشعاره وبوابة الإيجار، وحارسا المتقدم.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  applicationEvents,
  authSessions,
  authorityDelegations,
  caseStudyTasks,
  criteriaPolicyVersions,
  institutionalDecisions,
  supportApplications,
  systemAuditEvents,
  userNotifications,
  userRoles,
  users,
} from "../drizzle/schema";
import type { Role } from "@shared/permissions";
import { describeWithMysql, MINI_FIELD_SCHEMA, useTestDatabase, type MiniSeed } from "./test/db";
import { workflowCauseOf } from "./workflow/contract";
import { actors, COMPLETE_DATA, contextFor, key } from "./routers/applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./routers/applicationFlow.decision.support";
import { appRouter } from "./routers";
import { provisionStaffUser } from "./auth/staffAccounts";
import { policyTemplates } from "./rulesEngine";
import {
  decisionCodeOpen,
  decisionCodeStatus,
  decisionCodeUnresolved,
} from "./domain/benefitApproval";
import { loadDecisionCodeStatuses } from "./domain/decisionRegister";
import { automationBlockingCodes } from "@shared/workflow/automationStatus";
import { SELF_DELEGATION_LIMITS_MESSAGE } from "./domain/separationOfDuties";
import { APPEAL_REVIEW_BLOCKED_AR } from "./workflow/appealReviewer";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("./storage", () => storage);
vi.setConfig({ testTimeout: 180_000 });

const NOTE = "روجع الاقتراح مع القرار والحزمة المعروضة على اللجنة.";
const RATIONALE = "اقتراح منفعة ثابتة بحسب قاعدة النسخة بعد القرار.";
const STATEMENT = "بياناتي في الطلب غير صحيحة، فدخلي الشهري تغيّر وأرفقت كشف الحساب الذي يثبت ذلك.";
const ROLE_NAMED = /يوجد مستقل متاح لهذا الإجراء بدور «[^»]+»/;

describeWithMysql("الاستثناءات المسماة من فصل الواجبات", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const api = (id: number, roles: readonly Role[]) => appRouter.createCaller(contextFor(id, roles));

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const unenroll = (...ids: number[]) =>
    t.db.update(users).set({ totpEnabledAt: null }).where(inArray(users.id, ids));
  const disable = (...ids: number[]) =>
    t.db.update(users).set({ disabledAt: new Date() }).where(inArray(users.id, ids));
  const sodAudits = () =>
    t.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "sod_exception_used"));
  const notes = (kind: string) =>
    t.db.select().from(userNotifications).where(eq(userNotifications.kind, kind));
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      stops: workflowCauseOf(error)?.stops ?? [],
    };
  };
  const addRole = (userId: number, role: Role) =>
    t.db.insert(userRoles).values({ userId, role: role as never, grantedByUserId: null });

  /** طلب محسوم بالاعتماد على جولة إجماع، واقتراح منفعة روجع وأُحيل للاعتماد. */
  async function underApproval() {
    await fx.benefitRule();
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const proposed = await api(seed.users.researcher, ["researcher"]).benefits.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    });
    await api(seed.users.chair2, ["committee_chair"]).benefits.reviewProposal({
      proposalId: proposed.proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
    return { id, roundId, proposalId: proposed.proposalId, proposalHash: proposed.proposalHash };
  }

  // ── بطاقات سير العمل ──

  it("T25 benefit_approver_in_decision: يُرفض صاحب القرار برسالة تسمّي الدور ما دام صاحب اعتماد مستقل مسجَّل؛ وبلا مستقل يُقبل ويُسجَّل مرة واحدة ويُشعَر به، والصلب يبقى", async () => {
    const { id, proposalId, proposalHash } = await underApproval();
    const decider = api(seed.users.committee_chair, [
      "committee_chair",
      "approval_authority",
    ]).benefits;
    const approve = (caller: typeof decider, idempotencyKey = key()) =>
      caller.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey });
    const refused = await failure(approve(decider));
    expect(refused).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(refused.message).toContain("سجّل قرار اللجنة");
    expect(refused.message).toMatch(ROLE_NAMED);
    // المستقل غير المسجَّل في تطبيق المصادقة والمعطّل لا يُحسبان.
    await unenroll(seed.users.approval_authority);
    await disable(seed.users.authority2);
    // المقترح يبقى صلبًا ولو لم يوجد أحد.
    expect(
      await failure(
        approve(api(seed.users.researcher, ["researcher", "approval_authority"]).benefits)
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    const retryKey = key();
    await expect(approve(decider, retryKey)).resolves.toMatchObject({ approvalOrder: 1 });
    await expect(approve(decider, retryKey)).resolves.toMatchObject({ approvalOrder: 1 });
    const audits = await sodAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorUserId: seed.users.committee_chair,
      entityType: "support_application",
      entityId: id,
      metadata: {
        keys: ["benefit_approver_in_decision"],
        applicationId: id,
        transitionKey: "approve_benefit",
      },
    });
    expect(audits[0].message).not.toMatch(/[A-Za-z]/);
    expect(audits[0].message).toContain(`الطلب رقم ${id}`);
    const [event] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.transitionKey, "approve_benefit")
        )
      );
    expect(event.metadata).toMatchObject({ sodExceptions: ["benefit_approver_in_decision"] });
    // فئة رموز الطلبات: قارئو كل الطلبات غير الأطراف (صاحب الاعتماد غير المسجَّل نشط، والمدقق)، بالمرجع؛ ولا مدير النظام ولا المعطّل.
    const sent = await notes("sod_exception_used_application");
    expect(sent.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.approval_authority, seed.users.auditor].sort((a, b) => a - b)
    );
    expect(
      sent.every(
        note =>
          note.applicationId === id &&
          note.actionPath === `/application/${id}` &&
          note.audience === "staff"
      )
    ).toBe(true);
    expect(await notes("sod_exception_used")).toEqual([]);
    // تكرار المعتمد صلب: لا اعتماد ثانٍ من الشخص نفسه.
    expect(await failure(approve(decider))).toMatchObject({
      code: "FORBIDDEN",
      stops: ["sod_violation"],
    });
    // المتقدم لا يرى الاستثناء ولا رمزه.
    const applicantView = JSON.stringify(await as.applicant.details({ applicationId: id }));
    const timeline = JSON.stringify(
      await api(seed.users.applicant, ["applicant"]).workflow.timeline({ applicationId: id })
    );
    for (const view of [applicantView, timeline]) {
      expect(view).not.toContain("sodException");
      expect(view).not.toContain("benefit_approver_in_decision");
    }
  });

  it("مركز التدقيق: استعمال الاستثناء على طلب يظهر بمرجع الطلب الفعلي ويُرشَّح به، وحدث الحوكمة بلا طلب لا يظهر تحته", async () => {
    const { id, proposalId, proposalHash } = await underApproval();
    await unenroll(seed.users.approval_authority);
    await disable(seed.users.authority2);
    await api(seed.users.committee_chair, [
      "committee_chair",
      "approval_authority",
    ]).benefits.recordApproval({ proposalId, proposalHash, note: NOTE, idempotencyKey: key() });
    await t.db.insert(systemAuditEvents).values({
      actorUserId: seed.users.system_admin,
      eventType: "sod_exception_used",
      entityType: "user",
      entityId: seed.users.system_admin,
      message: "استثناء حوكمة بلا طلب.",
      metadata: { keys: ["admin_self_roles"] },
      createdAt: new Date(),
    });
    const [{ referenceCode }] = await t.db
      .select({ referenceCode: supportApplications.referenceCode })
      .from(supportApplications)
      .where(eq(supportApplications.id, id));
    const auditor = api(seed.users.auditor, ["auditor"]).audit;
    const filtered = await auditor.list({ limit: 150, referenceCode });
    expect(filtered.items.filter(item => item.eventType === "sod_exception_used")).toEqual([
      expect.objectContaining({ source: "system", referenceCode }),
    ]);
    expect(filtered.items.every(item => item.referenceCode === referenceCode)).toBe(true);
    const byType = await auditor.list({ limit: 20, eventType: "sod_exception_used" });
    expect(byType.items.map(item => item.referenceCode).sort()).toEqual(
      [null, referenceCode].sort()
    );
  });

  it("T22 reopen_by_decision_party:المصوّت صاحب decision.reopen يُرفض مع مستقل مسجَّل، ويُقبل ويُسجَّل حين لا مستقل", async () => {
    await fx.benefitRule();
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const voter = api(seed.users.committee_member, [
      "committee_member",
      "approval_authority",
    ]).applications;
    const reopen = () =>
      voter.reopenDecision({
        applicationId: id,
        reason: "إعادة فتح موثقة لخلل في تطبيق شرط الدخل على البيانات.",
        idempotencyKey: key(),
      });
    const refused = await failure(reopen());
    expect(refused).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.approval_authority, seed.users.authority2);
    await expect(reopen()).resolves.toMatchObject({ success: true });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      { keys: ["reopen_by_decision_party"], applicationId: id, transitionKey: "reopen_decision" },
    ]);
  });

  it("T28 appeal_reviewer_extended: المصوّت يُرفض والطابور لا يعرضه ما دام مستوفٍ للأشد؛ وبلا مستوفٍ يراه ويبدأ المراجعة ويُسجَّل", async () => {
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const { appealId } = await api(seed.users.applicant, ["applicant"]).appeals.file({
      applicationId: id,
      type: "data_correction",
      statement: STATEMENT,
      idempotencyKey: key(),
    });
    const voter = api(seed.users.committee_member, ["approval_authority"]).appeals;
    expect((await voter.queue()).items.map(item => item.appealId)).not.toContain(appealId);
    const refused = await failure(voter.startReview({ appealId, idempotencyKey: key() }));
    expect(refused).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.approval_authority, seed.users.authority2);
    const queued = (await voter.queue()).items.find(item => item.appealId === appealId);
    expect(queued).toMatchObject({ reviewBlockedAr: null });
    expect((await voter.detail({ appealId })).reviewerBlockedReason).toBeNull();
    await expect(voter.startReview({ appealId, idempotencyKey: key() })).resolves.toBeDefined();
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      {
        keys: ["appeal_reviewer_extended"],
        applicationId: id,
        transitionKey: "start_appeal_review",
      },
    ]);
  });

  it("«لا اعتراض صامت»: صاحب القرار هو حامل appeal.review الوحيد، فلا يراجعه (صلب)، لكن يُشعَر ويظهر في طابوره معلَّمًا بالسبب", async () => {
    await disable(seed.users.approval_authority, seed.users.authority2);
    await addRole(seed.users.committee_chair, "approval_authority");
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const { appealId } = await api(seed.users.applicant, ["applicant"]).appeals.file({
      applicationId: id,
      type: "data_correction",
      statement: STATEMENT,
      idempotencyKey: key(),
    });
    expect((await notes("appeal_filed")).map(note => note.recipientUserId)).toEqual([
      seed.users.committee_chair,
    ]);
    const decider = api(seed.users.committee_chair, [
      "committee_chair",
      "approval_authority",
    ]).appeals;
    expect((await decider.queue()).items.find(item => item.appealId === appealId)).toMatchObject({
      reviewBlockedAr: APPEAL_REVIEW_BLOCKED_AR,
    });
    expect((await decider.detail({ appealId })).reviewerBlockedReason).toContain("صاحب القرار");
    expect(await failure(decider.startReview({ appealId, idempotencyKey: key() }))).toMatchObject({
      code: "FORBIDDEN",
      stops: ["sod_violation"],
    });
    expect(await sodAudits()).toEqual([]);
  });

  it("مستلمو الاعتراض: المستوفي للأشد غير المسجَّل في تطبيق المصادقة لا يحجب الاحتياطي، فيُشعَر المصوّت الذي يراجعه بالاستثناء", async () => {
    await disable(seed.users.approval_authority);
    await unenroll(seed.users.authority2);
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    await addRole(seed.users.committee_member, "approval_authority");
    const { appealId } = await api(seed.users.applicant, ["applicant"]).appeals.file({
      applicationId: id,
      type: "data_correction",
      statement: STATEMENT,
      idempotencyKey: key(),
    });
    expect(
      (await notes("appeal_filed")).map(note => note.recipientUserId).sort((a, b) => a - b)
    ).toEqual([seed.users.committee_member, seed.users.authority2].sort((a, b) => a - b));
    await expect(
      api(seed.users.committee_member, [
        "committee_member",
        "approval_authority",
      ]).appeals.startReview({ appealId, idempotencyKey: key() })
    ).resolves.toBeDefined();
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      {
        keys: ["appeal_reviewer_extended"],
        applicationId: id,
        transitionKey: "start_appeal_review",
      },
    ]);
  });

  // ── المواضع المباشرة ──

  it("register_resolve_by_editor: محرر البند صاحب الاعتماد يُرفض مع صاحب اعتماد مستقل مسجَّل، ويحسمه حين لا مستقل؛ وإشعار رموز الحوكمة بلا طلب، ومدير النظام منهم", async () => {
    const dualId = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_dual_${key()}`,
          name: "مسؤول سياسة وصاحب اعتماد",
          role: "staff",
          loginMethod: "password",
        })
      )[0].insertId
    );
    await t.db.insert(userRoles).values([
      { userId: dualId, role: "policy_officer" },
      { userId: dualId, role: "approval_authority" },
    ]);
    const dual = api(dualId, ["policy_officer", "approval_authority"]).decisionRegister;
    await dual.upsert({
      code: "probe-99-sod",
      titleAr: "بند اختبار الاستثناء",
      questionAr: "سؤال بند اختبار الاستثناء",
      safeConductAr: "التصرف الآمن",
      affectedAreas: ["test.area"],
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
    });
    const resolve = () =>
      dual.resolve({
        code: "probe-99-sod",
        resolutionAr: "حسم البند بيد محرره احتياطًا.",
        effectiveFrom: new Date(),
      });
    const refused = await failure(resolve());
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.approval_authority, seed.users.authority2);
    await expect(resolve()).resolves.toMatchObject({ recorded: true });
    const [audit] = await sodAudits();
    expect(audit).toMatchObject({
      actorUserId: dualId,
      entityType: "institutional_decision",
      metadata: { keys: ["register_resolve_by_editor"] },
    });
    expect(audit.message).not.toMatch(/[A-Za-z]/);
    const [resolved] = await t.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "institutional_decision_resolved"));
    expect(resolved.metadata).toMatchObject({ sodException: ["register_resolve_by_editor"] });
    const sent = await notes("sod_exception_used");
    expect(sent.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [
        seed.users.approval_authority,
        seed.users.authority2,
        seed.users.auditor,
        seed.users.system_admin,
      ].sort((a, b) => a - b)
    );
    expect(sent.every(note => note.applicationId === null && note.actionPath === null)).toBe(true);
    expect(await notes("sod_exception_used_application")).toEqual([]);
  });

  it("عرض السجل: سبب المنع لمحرر البند لا يحجب الحسم والإفراج إلا مع مستقل متاح؛ وبلا مستقل يُعرض تنبيه الاستثناء والأزرار متاحة", async () => {
    const dualId = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_view_${key()}`,
          name: "محرر البند وصاحب اعتماد",
          role: "staff",
          loginMethod: "password",
        })
      )[0].insertId
    );
    await t.db.insert(userRoles).values([
      { userId: dualId, role: "policy_officer" },
      { userId: dualId, role: "approval_authority" },
    ]);
    const dual = api(dualId, ["policy_officer", "approval_authority"]).decisionRegister;
    await dual.upsert({
      code: "probe-98-sod",
      titleAr: "بند اختبار العرض",
      questionAr: "سؤال بند اختبار العرض",
      safeConductAr: "التصرف الآمن",
      affectedAreas: ["test.area"],
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
    });
    const item = async () => (await dual.list()).items.find(row => row.code === "probe-98-sod")!;
    const strict = await item();
    expect(strict.approvalBlockedReason).toMatch(ROLE_NAMED);
    expect(strict.approvalSodNote).toBeNull();
    await unenroll(seed.users.approval_authority, seed.users.authority2);
    const relaxed = await item();
    expect(relaxed.approvalBlockedReason).toBeNull();
    expect(relaxed.approvalSodNote).toContain("حرر");
    expect(relaxed.approvalSodNote).toContain("استثناءً معلنًا");
    expect(relaxed.approvalSodNote).not.toMatch(/[A-Za-z]/);
    expect((await dual.get({ code: "probe-98-sod" })).item).toMatchObject({
      approvalBlockedReason: null,
    });
    // صاحب اعتماد لم يحرر البند لا يرى سببًا ولا تنبيهًا.
    const other = (
      await api(seed.users.authority2, ["approval_authority"]).decisionRegister.list()
    ).items.find(row => row.code === "probe-98-sod")!;
    expect(other).toMatchObject({ approvalBlockedReason: null, approvalSodNote: null });
    // القراءة جافة: لا أثر استثناء من مجرد العرض.
    expect(await sodAudits()).toEqual([]);
    await expect(
      dual.setBlocking({
        code: "probe-98-sod",
        blocksAutomation: false,
        reason: "إفراج بيد محرر البند احتياطًا.",
      })
    ).resolves.toBeTruthy();
  });

  it("policy_publish_by_editor: منشئ النسخة ينشرها احتياطًا حين لا ناشر مستقل مسجَّل، وإلا يُرفض بالدور المتاح", async () => {
    const dualId = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_pub_${key()}`,
          name: "محرر وناشر",
          role: "staff",
          loginMethod: "password",
        })
      )[0].insertId
    );
    await t.db.insert(userRoles).values([
      { userId: dualId, role: "policy_officer" },
      { userId: dualId, role: "approval_authority" },
    ]);
    const created = await t.db.insert(criteriaPolicyVersions).values({
      policyId: seed.policyId,
      versionNumber: 7,
      status: "draft",
      createdByUserId: dualId,
      updatedByUserId: dualId,
      changeSummary: "مسودة اختبار الاستثناء",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema: policyTemplates.nafaqa,
      explanationSchema: { summary: "مسودة" },
    });
    const versionId = Number(created[0].insertId);
    const publisher = api(dualId, ["policy_officer", "approval_authority"]).criteria;
    const refused = await failure(publisher.publish({ versionId }));
    expect(refused.message).toContain("أنشأ");
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.approval_authority, seed.users.authority2);
    await expect(publisher.publish({ versionId })).resolves.toMatchObject({ success: true });
    expect(
      (
        await t.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, versionId))
      )[0].status
    ).toBe("published");
    expect((await sodAudits()).map(row => [row.entityType, row.entityId, row.metadata])).toEqual([
      ["criteria_policy_version", versionId, { keys: ["policy_publish_by_editor"] }],
    ]);
  });

  it("committee_membership_single_manager: منح العضوية ممن منح الدور يُقبل احتياطًا ويُسجَّل، ومع مدير عضويات مستقل يُرفض", async () => {
    const committee = api(seed.users.approval_authority, ["approval_authority"]).committee;
    await t.db
      .update(userRoles)
      .set({ grantedByUserId: seed.users.approval_authority })
      .where(and(eq(userRoles.userId, seed.users.chair2), eq(userRoles.role, "committee_chair")));
    const committeeId = await fx.mainCommitteeId();
    const grantIn = (idempotencyKey = key()) =>
      committee.memberships.grant({
        committeeId,
        userId: seed.users.chair2,
        memberRole: "chair",
        effectiveFrom: new Date(),
        idempotencyKey,
      });
    const refused = await failure(grantIn());
    expect(refused.message).toContain("منح الحساب دور اللجنة");
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.authority2);
    await expect(grantIn()).resolves.toMatchObject({ membershipId: expect.any(Number) });
    // إعادة المحاولة (العضوية القائمة نفسها) لا تكتب أثرًا ثانيًا.
    await expect(grantIn()).resolves.toMatchObject({ membershipId: expect.any(Number) });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      { keys: ["committee_membership_single_manager"] },
    ]);
    const [granted] = await t.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "committee_membership_granted"));
    expect(granted.metadata).toMatchObject({
      sodException: ["committee_membership_single_manager"],
    });
  });

  it("إعادة التجهيز بالأداة بالأدوار نفسها تُبقي مانح الدور، فلا تسقط القاعدة 10 صامتة؛ وإعادة بيانات الدخول تبقى مرفوضة", async () => {
    const email = `chair2.${key().slice(0, 8)}@example.org`;
    await t.db.update(users).set({ email }).where(eq(users.id, seed.users.chair2));
    await t.db
      .update(userRoles)
      .set({ grantedByUserId: seed.users.approval_authority })
      .where(and(eq(userRoles.userId, seed.users.chair2), eq(userRoles.role, "committee_chair")));
    await provisionStaffUser({ email, roles: ["committee_chair"] });
    expect(
      await t.db
        .select({ role: userRoles.role, grantedByUserId: userRoles.grantedByUserId })
        .from(userRoles)
        .where(eq(userRoles.userId, seed.users.chair2))
    ).toEqual([{ role: "committee_chair", grantedByUserId: seed.users.approval_authority }]);
    const committeeId = await fx.mainCommitteeId();
    const grantIn = () =>
      api(seed.users.approval_authority, ["approval_authority"]).committee.memberships.grant({
        committeeId,
        userId: seed.users.chair2,
        memberRole: "chair",
        effectiveFrom: new Date(),
        idempotencyKey: key(),
      });
    const refused = await failure(grantIn());
    expect(refused.message).toContain("منح الحساب دور اللجنة");
    expect(refused.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.authority2);
    await expect(grantIn()).resolves.toMatchObject({ membershipId: expect.any(Number) });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      { keys: ["committee_membership_single_manager"] },
    ]);
    // الأداة كتبت أثرها، فلا يُعد الحساب «كما أنشأه الفاعل» ولو بقي المانح.
    expect(
      await failure(
        api(seed.users.system_admin, ["system_admin"]).users.resetCredentials({
          userId: seed.users.chair2,
          resetTotp: true,
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
  });

  it("delegation_self_record: التفويض للنفس يُرفض بلا حد أو أجل، ومع صاحب اعتماد آخر نشط مسجَّل، ويُقبل بهما حين لا يوجد ويُسجَّل", async () => {
    const delegations = api(seed.users.approval_authority, ["approval_authority"]).governance
      .delegations;
    const grant = (extra: Record<string, unknown>) =>
      delegations.grant({
        delegateUserId: seed.users.approval_authority,
        scope: "exception_approval",
        effectiveFrom: new Date(),
        documentReference: "قرار المجلس 3/1448",
        idempotencyKey: key(),
        ...extra,
      } as Parameters<typeof delegations.grant>[0]);
    const later = new Date(Date.now() + 30 * 86_400_000);
    const withAuthority2 = await failure(grant({ maxAmount: 3000, effectiveTo: later }));
    expect(withAuthority2.message).toContain("لا يفوّض أحد نفسه");
    expect(withAuthority2.message).toMatch(ROLE_NAMED);
    await unenroll(seed.users.authority2);
    expect(await failure(grant({ effectiveTo: later }))).toMatchObject({
      code: "FORBIDDEN",
      message: SELF_DELEGATION_LIMITS_MESSAGE,
    });
    expect(await failure(grant({ maxAmount: 3000 }))).toMatchObject({
      code: "FORBIDDEN",
      message: SELF_DELEGATION_LIMITS_MESSAGE,
    });
    const { delegationId } = await grant({ maxAmount: 3000, effectiveTo: later });
    expect(
      (
        await t.db
          .select()
          .from(authorityDelegations)
          .where(eq(authorityDelegations.id, delegationId))
      )[0]
    ).toMatchObject({
      delegateUserId: seed.users.approval_authority,
      grantedByUserId: seed.users.approval_authority,
      maxAmount: "3000.00",
    });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      { keys: ["delegation_self_record"] },
    ]);
    const sent = await notes("sod_exception_used");
    expect(sent.map(note => note.recipientUserId)).toContain(seed.users.system_admin);
    expect(sent.find(note => note.recipientUserId === seed.users.system_admin)).toMatchObject({
      applicationId: null,
    });
  });

  it("escalation_self_answer: رافع التصعيد يجيب احتياطًا حين لا مسؤول سياسة مستقل، والطرف صلب، ومع مسؤول مستقل يُرفض", async () => {
    const id = await fx.submitVerified();
    const task = await t.db.insert(caseStudyTasks).values({
      applicationId: id,
      taskType: "escalation",
      title: "تصعيد حكم",
      instructions: "ما التفسير المعتمد لهذا الحكم؟",
      createdByUserId: seed.users.policy_officer,
      strength: "mandatory",
      blocksDecision: 1,
      effectKey: `escalation:test:${key()}`,
    });
    const taskId = Number(task[0].insertId);
    const answer = () =>
      api(seed.users.policy_officer, ["policy_officer"]).casework.answerEscalation({
        taskId,
        answerAr: "التفسير المعتمد: يُطبَّق الشرط على البيانات المثبتة كما هي.",
        idempotencyKey: key(),
      });
    const second = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_po_${key()}`,
          name: "مسؤول سياسة ثان",
          role: "staff",
          loginMethod: "password",
          totpEnabledAt: new Date(),
        })
      )[0].insertId
    );
    await addRole(second, "policy_officer");
    const refused = await failure(answer());
    expect(refused.message).toContain("من رفعه");
    expect(refused.message).toMatch(ROLE_NAMED);
    await disable(second);
    await expect(answer()).resolves.toMatchObject({ ok: true });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([
      { keys: ["escalation_self_answer"], applicationId: id },
    ]);
  });

  it("admin_self_roles: مدير النظام الوحيد يضيف لحسابه دورًا مع بقاء دوره ويُسجَّل ويُشعَر بالدور الحساس؛ ومع مدير آخر مسجَّل يُرفض؛ وإزالة دوره صلبة", async () => {
    const admin = api(seed.users.system_admin, ["system_admin"]).users;
    const second = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_admin_${key()}`,
          name: "مدير ثان",
          role: "staff",
          loginMethod: "password",
          totpEnabledAt: new Date(),
        })
      )[0].insertId
    );
    await addRole(second, "system_admin");
    const refused = await failure(
      admin.setRoles({ userId: seed.users.system_admin, roles: ["system_admin", "researcher"] })
    );
    expect(refused.message).toMatch(/حسابه.*«مدير النظام»/);
    await expect(
      admin.setRoles({ userId: seed.users.system_admin, roles: ["researcher"] })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("لا يزيل مدير النظام دور مدير النظام"),
    });
    await disable(second);
    await expect(
      admin.setRoles({ userId: seed.users.system_admin, roles: ["system_admin", "researcher"] })
    ).resolves.toMatchObject({ success: true });
    expect((await sodAudits()).map(row => row.metadata)).toEqual([{ keys: ["admin_self_roles"] }]);
    expect(
      (await notes("sensitive_role_granted"))
        .map(note => note.recipientUserId)
        .sort((a, b) => a - b)
    ).toEqual(
      [seed.users.approval_authority, seed.users.authority2, seed.users.auditor].sort(
        (a, b) => a - b
      )
    );
  });

  it("إعادة بيانات الدخول: تُقبل لصاحب اعتماد أنشأه المدير ولم يدخل قط بلا علامة إعادة؛ وتُرفض بعد دخوله، وبعد إعادة تجهيزه بالأداة، وللمدقق", async () => {
    const admin = api(seed.users.system_admin, ["system_admin"]).users;
    const created = await admin.createStaff({
      email: `authority.${key().slice(0, 8)}@example.org`,
      name: "صاحب اعتماد جديد",
      roles: ["approval_authority"],
    });
    expect((await notes("sensitive_role_granted")).length).toBeGreaterThan(0);
    await expect(
      admin.resetCredentials({ userId: created.userId, resetTotp: true })
    ).resolves.toMatchObject({ success: true, totpReset: true });
    expect((await t.db.select().from(users).where(eq(users.id, created.userId)))[0]).toMatchObject({
      totpResetByAdminAt: null,
      totpEnabledAt: null,
    });
    expect((await sodAudits()).map(row => [row.entityId, row.metadata])).toEqual([
      [created.userId, { keys: ["admin_unenrolled_credential_reset"] }],
    ]);
    // دخل مرة: صف في auth_sessions ولو أُبطل.
    const now = new Date();
    await t.db.insert(authSessions).values({
      id: `s-${key()}`,
      userId: created.userId,
      kind: "staff",
      createdAt: now,
      expiresAt: now,
      lastSeenAt: now,
      revokedAt: now,
    });
    expect(
      await failure(admin.resetCredentials({ userId: created.userId, resetTotp: true }))
    ).toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("create-staff-user") });
    // حساب آخر أعاد مشغّل الخادم تجهيزه بالأداة: أدواره بلا مانح، فلا يُعد «كل أدواره منحها الفاعل»، ويُكتب أثر الأداة ويُشعَر.
    const other = await admin.createStaff({
      email: `cli.${key().slice(0, 8)}@example.org`,
      name: "حساب أعيد تجهيزه",
      roles: ["researcher"],
    });
    await provisionStaffUser({ email: other.email, roles: ["approval_authority"] });
    const [cli] = await t.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "user_staff_provisioned_cli"));
    expect(cli).toMatchObject({
      actorUserId: null,
      entityId: other.userId,
      metadata: {
        action: "reset",
        rolesBefore: ["researcher"],
        rolesAfter: ["approval_authority"],
        totpReset: true,
        enabled: true,
      },
    });
    expect(cli.message).not.toMatch(/[A-Za-z]/);
    expect(await t.db.select().from(userRoles).where(eq(userRoles.userId, other.userId))).toEqual([
      expect.objectContaining({ role: "approval_authority", grantedByUserId: null }),
    ]);
    expect(
      await failure(admin.resetCredentials({ userId: other.userId, resetTotp: true }))
    ).toMatchObject({ code: "FORBIDDEN" });
    const auditor = await admin.createStaff({
      email: `aud.${key().slice(0, 8)}@example.org`,
      name: "مدقق جديد",
      roles: ["auditor"],
    });
    expect(
      await failure(admin.resetCredentials({ userId: auditor.userId, resetTotp: true }))
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(await sodAudits()).toHaveLength(1);
  });

  it("إعادة بيانات الدخول: غسل المنح بتبديل الأدوار لا يفتح الاستثناء؛ فالشرط أن الفاعل أنشأ الحساب ولم تتغير أدواره بعدها ولا أعادت الأداة تجهيزه", async () => {
    const admin = api(seed.users.system_admin, ["system_admin"]).users;
    const resetOf = (userId: number) => admin.resetCredentials({ userId, resetTotp: true });
    // حساب أنشأه مشغّل الخادم بالأداة (أدواره بلا مانح): مرفوض، ثم يبدّل المدير دوره ويعيده فيصير المانح هو، ويبقى مرفوضًا.
    const cli = await provisionStaffUser({
      email: `cli.new.${key().slice(0, 8)}@example.org`,
      name: "صاحب اعتماد من الأداة",
      roles: ["approval_authority"],
    });
    expect(await failure(resetOf(cli.userId))).toMatchObject({ code: "FORBIDDEN" });
    await admin.setRoles({ userId: cli.userId, roles: ["researcher"] });
    await admin.setRoles({ userId: cli.userId, roles: ["approval_authority"] });
    expect(
      await t.db
        .select({ role: userRoles.role, grantedByUserId: userRoles.grantedByUserId })
        .from(userRoles)
        .where(eq(userRoles.userId, cli.userId))
    ).toEqual([{ role: "approval_authority", grantedByUserId: seed.users.system_admin }]);
    expect(await failure(resetOf(cli.userId))).toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("create-staff-user"),
    });
    // حساب أنشأه المدير نفسه ثم عدّل أدواره: لم يعد «كما أُنشئ»، فمرفوض.
    const changed = await admin.createStaff({
      email: `changed.${key().slice(0, 8)}@example.org`,
      name: "حساب عُدّلت أدواره",
      roles: ["researcher"],
    });
    await admin.setRoles({ userId: changed.userId, roles: ["approval_authority"] });
    expect(await failure(resetOf(changed.userId))).toMatchObject({ code: "FORBIDDEN" });
    // حساب أنشأه مدير نظام آخر: مرفوض.
    const secondAdmin = Number(
      (
        await t.db.insert(users).values({
          openId: `sod_admin2_${key()}`,
          name: "مدير ثان",
          role: "staff",
          loginMethod: "password",
          totpEnabledAt: new Date(),
        })
      )[0].insertId
    );
    await addRole(secondAdmin, "system_admin");
    const byOther = await api(secondAdmin, ["system_admin"]).users.createStaff({
      email: `other.${key().slice(0, 8)}@example.org`,
      name: "حساب أنشأه غيره",
      roles: ["approval_authority"],
    });
    expect(await failure(resetOf(byOther.userId))).toMatchObject({ code: "FORBIDDEN" });
    const targets = await t.db
      .select({ totpResetByAdminAt: users.totpResetByAdminAt })
      .from(users)
      .where(inArray(users.id, [cli.userId, changed.userId, byOther.userId]));
    expect(targets.every(row => row.totpResetByAdminAt === null)).toBe(true);
    expect(await sodAudits()).toEqual([]);
    expect(
      await t.db
        .select()
        .from(systemAuditEvents)
        .where(eq(systemAuditEvents.eventType, "user_credentials_reset"))
    ).toEqual([]);
  });

  it("الإفراج (setBlocking = 0) يجعل البند غير حاجب لا محسومًا، ويُشعَر به مسؤولو السياسة وأصحاب الاعتماد والمدقق عدا الفاعل مرة واحدة؛ وبوابة الإيجار تبقى للحسم", async () => {
    const register = {
      titleAr: "سقف الإيجار",
      questionAr: "ما سقف الإيجار؟",
      safeConductAr: "مخرج تصنيفي",
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["rent.amount"],
    };
    await t.db.insert(institutionalDecisions).values({
      code: "rent-cap",
      ...register,
      status: "pending_confirmation",
      blocksAutomation: 1,
    });
    const now = new Date();
    expect([
      await decisionCodeOpen(t.db, "rent-cap", now),
      await decisionCodeStatus(t.db, "rent-cap", now),
      await decisionCodeUnresolved(t.db, "rent-cap", now),
    ]).toEqual([true, "blocking", true]);
    const authority = api(seed.users.approval_authority, ["approval_authority"]).decisionRegister;
    const released = await authority.setBlocking({
      code: "rent-cap",
      blocksAutomation: false,
      reason: "مسار دراسة بشرية معتمد إلى الحسم.",
    });
    expect(released).toMatchObject({ changed: true, notified: 3 });
    expect([
      await decisionCodeOpen(t.db, "rent-cap", now),
      await decisionCodeStatus(t.db, "rent-cap", now),
      await decisionCodeUnresolved(t.db, "rent-cap", now),
    ]).toEqual([false, "released", true]);
    const sent = await notes("register_blocking_released");
    expect(sent.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.policy_officer, seed.users.authority2, seed.users.auditor].sort((a, b) => a - b)
    );
    expect(sent.find(note => note.recipientUserId === seed.users.auditor)!.dedupeKey).toBe(
      `register:rent-cap:${released.eventId}:${seed.users.auditor}`
    );
    await expect(
      authority.setBlocking({
        code: "rent-cap",
        blocksAutomation: false,
        reason: "تكرار الضغطة نفسها.",
      })
    ).resolves.toMatchObject({ changed: false });
    expect(await notes("register_blocking_released")).toHaveLength(sent.length);
    await authority.setBlocking({
      code: "rent-cap",
      blocksAutomation: true,
      reason: "إعادة الحجب حتى الحسم.",
    });
    expect(await notes("register_blocking_released")).toHaveLength(sent.length);
    const past = new Date(Date.now() - 60_000);
    await t.db
      .update(institutionalDecisions)
      .set({
        status: "resolved",
        blocksAutomation: 0,
        effectiveFrom: past,
        approvedAt: past,
        approvedByUserId: seed.users.authority2,
        resolutionAr: "حُسم",
      })
      .where(eq(institutionalDecisions.code, "rent-cap"));
    expect([
      await decisionCodeOpen(t.db, "rent-cap", now),
      await decisionCodeStatus(t.db, "rent-cap", now),
      await decisionCodeUnresolved(t.db, "rent-cap", now),
    ]).toEqual([false, "resolved", false]);
  });

  it("rent-cap المحسوم ثم المستبدل بحسم أحدث لا يعيد حجب بوابة الإيجار في T23، ويتفق معها مؤشر الأتمتة", async () => {
    const register = {
      titleAr: "سقف الإيجار",
      questionAr: "ما سقف الإيجار؟",
      safeConductAr: "مخرج تصنيفي",
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["rent.amount"],
    };
    const past = new Date(Date.now() - 60_000);
    await t.db.insert(institutionalDecisions).values({
      code: "rent-cap",
      ...register,
      status: "resolved",
      blocksAutomation: 0,
      effectiveFrom: past,
      approvedAt: past,
      approvedByUserId: seed.users.authority2,
      resolutionAr: "حُسم السقف",
    });
    const gate = async () => {
      const now = new Date();
      return [
        await decisionCodeUnresolved(t.db, "rent-cap", now),
        await decisionCodeStatus(t.db, "rent-cap", now),
        Array.from(
          automationBlockingCodes(await loadDecisionCodeStatuses(t.db, ["rent-cap"], now))
        ),
      ];
    };
    expect(await gate()).toEqual([false, "resolved", []]);
    await api(seed.users.policy_officer, ["policy_officer"]).decisionRegister.upsert({
      code: "rent-cap-r2",
      ...register,
      titleAr: "سقف الإيجار (مراجعة)",
      supersedesCode: "rent-cap",
    });
    await expect(
      api(seed.users.approval_authority, ["approval_authority"]).decisionRegister.resolve({
        code: "rent-cap-r2",
        resolutionAr: "سقف معدّل بحسم أحدث.",
        effectiveFrom: new Date(),
      })
    ).resolves.toMatchObject({ recorded: true, supersededCode: "rent-cap" });
    expect(
      (
        await t.db
          .select({ status: institutionalDecisions.status })
          .from(institutionalDecisions)
          .where(eq(institutionalDecisions.code, "rent-cap"))
      )[0]?.status
    ).toBe("superseded");
    expect(await gate()).toEqual([false, "resolved", []]);
  });

  it("في T25: اقتراح يحمل nafaqa-minimum-amount يُرفض ما دام حاجبًا، ويُقبل بعد الإفراج بلا حسم، وgetForApplication يعيد released", async () => {
    const register = {
      titleAr: "الحد الأدنى للنفقة",
      questionAr: "سؤال nafaqa-minimum-amount",
      safeConductAr: "محجوز",
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["nafaqa.amount"],
    };
    await t.db.insert(institutionalDecisions).values({
      code: "nafaqa-minimum-amount",
      ...register,
      status: "pending_confirmation",
      blocksAutomation: 1,
    });
    await fx.benefitRule();
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    await t.raw.query("UPDATE application_evaluations SET outputs = ? WHERE applicationId = ?", [
      JSON.stringify({
        amount: { tableAmount: 1000, pendingDecisionCode: "nafaqa-minimum-amount" },
      }),
      id,
    ]);
    const researcher = api(seed.users.researcher, ["researcher"]).benefits;
    const proposed = await researcher.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    });
    await api(seed.users.chair2, ["committee_chair"]).benefits.reviewProposal({
      proposalId: proposed.proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
    const approve = () =>
      api(seed.users.approval_authority, ["approval_authority"]).benefits.recordApproval({
        proposalId: proposed.proposalId,
        proposalHash: proposed.proposalHash,
        note: NOTE,
        idempotencyKey: key(),
      });
    expect(await failure(approve())).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
    });
    expect((await researcher.getForApplication({ applicationId: id })).proposals[0]).toMatchObject({
      pendingDecisionStatus: "blocking",
      pendingDecisionOpen: true,
    });
    await api(seed.users.authority2, ["approval_authority"]).decisionRegister.setBlocking({
      code: "nafaqa-minimum-amount",
      blocksAutomation: false,
      reason: "مسار بشري معتمد لما دون الحد.",
    });
    expect((await researcher.getForApplication({ applicationId: id })).proposals[0]).toMatchObject({
      pendingDecisionStatus: "released",
      pendingDecisionOpen: false,
    });
    await expect(approve()).resolves.toMatchObject({ approvalOrder: 1 });
  });

  it("(الإفراج قبل الاقتراح): الرمز غير المحسوم يُختم على الاقتراح ولو أُفرج عنه، فتظهر حالة released وملاحظة nafaqa-minimum-amount، ويعود الحجب إن أعيد", async () => {
    const register = {
      titleAr: "الحد الأدنى للنفقة",
      questionAr: "سؤال nafaqa-minimum-amount",
      safeConductAr: "محجوز",
      ownerLabel: "صاحب الاعتماد",
      sourceRef: "اختبار",
      affectedAreas: ["nafaqa.amount"],
    };
    await t.db.insert(institutionalDecisions).values({
      code: "nafaqa-minimum-amount",
      ...register,
      status: "pending_confirmation",
      blocksAutomation: 1,
    });
    const registerApi = api(seed.users.authority2, ["approval_authority"]).decisionRegister;
    await registerApi.setBlocking({
      code: "nafaqa-minimum-amount",
      blocksAutomation: false,
      reason: "مسار بشري معتمد لما دون الحد.",
    });
    await fx.benefitRule();
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    await t.raw.query("UPDATE application_evaluations SET outputs = ? WHERE applicationId = ?", [
      JSON.stringify({
        amount: { tableAmount: 1000, pendingDecisionCode: "nafaqa-minimum-amount" },
      }),
      id,
    ]);
    expect(await as.chair.decisionContext({ applicationId: id })).toMatchObject({
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionStatus: "released",
    });
    const researcher = api(seed.users.researcher, ["researcher"]).benefits;
    const proposed = await researcher.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    });
    expect((await researcher.getForApplication({ applicationId: id })).proposals[0]).toMatchObject({
      pendingDecisionCode: "nafaqa-minimum-amount",
      pendingDecisionStatus: "released",
      pendingDecisionOpen: false,
    });
    await api(seed.users.chair2, ["committee_chair"]).benefits.reviewProposal({
      proposalId: proposed.proposalId,
      status: "approved",
      note: NOTE,
      idempotencyKey: key(),
    });
    const approve = () =>
      api(seed.users.approval_authority, ["approval_authority"]).benefits.recordApproval({
        proposalId: proposed.proposalId,
        proposalHash: proposed.proposalHash,
        note: NOTE,
        idempotencyKey: key(),
      });
    await registerApi.setBlocking({
      code: "nafaqa-minimum-amount",
      blocksAutomation: true,
      reason: "إعادة الحجب حتى الحسم.",
    });
    expect(await failure(approve())).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
    });
    expect((await researcher.getForApplication({ applicationId: id })).proposals[0]).toMatchObject({
      pendingDecisionStatus: "blocking",
      pendingDecisionOpen: true,
    });
    await registerApi.setBlocking({
      code: "nafaqa-minimum-amount",
      blocksAutomation: false,
      reason: "إفراج ثان بعد المراجعة.",
    });
    await expect(approve()).resolves.toMatchObject({ approvalOrder: 1 });
  });

  it("الاعتماد المزدوج معامل: قاعدة بلا اعتماد ثنائي تكتمل باعتماد واحد لا صفر", async () => {
    await fx.benefitRule({ dualApprovalRequired: 0 });
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const proposed = await api(seed.users.researcher, ["researcher"]).benefits.propose({
      applicationId: id,
      rationale: RATIONALE,
      idempotencyKey: key(),
    });
    await expect(
      api(seed.users.chair2, ["committee_chair"]).benefits.reviewProposal({
        proposalId: proposed.proposalId,
        status: "approved",
        note: NOTE,
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { grant: "under_approval" } });
    await expect(
      api(seed.users.approval_authority, ["approval_authority"]).benefits.recordApproval({
        proposalId: proposed.proposalId,
        proposalHash: proposed.proposalHash,
        note: NOTE,
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ approvalOrder: 1, complete: true, axes: { grant: "approved" } });
    expect(
      await failure(
        api(seed.users.authority2, ["approval_authority"]).benefits.recordApproval({
          proposalId: proposed.proposalId,
          proposalHash: proposed.proposalHash,
          note: NOTE,
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
  });

  // ── حارسا المتقدم ──

  it("REASON-latin-server: decide وappeals.resolve يرفضان سبب المتقدم الذي فيه حرف لاتيني برسالة عربية، بدل إسقاطه بصمت", async () => {
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id);
    const latin = "استوفت الحالة الشروط وفق المعيار code A1 المعتمد للبرنامج.";
    const refused = await failure(
      as.chair.decide({
        applicationId: id,
        roundId,
        result: "approved",
        decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
        applicantReasonAr: latin,
        idempotencyKey: key(),
      } as Parameters<typeof as.chair.decide>[0])
    );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).toContain("بلا حروف لاتينية");
    await as.chair.decide({
      applicationId: id,
      roundId,
      result: "approved",
      decisionReason: "قرار اعتماد موثق على نتيجة الجولة.",
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    const { appealId } = await api(seed.users.applicant, ["applicant"]).appeals.file({
      applicationId: id,
      type: "data_correction",
      statement: STATEMENT,
      idempotencyKey: key(),
    });
    const reviewer = api(seed.users.approval_authority, ["approval_authority"]).appeals;
    await reviewer.startReview({ appealId, idempotencyKey: key() });
    const resolved = await failure(
      reviewer.resolve({
        appealId,
        outcome: "rejected",
        resolution: "راجعت الاعتراض فلم يثبت تغيّر الدخل بالمرفق.",
        applicantReasonAr: "رُفض اعتراضك لعدم ثبوت تغيّر الدخل ref A1.",
        idempotencyKey: key(),
      })
    );
    expect(resolved.code).toBe("BAD_REQUEST");
    expect(resolved.message).toContain("بلا حروف لاتينية");
  });

  it("VERIFY-declared-options: التحقق يقبل الخيارات المعلنة في النسخة وحدها كما في التقديم", async () => {
    const schema = {
      ...MINI_FIELD_SCHEMA,
      fields: [
        ...MINI_FIELD_SCHEMA.fields,
        {
          id: "housingOwnership",
          label: "ملكية السكن",
          kind: "select",
          stage: "applicant",
          required: false,
          options: [
            { id: "rent", labelAr: "إيجار" },
            { id: "owned", labelAr: "ملك" },
          ],
        },
      ],
    };
    await t.db
      .update(criteriaPolicyVersions)
      .set({ fieldSchema: schema })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const { applicationId } = await as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [
        {
          documentType: "identity",
          filename: "identity.pdf",
          mimeType: "application/pdf",
          base64: "data:application/pdf;base64,JVBERi0xLjQKJcTl8uXr",
        },
      ],
      idempotencyKey: key(),
    });
    const verify = (housingOwnership: string) =>
      as.researcher.verify({
        applicationId,
        verifiedData: { ...COMPLETE_DATA, housingOwnership },
        note: "تحقق من البيانات والمستندات.",
        documentChecks: [],
        idempotencyKey: key(),
      });
    const refused = await failure(verify("palace"));
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).toContain("ملكية السكن");
    await expect(verify("owned")).resolves.toMatchObject({ success: true });
  });
});
