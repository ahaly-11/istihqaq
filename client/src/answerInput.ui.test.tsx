/**
 * مدخل الإجابة بحسب النوع: تاريخ أصلي، وأرقام بـ inputMode=decimal واتجاه لاتيني وتطبيع الأرقام العربية، واختيار مفرد (بطاقات حتى ستة خيارات وإلا قائمة)،
 * واختيار متعدد بعدّاد +/- للخيار المعدود، وصفوف متكررة حتى maxItems، ومرفق، و«لا أعرف» للحقل الاختياري الجديد، والحقل المشروط يظهر في موضعه.
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PolicyQuestion } from "@/components/PolicyQuestion";
import {
  applicantDataFromForm,
  visibleFieldsOf,
  type FieldDefinition,
  type RuleFactor,
} from "@/lib/policyChoices";

const state = { form: {} as Record<string, string> };
function Harness({
  fields,
  factors,
  initial = {},
  attachment,
}: {
  fields: FieldDefinition[];
  factors?: RuleFactor[];
  initial?: Record<string, string>;
  attachment?: Parameters<typeof PolicyQuestion>[0]["attachment"];
}) {
  const [form, setForm] = useState<Record<string, string>>(initial);
  state.form = form;
  const visible = visibleFieldsOf(fields, factors, form);
  return (
    <div>
      {visible.map(field => (
        <PolicyQuestion
          key={field.id}
          field={field}
          factor={factors?.find(item => item.fieldId === field.id)}
          form={form}
          setForm={setForm}
          attachment={field.answerType === "attachment" ? attachment : undefined}
        />
      ))}
    </div>
  );
}
const base = { stage: "applicant", dictionaryKey: "k" };

describe("مدخل الإجابة بحسب النوع", () => {
  afterEach(() => {
    cleanup();
    state.form = {};
  });

  it("التاريخ حقل أصلي type=date بقيمة ISO", () => {
    render(
      <Harness fields={[{ id: "birth", label: "تاريخ الميلاد", answerType: "date", ...base }]} />
    );
    const input = screen.getByLabelText("تاريخ الميلاد") as HTMLInputElement;
    expect(input.type).toBe("date");
    fireEvent.change(input, { target: { value: "1990-05-20" } });
    expect(
      applicantDataFromForm(
        [{ id: "birth", label: "تاريخ الميلاد", answerType: "date", ...base }],
        undefined,
        state.form
      )
    ).toEqual({ birth: "1990-05-20" });
  });

  it("المبلغ والعدد والنسبة: inputMode=decimal واتجاه لاتيني، والأرقام العربية تُطبَّع عند مغادرة الحقل وتُرسل رقمًا", () => {
    const fields: FieldDefinition[] = [
      { id: "income", label: "الدخل", answerType: "money", currency: "SAR", ...base },
      { id: "size", label: "العدد", answerType: "integer", ...base },
      { id: "share", label: "النسبة", answerType: "percent", ...base },
    ];
    render(<Harness fields={fields} />);
    for (const name of ["الدخل", "العدد", "النسبة"]) {
      const input = screen.getByLabelText(name) as HTMLInputElement;
      expect(input.getAttribute("inputmode")).toBe("decimal");
      expect(input.getAttribute("dir")).toBe("ltr");
    }
    const income = screen.getByLabelText("الدخل") as HTMLInputElement;
    fireEvent.change(income, { target: { value: "٣٬٥٠٠٫٥" } });
    fireEvent.blur(income);
    expect(income.value).toBe("3500.5");
    fireEvent.change(screen.getByLabelText("العدد"), { target: { value: "٤" } });
    expect(applicantDataFromForm(fields, undefined, state.form)).toEqual({
      income: 3500.5,
      size: 4,
    });
  });

  it("رقم غير صالح أو كسر في عدد صحيح أو نسبة فوق 100: رسالة عربية بعد مغادرة الحقل بلا ضجيج قبلها", () => {
    const fields: FieldDefinition[] = [
      { id: "size", label: "العدد", answerType: "integer", ...base },
      { id: "share", label: "النسبة", answerType: "percent", ...base },
    ];
    render(<Harness fields={fields} />);
    const size = screen.getByLabelText("العدد");
    fireEvent.change(size, { target: { value: "2.5" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(size);
    expect(screen.getByRole("alert").textContent).toContain("عددًا صحيحًا");
    expect(size.getAttribute("aria-invalid")).toBe("true");
    const share = screen.getByLabelText("النسبة");
    fireEvent.change(share, { target: { value: "150" } });
    fireEvent.blur(share);
    expect(
      screen
        .getAllByRole("alert")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("بين 0 و100");
  });

  it("الاختيار المفرد بحقل جديد: بطاقات radio حتى ستة خيارات، وقائمة منسدلة فوقها، والحقل القديم يبقى قائمة", () => {
    const few = {
      id: "housing",
      label: "السكن",
      answerType: "single_choice" as const,
      ...base,
      options: [
        { id: "rent", labelAr: "إيجار" },
        { id: "own", labelAr: "ملك" },
      ],
    };
    const many = {
      id: "city",
      label: "المدينة",
      answerType: "single_choice" as const,
      ...base,
      options: Array.from({ length: 7 }, (_, index) => ({
        id: `c${index}`,
        labelAr: `مدينة ${index}`,
      })),
    };
    const legacy: FieldDefinition = {
      id: "tenure",
      label: "الحيازة",
      kind: "select",
      options: [
        { id: "a", labelAr: "أ" },
        { id: "b", labelAr: "ب" },
      ],
    };
    render(<Harness fields={[few, many, legacy]} />);
    const group = screen.getByRole("radiogroup", { name: "السكن" });
    const radios = within(group).getAllByRole("radio");
    // خياران من القاموس، والثالث «لا أعرف» لأن الحقل اختياري وجديد.
    expect(radios.map(radio => radio.closest("label")!.textContent)).toEqual([
      "إيجار",
      "ملك",
      "لا أعرف",
    ]);
    expect(radios[0]!.closest("label")!.className).toContain("min-h-11");
    fireEvent.click(radios[1]!);
    expect(state.form.housing).toBe("own");
    expect((screen.getByLabelText("المدينة") as HTMLSelectElement).tagName).toBe("SELECT");
    expect((screen.getByLabelText("الحيازة") as HTMLSelectElement).tagName).toBe("SELECT");
  });

  it("«لا أعرف» للحقل الاختياري الرقمي أو الاختيار الجديد وحده: يخزّن unknown ويعطّل الإدخال، ولا يظهر للمطلوب ولا للقديم", () => {
    const fields: FieldDefinition[] = [
      { id: "rent", label: "الإيجار", answerType: "money", ...base },
      { id: "must", label: "الدخل", answerType: "money", required: true, ...base },
      { id: "legacy", label: "القديم", kind: "numeric_band" },
      {
        id: "kind",
        label: "النوع",
        answerType: "single_choice",
        ...base,
        options: [{ id: "x", labelAr: "س" }],
      },
    ];
    render(<Harness fields={fields} />);
    expect(screen.getAllByLabelText("لا أعرف")).toHaveLength(2);
    const rentBox = within(
      screen.getByLabelText("الإيجار").parentElement as HTMLElement
    ).getByLabelText("لا أعرف");
    fireEvent.click(rentBox);
    expect(state.form.rent).toBe("unknown");
    expect((screen.getByLabelText("الإيجار") as HTMLInputElement).disabled).toBe(true);
    expect(applicantDataFromForm(fields, undefined, state.form)).toMatchObject({ rent: "unknown" });
    fireEvent.click(rentBox);
    expect(state.form.rent).toBe("");
    fireEvent.click(screen.getByRole("radio", { name: "لا أعرف" }));
    expect(state.form.kind).toBe("unknown");
  });

  it("الاختيار المتعدد قائمة خانات، والخيار المعدود يظهر له عدّاد +/- بحد أدنى 1 وأعلى max", () => {
    const field: FieldDefinition = {
      id: "kids",
      label: "الأبناء",
      answerType: "multi_choice",
      max: 3,
      ...base,
      options: [
        { id: "boy", labelAr: "ابن", countable: true },
        { id: "girl", labelAr: "ابنة", countable: true },
        { id: "none", labelAr: "لا أحد" },
      ],
    };
    render(<Harness fields={[field]} />);
    const boy = screen.getByRole("checkbox", { name: "ابن" });
    fireEvent.click(boy);
    expect(state.form.kids).toBe(JSON.stringify([{ id: "boy", count: 1 }]));
    const plus = screen.getByRole("button", { name: "زيادة العدد: ابن" });
    expect(plus.className).toContain("h-11");
    fireEvent.click(plus);
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(JSON.parse(state.form.kids)).toEqual([{ id: "boy", count: 3 }]);
    expect(
      (screen.getByRole("button", { name: "زيادة العدد: ابن" }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "نقص العدد: ابن" }));
    expect(JSON.parse(state.form.kids)).toEqual([{ id: "boy", count: 2 }]);
    fireEvent.click(screen.getByRole("checkbox", { name: "لا أحد" }));
    expect(JSON.parse(state.form.kids)).toEqual([{ id: "boy", count: 2 }, { id: "none" }]);
    expect(applicantDataFromForm([field], undefined, state.form)).toEqual({
      kids: [{ id: "boy", count: 2 }, { id: "none" }],
    });
    fireEvent.click(boy);
    expect(JSON.parse(state.form.kids)).toEqual([{ id: "none" }]);
  });

  it("الصفوف المتكررة: إضافة وحذف حتى maxItems، وصف فارغ لا يُرسل، والأرقام العربية في الصف", () => {
    const field: FieldDefinition = {
      id: "debts",
      label: "الديون",
      answerType: "repeating",
      maxItems: 2,
      ...base,
      itemFields: [
        {
          id: "creditor",
          dictionaryKey: "c",
          label: "الدائن",
          stage: "applicant",
          required: true,
          answerType: "text",
        },
        {
          id: "amount",
          dictionaryKey: "a",
          label: "المبلغ",
          stage: "applicant",
          required: true,
          answerType: "money",
        },
      ],
    };
    render(<Harness fields={[field]} />);
    const add = screen.getByRole("button", { name: "إضافة صف" }) as HTMLButtonElement;
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getAllByTestId("repeating-row")).toHaveLength(2);
    expect(add.disabled).toBe(true);
    expect(screen.getByText(/بلغت الحد الأعلى/)).toBeTruthy();
    const rows = screen.getAllByTestId("repeating-row");
    fireEvent.change(within(rows[0]!).getByLabelText(/الدائن/), { target: { value: "بنك" } });
    fireEvent.change(within(rows[0]!).getByLabelText(/المبلغ/), { target: { value: "١٢٠٠٠" } });
    expect(applicantDataFromForm([field], undefined, state.form)).toEqual({
      debts: [{ creditor: "بنك", amount: 12000 }],
    });
    fireEvent.click(screen.getByRole("button", { name: "حذف الصف 2" }));
    expect(screen.getAllByTestId("repeating-row")).toHaveLength(1);
    expect((screen.getByRole("button", { name: "إضافة صف" }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  const debtsField: FieldDefinition = {
    id: "debts",
    label: "الديون",
    answerType: "repeating",
    maxItems: 2,
    ...base,
    itemFields: [
      {
        id: "amount",
        dictionaryKey: "a",
        label: "المبلغ",
        stage: "applicant",
        required: true,
        answerType: "money",
      },
    ],
  };
  const typeByKeystroke = (text: string) => {
    render(<Harness fields={[debtsField]} />);
    fireEvent.click(screen.getByRole("button", { name: "إضافة صف" }));
    const input = within(screen.getAllByTestId("repeating-row")[0]!).getByLabelText(
      /المبلغ/
    ) as HTMLInputElement;
    // كل ضغطة تُلحق الحرف بما يعرضه الحقل فعلًا (كلوحة المفاتيح)، فإن طُوي الوسيط ضاع الكسر.
    for (const ch of text) fireEvent.change(input, { target: { value: input.value + ch } });
    return input;
  };

  it("خانة مبلغ في صف تُكتب حرفًا حرفًا: الكسر العشري غير المكتمل لا يُطوى (2500.0 ثم 2500.05)", () => {
    const input = typeByKeystroke("2500.05");
    expect(input.value).toBe("2500.05");
    expect(applicantDataFromForm([debtsField], undefined, state.form)).toEqual({
      debts: [{ amount: 2500.05 }],
    });
  });

  it("خانة مبلغ في صف بالأرقام العربية والفاصلة العشرية العربية حرفًا حرفًا", () => {
    const input = typeByKeystroke("٢٥٠٠٫٠٥");
    expect(input.value).toBe("٢٥٠٠٫٠٥");
    expect(applicantDataFromForm([debtsField], undefined, state.form)).toEqual({
      debts: [{ amount: 2500.05 }],
    });
  });

  it("حقل المرفق يستعمل أزرار الكاميرا والملف، ويعرض الملفات المضافة ويزيلها", () => {
    const field: FieldDefinition = {
      id: "idcard",
      label: "صورة الهوية",
      answerType: "attachment",
      documentType: "identity",
      ...base,
    };
    const onFiles = vi.fn();
    const onRemove = vi.fn();
    render(
      <Harness
        fields={[field]}
        attachment={{
          items: [{ filename: "هوية.pdf" }],
          onFiles,
          onRemove,
          cameraTestId: "cam",
          fileTestId: "file",
        }}
      />
    );
    expect(screen.getByRole("button", { name: "صوّر الآن" }).className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "اختر ملفًا" })).toBeTruthy();
    expect(screen.getByText("هوية.pdf")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /إزالة صورة الهوية/ }));
    expect(onRemove).toHaveBeenCalledWith(0);
    fireEvent.change(screen.getByTestId("file"), {
      target: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] },
    });
    expect(onFiles).toHaveBeenCalledTimes(1);
  });

  it("العرض الشرطي: الحقل التابع يظهر في موضعه فور إجابة بوابته ويختفي بتغييرها، وقيمته المخفية لا تُرسل", () => {
    const fields: FieldDefinition[] = [
      {
        id: "married",
        label: "هل أنت متزوج؟",
        answerType: "single_choice",
        required: true,
        ...base,
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "no", labelAr: "لا" },
        ],
      },
      {
        id: "spouse",
        label: "اسم الزوج أو الزوجة",
        answerType: "text",
        ...base,
        showWhen: { op: "equals", field: "married", value: "yes" },
      },
    ];
    render(<Harness fields={fields} />);
    expect(screen.queryByLabelText("اسم الزوج أو الزوجة")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "نعم" }));
    fireEvent.change(screen.getByLabelText("اسم الزوج أو الزوجة"), { target: { value: "سارة" } });
    expect(applicantDataFromForm(fields, undefined, state.form)).toEqual({
      married: "yes",
      spouse: "سارة",
    });
    fireEvent.click(screen.getByRole("radio", { name: "لا" }));
    expect(screen.queryByLabelText("اسم الزوج أو الزوجة")).toBeNull();
    expect(applicantDataFromForm(fields, undefined, state.form)).toEqual({ married: "no" });
  });

  it("نص «أخرى» في الاختيار المتعدد يظهر عند اختيار خيارها ويسافر في مفتاحه", () => {
    const field: FieldDefinition = {
      id: "needs",
      label: "الاحتياجات",
      answerType: "multi_choice",
      ...base,
      options: [
        { id: "food", labelAr: "غذاء" },
        { id: "other", labelAr: "أخرى (حدد)", isOther: true },
      ],
    };
    render(<Harness fields={[field]} />);
    expect(screen.queryByTestId("other-specify")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "أخرى (حدد)" }));
    fireEvent.change(within(screen.getByTestId("other-specify")).getByRole("textbox"), {
      target: { value: "علاج خاص" },
    });
    expect(applicantDataFromForm([field], undefined, state.form)).toEqual({
      needs: [{ id: "other" }],
      needsOtherText: "علاج خاص",
    });
  });
});
