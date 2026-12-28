/**
 * اختيار النسخة بالتاريخ المرجعي على MySQL حقيقية: انحدار المؤشر النشط بعد التبديل، ودقة
 * النافذة على policyForIntake، والنسخة المجدولة تسري في لحظتها، ونسختان في الثانية نفسها، وتثبيت completed_at.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  activeSupportTypePolicies,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportApplications,
  supportTypes,
  supportTypeVersionRules,
} from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { insertEvaluation } from "../workflow/insertEvaluation";
import type { LockedApplication } from "../workflow/contract";
import {
  isVersionPinned,
  policyForIntake,
  selectPolicyVersion,
  selectVersionRule,
  versionPinOnCompletion,
} from "./versionSelection";

const at = (iso: string) => new Date(iso);
const evaluation = {
  factors: [],
  totalScore: 50,
  outcome: "needs_review" as const,
  explanation: "تقييم",
};

describeWithMysql("اختيار نسخة السياسة بالتاريخ المرجعي على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  /** منتج بنسختين: الأولى [from, boundary) والثانية [boundary, ∞)، كما يكتبهما النشر المتعاقب. */
  async function product(input: {
    from?: Date;
    boundary: Date;
    secondPublishedAt?: Date;
    archived?: boolean;
  }) {
    const type = await database.db.insert(supportTypes).values({
      code: `vs_${randomUUID().slice(0, 8)}`,
      name: "علاج اختباري",
      isArchived: input.archived ? 1 : 0,
    });
    const supportTypeId = Number(type[0].insertId);
    const policyId = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId, name: "سياسة علاج اختبارية" })
      )[0].insertId
    );
    const from = input.from ?? at("2026-09-01T00:00:00.000Z");
    const base = {
      policyId,
      status: "published" as const,
      fieldSchema: {},
      ruleSchema: {},
      explanationSchema: { summary: "نسخة" },
    };
    const v1 = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          ...base,
          versionNumber: 1,
          effectiveFrom: from,
          publishedAt: from,
          effectiveTo: input.boundary,
        })
      )[0].insertId
    );
    const v2 = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          ...base,
          versionNumber: 2,
          effectiveFrom: input.boundary,
          publishedAt: input.secondPublishedAt ?? input.boundary,
        })
      )[0].insertId
    );
    return { supportTypeId, policyId, v1, v2 };
  }
  const setRule = (
    supportTypeId: number,
    rule: "submitted_at" | "completed_at",
    effectiveFrom: Date,
    effectiveTo: Date | null = null
  ) =>
    database.db.insert(supportTypeVersionRules).values({
      supportTypeId,
      rule,
      effectiveFrom,
      effectiveTo,
      documentReference: "قرار اختبار",
      setByUserId: seed.users.policy_officer,
    });
  const createApplication = async (supportTypeId: number, selectedPolicyVersionId: number) =>
    Number(
      (
        await database.db.insert(supportApplications).values({
          referenceCode: `SUP-VS-${randomUUID().slice(0, 8)}`,
          applicantUserId: seed.users.applicant,
          supportTypeId,
          selectedPolicyVersionId,
          applicantData: {},
          state: "submitted",
          requestStatus: "submitted",
        })
      )[0].insertId
    );
  const appRow = async (id: number) =>
    (
      await database.db.select().from(supportApplications).where(eq(supportApplications.id, id))
    )[0] as unknown as LockedApplication;
  /** ما يفعله T02: التقييم المبدئي يكتب التثبيت بـ insertEvaluation.versionPin. */
  async function submitAt(supportTypeId: number, when: Date) {
    const selection = await policyForIntake(database.db, { supportTypeId, at: when });
    if (!selection.ok) throw new Error(selection.stop);
    const id = await createApplication(supportTypeId, selection.policy.version.id);
    await insertEvaluation(database.db, {
      applicationId: id,
      policyVersionId: selection.policy.version.id,
      ruleSchema: {},
      evaluation,
      dataSnapshot: {},
      isPreliminary: true,
      calculatedByUserId: seed.users.applicant,
      dataRevision: 0,
      evaluatedAt: new Date(),
      changeKind: "initial",
      versionPin: selection.pin,
    });
    return { id, selection };
  }

  it("انحدار: policyForIntake(الآن) يعيد النسخة النشطة نفسها لمنتج البذرة، بقاعدة submitted_at وتثبيت فوري", async () => {
    const now = new Date();
    const [pointer] = await database.db
      .select()
      .from(activeSupportTypePolicies)
      .where(eq(activeSupportTypePolicies.supportTypeId, seed.supportTypeId));
    const selection = await policyForIntake(database.db, {
      supportTypeId: seed.supportTypeId,
      at: now,
    });
    expect(selection).toMatchObject({
      ok: true,
      policy: { version: { id: pointer.policyVersionId }, supportTypeName: "نفقة (بذرة)" },
      pin: { rule: "submitted_at", referenceDate: now, pinnedAt: now },
    });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: now,
      })
    ).toEqual({ versionId: pointer.policyVersionId });
  });

  it("على policyForIntake: نشر عند ‎.300 يعطي نسخة واحدة عند ‎.000 وعند الثانية التالية", async () => {
    const { supportTypeId, v1, v2 } = await product({ boundary: at("2026-10-05T12:00:00.300Z") });
    expect(
      await policyForIntake(database.db, { supportTypeId, at: at("2026-10-05T12:00:00.000Z") })
    ).toMatchObject({ ok: true, policy: { version: { id: v1 } } });
    expect(
      await policyForIntake(database.db, { supportTypeId, at: at("2026-10-05T12:00:01.000Z") })
    ).toMatchObject({ ok: true, policy: { version: { id: v2 } } });
  });

  it("بقاعدة submitted_at: طلب 30/9 يبقى على الأولى ولو اكتمل وقُرر في أكتوبر، وطلب 1/10 على الثانية", async () => {
    const { supportTypeId, v1, v2 } = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await setRule(supportTypeId, "submitted_at", at("2026-08-01T00:00:00.000Z"));
    const september = await submitAt(supportTypeId, at("2026-09-30T10:00:00.000Z"));
    const october = await submitAt(supportTypeId, at("2026-10-01T10:00:00.000Z"));
    expect(september.selection.policy.version.id).toBe(v1);
    expect(october.selection.policy.version.id).toBe(v2);
    const row = await appRow(september.id);
    expect(row).toMatchObject({
      selectedPolicyVersionId: v1,
      versionSelectionRule: "submitted_at",
    });
    expect(row.versionPinnedAt?.toISOString()).toBe("2026-09-30T10:00:00.000Z");
    expect(isVersionPinned(row)).toBe(true);
    expect(
      await versionPinOnCompletion(database.db, row, at("2026-10-15T09:00:00.000Z"))
    ).toBeNull();
  });

  it("بقاعدة completed_at: الاختيار مؤقت عند التقديم، ويُثبَّت بتاريخ اكتمال التحقق على نسخة أكتوبر", async () => {
    const { supportTypeId, v1, v2 } = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await setRule(supportTypeId, "completed_at", at("2026-08-01T00:00:00.000Z"));
    const { id, selection } = await submitAt(supportTypeId, at("2026-09-30T10:00:00.000Z"));
    expect(selection.pin).toEqual({
      rule: "completed_at",
      referenceDate: at("2026-09-30T10:00:00.000Z"),
      pinnedAt: null,
    });
    const provisional = await appRow(id);
    expect(provisional).toMatchObject({
      selectedPolicyVersionId: v1,
      versionSelectionRule: "completed_at",
      versionPinnedAt: null,
    });
    expect(isVersionPinned(provisional)).toBe(false);
    const pin = await versionPinOnCompletion(
      database.db,
      provisional,
      at("2026-10-03T08:00:00.000Z")
    );
    expect(pin).toEqual({
      rule: "completed_at",
      referenceDate: at("2026-10-03T08:00:00.000Z"),
      pinnedAt: at("2026-10-03T08:00:00.000Z"),
      versionId: v2,
      versionChanged: true,
    });
    // ما يفعله T11/T12 بعد الوصل التقييم على pin.versionId وselectedPolicyVersionId معه.
    await database.db
      .update(supportApplications)
      .set({ selectedPolicyVersionId: pin!.versionId })
      .where(eq(supportApplications.id, id));
    const written = await insertEvaluation(database.db, {
      applicationId: id,
      policyVersionId: v2,
      ruleSchema: {},
      evaluation,
      dataSnapshot: {},
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: 0,
      evaluatedAt: new Date(),
      changeKind: "version_reselected",
      versionPin: pin,
    });
    expect(written.versionPinned).toBe(true);
    const pinned = await appRow(id);
    expect(isVersionPinned(pinned)).toBe(true);
    expect(pinned.versionReferenceDate?.toISOString()).toBe("2026-10-03T08:00:00.000Z");
    expect(
      await versionPinOnCompletion(database.db, pinned, at("2026-11-01T00:00:00.000Z"))
    ).toBeNull();
  });

  it("نشر نسخة أثناء المعالجة لا يغيّر نسخة طلب مثبتة، والتثبيت لا يُكتب فوق تثبيت قائم", async () => {
    const { supportTypeId, v1 } = await product({ boundary: at("2026-12-01T00:00:00.000Z") });
    const { id } = await submitAt(supportTypeId, at("2026-10-01T10:00:00.000Z"));
    const later = await policyForIntake(database.db, {
      supportTypeId,
      at: at("2026-12-02T00:00:00.000Z"),
    });
    expect(later.ok && later.policy.version.id).not.toBe(v1);
    const again = await insertEvaluation(database.db, {
      applicationId: id,
      policyVersionId: v1,
      ruleSchema: {},
      evaluation,
      dataSnapshot: {},
      isPreliminary: false,
      calculatedByUserId: seed.users.researcher,
      dataRevision: 0,
      evaluatedAt: new Date(),
      changeKind: "changed_fact",
      versionPin: later.ok ? later.pin : null,
    });
    expect(again.versionPinned).toBe(false);
    expect(await appRow(id)).toMatchObject({
      selectedPolicyVersionId: v1,
      versionSelectionRule: "submitted_at",
    });
  });

  it("القاعدة تُختار بتاريخ التقديم دائمًا: صف جديد يسري للمستقبل لا يغيّر طلبًا قُدّم قبله", async () => {
    const { supportTypeId } = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await setRule(
      supportTypeId,
      "submitted_at",
      at("2026-08-01T00:00:00.000Z"),
      at("2026-10-10T00:00:00.000Z")
    );
    await setRule(supportTypeId, "completed_at", at("2026-10-10T00:00:00.000Z"));
    expect(
      await selectVersionRule(database.db, {
        supportTypeId,
        submittedAt: at("2026-10-09T23:59:59.999Z"),
      })
    ).toBe("submitted_at");
    expect(
      await selectVersionRule(database.db, {
        supportTypeId,
        submittedAt: at("2026-10-10T00:00:00.000Z"),
      })
    ).toBe("completed_at");
    expect(
      await selectVersionRule(database.db, {
        supportTypeId: seed.supportTypeId,
        submittedAt: new Date(),
      })
    ).toBe("submitted_at");
  });

  it("النسخة المجدولة تسري في لحظتها دون مهمة، ولا نسخة قبل أول سريان، ونسختان في الثانية نفسها: الصفرية لا تُختار", async () => {
    const { supportTypeId, v2 } = await product({
      from: at("2026-10-01T00:00:00.000Z"),
      boundary: at("2026-10-01T00:00:00.000Z"),
      secondPublishedAt: at("2026-10-01T00:00:00.000Z"),
    });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId,
        referenceDate: at("2026-09-30T23:59:59.999Z"),
      })
    ).toEqual({ stop: "policy_not_effective" });
    expect(
      await policyForIntake(database.db, { supportTypeId, at: at("2026-09-30T23:59:59.999Z") })
    ).toMatchObject({ ok: false, stop: "policy_not_effective" });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId,
        referenceDate: at("2026-10-01T00:00:00.000Z"),
      })
    ).toEqual({ versionId: v2 });
  });

  it("وقف القبول يعيد النسخة للعرض ويوقف T02، والنوع المؤرشف بلا نسخة، والتداخل خطأ داخلي صريح لا اختيار صامت", async () => {
    const { supportTypeId, v2 } = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await database.db
      .update(criteriaPolicyVersions)
      .set({ intakeSuspendedAt: at("2026-10-05T00:00:00.000Z") })
      .where(eq(criteriaPolicyVersions.id, v2));
    expect(
      await policyForIntake(database.db, { supportTypeId, at: at("2026-10-04T00:00:00.000Z") })
    ).toMatchObject({ ok: true });
    expect(
      await policyForIntake(database.db, { supportTypeId, at: at("2026-10-05T00:00:00.000Z") })
    ).toMatchObject({ ok: false, stop: "intake_suspended", policy: { version: { id: v2 } } });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId,
        referenceDate: at("2026-10-05T00:00:00.000Z"),
      })
    ).toEqual({ stop: "intake_suspended" });
    const archived = await product({ boundary: at("2026-10-01T00:00:00.000Z"), archived: true });
    expect(
      await policyForIntake(database.db, {
        supportTypeId: archived.supportTypeId,
        at: at("2026-10-02T00:00:00.000Z"),
      })
    ).toMatchObject({ ok: false, stop: "policy_not_effective" });
    const overlapping = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await database.db
      .update(criteriaPolicyVersions)
      .set({ effectiveTo: null })
      .where(eq(criteriaPolicyVersions.id, overlapping.v1));
    await expect(
      policyForIntake(database.db, {
        supportTypeId: overlapping.supportTypeId,
        at: at("2026-10-02T00:00:00.000Z"),
      })
    ).rejects.toThrow("تداخل نوافذ سريان");
  });

  it("completed_at بلا نسخة سارية لحظة الاكتمال: لا تثبيت (يرفض T14 بـ version_not_pinned)، لا تثبيت على نسخة لم تسرِ", async () => {
    const { supportTypeId, v1 } = await product({ boundary: at("2026-10-01T00:00:00.000Z") });
    await setRule(supportTypeId, "completed_at", at("2026-08-01T00:00:00.000Z"));
    const { id } = await submitAt(supportTypeId, at("2026-09-02T00:00:00.000Z"));
    const row = await appRow(id);
    expect(row.selectedPolicyVersionId).toBe(v1);
    expect(
      await versionPinOnCompletion(database.db, row, at("2026-08-15T00:00:00.000Z"))
    ).toBeNull();
  });
});
