/**
 * التغيير الجوهري وإعادة العرض. الأشد افتراضيًا (حتى يحسم material-change-definition غير ذلك): أي فرق
 *   نتيجة أي عامل، أو النتيجة الكلية، أو المجموع، أو المبلغ المقترح أو الجدولي، أو نوع المستلم، أو حالة أي دليل مدرج في الحزمة.
 * فيجري المنفّذ بعده T18 (الحزمة منسوخة والجولة ملغاة). وما سوى ذلك (قيمة حقيقة لا تغيّر نتيجة عامل، مرفق جديد، دليل جديد، حالة تحقق
 * مرفق) غير جوهري: حدث package_minor_divergence يظهر للرئيس، ويبقى التصويت. وقبل T20 يُشترط تطابق dataRevision بلا استثناء.
 *
 * pkg: صف الحزمة ومعه evaluation = evaluationView(تقييم الحزمة المحفوظ)، يحمّله assessDataChange. next: currentPackageComparable وحدها.
 * المقارنة بعد التنسيق: المجموع والمبالغ بخانتين، فلا يُعد "47" و"47.00" تغييرًا، ولا ترتيب المفاتيح.
 *
 * config (workflowSchema.materialChange): أعلامه من النوع الحرفي true. إطفاء علم يحتاج حسم بنسخة جديدة وتعديل النوع
 * فلا يُخفف هنا علم مضبوط false في JSON غير مدقق: الفحص يفشل مغلقًا (يبقى جوهريًا).
 */
import type { DeliberationPackage } from "../../../drizzle/schema";
import type { WorkflowConfig } from "@shared/workflow/workflowConfig";
import { canonicalJson } from "../../workflow/contract";
import type { PackageComparable, PackageEvaluationView } from "./packageContent";
import { classificationOutputOf } from "./packageHash";
import { decimal2 } from "./packageView";

export type MaterialChangeResult = { material: boolean; reasons: string[] };
/** itemsSummary وhouseholdSummary من صف الحزمة (الغائب = حزمة بلا بنود ولا أسرة). */
export type MaterialChangePackage = Pick<
  DeliberationPackage,
  | "factsSnapshot"
  | "evidenceSummary"
  | "documentSummary"
  | "recommendationText"
  | "recommendedAmount"
  | "tableAmount"
  | "recipientSummary"
> &
  Partial<Pick<DeliberationPackage, "itemsSummary" | "householdSummary">> & {
    evaluation: PackageEvaluationView;
  };

/**
 * رموز الأسباب الجوهرية (بادئات؛ factor: وevidence_state: يتبعهما المعرّف). classification (قيمة التصنيف في مخرج التقييم)
 * وitems (البنود غير المزالة)، وhousehold (أعداد الأسرة): تعديل بند أو فرد أثناء جولة مفتوحة يعيد العرض بـ T18 بدل أن يرسب T20 بـ package_stale.
 */
export const MATERIAL_REASONS = [
  "outcome",
  "total_score",
  "factor",
  "recommended_amount",
  "table_amount",
  "recipient",
  "evidence_state",
  "classification",
  "items",
  "household",
] as const;
/** رموز الأسباب غير الجوهرية. */
export const MINOR_REASONS = [
  "facts",
  "documents",
  "evidence_added",
  "recommendation_text",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const recipientType = (summary: unknown): string | null =>
  isRecord(summary) && typeof summary.type === "string" ? summary.type : null;
/** البنود الغائبة والمصفوفة الفارغة سواء (null). */
const itemsOrNull = (value: unknown): unknown =>
  Array.isArray(value) && value.length ? value : null;

/** نتيجة العامل كما تُقارن: الحالة والنقاط بخانتين ونوع الأثر والشريحة والآثار المركبة (v2)، بلا القيمة الخام ولا النص. */
function factorOutcome(item: Record<string, unknown>) {
  return {
    status: item.status ?? null,
    score: decimal2(item.score),
    effectType: item.effectType ?? null,
    band: item.bandId ?? item.matchedBandId ?? null,
    effects: item.effects ?? null,
    result: item.result ?? null,
  };
}
const factorKey = (item: Record<string, unknown>, index: number): string =>
  String(item.factorId ?? item.id ?? `#${index}`);

function factorReasons(before: unknown, after: unknown): string[] {
  const map = (value: unknown) =>
    new Map(
      records(value).map((item, index) => [factorKey(item, index), factorOutcome(item)] as const)
    );
  const a = map(before);
  const b = map(after);
  const keys = Array.from(new Set(Array.from(a.keys()).concat(Array.from(b.keys())))).sort();
  return keys
    .filter(key => !a.has(key) || !b.has(key) || !same(a.get(key), b.get(key)))
    .map(key => `factor:${key}`);
}

function evidenceReasons(before: unknown, after: unknown): { material: string[]; added: boolean } {
  const now = new Map(records(after).map(item => [String(item.id), item.state ?? null] as const));
  const packaged = records(before);
  const packagedIds = new Set(packaged.map(item => String(item.id)));
  const material = packaged
    .filter(item => !now.has(String(item.id)) || now.get(String(item.id)) !== (item.state ?? null))
    .map(item => `evidence_state:${item.id}`);
  return { material, added: Array.from(now.keys()).some(key => !packagedIds.has(key)) };
}

export function isMaterialChange(
  pkg: MaterialChangePackage,
  next: PackageComparable,
  config: WorkflowConfig["materialChange"]
): MaterialChangeResult {
  void config; // الأشد دائمًا حتى يحسم material-change-definition غير ذلك (رأس الملف).
  const material: string[] = [];
  const minor: string[] = [];
  if (pkg.evaluation.outcome !== next.evaluation.outcome) material.push("outcome");
  if (decimal2(pkg.evaluation.totalScore) !== decimal2(next.evaluation.totalScore))
    material.push("total_score");
  material.push(...factorReasons(pkg.evaluation.factorResults, next.evaluation.factorResults));
  if (decimal2(pkg.recommendedAmount) !== decimal2(next.recommendedAmount))
    material.push("recommended_amount");
  if (decimal2(pkg.tableAmount) !== decimal2(next.tableAmount)) material.push("table_amount");
  if (recipientType(pkg.recipientSummary) !== recipientType(next.recipientSummary))
    material.push("recipient");
  const evidence = evidenceReasons(pkg.evidenceSummary, next.evidenceSummary);
  material.push(...evidence.material);
  // تغيّر التصنيف وحده (دخل يعبر حد شريحة) جوهري، إن وُجد مخرج تصنيف في أي من التقييمين. رموز decisionCodes للمبلغ ليست سببًا.
  const classificationBefore = classificationOutputOf(pkg.evaluation.outputs);
  const classificationAfter = classificationOutputOf(next.evaluation.outputs);
  if (
    (classificationBefore || classificationAfter) &&
    (classificationBefore?.value ?? null) !== (classificationAfter?.value ?? null)
  )
    material.push("classification");
  if (!same(itemsOrNull(pkg.itemsSummary), itemsOrNull(next.items))) material.push("items");
  if (!same(pkg.householdSummary ?? null, next.household ?? null)) material.push("household");

  if (!same(pkg.factsSnapshot, next.factsSnapshot)) minor.push("facts");
  if (!same(pkg.documentSummary, next.documentSummary)) minor.push("documents");
  if (evidence.added) minor.push("evidence_added");
  if (pkg.recommendationText !== next.recommendationText) minor.push("recommendation_text");
  return { material: material.length > 0, reasons: [...material, ...minor] };
}
