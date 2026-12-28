/**
 * رموز التوقف: قائمة مغلقة. لكل رمز مسؤول، ورسالة عربية للموظف، ورسالة آمنة للمتقدم إن لزمت.
 * المنفّذ يعيد الرموز كلها في TRPCError.cause (أولها هو الرسالة)، ويكتب آخر سبب حاجب في support_applications.stopReasonCode.
 * رسالة المتقدم لا تذكر التصويت ولا الباحث ولا رمزًا داخليًا، وتُعرض عبر deriveApplicantStatus أو قوالب الإشعارات فقط.
 */

export const STOP_REASON_OWNERS = [
  "applicant",
  "researcher",
  "operations",
  "policy_owner",
  "policy_officer",
  "committee_chair",
  "approval_authority",
  "appeal_reviewer",
  "user",
  "none",
] as const;
export type StopReasonOwner = (typeof STOP_REASON_OWNERS)[number];

type StopReasonDefinition = {
  owner: StopReasonOwner;
  staffMessageAr: string;
  applicantMessageAr?: string;
};

const defineStopReasons = <T extends Record<string, StopReasonDefinition>>(reasons: T) => reasons;

export const STOP_REASONS = defineStopReasons({
  missing_documents: {
    owner: "applicant",
    staffMessageAr: "ينقص الطلب مستندات مطلوبة، وطُلب استكمالها من المتقدم.",
    applicantMessageAr: "نحتاج منك مستندات لإكمال دراسة طلبك.",
  },
  missing_data: {
    owner: "applicant",
    staffMessageAr: "تنقص الطلب بيانات مطلوبة في نسخة السياسة.",
    applicantMessageAr: "أكمل بيانات طلبك ثم قدّمه.",
  },
  data_conflict: {
    owner: "researcher",
    staffMessageAr: "تعارض بين مصدرين بعد مطابقة الفترة. يحسمه الباحث بدليل.",
    applicantMessageAr: "قد نتواصل معك لتوضيح بعض البيانات.",
  },
  technical_failure: {
    owner: "researcher",
    staffMessageAr:
      "تعذر الوصول إلى مصدر التحقق. سجّل المحاولة واطلب بديلًا، ولا تحوّل التعذر إلى قيمة صفرية.",
  },
  out_of_scope: {
    owner: "researcher",
    staffMessageAr:
      "قيمة خارج الشرائح المنشورة أو إحالة منصوصة. تُدرس ثم تُحال إلى مسؤول السياسة إن لزم.",
  },
  evidence_pending: { owner: "researcher", staffMessageAr: "دليل مطلوب لم يُتحقق منه بعد." },
  open_mandatory_task: { owner: "researcher", staffMessageAr: "توجد مهمة دراسة ملزمة مفتوحة." },
  // رسائل الموظف بلا أرقام قواعد ولا رموز داخلية؛ الرمز يبقى في مفتاح السبب للتدقيق وحده.
  decision_required: {
    owner: "policy_owner",
    staffMessageAr: "الجزء المتأثر محجوب حتى يُحسم البند المرتبط به في سجل القرارات.",
  },
  policy_not_effective: {
    owner: "policy_officer",
    staffMessageAr: "لا توجد نسخة سياسة سارية للتاريخ المرجعي.",
    applicantMessageAr: "التقديم على هذا النوع من الدعم غير متاح حاليًا.",
  },
  intake_suspended: {
    owner: "policy_officer",
    staffMessageAr: "القبول موقوف على نسخة السياسة السارية.",
    applicantMessageAr: "التقديم على هذا النوع من الدعم موقوف مؤقتًا.",
  },
  version_changed: {
    owner: "applicant",
    staffMessageAr: "تغيرت نسخة السياسة منذ حفظ المسودة، فأعيد التحقق من البيانات عليها.",
    applicantMessageAr: "تحدّثت متطلبات هذا الدعم منذ حفظت طلبك. راجع البيانات المطلوبة ثم قدّمه.",
  },
  party_conflict: {
    owner: "none",
    staffMessageAr: "لا يتعامل صاحب الطلب أو من أدخله بالنيابة مع الطلب.",
  },
  sod_violation: { owner: "none", staffMessageAr: "يمنع فصل الواجبات هذا الإجراء على هذا الطلب." },
  recused: { owner: "none", staffMessageAr: "أنت متنحٍّ في هذه الجولة، فلا تصوّت فيها." },
  final_state_locked: {
    owner: "approval_authority",
    staffMessageAr: "صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة.",
    applicantMessageAr: "صدر قرار في طلبك، فلا تُقبل عليه تعديلات جديدة.",
  },
  reopening_required: {
    owner: "approval_authority",
    staffMessageAr: "يلزم إعادة فتح موثقة للقرار قبل هذا الإجراء.",
  },
  package_stale: {
    owner: "committee_chair",
    staffMessageAr:
      "تغيرت بيانات الطلب بعد تثبيت ملف العرض، فلا يُبنى عليه تصويت أو قرار. يلزم إحالة جديدة.",
  },
  quorum_not_met: {
    owner: "committee_chair",
    staffMessageAr: "لم يكتمل النصاب: الحاضرون غير المتنحين لا يبلغون أكثر من نصف أعضاء اللجنة.",
  },
  vote_incomplete: {
    owner: "committee_chair",
    staffMessageAr: "بقي حاضر مؤهل لم يصوّت، فلا تُحسب نتيجة.",
  },
  tie_no_casting: {
    owner: "committee_chair",
    staffMessageAr: "تعادلت الأصوات ولا ترجيح في السياسة، فيُعاد العرض.",
  },
  unanimity_undetermined: {
    owner: "committee_chair",
    staffMessageAr: "أساس الإجماع غير محسوم، فلا يُبنى قرار على الفئة حتى الحسم.",
  },
  no_eligible_voters: {
    owner: "committee_chair",
    staffMessageAr: "لا يوجد عضو حاضر مؤهل للتصويت بعد التنحي.",
  },
  membership_inactive: {
    owner: "committee_chair",
    staffMessageAr: "لا توجد عضوية سارية لك في لجنة هذه الجولة.",
  },
  presentation_gate_below: {
    owner: "researcher",
    staffMessageAr:
      "لا يبلغ الطلب حد العرض على اللجنة: نقاطه دون الحد ولو بأقصى نقاط التصويت، أو مبلغ نفقته دون الحد الأدنى في المعيار. يُستأنف بقرار عدم العرض.",
  },
  amount_exceeds_presented: {
    owner: "approval_authority",
    staffMessageAr: "المبلغ المقترح يتجاوز ما قررته اللجنة في الجولة.",
  },
  amount_below_minimum: {
    owner: "approval_authority",
    staffMessageAr: "المبلغ المقترح دون الحد الأدنى لاعتماد المنفعة في المعيار، فلا يُقترح.",
  },
  cap_exceeded: {
    owner: "approval_authority",
    staffMessageAr: "يتجاوز المجموع السقف المجمّع للأسرة والمنتج خلال 12 شهرًا.",
  },
  delegation_missing: {
    owner: "approval_authority",
    staffMessageAr: "لا يوجد تفويض سارٍ لك بهذا النطاق والمنتج والحد.",
  },
  appeal_window_closed: {
    owner: "none",
    staffMessageAr: "انتهت مهلة الاعتراض.",
    applicantMessageAr: "انتهت مهلة تقديم الاعتراض على هذا القرار.",
  },
  appeal_open: {
    owner: "appeal_reviewer",
    staffMessageAr: "يوجد اعتراض مفتوح على هذا الطلب.",
    applicantMessageAr: "اعتراضك قيد المراجعة.",
  },
  completion_timeout: {
    owner: "applicant",
    staffMessageAr: "انقضت مهلة الاستكمال بعد التذكيرين، فأُغلق الطلب إداريًا دون رفض.",
    applicantMessageAr: "أُغلق طلبك إداريًا لأن المطلوب لم يصل خلال المهلة، ولم يُرفض.",
  },
  state_conflict: {
    owner: "user",
    staffMessageAr: "تغيّر الطلب أثناء تنفيذ الإجراء. حدّث الصفحة ثم أعد المحاولة.",
    applicantMessageAr: "تغيّر طلبك أثناء تنفيذ الإجراء. حدّث الصفحة ثم أعد المحاولة.",
  },
  idempotency_conflict: {
    owner: "user",
    staffMessageAr: "أُرسل مفتاح منع التكرار نفسه بإجراء أو مدخل مختلف. أعد المحاولة من الشاشة.",
    applicantMessageAr: "تعذر تنفيذ الطلب المكرر. حدّث الصفحة ثم أعد المحاولة.",
  },
  decision_vote_mismatch: {
    owner: "committee_chair",
    staffMessageAr: "نتيجة القرار تخالف اتجاه تصويت اللجنة.",
  },
  not_session_manager: {
    owner: "committee_chair",
    staffMessageAr: "لا يدير الجولة إلا رئيس بعضوية سارية في لجنتها، ليس طرفًا ولا دارسًا.",
  },
  completion_open: { owner: "researcher", staffMessageAr: "يوجد طلب استكمال مفتوح يمنع القرار." },
  evidence_expired: {
    owner: "researcher",
    staffMessageAr: "مستند دخل تجاوز مدة صلاحيته، أو هوية منتهية وقت القرار.",
  },
  cap_scope_unresolved: {
    owner: "researcher",
    staffMessageAr: "لا أسرة مربوطة بالطلب، فلا يمكن فحص السقف المجمّع.",
  },
  unmapped_option: {
    owner: "policy_officer",
    staffMessageAr: "خيار في القاموس بلا ربط معتمد، فيُحال ولا يأخذ نقاطًا.",
  },
  disbursement_disabled: { owner: "none", staffMessageAr: "الصرف والتمويل غير مفعلين بعد." },
  // ── أسباب توقف الجولة ومدخلاتها، وتثبيت النسخة. ──
  round_not_open: {
    owner: "committee_chair",
    staffMessageAr: "الجولة ليست مفتوحة؛ أُغلقت أو أُلغيت. حدّث الصفحة.",
  },
  not_round_member: {
    owner: "none",
    staffMessageAr: "لست ضمن أعضاء هذه الجولة عند فتحها، فلا تشارك فيها.",
  },
  voter_not_present: {
    owner: "committee_chair",
    staffMessageAr: "لم يُسجَّل حضورك في الجولة، فلا يُقبل صوتك.",
  },
  disclosure_required: {
    owner: "none",
    staffMessageAr: "أفصح عن تعارض المصالح أولًا (لا أو نعم مع السبب)، ثم صوّت.",
  },
  disclosure_already_recorded: {
    owner: "none",
    staffMessageAr: "سُجّل إفصاحك في هذه الجولة من قبل، ولا يُعدَّل بعد تسجيله.",
  },
  attendance_locked_by_vote: {
    owner: "committee_chair",
    staffMessageAr: "لا يُغيَّر حضور عضو له صوت سارٍ إلى غير «حاضر».",
  },
  close_without_result_refused: {
    owner: "committee_chair",
    staffMessageAr: "الإغلاق دون نتيجة لا يُقبل إلا لتصويت غير مكتمل أو نصاب غير مكتمل.",
  },
  vote_policy_incomplete: {
    owner: "policy_officer",
    staffMessageAr: "طريقة التصويت في نسخة السياسة غير مكتملة، فلا تُفتح جولة.",
  },
  committee_empty: {
    owner: "approval_authority",
    staffMessageAr: "لا أعضاء سارون في اللجنة، فلا تُفتح جولة. يمنح صاحب الاعتماد العضويات أولًا.",
  },
  account_inactive: { owner: "none", staffMessageAr: "الحساب معطّل، فلا يُقبل منه صوت." },
  version_not_pinned: {
    owner: "researcher",
    staffMessageAr:
      "لم تُثبَّت نسخة السياسة للطلب بعد (قاعدة تاريخ الاكتمال)، فلا يُفتح تصويت قبل التثبيت.",
  },
  /** من رأى النتيجة لا يستطيع أن يغيّرها: قفل من رأى أعداد الأصوات في معاينة الجولة. */
  vote_locked_after_preview: {
    owner: "none",
    staffMessageAr:
      "رأيت أعداد الأصوات في معاينة هذه الجولة، فلا تُغيَّر بعدها بيدك الأصوات ولا الحضور، ولا تُعرض لك معاينة كاشفة ثانية. أغلق الجولة لتظهر النتيجة.",
  },
  // ── أسباب إعادة التقديم والأحكام البشرية وعلامة إيقاف المنحة. ──
  /** إعادة التقديم بعد الرفض بدليل جديد؛ بلا مستند جديد مرفق لا يُقبل الطلب المرتبط (applications.resubmit). */
  new_evidence_required: {
    owner: "applicant",
    staffMessageAr: "إعادة التقديم بعد الرفض تتطلب دليلًا جديدًا مرفقًا.",
    applicantMessageAr: "أرفق مستندًا جديدًا يوضح ما تغيّر منذ القرار السابق، ثم قدّم الطلب.",
  },
  /** لا يُعاد التقديم إلا على طلب محسوم بالرفض أو عدم الأهلية، مرة واحدة لكل طلب سابق، ومن طرفه. */
  resubmission_not_allowed: {
    owner: "applicant",
    staffMessageAr:
      "لا يُعاد التقديم إلا على طلب صدر فيه قرار بالرفض أو عدم الأهلية ولم يُعد تقديمه بعد.",
    applicantMessageAr:
      "لا يمكن إعادة التقديم على هذا الطلب. يمكنك تقديم طلب جديد أو الاعتراض ما دامت مهلته سارية.",
  },
  /** الحكم البشري بلا دليل حين تشترطه القاعدة (requiresEvidence) لا يُسجَّل (casework.recordJudgment). */
  judgment_evidence_required: {
    owner: "researcher",
    staffMessageAr: "هذا الحكم يشترط دليلًا مرفقًا بحسب القاعدة، فلا يُسجَّل بمبرر وحده.",
  },
  /** انقضت مدة الاستحقاق فرُفعت علامة إيقاف المنحة حتى تكتمل إعادة التحقق. الأهلية لا تتغير بانقضاء المدة. */
  grant_suspended: {
    owner: "researcher",
    staffMessageAr:
      "انقضت مدة الاستحقاق، فعُلّقت المنحة بعلامة إيقاف حتى تكتمل إعادة التحقق. الأهلية لا تتغير بانقضاء المدة.",
    applicantMessageAr: "حان موعد إعادة التحقق من بياناتك.",
  },
  // ── نقل الطلبات القائمة إلى النسخة التالية من البرنامج (server/workflow/versionMove.ts). ──
  /** نسخة الطلب موقوف قبولها بمصير «تُعاد الدراسة على النسخة التالية» ولم تسرِ نسخة تالية بعد: يستمر جمع الوقائع، ولا إحالة ولا تصويت ولا قرار. */
  awaiting_successor_version: {
    owner: "policy_officer",
    staffMessageAr:
      "ينتظر هذا الطلب النسخة الجديدة من البرنامج: أُوقف القبول على نسخته وقررت الجهة إعادة دراسة الطلبات القائمة على النسخة التالية. يمكنك متابعة جمع البيانات والمستندات، ولا يُحال الطلب إلى اللجنة ولا يُسجَّل فيه قرار حتى تسري النسخة الجديدة.",
    applicantMessageAr:
      "تراجع الجهة شروط هذا البرنامج، وستُستكمل دراسة طلبك بعد اعتماد الشروط الجديدة. لا تحتاج إلى أي إجراء الآن.",
  },
  /** سرت النسخة التالية ولم يُنقل الطلب إليها بعد (تنقله المهمة المجدولة خلال دقائق): لا يُقرأ بالنسخة القديمة. */
  version_move_pending: {
    owner: "operations",
    staffMessageAr:
      "سرت النسخة الجديدة من البرنامج، وينتقل إليها هذا الطلب خلال دقائق. أعد المحاولة بعد انتقاله.",
    applicantMessageAr:
      "تراجع الجهة شروط هذا البرنامج، وستُستكمل دراسة طلبك بعد اعتماد الشروط الجديدة. لا تحتاج إلى أي إجراء الآن.",
  },
  /** إضافة تشغيلية: فشل شرط «من» في البطاقة (الخطوة 3 في المنفّذ، BAD_REQUEST). */
  invalid_from_state: {
    owner: "user",
    staffMessageAr: "لا يسمح وضع الطلب الحالي بهذا الإجراء. حدّث الصفحة لترى الإجراءات المتاحة.",
    applicantMessageAr: "لا يسمح وضع طلبك الحالي بهذا الإجراء.",
  },
  /** إضافة تشغيلية: WORKFLOW_FREEZE=true. */
  workflow_frozen: {
    owner: "operations",
    staffMessageAr: "المنصة في وضع صيانة يمنع تغيير حالة الطلبات مؤقتًا. أعد المحاولة لاحقًا.",
    applicantMessageAr: "المنصة في صيانة قصيرة. أعد المحاولة لاحقًا.",
  },
});

export type StopReasonCode = keyof typeof STOP_REASONS;
export const STOP_REASON_CODES = Object.keys(STOP_REASONS) as StopReasonCode[];

export const isStopReasonCode = (value: unknown): value is StopReasonCode =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(STOP_REASONS, value);

/** أسباب «ناقص يُستكمل» (`missing_*`) التي تحقق الثابت I8 بلا طلب استكمال مفتوح. */
export const MISSING_STOP_REASONS = STOP_REASON_CODES.filter(code => code.startsWith("missing_"));
export const isMissingStopReason = (code: string | null | undefined): boolean =>
  Boolean(code && (MISSING_STOP_REASONS as string[]).includes(code));

/** رسالة الموظف، أو رسالة عامة لرمز غير معروف. */
export function stopReasonStaffMessage(code: string | null | undefined): string {
  return isStopReasonCode(code)
    ? STOP_REASONS[code].staffMessageAr
    : "توقف الإجراء لسبب يحتاج مراجعة.";
}

/** رسالة المتقدم الآمنة، أو null إن لم يكن للرمز ما يُعرض للمتقدم (فيرى العبارة المشتقة وحدها). */
export function stopReasonApplicantMessage(code: string | null | undefined): string | null {
  if (!isStopReasonCode(code)) return null;
  const definition: StopReasonDefinition = STOP_REASONS[code];
  return definition.applicantMessageAr ?? null;
}
