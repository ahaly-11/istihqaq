/**
 * مهام آثار القاعدة على MySQL حقيقية: مهمة مغلقة قديمة بلا مفتاح تُتبنى ولا تتكرر ولا يُعاد فتحها.
 */
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { caseStudyTasks, supportApplications } from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { LEGACY_EFFECT_TASK_TITLES, effectTaskKeys, ensureEffectTask } from "./effectTasks";

describeWithMysql("ensureEffectTask: مفتاح أثر فريد وتبنّي المهام القديمة", () => {
  const database = useTestDatabase({ bindAppDatabase: false });
  let seed: MiniSeed;
  let applicationId: number;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-E-${Math.random().toString(36).slice(2, 10)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: {},
      state: "under_review",
      requestStatus: "submitted",
      verificationStatus: "in_progress",
    });
    applicationId = Number(created[0].insertId);
  });

  const values = (title: string, taskType: "follow_up" | "verify_fact" | "human_judgment") => ({
    taskType,
    title,
    instructions: "تعليمات المهمة",
    priority: "high" as const,
    status: "open" as const,
    createdByUserId: seed.users.researcher,
    assignedToUserId: seed.users.researcher,
  });
  const tasksOf = () =>
    database.db
      .select()
      .from(caseStudyTasks)
      .where(eq(caseStudyTasks.applicationId, applicationId));

  it("مهمة إحالة قديمة مغلقة بلا مفتاح: تُتبنى بعنوانها، ويُكتب المفتاح عليها، وتبقى مغلقة ووحيدة بعد تطبيق السياسة مرتين", async () => {
    const label = "الإيجار السنوي";
    const title = LEGACY_EFFECT_TASK_TITLES.referral(label);
    await database.db.insert(caseStudyTasks).values({
      ...values(title, "follow_up"),
      applicationId,
      status: "completed",
      resultNote: "مهمة قديمة أُنجزت",
      completedByUserId: seed.users.researcher,
      completedAt: new Date(),
    });
    await database.raw.query(
      "UPDATE case_study_tasks SET updatedAt = '2026-01-01 12:00:00' WHERE applicationId = ?",
      [applicationId]
    );
    const key = effectTaskKeys.ruleEffect(seed.policyVersionId, "rent", "referral");
    const first = await database.db.transaction(tx =>
      ensureEffectTask(tx, {
        applicationId,
        effectKey: key,
        legacyTitle: title,
        values: values(title, "follow_up"),
      })
    );
    expect(first).toMatchObject({ outcome: "adopted", status: "completed" });
    const second = await database.db.transaction(tx =>
      ensureEffectTask(tx, {
        applicationId,
        effectKey: key,
        legacyTitle: title,
        values: values(title, "follow_up"),
      })
    );
    expect(second).toEqual({ taskId: first.taskId, outcome: "existing", status: "completed" });
    const rows = await tasksOf();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      effectKey: key,
      status: "completed",
      resultNote: "مهمة قديمة أُنجزت",
    });
    // كتابة المفتاح لا تغيّر updatedAt (ليس تعديلًا لبيانات المهمة).
    expect(rows[0].updatedAt.toISOString().slice(0, 10)).toBe("2026-01-01");
  });

  it("المعلومة الناقصة والاستثناء بمفاتيحهما، والمفتوحة من المكررات القديمة هي التي تُتبنى، والجديد يُنشأ مرة واحدة", async () => {
    const missingTitle = LEGACY_EFFECT_TASK_TITLES.missingFactor("الدخل الشهري");
    await database.db.insert(caseStudyTasks).values([
      { ...values(missingTitle, "verify_fact"), applicationId, status: "cancelled" },
      { ...values(missingTitle, "verify_fact"), applicationId },
    ]);
    const missing = await database.db.transaction(tx =>
      ensureEffectTask(tx, {
        applicationId,
        effectKey: effectTaskKeys.missingFactor(seed.policyVersionId, "monthlyIncome"),
        legacyTitle: missingTitle,
        values: values(missingTitle, "verify_fact"),
      })
    );
    expect(missing).toMatchObject({ outcome: "adopted", status: "open" });

    const exceptionKey = effectTaskKeys.exception(seed.policyVersionId, "حالة طارئة موثقة");
    expect(exceptionKey).toMatch(/^exception:\d+:[0-9a-f]{16}$/);
    const exceptionTitle = LEGACY_EFFECT_TASK_TITLES.exception("حالة طارئة موثقة");
    const created = await database.db.transaction(tx =>
      ensureEffectTask(tx, {
        applicationId,
        effectKey: exceptionKey,
        legacyTitle: exceptionTitle,
        values: values(exceptionTitle, "human_judgment"),
      })
    );
    expect(created.outcome).toBe("created");
    await database.db
      .update(caseStudyTasks)
      .set({ status: "completed" })
      .where(eq(caseStudyTasks.id, created.taskId));
    expect(
      await database.db.transaction(tx =>
        ensureEffectTask(tx, {
          applicationId,
          effectKey: exceptionKey,
          legacyTitle: exceptionTitle,
          values: values(exceptionTitle, "human_judgment"),
        })
      )
    ).toMatchObject({ outcome: "existing", status: "completed" });
    const keyed = await database.db
      .select()
      .from(caseStudyTasks)
      .where(
        and(
          eq(caseStudyTasks.applicationId, applicationId),
          eq(caseStudyTasks.effectKey, exceptionKey)
        )
      );
    expect(keyed).toHaveLength(1);
    expect(await tasksOf()).toHaveLength(3);
  });
});
