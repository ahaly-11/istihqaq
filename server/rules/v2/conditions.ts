/**
 * الشروط في المحرك v2: تقييم كل شرط (وكل ضابط، في controls.ts) بثلاثة أسئلة متتابعة.
 * دوال نقية: لا تحمّل شيئًا ولا تكتب؛ ConditionInput يبنيه evaluateV2 من data وctx.
 *
 * الأسئلة، ولكل منها ناتجه المحفوظ وحده: هل ينطبق الشرط (appliesWhen وitemTypes)؟ وما الحقيقة (true/false/unknown/unverifiable/partial)؟ وهل يكفي الدليل؟
 *  - غياب قيمة الانطباق unknown لا not_applicable، و«لا» تبقى «لا»، و«غير معروف» لا تصير «لا» أبدًا.
 *  - الأثر: block لا يصدر إلا من شرط ملزم (strengthMayBlock)؛ غير الملزم لا يمنع، فيُعرض
 *    للمعلومة (inform) أو يُحال (refer) كما أعلنته النسخة.
 * - التقويم وتاريخ المرجع قراران صريحان: undecided يُحسب بالتقويمين (gregorian وislamic-umalqura عبر Intl) وبالتاريخين (المرجعي
 *    للطلب وتاريخ التقييم، يوم الرياض)، والاختلاف decision_required برمزه بدل اختيار أحدهما.
 * - الحقيقة الجزئية (partial): عمر الدين يثبت الجزء الزمني وحده، فالناتج partial لا true.
 */
import { decisionTitleAr } from "@shared/decisionTitles";
import {
  CALENDAR_DECISION_CODE,
  REFERENCE_DATE_DECISION_CODE,
  strengthMayBlock,
  type Applicability,
  type Calendar,
  type CalendarComparison,
  type ConditionEffect,
  type ConditionEvaluationV2,
  type ConditionFactV2,
  type ConditionOutcomeV2,
  type ConditionSubject,
  type ConditionV2,
  type EvidenceSufficiency,
  type JudgmentForEngine,
  type JudgmentRequestV2,
  type Predicate,
  type Truth,
} from "@shared/rules/conditionsV2";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { currentPeriodSlot, slotPreferred } from "./factPriority";
import { judgmentAssessment, judgmentFor } from "./judgments";

export type ConditionInput = {
  data: Record<string, unknown>;
  facts?: readonly ConditionFactV2[];
  itemType?: string | null;
  referenceDate: Date | null;
  evaluationDate: Date | null;
  judgments: readonly JudgmentForEngine[];
};

/**
 * قرار معلّق تعلنه النسخة على الشرط أو الضابط نفسه (pendingDecisions[].affects يضم "conditions.{id}" أو "controls.{id}"، والجزء
 * المتأثر لا يُؤتمت)، مثل المدد الفارغة (health-wait-duration): الحقيقة unknown والأثر decision_required برمزه.
 */
export type PendingItemDecision = { decisionCode: string };

// ── قراءة القيم والحقائق ──

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");
/** قيمة الحقيقة كما تُحفظ (application_facts.value قد يكون {value}). */
const scalar = (value: unknown): unknown =>
  value !== null && typeof value === "object" && !(value instanceof Date) && "value" in value
    ? (value as { value: unknown }).value
    : value;
const sameScalar = (left: unknown, right: unknown) => String(left).trim() === String(right).trim();

type FactReading = {
  state: "known" | "missing" | "unverifiable" | "conflicting";
  value?: unknown;
  verified: boolean;
};

/** القيمتان قراءة واحدة: النص نفسه، أو المنطق نفسه إن كان أحدهما منطقيًا («نعم» = true)، أو العدد نفسه، أو اليوم نفسه. */
function sameReading(left: unknown, right: unknown): boolean {
  if (sameScalar(left, right)) return true;
  if (typeof left === "boolean" || typeof right === "boolean")
    return readBoolean(left) !== null && readBoolean(left) === readBoolean(right);
  const number = (value: unknown) =>
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (Number.isFinite(number(left)) && Number.isFinite(number(right)))
    return number(left) === number(right);
  const [leftDate, rightDate] = [dateValue(left), dateValue(right)];
  return leftDate !== null && rightDate !== null && leftDate.getTime() === rightDate.getTime();
}

/**
 * قيمة مفتاح للشرط (الطبقات الثلاث، وترجيح المصادر بعد مطابقة الفترة، ولا ترجيح صامت).
 * الترجيح من factPriority.ts، المصدر نفسه الذي تقرؤه الدراسة (adoptedPolicyFacts وsourcePriority)
 *  - إن وُجدت حقيقة verified: تُؤخذ الخانة الجارية (currentPeriodSlot؛ الخانة المفهوم والفترة: الأحدث فترةً بين المؤرخة، والخانة بلا فترة
 *    تُقارن بها بترتيب التسجيل)، ففترتان مختلفتان لا تتعارضان ولا يغلب مصدر أعلى من فترة أقدم. وفي الخانة الأعلى رتبة (slotPreferred؛ ما بلا مصدر لا يُحسب إن وُجدت مرتبة)
 *    قيمة واحدة = القراءة بدليل كافٍ (أحدثها)، وأكثر من قيمة في الرتبة نفسها والفترة نفسها = conflicting بلا ترجيح؛ وما بلا مصدر وحده أحدثه.
 *    والقيمة في data (إقرار، أو قيمة معتمدة مدموجة بـ policyDataFromFacts بالترجيح نفسه) إن خالفتها فالقراءة conflicting (غير معروف، لا «نعم»
 *    ولا «لا»): الإقرار لا يغلب الدليل المعتمد، ولا يُختار أحدهما صامتًا.
 *  - بلا حقيقة verified: آخر حقيقة unverifiable تجعلها «متعذر التحقق»، وconflicting تجعلها «غير معروف»، ولو صرّح بها المتقدم؛ وإلا
 *    فقيمة data ثم آخر حقيقة غير فارغة، بدليل غير كافٍ.
 */
function readFact(key: string, input: ConditionInput): FactReading {
  const facts = (input.facts ?? [])
    .filter(fact => fact.fieldKey === key)
    .sort((a, b) => a.id - b.id);
  const verified = facts.filter(
    fact => fact.evidenceState === "verified" && !isBlank(scalar(fact.value))
  );
  const own = Object.prototype.hasOwnProperty.call(input.data, key) ? input.data[key] : undefined;
  if (verified.length) {
    const { top, ranked } = slotPreferred(
      currentPeriodSlot(verified, (left, right) => left.id - right.id)
    );
    const value = scalar(top[top.length - 1].value);
    if (ranked && top.some(fact => !sameReading(scalar(fact.value), value)))
      return { state: "conflicting", verified: false };
    if (!isBlank(own) && !sameReading(own, value)) return { state: "conflicting", verified: false };
    return { state: "known", value, verified: true };
  }
  const latest = facts[facts.length - 1];
  if (latest?.evidenceState === "unverifiable") return { state: "unverifiable", verified: false };
  if (latest?.evidenceState === "conflicting") return { state: "conflicting", verified: false };
  const value = !isBlank(own)
    ? own
    : [...facts]
        .reverse()
        .map(fact => scalar(fact.value))
        .find(item => !isBlank(item));
  if (isBlank(value)) return { state: "missing", verified: false };
  return { state: "known", value, verified: false };
}

/** قراءة منطقية صارمة: ما لا يُقرأ نعم أو لا يبقى null (غير معروف)، لا «لا». */
function readBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "yes", "1", "نعم"].includes(text)) return true;
    if (["false", "no", "0", "لا"].includes(text)) return false;
  }
  return null;
}

function valueMatches(actual: unknown, expected: string | number | boolean): boolean {
  if (typeof expected === "boolean") return readBoolean(actual) === expected;
  if (typeof expected === "number") {
    const number =
      typeof actual === "number"
        ? actual
        : typeof actual === "string" && actual.trim() !== ""
          ? Number(actual)
          : Number.NaN;
    return number === expected;
  }
  return sameScalar(actual, expected);
}

// ── الانطباق ──

/** الانطباق ثلاثي القيم: غياب القيمة أو تعذرها unknown لا not_applicable. all وany بمنطق كلين، وnot يبقي المجهول مجهولًا. */
export function evaluatePredicate(
  predicate: Predicate | undefined,
  input: ConditionInput
): Applicability {
  if (!predicate) return "applicable";
  switch (predicate.op) {
    case "equals":
    case "in": {
      const reading = readFact(predicate.factKey, input);
      if (reading.state !== "known") return "unknown";
      const hit =
        predicate.op === "equals"
          ? valueMatches(reading.value, predicate.value)
          : (predicate.values ?? []).some(value => valueMatches(reading.value, value));
      return hit ? "applicable" : "not_applicable";
    }
    case "item_type":
      if (isBlank(input.itemType)) return "unknown";
      return (predicate.itemTypes ?? []).includes(input.itemType as string)
        ? "applicable"
        : "not_applicable";
    case "all": {
      const results = (predicate.predicates ?? []).map(item => evaluatePredicate(item, input));
      return results.includes("not_applicable")
        ? "not_applicable"
        : results.includes("unknown")
          ? "unknown"
          : "applicable";
    }
    case "any": {
      const results = (predicate.predicates ?? []).map(item => evaluatePredicate(item, input));
      return results.includes("applicable")
        ? "applicable"
        : results.includes("unknown")
          ? "unknown"
          : "not_applicable";
    }
    case "not": {
      const inner = evaluatePredicate(predicate.predicate, input);
      return inner === "unknown"
        ? "unknown"
        : inner === "applicable"
          ? "not_applicable"
          : "applicable";
    }
    default:
      return "unknown";
  }
}

// ── التواريخ والتقويمان (Date محلية منتصف الليل لتاريخ تقويمي بتوقيت الرياض) ──

type Ymd = { y: number; m: number; d: number };
const ymdOf = (date: Date): Ymd => ({
  y: date.getFullYear(),
  m: date.getMonth() + 1,
  d: date.getDate(),
});
/** يوم الرياض للحظة: Date محلية منتصف الليل (كما riyadhCalendarDate في periodic.ts). */
export const riyadhDay = (instant: Date): Date => {
  const riyadh = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  return new Date(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate());
};
const HIJRI_FORMAT = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
  timeZone: "UTC",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
function hijriOf(date: Date): Ymd | null {
  const parts = Object.fromEntries(
    HIJRI_FORMAT.formatToParts(
      new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12))
    ).map(part => [part.type, part.value])
  );
  const ymd = {
    y: Number.parseInt(parts.year ?? "", 10),
    m: Number.parseInt(parts.month ?? "", 10),
    d: Number.parseInt(parts.day ?? "", 10),
  };
  return Number.isFinite(ymd.y) && Number.isFinite(ymd.m) && Number.isFinite(ymd.d) ? ymd : null;
}
/** السنوات المكتملة (ageBasis = completed_years): لا تكتمل السنة قبل يوم ذكراها في التقويم نفسه. */
const completedYears = (from: Ymd, to: Ymd) =>
  to.y - from.y - (to.m < from.m || (to.m === from.m && to.d < from.d) ? 1 : 0);

/** تاريخ من قيمة حقيقة: "YYYY-MM-DD" تاريخ تقويمي، ولحظة ISO يوم الرياض لها، وDate تاريخها المحلي. غير ذلك null. */
function dateValue(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime())
      ? null
      : new Date(value.getFullYear(), value.getMonth(), value.getDate());
  if (typeof value !== "string") return null;
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
      ? date
      : null;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const instant = new Date(text);
    return Number.isNaN(instant.getTime()) ? null : riyadhDay(instant);
  }
  return null;
}

/**
 * هل مضت minYears سنة مكتملة من from إلى to؟ gregorian وhijri_umm_al_qura صريحان. undecided: يُحسب بالتقويمين، فاتفاقهما
 * يعطي النتيجة، واختلافهما result = null وdecisionCode = CALENDAR_DECISION_CODE، ونتيجة كل تقويم للعرض.
 */
export function compareDates(
  from: Date,
  to: Date,
  minYears: number,
  calendar: Calendar
): { result: boolean | null; calendar?: CalendarComparison; decisionCode?: string } {
  const gregorian = completedYears(ymdOf(from), ymdOf(to)) >= minYears;
  const hijriFrom = calendar === "gregorian" ? null : hijriOf(from);
  const hijriTo = calendar === "gregorian" ? null : hijriOf(to);
  const hijri = hijriFrom && hijriTo ? completedYears(hijriFrom, hijriTo) >= minYears : null;
  if (calendar === "gregorian") return { result: gregorian };
  if (calendar === "hijri_umm_al_qura") return { result: hijri };
  if (hijri !== null && hijri === gregorian)
    return { result: gregorian, calendar: { gregorian, hijri } };
  return { result: null, calendar: { gregorian, hijri }, decisionCode: CALENDAR_DECISION_CODE };
}

/**
 * التواريخ التي يُقارن إليها شرط date_compare. إلى حقيقة: تاريخها وحده (وغيابها []). إلى reference_date: undecided (أو غياب referenceBasis)
 * = [التاريخ المرجعي للطلب، تاريخ التقييم] بيوم الرياض، وغياب أحدهما [] مع الرمز REFERENCE_DATE_DECISION_CODE؛ والصريح تاريخه وحده (وغيابه [] بلا رمز).
 */
export function referenceDatesFor(
  evaluation: Extract<ConditionEvaluationV2, { kind: "date_compare" }>,
  input: ConditionInput
): { dates: Date[]; decisionCode?: typeof REFERENCE_DATE_DECISION_CODE } {
  if (evaluation.toFact !== "reference_date") {
    const reading = readFact(evaluation.toFact, input);
    const date = reading.state === "known" ? dateValue(reading.value) : null;
    return { dates: date ? [date] : [] };
  }
  const reference = input.referenceDate ? riyadhDay(input.referenceDate) : null;
  const evaluationDay = input.evaluationDate ? riyadhDay(input.evaluationDate) : null;
  switch (evaluation.referenceBasis ?? "undecided") {
    case "application_reference_date":
      return { dates: reference ? [reference] : [] };
    case "evaluation_date":
      return { dates: evaluationDay ? [evaluationDay] : [] };
    default:
      return reference && evaluationDay
        ? { dates: [reference, evaluationDay] }
        : { dates: [], decisionCode: REFERENCE_DATE_DECISION_CODE };
  }
}

// ── التقييم المشترك للشرط والضابط ──

type Assessable = {
  subject: ConditionSubject;
  itemTypes?: readonly string[];
  appliesWhen?: Predicate;
  evaluation: ConditionEvaluationV2;
  partial?: { factKey: string; meaning: string };
};
export type ItemAssessment = {
  applicability: Applicability;
  truth: Truth;
  evidence: EvidenceSufficiency;
  decisionCode?: string;
  calendar?: CalendarComparison;
  judgmentId?: number;
  partialMeaning?: string;
};

const andApplicability = (left: Applicability, right: Applicability): Applicability =>
  left === "not_applicable" || right === "not_applicable"
    ? "not_applicable"
    : left === "unknown" || right === "unknown"
      ? "unknown"
      : "applicable";
const truthOf = (value: boolean): Truth => (value ? "true" : "false");

function assessDateCompare(
  evaluation: Extract<ConditionEvaluationV2, { kind: "date_compare" }>,
  input: ConditionInput
): Omit<ItemAssessment, "applicability"> {
  const from = readFact(evaluation.fromFact, input);
  if (from.state === "unverifiable") return { truth: "unverifiable", evidence: "insufficient" };
  const fromDate = from.state === "known" ? dateValue(from.value) : null;
  if (!fromDate) return { truth: "unknown", evidence: "insufficient" };
  const toVerified =
    evaluation.toFact === "reference_date" || readFact(evaluation.toFact, input).verified;
  const evidence: EvidenceSufficiency = from.verified && toVerified ? "sufficient" : "insufficient";
  const { dates, decisionCode } = referenceDatesFor(evaluation, input);
  if (!dates.length)
    return { truth: "unknown", evidence, ...(decisionCode ? { decisionCode } : {}) };
  const minYears =
    typeof evaluation.minYears === "number" && Number.isFinite(evaluation.minYears)
      ? evaluation.minYears
      : 0;
  if (evaluation.calendar === "gregorian" || evaluation.calendar === "hijri_umm_al_qura") {
    const results = dates.map(
      date => compareDates(fromDate, date, minYears, evaluation.calendar).result
    );
    if (results.some(result => result === null)) return { truth: "unknown", evidence };
    return results.every(result => result === results[0])
      ? { truth: truthOf(results[0] as boolean), evidence }
      : { truth: "unknown", evidence, decisionCode: REFERENCE_DATE_DECISION_CODE };
  }
  // undecided: الحاصل الضربي (تقويمان × تاريخان)، والرمز CALENDAR_DECISION_CODE إن اختلف التقويمان على تاريخ واحد، وإلا REFERENCE_DATE_DECISION_CODE.
  const pairs = dates.map(
    date => compareDates(fromDate, date, minYears, "undecided").calendar as CalendarComparison
  );
  const same = (values: Array<boolean | null>) =>
    values.every(value => value === values[0]) ? values[0] : null;
  const calendar: CalendarComparison = {
    gregorian: same(pairs.map(pair => pair.gregorian)),
    hijri: same(pairs.map(pair => pair.hijri)),
  };
  const all = pairs.flatMap(pair => [pair.gregorian, pair.hijri]);
  if (all[0] !== null && all.every(value => value === all[0]))
    return { truth: truthOf(all[0] as boolean), evidence, calendar };
  const calendarSplit = pairs.some(pair => pair.gregorian !== pair.hijri);
  return {
    truth: "unknown",
    evidence,
    calendar,
    decisionCode: calendarSplit ? CALENDAR_DECISION_CODE : REFERENCE_DATE_DECISION_CODE,
  };
}

/** الطبقات الثلاث لشرط أو ضابط (بلا أثر). الحكم يُقرأ بـ (judgmentKey، موضوع البند، null). */
export function assessItem(
  item: Assessable,
  input: ConditionInput,
  pending?: PendingItemDecision
): ItemAssessment {
  const scope = item.itemTypes?.length
    ? evaluatePredicate({ op: "item_type", itemTypes: item.itemTypes }, input)
    : "applicable";
  const applicability = andApplicability(scope, evaluatePredicate(item.appliesWhen, input));
  if (applicability === "not_applicable")
    return { applicability, truth: "unknown", evidence: "not_required" };
  if (pending)
    return {
      applicability,
      truth: "unknown",
      evidence: "insufficient",
      decisionCode: pending.decisionCode,
    };
  const evaluation = item.evaluation;
  let assessment: Omit<ItemAssessment, "applicability">;
  switch (evaluation?.kind) {
    case "fact_boolean": {
      const reading = readFact(evaluation.factKey, input);
      const value = reading.state === "known" ? readBoolean(reading.value) : null;
      assessment =
        reading.state === "unverifiable"
          ? { truth: "unverifiable", evidence: "insufficient" }
          : value === null
            ? { truth: "unknown", evidence: "insufficient" }
            : { truth: truthOf(value), evidence: reading.verified ? "sufficient" : "insufficient" };
      break;
    }
    case "date_compare":
      assessment = assessDateCompare(evaluation, input);
      break;
    case "human_judgment": {
      const judged = judgmentAssessment(
        judgmentFor(input.judgments, evaluation.judgmentKey, item.subject, null),
        evaluation.requiresEvidence === true
      );
      assessment = {
        truth: judged.truth,
        evidence: judged.evidence,
        ...(judged.judgmentId !== undefined ? { judgmentId: judged.judgmentId } : {}),
      };
      break;
    }
    default:
      assessment = { truth: "unknown", evidence: "insufficient" };
  }
  if (assessment.truth === "true" && item.partial && evaluation?.kind !== "human_judgment")
    assessment = { ...assessment, truth: "partial" };
  if (assessment.truth === "partial" && item.partial?.meaning)
    assessment = { ...assessment, partialMeaning: item.partial.meaning };
  return { applicability, ...assessment };
}

/** طلب الحكم البشري في الناتج: لتقييم human_judgment وحده. */
export const judgmentRequestOf = (
  evaluation: ConditionEvaluationV2
): { judgment?: JudgmentRequestV2 } =>
  evaluation?.kind === "human_judgment"
    ? {
        judgment: {
          judgmentKey: evaluation.judgmentKey,
          requiresEvidence: evaluation.requiresEvidence === true,
          guidanceSourceKey: evaluation.guidanceSourceKey,
        },
      }
    : {};

/** الحقول الاختيارية للناتج بلا مفاتيح undefined (الناتج يُحفظ JSON ويُقارن في الحزمة). */
export const optionalAssessmentFields = (assessment: ItemAssessment) => ({
  ...(assessment.decisionCode ? { decisionCode: assessment.decisionCode } : {}),
  ...(assessment.calendar ? { calendar: assessment.calendar } : {}),
  ...(assessment.judgmentId !== undefined ? { judgmentId: assessment.judgmentId } : {}),
  ...(assessment.partialMeaning ? { partialMeaning: assessment.partialMeaning } : {}),
});

const TRUTH_AR: Record<Truth, string> = {
  true: "متحقق",
  false: "غير متحقق",
  unknown: "غير معروف",
  unverifiable: "متعذر التحقق",
  partial: "متحقق جزئيًا",
};
const EVIDENCE_AR: Record<EvidenceSufficiency, string> = {
  sufficient: "بدليل كافٍ",
  insufficient: "بدليل غير كافٍ بعد",
  not_required: "دون دليل مشترط",
};

/** شرح عربي قصير للطبقات الثلاث (يشترك فيه الشرط والضابط). */
export function assessmentExplanationAr(assessment: ItemAssessment): string {
  if (assessment.applicability === "not_applicable")
    return "لا ينطبق على هذه الحالة بحسب نطاقه المعلن، وهذا غير «لا».";
  const scope =
    assessment.applicability === "unknown" ? "انطباقه غير معروف بعد ولا يُسقط خفية؛ " : "";
  if (assessment.decisionCode) {
    const calendar = assessment.calendar
      ? ` (ميلاديًا: ${assessment.calendar.gregorian === null ? "غير محسوب" : assessment.calendar.gregorian ? "نعم" : "لا"}، هجريًا: ${assessment.calendar.hijri === null ? "غير محسوب" : assessment.calendar.hijri ? "نعم" : "لا"})`
      : "";
    return `${scope}يتوقف على قرار مؤسسي لم يُحسم («${decisionTitleAr(assessment.decisionCode)}»)${calendar}؛ لا يُختار تقويم ولا تاريخ ولا مدة ضمنيًا.`;
  }
  const partial =
    assessment.truth === "partial" && assessment.partialMeaning
      ? `: ${assessment.partialMeaning}`
      : "";
  return `${scope}${TRUTH_AR[assessment.truth]} ${EVIDENCE_AR[assessment.evidence]}${partial}.`;
}

const EFFECT_AR: Record<ConditionEffect, string> = {
  none: "",
  block: " ويمنع لأنه ملزم وغير متحقق؛ قراءة لا قرار، ويسجّل الرئيس عدم الأهلية بشريًا.",
  inform: " يُعرض للمعلومة على اللجنة دون منع.",
  refer: " يُحال للدراسة واللجنة.",
  request_evidence: " يُطلب دليله، ولا يُسجَّل «لا» تلقائيًا.",
  decision_required: "",
};

/**
 * أثر الشرط: none لغير المنطبق والمتحقق؛ decision_required لقرار مطلوب؛ وللانطباق المجهول whenUnknown؛ و«لا» whenFalse، إلا block من غير
 * الملزم فيصير inform؛ والجزئي inform (الباقي له شرطه)؛ وغير المعروف والمتعذر whenUnknown.
 */
function conditionEffect(condition: ConditionV2, assessment: ItemAssessment): ConditionEffect {
  if (assessment.applicability === "not_applicable") return "none";
  if (assessment.decisionCode) return "decision_required";
  if (assessment.truth === "true") return "none";
  if (assessment.applicability === "unknown") return condition.whenUnknown;
  if (assessment.truth === "false")
    return condition.whenFalse === "block" && !strengthMayBlock(condition.strength)
      ? "inform"
      : condition.whenFalse;
  if (assessment.truth === "partial") return "inform";
  return condition.whenUnknown;
}

/** ناتج الشرط (ConditionOutcomeV2) بطبقاته الثلاث وأثره، ومعه subject وevaluationKind وjudgment. */
export function evaluateCondition(
  condition: ConditionV2,
  input: ConditionInput,
  pending?: PendingItemDecision
): ConditionOutcomeV2 {
  const assessment = assessItem(condition, input, pending);
  const effect = conditionEffect(condition, assessment);
  return {
    id: condition.id,
    label: condition.label,
    sourceKey: condition.sourceKey,
    subject: condition.subject,
    evaluationKind: condition.evaluation?.kind,
    ...judgmentRequestOf(condition.evaluation),
    strength: condition.strength,
    applicability: assessment.applicability,
    truth: assessment.truth,
    evidence: assessment.evidence,
    effect,
    ...optionalAssessmentFields(assessment),
    explanationAr: `${assessmentExplanationAr(assessment)}${EFFECT_AR[effect] ?? ""}`,
  };
}
