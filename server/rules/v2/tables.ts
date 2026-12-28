/**
 * جداول المالية في المحرك v2. الجداول بيانات منشورة داخل النسخة
 * (ruleSchema.tables) ببصمة محتواها، فالمبلغ والتصنيف يُحسبان من جداول النسخة المقيَّمة وحدها لا من بيانات البرامج.
 * وملف shared/fixtures/programs/scoringPrograms.ts مصدر بناء القالب والاختبار فقط.
 *
 *  - المحاور نصف المفتوحة [min, max) بترميز encodeHalfOpenBands القائم من الصفوف المكتوبة نفسها، ومحور الدخل بصف طرفي
 * INCOME_POINTS الأخير («أكثر من 9,600»)، فينشأ طرف الكسور [9600.01، 9601) برمزه ثم [9601، ∞) خارج
 *    المجال. وما خارج كل محور برمزه: undefined_in_version وestimate_unapproved وcommittee_determined.
 * - مخرج المبلغ (النفقة): الخلية تمامًا، ومستواها بـ amountApprovalTier (shared/workflow/benefitRules.ts)، وملاحظات غير
 *    حاجبة. الحد الأدنى في النسخة (minimumAmount) يجعل الخلية دونه «لا تستحق النفقة» ظاهرًا (belowMinimum)، بلا رفع
 * إلى الحد ولا رفض خفي، والمضروب «كل المعالين» (محسوم). ونسخة بلا حد أدنى بسلوك المعلّق كما كان.
 *  - مخرج التصنيف (الإيجار): خلية التصنيف المنشورة، ومعها الاحتياج والوفر. ولا تصنيف بالعتبات خارج الخلايا، ولا ريال
 * هنا: الريال يحسبه T23 من قاعدة المنفعة.
 *  - المدقق (tableFindings): البصمة، والصيغة خلية خلية، وتعارض الشرائح، وشكل التصنيف، وتحذير هبوط الاحتياج.
 */
import { createHash } from "node:crypto";
import { needFor, type NeedGroup } from "@shared/rules/tableEdit";
import { halfOpenRangesOverlap, compareHalfOpenStarts } from "@shared/numericRange";
import {
  INCOME_POINTS,
  INCOME_PRECISION,
  NAFAQA_AMOUNT_TABLE,
  NAFAQA_PER_PERSON,
  NAFAQA_TABLE_COUNTS,
  RENT_CLASSIFICATION_EXCEPTIONS,
  RENT_INCOME_BANDS,
  RENT_NEED_FORMULA,
  RENT_SAVING_TABLE,
  RENT_TABLE_COUNTS,
  type RentClassification,
  type WrittenRange,
} from "@shared/fixtures/programs/scoringPrograms";
import {
  amountApprovalTier,
  belowAmountMinimum,
  MULTIPLIER_CONCEPTS,
} from "@shared/workflow/benefitRules";
import type { HouseholdCounts } from "@shared/workflow/household";
import type { PolicyFinding } from "@shared/workflow/versioning";
import { canonicalJson } from "../../workflow/contract";
import {
  decimalPlaces,
  encodeHalfOpenBands,
  findHalfOpenBands,
  type WrittenBandSpec,
} from "./bands";
import type {
  AmountNote,
  AmountNoteCode,
  AmountOutOfDomain,
  AmountOutputV2,
  AmountPolicyV2,
  ClassificationOutputV2,
  HouseholdContextV2,
  LookupTableV2,
  RuleSchemaV2,
  TableAxisV2,
} from "./evaluate";

const FRACTION_CODE = "band-income-ceiling" as const;
const OUT_OF_DOMAIN: readonly AmountOutOfDomain[] = [
  "undefined_in_version",
  "estimate_unapproved",
  "committee_determined",
];
const RENT_CLASSIFICATIONS: readonly RentClassification[] = ["full", "half", "not_eligible"];

/** sha256(canonicalJson(الجدول بلا contentHash)). يقبل الجدول كاملًا أو بلا بصمته. */
export function tableContentHash(
  table: Omit<LookupTableV2, "contentHash"> | LookupTableV2
): string {
  const { contentHash: _ignored, ...content } = table as LookupTableV2;
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

/** إعادة ختم جدول بعد تعديل محتواه (خلاياه أو معاملاته): البصمة من المحتوى وحده، فلا تتغير إلا بتغيره. */
export function resealTable(
  table: Omit<LookupTableV2, "contentHash"> | LookupTableV2
): LookupTableV2 {
  const { contentHash: _stale, ...content } = table as LookupTableV2;
  return { ...content, contentHash: tableContentHash(content) };
}

// ── بناء المحاور والجداول من بيانات البرامج ──────────────────────────────────────────────────

/** صف «أكثر من 9,600» من INCOME_POINTS نفسه: يغلق آخر شريحة دخل وينشئ شريحة الكسور، ولا رقم جديد. */
const INCOME_TERMINAL = INCOME_POINTS[INCOME_POINTS.length - 1];
const terminalSpec = (row: WrittenRange): WrittenBandSpec => ({
  id: "terminal",
  writtenMin: row.writtenMin,
  writtenMax: row.writtenMax,
  moreThan: row.moreThan,
  labelAr: row.labelAr,
  effects: [],
});

/** محور الدخل: الشرائح المكتوبة ثم الصف الطرفي، فتُفصل bands وfraction، وما بلغ بداية الطرفي above. */
function incomeAxis(
  rows: ReadonlyArray<WrittenRange & { code: string }>,
  above: AmountOutOfDomain
): TableAxisV2 {
  const encoded = encodeHalfOpenBands(
    [
      ...rows.map(row => ({
        id: row.code,
        writtenMin: row.writtenMin,
        writtenMax: row.writtenMax,
        labelAr: row.labelAr,
        effects: [],
      })),
      terminalSpec(INCOME_TERMINAL),
    ],
    {
      precision: INCOME_PRECISION,
      fraction: { id: "fraction", label: "أكثر من 9,600 وأقل من 9,601", effects: [] },
    }
  );
  const fraction = encoded.find(band => band.id === "fraction");
  return {
    key: "income",
    fieldKey: "monthlyIncome",
    label: "إجمالي الدخل الشهري",
    precision: INCOME_PRECISION,
    bands: encoded.slice(0, rows.length),
    below: "undefined_in_version",
    above,
    ...(fraction
      ? {
          fraction: {
            min: fraction.min as number,
            max: fraction.max as number,
            outOfDomain: "undefined_in_version" as const,
            decisionCode: FRACTION_CODE,
          },
        }
      : {}),
  };
}

/** محور العدد: صف لكل عدد من min إلى max، والصف الطرفي «أكثر من max» يغلق آخرها ثم يُحذف (بداية above). */
function countAxis(range: { min: number; max: number }, above: AmountOutOfDomain): TableAxisV2 {
  const rows: WrittenBandSpec[] = [];
  for (let count = range.min; count <= range.max; count++)
    rows.push({
      id: `count-${count}`,
      writtenMin: count,
      writtenMax: count,
      labelAr: String(count),
      effects: [],
    });
  const encoded = encodeHalfOpenBands(
    [
      ...rows,
      {
        id: "terminal",
        writtenMin: range.max + 1,
        writtenMax: null,
        moreThan: range.max,
        labelAr: `أكثر من ${range.max}`,
        effects: [],
      },
    ],
    { precision: 0 }
  );
  return {
    key: "count",
    fieldKey: "dependents",
    label: "عدد المعالين",
    precision: 0,
    bands: encoded.slice(0, rows.length),
    below: "undefined_in_version",
    above,
  };
}

const sealed = (table: Omit<LookupTableV2, "contentHash">): LookupTableV2 => ({
  ...table,
  contentHash: tableContentHash(table),
});

function nafaqaAmountTable(): LookupTableV2 {
  return sealed({
    id: "nafaqa_amount",
    kind: "amount",
    titleAr: "مبلغ النفقة الشهري بعدد المعالين وشريحة الدخل",
    sourceRef: "tpl.nafaqa.amount",
    // ما زاد على آخر صف في عدد المعالين يقدّره الباحث، والدخل فوق 9,600 تقرره اللجنة.
    axes: [
      countAxis(NAFAQA_TABLE_COUNTS, "estimate_unapproved"),
      incomeAxis(NAFAQA_PER_PERSON, "committee_determined"),
    ],
    cells: NAFAQA_AMOUNT_TABLE.map(row => [...row]),
    currency: "SAR",
    period: "monthly",
    formula: {
      expr: "count_times_per_person",
      params: {
        perPerson: NAFAQA_PER_PERSON.map(band => band.perPerson),
        sourceRef: "tpl.nafaqa.perPerson",
      },
    },
  });
}

/** محورا الإيجار: العدد من 2 إلى 10 وما خارجه undefined_in_version، والدخل r1..r5 وما فوقه للدراسة. */
const rentAxes = (): readonly [TableAxisV2, TableAxisV2] => [
  countAxis(RENT_TABLE_COUNTS, "undefined_in_version"),
  incomeAxis(RENT_INCOME_BANDS, "committee_determined"),
];

function rentSavingTable(): LookupTableV2 {
  return sealed({
    id: "rent_saving",
    kind: "saving",
    titleAr: "وفر الإيجار الشهري بعدد المعالين وشريحة الدخل",
    sourceRef: "tpl.rent.saving",
    axes: rentAxes(),
    cells: RENT_SAVING_TABLE.map(row => [...row]),
    currency: "SAR",
    period: "monthly",
    formula: {
      expr: "max0_band_ceiling_minus_need",
      params: {
        ceilings: RENT_INCOME_BANDS.map(band => band.ceiling),
        need: RENT_NEED_FORMULA.map(({ fromCount, toCount, ratePerPerson, houseAmount }) => ({
          fromCount,
          toCount,
          ratePerPerson,
          houseAmount,
        })),
        sourceRef: "tpl.rent.need",
      },
    },
  });
}

/** تصنيف كل خلية: إيجار كامل عدا RENT_CLASSIFICATION_EXCEPTIONS. */
function rentClassificationTable(): LookupTableV2 {
  const axes = rentAxes();
  const cells = axes[0].bands.map(countBand =>
    axes[1].bands.map(
      incomeBand =>
        RENT_CLASSIFICATION_EXCEPTIONS.find(
          item => item.count === countBand.min && item.band === incomeBand.id
        )?.classification ?? "full"
    )
  );
  return sealed({
    id: "rent_classification",
    kind: "classification",
    titleAr: "تصنيف خلايا جدول الإيجار",
    sourceRef: "tpl.rent.classification",
    axes,
    cells,
  });
}

/** جداول القالب من scoringPrograms.ts وحده، نسخًا جديدة في كل استدعاء (لا مرجع مشترك مع بيانات البرنامج). */
export function scoringProgramTables(product: "nafaqa" | "rent"): LookupTableV2[] {
  return product === "nafaqa"
    ? [nafaqaAmountTable()]
    : [rentSavingTable(), rentClassificationTable()];
}

// ── القراءة ──────────────────────────────────────────────────────────────────────────────────

export type TableLookup =
  | {
      kind: "cell";
      value: number | string | null;
      countIndex: number;
      bandIndex: number;
      bandCode: string;
    }
  | {
      kind: "out_of_domain";
      outOfDomain: AmountOutOfDomain;
      axis: "count" | "income";
      decisionCode?: string;
    };

const readNumber = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
    return Number(value);
  return null;
};
const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

type AxisRead =
  | { kind: "band"; index: number }
  | { kind: "out"; outOfDomain: AmountOutOfDomain; decisionCode?: string };

/** قراءة محور واحد: الدقة، ثم below، ثم الشريحة المطابقة، ثم الكسور برمزها، ثم above. وما سوى ذلك (فجوة أو تداخل) غير معرّف. */
function readAxis(axis: TableAxisV2, raw: unknown): AxisRead {
  const undefinedHere: AxisRead = { kind: "out", outOfDomain: "undefined_in_version" };
  const value = readNumber(raw);
  const places = decimalPlaces(raw);
  if (value === null || places === null || places > axis.precision || !axis.bands.length)
    return undefinedHere;
  const first = axis.bands[0];
  if (first.min !== undefined && value < first.min) return { kind: "out", outOfDomain: axis.below };
  const matches = findHalfOpenBands(axis.bands, value);
  if (matches.length === 1) return { kind: "band", index: axis.bands.indexOf(matches[0]) };
  if (matches.length > 1) return undefinedHere;
  if (axis.fraction && value >= axis.fraction.min && value < axis.fraction.max)
    return {
      kind: "out",
      outOfDomain: axis.fraction.outOfDomain,
      decisionCode: axis.fraction.decisionCode,
    };
  const edge = axis.fraction?.max ?? axis.bands[axis.bands.length - 1].max;
  if (edge !== undefined && value >= edge) return { kind: "out", outOfDomain: axis.above };
  return undefinedHere;
}

/** الخلية لقيمتي المحورين في data (العدد ثم الدخل)، أو ما خارج المجال لأول محور يخرج. countOverride يحل محل حقل العدد (مفهوم الأولاد). */
export function lookupTable(
  table: LookupTableV2,
  data: Record<string, unknown>,
  countOverride?: number | null
): TableLookup {
  const indexes: number[] = [];
  for (let position = 0; position < table.axes.length; position++) {
    const axis = table.axes[position];
    const raw = position === 0 && countOverride !== undefined ? countOverride : data[axis.fieldKey];
    const read = readAxis(axis, raw);
    if (read.kind === "out")
      return {
        kind: "out_of_domain",
        outOfDomain: read.outOfDomain,
        axis: axis.key,
        ...(read.decisionCode ? { decisionCode: read.decisionCode } : {}),
      };
    indexes.push(read.index);
  }
  const [countIndex, bandIndex] = indexes;
  return {
    kind: "cell",
    value: table.cells[countIndex]?.[bandIndex] ?? null,
    countIndex,
    bandIndex,
    bandCode: table.axes[1].bands[bandIndex].id,
  };
}

const money = (value: number) => value.toFixed(2);
const note = (code: AmountNoteCode): AmountNote => ({ code, blocking: false });
const perPersonOf = (table: LookupTableV2): readonly unknown[] | null =>
  table.formula?.expr === "count_times_per_person" && Array.isArray(table.formula.params.perPerson)
    ? table.formula.params.perPerson
    : null;
const needGroupsOf = (table: LookupTableV2 | null | undefined): NeedGroup[] | null =>
  table?.formula?.expr === "max0_band_ceiling_minus_need" &&
  Array.isArray(table.formula.params.need)
    ? (table.formula.params.need as NeedGroup[])
    : null;

/**
 * مخرج مبلغ النفقة من جدول kind = amount في النسخة، أو null بلا جدول أو قبل توفر العدد والدخل.
 * المعاملات: amountPolicy للنسخة، وغيابها = الافتراض الأشد (العتبة null: لكل مبلغ) بعنوان الجدول (المعالون).
 * ومع minimumAmount: لا رمز حاجب من المبلغ نفسه، وما دون الحد belowMinimum بملاحظته.
 */
export function nafaqaAmountOutput(
  tables: readonly LookupTableV2[],
  policy: AmountPolicyV2 | undefined,
  data: Record<string, unknown>,
  household: HouseholdContextV2 | null | undefined
): AmountOutputV2 | null {
  const table = tables.find(item => item.kind === "amount");
  if (!table) return null;
  const concept = policy?.multiplierConcept ?? "dependents";
  const higherTierAbove = policy ? policy.higherTierAbove : null;
  const minimumAmount =
    typeof policy?.minimumAmount === "number" && Number.isFinite(policy.minimumAmount)
      ? policy.minimumAmount
      : null;
  const hh = household ?? null;
  const [countAxisDef, incomeAxisDef] = table.axes;
  if (
    isBlank(data[incomeAxisDef.fieldKey]) ||
    (concept === "dependents" && isBlank(data[countAxisDef.fieldKey]))
  )
    return null;
  const count =
    concept === "children"
      ? hh
        ? hh.childrenCount
        : null
      : readNumber(data[countAxisDef.fieldKey]);
  const counts: HouseholdCounts | undefined = hh
    ? {
        membersCount: hh.membersCount,
        dependentsCount: hh.dependentsCount,
        childrenCount: hh.childrenCount,
      }
    : undefined;
  const lookup: TableLookup =
    concept === "children" && !hh
      ? { kind: "out_of_domain", outOfDomain: "undefined_in_version", axis: "count" }
      : lookupTable(table, data, concept === "children" ? count : undefined);
  const decisionCodes: string[] = [];
  const notes: AmountNote[] = [];
  let tableAmount: string | null = null;
  let approvalTier: AmountOutputV2["approvalTier"] = null;
  let outOfDomain: AmountOutOfDomain | undefined;
  let estimateAmount: string | null | undefined;
  let belowMinimum = false;
  if (lookup.kind === "cell" && typeof lookup.value === "number" && Number.isFinite(lookup.value)) {
    tableAmount = money(lookup.value);
    // مستوى المبلغ الجدولي للعرض والحزمة بالدالة الواحدة. والملزم مستوى المبلغ المقترح في T23.
    const tier = amountApprovalTier(lookup.value, higherTierAbove, minimumAmount);
    belowMinimum = belowAmountMinimum(lookup.value, minimumAmount);
    approvalTier = belowMinimum ? null : tier.approvalTier;
    if (tier.minimumPending) decisionCodes.push("nafaqa-minimum-amount");
    if (minimumAmount === null) {
      // نسخة بلا حد أدنى (معلّق فيها): الملاحظة على كل مبلغ نفقة جدولي أيًا كان المستوى، وتبقى بعد الإفراج.
      notes.push(note("nafaqa-minimum-amount"));
      // الاختلاف بين الأولاد والمعالين في لقطة الأسرة «يحتاج قرارًا» في تلك النسخة، فيحجب اعتماد المبلغ.
      // وكذلك إن اختلف العدد المضروب فعلًا (المصرح أو الموثق) عن الأولاد في اللقطة.
      if (
        hh &&
        (hh.childrenCount !== hh.dependentsCount || (count !== null && count !== hh.childrenCount))
      )
        decisionCodes.push("nafaqa-multiplier");
    }
    if (belowMinimum) notes.push(note("nafaqa_below_minimum"));
  } else {
    outOfDomain = lookup.kind === "out_of_domain" ? lookup.outOfDomain : "undefined_in_version";
    if (lookup.kind === "out_of_domain" && lookup.decisionCode)
      decisionCodes.push(lookup.decisionCode);
    if (outOfDomain === "estimate_unapproved") {
      // يمكن عرض حساب افتراضي لعدد يتجاوز الجدول بشرط وسمه غير معتمد: العدد × حد الفرد لشريحة الدخل، وtableAmount يبقى null.
      const income = readAxis(incomeAxisDef, data[incomeAxisDef.fieldKey]);
      const perPerson = income.kind === "band" ? perPersonOf(table)?.[income.index] : undefined;
      estimateAmount =
        typeof perPerson === "number" && count !== null ? money(count * perPerson) : null;
    }
  }
  if (!hh)
    notes.push(
      ...(minimumAmount === null ? [note("nafaqa-multiplier")] : []),
      note("no_household_snapshot")
    );
  else {
    const declared = readNumber(data[countAxisDef.fieldKey]);
    if (declared !== null && declared !== hh.dependentsCount)
      notes.push(note("dependents_mismatch"));
  }
  notes.push(note("income-government-support"));
  return {
    tableAmount,
    currency: "SAR",
    period: table.period ?? "monthly",
    tableId: table.id,
    ...(decisionCodes.length ? { pendingDecisionCode: decisionCodes[0] } : {}),
    decisionCodes,
    approvalTier,
    ...(outOfDomain ? { outOfDomain } : {}),
    ...(estimateAmount !== undefined ? { estimateAmount } : {}),
    ...(belowMinimum ? { belowMinimum: true as const } : {}),
    ...(minimumAmount !== null ? { minimumAmount: money(minimumAmount) } : {}),
    notes,
    multiplier: { concept, count, ...(counts ? { household: counts } : {}) },
  };
}

/**
 * مخرج تصنيف الإيجار من جدول kind = classification في النسخة، ومعه الاحتياج والوفر من جدول kind = saving. null بلا جدول
 * تصنيف أو قبل توفر العدد والدخل. لا مبلغ هنا.
 */
export function rentClassificationOutput(
  tables: readonly LookupTableV2[],
  data: Record<string, unknown>
): ClassificationOutputV2 | null {
  const table = tables.find(item => item.kind === "classification");
  if (!table) return null;
  const saving = tables.find(item => item.kind === "saving") ?? null;
  const [countAxisDef, incomeAxisDef] = table.axes;
  if (isBlank(data[countAxisDef.fieldKey]) || isBlank(data[incomeAxisDef.fieldKey])) return null;
  const count = readNumber(data[countAxisDef.fieldKey]);
  const lookup = lookupTable(table, data);
  const countRead = readAxis(countAxisDef, data[countAxisDef.fieldKey]);
  const incomeRead = readAxis(incomeAxisDef, data[incomeAxisDef.fieldKey]);
  const groups = needGroupsOf(saving);
  const need =
    countRead.kind === "band" && groups && count !== null ? needFor(groups, count) : null;
  const savingLookup = saving ? lookupTable(saving, data) : null;
  const savingValue =
    savingLookup?.kind === "cell" && typeof savingLookup.value === "number"
      ? savingLookup.value
      : null;
  const cell =
    lookup.kind === "cell" && RENT_CLASSIFICATIONS.includes(lookup.value as RentClassification)
      ? (lookup.value as RentClassification)
      : null;
  const outOfDomain: AmountOutOfDomain | undefined = cell
    ? undefined
    : lookup.kind === "out_of_domain"
      ? lookup.outOfDomain
      : "undefined_in_version";
  return {
    value: cell,
    tableId: table.id,
    count,
    incomeBandCode: incomeRead.kind === "band" ? incomeAxisDef.bands[incomeRead.index].id : null,
    needAmount: need === null ? null : money(need),
    savingAmount: savingValue === null ? null : money(savingValue),
    ...(outOfDomain ? { outOfDomain } : {}),
    decisionCodes:
      lookup.kind === "out_of_domain" && lookup.decisionCode ? [lookup.decisionCode] : [],
    notes: [note("income-government-support")],
  };
}

// ── المدقق (يستدعيه policyValidation.ts) ─────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const grouped = (value: number) => value.toLocaleString("en-US");

/**
 * محور مقروء بنيويًا في موضعه (العدد ثم الدخل)، أو رسالة الخلل. ومحور العدد بدقة 0 وصف لكل عدد صحيح متتالية:
 * المدقق يطابق كل صف بالصيغة عند حده الأدنى، فصف يغطي عددين أو صف كسري يمرر خلية لا تتبع الصيغة.
 */
function axisIssue(axis: unknown, position: number): string | null {
  if (!isRecord(axis)) return "المحور غير مقروء.";
  const key = position === 0 ? "count" : "income";
  if (axis.key !== key) return "للجدول محوران بالترتيب: العدد ثم الدخل.";
  if (typeof axis.fieldKey !== "string" || !axis.fieldKey.trim()) return "المحور يحتاج حقله.";
  if (!Number.isInteger(axis.precision) || (axis.precision as number) < 0)
    return "دقة المحور عدد صحيح غير سالب.";
  if (
    !OUT_OF_DOMAIN.includes(axis.below as AmountOutOfDomain) ||
    !OUT_OF_DOMAIN.includes(axis.above as AmountOutOfDomain)
  )
    return "ما دون المحور وما فوقه من قيم «خارج المجال» الثلاث.";
  const bands = Array.isArray(axis.bands) ? axis.bands : [];
  if (!bands.length) return "المحور بلا شرائح.";
  if (
    !bands.every(
      band =>
        isRecord(band) &&
        typeof band.id === "string" &&
        finite(band.min) &&
        (band.max === undefined || (finite(band.max) && band.max > (band.min as number)))
    )
  )
    return "كل شريحة في المحور بمعرّف وحد أدنى رقمي وحد أعلى أكبر منه.";
  if (key === "count") {
    if (axis.precision !== 0)
      return "دقة محور العدد 0: العدد صحيح، وما فيه كسر غير معرّف في النسخة.";
    const unit = bands.every(
      (band, index) =>
        Number.isInteger(band.min) &&
        band.max === (band.min as number) + 1 &&
        (index === 0 || band.min === bands[index - 1].max)
    );
    if (!unit) return "محور العدد صف لكل عدد صحيح، متتالية بلا فجوة ولا صف يغطي عددين.";
  }
  const last = bands[bands.length - 1] as { max?: number };
  if (axis.fraction !== undefined) {
    const fraction = axis.fraction;
    if (
      !isRecord(fraction) ||
      !finite(fraction.min) ||
      !finite(fraction.max) ||
      fraction.min >= fraction.max ||
      fraction.outOfDomain !== "undefined_in_version"
    )
      return "شريحة الكسور غير صالحة.";
    if (last.max !== fraction.min) return "شريحة الكسور لا تلاصق آخر شريحة في المحور.";
    if (fraction.decisionCode !== FRACTION_CODE) return `رمز شريحة الكسور ${FRACTION_CODE} وحده.`;
  }
  if (last.max === undefined) return "آخر شريحة في المحور بلا حد أعلى، فلا يبدأ ما فوقها.";
  return null;
}

type Push = (
  severity: PolicyFinding["severity"],
  code: string,
  messageAr: string,
  path: string
) => void;

/** الأزواج الثلاثة التي يعرفها المحرك (معرّف ← نوع وصيغة). المحرك يقرأ الجدول بنوعه، فنوع لا يطابق معرّفه يُسقط المبلغ صامتًا. */
const TABLE_SPECS: Readonly<
  Record<
    LookupTableV2["id"],
    {
      kind: LookupTableV2["kind"];
      expr?: NonNullable<LookupTableV2["formula"]>["expr"];
      formulaAr?: string;
    }
  >
> = {
  nafaqa_amount: {
    kind: "amount",
    expr: "count_times_per_person",
    formulaAr: "العدد × حد الفرد لشريحة الدخل",
  },
  rent_saving: {
    kind: "saving",
    expr: "max0_band_ceiling_minus_need",
    formulaAr: "سقف الشريحة ناقص الاحتياج، ولا يقل عن صفر",
  },
  rent_classification: { kind: "classification" },
};
const specOf = (id: unknown) =>
  typeof id === "string" && Object.hasOwn(TABLE_SPECS, id)
    ? TABLE_SPECS[id as LookupTableV2["id"]]
    : null;

/** صيغة جدول المبلغ أو الوفر مقروءة كاملة، أو رسالة الخلل: المطابقة خلية خلية لا تُتخطى بصيغة محذوفة أو ناقصة. */
function formulaIssue(
  table: Record<string, unknown>,
  spec: (typeof TABLE_SPECS)[keyof typeof TABLE_SPECS],
  counts: readonly number[],
  bandCount: number
): string | null {
  const formula = isRecord(table.formula) ? table.formula : null;
  const params = formula && isRecord(formula.params) ? formula.params : null;
  if (!formula || !params)
    return `الجدول بلا صيغة، والمطابقة خلية خلية تشترطها. صيغته: ${spec.formulaAr}.`;
  if (formula.expr !== spec.expr) return `صيغة الجدول غير صيغة نوعه. صيغته: ${spec.formulaAr}.`;
  const perBand = (list: unknown) =>
    Array.isArray(list) && list.length === bandCount && list.every(finite);
  if (spec.kind === "amount")
    return perBand(params.perPerson)
      ? null
      : `حد الفرد في الصيغة رقم لكل شريحة دخل (${bandCount} شرائح).`;
  if (!perBand(params.ceilings))
    return `سقوف الشرائح في الصيغة رقم لكل شريحة دخل (${bandCount} شرائح).`;
  const groups =
    Array.isArray(params.need) &&
    params.need.every(
      item =>
        isRecord(item) &&
        [item.fromCount, item.toCount, item.ratePerPerson, item.houseAmount].every(finite)
    )
      ? (params.need as NeedGroup[])
      : null;
  if (!groups)
    return "فئات الاحتياج في الصيغة غير مقروءة: لكل فئة من عدد وإلى عدد ومعدل للفرد ومبلغ للبيت.";
  const uncovered = counts.filter(
    count => groups.filter(group => count >= group.fromCount && count <= group.toCount).length !== 1
  );
  return uncovered.length
    ? `فئات الاحتياج لا تغطي كل عدد في المحور بفئة واحدة: ${uncovered.join("، ")}.`
    : null;
}

/** صيغة الخلية المتوقعة، أو undefined إن لم تُقرأ الصيغة. */
function expectedCell(
  table: Record<string, unknown>,
  countMin: number,
  bandIndex: number
): number | null | undefined {
  const formula = isRecord(table.formula) ? table.formula : null;
  const params = formula && isRecord(formula.params) ? formula.params : null;
  if (!formula || !params) return undefined;
  if (formula.expr === "count_times_per_person") {
    const perPerson = Array.isArray(params.perPerson) ? params.perPerson[bandIndex] : undefined;
    return finite(perPerson) ? countMin * perPerson : undefined;
  }
  if (formula.expr === "max0_band_ceiling_minus_need") {
    const ceiling = Array.isArray(params.ceilings) ? params.ceilings[bandIndex] : undefined;
    const groups =
      Array.isArray(params.need) &&
      params.need.every(
        item =>
          isRecord(item) &&
          [item.fromCount, item.toCount, item.ratePerPerson, item.houseAmount].every(finite)
      )
        ? (params.need as NeedGroup[])
        : null;
    const need = groups ? needFor(groups, countMin) : null;
    return finite(ceiling) && need !== null ? Math.max(0, ceiling - need) : undefined;
  }
  return undefined;
}

/** تحذير هبوط الاحتياج: زيادة معال تخفض الاحتياج، فيُظهر المدقق الأثر ولا يصححه. */
function needDropFindings(
  table: Record<string, unknown>,
  counts: number[],
  path: string,
  push: Push
) {
  const formula = isRecord(table.formula) ? table.formula : null;
  if (
    !formula ||
    formula.expr !== "max0_band_ceiling_minus_need" ||
    !isRecord(formula.params) ||
    !Array.isArray(formula.params.need)
  )
    return;
  const groups = formula.params.need.filter(isRecord) as unknown as NeedGroup[];
  for (let index = 1; index < counts.length; index++) {
    const [before, after] = [needFor(groups, counts[index - 1]), needFor(groups, counts[index])];
    if (before === null || after === null || after >= before) continue;
    push(
      "warning",
      "need_drop_warning",
      `ينخفض الاحتياج من ${grouped(before)} عند ${counts[index - 1]} معالين إلى ${grouped(after)} عند ${counts[index]}: زيادة معال تخفض الاحتياج ${grouped(before - after)} ريال، فيزيد الوفر الجدولي في الشرائح التي يبلغها وقد يتغير التصنيف. قد يُعتمد كما في النص، ويُعرض أثره ولا يُصحح خفية.`,
      `${path}.formula`
    );
  }
}

/** فحوص جداول النسخة ومعاملات المبلغ. لا يرمي لمدخل مشوّه، ونسخة بـ tables: [] بلا أي رمز. */
export function tableFindings(rule: RuleSchemaV2): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const push: Push = (severity, code, messageAr, path) => {
    findings.push({ severity, code, messageAr, path });
  };
  const raw = rule as unknown as Record<string, unknown>;
  if (raw.amountPolicy !== undefined) {
    const policy = raw.amountPolicy;
    const tierOk =
      isRecord(policy) &&
      (policy.higherTierAbove === null ||
        (finite(policy.higherTierAbove) && policy.higherTierAbove >= 0));
    // الحد الأدنى اختياري، وإن أُعلن فرقم غير سالب.
    const minimumOk =
      isRecord(policy) &&
      (policy.minimumAmount === undefined ||
        policy.minimumAmount === null ||
        (finite(policy.minimumAmount) && policy.minimumAmount >= 0));
    if (
      !tierOk ||
      !minimumOk ||
      !(MULTIPLIER_CONCEPTS as readonly unknown[]).includes(
        (policy as Record<string, unknown>).multiplierConcept
      )
    )
      push(
        "error",
        "amount_policy_invalid",
        "معاملات المبلغ: العتبة رقم غير سالب أو فارغة، والحد الأدنى إن أُعلن رقم غير سالب، والعدد المضروب «المعالون» أو «الأولاد» .",
        "ruleSchema.amountPolicy"
      );
  }
  if (raw.tables === undefined) return findings;
  if (!Array.isArray(raw.tables)) {
    push("error", "rule_schema_invalid", "الجداول قائمة.", "ruleSchema.tables");
    return findings;
  }
  const ids = new Set<unknown>();
  raw.tables.forEach((item, index) => {
    const path = `ruleSchema.tables[${index}]`;
    if (!isRecord(item)) return push("error", "table_axis_invalid", "الجدول غير مقروء.", path);
    if (
      typeof item.contentHash !== "string" ||
      tableContentHash(item as unknown as LookupTableV2) !== item.contentHash
    )
      push(
        "error",
        "table_hash_mismatch",
        `بصمة الجدول «${String(item.titleAr ?? item.id)}» لا تطابق محتواه؛ الجدول المنشور لا يُعدَّل إلا بنسخة جديدة.`,
        `${path}.contentHash`
      );
    const spec = specOf(item.id);
    if (!spec || item.kind !== spec.kind)
      return push(
        "error",
        "table_axis_invalid",
        "معرّف الجدول أو نوعه غير معروف للمحرك، أو نوعه لا يطابق معرّفه (المبلغ للنفقة، والوفر والتصنيف للإيجار).",
        path
      );
    if (ids.has(item.id))
      push("error", "table_axis_invalid", `تكرر الجدول «${String(item.id)}» في النسخة.`, path);
    ids.add(item.id);
    const axes = Array.isArray(item.axes) ? item.axes : [];
    if (axes.length !== 2)
      return push("error", "table_axis_invalid", "للجدول محوران: العدد ثم الدخل.", `${path}.axes`);
    let axesOk = true;
    axes.forEach((axis, axisIndex) => {
      const issue = axisIssue(axis, axisIndex);
      if (issue) {
        axesOk = false;
        return push("error", "table_axis_invalid", issue, `${path}.axes[${axisIndex}]`);
      }
      const ordered = [...(axis as TableAxisV2).bands].sort(compareHalfOpenStarts);
      for (let bandIndex = 1; bandIndex < ordered.length; bandIndex++) {
        if (halfOpenRangesOverlap(ordered[bandIndex - 1], ordered[bandIndex])) {
          axesOk = false;
          push(
            "error",
            "table_axis_overlap",
            `شريحتان متعارضتان «${ordered[bandIndex - 1].label}» و«${ordered[bandIndex].label}» في محور الجدول؛ كل قيمة تُقرأ في خلية واحدة.`,
            `${path}.axes[${axisIndex}].bands`
          );
        }
      }
    });
    if (!axesOk) return;
    const [countDef, incomeDef] = axes as TableAxisV2[];
    const cells = Array.isArray(item.cells) ? item.cells : [];
    if (
      cells.length !== countDef.bands.length ||
      !cells.every(row => Array.isArray(row) && row.length === incomeDef.bands.length)
    )
      return push(
        "error",
        "table_axis_invalid",
        `خلايا الجدول لا تطابق محوريه (${countDef.bands.length} × ${incomeDef.bands.length}).`,
        `${path}.cells`
      );
    const counts = countDef.bands.map(band => band.min as number);
    if (spec.expr) {
      const issue = formulaIssue(item, spec, counts, incomeDef.bands.length);
      if (issue) return push("error", "table_formula_mismatch", issue, `${path}.formula`);
    }
    (cells as unknown[][]).forEach((row, rowIndex) =>
      row.forEach((value, column) => {
        const cellPath = `${path}.cells[${rowIndex}][${column}]`;
        if (item.kind === "classification") {
          if (value !== null && !RENT_CLASSIFICATIONS.includes(value as RentClassification))
            push(
              "error",
              "table_classification_shape",
              `خلية التصنيف (${counts[rowIndex]}، ${incomeDef.bands[column].id}) خارج القيم الثلاث: كامل أو نصف أو لا يستحق.`,
              cellPath
            );
          return;
        }
        const expected = expectedCell(item, counts[rowIndex], column);
        // لا تخطٍّ صامت: خلية لا تُحسب صيغتها خطأ.
        if (expected === undefined)
          return push(
            "error",
            "table_formula_mismatch",
            `الخلية (${counts[rowIndex]}، ${incomeDef.bands[column].id}) لا تُحسب من صيغة الجدول، والمطابقة خلية خلية.`,
            cellPath
          );
        if (value !== expected)
          push(
            "error",
            "table_formula_mismatch",
            `الخلية (${counts[rowIndex]}، ${incomeDef.bands[column].id}) = ${String(value)} تخالف الصيغة (${expected === null ? "غير معرّف" : grouped(expected)})؛ المطابقة خلية خلية.`,
            cellPath
          );
      })
    );
    needDropFindings(item, counts, path, push);
  });
  // محورا التصنيف محورا الوفر نفسهما: الاحتياج والوفر يُقرآن مع التصنيف، فلا تصنيف لعدد أو دخل لا وفر له.
  const tables = raw.tables as unknown[];
  const indexOf = (kind: LookupTableV2["kind"]) =>
    tables.findIndex(
      item => isRecord(item) && item.kind === kind && specOf(item.id)?.kind === kind
    );
  const [savingIndex, classificationIndex] = [indexOf("saving"), indexOf("classification")];
  if (classificationIndex >= 0 && savingIndex < 0)
    push(
      "error",
      "table_classification_requires_saving",
      "جدول التصنيف يستلزم جدول الوفر في النسخة: الاحتياج والوفر يُقرآن مع التصنيف.",
      `ruleSchema.tables[${classificationIndex}]`
    );
  if (savingIndex >= 0 && classificationIndex >= 0) {
    const axesOf = (index: number) => (tables[index] as Record<string, unknown>).axes;
    if (canonicalJson(axesOf(savingIndex)) !== canonicalJson(axesOf(classificationIndex)))
      push(
        "error",
        "table_axis_invalid",
        "محورا جدول التصنيف يطابقان محوري جدول الوفر في النسخة: كل خلية تصنيف لها احتياج ووفر.",
        `ruleSchema.tables[${classificationIndex}].axes`
      );
  }
  return findings;
}
