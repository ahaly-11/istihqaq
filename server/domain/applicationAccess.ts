import { and, eq, isNotNull, isNull, ne, or, type SQL } from "drizzle-orm";
import { supportApplications } from "../../drizzle/schema";
import { type Permission, type PermissionSubject, permissionsForRoles } from "@shared/permissions";
import {
  type ApplicationParties,
  applicantDocumentVisible,
  type ProjectionScope,
} from "@shared/workflow/projections";

/**
 * نطاق قراءة الطلبات (الاطلاع بقدر الحاجة). دوال نقية يستخدمها applications.details وreviewQueue
 * وcasework.overview والوصول إلى المرفقات، فلا يتكرر تعريف «من يرى ماذا» في كل موجّه.
 *   own        صاحب الطلب (application.read.own)                     → عرض المتقدم المنقّح
 *   submitted  من أدخله بالنيابة (application.read.submitted)         → عرض المتقدم المنقّح
 *   committee  حزمة اللجنة (application.read.committee)               → المُحال إليها أو المقرر فيه فقط (committeeCanSee)
 *   casework   الباحث (application.read.casework)                     → كل الطلبات
 *   all        صاحب الاعتماد والمدقق (application.read.all)            → كل الطلبات
 * مدير النظام لا يملك أيًا منها.
 * النطاق يحدد الإسقاط (shared/workflow/projections.ts)، لا «موظف أو متقدم» فقط: اللجنة لا تأخذ عرض الموظف
 * ولا تفتح من المرفقات إلا ما أدرجته حزمة جولة هي عضو في لقطتها بـ committeeViewable = true. والمرفق المرحلي
 * (staged) لا يراه الموظف ولا اللجنة حتى الإرسال النهائي، ولا يراه من جهة المتقدم إلا من رفعه؛ ومرفق الموظف (visibility='staff') لا يعود للمتقدم،
 * ولا ما رفعه غير طرفي الطلب وإن حمل visibility='applicant' (مرفقات الباحث قبل مرحلة الدراسة أخذت القيمة الافتراضية applicant في الترحيل 0017).
 */
export type ApplicationReadScope = "own" | "submitted" | "committee" | "casework" | "all";
export type StaffReadScope = Extract<ApplicationReadScope, "committee" | "casework" | "all">;

/**
 * deliberationStatus وcurrentDecisionId يحكمان نطاق اللجنة في مرحلة اللجنة (committeeCanSee). غيابهما (مستدعٍ لم يحملهما) = لا يرى الطلب
 * بنطاق اللجنة (الرفض الآمن)، ولا أثر لهما في بقية النطاقات.
 */
export type ApplicationAccessTarget = {
  applicantUserId: number;
  submittedByUserId?: number | null;
  state: string;
  deliberationStatus?: string | null;
  currentDecisionId?: number | null;
  requestStatus?: string | null;
  verificationStatus?: string | null;
  nonPresentationCandidate?: boolean;
};
export type AccessUser = NonNullable<PermissionSubject> & { id: number };

/**
 * ظهور الطلب للجنة في مرحلة اللجنة: المداولة ≠ not_required، أو للطلب قرار حالي
 * (currentDecisionId). يُحسب من المحاور لا من الحالة المشتقة (DECIDABLE_STATES وDECISION_LOCKED_STATES) في كل فحص قراءة وطابور: اللجنة لا ترى الطلب قبل الإحالة (T13)، ولا الطلب
 * المسحوب أو المغلق إداريًا قبلها، وترى ما قُرر فيه (ومنه قرار عدم العرض T21) لمراجعة القرارات وإعادة الفتح.
 */
export function committeeCanSee(
  application: Pick<ApplicationAccessTarget, "deliberationStatus" | "currentDecisionId">
): boolean {
  const deliberation = application.deliberationStatus;
  return (
    (typeof deliberation === "string" && deliberation !== "not_required") ||
    (application.currentDecisionId !== null && application.currentDecisionId !== undefined)
  );
}

/**
 * قرار عدم العرض (T21) يسجله صاحب decision.record (الرئيس) على طلب لم يُحل (المداولة not_required) لأن البوابة لا تبلغ الحد
 * فلا تصله الإحالة. فيرى الرئيس بنطاق اللجنة الطلب المقدَّم المكتمل التحقق الذي لم يُحل (مصدر T21 على المحاور) بشرط
 * nonPresentationCandidate: البوابة لا تبلغ الحد فعلًا على تقييم حديث، وعضوية رئاسة سارية، يحسبه المستدعي
 * nonPresentationAccess.ts. فلا يرى طلبًا فوق الحد لم يُحله الباحث بعد، ولا يكفي الدور. وعضو اللجنة (بلا decision.record) لا يرى شيئًا قبل الإحالة.
 */
export function awaitingNonPresentationDecision(
  application: Pick<
    ApplicationAccessTarget,
    "deliberationStatus" | "requestStatus" | "verificationStatus"
  >
): boolean {
  return (
    application.requestStatus === "submitted" &&
    application.verificationStatus === "complete" &&
    application.deliberationStatus === "not_required"
  );
}
export const holdsDecisionRecord = (user: PermissionSubject) =>
  Boolean(user && permissionsForRoles(user.roles).has("decision.record"));

/** هل يرى هذا المستخدم الطلب بنطاق اللجنة؟ committeeCanSee، ولصاحب decision.record معه مصدر T21 الفعلي (nonPresentationCandidate). */
export function committeeScopeCovers(
  user: PermissionSubject,
  application: ApplicationAccessTarget
): boolean {
  return (
    committeeCanSee(application) ||
    (holdsDecisionRecord(user) &&
      awaitingNonPresentationDecision(application) &&
      application.nonPresentationCandidate === true)
  );
}

/**
 * نظير committeeScopeCovers في SQL لطوابير اللجنة. بلا مستخدم: committeeCanSee وحدها (workflow.queue، وتبويباته لا تشمل not_required).
 * ومع صاحب decision.record: مجموعة أوسع تضم مرشحي T21 على المحاور، ويضيّقها المستدعي في الذاكرة بـ nonPresentationCandidateIds
 * (applications.reviewQueue)، لأن البوابة تُحسب من التقييم ونسخة السياسة لا من عمود.
 */
export function committeeVisibleCondition(user?: PermissionSubject): SQL {
  const visible = or(
    ne(supportApplications.deliberationStatus, "not_required"),
    isNotNull(supportApplications.currentDecisionId)
  )!;
  if (!user || !holdsDecisionRecord(user)) return visible;
  return or(
    visible,
    and(
      eq(supportApplications.requestStatus, "submitted"),
      eq(supportApplications.verificationStatus, "complete"),
      eq(supportApplications.deliberationStatus, "not_required")
    )
  )!;
}

const SCOPE_PERMISSION: Readonly<Record<ApplicationReadScope, Permission>> = {
  own: "application.read.own",
  submitted: "application.read.submitted",
  committee: "application.read.committee",
  casework: "application.read.casework",
  all: "application.read.all",
};
/** من الأوسع إلى الأضيق؛ الأوسع يحدد ما يُعرض من تفاصيل. */
const SCOPE_ORDER: readonly ApplicationReadScope[] = [
  "all",
  "casework",
  "committee",
  "submitted",
  "own",
];
const STAFF_SCOPES: readonly ApplicationReadScope[] = ["all", "casework", "committee"];

/** نطاقات القراءة التي تمنحها أدوار المستخدم، من الأوسع إلى الأضيق. */
export function applicationReadScopes(user: PermissionSubject): ApplicationReadScope[] {
  if (!user) return [];
  const granted = permissionsForRoles(user.roles);
  return SCOPE_ORDER.filter(scope => granted.has(SCOPE_PERMISSION[scope]));
}

export const isStaffReadScope = (
  scope: ApplicationReadScope | null | undefined
): scope is StaffReadScope => Boolean(scope && STAFF_SCOPES.includes(scope));

function scopeCovers(
  scope: ApplicationReadScope,
  user: AccessUser,
  application: ApplicationAccessTarget
): boolean {
  switch (scope) {
    case "all":
    case "casework":
      return true;
    case "committee":
      return committeeScopeCovers(user, application);
    case "submitted":
      return (
        application.submittedByUserId !== null &&
        application.submittedByUserId !== undefined &&
        application.submittedByUserId === user.id
      );
    case "own":
      return application.applicantUserId === user.id;
  }
}

/** طرف في الطلب: صاحبه أو من أدخله بالنيابة (القاعدة 1). */
export function isApplicationParty(
  userId: number,
  application: Pick<ApplicationAccessTarget, "applicantUserId" | "submittedByUserId">
): boolean {
  return (
    application.applicantUserId === userId ||
    (application.submittedByUserId !== null &&
      application.submittedByUserId !== undefined &&
      application.submittedByUserId === userId)
  );
}

/** شرط SQL لطوابير الموظفين: الطلبات التي ليس هذا المستخدم طرفًا فيها (نظير isApplicationParty). */
export function notPartyOf(userId: number): SQL {
  return and(
    ne(supportApplications.applicantUserId, userId),
    or(
      isNull(supportApplications.submittedByUserId),
      ne(supportApplications.submittedByUserId, userId)
    )
  )!;
}

/**
 * أوسع نطاق يتيح لهذا المستخدم قراءة هذا الطلب، أو null إن لم يجز له.
 * نطاق الموظف (committee/casework/all) يعني العرض الكامل، وown/submitted يعنيان عرض المتقدم المنقّح.
 * صفة الطرف تحدد الإسقاط: من هو صاحب الطلب أو مدخله لا يأخذ عرض الموظف لهذا الطلب وإن حمل دورًا للموظفين
 * (المدخل بالنيابة الباحث أو عضو اللجنة)، فلا يقرأ الملاحظات الداخلية عن طلب أدخله.
 */
export function applicationReadScope(
  user: AccessUser | null | undefined,
  application: ApplicationAccessTarget
): ApplicationReadScope | null {
  return applicationReadScopesFor(user, application)[0] ?? null;
}

export function canReadApplication(
  user: AccessUser | null | undefined,
  application: ApplicationAccessTarget
): boolean {
  return applicationReadScope(user, application) !== null;
}

/**
 * نطاق قائمة المراجعة: "all" و"casework" بلا تصفية بالحالة، و"committee" تقتصر على ما تراه اللجنة (committeeCanSee)،
 * وnull يعني أن المستخدم لا يملك قائمة مراجعة (FORBIDDEN).
 */
export function reviewQueueScope(user: PermissionSubject): StaffReadScope | null {
  return (applicationReadScopes(user).find(isStaffReadScope) as StaffReadScope | undefined) ?? null;
}

/** شرط ظهور الطلب في قائمة المراجعة لهذا النطاق؛ null يعني بلا تصفية (اللجنة بالمحاور لا بالحالة المشتقة). */
export function reviewQueueFilter(
  scope: StaffReadScope,
  user: PermissionSubject
): ((application: ApplicationAccessTarget) => boolean) | null {
  return scope === "committee" ? application => committeeScopeCovers(user, application) : null;
}

/** نوع العرض لكل نطاق: applicant للمتقدم ومدخله، وcommittee للجنة، وstaff للباحث وصاحب الاعتماد والمدقق. */
export type ApplicationView = "applicant" | "committee" | "staff";
export function applicationViewFor(scope: ApplicationReadScope): ApplicationView {
  if (scope === "own" || scope === "submitted") return "applicant";
  if (scope === "committee") return "committee";
  return "staff";
}
/** النطاق نفسه باسم نطاق الإسقاط (shared/workflow/projections.ts). */
export const projectionScopeFor = (scope: ApplicationReadScope): ProjectionScope => scope;

/**
 * كل نطاقات المستخدم التي تغطي هذا الطلب، من الأوسع إلى الأضيق. للطرف نطاقا الطرف وحدهما (own/submitted)، لا نطاقات الموظف،
 * فلا يختلف ما يعرضه details وtimeline وcasework.overview عما يفتحه storageProxy (canReadDocument).
 */
export function applicationReadScopesFor(
  user: AccessUser | null | undefined,
  application: ApplicationAccessTarget
): ApplicationReadScope[] {
  if (!user) return [];
  const party = isApplicationParty(user.id, application);
  return applicationReadScopes(user).filter(
    scope => (!party || !isStaffReadScope(scope)) && scopeCovers(scope, user, application)
  );
}

export type DocumentAccessTarget = {
  visibility?: "staff" | "applicant" | null;
  uploadState?: "staged" | "submitted" | null;
  documentType?: string | null;
  uploadedByUserId?: number | null;
};
/**
 * parties: طرفا الطلب (صاحبه والمدخل بالنيابة)، يلزمان نطاقي own/submitted، فبلاهما لا يُفتح شيء من جهة المتقدم.
 * committeeDocumentVisible: يحسبه المستدعي بـ loadCommitteeDocumentVisible (packageView.ts): المرفق مدرج
 * committeeViewable = true في حزمة جولة غير ملغاة للطلب، والفاعل في memberSnapshot لها. غيابه = لا يُفتح للجنة شيء (الرفض الآمن).
 */
export type DocumentAccessOptions = {
  committeeDocumentVisible?: boolean;
  parties?: ApplicationParties;
};

/**
 * هل يُفتح هذا المرفق في هذا النطاق؟ قائمة سماح: ما لم يُذكر صراحة لا يُفتح. own/submitted بقاعدة الإسقاط نفسها
 * (applicantDocumentVisible): visibility='applicant' صراحة، ورافعه صاحب الطلب أو مدخله، والمرحلي لرافعه وحده؛ فلا يختلف ما يعرضه
 * details عمّا يقدّمه storageProxy.
 */
export function documentVisibleInScope(
  scope: ApplicationReadScope,
  viewerUserId: number,
  document: DocumentAccessTarget,
  options: DocumentAccessOptions = {}
): boolean {
  const staged = document.uploadState === "staged";
  switch (scope) {
    case "own":
    case "submitted":
      return applicantDocumentVisible(document, options.parties, viewerUserId);
    case "casework":
    case "all":
      return !staged;
    case "committee":
      return !staged && options.committeeDocumentVisible === true;
  }
}

/** يقرأ المرفق إن غطى أحد نطاقات المستخدم الطلب وسمح بالمرفق (مدخل بالنيابة وعضو لجنة يفتح ما أدخله بنطاق المدخل). */
export function canReadDocument(
  user: AccessUser | null | undefined,
  application: ApplicationAccessTarget,
  document: DocumentAccessTarget,
  options: DocumentAccessOptions = {}
): boolean {
  if (!user) return false;
  const scoped: DocumentAccessOptions = {
    ...options,
    parties: {
      applicantUserId: application.applicantUserId,
      submittedByUserId: application.submittedByUserId ?? null,
    },
  };
  return applicationReadScopesFor(user, application).some(scope =>
    documentVisibleInScope(scope, user.id, document, scoped)
  );
}
