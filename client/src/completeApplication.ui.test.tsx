import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  detail: null as unknown,
  policy: undefined as unknown,
  policyInputs: [] as Array<{ input: unknown; options: unknown }>,
  stage: vi.fn(),
  provide: vi.fn(),
  refetch: vi.fn(async () => undefined),
}));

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
      applications: {
        details: {
          useQuery: () => ({ data: s.detail, isLoading: false, error: null, refetch: s.refetch }),
        },
        stageCompletionUpload: mutation(() => s.stage),
        provideCompletion: mutation(() => s.provide),
      },
      criteria: {
        publishedForType: {
          useQuery: (input: unknown, options: unknown) => {
            s.policyInputs.push({ input, options });
            return { data: s.policy, isLoading: false, error: null };
          },
        },
      },
      notifications: {
        unreadCount: {
          useQuery: () => ({ data: 0, isLoading: false, error: null, refetch: vi.fn() }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] },
    isAuthenticated: true,
    loading: false,
    logout: vi.fn(),
  }),
}));

import { GOVERNMENT_SUPPORT_HELP_AR } from "@shared/presentationLabels";
import CompleteApplication, { patchValue } from "@/pages/CompleteApplication";
import { MAX_UPLOAD_BYTES, prepareUpload } from "@/lib/uploads";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const completionStatus = {
  code: "completion_required",
  headlineAr: "نحتاج منك: صورة الهوية، الدخل الشهري",
  nextAction: {
    kind: "provide_completion",
    labelAr: "أرسل المطلوب",
    path: "/application/31/complete",
  },
  tone: "action",
};
const detailWith = (overrides: Record<string, unknown> = {}) => ({
  application: {
    id: 31,
    referenceCode: "مرجع ٣١",
    supportTypeName: "سداد إيجار",
    applicantUserId: 100,
  },
  applicantStatus: completionStatus,
  completionRequests: [
    {
      id: 9,
      status: "open",
      applicantInstructions: "أرسل الصور بوضوح",
      items: [
        {
          code: "id",
          labelAr: "صورة الهوية",
          howToSubmitAr: "صورة واضحة للوجهين",
          documentType: "identity",
        },
        {
          code: "income",
          labelAr: "الدخل الشهري",
          howToSubmitAr: "اكتب الدخل بالريال",
          factKey: "monthly_income",
        },
      ],
    },
  ],
  deadlines: [{ id: 4, kind: "completion", dueAt: "2026-10-20T20:59:59Z", status: "open" }],
  documents: [],
  events: [],
  ...overrides,
});
const pdf = (name = "هوية.pdf", size?: number) => {
  const file = new File(["%PDF-1.4 test"], name, { type: "application/pdf" });
  if (size) Object.defineProperty(file, "size", { value: size });
  return file;
};
const item = (label: string) => screen.getByRole("listitem", { name: label });
const send = () => screen.getByRole("button", { name: "أرسل المطلوب" }) as HTMLButtonElement;

describe("شاشة الاستكمال برفع مرحلي لكل بند", () => {
  beforeEach(() => {
    window.history.pushState({}, "", "/application/31/complete");
  });
  afterEach(() => {
    cleanup();
    s.detail = null;
    s.policy = undefined;
    s.policyInputs = [];
    s.stage.mockReset();
    s.provide.mockReset();
    s.refetch.mockClear();
  });

  const housingVersion = (id: number) => ({
    version: {
      id,
      fieldSchema: {
        fields: [
          {
            id: "housingOwnership",
            label: "ملكية السكن",
            kind: "select",
            stage: "applicant",
            options: [
              { id: "rent", labelAr: "إيجار" },
              { id: "1", labelAr: "ملك" },
              { id: "other", labelAr: "أخرى (حدد)", isOther: true },
            ],
          },
        ],
      },
      ruleSchema: { factors: [] },
    },
  });
  const housingDetail = () =>
    detailWith({
      application: {
        id: 31,
        referenceCode: "مرجع ٣١",
        supportTypeId: 2,
        supportTypeName: "سداد إيجار",
        applicantUserId: 100,
        selectedPolicyVersionId: 7,
      },
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: null,
          items: [
            {
              code: "housing",
              labelAr: "ملكية السكن",
              howToSubmitAr: "اختر ما ينطبق",
              factKey: "housingOwnership",
            },
          ],
        },
      ],
    });

  it("بند معلومة لحقل اختيار يعرض خيارات نسخة الطلب المعلنة، و«أخرى (حدد)» تطلب نصها ويُرسل معها في الدفعة نفسها، والمعرّف الرقمي يُرسل نصًا", async () => {
    s.detail = housingDetail();
    s.policy = housingVersion(7);
    s.provide.mockResolvedValue({ ok: true });
    render(<CompleteApplication />);
    expect(s.policyInputs.at(-1)).toMatchObject({
      input: { supportTypeId: 2 },
      options: { enabled: true },
    });
    const select = within(item("ملكية السكن")).getByRole("combobox", {
      name: "ملكية السكن",
    }) as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.textContent)).toEqual([
      "اختر الإجابة",
      "إيجار",
      "ملك",
      "أخرى (حدد)",
    ]);
    fireEvent.change(select, { target: { value: "other" } });
    const otherInput = screen.getByLabelText(/أخرى \(حدد\): ملكية السكن/) as HTMLInputElement;
    expect(document.activeElement).toBe(otherInput);
    expect(send().disabled).toBe(true);
    fireEvent.change(otherInput, { target: { value: "سكن مع الأقارب" } });
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    await waitFor(() => expect(s.provide).toHaveBeenCalledTimes(1));
    expect(s.provide.mock.calls[0][0]).toMatchObject({
      dataPatch: { housingOwnership: "other", housingOwnershipOtherText: "سكن مع الأقارب" },
    });
    cleanup();
    s.provide.mockClear();
    render(<CompleteApplication />);
    fireEvent.change(within(item("ملكية السكن")).getByRole("combobox", { name: "ملكية السكن" }), {
      target: { value: "1" },
    });
    expect(screen.queryByTestId("other-specify")).toBeNull();
    fireEvent.click(send());
    await waitFor(() => expect(s.provide).toHaveBeenCalledTimes(1));
    expect(s.provide.mock.calls[0][0]).toMatchObject({ dataPatch: { housingOwnership: "1" } });
  });

  it("نص income-government-support المساعد تحت بند الدخل في الاستكمال: GOVERNMENT_SUPPORT_HELP_AR مربوط بـ aria-describedby، ولا نص لبند بلا helpAr", () => {
    s.detail = detailWith({
      application: {
        id: 31,
        referenceCode: "مرجع ٣١",
        supportTypeId: 2,
        supportTypeName: "نفقة",
        applicantUserId: 100,
        selectedPolicyVersionId: 7,
      },
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: null,
          items: [
            {
              code: "income",
              labelAr: "الدخل الشهري",
              howToSubmitAr: "اكتب الدخل بالريال",
              factKey: "monthlyIncome",
            },
            {
              code: "housing",
              labelAr: "ملكية السكن",
              howToSubmitAr: "اختر ما ينطبق",
              factKey: "housingOwnership",
            },
          ],
        },
      ],
    });
    const housing = housingVersion(7).version;
    s.policy = {
      version: {
        ...housing,
        fieldSchema: {
          fields: [
            ...housing.fieldSchema.fields,
            {
              id: "monthlyIncome",
              label: "الدخل الشهري",
              kind: "numeric_band",
              stage: "applicant",
            },
          ],
        },
        ruleSchema: {
          factors: [
            { fieldId: "monthlyIncome", kind: "numeric_band", helpAr: GOVERNMENT_SUPPORT_HELP_AR },
          ],
        },
      },
    };
    render(<CompleteApplication />);
    const income = within(item("الدخل الشهري")).getByRole("textbox", { name: "الدخل الشهري" });
    const help = document.getElementById(income.getAttribute("aria-describedby") ?? "");
    expect(help?.tagName).toBe("P");
    expect(help?.textContent).toBe(GOVERNMENT_SUPPORT_HELP_AR);
    expect(
      within(item("ملكية السكن"))
        .getByRole("combobox", { name: "ملكية السكن" })
        .hasAttribute("aria-describedby")
    ).toBe(false);
    expect(screen.getAllByText(GOVERNMENT_SUPPORT_HELP_AR)).toHaveLength(1);
  });

  it("إن لم تكن النسخة المنشورة هي نسخة الطلب يبقى البند نصًا (الخادم هو الحكم)، ولا تُطلب النسخة لطلب بلا بند معلومة", () => {
    s.detail = housingDetail();
    s.policy = housingVersion(8);
    render(<CompleteApplication />);
    expect(within(item("ملكية السكن")).queryByRole("combobox")).toBeNull();
    expect(within(item("ملكية السكن")).getByRole("textbox", { name: "ملكية السكن" })).toBeTruthy();
    cleanup();
    s.policyInputs = [];
    s.detail = detailWith({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: null,
          items: [
            {
              code: "id",
              labelAr: "صورة الهوية",
              howToSubmitAr: "صورة واضحة",
              documentType: "identity",
            },
          ],
        },
      ],
    });
    render(<CompleteApplication />);
    expect(
      s.policyInputs.every(call => (call.options as { enabled?: boolean }).enabled === false)
    ).toBe(true);
  });

  it("لكل بند مستند زران بهدف 44px: «صوّر الآن» يفتح الكاميرا، و«اختر ملفًا» يقبل الصور وPDF بلا capture", () => {
    s.detail = detailWith();
    render(<CompleteApplication />);
    const id = item("صورة الهوية");
    for (const name of ["صوّر الآن", "اختر ملفًا"])
      expect(within(id).getByRole("button", { name }).className).toContain("min-h-11");
    const camera = screen.getByTestId("camera-input-id");
    expect(camera.getAttribute("accept")).toBe("image/*");
    expect(camera.getAttribute("capture")).toBe("environment");
    const picker = screen.getByTestId("file-input-id");
    expect(picker.getAttribute("accept")).toBe("image/*,application/pdf");
    expect(picker.hasAttribute("capture")).toBe(false);
    expect(screen.getByTestId("deadline-badge")).toBeTruthy();
    expect(screen.getByText("صورة واضحة للوجهين")).toBeTruthy();
  });

  it("الترويسة الموحدة برابط رجوع لصفحة الطلب، ومساحة ActionBar المشتركة، وتلميح العدد المتبقي، والتعليمات في سطر واحد قابل للتوسيع", () => {
    s.detail = detailWith();
    render(<CompleteApplication />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    expect(screen.getByTestId("header-back").getAttribute("href")).toBe("/application/31");
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
    expect(screen.getByText("بقي 2 من 2 قبل الإرسال.")).toBeTruthy();
    const text = screen.getByText("أرسل الصور بوضوح");
    const summary = text.closest("summary") as HTMLElement;
    expect(summary).toBeTruthy();
    expect(text.className).toContain("truncate");
    const details = summary.closest("details") as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(within(summary).getByText("المزيد")).toBeTruthy();
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(within(details).getByText("أرسل الصور بوضوح")).toBeTruthy();
  });

  it("يرفع كل ملف وحده بمفتاح منع تكرار، ويظهر «تم الرفع»، ولا يُفعَّل الإرسال حتى تكتمل البنود", async () => {
    s.detail = detailWith();
    s.stage.mockResolvedValue({ documentId: 70 });
    render(<CompleteApplication />);
    expect(send().disabled).toBe(true);
    fireEvent.change(screen.getByTestId("file-input-id"), { target: { files: [pdf()] } });
    await waitFor(() => expect(within(item("صورة الهوية")).getByText(/تم الرفع/)).toBeTruthy());
    expect(s.stage).toHaveBeenCalledTimes(1);
    const input = s.stage.mock.calls[0][0];
    expect(input).toEqual({
      completionRequestId: 9,
      itemCode: "id",
      filename: "هوية.pdf",
      mimeType: "application/pdf",
      base64: expect.stringMatching(/^data:application\/pdf;base64,/),
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(send().disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "الدخل الشهري" }), {
      target: { value: "3200" },
    });
    expect(send().disabled).toBe(false);
    s.provide.mockResolvedValue({ ok: true });
    fireEvent.click(send());
    await waitFor(() => expect(s.provide).toHaveBeenCalledTimes(1));
    expect(s.provide.mock.calls[0][0]).toEqual({
      applicationId: 31,
      completionRequestId: 9,
      dataPatch: { monthly_income: 3200 },
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(await screen.findByRole("heading", { name: "استلمنا ما أرسلته" })).toBeTruthy();
  });

  it("عند انقطاع الشبكة: يبقى الملف مع زر «إعادة المحاولة» بالمفتاح نفسه، ويُستأنف تلقائيًا عند عودة الاتصال", async () => {
    s.detail = detailWith({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "",
          items: [
            { code: "id", labelAr: "صورة الهوية", howToSubmitAr: "", documentType: "identity" },
            {
              code: "lease",
              labelAr: "عقد الإيجار",
              howToSubmitAr: "",
              documentType: "rent_contract",
            },
          ],
        },
      ],
    });
    s.stage
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ documentId: 71 })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ documentId: 72 });
    render(<CompleteApplication />);
    fireEvent.change(screen.getByTestId("file-input-id"), { target: { files: [pdf()] } });
    const retry = await within(item("صورة الهوية")).findByRole("button", {
      name: "إعادة المحاولة",
    });
    expect(retry.className).toContain("min-h-11");
    expect(within(item("صورة الهوية")).getByText(/تعذر الرفع/).textContent).not.toContain(
      "Failed to fetch"
    );
    fireEvent.click(retry);
    await waitFor(() => expect(within(item("صورة الهوية")).getByText(/تم الرفع/)).toBeTruthy());
    expect(s.stage.mock.calls[1][0].idempotencyKey).toBe(s.stage.mock.calls[0][0].idempotencyKey);

    fireEvent.change(screen.getByTestId("camera-input-lease"), {
      target: { files: [pdf("عقد.pdf")] },
    });
    await within(item("عقد الإيجار")).findByRole("button", { name: "إعادة المحاولة" });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(within(item("عقد الإيجار")).getByText(/تم الرفع/)).toBeTruthy());
    expect(s.stage.mock.calls[3][0].idempotencyKey).toBe(s.stage.mock.calls[2][0].idempotencyKey);
    expect(s.stage.mock.calls[3][0].idempotencyKey).not.toBe(
      s.stage.mock.calls[0][0].idempotencyKey
    );
    expect(send().disabled).toBe(false);
  });

  it("ما رُفع سابقًا (مرحلي محفوظ في الخادم) يظهر «تم الرفع» بعد إعادة فتح الصفحة", () => {
    s.detail = detailWith({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "",
          items: [
            { code: "id", labelAr: "صورة الهوية", howToSubmitAr: "", documentType: "identity" },
          ],
        },
      ],
      documents: [
        {
          id: 70,
          documentType: "identity",
          originalFilename: "هوية.jpg",
          uploadState: "staged",
          completionRequestId: 9,
          completionItemCode: "id",
        },
      ],
    });
    render(<CompleteApplication />);
    expect(within(item("صورة الهوية")).getByText(/تم الرفع/)).toBeTruthy();
    expect(send().disabled).toBe(false);
  });

  it("المرحلي من طلب استكمال سابق (انتهى أو أُلغي) بالرمز نفسه لا يُحسب للطلب الحالي ويبقى الإرسال معطلًا", () => {
    s.detail = detailWith({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "",
          items: [
            { code: "id", labelAr: "صورة الهوية", howToSubmitAr: "", documentType: "identity" },
          ],
        },
      ],
      documents: [
        {
          id: 70,
          documentType: "identity",
          originalFilename: "صورة-سابقة",
          uploadState: "staged",
          completionRequestId: 5,
          completionItemCode: "id",
        },
        {
          id: 71,
          documentType: "identity",
          originalFilename: "صورة-بلا-طلب",
          uploadState: "staged",
          completionItemCode: "id",
        },
      ],
    });
    render(<CompleteApplication />);
    const id = item("صورة الهوية");
    expect(within(id).queryByText(/تم الرفع/)).toBeNull();
    expect(within(id).queryByText(/صورة-سابقة|صورة-بلا-طلب/)).toBeNull();
    expect(within(id).queryByLabelText("مكتمل")).toBeNull();
    expect(send().disabled).toBe(true);
    expect(screen.getByText(/بقي 1 من 1/)).toBeTruthy();
  });

  it("يرفض الصيغة غير المدعومة والملف الأكبر من 7MB برسالة عربية دون رفع", async () => {
    s.detail = detailWith();
    render(<CompleteApplication />);
    fireEvent.change(screen.getByTestId("file-input-id"), {
      target: { files: [new File(["x"], "a.txt", { type: "text/plain" })] },
    });
    expect((await within(item("صورة الهوية")).findByRole("alert")).textContent).toContain("PDF");
    fireEvent.change(screen.getByTestId("file-input-id"), {
      target: { files: [pdf("كبير.pdf", MAX_UPLOAD_BYTES + 1)] },
    });
    await waitFor(() =>
      expect(within(item("صورة الهوية")).getByRole("alert").textContent).toContain("7 ميغابايت")
    );
    expect(s.stage).not.toHaveBeenCalled();
  });

  it("رسالة حجم الخادم تصل رغم اسم الملف اللاتيني، والرسالة الإنجليزية الخام لا تُعرض", async () => {
    s.detail = detailWith();
    s.stage
      .mockRejectedValueOnce(new Error("حجم المرفق «scan-01.pdf» يتجاوز 7 ميغابايت."))
      .mockRejectedValueOnce(new Error("Internal server error"));
    render(<CompleteApplication />);
    fireEvent.change(screen.getByTestId("file-input-id"), {
      target: { files: [pdf("scan-01.pdf")] },
    });
    await waitFor(() =>
      expect(
        within(item("صورة الهوية")).getByText("تعذر الرفع: حجم المرفق يتجاوز 7 ميغابايت.")
      ).toBeTruthy()
    );
    fireEvent.click(within(item("صورة الهوية")).getByRole("button", { name: "إعادة المحاولة" }));
    await waitFor(() =>
      expect(within(item("صورة الهوية")).getByText("تعذر الرفع. أعد المحاولة.")).toBeTruthy()
    );
  });

  it("رفض الإرسال النهائي يعرض رسالة التوقف للمتقدم، وإعادة الإرسال بالمفتاح نفسه", async () => {
    s.detail = detailWith({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "",
          items: [
            {
              code: "income",
              labelAr: "الدخل الشهري",
              howToSubmitAr: "",
              factKey: "monthly_income",
            },
          ],
        },
      ],
    });
    s.provide
      .mockRejectedValueOnce(
        Object.assign(new Error("لا يسمح وضع طلبك الحالي بهذا الإجراء."), {
          data: { workflow: { stops: ["invalid_from_state"] } },
        })
      )
      .mockResolvedValueOnce({ ok: true });
    render(<CompleteApplication />);
    fireEvent.change(screen.getByRole("textbox", { name: "الدخل الشهري" }), {
      target: { value: "3200" },
    });
    fireEvent.click(send());
    expect((await screen.findByTestId("stop-reasons")).textContent).toContain(
      "لا يسمح وضع طلبك الحالي"
    );
    fireEvent.click(send());
    await waitFor(() => expect(s.provide).toHaveBeenCalledTimes(2));
    expect(s.provide.mock.calls[1][0].idempotencyKey).toBe(
      s.provide.mock.calls[0][0].idempotencyKey
    );
  });

  it("لا مطلوب مفتوح: حالة فارغة واضحة، والطلب المغلق إداريًا يوجَّه إلى طلب الاستئناف", () => {
    s.detail = detailWith({
      completionRequests: [],
      applicantStatus: {
        code: "under_review",
        headlineAr: "نراجع بيانات طلبك ومستنداته",
        tone: "info",
      },
    });
    render(<CompleteApplication />);
    expect(screen.getByText("لا يوجد ما نحتاجه منك الآن")).toBeTruthy();
    expect(screen.queryByTestId("action-bar")).toBeNull();
    cleanup();
    s.detail = detailWith({
      completionRequests: [],
      applicantStatus: {
        code: "administratively_closed",
        headlineAr: "أُغلق طلبك إداريًا",
        nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف", path: "/application/31" },
        tone: "action",
      },
    });
    render(<CompleteApplication />);
    expect(
      screen.getByRole("link", { name: "اطلب الاستئناف من صفحة الطلب" }).getAttribute("href")
    ).toBe("/application/31");
  });

  it("تجهيز الرفع: PDF يمر كما هو، والصورة تُضغط إن أمكن وإلا تبقى، والصيغ الأخرى تُرفض", async () => {
    const prepared = await prepareUpload(pdf("a.pdf"));
    expect(prepared).toMatchObject({
      ok: true,
      file: { filename: "a.pdf", mimeType: "application/pdf" },
    });
    const png = await prepareUpload(new File(["png"], "صورة.png", { type: "image/png" }));
    expect(png).toMatchObject({ ok: true, file: { mimeType: "image/png" } });
    expect(await prepareUpload(new File(["heic"], "a.heic", { type: "image/heic" }))).toMatchObject(
      { ok: false }
    );
    expect([
      patchValue("3200"),
      patchValue("٣٢٠٠"),
      patchValue("12.5"),
      patchValue("0551234567"),
      patchValue(" حي النسيم "),
    ]).toEqual([3200, 3200, 12.5, "0551234567", "حي النسيم"]);
  });
});
