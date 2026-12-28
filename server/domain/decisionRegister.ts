/**
 * سجل القرارات المؤسسية: كتالوج أسئلة السياسة المفتوحة والمحسومة التي تعرضها المنصة لمديري الجهة. دوال نقية وبيانات البذور؛
 * الكتابة في server/routers/decisionRegister.ts والإدراج في scripts/seed-decision-register.ts.
 *
 * - البند «يحجب الأتمتة» ما دام مفتوحًا أو بانتظار التأكيد وblocksAutomation = 1. المحسوم والمستبدل لا يحجبان.
 * - upsert لا يغيّر blocksAutomation ولا الحالة، ولا يعدّل بندًا محسومًا أو مستبدلًا: تغييره ببند جديد يحل محله (supersedesCode).
 * - الحسم وتغيير الحجب لصاحب الاعتماد غير من أنشأ البند أو حرره آخر مرة (decisionRegisterResolveError في separationOfDuties.ts).
 * - ownerLabel دور لا اسم شخص. ونصوص البذور إعدادات افتراضية للنسخة التجريبية، وكل جهة تراجعها وتعتمد ما يناسبها.
 * - ما يراه غير المدقق (السؤال والتصرف الآمن والحسم والسبب) بعربية واضحة بلا رموز ولا مفاتيح إعداد ولا أرقام أسطر؛
 *   البند الآخر بعنوانه بين «»، والمرجع الداخلي في sourceRef وحده (تعرضه صفحة السجل للمدقق وحده). ويفرض ذلك internalCodes.contract.test.ts.
 */
import { inArray } from "drizzle-orm";
import { institutionalDecisions, institutionalDecisionStatusValues } from "../../drizzle/schema";
import { DECISION_TITLES_AR } from "@shared/decisionTitles";
import type { DbOrTx } from "../db";

export type DecisionRegisterStatus = (typeof institutionalDecisionStatusValues)[number];
export const DECISION_REGISTER_STATUSES = institutionalDecisionStatusValues;

export const DECISION_REGISTER_STATUS_LABELS_AR: Readonly<Record<DecisionRegisterStatus, string>> =
  {
    open: "مفتوح",
    pending_confirmation: "بانتظار التأكيد",
    resolved: "محسوم",
    superseded: "مستبدل",
  };

/** الحالات التي يجوز فيها التحرير والحسم وتغيير الحجب. */
export const EDITABLE_REGISTER_STATUSES: readonly DecisionRegisterStatus[] = [
  "open",
  "pending_confirmation",
];
export const isEditableRegisterStatus = (status: string): boolean =>
  (EDITABLE_REGISTER_STATUSES as readonly string[]).includes(status);

/** رمز البند: حرف عربي أو لاتيني أولًا، ثم حروف وأرقام وشرطات، حتى 32 حرفًا (code varchar(32)). */
export const DECISION_CODE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** مفتاح منطقة متأثرة: علم آلي مثل nafaqa.amount.approvalTier. */
export const AFFECTED_AREA_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;

/**
 * هل يوقف البند أتمتة الجزء المتأثر الآن؟ (يستعمله فحص pending_decision_not_blocking في مرحلة اللجنة والجداول).
 * الحسم لا يسري قبل effectiveFrom: البند المحسوم بتاريخ لاحق يبقى حاجبًا إلى موعده (تصرف آمن).
 * لا تنشئ حسمًا مؤجلًا (resolveEffectiveFromError)، فهذا حارس لصفوف أُدرجت بغير الإجراء.
 */
export function decisionBlocksAutomation(
  item: {
    status: string;
    blocksAutomation: number | boolean;
    effectiveFrom?: Date | string | null;
  },
  now: Date = new Date()
): boolean {
  if (item.status === "resolved" && item.effectiveFrom) {
    const effective = new Date(item.effectiveFrom).getTime();
    if (!Number.isNaN(effective) && effective > now.getTime()) return true;
  }
  return isEditableRegisterStatus(item.status) && Boolean(item.blocksAutomation);
}

/**
 * حالة كل رمز بتعريف decisionCodeStatus نفسه (benefitApproval.ts)، في استعلام واحد : blocking إن حجب الأتمتة الآن
 * (decisionBlocksAutomation) أو غاب من السجل (تصرف آمن)، وresolved للمحسوم الساري أو المستبدل، وreleased للمفتوح الذي أفرجت عنه الإدارة.
 * القائمة الفارغة بلا استعلام.
 */
export async function loadDecisionCodeStatuses(
  db: DbOrTx,
  codes: readonly string[],
  now: Date
): Promise<ReadonlyMap<string, "blocking" | "released" | "resolved">> {
  const unique = Array.from(new Set(codes));
  const statuses = new Map<string, "blocking" | "released" | "resolved">();
  if (!unique.length) return statuses;
  const rows = await db
    .select({
      code: institutionalDecisions.code,
      status: institutionalDecisions.status,
      blocksAutomation: institutionalDecisions.blocksAutomation,
      effectiveFrom: institutionalDecisions.effectiveFrom,
    })
    .from(institutionalDecisions)
    .where(inArray(institutionalDecisions.code, unique));
  const byCode = new Map(rows.map(row => [row.code, row]));
  for (const code of unique) {
    const row = byCode.get(code);
    statuses.set(
      code,
      !row || decisionBlocksAutomation(row, now)
        ? "blocking"
        : row.status === "resolved" || row.status === "superseded"
          ? "resolved"
          : "released"
    );
  }
  return statuses;
}

/** سبب رفض التحرير، أو null. */
export function registerEditError(item: { status: string } | null | undefined): string | null {
  if (!item) return null;
  if (item.status === "resolved")
    return "البند محسوم ولا يُعدَّل. لتغييره أنشئ بندًا جديدًا يحل محله، فيصير القديم مستبدلًا عند حسم الجديد.";
  if (item.status === "superseded") return "البند مستبدل ببند آخر ولا يُعدَّل.";
  return null;
}

/** سبب رفض الحسم أو تغيير الحجب بحسب الحالة (فصل الواجبات يُفحص منفصلًا)، أو null. */
export function registerStatusActionError(
  item: { status: string },
  action: "resolve" | "setBlocking"
): string | null {
  if (isEditableRegisterStatus(item.status)) return null;
  if (item.status === "superseded") return "البند مستبدل ببند آخر، فلا يُحسم ولا يتغير حجبه.";
  return action === "resolve"
    ? "البند محسوم من قبل."
    : "البند محسوم، فلا يحجب الأتمتة ولا يتغير حجبه.";
}

/**
 * الحسم يسري من لحظة حفظه (الآن ± 5 دقائق): لا أثر رجعي (وقياسًا على نشر النسخ)،
 * ولا سريان مؤجل، لأن رفع الحجب واستبدال البند القديم يقعان عند الحسم، ولا مهمة تؤجلهما إلى effectiveFrom.
 */
export const RESOLVE_BACKDATE_TOLERANCE_MS = 5 * 60 * 1000;
export const RESOLVE_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
export function resolveEffectiveFromError(
  effectiveFrom: Date,
  now: Date = new Date()
): string | null {
  if (Number.isNaN(effectiveFrom.getTime())) return "تاريخ السريان غير صالح.";
  if (effectiveFrom.getTime() < now.getTime() - RESOLVE_BACKDATE_TOLERANCE_MS)
    return "لا يُحسم البند بأثر رجعي: تاريخ السريان يجب ألا يسبق الآن.";
  if (effectiveFrom.getTime() > now.getTime() + RESOLVE_FUTURE_TOLERANCE_MS)
    return "السريان المؤجل غير متاح بعد: يسري الحسم من لحظة حفظه. إن كان القرار يبدأ في موعد لاحق فأبقِ البند مفتوحًا واحسمه في موعده.";
  return null;
}

/** الحقول التي تُحفظ في before/after لسجل التغيّر (قائمة سماح؛ لا معرّفات مستخدمين ولا تواريخ داخلية). */
export const REGISTER_SNAPSHOT_FIELDS = [
  "titleAr",
  "questionAr",
  "safeConductAr",
  "affectedAreas",
  "ownerLabel",
  "sourceRef",
  "status",
  "blocksAutomation",
  "resolutionAr",
  "resolvedValue",
  "effectiveFrom",
] as const;
export type RegisterSnapshotField = (typeof REGISTER_SNAPSHOT_FIELDS)[number];
export type RegisterSnapshot = Partial<Record<RegisterSnapshotField, unknown>>;

const snapshotValue = (value: unknown): unknown =>
  value instanceof Date ? value.toISOString() : value === undefined ? null : value;

export function registerSnapshot(
  row: Partial<Record<RegisterSnapshotField, unknown>>,
  fields: readonly RegisterSnapshotField[] = REGISTER_SNAPSHOT_FIELDS
): RegisterSnapshot {
  return Object.fromEntries(
    fields.filter(field => field in row).map(field => [field, snapshotValue(row[field])])
  );
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(snapshotValue(a)) === JSON.stringify(snapshotValue(b));

/** الحقول المتغيرة فقط، قبل وبعد. فارغان معًا يعني لا تغيير. */
export function registerDiff(
  before: Partial<Record<RegisterSnapshotField, unknown>>,
  after: Partial<Record<RegisterSnapshotField, unknown>>
): { before: RegisterSnapshot; after: RegisterSnapshot; changed: RegisterSnapshotField[] } {
  const changed = REGISTER_SNAPSHOT_FIELDS.filter(
    field => field in after && !same(before[field], after[field])
  );
  return {
    before: registerSnapshot(before, changed),
    after: registerSnapshot(after, changed),
    changed,
  };
}

/** يرتب الرموز بترتيب الموضوعات في DECISION_TITLES_AR، ثم ما أضافته الجهة بالحروف والأرقام. */
const CODE_ORDER = new Map(Object.keys(DECISION_TITLES_AR).map((code, index) => [code, index]));
export function compareDecisionCodes(a: string, b: string): number {
  const order = (code: string) => CODE_ORDER.get(code) ?? CODE_ORDER.size;
  return order(a) - order(b) || a.localeCompare(b, "en", { numeric: true });
}

// ---------------------------------------------------------------------------------------------
// البذور. الإدراج متساوي الأثر بالرمز: لا يُكتب فوق بند موجود أبدًا، والبذور createdByUserId = NULL.
// ---------------------------------------------------------------------------------------------

export type DecisionRegisterSeed = {
  code: string;
  titleAr: string;
  questionAr: string;
  safeConductAr: string;
  status: Exclude<DecisionRegisterStatus, "superseded">;
  blocksAutomation: 0 | 1;
  ownerLabel: string;
  sourceRef: string;
  affectedAreas: string[];
  /** للمحسوم: نص القرار. ولبانتظار التأكيد: الحسم المقترح. */
  resolutionAr?: string;
  resolvedValue?: Record<string, unknown>;
};

/**
 * تاريخ القيم المبدئية في البذور. هي اختيارات المنصة لا اعتماد من الجهة التي تشغّلها: platformDefault في resolvedValue وapprovedByUserId = NULL،
 * فتعرضها شاشة سجل القرارات «قيمة مبدئية من المنصة لم تعتمدها جهتك بعد».
 */
export const DEFAULT_APPROVAL_DATE = new Date("2026-01-01T00:00:00+03:00");
const DEFAULT_SOURCE = "إعداد مبدئي من المنصة";
const OWNER_LABELS = { policy: "صاحب السياسة في الجهة", project: "إدارة المشروع" } as const;

type SeedText = {
  code: string;
  owner: keyof typeof OWNER_LABELS;
  questionAr: string;
  /** ما تفعله المنصة ما دام البند مفتوحًا. */
  safeConductAr: string;
  affectedAreas: string[];
} & (
  | { status: "resolved"; resolutionAr: string; reasonAr?: string }
  | { status: "open"; blocksAutomation: 0 | 1 }
  | { status: "pending_confirmation"; blocksAutomation: 0 | 1; resolutionAr?: string }
);

/** أسئلة السياسة التي تجيب عنها المنصة بقيمة مبدئية أو تتركها للجهة، مرتبة بالموضوع. */
const SEED_TEXTS: readonly SeedText[] = [
  {
    code: "acceptance-threshold",
    owner: "policy",
    questionAr: "كم نقطة يحتاج الطلب ليكون مستوفيًا، وهل تُحسب قبل تصويت اللجنة أم بعده؟",
    safeConductAr: "تُعرض النقاط كما حُسبت، ولا يُقبل طلب ولا يُرفض بها وحدها.",
    resolutionAr:
      "المطلوب 65 نقطة من 100 بعد إضافة نقاط التصويت. ويُعرض على اللجنة كل طلب يمكنه بلوغها إن نال أعلى نقاط التصويت.",
    status: "resolved",
    affectedAreas: ["nafaqa.presentationGate", "nafaqa.finalThreshold"],
  },
  {
    code: "below-gate-handling",
    owner: "policy",
    questionAr: "إذا تعذّر أن يبلغ الطلب النقاط المطلوبة، فهل يُغلق آليًا أم بقرار موظف؟",
    safeConductAr: "بقرار موظف مسبب دائمًا، ولا يُغلق أي طلب آليًا.",
    blocksAutomation: 0,
    status: "pending_confirmation",
    affectedAreas: ["nafaqa.presentationGate.belowGate"],
  },
  {
    code: "rent-presentation-gate",
    owner: "policy",
    questionAr: "هل يُطبق شرط النقاط نفسه قبل عرض طلب الإيجار على اللجنة؟",
    safeConductAr: "تُعرض طلبات الإيجار كلها على اللجنة مع حساباتها.",
    resolutionAr:
      "نعم، بالشرط نفسه المطبق في النفقة: يُعرض الطلب الذي يمكنه بلوغ 65 نقطة بعد التصويت.",
    reasonAr: "شرط واحد للبرنامجين أسهل شرحًا للمتقدمين وأعدل بينهم.",
    status: "resolved",
    affectedAreas: ["rent.presentationGate"],
  },
  {
    code: "voting-rules",
    owner: "policy",
    questionAr: "متى يصح انعقاد الجولة، وكيف تُحسب الأغلبية، وماذا يحدث عند التعادل؟",
    safeConductAr: "لا تُعلن نتيجة في حالة لم تُعرَّف قاعدتها.",
    resolutionAr:
      "تصح الجولة بحضور أكثر من نصف الأعضاء. وتُحسب الأغلبية من الحاضرين الذين يحق لهم التصويت. وعند التعادل يُعاد عرض الطلب، إلا إذا فعّلت الجهة ترجيح صوت الرئيس.",
    status: "resolved",
    affectedAreas: [
      "committee.voting.quorum",
      "committee.voting.denominator",
      "committee.voting.tie",
    ],
  },
  {
    code: "voting-unanimity-basis",
    owner: "policy",
    questionAr: "هل الإجماع موافقة كل الحاضرين، أم كل أعضاء اللجنة حتى الغائبين؟",
    safeConductAr:
      "تُعرض النتيجة أغلبية مع تنبيه بأن معنى الإجماع لم يُحسم. وفي البرامج التي تُقيَّم بالنقاط يتوقف تسجيل القرار حتى الحسم.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["committee.voting.unanimityBasis"],
  },
  {
    code: "voting-abstention",
    owner: "policy",
    questionAr: "هل يُحسب العضو الممتنع أو المعتذر عند حساب الأغلبية؟",
    safeConductAr: "الممتنع يُحسب بين المصوّتين ولا يُعد موافقًا، والمعتذر لا يُحسب.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.abstention"],
  },
  {
    code: "voting-recused-quorum",
    owner: "policy",
    questionAr: "هل يدخل العضو المتنحي في عدد الحاضرين اللازم لانعقاد الجولة؟",
    safeConductAr: "لا يدخل في العدد.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.quorumCountsRecused"],
  },
  {
    code: "voting-council-size",
    owner: "policy",
    questionAr: "على أي عدد يُقاس نصاب الجولة إذا تغيّرت العضويات؟",
    safeConductAr: "على العضويات السارية يوم الجولة.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.councilSize"],
  },
  {
    code: "voting-incomplete",
    owner: "policy",
    questionAr: "هل تُعلن النتيجة وبعض الحاضرين لم يصوّت بعد؟",
    safeConductAr: "لا تُعلن نتيجة حتى يصوّت كل حاضر يحق له التصويت.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.incomplete"],
  },
  {
    code: "voting-recused-chair",
    owner: "policy",
    questionAr: "إذا تنحى الرئيس وتعادلت الأصوات، فمن يرجّح؟",
    safeConductAr: "لا أحد يرجّح، ويُعاد عرض الطلب على اللجنة.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.chairCastingVote"],
  },
  {
    code: "voting-casting-vote",
    owner: "policy",
    questionAr: "هل يرجّح صوت الرئيس الجانب الذي صوّت له، أم يُمنح صوتًا إضافيًا عند التعادل؟",
    safeConductAr:
      "يرجّح الجانب الذي صوّت له الرئيس بالموافقة أو الرفض. وإذا امتنع الرئيس فلا ترجيح، ويُعاد العرض.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.chairCastingVote"],
  },
  {
    code: "voting-caseworker-recusal",
    owner: "policy",
    questionAr: "هل يصوّت عضو اللجنة على طلب شارك في دراسته؟",
    safeConductAr: "لا يصوّت، ويُسجَّل متنحيًا.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["committee.voting.autoRecuseCaseworkers"],
  },
  {
    code: "voting-approval-link",
    owner: "policy",
    questionAr: "هل يجوز أن يوافق القرار على طلب لم ينل أغلبية الموافقة؟",
    safeConductAr:
      "لا يجوز. إذا كانت الموافقة أقلية فالمتاح الرفض أو عدم الأهلية أو طلب معلومات إضافية. والبرامج التي تُقيَّم بالنقاط تشترط أيضًا استيفاء النقاط المطلوبة.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["decision.voteLink"],
  },
  {
    code: "voting-more-info-tie",
    owner: "project",
    questionAr: "إذا تعادلت الأصوات على طلب معلومات إضافية من المتقدم، فهل يُرسل إليه الطلب؟",
    safeConductAr:
      "لا يُرسل، ويُعاد عرض الطلب على اللجنة. ويمكن تغيير ذلك من إعدادات التصويت بعد الحسم.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["committee.voting.moreInformationTieRule"],
  },
  {
    code: "committee-authority",
    owner: "policy",
    questionAr: "ماذا تقرر اللجنة وحدها، ومتى يلزم أن يُعاد الطلب إليها؟",
    safeConductAr: "لا يُعتمد مبلغ فوق السقف، ولا يُغيَّر طلب بعد القرار دون إعادة عرضه.",
    resolutionAr:
      "تقرر اللجنة ضمن سقف البرنامج. وإذا تغيّرت بيانات مؤثرة بعد العرض يُعاد الطلب إليها.",
    status: "resolved",
    affectedAreas: ["committee.authority"],
  },
  {
    code: "material-change-definition",
    owner: "policy",
    questionAr: "أي تغيير في بيانات الطلب يوجب عرضه من جديد؟",
    safeConductAr: "كل تغيير في بيانات الطلب بعد عرضه.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["deliberation.materialChange"],
  },
  {
    code: "approval-independence",
    owner: "policy",
    questionAr: "هل يعتمد المبلغَ عضو صوّت على الطلب أو سجّل قراره؟",
    safeConductAr: "لا يعتمده إلا شخص لم يصوّت في الجولة ولم يسجّل القرار.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["benefit.approvalIndependence"],
  },
  {
    code: "delegation-two-person",
    owner: "policy",
    questionAr: "هل يكفي شخص واحد لمنح تفويض؟",
    safeConductAr:
      "يكفي واحد بشروط: لا يفوّض نفسه ولا من فوّضه، ويكون المفوَّض صاحب اعتماد، ويُذكر مرجع القرار. ويُسجَّل كل تفويض ويُبلَّغ به المعنيون.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["governance.delegations"],
  },
  {
    code: "household-concepts",
    owner: "policy",
    questionAr: "من يُعد من الأسرة ومن يُعد معالًا، وأي دخل يُحسب؟",
    safeConductAr: "يبقى كل عدد في حقله، ولا يُستعمل أحدها بدل الآخر.",
    resolutionAr:
      "لكل من أفراد الأسرة والمعالين والأولاد عدد مستقل. والدخل المحسوب هو مجموع ما يدخل الأسرة شهريًا بانتظام.",
    status: "resolved",
    affectedAreas: ["household.concepts", "income.basis"],
  },
  {
    code: "income-government-support",
    owner: "policy",
    questionAr: "هل يُحسب الدعم الحكومي المنتظم من دخل الأسرة؟",
    safeConductAr:
      "يُحسب مع ملاحظة ظاهرة للباحث واللجنة، ولا يُحسب ما تصرفه الجهة نفسها. ولا يتوقف التقييم بسببه.",
    resolutionAr: "نعم، لأنه دخل منتظم. وتؤكده الجهة أو تغيّره.",
    blocksAutomation: 1,
    status: "pending_confirmation",
    affectedAreas: ["income.governmentSupport"],
  },
  {
    code: "choice-lists",
    owner: "policy",
    questionAr: "ماذا يختار المتقدم إذا لم يجد إجابته في القائمة؟",
    safeConductAr: "لا يُرفض طلب لأن إجابته ليست في القائمة.",
    resolutionAr: "يختار «أخرى» ويكتب إجابته، ويراجعها الباحث.",
    status: "resolved",
    affectedAreas: ["dictionary.wordLists"],
  },
  {
    code: "category-names",
    owner: "policy",
    questionAr: "كيف تُعامل فئتان متقاربتان في قائمتين مختلفتين، مثل أنواع السكن؟",
    safeConductAr: "تبقى كل فئة مستقلة حتى يُعتمد ربطها بفئة أخرى.",
    resolutionAr: "قاموس واحد للفئات مع جدول ربط معلن. وما لم يُربط يبقى مستقلًا ويظهر للمراجعة.",
    status: "resolved",
    affectedAreas: ["dictionary.mappings"],
  },
  {
    code: "housing-mapping",
    owner: "policy",
    questionAr: "كم نقطة لأنواع السكن التي لم ترد في جدول النقاط؟",
    safeConductAr: "تُحال إلى الدراسة بلا نقاط.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["dictionary.housingMapping"],
  },
  {
    code: "health-scoring",
    owner: "policy",
    questionAr: "إذا كان في الأسرة أكثر من حالة صحية، فهل تُجمع نقاطها؟",
    safeConductAr: "لا تُجمع النقاط ولا تُختار حالة قبل الحسم.",
    resolutionAr: "تُحسب الحالة الأعلى نقاطًا وحدها، ولا تزيد نقاط هذا العامل على 10.",
    status: "resolved",
    affectedAreas: ["health.score"],
  },
  {
    code: "nafaqa-minimum-amount",
    owner: "policy",
    questionAr: "ماذا يحدث إذا كان مبلغ النفقة المحسوب أقل من 1,200 ريال؟",
    safeConductAr:
      "يُعرض المبلغ المحسوب كما هو، فلا يُرفع ولا يُرفض الطلب آليًا. وما زاد على 1,200 يُعتمد بمستوى أعلى مع ملاحظة، وما نقص عنها يتوقف اعتماده حتى الحسم أو إذن الإدارة.",
    resolutionAr:
      "لا تُصرف نفقة أقل من 1,200 ريال. فإذا كان المبلغ المحسوب أقل فالأسرة لا تستحق النفقة: يظهر السبب صريحًا، ويسجّل الرئيس عدم العرض بسبب مكتوب. ولا يُرفع المبلغ إلى الحد الأدنى.",
    reasonAr: "المبلغ الصغير لا يغطي احتياجًا شهريًا، والأولى توجيه الأسرة إلى برنامج أنسب.",
    status: "resolved",
    affectedAreas: ["nafaqa.amount.minimum"],
  },
  {
    code: "nafaqa-multiplier",
    owner: "policy",
    questionAr: "هل يُحسب مبلغ النفقة بعدد الأولاد أم بعدد المعالين كلهم؟",
    safeConductAr:
      "يُحسب بعدد المعالين مع تنبيه. وإذا اختلف العددان يتوقف اعتماد المبلغ حتى الحسم أو إذن الإدارة.",
    resolutionAr: "يُحسب بعدد المعالين كلهم، ومنهم الوالدان والإخوة إن كانت الأسرة تعولهم.",
    reasonAr: "الأسرة قد تعول كبار السن أو الإخوة، وحصر الحساب في الأولاد يُسقطهم.",
    status: "resolved",
    affectedAreas: ["nafaqa.amount.multiplier"],
  },
  {
    code: "rent-amount-basis",
    owner: "policy",
    questionAr: "على أي أساس يُحسب دعم الإيجار، ولمن يُدفع؟",
    safeConductAr: "تُعرض نتيجة التقييم بلا مبلغ.",
    resolutionAr:
      "يُحسب من قيمة عقد الإيجار السنوي الموثق: القيمة كاملة أو نصفها بحسب نتيجة التقييم. ويُدفع للمؤجر بعد التحقق منه.",
    status: "resolved",
    affectedAreas: ["rent.amount", "benefit.recipient"],
  },
  {
    code: "rent-cap",
    owner: "policy",
    questionAr: "هل لدعم الإيجار مبلغ لا يتجاوزه مهما بلغت قيمة العقد؟",
    safeConductAr: "تُعرض نتيجة التقييم بلا مبلغ.",
    resolutionAr: "لا حد إضافيًا: يكفي أن العقد موثق وأن الباحث تحقق من قيمته.",
    reasonAr: "العقد الموثق يحدد المبلغ، فلا حاجة إلى حد ثانٍ في الإعدادات المبدئية.",
    status: "resolved",
    affectedAreas: ["rent.amount.cap"],
  },
  {
    code: "rent-half-order",
    owner: "policy",
    questionAr: "إذا وُجد حد أعلى، فهل يُؤخذ النصف من قيمة العقد أم من الحد؟",
    safeConductAr: "تُعرض نتيجة التقييم بلا مبلغ.",
    resolutionAr: "من قيمة العقد، لأن الإعدادات المبدئية بلا حد أعلى.",
    reasonAr: "يتبع الحسم المبدئي في بند «حد أعلى لدعم الإيجار».",
    status: "resolved",
    affectedAreas: ["rent.amount.halfOrder"],
  },
  {
    code: "band-boundaries",
    owner: "policy",
    questionAr: "إذا ساوت القيمة الحد بين شريحتين، ففي أيهما تقع؟",
    safeConductAr: "تُحال القيمة التي لا تقع في شريحة واضحة إلى الدراسة، ولا تُقرَّب.",
    resolutionAr:
      "تبدأ كل شريحة بحدها الأدنى وتنتهي قبل بداية التي تليها. والنسخ المنشورة من قبل تُقرأ بالقاعدة التي نُشرت بها.",
    status: "resolved",
    affectedAreas: ["rules.bands.boundaries"],
  },
  {
    code: "band-zero-dependents",
    owner: "policy",
    questionAr: "كم نقطة لمن ليس لديه معالون؟",
    safeConductAr: "يُحال إلى الدراسة بلا نقاط لهذا العامل.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["rules.bands.zeroDependents"],
  },
  {
    code: "band-minimum-age",
    owner: "policy",
    questionAr: "كم نقطة لمن يقل عمره عن بداية أول شريحة في جدول الأعمار؟",
    safeConductAr: "يُحال إلى الدراسة بلا نقاط لهذا العامل.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["rules.bands.minimumAge"],
  },
  {
    code: "band-income-ceiling",
    owner: "policy",
    questionAr: "أين يقع دخل يزيد على 9,600 ريال بأقل من ريال؟",
    safeConductAr: "يُحال إلى الدراسة مع تنبيه «قرار مطلوب»، بلا نقاط للدخل حتى الحسم.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["rules.bands.incomeCeilingFraction"],
  },
  {
    code: "age-calendar",
    owner: "policy",
    questionAr: "بأي تقويم تُحسب الأعمار والمدد؟",
    safeConductAr: "يُحسب بالتقويمين، ويظهر «قرار مطلوب» إذا اختلفت النتيجة.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["rules.age.calendar"],
  },
  {
    code: "condition-reference-date",
    owner: "policy",
    questionAr:
      "إذا اشترط البرنامج مرور مدة، فهل تُقاس إلى يوم التقديم أم يوم الدراسة أم يوم القرار؟",
    safeConductAr:
      "تُحسب المدة إلى تاريخ تقديم الطلب وإلى تاريخ التقييم، ويظهر «قرار مطلوب» إذا اختلفت النتيجة.",
    resolutionAr:
      "تُقاس إلى تاريخ تقديم الطلب، ويُختار ذلك صراحة في كل شرط زمني. ويُستثنى البرنامج الذي تُختار نسخته عند اكتمال التحقق: تُقاس المدة فيه إلى يوم اكتمال التحقق.",
    reasonAr: "حتى لا تتغير نتيجة المتقدم بسبب طول الدراسة أو موعد اجتماع اللجنة.",
    status: "resolved",
    affectedAreas: ["rules.conditions.referenceDate"],
  },
  {
    code: "condition-strength",
    owner: "policy",
    questionAr: "أي شروط القوالب ملزم، وأيها للاسترشاد؟",
    safeConductAr: "تبقى قوة الشرط واتجاه الضابط «غير محدد» حتى تعتمدهما الجهة.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["rules.conditionsAndControls.strength"],
  },
  {
    code: "control-effects",
    owner: "policy",
    questionAr: "هل تُجمع إجابات الضوابط في درجة، وهل يمنع أحدها القبول؟",
    safeConductAr: "تُعرض الضوابط كما أُجيبت، ولا تتحول إلى درجة.",
    resolutionAr:
      "لا تتحول إلى درجة. تُعرض على اللجنة باتجاهها وقوتها، ولا يمنع القبول إلا ما جعلته الجهة ملزمًا.",
    status: "resolved",
    affectedAreas: ["rules.conditionsAndControls"],
  },
  {
    code: "health-alternatives",
    owner: "policy",
    questionAr: "هل يكفي سبب واحد لتعذّر العلاج، أم يلزم تحقق الأسباب كلها؟",
    safeConductAr: "يكفي سبب واحد، ويُعرض على اللجنة السبب الذي تحقق.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["medical.alternatives"],
  },
  {
    code: "health-wait-duration",
    owner: "policy",
    questionAr: "كم شهرًا من انتظار العلاج يكفي ليتحقق شرط الانتظار؟",
    safeConductAr: "يظهر «قرار مطلوب» في هذا الشرط حتى تحدد الجهة المدة.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["health.waiting.duration"],
  },
  {
    code: "cap-scope",
    owner: "policy",
    questionAr: "هل يُطبق السقف على الطلب الواحد أم على كل ما اعتُمد للأسرة؟",
    safeConductAr: "يُطبق السقف على مجموع ما اعتُمد للأسرة في البرنامج.",
    resolutionAr: "على كل ما اعتُمد للأسرة في البرنامج نفسه خلال سنة، مع ما يُقترح الآن.",
    status: "resolved",
    affectedAreas: ["caps.aggregate"],
  },
  {
    code: "cap-need-definition",
    owner: "policy",
    questionAr: "هل لكل حاجة داخل البرنامج سقف مستقل؟",
    safeConductAr: "لا سقف مستقلًا: للبرنامج كله سقف واحد.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["caps.needDefinition"],
  },
  {
    code: "cap-window",
    owner: "policy",
    questionAr: "متى تبدأ السنة التي يُحسب فيها السقف؟",
    safeConductAr: "من تاريخ اعتماد الدعم.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["caps.window"],
  },
  {
    code: "cap-override",
    owner: "policy",
    questionAr: "هل يستطيع صاحب صلاحية أن يتجاوز سقف البرنامج في حالة استثنائية؟",
    safeConductAr: "لا تجاوز للسقف، ولا يمكن منح تفويض به.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["caps.override"],
  },
  {
    code: "urgent-track-cap",
    owner: "policy",
    questionAr: "هل للحالات الطارئة مسار أسرع، وكم أعلى مبلغ فيه؟",
    safeConductAr: "لا مسار عاجل، وتمر الحالات كلها بالمسار المعتاد.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["urgentTrack.cap"],
  },
  {
    code: "entitlement-duration",
    owner: "policy",
    questionAr: "كم شهرًا يستمر الدعم الشهري، ومتى تُعاد دراسته؟",
    safeConductAr: "لا يُجدَّد دعم تلقائيًا، ولا تُفترض له مدة.",
    resolutionAr:
      "يستمر 12 شهرًا، ثم تُراجع بيانات الأسرة من جديد. ويمكن التقديم مرة أخرى بعد الرفض بدليل لم يُقدَّم من قبل، وتُطبق نسخة البرنامج بحسب تاريخ التقديم.",
    status: "resolved",
    affectedAreas: ["entitlement.duration", "reapplication.policy", "policyVersion.referenceDate"],
  },
  {
    code: "other-program-durations",
    owner: "policy",
    questionAr: "هل لغير النفقة مدة محددة أو موعد مراجعة مبكر؟",
    safeConductAr: "لا مدة ولا مراجعة مبكرة إلا إذا حددتها الجهة في البرنامج.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["entitlement.duration", "entitlement.reverificationLead"],
  },
  {
    code: "reapply-new-evidence",
    owner: "policy",
    questionAr: "ما الذي يكفي لإعادة التقديم بعد الرفض؟",
    safeConductAr: "توضيح مكتوب ومعه مستند واحد على الأقل.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["reapplication.newEvidence"],
  },
  {
    code: "evidence-sources",
    owner: "policy",
    questionAr: "إذا اختلف مصدران في معلومة، فأيهما يُعتمد، وإلى متى يبقى المستند صالحًا؟",
    safeConductAr: "يظهر الاختلاف أو النقص كما هو، ولا تُفترض إجابة.",
    resolutionAr:
      "المصدر الرسمي أولًا، ثم المستند، ثم إقرار المتقدم. ومستندات الدخل صالحة ثلاثة أشهر، ويجب أن تكون الهوية سارية يوم القرار.",
    status: "resolved",
    affectedAreas: ["evidence.sourcePriority", "evidence.validity"],
  },
  {
    code: "evidence-conflicts",
    owner: "policy",
    questionAr: "ماذا يحدث إذا اختلف مصدران من المرتبة نفسها؟",
    safeConductAr: "يظهر الاختلاف للباحث صريحًا، ولا يُرجَّح أحدهما تلقائيًا.",
    blocksAutomation: 0,
    status: "pending_confirmation",
    affectedAreas: ["evidence.samePriorityConflict"],
  },
  {
    code: "completion-and-appeal-terms",
    owner: "policy",
    questionAr: "كم يومًا للمتقدم لإكمال النواقص أو للاعتراض على القرار؟",
    safeConductAr: "لا يُغلق طلب قبل إعلان المهلة للمتقدم.",
    resolutionAr:
      "له 30 يومًا لإكمال النواقص مع تذكيرين، ثم يُغلق الطلب إداريًا ويمكن استئنافه. وله 30 يومًا للاعتراض، ويراجعه صاحب اعتماد غير من سجّل القرار.",
    status: "resolved",
    affectedAreas: ["deadlines.completion", "deadlines.appeal"],
  },
  {
    code: "deadline-clock-start",
    owner: "policy",
    questionAr: "هل تُحسب المهلة من إرسال الإشعار أم من اطلاع المتقدم عليه؟",
    safeConductAr: "من إرسال الإشعار، ويظهر آخر موعد للمتقدم.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["deadlines.clockStart"],
  },
  {
    code: "deadline-extension",
    owner: "policy",
    questionAr: "هل يستطيع الباحث تمديد مهلة إكمال النواقص؟",
    safeConductAr: "لا يمدد الباحث المهلة حتى تقرر الجهة ذلك.",
    blocksAutomation: 1,
    status: "open",
    affectedAreas: ["deadlines.completion.extension"],
  },
  {
    code: "reminder-timing",
    owner: "policy",
    questionAr: "متى يصل التذكير قبل انتهاء المهلة؟",
    safeConductAr: "قبل انتهائها بسبعة أيام، ثم قبل انتهائها بيوم.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["deadlines.completion.reminders"],
  },
  {
    code: "resume-window",
    owner: "policy",
    questionAr: "إلى متى يمكن للمتقدم أن يستأنف طلبًا أُغلق لعدم الاستكمال؟",
    safeConductAr: "في أي وقت، بلا حد.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["deadlines.completion.resumeWindow"],
  },
  {
    code: "appeal-late",
    owner: "policy",
    questionAr: "هل يُقبل اعتراض متأخر إذا ذكر المتقدم عذرًا؟",
    safeConductAr: "لا يُقبل بعد انتهاء المهلة.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["appeals.late"],
  },
  {
    code: "appeal-by-proxy",
    owner: "policy",
    questionAr: "هل يعترض من قدّم الطلب نيابة عن المستفيد؟",
    safeConductAr: "نعم، على الطلب الذي قدّمه هو. ويُسجَّل أن الاعتراض بالنيابة ويُبلَّغ المستفيد.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["appeals.proxy"],
  },
  {
    code: "withdrawal-limit",
    owner: "policy",
    questionAr: "إلى أي خطوة يمكن للمتقدم سحب طلبه؟",
    safeConductAr: "إلى أن تفتح اللجنة التصويت.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["application.withdrawal"],
  },
  {
    code: "withdrawal-by-proxy",
    owner: "policy",
    questionAr: "هل يسحب الطلبَ من قدّمه نيابة عن المستفيد؟",
    safeConductAr: "نعم، ويُبلَّغ المستفيد بالسحب.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["application.withdrawal.proxy"],
  },
  {
    code: "privacy-and-retention",
    owner: "policy",
    questionAr: "من يطلع على بيانات المتقدمين، وكم تُحفظ؟",
    safeConductAr: "يرى كل دور ما يحتاجه عمله فقط.",
    resolutionAr:
      "لكل دور ما يلزمه، والبيانات الصحية والبنكية لأدوار محددة. ويُسجَّل فتح الموظفين لمرفقات الطلب، واطلاع اللجنة على ملف العرض، وتتبع المدقق لمسار القرار. ولا تحذف المنصة بيانات الطلبات تلقائيًا: مدة الحفظ تعلنها الجهة وتنفذها وفق الأنظمة المعمول بها.",
    status: "resolved",
    affectedAreas: ["privacy.access", "privacy.retention", "privacy.export"],
  },
  {
    code: "hosting-model",
    owner: "project",
    questionAr: "هل تعمل المنصة على خادم تديره الجهة أم على خدمة مستضافة؟",
    safeConductAr: "تعمل حيث ثبّتتها الجهة.",
    resolutionAr: "على خادم تديره الجهة، بلا اعتماد على مزوّد استضافة بعينه.",
    status: "resolved",
    affectedAreas: ["platform.hosting", "auth.provider", "storage.provider"],
  },
  {
    code: "sign-in-method",
    owner: "project",
    questionAr: "كيف يسجّل المتقدمون والموظفون دخولهم؟",
    safeConductAr: "لا تُفتح طريقة دخول لم تُعتمد.",
    resolutionAr:
      "المتقدم برقم جواله ورمز يصله لمرة واحدة. والموظف ببريده وكلمة مرور ورمز من تطبيق مصادقة.",
    status: "resolved",
    affectedAreas: ["auth.applicantOtp", "auth.staffTotp"],
  },
  {
    code: "disbursement-scope",
    owner: "project",
    questionAr: "هل تنفذ المنصة الصرف أو تسجله؟",
    safeConductAr: "لا تسجل المنصة تمويلًا ولا صرفًا.",
    resolutionAr: "لا في هذا الإصدار: ينتهي عمل المنصة عند اعتماد المبلغ، ويُنفَّذ الصرف خارجها.",
    status: "resolved",
    affectedAreas: ["funding.status", "payment.status"],
  },
  {
    code: "caseworker-duties",
    owner: "project",
    questionAr: "هل يتحقق من الطلب ويوصي فيه الشخص نفسه؟",
    safeConductAr: "يجوز للباحث الواحد أن يتولى الأمرين.",
    resolutionAr:
      "دور الباحث واحد، وفيه صلاحيتان يمكن فصلهما بين شخصين. أما بيانات المستلم وحسابه فيتحقق منها شخصان دائمًا، وكذلك المبالغ فوق حد تحدده الجهة.",
    status: "resolved",
    affectedAreas: ["casework.verify", "casework.recommend", "benefit.recipientVerification"],
  },
  {
    code: "sensitive-role-grants",
    owner: "project",
    questionAr: "هل يكفي مدير نظام واحد لمنح دور صاحب الاعتماد أو رئيس اللجنة أو المدقق؟",
    safeConductAr:
      "يكفي الآن بضوابط: لا يمنح أحد عضوية اللجنة لنفسه، ولا يمنحها من منح الحساب دوره. ويُسجَّل كل منح ويُبلَّغ به أصحاب الاعتماد.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["users.sensitiveRoleGrants", "committee.membership"],
  },
  {
    code: "sms-notifications",
    owner: "project",
    questionAr: "هل تصل إشعارات الطلب إلى المتقدم برسالة نصية؟",
    safeConductAr: "تظهر الإشعارات داخل المنصة فقط، والرسائل النصية لرمز الدخول وحده.",
    blocksAutomation: 0,
    status: "open",
    affectedAreas: ["notifications.sms"],
  },
];

function seedOf(text: SeedText): DecisionRegisterSeed {
  const base = {
    code: text.code,
    titleAr: DECISION_TITLES_AR[text.code],
    questionAr: text.questionAr,
    safeConductAr: text.safeConductAr,
    ownerLabel: OWNER_LABELS[text.owner],
    sourceRef: DEFAULT_SOURCE,
    affectedAreas: text.affectedAreas,
  };
  if (text.status === "resolved")
    return {
      ...base,
      status: "resolved",
      blocksAutomation: 0,
      resolutionAr: text.resolutionAr,
      resolvedValue: {
        platformDefault: true,
        setOn: "2026-01-01",
        source: DEFAULT_SOURCE,
        ...(text.reasonAr ? { reasonAr: text.reasonAr } : {}),
      },
    };
  if (text.status === "open")
    return { ...base, status: "open", blocksAutomation: text.blocksAutomation };
  // بانتظار التأكيد: المقترح هو التصرف المطبق الآن ما لم يُذكر غيره.
  return {
    ...base,
    status: "pending_confirmation",
    blocksAutomation: text.blocksAutomation,
    resolutionAr: `مقترح بانتظار التأكيد: ${text.resolutionAr ?? text.safeConductAr}`,
  };
}

export const DECISION_REGISTER_SEEDS: readonly DecisionRegisterSeed[] = Object.freeze(
  SEED_TEXTS.map(seedOf).sort((a, b) => compareDecisionCodes(a.code, b.code))
);

/** صف الإدراج لبذرة (بلا createdByUserId ولا updatedByUserId: NULL للبذور). المحسوم يحمل تاريخ الاعتماد. */
export function seedRowValues(seed: DecisionRegisterSeed) {
  const resolved = seed.status === "resolved";
  return {
    code: seed.code,
    titleAr: seed.titleAr,
    questionAr: seed.questionAr,
    safeConductAr: seed.safeConductAr,
    status: seed.status,
    blocksAutomation: seed.blocksAutomation,
    ownerLabel: seed.ownerLabel,
    sourceRef: seed.sourceRef,
    affectedAreas: seed.affectedAreas,
    resolutionAr: seed.resolutionAr ?? null,
    resolvedValue: seed.resolvedValue ?? null,
    approvedAt: resolved ? DEFAULT_APPROVAL_DATE : null,
    effectiveFrom: resolved ? DEFAULT_APPROVAL_DATE : null,
  };
}
