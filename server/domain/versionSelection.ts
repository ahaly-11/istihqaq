/**
 * اختيار نسخة السياسة بالتاريخ المرجعي في هذا الملف وحده، والمستدعون لا يتغيرون:
 *   - applicationLifecycle.activePolicyFor (T01 وT02 وصفحات القراءة) وsubmitHandler (T02 ومعه versionPin).
 *   - server/workflow/entryChecks.ts: policy_effective_at_reference_date وvalidate_against_policy (activeVersionFor) وintake_not_suspended.
 * فلا يحتاج تغيير قاعدة الاختيار إلى تعديل applications.ts ولا applicationLifecycle.ts ولا entryChecks.ts.
 *
 * policyForIntake تختار بالتاريخ المرجعي لا بالمؤشر النشط: selectVersionRule بتاريخ التقديم، ثم النسخة السارية في النافذة
 * [effectiveFrom, effectiveTo). بعد الترحيل 0019 النافذة السارية الآن هي المؤشر النشط لكل منتج له مؤشر، فلا تتغير نسخة الطلبات
 * الجديدة بالتبديل (اختبار انحدار في versionSelection.integration.test.ts). والنشر المجدول يسري في لحظته دون انتظار مهمة.
 */
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import {
  applicationDecisions,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportTypes,
  supportTypeVersionRules,
  type CriteriaPolicyVersion,
} from "../../drizzle/schema";
import type { DbOrTx } from "../db";
import type { LockedApplication, Tx } from "../workflow/contract";
import {
  DEFAULT_VERSION_SELECTION_RULE,
  effectiveDisposition,
  type VersionPin,
  type VersionSelectionRule,
} from "@shared/workflow/versioning";

/** النسخة التي يُقرأ عليها طلب جديد أو مسودة أو تقديم، مع اسم نوع الدعم (نفس شكل ActivePolicy في applicationLifecycle). */
export type IntakePolicy = { version: CriteriaPolicyVersion; supportTypeName: string };

/**
 * نتيجة اختيار النسخة للقبول (T01 وT02):
 *   ok: النسخة والتثبيت الذي يكتبه insertEvaluation مع التقييم المبدئي في T02.
 *   policy_not_effective: لا نسخة سارية للتاريخ المرجعي (أو نوع دعم مؤرشف).
 *   intake_suspended: النسخة السارية موقوف قبولها؛ تُعاد النسخة للعرض والمسودات، ولا يُقبل T02.
 */
export type IntakeSelection =
  | { ok: true; policy: IntakePolicy; pin: VersionPin }
  | { ok: false; stop: "policy_not_effective"; message: string }
  | { ok: false; stop: "intake_suspended"; message: string; policy: IntakePolicy };

export const POLICY_NOT_EFFECTIVE_MESSAGE =
  "لا يوجد معيار نشط لهذا النوع من الدعم. لا يمكن قراءة الطلب قبل نشر معيار واحد واضح له.";
export const INTAKE_SUSPENDED_MESSAGE =
  "القبول موقوف على نسخة السياسة السارية لهذا النوع من الدعم.";

/**
 * النسخ السارية للمنتج عند referenceDate: منشورة أو متقاعدة، وeffectiveFrom <= التاريخ، وeffectiveTo فارغ أو بعده (نصف مفتوح).
 * مرتبة بـ (publishedAt، id)، وحدها اثنان: النشر يضمن عدم التداخل، فأكثر من صف خطأ داخلي صريح لا اختيار صامت.
 */
async function effectiveVersionsAt(db: DbOrTx, supportTypeId: number, referenceDate: Date) {
  const rows = await db
    .select({
      version: criteriaPolicyVersions,
      supportTypeName: supportTypes.name,
      isArchived: supportTypes.isArchived,
    })
    .from(criteriaPolicyVersions)
    .innerJoin(criteriaPolicies, eq(criteriaPolicies.id, criteriaPolicyVersions.policyId))
    .innerJoin(supportTypes, eq(supportTypes.id, criteriaPolicies.supportTypeId))
    .where(
      and(
        eq(criteriaPolicies.supportTypeId, supportTypeId),
        inArray(criteriaPolicyVersions.status, ["published", "retired"]),
        lte(criteriaPolicyVersions.effectiveFrom, referenceDate),
        or(
          isNull(criteriaPolicyVersions.effectiveTo),
          gt(criteriaPolicyVersions.effectiveTo, referenceDate)
        )
      )
    )
    .orderBy(asc(criteriaPolicyVersions.publishedAt), asc(criteriaPolicyVersions.id))
    .limit(2);
  if (rows.length > 1)
    throw new Error(
      `تداخل نوافذ سريان نسختين للمنتج ${supportTypeId} عند ${referenceDate.toISOString()} (${rows.map(row => row.version.id).join("، ")})؛ النشر يمنعه، فهذا خطأ داخلي.`
    );
  return rows[0] ?? null;
}

/**
 * النسخة للقبول عند `at` (T02: لحظة التقديم بعد تطبيع المنفّذ إلى ثانية كاملة؛ T01 والقراءة: الآن). القاعدة بتاريخ التقديم دائمًا، والتاريخ
 * المرجعي للقبول هو `at` في القاعدتين: submitted_at تثبّت فورًا (pinnedAt = at)، وcompleted_at مؤقتة (pinnedAt = null) حتى أول اكتمال
 * للتحقق (versionPinOnCompletion). نوع الدعم المؤرشف لا يقبل طلبًا، ووقف القبول يُفحص عند `at`.
 */
export async function policyForIntake(
  db: DbOrTx,
  input: { supportTypeId: number; at: Date }
): Promise<IntakeSelection> {
  const rule = await selectVersionRule(db, {
    supportTypeId: input.supportTypeId,
    submittedAt: input.at,
  });
  const row = await effectiveVersionsAt(db, input.supportTypeId, input.at);
  if (!row || row.isArchived)
    return { ok: false, stop: "policy_not_effective", message: POLICY_NOT_EFFECTIVE_MESSAGE };
  const policy: IntakePolicy = { version: row.version, supportTypeName: row.supportTypeName };
  if (isIntakeSuspended(row.version, input.at))
    return { ok: false, stop: "intake_suspended", message: INTAKE_SUSPENDED_MESSAGE, policy };
  return {
    ok: true,
    policy,
    pin: { rule, referenceDate: input.at, pinnedAt: rule === "submitted_at" ? input.at : null },
  };
}

/** وقف القبول (criteria.suspendIntake): intakeSuspendedAt مضبوط وليس في المستقبل. */
export function isIntakeSuspended(
  version: Pick<CriteriaPolicyVersion, "intakeSuspendedAt">,
  at: Date
): boolean {
  return Boolean(version.intakeSuspendedAt && version.intakeSuspendedAt.getTime() <= at.getTime());
}

/** هل ثُبّتت نسخة الطلب؟ (فحص الدخول version_pinned في T14: لا تصويت قبل التثبيت لقاعدة completed_at.) */
export const isVersionPinned = (app: {
  versionPinnedAt: Date | null;
  selectedPolicyVersionId: number | null;
}): boolean => app.versionPinnedAt !== null && app.selectedPolicyVersionId !== null;

/**
 * قاعدة الاختيار السارية للمنتج بتاريخ التقديم دائمًا (ثابت لحظة T02، فلا تداخل ولا فراغ بين قاعدتين للطلب نفسه).
 * منتج بلا صف: DEFAULT_VERSION_SELECTION_RULE (المعتمد: تاريخ التقديم).
 */
export async function selectVersionRule(
  db: DbOrTx,
  input: { supportTypeId: number; submittedAt: Date }
): Promise<VersionSelectionRule> {
  const rows = await db
    .select({ rule: supportTypeVersionRules.rule })
    .from(supportTypeVersionRules)
    .where(
      and(
        eq(supportTypeVersionRules.supportTypeId, input.supportTypeId),
        lte(supportTypeVersionRules.effectiveFrom, input.submittedAt),
        or(
          isNull(supportTypeVersionRules.effectiveTo),
          gt(supportTypeVersionRules.effectiveTo, input.submittedAt)
        )
      )
    )
    .orderBy(desc(supportTypeVersionRules.effectiveFrom), desc(supportTypeVersionRules.id))
    .limit(1);
  return rows[0]?.rule ?? DEFAULT_VERSION_SELECTION_RULE;
}

/**
 * النسخة السارية للمنتج عند referenceDate: منشورة أو متقاعدة، وeffectiveFrom <= التاريخ، وeffectiveTo فارغ أو بعده (نصف مفتوح).
 * النشر يضمن عدم التداخل، فيُتوقع صف واحد أو لا شيء؛ أكثر من صف خطأ داخلي صريح. النسخة الموقوف قبولها تعطي intake_suspended.
 */
export async function selectPolicyVersion(
  db: DbOrTx,
  input: { supportTypeId: number; referenceDate: Date }
): Promise<{ versionId: number } | { stop: "policy_not_effective" | "intake_suspended" }> {
  const row = await effectiveVersionsAt(db, input.supportTypeId, input.referenceDate);
  if (!row) return { stop: "policy_not_effective" };
  if (isIntakeSuspended(row.version, input.referenceDate)) return { stop: "intake_suspended" };
  return { versionId: row.version.id };
}

/** تثبيت قاعدة completed_at: VersionPin (لـ insertEvaluation.versionPin) ومعه النسخة المختارة بتاريخ الاكتمال، وهل تغيّرت عن المؤقتة. */
export type CompletionVersionPin = VersionPin & { versionId: number; versionChanged: boolean };

/**
 * قاعدة completed_at: عند أول وصول للتحقق إلى complete تُختار النسخة السارية لحظة `now` وتُثبَّت. تستدعيها معالجات T11 وT12 قبل التقييم، فتقيّم على pin.versionId، وتكتب selectedPolicyVersionId = pin.versionId في applicationColumns
 * وتمرر الـ pin إلى insertEvaluation.versionPin (changeKind = version_reselected إن versionChanged).
 * null: لا شيء يُثبَّت الآن، لأحد ثلاثة أسباب:
 *   - النسخة مثبتة من قبل (versionPinnedAt).
 *   - قاعدة الطلب ليست completed_at.
 *   - لا نسخة سارية في `now`: يبقى الطلب مؤقتًا فيرفض T14 بـ version_not_pinned، ولا يُثبَّت على نسخة لم تسرِ في تاريخه.
 * وقف القبول لا يمنع التثبيت: الطلب قائم. ومصيره يطبقه versionTransitionOf أدناه وserver/workflow/versionMove.ts: مع «تُعاد الدراسة»
 * ينتظر الطلب النسخة التالية ثم ينتقل إليها، ومع «تستمر» يكمل على نسخته.
 */
export async function versionPinOnCompletion(
  tx: Tx,
  app: Pick<
    LockedApplication,
    "supportTypeId" | "selectedPolicyVersionId" | "versionPinnedAt" | "versionSelectionRule"
  >,
  now: Date
): Promise<CompletionVersionPin | null> {
  if (app.versionPinnedAt !== null || app.versionSelectionRule !== "completed_at") return null;
  const row = await effectiveVersionsAt(tx, app.supportTypeId, now);
  if (!row) return null;
  return {
    rule: "completed_at",
    referenceDate: now,
    pinnedAt: now,
    versionId: row.version.id,
    versionChanged: row.version.id !== app.selectedPolicyVersionId,
  };
}

/**
 * نسخة التقييم لمعالجَي T11 وT12 تحت قاعدة completed_at. يستدعيها المعالج قبل التقييم
 *  - candidate = versionPinOnCompletion(now): النسخة السارية الآن لطلب لم يُثبَّت بعد. فيقيّم المعالج عليها (لا على المؤقتة إن تغيّرت)،
 *    لأن التحقق إن اكتمل بهذه الخطوة فتاريخ الاكتمال هو `now` ونسخته هي نسخة التثبيت.
 *  - بعد التقييم: completionPinAfterStep يعطي VersionPin لـ insertEvaluation. اكتمل التحقق = تثبيت (pinnedAt = now)؛ وإلا يبقى المرجع
 *    مؤقتًا (pinnedAt = null) ويُحدَّث إلى `now` ونسختها، وحتى ذلك الحين يبقى selectedPolicyVersionId مؤقتًا.
 * null: لا تغيير (مثبتة من قبل، أو قاعدة submitted_at، أو لا نسخة سارية الآن فيرفض T14 بـ version_not_pinned).
 */
export async function versionForCompletionStep(
  tx: Tx,
  app: Pick<
    LockedApplication,
    "supportTypeId" | "selectedPolicyVersionId" | "versionPinnedAt" | "versionSelectionRule"
  >,
  now: Date
): Promise<{ candidate: CompletionVersionPin | null; version: CriteriaPolicyVersion | null }> {
  const candidate = await versionPinOnCompletion(tx, app, now);
  const versionId = candidate?.versionId ?? app.selectedPolicyVersionId;
  if (!versionId) return { candidate, version: null };
  const rows = await tx
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, versionId))
    .limit(1);
  return { candidate, version: rows[0] ?? null };
}

/** VersionPin بعد خطوة T11 أو T12: تثبيت إن اكتمل التحقق بها، وإلا مرجع مؤقت محدَّث. null بلا candidate. */
export function completionPinAfterStep(
  candidate: CompletionVersionPin | null,
  verificationComplete: boolean
): VersionPin | null {
  if (!candidate) return null;
  return {
    rule: candidate.rule,
    referenceDate: candidate.referenceDate,
    pinnedAt: verificationComplete ? candidate.pinnedAt : null,
  };
}

// ── «مصير الطلبات القائمة» فعلي عند إيقاف القبول (server/workflow/versionMove.ts). ──

/** حالات الطلب التي يشملها النقل: مقدَّم أو مغلق إداريًا (يُستأنف بعده على النسخة الجديدة). المسودة والمسحوب والمحسوم لا تُلمس. */
export const VERSION_MOVE_REQUEST_STATUSES = ["submitted", "administratively_closed"] as const;

/** هل صدر في الطلب قرار نهائي مرة (أي صف قرار نتيجته غير «طلب معلومات إضافية»)؟ ولو أُعيد فتحه أو عليه اعتراض: لا يُنقل. */
export async function hasFinalDecisionRow(db: DbOrTx, applicationId: number): Promise<boolean> {
  const rows = await db
    .select({ id: applicationDecisions.id })
    .from(applicationDecisions)
    .where(
      and(
        eq(applicationDecisions.applicationId, applicationId),
        ne(applicationDecisions.result, "more_information")
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** نسخة موقوف قبولها بمصير «تُعاد الدراسة على النسخة التالية» (المحفوظ أو الافتراضي) عند `at`. */
export const isReassessSuspended = (
  version: Pick<CriteriaPolicyVersion, "intakeSuspendedAt" | "existingFilesDisposition">,
  at: Date
): boolean =>
  isIntakeSuspended(version, at) && effectiveDisposition(version) === "reassess_on_successor";

async function supportTypeOfVersion(db: DbOrTx, policyId: number): Promise<number | null> {
  const rows = await db
    .select({ supportTypeId: criteriaPolicies.supportTypeId })
    .from(criteriaPolicies)
    .where(eq(criteriaPolicies.id, policyId))
    .limit(1);
  return rows[0]?.supportTypeId ?? null;
}

/**
 * النسخة التالية لنسخة V عند `now`: النسخة السارية الآن للمنتج نفسه إن كانت غير V (فنافذة V انتهت: النشر يكتب نهايتها عند بداية التالية).
 * المجدولة لا تُعد تالية قبل موعد سريانها (لا يُقرأ الطلب بشروط لم تسرِ). وقاعدة السلسلة: التالية الموقوفة هي أيضًا بمصير «تُعاد»
 * لا يُنقل إليها، فينتظر الطلب ما بعدها. null: لا نسخة تالية صالحة الآن.
 */
export async function successorVersionFor(
  db: DbOrTx,
  version: Pick<CriteriaPolicyVersion, "id" | "policyId">,
  now: Date
): Promise<CriteriaPolicyVersion | null> {
  const supportTypeId = await supportTypeOfVersion(db, version.policyId);
  if (supportTypeId === null) return null;
  const row = await effectiveVersionsAt(db, supportTypeId, now);
  if (!row || row.version.id === version.id || row.isArchived) return null;
  if (isReassessSuspended(row.version, now)) return null;
  return row.version;
}

/**
 * حالة الطلب من «مصير الطلبات القائمة» (مشتقة بلا عمود):
 *  - none: نسخته غير موقوفة، أو موقوفة بمصير «تستمر»، أو صدر فيه قرار نهائي، أو حالته خارج النقل.
 *  - waiting: نسخته موقوفة بمصير «تُعاد» ولا نسخة تالية سارية بعد؛ يستمر جمع الوقائع، وتتوقف الإحالة والتصويت والقرار.
 *  - move_pending: سرت النسخة التالية ولم يُنقل بعد؛ تنقله المهمة move_to_successor_version (أو النشر الفوري).
 * lock: يقرأ صف النسخة بقفل مشترك (المعالج والفحص تحت قفل الطلب)، فلا يقع إيقاف أو استئناف بين القراءة والكتابة.
 * وبعد الاستئناف (resumeIntake يمسح الإيقاف والمصير) تعود none، ولا يُعاد طلب نُقل إلى نسخته الأولى.
 */
export type VersionTransitionState =
  | { kind: "none" }
  | { kind: "waiting"; fromVersion: CriteriaPolicyVersion }
  | { kind: "move_pending"; fromVersion: CriteriaPolicyVersion; successor: CriteriaPolicyVersion };
export async function versionTransitionOf(
  db: DbOrTx,
  app: { id: number; selectedPolicyVersionId: number | null; requestStatus: string },
  now: Date,
  options: { lock?: boolean } = {}
): Promise<VersionTransitionState> {
  if (
    !app.selectedPolicyVersionId ||
    !(VERSION_MOVE_REQUEST_STATUSES as readonly string[]).includes(app.requestStatus)
  )
    return { kind: "none" };
  const query = db
    .select()
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, app.selectedPolicyVersionId))
    .limit(1);
  const fromVersion = (options.lock ? await query.for("share") : await query)[0];
  if (!fromVersion || !isReassessSuspended(fromVersion, now)) return { kind: "none" };
  if (await hasFinalDecisionRow(db, app.id)) return { kind: "none" };
  const successor = await successorVersionFor(db, fromVersion, now);
  return successor
    ? { kind: "move_pending", fromVersion, successor }
    : { kind: "waiting", fromVersion };
}

/**
 * للقراءة الجماعية (قوائم المتقدم وصفحته): معرّفات الطلبات التي تنتظر النسخة الجديدة أو ينتقل إليها (waiting أو move_pending)، فتظهر للمتقدم
 * عبارة الانتظار. استعلامان مهما كثرت الطلبات.
 */
export async function awaitingNewVersionIds(
  db: DbOrTx,
  rows: ReadonlyArray<{
    id: number;
    selectedPolicyVersionId: number | null;
    requestStatus: string;
  }>,
  now: Date
): Promise<Set<number>> {
  const candidates = rows.filter(
    row =>
      row.selectedPolicyVersionId &&
      (VERSION_MOVE_REQUEST_STATUSES as readonly string[]).includes(row.requestStatus)
  );
  if (!candidates.length) return new Set();
  const versionIds = Array.from(
    new Set(candidates.map(row => row.selectedPolicyVersionId as number))
  );
  const versions = await db
    .select({
      id: criteriaPolicyVersions.id,
      intakeSuspendedAt: criteriaPolicyVersions.intakeSuspendedAt,
      existingFilesDisposition: criteriaPolicyVersions.existingFilesDisposition,
    })
    .from(criteriaPolicyVersions)
    .where(inArray(criteriaPolicyVersions.id, versionIds));
  const reassess = new Set(
    versions.filter(version => isReassessSuspended(version, now)).map(version => version.id)
  );
  const affected = candidates.filter(row => reassess.has(row.selectedPolicyVersionId as number));
  if (!affected.length) return new Set();
  const decided = await db
    .select({ applicationId: applicationDecisions.applicationId })
    .from(applicationDecisions)
    .where(
      and(
        inArray(
          applicationDecisions.applicationId,
          affected.map(row => row.id)
        ),
        ne(applicationDecisions.result, "more_information")
      )
    );
  const decidedIds = new Set(decided.map(row => row.applicationId));
  return new Set(affected.filter(row => !decidedIds.has(row.id)).map(row => row.id));
}

const RULE_EFFECT_EVIDENCE = /^rule-effect:(\d+):/;
/**
 * الأدلة التي تحسب في حواجب الدراسة لنسخة الطلب الحالية. الدليل المطلوب الذي لم يصل بعد (requested) وأنشأته شروط نسخة أخرى
 * (externalReference = rule-effect:{نسخة أخرى}:…) لا يحجب: لا تطلبه شروط النسخة التي يُقرأ عليها الطلب الآن (بعد نقله إلى النسخة التالية).
 * والدليل المستلم أو المتحقق منه أو المتعارض يبقى كما هو، فهو واقعة لا شرط. لا حالة «ملغى» للأدلة، فيُرشَّح عند القراءة.
 */
export function currentVersionEvidence<
  T extends { state: string; externalReference?: string | null },
>(rows: readonly T[], versionId: number | null | undefined): T[] {
  if (!versionId) return [...rows];
  return rows.filter(row => {
    if (row.state !== "requested") return true;
    const match = RULE_EFFECT_EVIDENCE.exec(row.externalReference ?? "");
    return !match || Number(match[1]) === versionId;
  });
}
