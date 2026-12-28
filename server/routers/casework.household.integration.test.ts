/**
 * الأسرة والبنود (و«فحوص الإجراءات» و«الإضافية»، و القواعد 3-7) على MySQL 8 حقيقية عبر الموجّه
 *  - casework.linkHousehold: أسرة جديدة ورأس ببصمة الهوية، أو أقدم أسرة يطابق فرد فيها رأس الطلب؛ وهوية أسرة صريحة تُقبل بمطابقة فقط
 *    (IDOR)، ولا تُغيَّر أسرة طلب له اقتراح نشط. ومنع التكرار، والربطان المتزامنان أسرة واحدة.
 *  - casework.upsertHouseholdMember وendHouseholdMember: رأس ساري واحد، ولا بصمة مكررة سارية في الأسرة، وعودة الفرد بصف جديد، والفرد في
 *    أسرة أخرى تنبيه لا دمج، ولا رقم هوية في حدث ولا مخرج.
 *  - casework.items وupsertItem وremoveItem: الإزالة بلا محو ومرة واحدة، والمزال خارج الحزمة، والحد MAX_ITEMS_PER_APPLICATION.
 *  - الإسقاط: لا nationalIdHash، وصحة الأفراد للباحث، و«يوجد طلب آخر للأسرة نفسها» برقم المرجع وحده، وعضو اللجنة والمتقدم FORBIDDEN.
 * - عبر T12 بالمحرك القائم، وdataRevision وT18 أثناء جولة مفتوحة.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  applicationEvaluations,
  applicationEvents,
  applicationHouseholdSnapshots,
  applicationItems,
  committeeMemberships,
  committees,
  deliberationPackages,
  deliberationRounds,
  householdMembers,
  households,
  supportApplications,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { MAX_ITEMS_PER_APPLICATION } from "@shared/workflow/household";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { contextFor } from "./applicationFlow.contexts.support";
import { appRouter } from "../routers";
import { workflowCauseOf } from "../workflow/contract";
import { nationalIdFingerprint } from "../domain/household";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 180_000 });

const NID = {
  head: "1023456789",
  spouse: "1098765432",
  child: "2034567891",
  other: "1111111119",
  fifth: "2222222228",
} as const;
const RECOMMENDATION =
  "توصية الباحث: الأسرة مستوفية للمعيار بعد التحقق من الدخل والمعالين، وأوصي بعرضها على اللجنة.";
const DAY = 86_400_000;
const key = () => randomUUID();
/** يوم الرياض بصيغة سنة-شهر-يوم، مزاحًا بأيام. */
const riyadhDay = (offsetDays = 0) =>
  new Date(Date.now() + 3 * 3_600_000 + offsetDays * DAY).toISOString().slice(0, 10);

describeWithMysql("الأسرة والبنود عبر casework على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const caller = (id: number, roles: Role[]) => appRouter.createCaller(contextFor(id, roles));
  const researcher = () => caller(seed.users.researcher, ["researcher"]).casework;
  const researcher2 = () => caller(seed.users.researcher2, ["researcher"]).casework;

  beforeAll(() => {
    if (!process.env.DATA_ENCRYPTION_KEY)
      vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
  });

  /** طلب مقدَّم قيد الدراسة (كما في casework.referral)، ورقم هوية رأسه في بيانات المتقدم. */
  async function studiedApp(nationalId: string | null, data: Record<string, unknown> = {}) {
    const since = new Date(Date.now() - 60_000);
    const created = await t.db.insert(supportApplications).values({
      referenceCode: `HH-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: {
        fullName: "متقدم",
        monthlyIncome: 2500,
        dependents: 6,
        age: 45,
        housingOwnership: "rent",
        healthStatus: "chronic",
        ...(nationalId ? { nationalId } : {}),
        ...data,
      },
      requestStatus: "submitted",
      verificationStatus: "in_progress",
      state: "under_review",
      submittedAt: since,
      versionPinnedAt: since,
      versionReferenceDate: since,
      versionSelectionRule: "submitted_at",
    });
    return Number(created[0].insertId);
  }
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const membersOf = (householdId: number) =>
    t.db
      .select()
      .from(householdMembers)
      .where(eq(householdMembers.householdId, householdId))
      .orderBy(asc(householdMembers.id));
  const eventsOf = (id: number, eventType: string) =>
    t.db
      .select()
      .from(applicationEvents)
      .where(
        and(eq(applicationEvents.applicationId, id), eq(applicationEvents.eventType, eventType))
      )
      .orderBy(asc(applicationEvents.id));
  const link = (applicationId: number, extra: Record<string, unknown> = {}) =>
    researcher().linkHousehold({ applicationId, idempotencyKey: key(), ...extra } as never);
  const member = (applicationId: number, values: Record<string, unknown>) =>
    researcher().upsertHouseholdMember({
      applicationId,
      relation: "child",
      isDependent: true,
      isChild: true,
      healthCondition: "unknown",
      effectiveFrom: riyadhDay(),
      idempotencyKey: key(),
      ...values,
    } as never);
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      caught => caught
    );
    expect(error, "يُتوقع رفض").not.toBeNull();
    return {
      code: (error as { code?: string }).code,
      message: (error as Error).message,
      stops: workflowCauseOf(error)?.stops,
    };
  };
  const hash = (nationalId: string) => nationalIdFingerprint(nationalId).hash;

  it("الربط: أسرة جديدة ورأس ببصمة الهوية (لا الرقم)، ثم طلب ثانٍ بالهوية نفسها بأرقام عربية يُربط بها، ولكلٍّ «طلب آخر للأسرة نفسها» برقم مرجعه وحده", async () => {
    const a = await studiedApp(NID.head);
    const b = await studiedApp("١٠٢٣٤٥٦٧٨٩");
    const first = await link(a);
    expect(first).toEqual({
      householdId: expect.any(Number),
      created: true,
      matchedBy: null,
      otherApplications: [],
      dataRevision: 1,
    });
    expect(await appRow(a)).toMatchObject({ householdId: first.householdId, dataRevision: 1 });
    const [head] = await membersOf(first.householdId);
    expect(head).toMatchObject({
      relation: "head",
      isDependent: 0,
      isChild: 0,
      nationalIdHash: hash(NID.head),
      hashKeyVersion: "v1",
      healthCondition: "unknown",
      effectiveTo: null,
      recordedByUserId: seed.users.researcher,
    });
    const second = await link(b);
    expect(second).toEqual({
      householdId: first.householdId,
      created: false,
      matchedBy: "head_national_id",
      otherApplications: [{ referenceCode: (await appRow(a)).referenceCode }],
      dataRevision: 1,
    });
    expect(await membersOf(first.householdId)).toHaveLength(1);
    // الحدث بلا رقم الهوية ولا بصمته.
    const [event] = await eventsOf(a, "household_linked");
    expect(event.message).not.toMatch(/[A-Za-z]/);
    for (const secret of [NID.head, hash(NID.head)])
      expect(JSON.stringify(event)).not.toContain(secret);
    // القراءة: بلا nationalIdHash بأي اسم أو قيمة، و«طلب آخر» برقم المرجع وحده.
    const view = await researcher().household({ applicationId: b });
    expect(view).toMatchObject({
      householdId: first.householdId,
      counts: { membersCount: 1, dependentsCount: 0, childrenCount: 0 },
      healthTop: null,
      dependentsFact: 6,
      dependentsMismatch: true,
      otherApplications: [{ referenceCode: (await appRow(a)).referenceCode }],
    });
    expect(view.members).toEqual([
      {
        id: head.id,
        relation: "head",
        isDependent: false,
        isChild: false,
        birthDate: null,
        healthCondition: "unknown",
        effectiveFrom: riyadhDay(),
        effectiveTo: null,
        hasNationalId: true,
      },
    ]);
    expect(Object.keys(view.otherApplications[0])).toEqual(["referenceCode"]);
    expect(JSON.stringify(view)).not.toContain("nationalIdHash");
    expect(JSON.stringify(view)).not.toContain(hash(NID.head));
  });

  it("الربط بأقدم أسرة يطابق فرد فيها رأس الطلب، وبلا هوية صالحة أسرة جديدة ورأس بلا بصمة، وتكرار الربط بلا تغيير لا يزيد dataRevision", async () => {
    const a = await studiedApp(NID.head);
    const older = await link(a);
    // أسرة أحدث فيها البصمة نفسها (مثلًا من تعبئة سابقة): الربط يختار الأقدم.
    const newer = Number(
      (await t.db.insert(households).values({ createdByUserId: null }))[0].insertId
    );
    await t.db.insert(householdMembers).values({
      householdId: newer,
      nationalIdHash: hash(NID.head),
      relation: "head",
      isDependent: 0,
      isChild: 0,
      effectiveFrom: new Date(),
    });
    const c = await studiedApp(NID.head);
    expect(await link(c)).toMatchObject({
      householdId: older.householdId,
      matchedBy: "head_national_id",
    });
    const again = await link(a);
    expect(again).toMatchObject({
      householdId: older.householdId,
      created: false,
      dataRevision: 1,
    });
    expect((await appRow(a)).dataRevision).toBe(1);
    const noId = await studiedApp("123");
    const created = await link(noId);
    expect(created).toMatchObject({ created: true, matchedBy: null });
    expect(await membersOf(created.householdId)).toMatchObject([
      { relation: "head", nationalIdHash: null },
    ]);
    expect((await researcher().household({ applicationId: noId })).members[0].hasNationalId).toBe(
      false
    );
  });

  it("IDOR householdId: أسرة لا يطابق أحد أفرادها رأس الطلب ولا فردًا في أسرته FORBIDDEN، وغير الموجودة FORBIDDEN، والمطابقة بفرد في أسرة الطلب تُقبل", async () => {
    const a = await studiedApp(NID.head);
    const x = await studiedApp(NID.other);
    const own = await link(a);
    const foreign = await link(x);
    expect(await failure(link(a, { householdId: foreign.householdId }))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await failure(link(a, { householdId: 99_999_999 }))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await appRow(a)).householdId).toBe(own.householdId);
    // فرد في أسرة الطلب بصمته في الأسرة الأخرى: تنبيه لا دمج، ثم الربط الصريح يُقبل.
    const added = await member(a, {
      relation: "sibling",
      isDependent: false,
      isChild: false,
      nationalId: NID.other,
    });
    expect(added).toMatchObject({
      householdId: own.householdId,
      matchedOtherHousehold: true,
      otherApplications: [{ referenceCode: (await appRow(x)).referenceCode }],
    });
    expect(await membersOf(foreign.householdId)).toHaveLength(1);
    expect(await link(a, { householdId: foreign.householdId })).toMatchObject({
      householdId: foreign.householdId,
      created: false,
      matchedBy: "explicit",
    });
    expect((await appRow(a)).householdId).toBe(foreign.householdId);
  });

  it("لا تُغيَّر أسرة طلب له اقتراح منفعة نشط (المنحة proposed أو under_approval أو approved): BAD_REQUEST برسالة الإعادة", async () => {
    for (const grantStatus of ["proposed", "under_approval", "approved"] as const) {
      const a = await studiedApp(NID.head);
      await t.db
        .update(supportApplications)
        .set({ grantStatus })
        .where(eq(supportApplications.id, a));
      expect(await failure(link(a))).toMatchObject({
        code: "BAD_REQUEST",
        message: "لا تُغيَّر أسرة طلب له اقتراح منفعة نشط؛ يُعاد الاقتراح أولًا.",
      });
      expect((await appRow(a)).householdId).toBeNull();
    }
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد النتيجة بلا كتابة، وبمدخل آخر CONFLICT؛ وربطان متزامنان بمفتاحين للطلب نفسه أسرة واحدة", async () => {
    const a = await studiedApp(NID.head);
    const idempotencyKey = key();
    const first = await link(a, { idempotencyKey });
    expect(await link(a, { idempotencyKey })).toEqual(first);
    expect(await eventsOf(a, "household_linked")).toHaveLength(1);
    expect(
      await failure(link(a, { idempotencyKey, householdId: first.householdId }))
    ).toMatchObject({ code: "CONFLICT", stops: ["idempotency_conflict"] });

    const d = await studiedApp(NID.fifth);
    const results = await Promise.all([link(d), link(d)]);
    expect(new Set(results.map(result => result.householdId)).size).toBe(1);
    expect(results.map(result => result.created).sort()).toEqual([false, true]);
    expect(
      await t.db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.nationalIdHash, hash(NID.fifth)))
    ).toHaveLength(1);
  });

  it("الأفراد: بصمة لا رقم، ورأس ساري واحد، وتعديل بلا هوية يبقي البصمة، والحدث بلا رقم الهوية، وIDOR memberId، والإنهاء مرة واحدة ولا يسبق البداية", async () => {
    const a = await studiedApp(NID.head);
    const x = await studiedApp(NID.other);
    const { householdId } = await link(a);
    const foreign = await link(x);
    const spouse = await member(a, {
      relation: "spouse",
      isDependent: false,
      isChild: false,
      healthCondition: "chronic",
      nationalId: NID.spouse,
    });
    expect(spouse).toEqual({
      memberId: expect.any(Number),
      householdId,
      dataRevision: 2,
      matchedOtherHousehold: false,
      otherApplications: [],
    });
    const child = await member(a, { birthDate: "2015-04-01" });
    const stored = (await membersOf(householdId)).find(row => row.id === spouse.memberId)!;
    expect(stored.nationalIdHash).toBe(hash(NID.spouse));
    for (const event of await eventsOf(a, "household_member_upserted")) {
      expect(event.message).not.toMatch(/[A-Za-z]/);
      for (const secret of [NID.spouse, hash(NID.spouse), "nationalId"])
        expect(JSON.stringify(event)).not.toContain(secret);
    }
    expect(
      await failure(member(a, { relation: "head", isDependent: false, isChild: false }))
    ).toMatchObject({ code: "BAD_REQUEST" });
    // تعديل بلا رقم الهوية: البصمة باقية، والصحة تتغير.
    await member(a, {
      memberId: spouse.memberId,
      relation: "spouse",
      isDependent: false,
      isChild: false,
      healthCondition: "disabled",
    });
    expect((await membersOf(householdId)).find(row => row.id === spouse.memberId)).toMatchObject({
      nationalIdHash: hash(NID.spouse),
      healthCondition: "disabled",
    });
    const view = await researcher().household({ applicationId: a });
    expect(view.counts).toEqual({ membersCount: 3, dependentsCount: 1, childrenCount: 1 });
    expect(view.healthTop).toBe("disability");
    expect(view.members.find(item => item.id === child.memberId)).toMatchObject({
      birthDate: "2015-04-01",
      hasNationalId: false,
    });
    // IDOR: فرد أسرة أخرى.
    const [foreignHead] = await membersOf(foreign.householdId);
    expect(await failure(member(a, { memberId: foreignHead.id }))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      await failure(
        researcher().endHouseholdMember({
          applicationId: a,
          memberId: foreignHead.id,
          effectiveTo: riyadhDay(),
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    // الإنهاء: لا يسبق البداية، ومرة واحدة.
    expect(
      await failure(
        researcher().endHouseholdMember({
          applicationId: a,
          memberId: child.memberId,
          effectiveTo: riyadhDay(-1),
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
    const ended = await researcher().endHouseholdMember({
      applicationId: a,
      memberId: child.memberId,
      effectiveTo: riyadhDay(),
      idempotencyKey: key(),
    });
    expect(ended).toEqual({ memberId: child.memberId, dataRevision: 5 });
    expect(
      await failure(
        researcher().endHouseholdMember({
          applicationId: a,
          memberId: child.memberId,
          effectiveTo: riyadhDay(1),
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      (await membersOf(householdId)).find(row => row.id === child.memberId)?.effectiveTo
    ).toBeInstanceOf(Date);
    // بلا أسرة لا فرد.
    const unlinked = await studiedApp(NID.fifth);
    expect(await failure(member(unlinked, {}))).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("عودة الفرد إلى أسرته: بعد إنهائه بنهاية D يعود بصف جديد بداية بعد D، ولا يعود وهو ساري أو ببداية ≤ D؛ ونداءان متزامنان بالهوية نفسها من طلبين صف واحد", async () => {
    const a = await studiedApp(NID.head);
    const b = await studiedApp(NID.head);
    const { householdId } = await link(a);
    await link(b);
    const daughter = await member(a, {
      relation: "child",
      effectiveFrom: "2026-01-01",
      nationalId: NID.child,
    });
    await researcher().endHouseholdMember({
      applicationId: a,
      memberId: daughter.memberId,
      effectiveTo: "2026-03-01",
      idempotencyKey: key(),
    });
    expect(
      await failure(member(a, { effectiveFrom: "2026-03-01", nationalId: NID.child }))
    ).toMatchObject({
      code: "BAD_REQUEST",
      message: "هذا الفرد مسجّل في الأسرة نفسها بعضوية سارية.",
    });
    const back = await member(a, { effectiveFrom: "2026-03-02", nationalId: NID.child });
    expect(back.memberId).not.toBe(daughter.memberId);
    const rows = (await membersOf(householdId)).filter(
      row => row.nationalIdHash === hash(NID.child)
    );
    expect(rows.map(row => [row.id, row.effectiveTo === null])).toEqual([
      [daughter.memberId, false],
      [back.memberId, true],
    ]);
    expect(
      await failure(member(a, { effectiveFrom: "2026-05-01", nationalId: NID.child }))
    ).toMatchObject({ code: "BAD_REQUEST" });

    const outcomes = await Promise.allSettled([
      member(a, { nationalId: NID.fifth }),
      member(b, { nationalId: NID.fifth }),
    ]);
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      (
        (outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult)
          .reason as { code?: string }
      ).code
    ).toBe("BAD_REQUEST");
    expect(
      (await membersOf(householdId)).filter(row => row.nationalIdHash === hash(NID.fifth))
    ).toHaveLength(1);
  });

  it("health-scoring: فردان معاق ومزمن يجعلان الصحة «إعاقة» ونقاطها 10 لا 15، وفرد سليم لا يُخفض حقيقة «إعاقة»، واللقطة مع التقييم", async () => {
    const a = await studiedApp(NID.head, { healthStatus: "healthy" });
    const { householdId } = await link(a);
    const disabled = await member(a, { relation: "child", healthCondition: "disabled" });
    await member(a, {
      relation: "spouse",
      isDependent: false,
      isChild: false,
      healthCondition: "chronic",
    });
    const applied = await researcher().applyPolicyFacts({
      applicationId: a,
      note: "قراءة السياسة بأفراد الأسرة",
    });
    const health = applied.evaluation.factors.find(factor => factor.factorId === "health")!;
    expect(health).toMatchObject({ value: "disability", score: 10 });
    const [evaluation] = await t.db
      .select()
      .from(applicationEvaluations)
      .where(eq(applicationEvaluations.applicationId, a))
      .orderBy(asc(applicationEvaluations.id));
    const [snapshot] = await t.db
      .select()
      .from(applicationHouseholdSnapshots)
      .where(eq(applicationHouseholdSnapshots.evaluationId, evaluation.id));
    expect(snapshot).toMatchObject({
      applicationId: a,
      householdId,
      membersCount: 3,
      dependentsCount: 1,
      childrenCount: 1,
      healthTopMemberId: disabled.memberId,
    });

    const b = await studiedApp(NID.other, { healthStatus: "disability" });
    await link(b);
    await member(b, { relation: "child", healthCondition: "healthy" });
    const kept = await researcher().applyPolicyFacts({
      applicationId: b,
      note: "قراءة السياسة بفرد سليم",
    });
    expect(kept.evaluation.factors.find(factor => factor.factorId === "health")).toMatchObject({
      value: "disability",
      score: 10,
    });
  });

  it("البنود: إدراج وتعديل بزيادة dataRevision، وIDOR itemId، والإزالة بلا محو ومرة واحدة، والمزال لا يُعدَّل، والحد MAX_ITEMS_PER_APPLICATION", async () => {
    const a = await studiedApp(NID.head);
    const other = await studiedApp(NID.other);
    const created = await researcher().upsertItem({
      applicationId: a,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      estimatedAmount: 16400,
      quotedAmount: 11900,
      idempotencyKey: key(),
    });
    expect(created).toEqual({ itemId: expect.any(Number), dataRevision: 1 });
    const edited = await researcher().upsertItem({
      applicationId: a,
      itemId: created.itemId,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      estimatedAmount: 16400,
      quotedAmount: 11700,
      idempotencyKey: key(),
    });
    expect(edited).toEqual({ itemId: created.itemId, dataRevision: 2 });
    const debt = await researcher().upsertItem({
      applicationId: a,
      itemType: "debt",
      description: "دين متعثر للمؤجر",
      counterpartyName: "مؤسسة الأمل",
      debtOriginalAmount: 33600,
      debtBalance: 33600,
      debtSettlementAmount: 24300,
      debtStartDate: "2024-01-15",
      idempotencyKey: key(),
    });
    const otherItem = await researcher().upsertItem({
      applicationId: other,
      itemType: "furniture",
      description: "أثاث غرفة النوم",
      estimatedAmount: 3000,
      idempotencyKey: key(),
    });
    expect(
      await failure(
        researcher().upsertItem({
          applicationId: a,
          itemId: otherItem.itemId,
          itemType: "furniture",
          description: "محاولة تعديل بند طلب آخر",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await failure(
        researcher().removeItem({
          applicationId: a,
          itemId: otherItem.itemId,
          reasonAr: "إزالة بند طلب آخر",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    const view = await researcher().items({ applicationId: a });
    expect(view.removed).toEqual([]);
    expect(
      view.items.map(item => [
        item.id,
        item.itemType,
        item.estimatedAmount,
        item.quotedAmount,
        item.decision,
      ])
    ).toEqual([
      [created.itemId, "renovation", "16400.00", "11700.00", "pending"],
      [debt.itemId, "debt", null, null, "pending"],
    ]);
    expect(view.items[1]).toMatchObject({
      debtSettlementAmount: "24300.00",
      debtStartDate: "2024-01-15",
      counterpartyName: "مؤسسة الأمل",
      approvedAmount: null,
    });
    for (const event of await eventsOf(a, "item_upserted"))
      expect(event.message).not.toMatch(/[A-Za-z]/);

    const removed = await researcher().removeItem({
      applicationId: a,
      itemId: created.itemId,
      reasonAr: "أُدرج البند خطأً في الطلب",
      idempotencyKey: key(),
    });
    expect(removed).toEqual({ itemId: created.itemId, dataRevision: 4 });
    expect(
      await failure(
        researcher().removeItem({
          applicationId: a,
          itemId: created.itemId,
          reasonAr: "إزالة ثانية للبند",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      await failure(
        researcher().upsertItem({
          applicationId: a,
          itemId: created.itemId,
          itemType: "renovation",
          description: "تعديل بند مزال",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
    const after = await researcher().items({ applicationId: a });
    expect(after.items.map(item => item.id)).toEqual([debt.itemId]);
    expect(after.removed).toMatchObject([
      {
        id: created.itemId,
        removedReason: "أُدرج البند خطأً في الطلب",
        removedByUserId: seed.users.researcher,
      },
    ]);
    expect(
      await t.db.select().from(applicationItems).where(eq(applicationItems.id, created.itemId))
    ).toHaveLength(1);

    const crowded = await studiedApp(NID.fifth);
    await t.db.insert(applicationItems).values(
      Array.from({ length: MAX_ITEMS_PER_APPLICATION }, (_, index) => ({
        applicationId: crowded,
        itemType: "other" as const,
        description: `بند ${index + 1}`,
        createdByUserId: seed.users.researcher,
      }))
    );
    expect(
      await failure(
        researcher().upsertItem({
          applicationId: crowded,
          itemType: "other",
          description: "بند زائد عن الحد",
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("الإسقاط privacy-and-retention: عضو اللجنة والمتقدم لا يقرآن الأسرة ولا البنود ولا المطالبات، ولا يكتبان؛ والباحث الثاني يقرأ", async () => {
    const a = await studiedApp(NID.head);
    await link(a);
    for (const [userId, roles] of [
      [seed.users.committee_member, ["committee_member"]],
      [seed.users.committee_chair, ["committee_chair"]],
      [seed.users.applicant, ["applicant"]],
    ] as Array<[number, Role[]]>) {
      const casework = caller(userId, roles).casework;
      for (const read of [casework.household, casework.items, casework.claims])
        expect(await failure(read({ applicationId: a }))).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await failure(casework.linkHousehold({ applicationId: a, idempotencyKey: key() } as never))
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await researcher2().household({ applicationId: a })).householdId).toBe(
      (await appRow(a)).householdId
    );
    // القراءة على طلب غير موجود NOT_FOUND.
    expect(await failure(researcher().household({ applicationId: 99_999_999 }))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  /** T12 ثم T13 ثم (إن طُلب) فتح جولة بحضور وإفصاح، كما في casework.referral. */
  async function deliberating(
    id: number,
    options: { openRound?: boolean; evaluationDaysAgo?: number } = {}
  ) {
    await researcher().applyPolicyFacts({ applicationId: id, note: "قراءة السياسة قبل الإحالة" });
    if (options.evaluationDaysAgo) {
      const [latest] = await t.db
        .select({ id: applicationEvaluations.id })
        .from(applicationEvaluations)
        .where(eq(applicationEvaluations.applicationId, id))
        .orderBy(asc(applicationEvaluations.id));
      await t.db
        .update(applicationEvaluations)
        .set({ createdAt: new Date(Date.now() - options.evaluationDaysAgo * DAY) })
        .where(eq(applicationEvaluations.id, latest.id));
    }
    const referred = await researcher().referToCommittee({
      applicationId: id,
      recommendationText: RECOMMENDATION,
      idempotencyKey: key(),
    } as never);
    if (!options.openRound) return { packageId: referred.packageId as number, roundId: null };
    const committeeId = (
      await t.db.select({ id: committees.id }).from(committees).where(eq(committees.code, "main"))
    )[0].id;
    const since = new Date(Date.now() - 60_000);
    const existing = await t.db
      .select()
      .from(committeeMemberships)
      .where(eq(committeeMemberships.committeeId, committeeId));
    if (!existing.length)
      await t.db.insert(committeeMemberships).values(
        [
          [seed.users.committee_chair, "chair"],
          [seed.users.committee_member, "member"],
        ].map(([userId, memberRole]) => ({
          committeeId,
          userId: userId as number,
          memberRole: memberRole as "chair" | "member",
          effectiveFrom: since,
          grantedByUserId: seed.users.approval_authority,
          grantedAt: since,
          activeKey: `${committeeId}:${userId}`,
        }))
      );
    const chair = caller(seed.users.committee_chair, ["committee_chair"]) as unknown as Record<
      string,
      Record<string, (input: unknown) => Promise<any>>
    >;
    const opened = await chair.committee.openRound({
      applicationId: id,
      packageId: referred.packageId,
      idempotencyKey: key(),
    });
    return { packageId: referred.packageId as number, roundId: opened.roundId as number };
  }
  const invalidationReasons = async (id: number) =>
    (await eventsOf(id, "package_invalidated")).map(
      event => (event.metadata as { reasons?: string[] }).reasons ?? []
    );

  it("تعديل مبلغ بند أثناء جولة مفتوحة يجري T18 بسبب items والجولة ملغاة؛ والبند المزال خارج الحزمة المجمّدة", async () => {
    const a = await studiedApp(NID.head);
    await link(a);
    const kept = await researcher().upsertItem({
      applicationId: a,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      quotedAmount: 11900,
      idempotencyKey: key(),
    });
    const gone = await researcher().upsertItem({
      applicationId: a,
      itemType: "appliance",
      description: "ثلاجة",
      quotedAmount: 2500,
      idempotencyKey: key(),
    });
    await researcher().removeItem({
      applicationId: a,
      itemId: gone.itemId,
      reasonAr: "اشتراها المتقدم بنفسه",
      idempotencyKey: key(),
    });
    const { packageId, roundId } = await deliberating(a, { openRound: true });
    const [pkg] = await t.db
      .select()
      .from(deliberationPackages)
      .where(eq(deliberationPackages.id, packageId));
    expect((pkg.itemsSummary as Array<{ id: number }>).map(item => item.id)).toEqual([kept.itemId]);
    expect(pkg.householdSummary).toEqual({ membersCount: 1, dependentsCount: 0, childrenCount: 0 });
    await researcher().upsertItem({
      applicationId: a,
      itemId: kept.itemId,
      itemType: "renovation",
      description: "ترميم دورة المياه",
      quotedAmount: 15750,
      idempotencyKey: key(),
    });
    expect(await appRow(a)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect(
      (await t.db.select().from(deliberationRounds).where(eq(deliberationRounds.id, roundId!)))[0]
        .status
    ).toBe("voided");
    expect((await invalidationReasons(a)).flat()).toContain("items");
  });

  it("فرد يُضاف ببداية بعد يوم تقييم الحزمة، أو يُنهى بنهاية بين يوم التقييم وأمس، يجري T18 بسبب household", async () => {
    const added = await studiedApp(NID.head);
    await link(added);
    await deliberating(added, { evaluationDaysAgo: 5 });
    await member(added, { relation: "child", effectiveFrom: riyadhDay(-2) });
    expect(await appRow(added)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect((await invalidationReasons(added)).flat()).toContain("household");

    const ended = await studiedApp(NID.other);
    await link(ended);
    const old = await member(ended, { relation: "child", effectiveFrom: riyadhDay(-10) });
    await deliberating(ended, { evaluationDaysAgo: 5 });
    await researcher().endHouseholdMember({
      applicationId: ended,
      memberId: old.memberId,
      effectiveTo: riyadhDay(-2),
      idempotencyKey: key(),
    });
    expect(await appRow(ended)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect((await invalidationReasons(ended)).flat()).toContain("household");
  });

  it("الأسرة مشتركة؛ فرد يُضاف أو يُنهى عبر طلب آخر للأسرة نفسها يقادم كل طلب مربوط بها ويجري T18 للطلب في جولة مفتوحة، ويتخطى النهائي، ويمنع طرف الطلب الآخر", async () => {
    const a = await studiedApp(NID.head);
    const b = await studiedApp(NID.head);
    const closed = await studiedApp(NID.head);
    const { householdId } = await link(a);
    await link(b);
    await link(closed);
    const { roundId } = await deliberating(a, { openRound: true, evaluationDaysAgo: 5 });
    await t.db
      .update(supportApplications)
      .set({ state: "approved", requestStatus: "decided" })
      .where(eq(supportApplications.id, closed));
    const before = {
      a: (await appRow(a)).dataRevision,
      closed: (await appRow(closed)).dataRevision,
    };

    const child = await member(b, {
      relation: "child",
      healthCondition: "disabled",
      effectiveFrom: riyadhDay(-2),
    });
    expect(await appRow(a)).toMatchObject({
      deliberationStatus: "needs_represent",
      dataRevision: before.a + 1,
    });
    expect(
      (await t.db.select().from(deliberationRounds).where(eq(deliberationRounds.id, roundId!)))[0]
        .status
    ).toBe("voided");
    expect((await invalidationReasons(a)).flat()).toContain("household");
    // الحدث على الطلب الآخر بالكاتب نفسه، وبلا حرف لاتيني في نصه، ومرجع الطلب المسمى وحده في metadata.
    const [peerEvent] = await eventsOf(a, "household_member_upserted");
    expect(peerEvent).toMatchObject({
      actorUserId: seed.users.researcher,
      metadata: expect.objectContaining({
        memberId: child.memberId,
        householdId,
        viaReferenceCode: (await appRow(b)).referenceCode,
      }),
    });
    expect(peerEvent.message).not.toMatch(/[A-Za-z]/);
    // الطلب النهائي لا يُقادم.
    expect((await appRow(closed)).dataRevision).toBe(before.closed);
    expect(await eventsOf(closed, "household_member_upserted")).toHaveLength(0);

    // الإنهاء عبر الطلب الآخر يقادم أيضًا.
    const revision = (await appRow(a)).dataRevision;
    await researcher().endHouseholdMember({
      applicationId: b,
      memberId: child.memberId,
      effectiveTo: riyadhDay(),
      idempotencyKey: key(),
    });
    expect((await appRow(a)).dataRevision).toBe(revision + 1);
    expect(await eventsOf(a, "household_member_ended")).toHaveLength(1);

    // القاعدة 1: موظف هو صاحب طلب آخر في الأسرة لا يعدّل أفرادها عبر طلب غيره، ولا يُكتب شيء.
    const own = Number(
      (
        await t.db.insert(supportApplications).values({
          referenceCode: `HH-${randomUUID().slice(0, 8)}`,
          applicantUserId: seed.users.researcher2,
          supportTypeId: seed.supportTypeId,
          selectedPolicyVersionId: seed.policyVersionId,
          applicantData: { fullName: "موظف متقدم", nationalId: NID.head },
          requestStatus: "submitted",
          verificationStatus: "in_progress",
          state: "under_review",
          submittedAt: new Date(),
          versionPinnedAt: new Date(),
          versionReferenceDate: new Date(),
          versionSelectionRule: "submitted_at",
        })
      )[0].insertId
    );
    await link(own);
    const count = (await membersOf(householdId)).length;
    expect(
      await failure(
        researcher2().upsertHouseholdMember({
          applicationId: b,
          relation: "child",
          isDependent: true,
          isChild: true,
          healthCondition: "unknown",
          effectiveFrom: riyadhDay(),
          idempotencyKey: key(),
        } as never)
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["party_conflict"] });
    expect(await membersOf(householdId)).toHaveLength(count);
  });

  it("(القاعدة 7): عضو غير متنحٍّ في جولة مفتوحة على طلب في الأسرة لا يضيف فردًا ولا ينهيه عبر طلب آخر للأسرة نفسها، ولا يُكتب شيء", async () => {
    const a = await studiedApp(NID.head);
    const b = await studiedApp(NID.head);
    const { householdId } = await link(a);
    await link(b);
    const child = await member(a, { relation: "child", effectiveFrom: riyadhDay(-10) });
    // الباحث الثاني عضو في اللجنة، فيدخل لقطة جولة A غير متنحٍّ (لم يدرس A ولا هو طرف فيه).
    const committeeId = (
      await t.db.select({ id: committees.id }).from(committees).where(eq(committees.code, "main"))
    )[0].id;
    const since = new Date(Date.now() - 60_000);
    await t.db.insert(committeeMemberships).values(
      (
        [
          [seed.users.committee_chair, "chair"],
          [seed.users.committee_member, "member"],
          [seed.users.researcher2, "member"],
        ] as Array<[number, "chair" | "member"]>
      ).map(([userId, memberRole]) => ({
        committeeId,
        userId,
        memberRole,
        effectiveFrom: since,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: since,
        activeKey: `${committeeId}:${userId}`,
      }))
    );
    const { roundId } = await deliberating(a, { openRound: true });
    const before = {
      a: await appRow(a),
      b: await appRow(b),
      members: await membersOf(householdId),
    };
    expect(before.a.deliberationStatus).not.toBe("needs_represent");

    expect(
      await failure(
        researcher2().upsertHouseholdMember({
          applicationId: b,
          relation: "child",
          isDependent: true,
          isChild: true,
          healthCondition: "disabled",
          effectiveFrom: riyadhDay(),
          idempotencyKey: key(),
        } as never)
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["recused"] });
    expect(
      await failure(
        researcher2().endHouseholdMember({
          applicationId: b,
          memberId: child.memberId,
          effectiveTo: riyadhDay(),
          idempotencyKey: key(),
        })
      )
    ).toMatchObject({ code: "FORBIDDEN", stops: ["recused"] });
    expect(await membersOf(householdId)).toEqual(before.members);
    expect(await appRow(a)).toMatchObject({
      dataRevision: before.a.dataRevision,
      deliberationStatus: before.a.deliberationStatus,
    });
    expect((await appRow(b)).dataRevision).toBe(before.b.dataRevision);
    expect(
      (await t.db.select().from(deliberationRounds).where(eq(deliberationRounds.id, roundId!)))[0]
        .status
    ).toBe("open");
    for (const id of [a, b])
      for (const eventType of ["household_member_upserted", "household_member_ended"])
        expect(
          (await eventsOf(id, eventType)).filter(
            event => event.actorUserId === seed.users.researcher2
          )
        ).toHaveLength(0);
  });
});
