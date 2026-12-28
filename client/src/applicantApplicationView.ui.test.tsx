import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] } as Record<
    string,
    unknown
  > | null,
}));
const s = vi.hoisted(() => ({
  detail: null as unknown,
  error: null as unknown,
  available: undefined as unknown,
  unread: { count: 3 } as unknown,
  withdraw: vi.fn(),
  requestResume: vi.fn(),
  refetch: vi.fn(async () => undefined),
  availableOptions: [] as unknown[],
}));

vi.mock("@/lib/trpc", () => {
  const query = (data: () => unknown, track?: () => unknown[]) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
      track?.().push(options);
      return {
        data: options?.enabled === false ? undefined : data(),
        isLoading: false,
        error: null,
        refetch: s.refetch,
      };
    },
  });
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
          useQuery: () => ({
            data: s.detail,
            isLoading: false,
            error: s.error,
            refetch: s.refetch,
          }),
        },
        withdraw: mutation(() => s.withdraw),
        requestResume: mutation(() => s.requestResume),
      },
      workflow: {
        available: query(
          () => s.available,
          () => s.availableOptions
        ),
      },
      notifications: { unreadCount: query(() => s.unread) },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    isAuthenticated: Boolean(auth.user),
    loading: false,
    logout: vi.fn(),
  }),
}));

import ApplicantApplicationView from "@/pages/ApplicantApplicationView";
import { availableKeysOf, toApplicantDetail } from "@/lib/applicantWorkflow";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const baseDetail = (overrides: Record<string, unknown> = {}) => ({
  application: {
    id: 31,
    referenceCode: "مرجع ٣١",
    supportTypeName: "سداد إيجار",
    applicantUserId: 100,
    submittedByUserId: null,
    proxyCapacity: null,
  },
  applicantStatus: { code: "received", headlineAr: "استلمنا طلبك برقم مرجع ٣١", tone: "info" },
  events: [],
  documents: [],
  completionRequests: [],
  deadlines: [],
  ...overrides,
});

describe("عرض المتقدم لصفحة الطلب", () => {
  beforeEach(() => {
    window.history.pushState({}, "", "/application/31");
  });
  afterEach(() => {
    cleanup();
    s.detail = null;
    s.error = null;
    s.available = undefined;
    s.unread = { count: 3 };
    s.availableOptions = [];
    s.withdraw.mockReset();
    s.requestResume.mockReset();
    s.refetch.mockClear();
    auth.user = { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] };
  });

  it("يعرض العبارة المشتقة من الخادم وما نحتاجه منك بمهلته، دون الملاحظة الداخلية", () => {
    s.detail = baseDetail({
      applicantStatus: {
        code: "completion_required",
        headlineAr: "نحتاج منك: صورة الهوية، عقد الإيجار. آخر موعد 20 أكتوبر 2026 الساعة 11:59 م",
        nextAction: {
          kind: "provide_completion",
          labelAr: "أرسل المطلوب",
          path: "/application/31/complete",
        },
        tone: "action",
      },
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "أرسل الصور بوضوح",
          internalNote: "ملاحظة داخلية سرية",
          items: [
            { code: "id", labelAr: "صورة الهوية", howToSubmitAr: "صورة واضحة للوجهين" },
            { code: "rent", labelAr: "عقد الإيجار", howToSubmitAr: "ملف PDF" },
          ],
        },
      ],
      deadlines: [{ id: 4, kind: "completion", dueAt: "2026-10-20T20:59:59Z", status: "open" }],
    });
    render(<ApplicantApplicationView />);
    expect(screen.getByTestId("applicant-status").textContent).toContain(
      "نحتاج منك: صورة الهوية، عقد الإيجار"
    );
    expect(screen.getByRole("link", { name: "أرسل المطلوب" }).getAttribute("href")).toBe(
      "/application/31/complete"
    );
    const needed = screen.getByRole("region", { name: "ما نحتاجه منك" });
    expect(needed.textContent).toContain("صورة واضحة للوجهين");
    expect(needed.textContent).toContain("أرسل الصور بوضوح");
    expect(screen.getByTestId("deadline-badge")).toBeTruthy();
    expect(document.body.textContent).not.toContain("ملاحظة داخلية سرية");
    // إجراء رئيسي واحد: رابط الإرسال الوحيد هو زر بطاقة الحالة، ويسبق قسم «ما نحتاجه منك»، بارتفاع لمس 44.
    const sendLinks = screen
      .getAllByRole("link")
      .filter(link => link.getAttribute("href") === "/application/31/complete");
    expect(sendLinks).toHaveLength(1);
    expect(sendLinks[0].className).toContain("min-h-11");
    expect(screen.queryByRole("link", { name: "ابدأ إرسال المطلوب" })).toBeNull();
    expect(
      screen.getByTestId("applicant-status").compareDocumentPosition(needed) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByTestId("notification-bell").getAttribute("aria-label")).toContain("3");
  });

  it("الطلب المحسوم برفض أو عدم أهلية يعرض نتيجة آخر قرار وتاريخه بالعربية، والطلب غير المحسوم لا يعرضها", () => {
    for (const [result, label, headline] of [
      ["rejected", "عدم الموافقة على طلبك", "صدر القرار في طلبك بعدم الموافقة"],
      [
        "ineligible",
        "طلبك غير مستوفٍ لشروط هذا الدعم",
        "صدر القرار: طلبك غير مستوفٍ لشروط هذا الدعم",
      ],
    ] as const) {
      s.detail = baseDetail({
        applicantStatus: {
          code: "decided",
          headlineAr: headline,
          detailAr: "لمعرفة سبب القرار أو طلب مراجعته تواصل مع فريق الدعم",
          tone: "neutral",
        },
        decisions: [
          { id: 5, result, decidedAt: "2026-10-03T09:00:00Z" },
          { id: 4, result: "more_information", decidedAt: "2026-09-20T09:00:00Z" },
        ],
      });
      render(<ApplicantApplicationView />);
      const decision = screen.getByRole("region", { name: "نتيجة القرار" });
      expect(decision.textContent).toContain(label);
      expect(decision.textContent).toContain("تاريخ القرار");
      expect(decision.textContent).not.toMatch(/[A-Za-z_]/);
      expect(screen.getByTestId("applicant-status").textContent).toContain(headline);
      cleanup();
    }
    s.detail = baseDetail({
      decisions: [{ id: 4, result: "more_information", decidedAt: "2026-09-20T09:00:00Z" }],
    });
    render(<ApplicantApplicationView />);
    expect(screen.queryByTestId("applicant-decision")).toBeNull();
    expect(
      toApplicantDetail({
        ...baseDetail(),
        decisions: [{ id: 1, result: "unknown_code", decidedAt: "2026-10-01T00:00:00Z" }],
      })?.decisions
    ).toEqual([]);
  });

  it("المخطط الزمني يعرض applicantMessage وحدها ولا يعرض الرسالة الداخلية ولا رمزًا إنجليزيًا", () => {
    s.detail = baseDetail({
      events: [
        {
          id: 1,
          eventType: "submitted",
          createdAt: "2026-10-01T09:00:00Z",
          applicantMessage: "استلمنا طلبك",
          message: "ملاحظة الباحث الداخلية",
        },
        {
          id: 2,
          eventType: "verified",
          createdAt: "2026-10-02T09:00:00Z",
          message: "internal_code",
        },
      ],
    });
    render(<ApplicantApplicationView />);
    const timeline = screen.getByRole("region", { name: "ما جرى على طلبك" });
    expect(timeline.textContent).toContain("استلمنا طلبك");
    expect(timeline.textContent).toContain("تحديث على طلبك");
    expect(timeline.textContent).not.toContain("ملاحظة الباحث الداخلية");
    expect(timeline.textContent).not.toMatch(/[A-Za-z_]/);
  });

  it("السحب بتأكيد وسبب: يرسل مفتاح منع تكرار ثابتًا عند إعادة المحاولة، ويعرض رسالة التوقف الآمنة للمتقدم", async () => {
    s.detail = baseDetail();
    s.available = [
      { key: "withdraw", code: "T03", labelAr: "سحب الطلب", actor: "applicant_party" },
    ];
    s.withdraw
      .mockRejectedValueOnce(
        Object.assign(new Error("تغيّر طلبك أثناء تنفيذ الإجراء."), {
          data: { workflow: { stops: ["state_conflict", "party_conflict"] } },
        })
      )
      .mockResolvedValueOnce({ ok: true });
    render(<ApplicantApplicationView />);
    const open = screen.getByRole("button", { name: "سحب الطلب" });
    expect(open.className).toContain("min-h-11");
    fireEvent.click(open);
    const confirm = (await screen.findByRole("button", {
      name: "تأكيد السحب",
    })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("سبب السحب *"), {
      target: { value: "لم أعد أحتاج الدعم" },
    });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(s.withdraw).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("stop-reasons")).toBeTruthy();
    expect(screen.getByTestId("stop-reasons").textContent).toContain(
      "تغيّر طلبك أثناء تنفيذ الإجراء"
    );
    expect(screen.getByTestId("stop-reasons").textContent).not.toContain("القاعدة");
    fireEvent.click(screen.getByRole("button", { name: "تأكيد السحب" }));
    await waitFor(() => expect(s.withdraw).toHaveBeenCalledTimes(2));
    const [first, second] = s.withdraw.mock.calls.map(call => call[0]);
    expect(first).toEqual({
      applicationId: 31,
      reason: "لم أعد أحتاج الدعم",
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(await screen.findByText(/سُحب طلبك/)).toBeTruthy();
    expect(s.refetch).toHaveBeenCalled();
  });

  it("يخفي السحب إن لم يتحه الخادم، وللطلب المسحوب، ولمن لا يحمل صلاحية التقديم", () => {
    s.detail = baseDetail();
    s.available = [{ key: "provide_completion" }];
    render(<ApplicantApplicationView />);
    expect(screen.queryByRole("button", { name: "سحب الطلب" })).toBeNull();
    cleanup();
    s.available = undefined;
    s.detail = baseDetail({
      applicantStatus: { code: "withdrawn", headlineAr: "سحبتَ هذا الطلب", tone: "neutral" },
    });
    render(<ApplicantApplicationView />);
    expect(screen.queryByRole("button", { name: "سحب الطلب" })).toBeNull();
    expect(s.availableOptions.at(-1)).toMatchObject({ enabled: false });
    cleanup();
    auth.user = { id: 100, name: "قارئ", role: "applicant", roles: [] };
    s.detail = baseDetail();
    render(<ApplicantApplicationView />);
    expect(screen.queryByRole("button", { name: "سحب الطلب" })).toBeNull();
  });

  it("الطلب المغلق إداريًا: «اطلب الاستئناف» زر في الصفحة يرسل requestResume بملاحظة اختيارية", async () => {
    s.detail = baseDetail({
      applicantStatus: {
        code: "administratively_closed",
        headlineAr: "أُغلق طلبك إداريًا لأن المطلوب لم يصل خلال المهلة، ولم يُرفض",
        nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف", path: "/application/31" },
        tone: "action",
      },
    });
    s.requestResume.mockResolvedValue({ ok: true });
    render(<ApplicantApplicationView />);
    expect(screen.queryByRole("link", { name: "اطلب الاستئناف" })).toBeNull();
    const resume = screen.getByRole("button", { name: "اطلب الاستئناف" });
    expect(resume.className).toContain("min-h-11");
    fireEvent.click(resume);
    fireEvent.change(await screen.findByLabelText("ملاحظة للفريق (اختيارية)"), {
      target: { value: "أرسلت المستندات الآن" },
    });
    fireEvent.click(screen.getByRole("button", { name: "أرسل طلب الاستئناف" }));
    await waitFor(() =>
      expect(s.requestResume).toHaveBeenCalledWith({
        applicationId: 31,
        note: "أرسلت المستندات الآن",
      })
    );
    expect(await screen.findByText(/أرسلنا طلب الاستئناف/)).toBeTruthy();
  });

  it("طلب الاستئناف المكرر خلال 24 ساعة ليس خطأ ويُعرض بوضوح", async () => {
    s.detail = baseDetail({
      applicantStatus: {
        code: "administratively_closed",
        headlineAr: "أُغلق طلبك إداريًا",
        nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف", path: "/application/31" },
        tone: "action",
      },
    });
    s.requestResume.mockResolvedValue({
      success: true,
      alreadyRequested: true,
      message: "طلبك قيد المتابعة",
    });
    render(<ApplicantApplicationView />);
    fireEvent.click(screen.getByRole("button", { name: "اطلب الاستئناف" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل طلب الاستئناف" }));
    expect(await screen.findByText(/خلال آخر 24 ساعة/)).toBeTruthy();
    expect(s.requestResume).toHaveBeenCalledWith({ applicationId: 31 });
  });

  it("يعرض رسالة الخادم عند رفض الاستئناف", async () => {
    s.detail = baseDetail({
      applicantStatus: {
        code: "administratively_closed",
        headlineAr: "أُغلق طلبك إداريًا",
        nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف", path: "/application/31" },
        tone: "action",
      },
    });
    s.requestResume.mockRejectedValue(
      new Error("أرسلت طلب استئناف اليوم. يمكنك الإرسال مرة أخرى غدًا.")
    );
    render(<ApplicantApplicationView />);
    fireEvent.click(screen.getByRole("button", { name: "اطلب الاستئناف" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل طلب الاستئناف" }));
    expect((await screen.findByRole("alert")).textContent).toContain("يمكنك الإرسال مرة أخرى غدًا");
  });

  it("ارتفاع الصفحة: السحب آخر عنصر، والمخطط والمرفقات مطويان بملخص، وحالة التحميل بترويسة موحدة", () => {
    s.detail = baseDetail({
      events: [
        {
          id: 1,
          eventType: "submitted",
          createdAt: "2026-10-01T09:00:00Z",
          applicantMessage: "استلمنا طلبك",
        },
      ],
      documents: [
        { id: 3, documentType: "identity", originalFilename: "هوية", uploadState: "uploaded" },
      ],
    });
    s.available = [
      { key: "withdraw", code: "T03", labelAr: "سحب الطلب", actor: "applicant_party" },
    ];
    render(<ApplicantApplicationView />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    const timeline = screen.getByRole("region", { name: /ما جرى على طلبك/ });
    expect((timeline.querySelector("details") as HTMLDetailsElement).open).toBe(false);
    const docs = screen.getByRole("region", { name: /المرفقات/ });
    expect((docs.querySelector("details") as HTMLDetailsElement).open).toBe(false);
    const withdrawButton = screen.getByRole("button", { name: "سحب الطلب" });
    expect(
      timeline.compareDocumentPosition(withdrawButton) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      docs.compareDocumentPosition(withdrawButton) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("المرفق المرحلي يفتح قسم المرفقات تلقائيًا", () => {
    s.detail = baseDetail({
      completionRequests: [{ id: 9, status: "open", applicantInstructions: "", items: [] }],
      documents: [
        {
          id: 70,
          documentType: "identity",
          originalFilename: "صورة",
          uploadState: "staged",
          completionRequestId: 9,
        },
      ],
    });
    render(<ApplicantApplicationView />);
    expect(
      (
        screen
          .getByRole("region", { name: /المرفقات/ })
          .querySelector("details") as HTMLDetailsElement
      ).open
    ).toBe(true);
  });

  it("المرفق المرفوض توثيقه يفتح قسم المرفقات ويُظهر «يحتاج بديلًا» في الملخص", () => {
    s.detail = baseDetail({
      documents: [
        {
          id: 72,
          documentType: "identity",
          originalFilename: "صورة",
          uploadState: "uploaded",
          verificationState: "rejected",
        },
      ],
    });
    render(<ApplicantApplicationView />);
    const details = screen
      .getByRole("region", { name: /المرفقات/ })
      .querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(
      within(details.querySelector("summary") as HTMLElement).getByText("يحتاج بديلًا")
    ).toBeTruthy();
  });

  it("حالات المنع والخطأ واضحة بأزرار 44px", () => {
    s.error = { message: "لا يقع هذا الطلب ضمن نطاقك.", data: { code: "FORBIDDEN" } };
    render(<ApplicantApplicationView />);
    expect(screen.getByRole("alert").textContent).toContain("لا يمكنك عرض هذا الطلب");
    cleanup();
    s.error = { message: "Failed to fetch", data: { code: "INTERNAL_SERVER_ERROR" } };
    render(<ApplicantApplicationView />);
    expect(screen.getByRole("alert").textContent).toContain("تعذر تحميل الطلب");
    expect(screen.getByRole("alert").textContent).not.toContain("Failed to fetch");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(s.refetch).toHaveBeenCalled();
  });

  it("المرفق المرحلي لطلب الاستكمال المفتوح «محفوظ ولم يُرسل بعد»، ومرحلي طلب سابق انتهى يوسم بذلك لا بأنه سيُرسل", () => {
    s.detail = baseDetail({
      completionRequests: [
        {
          id: 9,
          status: "open",
          applicantInstructions: "",
          items: [{ code: "id", labelAr: "صورة الهوية", howToSubmitAr: "" }],
        },
      ],
      documents: [
        {
          id: 70,
          documentType: "identity",
          originalFilename: "صورة-حديثة",
          uploadState: "staged",
          completionRequestId: 9,
          completionItemCode: "id",
        },
        {
          id: 71,
          documentType: "identity",
          originalFilename: "صورة-سابقة",
          uploadState: "staged",
          completionRequestId: 5,
          completionItemCode: "id",
        },
      ],
    });
    render(<ApplicantApplicationView />);
    const current = screen.getByText(/صورة-حديثة/).closest("li") as HTMLElement;
    const stale = screen.getByText(/صورة-سابقة/).closest("li") as HTMLElement;
    expect(current.textContent).toContain("محفوظ ولم يُرسل بعد");
    expect(stale.textContent).not.toContain("محفوظ ولم يُرسل بعد");
    expect(stale.textContent).toContain("لم يُرسل (طلب سابق انتهى)");
    expect(
      toApplicantDetail({
        application: { id: 5 },
        documents: [{ id: 1, completionRequestId: 9 }, { id: 2 }],
      })?.documents.map(document => document.completionRequestId)
    ).toEqual([9, null]);
  });

  it("الشكل الانتقالي (قبل applicantStatus من الخادم) يعرض تسمية الحالة القديمة دون رسالة داخلية", () => {
    const detail = toApplicantDetail({
      application: { id: 5, referenceCode: "م", state: "under_review" },
      events: [{ id: 1, message: "سر", createdAt: "2026-10-01T00:00:00Z" }],
    });
    expect(detail?.status).toEqual({ code: "received", headlineAr: "قيد الدراسة", tone: "info" });
    expect(detail?.events[0].applicantMessage).toBeNull();
    expect(
      toApplicantDetail({ application: { id: 5, state: "draft" } })?.status.nextAction?.path
    ).toBe("/apply?draft=5");
    expect(toApplicantDetail(undefined)).toBeNull();
    expect(availableKeysOf(["withdraw", { key: "provide_completion" }])).toEqual([
      "withdraw",
      "provide_completion",
    ]);
    expect(availableKeysOf({ transitions: [{ transitionKey: "withdraw" }] })).toEqual(["withdraw"]);
    expect(availableKeysOf({ cards: [] })).toEqual([]);
    const docs = toApplicantDetail({
      application: { id: 5 },
      documents: [
        { id: 1, documentType: "identity", originalFilename: "هوية.pdf", downloadPath: "/files/1" },
        {
          id: 2,
          documentType: "identity",
          originalFilename: "ب.pdf",
          downloadPath: "https://evil.example/x",
        },
        {
          id: 3,
          documentType: "identity",
          originalFilename: "ج.pdf",
          storageUrl: "https://bucket/raw",
        },
      ],
    })?.documents;
    expect(docs?.map(document => document.downloadPath)).toEqual([
      "/files/1",
      undefined,
      undefined,
    ]);
    expect(availableKeysOf(undefined)).toBeNull();
  });
});
