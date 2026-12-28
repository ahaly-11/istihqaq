import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ authed: true, unread: 3 as unknown }));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    notifications: {
      unreadCount: {
        useQuery: () => ({ data: s.unread, isLoading: false, error: null, refetch: vi.fn() }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: s.authed ? { id: 1, roles: ["applicant"] } : null,
    isAuthenticated: s.authed,
    loading: false,
    logout: vi.fn(),
  }),
}));

import { ApplicantHeader } from "@/components/ApplicantHeader";

describe("ApplicantHeader: الترويسة الموحدة", () => {
  afterEach(() => {
    cleanup();
    s.authed = true;
    s.unread = 3;
  });

  it("تعرض العلامة والجرس بعدد غير المقروء وتسجيل الخروج، ثابتة بأهداف 44 بكسل", () => {
    render(<ApplicantHeader />);
    const header = screen.getByTestId("applicant-header");
    expect(header.className).toContain("sticky");
    expect(header.getAttribute("dir")).toBe("rtl");
    expect(screen.getByTestId("notification-bell").getAttribute("aria-label")).toContain("3");
    const signOut = screen.getByRole("button", { name: "تسجيل الخروج" });
    expect(signOut.className).toContain("min-h-11");
    expect(screen.getAllByRole("link").every(link => /min-h-11/.test(link.className))).toBe(true);
    expect(screen.queryByTestId("header-back")).toBeNull();
  });

  it("رابط الرجوع اختياري ويحمل الوجهة والتسمية", () => {
    render(<ApplicantHeader backHref="/my-applications" backLabel="العودة إلى طلباتي" />);
    const back = screen.getByRole("link", { name: "العودة إلى طلباتي" });
    expect(back.getAttribute("href")).toBe("/my-applications");
    expect(back.className).toContain("min-h-11");
  });

  it("يعرض إجراء المستدعي الإضافي، ويخفي الجرس وتسجيل الخروج لغير المسجل", () => {
    s.authed = false;
    render(
      <ApplicantHeader>
        <span>إجراء إضافي</span>
      </ApplicantHeader>
    );
    expect(screen.getByText("إجراء إضافي")).toBeTruthy();
    expect(screen.queryByTestId("notification-bell")).toBeNull();
    expect(screen.queryByRole("button", { name: "تسجيل الخروج" })).toBeNull();
  });
});
