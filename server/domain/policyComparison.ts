import { decisionTitleAr } from "@shared/decisionTitles";
import {
  BENEFIT_PERIOD_LABELS_AR,
  BENEFIT_RECIPIENT_LABELS_AR,
  BENEFIT_RULE_TYPE_LABELS_AR,
  SOURCE_EXECUTION_MODE_LABELS_AR,
} from "@shared/presentationLabels";

type VersionLike = {
  id: number;
  versionNumber: number;
  status: string;
  changeSummary?: string | null;
  fieldSchema: unknown;
  ruleSchema: unknown;
};

type SourceLike = {
  sourceKey: string;
  title: string;
  executionMode: string;
  institutionalInterpretation: string;
};
type BenefitLike = {
  benefitType: string;
  fixedAmount?: string | null;
  percentageRate?: string | null;
  sourceFieldKey?: string | null;
  capAmount?: string | null;
  recipientGuidance?: string | null;
  recipientType?: string | null;
  recipientVerificationRequired?: number | null;
  dualApprovalRequired?: number | null;
  period?: string | null;
  currency?: string | null;
} | null;

export type PolicyComparisonChange = {
  section: "الأهلية" | "المصادر" | "المرفقات" | "الاستثناءات" | "المنفعة والسقف";
  label: string;
  before: string;
  after: string;
  kind: "added" | "removed" | "changed";
};

const shown = (value: unknown, fallback = "—") =>
  value === undefined || value === null || value === "" ? fallback : String(value);
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? (value.filter(item => item && typeof item === "object") as Array<Record<string, unknown>>)
    : [];
const text = (value: unknown) => JSON.stringify(value ?? null);

/**
 * الشرائح بلغة العمل للمقارنة (دليل اللغة): الاسم والمدى والأثر، لا JSON برموز القرار. المدى والقيمة في الوصف فيظهر تغيّرهما
 * ولو بقي الاسم. أثر غير معروف يُذكر بنوعه العام فلا يختفي الفرق.
 */
/** تمييز العدد: من 3 إلى 10 «نقاط»، وما عداها «نقطة». */
const pointsText = (value: unknown) => {
  const n = Number(value ?? 0);
  return `${shown(value, "0")} ${n >= 3 && n <= 10 ? "نقاط" : "نقطة"}`;
};
function bandsText(value: unknown): string {
  const bands = list(value);
  if (!bands.length) return "بلا شرائح";
  const effectText = (effect: Record<string, unknown>) =>
    effect.type === "score"
      ? pointsText(effect.points)
      : effect.type === "referral"
        ? "إحالة للدراسة"
        : effect.type === "evidence_request"
          ? "طلب دليل"
          : effect.type === "hard_block"
            ? "مانع"
            : effect.type === "decision_required"
              ? `قرار مطلوب «${decisionTitleAr(shown(effect.code, ""))}»`
              : "أثر آخر";
  return bands
    .map(band => {
      const range =
        band.equals !== undefined
          ? `الإجابة ${shown(band.equals)}`
          : band.min !== undefined || band.max !== undefined
            ? `من ${shown(band.min, "0")} إلى أقل من ${shown(band.max, "∞")}`
            : "";
      const effects = Array.isArray(band.effects)
        ? list(band.effects).map(effectText)
        : band.score !== undefined
          ? [pointsText(band.score)]
          : [];
      return [shown(band.label, "شريحة بلا اسم"), range, effects.join(" و")]
        .filter(Boolean)
        .join(" · ");
    })
    .join("؛ ");
}
const executionModeText = (mode: unknown) =>
  labelOf(SOURCE_EXECUTION_MODE_LABELS_AR, typeof mode === "string" ? mode : null, "نمط غير معروف");

function compareNamed(
  section: PolicyComparisonChange["section"],
  label: string,
  baseline: Array<Record<string, unknown>>,
  comparison: Array<Record<string, unknown>>,
  key: (item: Record<string, unknown>) => string,
  describe: (item: Record<string, unknown>) => string
) {
  const changes: PolicyComparisonChange[] = [];
  const left = new Map(baseline.map(item => [key(item), item]));
  const right = new Map(comparison.map(item => [key(item), item]));
  for (const [id, item] of Array.from(right.entries())) {
    const previous = left.get(id);
    if (!previous)
      changes.push({
        section,
        label: `${label}: ${shown(item.label ?? item.title ?? item.id)}`,
        before: "غير موجود",
        after: describe(item),
        kind: "added",
      });
    else if (describe(previous) !== describe(item))
      changes.push({
        section,
        label: `${label}: ${shown(item.label ?? item.title ?? item.id)}`,
        before: describe(previous),
        after: describe(item),
        kind: "changed",
      });
  }
  for (const [id, item] of Array.from(left.entries()))
    if (!right.has(id))
      changes.push({
        section,
        label: `${label}: ${shown(item.label ?? item.title ?? item.id)}`,
        before: describe(item),
        after: "حُذف من النسخة المقارنة",
        kind: "removed",
      });
  return changes;
}

/** تسمية من خريطة، وللقيمة غير المعروفة بديل عربي محايد لا يُخفي الفرق. */
const labelOf = (
  labels: Readonly<Record<string, string>>,
  value: string | null | undefined,
  fallback: string
) => (value && Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : fallback);

/** وصف قاعدة المنفعة للمقارنة: النوع والمستلم والفترة بتسميات shared/presentationLabels.ts، والعملة بعمودها. */
function benefitDescription(rule: BenefitLike) {
  if (!rule) return "لا توجد قاعدة منفعة";
  const type = labelOf(BENEFIT_RULE_TYPE_LABELS_AR, rule.benefitType, "نوع غير معروف");
  const amount =
    rule.benefitType === "fixed"
      ? `المبلغ ${shown(rule.fixedAmount)}`
      : rule.benefitType === "percentage"
        ? `النسبة ${shown(rule.percentageRate)} من ${shown(rule.sourceFieldKey)}`
        : rule.benefitType === "caseworker_proposal"
          ? "المبلغ يحدده الدارس"
          : `حقل المصدر ${shown(rule.sourceFieldKey)}`;
  const recipient = labelOf(
    BENEFIT_RECIPIENT_LABELS_AR,
    rule.recipientType ?? "applicant",
    "جهة غير محددة"
  );
  const period = labelOf(BENEFIT_PERIOD_LABELS_AR, rule.period, "غير محددة");
  const currency = !rule.currency || rule.currency === "SAR" ? "ريال سعودي" : rule.currency;
  const verification =
    rule.recipientVerificationRequired === 0
      ? "التحقق من جهة الاستلام غير معتمد"
      : "التحقق من جهة الاستلام إلزامي";
  const approvals =
    rule.dualApprovalRequired === 0 ? "اعتماد واحد من صاحب الصلاحية" : "اعتمادان مستقلان مطلوبان";
  return `${type}؛ ${amount}؛ السقف ${shown(rule.capAmount, "لا يوجد")}؛ الفترة: ${period}؛ العملة: ${currency}؛ جهة الاستلام: ${recipient}؛ ${verification}؛ ${approvals}؛ ${shown(rule.recipientGuidance, "لا يوجد إرشاد")}`;
}

export function comparePolicyVersions(input: {
  baseline: VersionLike;
  comparison: VersionLike;
  baselineSources: SourceLike[];
  comparisonSources: SourceLike[];
  baselineBenefit: BenefitLike;
  comparisonBenefit: BenefitLike;
}) {
  const leftRule = object(input.baseline.ruleSchema);
  const rightRule = object(input.comparison.ruleSchema);
  const leftFields = object(input.baseline.fieldSchema);
  const rightFields = object(input.comparison.fieldSchema);
  const changes: PolicyComparisonChange[] = [];

  if (leftRule.threshold !== rightRule.threshold)
    changes.push({
      section: "الأهلية",
      label: "النقاط المطلوبة للقبول",
      before: shown(leftRule.threshold),
      after: shown(rightRule.threshold),
      kind: "changed",
    });
  changes.push(
    ...compareNamed(
      "الأهلية",
      "سؤال",
      list(leftRule.factors),
      list(rightRule.factors),
      item => shown(item.fieldId ?? item.id),
      item => `${shown(item.label)} · ${bandsText(item.bands)}`
    )
  );
  changes.push(
    ...compareNamed(
      "المرفقات",
      "مرفق مطلوب",
      list(leftFields.requiredDocuments),
      list(rightFields.requiredDocuments),
      item => shown(item.id ?? item.label),
      item => shown(item.label ?? item.id)
    )
  );
  changes.push(
    ...compareNamed(
      "الاستثناءات",
      "استثناء",
      list(leftRule.exceptions),
      list(rightRule.exceptions),
      item => shown(item.id ?? item.label),
      item => `${shown(item.label)} · ${text(item)}`
    )
  );
  changes.push(
    ...compareNamed(
      "المصادر",
      "مصدر",
      input.baselineSources.map(source => ({ ...source })),
      input.comparisonSources.map(source => ({ ...source })),
      item => shown(item.sourceKey),
      item =>
        `${shown(item.title)} · ${executionModeText(item.executionMode)} · ${shown(item.institutionalInterpretation)}`
    )
  );

  const beforeBenefit = benefitDescription(input.baselineBenefit);
  const afterBenefit = benefitDescription(input.comparisonBenefit);
  if (beforeBenefit !== afterBenefit)
    changes.push({
      section: "المنفعة والسقف",
      label: "قاعدة المنفعة",
      before: beforeBenefit,
      after: afterBenefit,
      kind: !input.baselineBenefit ? "added" : !input.comparisonBenefit ? "removed" : "changed",
    });

  return {
    baseline: {
      id: input.baseline.id,
      versionNumber: input.baseline.versionNumber,
      status: input.baseline.status,
      changeSummary: input.baseline.changeSummary ?? "",
    },
    comparison: {
      id: input.comparison.id,
      versionNumber: input.comparison.versionNumber,
      status: input.comparison.status,
      changeSummary: input.comparison.changeSummary ?? "",
    },
    changes,
    summary: {
      additions: changes.filter(change => change.kind === "added").length,
      removals: changes.filter(change => change.kind === "removed").length,
      modifications: changes.filter(change => change.kind === "changed").length,
    },
  };
}
