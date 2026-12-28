/**
 * مصفوفة الصلاحيات (صلاحية مستقلة لكل فعل، أقل وصول لازم).
 * 1) كل إجراء في appRouter يعلن meta.access، والمعلن يطابق خريطة العقد المضمنة هنا تمامًا (لا تُشتق من الكود).
 * 2) كل إجراء × كل دور (10 أدوار + الزائر) يُستدعى فعلًا عبر createCaller بقاعدة بيانات وهمية:
 *    يُرفض بـ UNAUTHORIZED/FORBIDDEN من بوابة الصلاحية إن وفقط إن كان الدور لا يحمل الصلاحية.
 *    أي نتيجة أخرى (نجاح، BAD_REQUEST للمدخل، خطأ قاعدة بيانات، رفض نطاق داخل المعالج...) تعني «تجاوز البوابة».
 */
import { UNAUTHED_ERR_MSG } from "@shared/const";
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "@shared/permissions";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const DB_UNAVAILABLE = "قاعدة بيانات اختبار المصفوفة غير متاحة عمدًا";
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), storagePut: vi.fn() }));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDb: mocks.getDb,
}));
vi.mock("./storage", async importOriginal => ({
  ...(await importOriginal<typeof import("./storage")>()),
  storagePut: mocks.storagePut,
}));

import type { TrpcContext } from "./_core/context";
import { FORBIDDEN_PERMISSION_MESSAGE } from "./_core/trpc";
import { appRouter } from "./routers";

type Access = "public" | "authenticated" | { anyOf: Permission[] };
const any = (...anyOf: Permission[]): Access => ({ anyOf });

/** صلاحيات كل دور كما في العقد المعتمد، مضمنة هنا عمدًا حتى لا يمر توسيع صامت في shared/permissions.ts. */
const CONTRACT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  // appeal.file للمتقدم والمدخل بالنيابة (بتصرفه الآمن)، وcommittee.session.manage للرئيس
  // وcommittee.membership.manage وappeal.review لصاحب الاعتماد. appeal.* تقبلها إجراءات appeals.* وحدها (APPEALS_ACCESS).
  applicant: ["application.submit", "application.read.own", "appeal.file"],
  proxy_applicant: ["application.submitOnBehalf", "application.read.submitted", "appeal.file"],
  researcher: [
    "application.read.casework",
    "casework.verify",
    "casework.recommend",
    "benefit.propose",
    "benefit.read",
    "policy.read",
  ],
  committee_member: ["application.read.committee", "committee.vote", "benefit.read", "policy.read"],
  committee_chair: [
    "application.read.committee",
    "committee.vote",
    "committee.session.manage",
    "decision.record",
    "benefit.review",
    "benefit.read",
    "policy.read",
    "analytics.read",
  ],
  approval_authority: [
    "application.read.all",
    "benefit.read",
    "benefit.approve",
    "decision.reopen",
    "committee.membership.manage",
    "appeal.review",
    "policy.read",
    "policy.publish",
    "governance.read",
    "governance.approve",
    "analytics.read",
  ],
  finance: ["application.read.approvedBenefits", "benefit.read"],
  policy_officer: [
    "policy.read",
    "policy.edit",
    "supportType.manage",
    "dictionary.manage",
    "organization.manage",
    "decisionRegister.edit",
    "analytics.read",
  ],
  auditor: [
    "application.read.all",
    "benefit.read",
    "policy.read",
    "governance.read",
    "audit.read",
    "analytics.read",
  ],
  system_admin: ["users.read", "users.manage", "demo.manage"],
};

const READ_APPLICATION_STAFF: Permission[] = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
];

/** خريطة الإجراء → الوصول كما في العقد. كل إجراء جديد يجب أن يُضاف هنا صراحة وإلا فشل الاختبار. */
const CONTRACT_ACCESS: Record<string, Access> = {
  "system.health": "public",
  "organization.profile": "public",
  "organization.updateTerms": any("organization.manage"),
  "auth.me": "public",
  "auth.logout": "public",
  "auth.revokeOtherSessions": "authenticated",
  "auth.requestOtp": "public",
  "auth.verifyOtp": "public",
  "auth.staffLogin": "public",
  "auth.staffVerifyTotp": "public",
  "auth.completePasswordChange": "public",
  "auth.changePassword": "authenticated",
  "auth.demoOptions": "public",
  "auth.demoSignIn": "public",
  "notifications.mine": "authenticated",
  "notifications.markRead": "authenticated",

  "applications.mine": any("application.read.own"),
  "applications.submit": any("application.submit"),
  "applications.submitOnBehalf": any("application.submitOnBehalf"),
  "applications.submittedByMe": any("application.read.submitted"),
  "applications.priorAnswers": any("application.submit", "application.submitOnBehalf"),
  "applications.uploadDocument": any(
    "application.read.own",
    "application.read.submitted",
    "casework.verify"
  ),
  "applications.reviewQueue": any(...READ_APPLICATION_STAFF),
  "applications.details": any(
    "application.read.own",
    "application.read.submitted",
    ...READ_APPLICATION_STAFF
  ),
  "applications.verify": any("casework.verify"),
  "applications.decide": any("decision.record"),
  "applications.reopenDecision": any("decision.reopen"),

  "casework.overview": any(...READ_APPLICATION_STAFF),
  "casework.recordFact": any("casework.verify"),
  // إقرارات المتقدم المقترحة حقائق. القراءة لنطاقي الباحث، والتبنّي للباحث وحده.
  "casework.declarationProposals": any("application.read.casework", "application.read.all"),
  "casework.adoptDeclarations": any("casework.verify"),
  "casework.createEvidence": any("casework.verify"),
  "casework.reviewEvidence": any("casework.verify"),
  "casework.reviewDocument": any("casework.verify"),
  "casework.createTask": any("casework.recommend"),
  "casework.updateTask": any("casework.recommend"),
  "casework.applyPolicyFacts": any("casework.recommend"),

  "benefits.getForApplication": any("benefit.read"),
  "benefits.upsertRule": any("policy.edit"),
  "benefits.propose": any("benefit.propose"),
  "benefits.reviewProposal": any("benefit.review"),
  "benefits.recordApproval": any("benefit.approve"),
  "benefits.approvedList": any("application.read.approvedBenefits"),

  "criteria.list": "public",
  "criteria.publishedForType": "public",
  "criteria.preview": "public",
  "criteria.listVersions": any("policy.read"),
  "criteria.getVersion": any("policy.read"),
  "criteria.compareVersions": any("policy.read"),
  "criteria.createDraft": any("policy.edit"),
  "criteria.updateDraft": any("policy.edit"),
  "criteria.createDraftFromVersion": any("policy.edit"),
  "criteria.createFromTemplate": any("policy.edit"),
  "criteria.updateDraftTable": any("policy.edit"),
  "criteria.publish": any("policy.publish"),

  "supportTypes.list": "public",
  "supportTypes.create": any("supportType.manage"),
  "supportTypes.archive": any("supportType.manage"),

  "policyCatalog.listFields": "public",
  "policyCatalog.createField": any("dictionary.manage"),
  "policyCatalog.listFieldCards": any("policy.read", "dictionary.manage"),
  "policyCatalog.fieldUsage": any("policy.read"),
  "policyCatalog.updateField": any("dictionary.manage"),
  "policyCatalog.bootstrapStarterFields": any("dictionary.manage"),

  "audit.list": any("audit.read"),
  "analytics.overview": any("analytics.read"),

  "users.list": any("users.read"),
  "users.createStaff": any("users.manage"),
  "users.setRoles": any("users.manage"),
  "users.setDisabled": any("users.manage"),
  "users.resetCredentials": any("users.manage"),
  "users.demoSecondStatus": any("demo.manage"),
  "users.createSecondDemoAdmin": any("demo.manage"),
  "users.demoCaseWorkerStatus": any("demo.manage"),
  "users.createDemoCaseWorker": any("demo.manage"),
};

const READ_APPLICATION_ANY: Permission[] = [
  "application.read.own",
  "application.read.submitted",
  ...READ_APPLICATION_STAFF,
];
const PARTY_SUBMIT: Permission[] = ["application.submit", "application.submitOnBehalf"];
const PARTY_READ: Permission[] = ["application.read.own", "application.read.submitted"];

/**
 * الإجراءات الأساسية لسير العمل: تُفحص هنا كغيرها: الوصول المعلن، والمصفوفة كاملة لكل دور. أي تغيير في الوصول يستلزم تعديل هذه الخريطة عمدًا.
 */
const WORKFLOW_ACCESS: Record<string, { access: Access }> = {
  "applications.saveDraft": { access: any(...PARTY_SUBMIT) },
  "applications.submitDraft": { access: any(...PARTY_SUBMIT) },
  "applications.withdraw": { access: any(...PARTY_SUBMIT) },
  "applications.requestCompletion": { access: any("casework.verify") },
  "applications.stageCompletionUpload": { access: any(...PARTY_READ) },
  "applications.provideCompletion": { access: any(...PARTY_READ) },
  "applications.extendCompletion": { access: any("casework.verify") },
  "applications.resumeClosed": { access: any("casework.verify") },
  "applications.requestResume": { access: any(...PARTY_READ) },
  "casework.recordVerificationAttempt": { access: any("casework.verify") },
  "workflow.available": { access: any(...READ_APPLICATION_ANY) },
  "workflow.timeline": { access: any(...READ_APPLICATION_ANY) },
  "workflow.deadlines": { access: any(...READ_APPLICATION_ANY) },
  "workflow.queue": { access: any(...READ_APPLICATION_STAFF) },
  "notifications.page": { access: "authenticated" },
  "notifications.ack": { access: "authenticated" },
  "notifications.unreadCount": { access: "authenticated" },
  "notifications.markAllRead": { access: "authenticated" },
  "decisionRegister.list": { access: any("policy.read", "governance.read") },
  "decisionRegister.get": { access: any("policy.read", "governance.read") },
  "decisionRegister.history": { access: any("policy.read", "governance.read") },
  "decisionRegister.upsert": { access: any("decisionRegister.edit") },
  "decisionRegister.setBlocking": { access: any("governance.approve") },
  "decisionRegister.resolve": { access: any("governance.approve") },
  "audit.jobRuns": { access: any("audit.read") },
};
/** إجراءات القراءة (query)؛ وكل ما عداها كاتب (mutation). */
const WORKFLOW_READ_ONLY = new Set([
  "workflow.available",
  "workflow.timeline",
  "workflow.deadlines",
  "workflow.queue",
  "notifications.page",
  "notifications.unreadCount",
  "decisionRegister.list",
  "decisionRegister.get",
  "decisionRegister.history",
  "audit.jobRuns",
]);
for (const [name, entry] of Object.entries(WORKFLOW_ACCESS)) {
  if (CONTRACT_ACCESS[name]) throw new Error(`إجراء مكرر في العقد: ${name}`);
  CONTRACT_ACCESS[name] = entry.access;
}

/**
 * خريطة إجراءات اللجنة والمنفعة والحوكمة والنشر: كل إجراء في العقد منفذ، ويُفحص كغيره (الوصول المعلن ونوع الإجراء والمصفوفة كاملة لكل دور)، وغيابه فشل صريح.
 * إضافة إجراء خارج هذه القائمة، أو بوصول أو نوع مختلف، تُفشل الاختبار؛ وأي تغيير في العقد يستلزم تعديل هذه الخريطة عمدًا.
 * الإجراءات المعدّلة دون تغيير وصولها (applications.decide وreopenDecision، وbenefits.propose وreviewProposal وrecordApproval وgetForApplication
 * وapprovedList، وcriteria.publish) باقية في CONTRACT_ACCESS أعلاه كما هي.
 */
const COMMITTEE_SESSION: Permission[] = ["committee.session.manage"];
const COMMITTEE_READ: Permission[] = ["committee.vote", "committee.session.manage"];
const COMMITTEE_ACCESS: Record<string, { access: Access; type: "query" | "mutation" }> = {
  // موجّه اللجنة (server/routers/committee.ts) وسجل الوصول الحساس.
  "committee.myRounds": { access: any(...COMMITTEE_READ), type: "query" },
  "committee.package": { access: any(...COMMITTEE_READ), type: "query" },
  // طابور «قيد الإعداد» لفتح التصويت: الطلبات في in_preparation بحزمة غير منسوخة، لمدير الجلسة وحده.
  "committee.preparationQueue": { access: any(...COMMITTEE_SESSION), type: "query" },
  "committee.tallyPreview": { access: any(...COMMITTEE_SESSION), type: "mutation" },
  "committee.openRound": { access: any(...COMMITTEE_SESSION), type: "mutation" },
  "committee.recordAttendance": {
    access: any("committee.session.manage", "committee.vote"),
    type: "mutation",
  },
  "committee.disclose": { access: any("committee.vote"), type: "mutation" },
  "committee.castVote": { access: any("committee.vote"), type: "mutation" },
  "committee.castTiebreak": { access: any(...COMMITTEE_SESSION), type: "mutation" },
  "committee.closeRound": { access: any(...COMMITTEE_SESSION), type: "mutation" },
  "committee.returnToResearch": { access: any(...COMMITTEE_SESSION), type: "mutation" },
  "committee.memberships.list": {
    access: any("committee.membership.manage", "governance.read"),
    type: "query",
  },
  "committee.memberships.candidates": { access: any("committee.membership.manage"), type: "query" },
  "committee.memberships.grant": { access: any("committee.membership.manage"), type: "mutation" },
  "committee.memberships.end": { access: any("committee.membership.manage"), type: "mutation" },
  "audit.accessLog": { access: any("audit.read"), type: "query" },
  // الإحالة (T13) في casework.ts.
  "casework.referToCommittee": { access: any("casework.recommend"), type: "mutation" },
  // سياق القرار للرئيس: فئة الجولة والأزرار المسموحة بلا قيم الأصوات.
  "applications.decisionContext": { access: any("decision.record"), type: "query" },
  // سلسلة المنفعة (T26) وحالة وحدة الصرف (benefits.gateStatus)، وسجل التفويضات في governance.ts.
  "benefits.returnProposal": { access: any("benefit.approve"), type: "mutation" },
  "benefits.rejectProposal": { access: any("benefit.approve"), type: "mutation" },
  "benefits.gateStatus": {
    access: any("application.read.approvedBenefits", "benefit.read"),
    type: "query",
  },
  "governance.delegations.list": { access: any("governance.read"), type: "query" },
  "governance.delegations.candidates": { access: any("governance.approve"), type: "query" },
  "governance.delegations.grant": { access: any("governance.approve"), type: "mutation" },
  "governance.delegations.revoke": { access: any("governance.approve"), type: "mutation" },
  // النشر والسريان ووقف القبول وقاعدة اختيار النسخة في criteria.ts.
  "criteria.validateDraft": { access: any("policy.read"), type: "query" },
  "criteria.simulate": { access: any("policy.read"), type: "query" },
  "criteria.suspendIntake": { access: any("policy.publish"), type: "mutation" },
  "criteria.resumeIntake": { access: any("policy.publish"), type: "mutation" },
  "criteria.versionRules": { access: any("policy.read"), type: "query" },
  "criteria.setVersionRule": { access: any("policy.publish"), type: "mutation" },
};
for (const [name, entry] of Object.entries(COMMITTEE_ACCESS)) {
  if (CONTRACT_ACCESS[name]) throw new Error(`إجراء مكرر في العقد: ${name}`);
  CONTRACT_ACCESS[name] = entry.access;
}

/**
 * خريطة إجراءات الاعتراض وإعادة التقديم والأحكام البشرية وجدول الربط (14 إجراءً): كلها منفذة، وتُفحص كغيرها (الوصول المعلن ونوع الإجراء والمصفوفة كاملة لكل دور)، وغياب أيٍّ منها فشل صريح.
 * الإجراءات المعدّلة دون تغيير وصولها (casework.overview وcasework.updateTask وcasework.createTask وapplications.details، وcriteria.publish بخطاف نسخة الربط المرجعية) باقية في CONTRACT_ACCESS كما هي.
 */
const APPEAL_FILE: Permission[] = ["appeal.file"];
const APPEAL_REVIEW: Permission[] = ["appeal.review"];
const APPEALS_ACCESS: Record<string, { access: Access; type: "query" | "mutation" }> = {
  // موجّه الاعتراض (server/routers/appeals.ts) وT27-T29.
  "appeals.file": { access: any(...APPEAL_FILE), type: "mutation" },
  "appeals.mine": { access: any(...APPEAL_FILE), type: "query" },
  "appeals.queue": { access: any(...APPEAL_REVIEW), type: "query" },
  // صفحة الاعتراض («القرار الأول وأسبابه وحزمته، ثم النتيجة»): يقرؤها المراجع وحده.
  "appeals.detail": { access: any(...APPEAL_REVIEW), type: "query" },
  "appeals.startReview": { access: any(...APPEAL_REVIEW), type: "mutation" },
  "appeals.resolve": { access: any(...APPEAL_REVIEW), type: "mutation" },
  // إعادة التقديم بعد الرفض بدليل جديد وعلامات الإيقاف (T30)، في applications.ts.
  "applications.resubmit": { access: any(...PARTY_SUBMIT), type: "mutation" },
  "applications.resubmissionContext": { access: any(...PARTY_READ), type: "query" },
  "applications.grantSuspensions": {
    access: any(
      "application.read.casework",
      "application.read.all",
      "application.read.approvedBenefits"
    ),
    type: "query",
  },
  // الأحكام البشرية والتصعيد (casework)، في casework.ts. التصعيد لمسؤول السياسة بلا بيانات المتقدم.
  "casework.recordJudgment": { access: any("casework.recommend"), type: "mutation" },
  "casework.escalateJudgment": { access: any("casework.recommend"), type: "mutation" },
  "casework.escalations": { access: any("policy.edit"), type: "query" },
  "casework.answerEscalation": { access: any("policy.edit"), type: "mutation" },
  // النسخة المرجعية لجدول الربط (dictionary_mappings) للعرض والتدقيق، في criteria.ts.
  "criteria.dictionaryMappings": { access: any("policy.read"), type: "query" },
};
for (const [name, entry] of Object.entries(APPEALS_ACCESS)) {
  if (CONTRACT_ACCESS[name]) throw new Error(`إجراء مكرر في العقد: ${name}`);
  CONTRACT_ACCESS[name] = entry.access;
}

/**
 * خريطة إجراءات الأسرة والبنود والمطالبات وسلسلة التتبع (13 إجراءً): الوصول والنوع ثابتان، وتغييرهما عمدي.
 * كل الإجراءات منفذة، وتُفحص كغيرها (الوصول المعلن ونوع الإجراء والمصفوفة كاملة لكل دور)، وغياب أيٍّ منها فشل صريح. لا صلاحية جديدة.
 */
const CASEWORK_READ: Permission[] = ["application.read.casework", "application.read.all"];
const HOUSEHOLD_ITEMS_ACCESS: Record<string, { access: Access; type: "query" | "mutation" }> = {
  // الأسرة والبنود والمطالبات في casework.ts.
  "casework.household": { access: any(...CASEWORK_READ), type: "query" },
  "casework.linkHousehold": { access: any("casework.verify"), type: "mutation" },
  "casework.upsertHouseholdMember": { access: any("casework.verify"), type: "mutation" },
  "casework.endHouseholdMember": { access: any("casework.verify"), type: "mutation" },
  "casework.items": { access: any(...CASEWORK_READ), type: "query" },
  "casework.upsertItem": { access: any("casework.verify"), type: "mutation" },
  "casework.removeItem": { access: any("casework.verify"), type: "mutation" },
  "casework.claims": { access: any(...CASEWORK_READ), type: "query" },
  "casework.registerClaim": { access: any("casework.verify"), type: "mutation" },
  "casework.reviewClaim": { access: any("casework.verify"), type: "mutation" },
  // قرار البنود في جولة القرار الساري.
  "committee.decideItems": { access: any("committee.session.manage"), type: "mutation" },
  // حالة الأتمتة لكل منتج بلا بيانات طلب.
  "criteria.automationStatus": { access: any("policy.read"), type: "query" },
  // سلسلة التتبع للمدقق وحده.
  "audit.traceChain": { access: any("audit.read"), type: "query" },
};
for (const [name, entry] of Object.entries(HOUSEHOLD_ITEMS_ACCESS)) {
  if (CONTRACT_ACCESS[name]) throw new Error(`إجراء مكرر في العقد: ${name}`);
  CONTRACT_ACCESS[name] = entry.access;
}

type ProcedureDef = {
  _def: { type: "query" | "mutation" | "subscription"; meta?: { access?: unknown } };
};
const procedures = (appRouter as unknown as { _def: { procedures: Record<string, ProcedureDef> } })
  ._def.procedures;
const procedureNames = Object.keys(procedures).sort();
/** العقد المتوقع: كل ما في CONTRACT_ACCESS. كل إجراء في العقد منفذ، فغياب أي إجراء منه فرق صريح. */
const expectedProcedureNames = Object.keys(CONTRACT_ACCESS).sort();

const normalise = (access: unknown) =>
  access && typeof access === "object" && Array.isArray((access as { anyOf?: unknown }).anyOf)
    ? { anyOf: [...(access as { anyOf: string[] }).anyOf].sort() }
    : access;

/** هل يتجاوز هذا الدور (أو الزائر null) بوابة الوصول المعلنة في العقد؟ */
function contractAllows(access: Access, role: Role | null): boolean {
  if (access === "public") return true;
  if (role === null) return false;
  if (access === "authenticated") return true;
  return access.anyOf.some(permission => CONTRACT_ROLE_PERMISSIONS[role].includes(permission));
}

function contextFor(role: Role | null): TrpcContext {
  return {
    user: role
      ? {
          id: 4242,
          openId: `matrix-${role}`,
          name: `اختبار ${role}`,
          email: null,
          loginMethod: "test",
          role: role === "applicant" ? "applicant" : "staff",
          roles: [role],
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        }
      : null,
    req: {
      protocol: "https",
      headers: {},
      ip: "203.0.113.9",
      socket: { remoteAddress: "203.0.113.9" },
      cookies: {},
    } as unknown as TrpcContext["req"],
    res: { clearCookie: () => undefined, cookie: () => undefined } as unknown as TrpcContext["res"],
  };
}

/** يستدعي الإجراء بمساره عبر الموجّه الحقيقي. المدخل فارغ عمدًا: البوابة تسبق تحقق المدخل، فلا يصل المعالج غالبًا إلى القاعدة. */
async function invoke(
  path: string,
  role: Role | null
): Promise<{ code?: string; message?: string } | null> {
  // المسار بأي عمق (committee.memberships.grant وgovernance.delegations.list).
  const procedure = path
    .split(".")
    .reduce<unknown>(
      (node, segment) => (node as Record<string, unknown>)[segment],
      appRouter.createCaller(contextFor(role))
    ) as (input?: unknown) => Promise<unknown>;
  return procedure(undefined).then(
    () => null,
    (failure: unknown) => failure as { code?: string; message?: string }
  );
}

const isGateRejection = (error: { code?: string; message?: string } | null) =>
  Boolean(error) &&
  ((error!.code === "UNAUTHORIZED" && error!.message === UNAUTHED_ERR_MSG) ||
    (error!.code === "FORBIDDEN" && error!.message === FORBIDDEN_PERMISSION_MESSAGE));

beforeEach(() => {
  mocks.getDb.mockReset();
  mocks.getDb.mockRejectedValue(new Error(DB_UNAVAILABLE));
  mocks.storagePut.mockReset();
  mocks.storagePut.mockRejectedValue(new Error(DB_UNAVAILABLE));
});
afterAll(() => vi.restoreAllMocks());

describe("مصفوفة الصلاحيات: الإجراءات تعلن وصولها كما في العقد", () => {
  it("مصفوفة الأدوار في shared/permissions.ts تطابق العقد تمامًا، وكل دور معروف", () => {
    expect([...ROLES].sort()).toEqual(Object.keys(CONTRACT_ROLE_PERMISSIONS).sort());
    for (const role of ROLES)
      expect([...ROLE_PERMISSIONS[role]].sort(), role).toEqual(
        [...CONTRACT_ROLE_PERMISSIONS[role]].sort()
      );
    for (const permissions of Object.values(CONTRACT_ROLE_PERMISSIONS))
      for (const permission of permissions) expect(PERMISSIONS).toContain(permission);
  });

  it("كل إجراء في appRouter يعلن meta.access صالحًا", () => {
    const missing = procedureNames.filter(name => {
      const access = procedures[name]._def.meta?.access;
      if (access === "public" || access === "authenticated") return false;
      const anyOf = (access as { anyOf?: unknown } | undefined)?.anyOf;
      return !(
        Array.isArray(anyOf) &&
        anyOf.length > 0 &&
        anyOf.every(permission => (PERMISSIONS as readonly string[]).includes(permission))
      );
    });
    expect(missing).toEqual([]);
  });

  it("قائمة الإجراءات مطابقة للعقد: لا إجراء غير مصنف ولا إجراء مفقود (setRole القديم محذوف)", () => {
    expect(procedureNames).toEqual(expectedProcedureNames);
    expect(procedureNames).not.toContain("users.setRole");
  });

  it.each(expectedProcedureNames)("%s يعلن الوصول المطابق للعقد", name => {
    expect(procedures[name], `الإجراء ${name} غير موجود في appRouter`).toBeDefined();
    expect(normalise(procedures[name]._def.meta?.access)).toEqual(normalise(CONTRACT_ACCESS[name]));
  });

  it("privacy-and-retention: لا يصل مدير النظام إلى أي إجراء يقرأ أو يغير بيانات طلب أو منفعة أو سياسة", () => {
    const reachable = Object.entries(CONTRACT_ACCESS)
      .filter(([, access]) => typeof access === "object" && contractAllows(access, "system_admin"))
      .map(([name]) => name)
      .sort();
    expect(reachable).toEqual([
      "users.createDemoCaseWorker",
      "users.createSecondDemoAdmin",
      "users.createStaff",
      "users.demoCaseWorkerStatus",
      "users.demoSecondStatus",
      "users.list",
      "users.resetCredentials",
      "users.setDisabled",
      "users.setRoles",
    ]);
  });

  it("المدقق والمالية للقراءة فقط: لا يصل أي منهما إلى إجراء تعديل محمي بصلاحية", () => {
    for (const role of ["auditor", "finance"] as const) {
      const mutations = Object.entries(CONTRACT_ACCESS)
        .filter(
          ([name, access]) =>
            typeof access === "object" &&
            procedures[name]?._def.type === "mutation" &&
            contractAllows(access, role)
        )
        .map(([name]) => name);
      expect(mutations, role).toEqual([]);
    }
  });
});

describe("إجراءات منفذة بوصولها المعلن", () => {
  it.each(Object.keys(WORKFLOW_ACCESS).sort())("%s منفذ في appRouter بوصوله ونوعه", name => {
    expect(procedures[name], `${name} غير موجود في appRouter`).toBeDefined();
    expect(normalise(procedures[name]._def.meta?.access)).toEqual(
      normalise(WORKFLOW_ACCESS[name].access)
    );
    const readOnly = WORKFLOW_READ_ONLY.has(name);
    expect(procedures[name]._def.type, name).toBe(readOnly ? "query" : "mutation");
  });
  it("لا يصل مدير النظام إلى أي إجراء جديد يقرأ أو يغيّر بيانات طلب أو سياسة (privacy-and-retention)", () => {
    const reachable = Object.entries(WORKFLOW_ACCESS)
      .filter(
        ([, entry]) =>
          typeof entry.access === "object" && contractAllows(entry.access, "system_admin")
      )
      .map(([name]) => name);
    expect(reachable).toEqual([]);
  });
  it("المدقق والمالية لا يصلان إلى إجراء كاتب جديد (الكاتب = كل ما ليس قراءة في العقد)", () => {
    for (const role of ["auditor", "finance"] as const) {
      const writers = Object.entries(WORKFLOW_ACCESS)
        .filter(
          ([name, entry]) =>
            !WORKFLOW_READ_ONLY.has(name) &&
            typeof entry.access === "object" &&
            contractAllows(entry.access, role)
        )
        .map(([name]) => name);
      expect(writers, role).toEqual([]);
    }
  });
  it("مسؤول السياسة يحرر بنود السجل ولا يحسمها، وصاحب الاعتماد يحسم ولا يحرر", () => {
    expect(
      contractAllows(WORKFLOW_ACCESS["decisionRegister.upsert"].access, "policy_officer")
    ).toBe(true);
    expect(
      contractAllows(WORKFLOW_ACCESS["decisionRegister.resolve"].access, "policy_officer")
    ).toBe(false);
    expect(
      contractAllows(WORKFLOW_ACCESS["decisionRegister.resolve"].access, "approval_authority")
    ).toBe(true);
    expect(
      contractAllows(WORKFLOW_ACCESS["decisionRegister.upsert"].access, "approval_authority")
    ).toBe(false);
  });
});

describe("عقد الإجراءات منفذ كله", () => {
  it("كل إجراءات العقد منفذة في appRouter", () => {
    expect(
      Object.keys(COMMITTEE_ACCESS)
        .filter(name => !procedures[name])
        .sort()
    ).toEqual([]);
    expect(Object.keys(COMMITTEE_ACCESS)).toHaveLength(31);
  });
  for (const name of Object.keys(COMMITTEE_ACCESS).sort()) {
    const entry = COMMITTEE_ACCESS[name];
    it(`${name} منفذ بوصوله ونوعه`, () => {
      expect(procedures[name], `${name} غير موجود في appRouter`).toBeDefined();
      expect(normalise(procedures[name]._def.meta?.access)).toEqual(normalise(entry.access));
      expect(procedures[name]._def.type, name).toBe(entry.type);
    });
  }
  it("لا يصل مدير النظام إلى أي إجراء من إجراءات اللجنة والمنفعة والحوكمة (privacy-and-retention)، ولا المدقق والمالية إلى كاتب فيها", () => {
    const reachable = Object.entries(COMMITTEE_ACCESS)
      .filter(
        ([, entry]) =>
          typeof entry.access === "object" && contractAllows(entry.access, "system_admin")
      )
      .map(([name]) => name);
    expect(reachable).toEqual([]);
    for (const role of ["auditor", "finance"] as const) {
      const writers = Object.entries(COMMITTEE_ACCESS)
        .filter(
          ([, entry]) =>
            entry.type === "mutation" &&
            typeof entry.access === "object" &&
            contractAllows(entry.access, role)
        )
        .map(([name]) => name);
      expect(writers, role).toEqual([]);
    }
  });
  it("فصل الواجبات بالصلاحية: العضو يصوّت ولا يدير الجولة، والرئيس يديرها ولا يمنح العضوية، وصاحب الاعتماد يمنحها ولا يصوّت", () => {
    expect(contractAllows(COMMITTEE_ACCESS["committee.castVote"].access, "committee_member")).toBe(
      true
    );
    expect(contractAllows(COMMITTEE_ACCESS["committee.openRound"].access, "committee_member")).toBe(
      false
    );
    expect(contractAllows(COMMITTEE_ACCESS["committee.closeRound"].access, "committee_chair")).toBe(
      true
    );
    expect(
      contractAllows(COMMITTEE_ACCESS["committee.memberships.grant"].access, "committee_chair")
    ).toBe(false);
    expect(
      contractAllows(COMMITTEE_ACCESS["committee.memberships.grant"].access, "approval_authority")
    ).toBe(true);
    expect(
      contractAllows(COMMITTEE_ACCESS["committee.castVote"].access, "approval_authority")
    ).toBe(false);
    expect(
      contractAllows(COMMITTEE_ACCESS["committee.memberships.grant"].access, "system_admin")
    ).toBe(false);
    // appeal.* محجوزة: لا إجراء في هذه المجموعة يقبلها.
    for (const entry of Object.values(COMMITTEE_ACCESS))
      if (typeof entry.access === "object")
        expect(entry.access.anyOf.some(permission => permission.startsWith("appeal."))).toBe(false);
  });
});

describe("عقد إجراءات الاعتراض وإعادة التقديم والأحكام البشرية", () => {
  it("العقد: 14 إجراءً", () => {
    expect(Object.keys(APPEALS_ACCESS)).toHaveLength(14);
  });
  it("الإجراءات الأربعة عشر كلها منفذة في appRouter، ومنها criteria.dictionaryMappings، ولا it.todo", () => {
    expect(Object.keys(APPEALS_ACCESS).filter(name => !procedures[name])).toEqual([]);
    expect(procedures["criteria.dictionaryMappings"]?._def.type).toBe("query");
    expect(normalise(procedures["criteria.dictionaryMappings"]?._def.meta?.access)).toEqual(
      normalise(any("policy.read"))
    );
  });
  for (const name of Object.keys(APPEALS_ACCESS).sort()) {
    const entry = APPEALS_ACCESS[name];
    if (!procedures[name]) {
      // لا it.todo: غياب أي إجراء من العقد فشل صريح.
      it(`${name}: إجراء من العقد مفقود من appRouter`, () => {
        throw new Error(`الإجراء ${name} في العقد وغير موجود في appRouter`);
      });
      continue;
    }
    it(`${name} منفذ بوصوله ونوعه`, () => {
      expect(normalise(procedures[name]._def.meta?.access)).toEqual(normalise(entry.access));
      expect(procedures[name]._def.type, name).toBe(entry.type);
    });
  }
  it("لا يصل مدير النظام إلى أي إجراء من إجراءات الاعتراض والأحكام (privacy-and-retention)، ولا المدقق والمالية إلى كاتب فيها", () => {
    const reachable = Object.entries(APPEALS_ACCESS)
      .filter(
        ([, entry]) =>
          typeof entry.access === "object" && contractAllows(entry.access, "system_admin")
      )
      .map(([name]) => name);
    expect(reachable).toEqual([]);
    for (const role of ["auditor", "finance"] as const) {
      const writers = Object.entries(APPEALS_ACCESS)
        .filter(
          ([, entry]) =>
            entry.type === "mutation" &&
            typeof entry.access === "object" &&
            contractAllows(entry.access, role)
        )
        .map(([name]) => name);
      expect(writers, role).toEqual([]);
    }
  });
  it("فصل الواجبات بالصلاحية: الطرف يعترض ولا يراجع، وصاحب الاعتماد يراجع ولا يعترض، والباحث يحكم ولا يجيب التصعيد، ومسؤول السياسة يجيبه ولا يحكم", () => {
    const allowedRoles = (name: string) =>
      ROLES.filter(role => contractAllows(APPEALS_ACCESS[name].access, role)).sort();
    expect(allowedRoles("appeals.file")).toEqual(["applicant", "proxy_applicant"]);
    expect(allowedRoles("appeals.resolve")).toEqual(["approval_authority"]);
    expect(allowedRoles("appeals.startReview")).toEqual(["approval_authority"]);
    expect(allowedRoles("casework.recordJudgment")).toEqual(["researcher"]);
    expect(allowedRoles("casework.answerEscalation")).toEqual(["policy_officer"]);
    expect(allowedRoles("casework.escalations")).toEqual(["policy_officer"]);
    expect(allowedRoles("applications.resubmit")).toEqual(["applicant", "proxy_applicant"]);
    // اللجنة لا تقرأ علامات الإيقاف ولا تسجل حكمًا (نطاقها الحزمة المجمّدة وحدها).
    expect(allowedRoles("applications.grantSuspensions")).not.toContain("committee_member");
    expect(allowedRoles("applications.grantSuspensions")).not.toContain("committee_chair");
    // appeal.* لا يقبلها إلا موجّه الاعتراض.
    for (const [name, access] of Object.entries(CONTRACT_ACCESS))
      if (
        typeof access === "object" &&
        access.anyOf.some(permission => permission.startsWith("appeal."))
      )
        expect(name.startsWith("appeals."), name).toBe(true);
  });
});

describe("عقد إجراءات الأسرة والبنود والمطالبات", () => {
  it("العقد: 13 إجراءً، ولا صلاحية جديدة", () => {
    expect(Object.keys(HOUSEHOLD_ITEMS_ACCESS)).toHaveLength(13);
    for (const [name, entry] of Object.entries(HOUSEHOLD_ITEMS_ACCESS)) {
      if (typeof entry.access === "object")
        for (const permission of entry.access.anyOf)
          expect(PERMISSIONS, `${name}: ${permission}`).toContain(permission);
    }
  });
  it("الإجراءات الثلاثة عشر كلها منفذة في appRouter بوصولها ونوعها، ولا it.todo", () => {
    expect(Object.keys(HOUSEHOLD_ITEMS_ACCESS).filter(name => !procedures[name])).toEqual([]);
    const actual = Object.fromEntries(
      Object.keys(HOUSEHOLD_ITEMS_ACCESS)
        .sort()
        .map(name => [
          name,
          {
            access: normalise(procedures[name]?._def.meta?.access),
            type: procedures[name]?._def.type,
          },
        ])
    );
    const expected = Object.fromEntries(
      Object.keys(HOUSEHOLD_ITEMS_ACCESS)
        .sort()
        .map(name => [
          name,
          {
            access: normalise(HOUSEHOLD_ITEMS_ACCESS[name].access),
            type: HOUSEHOLD_ITEMS_ACCESS[name].type,
          },
        ])
    );
    expect(actual).toEqual(expected);
  });
  for (const name of Object.keys(HOUSEHOLD_ITEMS_ACCESS).sort()) {
    const entry = HOUSEHOLD_ITEMS_ACCESS[name];
    if (!procedures[name]) {
      // لا it.todo: غياب أي إجراء من العقد فشل صريح.
      it(`${name}: إجراء من العقد مفقود من appRouter`, () => {
        throw new Error(`الإجراء ${name} في العقد وغير موجود في appRouter`);
      });
      continue;
    }
    it(`${name} منفذ بوصوله ونوعه`, () => {
      expect(normalise(procedures[name]._def.meta?.access)).toEqual(normalise(entry.access));
      expect(procedures[name]._def.type, name).toBe(entry.type);
    });
  }
  it("فصل الأدوار بالصلاحية (privacy-and-retention): مدير النظام لا يصل إلى شيء منها، والمدقق والمالية لا يكتبان، واللجنة لا تقرأ الأسرة ولا المطالبات، والتتبع للمدقق وحده", () => {
    const allowedRoles = (name: string) =>
      ROLES.filter(role => contractAllows(HOUSEHOLD_ITEMS_ACCESS[name].access, role)).sort();
    expect(
      Object.keys(HOUSEHOLD_ITEMS_ACCESS).filter(name =>
        contractAllows(HOUSEHOLD_ITEMS_ACCESS[name].access, "system_admin")
      )
    ).toEqual([]);
    for (const role of ["auditor", "finance"] as const)
      expect(
        Object.entries(HOUSEHOLD_ITEMS_ACCESS)
          .filter(([, entry]) => entry.type === "mutation" && contractAllows(entry.access, role))
          .map(([name]) => name),
        role
      ).toEqual([]);
    for (const name of ["casework.household", "casework.claims", "casework.items"]) {
      expect(allowedRoles(name), name).not.toContain("committee_member");
      expect(allowedRoles(name), name).not.toContain("committee_chair");
      expect(allowedRoles(name), name).not.toContain("applicant");
    }
    expect(allowedRoles("audit.traceChain")).toEqual(["auditor"]);
    expect(allowedRoles("committee.decideItems")).toEqual(["committee_chair"]);
  });
});

const SUBJECTS: Array<Role | null> = [null, ...ROLES];
const label = (role: Role | null) => role ?? "anonymous";
const matrix = procedureNames.flatMap(name =>
  SUBJECTS.map(role => ({
    name,
    role,
    who: label(role),
    allowed: contractAllows(CONTRACT_ACCESS[name] ?? { anyOf: [] }, role),
  }))
);

describe(`مصفوفة الصلاحيات: كل إجراء × كل دور عبر الموجّه الحقيقي (${procedureNames.length} إجراء × ${SUBJECTS.length})`, () => {
  it.each(matrix)("$name × $who (مسموح: $allowed)", async ({ name, role, allowed }) => {
    const error = await invoke(name, role);
    if (allowed) {
      // تجاوز البوابة: أي نتيجة إلا رفض الصلاحية أو طلب الدخول.
      expect(
        isGateRejection(error),
        `${name} رفض ${label(role)} رغم أن العقد يمنحه الوصول: ${error?.code} ${error?.message}`
      ).toBe(false);
      expect(
        error?.code === "UNAUTHORIZED" && role !== null,
        `${name} طلب الدخول من مستخدم مسجل`
      ).toBe(false);
    } else if (role === null) {
      expect(error).toMatchObject({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
    } else {
      expect(error).toMatchObject({ code: "FORBIDDEN", message: FORBIDDEN_PERMISSION_MESSAGE });
    }
    // الرفض من البوابة يحدث قبل أي وصول إلى القاعدة أو التخزين.
    if (!allowed) {
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.storagePut).not.toHaveBeenCalled();
    }
  });

  it("الدور المركب يحصل على اتحاد الصلاحيات فقط: المسؤول المُرحَّل لا يقرأ التدقيق ولا يدرس الحالة", async () => {
    const migrated: Role[] = [
      "system_admin",
      "policy_officer",
      "approval_authority",
      "committee_chair",
    ];
    const caller = appRouter.createCaller({
      ...contextFor("system_admin"),
      user: { ...contextFor("system_admin").user!, roles: migrated },
    });
    await expect(caller.audit.list(undefined as never)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
    await expect(caller.casework.recordFact(undefined as never)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
    await expect(caller.applications.verify(undefined as never)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
    await expect(caller.applications.mine()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: FORBIDDEN_PERMISSION_MESSAGE,
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("حساب موظف بلا أدوار محمّلة (roles فارغة) لا يتجاوز أي إجراء محمي بصلاحية", async () => {
    const empty = {
      ...contextFor("researcher"),
      user: { ...contextFor("researcher").user!, roles: [] as Role[] },
    };
    const caller = appRouter.createCaller(empty) as unknown as Record<string, unknown>;
    for (const name of procedureNames.filter(n => typeof CONTRACT_ACCESS[n] === "object")) {
      // المسار بأي عمق (committee.memberships.* وgovernance.delegations.*)، كما في invoke أعلاه.
      const procedure = name
        .split(".")
        .reduce<unknown>((node, segment) => (node as Record<string, unknown>)[segment], caller) as (
        input?: unknown
      ) => Promise<unknown>;
      await expect(procedure(undefined), name).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: FORBIDDEN_PERMISSION_MESSAGE,
      });
    }
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
