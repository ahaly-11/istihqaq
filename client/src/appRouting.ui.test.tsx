import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/pages/Home", () => ({ default: () => <div>الصفحة الرئيسية</div> }));
vi.mock("@/pages/NotFound", () => ({ default: () => <div>هذه الصفحة غير متاحة</div> }));
vi.mock("@/pages/Apply", () => ({ default: () => <div>صفحة التقديم</div> }));
vi.mock("@/pages/ApplicationDetail", () => ({
  default: ({ params }: { params?: { id?: string } }) => <div>تفاصيل الطلب {params?.id}</div>,
}));
vi.mock("@/pages/AdminDashboard", () => ({ default: () => <div>لوحة الإدارة</div> }));
vi.mock("@/pages/Login", () => ({ default: () => <div>صفحة الدخول</div> }));
vi.mock("@/pages/UsersManagement", () => ({ default: () => <div>إدارة حسابات الموظفين</div> }));
vi.mock("@/pages/CommitteeQueue", () => ({ default: () => <div>حزمة اللجنة</div> }));
vi.mock("@/pages/ProxyApply", () => ({ default: () => <div>التقديم بالنيابة</div> }));
vi.mock("@/pages/FinanceBenefits", () => ({ default: () => <div>المنافع المعتمدة</div> }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));

import App from "@/App";
import RouteFallback from "@/components/RouteFallback";

const appSource = readFileSync(path.resolve("client/src/App.tsx"), "utf8");
const go = (path: string) => window.history.pushState({}, "", path);

describe("توجيه التطبيق مع تقسيم الحزم", () => {
  afterEach(() => {
    cleanup();
    go("/");
  });

  it("يحمّل صفحات المسارات الثانوية عند الطلب بدل ضمها كلها في الحزمة الأولى", () => {
    for (const page of [
      "Apply",
      "AdminDashboard",
      "ApplicationDetail",
      "MyApplications",
      "CaseworkWorkspace",
      "AuditCenter",
      "AdminAnalytics",
      "Login",
      "UsersManagement",
      "CommitteeQueue",
      "ProxyApply",
      "FinanceBenefits",
    ]) {
      expect(appSource).toContain(`lazyWithRetry(() => import("./pages/${page}"))`);
      expect(appSource).not.toContain(`import ${page} from`);
    }
    expect(appSource).toContain("<Suspense fallback={<RouteFallback />}>");
  });

  it("يعرض هيكل تحميل عربيًا يمكن للقارئ الصوتي فهمه ثم يعرض الصفحة المطلوبة", async () => {
    go("/apply");
    render(<App />);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toContain("جارٍ تحميل الصفحة");
    expect(await screen.findByText("صفحة التقديم")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("يوجه /login إلى صفحة الدخول المحمّلة عند الطلب", async () => {
    go("/login?next=%2Fapply");
    render(<App />);
    expect(await screen.findByText("صفحة الدخول")).toBeTruthy();
  });

  it("يمرر معرّف الطلب إلى صفحة التفاصيل المحمّلة عند الطلب", async () => {
    go("/application/42");
    render(<App />);
    expect(await screen.findByText("تفاصيل الطلب 42")).toBeTruthy();
  });

  it.each([
    ["/admin/users", "إدارة حسابات الموظفين"],
    ["/committee", "حزمة اللجنة"],
    ["/proxy", "التقديم بالنيابة"],
    ["/finance", "المنافع المعتمدة"],
  ])("يوجه %s إلى صفحة الأطراف الخاصة به المحمّلة عند الطلب", async (route, label) => {
    go(route);
    render(<App />);
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByText("لوحة الإدارة")).toBeNull();
  });

  it("يبقي الرئيسية وصفحة عدم العثور فورية دون انتظار تحميل", async () => {
    render(<App />);
    expect(screen.getByText("الصفحة الرئيسية")).toBeTruthy();
    cleanup();
    go("/no-such-page");
    await act(async () => {
      render(<App />);
    });
    expect(screen.getByText("هذه الصفحة غير متاحة")).toBeTruthy();
  });

  it("هيكل التحميل خفيف ويتجه من اليمين ولا يُقرأ محتواه الزخرفي", () => {
    render(<RouteFallback />);
    const status = screen.getByRole("status");
    expect(status.getAttribute("dir")).toBe("rtl");
    expect(status.querySelector('[aria-hidden="true"]')).toBeTruthy();
    expect(
      readFileSync(path.resolve("client/src/components/RouteFallback.tsx"), "utf8").match(
        /^import .+$/gm
      )
    ).toEqual(['import React from "react";']);
  });
});
