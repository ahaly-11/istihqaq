import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * منتقي القوالب. القالب 3 بطاقة aria-disabled تقبل التركيز وتعرض سببها ولا تستدعي الخادم أبدًا؛ والقوالب القابلة للإنشاء
 * تجمع كل ما يمنع غيابُه الحفظ قبل الإنشاء (فلا قيمة مخترعة: لا حد 60 ولا مبلغ ولا سقف)، ثم createFromTemplate بمفتاح منع تكرار يثبت عند الفشل.
 */
const api = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    criteria: {
      createFromTemplate: {
        useMutation: () => ({ mutateAsync: api.create, isPending: false, error: null }),
      },
    },
  },
}));

import {
  TemplatePicker,
  emptyTemplateForm,
  templateFormIssue,
  templateParamsFromForm,
  type StartChoice,
  type TemplateCreated,
} from "@/components/programEditor/TemplatePicker";
import { PROGRAM_TEMPLATES, TEMPLATE_3_DISABLED_REASON_AR } from "@shared/programTemplates";
import type { DictionaryRow } from "@/lib/programEditor";

const dictionary: DictionaryRow[] = [
  {
    key: "monthlyIncome",
    name: "إجمالي الدخل الشهري",
    kind: "numeric_band",
    defaultStage: "applicant",
    valueSchema: { type: "decimal", currency: "SAR", precision: 2 },
  },
  {
    key: "housingType",
    name: "نوع السكن",
    kind: "select",
    defaultStage: "applicant",
    options: [
      { id: "rent", labelAr: "إيجار" },
      { id: "owned", labelAr: "ملك" },
    ],
  },
  {
    key: "city",
    name: "المدينة",
    kind: "numeric_band",
    answerType: "text",
    defaultStage: "applicant",
  },
];
const onCreated = vi.fn<(created: TemplateCreated) => void>();
function Host({
  initial = "blank" as StartChoice,
  name = "برنامج جديد",
  changeSummary = "إنشاء من قالب",
}: {
  initial?: StartChoice;
  name?: string;
  changeSummary?: string;
}) {
  const [value, setValue] = useState<StartChoice>(initial);
  return (
    <TemplatePicker
      value={value}
      onChange={setValue}
      supportTypeId={1}
      policyId={null}
      name={name}
      changeSummary={changeSummary}
      dictionary={dictionary}
      onCreated={onCreated}
    />
  );
}
const card = (title: RegExp | string) => screen.getByRole("button", { name: title });
const create = () =>
  screen.getByRole("button", { name: "أنشئ المسودة من القالب" }) as HTMLButtonElement;

describe("منتقي القوالب", () => {
  afterEach(() => {
    cleanup();
    api.create.mockReset();
    onCreated.mockReset();
  });

  it("خمس بطاقات للقوالب وبطاقة المسودة الفارغة، بحد لمس 44px وبلا استدعاء للخادم عند العرض", () => {
    render(<Host />);
    for (const template of PROGRAM_TEMPLATES)
      expect(screen.getByText(template.titleAr)).toBeTruthy();
    expect(screen.getByText("مسودة فارغة")).toBeTruthy();
    // زر «؟» بجانب «كيف تبدأ؟» ليس بطاقة قالب (حده 44px من h-11 وw-11 في HelpTip).
    const cards = screen
      .getAllByRole("button")
      .filter(button => button.dataset.testid !== "help-tip");
    expect(cards).toHaveLength(6);
    for (const item of cards) expect(item.className).toContain("min-h-11");
    expect(card(/مسودة فارغة/).getAttribute("aria-pressed")).toBe("true");
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.queryByTestId("template-params")).toBeNull();
  });

  it("القالب 3 معطّل: aria-disabled وقابل للتركيز وبحد لمس ويعرض سببه، ولا يستدعي createFromTemplate ولا يغيّر الاختيار", () => {
    render(<Host />);
    const disabled = card(/جدول استحقاق ثم اعتماد/);
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    expect(disabled.hasAttribute("disabled")).toBe(false);
    expect(disabled.className).toContain("min-h-11");
    expect(disabled.tabIndex).toBe(0);
    disabled.focus();
    expect(document.activeElement).toBe(disabled);
    expect(disabled.textContent).toContain(TEMPLATE_3_DISABLED_REASON_AR);
    expect(
      document.getElementById(disabled.getAttribute("aria-describedby") ?? "")?.textContent
    ).toContain("غير متاح بعد");
    fireEvent.click(disabled);
    fireEvent.keyDown(disabled, { key: "Enter" });
    expect(api.create).not.toHaveBeenCalled();
    expect(card(/مسودة فارغة/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("template-params")).toBeNull();
  });

  it("القالب 5 يعرض تنبيه أن التفويض بالقرار غير متاح بعد، ولا حد نقاط في الشروط واللجنة", () => {
    render(<Host />);
    expect(card(/حالة طارئة بمسار مفوض/).textContent).toContain(
      "التفويض بالقرار دون لجنة غير متاح بعد"
    );
    fireEvent.click(card(/حالة طارئة بمسار مفوض/));
    expect(screen.queryByLabelText(/النقاط المطلوبة للقبول/)).toBeNull();
  });

  it("القالب 1: لا حد ولا عامل ولا مبلغ مفترض؛ الإنشاء معطّل بسببه حتى يكتمل المدخل، ثم يُرسل مدخل المسؤول وحده بمفتاح", async () => {
    api.create.mockResolvedValue({
      policyId: 7,
      versionId: 21,
      versionNumber: 1,
      notices: [],
      message: "حُفظت",
    });
    render(<Host />);
    fireEvent.click(card(/نقاط ثم مبلغ/));
    // «النقاط المطلوبة للقبول» (المسرد). واسم زر «؟» يطابق التعبير المرن أيضًا، فالبحث مقصور على الخانة نفسها.
    expect(
      (screen.getByLabelText(/النقاط المطلوبة للقبول/, { selector: "input" }) as HTMLInputElement)
        .value
    ).toBe("");
    expect(screen.queryAllByDisplayValue("60")).toEqual([]);
    expect(create().disabled).toBe(true);
    expect(screen.getByRole("note").textContent).toContain("اكتب «النقاط المطلوبة للقبول»");
    // الحد، ثم العامل وشرائحه، ثم المنفعة: كلها من المسؤول.
    fireEvent.change(screen.getByLabelText(/النقاط المطلوبة للقبول/, { selector: "input" }), {
      target: { value: "٥٥" },
    });
    fireEvent.change(screen.getByLabelText("أول عامل للنقاط (من القاموس)"), {
      target: { value: "monthlyIncome" },
    });
    expect(screen.getByRole("note").textContent).toContain("نقاط");
    fireEvent.change(screen.getByLabelText("اسم الشريحة 1"), { target: { value: "أقل من ألف" } });
    fireEvent.change(screen.getByLabelText("من (يشمل) — شريحة 1"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("إلى أقل من — شريحة 1"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("النقاط (شريحة 1)"), { target: { value: "60" } });
    expect(screen.getByRole("note").textContent).toContain("حدد نوع المنفعة");
    fireEvent.change(screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }), {
      target: { value: "fixed" },
    });
    expect(create().disabled).toBe(true);
    expect(screen.getByRole("note").textContent).toContain("حدد المبلغ الثابت");
    fireEvent.change(screen.getByLabelText("المبلغ الثابت بالريال"), { target: { value: "700" } });
    expect(create().disabled).toBe(false);
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const sent = api.create.mock.calls[0][0] as Record<string, unknown> & {
      params: Record<string, unknown> & {
        factors: Array<Record<string, unknown> & { bands: unknown[] }>;
      };
    };
    expect(sent).toMatchObject({
      supportTypeId: 1,
      templateId: 1,
      name: "برنامج جديد",
      changeSummary: "إنشاء من قالب",
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(sent).not.toHaveProperty("policyId");
    expect(sent.params).toMatchObject({
      threshold: 55,
      benefit: { type: "fixed", fixedAmount: 700 },
    });
    expect(sent.params.factors).toHaveLength(1);
    expect(sent.params.factors[0]).toMatchObject({
      id: "monthlyIncome",
      dictionaryKey: "monthlyIncome",
      kind: "numeric_band",
      valueSchema: { min: 0, precision: 2, unit: "SAR" },
    });
    expect(sent.params.factors[0].bands).toEqual([
      {
        id: "monthlyIncome-band-1",
        label: "أقل من ألف",
        sourceText: "أقل من ألف",
        min: 0,
        max: 1000,
        points: 60,
      },
    ]);
    expect(onCreated.mock.calls[0][0]).toMatchObject({ versionId: 21, policyId: 7 });
  });

  it("فشل الإنشاء يُبقي النموذج بقيمه ويعرض الرسالة، وإعادة المحاولة بالمدخل نفسه تعيد المفتاح نفسه، وتغيير المدخل يغيّره", async () => {
    api.create
      .mockRejectedValueOnce(new Error("الخادم رفض المسودة"))
      .mockRejectedValueOnce(new Error("رفض ثانٍ"))
      .mockResolvedValue({
        policyId: 7,
        versionId: 22,
        versionNumber: 1,
        notices: [],
        message: "",
      });
    render(<Host initial={2} />);
    // البحث مقصور على القائمة، فاسم زر «؟» يطابق التعبير المرن أيضًا.
    fireEvent.change(screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }), {
      target: { value: "committee_amount_within_cap" },
    });
    expect(create().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/سقف المبلغ بالريال \(إلزامي\)/), {
      target: { value: "5000" },
    });
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).toContain("الخادم رفض المسودة");
    expect((screen.getByLabelText(/سقف المبلغ بالريال \(إلزامي\)/) as HTMLInputElement).value).toBe(
      "5000"
    );
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(create());
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
    expect((api.create.mock.calls[1][0] as { idempotencyKey: string }).idempotencyKey).toBe(
      (api.create.mock.calls[0][0] as { idempotencyKey: string }).idempotencyKey
    );
    await screen.findByText("رفض ثانٍ");
    fireEvent.change(screen.getByLabelText(/سقف المبلغ بالريال \(إلزامي\)/), {
      target: { value: "6000" },
    });
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect((api.create.mock.calls[2][0] as { idempotencyKey: string }).idempotencyKey).not.toBe(
      (api.create.mock.calls[0][0] as { idempotencyKey: string }).idempotencyKey
    );
  });

  it("القالب 4 يشترط أنواع البنود، والقالب 2 يشترط سقف مبلغ اللجنة، والاسم الناقص يمنع الإنشاء", () => {
    render(<Host initial={4} />);
    // البحث مقصور على القائمة، فاسم زر «؟» يطابق التعبير المرن أيضًا.
    fireEvent.change(screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }), {
      target: { value: "committee_amount_within_cap" },
    });
    fireEvent.change(screen.getByLabelText(/سقف المبلغ بالريال \(إلزامي\)/), {
      target: { value: "1000" },
    });
    expect(create().disabled).toBe(true);
    expect(screen.getByRole("note").textContent).toContain("أنواع البنود");
    const group = within(
      screen.getByRole("group", { name: "أنواع البنود التي تُدرس كل منها على حدة" })
    );
    for (const label of group
      .getAllByText(/./)
      .map(node => node.closest("label")!)
      .filter(Boolean))
      expect(label.className).toContain("min-h-11");
    fireEvent.click(group.getByLabelText("أثاث"));
    expect(create().disabled).toBe(false);
    cleanup();
    render(<Host initial={2} name="ab" />);
    fireEvent.change(screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }), {
      target: { value: "committee_amount_within_cap" },
    });
    fireEvent.change(screen.getByLabelText(/سقف المبلغ بالريال \(إلزامي\)/), {
      target: { value: "1000" },
    });
    expect(create().disabled).toBe(true);
    expect(screen.getByRole("note").textContent).toContain("اسم البرنامج");
  });

  it("منطق المدخل: «مبلغ من الجدول» غير معروض، وعامل الاختيار يأخذ إجاباته من القاموس، والمدخل لا يحمل 60 ولا مبلغًا ما لم يكتبه المسؤول", () => {
    render(<Host initial={2} />);
    // البحث مقصور على القائمة، فاسم زر «؟» يطابق التعبير المرن أيضًا.
    const types = Array.from(
      (screen.getByLabelText(/كيف يُحدَّد المبلغ/, { selector: "select" }) as HTMLSelectElement)
        .options
    ).map(option => option.value);
    expect(types).toEqual(["", "fixed", "committee_amount_within_cap", "caseworker_proposal"]);
    const form = {
      ...emptyTemplateForm(),
      conceptKey: "housingType",
      threshold: "40",
      benefitType: "fixed" as const,
      fixedAmount: "300",
      bands: [{ label: "", from: "", to: "", answer: "rent", points: "25" }],
    };
    const params = templateParamsFromForm(1, form, dictionary);
    expect(params.factors?.[0]).toMatchObject({
      kind: "select",
      dictionaryKey: "housingType",
      bands: [{ id: "housingType-band-1", label: "إيجار", equals: "rent", points: 25 }],
    });
    expect(templateFormIssue(1, form, dictionary)).toBeNull();
    expect(JSON.stringify(templateParamsFromForm(1, emptyTemplateForm(), dictionary))).not.toMatch(
      /60|threshold|Amount/
    );
    expect(
      templateFormIssue(1, { ...form, bands: [{ ...form.bands[0], points: "" }] }, dictionary)
    ).toContain("نقاط");
  });
});
