/**
 * محاور حالة الطلب الثمانية.
 * حالة الطلب لا تُخزَّن قيمةً واحدة، بل ثماني قيم مستقلة (محور لكل جانب: الطلب نفسه، والتحقق من البيانات، والأهلية،
 * والمداولة، والمنحة، والتمويل، والدفع، والاعتراض). كل بطاقة انتقال في shared/workflow/transitions.ts تحدد
 * المحاور التي تشترطها قبل التنفيذ وما يجوز لها أن تغيّره بعده، والثوابت I1 إلى I9 في axisInvariants.ts تحدد التركيبات الممنوعة.
 * المصدر الوحيد لقيم المحاور: يستعمله drizzle/schema.ts (قيم enum)، والمنفّذ، والاشتقاق، والواجهة (للإظهار فقط).
 * الواجهة لا ترسل المحاور أبدًا، والخادم وحده يكتبها عبر server/workflow/executor.ts.
 */

export const AXIS_KEYS = [
  "request",
  "verification",
  "eligibility",
  "deliberation",
  "grant",
  "funding",
  "payment",
  "appeal",
] as const;
export type AxisKey = (typeof AXIS_KEYS)[number];

export const AXIS_VALUES = {
  /** حالة الطلب نفسه: مسودة، فمقدَّم، ثم مسحوب أو مغلق إداريًا أو محسوم (`decided` بعد صدور القرار النهائي). */
  request: ["draft", "submitted", "withdrawn", "administratively_closed", "decided"],
  /** حالة التحقق من البيانات والمستندات (`not_started` للمسودة). */
  verification: ["not_started", "incomplete", "in_progress", "conflicting", "complete"],
  /** نتيجة تقييم القواعد، لا القرار البشري (القرار في application_decisions). */
  eligibility: ["undetermined", "meets", "does_not_meet", "needs_study"],
  /** حالة دراسة اللجنة: من `in_preparation` إلى `awaiting_vote` ثم `awaiting_decision` و`concluded`. */
  deliberation: [
    "not_required",
    "in_preparation",
    "awaiting_vote",
    "awaiting_decision",
    "needs_represent",
    "concluded",
  ],
  /** حالة المنحة بعد القرار. `amended` قيمة محجوزة ولا يكتبها أي مسار حاليًا. */
  grant: ["undetermined", "proposed", "under_approval", "approved", "amended", "cancelled"],
  /** وحدة الصرف معطّلة في هذا الإصدار، فلا يُكتب غير القيمة الأولية. */
  funding: ["unallocated", "reserved", "committed", "released"],
  /** وحدة الصرف معطّلة في هذا الإصدار، فلا يُكتب غير القيمة الأولية. */
  payment: ["not_created", "approved", "in_progress", "on_hold", "succeeded", "failed", "returned"],
  /** حالة الاعتراض على القرار. */
  appeal: ["none", "received", "under_review", "resolved"],
} as const satisfies { readonly [K in AxisKey]: readonly string[] };

export type AxisValue<K extends AxisKey> = (typeof AXIS_VALUES)[K][number];
export type Axes = { [K in AxisKey]: AxisValue<K> };
/** تعديل جزئي على المحاور يعيده معالج البطاقة؛ يُطبَّق بالتتابع في الذاكرة قبل الكتابة في قاعدة البيانات. */
export type AxisPatch = Partial<Axes>;
/** شرط دخول على المحاور: لكل محور مذكور قائمة القيم المقبولة. المحور غير المذكور لا يُشترط. */
export type AxisPredicate = Partial<{ [K in AxisKey]: readonly AxisValue<K>[] }>;

export type RequestStatus = AxisValue<"request">;
export type VerificationStatus = AxisValue<"verification">;
export type EligibilityStatus = AxisValue<"eligibility">;
export type DeliberationStatus = AxisValue<"deliberation">;
export type GrantStatus = AxisValue<"grant">;
export type FundingStatus = AxisValue<"funding">;
export type PaymentStatus = AxisValue<"payment">;
export type AppealStatus = AxisValue<"appeal">;

/** القيم الأولية، وهي الافتراضية في أعمدة support_applications. */
export const INITIAL_AXES: Readonly<Axes> = Object.freeze({
  request: "draft",
  verification: "not_started",
  eligibility: "undetermined",
  deliberation: "not_required",
  grant: "undetermined",
  funding: "unallocated",
  payment: "not_created",
  appeal: "none",
});

/** اسم عمود كل محور في support_applications. */
export const AXIS_COLUMNS = {
  request: "requestStatus",
  verification: "verificationStatus",
  eligibility: "eligibilityStatus",
  deliberation: "deliberationStatus",
  grant: "grantStatus",
  funding: "fundingStatus",
  payment: "paymentStatus",
  appeal: "appealStatus",
} as const satisfies { readonly [K in AxisKey]: string };
export type AxisColumn = (typeof AXIS_COLUMNS)[AxisKey];

/** صف (أو جزء صف) من support_applications يحمل أعمدة المحاور. */
export type AxesRow = { [K in AxisKey as (typeof AXIS_COLUMNS)[K]]: AxisValue<K> };

export function isAxisValue<K extends AxisKey>(axis: K, value: unknown): value is AxisValue<K> {
  return typeof value === "string" && (AXIS_VALUES[axis] as readonly string[]).includes(value);
}

/** يقرأ المحاور من صف الطلب. قيمة غير معروفة (لا تحدث مع enum) تُرفض صراحة بدل إسقاطها صامتة. */
export function axesFromRow(row: AxesRow): Axes {
  const result = {} as Record<AxisKey, string>;
  for (const axis of AXIS_KEYS) {
    const value = row[AXIS_COLUMNS[axis]];
    if (!isAxisValue(axis, value)) throw new Error(`قيمة محور غير معروفة: ${axis}`);
    result[axis] = value;
  }
  return result as Axes;
}

/** يحوّل المحاور (أو تعديلًا جزئيًا) إلى أعمدة support_applications لعبارة UPDATE. */
export function axesToColumns(axes: AxisPatch): Partial<AxesRow> {
  const result: Record<string, string> = {};
  for (const axis of AXIS_KEYS)
    if (axes[axis] !== undefined) result[AXIS_COLUMNS[axis]] = axes[axis]!;
  return result as Partial<AxesRow>;
}

/** يطبّق تعديلًا جزئيًا ويعيد محاور جديدة دون تعديل الأصل. */
export function applyAxisPatch(axes: Axes, patch: AxisPatch): Axes {
  const next = { ...axes };
  for (const axis of AXIS_KEYS) {
    const value = patch[axis];
    if (value === undefined) continue;
    if (!isAxisValue(axis, value)) throw new Error(`قيمة محور غير معروفة: ${axis}`);
    (next as Record<AxisKey, string>)[axis] = value;
  }
  return next;
}

/** هل تحقق المحاور شرط الدخول؟ */
export function axesMatch(axes: Axes, predicate: AxisPredicate): boolean {
  return AXIS_KEYS.every(axis => {
    const allowed = predicate[axis] as readonly string[] | undefined;
    return !allowed || allowed.includes(axes[axis]);
  });
}

/** المحاور التي تغيرت بين حالتين (لعمودي axesBefore وaxesAfter وفروق المخطط الزمني). */
export function changedAxes(before: Axes, after: Axes): AxisKey[] {
  return AXIS_KEYS.filter(axis => before[axis] !== after[axis]);
}

/** كل تركيبات المحاور الممكنة (حاصل الضرب الديكارتي) لاختبارات الخاصية. 403,200 تركيبة بالقيم الحالية. */
export function* allAxesCombinations(): Generator<Axes> {
  const keys = AXIS_KEYS;
  const sizes = keys.map(key => AXIS_VALUES[key].length);
  const index = keys.map(() => 0);
  while (true) {
    const combo = {} as Record<AxisKey, string>;
    keys.forEach((key, i) => (combo[key] = AXIS_VALUES[key][index[i]]));
    yield combo as Axes;
    let position = keys.length - 1;
    while (position >= 0) {
      index[position] += 1;
      if (index[position] < sizes[position]) break;
      index[position] = 0;
      position -= 1;
    }
    if (position < 0) return;
  }
}

export const AXES_COMBINATION_COUNT = AXIS_KEYS.reduce(
  (product, key) => product * AXIS_VALUES[key].length,
  1
);
