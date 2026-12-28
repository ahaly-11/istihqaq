/**
 * موجّه workflow على MySQL حقيقية: الإسقاط لكل نطاق بقائمة سماح، واختبار IDOR لكل إجراء يأخذ معرّف طلب
 * والتبويبات بالمؤشر.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { applicationDeadlines, applicationEvents, supportApplications } from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import {
  APPLICANT_DEADLINE_KEYS,
  APPLICANT_EVENT_KEYS,
  COMMITTEE_EVENT_KEYS,
  COMMITTEE_QUEUE_ROW_KEYS,
  keyPaths,
} from "@shared/workflow/projections";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowRouter } from "./workflow";

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `w-${id}`,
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
const topKeys = (rows: readonly object[]) =>
  Array.from(new Set(rows.flatMap(row => Object.keys(row)))).sort();

describeWithMysql("موجّه workflow: الإسقاط والنطاق وقوائم العمل", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const caller = (id: number, roles: Role[]) => workflowRouter.createCaller(ctxFor(id, roles));
  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
  });

  const createApp = async (patch: Partial<typeof supportApplications.$inferInsert> = {}) => {
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `SUP-W-${randomUUID().slice(0, 8)}`,
      applicantUserId: seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم" },
      verifiedData: { secret: "سري" },
      state: "submitted",
      requestStatus: "submitted",
      ...patch,
    });
    return Number(created[0].insertId);
  };
  const addEvent = (
    applicationId: number,
    eventType: string,
    visibility: "staff" | "applicant",
    extra: Partial<typeof applicationEvents.$inferInsert> = {}
  ) =>
    database.db.insert(applicationEvents).values({
      applicationId,
      actorUserId: seed.users.researcher,
      eventType,
      message: "ملاحظة داخلية للموظفين",
      metadata: { internal: true },
      visibility,
      applicantMessage: visibility === "applicant" ? "استلمنا طلبك." : null,
      axesBefore: {
        request: "draft",
        verification: "not_started",
        eligibility: "undetermined",
        deliberation: "not_required",
        grant: "undetermined",
        funding: "unallocated",
        payment: "not_created",
        appeal: "none",
      },
      axesAfter: {
        request: "submitted",
        verification: "not_started",
        eligibility: "undetermined",
        deliberation: "not_required",
        grant: "undetermined",
        funding: "unallocated",
        payment: "not_created",
        appeal: "none",
      },
      idempotencyActor: "u:1",
      idempotencyKey: randomUUID(),
      inputHash: "a".repeat(64),
      ...extra,
    });

  it("available: المتقدم يرى السحب لطلبه، والباحث يرى بطاقات الدراسة، والطرف الموظف لا يرى بطاقات الموظفين، وIDOR يُرفض", async () => {
    const id = await createApp();
    const applicantKeys = (
      await caller(seed.users.applicant, ["applicant"]).available({ applicationId: id })
    ).map(item => item.key);
    expect(applicantKeys).toEqual(["withdraw"]);
    const researcherKeys = (
      await caller(seed.users.researcher, ["researcher"]).available({ applicationId: id })
    )
      .map(item => item.key)
      .sort();
    expect(researcherKeys).toEqual(["apply_policy", "request_completion", "start_verification"]);
    await expect(
      caller(seed.users.otherApplicant, ["applicant"]).available({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(seed.users.committee_member, ["committee_member"]).available({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(seed.users.applicant, ["applicant"]).available({ applicationId: 987654321 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const proxied = await createApp({
      submittedByUserId: seed.users.researcher2,
      applicantUserId: seed.users.otherApplicant,
    });
    expect(
      await caller(seed.users.researcher2, ["researcher", "proxy_applicant"]).available({
        applicationId: proxied,
      })
    ).toEqual([{ key: "withdraw", code: "T03", labelAr: "سحب الطلب", actor: "applicant_party" }]);
    const incomplete = await createApp({
      verificationStatus: "incomplete",
      state: "awaiting_documents",
    });
    expect(
      (await caller(seed.users.applicant, ["applicant"]).available({ applicationId: incomplete }))
        .map(item => item.key)
        .sort()
    ).toEqual(["provide_completion", "withdraw"]);
  });

  it("timeline: المتقدم أحداثه المسموحة برسالتها الآمنة فقط، واللجنة أحداث القرار بلا نص، والموظف كاملة مع فروق المحاور بلا مفاتيح منع التكرار", async () => {
    const id = await createApp({
      state: "ready_for_committee",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "in_preparation",
    });
    await addEvent(id, "submitted", "applicant");
    await addEvent(id, "verified_data_updated", "staff");
    await addEvent(id, "decision_reopened", "applicant", {
      applicantMessage: "أُعيد فتح قرار طلبك للمراجعة الموثقة.",
    });
    const applicantView = await caller(seed.users.applicant, ["applicant"]).timeline({
      applicationId: id,
    });
    expect(applicantView.view).toBe("applicant");
    expect(applicantView.events.map(event => event.eventType)).toEqual([
      "submitted",
      "decision_reopened",
    ]);
    for (const path of keyPaths(applicantView.events))
      expect(APPLICANT_EVENT_KEYS as readonly string[]).toContain(path.replace(/^\[\]\./, ""));
    expect(JSON.stringify(applicantView)).not.toContain("ملاحظة داخلية");
    expect(applicantView.view === "applicant" && applicantView.applicantStatus.code).toBe(
      "with_committee"
    );

    const committeeView = await caller(seed.users.committee_member, ["committee_member"]).timeline({
      applicationId: id,
    });
    expect(committeeView.view).toBe("committee");
    expect(committeeView.events.map(event => event.eventType)).toEqual(["decision_reopened"]);
    expect(topKeys(committeeView.events)).toEqual([...COMMITTEE_EVENT_KEYS].sort());
    expect(JSON.stringify(committeeView)).not.toContain("سري");

    const staffView = await caller(seed.users.researcher, ["researcher"]).timeline({
      applicationId: id,
    });
    expect(staffView.view).toBe("staff");
    const first = staffView.events[0] as Record<string, unknown>;
    expect(first.changedAxes).toEqual(["request"]);
    expect(first.message).toBe("ملاحظة داخلية للموظفين");
    for (const key of ["idempotencyKey", "idempotencyActor", "inputHash"])
      expect(first).not.toHaveProperty(key);
    await expect(
      caller(seed.users.otherApplicant, ["applicant"]).timeline({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(seed.users.system_admin, ["system_admin"]).timeline({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("deadlines: المتقدم المفتوحة بنوعها وموعدها فقط، والموظف كلها، وطلب آخر FORBIDDEN", async () => {
    const id = await createApp({ verificationStatus: "incomplete", state: "awaiting_documents" });
    const now = new Date();
    await database.db.insert(applicationDeadlines).values([
      {
        applicationId: id,
        kind: "completion",
        status: "superseded",
        startsAt: now,
        dueAt: now,
        policySnapshot: { windowDays: 30 },
        openKey: null,
      },
      {
        applicationId: id,
        kind: "completion",
        status: "open",
        startsAt: now,
        dueAt: new Date(now.getTime() + 86_400_000),
        policySnapshot: { windowDays: 30 },
        openKey: `${id}:completion`,
        extensionReason: "داخلي",
      },
    ]);
    const mine = await caller(seed.users.applicant, ["applicant"]).deadlines({ applicationId: id });
    expect(mine.deadlines).toHaveLength(1);
    expect(topKeys(mine.deadlines)).toEqual([...APPLICANT_DEADLINE_KEYS].sort());
    const staff = await caller(seed.users.auditor, ["auditor"]).deadlines({ applicationId: id });
    expect(staff.deadlines).toHaveLength(2);
    await expect(
      caller(seed.users.otherApplicant, ["applicant"]).deadlines({ applicationId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("queue: «جديدة» و«بانتظاري» بالمؤشر (updatedAt، id)، وتبويب غير متاح للنطاق يُرفض، واللجنة صفوف مختزلة", async () => {
    const ids: number[] = [];
    for (let index = 0; index < 33; index += 1) ids.push(await createApp());
    await database.raw.query(
      "UPDATE support_applications SET updatedAt = '2026-09-01 10:00:00' WHERE id IN (?)",
      [ids]
    );
    const mineId = await createApp({
      verificationStatus: "in_progress",
      state: "under_review",
      awaitingRole: "researcher",
      awaitingUserId: seed.users.researcher,
    });
    await createApp({
      verificationStatus: "in_progress",
      state: "under_review",
      awaitingRole: "researcher",
      awaitingUserId: seed.users.researcher2,
    });
    const researcher = caller(seed.users.researcher, ["researcher"]);
    const first = await researcher.queue({ tab: "new" });
    expect(first.items).toHaveLength(30);
    expect(first.nextCursor).toMatch(/^\d+:\d+$/);
    const second = await researcher.queue({ tab: "new", cursor: first.nextCursor! });
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map(item => item.id))).toEqual(new Set(ids));
    // ترتيب id تنازلي عند تساوي updatedAt.
    expect(first.items[0].id).toBe(Math.max(...ids));
    expect((await researcher.queue({ tab: "awaiting_me" })).items.map(item => item.id)).toEqual([
      mineId,
    ]);
    // «قيد الدراسة»: الجاري لدى أي باحث (والتعارض) يظهر لكل باحث وللقراءة الشاملة، فلا يختفي عن غير باحثه المسند.
    const conflicting = await createApp({
      verificationStatus: "conflicting",
      state: "under_review",
      awaitingRole: "researcher",
      awaitingUserId: seed.users.researcher2,
    });
    const inStudy = (await researcher.queue({ tab: "in_study" })).items.map(item => item.id);
    expect(inStudy).toContain(mineId);
    expect(inStudy).toContain(conflicting);
    expect(inStudy).toHaveLength(3);
    expect(
      (await caller(seed.users.auditor, ["auditor"]).queue({ tab: "in_study" })).items
    ).toHaveLength(3);
    expect(JSON.stringify(first.items)).not.toContain("سري");
    await expect(
      caller(seed.users.committee_member, ["committee_member"]).queue({ tab: "new" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(researcher.queue({ tab: "committee_in_preparation" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const auditorRows = await caller(seed.users.auditor, ["auditor"]).queue({ tab: "new" });
    expect(auditorRows.scope).toBe("all");
    expect(topKeys(auditorRows.items)).not.toContain("applicantData");
    await expect(
      caller(seed.users.applicant, ["applicant"]).queue({ tab: "new" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(COMMITTEE_QUEUE_ROW_KEYS).not.toContain("applicantData");
  });
});
