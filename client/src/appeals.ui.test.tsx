import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPEAL_STATUS_LABELS_AR,
  APPEAL_TYPE_APPLICANT_LABELS_AR,
  APPEAL_TYPE_LABELS_AR,
  GOVERNMENT_SUPPORT_HELP_AR,
  ROUND_RESULT_LABELS_AR,
} from "@shared/presentationLabels";
import { APPEAL_TYPES, MAX_APPEAL_DOCUMENTS } from "@shared/workflow/appeals";
import { STOP_REASONS } from "@shared/workflow/stopReasons";

/**
 * واجهات الاعتراض وإعادة التقديم
 *   /application/:id/appeal   ثلاث بطاقات 56px في radiogroup، والنص بعداد، والمرفقات «صوّر الآن» و«اختر ملفًا» (≤ 5، 7MB)، ومهلة appeal_window،
 *                             وActionBar بدرج تأكيد ومفتاح منع تكرار لكل محاولة، وتنبيه المدخل بالنيابة، والمهلة المنقضية بلا زر.
 *   /application/:id/resubmit resubmissionContext ثم حقول النسخة السارية و«ما الجديد» ومستند واحد على الأقل، وغير المؤهل رسالة بلا نموذج.
 *   ApplicantApplicationView  «قدّم اعتراضًا» من nextAction، و«أعد التقديم بدليل جديد» من resubmissionContext.eligible، واعتراضاتي بلا هوية المراجع.
 *   /appeals و/appeals/:id    التبويبات والمؤشر والشارات، والقرار الأول وأسبابه وحزمته ثم النتيجة، و«ابدأ المراجعة» ودرج الفصل بالمعاينة والتفويض.
 */
const auth = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }));
const s = vi.hoisted(() => ({
  calls: {} as Record<string, Array<{ input: unknown; options?: { enabled?: boolean } }>>,
  data: {} as Record<string, unknown>,
  errors: {} as Record<string, unknown>,
  mutations: {} as Record<string, (input: unknown) => Promise<unknown>>,
  pages: [] as unknown[],
  hasNextPage: false,
  fetchNextPage: vi.fn(async () => undefined),
}));

vi.mock("@/lib/trpc", () => {
  const query = (name: string) => ({
    useQuery: (input: unknown, options?: { enabled?: boolean }) => {
      (s.calls[name] ??= []).push({ input, options });
      const off = options?.enabled === false;
      return {
        data: off ? undefined : s.data[name],
        isLoading: false,
        error: off ? null : (s.errors[name] ?? null),
        refetch: vi.fn(async () => undefined),
      };
    },
  });
  const mutation = (name: string) => ({
    useMutation: () => ({
      mutateAsync: (input: unknown) => (s.mutations[name] ?? (async () => ({})))(input),
      isPending: false,
      error: null,
      reset: vi.fn(),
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
      applications: {
        details: query("details"),
        resubmissionContext: query("resubmissionContext"),
        resubmit: mutation("resubmit"),
        withdraw: mutation("withdraw"),
        requestResume: mutation("requestResume"),
      },
      workflow: { deadlines: query("deadlines"), available: query("available") },
      notifications: { unreadCount: query("unreadCount") },
      criteria: { publishedForType: query("publishedForType") },
      policyCatalog: { listFields: query("listFields") },
      supportTypes: { list: query("supportTypes") },
      governance: { delegations: { list: query("delegations") } },
      appeals: {
        mine: query("mine"),
        detail: query("appealDetail"),
        file: mutation("file"),
        startReview: mutation("startReview"),
        resolve: mutation("resolve"),
        queue: {
          useInfiniteQuery: (input: unknown, options?: { enabled?: boolean }) => {
            (s.calls.queue ??= []).push({ input, options });
            return {
              data: options?.enabled === false ? undefined : { pages: s.pages },
              isLoading: false,
              error: null,
              refetch: vi.fn(async () => undefined),
              fetchNextPage: s.fetchNextPage,
              hasNextPage: s.hasNextPage,
              isFetchingNextPage: false,
            };
          },
        },
      },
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

import AppealApplication from "@/pages/AppealApplication";
import ResubmitApplication from "@/pages/ResubmitApplication";
import AppealsQueue from "@/pages/AppealsQueue";
import ApplicantApplicationView from "@/pages/ApplicantApplicationView";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY = 24 * 60 * 60 * 1000;
const FUTURE = new Date(Date.now() + 12 * DAY).toISOString();
const PAST = new Date(Date.now() - DAY).toISOString();
const APPLICANT = { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] };
const PROXY = { id: 55, name: "المدخل", role: "applicant", roles: ["proxy_applicant"] };
const AUTHORITY = { id: 9, name: "صاحب الاعتماد", role: "staff", roles: ["approval_authority"] };
const STATEMENT = "سُجّل دخلي الشهري خطأً، والصحيح أقل مما سُجّل كما في كشف الحساب المرفق.";
const lastCall = (name: string) => s.calls[name]?.at(-1);
const enabledCalls = (name: string) =>
  (s.calls[name] ?? []).filter(call => call.options?.enabled !== false);
const png = (name = "proof.png") =>
  new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, { type: "image/png" });
const pdf = (name: string) => new File(["%PDF-1.4 test"], name, { type: "application/pdf" });

const decidedDetail = (overrides: Record<string, unknown> = {}) => ({
  application: {
    id: 31,
    referenceCode: "SUP-2026-000031",
    supportTypeId: 2,
    supportTypeName: "سداد إيجار",
    applicantUserId: 100,
    submittedByUserId: null,
    proxyCapacity: null,
    applicantData: { fullName: "سارة", income: 3000 },
  },
  applicantStatus: {
    code: "decided",
    headlineAr: "صدر القرار في طلبك بعدم الموافقة",
    detailAr: "لمعرفة سبب القرار تواصل مع فريق الدعم",
    nextAction: { kind: "file_appeal", labelAr: "قدّم اعتراضًا", path: "/application/31/appeal" },
    tone: "neutral",
  },
  events: [],
  documents: [],
  completionRequests: [],
  evaluations: [],
  deadlines: [{ id: 8, kind: "appeal_window", dueAt: FUTURE, status: "open" }],
  decisions: [{ id: 5, result: "rejected", decidedAt: "2026-10-05T09:00:00Z" }],
  ...overrides,
});
const openWindow = (dueAt = FUTURE) => ({
  view: "applicant",
  deadlines: [{ id: 8, kind: "appeal_window", dueAt }],
});

/** الجوال 360px: الجذر يمنع التمرير الأفقي، ولا عرض ثابت أوسع من الشاشة، وكل هدف لمس ≥ 44px بصنف صريح. */
function expectMobileContract(container: HTMLElement) {
  const root = container.firstElementChild as HTMLElement;
  // الغلاف الموحد (DashboardLayout) جذره حاوية القائمة، ومنع التمرير الأفقي على منطقة المحتوى داخل main فيه.
  // صفحات المتقدم بـ overflow-x-clip (يقص دون حاوية تمرير فتعمل الترويسة sticky)، والغلاف الموحد بـ hidden.
  expect(
    /overflow-x-(hidden|clip)/.test(root.className) ||
      Boolean(container.querySelector("main .overflow-x-hidden"))
  ).toBe(true);
  for (const element of Array.from(container.querySelectorAll<HTMLElement>("[class]"))) {
    for (const match of Array.from(
      element.className.toString().matchAll(/(?:^|\s)(?:min-)?w-\[(\d+)px\]/g)
    ))
      expect(Number(match[1])).toBeLessThanOrEqual(360);
  }
  const targets = Array.from(
    container.querySelectorAll<HTMLElement>("button, a[href], select, [role='tab']")
  );
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets)
    expect(`${target.textContent ?? ""} ${target.className}`).toMatch(
      /\b(min-h-(11|12|14)|h-(11|12|14))\b/
    );
  for (const radio of Array.from(
    container.querySelectorAll<HTMLInputElement>("input[type='radio']")
  ))
    expect(radio.closest("label")?.className ?? "").toMatch(/\bmin-h-(11|14)\b/);
}

const reset = () => {
  cleanup();
  s.calls = {};
  s.data = {};
  s.errors = {};
  s.mutations = {};
  s.pages = [];
  s.hasNextPage = false;
  s.fetchNextPage.mockClear();
  auth.user = APPLICANT;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
};

describe("اعتراض المتقدم /application/:id/appeal", () => {
  beforeEach(() => {
    reset();
    window.history.pushState({}, "", "/application/31/appeal");
    s.data.details = decidedDetail();
    s.data.deadlines = openWindow();
    s.data.mine = [];
  });
  afterEach(() => cleanup());

  it("ثلاث بطاقات اختيار 56px في radiogroup بتسميات المتقدم وشرح مبسط، والمهلة من workflow.deadlines بأرقام ltr، وعداد النص", () => {
    render(<AppealApplication />);
    const group = screen.getByRole("radiogroup", { name: "ما سبب اعتراضك؟" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map(radio => radio.value)).toEqual([...APPEAL_TYPES]);
    for (const type of APPEAL_TYPES) {
      const radio = within(group).getByRole("radio", {
        name: APPEAL_TYPE_APPLICANT_LABELS_AR[type],
      });
      expect(radio.closest("label")!.className).toContain("min-h-14");
      const hint = document.getElementById(radio.getAttribute("aria-describedby") ?? "");
      expect(hint?.textContent?.length ?? 0).toBeGreaterThan(30);
      expect(hint?.textContent).not.toMatch(/[A-Za-z_]/);
    }
    expect(lastCall("deadlines")?.input).toEqual({ applicationId: 31 });
    const badge = screen.getByTestId("deadline-badge");
    expect(badge.querySelector('[dir="ltr"]')?.textContent).toMatch(/^\d+$/);
    const statement = screen.getByLabelText("اشرح اعتراضك");
    fireEvent.change(statement, { target: { value: "  نص قصير  " } });
    const counter = screen.getByTestId("statement-counter");
    // المكتوب بعد حذف الفراغ الطرفي (كما يفعل الخادم)، ثم الحد الأعلى، ثم الحد الأدنى، كلها أرقام في dir="ltr".
    expect(
      Array.from(counter.querySelectorAll('[dir="ltr"]')).map(node => node.textContent)
    ).toEqual(["7", "4000", "20"]);
    expect(statement.getAttribute("aria-describedby")).toContain(counter.id);
  });

  it("التحقق قبل الإرسال: الخطأ بجوار الحقل بـ aria-describedby والتركيز ينتقل إلى أول خطأ، ولا يُرسل شيء", () => {
    s.mutations.file = vi.fn(async () => ({ appealId: 1 }));
    render(<AppealApplication />);
    const submit = screen.getByRole("button", { name: "قدّم الاعتراض" });
    expect(submit.className).toContain("min-h-11");
    fireEvent.click(submit);
    const typeError = screen.getByText("اختر سبب الاعتراض.");
    const group = screen.getByRole("radiogroup", { name: "ما سبب اعتراضك؟" });
    expect(group.getAttribute("aria-describedby")).toContain(typeError.id);
    expect(document.activeElement).toBe(
      within(group).getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.data_correction })
    );
    const statement = screen.getByLabelText("اشرح اعتراضك");
    expect(statement.getAttribute("aria-invalid")).toBe("true");
    const statementError = screen.getByText(/اكتب سبب اعتراضك في 20 حرفًا على الأقل/);
    expect(statement.getAttribute("aria-describedby")).toContain(statementError.id);
    fireEvent.click(
      within(group).getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.rule_application })
    );
    fireEvent.click(submit);
    expect(screen.queryByText("اختر سبب الاعتراض.")).toBeNull();
    expect(document.activeElement).toBe(statement);
    expect(s.mutations.file).not.toHaveBeenCalled();
  });

  it("الضغط والنموذج ناقص يمرّر حاوية أول خطأ إلى وسط الشاشة قبل التركيز، ورسالة النوع فوق البطاقات، وملخص ما ينقص في الشريط", () => {
    const scrolled: Array<{ element: Element; options: unknown }> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      scrolled.push({ element: this, options });
    } as typeof Element.prototype.scrollIntoView;
    try {
      render(<AppealApplication />);
      const status = screen.getByTestId("action-bar-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "قدّم الاعتراض" }));
      const group = screen.getByRole("radiogroup", { name: "ما سبب اعتراضك؟" });
      const typeError = screen.getByText("اختر سبب الاعتراض.");
      // الرسالة قبل البطاقات في ترتيب الصفحة (تحت العنوان)، لا بعد البطاقة الثالثة.
      expect(
        typeError.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      const typeSection = group.closest("[data-reveal]") as HTMLElement;
      expect(typeSection.className).toContain("scroll-mb-40");
      expect(scrolled).toEqual([{ element: typeSection, options: { block: "center" } }]);
      expect(document.activeElement).toBe(within(group).getAllByRole("radio")[0]);
      expect(status.textContent).toBe("ينقص: سبب الاعتراض، ونص الاعتراض");
      fireEvent.click(
        within(group).getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.data_correction })
      );
      fireEvent.click(screen.getByRole("button", { name: "قدّم الاعتراض" }));
      const statement = screen.getByLabelText("اشرح اعتراضك");
      expect(scrolled.at(-1)).toEqual({
        element: statement.closest("[data-reveal]"),
        options: { block: "center" },
      });
      expect(statement.className).toContain("scroll-mb-40");
      expect(document.activeElement).toBe(statement);
      expect(status.textContent).toBe("ينقص: نص الاعتراض");
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("الترويسة الموحدة ثم نوع الاعتراض أولًا فالنص فالمرفقات، والقرار والمهلة في صف ملخص مطوي، ومسافة للشريط وتلميح بما بقي", () => {
    render(<AppealApplication />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    expect(screen.getByTestId("header-back").getAttribute("href")).toBe("/application/31");
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
    const group = screen.getByRole("radiogroup", { name: "ما سبب اعتراضك؟" });
    const statement = screen.getByLabelText("اشرح اعتراضك");
    const attachments = screen.getByRole("heading", { name: /مرفقات تدعم اعتراضك/ });
    expect(
      group.compareDocumentPosition(statement) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      statement.compareDocumentPosition(attachments) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const summary = screen.getByTestId("appeal-decision-summary");
    expect(summary.tagName).toBe("DETAILS");
    expect((summary as HTMLDetailsElement).open).toBe(false);
    expect(summary.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("deadline-badge")).toBeTruthy();
    expect(document.body.textContent).toContain("ولا تدخل ملف طلبك إلا إن قُبل الاعتراض");
    expect(document.body.textContent).toContain("بلغتك ومن دون أرقام سرية");
    expect(summary.querySelector("summary")!.textContent).toContain("التفاصيل");
    expect(summary.querySelector("summary svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("action-bar").textContent).toContain("بقي 2 قبل الإرسال");
    fireEvent.click(
      within(group).getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.data_correction })
    );
    expect(screen.getByTestId("action-bar").textContent).toContain("بقي 1 قبل الإرسال");
    fireEvent.change(statement, { target: { value: STATEMENT } });
    expect(screen.getByTestId("action-bar").textContent).toContain("راجع اختيارك");
  });

  it("«القرار الذي تعترض عليه» يعرض السبب المعدّ للمتقدم، والسبب بحروف لاتينية لا يُعرض", () => {
    s.data.details = decidedDetail({
      decisions: [
        {
          id: 5,
          result: "rejected",
          decidedAt: "2026-10-05T09:00:00Z",
          applicantReasonAr: "صوتت اللجنة بعدم الموافقة لأن الدخل أعلى من حد البرنامج.",
        },
      ],
    });
    render(<AppealApplication />);
    expect(screen.getByTestId("appeal-decision-reason").textContent).toBe(
      "السبب: صوتت اللجنة بعدم الموافقة لأن الدخل أعلى من حد البرنامج."
    );
    cleanup();
    s.data.details = decidedDetail({
      decisions: [
        {
          id: 5,
          result: "rejected",
          decidedAt: "2026-10-05T09:00:00Z",
          applicantReasonAr: "result=rejected",
        },
      ],
    });
    render(<AppealApplication />);
    expect(screen.queryByTestId("appeal-decision-reason")).toBeNull();
    expect(document.body.textContent).not.toContain("result=rejected");
  });

  it("المرفقات كشاشة الاستكمال: «صوّر الآن» بـ capture و«اختر ملفًا» بلا capture، وحد 7MB، وخمسة مرفقات على الأكثر", async () => {
    render(<AppealApplication />);
    const camera = screen.getByTestId("appeal-camera-input");
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(camera.getAttribute("accept")).toBe("image/*");
    const picker = screen.getByTestId("appeal-file-input");
    expect(picker.getAttribute("accept")).toBe("image/*,application/pdf");
    expect(picker.hasAttribute("capture")).toBe(false);
    for (const name of ["صوّر الآن", "اختر ملفًا"])
      expect(screen.getByRole("button", { name }).className).toContain("min-h-11");
    const big = pdf("كبير.pdf");
    Object.defineProperty(big, "size", { value: 7 * 1024 * 1024 + 1 });
    fireEvent.change(picker, { target: { files: [big] } });
    expect(await screen.findByText(/حجم الملف يتجاوز 7 ميغابايت/)).toBeTruthy();
    expect(screen.queryAllByTestId("attachment-item")).toHaveLength(0);
    fireEvent.change(picker, {
      target: {
        files: Array.from({ length: MAX_APPEAL_DOCUMENTS + 1 }, (_, index) =>
          pdf(`مستند-${index}.pdf`)
        ),
      },
    });
    expect(
      await screen.findByText(
        `الحد الأعلى لمرفقات الاعتراض ${MAX_APPEAL_DOCUMENTS} مرفقات. أزل مرفقًا قبل إضافة آخر.`
      )
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByTestId("attachment-item")).toHaveLength(MAX_APPEAL_DOCUMENTS)
    );
    const remove = screen.getAllByRole("button", { name: /^أزل / })[0];
    expect(remove.className).toContain("min-h-11");
    fireEvent.click(remove);
    expect(screen.getAllByTestId("attachment-item")).toHaveLength(MAX_APPEAL_DOCUMENTS - 1);
  });

  it("الإرسال بدرج تأكيد ومفتاح منع تكرار ثابت عند إعادة المحاولة، ثم حالة النجاح بحالة الاعتراض «مستلم»", async () => {
    const file = vi
      .fn()
      .mockRejectedValueOnce(new Error("تعذر الاتصال بالخادم."))
      .mockResolvedValueOnce({ appealId: 70, axes: {} });
    s.mutations.file = file;
    render(<AppealApplication />);
    fireEvent.click(
      screen.getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.data_correction })
    );
    fireEvent.change(screen.getByLabelText("اشرح اعتراضك"), { target: { value: STATEMENT } });
    fireEvent.change(screen.getByLabelText("نوع المستند"), { target: { value: "bank_statement" } });
    fireEvent.change(screen.getByTestId("appeal-camera-input"), { target: { files: [png()] } });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "قدّم الاعتراض" }));
    const confirm = await screen.findByRole("button", { name: "أرسل الاعتراض" });
    expect(screen.getByText("تأكيد تقديم الاعتراض")).toBeTruthy();
    fireEvent.click(confirm);
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("تعذر الاتصال بالخادم.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "أرسل الاعتراض" }));
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
    const [first, second] = file.mock.calls.map(call => call[0]);
    expect(first).toEqual({
      applicationId: 31,
      type: "data_correction",
      statement: STATEMENT,
      documents: [
        {
          documentType: "bank_statement",
          filename: "proof.png",
          mimeType: "image/png",
          base64: expect.stringMatching(/^data:image\/png;base64,/),
        },
      ],
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    const done = await screen.findByRole("status", { name: "استلمنا اعتراضك" });
    expect(done.textContent).toContain(`حالة الاعتراض: ${APPEAL_STATUS_LABELS_AR.received}`);
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("رفض الخادم برمز توقف يعرض رسالة المتقدم الآمنة، ومحاولة بمدخل مختلف تأخذ مفتاحًا جديدًا", async () => {
    const file = vi.fn().mockRejectedValue(
      Object.assign(new Error("انتهت مهلة تقديم الاعتراض"), {
        data: { workflow: { stops: ["appeal_window_closed"] } },
      })
    );
    s.mutations.file = file;
    render(<AppealApplication />);
    fireEvent.click(
      screen.getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.exception_request })
    );
    fireEvent.change(screen.getByLabelText("اشرح اعتراضك"), { target: { value: STATEMENT } });
    fireEvent.click(screen.getByRole("button", { name: "قدّم الاعتراض" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الاعتراض" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("stop-reasons")[0].textContent).toContain(
        STOP_REASONS.appeal_window_closed.applicantMessageAr
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "رجوع للتعديل" }));
    // أُغلق الدرج: لا درج مفتوح، سواء أزالته المكتبة من الصفحة أو أبقته بحالة closed إلى نهاية الحركة.
    await waitFor(() =>
      expect(document.querySelector("[role='dialog'][data-state='open']")).toBeNull()
    );
    fireEvent.change(screen.getByLabelText("اشرح اعتراضك"), {
      target: { value: `${STATEMENT} وأطلب النظر في ظرفي.` },
    });
    // منطقة role=status في الشريط تبقى مقروءة تحت الدرج، فيُخفي aria-hidden الزر نفسه لا الشريط كله؛ فيُبلغ الزر بنصه.
    fireEvent.click(within(screen.getByTestId("action-bar")).getByText("قدّم الاعتراض"));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الاعتراض" }));
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
    expect(file.mock.calls[1][0].idempotencyKey).not.toBe(file.mock.calls[0][0].idempotencyKey);
    expect(file.mock.calls[0][0]).not.toHaveProperty("documents");
  });

  it("المدخل بالنيابة يرى تنبيهًا ثابتًا بأن المستفيد يُشعَر، في الصفحة وفي درج التأكيد", async () => {
    auth.user = PROXY;
    s.data.details = decidedDetail({
      application: {
        ...decidedDetail().application,
        applicantUserId: 100,
        submittedByUserId: 55,
        proxyCapacity: "relative",
      },
    });
    render(<AppealApplication />);
    expect(screen.getByTestId("proxy-appeal-notice").textContent).toContain("سيصل المستفيدَ إشعار");
    fireEvent.click(
      screen.getByRole("radio", { name: APPEAL_TYPE_APPLICANT_LABELS_AR.rule_application })
    );
    fireEvent.change(screen.getByLabelText("اشرح اعتراضك"), { target: { value: STATEMENT } });
    fireEvent.click(screen.getByRole("button", { name: "قدّم الاعتراض" }));
    await screen.findByRole("button", { name: "أرسل الاعتراض" });
    expect(screen.getAllByText(/سيصل المستفيدَ إشعار/).length).toBeGreaterThanOrEqual(2);
  });

  it("المهلة المنقضية (أو الغائبة): رسالة appeal_window_closed بلا نموذج ولا زر", () => {
    for (const deadlines of [openWindow(PAST), { view: "applicant", deadlines: [] }]) {
      s.data.deadlines = deadlines;
      render(<AppealApplication />);
      expect(screen.getByRole("alert").textContent).toContain(
        STOP_REASONS.appeal_window_closed.applicantMessageAr
      );
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(screen.queryByTestId("action-bar")).toBeNull();
      expect(screen.queryByRole("button", { name: "قدّم الاعتراض" })).toBeNull();
      cleanup();
    }
  });

  it("اعتراض مفتوح على الطلب: حالته من appeals.mine بلا هوية المراجع ولا الفصل الداخلي، ولا نموذج", () => {
    s.data.mine = [
      {
        appealId: 3,
        applicationId: 31,
        referenceCode: "مرجع طلب مسجل",
        supportTypeName: "سداد إيجار",
        type: "data_correction",
        status: "under_review",
        filedAt: "2026-10-06T09:00:00Z",
        filedOnBehalf: false,
        resolvedAt: null,
        outcome: null,
        applicantReasonAr: null,
        reviewerUserId: 9,
        reviewerName: "المراجع خالد",
        resolution: "فصل داخلي سري",
      },
      {
        appealId: 4,
        applicationId: 99,
        referenceCode: "مرجع طلب مسجل",
        supportTypeName: "نفقة",
        type: "rule_application",
        status: "received",
        filedAt: "2026-10-06T09:00:00Z",
        filedOnBehalf: false,
        resolvedAt: null,
        outcome: null,
        applicantReasonAr: null,
      },
    ];
    render(<AppealApplication />);
    const status = screen.getByRole("status", {
      name: STOP_REASONS.appeal_open.applicantMessageAr,
    });
    expect(status.textContent).toContain(APPEAL_STATUS_LABELS_AR.under_review);
    expect(status.textContent).toContain(APPEAL_TYPE_APPLICANT_LABELS_AR.data_correction);
    expect(document.body.textContent).not.toContain("المراجع خالد");
    expect(document.body.textContent).not.toContain("فصل داخلي سري");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("من لا يحمل appeal.file لا يرى النموذج ولا تُطلب بياناته", () => {
    auth.user = AUTHORITY;
    render(<AppealApplication />);
    expect(screen.getByRole("alert").textContent).toContain(
      "لصاحب الطلب أو لمن أدخله بالنيابة عنه"
    );
    expect(enabledCalls("details")).toHaveLength(0);
    expect(enabledCalls("deadlines")).toHaveLength(0);
  });
});

const eligibleContext = {
  eligible: true,
  stop: null,
  messageAr: null,
  previous: {
    applicationId: 31,
    referenceCode: "مرجع طلب مسجل",
    supportTypeId: 2,
    supportTypeName: "سداد إيجار",
    decisionResult: "rejected",
    decidedAt: "2026-10-05T09:00:00Z",
  },
};
const publishedVersion = {
  supportType: { id: 2, name: "سداد إيجار" },
  policy: { id: 4 },
  version: {
    id: 12,
    versionNumber: 3,
    intakeSuspended: false,
    fieldSchema: {
      fields: [
        { id: "fullName", label: "الاسم", required: true },
        { id: "income", label: "الدخل الشهري", kind: "numeric_band", required: true },
        { id: "housing", label: "السكن", kind: "select" },
      ],
      requiredDocuments: ["identity"],
    },
    ruleSchema: {
      factors: [
        { fieldId: "income", kind: "numeric_band" },
        {
          fieldId: "housing",
          kind: "select",
          bands: [
            { label: "إيجار", equals: "rent" },
            { label: "أخرى (حدد)", equals: "other" },
          ],
        },
      ],
    },
  },
};

describe("إعادة التقديم بدليل جديد /application/:id/resubmit (entitlement-duration)", () => {
  beforeEach(() => {
    reset();
    window.history.pushState({}, "", "/application/31/resubmit");
    s.data.details = decidedDetail();
    s.data.publishedForType = publishedVersion;
  });
  afterEach(() => cleanup());

  it("غير المؤهل: الرسالة العربية من resubmissionContext ورمز التوقف، بلا نموذج ولا ActionBar ولا قراءة للنسخة", () => {
    s.data.resubmissionContext = {
      ...eligibleContext,
      eligible: false,
      stop: "resubmission_not_allowed",
      messageAr: "أُعيد تقديم هذا الطلب من قبل، فلا يُعاد تقديمه مرة ثانية.",
    };
    render(<ResubmitApplication />);
    expect(lastCall("resubmissionContext")?.input).toEqual({ applicationId: 31 });
    expect(document.body.textContent).toContain("أُعيد تقديم هذا الطلب من قبل");
    expect(screen.getByTestId("stop-reasons").textContent).toContain(
      STOP_REASONS.resubmission_not_allowed.applicantMessageAr
    );
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.queryByLabelText("ما الجديد منذ القرار السابق؟")).toBeNull();
    expect(enabledCalls("publishedForType")).toHaveLength(0);
  });

  it("C-Resubmit: ترويسة المتقدم الموحدة، والطلب السابق مطوي بسطر ملخص بعد الحقول لا قبلها", () => {
    s.data.resubmissionContext = eligibleContext;
    render(<ResubmitApplication />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    expect(screen.getByTestId("header-back").getAttribute("href")).toBe("/application/31");
    const previous = screen.getByTestId("resubmit-previous") as HTMLDetailsElement;
    expect(previous.tagName).toBe("DETAILS");
    expect(previous.open).toBe(false);
    expect(previous.querySelector("summary")?.textContent).toContain("الطلب السابق");
    expect(previous.querySelector("summary")?.textContent).toContain("سداد إيجار");
    expect(previous.textContent).toContain("نتيجة القرار");
    const fieldsSection = document.querySelector("[aria-labelledby=resubmit-fields-heading]")!;
    expect(
      fieldsSection.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("C-Resubmit: غير المؤهل يرى السبب والخطوة التالية (رابط طلباتي) وزر العودة، بلا ActionBar", () => {
    s.data.resubmissionContext = {
      ...eligibleContext,
      eligible: false,
      stop: "resubmission_not_allowed",
      messageAr: "أُعيد تقديم هذا الطلب من قبل، فلا يُعاد تقديمه مرة ثانية.",
    };
    render(<ResubmitApplication />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    const next = screen.getByTestId("resubmit-next-step");
    expect(next.textContent).toContain("الخطوة التالية");
    expect(next.querySelector("a[href='/my-applications']")).toBeTruthy();
    expect(screen.getByRole("link", { name: "العودة إلى الطلب" }).getAttribute("href")).toBe(
      "/application/31"
    );
    expect(screen.queryByTestId("action-bar")).toBeNull();
  });

  it("نص income-government-support المساعد تحت حقل الدخل في إعادة التقديم: GOVERNMENT_SUPPORT_HELP_AR مربوط بـ aria-describedby مع معرّف الخطأ، ولا نص لحقل بلا helpAr", () => {
    s.data.resubmissionContext = eligibleContext;
    const factors = [
      { fieldId: "income", kind: "numeric_band", helpAr: GOVERNMENT_SUPPORT_HELP_AR },
      publishedVersion.version.ruleSchema.factors[1],
    ];
    s.data.publishedForType = {
      ...publishedVersion,
      version: { ...publishedVersion.version, ruleSchema: { factors } },
    };
    render(<ResubmitApplication />);
    const income = screen.getByLabelText("الدخل الشهري *");
    const ids = (income.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    const help = ids
      .map(id => document.getElementById(id))
      .find(element => element?.textContent === GOVERNMENT_SUPPORT_HELP_AR);
    expect(help?.tagName).toBe("P");
    expect(help?.hidden).toBe(false);
    expect(screen.getByLabelText("السكن").hasAttribute("aria-describedby")).toBe(false);
    // الخطأ يُضاف إلى النص المساعد ولا يحل محله.
    fireEvent.change(income, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    const after = (
      screen.getByLabelText("الدخل الشهري *").getAttribute("aria-describedby") ?? ""
    ).split(" ");
    expect(after).toContain(help!.id);
    expect(after.some(id => document.getElementById(id)?.getAttribute("role") === "alert")).toBe(
      true
    );
  });

  it("المؤهل: حقول النسخة السارية معبأة من الطلب السابق، و«أخرى (حدد)» تطلب نصًا، والتحقق يركّز أول خطأ، ثم الإرسال بمستند جديد", async () => {
    s.data.resubmissionContext = eligibleContext;
    const resubmit = vi.fn(async (_input: unknown) => ({
      applicationId: 44,
      referenceCode: "SUP-44",
      previousApplicationId: 31,
    }));
    s.mutations.resubmit = resubmit;
    render(<ResubmitApplication />);
    expect(lastCall("publishedForType")).toMatchObject({ input: { supportTypeId: 2 } });
    expect((screen.getByLabelText("الاسم *") as HTMLInputElement).value).toBe("سارة");
    expect((screen.getByLabelText("الدخل الشهري *") as HTMLInputElement).value).toBe("3000");
    fireEvent.change(screen.getByLabelText("السكن"), { target: { value: "other" } });
    const otherText = screen.getByLabelText("حدّد: السكن");
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    expect(document.activeElement).toBe(otherText);
    expect(otherText.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(otherText, { target: { value: "سكن مع الأقارب" } });
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    const statement = screen.getByLabelText("ما الجديد منذ القرار السابق؟");
    expect(document.activeElement).toBe(statement);
    expect(screen.getByText(STOP_REASONS.new_evidence_required.applicantMessageAr)).toBeTruthy();
    fireEvent.change(statement, {
      target: { value: "انخفض دخلي بعد انتهاء عقد عملي، وأرفقت إشعار انتهاء العقد." },
    });
    fireEvent.change(screen.getByLabelText("نوع المستند"), { target: { value: "identity" } });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("هوية.pdf")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الطلب الجديد" }));
    await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(1));
    expect(resubmit.mock.calls[0][0]).toEqual({
      previousApplicationId: 31,
      resubmissionStatement: "انخفض دخلي بعد انتهاء عقد عملي، وأرفقت إشعار انتهاء العقد.",
      applicantData: {
        fullName: "سارة",
        income: 3000,
        housing: "other",
        housingOtherText: "سكن مع الأقارب",
      },
      documents: [
        {
          documentType: "identity",
          filename: "هوية.pdf",
          mimeType: "application/pdf",
          base64: expect.stringMatching(/^data:application\/pdf;base64,/),
        },
      ],
      idempotencyKey: expect.stringMatching(UUID),
    });
    const link = await screen.findByRole("link", { name: "متابعة الطلب الجديد" });
    expect(link.getAttribute("href")).toBe("/application/44");
  });

  it("إعادة التقديم ناقصة: الحقل الأول يُمرَّر إلى وسط الشاشة قبل التركيز، وكل حاوية بهامش الشريط، وملخص ما ينقص في الشريط", () => {
    s.data.resubmissionContext = eligibleContext;
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    } as typeof Element.prototype.scrollIntoView;
    try {
      render(<ResubmitApplication />);
      fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
      const statement = screen.getByLabelText("ما الجديد منذ القرار السابق؟");
      expect(scrolled).toEqual([statement.closest("[data-reveal]")]);
      expect(document.activeElement).toBe(statement);
      for (const container of Array.from(document.querySelectorAll("[data-reveal]")))
        expect(container.className).toContain("scroll-mb-40");
      expect(screen.getByTestId("action-bar-status").textContent).toBe(
        "ينقص: ما الجديد، والمستندات"
      );
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("المدخل بالنيابة: تنبيه إشعار المستفيد، ومستند إثبات الصفة مطلوب كما يشترطه الخادم (proxySubmissionIssue)", async () => {
    auth.user = PROXY;
    s.data.details = decidedDetail({
      application: {
        ...decidedDetail().application,
        applicantUserId: 100,
        submittedByUserId: 55,
        proxyCapacity: "relative",
      },
    });
    s.data.resubmissionContext = eligibleContext;
    render(<ResubmitApplication />);
    expect(screen.getByTestId("proxy-resubmit-notice").textContent).toContain(
      "سيصل المستفيدَ إشعار"
    );
    const types = Array.from(
      (screen.getByLabelText("نوع المستند") as HTMLSelectElement).options
    ).map(option => option.value);
    expect(types).toContain("proxy_authorization");
    fireEvent.change(screen.getByLabelText("ما الجديد منذ القرار السابق؟"), {
      target: { value: "تغيّر عدد أفراد الأسرة بعد ولادة طفل جديد." },
    });
    fireEvent.change(screen.getByLabelText("نوع المستند"), { target: { value: "identity" } });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("هوية.pdf")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    expect(screen.getByText(/أرفق «مستند إثبات الصفة»/).textContent).toContain("لا تُقبل بدونه");
  });

  it("خيارات القاموس في النسخة (options): قائمة بلا عامل، والخيارات المعلنة تتقدم على الشرائح، و«أخرى» بـ isOther تطلب نصها في otherTextKey", async () => {
    s.data.resubmissionContext = eligibleContext;
    s.data.details = decidedDetail({
      application: {
        ...decidedDetail().application,
        applicantData: {
          fullName: "سارة",
          tenure: "rent_paid",
          housing: "family",
          housingOtherText: "نص قديم",
        },
      },
    });
    s.data.publishedForType = {
      ...publishedVersion,
      version: {
        ...publishedVersion.version,
        fieldSchema: {
          requiredDocuments: [],
          fields: [
            { id: "fullName", label: "الاسم", required: true },
            {
              id: "housing",
              label: "السكن",
              kind: "select",
              required: true,
              options: [
                { id: "rent", labelAr: "إيجار" },
                { id: "x_more", labelAr: "غير ذلك (اذكره)", isOther: true },
              ],
            },
            {
              id: "tenure",
              label: "الحيازة",
              kind: "select",
              options: [
                { id: "own", labelAr: "ملك" },
                { id: "rent_paid", labelAr: "مستأجر" },
              ],
            },
          ],
        },
        ruleSchema: {
          factors: [
            {
              fieldId: "tenure",
              kind: "select",
              bands: [{ label: "شريحة قديمة", equals: "legacy" }],
            },
          ],
        },
      },
    };
    const resubmit = vi.fn(async (_input: unknown) => ({ applicationId: 45 }));
    s.mutations.resubmit = resubmit;
    render(<ResubmitApplication />);
    // حقل اختيار بخيارات معلنة ولا عامل له: قائمة بخيارات القاموس، لا حقل نص حر. والقيمة السابقة خارج الخيارات لا تُعرض ولا تُرسل.
    const housing = screen.getByLabelText("السكن *") as HTMLSelectElement;
    expect(housing.tagName).toBe("SELECT");
    expect(Array.from(housing.options).map(option => option.textContent)).toEqual([
      "اختر الإجابة",
      "إيجار",
      "غير ذلك (اذكره)",
    ]);
    expect(housing.value).toBe("");
    // مع عامل له شرائح: الخيارات المعلنة هي المصدر، فتطابق القيمة السابقة (معرّف خيار) ولا تظهر الشريحة.
    const tenure = screen.getByLabelText("الحيازة") as HTMLSelectElement;
    expect(Array.from(tenure.options).map(option => option.value)).toEqual([
      "",
      "own",
      "rent_paid",
    ]);
    expect(tenure.value).toBe("rent_paid");
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    expect(document.activeElement).toBe(housing);
    expect(housing.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(housing, { target: { value: "x_more" } });
    const otherText = screen.getByLabelText("حدّد: السكن") as HTMLInputElement;
    expect(otherText.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    expect(document.activeElement).toBe(otherText);
    expect(otherText.getAttribute("aria-invalid")).toBe("true");
    expect(otherText.getAttribute("aria-describedby")).toContain(
      "resubmit-field-housingOtherText-error"
    );
    fireEvent.change(otherText, { target: { value: "  سكن مع الأقارب  " } });
    fireEvent.change(screen.getByLabelText("ما الجديد منذ القرار السابق؟"), {
      target: { value: "انخفض دخلي بعد انتهاء عقد عملي، وأرفقت إشعار انتهاء العقد." },
    });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("إشعار.pdf")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الطلب الجديد" }));
    await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(1));
    expect((resubmit.mock.calls[0][0] as { applicantData: unknown }).applicantData).toEqual({
      fullName: "سارة",
      tenure: "rent_paid",
      housing: "x_more",
      housingOtherText: "سكن مع الأقارب",
    });
  });

  it("العدول عن «أخرى» يحذف نصها من الإرسال، ونص «أخرى» القديم لا يُرسل مع خيار عادي", async () => {
    s.data.resubmissionContext = eligibleContext;
    s.data.details = decidedDetail({
      application: {
        ...decidedDetail().application,
        applicantData: { fullName: "سارة", housing: "x_more", housingOtherText: "سكن مع الأقارب" },
      },
    });
    s.data.publishedForType = {
      ...publishedVersion,
      version: {
        ...publishedVersion.version,
        fieldSchema: {
          requiredDocuments: [],
          fields: [
            { id: "fullName", label: "الاسم", required: true },
            {
              id: "housing",
              label: "السكن",
              options: [
                { id: "rent", labelAr: "إيجار" },
                { id: "x_more", labelAr: "غير ذلك (اذكره)", isOther: true },
              ],
            },
          ],
        },
        ruleSchema: { factors: [] },
      },
    };
    const resubmit = vi.fn(async (_input: unknown) => ({ applicationId: 46 }));
    s.mutations.resubmit = resubmit;
    render(<ResubmitApplication />);
    expect((screen.getByLabelText("حدّد: السكن") as HTMLInputElement).value).toBe("سكن مع الأقارب");
    fireEvent.change(screen.getByLabelText("السكن"), { target: { value: "rent" } });
    expect(screen.queryByLabelText("حدّد: السكن")).toBeNull();
    fireEvent.change(screen.getByLabelText("ما الجديد منذ القرار السابق؟"), {
      target: { value: "انخفض دخلي بعد انتهاء عقد عملي، وأرفقت إشعار انتهاء العقد." },
    });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("إشعار.pdf")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الطلب الجديد" }));
    await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(1));
    expect((resubmit.mock.calls[0][0] as { applicantData: unknown }).applicantData).toEqual({
      fullName: "سارة",
      housing: "rent",
    });
  });

  it("المستند المطلوب في النسخة ناقص: خطأ يسمّيه، ورفض الخادم بـ new_evidence_required يعرض رسالة المتقدم", async () => {
    s.data.resubmissionContext = eligibleContext;
    s.mutations.resubmit = vi.fn().mockRejectedValue(
      Object.assign(new Error("أرفق مستندًا جديدًا"), {
        data: { workflow: { stops: ["new_evidence_required"] } },
      })
    );
    render(<ResubmitApplication />);
    fireEvent.change(screen.getByLabelText("ما الجديد منذ القرار السابق؟"), {
      target: { value: "تغيّر عدد أفراد الأسرة بعد ولادة طفل جديد." },
    });
    fireEvent.change(screen.getByLabelText("نوع المستند"), { target: { value: "other" } });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("شهادة ميلاد.pdf")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("attachment-item").textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    expect(screen.getByText(/ينقص مستند يشترطه المعيار: «الهوية»/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("نوع المستند"), { target: { value: "identity" } });
    fireEvent.change(screen.getByTestId("resubmit-file-input"), {
      target: { files: [pdf("هوية.pdf")] },
    });
    await waitFor(() => expect(screen.getAllByTestId("attachment-item")).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getAllByTestId("attachment-item")[1].textContent).toContain("جاهز")
    );
    fireEvent.click(screen.getByRole("button", { name: "أعد التقديم" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الطلب الجديد" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("stop-reasons")[0].textContent).toContain(
        STOP_REASONS.new_evidence_required.applicantMessageAr
      )
    );
  });
});

describe("صفحة الطلب للمتقدم: الإجراء التالي للاعتراض وإعادة التقديم (ApplicantApplicationView)", () => {
  beforeEach(() => {
    reset();
    window.history.pushState({}, "", "/application/31");
    s.data.details = decidedDetail();
    s.data.mine = [];
  });
  afterEach(() => cleanup());

  it("«قدّم اعتراضًا» من applicantStatus.nextAction (file_appeal) مرة واحدة، بمهلة appeal_window", () => {
    render(<ApplicantApplicationView />);
    const section = screen.getByTestId("appeal-next-action");
    const links = screen.getAllByRole("link", { name: "قدّم اعتراضًا" });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/application/31/appeal");
    expect(links[0].className).toContain("min-h-11");
    expect(within(section).getByTestId("deadline-badge")).toBeTruthy();
    cleanup();
    s.data.details = decidedDetail({
      applicantStatus: {
        code: "decided",
        headlineAr: "صدر القرار في طلبك بعدم الموافقة",
        tone: "neutral",
      },
      deadlines: [],
    });
    render(<ApplicantApplicationView />);
    expect(screen.queryByTestId("appeal-next-action")).toBeNull();
    expect(screen.queryByRole("link", { name: "قدّم اعتراضًا" })).toBeNull();
  });

  it("من وُوفق على طلبه يجد رابط الاعتراض في قسم القرار ما دامت المهلة مفتوحة، بموعدها وأثر قبوله، وليس إجراءً تاليًا", () => {
    for (const code of ["approved_amount_in_approval", "approved_awaiting_disbursement"]) {
      const approved = (deadlines: unknown[]) =>
        decidedDetail({
          applicantStatus: { code, headlineAr: "وافقت اللجنة على طلبك", tone: "success" },
          decisions: [{ id: 5, result: "approved", decidedAt: "2026-10-05T09:00:00Z" }],
          deadlines,
        });
      s.data.details = approved([{ id: 8, kind: "appeal_window", dueAt: FUTURE, status: "open" }]);
      render(<ApplicantApplicationView />);
      const block = within(screen.getByTestId("applicant-decision")).getByTestId("approval-appeal");
      expect(block.textContent).toContain("إن رأيت في القرار خطأً فلك أن تعترض عليه حتى");
      expect(block.textContent).toContain("أُلغيت الموافقة وأُعيدت دراسة القرار كله");
      const links = screen.getAllByRole("link", { name: "قدّم اعتراضًا" });
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute("href")).toBe("/application/31/appeal");
      expect(links[0].className).toContain("min-h-11");
      expect(links[0].className).not.toContain("bg-brand-900");
      expect(screen.queryByTestId("appeal-next-action")).toBeNull();
      cleanup();
      for (const deadlines of [[], [{ id: 8, kind: "appeal_window", dueAt: PAST }]]) {
        s.data.details = approved(deadlines);
        render(<ApplicantApplicationView />);
        expect(screen.queryByTestId("approval-appeal")).toBeNull();
        expect(screen.queryByRole("link", { name: "قدّم اعتراضًا" })).toBeNull();
        cleanup();
      }
    }
  });

  it("«نتيجة القرار» تعرض السبب المعدّ للمتقدم من القرار نفسه", () => {
    s.data.details = decidedDetail({
      decisions: [
        {
          id: 5,
          result: "rejected",
          decidedAt: "2026-10-05T09:00:00Z",
          applicantReasonAr: "صوتت اللجنة بعدم الموافقة لأن الدخل أعلى من حد البرنامج.",
        },
      ],
    });
    render(<ApplicantApplicationView />);
    expect(
      within(screen.getByTestId("applicant-decision")).getByTestId("decision-reason").textContent
    ).toBe("السبب: صوتت اللجنة بعدم الموافقة لأن الدخل أعلى من حد البرنامج.");
  });

  it("«أعد التقديم بدليل جديد» حين resubmissionContext.eligible وحده", () => {
    s.data.resubmissionContext = eligibleContext;
    render(<ApplicantApplicationView />);
    expect(lastCall("resubmissionContext")?.input).toEqual({ applicationId: 31 });
    const link = screen.getByRole("link", { name: "أعد التقديم بدليل جديد" });
    expect(link.getAttribute("href")).toBe("/application/31/resubmit");
    expect(link.className).toContain("min-h-11");
    cleanup();
    s.data.resubmissionContext = {
      ...eligibleContext,
      eligible: false,
      stop: "appeal_open",
      messageAr: "اعتراضك قيد المراجعة.",
    };
    render(<ApplicantApplicationView />);
    expect(screen.queryByRole("link", { name: "أعد التقديم بدليل جديد" })).toBeNull();
    cleanup();
    s.calls = {};
    s.data.details = decidedDetail({
      applicantStatus: { code: "under_review", headlineAr: "نراجع بيانات طلبك", tone: "info" },
      decisions: [],
      deadlines: [],
    });
    s.data.resubmissionContext = eligibleContext;
    render(<ApplicantApplicationView />);
    expect(enabledCalls("resubmissionContext")).toHaveLength(0);
  });

  it("اعتراضاتي على هذا الطلب من appeals.mine: النوع والحالة وسبب الفصل المعاين، بلا هوية المراجع ولا الفصل الداخلي", () => {
    s.data.details = decidedDetail({
      applicantStatus: {
        code: "decided",
        headlineAr: "صدر القرار في طلبك بعدم الموافقة",
        tone: "neutral",
      },
      deadlines: [],
    });
    s.data.mine = [
      {
        appealId: 3,
        applicationId: 31,
        referenceCode: "مرجع طلب مسجل",
        supportTypeName: "سداد إيجار",
        type: "rule_application",
        status: "rejected",
        filedAt: "2026-10-06T09:00:00Z",
        filedOnBehalf: true,
        resolvedAt: "2026-10-08T09:00:00Z",
        outcome: "rejected",
        applicantReasonAr: "طُبّق شرط الدخل على البيانات المثبتة كما هي في المستندات.",
        reviewerUserId: 9,
        reviewerName: "المراجع خالد",
        resolution: "فصل داخلي سري",
      },
      {
        appealId: 4,
        applicationId: 99,
        referenceCode: "مرجع طلب مسجل",
        supportTypeName: "نفقة",
        type: "data_correction",
        status: "received",
        filedAt: "2026-10-06T09:00:00Z",
        filedOnBehalf: false,
        resolvedAt: null,
        outcome: null,
        applicantReasonAr: null,
      },
    ];
    render(<ApplicantApplicationView />);
    const region = screen.getByRole("region", { name: "اعتراضاتك على هذا الطلب" });
    expect(within(region).getAllByRole("listitem")).toHaveLength(1);
    expect(region.textContent).toContain(APPEAL_TYPE_APPLICANT_LABELS_AR.rule_application);
    expect(region.textContent).toContain(APPEAL_STATUS_LABELS_AR.rejected);
    expect(region.textContent).toContain("طُبّق شرط الدخل على البيانات المثبتة");
    expect(region.textContent).toContain("قُدّم بالنيابة");
    expect(document.body.textContent).not.toContain("المراجع خالد");
    expect(document.body.textContent).not.toContain("فصل داخلي سري");
  });
});

const queueRow = (appealId: number, extra: Record<string, unknown> = {}) => ({
  appealId,
  applicationId: 31,
  referenceCode: "SUP-2026-000031",
  supportTypeName: "سداد إيجار",
  type: "exception_request",
  status: "received",
  filedAt: "2026-10-06T09:00:00Z",
  filedOnBehalf: true,
  reviewerUserId: null,
  assignedToMe: false,
  ...extra,
});
const packageView = {
  packageId: 12,
  contentHashPrefix: "a1b2c3d4e5f6",
  createdAt: "2026-10-01T09:00:00Z",
  supersededAt: null,
  facts: [{ key: "monthlyIncome", value: 3000, evidenceState: "verified" }],
  evidence: [],
  documents: [
    { id: 2, type: "bank_statement", verificationState: "verified", committeeViewable: true },
  ],
  recommendationText: "توصية الباحث بعدم الاعتماد لتجاوز الدخل الحد.",
  recommendedAmount: "1200.00",
  tableAmount: "1500.00",
  recipientType: "applicant",
  evaluation: { outcome: "ineligible", totalScore: "40", presentationGate: null },
};
const appealDetail = (
  appeal: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) => ({
  application: {
    id: 31,
    referenceCode: "SUP-2026-000031",
    supportTypeId: 2,
    supportTypeName: "سداد إيجار",
  },
  appeal: {
    id: 70,
    applicationId: 31,
    decisionId: 5,
    deadlineId: 8,
    type: "data_correction",
    status: "received",
    statement: "سُجّل دخلي خطأً والصحيح أقل، كما يبين الكشف المرفق.",
    filedByUserId: 100,
    filedOnBehalf: false,
    filedAt: "2026-10-06T09:00:00Z",
    reviewerUserId: null,
    assignedAt: null,
    resolution: null,
    resolvedByUserId: null,
    resolvedAt: null,
    delegationId: null,
    reopeningId: null,
    replacementDecisionId: null,
    documents: [
      {
        id: 81,
        documentType: "bank_statement",
        mimeType: "application/pdf",
        verificationState: "pending",
        uploadState: "submitted",
        createdAt: "2026-10-06T09:00:00Z",
      },
    ],
    ...appeal,
  },
  decision: {
    id: 5,
    result: "rejected",
    basis: "committee_vote",
    decidedAt: "2026-10-05T09:00:00Z",
    decisionReason: "سبب القرار الداخلي كما ناقشته اللجنة.",
    applicantReasonAr: "لم يكتمل شرط الدخل.",
    roundId: 21,
    packageId: 12,
    supersedesDecisionId: null,
  },
  round: { resultCategory: "majority", outcome: "decision_ready" },
  package: packageView,
  reviewerBlockedReason: null,
  previousAppeals: [
    {
      appealId: 60,
      type: "rule_application",
      status: "rejected",
      filedAt: "2026-09-01T09:00:00Z",
      resolvedAt: "2026-09-03T09:00:00Z",
    },
  ],
  ...extra,
});
const RESOLUTION = "راجعتُ الكشف المرفق فوجدت الدخل المثبت أقل من المسجل في الطلب.";
const APPLICANT_REASON = "ثبت أن دخلك المسجل كان خطأً، وسيُعاد النظر في طلبك.";

describe("طابور الاعتراضات وصفحة الاعتراض /appeals و/appeals/:id", () => {
  beforeEach(() => {
    reset();
    auth.user = AUTHORITY;
    window.history.pushState({}, "", "/appeals");
  });
  afterEach(() => cleanup());

  it("«لا اعتراض صامت»: الاعتراض بلا مراجع مؤهل يظهر في البطاقة معلَّمًا بسببه، والمؤهل بلا علامة", () => {
    s.pages = [
      {
        items: [
          queueRow(72, { reviewBlockedAr: "لا يوجد صاحب صلاحية يجوز له مراجعة هذا الاعتراض." }),
          queueRow(73, { reviewBlockedAr: null }),
        ],
        nextCursor: null,
      },
    ];
    render(<AppealsQueue />);
    const blocked = screen.getByRole("article", {
      name: "اعتراض على الطلب SUP-2026-000031 رقم 72",
    });
    expect(blocked.querySelector("[data-testid='appeal-review-blocked']")?.textContent).toContain(
      "لا يوجد صاحب صلاحية"
    );
    expect(
      screen
        .getByRole("article", { name: "اعتراض على الطلب SUP-2026-000031 رقم 73" })
        .querySelector("[data-testid='appeal-review-blocked']")
    ).toBeNull();
  });

  it("التبويبات (مستلم، قيد المراجعة، مفصول فيه) تقرأ appeals.queue بالحالة، والبطاقة بشاراتها، والمؤشر بـ «عرض المزيد»", () => {
    s.pages = [
      {
        items: [
          queueRow(70, { assignedToMe: true, reviewerUserId: 9, status: "under_review" }),
          queueRow(71, { type: "data_correction", filedOnBehalf: false }),
        ],
        nextCursor: "1:71",
      },
    ];
    s.hasNextPage = true;
    render(<AppealsQueue />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual([
      APPEAL_STATUS_LABELS_AR.received,
      APPEAL_STATUS_LABELS_AR.under_review,
      "مفصول فيه",
    ]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(enabledCalls("queue").at(-1)?.input).toEqual({ status: "received" });
    const card = screen.getByRole("article", { name: "اعتراض على الطلب SUP-2026-000031 رقم 70" });
    expect(card.textContent).toContain(APPEAL_TYPE_LABELS_AR.exception_request);
    expect(card.textContent).toContain("قدّمه مدخل بالنيابة");
    expect(card.textContent).toContain("مسند إليك");
    expect(within(card).getByText("SUP-2026-000031").getAttribute("dir")).toBe("ltr");
    expect(
      within(card)
        .getByRole("link", { name: /افتح الاعتراض/ })
        .getAttribute("href")
    ).toBe("/appeals/70");
    const other = screen.getByRole("article", { name: "اعتراض على الطلب SUP-2026-000031 رقم 71" });
    expect(other.textContent).not.toContain("قدّمه مدخل بالنيابة");
    fireEvent.click(screen.getByRole("button", { name: "عرض المزيد" }));
    expect(s.fetchNextPage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("tab", { name: "مفصول فيه" }));
    expect(enabledCalls("queue").at(-1)?.input).toEqual({ status: "resolved" });
  });

  it("التبويب الفارغ له رسالة، ومن لا يحمل appeal.review لا يُطلب له الطابور", () => {
    s.pages = [{ items: [], nextCursor: null }];
    render(<AppealsQueue />);
    expect(screen.getByText("لا اعتراضات في هذا التبويب الآن.")).toBeTruthy();
    cleanup();
    s.calls = {};
    auth.user = APPLICANT;
    render(<AppealsQueue />);
    expect(screen.getByRole("alert").textContent).toContain("لا تملك صلاحية مراجعة الاعتراضات");
    expect(enabledCalls("queue")).toHaveLength(0);
  });

  it("صفحة الاعتراض: القرار الأول وأسبابه وحزمته ثم نتيجة الجولة، ثم الاعتراض ومرفقاته والسابقة، و«ابدأ المراجعة» بمفتاح منع تكرار", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail();
    const startReview = vi.fn(async (_input: unknown) => ({ axes: {} }));
    s.mutations.startReview = startReview;
    render(<AppealsQueue />);
    expect(lastCall("appealDetail")?.input).toEqual({ appealId: 70 });
    const decision = screen.getByRole("region", { name: "القرار المعترض عليه" });
    expect(decision.textContent).toContain("رفض");
    expect(decision.textContent).toContain("سبب القرار الداخلي كما ناقشته اللجنة.");
    expect(decision.textContent).toContain("لم يكتمل شرط الدخل.");
    const round = screen.getByRole("region", { name: "نتيجة الجولة" });
    expect(round.textContent).toContain(ROUND_RESULT_LABELS_AR.majority);
    // النص الظاهر «ملف العرض» بدل «الحزمة».
    const pkg = screen.getByRole("region", { name: "ملخص ملف العرض" });
    expect(pkg.textContent).toContain("توصية الباحث بعدم الاعتماد");
    expect(within(pkg).getByText("a1b2c3d4").getAttribute("dir")).toBe("ltr");
    const appeal = screen.getByRole("region", { name: "نص الاعتراض ومرفقاته" });
    expect(appeal.textContent).toContain("سُجّل دخلي خطأً");
    expect(appeal.textContent).toContain("كشف الحساب");
    const previous = screen.getByRole("region", { name: "اعتراضات سابقة على الطلب" });
    expect(previous.textContent).toContain(APPEAL_STATUS_LABELS_AR.rejected);
    // نص الاعتراض ومرفقاته أولًا، ثم القرار المعترض عليه والحزمة ونتيجة الجولة مطويةً.
    expect(
      appeal.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(decision.compareDocumentPosition(pkg) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pkg.compareDocumentPosition(round) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const region of [decision, pkg, round]) {
      const details = region.querySelector("details");
      expect(details).toBeTruthy();
      expect(details!.hasAttribute("open")).toBe(false);
    }
    expect(appeal.querySelector("details")).toBeNull();
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "ابدأ المراجعة" }));
    await waitFor(() => expect(startReview).toHaveBeenCalledTimes(1));
    expect(startReview.mock.calls[0][0]).toEqual({
      appealId: 70,
      idempotencyKey: expect.stringMatching(UUID),
    });
  });

  it("reviewerBlockedReason يعطّل الإجراء ويُظهر السبب، ولا يُرسل شيء", () => {
    window.history.pushState({}, "", "/appeals/70");
    const reason = "لا يراجع الاعتراض من صوّت في الجولة المعترض على قرارها.";
    s.data.appealDetail = appealDetail({}, { reviewerBlockedReason: reason });
    const startReview = vi.fn(async (_input: unknown) => ({ axes: {} }));
    s.mutations.startReview = startReview;
    render(<AppealsQueue />);
    expect(screen.getByTestId("reviewer-blocked").textContent).toContain(reason);
    const button = screen.getByRole("button", { name: "ابدأ المراجعة" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("action-bar").textContent).toContain(reason);
    fireEvent.click(button);
    expect(startReview).not.toHaveBeenCalled();
  });

  it("درج الفصل: النتيجة والسبب الداخلي والسبب الموجّه للمتقدم بمعاينة، والتفويض لقبول طلب الاستثناء من تفويضات الفاعل السارية وحدها", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({
      type: "exception_request",
      status: "under_review",
      reviewerUserId: 9,
      assignedAt: "2026-10-07T09:00:00Z",
    });
    s.data.delegations = [
      {
        id: 3,
        delegateUserId: 9,
        delegateName: "صاحب الاعتماد",
        scope: "exception_approval",
        supportTypeId: null,
        maxAmount: "5000.00",
        effectiveFrom: "2026-09-01T00:00:00Z",
        effectiveTo: null,
        documentReference: "قرار 12",
        revokedAt: null,
        active: true,
      },
      {
        id: 4,
        delegateUserId: 15,
        delegateName: "آخر",
        scope: "exception_approval",
        supportTypeId: null,
        maxAmount: null,
        effectiveFrom: "2026-09-01T00:00:00Z",
        effectiveTo: null,
        documentReference: "قرار 13",
        revokedAt: null,
        active: true,
      },
      {
        id: 5,
        delegateUserId: 9,
        delegateName: "صاحب الاعتماد",
        scope: "exception_approval",
        supportTypeId: null,
        maxAmount: null,
        effectiveFrom: "2026-01-01T00:00:00Z",
        effectiveTo: "2026-02-01T00:00:00Z",
        documentReference: "قرار 1",
        revokedAt: null,
        active: false,
      },
    ];
    const resolve = vi.fn(async (_input: unknown) => ({
      outcome: "accepted",
      reopeningId: 4,
      axes: {},
    }));
    s.mutations.resolve = resolve;
    render(<AppealsQueue />);
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    const outcome = await screen.findByRole("radiogroup", { name: "نتيجة الفصل" });
    expect(screen.queryByRole("radiogroup", { name: "التفويض المستعمل" })).toBeNull();
    expect(enabledCalls("delegations")).toHaveLength(0);
    fireEvent.click(within(outcome).getByRole("radio", { name: "قبول الاعتراض" }));
    const delegations = await screen.findByRole("radiogroup", { name: "التفويض المستعمل" });
    expect(within(delegations).getAllByRole("radio")).toHaveLength(1);
    expect(within(delegations).getByRole("radio", { name: /تفويض رقم 3/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("سبب الفصل الداخلي"), { target: { value: RESOLUTION } });
    const applicantReason = screen.getByLabelText("السبب الموجّه للمتقدم");
    fireEvent.change(applicantReason, { target: { value: APPLICANT_REASON } });
    expect(screen.getByTestId("applicant-reason-preview").textContent).toContain(APPLICANT_REASON);
    expect(screen.getByTestId("applicant-reason-counter").textContent).toContain("500");
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    expect(screen.getByText("اختر التفويض الذي تقبل به طلب الاستثناء.")).toBeTruthy();
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(within(delegations).getByRole("radio", { name: /تفويض رقم 3/ }));
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    const send = await screen.findByRole("button", { name: "أرسل الفصل" });
    expect(screen.getByTestId("resolve-review").textContent).toContain(APPLICANT_REASON);
    fireEvent.click(send);
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
    expect(resolve.mock.calls[0][0]).toEqual({
      appealId: 70,
      outcome: "accepted",
      resolution: RESOLUTION,
      applicantReasonAr: APPLICANT_REASON,
      delegationId: 3,
      idempotencyKey: expect.stringMatching(UUID),
    });
  });

  it("appeals.detail يحمل منتج الطلب ومرجعه، فيُعرضان في الترويسة، ولا يُعرض تفويض لمنتج آخر (القاعدة 11)", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({
      type: "exception_request",
      status: "under_review",
      reviewerUserId: 9,
      assignedAt: "2026-10-07T09:00:00Z",
    });
    const mine = {
      delegateUserId: 9,
      delegateName: "صاحب الاعتماد",
      scope: "exception_approval",
      maxAmount: null,
      effectiveFrom: "2026-09-01T00:00:00Z",
      effectiveTo: null,
      revokedAt: null,
      active: true,
    };
    s.data.delegations = [
      { ...mine, id: 3, supportTypeId: null, documentReference: "قرار 12" },
      { ...mine, id: 6, supportTypeId: 7, documentReference: "قرار 16" },
      { ...mine, id: 7, supportTypeId: 2, documentReference: "قرار 17" },
    ];
    render(<AppealsQueue />);
    const header = await screen.findByTestId("appeal-application");
    expect(header.textContent).toContain("سداد إيجار");
    expect(within(header).getByText("SUP-2026-000031").getAttribute("dir")).toBe("ltr");
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    fireEvent.click(
      within(await screen.findByRole("radiogroup", { name: "نتيجة الفصل" })).getByRole("radio", {
        name: "قبول الاعتراض",
      })
    );
    const delegations = await screen.findByRole("radiogroup", { name: "التفويض المستعمل" });
    expect(
      within(delegations)
        .getAllByRole("radio")
        .map(radio => radio.getAttribute("value") ?? radio.textContent)
    ).toHaveLength(2);
    expect(within(delegations).getByRole("radio", { name: /تفويض رقم 3/ })).toBeTruthy();
    expect(within(delegations).getByRole("radio", { name: /تفويض رقم 7/ })).toBeTruthy();
    expect(within(delegations).queryByRole("radio", { name: /تفويض رقم 6/ })).toBeNull();
  });

  it("رفض اعتراض البيانات بلا تفويض، والسبب الموجّه للمتقدم أقصر من 20 حرفًا خطأ يركّز حقله", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({ status: "under_review", reviewerUserId: 9 });
    const resolve = vi.fn(async (_input: unknown) => ({
      outcome: "rejected",
      reopeningId: null,
      axes: {},
    }));
    s.mutations.resolve = resolve;
    render(<AppealsQueue />);
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    fireEvent.click(
      within(await screen.findByRole("radiogroup", { name: "نتيجة الفصل" })).getByRole("radio", {
        name: "رفض الاعتراض",
      })
    );
    expect(screen.queryByRole("radiogroup", { name: "التفويض المستعمل" })).toBeNull();
    fireEvent.change(screen.getByLabelText("سبب الفصل الداخلي"), { target: { value: RESOLUTION } });
    const applicantReason = screen.getByLabelText("السبب الموجّه للمتقدم");
    fireEvent.change(applicantReason, { target: { value: "قصير" } });
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    expect(document.activeElement).toBe(applicantReason);
    expect(applicantReason.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(applicantReason, {
      target: { value: "البيانات المسجلة مطابقة لما في المستندات المرفقة." },
    });
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الفصل" }));
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
    expect(resolve.mock.calls[0][0]).toEqual({
      appealId: 70,
      outcome: "rejected",
      resolution: RESOLUTION,
      applicantReasonAr: "البيانات المسجلة مطابقة لما في المستندات المرفقة.",
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(enabledCalls("delegations")).toHaveLength(0);
  });

  it("لا تفويض ساريًا للفاعل: قبول طلب الاستثناء معطّل بسبب ظاهر", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({
      type: "exception_request",
      status: "under_review",
      reviewerUserId: 9,
    });
    s.data.delegations = [
      {
        id: 4,
        delegateUserId: 15,
        delegateName: "آخر",
        scope: "exception_approval",
        supportTypeId: null,
        maxAmount: null,
        effectiveFrom: "2026-09-01T00:00:00Z",
        effectiveTo: null,
        documentReference: "قرار 13",
        revokedAt: null,
        active: true,
      },
    ];
    render(<AppealsQueue />);
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    fireEvent.click(
      within(await screen.findByRole("radiogroup", { name: "نتيجة الفصل" })).getByRole("radio", {
        name: "قبول الاعتراض",
      })
    );
    expect(screen.getByTestId("no-delegation").textContent).toContain(
      STOP_REASONS.delegation_missing.staffMessageAr
    );
    const review = screen.getByRole("button", { name: "راجع قبل الإرسال" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    expect(
      document.getElementById(review.getAttribute("aria-describedby") ?? "")?.textContent
    ).toContain(STOP_REASONS.delegation_missing.staffMessageAr);
  });

  it("النصوص الحرة التي كتبها الناس تظهر للمراجع كاملة ولو فيها حروف لاتينية (نص الاعتراض، سبب الفصل، أسباب القرار، التوصية)", () => {
    window.history.pushState({}, "", "/appeals/70");
    const statement =
      "سُجّل دخلي خطأً والصحيح 3000 SAR كما في كشف حساب المحفظة الرقمية المرفق.\nالآيبان SA0000000000000000000000 والبريد a.b@example.com";
    const resolution = "طابق كشف المحفظة الرقمية الدخل المسجل، فلا خطأ في البيانات.";
    const decisionReason = "تجاوز الدخل حد الشريحة كما في policy v2 المعتمدة.";
    const applicantReason = "دخلك أعلى من حد الدعم (SAR 3000).";
    const recommendation = "أوصي بعدم الاعتماد، والدخل موثق بكشف IBAN.";
    s.data.appealDetail = appealDetail(
      {
        statement,
        status: "rejected",
        resolution,
        resolvedAt: "2026-10-08T09:00:00Z",
        reviewerUserId: 9,
      },
      {
        decision: {
          ...appealDetail().decision,
          decisionReason,
          applicantReasonAr: applicantReason,
        },
        package: { ...packageView, recommendationText: recommendation },
      }
    );
    render(<AppealsQueue />);
    const appeal = screen.getByRole("region", { name: "نص الاعتراض ومرفقاته" });
    expect(appeal.textContent).toContain(statement);
    expect(appeal.textContent).not.toContain("نص مسجل");
    const resolved = screen.getByRole("region", {
      name: new RegExp(`نتيجة الفصل: ${APPEAL_STATUS_LABELS_AR.rejected}`),
    });
    expect(resolved.textContent).toContain(resolution);
    const decision = screen.getByRole("region", { name: "القرار المعترض عليه" });
    expect(decision.textContent).toContain(decisionReason);
    expect(decision.textContent).toContain(applicantReason);
    expect(decision.textContent).not.toContain("سبب مسجل");
    // النص الظاهر «ملف العرض» بدل «الحزمة».
    const pkg = screen.getByRole("region", { name: "ملخص ملف العرض" });
    expect(pkg.textContent).toContain(recommendation);
    expect(pkg.textContent).not.toContain("توصية مسجلة");
  });

  it("مرجع قرار التفويض يظهر كما أُدخل ولو كان لاتينيًا، والنص الفارغ له بديل واضح", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({
      type: "exception_request",
      status: "under_review",
      reviewerUserId: 9,
      statement: "   ",
    });
    s.data.delegations = [
      {
        id: 3,
        delegateUserId: 9,
        delegateName: "صاحب الاعتماد",
        scope: "exception_approval",
        supportTypeId: null,
        maxAmount: "5000.00",
        effectiveFrom: "2026-09-01T00:00:00Z",
        effectiveTo: null,
        documentReference: "GOV-2026/15",
        revokedAt: null,
        active: true,
      },
    ];
    render(<AppealsQueue />);
    expect(screen.getByRole("region", { name: "نص الاعتراض ومرفقاته" }).textContent).toContain(
      "نص مسجل"
    );
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    fireEvent.click(
      within(await screen.findByRole("radiogroup", { name: "نتيجة الفصل" })).getByRole("radio", {
        name: "قبول الاعتراض",
      })
    );
    const delegations = await screen.findByRole("radiogroup", { name: "التفويض المستعمل" });
    expect(delegations.textContent).toContain("GOV-2026/15");
    expect(delegations.textContent).not.toContain("مرجع مسجل");
  });

  it("السبب الموجّه للمتقدم بحروف لاتينية لا يصله (safeReason)، فالمعاينة تنبّه والإرسال يُمنع بخطأ يركّز حقله", async () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({ status: "under_review", reviewerUserId: 9 });
    const resolve = vi.fn(async (_input: unknown) => ({
      outcome: "rejected",
      reopeningId: null,
      axes: {},
    }));
    s.mutations.resolve = resolve;
    render(<AppealsQueue />);
    fireEvent.click(screen.getByRole("button", { name: "افصل في الاعتراض" }));
    fireEvent.click(
      within(await screen.findByRole("radiogroup", { name: "نتيجة الفصل" })).getByRole("radio", {
        name: "رفض الاعتراض",
      })
    );
    fireEvent.change(screen.getByLabelText("سبب الفصل الداخلي"), {
      target: { value: "طابق كشف المحفظة الرقمية الدخل المسجل، فلا خطأ في البيانات." },
    });
    const applicantReason = screen.getByLabelText("السبب الموجّه للمتقدم");
    fireEvent.change(applicantReason, {
      target: { value: "دخلك المثبت 3000 SAR وهو أعلى من حد الدعم." },
    });
    const preview = screen.getByTestId("applicant-reason-preview");
    expect(preview.textContent).toContain("حروف لاتينية");
    expect(preview.textContent).not.toContain("هكذا يقرؤه المتقدم");
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    expect(document.activeElement).toBe(applicantReason);
    expect(applicantReason.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById("resolve-applicant-reason-error");
    expect(error?.textContent).toContain("بالعربية");
    expect(applicantReason.getAttribute("aria-describedby")).toContain(
      "resolve-applicant-reason-error"
    );
    expect(screen.queryByRole("button", { name: "أرسل الفصل" })).toBeNull();
    fireEvent.change(applicantReason, {
      target: { value: "دخلك المثبت 3000 ريال وهو أعلى من حد الدعم." },
    });
    expect(screen.getByTestId("applicant-reason-preview").textContent).toContain(
      "هكذا يقرؤه المتقدم"
    );
    fireEvent.click(screen.getByRole("button", { name: "راجع قبل الإرسال" }));
    fireEvent.click(await screen.findByRole("button", { name: "أرسل الفصل" }));
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
    expect(resolve.mock.calls[0][0]).toMatchObject({
      resolution: "طابق كشف المحفظة الرقمية الدخل المسجل، فلا خطأ في البيانات.",
      applicantReasonAr: "دخلك المثبت 3000 ريال وهو أعلى من حد الدعم.",
    });
  });

  it("اعتراض يراجعه غيرك: لا إجراء لك، والسبب ظاهر", () => {
    window.history.pushState({}, "", "/appeals/70");
    s.data.appealDetail = appealDetail({ status: "under_review", reviewerUserId: 15 });
    render(<AppealsQueue />);
    const button = screen.getByRole("button", { name: "افصل في الاعتراض" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("action-bar").textContent).toContain("يراجع هذا الاعتراض مراجع آخر");
  });
});

describe("الجوال 360px: بلا تمرير أفقي وأهداف لمس 44px على الشاشات الأربع", () => {
  beforeEach(() => {
    reset();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
  });
  afterEach(() => cleanup());

  it("الاعتراض وإعادة التقديم وصفحة الطلب للمتقدم", () => {
    s.data.details = decidedDetail();
    s.data.deadlines = openWindow();
    s.data.mine = [];
    s.data.resubmissionContext = eligibleContext;
    s.data.publishedForType = publishedVersion;
    window.history.pushState({}, "", "/application/31/appeal");
    expectMobileContract(render(<AppealApplication />).container);
    cleanup();
    window.history.pushState({}, "", "/application/31/resubmit");
    expectMobileContract(render(<ResubmitApplication />).container);
    cleanup();
    window.history.pushState({}, "", "/application/31");
    expectMobileContract(render(<ApplicantApplicationView />).container);
  });

  it("طابور الاعتراضات وصفحة الاعتراض", () => {
    auth.user = AUTHORITY;
    s.pages = [{ items: [queueRow(70)], nextCursor: null }];
    window.history.pushState({}, "", "/appeals");
    expectMobileContract(render(<AppealsQueue />).container);
    cleanup();
    s.data.appealDetail = appealDetail();
    window.history.pushState({}, "", "/appeals/70");
    expectMobileContract(render(<AppealsQueue />).container);
  });
});
