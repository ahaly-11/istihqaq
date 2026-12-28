/**
 * تطبيع مدخلات المتقدم في الخادم على كل مسارات الكتابة الستة (submit وsubmitOnBehalf وsaveDraft وsubmitDraft وresubmit وprovideCompletion)
 * على MySQL حقيقية عبر المنفّذ. لكل مسار: الأرقام العربية تُقبل وتُخزَّن أرقامًا، والمفتاح غير المعلن يُسقط، ونص «أخرى» يبقى، والمخفي بـ showWhen
 * لا يُطلب ويُخزَّن علامة not_applicable، والمدخل الضخم يُرفض برسالة عربية قبل أي كتابة.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { supportApplications } from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { COMPLETE_DATA, STUDY_NOTE, actors, key, pdf } from "./applicationFlow.contexts.support";
import { APPLICANT_REASON, decisionFixture } from "./applicationFlow.decision.support";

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
/** نسخة متتبعة بحقول مركّبة: نص ومال وعدد وخيار مفرد مع «أخرى» وبوابة showWhen واختيار متعدد معدود وصفوف متكررة، وحقل مراجعة لا يخص المتقدم. */
const RICH = {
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
        { id: "installment", labelAr: "تقسيط" },
        { id: "owned", labelAr: "ملك" },
        { id: "other", labelAr: "أخرى (حدد)", isOther: true },
      ],
    }),
    field("hasDebt", "هل عليك دين", "single_choice", {
      required: true,
      options: [
        { id: "yes", labelAr: "نعم" },
        { id: "no", labelAr: "لا" },
      ],
    }),
    field("debtAmount", "مبلغ الدين", "money", {
      required: true,
      showWhen: { op: "equals", field: "hasDebt", value: "yes" },
    }),
    field("aids", "المساعدات", "multi_choice", {
      options: [
        { id: "cash", labelAr: "نقدي" },
        { id: "food", labelAr: "غذائي", countable: true },
      ],
    }),
    field("children", "الأبناء", "repeating", {
      maxItems: 5,
      itemFields: [
        field("childName", "اسم الابن", "text", { required: true }),
        field("childAge", "عمر الابن", "integer", { required: true }),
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

/** بيانات صالحة بالأرقام العربية ومفاتيح لا تخص المتقدم، تُطبَّع إلى EXPECTED. */
const RAW = {
  fullName: "متقدم اختبار",
  monthlyIncome: "١٬٥٠٠",
  dependents: "٤",
  age: "٤٥",
  housingOwnership: "rent",
  housingOwnershipOtherText: "نص لا يخص خيارًا مختارًا",
  hasDebt: "no",
  debtAmount: 999,
  aids: [{ id: "cash" }, { id: "food", count: "٢" }],
  children: [{ childName: "سالم", childAge: "٣" }],
  healthStatus: "healthy",
  injected: "مفتاح غير معلن",
};
const EXPECTED = {
  fullName: "متقدم اختبار",
  monthlyIncome: 1500,
  dependents: 4,
  age: 45,
  housingOwnership: "rent",
  hasDebt: "no",
  debtAmount: "not_applicable",
  aids: [{ id: "cash" }, { id: "food", count: 2 }],
  children: [{ childName: "سالم", childAge: 3 }],
};
const HUGE = { ...RAW, fullName: "ا".repeat(80_000) };
const TOO_BIG = expect.stringContaining("حجم البيانات");

describeWithMysql("تطبيع المدخلات في كل مسارات الكتابة", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  let as: ReturnType<typeof actors>;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    as = actors(seed);
    storage.storagePut.mockClear();
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
  });

  const useRich = () =>
    t.raw.query("UPDATE criteria_policy_versions SET fieldSchema = ? WHERE id = ?", [
      JSON.stringify(RICH),
      seed.policyVersionId,
    ]);
  const stored = async (id: number) =>
    (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0]!
      .applicantData;
  const countApplications = async () => (await t.db.select().from(supportApplications)).length;

  it("submit: الأرقام العربية، وإسقاط غير المعلن ومرحلة المراجعة، ونص أخرى الزائد، والمخفي علامة، وحقل مخفي مطلوب لا يُطلب", async () => {
    await useRich();
    const result = await as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: RAW,
      documents: [pdf("identity")],
      idempotencyKey: key(),
    });
    expect(await stored(result.applicationId)).toEqual(EXPECTED);
  });

  it("submit: بيانات ضخمة تُرفض برسالة عربية قبل أي رفع أو كتابة، وقيمة خارج الحد ونوع خاطئ يُرفضان باسم الحقل", async () => {
    await useRich();
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: HUGE,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TOO_BIG });
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: { ...RAW, fullName: "ب".repeat(600) },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("الاسم") });
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: { ...RAW, age: "أربعون" },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("عمر المتقدم"),
    });
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: { ...RAW, aids: [{ id: "undeclared" }] },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("المساعدات") });
    expect(storage.storagePut).not.toHaveBeenCalled();
    expect(await countApplications()).toBe(0);
  });

  it("submit: المطلوب الظاهر يبقى مطلوبًا، والمخفي بالبوابة لا يُطلب", async () => {
    await useRich();
    const { debtAmount: _hidden, ...withoutDebt } = RAW;
    await expect(
      as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: { ...withoutDebt, hasDebt: "yes" },
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مبلغ الدين"),
    });
    const ok = await as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: withoutDebt,
      documents: [pdf("identity")],
      idempotencyKey: key(),
    });
    expect(((await stored(ok.applicationId)) as Record<string, unknown>).debtAmount).toBe(
      "not_applicable"
    );
  });

  it("submitOnBehalf: نفس القواعد، ونص «أخرى» يبقى حين تُختار", async () => {
    await useRich();
    const input = {
      beneficiaryPhone: "0551234599",
      beneficiaryName: "مستفيد اختبار",
      capacity: "relative" as const,
      supportTypeId: seed.supportTypeId,
      documents: [pdf("identity"), pdf("proxy_authorization")],
    };
    await expect(
      as.proxy.submitOnBehalf({ ...input, applicantData: HUGE, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TOO_BIG });
    const result = await as.proxy.submitOnBehalf({
      ...input,
      applicantData: {
        ...RAW,
        housingOwnership: "other",
        housingOwnershipOtherText: "  مسكن مؤقت لدى الأقارب  ",
      },
      idempotencyKey: key(),
    });
    expect(await stored(result.applicationId)).toEqual({
      ...EXPECTED,
      housingOwnership: "other",
      housingOwnershipOtherText: "مسكن مؤقت لدى الأقارب",
    });
  });

  it("saveDraft (جديد وتحديث): يطبّع كما التقديم، ويحفظ المركّب غير المكتمل كما كتبه للاستئناف، ولا يطلب المطلوب", async () => {
    await useRich();
    const created = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: RAW,
      idempotencyKey: key(),
    });
    expect(await stored(created.applicationId)).toEqual(EXPECTED);
    // مسودة ناقصة: لا يُطلب شيء، والمعدود بلا عدد والصف الناقص يُحفظان كما كُتبا.
    const partial = {
      fullName: "سالم",
      aids: [{ id: "food" }],
      children: [{ childName: "ريم" }],
      housingOwnership: "other",
      housingOwnershipOtherText: "ك",
    };
    await as.applicant.saveDraft({
      applicationId: created.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: partial,
      idempotencyKey: key(),
    });
    expect(await stored(created.applicationId)).toEqual({
      fullName: "سالم",
      aids: [{ id: "food" }],
      children: [{ childName: "ريم" }],
      housingOwnership: "other",
      housingOwnershipOtherText: "ك",
    });
    // الخلل الصريح يُرفض: نوع خاطئ، وضخم.
    await expect(
      as.applicant.saveDraft({
        applicationId: created.applicationId,
        supportTypeId: seed.supportTypeId,
        applicantData: { age: "abc" },
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("عمر المتقدم"),
    });
    await expect(
      as.applicant.saveDraft({
        supportTypeId: seed.supportTypeId,
        applicantData: HUGE,
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TOO_BIG });
  });

  it("submitDraft: يطبّع المسودة المحفوظة قبل أي رفع، ويرفض ما كان خامًا غير مطبَّع بأمر إعادة الحفظ، ويقدّم المطبَّع", async () => {
    await useRich();
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: RAW,
      idempotencyKey: key(),
    });
    // مسودة خامة (كتابة مباشرة تتجاوز الموجّه): الأرقام العربية لا تُقدَّم كما هي.
    await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
      JSON.stringify({ ...EXPECTED, age: "٤٥" }),
      draft.applicationId,
    ]);
    storage.storagePut.mockClear();
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("أعد حفظ المسودة"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: { ...RAW, age: "٤٥" },
      idempotencyKey: key(),
    });
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { request: "submitted" } });
    expect(await stored(draft.applicationId)).toEqual(EXPECTED);
  });

  it("submitDraft: مفتاح غير معلن أو من مرحلة المراجعة في المسودة المحفوظة يستلزم إعادة الحفظ قبل أي رفع", async () => {
    await useRich();
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: RAW,
      idempotencyKey: key(),
    });
    await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
      JSON.stringify({ ...EXPECTED, injected: "x", healthStatus: "healthy" }),
      draft.applicationId,
    ]);
    storage.storagePut.mockClear();
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("أعد حفظ المسودة"),
    });
    expect(storage.storagePut).not.toHaveBeenCalled();
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: RAW,
      idempotencyKey: key(),
    });
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { request: "submitted" } });
    expect(await stored(draft.applicationId)).toEqual(EXPECTED);
  });

  it("submitDraft: نص «أخرى» القصير المحفوظ في المسودة يُبلَّغ برسالة «حدد» لا بأمر إعادة الحفظ (لا حلقة على المتقدم)", async () => {
    await useRich();
    // المسودة الناقصة كما حفظها المتقدم (حرف واحد في نص «أخرى»): التقديم يبلّغ بالناقص لا بإعادة الحفظ.
    const partial = {
      fullName: "سالم",
      aids: [{ id: "food" }],
      children: [{ childName: "ريم" }],
      housingOwnership: "other",
      housingOwnershipOtherText: "ك",
    };
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: partial,
      idempotencyKey: key(),
    });
    expect(await stored(draft.applicationId)).toEqual(partial);
    storage.storagePut.mockClear();
    const partialError = await as.applicant
      .submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
      .catch((error: unknown) => error);
    expect(partialError).toMatchObject({ code: "BAD_REQUEST" });
    expect((partialError as Error).message).not.toContain("أعد حفظ المسودة");
    // المسودة المكتملة إلا نص «أخرى» القصير: رسالة «حدد» المعتمدة باسم الحقل، وإعادة الحفظ بالنص نفسه لا تغيّرها.
    const shortOther = { ...RAW, housingOwnership: "other", housingOwnershipOtherText: "ك" };
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: shortOther,
      idempotencyKey: key(),
    });
    expect(
      ((await stored(draft.applicationId)) as Record<string, unknown>).housingOwnershipOtherText
    ).toBe("ك");
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await as.applicant
        .submitDraft({
          applicationId: draft.applicationId,
          documents: [pdf("identity")],
          idempotencyKey: key(),
        })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("أخرى (حدد)"),
      });
      expect((error as Error).message).toContain("ملكية السكن");
      expect((error as Error).message).not.toContain("أعد حفظ المسودة");
      await as.applicant.saveDraft({
        applicationId: draft.applicationId,
        supportTypeId: seed.supportTypeId,
        applicantData: shortOther,
        idempotencyKey: key(),
      });
    }
    expect(storage.storagePut).not.toHaveBeenCalled();
    // بعد كتابة النص الكافي يُقدَّم.
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: { ...shortOther, housingOwnershipOtherText: "سكن مؤقت" },
      idempotencyKey: key(),
    });
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { request: "submitted" } });
  });

  it("نموذج قديم مع عامل مراجعة في قواعد السياسة: ما يرسله المتقدم من عامل المراجعة لا يُخزَّن", async () => {
    const result = await as.applicant.submit({
      supportTypeId: seed.supportTypeId,
      applicantData: {
        ...COMPLETE_DATA,
        monthlyIncome: "١٠٠٠",
        healthStatus: "disability",
        injected: "y",
      },
      documents: [pdf("identity")],
      idempotencyKey: key(),
    });
    expect(await stored(result.applicationId)).toEqual({
      fullName: COMPLETE_DATA.fullName,
      monthlyIncome: 1000,
      dependents: 4,
      age: 45,
      housingOwnership: "rent",
    });
  });

  it("submitDraft: حقل مطلوب مخفي بالبوابة لا يمنع التقديم، والمطلوب الظاهر الناقص يمنعه", async () => {
    await useRich();
    const { debtAmount: _hidden, ...withoutDebt } = RAW;
    const draft = await as.applicant.saveDraft({
      supportTypeId: seed.supportTypeId,
      applicantData: { ...withoutDebt, hasDebt: "yes" },
      idempotencyKey: key(),
    });
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("مبلغ الدين"),
    });
    await as.applicant.saveDraft({
      applicationId: draft.applicationId,
      supportTypeId: seed.supportTypeId,
      applicantData: withoutDebt,
      idempotencyKey: key(),
    });
    await expect(
      as.applicant.submitDraft({
        applicationId: draft.applicationId,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ axes: { request: "submitted" } });
  });

  it("resubmit: نفس القواعد على بيانات الطلب الجديد، وإعادة المحاولة بالمفتاح نفسه تعيد النتيجة", async () => {
    const previous = await fx.submitVerified();
    const { roundId } = await fx.closedRound(previous, { category: "minority" });
    await as.chair.decide({
      applicationId: previous,
      roundId,
      result: "rejected",
      decisionReason: "قرار موثق داخليًا على نتيجة الجولة.",
      applicantReasonAr: APPLICANT_REASON,
      idempotencyKey: key(),
    } as Parameters<typeof as.chair.decide>[0]);
    await useRich();
    const input = {
      previousApplicationId: previous,
      resubmissionStatement: "حصلت على تقرير جديد يوضح تغيّر حالتي منذ القرار السابق.",
      documents: [pdf("identity")],
    };
    await expect(
      as.applicant.resubmit({ ...input, applicantData: HUGE, idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TOO_BIG });
    const idempotencyKey = key();
    const result = await as.applicant.resubmit({ ...input, applicantData: RAW, idempotencyKey });
    expect(await stored(result.applicationId)).toEqual(EXPECTED);
    await expect(
      as.applicant.resubmit({ ...input, applicantData: RAW, idempotencyKey })
    ).resolves.toMatchObject({ applicationId: result.applicationId });
  });

  describe("الحقول المشروطة بالبوابة (showWhen): علامة المخفي وتبعية البوابة والمسودة المركّبة", () => {
    const GATE = { op: "equals", field: "hasDebt", value: "yes" };
    /** RICH مع حقل اختيار مفرد مطلوب مخفي بالبوابة، وحقل رقمي قديم (kind) مخفي بها. */
    const GATED = {
      ...RICH,
      fields: [
        ...RICH.fields,
        field("debtType", "نوع الدين", "single_choice", {
          required: true,
          showWhen: GATE,
          options: [
            { id: "bank", labelAr: "بنك" },
            { id: "person", labelAr: "شخص" },
          ],
        }),
        {
          id: "debtBand",
          label: "قسط الدين",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          showWhen: GATE,
        },
      ],
    };
    const useGated = () =>
      t.raw.query("UPDATE criteria_policy_versions SET fieldSchema = ? WHERE id = ?", [
        JSON.stringify(GATED),
        seed.policyVersionId,
      ]);
    const GATED_EXPECTED = { ...EXPECTED, debtType: "not_applicable", debtBand: "not_applicable" };

    it("submit وsubmitDraft: الاختيار المفرد والرقمي القديم المخفيان بالبوابة يُخزَّنان علامة ويقبلهما المدقق في التقديم والفحص تحت القفل", async () => {
      await useGated();
      const submitted = await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: RAW,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      });
      expect(submitted.axes).toMatchObject({ request: "submitted" });
      expect(await stored(submitted.applicationId)).toEqual(GATED_EXPECTED);
      const draft = await as.applicant.saveDraft({
        supportTypeId: seed.supportTypeId,
        applicantData: RAW,
        idempotencyKey: key(),
      });
      expect(await stored(draft.applicationId)).toEqual(GATED_EXPECTED);
      await expect(
        as.applicant.submitDraft({
          applicationId: draft.applicationId,
          documents: [pdf("identity")],
          idempotencyKey: key(),
        })
      ).resolves.toMatchObject({ axes: { request: "submitted" } });
      expect(await stored(draft.applicationId)).toEqual(GATED_EXPECTED);
    });

    it("saveDraft: مسودة محفوظة بعلامة تُستأنف بعد قلب البوابة فتُحفظ (العلامة المرجعة غياب) ويبقى المطلوب الظاهر مطلوبًا عند التقديم", async () => {
      await useGated();
      const draft = await as.applicant.saveDraft({
        supportTypeId: seed.supportTypeId,
        applicantData: RAW,
        idempotencyKey: key(),
      });
      const resumed = {
        ...((await stored(draft.applicationId)) as Record<string, unknown>),
        hasDebt: "yes",
      };
      expect(resumed).toMatchObject({
        debtAmount: "not_applicable",
        debtType: "not_applicable",
        debtBand: "not_applicable",
      });
      await as.applicant.saveDraft({
        applicationId: draft.applicationId,
        supportTypeId: seed.supportTypeId,
        applicantData: resumed,
        idempotencyKey: key(),
      });
      const after = (await stored(draft.applicationId)) as Record<string, unknown>;
      expect(after.hasDebt).toBe("yes");
      expect(after).not.toHaveProperty("debtAmount");
      expect(after).not.toHaveProperty("debtType");
      expect(JSON.stringify(after)).not.toContain("not_applicable");
      await expect(
        as.applicant.submitDraft({
          applicationId: draft.applicationId,
          documents: [pdf("identity")],
          idempotencyKey: key(),
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("مبلغ الدين"),
      });
    });

    it("saveDraft: المفتاح غير المعلن داخل صفوف الأبناء والاختيار المتعدد لا يُخزَّن، والأرقام العربية في الصف الصالح تتحول، والصف الناقص يبقى للاستئناف", async () => {
      await useRich();
      const draft = await as.applicant.saveDraft({
        supportTypeId: seed.supportTypeId,
        applicantData: {
          children: [
            { childName: "ريم", evil: "x", childAge: "٣" },
            { childName: "c", nested: { a: 1 } },
          ],
          aids: [{ id: "food", extra: 1 }],
        },
        idempotencyKey: key(),
      });
      expect(await stored(draft.applicationId)).toEqual({
        children: [{ childName: "ريم", childAge: 3 }, { childName: "c" }],
        aids: [{ id: "food" }],
      });
    });
  });

  describe("provideCompletion", () => {
    const setup = async () => {
      const submitted = await as.applicant.submit({
        supportTypeId: seed.supportTypeId,
        applicantData: COMPLETE_DATA,
        documents: [pdf("identity")],
        idempotencyKey: key(),
      });
      const id = submitted.applicationId;
      await as.researcher.verify({
        applicationId: id,
        verifiedData: COMPLETE_DATA,
        note: STUDY_NOTE,
        documentChecks: [],
      });
      await as.researcher.requestCompletion({
        applicationId: id,
        items: [{ code: "income", factKey: "monthlyIncome" }],
        applicantInstructions: "حدّث الدخل الشهري.",
        internalNote: "ملاحظة داخلية",
        idempotencyKey: key(),
      });
      const [rows] = await t.raw.query(
        "SELECT id FROM completion_requests WHERE applicationId = ? AND status = 'open'",
        [id]
      );
      const requestId = (rows as Array<{ id: number }>)[0].id;
      await useRich();
      return { id, requestId };
    };

    it("يطبّع الدفعة على البيانات المدمجة: الأرقام العربية، والمخفي علامة، ونص «أخرى» يبقى، ولا يُسقط المحفوظ", async () => {
      const { id, requestId } = await setup();
      await as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: requestId,
        dataPatch: {
          monthlyIncome: "٩٠٠",
          hasDebt: "no",
          debtAmount: 5,
          housingOwnership: "other",
          housingOwnershipOtherText: " مسكن مؤقت ",
        },
        idempotencyKey: key(),
      });
      expect(await stored(id)).toMatchObject({
        fullName: COMPLETE_DATA.fullName,
        monthlyIncome: 900,
        hasDebt: "no",
        debtAmount: "not_applicable",
        housingOwnership: "other",
        housingOwnershipOtherText: "مسكن مؤقت",
      });
    });

    it("يرفض المركّب صراحةً، والخيار غير المعلن، والضخم، ولا يكتب شيئًا", async () => {
      const { id, requestId } = await setup();
      const before = await stored(id);
      const patch = (dataPatch: Record<string, unknown>) =>
        as.applicant.provideCompletion({
          applicationId: id,
          completionRequestId: requestId,
          dataPatch: dataPatch as never,
          idempotencyKey: key(),
        });
      await expect(patch({ monthlyIncome: 900, aids: [{ id: "cash" }] })).rejects.toMatchObject({
        message: expect.stringContaining("قيمًا بسيطة"),
      });
      await expect(patch({ monthlyIncome: 900, housingOwnership: "castle" })).rejects.toMatchObject(
        { code: "BAD_REQUEST" }
      );
      await expect(patch({ monthlyIncome: "ليس رقمًا" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("إجمالي الدخل الشهري"),
      });
      await expect(
        patch(
          Object.fromEntries(
            Array.from({ length: 60 }, (_, index) => [`k${index}`, "ا".repeat(400)])
          )
        )
      ).rejects.toMatchObject({ message: TOO_BIG });
      expect(await stored(id)).toEqual(before);
    });
    it("تغيير البوابة في الدفعة يُخرج التابعين: ما صار مخفيًا يُوسم علامة فلا يبقى مبلغ قديم، وما صار ظاهرًا حاملًا للعلامة يُطلب في الدفعة نفسها", async () => {
      const { id, requestId } = await setup();
      const base = (await stored(id)) as Record<string, unknown>;
      // مثال: محفوظ {hasDebt: yes, debtAmount: 5000} ودفعة {hasDebt: no}.
      await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
        JSON.stringify({ ...base, hasDebt: "yes", debtAmount: 5000 }),
        id,
      ]);
      const idempotencyKey = key();
      const send = () =>
        as.applicant.provideCompletion({
          applicationId: id,
          completionRequestId: requestId,
          dataPatch: { monthlyIncome: 900, hasDebt: "no" },
          idempotencyKey,
        });
      const first = await send();
      expect(await stored(id)).toMatchObject({
        hasDebt: "no",
        debtAmount: "not_applicable",
        monthlyIncome: 900,
      });
      // إعادة المحاولة بالمفتاح نفسه بعد التنفيذ تعيد النتيجة نفسها ولا تتعارض بسبب مفاتيح التابعين.
      await expect(send()).resolves.toMatchObject({ success: true, state: first.state });
    });

    it("تابع اختيار مفرد تُخفيه البوابة في الدفعة يُوسم علامة ولا يرفضه فحص الخيارات المعلنة، ولا تُقبل علامة مرسلة بدل قيمة مطلوبة ظاهرة", async () => {
      const { id, requestId } = await setup();
      const gated = {
        ...RICH,
        fields: [
          ...RICH.fields,
          field("debtType", "نوع الدين", "single_choice", {
            required: true,
            showWhen: { op: "equals", field: "hasDebt", value: "yes" },
            options: [
              { id: "bank", labelAr: "بنك" },
              { id: "person", labelAr: "شخص" },
            ],
          }),
        ],
      };
      await t.raw.query("UPDATE criteria_policy_versions SET fieldSchema = ? WHERE id = ?", [
        JSON.stringify(gated),
        seed.policyVersionId,
      ]);
      const base = (await stored(id)) as Record<string, unknown>;
      await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
        JSON.stringify({
          ...base,
          hasDebt: "no",
          debtAmount: "not_applicable",
          debtType: "not_applicable",
        }),
        id,
      ]);
      await expect(
        as.applicant.provideCompletion({
          applicationId: id,
          completionRequestId: requestId,
          dataPatch: {
            monthlyIncome: 900,
            hasDebt: "yes",
            debtAmount: 100,
            debtType: "not_applicable",
          } as never,
          idempotencyKey: key(),
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("نوع الدين"),
      });
      await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
        JSON.stringify({ ...base, hasDebt: "yes", debtAmount: 5000, debtType: "bank" }),
        id,
      ]);
      await as.applicant.provideCompletion({
        applicationId: id,
        completionRequestId: requestId,
        dataPatch: { monthlyIncome: 900, hasDebt: "no" },
        idempotencyKey: key(),
      });
      expect(await stored(id)).toMatchObject({
        hasDebt: "no",
        debtAmount: "not_applicable",
        debtType: "not_applicable",
      });
    });

    it("ظهور حقل مطلوب كان مخفيًا بعلامة: يُرفض بالعربية إن لم تحمله الدفعة، ويُقبل إن حملته", async () => {
      const { id, requestId } = await setup();
      const patch = (dataPatch: Record<string, unknown>) =>
        as.applicant.provideCompletion({
          applicationId: id,
          completionRequestId: requestId,
          dataPatch: dataPatch as never,
          idempotencyKey: key(),
        });
      const base = (await stored(id)) as Record<string, unknown>;
      await t.raw.query("UPDATE support_applications SET applicantData = ? WHERE id = ?", [
        JSON.stringify({ ...base, hasDebt: "no", debtAmount: "not_applicable" }),
        id,
      ]);
      const before = await stored(id);
      await expect(patch({ monthlyIncome: 900, hasDebt: "yes" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("مبلغ الدين"),
      });
      expect(await stored(id)).toEqual(before);
      await patch({ monthlyIncome: 900, hasDebt: "yes", debtAmount: "٢٥٠٠" });
      expect(await stored(id)).toMatchObject({
        hasDebt: "yes",
        debtAmount: 2500,
        monthlyIncome: 900,
      });
    });
  });
});
