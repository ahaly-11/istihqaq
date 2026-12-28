import { soleAdminMayResetTotp } from "@shared/permissions";
import type { RoundResultCategory } from "@shared/workflow/deliberation";
import type { DecisionResult } from "@shared/workflow/legacyState";
import { decisionVoteConsistency } from "@shared/workflow/votePolicy";

/**
 * فصل المهام وتعارض المصالح.
 * لا يتحقق الموظف من طلب قدّمه بنفسه، ولا يقرر فيه، ولا يقترح أو يعتمد منفعته.
 * ولا يراجع صاحب الاقتراح اقتراحه.
 */

export function applicantConflictError(
  actorUserId: number,
  applicantUserId: number
): string | null {
  if (actorUserId === applicantUserId) {
    return "لا يجوز لصاحب الطلب دراسة طلبه أو التحقق منه أو القرار فيه أو اعتماد منفعته. يلزم موظف آخر لا مصلحة له في الطلب.";
  }
  return null;
}

export function selfReviewError(
  actorUserId: number,
  creatorUserId: number | null | undefined
): string | null {
  if (creatorUserId !== null && creatorUserId !== undefined && actorUserId === creatorUserId) {
    return "لا يجوز لصاحب الاقتراح مراجعة اقتراحه. يلزم مراجع مستقل.";
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// قواعد فصل الواجبات الملزمة.
// دوال نقية تعيد سبب الرفض بالعربية أو null؛ يستدعيها الخادم في كل إجراء ويحوّل الرسالة إلى FORBIDDEN.
// الهوية المجهولة (null/undefined) لا تُعد تعارضًا، فالسجلات القديمة بلا منشئ لا تُغلق المسار.
// ---------------------------------------------------------------------------------------------

const sameUser = (actorUserId: number, other: number | null | undefined) =>
  other !== null && other !== undefined && actorUserId === other;

// ---------------------------------------------------------------------------------------------
// الاستثناءات المسماة لفريق صغير. قائمة مغلقة في الكود
// ولكل رمز اسم عربي بلا حرف لاتيني. الدالة النقية تأخذ scope اختياريًا في شقوقها القابلة وحدها: إن انطبق شق قابل وكان رمزه في allowed
// أضافت الرمز إلى used ومضت؛ والمستدعي بلا scope صارم كما كان. ولا يُستعمل الرمز إلا احتياطًا حين لا يوجد مستقل متاح، ويُسجَّل كل استعمال
// (server/domain/sodExceptions.ts). وكل ما سواها صلب لا يُخفف أبدًا.
// ---------------------------------------------------------------------------------------------

export const DECLARABLE_SOD_EXCEPTIONS = [
  "reopen_by_decision_party",
  "benefit_approver_reviewed",
  "benefit_approver_in_decision",
  "policy_publish_by_editor",
  "register_resolve_by_editor",
  "admin_self_roles",
  "admin_unenrolled_credential_reset",
  "appeal_reviewer_extended",
  "committee_membership_single_manager",
  "delegation_self_record",
  "escalation_self_answer",
] as const;
export type SodExceptionKey = (typeof DECLARABLE_SOD_EXCEPTIONS)[number];
export const isSodExceptionKey = (value: unknown): value is SodExceptionKey =>
  typeof value === "string" && (DECLARABLE_SOD_EXCEPTIONS as readonly string[]).includes(value);

export const SOD_EXCEPTION_LABELS_AR: Readonly<Record<SodExceptionKey, string>> = {
  reopen_by_decision_party: "إعادة فتح القرار ممن سجّله أو صوّت في جولته",
  benefit_approver_reviewed: "اعتماد المنفعة ممن راجع اقتراحها",
  benefit_approver_in_decision: "اعتماد المنفعة ممن سجّل قرار اللجنة أو صوّت في جولته",
  policy_publish_by_editor: "نشر نسخة السياسة ممن أنشأها أو حررها",
  register_resolve_by_editor: "حسم بند سجل القرارات أو تغيير حجبه ممن أنشأه أو حرره",
  admin_self_roles: "تعديل مدير النظام أدوار حسابه مع بقاء دور مدير النظام",
  admin_unenrolled_credential_reset: "إعادة مدير النظام بيانات دخول حساب جديد لم يُستعمل قط",
  appeal_reviewer_extended: "مراجعة الاعتراض ممن درس الطلب أو صوّت أو شارك في قرار سابق",
  committee_membership_single_manager: "منح عضوية اللجنة أو إنهاؤها بيد مدير واحد",
  delegation_self_record: "تسجيل صاحب الاعتماد تفويض المجلس الصادر له",
  escalation_self_answer: "إجابة مسؤول السياسة عن تصعيد رفعه",
};

/** allowed: الرموز المقبولة في هذا الاستدعاء؛ used: ما استُعمل فعلًا (تملؤه الدوال). */
export type SodExceptionScope = { allowed: ReadonlySet<SodExceptionKey>; used: SodExceptionKey[] };
export const sodExceptionScope = (
  allowed: readonly SodExceptionKey[] = DECLARABLE_SOD_EXCEPTIONS
): SodExceptionScope => ({ allowed: new Set(allowed), used: [] });
/** هل يُخفَّف الشق برمزه؟ إن نعم يُسجَّل الرمز في used مرة واحدة. */
function relaxedBy(scope: SodExceptionScope | undefined, key: SodExceptionKey): boolean {
  if (!scope || !scope.allowed.has(key)) return false;
  if (!scope.used.includes(key)) scope.used.push(key);
  return true;
}

export type ApplicationParties = { applicantUserId: number; submittedByUserId?: number | null };

/**
 * القاعدة 1 (صاحب الطلب لا يتعامل معه): لا صاحب الطلب ولا من أدخله بالنيابة يتحقق منه أو يدرسه
 * أو يقرر فيه أو يعيد فتحه أو يقترح منفعته أو يراجعها أو يعتمدها.
 */
export function applicationPartyConflictError(
  actorUserId: number,
  application: ApplicationParties
): string | null {
  const own = applicantConflictError(actorUserId, application.applicantUserId);
  if (own) return own;
  if (sameUser(actorUserId, application.submittedByUserId))
    return "لا يجوز لمن أدخل الطلب بالنيابة عن صاحبه أن يتحقق منه أو يدرسه أو يقرر فيه أو يتعامل مع منفعته. يلزم موظف آخر لا صلة له بالطلب.";
  return null;
}

/**
 * أحداث دراسة الحالة: من سجّل أيًا منها على الطلب «درسه» (تحقق أو توصية)، فلا يسجل قرار اللجنة فيه (القاعدة 2)،
 * ولو لم يكن آخر من أسند إليه الطلب (assignedCaseWorkerId يُكتب عند التحقق وإعادة قراءة السياسة فقط).
 */
export const LEGACY_CASEWORK_EVENT_TYPES = [
  "verified_data_updated",
  "casework_policy_applied",
  "case_fact_recorded",
  "case_evidence_requested",
  "case_evidence_reviewed",
  "case_document_reviewed",
  "case_task_created",
  "case_task_updated",
] as const;
/**
 * أحداث الدراسة الجديدة. أحداث البطاقات منها تطابق card.isCasework
 * (CASEWORK_TRANSITION_EVENT_TYPES في shared/workflow/transitions.ts)، واختبار عقد يفشل إن كتب إجراء casework.* حدثًا خارج القائمة.
 * الأحداث: household_linked وhousehold_member_ended وitem_removed وclaim_registered. وitems_decided (قرار اللجنة في البنود)
 * ليس منها، فكاتبه لا يصير «دارسًا».
 */
export const CASE_STUDY_EVENT_TYPES = [
  "verification_started",
  "completion_requested",
  "completion_extended",
  "resumed",
  "referred_to_committee",
  "verification_attempt_recorded",
  "judgment_recorded",
  "item_upserted",
  "household_member_upserted",
  "claim_reviewed",
  "case_document_uploaded",
  "household_linked",
  "household_member_ended",
  "item_removed",
  "claim_registered",
  "case_declarations_adopted",
] as const;
export const CASEWORK_EVENT_TYPES = [
  ...LEGACY_CASEWORK_EVENT_TYPES,
  ...CASE_STUDY_EVENT_TYPES,
] as const;
export type CaseworkEventType = (typeof CASEWORK_EVENT_TYPES)[number];

/**
 * «من درس الطلب» (caseworkActors للقاعدتين 2 و7): الباحث المسند، وفاعلو أحداث CASEWORK_EVENT_TYPES، وأعمدة الفاعلين المباشرة
 * (completion_requests.requestedByUserId، وverification_attempts.attemptedByUserId، ومنشئ توصية الحزمة deliberation_packages.recommendedByUserId،
 * ومسجل الحكم البشري human_judgments.recordedByUserId). يجمعها المستدعي من الجداول ويمررها هنا؛ النتيجة بلا تكرار ولا قيم فارغة.
 */
/**
 * طلب الاستكمال من مصدر decision_more_information (فرع طلب المعلومات في T20i) قرار لا دراسة: لا يُعد طالبه «دارسًا» للطلب،
 * وإلا مُنع الرئيس من القرار النهائي بعد الاستكمال. يستبعده كل من يقرأ completion_requests.requestedByUserId لـ caseworkActorsFrom.
 */
export const CASEWORK_EXCLUDED_COMPLETION_SOURCE = "decision_more_information" as const;
export function caseworkActorsFrom(sources: {
  assignedCaseWorkerId?: number | null;
  eventActorIds?: ReadonlyArray<number | null>;
  completionRequesterIds?: ReadonlyArray<number | null>;
  verificationAttemptActorIds?: ReadonlyArray<number | null>;
  packageRecommenderIds?: ReadonlyArray<number | null>;
  judgmentRecorderIds?: ReadonlyArray<number | null>;
}): number[] {
  const all = [
    sources.assignedCaseWorkerId,
    ...(sources.eventActorIds ?? []),
    ...(sources.completionRequesterIds ?? []),
    ...(sources.verificationAttemptActorIds ?? []),
    ...(sources.packageRecommenderIds ?? []),
    ...(sources.judgmentRecorderIds ?? []),
  ];
  return Array.from(new Set(all.filter((id): id is number => typeof id === "number")));
}

/**
 * القاعدة 2 (التوصية غير القرار): من يسجل قرار اللجنة ليس الباحث الذي درس الطلب. caseworkActors هو الباحث المسند
 * أو كل من قام بعمل دراسة على الطلب (CASEWORK_EVENT_TYPES)، فلا يكفي أن يضغط باحث آخر «تحقق» ليصبح الدارس الفعلي مقررًا.
 */
export function decisionByResearcherError(
  actorUserId: number,
  caseworkActors: number | null | undefined | readonly (number | null | undefined)[]
): string | null {
  const actors = Array.isArray(caseworkActors)
    ? caseworkActors
    : [caseworkActors as number | null | undefined];
  return actors.some(other => sameUser(actorUserId, other))
    ? "لا يجوز للباحث الذي درس الطلب أن يسجل قرار اللجنة فيه؛ التوصية منفصلة عن القرار. يسجله رئيس اللجنة أو غيره ممن لم يدرس الحالة."
    : null;
}

/**
 * القاعدة 3 (إعادة الفتح بيد غير صاحب القرار): من يعيد فتح القرار ليس من سجله.
 * الموسعة: ولا مصوّتًا في جولة القرار (الافتراض الأشد نفسه في القاعدة 8). الصيغة القديمة (رقم صاحب القرار وحده) باقية.
 */
export function reopenByDeciderError(
  actorUserId: number,
  decider:
    | number
    | null
    | undefined
    | {
        decidedByUserId: number | null | undefined;
        roundVoterIds?: ReadonlyArray<number | null | undefined>;
      },
  scope?: SodExceptionScope
): string | null {
  const context =
    decider !== null && typeof decider === "object"
      ? decider
      : { decidedByUserId: decider, roundVoterIds: [] };
  if (
    sameUser(actorUserId, context.decidedByUserId) &&
    !relaxedBy(scope, "reopen_by_decision_party")
  )
    return "لا يجوز لمن سجل القرار أن يعيد فتحه. يلزم صاحب اعتماد آخر غير صاحب القرار.";
  if (
    (context.roundVoterIds ?? []).some(voter => sameUser(actorUserId, voter)) &&
    !relaxedBy(scope, "reopen_by_decision_party")
  )
    return "لا يجوز لمن صوّت في جولة القرار أن يعيد فتحه. يلزم صاحب اعتماد آخر لم يقرر ولم يصوّت.";
  return null;
}

/**
 * decidedByUserId وroundVoterIds: لاعتماد T25 وحده. الاعتماد مراجعة صاحب الصلاحية لقرار اللجنة، فلا يعتمد المنفعة
 * من سجّل القرار ولا من صوّت في جولته (كل من صوّت ولو أُبطل صوته، بالافتراض الأشد نفسه في القاعدتين 3 و8). تخفيفه للّجان الصغيرة قرار
 * مطلوب.
 */
export type BenefitParties = {
  proposerUserId: number | null | undefined;
  reviewerUserId?: number | null;
  approverUserIds?: readonly number[];
  decidedByUserId?: number | null;
  roundVoterIds?: ReadonlyArray<number | null | undefined>;
};

/** القاعدة 4 (المنفعة بأشخاص مختلفين): المراجع غير المقترح. */
export function benefitReviewError(
  actorUserId: number,
  benefit: Pick<BenefitParties, "proposerUserId">
): string | null {
  return selfReviewError(actorUserId, benefit.proposerUserId);
}

/** القاعدة 4: المعتمد غير المقترح وغير المراجع، والمعتمدان شخصان مختلفان. وفي T25 ليس صاحب قرار اللجنة ولا مصوّتًا في جولته. */
export function benefitApprovalError(
  actorUserId: number,
  benefit: BenefitParties,
  scope?: SodExceptionScope
): string | null {
  if (sameUser(actorUserId, benefit.proposerUserId))
    return "لا يجوز لمقترح المنفعة اعتمادها. يلزم صاحب اعتماد مستقل.";
  if (
    sameUser(actorUserId, benefit.reviewerUserId) &&
    !relaxedBy(scope, "benefit_approver_reviewed")
  )
    return "لا يجوز لمن راجع اقتراح المنفعة اعتماده أيضًا. يلزم صاحب اعتماد لم يشارك في المراجعة.";
  if ((benefit.approverUserIds ?? []).includes(actorUserId))
    return "لا يجوز للمستخدم نفسه تسجيل الاعتمادين؛ يلزم اعتمادان من شخصين مختلفين.";
  if (
    sameUser(actorUserId, benefit.decidedByUserId) &&
    !relaxedBy(scope, "benefit_approver_in_decision")
  )
    return "لا يعتمد المنفعة من سجّل قرار اللجنة فيها؛ الاعتماد مراجعة مستقلة للقرار. يلزم صاحب اعتماد آخر.";
  if (
    listed(actorUserId, benefit.roundVoterIds) &&
    !relaxedBy(scope, "benefit_approver_in_decision")
  )
    return "لا يعتمد المنفعة من صوّت في جولة القرار؛ الاعتماد مراجعة مستقلة للقرار. يلزم صاحب اعتماد لم يقرر ولم يصوّت.";
  return null;
}

/** القاعدة 5 (المحرر غير الناشر): من ينشر نسخة السياسة ليس من أنشأها ولا من حررها آخر مرة. */
export function policyPublishError(
  actorUserId: number,
  version: { createdByUserId?: number | null; updatedByUserId?: number | null },
  scope?: SodExceptionScope
): string | null {
  if (
    (sameUser(actorUserId, version.createdByUserId) ||
      sameUser(actorUserId, version.updatedByUserId)) &&
    relaxedBy(scope, "policy_publish_by_editor")
  )
    return null;
  if (sameUser(actorUserId, version.createdByUserId))
    return "لا يجوز لمن أنشأ نسخة السياسة أن ينشرها. يعتمد نشرها صاحب اعتماد آخر.";
  if (sameUser(actorUserId, version.updatedByUserId))
    return "لا يجوز لمن حرر نسخة السياسة آخر مرة أن ينشرها. يعتمد نشرها صاحب اعتماد آخر.";
  return null;
}

/**
 * سجل القرارات: لا يحسم البند ولا يغيّر حجبه (resolve وsetBlocking) من أنشأه أو حرره آخر مرة، بدلالة القاعدة 5 نفسها.
 * البذور (createdByUserId = NULL) لا تُعد تعارضًا.
 */
export function decisionRegisterResolveError(
  actorUserId: number,
  item: { createdByUserId?: number | null; updatedByUserId?: number | null },
  scope?: SodExceptionScope
): string | null {
  if (
    (sameUser(actorUserId, item.updatedByUserId) || sameUser(actorUserId, item.createdByUserId)) &&
    relaxedBy(scope, "register_resolve_by_editor")
  )
    return null;
  if (sameUser(actorUserId, item.updatedByUserId))
    return "لا يجوز لمن حرر بند سجل القرارات آخر مرة أن يحسمه أو يغيّر حجبه. يحسمه صاحب اعتماد آخر.";
  if (sameUser(actorUserId, item.createdByUserId))
    return "لا يجوز لمن أنشأ بند سجل القرارات أن يحسمه أو يغيّر حجبه. يحسمه صاحب اعتماد آخر.";
  return null;
}

/** القاعدة 6: مدير النظام لا يغير أدوار حسابه ولا يعطله. */
export function selfAdministrationError(actorUserId: number, targetUserId: number): string | null {
  return actorUserId === targetUserId
    ? "لا يجوز لمدير النظام تغيير أدوار حسابه أو تعطيله. يلزم مدير نظام آخر."
    : null;
}

export const SELF_ROLES_KEEP_ADMIN_MESSAGE =
  "لا يزيل مدير النظام دور مدير النظام عن حسابه؛ يزيله مدير نظام آخر.";
/**
 * القاعدة 6 لتغيير الأدوار (admin_self_roles): المدير يعدّل أدوار حسابه بشرط بقاء system_admin ضمنها (شق صلب)، احتياطًا حين لا يوجد
 * مدير نظام آخر نشط. وبلا scope صارم كما كان. وsetDisabled على الحساب نفسه يبقى بـ selfAdministrationError صلبًا.
 */
export function selfRoleChangeError(
  actorUserId: number,
  targetUserId: number,
  roles: readonly string[],
  scope?: SodExceptionScope
): string | null {
  if (actorUserId !== targetUserId) return null;
  if (!roles.includes("system_admin")) return SELF_ROLES_KEEP_ADMIN_MESSAGE;
  return relaxedBy(scope, "admin_self_roles")
    ? null
    : selfAdministrationError(actorUserId, targetUserId);
}

/**
 * القاعدة 6: لا يُزال آخر مدير نظام نشط ولا يُعطَّل. activeSystemAdmins العدد الحالي قبل التغيير،
 * وtargetIsActiveSystemAdmin هل الحساب المستهدف منهم الآن، وremainsActiveSystemAdmin هل يبقى كذلك بعد التغيير.
 */
export function lastSystemAdminError(input: {
  activeSystemAdmins: number;
  targetIsActiveSystemAdmin: boolean;
  remainsActiveSystemAdmin: boolean;
}): string | null {
  if (!input.targetIsActiveSystemAdmin || input.remainsActiveSystemAdmin) return null;
  return input.activeSystemAdmins <= 1
    ? "لا يمكن إزالة آخر مدير نظام نشط أو تعطيله، وإلا تعذرت إدارة الحسابات. امنح الدور لحساب آخر أولًا."
    : null;
}

/**
 * القاعدة 6: إعادة تسجيل TOTP مع كلمة مرور مؤقتة تعود للمدير تمكّنه من الدخول باسم صاحب الحساب.
 * فلا يفعلها مدير النظام وحده لحساب يحمل دورًا يطّلع على الطلبات أو يقرر أو يعتمد أو يدقق أو يدير الحسابات؛
 * يتولاها مشغّل الخادم بأداة create-staff-user بعد التحقق من هوية صاحب الحساب. إعادة كلمة المرور وحدها تبقى متاحة
 * لأن تطبيق المصادقة المسجل يبقى شرطًا للدخول.
 */
/**
 * القاعدة 6: بعد أن يعيد مدير النظام تسجيل TOTP لحساب (مسموح لحساب مدخل بالنيابة فقط) قد يكون التطبيق المسجل للمدير نفسه،
 * فخفض أدوار حساب ذي صلاحيات إلى مدخل بالنيابة ثم إعادة TOTP ثم رفعها يمنح المدير هوية صاحبه. لذا لا تُمنح أدوار خارج
 * SOLE_ADMIN_TOTP_RESET_ROLES لحساب أعاد المدير تسجيل تطبيقه حتى يعيد مشغّل الخادم تجهيزه بأداة create-staff-user.
 */
export function elevationAfterAdminTotpResetError(input: {
  totpResetByAdmin: boolean;
  roles: readonly string[];
}): string | null {
  if (!input.totpResetByAdmin || soleAdminMayResetTotp(input.roles)) return null;
  return "أعاد مدير النظام تسجيل تطبيق المصادقة لهذا الحساب من شاشة الإدارة، فلا تُمنح له أدوار تطّلع على الطلبات أو تقرر أو تعتمد أو تدقق أو تدير الحسابات من هنا، وإلا أمكن الدخول باسم صاحبه. يعيد مشغّل الخادم تجهيز الحساب بأداة create-staff-user بعد التحقق من هوية صاحبه ثم تُمنح الأدوار.";
}

/**
 * admin_unenrolled_credential_reset: الاستثناء لحساب جديد لم يُستعمل قط، بشروط مجتمعة: لم يسجّل تطبيق
 * المصادقة ولا علامة إعادة عليه، ولا جلسة له قط (auth_sessions)، وكل أدواره الحالية منحها الفاعل نفسه، وأنشأه الفاعل نفسه من المنصة ولم
 * تتغير أدواره بعد إنشائه ولا أعادت أداة الخادم تجهيزه (createdByActorUnchanged، من سجل التدقيق الإلحاقي لا من عمود المانح القابل للغسل
 * بتبديل الدور وإعادته)؛ ولا يحمل auditor ولا system_admin. والمستدعي لا يكتب totpResetByAdminAt حين يُستعمل الرمز.
 */
export type CredentialResetConditions = {
  totpEverEnrolled: boolean;
  hasEverSignedIn: boolean;
  allRolesGrantedByActor: boolean;
  createdByActorUnchanged: boolean;
  scope?: SodExceptionScope;
};
export function privilegedTotpResetError(
  targetRoles: readonly string[],
  conditions?: CredentialResetConditions
): string | null {
  if (soleAdminMayResetTotp(targetRoles)) return null;
  const neverUsed =
    Boolean(conditions) &&
    !conditions!.totpEverEnrolled &&
    !conditions!.hasEverSignedIn &&
    conditions!.allRolesGrantedByActor &&
    conditions!.createdByActorUnchanged &&
    targetRoles.length > 0 &&
    !targetRoles.includes("auditor") &&
    !targetRoles.includes("system_admin");
  if (neverUsed && relaxedBy(conditions!.scope, "admin_unenrolled_credential_reset")) return null;
  return "لا يعيد مدير النظام وحده تسجيل تطبيق المصادقة لحساب يحمل دورًا يطّلع على الطلبات أو يقرر أو يعتمد أو يدقق أو يدير الحسابات، لأن ذلك يمكّنه من الدخول باسم صاحبه. أعد تهيئة كلمة المرور فقط، أو يتولى مشغّل الخادم إعادة تسجيل التطبيق بأداة create-staff-user بعد التحقق من هوية صاحب الحساب.";
}

// ---------------------------------------------------------------------------------------------
// القواعد 7 إلى 13: يستدعيها مسارا اللجنة والمنفعة من فحوص الدخول
// (server/workflow/entryChecks.ts: SOD_CHECKS وENTRY_CHECKS) ومن إجراءات اللجنة والحوكمة. دوال نقية: المستدعي يحمّل الصفوف ويمررها.
// ---------------------------------------------------------------------------------------------

/** وقت مرجعي سارٍ: effectiveFrom <= now وeffectiveTo إما فارغ أو بعد now (نصف مفتوح). */
const activeAt = (row: { effectiveFrom: Date; effectiveTo?: Date | null }, now: Date) =>
  row.effectiveFrom.getTime() <= now.getTime() &&
  (!row.effectiveTo || row.effectiveTo.getTime() > now.getTime());
const listed = (actorUserId: number, ids: ReadonlyArray<number | null | undefined> | undefined) =>
  (ids ?? []).some(id => sameUser(actorUserId, id));

/** سبب التنحي التلقائي (القاعدة 7): الطرف (القاعدة 1) أو من درس الطلب، وإلا null. يُكتب في deliberation_participants.recusal = auto. */
export type AutoRecusalReason = "party" | "caseworker";

export type VoterRecusalContext = {
  parties: ApplicationParties;
  /** caseworkActorsFrom(...) للطلب لحظة الفحص (عند الفتح، ثم لحظة كل صوت داخل القفل: T15 وT17). */
  caseworkActors: ReadonlyArray<number | null | undefined>;
  /** من سياسة التصويت المحلولة. true دائمًا حاليًا (إلغاؤه قرار مطلوب). */
  policy: { autoRecuseCaseworkers: boolean };
};

export function autoRecusalReason(
  actorUserId: number,
  context: VoterRecusalContext
): AutoRecusalReason | null {
  if (applicationPartyConflictError(actorUserId, context.parties)) return "party";
  // الشق الثاني افتراض آمن أشد: يبقى ساريًا ولو أُرسل false، حتى يُحسم في سجل القرارات.
  if (listed(actorUserId, context.caseworkActors)) return "caseworker";
  return null;
}

/**
 * القاعدة 7: تنحٍّ إلزامي تلقائي لصاحب الطلب ومدخله (امتداد القاعدة 1)، ولكل من درس الطلب (caseworkActors). يُحسب عند فتح الجولة
 * لكل عضو في memberSnapshot، ويُعاد حسابه لحظة التصويت داخل القفل (T15 وT17)، فلا يصوّت من درس الطلب أثناء الجولة.
 */
export function voterRecusalError(
  actorUserId: number,
  context: VoterRecusalContext
): string | null {
  const reason = autoRecusalReason(actorUserId, context);
  if (reason === "party") return "لا يصوّت صاحب الطلب ولا من أدخله بالنيابة عنه؛ تنحيه إلزامي.";
  if (reason === "caseworker") return "لا يصوّت من درس الطلب أو أوصى فيه؛ تنحيه إلزامي تلقائي.";
  return null;
}

/**
 * القاعدة 8: مراجع الاعتراض ليس صاحب القرار محل الاعتراض، ولا طرفًا، ولا
 * دارسًا، ولا مصوّتًا في الجولة المعترض عليها. والشقوق بعد الأول افتراض آمن أشد. وتشمل بالافتراض الأشد نفسه سلسلة القرار:
 *  - priorDeciderIds: أصحاب القرارات التي حلّ محلها القرار المعترض عليه (سلسلة supersedesDecisionId)، فمن قرر الأصل لا يراجع الاعتراض
 *    على بديله.
 *  - reopenerIds: من طلب أو نفّذ إعادة الفتح التي أنتجت القرار المعترض عليه (application_decision_reopenings.replacementDecisionId)،
 *    فمن أعاد الفتح شارك في إنتاج القرار.
 * المستدعي (server/workflow/appealReviewer.ts) يحمّل السياق من الاعتراض المفتوح، ويستعمله SOD_CHECKS.appeal_reviewer (T28 وT29)
 * ومستلمو appeal_reviewers (لا يصل إشعار الاعتراض إلى من يُمنع من مراجعته) وطابور appeals.queue.
 * التخفيف للّجان الصغيرة قرار مطلوب لا تخفيف صامت.
 */
export type AppealReviewerContext = {
  decidedByUserId: number | null | undefined;
  parties: ApplicationParties;
  caseworkActors: ReadonlyArray<number | null | undefined>;
  roundVoterIds: ReadonlyArray<number | null | undefined>;
  priorDeciderIds?: ReadonlyArray<number | null | undefined>;
  reopenerIds?: ReadonlyArray<number | null | undefined>;
  /** مراجعو الاعتراضات السابقة المغلقة على القرار نفسه أو سلسلته والفاصلون فيها. */
  priorAppealReviewerIds?: ReadonlyArray<number | null | undefined>;
};
export function appealReviewerError(
  actorUserId: number,
  context: AppealReviewerContext,
  scope?: SodExceptionScope
): string | null {
  if (sameUser(actorUserId, context.decidedByUserId))
    return "لا يراجع الاعتراض صاحب القرار المعترض عليه. يلزم صاحب اعتماد آخر.";
  const party = applicationPartyConflictError(actorUserId, context.parties);
  if (party) return party;
  // الشقوق الأشد تُخفف معًا احتياطًا (appeal_reviewer_extended)؛ صاحب القرار والطرف صلبان أعلاه.
  const extended = [
    context.caseworkActors,
    context.roundVoterIds,
    context.priorDeciderIds,
    context.reopenerIds,
    context.priorAppealReviewerIds,
  ].some(ids => listed(actorUserId, ids));
  if (extended && relaxedBy(scope, "appeal_reviewer_extended")) return null;
  if (listed(actorUserId, context.caseworkActors))
    return "لا يراجع الاعتراض من درس الطلب أو أوصى فيه.";
  if (listed(actorUserId, context.roundVoterIds))
    return "لا يراجع الاعتراض من صوّت في الجولة المعترض على قرارها.";
  if (listed(actorUserId, context.priorDeciderIds))
    return "لا يراجع الاعتراض من سجّل قرارًا سابقًا حلّ محله القرار المعترض عليه.";
  if (listed(actorUserId, context.reopenerIds))
    return "لا يراجع الاعتراض من أعاد فتح القرار الذي أنتج القرار المعترض عليه.";
  if (listed(actorUserId, context.priorAppealReviewerIds))
    return "لا يراجع الاعتراض من فصل في اعتراض سابق على القرار نفسه.";
  return null;
}

/**
 * توسيع «من درس الطلب»: مسجل الحكم البشري (casework.recordJudgment وescalateJudgment) ليس طرفًا في الطلب
 * (القاعدة 1)، ولا عضوًا غير متنحٍّ في لقطة جولة مفتوحة على الطلب (القاعدة 7 من جهة الدراسة). ومن سجّل حكمًا صار «دارسًا»
 * (human_judgments.recordedByUserId في caseworkActors)، فتمنعه القاعدتان 2 و7 من القرار والتصويت، والقاعدة 8 من مراجعة الاعتراض.
 * activeRoundMemberIds: أعضاء لقطة الجولة المفتوحة غير المتنحين (يحمّلها المستدعي؛ فارغة بلا جولة مفتوحة).
 */
export function judgmentRecorderError(
  actorUserId: number,
  context: {
    parties: ApplicationParties;
    activeRoundMemberIds: ReadonlyArray<number | null | undefined>;
  }
): string | null {
  const party = applicationPartyConflictError(actorUserId, context.parties);
  if (party) return party;
  if (listed(actorUserId, context.activeRoundMemberIds))
    return "أنت عضو غير متنحٍّ في جولة تصويت مفتوحة على هذا الطلب، فلا تسجل فيه حكمًا بشريًا. يسجله باحث لا يصوّت فيه.";
  return null;
}

/**
 * من يجيب عن تصعيد الحكم (casework.answerEscalation بصلاحية policy.edit) ليس
 * من صعّده (المراجعة الذاتية)، وليس طرفًا في الطلب. الجواب تفسير معتمد للسياسة لا حكم في الطلب، فلا يجعل المجيب «دارسًا».
 */
export function escalationAnswerError(
  actorUserId: number,
  context: { escalatedByUserId: number | null | undefined; parties: ApplicationParties },
  scope?: SodExceptionScope
): string | null {
  // الطرف صلب ويُفحص أولًا، فلا يمر طرفٌ بالاستثناء.
  const party = applicationPartyConflictError(actorUserId, context.parties);
  if (party) return party;
  if (
    sameUser(actorUserId, context.escalatedByUserId) &&
    !relaxedBy(scope, "escalation_self_answer")
  )
    return "لا يجيب عن التصعيد من رفعه؛ يجيب مسؤول سياسة آخر.";
  return null;
}

/** القاعدة 9: لا يرجّح متنحٍّ ولا غير الرئيس. التصرف الآمن لتنحي الرئيس إعادة العرض. */
export function castingVoteError(
  actorUserId: number,
  context: { recused: boolean; isChair: boolean }
): string | null {
  void actorUserId;
  if (!context.isChair) return "صوت الترجيح لرئيس الجولة وحده.";
  if (context.recused) return "الرئيس متنحٍّ في هذه الجولة، فلا يرجّح؛ يُعاد العرض.";
  return null;
}

/**
 * القاعدة 10 (ضابط تعويضي جزئي): لا يمنح أحد عضوية لنفسه ولا ينهيها، ولا يمنحها من منح الحساب دوره في user_roles
 * (roleGrantedByUserId: grantedByUserId لدور committee_member أو committee_chair المقابل للعضوية)، فمنح الدور ومنح العضوية شخصان.
 * ولا ينهي العضوية من يملك committee.session.manage في اللجنة نفسها (managesSessionsInCommittee: عضوية رئاسة سارية فيها).
 */
export function membershipGrantError(
  actorUserId: number,
  context: {
    memberUserId: number;
    roleGrantedByUserId: number | null | undefined;
    managesSessionsInCommittee: boolean;
    action?: "grant" | "end";
  },
  scope?: SodExceptionScope
): string | null {
  const action = context.action ?? "grant";
  const key = "committee_membership_single_manager" as const;
  // إنهاء المرء عضويته بنفسه يبقى صلبًا؛ والشقوق الثلاثة الأخرى قابلة احتياطًا.
  if (sameUser(actorUserId, context.memberUserId) && (action === "end" || !relaxedBy(scope, key)))
    return action === "grant"
      ? "لا يمنح أحد عضوية اللجنة لنفسه."
      : "لا ينهي أحد عضويته في اللجنة بنفسه؛ ينهيها صاحب اعتماد آخر.";
  if (
    action === "grant" &&
    sameUser(actorUserId, context.roleGrantedByUserId) &&
    !relaxedBy(scope, key)
  )
    return "من منح الحساب دور اللجنة لا يمنحه العضوية أيضًا؛ يلزم شخص ثانٍ.";
  if (action === "end" && context.managesSessionsInCommittee && !relaxedBy(scope, key))
    return "لا ينهي العضوية من يدير جولات اللجنة نفسها.";
  return null;
}

/** صف تفويض كما في authority_delegations (الأعمدة التي تحتاجها القاعدة 11). maxAmount نص decimal أو رقم. */
export type DelegationRecord = {
  id?: number;
  delegateUserId: number;
  grantedByUserId: number;
  scope: string;
  supportTypeId: number | null;
  maxAmount: string | number | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  revokedAt: Date | null;
};

/**
 * القاعدة 11 (منح التفويض): (أ) لا تفويض للنفس. (ب) لا تفويض دائري: لا يُمنح لمن منح المانحَ تفويضًا ساريًا بالنطاق نفسه
 * (activeDelegationsToActor: التفويضات السارية التي المفوَّض فيها هو المانح الحالي). (ج) المفوَّض يحمل approval_authority وليس طرفًا.
 * (د) documentReference إلزامي. والنطاق حاليًا exception_approval وحده (cap_override وurgent_path محجوزتان).
 * اشتراط شخصين للمنح قرار مطلوب؛ التصرف الآمن: منح فرد مع systemAuditEvents وإشعار بقية أصحاب الاعتماد.
 */
export const SELF_DELEGATION_LIMITS_MESSAGE =
  "تسجيل تفويض المجلس الصادر لك يشترط حدًا أعلى للمبلغ وتاريخ انتهاء من وثيقة المجلس نفسها.";
export function delegationGrantError(
  actorUserId: number,
  context: {
    delegateUserId: number;
    delegateRoles: readonly string[];
    delegateIsParty: boolean;
    activeDelegationsToActor: ReadonlyArray<Pick<DelegationRecord, "grantedByUserId" | "scope">>;
    documentReference: string | null | undefined;
    scope?: string;
    maxAmount?: number | string | null;
    effectiveTo?: Date | null;
  },
  exceptions?: SodExceptionScope
): string | null {
  const scope = context.scope ?? "exception_approval";
  if (scope !== "exception_approval")
    return "هذا النطاق محجوز ولا يُمنح في المرحلة الحالية؛ المتاح تفويض اعتماد الاستثناء وحده.";
  if (sameUser(actorUserId, context.delegateUserId)) {
    // delegation_self_record: الحد والأجل إلزاميان حين يُسجَّل التفويض للنفس، فلا يكون «بلا حد» (maxAmount NULL، القاعدة 11).
    if (!exceptions?.allowed.has("delegation_self_record")) return "لا يفوّض أحد نفسه.";
    const limited =
      context.maxAmount !== null &&
      context.maxAmount !== undefined &&
      context.maxAmount !== "" &&
      Boolean(context.effectiveTo);
    if (!limited) return SELF_DELEGATION_LIMITS_MESSAGE;
    relaxedBy(exceptions, "delegation_self_record");
  }
  if (
    context.activeDelegationsToActor.some(
      item => item.scope === scope && sameUser(context.delegateUserId, item.grantedByUserId)
    )
  )
    return "لا تفويض دائري: المفوَّض منحك تفويضًا ساريًا بالنطاق نفسه.";
  if (!context.delegateRoles.includes("approval_authority"))
    return "المفوَّض يجب أن يحمل دور صاحب الاعتماد وقت المنح.";
  if (context.delegateIsParty) return "لا يُفوَّض طرف في الطلب.";
  if (!context.documentReference || context.documentReference.trim().length === 0)
    return "مرجع قرار التفويض إلزامي.";
  return null;
}

export type DelegationUse = {
  scope: string;
  supportTypeId: number;
  amount: number | null;
  now: Date;
};

/**
 * استعمال التفويض (القاعدة 11، T20 لـ exception_approved وT29): التفويض يُحمَّل في الخادم، وللفاعل نفسه، وبالنطاق، وللمنتج أو لكل
 * المنتجات (NULL)، وبحد ≥ المبلغ (maxAmount NULL = بلا حد في التفويض؛ السقف يبقى مانعًا)، وسارٍ وغير ملغى. يعيد سبب الرفض أو null.
 * amount = null (مبلغ غير محدد) مع maxAmount غير فارغ مرفوض. فالمستدعي يمرر في T20 مبلغ الحزمة (recommendedAmount، وإلا tableAmount).
 */
export function delegationValidError(
  actorUserId: number,
  delegation: DelegationRecord | null | undefined,
  use: DelegationUse
): string | null {
  if (!delegation) return "لا يوجد تفويض سارٍ لك بهذا النطاق.";
  if (delegation.delegateUserId !== actorUserId) return "التفويض يخص مستخدمًا آخر.";
  if (delegation.scope !== use.scope) return "نطاق التفويض لا يطابق الإجراء.";
  if (delegation.supportTypeId !== null && delegation.supportTypeId !== use.supportTypeId)
    return "التفويض لمنتج آخر.";
  if (delegation.revokedAt) return "التفويض ملغى.";
  if (!activeAt(delegation, use.now)) return "التفويض غير سارٍ في هذا الوقت.";
  // القاعدة 11: «بحد ≥ المبلغ». مع حدٍّ في التفويض والمبلغ غير محدد لا يُثبت أن الحد يغطيه، فيُرفض.
  if (
    delegation.maxAmount !== null &&
    (use.amount === null || Number(delegation.maxAmount) < use.amount)
  )
    return use.amount === null
      ? "المبلغ غير محدد، وللتفويض حد أعلى لا يُثبت أنه يغطيه."
      : "المبلغ يتجاوز حد التفويض.";
  return null;
}
export const delegationValid = (
  actorUserId: number,
  delegation: DelegationRecord | null | undefined,
  use: DelegationUse
): boolean => delegationValidError(actorUserId, delegation, use) === null;
/** أول تفويض صالح للفاعل من قائمة محمّلة (الأحدث بداية أولًا)، أو null. */
export function findValidDelegation(
  actorUserId: number,
  delegations: readonly DelegationRecord[],
  use: DelegationUse
): DelegationRecord | null {
  return (
    [...delegations]
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())
      .find(item => delegationValid(actorUserId, item, use)) ?? null
  );
}

/** عضوية لجنة كما في committee_memberships (الأعمدة التي تحتاجها القاعدتان 10 و12). */
export type CommitteeMembershipRecord = {
  committeeId: number;
  userId: number;
  memberRole: "member" | "chair";
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

/** شق العضوية من القاعدة 12 (T20 وT20b وT21): عضوية رئاسة سارية في لجنة الجولة (أو لجنة السياسة لـ T21 بلا جولة). */
export function chairMembershipError(
  actorUserId: number,
  context: {
    committeeId: number;
    committeeMemberships: readonly CommitteeMembershipRecord[];
    now: Date;
  }
): string | null {
  const chair = context.committeeMemberships.some(
    item =>
      item.userId === actorUserId &&
      item.committeeId === context.committeeId &&
      item.memberRole === "chair" &&
      activeAt(item, context.now)
  );
  return chair
    ? null
    : "لا توجد لك عضوية رئاسة سارية في لجنة هذه الجولة؛ الصلاحية من الدور وحدها لا تكفي.";
}

/**
 * القاعدة 12: من يدير الجولة (T14 وT16 وT17 وT19 وrecordAttendance لغيره وtallyPreview) رئيس بعضوية سارية memberRole = chair في
 * round.committeeId، وليس طرفًا ولا دارسًا. رمز التوقف not_session_manager. committee.session.manage تأتي من الدور لا من العضوية.
 */
export function sessionManagerError(
  actorUserId: number,
  context: {
    round: { committeeId: number };
    committeeMemberships: readonly CommitteeMembershipRecord[];
    parties: ApplicationParties;
    caseworkActors: ReadonlyArray<number | null | undefined>;
    now: Date;
  }
): string | null {
  const membership = chairMembershipError(actorUserId, {
    committeeId: context.round.committeeId,
    committeeMemberships: context.committeeMemberships,
    now: context.now,
  });
  if (membership) return membership;
  if (applicationPartyConflictError(actorUserId, context.parties))
    return "لا يدير الجولة طرف في الطلب.";
  if (listed(actorUserId, context.caseworkActors))
    return "لا يدير الجولة من درس الطلب أو أوصى فيه.";
  return null;
}

/**
 * القاعدة 12 مع التنحي: الرئيس المتنحي في الجولة (declared بإفصاح، أو auto) لا يديرها ولا يعاين نتيجتها ولا يغيّر حضور غيره
 * ولا يغلقها ولا يعيدها للدراسة ولا يسجل قرارها (T20 وT20b وT21). التنحي عن الطلب لا يقتصر على صوته (القاعدة 9 وحدها تمنع الترجيح).
 * الافتراض الأشد حتى تحسم الجهة غيره: يدير الجولة ويسجل قرارها رئيس آخر.
 */
export const MANAGER_RECUSED_MESSAGE =
  "أفصحت بتعارض المصالح في هذه الجولة أو تنحيت عنها، فلا تديرها ولا تعاين نتيجتها ولا تسجل قرارها؛ يديرها رئيس آخر ويسجل قرارها.";
export function managerRecusalError(recusal: string | null | undefined): string | null {
  return recusal === "declared" || recusal === "auto" ? MANAGER_RECUSED_MESSAGE : null;
}

/**
 * القاعدة 13: القرار يتبع اتجاه التصويت في كل الأنماط. scoreMapped: نمط تحوّل فيه فئة التصويت إلى نقاط (scoreMapping في سياسة
 * التصويت المحلولة؛ score_threshold في v2). يعيد الرسالة أو null؛ ورمز التوقف وdecisionCode من decisionVoteConsistency.
 */
export function decisionMatchesVoteError(
  result: DecisionResult,
  category: RoundResultCategory | null | undefined,
  assessmentPattern: { scoreMapped: boolean }
): string | null {
  const consistency = decisionVoteConsistency(result, category, assessmentPattern);
  // decision_required (نمط النقاط مع unanimity_undetermined) ليس مخالفة لفصل الواجبات: يوقفه فحص الدخول decision_consistent_with_vote
  // بـ decision_required، لا FORBIDDEN decision_vote_mismatch (جدول نتيجة T16).
  if (consistency.ok || consistency.stop === "decision_required") return null;
  return consistency.messageAr;
}
