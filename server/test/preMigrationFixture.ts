/**
 * بيانات ما قبل 0017 التمثيلية لاختبار الترحيل 0017 (ولسكربت workflow-axes --report/--verify على قاعدة تجريبية)
 * طلب في كل حالة قديمة (ومعها exception_review وcommittee_voting)، وقرارات وإعادة فتح، واقتراحات منفعة واعتمادات،
 * وأحداث ومرفقات وإشعارات، ومهام بمفتاح أثر مكرر. تُدرج بعبارات SQL خام لأن مخطط 0016 لا يحوي أعمدة 0017.
 */
import type mysql from "mysql2/promise";
import type { PreMigrationApplicationState } from "@shared/workflow/legacyState";

export type Scenario = { key: string; state: PreMigrationApplicationState };
export const SCENARIOS: Scenario[] = [
  { key: "draft_plain", state: "draft" },
  { key: "draft_submitted", state: "draft" },
  { key: "submitted", state: "submitted" },
  { key: "awaiting_docs", state: "awaiting_documents" },
  { key: "awaiting_more_info", state: "awaiting_documents" },
  { key: "under_review", state: "under_review" },
  { key: "under_review_reopened", state: "under_review" },
  { key: "ready", state: "ready_for_committee" },
  { key: "committee_voting", state: "committee_voting" },
  { key: "exception_review", state: "exception_review" },
  { key: "approved_no_proposal", state: "approved" },
  { key: "approved_proposed", state: "approved" },
  { key: "approved_under_approval", state: "approved" },
  { key: "approved_granted", state: "approved" },
  { key: "approved_dual_off", state: "approved" },
  { key: "rejected_after_reopen", state: "rejected" },
  { key: "rejected", state: "rejected" },
  { key: "ineligible", state: "ineligible" },
  { key: "closed", state: "closed" },
];

async function exec(raw: mysql.Pool, query: string, values: unknown[] = []) {
  const [result] = await raw.query(query, values);
  return result as mysql.ResultSetHeader;
}

/** صفوف ما قبل 0017 بعبارات SQL خام: مخطط 0016 لا يحوي أعمدة 0017، فلا تصلح إدراجات drizzle بالمخطط الجديد. */
export async function insertPreMigrationData(raw: mysql.Pool) {
  const user = async (key: string, role: "applicant" | "staff") =>
    (
      await exec(raw, "INSERT INTO users (openId, name, role) VALUES (?, ?, ?)", [
        `mig_${key}`,
        `حساب ${key}`,
        role,
      ])
    ).insertId;
  const applicant = await user("applicant", "applicant");
  const researcher = await user("researcher", "staff");
  const chair = await user("chair", "staff");
  const authority1 = await user("authority1", "staff");
  const authority2 = await user("authority2", "staff");
  const type = (
    await exec(raw, "INSERT INTO support_types (code, name) VALUES ('mig_type', 'نوع ترحيل')")
  ).insertId;
  const policy = (
    await exec(
      raw,
      "INSERT INTO criteria_policies (supportTypeId, name) VALUES (?, 'سياسة ترحيل')",
      [type]
    )
  ).insertId;
  const version = async (number: number) =>
    (
      await exec(
        raw,
        "INSERT INTO criteria_policy_versions (policyId, versionNumber, status, fieldSchema, ruleSchema, explanationSchema, publishedAt, effectiveFrom) VALUES (?, ?, 'published', '{}', '{}', '{}', now(), now())",
        [policy, number]
      )
    ).insertId;
  const v1 = await version(1);
  const v2 = await version(2);
  const ruleDual = (
    await exec(
      raw,
      "INSERT INTO benefit_rules (policyVersionId, benefitType, formulaSchema, dualApprovalRequired) VALUES (?, 'caseworker_proposal', '{}', 1)",
      [v1]
    )
  ).insertId;
  const ruleSingle = (
    await exec(
      raw,
      "INSERT INTO benefit_rules (policyVersionId, benefitType, formulaSchema, dualApprovalRequired) VALUES (?, 'caseworker_proposal', '{}', 0)",
      [v2]
    )
  ).insertId;

  const ids = new Map<string, number>();
  const old = "2026-09-01 10:00:00";
  for (let index = 0; index < SCENARIOS.length; index++) {
    const scenario = SCENARIOS[index];
    const policyVersion = scenario.key === "approved_dual_off" ? v2 : v1;
    const created = await exec(
      raw,
      "INSERT INTO support_applications (referenceCode, applicantUserId, supportTypeId, state, selectedPolicyVersionId, applicantData, assignedCaseWorkerId, submittedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)",
      [
        `MIG-${index}`,
        applicant,
        type,
        scenario.state,
        policyVersion,
        scenario.state === "draft" || scenario.state === "submitted" ? null : researcher,
        scenario.state === "draft" ? null : old,
        old,
        `2026-09-02 08:00:${String(index).padStart(2, "0")}`,
      ]
    );
    ids.set(scenario.key, created.insertId);
  }
  const app = (key: string) => ids.get(key)!;
  const evaluation = (key: string, outcome: string, preliminary: 0 | 1, at: string) =>
    exec(
      raw,
      "INSERT INTO application_evaluations (applicationId, policyVersionId, dataSnapshot, factorResults, totalScore, outcome, explanation, isPreliminary, createdAt) VALUES (?, ?, '{}', '[]', 50, ?, 'تقييم', ?, ?)",
      [app(key), key === "approved_dual_off" ? v2 : v1, outcome, preliminary, at]
    );
  const decision = async (key: string, result: string) =>
    (
      await exec(
        raw,
        "INSERT INTO application_decisions (applicationId, policyVersionId, result, decisionReason, decidedByUserId) VALUES (?, ?, ?, 'سبب القرار', ?)",
        [app(key), key === "approved_dual_off" ? v2 : v1, result, chair]
      )
    ).insertId;
  const event = (key: string, eventType: string) =>
    exec(
      raw,
      "INSERT INTO application_events (applicationId, actorUserId, eventType, message) VALUES (?, ?, ?, 'ملاحظة داخلية للموظف')",
      [app(key), researcher, eventType]
    );
  const proposal = async (key: string, status: string, rule: number) =>
    (
      await exec(
        raw,
        "INSERT INTO application_benefit_proposals (applicationId, policyVersionId, benefitRuleId, status, rationale, createdByUserId) VALUES (?, ?, ?, ?, 'مبرر', ?)",
        [app(key), rule === ruleSingle ? v2 : v1, rule, status, researcher]
      )
    ).insertId;
  const approve = (proposalId: number, order: number, by: number) =>
    exec(
      raw,
      "INSERT INTO benefit_proposal_approvals (proposalId, approvalOrder, approvedByUserId, note) VALUES (?, ?, ?, 'اعتماد')",
      [proposalId, order, by]
    );

  // التقييمات: مبدئي لكل مقدَّم، ونهائيات بنتائج مختلفة (آخرها بالمعرّف يحدد الأهلية، وأقدمها يحدد completedAt).
  for (const scenario of SCENARIOS.filter(item => item.state !== "draft"))
    await evaluation(scenario.key, "needs_review", 1, "2026-09-01 10:00:00");
  await evaluation("awaiting_docs", "incomplete", 0, "2026-09-01 11:00:00");
  await evaluation("awaiting_more_info", "needs_review", 0, "2026-09-01 11:00:00");
  await evaluation("under_review", "needs_review", 0, "2026-09-01 11:00:00");
  await evaluation("under_review_reopened", "eligible", 0, "2026-09-01 11:00:00");
  await evaluation("ready", "needs_review", 0, "2026-09-01 11:00:00");
  await evaluation("ready", "eligible", 0, "2026-09-01 12:00:00");
  await evaluation("committee_voting", "eligible", 0, "2026-09-01 11:00:00");
  await evaluation("exception_review", "needs_review", 0, "2026-09-01 11:00:00");
  for (const key of [
    "approved_no_proposal",
    "approved_proposed",
    "approved_under_approval",
    "approved_granted",
    "approved_dual_off",
  ])
    await evaluation(key, "eligible", 0, "2026-09-01 11:30:00");
  await evaluation("rejected_after_reopen", "eligible", 0, "2026-09-01 11:00:00");
  await evaluation("rejected_after_reopen", "ineligible", 0, "2026-09-03 09:00:00");
  await evaluation("rejected", "ineligible", 0, "2026-09-01 11:00:00");
  await evaluation("ineligible", "ineligible", 0, "2026-09-01 11:00:00");
  await evaluation("closed", "incomplete", 0, "2026-09-01 11:00:00");

  // القرارات وإعادة الفتح.
  await decision("awaiting_more_info", "more_information");
  const reopenedDecision = await decision("under_review_reopened", "approved");
  await exec(
    raw,
    "INSERT INTO application_decision_reopenings (applicationId, originalDecisionId, requestReason, status, requestedByUserId, reopenedByUserId) VALUES (?, ?, 'واقعة جديدة موثقة تستوجب الدراسة', 'open', ?, ?)",
    [app("under_review_reopened"), reopenedDecision, authority1, authority1]
  );
  for (const key of [
    "approved_no_proposal",
    "approved_proposed",
    "approved_under_approval",
    "approved_granted",
    "approved_dual_off",
  ])
    await decision(key, "approved");
  const firstDecision = await decision("rejected_after_reopen", "approved");
  await exec(
    raw,
    "INSERT INTO application_decision_reopenings (applicationId, originalDecisionId, requestReason, status, requestedByUserId, reopenedByUserId, closedAt) VALUES (?, ?, 'خطأ موثق في القرار السابق', 'closed', ?, ?, now())",
    [app("rejected_after_reopen"), firstDecision, authority1, authority1]
  );
  await decision("rejected_after_reopen", "rejected");
  await decision("rejected", "rejected");
  await decision("ineligible", "ineligible");

  // المنافع: لا تمنح المنحة لطلب أُعيد فتحه (ليس approved)، والمعتمدة باعتمادين، وقيد الاعتماد باعتماد واحد، وبلا اعتماد ثنائي.
  const reopenedProposal = await proposal("under_review_reopened", "approved", ruleDual);
  await approve(reopenedProposal, 1, authority1);
  await approve(reopenedProposal, 2, authority2);
  await proposal("approved_proposed", "proposed", ruleDual);
  await approve(await proposal("approved_under_approval", "approved", ruleDual), 1, authority1);
  await proposal("approved_granted", "rejected", ruleDual);
  const granted = await proposal("approved_granted", "approved", ruleDual);
  await approve(granted, 1, authority1);
  await approve(granted, 2, authority2);
  await proposal("approved_dual_off", "approved", ruleSingle);

  // الأحداث والمرفقات والإشعارات.
  for (const scenario of SCENARIOS.filter(item => item.state !== "draft"))
    await event(scenario.key, "submitted");
  await event("draft_submitted", "submitted");
  await exec(
    raw,
    "INSERT INTO application_documents (applicationId, documentType, originalFilename, storageKey, storageUrl, mimeType, sizeBytes, uploadedByUserId) VALUES (?, 'identity', 'هوية.pdf', 'k', '/files/k', 'application/pdf', 10, ?)",
    [app("draft_submitted"), applicant]
  );
  await event("rejected", "decision_recorded");
  await event("under_review", "verified_data_updated");
  await exec(
    raw,
    "INSERT INTO user_notifications (recipientUserId, applicationId, title, body, createdAt) VALUES (?, ?, 'عنوان', 'متن', '2026-09-01 12:00:00')",
    [applicant, app("submitted")]
  );

  // مهام بمفتاح أثر مكرر لاختبار إزالة التكرار قبل القيد الفريد.
  const evidenceKey = "rule-effect:1:monthlyIncome:evidence_request";
  const evidence = (
    await exec(
      raw,
      "INSERT INTO application_evidence (applicationId, evidenceType, title, externalReference, state) VALUES (?, 'policy_effect', 'دليل', ?, 'requested')",
      [app("under_review"), evidenceKey]
    )
  ).insertId;
  const otherEvidence = (
    await exec(
      raw,
      "INSERT INTO application_evidence (applicationId, evidenceType, title, externalReference, state) VALUES (?, 'policy_effect', 'دليل آخر', 'rule-effect:1:age:evidence_request', 'requested')",
      [app("under_review")]
    )
  ).insertId;
  const task = async (evidenceId: number, title: string) =>
    (
      await exec(
        raw,
        "INSERT INTO case_study_tasks (applicationId, evidenceId, taskType, title, instructions, createdByUserId) VALUES (?, ?, 'evidence_request', ?, 'تعليمات', ?)",
        [app("under_review"), evidenceId, title, researcher]
      )
    ).insertId;
  const keptTask = await task(evidence, "تحقق مطلوب: الدخل");
  const duplicateTask = await task(evidence, "تحقق مطلوب: الدخل (مكرر)");
  const otherTask = await task(otherEvidence, "تحقق مطلوب: العمر");
  return {
    ids,
    tasks: { keptTask, duplicateTask, otherTask, evidenceKey },
    decisions: { reopenedDecision },
  };
}
