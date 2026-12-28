import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// زر «؟» يحمل اسم الحقل في اسمه المقروء، فالبحث بنمط جزئي عن اسم الحقل يطابقه أيضًا؛ نقصر البحث على الحقل نفسه.
const FIELD = { selector: "input, select, textarea" };

/**
 * معالج محرر البرنامج في لوحة الإدارة: ست خطوات وشريط سفلي ثابت، والحفظ عند كل «التالي» بمفتاح منع تكرار، وفشل الحفظ يُبقي
 * المسؤول في خطوته بمدخلاته مع إعادة محاولة، وملاحظات المدقق مجمعة بوسم الخطوة مع التركيز على أول حقل غير صالح، والقراءة من الخادم مرة واحدة لكل
 * versionId، والسؤال العادي بلا عامل يُحفظ، و«إصدار جديد من الساري».
 */
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? (
      <div role="dialog" aria-label="درج">
        {children}
      </div>
    ) : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

const s = vi.hoisted(() => ({
  detail: null as null | Record<string, any>,
  findings: [] as unknown[],
  activeVersionId: 4 as number | null,
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  copy: vi.fn(),
  fromTemplate: vi.fn(),
  fields: [] as unknown[],
}));
const type = { id: 1, code: "nafaqa", name: "نفقة شهرية", description: "دعم أسري", isArchived: 0 };
const draftVersion = {
  id: 5,
  policyId: 1,
  versionNumber: 2,
  status: "draft",
  changeSummary: "تعديل واضح للمسودة",
  createdByUserId: 7,
  updatedByUserId: 8,
};
const detailOf = (over: Record<string, unknown> = {}) => ({
  policy: { id: 1, name: "معيار نفقة", description: "وصف المعيار", supportTypeId: 1 },
  supportType: type,
  sources: [
    {
      sourceKey: "nafaqa",
      title: "لائحة النفقة",
      institutionalInterpretation: "تفسير مصدر قاعدة الدخل.",
      executionMode: "automatic",
    },
  ],
  version: {
    ...draftVersion,
    fieldSchema: {
      traceabilityVersion: 1,
      fields: [
        {
          id: "income",
          dictionaryKey: "income",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          sectionAr: "الدخل",
        },
      ],
      requiredDocuments: [],
    },
    ruleSchema: {
      threshold: 20,
      factors: [
        {
          id: "income",
          fieldId: "income",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          sourceKey: "nafaqa",
          bands: [
            {
              id: "income-range",
              min: 0,
              score: 20,
              explanation: "تفسير",
              effect: { type: "score", message: "إضافة نقاط." },
            },
          ],
        },
      ],
      exceptions: [],
    },
  },
  ...over,
});
const catalog = [
  {
    id: 1,
    key: "income",
    name: "الدخل",
    kind: "numeric_band",
    unitLabel: "ريال",
    defaultStage: "applicant",
  },
  {
    id: 2,
    key: "city",
    name: "المدينة",
    kind: "numeric_band",
    answerType: "text",
    defaultStage: "applicant",
  },
];

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: {
      list: { useQuery: () => ({ data: [type], isLoading: false, refetch: vi.fn() }) },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
    },
    criteria: {
      list: {
        useQuery: () => ({
          data: [
            {
              policy: { id: 1, name: "معيار نفقة", description: "وصف المعيار", supportTypeId: 1 },
              supportType: type,
              activeVersionId: s.activeVersionId,
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      listVersions: {
        useQuery: () => ({ data: [draftVersion], isLoading: false, refetch: vi.fn() }),
      },
      validateDraft: { useQuery: () => ({ data: s.findings, isLoading: false, refetch: vi.fn() }) },
      suspendIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      resumeIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      versionRules: {
        useQuery: () => ({
          data: { rules: [], current: "submitted_at", defaultRule: "submitted_at" },
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      setVersionRule: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null, data: undefined }),
      },
      // نسخة جديدة من الاستجابة في كل عرض: كتحديث استعلام حقيقي (إعادة جلب) يغيّر هوية الكائن.
      getVersion: {
        useQuery: () => ({
          data: s.detail ? structuredClone(s.detail) : undefined,
          isLoading: false,
          isFetching: false,
          refetch: vi.fn(),
        }),
      },
      automationStatus: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      compareVersions: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      createDraft: {
        useMutation: () => ({ mutateAsync: s.createDraft, isPending: false, error: null }),
      },
      updateDraft: {
        useMutation: () => ({ mutateAsync: s.updateDraft, isPending: false, error: null }),
      },
      createFromTemplate: {
        useMutation: () => ({ mutateAsync: s.fromTemplate, isPending: false, error: null }),
      },
      createDraftFromVersion: {
        useMutation: () => ({ mutateAsync: s.copy, isPending: false, error: null }),
      },
      updateDraftTable: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
      },
      publish: {
        useMutation: () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
          error: null,
        }),
      },
    },
    decisionRegister: {
      list: { useQuery: () => ({ data: { items: [] }, isLoading: false, error: null }) },
    },
    applications: {
      reviewQueue: {
        useQuery: () => ({ data: { items: [], nextCursor: null }, isLoading: false }),
      },
    },
    policyCatalog: {
      listFields: { useQuery: () => ({ data: s.fields, isLoading: false, refetch: vi.fn() }) },
      bootstrapStarterFields: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 7, role: "staff", roles: ["policy_officer"], name: "موظف" },
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import AdminDashboard, { fieldSchemaForSave } from "@/pages/AdminDashboard";
import { EDITOR_STEPS } from "@/lib/programEditor";
import { policyTemplatesV2 } from "../../server/rulesEngine";

const step = (number: number) =>
  screen.getByRole("button", { name: new RegExp(`^الخطوة ${number}:`) });
const goToStep = (number: number) => fireEvent.click(step(number));
/** خطوة القرار لنمط النقاط جزآن («العوامل والحد» و«الشرائح والأثر»)، ويُفتح الجزء بتبويبه. */
const showPart = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const heading = () => screen.getByTestId("step-heading").textContent ?? "";
const openNew = async () => {
  render(<AdminDashboard />);
  fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
  expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
};
const openSaved = async () => {
  render(<AdminDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
  fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
  fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
  expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
};
const nameInput = () => screen.getByLabelText(/اسم المعيار/, FIELD) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("معالج محرر البرنامج", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    s.detail = null;
    s.findings = [];
    s.activeVersionId = 4;
    s.fields = catalog;
    s.createDraft.mockReset();
    s.updateDraft.mockReset();
    s.copy.mockReset();
    s.fromTemplate.mockReset();
    window.history.replaceState({}, "", "/");
  });
  s.fields = catalog;

  it("ست خطوات بترتيبها، والحالية معلَّمة، وشريط سفلي ثابت فيه السابق والتالي والحفظ بحد لمس 44px", async () => {
    await openNew();
    expect(EDITOR_STEPS.map(item => item.label)).toEqual([
      "البرنامج والقالب",
      "الأسئلة",
      "القرار",
      "المبلغ والجداول",
      "المستندات والمراحل",
      "المراجعة",
    ]);
    const chips = screen.getAllByRole("button", { name: /^الخطوة \d:/ });
    // قد تلحق ملاحظات الخطوة («، N ملاحظة») بالاسم، فالمقارنة ببدايته.
    chips.forEach((chip, index) =>
      expect(chip.getAttribute("aria-label")).toMatch(
        new RegExp(`^الخطوة ${index + 1}: ${EDITOR_STEPS[index].label}(، [0-9]+ ملاحظة)?$`)
      )
    );
    expect(chips.map(chip => chip.getAttribute("aria-current"))).toEqual([
      "step",
      null,
      null,
      null,
      null,
      null,
    ]);
    for (const chip of chips) expect(chip.className).toContain("min-h-11");
    expect(heading()).toContain("الخطوة 1 من 6");
    expect(screen.getByTestId("editor-step").getAttribute("data-step")).toBe("program");
    const footer = screen.getByTestId("draft-editor-footer");
    expect(footer.className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "bottom-0"]));
    for (const label of ["السابق", "التالي", "حفظ المسودة"]) {
      const target = within(footer).getByRole("button", { name: label });
      expect(target.className, label).toContain("min-h-11");
    }
    expect(button("السابق").disabled).toBe(true);
    goToStep(3);
    expect(heading()).toContain("القرار");
    expect(screen.getByTestId("editor-step").getAttribute("data-step")).toBe("decision");
    goToStep(6);
    expect(within(footer).queryByRole("button", { name: "التالي" })).toBeNull();
    expect(button("السابق").disabled).toBe(false);
  });

  it("التالي يحفظ المسودة الجديدة بمفتاح منع تكرار ثم ينتقل؛ وبلا تغيير لا يعيد الحفظ؛ وبعد تعديل يحفظ بـ updateDraft", async () => {
    s.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    s.updateDraft.mockResolvedValue({ success: true });
    await openNew();
    fireEvent.click(button("التالي"));
    await waitFor(() => expect(heading()).toContain("الأسئلة"));
    expect(s.createDraft).toHaveBeenCalledTimes(1);
    expect(s.createDraft.mock.calls[0][0]).toMatchObject({
      supportTypeId: 1,
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(screen.getByText("تعديل مسودة محفوظة")).toBeTruthy();
    fireEvent.click(button("التالي"));
    await waitFor(() => expect(heading()).toContain("القرار"));
    expect(s.createDraft).toHaveBeenCalledTimes(1);
    expect(s.updateDraft).not.toHaveBeenCalled();
    goToStep(1);
    fireEvent.change(nameInput(), { target: { value: "اسم عدّلته" } });
    fireEvent.click(button("التالي"));
    await waitFor(() => expect(s.updateDraft).toHaveBeenCalledTimes(1));
    expect(s.updateDraft.mock.calls[0][0]).toMatchObject({ versionId: 9, name: "اسم عدّلته" });
    await waitFor(() => expect(heading()).toContain("الأسئلة"));
    expect(s.createDraft).toHaveBeenCalledTimes(1);
  });

  it("فشل الحفظ عند التالي: يبقى في الخطوة بمدخلاته، ويظهر السبب مع «أعد المحاولة» بالمفتاح نفسه، وينجح بعدها فينتقل", async () => {
    s.createDraft
      .mockRejectedValueOnce(new Error("انقطع الاتصال بالخادم"))
      .mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    await openNew();
    fireEvent.change(nameInput(), { target: { value: "برنامج لم يُحفظ بعد" } });
    fireEvent.click(button("التالي"));
    const alert = await screen.findByText(/انقطع الاتصال بالخادم/);
    expect(alert.closest('[role="alert"]')?.textContent).toContain(
      "لم يُحفظ التعديل ولا يزال في هذه الخطوة"
    );
    expect(heading()).toContain("الخطوة 1 من 6");
    expect(nameInput().value).toBe("برنامج لم يُحفظ بعد");
    expect(screen.queryByText("تعديل مسودة محفوظة")).toBeNull();
    const retry = button("أعد المحاولة");
    expect(retry.className).toContain("min-h-11");
    fireEvent.click(retry);
    await waitFor(() => expect(heading()).toContain("الأسئلة"));
    expect(s.createDraft).toHaveBeenCalledTimes(2);
    expect((s.createDraft.mock.calls[1][0] as { idempotencyKey: string }).idempotencyKey).toBe(
      (s.createDraft.mock.calls[0][0] as { idempotencyKey: string }).idempotencyKey
    );
    expect(screen.queryByText(/انقطع الاتصال/)).toBeNull();
  });

  it("رفض الخادم للحفظ الصريح يُبقي المحرر مفتوحًا بمدخلاته مع رسالة الرفض، ولا يُغلق", async () => {
    s.detail = detailOf();
    s.updateDraft.mockRejectedValue(new Error("حدود الشرائح مرفوضة في الخادم"));
    await openSaved();
    fireEvent.change(nameInput(), { target: { value: "اسم جديد للنسخة" } });
    fireEvent.click(button("حفظ المسودة"));
    expect(await screen.findByText(/حدود الشرائح مرفوضة في الخادم/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "محرر مسودة المعيار" })).toBeTruthy();
    expect(nameInput().value).toBe("اسم جديد للنسخة");
  });

  it("ما يمنع الحفظ في الخطوة الحالية يوقف التالي ويركّز على أول حقل غير صالح بلا استدعاء للخادم", async () => {
    await openNew();
    fireEvent.change(nameInput(), { target: { value: "" } });
    fireEvent.click(button("التالي"));
    await waitFor(() => expect(document.activeElement).toBe(nameInput()));
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");
    expect(s.createDraft).not.toHaveBeenCalled();
    expect(heading()).toContain("الخطوة 1 من 6");
    expect(screen.getByTestId("step-notes").textContent).toContain("اكتب اسمًا واضحًا للمعيار");
  });

  it("ملاحظات المدقق مجمعة بوسم خطوتها: لا تظهر في غير خطوتها، والمراجعة تفتح الخطوة وتركّز على أول حقل غير صالح", async () => {
    s.detail = detailOf();
    s.findings = [
      {
        severity: "error",
        code: "field_options_missing",
        messageAr: "سؤال الاختيار بلا خيارات.",
        path: "fieldSchema.fields[0].options",
        stage: "publish",
        step: "questions",
      },
      {
        severity: "error",
        code: "table_hash_mismatch",
        messageAr: "بصمة الجدول لا تطابق محتواه.",
        path: "ruleSchema.tables[0].contentHash",
      },
      {
        severity: "warning",
        code: "band_gap",
        messageAr: "فجوة بين شريحتين.",
        path: "ruleSchema.factors[0]",
        step: "decision",
      },
    ];
    await openSaved();
    expect(step(2).getAttribute("aria-label")).toContain("1 ملاحظة");
    expect(step(1).getAttribute("aria-label")).not.toContain("ملاحظة");
    goToStep(2);
    const notes = within(screen.getByTestId("step-notes"));
    expect(notes.getByText(/سؤال الاختيار بلا خيارات/)).toBeTruthy();
    expect(notes.queryByText(/بصمة الجدول/)).toBeNull();
    expect(notes.queryByText(/فجوة بين شريحتين/)).toBeNull();
    goToStep(4);
    expect(
      within(screen.getByTestId("step-notes")).getByText(/بصمة الجدول لا تطابق محتواه/)
    ).toBeTruthy();
    // مسار بلا وسم يُنسب إلى خطوته من بادئته (ruleSchema.tables = المبلغ والجداول).
    goToStep(6);
    const summary = within(screen.getByTestId("step-summary"));
    expect(summary.getByRole("button", { name: "افتح الأسئلة (1)" })).toBeTruthy();
    expect(summary.getByRole("button", { name: "افتح المبلغ والجداول (1)" })).toBeTruthy();
    expect(summary.getByRole("button", { name: "افتح القرار (1)" })).toBeTruthy();
    expect(summary.getByText("البرنامج والقالب").parentElement?.textContent).toContain(
      "لا ملاحظات"
    );
    // اسم قصير في الخطوة الأولى: ملاحظة محلية بنيوية، فتفتح المراجعة الخطوة وتركّز على الحقل.
    goToStep(1);
    fireEvent.change(nameInput(), { target: { value: "ab" } });
    goToStep(6);
    fireEvent.click(
      within(screen.getByTestId("step-summary")).getByRole("button", {
        name: /افتح البرنامج والقالب/,
      })
    );
    expect(heading()).toContain("الخطوة 1 من 6");
    await waitFor(() => expect(document.activeElement).toBe(nameInput()));
  });

  it("الحفظ الصريح يمنعه الخطأ البنيوي مع سببه، لكنه لا يوقف التالي في خطوة أخرى (غير المكتمل تنبيه لا حاجز)", async () => {
    s.detail = detailOf();
    s.updateDraft.mockResolvedValue({ success: true });
    await openSaved();
    goToStep(3);
    showPart(/^الشرائح والأثر/);
    fireEvent.change(screen.getByPlaceholderText("بدون حد"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف نطاقًا" }));
    fireEvent.change(screen.getByDisplayValue("101"), { target: { value: "50" } });
    expect(screen.getByRole("alert").textContent).toContain("يمنع الحفظ حتى يُصحَّح");
    expect(button("حفظ المسودة").disabled).toBe(true);
    expect(screen.getByText(/المسودة تحتاج تصحيحًا قبل الحفظ \(\d+\)/)).toBeTruthy();
    goToStep(1);
    fireEvent.click(button("التالي"));
    await waitFor(() => expect(s.updateDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(heading()).toContain("الأسئلة"));
  });

  it("تُقرأ المسودة المحفوظة مرة واحدة لكل versionId: تحديث الاستعلام (إعادة جلب) لا يمحو ما كتبه المسؤول", async () => {
    s.detail = detailOf();
    await openSaved();
    expect(nameInput().value).toBe("معيار نفقة");
    fireEvent.change(nameInput(), { target: { value: "اسم كتبه المسؤول" } });
    // الخادم يعيد نسخة أحدث بعد ذلك (اسم مختلف) في كل عرض لاحق.
    s.detail = detailOf({
      policy: { id: 1, name: "اسم من الخادم بعد التحديث", description: "وصف", supportTypeId: 1 },
    });
    goToStep(3);
    goToStep(1);
    fireEvent.change(screen.getByLabelText(/اسم المعيار/, FIELD), {
      target: { value: "اسم كتبه المسؤول مرة ثانية" },
    });
    goToStep(2);
    goToStep(1);
    expect(nameInput().value).toBe("اسم كتبه المسؤول مرة ثانية");
    expect(screen.queryByDisplayValue("اسم من الخادم بعد التحديث")).toBeNull();
  });

  it("فتح النسخة نفسها ثانية بعد الإغلاق يقرأها من جديد (لا يبقى تعديل أُغلق دون حفظ)", async () => {
    s.detail = detailOf();
    await openSaved();
    fireEvent.change(nameInput(), { target: { value: "تعديل لم يُحفظ" } });
    fireEvent.click(screen.getByRole("button", { name: "إغلاق" }));
    expect(screen.queryByRole("dialog", { name: "محرر مسودة المعيار" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    expect(nameInput().value).toBe("معيار نفقة");
  });

  it("السؤال العادي بلا عامل يُحفظ في نموذج الحقول، والسؤال المضاف من القاموس بقسمه، ولا يدخل ruleSchema.factors", async () => {
    s.detail = detailOf({
      version: {
        ...detailOf().version,
        fieldSchema: {
          traceabilityVersion: 1,
          fields: [
            {
              id: "income",
              dictionaryKey: "income",
              label: "الدخل",
              kind: "numeric_band",
              stage: "applicant",
              required: true,
              sectionAr: "الدخل",
            },
            {
              id: "district",
              dictionaryKey: "district",
              label: "الحي",
              stage: "applicant",
              required: false,
              answerType: "text",
              sectionAr: "السكن",
            },
          ],
          requiredDocuments: [],
        },
      },
    });
    s.updateDraft.mockResolvedValue({ success: true });
    await openSaved();
    goToStep(2);
    expect(screen.getByRole("button", { name: /سؤال 1: الدخل/ }).textContent).toContain(
      "مربوط بعامل"
    );
    expect(screen.getByRole("button", { name: /سؤال 2: الحي/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "درج" })).getByRole("button", { name: /المدينة/ })
    );
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "السكن" },
    });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(screen.getByRole("button", { name: /سؤال 3: المدينة/ })).toBeTruthy();
    fireEvent.click(button("حفظ المسودة"));
    await waitFor(() => expect(s.updateDraft).toHaveBeenCalledTimes(1));
    const payload = s.updateDraft.mock.calls[0][0] as {
      fieldSchema: { fields: Array<Record<string, unknown>> };
      ruleSchema: { factors: Array<{ fieldId: string }> };
    };
    expect(payload.fieldSchema.fields.map(item => item.id)).toEqual(["income", "district", "city"]);
    expect(payload.fieldSchema.fields[1]).toMatchObject({
      id: "district",
      answerType: "text",
      sectionAr: "السكن",
    });
    expect(payload.fieldSchema.fields[2]).toMatchObject({
      id: "city",
      dictionaryKey: "city",
      answerType: "text",
      sectionAr: "السكن",
      stage: "applicant",
    });
    expect(payload.fieldSchema.fields[0]).toMatchObject({
      id: "income",
      kind: "numeric_band",
      sectionAr: "الدخل",
    });
    expect(payload.ruleSchema.factors.map(factor => factor.fieldId)).toEqual(["income"]);
  });

  it("المنتقي في خطوة البرنامج: القالب 3 بطاقة معطّلة لا تستدعي الخادم، واختيار قالب يعطّل التالي حتى الإنشاء، والإنشاء يقرأ المسودة ويفتح الأسئلة", async () => {
    s.detail = detailOf();
    s.fromTemplate.mockResolvedValue({
      policyId: 1,
      versionId: 5,
      versionNumber: 1,
      notices: ["المسار المفوض محجوز: مسودة عادية."],
      message: "حُفظت",
    });
    await openNew();
    const third = screen.getByRole("button", { name: /جدول استحقاق ثم اعتماد/ });
    expect(third.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(third);
    expect(s.fromTemplate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /حالة طارئة بمسار مفوض/ }));
    expect(button("التالي").disabled).toBe(true);
    expect(screen.getByText(/أنشئ المسودة من القالب أولًا/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }), {
      target: { value: "committee_amount_within_cap" },
    });
    fireEvent.change(screen.getByLabelText(/سقف المبلغ بالريال/, FIELD), {
      target: { value: "3000" },
    });
    fireEvent.click(button("أنشئ المسودة من القالب"));
    await waitFor(() => expect(s.fromTemplate).toHaveBeenCalledTimes(1));
    expect(s.fromTemplate.mock.calls[0][0]).toMatchObject({
      supportTypeId: 1,
      templateId: 5,
      params: { benefit: { type: "committee_amount_within_cap", capAmount: 3000 } },
    });
    await waitFor(() => expect(heading()).toContain("الأسئلة"));
    expect(screen.getByText("تعديل مسودة محفوظة")).toBeTruthy();
    // المسودة المنشأة قُرئت من الخادم (اسم المعيار من نسخته).
    goToStep(1);
    expect(nameInput().value).toBe("معيار نفقة");
    expect(screen.queryByTestId("template-picker")).toBeNull();
    goToStep(6);
    expect(screen.getByText(/المسار المفوض محجوز/)).toBeTruthy();
  });
});

describe("إصدار جديد من الساري", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    s.detail = null;
    s.findings = [];
    s.activeVersionId = 4;
    s.copy.mockReset();
    window.history.replaceState({}, "", "/");
  });
  s.fields = catalog;
  const openCriteria = () => {
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
  };

  it("الزر يظهر لمعيار له نسخة سارية وحده، ويستدعي createDraftFromVersion بالسارية ثم يفتح المحرر على المسودة المنسوخة", async () => {
    s.detail = detailOf();
    s.copy.mockResolvedValue({
      policyId: 1,
      versionId: 5,
      versionNumber: 2,
      replayed: false,
      message: "حُفظت",
    });
    openCriteria();
    const copy = screen.getByRole("button", { name: "إصدار جديد من الساري" });
    expect(copy.className).toContain("min-h-11");
    fireEvent.click(copy);
    await waitFor(() => expect(s.copy).toHaveBeenCalledTimes(1));
    expect(s.copy.mock.calls[0][0]).toMatchObject({
      sourceVersionId: 4,
      changeSummary: expect.stringMatching(/.{5,}/),
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    expect(nameInput().value).toBe("معيار نفقة");
    cleanup();
    s.activeVersionId = null;
    openCriteria();
    expect(screen.queryByRole("button", { name: "إصدار جديد من الساري" })).toBeNull();
    expect(screen.getByRole("button", { name: "مسودة جديدة" })).toBeTruthy();
  });

  it("فشل النسخ يعرض السبب ولا يفتح المحرر، وإعادة المحاولة بالمفتاح نفسه", async () => {
    s.detail = detailOf();
    s.copy
      .mockRejectedValueOnce(new Error("نسخة المعيار المراد نسخها غير موجودة."))
      .mockResolvedValue({
        policyId: 1,
        versionId: 5,
        versionNumber: 2,
        replayed: false,
        message: "",
      });
    openCriteria();
    fireEvent.click(screen.getByRole("button", { name: "إصدار جديد من الساري" }));
    expect((await screen.findByRole("alert")).textContent).toContain("غير موجودة");
    expect(screen.queryByRole("dialog", { name: "محرر مسودة المعيار" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "إصدار جديد من الساري" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    expect((s.copy.mock.calls[1][0] as { idempotencyKey: string }).idempotencyKey).toBe(
      (s.copy.mock.calls[0][0] as { idempotencyKey: string }).idempotencyKey
    );
  });
});

describe("fieldSchemaForSave مع الأسئلة", () => {
  const factor = (
    fieldId: string,
    kind: "numeric_band" | "select" = "numeric_band",
    bands: unknown[] = []
  ) =>
    ({
      id: fieldId,
      fieldId,
      label: `عامل ${fieldId}`,
      kind,
      stage: "applicant",
      required: true,
      bands,
    }) as never;
  const question = (id: string, patch: Record<string, unknown> = {}) =>
    ({
      id,
      dictionaryKey: id,
      label: `سؤال ${id}`,
      stage: "applicant",
      required: true,
      answerType: "text",
      sectionAr: "قسم",
      ...patch,
    }) as never;

  it("السؤال بلا عامل يُحفظ كما هو بترتيبه، وبلا أسئلة تبقى حقول العوامل كما كانت", () => {
    const withQuestions = fieldSchemaForSave(
      {
        factors: [factor("income")],
        questions: [
          question("a"),
          question("b", { showWhen: { op: "equals", field: "a", value: "x" } }),
        ],
        requiredDocuments: [],
        fieldBase: null,
        ruleBase: null,
      },
      []
    );
    expect(withQuestions.fields.map(item => item.id)).toEqual(["a", "b", "income"]);
    expect(withQuestions.fields[1]).toMatchObject({
      showWhen: { op: "equals", field: "a", value: "x" },
      sectionAr: "قسم",
    });
    expect(withQuestions.fields[2]).toEqual({
      id: "income",
      dictionaryKey: "income",
      label: "عامل income",
      kind: "numeric_band",
      stage: "applicant",
      required: true,
    });
    const legacy = fieldSchemaForSave(
      { factors: [factor("income")], requiredDocuments: [], fieldBase: null, ruleBase: null },
      []
    );
    expect(legacy.fields).toEqual([
      {
        id: "income",
        dictionaryKey: "income",
        label: "عامل income",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
      },
    ]);
  });

  it("السؤال المربوط بعامل: هويته ونصه ومرحلته ونوعه من العامل، وقسمه وشرط ظهوره وحدوده من سؤاله، وخياراته من الشرائح", () => {
    const bands = [{ id: "b1", label: "إيجار", equals: "rent", score: 0, explanation: "س" }];
    const stale = question("housing", {
      label: "نص قديم",
      stage: "review",
      sectionAr: "السكن",
      showWhen: { op: "equals", field: "x", value: 1 },
      options: [{ id: "stale", labelAr: "قديم" }],
    });
    const saved = fieldSchemaForSave(
      {
        factors: [factor("housing", "select", bands)],
        questions: [stale],
        requiredDocuments: [{ id: "identity", label: "الهوية" }],
        fieldBase: { fields: [{ id: "housing", options: [{ id: "rent", labelAr: "إيجار" }] }] },
        ruleBase: null,
      },
      []
    );
    expect(saved.fields).toHaveLength(1);
    expect(saved.fields[0]).toMatchObject({
      id: "housing",
      label: "عامل housing",
      kind: "select",
      stage: "applicant",
      required: true,
      sectionAr: "السكن",
      showWhen: { op: "equals", field: "x", value: 1 },
    });
    expect(saved.fields[0].options).toEqual([{ id: "rent", labelAr: "إيجار" }]);
    // بلا خيارات معلنة في المحفوظ ولا القاموس: خيارات السؤال القديمة لا تتسرب، فالعامل يملك خياراته (من شرائحه).
    const undeclared = fieldSchemaForSave(
      {
        factors: [factor("housing", "select", bands)],
        questions: [stale],
        requiredDocuments: [],
        fieldBase: null,
        ruleBase: null,
      },
      []
    );
    expect(undeclared.fields[0]).not.toHaveProperty("options");
    expect(saved.requiredDocuments).toEqual([{ id: "identity", label: "الهوية" }]);
  });
});

/**
 * ميزانية الشاشات: وكيل بنيوي في jsdom لا يغني عن قياس ارتفاع الشاشة فعليًا على الجوال. القوائم الطويلة (عوامل القرار وجداول النسخة
 * وأثر الشرائح) تُعرض مطويّة، فلا تحمل أي خطوة أكثر من عدد محدود من الحقول المفتوحة ولو كان للبرنامج ستة عوامل.
 */
describe("الخطوة بما لا يزيد عن ثلاث شاشات جوال (وكيل بنيوي)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    s.detail = null;
    s.findings = [];
    window.history.replaceState({}, "", "/");
  });
  s.fields = catalog;
  /** حقول الإدخال التي لا تقع داخل <details> مطويّ، أي ما يراه المسؤول بلا نقرة. */
  const visibleControls = (root: Element) =>
    Array.from(root.querySelectorAll("input,select,textarea")).filter(control => {
      for (let node = control.parentElement; node && node !== root; node = node.parentElement)
        if (node.tagName === "DETAILS" && !(node as HTMLDetailsElement).open) return false;
      return true;
    }).length;
  /** حقل بحد لمس 44px (مع تسميته وفراغه) يشغل نحو 80px، فثلاث شاشات (طول 844 ناقص الترويسة والشريط) تتسع لنحو 26 حقلًا. */
  const SCREEN_BUDGET_CONTROLS = 26;

  it("برنامج بستة عوامل وجداول: كل خطوة بحقول مفتوحة أقل من الميزانية، والقوائم الطويلة مطويّة", async () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
    };
    rule.factors = rule.factors.map(item => ({
      ...item,
      sourceKey: "nafaqa",
      bands: item.bands.map(band => ({ ...band, explanation: `شرح شريحة ${String(band.label)}` })),
    }));
    const fields = rule.factors
      .filter(item => item.stage !== "committee")
      .map(item => ({
        id: item.fieldId,
        dictionaryKey: item.fieldId,
        label: item.label,
        kind: item.kind,
        stage: item.stage,
        required: true,
        sectionAr: "بيانات",
      }));
    s.detail = detailOf({
      version: {
        ...draftVersion,
        fieldSchema: {
          traceabilityVersion: 1,
          fields,
          requiredDocuments: [{ id: "identity", label: "الهوية" }],
        },
        ruleSchema: rule,
        workflowSchema: { voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } } },
      },
    });
    await openSaved();
    expect(rule.factors.length).toBeGreaterThanOrEqual(6);
    for (const number of [1, 2, 3, 4, 5, 6]) {
      goToStep(number);
      const body = screen.getByTestId("editor-step");
      expect(visibleControls(body), `الخطوة ${number}`).toBeLessThanOrEqual(SCREEN_BUDGET_CONTROLS);
    }
    goToStep(3);
    // خطوة القرار جزآن، وكلٌّ منهما تحت الميزانية وحده.
    showPart(/^العوامل والحد/);
    expect(
      visibleControls(screen.getByTestId("editor-step")),
      "القرار: العوامل والحد"
    ).toBeLessThanOrEqual(SCREEN_BUDGET_CONTROLS);
    showPart(/^الشرائح والأثر/);
    expect(
      visibleControls(screen.getByTestId("editor-step")),
      "القرار: الشرائح والأثر"
    ).toBeLessThanOrEqual(SCREEN_BUDGET_CONTROLS);
    const body = screen.getByTestId("editor-step");
    const factorCards = Array.from(body.querySelectorAll("details")).filter(item =>
      item.textContent?.includes("الشرائح والنطاقات التي تغيّر النقاط")
    );
    expect(factorCards.length).toBeGreaterThanOrEqual(6);
    expect(factorCards.filter(card => card.open)).toEqual([]);
    goToStep(4);
    expect(
      Array.from(screen.getByTestId("table-editor").querySelectorAll("details")).every(
        item => !item.open
      )
    ).toBe(true);
  });
});
