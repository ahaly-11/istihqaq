/**
 * دوال نقية لتحرير جداول النسخة المنشورة (بلا بصمة وبلا اعتماد على الخادم؛ الختم في server/rules/v2/tables.ts resealTable).
 * لا تغيّر دلالة التقييم ولا معرّفات الجداول ولا محاورها (تحرير المحاور استثناء معلن). شكل الجدول كما في evaluate.ts.
 * - المبلغ: الخلية = العدد × حد الفرد لعمود الدخل.
 * - الوفر: الخلية = max(0، سقف العمود − (العدد × معدل الفئة + مبلغ البيت)).
 * - التصنيف: "full" عدا الاستثناءات المنصوصة.
 */
export type TableCellValue = number | string | null;
export type TableCells = ReadonlyArray<ReadonlyArray<TableCellValue>>;
export type ClassificationValue = "full" | "half" | "not_eligible";
export type ClassificationException = {
  count: number;
  band: string;
  classification: ClassificationValue | null;
};
export type NeedGroup = {
  fromCount: number;
  toCount: number;
  ratePerPerson: number;
  houseAmount: number;
};

/** الحد الأدنى للشكل المقروء هنا من LookupTableV2 (بنيويًا، لتبقى الدالة في shared). */
export type EditableTable = {
  id: string;
  kind: "amount" | "saving" | "classification";
  axes: ReadonlyArray<{ bands: ReadonlyArray<{ id: string; min?: number }> }>;
  cells: TableCells;
  formula?: { expr: string; params: Record<string, unknown> };
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const countMinsOf = (table: EditableTable) => table.axes[0].bands.map(band => band.min as number);

export function rebuildAmountCells(
  countMins: readonly number[],
  perPerson: readonly number[]
): number[][] {
  return countMins.map(count => perPerson.map(rate => count * rate));
}

export function needFor(groups: readonly NeedGroup[], count: number): number | null {
  const group = groups.find(item => count >= item.fromCount && count <= item.toCount);
  return group ? count * group.ratePerPerson + group.houseAmount : null;
}

/** فئة احتياج لا تغطي العدد تعطي null؛ rebuildTableCells لا تصل إليه إلا بتغطية بفئة واحدة بالضبط لكل عدد (حراسة المدقق). */
export function rebuildSavingCells(
  countMins: readonly number[],
  ceilings: readonly number[],
  need: readonly NeedGroup[]
): (number | null)[][] {
  return countMins.map(count => {
    const required = needFor(need, count);
    return ceilings.map(ceiling => (required === null ? null : Math.max(0, ceiling - required)));
  });
}

const CLASSIFICATIONS: readonly unknown[] = ["full", "half", "not_eligible", null];

/** null إن كان أي استثناء خارج المحورين أو بقيمة غير مسموحة أو مكررًا (لا بناء صامت). قيمة الاستثناء تؤخذ كما هي (null تبقى null). */
export function rebuildClassificationCells(
  countMins: readonly number[],
  bandIds: readonly string[],
  exceptions: readonly ClassificationException[]
): (ClassificationValue | null)[][] | null {
  const seen = new Set<string>();
  for (const item of exceptions) {
    if (
      !countMins.includes(item.count) ||
      !bandIds.includes(item.band) ||
      !CLASSIFICATIONS.includes(item.classification)
    )
      return null;
    const key = JSON.stringify([item.count, item.band]);
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return countMins.map(count =>
    bandIds.map(id => {
      const hit = exceptions.find(item => item.count === count && item.band === id);
      return hit ? hit.classification : "full";
    })
  );
}

/** الاستثناءات (كل خلية غير "full") من جدول التصنيف المنشور، بترتيب الصفوف ثم الأعمدة. null إن حملت خلية قيمة خارج المسموح. */
export function classificationExceptionsOf(table: EditableTable): ClassificationException[] | null {
  if (table.axes.length < 2) return null;
  const counts = countMinsOf(table);
  const bands = table.axes[1].bands;
  if (table.cells.length !== counts.length || table.cells.some(row => row.length !== bands.length))
    return null;
  const out: ClassificationException[] = [];
  for (let r = 0; r < table.cells.length; r++) {
    for (let c = 0; c < table.cells[r].length; c++) {
      const value = table.cells[r][c];
      if (!CLASSIFICATIONS.includes(value)) return null;
      if (value !== "full")
        out.push({
          count: counts[r],
          band: bands[c].id,
          classification: value as ClassificationValue | null,
        });
    }
  }
  return out;
}

/**
 * إعادة بناء خلايا الجدول من معاملاته: المبلغ والوفر من formula.params، والتصنيف من exceptions (الافتراضي: ما في الجدول نفسه).
 * null إن لم تُقرأ المعاملات أو خالفت حراسة المدقق (لا بناء صامت).
 */
export function rebuildTableCells(
  table: EditableTable,
  exceptions?: readonly ClassificationException[]
): TableCells | null {
  if (table.axes.length < 2) return null;
  const counts = countMinsOf(table);
  if (!counts.every(finite)) return null;
  const bandCount = table.axes[1].bands.length;
  if (table.cells.length !== counts.length || table.cells.some(row => row.length !== bandCount))
    return null;
  if (table.kind === "classification") {
    const list = exceptions ?? classificationExceptionsOf(table);
    return list
      ? rebuildClassificationCells(
          counts,
          table.axes[1].bands.map(band => band.id),
          list
        )
      : null;
  }
  const formula = table.formula;
  const params = formula?.params;
  if (!formula || !params) return null;
  const perBand = (list: unknown): list is number[] =>
    Array.isArray(list) && list.length === bandCount && list.every(finite);
  if (table.kind === "amount")
    return formula.expr === "count_times_per_person" && perBand(params.perPerson)
      ? rebuildAmountCells(counts, params.perPerson)
      : null;
  if (formula.expr !== "max0_band_ceiling_minus_need") return null;
  const need = params.need;
  const okNeed =
    Array.isArray(need) &&
    need.every(
      item =>
        item && [item.fromCount, item.toCount, item.ratePerPerson, item.houseAmount].every(finite)
    );
  if (!perBand(params.ceilings) || !okNeed) return null;
  const groups = need as NeedGroup[];
  const covered = counts.every(
    count => groups.filter(group => count >= group.fromCount && count <= group.toCount).length === 1
  );
  return covered ? rebuildSavingCells(counts, params.ceilings, groups) : null;
}

/** خلية واحدة بقيمة جديدة، نسخة جديدة ولا تعديل في المكان. يرمي خارج الحدود. */
export function editCell(
  cells: TableCells,
  row: number,
  column: number,
  value: TableCellValue
): TableCellValue[][] {
  if (
    !Number.isInteger(row) ||
    !Number.isInteger(column) ||
    row < 0 ||
    column < 0 ||
    row >= cells.length ||
    column >= cells[row].length
  )
    throw new RangeError("الخلية خارج الجدول");
  return cells.map((line, r) => line.map((cell, c) => (r === row && c === column ? value : cell)));
}
