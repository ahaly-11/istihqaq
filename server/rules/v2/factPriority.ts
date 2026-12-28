/**
 * ترجيح الحقائق بعد مطابقة الفترة: يُرجَّح بين المصادر داخل الفترة نفسها فقط.
 * مصدر واحد نقي يستورده المحرك (readFact في conditions.ts) والدراسة (adoptedPolicyFacts وpolicyDataFromFacts في caseworkWorkflow.ts،
 * وsourcePriority وoutrankedAdoptions في evidenceValidity.ts)، فلا يختلف ما يقرؤه الشرط عما تراه الدراسة للطلب نفسه.
 *
 *  - الخانة (factSlotKey): المفهوم والفترة (يوم periodStart ويوم periodEnd، والغائب "-"). الترجيح بالمصدر داخل الخانة وحدها: رسمي ثم مستند
 *    ثم إقرار (FACT_SOURCE_KINDS). والتعارض قيمتان مختلفتان في الرتبة نفسها والفترة نفسها؛ وحقيقتان لفترتين مختلفتين لا تتعارضان.
 *  - الحقيقة بلا مصدر (sourceKind = NULL، القائمة قبل) لا تُحسب في خانة فيها حقيقة مرتبة؛ وفي خانة كلها بلا مصدر يبقى الأحدث كما كان.
 *  - بين الخانات (للقيمة الواحدة التي يقرؤها شرط بلا فترة أو تُدمج في data): الخانة الجارية (currentPeriodSlot)، الأحدث فترةً بين المؤرخة
 *    لا الأحدث تسجيلًا ولا الأعلى رتبة من فترة أقدم؛ والخانة بلا فترة تُقارن بها بترتيب التسجيل كما كان قبل.
 */
import { FACT_SOURCE_KINDS, type FactSourceKind } from "@shared/workflow/versioning";

/** ما يلزم الترجيح من الحقيقة: المفهوم والمصدر والفترة (تواريخ محلية منتصف الليل). */
export type SlotFact = {
  id?: number;
  fieldKey: string;
  sourceKind?: FactSourceKind | null;
  periodStart?: Date | null;
  periodEnd?: Date | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** رقم اليوم التقويمي بمكوّناته المحلية، فلا يؤثر فرق التوقيت ولا التوقيت الصيفي. */
const dayNumber = (date: Date) =>
  Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
/** مفتاح يوم الفترة، والفترة الغائبة "-". */
export const factPeriodKey = (date: Date | null | undefined) =>
  date ? String(dayNumber(date)) : "-";
/** خانة الترجيح: المفهوم والفترة؛ الترجيح بالمصدر بعد مطابقة الفترة، فلا تتنافس فترتان. */
export const factSlotKey = (fact: Pick<SlotFact, "fieldKey" | "periodStart" | "periodEnd">) =>
  `${fact.fieldKey}|${factPeriodKey(fact.periodStart)}|${factPeriodKey(fact.periodEnd)}`;
/** رتبة المصدر: رسمي 0 ثم مستند 1 ثم إقرار 2؛ الأصغر أعلى. */
export const factSourceRank = (kind: FactSourceKind) => FACT_SOURCE_KINDS.indexOf(kind);

/** هل للحقيقة فترة (بداية أو نهاية)؟ الخانة بلا فترة لا تُرتَّب بالفترة. */
export const hasPeriod = (fact: Pick<SlotFact, "periodStart" | "periodEnd">) =>
  Boolean(fact.periodStart || fact.periodEnd);

/**
 * ترتيب فترتين مؤرختين من الأقدم إلى الأحدث: يوم النهاية (وإلا البداية)، ثم يوم البداية (وإلا النهاية). الصفر للفترة نفسها.
 * لا يُستدعى لخانة بلا فترة (انظر currentPeriodSlot).
 */
export function comparePeriods(
  left: Pick<SlotFact, "periodStart" | "periodEnd">,
  right: Pick<SlotFact, "periodStart" | "periodEnd">
): number {
  const key = (fact: Pick<SlotFact, "periodStart" | "periodEnd">): [number, number] => {
    const start = fact.periodStart ? dayNumber(fact.periodStart) : null;
    const end = fact.periodEnd ? dayNumber(fact.periodEnd) : null;
    return [end ?? start ?? 0, start ?? end ?? 0];
  };
  const [a, b] = [key(left), key(right)];
  return a[0] - b[0] || a[1] - b[1];
}

/**
 * المعتمدة في خانة واحدة: الأعلى رتبة بين ذات المصدر، أو كلها إن لم يكن فيها ذو مصدر (بلا مصدر، القائمة). ranked يبين أيهما، فالتعارض
 * لا يُعلن إلا بين مرتبة من الرتبة نفسها؛ وبلا مصدر يبقى الأحدث كما كان.
 */
export function slotPreferred<T extends SlotFact>(
  members: readonly T[]
): { top: T[]; ranked: boolean } {
  const ranked = members.filter(fact => fact.sourceKind);
  if (!ranked.length) return { top: [...members], ranked: false };
  const best = Math.min(...ranked.map(fact => factSourceRank(fact.sourceKind!)));
  return { top: ranked.filter(fact => factSourceRank(fact.sourceKind!) === best), ranked: true };
}

/**
 * الخانة الجارية لمفهوم واحد (القيمة الواحدة التي يقرؤها شرط بلا فترة أو تُدمج في data)، والناتج حقائقها بترتيبها الوارد، أو [] لمدخل فارغ.
 * recordOrder ترتيب التسجيل (المحرك: id؛ الدراسة: recordedAt ثم id).
 *  - بين الخانات المؤرخة: الأحدث فترةً (comparePeriods)، لا الأحدث تسجيلًا ولا الأعلى رتبة من فترة أقدم؛ والفترة نفسها في comparePeriods
 *    (بداية بلا نهاية تساوي نهاية بلا بداية في اليوم نفسه) يحسمها الأحدث تسجيلًا.
 *  - والخانة بلا فترة لا ترتيب لها بالفترة: تُقارن بالمؤرخة المختارة بترتيب التسجيل كما كان قبل (التصحيح الأحدث يتقدم)، بأحدث
 *    معتمدة كل منهما (slotPreferred).
 */
export function currentPeriodSlot<T extends SlotFact>(
  facts: readonly T[],
  recordOrder: (left: T, right: T) => number
): T[] {
  const slots = new Map<string, T[]>();
  for (const fact of facts)
    slots.set(factSlotKey(fact), [...(slots.get(factSlotKey(fact)) ?? []), fact]);
  const latestRecord = (members: readonly T[]) =>
    slotPreferred(members).top.reduce((latest, fact) =>
      recordOrder(fact, latest) > 0 ? fact : latest
    );
  let dated: T[] | null = null;
  let undated: T[] | null = null;
  for (const members of Array.from(slots.values())) {
    if (!hasPeriod(members[0])) {
      undated = members;
      continue;
    }
    const order = dated
      ? comparePeriods(members[0], dated[0]) ||
        recordOrder(latestRecord(members), latestRecord(dated))
      : 1;
    if (order > 0) dated = members;
  }
  if (!dated) return undated ?? [];
  if (!undated) return dated;
  return recordOrder(latestRecord(undated), latestRecord(dated)) > 0 ? undated : dated;
}
