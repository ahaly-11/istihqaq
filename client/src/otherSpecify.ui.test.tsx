/**
 * «أخرى (حدد)» في التقديم والتقديم بالنيابة: حقل نص يظهر عند اختيار خيار isOther (أو المعرّف «other»)
 * بتسمية الخيار من القاموس، وتحقق عربي مضمّن، ولا يُرسل الطلب حتى يُكتب النص، ثم يُرسل في otherTextKey(fieldId). ولا رفض: الرسالة تطمئن.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  submit: vi.fn(),
  saveDraft: vi.fn(),
  submitDraft: vi.fn(),
  submitOnBehalf: vi.fn(),
}));
const sizes = Array.from({ length: 9 }, (_, index) => ({
  id: String(index + 1),
  labelAr: String(index + 1),
}));
const policy = {
  version: {
    id: 7,
    versionNumber: 7,
    fieldSchema: {
      fields: [
        {
          id: "familySize",
          label: "عدد أفراد الأسرة",
          kind: "select",
          stage: "applicant",
          required: true,
          options: [...sizes, { id: "other", labelAr: "أخرى (حدد)", isOther: true }],
        },
        {
          id: "housingOwnership",
          label: "ملكية السكن",
          kind: "select",
          stage: "applicant",
          required: true,
          options: [
            { id: "rent", labelAr: "إيجار" },
            { id: "x_more", labelAr: "غير ذلك (اذكره)", isOther: true },
          ],
        },
      ],
      requiredDocuments: [],
    },
    ruleSchema: {
      factors: [
        {
          fieldId: "familySize",
          kind: "select",
          bands: sizes.map(size => ({ label: size.labelAr, equals: size.id })),
        },
        {
          fieldId: "housingOwnership",
          kind: "select",
          bands: [{ label: "إيجار", equals: "rent" }],
        },
      ],
    },
  },
};

vi.mock("@/lib/trpc", () => {
  const mutation = (fn: () => (input: unknown) => Promise<unknown>) => ({
    useMutation: () => ({
      mutateAsync: (input: unknown) => fn()(input),
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
  });
  const query = (data: () => unknown) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
      data: options?.enabled === false ? undefined : data(),
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }),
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
      useUtils: () => ({ applications: { submittedByMe: { invalidate: vi.fn() } } }),
      notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
      supportTypes: { list: query(() => [{ id: 1, name: "دعم الأسرة", description: "" }]) },
      criteria: { publishedForType: query(() => policy) },
      applications: {
        submit: mutation(() => s.submit),
        saveDraft: mutation(() => s.saveDraft),
        submitDraft: mutation(() => s.submitDraft),
        submitOnBehalf: {
          useMutation: () => ({ mutateAsync: s.submitOnBehalf, isPending: false, error: null }),
        },
        submittedByMe: query(() => []),
        details: query(() => undefined),
      },
    },
  };
});
const auth = vi.hoisted(() => ({ roles: ["applicant"] as string[] }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 100, name: "مستخدم", roles: auth.roles },
    logout: vi.fn(),
  }),
}));
vi.mock("@/const", () => ({ startLogin: vi.fn(), homePathFor: () => "/" }));

import Apply from "@/pages/Apply";
import { choicesFor } from "@/lib/policyChoices";
import ProxyApply from "@/pages/ProxyApply";

const family = () => screen.getByLabelText("عدد أفراد الأسرة *") as HTMLSelectElement;
const otherInput = () =>
  screen.queryByRole("textbox", { name: /أخرى \(حدد\)/ }) as HTMLInputElement | null;

describe("«أخرى (حدد)» في التقديم (choice-lists)", () => {
  afterEach(() => {
    cleanup();
    s.submit.mockReset();
    s.submitOnBehalf.mockReset();
    auth.roles = ["applicant"];
    window.history.pushState({}, "", "/");
  });

  it("الخيارات من القاموس ومنها «أخرى (حدد)»، وحقل النص يظهر عند اختيارها وحدها بتسميتها ويأخذ التركيز", () => {
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    expect(Array.from(family().options).map(option => option.textContent)).toEqual([
      "اختر الإجابة",
      ...sizes.map(size => size.labelAr),
      "أخرى (حدد)",
    ]);
    expect(otherInput()).toBeNull();
    fireEvent.change(family(), { target: { value: "other" } });
    const input = otherInput()!;
    expect(input).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(input.maxLength).toBe(200);
    expect(input.className).toContain("h-12");
    expect(input.getAttribute("aria-describedby")).toContain("hint");
    expect(
      document.getElementById(input.getAttribute("aria-describedby")!.split(" ")[0])!.textContent
    ).toContain("لا يُرفض");
    // خيار isOther بمعرّف آخر يأخذ تسميته من القاموس.
    fireEvent.change(screen.getByLabelText("ملكية السكن *"), { target: { value: "x_more" } });
    expect(screen.getByRole("textbox", { name: /غير ذلك \(اذكره\)/ })).toBeTruthy();
    fireEvent.change(family(), { target: { value: "4" } });
    expect(otherInput()).toBeNull();
  });

  it("تحقق مضمّن بالعربية: النص الفارغ أو القصير خطأ مرتبط بالحقل، والإرسال معطّل بسبب ظاهر حتى يُكتب", async () => {
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    fireEvent.change(screen.getByLabelText("ملكية السكن *"), { target: { value: "rent" } });
    fireEvent.change(family(), { target: { value: "other" } });
    const send = screen.getByRole("button", { name: /إرسال الطلب/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    // السبب ظاهر في لوحة الإرشاد (لا رفض).
    expect(document.body.textContent).toContain("اكتب تفاصيل «أخرى (حدد)»");
    const input = otherInput()!;
    fireEvent.change(input, { target: { value: "ا" } });
    fireEvent.blur(input);
    const error = screen.getByRole("alert");
    expect(error.textContent).toContain("حرفين على الأقل");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(error.id);
    fireEvent.change(input, { target: { value: "10 أفراد" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(send.disabled).toBe(false);
    s.submit.mockResolvedValue({ applicationId: 9, referenceCode: "مرجع" });
    fireEvent.click(send);
    await waitFor(() => expect(s.submit).toHaveBeenCalledTimes(1));
    expect(s.submit.mock.calls[0][0].applicantData).toEqual({
      familySize: "other",
      familySizeOtherText: "10 أفراد",
      housingOwnership: "rent",
    });
  });

  it("تغيير الاختيار عن «أخرى» لا يرسل نصها القديم", async () => {
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    fireEvent.change(screen.getByLabelText("ملكية السكن *"), { target: { value: "rent" } });
    fireEvent.change(family(), { target: { value: "other" } });
    fireEvent.change(otherInput()!, { target: { value: "عشرة" } });
    fireEvent.change(family(), { target: { value: "9" } });
    s.submit.mockResolvedValue({ applicationId: 9, referenceCode: "مرجع" });
    fireEvent.click(screen.getByRole("button", { name: /إرسال الطلب/ }));
    await waitFor(() => expect(s.submit).toHaveBeenCalledTimes(1));
    expect(s.submit.mock.calls[0][0].applicantData).toEqual({
      familySize: "9",
      housingOwnership: "rent",
    });
  });

  it("التقديم بالنيابة: الحقل نفسه بتحققه، والطلب يحمل النص", async () => {
    auth.roles = ["proxy_applicant"];
    s.submitOnBehalf.mockResolvedValue({
      applicationId: 50,
      referenceCode: "مرجع",
      beneficiaryCreated: false,
    });
    render(<ProxyApply />);
    fireEvent.change(screen.getByLabelText("رقم جوال المستفيد *"), {
      target: { value: "0551234567" },
    });
    fireEvent.change(screen.getByLabelText("اسم المستفيد *"), {
      target: { value: "عبدالله سالم" },
    });
    fireEvent.change(screen.getByLabelText("صفتك تجاه المستفيد *"), {
      target: { value: "guardian" },
    });
    fireEvent.change(screen.getByLabelText("ملكية السكن *"), { target: { value: "rent" } });
    fireEvent.change(family(), { target: { value: "other" } });
    fireEvent.change(screen.getByLabelText("نوع المرفق"), {
      target: { value: "proxy_authorization" },
    });
    fireEvent.change(screen.getByTestId("proxy-document-input"), {
      target: { files: [new File(["%PDF-1.4"], "auth.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("proxy-guidance").textContent).toContain("أخرى (حدد)")
    );
    const send = screen.getByRole("button", { name: "إرسال الطلب بالنيابة" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const input = otherInput()!;
    expect(document.activeElement).toBe(input);
    fireEvent.blur(input);
    expect(screen.getByRole("alert").textContent).toContain("حرفين على الأقل");
    fireEvent.change(input, { target: { value: "10 أفراد" } });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(s.submitOnBehalf).toHaveBeenCalledTimes(1));
    expect(s.submitOnBehalf.mock.calls[0][0].applicantData).toEqual({
      familySize: "other",
      familySizeOtherText: "10 أفراد",
      housingOwnership: "rent",
    });
  });

  it("الجوال: حقل «أخرى» بعرض كامل بلا عرض ثابت، وعناصره بارتفاع لمس 44px على الأقل، والعداد رقم باتجاه LTR", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    fireEvent.change(family(), { target: { value: "other" } });
    const input = otherInput()!;
    expect(input.className).toMatch(/\bw-full\b/);
    expect(input.className).not.toMatch(/\bw-\[\d+px\]|\bmin-w-\[/);
    const box = input.closest("[data-testid='other-specify']") as HTMLElement;
    expect(box.className).toContain("min-w-0");
    expect(box.querySelector("span[dir='ltr']")!.textContent).toBe("0/200");
  });

  it("مصدر الخيارات واحد مع الخادم والمدقق: options المعلنة في نسخة السياسة وحدها إن وُجدت، وإلا الشرائح، ولا قراءة للقاموس حيًّا", () => {
    const bands = {
      fieldId: "housingOwnership",
      kind: "select" as const,
      bands: [
        { label: "إيجار", equals: "rent" },
        { label: "ملك", equals: "owned" },
      ],
    };
    const declared = [
      { id: "rent", labelAr: "إيجار" },
      { id: "owned_installments", labelAr: "ملك بالتقسيط" },
      { id: "other", labelAr: "أخرى (حدد)", isOther: true },
    ];
    // المعلنة تُعرض كما هي (ومنها «ملك بالتقسيط» و«أخرى»)، والشريحة غير المعلنة «ملك» لا تُعرض.
    expect(
      choicesFor(
        { id: "housingOwnership", label: "ملكية السكن", kind: "select", options: declared },
        bands
      )
    ).toEqual(declared);
    expect(
      choicesFor({ id: "housingOwnership", label: "ملكية السكن", kind: "select" }, bands)!.map(
        option => option.id
      )
    ).toEqual(["rent", "owned"]);
    // تعليق القاموس (dictionaryOptions، للمدقق وحده) لا يصير خيارًا معروضًا.
    const annotated = {
      id: "housingOwnership",
      label: "ملكية السكن",
      kind: "select" as const,
      dictionaryOptions: declared,
    } as Parameters<typeof choicesFor>[0];
    expect(choicesFor(annotated, bands)!.map(option => option.id)).toEqual(["rent", "owned"]);
  });
});
