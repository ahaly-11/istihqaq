export type NumericRange = {
  min?: number;
  max?: number;
  minInclusive?: boolean;
  maxInclusive?: boolean;
};

const isDefined = (value: number | undefined): value is number => value !== undefined;
export const includesMinimum = (range: NumericRange) => range.minInclusive !== false;
export const includesMaximum = (range: NumericRange) => range.maxInclusive !== false;

export function isEmptyNumericRange(range: NumericRange) {
  if (!isDefined(range.min) || !isDefined(range.max)) return false;
  if (range.min > range.max) return true;
  return range.min === range.max && (!includesMinimum(range) || !includesMaximum(range));
}

export function matchesNumericRange(value: number, range: NumericRange) {
  const lower =
    !isDefined(range.min) || (includesMinimum(range) ? value >= range.min : value > range.min);
  const upper =
    !isDefined(range.max) || (includesMaximum(range) ? value <= range.max : value < range.max);
  return lower && upper;
}

export function numericRangesOverlap(left: NumericRange, right: NumericRange) {
  if (isEmptyNumericRange(left) || isEmptyNumericRange(right)) return false;
  const leftStartsAfterRightEnds =
    isDefined(left.min) &&
    isDefined(right.max) &&
    (left.min > right.max ||
      (left.min === right.max && (!includesMinimum(left) || !includesMaximum(right))));
  const rightStartsAfterLeftEnds =
    isDefined(right.min) &&
    isDefined(left.max) &&
    (right.min > left.max ||
      (right.min === left.max && (!includesMinimum(right) || !includesMaximum(left))));
  return !leftStartsAfterRightEnds && !rightStartsAfterLeftEnds;
}

/** أكبر عدد صحيح يشمله الحد الأعلى وأصغر عدد صحيح يشمله الحد الأدنى، مع احترام خيار «يشمل الحد». */
const highestIncludedInteger = (max: number, inclusive: boolean) =>
  inclusive || !Number.isInteger(max) ? Math.floor(max) : max - 1;
const lowestIncludedInteger = (min: number, inclusive: boolean) =>
  inclusive || !Number.isInteger(min) ? Math.ceil(min) : min + 1;

export function numericRangesHaveGap(left: NumericRange, right: NumericRange) {
  if (!isDefined(left.max) || !isDefined(right.min)) return false;
  return (
    lowestIncludedInteger(right.min, includesMinimum(right)) >
    highestIncludedInteger(left.max, includesMaximum(left)) + 1
  );
}

export function compareNumericRangeStarts(left: NumericRange, right: NumericRange) {
  if (!isDefined(left.min) && !isDefined(right.min)) return 0;
  if (!isDefined(left.min)) return -1;
  if (!isDefined(right.min)) return 1;
  if (left.min !== right.min) return left.min - right.min;
  if (includesMinimum(left) === includesMinimum(right)) return 0;
  return includesMinimum(left) ? -1 : 1;
}

const number = (value: number) =>
  new Intl.NumberFormat("ar-SA", { maximumFractionDigits: 4 }).format(value);

export function describeNumericRange(range: NumericRange) {
  if (isDefined(range.min) && isDefined(range.max)) {
    if (range.min === range.max && includesMinimum(range) && includesMaximum(range))
      return `يساوي ${number(range.min)}`;
    const start = includesMinimum(range)
      ? `من ${number(range.min)}`
      : `أكبر من ${number(range.min)}`;
    const end = includesMaximum(range)
      ? `حتى ${number(range.max)}`
      : `وأقل من ${number(range.max)}`;
    return `${start} ${end}`;
  }
  if (isDefined(range.min))
    return includesMinimum(range) ? `${number(range.min)} فأكثر` : `أكثر من ${number(range.min)}`;
  if (isDefined(range.max))
    return includesMaximum(range) ? `حتى ${number(range.max)}` : `أقل من ${number(range.max)}`;
  return "غير محدد";
}

// ── الشرائح نصف المفتوحة [min, max) لقواعد v2. لا تمس الدوال أعلاه، فمسار v1 (legacy_closed) لا يتغير. ──

/** شريحة نصف مفتوحة: الحد الأدنى شامل والأعلى غير شامل. غياب min = بلا حد أدنى، وغياب max = إلى ما لا نهاية. */
export type HalfOpenRange = { min?: number; max?: number };

/** min <= value < max. */
export function matchesHalfOpenRange(value: number, range: HalfOpenRange) {
  return (
    (!isDefined(range.min) || value >= range.min) && (!isDefined(range.max) || value < range.max)
  );
}

/** نصف المفتوح فارغ إذا min >= max (فـ [5,5) لا يطابق شيئًا). */
export function isEmptyHalfOpenRange(range: HalfOpenRange) {
  return isDefined(range.min) && isDefined(range.max) && range.min >= range.max;
}

/** تداخل نصفي مفتوحين: [a,b) و[c,d) يتداخلان إذا a < d و c < b (الحد المشترك b = c لا تداخل). */
export function halfOpenRangesOverlap(left: HalfOpenRange, right: HalfOpenRange) {
  if (isEmptyHalfOpenRange(left) || isEmptyHalfOpenRange(right)) return false;
  const leftBeforeRight = isDefined(left.max) && isDefined(right.min) && left.max <= right.min;
  const rightBeforeLeft = isDefined(right.max) && isDefined(left.min) && right.max <= left.min;
  return !leftBeforeRight && !rightBeforeLeft;
}

/** فجوة متصلة: right.min > left.max، ولا شيء غير ذلك. فـ [0,1401) ثم [1401,…) بلا فجوة، ولا افتراض أعداد صحيحة. */
export function continuousGap(left: HalfOpenRange, right: HalfOpenRange) {
  return isDefined(left.max) && isDefined(right.min) && right.min > left.max;
}

export function compareHalfOpenStarts(left: HalfOpenRange, right: HalfOpenRange) {
  if (!isDefined(left.min) && !isDefined(right.min)) return 0;
  if (!isDefined(left.min)) return -1;
  if (!isDefined(right.min)) return 1;
  return left.min - right.min;
}

/** وصف عربي صريح لنصف المفتوح، مثل «من 1,401 إلى أقل من 3,201» (ملاحظة الحدود في المعالج). */
export function describeHalfOpenRange(range: HalfOpenRange) {
  if (isDefined(range.min) && isDefined(range.max))
    return `من ${number(range.min)} إلى أقل من ${number(range.max)}`;
  if (isDefined(range.min)) return `${number(range.min)} فأكثر`;
  if (isDefined(range.max)) return `أقل من ${number(range.max)}`;
  return "غير محدد";
}
