import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  submit: vi.fn(),
  saveDraft: vi.fn(),
  submitDraft: vi.fn(),
  detail: undefined as unknown,
  detailInputs: [] as unknown[],
}));
const policy = {
  version: {
    id: 3,
    versionNumber: 3,
    fieldSchema: {
      fields: [
        { id: "monthly_income", label: "الدخل الشهري", required: true },
        { id: "city", label: "المدينة" },
      ],
      requiredDocuments: [],
    },
    ruleSchema: { factors: [{ fieldId: "monthly_income", kind: "numeric_band" }] },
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
  return {
    trpc: {
      notifications: { unreadCount: { useQuery: () => ({ data: 0 }) } },
      supportTypes: {
        list: {
          useQuery: () => ({
            data: [
              { id: 1, name: "سداد إيجار", description: "" },
              { id: 2, name: "نفقة شهرية", description: "" },
            ],
            isLoading: false,
          }),
        },
      },
      criteria: { publishedForType: { useQuery: () => ({ data: policy, isLoading: false }) } },
      applications: {
        submit: mutation(() => s.submit),
        saveDraft: mutation(() => s.saveDraft),
        submitDraft: mutation(() => s.submitDraft),
        details: {
          useQuery: (input: unknown, options?: { enabled?: boolean }) => {
            s.detailInputs.push({ input, enabled: options?.enabled });
            return {
              data: options?.enabled ? s.detail : undefined,
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            };
          },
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const income = () => screen.getByRole("textbox", { name: "الدخل الشهري *" });

describe("التقديم: حفظ المسودة واستئنافها ومنع التكرار", () => {
  afterEach(() => {
    cleanup();
    s.submit.mockReset();
    s.saveDraft.mockReset();
    s.submitDraft.mockReset();
    s.detail = undefined;
    s.detailInputs = [];
    window.history.pushState({}, "", "/");
  });

  it("يحفظ مسودة بلا مرفقات بمفتاح منع تكرار، والحفظ التالي يحدّث المسودة نفسها", async () => {
    window.history.pushState({}, "", "/apply");
    s.saveDraft
      .mockResolvedValueOnce({ applicationId: 12 })
      .mockResolvedValueOnce({ applicationId: 12 });
    render(<Apply />);
    fireEvent.change(income(), { target: { value: "2500" } });
    const save = screen.getByRole("button", { name: "حفظ مسودة" });
    expect(save.className).toContain("min-h-11");
    fireEvent.click(save);
    await waitFor(() => expect(s.saveDraft).toHaveBeenCalledTimes(1));
    expect(s.saveDraft.mock.calls[0][0]).toEqual({
      supportTypeId: 1,
      applicantData: { monthly_income: 2500 },
      idempotencyKey: expect.stringMatching(UUID),
    });
    // الشريط السفلي الثابت يحمل منطقة status خاصة به، فيُقرأ إشعار المسودة بنصه ومنطقته.
    const notice = await screen.findByText(/حُفظت المسودة/);
    expect(notice.getAttribute("role")).toBe("status");
    fireEvent.change(screen.getByRole("textbox", { name: "المدينة" }), {
      target: { value: "الرياض" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ مسودة" }));
    await waitFor(() => expect(s.saveDraft).toHaveBeenCalledTimes(2));
    expect(s.saveDraft.mock.calls[1][0]).toMatchObject({
      applicationId: 12,
      applicantData: { monthly_income: 2500, city: "الرياض" },
    });
    expect(s.saveDraft.mock.calls[1][0].idempotencyKey).not.toBe(
      s.saveDraft.mock.calls[0][0].idempotencyKey
    );
  });

  it("يستأنف المسودة من ?draft= ببياناتها، ثم يحفظها ويقدّمها بـ submitDraft", async () => {
    window.history.pushState({}, "", "/apply?draft=12");
    s.detail = {
      application: {
        id: 12,
        referenceCode: "مرجع",
        supportTypeId: 2,
        applicantData: { monthly_income: 1800, city: "جدة" },
      },
      applicantStatus: { code: "draft", headlineAr: "طلبك محفوظ ولم يُقدَّم بعد", tone: "action" },
    };
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    s.submitDraft.mockResolvedValue({ applicationId: 12, referenceCode: "مرجع" });
    render(<Apply />);
    expect(s.detailInputs.at(-1)).toEqual({ input: { applicationId: 12 }, enabled: true });
    await waitFor(() => expect((income() as HTMLInputElement).value).toBe("1800"));
    expect((screen.getByRole("textbox", { name: "المدينة" }) as HTMLInputElement).value).toBe(
      "جدة"
    );
    expect(screen.getByText(/تكمل مسودة محفوظة/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /إرسال الطلب/ }));
    await waitFor(() => expect(s.submitDraft).toHaveBeenCalledTimes(1));
    expect(s.saveDraft.mock.calls[0][0]).toMatchObject({
      applicationId: 12,
      supportTypeId: 2,
      applicantData: { monthly_income: 1800, city: "جدة" },
    });
    expect(s.submitDraft.mock.calls[0][0]).toEqual({
      applicationId: 12,
      documents: [],
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(s.submit).not.toHaveBeenCalled();
    await waitFor(() => expect(window.location.pathname).toBe("/my-applications"));
  });

  it("التقديم الجديد يرسل مفتاحًا ثابتًا لإعادة المحاولة، ولا يكرر الإرسال بضغطتين", async () => {
    window.history.pushState({}, "", "/apply");
    let resolveSecond: (value: unknown) => void = () => undefined;
    s.submit
      .mockRejectedValueOnce(
        Object.assign(new Error("المنصة في صيانة قصيرة."), {
          data: { workflow: { stops: ["workflow_frozen"] } },
        })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveSecond = resolve;
          })
      );
    render(<Apply />);
    fireEvent.change(income(), { target: { value: "2500" } });
    const send = screen.getByRole("button", { name: /إرسال الطلب/ });
    fireEvent.click(send);
    expect((await screen.findByTestId("stop-reasons")).textContent).toContain(
      "المنصة في صيانة قصيرة"
    );
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(s.submit).toHaveBeenCalledTimes(2));
    resolveSecond({ applicationId: 50, referenceCode: "مرجع" });
    await waitFor(() => expect(window.location.pathname).toBe("/my-applications"));
    expect(s.submit).toHaveBeenCalledTimes(2);
    expect(s.submit.mock.calls[0][0]).toMatchObject({
      supportTypeId: 1,
      applicantData: { monthly_income: 2500 },
      documents: [],
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(s.submit.mock.calls[1][0].idempotencyKey).toBe(s.submit.mock.calls[0][0].idempotencyKey);
  });

  it("رابط مسودة لطلب قُدّم فعلًا لا يملأ النموذج ويوجّه إلى صفحة الطلب", () => {
    window.history.pushState({}, "", "/apply?draft=12");
    s.detail = {
      application: {
        id: 12,
        referenceCode: "مرجع",
        supportTypeId: 2,
        applicantData: { monthly_income: 1800 },
      },
      applicantStatus: { code: "received", headlineAr: "استلمنا طلبك", tone: "info" },
    };
    render(<Apply />);
    expect((income() as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: "متابعة الطلب" }).getAttribute("href")).toBe(
      "/application/12"
    );
  });
});
