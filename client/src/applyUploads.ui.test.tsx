import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  submit: vi.fn(),
  types: [] as Array<{
    id: number;
    name: string;
    description: string;
    acceptingApplications?: boolean;
  }>,
  policyInputs: [] as number[],
  policyFor: (_id: number): unknown => null,
}));
const open = {
  id: 3,
  versionNumber: 3,
  fieldSchema: { fields: [], requiredDocuments: ["identity", "rent_contract"] },
  ruleSchema: { factors: [] },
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
  return {
    trpc: {
      notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
      supportTypes: { list: { useQuery: () => ({ data: s.types, isLoading: false }) } },
      criteria: {
        publishedForType: {
          useQuery: (input: { supportTypeId: number }, options?: { enabled?: boolean }) => {
            if (options?.enabled !== false) s.policyInputs.push(input.supportTypeId);
            return {
              data: options?.enabled === false ? undefined : s.policyFor(input.supportTypeId),
              isLoading: false,
            };
          },
        },
      },
      applications: {
        submit: mutation(() => s.submit),
        saveDraft: mutation(() => vi.fn()),
        submitDraft: mutation(() => vi.fn()),
        details: {
          useQuery: () => ({ data: undefined, isLoading: false, error: null, refetch: vi.fn() }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 100, roles: ["applicant"] },
  }),
}));
vi.mock("@/const", () => ({ startLogin: vi.fn() }));

import Apply from "@/pages/Apply";

const pdf = (name: string, size = 20) =>
  new File([new Uint8Array(size)], name, { type: "application/pdf" });
const pick = (file: File) =>
  fireEvent.change(screen.getByTestId("apply-file-input"), { target: { files: [file] } });
const attached = () =>
  screen.queryAllByTestId("apply-attachment").map(row => row.textContent ?? "");

describe("التقديم: المرفقات", () => {
  afterEach(() => {
    cleanup();
    s.submit.mockReset();
    s.types = [];
    s.policyInputs = [];
    s.policyFor = () => null;
    window.history.pushState({}, "", "/");
  });
  const setup = () => {
    s.types = [{ id: 1, name: "سداد إيجار", description: "", acceptingApplications: true }];
    s.policyFor = () => ({ version: open });
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
  };

  it("زر «صوّر الآن» يفتح الكاميرا الخلفية، و«اختر ملفًا» يقبل الصور وPDF بلا capture، وكلاهما بهدف 44px", () => {
    setup();
    const camera = screen.getByTestId("apply-camera-input") as HTMLInputElement;
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(camera.accept).toBe("image/*");
    const file = screen.getByTestId("apply-file-input") as HTMLInputElement;
    expect(file.getAttribute("capture")).toBeNull();
    expect(file.accept).toContain("application/pdf");
    expect(file.accept).toContain("image/*");
    for (const name of ["صوّر الآن", "اختر ملفًا"])
      expect(screen.getByRole("button", { name }).className).toContain("min-h-11");
  });

  it("الصيغة غير المدعومة (مثل HEIC) تُعلَّل برسالة عربية ولا تُسقط بصمت، ولا يُرفق شيء", async () => {
    setup();
    pick(new File(["x"], "صورة.heic", { type: "image/heic" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("صيغة الملف غير مدعومة");
    expect(attached()).toEqual([]);
  });

  it("الملف الأكبر من 7 ميغابايت يُرفض قبل الإرسال برسالة الحجم", async () => {
    setup();
    pick(pdf("كبير.pdf", 7 * 1024 * 1024 + 1));
    expect((await screen.findByRole("alert")).textContent).toContain("7 ميغابايت");
    expect(attached()).toEqual([]);
  });

  it("بلا نوع مختار يُرفق الملف بأول مستند مطلوب ناقص، ثم الثاني، ثم «مرفق إضافي»", async () => {
    setup();
    pick(pdf("هوية.pdf"));
    await waitFor(() => expect(attached()).toHaveLength(1));
    expect(attached()[0]).toContain("الهوية — هوية.pdf");
    pick(pdf("عقد.pdf"));
    await waitFor(() => expect(attached()).toHaveLength(2));
    expect(attached()[1]).toContain("عقد الإيجار — عقد.pdf");
    pick(pdf("زائد.pdf"));
    await waitFor(() => expect(attached()).toHaveLength(3));
    expect(attached()[2]).toContain("مرفق إضافي — زائد.pdf");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("النوع المختار مسبقًا يغلب الافتراضي، ويُرسل الطلب بأنواع المستندات وبياناتها", async () => {
    setup();
    s.submit.mockResolvedValue({ applicationId: 9, referenceCode: "مرجع" });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "rent_contract" } });
    pick(pdf("عقد.pdf"));
    await waitFor(() => expect(attached()).toHaveLength(1));
    expect(attached()[0]).toContain("عقد الإيجار — عقد.pdf");
    pick(pdf("هوية.pdf"));
    await waitFor(() => expect(attached()).toHaveLength(2));
    expect(attached()[1]).toContain("الهوية — هوية.pdf");
    fireEvent.click(screen.getByRole("button", { name: /إرسال الطلب/ }));
    await waitFor(() => expect(s.submit).toHaveBeenCalledTimes(1));
    const documents = s.submit.mock.calls[0][0].documents as Array<{
      documentType: string;
      filename: string;
      mimeType: string;
      base64: string;
    }>;
    expect(
      documents.map(document => [document.documentType, document.filename, document.mimeType])
    ).toEqual([
      ["rent_contract", "عقد.pdf", "application/pdf"],
      ["identity", "هوية.pdf", "application/pdf"],
    ]);
    expect(documents[0].base64).toMatch(/^data:application\/pdf;base64,/);
  });

  it("حد المرفقات العشرة ورسالته باقيان", async () => {
    setup();
    for (let index = 0; index < 10; index += 1) {
      pick(pdf(`م${index}.pdf`));
      await waitFor(() => expect(attached()).toHaveLength(index + 1));
    }
    pick(pdf("حادي.pdf"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "الحد الأعلى للمرفقات في الطلب الواحد 10 مرفقات"
    );
    expect(attached()).toHaveLength(10);
  });
});

describe("التقديم: توفر أنواع الدعم (acceptingApplications)", () => {
  afterEach(() => {
    cleanup();
    s.types = [];
    s.policyInputs = [];
    s.policyFor = () => null;
    window.history.pushState({}, "", "/");
  });

  it("النوع غير المتاح ظاهر بشارة «غير متاح حاليًا» وغير قابل للاختيار، ولا يُختار تلقائيًا، والنص بلغة المتقدم", () => {
    s.types = [
      { id: 1, name: "دعم موقوف", description: "", acceptingApplications: false },
      { id: 2, name: "دعم متاح", description: "", acceptingApplications: true },
    ];
    s.policyFor = id => (id === 2 ? { version: open } : null);
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    const stopped = screen.getByRole("button", { name: /دعم موقوف/ }) as HTMLButtonElement;
    expect(stopped.disabled).toBe(true);
    expect(within(stopped).getByText("غير متاح حاليًا")).toBeTruthy();
    expect(stopped.className).toContain("min-h-11");
    expect(
      within(screen.getByRole("button", { name: /دعم متاح/ })).queryByText("غير متاح حاليًا")
    ).toBeNull();
    expect(screen.getByRole("button", { name: /دعم متاح/ }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(s.policyInputs.every(id => id === 2)).toBe(true);
    expect(screen.getByText("اختر البرنامج الذي تريد التقديم عليه.")).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("لا تظهر هنا إلا الأنواع المتاحة حاليًا");
    expect(text).not.toContain("يمكن للإدارة");
    expect(text).not.toContain("هذه الأنواع تنشئها الإدارة");
    fireEvent.click(stopped);
    expect(s.policyInputs.every(id => id === 2)).toBe(true);
  });

  it("إن لم يتوفر أي نوع: لا اختيار تلقائي، ورسالة «هذا البرنامج لا يستقبل طلبات حاليًا» بلا لغة إدارية، والإرسال معطل", () => {
    s.types = [{ id: 1, name: "دعم موقوف", description: "", acceptingApplications: false }];
    window.history.pushState({}, "", "/apply");
    render(<Apply />);
    expect(s.policyInputs).toEqual([]);
    expect(screen.getAllByText("هذا البرنامج لا يستقبل طلبات حاليًا.").length).toBeGreaterThan(0);
    expect(
      (screen.getByRole("button", { name: /إرسال الطلب/ }) as HTMLButtonElement).disabled
    ).toBe(true);
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("يمكن للإدارة");
    expect(text).not.toContain("المسودات محفوظة للنقاش");
  });
});
