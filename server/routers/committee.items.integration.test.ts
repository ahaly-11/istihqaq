/**
 * قرار البنود في اللجنة على MySQL حقيقية (القواعد 3-6 و12 والكاتب المقفل المشترك). committee.decideItems لرئيس جولة القرار الساري بعد إغلاقها decision_ready وقبل T23
 * قرار لكل بند (معتمد أو مرفوض أو مؤجل) بمبلغ لا يتجاوز سقف البند الموثق (itemAmountCeiling)، ومجموع لا يتجاوز ما صوّتت عليه
 * اللجنة (recommendedAmount) ولا سقف القاعدة، بلا dataRevision، والتاريخ في أحداث items_decided للإضافة فقط.
 * مثبّتات: البنود وitemsSummary والجولة المغلقة والقرار الساري تُكتب مباشرة هنا، والتكامل مع T23 في server/crossTrack.integration.test.ts.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationDecisions,
  applicationEvaluations,
  applicationEvents,
  applicationItems,
  benefitRules,
  committeeMemberships,
  committees,
  deliberationPackages,
  deliberationParticipants,
  deliberationRounds,
  supportApplications,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import type { PackageItemSummary } from "@shared/workflow/household";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { committeeRouter } from "./committee";

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `d3e-${id}`,
    name: "اختبار",
    email: null,
    loginMethod: "test",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  } as never,
  req: { headers: {} } as never,
  res: {} as never,
});
const key = () => randomUUID();
const stopsOf = (error: unknown) => workflowCauseOf(error)?.stops ?? [];
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("كان متوقعًا أن يُرفض الإجراء.");
    },
    (error: unknown) => error as { code?: string; message?: string }
  );
const REASON = "قرار اللجنة في هذا البند بعد المداولة.";

type ItemSeed = Partial<typeof applicationItems.$inferInsert> &
  Pick<typeof applicationItems.$inferInsert, "itemType" | "description">;

describeWithMysql("قرار البنود في اللجنة (committee.decideItems) على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let committeeId: number;

  const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
  const chair = () =>
    committeeRouter.createCaller(ctxFor(seed.users.committee_chair, ["committee_chair"]));
  const chair2 = () => committeeRouter.createCaller(ctxFor(seed.users.chair2, ["committee_chair"]));
  const member = () =>
    committeeRouter.createCaller(ctxFor(seed.users.committee_member, ["committee_member"]));
  const researcher = () =>
    committeeRouter.createCaller(ctxFor(seed.users.researcher, ["researcher"]));

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
    const at = new Date(now().getTime() - 60_000);
    await database.db.insert(committeeMemberships).values([
      {
        committeeId,
        userId: seed.users.committee_chair,
        memberRole: "chair",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.committee_chair}`,
      },
      {
        committeeId,
        userId: seed.users.committee_member,
        memberRole: "member",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.committee_member}`,
      },
      {
        committeeId,
        userId: seed.users.chair2,
        memberRole: "member",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.chair2}`,
      },
    ]);
  });

  /** قاعدة المنفعة لنسخة البذرة: committee_amount_within_cap بسقف (35,000 للديون و15,000 للترميم والأجهزة)، أو بلا سقف. */
  async function setRule(capAmount: string | null) {
    const existing = await database.db
      .select({ id: benefitRules.id })
      .from(benefitRules)
      .where(eq(benefitRules.policyVersionId, seed.policyVersionId));
    if (existing[0])
      await database.db
        .update(benefitRules)
        .set({ capAmount })
        .where(eq(benefitRules.id, existing[0].id));
    else
      await database.db.insert(benefitRules).values({
        policyVersionId: seed.policyVersionId,
        benefitType: "committee_amount_within_cap",
        capAmount,
        formulaSchema: {
          kind: "committee_amount_within_cap",
          sourceFieldKey: null,
          recipientType: "service_provider",
          recipientVerificationRequired: true,
          dualApprovalRequired: true,
        },
        recipientType: "service_provider",
      });
  }

  const summaryOf = (row: typeof applicationItems.$inferSelect): PackageItemSummary => ({
    id: row.id,
    itemType: row.itemType,
    description: row.description,
    quantity: row.quantity ?? null,
    estimatedAmount: row.estimatedAmount ?? null,
    quotedAmount: row.quotedAmount ?? null,
    provenAmount: row.provenAmount ?? null,
    insuranceCompensation: row.insuranceCompensation ?? null,
    debtBalance: row.debtBalance ?? null,
    debtSettlementAmount: row.debtSettlementAmount ?? null,
    counterpartyName: row.counterpartyName ?? null,
  });

  /**
   * طلب بعد T20: جولة القرار مغلقة decision_ready، وقرار سارٍ بمعرّفها (currentDecisionId)، والمنحة undetermined (قبل T23)،
   * والحزمة مجمّدة بالبنود في itemsSummary. ومعها خيارات لحالات الرفض.
   */
  async function decided(
    items: ItemSeed[],
    options: {
      recommendedAmount?: string | null;
      grant?: "undetermined" | "proposed" | "cancelled";
      applicantUserId?: number;
      assignedCaseWorkerId?: number;
      round?: Partial<typeof deliberationRounds.$inferInsert>;
      outputs?: unknown;
      skipDecision?: boolean;
      result?: "approved" | "rejected" | "ineligible" | "exception_approved" | "more_information";
    } = {}
  ) {
    const at = now();
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `D3E-${randomUUID().slice(0, 8)}`,
      applicantUserId: options.applicantUserId ?? seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم" },
      verifiedData: { fullName: "متقدم" },
      requestStatus: "decided",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "concluded",
      grantStatus: options.grant ?? "undetermined",
      state: "approved",
      assignedCaseWorkerId: options.assignedCaseWorkerId ?? seed.users.researcher,
      submittedAt: at,
      versionPinnedAt: at,
      versionReferenceDate: at,
      versionSelectionRule: "submitted_at",
      stateVersion: 3,
      dataRevision: 2,
    });
    const id = Number(created[0].insertId);
    const itemIds: number[] = [];
    for (const item of items)
      itemIds.push(
        Number(
          (
            await database.db
              .insert(applicationItems)
              .values({ ...item, applicationId: id, createdByUserId: seed.users.researcher })
          )[0].insertId
        )
      );
    const rows = itemIds.length
      ? await database.db
          .select()
          .from(applicationItems)
          .where(eq(applicationItems.applicationId, id))
          .orderBy(asc(applicationItems.id))
      : [];
    const evaluation = await database.db.insert(applicationEvaluations).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      dataSnapshot: {},
      factorResults: [],
      totalScore: "70.00",
      outcome: "eligible",
      explanation: "تقييم",
      isPreliminary: 0,
      dataRevision: 2,
      changeKind: "initial",
      ...(options.outputs ? { outputs: options.outputs } : {}),
    });
    const evaluationId = Number(evaluation[0].insertId);
    const contentHash = createHash("sha256").update(randomUUID()).digest("hex");
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId: id,
      policyVersionId: seed.policyVersionId,
      evaluationId,
      dataRevision: 2,
      factsSnapshot: [],
      evidenceSummary: [],
      documentSummary: [],
      recommendationText: "توصية الباحث بعرض البنود على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      recommendedAmount: options.recommendedAmount === undefined ? null : options.recommendedAmount,
      contentHash,
      ...(rows.length ? { itemsSummary: rows.map(summaryOf) } : {}),
    });
    const packageId = Number(pkg[0].insertId);
    const round = await database.db.insert(deliberationRounds).values({
      applicationId: id,
      roundNumber: 1,
      committeeId,
      packageId,
      status: "closed",
      openKey: null,
      votePolicySnapshot: {},
      memberSnapshot: [
        { userId: seed.users.committee_chair, memberRole: "chair" },
        { userId: seed.users.committee_member, memberRole: "member" },
        { userId: seed.users.chair2, memberRole: "member" },
      ],
      councilSize: 3,
      resultCategory: "majority",
      outcome: "decision_ready",
      openedByUserId: seed.users.committee_chair,
      openedAt: at,
      closedByUserId: seed.users.committee_chair,
      closedAt: at,
      ...options.round,
    });
    const roundId = Number(round[0].insertId);
    if (!options.skipDecision) {
      const decision = await database.db.insert(applicationDecisions).values({
        applicationId: id,
        policyVersionId: seed.policyVersionId,
        result: options.result ?? "approved",
        decisionReason: "قرار اللجنة بالاعتماد.",
        decidedByUserId: seed.users.approval_authority,
        evaluationId,
        roundId,
        packageId,
        basis: "committee_vote",
      });
      await database.db
        .update(supportApplications)
        .set({ currentDecisionId: Number(decision[0].insertId) })
        .where(eq(supportApplications.id, id));
    }
    return { id, roundId, packageId, evaluationId, itemIds, contentHash };
  }

  const itemRow = async (id: number) =>
    (await database.db.select().from(applicationItems).where(eq(applicationItems.id, id)))[0];
  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const decidedEvents = async (applicationId: number) =>
    database.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, applicationId),
          eq(applicationEvents.eventType, "items_decided")
        )
      )
      .orderBy(asc(applicationEvents.id));
  const approve = (
    itemId: number,
    approvedAmount: number,
    extra: Record<string, unknown> = {}
  ) => ({ itemId, decision: "approved" as const, approvedAmount, reasonAr: REASON, ...extra });

  // ── الاختبارات المسماة ──

  it("دين رصيده 33,600 وتسويته الموثقة 24,300 وتقديره 33,600: 24,301 مرفوض amount_exceeds_presented، و24,300 مقبول والمستلم الدائن في البند", async () => {
    await setRule("35000"); //: سقف الديون 35,000.
    const app = await decided([
      {
        itemType: "debt",
        description: "دين متعثر لدى مؤسسة تمويل",
        estimatedAmount: "33600",
        debtOriginalAmount: "41200",
        debtBalance: "33600",
        debtSettlementAmount: "24300",
        counterpartyName: "مؤسسة التمويل",
      },
    ]);
    const [debt] = app.itemIds;
    const over = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(debt, 24_301)],
        idempotencyKey: key(),
      })
    );
    expect(over.code).toBe("BAD_REQUEST");
    expect(stopsOf(over)).toEqual(["amount_exceeds_presented"]);
    expect(over.message).toBe("المبلغ المعتمد للبند أكبر من مبلغه الموثق.");
    expect((await itemRow(debt)).decision).toBe("pending");
    const ok = await chair().decideItems({
      roundId: app.roundId,
      items: [approve(debt, 24_300)],
      idempotencyKey: key(),
    });
    expect(ok).toEqual({
      roundId: app.roundId,
      decided: [{ itemId: debt, decision: "approved", approvedAmount: "24300.00" }],
      approvedTotal: "24300.00",
    });
    const row = await itemRow(debt);
    expect(row).toMatchObject({
      decision: "approved",
      approvedAmount: "24300.00",
      decidedInRoundId: app.roundId,
      decidedByUserId: seed.users.committee_chair,
      decisionReason: REASON,
      counterpartyName: "مؤسسة التمويل",
    });
    expect(row.decidedAt).toBeInstanceOf(Date);
  });

  it("بند بتقدير 16,400 وعرض سعر 11,900: 15,000 مرفوض amount_exceeds_presented، و11,900 مقبول", async () => {
    await setRule("15000"); //: سقف الترميم 15,000.
    const app = await decided([
      {
        itemType: "renovation",
        description: "ترميم دورة المياه",
        estimatedAmount: "16400",
        quotedAmount: "11900",
      },
    ]);
    const [item] = app.itemIds;
    const over = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(item, 15_000)],
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(over)).toEqual(["amount_exceeds_presented"]);
    const ok = await chair().decideItems({
      roundId: app.roundId,
      items: [approve(item, 11_900)],
      idempotencyKey: key(),
    });
    expect(ok.approvedTotal).toBe("11900.00");
    expect((await itemRow(item)).approvedAmount).toBe("11900.00");
  });

  it("insurance-gap: خسارة حادث مثبتة 11,800 دفع التأمين منها 3,500: 11,800 و8,301 مرفوضان amount_exceeds_presented، والفارق 8,300 مقبول", async () => {
    await setRule("15000"); //: سقف الطوارئ 15,000.
    const app = await decided([
      {
        itemType: "incident_loss",
        description: "تلف من تسرب مياه في المسكن",
        provenAmount: "11800",
        insuranceCompensation: "3500",
      },
    ]);
    const [loss] = app.itemIds;
    for (const amount of [11_800, 8_301])
      expect(
        stopsOf(
          await failure(
            chair().decideItems({
              roundId: app.roundId,
              items: [approve(loss, amount)],
              idempotencyKey: key(),
            })
          )
        )
      ).toEqual(["amount_exceeds_presented"]);
    expect((await itemRow(loss)).decision).toBe("pending");
    const ok = await chair().decideItems({
      roundId: app.roundId,
      items: [approve(loss, 8_300)],
      idempotencyKey: key(),
    });
    expect(ok.approvedTotal).toBe("8300.00");
  });

  it("partial-decision: ترميم 7,700 مؤجل لأن عرض سعره منتهي الصلاحية، ومكيفان 3,900 معتمدان، والمجموع 3,900 ≤ 15,000 وكل بند بقراره", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم سقف المنزل", quotedAmount: "7700" },
      { itemType: "appliance", description: "مكيفان", quantity: 2, quotedAmount: "3900" },
    ]);
    const [renovation, ac] = app.itemIds;
    const result = await chair().decideItems({
      roundId: app.roundId,
      items: [
        {
          itemId: renovation,
          decision: "deferred",
          reasonAr: "عرض السعر منتهي الصلاحية ولم يُجدَّد بعد.",
        },
        approve(ac, 3_900, { approvedQuantity: 2 }),
      ],
      idempotencyKey: key(),
    });
    expect(result.decided).toEqual([
      { itemId: renovation, decision: "deferred", approvedAmount: null },
      { itemId: ac, decision: "approved", approvedAmount: "3900.00" },
    ]);
    expect(result.approvedTotal).toBe("3900.00");
    expect(await itemRow(renovation)).toMatchObject({
      decision: "deferred",
      approvedAmount: null,
      approvedQuantity: null,
      decisionReason: "عرض السعر منتهي الصلاحية ولم يُجدَّد بعد.",
    });
    expect(await itemRow(ac)).toMatchObject({
      decision: "approved",
      approvedAmount: "3900.00",
      approvedQuantity: 2,
    });
    // والرفض بدل التأجيل مقبول كذلك بنداء تصحيح.
    const corrected = await chair().decideItems({
      roundId: app.roundId,
      items: [
        {
          itemId: renovation,
          decision: "rejected",
          reasonAr: "عرض السعر منتهي الصلاحية ولم يُجدَّد بعد.",
        },
      ],
      idempotencyKey: key(),
    });
    expect(corrected.approvedTotal).toBe("3900.00");
    expect((await itemRow(renovation)).decision).toBe("rejected");
  });

  it("ثلاثة بنود مجموعها فوق سقف 15,000 مرفوضة cap_exceeded، ويُحسب معها المعتمد القائم في جولة القرار الساري", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم الجدران", quotedAmount: "7200" },
      { itemType: "furniture", description: "أثاث غرفة", quotedAmount: "4600" },
      { itemType: "appliance", description: "ثلاجة", quotedAmount: "3900" },
    ]);
    const [a, b, c] = app.itemIds;
    const all = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(a, 7_200), approve(b, 4_600), approve(c, 3_900)],
        idempotencyKey: key(),
      })
    );
    expect(all.code).toBe("BAD_REQUEST");
    expect(stopsOf(all)).toEqual(["cap_exceeded"]);
    expect(await decidedEvents(app.id)).toHaveLength(0);
    await chair().decideItems({
      roundId: app.roundId,
      items: [approve(a, 7_200)],
      idempotencyKey: key(),
    });
    const rest = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(b, 4_600), approve(c, 3_900)],
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(rest)).toEqual(["cap_exceeded"]);
    expect((await itemRow(b)).decision).toBe("pending");
    const atCap = await chair().decideItems({
      roundId: app.roundId,
      items: [approve(b, 4_600), approve(c, 3_200)],
      idempotencyKey: key(),
    });
    expect(atCap.approvedTotal).toBe("15000.00");
    // بلا سقف في القاعدة لا فحص سقف (الفحص 11).
    await setRule(null);
    const noCap = await decided([
      { itemType: "renovation", description: "ترميم", quotedAmount: "18400" },
    ]);
    expect(
      (
        await chair().decideItems({
          roundId: noCap.roundId,
          items: [approve(noCap.itemIds[0], 18_400)],
          idempotencyKey: key(),
        })
      ).approvedTotal
    ).toBe("18400.00");
  });

  // ── الإضافية ──

  it("مجموع البنود فوق المبلغ الذي صوّتت عليه اللجنة مرفوض: 11,251 amount_exceeds_presented و11,250 مقبول", async () => {
    await setRule("15000");
    const app = await decided(
      [
        { itemType: "renovation", description: "ترميم", quotedAmount: "7500" },
        { itemType: "appliance", description: "غسالة", quotedAmount: "4500" },
      ],
      { recommendedAmount: "11250" }
    );
    const [a, b] = app.itemIds;
    const over = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(a, 7_500), approve(b, 3_750.01)],
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(over)).toEqual(["amount_exceeds_presented"]);
    expect(over.message).toBe("مجموع البنود أكبر من المبلغ الذي صوّتت عليه اللجنة.");
    expect(
      (
        await chair().decideItems({
          roundId: app.roundId,
          items: [approve(a, 7_500), approve(b, 3_750)],
          idempotencyKey: key(),
        })
      ).approvedTotal
    ).toBe("11250.00");
  });

  it("بند بلا مبلغ موثق لا يُعتمد بمبلغ: missing_data، ويُقبل رفضه أو تأجيله", async () => {
    await setRule("15000");
    const app = await decided([{ itemType: "other", description: "بند بلا عرض ولا تقدير" }]);
    const [item] = app.itemIds;
    const refused = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(item, 100)],
        idempotencyKey: key(),
      })
    );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(stopsOf(refused)).toEqual(["missing_data"]);
    expect(refused.message).toBe("لا مبلغ موثق للبند.");
    expect(
      (
        await chair().decideItems({
          roundId: app.roundId,
          items: [{ itemId: item, decision: "deferred", reasonAr: "يُستكمل عرض السعر قبل القرار." }],
          idempotencyKey: key(),
        })
      ).decided[0]
    ).toEqual({ itemId: item, decision: "deferred", approvedAmount: null });
    expect(
      (
        await chair().decideItems({
          roundId: app.roundId,
          items: [{ itemId: item, decision: "rejected", reasonAr: "لا يدخل البند في المنتج." }],
          idempotencyKey: key(),
        })
      ).decided[0].decision
    ).toBe("rejected");
  });

  it("البند المرفوض أو المؤجل بلا مبلغ ولا كمية، والمعتمد يلزمه مبلغ أكبر من صفر، والكمية لا تتجاوز المعروضة", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "appliance", description: "مكيفان", quantity: 2, quotedAmount: "4100" },
    ]);
    const [item] = app.itemIds;
    const withAmount = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [{ itemId: item, decision: "rejected", approvedAmount: 100, reasonAr: REASON }],
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(withAmount)).toEqual(["missing_data"]);
    expect(withAmount.message).toBe("البند المرفوض أو المؤجل بلا مبلغ.");
    expect(
      stopsOf(
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [{ itemId: item, decision: "deferred", approvedQuantity: 1, reasonAr: REASON }],
            idempotencyKey: key(),
          })
        )
      )
    ).toEqual(["missing_data"]);
    expect(
      stopsOf(
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [{ itemId: item, decision: "approved", reasonAr: REASON }],
            idempotencyKey: key(),
          })
        )
      )
    ).toEqual(["missing_data"]);
    expect(
      stopsOf(
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [approve(item, 0)],
            idempotencyKey: key(),
          })
        )
      )
    ).toEqual(["missing_data"]);
    expect(
      stopsOf(
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [approve(item, 4_100, { approvedQuantity: 3 })],
            idempotencyKey: key(),
          })
        )
      )
    ).toEqual(["amount_exceeds_presented"]);
    // سبب أقصر من عشرة أحرف، وبند مكرر في النداء نفسه: رفض المدخل.
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [{ itemId: item, decision: "rejected", reasonAr: "قصير" }],
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("BAD_REQUEST");
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [approve(item, 750), approve(item, 1_500)],
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("BAD_REQUEST");
    expect(await decidedEvents(app.id)).toHaveLength(0);
  });

  it("فصل الواجبات (القاعدة 12، غير قابلة للاستثناء): غير الرئيس والرئيس المتنحي والرئيس الدارس والطرف وعضو اللجنة والباحث كلهم FORBIDDEN", async () => {
    await setRule("15000");
    const item = { itemType: "renovation" as const, description: "ترميم", quotedAmount: "3750" };
    const app = await decided([item]);
    const input = (roundId: number, itemId: number) => ({
      roundId,
      items: [approve(itemId, 3_750)],
      idempotencyKey: key(),
    });
    // chair2 يحمل دور الرئيس بعضوية عضو: لا يدير الجولة.
    const notChair = await failure(chair2().decideItems(input(app.roundId, app.itemIds[0])));
    expect(notChair.code).toBe("FORBIDDEN");
    expect(stopsOf(notChair)).toEqual(["not_session_manager"]);
    // عضو اللجنة والباحث بلا committee.session.manage: الصلاحية.
    expect((await failure(member().decideItems(input(app.roundId, app.itemIds[0])))).code).toBe(
      "FORBIDDEN"
    );
    expect((await failure(researcher().decideItems(input(app.roundId, app.itemIds[0])))).code).toBe(
      "FORBIDDEN"
    );
    // الرئيس المتنحي في الجولة.
    await database.db.insert(deliberationParticipants).values({
      roundId: app.roundId,
      userId: seed.users.committee_chair,
      recusal: "declared",
      disclosureReason: "قرابة مع المتقدم",
      disclosedAt: now(),
    });
    const recused = await failure(chair().decideItems(input(app.roundId, app.itemIds[0])));
    expect(recused.code).toBe("FORBIDDEN");
    expect(stopsOf(recused)).toEqual(["recused"]);
    // الرئيس الدارس للطلب (القاعدة 7 داخل القاعدة 12).
    const studied = await decided([item], { assignedCaseWorkerId: seed.users.committee_chair });
    const studiedRefusal = await failure(
      chair().decideItems(input(studied.roundId, studied.itemIds[0]))
    );
    expect(studiedRefusal.code).toBe("FORBIDDEN");
    expect(stopsOf(studiedRefusal)).toEqual(["not_session_manager"]);
    // الرئيس طرف في الطلب (القاعدة 1).
    const party = await decided([item], { applicantUserId: seed.users.committee_chair });
    expect((await failure(chair().decideItems(input(party.roundId, party.itemIds[0])))).code).toBe(
      "FORBIDDEN"
    );
    for (const id of [app.id, studied.id, party.id])
      expect(await decidedEvents(id)).toHaveLength(0);
    expect((await itemRow(app.itemIds[0])).decision).toBe("pending");
  });

  it("الجولة المفتوحة وneeds_represent والملغاة والمعادة للدراسة مرفوضة، والجولة غير الموجودة NOT_FOUND", async () => {
    await setRule("15000");
    const item = { itemType: "renovation" as const, description: "ترميم", quotedAmount: "3750" };
    const message = "لا تُقرر البنود إلا بعد إغلاق جولة القرار بنتيجة.";
    const cases: Array<Partial<typeof deliberationRounds.$inferInsert>> = [
      { status: "open", outcome: null, resultCategory: null, closedAt: null, closedByUserId: null },
      { outcome: "needs_represent", resultCategory: "tie" },
      { status: "voided", outcome: null, voidedReason: "material_change" },
      { outcome: "returned_to_research" },
    ];
    for (const round of cases) {
      const app = await decided([item], { round });
      const refused = await failure(
        chair().decideItems({
          roundId: app.roundId,
          items: [approve(app.itemIds[0], 3_750)],
          idempotencyKey: key(),
        })
      );
      expect(refused.code, JSON.stringify(round)).toBe("BAD_REQUEST");
      expect(refused.message).toBe(message);
    }
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: 999_999,
            items: [approve(1, 3_750)],
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("NOT_FOUND");
  });

  it("قرار البنود في جولة غير جولة القرار الساري مرفوض: جولة decision_ready قديمة قبل إعادة الفتح، أو بلا قرار سارٍ", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم", quotedAmount: "3750" },
    ]);
    // جولة ثانية بعد إعادة العرض، والقرار الساري صار عليها، فالأولى قديمة.
    const second = await database.db.insert(deliberationRounds).values({
      applicationId: app.id,
      roundNumber: 2,
      committeeId,
      packageId: app.packageId,
      status: "closed",
      votePolicySnapshot: {},
      memberSnapshot: [{ userId: seed.users.committee_chair, memberRole: "chair" }],
      councilSize: 3,
      resultCategory: "majority",
      outcome: "decision_ready",
      openedByUserId: seed.users.committee_chair,
      openedAt: now(),
      closedAt: now(),
      closedByUserId: seed.users.committee_chair,
    });
    const secondId = Number(second[0].insertId);
    const decision = await database.db.insert(applicationDecisions).values({
      applicationId: app.id,
      policyVersionId: seed.policyVersionId,
      result: "approved",
      decisionReason: "قرار بديل.",
      decidedByUserId: seed.users.approval_authority,
      evaluationId: app.evaluationId,
      roundId: secondId,
      packageId: app.packageId,
      basis: "committee_vote",
    });
    await database.db
      .update(supportApplications)
      .set({ currentDecisionId: Number(decision[0].insertId) })
      .where(eq(supportApplications.id, app.id));
    const stale = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(app.itemIds[0], 3_750)],
        idempotencyKey: key(),
      })
    );
    expect(stale.code).toBe("BAD_REQUEST");
    expect(stale.message).toBe("لا تُقرر البنود إلا في جولة القرار الساري.");
    expect(
      (
        await chair().decideItems({
          roundId: secondId,
          items: [approve(app.itemIds[0], 3_750)],
          idempotencyKey: key(),
        })
      ).roundId
    ).toBe(secondId);
    const noDecision = await decided(
      [{ itemType: "renovation", description: "ترميم", quotedAmount: "3750" }],
      { skipDecision: true }
    );
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: noDecision.roundId,
            items: [approve(noDecision.itemIds[0], 3_750)],
            idempotencyKey: key(),
          })
        )
      ).message
    ).toBe("لا تُقرر البنود إلا في جولة القرار الساري.");
  });

  it("قرار اللجنة غير اعتماد (rejected وineligible وmore_information) لا تُقرر بنوده ولا يُكتب حدث، واعتماد الاستثناء يُقرر (القاعدة 13)", async () => {
    await setRule("15000");
    for (const result of ["rejected", "ineligible", "more_information"] as const) {
      const app = await decided(
        [{ itemType: "renovation", description: "ترميم", quotedAmount: "3750" }],
        { result }
      );
      for (const items of [
        [approve(app.itemIds[0], 3_750)],
        [{ itemId: app.itemIds[0], decision: "rejected" as const, reasonAr: REASON }],
      ]) {
        const refused = await failure(
          chair().decideItems({ roundId: app.roundId, items, idempotencyKey: key() })
        );
        expect(refused.code).toBe("BAD_REQUEST");
        expect(refused.message).toBe("لا تُقرر البنود إلا لطلب قررت اللجنة اعتماده.");
      }
      expect((await itemRow(app.itemIds[0])).decision).toBe("pending");
      expect(await decidedEvents(app.id)).toHaveLength(0);
      expect((await chair().package({ roundId: app.roundId })).itemDecision).toMatchObject({
        allowed: false,
        reasonAr: "لا تُقرر البنود إلا لطلب قررت اللجنة اعتماده.",
      });
    }
    const exception = await decided(
      [{ itemType: "renovation", description: "ترميم", quotedAmount: "3750" }],
      { result: "exception_approved" }
    );
    expect(
      (
        await chair().decideItems({
          roundId: exception.roundId,
          items: [approve(exception.itemIds[0], 3_750)],
          idempotencyKey: key(),
        })
      ).approvedTotal
    ).toBe("3750.00");
  });

  it("IDOR: بند لطلب آخر أو خارج حزمة الجولة أو مزال FORBIDDEN، ولا يُكتب شيء", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم", quotedAmount: "3750" },
    ]);
    const other = await decided([
      { itemType: "appliance", description: "ثلاجة", quotedAmount: "2250" },
    ]);
    const foreign = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(other.itemIds[0], 2_250)],
        idempotencyKey: key(),
      })
    );
    expect(foreign.code).toBe("FORBIDDEN");
    // بند أضيف بعد التجميد (ليس في itemsSummary).
    const late = Number(
      (
        await database.db.insert(applicationItems).values({
          applicationId: app.id,
          itemType: "furniture",
          description: "أثاث أضيف بعد التجميد",
          quotedAmount: "750",
          createdByUserId: seed.users.researcher,
        })
      )[0].insertId
    );
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [approve(late, 750)],
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    // بند مزال (بلا محو).
    await database.db
      .update(applicationItems)
      .set({
        removedAt: now(),
        removedByUserId: seed.users.researcher,
        removedReason: "أزيل بطلب المتقدم",
      })
      .where(eq(applicationItems.id, app.itemIds[0]));
    expect(
      (
        await failure(
          chair().decideItems({
            roundId: app.roundId,
            items: [approve(app.itemIds[0], 3_750)],
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect((await itemRow(other.itemIds[0])).decision).toBe("pending");
    expect(await decidedEvents(app.id)).toHaveLength(0);
  });

  it("قرار بعد T23 (المنحة proposed) مرفوض، وتصحيح قرار البنود قبل T23 بنداء ثانٍ: العمود القرار الأخير وحدثان بالقيمتين بالترتيب", async () => {
    await setRule("15000");
    const app = await decided([
      {
        itemType: "renovation",
        description: "ترميم",
        estimatedAmount: "16400",
        quotedAmount: "11900",
      },
    ]);
    const [item] = app.itemIds;
    await chair().decideItems({
      roundId: app.roundId,
      items: [approve(item, 11_300)],
      idempotencyKey: key(),
    });
    await chair().decideItems({
      roundId: app.roundId,
      items: [approve(item, 11_900)],
      idempotencyKey: key(),
    });
    expect((await itemRow(item)).approvedAmount).toBe("11900.00");
    const events = await decidedEvents(app.id);
    expect(
      events.map(
        event =>
          (event.metadata as { items: Array<{ approvedAmount: string | null }> }).items[0]
            .approvedAmount
      )
    ).toEqual(["11300.00", "11900.00"]);
    expect(events[0].metadata).toMatchObject({
      roundId: app.roundId,
      approvedTotal: "11300.00",
      items: [
        {
          itemId: item,
          decision: "approved",
          approvedQuantity: null,
          approvedAmount: "11300.00",
          reasonAr: REASON,
        },
      ],
    });
    expect(
      events.every(
        event =>
          event.actorUserId === seed.users.committee_chair && event.actorRole === "committee_chair"
      )
    ).toBe(true);
    // T23: المنحة proposed، فلا تصحيح بعده (الفحص 5).
    await database.db
      .update(supportApplications)
      .set({ grantStatus: "proposed" })
      .where(eq(supportApplications.id, app.id));
    const after = await failure(
      chair().decideItems({
        roundId: app.roundId,
        items: [approve(item, 11_700)],
        idempotencyKey: key(),
      })
    );
    expect(after.code).toBe("BAD_REQUEST");
    expect(after.message).toBe("قرار البنود قبل اقتراح المنفعة؛ يُعاد الاقتراح أولًا.");
    expect((await itemRow(item)).approvedAmount).toBe("11900.00");
    // المنحة cancelled (أُعيد الاقتراح): يعود القرار مسموحًا.
    await database.db
      .update(supportApplications)
      .set({ grantStatus: "cancelled" })
      .where(eq(supportApplications.id, app.id));
    expect(
      (
        await chair().decideItems({
          roundId: app.roundId,
          items: [approve(item, 11_700)],
          idempotencyKey: key(),
        })
      ).approvedTotal
    ).toBe("11700.00");
  });

  it("القرار لا يزيد dataRevision ولا يلغي الجولة ولا يغيّر بصمة الحزمة", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم", quotedAmount: "3750" },
    ]);
    const before = await appRow(app.id);
    await chair().decideItems({
      roundId: app.roundId,
      items: [approve(app.itemIds[0], 3_750)],
      idempotencyKey: key(),
    });
    const after = await appRow(app.id);
    expect(after.dataRevision).toBe(before.dataRevision);
    expect(after.stateVersion).toBe(before.stateVersion);
    const round = (
      await database.db
        .select()
        .from(deliberationRounds)
        .where(eq(deliberationRounds.id, app.roundId))
    )[0];
    expect(round).toMatchObject({ status: "closed", outcome: "decision_ready" });
    const pkg = (
      await database.db
        .select()
        .from(deliberationPackages)
        .where(eq(deliberationPackages.id, app.packageId))
    )[0];
    expect(pkg.contentHash).toBe(app.contentHash);
    expect(pkg.supersededAt).toBeNull();
  });

  it("تساوي الأثر عبر lockedApplicationWrite: الإعادة بالمفتاح نفسه تعيد النتيجة بلا حدث ثانٍ، وبمدخل آخر CONFLICT idempotency_conflict", async () => {
    await setRule("15000");
    const app = await decided([
      { itemType: "renovation", description: "ترميم", quotedAmount: "3750" },
    ]);
    const idempotencyKey = key();
    const input = { roundId: app.roundId, items: [approve(app.itemIds[0], 3_000)], idempotencyKey };
    const first = await chair().decideItems(input);
    const replay = await chair().decideItems(input);
    expect(replay).toEqual(first);
    expect(await decidedEvents(app.id)).toHaveLength(1);
    const conflict = await failure(
      chair().decideItems({ ...input, items: [approve(app.itemIds[0], 3_375)] })
    );
    expect(conflict.code).toBe("CONFLICT");
    expect(stopsOf(conflict)).toEqual(["idempotency_conflict"]);
    expect((await itemRow(app.itemIds[0])).approvedAmount).toBe("3000.00");
    expect(await decidedEvents(app.id)).toHaveLength(1);
  });

  it("ملاحظة nafaqa-minimum-amount في عرض الحزمة: committee.package يعيد amount.notes بها لعضو الجولة، والبنود وأعداد الأسرة من الحزمة المجمّدة", async () => {
    const outputs = {
      amount: {
        tableAmount: "1260.00",
        currency: "SAR",
        period: "monthly",
        tableId: "nafaqa_amount",
        pendingDecisionCode: "nafaqa-minimum-amount",
        decisionCodes: ["nafaqa-minimum-amount"],
        approvalTier: "standard",
        notes: [
          { code: "nafaqa-minimum-amount", blocking: false },
          { code: "income-government-support", blocking: false },
        ],
        multiplier: { concept: "dependents", count: 9 },
      },
      classification: null,
    };
    const app = await decided(
      [{ itemType: "appliance", description: "ثلاجة", quotedAmount: "2250" }],
      { outputs }
    );
    await database.db
      .update(deliberationPackages)
      .set({ householdSummary: { membersCount: 10, dependentsCount: 9, childrenCount: 7 } })
      .where(eq(deliberationPackages.id, app.packageId));
    const view = await member().package({ roundId: app.roundId });
    expect(view.package.amount).toEqual({
      tableAmount: "1260.00",
      approvalTier: "standard",
      outOfDomain: null,
      decisionCodes: ["nafaqa-minimum-amount"],
      notes: [
        { code: "nafaqa-minimum-amount", blocking: false },
        { code: "income-government-support", blocking: false },
      ],
    });
    expect(view.package.items).toEqual([
      expect.objectContaining({
        id: app.itemIds[0],
        itemType: "appliance",
        quotedAmount: "2250.00",
      }),
    ]);
    expect(view.package.household).toEqual({
      membersCount: 10,
      dependentsCount: 9,
      childrenCount: 7,
    });
    // قرارات البنود وسقف القاعدة لمدير الجولة وحده (كالمشاركين)، لا للعضو.
    expect("itemDecision" in view).toBe(false);
  });

  it("مدير الجولة يقرأ مع الحزمة حال قرار البنود: مسموح أم لا وسببه، وسقف القاعدة، والقرار القائم لكل بند بعد النداء", async () => {
    await setRule("15000");
    const app = await decided(
      [{ itemType: "renovation", description: "ترميم", quotedAmount: "3750" }],
      { recommendedAmount: "11250" }
    );
    const before = await chair().package({ roundId: app.roundId });
    expect(before.itemDecision).toEqual({
      allowed: true,
      reasonAr: null,
      capAmount: "15000.00",
      decisions: [],
    });
    await chair().decideItems({
      roundId: app.roundId,
      items: [approve(app.itemIds[0], 3_000)],
      idempotencyKey: key(),
    });
    const after = await chair().package({ roundId: app.roundId });
    expect(after.itemDecision?.decisions).toEqual([
      {
        itemId: app.itemIds[0],
        decision: "approved",
        approvedQuantity: null,
        approvedAmount: "3000.00",
        decisionReason: REASON,
      },
    ]);
    await database.db
      .update(supportApplications)
      .set({ grantStatus: "proposed" })
      .where(eq(supportApplications.id, app.id));
    expect((await chair().package({ roundId: app.roundId })).itemDecision).toMatchObject({
      allowed: false,
      reasonAr: "قرار البنود قبل اقتراح المنفعة؛ يُعاد الاقتراح أولًا.",
    });
  });
});
