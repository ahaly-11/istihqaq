import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: { list: { useQuery: () => ({ isLoading: false, data: [] }) } },
    notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, isAuthenticated: false, loading: false, logout: vi.fn() }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  Link: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import Home from "@/pages/Home";
import { BrandMark } from "@/components/BrandMark";

afterEach(cleanup);

describe("هوية الجهة في واجهة المتقدم (من ملف الجهة لا من الكود)", () => {
  it("رأس الصفحة الرئيسية يعرض الشعار الأفقي بنص بديل = اسم الجهة وارتفاع 40 بكسل", () => {
    render(<Home />);
    const logo = screen.getAllByRole("img", {
      name: "جمعية النموذج الخيرية",
    })[0] as HTMLImageElement;
    expect(logo.getAttribute("src")).toBe("/brand/sample/logo-horizontal.svg");
    expect(logo.className).toContain("h-10");
  });

  it("العنوان الرئيسي باسم الجهة لا باسم المنصة", () => {
    const { container } = render(<Home />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "أهلًا بك في جمعية النموذج الخيرية"
    );
    expect(container.textContent).not.toMatch(/«استحقاق»|منصة استحقاق/);
  });

  it("التذييل: البريد والجوال كروابط، وسطر الترخيص من الملف", () => {
    render(<Home />);
    expect(screen.getByRole("link", { name: "info@example.org" }).getAttribute("href")).toBe(
      "mailto:info@example.org"
    );
    expect(screen.getByRole("link", { name: "0500000000" }).getAttribute("href")).toBe(
      "tel:0500000000"
    );
    expect(
      screen.getByText("مرخّص من الجهة المشرفة النموذجية، رقم (0000) بتاريخ 0000/00/00هـ")
    ).toBeTruthy();
  });

  it("BrandMark بلا شعار يعرض الاسم المختصر نصًا", async () => {
    vi.resetModules();
    vi.doMock("@/hooks/useOrganization", () => ({
      useOrganization: () => ({
        shortNameAr: "الخير",
        nameAr: "جمعية الخير",
        logos: { horizontal: "" },
      }),
    }));
    const { BrandMark: Fresh } = await import("@/components/BrandMark");
    render(<Fresh />);
    expect(screen.getByText("الخير")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    vi.doUnmock("@/hooks/useOrganization");
    void BrandMark;
  });
});
