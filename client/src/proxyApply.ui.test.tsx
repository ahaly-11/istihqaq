import React from "react";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// تجهيز المرفق (قراءته وترميزه) يتجاوز مهلة الانتظار الافتراضية (ثانية) تحت حمل
// الجناح الكامل، فيفشل الانتظار وحده. مهلة أطول لا تغيّر ما يُفحص.
configure({ asyncUtilTimeout: 10_000 });

const auth = vi.hoisted(() => ({
  user: { id: 3, name: "مدخل", roles: ["proxy_applicant"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const calls = vi.hoisted(() => ({ enabled: {} as Record<string, Array<boolean | undefined>> }));
const m = vi.hoisted(() => ({
  submitOnBehalf: vi.fn(),
  invalidate: vi.fn(),
  submitted: [] as unknown[],
  types: [{ id: 1, name: "دعم الإيجار", description: "" }] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/trpc", () => {
  const query = (name: string, data: () => unknown) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
      (calls.enabled[name] ??= []).push(options?.enabled);
      return {
        data: options?.enabled === false ? undefined : data(),
        isLoading: false,
        error: null,
      };
    },
  });
  const policy = {
    version: {
      versionNumber: 3,
      fieldSchema: {
        fields: [{ id: "monthly_income", label: "الدخل الشهري", required: true }],
        requiredDocuments: ["identity"],
      },
      ruleSchema: { factors: [{ fieldId: "monthly_income", kind: "numeric_band" }] },
    },
  };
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
      useUtils: () => ({ applications: { submittedByMe: { invalidate: m.invalidate } } }),
      supportTypes: { list: query("supportTypes.list", () => m.types) },
      criteria: { publishedForType: query("criteria.publishedForType", () => policy) },
      applications: {
        submitOnBehalf: {
          useMutation: () => ({ mutateAsync: m.submitOnBehalf, isPending: false, error: null }),
        },
        submittedByMe: query("applications.submittedByMe", () => m.submitted),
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

import ProxyApply, { looksLikeSaudiMobile } from "@/pages/ProxyApply";

const guidance = () => screen.getByTestId("proxy-guidance").textContent ?? "";
const attach = (type: string, name: string) => {
  fireEvent.change(screen.getByLabelText("نوع المرفق"), { target: { value: type } });
  fireEvent.change(screen.getByTestId("proxy-document-input"), {
    target: { files: [new File(["%PDF-1.4 test"], name, { type: "application/pdf" })] },
  });
};
const fillBeneficiary = (capacity = "guardian") => {
  fireEvent.change(screen.getByLabelText("رقم جوال المستفيد *"), {
    target: { value: "0551234567" },
  });
  fireEvent.change(screen.getByLabelText("اسم المستفيد *"), { target: { value: "عبدالله سالم" } });
  fireEvent.change(screen.getByLabelText("صفتك تجاه المستفيد *"), { target: { value: capacity } });
  fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "3000" } });
};

describe("التقديم بالنيابة عن مستفيد", () => {
  afterEach(() => {
    cleanup();
    m.types = [{ id: 1, name: "دعم الإيجار", description: "" }];
    calls.enabled = {};
    m.submitOnBehalf.mockReset();
    m.invalidate.mockReset();
    m.submitted = [];
    auth.user = { id: 3, name: "مدخل", roles: ["proxy_applicant"] };
  });

  it("يمنع المتقدم العادي ومدير النظام دون استدعاء أنواع الدعم أو ما أدخله", () => {
    for (const roles of [["applicant"], ["system_admin"]]) {
      auth.user = { id: 8, name: "مستخدم", roles };
      render(<ProxyApply />);
      expect(
        screen.getByRole("heading", { name: "التقديم بالنيابة لمن يحمل هذا الدور فقط" })
      ).toBeTruthy();
      cleanup();
    }
    expect(calls.enabled["supportTypes.list"]?.every(enabled => enabled === false)).toBe(true);
    expect(calls.enabled["applications.submittedByMe"]).toBeUndefined();
  });

  it("لا يسمح بالإرسال دون مستند إثبات الصفة ثم يرسل الطلب منسوبًا إلى المستفيد", async () => {
    m.submitOnBehalf.mockResolvedValue({
      applicationId: 50,
      referenceCode: "مرجع طلب مسجل",
      beneficiaryCreated: true,
    });
    render(<ProxyApply />);
    const send = () =>
      screen.getByRole("button", { name: "إرسال الطلب بالنيابة" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fillBeneficiary();
    attach("identity", "id.pdf");
    await waitFor(() => expect(guidance()).toContain("مستند إثبات الصفة"));
    expect(send().disabled).toBe(true);
    attach("proxy_authorization", "wakala.pdf");
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(send().className).toContain("min-h-11");
    fireEvent.click(send());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(1));
    const input = m.submitOnBehalf.mock.calls[0][0];
    expect(input).toMatchObject({
      beneficiaryPhone: "0551234567",
      beneficiaryName: "عبدالله سالم",
      capacity: "guardian",
      supportTypeId: 1,
      applicantData: { monthly_income: 3000 },
    });
    expect(input.capacityNote).toBeUndefined();
    expect(input.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(
      input.documents.map((document: { documentType: string }) => document.documentType).sort()
    ).toEqual(["identity", "proxy_authorization"]);
    expect(await screen.findByText("أُرسل الطلب بالنيابة عن المستفيد.")).toBeTruthy();
    expect(screen.getByText(/أُنشئ للمستفيد حساب برقم جواله/)).toBeTruthy();
    expect(m.invalidate).toHaveBeenCalled();
  });

  it("يشترط شرح الصفة عند اختيار «أخرى» ويرفض رقم الجوال غير السعودي", async () => {
    render(<ProxyApply />);
    fireEvent.change(screen.getByLabelText("رقم جوال المستفيد *"), { target: { value: "12345" } });
    expect(screen.getByText("رقم جوال سعودي يبدأ بـ 05 ويتكون من 10 أرقام.")).toBeTruthy();
    fillBeneficiary("other");
    expect(guidance()).toBe("اشرح صفتك تجاه المستفيد عند اختيار «أخرى».");
    fireEvent.change(screen.getByLabelText("شرح الصفة *"), {
      target: { value: "جار يرعى الأسرة" },
    });
    expect(guidance()).not.toContain("اشرح صفتك");
  });

  it("يعرض رسالة الخادم عند رفض رقم المستفيد", async () => {
    m.submitOnBehalf.mockRejectedValue(new Error("لا يمكن تقديم طلب بالنيابة على رقم الجوال هذا."));
    render(<ProxyApply />);
    fillBeneficiary();
    attach("identity", "id.pdf");
    attach("proxy_authorization", "wakala.pdf");
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "إرسال الطلب بالنيابة" }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "إرسال الطلب بالنيابة" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "لا يمكن تقديم طلب بالنيابة على رقم الجوال هذا."
    );
  });

  it("يعرض قائمة الطلبات التي أدخلها المستخدم مع صفته ورابط المتابعة", () => {
    m.submitted = [
      {
        application: {
          id: 50,
          state: "submitted",
          referenceCode: "مرجع طلب مسجل",
          proxyCapacity: "relative",
        },
        supportTypeName: "دعم الإيجار",
      },
    ];
    render(<ProxyApply />);
    expect(screen.getByRole("heading", { name: "الطلبات التي أدخلتها (1)" })).toBeTruthy();
    expect(screen.getByText(/صفتك: قريب/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "متابعة الطلب" }));
    expect(window.location.pathname).toBe("/application/50");
    window.history.pushState({}, "", "/");
  });

  it("يميز طلبات المستفيدين المختلفين باسم المستفيد وآخر أربعة أرقام من جواله", () => {
    m.submitted = [
      {
        application: {
          id: 50,
          state: "submitted",
          referenceCode: "مرجع طلب مسجل",
          proxyCapacity: "social_worker",
        },
        supportTypeName: "نفقة شهرية",
        beneficiary: { name: "ريم", phoneLast4: "0007" },
      },
      {
        application: {
          id: 51,
          state: "submitted",
          referenceCode: "مرجع طلب مسجل",
          proxyCapacity: "social_worker",
        },
        supportTypeName: "نفقة شهرية",
        beneficiary: { name: "سارة", phoneLast4: "8812" },
      },
    ];
    render(<ProxyApply />);
    const first = screen.getByRole("article", { name: "طلب مدخل نفقة شهرية للمستفيد ريم" });
    const second = screen.getByRole("article", { name: "طلب مدخل نفقة شهرية للمستفيد سارة" });
    expect(first.textContent).toContain("المستفيد: ريم · ••••0007");
    expect(second.textContent).toContain("المستفيد: سارة · ••••8812");
    expect(first.textContent).not.toBe(second.textContent);
  });

  it("إعادة المحاولة بعد رفض بالمدخل نفسه ترسل مفتاح منع التكرار نفسه، وتغيير المدخل يولّد مفتاحًا جديدًا", async () => {
    m.submitOnBehalf
      .mockRejectedValueOnce(new Error("انقطع الاتصال."))
      .mockRejectedValueOnce(new Error("انقطع الاتصال."))
      .mockResolvedValueOnce({
        applicationId: 51,
        referenceCode: "مرجع",
        beneficiaryCreated: false,
      });
    render(<ProxyApply />);
    fillBeneficiary();
    attach("identity", "id.pdf");
    attach("proxy_authorization", "wakala.pdf");
    const send = () =>
      screen.getByRole("button", { name: "إرسال الطلب بالنيابة" }) as HTMLButtonElement;
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    await screen.findByRole("alert");
    fireEvent.click(send());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "3100" } });
    fireEvent.click(send());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(3));
    const [first, second, third] = m.submitOnBehalf.mock.calls.map(call => call[0].idempotencyKey);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("قائمة ما أدخله تعرض العبارة المشتقة للمستفيد من الخادم بدل الحالة القديمة", () => {
    m.submitted = [
      {
        application: {
          id: 50,
          state: "under_review",
          referenceCode: "مرجع طلب مسجل",
          proxyCapacity: "relative",
        },
        supportTypeName: "دعم الإيجار",
        applicantStatus: {
          code: "completion_required",
          headlineAr: "نحتاج منك: صورة الهوية",
          tone: "action",
        },
      },
      {
        application: {
          id: 51,
          state: "submitted",
          referenceCode: "مرجع طلب مسجل",
          proxyCapacity: "relative",
        },
        supportTypeName: "دعم الإيجار",
      },
    ];
    render(<ProxyApply />);
    const statuses = screen.getAllByTestId("proxy-row-status").map(node => node.textContent);
    expect(statuses).toEqual(["نحتاج منك: صورة الهوية", "تم التقديم"]);
  });

  it("يقبل صيغ الجوال السعودي الشائعة ويرفض غيرها", () => {
    for (const value of [
      "0551234567",
      "+966551234567",
      "966551234567",
      "٠٥٥١٢٣٤٥٦٧",
      "۰۵۵۱۲۳۴۵۶۷",
      "055 123 4567",
    ])
      expect(looksLikeSaudiMobile(value)).toBe(true);
    for (const value of ["", "0451234567", "05512345", "+201001234567"])
      expect(looksLikeSaudiMobile(value)).toBe(false);
  });

  const pickFile = (file: File) =>
    fireEvent.change(screen.getByTestId("proxy-document-input"), { target: { files: [file] } });
  const rows = () =>
    Array.from(document.querySelectorAll("[data-testid=proxy-attachment]")).map(
      row => row.textContent ?? ""
    );

  it("المرفقات: زر «صوّر الآن» بكاميرا خلفية، وهدف 44px، وتقبل «اختر ملفًا» الصور وPDF", () => {
    render(<ProxyApply />);
    const camera = screen.getByTestId("proxy-camera-input") as HTMLInputElement;
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(camera.accept).toBe("image/*");
    expect((screen.getByTestId("proxy-document-input") as HTMLInputElement).accept).toContain(
      "application/pdf"
    );
    expect(screen.getByRole("button", { name: "صوّر الآن" }).className).toContain("min-h-11");
  });

  it("المرفقات: الصيغة غير المدعومة والملف الكبير يُعلَّلان برسالة عربية ولا يُسقطان بصمت", async () => {
    render(<ProxyApply />);
    pickFile(new File(["x"], "صورة.heic", { type: "image/heic" }));
    expect((await screen.findByRole("alert")).textContent).toContain("صيغة الملف غير مدعومة");
    pickFile(
      new File([new Uint8Array(7 * 1024 * 1024 + 1)], "كبير.pdf", { type: "application/pdf" })
    );
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("7 ميغابايت"));
    expect(rows()).toEqual([]);
  });

  it("المرفقات: بلا نوع مختار يذهب الملف إلى أول مستند مطلوب ناقص (إثبات الصفة أولًا) ثم الذي بعده ثم «مرفق إضافي»", async () => {
    render(<ProxyApply />);
    pickFile(new File(["%PDF-1.4"], "وكالة.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain("مستند إثبات الصفة — وكالة.pdf");
    pickFile(new File(["%PDF-1.4"], "هوية.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[1]).toContain("الهوية — هوية.pdf");
    pickFile(new File(["%PDF-1.4"], "زائد.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[2]).toContain("مرفق إضافي — زائد.pdf");
  });

  it("أنواع الدعم غير المتاحة تظهر بشارة وبلا اختيار، ولا يُختار منها تلقائيًا", () => {
    m.types = [
      { id: 1, name: "دعم موقوف", description: "", acceptingApplications: false },
      { id: 2, name: "دعم متاح", description: "", acceptingApplications: true },
    ];
    render(<ProxyApply />);
    const stopped = screen.getByRole("button", { name: /دعم موقوف/ }) as HTMLButtonElement;
    expect(stopped.disabled).toBe(true);
    expect(stopped.textContent).toContain("غير متاح حاليًا");
    expect(screen.getByRole("button", { name: /دعم متاح/ }).getAttribute("aria-pressed")).toBe(
      "true"
    );
  });
});
