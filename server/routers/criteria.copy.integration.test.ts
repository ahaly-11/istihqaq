/**
 * نسخ نسخة سياسة إلى مسودة جديدة في المعيار نفسه، بمنع تكرار على مستوى القاعدة (policy_draft_creations).
 * MySQL حقيقية، بلا محاكاة.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import {
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  policyDraftCreations,
  policySources,
  systemAuditEvents,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { policyContentHash } from "../domain/policyVersioning";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `copy-${id}`,
    name: `مستخدم ${id}`,
    email: null,
    loginMethod: "test",
    role: "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

describeWithMysql("نسخ نسخة سياسة إلى مسودة", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const officer = () =>
    criteriaRouter.createCaller(context(seed.users.policy_officer, ["policy_officer"]));
  const versions = (policyId = seed.policyId) =>
    database.db
      .select()
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.policyId, policyId));
  const policy = async () =>
    (
      await database.db
        .select()
        .from(criteriaPolicies)
        .where(eq(criteriaPolicies.id, seed.policyId))
    )[0];
  const source = async () =>
    (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId))
    )[0];
  const summary = "نسخة للتعديل من المنشورة";

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { entitlement: { months: 12 } } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await database.db
      .update(criteriaPolicyVersions)
      .set({ contentHash: policyContentHash(await source()) })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await database.db.insert(policySources).values({
      policyVersionId: seed.policyVersionId,
      sourceKey: "tpl.test.1",
      title: "مصدر الأصل",
      institutionalInterpretation: "تفسير مؤسسي",
      executionMode: "committee",
      createdByUserId: seed.users.policy_officer,
    });
    await database.db.insert(benefitRules).values({
      policyVersionId: seed.policyVersionId,
      benefitType: "fixed",
      fixedAmount: "500.00",
      formulaSchema: { kind: "fixed" },
      recipientType: "applicant",
      createdByUserId: seed.users.policy_officer,
    });
  });

  it("المسودة تحمل بصمة محتوى الأصل نفسها، ورقمها التالي، ونسبها، والمصادر وقاعدة المنفعة منسوختان، والأصل سليم", async () => {
    const before = await source();
    const result = await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: randomUUID(),
    });
    expect(result).toMatchObject({ policyId: seed.policyId, versionNumber: 2 });
    const copy = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, result.versionId))
    )[0];
    expect(copy).toMatchObject({
      status: "draft",
      policyId: seed.policyId,
      versionNumber: 2,
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      contentHash: null,
      effectiveFrom: null,
    });
    expect(policyContentHash(copy)).toBe(before.contentHash);
    const copiedSources = await database.db
      .select()
      .from(policySources)
      .where(eq(policySources.policyVersionId, result.versionId));
    expect(copiedSources.map(row => [row.sourceKey, row.title, row.executionMode])).toEqual([
      ["tpl.test.1", "مصدر الأصل", "committee"],
    ]);
    const copiedBenefit = await database.db
      .select()
      .from(benefitRules)
      .where(eq(benefitRules.policyVersionId, result.versionId));
    expect(copiedBenefit).toHaveLength(1);
    expect(copiedBenefit[0]).toMatchObject({
      benefitType: "fixed",
      fixedAmount: "500.00",
      createdByUserId: seed.users.policy_officer,
    });
    // الأصل المنشور لم يُمس: صفه ومصادره وقاعدة منفعته.
    expect(await source()).toEqual(before);
    expect(
      await database.db
        .select()
        .from(policySources)
        .where(eq(policySources.policyVersionId, seed.policyVersionId))
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(benefitRules)
        .where(eq(benefitRules.policyVersionId, seed.policyVersionId))
    ).toHaveLength(1);
  });

  it("اسم المعيار ووصفه لا يتغيران بالنسخ", async () => {
    await database.db
      .update(criteriaPolicies)
      .set({ name: "اسم قائم", description: "وصف قائم" })
      .where(eq(criteriaPolicies.id, seed.policyId));
    const before = await policy();
    await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: randomUUID(),
    });
    const after = await policy();
    expect([after.name, after.description]).toEqual(["اسم قائم", "وصف قائم"]);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("رقم النسخة يزيد عن أعلى رقم قائم ولو كانت أعلى نسخة مسودة، ويُدقق النسخ بحدث policy_version_copied ببصمة الأصل", async () => {
    const first = await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: randomUUID(),
    });
    const second = await officer().createDraftFromVersion({
      sourceVersionId: first.versionId,
      changeSummary: "نسخة من المسودة",
      idempotencyKey: randomUUID(),
    });
    expect([first.versionNumber, second.versionNumber]).toEqual([2, 3]);
    const events = await database.db
      .select()
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.eventType, "policy_version_copied"),
          eq(systemAuditEvents.entityId, first.versionId)
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: seed.users.policy_officer,
      entityType: "criteria_policy_version",
    });
    expect(events[0].metadata).toMatchObject({
      sourceVersionId: seed.policyVersionId,
      sourceContentHash: (await source()).contentHash,
      policyId: seed.policyId,
      versionNumber: 2,
    });
  });

  it("إعادة الطلب بالمفتاح نفسه والمدخل نفسه تعيد النتيجة نفسها بلا نسخة ثانية ولا حدث ثانٍ", async () => {
    const key = randomUUID();
    const first = await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: key,
    });
    const replay = await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: key,
    });
    expect(replay).toMatchObject({
      versionId: first.versionId,
      policyId: first.policyId,
      versionNumber: first.versionNumber,
    });
    expect(await versions()).toHaveLength(2);
    expect(await database.db.select().from(policyDraftCreations)).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(systemAuditEvents)
        .where(eq(systemAuditEvents.eventType, "policy_version_copied"))
    ).toHaveLength(1);
  });

  it("المفتاح نفسه بمدخل مختلف CONFLICT ولا ينشئ شيئًا", async () => {
    const key = randomUUID();
    await officer().createDraftFromVersion({
      sourceVersionId: seed.policyVersionId,
      changeSummary: summary,
      idempotencyKey: key,
    });
    await expect(
      officer().createDraftFromVersion({
        sourceVersionId: seed.policyVersionId,
        changeSummary: "ملخص آخر للتغيير",
        idempotencyKey: key,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await versions()).toHaveLength(2);
  });

  it("طلبات متزامنة بالمفتاح نفسه تنتج مسودة واحدة وتعيد المعرّف نفسه للجميع", async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        officer().createDraftFromVersion({
          sourceVersionId: seed.policyVersionId,
          changeSummary: summary,
          idempotencyKey: key,
        })
      )
    );
    expect(new Set(results.map(item => item.versionId)).size).toBe(1);
    expect(await versions()).toHaveLength(2);
    expect(await database.db.select().from(policyDraftCreations)).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(systemAuditEvents)
        .where(eq(systemAuditEvents.eventType, "policy_version_copied"))
    ).toHaveLength(1);
  });

  it("مفاتيح مختلفة متزامنة على المعيار نفسه تأخذ أرقامًا متتالية بلا تصادم", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        officer().createDraftFromVersion({
          sourceVersionId: seed.policyVersionId,
          changeSummary: summary,
          idempotencyKey: randomUUID(),
        })
      )
    );
    expect(results.map(item => item.versionNumber).sort()).toEqual([2, 3, 4, 5]);
  });

  it("نسخة غير موجودة NOT_FOUND، ومن لا يملك policy.edit يُمنع", async () => {
    await expect(
      officer().createDraftFromVersion({
        sourceVersionId: 99999999,
        changeSummary: summary,
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const researcher = criteriaRouter.createCaller(context(seed.users.researcher, ["researcher"]));
    await expect(
      researcher.createDraftFromVersion({
        sourceVersionId: seed.policyVersionId,
        changeSummary: summary,
        idempotencyKey: randomUUID(),
      })
    ).rejects.toThrow(FORBIDDEN_PERMISSION_MESSAGE);
  });
});
