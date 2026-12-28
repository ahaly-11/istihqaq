/**
 * سجل التفويضات على MySQL حقيقية (authority_delegations، والقاعدة 11، وgovernance.delegations):
 * نطاق exception_approval وحده، ولا للنفس ولا دائري، والمفوَّض صاحب اعتماد، والمرجع إلزامي، ولا أثر رجعي
 * والتدقيق في systemAuditEvents مع إشعار بقية أصحاب الاعتماد، والإلغاء مرة واحدة، ومنع التكرار والتزامن
 * ثم أثر التفويض الممنوح والملغى في T20 (exception_approved).
 */
import { beforeEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  authorityDelegations,
  systemAuditEvents,
  userNotifications,
  userRoles,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { workflowCauseOf } from "../workflow/contract";
import { COMPLETE_DATA, actors, contextFor, key } from "./applicationFlow.contexts.support";
import { APPROVAL_REASON, decisionFixture } from "./applicationFlow.decision.support";
import { delegationsRouter } from "./governance";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const REFERENCE = "قرار مجلس الإدارة رقم 7/1448";

describeWithMysql("سجل التفويضات (القاعدة 11): المنح والإلغاء والتدقيق والأثر في القرار", () => {
  const t = useTestDatabase();
  let seed: MiniSeed;
  const fx = decisionFixture(
    () => t.db,
    () => seed
  );
  const delegations = (id: number, roles: Role[]) =>
    delegationsRouter.createCaller(contextFor(id, roles));
  let authority: ReturnType<typeof delegations>;
  let authority2: ReturnType<typeof delegations>;

  beforeEach(async () => {
    await t.reset();
    seed = await t.seed();
    authority = delegations(seed.users.approval_authority, ["approval_authority"]);
    authority2 = delegations(seed.users.authority2, ["approval_authority"]);
  });

  const soon = () => new Date(Date.now() + 1_000);
  const grant = (delegateUserId: number, extra: Record<string, unknown> = {}, caller = authority) =>
    caller.grant({
      delegateUserId,
      scope: "exception_approval",
      effectiveFrom: soon(),
      documentReference: REFERENCE,
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof authority.grant>[0]);
  const rows = () => t.db.select().from(authorityDelegations);
  const audits = (eventType: string) =>
    t.db.select().from(systemAuditEvents).where(eq(systemAuditEvents.eventType, eventType));
  const noticesFor = (userId: number) =>
    t.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.recipientUserId, userId),
          eq(userNotifications.kind, "delegation_changed")
        )
      );

  it("المنح: صف التفويض بنطاقه وحده، وحدث تدقيق بالمرجع، وإشعار لبقية أصحاب الاعتماد لا للفاعل ولا لغيرهم", async () => {
    const result = await grant(seed.users.authority2, {
      maxAmount: 5000,
      supportTypeId: seed.supportTypeId,
    });
    expect(result).toMatchObject({ delegationId: expect.any(Number), replayed: false });
    const [row] = await rows();
    expect(row).toMatchObject({
      id: result.delegationId,
      delegateUserId: seed.users.authority2,
      scope: "exception_approval",
      supportTypeId: seed.supportTypeId,
      maxAmount: "5000.00",
      documentReference: REFERENCE,
      grantedByUserId: seed.users.approval_authority,
      revokedAt: null,
    });
    const [audit] = await audits("delegation_granted");
    expect(audit).toMatchObject({
      actorUserId: seed.users.approval_authority,
      entityType: "authority_delegation",
      entityId: result.delegationId,
    });
    expect(audit.metadata).toMatchObject({
      delegateUserId: seed.users.authority2,
      scope: "exception_approval",
      documentReference: REFERENCE,
    });
    expect(await noticesFor(seed.users.authority2)).toEqual([
      expect.objectContaining({
        dedupeKey: `gov:${audit.id}:${seed.users.authority2}`,
        audience: "staff",
      }),
    ]);
    expect(await noticesFor(seed.users.approval_authority)).toHaveLength(0);
    expect(await noticesFor(seed.users.committee_chair)).toHaveLength(0);
  });

  it("القاعدة 11: لا للنفس، ولا لغير صاحب الاعتماد، ولا دائري؛ والمرجع إلزامي، ولا أثر رجعي، و«حتى» بعد «من»، ولا نطاق غير exception_approval", async () => {
    await expect(grant(seed.users.approval_authority)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("نفسه"),
    });
    await expect(grant(seed.users.committee_chair)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("صاحب الاعتماد"),
    });
    await grant(
      seed.users.approval_authority,
      { effectiveFrom: new Date(Date.now() - 1_000) },
      authority2
    );
    await expect(grant(seed.users.authority2)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("دائري"),
    });
    await expect(grant(seed.users.authority2, { documentReference: "   " })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      grant(seed.users.authority2, { effectiveFrom: new Date(Date.now() - 86_400_000) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("رجعي") });
    const from = new Date(Date.now() + 86_400_000);
    await expect(
      grant(seed.users.authority2, { effectiveFrom: from, effectiveTo: from })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const scope of ["cap_override", "urgent_path"])
      await expect(grant(seed.users.authority2, { scope })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    await expect(grant(seed.users.authority2, { supportTypeId: 999_999 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(grant(999_999)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await rows()).toHaveLength(1);
    expect(await audits("delegation_granted")).toHaveLength(1);
  });

  it("القاعدة 11 (ب) بالمدد: تفويض عكسي مستقبلي يتداخل مع المدة المطلوبة دائري يُرفض الآن، وغير المتداخل والملغى لا يمنعان", async () => {
    const day = 86_400_000;
    const tomorrow = new Date(Date.now() + day);
    await grant(seed.users.approval_authority, { effectiveFrom: tomorrow }, authority2);
    await expect(grant(seed.users.authority2)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("دائري"),
    });
    await expect(
      grant(seed.users.authority2, {
        effectiveFrom: new Date(Date.now() + 2 * day),
        effectiveTo: new Date(Date.now() + 3 * day),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("دائري") });
    expect(await rows()).toHaveLength(1);
    await t.reset();
    seed = await t.seed();
    authority = delegations(seed.users.approval_authority, ["approval_authority"]);
    authority2 = delegations(seed.users.authority2, ["approval_authority"]);
    const base = Math.ceil(Date.now() / 1000) * 1000 + 1000;
    const at = (days: number) => new Date(base + days * day);
    const bounded = await grant(
      seed.users.approval_authority,
      { effectiveFrom: at(5), effectiveTo: at(6) },
      authority2
    );
    await expect(grant(seed.users.authority2, { effectiveTo: at(5) })).resolves.toMatchObject({
      replayed: false,
    });
    await expect(grant(seed.users.authority2, { effectiveFrom: at(6) })).resolves.toMatchObject({
      replayed: false,
    });
    await expect(grant(seed.users.authority2, { effectiveFrom: at(4) })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("دائري"),
    });
    await authority2.revoke({
      delegationId: bounded.delegationId,
      reason: "أُلغي التفويض العكسي المستقبلي.",
      idempotencyKey: key(),
    });
    await expect(grant(seed.users.authority2, { effectiveFrom: at(4) })).resolves.toMatchObject({
      replayed: false,
    });
  });

  it("التزامن: منحان متعاكسان متوازيان (أ إلى ب، وب إلى أ) لا يكتبان دائرة؛ ينجح أحدهما ويُرفض الآخر دائريًا", async () => {
    for (let round = 0; round < 3; round++) {
      await t.reset();
      seed = await t.seed();
      authority = delegations(seed.users.approval_authority, ["approval_authority"]);
      authority2 = delegations(seed.users.authority2, ["approval_authority"]);
      const settled = await Promise.allSettled([
        grant(seed.users.authority2),
        grant(seed.users.approval_authority, {}, authority2),
      ]);
      expect(settled.filter(item => item.status === "fulfilled")).toHaveLength(1);
      const failure = settled.find(item => item.status === "rejected") as PromiseRejectedResult;
      expect(failure.reason).toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("دائري"),
      });
      expect(await rows()).toHaveLength(1);
      expect(await audits("delegation_granted")).toHaveLength(1);
    }
  });

  it("الصلاحية: المنح والإلغاء والمرشحون لـ governance.approve وحدها، والقائمة يقرؤها المدقق؛ وغيرهما FORBIDDEN قبل أي كتابة", async () => {
    for (const roles of [
      ["researcher"],
      ["committee_chair"],
      ["committee_member"],
      ["finance"],
      ["policy_officer"],
      ["auditor"],
      ["system_admin"],
      ["applicant"],
    ] as Role[][]) {
      const caller = delegations(seed.users.auditor, roles);
      await expect(grant(seed.users.authority2, {}, caller)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller.revoke({ delegationId: 1, reason: "إلغاء غير مخول.", idempotencyKey: key() })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.candidates()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    for (const roles of [
      ["researcher"],
      ["committee_chair"],
      ["finance"],
      ["system_admin"],
    ] as Role[][])
      await expect(delegations(seed.users.auditor, roles).list()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    await grant(seed.users.authority2);
    await expect(delegations(seed.users.auditor, ["auditor"]).list()).resolves.toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });

  it("المرشحون أصحاب الاعتماد النشطون غير الفاعل، بالاسم وحده؛ والقائمة تميّز الساري والملغى", async () => {
    const candidates = await authority.candidates();
    expect(candidates).toEqual([{ userId: seed.users.authority2, name: expect.any(String) }]);
    expect(JSON.stringify(candidates)).not.toMatch(/email|phone/);
    const future = await grant(seed.users.authority2, {
      effectiveFrom: new Date(Date.now() + 86_400_000),
    });
    const current = await grant(seed.users.authority2, {
      effectiveFrom: new Date(Date.now() - 1_000),
    });
    await authority.revoke({
      delegationId: future.delegationId,
      reason: "انتهت الحاجة إلى التفويض المستقبلي.",
      idempotencyKey: key(),
    });
    expect((await authority.list()).map(item => [item.id, item.active])).toEqual([
      [current.delegationId, true],
    ]);
    const all = await authority.list({ includeRevoked: true });
    expect(all.find(item => item.id === future.delegationId)).toMatchObject({
      active: false,
      revokedByUserId: seed.users.approval_authority,
      revokedAt: expect.any(Date),
    });
  });

  it("الإلغاء مرة واحدة بسببه في التدقيق مع الإشعار، والثاني يُرفض، وغير الموجود NOT_FOUND، والإلغاء لا يحذف الصف", async () => {
    const { delegationId } = await grant(seed.users.authority2);
    await expect(
      authority2.revoke({
        delegationId,
        reason: "تغيّر هيكل الصلاحيات في الجهة.",
        idempotencyKey: key(),
      })
    ).resolves.toMatchObject({ ok: true, replayed: false });
    await expect(
      authority.revoke({ delegationId, reason: "إلغاء ثانٍ للتفويض نفسه.", idempotencyKey: key() })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("مرة واحدة") });
    await expect(
      authority.revoke({
        delegationId: 999_999,
        reason: "إلغاء تفويض غير موجود.",
        idempotencyKey: key(),
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const [row] = await rows();
    expect(row).toMatchObject({
      id: delegationId,
      revokedByUserId: seed.users.authority2,
      revokedAt: expect.any(Date),
      documentReference: REFERENCE,
    });
    const [audit] = await audits("delegation_revoked");
    expect(audit.metadata).toMatchObject({
      reason: "تغيّر هيكل الصلاحيات في الجهة.",
      delegateUserId: seed.users.authority2,
    });
    expect((await noticesFor(seed.users.approval_authority)).map(item => item.dedupeKey)).toContain(
      `gov:${audit.id}:${seed.users.approval_authority}`
    );
  });

  it("منع التكرار: المفتاح نفسه بالمدخل نفسه يعيد التفويض نفسه بلا صف ولا تدقيق ولا إشعار جديد، وبمدخل آخر CONFLICT؛ وكذلك الإلغاء", async () => {
    const idempotencyKey = key();
    const effectiveFrom = soon();
    const input = {
      delegateUserId: seed.users.authority2,
      scope: "exception_approval" as const,
      effectiveFrom,
      documentReference: REFERENCE,
      idempotencyKey,
    };
    const first = await authority.grant(input);
    await expect(authority.grant(input)).resolves.toEqual({
      delegationId: first.delegationId,
      replayed: true,
    });
    await expect(authority.grant({ ...input, maxAmount: 100 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await rows()).toHaveLength(1);
    expect(await audits("delegation_granted")).toHaveLength(1);
    expect(await noticesFor(seed.users.authority2)).toHaveLength(1);
    const revokeKey = key();
    await authority.revoke({
      delegationId: first.delegationId,
      reason: "إلغاء موثق بمرجعه.",
      idempotencyKey: revokeKey,
    });
    await expect(
      authority.revoke({
        delegationId: first.delegationId,
        reason: "إلغاء موثق بمرجعه.",
        idempotencyKey: revokeKey,
      })
    ).resolves.toEqual({ ok: true, replayed: true });
    await expect(
      authority.revoke({
        delegationId: first.delegationId,
        reason: "سبب مختلف بالمفتاح نفسه.",
        idempotencyKey: revokeKey,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await audits("delegation_revoked")).toHaveLength(1);
  });

  it("التزامن: منحان متوازيان بالمفتاح نفسه يكتبان صفًا واحدًا، وإلغاءان متوازيان يكتبان إلغاءً واحدًا", async () => {
    const input = {
      delegateUserId: seed.users.authority2,
      scope: "exception_approval" as const,
      effectiveFrom: soon(),
      documentReference: REFERENCE,
      idempotencyKey: key(),
    };
    const granted = await Promise.allSettled([
      authority.grant(input),
      authority.grant(input),
      authority.grant(input),
    ]);
    const ids = new Set(
      granted
        .filter(item => item.status === "fulfilled")
        .map(item => (item as PromiseFulfilledResult<{ delegationId: number }>).value.delegationId)
    );
    expect(ids.size).toBe(1);
    expect(await rows()).toHaveLength(1);
    const [delegationId] = Array.from(ids);
    const revoked = await Promise.allSettled([
      authority.revoke({ delegationId, reason: "إلغاء متزامن أول.", idempotencyKey: key() }),
      authority2.revoke({ delegationId, reason: "إلغاء متزامن ثانٍ.", idempotencyKey: key() }),
    ]);
    expect(revoked.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await audits("delegation_revoked")).toHaveLength(1);
  });

  it("الأثر في T20: تفويض ممنوح بالإجراء يجيز exception_approved لصاحبه ضمن حده، وبعد إلغائه delegation_missing (FORBIDDEN)", async () => {
    const as = actors(seed);
    await fx.grantMembership(seed.users.committee_chair, "chair");
    await fx.grantMembership(seed.users.committee_member, "member");
    await t.db.insert(userRoles).values({
      userId: seed.users.committee_chair,
      role: "approval_authority",
      grantedByUserId: seed.users.system_admin,
    });
    const { delegationId } = await grant(seed.users.committee_chair, {
      maxAmount: 5000,
      supportTypeId: seed.supportTypeId,
      effectiveFrom: new Date(Date.now() - 1_000),
    });
    const exception = (id: number) =>
      as.chair.decide({
        applicationId: id,
        result: "exception_approved",
        decisionReason: "اعتماد استثنائي موثق على نتيجة الجولة.",
        applicantReasonAr: APPROVAL_REASON,
        exceptionReason: "دخل مرتفع مع التزامات علاجية موثقة.",
        delegationId,
        idempotencyKey: key(),
      });
    const first = await fx.submitVerified({ ...COMPLETE_DATA, monthlyIncome: 11000 });
    await fx.closedRound(first, { recommendedAmount: "3000.00" });
    await expect(exception(first)).resolves.toMatchObject({ success: true, state: "approved" });
    await authority2.revoke({
      delegationId,
      reason: "انتهت مدة التفويض بقرار المجلس.",
      idempotencyKey: key(),
    });
    const second = await fx.submitVerified({ ...COMPLETE_DATA, monthlyIncome: 11000 });
    await fx.closedRound(second, { recommendedAmount: "3000.00" });
    const error = await exception(second).then(
      () => null,
      (failure: unknown) => failure
    );
    expect(error).toMatchObject({ code: "FORBIDDEN" });
    expect(workflowCauseOf(error)?.stops).toContain("delegation_missing");
  });
});
