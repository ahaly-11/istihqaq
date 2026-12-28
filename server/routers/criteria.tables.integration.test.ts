/**
 * إعادة ختم الجداول عند حفظ المسودة، وcriteria.updateDraftTable. على MySQL حقيقية.
 *  - جدول غير المعدّل يبقى بايتًا ببايت بعد الحفظ، ولا حدث ختم.
 *  - تعديل خلية تصنيف واحدة يغيّر تلك الخلية وبصمتها وحدهما.
 *  - الرفض (خطأ في التعديل أو من المدقق) لا يحفظ شيئًا.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { rebuildAmountCells } from "@shared/rules/tableEdit";
import { criteriaPolicyVersions, systemAuditEvents } from "../../drizzle/schema";
import { seedDecisionRegister } from "../../scripts/seed-decision-register";
import { scoringProgramFieldSchema, scoringProgramSources } from "../../scripts/ops/templateData";
import type { TrpcContext } from "../_core/context";
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "../rulesEngine";
import type { LookupTableV2 } from "../rules/v2/evaluate";
import { tableContentHash } from "../rules/v2/tables";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { canonicalJson } from "../workflow/contract";
import { criteriaRouter } from "./criteria";

const context = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `tab-${id}`,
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
/** MySQL تعيد ترتيب مفاتيح عمود JSON، فالتطابق «بايتًا ببايت» بالصيغة المعيارية (مفاتيح مرتبة) نفسها التي تُحسب بها البصمة. */
const same = (a: unknown, b: unknown) => expect(canonicalJson(a)).toBe(canonicalJson(b));

describeWithMysql("ختم الجداول عند الحفظ وتحرير جدول المسودة", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const officer = () =>
    criteriaRouter.createCaller(context(seed.users.policy_officer, ["policy_officer"]));
  const rentRule = () =>
    structuredClone(policyTemplatesV2.rent) as unknown as { tables: LookupTableV2[] } & Record<
      string,
      unknown
    >;
  const draftInput = (product: "rent" | "nafaqa", ruleSchema: unknown) => ({
    supportTypeId: seed.supportTypeId,
    name: `معيار ${product} للاختبار`,
    changeSummary: "مسودة اختبار الجداول",
    fieldSchema: scoringProgramFieldSchema(product) as never,
    ruleSchema: ruleSchema as never,
    explanationSchema: { summary: "اختبار" },
    workflowSchema: policyTemplateWorkflowsV2[product] as never,
    sources: scoringProgramSources(product),
  });
  const rule = async (versionId: number) =>
    (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, versionId))
    )[0].ruleSchema as { tables: LookupTableV2[] };
  const tableOf = async (versionId: number, id: string) =>
    (await rule(versionId)).tables.find(item => item.id === id)!;
  const events = (type = "policy_table_resealed") =>
    database.db.select().from(systemAuditEvents).where(eq(systemAuditEvents.eventType, type));
  const edit = (versionId: number, tableId: string, change: unknown) =>
    officer().updateDraftTable({
      versionId,
      tableId,
      edit: change as never,
      idempotencyKey: randomUUID(),
    });

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    await seedDecisionRegister(database.db);
  });

  it("جداول غير المعدّلة (النفقة والإيجار) تبقى بايتًا ببايت بعد الحفظ، بلا حدث ختم", async () => {
    const rent = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const nafaqa = await officer().createDraft(draftInput("nafaqa", policyTemplatesV2.nafaqa));
    same((await rule(rent.versionId)).tables, policyTemplatesV2.rent.tables);
    same((await rule(nafaqa.versionId)).tables, policyTemplatesV2.nafaqa.tables);
    expect(await events()).toEqual([]);
  });

  it("جدول بصمته قديمة (تعديل يدوي لمعاملاته) يُختم من محتواه ويُدوَّن في التدقيق، ولا يمنع الحفظ", async () => {
    const mutated = rentRule();
    const saving = mutated.tables.find(item => item.id === "rent_saving")!;
    const staleHash = saving.contentHash;
    (saving as unknown as { titleAr: string }).titleAr = "عنوان معدّل يدويًا";
    const created = await officer().createDraft(draftInput("rent", mutated));
    const stored = await tableOf(created.versionId, "rent_saving");
    expect(stored.contentHash).toBe(tableContentHash(stored));
    expect(stored.contentHash).not.toBe(staleHash);
    const logged = await events();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      entityId: created.versionId,
      actorUserId: seed.users.policy_officer,
    });
    expect(logged[0].metadata).toEqual({
      tableId: "rent_saving",
      previousHash: staleHash,
      newHash: stored.contentHash,
    });
    // الجدول الآخر لم يُمس.
    same(
      await tableOf(created.versionId, "rent_classification"),
      policyTemplatesV2.rent.tables.find(item => item.id === "rent_classification")
    );
  });

  it("updateDraft يختم كذلك ويدوّن، وخلية تخالف الصيغة تمنع الحفظ كما قبل (لا حفظ بخلية مخترعة)", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const mutated = rentRule();
    mutated.tables.find(item => item.id === "rent_saving")!.currency = "SAR";
    (
      mutated.tables.find(item => item.id === "rent_classification") as unknown as {
        titleAr: string;
      }
    ).titleAr = "عنوان جديد";
    await officer().updateDraft({ ...draftInput("rent", mutated), versionId: created.versionId });
    const logged = await events();
    expect(logged.map(item => (item.metadata as { tableId: string }).tableId)).toEqual([
      "rent_classification",
    ]);
    const broken = rentRule();
    (broken.tables.find(item => item.id === "rent_saving")!.cells as unknown as number[][])[0][0] =
      999999;
    await expect(
      officer().updateDraft({ ...draftInput("rent", broken), versionId: created.versionId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await events()).toHaveLength(1);
  });

  it("تعديل خلية تصنيف واحدة يغيّر تلك الخلية وبصمة جدولها وحدهما، ويعيد ملاحظات المدقق، ويدوّن الختم", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const before = await tableOf(created.versionId, "rent_classification");
    const savingBefore = await tableOf(created.versionId, "rent_saving");
    const count = before.axes[0].bands[3].min as number;
    const band = before.axes[1].bands[2].id;
    const result = await edit(created.versionId, "rent_classification", {
      kind: "classification_cell",
      count,
      band,
      classification: "half",
    });
    expect(result).toMatchObject({
      saved: true,
      changed: true,
      tableId: "rent_classification",
      previousHash: before.contentHash,
    });
    expect(Array.isArray(result.tableFindings)).toBe(true);
    const after = await tableOf(created.versionId, "rent_classification");
    expect(after.contentHash).toBe(tableContentHash(after));
    expect(after.contentHash).not.toBe(before.contentHash);
    const differing: Array<[number, number]> = [];
    before.cells.forEach((row, r) =>
      row.forEach((value, c) => {
        if (value !== after.cells[r][c]) differing.push([r, c]);
      })
    );
    expect(differing).toEqual([[3, 2]]);
    expect(after.cells[3][2]).toBe("half");
    const { cells: _a, contentHash: _b, ...beforeRest } = before;
    const { cells: _c, contentHash: _d, ...afterRest } = after;
    same(afterRest, beforeRest);
    same(await tableOf(created.versionId, "rent_saving"), savingBefore);
    const logged = await events();
    expect(logged).toHaveLength(1);
    expect(logged[0].metadata).toMatchObject({
      tableId: "rent_classification",
      previousHash: before.contentHash,
      newHash: after.contentHash,
    });
    // إعادة الخلية إلى «full» تعيد الجدول والبصمة كما كانا (الجدول الذهبي).
    await edit(created.versionId, "rent_classification", {
      kind: "classification_cell",
      count,
      band,
      classification: "full",
    });
    same(await tableOf(created.versionId, "rent_classification"), before);
  });

  it("إعادة الطلب نفسه لا تغيّر شيئًا ولا تدوّن ثانيةً", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const before = await tableOf(created.versionId, "rent_classification");
    const change = {
      kind: "classification_cell",
      count: before.axes[0].bands[1].min,
      band: before.axes[1].bands[0].id,
      classification: "not_eligible",
    };
    const first = await edit(created.versionId, "rent_classification", change);
    const second = await edit(created.versionId, "rent_classification", change);
    expect(first.changed).toBe(true);
    expect(second).toMatchObject({ saved: true, changed: false });
    expect(await events()).toHaveLength(1);
  });

  it("جدول المبلغ: معاملات الفرد تُعيد توليد الخلايا count × rate، وغير المعدَّل يبقى كما كان", async () => {
    const created = await officer().createDraft(draftInput("nafaqa", policyTemplatesV2.nafaqa));
    const before = await tableOf(created.versionId, "nafaqa_amount");
    const perPerson = [...(before.formula!.params.perPerson as number[])];
    perPerson[1] = perPerson[1] + 25;
    const result = await edit(created.versionId, "nafaqa_amount", { kind: "amount", perPerson });
    expect(result).toMatchObject({ saved: true, changed: true });
    const after = await tableOf(created.versionId, "nafaqa_amount");
    same(
      after.cells,
      rebuildAmountCells(
        before.axes[0].bands.map(item => item.min as number),
        perPerson
      )
    );
    same(after.formula!.params, { ...before.formula!.params, perPerson });
    expect(after.contentHash).toBe(tableContentHash(after));
    // نفس القيم الأصلية تعيد الجدول بايتًا ببايت.
    await edit(created.versionId, "nafaqa_amount", {
      kind: "amount",
      perPerson: before.formula!.params.perPerson,
    });
    same(await tableOf(created.versionId, "nafaqa_amount"), before);
  });

  it("جدول وفر الإيجار: السقوف وفئات الاحتياج تُعيد التوليد، وفئة لا تغطي كل عدد ترفض بلا حفظ", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const before = await tableOf(created.versionId, "rent_saving");
    const params = before.formula!.params as {
      ceilings: number[];
      need: Array<{
        fromCount: number;
        toCount: number;
        ratePerPerson: number;
        houseAmount: number;
      }>;
    };
    const last = params.ceilings.length - 1;
    const ceilings = params.ceilings.map((value, index) => (index === last ? value + 100 : value));
    const result = await edit(created.versionId, "rent_saving", { kind: "saving", ceilings });
    expect(result).toMatchObject({ saved: true, changed: true });
    const after = await tableOf(created.versionId, "rent_saving");
    const differing = new Set<number>();
    before.cells.forEach((row, r) =>
      row.forEach((value, c) => {
        if (value !== after.cells[r][c]) differing.add(c);
      })
    );
    expect(Array.from(differing)).toEqual([last]);
    const need = params.need.map((group, index) =>
      index === 0 ? { ...group, houseAmount: group.houseAmount + 10 } : group
    );
    expect(await edit(created.versionId, "rent_saving", { kind: "saving", need })).toMatchObject({
      saved: true,
      changed: true,
    });
    const snapshot = await database.db
      .select()
      .from(criteriaPolicyVersions)
      .where(eq(criteriaPolicyVersions.id, created.versionId));
    const gap = params.need.slice(1);
    await expect(
      edit(created.versionId, "rent_saving", { kind: "saving", need: gap })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (
        await database.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, created.versionId))
      )[0]
    ).toEqual(snapshot[0]);
  });

  it("الرفض لا يحفظ شيئًا: خلية خارج الجدول، ونوع تعديل لا يطابق الجدول، وجدول غير موجود، ونسخة منشورة، ونسخة بلا جداول", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const snapshot = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, created.versionId))
    )[0];
    const logged = (await database.db.select().from(systemAuditEvents)).length;
    await expect(
      edit(created.versionId, "rent_classification", {
        kind: "classification_cell",
        count: 9999,
        band: "x",
        classification: "half",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      edit(created.versionId, "rent_classification", { kind: "amount", perPerson: [1] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      edit(created.versionId, "no_such_table", { kind: "amount", perPerson: [1] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      edit(seed.policyVersionId, "rent_classification", {
        kind: "classification_cell",
        count: 2,
        band: "x",
        classification: "half",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (
        await database.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, created.versionId))
      )[0]
    ).toEqual(snapshot);
    expect((await database.db.select().from(systemAuditEvents)).length).toBe(logged);
    // المنشورة لا تُعدَّل: نسخة جداولها منشورة بنشر المسودة (يتغير الحال إلى published) فيرفض التعديل.
    await database.db
      .update(criteriaPolicyVersions)
      .set({ status: "published", effectiveFrom: new Date(), publishedAt: new Date() })
      .where(eq(criteriaPolicyVersions.id, created.versionId));
    const tableOfRent = await tableOf(created.versionId, "rent_classification");
    await expect(
      edit(created.versionId, "rent_classification", {
        kind: "classification_cell",
        count: tableOfRent.axes[0].bands[0].min,
        band: tableOfRent.axes[1].bands[0].id,
        classification: "half",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    same(await tableOf(created.versionId, "rent_classification"), tableOfRent);
  });

  it("خطأ من المدقق في جدول آخر يمنع الحفظ ويعيد الملاحظات (saved: false) بلا أي كتابة", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    // نسخة بعيب سابق في جدول الوفر (خلية تخالف صيغتها) كُتبت مباشرة، لا عبر الحفظ.
    const damaged = structuredClone(await rule(created.versionId)) as { tables: LookupTableV2[] };
    const saving = damaged.tables.find(item => item.id === "rent_saving")!;
    (saving.cells as unknown as number[][])[0][0] = 123456;
    const resealed = { ...saving, contentHash: tableContentHash(saving) };
    damaged.tables = damaged.tables.map(item => (item.id === "rent_saving" ? resealed : item));
    await database.db
      .update(criteriaPolicyVersions)
      .set({ ruleSchema: damaged })
      .where(eq(criteriaPolicyVersions.id, created.versionId));
    const snapshot = (
      await database.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, created.versionId))
    )[0];
    const before = damaged.tables.find(item => item.id === "rent_classification")!;
    const result = await edit(created.versionId, "rent_classification", {
      kind: "classification_cell",
      count: before.axes[0].bands[0].min,
      band: before.axes[1].bands[0].id,
      classification: "half",
    });
    expect(result.saved).toBe(false);
    expect(
      result.tableFindings.some(
        item => item.severity === "error" && item.code === "table_formula_mismatch"
      )
    ).toBe(true);
    expect(
      (
        await database.db
          .select()
          .from(criteriaPolicyVersions)
          .where(eq(criteriaPolicyVersions.id, created.versionId))
      )[0]
    ).toEqual(snapshot);
    expect(await events()).toEqual([]);
  });

  it("تعديلان متزامنان لجدولين مختلفين يبقيان معًا (قفل صف النسخة)", async () => {
    const created = await officer().createDraft(draftInput("rent", policyTemplatesV2.rent));
    const classification = await tableOf(created.versionId, "rent_classification");
    const saving = await tableOf(created.versionId, "rent_saving");
    const ceilings = (saving.formula!.params.ceilings as number[]).map((value, index) =>
      index === 0 ? value + 50 : value
    );
    await Promise.all([
      edit(created.versionId, "rent_classification", {
        kind: "classification_cell",
        count: classification.axes[0].bands[0].min,
        band: classification.axes[1].bands[0].id,
        classification: "half",
      }),
      edit(created.versionId, "rent_saving", { kind: "saving", ceilings }),
    ]);
    expect((await tableOf(created.versionId, "rent_classification")).cells[0][0]).toBe("half");
    expect((await tableOf(created.versionId, "rent_saving")).formula!.params.ceilings).toEqual(
      ceilings
    );
    expect(await events()).toHaveLength(2);
  });
});
