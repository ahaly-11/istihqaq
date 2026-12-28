/**
 * التقديم بالنيابة ونطاق القراءة والإسقاط وفصل الواجبات في موجّه الطلبات. حراس الصلاحيات تبقى بلا قاعدة (تتوقف البوابة قبلها)،
 * وكل ما يكتب أو يقرأ صفوفًا يعمل على MySQL حقيقية عبر المنفّذ.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  applicationDocuments,
  applicationEvaluations,
  applicationEvents,
  supportApplications,
  userNotifications,
  users,
} from "../../drizzle/schema";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { ROLES, type Role } from "@shared/permissions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { drizzleAuthStore } from "../auth/store";
import {
  APPLICATION_ACCESS_DENIED_MESSAGE,
  PARTY_UPLOAD_REDIRECT_MESSAGE,
  PROXY_BENEFICIARY_REFUSED_MESSAGE,
} from "./applications";
import {
  COMPLETE_DATA,
  STUDY_NOTE,
  actors,
  callerFor,
  key,
  pdf,
} from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
/** مفتاح إيقاف القاعدة لاختبارات البوابة: getDb يعيد null فيصل المسموح له إلى «قاعدة البيانات غير متاحة». */
const dbSwitch = vi.hoisted(() => ({ unavailable: false, calls: 0 }));
vi.mock("../db", async importOriginal => {
  const actual = await importOriginal<typeof import("../db")>();
  return {
    ...actual,
    getDb: vi.fn(async () => {
      dbSwitch.calls += 1;
      return dbSwitch.unavailable ? null : actual.getDb();
    }),
  };
});
vi.setConfig({ testTimeout: 60_000 });

const caller = (role: Role | readonly Role[], id = 8) =>
  callerFor(id, Array.isArray(role) ? role : [role as Role]);
const onBehalfInput = (phone: string) => ({
  beneficiaryPhone: phone,
  beneficiaryName: "مستفيد اختبار",
  capacity: "relative" as const,
  supportTypeId: 1,
  applicantData: COMPLETE_DATA,
  documents: [pdf("identity"), pdf("proxy_authorization")],
});

describe("مصفوفة الصلاحيات: كل دور مقابل كل إجراء قائم في موجه الطلبات (حارس بلا قاعدة)", () => {
  beforeEach(() => {
    dbSwitch.unavailable = true;
    dbSwitch.calls = 0;
    storage.storagePut.mockClear();
  });
  const upload = { applicationId: 31, ...pdf("identity", "id.pdf") };
  // بلا voteSnapshot حر، والسبب للمتقدم ومفتاح منع التكرار إلزاميان.
  const fixedKey = "00000000-0000-4000-8000-000000000031";
  const decideInput = {
    applicationId: 31,
    result: "approved" as const,
    decisionReason: "قرار اختبار الصلاحية.",
    applicantReasonAr: APPROVAL_REASON,
    idempotencyKey: fixedKey,
  };
  const procedures: Array<{
    name: string;
    allowed: Role[];
    run: (c: ReturnType<typeof caller>) => Promise<unknown>;
  }> = [
    { name: "mine", allowed: ["applicant"], run: c => c.mine() },
    {
      name: "submit",
      allowed: ["applicant"],
      run: c =>
        c.submit({ supportTypeId: 1, applicantData: COMPLETE_DATA, documents: [pdf("identity")] }),
    },
    {
      name: "submitOnBehalf",
      allowed: ["proxy_applicant"],
      run: c => c.submitOnBehalf(onBehalfInput("0551234567")),
    },
    { name: "submittedByMe", allowed: ["proxy_applicant"], run: c => c.submittedByMe() },
    {
      name: "uploadDocument",
      allowed: ["applicant", "proxy_applicant", "researcher"],
      run: c => c.uploadDocument(upload),
    },
    {
      name: "reviewQueue",
      allowed: [
        "researcher",
        "committee_member",
        "committee_chair",
        "approval_authority",
        "auditor",
      ],
      run: c => c.reviewQueue(),
    },
    {
      name: "details",
      allowed: [
        "applicant",
        "proxy_applicant",
        "researcher",
        "committee_member",
        "committee_chair",
        "approval_authority",
        "auditor",
      ],
      run: c => c.details({ applicationId: 31 }),
    },
    {
      name: "verify",
      allowed: ["researcher"],
      run: c =>
        c.verify({
          applicationId: 31,
          verifiedData: COMPLETE_DATA,
          note: "تحقق اختبار الصلاحية.",
          documentChecks: [],
        }),
    },
    { name: "decide", allowed: ["committee_chair"], run: c => c.decide(decideInput) },
    {
      name: "reopenDecision",
      allowed: ["approval_authority"],
      run: c =>
        c.reopenDecision({
          applicationId: 31,
          reason: "سبب موثق يتجاوز الحد الأدنى لإعادة فتح القرار النهائي.",
          idempotencyKey: fixedKey,
        }),
    },
  ];
  const cases = procedures.flatMap(procedure =>
    ROLES.map(role => ({ ...procedure, role, isAllowed: procedure.allowed.includes(role) }))
  );

  it.each(cases)("$name × $role (مسموح: $isAllowed)", async ({ run, role, isAllowed }) => {
    const error = await run(caller(role)).then(
      () => null,
      (failure: unknown) => failure as { code?: string; message?: string }
    );
    if (isAllowed) {
      // يتجاوز بوابة الصلاحية ويصل إلى قاعدة البيانات (غير المتاحة في هذا الاختبار).
      expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } else {
      expect(error).toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
      expect(dbSwitch.calls).toBe(0);
    }
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  it("مدير النظام لا يطلع على أي بيانات طلب (privacy-and-retention) حتى لو حمل مع ذلك دور مسؤول السياسة", async () => {
    for (const run of [
      (c: ReturnType<typeof caller>) => c.reviewQueue(),
      (c: ReturnType<typeof caller>) => c.details({ applicationId: 31 }),
    ]) {
      await expect(run(caller(["system_admin", "policy_officer"]))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(dbSwitch.calls).toBe(0);
  });

  it("يرفض التقديم بالنيابة بلا مستند إثبات الصفة، وصفة «أخرى» بلا شرح، ورقمًا غير سعودي، قبل أي قراءة أو رفع", async () => {
    const proxy = caller("proxy_applicant");
    await expect(
      proxy.submitOnBehalf({ ...onBehalfInput("0551234567"), documents: [pdf("identity")] })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مستند إثبات الصفة"),
    });
    await expect(
      proxy.submitOnBehalf({ ...onBehalfInput("0551234567"), capacity: "other" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("اشرح صفتك") });
    await expect(proxy.submitOnBehalf(onBehalfInput("12345"))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("رقم جوال سعودي"),
    });
    expect(dbSwitch.calls).toBe(0);
    expect(storage.storagePut).not.toHaveBeenCalled();
  });
});

describeWithMysql("التقديم بالنيابة ونطاق القراءة وفصل الواجبات على MySQL حقيقية", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  let phoneTag = 0;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const decideOn = (
    c: ReturnType<typeof callerFor>,
    applicationId: number,
    decisionReason: string
  ) =>
    c.decide({
      applicationId,
      result: "approved",
      decisionReason,
      applicantReasonAr: APPROVAL_REASON,
      idempotencyKey: key(),
    });
  beforeEach(async () => {
    dbSwitch.unavailable = false;
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    storage.storagePut.mockClear();
  });
  /** رقم جوال سعودي فريد لكل استدعاء (حسابات المستفيدين لا تتكرر بين الاختبارات). */
  const freshPhone = () =>
    `05${String(Date.now() % 1e8)
      .padStart(8, "0")
      .slice(0, 7)}${phoneTag++ % 10}`;
  const onBehalf = (phone: string, extra: Record<string, unknown> = {}) =>
    as.proxy.submitOnBehalf({
      ...onBehalfInput(phone),
      supportTypeId: seed.supportTypeId,
      idempotencyKey: key(),
      ...extra,
    });
  const appRow = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!;
  const submitOwn = async () =>
    (
      await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).applicationId;
  const verify = async (id: number, c = as.researcher) => {
    const documents = await t.db
      .select({ id: applicationDocuments.id })
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, id));
    return c.verify({
      applicationId: id,
      verifiedData: COMPLETE_DATA,
      note: STUDY_NOTE,
      documentChecks: documents.map(document => ({
        documentId: document.id,
        verificationState: "verified" as const,
      })),
    });
  };

  // ── التقديم بالنيابة ──

  it("ينشئ حساب المستفيد برقمه الموحد وينسب الطلب إليه ويحفظ المدخل وصفته، ويشعر المستفيد في المعاملة نفسها", async () => {
    const phone = freshPhone();
    const result = await onBehalf(phone, {
      capacity: "other",
      capacityNote: "  جار يرعى الأسرة  ",
    });
    expect(result).toMatchObject({ beneficiaryCreated: true, axes: { request: "submitted" } });
    const beneficiary = (
      await t.db
        .select()
        .from(users)
        .where(eq(users.phone, `+966${phone.slice(1)}`))
    )[0]!;
    expect(beneficiary).toMatchObject({ role: "applicant", name: "مستفيد اختبار" });
    const app = await appRow(result.applicationId);
    expect(app).toMatchObject({
      applicantUserId: beneficiary.id,
      submittedByUserId: seed.users.proxy_applicant,
      proxyCapacity: "other",
      proxyCapacityNote: "جار يرعى الأسرة",
      requestStatus: "submitted",
    });
    const documents = await t.db
      .select()
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, app.id));
    expect(documents.map(document => document.documentType).sort()).toEqual([
      "identity",
      "proxy_authorization",
    ]);
    expect(
      documents.every(document => document.uploadedByUserId === seed.users.proxy_applicant)
    ).toBe(true);
    expect(
      (
        await t.db
          .select()
          .from(applicationEvaluations)
          .where(eq(applicationEvaluations.applicationId, app.id))
      )[0]
    ).toMatchObject({ calculatedByUserId: seed.users.proxy_applicant, isPreliminary: 1 });
    const submitted = (
      await t.db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, app.id))
    ).find(event => event.eventType === "submitted")!;
    expect(submitted).toMatchObject({
      actorUserId: seed.users.proxy_applicant,
      metadata: expect.objectContaining({ onBehalf: 1, proxyCapacity: "other" }),
    });
    const notifications = await t.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.applicationId, app.id));
    expect(notifications.find(item => item.kind === "proxy_submitted_notice")).toMatchObject({
      recipientUserId: beneficiary.id,
      audience: "applicant",
    });
    expect(notifications.find(item => item.kind === "application_submitted")).toMatchObject({
      recipientUserId: seed.users.proxy_applicant,
    });
    expect(
      notifications.some(
        item => item.kind === "application_submitted" && item.recipientUserId === beneficiary.id
      )
    ).toBe(false);
  });

  it("ينسب الطلب إلى حساب المستفيد القائم دون إنشاء حساب جديد", async () => {
    const applicantPhone = (
      await t.db
        .select({ phone: users.phone })
        .from(users)
        .where(eq(users.id, seed.users.applicant))
    )[0].phone!;
    const result = await onBehalf(`0${applicantPhone.slice(4)}`);
    expect(result.beneficiaryCreated).toBe(false);
    expect(await appRow(result.applicationId)).toMatchObject({
      applicantUserId: seed.users.applicant,
      submittedByUserId: seed.users.proxy_applicant,
      proxyCapacity: "relative",
      proxyCapacityNote: null,
    });
  });

  it.each(["staff", "disabled"] as const)(
    "يرفض التقديم على رقم حساب %s برسالة موحدة ولا يرفع شيئًا",
    async kind => {
      const phone = freshPhone();
      const normalized = `+966${phone.slice(1)}`;
      if (kind === "staff")
        await t.raw.query("UPDATE users SET phone = ? WHERE id = ?", [
          normalized,
          seed.users.researcher,
        ]);
      else
        await t.raw.query("UPDATE users SET phone = ?, disabledAt = NOW() WHERE id = ?", [
          normalized,
          seed.users.otherApplicant,
        ]);
      await expect(onBehalf(phone)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: PROXY_BENEFICIARY_REFUSED_MESSAGE,
      });
      expect(storage.storagePut).not.toHaveBeenCalled();
      expect(await t.db.select().from(supportApplications)).toHaveLength(0);
    }
  );

  it("يرفض التقديم إذا غاب مستند يشترطه المعيار النشط حتى مع مستند الصفة، قبل البحث عن المستفيد", async () => {
    const lookup = vi.spyOn(drizzleAuthStore, "findUserByPhone");
    await expect(
      onBehalf(freshPhone(), { documents: [pdf("proxy_authorization")] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(lookup).not.toHaveBeenCalled();
    expect(storage.storagePut).not.toHaveBeenCalled();
    lookup.mockRestore();
  });

  it("يعرض لمدخل الطلب ما أدخله فقط بإسقاط المتقدم: لا بيانات التحقق ولا الباحث، والمستفيد باسمه وآخر أربعة أرقام فقط", async () => {
    const first = await onBehalf(freshPhone());
    const otherProxy = callerFor(seed.users.researcher2, ["proxy_applicant"]);
    await otherProxy.submitOnBehalf({
      ...onBehalfInput(freshPhone()),
      supportTypeId: seed.supportTypeId,
      idempotencyKey: key(),
    });
    await verify(first.applicationId);
    const rows = await as.proxy.submittedByMe();
    expect(rows.map(row => row.application.id)).toEqual([first.applicationId]);
    expect(rows[0].application).not.toHaveProperty("verifiedData");
    expect(rows[0].application).not.toHaveProperty("assignedCaseWorkerId");
    expect(rows[0].application).not.toHaveProperty("deliberationStatus");
    expect(rows[0]).toMatchObject({
      beneficiary: { name: "مستفيد اختبار", phoneLast4: expect.stringMatching(/^\d{4}$/) },
      applicantStatus: { code: "under_review" },
    });
    expect(JSON.stringify(rows)).not.toMatch(/\+9665\d{8}/);
  });

  // ── نطاق القراءة والإسقاط ──

  it("يرى مدخل الطلب بالنيابة تفاصيل ما أدخله بإسقاط المتقدم، ولا يرى ما لم يدخله", async () => {
    const { applicationId } = await onBehalf(freshPhone());
    await verify(applicationId);
    const view = await as.proxy.details({ applicationId });
    expect(view.application).not.toHaveProperty("verifiedData");
    expect(
      view.events.every(
        event => !("message" in event) && !("actorUserId" in event) && !("metadata" in event)
      )
    ).toBe(true);
    expect(view.events.map(event => event.eventType)).toEqual(["submitted"]);
    const own = await submitOwn();
    await expect(as.proxy.details({ applicationId: own })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: APPLICATION_ACCESS_DENIED_MESSAGE,
    });
  });

  it("يمنع عضو اللجنة من طلب لم يُحل إليه بعد، ويعطيه إسقاط اللجنة للطلب المحال: بلا بيانات المتقدم ولا التحقق ولا رابط المرفق", async () => {
    const id = await submitOwn();
    await expect(as.member.details({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await verify(id);
    // مدروس قبل الإحالة لا يُقرأ بنطاق اللجنة، ثم يُقرأ بإسقاطها بعد الإحالة.
    await expect(as.member.details({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await t.db
      .update(supportApplications)
      .set({ deliberationStatus: "in_preparation" })
      .where(eq(supportApplications.id, id));
    const view = await as.member.details({ applicationId: id });
    const text = JSON.stringify(view);
    expect(view.application).toMatchObject({ id, state: "under_review" });
    for (const forbidden of [
      "applicantData",
      "verifiedData",
      "storageUrl",
      "storageKey",
      "assignedCaseWorkerId",
      "applicantUserId",
      "voteSnapshot",
      "dataSnapshot",
      "metadata",
      "fullName",
    ])
      expect(text).not.toContain(forbidden);
  });

  it("يمنع المتقدم من تفاصيل طلب غيره", async () => {
    const id = await submitOwn();
    await expect(as.otherApplicant.details({ applicationId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: APPLICATION_ACCESS_DENIED_MESSAGE,
    });
  });

  it("تقتصر قائمة اللجنة على ما أُحيل إليها أو قُرر فيه بصفوف مختزلة، ويرى الباحث كل الطلبات كاملة", async () => {
    const submitted = await submitOwn();
    const reviewed = await submitOwn();
    await verify(reviewed);
    await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: COMPLETE_DATA,
      idempotencyKey: key(),
    });
    // المدروس قبل الإحالة لا يظهر للجنة، ويظهر بعدها (المداولة ≠ not_required).
    expect((await as.member.reviewQueue()).items.map(row => row.application.id)).toEqual([]);
    await t.db
      .update(supportApplications)
      .set({ deliberationStatus: "in_preparation" })
      .where(eq(supportApplications.id, reviewed));
    const committee = (await as.member.reviewQueue()).items;
    expect(committee.map(row => row.application.id)).toEqual([reviewed]);
    expect(Object.keys(committee[0].application)).not.toContain("applicantData");
    expect(Object.keys(committee[0].application)).not.toContain("verifiedData");
    const researcher = (await as.researcher.reviewQueue()).items;
    expect(researcher.map(row => row.application.id)).toEqual(
      expect.arrayContaining([submitted, reviewed])
    );
    expect(researcher).toHaveLength(3);
  });

  // ── المرفقات بحسب النطاق ──

  it("يوجّه مدخل الطلب بالنيابة إلى «أرسل المطلوب»، ويمنعه من طلب لم يدخله، ويمنع المتقدم من طلب غيره، دون رفع", async () => {
    const { applicationId } = await onBehalf(freshPhone());
    storage.storagePut.mockClear();
    const upload = (id: number) => ({ applicationId: id, ...pdf("identity", "id.pdf") });
    await expect(as.proxy.uploadDocument(upload(applicationId))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: PARTY_UPLOAD_REDIRECT_MESSAGE,
    });
    const own = await submitOwn();
    storage.storagePut.mockClear();
    await expect(as.proxy.uploadDocument(upload(own))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: APPLICATION_ACCESS_DENIED_MESSAGE,
    });
    await expect(as.otherApplicant.uploadDocument(upload(own))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
  });

  // ── فصل الواجبات ──

  it("القاعدة 1: من أدخل الطلب بالنيابة لا يتحقق منه ولا يقرر فيه ولو حمل دور الباحث أو الرئيس", async () => {
    const { applicationId } = await onBehalf(freshPhone());
    const proxyResearcher = callerFor(seed.users.proxy_applicant, [
      "researcher",
      "proxy_applicant",
    ]);
    await expect(verify(applicationId, proxyResearcher)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("أدخل الطلب بالنيابة"),
    });
    await verify(applicationId);
    const proxyChair = callerFor(seed.users.proxy_applicant, [
      "committee_chair",
      "proxy_applicant",
    ]);
    await fx.grantMembership(seed.users.proxy_applicant, "chair");
    await fx.closedRound(applicationId);
    await expect(decideOn(proxyChair, applicationId, "قرار لا يجب قبوله.")).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("أدخل الطلب بالنيابة"),
    });
  });

  it("القاعدة 2: الباحث المسند لا يسجل قرار اللجنة ولو حمل دور الرئيس", async () => {
    const id = await submitOwn();
    const dual = callerFor(seed.users.researcher, ["committee_chair", "researcher"]);
    await verify(id, dual);
    await fx.grantMembership(seed.users.researcher, "chair");
    await fx.closedRound(id);
    await expect(decideOn(dual, id, "قرار ممن درس الحالة.")).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("الذي درس الطلب أن يسجل قرار اللجنة"),
    });
  });

  it("القاعدة 3: من سجّل القرار لا يعيد فتحه، وإعادة الفتح بيد غيره لا تسند الطلب إليه", async () => {
    const id = await submitOwn();
    await verify(id);
    const dual = callerFor(seed.users.authority2, ["approval_authority", "committee_chair"]);
    await fx.grantMembership(seed.users.authority2, "chair");
    await fx.closedRound(id, { chair: seed.users.authority2 });
    await decideOn(dual, id, "قرار يسجله صاحب اعتماد يرأس اللجنة.");
    await expect(
      dual.reopenDecision({
        applicationId: id,
        reason: "إعادة فتح ممن سجل القرار نفسه لا يجب أن تقبل.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("لمن سجل القرار"),
    });
    await expect(
      as.authority.reopenDecision({
        applicationId: id,
        reason: "ظهر مستند جديد يقتضي إعادة دراسة القرار مع إبقاء تاريخه.",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({
      success: true,
      axes: { request: "submitted", deliberation: "needs_represent" },
    });
    expect((await appRow(id)).assignedCaseWorkerId).toBe(seed.users.researcher);
  });
});
