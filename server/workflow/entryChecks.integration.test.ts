/**
 * فحوص الدخول وفصل الواجبات والمستلمون على MySQL حقيقية: الحراس القائمة برموز التوقف
 * والبنود من قائمة معرّفة، والتحقق من النسخة، والقاعدتان 2 و3، وتصفية المستلمين بالقاعدة 1 والحساب المعطل.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationDecisionReopenings,
  applicationDecisions,
  applicationEvents,
  caseStudyTasks,
  supportApplications,
  userRoles,
  users,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { axesFromRow } from "@shared/workflow/axes";
import { TRANSITIONS, type TransitionKey } from "@shared/workflow/transitions";
import { resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { systemContext, type ActorContext, type LockedApplication } from "./contract";
import { ENTRY_CHECKS, SOD_CHECKS, partyRelation } from "./entryChecks";
import { resolveRecipients } from "./recipients";

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: { id, roles } as never,
  req: {} as never,
  res: {} as never,
});

describeWithMysql("فحوص الدخول وفصل الواجبات والمستلمون", () => {
  const database = useTestDatabase({ bindAppDatabase: false });
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const createApp = async (
    patch: Partial<typeof supportApplications.$inferInsert> = {}
  ): Promise<LockedApplication> => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-C-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      ...patch,
    });
    const [row] = await database.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.id, Number(created[0].insertId)));
    return { ...row, axes: axesFromRow(row) };
  };
  const check = (
    key: keyof typeof ENTRY_CHECKS,
    app: LockedApplication | null,
    actor: ActorContext,
    input: unknown = {},
    card: TransitionKey = "record_verification"
  ) =>
    database.db.transaction(tx =>
      ENTRY_CHECKS[key]({
        tx,
        app,
        axes:
          app?.axes ??
          axesFromRow({
            requestStatus: "draft",
            verificationStatus: "not_started",
            eligibilityStatus: "undetermined",
            deliberationStatus: "not_required",
            grantStatus: "undetermined",
            fundingStatus: "unallocated",
            paymentStatus: "not_created",
            appealStatus: "none",
          }),
        actor,
        card: TRANSITIONS[card],
        input,
        now: new Date(),
        config: resolveWorkflowConfig(null),
      })
    );
  const sod = (key: keyof typeof SOD_CHECKS, app: LockedApplication, actorUserId: number) =>
    database.db.transaction(tx =>
      SOD_CHECKS[key]({
        tx,
        app,
        axes: app.axes,
        actor: ctxFor(actorUserId, ["researcher"]),
        card: TRANSITIONS.record_decision_interim,
        input: {},
        now: new Date(),
        config: resolveWorkflowConfig(null),
        actorUserId,
      })
    );

  it("legacy_verify_guards وlegacy_decision_guards: حالة نهائية final_state_locked، ومهمة مفتوحة open_mandatory_task، وقرار بلا إعادة فتح reopening_required", async () => {
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const decided = await createApp({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
    });
    expect(await check("legacy_verify_guards", decided, researcher)).toMatchObject({
      ok: false,
      stops: ["final_state_locked"],
    });
    const open = await createApp();
    expect(await check("legacy_verify_guards", open, researcher)).toEqual({ ok: true });
    await database.db.insert(caseStudyTasks).values({
      applicationId: open.id,
      taskType: "follow_up",
      title: "مراجعة إحالة",
      instructions: "تعليمات",
      createdByUserId: seed.users.researcher,
    });
    expect(await check("legacy_decision_guards", open, researcher)).toMatchObject({
      ok: false,
      stops: ["open_mandatory_task"],
    });
    const reopened = await createApp();
    await database.db.insert(applicationDecisions).values({
      applicationId: reopened.id,
      policyVersionId: seed.policyVersionId,
      result: "approved",
      decisionReason: "اعتماد",
      decidedByUserId: seed.users.committee_chair,
    });
    expect(await check("legacy_decision_guards", reopened, researcher)).toMatchObject({
      ok: false,
      stops: ["reopening_required"],
    });
    const [decision] = await database.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, reopened.id));
    await database.db.insert(applicationDecisionReopenings).values({
      applicationId: reopened.id,
      originalDecisionId: decision.id,
      requestReason: "سبب موثق لإعادة الفتح",
      requestedByUserId: seed.users.approval_authority,
    });
    expect(await check("legacy_decision_guards", reopened, researcher)).toEqual({ ok: true });
    expect(
      await check(
        "legacy_decision_guards",
        await createApp({ state: "submitted", verificationStatus: "not_started" }),
        researcher
      )
    ).toMatchObject({ ok: false, stops: ["invalid_from_state"] });
  });

  it("completion_items_defined: بنود من 1 إلى 20 فريدة، نوع مستند أو حقيقة معرّفة في النسخة، وإلا unmapped_option", async () => {
    const app = await createApp();
    const researcher = ctxFor(seed.users.researcher, ["researcher"]);
    const item = { code: "income", labelAr: "الدخل الشهري", howToSubmitAr: "أرسل تعريف الراتب" };
    expect(
      await check("completion_items_defined", app, researcher, {
        items: [{ ...item, factKey: "monthlyIncome" }],
      })
    ).toEqual({ ok: true });
    expect(
      await check("completion_items_defined", app, researcher, {
        items: [{ ...item, documentType: "salary_certificate" }],
      })
    ).toEqual({ ok: true });
    for (const items of [
      [],
      [item],
      [{ ...item, factKey: "notInVersion" }],
      [{ ...item, documentType: "Bad Type" }],
      [
        { ...item, documentType: "a" },
        { ...item, documentType: "b" },
      ],
    ]) {
      expect(await check("completion_items_defined", app, researcher, { items })).toMatchObject({
        ok: false,
        stops: ["unmapped_option"],
      });
    }
  });

  it("validate_against_policy وpolicy_effective_at_reference_date: المستند المطلوب من المدخل أو المحفوظ، والنسخة النشطة", async () => {
    const draft = await createApp({
      state: "draft",
      requestStatus: "draft",
      verificationStatus: "not_started",
    });
    const applicant = ctxFor(seed.users.applicant, ["applicant"]);
    expect(await check("validate_against_policy", draft, applicant, {})).toMatchObject({
      ok: false,
      stops: ["missing_data"],
    });
    expect(
      await check("validate_against_policy", draft, applicant, {
        documents: [{ documentType: "identity" }],
      })
    ).toEqual({ ok: true });
    expect(await check("policy_effective_at_reference_date", draft, applicant)).toEqual({
      ok: true,
    });
    const noPolicy = await createApp({
      supportTypeId: seed.supportTypeId,
      state: "draft",
      requestStatus: "draft",
      verificationStatus: "not_started",
    });
    // (0019): نافذة السريان هي السلطة لا المؤشر النشط، فتُغلق نافذة النسخة الوحيدة في الماضي.
    await database.raw.query(
      "UPDATE criteria_policy_versions SET effectiveFrom = NOW(3) - INTERVAL 2 DAY, effectiveTo = NOW(3) - INTERVAL 1 DAY WHERE id = ?",
      [seed.policyVersionId]
    );
    expect(await check("policy_effective_at_reference_date", noPolicy, applicant)).toMatchObject({
      ok: false,
      stops: ["policy_not_effective"],
    });
  });

  it("party_of_application: الطرف بصفته وحدها، والنظام والمتقدم الآخر FORBIDDEN، والطلب الجديد يمر", async () => {
    const app = await createApp({ submittedByUserId: seed.users.proxy_applicant });
    expect(partyRelation(ctxFor(seed.users.applicant, ["applicant"]), app)).toBe("applicant");
    expect(partyRelation(ctxFor(seed.users.proxy_applicant, ["proxy_applicant"]), app)).toBe(
      "proxy"
    );
    expect(partyRelation(ctxFor(seed.users.proxy_applicant, ["researcher"]), app)).toBeNull();
    expect(
      await check(
        "party_of_application",
        app,
        ctxFor(seed.users.proxy_applicant, ["proxy_applicant"]),
        {},
        "withdraw"
      )
    ).toEqual({ ok: true });
    await expect(
      check(
        "party_of_application",
        app,
        ctxFor(seed.users.otherApplicant, ["applicant"]),
        {},
        "withdraw"
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      check("party_of_application", app, systemContext("x"), {}, "withdraw")
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await check(
        "party_of_application",
        null,
        ctxFor(seed.users.applicant, ["applicant"]),
        {},
        "save_draft"
      )
    ).toEqual({ ok: true });
  });

  it("القاعدة 2: من درس الطلب (حدث دراسة) لا يسجل قراره، والقاعدة 3: صاحب القرار لا يعيد فتحه", async () => {
    const app = await createApp();
    expect(await sod("researcher_not_decider", app, seed.users.researcher2)).toBeNull();
    await database.db.insert(applicationEvents).values({
      applicationId: app.id,
      actorUserId: seed.users.researcher2,
      eventType: "case_fact_recorded",
      message: "سُجلت حقيقة",
    });
    expect(await sod("researcher_not_decider", app, seed.users.researcher2)).toMatch(/درس الطلب/);
    expect(await sod("party_conflict", app, seed.users.applicant)).toMatch(/صاحب الطلب/);
    const decided = await createApp({
      state: "approved",
      requestStatus: "decided",
      verificationStatus: "complete",
      deliberationStatus: "concluded",
    });
    await database.db.insert(applicationDecisions).values({
      applicationId: decided.id,
      policyVersionId: seed.policyVersionId,
      result: "approved",
      decisionReason: "اعتماد",
      decidedByUserId: seed.users.approval_authority,
    });
    expect(
      await sod("reopen_not_decider_or_voter", decided, seed.users.approval_authority)
    ).toMatch(/سجل القرار/);
    expect(await sod("reopen_not_decider_or_voter", decided, seed.users.authority2)).toBeNull();
    // القاعدة 12 منفذة؛ بلا عضوية رئاسة سارية في لجنة الجولة يُرفض ولو حمل الصلاحية.
    expect(await sod("session_manager", decided, seed.users.authority2)).toMatch(
      /عضوية رئاسة سارية/
    );
  });

  it("المستلمون: المجمع بلا أطراف الطلب ولا الفاعل ولا المعطلين، والمسند أولًا ثم المجمع، وجهة المتقدم بحسب الفاعل", async () => {
    const app = await createApp({
      submittedByUserId: seed.users.researcher2,
      assignedCaseWorkerId: null,
    });
    // المدخل بالنيابة يُشعر بصفته الحالية: دور يمنح application.read.submitted في user_roles.
    await database.db
      .insert(userRoles)
      .values({ userId: seed.users.researcher2, role: "proxy_applicant" });
    await database.db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, seed.users.researcher));
    const resolve = (
      rule: Parameters<typeof resolveRecipients>[0],
      actorUserId: number | null,
      patch: Partial<LockedApplication> = {}
    ) =>
      database.db.transaction(tx =>
        resolveRecipients(rule, {
          tx,
          app: {
            id: app.id,
            applicantUserId: app.applicantUserId,
            submittedByUserId: app.submittedByUserId,
            assignedCaseWorkerId: app.assignedCaseWorkerId,
            ...patch,
          },
          actorUserId,
        })
      );
    expect(await resolve("researcher_pool", null)).toEqual([]);
    await database.db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, seed.users.researcher));
    expect(await resolve("researcher_pool", null)).toEqual([seed.users.researcher]);
    expect(await resolve("researcher_pool", seed.users.researcher)).toEqual([]);
    expect(
      await resolve("assigned_researcher_or_pool", null, {
        assignedCaseWorkerId: seed.users.researcher2,
      })
    ).toEqual([seed.users.researcher]);
    expect(
      await resolve("assigned_researcher", null, { assignedCaseWorkerId: seed.users.researcher })
    ).toEqual([seed.users.researcher]);
    expect(await resolve("acting_party", seed.users.researcher2)).toEqual([seed.users.researcher2]);
    expect(await resolve("beneficiary_if_proxy_actor", seed.users.researcher2)).toEqual([
      seed.users.applicant,
    ]);
    expect(await resolve("beneficiary_if_proxy_actor", seed.users.applicant)).toEqual([]);
    expect(await resolve("proxy_submitter", null)).toEqual([seed.users.researcher2]);
    // بلا الدور أو بحساب معطل لا يبقى مستلمًا من جهة المتقدم، والمستفيد المعطل كذلك.
    await database.db
      .delete(userRoles)
      .where(
        and(eq(userRoles.userId, seed.users.researcher2), eq(userRoles.role, "proxy_applicant"))
      );
    expect(await resolve("proxy_submitter", null)).toEqual([]);
    expect(await resolve("acting_party", seed.users.researcher2)).toEqual([]);
    await database.db
      .insert(userRoles)
      .values({ userId: seed.users.researcher2, role: "proxy_applicant" });
    await database.db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, seed.users.researcher2));
    expect(await resolve("proxy_submitter", null)).toEqual([]);
    await database.db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, seed.users.researcher2));
    await database.db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, seed.users.applicant));
    expect(await resolve("applicant", null)).toEqual([]);
    expect(await resolve("beneficiary_if_proxy_actor", seed.users.researcher2)).toEqual([]);
    await database.db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, seed.users.applicant));
    expect(await resolve("applicant", null)).toEqual([seed.users.applicant]);
    expect((await resolve("committee_chairs", null)).sort()).toEqual(
      [seed.users.committee_chair, seed.users.chair2].sort()
    );
    // مستلمو الجولة منفذون، وبلا جولة لا مستلمين. مستلمو الاعتراض منفذون، وبلا اعتراض مفتوح لا مستلمين
    // (المستلمون المؤهلون بالقاعدة 8 في server/workflow/appealReviewer.ts).
    expect(await resolve("round_members", null)).toEqual([]);
    expect(await resolve("appeal_reviewers", null)).toEqual([]);
  });
});
