/**
 * القرار في مرحلة اللجنة على MySQL حقيقية عبر المنفّذ (T20 وT20b وT21 وT22، والقواعد 1 و2 و3 و11 و12 و13، وإجراء decide):
 * لا قرار بلا جولة مغلقة محتسبة ولا voteSnapshot حر، والقرار يتبع اتجاه التصويت، بتصرفه الآمن، وقرار عدم العرض ببوابته
 * والتفويض لاعتماد الاستثناء، وإعادة الفتح تبطل المنفعة، والتزامن مع كتّاب الدراسة، وسياق القرار بلا أصوات.
 * ويبقى في آخره ما يخص سلامة التقديم.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationBenefitProposals,
  applicationDecisionReopenings,
  applicationDecisions,
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  completionRequests,
  deliberationPackages,
  fieldDefinitions,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { COMPLETE_DATA, actors, callerFor, key, pdf } from "./applicationFlow.contexts.support";
import {
  APPLICANT_REASON,
  APPROVAL_REASON,
  decisionFixture,
} from "./applicationFlow.decision.support";
import { benefitsRouter } from "./benefits";
import { caseworkRouter } from "./casework";
import { contextFor } from "./applicationFlow.contexts.support";
import { decisionCardFor } from "../domain/decisionWorkflow";
import { TRANSITIONS } from "@shared/workflow/transitions";

const T21_DELIBERATIONS: readonly string[] =
  TRANSITIONS.record_non_presentation.from.deliberation ?? [];

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 90_000 });
const evaluationSpy = vi.hoisted(() => ({ failNext: false }));
vi.mock("../workflow/insertEvaluation", async importOriginal => {
  const actual = await importOriginal<typeof import("../workflow/insertEvaluation")>();
  return {
    ...actual,
    insertEvaluation: vi.fn(async (...args: Parameters<typeof actual.insertEvaluation>) => {
      if (evaluationSpy.failNext) {
        evaluationSpy.failNext = false;
        throw new Error("evaluation insert failed");
      }
      return actual.insertEvaluation(...args);
    }),
  };
});

describeWithMysql("القرار: من نتيجة الجولة وحدها، وبالاتجاه نفسه", () => {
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
    storage.storagePut.mockClear();
    evaluationSpy.failNext = false;
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const decide = (
    id: number,
    result: "approved" | "rejected" | "ineligible" | "exception_approved" | "more_information",
    extra: Record<string, unknown> = {},
    caller = as.chair
  ) =>
    caller.decide({
      applicationId: id,
      result,
      decisionReason: "سبب القرار الداخلي الموثق للاختبار.",
      ...(result === "more_information"
        ? {}
        : {
            applicantReasonAr:
              result === "approved" || result === "exception_approved"
                ? APPROVAL_REASON
                : APPLICANT_REASON,
          }),
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof as.chair.decide>[0]);
  const decisions = (id: number) =>
    t.db.select().from(applicationDecisions).where(eq(applicationDecisions.applicationId, id));
  const stopsOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (failure: unknown) => failure
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return { code: (error as { code?: string }).code, ...workflowCauseOf(error) };
  };
  /** رأي الباحث كما تكتبه T12: حدث casework_policy_applied مرتبط بآخر تقييم ملتزم. */
  const opinionOn = async (id: number, message: string) => {
    const [latest] = await t.db
      .select({ id: applicationEvaluations.id })
      .from(applicationEvaluations)
      .where(
        and(
          eq(applicationEvaluations.applicationId, id),
          eq(applicationEvaluations.isPreliminary, 0)
        )
      )
      .orderBy(desc(applicationEvaluations.id))
      .limit(1);
    await t.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message,
      evaluationId: latest.id,
      metadata: {},
    });
  };

  // ── لا قرار بلا جولة، ولا voteSnapshot حر ──

  it("القرار بلا جولة يُرفض: طلب مكتمل التحقق بلا جولة مغلقة لا يقبل قرارًا نهائيًا ولا يكتب شيئًا", async () => {
    const id = await fx.submitVerified();
    await expect(decide(id, "approved")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("جولة تصويت مغلقة"),
    });
    await expect(decide(id, "rejected")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await decisions(id)).toHaveLength(0);
  });

  it("voteSnapshot الحر محذوف من المدخل: إرساله يُرفض قبل أي قراءة، والسبب للمتقدم إلزامي للقرار النهائي", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await expect(
      decide(id, "approved", {
        voteSnapshot: { totalMembers: 3, approvalVotes: 3, computedVote: "unanimous" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      as.chair.decide({
        applicationId: id,
        result: "approved",
        decisionReason: "قرار بلا سبب للمتقدم.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("سبب القرار للمتقدم"),
    });
    expect(await decisions(id)).toHaveLength(0);
  });

  it("T20: قرار على جولة إجماع يُكتب بأساس committee_vote ومعرّفات الجولة والحزمة والتقييم، ولقطة تصويت مشتقة بلا هوية المصوتين، والسبب يصل المتقدم", async () => {
    const id = await fx.submitVerified();
    const { roundId, packageId } = await fx.closedRound(id);
    const result = await decide(id, "approved", { roundId });
    expect(result).toMatchObject({
      success: true,
      transition: "record_decision",
      state: "approved",
      axes: { request: "decided", deliberation: "concluded" },
    });
    const [decision] = await decisions(id);
    expect(decision).toMatchObject({
      result: "approved",
      basis: "committee_vote",
      roundId,
      packageId,
      evaluationId: expect.any(Number),
      decidedByUserId: seed.users.committee_chair,
    });
    expect(decision.voteSnapshot).toMatchObject({
      source: "deliberation_round",
      roundId,
      resultCategory: "unanimous",
      approveCount: 1,
    });
    expect(JSON.stringify(decision.voteSnapshot)).not.toContain(
      String(seed.users.committee_member)
    );
    expect((await fx.appRow(id)).currentDecisionId).toBe(decision.id);
    // مع تفعيل مرحلة المنفعة: القرار يحمل السبب ومهلة الاعتراض (decision_recorded_appealable)، والمهلة appeal_window مفتوحة من إرسال الإشعار.
    const notices = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.recipientUserId, seed.users.applicant),
          eq(userNotifications.kind, "decision_recorded_appealable")
        )
      );
    expect(notices[0]?.body).toContain(APPROVAL_REASON);
    expect(notices[0]?.body).toContain("يحق لك الاعتراض حتى");
    const event = (
      await t.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, id),
            eq(applicationEvents.eventType, "decision_recorded")
          )
        )
    )[0];
    expect(event.applicantMessage).not.toContain("سبب القرار الداخلي");
  });

  it("roundId لجولة أقدم أو لطلب آخر لا يُقرر عليه: package_stale، وجولة طلب آخر FORBIDDEN (IDOR)", async () => {
    const id = await fx.submitVerified();
    const first = await fx.closedRound(id, { category: "tie" });
    await fx.closedRound(id);
    expect(await stopsOf(decide(id, "approved", { roundId: first.roundId }))).toMatchObject({
      code: "BAD_REQUEST",
      stops: expect.arrayContaining(["package_stale"]),
    });
    const other = await fx.submitVerified();
    const foreign = await fx.closedRound(other);
    await expect(decide(id, "approved", { roundId: foreign.roundId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await decisions(id)).toHaveLength(0);
  });

  // ── القاعدة 13 ──

  it.each([false, true])(
    "جولة minority ثم decide(approved) تعطي FORBIDDEN decision_vote_mismatch (نمط النقاط: %s)، ويُقبل الرفض",
    async scoreMapped => {
      const id = await fx.submitVerified();
      await fx.closedRound(id, { category: "minority", scoreMapped });
      for (const result of ["approved", "exception_approved"] as const) {
        const failure = await stopsOf(
          decide(
            id,
            result,
            result === "exception_approved"
              ? { exceptionReason: "استثناء موثق بمستندات علاجية." }
              : {}
          )
        );
        expect(failure).toMatchObject({
          code: "FORBIDDEN",
          stops: expect.arrayContaining(["decision_vote_mismatch"]),
        });
      }
      expect(await decisions(id)).toHaveLength(0);
      await expect(decide(id, "rejected")).resolves.toMatchObject({
        success: true,
        state: "rejected",
      });
    }
  );

  it("unanimity_undetermined في نمط النقاط ثم decide(approved) يعطي BAD_REQUEST decision_required برمز voting-unanimity-basis، وفي نمط الشروط يُقبل موسومًا", async () => {
    const scored = await fx.submitVerified();
    await fx.closedRound(scored, { category: "unanimity_undetermined", scoreMapped: true });
    expect(await stopsOf(decide(scored, "approved"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: expect.arrayContaining(["decision_required"]),
      decisionCode: "voting-unanimity-basis",
    });
    expect(await decisions(scored)).toHaveLength(0);
    // نمط الشروط يعامل unanimity_undetermined أغلبية (12 نقطة). مع الدخل 1000 (25) والمعالين 4 (10) والعمر 45 (7) والإيجار (10) تبلغ نقاط ما قبل
    // الصوت 52 فيكون المجموع 64 دون الحد 65 (غير مؤهل حسابيًا)؛ فتُضاف حالة مزمنة (4 نقاط): 56 + 12 = 68 فتُعتمد اعتمادًا عاديًا.
    const plain = await fx.submitVerified({ ...COMPLETE_DATA, healthStatus: "chronic" });
    await fx.closedRound(plain, { category: "unanimity_undetermined" });
    await expect(decide(plain, "approved")).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
    expect((await decisions(plain))[0].voteSnapshot).toMatchObject({
      decisionCode: "voting-unanimity-basis",
    });
  });

  // ── القاعدة 12 والقاعدتان 1 و2 ──

  it("رئيس بلا عضوية سارية يسجل القرار: FORBIDDEN membership_inactive، والصلاحية من الدور وحدها لا تكفي", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    expect(await stopsOf(decide(id, "approved", {}, as.chair2))).toMatchObject({
      code: "FORBIDDEN",
      stops: expect.arrayContaining(["membership_inactive"]),
    });
    await fx.grantMembership(seed.users.chair2, "chair", new Date(Date.now() + 86_400_000));
    expect(await stopsOf(decide(id, "approved", {}, as.chair2))).toMatchObject({
      code: "FORBIDDEN",
      stops: expect.arrayContaining(["membership_inactive"]),
    });
    expect(await decisions(id)).toHaveLength(0);
  });

  it("القاعدة 1: صاحب الطلب لا يقرر فيه ولو كان رئيسًا بعضوية سارية، والقاعدة 2: من درس الطلب لا يقرر", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await t.raw.query("UPDATE support_applications SET applicantUserId = ? WHERE id = ?", [
      seed.users.committee_chair,
      id,
    ]);
    await expect(decide(id, "approved")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await t.raw.query("UPDATE support_applications SET applicantUserId = ? WHERE id = ?", [
      seed.users.applicant,
      id,
    ]);
    const dual = callerFor(seed.users.chair2, ["committee_chair", "researcher"]);
    await fx.grantMembership(seed.users.chair2, "chair");
    const studied = await fx.submitVerified();
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, studied));
    await dual.verify({
      applicationId: studied,
      verifiedData: COMPLETE_DATA,
      note: "تحقق ثانٍ من الرئيس الباحث.",
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
    });
    await expect(decide(studied, "approved", {}, dual)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("الذي درس الطلب"),
    });
    // أُسند الطلب لباحث آخر بعده: يبقى «من درس الطلب» تحت القفل (SOD_CHECKS) فيمنعه بـ sod_violation.
    await as.researcher.verify({
      applicationId: studied,
      verifiedData: COMPLETE_DATA,
      note: "تحقق الباحث المسند بعد الرئيس.",
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
    });
    expect((await fx.appRow(studied)).assignedCaseWorkerId).toBe(seed.users.researcher);
    await fx.closedRound(studied);
    expect(await stopsOf(decide(studied, "approved", {}, dual))).toMatchObject({
      code: "FORBIDDEN",
      stops: expect.arrayContaining(["sod_violation"]),
    });
    expect(await decisions(studied)).toHaveLength(0);
  });

  // ── اعتماد الاستثناء والتفويض (القاعدة 11) ──

  it("exception_approved بلا تفويض delegation_missing، وبتفويض محدود الحد ومبلغ حزمة غير محدد delegation_missing، وبمبلغ ضمن الحد يُقبل", async () => {
    const data = { ...COMPLETE_DATA, monthlyIncome: 11000 };
    const id = await fx.submitVerified(data);
    await fx.closedRound(id);
    const exception = { exceptionReason: "دخل مرتفع مع التزامات علاجية موثقة." };
    expect(await stopsOf(decide(id, "exception_approved", exception))).toMatchObject({
      code: "FORBIDDEN",
      stops: expect.arrayContaining(["delegation_missing"]),
    });
    const limited = await fx.delegation(seed.users.committee_chair, { maxAmount: "5000.00" });
    expect(
      await stopsOf(decide(id, "exception_approved", { ...exception, delegationId: limited }))
    ).toMatchObject({ code: "FORBIDDEN", stops: expect.arrayContaining(["delegation_missing"]) });
    const foreign = await fx.delegation(seed.users.chair2, {});
    expect(
      await stopsOf(decide(id, "exception_approved", { ...exception, delegationId: foreign }))
    ).toMatchObject({ code: "FORBIDDEN", stops: expect.arrayContaining(["delegation_missing"]) });
    await fx.closedRound(id, { recommendedAmount: "3000.00" });
    await expect(decide(id, "exception_approved", exception)).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
    expect((await decisions(id))[0]).toMatchObject({
      result: "exception_approved",
      basis: "committee_vote",
      exceptionReason: exception.exceptionReason,
    });
  });

  it("الاعتماد العادي لحالة انطبق عليها استثناء في قراءة اللجنة يُرفض decision_required ولو كانت الجولة بالإجماع", async () => {
    const id = await fx.submitVerified({ ...COMPLETE_DATA, monthlyIncome: 11000 });
    await fx.closedRound(id);
    expect(await stopsOf(decide(id, "approved"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: expect.arrayContaining(["decision_required"]),
    });
  });

  it("تغيّر dataRevision بعد تجميد الحزمة يمنع القرار بلا استثناء (package_stale)", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await t.raw.query(
      "UPDATE support_applications SET dataRevision = dataRevision + 1 WHERE id = ?",
      [id]
    );
    expect(await stopsOf(decide(id, "approved"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: expect.arrayContaining(["package_stale"]),
    });
  });

  // ── T20b ──

  it("T20b على جولة بنتيجة: قرار more_information بأساس committee_vote، وطلب استكمال ومهلة، والطلب ناقص بحاجة إعادة عرض", async () => {
    const id = await fx.submitVerified();
    const { roundId } = await fx.closedRound(id, { category: "majority" });
    await expect(
      decide(id, "more_information", {
        items: [
          { code: "statement", documentType: "bank_statement", labelAr: "كشف الحساب البنكي" },
        ],
      })
    ).resolves.toMatchObject({
      success: true,
      transition: "record_more_information",
      axes: { request: "submitted", verification: "incomplete", deliberation: "needs_represent" },
    });
    expect((await decisions(id))[0]).toMatchObject({
      result: "more_information",
      basis: "committee_vote",
      roundId,
    });
    expect(
      (
        await t.db
          .select()
          .from(completionRequests)
          .where(
            and(eq(completionRequests.applicationId, id), eq(completionRequests.status, "open"))
          )
      )[0]
    ).toMatchObject({
      source: "decision_more_information",
      deadlineId: expect.any(Number),
      items: [expect.objectContaining({ code: "statement" })],
    });
    expect((await fx.appRow(id)).currentDecisionId).toBeNull();
  });

  it("voting-more-info-tie: التعادل مع block (الافتراضي) يرفض طلب المعلومات decision_required(voting-more-info-tie)، وprocedural_no_vote يقبله بأساس procedural، وtie_favors_more_information يقبله على التعادل", async () => {
    const blocked = await fx.submitVerified();
    await fx.closedRound(blocked, { category: "tie" });
    expect((await fx.appRow(blocked)).deliberationStatus).toBe("needs_represent");
    expect(await stopsOf(decide(blocked, "more_information"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "voting-more-info-tie",
    });
    const procedural = await fx.submitVerified();
    await fx.closedRound(procedural, {
      category: "tie",
      policy: { moreInformationTieRule: "procedural_no_vote" },
    });
    await expect(decide(procedural, "more_information")).resolves.toMatchObject({ success: true });
    expect((await decisions(procedural))[0]).toMatchObject({ basis: "procedural", roundId: null });
    const favors = await fx.submitVerified();
    const favorsRound = await fx.closedRound(favors, {
      category: "tie",
      policy: { moreInformationTieRule: "tie_favors_more_information" },
    });
    await expect(decide(favors, "more_information")).resolves.toMatchObject({ success: true });
    // الأساس من تعريف الواحد: التعادل مع tie_favors بأساس التصويت وجولته.
    expect((await decisions(favors))[0]).toMatchObject({
      basis: "committee_vote",
      roundId: favorsRound.roundId,
      packageId: favorsRound.packageId,
    });
  });

  it(" جولة quorum_not_met مغلقة مع block (الافتراضي) تقبل طلب المعلومات إجراءً (procedural)، وجولة على حزمة منسوخة لا تُعتبر", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id, { category: "quorum_not_met" });
    expect((await fx.appRow(id)).deliberationStatus).toBe("needs_represent");
    await expect(decide(id, "more_information")).resolves.toMatchObject({
      success: true,
      transition: "record_more_information",
    });
    expect((await decisions(id))[0]).toMatchObject({
      result: "more_information",
      basis: "procedural",
      roundId: null,
    });
    // جولة بالأغلبية لكن حزمتها نُسخت (T18 أو T19): كأن لا جولة، فيُرفض تحت block.
    const stale = await fx.submitVerified();
    const { packageId } = await fx.closedRound(stale, { category: "majority" });
    await t.db
      .update(deliberationPackages)
      .set({ supersededAt: new Date(), supersededReason: "test_material" })
      .where(eq(deliberationPackages.id, packageId));
    await t.db
      .update(supportApplications)
      .set({ deliberationStatus: "needs_represent", state: "ready_for_committee" })
      .where(eq(supportApplications.id, stale));
    expect(await stopsOf(decide(stale, "more_information"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["decision_required"],
      decisionCode: "voting-more-info-tie",
    });
  });

  // ── T21 قرار عدم العرض ──

  it("T21: بوابة لا تبلغ حد العرض مع رأي مكتوب من الباحث تعطي قرار ineligible بأساس presentation_gate، والبوابة البالغة ترفضه", async () => {
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    const id = await fx.submitVerified();
    await expect(decide(id, "ineligible")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await opinionOn(id, "رأي الباحث: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.");
    await expect(decide(id, "ineligible")).resolves.toMatchObject({
      success: true,
      transition: "record_non_presentation",
      axes: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
    });
    expect((await decisions(id))[0]).toMatchObject({
      result: "ineligible",
      basis: "presentation_gate",
      roundId: null,
    });
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 1 },
    });
    const reachable = await fx.submitVerified();
    await opinionOn(reachable, "رأي الباحث: الحالة تبلغ حد العرض وتحال للجنة.");
    expect(await stopsOf(decide(reachable, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: expect.arrayContaining(["invalid_from_state"]),
    });
  });

  it("T21 لا يُبنى على تقييم قديم: حقيقة جديدة بعد تقييم تحت الحد ترفض قرار عدم العرض، وإعادة قراءة السياسة على البيانات الجديدة تقبله", async () => {
    await t.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري للأسرة",
      kind: "numeric_band",
    });
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    const id = await fx.submitVerified();
    await opinionOn(id, "رأي الباحث: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.");
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    const before = (await fx.appRow(id)).dataRevision;
    await researcher.recordFact({
      applicationId: id,
      fieldKey: "monthlyIncome",
      fieldLabel: "إجمالي الدخل الشهري",
      valueKind: "declared",
      value: { value: 900 },
      evidenceState: "declared",
      idempotencyKey: key(),
    });
    expect((await fx.appRow(id)).dataRevision).toBeGreaterThan(before);
    // السبب الأدق package_stale (طلب اختياري) لا invalid_from_state، والخطأ BAD_REQUEST.
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["package_stale"],
    });
    const stale = await decide(id, "ineligible").then(
      () => null,
      (error: unknown) => error
    );
    expect(stale).toMatchObject({ message: expect.stringContaining("تقييم قديم") });
    expect(workflowCauseOf(stale)?.stops).toEqual(["package_stale"]);
    expect(await decisions(id)).toHaveLength(0);
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث بعد الحقيقة الجديدة: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      idempotencyKey: key(),
    });
    await expect(decide(id, "ineligible")).resolves.toMatchObject({
      success: true,
      transition: "record_non_presentation",
    });
    const [decision] = await decisions(id);
    const [{ dataRevision }] = await t.db
      .select({ dataRevision: applicationEvaluations.dataRevision })
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.id, decision.evaluationId!));
    expect(dataRevision).toBe((await fx.appRow(id)).dataRevision);
  });

  it("رأي الباحث مرتبط بالتقييم الذي تبني عليه البوابة: رأي على تقييم سابق لا يجيز قرار عدم العرض بعد T11 غيّر البيانات (missing_data)، ورأي بلا تقييم أو على تقييم آخر لا يكفي، ورأي T12 على التقييم الجديد يجيزه", async () => {
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    const id = await fx.submitVerified();
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث على البيانات الأولى: الحالة تبلغ حد العرض وتحال للجنة.",
      idempotencyKey: key(),
    });
    const before = await fx.appRow(id);
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    await as.researcher.verify({
      applicationId: id,
      verifiedData: { ...COMPLETE_DATA, monthlyIncome: 9000, dependents: 1 },
      note: "تحقق جديد بعد مستندات دخل محدثة.",
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    const after = await fx.appRow(id);
    expect(after.dataRevision).toBeGreaterThan(before.dataRevision);
    // البوابة تمر (تقييم T11 ملتزم على المراجعة الحالية وتحت الحد)، والرأي وحده مرتبط بتقييم سابق: يُرفض بلا كتابة.
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    await expect(decide(id, "ineligible")).rejects.toMatchObject({
      message: expect.stringContaining("التقييم الحالي"),
    });
    // رأي طويل بلا تقييم (أو على تقييم طلب آخر) لا يُحتسب.
    await t.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      eventType: "casework_policy_applied",
      message: "رأي الباحث بلا تقييم: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      metadata: {},
    });
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    expect(await decisions(id)).toHaveLength(0);
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث على البيانات المحدثة: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      idempotencyKey: key(),
    });
    await expect(decide(id, "ineligible")).resolves.toMatchObject({
      success: true,
      transition: "record_non_presentation",
    });
    const [decision] = await decisions(id);
    const [opinion] = await t.db
      .select({ evaluationId: applicationEvents.evaluationId })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "casework_policy_applied")
        )
      )
      .orderBy(desc(applicationEvents.id))
      .limit(1);
    expect(decision.evaluationId).toBe(opinion.evaluationId);
  });

  it("خريطة decide لعدم الأهلية تتبع مداولات بطاقة T21 نفسها، فلا تفترق عنها", () => {
    for (const deliberation of [
      "not_required",
      "in_preparation",
      "awaiting_vote",
      "awaiting_decision",
      "needs_represent",
      "concluded",
    ] as const) {
      expect(decisionCardFor("ineligible", { deliberation }), deliberation).toBe(
        T21_DELIBERATIONS.includes(deliberation) ? "record_non_presentation" : "record_decision"
      );
      expect(decisionCardFor("rejected", { deliberation }), deliberation).toBe("record_decision");
    }
  });

  it("في بطاقة T21 (needs_represent): إعادة فتح ثم تقييم تحت حد العرض: توصية الحزمة القديمة لا تكفي، ورأي الباحث الجديد يسمح بقرار عدم العرض فلا ينغلق الطلب", async () => {
    const id = await fx.submitVerified();
    const { packageId } = await fx.closedRound(id);
    await decide(id, "approved");
    await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر ما يقتضي إعادة دراسة الحالة مع إبقاء القرار التاريخي.",
      idempotencyKey: key(),
    });
    expect((await fx.appRow(id)).deliberationStatus).toBe("needs_represent");
    await fx.workflowSchema({
      presentationGate: { mode: "score_reachable", maxVoteScore: 20, finalThreshold: 200 },
    });
    expect(await stopsOf(decide(id, "ineligible"))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["missing_data"],
    });
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    await researcher.applyPolicyFacts({
      applicationId: id,
      note: "رأي الباحث بعد إعادة الفتح: لا تبلغ الحالة حد العرض بأقصى نقاط التصويت.",
      idempotencyKey: key(),
    });
    await expect(decide(id, "ineligible")).resolves.toMatchObject({
      success: true,
      transition: "record_non_presentation",
      axes: { request: "decided", eligibility: "does_not_meet", deliberation: "not_required" },
    });
    const all = await decisions(id);
    expect(all.at(-1)).toMatchObject({
      result: "ineligible",
      basis: "presentation_gate",
      supersedesDecisionId: all[0].id,
    });
    expect(
      (
        await t.db.select().from(deliberationPackages).where(eq(deliberationPackages.id, packageId))
      )[0].supersededAt
    ).not.toBeNull();
  });

  it("بطاقة T21 تعلن needs_represent، وT13 يستأنف بها عند presentation_gate_below", () => {
    expect(T21_DELIBERATIONS).toEqual(["not_required", "in_preparation", "needs_represent"]);
    expect(TRANSITIONS.refer_to_committee.resumeWith).toContain("record_non_presentation");
  });

  // المنفّذ يركّب applicantMessage من القالب وapplicantReasonAr المعاين (applicantEventMessageFor).
  it("سبب المتقدم يبقى في خطه الزمني (applicantMessage) لقرار T20، لا في الإشعار وحده", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    await expect(decide(id, "approved")).resolves.toMatchObject({ success: true });
    const [event] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.eventType, "decision_recorded")
        )
      );
    expect(event.visibility).toBe("applicant");
    expect(event.applicantMessage).toContain(APPROVAL_REASON);
    expect(event.applicantMessage).not.toContain("سبب القرار الداخلي");
  });

  // ── T22 إعادة الفتح ──

  it("إعادة الفتح: صاحب القرار ومصوّت جولته FORBIDDEN، وغيرهما يعيد الفتح فتبطل المنفعة وتُلغى المنحة، ثم يُقبل اقتراح جديد بعد القرار البديل", async () => {
    await fx.benefitRule();
    const id = await fx.submitVerified();
    await fx.closedRound(id, { voters: [seed.users.authority2] });
    await decide(id, "approved");
    const researcher = benefitsRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    const { proposalId } = await researcher.propose({
      applicationId: id,
      rationale: "اقتراح منفعة ثابتة بحسب القاعدة.",
      idempotencyKey: key(),
    });
    expect((await fx.appRow(id)).grantStatus).toBe("proposed");
    const decider = callerFor(seed.users.committee_chair, [
      "committee_chair",
      "approval_authority",
    ]);
    expect(
      await stopsOf(
        decider.reopenDecision({
          applicationId: id,
          reason: "إعادة فتح ممن سجل القرار نفسه لا تُقبل.",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["sod_violation"] });
    await expect(
      as.authority2.reopenDecision({
        applicationId: id,
        reason: "إعادة فتح ممن صوّت في جولة القرار لا تُقبل.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("صوّت") });
    const reopened = await as.authority.reopenDecision({
      applicationId: id,
      reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار مع إبقاء تاريخه.",
      idempotencyKey: key(),
    });
    expect(reopened.axes).toMatchObject({
      request: "submitted",
      deliberation: "needs_represent",
      grant: "cancelled",
    });
    expect(
      (
        await t.db
          .select()
          .from(applicationBenefitProposals)
          .where(eq(applicationBenefitProposals.id, proposalId))
      )[0]
    ).toMatchObject({
      status: "invalidated",
      invalidatedReason: "decision_reopened",
      invalidatedAt: expect.any(Date),
    });
    await t.raw.query(
      "UPDATE support_applications SET verificationStatus = 'complete' WHERE id = ?",
      [id]
    );
    await fx.closedRound(id);
    await expect(decide(id, "approved")).resolves.toMatchObject({
      success: true,
      state: "approved",
    });
    const all = await decisions(id);
    expect(all.at(-1)).toMatchObject({ supersedesDecisionId: all[0].id });
    expect(
      (
        await t.db
          .select()
          .from(applicationDecisionReopenings)
          .where(eq(applicationDecisionReopenings.id, reopened.reopeningId))
      )[0]
    ).toMatchObject({ status: "closed", replacementDecisionId: all.at(-1)!.id });
    await expect(
      researcher.propose({
        applicationId: id,
        rationale: "اقتراح جديد بعد القرار البديل.",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ success: true });
    expect((await fx.appRow(id)).grantStatus).toBe("proposed");
  });

  // ── التزامن ومنع التكرار ──

  it("Promise.all([decide, recordFact]): إما يُرفض القرار وإما تُرفض الحقيقة بـ final_state_locked، ولا يكتب الاثنان معًا", async () => {
    await t.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري للأسرة",
      kind: "numeric_band",
    });
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    const researcher = caseworkRouter.createCaller(
      contextFor(seed.users.researcher, ["researcher"])
    );
    const [decision, fact] = await Promise.allSettled([
      decide(id, "approved"),
      researcher.recordFact({
        applicationId: id,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "declared",
        value: { value: 2500 },
        evidenceState: "declared",
        idempotencyKey: key(),
      }),
    ]);
    expect(decision.status === "fulfilled" && fact.status === "fulfilled").toBe(false);
    if (decision.status === "fulfilled") {
      expect(fact.status).toBe("rejected");
      expect(workflowCauseOf((fact as PromiseRejectedResult).reason)?.stops).toContain(
        "final_state_locked"
      );
    } else {
      expect(await decisions(id)).toHaveLength(0);
    }
  });

  it("قراران متزامنان بمفتاحين مختلفين: يُكتب واحد فقط، والمفتاح نفسه يعيد النتيجة المحفوظة دون كتابة", async () => {
    const id = await fx.submitVerified();
    await fx.closedRound(id);
    const outcomes = await Promise.allSettled([decide(id, "approved"), decide(id, "rejected")]);
    expect(outcomes.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await decisions(id)).toHaveLength(1);
    const again = await fx.submitVerified();
    await fx.closedRound(again);
    const idempotencyKey = key();
    const first = await decide(again, "approved", { idempotencyKey });
    await expect(decide(again, "approved", { idempotencyKey })).resolves.toMatchObject({
      decisionId: first.decisionId,
    });
    expect(await decisions(again)).toHaveLength(1);
  });

  // ── سياق القرار ──

  it("decisionContext: جولة minority في نمط النقاط بلا approved، ولا قيمة صوت ولا هوية مصوّت، وعضو بلا decision.record FORBIDDEN", async () => {
    const id = await fx.submitVerified();
    const { roundId, packageId } = await fx.closedRound(id, {
      category: "minority",
      scoreMapped: true,
    });
    const context = await as.chair.decisionContext({ applicationId: id });
    expect(context).toMatchObject({
      roundId,
      packageId,
      resultCategory: "minority",
      outcome: "decision_ready",
      scoreMapped: true,
      castingVoteUsed: false,
      pendingDecisionCode: null,
    });
    expect(context.allowedResults).not.toContain("approved");
    expect(context.allowedResults).not.toContain("exception_approved");
    expect(context.allowedResults).toEqual(
      expect.arrayContaining(["rejected", "ineligible", "more_information"])
    );
    expect(JSON.stringify(context)).not.toMatch(/"approve"|voterUserId|memberSnapshot/);
    expect(JSON.stringify(context)).not.toContain(`:${seed.users.committee_member}`);
    await expect(as.member.decisionContext({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // طلب لم يُحل ولا يقع تحت حد العرض ليس مصدر T21، فلا يقرؤه الرئيس قبل الإحالة.
    const fresh = await fx.submitVerified();
    await expect(as.chair.decisionContext({ applicationId: fresh })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("decisionContext بمعرّف طلب لا يقرؤه الفاعل أو هو طرف فيه FORBIDDEN (IDOR)", async () => {
    const id = await fx.submitVerified();
    await t.raw.query("UPDATE support_applications SET applicantUserId = ? WHERE id = ?", [
      seed.users.committee_chair,
      id,
    ]);
    await expect(as.chair.decisionContext({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as.applicant.decisionContext({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  // ── سلامة التقديم ──

  it("يرفض أكثر من 10 مرفقات قبل أي قراءة أو رفع", async () => {
    const many = Array.from({ length: 11 }, (_, index) => pdf("identity", `extra-${index}.pdf`));
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: many,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("يكتب الطلب والمرفقات والتقييم والأحداث في معاملة واحدة: فشل التقييم يلغي التقديم كله", async () => {
    evaluationSpy.failNext = true;
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toThrow();
    expect(await t.db.select().from(supportApplications)).toHaveLength(0);
    expect(await t.db.select().from(applicationDocuments)).toHaveLength(0);
    expect(await t.db.select().from(applicationEvents)).toHaveLength(0);
    expect(await t.db.select().from(deliberationPackages)).toHaveLength(0);
  });
});
