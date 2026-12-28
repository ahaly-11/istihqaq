import { sql } from "drizzle-orm";
import {
  type AnyMySqlColumn,
  type MySqlTableExtraConfigValue,
  char,
  date,
  decimal,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  tinyint,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { ACCOUNT_KINDS, STAFF_ROLES } from "../shared/permissions";
import {
  APPEAL_STATUSES,
  APPEAL_TYPES,
  GRANT_SUSPENSION_REASONS,
  REOPENING_SOURCES,
} from "../shared/workflow/appeals";
import { ANSWER_TYPES } from "../shared/rules/programFields";
import { AXIS_VALUES } from "../shared/workflow/axes";
import {
  BENEFIT_PERIODS,
  BENEFIT_RECIPIENT_TYPES,
  BENEFIT_RULE_TYPES,
} from "../shared/workflow/benefitRules";
import {
  CLAIM_KINDS,
  CLAIM_LINK_STATUSES,
  COMMITMENT_SOURCES,
  COMMITMENT_STATUSES,
  HASH_KEY_VERSION,
  HEALTH_CONDITIONS,
  HOUSEHOLD_RELATIONS,
  ITEM_DECISIONS,
  ITEM_TYPES,
} from "../shared/workflow/household";
import { LEGACY_APPLICATION_STATES } from "../shared/workflow/legacyState";
import {
  ATTENDANCE_VALUES,
  BENEFIT_APPROVAL_TIERS,
  COMMITTEE_MEMBER_ROLES,
  DECISION_BASIS_VALUES,
  DELEGATION_SCOPES,
  RECUSAL_VALUES,
  ROUND_EVENT_KINDS,
  ROUND_OUTCOMES,
  ROUND_RESULT_CATEGORIES,
  ROUND_STATUSES,
  SENSITIVE_ACCESS_RESOURCES,
  VOTE_INVALIDATION_REASONS,
  VOTE_VALUES,
} from "../shared/workflow/deliberation";
import {
  CASE_TASK_TYPES,
  EXISTING_FILES_DISPOSITIONS,
  FACT_CHANGE_KINDS,
  FACT_SOURCE_KINDS,
  FIELD_DEFINITION_KINDS,
  FIELD_SUBJECTS,
  JUDGMENT_RESULTS,
  JUDGMENT_SCOPES,
  STRENGTHS,
  TASK_OUTCOMES,
  VERSION_SELECTION_RULES,
  VERSION_SELECTION_RULES_USED,
} from "../shared/workflow/versioning";

export const policyStatusValues = ["draft", "published", "retired"] as const;
/**
 * الحالة القديمة المشتقة من المحاور: يكتبها server/workflow/executor.ts وحده من deriveLegacyState.
 * 0017 حذفت exception_review؛ committee_voting وclosed قيمتان مشتقتان.
 */
export const applicationStateValues = LEGACY_APPLICATION_STATES;
export const evaluationOutcomeValues = [
  "eligible",
  "ineligible",
  "needs_review",
  "incomplete",
] as const;
export const decisionResultValues = [
  "approved",
  "rejected",
  "ineligible",
  "exception_approved",
  "more_information",
] as const;
export const decisionReopeningStatusValues = ["open", "closed"] as const;
/** 0021: الأنواع السبعة من shared/workflow/benefitRules.ts، توسيعًا فقط (القيم الثلاث القديمة كما هي). */
export const benefitTypeValues = BENEFIT_RULE_TYPES;
/** 0018: returned (T26 إعادة) وinvalidated (إعادة فتح القرار، أو تعبئة legacy_reopened_decision). قيود الاقتراح النشط الواحد على proposed وapproved. */
export const benefitProposalStatusValues = [
  "draft",
  "proposed",
  "approved",
  "rejected",
  "returned",
  "invalidated",
] as const;
/** 0021: يضاف creditor (الدائن، قالب الديون). */
export const benefitRecipientTypeValues = BENEFIT_RECIPIENT_TYPES;
/** صفة مدخل الطلب بالنيابة؛ «أخرى» تُشرح في proxyCapacityNote. */
export const proxyCapacityValues = ["relative", "guardian", "social_worker", "other"] as const;

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  /** 0025: فريد، فلا يُنشأ حسابان ببريد واحد ولو تزامن طلبا إنشاء. MySQL يقبل أكثر من NULL (المتقدم بلا بريد). */
  email: varchar("email", { length: 320 }).unique(),
  loginMethod: varchar("loginMethod", { length: 64 }),
  /** نوع الحساب فقط: الأدوار التفصيلية للموظف في user_roles، والمتقدم دوره ضمني بلا صفوف. */
  role: mysqlEnum("role", ACCOUNT_KINDS).default("applicant").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  /** جوال المتقدم بصيغة E.164 (+9665XXXXXXXX)؛ يُعيَّن عند أول دخول برمز التحقق. */
  phone: varchar("phone", { length: 16 }).unique(),
  /** bcrypt لحسابات الموظفين فقط؛ المتقدم لا يملك كلمة مرور. */
  passwordHash: varchar("passwordHash", { length: 255 }),
  /** سر TOTP مشفر AES-256-GCM بمفتاح DATA_ENCRYPTION_KEY (base64 لـ iv+tag+ciphertext). */
  totpSecretEncrypted: varchar("totpSecretEncrypted", { length: 255 }),
  totpEnabledAt: timestamp("totpEnabledAt"),
  /** آخر خطوة TOTP (30 ثانية) قُبلت، لمنع إعادة استخدام الرمز نفسه. */
  totpLastUsedStep: int("totpLastUsedStep"),
  mustChangePassword: int("mustChangePassword").default(0).notNull(),
  failedLoginCount: int("failedLoginCount").default(0).notNull(),
  lockedUntil: timestamp("lockedUntil"),
  /** حساب معطّل: لا يدخل، وتُبطل جلساته (يضبطه مدير النظام). */
  disabledAt: timestamp("disabledAt"),
  /**
   * القاعدة 6: وقت إعادة مدير النظام تسجيل TOTP من شاشة الإدارة. ما دام مضبوطًا فتسجيل التطبيق الحالي قد يكون للمدير نفسه،
   * فلا تُمنح للحساب أدوار خارج SOLE_ADMIN_TOTP_RESET_ROLES حتى يعيد مشغّل الخادم تجهيزه بأداة create-staff-user (تمسحه).
   */
  totpResetByAdminAt: timestamp("totpResetByAdminAt"),
});

/** أدوار الموظف: صف لكل دور، مع من منحه ومتى. يجوز أكثر من دور للشخص بقيود roleSetError. */
export const userRoles = mysqlTable(
  "user_roles",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: mysqlEnum("role", STAFF_ROLES).notNull(),
    grantedByUserId: int("grantedByUserId").references(() => users.id, { onDelete: "set null" }),
    grantedAt: timestamp("grantedAt").defaultNow().notNull(),
  },
  table => [uniqueIndex("user_roles_user_role_uq").on(table.userId, table.role)]
);

/** جلسات الدخول: الكوكي يحمل رمزًا عشوائيًا، ولا يُخزن هنا إلا بصمته sha256، فيمكن إبطال الجلسة من الخادم. */
export const authSessions = mysqlTable(
  "auth_sessions",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: mysqlEnum("kind", ["applicant", "staff"]).notNull(),
    createdAt: timestamp("createdAt").notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    lastSeenAt: timestamp("lastSeenAt").notNull(),
    revokedAt: timestamp("revokedAt"),
    userAgent: varchar("userAgent", { length: 255 }),
  },
  table => [index("auth_sessions_user_idx").on(table.userId)]
);

/** تحديات رمز التحقق للجوال: لا يُخزن الرمز نفسه، بل HMAC له مع الرقم. */
export const authOtpChallenges = mysqlTable(
  "auth_otp_challenges",
  {
    id: int("id").autoincrement().primaryKey(),
    phone: varchar("phone", { length: 16 }).notNull(),
    codeHash: varchar("codeHash", { length: 64 }).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    attempts: int("attempts").default(0).notNull(),
    consumedAt: timestamp("consumedAt"),
    createdAt: timestamp("createdAt").notNull(),
    /** sha256 لمعرّف المتصفح الذي طلب الرمز (كوكي otp_device): لا يتحقق بالرمز ولا يستنفد محاولاته غيرُه. */
    requesterHash: varchar("requesterHash", { length: 64 }),
  },
  table => [index("auth_otp_phone_created_idx").on(table.phone, table.createdAt)]
);

/** أنواع دعم ديناميكية؛ الرمز للربط الداخلي فقط، والاسم والوصف للواجهة العربية. */
export const supportTypes = mysqlTable(
  "support_types",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 64 }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    description: text("description"),
    isArchived: int("isArchived").default(0).notNull(),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("support_types_code_uq").on(table.code),
    index("support_types_active_idx").on(table.isArchived),
  ]
);

/** قاموس موحد للمفاهيم التي تستخدمها سياسات الدعم بدل تكرار معنى الدخل أو المعالين في كل منتج. */
export const fieldDefinitions = mysqlTable(
  "field_definitions",
  {
    id: int("id").autoincrement().primaryKey(),
    key: varchar("key", { length: 96 }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    description: text("description").notNull(),
    /** 0019: يُوسَّع بأنواع الشروط والضوابط. */
    kind: mysqlEnum("kind", FIELD_DEFINITION_KINDS).notNull(),
    unitLabel: varchar("unitLabel", { length: 80 }),
    defaultStage: mysqlEnum("defaultStage", ["applicant", "review", "committee"])
      .default("applicant")
      .notNull(),
    isActive: int("isActive").default(1).notNull(),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0019: شكل القيمة وموضوعها وخياراتها. ──
    /** {type:'integer'|'decimal'|'boolean'|'date'|'text', min?, max?, precision?, currency?, period?}. */
    valueSchema: json("valueSchema"),
    subject: mysqlEnum("subject", FIELD_SUBJECTS),
    /** [{id, labelAr, isOther}]. */
    options: json("options"),
    // ── 0022: نوع الإجابة وبطاقة الحقل. NULL في answerType = يُشتق بـ fallbackAnswerType من kind وvalueSchema. ──
    answerType: mysqlEnum("answerType", ANSWER_TYPES),
    /** FieldCard (shared/rules/programFields.ts): الغرض والمصدر والحساسية. NULL = بطاقة غير معلنة. لا تخرج البطاقة من listFields العام. */
    card: json("card"),
  },
  table => [
    uniqueIndex("field_definitions_key_uq").on(table.key),
    index("field_definitions_active_idx").on(table.isActive),
  ]
);

export const criteriaPolicies = mysqlTable(
  "criteria_policies",
  {
    id: int("id").autoincrement().primaryKey(),
    supportTypeId: int("supportTypeId")
      .notNull()
      .references(() => supportTypes.id),
    name: varchar("name", { length: 180 }).notNull(),
    description: text("description"),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("criteria_policies_support_type_idx").on(table.supportTypeId)]
);

/**
 * 0022: منع تكرار إنشاء المسودات على مستوى القاعدة حتى حين لا يوجد policyId بعد. UNIQUE(actorUserId, creationKey)؛
 * inputHash بصمة المدخل فيُرفض إعادة استعمال المفتاح بمدخل مختلف. يكتبه createFromTemplate وcreateDraftFromVersion.
 */
export const policyDraftCreations = mysqlTable(
  "policy_draft_creations",
  {
    id: int("id").autoincrement().primaryKey(),
    actorUserId: int("actorUserId").notNull(),
    creationKey: varchar("creationKey", { length: 64 }).notNull(),
    inputHash: char("inputHash", { length: 64 }).notNull(),
    policyId: int("policyId").notNull(),
    versionId: int("versionId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("policy_draft_creations_actor_key_uq").on(table.actorUserId, table.creationKey),
    foreignKey({ name: "pdc_actor_fk", columns: [table.actorUserId], foreignColumns: [users.id] }),
  ]
);

/** 0022: صف واحد (id = 1) لمصطلحات المؤسسة. مخطط terms معرّف في shared؛ الكتابة بـ updatedByUserId. */
export const organizationSettings = mysqlTable(
  "organization_settings",
  {
    id: tinyint("id").primaryKey(),
    terms: json("terms").notNull(),
    updatedByUserId: int("updatedByUserId"),
    /** يُكتب صراحة عند كل تعديل بدقة 3 (لا ON UPDATE لأن MySQL يشترط تطابق الدقة). */
    updatedAt: timestamp("updatedAt", { fsp: 3 })
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .notNull(),
  },
  table => [
    foreignKey({
      name: "os_updated_by_fk",
      columns: [table.updatedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

export const criteriaPolicyVersions = mysqlTable(
  "criteria_policy_versions",
  {
    id: int("id").autoincrement().primaryKey(),
    policyId: int("policyId")
      .notNull()
      .references(() => criteriaPolicies.id),
    versionNumber: int("versionNumber").notNull(),
    status: mysqlEnum("status", policyStatusValues).default("draft").notNull(),
    /** 0019: بدقة timestamp(3) مثل effectiveTo، فطرفا النافذة [effectiveFrom, effectiveTo) بالدقة نفسها ولا تتداخل نسختان متعاقبتان. */
    effectiveFrom: timestamp("effectiveFrom", { fsp: 3 }),
    publishedAt: timestamp("publishedAt"),
    createdByUserId: int("createdByUserId").references(() => users.id),
    /** آخر من حرّر المسودة؛ لا ينشرها هو ولا منشئها (فصل الواجبات 5). */
    updatedByUserId: int("updatedByUserId").references(() => users.id),
    changeSummary: text("changeSummary"),
    fieldSchema: json("fieldSchema").notNull(),
    ruleSchema: json("ruleSchema").notNull(),
    explanationSchema: json("explanationSchema").notNull(),
    /** 0017: إعدادات سير العمل المُصدَّرة. NULL = الافتراضيات الآمنة (resolveWorkflowConfig). */
    workflowSchema: json("workflowSchema"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0019: نافذة السريان [effectiveFrom, effectiveTo) ووقف القبول وبصمة المحتوى. ──
    /** effectiveFrom للنسخة التالية للمنتج نفسه (LEAD بترتيب publishedAt ثم id). NULL = سارية بلا نهاية. لا يُكتب لمنشورة إلا بقيمة ≥ now. */
    effectiveTo: timestamp("effectiveTo", { fsp: 3 }),
    /** وقف القبول على النسخة (criteria.suspendIntake)، فيتوقف T02 بـ intake_suspended. */
    intakeSuspendedAt: timestamp("intakeSuspendedAt", { fsp: 3 }),
    intakeSuspendedByUserId: int("intakeSuspendedByUserId"),
    intakeSuspensionNote: text("intakeSuspensionNote"),
    existingFilesDisposition: mysqlEnum("existingFilesDisposition", EXISTING_FILES_DISPOSITIONS),
    /** sha256 للمحتوى المنشور، يُحسب عند النشر. NULL للنسخ المنشورة قبل 0019. */
    contentHash: char("contentHash", { length: 64 }),
    /** 0022: النسخة التي أُنشئت هذه المسودة منها (نسب)، NULL للنسخ الأصلية. */
    sourceVersionId: int("sourceVersionId"),
  },
  table => [
    foreignKey({
      name: "cpv_source_version_fk",
      columns: [table.sourceVersionId],
      foreignColumns: [table.id],
    }),
    uniqueIndex("criteria_policy_versions_policy_version_uq").on(
      table.policyId,
      table.versionNumber
    ),
    index("criteria_policy_versions_policy_idx").on(table.policyId),
    index("criteria_policy_versions_status_idx").on(table.status),
    index("criteria_policy_versions_status_effective_idx").on(table.status, table.effectiveFrom),
    foreignKey({
      name: "cpv_intake_suspended_by_fk",
      columns: [table.intakeSuspendedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/**
 * قاعدة اختيار النسخة على مستوى المنتج بسجل سريان خاص بها، لا داخل النسخة: القاعدة هي ما يختار النسخة. القاعدة نفسها تُختار
 * بتاريخ التقديم دائمًا. تغييرها صف جديد يسري للمستقبل. setByUserId NULL لصفوف تعبئة 0019 فقط.
 */
export const supportTypeVersionRules = mysqlTable(
  "support_type_version_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    supportTypeId: int("supportTypeId").notNull(),
    rule: mysqlEnum("rule", VERSION_SELECTION_RULES).notNull(),
    effectiveFrom: timestamp("effectiveFrom", { fsp: 3 }).notNull(),
    effectiveTo: timestamp("effectiveTo", { fsp: 3 }),
    documentReference: varchar("documentReference", { length: 255 }).notNull(),
    setByUserId: int("setByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("support_type_version_rules_type_effective_idx").on(
      table.supportTypeId,
      table.effectiveFrom
    ),
    foreignKey({
      name: "stvr_support_type_fk",
      columns: [table.supportTypeId],
      foreignColumns: [supportTypes.id],
    }),
    foreignKey({
      name: "stvr_set_by_fk",
      columns: [table.setByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** جدول الربط الصريح للقاموس: نسخة مرجعية للعرض والتدقيق مما نُشر في ruleSchema.dictionaryMappings. targetBandId NULL = غير مربوط، فيُحال بلا نقاط. */
export const dictionaryMappings = mysqlTable(
  "dictionary_mappings",
  {
    id: int("id").autoincrement().primaryKey(),
    policyVersionId: int("policyVersionId").notNull(),
    fieldKey: varchar("fieldKey", { length: 96 }).notNull(),
    sourceOptionId: varchar("sourceOptionId", { length: 64 }).notNull(),
    targetBandId: varchar("targetBandId", { length: 64 }),
    decisionCode: varchar("decisionCode", { length: 32 }),
  },
  table => [
    uniqueIndex("dictionary_mappings_version_field_option_uq").on(
      table.policyVersionId,
      table.fieldKey,
      table.sourceOptionId
    ),
    foreignKey({
      name: "dm_policy_version_fk",
      columns: [table.policyVersionId],
      foreignColumns: [criteriaPolicyVersions.id],
    }),
  ]
);

/** مصدر كل قاعدة في نسخة محددة؛ لا يُعاد استخدامه تلقائيًا بين الإصدارات حتى يبقى التاريخ قابلاً للتفسير. */
export const policySources = mysqlTable(
  "policy_sources",
  {
    id: int("id").autoincrement().primaryKey(),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    sourceKey: varchar("sourceKey", { length: 96 }).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    sectionLabel: varchar("sectionLabel", { length: 180 }),
    clauseReference: varchar("clauseReference", { length: 96 }),
    originalText: text("originalText"),
    institutionalInterpretation: text("institutionalInterpretation").notNull(),
    executionMode: mysqlEnum("executionMode", [
      "automatic",
      "after_verification",
      "human_judgment",
      "committee",
      "approval",
    ])
      .default("automatic")
      .notNull(),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("policy_sources_version_key_uq").on(table.policyVersionId, table.sourceKey),
    index("policy_sources_version_idx").on(table.policyVersionId),
  ]
);

/** سجل واحد لكل نوع دعم يضمن وجود معيار نشط واحد فقط في أي لحظة. */
export const activeSupportTypePolicies = mysqlTable(
  "active_support_type_policies",
  {
    supportTypeId: int("supportTypeId")
      .primaryKey()
      .references(() => supportTypes.id),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    activatedByUserId: int("activatedByUserId").references(() => users.id),
    activatedAt: timestamp("activatedAt").defaultNow().notNull(),
  },
  table => [uniqueIndex("active_support_type_policies_version_uq").on(table.policyVersionId)]
);

export const supportApplications = mysqlTable(
  "support_applications",
  {
    id: int("id").autoincrement().primaryKey(),
    referenceCode: varchar("referenceCode", { length: 32 }).notNull().unique(),
    applicantUserId: int("applicantUserId")
      .notNull()
      .references(() => users.id),
    supportTypeId: int("supportTypeId")
      .notNull()
      .references(() => supportTypes.id),
    state: mysqlEnum("state", applicationStateValues).default("draft").notNull(),
    selectedPolicyVersionId: int("selectedPolicyVersionId").references(
      () => criteriaPolicyVersions.id
    ),
    applicantData: json("applicantData").notNull(),
    /** 0022: مصدر كل إجابة (تعبئة مسبقة أو إدخال)، NULL للطلبات القائمة. */
    answerProvenance: json("answerProvenance"),
    verifiedData: json("verifiedData"),
    submittedAt: timestamp("submittedAt"),
    assignedCaseWorkerId: int("assignedCaseWorkerId").references(() => users.id),
    /** من أدخل الطلب بالنيابة عن المستفيد (null إن قدّمه المستفيد بنفسه). */
    submittedByUserId: int("submittedByUserId").references(() => users.id),
    proxyCapacity: mysqlEnum("proxyCapacity", proxyCapacityValues),
    proxyCapacityNote: varchar("proxyCapacityNote", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0017: محاور الحالة الثمانية (shared/workflow/axes.ts). يكتبها المنفّذ وحده. ──
    requestStatus: mysqlEnum("requestStatus", AXIS_VALUES.request).default("draft").notNull(),
    verificationStatus: mysqlEnum("verificationStatus", AXIS_VALUES.verification)
      .default("not_started")
      .notNull(),
    eligibilityStatus: mysqlEnum("eligibilityStatus", AXIS_VALUES.eligibility)
      .default("undetermined")
      .notNull(),
    deliberationStatus: mysqlEnum("deliberationStatus", AXIS_VALUES.deliberation)
      .default("not_required")
      .notNull(),
    grantStatus: mysqlEnum("grantStatus", AXIS_VALUES.grant).default("undetermined").notNull(),
    /** وحدة الصرف (معطّلة في هذا الإصدار): لا يُكتب غير القيمة الأولية. */
    fundingStatus: mysqlEnum("fundingStatus", AXIS_VALUES.funding).default("unallocated").notNull(),
    /** وحدة الصرف (معطّلة في هذا الإصدار): لا يُكتب غير القيمة الأولية. */
    paymentStatus: mysqlEnum("paymentStatus", AXIS_VALUES.payment).default("not_created").notNull(),
    appealStatus: mysqlEnum("appealStatus", AXIS_VALUES.appeal).default("none").notNull(),
    /** قفل تفاؤلي: يزيد مرة واحدة مع كل runTransitions مهما تعددت الخطوات. */
    stateVersion: int("stateVersion").default(0).notNull(),
    /** يزيد مع كل تغيير في الحقائق أو الأدلة أو المرفقات أو verifiedData أو البنود (bumpDataRevision). */
    dataRevision: int("dataRevision").default(0).notNull(),
    /** آخر قرار نهائي سارٍ (الثابت I2). المفتاح الأجنبي معرّف في القيود بسبب الدوران مع application_decisions. */
    currentDecisionId: int("currentDecisionId"),
    stopReasonCode: varchar("stopReasonCode", { length: 48 }),
    withdrawnAt: timestamp("withdrawnAt"),
    closedAt: timestamp("closedAt"),
    closedReasonCode: varchar("closedReasonCode", { length: 48 }),
    /** أول وصول لمحور التحقق إلى «مكتمل». */
    completedAt: timestamp("completedAt"),
    /** من ينتظر الطلب الآن (shared/workflow/awaiting.ts)؛ يخدم تبويب «بانتظاري». */
    awaitingRole: varchar("awaitingRole", { length: 32 }),
    awaitingUserId: int("awaitingUserId"),
    // ── 0019: مراجع اختيار النسخة. يكتبها server/workflow/insertEvaluation.ts وحده (versionPin)، ولا تُكتب فوق تثبيت قائم. ──
    versionReferenceDate: timestamp("versionReferenceDate"),
    /** القاعدة المستعملة فعلًا، منسوخة من support_type_version_rules (legacy_active_pointer لتعبئة 0019 والطلبات السابقة لها). */
    versionSelectionRule: mysqlEnum("versionSelectionRule", VERSION_SELECTION_RULES_USED),
    /** وقت تثبيت selectedPolicyVersionId (T02 لـ submitted_at، وأول اكتمال للتحقق لـ completed_at). NULL = غير مثبتة بعد. */
    versionPinnedAt: timestamp("versionPinnedAt"),
    // ── 0020: إعادة التقديم بعد الرفض بدليل جديد، مرتبطة بالطلب السابق. يكتبها applications.resubmit عند T01 وحده. ──
    previousApplicationId: int("previousApplicationId"),
    /** ما الجديد في إعادة التقديم (20..4000)، يكتبه المتقدم أو مدخله. */
    resubmissionStatement: text("resubmissionStatement"),
    // ── 0021: الأسرة المرتبطة. ليست محورًا؛ يكتبها casework.linkHousehold داخل caseworkWrite، وتعبئتها بخيار --households. ──
    householdId: int("householdId"),
  },
  // نوع الإرجاع صريح لكسر دوران الاستدلال مع application_decisions (sa_current_decision_fk).
  (table): MySqlTableExtraConfigValue[] => [
    index("support_applications_applicant_idx").on(table.applicantUserId),
    index("support_applications_submitted_by_idx").on(table.submittedByUserId),
    index("support_applications_state_idx").on(table.state),
    index("support_applications_type_idx").on(table.supportTypeId),
    index("support_applications_worker_idx").on(table.assignedCaseWorkerId),
    // فهارس قوائم العمل تنتهي بالمؤشر (updatedAt، id) لأن updatedAt وحده غير فريد.
    index("support_applications_axes_queue_idx").on(
      table.requestStatus,
      table.verificationStatus,
      table.deliberationStatus,
      table.updatedAt,
      table.id
    ),
    index("support_applications_deliberation_idx").on(
      table.deliberationStatus,
      table.updatedAt,
      table.id
    ),
    index("support_applications_appeal_idx").on(table.appealStatus, table.updatedAt, table.id),
    index("support_applications_worker_verification_idx").on(
      table.assignedCaseWorkerId,
      table.verificationStatus,
      table.updatedAt,
      table.id
    ),
    index("support_applications_awaiting_idx").on(
      table.awaitingRole,
      table.awaitingUserId,
      table.updatedAt,
      table.id
    ),
    foreignKey({
      name: "sa_current_decision_fk",
      columns: [table.currentDecisionId],
      foreignColumns: [applicationDecisions.id],
    }).onDelete("set null"),
    index("support_applications_previous_idx").on(table.previousApplicationId),
    foreignKey({
      name: "sa_previous_application_fk",
      columns: [table.previousApplicationId],
      foreignColumns: [table.id],
    }),
    index("support_applications_household_idx").on(table.householdId),
    foreignKey({
      name: "sa_household_fk",
      columns: [table.householdId],
      foreignColumns: [households.id],
    }),
  ]
);

export const applicationDocuments = mysqlTable(
  "application_documents",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    documentType: varchar("documentType", { length: 64 }).notNull(),
    originalFilename: varchar("originalFilename", { length: 255 }).notNull(),
    storageKey: text("storageKey").notNull(),
    storageUrl: text("storageUrl").notNull(),
    mimeType: varchar("mimeType", { length: 128 }).notNull(),
    sizeBytes: int("sizeBytes").notNull(),
    verificationState: mysqlEnum("verificationState", ["pending", "verified", "rejected"])
      .default("pending")
      .notNull(),
    uploadedByUserId: int("uploadedByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // ── 0017: الرفع المرحلي لكل بند ورؤية المرفقات. ──
    completionRequestId: int("completionRequestId"),
    completionItemCode: varchar("completionItemCode", { length: 64 }),
    /** staged: محفوظ ولا يراه الموظف ولا يدخل التقييم حتى الإرسال النهائي. NULL للمرفقات القائمة. */
    uploadState: mysqlEnum("uploadState", ["staged", "submitted"]),
    /** ما يرفعه الباحث staff، فلا يعود للمتقدم. القائم applicant. */
    visibility: mysqlEnum("visibility", ["staff", "applicant"]).default("applicant").notNull(),
    // ── 0020: تاريخ المستند وتاريخ انتهائه، ويقرؤهما evidenceValidity. ──
    /** تاريخ المستند نفسه (كشف الحساب أو شهادة الراتب)، لا تاريخ رفعه. NULL للقائم، فيرجع الفحص إلى createdAt. */
    documentDate: date("documentDate", { mode: "date" }),
    /** تاريخ انتهاء صلاحية المستند (الهوية)، يُقارن بتاريخ القرار في T20 (identityValidAt = decision_date). */
    expiresAt: date("expiresAt", { mode: "date" }),
    /** 0020: مرفق قُدّم مع اعتراض (appeals.file). لا يدخل الملف ولا التقييم قبل قبول الاعتراض وإعادة الفتح. */
    appealId: int("appealId"),
  },
  // نوع الإرجاع صريح لكسر دوران الاستدلال مع application_appeals.
  (table): MySqlTableExtraConfigValue[] => [
    index("application_documents_application_idx").on(table.applicationId),
    foreignKey({
      name: "adoc_completion_request_fk",
      columns: [table.completionRequestId],
      foreignColumns: [completionRequests.id],
    }),
    index("application_documents_appeal_idx").on(table.appealId),
    foreignKey({
      name: "adoc_appeal_fk",
      columns: [table.appealId],
      foreignColumns: [applicationAppeals.id],
    }),
  ]
);

/**
 * دفتر الملفات المكتوبة في التخزين: صف لكل ملف يُكتب قبل معاملة الطلب (server/storageLedger.ts). منه الحصة اليومية لكل مستخدم،
 * ومنه تجد مهمة cleanup_orphan_uploads الملفَّ الذي لم يُربط بمستند في application_documents فتحذفه. لا قيد أجنبي: دفتر مؤقت يُمسح بعد يوم.
 */
export const storageUploads = mysqlTable(
  "storage_uploads",
  {
    id: int("id").autoincrement().primaryKey(),
    storageKey: text("storageKey").notNull(),
    userId: int("userId").notNull(),
    sizeBytes: int("sizeBytes").notNull(),
    createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
  },
  table => [
    index("storage_uploads_user_created_idx").on(table.userId, table.createdAt),
    index("storage_uploads_created_idx").on(table.createdAt),
  ]
);

/** حقائق الطلب تحفظ مصادر القيم المتعددة بدل استبدال تصريح المتقدم بالقيمة الموثقة. */
export const applicationFacts = mysqlTable(
  "application_facts",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    fieldKey: varchar("fieldKey", { length: 96 }).notNull(),
    fieldLabel: varchar("fieldLabel", { length: 180 }).notNull(),
    valueKind: mysqlEnum("valueKind", [
      "declared",
      "verified",
      "derived",
      "human_judgment",
    ]).notNull(),
    value: json("value").notNull(),
    applicability: mysqlEnum("applicability", ["applicable", "not_applicable", "unknown"])
      .default("applicable")
      .notNull(),
    /** unverifiable (0017): «متعذر التحقق»، غير الصفر وغير false وغير الفراغ. */
    evidenceState: mysqlEnum("evidenceState", [
      "declared",
      "pending_verification",
      "verified",
      "conflicting",
      "unverifiable",
    ])
      .default("declared")
      .notNull(),
    isPolicyValue: int("isPolicyValue").default(0).notNull(),
    policyRationale: text("policyRationale"),
    recordedByUserId: int("recordedByUserId").references(() => users.id),
    recordedAt: timestamp("recordedAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0019: فترة الحقيقة ومصدرها وسلسلة التصحيح. ──
    periodStart: date("periodStart", { mode: "date" }),
    periodEnd: date("periodEnd", { mode: "date" }),
    sourceKind: mysqlEnum("sourceKind", FACT_SOURCE_KINDS),
    supersedesFactId: int("supersedesFactId"),
    changeKind: mysqlEnum("changeKind", FACT_CHANGE_KINDS),
  },
  table => [
    index("application_facts_application_idx").on(table.applicationId),
    index("application_facts_field_idx").on(table.applicationId, table.fieldKey),
    index("application_facts_kind_idx").on(table.valueKind),
    foreignKey({
      name: "af_supersedes_fk",
      columns: [table.supersedesFactId],
      foreignColumns: [table.id],
    }),
  ]
);

/** دليل قابل للدراسة يمكن ربطه بوثيقة محفوظة أو مرجع خارجي، من دون تخزين bytes داخل الجدول. */
export const applicationEvidence = mysqlTable(
  "application_evidence",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    factId: int("factId").references(() => applicationFacts.id),
    documentId: int("documentId").references(() => applicationDocuments.id),
    evidenceType: varchar("evidenceType", { length: 96 }).notNull(),
    title: varchar("title", { length: 180 }).notNull(),
    externalReference: varchar("externalReference", { length: 255 }),
    state: mysqlEnum("state", ["requested", "received", "verified", "rejected", "conflicting"])
      .default("requested")
      .notNull(),
    reviewerNote: text("reviewerNote"),
    reviewedByUserId: int("reviewedByUserId").references(() => users.id),
    reviewedAt: timestamp("reviewedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("application_evidence_application_idx").on(table.applicationId),
    index("application_evidence_fact_idx").on(table.factId),
    index("application_evidence_state_idx").on(table.state),
  ]
);

/** مهمة دراسة حالة منظمة؛ لا تعدل القرار ولا المبلغ، وإنما توثق العمل البشري المطلوب ومخرجه. */
export const caseStudyTasks = mysqlTable(
  "case_study_tasks",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    factId: int("factId").references(() => applicationFacts.id),
    evidenceId: int("evidenceId").references(() => applicationEvidence.id),
    /** 0019: يُوسَّع بـ negotiation وlower_quote وescalation وreverification. */
    taskType: mysqlEnum("taskType", CASE_TASK_TYPES).notNull(),
    title: varchar("title", { length: 180 }).notNull(),
    instructions: text("instructions").notNull(),
    priority: mysqlEnum("priority", ["normal", "high"]).default("normal").notNull(),
    status: mysqlEnum("status", ["open", "in_progress", "completed", "cancelled"])
      .default("open")
      .notNull(),
    resultNote: text("resultNote"),
    assignedToUserId: int("assignedToUserId").references(() => users.id),
    completedByUserId: int("completedByUserId").references(() => users.id),
    completedAt: timestamp("completedAt"),
    /** 0020 (T30): NULL = النظام (مهمة reverification من periodic_reverification)، كما في grant_suspensions.raisedByUserId. القائم كما هو. */
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    /** 0017: مفتاح أثر القاعدة، فلا يُنشأ أثر مرتين ولا يُعاد فتح ما أُغلق (casework.applyPolicyFacts). */
    effectKey: varchar("effectKey", { length: 160 }),
    // ── 0019: قوة المهمة وأثرها في القرار ومخرجها. ──
    strength: mysqlEnum("strength", STRENGTHS),
    /** المهمة غير الملزمة لا تحجب القرار (0). القائم 1. */
    blocksDecision: int("blocksDecision").default(1).notNull(),
    outcome: mysqlEnum("outcome", TASK_OUTCOMES),
    /** إلزامي لإغلاق المهمة بـ not_possible. */
    notPossibleReason: text("notPossibleReason"),
  },
  table => [
    index("case_study_tasks_application_idx").on(table.applicationId),
    index("case_study_tasks_status_idx").on(table.status),
    index("case_study_tasks_assignee_idx").on(table.assignedToUserId),
    uniqueIndex("case_study_tasks_effect_uq").on(table.applicationId, table.effectKey),
  ]
);

export const applicationEvaluations = mysqlTable(
  "application_evaluations",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    dataSnapshot: json("dataSnapshot").notNull(),
    factorResults: json("factorResults").notNull(),
    totalScore: decimal("totalScore", { precision: 10, scale: 2 }),
    outcome: mysqlEnum("outcome", evaluationOutcomeValues).notNull(),
    explanation: text("explanation").notNull(),
    isPreliminary: int("isPreliminary").default(0).notNull(),
    calculatedByUserId: int("calculatedByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // ── 0017 (يكتبها server/workflow/insertEvaluation.ts وحده) ──
    dataRevision: int("dataRevision"),
    previousEvaluationId: int("previousEvaluationId"),
    changeKind: mysqlEnum("changeKind", [
      "initial",
      "changed_fact",
      "correction",
      "reverification",
      "appeal",
      "version_reselected",
    ]),
    /** {preVoteScore, maxVoteScore, finalThreshold, reachable, mode}. */
    presentationGate: json("presentationGate"),
    // ── 0019: سياق المحرك محفوظ في كل تقييم. '1' مع legacy_closed للنسخ v1، و'2.0' مع اصطلاح v2. ──
    engineVersion: varchar("engineVersion", { length: 16 }),
    boundaryConvention: varchar("boundaryConvention", { length: 48 }),
    /** {eligibility, conditions, classification, amount, decisionRequired[]} (ثلاثة أجزاء مستقلة). NULL لتقييمات v1. */
    outputs: json("outputs"),
  },
  table => [
    index("application_evaluations_application_idx").on(table.applicationId),
    index("application_evaluations_policy_idx").on(table.policyVersionId),
    foreignKey({
      name: "aev_previous_evaluation_fk",
      columns: [table.previousEvaluationId],
      foreignColumns: [table.id],
    }),
  ]
);

export const applicationDecisions = mysqlTable(
  "application_decisions",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    result: mysqlEnum("result", decisionResultValues).notNull(),
    approvedAmount: decimal("approvedAmount", { precision: 12, scale: 2 }),
    approvedDurationMonths: int("approvedDurationMonths"),
    decisionReason: text("decisionReason").notNull(),
    exceptionReason: text("exceptionReason"),
    /** يُشتق في الخادم من الجولة للعرض الداخلي، وتبقى القيمة الحرة في القرارات القديمة للتاريخ. */
    voteSnapshot: json("voteSnapshot"),
    decidedByUserId: int("decidedByUserId")
      .notNull()
      .references(() => users.id),
    decidedAt: timestamp("decidedAt").defaultNow().notNull(),
    // ── 0018: ربط القرار بالتقييم والجولة والحزمة. approvedAmount وapprovedDurationMonths ميتان لا يُكتبان. ──
    evaluationId: int("evaluationId"),
    roundId: int("roundId"),
    packageId: int("packageId"),
    /** القرارات القائمة legacy؛ committee_vote (T20) وpresentation_gate (T21) وprocedural (T20b بلا تصويت). */
    basis: mysqlEnum("basis", DECISION_BASIS_VALUES).default("legacy").notNull(),
    /** القرار البديل يرتبط بالأصل (لا محو). */
    supersedesDecisionId: int("supersedesDecisionId"),
    entitlementStart: date("entitlementStart", { mode: "date" }),
    entitlementEnd: date("entitlementEnd", { mode: "date" }),
    /** 0020: القرار البديل الذي صدر بعد قبول اعتراض يرتبط به (والأصل في supersedesDecisionId). */
    appealId: int("appealId"),
  },
  // نوع الإرجاع صريح لكسر دوران الاستدلال مع deliberation_rounds وdeliberation_packages.
  (table): MySqlTableExtraConfigValue[] => [
    index("application_decisions_application_idx").on(table.applicationId),
    foreignKey({
      name: "adec_evaluation_fk",
      columns: [table.evaluationId],
      foreignColumns: [applicationEvaluations.id],
    }),
    foreignKey({
      name: "adec_round_fk",
      columns: [table.roundId],
      foreignColumns: [deliberationRounds.id],
    }),
    foreignKey({
      name: "adec_package_fk",
      columns: [table.packageId],
      foreignColumns: [deliberationPackages.id],
    }),
    foreignKey({
      name: "adec_supersedes_fk",
      columns: [table.supersedesDecisionId],
      foreignColumns: [table.id],
    }),
    foreignKey({
      name: "adec_appeal_fk",
      columns: [table.appealId],
      foreignColumns: [applicationAppeals.id],
    }),
  ]
);

/** إعادة فتح متتبعة تحفظ القرار السابق وتربط القرار البديل به من دون تعديل أو حذف التاريخ. */
export const applicationDecisionReopenings = mysqlTable(
  "application_decision_reopenings",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    originalDecisionId: int("originalDecisionId")
      .notNull()
      .references(() => applicationDecisions.id),
    requestReason: text("requestReason").notNull(),
    status: mysqlEnum("status", decisionReopeningStatusValues).default("open").notNull(),
    requestedByUserId: int("requestedByUserId")
      .notNull()
      .references(() => users.id),
    reopenedByUserId: int("reopenedByUserId").references(() => users.id),
    openedAt: timestamp("openedAt").defaultNow().notNull(),
    closedAt: timestamp("closedAt"),
    replacementDecisionId: int("replacementDecisionId").references(() => applicationDecisions.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    /** 0020: إعادة فتح بإجراء موظف (T22) أو بقبول اعتراض (T29 ثم T22 في المعاملة نفسها). القائم staff. */
    source: mysqlEnum("source", REOPENING_SOURCES).default("staff").notNull(),
  },
  table => [
    index("application_decision_reopenings_application_idx").on(table.applicationId),
    index("application_decision_reopenings_status_idx").on(table.applicationId, table.status),
    index("application_decision_reopenings_original_decision_idx").on(table.originalDecisionId),
  ]
);

/** قاعدة منفعة إصدارّية: تحدد طريقة اقتراح منفعة وسقفها، ولا تنفذ صرفًا أو تحويلًا. */
export const benefitRules = mysqlTable(
  "benefit_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    benefitType: mysqlEnum("benefitType", benefitTypeValues).notNull(),
    fixedAmount: decimal("fixedAmount", { precision: 12, scale: 2 }),
    percentageRate: decimal("percentageRate", { precision: 7, scale: 4 }),
    sourceFieldKey: varchar("sourceFieldKey", { length: 96 }),
    capAmount: decimal("capAmount", { precision: 12, scale: 2 }),
    formulaSchema: json("formulaSchema").notNull(),
    recipientGuidance: text("recipientGuidance"),
    recipientType: mysqlEnum("recipientType", benefitRecipientTypeValues)
      .default("applicant")
      .notNull(),
    recipientVerificationRequired: int("recipientVerificationRequired").default(1).notNull(),
    dualApprovalRequired: int("dualApprovalRequired").default(1).notNull(),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0021: المبلغ بعملته وفترته. ──
    currency: char("currency", { length: 3 }).default("SAR").notNull(),
    period: mysqlEnum("period", BENEFIT_PERIODS),
  },
  table => [
    uniqueIndex("benefit_rules_version_uq").on(table.policyVersionId),
    index("benefit_rules_policy_idx").on(table.policyVersionId),
  ]
);

/** اقتراح منفعة قابل للمراجعة؛ لا يحمل أي حالة صرف أو دفع. */
export const applicationBenefitProposals = mysqlTable(
  "application_benefit_proposals",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    policyVersionId: int("policyVersionId")
      .notNull()
      .references(() => criteriaPolicyVersions.id),
    benefitRuleId: int("benefitRuleId").references(() => benefitRules.id),
    calculatedAmount: decimal("calculatedAmount", { precision: 12, scale: 2 }),
    cappedAmount: decimal("cappedAmount", { precision: 12, scale: 2 }),
    proposedAmount: decimal("proposedAmount", { precision: 12, scale: 2 }),
    status: mysqlEnum("status", benefitProposalStatusValues).default("draft").notNull(),
    rationale: text("rationale").notNull(),
    exceptionReason: text("exceptionReason"),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    reviewedByUserId: int("reviewedByUserId").references(() => users.id),
    reviewedAt: timestamp("reviewedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    // ── 0018: الربط بالقرار والحزمة، وأعمدة المبالغ للعرض، والاعتماد بثلاث نتائج (T25 وT26). ──
    /** آخر قرار اعتماد للطلب سابق للاقتراح (تعبئة 0018)، وللاقتراحات الجديدة currentDecisionId وقت T23. */
    decisionId: int("decisionId"),
    packageId: int("packageId"),
    requestedAmount: decimal("requestedAmount", { precision: 12, scale: 2 }),
    provenAmount: decimal("provenAmount", { precision: 12, scale: 2 }),
    policyCapAmount: decimal("policyCapAmount", { precision: 12, scale: 2 }),
    tableAmount: decimal("tableAmount", { precision: 12, scale: 2 }),
    approvalTier: mysqlEnum("approvalTier", BENEFIT_APPROVAL_TIERS),
    /** رمز قرار مؤسسي معلّق (الأول بين الرموز المختومة): لا يُقبل T25 ما دام الرمز مفتوحًا. */
    pendingDecisionCode: varchar("pendingDecisionCode", { length: 32 }),
    /** sha256 للاقتراح المعروض؛ الاعتماد يرتبط بها. */
    proposalHash: char("proposalHash", { length: 64 }),
    invalidatedAt: timestamp("invalidatedAt"),
    invalidatedReason: varchar("invalidatedReason", { length: 255 }),
    returnedAt: timestamp("returnedAt"),
    returnReason: text("returnReason"),
    rejectedByAuthorityUserId: int("rejectedByAuthorityUserId"),
    // ── 0021: شروط الصرف تدخل بصمة الاقتراح إن لم تكن فارغة (disbursementConditionsOf)، وكل رموز الحجب المختومة وقت T23
    // (pendingDecisionCode = الأول). يقرؤها T25 بـ proposalDecisionCodes. ──
    disbursementConditions: json("disbursementConditions"),
    pendingDecisionCodes: json("pendingDecisionCodes"),
  },
  (table): MySqlTableExtraConfigValue[] => [
    index("application_benefit_proposals_application_idx").on(table.applicationId),
    index("application_benefit_proposals_policy_idx").on(table.policyVersionId),
    index("application_benefit_proposals_status_idx").on(table.applicationId, table.status),
    foreignKey({
      name: "abp_decision_fk",
      columns: [table.decisionId],
      foreignColumns: [applicationDecisions.id],
    }),
    foreignKey({
      name: "abp_package_fk",
      columns: [table.packageId],
      foreignColumns: [deliberationPackages.id],
    }),
    foreignKey({
      name: "abp_rejected_by_fk",
      columns: [table.rejectedByAuthorityUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** اعتماد مستقل متسلسل لاقتراح منفعة؛ لا يمثل أمر صرف أو دفعة أو تحويلًا ماليًا. */
export const benefitProposalApprovals = mysqlTable(
  "benefit_proposal_approvals",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId")
      .notNull()
      .references(() => applicationBenefitProposals.id),
    approvalOrder: int("approvalOrder").notNull(),
    approvedByUserId: int("approvedByUserId")
      .notNull()
      .references(() => users.id),
    note: text("note").notNull(),
    approvedAt: timestamp("approvedAt").defaultNow().notNull(),
    /** 0018: بصمة الاقتراح المعروض وقت الاعتماد (T25: proposal_hash_matches). NULL للاعتمادات القديمة. */
    proposalHash: char("proposalHash", { length: 64 }),
  },
  table => [
    uniqueIndex("benefit_approval_order_uq").on(table.proposalId, table.approvalOrder),
    uniqueIndex("benefit_approval_user_uq").on(table.proposalId, table.approvedByUserId),
    index("benefit_approval_proposal_idx").on(table.proposalId),
  ]
);

export const applicationEvents = mysqlTable(
  "application_events",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    actorUserId: int("actorUserId").references(() => users.id),
    eventType: varchar("eventType", { length: 96 }).notNull(),
    fromState: varchar("fromState", { length: 48 }),
    toState: varchar("toState", { length: 48 }),
    message: text("message").notNull(),
    metadata: json("metadata"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // ── 0017: السجل يبقى للإضافة فقط. ──
    transitionKey: varchar("transitionKey", { length: 64 }),
    /** الدور الذي منح الصلاحية المستعملة (roleForPermission)، أو 'system'. */
    actorRole: varchar("actorRole", { length: 32 }),
    axesBefore: json("axesBefore"),
    axesAfter: json("axesAfter"),
    policyVersionId: int("policyVersionId"),
    evaluationId: int("evaluationId").references(() => applicationEvaluations.id),
    /** التصحيح حدث جديد يشير إلى ما صححه. */
    correctsEventId: int("correctsEventId").references((): AnyMySqlColumn => applicationEvents.id),
    reasonCode: varchar("reasonCode", { length: 48 }),
    /** يصحح ظهور الملاحظات الداخلية للمتقدم: الافتراضي staff. */
    visibility: mysqlEnum("visibility", ["staff", "applicant"]).default("staff").notNull(),
    /** نص آمن للمتقدم من القالب (APPLICANT_EVENT_MESSAGES)، لا من ملاحظة الموظف. */
    applicantMessage: varchar("applicantMessage", { length: 500 }),
    /** 'u:{actorUserId}' أو 'system': فضاء مفتاح منع التكرار لكل فاعل. */
    idempotencyActor: varchar("idempotencyActor", { length: 32 }),
    /** من العميل uuid فقط؛ مفاتيح النظام تبدأ بـ sys: ويرفضها zod من العميل. */
    idempotencyKey: varchar("idempotencyKey", { length: 64 }),
    /** sha256 للمدخل المعياري؛ المفتاح نفسه بمدخل مختلف يعطي idempotency_conflict. */
    inputHash: char("inputHash", { length: 64 }),
  },
  table => [
    index("application_events_application_idx").on(table.applicationId),
    index("application_events_app_created_idx").on(table.applicationId, table.createdAt),
    index("application_events_transition_idx").on(table.transitionKey),
    // 0025: مركز التدقيق يرتب كل الأحداث بالأحدث (server/routers/audit.ts)، وهذا أكبر جدول.
    index("application_events_created_idx").on(table.createdAt),
    uniqueIndex("application_events_idempotency_uq").on(
      table.idempotencyActor,
      table.idempotencyKey
    ),
    foreignKey({
      name: "ae_policy_version_fk",
      columns: [table.policyVersionId],
      foreignColumns: [criteriaPolicyVersions.id],
    }),
  ]
);

/** أحداث إدارية مركزية (الحسابات والحوكمة والاستثناءات المعلنة)؛ لا تحمل أي بيانات مالية أو مصرفية. */
export const systemAuditEvents = mysqlTable(
  "system_audit_events",
  {
    id: int("id").autoincrement().primaryKey(),
    actorUserId: int("actorUserId").references(() => users.id),
    eventType: varchar("eventType", { length: 96 }).notNull(),
    entityType: varchar("entityType", { length: 64 }).notNull(),
    entityId: int("entityId"),
    message: text("message").notNull(),
    metadata: json("metadata"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("system_audit_events_created_idx").on(table.createdAt),
    index("system_audit_events_type_idx").on(table.eventType),
  ]
);

export const userNotifications = mysqlTable(
  "user_notifications",
  {
    id: int("id").autoincrement().primaryKey(),
    recipientUserId: int("recipientUserId")
      .notNull()
      .references(() => users.id),
    applicationId: int("applicationId").references(() => supportApplications.id),
    title: varchar("title", { length: 180 }).notNull(),
    body: text("body").notNull(),
    readAt: timestamp("readAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // ── 0017 (shared/workflow/notificationTemplates.ts) ──
    kind: varchar("kind", { length: 64 }).default("legacy").notNull(),
    audience: mysqlEnum("audience", ["applicant", "staff"]).default("applicant").notNull(),
    sentAt: timestamp("sentAt"),
    /** إثبات التسلم داخل المنصة: notifications.ack بعد العرض فعلًا، لا استعلام قراءة. */
    deliveredAt: timestamp("deliveredAt"),
    dedupeKey: varchar("dedupeKey", { length: 160 }),
    /** مسار داخلي نسبي فقط، بلا بيانات شخصية. */
    actionPath: varchar("actionPath", { length: 255 }),
    deadlineId: int("deadlineId").references((): AnyMySqlColumn => applicationDeadlines.id),
  },
  table => [
    index("user_notifications_recipient_idx").on(table.recipientUserId),
    uniqueIndex("user_notifications_dedupe_uq").on(table.dedupeKey),
    index("user_notifications_recipient_read_idx").on(table.recipientUserId, table.readAt),
    index("user_notifications_application_idx").on(table.applicationId),
  ]
);

// ---------------------------------------------------------------------------------------------
// 0017_workflow_axes: المهل وطلبات الاستكمال ومحاولات التحقق والقنوات وسجل القرارات وسجل المهام.
// ---------------------------------------------------------------------------------------------

/** قنوات خارج المنصة. الرسائل النصية معطلة افتراضيًا (NOTIFY_SMS_ENABLED=false). */
export const notificationDeliveries = mysqlTable(
  "notification_deliveries",
  {
    id: int("id").autoincrement().primaryKey(),
    notificationId: int("notificationId")
      .notNull()
      .references(() => userNotifications.id),
    channel: mysqlEnum("channel", ["sms"]).notNull(),
    status: mysqlEnum("status", ["pending", "sent", "failed", "skipped"])
      .default("pending")
      .notNull(),
    attempts: int("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("nextAttemptAt"),
    lastError: varchar("lastError", { length: 255 }),
    providerMessageId: varchar("providerMessageId", { length: 128 }),
    sentAt: timestamp("sentAt"),
    deliveredAt: timestamp("deliveredAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("notification_deliveries_channel_uq").on(table.notificationId, table.channel),
    index("notification_deliveries_status_idx").on(table.status, table.nextAttemptAt),
  ]
);

/** المهل. openKey = '{applicationId}:{kind}' ما دامت مفتوحة ثم NULL، فتوجد مهلة مفتوحة واحدة من كل نوع. */
export const applicationDeadlines = mysqlTable(
  "application_deadlines",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    kind: mysqlEnum("kind", [
      "completion",
      "appeal_window",
      "reverification_due",
      "entitlement_end",
    ]).notNull(),
    status: mysqlEnum("status", ["open", "satisfied", "expired", "cancelled", "superseded"])
      .default("open")
      .notNull(),
    /** يساوي sentAt لإشعار البدء. */
    startsAt: timestamp("startsAt").notNull(),
    /** نهاية يوم الرياض لليوم startsAt + windowDays (completionDeadlineSchedule). */
    dueAt: timestamp("dueAt").notNull(),
    basisNotificationId: int("basisNotificationId"),
    /** {windowDays, reminderDaysBeforeDue:[7,1]} منقولًا من workflowSchema. */
    policySnapshot: json("policySnapshot").notNull(),
    reminder1DueAt: timestamp("reminder1DueAt"),
    reminder2DueAt: timestamp("reminder2DueAt"),
    reminder1SentAt: timestamp("reminder1SentAt"),
    reminder2SentAt: timestamp("reminder2SentAt"),
    extendedFromDeadlineId: int("extendedFromDeadlineId"),
    extensionReason: text("extensionReason"),
    closedAt: timestamp("closedAt"),
    closedReason: varchar("closedReason", { length: 48 }),
    /** NULL يعني النظام. */
    createdByUserId: int("createdByUserId"),
    openKey: varchar("openKey", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("application_deadlines_open_key_uq").on(table.openKey),
    index("application_deadlines_status_due_idx").on(table.status, table.dueAt),
    index("application_deadlines_status_r1_idx").on(table.status, table.reminder1DueAt),
    index("application_deadlines_status_r2_idx").on(table.status, table.reminder2DueAt),
    index("application_deadlines_application_idx").on(table.applicationId),
    foreignKey({
      name: "ad_basis_notification_fk",
      columns: [table.basisNotificationId],
      foreignColumns: [userNotifications.id],
    }),
    foreignKey({
      name: "ad_extended_from_fk",
      columns: [table.extendedFromDeadlineId],
      foreignColumns: [table.id],
    }),
  ]
);

export const completionRequestSourceValues = [
  "researcher",
  "decision_more_information",
  "committee_return",
  "appeal",
  "legacy_migration",
] as const;
/** بند طلب الاستكمال: من قائمة معرّفة (نوع مستند أو حقيقة في النسخة). */
export type CompletionItem = {
  code: string;
  labelAr: string;
  howToSubmitAr: string;
  documentType?: string;
  factKey?: string;
  fulfilledAt?: string;
};

export const completionRequests = mysqlTable(
  "completion_requests",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    deadlineId: int("deadlineId").references(() => applicationDeadlines.id),
    source: mysqlEnum("source", completionRequestSourceValues).notNull(),
    items: json("items").$type<CompletionItem[]>().notNull(),
    /** نص للمتقدم. */
    applicantInstructions: varchar("applicantInstructions", { length: 1000 }).notNull(),
    /** للموظفين فقط، لا يظهر في أي إسقاط للمتقدم. */
    internalNote: text("internalNote"),
    status: mysqlEnum("status", ["open", "fulfilled", "cancelled", "expired"])
      .default("open")
      .notNull(),
    requestedByUserId: int("requestedByUserId").references(() => users.id),
    fulfilledAt: timestamp("fulfilledAt"),
    fulfilledByUserId: int("fulfilledByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("completion_requests_application_status_idx").on(table.applicationId, table.status),
  ]
);

/** محاولات التحقق: التعذر يُسجَّل ولا يتحول إلى قيمة صفرية. */
export const verificationAttempts = mysqlTable(
  "verification_attempts",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId")
      .notNull()
      .references(() => supportApplications.id),
    factKey: varchar("factKey", { length: 96 }),
    sourceKind: mysqlEnum("sourceKind", [
      "official_source",
      "document",
      "declaration",
      "field_visit",
      "other",
    ]).notNull(),
    sourceLabel: varchar("sourceLabel", { length: 180 }).notNull(),
    outcome: mysqlEnum("outcome", ["confirmed", "mismatch", "unavailable", "error"]).notNull(),
    attemptedAt: timestamp("attemptedAt").notNull(),
    attemptedByUserId: int("attemptedByUserId")
      .notNull()
      .references(() => users.id),
    alternativeRequested: varchar("alternativeRequested", { length: 255 }),
    note: text("note"),
  },
  table => [index("verification_attempts_application_idx").on(table.applicationId)]
);

export const institutionalDecisionStatusValues = [
  "open",
  "pending_confirmation",
  "resolved",
  "superseded",
] as const;

/** سجل القرارات المؤسسية. blocksAutomation لا يغيّره upsert، بل resolve أو setBlocking. */
export const institutionalDecisions = mysqlTable(
  "institutional_decisions",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 32 }).notNull(),
    titleAr: varchar("titleAr", { length: 240 }).notNull(),
    questionAr: text("questionAr").notNull(),
    safeConductAr: text("safeConductAr").notNull(),
    status: mysqlEnum("status", institutionalDecisionStatusValues).notNull(),
    blocksAutomation: int("blocksAutomation").default(1).notNull(),
    /** NULL للبذور. */
    createdByUserId: int("createdByUserId"),
    /** آخر محرر؛ لا يحسم البند من حرره آخر مرة. */
    updatedByUserId: int("updatedByUserId"),
    resolutionAr: text("resolutionAr"),
    resolvedValue: json("resolvedValue"),
    /** دور لا اسم شخص. */
    ownerLabel: varchar("ownerLabel", { length: 180 }).notNull(),
    sourceRef: varchar("sourceRef", { length: 160 }).notNull(),
    affectedAreas: json("affectedAreas").$type<string[]>().notNull(),
    approvedByUserId: int("approvedByUserId").references(() => users.id),
    approvedAt: timestamp("approvedAt"),
    effectiveFrom: timestamp("effectiveFrom"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("institutional_decisions_code_uq").on(table.code),
    index("institutional_decisions_status_idx").on(table.status),
  ]
);

/** سجل تغيّر بنود سجل القرارات، للإضافة فقط. */
export const institutionalDecisionEvents = mysqlTable(
  "institutional_decision_events",
  {
    id: int("id").autoincrement().primaryKey(),
    decisionId: int("decisionId").notNull(),
    actorUserId: int("actorUserId"),
    action: mysqlEnum("action", ["created", "edited", "status_changed"]).notNull(),
    before: json("before"),
    after: json("after"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("institutional_decision_events_decision_idx").on(table.decisionId, table.createdAt),
    foreignKey({
      name: "ide_decision_fk",
      columns: [table.decisionId],
      foreignColumns: [institutionalDecisions.id],
    }),
  ]
);

/** سجل تشغيل المهام. صفوف running الأقدم من مهلة النبضة تُعلَّم abandoned عند الإقلاع. */
export const jobRuns = mysqlTable(
  "job_runs",
  {
    id: int("id").autoincrement().primaryKey(),
    jobName: varchar("jobName", { length: 64 }).notNull(),
    startedAt: timestamp("startedAt").notNull(),
    finishedAt: timestamp("finishedAt"),
    status: mysqlEnum("status", [
      "running",
      "succeeded",
      "failed",
      "skipped_locked",
      "abandoned",
    ]).notNull(),
    processedCount: int("processedCount").default(0).notNull(),
    errorMessage: varchar("errorMessage", { length: 1000 }),
  },
  table => [
    index("job_runs_job_started_idx").on(table.jobName, table.startedAt),
    // 0025: markAbandoned يبحث عن running القديمة، والتنظيف يحذف ما تجاوز مدة الاحتفاظ (server/jobs/scheduler.ts).
    index("job_runs_status_started_idx").on(table.status, table.startedAt),
    index("job_runs_started_idx").on(table.startedAt),
  ]
);

// ---------------------------------------------------------------------------------------------
// 0018_deliberation: اللجان والعضويات والحزم والجولات والمشاركون والأصوات والتفويضات وسجل الوصول الحساس.
// للإضافة فقط: deliberation_round_events وsensitive_access_log. لا تعديل إلا بأعمدة الإبطال: committee_votes.invalidated*،
// deliberation_packages.superseded*، committee_memberships.effectiveTo/ended*/activeKey، authority_delegations.revoked*.
// ---------------------------------------------------------------------------------------------

/** اللجان. 0018 تُدرج «main» بلا أعضاء؛ لا عضويات تلقائية من الأدوار. */
export const committees = mysqlTable(
  "committees",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 64 }).notNull(),
    nameAr: varchar("nameAr", { length: 180 }).notNull(),
    /** مقام النصاب N إن ضُبط؛ وإلا N = عدد العضويات السارية عند الفتح. */
    officialSize: int("officialSize"),
    isActive: int("isActive").default(1).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("committees_code_uq").on(table.code),
    foreignKey({
      name: "cmt_created_by_fk",
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** العضوية السارية (القاعدتان 10 و12). activeKey = '{committeeId}:{userId}' ما دامت سارية، ثم NULL. */
export const committeeMemberships = mysqlTable(
  "committee_memberships",
  {
    id: int("id").autoincrement().primaryKey(),
    committeeId: int("committeeId").notNull(),
    userId: int("userId").notNull(),
    memberRole: mysqlEnum("memberRole", COMMITTEE_MEMBER_ROLES).notNull(),
    effectiveFrom: timestamp("effectiveFrom").notNull(),
    effectiveTo: timestamp("effectiveTo"),
    grantedByUserId: int("grantedByUserId").notNull(),
    grantedAt: timestamp("grantedAt").notNull(),
    endedByUserId: int("endedByUserId"),
    endReason: varchar("endReason", { length: 255 }),
    activeKey: varchar("activeKey", { length: 64 }),
  },
  table => [
    uniqueIndex("committee_memberships_active_uq").on(table.activeKey),
    index("committee_memberships_user_idx").on(table.userId),
    index("committee_memberships_committee_idx").on(table.committeeId),
    foreignKey({
      name: "cm_committee_fk",
      columns: [table.committeeId],
      foreignColumns: [committees.id],
    }),
    foreignKey({ name: "cm_user_fk", columns: [table.userId], foreignColumns: [users.id] }),
    foreignKey({
      name: "cm_granted_by_fk",
      columns: [table.grantedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "cm_ended_by_fk",
      columns: [table.endedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** الحزمة المجمّدة: لا تُعدَّل بعد الإدراج إلا supersededAt وsupersededReason مرة واحدة. */
export const deliberationPackages = mysqlTable(
  "deliberation_packages",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    policyVersionId: int("policyVersionId").notNull(),
    evaluationId: int("evaluationId").notNull(),
    dataRevision: int("dataRevision").notNull(),
    /** الحقائق المعتمدة: المفتاح والقيمة وحالة الدليل والفترة. */
    factsSnapshot: json("factsSnapshot").notNull(),
    /** معرّف الدليل ونوعه وحالته فقط. */
    evidenceSummary: json("evidenceSummary").notNull(),
    /** معرّف المرفق ونوعه وحالة تحققه وcommitteeViewable. بلا روابط. */
    documentSummary: json("documentSummary").notNull(),
    recommendationText: text("recommendationText").notNull(),
    recommendedByUserId: int("recommendedByUserId").notNull(),
    /** إلزامي في T13 لنمطي committee_amount_within_cap وgap_after_insurance. */
    recommendedAmount: decimal("recommendedAmount", { precision: 12, scale: 2 }),
    tableAmount: decimal("tableAmount", { precision: 12, scale: 2 }),
    /** نوع المستلم فقط. */
    recipientSummary: json("recipientSummary"),
    /** sha256 للنص القانوني (canonicalJson). */
    contentHash: char("contentHash", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    supersededAt: timestamp("supersededAt"),
    supersededReason: varchar("supersededReason", { length: 255 }),
    // ── 0021: البنود غير المزالة وأعداد الأسرة كما جُمّدت (PackageItemSummary[] وPackageHouseholdSummary). NULL = غائب. ──
    itemsSummary: json("itemsSummary"),
    householdSummary: json("householdSummary"),
  },
  table => [
    index("deliberation_packages_app_created_idx").on(table.applicationId, table.createdAt),
    foreignKey({
      name: "dpkg_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "dpkg_policy_version_fk",
      columns: [table.policyVersionId],
      foreignColumns: [criteriaPolicyVersions.id],
    }),
    foreignKey({
      name: "dpkg_evaluation_fk",
      columns: [table.evaluationId],
      foreignColumns: [applicationEvaluations.id],
    }),
    foreignKey({
      name: "dpkg_recommended_by_fk",
      columns: [table.recommendedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** جولة التصويت. openKey = '{applicationId}' ما دامت مفتوحة، فلا جولتان مفتوحتان لطلب واحد. */
export const deliberationRounds = mysqlTable(
  "deliberation_rounds",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    roundNumber: int("roundNumber").notNull(),
    committeeId: int("committeeId").notNull(),
    packageId: int("packageId").notNull(),
    status: mysqlEnum("status", ROUND_STATUSES).notNull(),
    openKey: varchar("openKey", { length: 32 }),
    /** من workflowSchema.voting المحلول وقت الفتح. */
    votePolicySnapshot: json("votePolicySnapshot").notNull(),
    /** [{userId, memberRole}] عند الفتح: أهلية التصويت تُقرأ منها. */
    memberSnapshot: json("memberSnapshot").notNull(),
    /** N. */
    councilSize: int("councilSize").notNull(),
    presentCount: int("presentCount"),
    recusedCount: int("recusedCount"),
    /** D. */
    eligibleVoterCount: int("eligibleVoterCount"),
    approveCount: int("approveCount"),
    rejectCount: int("rejectCount"),
    abstainCount: int("abstainCount"),
    quorumMet: int("quorumMet"),
    resultCategory: mysqlEnum("resultCategory", ROUND_RESULT_CATEGORIES),
    castingVoteUsed: int("castingVoteUsed").default(0).notNull(),
    outcome: mysqlEnum("outcome", ROUND_OUTCOMES),
    outcomeReason: text("outcomeReason"),
    openedByUserId: int("openedByUserId").notNull(),
    openedAt: timestamp("openedAt").notNull(),
    closedByUserId: int("closedByUserId"),
    closedAt: timestamp("closedAt"),
    voidedReason: varchar("voidedReason", { length: 255 }),
  },
  table => [
    uniqueIndex("deliberation_rounds_app_number_uq").on(table.applicationId, table.roundNumber),
    uniqueIndex("deliberation_rounds_open_key_uq").on(table.openKey),
    index("deliberation_rounds_status_idx").on(table.status, table.openedAt),
    index("deliberation_rounds_package_idx").on(table.packageId),
    foreignKey({
      name: "dr_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "dr_committee_fk",
      columns: [table.committeeId],
      foreignColumns: [committees.id],
    }),
    foreignKey({
      name: "dr_package_fk",
      columns: [table.packageId],
      foreignColumns: [deliberationPackages.id],
    }),
    foreignKey({
      name: "dr_opened_by_fk",
      columns: [table.openedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "dr_closed_by_fk",
      columns: [table.closedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** المشاركون في الجولة: الحضور (القيمة الحالية، وكل تغيير حدث attendance_set) والإفصاح والتنحي (يُكتبان مرة واحدة). */
export const deliberationParticipants = mysqlTable(
  "deliberation_participants",
  {
    id: int("id").autoincrement().primaryKey(),
    roundId: int("roundId").notNull(),
    userId: int("userId").notNull(),
    attendance: mysqlEnum("attendance", ATTENDANCE_VALUES),
    attendanceRecordedByUserId: int("attendanceRecordedByUserId"),
    attendanceRecordedAt: timestamp("attendanceRecordedAt"),
    recusal: mysqlEnum("recusal", RECUSAL_VALUES),
    disclosureReason: varchar("disclosureReason", { length: 500 }),
    disclosedAt: timestamp("disclosedAt"),
  },
  table => [
    uniqueIndex("deliberation_participants_round_user_uq").on(table.roundId, table.userId),
    foreignKey({
      name: "dpart_round_fk",
      columns: [table.roundId],
      foreignColumns: [deliberationRounds.id],
    }),
    foreignKey({ name: "dpart_user_fk", columns: [table.userId], foreignColumns: [users.id] }),
  ]
);

/** سجل أحداث الجولة للإضافة فقط (عقد «لا update ولا delete»). detail بلا قيمة صوت أبدًا. */
export const deliberationRoundEvents = mysqlTable(
  "deliberation_round_events",
  {
    id: int("id").autoincrement().primaryKey(),
    roundId: int("roundId").notNull(),
    actorUserId: int("actorUserId"),
    subjectUserId: int("subjectUserId"),
    kind: mysqlEnum("kind", ROUND_EVENT_KINDS).notNull(),
    detail: json("detail"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("deliberation_round_events_round_created_idx").on(table.roundId, table.createdAt),
    foreignKey({
      name: "dre_round_fk",
      columns: [table.roundId],
      foreignColumns: [deliberationRounds.id],
    }),
  ]
);

/** الأصوات الفردية. activeKey = '{roundId}:{voterUserId}:{isCastingVote}' للصوت الساري، ثم NULL عند الإبطال. */
export const committeeVotes = mysqlTable(
  "committee_votes",
  {
    id: int("id").autoincrement().primaryKey(),
    roundId: int("roundId").notNull(),
    packageId: int("packageId").notNull(),
    voterUserId: int("voterUserId").notNull(),
    value: mysqlEnum("value", VOTE_VALUES).notNull(),
    isCastingVote: int("isCastingVote").default(0).notNull(),
    /** إلزامي لصوت الترجيح. */
    reason: varchar("reason", { length: 1000 }),
    castAt: timestamp("castAt").notNull(),
    invalidatedAt: timestamp("invalidatedAt"),
    invalidationReason: mysqlEnum("invalidationReason", VOTE_INVALIDATION_REASONS),
    activeKey: varchar("activeKey", { length: 64 }),
  },
  table => [
    uniqueIndex("committee_votes_active_uq").on(table.activeKey),
    index("committee_votes_round_idx").on(table.roundId),
    foreignKey({
      name: "cv_round_fk",
      columns: [table.roundId],
      foreignColumns: [deliberationRounds.id],
    }),
    foreignKey({
      name: "cv_package_fk",
      columns: [table.packageId],
      foreignColumns: [deliberationPackages.id],
    }),
    foreignKey({ name: "cv_voter_fk", columns: [table.voterUserId], foreignColumns: [users.id] }),
  ]
);

/** سجل التفويضات (القاعدة 11). تقبل delegations.grant حاليًا exception_approval فقط (ENABLED_DELEGATION_SCOPES). */
export const authorityDelegations = mysqlTable(
  "authority_delegations",
  {
    id: int("id").autoincrement().primaryKey(),
    delegateUserId: int("delegateUserId").notNull(),
    scope: mysqlEnum("scope", DELEGATION_SCOPES).notNull(),
    /** NULL = كل المنتجات. */
    supportTypeId: int("supportTypeId"),
    maxAmount: decimal("maxAmount", { precision: 12, scale: 2 }),
    effectiveFrom: timestamp("effectiveFrom").notNull(),
    effectiveTo: timestamp("effectiveTo"),
    /** مرجع قرار التفويض، إلزامي. */
    documentReference: varchar("documentReference", { length: 255 }).notNull(),
    grantedByUserId: int("grantedByUserId").notNull(),
    grantedAt: timestamp("grantedAt").notNull(),
    revokedAt: timestamp("revokedAt"),
    revokedByUserId: int("revokedByUserId"),
  },
  table => [
    index("authority_delegations_delegate_scope_idx").on(table.delegateUserId, table.scope),
    foreignKey({
      name: "adel_delegate_fk",
      columns: [table.delegateUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "adel_support_type_fk",
      columns: [table.supportTypeId],
      foreignColumns: [supportTypes.id],
    }),
    foreignKey({
      name: "adel_granted_by_fk",
      columns: [table.grantedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "adel_revoked_by_fk",
      columns: [table.revokedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** سجل الوصول الحساس للإضافة فقط: كل فتح مرفق أو حزمة من نطاق اللجنة، بالسماح أو الرفض. يقرؤه audit.accessLog. */
export const sensitiveAccessLog = mysqlTable(
  "sensitive_access_log",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").notNull(),
    applicationId: int("applicationId").notNull(),
    resource: mysqlEnum("resource", SENSITIVE_ACCESS_RESOURCES).notNull(),
    resourceId: int("resourceId"),
    roundId: int("roundId"),
    /** نطاق القراءة (applicationReadScope) وقت الوصول. */
    scope: varchar("scope", { length: 32 }).notNull(),
    allowed: int("allowed").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("sensitive_access_log_app_created_idx").on(table.applicationId, table.createdAt),
    index("sensitive_access_log_user_created_idx").on(table.userId, table.createdAt),
    foreignKey({ name: "sal_user_fk", columns: [table.userId], foreignColumns: [users.id] }),
    foreignKey({
      name: "sal_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "sal_round_fk",
      columns: [table.roundId],
      foreignColumns: [deliberationRounds.id],
    }),
  ]
);

// ---------------------------------------------------------------------------------------------
// 0019_policy_versioning_rules_v2: الأحكام البشرية. بقية 0019 أعمدة على جداول قائمة أعلاه.
// ---------------------------------------------------------------------------------------------

/** بطاقة الحكم البشري: الحكم بمبرر (20 حرفًا على الأقل يفرضها الخادم) وأدلة، والتصحيح حكم جديد يشير إلى ما صححه. */
export const humanJudgments = mysqlTable(
  "human_judgments",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    policyVersionId: int("policyVersionId").notNull(),
    /** معرّف الشرط أو الضابط. */
    judgmentKey: varchar("judgmentKey", { length: 96 }).notNull(),
    scope: mysqlEnum("scope", JUDGMENT_SCOPES).notNull(),
    scopeRefId: int("scopeRefId"),
    result: mysqlEnum("result", JUDGMENT_RESULTS).notNull(),
    rationale: text("rationale").notNull(),
    evidenceIds: json("evidenceIds").notNull(),
    recordedByUserId: int("recordedByUserId").notNull(),
    recordedAt: timestamp("recordedAt").notNull(),
    supersedesJudgmentId: int("supersedesJudgmentId"),
    escalationTaskId: int("escalationTaskId"),
  },
  table => [
    index("human_judgments_application_key_idx").on(table.applicationId, table.judgmentKey),
    foreignKey({
      name: "hj_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "hj_policy_version_fk",
      columns: [table.policyVersionId],
      foreignColumns: [criteriaPolicyVersions.id],
    }),
    foreignKey({
      name: "hj_recorded_by_fk",
      columns: [table.recordedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "hj_supersedes_fk",
      columns: [table.supersedesJudgmentId],
      foreignColumns: [table.id],
    }),
    foreignKey({
      name: "hj_escalation_task_fk",
      columns: [table.escalationTaskId],
      foreignColumns: [caseStudyTasks.id],
    }),
  ]
);

// ---------------------------------------------------------------------------------------------
// 0020_appeals_periodic: الاعتراضات وعلامات إيقاف المنحة. لا محو: الفصل والرفع بأعمدتهما مرة واحدة، والمفتاح الفريد
// (openKey وactiveKey) يُفرَّغ عند الإغلاق فيبقى صف واحد مفتوح لكل طلب.
// ---------------------------------------------------------------------------------------------

/** الاعتراض (T27-T29). openKey = '{applicationId}' ما دام مفتوحًا (received أو under_review) ثم NULL (APPEAL_OPEN_STATUSES). */
export const applicationAppeals = mysqlTable(
  "application_appeals",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    /** القرار محل الاعتراض (currentDecisionId وقت T27). */
    decisionId: int("decisionId").notNull(),
    type: mysqlEnum("type", APPEAL_TYPES).notNull(),
    status: mysqlEnum("status", APPEAL_STATUSES).notNull(),
    statement: text("statement").notNull(),
    filedByUserId: int("filedByUserId").notNull(),
    /** 1 إن قدّمه المدخل بالنيابة (بتصرفه الآمن): إشعار المستفيد إلزامي. */
    filedOnBehalf: int("filedOnBehalf").default(0).notNull(),
    filedAt: timestamp("filedAt").notNull(),
    /** مهلة appeal_window التي قُدّم فيها. */
    deadlineId: int("deadlineId"),
    reviewerUserId: int("reviewerUserId"),
    assignedAt: timestamp("assignedAt"),
    /** سبب الفصل الداخلي. سبب المتقدم المعاين في حدث T29 (applicantMessage)، لا هنا. */
    resolution: text("resolution"),
    resolvedByUserId: int("resolvedByUserId"),
    resolvedAt: timestamp("resolvedAt"),
    /** إعادة الفتح التي أنشأها قبول الاعتراض (source = appeal). */
    reopeningId: int("reopeningId"),
    /** القرار البديل بعد إعادة العرض (application_decisions.appealId يشير إلى هذا الصف). */
    replacementDecisionId: int("replacementDecisionId"),
    /** تفويض exception_approval المستعمل في قبول طلب الاستثناء (القاعدة 11). */
    delegationId: int("delegationId"),
    openKey: varchar("openKey", { length: 32 }),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("application_appeals_open_key_uq").on(table.openKey),
    index("application_appeals_application_idx").on(table.applicationId),
    index("application_appeals_status_filed_idx").on(table.status, table.filedAt, table.id),
    index("application_appeals_reviewer_idx").on(table.reviewerUserId),
    foreignKey({
      name: "aap_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "aap_decision_fk",
      columns: [table.decisionId],
      foreignColumns: [applicationDecisions.id],
    }),
    foreignKey({
      name: "aap_filed_by_fk",
      columns: [table.filedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "aap_deadline_fk",
      columns: [table.deadlineId],
      foreignColumns: [applicationDeadlines.id],
    }),
    foreignKey({
      name: "aap_reviewer_fk",
      columns: [table.reviewerUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "aap_resolved_by_fk",
      columns: [table.resolvedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "aap_reopening_fk",
      columns: [table.reopeningId],
      foreignColumns: [applicationDecisionReopenings.id],
    }),
    foreignKey({
      name: "aap_replacement_decision_fk",
      columns: [table.replacementDecisionId],
      foreignColumns: [applicationDecisions.id],
    }),
    foreignKey({
      name: "aap_delegation_fk",
      columns: [table.delegationId],
      foreignColumns: [authorityDelegations.id],
    }),
  ]
);

/**
 * علامة إيقاف المنحة (T30): نقطة امتداد لوحدة الصرف (معطّلة في هذا الإصدار). لا تغيّر الأهلية ولا المحاور. activeKey = '{applicationId}'
 * ما دامت قائمة ثم NULL عند رفعها (بإعادة تحقق مكتملة، T11 ثم T12)، فعلامة واحدة سارية لكل طلب.
 */
export const grantSuspensions = mysqlTable(
  "grant_suspensions",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    decisionId: int("decisionId").notNull(),
    reason: mysqlEnum("reason", GRANT_SUSPENSION_REASONS).notNull(),
    /** NULL = النظام (entitlement_ended). */
    raisedByUserId: int("raisedByUserId"),
    raisedAt: timestamp("raisedAt").notNull(),
    liftedAt: timestamp("liftedAt"),
    liftedByUserId: int("liftedByUserId"),
    note: text("note"),
    activeKey: varchar("activeKey", { length: 32 }),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("grant_suspensions_active_key_uq").on(table.activeKey),
    index("grant_suspensions_application_idx").on(table.applicationId),
    foreignKey({
      name: "gs_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "gs_decision_fk",
      columns: [table.decisionId],
      foreignColumns: [applicationDecisions.id],
    }),
    foreignKey({
      name: "gs_raised_by_fk",
      columns: [table.raisedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "gs_lifted_by_fk",
      columns: [table.liftedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

// ---------------------------------------------------------------------------------------------
// 0021_household_items_caps. لا محو في الجداول
// السبعة (القاعدة 6): التحديث محصور بأعمدة معلنة، والكاتب الوحيد لـ benefit_commitments هو server/workflow/commitments.ts.
// ---------------------------------------------------------------------------------------------

/** الأسرة. للإضافة فقط؛ تُقفل بـ FOR UPDATE في capCheck. */
export const households = mysqlTable(
  "households",
  {
    id: int("id").autoincrement().primaryKey(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    createdByUserId: int("createdByUserId"),
  },
  (table): MySqlTableExtraConfigValue[] => [
    foreignKey({
      name: "hh_created_by_fk",
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** فرد الأسرة. nationalIdHash = HMAC بمفتاح مشتق (deriveSubkey) ولا يغادر الخادم أبدًا. effectiveTo يُكتب مرة واحدة.
 * (householdId, nationalIdHash) فهرس غير فريد: الفرد الذي انتهت عضويته يعود إلى أسرته بصف جديد، ومنع تكرار الساري في household.ts. */
export const householdMembers = mysqlTable(
  "household_members",
  {
    id: int("id").autoincrement().primaryKey(),
    householdId: int("householdId").notNull(),
    nationalIdHash: char("nationalIdHash", { length: 64 }),
    hashKeyVersion: varchar("hashKeyVersion", { length: 16 }).default(HASH_KEY_VERSION).notNull(),
    relation: mysqlEnum("relation", HOUSEHOLD_RELATIONS).notNull(),
    isDependent: int("isDependent").notNull(),
    isChild: int("isChild").notNull(),
    birthDate: date("birthDate", { mode: "date" }),
    healthCondition: mysqlEnum("healthCondition", HEALTH_CONDITIONS).default("unknown").notNull(),
    effectiveFrom: date("effectiveFrom", { mode: "date" }).notNull(),
    effectiveTo: date("effectiveTo", { mode: "date" }),
    recordedByUserId: int("recordedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    index("household_members_household_nid_idx").on(table.householdId, table.nationalIdHash),
    index("household_members_nid_idx").on(table.nationalIdHash),
    foreignKey({
      name: "hm_household_fk",
      columns: [table.householdId],
      foreignColumns: [households.id],
    }),
    foreignKey({
      name: "hm_recorded_by_fk",
      columns: [table.recordedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** لقطة الأسرة لكل تقييم. كاتبها الوحيد server/workflow/insertEvaluation.ts، وللإضافة فقط. */
export const applicationHouseholdSnapshots = mysqlTable(
  "application_household_snapshots",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    householdId: int("householdId").notNull(),
    evaluationId: int("evaluationId"),
    /** HouseholdSnapshotV1 (shared/workflow/household.ts). */
    snapshot: json("snapshot").notNull(),
    membersCount: int("membersCount").notNull(),
    dependentsCount: int("dependentsCount").notNull(),
    childrenCount: int("childrenCount").notNull(),
    /** NULL: لا مكوّن للدعم الحكومي، والدخل يُقرأ من الحقائق. */
    regularMonthlyIncome: decimal("regularMonthlyIncome", { precision: 12, scale: 2 }),
    healthTopMemberId: int("healthTopMemberId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("application_household_snapshots_evaluation_uq").on(table.evaluationId),
    index("application_household_snapshots_app_idx").on(table.applicationId, table.createdAt),
    foreignKey({
      name: "ahs_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "ahs_household_fk",
      columns: [table.householdId],
      foreignColumns: [households.id],
    }),
    foreignKey({
      name: "ahs_evaluation_fk",
      columns: [table.evaluationId],
      foreignColumns: [applicationEvaluations.id],
    }),
    foreignKey({
      name: "ahs_health_top_fk",
      columns: [table.healthTopMemberId],
      foreignColumns: [householdMembers.id],
    }),
  ]
);

/**
 * بنود الطلب. الإزالة بلا محو (removedAt وremovedByUserId وremovedReason مرة واحدة)، وأعمدة القرار يكتبها committee.decideItems
 * وحده (القرار الأخير)، والتاريخ الكامل في أحداث items_decided للإضافة فقط.
 */
export const applicationItems = mysqlTable(
  "application_items",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    itemType: mysqlEnum("itemType", ITEM_TYPES).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    quantity: int("quantity"),
    estimatedAmount: decimal("estimatedAmount", { precision: 12, scale: 2 }),
    quotedAmount: decimal("quotedAmount", { precision: 12, scale: 2 }),
    provenAmount: decimal("provenAmount", { precision: 12, scale: 2 }),
    counterpartyName: varchar("counterpartyName", { length: 180 }),
    debtOriginalAmount: decimal("debtOriginalAmount", { precision: 12, scale: 2 }),
    debtBalance: decimal("debtBalance", { precision: 12, scale: 2 }),
    debtSettlementAmount: decimal("debtSettlementAmount", { precision: 12, scale: 2 }),
    debtStartDate: date("debtStartDate", { mode: "date" }),
    debtLastPaymentDate: date("debtLastPaymentDate", { mode: "date" }),
    insuranceCompensation: decimal("insuranceCompensation", { precision: 12, scale: 2 }),
    decision: mysqlEnum("decision", ITEM_DECISIONS).default("pending").notNull(),
    approvedQuantity: int("approvedQuantity"),
    approvedAmount: decimal("approvedAmount", { precision: 12, scale: 2 }),
    decisionReason: text("decisionReason"),
    decidedInRoundId: int("decidedInRoundId"),
    decidedByUserId: int("decidedByUserId"),
    decidedAt: timestamp("decidedAt"),
    removedAt: timestamp("removedAt"),
    removedByUserId: int("removedByUserId"),
    removedReason: varchar("removedReason", { length: 500 }),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    index("application_items_application_idx").on(table.applicationId),
    foreignKey({
      name: "ai_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "ai_created_by_fk",
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "ai_removed_by_fk",
      columns: [table.removedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "ai_decided_by_fk",
      columns: [table.decidedByUserId],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: "ai_round_fk",
      columns: [table.decidedInRoundId],
      foreignColumns: [deliberationRounds.id],
    }),
  ]
);

/**
 * الالتزام المحتسب على سقف الأسرة: pending_approval في T23، وapproved عند اكتمال T25 (النافذة من تاريخ الاعتماد)، وreleased مرة واحدة.
 * كاتبه الوحيد server/workflow/commitments.ts، وUNIQUE(proposalId) لتساوي الأثر. لا محو.
 */
export const benefitCommitments = mysqlTable(
  "benefit_commitments",
  {
    id: int("id").autoincrement().primaryKey(),
    householdId: int("householdId").notNull(),
    supportTypeId: int("supportTypeId").notNull(),
    needKey: varchar("needKey", { length: 64 }).notNull(),
    applicationId: int("applicationId").notNull(),
    proposalId: int("proposalId"),
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
    status: mysqlEnum("status", COMMITMENT_STATUSES).notNull(),
    source: mysqlEnum("source", COMMITMENT_SOURCES).default("workflow").notNull(),
    countedFrom: timestamp("countedFrom").notNull(),
    countedUntil: timestamp("countedUntil").notNull(),
    releasedAt: timestamp("releasedAt"),
    releaseReason: varchar("releaseReason", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("benefit_commitments_proposal_uq").on(table.proposalId),
    index("benefit_commitments_scope_idx").on(
      table.householdId,
      table.supportTypeId,
      table.needKey,
      table.status,
      table.countedUntil
    ),
    index("benefit_commitments_application_idx").on(table.applicationId),
    foreignKey({
      name: "bc_household_fk",
      columns: [table.householdId],
      foreignColumns: [households.id],
    }),
    foreignKey({
      name: "bc_support_type_fk",
      columns: [table.supportTypeId],
      foreignColumns: [supportTypes.id],
    }),
    foreignKey({
      name: "bc_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "bc_proposal_fk",
      columns: [table.proposalId],
      foreignColumns: [applicationBenefitProposals.id],
    }),
  ]
);

/** بصمة مرجع المطالبة: HMAC بمفتاح مشتق. للإضافة فقط، ويكتبها server/domain/claims.ts وحده. */
export const claimFingerprints = mysqlTable(
  "claim_fingerprints",
  {
    id: int("id").autoincrement().primaryKey(),
    applicationId: int("applicationId").notNull(),
    itemId: int("itemId"),
    kind: mysqlEnum("kind", CLAIM_KINDS).notNull(),
    fingerprintHash: char("fingerprintHash", { length: 64 }).notNull(),
    hashKeyVersion: varchar("hashKeyVersion", { length: 16 }).default(HASH_KEY_VERSION).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("claim_fingerprints_app_hash_uq").on(table.applicationId, table.fingerprintHash),
    index("claim_fingerprints_hash_idx").on(table.fingerprintHash),
    foreignKey({
      name: "cf_application_fk",
      columns: [table.applicationId],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "cf_item_fk",
      columns: [table.itemId],
      foreignColumns: [applicationItems.id],
    }),
    foreignKey({
      name: "cf_created_by_fk",
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

/** ربط مطالبتين بالبصمة نفسها: ربط وتنبيه فقط، applicationIdA < applicationIdB (claims.ts). المراجعة مرة واحدة من flagged. */
export const claimLinks = mysqlTable(
  "claim_links",
  {
    id: int("id").autoincrement().primaryKey(),
    fingerprintHash: char("fingerprintHash", { length: 64 }).notNull(),
    applicationIdA: int("applicationIdA").notNull(),
    applicationIdB: int("applicationIdB").notNull(),
    status: mysqlEnum("status", CLAIM_LINK_STATUSES).default("flagged").notNull(),
    reviewedByUserId: int("reviewedByUserId"),
    reviewedAt: timestamp("reviewedAt"),
    note: text("note"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table): MySqlTableExtraConfigValue[] => [
    uniqueIndex("claim_links_pair_uq").on(
      table.fingerprintHash,
      table.applicationIdA,
      table.applicationIdB
    ),
    index("claim_links_a_idx").on(table.applicationIdA),
    index("claim_links_b_idx").on(table.applicationIdB),
    foreignKey({
      name: "cl_application_a_fk",
      columns: [table.applicationIdA],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "cl_application_b_fk",
      columns: [table.applicationIdB],
      foreignColumns: [supportApplications.id],
    }),
    foreignKey({
      name: "cl_reviewed_by_fk",
      columns: [table.reviewedByUserId],
      foreignColumns: [users.id],
    }),
  ]
);

export type SupportApplication = typeof supportApplications.$inferSelect;
export type ApplicationEvent = typeof applicationEvents.$inferSelect;
export type InsertApplicationEvent = typeof applicationEvents.$inferInsert;
export type ApplicationDeadline = typeof applicationDeadlines.$inferSelect;
export type CompletionRequest = typeof completionRequests.$inferSelect;
export type UserNotification = typeof userNotifications.$inferSelect;
export type InstitutionalDecision = typeof institutionalDecisions.$inferSelect;
export type JobRun = typeof jobRuns.$inferSelect;
export type Committee = typeof committees.$inferSelect;
export type CommitteeMembership = typeof committeeMemberships.$inferSelect;
export type DeliberationPackage = typeof deliberationPackages.$inferSelect;
export type DeliberationRound = typeof deliberationRounds.$inferSelect;
export type DeliberationParticipant = typeof deliberationParticipants.$inferSelect;
export type DeliberationRoundEvent = typeof deliberationRoundEvents.$inferSelect;
export type CommitteeVote = typeof committeeVotes.$inferSelect;
export type AuthorityDelegation = typeof authorityDelegations.$inferSelect;
export type SensitiveAccessLogRow = typeof sensitiveAccessLog.$inferSelect;
export type ApplicationDecisionRow = typeof applicationDecisions.$inferSelect;
export type ApplicationBenefitProposalRow = typeof applicationBenefitProposals.$inferSelect;
export type CriteriaPolicyVersion = typeof criteriaPolicyVersions.$inferSelect;
export type SupportTypeVersionRule = typeof supportTypeVersionRules.$inferSelect;
export type DictionaryMapping = typeof dictionaryMappings.$inferSelect;
export type HumanJudgment = typeof humanJudgments.$inferSelect;
export type ApplicationAppeal = typeof applicationAppeals.$inferSelect;
export type GrantSuspension = typeof grantSuspensions.$inferSelect;
export type Household = typeof households.$inferSelect;
export type HouseholdMember = typeof householdMembers.$inferSelect;
export type ApplicationHouseholdSnapshot = typeof applicationHouseholdSnapshots.$inferSelect;
export type ApplicationItem = typeof applicationItems.$inferSelect;
export type BenefitCommitment = typeof benefitCommitments.$inferSelect;
export type ClaimFingerprint = typeof claimFingerprints.$inferSelect;
export type ClaimLink = typeof claimLinks.$inferSelect;
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type UserRoleRow = typeof userRoles.$inferSelect;
export type InsertUserRole = typeof userRoles.$inferInsert;
export type AuthSession = typeof authSessions.$inferSelect;
export type InsertAuthSession = typeof authSessions.$inferInsert;
export type AuthOtpChallenge = typeof authOtpChallenges.$inferSelect;
export type InsertAuthOtpChallenge = typeof authOtpChallenges.$inferInsert;
