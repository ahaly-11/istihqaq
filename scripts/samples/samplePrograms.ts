/**
 * حقول ستة برامج دعم نموذجية (بيانات فقط، بلا منطق): النفقة الشهرية، الإيجار، سداد الديون، الترميم، العلاج، الإعانة الطارئة.
 *
 * البرامج الستة أمثلة عامة تصلح تجربةً لأي جهة خيرية. لكل حقل: مفتاح قاموس واسم عربي ونوع إجابة وخيارات وقسم ومرحلة
 * (المتقدم أو المراجعة) وبطاقة تحدد الحساسية والتعبئة المسبقة.
 *
 * المفاتيح الستة للبرامج (nafaqa وrent وdebts وrenovation وhealth وemergency) ترتبط بالقوالب العامة في المنصة، وبعض مفاتيح الحقول
 * تقرؤها قواعد تلك القوالب فلا تُغيَّر: monthlyIncome وdependents وage وhousingOwnership وhealthStatus وcommitteeVote في النفقة والإيجار،
 * وsocialSecurityBeneficiary وdebtStartDate وownedPrimaryHome وincidentInsurable وinsuranceValidAtIncident
 * في الديون والترميم والعلاج والطوارئ، وannualContractRent في الإيجار.
 *
 * ما يسجله الباحث بعد التحقق (مرحلة المراجعة) ليس سؤالًا للمتقدم، ولا يُشتق من إجاباته.
 * عدد أفراد الأسرة (familySize) غير عدد المعالين (dependents): الأول في الديون والترميم والعلاج والطوارئ، والثاني في النفقة والإيجار.
 */
import type { AnswerType, FieldCard, ShowWhen } from "../../shared/rules/programFields";
import { deriveFieldKind } from "../../server/domain/fieldDictionary";

export const SAMPLE_PRODUCTS = [
  "nafaqa",
  "rent",
  "debts",
  "renovation",
  "health",
  "emergency",
] as const;
export type SampleProduct = (typeof SAMPLE_PRODUCTS)[number];

export type SampleOption = {
  readonly id: string;
  readonly labelAr: string;
  readonly isOther?: true;
  /** خيار معدود: يُسأل عن عدده (مثل المكيفات). */
  readonly countable?: true;
};

export type SampleCard = FieldCard & {
  readonly sensitivity: "normal" | "personal" | "sensitive";
  readonly prefillable: boolean;
};

export type SamplePackField = {
  /** مفتاح القاموس، وهو معرّف الحقل في نموذج الحقول. */
  readonly key: string;
  readonly labelAr: string;
  readonly answerType: AnswerType;
  readonly stage: "applicant" | "review";
  readonly required: boolean;
  readonly sectionAr: string;
  readonly options?: readonly SampleOption[];
  readonly showWhen?: ShowWhen;
  readonly unit?: "SAR" | "count" | "years";
  readonly min?: number;
  readonly precision?: number;
  readonly card: SampleCard;
};

export type SamplePack = {
  readonly product: SampleProduct;
  readonly fields: readonly SamplePackField[];
  readonly requiredDocuments: ReadonlyArray<{ id: string; label: string }>;
};

// ── المفاهيم (تعريف القاموس: واحد لكل مفتاح، يُشارك بين البرامج) ─────────────────────────────────────────────────────

type Concept = {
  key: string;
  nameAr: string;
  descriptionAr: string;
  answerType: AnswerType;
  defaultStage: "applicant" | "review";
  options?: readonly SampleOption[];
  unit?: "SAR" | "count" | "years";
  unitLabel?: string;
  min?: number;
  precision?: number;
  sensitivity: SampleCard["sensitivity"];
  prefillable: boolean;
  purposeAr: string;
};

const YES_NO: readonly SampleOption[] = [
  { id: "yes", labelAr: "نعم" },
  { id: "no", labelAr: "لا" },
];

/** البرامج التي قد تكون الأسرة استفادت منها لدى الجهة. */
const PRIOR_BENEFIT_OPTIONS: readonly SampleOption[] = [
  { id: "monthly_support", labelAr: "نفقة شهرية" },
  { id: "rent_support", labelAr: "مساعدة في الإيجار" },
  { id: "debt_support", labelAr: "سداد دين" },
  { id: "renovation_support", labelAr: "ترميم أو أجهزة منزلية" },
  { id: "health_support", labelAr: "مساعدة علاجية" },
  { id: "emergency_support", labelAr: "إعانة طارئة" },
  { id: "other_support", labelAr: "برنامج آخر" },
  { id: "none", labelAr: "لم أستفد سابقًا" },
];

const DEBT_STATUS_OPTIONS: readonly SampleOption[] = [
  { id: "no_debt", labelAr: "لا يوجد دين" },
  { id: "regular", labelAr: "أسدد الأقساط بانتظام" },
  { id: "defaulted", labelAr: "متعثر عن السداد" },
];

const DEBT_TYPE_OPTIONS: readonly SampleOption[] = [
  { id: "consumer_goods", labelAr: "مشتريات منزلية بالتقسيط" },
  { id: "medical", labelAr: "فواتير علاج" },
  { id: "housing_arrears", labelAr: "متأخرات سكن" },
  { id: "personal_loan", labelAr: "قرض شخصي" },
  { id: "other", labelAr: "دين آخر", isOther: true },
];

const CREDITOR_CATEGORY_OPTIONS: readonly SampleOption[] = [
  { id: "bank", labelAr: "بنك" },
  { id: "finance_company", labelAr: "شركة تمويل" },
  { id: "retailer", labelAr: "متجر أو شركة تقسيط" },
  { id: "healthcare_provider", labelAr: "مستشفى أو مركز طبي" },
  { id: "individual", labelAr: "فرد" },
  { id: "other", labelAr: "جهة أخرى", isOther: true },
];

/** بنود ترميم المنزل وتجهيزه؛ المكيفات والثلاجات والغسالات يُسأل عن عددها. */
const RENOVATION_OPTIONS: readonly SampleOption[] = [
  { id: "structural_repair", labelAr: "إصلاح شقوق أو تصدعات في المبنى" },
  { id: "roof_waterproofing", labelAr: "عزل السقف ومعالجة التسرب" },
  { id: "plumbing", labelAr: "سباكة وصرف" },
  { id: "electrical_wiring", labelAr: "أسلاك وتمديدات كهربائية" },
  { id: "flooring_painting", labelAr: "أرضيات ودهان" },
  { id: "doors_windows", labelAr: "أبواب ونوافذ" },
  { id: "kitchen_bathroom", labelAr: "تجهيز المطبخ أو دورة المياه" },
  { id: "air_conditioners", labelAr: "مكيفات", countable: true },
  { id: "refrigerators", labelAr: "ثلاجات", countable: true },
  { id: "washing_machines", labelAr: "غسالات", countable: true },
  { id: "furniture", labelAr: "أثاث" },
  { id: "other", labelAr: "بند آخر", isOther: true },
];

const CONDITION_CATEGORY_OPTIONS: readonly SampleOption[] = [
  { id: "surgery", labelAr: "عملية جراحية" },
  { id: "chronic_treatment", labelAr: "علاج مرض مزمن" },
  { id: "medication", labelAr: "أدوية" },
  { id: "medical_devices", labelAr: "أجهزة أو مستلزمات طبية" },
  { id: "rehabilitation", labelAr: "علاج طبيعي وتأهيل" },
  { id: "dental", labelAr: "علاج أسنان" },
  { id: "other", labelAr: "حالة أخرى", isOther: true },
];

const INCIDENT_OPTIONS: readonly SampleOption[] = [
  { id: "fire", labelAr: "حريق" },
  { id: "flood", labelAr: "سيول أو تسرب مياه" },
  { id: "traffic_accident", labelAr: "حادث سير" },
  { id: "building_damage", labelAr: "تصدع أو انهيار في المنزل" },
  { id: "theft", labelAr: "سرقة" },
  { id: "other", labelAr: "حادث آخر", isOther: true },
];

/** معرّفات خيارات الملكية والصحة في النفقة هي معرّفات شرائح قالب النفقة نفسه، فلا تُغيَّر. */
const HOUSING_OWNERSHIP_OPTIONS: readonly SampleOption[] = [
  { id: "rent", labelAr: "إيجار" },
  { id: "installment", labelAr: "مشترى بالتقسيط" },
  { id: "owned", labelAr: "ملك" },
];

const HEALTH_STATUS_OPTIONS: readonly SampleOption[] = [
  { id: "disability", labelAr: "إعاقة" },
  { id: "chronic", labelAr: "مرض مزمن" },
  { id: "healthy", labelAr: "سليم" },
];

/** معرّف خيار القاموس يبدأ بحرف لاتيني صغير، فمعرّفات شرائح الأسرة تبدأ بـ size. */
const FAMILY_SIZE_OPTIONS: readonly SampleOption[] = [
  { id: "size_1_2", labelAr: "من 1 إلى 2" },
  { id: "size_3_4", labelAr: "من 3 إلى 4" },
  { id: "size_5_6", labelAr: "من 5 إلى 6" },
  { id: "size_7_8", labelAr: "من 7 إلى 8" },
  { id: "size_9_plus", labelAr: "9 فأكثر" },
];

const MARITAL_STATUS_OPTIONS: readonly SampleOption[] = [
  { id: "single", labelAr: "أعزب أو عزباء" },
  { id: "married", labelAr: "متزوج أو متزوجة" },
  { id: "divorced", labelAr: "مطلق أو مطلقة" },
  { id: "widowed", labelAr: "أرمل أو أرملة" },
];

const EMPLOYMENT_OPTIONS: readonly SampleOption[] = [
  { id: "employed_full", labelAr: "موظف بدوام كامل" },
  { id: "employed_part", labelAr: "موظف بدوام جزئي" },
  { id: "self_employed", labelAr: "عمل حر أو أجر يومي" },
  { id: "job_seeker", labelAr: "باحث عن عمل" },
  { id: "retired", labelAr: "متقاعد" },
  { id: "unable_to_work", labelAr: "غير قادر على العمل" },
  { id: "other", labelAr: "حالة أخرى", isOther: true },
];

const CITY_OPTIONS: readonly SampleOption[] = [
  { id: "riyadh", labelAr: "الرياض" },
  { id: "makkah", labelAr: "مكة المكرمة" },
  { id: "jeddah", labelAr: "جدة" },
  { id: "madinah", labelAr: "المدينة المنورة" },
  { id: "dammam", labelAr: "الدمام" },
  { id: "abha", labelAr: "أبها" },
  { id: "tabuk", labelAr: "تبوك" },
  { id: "other", labelAr: "مدينة أخرى", isOther: true },
];

const HOUSING_STATUS_OPTIONS: readonly SampleOption[] = [
  { id: "rent", labelAr: "مستأجر" },
  { id: "owned", labelAr: "ملك" },
  { id: "family_home", labelAr: "سكن مع الأهل" },
  { id: "employer_housing", labelAr: "سكن توفره جهة العمل" },
  { id: "charity_housing", labelAr: "سكن خيري" },
  { id: "other", labelAr: "وضع آخر", isOther: true },
];

const HOUSEHOLD_HEALTH_OPTIONS: readonly SampleOption[] = [
  { id: "healthy", labelAr: "جميع أفراد الأسرة بصحة جيدة" },
  { id: "chronic_illness", labelAr: "مرض مزمن لدى أحد أفراد الأسرة" },
  { id: "disability", labelAr: "إعاقة لدى أحد أفراد الأسرة" },
];

const CONCEPTS = {
  nationalId: {
    key: "nationalId",
    nameAr: "رقم الهوية الوطنية",
    descriptionAr: "رقم الهوية الوطنية للمتقدم، ويُستعمل لربط طلبات الأسرة الواحدة ببعضها.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "مطابقة المتقدم وأسرته بين الطلبات.",
  },
  monthlyIncome: {
    key: "monthlyIncome",
    nameAr: "إجمالي الدخل الشهري",
    descriptionAr:
      "مجموع ما يدخل على الأسرة شهريًا من راتب أو معاش أو عمل حر أو أي مصدر آخر، بالريال.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير الاحتياج وتحديد شريحة الدخل.",
  },
  dependents: {
    key: "dependents",
    nameAr: "عدد المعالين",
    descriptionAr: "عدد الأشخاص الذين ينفق عليهم المتقدم، ولا يشمل المتقدم نفسه.",
    answerType: "integer",
    defaultStage: "applicant",
    unit: "count",
    unitLabel: "شخص",
    min: 0,
    precision: 0,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقدير الاحتياج ومبلغ الدعم.",
  },
  familySize: {
    key: "familySize",
    nameAr: "عدد أفراد الأسرة",
    descriptionAr:
      "عدد من يعيشون في بيت المتقدم بمن فيهم المتقدم نفسه، يُختار من الشرائح. وهو غير عدد المعالين.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: FAMILY_SIZE_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "فهم حجم الأسرة عند دراسة الطلب.",
  },
  maritalStatus: {
    key: "maritalStatus",
    nameAr: "الحالة الاجتماعية",
    descriptionAr: "الحالة الاجتماعية للمتقدم.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: MARITAL_STATUS_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "فهم وضع الأسرة عند دراسة الطلب.",
  },
  age: {
    key: "age",
    nameAr: "عمر المتقدم",
    descriptionAr: "عمر المتقدم بالسنوات، يكتبه رقمًا.",
    answerType: "integer",
    defaultStage: "applicant",
    unit: "years",
    unitLabel: "سنة",
    min: 0,
    precision: 0,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقدير الاحتياج وفق شرائح العمر.",
  },
  employment: {
    key: "employment",
    nameAr: "الحالة الوظيفية",
    descriptionAr: "مصدر عمل المتقدم الحالي أو سبب عدم عمله.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: EMPLOYMENT_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "فهم مصدر الدخل عند دراسة الطلب.",
  },
  city: {
    key: "city",
    nameAr: "مدينة السكن",
    descriptionAr: "المدينة التي تسكن فيها الأسرة حاليًا.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: CITY_OPTIONS,
    sensitivity: "normal",
    prefillable: true,
    purposeAr: "تحديد موقع الأسرة للدراسة والمتابعة.",
  },
  housingOwnership: {
    key: "housingOwnership",
    nameAr: "ملكية السكن",
    descriptionAr: "وضع ملكية سكن الأسرة: إيجار، أو مشترى بالتقسيط، أو ملك.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: HOUSING_OWNERSHIP_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقدير الاحتياج للسكن في النفقة.",
  },
  housingStatus: {
    key: "housingStatus",
    nameAr: "وضع السكن",
    descriptionAr:
      "كيف تسكن الأسرة: مستأجرة، أو في ملك، أو مع الأهل، أو في سكن توفره جهة العمل أو جهة خيرية. وهو سؤال مستقل عن «ملكية السكن» في النفقة.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: HOUSING_STATUS_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "فهم وضع السكن عند دراسة الطلب.",
  },
  rentOrInstallment: {
    key: "rentOrInstallment",
    nameAr: "الإيجار أو القسط الشهري للسكن",
    descriptionAr:
      "ما تدفعه الأسرة شهريًا مقابل السكن من إيجار أو قسط، بالريال. يُترك فارغًا إن لم يكن عليها شيء.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير العبء السكني على الأسرة.",
  },
  healthStatus: {
    key: "healthStatus",
    nameAr: "الحالة الصحية كما يسجلها الباحث",
    descriptionAr:
      "الحالة الصحية للمتقدم أو أحد معاليه: إعاقة أو مرض مزمن أو سليم. يسجلها الباحث بعد الاطلاع على التقارير.",
    answerType: "single_choice",
    defaultStage: "review",
    options: HEALTH_STATUS_OPTIONS,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير الاحتياج الصحي في النفقة.",
  },
  householdHealthStatus: {
    key: "householdHealthStatus",
    nameAr: "الحالة الصحية كما يصرّح بها المتقدم",
    descriptionAr:
      "الوضع الصحي لأفراد الأسرة كما يصفه المتقدم. وهو سؤال مستقل عن الحالة التي يسجلها الباحث في النفقة.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: HOUSEHOLD_HEALTH_OPTIONS,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "فهم الحالة الصحية للأسرة عند دراسة الطلب.",
  },
  socialSecurityBeneficiary: {
    key: "socialSecurityBeneficiary",
    nameAr: "مستفيد من الضمان الاجتماعي",
    descriptionAr:
      "هل يتلقى المتقدم معاشًا من الضمان الاجتماعي، نعم أو لا. يُؤخذ إقرارًا من المتقدم حتى يثبته الباحث بمستند.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: YES_NO,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "معرفة الدعم الذي تتلقاه الأسرة من جهات أخرى.",
  },
  governmentAidBeneficiary: {
    key: "governmentAidBeneficiary",
    nameAr: "مستفيد من دعم حكومي آخر",
    descriptionAr: "هل تتلقى الأسرة دعمًا حكوميًا دوريًا غير الضمان الاجتماعي، نعم أو لا.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: YES_NO,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "معرفة الدعم الذي تتلقاه الأسرة من جهات أخرى.",
  },
  priorOrgBenefits: {
    key: "priorOrgBenefits",
    nameAr: "الاستفادة السابقة من الجهة",
    descriptionAr:
      "برامج الجهة التي استفاد منها المتقدم سابقًا أو يستفيد منها الآن، ويجوز اختيار أكثر من برنامج. للاطلاع فقط ولا تقرؤه أي قاعدة.",
    answerType: "multi_choice",
    defaultStage: "applicant",
    options: PRIOR_BENEFIT_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "اطلاع اللجنة على الاستفادة السابقة، بلا أثر آلي على القرار.",
  },
  debtTotal: {
    key: "debtTotal",
    nameAr: "إجمالي الدين",
    descriptionAr: "المبلغ المتبقي من الدين القائم على المتقدم، بالريال.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "دراسة طلب سداد الدين أو أثر الدين على الأسرة.",
  },
  debtMonthlyInstallment: {
    key: "debtMonthlyInstallment",
    nameAr: "القسط الشهري للدين",
    descriptionAr: "ما يسدده المتقدم شهريًا من الدين، بالريال.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "قياس أثر الدين على معيشة الأسرة.",
  },
  debtType: {
    key: "debtType",
    nameAr: "نوع الدين",
    descriptionAr:
      "سبب نشوء الدين: مشتريات بالتقسيط أو علاج أو متأخرات سكن أو قرض شخصي أو غير ذلك.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: DEBT_TYPE_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تصنيف الدين عند دراسته.",
  },
  creditorCategory: {
    key: "creditorCategory",
    nameAr: "فئة الدائن",
    descriptionAr: "نوع الجهة التي يُسدَّد لها الدين: بنك أو شركة تمويل أو متجر أو مركز طبي أو فرد.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: CREDITOR_CATEGORY_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تحديد طريقة السداد المناسبة للدائن.",
  },
  creditorName: {
    key: "creditorName",
    nameAr: "اسم الدائن",
    descriptionAr: "اسم الجهة أو الشخص الذي يُسدَّد له الدين.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تحديد الدائن للسداد المباشر إن أمكن.",
  },
  creditorPhone: {
    key: "creditorPhone",
    nameAr: "جوال الدائن",
    descriptionAr: "رقم جوال الدائن للتواصل معه عند التحقق من الدين.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "التواصل مع الدائن للتحقق من الدين.",
  },
  debtStartDate: {
    key: "debtStartDate",
    nameAr: "تاريخ بداية الدين",
    descriptionAr:
      "تاريخ نشوء الدين. يقرؤه شرط عمر الدين إقرارًا من المتقدم حتى يثبته الباحث بمستند.",
    answerType: "date",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "إثبات عمر الدين.",
  },
  debtLastPaymentDate: {
    key: "debtLastPaymentDate",
    nameAr: "تاريخ آخر سداد",
    descriptionAr: "تاريخ آخر مرة سُدّد فيها جزء من الدين إن وُجد.",
    answerType: "date",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقدير انتظام السداد عند الدراسة.",
  },
  debtJustification: {
    key: "debtJustification",
    nameAr: "سبب الدين",
    descriptionAr: "ما الذي دعا إلى الاستدانة، بكلام المتقدم.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "دراسة مبرر الدين.",
  },
  requestDescription: {
    key: "requestDescription",
    nameAr: "وصف الطلب",
    descriptionAr: "ما يطلبه المتقدم بكلامه.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "فهم الطلب عند الدراسة.",
  },
  requestedAmount: {
    key: "requestedAmount",
    nameAr: "المبلغ التقديري المطلوب",
    descriptionAr:
      "المبلغ الذي يقدّر المتقدم حاجته إليه بالريال. وهو تقدير لا يعني الاستحقاق، ولا يتجاوز سقف البرنامج عند القرار.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير حجم الطلب عند الدراسة.",
  },
  debtRepaymentStatus: {
    key: "debtRepaymentStatus",
    nameAr: "حالة سداد الدين",
    descriptionAr: "هل على المتقدم دين قائم، وهل يسدده بانتظام أم تعثر.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: DEBT_STATUS_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تحديد وجود دين قائم وانتظام سداده.",
  },
  justification: {
    key: "justification",
    nameAr: "سبب الطلب",
    descriptionAr: "لماذا يحتاج المتقدم إلى الدعم، بكلامه.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "دراسة مبرر الطلب.",
  },
  renovationNeeds: {
    key: "renovationNeeds",
    nameAr: "البنود المطلوبة",
    descriptionAr:
      "ما يطلبه المتقدم من إصلاحات وأثاث وأجهزة منزلية. يجوز اختيار أكثر من بند، ويُذكر عدد المكيفات والثلاجات والغسالات.",
    answerType: "multi_choice",
    defaultStage: "applicant",
    options: RENOVATION_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تحديد بنود الطلب لدراسة كل بند.",
  },
  estimatedValue: {
    key: "estimatedValue",
    nameAr: "القيمة التقديرية للأعمال والأجهزة",
    descriptionAr: "تقدير المتقدم لتكلفة ما يطلبه من إصلاحات وأجهزة، بالريال.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير حجم الطلب عند الدراسة.",
  },
  conditionCategory: {
    key: "conditionCategory",
    nameAr: "نوع الاحتياج العلاجي",
    descriptionAr: "التصنيف العام للعلاج المطلوب: عملية أو أدوية أو أجهزة أو غير ذلك.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: CONDITION_CATEGORY_OPTIONS,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تصنيف الطلب العلاجي عند دراسته.",
  },
  conditionDescription: {
    key: "conditionDescription",
    nameAr: "وصف الحالة والعلاج المطلوب",
    descriptionAr: "وصف الحالة المرضية والعلاج الذي تحتاجه، بكلام المتقدم.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "دراسة الحالة والعلاج المطلوب.",
  },
  estimatedAmount: {
    key: "estimatedAmount",
    nameAr: "التكلفة التقديرية للعلاج",
    descriptionAr: "تكلفة العلاج المطلوبة بحسب تقدير المتقدم، بالريال.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "تقدير حجم الطلب عند الدراسة.",
  },
  incidentType: {
    key: "incidentType",
    nameAr: "نوع الحادث",
    descriptionAr:
      "ما الذي وقع للأسرة: حريق أو سيول أو حادث سير أو تصدع في المنزل أو سرقة أو غير ذلك.",
    answerType: "single_choice",
    defaultStage: "applicant",
    options: INCIDENT_OPTIONS,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تصنيف الحادث عند دراسته.",
  },
  incidentDescription: {
    key: "incidentDescription",
    nameAr: "وصف الحادث",
    descriptionAr: "ما حدث وما تضرر منه، بكلام المتقدم.",
    answerType: "text",
    defaultStage: "applicant",
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "دراسة الحادث وأثره.",
  },
  // ── حقائق يسجلها الباحث بعد التحقق (مرحلة المراجعة)، وتقرؤها شروط القوالب ──
  ownedPrimaryHome: {
    key: "ownedPrimaryHome",
    nameAr: "المنزل ملك للمتقدم",
    descriptionAr:
      "هل منزل المتقدم ملك له (وليس مستأجرًا أو مؤقتًا)، نعم أو لا. يسجله الباحث بعد التحقق، ويقرؤه شرط ملكية المنزل في الترميم.",
    answerType: "single_choice",
    defaultStage: "review",
    options: YES_NO,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقييم شرط ملكية المنزل لبنود الترميم.",
  },
  incidentInsurable: {
    key: "incidentInsurable",
    nameAr: "الحادث مما يشمله التأمين",
    descriptionAr:
      "هل الحادث من النوع الذي يغطيه التأمين عادة، نعم أو لا. يسجله الباحث، وبه ينطبق شرط التأمين أو لا ينطبق.",
    answerType: "single_choice",
    defaultStage: "review",
    options: YES_NO,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تحديد انطباق شرط التأمين.",
  },
  insuranceValidAtIncident: {
    key: "insuranceValidAtIncident",
    nameAr: "تأمين يغطي الضرر",
    descriptionAr:
      "هل كان لدى الأسرة تأمين يغطي هذا الضرر يوم الحادث، نعم أو لا. يسجله الباحث من وثيقة التأمين.",
    answerType: "single_choice",
    defaultStage: "review",
    options: YES_NO,
    sensitivity: "personal",
    prefillable: false,
    purposeAr: "تقييم شرط التأمين في الإعانة الطارئة.",
  },
  annualContractRent: {
    key: "annualContractRent",
    nameAr: "قيمة الإيجار السنوي في العقد",
    descriptionAr:
      "قيمة الإيجار السنوي المكتوبة في عقد الإيجار، بالريال. يدخلها المتقدم ويتحقق منها الباحث من العقد، ومنها يُحسب ما يُدفع للمؤجر.",
    answerType: "money",
    defaultStage: "applicant",
    unit: "SAR",
    unitLabel: "ريال سنويًا",
    min: 0,
    precision: 2,
    sensitivity: "sensitive",
    prefillable: false,
    purposeAr: "حساب مبلغ الإيجار المدفوع للمؤجر بعد التحقق من العقد.",
  },
} satisfies Record<string, Concept>;

export type SampleConceptKey = keyof typeof CONCEPTS;
export const SAMPLE_CONCEPTS: Readonly<Record<SampleConceptKey, Concept>> = CONCEPTS;

// ── البطاقة ──────────────────────────────────────────────────────────────────────────────────────────────────────

const AUDIENCE_AR = {
  normal: "الباحث ولجنة الدراسة ومن يتابع الطلب.",
  personal: "الباحث ولجنة الدراسة، ويُحجب عن غيرهم.",
  sensitive: "الباحث ولجنة الدراسة فقط، ويُحجب عن غيرهم.",
} as const;
const CORRECTION_AR = "يصحح المتقدم إجابته قبل التقديم، ويصححها الباحث بعد التحقق بسبب مسجل.";
/** «من أين تأتي القيمة؟» في بطاقة الحقل: من يُدخلها. */
const SOURCE_BY_STAGE_AR = {
  applicant: "يُدخلها المتقدم في طلبه.",
  review: "يسجلها الباحث بعد التحقق.",
} as const;

function cardOf(concept: Concept): SampleCard {
  return {
    purposeAr: concept.purposeAr,
    sourceAr: SOURCE_BY_STAGE_AR[concept.defaultStage],
    audienceAr: AUDIENCE_AR[concept.sensitivity],
    correctionAr: CORRECTION_AR,
    sensitivity: concept.sensitivity,
    prefillable: concept.prefillable,
  };
}

type Placement = {
  key: SampleConceptKey;
  sectionAr: string;
  required: boolean;
  /** التسمية المعروضة إن اختلفت عن اسم المفهوم. */
  labelAr?: string;
  showWhen?: ShowWhen;
  stage?: "applicant" | "review";
};

/** المستند الإلزامي في البرامج الستة: الهوية. */
export const SAMPLE_IDENTITY_DOCUMENT = Object.freeze({
  id: "identity",
  label: "صورة الهوية الوطنية",
});
/** عقد الإيجار: إلزامي في برنامج الإيجار وحده، ليتحقق الباحث من القيمة السنوية. */
export const SAMPLE_RENT_CONTRACT_DOCUMENT = Object.freeze({
  id: "rent_contract",
  label: "عقد الإيجار",
});

function pack(
  product: SampleProduct,
  placements: readonly Placement[],
  extraDocuments: ReadonlyArray<{ id: string; label: string }> = []
): SamplePack {
  const fields = placements.map((placement): SamplePackField => {
    const concept = CONCEPTS[placement.key] as Concept;
    return {
      key: concept.key,
      labelAr: placement.labelAr ?? concept.nameAr,
      answerType: concept.answerType,
      stage: placement.stage ?? concept.defaultStage,
      required: placement.required,
      sectionAr: placement.sectionAr,
      ...(concept.options ? { options: concept.options } : {}),
      ...(placement.showWhen ? { showWhen: placement.showWhen } : {}),
      ...(concept.unit ? { unit: concept.unit } : {}),
      ...(concept.min !== undefined ? { min: concept.min } : {}),
      ...(concept.precision !== undefined ? { precision: concept.precision } : {}),
      card: cardOf(concept),
    };
  });
  return { product, fields, requiredDocuments: [SAMPLE_IDENTITY_DOCUMENT, ...extraDocuments] };
}

// ── البرامج الستة ────────────────────────────────────────────────────────────────────────────────────────────────

const S_APPLICANT = "بيانات المتقدم";
const S_HOUSING_HEALTH = "السكن والحالة الصحية";
const S_BENEFITS = "الدعم الذي تتلقاه الأسرة";
const S_DEBT = "بيانات الدين";
const S_EXISTING_DEBT = "الدين القائم إن وجد";
const S_REQUEST = "تفاصيل الطلب";
/** قسم حقول مرحلة المراجعة التي يسجلها الباحث. */
const S_REVIEW = "ما يسجله الباحث بعد التحقق";

/** حقلا الدين القائم (الإجمالي والقسط) يظهران إن كان الدين منتظمًا أو متعثرًا. */
const DEBT_EXISTS: ShowWhen = {
  op: "in",
  field: "debtRepaymentStatus",
  values: ["regular", "defaulted"],
};

/** النفقة الشهرية: بيانات المتقدم والسكن، والحالة الصحية يسجلها الباحث. */
const NAFAQA = pack("nafaqa", [
  { key: "nationalId", sectionAr: S_APPLICANT, required: true },
  { key: "age", sectionAr: S_APPLICANT, required: true },
  { key: "maritalStatus", sectionAr: S_APPLICANT, required: true },
  { key: "city", sectionAr: S_APPLICANT, required: true },
  { key: "dependents", sectionAr: S_APPLICANT, required: true },
  { key: "monthlyIncome", sectionAr: S_APPLICANT, required: true },
  { key: "employment", sectionAr: S_APPLICANT, required: true },
  { key: "housingOwnership", sectionAr: S_HOUSING_HEALTH, required: true },
  { key: "rentOrInstallment", sectionAr: S_HOUSING_HEALTH, required: false },
  {
    key: "healthStatus",
    sectionAr: S_HOUSING_HEALTH,
    required: true,
    stage: "review",
    labelAr: "الحالة الصحية في الأسرة",
  },
]);

/** الإيجار: بيانات المتقدم وقيمة الإيجار السنوي في العقد، ويُرفق عقد الإيجار. */
const RENT = pack(
  "rent",
  [
    { key: "nationalId", sectionAr: S_APPLICANT, required: true },
    { key: "age", sectionAr: S_APPLICANT, required: true },
    { key: "city", sectionAr: S_APPLICANT, required: true },
    { key: "maritalStatus", sectionAr: S_APPLICANT, required: true },
    { key: "dependents", sectionAr: S_APPLICANT, required: true },
    { key: "monthlyIncome", sectionAr: S_APPLICANT, required: true },
    { key: "employment", sectionAr: S_APPLICANT, required: true },
    { key: "annualContractRent", sectionAr: S_HOUSING_HEALTH, required: true },
    {
      key: "householdHealthStatus",
      sectionAr: S_HOUSING_HEALTH,
      required: true,
      labelAr: "الحالة الصحية في الأسرة",
    },
  ],
  [SAMPLE_RENT_CONTRACT_DOCUMENT]
);

/** البيانات الأولية المشتركة في الديون والترميم والعلاج والطوارئ. */
const basics = (): Placement[] => [
  { key: "nationalId", sectionAr: S_APPLICANT, required: true },
  { key: "age", sectionAr: S_APPLICANT, required: true },
  { key: "city", sectionAr: S_APPLICANT, required: true },
  { key: "maritalStatus", sectionAr: S_APPLICANT, required: true },
  { key: "familySize", sectionAr: S_APPLICANT, required: true },
  { key: "employment", sectionAr: S_APPLICANT, required: true },
  { key: "monthlyIncome", sectionAr: S_APPLICANT, required: true },
  { key: "housingStatus", sectionAr: S_HOUSING_HEALTH, required: true },
  {
    key: "householdHealthStatus",
    sectionAr: S_HOUSING_HEALTH,
    required: true,
    labelAr: "الحالة الصحية في الأسرة",
  },
  { key: "rentOrInstallment", sectionAr: S_HOUSING_HEALTH, required: false },
];

const DEBTS = pack("debts", [
  ...basics(),
  { key: "creditorCategory", sectionAr: S_DEBT, required: true },
  { key: "creditorName", sectionAr: S_DEBT, required: true },
  { key: "creditorPhone", sectionAr: S_DEBT, required: false },
  { key: "debtType", sectionAr: S_DEBT, required: true },
  { key: "debtStartDate", sectionAr: S_DEBT, required: true },
  { key: "debtTotal", sectionAr: S_DEBT, required: true },
  { key: "debtMonthlyInstallment", sectionAr: S_DEBT, required: true },
  { key: "debtLastPaymentDate", sectionAr: S_DEBT, required: false },
  { key: "debtJustification", sectionAr: S_DEBT, required: true },
  { key: "requestedAmount", sectionAr: S_REQUEST, required: true },
  { key: "requestDescription", sectionAr: S_REQUEST, required: true },
  { key: "governmentAidBeneficiary", sectionAr: S_BENEFITS, required: true },
  { key: "socialSecurityBeneficiary", sectionAr: S_BENEFITS, required: true },
  { key: "priorOrgBenefits", sectionAr: S_BENEFITS, required: true },
]);

/** كتلة الدين القائم في الترميم والعلاج والطوارئ: الحالة أولًا ثم الإجمالي والقسط بشرط ظهور. */
const existingDebt = (): Placement[] => [
  { key: "debtRepaymentStatus", sectionAr: S_EXISTING_DEBT, required: true },
  {
    key: "debtTotal",
    sectionAr: S_EXISTING_DEBT,
    required: true,
    showWhen: DEBT_EXISTS,
    labelAr: "إجمالي الدين المتبقي",
  },
  {
    key: "debtMonthlyInstallment",
    sectionAr: S_EXISTING_DEBT,
    required: true,
    showWhen: DEBT_EXISTS,
  },
];

/** الاستفادة من الضمان والدعم الحكومي والبرامج السابقة. */
const benefitsBlock = (): Placement[] => [
  { key: "governmentAidBeneficiary", sectionAr: S_BENEFITS, required: true },
  { key: "socialSecurityBeneficiary", sectionAr: S_BENEFITS, required: true },
  { key: "priorOrgBenefits", sectionAr: S_BENEFITS, required: true },
];

const RENOVATION = pack("renovation", [
  ...basics(),
  { key: "renovationNeeds", sectionAr: S_REQUEST, required: true },
  { key: "justification", sectionAr: S_REQUEST, required: true },
  { key: "estimatedValue", sectionAr: S_REQUEST, required: true },
  ...benefitsBlock(),
  ...existingDebt(),
  { key: "ownedPrimaryHome", sectionAr: S_REVIEW, required: false },
]);

/** العلاج: تصنيف الاحتياج ووصفه وتكلفته. وما يحكم فيه الباحث واللجنة (كتوفر العلاج الحكومي والتأمين الصحي) أحكام بشرية في القالب لا أسئلة. */
const HEALTH = pack("health", [
  ...basics(),
  { key: "conditionCategory", sectionAr: S_REQUEST, required: true },
  { key: "conditionDescription", sectionAr: S_REQUEST, required: true },
  { key: "estimatedAmount", sectionAr: S_REQUEST, required: true },
  { key: "justification", sectionAr: S_REQUEST, required: true },
  ...benefitsBlock(),
  ...existingDebt(),
]);

/** الطوارئ: نوع الحادث ووصفه للمتقدم، وحقيقتا التأمين يسجلهما الباحث. */
const EMERGENCY = pack("emergency", [
  ...basics(),
  { key: "incidentType", sectionAr: S_REQUEST, required: true },
  { key: "incidentDescription", sectionAr: S_REQUEST, required: true },
  { key: "requestedAmount", sectionAr: S_REQUEST, required: true },
  { key: "justification", sectionAr: S_REQUEST, required: true },
  ...benefitsBlock(),
  ...existingDebt(),
  { key: "incidentInsurable", sectionAr: S_REVIEW, required: false },
  { key: "insuranceValidAtIncident", sectionAr: S_REVIEW, required: false },
]);

export const SAMPLE_PACKS: Readonly<Record<SampleProduct, SamplePack>> = {
  nafaqa: NAFAQA,
  rent: RENT,
  debts: DEBTS,
  renovation: RENOVATION,
  health: HEALTH,
  emergency: EMERGENCY,
};

// ── نموذج الحقول والقاموس ───────────────────────────────────────────────────────────────────────────────────────────

/** نموذج الحقول (fieldSchema) كما يُحفظ في نسخة البرنامج، مع المستندات الإلزامية. */
export function sampleFieldSchema(product: SampleProduct) {
  const fields = SAMPLE_PACKS[product].fields.map(field => {
    const kind = deriveFieldKind(field.answerType);
    return {
      id: field.key,
      dictionaryKey: field.key,
      label: field.labelAr,
      ...(kind === "numeric_band" || kind === "select" ? { kind } : {}),
      answerType: field.answerType,
      stage: field.stage,
      required: field.required,
      sectionAr: field.sectionAr,
      ...(field.options
        ? {
            options: field.options.map(option => ({
              id: option.id,
              labelAr: option.labelAr,
              ...(option.isOther ? { isOther: true } : {}),
              ...(option.countable ? { countable: true } : {}),
            })),
          }
        : {}),
      ...(field.showWhen ? { showWhen: field.showWhen } : {}),
      ...(field.unit ? { unit: field.unit } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.precision !== undefined ? { precision: field.precision } : {}),
    };
  });
  return {
    traceabilityVersion: 1 as const,
    fields,
    requiredDocuments: SAMPLE_PACKS[product].requiredDocuments.map(item => ({ ...item })),
  };
}

/** مفاتيح القاموس التي يحتاجها برنامج، بترتيب أول ظهور (بلا تكرار). */
export const sampleConceptKeysOf = (product: SampleProduct): SampleConceptKey[] =>
  Array.from(new Set(SAMPLE_PACKS[product].fields.map(field => field.key as SampleConceptKey)));

/** كل المفاهيم المستعملة في أي برنامج، بلا تكرار. */
export const SAMPLE_ALL_CONCEPT_KEYS: readonly SampleConceptKey[] = Array.from(
  new Set(SAMPLE_PRODUCTS.flatMap(sampleConceptKeysOf))
);

/** البرامج التي يُسأل فيها المفهوم. */
export const sampleProductsUsing = (key: SampleConceptKey): SampleProduct[] =>
  SAMPLE_PRODUCTS.filter(product => SAMPLE_PACKS[product].fields.some(field => field.key === key));

/** مدخل policyCatalog.createField لمفهوم، بالبطاقة الصريحة (الحساسية والتعبئة المسبقة). */
export function sampleCreateFieldInput(key: SampleConceptKey) {
  const concept = CONCEPTS[key] as Concept;
  if (!sampleProductsUsing(key).length) throw new Error(`المفهوم ${key} غير مستعمل في أي برنامج.`);
  return {
    key: concept.key,
    name: concept.nameAr,
    description: concept.descriptionAr,
    answerType: concept.answerType,
    defaultStage: concept.defaultStage,
    ...(concept.unitLabel ? { unitLabel: concept.unitLabel } : {}),
    ...(concept.options
      ? {
          options: concept.options.map(option => ({
            id: option.id,
            labelAr: option.labelAr,
            ...(option.isOther ? { isOther: true as const } : {}),
          })),
        }
      : {}),
    ...(concept.answerType === "date" ? { valueSchema: { type: "date" as const } } : {}),
    ...(concept.answerType === "text" ? { valueSchema: { type: "text" as const } } : {}),
    ...(concept.answerType === "integer"
      ? { valueSchema: { type: "integer" as const, min: concept.min ?? 0 } }
      : {}),
    card: cardOf(concept),
  };
}

/**
 * مفاهيم تقرؤها قواعد القالب وليست سؤالًا في الطلب: يشترط ربط القاموس وجود مفهوم لكل عامل في القاعدة ولو كان من مرحلة اللجنة.
 * تصويت اللجنة (committeeVote) عامل في قالبي النفقة والإيجار، تدخله اللجنة لا المتقدم، فلا يظهر في نموذج الحقول.
 */
export const SAMPLE_RULE_ONLY_CONCEPTS = [
  {
    key: "committeeVote",
    name: "نتيجة تصويت اللجنة",
    description:
      "النتيجة الجماعية المسجلة بعد الدراسة وتستخدم في مرحلة القرار فقط، ولا يجيب عنها المتقدم.",
    kind: "select" as const,
    defaultStage: "committee" as const,
    products: ["nafaqa", "rent"] as readonly SampleProduct[],
    card: {
      purposeAr: "تسجيل نتيجة التصويت لمرحلة القرار.",
      sourceAr: "تسجلها اللجنة بعد التصويت على الطلب.",
      audienceAr: "الباحث ولجنة الدراسة.",
      correctionAr: "لا يصححها المتقدم؛ تُسجَّل من اللجنة.",
      sensitivity: "personal" as const,
      prefillable: false,
    },
  },
] as const;
