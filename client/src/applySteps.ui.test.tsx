/**
 * التقديم بخطوات بحسب قسم الأسئلة والتعبئة من الإجابات السابقة: كل قسم شاشة، والإجراء الرئيسي في شريط سفلي ثابت («التالي» ثم «إرسال الطلب»)
 * وتلميح «ينقصك…»، وتُحفظ المسودة عند كل «التالي» بمفتاح منع تكرار، ويستأنف المتقدم مسودته بقيمها المركبة، وشارة «من طلبك بتاريخ» وخانة
 * «راجعت الإجابات المعبأة» تبوّب الإرسال، وادعاءات التعبئة تُرسل ليحسم الخادم مصدر كل إجابة.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  submit: vi.fn(),
  saveDraft: vi.fn(),
  submitDraft: vi.fn(),
  prior: [] as unknown[],
  priorInputs: [] as unknown[],
  detail: undefined as unknown,
  policy: null as unknown,
}));
const policy = {
  version: {
    id: 3,
    versionNumber: 3,
    fieldSchema: {
      traceabilityVersion: 1,
      fields: [
        {
          id: "familySize",
          dictionaryKey: "familySize",
          label: "عدد أفراد الأسرة",
          stage: "applicant",
          required: true,
          answerType: "integer",
          sectionAr: "الأسرة",
        },
        {
          id: "kids",
          dictionaryKey: "kids",
          label: "الأبناء",
          stage: "applicant",
          required: false,
          answerType: "multi_choice",
          sectionAr: "الأسرة",
          options: [
            { id: "boy", labelAr: "ابن", countable: true },
            { id: "girl", labelAr: "ابنة", countable: true },
          ],
        },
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
            data: [{ id: 1, name: "سداد إيجار", description: "" }],
            isLoading: false,
          }),
        },
      },
      criteria: {
        publishedForType: { useQuery: () => ({ data: s.policy ?? policy, isLoading: false }) },
      },
      applications: {
        submit: mutation(() => s.submit),
        saveDraft: mutation(() => s.saveDraft),
        submitDraft: mutation(() => s.submitDraft),
        priorAnswers: {
          useQuery: (input: unknown, options?: { enabled?: boolean }) => {
            s.priorInputs.push({ input, enabled: options?.enabled });
            return { data: options?.enabled ? s.prior : undefined, isLoading: false, error: null };
          },
        },
        details: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
            data: options?.enabled ? s.detail : undefined,
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }),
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
const bar = () => screen.getByTestId("action-bar");
const barButton = () => within(bar()).getByRole("button") as HTMLButtonElement;
const stepHeading = () => document.getElementById("apply-step-heading")?.textContent;

describe("التقديم بخطوات بحسب القسم", () => {
  afterEach(() => {
    cleanup();
    for (const fn of [s.submit, s.saveDraft, s.submitDraft]) fn.mockReset();
    s.prior = [];
    s.priorInputs = [];
    s.detail = undefined;
    s.policy = null;
    window.history.pushState({}, "", "/");
  });

  it("كل قسم شاشة: «التالي» معطّل بتلميح «ينقصك» حتى يكتمل القسم، ثم تُحفظ المسودة بمفتاح منع تكرار وتُفتح الخطوة التالية", async () => {
    window.history.pushState({}, "", "/apply");
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    render(<Apply />);
    expect(stepHeading()).toBe("الأسرة");
    expect(screen.getByTestId("apply-steps").textContent).toContain("الخطوة 1 من 3");
    expect(screen.queryByLabelText(/الدخل الشهري/)).toBeNull();
    expect(barButton().textContent).toBe("التالي");
    expect(barButton().className).toContain("min-h-11");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: عدد أفراد الأسرة");
    fireEvent.change(screen.getByLabelText("عدد أفراد الأسرة *"), { target: { value: "٤" } });
    expect(barButton().disabled).toBe(false);
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    expect(s.saveDraft).toHaveBeenCalledTimes(1);
    expect(s.saveDraft.mock.calls[0][0]).toEqual({
      supportTypeId: 1,
      applicantData: { familySize: 4 },
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(screen.getByTestId("apply-steps").textContent).toContain("الخطوة 2 من 3");
    // خطوة الدخل: الحفظ الثاني يحدّث المسودة نفسها.
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "٢٥٠٠" } });
    fireEvent.blur(screen.getByLabelText("الدخل الشهري *"));
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    expect(s.saveDraft.mock.calls[1][0]).toMatchObject({
      applicationId: 12,
      applicantData: { familySize: 4, income: 2500 },
    });
    expect(barButton().textContent).toBe("إرسال الطلب");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: السكن");
    fireEvent.click(screen.getByRole("button", { name: "السابق" }));
    expect(stepHeading()).toBe("الدخل");
    expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("2500");
  });

  it("فشل حفظ المسودة يبقي المتقدم في الخطوة، وإعادة الضغط بالمدخل نفسه ترسل المفتاح نفسه", async () => {
    window.history.pushState({}, "", "/apply");
    s.saveDraft
      .mockRejectedValueOnce(new Error("انقطع الاتصال."))
      .mockResolvedValueOnce({ applicationId: 12 });
    render(<Apply />);
    fireEvent.change(screen.getByLabelText("عدد أفراد الأسرة *"), { target: { value: "3" } });
    fireEvent.click(barButton());
    expect((await screen.findByRole("alert")).textContent).toContain("انقطع الاتصال");
    expect(stepHeading()).toBe("الأسرة");
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    expect(s.saveDraft).toHaveBeenCalledTimes(2);
    expect(s.saveDraft.mock.calls[1][0].idempotencyKey).toBe(
      s.saveDraft.mock.calls[0][0].idempotencyKey
    );
  });

  it("الاستئناف يحفظ القيم المركبة: الاختيار المتعدد بعدّاده يرجع كما حُفظ ويُعاد حفظه مصفوفة لا نصًا", async () => {
    window.history.pushState({}, "", "/apply?draft=12");
    s.detail = {
      application: {
        id: 12,
        referenceCode: "مرجع",
        supportTypeId: 1,
        applicantData: { familySize: 5, kids: [{ id: "boy", count: 2 }], income: 3000 },
      },
      applicantStatus: { code: "draft", headlineAr: "طلبك محفوظ ولم يُقدَّم بعد", tone: "action" },
    };
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    render(<Apply />);
    await waitFor(() =>
      expect((screen.getByLabelText("عدد أفراد الأسرة *") as HTMLInputElement).value).toBe("5")
    );
    expect((screen.getByRole("checkbox", { name: "ابن" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("group", { name: "العدد: ابن" }).textContent).toContain("2");
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    expect(s.saveDraft.mock.calls[0][0]).toMatchObject({
      applicationId: 12,
      supportTypeId: 1,
      applicantData: { familySize: 5, kids: [{ id: "boy", count: 2 }], income: 3000 },
    });
    expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("3000");
  });
});

describe("التعبئة من الإجابات السابقة", () => {
  afterEach(() => {
    cleanup();
    for (const fn of [s.submit, s.saveDraft, s.submitDraft]) fn.mockReset();
    s.prior = [];
    s.priorInputs = [];
    s.detail = undefined;
    window.history.pushState({}, "", "/");
  });
  const prior = [
    {
      fieldId: "familySize",
      value: 4,
      answeredAt: "2026-03-05T09:00:00Z",
      programName: "سداد إيجار",
      sourceApplicationId: 7,
    },
    {
      fieldId: "income",
      value: 2800,
      answeredAt: "2026-03-05T09:00:00Z",
      programName: "سداد إيجار",
      sourceApplicationId: 7,
    },
  ];

  it("تعبّأ الحقول الفارغة بشارة «من طلبك بتاريخ»، وخانة «راجعت الإجابات المعبأة» تبوّب الإرسال، ويُرسل ادعاء لكل حقل معبأ بقي فيه جواب", async () => {
    window.history.pushState({}, "", "/apply");
    s.prior = prior;
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    s.submitDraft.mockResolvedValue({ applicationId: 12, referenceCode: "مرجع" });
    render(<Apply />);
    await waitFor(() =>
      expect((screen.getByLabelText("عدد أفراد الأسرة *") as HTMLInputElement).value).toBe("4")
    );
    expect(
      s.priorInputs.some(
        entry =>
          (entry as { input: unknown }).input &&
          JSON.stringify((entry as { input: unknown }).input) ===
            JSON.stringify({ supportTypeId: 1 }) &&
          (entry as { enabled: boolean }).enabled
      )
    ).toBe(true);
    expect(screen.getByTestId("prior-answers-banner").textContent).toContain(
      "عبّأنا 2 إجابات من طلبك السابق"
    );
    const chip = screen.getByTestId("prior-chip");
    expect(chip.textContent).toMatch(/^من طلبك بتاريخ /);
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("2800");
    expect(
      within(
        screen.getByLabelText("الدخل الشهري *").closest("[data-reveal]") as HTMLElement
      ).getByTestId("prior-chip")
    ).toBeTruthy();
    // المتقدم يعدّل جوابًا معبأً: الشارة تقول «عدّلتها» والادعاء يبقى ليحسمه الخادم.
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "2600" } });
    expect(screen.getByTestId("prior-chip").textContent).toContain("عدّلتها");
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    fireEvent.click(screen.getByRole("radio", { name: "إيجار" }));
    // قبل التأكيد: الإرسال معطّل بسبب ظاهر.
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: مراجعة الإجابات المعبأة");
    fireEvent.click(screen.getByLabelText("راجعت الإجابات المعبأة"));
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(s.submitDraft).toHaveBeenCalledTimes(1));
    const sent = s.submitDraft.mock.calls[0][0] as {
      prefillClaims: Array<{ fieldId: string; sourceApplicationId: number }>;
    };
    expect(sent.prefillClaims).toEqual(
      expect.arrayContaining([
        { fieldId: "familySize", sourceApplicationId: 7 },
        { fieldId: "income", sourceApplicationId: 7 },
      ])
    );
    expect(sent.prefillClaims).toHaveLength(2);
    expect(s.saveDraft.mock.calls.at(-1)![0]).toMatchObject({
      applicantData: { familySize: 4, income: 2600, housing: "rent" },
    });
  });

  it("الاستئناف بعد «التالي»: المسودة تحمل القيم المعبأة فتعود الشارة وخانة التأكيد والادعاءات عند الإرسال", async () => {
    window.history.pushState({}, "", "/apply");
    s.prior = prior;
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    s.submitDraft.mockResolvedValue({ applicationId: 12, referenceCode: "مرجع" });
    render(<Apply />);
    await waitFor(() =>
      expect((screen.getByLabelText("عدد أفراد الأسرة *") as HTMLInputElement).value).toBe("4")
    );
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    const saved = s.saveDraft.mock.calls[0][0] as { applicantData: Record<string, unknown> };
    expect(saved.applicantData).toMatchObject({ familySize: 4 });
    cleanup();
    // يعاد فتح الصفحة من «طلباتي» والمسودة تحمل ما عُبّئ.
    window.history.pushState({}, "", "/apply?draft=12");
    s.detail = {
      application: {
        id: 12,
        referenceCode: "مرجع",
        supportTypeId: 1,
        applicantData: { familySize: 4, income: 2800, housing: "rent" },
      },
      applicantStatus: { code: "draft", headlineAr: "طلبك محفوظ ولم يُقدَّم بعد", tone: "action" },
    };
    render(<Apply />);
    await waitFor(() =>
      expect((screen.getByLabelText("عدد أفراد الأسرة *") as HTMLInputElement).value).toBe("4")
    );
    await waitFor(() =>
      expect(screen.getByTestId("prior-chip").textContent).toMatch(/^من طلبك بتاريخ /)
    );
    expect(screen.getByTestId("prior-answers-banner")).toBeTruthy();
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: مراجعة الإجابات المعبأة");
    fireEvent.click(screen.getByLabelText("راجعت الإجابات المعبأة"));
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(s.submitDraft).toHaveBeenCalledTimes(1));
    const sent = s.submitDraft.mock.calls[0][0] as {
      prefillClaims: Array<{ fieldId: string; sourceApplicationId: number }>;
    };
    expect(sent.prefillClaims).toEqual(
      expect.arrayContaining([
        { fieldId: "familySize", sourceApplicationId: 7 },
        { fieldId: "income", sourceApplicationId: 7 },
      ])
    );
    expect(sent.prefillClaims).toHaveLength(2);
  });

  it("قيمة مركبة معبأة (اختيار متعدد) تظهر مختارة، وإلغاؤها يسحب لافتة التعبئة وادعاءها فلا يُرسل ادعاء لحقل غائب", async () => {
    window.history.pushState({}, "", "/apply");
    s.prior = [
      {
        fieldId: "kids",
        value: [{ id: "boy", count: 1 }],
        answeredAt: "2026-03-05T09:00:00Z",
        programName: "سداد إيجار",
        sourceApplicationId: 7,
      },
    ];
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    s.submitDraft.mockResolvedValue({ applicationId: 12, referenceCode: "مرجع" });
    render(<Apply />);
    await waitFor(() =>
      expect((screen.getByRole("checkbox", { name: "ابن" }) as HTMLInputElement).checked).toBe(true)
    );
    expect(screen.getByTestId("prior-answers-banner").textContent).toContain("عبّأنا 1 إجابة");
    fireEvent.click(screen.getByRole("checkbox", { name: "ابن" }));
    expect(screen.queryByTestId("prior-answers-banner")).toBeNull();
    fireEvent.change(screen.getByLabelText("عدد أفراد الأسرة *"), { target: { value: "3" } });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("الدخل"));
    fireEvent.change(screen.getByLabelText("الدخل الشهري *"), { target: { value: "1000" } });
    fireEvent.click(barButton());
    await waitFor(() => expect(stepHeading()).toBe("السكن"));
    fireEvent.click(screen.getByRole("radio", { name: "ملك" }));
    await waitFor(() => expect(barButton().disabled).toBe(false));
    fireEvent.click(barButton());
    await waitFor(() => expect(s.submitDraft).toHaveBeenCalledTimes(1));
    expect(s.submitDraft.mock.calls[0][0]).toEqual({
      applicationId: 12,
      documents: [],
      idempotencyKey: expect.stringMatching(UUID),
    });
  });
});

describe("نقص الخطوة كما يحكم الخادم: بوابة غير محسومة وصفوف متكررة", () => {
  afterEach(() => {
    cleanup();
    for (const fn of [s.submit, s.saveDraft, s.submitDraft]) fn.mockReset();
    s.prior = [];
    s.priorInputs = [];
    s.detail = undefined;
    s.policy = null;
    window.history.pushState({}, "", "/");
  });

  // بوابة اختيارية بلا إجابة أو بـ«لا أعرف» تترك تابعها المطلوب غير محسوم، والخادم يرفضه (applicability_undecided): نقص يسمّي البوابة.
  const gatePolicy = (sections: [string, string, string]) => ({
    version: {
      id: 4,
      versionNumber: 4,
      fieldSchema: {
        traceabilityVersion: 1,
        requiredDocuments: [],
        fields: [
          {
            id: "hasJob",
            dictionaryKey: "hasJob",
            label: "هل تعمل؟",
            stage: "applicant",
            required: false,
            answerType: "single_choice",
            sectionAr: sections[0],
            options: [
              { id: "yes", labelAr: "نعم" },
              { id: "no", labelAr: "لا" },
            ],
          },
          {
            id: "salary",
            dictionaryKey: "salary",
            label: "الراتب",
            stage: "applicant",
            required: true,
            answerType: "money",
            sectionAr: sections[1],
            showWhen: { op: "equals", field: "hasJob", value: "yes" },
          },
          {
            id: "housing",
            dictionaryKey: "housing",
            label: "السكن",
            stage: "applicant",
            required: true,
            answerType: "single_choice",
            sectionAr: sections[2],
            options: [
              { id: "rent", labelAr: "إيجار" },
              { id: "own", labelAr: "ملك" },
            ],
          },
        ],
      },
      ruleSchema: { factors: [] },
    },
  });

  it("تابع مطلوب لبوابة اختيارية غير محسومة («لا أعرف» أو فراغ) نقص يسمّي البوابة ويعطّل «التالي»، و«لا» تخفيه فتُفتح الخطوة", async () => {
    window.history.pushState({}, "", "/apply");
    s.policy = gatePolicy(["العمل", "الدخل", "السكن"]);
    s.saveDraft.mockResolvedValue({ applicationId: 12 });
    render(<Apply />);
    expect(stepHeading()).toBe("العمل");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: هل تعمل؟");
    fireEvent.click(screen.getByRole("radio", { name: "لا أعرف" }));
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: هل تعمل؟");
    fireEvent.click(screen.getByRole("radio", { name: "لا" }));
    expect(barButton().disabled).toBe(false);
    expect(bar().textContent).not.toContain("ينقصك");
    fireEvent.click(screen.getByRole("radio", { name: "نعم" }));
    await waitFor(() => expect(bar().textContent).not.toContain("هل تعمل؟"));
    expect(barButton().disabled).toBe(false);
  });

  it("في خطوة واحدة: «إرسال الطلب» معطّل والإرشاد غير جاهز ما دامت البوابة غير محسومة ولها تابع مطلوب", async () => {
    window.history.pushState({}, "", "/apply");
    s.policy = gatePolicy(["بيانات الحالة", "بيانات الحالة", "بيانات الحالة"]);
    render(<Apply />);
    fireEvent.click(screen.getByRole("radio", { name: "ملك" }));
    expect(barButton().textContent).toBe("إرسال الطلب");
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: هل تعمل؟");
    fireEvent.click(screen.getByRole("radio", { name: "لا أعرف" }));
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: هل تعمل؟");
    fireEvent.click(screen.getByRole("radio", { name: "لا" }));
    await waitFor(() => expect(barButton().disabled).toBe(false));
  });

  it("الصفوف المتكررة كما يتحقق الخادم: صف بخانة مطلوبة فارغة أو خانة رقمية غير مقروءة يضع الحقل في «ينقصك» ويعطّل «التالي»، والصف الصحيح يفتحها", async () => {
    window.history.pushState({}, "", "/apply");
    s.policy = {
      version: {
        id: 5,
        versionNumber: 5,
        fieldSchema: {
          traceabilityVersion: 1,
          requiredDocuments: [],
          fields: [
            {
              id: "members",
              dictionaryKey: "members",
              label: "أفراد الأسرة",
              stage: "applicant",
              required: false,
              answerType: "repeating",
              sectionAr: "الأسرة",
              maxItems: 5,
              itemFields: [
                {
                  id: "name",
                  dictionaryKey: "name",
                  label: "الاسم",
                  stage: "applicant",
                  required: true,
                  answerType: "text",
                },
                {
                  id: "age",
                  dictionaryKey: "age",
                  label: "العمر",
                  stage: "applicant",
                  required: false,
                  answerType: "integer",
                },
              ],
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
        },
        ruleSchema: { factors: [] },
      },
    };
    render(<Apply />);
    // اختياري بلا صفوف أو بصف فارغ: لا نقص.
    expect(barButton().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "إضافة صف" }));
    expect(barButton().disabled).toBe(false);
    // صف بقيمة وخانته المطلوبة فارغة.
    fireEvent.change(screen.getByLabelText("العمر"), { target: { value: "30" } });
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: أفراد الأسرة");
    fireEvent.change(screen.getByLabelText("الاسم *"), { target: { value: "سالم" } });
    expect(barButton().disabled).toBe(false);
    // خانة رقمية غير مقروءة.
    fireEvent.change(screen.getByLabelText("العمر"), { target: { value: "abc" } });
    expect(barButton().disabled).toBe(true);
    expect(bar().textContent).toContain("ينقصك: أفراد الأسرة");
    fireEvent.change(screen.getByLabelText("العمر"), { target: { value: "٣٠" } });
    expect(barButton().disabled).toBe(false);
    expect(bar().textContent).not.toContain("ينقصك");
  });
});
