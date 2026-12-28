import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuItemsFor } from "@/components/DashboardLayout";

const create = vi.hoisted(() => ({ mutate: vi.fn(), error: null as null | { message: string } }));
const update = vi.hoisted(() => ({
  mutate: vi.fn(),
  error: null as null | { message: string; data?: unknown },
  onSuccess: null as null | ((data: unknown) => void),
}));
const auth = vi.hoisted(() => ({ roles: ["policy_officer"] as string[] | null }));
const list = vi.hoisted(() => ({
  data: [] as unknown[],
  isLoading: false,
  error: null as null | { message: string },
}));
const starter = vi.hoisted(() => ({
  mutate: vi.fn(),
  onSuccess: null as null | (() => void),
  invalidate: vi.fn(),
}));
const usage = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: false,
  error: null as null | { message: string },
  inputs: [] as unknown[],
  enabled: [] as unknown[],
}));

// درج vaul يحتاج متصفحًا كاملًا؛ يُستبدل بحاوية تعرض المحتوى حين يكون مفتوحًا، فيُختبر منطق الصفحة لا مكتبة الدرج.
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: React.forwardRef<HTMLHeadingElement, { children: React.ReactNode }>(
    ({ children }, ref) => <h2 ref={ref}>{children}</h2>
  ),
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", () => ({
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
    useUtils: () => ({
      policyCatalog: {
        listFieldCards: { invalidate: starter.invalidate },
        listFields: { invalidate: vi.fn() },
        fieldUsage: { invalidate: vi.fn() },
      },
    }),
    policyCatalog: {
      listFieldCards: {
        useQuery: () => ({
          data: list.data,
          isLoading: list.isLoading,
          error: list.error,
          refetch: vi.fn(),
        }),
      },
      fieldUsage: {
        useQuery: (input: unknown, options?: { enabled?: boolean }) => {
          usage.inputs.push(input);
          usage.enabled.push(options?.enabled);
          return options?.enabled === false
            ? { data: undefined, isLoading: false, error: null }
            : { data: usage.data, isLoading: usage.isLoading, error: usage.error };
        },
      },
      bootstrapStarterFields: {
        useMutation: (options?: { onSuccess?: () => void }) => {
          starter.onSuccess = options?.onSuccess ?? null;
          return { mutate: starter.mutate, isPending: false, error: null };
        },
      },
      createField: {
        useMutation: () => ({ mutate: create.mutate, isPending: false, error: create.error }),
      },
      updateField: {
        useMutation: (options?: { onSuccess?: (data: unknown) => void }) => {
          // الخطأ يظهر بعد محاولة الحفظ ويزول بـ reset كما في react-query.
          const [failed, setFailed] = React.useState<unknown>(null);
          update.onSuccess = options?.onSuccess ?? null;
          return {
            mutate: (payload: unknown) => {
              update.mutate(payload);
              if (update.error) setFailed(update.error);
            },
            reset: () => setFailed(null),
            isPending: false,
            error: failed,
          };
        },
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.roles ? { id: 3, role: "staff", roles: auth.roles, name: "مستخدم" } : null,
    loading: false,
    isAuthenticated: Boolean(auth.roles),
    logout: vi.fn(),
  }),
}));

import DictionaryManagement from "@/pages/DictionaryManagement";

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  key: "monthlyIncome",
  name: "إجمالي الدخل الشهري",
  description: "الدخل الشهري المعتمد.",
  kind: "numeric_band",
  unitLabel: "ريال شهريًا",
  defaultStage: "applicant",
  options: null,
  valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR" },
  subject: null,
  card: null,
  effectiveAnswerType: "money",
  ...over,
});
const choiceRow = (over: Record<string, unknown> = {}) =>
  row({
    id: 2,
    key: "housingType",
    name: "نوع السكن",
    description: "وضع سكن الأسرة.",
    kind: "select",
    unitLabel: null,
    valueSchema: null,
    effectiveAnswerType: "single_choice",
    options: [
      { id: "owned", labelAr: "ملك" },
      { id: "rented", labelAr: "إيجار" },
    ],
    ...over,
  });
const usageOf = (over: Record<string, unknown> = {}) => ({
  key: "housingType",
  publishedCount: 1,
  retiredCount: 0,
  draftCount: 2,
  versions: [
    {
      versionId: 10,
      policyId: 1,
      policyName: "دعم الأسر",
      versionNumber: 3,
      status: "published",
      fields: ["housingType"],
      factors: [],
      conditions: ["c1"],
      mappings: 0,
      other: [],
    },
    {
      versionId: 11,
      policyId: 1,
      policyName: "دعم الأسر",
      versionNumber: 4,
      status: "draft",
      fields: ["housingType"],
      factors: [],
      conditions: [],
      mappings: 0,
      other: [],
    },
  ],
  ...over,
});

const openCreate = () => fireEvent.click(screen.getByRole("button", { name: "إضافة مفهوم جديد" }));
const sheet = () => within(screen.getByRole("dialog"));
const type = (label: string, value: string) =>
  fireEvent.change(sheet().getByLabelText(label), { target: { value } });
const fillBasics = () => {
  type("اسم المعلومة العربية", "قيمة الإيجار");
  type("ما المقصود بهذه المعلومة؟", "قيمة الإيجار المثبتة بعقد ساري.");
};

describe("صفحة قاموس المفاهيم", () => {
  afterEach(() => {
    cleanup();
    auth.roles = ["policy_officer"];
    list.data = [];
    list.isLoading = false;
    list.error = null;
    usage.data = undefined;
    usage.isLoading = false;
    usage.error = null;
    usage.inputs = [];
    usage.enabled = [];
    create.mutate.mockClear();
    create.error = null;
    update.mutate.mockClear();
    update.error = null;
    update.onSuccess = null;
  });

  it("تعرض المفاهيم بنوع الإجابة بالعربية والوحدة والمرحلة والحساسية دون رموز داخلية", () => {
    list.data = [
      row({ card: { sensitivity: "sensitive", purposeAr: "نقدّر الاحتياج." } }),
      choiceRow({ defaultStage: "review", card: { sensitivity: "normal" } }),
      row({
        id: 3,
        key: "committeeVote",
        name: "نتيجة التصويت",
        kind: "human_judgment",
        effectiveAnswerType: null,
        valueSchema: null,
        defaultStage: "committee",
      }),
    ];
    const { container } = render(<DictionaryManagement />);
    expect(screen.getByText("إجمالي الدخل الشهري")).toBeTruthy();
    expect(screen.getByText("مبلغ مالي")).toBeTruthy();
    expect(screen.getByText("اختيار من قائمة (واحد)")).toBeTruthy();
    expect(screen.getByText("تقدير بشري")).toBeTruthy();
    expect(screen.getAllByText("ريال شهريًا").length).toBeGreaterThan(0);
    expect(screen.getByText("دارس الحالة يتحقق")).toBeTruthy();
    expect(screen.getByText("حساسة")).toBeTruthy();
    expect(screen.getByText("ملك، إيجار")).toBeTruthy();
    expect(container.textContent).not.toMatch(
      /monthlyIncome|housingType|single_choice|numeric_band/
    );
  });

  it("تعرض حالة التحميل والخطأ والفراغ", () => {
    list.isLoading = true;
    const first = render(<DictionaryManagement />);
    expect(screen.getByText("جارٍ تحميل المفاهيم…")).toBeTruthy();
    first.unmount();
    list.isLoading = false;
    list.error = { message: "تعذر تحميل القاموس." };
    const second = render(<DictionaryManagement />);
    expect(screen.getByRole("alert").textContent).toContain("تعذر تحميل القاموس.");
    second.unmount();
    list.error = null;
    render(<DictionaryManagement />);
    expect(screen.getByText("لا مفاهيم في القاموس بعد.")).toBeTruthy();
  });

  it("القاموس الفارغ: من يديره يهيئه بزر واحد ثم تُعاد قراءة القائمة، ومن يقرأه فقط لا يرى الزر", () => {
    list.data = [];
    const manager = render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تهيئة القاموس الأساسي" }));
    expect(starter.mutate).toHaveBeenCalledTimes(1);
    starter.onSuccess?.();
    expect(starter.invalidate).toHaveBeenCalled();
    manager.unmount();
    auth.roles = ["auditor"];
    render(<DictionaryManagement />);
    expect(screen.getByText("لا مفاهيم في القاموس بعد.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تهيئة القاموس الأساسي" })).toBeNull();
  });

  it("الإضافة من درج سفلي: زرها الرئيسي في شريط ثابت ولا حقل رمز تقني", () => {
    render(<DictionaryManagement />);
    expect(screen.getByTestId("action-bar")).toBeTruthy();
    openCreate();
    expect(sheet().queryByLabelText(/رمز/)).toBeNull();
    const submit = sheet().getByRole("button", {
      name: "إضافة المفهوم إلى القاموس",
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("ينقص");
    expect(
      sheet()
        .getAllByRole("option")
        .map(option => option.textContent)
    ).toEqual(
      expect.arrayContaining([
        "نص حر",
        "عدد صحيح",
        "مبلغ مالي",
        "نسبة مئوية",
        "تاريخ",
        "اختيار من قائمة (واحد)",
        "اختيار متعدد",
        "قائمة بنود متكررة",
        "مرفق",
        "قيمة تُحسب تلقائيًا",
      ])
    );
  });

  const nonSchemaTypes = ["repeating", "attachment", "derived"] as const;
  it.each(nonSchemaTypes)("تنشئ مفهومًا من النوع %s بلا شكل قيمة", answerType => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", answerType);
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    const payload = create.mutate.mock.calls[0][0];
    expect(payload).toMatchObject({ answerType, defaultStage: "applicant" });
    expect(payload).not.toHaveProperty("valueSchema");
    expect(payload).not.toHaveProperty("options");
    expect(payload).not.toHaveProperty("key");
    expect(payload).not.toHaveProperty("card");
  });

  it("تنشئ مفهوم تاريخ ونص بشكل قيمة مطابق", () => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "date");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      answerType: "date",
      valueSchema: { type: "date" },
    });
    cleanup();
    create.mutate.mockClear();
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "text");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      answerType: "text",
      valueSchema: { type: "text" },
    });
  });

  it("تنشئ مفهوم عدد صحيح بحدود، ومبلغًا ماليًا بعملة ومنزلتين افتراضيًا، ونسبة", () => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "integer");
    type("أقل قيمة", "0");
    type("أعلى قيمة", "20");
    expect(sheet().queryByLabelText("عدد المنازل العشرية")).toBeNull();
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      answerType: "integer",
      valueSchema: { type: "integer", min: 0, max: 20 },
    });
    cleanup();
    create.mutate.mockClear();
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "money");
    type("أقل قيمة", "0");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      answerType: "money",
      valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR" },
    });
    cleanup();
    create.mutate.mockClear();
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "percent");
    type("أقل قيمة", "0");
    type("أعلى قيمة", "100");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      answerType: "percent",
      valueSchema: { type: "decimal", min: 0, max: 100, precision: 0 },
    });
  });

  it("يمنع أدنى أكبر من الأعلى", () => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "integer");
    type("أقل قيمة", "9");
    type("أعلى قيمة", "3");
    expect(
      (sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("الحد الأدنى أكبر من الأعلى");
  });

  it("الاختيار من واحد ومتعدد يحتاج خيارات بمعرّفات تلقائية صالحة وخيار «أخرى»", () => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "single_choice");
    const submit = () =>
      sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("خيار واحد على الأقل");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار" }));
    expect(submit().disabled).toBe(true);
    fireEvent.change(sheet().getByLabelText("نص الخيار 1"), { target: { value: "ملك" } });
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار «أخرى (حدد)»" }));
    expect(sheet().queryByRole("button", { name: "إضافة خيار «أخرى (حدد)»" })).toBeNull();
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار" }));
    fireEvent.change(sheet().getByLabelText("نص الخيار 2"), { target: { value: "إيجار" } });
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    const payload = create.mutate.mock.calls[0][0] as {
      answerType: string;
      options: Array<{ id: string; labelAr: string; isOther?: boolean }>;
    };
    expect(payload.answerType).toBe("single_choice");
    expect(payload.options.map(option => option.labelAr)).toEqual(["ملك", "إيجار", "أخرى (حدد)"]);
    for (const option of payload.options) expect(option.id).toMatch(/^[a-z][a-zA-Z0-9_]{0,63}$/);
    expect(new Set(payload.options.map(option => option.id)).size).toBe(3);
    expect(payload.options[2]).toMatchObject({ id: "other", isOther: true });
    expect(payload).not.toHaveProperty("valueSchema");
    cleanup();
    create.mutate.mockClear();
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "multi_choice");
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار" }));
    fireEvent.change(sheet().getByLabelText("نص الخيار 1"), { target: { value: "راتب" } });
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({ answerType: "multi_choice" });
  });

  it("يرسل الموضوع وبطاقة الحقل كاملة، ولا يرسل بطاقة إن تُركت فارغة", () => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", "money");
    type("الوحدة إن وجدت", "ريال شهريًا");
    type("موضوع المعلومة", "household");
    type("من يتعامل معها عادة؟", "review");
    type("لماذا نسأل عنها؟", "لتقدير الاحتياج.");
    type("من أين تأتي القيمة؟", "عقد الإيجار");
    type("من يرى القيمة؟", "دارس الحالة");
    type("كيف يصحح المتقدم خطأ فيها؟", "برفع عقد جديد");
    type("حساسية البيانات", "normal");
    type("مدة صلاحية القيمة بالأيام", "365");
    // زر «؟» يحمل اسم الحقل في وصفه («ما «تُعبأ مسبقًا…»؟»)، فيُطلب الخيار بدوره خانةَ اختيار.
    fireEvent.click(sheet().getByRole("checkbox", { name: /تُعبأ مسبقًا/ }));
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate.mock.calls[0][0]).toMatchObject({
      name: "قيمة الإيجار",
      unitLabel: "ريال شهريًا",
      subject: "household",
      defaultStage: "review",
      card: {
        purposeAr: "لتقدير الاحتياج.",
        sourceAr: "عقد الإيجار",
        audienceAr: "دارس الحالة",
        correctionAr: "برفع عقد جديد",
        sensitivity: "normal",
        prefillable: true,
        validityDays: 365,
      },
    });
  });

  it("يعرض رسالة الخادم عند فشل الإضافة", () => {
    create.error = { message: "يوجد مفهوم أو رمز داخلي مطابق بالفعل." };
    render(<DictionaryManagement />);
    openCreate();
    expect(sheet().getByRole("alert").textContent).toContain("يوجد مفهوم");
  });

  it("التعديل: السبب إلزامي، ويرسل الاسم الجديد مع معرّف المفهوم ومفتاح منع التكرار", () => {
    list.data = [row()];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    const submit = () => sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("سبب التعديل");
    type("اسم المعلومة العربية", "إجمالي دخل الأسرة الشهري");
    type("سبب التعديل (يُسجَّل في التدقيق)", "قصير");
    expect(submit().disabled).toBe(true);
    type("سبب التعديل (يُسجَّل في التدقيق)", "مطابقة النموذج الورقي المعتمد");
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    const payload = update.mutate.mock.calls[0][0];
    expect(payload).toMatchObject({
      fieldId: 1,
      name: "إجمالي دخل الأسرة الشهري",
      reason: "مطابقة النموذج الورقي المعتمد",
    });
    expect(typeof payload.idempotencyKey).toBe("string");
    // لم يُلمس شكل القيمة ولا البطاقة ولا الخيارات: لا تُرسل فلا يتغير المعنى بصمت
    for (const untouched of ["valueSchema", "card", "options", "answerType"])
      expect(payload).not.toHaveProperty(untouched);
  });

  it("التعديل: يعرض تصنيف العرض مقابل المعنى والمسودات المتأثرة بعد الحفظ", () => {
    list.data = [choiceRow()];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("اسم المعلومة العربية", "نوع سكن الأسرة");
    type("سبب التعديل (يُسجَّل في التدقيق)", "توحيد التسمية مع النموذج");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    React.act(() =>
      update.onSuccess?.({
        changed: true,
        display: ["name"],
        meaning: [],
        addedOptions: [],
        removedOptions: [],
        affectedDrafts: [],
      })
    );
    const feedback = sheet()
      .getAllByRole("status")
      .map(node => node.textContent)
      .join(" ");
    expect(feedback).toContain("تعديل عرض");
    expect(feedback).toContain("الاسم");
    expect(feedback).not.toContain("تعديل معنى");
    React.act(() =>
      update.onSuccess?.({
        changed: true,
        display: [],
        meaning: ["description", "card.sensitivity"],
        addedOptions: ["x"],
        removedOptions: [],
        affectedDrafts: [usageOf().versions[1]],
      })
    );
    const second = sheet()
      .getAllByRole("status")
      .map(node => node.textContent)
      .join(" ");
    expect(second).toContain("تعديل معنى");
    expect(second).toContain("المقصود بالمعلومة");
    expect(second).toContain("حساسية البيانات");
    expect(second).toContain("دعم الأسر");
    expect(second).toContain("مسودة");
    expect(second).not.toMatch(/card\.sensitivity|description/);
    React.act(() =>
      update.onSuccess?.({
        changed: false,
        display: [],
        meaning: [],
        addedOptions: [],
        removedOptions: [],
        affectedDrafts: [],
      })
    );
    expect(sheet().getByText("لم يتغير شيء في المفهوم.")).toBeTruthy();
  });

  it("التعديل: تعارض المعنى يعرض النسخ المستعملة ويمنع إعادة المحاولة", () => {
    list.data = [choiceRow()];
    update.error = {
      message:
        "لا يمكن تعديل معنى المفهوم «نوع السكن» (description، answerType، valueSchema، card.sensitivity) لأن 1 نسخة غير مسودة تستعمله.",
      data: { fieldUsage: usageOf() },
    };
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("ما المقصود بهذه المعلومة؟", "تعريف جديد مختلف للمفهوم كله");
    type("سبب التعديل (يُسجَّل في التدقيق)", "محاولة تغيير المعنى");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    const alert = sheet().getByRole("alert");
    expect(alert.textContent).toContain("لا يمكن تعديل معنى المفهوم");
    expect(alert.textContent).toContain("نسخة منشورة أو متقاعدة تستعمله");
    expect(alert.textContent).toContain("أنشئ مفهومًا جديدًا");
    expect(alert.textContent).not.toMatch(/description|answerType|valueSchema|card\./);
    expect(alert.textContent).toContain("دعم الأسر — نسخة 3");
    expect(alert.textContent).toContain("منشورة");
    expect(alert.textContent).toContain("1 شرط");
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("التعديل: يزول التعارض عند تغيير النموذج أو السبب فيُفتح الحفظ من جديد", () => {
    list.data = [choiceRow()];
    update.error = { message: "لا يمكن تعديل معنى المفهوم.", data: { fieldUsage: usageOf() } };
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("ما المقصود بهذه المعلومة؟", "تعريف جديد مختلف للمفهوم كله");
    type("سبب التعديل (يُسجَّل في التدقيق)", "محاولة تغيير المعنى");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(true);
    type("اسم المعلومة العربية", "نوع السكن المعدل");
    expect(sheet().queryByRole("alert")).toBeNull();
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(false);
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(true);
    type("سبب التعديل (يُسجَّل في التدقيق)", "سبب آخر بعد الرفض");
    expect(sheet().queryByRole("alert")).toBeNull();
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("التعديل: إضافة خيار تطلب تأكيدًا يذكر عدد المسودات المتأثرة ثم ترسل القائمة كاملة", () => {
    list.data = [choiceRow()];
    usage.data = usageOf();
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(sheet().getByText(/منشورة: 1، متقاعدة: 0، مسودات: 2/)).toBeTruthy();
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار" }));
    fireEvent.change(sheet().getByLabelText("نص الخيار 3"), { target: { value: "سكن حكومي" } });
    type("سبب التعديل (يُسجَّل في التدقيق)", "إضافة خيار ناقص في النموذج");
    const submit = () => sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("تأكيد أثر الخيارات الجديدة");
    const confirm = sheet().getByRole("checkbox", { name: /2 مسودة/ });
    fireEvent.click(confirm);
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    const payload = update.mutate.mock.calls[0][0] as {
      options: Array<{ id: string; labelAr: string }>;
    };
    expect(payload.options.map(option => option.labelAr)).toEqual(["ملك", "إيجار", "سكن حكومي"]);
    expect(payload.options.slice(0, 2).map(option => option.id)).toEqual(["owned", "rented"]);
  });

  it("التعديل: تغيير حساسية البطاقة يرسل البطاقة وحدها، ومسح كل نصوصها يرسل null", () => {
    list.data = [row({ card: { purposeAr: "نقدّر الاحتياج.", sensitivity: "personal" } })];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("حساسية البيانات", "sensitive");
    type("سبب التعديل (يُسجَّل في التدقيق)", "رفع مستوى الحساسية");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(update.mutate.mock.calls[0][0]).toMatchObject({
      card: { purposeAr: "نقدّر الاحتياج.", sensitivity: "sensitive" },
    });
    cleanup();
    update.mutate.mockClear();
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("لماذا نسأل عنها؟", "");
    type("حساسية البيانات", "");
    type("سبب التعديل (يُسجَّل في التدقيق)", "إلغاء البطاقة");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(update.mutate.mock.calls[0][0]).toMatchObject({ card: null });
  });

  it("التعديل: تغيير حدود القيمة يرسل valueSchema الجديد", () => {
    list.data = [row()];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أعلى قيمة", "500000");
    type("سبب التعديل (يُسجَّل في التدقيق)", "وضع سقف معقول");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(update.mutate.mock.calls[0][0]).toMatchObject({
      valueSchema: { type: "decimal", min: 0, max: 500000, precision: 2, currency: "SAR" },
    });
  });

  it("التعديل: تغيير حد واحد يحفظ بقية مفاتيح شكل القيمة (الفترة وغيرها)", () => {
    list.data = [
      row({
        valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR", period: "monthly" },
      }),
    ];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أعلى قيمة", "500000");
    type("سبب التعديل (يُسجَّل في التدقيق)", "وضع سقف معقول");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(update.mutate.mock.calls[0][0].valueSchema).toEqual({
      type: "decimal",
      min: 0,
      max: 500000,
      precision: 2,
      currency: "SAR",
      period: "monthly",
    });
  });

  it("التعديل: مسح الحد الأدنى يزيله من شكل القيمة مع بقاء بقية المفاتيح", () => {
    list.data = [
      row({
        valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR", period: "monthly" },
      }),
    ];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أقل قيمة", "");
    type("سبب التعديل (يُسجَّل في التدقيق)", "إزالة الحد الأدنى");
    fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
    expect(update.mutate.mock.calls[0][0].valueSchema).toEqual({
      type: "decimal",
      precision: 2,
      currency: "SAR",
      period: "monthly",
    });
  });

  const REASON = "سبب التعديل (يُسجَّل في التدقيق)";
  const saveEdit = () => fireEvent.click(sheet().getByRole("button", { name: "حفظ التعديل" }));
  const okResult = {
    changed: true,
    display: [],
    meaning: [],
    addedOptions: [],
    removedOptions: [],
    affectedDrafts: [],
  };

  it("التعديل: حفظان متتاليان في الدرج نفسه يقارن الثاني بما حُفظ لا بالصف القديم (الحساسية)", () => {
    list.data = [row({ card: { purposeAr: "نقدّر الاحتياج.", sensitivity: "normal" } })];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("حساسية البيانات", "sensitive");
    type(REASON, "رفع مستوى الحساسية");
    saveEdit();
    expect(update.mutate.mock.calls[0][0]).toMatchObject({ card: { sensitivity: "sensitive" } });
    React.act(() => update.onSuccess?.(okResult));
    type("حساسية البيانات", "normal");
    type(REASON, "إعادة المستوى بعد المراجعة");
    saveEdit();
    expect(update.mutate.mock.calls[1][0]).toMatchObject({ card: { sensitivity: "normal" } });
  });

  it("التعديل: إضافة خيار ثم حفظه ثم حذفه يرسل القائمة بدونه ولا يطلب تأكيدًا", () => {
    list.data = [choiceRow()];
    usage.data = usageOf();
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    fireEvent.click(sheet().getByRole("button", { name: "إضافة خيار" }));
    fireEvent.change(sheet().getByLabelText("نص الخيار 3"), { target: { value: "سكن حكومي" } });
    type(REASON, "إضافة خيار ناقص في النموذج");
    fireEvent.click(sheet().getByRole("checkbox", { name: /2 مسودة/ }));
    saveEdit();
    expect((update.mutate.mock.calls[0][0] as { options: unknown[] }).options).toHaveLength(3);
    React.act(() => update.onSuccess?.({ ...okResult, addedOptions: ["x"] }));
    fireEvent.click(sheet().getByRole("button", { name: "حذف الخيار 3" }));
    type(REASON, "تراجع عن الخيار المضاف");
    expect(sheet().queryByRole("checkbox", { name: /أؤكد المتابعة/ })).toBeNull();
    const submit = sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    const second = update.mutate.mock.calls[1][0] as { options: Array<{ labelAr: string }> };
    expect(second.options.map(option => option.labelAr)).toEqual(["ملك", "إيجار"]);
  });

  it("التعديل: حد مكتوب بأرقام عربية يُحفظ رقمًا", () => {
    list.data = [row({ valueSchema: { type: "decimal", min: 0, precision: 2, currency: "SAR" } })];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أعلى قيمة", "١٠٠");
    type(REASON, "وضع سقف معقول");
    saveEdit();
    expect(update.mutate.mock.calls[0][0].valueSchema).toMatchObject({ min: 0, max: 100 });
    cleanup();
    update.mutate.mockClear();
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أعلى قيمة", "۲۵٫۵");
    type(REASON, "وضع سقف معقول");
    saveEdit();
    expect(update.mutate.mock.calls[0][0].valueSchema).toMatchObject({ max: 25.5 });
  });

  it("حد غير رقمي يمنع الحفظ برسالة عربية ولا يحذف الحد القائم", () => {
    list.data = [
      row({ valueSchema: { type: "decimal", min: 0, max: 900, precision: 2, currency: "SAR" } }),
    ];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type("أعلى قيمة", "abc");
    type(REASON, "محاولة حد خاطئ");
    expect(
      (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain("أعلى قيمة");
    saveEdit();
    expect(update.mutate).not.toHaveBeenCalled();
  });

  const blockedCreate = (label: string, value: string, expected: string, answerType = "money") => {
    render(<DictionaryManagement />);
    openCreate();
    fillBasics();
    type("شكل الإجابة", answerType);
    type(label, value);
    expect(
      (sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(sheet().getByRole("status").textContent).toContain(expected);
    fireEvent.click(sheet().getByRole("button", { name: "إضافة المفهوم إلى القاموس" }));
    expect(create.mutate).not.toHaveBeenCalled();
  };
  it("يمنع منازل عشرية خارج 0-6 برسالة عربية", () =>
    blockedCreate("عدد المنازل العشرية", "9", "عدد المنازل العشرية"));
  it("يمنع عملة ليست ثلاثة أحرف لاتينية برسالة عربية", () =>
    blockedCreate("العملة", "ريال", "العملة"));
  it("يمنع مدة صلاحية غير صحيحة برسالة عربية", () =>
    blockedCreate("مدة صلاحية القيمة بالأيام", "1.5", "مدة الصلاحية", "text"));
  it("التعديل: مدة صلاحية كسرية أو تتجاوز 36500 تمنع الحفظ", () => {
    list.data = [row()];
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    type(REASON, "تعديل مدة الصلاحية");
    for (const bad of ["1.5", "36501", "0"]) {
      type("مدة صلاحية القيمة بالأيام", bad);
      expect(
        (sheet().getByRole("button", { name: "حفظ التعديل" }) as HTMLButtonElement).disabled
      ).toBe(true);
    }
    saveEdit();
    expect(update.mutate).not.toHaveBeenCalled();
  });

  it("سجل الاستعمال: زر في كل بطاقة يفتح النسخ والحقول والشروط عبر fieldUsage", () => {
    list.data = [choiceRow()];
    usage.data = usageOf();
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "أين يُستعمل" }));
    expect(usage.inputs).toContainEqual({ key: "housingType" });
    expect(sheet().getByText(/دعم الأسر — نسخة 3/)).toBeTruthy();
    expect(sheet().getByText(/دعم الأسر — نسخة 4/)).toBeTruthy();
    expect(sheet().getByText(/1 سؤال، 1 شرط/)).toBeTruthy();
    expect(sheet().getByText(/منشورة: 1، متقاعدة: 0، مسودات: 2/)).toBeTruthy();
  });

  it("سجل الاستعمال: حالات الفراغ والتحميل والخطأ", () => {
    list.data = [choiceRow()];
    usage.data = usageOf({ versions: [], publishedCount: 0, draftCount: 0 });
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "أين يُستعمل" }));
    expect(sheet().getByText("لا تستعمل أي نسخة سياسة هذا المفهوم بعد.")).toBeTruthy();
    cleanup();
    usage.isLoading = true;
    usage.data = undefined;
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "أين يُستعمل" }));
    expect(sheet().getByText("جارٍ تحميل سجل الاستعمال…")).toBeTruthy();
    cleanup();
    usage.isLoading = false;
    usage.error = { message: "تعذر تحميل السجل." };
    render(<DictionaryManagement />);
    fireEvent.click(screen.getByRole("button", { name: "أين يُستعمل" }));
    expect(sheet().getByRole("alert").textContent).toContain("تعذر تحميل السجل.");
  });

  it("من يقرأ السياسات فقط: قائمة وسجل استعمال بلا إضافة ولا تعديل ولا شريط إجراء", () => {
    auth.roles = ["researcher"];
    list.data = [row({ card: { sensitivity: "personal" } })];
    render(<DictionaryManagement />);
    expect(screen.getByText("إجمالي الدخل الشهري")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "إضافة مفهوم جديد" })).toBeNull();
    expect(screen.queryByRole("button", { name: "تعديل" })).toBeNull();
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.getByRole("button", { name: "أين يُستعمل" })).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("لمسؤول السياسة");
    expect(create.mutate).not.toHaveBeenCalled();
  });

  it("تمنع من لا يحمل قراءة السياسات ولا إدارة القاموس", () => {
    auth.roles = ["finance"];
    list.data = [row()];
    render(<DictionaryManagement />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("إجمالي الدخل الشهري")).toBeNull();
    expect(screen.queryByRole("button", { name: "إضافة مفهوم جديد" })).toBeNull();
  });

  it("بطاقات لا جداول، وكل الأزرار وحقول الإدخال بحجم لمس لا يقل عن 44 بكسل", () => {
    list.data = [choiceRow({ card: { purposeAr: "نص" } })];
    usage.data = usageOf();
    const { container } = render(<DictionaryManagement />);
    expect(container.querySelector("table")).toBeNull();
    for (const button of Array.from(container.querySelectorAll("main button")))
      expect(button.className).toContain("min-h-11");
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    for (const button of Array.from(sheet().getAllByRole("button")))
      expect(button.className).toContain("min-h-11");
    for (const control of Array.from(
      screen.getByRole("dialog").querySelectorAll("input:not([type=checkbox]), select, textarea")
    ))
      expect(control.className).toContain("min-h-11");
  });

  it("القائمة الجانبية تعرض «قاموس المفاهيم» لمن يقرأ السياسات أو يدير القاموس", () => {
    const labels = (roles: string[]) =>
      menuItemsFor({ id: 1, role: "staff", roles } as never).map(item => item.label);
    expect(labels(["policy_officer"])).toContain("قاموس المفاهيم");
    expect(labels(["researcher"])).toContain("قاموس المفاهيم");
    expect(labels(["finance"])).not.toContain("قاموس المفاهيم");
  });
});
