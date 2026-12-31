// تجهيز بيئة التجربة المحلية — للتجربة على جهازك فقط، ولا يُشغَّل على أي خادم حقيقي.
//
// يُشغَّل داخل حاوية seed في docker-compose.local.yml:
//   docker compose -f docker-compose.local.yml --profile seed run --rm seed
//
// ماذا يفعل:
//  1) ينتظر جاهزية المنصة (SEED_APP_URL/healthz).
//  2) ينشئ حسابًا تجريبيًا لكل دور موظف أو يعيد تعيينه بكلمة مرور معروفة وتطبيق مصادقة مفعّل مسبقًا
//     وأدوار معروفة، ويكتب بياناته وأدواره بالعربية في ملف المساعد (LOCAL_HELPER_FILE) ليعرض رمز المصادقة الحالي لكل حساب.
//  3) مرة واحدة فقط: يبني البرامج النموذجية الستة (scripts/samples/buildSamplePrograms.ts: النفقة والإيجار بجداول القوالب،
//     والديون والترميم والعلاج والطوارئ بشروطها وضوابطها) بيد مسؤول السياسة وينشرها صاحب الاعتماد الأول، ثم ينشئ طلبات أسر نموذجية
//     عبر واجهة المنصة الحقيقية وبالدخول الحقيقي مع احترام فصل الواجبات: الباحث يدرس ويثبت الحقائق من المستندات ويحيل، ورئيس
//     اللجنة يفتح الجولة ويقرر، والأعضاء يصوّتون، وصاحبا اعتماد مختلفان يعتمدان المنفعة، ومدخل الطلب بالنيابة يقدم عن مستفيدة.
//  4) يطبع ملخصًا عربيًا بالحسابات والطلبات.
// إعادة التشغيل آمنة: تعيد كلمات المرور وأسرار المصادقة والأدوار إلى قيم معروفة، ولا تكرر الطلبات ولا البرامج (كل متقدم يُفحص برقم
// جواله، وكل برنامج باسمه). والبدء من الصفر هو الموصى به: scripts\local-down.ps1 -Reset ثم scripts\local-up.ps1.
//
// ── البيانات النموذجية ───────────────────────────────────────────────────────────────────────────────────────────
// كل الطلبات على البرامج النموذجية المنشورة. وتعكس البيانات قواعد القوالب: النفقة دون 1,200 لا تستحق (هند)، والمضروب كل المعالين (حمد)،
// والإيجار قيمة العقد الموثق كاملة أو نصفها للمؤجر بعد بلوغ النقاط المطلوبة للقبول، 65 من 100 (سالم ولمى ونوال).
//
// | الجوال      | الأسرة | البرنامج | ما يُجرَّب |
// |-------------|--------|----------|------------|
// | 0500000001 | نورة    | النفقة | طلب جديد مقدَّم، ربطه الباحث بأسرة: دراسة الحالة من أولها |
// | 0500000002 | خالد    | النفقة | دُرس وأُحيل، والجولة مفتوحة بصوت واحد: تصويت العضوين الثاني والثالث |
// | 0500000003 | مريم    | النفقة | اعتُمد ومعه نفقة شهرية 2,720 من الجدول، راجعها الرئيس واعتمدها صاحبا الاعتماد |
// | 0500000004 | سالم    | الإيجار | جولة بأغلبية، ثم طلب الرئيس عقد الإيجار المجدد وكشف الحساب |
// | 0500000005 | هند     | النفقة | مبلغ النفقة 900 دون الحد الأدنى: رفض النظام الإحالة، وسجّل الرئيس عدم العرض بسبب مكتوب، ومهلة اعتراض |
// | 0500000006 | فهد     | النفقة | جولة مغلقة بأغلبية (2 من 3) تنتظر قرار الرئيس |
// | 0500000007 | ريم     | النفقة | قدّمه ابنها بالنيابة مع مستند الصفة |
// | 0500000008 | ماجد | النفقة | اعتُمد ثم أعاد صاحب الاعتماد فتح القرار لبلاغ تغير الدخل |
// | 0500000009 | لمى     | الإيجار | طلب الباحث استكمال عقد الإيجار المجدد وقيمته السنوية بمهلة 30 يومًا |
// | 0500000012 | بدر     | النفقة | مسودة محفوظة بلا عدد المعالين: «أكمل طلبك» |
// | 0500000013 | تركي    | النفقة | رفض بعد جولة بأقلية موافقة، ثم اعتراض بصك إعالة محدّث |
// | 0500000014 | سعاد    | إعانة طارئة | حريق في المنزل: حكم بشري وتصعيد سؤالين إلى مسؤول السياسة |
// | 0500000015 | حمد     | النفقة | أسرة بخمسة معالين منهم ثلاثة أولاد: المبلغ 2,700 بكل المعالين، ثم الإحالة |
// | 0500000016 | سارة    | ترميم المنزل وتجهيزه | زوجة حمد: بندا ترميم ومكيفين وعرض سعر مكرر في طلب حمد، وجولة قرار مغلقة |
// | 0500000017-22 | مسودات | البرامج الستة | مسودة مكتملة الإجابات لكل برنامج، لقياس خطوات المتقدم على الجوال |
// | 0500000023 | نوال    | الإيجار | «نصف الإيجار»: 15,000 من عقد 30,000 للمؤجر، باعتمادين |
// | 0500000024 | منصور   | سداد الديون | دين علاج متعثر: 30,000 للدائن ضمن سقف 35,000، باعتمادين |
// | 0500000025 | عائشة   | المساعدة العلاجية | قسطرة قلب لطفلة: 22,000 للمستشفى ضمن السقف (25,000)، بشرط صرف، باعتمادين |
//
// جوالات البذور لمسارات قياس الجوال (scripts/mobile-routes.json): الأرقام والحالات أعلاه كما يقيسها scripts/measureMobileLayout.mjs.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { generateSync } from "otplib";
import {
  applicationDeadlines,
  benefitRules,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportApplications,
  users,
} from "../drizzle/schema";
import { ROLE_LABELS_AR, type StaffRole } from "../shared/permissions";
import { arabicSystemLabel } from "../shared/presentationLabels";
import { getDb } from "../server/db";
import { encryptSecret, requireDataEncryptionKey } from "../server/auth/crypto";
import { hashPassword } from "../server/auth/password";
import { provisionStaffUser } from "../server/auth/staffAccounts";
import { drizzleAuthStore } from "../server/auth/store";
import { generateTotpSecret, TOTP_STEP_SECONDS } from "../server/auth/totp";
import { seedDecisionRegister } from "./seed-decision-register";
import { conditionProgramTemplates } from "../shared/fixtures/programs/conditionPrograms";
// البرامج النموذجية الستة تُبنى بمنفّذ البناء نفسه (بنقل HTTP بحسابين حقيقيين: المحرر والناشر).
import {
  SAMPLE_POLICY_NAMES,
  SAMPLE_SUPPORT_TYPES,
  buildSamplePrograms,
  sampleProgramPayload,
  type SampleActor,
  type SampleTransport,
} from "./samples/buildSamplePrograms";
import { completeSampleAnswers } from "./samples/sampleDemoAnswers";
import { SAMPLE_PRODUCTS, type SampleProduct } from "./samples/samplePrograms";

const APP_URL = (process.env.SEED_APP_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const HELPER_URL = (process.env.SEED_HELPER_URL ?? "http://127.0.0.1:4999").replace(/\/$/, "");
const HELPER_FILE = process.env.LOCAL_HELPER_FILE ?? "/helper/state/staff.json";

const DELEGATION_REFERENCE =
  "قرار مجلس الإدارة: تفويض صاحب الاعتماد الثاني باعتماد الاستثناء في النفقة حتى 3,000 ريال";

class SeedError extends Error {}

// ---------------------------------------------------------------------------------------------
// الحسابات والأسر (قيم اختبار فقط)
// ---------------------------------------------------------------------------------------------
type StaffKey =
  | "sysadmin"
  | "policy"
  | "authority1"
  | "authority2"
  | "chair"
  | "member"
  | "member2"
  | "member3"
  | "researcher"
  | "proxy"
  | "finance"
  | "auditor";
type StaffGroup = "policy" | "intake" | "casework" | "decision" | "oversight" | "technical";
type StaffSpec = {
  key: StaffKey;
  name: string;
  roles: StaffRole[];
  group: StaffGroup;
  journey: string;
  email: string;
  password: string;
};

/** مجموعات العرض في مساعد التجربة وفي الملخص، بترتيب رحلة الطلب. */
const STAFF_GROUP_LABELS: Record<StaffGroup, string> = {
  policy: "السياسات والمعايير",
  intake: "التقديم بالنيابة",
  casework: "دراسة الحالة",
  decision: "اللجنة والاعتماد",
  oversight: "المالية والرقابة",
  technical: "الإدارة التقنية",
};

/** حساب واحد لكل دور موظف، بأدوار منفصلة عمدًا ليظهر فصل الواجبات في التجربة. */
const STAFF: StaffSpec[] = [
  {
    key: "policy",
    name: "مسؤول السياسة",
    roles: ["policy_officer"],
    group: "policy",
    journey: "يكتب مسودات المعايير وقاموس المفاهيم وأنواع الدعم، ولا ينشر.",
    email: "policy@local.test",
    password: "Demo-Local-Only-2026",
  },
  {
    key: "proxy",
    name: "مدخل الطلب بالنيابة",
    roles: ["proxy_applicant"],
    group: "intake",
    journey: "يقدم طلبًا عن مستفيد برقم جواله مع صفته ومستند الصفة، ويتابع ما أدخله.",
    email: "proxy@local.test",
    password: "Demo-Proxy-Local",
  },
  {
    key: "researcher",
    name: "الباحث (دارس الحالة)",
    roles: ["researcher"],
    group: "casework",
    journey:
      "يتحقق من المرفقات ويثبت الحقائق من المستندات، ويعيد قراءة السياسة، ويحيل ويقترح مبلغ المنفعة. لا يقرر.",
    email: "researcher@local.test",
    password: "Demo-Research-Local",
  },
  {
    key: "member",
    name: "عضو اللجنة",
    roles: ["committee_member"],
    group: "decision",
    journey:
      "يطلع على ملف العرض الثابت للطلب، ويسجل حضوره ويفصح عن التعارض ثم يصوّت. لا يرى أصوات غيره قبل الإغلاق.",
    email: "member@local.test",
    password: "Demo-Member-Local",
  },
  {
    key: "member2",
    name: "عضو اللجنة الثاني",
    roles: ["committee_member"],
    group: "decision",
    journey: "عضو مصوّت ثانٍ: له صوت معلّق في جولة خالد المفتوحة (جرّب التصويت).",
    email: "member2@local.test",
    password: "Demo-Member2-Local",
  },
  {
    key: "member3",
    name: "عضو اللجنة الثالث",
    roles: ["committee_member"],
    group: "decision",
    journey: "عضو مصوّت ثالث: يكمل نصاب الجولات التجريبية.",
    email: "member3@local.test",
    password: "Demo-Member3-Local",
  },
  {
    key: "chair",
    name: "رئيس اللجنة",
    roles: ["committee_chair"],
    group: "decision",
    journey:
      "يفتح جولات التصويت على الطلبات المحالة ويغلقها، ويسجل قرار اللجنة بحسب نتيجتها أو قرار عدم العرض، ويراجع اقتراح المنفعة.",
    email: "chair@local.test",
    password: "Demo-Chair-Local",
  },
  {
    key: "authority1",
    name: "صاحب الاعتماد (الأول)",
    roles: ["approval_authority"],
    group: "decision",
    journey:
      "ينشر المعايير التي كتبها غيره، ويمنح عضويات اللجنة، ويسجل اعتماد المنفعة، ويعيد فتح القرارات.",
    email: "authority1@local.test",
    password: "Demo-Authority1-Local",
  },
  {
    key: "authority2",
    name: "صاحب الاعتماد (الثاني)",
    roles: ["approval_authority"],
    group: "decision",
    journey: "الاعتماد المستقل الثاني للمنفعة، ومراجعة الاعتراضات.",
    email: "authority2@local.test",
    password: "Demo-Authority2-Local",
  },
  {
    key: "finance",
    name: "المالية",
    roles: ["finance"],
    group: "oversight",
    journey: "يرى المنافع التي اعتُمدت فقط، للقراءة.",
    email: "finance@local.test",
    password: "Demo-Finance-Local",
  },
  {
    key: "auditor",
    name: "المدقق",
    roles: ["auditor"],
    group: "oversight",
    journey: "يقرأ كل الطلبات والسجل والحوكمة، ولا يعدّل شيئًا.",
    email: "auditor@local.test",
    password: "Demo-Auditor-Local",
  },
  {
    key: "sysadmin",
    name: "مدير النظام",
    roles: ["system_admin"],
    group: "technical",
    journey: "يدير الحسابات والأدوار فقط، ولا يرى بيانات الطلبات.",
    email: "sysadmin@local.test",
    password: "Demo-Sysadmin-Local",
  },
];

/** أسماء الأدوار بالعربية لملف المساعد والملخص. */
const roleLabel = (roles: readonly StaffRole[]) =>
  roles.map(role => ROLE_LABELS_AR[role]).join("، ");

type Scenario =
  | "submitted"
  | "studied"
  | "approved_with_benefit"
  | "more_information"
  | "below_minimum"
  | "awaiting_decision"
  | "proxy"
  | "reopened"
  | "completion_requested"
  | "draft"
  | "appealed"
  | "escalated"
  | "household"
  | "items_round"
  | "program_draft";
type RecipientType =
  "applicant" | "landlord" | "service_provider" | "committee_designated" | "creditor";
/** حقيقة يثبتها الباحث من مستند بعد التحقق منه: المفتاح، والاسم كما في القاموس، والقيمة، ومبرر الإثبات. */
type Fact = readonly [fieldKey: string, fieldLabel: string, value: unknown, rationale: string];
type ApplicantSpec = {
  phone: string;
  name: string;
  scenario: Scenario;
  scenarioLabel: string;
  product: SampleProduct;
  /** إجابات المتقدم في نموذج البرنامج. تُكمَّل بإجابات التجربة لما لا يخص الحالة، ورقم الهوية من الجوال (nationalIdOf). */
  data: Record<string, unknown>;
  /** إجابات تُحذف من الإكمال (مسودة ينقصها حقل عمدًا). */
  omit?: readonly string[];
  /** مستندات داعمة بعد الهوية ومستندات البرنامج الإلزامية. */
  documents?: ReadonlyArray<{ documentType: string; filename: string }>;
  facts?: readonly Fact[];
  /** أحكام الباحث المسببة على شروط القالب التي يُطلب دليل مجهولها: مفتاح الحكم ← المبرر. */
  judgments?: Readonly<Record<string, string>>;
  /** الإحالة: نص التوصية، والموصى به ومستلمه (مبلغ تقرره اللجنة ضمن السقف). */
  recommendation: { text: string; amount?: number; recipientType: RecipientType };
  /** سلسلة المنفعة بعد الاعتماد: مبرر الاقتراح، والمبلغ المقترح (يغيب للنفقة والإيجار فيُحسب من القاعدة)، وشروط الصرف. */
  benefit?: {
    rationale: string;
    proposedAmount?: number;
    disbursementConditions?: readonly string[];
  };
  /** سبب القرار الداخلي (للاعتماد أو الرفض)، وما يراه المتقدم. */
  decision?: { reason: string; applicantReasonAr: string };
};

/** رقم هوية اختباري بصيغة الهوية الوطنية (عشرة أرقام تبدأ بـ 1) من رقم الجوال: فريد لكل متقدم، ورأس أسرة حمد 1000000015 وزوجته 1000000016. */
const nationalIdOf = (phone: string) => `10${phone.slice(-8)}`;

/** عبارات الحقائق المتكررة: الاسم كما في القاموس، ومبرر الإثبات من مستنده. */
const income = (value: number, rationale: string): Fact => [
  "monthlyIncome",
  "إجمالي الدخل الشهري",
  value,
  rationale,
];
const dependents = (
  value: number,
  rationale = "سجل الأسرة المرفق يثبت عدد المعالين المصرّح به."
): Fact => ["dependents", "عدد المعالين", value, rationale];
const health = (value: "healthy" | "chronic" | "disability", rationale: string): Fact => [
  "healthStatus",
  "الحالة الصحية في الأسرة",
  value,
  rationale,
];
const contractRent = (value: number): Fact => [
  "annualContractRent",
  "قيمة الإيجار السنوي في العقد",
  value,
  "عقد الإيجار الموثق في منصة العقود الإيجارية يثبت القيمة السنوية المصرّح بها.",
];

const NAFAQA_RECOMMENDATION: ApplicantSpec["recommendation"] = {
  text: "درست الحالة وتحققت من الدخل والمعالين والمرفقات، وأوصي بعرضها على اللجنة بمبلغ النفقة الشهرية من جدول المعيار.",
  recipientType: "applicant",
};
const RENT_RECOMMENDATION: ApplicantSpec["recommendation"] = {
  text: "درست الحالة وتحققت من الدخل والمعالين وعقد الإيجار الموثق، وأوصي بعرضها على اللجنة، والمبلغ من قيمة العقد بحسب تصنيف جدول الإيجار ويُصرف للمؤجر.",
  recipientType: "landlord",
};

/** البرامج النموذجية الستة بترتيب الأرقام 0500000017 إلى 0500000022 (مسودات قياس الجوال). */
const PROGRAM_DRAFT_PRODUCTS: readonly SampleProduct[] = [
  "nafaqa",
  "rent",
  "debts",
  "renovation",
  "health",
  "emergency",
];

const APPLICANTS: ApplicantSpec[] = [
  {
    phone: "0500000001",
    name: "نورة سعد",
    product: "nafaqa",
    scenario: "submitted",
    scenarioLabel:
      "طلب نفقة جديد: أرملة بخمسة أبناء ودخل 2,200 من الضمان، ربطه الباحث بأسرة وهو مقدَّم (جرّب دراسة الحالة من أولها)",
    data: {
      employment: "job_seeker",
      maritalStatus: "widowed",
      city: "jeddah",
      monthlyIncome: 2200,
      dependents: 5,
      age: 41,
      housingOwnership: "rent",
    },
    documents: [{ documentType: "family_record", filename: "sijil-usra.pdf" }],
    recommendation: NAFAQA_RECOMMENDATION,
  },
  {
    phone: "0500000002",
    name: "خالد عبدالرحمن",
    product: "nafaqa",
    scenario: "studied",
    scenarioLabel:
      "متقاعد بسبعة معالين: درسه الباحث وأحاله، والجولة مفتوحة وصوّت عضو واحد (جرّب تصويت العضوين الثاني والثالث)",
    data: {
      employment: "retired",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 3600,
      dependents: 7,
      age: 58,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sijil-usra.pdf" },
      { documentType: "salary_certificate", filename: "taqaud.pdf" },
    ],
    facts: [
      income(3600, "تعريف جهة التقاعد يثبت المعاش الشهري."),
      dependents(7),
      health("chronic", "تقرير طبي موثق: العائل مصاب بالسكري وارتفاع الضغط ويتابع علاجًا دائمًا."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
  },
  {
    phone: "0500000003",
    name: "مريم عبدالله",
    product: "nafaqa",
    scenario: "approved_with_benefit",
    scenarioLabel:
      "مطلقة بأربعة أبناء ودخل 1,800: صوّت الأعضاء الثلاثة بالموافقة فاعتمده الرئيس، ونفقتها 2,720 شهريًا من الجدول اقترحها الباحث وراجعها الرئيس واعتمدها صاحبا الاعتماد",
    data: {
      employment: "employed_full",
      maritalStatus: "divorced",
      city: "riyadh",
      monthlyIncome: 1800,
      dependents: 4,
      age: 36,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sak-hadana.pdf" },
      { documentType: "salary_certificate", filename: "taarif-ratib.pdf" },
    ],
    facts: [
      income(1800, "تعريف الراتب لعمل بدوام جزئي، ولا نفقة منتظمة من طليقها بحسب كشف الحساب."),
      dependents(4, "صك الحضانة وسجل الأسرة يثبتان أربعة أبناء في رعايتها."),
      health("healthy", "لا تقارير طبية، وأفراد الأسرة أصحاء بحسب المقابلة."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
    decision: {
      reason:
        "استوفت الحالة معيار النفقة بعد الدراسة وتصويت اللجنة بالإجماع: دخل منخفض موثق وأربعة أبناء في حضانتها.",
      applicantReasonAr: "استوفى طلبك معيار النفقة الشهرية بعد دراسة الحالة وتصويت اللجنة.",
    },
    benefit: {
      rationale:
        "نفقة شهرية بمبلغ جدول المعيار لأربعة معالين في شريحة الدخل الثانية، بعد قرار اللجنة بالاعتماد.",
    },
  },
  {
    phone: "0500000004",
    name: "سالم ناصر",
    product: "rent",
    scenario: "more_information",
    scenarioLabel:
      "إيجار: بعد جولة بأغلبية (2 من 3) طلب الرئيس عقد الإيجار المجدد وكشف الحساب قبل البت (جرّب «أرسل المطلوب»)",
    data: {
      employment: "employed_full",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 3800,
      dependents: 4,
      age: 42,
      householdHealthStatus: "healthy",
      annualContractRent: 22000,
    },
    facts: [
      income(3800, "تعريف الراتب من جهة العمل يثبت الدخل الشهري."),
      dependents(4),
      contractRent(22000),
    ],
    recommendation: RENT_RECOMMENDATION,
  },
  {
    phone: "0500000005",
    name: "هند محمد",
    product: "nafaqa",
    scenario: "below_minimum",
    scenarioLabel:
      "نفقة دون الحد الأدنى: دخل 6,300 وثلاثة معالين، فمبلغ الجدول 900 أقل من 1,200؛ رفض النظام الإحالة، وسجّل الرئيس عدم العرض بسبب مكتوب (جرّب الاعتراض أو إعادة التقديم)",
    data: {
      employment: "employed_full",
      maritalStatus: "divorced",
      city: "jeddah",
      monthlyIncome: 6300,
      dependents: 3,
      age: 47,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sijil-usra.pdf" },
      { documentType: "salary_certificate", filename: "taarif-ratib.pdf" },
    ],
    facts: [
      income(6300, "تعريف الراتب يثبت الدخل الشهري المصرّح به."),
      dependents(3),
      health("healthy", "لا تقارير طبية، وأفراد الأسرة أصحاء بحسب المقابلة."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
    decision: {
      reason:
        "مبلغ النفقة حسب جدول المعيار 900 ريال لثلاثة معالين في شريحة دخلها (3 × 300)، وهو دون أقل مبلغ للنفقة 1,200 ريال، فلا تستحق الأسرة النفقة ولا يُعرض الطلب على اللجنة.",
      applicantReasonAr:
        "مبلغ النفقة المستحق لأسرتك حسب جدول المعيار دون أقل مبلغ للنفقة، فلا تستحق الأسرة النفقة الشهرية. ويحق لك الاعتراض خلال المهلة المعلنة أو إعادة التقديم إن تغير دخلك أو عدد معاليك.",
    },
  },
  {
    phone: "0500000006",
    name: "فهد سليمان",
    product: "nafaqa",
    scenario: "awaiting_decision",
    scenarioLabel:
      "عامل بأجر يومي بستة معالين: أحاله الباحث، وأُغلقت الجولة بأغلبية (2 من 3)، وينتظر قرار رئيس اللجنة",
    data: {
      employment: "other",
      employmentOtherText: "يعمل بالأجر اليومي في البناء",
      maritalStatus: "married",
      city: "other",
      cityOtherText: "تبوك",
      monthlyIncome: 2900,
      dependents: 6,
      age: 44,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sijil-usra.pdf" },
      { documentType: "bank_statement", filename: "kashf-hisab.pdf" },
    ],
    facts: [
      income(2900, "كشف الحساب لآخر ثلاثة أشهر يثبت متوسط دخل الأجر اليومي."),
      dependents(6),
      health("healthy", "لا تقارير طبية، وأفراد الأسرة أصحاء بحسب المقابلة."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
  },
  {
    phone: "0500000007",
    name: "ريم إبراهيم",
    product: "nafaqa",
    scenario: "proxy",
    scenarioLabel:
      "أرملة في السابعة والستين تعول ابنتها وحفيديها: قدّم ابنها الطلب بالنيابة مع مستند الصفة، وتدخل برقمها فترى طلبها",
    data: {
      employment: "job_seeker",
      maritalStatus: "widowed",
      city: "riyadh",
      monthlyIncome: 1300,
      dependents: 3,
      age: 67,
      housingOwnership: "rent",
    },
    recommendation: NAFAQA_RECOMMENDATION,
  },
  {
    phone: "0500000008",
    name: "ماجد يوسف",
    product: "nafaqa",
    scenario: "reopened",
    scenarioLabel:
      "اعتمده رئيس اللجنة بعد جولة بالإجماع، ثم أعاد صاحب الاعتماد فتح القرار لبلاغ بتغير الدخل، فيحتاج إعادة دراسة وإحالة جديدة",
    data: {
      employment: "employed_full",
      maritalStatus: "married",
      city: "dammam",
      monthlyIncome: 3000,
      dependents: 5,
      age: 52,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sijil-usra.pdf" },
      { documentType: "salary_certificate", filename: "taarif-ratib.pdf" },
    ],
    facts: [
      income(3000, "تعريف الراتب يثبت الدخل الشهري المصرّح به."),
      dependents(5),
      health("healthy", "لا تقارير طبية، وأفراد الأسرة أصحاء بحسب المقابلة."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
    decision: {
      reason: "استوفت الحالة معيار النفقة بعد الدراسة وتصويت اللجنة بالإجماع.",
      applicantReasonAr: "استوفى طلبك معيار النفقة الشهرية بعد دراسة الحالة وتصويت اللجنة.",
    },
  },
  {
    phone: "0500000009",
    name: "لمى خالد",
    product: "rent",
    scenario: "completion_requested",
    scenarioLabel:
      "إيجار: طلب الباحث عقد الإيجار المجدد وقيمته السنوية الجديدة بمهلة 30 يومًا (جرّب الرفع المرحلي ثم «أرسل المطلوب»)",
    data: {
      employment: "employed_full",
      maritalStatus: "divorced",
      city: "jeddah",
      monthlyIncome: 2600,
      dependents: 3,
      age: 34,
      householdHealthStatus: "healthy",
      annualContractRent: 18000,
    },
    recommendation: RENT_RECOMMENDATION,
  },
  {
    phone: "0500000012",
    name: "بدر فهد",
    product: "nafaqa",
    scenario: "draft",
    scenarioLabel: "مسودة نفقة محفوظة لم تُقدَّم بعد، ينقصها عدد المعالين (جرّب «أكمل طلبك»)",
    data: {
      employment: "employed_full",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 2700,
      age: 33,
      housingOwnership: "rent",
    },
    omit: ["dependents"],
    recommendation: NAFAQA_RECOMMENDATION,
  },
  {
    phone: "0500000013",
    name: "تركي عبدالعزيز",
    product: "nafaqa",
    scenario: "appealed",
    scenarioLabel:
      "رفضه رئيس اللجنة بعد جولة بأقلية موافقة (1 من 3)، فاعترض بصك إعالة محدّث: اعتراض مستلم في طابور صاحبي الاعتماد (جرّب «ابدأ المراجعة» من authority2@local.test)",
    data: {
      employment: "employed_full",
      maritalStatus: "married",
      city: "riyadh",
      monthlyIncome: 4800,
      dependents: 4,
      age: 39,
      housingOwnership: "rent",
    },
    documents: [
      { documentType: "family_record", filename: "sijil-usra.pdf" },
      { documentType: "salary_certificate", filename: "taarif-ratib.pdf" },
    ],
    facts: [
      income(4800, "تعريف الراتب يثبت الدخل الشهري المصرّح به."),
      dependents(4),
      health("healthy", "لا تقارير طبية، وأفراد الأسرة أصحاء بحسب المقابلة."),
    ],
    recommendation: NAFAQA_RECOMMENDATION,
    decision: {
      reason:
        "صوتت اللجنة بأقلية موافقة (1 من 3) بعد الاطلاع على دراسة الحالة، والمجموع النهائي 41 من 100 (15 + 10 + 6 + 10 + 0)، دون النقاط المطلوبة للقبول (65)، فلا يُعتمد الطلب.",
      applicantReasonAr:
        "لم يبلغ طلبك النقاط المطلوبة للقبول بعد دراسة الحالة وتصويت اللجنة، ويمكنك الاعتراض خلال المهلة المعلنة.",
    },
  },
  {
    phone: "0500000014",
    name: "سعاد علي",
    product: "emergency",
    scenario: "escalated",
    scenarioLabel:
      "إعانة طارئة لحريق في المنزل: سجّل الباحث حكمًا بشريًا مسببًا، وصعّد سؤالين إلى مسؤول السياسة أجاب عن أحدهما وبقي الآخر مفتوحًا (جرّب «تصعيدات الأحكام» من policy@local.test)",
    data: {
      employment: "job_seeker",
      maritalStatus: "widowed",
      city: "jeddah",
      monthlyIncome: 2100,
      familySize: "size_5_6",
      age: 50,
      housingStatus: "owned",
      householdHealthStatus: "healthy",
      debtRepaymentStatus: "no_debt",
      socialSecurityBeneficiary: "yes",
      governmentAidBeneficiary: "yes",
      priorOrgBenefits: ["none"],
      justification:
        "احترق المطبخ وغرفة المعيشة، ولا تأمين على المنزل، ودخلي من الضمان لا يكفي لإصلاح ما تلف.",
      incidentDescription:
        "حريق من تماس كهربائي في المطبخ امتد إلى غرفة المعيشة، بتقرير جهة الحماية المدنية، وتلفت الأجهزة والأثاث.",
      incidentType: "fire",
      requestedAmount: 15000,
    },
    documents: [{ documentType: "emergency_evidence", filename: "taqrir-difa-madani.pdf" }],
    recommendation: {
      text: "درست الحالة وتقرير جهة الحماية المدنية، وأوصي بعرضها على اللجنة بمبلغ تقرره ضمن السقف.",
      amount: 15000,
      recipientType: "applicant",
    },
  },
  {
    phone: "0500000015",
    name: "حمد عبدالله",
    product: "nafaqa",
    scenario: "household",
    scenarioLabel:
      "أسرة بخمسة معالين منهم ثلاثة أولاد وأمه: ربط الباحث الطلب بأسرة وأضاف أفرادها، فالمبلغ 2,700 بكل المعالين، ثم أحاله إلى اللجنة (جرّب فتح الجولة من chair@local.test)",
    data: {
      employment: "employed_full",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 3400,
      dependents: 5,
      age: 52,
      housingOwnership: "rent",
    },
    documents: [{ documentType: "family_record", filename: "sijil-usra.pdf" }],
    recommendation: {
      text: "درست الحالة وتحققت من الأسرة والدخل، وأوصي بعرضها على اللجنة بمبلغ النفقة من الجدول لكل المعالين.",
      recipientType: "applicant",
    },
  },
  {
    phone: "0500000016",
    name: "سارة حمد",
    product: "renovation",
    scenario: "items_round",
    scenarioLabel:
      "زوجة حمد: ترميم دورة المياه ومكيفان، بند بتقدير 16,400 وعرض 11,900 وبند مكيفين 3,900، وعرض السعر نفسه مسجل في طلب حمد (تنبيه بلا خصم)، ثم جولة مغلقة وقرار بالاعتماد والبندان بانتظار قرار الرئيس",
    data: {
      employment: "job_seeker",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 3400,
      familySize: "size_5_6",
      age: 40,
      housingStatus: "owned",
      householdHealthStatus: "healthy",
      debtRepaymentStatus: "no_debt",
      socialSecurityBeneficiary: "no",
      governmentAidBeneficiary: "yes",
      priorOrgBenefits: ["none"],
      justification:
        "دورة المياه متهالكة ويتسرب الماء منها إلى الغرف، ومكيفا غرفتي الأولاد معطلان، ودخل الأسرة لا يكفي للإصلاح.",
      renovationNeeds: [{ id: "plumbing" }, { id: "air_conditioners", count: 2 }],
      estimatedValue: 20300,
    },
    documents: [{ documentType: "price_quote", filename: "ard-sier.pdf" }],
    recommendation: {
      text: "درست الحالة والبنود وعروض الأسعار، وأوصي بعرضها على اللجنة بمبلغ عرض سعر الترميم الموثق، ولها أن تقرر في كل بند.",
      amount: 11900,
      recipientType: "service_provider",
    },
  },
  ...PROGRAM_DRAFT_PRODUCTS.map((product, index): ApplicantSpec => ({
    phone: `05000000${17 + index}`,
    name: `مسودة ${SAMPLE_SUPPORT_TYPES[product].name}`,
    product,
    scenario: "program_draft",
    scenarioLabel: `مسودة طلب «${SAMPLE_SUPPORT_TYPES[product].name}» مكتملة الإجابات، لقياس خطوات المتقدم على الجوال`,
    data: {},
    recommendation: { text: "مسودة لا تُحال.", recipientType: "applicant" },
  })),
  {
    phone: "0500000023",
    name: "نوال عبدالمحسن",
    product: "rent",
    scenario: "approved_with_benefit",
    scenarioLabel:
      "إيجار «نصف الإيجار»: دخل 7,600 وثلاثة معالين، والوفر الشهري في جدول الإيجار 3,200؛ اعتُمد بالإجماع، و15,000 (نصف عقد 30,000) للمؤجر اقترحها الباحث واعتمدها صاحبا الاعتماد",
    data: {
      employment: "employed_full",
      maritalStatus: "divorced",
      city: "dammam",
      monthlyIncome: 7600,
      dependents: 3,
      age: 46,
      householdHealthStatus: "healthy",
      annualContractRent: 30000,
    },
    documents: [{ documentType: "salary_certificate", filename: "taarif-ratib.pdf" }],
    facts: [
      income(7600, "تعريف الراتب يثبت الدخل الشهري المصرّح به."),
      dependents(3),
      contractRent(30000),
    ],
    recommendation: RENT_RECOMMENDATION,
    decision: {
      reason:
        "بلغت الحالة النقاط المطلوبة للقبول (65 من 100) بعد التصويت (48 + 25 = 73)، وتصنيف جدول الإيجار «نصف الإيجار» لوفر شهري 3,200 ريال (8,400 − 5,200).",
      applicantReasonAr:
        "استوفى طلبك معيار سداد الإيجار بعد دراسة الحالة وتصويت اللجنة، ويُصرف نصف قيمة العقد للمؤجر.",
    },
    benefit: {
      rationale:
        "نصف قيمة عقد الإيجار السنوي الموثق (30,000) بحسب تصنيف «نصف الإيجار»، ويُصرف للمؤجر بعد التحقق منه.",
    },
  },
  {
    phone: "0500000024",
    name: "منصور حمد",
    product: "debts",
    scenario: "approved_with_benefit",
    scenarioLabel:
      "سداد دين علاج قائم منذ 2021 بلا جدولة: اعتمدته اللجنة بالإجماع، و30,000 للدائن (المستشفى) ضمن سقف 35,000، باعتمادين",
    data: {
      employment: "retired",
      maritalStatus: "married",
      city: "jeddah",
      monthlyIncome: 4500,
      familySize: "size_7_8",
      age: 61,
      housingStatus: "rent",
      householdHealthStatus: "chronic_illness",
      debtType: "medical",
      creditorCategory: "healthcare_provider",
      debtTotal: 38000,
      debtMonthlyInstallment: 1200,
      creditorName: "مستشفى أهلي",
      debtStartDate: "2021-04-12",
      debtLastPaymentDate: "2023-01-05",
      debtJustification:
        "فاتورة علاج طارئ لزوجتي في مستشفى أهلي لتعذر سرير في المستشفى الحكومي، قسّطتها ثم تعثرت بعد تقاعدي.",
      socialSecurityBeneficiary: "no",
      governmentAidBeneficiary: "yes",
      priorOrgBenefits: ["none"],
      requestDescription: "سداد المتبقي من فاتورة العلاج للمستشفى مباشرة.",
      requestedAmount: 38000,
    },
    documents: [{ documentType: "debt_statement", filename: "kashf-madyuniya.pdf" }],
    facts: [
      [
        "debtStartDate",
        "تاريخ بداية الدين",
        "2021-04-12",
        "كشف مديونية الدائن يثبت تاريخ بداية الدين.",
      ],
    ],
    judgments: {
      "debts.condition.documented":
        "كشف حساب المستشفى يثبت أن الدين على المتقدم والمبلغ المتبقي 38,000.",
      "debts.condition.standing.unscheduled":
        "خطاب المستشفى يؤكد أنه لم يُتفق على جدولة للدين منذ آخر سداد في يناير 2023.",
      "debts.condition.essential": "الفاتورة لعلاج طارئ لزوجة المتقدم بحسب تقرير المستشفى.",
      "debts.condition.no_new_debt":
        "لا يظهر في كشف حساب المتقدم أي قرض جديد في الأشهر الستة الماضية.",
      "debts.condition.means":
        "سبعة أفراد يعيشون على معاش 4,500، ولا مدخرات لديهم بحسب كشف الحساب والمقابلة.",
    },
    recommendation: {
      text: "درست الحالة وكشف المديونية وخطاب المستشفى، وأوصي بعرضها على اللجنة بسداد 30,000 للدائن مباشرة ضمن السقف.",
      amount: 30000,
      recipientType: "creditor",
    },
    decision: {
      reason:
        "استوفت الحالة شروط سداد الديون بعد الدراسة وتصويت اللجنة بالإجماع: دين علاج موثق بلا جدولة، ولا تكفي موارد الأسرة لسداده.",
      applicantReasonAr:
        "اعتُمد طلبك لسداد الدين بعد دراسة الحالة وتصويت اللجنة، ويُصرف المبلغ للدائن مباشرة.",
    },
    benefit: {
      rationale:
        "سداد 30,000 من دين العلاج للدائن مباشرة، بالمبلغ الذي أوصت به الدراسة وقررته اللجنة ضمن السقف.",
      proposedAmount: 30000,
    },
  },
  {
    phone: "0500000025",
    name: "عائشة فيصل",
    product: "health",
    scenario: "approved_with_benefit",
    scenarioLabel:
      "علاج صحي: قسطرة لإغلاق ثقب في قلب طفلة، تكلفتها 26,000 وموعد المستشفى الحكومي بعد ثمانية أشهر؛ 22,000 للمستشفى ضمن السقف (25,000) بشرط صرف، باعتمادين",
    data: {
      employment: "job_seeker",
      maritalStatus: "widowed",
      city: "riyadh",
      monthlyIncome: 2400,
      familySize: "size_3_4",
      age: 38,
      housingStatus: "rent",
      householdHealthStatus: "chronic_illness",
      debtRepaymentStatus: "no_debt",
      socialSecurityBeneficiary: "yes",
      governmentAidBeneficiary: "yes",
      priorOrgBenefits: ["none"],
      justification:
        "ابنتي تحتاج عملية عاجلة، وموعد المستشفى الحكومي بعد ثمانية أشهر، ولا تأمين لدينا ودخلي من الضمان.",
      conditionDescription:
        "ابنتي (6 سنوات) مولودة بثقب في القلب، وتحتاج قسطرة لإغلاقه بتقرير استشاري القلب.",
      conditionCategory: "surgery",
      estimatedAmount: 26000,
    },
    documents: [{ documentType: "medical_report", filename: "taqrir-tibbi.pdf" }],
    judgments: {
      "health.condition.medical_report":
        "تقرير استشاري القلب هذا الشهر يوصي بإغلاق الثقب بالقسطرة قبل بدء الدراسة.",
      "health.condition.not_insured": "أكدت الأسرة بإقرار مكتوب أنه لا تأمين صحي للطفلة.",
      "health.condition.late_appointment":
        "أقرب موعد في المستشفى الحكومي بعد ثمانية أشهر، والطبيب حدد مدة لا تزيد على شهرين.",
      "health.condition.means":
        "دخل الأسرة 2,400 من الضمان، ولا يغطي تكلفة 26,000 ولا جزءًا كبيرًا منها.",
    },
    recommendation: {
      text: "درست الحالة والتقرير الطبي وعرض المستشفى، وأوصي بعرضها على اللجنة بمساهمة 22,000 تُصرف للمستشفى ضمن السقف.",
      amount: 22000,
      recipientType: "service_provider",
    },
    decision: {
      reason:
        "استوفت الحالة شروط المساعدة العلاجية بعد الدراسة وتصويت اللجنة بالإجماع: علاج موصى به لا يغطيه تأمين، وموعده الحكومي متأخر.",
      applicantReasonAr:
        "اعتُمد طلب العلاج بعد دراسة الحالة وتصويت اللجنة، ويُصرف المبلغ للمستشفى المعالج.",
    },
    benefit: {
      rationale:
        "مساهمة 22,000 في تكلفة القسطرة تُصرف للمستشفى المعالج، بحد السقف الذي قررته اللجنة.",
      proposedAmount: 22000,
      disbursementConditions: ["تقرير المستشفى بقبول الحالة وموعد العملية قبل الصرف."],
    },
  },
];

/** تسميات الحالات ونتائج الجولات في السجل والملخص هي تسميات المنصة نفسها (shared/presentationLabels.ts)، لا نسخة مكررة تنحرف عنها. */
const systemLabel = (value: string | null | undefined) =>
  value ? arabicSystemLabel(value, value) : "—";

const toE164 = (phone: string) => phone.replace(/^0/, "+966");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** مفتاح منع التكرار لكل فعل كاتب (uuid)، كما ترسله الواجهة. */
const key = () => randomUUID();
const log = (message: string) => console.log(`[seed] ${message}`);

// ---------------------------------------------------------------------------------------------
// HTTP / tRPC
// ---------------------------------------------------------------------------------------------
type CallResult<T = any> =
  | { ok: true; data: T; session?: string; otpDevice?: string }
  | { ok: false; code?: string; message: string; session?: string; otpDevice?: string };

async function call<T = any>(
  kind: "query" | "mutation",
  path: string,
  input?: unknown,
  token?: string,
  extraCookie?: string
): Promise<CallResult<T>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const cookies = [token ? `app_session_id=${token}` : null, extraCookie].filter(Boolean);
  if (cookies.length) headers.Cookie = cookies.join("; ");
  const res =
    kind === "query"
      ? await fetch(
          `${APP_URL}/api/trpc/${path}${input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`}`,
          { headers }
        )
      : await fetch(`${APP_URL}/api/trpc/${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ json: input ?? null }),
        });
  const body = (await res.json().catch(() => ({}))) as any;
  const setCookies = res.headers.getSetCookie?.() ?? [];
  const session = setCookies
    .map(cookie => cookie.match(/^app_session_id=([^;]*)/)?.[1])
    .find(Boolean);
  // كوكي المتصفح الذي يضعه طلب الرمز، ويعاد مع التحقق كما يفعل المتصفح (server/auth/otp.ts).
  const otpDevice = setCookies.map(cookie => cookie.match(/^otp_device=[^;]*/)?.[0]).find(Boolean);
  if (body.error)
    return {
      ok: false,
      code: body.error.json?.data?.code,
      message: body.error.json?.message ?? `HTTP ${res.status}`,
      session,
      otpDevice,
    };
  return { ok: true, data: body.result?.data?.json as T, session, otpDevice };
}

/** يستدعي إجراءً ويرمي خطأً عربيًا واضحًا عند الفشل. */
async function must<T = any>(
  label: string,
  kind: "query" | "mutation",
  path: string,
  input?: unknown,
  token?: string
): Promise<T> {
  const result = await call<T>(kind, path, input, token);
  if (!result.ok) throw new SeedError(`تعذر ${label} (${path}): ${result.message}`);
  return result.data;
}

async function waitForApp(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${APP_URL}/healthz`);
      if (res.status === 200) return;
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(2000);
  }
  throw new SeedError(
    `المنصة لم تصبح جاهزة خلال ${Math.round(timeoutMs / 1000)} ثانية على ${APP_URL}/healthz (${last}). تحقق من: docker compose -f docker-compose.local.yml logs app`
  );
}

// ---------------------------------------------------------------------------------------------
// قاعدة البيانات
// ---------------------------------------------------------------------------------------------
async function requireDb() {
  if (!process.env.DATABASE_URL)
    throw new SeedError("DATABASE_URL غير مضبوط في بيئة حاوية التجهيز.");
  const db = await getDb();
  if (!db) throw new SeedError("تعذر الاتصال بقاعدة البيانات.");
  return db;
}
type Db = Awaited<ReturnType<typeof requireDb>>;

async function closeDb(db: Db | null) {
  const pool = (db as unknown as { $client?: { end?: (callback: () => void) => unknown } } | null)
    ?.$client;
  if (pool?.end)
    await new Promise<void>(resolve => {
      try {
        pool.end!(() => resolve());
      } catch {
        resolve();
      }
    });
}

type StaffState = StaffSpec & { userId: number; totpSecret: string };

/**
 * ينشئ الحساب إن لم يوجد (بأدواره في user_roles)، أو يعيد أدواره إلى أدوار خانته ويعيد تفعيله إن عُطّل،
 * ثم يضبط كلمة مرور معروفة وسر مصادقة جديدًا مفعلًا، ويبطل الجلسات القائمة.
 */
async function prepareStaff(db: Db, spec: StaffSpec): Promise<StaffState> {
  const provisioned = await provisionStaffUser({
    email: spec.email,
    name: spec.name,
    roles: spec.roles,
    enable: true,
  });
  const totpSecret = generateTotpSecret();
  const encryptionKey = requireDataEncryptionKey();
  const now = new Date();
  await db
    .update(users)
    .set({
      name: spec.name,
      role: "staff",
      disabledAt: null,
      loginMethod: "password",
      passwordHash: await hashPassword(spec.password),
      mustChangePassword: 0,
      failedLoginCount: 0,
      lockedUntil: null,
      // نفس طريقة الخادم: AES-256-GCM مع سياق totp:<userId> (server/auth/staff.ts).
      totpSecretEncrypted: encryptSecret(totpSecret, encryptionKey, `totp:${provisioned.userId}`),
      totpEnabledAt: now,
      totpLastUsedStep: null,
    })
    .where(eq(users.id, provisioned.userId));
  await drizzleAuthStore.revokeUserSessions(provisioned.userId, now, null);
  log(
    `${provisioned.action === "created" ? "أُنشئ" : "أُعيد تعيين"} حساب ${spec.email} (رقم ${provisioned.userId}) — ${roleLabel(provisioned.roles)}`
  );
  return { ...spec, userId: provisioned.userId, totpSecret };
}

/** بعد انتهاء التجهيز: لا جلسات للسكربت، والعداد صفر، وخطوة TOTP فارغة حتى يدخل المستخدم فورًا بالرمز الحالي. */
async function releaseStaff(db: Db, staff: StaffState[]) {
  const now = new Date();
  for (const person of staff) {
    await db
      .update(users)
      .set({ failedLoginCount: 0, lockedUntil: null, totpLastUsedStep: null })
      .where(eq(users.id, person.userId));
    await drizzleAuthStore.revokeUserSessions(person.userId, now, null);
  }
}

type ApplicantRow = {
  name: string;
  phone: string;
  scenario: string;
  referenceCode: string | null;
  state: string | null;
  onBehalf: boolean;
};

async function readApplicants(db: Db): Promise<ApplicantRow[]> {
  const phones = APPLICANTS.map(item => toE164(item.phone));
  const holders = await db
    .select({ id: users.id, phone: users.phone })
    .from(users)
    .where(inArray(users.phone, phones));
  const rows: ApplicantRow[] = [];
  for (const spec of APPLICANTS) {
    const holder = holders.find(item => item.phone === toE164(spec.phone));
    const app = holder
      ? (
          await db
            .select({
              referenceCode: supportApplications.referenceCode,
              state: supportApplications.state,
              submittedByUserId: supportApplications.submittedByUserId,
            })
            .from(supportApplications)
            .where(eq(supportApplications.applicantUserId, holder.id))
            .orderBy(desc(supportApplications.id))
            .limit(1)
        )[0]
      : undefined;
    rows.push({
      name: spec.name,
      phone: spec.phone,
      scenario: spec.scenarioLabel,
      referenceCode: app?.referenceCode ?? null,
      state: app?.state ?? null,
      onBehalf: Boolean(app?.submittedByUserId),
    });
  }
  return rows;
}

async function policyVersionExists(
  db: Db,
  name: string,
  status: "published" | "draft"
): Promise<boolean> {
  const rows = await db
    .select({ id: criteriaPolicyVersions.id })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicyVersions.policyId, criteriaPolicies.id))
    .where(and(eq(criteriaPolicies.name, name), eq(criteriaPolicyVersions.status, status)))
    .limit(1);
  return Boolean(rows[0]);
}

async function policyIdByName(db: Db, name: string): Promise<number | null> {
  const rows = await db
    .select({ id: criteriaPolicies.id })
    .from(criteriaPolicies)
    .where(eq(criteriaPolicies.name, name))
    .limit(1);
  return rows[0]?.id ?? null;
}

async function applicantHasApplication(db: Db, phone: string): Promise<boolean> {
  const holder = (
    await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.phone, toE164(phone)))
      .limit(1)
  )[0];
  if (!holder) return false;
  const app = await db
    .select({ id: supportApplications.id })
    .from(supportApplications)
    .where(eq(supportApplications.applicantUserId, holder.id))
    .limit(1);
  return Boolean(app[0]);
}

function writeHelperFile(staff: StaffState[], applicants: ApplicantRow[]) {
  mkdirSync(dirname(HELPER_FILE), { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    groups: STAFF_GROUP_LABELS,
    staff: staff.map(person => ({
      key: person.key,
      name: person.name,
      roles: person.roles,
      roleLabel: roleLabel(person.roles),
      group: person.group,
      groupLabel: STAFF_GROUP_LABELS[person.group],
      journey: person.journey,
      email: person.email,
      password: person.password,
      totpSecret: person.totpSecret,
    })),
    applicants: applicants.map(item => ({
      name: item.name,
      phone: item.phone,
      scenario: item.scenario,
      referenceCode: item.referenceCode,
      state: item.state,
      onBehalf: item.onBehalf,
    })),
  };
  const temp = `${HELPER_FILE}.tmp`;
  writeFileSync(temp, JSON.stringify(payload, null, 2), "utf8");
  renameSync(temp, HELPER_FILE);
}

// ---------------------------------------------------------------------------------------------
// الدخول الحقيقي
// ---------------------------------------------------------------------------------------------
const staffSessions = new Map<StaffKey, string>();
const lastTotpStep = new Map<StaffKey, number>();

async function staffToken(person: StaffState): Promise<string> {
  const cached = staffSessions.get(person.key);
  if (cached) return cached;
  // لا يُقبل الرمز نفسه مرتين في خطوة الثلاثين ثانية: ننتظر الخطوة التالية بدل محاولة خاطئة تحتسب على الحساب.
  const used = lastTotpStep.get(person.key);
  while (used !== undefined && Math.floor(Date.now() / (TOTP_STEP_SECONDS * 1000)) <= used)
    await sleep(1000);
  const login = await must<{ next: string; pendingToken: string }>(
    `دخول ${person.email}`,
    "mutation",
    "auth.staffLogin",
    { email: person.email, password: person.password }
  );
  if (login.next !== "totp")
    throw new SeedError(
      `الحساب ${person.email} لم يطلب رمز المصادقة كما يُتوقع (الخطوة: ${login.next}).`
    );
  const step = Math.floor(Date.now() / (TOTP_STEP_SECONDS * 1000));
  const verified = await call<{ next: string }>("mutation", "auth.staffVerifyTotp", {
    pendingToken: login.pendingToken,
    code: generateSync({ secret: person.totpSecret }),
  });
  lastTotpStep.set(person.key, step);
  if (!verified.ok)
    throw new SeedError(`تعذر التحقق برمز المصادقة للحساب ${person.email}: ${verified.message}`);
  if (verified.data.next !== "done" || !verified.session)
    throw new SeedError(`لم تُفتح جلسة للحساب ${person.email} (الخطوة: ${verified.data.next}).`);
  staffSessions.set(person.key, verified.session);
  log(`دخل ${person.email} (${roleLabel(person.roles)}) بكلمة المرور ورمز المصادقة`);
  return verified.session;
}

async function applicantToken(spec: ApplicantSpec): Promise<string> {
  const e164 = toE164(spec.phone);
  const before = Date.now() - 1000;
  const sent = await call("mutation", "auth.requestOtp", { phone: spec.phone });
  if (!sent.ok) throw new SeedError(`تعذر طلب رمز التحقق للرقم ${spec.phone}: ${sent.message}`);
  let code: string | null = null;
  for (let attempt = 0; attempt < 20 && !code; attempt += 1) {
    const res = await fetch(`${HELPER_URL}/codes/${encodeURIComponent(e164)}`).catch(() => null);
    if (res?.ok) {
      const entry = (await res.json()) as { code: string; at: number };
      if (entry.at >= before) code = entry.code;
    }
    if (!code) await sleep(500);
  }
  if (!code)
    throw new SeedError(
      `لم يصل رمز التحقق للرقم ${spec.phone} إلى مساعد التجربة (${HELPER_URL}). تحقق من: docker compose -f docker-compose.local.yml logs helper`
    );
  const verified = await call(
    "mutation",
    "auth.verifyOtp",
    { phone: spec.phone, code, name: spec.name },
    undefined,
    sent.otpDevice
  );
  if (!verified.ok || !verified.session)
    throw new SeedError(
      `تعذر دخول المتقدم ${spec.phone} برمز التحقق: ${verified.ok ? "لم تُفتح جلسة" : verified.message}`
    );
  return verified.session;
}

// ---------------------------------------------------------------------------------------------
// البرامج: البرامج النموذجية الستة، ومسودة مراجعة لكل برنامج
// ---------------------------------------------------------------------------------------------
async function supportTypeId(name: string): Promise<number> {
  const types = await must<Array<{ id: number; name: string }>>(
    "قراءة أنواع الدعم",
    "query",
    "supportTypes.list"
  );
  const type = types.find(item => item.name === name);
  if (!type) throw new SeedError(`نوع الدعم «${name}» غير موجود.`);
  return type.id;
}

/**
 * نقل منفّذ بناء البرامج عبر HTTP بجلسات حسابات التجربة: المحرر مسؤول السياسة، والناشر صاحب الاعتماد الأول (حسابان حقيقيان مختلفان، فلا
 * استثناء معلن ولا حساب مختلق). الخطأ يحمل رمز tRPC في code ليميز المنفّذ التعارض (CONFLICT) عن غيره.
 */
function sampleTransport(staff: Record<StaffKey, StaffState>): SampleTransport {
  return {
    call: async (actor: SampleActor, kind, path, input) => {
      const token = await staffToken(actor === "editor" ? staff.policy : staff.authority1);
      const result = await call(kind, path, input, token);
      if (!result.ok)
        throw Object.assign(new SeedError(`تعذر ${path}: ${result.message}`), {
          code: result.code,
        });
      return result.data;
    },
  };
}

async function programsPublished(db: Db): Promise<boolean> {
  for (const product of SAMPLE_PRODUCTS)
    if (!(await policyVersionExists(db, SAMPLE_POLICY_NAMES[product], "published"))) return false;
  return true;
}

/**
 * مسودة مراجعة لكل برنامج من الستة (تبقى مسودة): يفتحها مسؤول السياسة في محرر المعايير (/admin?tab=criteria) فيتنقل بين خطواته الست،
 * ويرى صاحب الاعتماد زر النشر ولا يراه مسؤول السياسة. ويقيسها فحص الجوال بعبارة DRAFT_MARK. لا أثر لها على النسخ النشطة.
 */
const DRAFT_MARK = "مسودة المراجعة السنوية";
const draftSummary = (product: SampleProduct) =>
  `${DRAFT_MARK}: مراجعة «${SAMPLE_SUPPORT_TYPES[product].name}» قبل العرض على المجلس، ولم تُنشر.`;

async function reviewDraftExists(db: Db, product: SampleProduct): Promise<boolean> {
  const rows = await db
    .select({ id: criteriaPolicyVersions.id })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicyVersions.policyId, criteriaPolicies.id))
    .where(
      and(
        eq(criteriaPolicies.name, SAMPLE_POLICY_NAMES[product]),
        eq(criteriaPolicyVersions.status, "draft"),
        eq(criteriaPolicyVersions.changeSummary, draftSummary(product))
      )
    )
    .limit(1);
  return Boolean(rows[0]);
}

async function needsReviewDrafts(db: Db): Promise<boolean> {
  for (const product of SAMPLE_PRODUCTS) if (!(await reviewDraftExists(db, product))) return true;
  return false;
}

/** يبني البرامج الستة (الناقص وحده) ثم مسودات المراجعة الناقصة. يعيد معرّفات أنواع الدعم، وهل نُشر شيء الآن. */
async function ensurePrograms(
  db: Db,
  staff: Record<StaffKey, StaffState>
): Promise<{ typeIds: Record<SampleProduct, number>; publishedNow: boolean }> {
  const editor = await staffToken(staff.policy);
  // مفاهيم البرامج ببطاقاتها الصريحة أولًا (ensureSampleDictionary داخل buildSamplePrograms)، ثم مفاهيم البداية للناقص وحده؛
  // التهيئة لا تكتب فوق صف موجود، فلو سبقت لبقيت تعريفاتها مكان تعريفات البرامج.
  const built = await buildSamplePrograms(sampleTransport(staff), { log });
  const boot = await must<{ message: string }>(
    "تهيئة قاموس المفاهيم",
    "mutation",
    "policyCatalog.bootstrapStarterFields",
    undefined,
    editor
  );
  log(boot.message);
  const publishedNow = built.programs.some(program => program.status === "published");
  for (const program of built.programs)
    log(
      `برنامج «${SAMPLE_SUPPORT_TYPES[program.product].name}»: ${program.status === "exists" ? "منشور مسبقًا" : "كتبه مسؤول السياسة ونشره صاحب الاعتماد الأول"} (النسخة ${program.versionId})`
    );
  for (const product of SAMPLE_PRODUCTS) {
    if (await reviewDraftExists(db, product)) continue;
    const policyId = await policyIdByName(db, SAMPLE_POLICY_NAMES[product]);
    if (!policyId)
      throw new SeedError(
        `لم يُعثر على معيار «${SAMPLE_POLICY_NAMES[product]}» لإضافة مسودة المراجعة.`
      );
    const draft = await must<{ versionId: number }>(
      `إنشاء مسودة مراجعة «${SAMPLE_SUPPORT_TYPES[product].name}»`,
      "mutation",
      "criteria.createDraft",
      sampleProgramPayload(product, built.supportTypes[product], {
        name: SAMPLE_POLICY_NAMES[product],
        policyId,
        changeSummary: draftSummary(product),
      }),
      editor
    );
    log(
      `كتب مسؤول السياسة مسودة مراجعة «${SAMPLE_SUPPORT_TYPES[product].name}» (النسخة ${draft.versionId})، ولم تُنشر`
    );
  }
  return { typeIds: built.supportTypes, publishedNow };
}

/** تفويض اعتماد الاستثناء (القاعدة 11): يمنحه صاحب الاعتماد الأول للثاني، لا مانح الدور. متساوي الأثر: تفويض سارٍ قائم = لا منح. */
async function ensureDelegation(
  staff: Record<StaffKey, StaffState>,
  nafaqaTypeId: number
): Promise<string | null> {
  const authority = await staffToken(staff.authority1);
  const listed = await must<
    Array<{ delegateUserId: number; grantedByUserId: number; scope: string; active: boolean }>
  >("قراءة التفويضات", "query", "governance.delegations.list", {}, authority);
  if (
    listed.some(
      item =>
        item.active &&
        item.scope === "exception_approval" &&
        item.delegateUserId === staff.authority2.userId &&
        item.grantedByUserId === staff.authority1.userId
    )
  )
    return null;
  const granted = await must<{ delegationId: number }>(
    "منح تفويض اعتماد الاستثناء",
    "mutation",
    "governance.delegations.grant",
    {
      delegateUserId: staff.authority2.userId,
      scope: "exception_approval",
      supportTypeId: nafaqaTypeId,
      maxAmount: 3000,
      effectiveFrom: new Date().toISOString(),
      documentReference: DELEGATION_REFERENCE,
      idempotencyKey: key(),
    },
    authority
  );
  return `تفويض اعتماد الاستثناء رقم ${granted.delegationId} لصاحب الاعتماد الثاني (النفقة، حتى 3,000 ريال) بمنح صاحب الاعتماد الأول`;
}

/** نص حسم بند «منح الأدوار الحساسة» وقيمته: بلا قائمة رموز، والمعامِلات الآلية بلا sodExceptions. */
const SENSITIVE_GRANTS_RESOLUTION_AR =
  "يكفي مدير نظام واحد لمنح الأدوار الحساسة، بشروط: يُسجَّل كل منح ويُبلَّغ به أصحاب الاعتماد والمدقق، ولا يُستعمل استثناء من فصل المهام إلا إذا لم يوجد صاحب صلاحية آخر متاح. ولا استثناء من أن المبلغ لا يعتمده من اقترحه، وأن الاعتراض لا يراجعه من أصدر القرار.";
const SENSITIVE_GRANTS_RESOLVED_VALUE = {
  approvedBy: "صاحب الاعتماد (بيانات تجريبية)",
  approvedOn: "2026-01-15",
  recordedOutsidePlatform: true,
  source: "قرار تجريبي في بيانات العرض",
} as const;

/** يحسم بند «منح الأدوار الحساسة» بيد صاحب الاعتماد الأول إن كان مفتوحًا، ويعيد null إن كان محسومًا أو مستبدلًا من قبل (متساوي الأثر). */
async function ensureSensitiveGrantsResolved(
  staff: Record<StaffKey, StaffState>
): Promise<string | null> {
  const authority = await staffToken(staff.authority1);
  const current = await must<{ item: { status: string } }>(
    "قراءة بند «منح الأدوار الحساسة»",
    "query",
    "decisionRegister.get",
    { code: "sensitive-role-grants" },
    authority
  );
  if (current.item.status === "resolved" || current.item.status === "superseded") return null;
  await must(
    "حسم بند «منح الأدوار الحساسة»",
    "mutation",
    "decisionRegister.resolve",
    {
      code: "sensitive-role-grants",
      resolutionAr: SENSITIVE_GRANTS_RESOLUTION_AR,
      resolvedValue: SENSITIVE_GRANTS_RESOLVED_VALUE,
      effectiveFrom: new Date().toISOString(),
    },
    authority
  );
  return "حُسم بند «منح الأدوار الحساسة»: يكفي مدير نظام واحد بشروط مسجلة";
}

// ---------------------------------------------------------------------------------------------
// التقديم والدراسة
// ---------------------------------------------------------------------------------------------
const pdf = (label: string) =>
  "data:application/pdf;base64," +
  Buffer.from(`%PDF-1.4\n% local trial document: ${label}\n%%EOF\n`).toString("base64");

/** مستندات البرنامج الإلزامية بعد الهوية: عقد الإيجار لطلب الإيجار (قيمة الإيجار من العقد الموثق). */
const PROGRAM_DOCUMENTS: Readonly<
  Partial<Record<SampleProduct, ReadonlyArray<{ documentType: string; filename: string }>>>
> = {
  rent: [{ documentType: "rent_contract", filename: "aqd-ijar.pdf" }],
};

/** إجابات الطلب: إجابات التجربة لما لا يخص الحالة، ثم رقم الهوية من الجوال، ثم إجابات الأسرة، بلا المحذوف عمدًا. */
function applicantDataOf(spec: ApplicantSpec): Record<string, unknown> {
  const data: Record<string, unknown> = {
    ...completeSampleAnswers(spec.product),
    nationalId: nationalIdOf(spec.phone),
    ...spec.data,
  };
  for (const field of spec.omit ?? []) delete data[field];
  return data;
}

function documentsOf(spec: ApplicantSpec) {
  return [
    { documentType: "identity", filename: "hawiya.pdf" },
    ...(PROGRAM_DOCUMENTS[spec.product] ?? []),
    ...(spec.documents ?? []),
  ].map(item => ({
    ...item,
    mimeType: "application/pdf",
    base64: pdf(`${item.documentType} ${spec.phone}`),
  }));
}

/** يقدّم الطلب: المتقدم بنفسه برمز الجوال، أو مدخل الطلب بالنيابة لمستفيدة جديدة مع مستند إثبات الصفة، أو مسودة بلا مرفقات. */
async function submitFor(spec: ApplicantSpec, staff: Record<StaffKey, StaffState>, typeId: number) {
  if (spec.scenario === "proxy") {
    const created = await must<{
      applicationId: number;
      referenceCode: string;
      beneficiaryCreated: boolean;
    }>(
      "التقديم بالنيابة",
      "mutation",
      "applications.submitOnBehalf",
      {
        beneficiaryPhone: spec.phone,
        beneficiaryName: spec.name,
        capacity: "relative",
        capacityNote: "ابن المستفيدة، ويتابع طلبها لأنها لا تستخدم الجوال.",
        supportTypeId: typeId,
        applicantData: applicantDataOf(spec),
        documents: [
          ...documentsOf(spec),
          {
            documentType: "proxy_authorization",
            filename: "wakala.pdf",
            mimeType: "application/pdf",
            base64: pdf(`proxy ${spec.phone}`),
          },
        ],
        idempotencyKey: key(),
      },
      await staffToken(staff.proxy)
    );
    log(
      `  قدّم مدخل الطلب بالنيابة الطلب ${created.referenceCode}${created.beneficiaryCreated ? " وأُنشئ حساب المستفيدة" : ""}`
    );
    return created;
  }
  const token = await applicantToken(spec);
  if (spec.scenario === "draft" || spec.scenario === "program_draft") {
    // مسودة بلا مرفقات (لا رفع في المسودة)، ويكملها المتقدم من «طلباتي» ← «أكمل طلبك».
    const saved = await must<{ applicationId: number; referenceCode: string }>(
      "حفظ المسودة",
      "mutation",
      "applications.saveDraft",
      { supportTypeId: typeId, applicantData: applicantDataOf(spec), idempotencyKey: key() },
      token
    );
    await call("mutation", "auth.logout", undefined, token);
    log(`  حُفظت مسودة ${saved.referenceCode} دون تقديم`);
    return saved;
  }
  const submitted = await must<{ applicationId: number; referenceCode: string }>(
    "تقديم الطلب",
    "mutation",
    "applications.submit",
    {
      supportTypeId: typeId,
      applicantData: applicantDataOf(spec),
      documents: documentsOf(spec),
      idempotencyKey: key(),
    },
    token
  );
  await call("mutation", "auth.logout", undefined, token);
  log(`  قُدّم الطلب ${submitted.referenceCode}`);
  return submitted;
}

type Overview = {
  documents: Array<{ id: number; documentType?: string }>;
  tasks: Array<{ id: number; title: string; status: string }>;
};
type Applied = {
  state: string;
  blockerCount: number;
  evaluation?: {
    outcome?: string;
    outputs?: {
      amount?: {
        tableAmount?: string | null;
        belowMinimum?: boolean;
        approvalTier?: string | null;
        decisionCodes?: string[];
        notes?: Array<{ code: string }>;
      } | null;
      classification?: { value?: string | null } | null;
    };
  };
};

async function verifyDocuments(applicationId: number, researcher: string): Promise<Overview> {
  const overview = await must<Overview>(
    "قراءة مساحة الدراسة",
    "query",
    "casework.overview",
    { applicationId },
    researcher
  );
  for (const document of overview.documents) {
    await must(
      "التحقق من المرفق",
      "mutation",
      "casework.reviewDocument",
      {
        documentId: document.id,
        verificationState: "verified",
        reviewerNote: "طابق المرفق الأصل المقدم في المقابلة.",
      },
      researcher
    );
  }
  return overview;
}

/**
 * أحكام الباحث المسببة على شروط القالب التي يُطلب دليل مجهولها (human_judgment بـ whenUnknown = request_evidence)، قبل دراسة الحالة فلا تفتح القراءة
 * طلب دليل يوقف الإحالة. ما يشترط دليلًا يُسند بدليل موثق من المرفق الداعم. المبرر من بيانات الأسرة، ولا حكم بلا مبرر مكتوب لها.
 */
async function recordJudgments(
  applicationId: number,
  spec: ApplicantSpec,
  overview: Overview,
  researcher: string
) {
  if (spec.product === "nafaqa" || spec.product === "rent") return;
  const template = conditionProgramTemplates[spec.product] as unknown as {
    conditions: Array<{
      id: string;
      subject: string;
      whenUnknown: string;
      evaluation: { kind: string; judgmentKey?: string; requiresEvidence?: boolean };
    }>;
  };
  const supporting =
    overview.documents.find(item => item.documentType !== "identity") ?? overview.documents[0];
  for (const condition of template.conditions.filter(
    item => item.evaluation.kind === "human_judgment" && item.whenUnknown === "request_evidence"
  )) {
    const judgmentKey = condition.evaluation.judgmentKey!;
    const rationale = spec.judgments?.[judgmentKey];
    if (!rationale) throw new SeedError(`لا مبرر مكتوب لحكم ${judgmentKey} في طلب ${spec.phone}.`);
    const evidenceIds = condition.evaluation.requiresEvidence
      ? [await verifiedJudgmentEvidence(applicationId, judgmentKey, supporting?.id, researcher)]
      : [];
    await must(
      "تسجيل الحكم البشري",
      "mutation",
      "casework.recordJudgment",
      {
        applicationId,
        judgmentKey,
        scope: condition.subject,
        result: "satisfied",
        rationale,
        evidenceIds,
        idempotencyKey: key(),
      },
      researcher
    );
  }
  log(`  سجّل الباحث أحكامه المسببة على شروط البرنامج التي تحتاج حكمًا بشريًا`);
}

/** دليل موثق للحكم من مستند في الطلب، ويعيد رقمه. */
async function verifiedJudgmentEvidence(
  applicationId: number,
  judgmentKey: string,
  documentId: number | undefined,
  researcher: string
): Promise<number> {
  const evidence = await must<{ id: number }>(
    "إنشاء دليل الحكم",
    "mutation",
    "casework.createEvidence",
    {
      applicationId,
      documentId,
      evidenceType: "document",
      title: "مستند يثبت حكم الباحث",
      idempotencyKey: key(),
    },
    researcher
  );
  await must(
    "توثيق دليل الحكم",
    "mutation",
    "casework.reviewEvidence",
    {
      evidenceId: evidence.id,
      state: "verified",
      reviewerNote: "دليل مطابق للأصل بعد التحقق.",
      idempotencyKey: key(),
    },
    researcher
  );
  return evidence.id;
}

/** اسم المفهوم في القاموس لكل مفتاح: الحقيقة تُسجَّل باسم مفهومها في القاموس كما تختاره الواجهة من القائمة، لا باسم مكتوب يدويًا. */
let conceptNames: Map<string, string> | null = null;
async function conceptName(fieldKey: string, fallback: string): Promise<string> {
  if (!conceptNames)
    conceptNames = new Map(
      (
        await must<Array<{ key: string; name: string }>>(
          "قراءة قاموس المفاهيم",
          "query",
          "policyCatalog.listFields"
        )
      ).map(item => [item.key, item.name])
    );
  return conceptNames.get(fieldKey) ?? fallback;
}

/** دراسة الباحث: التحقق من المرفقات، وإثبات الحقائق من مستنداتها، وأحكام شروط القالب، ثم إعادة قراءة السياسة فيُسند الطلب إليه. */
async function study(
  applicationId: number,
  spec: ApplicantSpec,
  researcher: string
): Promise<Applied> {
  const overview = await verifyDocuments(applicationId, researcher);
  for (const [fieldKey, label, value, rationale] of spec.facts ?? []) {
    const fieldLabel = await conceptName(fieldKey, label);
    await must(
      `إثبات حقيقة «${fieldLabel}»`,
      "mutation",
      "casework.recordFact",
      {
        applicationId,
        fieldKey,
        fieldLabel,
        valueKind: "verified",
        value: { value },
        applicability: "applicable",
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: rationale,
        idempotencyKey: key(),
      },
      researcher
    );
  }
  await recordJudgments(applicationId, spec, overview, researcher);
  return must<Applied>(
    "اعتماد الحقائق وإعادة قراءة السياسة",
    "mutation",
    "casework.applyPolicyFacts",
    {
      applicationId,
      note: "اكتملت دراسة الحالة: تحقق من المرفقات وأثبت الحقائق من مستنداتها، وأعيدت قراءة السياسة.",
    },
    researcher
  );
}

// ---------------------------------------------------------------------------------------------
// اللجنة والجولات
// ---------------------------------------------------------------------------------------------
/** المصوتون في البذور (غير الرئيس): نصاب اللجنة floor(4/2)+1 = 3 من الرئيس والأعضاء الثلاثة. */
const VOTERS = ["member", "member2", "member3"] as const;
type VoterKey = (typeof VOTERS)[number];
type VoteValue = "approve" | "reject" | "abstain";
const COMMITTEE_SEATS: ReadonlyArray<{ key: StaffKey; memberRole: "chair" | "member" }> = [
  { key: "chair", memberRole: "chair" },
  ...VOTERS.map(key => ({ key, memberRole: "member" as const })),
];

/**
 * العضويات صراحة (لا عضوية تلقائية من الأدوار). يمنحها صاحب الاعتماد الأول، وهو غير مانح الدور. متساوية الأثر:
 * تُمنح الناقصة فقط، فلا تتكرر عند إعادة التشغيل.
 */
async function ensureCommitteeMemberships(staff: Record<StaffKey, StaffState>): Promise<string[]> {
  const authority = await staffToken(staff.authority1);
  const listed = await must<{
    committee: { id: number };
    memberships: Array<{ userId: number; memberRole: string; active: boolean }>;
  }>("قراءة عضويات اللجنة", "query", "committee.memberships.list", {}, authority);
  const granted: string[] = [];
  for (const seat of COMMITTEE_SEATS) {
    const person = staff[seat.key];
    if (listed.memberships.some(item => item.userId === person.userId && item.active)) continue;
    await must(
      "منح عضوية اللجنة",
      "mutation",
      "committee.memberships.grant",
      {
        committeeId: listed.committee.id,
        userId: person.userId,
        memberRole: seat.memberRole,
        effectiveFrom: new Date().toISOString(),
        idempotencyKey: key(),
      },
      authority
    );
    granted.push(`${person.name} (${seat.memberRole === "chair" ? "رئاسة" : "عضوية"})`);
  }
  // effectiveFrom بدقة الثانية: تسري العضويات قبل فتح أول جولة.
  if (granted.length) await sleep(1100);
  return granted;
}

/** الباحث يحيل الطلب بتوصيته المكتوبة، والموصى به ومستلمه لبرامج الشروط والضوابط (النفقة والإيجار يُحسب مبلغهما من القاعدة). */
function referralInput(applicationId: number, spec: ApplicantSpec) {
  return {
    applicationId,
    recommendationText: spec.recommendation.text,
    ...(spec.recommendation.amount !== undefined
      ? { recommendedAmount: spec.recommendation.amount }
      : {}),
    recipientType: spec.recommendation.recipientType,
    idempotencyKey: key(),
  };
}
async function refer(applicationId: number, spec: ApplicantSpec, researcher: string) {
  return must<{ packageId: number; contentHash: string }>(
    "إحالة الطلب إلى اللجنة",
    "mutation",
    "casework.referToCommittee",
    referralInput(applicationId, spec),
    researcher
  );
}

/** يفتح الرئيس الجولة، ويسجل كل مصوت حضوره ويفصح ثم يصوّت، ويغلق الرئيس الجولة إن طُلب. */
async function deliberate(
  applicationId: number,
  packageId: number,
  staff: Record<StaffKey, StaffState>,
  votes: Partial<Record<VoterKey, VoteValue>>,
  close = true
) {
  const chair = await staffToken(staff.chair);
  const opened = await must<{ roundId: number; roundNumber: number }>(
    "فتح جولة التصويت",
    "mutation",
    "committee.openRound",
    { applicationId, packageId, idempotencyKey: key() },
    chair
  );
  for (const [voter, value] of Object.entries(votes) as Array<[VoterKey, VoteValue]>) {
    const token = await staffToken(staff[voter]);
    await must(
      "تسجيل الحضور",
      "mutation",
      "committee.recordAttendance",
      {
        roundId: opened.roundId,
        userId: staff[voter].userId,
        attendance: "present",
        idempotencyKey: key(),
      },
      token
    );
    await must(
      "الإفصاح عن التعارض",
      "mutation",
      "committee.disclose",
      { roundId: opened.roundId, conflict: false, idempotencyKey: key() },
      token
    );
    await must(
      "التصويت",
      "mutation",
      "committee.castVote",
      { roundId: opened.roundId, packageId, value, idempotencyKey: key() },
      token
    );
  }
  const closed = close
    ? await must<{ category: string; outcome: string }>(
        "إغلاق الجولة",
        "mutation",
        "committee.closeRound",
        { roundId: opened.roundId, idempotencyKey: key() },
        chair
      )
    : null;
  return {
    roundId: opened.roundId,
    roundNumber: opened.roundNumber,
    category: closed?.category ?? null,
  };
}

/** القرار بعد جولة مغلقة بنتيجة، بلا voteSnapshot، ومعه العبارة التي يراها المتقدم للقرار النهائي. */
async function decide(
  applicationId: number,
  roundId: number,
  chair: string,
  result: "approved" | "rejected" | "more_information",
  decisionReason: string,
  extra: Record<string, unknown> = {}
) {
  return must<{ state: string }>(
    `تسجيل القرار (${result})`,
    "mutation",
    "applications.decide",
    { applicationId, roundId, result, decisionReason, idempotencyKey: key(), ...extra },
    chair
  );
}

/**
 * بصمة الاقتراح (proposal_hash_matches) كما يراها صاحب الاعتماد في benefits.getForApplication. إلزامية: تُطابق ما أعاده propose،
 * وإن غابت أو اختلفت توقفت التهيئة صراحة بدل إرسال اعتماد بلا بصمة يرفضه التحقق من المدخل.
 */
async function proposalHashOf(
  applicationId: number,
  proposalId: number,
  proposedHash: string,
  token: string
): Promise<string> {
  const view = await call("query", "benefits.getForApplication", { applicationId }, token);
  const shown = view.ok
    ? (JSON.stringify(view.data ?? {}).match(
        new RegExp(`"id":${proposalId},[^{}]*?"proposalHash":"([0-9a-f]{64})"`)
      )?.[1] ?? JSON.stringify(view.data ?? {}).match(/"proposalHash":"([0-9a-f]{64})"/)?.[1])
    : undefined;
  if (!/^[0-9a-f]{64}$/.test(proposedHash))
    throw new Error(
      `لم يُعِد benefits.propose بصمة الاقتراح ${proposalId}؛ لا يُرسل اعتماد بلا بصمة.`
    );
  if (shown && shown !== proposedHash)
    throw new Error(
      `بصمة الاقتراح ${proposalId} المعروضة على صاحب الاعتماد تخالف بصمة الاقتراح عند إنشائه.`
    );
  return proposedHash;
}

/** سلسلة المنفعة بأربعة أشخاص مختلفين (القاعدة 4): يقترح الباحث، ويراجع رئيس اللجنة، ويعتمد صاحبا اعتماد مختلفان. */
async function benefitChain(
  applicationId: number,
  spec: ApplicantSpec,
  staff: Record<StaffKey, StaffState>,
  researcher: string
) {
  const plan = spec.benefit!;
  const proposal = await must<{ proposalId: number; proposalHash: string; proposedAmount: string }>(
    "اقتراح المنفعة",
    "mutation",
    "benefits.propose",
    {
      applicationId,
      rationale: plan.rationale,
      ...(plan.proposedAmount !== undefined ? { proposedAmount: plan.proposedAmount } : {}),
      ...(plan.disbursementConditions
        ? { disbursementConditions: [...plan.disbursementConditions] }
        : {}),
      idempotencyKey: key(),
    },
    researcher
  );
  await must(
    "مراجعة اقتراح المنفعة",
    "mutation",
    "benefits.reviewProposal",
    {
      proposalId: proposal.proposalId,
      status: "approved",
      note: "راجعت المبلغ مع القاعدة المنشورة وقرار اللجنة والسقف، وهو مطابق.",
      idempotencyKey: key(),
    },
    await staffToken(staff.chair)
  );
  const proposalHash = await proposalHashOf(
    applicationId,
    proposal.proposalId,
    proposal.proposalHash,
    await staffToken(staff.authority1)
  );
  await must(
    "الاعتماد الأول",
    "mutation",
    "benefits.recordApproval",
    {
      proposalId: proposal.proposalId,
      note: "الاعتماد المستقل الأول قبل الصرف.",
      proposalHash,
      idempotencyKey: key(),
    },
    await staffToken(staff.authority1)
  );
  await must(
    "الاعتماد الثاني",
    "mutation",
    "benefits.recordApproval",
    {
      proposalId: proposal.proposalId,
      note: "الاعتماد المستقل الثاني قبل الصرف.",
      proposalHash,
      idempotencyKey: key(),
    },
    await staffToken(staff.authority2)
  );
  log(
    `  اقترح الباحث المنفعة ${proposal.proposedAmount} ريالًا (رقم ${proposal.proposalId})، وراجعها رئيس اللجنة، واعتمدها صاحبا الاعتماد الأول والثاني`
  );
}

// ---------------------------------------------------------------------------------------------
// سيناريوهات الأسر
// ---------------------------------------------------------------------------------------------
/** بنود الاستكمال لطلب الإيجار (لمى): عقد الإيجار المجدد، وقيمته السنوية الجديدة من حقول النموذج. */
const RENT_COMPLETION_ITEMS = [
  {
    code: "renewed_contract",
    documentType: "rent_contract",
    labelAr: "عقد الإيجار المجدد من منصة العقود الإيجارية",
  },
  { code: "contract_rent", factKey: "annualContractRent" },
];
/** بنود طلب المعلومات في قرار سالم: عقد الإيجار المجدد وكشف الحساب. */
const RENT_MORE_INFORMATION_ITEMS = [
  {
    code: "renewed_contract",
    documentType: "rent_contract",
    labelAr: "عقد الإيجار المجدد من منصة العقود الإيجارية",
  },
  {
    code: "bank_statement",
    documentType: "bank_statement",
    labelAr: "كشف حساب بنكي لآخر ثلاثة أشهر",
  },
];

type LinkResult = {
  householdId: number;
  created: boolean;
  matchedBy: "head_national_id" | "explicit" | null;
};

/**
 * أفراد الأسرة المعالون بعد رأسها، من إجابات الطلب: عدد المعالين (النفقة والإيجار) أو عدد أفراد الأسرة ناقص الرأس (بقية البرامج). المتزوج له زوج
 * أو زوجة، والباقي أولاد. فتطابق لقطة الأسرة ما صرّح به المتقدم وأثبته الباحث، ولا تظهر ملاحظة اختلاف بلا سبب.
 */
/** عدد أفراد الأسرة الذي تعتمده البذور لكل شريحة (قيمة تمثيلية). */
const FAMILY_SIZE_COUNT: Readonly<Record<string, number>> = {
  size_1_2: 2,
  size_3_4: 4,
  size_5_6: 6,
  size_7_8: 7,
  size_9_plus: 9,
};

function householdMembersOf(
  spec: ApplicantSpec
): Array<{ relation: "spouse" | "child"; isChild: boolean }> {
  const familySize =
    typeof spec.data.familySize === "string" ? FAMILY_SIZE_COUNT[spec.data.familySize] : undefined;
  const count =
    typeof spec.data.dependents === "number"
      ? spec.data.dependents
      : familySize !== undefined
        ? familySize - 1
        : 0;
  const married = spec.data.maritalStatus === "married";
  const members: Array<{ relation: "spouse" | "child"; isChild: boolean }> = [];
  if (married && count > 0) members.push({ relation: "spouse", isChild: false });
  while (members.length < count) members.push({ relation: "child", isChild: true });
  return members;
}

/** يضيف الباحث أفراد الأسرة المعالين أثناء الدراسة (قبل إعادة قراءة السياسة). */
async function addHouseholdMembers(applicationId: number, spec: ApplicantSpec, researcher: string) {
  const members = householdMembersOf(spec);
  for (const member of members) {
    await must(
      "إضافة فرد إلى الأسرة",
      "mutation",
      "casework.upsertHouseholdMember",
      {
        applicationId,
        relation: member.relation,
        isDependent: true,
        isChild: member.isChild,
        healthCondition: "healthy",
        effectiveFrom: riyadhDate(-1),
        idempotencyKey: key(),
      },
      researcher
    );
  }
  if (members.length)
    log(`  أضاف الباحث أفراد الأسرة المعالين (${members.length}) كما في سجل الأسرة`);
}
/** casework.linkHousehold أثناء الدراسة: بلا householdId يطابق رأس الطلب برقم هويته إن وُجد، وإلا أسرة جديدة. */
async function linkHousehold(applicationId: number, researcher: string): Promise<LinkResult> {
  return must<LinkResult>(
    "ربط الطلب بأسرة",
    "mutation",
    "casework.linkHousehold",
    { applicationId, idempotencyKey: key() },
    researcher
  );
}

async function runScenario(
  spec: ApplicantSpec,
  staff: Record<StaffKey, StaffState>,
  typeIds: Record<SampleProduct, number>
) {
  log(`— ${spec.name} (${spec.phone})، ${SAMPLE_SUPPORT_TYPES[spec.product].name}`);
  const { applicationId: id, referenceCode } = await submitFor(spec, staff, typeIds[spec.product]);
  if (spec.scenario === "draft" || spec.scenario === "program_draft") return;

  const researcher = await staffToken(staff.researcher);
  // كل طلب يُربط بأسرة وهو مقدَّم: الربط بعد القرار مرفوض (final_state_locked)، وبرامج الشروط والضوابط بسقف للأسرة ترفض الاعتماد بلا أسرة (cap_scope_unresolved).
  if (spec.scenario === "household") return runHouseholdScenario(id, spec, researcher);
  if (spec.scenario === "items_round")
    return runItemsRoundScenario(id, referenceCode, spec, staff, researcher);
  const linked = await linkHousehold(id, researcher);
  log(`  ربط الباحث الطلب بالأسرة ${linked.householdId}`);
  if (spec.scenario === "submitted" || spec.scenario === "proxy") return;
  if (spec.scenario !== "completion_requested") await addHouseholdMembers(id, spec, researcher);
  if (spec.scenario === "escalated") return runEscalatedScenario(id, spec, staff, researcher);
  if (spec.scenario === "completion_requested") {
    // بندان من نسخة البرنامج (مستند ومعلومة)، والمهلة والإشعار من البطاقة.
    const requested = await must<{ state: string; itemsAr: string }>(
      "طلب الاستكمال",
      "mutation",
      "applications.requestCompletion",
      {
        applicationId: id,
        items: RENT_COMPLETION_ITEMS,
        applicantInstructions:
          "أرفق عقد الإيجار المجدد من منصة العقود الإيجارية، واكتب قيمته السنوية الجديدة كما في العقد.",
        internalNote:
          "العقد المرفق انتهت مدته قبل التقديم بشهر، ولا يُحسب مبلغ الإيجار إلا من عقد سارٍ موثق.",
        idempotencyKey: key(),
      },
      researcher
    );
    log(`  طلب الباحث استكمال: ${requested.itemsAr} ← ${systemLabel(requested.state)}`);
    return;
  }

  const studied = await study(id, spec, researcher);
  log(`  درسه الباحث ← ${systemLabel(studied.state)}`);
  const chair = await staffToken(staff.chair);

  if (spec.scenario === "below_minimum") {
    // مبلغ الجدول دون الحد الأدنى فلا تستحق الأسرة النفقة، وشرط العرض على اللجنة يرفض الإحالة بهذا السبب، ثم يسجّل الرئيس
    // قرار عدم العرض بسبب مكتوب للمتقدم، فتُفتح مهلة الاعتراض. التجهيز يتحقق من الرفض والسبب، ويتوقف إن قُبلت الإحالة.
    const amount = studied.evaluation?.outputs?.amount;
    if (!amount?.belowMinimum)
      throw new SeedError(
        `لم يُقرأ مبلغ نفقة ${spec.name} دون الحد الأدنى كما يُتوقع: ${JSON.stringify(amount ?? null)}`
      );
    const attempt = await call(
      "mutation",
      "casework.referToCommittee",
      referralInput(id, spec),
      researcher
    );
    if (attempt.ok || !attempt.message.includes("أقل مبلغ للنفقة"))
      throw new SeedError(
        `كان يجب أن ترفض المنصة إحالة ${spec.name} لأن مبلغ النفقة دون الحد الأدنى: ${attempt.ok ? "قُبلت الإحالة" : attempt.message}`
      );
    log(
      `  مبلغ الجدول ${amount.tableAmount} دون الحد الأدنى، فرفضت المنصة الإحالة: ${attempt.message}`
    );
    const decided = await must<{ state: string }>(
      "قرار عدم العرض",
      "mutation",
      "applications.decide",
      {
        applicationId: id,
        result: "ineligible",
        decisionReason: spec.decision!.reason,
        applicantReasonAr: spec.decision!.applicantReasonAr,
        idempotencyKey: key(),
      },
      chair
    );
    log(`  سجّل رئيس اللجنة قرار عدم العرض بسببه المكتوب ← ${systemLabel(decided.state)}`);
    return;
  }

  // الإحالة بملف عرض ثابت، ثم جولة التصويت. القرار لرئيس اللجنة لا للباحث الذي درس الطلب.
  const referral = await refer(id, spec, researcher);
  log(
    `  أحاله الباحث إلى اللجنة بملف العرض رقم ${referral.packageId} (البصمة ${referral.contentHash.slice(0, 12)}…)`
  );
  if (spec.scenario === "studied") {
    // جولة قيد التصويت: صوت واحد، والعضوان الثاني والثالث يجربان التصويت بأنفسهما.
    const round = await deliberate(id, referral.packageId, staff, { member: "approve" }, false);
    log(`  فتح الرئيس الجولة ${round.roundNumber} وصوّت عضو اللجنة؛ الجولة مفتوحة`);
    return;
  }
  if (spec.scenario === "awaiting_decision") {
    const round = await deliberate(id, referral.packageId, staff, {
      member: "approve",
      member2: "approve",
      member3: "reject",
    });
    log(
      `  أُغلقت الجولة ${round.roundNumber} بنتيجة ${systemLabel(round.category)}؛ تنتظر قرار رئيس اللجنة`
    );
    return;
  }
  if (spec.scenario === "more_information") {
    const round = await deliberate(id, referral.packageId, staff, {
      member: "approve",
      member2: "approve",
      member3: "reject",
    });
    const decided = await decide(
      id,
      round.roundId,
      chair,
      "more_information",
      "عقد الإيجار المرفق انتهت مدته، فنحتاج العقد المجدد من منصة العقود الإيجارية وكشف حساب لآخر ثلاثة أشهر قبل البت.",
      { items: RENT_MORE_INFORMATION_ITEMS }
    );
    log(
      `  بعد جولة بنتيجة ${systemLabel(round.category)} طلب رئيس اللجنة معلومات إضافية ← ${systemLabel(decided.state)}`
    );
    return;
  }
  if (spec.scenario === "appealed") {
    // رفض بعد جولة بأقلية موافقة، ثم اعتراض المتقدم بنفسه بمرفق. يبقى «مستلمًا» في طابور صاحبي الاعتماد.
    const round = await deliberate(id, referral.packageId, staff, {
      member: "approve",
      member2: "reject",
      member3: "reject",
    });
    const decided = await decide(id, round.roundId, chair, "rejected", spec.decision!.reason, {
      applicantReasonAr: spec.decision!.applicantReasonAr,
    });
    log(
      `  بعد جولة بنتيجة ${systemLabel(round.category)} رفضه رئيس اللجنة ← ${systemLabel(decided.state)}`
    );
    const token = await applicantToken(spec);
    const filed = await must<{ appealId: number }>(
      "تقديم الاعتراض",
      "mutation",
      "appeals.file",
      {
        applicationId: id,
        type: "data_correction",
        statement:
          "عدد المعالين في طلبي خمسة لا أربعة، فقد انتقلت والدتي للعيش معي وصارت في إعالتي بعد التقديم، وأرفقت صك الإعالة المحدّث الذي يثبت ذلك.",
        documents: [
          {
            documentType: "dependency_deed",
            filename: "sak-iala.pdf",
            mimeType: "application/pdf",
            base64: pdf(`appeal ${spec.phone}`),
          },
        ],
        idempotencyKey: key(),
      },
      token
    );
    await call("mutation", "auth.logout", undefined, token);
    log(`  اعترض المتقدم على القرار (الاعتراض ${filed.appealId}، مستلم) ← في طابور صاحبي الاعتماد`);
    return;
  }

  const round = await deliberate(id, referral.packageId, staff, {
    member: "approve",
    member2: "approve",
    member3: "approve",
  });
  const decided = await decide(id, round.roundId, chair, "approved", spec.decision!.reason, {
    applicantReasonAr: spec.decision!.applicantReasonAr,
  });
  log(
    `  بعد جولة بنتيجة ${systemLabel(round.category)} اعتمده رئيس اللجنة ← ${systemLabel(decided.state)}`
  );
  if (spec.scenario === "reopened") {
    // من يعيد فتح القرار ليس من سجّله (القاعدة 3): صاحب الاعتماد الأول يعيد فتح قرار رئيس اللجنة.
    const reopened = await must<{ state: string }>(
      "إعادة فتح القرار",
      "mutation",
      "applications.reopenDecision",
      {
        applicationId: id,
        reason:
          "وصل بلاغ موثق بانضمام المتقدم إلى عمل إضافي بعد القرار وتغير دخل الأسرة، فيلزم إعادة دراسة الحالة.",
        idempotencyKey: key(),
      },
      await staffToken(staff.authority1)
    );
    log(`  أعاد صاحب الاعتماد الأول فتح القرار ← ${systemLabel(reopened.state)}`);
    return;
  }
  await benefitChain(id, spec, staff, researcher);
}

/**
 * سعاد 0500000014: إعانة طارئة بالشروط والضوابط. يتحقق الباحث من المرفق ويعيد القراءة، ثم يسجل حكمًا بشريًا على شرط الأسرة (6) بمبرر،
 * ويصعّد سؤالين لا يغطيهما النص إلى مسؤول السياسة؛ يجيب مسؤول السياسة عن أحدهما ويبقى الآخر مفتوحًا في «تصعيدات الأحكام». لا تفسير
 * مخترع في الجواب: يحيل إلى الحكم الموثق للباحث حتى يُعتمد تفسير مؤسسي.
 */
async function runEscalatedScenario(
  id: number,
  spec: ApplicantSpec,
  staff: Record<StaffKey, StaffState>,
  researcher: string
) {
  await verifyDocuments(id, researcher);
  const studied = await must<Applied>(
    "اعتماد الحقائق وإعادة قراءة السياسة",
    "mutation",
    "casework.applyPolicyFacts",
    { applicationId: id, note: "تحقق الباحث من تقرير جهة الحماية المدنية وأعاد قراءة السياسة." },
    researcher
  );
  log(`  درسه الباحث على شروط «إعانة طارئة» ← ${systemLabel(studied.state)}`);
  await must(
    "تسجيل الحكم البشري",
    "mutation",
    "casework.recordJudgment",
    {
      applicationId: id,
      judgmentKey: "emergency.condition.means",
      scope: "household",
      result: "satisfied",
      evidenceIds: [],
      idempotencyKey: key(),
      rationale:
        "قابلت الأسرة وراجعت كشف حسابها: ستة أفراد بدخل ضمان 2,100 ريال، ولا مدخرات تكفي لإصلاح ما تلف.",
    },
    researcher
  );
  const open = await must<{ taskId: number }>(
    "تصعيد سؤال الحكم",
    "mutation",
    "casework.escalateJudgment",
    {
      applicationId: id,
      judgmentKey: "emergency.condition.basic_loss",
      questionAr: "تلف المطبخ وغرفة المعيشة، والأسرة ما زالت تسكن المنزل. هل يُعد ذلك فقدًا للمأوى؟",
      idempotencyKey: key(),
    },
    researcher
  );
  const answered = await must<{ taskId: number }>(
    "تصعيد سؤال الحكم",
    "mutation",
    "casework.escalateJudgment",
    {
      applicationId: id,
      judgmentKey: "emergency.condition.official_record",
      questionAr: "تقرير الحماية المدنية المرفق صورة وليس أصلًا. هل تكفي الصورة لتوثيق الحادث؟",
      idempotencyKey: key(),
    },
    researcher
  );
  await must(
    "جواب التصعيد",
    "mutation",
    "casework.answerEscalation",
    {
      taskId: answered.taskId,
      answerAr: "تكفي الصورة إذا كان رقم التقرير واضحًا وتحقق منه الباحث لدى الجهة التي أصدرته.",
      idempotencyKey: key(),
    },
    await staffToken(staff.policy)
  );
  log(
    `  سجّل الباحث حكمًا بشريًا وصعّد سؤالين: أجاب مسؤول السياسة عن المهمة ${answered.taskId}، والمهمة ${open.taskId} مفتوحة (افتح /casework?applicationId=${id} من حساب الباحث)`
  );
  void spec;
}

/** مرجع عرض السعر في طلب الترميم، ويُسجَّل نفسه في طلب النفقة للأسرة نفسها (ربط وتنبيه بلا خصم). */
const SHARED_QUOTE = {
  supplier: "مؤسسة البناء المتقن للترميم",
  invoiceNumber: "Q-2026-0415",
  amount: 11900,
} as const;
const riyadhDate = (offsetDays = 0) =>
  new Date(Date.now() + 3 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** أفراد أسرة حمد بعد رأسها (يُنشئه الربط): الزوجة برقم هويتها (فيُطابَق طلبها)، وثلاثة أولاد، والأم. خمسة معالين منهم ثلاثة أولاد. */
const HOUSEHOLD_MEMBERS: ReadonlyArray<{
  relation: "spouse" | "child" | "parent";
  isChild: boolean;
  nationalId?: string;
}> = [
  { relation: "spouse", isChild: false, nationalId: nationalIdOf("0500000016") },
  { relation: "child", isChild: true },
  { relation: "child", isChild: true },
  { relation: "child", isChild: true },
  { relation: "parent", isChild: false },
];

/**
 * أحكام الباحث على شروط الترميم التي يُطلب دليل مجهولها (whenUnknown = request_evidence)، ومنها شرط قدرة الأسرة على الأسرة كلها.
 * تُسجَّل قبل دراسة الحالة فلا تفتح القراءة طلب دليل يوقف الإحالة. وشرطا البنود أثر مجهولهما إحالة.
 */
const RENOVATION_JUDGMENTS: ReadonlyArray<{
  judgmentKey: string;
  scope: "application" | "household";
  requiresEvidence?: true;
  rationale: string;
}> = [
  {
    judgmentKey: "renovation.condition.visited",
    scope: "application",
    requiresEvidence: true,
    rationale: "زرت المنزل وصوّرت دورة المياه وتسرب الماء إلى الغرف والمكيفين المعطلين.",
  },
  {
    judgmentKey: "renovation.condition.safety",
    scope: "application",
    rationale: "تسرب الماء وصل إلى التمديدات الكهربائية، وبقاؤه خطر على الأسرة.",
  },
  {
    judgmentKey: "renovation.condition.two_quotes",
    scope: "application",
    rationale: "في الطلب عرضا سعر لترميم دورة المياه من منفذين مختلفين.",
  },
  {
    judgmentKey: "renovation.condition.means",
    scope: "household",
    rationale: "دخل الأسرة محدود ومعالوها خمسة، ولا مدخرات لديها تغطي الترميم والمكيفين.",
  },
];

/**
 * حمد 0500000015: نفقة بجداول القالب. يربط الباحث الطلب بأسرة جديدة (رأس برقم هويته)، ويضيف الأفراد قبل التقييم، ثم تُقرأ السياسة فيكون المبلغ 2,700
 * بعدد المعالين الخمسة كلهم (لا حجز لاختلاف الأولاد عن المعالين) بلا رمز حاجب، ثم الإحالة.
 * تتحقق البذور من المبلغ والرموز في نتيجة applyPolicyFacts نفسها.
 */
async function runHouseholdScenario(id: number, spec: ApplicantSpec, researcher: string) {
  await verifyDocuments(id, researcher);
  const linked = await linkHousehold(id, researcher);
  for (const member of HOUSEHOLD_MEMBERS) {
    await must(
      "إضافة فرد إلى الأسرة",
      "mutation",
      "casework.upsertHouseholdMember",
      {
        applicationId: id,
        relation: member.relation,
        isDependent: true,
        isChild: member.isChild,
        healthCondition: "healthy",
        ...(member.nationalId ? { nationalId: member.nationalId } : {}),
        effectiveFrom: riyadhDate(-1),
        idempotencyKey: key(),
      },
      researcher
    );
  }
  const applied = await must<Applied>(
    "اعتماد الحقائق وإعادة قراءة السياسة",
    "mutation",
    "casework.applyPolicyFacts",
    {
      applicationId: id,
      note: "اكتملت دراسة الحالة: تحقق من المرفقات وأضاف أفراد الأسرة، وأعيدت قراءة السياسة.",
    },
    researcher
  );
  const amount = applied.evaluation?.outputs?.amount;
  if (amount?.tableAmount !== "2700.00" || (amount.decisionCodes ?? []).length > 0)
    throw new SeedError(
      `مبلغ نفقة حمد غير المتوقع (الأسرة ${linked.householdId}: خمسة معالين منهم ثلاثة أولاد): المتوقع 2700.00 بلا رمز حاجب. المخرج: ${JSON.stringify(amount ?? null)}`
    );
  const notes = (amount.notes ?? []).map(note => note.code);
  log(
    `  ربط الباحث الطلب بالأسرة ${linked.householdId} وأضاف خمسة معالين منهم ثلاثة أولاد؛ المبلغ الجدولي ${amount.tableAmount} بكل المعالين بلا رمز حاجب، وملاحظات ${notes.join("، ") || "—"}`
  );
  const referral = await refer(id, spec, researcher);
  log(
    `  أحاله الباحث إلى اللجنة بملف العرض رقم ${referral.packageId} (ملف عرض ثابت بأعداد الأسرة ومخرج المبلغ بملاحظاته)`
  );
}

/**
 * سارة 0500000016: ترميم بشروط القالب لأسرة حمد (رقم هويتها في الأسرة، فيطابق الربط أسرته). بند ترميم بتقدير 16,400 وعرض 11,900
 * وبند مكيفين 3,900، ومرجع عرض السعر في الطلبين. ثم الإحالة بالموصى به 11,900 (عرض السعر الموثق) وجولة بإجماع ثلاثة
 * أعضاء تُغلق decision_ready، وقرار الرئيس بالاعتماد. البندان بلا قرار والمنحة undetermined: قرار البنود للرئيس في الجولة.
 */
async function runItemsRoundScenario(
  id: number,
  referenceCode: string,
  spec: ApplicantSpec,
  staff: Record<StaffKey, StaffState>,
  researcher: string
) {
  const overview = await verifyDocuments(id, researcher);
  const visitDocument =
    overview.documents.find(item => item.documentType !== "identity") ?? overview.documents[0];
  const linked = await linkHousehold(id, researcher);
  if (linked.matchedBy !== "head_national_id")
    throw new SeedError(
      `لم يُطابَق طلب سارة بأسرة حمد برقم هويتها (الربط: ${JSON.stringify(linked)}). شغّل البذور من الصفر.`
    );
  const repair = await must<{ itemId: number }>(
    "إضافة بند الترميم",
    "mutation",
    "casework.upsertItem",
    {
      applicationId: id,
      itemType: "renovation",
      description: "ترميم دورة المياه وتمديداتها",
      estimatedAmount: 16400,
      quotedAmount: 11900,
      counterpartyName: SHARED_QUOTE.supplier,
      idempotencyKey: key(),
    },
    researcher
  );
  await must(
    "إضافة بند الأجهزة",
    "mutation",
    "casework.upsertItem",
    {
      applicationId: id,
      itemType: "appliance",
      description: "مكيفان لغرفتي الأولاد",
      quantity: 2,
      quotedAmount: 3900,
      idempotencyKey: key(),
    },
    researcher
  );
  const quoteDate = riyadhDate(-7);
  await must(
    "تسجيل مرجع عرض السعر",
    "mutation",
    "casework.registerClaim",
    {
      applicationId: id,
      itemId: repair.itemId,
      kind: "quote",
      ...SHARED_QUOTE,
      invoiceDate: quoteDate,
      idempotencyKey: key(),
    },
    researcher
  );
  const head = await headApplicationOf(linked.householdId, id);
  const duplicate = head
    ? await must<{ links: Array<{ otherReferenceCode: string }> }>(
        "تسجيل المرجع نفسه في طلب الأسرة الآخر",
        "mutation",
        "casework.registerClaim",
        {
          applicationId: head,
          kind: "invoice",
          ...SHARED_QUOTE,
          invoiceDate: quoteDate,
          idempotencyKey: key(),
        },
        researcher
      )
    : null;
  log(
    `  ربط الباحث الطلب بأسرة حمد (${linked.householdId}) برقم الهوية، وأضاف بندي الترميم والمكيفين، وسجّل مرجع عرض السعر${duplicate ? `؛ والمرجع نفسه في طلب حمد أنشأ تنبيه مطابقة مع ${duplicate.links.map(link => link.otherReferenceCode).join("، ") || referenceCode}` : ""}`
  );
  for (const { requiresEvidence, ...judgment } of RENOVATION_JUDGMENTS)
    await must(
      "تسجيل الحكم البشري",
      "mutation",
      "casework.recordJudgment",
      {
        applicationId: id,
        ...judgment,
        result: "satisfied",
        evidenceIds: requiresEvidence
          ? [
              await verifiedJudgmentEvidence(
                id,
                judgment.judgmentKey,
                visitDocument?.id,
                researcher
              ),
            ]
          : [],
        idempotencyKey: key(),
      },
      researcher
    );
  log(`  سجّل الباحث ${RENOVATION_JUDGMENTS.length} أحكام بشرية مسببة على شروط الترميم`);
  await must(
    "اعتماد الحقائق وإعادة قراءة السياسة",
    "mutation",
    "casework.applyPolicyFacts",
    {
      applicationId: id,
      note: "اكتملت دراسة الحالة: تحقق من المرفقات والأسرة والبنود، وأعيدت قراءة السياسة.",
    },
    researcher
  );
  const referral = await refer(id, spec, researcher);
  const round = await deliberate(id, referral.packageId, staff, {
    member: "approve",
    member2: "approve",
    member3: "approve",
  });
  const decided = await decide(
    id,
    round.roundId,
    await staffToken(staff.chair),
    "approved",
    "استوفت الحالة شروط الترميم بعد الدراسة وتصويت اللجنة بالإجماع، والمبلغ يُقرر بندًا بندًا ضمن السقف.",
    {
      applicantReasonAr:
        "اعتُمد طلب الترميم بعد دراسة الحالة وتصويت اللجنة، وتقرر اللجنة مبلغ كل بند ضمن السقف.",
    }
  );
  log(
    `  أُغلقت الجولة ${round.roundNumber} بنتيجة ${systemLabel(round.category)} واعتمده رئيس اللجنة ← ${systemLabel(decided.state)}؛ البندان بانتظار قرار الرئيس (/committee/round/${round.roundId})`
  );
}

/** طلب آخر غير نهائي في الأسرة نفسها (طلب حمد)، لتسجيل المرجع نفسه فيه. قراءة فقط. */
async function headApplicationOf(householdId: number, exceptId: number): Promise<number | null> {
  const db = await requireDb();
  const rows = await db
    .select({ id: supportApplications.id })
    .from(supportApplications)
    .where(
      and(
        eq(supportApplications.householdId, householdId),
        eq(supportApplications.requestStatus, "submitted")
      )
    )
    .orderBy(supportApplications.id);
  return rows.find(row => row.id !== exceptId)?.id ?? null;
}

/**
 * كل طلب قدّمه هذا التشغيل (عدا المسودات) في برنامج لقاعدة منفعته سقف مربوط بأسرة. فالربط بعد القرار مرفوض (final_state_locked)،
 * وبلا أسرة يُرفض الاعتماد بـ cap_scope_unresolved، فلا يبقى في التجربة طلب لا يصل إلى المنفعة. قراءة فقط، وتتوقف البذور برسالة إن بقي طلب.
 */
async function assertSeededCappedApplicationsLinked(db: Db, seeded: readonly ApplicantSpec[]) {
  const missing: string[] = [];
  for (const spec of seeded.filter(
    item => item.scenario !== "draft" && item.scenario !== "program_draft"
  )) {
    const rows = await db
      .select({
        id: supportApplications.id,
        householdId: supportApplications.householdId,
        capAmount: benefitRules.capAmount,
      })
      .from(supportApplications)
      .innerJoin(users, eq(users.id, supportApplications.applicantUserId))
      .leftJoin(
        benefitRules,
        eq(benefitRules.policyVersionId, supportApplications.selectedPolicyVersionId)
      )
      .where(eq(users.phone, toE164(spec.phone)));
    for (const row of rows)
      if (row.capAmount !== null && row.householdId === null)
        missing.push(`${spec.phone} (الطلب ${row.id})`);
  }
  if (missing.length)
    throw new SeedError(
      `طلبات في برنامج له سقف بلا أسرة: ${missing.join("، ")}. يربطها الباحث بأسرة وهي مقدَّمة، لأن الربط بعد القرار مرفوض واقتراح المنفعة بلا أسرة يتوقف بـ cap_scope_unresolved.`
    );
}

/** مهلة اعتراض هند سارية بعد قرار عدم العرض. على قاعدة بُذرت قبل ذلك لا تُفتح مهلة بأثر رجعي، فيُنبَّه فقط. */
async function warnIfNoAppealWindow(db: Db) {
  const holder = (
    await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.phone, toE164("0500000005")))
      .limit(1)
  )[0];
  const app = holder
    ? (
        await db
          .select({ id: supportApplications.id, requestStatus: supportApplications.requestStatus })
          .from(supportApplications)
          .where(eq(supportApplications.applicantUserId, holder.id))
          .orderBy(desc(supportApplications.id))
          .limit(1)
      )[0]
    : undefined;
  if (!app || app.requestStatus !== "decided") return;
  const window = await db
    .select({ id: applicationDeadlines.id })
    .from(applicationDeadlines)
    .where(
      and(
        eq(applicationDeadlines.applicationId, app.id),
        eq(applicationDeadlines.kind, "appeal_window"),
        eq(applicationDeadlines.status, "open")
      )
    )
    .limit(1);
  if (!window[0])
    log(
      "تنبيه: قرار هند 0500000005 بلا مهلة اعتراض مفتوحة. لتجربة /appeal و/resubmit ابدأ من الصفر: scripts\\local-down.ps1 -Reset ثم scripts\\local-up.ps1"
    );
}

// ---------------------------------------------------------------------------------------------
// الملخص
// ---------------------------------------------------------------------------------------------
function printSummary(staff: StaffState[], applicants: ApplicantRow[], createdData: boolean) {
  const line = "─".repeat(64);
  console.log(
    `\n${line}\nبيئة التجربة المحلية جاهزة ${createdData ? "(أُنشئت بيانات التجربة الآن)" : "(بيانات التجربة موجودة مسبقًا ولم تتكرر)"}\n${line}`
  );
  console.log(
    `المنصة:          ${APP_URL.replace("127.0.0.1", "localhost")}  (من هاتفك: http://<عنوان جهازك على الشبكة>:3000)`
  );
  console.log(
    `مساعد التجربة:   ${HELPER_URL.replace("127.0.0.1", "localhost")}  (رموز التحقق ورمز المصادقة الحالي لكل موظف)`
  );
  console.log(
    `\nحسابات الموظفين — حساب لكل دور (البريد / كلمة المرور، ثم رمز المصادقة من صفحة المساعد):`
  );
  for (const group of Object.keys(STAFF_GROUP_LABELS) as StaffGroup[]) {
    const members = staff.filter(person => person.group === group);
    if (!members.length) continue;
    console.log(`  [${STAFF_GROUP_LABELS[group]}]`);
    for (const person of members)
      console.log(
        `  • ${roleLabel(person.roles)}: ${person.journey}\n      ${person.email}  /  ${person.password}`
      );
  }
  console.log(`\nالمتقدمون (ادخل برقم الجوال، والرمز يظهر في صفحة المساعد):`);
  for (const item of applicants)
    console.log(
      `  • ${item.phone}  ${item.name}${item.onBehalf ? "  [مقدَّم بالنيابة]" : ""}\n      ${item.scenario}\n      المرجع: ${item.referenceCode ?? "—"}  |  الحالة: ${item.state ? systemLabel(item.state) : "لا يوجد طلب"}`
    );
  console.log(line);
}

// ---------------------------------------------------------------------------------------------
async function main() {
  const started = Date.now();
  log(`انتظار جاهزية المنصة على ${APP_URL}/healthz ...`);
  await waitForApp();
  const db = await requireDb();
  try {
    const staffList: StaffState[] = [];
    for (const spec of STAFF) staffList.push(await prepareStaff(db, spec));
    const staff = Object.fromEntries(staffList.map(person => [person.key, person])) as Record<
      StaffKey,
      StaffState
    >;
    // سجل القرارات المؤسسية: البذور الناقصة فقط، ولا يُكتب فوق بند موجود (متساوي الأثر بالرمز).
    const register = await seedDecisionRegister(db);
    log(
      `سجل القرارات: أُدرج ${register.inserted.length} بندًا، وكان موجودًا ${register.existing.length}`
    );
    writeHelperFile(staffList, await readApplicants(db));
    log(`كُتب ملف المساعد ${HELPER_FILE}`);

    let createdData = false;
    let grantedMemberships: string[] = [];
    let grantedDelegation: string | null = null;
    let sensitiveGrants: string | null = null;
    try {
      sensitiveGrants = await ensureSensitiveGrantsResolved(staff);
      const pending: ApplicantSpec[] = [];
      for (const spec of APPLICANTS)
        if (!(await applicantHasApplication(db, spec.phone))) pending.push(spec);
      if (pending.length === 0 && (await programsPublished(db)) && !(await needsReviewDrafts(db))) {
        log(
          "بيانات التجربة موجودة مسبقًا (البرامج الستة منشورة وكل المتقدمين لديهم طلبات) — لا إنشاء جديد"
        );
        grantedMemberships = await ensureCommitteeMemberships(staff);
        grantedDelegation = await ensureDelegation(
          staff,
          await supportTypeId(SAMPLE_SUPPORT_TYPES.nafaqa.name)
        );
      } else {
        createdData = true;
        const { typeIds, publishedNow } = await ensurePrograms(db, staff);
        grantedMemberships = await ensureCommitteeMemberships(staff);
        grantedDelegation = await ensureDelegation(staff, typeIds.nafaqa);
        // effectiveFrom بدقة الثانية: يُرفض التقديم في الثانية الأولى بعد النشر.
        if (publishedNow) await sleep(1100);
        // حمد قبل سارة: طلبها يُطابَق بأسرته برقم هويتها، وعرض السعر نفسه يُسجَّل في طلبه.
        for (const spec of pending) await runScenario(spec, staff, typeIds);
        await assertSeededCappedApplicationsLinked(db, pending);
      }
      await warnIfNoAppealWindow(db);
    } finally {
      for (const token of Array.from(staffSessions.values()))
        await call("mutation", "auth.logout", undefined, token).catch(() => undefined);
      await releaseStaff(db, staffList);
    }

    const applicants = await readApplicants(db);
    writeHelperFile(staffList, applicants);
    printSummary(staffList, applicants, createdData);
    log(
      grantedMemberships.length
        ? `منح صاحب الاعتماد الأول عضويات اللجنة: ${grantedMemberships.join("، ")}`
        : "عضويات اللجنة سارية مسبقًا (الرئيس والأعضاء الثلاثة)"
    );
    log(
      grantedDelegation
        ? `منح صاحب الاعتماد الأول ${grantedDelegation}`
        : "تفويض اعتماد الاستثناء لصاحب الاعتماد الثاني سارٍ مسبقًا"
    );
    log(sensitiveGrants ?? "بند «منح الأدوار الحساسة» محسوم مسبقًا");
    log(`اكتمل التجهيز في ${((Date.now() - started) / 1000).toFixed(1)} ثانية`);
  } finally {
    await closeDb(db);
  }
}

main().then(
  () => process.exit(0),
  error => {
    console.error(
      `\n[seed] فشل تجهيز بيئة التجربة: ${error instanceof Error ? error.message : String(error)}`
    );
    if (!(error instanceof SeedError) && error instanceof Error && error.stack)
      console.error(error.stack);
    console.error(
      "[seed] للبدء من الصفر: powershell -ExecutionPolicy Bypass -File scripts\\local-down.ps1 -Reset ثم scripts\\local-up.ps1"
    );
    process.exit(1);
  }
);
