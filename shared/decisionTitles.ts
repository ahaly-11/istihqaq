/**
 * عناوين بنود سجل القرارات: المصدر الوحيد للعنوان، تقرؤه الواجهة وتقرؤه بذور server/domain/decisionRegister.ts.
 * الواجهة تعرض العنوان بدل الرمز، والرمز نفسه لا يظهر إلا لمن يملك audit.read (client/src/components/DecisionCode.tsx).
 */
export const DECISION_TITLES_AR: Readonly<Record<string, string>> = {
  "acceptance-threshold": "النقاط المطلوبة للقبول",
  "below-gate-handling": "من يقرر عدم العرض على اللجنة",
  "rent-presentation-gate": "شرط عرض طلبات الإيجار",
  "voting-rules": "قواعد التصويت العامة",
  "voting-unanimity-basis": "معنى الإجماع",
  "voting-abstention": "أثر الامتناع عن التصويت",
  "voting-recused-quorum": "العضو المتنحي والنصاب",
  "voting-council-size": "عدد أعضاء اللجنة المعتمد",
  "voting-incomplete": "إغلاق جولة لم يكتمل تصويتها",
  "voting-recused-chair": "تنحي الرئيس عند التعادل",
  "voting-casting-vote": "كيف يرجّح الرئيس",
  "voting-caseworker-recusal": "تصويت من درس الطلب",
  "voting-approval-link": "القرار المخالف للتصويت",
  "voting-more-info-tie": "التعادل على طلب معلومات إضافية",
  "committee-authority": "حدود قرار اللجنة",
  "material-change-definition": "التغيير الذي يعيد الطلب إلى اللجنة",
  "approval-independence": "من يعتمد المبلغ في اللجان الصغيرة",
  "delegation-two-person": "التفويض بموافقة شخص واحد",
  "household-concepts": "تعريف الأسرة والدخل",
  "income-government-support": "الدعم الحكومي ضمن دخل الأسرة",
  "choice-lists": "إجابة ليست في القائمة",
  "category-names": "الفئات المتقاربة في القوائم",
  "housing-mapping": "نقاط أنواع السكن",
  "health-scoring": "أكثر من حالة صحية في الأسرة",
  "nafaqa-minimum-amount": "أقل مبلغ للنفقة",
  "nafaqa-multiplier": "العدد الذي يُضرب فيه مبلغ النفقة",
  "rent-amount-basis": "حساب مبلغ الإيجار",
  "rent-cap": "حد أعلى لدعم الإيجار",
  "rent-half-order": "نصف الإيجار والحد الأعلى",
  "band-boundaries": "حدود الشرائح",
  "band-zero-dependents": "متقدم لا يعول أحدًا",
  "band-minimum-age": "متقدم أصغر من أول شريحة عمرية",
  "band-income-ceiling": "كسور الريال عند أعلى شريحة دخل",
  "age-calendar": "حساب العمر بالهجري أو الميلادي",
  "condition-reference-date": "اليوم الذي تُقاس إليه المدد",
  "condition-strength": "قوة شروط القوالب",
  "control-effects": "أثر الضوابط في القرار",
  "health-alternatives": "أسباب تعذّر العلاج",
  "health-wait-duration": "مدة انتظار العلاج",
  "cap-scope": "ما يدخل تحت سقف البرنامج",
  "cap-need-definition": "أكثر من حاجة في برنامج واحد",
  "cap-window": "بداية سنة السقف",
  "cap-override": "تجاوز السقف",
  "urgent-track-cap": "مسار عاجل للحالات الطارئة",
  "entitlement-duration": "مدة الدعم الشهري وتجديده",
  "other-program-durations": "مدة الدعم في البرامج الأخرى",
  "reapply-new-evidence": "ما يكفي لإعادة التقديم",
  "evidence-sources": "إثبات البيانات وصلاحية المستندات",
  "evidence-conflicts": "اختلاف مصدرين متساويين",
  "completion-and-appeal-terms": "مهل الاستكمال والاعتراض",
  "deadline-clock-start": "متى تبدأ المهلة",
  "deadline-extension": "تمديد المهلة",
  "reminder-timing": "موعد التذكير",
  "resume-window": "استئناف طلب أُغلق إداريًا",
  "appeal-late": "اعتراض بعد انتهاء المهلة",
  "appeal-by-proxy": "اعتراض بالنيابة",
  "withdrawal-limit": "آخر وقت لسحب الطلب",
  "withdrawal-by-proxy": "سحب الطلب بالنيابة",
  "privacy-and-retention": "الاطلاع على البيانات وحفظها",
  "hosting-model": "مكان تشغيل المنصة",
  "sign-in-method": "تسجيل الدخول",
  "disbursement-scope": "الصرف المالي",
  "caseworker-duties": "فصل التحقق عن التوصية",
  "sensitive-role-grants": "منح الأدوار الحساسة",
  "sms-notifications": "الإشعار برسائل الجوال",
};

/** حين يغيب البند من الخريطة (بند أضافه المسؤول بعد البذور): عبارة عامة لا تكشف رمزًا. */
export const UNKNOWN_DECISION_TITLE_AR = "بند في سجل القرارات";

export const decisionTitleAr = (code: string): string =>
  DECISION_TITLES_AR[code] ?? UNKNOWN_DECISION_TITLE_AR;

/** رمز بند داخل نص. تستعمله الاختبارات لإثبات أن نصًا يراه غير المدقق بلا رموز. */
export const DECISION_CODE_IN_TEXT = new RegExp(
  `(?<![\\w-])(?:${Object.keys(DECISION_TITLES_AR).join("|")})(?![\\w-])`
);
