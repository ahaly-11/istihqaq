import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * طابور اللجنة (/committee): تبويبات الجولات من committee.myRounds، وطابور «قيد الإعداد» للرئيس
 * من committee.preparationQueue وفتح التصويت منه (openRound).
 */
const auth = vi.hoisted(() => ({
  user: { id: 5, name: "عضو", roles: ["committee_member"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const s = vi.hoisted(() => ({
  rounds: {} as Record<string, unknown[]>,
  roundCalls: [] as Array<{ input: { tab: string; cursor?: number }; enabled?: boolean }>,
  prep: [] as unknown[],
  prepPages: {} as Record<number, unknown[]>,
  prepCalls: [] as Array<{ input?: { cursor?: number }; enabled?: boolean }>,
  openRound: vi.fn(async (_input: unknown) => ({ roundId: 77, roundNumber: 1 })),
  returnToResearch: vi.fn(async (_input: unknown) => ({ axes: {} })),
  prepRefetch: vi.fn(async () => undefined),
  queue: [] as unknown[],
  queueCalls: [] as Array<{ enabled?: boolean }>,
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    auth: {
      demoSignIn: {
        useMutation: () => ({
          mutate: () => {},
          mutateAsync: async () => {},
          isPending: false,
          error: null,
        }),
      },
      demoOptions: {
        useQuery: () => ({ data: { enabled: false }, isLoading: false, error: null }),
      },
    },
    committee: {
      // الصفحة التالية مفتاحها «التبويب@المؤشر» (المؤشر = معرّف آخر صف في الصفحة السابقة، كما في الخادم: lt(id, cursor) بالأحدث أولًا).
      myRounds: {
        useQuery: (input: { tab: string; cursor?: number }, options?: { enabled?: boolean }) => {
          s.roundCalls.push({ input, enabled: options?.enabled });
          return {
            data:
              options?.enabled === false
                ? undefined
                : (s.rounds[input.cursor ? `${input.tab}@${input.cursor}` : input.tab] ?? []),
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          };
        },
      },
      preparationQueue: {
        useQuery: (input: { cursor?: number } | undefined, options?: { enabled?: boolean }) => {
          s.prepCalls.push({ input, enabled: options?.enabled });
          return {
            data:
              options?.enabled === false
                ? undefined
                : input?.cursor
                  ? (s.prepPages[input.cursor] ?? [])
                  : s.prep,
            isLoading: false,
            error: null,
            refetch: s.prepRefetch,
          };
        },
      },
      returnToResearch: {
        useMutation: () => ({
          mutateAsync: (input: unknown) => s.returnToResearch(input),
          isPending: false,
        }),
      },
      openRound: {
        useMutation: () => ({
          mutateAsync: (input: unknown) => s.openRound(input),
          isPending: false,
        }),
      },
    },
    applications: {
      reviewQueue: {
        useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
          s.queueCalls.push({ enabled: options?.enabled });
          return {
            data: s.queue ? { items: s.queue, nextCursor: null } : s.queue,
            isLoading: false,
            error: null,
          };
        },
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));

import CommitteeQueue from "@/pages/CommitteeQueue";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CHAIR = { id: 6, name: "رئيس", roles: ["committee_chair"] };
const roundRow = (roundId: number, applicationId: number, extra: Record<string, unknown> = {}) => ({
  roundId,
  applicationId,
  roundNumber: 1,
  status: "open",
  openedAt: "2026-10-04T08:00:00Z",
  closedAt: null,
  supportTypeName: "سداد إيجار",
  packageId: 12,
  contentHashPrefix: "a1b2c3d4e5",
  me: { attendance: "present", recusal: "none", voted: false },
  ...extra,
});
const tab = (name: string) => screen.getByRole("tab", { name });

describe("طابور اللجنة", () => {
  beforeEach(() => {
    localStorage.clear();
    s.rounds = {};
    s.roundCalls = [];
    s.prep = [];
    s.prepPages = {};
    s.prepCalls = [];
    s.queue = [];
    s.queueCalls = [];
    s.openRound.mockClear();
    s.returnToResearch.mockClear();
    s.prepRefetch.mockClear();
    auth.user = { id: 5, name: "عضو", roles: ["committee_member"] };
    window.history.pushState({}, "", "/committee");
  });
  afterEach(() => cleanup());

  it("يفتح على «بانتظار صوتي» ويقرأ myRounds بتبويبه وحده، والبطاقة تذكر الطلب والجولة والحزمة وبصمتها وحالتي، وتفتح شاشة الجولة", () => {
    s.rounds.awaiting_my_vote = [
      roundRow(40, 31, { me: { attendance: null, recusal: "none", voted: false } }),
    ];
    render(<CommitteeQueue />);
    expect(tab("بانتظار صوتي").getAttribute("aria-selected")).toBe("true");
    expect(
      s.roundCalls
        .filter(call => call.enabled !== false)
        .every(call => call.input.tab === "awaiting_my_vote")
    ).toBe(true);
    const cardEl = screen.getByRole("article", { name: "الجولة 1 للطلب رقم 31: سداد إيجار" });
    // النص الظاهر «ملف العرض رقم 12» لا «الحزمة #12»، و«طلبات اللجنة» لا «حزمة اللجنة».
    expect(cardEl.textContent).toContain("ملف العرض رقم 12");
    expect(within(cardEl).getByText("a1b2c3d4").getAttribute("dir")).toBe("ltr");
    expect(cardEl.textContent).toContain("لم يُسجَّل حضورك");
    expect(cardEl.textContent).toContain("لم تصوّت بعد");
    const open = within(cardEl).getByRole("button", { name: /افتح الجولة/ });
    expect(open.className).toContain("min-h-11");
    fireEvent.click(open);
    expect(window.location.pathname).toBe("/committee/round/40");
  });

  it("نتيجة الجولة تظهر في «منتهية» للجولة المغلقة فقط، ولا تظهر لجولة مفتوحة ولو أعادها الخادم", () => {
    s.rounds.closed = [
      roundRow(41, 32, {
        status: "closed",
        closedAt: "2026-10-04T12:00:00Z",
        resultCategory: "majority",
        me: { attendance: "present", recusal: "none", voted: true },
      }),
    ];
    s.rounds.open = [roundRow(42, 33, { resultCategory: "minority" })];
    render(<CommitteeQueue />);
    fireEvent.click(tab("منتهية"));
    expect(s.roundCalls.at(-1)).toMatchObject({ input: { tab: "closed" }, enabled: true });
    expect(screen.getByRole("article", { name: /الجولة 1 للطلب رقم 32/ }).textContent).toContain(
      "النتيجة: أغلبية"
    );
    fireEvent.click(tab("جولات مفتوحة"));
    const openCard = screen.getByRole("article", { name: /الجولة 1 للطلب رقم 33/ });
    expect(openCard.textContent).not.toContain("أقلية");
    expect(openCard.textContent).not.toContain("النتيجة");
  });

  it("العضو لا يرى تبويب «قيد الإعداد» ولا يُطلب preparationQueue", () => {
    render(<CommitteeQueue />);
    expect(screen.queryByRole("tab", { name: "قيد الإعداد" })).toBeNull();
    expect(s.prepCalls.every(call => call.enabled === false)).toBe(true);
  });

  it("الرئيس يفتح التصويت من «قيد الإعداد»: درج تأكيد يذكر رقم الحزمة، ثم openRound بمعرّف الطلب والحزمة ومفتاح منع تكرار، ثم شاشة الجولة", async () => {
    auth.user = CHAIR;
    s.prep = [
      {
        applicationId: 31,
        referenceCode: "مرجع طلب مسجل",
        supportTypeName: "نفقة شهرية",
        packageId: 12,
        contentHashPrefix: "a1b2c3d4",
        packageCreatedAt: "2026-10-03T09:30:00Z",
        dataRevisionMatches: true,
      },
    ];
    render(<CommitteeQueue />);
    fireEvent.click(tab("قيد الإعداد"));
    expect(s.prepCalls.at(-1)?.enabled).toBe(true);
    fireEvent.click(
      within(screen.getByRole("article", { name: "طلب رقم 31: نفقة شهرية" })).getByRole("button", {
        name: "فتح التصويت",
      })
    );
    // النص الظاهر «ملف العرض رقم 12» لا «الحزمة #12»، و«طلبات اللجنة» لا «حزمة اللجنة».
    expect((await screen.findByTestId("open-round-summary")).textContent).toContain(
      "ملف العرض رقم 12"
    );
    fireEvent.click(screen.getByRole("button", { name: "تأكيد فتح التصويت" }));
    await waitFor(() => expect(s.openRound).toHaveBeenCalledTimes(1));
    const sent = s.openRound.mock.calls[0][0] as {
      applicationId: number;
      packageId: number;
      idempotencyKey: string;
    };
    expect(sent).toMatchObject({ applicationId: 31, packageId: 12 });
    expect(sent.idempotencyKey).toMatch(UUID);
    await waitFor(() => expect(window.location.pathname).toBe("/committee/round/77"));
  });

  it("حزمة تغيّرت بياناتها بعد التجميد: فتح التصويت معطّل مع السبب، ورفض الخادم يعرض رموز التوقف ويعيد المفتاح نفسه", async () => {
    auth.user = CHAIR;
    s.prep = [
      {
        applicationId: 31,
        referenceCode: "مرجع",
        supportTypeName: "نفقة شهرية",
        packageId: 12,
        contentHashPrefix: "a1b2c3d4",
        packageCreatedAt: "2026-10-03T09:30:00Z",
        dataRevisionMatches: false,
      },
      {
        applicationId: 32,
        referenceCode: "مرجع",
        supportTypeName: "سداد إيجار",
        packageId: 13,
        contentHashPrefix: "ffff0000",
        packageCreatedAt: "2026-10-03T09:30:00Z",
        dataRevisionMatches: true,
      },
    ];
    s.openRound.mockImplementationOnce(async () => {
      throw Object.assign(new Error("لا أعضاء سارون"), {
        data: { workflow: { stops: ["committee_empty"] } },
      });
    });
    window.history.pushState({}, "", "/committee?tab=preparation");
    render(<CommitteeQueue />);
    expect(tab("قيد الإعداد").getAttribute("aria-selected")).toBe("true");
    const stale = screen.getByRole("article", { name: "طلب رقم 31: نفقة شهرية" });
    expect(
      (within(stale).getByRole("button", { name: "فتح التصويت" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(stale.textContent).toContain("يلزم إحالة جديدة");
    fireEvent.click(
      within(screen.getByRole("article", { name: "طلب رقم 32: سداد إيجار" })).getByRole("button", {
        name: "فتح التصويت",
      })
    );
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد فتح التصويت" }));
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    // رسالة الخادم الخاصة تظهر تحت الرمز العام ولا تضيع خلفه.
    expect(screen.getByTestId("failure-detail").textContent).toBe("لا أعضاء سارون");
    fireEvent.click(screen.getByRole("button", { name: "تأكيد فتح التصويت" }));
    await waitFor(() => expect(s.openRound).toHaveBeenCalledTimes(2));
    const [[first], [second]] = s.openRound.mock.calls as Array<[{ idempotencyKey: string }]>;
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it("رفض فتح التصويت بالقاعدة 12: يظهر سبب الخادم الخاص مع الرمز، والرسالة العامة وحدها لا تتكرر نصًّا", async () => {
    auth.user = CHAIR;
    s.prep = [
      {
        applicationId: 32,
        referenceCode: "مرجع",
        supportTypeName: "سداد إيجار",
        packageId: 13,
        contentHashPrefix: "ffff0000",
        packageCreatedAt: "2026-10-03T09:30:00Z",
        dataRevisionMatches: true,
      },
    ];
    const reason = "أنت الباحث الذي درس هذا الطلب، فلا تدير جولته.";
    s.openRound.mockImplementationOnce(async () => {
      throw Object.assign(new Error(reason), {
        data: { workflow: { stops: ["not_session_manager"] } },
      });
    });
    window.history.pushState({}, "", "/committee?tab=preparation");
    render(<CommitteeQueue />);
    fireEvent.click(
      within(screen.getByRole("article", { name: "طلب رقم 32: سداد إيجار" })).getByRole("button", {
        name: "فتح التصويت",
      })
    );
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد فتح التصويت" }));
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    expect(screen.getByTestId("failure-detail").textContent).toBe(reason);
    s.openRound.mockImplementationOnce(async () => {
      throw Object.assign(
        new Error("لا أعضاء سارون في اللجنة، فلا تُفتح جولة. يمنح صاحب الاعتماد العضويات أولًا."),
        { data: { workflow: { stops: ["committee_empty"] } } }
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد فتح التصويت" }));
    await waitFor(() => expect(s.openRound).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("failure-detail")).toBeNull());
  });

  it("الرئيس يعيد طلبًا للدراسة من «قيد الإعداد» قبل فتح التصويت (T19): درج يذكر رقم الطلب، والسبب إلزامي، ومعرّف الطلب من صف الخادم", async () => {
    auth.user = CHAIR;
    s.prep = [
      {
        applicationId: 31,
        referenceCode: "مرجع",
        supportTypeName: "نفقة شهرية",
        packageId: 12,
        contentHashPrefix: "a1b2c3d4",
        packageCreatedAt: "2026-10-03T09:30:00Z",
        dataRevisionMatches: false,
      },
    ];
    window.history.pushState({}, "", "/committee?tab=preparation&app=99");
    render(<CommitteeQueue />);
    const button = within(
      screen.getByRole("article", { name: "طلب رقم 31: نفقة شهرية" })
    ).getByRole("button", { name: "إعادة للدراسة" });
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);
    const confirm = (await screen.findByRole("button", {
      name: "تأكيد الإعادة للدراسة",
    })) as HTMLButtonElement;
    expect(screen.getByTestId("return-summary").textContent).toContain("الطلب رقم 31");
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب الإعادة للدراسة *"), {
      target: { value: "تغيّرت بيانات الدخل وتحتاج دراسة" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(s.returnToResearch).toHaveBeenCalledTimes(1));
    const sent = s.returnToResearch.mock.calls[0][0] as {
      applicationId: number;
      reason: string;
      idempotencyKey: string;
    };
    expect(sent).toMatchObject({ applicationId: 31, reason: "تغيّرت بيانات الدخل وتحتاج دراسة" });
    expect(sent.idempotencyKey).toMatch(UUID);
    await waitFor(() => expect(s.prepRefetch).toHaveBeenCalled());
  });

  it("الطابور يتصفح بالمؤشر: صفحة ممتلئة (30) تُظهر «عرض المزيد» فيُطلب ما بعد آخر جولة وتُلحق صفوفها، وصفحة ناقصة لا تُظهره", () => {
    const ids = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => from - index);
    s.rounds.awaiting_my_vote = ids(130, 30).map(id => roundRow(id, id + 1000));
    s.rounds["awaiting_my_vote@101"] = ids(100, 2).map(id => roundRow(id, id + 1000));
    s.rounds.closed = ids(20, 29).map(id =>
      roundRow(id, id + 1000, { status: "closed", closedAt: "2026-10-04T12:00:00Z" })
    );
    render(<CommitteeQueue />);
    expect(screen.getAllByRole("article")).toHaveLength(30);
    expect(s.roundCalls.at(-1)?.input).toEqual({ tab: "awaiting_my_vote" });
    const more = screen.getByRole("button", { name: "عرض المزيد" });
    expect(more.className).toContain("min-h-11");
    fireEvent.click(more);
    expect(s.roundCalls.at(-1)).toEqual({
      input: { tab: "awaiting_my_vote", cursor: 101 },
      enabled: true,
    });
    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(32);
    expect(cards[0].getAttribute("aria-label")).toContain("للطلب رقم 1130");
    expect(cards[31].getAttribute("aria-label")).toContain("للطلب رقم 1099");
    expect(screen.queryByRole("button", { name: "عرض المزيد" })).toBeNull();
    fireEvent.click(tab("منتهية"));
    expect(screen.getAllByRole("article")).toHaveLength(29);
    expect(screen.queryByRole("button", { name: "عرض المزيد" })).toBeNull();
    expect(s.roundCalls.at(-1)?.input).toEqual({ tab: "closed" });
  });

  it("«قيد الإعداد» يتصفح بالمؤشر بمعرّف آخر طلب في الصفحة الممتلئة", () => {
    auth.user = CHAIR;
    const prepRow = (applicationId: number) => ({
      applicationId,
      referenceCode: "مرجع",
      supportTypeName: "نفقة شهرية",
      packageId: applicationId + 500,
      contentHashPrefix: "a1b2c3d4",
      packageCreatedAt: "2026-10-03T09:30:00Z",
      dataRevisionMatches: true,
    });
    s.prep = Array.from({ length: 30 }, (_, index) => prepRow(230 - index));
    s.prepPages[201] = [prepRow(200)];
    window.history.pushState({}, "", "/committee?tab=preparation");
    render(<CommitteeQueue />);
    expect(screen.getAllByRole("article")).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: "عرض المزيد" }));
    expect(s.prepCalls.at(-1)).toEqual({ input: { cursor: 201 }, enabled: true });
    expect(screen.getByRole("article", { name: "طلب رقم 200: نفقة شهرية" })).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(31);
    expect(screen.queryByRole("button", { name: "عرض المزيد" })).toBeNull();
  });

  it("يتذكر التبويب المختار في المتصفح", () => {
    render(<CommitteeQueue />);
    fireEvent.click(tab("منتهية"));
    cleanup();
    render(<CommitteeQueue />);
    expect(tab("منتهية").getAttribute("aria-selected")).toBe("true");
  });

  it("التبويبات أهداف لمس 44px وتلتف بلا تمرير أفقي", () => {
    auth.user = CHAIR;
    render(<CommitteeQueue />);
    const list = screen.getByRole("tablist");
    expect(list.className).toContain("flex-wrap");
    for (const item of within(list).getAllByRole("tab"))
      expect(item.className).toContain("min-h-11");
    expect(
      within(list)
        .getAllByRole("tab")
        .map(item => item.textContent)
    ).toEqual(["بانتظار صوتي", "جولات مفتوحة", "منتهية", "قيد الإعداد", "لا تبلغ شرط العرض"]);
  });

  it("حالة فارغة واضحة لكل تبويب", () => {
    render(<CommitteeQueue />);
    expect(screen.getByText("لا توجد جولات بانتظار صوتك الآن.")).toBeTruthy();
  });

  describe("تبويب «لا تبلغ شرط العرض» (مصدر T21)", () => {
    const t21Row = (id: number, name: string) => ({
      application: {
        id,
        state: "under_review",
        referenceCode: "مرجع",
        updatedAt: "2026-10-01T10:00:00Z",
        requestStatus: "submitted",
        deliberationStatus: "not_required",
      },
      supportTypeName: name,
    });
    it("يعرض للرئيس طلب not_required/submitted قسمًا مستقلًا بزر «سجّل القرار» يفتح صفحة الطلب، ويستثني غيره", () => {
      auth.user = CHAIR;
      s.queue = [
        t21Row(50, "نفقة دون الحد"),
        {
          application: {
            id: 7,
            state: "ready_for_committee",
            referenceCode: "م",
            requestStatus: "submitted",
            deliberationStatus: "in_preparation",
          },
          supportTypeName: "دعم الإيجار",
        },
      ];
      render(<CommitteeQueue />);
      fireEvent.click(tab("لا تبلغ شرط العرض"));
      const section = screen.getByRole("region", {
        name: "لا تبلغ شرط العرض على اللجنة: بانتظار قرار عدم العرض (1)",
      });
      expect(
        within(section).getByRole("article", { name: "طلب رقم 50: نفقة دون الحد" })
      ).toBeTruthy();
      expect(within(section).getByText(/لم تُحل إلى اللجنة/)).toBeTruthy();
      expect(screen.queryByRole("article", { name: "طلب رقم 7: دعم الإيجار" })).toBeNull();
      const decide = within(section).getByRole("button", { name: "سجّل القرار" });
      expect(decide.className).toContain("min-h-11");
      fireEvent.click(decide);
      expect(window.location.pathname).toBe("/application/50");
    });

    it("لا يُطلب reviewQueue للرئيس قبل فتح التبويب، ثم يُطلب عند فتحه", () => {
      auth.user = CHAIR;
      render(<CommitteeQueue />);
      expect(s.queueCalls).toHaveLength(0);
      fireEvent.click(tab("لا تبلغ شرط العرض"));
      expect(s.queueCalls.at(-1)?.enabled).toBe(true);
    });

    it("حالة فارغة عربية حين لا طلبات دون الحد", () => {
      auth.user = CHAIR;
      render(<CommitteeQueue />);
      fireEvent.click(tab("لا تبلغ شرط العرض"));
      expect(screen.getByText("لا توجد طلبات لا تبلغ شرط العرض بانتظار القرار.")).toBeTruthy();
    });

    it("لا يظهر التبويب لمن لا يملك decision.record ولا يُطلب reviewQueue", () => {
      render(<CommitteeQueue />);
      expect(screen.queryByRole("tab", { name: "لا تبلغ شرط العرض" })).toBeNull();
      expect(s.queueCalls).toHaveLength(0);
    });
  });

  it("يمنع الباحث ومدير النظام دون استدعاء أي قائمة", () => {
    for (const roles of [["researcher"], ["system_admin"]]) {
      auth.user = { id: 2, name: "موظف", roles };
      render(<CommitteeQueue />);
      // النص الظاهر «ملف العرض رقم 12» لا «الحزمة #12»، و«طلبات اللجنة» لا «حزمة اللجنة».
      expect(screen.getByRole("heading", { name: "طلبات اللجنة لأعضاء اللجنة فقط" })).toBeTruthy();
      cleanup();
    }
    expect(s.roundCalls).toHaveLength(0);
    expect(s.prepCalls).toHaveLength(0);
    expect(s.queueCalls).toHaveLength(0);
  });
});
