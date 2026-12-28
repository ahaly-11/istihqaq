import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const types = vi.hoisted(() => ({
  data: [] as Array<{
    id: number;
    name: string;
    description: string | null;
    acceptingApplications?: boolean;
  }>,
  error: null as unknown,
  refetch: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: {
      list: {
        useQuery: () => ({
          isLoading: false,
          data: types.error ? undefined : types.data,
          error: types.error,
          refetch: types.refetch,
        }),
      },
    },
    notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, isAuthenticated: false, loading: false, logout: vi.fn() }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("wouter", () => ({
  useLocation: () => ["/", navigate],
  Link: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import Home from "@/pages/Home";

describe("الصفحة الرئيسية للمتقدم", () => {
  afterEach(() => {
    cleanup();
    navigate.mockClear();
    types.data = [];
    types.error = null;
    types.refetch.mockClear();
  });

  it("تعرض للمتقدم «ابدأ طلبك» و«طلباتي» ورابط دخول الموظفين فقط، وتوجه كلًّا إلى مساره", () => {
    render(<Home />);
    fireEvent.click(screen.getAllByRole("button", { name: "ابدأ طلبك" })[0]);
    expect(navigate).toHaveBeenLastCalledWith("/apply");
    fireEvent.click(screen.getAllByRole("button", { name: "طلباتي" })[0]);
    expect(navigate).toHaveBeenLastCalledWith("/my-applications");
    fireEvent.click(screen.getByRole("button", { name: "دخول الموظفين" }));
    expect(navigate).toHaveBeenLastCalledWith("/login");
  });

  it("صفحة المتقدم بلا حاسبة ولا روابط إدارة ولا إحصاءات ثابتة", () => {
    const { container } = render(<Home />);
    for (const text of ["بوابة الإدارة", "لوحة المسؤول", "معيار نشط", "مسودات", "حاسبة"]) {
      expect(container.textContent, text).not.toContain(text);
    }
    expect(container.querySelector('a[href="#calculator"]')).toBeNull();
    expect(container.querySelector("#calculator")).toBeNull();
  });

  it("النوع الذي لا يقبل طلبات يحمل شارة «غير متاح حاليًا»، والمتاح لا يحملها", () => {
    types.data = [
      { id: 1, name: "نفقة شهرية", description: "دعم أسري شهري.", acceptingApplications: true },
      { id: 2, name: "سداد إيجار", description: null, acceptingApplications: false },
    ];
    render(<Home />);
    expect(screen.getByRole("button", { name: /سداد إيجار/ }).textContent).toContain(
      "غير متاح حاليًا"
    );
    expect(screen.getByRole("button", { name: /نفقة شهرية/ }).textContent).not.toContain(
      "غير متاح حاليًا"
    );
  });

  it("تعرض أنواع الدعم باسمها ووصفها دون مفاهيم إدارية، وكل نوع يفتح التقديم", () => {
    types.data = [
      { id: 1, name: "نفقة شهرية", description: "دعم أسري شهري." },
      { id: 2, name: "سداد إيجار", description: null },
    ];
    render(<Home />);
    expect(screen.getByText("دعم أسري شهري.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /نفقة شهرية/ }));
    expect(navigate).toHaveBeenLastCalledWith("/apply");
  });

  it("أزرار الصفحة بحجم لمس لا يقل عن 44 بكسل", () => {
    types.data = [{ id: 1, name: "نفقة شهرية", description: "دعم أسري شهري." }];
    render(<Home />);
    for (const button of screen.getAllByRole("button"))
      expect(button.className, button.textContent ?? "").toMatch(/min-h-(11|12|36)/);
  });

  it("فشل تحميل أنواع الدعم يظهر كخطأ بزر إعادة المحاولة لا كقائمة فارغة", () => {
    types.error = { message: "Failed to fetch" };
    render(<Home />);
    expect(screen.getByRole("alert").textContent).not.toContain("Failed");
    expect(screen.queryByText("لا توجد أنواع دعم متاحة حاليًا.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(types.refetch).toHaveBeenCalled();
  });
});
