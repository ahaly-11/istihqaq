/**
 * سجل القرارات المؤسسية على MySQL حقيقية («decisionRegister»).
 * القراءة لحامل policy.read أو governance.read، والتحرير لمسؤول السياسة بلا حجب ولا حالة، والحسم وتغيير الحجب لصاحب الاعتماد
 * غير من أنشأ البند أو حرره آخر مرة، مع أثر في systemAuditEvents وإشعار register_resolved بلا تكرار.
 */
import { DECISION_TITLES_AR } from "@shared/decisionTitles";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import {
  institutionalDecisionEvents,
  institutionalDecisions,
  systemAuditEvents,
  userNotifications,
  userRoles,
  users,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "../_core/trpc";
import { DECISION_REGISTER_SEEDS, DEFAULT_APPROVAL_DATE } from "../domain/decisionRegister";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { seedDecisionRegister } from "../../scripts/seed-decision-register";
import { decisionRegisterRouter } from "./decisionRegister";

function context(id: number, roles: Role[]): TrpcContext {
  return {
    user: {
      id,
      openId: `register-${id}`,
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
  };
}

const draft = (code: string, extra: Record<string, unknown> = {}) => ({
  code,
  titleAr: "بند تجريبي",
  questionAr: "ما الحكم في هذه المسألة؟",
  safeConductAr: "لا أتمتة حتى الحسم.",
  affectedAreas: ["test.area"],
  ownerLabel: "صاحب السياسة في الجهة",
  sourceRef: "tpl.test.1",
  ...extra,
});
/** الحسم يسري من لحظة حفظه في (لا أثر رجعي ولا سريان مؤجل). */
const inForceNow = () => new Date();

describeWithMysql("سجل القرارات المؤسسية: القراءة والتحرير والحسم", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let dual: number;
  const caller = (id: number, roles: Role[]) =>
    decisionRegisterRouter.createCaller(context(id, roles));
  const officer = () => caller(seed.users.policy_officer, ["policy_officer"]);
  const authority = () => caller(seed.users.approval_authority, ["approval_authority"]);
  const authority2 = () => caller(seed.users.authority2, ["approval_authority"]);
  const dualCaller = () => caller(dual, ["policy_officer", "approval_authority"]);
  /** تحرير بند موجود كما تفعل الواجهة: بآخر حدث رآه المحرر في لقطة البند نفسها. */
  const edit = async (
    who: ReturnType<typeof caller>,
    code: string,
    extra: Record<string, unknown> = {}
  ) =>
    who.upsert({
      ...draft(code, extra),
      basedOnEventId: (await who.get({ code })).item.latestEventId ?? 0,
    });
  const row = async (code: string) =>
    (
      await database.db
        .select()
        .from(institutionalDecisions)
        .where(eq(institutionalDecisions.code, code))
    )[0];
  const eventsOf = async (code: string) =>
    database.db
      .select()
      .from(institutionalDecisionEvents)
      .where(eq(institutionalDecisionEvents.decisionId, (await row(code)).id));

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    const created = await database.db.insert(users).values({
      openId: `register_dual_${Date.now()}`,
      name: "مسؤول سياسة وصاحب اعتماد",
      role: "staff",
      loginMethod: "password",
    });
    dual = Number(created[0].insertId);
    await database.db.insert(userRoles).values([
      { userId: dual, role: "policy_officer" },
      { userId: dual, role: "approval_authority" },
    ]);
    await seedDecisionRegister(database.db);
  });

  it("البذور: كل الرموز مرة واحدة بلا منشئ ولا محرر، مع حدث إنشاء لكل بند، والتشغيل الثاني لا يغيّر شيئًا", async () => {
    const rows = await database.db.select().from(institutionalDecisions);
    expect(rows).toHaveLength(DECISION_REGISTER_SEEDS.length);
    expect(
      rows.every(
        item =>
          item.createdByUserId === null &&
          item.updatedByUserId === null &&
          item.approvedByUserId === null
      )
    ).toBe(true);
    expect(await database.db.select().from(institutionalDecisionEvents)).toHaveLength(
      DECISION_REGISTER_SEEDS.length
    );
    await edit(officer(), "voting-more-info-tie", { titleAr: "التعادل في طلب المعلومات (محرر)" });
    const second = await seedDecisionRegister(database.db);
    expect(second.inserted).toEqual([]);
    expect(second.existing).toHaveLength(DECISION_REGISTER_SEEDS.length);
    expect((await row("voting-more-info-tie")).titleAr).toBe("التعادل في طلب المعلومات (محرر)");
    expect(await row("income-government-support")).toMatchObject({
      status: "pending_confirmation",
      blocksAutomation: 1,
    });
    expect((await row("completion-and-appeal-terms")).effectiveFrom?.toISOString()).toBe(
      "2025-12-31T21:00:00.000Z"
    );
    // محسومة بلا معتمد داخل المنصة، وتسري من يوم القرار.
    for (const code of [
      "nafaqa-minimum-amount",
      "nafaqa-multiplier",
      "rent-presentation-gate",
      "rent-cap",
      "rent-half-order",
    ]) {
      const decided = await row(code);
      expect(decided, code).toMatchObject({
        status: "resolved",
        blocksAutomation: 0,
        approvedByUserId: null,
        resolvedValue: { setOn: "2026-01-01" },
      });
      expect(decided.approvedAt?.toISOString(), code).toBe(DEFAULT_APPROVAL_DATE.toISOString());
      expect(decided.effectiveFrom?.toISOString(), code).toBe(DEFAULT_APPROVAL_DATE.toISOString());
    }
  });

  it("القراءة لحامل policy.read أو governance.read بإسقاط سماح؛ المتقدم ومدير النظام والمالية ممنوعون", async () => {
    const list = await caller(seed.users.researcher, ["researcher"]).list();
    expect(list.items).toHaveLength(DECISION_REGISTER_SEEDS.length);
    expect(list.counts).toMatchObject({ total: DECISION_REGISTER_SEEDS.length, superseded: 0 });
    // البنود المحسومة بقيمة مبدئية تنتظر تأكيد الجهة.
    expect(list.counts.pending_confirmation).toBe(
      DECISION_REGISTER_SEEDS.filter(seed => seed.status === "pending_confirmation").length
    );
    expect(list.counts.pending_confirmation).toBeGreaterThanOrEqual(3);
    expect(list.viewer).toEqual({ canEdit: false, canApprove: false });
    const item = list.items.find(entry => entry.code === "income-government-support")!;
    expect(Object.keys(item).sort()).toEqual([
      "affectedAreas",
      "approvalBlockedReason",
      "approvalSodNote",
      "approvedAt",
      "approvedBy",
      "blocking",
      "blocksAutomation",
      "code",
      "createdAt",
      "createdBy",
      "editBlockedReason",
      "effectiveFrom",
      "id",
      "latestEventId",
      "ownerLabel",
      "questionAr",
      "resolutionAr",
      "resolvedValue",
      "safeConductAr",
      "sourceRef",
      "status",
      "statusLabelAr",
      "supersededByCode",
      "supersedesCode",
      "titleAr",
      "updatedAt",
      "updatedBy",
    ]);
    expect(item).toMatchObject({
      blocking: true,
      statusLabelAr: "بانتظار التأكيد",
      createdBy: null,
      approvalBlockedReason: null,
      approvalSodNote: null,
    });
    expect(list.items.find(entry => entry.code === "nafaqa-minimum-amount")).toMatchObject({
      status: "resolved",
      blocking: false,
      editBlockedReason: expect.stringContaining("محسوم"),
    });
    const filtered = await caller(seed.users.auditor, ["auditor"]).list({ status: "open" });
    expect(filtered.items.every(entry => entry.status === "open")).toBe(true);
    expect(filtered.items.length).toBe(list.counts.open);
    await expect(
      caller(seed.users.committee_member, ["committee_member"]).get({
        code: "voting-more-info-tie",
      })
    ).resolves.toMatchObject({ item: { code: "voting-more-info-tie", blocking: true } });
    for (const [id, roles] of [
      [seed.users.applicant, ["applicant"]],
      [seed.users.system_admin, ["system_admin"]],
      [seed.users.finance, ["finance"]],
    ] as Array<[number, Role[]]>) {
      await expect(caller(id, roles).list()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: FORBIDDEN_PERMISSION_MESSAGE,
      });
    }
    await expect(officer().get({ code: "probe-99" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(officer().history({ code: "probe-99" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("upsert: إنشاء بند مفتوح يحجب افتراضيًا ويسجل أول وآخر محرر، وتحرير بفرق الحقول المتغيرة وحدها، والتكرار لا يكتب حدثًا", async () => {
    const created = await officer().upsert(draft("probe-99-test"));
    expect(created).toMatchObject({ created: true, changed: true });
    expect(await row("probe-99-test")).toMatchObject({
      status: "open",
      blocksAutomation: 1,
      createdByUserId: seed.users.policy_officer,
      updatedByUserId: seed.users.policy_officer,
    });
    await expect(officer().upsert(draft("probe-99-test"))).resolves.toMatchObject({
      changed: false,
    });
    const { item, latestEventId } = await officer().get({ code: "voting-more-info-tie" });
    expect(item.createdBy).toBeNull();
    const edited = await caller(seed.users.policy_officer, ["policy_officer"]).upsert({
      ...draft("voting-more-info-tie"),
      titleAr: DECISION_TITLES_AR["voting-more-info-tie"],
      basedOnEventId: latestEventId!,
    });
    expect(edited.changed).toBe(true);
    const after = await row("voting-more-info-tie");
    expect(after).toMatchObject({
      updatedByUserId: seed.users.policy_officer,
      createdByUserId: null,
      blocksAutomation: 1,
      status: "open",
    });
    const editEvent = (await eventsOf("voting-more-info-tie")).find(
      event => event.action === "edited"
    )!;
    expect(Object.keys(editEvent.after as object).sort()).toEqual(
      ["affectedAreas", "ownerLabel", "questionAr", "safeConductAr", "sourceRef"].sort()
    );
    // basedOnEventId قديم: لا كتابة فوق تعديل لم يره المحرر.
    await expect(
      officer().upsert({
        ...draft("voting-more-info-tie", { questionAr: "سؤال آخر مختلف" }),
        basedOnEventId: latestEventId!,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const history = await officer().history({ code: "voting-more-info-tie" });
    expect(history.events.map(event => event.action)).toEqual(["created", "edited"]);
    expect(history.events[0].actorName).toBe("البذور الأولية للسجل");
    expect(history.events[1].actorName).toBe("بذرة policy_officer");
  });

  it("upsert لا يقبل blocksAutomation ولا الحالة، ولا يعدّل بندًا محسومًا، ومنعه عن صاحب الاعتماد", async () => {
    await expect(
      officer().upsert({ ...draft("voting-more-info-tie"), blocksAutomation: false } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      officer().upsert({ ...draft("voting-more-info-tie"), status: "resolved" } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(officer().upsert(draft("completion-and-appeal-terms"))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringContaining("بندًا جديدًا"),
    });
    await expect(authority().upsert(draft("voting-more-info-tie"))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
    await expect(
      officer().resolve({
        code: "voting-more-info-tie",
        resolutionAr: "حسم من مسؤول السياسة",
        effectiveFrom: inForceNow(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    expect((await row("voting-more-info-tie")).updatedByUserId).toBeNull();
  });

  it("إشعار الحسم يحمل عنوان البند المحفوظ لا رمزه: بند جديد خارج البذور يظهر بعنوانه", async () => {
    await officer().upsert(draft("e2e-title-check", { titleAr: "بند عنوانه محفوظ في السجل" }));
    await authority().resolve({
      code: "e2e-title-check",
      resolutionAr: "حُسم البند في الاختبار.",
      effectiveFrom: inForceNow(),
    });
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.kind, "register_resolved"));
    expect(notes.length).toBeGreaterThan(0);
    expect(
      notes.every(
        note =>
          note.body.includes("بند عنوانه محفوظ في السجل") && !note.body.includes("e2e-title-check")
      )
    ).toBe(true);
  });

  it("resolve: صاحب الاعتماد يحسم بندًا حرره غيره، مع حدث وأثر تدقيق وإشعار لمسؤولي السياسة وبقية أصحاب الاعتماد بلا تكرار", async () => {
    await edit(officer(), "voting-more-info-tie", { titleAr: "التعادل في طلب المعلومات" });
    const effectiveFrom = inForceNow();
    const result = await authority().resolve({
      code: "voting-more-info-tie",
      resolutionAr: "التعادل في طلب المعلومات يُعاد عرضه.",
      resolvedValue: { moreInformationTieRule: "procedural_no_vote" },
      effectiveFrom,
    });
    expect(result).toMatchObject({ recorded: true, supersededCode: null });
    const resolved = await row("voting-more-info-tie");
    expect(resolved).toMatchObject({
      status: "resolved",
      blocksAutomation: 0,
      approvedByUserId: seed.users.approval_authority,
      resolutionAr: "التعادل في طلب المعلومات يُعاد عرضه.",
      resolvedValue: { moreInformationTieRule: "procedural_no_vote" },
      updatedByUserId: seed.users.policy_officer,
    });
    expect(resolved.effectiveFrom?.getTime()).toBe(
      Math.floor(effectiveFrom.getTime() / 1000) * 1000
    );
    const audits = await database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "institutional_decision_resolved"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorUserId: seed.users.approval_authority,
      entityType: "institutional_decision",
      entityId: resolved.id,
      metadata: { code: "voting-more-info-tie", actorRole: "approval_authority" },
    });
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.kind, "register_resolved"));
    const recipients = notes.map(note => note.recipientUserId).sort((a, b) => a - b);
    expect(recipients).toEqual(
      [seed.users.policy_officer, seed.users.authority2, dual].sort((a, b) => a - b)
    );
    expect(
      notes.every(
        note =>
          note.audience === "staff" &&
          note.applicationId === null &&
          note.actionPath === "/admin/decisions" &&
          note.sentAt !== null &&
          note.body.includes("«التعادل في طلب المعلومات»") &&
          !note.body.includes("voting-more-info-tie")
      )
    ).toBe(true);
    expect(notes.find(note => note.recipientUserId === seed.users.authority2)!.dedupeKey).toBe(
      `register:voting-more-info-tie:${result.eventId}:${seed.users.authority2}`
    );
    // ضغطة ثانية بالنص نفسه: لا حدث ولا إشعار جديد. وصاحب اعتماد آخر لا يعيد الحسم.
    await expect(
      authority().resolve({
        code: "voting-more-info-tie",
        resolutionAr: "التعادل في طلب المعلومات يُعاد عرضه.",
        effectiveFrom,
      })
    ).resolves.toMatchObject({ recorded: false });
    await expect(
      authority2().resolve({
        code: "voting-more-info-tie",
        resolutionAr: "حسم مختلف للبند نفسه.",
        effectiveFrom,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      await database.db
        .select()
        .from(userNotifications)
        .where(eq(userNotifications.kind, "register_resolved"))
    ).toHaveLength(3);
    expect(
      (await eventsOf("voting-more-info-tie")).filter(event => event.action === "status_changed")
    ).toHaveLength(1);
    await expect(officer().upsert(draft("voting-more-info-tie"))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });

  it("فصل الواجبات: لا يحسم البند ولا يغيّر حجبه من حرره آخر مرة أو أنشأه، والبذور لا تُعد تعارضًا", async () => {
    await edit(dualCaller(), "voting-abstention", { titleAr: "الامتناع والاعتذار (محرر)" });
    await expect(
      dualCaller().resolve({
        code: "voting-abstention",
        resolutionAr: "حسم بيد من حرره",
        effectiveFrom: inForceNow(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("حرر") });
    await expect(
      dualCaller().setBlocking({
        code: "voting-abstention",
        blocksAutomation: true,
        reason: "تغيير بيد من حرره",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const list = await dualCaller().list();
    expect(
      list.items.find(entry => entry.code === "voting-abstention")!.approvalBlockedReason
    ).toContain("حرر");
    expect(
      list.items.find(entry => entry.code === "voting-incomplete")!.approvalBlockedReason
    ).toBeNull();
    // بعد تحرير شخص آخر يبقى المنشئ ممنوعًا.
    await dualCaller().upsert(draft("probe-99-dual"));
    await edit(officer(), "probe-99-dual", { titleAr: "بند حرره مسؤول آخر" });
    await expect(
      dualCaller().resolve({
        code: "probe-99-dual",
        resolutionAr: "حسم بيد من أنشأه",
        effectiveFrom: inForceNow(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("أنشأ") });
    await expect(
      authority().resolve({
        code: "voting-abstention",
        resolutionAr: "حسم مستقل للبند",
        effectiveFrom: inForceNow(),
      })
    ).resolves.toMatchObject({ recorded: true });
    // البذرة بلا محرر يحسمها أي صاحب اعتماد.
    await expect(
      dualCaller().resolve({
        code: "voting-incomplete",
        resolutionAr: "حسم بذرة لم يحررها أحد",
        effectiveFrom: inForceNow(),
      })
    ).resolves.toMatchObject({ recorded: true });
  });

  it("لا حسم بأثر رجعي، ولا حسم لبند مستبدل أو غير موجود", async () => {
    await expect(
      authority().resolve({
        code: "voting-more-info-tie",
        resolutionAr: "حسم بأثر رجعي",
        effectiveFrom: new Date(Date.now() - 2 * 24 * 3600 * 1000),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("أثر رجعي") });
    await expect(
      authority().resolve({
        code: "probe-98",
        resolutionAr: "حسم بند غير موجود",
        effectiveFrom: inForceNow(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await row("voting-more-info-tie")).status).toBe("open");
  });

  it("الاستبدال: بند جديد يحل محل بند محسوم، فيصير القديم مستبدلًا عند حسم الجديد، ولا يحل محل بند مفتوح", async () => {
    await expect(
      officer().upsert(draft("completion-terms-r2", { supersedesCode: "voting-more-info-tie" }))
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await officer().upsert(
      draft("completion-terms-r2", {
        titleAr: "مدد الاستكمال (مراجعة)",
        supersedesCode: "completion-and-appeal-terms",
      })
    );
    expect((await row("completion-and-appeal-terms")).status).toBe("resolved");
    await expect(
      officer().upsert(
        draft("completion-terms-r2", {
          titleAr: "مدد الاستكمال (مراجعة)",
          supersedesCode: "nafaqa-minimum-amount",
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const result = await authority().resolve({
      code: "completion-terms-r2",
      resolutionAr: "مهلة استكمال 45 يومًا.",
      effectiveFrom: inForceNow(),
    });
    expect(result).toMatchObject({ recorded: true, supersededCode: "completion-and-appeal-terms" });
    expect(await row("completion-and-appeal-terms")).toMatchObject({ status: "superseded" });
    expect(
      await database.db
        .select()
        .from(systemAuditEvents)
        .where(eq(systemAuditEvents.eventType, "institutional_decision_superseded"))
    ).toHaveLength(1);
    const { item } = await officer().get({ code: "completion-and-appeal-terms" });
    expect(item).toMatchObject({
      status: "superseded",
      supersededByCode: "completion-terms-r2",
      editBlockedReason: expect.stringContaining("مستبدل"),
    });
    expect((await officer().get({ code: "completion-terms-r2" })).item.supersedesCode).toBe(
      "completion-and-appeal-terms"
    );
    await expect(
      authority().setBlocking({
        code: "completion-and-appeal-terms",
        blocksAutomation: true,
        reason: "إعادة حجب بند مستبدل",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("نموذج «بند جديد» لا يكتب فوق بند موجود: رمز موجود بلا basedOnEventId يُرفض (CONFLICT)، وتكرار الإنشاء نفسه لا يكتب شيئًا", async () => {
    // بانتظار التأكيد مفتوح: قابلان للتحرير، فالرفض من نموذج «بند جديد» لا من حالة البند. (والمحسوم كـ nafaqa-minimum-amount يرفضه التحرير أصلًا.)
    const before = await row("income-government-support");
    const beforeEvents = (await eventsOf("income-government-support")).length;
    await expect(
      officer().upsert(draft("income-government-support", { titleAr: "عنوان يكتب فوق البند" }))
    ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("مستعمل") });
    await expect(officer().upsert(draft("voting-more-info-tie"))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await row("income-government-support")).toEqual(before);
    expect(await eventsOf("income-government-support")).toHaveLength(beforeEvents);
    await expect(
      officer().upsert(draft("nafaqa-minimum-amount", { titleAr: "عنوان يكتب فوق البند" }))
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringContaining("محسوم"),
    });
    await officer().upsert(draft("probe-99-new"));
    await expect(officer().upsert(draft("probe-99-new"))).resolves.toMatchObject({
      created: false,
      changed: false,
      eventId: null,
    });
    await expect(
      officer().upsert({ ...draft("probe-97-missing"), basedOnEventId: 1 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("الحماية من الكتابة فوق تعديل أحدث: آخر حدث يأتي مع كل بند في القائمة، ولقطة قديمة من القائمة تُرفض بعد تحرير زميل", async () => {
    const stale = (await officer().list()).items.find(
      entry => entry.code === "voting-more-info-tie"
    )!;
    expect(stale.latestEventId).toEqual(expect.any(Number));
    expect((await officer().get({ code: "voting-more-info-tie" })).latestEventId).toBe(
      stale.latestEventId
    );
    await caller(seed.users.policy_officer, ["policy_officer"]).upsert({
      ...draft("voting-more-info-tie", { titleAr: "تحرير الزميل الأول" }),
      basedOnEventId: stale.latestEventId!,
    });
    await expect(
      officer().upsert({
        ...draft("voting-more-info-tie", { titleAr: "تحرير من لقطة قديمة" }),
        basedOnEventId: stale.latestEventId!,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row("voting-more-info-tie")).titleAr).toBe("تحرير الزميل الأول");
    const fresh = (await officer().list()).items.find(
      entry => entry.code === "voting-more-info-tie"
    )!;
    expect(fresh.latestEventId).toBeGreaterThan(stale.latestEventId!);
  });

  /**
   * يحقن تحرير زميل (مُلتزَمًا على اتصال آخر) بعد أول جملة SELECT على institutional_decisions ينفذها الموجّه، أي في أسوأ
   * لحظة بين قراءة المحتوى وأي قراءة لاحقة. latestEventId يجب أن يبقى أساس المحتوى المعروض، فيُرفض الحفظ منه (CONFLICT).
   */
  const withEditInjectedAfterFirstRead = async <T>(
    code: string,
    titleAr: string,
    read: () => Promise<T>
  ): Promise<T> => {
    const { getDb } = await import("../db");
    // عميل الوعود الذي ينفذ به drizzle جمل الموجّه خارج المعاملات (‎$client هو مجمع الاستدعاءات الأصلي).
    const client = (
      (await getDb()) as unknown as {
        session: { client: { query: (...args: unknown[]) => Promise<unknown> } };
      }
    ).session.client;
    const original = client.query;
    let injected = false;
    client.query = async function (this: unknown, ...args: unknown[]) {
      const result = await original.apply(this, args);
      const text =
        typeof args[0] === "string" ? args[0] : ((args[0] as { sql?: string })?.sql ?? "");
      if (!injected && /^\s*select/i.test(text) && /from `institutional_decisions`/.test(text)) {
        injected = true;
        const target = await row(code);
        const [latest] = await database.db
          .select({ id: institutionalDecisionEvents.id })
          .from(institutionalDecisionEvents)
          .where(eq(institutionalDecisionEvents.decisionId, target.id))
          .orderBy(desc(institutionalDecisionEvents.id))
          .limit(1);
        await database.db.transaction(async tx => {
          await tx
            .update(institutionalDecisions)
            .set({ titleAr, updatedByUserId: seed.users.policy_officer })
            .where(eq(institutionalDecisions.id, target.id));
          await tx.insert(institutionalDecisionEvents).values({
            decisionId: target.id,
            actorUserId: seed.users.policy_officer,
            action: "edited",
            before: { titleAr: target.titleAr },
            after: { titleAr },
          });
        });
        expect(latest).toBeDefined();
      }
      return result;
    };
    try {
      return await read();
    } finally {
      client.query = original;
    }
  };

  it("ثابت اللقطة: تحرير زميل يقع بين قراءات list أو get لا يجمع محتوى قديمًا مع حدثه الأحدث، فالحفظ من تلك اللقطة يُرفض", async () => {
    const before = await row("voting-more-info-tie");
    const listed = await withEditInjectedAfterFirstRead(
      "voting-more-info-tie",
      "تحرير الزميل أثناء القراءة",
      () => officer().list()
    );
    const stale = listed.items.find(entry => entry.code === "voting-more-info-tie")!;
    expect(stale.titleAr).toBe(before.titleAr);
    await expect(
      officer().upsert({
        ...draft("voting-more-info-tie", { titleAr: "حفظ من لقطة القائمة" }),
        basedOnEventId: stale.latestEventId ?? 0,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row("voting-more-info-tie")).titleAr).toBe("تحرير الزميل أثناء القراءة");

    const got = await withEditInjectedAfterFirstRead(
      "voting-more-info-tie",
      "تحرير ثانٍ أثناء القراءة",
      () => officer().get({ code: "voting-more-info-tie" })
    );
    expect(got.item.titleAr).toBe("تحرير الزميل أثناء القراءة");
    expect(got.latestEventId).toBe(got.item.latestEventId);
    await expect(
      officer().upsert({
        ...draft("voting-more-info-tie", { titleAr: "حفظ من لقطة البند" }),
        basedOnEventId: got.latestEventId ?? 0,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row("voting-more-info-tie")).titleAr).toBe("تحرير ثانٍ أثناء القراءة");
    // ومن لقطة سليمة بعد ذلك يمر الحفظ.
    await expect(
      edit(officer(), "voting-more-info-tie", { titleAr: "حفظ من لقطة سليمة" })
    ).resolves.toMatchObject({
      changed: true,
    });
  });

  it("لا سريان مؤجل: الحسم بتاريخ لاحق يُرفض فلا يرتفع الحجب ولا يُستبدل البند القديم قبل موعده", async () => {
    await officer().upsert(
      draft("completion-terms-r3", { supersedesCode: "completion-and-appeal-terms" })
    );
    const later = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    await expect(
      authority().resolve({
        code: "voting-more-info-tie",
        resolutionAr: "حسم يسري لاحقًا",
        effectiveFrom: later,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("مؤجل") });
    await expect(
      authority().resolve({
        code: "completion-terms-r3",
        resolutionAr: "حسم بديل يسري لاحقًا",
        effectiveFrom: later,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await row("voting-more-info-tie")).toMatchObject({
      status: "open",
      blocksAutomation: 1,
      approvedByUserId: null,
    });
    expect((await row("completion-and-appeal-terms")).status).toBe("resolved");
    const item = (await authority().list()).items.find(
      entry => entry.code === "voting-more-info-tie"
    )!;
    expect(item.blocking).toBe(true);
  });

  it("setBlocking: صاحب الاعتماد يغيّر الحجب بسبب مكتوب وأثر تدقيق، والتكرار لا يكتب، والمحسوم لا يتغير حجبه", async () => {
    await expect(
      authority().setBlocking({
        code: "voting-abstention",
        blocksAutomation: true,
        reason: "يحجب حتى يُحسم الامتناع",
      })
    ).resolves.toMatchObject({ changed: true });
    expect(await row("voting-abstention")).toMatchObject({
      blocksAutomation: 1,
      updatedByUserId: null,
    });
    await expect(
      authority().setBlocking({
        code: "voting-abstention",
        blocksAutomation: true,
        reason: "يحجب حتى يُحسم الامتناع",
      })
    ).resolves.toMatchObject({ changed: false });
    const audits = await database.db
      .select()
      .from(systemAuditEvents)
      .where(
        and(
          eq(systemAuditEvents.eventType, "institutional_decision_blocking_changed"),
          eq(systemAuditEvents.actorUserId, seed.users.approval_authority)
        )
      );
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata).toMatchObject({
      code: "voting-abstention",
      blocksAutomation: true,
      reason: "يحجب حتى يُحسم الامتناع",
    });
    await expect(
      authority().setBlocking({
        code: "completion-and-appeal-terms",
        blocksAutomation: true,
        reason: "حجب بند محسوم",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      officer().setBlocking({
        code: "voting-abstention",
        blocksAutomation: false,
        reason: "رفع الحجب بيد المحرر",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    await expect(
      authority().setBlocking({
        code: "voting-abstention",
        blocksAutomation: false,
        reason: "قصير",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("حسمان متزامنان للبند نفسه من صاحبي اعتماد: يُسجل واحد فقط", async () => {
    const effectiveFrom = inForceNow();
    const outcomes = await Promise.allSettled([
      authority().resolve({
        code: "voting-council-size",
        resolutionAr: "الحسم الأول للمجلس",
        effectiveFrom,
      }),
      authority2().resolve({
        code: "voting-council-size",
        resolutionAr: "الحسم الثاني للمجلس",
        effectiveFrom,
      }),
    ]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect(
      (outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      (await eventsOf("voting-council-size")).filter(event => event.action === "status_changed")
    ).toHaveLength(1);
  });

  // انحدار: أداة البذر (dist/seed-decision-register.js في صورة الإنتاج) كانت تطبع «Cannot read properties of undefined (reading 'catch')»
  // وتخرج بالرمز 1 بعد بذر ناجح، لأن drizzle(DATABASE_URL) ينشئ مجمع mysql2 بواجهة الاستدعاء الراجع فلا تعيد end() وعدًا. الأمر يُشغَّل كما هو.
  it("أمر البذر من سطر الأوامر يخرج بالرمز 0 بعد النجاح ويغلق المجمع بلا خطأ (والتشغيل التجريبي --dry-run كذلك)", () => {
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.resolve(import.meta.dirname, "..", "..", "scripts", "seed-decision-register.ts"),
          ...args,
        ],
        { env: { ...process.env, DATABASE_URL: database.url }, encoding: "utf8", timeout: 120_000 }
      );
    const seeded = run();
    expect(seeded.stderr).not.toMatch(/Cannot read|TypeError/);
    expect(seeded.stdout).toContain(
      `أُدرج 0 بندًا في سجل القرارات، وبقي ${DECISION_REGISTER_SEEDS.length} بندًا موجودًا دون تغيير.`
    );
    expect(seeded.status).toBe(0);
    const dry = run("--dry-run");
    expect(dry.stdout).toContain("كل بنود السجل موجودة؛ لا شيء يُدرج.");
    expect(dry.status).toBe(0);
  }, 240_000);
});
