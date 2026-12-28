/**
 * التقديم بالنيابة بخطوات القسم والتعبئة بنطاق النيابة: الاستعلام يرسل رقم المستفيد (فيقرأ الخادم ما أدخلته أنا لهذا المستفيد وحده)، والحقل
 * المعبأ بشارته، وخانة المراجعة تبوّب الإرسال، والادعاءات تذهب مع الطلب.
 */
import React from "react";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// تجهيز المرفق (قراءته وترميزه) يتجاوز مهلة الانتظار الافتراضية (ثانية) تحت حمل
// الجناح الكامل، فيفشل الانتظار وحده. مهلة أطول لا تغيّر ما يُفحص.
configure({ asyncUtilTimeout: 10_000 });

const m = vi.hoisted(() => ({
  submitOnBehalf: vi.fn(),
  saveDraft: vi.fn(),
  submitDraft: vi.fn(),
  policy: null as unknown,
  prior: [] as unknown[],
  priorInputs: [] as Array<{ input: Record<string, unknown>; enabled?: boolean }>,
}));
const policy = {
  version: {
    versionNumber: 3,
    fieldSchema: {
      traceabilityVersion: 1,
      fields: [
        {
          id: "income",
          dictionaryKey: "income",
          label: "الدخل الشهري",
          stage: "applicant",
          required: true,
          answerType: "money",
          sectionAr: "الدخل",
        },
        {
          id: "housing",
          dictionaryKey: "housing",
          label: "السكن",
          stage: "applicant",
          required: true,
          answerType: "single_choice",
          sectionAr: "السكن",
          options: [
            { id: "rent", labelAr: "إيجار" },
            { id: "own", labelAr: "ملك" },
          ],
        },
      ],
      requiredDocuments: [],
    },
    ruleSchema: { factors: [] },
  },
};
vi.mock("@/lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
      data: options?.enabled === false ? undefined : data(),
      isLoading: false,
      error: null,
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
      supportTypes: { list: query(() => [{ id: 1, name: "دعم الإيجار", description: "" }]) },
      criteria: { publishedForType: query(() => m.policy ?? policy) },
      applications: {
        submitOnBehalf: {
          useMutation: () => ({ mutateAsync: m.submitOnBehalf, isPending: false, error: null }),
        },
        saveDraft: {
          useMutation: () => ({ mutateAsync: m.saveDraft, isPending: false, error: null }),
        },
        submitDraft: {
          useMutation: () => ({ mutateAsync: m.submitDraft, isPending: false, error: null }),
        },
        submittedByMe: query(() => []),
        priorAnswers: {
          useQuery: (input: Record<string, unknown>, options?: { enabled?: boolean }) => {
            m.priorInputs.push({ input, enabled: options?.enabled });
            return { data: options?.enabled ? m.prior : undefined, isLoading: false, error: null };
          },
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 3, name: "مدخل", roles: ["proxy_applicant"] },
    loading: false,
    isAuthenticated: true,
    logout: vi.fn(),
  }),
}));

import ProxyApply from "@/pages/ProxyApply";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const stepHeading = () => document.getElementById("proxy-step-heading")?.textContent;
const bar = () => screen.getByTestId("action-bar");
const barButton = () => within(bar()).getByRole("button") as HTMLButtonElement;
const beneficiary = () => {
  fireEvent.change(screen.getByLabelText("رقم جوال المستفيد *"), {
    target: { value: "0551234567" },
  });
  fireEvent.change(screen.getByLabelText("اسم المستفيد *"), { target: { value: "عبدالله سالم" } });
  fireEvent.change(screen.getByLabelText("صفتك تجاه المستفيد *"), {
    target: { value: "guardian" },
  });
};

describe("التقديم بالنيابة: خطوات القسم والتعبئة", () => {
  beforeEach(() => {
    m.saveDraft.mockResolvedValue({ applicationId: 77 });
    m.submitDraft.mockResolvedValue({ applicationId: 77, referenceCode: "مرجع" });
  });
  afterEach(() => {
    cleanup();
    for (const fn of [m.submitOnBehalf, m.saveDraft, m.submitDraft]) fn.mockReset();
    m.policy = null;
    m.prior = [];
    m.priorInputs = [];
  });

  it("«التالي» ينقصه بيانات المستفيد ثم حقول القسم، والإرسال في الخطوة الأخيرة بالنص «إرسال الطلب بالنيابة»", async () => {
    render(<ProxyApply />);
    expect(screen.getByTestId("proxy-steps").textContent).toContain("الخطوة 1 من 2");
    expect(barButton().textContent).toBe("التالي");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: رقم جوال المستفيد");
    beneficiary();
    expect(bar().textContent).toContain("ينقصك: الدخل الشهري");
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "٣٠٠٠" } });
    expect(barButton().disabled).toBe(false);
    fireEvent.click(barButton());
    await waitFor(() => expect(screen.queryByLabelText("الدخل الشهري *")).toBeNull());
    expect(barButton().textContent).toBe("إرسال الطلب بالنيابة");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: السكن");
    fireEvent.click(screen.getByRole("radio", { name: "ملك" }));
    await waitFor(() => expect(bar().textContent).toContain("مستند إثبات الصفة"));
  });

  it("التعبئة بنطاق النيابة: الاستعلام برقم المستفيد وبعد اكتماله فقط، والشارة والخانة والادعاء", async () => {
    m.prior = [
      {
        fieldId: "income",
        value: 2200,
        answeredAt: "2026-02-01T09:00:00Z",
        programName: "دعم الإيجار",
        sourceApplicationId: 41,
      },
    ];
    m.submitOnBehalf.mockResolvedValue({
      applicationId: 50,
      referenceCode: "مرجع",
      beneficiaryCreated: false,
    });
    render(<ProxyApply />);
    expect(m.priorInputs.every(entry => entry.enabled === false)).toBe(true);
    beneficiary();
    await waitFor(() =>
      expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("2200")
    );
    expect(m.priorInputs.at(-1)).toEqual({
      input: { supportTypeId: 1, beneficiaryPhone: "0551234567" },
      enabled: true,
    });
    expect(screen.getByTestId("prior-answers-banner").textContent).toContain(
      "طلب سابق أدخلته لهذا المستفيد"
    );
    expect(screen.getByTestId("prior-chip").textContent).toMatch(/^من طلبك بتاريخ /);
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    fireEvent.click(screen.getByRole("radio", { name: "إيجار" }));
    fireEvent.change(screen.getByLabelText("نوع المرفق"), {
      target: { value: "proxy_authorization" },
    });
    fireEvent.change(screen.getByTestId("proxy-document-input"), {
      target: { files: [new File(["%PDF-1.4 test"], "wakala.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("proxy-attachment").length).toBeGreaterThan(0)
    );
    // قبل التأكيد الإرسال معطّل، وبعده يُرسل الادعاء مع الطلب.
    expect(barButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("راجعت الإجابات المعبأة"));
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    // خطوات النيابة على العميل وحده؛ الإرسال عبر submitOnBehalf بالبيانات والادعاءات، بلا مسودة على الخادم.
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(1));
    expect(m.saveDraft).not.toHaveBeenCalled();
    expect(m.submitDraft).not.toHaveBeenCalled();
    expect(m.submitOnBehalf.mock.calls[0][0]).toMatchObject({
      beneficiaryPhone: "0551234567",
      applicantData: { income: 2200, housing: "rent" },
      prefillClaims: [{ fieldId: "income", sourceApplicationId: 41 }],
    });
  });

  it("خطوة واحدة بلا مسودة: الإرسال بالنيابة مباشرة بالبيانات والادعاءات", async () => {
    m.policy = {
      version: {
        versionNumber: 3,
        fieldSchema: {
          traceabilityVersion: 1,
          requiredDocuments: [],
          fields: [
            {
              id: "income",
              dictionaryKey: "income",
              label: "الدخل الشهري",
              stage: "applicant",
              required: true,
              answerType: "money",
            },
            {
              id: "housing",
              dictionaryKey: "housing",
              label: "السكن",
              stage: "applicant",
              required: true,
              answerType: "single_choice",
              options: [
                { id: "rent", labelAr: "إيجار" },
                { id: "own", labelAr: "ملك" },
              ],
            },
          ],
        },
        ruleSchema: { factors: [] },
      },
    };
    m.prior = [
      {
        fieldId: "income",
        value: 2200,
        answeredAt: "2026-02-01T09:00:00Z",
        programName: "دعم الإيجار",
        sourceApplicationId: 41,
      },
    ];
    m.submitOnBehalf.mockResolvedValue({
      applicationId: 50,
      referenceCode: "مرجع",
      beneficiaryCreated: false,
    });
    render(<ProxyApply />);
    beneficiary();
    await waitFor(() =>
      expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("2200")
    );
    expect(barButton().textContent).toBe("إرسال الطلب بالنيابة");
    fireEvent.click(screen.getByRole("radio", { name: "إيجار" }));
    fireEvent.change(screen.getByLabelText("نوع المرفق"), {
      target: { value: "proxy_authorization" },
    });
    fireEvent.change(screen.getByTestId("proxy-document-input"), {
      target: { files: [new File(["%PDF-1.4 test"], "wakala.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("proxy-attachment").length).toBeGreaterThan(0)
    );
    fireEvent.click(screen.getByLabelText("راجعت الإجابات المعبأة"));
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(1));
    expect(m.saveDraft).not.toHaveBeenCalled();
    expect(m.submitDraft).not.toHaveBeenCalled();
    expect(m.submitOnBehalf.mock.calls[0][0]).toMatchObject({
      beneficiaryPhone: "0551234567",
      applicantData: { income: 2200, housing: "rent" },
      prefillClaims: [{ fieldId: "income", sourceApplicationId: 41 }],
      idempotencyKey: expect.stringMatching(UUID),
    });
  });

  it("«التالي» عبر كل الخطوات لا يستدعي saveDraft ولا submitDraft، والحالة تبقى في الذاكرة بين الخطوات", async () => {
    render(<ProxyApply />);
    beneficiary();
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "٣٠٠٠" } });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    // رجوع ثم «التالي» مرة أخرى: ما كُتب باقٍ في الذاكرة، ولا كتابة على الخادم.
    fireEvent.click(screen.getByRole("button", { name: "السابق" }));
    await waitFor(() =>
      expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("٣٠٠٠")
    );
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    expect(m.saveDraft).toHaveBeenCalledTimes(0);
    expect(m.submitDraft).toHaveBeenCalledTimes(0);
    expect(m.submitOnBehalf).toHaveBeenCalledTimes(0);
  });

  it("الإرسال الأخير عبر submitOnBehalf بالبيانات المجمّعة من كل الخطوات ومستند إثبات الصفة", async () => {
    m.submitOnBehalf.mockResolvedValue({
      applicationId: 50,
      referenceCode: "مرجع",
      beneficiaryCreated: true,
    });
    render(<ProxyApply />);
    beneficiary();
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "٣٠٠٠" } });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    fireEvent.click(screen.getByRole("radio", { name: "ملك" }));
    fireEvent.change(screen.getByLabelText("نوع المرفق"), {
      target: { value: "proxy_authorization" },
    });
    fireEvent.change(screen.getByTestId("proxy-document-input"), {
      target: { files: [new File(["%PDF-1.4 test"], "wakala.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(1));
    expect(m.saveDraft).not.toHaveBeenCalled();
    expect(m.submitDraft).not.toHaveBeenCalled();
    expect(m.submitOnBehalf.mock.calls[0][0]).toEqual({
      beneficiaryPhone: "0551234567",
      beneficiaryName: "عبدالله سالم",
      capacity: "guardian",
      capacityNote: undefined,
      supportTypeId: 1,
      applicantData: { income: 3000, housing: "own" },
      documents: [
        expect.objectContaining({ documentType: "proxy_authorization", filename: "wakala.pdf" }),
      ],
      idempotencyKey: expect.stringMatching(UUID),
    });
  });

  it("تغيير رقم المستفيد في منتصف التدفق لا ينشئ مسودة على الخادم ولا أي كتابة", async () => {
    m.submitOnBehalf.mockResolvedValue({
      applicationId: 51,
      referenceCode: "مرجع",
      beneficiaryCreated: false,
    });
    render(<ProxyApply />);
    beneficiary();
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "3000" } });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    fireEvent.click(screen.getByRole("button", { name: "السابق" }));
    await waitFor(() => expect(screen.getByLabelText("رقم جوال المستفيد *")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("رقم جوال المستفيد *"), {
      target: { value: "0559876543" },
    });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    expect(m.saveDraft).not.toHaveBeenCalled();
    expect(m.submitDraft).not.toHaveBeenCalled();
    expect(m.submitOnBehalf).not.toHaveBeenCalled();
    // والإرسال الأخير يذهب للمستفيد الجديد وحده.
    fireEvent.click(screen.getByRole("radio", { name: "ملك" }));
    fireEvent.change(screen.getByLabelText("نوع المرفق"), {
      target: { value: "proxy_authorization" },
    });
    fireEvent.change(screen.getByTestId("proxy-document-input"), {
      target: { files: [new File(["%PDF-1.4 test"], "wakala.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(m.submitOnBehalf).toHaveBeenCalledTimes(1));
    expect(m.submitOnBehalf.mock.calls[0][0]).toMatchObject({
      beneficiaryPhone: "0559876543",
      applicantData: { income: 3000, housing: "own" },
    });
    expect(m.saveDraft).not.toHaveBeenCalled();
  });
});
