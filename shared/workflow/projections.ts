/**
 * إسقاط القراءة لكل نطاق بقائمة سماح لا قائمة حذف. يفحصه اختبار العقد في server/projections.contract.test.ts.
 *
 * القاعدة غير القابلة للتفاوض: الافتراض رفض. كل دالة هنا تعيد المفاتيح المسموحة صراحة فقط، فأي عمود جديد يُضاف إلى
 * support_applications أو غيره لا يصل إلى المتقدم أو اللجنة تلقائيًا. ونطاقا casework وall يأخذان العرض الكامل كما اليوم،
 * إلا المرفق المرحلي (staged) فلا يراه الموظف قبل الإرسال.
 *
 * شكل الإرجاع لكل إجراء قراءة (يلتزمه المسار صاحب الإجراء، ويفحصه اختبار العقد بعمق):
 *   applications.mine            [{ application: ApplicantApplication, supportTypeName, applicantStatus? }]      applicantListRowProjection
 *   applications.submittedByMe   [{ application, supportTypeName, beneficiary: {name, phoneLast4}, applicantStatus? }] proxyListRowProjection
 *   applications.details         المتقدم applicantDetailsProjection، واللجنة committeeDetailsProjection، والموظف كما هو (projectApplicationDetails)
 *   applications.reviewQueue     اللجنة [{ application: CommitteeQueueRow, supportTypeName }]                    committeeReviewQueueRowProjection
 *   casework.overview            اللجنة { scope, application, facts: [], evidence: [], tasks: [], documents: [], verificationAttempts: [] }  committeeCaseworkOverviewProjection
 *   benefits.getForApplication   اللجنة المبلغ والسقف والحالة، بلا المستلم ولا شروط الصرف ولا الاعتمادات          committeeBenefitProjection
 *   benefits.approvedList        المالية { items: FinanceApprovedBenefit[], notice }                             financeApprovedBenefitProjection
 *   workflow.available           [{ key, code, labelAr, actor }]                                                 availableCardsView
 *   workflow.timeline            المتقدم { view, applicantStatus, events }، واللجنة { view, events }             applicantTimelineView / committeeTimelineView
 *   workflow.deadlines           المتقدم { view, deadlines, completionRequests? }، واللجنة { view, deadlines }    applicantDeadlinesView / committeeDeadlinesView
 *   workflow.queue               اللجنة { tab, scope, items: CommitteeQueueRow[], nextCursor }                    committeeQueuePageProjection
 *   (view وtab وscope وسوم شكل بلا بيانات: "applicant" أو "committee" أو "staff"، واسم التبويب.)
 *   notifications.mine           [Notification] (مصفوفة كما هي)                                                  notificationProjection
 *   notifications.page           { items: Notification[], nextCursor }                                           notificationsPageProjection
 *   notifications.unreadCount    { count }
 *   appeals.mine                 [ApplicantAppealRow] بلا نص الاعتراض ولا الفصل الداخلي ولا هوية المراجع        APPLICANT_APPEAL_ROW_KEYS
 */
import type { ApplicantStatus } from "./applicantStatus";

export type ProjectionScope = "own" | "submitted" | "committee" | "casework" | "all";
export const APPLICANT_SCOPES = ["own", "submitted"] as const satisfies readonly ProjectionScope[];
export const isApplicantScope = (
  scope: ProjectionScope
): scope is (typeof APPLICANT_SCOPES)[number] => scope === "own" || scope === "submitted";

/** يعيد نسخة فيها المفاتيح المسموحة الموجودة فقط. لا ينسخ مفتاحًا غير مذكور مهما كان. */
export function pickAllowlisted<T extends object, K extends keyof T>(
  row: T,
  keys: readonly K[]
): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys)
    if (Object.prototype.hasOwnProperty.call(row, key)) result[key] = row[key];
  return result;
}

/** مسارات المفاتيح في قيمة متداخلة (لاختبار العقد: كل مفتاح يجب أن يكون في قائمة سماح). */
export function keyPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.flatMap(item => keyPaths(item, `${prefix}[]`));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return [path, ...keyPaths(entry, path)];
    });
  }
  return [];
}

/**
 * قائمة سماح بمسارات: كل مسار حرفي ("application.id"، "events[].applicantMessage"، "[].id" لمصفوفة في الجذر)، أو شجرة
 * فرعية معتمة تنتهي بـ ".**" ("application.applicantData.**" لبيانات المتقدم نفسه). المفتاح الحاوي يُسمح به تلقائيًا
 * ("events" مع "events[].id")، فلا يلزم ذكره.
 */
export function projectionViolations(value: unknown, allowed: readonly string[]): string[] {
  const exact = new Set<string>();
  const subtrees: string[] = [];
  for (const entry of allowed) {
    if (entry.endsWith(".**")) {
      const root = entry.slice(0, -3);
      subtrees.push(root);
      addWithAncestors(exact, root);
    } else addWithAncestors(exact, entry);
  }
  const insideSubtree = (path: string) =>
    subtrees.some(root => path.startsWith(`${root}.`) || path.startsWith(`${root}[]`));
  return Array.from(new Set(keyPaths(value)))
    .filter(path => !exact.has(path) && !insideSubtree(path))
    .sort();
}

function addWithAncestors(target: Set<string>, path: string) {
  target.add(path);
  // "a.b[].c" يسمح بـ "a.b" و"a"؛ المسار "[].x" لا أصل له غير الجذر.
  let current = path;
  while (true) {
    const dot = current.lastIndexOf(".");
    if (dot < 0) break;
    current = current.slice(0, dot);
    const container = current.endsWith("[]") ? current.slice(0, -2) : current;
    if (container) target.add(container);
    current = container;
  }
}

/** مسارات حقول تحت بادئة: fieldPaths("events[]", ["id"]) → ["events[].id"]، وبادئة فارغة → ["id"]. */
export const fieldPaths = (prefix: string, keys: readonly string[]): string[] =>
  keys.map(key => (prefix ? `${prefix}.${key}` : key));

type Row = Record<string, unknown>;
type Pickable<K extends string> = Partial<Record<K, unknown>>;
const rows = (value: readonly Row[] | null | undefined): readonly Row[] => value ?? [];
const asRow = (value: unknown): Row | null =>
  value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
    ? (value as Row)
    : null;
/** عناصر JSON داخلية (factorResults وitems) تمر بقائمة سماح أيضًا؛ عنصر ليس كائنًا يُسقط. */
const pickEach = (value: unknown, keys: readonly string[]) =>
  Array.isArray(value)
    ? value
        .map(asRow)
        .filter((item): item is Row => item !== null)
        .map(item => pickAllowlisted(item, keys))
    : [];
const isStaged = (document: Row) => document.uploadState === "staged";

/** المسارات الداخلية المحمية التي يخدمها server/_core/storageProxy.ts بإعادة فحص الوصول. غيرها (رابط مطلق) لا يُعاد أبدًا. */
const PROTECTED_FILE_PATH = /^\/files\/[^/]/;

// ── المتقدم ومدخل الطلب بالنيابة (own وsubmitted) ──

/**
 * أعمدة الطلب المسموحة للمتقدم. لا محور خام (deliberationStatus وstopReasonCode وclosedReasonCode…)، ولا verifiedData،
 * ولا هوية الباحث (assignedCaseWorkerId) أو المراجع. applicantData بيانات المتقدم نفسه (والمدخل بالنيابة أدخلها).
 * state القديم مؤقت: يقرؤه MyApplications وApplicantApplicationView اليوم، ويُحذف من القائمة حين ينتقل
 * المتقدم والموظف إلى applicantStatus. لا يُضاف إليها مفتاح دون مراجعة.
 */
export const APPLICANT_APPLICATION_KEYS = [
  "id",
  "referenceCode",
  "supportTypeId",
  "supportTypeName",
  "state",
  "createdAt",
  "updatedAt",
  "submittedAt",
  "applicantData",
  "selectedPolicyVersionId",
  "proxyCapacity",
  "proxyCapacityNote",
  "applicantUserId",
  "submittedByUserId",
] as const;
/** الأحداث: visibility='applicant' فقط، وبرسالتها الآمنة applicantMessage لا بـ message، وبلا الفاعل ولا metadata ولا المحاور. */
export const APPLICANT_EVENT_KEYS = ["id", "eventType", "createdAt", "applicantMessage"] as const;
/**
 * المرفقات: visibility='applicant' ورافعها طرف في الطلب (ما رفعه الموظف لا يعود للمتقدم، ولو حمل الافتراضي 'applicant' من 0017)،
 * والمرحلي لمن رفعه وحده، وبلا storageUrl ولا
 * storageKey ولا uploadedByUserId. downloadPath مشتق: المسار الداخلي المحمي لفتح المرفق، ويعيد storageProxy فحص الوصول عند الفتح.
 */
export const APPLICANT_DOCUMENT_KEYS = [
  "id",
  "documentType",
  "originalFilename",
  "mimeType",
  "sizeBytes",
  "verificationState",
  "createdAt",
  "uploadState",
  "completionRequestId",
  "completionItemCode",
  "downloadPath",
] as const;
/** طلبات الاستكمال المفتوحة وحدها، بلا internalNote ولا requestedByUserId ولا المصدر. */
export const APPLICANT_COMPLETION_REQUEST_KEYS = [
  "id",
  "deadlineId",
  "items",
  "applicantInstructions",
  "status",
  "createdAt",
] as const;
/** بنود الاستكمال: من قائمة معرّفة (CompletionItem)؛ factKey حقل من حقول النسخة المنشورة (مرحلة applicant). */
export const APPLICANT_COMPLETION_ITEM_KEYS = [
  "code",
  "labelAr",
  "howToSubmitAr",
  "documentType",
  "factKey",
  "fulfilledAt",
] as const;
/** المهل المفتوحة: نوعها وموعدها فقط (workflow.deadlines). */
export const APPLICANT_DEADLINE_KEYS = ["id", "kind", "dueAt"] as const;
/** التقييم المبدئي وحده (isPreliminary=1)، بلا dataSnapshot ولا calculatedByUserId ولا بوابة العرض ولا الحساب الداخلي. */
export const APPLICANT_EVALUATION_KEYS = [
  "id",
  "policyVersionId",
  "outcome",
  "totalScore",
  "explanation",
  "factorResults",
  "isPreliminary",
  "createdAt",
] as const;
/** نتيجة كل عامل للمتقدم: بلا value الخام ولا effectType/effectMessage (إحالات داخلية). */
export const APPLICANT_FACTOR_RESULT_KEYS = [
  "factorId",
  "label",
  "score",
  "maxScore",
  "status",
  "explanation",
] as const;
/** القرار للمتقدم: النتيجة وتاريخها فقط. decisionReason داخلي (decide)، وسبب المتقدم applicantReasonAr يصل عبر applicantMessage. */
/** applicantReasonAr مشتق: سبب القرار المعدّ للمتقدم من حدث القرار بعد safeReason، لا عمود في الجدول. */
export const APPLICANT_DECISION_KEYS = ["id", "result", "decidedAt", "applicantReasonAr"] as const;
/** صف appeals.mine للمتقدم والمدخل: قائمة سماح بلا reviewerUserId ولا resolvedByUserId ولا resolution ولا نص الاعتراض. */
export const APPLICANT_APPEAL_ROW_KEYS = [
  "appealId",
  "applicationId",
  "referenceCode",
  "supportTypeName",
  "type",
  "status",
  "filedAt",
  "filedOnBehalf",
  "resolvedAt",
  "outcome",
  "applicantReasonAr",
] as const;
/** العبارة المشتقة (deriveApplicantStatus) بكامل حقولها، فهي آمنة بالبناء. */
export const APPLICANT_STATUS_PATHS = [
  "code",
  "headlineAr",
  "detailAr",
  "tone",
  "nextAction",
  "nextAction.kind",
  "nextAction.labelAr",
  "nextAction.path",
] as const;
/** هوية المستفيد في submittedByMe: الاسم الذي أدخله المدخل نفسه وآخر أربعة أرقام من الجوال. */
export const PROXY_BENEFICIARY_KEYS = ["name", "phoneLast4"] as const;

type ApplicantDocument = Pickable<(typeof APPLICANT_DOCUMENT_KEYS)[number]>;

export type ApplicantApplicationView = {
  application: Pickable<(typeof APPLICANT_APPLICATION_KEYS)[number]>;
  applicantStatus: ApplicantStatus;
  events: Pickable<(typeof APPLICANT_EVENT_KEYS)[number]>[];
  documents: ApplicantDocument[];
  completionRequests: Pickable<(typeof APPLICANT_COMPLETION_REQUEST_KEYS)[number]>[];
  deadlines: Pickable<(typeof APPLICANT_DEADLINE_KEYS)[number]>[];
};

/** الأحداث التي visibility='applicant' فقط، وبرسالتها الآمنة applicantMessage لا بـ message. صف بلا visibility يُرفض. */
export function applicantEventsProjection(events: readonly Row[]) {
  return events
    .filter(event => event.visibility === "applicant")
    .map(event => pickAllowlisted(event, APPLICANT_EVENT_KEYS));
}

/** طرفا الطلب: صاحبه والمدخل بالنيابة. ما رفعه غيرهما (الباحث) لا يصل إلى المتقدم مهما كانت visibility. */
export type ApplicationParties = { applicantUserId?: unknown; submittedByUserId?: unknown };
const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;
/**
 * هل المرفق مرئي للمتقدم والمدخل؟ visibility='applicant'، ورافعه أحد طرفي الطلب، والمرحلي لرافعه وحده. الشرط الثاني يغلق ثغرة
 * 0017: عمود visibility أضيف بافتراضي 'applicant' بلا تعبئة، وكان الباحث يرفع عبر uploadDocument (casework.verify)، فمرفقه
 * القديم يحمل 'applicant' («المرفقات التي رفعها الموظف»). صف بلا visibility أو بلا رافع أو بلا طرفين معروفين يُرفض.
 */
export function applicantDocumentVisible(
  document: Row,
  parties: ApplicationParties | null | undefined,
  viewerUserId?: number | null
): boolean {
  if (document.visibility !== "applicant" || !isId(document.uploadedByUserId) || !parties)
    return false;
  const uploader = document.uploadedByUserId;
  if (uploader !== parties.applicantUserId && uploader !== parties.submittedByUserId) return false;
  return !isStaged(document) || (viewerUserId != null && uploader === viewerUserId);
}

/**
 * المرفقات المرئية للمتقدم والمدخل (applicantDocumentVisible). المرحلي (staged) لا يظهر إلا لمن رفعه (viewerUserId)، فبلا viewerUserId
 * لا يظهر، وبلا طرفي الطلب (parties) لا يظهر شيء (الافتراض رفض).
 */
export function applicantDocumentsProjection(
  documents: readonly Row[],
  viewerUserId?: number | null,
  parties?: ApplicationParties | null
): ApplicantDocument[] {
  return documents
    .filter(document => applicantDocumentVisible(document, parties, viewerUserId))
    .map(document => {
      const picked: ApplicantDocument = pickAllowlisted(
        document,
        APPLICANT_DOCUMENT_KEYS.filter(key => key !== "downloadPath")
      );
      if (typeof document.storageUrl === "string" && PROTECTED_FILE_PATH.test(document.storageUrl))
        picked.downloadPath = document.storageUrl;
      return picked;
    });
}

export const applicantEvaluationsProjection = (evaluations: readonly Row[]) =>
  evaluations
    .filter(item => item.isPreliminary === 1 || item.isPreliminary === true)
    .map(item => ({
      ...pickAllowlisted(item, APPLICANT_EVALUATION_KEYS),
      ...("factorResults" in item
        ? { factorResults: pickEach(item.factorResults, APPLICANT_FACTOR_RESULT_KEYS) }
        : {}),
    }));
export const applicantDecisionsProjection = (decisions: readonly Row[]) =>
  decisions.map(item => pickAllowlisted(item, APPLICANT_DECISION_KEYS));
export const applicantCompletionRequestsProjection = (requests: readonly Row[]) =>
  requests
    .filter(item => item.status === "open")
    .map(item => ({
      ...pickAllowlisted(item, APPLICANT_COMPLETION_REQUEST_KEYS),
      ...("items" in item ? { items: pickEach(item.items, APPLICANT_COMPLETION_ITEM_KEYS) } : {}),
    }));
export const applicantDeadlinesProjection = (deadlines: readonly Row[]) =>
  deadlines
    .filter(item => item.status === "open")
    .map(item => pickAllowlisted(item, APPLICANT_DEADLINE_KEYS));
export const applicantStatusProjection = (status: ApplicantStatus): ApplicantStatus => ({
  ...pickAllowlisted(status, ["code", "headlineAr", "detailAr", "tone"] as const),
  ...(status.nextAction
    ? { nextAction: pickAllowlisted(status.nextAction, ["kind", "labelAr", "path"] as const) }
    : {}),
});

export function applicantApplicationProjection(input: {
  application: Row;
  applicantStatus: ApplicantStatus;
  events?: readonly Row[];
  documents?: readonly Row[];
  completionRequests?: readonly Row[];
  deadlines?: readonly Row[];
  viewerUserId?: number | null;
}): ApplicantApplicationView {
  return {
    application: pickAllowlisted(input.application, APPLICANT_APPLICATION_KEYS),
    applicantStatus: applicantStatusProjection(input.applicantStatus),
    events: applicantEventsProjection(rows(input.events)),
    documents: applicantDocumentsProjection(
      rows(input.documents),
      input.viewerUserId,
      input.application
    ),
    completionRequests: applicantCompletionRequestsProjection(rows(input.completionRequests)),
    deadlines: applicantDeadlinesProjection(rows(input.deadlines)),
  };
}

export type ApplicationDetailsInput = {
  application: Row;
  applicantStatus: ApplicantStatus;
  documents?: readonly Row[];
  evaluations?: readonly Row[];
  decisions?: readonly Row[];
  events?: readonly Row[];
  reopenings?: readonly Row[];
  completionRequests?: readonly Row[];
  deadlines?: readonly Row[];
  /** صاحب الطلب أو المدخل بالنيابة الذي يقرأ (لإظهار مرفقه المرحلي له وحده). */
  viewerUserId?: number | null;
};

/** applications.details للمتقدم والمدخل بالنيابة: شكل الصفحة القائم نفسه (documents وevaluations وdecisions وevents وreopenings) مسقطًا. */
export function applicantDetailsProjection(input: ApplicationDetailsInput) {
  const view = applicantApplicationProjection(input);
  return {
    ...view,
    evaluations: applicantEvaluationsProjection(rows(input.evaluations)),
    decisions: applicantDecisionsProjection(rows(input.decisions)),
    reopenings: [] as Row[],
  };
}

/** صف applications.mine. */
export const applicantListRowProjection = (row: {
  application: Row;
  supportTypeName?: unknown;
  applicantStatus?: ApplicantStatus;
}) => ({
  application: pickAllowlisted(row.application, APPLICANT_APPLICATION_KEYS),
  ...("supportTypeName" in row ? { supportTypeName: row.supportTypeName } : {}),
  ...(row.applicantStatus
    ? { applicantStatus: applicantStatusProjection(row.applicantStatus) }
    : {}),
});
/** صف applications.submittedByMe: صف المتقدم ومعه اسم المستفيد وآخر أربعة أرقام من جواله. */
export const proxyListRowProjection = (row: {
  application: Row;
  supportTypeName?: unknown;
  applicantStatus?: ApplicantStatus;
  beneficiary?: Row | null;
}) => ({
  ...applicantListRowProjection(row),
  beneficiary: row.beneficiary ? pickAllowlisted(row.beneficiary, PROXY_BENEFICIARY_KEYS) : null,
});

export const applicantTimelineView = (input: {
  applicantStatus: ApplicantStatus;
  events: readonly Row[];
}) => ({
  view: "applicant" as const,
  applicantStatus: applicantStatusProjection(input.applicantStatus),
  events: applicantEventsProjection(input.events),
});
export const applicantDeadlinesView = (input: {
  deadlines: readonly Row[];
  completionRequests?: readonly Row[];
}) => ({
  view: "applicant" as const,
  deadlines: applicantDeadlinesProjection(input.deadlines),
  ...(input.completionRequests
    ? { completionRequests: applicantCompletionRequestsProjection(input.completionRequests) }
    : {}),
});

// ── اللجنة (committee) ──

/**
 * صفوف قائمة اللجنة المختزلة (reviewQueue وworkflow.queue لنطاق اللجنة): بلا applicantData ولا verifiedData ولا هوية
 * الأطراف أو الباحث، ولا محوري التمويل والدفع (وحدة الصرف معطّلة في هذا الإصدار فقيمتاهما أوليتان دائمًا). هذا كل ما تقرؤه CommitteeQueue.tsx.
 * supportTypeName لصف workflow.queue المسطح؛ وفي reviewQueue يبقى خارج application كما اليوم.
 */
export const COMMITTEE_QUEUE_ROW_KEYS = [
  "id",
  "referenceCode",
  "supportTypeId",
  "supportTypeName",
  "state",
  "updatedAt",
  "requestStatus",
  "verificationStatus",
  "eligibilityStatus",
  "deliberationStatus",
  "grantStatus",
  "appealStatus",
] as const;
export const committeeQueueRowProjection = (row: Row) =>
  pickAllowlisted(row, COMMITTEE_QUEUE_ROW_KEYS);

/**
 * إسقاط اللجنة لصفحة الطلب قبل إعداد الحزمة المجمّدة (الحزمة في server/domain/deliberation/packageView.ts): ما تحتاجه للقرار
 * دون applicantData وverifiedData وstorageUrl وproxyCapacityNote (نص حر) وهوية الأطراف والباحث.
 */
export const COMMITTEE_APPLICATION_KEYS = [
  ...COMMITTEE_QUEUE_ROW_KEYS,
  "selectedPolicyVersionId",
  "submittedAt",
  "completedAt",
  "currentDecisionId",
] as const;
export const committeeApplicationProjection = (row: Row) =>
  pickAllowlisted(row, COMMITTEE_APPLICATION_KEYS);
/** reviewQueue لنطاق اللجنة: { application: صف مختزل، supportTypeName }. */
export const committeeReviewQueueRowProjection = (row: {
  application: Row;
  supportTypeName?: unknown;
}) => ({
  application: committeeQueueRowProjection(row.application),
  ...("supportTypeName" in row ? { supportTypeName: row.supportTypeName } : {}),
});
/**
 * أنواع الأحداث التي تراها اللجنة: الإحالة والجولات والقرار (workflow.timeline: نطاق اللجنة يرى أحداث الجولات). المصدر الوحيد
 * للقائمة، يطبقه committeeEventsProjection نفسه، فلا تتجاوز applications.details قيد المخطط الزمني. أحداث الدراسة (case_fact_recorded
 * ومحاولات التحقق وغيرها) وأصوات الأعضاء (vote_cast) لا تصل إلى اللجنة.
 */
// package_minor_divergence يكتبه المنفّذ للتغيير غير الجوهري بعد إعداد الحزمة، ويظهر للرئيس.
export const COMMITTEE_TIMELINE_EVENT_TYPES = [
  "referred_to_committee",
  "voting_opened",
  "round_closed",
  "casting_vote_cast",
  "package_invalidated",
  "package_minor_divergence",
  "returned_to_research",
  "decision_recorded",
  "decision_reopened",
] as const;
/** الأحداث لنطاق اللجنة: أنواع COMMITTEE_TIMELINE_EVENT_TYPES وحدها، بلا message ولا metadata ولا الفاعل ولا المحاور. */
export const COMMITTEE_EVENT_KEYS = ["id", "eventType", "createdAt", "transitionKey"] as const;
export const isCommitteeVisibleEvent = (event: Row) =>
  typeof event.eventType === "string" &&
  (COMMITTEE_TIMELINE_EVENT_TYPES as readonly string[]).includes(event.eventType);
export const committeeEventsProjection = (events: readonly Row[]) =>
  events.filter(isCommitteeVisibleEvent).map(event => pickAllowlisted(event, COMMITTEE_EVENT_KEYS));
/** المرفقات للجنة: أنواعها وحالاتها فقط (committee.package)، بلا اسم الملف ولا رابطه، ولا المرحلي. */
export const COMMITTEE_DOCUMENT_KEYS = [
  "id",
  "documentType",
  "mimeType",
  "verificationState",
  "createdAt",
] as const;
export const committeeDocumentsProjection = (documents: readonly Row[]) =>
  documents
    .filter(document => !isStaged(document))
    .map(document => pickAllowlisted(document, COMMITTEE_DOCUMENT_KEYS));
/** التقييمات للجنة: النتيجة والدرجة والتفسير وحداثته، بلا dataSnapshot (نسخة من applicantData) ولا calculatedByUserId. */
export const COMMITTEE_EVALUATION_KEYS = [
  "id",
  "policyVersionId",
  "outcome",
  "totalScore",
  "explanation",
  "factorResults",
  "isPreliminary",
  "createdAt",
  "dataRevision",
  "changeKind",
] as const;
/** نتيجة كل عامل للجنة: بلا value الخام (بيانات المتقدم). */
export const COMMITTEE_FACTOR_RESULT_KEYS = [
  "factorId",
  "label",
  "score",
  "maxScore",
  "status",
  "explanation",
  "effectType",
  "effectMessage",
] as const;
export const committeeEvaluationsProjection = (evaluations: readonly Row[]) =>
  evaluations.map(item => ({
    ...pickAllowlisted(item, COMMITTEE_EVALUATION_KEYS),
    ...("factorResults" in item
      ? { factorResults: pickEach(item.factorResults, COMMITTEE_FACTOR_RESULT_KEYS) }
      : {}),
  }));
/** القرارات للجنة: بلا voteSnapshot (الأصوات تُعرض من الجولة) ولا decidedByUserId. */
export const COMMITTEE_DECISION_KEYS = [
  "id",
  "policyVersionId",
  "result",
  "approvedAmount",
  "approvedDurationMonths",
  "decisionReason",
  "exceptionReason",
  "decidedAt",
] as const;
export const committeeDecisionsProjection = (decisions: readonly Row[]) =>
  decisions.map(item => pickAllowlisted(item, COMMITTEE_DECISION_KEYS));
/** إعادات الفتح للجنة: بلا هوية من طلبها أو نفذها. */
export const COMMITTEE_REOPENING_KEYS = [
  "id",
  "originalDecisionId",
  "replacementDecisionId",
  "status",
  "requestReason",
  "openedAt",
  "closedAt",
] as const;
export const committeeReopeningsProjection = (reopenings: readonly Row[]) =>
  reopenings.map(item => pickAllowlisted(item, COMMITTEE_REOPENING_KEYS));
/** المهل للجنة: النوع والحالة والموعد، بلا التذكيرات ولا سبب التمديد. */
export const COMMITTEE_DEADLINE_KEYS = ["id", "kind", "status", "dueAt"] as const;
export const committeeDeadlinesProjection = (deadlines: readonly Row[]) =>
  deadlines.map(item => pickAllowlisted(item, COMMITTEE_DEADLINE_KEYS));

/** applications.details لنطاق اللجنة: الشكل القائم نفسه مسقطًا (completionRequests لا يُعاد للجنة). */
export function committeeDetailsProjection(
  input: Omit<ApplicationDetailsInput, "applicantStatus" | "viewerUserId" | "completionRequests">
) {
  return {
    application: committeeApplicationProjection(input.application),
    documents: committeeDocumentsProjection(rows(input.documents)),
    evaluations: committeeEvaluationsProjection(rows(input.evaluations)),
    decisions: committeeDecisionsProjection(rows(input.decisions)),
    events: committeeEventsProjection(rows(input.events)),
    reopenings: committeeReopeningsProjection(rows(input.reopenings)),
    ...(input.deadlines ? { deadlines: committeeDeadlinesProjection(input.deadlines) } : {}),
  };
}

/**
 * casework.overview لنطاق اللجنة: الطلب المختزل فقط، بلا الحقائق الخام ولا الأدلة ولا المهام ولا المرفقات ولا محاولات التحقق.
 * المصفوفات فارغة ليبقى شكل الموظف نفسه، وqueueTabs (تبويبات الباحث) لا يُعاد للجنة.
 */
export const committeeCaseworkOverviewProjection = (application: Row) => ({
  scope: "committee" as const,
  application: committeeApplicationProjection(application),
  facts: [] as Row[],
  evidence: [] as Row[],
  tasks: [] as Row[],
  documents: [] as Row[],
  verificationAttempts: [] as Row[],
});

/** benefits.getForApplication لنطاق اللجنة: المبلغ والسقف والحالة، بلا المستلم ولا شروط الصرف ولا الاعتمادات ولا المعاينات. */
export const COMMITTEE_BENEFIT_VIEW_KEYS = [
  "applicationState",
  "policyVersionId",
  "decisionResult",
] as const;
export const COMMITTEE_BENEFIT_RULE_KEYS = [
  "id",
  "benefitType",
  "fixedAmount",
  "percentageRate",
  "capAmount",
] as const;
export const COMMITTEE_BENEFIT_PROPOSAL_KEYS = [
  "id",
  "status",
  "calculatedAmount",
  "cappedAmount",
  "proposedAmount",
  "rationale",
  "exceptionReason",
  "createdAt",
  "reviewedAt",
] as const;
export function committeeBenefitProjection(view: Row) {
  const rule = asRow(view.rule);
  return {
    ...pickAllowlisted(view, COMMITTEE_BENEFIT_VIEW_KEYS),
    rule: rule ? pickAllowlisted(rule, COMMITTEE_BENEFIT_RULE_KEYS) : null,
    proposals: pickEach(view.proposals, COMMITTEE_BENEFIT_PROPOSAL_KEYS),
    approvals: [] as Row[],
    recipientPreviews: [] as Row[],
  };
}

export const committeeTimelineView = (events: readonly Row[]) => ({
  view: "committee" as const,
  events: committeeEventsProjection(events),
});
export const committeeDeadlinesView = (deadlines: readonly Row[]) => ({
  view: "committee" as const,
  deadlines: committeeDeadlinesProjection(deadlines),
});
/**
 * قوائم السماح لإجراءي اللجنة committee.myRounds وcommittee.package. الحزمة نفسها تمر
 * committeePackageProjection (server/domain/deliberation/packageView.ts، COMMITTEE_PACKAGE_FIELDS وCOMMITTEE_PACKAGE_ITEM_FIELDS)،
 * وهذه مفاتيح الغلاف حولها. اختبار العقد (server/projections.contract.test.ts) يستدعي الإجراءين بحساب اللجنة ويقارن بها.
 * لا قيمة صوت لغير صاحبه، ولا اسم المتقدم ولا بياناته، وparticipants للرئيس المدير وحده بلا قيم.
 */
export const COMMITTEE_MY_ROUND_KEYS = [
  "roundId",
  "applicationId",
  "roundNumber",
  "status",
  "openedAt",
  "closedAt",
  "supportTypeName",
  "packageId",
  "contentHashPrefix",
  "me",
  "resultCategory",
] as const;
export const COMMITTEE_MY_ROUND_ME_KEYS = ["attendance", "recusal", "voted"] as const;
export const COMMITTEE_PACKAGE_ROUND_KEYS = [
  "id",
  "applicationId",
  "roundNumber",
  "status",
  "councilSize",
  "openedAt",
  "closedAt",
  "resultCategory",
  "outcome",
  "scoreMapped",
  "castingVoteEnabled",
] as const;
export const COMMITTEE_PACKAGE_ME_KEYS = [
  "memberRole",
  "attendance",
  "recusal",
  "disclosedAt",
  "myVote",
] as const;
export const COMMITTEE_PACKAGE_MY_VOTE_KEYS = ["value", "castAt"] as const;
export const COMMITTEE_PACKAGE_PARTICIPANT_KEYS = [
  "userId",
  "name",
  "memberRole",
  "attendance",
  "recusal",
  "disclosed",
  "voted",
] as const;
/**
 * قوائم السماح لأقسام الحزمة الجديدة (committeePackageProjection). اللجنة ترى البنود كما جُمّدت وأعداد الأسرة الثلاثة
 * وحدها، والتصنيف والمبلغ الجدولي برموزه وملاحظاته. لا nationalIdHash ولا hashKeyVersion ولا healthCondition ولا snapshot ولا members ولا
 * fingerprintHash ولا claim* ولا commitments ولا householdId ولا disbursementConditions (COMMITTEE_FORBIDDEN_HOUSEHOLD_KEYS).
 */
export const COMMITTEE_PACKAGE_ITEM_KEYS = [
  "id",
  "itemType",
  "description",
  "quantity",
  "estimatedAmount",
  "quotedAmount",
  "provenAmount",
  "insuranceCompensation",
  "debtBalance",
  "debtSettlementAmount",
  "counterpartyName",
] as const;
export const COMMITTEE_PACKAGE_HOUSEHOLD_KEYS = [
  "membersCount",
  "dependentsCount",
  "childrenCount",
] as const;
export const COMMITTEE_PACKAGE_AMOUNT_KEYS = [
  "tableAmount",
  "approvalTier",
  "outOfDomain",
  "decisionCodes",
  "notes",
] as const;
export const COMMITTEE_PACKAGE_CLASSIFICATION_KEYS = [
  "value",
  "needAmount",
  "savingAmount",
  "outOfDomain",
] as const;
/**
 * حال قرار البنود: يعيده committee.package لمدير الجولة وحده (كالمشاركين) ولحزمة فيها بنود. مسموح أم لا وسببه
 * وسقف القاعدة، والقرار القائم لكل بند في هذه الجولة بسببه الذي كتبه الرئيس نفسه. لا يصل إلى عضو اللجنة.
 */
export const COMMITTEE_PACKAGE_ITEM_DECISION_KEYS = [
  "allowed",
  "reasonAr",
  "capAmount",
  "decisions",
] as const;
export const COMMITTEE_PACKAGE_ITEM_DECISION_ROW_KEYS = [
  "itemId",
  "decision",
  "approvedQuantity",
  "approvedAmount",
  "decisionReason",
] as const;
/** مفاتيح لا تصل إلى اللجنة ولا إلى المتقدم في أي قراءة (يفحصها projections.contract.test.ts بعمق). claim* بادئة. */
export const COMMITTEE_FORBIDDEN_HOUSEHOLD_KEYS = [
  "nationalIdHash",
  "hashKeyVersion",
  "healthCondition",
  "snapshot",
  "members",
  "fingerprintHash",
  "commitments",
  "householdId",
  "disbursementConditions",
] as const;
export const COMMITTEE_FORBIDDEN_HOUSEHOLD_KEY_PREFIXES = ["claim"] as const;

/** workflow.queue لنطاق اللجنة: صفوف مختزلة مسطحة، والمؤشر (updatedAt، id) أو نصه المرمّز. */
export const QUEUE_CURSOR_KEYS = ["updatedAt", "id"] as const;
export const committeeQueuePageProjection = (page: {
  tab?: string;
  items: readonly Row[];
  nextCursor?: unknown;
}) => ({
  ...(page.tab ? { tab: page.tab } : {}),
  scope: "committee" as const,
  items: page.items.map(committeeQueueRowProjection),
  nextCursor: cursorProjection(page.nextCursor, QUEUE_CURSOR_KEYS),
});

// ── الموظف (casework وall) ──

/** العرض الكامل كما اليوم. الاستثناء الوحيد (أصوات الآخرين قبل الإغلاق) في جولات اللجنة. */
export const staffApplicationProjection = <T extends Row>(row: T): T => row;
/** المرفق المرحلي لا يراه الموظف ولا يدخل التقييم حتى الإرسال النهائي. */
export const staffDocumentsProjection = <T extends Row>(documents: readonly T[]): T[] =>
  documents.filter(document => !isStaged(document));

/** إسقاط الطلب بحسب النطاق. نطاق مجهول يُرفض بخطأ صريح بدل الرجوع إلى العرض الكامل. */
export function projectApplicationRow(scope: ProjectionScope, row: Row): Row {
  switch (scope) {
    case "own":
    case "submitted":
      return pickAllowlisted(row, APPLICANT_APPLICATION_KEYS);
    case "committee":
      return committeeApplicationProjection(row);
    case "casework":
    case "all":
      return staffApplicationProjection(row);
    default:
      throw new Error("نطاق قراءة غير معروف للإسقاط.");
  }
}

/** applications.details بحسب النطاق: المتقدم بقائمة سماح، واللجنة بإسقاطها، والموظف كاملًا بلا المرحلي. */
export function projectApplicationDetails(
  scope: ProjectionScope,
  input: ApplicationDetailsInput
): Row {
  switch (scope) {
    case "own":
    case "submitted":
      return applicantDetailsProjection(input);
    case "committee":
      return committeeDetailsProjection(input);
    case "casework":
    case "all": {
      const { viewerUserId: _viewer, ...rest } = input;
      return { ...rest, documents: staffDocumentsProjection(rows(input.documents)) };
    }
    default:
      throw new Error("نطاق قراءة غير معروف للإسقاط.");
  }
}

/**
 * هل يجوز فتح هذا المرفق في هذا النطاق (storageProxy)؟ بعد canReadApplication على الطلب نفسه:
 * - المتقدم والمدخل: applicantDocumentVisible (visibility='applicant'، ورافعه طرف في الطلب، والمرحلي لرافعه وحده)، فيلزم options.parties.
 * - اللجنة: ما أثبت المستدعي أنه مدرج بـ committeeViewable = true في حزمة جولة غير ملغاة، والفاعل في لقطة أعضائها
 *   (committeeDocumentVisible من loadCommitteeDocumentVisible)، ولا المرحلي. غيابه لا يفتح شيئًا.
 * - الموظف: كل مرفق غير مرحلي.
 */
export function documentOpenableInScope(
  scope: ProjectionScope,
  document: {
    visibility?: unknown;
    uploadState?: unknown;
    uploadedByUserId?: unknown;
    documentType?: unknown;
  },
  options: {
    viewerUserId?: number | null;
    committeeDocumentVisible?: boolean;
    parties?: ApplicationParties | null;
  } = {}
): boolean {
  const staged = document.uploadState === "staged";
  switch (scope) {
    case "own":
    case "submitted":
      return applicantDocumentVisible(document, options.parties, options.viewerUserId);
    case "committee":
      return !staged && options.committeeDocumentVisible === true;
    case "casework":
    case "all":
      return !staged;
    default:
      return false;
  }
}

// ── إشعارات المستخدم نفسه (كل الجماهير) ──

/** صف الإشعار: بلا recipientUserId ولا dedupeKey (يحمل معرّفات داخلية) ولا deadlineId. body من قالب ثابت. audience وsentAt وسمان بلا بيانات. */
export const NOTIFICATION_KEYS = [
  "id",
  "applicationId",
  "kind",
  "audience",
  "title",
  "body",
  "actionPath",
  "readAt",
  "deliveredAt",
  "sentAt",
  "createdAt",
] as const;
export const notificationProjection = (row: Row) => pickAllowlisted(row, NOTIFICATION_KEYS);
export const NOTIFICATION_CURSOR_KEYS = ["createdAt", "id"] as const;
export const notificationsPageProjection = (page: {
  items: readonly Row[];
  nextCursor?: unknown;
}) => ({
  items: page.items.map(notificationProjection),
  nextCursor: cursorProjection(page.nextCursor, NOTIFICATION_CURSOR_KEYS),
});

/** المؤشر نص مرمّز أو رقم أو كائن بمفاتيح الترتيب وحدها؛ غير ذلك null. */
function cursorProjection(cursor: unknown, keys: readonly string[]): unknown {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor === "string" || typeof cursor === "number") return cursor;
  const row = asRow(cursor);
  return row ? pickAllowlisted(row, keys) : null;
}

// ── workflow.available ──

/** البطاقات المتاحة للإظهار فقط: المفتاح والرمز والاسم والفاعل، بلا الصلاحيات ولا فحوص الدخول ولا المخرجات. */
export const AVAILABLE_CARD_KEYS = ["key", "code", "labelAr", "actor"] as const;
export const availableCardsView = (cards: readonly object[]) =>
  cards.map(card => pickAllowlisted(card as Row, AVAILABLE_CARD_KEYS));

// ── المالية (application.read.approvedBenefits) ──

/**
 * benefits.approvedList: المنافع المعتمدة فقط (محور المنحة approved)، بلا applicantData ولا بيانات بنكية ولا هوية المعتمدين.
 * applicantName لازم للمالية لتمييز المستفيد، ولا يصل إلى غيرها.
 */
export const FINANCE_APPROVED_BENEFIT_KEYS = [
  "proposalId",
  "referenceCode",
  "applicantName",
  "amount",
  "recipientType",
  "recipientVerificationRequired",
  "approvals",
  "approvalDates",
  "reviewedAt",
] as const;
export const FINANCE_APPROVAL_DATE_KEYS = ["approvalOrder", "approvedAt"] as const;
/** تقدم الاعتماد (benefitApprovalProgress): أعداد فقط، بلا من اعتمد. */
export const FINANCE_APPROVAL_PROGRESS_KEYS = ["recorded", "required", "complete"] as const;
export function financeApprovedBenefitProjection(item: Row) {
  const progress = asRow(item.approvals);
  return {
    ...pickAllowlisted(
      item,
      FINANCE_APPROVED_BENEFIT_KEYS.filter(key => key !== "approvalDates" && key !== "approvals")
    ),
    ...(progress ? { approvals: pickAllowlisted(progress, FINANCE_APPROVAL_PROGRESS_KEYS) } : {}),
    ...("approvalDates" in item
      ? { approvalDates: pickEach(item.approvalDates, FINANCE_APPROVAL_DATE_KEYS) }
      : {}),
  };
}
