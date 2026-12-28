import React, { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldHelpText, fieldHelpId, PolicyQuestion } from "@/components/PolicyQuestion";
import type { FieldDefinition, RuleFactor } from "@/lib/policyChoices";
import { GOVERNMENT_SUPPORT_HELP_AR } from "@shared/presentationLabels";

/**
 * نص الحقل المساعد (ج): العامل الذي يحمل helpAr يُعرض نصه تحت الحقل في فقرة
 * مربوطة بـ aria-describedby، بلا إخفاء ولا نافذة. يستعمل التقديم والتقديم بالنيابة PolicyQuestion نفسه. أما إعادة التقديم والاستكمال
 * فيرسمان حقولهما بأنفسهما (ملفان خارج هذه الواجهة)، فيُصدَّر لهما FieldHelpText وfieldHelpId ليضيفا النص نفسه بالمعرّف نفسه.
 */
function Harness({ field, factor }: { field: FieldDefinition; factor: RuleFactor | undefined }) {
  const [form, setForm] = useState<Record<string, string>>({});
  return <PolicyQuestion field={field} factor={factor} form={form} setForm={setForm} />;
}
const income: FieldDefinition = {
  id: "monthlyIncome",
  label: "إجمالي الدخل الشهري",
  kind: "numeric_band",
  stage: "applicant",
  required: true,
};

describe("نص income-government-support المساعد تحت حقل الدخل", () => {
  afterEach(cleanup);

  it("نص income-government-support المساعد تحت حقل الدخل: يظهر GOVERNMENT_SUPPORT_HELP_AR مربوطًا بـ aria-describedby، ظاهرًا بلا نافذة", () => {
    render(
      <Harness
        field={income}
        factor={{
          fieldId: "monthlyIncome",
          kind: "numeric_band",
          helpAr: GOVERNMENT_SUPPORT_HELP_AR,
        }}
      />
    );
    const input = screen.getByLabelText(/إجمالي الدخل الشهري/);
    const describedBy = input.getAttribute("aria-describedby") ?? "";
    expect(describedBy).not.toBe("");
    const help = document.getElementById(describedBy);
    expect(help?.textContent).toBe(GOVERNMENT_SUPPORT_HELP_AR);
    expect(help?.tagName).toBe("P");
    expect(help?.hidden).toBe(false);
    expect(screen.getByText(GOVERNMENT_SUPPORT_HELP_AR)).toBeTruthy();
  });

  it("لا يظهر نص مساعد ولا aria-describedby لعامل بلا helpAr، ولا لنص فارغ أو غير نصي", () => {
    for (const factor of [
      { fieldId: "monthlyIncome", kind: "numeric_band" as const },
      { fieldId: "monthlyIncome", kind: "numeric_band" as const, helpAr: "   " },
      { fieldId: "monthlyIncome", kind: "numeric_band" as const, helpAr: 5 as unknown as string },
      undefined,
    ]) {
      render(<Harness field={income} factor={factor} />);
      expect(screen.getByLabelText(/إجمالي الدخل الشهري/).hasAttribute("aria-describedby")).toBe(
        false
      );
      expect(screen.queryByText(GOVERNMENT_SUPPORT_HELP_AR)).toBeNull();
      cleanup();
    }
  });

  it("حقل الاختيار يحمل نصه المساعد أيضًا مربوطًا بالقائمة", () => {
    const housing: FieldDefinition = {
      id: "housing",
      label: "وضع السكن",
      kind: "select",
      options: [
        { id: "rent", labelAr: "إيجار" },
        { id: "owned", labelAr: "ملك" },
      ],
    };
    render(
      <Harness
        field={housing}
        factor={{
          fieldId: "housing",
          kind: "select",
          helpAr: "اختر السكن الذي تقيم فيه الأسرة الآن.",
        }}
      />
    );
    const select = screen.getByLabelText(/وضع السكن/);
    expect(
      document.getElementById(select.getAttribute("aria-describedby") ?? "")?.textContent
    ).toBe("اختر السكن الذي تقيم فيه الأسرة الآن.");
  });

  it("FieldHelpText للصفحات التي ترسم حقلها بنفسها (إعادة التقديم والاستكمال): النص نفسه بمعرّف fieldHelpId، ولا شيء بلا helpAr", () => {
    render(
      <>
        <input aria-label="الدخل" aria-describedby={fieldHelpId("monthlyIncome")} />
        <FieldHelpText
          fieldId="monthlyIncome"
          factor={{
            fieldId: "monthlyIncome",
            kind: "numeric_band",
            helpAr: GOVERNMENT_SUPPORT_HELP_AR,
          }}
        />
      </>
    );
    const help = document.getElementById(
      screen.getByLabelText("الدخل").getAttribute("aria-describedby") ?? ""
    );
    expect(help?.tagName).toBe("P");
    expect(help?.textContent).toBe(GOVERNMENT_SUPPORT_HELP_AR);
    cleanup();
    const { container } = render(
      <FieldHelpText
        fieldId="monthlyIncome"
        factor={{ fieldId: "monthlyIncome", kind: "numeric_band" }}
      />
    );
    expect(container.innerHTML).toBe("");
    expect(fieldHelpId("monthlyIncome")).toBe("help-monthlyIncome");
  });
});
