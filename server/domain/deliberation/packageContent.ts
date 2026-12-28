/**
 * محتوى الحزمة المجمّدة من حالة الطلب.
 *
 * مكان واحد يبني محتوى الحزمة، فيستورده:
 *  - معالج T13 (refer_to_committee): buildPackageContent ثم packageContentHash (packageHash.ts) ثم الإدراج.
 *  - assessDataChange (dataChanged.ts): currentPackageComparable ثم isMaterialChange (materialChange.ts).
 * فلا يختلف ترتيب الحقول ولا تنسيق الأرقام بين التجميد والمقارنة، فلا يصير كل تغيير «جوهريًا»، ولا يفوت تغيّر حالة دليل في الحزمة.
 * واختبار العقد: بناء الحزمة ثم المقارنة بلا تغيير في البيانات يعطي material = false.
 *
 * مصدر بيانات التقييم: التقييم في الحزمة هو آخر تقييم ملتزم عند T13 (evaluation.dataRevision === app.dataRevision)، وكتبه إما
 * T12 apply_policy على الحقائق المعتمدة (policyDataFromFacts) وإما T11 record_verification على verifiedData. وإعادة التقييم في
 * assessDataChange تستعمل المصدر نفسه الذي كتب تقييم الحزمة (packageEvaluationSource: من حدث التقييم application_events.evaluationId)،
 * على نسخة الحزمة (package.policyVersionId)، بالمرحلة "review". فلا يُقارن تقييم الحقائق بتقييم verifiedData.
 */
import { asc, desc, eq } from "drizzle-orm";
import {
  applicationEvents,
  applicationFacts,
  criteriaPolicyVersions,
  type DeliberationPackage,
} from "../../../drizzle/schema";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import { evaluateEligibility, type EligibilityRuleSchema } from "../../rulesEngine";
import { policyDataFromFacts } from "../caseworkWorkflow";
import type { LockedApplication, Tx } from "../../workflow/contract";
import { evaluationInstantOf, loadConditionContext } from "../../workflow/conditionContext";
import { loadHouseholdContext, withHouseholdData } from "../../workflow/householdContext";
import { loadPackageBody } from "./packageHash";
import type { PackageHouseholdSummary, PackageItemSummary } from "@shared/workflow/household";

/**
 * المحتوى الذي تُحسب منه البصمة (packageContentHash في packageHash.ts، يعيد تصدير هذا النوع). الأعمدة نفسها في deliberation_packages.
 * المبالغ نصوص بخانتين عشريتين كما يعيدها عمود decimal(12,2) ("1500.00")، أو null.
 */
export type PackageContent = {
  applicationId: number;
  policyVersionId: number;
  evaluationId: number;
  dataRevision: number;
  /** الحقائق المعتمدة: المفتاح والقيمة وحالة الدليل والفترة. */
  factsSnapshot: unknown;
  /** معرّف الدليل ونوعه وحالته فقط. */
  evidenceSummary: unknown;
  /** معرّف المرفق ونوعه وحالة تحققه وcommitteeViewable. بلا روابط. */
  documentSummary: unknown;
  recommendationText: string;
  recommendedAmount: string | null;
  tableAmount: string | null;
  /** {type: string} أو null: نوع المستلم فقط. */
  recipientSummary: unknown;
  /**
   * البنود غير المزالة بترتيب id (بلا أعمدة القرار)، وأعداد الأسرة. المفتاح يُحذف إن كان فارغًا أو غائبًا، فلا تتغير
   * بصمة أي حزمة قائمة. العمودان itemsSummary وhouseholdSummary في deliberation_packages.
   */
  items?: PackageItemSummary[];
  household?: PackageHouseholdSummary;
};
/** ما يتغير مع بيانات الطلب في الحزمة (بلا المعرّفات ورقم المراجعة). */
export type PackageBody = Omit<
  PackageContent,
  "applicationId" | "dataRevision" | "evaluationId" | "policyVersionId"
>;
/**
 * التقييم كما يُقارن: totalScore نص بخانتين كعمود decimal(10,2)، أو null. outputs لمقارنة التصنيف: يقرؤه
 * packageEvaluationView في dataChanged.ts للتقييم المجمّد، ويمرره currentPackageComparable لإعادة التقييم. evaluationView لا تضعه.
 */
export type PackageEvaluationView = {
  outcome: string;
  totalScore: string | null;
  factorResults: unknown;
  outputs?: unknown;
};
/** الوسيط الثاني لـ isMaterialChange (materialChange.ts). */
export type PackageComparable = PackageBody & { evaluation: PackageEvaluationView };
/** التقييم الذي تُبنى عليه الحزمة: المحفوظ في T13، أو إعادة التقييم في الذاكرة في assessDataChange. outputs لناتج v2 أو null. */
export type PackageEvaluationBasis = PackageEvaluationView & {
  policyVersionId: number;
  outputs: unknown | null;
};
/** ما يدخله الباحث في T13، ويُنسخ كما هو من الحزمة القائمة عند المقارنة. */
export type PackageRecommendation = {
  recommendationText: string;
  recommendedAmount: string | null;
  recipientType: string | null;
};
export type PackageEvaluationSource = "facts" | "verified_data";
type PackageApplication = Pick<
  LockedApplication,
  "id" | "dataRevision" | "applicantData" | "verifiedData" | "householdId"
>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** تنسيق المجموع كعمود decimal(10,2): 47 و"47" و"47.00" كلها "47.00". */
export function normalizeScore(value: number | string | null | undefined): string | null {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number.toFixed(2) : null;
}
/** التقييم المحفوظ أو المحسوب بالشكل الذي يُقارن به. */
export function evaluationView(evaluation: {
  outcome: string;
  totalScore: number | string | null;
  factorResults?: unknown;
  factors?: unknown;
}): PackageEvaluationView {
  return {
    outcome: evaluation.outcome,
    totalScore: normalizeScore(evaluation.totalScore),
    factorResults: evaluation.factorResults ?? evaluation.factors ?? [],
  };
}

/**
 * من كتب تقييم الحزمة: T12 (apply_policy على الحقائق) أو غيره (verifiedData). من أول حدث يحمل evaluationId، وهو حدث الكتابة نفسه؛
 * فأحداث لاحقة تشير إلى التقييم نفسه (T13 refer_to_committee يحمل evaluationId الحزمة) لا تغيّر المصدر. الترتيب تصاعدي:
 * لو كان تنازليًا لصار مصدر كل حزمة بعد T13 «verifiedData»، فيُقارن تقييم الحقائق بتقييم البيانات القديمة ولا يُرى أي تغيير جوهري في الحقائق.
 */
export async function packageEvaluationSource(
  tx: Tx,
  evaluationId: number
): Promise<PackageEvaluationSource> {
  const rows = await tx
    .select({
      transitionKey: applicationEvents.transitionKey,
      eventType: applicationEvents.eventType,
    })
    .from(applicationEvents)
    .where(eq(applicationEvents.evaluationId, evaluationId))
    .orderBy(asc(applicationEvents.id))
    .limit(1);
  const event = rows[0];
  return event &&
    (event.transitionKey === "apply_policy" || event.eventType === "casework_policy_applied")
    ? "facts"
    : "verified_data";
}

/** بيانات التقييم من المصدر: الحقائق المعتمدة فوق applicantData (كما في T12)، أو verifiedData ثم applicantData (كما في T11). */
export async function packageEvaluationInput(
  tx: Tx,
  app: PackageApplication,
  source: PackageEvaluationSource
): Promise<Record<string, unknown>> {
  if (source === "verified_data") return { ...record(app.verifiedData ?? app.applicantData) };
  const facts = await tx
    .select()
    .from(applicationFacts)
    .where(eq(applicationFacts.applicationId, app.id))
    .orderBy(desc(applicationFacts.recordedAt));
  return policyDataFromFacts(record(app.applicantData), facts);
}

/** إعادة تقييم في الذاكرة دون حفظ، على نسخة الحزمة وبمصدر تقييمها. */
/**
 * householdAsOf: لحظة سياق الأسرة. assessDataChange يمرر لحظة التغيير (request.now) فيُرى فرد أُضيف أو أُنهي بعد تقييم الحزمة
 * وبلا تمرير: لحظة تقييم الحزمة. سياق الشروط يبقى بلحظة تقييم الحزمة دائمًا.
 */
export async function reevaluateForPackage(
  tx: Tx,
  app: PackageApplication,
  pkg: Pick<DeliberationPackage, "policyVersionId" | "evaluationId">,
  options: { householdAsOf?: Date | null } = {}
): Promise<PackageEvaluationBasis> {
  const versions = await tx
    .select({ id: criteriaPolicyVersions.id, ruleSchema: criteriaPolicyVersions.ruleSchema })
    .from(criteriaPolicyVersions)
    .where(eq(criteriaPolicyVersions.id, pkg.policyVersionId))
    .limit(1);
  const version = versions[0];
  if (!version)
    throw new Error(`نسخة السياسة ${pkg.policyVersionId} التي بُني عليها ملف العرض غير موجودة.`);
  const data = await packageEvaluationInput(
    tx,
    app,
    await packageEvaluationSource(tx, pkg.evaluationId)
  );
  // سياق الشروط نفسه الذي قُيّم به تقييم الحزمة (T11 وT12): نسخة الحزمة، ولحظة تقييمها المحفوظ (createdAt) لا الآن
  // فلا يظهر تغيير جوهري زائف في T18 بمرور الوقت وحده.
  const evaluationDate = (await evaluationInstantOf(tx, pkg.evaluationId)) ?? new Date();
  // سياق الأسرة بلحظة التغيير إن مُرّرت، وإلا بلحظة تقييم الحزمة. بلا أسرة: كما قبل تمامًا.
  const household = await loadHouseholdContext(tx, app, {
    evaluationDate: options.householdAsOf ?? evaluationDate,
  });
  const evaluated = evaluateEligibility(
    version.ruleSchema as EligibilityRuleSchema,
    withHouseholdData(data, household),
    "review",
    {
      ...(await loadConditionContext(tx, app, { policyVersionId: version.id, evaluationDate })),
      household: household?.engine ?? null,
    }
  );
  const outputs = (evaluated as { outputs?: unknown }).outputs ?? null;
  return {
    ...evaluationView({
      outcome: evaluated.outcome,
      totalScore: evaluated.totalScore,
      factors: evaluated.factors,
    }),
    policyVersionId: version.id,
    outputs,
  };
}

/**
 * جسم الحزمة: الحقائق المعتمدة وملخص الأدلة والمرفقات (committeeViewable بإعلان fieldSchema لنسخة الحزمة، يحمّله
 * loadPackageBody من evaluation.policyVersionId) والمبلغ الجدولي (من evaluation.outputs في v2، وإلا null) ونوع المستلم، بترتيب ثابت.
 * التنفيذ الواحد في packageHash.ts (loadPackageBody)، فالتجميد (T13) والمقارنة (assessDataChange) يمران بالبناء نفسه. لا يكتب شيئًا.
 */
/** householdAsOf: لحظة أعداد الأسرة (الأفراد الساريون يومها): لحظة تقييم الحزمة في T13، ولحظة التغيير في assessDataChange. */
export async function buildPackageBody(
  tx: Tx,
  app: PackageApplication,
  input: {
    evaluation: PackageEvaluationBasis;
    recommendation: PackageRecommendation;
    config: WorkflowConfig;
    householdAsOf?: Date | null;
  }
): Promise<PackageBody> {
  return loadPackageBody(tx, app, input);
}

/** T13: المحتوى الكامل للحزمة من تقييمها المحفوظ (evaluationId) والتوصية. */
export async function buildPackageContent(
  tx: Tx,
  app: PackageApplication,
  input: {
    evaluationId: number;
    evaluation: PackageEvaluationBasis;
    recommendation: PackageRecommendation;
    config: WorkflowConfig;
  }
): Promise<PackageContent> {
  const body = await buildPackageBody(tx, app, {
    evaluation: input.evaluation,
    recommendation: input.recommendation,
    config: input.config,
    householdAsOf: await evaluationInstantOf(tx, input.evaluationId),
  });
  return {
    applicationId: app.id,
    policyVersionId: input.evaluation.policyVersionId,
    evaluationId: input.evaluationId,
    dataRevision: app.dataRevision,
    ...body,
  };
}

/** التوصية كما جُمّدت في الحزمة القائمة. */
export function packageRecommendationOf(
  pkg: Pick<DeliberationPackage, "recommendationText" | "recommendedAmount" | "recipientSummary">
): PackageRecommendation {
  const type = record(pkg.recipientSummary).type;
  return {
    recommendationText: pkg.recommendationText,
    recommendedAmount: pkg.recommendedAmount ?? null,
    recipientType: typeof type === "string" ? type : null,
  };
}

/**
 * assessDataChange: الوسيط الثاني لـ isMaterialChange، بإعادة التقييم وبالتوصية المجمّدة نفسها، وبالبناء نفسه الذي جمّد الحزمة.
 * now: لحظة التغيير (request.now). الأسرة (الأعداد وسياق التقييم) بها لا بلحظة تقييم الحزمة: فرد يبدأ من اليوم أو عضوية
 * تنتهي بعد تقييم الحزمة تغيير جوهري (household) يعيد العرض بـ T18، بدل أن يُعد غير جوهري ثم يرسب T20 بـ package_stale. وسياق الشروط
 * يبقى بلحظة تقييم الحزمة. assessDataChange لا يجري إلا بعد خطوة تغيّر البيانات، فمرور الوقت وحده لا يجريه.
 */
export async function currentPackageComparable(
  tx: Tx,
  app: PackageApplication,
  pkg: DeliberationPackage,
  config: WorkflowConfig,
  now: Date = new Date()
): Promise<PackageComparable> {
  const evaluation = await reevaluateForPackage(tx, app, pkg, { householdAsOf: now });
  const body = await buildPackageBody(tx, app, {
    evaluation,
    recommendation: packageRecommendationOf(pkg),
    config,
    householdAsOf: now,
  });
  return {
    ...body,
    evaluation: {
      outcome: evaluation.outcome,
      totalScore: evaluation.totalScore,
      factorResults: evaluation.factorResults,
      outputs: evaluation.outputs,
    },
  };
}
