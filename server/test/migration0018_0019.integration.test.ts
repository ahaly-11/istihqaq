/**
 * الهجرتان 0018_deliberation و0019_policy_versioning_rules_v2 قابلتان لإعادة
 * التشغيل، وتعبئتهما صحيحة على قاعدة فيها بيانات ما قبل الترحيل ثم بيانات دراسة الحالة، والنسخ المنشورة تُقيَّم بعدهما تمامًا كما قبلهما.
 * 1) قاعدة حتى 0016، ثم صفوف ما قبل الترحيل (preMigrationFixture)، ثم 0017، ثم صفوف دراسة الحالة بعبارات SQL خام (طلب أُعيد اعتماده باقتراح قديم، واقتراح من دراسة الحالة،
 *    وطلب بانتظار الاستكمال بمهلة، ومسودة) ونسخ منشورة بقوالب حقيقية (policyTemplates) ونسختان في الثانية نفسها.
 * 2) لقطة التقييم قبل الهجرتين: لكل نسخة منشورة أو متقاعدة ولكل طلب مقدَّم، evaluateEligibility على ruleSchema المقروء من القاعدة.
 * 3) فشل مفتعل في منتصف 0018، ثم تطبيق كامل، ثم حذف صفي 0018 و0019 وفشل مفتعل في تعبئة 0019، ثم تطبيق كامل، ثم حذفهما وتطبيق ثالث:
 *    لا Duplicate column، والنتيجة نفسها في كل مرة، والتقييم مطابق تمامًا.
 * 4) عدّ --report قبل 0018 (countLegacyReopenedProposals) يساوي بالمعرّفات ما أبطلته 0018 فعلًا (legacy_reopened_decision)
 *    ومعه اقتراح لقرار exception_approved (يبقى) واقتراح بلا قرار اعتماد في طلب غير محسوم (يُبطل).
 * 5) effectiveFrom وeffectiveTo بدقة timestamp(3) كلاهما.
 * 6) المؤشر النشط هو السلطة في نوافذ 0019: (أ) نشران في الثانية نفسها والنشطة معرّفها أصغر، و(ب) نمط 0002 (النشطة
 *    MAX(id) لا آخر منشورة) ومعها منشورة غير نشطة بعدها. لكل منتج له مؤشر نشط selectPolicyVersion(الآن) = النشطة، ولا تداخل بين
 *    أي نسختين منشورتين أو متقاعدتين بنافذة غير صفرية، ومحاكاة --report (reportPolicyWindows) تطابق ما كتبته 0019 بالمعرّفات.
 * يُتخطى إن لم تتح MySQL (server/test/db.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { afterAll, expect, it } from "vitest";
import {
  applyMigrations,
  createTestDatabase,
  describeWithMysql,
  migrationsFolderUpTo,
  type TestDatabase,
} from "./db";
import { MIGRATIONS_FOLDER } from "./migrations";
import { insertPreMigrationData } from "./preMigrationFixture";
import {
  evaluateEligibility,
  policyTemplates,
  type EligibilityRuleSchema,
  type EvaluationStage,
} from "../rulesEngine";
import { verifyLegacyAxes } from "../workflow/legacyAxes";
import {
  countLegacyReopenedProposals,
  reportPolicyWindows,
  type PlannedPolicyWindows,
} from "../../scripts/ops/axesTools";
import { selectPolicyVersion } from "../domain/versionSelection";
import { and, inArray, isNotNull } from "drizzle-orm";
import { criteriaPolicyVersions } from "../../drizzle/schema";

const read = (tag: string) =>
  fs.readFileSync(path.resolve(import.meta.dirname, "..", "..", "drizzle", `${tag}.sql`), "utf8");
const split = (sql: string) =>
  sql
    .split("--> statement-breakpoint")
    .map(item => item.trim())
    .filter(Boolean);
const MIGRATION_0018 = "0018_deliberation";
const MIGRATION_0019 = "0019_policy_versioning_rules_v2";
const statements0018 = split(read(MIGRATION_0018));
const statements0019 = split(read(MIGRATION_0019));
const failingAfter = (statements: string[], count: number) =>
  [...statements.slice(0, count), "SELECT * FROM `__injected_failure__`"].join(
    "\n--> statement-breakpoint\n"
  );
// منفردًا يستغرق الاختبار بضع دقائق على خادم مشترك (قاعدة حتى 0016، ثم 0017، ثم 0018 و0019 ثلاث مرات). المهلة لتعليق حقيقي لا لبطء الخادم.
const MIGRATION_TEST_TIMEOUT = 900_000;

async function rows<T = Record<string, unknown>>(
  raw: mysql.Pool,
  query: string,
  values: unknown[] = []
) {
  const [result] = await raw.query<mysql.RowDataPacket[]>(query, values);
  return result as unknown as T[];
}
async function exec(raw: mysql.Pool, query: string, values: unknown[] = []) {
  const [result] = await raw.query(query, values);
  return (result as mysql.ResultSetHeader).insertId;
}
const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
const recorded = async (raw: mysql.Pool) =>
  (await rows<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM __drizzle_migrations"))[0].n;
const dropLastTwo = (raw: mysql.Pool) =>
  raw.query("DELETE FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 2");

/** مدخلات حتمية لكل عامل: حدود الشرائح وما حولها، وكسور، وقيمة مفقودة (PRNG ببذرة ثابتة). */
function sampleInputs(rule: EligibilityRuleSchema, count: number): Array<Record<string, unknown>> {
  let seed = 20261005;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const candidates = new Map<string, unknown[]>();
  for (const factor of rule.factors ?? []) {
    const values: unknown[] = [undefined, 0, -1];
    for (const band of factor.bands) {
      if (band.equals !== undefined) values.push(band.equals);
      for (const edge of [band.min, band.max])
        if (typeof edge === "number") values.push(edge, edge - 1, edge + 1, edge + 0.5, edge - 0.5);
    }
    values.push("قيمة غير معروفة");
    candidates.set(factor.fieldId, values);
  }
  for (const exception of rule.exceptions ?? [])
    if (!candidates.has(exception.fieldId))
      candidates.set(exception.fieldId, [undefined, 0, 9600, 9600.5, 9601]);
  return Array.from({ length: count }, () =>
    Object.fromEntries(
      Array.from(candidates.entries())
        .map(([field, values]) => [field, values[Math.floor(next() * values.length)]])
        .filter(([, value]) => value !== undefined)
    )
  );
}

const STAGES: EvaluationStage[] = ["applicant", "review", "committee"];
/** نسخ ما قبل الترحيل التمثيلية بلا عوامل (ruleSchema = {}) لا يُقيِّمها المحرك أصلًا؛ تُقارن نصوصها وحدها. */
const evaluate = (
  rule: EligibilityRuleSchema,
  data: Record<string, unknown>,
  stage: EvaluationStage
) => (Array.isArray(rule?.factors) ? evaluateEligibility(rule, data, stage) : "not_evaluable");

/** لقطة التقييم: لكل نسخة منشورة أو متقاعدة، ruleSchema تمامًا ونتائج 40 مدخلًا بالمراحل الثلاث؛ ولكل طلب مقدَّم نتيجته على نسخته. */
async function evaluationSnapshot(raw: mysql.Pool) {
  const versions = await rows<{
    id: number;
    ruleSchema: unknown;
    fieldSchema: unknown;
    explanationSchema: unknown;
  }>(
    raw,
    "SELECT id, ruleSchema, fieldSchema, explanationSchema FROM criteria_policy_versions WHERE status IN ('published', 'retired') ORDER BY id"
  );
  const byVersion = versions.map(version => {
    const rule = json(version.ruleSchema) as EligibilityRuleSchema;
    const inputs = Array.isArray(rule?.factors) ? sampleInputs(rule, 40) : [{}];
    return {
      id: version.id,
      ruleSchema: json(version.ruleSchema),
      fieldSchema: json(version.fieldSchema),
      explanationSchema: json(version.explanationSchema),
      results: inputs.map(input => STAGES.map(stage => evaluate(rule, input, stage))),
    };
  });
  const applications = await rows<{
    id: number;
    applicantData: unknown;
    verifiedData: unknown;
    ruleSchema: unknown;
  }>(
    raw,
    "SELECT a.id, a.applicantData, a.verifiedData, v.ruleSchema FROM support_applications a INNER JOIN criteria_policy_versions v ON v.id = a.selectedPolicyVersionId ORDER BY a.id"
  );
  const byApplication = applications.map(app => ({
    id: app.id,
    results: STAGES.map(stage =>
      evaluate(
        json(app.ruleSchema) as EligibilityRuleSchema,
        (json(
          stage === "applicant" ? app.applicantData : (app.verifiedData ?? app.applicantData)
        ) ?? {}) as Record<string, unknown>,
        stage
      )
    ),
  }));
  return { byVersion, byApplication };
}

type ThreeA = Awaited<ReturnType<typeof insertThreeAData>>;

/** صفوف دراسة الحالة بعبارات SQL خام (مخطط 0017 بلا أعمدة 0018 و0019)، كما كان يكتبها المنفّذ قبل الهجرتين. */
async function insertThreeAData(raw: mysql.Pool) {
  const user = (key: string, role: "applicant" | "staff") =>
    exec(raw, "INSERT INTO users (openId, name, role) VALUES (?, ?, ?)", [
      `study_${key}`,
      `حساب ${key}`,
      role,
    ]);
  const applicant = await user("applicant", "applicant");
  const researcher = await user("researcher", "staff");
  const chair = await user("chair", "staff");
  const authority1 = await user("authority1", "staff");
  const authority2 = await user("authority2", "staff");
  const typeWith = (code: string) =>
    exec(raw, "INSERT INTO support_types (code, name) VALUES (?, ?)", [code, `نوع ${code}`]);
  const policyFor = (typeId: number) =>
    exec(raw, "INSERT INTO criteria_policies (supportTypeId, name) VALUES (?, 'سياسة')", [typeId]);
  const versionOf = (
    policyId: number,
    number: number,
    status: string,
    rule: unknown,
    publishedAt: string,
    effectiveFrom: string | null
  ) =>
    exec(
      raw,
      'INSERT INTO criteria_policy_versions (policyId, versionNumber, status, fieldSchema, ruleSchema, explanationSchema, publishedAt, effectiveFrom) VALUES (?, ?, ?, ?, ?, \'{"summary":"نسخة"}\', ?, ?)',
      [
        policyId,
        number,
        status,
        JSON.stringify({
          fields: [
            {
              id: "monthlyIncome",
              label: "الدخل",
              kind: "numeric_band",
              stage: "applicant",
              required: true,
            },
          ],
        }),
        JSON.stringify(rule),
        publishedAt,
        effectiveFrom,
      ]
    );
  const activate = (typeId: number, versionId: number) =>
    exec(
      raw,
      "INSERT INTO active_support_type_policies (supportTypeId, policyVersionId) VALUES (?, ?)",
      [typeId, versionId]
    );

  // قالب حقيقي لكل منتج، بنسخة منشورة نشطة؛ إحداها بلا effectiveFrom (تعبئة COALESCE).
  const templates: Record<string, { typeId: number; versionId: number }> = {};
  let day = 1;
  for (const [key, rule] of Object.entries(policyTemplates)) {
    const typeId = await typeWith(`mig_tpl_${key}`);
    const publishedAt = `2026-08-${String(day++).padStart(2, "0")} 09:00:00`;
    const versionId = await versionOf(
      await policyFor(typeId),
      1,
      "published",
      rule,
      publishedAt,
      key === "rent" ? null : publishedAt
    );
    await activate(typeId, versionId);
    templates[key] = { typeId, versionId };
  }
  // نسختان متتاليتان لمنتج واحد (LEAD) بسياستين مختلفتين للمنتج نفسه، والقديمة متقاعدة.
  const twoType = await typeWith("mig_two");
  const vOld = await versionOf(
    await policyFor(twoType),
    1,
    "retired",
    policyTemplates.nafaqa,
    "2026-09-01 08:00:00",
    "2026-09-01 08:00:00"
  );
  const vNew = await versionOf(
    await policyFor(twoType),
    1,
    "published",
    policyTemplates.rent,
    "2026-09-10 08:00:00",
    "2026-09-10 08:00:00"
  );
  await activate(twoType, vNew);
  // نسختان منشورتان في الثانية نفسها: الأولى بلا نافذة تصير retired، والنشطة لا تُمس.
  const sameType = await typeWith("mig_same");
  const samePolicy = await policyFor(sameType);
  const vA = await versionOf(
    samePolicy,
    1,
    "published",
    policyTemplates.nafaqa,
    "2026-09-02 09:00:00",
    "2026-09-02 09:00:00"
  );
  const vB = await versionOf(
    samePolicy,
    2,
    "published",
    policyTemplates.nafaqa,
    "2026-09-02 09:00:00",
    "2026-09-02 09:00:00"
  );
  await activate(sameType, vB);
  // الثانية (أ): نشران في الثانية نفسها، والنشطة أُنشئت مسودتها أولًا (معرّفها أصغر)، والأحدث معرّفًا متقاعدة.
  const tieType = await typeWith("mig_tie_rev");
  const tiePolicy = await policyFor(tieType);
  const vTieOld = await versionOf(
    tiePolicy,
    1,
    "retired",
    policyTemplates.nafaqa,
    "2026-09-03 08:00:00",
    "2026-09-03 08:00:00"
  );
  const vTieActive = await versionOf(
    tiePolicy,
    2,
    "published",
    policyTemplates.nafaqa,
    "2026-09-03 09:00:00",
    "2026-09-03 09:00:00"
  );
  const vTieRetired = await versionOf(
    tiePolicy,
    3,
    "retired",
    policyTemplates.nafaqa,
    "2026-09-03 09:00:00",
    "2026-09-03 09:00:00"
  );
  await activate(tieType, vTieActive);
  // (ب) نمط 0002: النشطة MAX(id) نُشرت قبل متقاعدة أصغر معرّفًا، ومعهما منشورة غير نشطة بعدها (تُقاعد).
  const maxType = await typeWith("mig_maxid");
  const maxPolicy = await policyFor(maxType);
  const vMaxRetiredLater = await versionOf(
    maxPolicy,
    1,
    "retired",
    policyTemplates.nafaqa,
    "2026-09-05 10:00:00",
    "2026-09-05 10:00:00"
  );
  const vMaxStray = await versionOf(
    maxPolicy,
    2,
    "published",
    policyTemplates.nafaqa,
    "2026-09-05 11:00:00",
    "2026-09-05 11:00:00"
  );
  const vMaxActive = await versionOf(
    maxPolicy,
    3,
    "published",
    policyTemplates.nafaqa,
    "2026-09-05 09:00:00",
    "2026-09-05 09:00:00"
  );
  await activate(maxType, vMaxActive);
  const ruleDual = await exec(
    raw,
    "INSERT INTO benefit_rules (policyVersionId, benefitType, formulaSchema, dualApprovalRequired) VALUES (?, 'caseworker_proposal', '{}', 1)",
    [vNew]
  );

  const application = (key: string, columns: Record<string, unknown>) => {
    const base: Record<string, unknown> = {
      referenceCode: `W2-${key}`,
      applicantUserId: applicant,
      supportTypeId: twoType,
      selectedPolicyVersionId: vNew,
      applicantData: JSON.stringify({ monthlyIncome: 2500, dependents: 3, age: 41 }),
      assignedCaseWorkerId: researcher,
      createdAt: "2026-09-04 09:00:00",
      updatedAt: "2026-09-08 10:00:00",
      ...columns,
    };
    const keys = Object.keys(base);
    return exec(
      raw,
      `INSERT INTO support_applications (${keys.map(item => `\`${item}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
      keys.map(item => base[item])
    );
  };
  const decided = {
    requestStatus: "decided",
    verificationStatus: "complete",
    eligibilityStatus: "meets",
    deliberationStatus: "concluded",
    state: "approved",
    submittedAt: "2026-09-04 10:00:00",
  };
  const decision = (applicationId: number, result: string, at: string) =>
    exec(
      raw,
      "INSERT INTO application_decisions (applicationId, policyVersionId, result, decisionReason, decidedByUserId, decidedAt) VALUES (?, ?, ?, 'سبب', ?, ?)",
      [applicationId, vNew, result, chair, at]
    );
  const proposal = (applicationId: number, status: string, at: string) =>
    exec(
      raw,
      "INSERT INTO application_benefit_proposals (applicationId, policyVersionId, benefitRuleId, status, rationale, createdByUserId, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'مبرر', ?, ?, ?)",
      [applicationId, vNew, ruleDual, status, researcher, at, at]
    );

  // اعتماد ثم إعادة فتح ثم اعتماد بديل: الاقتراح المعتمد للقرار الأول بقي نشطًا، فمحور المنحة approved خطأً.
  const reapproved = await application("reapproved", {
    ...decided,
    grantStatus: "approved",
    stateVersion: 3,
  });
  const firstDecision = await decision(reapproved, "approved", "2026-09-05 10:00:00");
  const staleProposal = await proposal(reapproved, "approved", "2026-09-05 11:00:00");
  await exec(
    raw,
    "INSERT INTO benefit_proposal_approvals (proposalId, approvalOrder, approvedByUserId, note) VALUES (?, 1, ?, 'اعتماد'), (?, 2, ?, 'اعتماد')",
    [staleProposal, authority1, staleProposal, authority2]
  );
  await exec(
    raw,
    "INSERT INTO application_decision_reopenings (applicationId, originalDecisionId, requestReason, status, requestedByUserId, reopenedByUserId, closedAt) VALUES (?, ?, 'واقعة جديدة', 'closed', ?, ?, '2026-09-06 09:00:00')",
    [reapproved, firstDecision, authority1, authority1]
  );
  const secondDecision = await decision(reapproved, "approved", "2026-09-06 10:00:00");
  await raw.query(
    "UPDATE support_applications SET currentDecisionId = ?, updatedAt = updatedAt WHERE id = ?",
    [secondDecision, reapproved]
  );

  // اقتراح من دراسة الحالة لقرار ساري: يبقى كما هو.
  const proposed = await application("proposed3a", {
    ...decided,
    grantStatus: "proposed",
    awaitingRole: "committee_chair",
    assignedCaseWorkerId: researcher,
    stateVersion: 2,
  });
  const proposedDecision = await decision(proposed, "approved", "2026-09-07 10:00:00");
  await raw.query(
    "UPDATE support_applications SET currentDecisionId = ?, updatedAt = updatedAt WHERE id = ?",
    [proposedDecision, proposed]
  );
  const liveProposal = await proposal(proposed, "proposed", "2026-09-07 12:00:00");

  // اقتراح من دراسة الحالة لقرار exception_approved ساري يبقى (0018 تعدّه قرار اعتماد)، واقتراح بلا قرار اعتماد في طلب غير محسوم يُبطل.
  const exceptionApp = await application("exception3a", {
    ...decided,
    grantStatus: "proposed",
    awaitingRole: "committee_chair",
    stateVersion: 2,
  });
  const exceptionDecision = await decision(
    exceptionApp,
    "exception_approved",
    "2026-09-07 10:00:00"
  );
  await raw.query(
    "UPDATE support_applications SET currentDecisionId = ?, updatedAt = updatedAt WHERE id = ?",
    [exceptionDecision, exceptionApp]
  );
  const exceptionProposal = await proposal(exceptionApp, "proposed", "2026-09-07 12:00:00");
  const orphanApp = await application("orphan3a", {
    requestStatus: "submitted",
    verificationStatus: "not_started",
    state: "submitted",
    submittedAt: "2026-09-04 10:00:00",
    awaitingRole: "researcher",
    stateVersion: 1,
  });
  const orphanProposal = await proposal(orphanApp, "proposed", "2026-09-07 12:00:00");

  // بانتظار الاستكمال بمهلة وطلب استكمال وحدث انتقال بمفتاح منع تكرار.
  const inflight = await application("inflight", {
    requestStatus: "submitted",
    verificationStatus: "incomplete",
    eligibilityStatus: "needs_study",
    state: "awaiting_documents",
    submittedAt: "2026-09-04 10:00:00",
    awaitingRole: "applicant",
    stateVersion: 2,
    dataRevision: 1,
  });
  const deadline = await exec(
    raw,
    "INSERT INTO application_deadlines (applicationId, kind, status, startsAt, dueAt, policySnapshot, openKey) VALUES (?, 'completion', 'open', '2026-09-08 10:00:00', '2026-10-08 20:59:59', '{\"windowDays\":30,\"reminderDaysBeforeDue\":[7,1]}', ?)",
    [inflight, `${inflight}:completion`]
  );
  await exec(
    raw,
    'INSERT INTO completion_requests (applicationId, deadlineId, source, items, applicantInstructions, status, requestedByUserId) VALUES (?, ?, \'researcher\', \'[{"code":"id","labelAr":"الهوية","howToSubmitAr":"ارفعها"}]\', \'أرسل الهوية\', \'open\', ?)',
    [inflight, deadline, researcher]
  );
  await exec(
    raw,
    "INSERT INTO application_events (applicationId, actorUserId, eventType, message, transitionKey, actorRole, visibility, idempotencyActor, idempotencyKey) VALUES (?, ?, 'completion_requested', 'طلب استكمال', 'request_completion', 'researcher', 'applicant', ?, ?)",
    [inflight, researcher, `u:${researcher}`, "0b0f5d43-7c1d-4d5e-9b4e-6f6f6f6f6f6f"]
  );
  await exec(
    raw,
    "INSERT INTO application_evaluations (applicationId, policyVersionId, dataSnapshot, factorResults, totalScore, outcome, explanation, isPreliminary, dataRevision, changeKind) VALUES (?, ?, '{}', '[]', 55, 'needs_review', 'تقييم', 0, 1, 'initial')",
    [inflight, vNew]
  );

  // مسودة لا تُثبَّت نسختها في 0019.
  const draft = await application("draft3a", {
    requestStatus: "draft",
    state: "draft",
    submittedAt: null,
    awaitingRole: "applicant",
    stateVersion: 1,
    assignedCaseWorkerId: null,
  });

  // طلب مقدَّم لكل قالب على نسخته.
  const templateApps: number[] = [];
  for (const [key, { typeId, versionId }] of Object.entries(templates))
    templateApps.push(
      await application(`tpl_${key}`, {
        supportTypeId: typeId,
        selectedPolicyVersionId: versionId,
        requestStatus: "submitted",
        verificationStatus: "not_started",
        state: "submitted",
        submittedAt: "2026-09-04 10:00:00",
        awaitingRole: "researcher",
        stateVersion: 1,
      })
    );
  return {
    applicant,
    researcher,
    chair,
    templates,
    twoType,
    sameType,
    vOld,
    vNew,
    vA,
    vB,
    tieType,
    vTieOld,
    vTieActive,
    vTieRetired,
    maxType,
    vMaxRetiredLater,
    vMaxStray,
    vMaxActive,
    reapproved,
    firstDecision,
    secondDecision,
    staleProposal,
    proposed,
    proposedDecision,
    liveProposal,
    exceptionApp,
    exceptionDecision,
    exceptionProposal,
    orphanApp,
    orphanProposal,
    inflight,
    deadline,
    draft,
    templateApps,
  };
}

/** أعمدة ما قبل 0018 التي يجب ألا تمسها الهجرتان، ثم ما تكتبه التعبئة، في لقطة واحدة قابلة للمقارنة بين التشغيلات. */
async function snapshot(raw: mysql.Pool) {
  return {
    applications: await rows(
      raw,
      "SELECT id, state, requestStatus, verificationStatus, eligibilityStatus, deliberationStatus, grantStatus, fundingStatus, paymentStatus, appealStatus, stateVersion, dataRevision, currentDecisionId, stopReasonCode, awaitingRole, awaitingUserId, updatedAt, versionReferenceDate, versionSelectionRule, versionPinnedAt FROM support_applications ORDER BY id"
    ),
    proposals: await rows(
      raw,
      "SELECT id, status, decisionId, invalidatedReason, updatedAt FROM application_benefit_proposals ORDER BY id"
    ),
    decisions: await rows(
      raw,
      "SELECT id, result, basis, evaluationId, roundId, packageId FROM application_decisions ORDER BY id"
    ),
    versions: await rows(
      raw,
      "SELECT id, status, effectiveFrom, effectiveTo, publishedAt, updatedAt, intakeSuspendedAt, contentHash FROM criteria_policy_versions ORDER BY id"
    ),
    rules: await rows(
      raw,
      "SELECT supportTypeId, rule, effectiveFrom, effectiveTo, setByUserId FROM support_type_version_rules ORDER BY supportTypeId, id"
    ),
    evaluations: await rows(
      raw,
      "SELECT id, engineVersion, boundaryConvention, outputs FROM application_evaluations ORDER BY id"
    ),
    committees: await rows(
      raw,
      "SELECT code, nameAr, officialSize, isActive FROM committees ORDER BY id"
    ),
    deadlines: await rows(
      raw,
      "SELECT id, status, dueAt, openKey FROM application_deadlines ORDER BY id"
    ),
    completionRequests: await rows(
      raw,
      "SELECT id, status, deadlineId, source FROM completion_requests ORDER BY id"
    ),
    events: await rows(
      raw,
      "SELECT id, eventType, transitionKey, visibility, idempotencyKey FROM application_events ORDER BY id"
    ),
    tasks: await rows(
      raw,
      "SELECT id, taskType, effectKey, blocksDecision, strength, outcome FROM case_study_tasks ORDER BY id"
    ),
  };
}

async function assertSelectionAtLatest(database: TestDatabase) {
  const raw = database.raw;
  // لكل منتج له مؤشر نشط منشور: الاختيار بالتاريخ الآن يعيد النشطة نفسها (لا تحل نسخة أوقفها مسؤول السياسة محلها عند تبديل قاعدة اختيار النسخة).
  const pointers = await rows<{ supportTypeId: number; policyVersionId: number }>(
    raw,
    "SELECT a.supportTypeId, a.policyVersionId FROM active_support_type_policies a JOIN criteria_policy_versions v ON v.id = a.policyVersionId WHERE v.status = 'published' ORDER BY a.supportTypeId"
  );
  expect(pointers.length).toBeGreaterThanOrEqual(Object.keys(policyTemplates).length + 4);
  for (const pointer of pointers)
    expect(
      await selectPolicyVersion(database.db, {
        supportTypeId: pointer.supportTypeId,
        referenceDate: new Date(),
      }),
      `المنتج ${pointer.supportTypeId}`
    ).toEqual({ versionId: pointer.policyVersionId });
}

async function assertMigrated(
  database: TestDatabase,
  data: ThreeA,
  before: {
    evaluation: Awaited<ReturnType<typeof evaluationSnapshot>>;
    updatedAt: Map<number, string>;
    proposalUpdatedAt: Map<number, string>;
    versionUpdatedAt: Map<number, string>;
    windowsPlan: PlannedPolicyWindows;
    versionStatus: Map<number, string>;
  }
) {
  const raw = database.raw;
  // التقييم مطابق تمامًا: ruleSchema وfieldSchema وexplanationSchema ونتائج المحرك لكل نسخة ولكل طلب (مسار v1 لم يُمس).
  expect(await evaluationSnapshot(raw), "النسخ المنشورة تُقيَّم بعد 0018 و0019 كما قبلهما").toEqual(
    before.evaluation
  );

  // 0018: لجنة main واحدة بلا أعضاء، والقرارات القائمة legacy.
  expect(
    await rows(raw, "SELECT code, nameAr, officialSize, isActive, createdByUserId FROM committees")
  ).toEqual([
    { code: "main", nameAr: "اللجنة", officialSize: null, isActive: 1, createdByUserId: null },
  ]);
  expect(await rows(raw, "SELECT COUNT(*) AS n FROM committee_memberships")).toEqual([{ n: 0 }]);
  expect(await rows(raw, "SELECT DISTINCT basis FROM application_decisions")).toEqual([
    { basis: "legacy" },
  ]);

  // 0018: decisionId = آخر قرار اعتماد سابق للاقتراح، وإبطال ما لا يتبع القرار الساري، وإعادة اشتقاق المنحة.
  const proposal = async (id: number) =>
    (
      await rows<Record<string, unknown>>(
        raw,
        "SELECT status, decisionId, invalidatedReason, invalidatedAt FROM application_benefit_proposals WHERE id = ?",
        [id]
      )
    )[0];
  expect(await proposal(data.staleProposal)).toMatchObject({
    status: "invalidated",
    decisionId: data.firstDecision,
    invalidatedReason: "legacy_reopened_decision",
  });
  expect((await proposal(data.staleProposal)).invalidatedAt).not.toBeNull();
  expect(await proposal(data.liveProposal)).toMatchObject({
    status: "proposed",
    decisionId: data.proposedDecision,
    invalidatedReason: null,
  });
  expect(await proposal(data.exceptionProposal)).toMatchObject({
    status: "proposed",
    decisionId: data.exceptionDecision,
    invalidatedReason: null,
  });
  expect(await proposal(data.orphanProposal)).toMatchObject({
    status: "invalidated",
    decisionId: null,
    invalidatedReason: "legacy_reopened_decision",
  });
  const app = async (id: number) =>
    (
      await rows<Record<string, unknown>>(raw, "SELECT * FROM support_applications WHERE id = ?", [
        id,
      ])
    )[0];
  expect(await app(data.reapproved)).toMatchObject({
    grantStatus: "undetermined",
    awaitingRole: null,
    awaitingUserId: null,
    state: "approved",
    requestStatus: "decided",
    stateVersion: 3,
  });
  expect(await app(data.proposed)).toMatchObject({
    grantStatus: "proposed",
    awaitingRole: "committee_chair",
    stateVersion: 2,
  });
  expect(await app(data.exceptionApp)).toMatchObject({
    grantStatus: "proposed",
    state: "approved",
  });
  // بيانات ما قبل الترحيل: الاقتراح المعتمد لطلب أُعيد فتحه (currentDecisionId فارغ) يُبطل، والبقية تتبع قراراتها السارية.
  const legacy = await rows<{
    status: string;
    reason: string | null;
    current: number | null;
    decisionId: number | null;
  }>(
    raw,
    "SELECT p.status, p.invalidatedReason AS reason, a.currentDecisionId AS current, p.decisionId FROM application_benefit_proposals p INNER JOIN support_applications a ON a.id = p.applicationId WHERE a.referenceCode LIKE 'MIG-%'"
  );
  for (const item of legacy) {
    if (item.status === "invalidated") expect(item.reason).toBe("legacy_reopened_decision");
    if (item.status === "proposed" || item.status === "approved")
      expect(item.decisionId).toBe(item.current);
  }
  expect(legacy.filter(item => item.status === "invalidated")).toHaveLength(1);

  // 0019: نوافذ السريان، والنسخة بلا نافذة متقاعدة، والنشطة لا تُمس.
  const version = async (id: number) =>
    (
      await rows<Record<string, unknown>>(
        raw,
        "SELECT status, effectiveFrom, effectiveTo, publishedAt FROM criteria_policy_versions WHERE id = ?",
        [id]
      )
    )[0];
  const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  expect(iso((await version(data.vOld)).effectiveTo)).toBe(
    iso((await version(data.vNew)).effectiveFrom)
  );
  expect((await version(data.vNew)).effectiveTo).toBeNull();
  expect(await version(data.vA)).toMatchObject({ status: "retired" });
  expect(iso((await version(data.vA)).effectiveTo)).toBe(
    iso((await version(data.vA)).effectiveFrom)
  );
  expect(await version(data.vB)).toMatchObject({ status: "published", effectiveTo: null });
  const rent = await version(data.templates.rent.versionId);
  expect(iso(rent.effectiveFrom)).toBe(iso(rent.publishedAt));
  // لا نسخة منشورة أو متقاعدة بلا بداية سريان، ولا نسختان متداخلتان لمنتج واحد (الثانية: كل الصفوف المنشورة والمتقاعدة
  // عدا النوافذ الصفرية التي لا يختارها selectPolicyVersion أبدًا).
  expect(
    await rows(
      raw,
      "SELECT id FROM criteria_policy_versions WHERE status IN ('published', 'retired') AND effectiveFrom IS NULL AND publishedAt IS NOT NULL"
    )
  ).toEqual([]);
  const overlaps = await rows(
    raw,
    "SELECT a.id AS a, b.id AS b FROM criteria_policy_versions a JOIN criteria_policies pa ON pa.id = a.policyId JOIN criteria_policy_versions b ON b.id <> a.id JOIN criteria_policies pb ON pb.id = b.policyId AND pb.supportTypeId = pa.supportTypeId WHERE a.status IN ('published', 'retired') AND b.status IN ('published', 'retired') AND a.effectiveFrom IS NOT NULL AND b.effectiveFrom IS NOT NULL AND NOT (a.effectiveTo IS NOT NULL AND a.effectiveTo <= a.effectiveFrom) AND NOT (b.effectiveTo IS NOT NULL AND b.effectiveTo <= b.effectiveFrom) AND a.effectiveFrom < COALESCE(b.effectiveTo, '2100-01-01') AND b.effectiveFrom < COALESCE(a.effectiveTo, '2100-01-01')"
  );
  expect(overlaps).toEqual([]);
  // (أ) النشطة معرّفها أصغر في الثانية نفسها: النشطة مفتوحة، والمتقاعدة الأحدث معرّفًا صفرية.
  expect(iso((await version(data.vTieOld)).effectiveTo)).toBe(
    iso((await version(data.vTieActive)).effectiveFrom)
  );
  expect(await version(data.vTieActive)).toMatchObject({ status: "published", effectiveTo: null });
  expect(iso((await version(data.vTieRetired)).effectiveTo)).toBe(
    iso((await version(data.vTieRetired)).effectiveFrom)
  );
  // (ب) نمط 0002: النشطة مفتوحة، والمتقاعدة الأحدث نشرًا صفرية، والمنشورة غير النشطة بعدها صفرية ومتقاعدة.
  expect(await version(data.vMaxActive)).toMatchObject({ status: "published", effectiveTo: null });
  expect(iso((await version(data.vMaxRetiredLater)).effectiveTo)).toBe(
    iso((await version(data.vMaxRetiredLater)).effectiveFrom)
  );
  expect(await version(data.vMaxStray)).toMatchObject({ status: "retired" });
  expect(iso((await version(data.vMaxStray)).effectiveTo)).toBe(
    iso((await version(data.vMaxStray)).effectiveFrom)
  );
  // اختيار النسخة بالكود الحالي (selectPolicyVersion) يُفحص بعد تطبيق كل الهجرات اللاحقة الإضافية في آخر الاختبار (assertSelectionAtLatest)،
  // لأن الكود يقرأ أعمدة أضافتها هجرات بعد 0019 (مثل sourceVersionId في 0022)، والهجرات اللاحقة لا تغيّر نوافذ 0019 ولا مؤشراتها.
  // --report قبل الترقية (reportPolicyWindows) يطابق ما كتبته 0019: النوافذ بالمعرّف، والمتقاعدة بسببها.
  // عبر drizzle كما قرأها reportPolicyWindows (القناة نفسها للمنطقة الزمنية)، لا عبر الاتصال الخام.
  const written = (
    await database.db
      .select({
        id: criteriaPolicyVersions.id,
        status: criteriaPolicyVersions.status,
        effectiveFrom: criteriaPolicyVersions.effectiveFrom,
        effectiveTo: criteriaPolicyVersions.effectiveTo,
      })
      .from(criteriaPolicyVersions)
      .where(
        and(
          inArray(criteriaPolicyVersions.status, ["published", "retired"]),
          isNotNull(criteriaPolicyVersions.effectiveFrom)
        )
      )
  ).sort((a, b) => a.id - b.id);
  expect(
    written.map(item => [item.id, iso(item.effectiveFrom), iso(item.effectiveTo)]),
    "--report = نوافذ 0019"
  ).toEqual(
    Array.from(before.windowsPlan.windows.entries())
      .sort(([a], [b]) => a - b)
      .map(([id, window]) => [
        id,
        window.effectiveFrom.toISOString(),
        window.effectiveTo ? window.effectiveTo.toISOString() : null,
      ])
  );
  expect(
    written
      .filter(
        item => item.status === "retired" && before.versionStatus.get(item.id) === "published"
      )
      .map(item => item.id),
    "--report = ما تُقاعده 0019"
  ).toEqual(before.windowsPlan.retiredIds);
  expect(before.windowsPlan.retiredIds).toContain(data.vMaxStray);
  expect(before.windowsPlan.correctedIds).toEqual(
    expect.arrayContaining([data.vMaxRetiredLater, data.vMaxStray])
  );
  // طرفا نافذة السريان بالدقة نفسها (timestamp(3))، فلا تتداخل نسختان متعاقبتان في ثانية النشر.
  expect(
    await rows(
      raw,
      "SELECT COLUMN_NAME AS name, DATETIME_PRECISION AS fsp FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'criteria_policy_versions' AND COLUMN_NAME IN ('effectiveFrom', 'effectiveTo') ORDER BY COLUMN_NAME"
    )
  ).toEqual([
    { name: "effectiveFrom", fsp: 3 },
    { name: "effectiveTo", fsp: 3 },
  ]);

  // 0019: قاعدة submitted_at لكل منتج له نسخ، بأقدم بداية سريان، وصف واحد لكل منتج.
  const rules = await rows<{
    supportTypeId: number;
    rule: string;
    effectiveFrom: Date;
    setByUserId: number | null;
    n: number;
  }>(
    raw,
    "SELECT supportTypeId, rule, MIN(effectiveFrom) AS effectiveFrom, MAX(setByUserId) AS setByUserId, COUNT(*) AS n FROM support_type_version_rules GROUP BY supportTypeId, rule"
  );
  const typesWithVersions = await rows<{ supportTypeId: number; first: Date }>(
    raw,
    "SELECT p.supportTypeId, MIN(v.effectiveFrom) AS first FROM criteria_policy_versions v JOIN criteria_policies p ON p.id = v.policyId WHERE v.status IN ('published', 'retired') AND v.effectiveFrom IS NOT NULL GROUP BY p.supportTypeId"
  );
  expect(rules.map(item => item.supportTypeId).sort()).toEqual(
    typesWithVersions.map(item => item.supportTypeId).sort()
  );
  for (const item of rules) {
    expect(item).toMatchObject({ rule: "submitted_at", setByUserId: null, n: 1 });
    expect(iso(item.effectiveFrom)).toBe(
      iso(typesWithVersions.find(type => type.supportTypeId === item.supportTypeId)!.first)
    );
  }

  // 0019: الطلبات المقدَّمة مثبتة بالمؤشر النشط وقت التقديم، والمسودات لا.
  for (const item of await rows<Record<string, unknown>>(
    raw,
    "SELECT requestStatus, submittedAt, versionSelectionRule, versionReferenceDate, versionPinnedAt FROM support_applications"
  )) {
    if (item.requestStatus === "draft" || item.submittedAt === null)
      expect(item).toMatchObject({
        versionSelectionRule: null,
        versionReferenceDate: null,
        versionPinnedAt: null,
      });
    else {
      expect(item.versionSelectionRule).toBe("legacy_active_pointer");
      expect(iso(item.versionReferenceDate)).toBe(iso(item.submittedAt));
      expect(iso(item.versionPinnedAt)).toBe(iso(item.submittedAt));
    }
  }
  expect(await app(data.draft)).toMatchObject({
    versionSelectionRule: null,
    versionPinnedAt: null,
  });

  // 0019: سياق المحرك للتقييمات القائمة (كلها v1)، والمهام القائمة تحجب القرار كما كانت.
  expect(
    await rows(
      raw,
      "SELECT DISTINCT engineVersion, boundaryConvention FROM application_evaluations"
    )
  ).toEqual([{ engineVersion: "1", boundaryConvention: "legacy_closed" }]);
  expect(await rows(raw, "SELECT DISTINCT blocksDecision FROM case_study_tasks")).toEqual([
    { blocksDecision: 1 },
  ]);

  // بيانات دراسة الحالة الجارية لا تُمس: المهلة وطلب الاستكمال والحدث بمفتاحه.
  expect(
    await rows(raw, "SELECT status, openKey FROM application_deadlines WHERE id = ?", [
      data.deadline,
    ])
  ).toEqual([{ status: "open", openKey: `${data.inflight}:completion` }]);
  expect(
    await rows(raw, "SELECT status FROM completion_requests WHERE applicationId = ?", [
      data.inflight,
    ])
  ).toEqual([{ status: "open" }]);
  expect(await app(data.inflight)).toMatchObject({
    requestStatus: "submitted",
    verificationStatus: "incomplete",
    state: "awaiting_documents",
    stateVersion: 2,
    awaitingRole: "applicant",
  });

  // updatedAt لم يتغير بالتعبئة (ترتيب قوائم العمل محفوظ)، وكذلك الاقتراحات والنسخ.
  for (const item of await rows<{ id: number; updatedAt: Date }>(
    raw,
    "SELECT id, updatedAt FROM support_applications"
  ))
    expect(new Date(item.updatedAt).toISOString(), `updatedAt ${item.id}`).toBe(
      before.updatedAt.get(item.id)
    );
  for (const item of await rows<{ id: number; updatedAt: Date }>(
    raw,
    "SELECT id, updatedAt FROM application_benefit_proposals"
  ))
    expect(new Date(item.updatedAt).toISOString(), `proposal ${item.id}`).toBe(
      before.proposalUpdatedAt.get(item.id)
    );
  for (const item of await rows<{ id: number; updatedAt: Date }>(
    raw,
    "SELECT id, updatedAt FROM criteria_policy_versions"
  ))
    expect(new Date(item.updatedAt).toISOString(), `version ${item.id}`).toBe(
      before.versionUpdatedAt.get(item.id)
    );

  // الحالة القديمة المشتقة وثوابت المحاور سليمة في كل صف بعد الهجرتين.
  const verification = await verifyLegacyAxes(database.db);
  expect(verification.legacyStateMismatches, "deriveLegacyState(axes) = state لكل صف").toEqual([]);
  expect(verification.invariantViolations, "صفر مخالفات للثوابت I1-I9").toEqual([]);
  expect(
    verification.mappingMismatches,
    "صفوف ما قبل الترحيل (stateVersion = 0) ما زالت مطابقة للربط"
  ).toEqual([]);

  // البنية: الجداول والقيود الفريدة والإجراءات المساعدة باقية حتى 0021.
  const tables = await rows<{ name: string }>(
    raw,
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('committees', 'committee_memberships', 'deliberation_packages', 'deliberation_rounds', 'deliberation_participants', 'deliberation_round_events', 'committee_votes', 'authority_delegations', 'sensitive_access_log', 'support_type_version_rules', 'dictionary_mappings', 'human_judgments') ORDER BY TABLE_NAME"
  );
  expect(tables).toHaveLength(12);
  const uniques = await rows<{ name: string }>(
    raw,
    "SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND NON_UNIQUE = 0 AND INDEX_NAME IN ('committee_memberships_active_uq', 'deliberation_rounds_open_key_uq', 'deliberation_rounds_app_number_uq', 'committee_votes_active_uq', 'deliberation_participants_round_user_uq', 'committees_code_uq', 'dictionary_mappings_version_field_option_uq') ORDER BY INDEX_NAME"
  );
  expect(uniques).toHaveLength(7);
  const routines = await rows<{ name: string }>(
    raw,
    "SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_NAME"
  );
  expect(routines.map(item => item.name)).toEqual([
    "migration_add_column",
    "migration_add_fk",
    "migration_add_index",
  ]);
}

describeWithMysql(
  "الهجرتان 0018 و0019 على MySQL 8 حقيقية ببيانات ما قبل الترحيل وبيانات الدراسة",
  () => {
    const databases: TestDatabase[] = [];
    afterAll(async () => {
      for (const database of databases) await database.drop();
    }, 60_000);

    it("لا حرف استفهام لاتيني في الهجرتين (mysql2 يعدّه معاملًا)، وكل ALTER ADD وفهرس وقيد يمر بالإجراءات المساعدة", () => {
      for (const statements of [statements0018, statements0019]) {
        expect(statements.join("\n")).not.toContain("?");
        for (const statement of statements) {
          const sql = statement
            .split("\n")
            .filter(line => !line.startsWith("--"))
            .join("\n")
            .trim();
          if (/^ALTER TABLE `[^`]+` ADD /.test(sql))
            throw new Error(`ALTER ADD مباشر: ${sql.slice(0, 120)}`);
          if (/^CREATE (UNIQUE )?INDEX/.test(sql))
            throw new Error(`CREATE INDEX مباشر: ${sql.slice(0, 120)}`);
          if (/^CREATE TABLE `/.test(sql))
            throw new Error(`CREATE TABLE بلا IF NOT EXISTS: ${sql.slice(0, 120)}`);
        }
      }
    });

    it(
      "فشل مفتعل في منتصف 0018 ثم تطبيق كامل، ثم فشل مفتعل في تعبئة 0019 ثم تطبيق كامل، ثم تطبيق ثالث: النتيجة نفسها، والتقييم مطابق تمامًا",
      async () => {
        const database = await createTestDatabase({
          label: "migration0018_0019",
          migrationsFolder: migrationsFolderUpTo("0016_totp_reset_marker"),
        });
        databases.push(database);
        const raw = database.raw;
        await insertPreMigrationData(raw);
        await applyMigrations(database.url, migrationsFolderUpTo("0017_workflow_axes"));
        expect(await recorded(raw)).toBe(18);
        const data = await insertThreeAData(raw);
        const before = {
          evaluation: await evaluationSnapshot(raw),
          updatedAt: new Map(
            (
              await rows<{ id: number; updatedAt: Date }>(
                raw,
                "SELECT id, updatedAt FROM support_applications"
              )
            ).map(item => [item.id, new Date(item.updatedAt).toISOString()])
          ),
          proposalUpdatedAt: new Map(
            (
              await rows<{ id: number; updatedAt: Date }>(
                raw,
                "SELECT id, updatedAt FROM application_benefit_proposals"
              )
            ).map(item => [item.id, new Date(item.updatedAt).toISOString()])
          ),
          versionUpdatedAt: new Map(
            (
              await rows<{ id: number; updatedAt: Date }>(
                raw,
                "SELECT id, updatedAt FROM criteria_policy_versions"
              )
            ).map(item => [item.id, new Date(item.updatedAt).toISOString()])
          ),
          // الثانية: محاكاة --report لنوافذ 0019 قبل الترقية.
          windowsPlan: await reportPolicyWindows(database.db),
          versionStatus: new Map(
            (
              await rows<{ id: number; status: string }>(
                raw,
                "SELECT id, status FROM criteria_policy_versions"
              )
            ).map(item => [item.id, item.status])
          ),
        };
        // عدّ --report قبل 0018، يُقارن بما أبطلته 0018 فعلًا بعد كل تطبيق.
        const report = await countLegacyReopenedProposals(database.db, new Map());
        expect(report.currentDecisionSource).toBe("column");
        expect(report.proposalIds).toEqual(
          expect.arrayContaining([data.staleProposal, data.orphanProposal])
        );
        expect(report.proposalIds).not.toContain(data.exceptionProposal);
        expect(report.proposalIds).not.toContain(data.liveProposal);
        const assertReportMatches = async () =>
          expect(
            (
              await rows<{ id: number }>(
                raw,
                "SELECT id FROM application_benefit_proposals WHERE invalidatedReason = 'legacy_reopened_decision' ORDER BY id"
              )
            ).map(item => item.id),
            "--report = ما تُبطله 0018"
          ).toEqual(report.proposalIds);
        expect(before.evaluation.byVersion.length).toBeGreaterThanOrEqual(
          Object.keys(policyTemplates).length + 10
        );
        expect(before.evaluation.byApplication.length).toBeGreaterThan(20);

        // (1) فشل في منتصف DDL لـ 0018: جزء من البنية أُنشئ ولم يُسجَّل صفها.
        const mid = Math.floor(statements0018.length / 2);
        await expect(
          applyMigrations(
            database.url,
            migrationsFolderUpTo(MIGRATION_0019, {
              sqlOverrides: { [MIGRATION_0018]: failingAfter(statements0018, mid) },
            })
          )
        ).rejects.toThrow();
        expect(await recorded(raw)).toBe(18);
        expect(
          (
            await rows(
              raw,
              "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'committees'"
            )
          ).length
        ).toBe(1);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0019)); // حتى 0019 وحدها (0020 في migration0020.integration.test.ts)
        expect(await recorded(raw)).toBe(20);
        await assertMigrated(database, data, before);
        await assertReportMatches();
        const first = await snapshot(raw);

        // (2) حذف صفي 0018 و0019، وفشل مفتعل بعد بدء تعبئة 0019: بعد LEAD وقبل تصحيح المؤشر النشط (الثانية)، أي قبل إدراج قواعد
        // الاختيار أيضًا، ثم تطبيق كامل.
        await dropLastTwo(raw);
        expect(await recorded(raw)).toBe(18);
        const ruleInsert = statements0019.findIndex(item =>
          item.includes("INSERT INTO `support_type_version_rules`")
        );
        const pointerCorrection = statements0019.findIndex(item =>
          item.includes("INNER JOIN `criteria_policy_versions` `av`")
        );
        expect(ruleInsert).toBeGreaterThan(0);
        expect(pointerCorrection).toBeGreaterThan(0);
        expect(pointerCorrection).toBeLessThan(ruleInsert);
        await expect(
          applyMigrations(
            database.url,
            migrationsFolderUpTo(MIGRATION_0019, {
              sqlOverrides: { [MIGRATION_0019]: failingAfter(statements0019, pointerCorrection) },
            })
          )
        ).rejects.toThrow();
        // صف 0018 يُثبَّت بالـ COMMIT الضمني لأول DDL في 0019؛ وصف 0019 لا يُكتب. فالعدد 19 (أو 18 إن غيّر المُهجّر ترتيب الإدراج).
        expect([18, 19]).toContain(await recorded(raw));
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0019)); // حتى 0019 وحدها (0020 في migration0020.integration.test.ts)
        expect(await recorded(raw)).toBe(20);
        await assertMigrated(database, data, before);
        await assertReportMatches();
        expect(await snapshot(raw)).toEqual(first);

        // (3) مرة ثالثة كاملة بعد حذف الصفين: لا Duplicate column، ولا تعبئة مكررة (لجنة واحدة، وقاعدة واحدة لكل منتج).
        await dropLastTwo(raw);
        await applyMigrations(database.url, migrationsFolderUpTo(MIGRATION_0019)); // حتى 0019 وحدها (0020 في migration0020.integration.test.ts)
        expect(await recorded(raw)).toBe(20);
        await assertMigrated(database, data, before);
        await assertReportMatches();
        expect(await snapshot(raw)).toEqual(first);
        // ثم كل الهجرات اللاحقة (إضافية): اختيار النسخة بالكود الحالي يعيد النشطة نفسها لكل مؤشر.
        await applyMigrations(database.url, MIGRATIONS_FOLDER);
        await assertSelectionAtLatest(database);
      },
      MIGRATION_TEST_TIMEOUT
    );
  }
);
