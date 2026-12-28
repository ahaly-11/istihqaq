/**
 * قفل دراسة الحالة بعد القرار النهائي وتعارض المصالح (القاعدة 1) على MySQL حقيقية: كل كاتب في casework يفحص تحت قفل الصف
 * (lockApplication) ولا يكتب شيئًا عند الرفض، ولا يزيد dataRevision ولا stateVersion.
 */
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  applicationEvidence,
  applicationFacts,
  caseStudyTasks,
  fieldDefinitions,
  supportApplications,
  verificationAttempts,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";

import { caseworkRouter } from "./casework";

function staffContext(id: number): TrpcContext {
  const now = new Date();
  return {
    user: {
      id,
      openId: `caseworker-${id}`,
      name: "دارس حالة",
      email: null,
      loginMethod: "password",
      role: "staff",
      roles: ["researcher"],
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } as TrpcContext;
}

type Children = { evidenceId: number; documentId: number; taskId: number };
type Caller = ReturnType<typeof caseworkRouter.createCaller>;
const mutations: Array<{
  name: string;
  transition?: true;
  run: (caller: Caller, applicationId: number, children: Children) => Promise<unknown>;
}> = [
  {
    name: "recordFact",
    run: (caller, applicationId) =>
      caller.recordFact({
        applicationId,
        fieldKey: "monthlyIncome",
        fieldLabel: "إجمالي الدخل الشهري",
        valueKind: "verified",
        value: { value: 3000 },
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "طابق كشف الحساب.",
      }),
  },
  {
    name: "createEvidence",
    run: (caller, applicationId) =>
      caller.createEvidence({
        applicationId,
        evidenceType: "كشف حساب",
        title: "كشف حساب ثلاثة أشهر",
      }),
  },
  {
    name: "reviewEvidence",
    run: (caller, _id, children) =>
      caller.reviewEvidence({
        evidenceId: children.evidenceId,
        state: "verified",
        reviewerNote: "طابق الأصل.",
      }),
  },
  {
    name: "reviewDocument",
    run: (caller, _id, children) =>
      caller.reviewDocument({
        documentId: children.documentId,
        verificationState: "verified",
        reviewerNote: "طابق الأصل.",
      }),
  },
  {
    name: "createTask",
    run: (caller, applicationId) =>
      caller.createTask({
        applicationId,
        taskType: "follow_up",
        title: "متابعة",
        instructions: "اتصل بالمتقدم.",
      }),
  },
  {
    name: "updateTask",
    run: (caller, _id, children) =>
      caller.updateTask({ taskId: children.taskId, status: "in_progress" }),
  },
  {
    name: "recordVerificationAttempt",
    run: (caller, applicationId) =>
      caller.recordVerificationAttempt({
        applicationId,
        idempotencyKey: crypto.randomUUID(),
        factKey: "monthlyIncome",
        sourceKind: "official_source",
        sourceLabel: "منصة الدخل",
        outcome: "unavailable",
        alternativeRequested: "كشف حساب",
      }),
  },
  {
    name: "applyPolicyFacts",
    transition: true,
    run: (caller, applicationId) =>
      caller.applyPolicyFacts({ applicationId, note: "إعادة قراءة السياسة." }),
  },
];

describeWithMysql("قفل دراسة الحالة بعد القرار النهائي وتعارض المصالح", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    await database.db.insert(fieldDefinitions).values({
      key: "monthlyIncome",
      name: "إجمالي الدخل الشهري",
      description: "الدخل الشهري",
      kind: "numeric_band",
    });
  });

  /** طلب ومعه دليل ومرفق ومهمة، فتُختبر الكتابات المحددة بمعرّف فرعي على الطلب نفسه. */
  async function applicationWithChildren(
    overrides: Partial<typeof supportApplications.$inferInsert>
  ) {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-L-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { monthlyIncome: 2500 },
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      ...overrides,
    });
    const id = Number(created[0].insertId);
    const evidence = await database.db
      .insert(applicationEvidence)
      .values({ applicationId: id, evidenceType: "كشف", title: "كشف حساب" });
    const document = await database.db.insert(applicationDocuments).values({
      applicationId: id,
      documentType: "identity",
      originalFilename: "هوية.pdf",
      storageKey: "k",
      storageUrl: "u",
      mimeType: "application/pdf",
      sizeBytes: 10,
      uploadedByUserId: seed.users.applicant,
    });
    const task = await database.db.insert(caseStudyTasks).values({
      applicationId: id,
      taskType: "follow_up",
      title: "متابعة",
      instructions: "اتصل.",
      createdByUserId: seed.users.researcher2,
    });
    return {
      id,
      children: {
        evidenceId: Number(evidence[0].insertId),
        documentId: Number(document[0].insertId),
        taskId: Number(task[0].insertId),
      },
    };
  }

  async function snapshot(id: number) {
    const count = async (
      table:
        | typeof applicationFacts
        | typeof applicationEvidence
        | typeof caseStudyTasks
        | typeof verificationAttempts
        | typeof applicationEvaluations
        | typeof applicationEvents
    ) => (await database.db.select().from(table).where(eq(table.applicationId, id))).length;
    const row = (
      await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
    )[0];
    const [evidence] = await database.db
      .select({ state: applicationEvidence.state })
      .from(applicationEvidence)
      .where(eq(applicationEvidence.applicationId, id));
    const [document] = await database.db
      .select({ state: applicationDocuments.verificationState })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    const [task] = await database.db
      .select({ status: caseStudyTasks.status })
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, id));
    return {
      facts: await count(applicationFacts),
      evidence: await count(applicationEvidence),
      tasks: await count(caseStudyTasks),
      attempts: await count(verificationAttempts),
      evaluations: await count(applicationEvaluations),
      events: await count(applicationEvents),
      dataRevision: row.dataRevision,
      stateVersion: row.stateVersion,
      state: row.state,
      evidenceState: evidence.state,
      documentState: document.state,
      taskStatus: task.status,
    };
  }

  it.each(mutations)(
    "$name يرفض العمل على طلب في حالة نهائية ويوجه إلى إعادة فتح القرار",
    async ({ run, transition }) => {
      const { id, children } = await applicationWithChildren({
        state: "approved",
        requestStatus: "decided",
        verificationStatus: "complete",
        deliberationStatus: "concluded",
      });
      const before = await snapshot(id);
      const error = await run(
        caseworkRouter.createCaller(staffContext(seed.users.researcher)),
        id,
        children
      ).then(
        () => null,
        failure => failure
      );
      expect(error).toMatchObject({ code: "BAD_REQUEST" });
      if (transition)
        expect(
          workflowCauseOf(error)?.stops.some(
            stop => stop === "invalid_from_state" || stop === "final_state_locked"
          )
        ).toBe(true);
      else expect(error.message).toContain("إعادة فتح قرار موثقة");
      expect(await snapshot(id)).toEqual(before);
    }
  );

  it.each(mutations)("$name يمنع صاحب الطلب من دراسة طلبه", async ({ run }) => {
    const { id, children } = await applicationWithChildren({
      applicantUserId: seed.users.researcher,
    });
    const before = await snapshot(id);
    const error = await run(
      caseworkRouter.createCaller(staffContext(seed.users.researcher)),
      id,
      children
    ).then(
      () => null,
      failure => failure
    );
    expect(error).toMatchObject({ code: "FORBIDDEN" });
    expect(workflowCauseOf(error)?.stops).toContain("party_conflict");
    expect(await snapshot(id)).toEqual(before);
  });

  it.each(mutations)("$name يمنع من أدخل الطلب بالنيابة من دراسته (القاعدة 1)", async ({ run }) => {
    const { id, children } = await applicationWithChildren({
      submittedByUserId: seed.users.researcher,
    });
    const before = await snapshot(id);
    const error = await run(
      caseworkRouter.createCaller(staffContext(seed.users.researcher)),
      id,
      children
    ).then(
      () => null,
      failure => failure
    );
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("أدخل الطلب بالنيابة"),
    });
    expect(await snapshot(id)).toEqual(before);
  });

  it.each(mutations)("$name يرفض مسودة لم تُقدَّم بلا كتابة", async ({ run }) => {
    const { id, children } = await applicationWithChildren({
      state: "draft",
      requestStatus: "draft",
      verificationStatus: "not_started",
    });
    const before = await snapshot(id);
    await expect(
      run(caseworkRouter.createCaller(staffContext(seed.users.researcher)), id, children)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await snapshot(id)).toEqual(before);
  });
});
