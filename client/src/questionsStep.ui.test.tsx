import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * الإضافة من القاموس بنوع إجابة مسبق، وإعدادات كل نوع، والقسم الإلزامي، وشرط الإظهار لأسئلة المتقدم
 * السابقة فقط، والسؤال العادي بلا عامل. الدرج السفلي يُحاكى كحوار بسيط.
 */
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

import { QuestionsStep, type FactorBinding } from "@/components/programEditor/QuestionsStep";
import type { ProgramField } from "@shared/rules/programFields";
import type { DictionaryRow } from "@/lib/programEditor";

const dictionary: DictionaryRow[] = [
  {
    key: "monthlyIncome",
    name: "إجمالي الدخل الشهري",
    kind: "numeric_band",
    unitLabel: "ريال شهريًا",
    defaultStage: "applicant",
    valueSchema: { type: "decimal", currency: "SAR", precision: 2 },
  },
  {
    key: "familySize",
    name: "عدد أفراد الأسرة",
    kind: "numeric_band",
    defaultStage: "applicant",
    valueSchema: { type: "integer", min: 1 },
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
  {
    key: "healthStatus",
    name: "الحالة الصحية",
    kind: "select",
    defaultStage: "review",
    options: [{ id: "good", labelAr: "جيدة" }],
  },
];
const documents = [{ id: "identity", label: "صورة الهوية" }];
const field = (patch: Partial<ProgramField> & { id: string }): ProgramField => ({
  dictionaryKey: patch.id,
  label: patch.id,
  stage: "applicant",
  required: true,
  ...patch,
});

const last = { value: [] as ProgramField[] };
function Host({
  initial = [],
  factorBound = new Map<string, FactorBinding>(),
  dict = dictionary,
}: {
  initial?: ProgramField[];
  factorBound?: ReadonlyMap<string, FactorBinding>;
  /** null = القاموس لم يصل بعد. */ dict?: readonly DictionaryRow[] | null;
}) {
  const [questions, setQuestions] = useState<ProgramField[]>(initial);
  last.value = questions;
  return (
    <QuestionsStep
      questions={questions}
      onChange={setQuestions}
      dictionary={dict ?? undefined}
      documents={documents}
      factorBound={factorBound}
    />
  );
}
const sheet = () => screen.getByRole("dialog");
const addFromDictionary = (name: RegExp | string) => {
  fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
  fireEvent.click(within(sheet()).getByRole("button", { name: name }));
};

describe("خطوة الأسئلة", () => {
  afterEach(() => {
    cleanup();
    last.value = [];
  });

  it("حالة الفراغ ثم الإضافة من القاموس بنوع الإجابة المسبق من نوع المفهوم، دون المفاهيم المضافة", () => {
    render(<Host />);
    expect(screen.getByText(/لا أسئلة بعد/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
    const picker = within(sheet());
    // النوع المسبق: المالي مبلغ، والرقمي عدد صحيح، والاختيار اختيار واحد، والنص الصريح نص.
    expect(picker.getByRole("button", { name: /إجمالي الدخل الشهري/ }).textContent).toContain(
      "مبلغ بالريال"
    );
    expect(picker.getByRole("button", { name: /عدد أفراد الأسرة/ }).textContent).toContain(
      "عدد صحيح"
    );
    expect(picker.getByRole("button", { name: /نوع السكن/ }).textContent).toContain("اختيار واحد");
    expect(picker.getByRole("button", { name: /المدينة/ }).textContent).toContain("نص قصير");
    for (const button of picker.getAllByRole("button"))
      expect(button.className).toContain("min-h-11");
  });

  it("القسم إلزامي لسؤال المتقدم: لا حفظ بلا قسم، ثم يُحفظ السؤال العادي بلا عامل بقسمه", () => {
    render(<Host />);
    addFromDictionary(/عدد أفراد الأسرة/);
    expect((screen.getByLabelText("نوع الإجابة") as HTMLSelectElement).value).toBe("integer");
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(screen.getByRole("alert").textContent).toContain("لا سؤال لمتقدم بلا قسم");
    expect(last.value).toEqual([]);
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "بيانات الأسرة" },
    });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value).toHaveLength(1);
    expect(last.value[0]).toMatchObject({
      id: "familySize",
      dictionaryKey: "familySize",
      answerType: "integer",
      sectionAr: "بيانات الأسرة",
      stage: "applicant",
      min: 1,
    });
    // لا عامل ولا أثر في النقاط: صف عادي في القائمة بقسمه.
    const row = screen.getByRole("button", { name: /سؤال 1: عدد أفراد الأسرة/ });
    expect(row.textContent).toContain("عدد صحيح");
    expect(row.textContent).toContain("بيانات الأسرة");
    expect(row.className).toContain("min-h-11");
  });

  it("سؤال داخلي (دارس الحالة) لا يطلب قسمًا ولا شرط ظهور", () => {
    render(<Host />);
    addFromDictionary(/الحالة الصحية/);
    expect(screen.queryByLabelText("القسم الذي يظهر فيه السؤال")).toBeNull();
    expect(screen.queryByText("متى يظهر السؤال؟")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[0]).toMatchObject({ id: "healthStatus", stage: "review" });
    expect(last.value[0]).not.toHaveProperty("sectionAr");
  });

  it("المبلغ: الحدان والمنازل العشرية، ويقبل أرقامًا عربية، ويرفض حدًا أدنى فوق الأعلى", () => {
    render(<Host />);
    addFromDictionary(/إجمالي الدخل الشهري/);
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "الدخل" },
    });
    expect((screen.getByLabelText("عدد المنازل العشرية") as HTMLInputElement).value).toBe("2");
    fireEvent.change(screen.getByLabelText("أقل قيمة (اختياري)"), { target: { value: "٥٠٠" } });
    fireEvent.change(screen.getByLabelText("أعلى قيمة (اختياري)"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(screen.getByRole("alert").textContent).toContain("الحد الأدنى أكبر من الحد الأعلى");
    fireEvent.change(screen.getByLabelText("أعلى قيمة (اختياري)"), { target: { value: "16000" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[0]).toMatchObject({
      answerType: "money",
      min: 500,
      max: 16000,
      precision: 2,
    });
  });

  it("الاختيار المتعدد: خيارات بعدّاد، وخيار «أخرى» يطلب نصًا، ولا حفظ بلا خيارات", () => {
    render(<Host />);
    addFromDictionary(/نوع السكن/);
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "السكن" },
    });
    // الخيارات المسبقة من القاموس.
    expect((screen.getByLabelText("نص الخيار 1") as HTMLInputElement).value).toBe("إيجار");
    fireEvent.change(screen.getByLabelText("نوع الإجابة"), { target: { value: "multi_choice" } });
    expect(screen.getAllByLabelText("يُسأل المتقدم عن عدده")).toHaveLength(2);
    for (const label of screen
      .getAllByText("يُسأل المتقدم عن عدده")
      .map(node => node.closest("label")!))
      expect(label.className).toContain("min-h-11");
    fireEvent.click(screen.getAllByLabelText("يُسأل المتقدم عن عدده")[0]);
    fireEvent.click(screen.getByRole("button", { name: "أضف خيارًا" }));
    fireEvent.change(screen.getByLabelText("نص الخيار 3"), { target: { value: "غير ذلك" } });
    fireEvent.click(screen.getAllByLabelText("خيار «أخرى» يطلب كتابة نص")[2]);
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    const saved = last.value[0];
    expect(saved.answerType).toBe("multi_choice");
    expect(
      saved.options?.map(option => [
        option.labelAr,
        option.countable === true,
        option.isOther === true,
      ])
    ).toEqual([
      ["إيجار", true, false],
      ["ملك", false, false],
      ["غير ذلك", false, true],
    ]);
    expect(new Set(saved.options!.map(option => option.id)).size).toBe(3);
  });

  it("خيارات فارغة تمنع الحفظ برسالة عربية", () => {
    render(<Host />);
    addFromDictionary(/نوع السكن/);
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "السكن" },
    });
    fireEvent.click(screen.getByLabelText("احذف الخيار 1"));
    fireEvent.click(screen.getByLabelText("احذف الخيار 1"));
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(screen.getByRole("alert").textContent).toContain("أضف خيارًا واحدًا على الأقل");
    expect(last.value).toEqual([]);
  });

  it("الصفوف المتكررة: حقول الصف وأقصى عدد، والمرفق: نوع مستند من المستندات، والمحسوب: السؤال المصدر", () => {
    const initial = [
      field({
        id: "debts",
        answerType: "repeating",
        label: "الديون",
        sectionAr: "الديون",
        itemFields: [
          {
            id: "item_1",
            dictionaryKey: "item_1",
            label: "المبلغ",
            stage: "applicant",
            required: true,
            answerType: "money",
          },
        ],
        maxItems: 5,
      }),
      field({
        id: "iqama",
        answerType: "attachment",
        label: "الإقامة",
        documentType: "identity",
        sectionAr: "المرفقات",
      }),
    ];
    render(<Host initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: /سؤال 1: الديون/ }));
    expect((screen.getByLabelText("اسم الحقل 1") as HTMLInputElement).value).toBe("المبلغ");
    expect((screen.getByLabelText("أقصى عدد للصفوف") as HTMLInputElement).value).toBe("5");
    fireEvent.change(screen.getByLabelText("أقصى عدد للصفوف"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(screen.getByRole("alert").textContent).toContain("أقصى عدد للصفوف بين 1 و20");
    fireEvent.change(screen.getByLabelText("أقصى عدد للصفوف"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف حقلًا للصف" }));
    fireEvent.change(screen.getByLabelText("اسم الحقل 2"), { target: { value: "الدائن" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[0]).toMatchObject({ id: "debts", maxItems: 8 });
    expect(last.value[0].itemFields?.map(item => item.label)).toEqual(["المبلغ", "الدائن"]);
    // المرفق: لا يُقبل نوع مستند غير موجود في قائمة المستندات.
    fireEvent.click(screen.getByRole("button", { name: /سؤال 2: الإقامة/ }));
    const select = screen.getByLabelText("نوع المستند المطلوب") as HTMLSelectElement;
    expect(select.value).toBe("identity");
    expect(Array.from(select.options).map(option => option.textContent)).toEqual([
      "اختر نوع المستند",
      "صورة الهوية",
    ]);
  });

  it("القيمة المحسوبة: لا حفظ بلا سؤال مصدر، والعمر يعلن تقويمه ولا يفترضه", () => {
    const initial = [
      field({ id: "birthDate", answerType: "date", label: "تاريخ الميلاد", sectionAr: "بياناتك" }),
      field({ id: "age", label: "العمر", stage: "review", answerType: "derived", required: false }),
    ];
    render(<Host initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: /سؤال 2: العمر/ }));
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(within(sheet()).getByRole("alert").textContent).toContain("حدد من أي سؤال تُحسب القيمة");
    fireEvent.change(screen.getByLabelText("طريقة الحساب"), {
      target: { value: "age_completed_years" },
    });
    fireEvent.change(screen.getByLabelText("السؤال الذي تُحسب منه القيمة"), {
      target: { value: "birthDate" },
    });
    // لا تقويم مفترض: القيمة الأولى «غير محسوم»، ولا تاريخ احتساب مكتوب.
    expect((screen.getByLabelText("التقويم") as HTMLSelectElement).value).toBe("undecided");
    fireEvent.change(screen.getByLabelText("التقويم"), { target: { value: "gregorian" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[1].derive).toEqual({
      op: "age_completed_years",
      fromField: "birthDate",
      calendar: "gregorian",
      referenceDate: null,
    });
  });

  it("شرط الإظهار: لأسئلة المتقدم السابقة وحدها (لا لاحقة ولا داخلية ولا مرفق)، ويُحفظ بقيمة الخيار", () => {
    const initial = [
      field({
        id: "housingType",
        answerType: "single_choice",
        label: "نوع السكن",
        sectionAr: "السكن",
        options: [
          { id: "rent", labelAr: "إيجار" },
          { id: "owned", labelAr: "ملك" },
        ],
      }),
      field({
        id: "healthStatus",
        answerType: "single_choice",
        label: "الحالة الصحية",
        stage: "review",
        options: [{ id: "good", labelAr: "جيدة" }],
      }),
      field({
        id: "idDoc",
        answerType: "attachment",
        label: "الهوية",
        sectionAr: "السكن",
        documentType: "identity",
      }),
      field({ id: "rentAmount", answerType: "money", label: "قيمة الإيجار", sectionAr: "السكن" }),
      field({ id: "laterQuestion", answerType: "text", label: "سؤال لاحق", sectionAr: "السكن" }),
    ];
    render(<Host initial={initial} />);
    // السؤال الأول: لا سابق له.
    fireEvent.click(screen.getByRole("button", { name: /سؤال 1: نوع السكن/ }));
    expect(screen.getByText(/لا يوجد سؤال سابق للمتقدم/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إلغاء" }));
    // الرابع: السابق الصالح هو السكن وحده (الداخلي والمرفق مستبعدان، واللاحق مستبعد).
    fireEvent.click(screen.getByRole("button", { name: /سؤال 4: قيمة الإيجار/ }));
    fireEvent.click(screen.getByRole("button", { name: "أضف شرط ظهور" }));
    const target = screen.getByLabelText("السؤال السابق") as HTMLSelectElement;
    expect(Array.from(target.options).map(option => option.textContent)).toEqual(["نوع السكن"]);
    fireEvent.change(screen.getByLabelText("القيمة"), { target: { value: "rent" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[3].showWhen).toEqual({ op: "equals", field: "housingType", value: "rent" });
    // الصف يصف الشرط بالعربية.
    expect(screen.getByRole("button", { name: /سؤال 4: قيمة الإيجار/ }).textContent).toContain(
      "يظهر عندما نوع السكن تساوي إيجار"
    );
  });

  it("شرط إظهار ناقص يمنع الحفظ، وشرط مركب محفوظ يبقى كما هو", () => {
    const complex = {
      op: "all" as const,
      predicates: [{ op: "not" as const, predicate: { op: "all" as const, predicates: [] } }],
    };
    const initial = [
      field({
        id: "a",
        answerType: "single_choice",
        label: "أ",
        sectionAr: "س",
        options: [{ id: "x", labelAr: "س" }],
      }),
      field({ id: "b", answerType: "text", label: "ب", sectionAr: "س" }),
      field({
        id: "c",
        answerType: "text",
        label: "ج",
        sectionAr: "س",
        showWhen: complex as never,
      }),
    ];
    render(<Host initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: /سؤال 2: ب/ }));
    fireEvent.click(screen.getByRole("button", { name: "أضف شرط ظهور" }));
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(
      screen
        .getAllByRole("alert")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("اختر القيمة");
    expect(last.value[1]).not.toHaveProperty("showWhen");
    fireEvent.click(screen.getByRole("button", { name: "إلغاء" }));
    fireEvent.click(screen.getByRole("button", { name: /سؤال 3: ج/ }));
    expect(screen.getByText(/شرط الإظهار المحفوظ مركب/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[2].showWhen).toEqual(complex);
  });

  it("الترتيب بأزرار أعلى وأسفل، والحذف من الدرج، وأزرار القائمة بحد لمس 44px", () => {
    const initial = [
      field({ id: "a", label: "أ", sectionAr: "س", answerType: "text" }),
      field({ id: "b", label: "ب", sectionAr: "س", answerType: "text" }),
    ];
    render(<Host initial={initial} />);
    fireEvent.click(screen.getByLabelText("حرّك «ب» لأعلى"));
    expect(last.value.map(item => item.id)).toEqual(["b", "a"]);
    expect((screen.getByLabelText("حرّك «ب» لأعلى") as HTMLButtonElement).disabled).toBe(true);
    for (const button of screen.getAllByRole("button"))
      expect(
        button.className,
        button.getAttribute("aria-label") ?? button.textContent ?? ""
      ).toContain("min-h-11");
    fireEvent.click(screen.getByRole("button", { name: /سؤال 1: ب/ }));
    fireEvent.click(screen.getByRole("button", { name: "احذف السؤال" }));
    expect(last.value.map(item => item.id)).toEqual(["a"]);
  });

  it("سؤال مربوط بعامل في القرار: يظهر صفًا ولو بلا سؤال، ونصه ومرحلته من العامل، ولا حذف له من هنا", () => {
    const bound = new Map<string, FactorBinding>([
      [
        "monthlyIncome",
        { label: "إجمالي الدخل الشهري", stage: "applicant", required: true, kind: "numeric_band" },
      ],
    ]);
    render(<Host factorBound={bound} />);
    fireEvent.click(screen.getByRole("button", { name: /سؤال مربوط بعامل: إجمالي الدخل الشهري/ }));
    expect(screen.getByText(/مربوط بعامل في خطوة القرار/)).toBeTruthy();
    expect((screen.getByLabelText("نص السؤال") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("نوع الإجابة") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "احذف السؤال" })).toBeNull();
    fireEvent.change(screen.getByLabelText("القسم الذي يظهر فيه السؤال"), {
      target: { value: "الدخل" },
    });
    fireEvent.click(screen.getByRole("button", { name: "احفظ السؤال" }));
    expect(last.value[0]).toMatchObject({
      id: "monthlyIncome",
      sectionAr: "الدخل",
      kind: "numeric_band",
    });
    // لا تظهر مرتين في منتقي القاموس.
    fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
    expect(within(sheet()).queryByRole("button", { name: /إجمالي الدخل الشهري/ })).toBeNull();
  });

  it("القاموس يُحمَّل ثم يفرغ: حالتا التحميل والفراغ", () => {
    render(<Host dict={null} />);
    fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
    expect(within(sheet()).getByRole("status").textContent).toContain("يجري تحميل القاموس");
    cleanup();
    render(<Host dict={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "أضف سؤالًا من القاموس" }));
    expect(within(sheet()).getByText(/القاموس فارغ/)).toBeTruthy();
  });

  it("تنبيهات: أسئلة بلا قسم، وقسم تجاوز ميزانية الشاشة، وخطأ بنيوي لشرط يشير إلى سؤال لاحق", () => {
    const many = Array.from({ length: 7 }, (_, index) =>
      field({ id: `q${index}`, label: `سؤال ${index}`, answerType: "text", sectionAr: "قسم طويل" })
    );
    const initial = [
      ...many,
      field({ id: "orphan", label: "بلا قسم", answerType: "text" }),
      field({
        id: "early",
        label: "مبكر",
        answerType: "text",
        sectionAr: "س",
        showWhen: { op: "equals", field: "late", value: "x" },
      }),
      field({ id: "late", label: "متأخر", answerType: "text", sectionAr: "س" }),
    ];
    render(<Host initial={initial} />);
    const note = screen.getByRole("note").textContent ?? "";
    expect(note).toContain("أسئلة بلا قسم: «بلا قسم»");
    expect(note).toContain("قسم «قسم طويل» فيه 7 أسئلة");
    expect(
      screen
        .getAllByRole("alert")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("شرط الإظهار يجب أن يشير إلى سؤال سابق فقط");
  });
});
