/**
 * إعادة التقديم بعد الرفض بدليل جديد على MySQL حقيقية عبر المنفّذ والموجّه
 * - applications.resubmit = [T01 بـ resubmitDraftHandler، T02 بـ submitHandler] في معاملة واحدة: بعد rejected أو ineligible تُقبل بمستند،
 *   وبلا مستند new_evidence_required، وبعد approved أو قبل القرار resubmission_not_allowed، ومرة ثانية من الطلب نفسه مرفوضة (إلا بعد سحب
 *   الأولى)، والاعتراض المفتوح appeal_open، وطلب غيره FORBIDDEN، والمدخل بالنيابة لطلب أدخله وحده بإشعار المستفيد (proxy_submitted_notice).
 * - applications.resubmissionContext بإسقاط المتقدم: بلا السبب الداخلي ولا هوية الموظف، وIDOR.
 * - التزامن: إعادتا تقديم متزامنتان من الطلب نفسه تُكتب واحدة (FOR UPDATE على الطلب السابق).
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  applicationAppeals,
  applicationDecisions,
  applicationDocuments,
  applicationEvents,
  supportApplications,
  userNotifications,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import {
  COMPLETE_DATA,
  STUDY_NOTE,
  actors,
  callerFor,
  contextFor,
  key,
  pdf,
} from "./applicationFlow.contexts.support";
import {
  APPLICANT_REASON,
  APPROVAL_REASON,
  decisionFixture,
} from "./applicationFlow.decision.support";
import { appealOpenKey } from "@shared/workflow/appeals";
import { runTransitions } from "../workflow/executor";
import { step, workflowCauseOf } from "../workflow/contract";
import {
  RESUBMISSION_CONTEXT_KEYS,
  RESUBMISSION_PREVIOUS_KEYS,
  resubmitDraftHandler,
} from "../domain/resubmission";
import { fieldPaths, projectionViolations } from "@shared/workflow/projections";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const STATEMENT = "حصلت على تقرير جديد يوضح تغيّر حالتي منذ القرار السابق.";

describeWithMysql("إعادة التقديم بعد الرفض بدليل جديد (entitlement-duration)", () => {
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
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error, "يجب أن يُرفض الإجراء").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      stops: workflowCauseOf(error)?.stops,
    };
  };
  const decide = async (id: number, result: "rejected" | "ineligible" | "approved") => {
    const { roundId } = await fx.closedRound(
      id,
      result === "approved" ? {} : { category: "minority" }
    );
    await as.chair.decide({
      applicationId: id,
      roundId,
      result,
      decisionReason: "قرار موثق داخليًا على نتيجة الجولة.",
      applicantReasonAr: result === "approved" ? APPROVAL_REASON : APPLICANT_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    return id;
  };
  const rejectedApplication = async () => decide(await fx.submitVerified(), "rejected");
  const resubmit = (
    previousApplicationId: number,
    extra: Record<string, unknown> = {},
    caller = as.applicant
  ) =>
    caller.resubmit({
      previousApplicationId,
      resubmissionStatement: STATEMENT,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity")],
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof as.applicant.resubmit>[0]);
  const resubmissionsOf = (previousApplicationId: number) =>
    t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.previousApplicationId, previousApplicationId));

  it("بعد rejected تُقبل بمستند جديد: طلب جديد مقدَّم مرتبط بالسابق بنص «ما الجديد»، والسابق كما هو، والمفتاح نفسه لا ينشئ طلبين", async () => {
    const previous = await rejectedApplication();
    const before = await fx.appRow(previous);
    const idempotencyKey = key();
    const result = await resubmit(previous, { idempotencyKey });
    expect(result).toMatchObject({
      previousApplicationId: previous,
      applicationId: expect.any(Number),
      referenceCode: expect.any(String),
      axes: { request: "submitted" },
    });
    expect(result.applicationId).not.toBe(previous);
    const created = await fx.appRow(result.applicationId);
    expect(created).toMatchObject({
      previousApplicationId: previous,
      resubmissionStatement: STATEMENT,
      applicantUserId: seed.users.applicant,
      submittedByUserId: null,
      supportTypeId: before.supportTypeId,
      requestStatus: "submitted",
      currentDecisionId: null,
    });
    expect(
      await t.db
        .select({ documentType: applicationDocuments.documentType })
        .from(applicationDocuments)
        .where(eq(applicationDocuments.applicationId, result.applicationId))
    ).toEqual([{ documentType: "identity" }]);
    const events = await t.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, result.applicationId))
      .orderBy(applicationEvents.id);
    expect(events.map(event => event.transitionKey)).toEqual(["save_draft", "submit"]);
    expect(events[0].metadata).toMatchObject({ resubmission: { previousApplicationId: previous } });
    // الطلب السابق لا يتغير (قراره ومحاوره).
    expect(await fx.appRow(previous)).toMatchObject({
      requestStatus: before.requestStatus,
      currentDecisionId: before.currentDecisionId,
      stateVersion: before.stateVersion,
    });
    // إعادة المحاولة بالمفتاح نفسه: النتيجة نفسها بلا طلب ثانٍ.
    await expect(resubmit(previous, { idempotencyKey })).resolves.toMatchObject({
      applicationId: result.applicationId,
      previousApplicationId: previous,
    });
    expect(await resubmissionsOf(previous)).toHaveLength(1);
  });

  it("بعد ineligible تُقبل أيضًا، وبلا مستند new_evidence_required (في الموجّه وتحت القفل في معالج T01)", async () => {
    const previous = await decide(await fx.submitVerified(), "ineligible");
    storage.storagePut.mockClear();
    expect(await failure(resubmit(previous, { documents: [] }))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["new_evidence_required"],
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
    // تحت القفل: معالج T01 نفسه يشترط مستندًا جديدًا ولو تجاوز مستدعٍ الموجّه.
    const direct = runTransitions(contextFor(seed.users.applicant, ["applicant"]), {
      applicationId: "new",
      idempotencyKey: key(),
      steps: [
        step(
          "save_draft",
          {
            supportTypeId: seed.supportTypeId,
            applicantData: COMPLETE_DATA,
            applicantUserId: seed.users.applicant,
            resubmission: {
              previousApplicationId: previous,
              resubmissionStatement: STATEMENT,
              newDocumentCount: 0,
            },
          },
          resubmitDraftHandler
        ),
      ],
    });
    expect(await failure(direct)).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["new_evidence_required"],
    });
    // ونوع دعم غير نوع الطلب السابق: resubmission_not_allowed، وبلا حقول إعادة التقديم خطأ داخلي.
    const otherType = runTransitions(contextFor(seed.users.applicant, ["applicant"]), {
      applicationId: "new",
      idempotencyKey: key(),
      steps: [
        step(
          "save_draft",
          {
            supportTypeId: seed.supportTypeId + 999,
            applicantData: COMPLETE_DATA,
            applicantUserId: seed.users.applicant,
            resubmission: {
              previousApplicationId: previous,
              resubmissionStatement: STATEMENT,
              newDocumentCount: 1,
            },
          },
          resubmitDraftHandler
        ),
      ],
    });
    expect(await failure(otherType)).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["resubmission_not_allowed"],
    });
    const plain = runTransitions(contextFor(seed.users.applicant, ["applicant"]), {
      applicationId: "new",
      idempotencyKey: key(),
      steps: [
        step(
          "save_draft",
          {
            supportTypeId: seed.supportTypeId,
            applicantData: COMPLETE_DATA,
            applicantUserId: seed.users.applicant,
          },
          resubmitDraftHandler
        ),
      ],
    });
    expect(await failure(plain)).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(await resubmissionsOf(previous)).toEqual([]);
    await expect(resubmit(previous)).resolves.toMatchObject({ previousApplicationId: previous });
  });

  it("بعد approved أو قبل القرار resubmission_not_allowed، ومرة ثانية من الطلب نفسه مرفوضة حتى تُسحب الأولى، والاعتراض المفتوح appeal_open", async () => {
    const approved = await decide(await fx.submitVerified(), "approved");
    expect(await failure(resubmit(approved))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["resubmission_not_allowed"],
    });
    const pending = await fx.submitVerified();
    expect(await failure(resubmit(pending))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["resubmission_not_allowed"],
    });
    expect(await resubmissionsOf(approved)).toEqual([]);
    expect(await resubmissionsOf(pending)).toEqual([]);

    const previous = await rejectedApplication();
    const first = await resubmit(previous);
    expect(await failure(resubmit(previous))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["resubmission_not_allowed"],
    });
    // سحب إعادة التقديم الأولى يعيد الحق (لا إعادة تقديم سابقة غير مسحوبة).
    await as.applicant.withdraw({
      applicationId: first.applicationId,
      reason: "أريد تعديل ما قدمته.",
      idempotencyKey: key(),
    });
    const second = await resubmit(previous);
    expect(second.applicationId).not.toBe(first.applicationId);
    expect(await resubmissionsOf(previous)).toHaveLength(2);

    // اعتراض مفتوح على الطلب المرفوض: appeal_open حتى يُفصل فيه.
    const appealed = await rejectedApplication();
    const [decision] = await t.db
      .select()
      .from(applicationDecisions)
      .where(eq(applicationDecisions.applicationId, appealed))
      .orderBy(desc(applicationDecisions.id))
      .limit(1);
    const appeal = await t.db.insert(applicationAppeals).values({
      applicationId: appealed,
      decisionId: decision.id,
      type: "data_correction",
      status: "received",
      statement: "بياناتي في الطلب غير صحيحة وأرفقت ما يثبت ذلك.",
      filedByUserId: seed.users.applicant,
      filedAt: new Date(),
      openKey: appealOpenKey(appealed),
    });
    expect(await failure(resubmit(appealed))).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["appeal_open"],
    });
    await t.db
      .update(applicationAppeals)
      .set({
        status: "rejected",
        openKey: null,
        resolvedAt: new Date(),
        resolvedByUserId: seed.users.approval_authority,
      })
      .where(eq(applicationAppeals.id, Number(appeal[0].insertId)));
    await expect(resubmit(appealed)).resolves.toMatchObject({ previousApplicationId: appealed });
  });

  it("IDOR: طلب غيره FORBIDDEN بلا أي كتابة ولا رفع، وغير الموجود NOT_FOUND، والمرفوض بلا صلاحية التقديم FORBIDDEN", async () => {
    const previous = await rejectedApplication();
    storage.storagePut.mockClear();
    expect(await failure(resubmit(previous, {}, as.otherApplicant))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await failure(resubmit(99_999_999))).toMatchObject({ code: "NOT_FOUND" });
    // مدخل بالنيابة لم يُدخل هذا الطلب.
    expect(
      await failure(
        resubmit(previous, { documents: [pdf("identity"), pdf("proxy_authorization")] }, as.proxy)
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(storage.storagePut).not.toHaveBeenCalled();
    expect(await resubmissionsOf(previous)).toEqual([]);
    // الموظف بلا صلاحية التقديم: بوابة الصلاحية.
    await expect(
      as.researcher.resubmit({
        previousApplicationId: previous,
        resubmissionStatement: STATEMENT,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // تحت القفل (لو تجاوز مستدعٍ الموجّه): غير الطرف resubmission_not_allowed ولا صف.
    const direct = runTransitions(contextFor(seed.users.otherApplicant, ["applicant"]), {
      applicationId: "new",
      idempotencyKey: key(),
      steps: [
        step(
          "save_draft",
          {
            supportTypeId: seed.supportTypeId,
            applicantData: COMPLETE_DATA,
            applicantUserId: seed.users.otherApplicant,
            resubmission: {
              previousApplicationId: previous,
              resubmissionStatement: STATEMENT,
              newDocumentCount: 1,
            },
          },
          resubmitDraftHandler
        ),
      ],
    });
    expect(await failure(direct)).toMatchObject({
      code: "BAD_REQUEST",
      stops: ["resubmission_not_allowed"],
    });
    expect(await resubmissionsOf(previous)).toEqual([]);
  });

  it("المدخل بالنيابة يعيد التقديم لطلب أدخله وحده، بصفته وبإشعار المستفيد (proxy_submitted_notice)، والمستفيد نفسه يرى الطلب الجديد", async () => {
    const created = await as.proxy.submitOnBehalf({
      beneficiaryPhone: "0551239901",
      beneficiaryName: "مستفيد إعادة التقديم",
      capacity: "relative",
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      documents: [pdf("identity"), pdf("proxy_authorization")],
      idempotencyKey: key(),
    });
    const previous = created.applicationId;
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, previous));
    await as.researcher.verify({
      applicationId: previous,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: documents.map(item => ({
        documentId: item.id,
        verificationState: "verified" as const,
      })),
      idempotencyKey: key(),
    });
    await decide(previous, "rejected");
    const prior = await fx.appRow(previous);
    const beneficiary = prior.applicantUserId;
    // مدخل آخر بالنيابة: FORBIDDEN.
    expect(
      await failure(
        resubmit(
          previous,
          { documents: [pdf("identity"), pdf("proxy_authorization")] },
          callerFor(seed.users.researcher2, ["proxy_applicant"])
        )
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    // إسقاط resubmissionContext للمدخل بالنيابة بقائمة السماح نفسها، وعلى طلب أدخله وحده.
    const proxyContext = await as.proxy.resubmissionContext({ applicationId: previous });
    expect(proxyContext).toMatchObject({
      eligible: true,
      stop: null,
      previous: { applicationId: previous, decisionResult: "rejected" },
    });
    expect(
      projectionViolations(proxyContext, [
        ...RESUBMISSION_CONTEXT_KEYS,
        ...fieldPaths("previous", RESUBMISSION_PREVIOUS_KEYS),
      ])
    ).toEqual([]);
    await expect(
      callerFor(seed.users.researcher2, ["proxy_applicant"]).resubmissionContext({
        applicationId: previous,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const result = await resubmit(
      previous,
      { documents: [pdf("identity"), pdf("proxy_authorization")] },
      as.proxy
    );
    const row = await fx.appRow(result.applicationId);
    expect(row).toMatchObject({
      previousApplicationId: previous,
      applicantUserId: beneficiary,
      submittedByUserId: seed.users.proxy_applicant,
      proxyCapacity: prior.proxyCapacity,
      requestStatus: "submitted",
    });
    const notices = await t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, result.applicationId),
          eq(userNotifications.kind, "proxy_submitted_notice")
        )
      );
    expect(notices.map(notice => notice.recipientUserId)).toEqual([beneficiary]);
    const [submitted] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, result.applicationId),
          eq(applicationEvents.transitionKey, "submit")
        )
      );
    expect(submitted.metadata).toMatchObject({ onBehalf: 1 });
    // المستفيد يرى طلبه الجديد في قائمته.
    const mine = await callerFor(beneficiary, ["applicant"]).mine();
    expect(mine.map(item => (item as { application: { id: number } }).application.id)).toContain(
      result.applicationId
    );
  });

  it("التزامن: إعادتا تقديم متزامنتان من الطلب نفسه تُكتب واحدة، والثانية resubmission_not_allowed", async () => {
    const previous = await rejectedApplication();
    const outcomes = await Promise.allSettled([resubmit(previous), resubmit(previous)]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      outcome => outcome.status === "rejected"
    ) as PromiseRejectedResult;
    expect(workflowCauseOf(rejected.reason)?.stops).toEqual(["resubmission_not_allowed"]);
    expect(await resubmissionsOf(previous)).toHaveLength(1);
  });

  it("resubmissionContext بإسقاط المتقدم: الأهلية والسبب الآمن والطلب السابق بلا السبب الداخلي ولا هوية الموظف، وIDOR", async () => {
    const previous = await rejectedApplication();
    const context = await as.applicant.resubmissionContext({ applicationId: previous });
    expect(context).toMatchObject({
      eligible: true,
      stop: null,
      messageAr: null,
      previous: {
        applicationId: previous,
        supportTypeId: seed.supportTypeId,
        supportTypeName: expect.any(String),
        decisionResult: "rejected",
        decidedAt: expect.any(Date),
      },
    });
    expect(Object.keys(context).sort()).toEqual(["eligible", "messageAr", "previous", "stop"]);
    expect(Object.keys(context.previous).sort()).toEqual([
      "applicationId",
      "decidedAt",
      "decisionResult",
      "referenceCode",
      "supportTypeId",
      "supportTypeName",
    ]);
    // قائمة السماح المصدّرة نفسها المعتمدة في READ_CONTRACT تطابق الإسقاط الفعلي للمتقدم وللمدخل بالنيابة.
    const allow = [
      ...RESUBMISSION_CONTEXT_KEYS,
      ...fieldPaths("previous", RESUBMISSION_PREVIOUS_KEYS),
    ];
    expect(projectionViolations(context, allow)).toEqual([]);
    expect([...RESUBMISSION_CONTEXT_KEYS].sort()).toEqual(Object.keys(context).sort());
    expect([...RESUBMISSION_PREVIOUS_KEYS].sort()).toEqual(Object.keys(context.previous).sort());
    const text = JSON.stringify(context);
    expect(text).not.toContain("قرار موثق داخليًا");
    expect(text).not.toContain(String(seed.users.committee_chair) + ",");
    expect(text).not.toMatch(/decidedByUserId|decisionReason|reviewer/);

    await resubmit(previous);
    await expect(
      as.applicant.resubmissionContext({ applicationId: previous })
    ).resolves.toMatchObject({
      eligible: false,
      stop: "resubmission_not_allowed",
      messageAr: expect.stringMatching(/[؀-ۿ]/),
    });
    const approved = await decide(await fx.submitVerified(), "approved");
    await expect(
      as.applicant.resubmissionContext({ applicationId: approved })
    ).resolves.toMatchObject({
      eligible: false,
      stop: "resubmission_not_allowed",
      previous: { decisionResult: "approved" },
    });
    const pending = await fx.submitVerified();
    await expect(
      as.applicant.resubmissionContext({ applicationId: pending })
    ).resolves.toMatchObject({
      eligible: false,
      stop: "resubmission_not_allowed",
      previous: { decisionResult: null, decidedAt: null },
    });
    // IDOR: طلب غيره FORBIDDEN، وغير الموجود NOT_FOUND، والموظف بلا صلاحية القراءة هذه FORBIDDEN.
    await expect(
      as.otherApplicant.resubmissionContext({ applicationId: previous })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as.proxy.resubmissionContext({ applicationId: previous })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      as.applicant.resubmissionContext({ applicationId: 99_999_999 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      as.researcher.resubmissionContext({ applicationId: previous })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
