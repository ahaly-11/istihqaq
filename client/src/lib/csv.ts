/**
 * ملف CSV يفتحه Excel بالعربية: يبدأ بـ BOM، وكل خلية بين علامتي تنصيص.
 * الخلية التي تبدأ بـ = أو + أو - أو @ (أو بمسافة جدولة أو سطر) قد ينفّذها برنامج الجداول معادلةً، والاسم يكتبه المتقدم؛ فتسبقها علامة '
 * فتُقرأ نصًا.
 */
const FORMULA_START = /^[=+\-@\t\r\n]/;

export function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = typeof value === "string" && FORMULA_START.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  return `\uFEFF${rows.map(row => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function downloadCsv(
  filename: string,
  rows: ReadonlyArray<ReadonlyArray<string | number | null>>
) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
