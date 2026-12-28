import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ roles: ["auditor"] as string[] }));
const state = vi.hoisted(() => ({
  query: {
    data: undefined as unknown,
    isLoading: false,
    error: null as { message: string } | null,
  },
  calls: [] as Array<{ input: unknown; enabled?: boolean }>,
  options: [] as unknown[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 9, role: "staff", roles: auth.roles, name: "موظف" },
  }),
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
    audit: {
      traceChain: {
        useQuery: (input: unknown, options?: { enabled?: boolean }) => {
          state.calls.push({ input, enabled: options?.enabled });
          state.options.push(options);
          return state.query;
        },
      },
    },
  },
}));

import TraceChain from "@/pages/TraceChain";

const at = (second: number) => new Date(Date.UTC(2026, 9, 1, 8, 0, second));
const chain = {
  application: { id: 42, referenceCode: "SUP-2026-0ABC12", supportTypeName: "نفقة" },
  links: [
    {
      kind: "source",
      id: "ps:3",
      at: at(1),
      prevRef: null,
      labelAr: "نص المصدر",
      details: {
        sourceKey: "referenceCases_1",
        title: "البند الأول",
        sectionLabel: null,
        clauseReference: null,
        originalText: "نص البند.",
      },
    },
    {
      kind: "interpretation",
      id: "ps:3:i",
      at: at(1),
      prevRef: { kind: "source", id: "ps:3" },
      labelAr: "التفسير المؤسسي",
      details: {
        sourceKey: "referenceCases_1",
        executionMode: "automatic",
        interpretation: "التفسير المعتمد.",
      },
    },
    {
      kind: "policy_version",
      id: 7,
      at: at(2),
      prevRef: { kind: "interpretation", id: "ps:3:i" },
      labelAr: "نسخة السياسة",
      details: {
        versionNumber: 2,
        status: "published",
        contentHash: "a".repeat(64),
        effectiveFrom: at(2).toISOString(),
      },
    },
    {
      kind: "fact",
      id: 11,
      at: at(3),
      prevRef: { kind: "policy_version", id: 7 },
      labelAr: "حقيقة: صُحّحت بحقيقة لاحقة",
      details: {
        fieldKey: "monthlyIncome",
        valueKind: "declared",
        evidenceState: "declared",
        supersedesFactId: null,
        superseded: true,
      },
    },
    {
      kind: "decision",
      id: 50,
      at: null,
      prevRef: { kind: "fact", id: 11 },
      labelAr: "القرار: اعتماد، تصويت اللجنة",
      details: { result: "approved", basis: "committee_vote", supersedesDecisionId: null },
    },
  ],
  gaps: [{ kind: "commitment", messageAr: "اقتراح لأسرة بلا التزام" }],
  payment: {
    status: "not_created",
    messageAr: "لا دفعة هنا: ينتهي عمل المنصة باعتماد المنفعة، والصرف خارجها.",
  },
};

describe("صفحة سلسلة التتبع", () => {
  afterEach(() => {
    cleanup();
    auth.roles = ["auditor"];
    state.query = { data: undefined, isLoading: false, error: null };
    state.calls = [];
    state.options = [];
  });

  it("خط زمني عمودي: بطاقة لكل حلقة بتسميتها العربية، والتاريخ والمعرّف LTR، و«السابق» رابط داخلي إلى الحلقة السابقة", () => {
    state.query = { data: chain, isLoading: false, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    expect(state.calls).toEqual([{ input: { applicationId: 42 }, enabled: undefined }]);
    const list = screen.getByRole("list", { name: "حلقات السلسلة" });
    expect(list.tagName).toBe("OL");
    // بطاقات الحلقات بمعرّفاتها (trace-link-i)؛ ومجموعة المصدر والتفسير عنصر قائمة يحويها.
    const cards = Array.from(list.querySelectorAll<HTMLElement>("li[id^='trace-link-']"));
    expect(cards).toHaveLength(5);
    expect(within(cards[0]).getByRole("heading").textContent).toBe("نص المصدر");
    expect(within(cards[4]).getByRole("heading").textContent).toBe("القرار: اعتماد، تصويت اللجنة");
    const id = within(cards[2]).getByTestId("trace-link-id");
    expect(id.textContent).toBe("7");
    expect(id.getAttribute("dir")).toBe("ltr");
    const time = cards[2].querySelector("time")!;
    // نص عربي («26 ديسمبر 2026»): داخل dir="ltr" يظهر اليوم بعد السنة، فيتبع اتجاه الصفحة.
    expect(time.closest("[dir=ltr]")).toBeNull();
    expect(time.getAttribute("dateTime")).toBe(at(2).toISOString());
    expect(within(cards[4]).getByText("بلا تاريخ مسجل")).toBeTruthy();
    // الأولى بداية السلسلة، وغيرها «السابق» رابط داخلي إلى بطاقة الحلقة السابقة.
    expect(within(cards[0]).getByText("بداية السلسلة")).toBeTruthy();
    const previous = within(cards[3]).getByRole("link", { name: /السابق/ });
    expect(previous.getAttribute("href")).toBe(`#${cards[2].id}`);
    expect(previous.className).toContain("min-h-11");
    expect(previous.textContent).toContain("نسخة السياسة");
    // التفاصيل الثانوية في details، والمفاتيح التقنية والقيم LTR.
    const details = cards[2].querySelector("details")!;
    expect(details.querySelector("summary")!.className).toContain("min-h-11");
    expect(within(details).getByText("رقم النسخة")).toBeTruthy();
    expect(within(details).getByText("a".repeat(64)).getAttribute("dir")).toBe("ltr");
    expect(within(cards[3]).getByText("نعم")).toBeTruthy();
  });

  it("حلقات المصدر والتفسير المتكررة في رأس السلسلة مطوية في details واحد بعددها، فالنسخة والتقييم والقرار ظاهرة مباشرة، و«السابق» إلى حلقة مطوية يفتحها", () => {
    const sources = Array.from({ length: 6 }, (_, index) => [
      {
        kind: "source",
        id: `ps:${index + 1}`,
        at: at(1),
        prevRef: null,
        labelAr: "نص المصدر",
        details: { sourceKey: `tpl.sample.${index + 1}` },
      },
      {
        kind: "interpretation",
        id: `ps:${index + 1}:i`,
        at: at(1),
        prevRef: null,
        labelAr: "التفسير المؤسسي",
        details: { sourceKey: `tpl.sample.${index + 1}` },
      },
    ]).flat();
    const rest = [
      {
        kind: "policy_version",
        id: 7,
        at: at(2),
        prevRef: { kind: "interpretation", id: "ps:6:i" },
        labelAr: "نسخة السياسة",
        details: {},
      },
      {
        kind: "evaluation",
        id: 21,
        at: at(3),
        prevRef: { kind: "policy_version", id: 7 },
        labelAr: "التقييم",
        details: {},
      },
      {
        kind: "decision",
        id: 50,
        at: at(4),
        prevRef: { kind: "evaluation", id: 21 },
        labelAr: "القرار: اعتماد، تصويت اللجنة",
        details: {},
      },
    ];
    state.query = {
      data: { ...chain, links: [...sources, ...rest], gaps: [] },
      isLoading: false,
      error: null,
    };
    render(<TraceChain params={{ id: "42" }} />);
    const list = screen.getByRole("list", { name: "حلقات السلسلة" });
    const group = within(list).getByTestId("trace-sources-group") as HTMLDetailsElement;
    expect(group.tagName).toBe("DETAILS");
    expect(group.open).toBe(false);
    const summary = group.querySelector("summary")!;
    expect(summary.className).toContain("min-h-11");
    expect(summary.textContent).toContain("نصوص المصدر وتفسيرها");
    expect(within(summary).getByText("12").getAttribute("dir")).toBe("ltr");
    expect(group.querySelectorAll("li[id^='trace-link-']")).toHaveLength(12);
    // النسخة والتقييم والقرار خارج المجموعة المطوية، بأرقام حلقاتها في السلسلة كاملة.
    const version = list.querySelector<HTMLElement>("#trace-link-12")!;
    expect(group.contains(version)).toBe(false);
    expect(within(version).getByRole("heading").textContent).toBe("نسخة السياسة");
    expect(group.contains(list.querySelector("#trace-link-14"))).toBe(false);
    const previous = within(version).getByRole("link", { name: /السابق/ });
    expect(previous.getAttribute("href")).toBe("#trace-link-11");
    fireEvent.click(previous);
    expect(group.open).toBe(true);
  });

  it("كل استدعاء يكتب صف وصول، فلا إعادة جلب عند التركيز أو عودة الاتصال ولا إعادة محاولة بعد فشل", () => {
    state.query = { data: chain, isLoading: false, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    expect(state.options).toHaveLength(1);
    expect(state.options[0]).toMatchObject({
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
    expect(screen.getByText("كل فتح لهذه الصفحة يُسجَّل في سجل الوصول.")).toBeTruthy();
  });

  it("الفجوات بتنبيه، ورسالة الدفع، ورقم المرجع ورقم الطلب LTR", () => {
    state.query = { data: chain, isLoading: false, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    const gaps = screen.getByRole("alert");
    expect(gaps.textContent).toContain("اقتراح لأسرة بلا التزام");
    expect(screen.getByText("SUP-2026-0ABC12").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("42").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText(/لا دفعة هنا/)).toBeTruthy();
  });

  it("حالة الدفع أول ما يُعرض قبل الحلقات، وطول القائمة يُقطع بـ«عرض المزيد»", () => {
    const many = Array.from({ length: 25 }, (_, n) => ({
      kind: "fact",
      id: 100 + n,
      at: at(n),
      prevRef: null,
      labelAr: `حقيقة ${n}`,
      details: {},
    }));
    state.query = { data: { ...chain, links: many }, isLoading: false, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    const payment = screen.getByRole("note", { name: "حالة الدفع" });
    const list = screen.getByRole("list", { name: "حلقات السلسلة" });
    expect(payment.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.querySelectorAll("li[id^='trace-link-']")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "عرض المزيد من الحلقات" }));
    expect(list.querySelectorAll("li[id^='trace-link-']")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "عرض المزيد من الحلقات" }));
    expect(list.querySelectorAll("li[id^='trace-link-']")).toHaveLength(25);
    expect(screen.queryByRole("button", { name: "عرض المزيد من الحلقات" })).toBeNull();
  });

  it("حالات التحميل والفراغ والخطأ صريحة، وبلا فجوات لا تنبيه", () => {
    state.query = { data: undefined, isLoading: true, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    expect(screen.getByRole("status").textContent).toContain("يجري تحميل سلسلة التتبع");
    cleanup();
    state.query = { data: { ...chain, links: [], gaps: [] }, isLoading: false, error: null };
    render(<TraceChain params={{ id: "42" }} />);
    expect(screen.getByText("لا حلقات مسجلة لهذا الطلب بعد.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    state.query = { data: undefined, isLoading: false, error: { message: "الطلب غير موجود." } };
    render(<TraceChain params={{ id: "42" }} />);
    expect(screen.getByRole("alert").textContent).toContain("الطلب غير موجود.");
  });

  it("المدقق وحده: الباحث وعضو اللجنة ومدير النظام وصاحب الاعتماد يرون المنع ولا يُطلب شيء، والرقم غير الصالح لا يُطلب", () => {
    for (const roles of [
      ["researcher"],
      ["committee_member"],
      ["system_admin"],
      ["approval_authority"],
    ]) {
      auth.roles = roles;
      render(<TraceChain params={{ id: "42" }} />);
      expect(screen.getByRole("alert").textContent, roles.join()).toContain(
        "لا تملك صلاحية قراءة سلسلة التتبع"
      );
      cleanup();
    }
    expect(state.calls).toEqual([]);
    auth.roles = ["auditor"];
    render(<TraceChain params={{ id: "abc" }} />);
    expect(screen.getByRole("alert").textContent).toContain("رقم الطلب غير صالح");
    expect(state.calls).toEqual([]);
  });

  it("قواعد الجوال (360 و390 و430): الصفحة rtl، وبطاقات عمودية لا جداول، وكل هدف لمس 44px، وبلا عرض ثابت يسبب تمريرًا أفقيًا", () => {
    for (const width of [360, 390, 430]) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      state.query = { data: chain, isLoading: false, error: null };
      const { container } = render(<TraceChain params={{ id: "42" }} />);
      expect(container.querySelector("[dir='rtl']")).not.toBeNull();
      expect(container.querySelector("table")).toBeNull();
      for (const target of Array.from(
        container.querySelectorAll("main a, main button, main summary")
      ))
        expect(target.className, target.textContent ?? "").toContain("min-h-11");
      expect(container.innerHTML).not.toMatch(/\b(?:min-)?w-\[\d+px\]/);
      for (const card of Array.from(container.querySelectorAll("ol > li")))
        expect(card.className).toContain("min-w-0");
      cleanup();
    }
  });
});
