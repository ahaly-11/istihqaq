/**
 * محرر الجداول: يحرر قيم جداول النسخة الثلاثة (المبلغ، والوفر، والتصنيف) بمعاملاتها لا بخلاياها، ويعرض معاينة حية لما ستكون عليه الخلايا
 * (rebuildTableCells المشتركة مع الخادم). الحفظ إلى criteria.updateDraftTable: الخادم يعيد بناء الخلايا ويعيد الختم ويعيد ملاحظات المدقق، ولا يحفظ
 * شيئًا عند الرفض، فيبقى النموذج بقيمه مع رسالة الرفض. تحرير محاور الجدول وإضافة جداول جديدة خارج نطاق هذا المحرر (استثناء معلن).
 */
import React, { useId, useMemo, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { HelpTip } from "@/components/HelpTip";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey } from "@/lib/support";
import { parseArabicNumber } from "@shared/rules/programFields";
import {
  classificationExceptionsOf,
  rebuildTableCells,
  type ClassificationException,
  type ClassificationValue,
  type EditableTable,
  type NeedGroup,
} from "@shared/rules/tableEdit";

type TableRecord = Record<string, unknown>;
type AxisBand = { id: string; label?: string; min?: number };
const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const bandsOf = (table: TableRecord, axis: 0 | 1): AxisBand[] => {
  const axes = Array.isArray(table.axes) ? table.axes : [];
  const bands = asRecord(axes[axis]).bands;
  return Array.isArray(bands) ? (bands as AxisBand[]) : [];
};
const bandLabel = (band: AxisBand) => band.label ?? band.id;
const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
/** نص الرقم للحقل: الأرقام لاتينية بلا فواصل آلاف (يقبلها parseArabicNumber ولا يلتبس بإدخال). */
const textOf = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const amountCell = (value: unknown) =>
  typeof value === "number"
    ? money.format(value)
    : value === null || value === undefined
      ? "غير معرّف"
      : String(value);

const CLASSIFICATION_LABELS: Record<string, string> = {
  full: "كامل",
  half: "نصف",
  not_eligible: "غير مستحق",
  none: "غير معرّف",
};
const classificationKey = (value: unknown) =>
  value === null || value === undefined ? "none" : String(value);
const fromClassificationKey = (key: string): ClassificationValue | null =>
  key === "none" ? null : (key as ClassificationValue);

type SavedResult = {
  saved: boolean;
  changed: boolean;
  newHash: string;
  tableFindings: Array<{ severity: string; messageAr: string }>;
  message: string;
};

/** الجدول بعد حفظ ناجح كما يحفظه الخادم: معاملاته الجديدة وخلاياه المعاد بناؤها وبصمته الجديدة. */
export function tableAfterEdit(
  table: TableRecord,
  formulaParams: Record<string, unknown> | null,
  cells: unknown,
  newHash: string
): TableRecord {
  const formula = asRecord(table.formula);
  return {
    ...table,
    ...(formulaParams ? { formula: { ...formula, params: formulaParams } } : {}),
    cells,
    contentHash: newHash,
  };
}

function useTableSave(versionId: number | null, tableId: string) {
  const mutation = trpc.criteria.updateDraftTable.useMutation();
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SavedResult | null>(null);
  const run = async (edit: unknown, onDone: (result: SavedResult) => void) => {
    if (versionId === null) return;
    setError(null);
    setResult(null);
    try {
      const out = (await mutation.mutateAsync({
        versionId,
        tableId,
        edit: edit as never,
        idempotencyKey: key,
      })) as SavedResult;
      setResult(out);
      if (out.saved) {
        setKey(newIdempotencyKey());
        onDone(out);
      }
    } catch (failure) {
      // الرفض لا يغيّر شيئًا في الخادم ولا في النموذج: يبقى بقيمه ليصحح المسؤول، وتبقى المحاولة بمفتاحها.
      setError(
        failure instanceof Error && failure.message
          ? failure.message
          : "تعذر حفظ الجدول. حاول مرة أخرى."
      );
    }
  };
  return { run, pending: mutation.isPending, error, result };
}

function SaveRow({
  disabled,
  pending,
  onSave,
  error,
  result,
}: {
  disabled: boolean;
  pending: boolean;
  onSave: () => void;
  error: string | null;
  result: SavedResult | null;
}) {
  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        onClick={onSave}
        disabled={disabled || pending}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
      >
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}احفظ قيم الجدول
      </button>
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
        >
          {error}
        </p>
      )}
      {result && !result.saved && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-900"
        >
          <p className="font-bold">{result.message}</p>
          <ul className="mt-1 list-disc space-y-1 pr-5">
            {result.tableFindings
              .filter(item => item.severity === "error")
              .map((item, index) => (
                <li key={index}>{item.messageAr}</li>
              ))}
          </ul>
        </div>
      )}
      {result?.saved && (
        <div
          role="status"
          className="rounded-xl border border-brand-200 bg-brand-50 p-3 text-xs leading-5 text-brand-950"
        >
          <p className="font-bold">{result.message}</p>
          {result.tableFindings
            .filter(item => item.severity !== "error")
            .map((item, index) => (
              <p key={index} className="mt-1">
                {item.messageAr}
              </p>
            ))}
        </div>
      )}
    </div>
  );
}

function CountPicker({
  table,
  value,
  onChange,
}: {
  table: TableRecord;
  value: number;
  onChange: (next: number) => void;
}) {
  const id = useId();
  const counts = bandsOf(table, 0);
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-black text-slate-700">
        عدد المعالين للمعاينة
        <HelpTip k="programEditor.tablePreviewCount" />
      </label>
      <select
        id={id}
        value={value}
        onChange={event => onChange(Number(event.target.value))}
        className={field}
      >
        {counts.map((band, index) => (
          <option key={band.id} value={index}>
            {bandLabel(band)}
          </option>
        ))}
      </select>
    </div>
  );
}

function AmountEditor({
  table,
  versionId,
  onSaved,
}: {
  table: TableRecord;
  versionId: number | null;
  onSaved: (table: TableRecord) => void;
}) {
  // htmlFor يُبقي كل خانة مرتبطة باسمها، فزر «؟» قبلها داخل التسمية كان سيصير هو العنصر المسمّى.
  const id = useId();
  const params = asRecord(asRecord(table.formula).params);
  const income = bandsOf(table, 1);
  const initial = Array.isArray(params.perPerson)
    ? (params.perPerson as unknown[]).map(textOf)
    : [];
  const [values, setValues] = useState<string[]>(initial);
  const [countIndex, setCountIndex] = useState(0);
  const save = useTableSave(versionId, String(table.id));
  const parsed = values.map(value => (value.trim() === "" ? null : parseArabicNumber(value)));
  const valid =
    parsed.length === income.length && parsed.every(value => value !== null && value >= 0);
  const candidate = valid
    ? {
        ...table,
        formula: { ...asRecord(table.formula), params: { ...params, perPerson: parsed } },
      }
    : null;
  const cells = useMemo(
    () => (candidate ? rebuildTableCells(candidate as unknown as EditableTable) : null),
    [candidate]
  );
  const changed = valid && JSON.stringify(parsed) !== JSON.stringify(params.perPerson);
  if (!initial.length)
    return <p className="text-xs text-slate-600">هذا الجدول بلا معاملات قابلة للتحرير هنا.</p>;
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-slate-600">
        اكتب حد الفرد لكل شريحة دخل. مبلغ كل خلية = عدد المعالين × حد الفرد، وتُعاد الخلايا وبصمة
        الجدول عند الحفظ.
      </p>
      <div className="space-y-2">
        {income.map((band, index) => (
          <label
            key={band.id}
            htmlFor={`${id}-${index}`}
            className="block text-xs font-black text-slate-700"
          >
            حد الفرد لشريحة «{bandLabel(band)}»<HelpTip k="programEditor.tablePerPerson" />
            <input
              id={`${id}-${index}`}
              type="text"
              inputMode="decimal"
              dir="ltr"
              value={values[index] ?? ""}
              aria-invalid={parsed[index] === null || (parsed[index] as number) < 0}
              onChange={event =>
                setValues(current =>
                  current.map((item, position) => (position === index ? event.target.value : item))
                )
              }
              className={field}
            />
          </label>
        ))}
      </div>
      {!valid && (
        <p role="alert" className="text-xs font-bold text-rose-800">
          اكتب في كل شريحة رقمًا غير سالب.
        </p>
      )}
      {cells && (
        <div data-testid="table-preview" className="rounded-xl bg-slate-50 p-3">
          <CountPicker table={table} value={countIndex} onChange={setCountIndex} />
          <ul className="mt-2 space-y-1 text-xs">
            {income.map((band, index) => (
              <li key={band.id} className="flex justify-between gap-2">
                <span>{bandLabel(band)}</span>
                <b dir="ltr" className="tabular-nums">
                  {amountCell(cells[countIndex]?.[index])}
                </b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SaveRow
        disabled={!changed || !cells}
        pending={save.pending}
        error={save.error}
        result={save.result}
        onSave={() =>
          void save.run({ kind: "amount", perPerson: parsed }, out =>
            onSaved(tableAfterEdit(table, { ...params, perPerson: parsed }, cells, out.newHash))
          )
        }
      />
    </div>
  );
}

type NeedText = { fromCount: string; toCount: string; ratePerPerson: string; houseAmount: string };
const needTextOf = (group: unknown): NeedText => {
  const item = asRecord(group);
  return {
    fromCount: textOf(item.fromCount),
    toCount: textOf(item.toCount),
    ratePerPerson: textOf(item.ratePerPerson),
    houseAmount: textOf(item.houseAmount),
  };
};
/** خانة معامل في فئة احتياج ومعها بطاقة «؟» بمفتاحه (كانت حلقة على قائمة التسميات، والمفتاح يُمرَّر لكل معامل). */
function NeedField({
  id,
  label,
  help,
  index,
  value,
  invalid,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  index: number;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label htmlFor={id} className="block text-xs font-black text-slate-700">
      {label} (الفئة {index + 1})<HelpTip k={help} />
      <input
        id={id}
        type="text"
        inputMode="decimal"
        dir="ltr"
        value={value}
        aria-invalid={invalid}
        onChange={event => onChange(event.target.value)}
        className={field}
      />
    </label>
  );
}

function SavingEditor({
  table,
  versionId,
  onSaved,
}: {
  table: TableRecord;
  versionId: number | null;
  onSaved: (table: TableRecord) => void;
}) {
  const id = useId();
  const params = asRecord(asRecord(table.formula).params);
  const income = bandsOf(table, 1);
  const [ceilings, setCeilings] = useState<string[]>(
    Array.isArray(params.ceilings) ? (params.ceilings as unknown[]).map(textOf) : []
  );
  const [need, setNeed] = useState<NeedText[]>(
    Array.isArray(params.need) ? (params.need as unknown[]).map(needTextOf) : []
  );
  const [countIndex, setCountIndex] = useState(0);
  const save = useTableSave(versionId, String(table.id));
  const num = (value: string) => (value.trim() === "" ? null : parseArabicNumber(value));
  const parsedCeilings = ceilings.map(num);
  const parsedNeed = need.map(group => ({
    fromCount: num(group.fromCount),
    toCount: num(group.toCount),
    ratePerPerson: num(group.ratePerPerson),
    houseAmount: num(group.houseAmount),
  }));
  const numbersOk =
    parsedCeilings.length === income.length &&
    parsedCeilings.every(value => value !== null && value >= 0) &&
    parsedNeed.length > 0 &&
    parsedNeed.every(group => Object.values(group).every(value => value !== null && value >= 0));
  const candidateParams = numbersOk
    ? { ...params, ceilings: parsedCeilings, need: parsedNeed as NeedGroup[] }
    : null;
  const cells = useMemo(
    () =>
      candidateParams
        ? rebuildTableCells({
            ...table,
            formula: { ...asRecord(table.formula), params: candidateParams },
          } as unknown as EditableTable)
        : null,
    [candidateParams, table]
  );
  const changed =
    numbersOk &&
    (JSON.stringify(parsedCeilings) !== JSON.stringify(params.ceilings) ||
      JSON.stringify(parsedNeed) !== JSON.stringify(params.need));
  if (!ceilings.length)
    return <p className="text-xs text-slate-600">هذا الجدول بلا معاملات قابلة للتحرير هنا.</p>;
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-slate-600">
        وفر الخلية = سقف شريحة الدخل ناقص احتياج الأسرة (عدد المعالين × معدل الفئة + مبلغ البيت)،
        وأقله صفر. اكتب سقف كل شريحة وفئات الاحتياج.
      </p>
      <div className="space-y-2">
        {income.map((band, index) => (
          <label
            key={band.id}
            htmlFor={`${id}-ceiling-${index}`}
            className="block text-xs font-black text-slate-700"
          >
            سقف شريحة «{bandLabel(band)}»<HelpTip k="programEditor.tableCeiling" />
            <input
              id={`${id}-ceiling-${index}`}
              type="text"
              inputMode="decimal"
              dir="ltr"
              value={ceilings[index] ?? ""}
              aria-invalid={parsedCeilings[index] === null}
              onChange={event =>
                setCeilings(current =>
                  current.map((item, position) => (position === index ? event.target.value : item))
                )
              }
              className={field}
            />
          </label>
        ))}
      </div>
      <fieldset className="space-y-2">
        <legend className="text-xs font-black text-slate-700">
          فئات الاحتياج
          <HelpTip k="programEditor.tableNeedGroups" />
        </legend>
        {need.map((group, index) => {
          const props = (name: keyof NeedText) => ({
            id: `${id}-need-${index}-${name}`,
            index,
            value: group[name],
            invalid: num(group[name]) === null,
            onChange: (value: string) =>
              setNeed(current =>
                current.map((item, position) =>
                  position === index ? { ...item, [name]: value } : item
                )
              ),
          });
          return (
            <div key={index} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
              <p className="text-xs font-black">الفئة {index + 1}</p>
              <div className="grid grid-cols-2 gap-2">
                <NeedField
                  label="من عدد"
                  help="programEditor.needFromCount"
                  {...props("fromCount")}
                />
                <NeedField label="إلى عدد" help="programEditor.needToCount" {...props("toCount")} />
                <NeedField
                  label="معدل الفرد"
                  help="programEditor.needRate"
                  {...props("ratePerPerson")}
                />
                <NeedField
                  label="مبلغ البيت"
                  help="programEditor.needHouse"
                  {...props("houseAmount")}
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  setNeed(current => current.filter((_, position) => position !== index))
                }
                disabled={need.length === 1}
                className="inline-flex min-h-11 items-center gap-1 text-xs font-black text-rose-700 disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                احذف الفئة {index + 1}
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() =>
            setNeed(current => [
              ...current,
              { fromCount: "", toCount: "", ratePerPerson: "", houseAmount: "" },
            ])
          }
          className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-black"
        >
          <Plus className="h-4 w-4" aria-hidden />
          أضف فئة احتياج
        </button>
      </fieldset>
      {!numbersOk && (
        <p role="alert" className="text-xs font-bold text-rose-800">
          اكتب في كل حقل رقمًا غير سالب.
        </p>
      )}
      {numbersOk && !cells && (
        <p role="alert" className="text-xs font-bold text-rose-800">
          فئات الاحتياج لا تغطي كل عدد بفئة واحدة بالضبط؛ صحح الحدود قبل الحفظ.
        </p>
      )}
      {cells && (
        <div data-testid="table-preview" className="rounded-xl bg-slate-50 p-3">
          <CountPicker table={table} value={countIndex} onChange={setCountIndex} />
          <ul className="mt-2 space-y-1 text-xs">
            {income.map((band, index) => (
              <li key={band.id} className="flex justify-between gap-2">
                <span>{bandLabel(band)}</span>
                <b dir="ltr" className="tabular-nums">
                  {amountCell(cells[countIndex]?.[index])}
                </b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SaveRow
        disabled={!changed || !cells}
        pending={save.pending}
        error={save.error}
        result={save.result}
        onSave={() =>
          void save.run({ kind: "saving", ceilings: parsedCeilings, need: parsedNeed }, out =>
            onSaved(tableAfterEdit(table, candidateParams, cells, out.newHash))
          )
        }
      />
    </div>
  );
}

function ClassificationEditor({
  table,
  versionId,
  onSaved,
}: {
  table: TableRecord;
  versionId: number | null;
  onSaved: (table: TableRecord) => void;
}) {
  const id = useId();
  const counts = bandsOf(table, 0);
  const income = bandsOf(table, 1);
  const original = (Array.isArray(table.cells) ? table.cells : []) as unknown[][];
  const [cells, setCells] = useState<string[][]>(() =>
    original.map(row => row.map(classificationKey))
  );
  const save = useTableSave(versionId, String(table.id));
  const diffs: Array<{ row: number; column: number }> = [];
  cells.forEach((row, r) =>
    row.forEach((value, c) => {
      if (value !== classificationKey(original[r]?.[c])) diffs.push({ row: r, column: c });
    })
  );
  const exceptions = (): ClassificationException[] | null =>
    classificationExceptionsOf({
      ...table,
      cells: cells.map(row => row.map(fromClassificationKey)),
    } as unknown as EditableTable);
  const build = () => {
    const list = exceptions();
    if (!list) return null;
    if (diffs.length === 1) {
      const { row, column } = diffs[0];
      return {
        kind: "classification_cell",
        count: counts[row].min as number,
        band: income[column].id,
        classification: fromClassificationKey(cells[row][column]),
      };
    }
    return { kind: "classification", exceptions: list };
  };
  if (!original.length)
    return <p className="text-xs text-slate-600">هذا الجدول بلا خلايا للتحرير.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs leading-5 text-slate-600">
        كل خلية «كامل» ما لم تُنصَّ على غير ذلك. افتح عدد المعالين لتعدّل تصنيف كل شريحة دخل فيه؛ تتغير
        الخلايا المعدلة وحدها وتُعاد البصمة عند الحفظ.
      </p>
      {counts.map((count, r) => {
        const changedHere = cells[r].filter(
          (value, c) => value !== classificationKey(original[r]?.[c])
        ).length;
        const exceptionsHere = cells[r].filter(value => value !== "full").length;
        return (
          <details key={count.id} className="rounded-xl border border-slate-200 bg-white">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 text-sm font-black">
              <span>عدد المعالين {bandLabel(count)}</span>
              <span className="text-xs font-bold text-slate-600">
                {exceptionsHere ? `${exceptionsHere} استثناء` : "كلها كاملة"}
                {changedHere ? " · معدّل" : ""}
              </span>
            </summary>
            <div className="space-y-2 p-3">
              {income.map((band, c) => (
                <label
                  key={band.id}
                  htmlFor={`${id}-${r}-${c}`}
                  className="block text-xs font-black text-slate-700"
                >
                  {bandLabel(band)} (عدد {bandLabel(count)})
                  <HelpTip k="programEditor.tableClassificationCell" />
                  <select
                    id={`${id}-${r}-${c}`}
                    value={cells[r][c]}
                    onChange={event =>
                      setCells(current =>
                        current.map((row, rowIndex) =>
                          rowIndex === r
                            ? row.map((value, colIndex) =>
                                colIndex === c ? event.target.value : value
                              )
                            : row
                        )
                      )
                    }
                    className={field}
                  >
                    {Object.entries(CLASSIFICATION_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </details>
        );
      })}
      <SaveRow
        disabled={diffs.length === 0 || !exceptions()}
        pending={save.pending}
        error={save.error}
        result={save.result}
        onSave={() => {
          const edit = build();
          if (edit)
            void save.run(edit, out =>
              onSaved(
                tableAfterEdit(
                  table,
                  null,
                  cells.map(row => row.map(fromClassificationKey)),
                  out.newHash
                )
              )
            );
        }}
      />
    </div>
  );
}

const KIND_LABELS: Record<string, string> = {
  amount: "جدول المبلغ",
  saving: "جدول الوفر",
  classification: "جدول التصنيف",
};

/** محرر قيم الجداول: بطاقة مطوية لكل جدول. بلا مسودة محفوظة لا يُحرَّر شيء (الحفظ يبدأ من الخادم). */
export function TableEditor({
  versionId,
  tables,
  onTableSaved,
}: {
  versionId: number | null;
  tables: TableRecord[];
  onTableSaved: (tableId: string, table: TableRecord) => void;
}) {
  if (!tables.length) return null;
  return (
    <section
      data-testid="table-editor"
      aria-label="تحرير قيم الجداول"
      className="mt-5 rounded-2xl border border-violet-200 bg-violet-50/60 p-4"
    >
      <h3 className="font-black text-violet-950">تحرير قيم الجداول</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        تعدّل قيم الجداول القائمة وحدها؛ أما محاورها فلا تتغير، وإضافة جدول جديد ليست متاحة هنا. يُعاد
        ختم الجدول (بصمته) عند كل حفظ ناجح.
      </p>
      {versionId === null && (
        <p
          role="note"
          className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"
        >
          احفظ المسودة أولًا ثم حرّر قيم الجداول.
        </p>
      )}
      <div className="mt-3 space-y-2">
        {tables.map((table, index) => {
          const id = String(table.id ?? index);
          const kind = String(table.kind);
          return (
            <details key={id} className="rounded-xl border border-violet-200 bg-white">
              <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-black">
                {KIND_LABELS[kind] ?? "جدول"}:{" "}
                {typeof table.titleAr === "string" ? table.titleAr : "جدول محفوظ"}
              </summary>
              <div className="p-3">
                {versionId === null ? (
                  <p className="text-xs text-slate-600">لا تحرير قبل حفظ المسودة.</p>
                ) : kind === "amount" ? (
                  <AmountEditor
                    table={table}
                    versionId={versionId}
                    onSaved={next => onTableSaved(id, next)}
                  />
                ) : kind === "saving" ? (
                  <SavingEditor
                    table={table}
                    versionId={versionId}
                    onSaved={next => onTableSaved(id, next)}
                  />
                ) : kind === "classification" ? (
                  <ClassificationEditor
                    table={table}
                    versionId={versionId}
                    onSaved={next => onTableSaved(id, next)}
                  />
                ) : (
                  <p className="text-xs text-slate-600">نوع جدول غير معروف للتحرير.</p>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}
