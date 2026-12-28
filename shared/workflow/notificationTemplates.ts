/**
 * قوالب الإشعارات ورسائل الأحداث للمتقدم.
 * نصوص ثابتة بمتغيرات من قائمة مغلقة: رقم المرجع وأسماء البنود والمواعيد فقط. لا بيانات صحية ولا بنكية ولا مبالغ،
 * ولا نص ملاحظة موظف. المتغير الحر الوحيد applicantReasonAr: نص معدّ للمتقدم صراحة يعاينه الرئيس قبل الإرسال.
 * المفتاح `kind` يُحفظ في user_notifications.kind، و`audience` في user_notifications.audience.
 */

/** المتغيرات المسموحة في أي قالب. أي متغير خارجها يرفضه renderNotification واختبار العقد. */
export const TEMPLATE_VARIABLES = [
  "referenceLabel",
  "applicationId",
  "itemsAr",
  "dueAtAr",
  "appealDueAtAr",
  "applicantReasonAr",
  "statusHeadlineAr",
  "decisionCode",
  "ruleLabelAr",
  "rolesAr",
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];
/** المتغير النصي الحر الوحيد (يكتبه إنسان)، ولا يظهر إلا في القوالب التي تذكره بالاسم. */
export const FREE_TEXT_VARIABLES: readonly TemplateVariable[] = ["applicantReasonAr"];

export type NotificationAudience = "applicant" | "staff";

type TemplateDefinition = {
  audience: NotificationAudience;
  titleAr: string;
  bodyAr: string;
  variables: readonly TemplateVariable[];
  /** مسار داخلي نسبي فقط، بلا بيانات شخصية. */
  actionPath?: string;
  /** يجوز إرساله برسالة نصية عند تفعيل القناة (الاستكمال والتذكيرات والإغلاق والقرار فقط). */
  smsEligible: boolean;
};

const defineTemplates = <T extends Record<string, TemplateDefinition>>(templates: T) => templates;

export const NOTIFICATION_TEMPLATES = defineTemplates({
  // ── المتقدم ومدخل الطلب بالنيابة ──
  application_submitted: {
    audience: "applicant",
    titleAr: "استلمنا طلبك",
    bodyAr: "استلمنا طلبك ({referenceLabel}) وسنبدأ دراسته. يمكنك متابعة حالته من صفحة طلباتك.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  proxy_submitted_notice: {
    audience: "applicant",
    titleAr: "قُدّم طلب دعم باسمك",
    bodyAr:
      "قدّم طرف مخوّل طلب دعم بالنيابة عنك ({referenceLabel}). ادخل برقم جوالك لمتابعة الطلب، وتواصل مع فريق الدعم إن لم تكن على علم به.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  completion_requested: {
    audience: "applicant",
    titleAr: "نحتاج منك استكمال طلبك",
    bodyAr: "لإكمال دراسة طلبك ({referenceLabel}) نحتاج منك: {itemsAr}. آخر موعد {dueAtAr}.",
    variables: ["referenceLabel", "applicationId", "itemsAr", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: true,
  },
  completion_reminder_1: {
    audience: "applicant",
    titleAr: "تذكير: استكمال طلبك",
    bodyAr: "ما زلنا ننتظر منك ما يلزم لإكمال طلبك ({referenceLabel}). آخر موعد {dueAtAr}.",
    variables: ["referenceLabel", "applicationId", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: true,
  },
  completion_reminder_2: {
    audience: "applicant",
    titleAr: "تذكير أخير: استكمال طلبك",
    bodyAr:
      "يقترب آخر موعد لاستكمال طلبك ({referenceLabel}): {dueAtAr}. بعده يُغلق الطلب إداريًا دون رفض، ويمكنك طلب استئنافه.",
    variables: ["referenceLabel", "applicationId", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: true,
  },
  completion_extended: {
    audience: "applicant",
    titleAr: "مُدّدت مهلة استكمال طلبك",
    bodyAr: "مُدّدت مهلة استكمال طلبك ({referenceLabel}). آخر موعد الجديد {dueAtAr}.",
    variables: ["referenceLabel", "applicationId", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: false,
  },
  deadline_auto_extended: {
    audience: "applicant",
    titleAr: "مُدّدت مهلة استكمال طلبك",
    bodyAr: "تأخر إرسال التذكير إليك، فمُدّدت مهلة استكمال طلبك ({referenceLabel}) حتى {dueAtAr}.",
    variables: ["referenceLabel", "applicationId", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: false,
  },
  administratively_closed: {
    audience: "applicant",
    titleAr: "أُغلق طلبك إداريًا",
    bodyAr:
      "أُغلق طلبك ({referenceLabel}) إداريًا لأن المطلوب لم يصل خلال المهلة، ولم يُرفض. يمكنك طلب استئنافه من صفحة الطلب.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: true,
  },
  application_resumed: {
    audience: "applicant",
    titleAr: "استُؤنف طلبك",
    bodyAr: "استُؤنف طلبك ({referenceLabel}). نحتاج منك: {itemsAr}. آخر موعد {dueAtAr}.",
    variables: ["referenceLabel", "applicationId", "itemsAr", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: true,
  },
  application_withdrawn_notice: {
    audience: "applicant",
    titleAr: "سُحب طلب الدعم المقدَّم باسمك",
    bodyAr:
      "سحب مدخل الطلب بالنيابة طلبك ({referenceLabel}). تواصل مع فريق الدعم إن لم تكن على علم بذلك.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  applicant_status_changed: {
    audience: "applicant",
    titleAr: "تحدّث وضع طلبك",
    bodyAr: "تحدّث وضع طلبك ({referenceLabel}): {statusHeadlineAr}",
    variables: ["referenceLabel", "applicationId", "statusHeadlineAr"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  decision_recorded: {
    audience: "applicant",
    titleAr: "صدر قرار في طلبك",
    bodyAr: "صدر قرار في طلبك ({referenceLabel}): {applicantReasonAr}",
    variables: ["referenceLabel", "applicationId", "applicantReasonAr"],
    actionPath: "/application/{applicationId}",
    smsEligible: true,
  },
  /** قرار مع مهلة اعتراض (تبدأ من إرسال هذا الإشعار). */
  decision_recorded_appealable: {
    audience: "applicant",
    titleAr: "صدر قرار في طلبك",
    bodyAr:
      "صدر قرار في طلبك ({referenceLabel}): {applicantReasonAr} يحق لك الاعتراض حتى {appealDueAtAr}.",
    variables: ["referenceLabel", "applicationId", "applicantReasonAr", "appealDueAtAr"],
    actionPath: "/application/{applicationId}",
    smsEligible: true,
  },
  /** قرار مرحلي (T20i): بلا نص حر، لأن إجراء decide القديم لا يحمل applicantReasonAr الذي يعاينه الرئيس (يسجله T20). */
  decision_recorded_generic: {
    audience: "applicant",
    titleAr: "صدر قرار في طلبك",
    bodyAr: "صدر قرار في طلبك ({referenceLabel}). افتح الطلب لمعرفة النتيجة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: true,
  },
  /** طلب معلومات إضافية من اللجنة (T20b وفرع T20i): بلا سبب حر، ومعه البنود والموعد، فلكل طلب استكمال مهلة وإشعار يبين الناقص وكيفية تقديمه. */
  more_information_requested: {
    audience: "applicant",
    titleAr: "نحتاج معلومات إضافية لطلبك",
    bodyAr:
      "لإكمال دراسة طلبك ({referenceLabel}) نحتاج منك: {itemsAr}. آخر موعد {dueAtAr}. أرسلها من زر «أرسل المطلوب» في صفحة الطلب.",
    variables: ["referenceLabel", "applicationId", "itemsAr", "dueAtAr"],
    actionPath: "/application/{applicationId}/complete",
    smsEligible: true,
  },
  decision_reopened: {
    audience: "applicant",
    titleAr: "إعادة فتح مراجعة طلبك",
    bodyAr:
      "أُعيد فتح قرار طلبك ({referenceLabel}) للمراجعة الموثقة. لا يتغير القرار السابق قبل تسجيل قرار بديل.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  /** إشعار المستفيد الإلزامي حين يقدّم المدخل بالنيابة اعتراضًا باسمه (T27). */
  appeal_filed_notice: {
    audience: "applicant",
    titleAr: "قُدّم اعتراض باسمك",
    bodyAr:
      "قدّم مدخل الطلب بالنيابة اعتراضًا على قرار طلبك ({referenceLabel}). تواصل مع فريق الدعم إن لم تكن على علم به.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  /** نُقل الطلب الذي لم يُحسم إلى النسخة التالية من البرنامج بعد إيقاف القبول على نسخته (T31). */
  version_moved: {
    audience: "applicant",
    titleAr: "تحديث على طلبك",
    bodyAr:
      "اعتمدت الجهة شروطًا جديدة لهذا البرنامج، وسيُدرس طلبك ({referenceLabel}) عليها. قد نطلب منك بيانات أو مستندات إضافية.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  appeal_resolved: {
    audience: "applicant",
    titleAr: "فُصل في اعتراضك",
    bodyAr: "فُصل في اعتراضك على طلبك ({referenceLabel}): {applicantReasonAr}",
    variables: ["referenceLabel", "applicationId", "applicantReasonAr"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  // ── الموظفون ──
  new_application: {
    audience: "staff",
    titleAr: "طلب جديد بانتظار الدراسة",
    bodyAr: "وصل طلب جديد ({referenceLabel}) إلى طابور الدراسة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  completion_received: {
    audience: "staff",
    titleAr: "وصل استكمال طلب",
    bodyAr: "أرسل المتقدم ما طُلب منه في الطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  resume_requested: {
    audience: "staff",
    titleAr: "طلب استئناف طلب مغلق إداريًا",
    bodyAr: "طلب المتقدم استئناف الطلب ({referenceLabel}) بعد إغلاقه إداريًا.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  application_closed_staff: {
    audience: "staff",
    titleAr: "أُغلق طلب إداريًا",
    bodyAr: "أُغلق الطلب ({referenceLabel}) إداريًا بانقضاء مهلة الاستكمال بعد التذكيرين.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  application_withdrawn_staff: {
    audience: "staff",
    titleAr: "سُحب طلب",
    bodyAr: "سحب صاحب الطلب ({referenceLabel}) طلبه.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  decision_reopened_staff: {
    audience: "staff",
    titleAr: "أُعيد فتح قرار",
    bodyAr: "أُعيد فتح قرار الطلب ({referenceLabel}) للمراجعة الموثقة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  package_ready: {
    audience: "staff",
    titleAr: "طلب جاهز للعرض على اللجنة",
    bodyAr: "أُحيل الطلب ({referenceLabel}) إلى اللجنة بملف عرض ثابت.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/committee",
    smsEligible: false,
  },
  voting_opened: {
    audience: "staff",
    titleAr: "فُتح التصويت على طلب",
    bodyAr: "فُتحت جولة تصويت على الطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/committee",
    smsEligible: false,
  },
  round_needs_represent: {
    audience: "staff",
    titleAr: "طلب يحتاج إعادة عرض",
    bodyAr: "يحتاج الطلب ({referenceLabel}) إلى إعادة عرض على اللجنة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/committee",
    smsEligible: false,
  },
  decision_ready: {
    audience: "staff",
    titleAr: "اكتمل التصويت بانتظار القرار",
    bodyAr: "اكتمل التصويت على الطلب ({referenceLabel}) وينتظر تسجيل القرار.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  benefit_proposed: {
    audience: "staff",
    titleAr: "اقتراح منفعة بانتظار المراجعة",
    bodyAr: "اقتُرحت منفعة للطلب ({referenceLabel}) وتنتظر المراجعة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  benefit_reviewed: {
    audience: "staff",
    titleAr: "منفعة بانتظار الاعتماد",
    bodyAr: "روجع اقتراح منفعة الطلب ({referenceLabel}) وينتظر الاعتماد.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  benefit_returned: {
    audience: "staff",
    titleAr: "أُعيد اقتراح منفعة",
    bodyAr: "أُعيد اقتراح منفعة الطلب ({referenceLabel}) إلى المقترح مع السبب.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  benefit_rejected: {
    audience: "staff",
    titleAr: "رُفض اقتراح منفعة",
    bodyAr: "رُفض اقتراح منفعة الطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  appeal_filed: {
    audience: "staff",
    titleAr: "اعتراض جديد",
    bodyAr: "قُدّم اعتراض على قرار الطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/appeals",
    smsEligible: false,
  },
  /** T31: الطلب انتقل إلى النسخة الجديدة، فيعيد الباحث قراءة الشروط عليه. */
  version_moved_staff: {
    audience: "staff",
    titleAr: "طلب يحتاج دراسة على النسخة الجديدة",
    bodyAr:
      "انتقل الطلب ({referenceLabel}) إلى النسخة الجديدة من البرنامج. أعد قراءة الشروط عليه وأكمل ما تطلبه، ثم أحله من جديد إن لزم.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  reverification_due: {
    audience: "staff",
    titleAr: "حان موعد إعادة التحقق",
    bodyAr: "حان موعد إعادة التحقق للطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  // ── انقضاء الاستحقاق (T30) وتصعيد الحكم البشري. تصعيد مسؤول السياسة بلا مرجع طلب ولا بيانات. ──
  entitlement_ended_staff: {
    audience: "staff",
    titleAr: "انقضت مدة الاستحقاق",
    bodyAr:
      "انقضت مدة استحقاق الطلب ({referenceLabel}) وعُلّقت منحته حتى تكتمل إعادة التحقق. الأهلية لا تتغير بانقضاء المدة.",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  judgment_escalated: {
    audience: "staff",
    titleAr: "تصعيد حكم بشري يحتاج تفسيرًا معتمدًا",
    bodyAr: "طلب باحث تفسيرًا معتمدًا لحكم بشري لا يغطيه الإرشاد المنشور. راجع قائمة التصعيدات.",
    variables: [],
    actionPath: "/admin/escalations",
    smsEligible: false,
  },
  escalation_answered: {
    audience: "staff",
    titleAr: "أُجيب عن تصعيد حكم",
    bodyAr: "أجاب مسؤول السياسة عن تصعيد الحكم في الطلب ({referenceLabel}).",
    variables: ["referenceLabel", "applicationId"],
    actionPath: "/casework?applicationId={applicationId}",
    smsEligible: false,
  },
  register_resolved: {
    audience: "staff",
    titleAr: "حُسم بند في سجل القرارات",
    bodyAr: "حُسم البند {decisionCode} في سجل القرارات المؤسسية.",
    variables: ["decisionCode"],
    actionPath: "/admin/decisions",
    smsEligible: false,
  },
  // ── ضابط تعويضي: منح العضوية والتفويض وإنهاؤهما يُشعَر به بقية أصحاب الاعتماد. بلا أسماء. ──
  // ── استعمال استثناء معلن من فصل الواجبات ومنح دور حساس (sensitive-role-grants): بلا أسماء ولا نص حر. ruleLabelAr من SOD_EXCEPTION_LABELS_AR، وrolesAr من
  // ROLE_LABELS_AR (قائمتان مغلقتان). استثناء الطلب له قالب ذو مرجع، ولا يصل أي منهما إلى مدير النظام. ──
  sod_exception_used: {
    audience: "staff",
    titleAr: "استُعمل استثناء معلن من فصل الواجبات",
    bodyAr:
      "استُعمل الاستثناء المعلن «{ruleLabelAr}» إذ لم يوجد صاحب صلاحية مستقل متاح. التفاصيل في سجل التدقيق.",
    variables: ["ruleLabelAr"],
    smsEligible: false,
  },
  sod_exception_used_application: {
    audience: "staff",
    titleAr: "استُعمل استثناء معلن على طلب",
    bodyAr:
      "استُعمل الاستثناء المعلن «{ruleLabelAr}» في الطلب ({referenceLabel}) إذ لم يوجد صاحب صلاحية مستقل متاح.",
    variables: ["ruleLabelAr", "referenceLabel", "applicationId"],
    actionPath: "/application/{applicationId}",
    smsEligible: false,
  },
  sensitive_role_granted: {
    audience: "staff",
    titleAr: "مُنح دور حساس لحساب موظف",
    bodyAr:
      "مُنح حساب موظف دورًا يطّلع أو يقرر أو يعتمد أو يدقق أو يدير الحسابات: {rolesAr}. التفاصيل في سجل التدقيق.",
    variables: ["rolesAr"],
    smsEligible: false,
  },
  register_blocking_released: {
    audience: "staff",
    titleAr: "أُفرج عن بند في سجل القرارات",
    bodyAr:
      "صار البند {decisionCode} لا يحجب الأتمتة بقرار إداري مكتوب، ويبقى غير محسوم: يمضي الجزء المتأثر مسار دراسة بشرية.",
    variables: ["decisionCode"],
    actionPath: "/admin/decisions",
    smsEligible: false,
  },
  committee_membership_changed: {
    audience: "staff",
    titleAr: "تغيّرت عضوية في اللجنة",
    bodyAr: "سُجّل منح عضوية في اللجنة أو إنهاؤها. راجع سجل العضويات للتحقق منه.",
    variables: [],
    actionPath: "/admin/committee",
    smsEligible: false,
  },
  delegation_changed: {
    audience: "staff",
    titleAr: "تغيّر تفويض صلاحية",
    bodyAr: "سُجّل منح تفويض صلاحية أو إلغاؤه. راجع سجل التفويضات للتحقق منه.",
    variables: [],
    actionPath: "/admin/delegations",
    smsEligible: false,
  },
});

export type NotificationKind = keyof typeof NOTIFICATION_TEMPLATES;
export const NOTIFICATION_KINDS = Object.keys(NOTIFICATION_TEMPLATES) as NotificationKind[];

export type TemplateValues = Partial<Record<TemplateVariable, string | number>>;
export type RenderedNotification = {
  kind: NotificationKind;
  audience: NotificationAudience;
  title: string;
  body: string;
  actionPath: string | null;
};

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

/** المتغيرات المستعملة فعلًا في نص (عنوان أو متن أو مسار). */
export function placeholdersIn(text: string): string[] {
  return Array.from(text.matchAll(PLACEHOLDER), match => match[1]);
}

/**
 * يملأ القالب. يرفض متغيرًا غير معلن في القالب، ومتغيرًا مستعملًا بلا قيمة، فلا يخرج إشعار فيه «{…}» ولا نص لم يُقصد.
 * applicantReasonAr يُقص إلى 500 حرف.
 */
export function renderNotification(
  kind: NotificationKind,
  values: TemplateValues
): RenderedNotification {
  const template: TemplateDefinition = NOTIFICATION_TEMPLATES[kind];
  for (const key of Object.keys(values))
    if (!(template.variables as readonly string[]).includes(key))
      throw new Error(`متغير غير مسموح في القالب ${kind}: ${key}`);
  const fill = (text: string) =>
    text.replace(PLACEHOLDER, (_whole, name: string) => {
      const value = values[name as TemplateVariable];
      if (value === undefined || value === null || String(value).trim() === "")
        throw new Error(`قيمة ناقصة للمتغير ${name} في القالب ${kind}`);
      const text = String(value);
      return name === "applicantReasonAr" ? text.slice(0, 500) : text;
    });
  return {
    kind,
    audience: template.audience,
    title: fill(template.titleAr),
    body: fill(template.bodyAr),
    actionPath: template.actionPath ? fill(template.actionPath) : null,
  };
}

/** يأخذ من قيم متاحة (مجموعة أكبر) المتغيرات التي يعلنها القالب وحدها، فيمرر المنفّذ القيم كلها دون أن يرفضها renderNotification. */
export function pickTemplateValues(kind: NotificationKind, values: TemplateValues): TemplateValues {
  const declared = NOTIFICATION_TEMPLATES[kind].variables as readonly TemplateVariable[];
  return Object.fromEntries(
    declared
      .filter(name => values[name] !== undefined && values[name] !== null)
      .map(name => [name, values[name]])
  ) as TemplateValues;
}

/**
 * مفاتيح منع التكرار. الطول ≤ 160 (user_notifications.dedupeKey). القيد UNIQUE(dedupeKey) على الجدول كله، فكل مفتاح يحمل
 * المستلم (فلو غاب المستلم من المفتاح لوصل التذكير إلى المتقدم وسقط عن المدخل بالنيابة، ولوصل إشعار الفريق إلى أول باحث وحده).
 * مفتاح الانتقال لا يحمل النوع: مستخدم واحد لا يتلقى نوعين لحدث واحد (يفرضه recipientsMayOverlap واختبار العقد).
 */
export const dedupeKeys = {
  transition: (eventId: number, recipientUserId: number) => `t:${eventId}:${recipientUserId}`,
  reminder: (deadlineId: number, index: 1 | 2, recipientUserId: number) =>
    `deadline:${deadlineId}:r${index}:${recipientUserId}`,
  /** التمديد التلقائي لتأخر التذكير i (T08x): مرة واحدة لكل تذكير، ومنفصل عن مفتاح التذكير نفسه. */
  autoExtend: (deadlineId: number, index: 1 | 2, recipientUserId: number) =>
    `deadline:${deadlineId}:x${index}:${recipientUserId}`,
  expire: (deadlineId: number, recipientUserId: number) =>
    `deadline:${deadlineId}:expire:${recipientUserId}`,
  resume: (applicationId: number, riyadhDate: string, recipientUserId: number) =>
    `resume:${applicationId}:${riyadhDate}:${recipientUserId}`,
  periodic: (decisionId: number, recipientUserId: number) =>
    `periodic:${decisionId}:due:${recipientUserId}`,
  register: (code: string, eventId: number, recipientUserId: number) =>
    `register:${code}:${eventId}:${recipientUserId}`,
  /** إشعارات الحوكمة غير الانتقالية (العضويات والتفويضات) بمعرّف صف systemAuditEvents الذي سجّلها. */
  governance: (auditEventId: number, recipientUserId: number) =>
    `gov:${auditEventId}:${recipientUserId}`,
  /** التصعيد (q) وجوابه (a) غير انتقاليين، بمعرّف مهمة escalation. */
  escalation: (taskId: number, step: "q" | "a", recipientUserId: number) =>
    `esc:${taskId}:${step}:${recipientUserId}`,
  /** استعمال استثناء معلن، ومنح دور حساس، بمعرّف صف systemAuditEvents الذي سجّلهما. والإفراج بـ register (eventId). */
  sodException: (auditEventId: number, recipientUserId: number) =>
    `sod:${auditEventId}:${recipientUserId}`,
  sensitiveRole: (auditEventId: number, recipientUserId: number) =>
    `role:${auditEventId}:${recipientUserId}`,
} as const;

/** نطاق مفتاح منع التكرار لإشعارات خطوة واحدة (HandlerResult.dedupe)؛ يطابق card.outputs.dedupe. */
export type NotificationDedupeScope =
  | { scheme: "transition" }
  | { scheme: "deadline_reminder"; deadlineId: number; index: 1 | 2 }
  | { scheme: "deadline_auto_extend"; deadlineId: number; index: 1 | 2 }
  | { scheme: "deadline_expire"; deadlineId: number }
  | { scheme: "periodic"; decisionId: number };

/** المفتاح الذي يكتبه المنفّذ في user_notifications.dedupeKey (ثم INSERT IGNORE). */
export function notificationDedupeKey(
  scope: NotificationDedupeScope,
  target: { eventId: number; recipientUserId: number }
): string {
  switch (scope.scheme) {
    case "transition":
      return dedupeKeys.transition(target.eventId, target.recipientUserId);
    case "deadline_reminder":
      return dedupeKeys.reminder(scope.deadlineId, scope.index, target.recipientUserId);
    case "deadline_auto_extend":
      return dedupeKeys.autoExtend(scope.deadlineId, scope.index, target.recipientUserId);
    case "deadline_expire":
      return dedupeKeys.expire(scope.deadlineId, target.recipientUserId);
    case "periodic":
      return dedupeKeys.periodic(scope.decisionId, target.recipientUserId);
  }
}

/**
 * رسالة الحدث الآمنة للمتقدم (application_events.applicantMessage): نص من القالب لا من ملاحظة الموظف.
 * الأحداث خارج هذه القائمة تبقى visibility='staff'. تعبئة 0017 تستعمل نصي submitted وdecision_recorded تمامًا.
 */
export const APPLICANT_EVENT_MESSAGES = {
  submitted: "استلمنا طلبك.",
  decision_recorded: "صدر قرار في طلبك. افتح الطلب لمعرفة النتيجة.",
  completion_requested: "طلبنا منك استكمال بعض المستندات أو المعلومات.",
  completion_provided: "استلمنا ما أرسلته لاستكمال طلبك.",
  administratively_closed: "أُغلق طلبك إداريًا لانقضاء مهلة الاستكمال، ولم يُرفض.",
  resumed: "استُؤنف طلبك.",
  withdrawn: "سُحب الطلب.",
  decision_reopened: "أُعيد فتح قرار طلبك للمراجعة الموثقة.",
  appeal_filed: "استلمنا اعتراضك.",
  appeal_resolved: "فُصل في اعتراضك.",
  /** T31: انتقل الطلب إلى النسخة الجديدة من البرنامج. */
  version_moved: "اعتمدت الجهة شروطًا جديدة لهذا البرنامج، وتُستكمل دراسة طلبك عليها.",
} as const;
export type ApplicantVisibleEventType = keyof typeof APPLICANT_EVENT_MESSAGES;
export const isApplicantVisibleEventType = (
  eventType: string
): eventType is ApplicantVisibleEventType =>
  Object.prototype.hasOwnProperty.call(APPLICANT_EVENT_MESSAGES, eventType);
