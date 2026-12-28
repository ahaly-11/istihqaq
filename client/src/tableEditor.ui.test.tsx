import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * محرر الجداول. معاينة حية للخلايا المعاد بناؤها، وتحرير شرائح الدخل وفئات الاحتياج والتصنيف، والحفظ إلى updateDraftTable،
 * ورفض الخادم يُبقي النموذج بقيمه (لا شيء يُحفظ ولا يُفقد).
 */
const api = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    criteria: {
      updateDraftTable: {
        useMutation: () => ({ mutateAsync: api.update, isPending: false, error: null }),
      },
    },
  },
}));

import { TableEditor } from "@/components/programEditor/TableEditor";
import { scoringProgramTables } from "../../server/rules/v2/tables";
import { rebuildAmountCells, rebuildTableCells, type EditableTable } from "@shared/rules/tableEdit";

const nafaqa = () => scoringProgramTables("nafaqa") as unknown as Array<Record<string, unknown>>;
const rent = () => scoringProgramTables("rent") as unknown as Array<Record<string, unknown>>;
const onTableSaved = vi.fn();
const ok = (newHash = "h".repeat(64)) => ({
  saved: true,
  changed: true,
  tableId: "x",
  previousHash: "p",
  newHash,
  tableFindings: [],
  message: "حُفظ تعديل الجدول وأُعيد ختمه.",
});

describe("محرر الجداول", () => {
  afterEach(() => {
    cleanup();
    api.update.mockReset();
    onTableSaved.mockReset();
  });

  it("بلا مسودة محفوظة لا تحرير: تنبيه عربي ولا حقول، وبلا جداول لا قسم", () => {
    const { container, rerender } = render(
      <TableEditor versionId={null} tables={nafaqa()} onTableSaved={onTableSaved} />
    );
    expect(screen.getByText(/احفظ المسودة أولًا/)).toBeTruthy();
    expect(container.querySelectorAll("input").length).toBe(0);
    rerender(<TableEditor versionId={5} tables={[]} onTableSaved={onTableSaved} />);
    expect(container.querySelector('[data-testid="table-editor"]')).toBeNull();
  });

  it("جدول المبلغ: تعديل حد الفرد يعيد بناء خلايا المعاينة حيًّا (العدد × حد الفرد)، ثم يُحفظ بمعاملاته لا بخلاياه، ويُعاد الجدول ببصمته الجديدة", async () => {
    const [table] = nafaqa();
    const params = (table.formula as { params: { perPerson: number[] } }).params;
    api.update.mockResolvedValue(ok("a".repeat(64)));
    render(<TableEditor versionId={5} tables={[table]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول المبلغ/));
    const first = screen.getAllByLabelText(/حد الفرد لشريحة/)[0] as HTMLInputElement;
    expect(first.value).toBe(String(params.perPerson[0]));
    const preview = within(screen.getByTestId("table-preview"));
    const count = (table.axes as Array<{ bands: Array<{ min: number }> }>)[0].bands[0].min;
    const before = (table.cells as number[][])[0][0];
    expect(before).toBe(count * params.perPerson[0]);
    const save = screen.getByRole("button", { name: "احفظ قيم الجدول" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(first, { target: { value: String(params.perPerson[0] + 100) } });
    // المعاينة حية: الخلية الأولى = العدد × الحد الجديد.
    expect(
      preview.getAllByText(
        new RegExp(
          `^${new Intl.NumberFormat("en-US").format(count * (params.perPerson[0] + 100))}$`
        )
      )[0]
    ).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(onTableSaved).toHaveBeenCalledTimes(1));
    const sent = api.update.mock.calls[0][0] as {
      versionId: number;
      tableId: string;
      edit: { kind: string; perPerson: number[] };
      idempotencyKey: string;
    };
    expect(sent).toMatchObject({
      versionId: 5,
      tableId: "nafaqa_amount",
      edit: { kind: "amount" },
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(sent.edit.perPerson).toEqual([params.perPerson[0] + 100, ...params.perPerson.slice(1)]);
    const [id, next] = onTableSaved.mock.calls[0] as [
      string,
      { contentHash: string; cells: number[][]; formula: { params: { perPerson: number[] } } },
    ];
    expect(id).toBe("nafaqa_amount");
    expect(next.contentHash).toBe("a".repeat(64));
    expect(next.formula.params.perPerson[0]).toBe(params.perPerson[0] + 100);
    expect(next.cells).toEqual(
      rebuildAmountCells(
        (table.axes as Array<{ bands: Array<{ min: number }> }>)[0].bands.map(band => band.min),
        next.formula.params.perPerson
      )
    );
    expect(screen.getByRole("status").textContent).toContain("أُعيد ختمه");
  });

  it("رفض الخادم (استثناء) يُبقي النموذج بقيمه ويعرض رسالته ولا يستدعي onTableSaved، وإعادة المحاولة بالمفتاح نفسه", async () => {
    const [table] = nafaqa();
    api.update
      .mockRejectedValueOnce(new Error("لا جدول بهذا المعرّف في المسودة."))
      .mockResolvedValue(ok());
    render(<TableEditor versionId={5} tables={[table]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول المبلغ/));
    const first = screen.getAllByLabelText(/حد الفرد لشريحة/)[0] as HTMLInputElement;
    fireEvent.change(first, { target: { value: "777" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    expect((await screen.findByRole("alert")).textContent).toContain("لا جدول بهذا المعرّف");
    expect(first.value).toBe("777");
    expect(onTableSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    await waitFor(() => expect(onTableSaved).toHaveBeenCalledTimes(1));
    expect((api.update.mock.calls[1][0] as { idempotencyKey: string }).idempotencyKey).toBe(
      (api.update.mock.calls[0][0] as { idempotencyKey: string }).idempotencyKey
    );
  });

  it("رد saved:false بملاحظات المدقق يُبقي النموذج ويعرض الأخطاء ولا يُعدّ حفظًا", async () => {
    const [table] = nafaqa();
    api.update.mockResolvedValue({
      saved: false,
      changed: false,
      tableId: "nafaqa_amount",
      previousHash: "p",
      newHash: "p",
      tableFindings: [{ severity: "error", messageAr: "خلية تخالف الصيغة." }],
      message: "لم يُحفظ التعديل: في جداول النسخة خطأ يمنع الحفظ.",
    });
    render(<TableEditor versionId={5} tables={[table]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول المبلغ/));
    const first = screen.getAllByLabelText(/حد الفرد لشريحة/)[0] as HTMLInputElement;
    fireEvent.change(first, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
    expect(alert.textContent).toContain("لم يُحفظ التعديل");
    expect(alert.textContent).toContain("خلية تخالف الصيغة");
    expect(first.value).toBe("5");
    expect(onTableSaved).not.toHaveBeenCalled();
  });

  it("قيمة غير رقمية أو سالبة تمنع الحفظ برسالة، وتقبل الأرقام العربية", () => {
    const [table] = nafaqa();
    render(<TableEditor versionId={5} tables={[table]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول المبلغ/));
    const first = screen.getAllByLabelText(/حد الفرد لشريحة/)[0] as HTMLInputElement;
    fireEvent.change(first, { target: { value: "abc" } });
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("رقمًا غير سالب");
    expect(
      (screen.getByRole("button", { name: "احفظ قيم الجدول" }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.change(first, { target: { value: "٦٠٠" } });
    expect(first.getAttribute("aria-invalid")).toBe("false");
    expect(
      (screen.getByRole("button", { name: "احفظ قيم الجدول" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("جدول الوفر: سقف الشريحة وفئات الاحتياج تُعاد بها الخلايا حيًّا، وفئات لا تغطي كل عدد تمنع الحفظ", async () => {
    const [saving] = rent();
    const params = (
      saving.formula as {
        params: {
          ceilings: number[];
          need: Array<{
            fromCount: number;
            toCount: number;
            ratePerPerson: number;
            houseAmount: number;
          }>;
        };
      }
    ).params;
    api.update.mockResolvedValue(ok("b".repeat(64)));
    render(<TableEditor versionId={5} tables={[saving]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول الوفر/));
    const ceiling = screen.getAllByLabelText(/سقف شريحة/)[0] as HTMLInputElement;
    expect(ceiling.value).toBe(String(params.ceilings[0]));
    fireEvent.change(ceiling, { target: { value: String(params.ceilings[0] + 500) } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    await waitFor(() => expect(onTableSaved).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][0]).toMatchObject({
      tableId: "rent_saving",
      edit: {
        kind: "saving",
        ceilings: [params.ceilings[0] + 500, ...params.ceilings.slice(1)],
        need: params.need,
      },
    });
    const [, next] = onTableSaved.mock.calls[0] as [
      string,
      { cells: unknown; contentHash: string },
    ];
    const expected = rebuildTableCells({
      ...saving,
      formula: {
        ...(saving.formula as object),
        params: { ...params, ceilings: [params.ceilings[0] + 500, ...params.ceilings.slice(1)] },
      },
    } as unknown as EditableTable);
    expect(next.cells).toEqual(expected);
    expect(next.contentHash).toBe("b".repeat(64));
    // فئة الاحتياج الأولى تقصر حدها الأعلى فيبقى عدد بلا فئة: لا حفظ.
    const to = screen.getByLabelText("إلى عدد (الفئة 1)") as HTMLInputElement;
    fireEvent.change(to, { target: { value: String(params.need[0].fromCount) } });
    expect(screen.getByRole("alert").textContent).toContain("لا تغطي كل عدد بفئة واحدة بالضبط");
    expect(
      (screen.getByRole("button", { name: "احفظ قيم الجدول" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("جدول التصنيف: أكورديون لكل عدد معالين، وتغيير خلية واحدة يُرسل classification_cell وحدها، وأكثر من خلية يُرسل القائمة كاملة", async () => {
    const classification = rent()[1];
    const axes = classification.axes as Array<{ bands: Array<{ id: string; min?: number }> }>;
    api.update.mockResolvedValue(ok("c".repeat(64)));
    render(<TableEditor versionId={5} tables={[classification]} onTableSaved={onTableSaved} />);
    fireEvent.click(screen.getByText(/جدول التصنيف/));
    const sections = document.querySelectorAll("details details");
    expect(sections.length).toBe(axes[0].bands.length);
    const firstCount = axes[0].bands[0].min as number;
    const firstBand = axes[1].bands[0].id;
    const selects = within(sections[0] as HTMLElement).getAllByRole(
      "combobox"
    ) as HTMLSelectElement[];
    expect(selects).toHaveLength(axes[1].bands.length);
    expect(selects[0].value).not.toBe("");
    const original = selects[0].value;
    fireEvent.change(selects[0], { target: { value: original === "half" ? "full" : "half" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    await waitFor(() => expect(onTableSaved).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][0]).toMatchObject({
      tableId: "rent_classification",
      edit: {
        kind: "classification_cell",
        count: firstCount,
        band: firstBand,
        classification: original === "half" ? "full" : "half",
      },
    });
    // خليتان معًا: التعديل الكامل بقائمة الاستثناءات.
    const [, saved] = onTableSaved.mock.calls[0] as [string, { cells: unknown[][] }];
    cleanup();
    api.update.mockClear();
    render(
      <TableEditor
        versionId={5}
        tables={[saved as unknown as Record<string, unknown>]}
        onTableSaved={onTableSaved}
      />
    );
    fireEvent.click(screen.getByText(/جدول التصنيف/));
    const again = document.querySelectorAll("details details");
    const a = within(again[0] as HTMLElement).getAllByRole("combobox")[1] as HTMLSelectElement;
    const b = within(again[1] as HTMLElement).getAllByRole("combobox")[0] as HTMLSelectElement;
    fireEvent.change(a, { target: { value: "not_eligible" } });
    fireEvent.change(b, { target: { value: "not_eligible" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ قيم الجدول" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const edit = (
      api.update.mock.calls[0][0] as {
        edit: {
          kind: string;
          exceptions: Array<{ count: number; band: string; classification: string }>;
        };
      }
    ).edit;
    expect(edit.kind).toBe("classification");
    expect(
      edit.exceptions.filter(item => item.classification === "not_eligible").length
    ).toBeGreaterThanOrEqual(2);
  });

  it("حدود اللمس: كل زر وكل ملخص أكورديون بحد 44px، والحقول بخط عشري ثابت الاتجاه", () => {
    render(
      <TableEditor versionId={5} tables={[...nafaqa(), ...rent()]} onTableSaved={onTableSaved} />
    );
    for (const summary of Array.from(document.querySelectorAll("summary")))
      expect(summary.className, summary.textContent ?? "").toContain("min-h-11");
    for (const summary of Array.from(document.querySelectorAll("summary")))
      fireEvent.click(summary);
    for (const button of screen.getAllByRole("button"))
      expect(button.className, button.textContent ?? "").toContain("min-h-11");
    for (const input of Array.from(document.querySelectorAll("input")).filter(
      item => item.type === "text"
    ))
      expect(input.getAttribute("dir")).toBe("ltr");
  });
});
