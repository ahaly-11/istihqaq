import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const createSecond = vi.fn();
const createCaseWorker = vi.fn();
const auth = vi.hoisted(() => ({ roles: ["auditor"] as string[], demoEnabled: true }));
const calls = vi.hoisted(() => ({
  list: [] as Array<{ name: string; enabled?: boolean; input?: unknown }>,
}));
const extra = vi.hoisted(() => ({ items: [] as unknown[] }));
/** حالة كل قراءة: loading أو error تبدّل الإرجاع لاختبار الحالات الصريحة. */
const status = vi.hoisted(() => ({
  byName: {} as Record<string, "loading" | "error" | undefined>,
}));
const query = vi.hoisted(() => (name: string, data: (input?: unknown) => unknown) => ({
  useQuery: (input?: unknown, options?: { enabled?: boolean }) => {
    calls.list.push({ name, enabled: options?.enabled, input });
    const mode = status.byName[name];
    if (options?.enabled === false) return { data: undefined, isLoading: false, error: null };
    if (mode === "loading") return { data: undefined, isLoading: true, error: null };
    if (mode === "error")
      return { data: undefined, isLoading: false, error: { message: "تعذر تحميل السجل الآن." } };
    return { data: data(input), isLoading: false, error: null };
  },
}));
const jobs = vi.hoisted(() => ({ items: [] as unknown[] }));
const accessPages = vi.hoisted(() => ({
  byCursor: {} as Record<string, { items: unknown[]; nextCursor: number | null }>,
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: 1,
      role: auth.roles.includes("applicant") ? "applicant" : "staff",
      roles: auth.roles,
      name: "المستخدم الأول",
    },
    refresh: vi.fn(),
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      users: {
        demoSecondStatus: { invalidate: vi.fn() },
        demoCaseWorkerStatus: { invalidate: vi.fn() },
      },
      audit: { list: { invalidate: vi.fn() } },
    }),
    audit: {
      jobRuns: query("audit.jobRuns", () => ({ items: jobs.items })),
      accessLog: query(
        "audit.accessLog",
        input =>
          accessPages.byCursor[
            String((input as { cursor?: number } | undefined)?.cursor ?? "first")
          ] ?? { items: [], nextCursor: null }
      ),
      list: query("audit.list", () => ({
        summary: {
          total: 2,
          matchedEvents: 1 + extra.items.length,
          preDisbursementApprovals: 1,
          systemEvents: 1,
        },
        items: [
          {
            id: "system-8",
            scope: "بيئة التجربة",
            eventType: "demo_admin_second_created",
            message: "تغيرت المهمة من in_progress إلى completed بعد verified.",
            createdAt: new Date("2026-08-25T11:00:00Z"),
            referenceCode: null,
            actorName: "المسؤول الأول",
            actorRole: "staff",
          },
          ...extra.items,
        ],
      })),
    },
    users: {
      demoSecondStatus: query("users.demoSecondStatus", () => ({ isReady: false, name: null })),
      createSecondDemoAdmin: { useMutation: () => ({ mutate: createSecond, isPending: false }) },
      demoCaseWorkerStatus: query("users.demoCaseWorkerStatus", () => ({
        isReady: false,
        name: null,
      })),
      createDemoCaseWorker: { useMutation: () => ({ mutate: createCaseWorker, isPending: false }) },
    },
    auth: {
      demoSignIn: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      demoOptions: query("auth.demoOptions", () => ({ enabled: auth.demoEnabled })),
    },
  },
}));

import AuditCenter, { actorKindLabel } from "@/pages/AuditCenter";

const enabledQueries = () =>
  Array.from(
    new Set(calls.list.filter(call => call.enabled !== false).map(call => call.name))
  ).sort();
describe("واجهة مركز سجل التدقيق", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    calls.list = [];
    auth.roles = ["auditor"];
    auth.demoEnabled = true;
    extra.items = [];
    jobs.items = [];
    accessPages.byCursor = {};
    status.byName = {};
  });

  it("استعمال الاستثناء المعلن وأحداث الحسابات والسجل في المرشح بأسمائها، ورسالة الاستثناء العربية ظاهرة كما هي، ورقم المرجع الفعلي ظاهر", () => {
    const message =
      "استُعمل الاستثناء المعلن «اعتماد المنفعة ممن سجّل قرار اللجنة أو صوّت في جولته» وفق بند «منح الأدوار الحساسة» في سجل القرارات، إذ لم يوجد صاحب صلاحية مستقل متاح. الطلب رقم 123.";
    extra.items = [
      {
        id: "system-9",
        scope: "حوكمة المنصة",
        eventType: "sod_exception_used",
        message,
        createdAt: new Date("2026-10-10T09:00:00Z"),
        referenceCode: null,
        actorName: "صاحب اعتماد",
        actorRole: "staff",
      },
      {
        id: "application-5",
        scope: "طلب دعم",
        eventType: "benefit_pre_disbursement_approved",
        message: "سُجل الاعتماد المستقل رقم 1 لاقتراح المنفعة.",
        createdAt: new Date("2026-10-10T08:00:00Z"),
        referenceCode: "SUP-2026-0ABC12",
        actorName: "صاحب اعتماد",
        actorRole: "staff",
      },
    ];
    render(<AuditCenter />);
    const options = Array.from(
      screen.getByRole("combobox", { name: /نوع الحدث/ }).querySelectorAll("option")
    ).map(option => option.getAttribute("value"));
    for (const type of [
      "sod_exception_used",
      "user_staff_created",
      "user_roles_changed",
      "user_credentials_reset",
      "user_staff_provisioned_cli",
      "institutional_decision_resolved",
      "institutional_decision_blocking_changed",
      "institutional_decision_superseded",
      "committee_membership_granted",
      "committee_membership_ended",
      "delegation_granted",
    ])
      expect(options, type).toContain(type);
    expect(screen.getAllByText("استعمال استثناء معلن من فصل الواجبات").length).toBeGreaterThan(0);
    expect(screen.getByText(message)).toBeTruthy();
    const reference = screen.getByTestId("audit-reference");
    expect(reference.textContent).toBe("SUP-2026-0ABC12");
    expect(reference.tagName).toBe("BDI");
    expect(reference.getAttribute("dir")).toBe("ltr");
    expect(screen.queryByText(/مرجع طلب مسجل/)).toBeNull();
  });

  it("يعرض للمدقق السجل على عرض جوال من دون بيانات مصرفية ولا حسابات تجربة", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
    render(<AuditCenter />);
    expect(screen.getByText("مركز سجل التدقيق")).toBeTruthy();
    expect(screen.getByText("الفترة الزمنية")).toBeTruthy();
    expect(screen.getByText("مرجع الطلب")).toBeTruthy();
    expect(screen.getByText("نوع الحدث")).toBeTruthy();
    expect(screen.getByText("الأحداث المطابقة للمرشحات")).toBeTruthy();
    expect(screen.getByRole("button", { name: "تنزيل وثيقة السجل" }).className).toContain(
      "min-h-11"
    );
    expect(screen.getAllByText("تجهيز حساب تجربة لصاحب اعتماد ثانٍ").length).toBeGreaterThan(0);
    expect(screen.getByText(/قيد العمل.*مكتملة وموثقة.*موثق بعد التحقق/)).toBeTruthy();
    expect(screen.getByText(/الفاعل: المسؤول الأول — موظف/)).toBeTruthy();
    expect(screen.queryByText("in_progress")).toBeNull();
    expect(screen.queryByText("completed")).toBeNull();
    expect(screen.queryByText("verified")).toBeNull();
    expect(screen.getByText(/لا يعرض بيانات بنكية/)).toBeTruthy();
    expect(screen.queryByText("حسابات التجربة")).toBeNull();
    expect(enabledQueries()).toEqual(["audit.list"]);
  });

  it("يعرض لمدير النظام حسابات التجربة فقط مع تفعيل الدخول التجريبي، بلا سجل", () => {
    auth.roles = ["system_admin"];
    render(<AuditCenter />);
    expect(screen.getByRole("button", { name: "تجهيز صاحب الاعتماد" }).className).toContain(
      "min-h-11"
    );
    expect(screen.getByRole("button", { name: "تجهيز دارس الحالة" })).toBeTruthy();
    expect(screen.getByText("حسابات التجربة")).toBeTruthy();
    expect(screen.queryByText("الفترة الزمنية")).toBeNull();
    expect(enabledQueries()).toEqual([
      "auth.demoOptions",
      "users.demoCaseWorkerStatus",
      "users.demoSecondStatus",
    ]);
  });

  it("يرفض صاحب الاعتماد والمتقدم والباحث والمالية، ومدير النظام بلا دخول تجريبي، دون طلب أي سجل", () => {
    for (const roles of [
      ["approval_authority"],
      ["system_admin"],
      ["applicant"],
      ["researcher"],
      ["finance"],
    ]) {
      auth.roles = roles;
      auth.demoEnabled = false;
      calls.list = [];
      render(<AuditCenter />);
      expect(screen.getByRole("heading", { name: "لا توجد صلاحية للتدقيق المركزي" })).toBeTruthy();
      expect(enabledQueries().filter(name => name !== "auth.demoOptions")).toEqual([]);
      cleanup();
    }
  });

  it("يصف الفاعل بنوع حسابه لا بدور قديم", () => {
    expect(actorKindLabel("staff")).toBe(" — موظف");
    expect(actorKindLabel("applicant")).toBe(" — متقدم");
    expect(actorKindLabel("admin")).toBe("");
    expect(actorKindLabel(null)).toBe("");
  });

  it("تبويبات «الأحداث» و«تشغيل المهام» و«سجل الوصول»: الأحداث افتراضيًا، وكل تبويب يطلب سجله عند فتحه وحده، بأهداف 44px", () => {
    jobs.items = [
      {
        id: 3,
        jobName: "deadline_reminders",
        status: "succeeded",
        startedAt: new Date("2026-10-12T03:00:00Z"),
        finishedAt: new Date("2026-10-12T03:00:05Z"),
        processedCount: 12,
        errorMessage: null,
      },
      {
        id: 2,
        jobName: "sms_dispatch",
        status: "failed",
        startedAt: new Date("2026-10-12T02:00:00Z"),
        finishedAt: null,
        processedCount: 0,
        errorMessage: "provider timeout",
      },
    ];
    render(<AuditCenter />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual(["الأحداث", "تشغيل المهام", "سجل الوصول"]);
    for (const tab of tabs) expect(tab.className).toContain("min-h-11");
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(enabledQueries()).not.toContain("audit.jobRuns");
    expect(enabledQueries()).not.toContain("audit.accessLog");
    fireEvent.click(tabs[1]);
    expect(screen.getByRole("tab", { name: "تشغيل المهام" }).getAttribute("aria-selected")).toBe(
      "true"
    );
    expect(enabledQueries()).toContain("audit.jobRuns");
    expect(enabledQueries()).not.toContain("audit.accessLog");
    const panel = screen.getByRole("tabpanel", { name: "تشغيل المهام" });
    const cards = within(panel).getAllByRole("article");
    expect(within(cards[0]).getByText("تذكيرات المهل")).toBeTruthy();
    expect(within(cards[0]).getByText("نجح")).toBeTruthy();
    expect(within(cards[0]).getByText("12").getAttribute("dir")).toBe("ltr");
    expect(within(cards[1]).getByText("فشل")).toBeTruthy();
    // رسالة الخطأ التقنية في details وLTR، لا تُخفى.
    expect(within(cards[1]).getByText("provider timeout").getAttribute("dir")).toBe("ltr");
    expect(screen.queryByText("الأحداث الأحدث")).toBeNull();
  });

  it("تشغيل المهام: حالات التحميل والفراغ والخطأ صريحة", () => {
    status.byName["audit.jobRuns"] = "loading";
    render(<AuditCenter />);
    fireEvent.click(screen.getByRole("tab", { name: "تشغيل المهام" }));
    expect(screen.getByRole("status").textContent).toContain("يجري تحميل سجل تشغيل المهام");
    cleanup();
    status.byName["audit.jobRuns"] = "error";
    render(<AuditCenter />);
    fireEvent.click(screen.getByRole("tab", { name: "تشغيل المهام" }));
    expect(screen.getByRole("alert").textContent).toContain("تعذر تحميل السجل الآن.");
    cleanup();
    status.byName = {};
    render(<AuditCenter />);
    fireEvent.click(screen.getByRole("tab", { name: "تشغيل المهام" }));
    expect(screen.getByText("لا تشغيل مسجل للمهام بعد.")).toBeTruthy();
  });

  it("سجل الوصول بمؤشر الصفحات: «الأقدم» يطلب الصفحة بالمؤشر التالي و«الأحدث» يعود، والمورد والسماح بتسميات عربية ورقم المرجع LTR", () => {
    accessPages.byCursor = {
      first: {
        items: [
          {
            id: 40,
            userId: 5,
            actorName: "المدقق",
            applicationId: 7,
            referenceCode: "SUP-2026-0ABC12",
            resource: "trace_chain",
            resourceId: null,
            roundId: null,
            scope: "audit",
            allowed: true,
            createdAt: new Date("2026-10-12T09:00:00Z"),
          },
          {
            id: 39,
            userId: 6,
            actorName: "عضو لجنة",
            applicationId: 7,
            referenceCode: "SUP-2026-0ABC12",
            resource: "document",
            resourceId: 3,
            roundId: 2,
            scope: "committee",
            allowed: false,
            createdAt: new Date("2026-10-12T08:00:00Z"),
          },
        ],
        nextCursor: 39,
      },
      39: {
        items: [
          {
            id: 12,
            userId: 6,
            actorName: "عضو لجنة",
            applicationId: 8,
            referenceCode: "SUP-2026-0XYZ99",
            resource: "package",
            resourceId: 4,
            roundId: 2,
            scope: "committee",
            allowed: true,
            createdAt: new Date("2026-10-11T08:00:00Z"),
          },
        ],
        nextCursor: null,
      },
    };
    render(<AuditCenter />);
    fireEvent.click(screen.getByRole("tab", { name: "سجل الوصول" }));
    const panel = () => screen.getByRole("tabpanel", { name: "سجل الوصول" });
    let cards = within(panel()).getAllByRole("article");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("سلسلة التتبع")).toBeTruthy();
    expect(within(cards[0]).getByText("مسموح")).toBeTruthy();
    expect(within(cards[0]).getByText("SUP-2026-0ABC12").getAttribute("dir")).toBe("ltr");
    expect(within(cards[1]).getByText("مرفق")).toBeTruthy();
    expect(within(cards[1]).getByText("مرفوض")).toBeTruthy();
    expect(within(cards[1]).getByText("نطاق اللجنة")).toBeTruthy();
    const newer = within(panel()).getByRole("button", { name: "الأحدث" });
    expect(newer.hasAttribute("disabled")).toBe(true);
    const older = within(panel()).getByRole("button", { name: "الأقدم" });
    expect(older.className).toContain("min-h-11");
    fireEvent.click(older);
    expect(
      calls.list.filter(call => call.name === "audit.accessLog" && call.enabled !== false).at(-1)
        ?.input
    ).toEqual({ limit: 30, cursor: 39 });
    cards = within(panel()).getAllByRole("article");
    expect(cards).toHaveLength(1);
    // مورد سجل الوصول يُعرض «ملف العرض على اللجنة» لا «حزمة اللجنة».
    expect(within(cards[0]).getByText("ملف العرض على اللجنة")).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "الأقدم" }).hasAttribute("disabled")).toBe(
      true
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "الأحدث" }));
    expect(within(panel()).getAllByRole("article")).toHaveLength(2);
    expect(
      calls.list.filter(call => call.name === "audit.accessLog" && call.enabled !== false).at(-1)
        ?.input
    ).toEqual({ limit: 30, cursor: undefined });
  });

  it("زر «سلسلة التتبع» لكل حدث طلب برابط صفحته، ولا زر لحدث حوكمة بلا طلب", () => {
    extra.items = [
      {
        id: "application-5",
        source: "application",
        scope: "طلب دعم",
        eventType: "submitted",
        message: "تم حفظ الطلب.",
        createdAt: new Date("2026-10-10T08:00:00Z"),
        referenceCode: "SUP-2026-0ABC12",
        applicationId: 77,
        actorName: "متقدم",
        actorRole: "applicant",
      },
    ];
    render(<AuditCenter />);
    const links = screen.getAllByRole("link", { name: "سلسلة التتبع" });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/audit/application/77/trace");
    expect(links[0].className).toContain("min-h-11");
  });

  it("أحداث الدراسة وقرار البنود في بتسمياتها من presentationLabels في المرشح والسجل، لا «حدث مسجل»", () => {
    extra.items = [
      {
        id: "application-6",
        source: "application",
        scope: "طلب دعم",
        eventType: "items_decided",
        message: "سُجّل قرار البنود في جولة القرار.",
        createdAt: new Date("2026-10-10T08:00:00Z"),
        referenceCode: "SUP-2026-0ABC12",
        applicationId: 77,
        actorName: "رئيس",
        actorRole: "staff",
      },
    ];
    render(<AuditCenter />);
    const options = Array.from(
      screen.getByRole("combobox", { name: /نوع الحدث/ }).querySelectorAll("option")
    ).map(option => option.getAttribute("value"));
    for (const type of [
      "household_linked",
      "household_member_ended",
      "item_removed",
      "claim_registered",
      "items_decided",
    ])
      expect(options, type).toContain(type);
    expect(screen.getByRole("heading", { name: "قرار اللجنة في البنود" })).toBeTruthy();
  });
  it("الأحداث تُعرض بعشرة أولًا مع «عرض المزيد»", () => {
    extra.items = Array.from({ length: 24 }, (_, index) => ({
      id: `application-${index}`,
      scope: "طلب دعم",
      eventType: "submitted",
      message: `حدث رقم ${index}`,
      createdAt: new Date(Date.UTC(2026, 9, 10, 8, index)),
      referenceCode: null,
      actorName: "متقدم",
      actorRole: "applicant",
    }));
    render(<AuditCenter />);
    const panel = screen.getByRole("tabpanel", { name: "الأحداث" });
    expect(within(panel).getAllByRole("article")).toHaveLength(10);
    const more = within(panel).getByRole("button", { name: /عرض المزيد/ });
    expect(more.className).toContain("min-h-11");
    fireEvent.click(more);
    expect(within(panel).getAllByRole("article")).toHaveLength(20);
    fireEvent.click(within(panel).getByRole("button", { name: /عرض المزيد/ }));
    expect(within(panel).getAllByRole("article")).toHaveLength(25);
    expect(within(panel).queryByRole("button", { name: /عرض المزيد/ })).toBeNull();
  });

  it("إشعار الاقتطاع: الخادم يرجع الحد الأقصى (80) فيُعلن الاقتطاع دون ادعاء إجمالي، ويبقى «عرض المزيد» بالمتبقي", () => {
    extra.items = Array.from({ length: 79 }, (_, index) => ({
      id: `application-${index}`,
      scope: "طلب دعم",
      eventType: "submitted",
      message: `حدث رقم ${index}`,
      createdAt: new Date(Date.UTC(2026, 9, 10, 8, index)),
      referenceCode: null,
      actorName: "متقدم",
      actorRole: "applicant",
    }));
    render(<AuditCenter />);
    const notice = screen.getByRole("note", { name: /اقتطاع/ });
    expect(notice.textContent).toContain("80");
    expect(notice.textContent).toContain("ضيّق");
    expect(notice.textContent).not.toMatch(/من \d+ مطابق/);
    const panel = screen.getByRole("tabpanel", { name: "الأحداث" });
    expect(within(panel).getByRole("button", { name: /عرض المزيد/ }).textContent).toContain("70");
    cleanup();
    extra.items = [];
    render(<AuditCenter />);
    expect(screen.queryByRole("note", { name: /اقتطاع/ })).toBeNull();
  });

  it("إحصاءات السجل: حالة تحميل صريحة ثم حالة خطأ بإعادة محاولة بدل أصفار مضللة", () => {
    status.byName["audit.list"] = "loading";
    render(<AuditCenter />);
    expect(screen.getAllByTestId("loading-state").length).toBeGreaterThan(0);
    expect(screen.queryByText("الأحداث المطابقة للمرشحات")).toBeNull();
    cleanup();
    status.byName["audit.list"] = "error";
    render(<AuditCenter />);
    expect(screen.getByTestId("error-state").textContent).toContain("تعذر تحميل السجل الآن.");
    expect(screen.getByRole("button", { name: "إعادة المحاولة" }).className).toContain("min-h-11");
    expect(screen.queryByText("الأحداث المطابقة للمرشحات")).toBeNull();
  });
});
