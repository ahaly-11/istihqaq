import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    notifications: {
      unreadCount: {
        useQuery: () => ({ data: 0, isLoading: false, error: null, refetch: vi.fn() }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    isAuthenticated: Boolean(auth.user),
    loading: false,
    logout: vi.fn(),
  }),
}));

import NotFound from "@/pages/NotFound";

describe("صفحة عدم العثور", () => {
  afterEach(() => {
    cleanup();
    auth.user = null;
    window.history.pushState({}, "", "/");
  });

  it("زائر غير مسجل: نص عربي، لا زر للإدارة، وزر الرئيسية يعيده إلى /", () => {
    window.history.pushState({}, "", "/missing");
    render(<NotFound />);
    expect(screen.getByText("هذه الصفحة غير متاحة")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /لوحة الإدارة/ })).toBeNull();
    expect(screen.queryByText("Page Not Found")).toBeNull();
    const home = screen.getByRole("button", { name: /العودة إلى الرئيسية/ });
    expect(home.className).toContain("min-h-11");
    fireEvent.click(home);
    expect(window.location.pathname).toBe("/");
  });

  it("متقدم: لا زر إدارة، الترويسة موجودة، والرئيسية تذهب إلى /my-applications", () => {
    auth.user = { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] };
    window.history.pushState({}, "", "/missing");
    render(<NotFound />);
    expect(screen.queryByRole("button", { name: /لوحة الإدارة/ })).toBeNull();
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    const home = screen.getByRole("button", { name: /العودة إلى الرئيسية/ });
    expect(home.className).toContain("min-h-11");
    fireEvent.click(home);
    expect(window.location.pathname).toBe("/my-applications");
  });

  it("موظف سياسة: يذهب إلى /admin بلا ترويسة المتقدم ولا زر إدارة إضافي", () => {
    auth.user = { id: 7, name: "موظف", role: "staff", roles: ["policy_officer"] };
    window.history.pushState({}, "", "/missing");
    render(<NotFound />);
    expect(screen.queryByRole("button", { name: /لوحة الإدارة/ })).toBeNull();
    expect(screen.queryByTestId("applicant-header")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /العودة إلى الرئيسية/ }));
    expect(window.location.pathname).toBe("/admin");
  });
});
