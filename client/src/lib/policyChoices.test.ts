import { describe, expect, it } from "vitest";
import {
  allowsUnknown,
  applicantDataFromForm,
  fieldGap,
  formFromApplicantData,
  stepsOf,
  uiTypeOf,
  undecidedGatesOf,
  undecidedRequiredOf,
  visibleFieldsOf,
  type FieldDefinition,
  type RuleFactor,
} from "@/lib/policyChoices";

/** المحوّلات المشتركة بين التقديم وإعادة التقديم والاستكمال: القيم المركبة تسافر نصًا في النموذج وتعود كما هي، والأرقام العربية رقم لاتيني. */
const base = { stage: "applicant", dictionaryKey: "k" };
const fields: FieldDefinition[] = [
  {
    id: "married",
    label: "متزوج؟",
    answerType: "single_choice",
    required: true,
    sectionAr: "الأسرة",
    ...base,
    options: [
      { id: "yes", labelAr: "نعم" },
      { id: "no", labelAr: "لا" },
    ],
  },
  {
    id: "spouse",
    label: "الزوج",
    answerType: "text",
    sectionAr: "الأسرة",
    ...base,
    showWhen: { op: "equals", field: "married", value: "yes" },
  },
  {
    id: "kids",
    label: "الأبناء",
    answerType: "multi_choice",
    sectionAr: "الأسرة",
    ...base,
    options: [{ id: "boy", labelAr: "ابن", countable: true }],
  },
  {
    id: "debts",
    label: "الديون",
    answerType: "repeating",
    sectionAr: "المال",
    ...base,
    itemFields: [
      {
        id: "amount",
        dictionaryKey: "a",
        label: "المبلغ",
        stage: "applicant",
        required: false,
        answerType: "money",
      },
    ],
  },
  {
    id: "income",
    label: "الدخل",
    answerType: "money",
    required: true,
    sectionAr: "المال",
    ...base,
  },
  { id: "note", label: "ملاحظة", answerType: "text", ...base },
];

describe("محوّلات حقول النموذج", () => {
  it("الاستئناف: المصفوفات والكائنات تُحفظ نص JSON ثم تعود بيانات كما كانت (بلا إسقاط)", () => {
    const data = {
      married: "yes",
      spouse: "سارة",
      kids: [{ id: "boy", count: 2 }],
      debts: [{ amount: 500 }, { amount: 700 }],
      income: 3000,
    };
    const form = formFromApplicantData(fields, undefined, data);
    expect(form.kids).toBe(JSON.stringify([{ id: "boy", count: 2 }]));
    expect(form.income).toBe("3000");
    expect(applicantDataFromForm(fields, undefined, form)).toEqual(data);
  });

  it("الأرقام العربية والفاصلة العشرية العربية تصير رقمًا لاتينيًا، والرقم غير الصالح يبقى نصًا ليرفضه الخادم", () => {
    expect(applicantDataFromForm(fields, undefined, { income: "٢٬٥٠٠٫٥", married: "no" })).toEqual({
      income: 2500.5,
      married: "no",
    });
    expect(applicantDataFromForm(fields, undefined, { income: "abc", married: "no" })).toEqual({
      income: "abc",
      married: "no",
    });
  });

  it("الحقل المخفي بشرط الإظهار لا يظهر ولا تُرسل قيمته، وغير المحسوم (بوابة بلا جواب) لا يظهر", () => {
    expect(visibleFieldsOf(fields, undefined, {}).map(field => field.id)).toEqual([
      "married",
      "kids",
      "debts",
      "income",
      "note",
    ]);
    expect(visibleFieldsOf(fields, undefined, { married: "yes" }).map(field => field.id)).toContain(
      "spouse"
    );
    expect(
      applicantDataFromForm(fields, undefined, { married: "no", spouse: "قديم", income: "1" })
    ).toEqual({ married: "no", income: 1 });
  });

  it("الصفوف الفارغة والقائمة الفارغة تسقط، و«لا أعرف» يُحفظ للاختياري الجديد وحده", () => {
    expect(
      applicantDataFromForm(fields, undefined, {
        married: "no",
        income: "1",
        debts: JSON.stringify([{}]),
        kids: "[]",
      })
    ).toEqual({ married: "no", income: 1 });
    expect(allowsUnknown(fields[4]!, undefined)).toBe(false);
    expect(allowsUnknown({ id: "x", label: "س", answerType: "integer", ...base }, undefined)).toBe(
      true
    );
    expect(allowsUnknown({ id: "x", label: "س", kind: "numeric_band" }, undefined)).toBe(false);
    expect(
      applicantDataFromForm([{ id: "x", label: "س", answerType: "integer", ...base }], undefined, {
        x: "unknown",
      })
    ).toEqual({ x: "unknown" });
  });

  it("الخطوات بحسب sectionAr بترتيب أول ظهور، والحقول بلا قسم تحت «بيانات الحالة»، والقسم المخفي كله لا يظهر", () => {
    const steps = stepsOf(fields, visibleFieldsOf(fields, undefined, {}));
    expect(steps.map(step => step.titleAr)).toEqual(["الأسرة", "المال", "بيانات الحالة"]);
    expect(steps[0]!.fields.map(field => field.id)).toEqual(["married", "kids"]);
    const onlyHidden: FieldDefinition[] = [
      { id: "a", label: "أ", answerType: "text", ...base },
      {
        id: "b",
        label: "ب",
        answerType: "text",
        sectionAr: "مخفي",
        ...base,
        showWhen: { op: "equals", field: "a", value: "x" },
      },
    ];
    expect(
      stepsOf(onlyHidden, visibleFieldsOf(onlyHidden, undefined, { a: "y" })).map(
        step => step.titleAr
      )
    ).toEqual(["بيانات الحالة"]);
  });

  it("الحقل القديم يبقى كما كان: عامل رقمي = رقم يقبل الكسر ولا «لا أعرف»، وkind اختيار = قائمة", () => {
    const factor: RuleFactor = { fieldId: "monthly_income", kind: "numeric_band" };
    const legacy: FieldDefinition = { id: "monthly_income", label: "الدخل", required: true };
    expect(uiTypeOf(legacy, factor)).toEqual({ type: "money", explicit: false });
    expect(applicantDataFromForm([legacy], [factor], { monthly_income: "١٢٠٠٫٥" })).toEqual({
      monthly_income: 1200.5,
    });
    expect(
      uiTypeOf(
        { id: "h", label: "ه", kind: "select", options: [{ id: "a", labelAr: "أ" }] },
        undefined
      )
    ).toEqual({ type: "single_choice", explicit: false });
    expect(fieldGap(legacy, factor, {})).toBe("missing");
    expect(fieldGap(legacy, factor, { monthly_income: "abc" })).toBe("invalid");
    expect(fieldGap(legacy, factor, { monthly_income: "10" })).toBeNull();
  });

  it("المطلوب غير المحسوم كما يرفضه الخادم: بوابة فارغة أو «لا أعرف» تتركه غير محسوم وتُسمّى، و«لا» تخفيه", () => {
    const gated: FieldDefinition[] = [
      {
        id: "hasJob",
        label: "هل تعمل؟",
        answerType: "single_choice",
        ...base,
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "no", labelAr: "لا" },
        ],
      },
      {
        id: "salary",
        label: "الراتب",
        answerType: "money",
        required: true,
        ...base,
        showWhen: { op: "equals", field: "hasJob", value: "yes" },
      },
      {
        id: "bonus",
        label: "المكافأة",
        answerType: "money",
        ...base,
        showWhen: { op: "equals", field: "hasJob", value: "yes" },
      },
    ];
    const forms: Record<string, string>[] = [{}, { hasJob: "unknown" }];
    for (const form of forms) {
      const undecided = undecidedRequiredOf(gated, undefined, form);
      expect(undecided.map(field => field.id)).toEqual(["salary"]);
      expect(
        undecidedGatesOf(undecided[0]!, gated, visibleFieldsOf(gated, undefined, form)).map(
          field => field.label
        )
      ).toEqual(["هل تعمل؟"]);
    }
    expect(undecidedRequiredOf(gated, undefined, { hasJob: "no" })).toEqual([]);
    expect(undecidedRequiredOf(gated, undefined, { hasJob: "yes" })).toEqual([]);
  });

  it("الصف المتكرر كما يتحقق الخادم: خانة مطلوبة فارغة أو «لا أعرف» أو رقم غير مقروء في صف فيه قيمة = غير صالح، والصفوف الفارغة ليست نقصًا", () => {
    const rows: FieldDefinition = {
      id: "members",
      label: "الأفراد",
      answerType: "repeating",
      ...base,
      itemFields: [
        {
          id: "name",
          dictionaryKey: "n",
          label: "الاسم",
          stage: "applicant",
          required: true,
          answerType: "text",
        },
        {
          id: "age",
          dictionaryKey: "g",
          label: "العمر",
          stage: "applicant",
          required: false,
          answerType: "integer",
        },
      ],
    };
    expect(fieldGap(rows, undefined, { members: "[{},{}]" })).toBeNull();
    expect(fieldGap(rows, undefined, { members: JSON.stringify([{ age: "30" }]) })).toBe("invalid");
    expect(
      fieldGap(rows, undefined, { members: JSON.stringify([{ name: "unknown", age: "30" }]) })
    ).toBe("invalid");
    expect(
      fieldGap(rows, undefined, { members: JSON.stringify([{ name: "سالم", age: "abc" }]) })
    ).toBe("invalid");
    expect(
      fieldGap(rows, undefined, { members: JSON.stringify([{ name: "سالم", age: "٣٠" }, {}]) })
    ).toBeNull();
    expect(fieldGap({ ...rows, required: true }, undefined, { members: "[{}]" })).toBe("missing");
  });
});
