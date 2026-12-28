import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ isAuthenticated: true, logout: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/const", () => ({ LOGIN_PATH: "/login" }));

import SignOutButton from "./components/SignOutButton";

describe("زر تسجيل الخروج في صفحات المتقدم", () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
    auth.logout.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign: vi.fn() },
    });
  });

  it("يبطل الجلسة ثم يعيد إلى صفحة الدخول لتبديل الرقم على الهاتف", async () => {
    render(<SignOutButton />);
    const button = screen.getByRole("button", { name: /تسجيل الخروج/ });
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/login"));
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });

  it("يعيد إلى صفحة الدخول حتى لو تعذر الاتصال بالخادم", async () => {
    auth.logout.mockRejectedValue(new Error("offline"));
    render(<SignOutButton />);
    fireEvent.click(screen.getByRole("button", { name: /تسجيل الخروج/ }));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/login"));
  });

  it("لا يظهر للزائر غير المسجل", () => {
    auth.isAuthenticated = false;
    render(<SignOutButton />);
    expect(screen.queryByRole("button", { name: /تسجيل الخروج/ })).toBeNull();
  });
});
