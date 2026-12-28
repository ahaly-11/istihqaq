/**
 * applications.priorAnswers (قراءة فقط) وتسجيل مصدر كل إجابة answerProvenance على MySQL حقيقية.
 * النطاق: «ذاتي» = طلباتي التي لم يدخلها غيري؛ و«نيابة» = ما أدخلتُه أنا بالنيابة عن هذا المستفيد وحده. المصدر applicantData للمقدَّم فقط، لا application_facts.
 * فشل مغلق: بطاقة NULL أو غير مصرَّحة بـ prefillable:true وsensitivity:'normal' لا تُعبّأ، والمنتهية بـ validityDays تُهمل.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { applicationFacts, fieldDefinitions, supportApplications } from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { COMPLETE_DATA, actors, callerFor, key, pdf } from "./applicationFlow.contexts.support";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const field = (
  id: string,
  label: string,
  answerType: string,
  extra: Record<string, unknown> = {}
) => ({ id, dictionaryKey: id, label, stage: "applicant", required: false, answerType, ...extra });
const SCHEMA = {
  traceabilityVersion: 1,
  requiredDocuments: ["identity"],
  fields: [
    field("fullName", "الاسم", "text", { required: true }),
    field("monthlyIncome", "إجمالي الدخل الشهري", "money", { required: true }),
    field("dependents", "عدد المعالين", "integer", { required: true }),
    field("age", "عمر المتقدم", "integer", { required: true }),
    field("housingOwnership", "ملكية السكن", "single_choice", {
      required: true,
      options: [
        { id: "rent", labelAr: "إيجار" },
        { id: "owned", labelAr: "ملك" },
      ],
    }),
    {
      ...field("healthStatus", "الحالة الصحية", "single_choice", {
        options: [{ id: "healthy", labelAr: "سليم" }],
      }),
      stage: "review",
    },
  ],
};
const NORMAL = { sensitivity: "normal", prefillable: true } as const;
const CARDS: Record<
  string,
  { subject: "person" | "household" | "application" | "item"; card: Record<string, unknown> | null }
> = {
  fullName: { subject: "person", card: { ...NORMAL, validityDays: 365 } },
  age: { subject: "person", card: { ...NORMAL, validityDays: 30 } },
  dependents: { subject: "household", card: NORMAL },
  monthlyIncome: { subject: "household", card: null },
  housingOwnership: { subject: "household", card: { sensitivity: "normal", prefillable: false } },
};
const PHONE_P = "0551230102";
const PHONE_Q = "0551230103";
const DATA = { ...COMPLETE_DATA, fullName: "الاسم الأول", age: 40, dependents: 3 };

describeWithMysql("الإجابات السابقة ومصدر الإجابة", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    await t.raw.query("UPDATE criteria_policy_versions SET fieldSchema = ? WHERE id = ?", [
      JSON.stringify(SCHEMA),
      seed.policyVersionId,
    ]);
    for (const [fieldKey, def] of Object.entries(CARDS)) {
      await t.db.insert(fieldDefinitions).values({
        key: fieldKey,
        name: fieldKey,
        description: fieldKey,
        kind: "numeric_band",
        subject: def.subject,
        card: def.card,
      });
    }
  });

  const selfSubmit = (data: Record<string, unknown> = DATA, extra: Record<string, unknown> = {}) =>
    as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: data,
      documents: [pdf("identity")],
      idempotencyKey: key(),
      ...extra,
    } as never);
  const proxySubmit = (
    phone: string,
    data: Record<string, unknown> = DATA,
    extra: Record<string, unknown> = {},
    caller = as.proxy
  ) =>
    caller.submitOnBehalf({
      beneficiaryPhone: phone,
      beneficiaryName: "مستفيد اختبار",
      capacity: "relative",
      supportTypeId: seed.supportTypeId,
      applicantData: data,
      documents: [pdf("identity"), pdf("proxy_authorization")],
      idempotencyKey: key(),
      ...extra,
    } as never);
  const row = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const ids = (rows: Array<{ fieldId: string }>) => rows.map(item => item.fieldId).sort();
  const bothRoles = (userId: number) => callerFor(userId, ["applicant", "proxy_applicant"]);

  it("المتقدم يرى إجاباته المقدَّمة السابقة المسموحة بطاقتها وحدها، بمصدرها وتاريخها واسم البرنامج", async () => {
    const first = await selfSubmit();
    const rows = await as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId });
    expect(ids(rows)).toEqual(["age", "dependents", "fullName"]);
    expect(rows.find(item => item.fieldId === "fullName")).toMatchObject({
      value: "الاسم الأول",
      sourceApplicationId: first.applicationId,
      programName: expect.any(String),
    });
    expect(rows[0]!.answeredAt).toBeInstanceOf(Date);
    expect(await as.otherApplicant.priorAnswers({ supportTypeId: seed.supportTypeId })).toEqual([]);
  });

  it("بطاقة NULL أو sensitivity غير normal أو prefillable غير true لا تُعبّأ مسبقًا (فشل مغلق)", async () => {
    await selfSubmit();
    await t.db
      .update(fieldDefinitions)
      .set({ card: { sensitivity: "personal", prefillable: true } })
      .where(eq(fieldDefinitions.key, "fullName"));
    await t.db
      .update(fieldDefinitions)
      .set({ card: { sensitivity: "normal" } })
      .where(eq(fieldDefinitions.key, "age"));
    const rows = await as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId });
    expect(ids(rows)).toEqual(["dependents"]);
  });

  it("القيمة الأقدم من validityDays تُهمل", async () => {
    const first = await selfSubmit();
    await t.raw.query(
      "UPDATE support_applications SET submittedAt = DATE_SUB(NOW(), INTERVAL 100 DAY) WHERE id = ?",
      [first.applicationId]
    );
    expect(ids(await as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId }))).toEqual([
      "dependents",
      "fullName",
    ]);
  });

  it("المسودة لا تُعاد، وإقرار موظف (application_facts) أو verifiedData لا يُعاد قط", async () => {
    await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: { fullName: "مسودة" },
      idempotencyKey: key(),
    });
    expect(await as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId })).toEqual([]);
    const first = await selfSubmit();
    await t.db.insert(applicationFacts).values({
      applicationId: first.applicationId,
      fieldKey: "fullName",
      fieldLabel: "الاسم",
      valueKind: "verified",
      value: "اسم أدخله الموظف",
      evidenceState: "verified",
      recordedByUserId: seed.users.researcher,
    });
    await t.db
      .update(supportApplications)
      .set({ verifiedData: { fullName: "اسم موثق" } })
      .where(eq(supportApplications.id, first.applicationId));
    const rows = await as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId });
    expect(rows.find(item => item.fieldId === "fullName")?.value).toBe("الاسم الأول");
    expect(JSON.stringify(rows)).not.toContain("اسم أدخله الموظف");
    expect(JSON.stringify(rows)).not.toContain("اسم موثق");
  });

  it("النطاق الذاتي يستثني ما أدخله مدخل بالنيابة؛ والمدخل X الذي قدّم لـ Y لا يحصل على إجابات Y في طلبه الخاص", async () => {
    await proxySubmit(PHONE_P);
    const filed = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.supportTypeId, seed.supportTypeId));
    const beneficiary = callerFor(filed[0]!.applicantUserId, ["applicant"]);
    expect(await beneficiary.priorAnswers({ supportTypeId: seed.supportTypeId })).toEqual([]);
    expect(
      await bothRoles(seed.users.proxy_applicant).priorAnswers({
        supportTypeId: seed.supportTypeId,
      })
    ).toEqual([]);
  });

  it("المدخل بالنيابة يرى ما أدخله هو لهذا المستفيد وحده؛ المدخل A لا يرى سجل الجوال P المقدَّم ذاتيًا ولا ما أدخله مدخل آخر", async () => {
    await proxySubmit(PHONE_P);
    const created = await t.db
      .select()
      .from(supportApplications)
      .where(eq(supportApplications.submittedByUserId, seed.users.proxy_applicant));
    const pUser = created[0]!.applicantUserId;
    expect(
      ids(
        await as.proxy.priorAnswers({
          supportTypeId: seed.supportTypeId,
          beneficiaryPhone: PHONE_P,
        })
      )
    ).toEqual(["age", "dependents", "fullName"]);
    // سجل P الذاتي (submittedByUserId = NULL) لا يبلغه المدخل مهما كان أحدث.
    await t.db.insert(supportApplications).values({
      referenceCode: `SUP-SELF-${key().slice(0, 8)}`,
      applicantUserId: pUser,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "ذاتي لـ P" },
      requestStatus: "submitted",
      submittedAt: new Date(Date.now() + 60_000),
    });
    const again = await as.proxy.priorAnswers({
      supportTypeId: seed.supportTypeId,
      beneficiaryPhone: PHONE_P,
    });
    expect(again.find(item => item.fieldId === "fullName")?.value).toBe("الاسم الأول");
    // مدخل آخر لا يرى شيئًا لهذا الرقم، ورقم لا حساب له يعيد قائمة فارغة.
    const other = callerFor(seed.users.researcher, ["proxy_applicant"]);
    expect(
      await other.priorAnswers({ supportTypeId: seed.supportTypeId, beneficiaryPhone: PHONE_P })
    ).toEqual([]);
    expect(
      await as.proxy.priorAnswers({ supportTypeId: seed.supportTypeId, beneficiaryPhone: PHONE_Q })
    ).toEqual([]);
  });

  it("المتقدم بلا صلاحية النيابة لا يمرر beneficiaryPhone، والمدخل بالنيابة وحده لا يقرأ نطاقه الذاتي", async () => {
    await expect(
      as.applicant.priorAnswers({ supportTypeId: seed.supportTypeId, beneficiaryPhone: PHONE_P })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as.proxy.priorAnswers({ supportTypeId: seed.supportTypeId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("answerProvenance: typed للذاتي، وproxy_typed يشتقه الخادم من submittedByUserId ولا يثق بالعميل", async () => {
    const mine = await selfSubmit();
    expect((await row(mine.applicationId)).answerProvenance).toEqual({
      fullName: "typed",
      monthlyIncome: "typed",
      dependents: "typed",
      age: "typed",
      housingOwnership: "typed",
    });
    // العميل يرسل ادعاءات فارغة ولا يستطيع فرض «typed» ولا «proxy_typed» (لا حقل لذلك في المدخل).
    const filed = await proxySubmit(PHONE_P, DATA, {
      prefillClaims: [],
      answerProvenance: { fullName: "typed" },
    });
    const provenance = (await row(filed.applicationId)).answerProvenance as Record<string, string>;
    expect(Object.values(provenance).every(value => value === "proxy_typed")).toBe(true);
    expect(Object.keys(provenance).sort()).toEqual([
      "age",
      "dependents",
      "fullName",
      "housingOwnership",
      "monthlyIncome",
    ]);
  });

  it("إدّعاء التعبئة المسبقة: القيمة المطابقة prefilled_confirmed والمعدَّلة prefilled_changed", async () => {
    const first = await selfSubmit();
    const claims = [
      { fieldId: "fullName", sourceApplicationId: first.applicationId },
      { fieldId: "age", sourceApplicationId: first.applicationId },
    ];
    const second = await selfSubmit({ ...DATA, age: 41 }, { prefillClaims: claims });
    expect((await row(second.applicationId)).answerProvenance).toMatchObject({
      fullName: "prefilled_confirmed",
      age: "prefilled_changed",
      dependents: "typed",
    });
  });

  it("رقم طلب مصدر مزوَّر أو يخص شخصًا آخر أو خارج نطاق المدخل أو لحقل غير مسموح يُرفض، ولا يُنشأ طلب", async () => {
    const mine = await selfSubmit();
    const before = (await t.db.select().from(supportApplications)).length;
    const forged = (claim: unknown) =>
      as.otherApplicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
        prefillClaims: [claim],
      } as never);
    await expect(
      forged({ fieldId: "fullName", sourceApplicationId: mine.applicationId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      forged({ fieldId: "fullName", sourceApplicationId: 999999 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
        prefillClaims: [{ fieldId: "monthlyIncome", sourceApplicationId: mine.applicationId }],
      } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // المدخل بالنيابة لا يحتج بطلب ذاتي للمستفيد (خارج نطاق النيابة).
    const first = await proxySubmit(PHONE_P);
    const pUser = (await row(first.applicationId)).applicantUserId;
    const pSelf = await t.db.insert(supportApplications).values({
      referenceCode: `SUP-SELF-${key().slice(0, 8)}`,
      applicantUserId: pUser,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: DATA,
      requestStatus: "submitted",
      submittedAt: new Date(),
    });
    const total = (await t.db.select().from(supportApplications)).length;
    await expect(
      proxySubmit(PHONE_P, DATA, {
        prefillClaims: [{ fieldId: "fullName", sourceApplicationId: Number(pSelf[0].insertId) }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(before).toBe(1);
    expect((await t.db.select().from(supportApplications)).length).toBe(total);
  });

  it("الادعاء الصحيح للمدخل بالنيابة يعطي prefilled_confirmed/changed، وغير المدّعى proxy_typed", async () => {
    const first = await proxySubmit(PHONE_P);
    const second = await proxySubmit(
      PHONE_P,
      { ...DATA, dependents: 5 },
      {
        prefillClaims: [
          { fieldId: "fullName", sourceApplicationId: first.applicationId },
          { fieldId: "dependents", sourceApplicationId: first.applicationId },
        ],
      }
    );
    expect((await row(second.applicationId)).answerProvenance).toMatchObject({
      fullName: "prefilled_confirmed",
      dependents: "prefilled_changed",
      age: "proxy_typed",
    });
  });

  it("submitDraft يسجل المصدر أيضًا", async () => {
    const first = await selfSubmit();
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: DATA,
      idempotencyKey: key(),
    });
    const done = await as.applicant.submitDraft({
      applicationId: draft.applicationId,
      documents: [pdf("identity")],
      prefillClaims: [{ fieldId: "fullName", sourceApplicationId: first.applicationId }],
      idempotencyKey: key(),
    } as never);
    expect((await row(done.applicationId)).answerProvenance).toMatchObject({
      fullName: "prefilled_confirmed",
      age: "typed",
    });
  });
});
