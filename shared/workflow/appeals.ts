/**
 * قيم الاعتراض وإعادة التحقق الدوري وإعادة التقديم المشتركة (البطاقات T27 إلى T30، والهجرة
 * 0020_appeals_periodic). يستوردها drizzle/schema.ts لأعمدة enum، والخادم والواجهة للأنواع والحدود
 * فلا تتكرر القوائم في ملفات المسارات. منطق الاعتراضات في server/domain/appeals.ts ومنطق إعادة التحقق الدوري في server/domain/periodic.ts.
 */

/** أنواع الاعتراض الثلاثة: البيانات، وتطبيق القاعدة، وطلب الاستثناء. لا يحل أحدها محل الآخر. */
export const APPEAL_TYPES = ["data_correction", "rule_application", "exception_request"] as const;
export type AppealType = (typeof APPEAL_TYPES)[number];

/**
 * حالة صف الاعتراض (application_appeals.status). غير محور الاعتراض على الطلب (appealStatus: none وreceived وunder_review وresolved):
 * accepted وrejected كلاهما resolved على المحور. withdrawn محجوزة: لا بطاقة لسحب الاعتراض، فلا يكتبها أي مسار.
 */
export const APPEAL_STATUSES = [
  "received",
  "under_review",
  "accepted",
  "rejected",
  "withdrawn",
] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];
/** الحالات المفتوحة (openKey غير فارغ): اعتراض واحد مفتوح لكل طلب (no_open_appeal، والقيد الفريد على openKey). */
export const APPEAL_OPEN_STATUSES = [
  "received",
  "under_review",
] as const satisfies readonly AppealStatus[];
export const isOpenAppealStatus = (status: string): boolean =>
  (APPEAL_OPEN_STATUSES as readonly string[]).includes(status);
/** نتيجة الفصل (T29، appeals.resolve). */
export const APPEAL_OUTCOMES = ["accepted", "rejected"] as const satisfies readonly AppealStatus[];
export type AppealOutcome = (typeof APPEAL_OUTCOMES)[number];
/** مفتاح الاعتراض المفتوح (application_appeals.openKey، UNIQUE): «{applicationId}» ما دام مفتوحًا، وNULL بعد الفصل. */
export const appealOpenKey = (applicationId: number): string => String(applicationId);

/** مصدر إعادة فتح القرار (application_decision_reopenings.source): إجراء موظف (T22 مباشرة) أو قبول اعتراض (T29 ثم T22 في المعاملة نفسها). */
export const REOPENING_SOURCES = ["staff", "appeal"] as const;
export type ReopeningSource = (typeof REOPENING_SOURCES)[number];

/**
 * سبب علامة إيقاف المنحة (grant_suspensions.reason). نقطة امتداد لوحدة الصرف (معطّلة في هذا الإصدار): العلامة لا تغيّر الأهلية ولا
 * المحاور، وتمنع الدفعات المستقبلية حين يوجد صرف. entitlement_ended يرفعها النظام (T30) عند انقضاء entitlementEnd، وmanual محجوزة.
 */
export const GRANT_SUSPENSION_REASONS = ["entitlement_ended", "manual"] as const;
export type GrantSuspensionReason = (typeof GRANT_SUSPENSION_REASONS)[number];
/** مفتاح العلامة السارية (grant_suspensions.activeKey، UNIQUE): «{applicationId}» ما دامت قائمة، وNULL بعد رفعها. */
export const suspensionActiveKey = (applicationId: number): string => String(applicationId);

/** حدود النصوص: نص الاعتراض 20..4000، ونص الفصل 20..4000، والسبب الموجّه للمتقدم 20..500 كسبب القرار، ونص إعادة التقديم 20..4000. */
export const APPEAL_STATEMENT_MIN = 20;
export const APPEAL_STATEMENT_MAX = 4000;
export const APPEAL_RESOLUTION_MIN = 20;
export const APPEAL_RESOLUTION_MAX = 4000;
export const APPLICANT_REASON_MIN = 20;
export const APPLICANT_REASON_MAX = 500;
export const RESUBMISSION_STATEMENT_MIN = 20;
export const RESUBMISSION_STATEMENT_MAX = 4000;
/** أقصى مرفقات الاعتراض الواحد (حد الملف الواحد 7MB كما في applications.submit). */
export const MAX_APPEAL_DOCUMENTS = 5;

/**
 * القرارات التي يُعاد التقديم بعدها بدليل جديد («إعادة التقديم بعد الرفض بدليل جديد»). more_information ليس قرارًا نهائيًا
 * والاعتماد لا يُعاد التقديم عليه (يُعترض عليه أو تُعاد دراسته دوريًا).
 */
export const RESUBMITTABLE_DECISION_RESULTS = ["rejected", "ineligible"] as const;
export const isResubmittableDecisionResult = (result: string | null | undefined): boolean =>
  Boolean(result && (RESUBMITTABLE_DECISION_RESULTS as readonly string[]).includes(result));
