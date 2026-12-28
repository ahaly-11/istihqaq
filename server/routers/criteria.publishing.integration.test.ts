/**
 * النشر المجدول ونوافذ السريان ووقف القبول وقاعدة اختيار النسخة على MySQL حقيقية. لا محاكاة: الموجّه والمهمة واختيار النسخة كلها من الكود الحقيقي.
 *  - النشر الفوري والمجدول: نافذة [effectiveFrom, effectiveTo) والتعاقب بلحظة واحدة، وcontentHash، ولا أثر رجعي، ولا تداخل.
 *  - القاعدة 5: لا ينشر النسخة من أنشأها أو حررها آخر مرة، ولو حمل الدورين.
 *  - التزامن: نشران متوازيان لا يتركان نسختين ساريتين معًا، ونشر المسودة نفسها مرتين ينجح مرة واحدة.
 *  - المهمة activate_scheduled_versions: تنقل المؤشر في موعده، متساوية الأثر، وبحد الدفعة.
 */
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { PUBLISH_BACKDATE_TOLERANCE_MS } from "@shared/workflow/versioning";
import {
  activeSupportTypePolicies,
  applicationEvaluations,
  benefitRules,
  supportApplications,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportTypes,
  supportTypeVersionRules,
  systemAuditEvents,
  userRoles,
  users,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { policyTemplates } from "../rulesEngine";
import { selectPolicyVersion, selectVersionRule } from "../domain/versionSelection";
import { describeWithMysql, MINI_FIELD_SCHEMA, useTestDatabase, type MiniSeed } from "../test/db";
import type { JobContext } from "../jobs/registry";
import { runActivateScheduledVersions } from "../jobs/activateScheduledVersions";
import { criteriaRouter } from "./criteria";
import { benefitsRouter } from "./benefits";

const DAY = 24 * 60 * 60 * 1000;
const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `criteria-${id}`,
    name: `مستخدم ${id}`,
    email: null,
    loginMethod: "test",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});
const overlappingRule = {
  ...policyTemplates.nafaqa,
  factors: [
    {
      ...policyTemplates.nafaqa.factors[0],
      bands: [
        { id: "a", label: "من 0 إلى 100", min: 0, max: 100, score: 20, explanation: "الأول" },
        { id: "b", label: "من 50 إلى 200", min: 50, max: 200, score: 10, explanation: "الثاني" },
      ],
    },
  ],
};

describeWithMysql("نشر نسخ المعايير بجدولة ونوافذ سريان", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let dual: number;
  const caller = (id: number, roles: Role[]) => criteriaRouter.createCaller(context(id, roles));
  const authority = () => caller(seed.users.approval_authority, ["approval_authority"]);
  const authority2 = () => caller(seed.users.authority2, ["approval_authority"]);
  const officer = () => caller(seed.users.policy_officer, ["policy_officer"]);
  const version = async (id: number) =>
    (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, id))
    )[0];
  const pointer = async (supportTypeId = seed.supportTypeId) =>
    (
      await database.db
        .select()
        .from(activeSupportTypePolicies)
        .where(eq(activeSupportTypePolicies.supportTypeId, supportTypeId))
    )[0]?.policyVersionId ?? null;
  const jobCtx = (now: Date, batchLimit = 200): JobContext => ({
    db: database.db,
    now,
    batchLimit,
    beat: 1,
    runId: 0,
    env: {},
    log: () => undefined,
  });
  let versionNumber = 10;
  async function draft(
    extra: Partial<typeof criteriaPolicyVersions.$inferInsert> = {},
    policyId = seed.policyId
  ) {
    versionNumber += 1;
    const created = await database.db.insert(criteriaPolicyVersions).values({
      policyId,
      versionNumber,
      status: "draft",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      changeSummary: "مسودة اختبار النشر",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema: policyTemplates.nafaqa,
      explanationSchema: { summary: "مسودة" },
      ...extra,
    });
    return Number(created[0].insertId);
  }
  async function product() {
    const type = Number(
      (
        await database.db.insert(supportTypes).values({
          code: `type_${randomUUID().slice(0, 8)}`,
          name: "منتج ثانٍ",
          description: "منتج لاختبار الدفعة",
        })
      )[0].insertId
    );
    const policyId = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId: type, name: "سياسة ثانية" })
      )[0].insertId
    );
    const now = new Date();
    const live = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          policyId,
          versionNumber: 1,
          status: "published",
          effectiveFrom: now,
          publishedAt: now,
          createdByUserId: seed.users.policy_officer,
          updatedByUserId: seed.users.policy_officer,
          fieldSchema: MINI_FIELD_SCHEMA,
          ruleSchema: policyTemplates.nafaqa,
          explanationSchema: { summary: "حية" },
        })
      )[0].insertId
    );
    await database.db
      .insert(activeSupportTypePolicies)
      .values({ supportTypeId: type, policyVersionId: live });
    return { supportTypeId: type, policyId, live };
  }

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    const created = await database.db.insert(users).values({
      openId: `criteria_dual_${randomUUID()}`,
      name: "محرر وناشر",
      role: "staff",
      loginMethod: "password",
    });
    dual = Number(created[0].insertId);
    await database.db.insert(userRoles).values([
      { userId: dual, role: "policy_officer" },
      { userId: dual, role: "approval_authority" },
    ]);
  });

  // ── النشر الفوري ──

  it("النشر الفوري: المؤشر ينتقل، والسابقة تتقاعد ونهايتها بداية التالية باللحظة نفسها، والبصمة محسوبة", async () => {
    const id = await draft();
    const before = Date.now();
    const result = await authority().publish({ versionId: id });
    expect(result).toMatchObject({
      success: true,
      scheduled: false,
      replacedVersionId: seed.policyVersionId,
    });
    // الرسالة برقم النسخة واسم معيارها، لا بمعرّف الصف.
    expect(result.message).toMatch(/أوقفت النسخة [0-9]+ من «/);
    expect(result.message).not.toContain(`النسخة ${seed.policyVersionId} لهذا`);
    const published = await version(id);
    const previous = await version(seed.policyVersionId);
    expect(published.status).toBe("published");
    expect(published.effectiveFrom!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(published.effectiveTo).toBeNull();
    expect(published.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(previous.status).toBe("retired");
    expect(previous.effectiveTo!.getTime()).toBe(published.effectiveFrom!.getTime());
    expect(await pointer()).toBe(id);
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: new Date(published.effectiveFrom!.getTime() - 1),
      })
    ).toEqual({ versionId: seed.policyVersionId });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: published.effectiveFrom!,
      })
    ).toEqual({ versionId: id });
    const audit = await database.db
      .select()
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.eventType, "policy_version_published"),
          eq(systemAuditEvents.entityId, id)
        )
      );
    expect(audit).toHaveLength(1);
  });

  it("سماحية الساعة: effectiveFrom قبل دقيقة يُنشر الآن لا بأثر رجعي، وما قبل خمس دقائق يُرفض", async () => {
    const id = await draft();
    await expect(
      authority().publish({
        versionId: id,
        effectiveFrom: new Date(Date.now() - PUBLISH_BACKDATE_TOLERANCE_MS - 60_000),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("بأثر رجعي") });
    expect((await version(id)).status).toBe("draft");
    const before = Date.now();
    await authority().publish({ versionId: id, effectiveFrom: new Date(Date.now() - 60_000) });
    expect((await version(id)).effectiveFrom!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect((await version(seed.policyVersionId)).effectiveTo!.getTime()).toBe(
      (await version(id)).effectiveFrom!.getTime()
    );
  });

  it("يرفض «حتى» لا تأتي بعد «يسري من»", async () => {
    const id = await draft();
    const from = new Date(Date.now() + 2 * DAY);
    await expect(
      authority().publish({ versionId: id, effectiveFrom: from, effectiveTo: from })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("«حتى»") });
    expect((await version(id)).status).toBe("draft");
  });

  // ── الجدولة والمهمة ──

  it("النشر المجدول: يبقى المؤشر حتى موعده، وطلب قبل الحد يقرأ السابقة وبعده التالية، ثم تنقل المهمة المؤشر مرة واحدة", async () => {
    const id = await draft();
    const boundary = new Date(Date.now() + 3 * DAY + 300);
    const result = await authority().publish({ versionId: id, effectiveFrom: boundary });
    expect(result).toMatchObject({ success: true, scheduled: true, replacedVersionId: null });
    expect(result.message).toContain("مجدولة");
    expect(await pointer()).toBe(seed.policyVersionId);
    expect((await version(seed.policyVersionId)).status).toBe("published");
    expect((await version(seed.policyVersionId)).effectiveTo!.getTime()).toBe(boundary.getTime());
    expect((await version(id)).effectiveFrom!.getTime()).toBe(boundary.getTime());
    // يوم قبل الحد (30/9) واللحظة نفسها (1/10): لكل طلب نسخته.
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: new Date(boundary.getTime() - DAY),
      })
    ).toEqual({ versionId: seed.policyVersionId });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: new Date(boundary.getTime() - 1),
      })
    ).toEqual({ versionId: seed.policyVersionId });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: boundary,
      })
    ).toEqual({ versionId: id });

    expect(
      await runActivateScheduledVersions(jobCtx(new Date(boundary.getTime() - 1)))
    ).toMatchObject({ processedCount: 0 });
    expect(await pointer()).toBe(seed.policyVersionId);
    expect(await runActivateScheduledVersions(jobCtx(boundary))).toMatchObject({
      processedCount: 1,
    });
    expect(await pointer()).toBe(id);
    expect((await version(seed.policyVersionId)).status).toBe("retired");
    expect((await version(seed.policyVersionId)).effectiveTo!.getTime()).toBe(boundary.getTime());
    expect(
      await runActivateScheduledVersions(jobCtx(new Date(boundary.getTime() + DAY)))
    ).toMatchObject({ processedCount: 0 });
    const audit = await database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "policy_version_activated"));
    expect(audit.map(row => row.entityId)).toEqual([id]);
  });

  it("المهمة: نسختان فات موعدهما معًا تُفعَّل الأحدث وتتقاعد الوسطى، وحد الدفعة منتج واحد في النبضة", async () => {
    const first = await draft();
    const second = await draft();
    const t1 = new Date(Date.now() + DAY);
    const t2 = new Date(Date.now() + 2 * DAY);
    await authority().publish({ versionId: first, effectiveFrom: t1 });
    await authority().publish({ versionId: second, effectiveFrom: t2 });
    expect((await version(first)).effectiveTo!.getTime()).toBe(t2.getTime());
    const other = await product();
    const otherDraft = await draft({}, other.policyId);
    await authority().publish({ versionId: otherDraft, effectiveFrom: t1 });

    const later = new Date(Date.now() + 3 * DAY);
    expect(await runActivateScheduledVersions(jobCtx(later, 1))).toMatchObject({
      processedCount: 1,
    });
    expect(await runActivateScheduledVersions(jobCtx(later, 1))).toMatchObject({
      processedCount: 1,
    });
    expect(await runActivateScheduledVersions(jobCtx(later, 1))).toMatchObject({
      processedCount: 0,
    });
    expect(await pointer()).toBe(second);
    expect(await pointer(other.supportTypeId)).toBe(otherDraft);
    const statuses = await database.db
      .select({ id: criteriaPolicyVersions.id, status: criteriaPolicyVersions.status })
      .from(criteriaPolicyVersions)
      .where(inArray(criteriaPolicyVersions.id, [seed.policyVersionId, first, second, other.live]));
    expect(Object.fromEntries(statuses.map(row => [row.id, row.status]))).toEqual({
      [seed.policyVersionId]: "retired",
      [first]: "retired",
      [second]: "published",
      [other.live]: "retired",
    });
  });

  it("فشل تفعيل منتج لا يوقف ما بعده، وتفشل المهمة بعدد ما فشل بعد إكمال الباقي", async () => {
    const t1 = new Date(Date.now() + DAY);
    const mine = await draft();
    await authority().publish({ versionId: mine, effectiveFrom: t1 });
    const other = await product();
    const otherDraft = await draft({}, other.policyId);
    await authority().publish({ versionId: otherDraft, effectiveFrom: t1 });
    // المرشحون بترتيب المنتج، فمعاملة المنتج الأول (البذر) تفشل وحدها.
    let transactions = 0;
    const db = new Proxy(database.db, {
      get(target, property, receiver) {
        if (property === "transaction")
          return (run: Parameters<typeof target.transaction>[0]) =>
            transactions++ === 0 ? Promise.reject(new Error("فشل مصطنع")) : target.transaction(run);
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const run = runActivateScheduledVersions({ ...jobCtx(new Date(Date.now() + 2 * DAY)), db });
    await expect(run).rejects.toMatchObject({
      processedCount: 1,
      message: expect.stringContaining(`supportType ${seed.supportTypeId}`),
    });
    expect(transactions).toBe(2);
    expect(await pointer()).toBe(seed.policyVersionId);
    expect(await pointer(other.supportTypeId)).toBe(otherDraft);
  });

  it("يمنع التداخل: نسخة مجدولة لاحقة تمنع نشرًا بلا «حتى»، ويُقبل بنهاية لا تتجاوز بدايتها", async () => {
    const scheduled = await draft();
    const later = new Date(Date.now() + 5 * DAY);
    await authority().publish({ versionId: scheduled, effectiveFrom: later });
    const between = await draft();
    const from = new Date(Date.now() + 2 * DAY);
    await expect(
      authority().publish({ versionId: between, effectiveFrom: from })
    ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("تتداخل") });
    await expect(
      authority().publish({
        versionId: between,
        effectiveFrom: from,
        effectiveTo: new Date(later.getTime() + 1),
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await version(between)).status).toBe("draft");
    await authority().publish({ versionId: between, effectiveFrom: from, effectiveTo: later });
    expect((await version(seed.policyVersionId)).effectiveTo!.getTime()).toBe(from.getTime());
    expect((await version(between)).effectiveTo!.getTime()).toBe(later.getTime());
    expect((await version(scheduled)).effectiveFrom!.getTime()).toBe(later.getTime());
    // نسخة تبدأ مع بداية نسخة قائمة ترفض أيضًا (لا نافذة صفرية).
    const same = await draft();
    await expect(
      authority().publish({ versionId: same, effectiveFrom: later })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  // ── القاعدة 5 والصلاحية ──

  it("القاعدة 5: لا ينشر المنشئ ولا آخر محرر ولو حمل صلاحية النشر، ولا يُكتب شيء", async () => {
    const own = await draft({ createdByUserId: dual, updatedByUserId: seed.users.policy_officer });
    await expect(
      caller(dual, ["policy_officer", "approval_authority"]).publish({ versionId: own })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("أنشأ") });
    const edited = await draft({ updatedByUserId: dual });
    await expect(
      caller(dual, ["policy_officer", "approval_authority"]).publish({ versionId: edited })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("حرر") });
    expect((await version(own)).status).toBe("draft");
    expect((await version(edited)).status).toBe("draft");
    expect(await pointer()).toBe(seed.policyVersionId);
    await expect(officer().publish({ versionId: own })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
  });

  it("نسخة غير موجودة NOT_FOUND، ونسخة منشورة لا يعاد نشرها", async () => {
    await expect(authority().publish({ versionId: 99_999_999 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(authority().publish({ versionId: seed.policyVersionId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  // ── التزامن ──

  it("نشر المسودة نفسها مرتين بالتوازي ينجح مرة واحدة، ونشر مسودتين بالتوازي لا يترك نسختين ساريتين معًا", async () => {
    const id = await draft();
    const outcomes = await Promise.allSettled([
      authority().publish({ versionId: id }),
      authority2().publish({ versionId: id }),
    ]);
    expect(outcomes.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await pointer()).toBe(id);

    const a = await draft();
    const b = await draft();
    const from = new Date(Date.now() + 2 * DAY);
    const pair = await Promise.allSettled([
      authority().publish({ versionId: a, effectiveFrom: from }),
      authority2().publish({ versionId: b, effectiveFrom: from }),
    ]);
    expect(pair.filter(item => item.status === "fulfilled")).toHaveLength(1);
    const windows = await database.db
      .select()
      .from(criteriaPolicyVersions)
      .where(
        and(
          eq(criteriaPolicyVersions.policyId, seed.policyId),
          inArray(criteriaPolicyVersions.status, ["published", "retired"])
        )
      );
    const live = windows.filter(
      row => row.effectiveFrom && (!row.effectiveTo || row.effectiveTo > row.effectiveFrom)
    );
    for (const left of live)
      for (const right of live) {
        if (left.id >= right.id) continue;
        const overlap =
          left.effectiveFrom! < (right.effectiveTo ?? new Date(8.64e15)) &&
          right.effectiveFrom! < (left.effectiveTo ?? new Date(8.64e15));
        expect(overlap, `${left.id} و${right.id}`).toBe(false);
      }
  });

  it("تعديل المسودة بين فحصها وقفل المنتج يرفض النشر CONFLICT، فلا تُنشر بصمة محتوى لم يُفحص", async () => {
    const id = await draft();
    const locker = await mysql.createConnection({ uri: database.url });
    try {
      await locker.query("START TRANSACTION");
      await locker.query("SELECT id FROM support_types WHERE id = ? FOR UPDATE", [
        seed.supportTypeId,
      ]);
      const publishing = authority()
        .publish({ versionId: id })
        .then(
          () => "published",
          (error: { code?: string }) => error.code ?? "error"
        );
      // ينتظر حتى يقف النشر على قفل المنتج (بعد قراءة النسخة وفحصها)، ثم يحرر محرر آخر المحتوى.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [rows] = await locker.query(
          "SELECT COUNT(*) AS waiting FROM information_schema.innodb_trx WHERE trx_state = 'LOCK WAIT'"
        );
        if (Number((rows as Array<{ waiting: number }>)[0].waiting) > 0) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await database.db
        .update(criteriaPolicyVersions)
        .set({
          explanationSchema: { summary: "محتوى عُدّل بعد الفحص" },
          updatedByUserId: seed.users.policy_officer,
        })
        .where(eq(criteriaPolicyVersions.id, id));
      await locker.query("COMMIT");
      expect(await publishing).toBe("CONFLICT");
    } finally {
      await locker.end();
    }
    expect((await version(id)).status).toBe("draft");
    expect(await pointer()).toBe(seed.policyVersionId);
  });

  /** ينتظر حتى تقف معاملة أخرى على قفل يمسكه locker. */
  async function untilLockWait(locker: mysql.Connection) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [rows] = await locker.query(
        "SELECT COUNT(*) AS waiting FROM information_schema.innodb_trx WHERE trx_state = 'LOCK WAIT'"
      );
      if (Number((rows as Array<{ waiting: number }>)[0].waiting) > 0) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  const ruleOf = async (id: number) =>
    (await database.db.select().from(benefitRules).where(eq(benefitRules.policyVersionId, id)))[0];

  it("تعديل قاعدة المنفعة من محرر ثالث بين فحص المسودة وقفل المنتج يرفض النشر CONFLICT، فلا تُنشر قاعدة منفعة لم تُفحص", async () => {
    const id = await draft();
    await database.db.insert(benefitRules).values({
      policyVersionId: id,
      benefitType: "fixed",
      fixedAmount: "1000.00",
      capAmount: "2000.00",
      formulaSchema: { kind: "fixed" },
      recipientType: "applicant",
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
    });
    const locker = await mysql.createConnection({ uri: database.url });
    try {
      await locker.query("START TRANSACTION");
      await locker.query("SELECT id FROM support_types WHERE id = ? FOR UPDATE", [
        seed.supportTypeId,
      ]);
      const publishing = authority()
        .publish({ versionId: id })
        .then(
          () => "published",
          (error: { code?: string }) => error.code ?? "error"
        );
      await untilLockWait(locker);
      await database.db
        .update(benefitRules)
        .set({ fixedAmount: "9000.00", capAmount: "9000.00" })
        .where(eq(benefitRules.policyVersionId, id));
      await locker.query("COMMIT");
      expect(await publishing).toBe("CONFLICT");
    } finally {
      await locker.end();
    }
    expect((await version(id)).status).toBe("draft");
  });

  it("upsertRule يعيد فحص حالة المسودة تحت قفل صفها: نشرٌ التزم بين فحصه الأول وكتابته يرفضه ولا تتغير قاعدة النسخة المنشورة", async () => {
    const id = await draft({
      createdByUserId: seed.users.approval_authority,
      updatedByUserId: seed.users.approval_authority,
    });
    await database.db.insert(benefitRules).values({
      policyVersionId: id,
      benefitType: "fixed",
      fixedAmount: "1000.00",
      capAmount: "2000.00",
      formulaSchema: { kind: "fixed" },
      recipientType: "applicant",
      recipientVerificationRequired: 1,
      dualApprovalRequired: 1,
    });
    const editor = benefitsRouter.createCaller(
      context(seed.users.policy_officer, ["policy_officer"])
    );
    const locker = await mysql.createConnection({ uri: database.url });
    let outcome: string;
    try {
      // الناشر يمسك صف النسخة (كما في criteria.publish تحت قفله) حتى يلتزم النشر.
      await locker.query("START TRANSACTION");
      await locker.query("SELECT id FROM criteria_policy_versions WHERE id = ? FOR UPDATE", [id]);
      const editing = editor
        .upsertRule({
          policyVersionId: id,
          benefitType: "fixed",
          fixedAmount: 7000,
          capAmount: 7000,
          recipientType: "landlord",
        })
        .then(
          () => "saved",
          (error: { code?: string }) => error.code ?? "error"
        );
      await untilLockWait(locker);
      await locker.query(
        "UPDATE criteria_policy_versions SET status = 'published', publishedAt = NOW(), effectiveFrom = NOW() WHERE id = ?",
        [id]
      );
      await locker.query("COMMIT");
      outcome = await editing;
    } finally {
      await locker.end();
    }
    expect(outcome).toBe("CONFLICT");
    expect(await ruleOf(id)).toMatchObject({
      fixedAmount: "1000.00",
      capAmount: "2000.00",
      recipientType: "applicant",
    });
    expect((await version(id)).updatedByUserId).toBe(seed.users.approval_authority);
  });

  it("upsertRule على مسودة يكتب القاعدة ويسجّل آخر محرر وحدث تدقيق benefit_rule_updated", async () => {
    const id = await draft();
    await benefitsRouter.createCaller(context(dual, ["policy_officer"])).upsertRule({
      policyVersionId: id,
      benefitType: "fixed",
      fixedAmount: 1500,
      capAmount: 2500,
    });
    expect(await ruleOf(id)).toMatchObject({ fixedAmount: "1500.00", capAmount: "2500.00" });
    expect((await version(id)).updatedByUserId).toBe(dual);
    const audit = await database.db
      .select()
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.eventType, "benefit_rule_updated"),
          eq(systemAuditEvents.entityId, id)
        )
      );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: dual, entityType: "criteria_policy_version" });
  });

  // ── المدقق والمحاكاة ──

  it("المدقق: خطأ يمنع النشر ويظهر في validateDraft بدرجته، والقراءة لحامل policy.read وحده", async () => {
    const id = await draft({ ruleSchema: overlappingRule });
    const findings = await officer().validateDraft({ versionId: id });
    expect(
      findings.some(finding => finding.severity === "error" && finding.messageAr.includes("تداخل"))
    ).toBe(true);
    await expect(authority().publish({ versionId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("تداخل"),
    });
    expect((await version(id)).status).toBe("draft");
    const clean = await officer().validateDraft({ versionId: await draft() });
    expect(clean.filter(finding => finding.severity === "error")).toEqual([]);
    for (const roles of [["system_admin"], ["finance"], ["applicant"]] as Role[][])
      await expect(
        caller(seed.users.finance, roles).validateDraft({ versionId: id })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(officer().validateDraft({ versionId: 99_999_999 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("المحاكاة تقيّم المسودة ولا تكتب شيئًا", async () => {
    const id = await draft();
    const count = async () => [
      (await database.db.select().from(applicationEvaluations)).length,
      (await database.db.select().from(systemAuditEvents)).length,
      (await database.db.select().from(criteriaPolicyVersions)).length,
    ];
    const before = await count();
    const result = await officer().simulate({
      versionId: id,
      data: { monthlyIncome: 1000, dependents: 4, age: 45 },
      stage: "applicant",
    });
    expect(result.evaluation.totalScore).toBeGreaterThan(0);
    expect(result.versionId).toBe(id);
    expect(await count()).toEqual(before);
    expect((await version(id)).status).toBe("draft");
  });

  it("المدقق على نسخة متتبعة: سؤال بلا مفهوم في القاموس خطأ يمنع النشر، وفجوة الشرائح تنبيه لا خطأ", async () => {
    const gapRule = {
      ...policyTemplates.nafaqa,
      factors: policyTemplates.nafaqa.factors.map((factor, index) =>
        index === 0
          ? { ...factor, bands: factor.bands.filter((_, bandIndex) => bandIndex !== 1) }
          : factor
      ),
    };
    const id = await draft({
      fieldSchema: { ...MINI_FIELD_SCHEMA, traceabilityVersion: 1 },
      ruleSchema: gapRule,
    });
    const findings = await officer().validateDraft({ versionId: id });
    expect(findings.find(finding => finding.code === "dictionary_binding")?.severity).toBe("error");
    expect(
      findings
        .filter(finding => finding.messageAr.includes("فجوة"))
        .every(finding => finding.severity === "warning")
    ).toBe(true);
    await expect(authority().publish({ versionId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("قاموس المفاهيم"),
    });
  });

  it("إعدادات سير العمل تُحفظ مع المسودة، ويُرفض تذكير بعد المهلة وسياسة تصويت ناقصة", async () => {
    const payload = {
      supportTypeId: seed.supportTypeId,
      policyId: seed.policyId,
      name: "سياسة البذرة",
      changeSummary: "إعدادات سير العمل",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema: policyTemplates.nafaqa as unknown as Record<string, unknown>,
      explanationSchema: { summary: "نسخة" },
    };
    await expect(
      officer().createDraft({
        ...payload,
        workflowSchema: { completion: { windowDays: 10, reminderDaysBeforeDue: [12, 1] } },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إعدادات سير العمل"),
    });
    await expect(
      officer().createDraft({
        ...payload,
        workflowSchema: { voting: { quorumCountsRecused: true } },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("النصاب") });
    for (const months of [0, -3, 1.5, "12"])
      await expect(
        officer().createDraft({ ...payload, workflowSchema: { entitlement: { months } } })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("مدة الاستحقاق"),
      });
    await expect(
      officer().createDraft({
        ...payload,
        workflowSchema: { entitlement: { months: 12, reverificationLeadDays: -1 } },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("إعادة التحقق"),
    });
    const workflowSchema = {
      completion: { windowDays: 20, reminderDaysBeforeDue: [7, 1] },
      voting: { chairCastingVote: true },
    };
    const created = await officer().createDraft({ ...payload, workflowSchema });
    expect((await version(created.versionId)).workflowSchema).toEqual(workflowSchema);
    await officer().updateDraft({
      ...payload,
      versionId: created.versionId,
      changeSummary: "تعديل بلا إعدادات",
    });
    expect((await version(created.versionId)).workflowSchema).toEqual(workflowSchema);
    await officer().updateDraft({ ...payload, versionId: created.versionId, workflowSchema: null });
    expect((await version(created.versionId)).workflowSchema).toBeNull();
  });

  it("مسودة v2 جديدة تُحفظ بافتراضيات للقوالب v2 فيما لم يرسله المحرر (evidence-sources: 90 يومًا والهوية يوم القرار)، والصريح يبقى، وv1 والتعديل بلا تغيير", async () => {
    const band = (
      id: string,
      label: string,
      min: number,
      max: number | undefined,
      points: number
    ) => ({
      id,
      label,
      sourceText: label,
      min,
      max,
      explanation: "شرح الأثر",
      effects: [{ type: "score", points }],
    });
    const ruleSchema = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 20 },
      factors: [
        {
          id: "income",
          fieldId: "monthlyIncome",
          label: "إجمالي الدخل الشهري",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          sourceKey: "policy-foundation",
          matchPolicy: "unique",
          valueSchema: { min: 0, precision: 2, unit: "SAR" },
          bands: [
            band("low", "حتى 3,000", 0, 3001, 40),
            band("high", "أكثر من 3,000", 3001, undefined, 15),
          ],
        },
      ],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      exceptions: [],
      publicDecisionNote: "قراءة أولية فقط.",
    };
    const base = {
      supportTypeId: seed.supportTypeId,
      policyId: seed.policyId,
      name: "سياسة البذرة",
      changeSummary: "نسخة v2 جديدة",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema,
      explanationSchema: { summary: "v2" },
    };
    const plain = await officer().createDraft(base);
    expect((await version(plain.versionId)).workflowSchema).toEqual({
      evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      entitlement: { months: null, reverificationLeadDays: null },
    });
    const explicit = await officer().createDraft({
      ...base,
      workflowSchema: {
        presentationGate: { mode: "none" },
        evidence: { incomeDocMaxAgeDays: null, identityValidAt: null },
        entitlement: { months: 12, reverificationLeadDays: null },
      },
    });
    expect((await version(explicit.versionId)).workflowSchema).toEqual({
      presentationGate: { mode: "none" },
      evidence: { incomeDocMaxAgeDays: null, identityValidAt: null },
      entitlement: { months: 12, reverificationLeadDays: null },
    });
    // التعديل لا يعيد الملء: workflowSchema = null صريح في updateDraft يبقى null.
    await officer().updateDraft({ ...base, versionId: plain.versionId, workflowSchema: null });
    expect((await version(plain.versionId)).workflowSchema).toBeNull();
    const v1 = await officer().createDraft({
      ...base,
      ruleSchema: policyTemplates.nafaqa as unknown as Record<string, unknown>,
    });
    expect((await version(v1.versionId)).workflowSchema).toBeNull();
  });

  it("مسودة v2 بالشكل الذي يكتبه المحرر: تُحفظ وتجتاز المدقق وتُنشر، والمحاكاة نصف مفتوحة (3,000.50 في الأولى و3,001 في الثانية)", async () => {
    const band = (
      id: string,
      label: string,
      min: number,
      max: number | undefined,
      points: number
    ) => ({
      id,
      label,
      sourceText: label,
      min,
      max,
      explanation: "شرح الأثر",
      effects: [{ type: "score", points }],
    });
    const ruleSchema = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 20 },
      factors: [
        {
          id: "income",
          fieldId: "monthlyIncome",
          label: "إجمالي الدخل الشهري",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          sourceKey: "policy-foundation",
          matchPolicy: "unique",
          valueSchema: { min: 0, precision: 2, unit: "SAR" },
          bands: [
            band("low", "حتى 3,000", 0, 3001, 40),
            band("high", "أكثر من 3,000", 3001, undefined, 15),
          ],
        },
      ],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      exceptions: [],
      publicDecisionNote: "قراءة أولية فقط.",
    };
    const created = await officer().createDraft({
      supportTypeId: seed.supportTypeId,
      policyId: seed.policyId,
      name: "سياسة البذرة",
      changeSummary: "نسخة v2 نصف مفتوحة",
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema,
      explanationSchema: { summary: "v2" },
    });
    const findings = await officer().validateDraft({ versionId: created.versionId });
    expect(findings.filter(finding => finding.severity === "error")).toEqual([]);
    expect(
      (
        await officer().simulate({
          versionId: created.versionId,
          data: { monthlyIncome: 3000.5 },
          stage: "applicant",
        })
      ).evaluation.totalScore
    ).toBe(40);
    expect(
      (
        await officer().simulate({
          versionId: created.versionId,
          data: { monthlyIncome: 3001 },
          stage: "applicant",
        })
      ).evaluation.totalScore
    ).toBe(15);
    await authority().publish({ versionId: created.versionId });
    expect(await pointer()).toBe(created.versionId);
    // المسودة v2 بخطأ (مانع من شريحة) تُرفض عند الحفظ نفسه.
    const blocked = {
      ...ruleSchema,
      factors: [
        {
          ...ruleSchema.factors[0],
          bands: [
            {
              ...ruleSchema.factors[0].bands[0],
              effects: [{ type: "hard_block", message: "منع" }],
            },
            ruleSchema.factors[0].bands[1],
          ],
        },
      ],
    };
    await expect(
      officer().createDraft({
        supportTypeId: seed.supportTypeId,
        policyId: seed.policyId,
        name: "سياسة البذرة",
        changeSummary: "مانع من شريحة",
        fieldSchema: MINI_FIELD_SCHEMA,
        ruleSchema: blocked,
        explanationSchema: { summary: "v2" },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /^(?![\s\S]*[a-z]+-[a-z]+)[\s\S]*لا يصدر إلا من شرط قوته «ملزم»/
      ),
    });
    // الحقل المالي بلا دقة معلنة يُرفض: المحرر يكتب precision 2 لحقل الدخل دائمًا.
    // الرسالة تسمّي الدقة «عدد الخانات العشرية» بلا كلمة إنجليزية.
    const { precision: _precision, ...shapeWithoutPrecision } = ruleSchema.factors[0].valueSchema;
    const imprecise = {
      ...ruleSchema,
      factors: [{ ...ruleSchema.factors[0], valueSchema: shapeWithoutPrecision }],
    };
    await expect(
      officer().createDraft({
        supportTypeId: seed.supportTypeId,
        policyId: seed.policyId,
        name: "سياسة البذرة",
        changeSummary: "دخل بلا دقة",
        fieldSchema: MINI_FIELD_SCHEMA,
        ruleSchema: imprecise,
        explanationSchema: { summary: "v2" },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("عدد الخانات العشرية"),
    });
    // وفي الجانب الخادمي: مسودة تُرسل مباشرة بسؤال مربوط بالدخل بلا valueSchema إطلاقًا تُرفض كذلك، لأن المدقق
    // يعرف أن المفهوم مالي من القاموس لا من وحدة السؤال.
    const { valueSchema: _shape, ...bareIncome } = ruleSchema.factors[0];
    const bare = { ...ruleSchema, factors: [bareIncome] };
    await expect(
      officer().createDraft({
        supportTypeId: seed.supportTypeId,
        policyId: seed.policyId,
        name: "سياسة البذرة",
        changeSummary: "دخل بلا شكل قيمة",
        fieldSchema: MINI_FIELD_SCHEMA,
        ruleSchema: bare,
        explanationSchema: { summary: "v2" },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("عدد الخانات العشرية"),
    });
  });

  // ── وقف القبول ──

  it("وقف القبول واستئنافه: الأعمدة والتدقيق، وتكرار المدخل نفسه لا يكتب جديدًا، والاختيار يعطي intake_suspended", async () => {
    const key = randomUUID();
    const input = {
      versionId: seed.policyVersionId,
      note: "وقف مؤقت لمراجعة الجدول",
      existingFilesDisposition: "continue_on_version" as const,
      idempotencyKey: key,
    };
    await authority().suspendIntake(input);
    const suspended = await version(seed.policyVersionId);
    expect(suspended.intakeSuspendedAt).not.toBeNull();
    expect(suspended).toMatchObject({
      intakeSuspendedByUserId: seed.users.approval_authority,
      intakeSuspensionNote: input.note,
      existingFilesDisposition: "continue_on_version",
    });
    await authority().suspendIntake(input);
    expect((await version(seed.policyVersionId)).intakeSuspendedAt!.getTime()).toBe(
      suspended.intakeSuspendedAt!.getTime()
    );
    await expect(
      authority().suspendIntake({
        ...input,
        idempotencyKey: randomUUID(),
        existingFilesDisposition: "reassess_on_successor",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: seed.supportTypeId,
        referenceDate: new Date(Date.now() + 1000),
      })
    ).toEqual({ stop: "intake_suspended" });
    const resumeKey = randomUUID();
    await authority().resumeIntake({
      versionId: seed.policyVersionId,
      note: "انتهت المراجعة",
      idempotencyKey: resumeKey,
    });
    await authority().resumeIntake({ versionId: seed.policyVersionId, idempotencyKey: resumeKey });
    expect(await version(seed.policyVersionId)).toMatchObject({
      intakeSuspendedAt: null,
      intakeSuspendedByUserId: null,
      intakeSuspensionNote: null,
      existingFilesDisposition: null,
    });
    const audit = await database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.entityId, seed.policyVersionId));
    expect(audit.map(row => row.eventType).sort()).toEqual([
      "policy_intake_resumed",
      "policy_intake_suspended",
    ]);
    await expect(
      officer().suspendIntake({ ...input, idempotencyKey: randomUUID() })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    await expect(
      authority().suspendIntake({
        ...input,
        versionId: await draft(),
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("الإيقاف بلا مصير يعطي «تُعاد الدراسة على النسخة التالية»، والنشر الفوري للنسخة التالية ينقل إليها الطلب المنتظر ويذكر عدده", async () => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `CP-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم" },
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      assignedCaseWorkerId: seed.users.researcher,
      submittedAt: new Date(Date.now() - DAY),
      stateVersion: 1,
    });
    const applicationId = Number(created[0].insertId);
    const suspended = await authority().suspendIntake({
      versionId: seed.policyVersionId,
      note: "مراجعة الشروط قبل النسخة الجديدة",
      idempotencyKey: randomUUID(),
    });
    expect(suspended.message).toContain("تنتظر النسخة التالية ثم تنتقل إليها");
    expect((await version(seed.policyVersionId)).existingFilesDisposition).toBe(
      "reassess_on_successor"
    );
    const listed = (await officer().listVersions({ policyId: seed.policyId })).find(
      row => row.id === seed.policyVersionId
    );
    expect((listed as { existingFiles?: unknown } | undefined)?.existingFiles).toEqual({
      undecided: 1,
      withCommittee: 0,
      moved: 0,
    });
    // MySQL تقرّب كسر الثانية في intakeSuspendedAt: ينتظر النشر ثانيتين فيرى النقلُ الإيقافَ نافذًا.
    await new Promise(resolve => setTimeout(resolve, 2000));
    const id = await draft();
    const result = await authority().publish({ versionId: id });
    expect(result).toMatchObject({ scheduled: false, movedCount: 1 });
    expect(result.message).toContain("وانتقل إليها طلب واحد كانت تنتظر النسخة الجديدة.");
    expect(
      (
        await database.db
          .select()
          .from(supportApplications)
          .where(eq(supportApplications.id, applicationId))
      )[0].selectedPolicyVersionId
    ).toBe(id);
    expect(
      (
        (await officer().listVersions({ policyId: seed.policyId })).find(
          row => row.id === seed.policyVersionId
        ) as { existingFiles?: unknown } | undefined
      )?.existingFiles
    ).toEqual({ undecided: 0, withCommittee: 0, moved: 1 });
  });

  it("الإسقاط العام: publishedForType وlist لزائر مجهول لا تحمل ملاحظة الوقف ولا معرّفات الموظفين ولا إعدادات سير العمل بعد وقف القبول", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { completion: { windowDays: 10 } }, changeSummary: "ملخص_داخلي_سري" })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    await authority().suspendIntake({
      versionId: seed.policyVersionId,
      note: "ملاحظة_وقف_داخلية_سرية",
      existingFilesDisposition: "continue_on_version",
      idempotencyKey: randomUUID(),
    });
    const anonymous = criteriaRouter.createCaller({ ...context(0, []), user: null });
    const published = await anonymous.publishedForType({ supportTypeId: seed.supportTypeId });
    const list = await anonymous.list();
    const forbidden = [
      "intakeSuspensionNote",
      "intakeSuspendedByUserId",
      "intakeSuspendedAt",
      "existingFilesDisposition",
      "createdByUserId",
      "updatedByUserId",
      "workflowSchema",
      "changeSummary",
      "contentHash",
      "createdAt",
      "updatedAt",
    ];
    const keysDeep = (value: unknown, out = new Set<string>()): Set<string> => {
      if (Array.isArray(value)) value.forEach(item => keysDeep(item, out));
      else if (value && typeof value === "object" && !(value instanceof Date))
        for (const [key, inner] of Object.entries(value)) {
          out.add(key);
          keysDeep(inner, out);
        }
      return out;
    };
    for (const [name, value] of [
      ["publishedForType", published],
      ["list", list],
    ] as const) {
      const keys = keysDeep(value);
      for (const key of forbidden) expect(keys.has(key), `${name}: ${key}`).toBe(false);
      expect(JSON.stringify(value)).not.toMatch(/ملاحظة_وقف_داخلية_سرية|ملخص_داخلي_سري/);
    }
    expect(published).toMatchObject({
      supportType: { id: seed.supportTypeId },
      policy: { id: seed.policyId },
      version: { id: seed.policyVersionId, intakeSuspended: true },
    });
    expect(published!.version.fieldSchema).toBeTruthy();
    expect(published!.version.ruleSchema).toBeTruthy();
    expect(list[0]).toMatchObject({
      policy: { id: seed.policyId },
      supportType: { id: seed.supportTypeId },
      activeVersionId: seed.policyVersionId,
    });
  });

  // ── قاعدة اختيار النسخة ──

  it("قاعدة اختيار النسخة: تسري للمستقبل فقط، وتغلق السابقة، وتكرار المفتاح لا يكتب، ولا يضعها محرر نسخة للمنتج", async () => {
    const at = new Date(Date.now() + 4 * DAY);
    const base = {
      supportTypeId: seed.supportTypeId,
      rule: "completed_at" as const,
      documentReference: "قرار مجلس الإدارة 12/1448",
    };
    await expect(
      authority().setVersionRule({
        ...base,
        effectiveFrom: new Date(Date.now() - 1000),
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المستقبل") });
    const key = randomUUID();
    await authority().setVersionRule({ ...base, effectiveFrom: at, idempotencyKey: key });
    await authority().setVersionRule({ ...base, effectiveFrom: at, idempotencyKey: key });
    let rows = await authority().versionRules({ supportTypeId: seed.supportTypeId });
    expect(rows.rules).toHaveLength(1);
    expect(rows.current).toBe("submitted_at");
    expect(
      await selectVersionRule(database.db, {
        supportTypeId: seed.supportTypeId,
        submittedAt: new Date(at.getTime() - 1),
      })
    ).toBe("submitted_at");
    expect(
      await selectVersionRule(database.db, { supportTypeId: seed.supportTypeId, submittedAt: at })
    ).toBe("completed_at");
    const later = new Date(at.getTime() + DAY);
    await authority2().setVersionRule({
      ...base,
      rule: "submitted_at",
      effectiveFrom: later,
      idempotencyKey: randomUUID(),
    });
    rows = await authority().versionRules({ supportTypeId: seed.supportTypeId });
    const first = rows.rules.find(row => row.rule === "completed_at")!;
    expect(first.effectiveTo!.getTime()).toBe(later.getTime());
    await expect(
      authority().setVersionRule({
        ...base,
        effectiveFrom: new Date(at.getTime() + DAY / 2),
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // القاعدة 5 بدلالتها: محرر مسودة للمنتج لا يغيّر قاعدة اختيار نسخه.
    await draft({ updatedByUserId: dual });
    await expect(
      caller(dual, ["policy_officer", "approval_authority"]).setVersionRule({
        ...base,
        effectiveFrom: new Date(later.getTime() + DAY),
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await database.db
          .select()
          .from(supportTypeVersionRules)
          .where(eq(supportTypeVersionRules.supportTypeId, seed.supportTypeId))
      ).length
    ).toBe(2);
    await expect(
      officer().setVersionRule({ ...base, effectiveFrom: later, idempotencyKey: randomUUID() })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    await expect(
      authority().setVersionRule({
        ...base,
        supportTypeId: 99_999_999,
        effectiveFrom: later,
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
