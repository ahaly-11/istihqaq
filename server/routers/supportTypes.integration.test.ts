/**
 * جاهزية أنواع الدعم للتقديم (acceptingApplications) ووصف المعيار عند حفظ المسودة، على MySQL حقيقية بلا محاكاة.
 *  - supportTypes.list: النوع يقبل الطلبات الجديدة فقط إن كانت له نسخة سارية الآن (policyForIntake نفسها التي يمر بها التقديم) غير موقوف قبولها.
 *  - criteria.createDraft/updateDraft: غياب description يُبقي الوصف الحالي للمعيار ولا يمحوه.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import {
  activeSupportTypePolicies,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportTypes,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { policyTemplates } from "../rulesEngine";
import { describeWithMysql, MINI_FIELD_SCHEMA, useTestDatabase, type MiniSeed } from "../test/db";
import { criteriaRouter } from "./criteria";
import { supportTypesRouter } from "./supportTypes";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `st-${id}`,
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
const visitor = (): TrpcContext => ({
  user: null,
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});

describeWithMysql("أنواع الدعم المتاحة للتقديم ووصف المعيار", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const list = () => supportTypesRouter.createCaller(visitor()).list();
  const officer = () =>
    criteriaRouter.createCaller(context(seed.users.policy_officer, ["policy_officer"]));
  const newType = async (name: string) =>
    Number(
      (
        await database.db
          .insert(supportTypes)
          .values({ code: `type_${randomUUID().slice(0, 8)}`, name, description: "نوع اختبار" })
      )[0].insertId
    );
  const policyRow = async () =>
    (
      await database.db
        .select()
        .from(criteriaPolicies)
        .where(eq(criteriaPolicies.id, seed.policyId))
    )[0];
  const payload = () => ({
    supportTypeId: seed.supportTypeId,
    policyId: seed.policyId,
    name: "سياسة البذرة",
    changeSummary: "تعديل اختبار الوصف",
    fieldSchema: MINI_FIELD_SCHEMA,
    ruleSchema: policyTemplates.nafaqa as unknown as Record<string, unknown>,
    explanationSchema: { summary: "نسخة" },
  });

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  it("archive: يزيل نوعًا بلا معيار من القائمة، ويرفض نوعًا له معيار محفوظ، ونوعًا أُزيل من قبل", async () => {
    const types = supportTypesRouter.createCaller(
      context(seed.users.policy_officer, ["policy_officer"])
    );
    const unused = await newType("نوع لا نحتاجه");
    await expect(types.archive({ supportTypeId: unused })).resolves.toEqual({ success: true });
    expect((await list()).map(type => type.id)).not.toContain(unused);
    await expect(types.archive({ supportTypeId: unused })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    await expect(types.archive({ supportTypeId: seed.supportTypeId })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("إيقاف القبول على هذه النسخة"),
    });
    expect((await list()).map(type => type.id)).toContain(seed.supportTypeId);
  });

  it("acceptingApplications: صحيح لنوع له نسخة سارية، وخطأ لنوع بلا معيار منشور، ويسبق المتاح غير المتاح", async () => {
    const empty = await newType("أ نوع بلا معيار");
    const rows = await list();
    expect(rows.find(row => row.id === seed.supportTypeId)).toMatchObject({
      acceptingApplications: true,
    });
    expect(rows.find(row => row.id === empty)).toMatchObject({ acceptingApplications: false });
    expect(rows[0].id).toBe(seed.supportTypeId);
    const firstUnavailable = rows.findIndex(row => !row.acceptingApplications);
    expect(rows.slice(firstUnavailable).every(row => !row.acceptingApplications)).toBe(true);
    expect(rows.every(row => typeof row.acceptingApplications === "boolean")).toBe(true);
    // القائمة عامة للزوار: أعمدة العرض وحدها، بلا createdByUserId ولا تواريخ الإدارة.
    expect(
      rows.every(
        row =>
          Object.keys(row).sort().join() ===
          "acceptingApplications,code,description,id,isArchived,name"
      )
    ).toBe(true);
  });

  it("acceptingApplications: النسخة الموقوف قبولها، ومسودة بلا نشر، لا تجعل النوع متاحًا", async () => {
    const stopped = await newType("نوع موقوف القبول");
    const policyId = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId: stopped, name: "سياسة موقوفة" })
      )[0].insertId
    );
    const now = new Date(Date.now() - 60_000);
    const versionId = Number(
      (
        await database.db.insert(criteriaPolicyVersions).values({
          policyId,
          versionNumber: 1,
          status: "published",
          effectiveFrom: now,
          publishedAt: now,
          intakeSuspendedAt: now,
          createdByUserId: seed.users.policy_officer,
          updatedByUserId: seed.users.policy_officer,
          fieldSchema: MINI_FIELD_SCHEMA,
          ruleSchema: policyTemplates.nafaqa,
          explanationSchema: { summary: "موقوفة" },
        })
      )[0].insertId
    );
    await database.db
      .insert(activeSupportTypePolicies)
      .values({ supportTypeId: stopped, policyVersionId: versionId });
    const draftOnly = await newType("نوع بمسودة فقط");
    const draftPolicy = Number(
      (
        await database.db
          .insert(criteriaPolicies)
          .values({ supportTypeId: draftOnly, name: "سياسة مسودة" })
      )[0].insertId
    );
    await database.db.insert(criteriaPolicyVersions).values({
      policyId: draftPolicy,
      versionNumber: 1,
      status: "draft",
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
      fieldSchema: MINI_FIELD_SCHEMA,
      ruleSchema: policyTemplates.nafaqa,
      explanationSchema: { summary: "مسودة" },
    });
    const rows = await list();
    expect(rows.find(row => row.id === stopped)?.acceptingApplications).toBe(false);
    expect(rows.find(row => row.id === draftOnly)?.acceptingApplications).toBe(false);
    expect(rows.find(row => row.id === seed.supportTypeId)?.acceptingApplications).toBe(true);
  });

  it("النوع المؤرشف لا يظهر في القائمة أصلًا", async () => {
    const archived = await newType("نوع مؤرشف");
    await database.db
      .update(supportTypes)
      .set({ isArchived: 1 })
      .where(eq(supportTypes.id, archived));
    expect((await list()).some(row => row.id === archived)).toBe(false);
  });

  it("حفظ مسودة جديدة لمعيار قائم بلا description يُبقي وصفه الحالي، وإرساله يغيّره", async () => {
    await database.db
      .update(criteriaPolicies)
      .set({ description: "الوصف المعتمد للمعيار" })
      .where(eq(criteriaPolicies.id, seed.policyId));
    const created = await officer().createDraft(payload());
    expect((await policyRow()).description).toBe("الوصف المعتمد للمعيار");
    await officer().updateDraft({
      ...payload(),
      versionId: created.versionId,
      changeSummary: "تعديل بلا وصف",
    });
    expect((await policyRow()).description).toBe("الوصف المعتمد للمعيار");
    await officer().updateDraft({
      ...payload(),
      versionId: created.versionId,
      changeSummary: "تعديل بوصف",
      description: "وصف جديد صريح",
    });
    expect((await policyRow()).description).toBe("وصف جديد صريح");
  });

  it("معيار جديد بلا description يُحفظ وصفه فارغًا (null)", async () => {
    const other = await newType("نوع لمعيار جديد");
    const created = await officer().createDraft({
      ...payload(),
      supportTypeId: other,
      policyId: undefined,
      name: "معيار جديد تمامًا",
    });
    const row = (
      await database.db
        .select()
        .from(criteriaPolicies)
        .where(eq(criteriaPolicies.id, created.policyId))
    )[0];
    expect(row.description).toBeNull();
  });
});
