/**
 * زر «؟»: لا يسرق اسم الحقل حين يسبقه داخل <label> (العنصر span بدور زر، لا <button> «القابل للتسمية»)، ويفتح البطاقة
 * بأسطرها الأربعة باللمس ولوحة المفاتيح، ولا يبدّل خانة الاختيار التي يشاركها التسمية.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/fieldHelp", () => ({
  fieldHelp: (key: string) =>
    key === "test.threshold"
      ? {
          title: "النقاط المطلوبة للقبول",
          what: "أقل مجموع نقاط يُعدّ عنده الطلب مستوفيًا.",
          changes: "الطلب الذي يبلغه يُقرأ مستوفيًا بعد التصويت.",
          where: "في نتيجة كل طلب.",
          example: "65 من 100.",
        }
      : undefined,
}));

import { HelpTip } from "@/components/HelpTip";

afterEach(cleanup);

describe("زر «؟» بجانب اسم الحقل", () => {
  it("داخل <label> قبل الحقل: يبقى الحقل هدف التسمية واسمه كما هو", () => {
    render(
      <label>
        النقاط المطلوبة للقبول
        <HelpTip k="test.threshold" />
        <input type="number" />
      </label>
    );
    const field = screen.getByLabelText("النقاط المطلوبة للقبول");
    expect(field.tagName).toBe("INPUT");
    expect((field as HTMLInputElement).labels?.length).toBe(1);
    const tip = screen.getByRole("button", { name: "ما «النقاط المطلوبة للقبول»؟" });
    expect(tip.tagName).toBe("SPAN");
    expect(tip.getAttribute("tabindex")).toBe("0");
    expect(tip.className).toContain("min-h-11");
  });

  it("اللمس يفتح البطاقة بأسطرها الأربعة، ومفتاح Enter كذلك", async () => {
    render(
      <label>
        النقاط المطلوبة للقبول
        <HelpTip k="test.threshold" />
        <input />
      </label>
    );
    fireEvent.click(screen.getByTestId("help-tip"));
    const card = await screen.findByTestId("help-card");
    for (const heading of ["ما هذا؟", "ماذا يغيّر؟", "أين ترى أثره؟", "مثال"])
      expect(card.textContent).toContain(heading);
    expect(card.textContent).toContain("65 من 100.");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "فهمت" }));
    cleanup();
    render(
      <label>
        النقاط المطلوبة للقبول
        <HelpTip k="test.threshold" />
        <input />
      </label>
    );
    fireEvent.keyDown(screen.getByTestId("help-tip"), { key: "Enter" });
    expect(await screen.findByTestId("help-card")).toBeTruthy();
  });

  it("لمس «؟» داخل تسمية خانة اختيار لا يبدّلها", () => {
    render(
      <label>
        <input type="checkbox" />
        اعتماد مزدوج
        <HelpTip k="test.threshold" />
      </label>
    );
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(screen.getByTestId("help-tip"));
    expect(box.checked).toBe(false);
  });

  it("مفتاح بلا بطاقة لا يرسم شيئًا (والعقد fieldHelp.contract يمنعه)", () => {
    const { container } = render(<HelpTip k="missing.key" />);
    expect(container.textContent).toBe("");
  });
});
