/**
 * نواة تحرير الجداول. الذهبي: إعادة بناء كل جدول من معاملاته تعيد الخلايا والبصمة تمامًا
 * وتعديل خلية واحدة يغيّر تلك الخلية والبصمة فقط، والتصنيف بلا وفر خطأ في المدقق.
 */
import { describe, expect, it } from "vitest";
import {
  RENT_CLASSIFICATION_EXCEPTIONS,
  RENT_SAVING_TABLE,
  NAFAQA_AMOUNT_TABLE,
} from "@shared/fixtures/programs/scoringPrograms";
import {
  scoringProgramTables,
  resealTable,
  tableContentHash,
  tableFindings,
} from "../../server/rules/v2/tables";
import { classificationExceptionsOf, editCell, rebuildTableCells } from "./tableEdit";

const [AMOUNT] = scoringProgramTables("nafaqa");
const [SAVING, CLASSIFICATION] = scoringProgramTables("rent");

describe("إعادة بناء الخلايا من معاملات الصيغة", () => {
  it("جدول المبلغ يعيد خلايا تمامًا وبالبصمة نفسها", () => {
    const cells = rebuildTableCells(AMOUNT)!;
    expect(cells).toEqual(NAFAQA_AMOUNT_TABLE.map(row => [...row]));
    expect(resealTable({ ...AMOUNT, cells }).contentHash).toBe(AMOUNT.contentHash);
  });
  it("جدول الوفر يعيد خلايا تمامًا وبالبصمة نفسها", () => {
    const cells = rebuildTableCells(SAVING)!;
    expect(cells).toEqual(RENT_SAVING_TABLE.map(row => [...row]));
    expect(resealTable({ ...SAVING, cells }).contentHash).toBe(SAVING.contentHash);
  });
  it("جدول التصنيف يعيد خلايا من الاستثناءات تمامًا وبالبصمة نفسها", () => {
    const exceptions = classificationExceptionsOf(CLASSIFICATION)!;
    expect(exceptions).toEqual(RENT_CLASSIFICATION_EXCEPTIONS.map(item => ({ ...item })));
    const cells = rebuildTableCells(CLASSIFICATION, exceptions)!;
    expect(cells).toEqual(CLASSIFICATION.cells);
    expect(resealTable({ ...CLASSIFICATION, cells }).contentHash).toBe(CLASSIFICATION.contentHash);
  });
  it("تغيير معامل يعيد بناء خلايا العمود وحده", () => {
    const perPerson = [...(AMOUNT.formula!.params.perPerson as number[])];
    perPerson[2] += 10;
    const table = {
      ...AMOUNT,
      formula: { ...AMOUNT.formula!, params: { ...AMOUNT.formula!.params, perPerson } },
    };
    const cells = rebuildTableCells(table)!;
    cells.forEach((row, r) =>
      row.forEach((value, c) => {
        if (c === 2 && AMOUNT.axes[0].bands[r].min !== 0)
          expect(value).not.toBe(AMOUNT.cells[r][c]);
        if (c !== 2) expect(value).toBe(AMOUNT.cells[r][c]);
      })
    );
  });
});

describe("تعديل خلية وإعادة الختم", () => {
  it("تعديل خلية تصنيف واحدة يغيّر تلك الخلية والبصمة فقط", () => {
    const edited = resealTable({
      ...CLASSIFICATION,
      cells: editCell(CLASSIFICATION.cells, 0, 0, "half"),
    });
    expect(edited.cells[0][0]).toBe("half");
    edited.cells.forEach((row, r) =>
      row.forEach((value, c) => {
        if (r !== 0 || c !== 0) expect(value).toBe(CLASSIFICATION.cells[r][c]);
      })
    );
    expect(edited.contentHash).not.toBe(CLASSIFICATION.contentHash);
    expect(edited.contentHash).toBe(tableContentHash(edited));
    expect(CLASSIFICATION.cells[0][0]).toBe("full");
  });
  it("الختم لا يغيّر البصمة ما لم يتغير المحتوى", () => {
    expect(resealTable(CLASSIFICATION).contentHash).toBe(CLASSIFICATION.contentHash);
    expect(resealTable({ ...CLASSIFICATION, contentHash: "stale" }).contentHash).toBe(
      CLASSIFICATION.contentHash
    );
  });
  it("تعديل خلية خارج الجدول يرمي", () => {
    expect(() => editCell(CLASSIFICATION.cells, 99, 0, "full")).toThrow();
  });
});

describe("التصنيف يشترط جدول الوفر", () => {
  const rule = (tables: unknown[]) => ({ tables }) as never;
  it("تصنيف وحده: خطأ", () => {
    expect(tableFindings(rule([CLASSIFICATION])).map(item => item.code)).toContain(
      "table_classification_requires_saving"
    );
  });
  it("تصنيف مع وفره: بلا خطأ", () => {
    expect(tableFindings(rule([SAVING, CLASSIFICATION])).map(item => item.code)).not.toContain(
      "table_classification_requires_saving"
    );
  });
});

describe("خلية التصنيف null (غير معرّف في النسخة) تبقى null", () => {
  it("إعادة البناء تحفظ null ولا تحوّلها إلى full، والختم يطابق الجدول المعدّل", () => {
    const edited = resealTable({
      ...CLASSIFICATION,
      cells: editCell(CLASSIFICATION.cells, 0, 0, null),
    });
    const rebuilt = rebuildTableCells(edited)!;
    expect(rebuilt[0][0]).toBeNull();
    expect(resealTable({ ...edited, cells: rebuilt }).contentHash).toBe(edited.contentHash);
  });
});

describe("لا بناء صامت للتصنيف", () => {
  const base = {
    count: CLASSIFICATION.axes[0].bands[0].min as number,
    band: CLASSIFICATION.axes[1].bands[0].id,
    classification: "half" as const,
  };
  it("نطاق دخل خارج المحور: null", () => {
    expect(rebuildTableCells(CLASSIFICATION, [{ ...base, band: "X" }])).toBeNull();
  });
  it("عدد خارج المحور: null", () => {
    expect(rebuildTableCells(CLASSIFICATION, [{ ...base, count: 99 }])).toBeNull();
  });
  it("خلية مكررة: null", () => {
    expect(
      rebuildTableCells(CLASSIFICATION, [base, { ...base, classification: "not_eligible" }])
    ).toBeNull();
  });
  it("قيمة غير مسموحة: null", () => {
    expect(
      rebuildTableCells(CLASSIFICATION, [{ ...base, classification: "foo" as never }])
    ).toBeNull();
  });
  it("خلية بقيمة غير مسموحة في الجدول نفسه: null", () => {
    expect(
      rebuildTableCells({ ...CLASSIFICATION, cells: editCell(CLASSIFICATION.cells, 0, 0, "foo") })
    ).toBeNull();
    expect(
      classificationExceptionsOf({
        ...CLASSIFICATION,
        cells: editCell(CLASSIFICATION.cells, 0, 0, 5),
      })
    ).toBeNull();
  });
});

describe("حراسة صيغة المبلغ والوفر", () => {
  const withFormula = (table: typeof AMOUNT, patch: Record<string, unknown>, expr?: string) =>
    ({
      ...table,
      formula: {
        expr: expr ?? table.formula!.expr,
        params: { ...table.formula!.params, ...patch },
      },
    }) as never;
  it("صيغة غير المتوقعة: null", () => {
    expect(
      rebuildTableCells({ ...AMOUNT, formula: { ...AMOUNT.formula!, expr: "bogus" } } as never)
    ).toBeNull();
    expect(
      rebuildTableCells({
        ...SAVING,
        formula: { ...SAVING.formula!, expr: "count_times_per_person" },
      } as never)
    ).toBeNull();
  });
  it("perPerson أقصر من الشرائح: null", () => {
    expect(
      rebuildTableCells(
        withFormula(AMOUNT, { perPerson: (AMOUNT.formula!.params.perPerson as number[]).slice(1) })
      )
    ).toBeNull();
  });
  it("ceilings أقصر من الشرائح: null", () => {
    expect(
      rebuildTableCells(
        withFormula(SAVING, { ceilings: (SAVING.formula!.params.ceilings as number[]).slice(1) })
      )
    ).toBeNull();
  });
  it("حد أدنى غير منته في محور العدد: null", () => {
    const axes = AMOUNT.axes.map((axis, i) =>
      i === 0
        ? { ...axis, bands: axis.bands.map((b, j) => (j === 0 ? { ...b, min: undefined } : b)) }
        : axis
    );
    expect(rebuildTableCells({ ...AMOUNT, axes } as never)).toBeNull();
  });
});

describe("التعديل اليدوي لجدول صيغة يُرفض رغم البصمة الجديدة", () => {
  it("خلية مبلغ معدّلة ومختومة: table_formula_mismatch لمسارها وحده", () => {
    const edited = resealTable({ ...AMOUNT, cells: editCell(AMOUNT.cells, 1, 1, 12345) });
    const findings = tableFindings({ tables: [edited] } as never).filter(
      item => item.code === "table_formula_mismatch"
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].path).toMatch(/cells\[1\]\[1\]$/);
  });
});

describe("حراسة شكل الجدول", () => {
  const dropRow = (cells: typeof CLASSIFICATION.cells) => cells.slice(1);
  it("تصنيف بصف ناقص: null وليس صفًا كاملًا مبطّنًا", () => {
    const table = { ...CLASSIFICATION, cells: dropRow(CLASSIFICATION.cells) };
    expect(classificationExceptionsOf(table)).toBeNull();
    expect(rebuildTableCells(table)).toBeNull();
  });
  it("صف بخلية زائدة: null بلا رمي", () => {
    const cells = CLASSIFICATION.cells.map((row, r) => (r === 0 ? [...row, "full" as const] : row));
    const table = { ...CLASSIFICATION, cells };
    expect(() => classificationExceptionsOf(table)).not.toThrow();
    expect(classificationExceptionsOf(table)).toBeNull();
    expect(rebuildTableCells(table)).toBeNull();
  });
  it("جدول بمحور واحد: null", () => {
    const table = { ...CLASSIFICATION, axes: CLASSIFICATION.axes.slice(0, 1) };
    expect(classificationExceptionsOf(table)).toBeNull();
    expect(rebuildTableCells(table)).toBeNull();
    expect(rebuildTableCells({ ...AMOUNT, axes: AMOUNT.axes.slice(0, 1) })).toBeNull();
  });
  it("مبلغ بعدد صفوف مختلف أو صف بطول مختلف: null", () => {
    expect(rebuildTableCells({ ...AMOUNT, cells: AMOUNT.cells.slice(1) })).toBeNull();
    expect(
      rebuildTableCells({
        ...AMOUNT,
        cells: AMOUNT.cells.map((row, r) => (r === 0 ? row.slice(1) : row)),
      })
    ).toBeNull();
  });
});

describe("تغطية فئات الاحتياج في الوفر", () => {
  const need = SAVING.formula!.params.need as {
    fromCount: number;
    toCount: number;
    ratePerPerson: number;
    houseAmount: number;
  }[];
  const withNeed = (groups: unknown[], ceilings?: number[]) =>
    ({
      ...SAVING,
      formula: {
        ...SAVING.formula!,
        params: { ...SAVING.formula!.params, need: groups, ...(ceilings ? { ceilings } : {}) },
      },
    }) as never;
  it("فئات متداخلة: null", () => {
    expect(rebuildTableCells(withNeed([...need, { ...need[0] }]))).toBeNull();
  });
  it("فئات تترك عددًا بلا تغطية: null", () => {
    expect(rebuildTableCells(withNeed(need.slice(1)))).toBeNull();
  });
  it("تغيير سقف واحد يغيّر عموده وحده", () => {
    const ceilings = [...(SAVING.formula!.params.ceilings as number[])];
    ceilings[1] += 100000;
    const cells = rebuildTableCells(withNeed(need, ceilings))!;
    cells.forEach((row, r) =>
      row.forEach((value, c) => {
        if (c !== 1) expect(value).toBe(SAVING.cells[r][c]);
      })
    );
    expect(cells.some((row, r) => row[1] !== SAVING.cells[r][1])).toBe(true);
  });
  it("تغيير معدل فئة يغيّر صفوف نطاقها وحدها", () => {
    const changed = need.map((group, i) =>
      i === 0 ? { ...group, ratePerPerson: group.ratePerPerson + 50 } : group
    );
    const cells = rebuildTableCells(withNeed(changed))!;
    SAVING.axes[0].bands.forEach((band, r) => {
      const inGroup =
        (band.min as number) >= need[0].fromCount && (band.min as number) <= need[0].toCount;
      if (!inGroup) expect(cells[r]).toEqual(SAVING.cells[r]);
    });
    expect(cells.some((row, r) => JSON.stringify(row) !== JSON.stringify(SAVING.cells[r]))).toBe(
      true
    );
  });
});
