/**
 * فحوص دخول الاعتراض الثلاثة بسياق مصنوع: معاملة وهمية تعيد صفوف كل جدول كما تعيدها
 * الاستعلامات الحقيقية لهذه الحالة، فيُختبر منطق القرار وحده (المهلة بتوقيت الرياض، والاعتراض المفتوح، والتفويض بنطاقه ومنتجه وحده
 * وسريانه وإلغائه). والاستعلامات نفسها على MySQL في server/routers/appeals.integration.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  applicationAppeals,
  applicationDeadlines,
  applicationDecisions,
  authorityDelegations,
  deliberationPackages,
} from "../../drizzle/schema";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { endOfRiyadhDay, resolveWorkflowConfig } from "@shared/workflow/workflowConfig";
import { INITIAL_AXES } from "@shared/workflow/axes";
import { isPendingEntryCheck } from "../workflow/pendingChecks";
import { ENTRY_CHECKS } from "../workflow/entryChecks";
import type { EntryCheckContext, LockedApplication, Tx } from "../workflow/contract";
import {
  appealDelegationCheck,
  appealWindowOpenAt,
  appealWindowOpenCheck,
  noOpenAppealCheck,
} from "./appeals";

const APP_ID = 41;
const ACTOR = 7;
const OTHER = 8;
const SUPPORT_TYPE = 3;

/** معاملة وهمية: select().from(table) تعيد صفوف الجدول المعطاة (والمرشّح where لا يُقيَّم؛ كل اختبار يعطي ما يعيده الاستعلام الحقيقي). */
function fakeTx(tables: ReadonlyArray<[unknown, unknown[]]>, log: unknown[] = []): Tx {
  const map = new Map(tables);
  const builder = () => {
    let rows: unknown[] = [];
    const chain: Record<string, unknown> = {
      from: (table: unknown) => {
        log.push(table);
        rows = [...(map.get(table) ?? [])];
        return chain;
      },
      where: () => chain,
      orderBy: () => chain,
      limit: (count: number) => {
        rows = rows.slice(0, count);
        return chain;
      },
      for: () => chain,
      then: (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    return chain;
  };
  return { select: () => builder() } as unknown as Tx;
}

const app = {
  id: APP_ID,
  supportTypeId: SUPPORT_TYPE,
  applicantUserId: 100,
  submittedByUserId: null,
  assignedCaseWorkerId: null,
  currentDecisionId: 9,
  axes: { ...INITIAL_AXES, request: "decided" },
} as unknown as LockedApplication;
const actor = (id = ACTOR) =>
  ({ user: { id, roles: ["approval_authority"] } }) as unknown as EntryCheckContext["actor"];
function context(
  key: "file_appeal" | "resolve_appeal",
  tx: Tx,
  input: unknown,
  now: Date,
  actorId = ACTOR
): EntryCheckContext {
  return {
    tx,
    app,
    axes: app.axes,
    actor: actor(actorId),
    card: TRANSITIONS[key],
    input,
    now,
    config: resolveWorkflowConfig(null),
  };
}

describe("appeal_window_open: المهلة بتوقيت الرياض (now < dueAt)", () => {
  // قرار أُرسل إشعاره الساعة 22:30 بتوقيت الرياض (19:30 UTC): المهلة 30 يومًا إلى نهاية يوم الرياض 2026-11-08.
  const sentAt = new Date("2026-10-09T19:30:00Z");
  const dueAt = endOfRiyadhDay(sentAt, 30);
  const window = {
    id: 5,
    applicationId: APP_ID,
    kind: "appeal_window",
    status: "open",
    dueAt,
    openKey: `${APP_ID}:appeal_window`,
  };
  const run = (now: Date, rows: unknown[] = [window]) =>
    appealWindowOpenCheck(context("file_appeal", fakeTx([[applicationDeadlines, rows]]), {}, now));

  it("dueAt نهاية يوم الرياض لا نهاية يوم UTC", () => {
    expect(dueAt.toISOString()).toBe("2026-11-08T20:59:59.000Z");
  });

  it("قبل الحد بثانية مفتوحة، وعند الحد وبعده مغلقة appeal_window_closed، ولو كان تاريخ UTC هو اليوم نفسه", async () => {
    expect(await run(new Date(dueAt.getTime() - 1000))).toEqual({ ok: true });
    expect(await run(new Date("2026-11-08T12:00:00Z"))).toEqual({ ok: true });
    expect(await run(dueAt)).toMatchObject({ ok: false, stops: ["appeal_window_closed"] });
    // 21:30 UTC من 2026-11-08 = 00:30 بتوقيت الرياض من 2026-11-09: انقضت المهلة وإن بقي تاريخ UTC هو يوم الموعد.
    expect(await run(new Date("2026-11-08T21:30:00Z"))).toMatchObject({
      ok: false,
      stops: ["appeal_window_closed"],
    });
    expect(appealWindowOpenAt(window, new Date("2026-11-08T20:59:58Z"))).toBe(true);
  });

  it("بلا مهلة مفتوحة (لم تُفتح، أو أُلغيت بإعادة الفتح، أو أنهتها المهمة): مغلقة", async () => {
    const now = new Date("2026-10-20T09:00:00Z");
    expect(await run(now, [])).toMatchObject({ ok: false, stops: ["appeal_window_closed"] });
    expect(await run(now, [{ ...window, status: "expired" }])).toMatchObject({
      ok: false,
      stops: ["appeal_window_closed"],
    });
    expect(await run(now, [{ ...window, kind: "completion" }])).toMatchObject({
      ok: false,
      stops: ["appeal_window_closed"],
    });
    expect(await run(now)).toEqual({ ok: true });
  });
});

describe("no_open_appeal", () => {
  const appeal = (status: string) => ({
    id: 3,
    applicationId: APP_ID,
    decisionId: 9,
    status,
    openKey: String(APP_ID),
  });
  it("اعتراض مفتوح (مستلم أو قيد المراجعة) يوقف appeal_open، ولا اعتراض مفتوح يمر", async () => {
    const now = new Date();
    expect(
      await noOpenAppealCheck(
        context("file_appeal", fakeTx([[applicationAppeals, [appeal("received")]]]), {}, now)
      )
    ).toMatchObject({ ok: false, stops: ["appeal_open"] });
    expect(
      await noOpenAppealCheck(
        context("file_appeal", fakeTx([[applicationAppeals, [appeal("under_review")]]]), {}, now)
      )
    ).toMatchObject({ ok: false, stops: ["appeal_open"] });
    expect(
      await noOpenAppealCheck(context("file_appeal", fakeTx([[applicationAppeals, []]]), {}, now))
    ).toEqual({ ok: true });
  });
});

describe("delegation_valid_for_exception (فرع T29): تفويض سارٍ للفاعل نفسه بالنطاق والمنتج والحد لقبول طلب الاستثناء وحده", () => {
  const now = new Date("2026-10-09T09:00:00Z");
  const exceptionAppeal = {
    id: 3,
    applicationId: APP_ID,
    decisionId: 9,
    type: "exception_request",
    status: "under_review",
    openKey: String(APP_ID),
  };
  const decision = { packageId: 21 };
  const delegation = (values: Record<string, unknown> = {}) => ({
    id: 61,
    delegateUserId: ACTOR,
    grantedByUserId: 99,
    scope: "exception_approval",
    supportTypeId: SUPPORT_TYPE,
    maxAmount: "5000.00",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    effectiveTo: null,
    revokedAt: null,
    ...values,
  });
  const tables = (
    delegations: unknown[],
    pkg: Record<string, unknown> = { recommendedAmount: "3000.00", tableAmount: null },
    appealRow: unknown = exceptionAppeal
  ): Array<[unknown, unknown[]]> => [
    [applicationAppeals, appealRow ? [appealRow] : []],
    [applicationDecisions, [decision]],
    [deliberationPackages, [pkg]],
    [authorityDelegations, delegations],
  ];
  const run = (
    input: Record<string, unknown>,
    rows: Array<[unknown, unknown[]]>,
    log: unknown[] = []
  ) =>
    appealDelegationCheck(
      context(
        "resolve_appeal",
        fakeTx(rows, log),
        { appealId: 3, outcome: "accepted", ...input },
        now
      )
    );

  it("منفّذ فعلًا (ليس فحصًا معلّقًا) ومسجّل في ENTRY_CHECKS، وفحصا T27 كذلك", () => {
    expect(isPendingEntryCheck(appealDelegationCheck)).toBe(false);
    expect(isPendingEntryCheck(ENTRY_CHECKS.appeal_window_open)).toBe(false);
    expect(isPendingEntryCheck(ENTRY_CHECKS.no_open_appeal)).toBe(false);
    expect(ENTRY_CHECKS.appeal_window_open).toBe(appealWindowOpenCheck);
    expect(ENTRY_CHECKS.no_open_appeal).toBe(noOpenAppealCheck);
  });

  it("الرفض لا يحتاج تفويضًا ولا يقرأ شيئًا، وقبول غير طلب الاستثناء يمر، والبطاقة غير T29 invalid_from_state", async () => {
    const log: unknown[] = [];
    expect(await run({ outcome: "rejected", delegationId: 999 }, [], log)).toEqual({ ok: true });
    expect(log).toEqual([]);
    expect(
      await run({}, tables([], undefined, { ...exceptionAppeal, type: "data_correction" }))
    ).toEqual({ ok: true });
    expect(
      await run({}, tables([], undefined, { ...exceptionAppeal, type: "rule_application" }))
    ).toEqual({ ok: true });
    expect(
      await appealDelegationCheck(context("file_appeal", fakeTx([]), { outcome: "accepted" }, now))
    ).toMatchObject({ ok: false, stops: ["invalid_from_state"] });
  });

  it("اعتراض لا يخص الطلب (IDOR): FORBIDDEN", async () => {
    await expect(
      run({ delegationId: 61 }, tables([delegation()], undefined, null))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("تفويض صالح للفاعل نفسه بحد يغطي مبلغ الحزمة يمر، صراحةً أو بالبحث في تفويضاته", async () => {
    expect(await run({ delegationId: 61 }, tables([delegation()]))).toEqual({ ok: true });
    expect(await run({ delegationId: null }, tables([delegation({ id: 62 })]))).toEqual({
      ok: true,
    });
    // بلا حد في التفويض: المبلغ غير المحدد لا يمنع (السقف يبقى مانعًا).
    expect(
      await run(
        { delegationId: 61 },
        tables([delegation({ maxAmount: null })], { recommendedAmount: null, tableAmount: null })
      )
    ).toEqual({ ok: true });
    // المبلغ من الجدول حين لا توصية.
    expect(
      await run(
        { delegationId: 61 },
        tables([delegation({ maxAmount: "2000.00" })], {
          recommendedAmount: null,
          tableAmount: "2000.00",
        })
      )
    ).toEqual({ ok: true });
  });

  it.each([
    ["يخص مستخدمًا آخر", { delegateUserId: OTHER }, "يخص مستخدمًا آخر"],
    ["منتهٍ", { effectiveTo: new Date("2026-06-01T00:00:00Z") }, "غير سارٍ"],
    ["لم يسرِ بعد", { effectiveFrom: new Date("2026-12-01T00:00:00Z") }, "غير سارٍ"],
    ["ملغى", { revokedAt: new Date("2026-09-01T00:00:00Z") }, "ملغى"],
    ["لمنتج آخر", { supportTypeId: SUPPORT_TYPE + 1 }, "لمنتج آخر"],
    ["بحد أقل من المبلغ", { maxAmount: "2999.99" }, "يتجاوز حد التفويض"],
    ["بنطاق آخر", { scope: "cap_override" }, "نطاق التفويض"],
  ])("تفويض %s: delegation_missing (FORBIDDEN في المنفّذ)", async (_label, values, reason) => {
    const result = await run({ delegationId: 61 }, tables([delegation(values)]));
    expect(result).toMatchObject({ ok: false, stops: ["delegation_missing"] });
    expect((result as { message?: string }).message).toContain(reason);
  });

  it("المبلغ غير المحدد مع حدٍّ في التفويض مرفوض، وتفويض غير موجود مرفوض، ولا تفويض صالح للفاعل مرفوض", async () => {
    expect(
      await run(
        { delegationId: 61 },
        tables([delegation()], { recommendedAmount: null, tableAmount: null })
      )
    ).toMatchObject({
      ok: false,
      stops: ["delegation_missing"],
      message: expect.stringContaining("المبلغ غير محدد"),
    });
    expect(await run({ delegationId: 61 }, tables([]))).toMatchObject({
      ok: false,
      stops: ["delegation_missing"],
    });
    expect(
      await run(
        { delegationId: null },
        tables([delegation({ revokedAt: new Date("2026-09-01T00:00:00Z") })])
      )
    ).toMatchObject({ ok: false, stops: ["delegation_missing"] });
  });
});
