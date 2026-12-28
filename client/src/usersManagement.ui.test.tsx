import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 1, name: "مدير النظام", roles: ["system_admin"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const calls = vi.hoisted(() => ({ list: [] as Array<{ enabled?: boolean }> }));
const rows = vi.hoisted(() => ({ data: [] as unknown[] }));
const m = vi.hoisted(() => ({
  createStaff: vi.fn(),
  setRoles: vi.fn(),
  setDisabled: vi.fn(),
  resetCredentials: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@/lib/trpc", () => {
  const mutation = (fn: (input: unknown) => unknown) => ({
    useMutation: () => ({ mutateAsync: fn, mutate: fn, isPending: false, error: null }),
  });
  return {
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
      users: {
        list: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
            calls.list.push({ enabled: options?.enabled });
            return {
              data: options?.enabled === false ? undefined : rows.data,
              isLoading: false,
              error: null,
              refetch: m.refetch,
            };
          },
        },
        createStaff: mutation(input => m.createStaff(input)),
        setRoles: mutation(input => m.setRoles(input)),
        setDisabled: mutation(input => m.setDisabled(input)),
        resetCredentials: mutation(input => m.resetCredentials(input)),
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));

import UsersManagement from "@/pages/UsersManagement";

const staff = [
  {
    id: 1,
    name: "مدير النظام",
    email: "admin@example.org",
    kind: "staff",
    roles: ["system_admin"],
    disabled: false,
    mustChangePassword: false,
    totpEnrolled: true,
  },
  {
    id: 2,
    name: "سارة الباحثة",
    email: "sara@example.org",
    kind: "staff",
    roles: ["researcher"],
    disabled: false,
    mustChangePassword: true,
    totpEnrolled: false,
  },
  {
    id: 3,
    name: "خالد المعطل",
    email: "khaled@example.org",
    kind: "staff",
    roles: ["finance"],
    disabled: true,
    mustChangePassword: false,
    totpEnrolled: true,
  },
];
const card = (name: string) => screen.getByRole("article", { name: `حساب ${name}` });

describe("صفحة إدارة حسابات الموظفين", () => {
  beforeEach(() => {
    rows.data = staff;
    m.refetch.mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    calls.list = [];
    auth.user = { id: 1, name: "مدير النظام", roles: ["system_admin"] };
    for (const fn of Object.values(m)) fn.mockReset();
  });

  it("يعرض حالة منع عربية لمن لا يحمل صلاحية إدارة الحسابات ولا يستدعي قائمة الحسابات", () => {
    auth.user = { id: 9, name: "باحث", roles: ["researcher"] };
    render(<UsersManagement />);
    expect(screen.getByRole("heading", { name: "إدارة الحسابات لمدير النظام فقط" })).toBeTruthy();
    expect(screen.queryByText("حساب موظف جديد")).toBeNull();
    expect(calls.list.every(call => call.enabled === false)).toBe(true);
  });

  it("يطلب الدخول من الزائر دون عرض أي حساب", () => {
    auth.user = null;
    render(<UsersManagement />);
    expect(screen.getByText("سجّل الدخول بحساب الموظف أولًا.")).toBeTruthy();
    expect(screen.queryByText("سارة الباحثة")).toBeNull();
  });

  it("يعرض لمدير النظام الحسابات بأدوارها العربية وحالتها، ولا يعرض تعطيل حسابه هو ولا إعادة تهيئة دخوله", () => {
    render(<UsersManagement />);
    expect(within(card("سارة الباحثة")).getByText("الباحث (دارس الحالة)")).toBeTruthy();
    expect(within(card("سارة الباحثة")).getByText("نشط")).toBeTruthy();
    expect(within(card("خالد المعطل")).getByText("معطّل")).toBeTruthy();
    expect(within(card("خالد المعطل")).getByRole("button", { name: "إعادة التفعيل" })).toBeTruthy();
    const self = card("مدير النظام");
    expect(within(self).queryByRole("button", { name: "تعطيل الحساب" })).toBeNull();
    expect(within(self).queryByRole("button", { name: "إعادة تهيئة الدخول" })).toBeNull();
    expect(within(self).getByTestId("self-roles-note").textContent).toContain("مدير نظام آخر");
    for (const button of screen.getAllByRole("button", { name: "تعديل الأدوار" }))
      expect(button.className).toContain("min-h-11");
  });

  it("مدير النظام الوحيد يعدّل أدوار حسابه ودور مدير النظام مقفل فيه (شق صلب)، والخادم يقرر بالاحتياطي (admin_self_roles)", async () => {
    m.setRoles.mockResolvedValue({ success: true });
    render(<UsersManagement />);
    const self = card("مدير النظام");
    expect(within(self).getByTestId("self-roles-note").textContent).toContain("استثناءً معلنًا");
    fireEvent.click(within(self).getByRole("button", { name: "تعديل الأدوار" }));
    const admin = within(self).getByLabelText("مدير النظام") as HTMLInputElement;
    expect(admin.checked).toBe(true);
    expect(admin.disabled).toBe(true);
    fireEvent.click(admin);
    expect(admin.checked).toBe(true);
    fireEvent.click(within(self).getByLabelText("مسؤول السياسة"));
    fireEvent.click(within(self).getByRole("button", { name: "حفظ الأدوار" }));
    await waitFor(() =>
      expect(m.setRoles).toHaveBeenCalledWith({
        userId: 1,
        roles: ["policy_officer", "system_admin"],
      })
    );
  });

  it("يرفض جمع المدقق مع دور آخر قبل الإرسال ثم ينشئ الحساب ويعرض كلمة المرور المؤقتة مرة واحدة", async () => {
    m.createStaff.mockResolvedValue({
      email: "new@example.org",
      temporaryPassword: "Tmp-Pass-123456",
      roles: ["auditor"],
    });
    render(<UsersManagement />);
    fireEvent.click(screen.getByRole("button", { name: "إضافة مستخدم" }));
    fireEvent.change(screen.getByLabelText("البريد الإلكتروني للعمل"), {
      target: { value: "new@example.org" },
    });
    fireEvent.change(screen.getByLabelText("الاسم"), { target: { value: "نورة المدققة" } });
    const form = screen.getByRole("group", { name: "أدوار الحساب الجديد" });
    fireEvent.click(within(form).getByLabelText("المدقق"));
    fireEvent.click(within(form).getByLabelText("الباحث (دارس الحالة)"));
    expect(screen.getByText("دور المدقق لا يُجمع مع أي دور آخر حفاظًا على استقلاله.")).toBeTruthy();
    const create = screen.getByRole("button", { name: "إنشاء الحساب" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(within(form).getByLabelText("الباحث (دارس الحالة)"));
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() =>
      expect(m.createStaff).toHaveBeenCalledWith({
        email: "new@example.org",
        name: "نورة المدققة",
        roles: ["auditor"],
      })
    );
    expect((await screen.findByTestId("temporary-password")).textContent).toBe("Tmp-Pass-123456");
    expect(screen.getByText(/تظهر مرة واحدة فقط ولن تُعرض مرة أخرى/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "نسخ كلمة المرور" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "سلّمتها، أخفِها" }));
    expect(screen.queryByTestId("temporary-password")).toBeNull();
    expect(screen.queryByText("Tmp-Pass-123456")).toBeNull();
  });

  it("يعدّل أدوار موظف ويعرض رسالة فصل الواجبات من الخادم كما هي عند الرفض", async () => {
    m.setRoles.mockRejectedValueOnce(new Error("لا يُزال آخر مدير نظام نشط."));
    render(<UsersManagement />);
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تعديل الأدوار" }));
    const editor = within(card("سارة الباحثة")).getByRole("group", { name: "أدوار سارة الباحثة" });
    fireEvent.click(within(editor).getByLabelText("عضو اللجنة"));
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "حفظ الأدوار" }));
    await waitFor(() =>
      expect(m.setRoles).toHaveBeenCalledWith({
        userId: 2,
        roles: ["researcher", "committee_member"],
      })
    );
    expect((await within(card("سارة الباحثة")).findByRole("alert")).textContent).toBe(
      "لا يُزال آخر مدير نظام نشط."
    );
  });

  it("لا يعطّل الحساب إلا بعد التأكيد، ويمكن التراجع", async () => {
    m.setDisabled.mockResolvedValue({ changed: true, disabled: true, revokedSessions: 1 });
    render(<UsersManagement />);
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تعطيل الحساب" }));
    expect(m.setDisabled).not.toHaveBeenCalled();
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تراجع" }));
    expect(m.setDisabled).not.toHaveBeenCalled();
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تعطيل الحساب" }));
    expect(
      within(card("سارة الباحثة")).getByRole("alertdialog", { name: "تأكيد الإجراء" })
    ).toBeTruthy();
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تأكيد" }));
    await waitFor(() => expect(m.setDisabled).toHaveBeenCalledWith({ userId: 2, disabled: true }));
    expect(await within(card("سارة الباحثة")).findByText("عُطّل الحساب وأُنهيت جلساته.")).toBeTruthy();
    expect(m.refetch).toHaveBeenCalled();
  });

  it("يعيد تهيئة بيانات الدخول بعد التأكيد مع خيار تطبيق المصادقة (لحساب مدخل بالنيابة) ويعرض كلمة المرور الجديدة", async () => {
    rows.data = [
      ...staff,
      {
        id: 4,
        name: "نادر المدخل",
        email: "nader@example.org",
        kind: "staff",
        roles: ["proxy_applicant"],
        disabled: false,
        mustChangePassword: false,
        totpEnrolled: true,
      },
    ];
    m.resetCredentials.mockResolvedValue({ temporaryPassword: "New-Temp-999999", totpReset: true });
    render(<UsersManagement />);
    fireEvent.click(
      within(card("نادر المدخل")).getByRole("button", { name: "إعادة تهيئة الدخول" })
    );
    // زر «؟» يحمل اسم الخيار في وصفه، فيُطلب الخيار بدوره خانةَ اختيار.
    fireEvent.click(
      within(card("نادر المدخل")).getByRole("checkbox", { name: /إعادة تسجيل تطبيق المصادقة أيضًا/ })
    );
    fireEvent.click(within(card("نادر المدخل")).getByRole("button", { name: "تأكيد" }));
    await waitFor(() =>
      expect(m.resetCredentials).toHaveBeenCalledWith({ userId: 4, resetTotp: true })
    );
    expect((await screen.findByTestId("temporary-password")).textContent).toBe("New-Temp-999999");
    expect(screen.getByText("كلمة المرور المؤقتة الجديدة")).toBeTruthy();
  });

  it("لا يتيح رفع حساب أعاد المدير تسجيل تطبيقه إلى دور ذي صلاحيات (القاعدة 6)، ويبقي مدخل الطلب بالنيابة متاحًا", async () => {
    rows.data = [
      ...staff,
      {
        id: 4,
        name: "نادر المدخل",
        email: "nader@example.org",
        kind: "staff",
        roles: ["proxy_applicant"],
        disabled: false,
        mustChangePassword: true,
        totpEnrolled: true,
        totpResetByAdmin: true,
      },
    ];
    render(<UsersManagement />);
    fireEvent.click(within(card("نادر المدخل")).getByRole("button", { name: "تعديل الأدوار" }));
    const editor = within(card("نادر المدخل")).getByRole("group", { name: "أدوار نادر المدخل" });
    fireEvent.click(within(editor).getByLabelText("صاحب الاعتماد"));
    expect(within(card("نادر المدخل")).getByRole("alert").textContent).toContain(
      "create-staff-user"
    );
    expect(
      (
        within(card("نادر المدخل")).getByRole("button", {
          name: "حفظ الأدوار",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    fireEvent.click(within(editor).getByLabelText("صاحب الاعتماد"));
    expect(within(card("نادر المدخل")).queryByRole("alert")).toBeNull();
    expect(
      (
        within(card("نادر المدخل")).getByRole("button", {
          name: "حفظ الأدوار",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
    expect(m.setRoles).not.toHaveBeenCalled();
  });

  it("لا يعرض خيار إعادة تسجيل تطبيق المصادقة لحساب ذي صلاحيات (الباحث) ويوضح أن مشغّل الخادم يتولاه", async () => {
    m.resetCredentials.mockResolvedValue({
      temporaryPassword: "New-Temp-111111",
      totpReset: false,
    });
    render(<UsersManagement />);
    fireEvent.click(
      within(card("سارة الباحثة")).getByRole("button", { name: "إعادة تهيئة الدخول" })
    );
    expect(
      within(card("سارة الباحثة")).queryByLabelText(/إعادة تسجيل تطبيق المصادقة أيضًا/)
    ).toBeNull();
    expect(
      within(card("سارة الباحثة")).getByTestId("totp-reset-unavailable").textContent
    ).toContain("مشغّل الخادم");
    fireEvent.click(within(card("سارة الباحثة")).getByRole("button", { name: "تأكيد" }));
    await waitFor(() =>
      expect(m.resetCredentials).toHaveBeenCalledWith({ userId: 2, resetTotp: false })
    );
  });

  it("بعد إعادة التهيئة ينقل الشاشة والتركيز إلى كلمة المرور المؤقتة أعلى الصفحة ويشير إليها في رسالة الصف", async () => {
    const scrollIntoView = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      m.resetCredentials.mockResolvedValue({
        temporaryPassword: "New-Temp-222222",
        totpReset: false,
      });
      render(<UsersManagement />);
      fireEvent.click(
        within(card("خالد المعطل")).getByRole("button", { name: "إعادة تهيئة الدخول" })
      );
      fireEvent.click(within(card("خالد المعطل")).getByRole("button", { name: "تأكيد" }));
      const panel = await screen.findByTestId("one-time-password-panel");
      await waitFor(() => expect(document.activeElement).toBe(panel));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
      expect(
        within(card("خالد المعطل")).getByText(
          /كلمة المرور المؤقتة معروضة أعلى الصفحة مرة واحدة فقط/
        )
      ).toBeTruthy();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("الصفحة داخل الغلاف الموحد: قائمة صلاحيات الموظف فقط بدل شريط «صفحاتك»، والعنوان في رأس المحتوى", () => {
    auth.user = { id: 1, name: "مدير النظام", roles: ["system_admin", "auditor"] };
    window.history.pushState({}, "", "/admin/users");
    render(<UsersManagement />);
    expect(screen.getByRole("heading", { level: 1, name: "إدارة حسابات الموظفين" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "صفحاتك" })).toBeNull();
    const menu = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]'));
    const labels = menu.map(button => button.textContent?.trim());
    expect(labels).toContain("المستخدمون والصلاحيات");
    expect(labels).toContain("سجل التدقيق والحوكمة");
    // عنوان صفحة اللجنة وبند القائمة «طلبات اللجنة» لا «حزمة اللجنة».
    expect(labels).not.toContain("طلبات اللجنة");
    expect(labels).not.toContain("طلباتي");
    expect(
      menu.find(button => button.getAttribute("data-active") === "true")?.textContent?.trim()
    ).toBe("المستخدمون والصلاحيات");
    fireEvent.click(menu.find(button => button.textContent?.trim() === "سجل التدقيق والحوكمة")!);
    expect(window.location.pathname).toBe("/audit");
    window.history.pushState({}, "", "/");
  });

  it("نموذج الإنشاء مطوي في درج يفتحه شريط «إضافة مستخدم» الثابت، ولا يظهر في الصفحة قبل ذلك", () => {
    render(<UsersManagement />);
    expect(screen.queryByLabelText("البريد الإلكتروني للعمل")).toBeNull();
    expect(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "إضافة مستخدم" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إضافة مستخدم" }));
    expect(screen.getByLabelText("البريد الإلكتروني للعمل")).toBeTruthy();
    expect(screen.getByRole("button", { name: "إنشاء الحساب" })).toBeTruthy();
  });

  it("من لا يدير الحسابات لا يرى شريط الإضافة", () => {
    auth.user = { id: 9, name: "مدقق", roles: ["auditor"] };
    render(<UsersManagement />);
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("قائمة الحسابات مطوية بعد خمسة حسابات مع زر «عرض كل الحسابات»", () => {
    rows.data = Array.from({ length: 8 }, (_, index) => ({
      id: index + 10,
      name: `موظف ${index + 1}`,
      email: `u${index}@example.org`,
      kind: "staff",
      roles: ["researcher"],
      disabled: false,
      mustChangePassword: false,
      totpEnrolled: true,
    }));
    render(<UsersManagement />);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    const toggle = screen.getByRole("button", { name: "عرض كل الحسابات (8)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.className).toContain("min-h-11");
    fireEvent.click(toggle);
    expect(screen.getAllByRole("article")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "طيّ القائمة" }).getAttribute("aria-expanded")).toBe(
      "true"
    );
  });

  it("يعرض خطأ الخادم عند رفض إنشاء حساب ببريد قائم", async () => {
    m.createStaff.mockRejectedValue(new Error("يوجد حساب بهذا البريد بالفعل."));
    render(<UsersManagement />);
    fireEvent.click(screen.getByRole("button", { name: "إضافة مستخدم" }));
    fireEvent.change(screen.getByLabelText("البريد الإلكتروني للعمل"), {
      target: { value: "sara@example.org" },
    });
    fireEvent.change(screen.getByLabelText("الاسم"), { target: { value: "سارة" } });
    fireEvent.click(
      within(screen.getByRole("group", { name: "أدوار الحساب الجديد" })).getByLabelText("المالية")
    );
    fireEvent.click(screen.getByRole("button", { name: "إنشاء الحساب" }));
    expect(await screen.findByText("يوجد حساب بهذا البريد بالفعل.")).toBeTruthy();
    expect(screen.queryByTestId("temporary-password")).toBeNull();
  });
});
