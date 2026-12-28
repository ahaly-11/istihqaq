import React from "react";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/pages/CompleteApplication", () => ({ default: () => <div>صفحة الاستكمال</div> }));
vi.mock("@/pages/Notifications", () => ({ default: () => <div>صفحة الإشعارات</div> }));
vi.mock("@/pages/DecisionRegister", () => ({ default: () => <div>صفحة سجل القرارات</div> }));
vi.mock("@/pages/ApplicationDetail", () => ({ default: () => <div>تفاصيل الطلب</div> }));
vi.mock("@/pages/Home", () => ({ default: () => <div>الصفحة الرئيسية</div> }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));

import App from "@/App";
import {
  ActionBar,
  ActionSheet,
  AxisChips,
  DeadlineBadge,
  NotificationBell,
  StatusCard,
  StopReasonList,
  missingSummaryAr,
} from "@/components/workflow";
import { INITIAL_AXES, applyAxisPatch } from "@shared/workflow/axes";
import { deriveApplicantStatus } from "@shared/workflow/applicantStatus";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";

const go = (url: string) => window.history.pushState({}, "", url);

describe("مسارات التطبيق في App.tsx", () => {
  afterEach(() => {
    cleanup();
    go("/");
  });

  it("الصفحات الجديدة محمّلة عند الطلب، ومسار الاستكمال قبل صفحة الطلب", () => {
    const source = readFileSync(path.resolve("client/src/App.tsx"), "utf8");
    for (const page of ["CompleteApplication", "Notifications", "DecisionRegister"])
      expect(source).toContain(`lazyWithRetry(() => import("./pages/${page}"))`);
    expect(source.indexOf('"/application/:id/complete"')).toBeLessThan(
      source.indexOf('"/application/:id"')
    );
  });

  it.each([
    ["/application/5/complete", "صفحة الاستكمال"],
    ["/notifications", "صفحة الإشعارات"],
    ["/admin/decisions", "صفحة سجل القرارات"],
    ["/application/5", "تفاصيل الطلب"],
  ])("يوجه %s إلى صفحته", async (url, text) => {
    go(url);
    render(<App />);
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe("مكونات سير العمل المشتركة (client/src/components/workflow)", () => {
  afterEach(cleanup);

  it("بطاقة المتقدم تعرض العبارة المشتقة وزر الإجراء التالي بهدف لمس 44px", () => {
    const status = deriveApplicantStatus(
      applyAxisPatch(INITIAL_AXES, { request: "submitted", verification: "incomplete" }),
      { applicationId: 4, referenceLabel: "مرجع", openCompletionItemsAr: ["صورة الهوية"] }
    );
    render(<StatusCard audience="applicant" status={status} />);
    expect(screen.getByTestId("applicant-status").textContent).toContain("نحتاج منك: صورة الهوية");
    const action = screen.getByRole("link", { name: "أرسل المطلوب" });
    expect(action.getAttribute("href")).toBe("/application/4/complete");
    expect(action.className).toContain("min-h-11");
  });

  it("بطاقة الموظف تطوي المحاور، وشاراتها عربية وتخفي التمويل والدفع على قيمتيهما الأوليين", () => {
    render(
      <StatusCard
        audience="staff"
        axes={applyAxisPatch(INITIAL_AXES, { request: "submitted", verification: "conflicting" })}
      />
    );
    expect(screen.queryByTestId("axis-request")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /حالة الطلب/ }));
    expect(screen.getByTestId("axis-verification").textContent).toContain("متعارض");
    expect(screen.queryByTestId("axis-funding")).toBeNull();
    expect(screen.queryByTestId("axis-payment")).toBeNull();
    cleanup();
    render(<AxisChips axes={INITIAL_AXES} />);
    expect(screen.getByRole("list").textContent).not.toMatch(/[A-Za-z_]/);
  });

  it("رموز التوقف: رسالة الموظف للموظف، ورسالة آمنة فقط للمتقدم، ولا شيء لرموز فصل الواجبات", () => {
    render(<StopReasonList stops={["party_conflict", "state_conflict"]} audience="staff" />);
    // رسالة الموظف بلا رقم القاعدة (shared/workflow/stopReasons.ts).
    expect(screen.getByTestId("stop-reasons").textContent).toContain(
      "لا يتعامل صاحب الطلب أو من أدخله بالنيابة مع الطلب."
    );
    expect(screen.getByTestId("stop-reasons").textContent).not.toContain("القاعدة");
    cleanup();
    render(<StopReasonList stops={["party_conflict"]} audience="applicant" />);
    expect(screen.queryByTestId("stop-reasons")).toBeNull();
    expect(
      workflowStopsFromError({ data: { workflow: { stops: ["state_conflict", "رمز مجهول"] } } })
    ).toEqual(["state_conflict"]);
    expect(workflowStopsFromError(new Error("x"))).toEqual([]);
  });

  it("شارة المهلة تعرض الأيام المتبقية في dir=ltr والتاريخ والساعة معزولين بـ bdi، والجرس يعرض العدد", () => {
    render(
      <DeadlineBadge
        dueAt={new Date("2026-10-20T20:59:59Z")}
        now={new Date("2026-10-08T09:00:00Z")}
      />
    );
    const badge = screen.getByTestId("deadline-badge");
    expect(badge.textContent).toContain("باقي");
    // العدد وحده في dir=ltr؛ التاريخ والساعة فيهما كلمات عربية فيُعزلان بـ bdi حتى لا ينعكس ترتيبهما («أكتوبر 2026 20»).
    expect(badge.querySelectorAll('[dir="ltr"]').length).toBe(1);
    const isolated = Array.from(badge.querySelectorAll("bdi")).map(node => node.textContent);
    expect(isolated).toHaveLength(2);
    expect(isolated[0]).toMatch(/^\d+ \S+ \d{4}$/);
    expect(badge.querySelectorAll('bdi[dir="ltr"]').length).toBe(0);
    cleanup();
    render(<NotificationBell count={3} />);
    expect(screen.getByTestId("notification-bell").getAttribute("aria-label")).toBe(
      "الإشعارات: 3 غير مقروء"
    );
    expect(screen.getByTestId("notification-bell").getAttribute("href")).toBe("/notifications");
  });

  it("درج الإجراء ينقل التركيز إلى عنوانه عند الفتح، وترويسته لا تنضغط ومحاذاتها للبداية، والتمرير في جسمه وحده", async () => {
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <textarea aria-label="حقل خلف الدرج" />
          <button type="button" onClick={() => setOpen(true)}>
            افتح الدرج
          </button>
          <ActionSheet
            open={open}
            onOpenChange={setOpen}
            title="تسجيل الحكم"
            description="الحكم يُضاف ولا يُعدَّل؛ التصحيح حكم جديد يذكر سببه."
          >
            <textarea aria-label="المبرر" />
          </ActionSheet>
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "افتح الدرج" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    const title = within(dialog).getByText("تسجيل الحكم");
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(title.getAttribute("tabindex")).toBe("-1");
    const header = title.parentElement as HTMLElement;
    expect(header.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "shrink-0",
        "text-start",
        "group-data-[vaul-drawer-direction=bottom]/drawer-content:text-start",
      ])
    );
    expect(header.className).not.toContain("bottom]/drawer-content:text-center");
    expect(within(dialog).getByTestId("action-sheet-body").className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-h-0", "flex-1", "overflow-y-auto"])
    );
  });

  it("ActionBar يعرض ما ينقص ملخصًا في منطقة role=status بدل التلميح", () => {
    expect(missingSummaryAr(["سبب الاعتراض", "نص الاعتراض"])).toBe(
      "ينقص: سبب الاعتراض، ونص الاعتراض"
    );
    expect(missingSummaryAr([])).toBe("");
    render(<ActionBar label="أرسل" onAction={() => undefined} hint="راجع ثم أرسل." />);
    expect(screen.getByTestId("action-bar-status").textContent).toBe("");
    expect(screen.getByText("راجع ثم أرسل.")).toBeTruthy();
    cleanup();
    render(
      <ActionBar
        label="أرسل"
        onAction={() => undefined}
        hint="راجع ثم أرسل."
        missing={["سبب الاعتراض"]}
      />
    );
    expect(screen.getByTestId("action-bar-status").textContent).toBe("ينقص: سبب الاعتراض");
    expect(screen.queryByText("راجع ثم أرسل.")).toBeNull();
  });

  it("مفتاح منع التكرار uuid صالح لـ z.string().uuid()", () => {
    const key = newIdempotencyKey();
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newIdempotencyKey()).not.toBe(key);
  });
});
