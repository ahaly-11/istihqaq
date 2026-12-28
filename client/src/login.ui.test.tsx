import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Fn = (input?: unknown) => Promise<unknown>;
const api = vi.hoisted(() => ({
  me: null as null | { id: number; role: string; roles: string[] },
  afterInvalidate: null as null | { id: number; role: string; roles: string[] },
  listeners: new Set<() => void>(),
  requestOtp: vi.fn() as ReturnType<typeof vi.fn> & Fn,
  verifyOtp: vi.fn() as ReturnType<typeof vi.fn> & Fn,
  staffLogin: vi.fn() as ReturnType<typeof vi.fn> & Fn,
  staffVerifyTotp: vi.fn() as ReturnType<typeof vi.fn> & Fn,
  completePasswordChange: vi.fn() as ReturnType<typeof vi.fn> & Fn,
}));

vi.mock("@/lib/trpc", async () => {
  const { useEffect, useReducer, useState } = await import("react");
  const mutation = (
    name: "requestOtp" | "verifyOtp" | "staffLogin" | "staffVerifyTotp" | "completePasswordChange"
  ) => ({
    useMutation: () => {
      const [state, setState] = useState<{ isPending: boolean; error: Error | null }>({
        isPending: false,
        error: null,
      });
      return {
        ...state,
        reset: () => setState({ isPending: false, error: null }),
        mutateAsync: async (input: unknown) => {
          setState({ isPending: true, error: null });
          try {
            const result = await api[name](input);
            setState({ isPending: false, error: null });
            return result;
          } catch (error) {
            setState({ isPending: false, error: error as Error });
            throw error;
          }
        },
      };
    },
  });
  return {
    trpc: {
      useUtils: () => ({
        invalidate: async () => {
          if (api.afterInvalidate) api.me = api.afterInvalidate;
          api.listeners.forEach(listener => listener());
        },
      }),
      auth: {
        me: {
          useQuery: () => {
            const [, rerender] = useReducer((count: number) => count + 1, 0);
            useEffect(() => {
              api.listeners.add(rerender);
              return () => {
                api.listeners.delete(rerender);
              };
            }, []);
            return { data: api.me, isLoading: false };
          },
        },
        requestOtp: mutation("requestOtp"),
        verifyOtp: mutation("verifyOtp"),
        staffLogin: mutation("staffLogin"),
        staffVerifyTotp: mutation("staffVerifyTotp"),
        completePasswordChange: mutation("completePasswordChange"),
      },
    },
  };
});

import Login from "@/pages/Login";
import { homePathFor, isStaffPath, loginPathFor, safeNextPath } from "@/const";

const go = (url: string) => window.history.replaceState({}, "", url);
const here = () => `${window.location.pathname}${window.location.search}`;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("صفحة الدخول الذاتية", () => {
  beforeEach(() => {
    api.me = null;
    api.afterInvalidate = null;
    go("/login");
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    go("/");
  });

  it("تبدأ بوضع مقدم الطلب وحقل جوال مهيأ للوحة الأرقام", () => {
    render(<Login />);
    expect(screen.getByRole("tab", { name: "مقدم الطلب" }).getAttribute("aria-selected")).toBe(
      "true"
    );
    expect(screen.getByRole("tab", { name: "موظف" }).getAttribute("aria-selected")).toBe("false");
    const phone = screen.getByLabelText("رقم الجوال");
    expect(phone.getAttribute("type")).toBe("tel");
    expect(phone.getAttribute("inputmode")).toBe("tel");
    expect(phone.getAttribute("autocomplete")).toBe("tel");
    expect(screen.getByText("تسجيل الدخول").closest("div[dir='rtl']")).toBeTruthy();
  });

  it("ترسل الرمز ثم تعرض حقل رمز بخصائص الملء التلقائي وعدادًا لإعادة الإرسال", async () => {
    api.requestOtp.mockResolvedValue({
      sent: true,
      phone: "+966512345678",
      expiresInSeconds: 300,
      resendAfterSeconds: 2,
    });
    render(<Login />);
    type("رقم الجوال", "0512345678");
    fireEvent.click(screen.getByRole("button", { name: "إرسال رمز التحقق" }));
    const code = await screen.findByLabelText("رمز التحقق");
    expect(api.requestOtp).toHaveBeenCalledWith({ phone: "0512345678" });
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(screen.getByText("+966512345678")).toBeTruthy();
    const resend = screen.getByRole("button", {
      name: /إعادة الإرسال بعد 0:0[12]/,
    }) as HTMLButtonElement;
    expect(resend.disabled).toBe(true);
    const ready = (await screen.findByRole(
      "button",
      { name: "إعادة إرسال الرمز" },
      { timeout: 3500 }
    )) as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    fireEvent.click(ready);
    await waitFor(() => expect(api.requestOtp).toHaveBeenCalledTimes(2));
  });

  it("تحوّل الأرقام العربية وترسل الرمز والاسم ثم تعود إلى الصفحة المطلوبة", async () => {
    go("/login?next=%2Fapply%3Ftype%3D3");
    api.requestOtp.mockResolvedValue({
      sent: true,
      phone: "+966512345678",
      expiresInSeconds: 300,
      resendAfterSeconds: 60,
    });
    api.verifyOtp.mockResolvedValue({ success: true, isNewUser: true });
    api.afterInvalidate = { id: 3, role: "applicant", roles: ["applicant"] };
    render(<Login />);
    type("رقم الجوال", "0512345678");
    fireEvent.click(screen.getByRole("button", { name: "إرسال رمز التحقق" }));
    await screen.findByLabelText("رمز التحقق");
    type("رمز التحقق", "١٢٣ ٤٥٦٧");
    expect((screen.getByLabelText("رمز التحقق") as HTMLInputElement).value).toBe("123456");
    type("اسمك (اختياري)", " نورة ");
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الدخول" }));
    await waitFor(() => expect(here()).toBe("/apply?type=3"));
    expect(api.verifyOtp).toHaveBeenCalledWith({
      phone: "+966512345678",
      code: "123456",
      name: "نورة",
    });
  });

  it("تعرض رسالة الخادم العربية عند رفض الرقم", async () => {
    api.requestOtp.mockRejectedValue(
      new Error("أدخل رقم جوال سعودي صحيحًا يبدأ بـ 05، مثل 0512345678.")
    );
    render(<Login />);
    type("رقم الجوال", "123");
    fireEvent.click(screen.getByRole("button", { name: "إرسال رمز التحقق" }));
    expect((await screen.findByRole("alert")).textContent).toContain("رقم جوال سعودي");
    expect(screen.queryByLabelText("رمز التحقق")).toBeNull();
  });

  it("تتجاهل next الخارجي وتعيد المتقدم إلى طلباته", async () => {
    go("/login?next=%2F%2Fevil.example%2Fsteal");
    api.me = { id: 3, role: "applicant", roles: ["applicant"] };
    render(<Login />);
    await waitFor(() => expect(here()).toBe("/my-applications"));
  });

  it("تفتح وضع الموظف للمسارات الإدارية: تسجيل TOTP بالـ QR والمفتاح ثم تغيير كلمة المرور المؤقتة", async () => {
    go("/login?next=%2Fadmin%3Ftab%3Dreports");
    api.staffLogin.mockResolvedValue({
      next: "enroll_totp",
      pendingToken: "pending-1",
      otpauthUrl: "otpauth://totp/x",
      qrDataUrl: "data:image/png;base64,AAAA",
      manualSecret: "ABCD EFGH IJKL",
    });
    api.staffVerifyTotp.mockResolvedValue({ next: "change_password", pendingToken: "pending-2" });
    api.completePasswordChange.mockResolvedValue({ success: true });
    api.afterInvalidate = {
      id: 1,
      role: "staff",
      roles: ["system_admin", "policy_officer", "approval_authority", "committee_chair"],
    };
    render(<Login />);
    expect(screen.getByRole("tab", { name: "موظف" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("البريد الإلكتروني").getAttribute("autocomplete")).toBe(
      "username"
    );
    expect(screen.getByLabelText("كلمة المرور").getAttribute("autocomplete")).toBe(
      "current-password"
    );
    type("البريد الإلكتروني", "admin@example.org");
    type("كلمة المرور", "Temp-Pass-123");
    fireEvent.click(screen.getByRole("button", { name: "متابعة" }));
    const qr = await screen.findByAltText("رمز QR لإضافة الحساب إلى تطبيق المصادقة");
    expect(qr.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(screen.getByTestId("manual-secret").textContent).toBe("ABCD EFGH IJKL");
    expect(api.staffLogin).toHaveBeenCalledWith({
      email: "admin@example.org",
      password: "Temp-Pass-123",
    });
    const totp = screen.getByLabelText("رمز تطبيق المصادقة");
    expect(totp.getAttribute("autocomplete")).toBe("one-time-code");
    type("رمز تطبيق المصادقة", "654321");
    fireEvent.click(screen.getByRole("button", { name: "تفعيل والدخول" }));
    await screen.findByLabelText("كلمة المرور الجديدة");
    expect(api.staffVerifyTotp).toHaveBeenCalledWith({ pendingToken: "pending-1", code: "654321" });
    type("كلمة المرور الجديدة", "a-brand-new-passphrase");
    type("تأكيد كلمة المرور", "a-different-passphrase");
    fireEvent.click(screen.getByRole("button", { name: "حفظ كلمة المرور والدخول" }));
    expect((await screen.findByRole("alert")).textContent).toContain("غير متطابقتين");
    expect(api.completePasswordChange).not.toHaveBeenCalled();
    type("تأكيد كلمة المرور", "a-brand-new-passphrase");
    fireEvent.click(screen.getByRole("button", { name: "حفظ كلمة المرور والدخول" }));
    await waitFor(() => expect(here()).toBe("/admin?tab=reports"));
    expect(api.completePasswordChange).toHaveBeenCalledWith({
      pendingToken: "pending-2",
      newPassword: "a-brand-new-passphrase",
    });
  });

  it("لا تطلق إجرائي دخول معًا: النقر المزدوج يرسل طلبًا واحدًا، وإعادة الإرسال معطلة أثناء التحقق", async () => {
    let finishSend!: (value: unknown) => void;
    api.requestOtp.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishSend = resolve;
        })
    );
    render(<Login />);
    type("رقم الجوال", "0512345678");
    const send = screen.getByRole("button", { name: "إرسال رمز التحقق" });
    fireEvent.click(send);
    fireEvent.click(send);
    fireEvent.submit(send.closest("form")!);
    expect(api.requestOtp).toHaveBeenCalledTimes(1);
    finishSend({
      sent: true,
      phone: "+966512345678",
      expiresInSeconds: 300,
      resendAfterSeconds: 0,
    });
    await screen.findByLabelText("رمز التحقق");
    let finishVerify!: (value: unknown) => void;
    api.verifyOtp.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishVerify = resolve;
        })
    );
    type("رمز التحقق", "123456");
    const confirm = screen.getByRole("button", { name: "تأكيد الدخول" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.verifyOtp).toHaveBeenCalledTimes(1);
    const resend = screen.getByRole("button", { name: "إعادة إرسال الرمز" }) as HTMLButtonElement;
    await waitFor(() => expect(resend.disabled).toBe(true));
    fireEvent.click(resend);
    expect(api.requestOtp).toHaveBeenCalledTimes(1);
    finishVerify(null);
    await waitFor(() => expect(resend.disabled).toBe(false));
  });

  it("تطلب رمز TOTP للموظف المسجل وتوجهه إلى صفحة دوره", async () => {
    api.staffLogin.mockResolvedValue({ next: "totp", pendingToken: "pending-1" });
    api.staffVerifyTotp.mockResolvedValue({ next: "done" });
    api.afterInvalidate = { id: 2, role: "staff", roles: ["researcher"] };
    render(<Login />);
    fireEvent.click(screen.getByRole("tab", { name: "موظف" }));
    type("البريد الإلكتروني", "cw@example.org");
    type("كلمة المرور", "a-long-password");
    fireEvent.click(screen.getByRole("button", { name: "متابعة" }));
    await screen.findByLabelText("رمز تطبيق المصادقة");
    expect(screen.queryByAltText("رمز QR لإضافة الحساب إلى تطبيق المصادقة")).toBeNull();
    type("رمز تطبيق المصادقة", "123456");
    fireEvent.click(screen.getByRole("button", { name: "تحقق ودخول" }));
    await waitFor(() => expect(here()).toBe("/casework"));
  });
});

describe("وجهة ما بعد الدخول حسب الصلاحيات", () => {
  it.each([
    [["system_admin", "policy_officer", "approval_authority", "committee_chair"], "/admin"],
    [["policy_officer"], "/admin"],
    [["approval_authority"], "/admin"],
    [["researcher"], "/casework"],
    [["researcher", "committee_member"], "/casework"],
    [["committee_member"], "/committee"],
    [["committee_chair"], "/committee"],
    [["proxy_applicant"], "/proxy"],
    [["finance"], "/finance"],
    [["auditor"], "/audit"],
    [["system_admin"], "/admin/users"],
    [["applicant"], "/my-applications"],
    [[], "/"],
    [["admin"], "/"],
  ])("الأدوار %j تذهب إلى %s", (roles, expected) => {
    expect(homePathFor({ roles })).toBe(expected);
  });

  it("الزائر يذهب إلى الرئيسية، ومسارات الموظفين الجديدة تفتح تبويب الموظف", () => {
    expect(homePathFor(null)).toBe("/");
    for (const path of [
      "/committee",
      "/proxy?x=1",
      "/finance",
      "/admin/users",
      "/audit",
      "/casework/12",
    ])
      expect(isStaffPath(path)).toBe(true);
    for (const path of ["/apply", "/my-applications", "/committees", "/"])
      expect(isStaffPath(path)).toBe(false);
  });

  it("عضو اللجنة يُوجَّه بعد الدخول إلى حزمة اللجنة، ويفتح تبويب الموظف لمسار /committee", async () => {
    go("/login?next=%2Fcommittee");
    render(<Login />);
    expect(screen.getByRole("tab", { name: "موظف" }).getAttribute("aria-selected")).toBe("true");
    cleanup();
    go("/login");
    api.me = { id: 4, role: "staff", roles: ["committee_member"] };
    render(<Login />);
    await waitFor(() => expect(here()).toBe("/committee"));
    cleanup();
    api.me = null;
    go("/");
  });
});

describe("وجهة ما بعد الدخول", () => {
  it.each([
    ["/apply", "/apply"],
    ["/admin?tab=reports#top", "/admin?tab=reports#top"],
    ["https://evil.example/", "/"],
    ["//evil.example/", "/"],
    ["/\\evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["/login?next=/admin", "/"],
    ["/api/trpc/auth.logout", "/"],
    ["/x\ny", "/"],
    ["/.//evil.example/phish", "/"],
    ["/..//evil.example", "/"],
    ["/%2e//evil.example", "/"],
    ["/%2E%2E//evil.example/x", "/"],
    ["/./apply", "/apply"],
    [undefined, "/"],
  ])("safeNextPath(%s) = %s", (raw, expected) => {
    expect(safeNextPath(raw)).toBe(expected);
  });

  it("تبني رابط الدخول بمسار العودة الآمن فقط", () => {
    expect(loginPathFor("/my-applications")).toBe("/login?next=%2Fmy-applications");
    expect(loginPathFor("https://evil.example")).toBe("/login");
  });

  it("لا دخول عبر مزوّد خارجي، ولا تُنسخ الجلسة إلى sessionStorage ولا تُرسل ترويسة Bearer من الواجهة", () => {
    const main = readFileSync(path.resolve("client/src/main.tsx"), "utf8");
    const constants = readFileSync(path.resolve("client/src/const.ts"), "utf8");
    const useAuth = readFileSync(path.resolve("client/src/_core/hooks/useAuth.ts"), "utf8");
    for (const source of [main, useAuth]) {
      expect(source).not.toMatch(/sessionStorage\./);
    }
    expect(main).not.toContain("Authorization");
    // الخادم يرفض دفعات tRPC الأكبر من 10، فيقسم العميل الدفعات الكبيرة.
    expect(main).toMatch(/httpBatchLink\(\{[\s\S]*maxItems: 10,/);
    // المدخلات في جسم الطلب لا في العنوان (أرقام جوالات وكلمات بحث).
    expect(main).toMatch(/httpBatchLink\(\{[\s\S]*methodOverride: "POST",/);
    expect(constants).not.toMatch(/OAUTH|app-auth|oauth/i);
  });
});
