import React, { useEffect, useMemo, useRef, useState } from "react";
import { FilePenLine, Info, Loader2, Plus, ShieldAlert, Trash2, UsersRound } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import {
  downloadPolicyComparisonMarkdown,
  policyComparisonToMarkdown,
} from "@/lib/policyComparisonExport";
import { PolicyRuleV2Sections } from "@/components/PolicyRuleV2Sections";
import { HelpTip } from "@/components/HelpTip";
import {
  conditionsDraftFrom,
  itemsWithoutExplanation,
  type SourceRecord,
} from "@/components/ConditionsBuilder";
import { homePathFor } from "@/const";
import {
  type PermissionSubject,
  REQUEST_READ_PERMISSIONS,
  hasAnyPermission,
  hasPermission,
} from "@shared/permissions";
import { benefitTableKindNeeded, hasBenefitTable } from "@shared/benefitTables";
import {
  compareNumericRangeStarts,
  describeNumericRange,
  isEmptyNumericRange,
  numericRangesHaveGap,
  numericRangesOverlap,
} from "@shared/numericRange";
import {
  applicationsCountAr,
  DEFAULT_EXISTING_FILES_DISPOSITION,
  effectiveDisposition,
  EXISTING_FILES_DISPOSITIONS,
  POLICY_FINDING_SEVERITIES,
  VERSION_SELECTION_RULES,
  type ExistingFilesDisposition,
  type PolicyFinding,
  type PolicyFindingSeverity,
  type VersionSelectionRule,
} from "@shared/workflow/versioning";
import {
  arabicSafeText,
  SOURCE_EXECUTION_MODE_LABELS_AR,
  AUTOMATION_PART_LABELS_AR,
  AUTOMATION_STATUS_LABELS_AR,
  BENEFIT_PERIOD_LABELS_AR,
  BENEFIT_RECIPIENT_LABELS_AR,
  BENEFIT_RULE_TYPE_LABELS_AR,
  EXISTING_FILES_DISPOSITION_LABELS_AR,
  HALF_ORDER_LABELS_AR,
  MULTIPLIER_CONCEPT_LABELS_AR,
  POLICY_FINDING_SEVERITY_LABELS_AR,
  VERSION_SELECTION_RULE_LABELS_AR,
} from "@shared/presentationLabels";
import {
  BENEFIT_PERIODS,
  BENEFIT_RECIPIENT_TYPES,
  BENEFIT_RULE_TYPES,
  DEFAULT_HALF_ORDER,
  HALF_ORDERS,
  MULTIPLIER_CONCEPTS,
  type BenefitPeriod,
  type BenefitRecipientType,
  type BenefitRuleType,
  type HalfOrder,
  type MultiplierConcept,
} from "@shared/workflow/benefitRules";
import {
  CONDITION_PROGRAM_PRODUCTS,
  conditionProgramBenefitRules,
  type ConditionProgramProduct,
} from "@shared/fixtures/programs/conditionPrograms";
import { MoneyText } from "@/components/BenefitProposalPanel";
import { AuditChip, AuditOnly, DecisionCode } from "@/components/DecisionCode";
import { decisionTitleAr } from "@shared/decisionTitles";
import {
  V2_TEMPLATE_WORKFLOW_DEFAULTS,
  resolveWorkflowConfig,
  workflowConfigIssues,
} from "@shared/workflow/workflowConfig";
import { VOTE_SCORE_MAPPING, votePolicyIssues } from "@shared/workflow/votePolicy";
import { isOtherOption } from "@shared/rules/dictionaryV2";
import { formatRiyadhDateTime, fromRiyadhLocalInput } from "@shared/workflow/applicantStatus";
import { newIdempotencyKey, SOD_FALLBACK_NOTE, ACCESS_LOGGED_QUERY_OPTIONS } from "@/lib/support";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import { useOrganization } from "@/hooks/useOrganization";
import { EditorSteps, StepSummary } from "@/components/programEditor/EditorSteps";
import { SubSteps } from "@/components/programEditor/SubSteps";
import { EmptyState, ErrorState, LoadingState, PageNav, useCursorPages } from "@/components/states";
import { ActionBar, ActionBarSpacer } from "@/components/workflow";
import { QuestionsStep, type FactorBinding } from "@/components/programEditor/QuestionsStep";
import {
  TemplatePicker,
  type StartChoice,
  type TemplateCreated,
} from "@/components/programEditor/TemplatePicker";
import { TableEditor } from "@/components/programEditor/TableEditor";
import {
  EDITOR_STEPS,
  groupFindingsByStep,
  questionSchemaIssues,
  questionsFromFieldSchema,
  sectionWarnings,
  stepIndexOf,
  stepLabelOf,
  type DictionaryRow,
  type DraftIssue,
  type EditorStepKey,
} from "@/lib/programEditor";
import type { ProgramField } from "@shared/rules/programFields";

type Stage = "applicant" | "review" | "committee";
type Kind = "numeric_band" | "select";
type EffectType = "score" | "hard_block" | "referral" | "evidence_request";
type RuleEffect = { type: EffectType; message: string };
type Band = {
  id: string;
  label: string;
  min?: number;
  max?: number;
  minInclusive?: boolean;
  maxInclusive?: boolean;
  equals?: string;
  score: number;
  explanation: string;
  effect?: RuleEffect;
};
/** شكل قيمة السؤال الرقمي في ruleSchema v2: المجال والدقة والوحدة. */
export type FactorValueSchema = { min?: number; max?: number; precision?: number; unit?: string };
/** valueSchema: شكل قيمة المفهوم المربوط؛ يُحمَّل من المحفوظ أو يُشتق من القاموس عند الربط (/02). */
type Factor = {
  id: string;
  fieldId: string;
  label: string;
  kind: Kind;
  stage: Stage;
  required: boolean;
  bands: Band[];
  sourceKey?: string;
  matchPolicy?: "unique" | "collect" | "priority";
  valueSchema?: FactorValueSchema;
};
type PolicySource = {
  sourceKey: string;
  title: string;
  sectionLabel?: string;
  clauseReference?: string;
  originalText?: string;
  institutionalInterpretation: string;
  executionMode: "automatic" | "after_verification" | "human_judgment" | "committee" | "approval";
};
type PolicyDocument = { id: string; label: string };
type ExceptionDraft = {
  id: string;
  label: string;
  fieldId: string;
  operator: "gt" | "lt" | "equals";
  value: string | number;
  explanation: string;
};
/** قاعدة المنفعة في المحرر: الأنواع السبعة والمستلمون الخمسة والفترة، وترتيب النصف لنمط الإيجار وحده. */
type BenefitRuleDraft = {
  benefitType: BenefitRuleType;
  fixedAmount?: number;
  percentageRate?: number;
  sourceFieldKey?: string;
  capAmount?: number;
  period?: BenefitPeriod;
  halfOrder?: HalfOrder;
  recipientGuidance: string;
  recipientType: BenefitRecipientType;
  recipientVerificationRequired: boolean;
  dualApprovalRequired: boolean;
};
/**
 * ruleSchema.amountPolicy: العتبة null بلا حد أدنى = كل مبلغ نفقة محجوز بـ (الافتراض الأشد).
 * minimumAmount (حسم): أقل مبلغ للنفقة؛ ما دونه لا يستحق النفقة، ولا حجز مع إعلانه.
 */
type AmountPolicyDraft = {
  higherTierAbove: number | null;
  multiplierConcept: MultiplierConcept;
  minimumAmount?: number | null;
};
type EditorDraft = {
  supportTypeId: number | null;
  policyId: number | null;
  versionId: number | null;
  name: string;
  /** وصف المعيار المحفوظ كما هو؛ لا يُرسل نص جاهز فوقه. */ description?: string | null;
  changeSummary: string;
  /** حد النقاط: null = لم يُكتب بعد (لا قيمة مفترضة، ويمنع النشر وحده). */ threshold: number | null;
  factors: Factor[];
  /** أسئلة البرنامج (حقول fieldSchema) منفصلة عن العوامل: السؤال بلا عامل سؤال عادي يُحفظ ويُسأل ولا يدخل النقاط. */ questions: ProgramField[];
  sources: PolicySource[];
  requiredDocuments: PolicyDocument[];
  exceptions: ExceptionDraft[];
  publicDecisionNote: string;
  benefitRule: BenefitRuleDraft | null;
  /** سبب رفض حقل حد الاعتماد الأعلى في معاملات المبلغ (يمنع الحفظ حتى يُصحح). */ amountPolicyIssue?:
    string | null;
  advancedMode?: boolean;
  convention: BoundaryMode;
  workflow: WorkflowDraft | null;
  /** workflowSchema المحفوظ كما قُرئ؛ يبقى غير الظاهر منه عند إلغاء «إعدادات خاصة». */ workflowBase: Record<
    string,
    unknown
  > | null;
  /** fieldSchema المحفوظ كما قُرئ: خيارات حقول الاختيار المعلنة فيه (ومنها «أخرى (حدد)») تبقى عند الحفظ. */ fieldBase?: Record<
    string,
    unknown
  > | null;
  /** ruleSchema v2 المحفوظ كما قُرئ: الحفظ يدمج المحرر فوقه، فلا تسقط القرارات المعلقة ولا الآثار والمفاتيح التي لا يعرضها. */ ruleBase: Record<
    string,
    unknown
  > | null;
};
/** اصطلاح الحدود في المحرر: نصف مفتوح للنسخ الجديدة (v2)، والشامل للنسخ القديمة v1 كما نُشرت. */
export type BoundaryMode = "legacy_closed" | "half_open";

const input =
  "mt-2 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const stages: Record<Stage, { title: string; short: string; effect: string }> = {
  applicant: {
    title: "مقدم الطلب يجيب",
    short: "تظهر في نموذج الطلب",
    effect: "تظهر للمتقدم في النموذج وتنتج قراءة أولية فقط. تبقى الإجابة خاضعة للتحقق.",
  },
  review: {
    title: "دارس الحالة يتحقق",
    short: "داخل الدراسة",
    effect: "لا تظهر للمتقدم كسؤال قرار. يثبتها الدارس من المستندات ثم يوثق أثرها.",
  },
  committee: {
    title: "صاحب القرار يعتمد",
    short: "بعد الدراسة",
    effect: "لا يراها المتقدم ولا تدخل في حسابه. تسجل في محضر القرار ولا تتحول وحدها إلى صرف.",
  },
};
const effectDetails: Record<EffectType, { title: string; hint: string }> = {
  score: {
    title: "إضافة نقاط",
    hint: "تضيف نقاطًا إلى أولوية الدراسة ولا تصدر قبولًا أو صرفًا وحدها.",
  },
  hard_block: { title: "مانع قطعي", hint: "تنتج عدم أهلية حسابية حتى لو وجدت نقاط أخرى." },
  referral: {
    title: "إحالة للدراسة",
    hint: "تمنع التخمين وتحيل الحالة للدارس أو اللجنة بمبرر واضح.",
  },
  evidence_request: {
    title: "طلب دليل",
    hint: "تجعل الحالة تحتاج مستندًا أو تحققًا قبل اكتمال القراءة.",
  },
};

/**
 * طيّ يُفتح وحده عند ظهور ما يستدعيه (openWhen) ولا يُغلق برمجيًا أبدًا: حالته محلية ويتحكم المستخدم في إغلاقه،
 * فلا تُطوى البطاقة تحت المؤشر حين يزول سبب فتحها أثناء الكتابة.
 */
function AutoOpenDetails({
  openWhen,
  children,
  ...rest
}: { openWhen: boolean } & Omit<
  React.DetailsHTMLAttributes<HTMLDetailsElement>,
  "open" | "onToggle"
>) {
  const [open, setOpen] = useState(openWhen);
  useEffect(() => {
    if (openWhen) setOpen(true);
  }, [openWhen]);
  return (
    <details {...rest} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      {children}
    </details>
  );
}
const toNumber = (value: unknown) =>
  value === undefined || value === null || value === "" ? undefined : Number(value);
const freshBand = (factorId: string, min: number, index: number): Band => ({
  id: `${factorId}-band-${Date.now()}-${index}`,
  label: "نطاق جديد",
  min,
  score: 0,
  explanation: "اشرح بلغة العمل لماذا تؤثر هذه الإجابة في أولوية الدراسة.",
  effect: { type: "score", message: "تضاف النقاط إلى أولوية الدراسة بعد اكتمال المرحلة المسؤولة." },
});
const freshFactor = (): Factor => {
  const stamp = Date.now();
  return {
    id: `question-${stamp}`,
    fieldId: `question-${stamp}`,
    label: "سؤال دراسة جديد",
    kind: "numeric_band",
    stage: "applicant",
    required: true,
    sourceKey: "",
    matchPolicy: "unique",
    bands: [
      {
        id: `question-${stamp}-band`,
        label: "من 0 فأكثر",
        min: 0,
        score: 0,
        explanation: "اشرح بلغة العمل لماذا تؤثر هذه الإجابة في أولوية الدراسة.",
        effect: {
          type: "score",
          message: "تضاف النقاط إلى أولوية الدراسة بعد اكتمال المرحلة المسؤولة.",
        },
      },
    ],
  };
};

function normalizeFactors(rule: unknown, fields: unknown): Factor[] {
  const fieldRows = Array.isArray((fields as { fields?: unknown[] } | undefined)?.fields)
    ? (
        fields as {
          fields: Array<{
            id?: string;
            label?: string;
            kind?: Kind;
            stage?: Stage;
            required?: boolean;
          }>;
        }
      ).fields
    : [];
  const rows = Array.isArray((rule as { factors?: unknown[] } | undefined)?.factors)
    ? (rule as { factors: Array<Record<string, unknown>> }).factors
    : [];
  return rows.map((raw, index) => {
    const field = fieldRows.find(item => item.id === raw.fieldId);
    const kind = raw.kind === "select" ? "select" : "numeric_band";
    const rawBands = Array.isArray(raw.bands) ? (raw.bands as Array<Record<string, unknown>>) : [];
    return {
      id: String(raw.id ?? `factor-${index}`),
      fieldId: String(raw.fieldId ?? field?.id ?? `field-${index}`),
      label: String(raw.label ?? field?.label ?? "سؤال دراسة"),
      kind,
      stage: raw.stage === "review" || raw.stage === "committee" ? raw.stage : "applicant",
      required: raw.required !== false,
      sourceKey: raw.sourceKey == null ? "" : String(raw.sourceKey),
      matchPolicy:
        raw.matchPolicy === "collect" || raw.matchPolicy === "priority"
          ? raw.matchPolicy
          : "unique",
      ...((rule as { schemaVersion?: unknown } | undefined)?.schemaVersion === 2 &&
      raw.valueSchema &&
      typeof raw.valueSchema === "object" &&
      !Array.isArray(raw.valueSchema)
        ? { valueSchema: raw.valueSchema as FactorValueSchema }
        : {}),
      bands:
        (rule as { schemaVersion?: unknown } | undefined)?.schemaVersion === 2
          ? rawBands.map((band, bandIndex) => bandFromV2(band, `band-${index}-${bandIndex}`))
          : rawBands.map((band, bandIndex) => ({
              id: String(band.id ?? `band-${index}-${bandIndex}`),
              label: String(band.label ?? "نطاق غير مسمى"),
              min: toNumber(band.min),
              max: toNumber(band.max),
              minInclusive: band.minInclusive !== false,
              maxInclusive: band.maxInclusive !== false,
              equals: band.equals == null ? undefined : String(band.equals),
              score: Number(band.score ?? 0),
              explanation: String(band.explanation ?? ""),
              effect:
                band.effect && typeof band.effect === "object"
                  ? {
                      type: ["hard_block", "referral", "evidence_request"].includes(
                        String((band.effect as Record<string, unknown>).type)
                      )
                        ? (String((band.effect as Record<string, unknown>).type) as EffectType)
                        : "score",
                      message: String((band.effect as Record<string, unknown>).message ?? ""),
                    }
                  : undefined,
            })),
    };
  });
}

/** نسخة v2 بنمط الشروط والضوابط: بلا أسئلة نقاط ولا scoring، وتُحرَّر بـ ConditionsBuilder. */
const isConditionsPattern = (draft: Pick<EditorDraft, "convention" | "ruleBase">) =>
  draft.convention === "half_open" &&
  draft.ruleBase?.assessmentPattern === "conditions_controls_committee";

/**
 * مشكلات المسودة المحلية موسومة بخطوتها. «بنيوية» (blocking) تمنع الحفظ كما يمنعه الخادم: اسم، وحدود شرائح، وإعدادات، وقاعدة منفعة.
 * و«غير مكتملة بطبيعة البناء» (مصدر لم يُكتب، وعامل بلا شرائح، ونص مؤقت) تُحفظ في المسودة وتمنع النشر وحده، فتظهر تنبيهًا لا حاجزًا.
 */
function issuesFor(draft: EditorDraft): DraftIssue[] {
  const out: DraftIssue[] = [];
  const add = (step: EditorStepKey, message: string, blocking: boolean) => {
    if (!out.some(item => item.message === message)) out.push({ step, message, blocking });
  };
  if (!draft.name.trim() || draft.name.trim().length < 3)
    add("program", "اكتب اسمًا واضحًا للمعيار (3 أحرف على الأقل) حتى يميزه الفريق.", true);
  if (!draft.supportTypeId) add("program", "اختر نوع دعم قبل الحفظ.", true);
  if (!draft.changeSummary.trim() || draft.changeSummary.trim().length < 5)
    add("review", "اشرح سبب هذا التعديل قبل الحفظ حتى يبقى تاريخ النسخ مفهومًا.", true);
  if (!draft.factors.length && !isConditionsPattern(draft))
    add(
      "decision",
      "أضف سؤال دراسة واحدًا على الأقل؛ لا يمكن نشر معيار بلا معلومات قابلة للقراءة.",
      false
    );
  if (!draft.sources.length && !isConditionsPattern(draft))
    add(
      "review",
      "لا يوجد في النسخة أي بند مكتوب. أضف في «نصوص البنود وتفسيرها» البنود التي تُبنى عليها النقاط ليرجع إليها الفريق.",
      false
    );
  const sourceKeys = new Set<string>();
  for (const source of draft.sources) {
    if (
      !source.sourceKey.trim() ||
      !source.title.trim() ||
      !source.institutionalInterpretation.trim()
    )
      add(
        "review",
        `البند «${source.title.trim() || "بلا اسم"}» في «نصوص البنود وتفسيرها» يحتاج اسمًا وشرحًا: اكتب «كيف يطبّق الباحث هذا البند؟»، أو احذف البند.`,
        true
      );
    if (sourceKeys.has(source.sourceKey))
      add(
        "review",
        `البند «${source.title || "بلا اسم"}» مكرر في «نصوص البنود وتفسيرها»؛ احذف أحدهما.`,
        true
      );
    sourceKeys.add(source.sourceKey);
  }
  // الشرح غير إلزامي قبل النشر: تنبيه أصفر بعدد البنود التي يحكم فيها الباحث بلا شرح.
  if (isConditionsPattern(draft) && draft.ruleBase) {
    const missing = itemsWithoutExplanation(
      conditionsDraftFrom(draft.ruleBase),
      draft.sources
    ).length;
    if (missing)
      add(
        "review",
        `${missing === 1 ? "بند واحد يحكم فيه" : missing === 2 ? "بندان يحكم فيهما" : missing <= 10 ? `${missing} بنود يحكم فيها` : `${missing} بندًا يحكم فيها`} الباحث بلا شرح مكتوب له. اكتب «كيف يطبّق الباحث هذا البند؟» في بطاقة الشرط، أو اتركه إن كان نصه واضحًا بذاته.`,
        false
      );
  }
  let maximum = 0;
  for (const factor of draft.factors) {
    if (!factor.label.trim() || factor.label === "سؤال دراسة جديد")
      add("decision", "سمِّ كل سؤال باسم مفهوم للموظف والمتقدم.", false);
    if (factor.stage === "committee" && factor.fieldId !== "committeeVote")
      add(
        "decision",
        `لا يمكن نشر سؤال «${factor.label || "غير مسمى"}» كعامل قرار الآن؛ شاشة القرار الحالية تسجل نتيجة تصويت اللجنة فقط. اجعله «دارس الحالة يتحقق» أو استخدم مفهوم «نتيجة تصويت اللجنة».`,
        false
      );
    if (!factor.sourceKey || !sourceKeys.has(factor.sourceKey))
      add(
        "decision",
        `اربط سؤال «${factor.label || "غير مسمى"}» ببند من «نصوص البنود وتفسيرها».`,
        false
      );
    if (!factor.bands.length)
      add(
        "decision",
        `السؤال «${factor.label || "غير مسمى"}» يحتاج نطاقًا أو إجابة واحدة على الأقل.`,
        false
      );
    for (const band of factor.bands) {
      if (!band.label.trim() || band.label === "نطاق جديد")
        add(
          "decision",
          `سمِّ كل نطاق في سؤال «${factor.label}» حتى يعرف الموظف ما الذي يمثله.`,
          false
        );
      if (!band.explanation.trim() || band.explanation.includes("اشرح بلغة العمل"))
        add(
          "decision",
          `اشرح أثر «${band.label || "هذا النطاق"}» في سؤال «${factor.label}» بلغة يفهمها الفريق.`,
          false
        );
      if (!Number.isFinite(band.score) || band.score < 0)
        add("decision", `نقاط «${band.label || "هذا النطاق"}» يجب أن تكون رقمًا غير سالب.`, true);
      if (!band.effect?.message.trim())
        add("decision", `حدد أثرًا ورسالة عربية واضحة لـ«${band.label || "هذا النطاق"}».`, false);
    }
    if (
      draft.convention === "half_open" &&
      factor.bands.some(band => band.effect?.type === "hard_block")
    )
      add(
        "decision",
        `المانع القطعي لا يصدر من شريحة في «${factor.label}»؛ اجعله إحالة أو طلب دليل، فالمنع لشرط ملزم.`,
        true
      );
    if (draft.convention === "half_open" && factor.kind === "numeric_band") {
      const shape = factor.valueSchema ?? conceptValueSchema(factor.fieldId);
      if (shape?.unit === "SAR" && !Number.isInteger(shape.precision))
        add(
          "decision",
          `الحقل المالي «${factor.label}» يحتاج دقة معلنة (منزلتان عشريتان) حتى لا تقع كسور الشرائح في فجوة.`,
          true
        );
    }
    if (
      draft.convention === "half_open" &&
      factor.stage === "committee" &&
      !draft.workflow?.scoreMapped
    )
      add(
        "decision",
        "عامل نتيجة تصويت اللجنة يحتاج تفعيل «نتيجة التصويت تتحول إلى نقاط» في إعدادات سير العمل.",
        false
      );
    if (factor.kind === "numeric_band" && draft.convention === "half_open")
      for (const issue of halfOpenBandIssues(factor)) add("decision", issue, true);
    else if (factor.kind === "numeric_band") {
      const ranges = factor.bands.map(band => ({
        band,
        min: toNumber(band.min),
        max: toNumber(band.max),
        minInclusive: band.minInclusive,
        maxInclusive: band.maxInclusive,
      }));
      for (const range of ranges) {
        if (range.min === undefined && range.max === undefined)
          add("decision", `النطاق «${range.band.label}» يحتاج حدًا أدنى أو أعلى على الأقل.`, true);
        if (
          (range.min !== undefined &&
            (!Number.isFinite(range.min) || !Number.isInteger(range.min))) ||
          (range.max !== undefined && (!Number.isFinite(range.max) || !Number.isInteger(range.max)))
        )
          add("decision", `حدود «${range.band.label}» يجب أن تكون أعدادًا صحيحة بلا كسور.`, true);
        if (isEmptyNumericRange(range))
          add("decision", `النطاق «${range.band.label}» غير صحيح أو فارغ؛ راجع الحدين.`, true);
      }
      const ordered = [...ranges].sort(compareNumericRangeStarts);
      for (let index = 1; index < ordered.length; index += 1) {
        const previous = ordered[index - 1];
        const current = ordered[index];
        if (numericRangesOverlap(previous, current))
          add(
            "decision",
            `يوجد تداخل بين «${previous.band.label}» (${describeNumericRange(previous)}) و«${current.band.label}» (${describeNumericRange(current)}) في سؤال «${factor.label}».`,
            true
          );
        else if (numericRangesHaveGap(previous, current))
          add(
            "decision",
            `توجد فجوة بين «${previous.band.label}» و«${current.band.label}» في سؤال «${factor.label}». أضف شريحة أو غطِّ القيم المفقودة.`,
            true
          );
      }
    } else {
      const choices = new Set<string>();
      for (const band of factor.bands) {
        const value = (band.equals ?? band.label).trim();
        if (!value) add("decision", `اكتب الإجابة التي ستظهر في سؤال «${factor.label}».`, true);
        else if (choices.has(value))
          add("decision", `تكررت الإجابة «${band.label}» في سؤال «${factor.label}».`, true);
        else choices.add(value);
      }
    }
    maximum += Math.max(0, ...factor.bands.map(band => band.score));
  }
  if (draft.threshold !== null && (!Number.isFinite(draft.threshold) || draft.threshold < 0))
    add("decision", "النقاط المطلوبة للقبول رقم غير سالب، مثل 65.", true);
  else if (draft.threshold !== null && draft.threshold > maximum)
    add(
      "decision",
      `النقاط المطلوبة للقبول (${draft.threshold}) أعلى من أعلى مجموع ممكن (${maximum}).`,
      draft.factors.length > 0
    );
  for (const issue of workflowDraftIssues(draft.workflow))
    add("documents", `إعدادات سير العمل: ${issue}`, true);
  for (const issue of benefitRuleIssues(draft.benefitRule)) add("amount", issue, true);
  if (draft.amountPolicyIssue)
    add("amount", `معاملات مبلغ النفقة: ${draft.amountPolicyIssue}`, true);
  // الأسئلة: قواعد التسلسل والمراجع كما يفرضها الخادم (حفظ)، وخيارات ناقصة وأقسام مفقودة (نشر).
  const bound = new Set(draft.factors.map(factor => factor.fieldId));
  for (const issue of questionSchemaIssues(draft.questions)) {
    if (issue.code === "options_missing" && bound.has(issue.fieldId)) continue;
    const name =
      draft.questions.find(question => question.id === issue.fieldId)?.label || issue.fieldId;
    add("questions", `سؤال «${name}»: ${issue.messageAr}`, issue.blocking);
  }
  for (const warning of sectionWarnings(draft.questions)) add("questions", warning, false);
  return out;
}

/**
 * فحوص قاعدة المنفعة قبل الحفظ، بنصوص validateBenefitRule في الخادم (server/domain/benefitProposal.ts) نفسها؛ الخادم هو الحكم ويعيد الفحص.
 */
export function benefitRuleIssues(rule: BenefitRuleDraft | null): string[] {
  if (!rule) return [];
  const issues: string[] = [];
  if (rule.capAmount !== undefined && (!Number.isFinite(rule.capAmount) || rule.capAmount < 0))
    issues.push("سقف المنفعة يجب أن يكون رقمًا موجبًا أو صفرًا.");
  if (
    rule.benefitType === "fixed" &&
    !(Number.isFinite(rule.fixedAmount) && (rule.fixedAmount as number) >= 0)
  )
    issues.push("المنفعة الثابتة تحتاج مبلغًا صالحًا.");
  if (
    rule.benefitType === "percentage" &&
    (!(Number.isFinite(rule.percentageRate) && (rule.percentageRate as number) >= 0) ||
      !rule.sourceFieldKey)
  )
    issues.push("المنفعة النسبية تحتاج نسبة غير سالبة ومفتاح قيمة أساس.");
  if (rule.benefitType === "classification_conditional") {
    if (!(Number(rule.capAmount) > 0))
      issues.push(
        "قاعدة التصنيف المشروط تحتاج سقفًا موجبًا للإيجار؛ وبلا سقف يبقى المخرج تصنيفيًا بلا مبلغ."
      );
    if (!rule.sourceFieldKey) issues.push("قاعدة التصنيف المشروط تحتاج مفتاح قيمة العقد الموثق.");
    if (rule.recipientType !== "landlord")
      issues.push(
        "قاعدة التصنيف المشروط للإيجار تُصرف للمؤجر بعد التحقق منه؛ اختر المستفيد «المؤجر»."
      );
  }
  if (rule.benefitType === "table_lookup" && rule.period !== "monthly")
    issues.push("مبلغ النفقة من الجدول شهري؛ اختر الفترة «شهري».");
  return issues;
}
/** المدخل المرسل: ترتيب النصف لنمط الإيجار وحده (validateBenefitRule يرفضه لغيره)، والتحقق من المستلم دائمًا. */
export function benefitRuleForSave(rule: BenefitRuleDraft | null): BenefitRuleDraft | null {
  if (!rule) return null;
  const { halfOrder, ...rest } = rule;
  return {
    ...rest,
    recipientVerificationRequired: true,
    ...(rule.benefitType === "classification_conditional"
      ? { halfOrder: halfOrder ?? DEFAULT_HALF_ORDER }
      : {}),
  };
}
/** القاعدة المحفوظة (صف benefit_rules من criteria.getVersion) إلى شكل المحرر، وترتيب النصف من formulaSchema. */
function benefitRuleDraftOf(row: {
  benefitType: string;
  fixedAmount: string | null;
  percentageRate: string | null;
  sourceFieldKey: string | null;
  capAmount: string | null;
  period?: string | null;
  formulaSchema?: unknown;
  recipientGuidance: string | null;
  recipientType: string;
  recipientVerificationRequired: number;
  dualApprovalRequired: number;
}): BenefitRuleDraft {
  const halfOrder = asRecord(row.formulaSchema).halfOrder;
  return {
    benefitType: (BENEFIT_RULE_TYPES as readonly string[]).includes(row.benefitType)
      ? (row.benefitType as BenefitRuleType)
      : "caseworker_proposal",
    fixedAmount: row.fixedAmount === null ? undefined : Number(row.fixedAmount),
    percentageRate: row.percentageRate === null ? undefined : Number(row.percentageRate),
    sourceFieldKey: row.sourceFieldKey ?? undefined,
    capAmount: row.capAmount === null ? undefined : Number(row.capAmount),
    ...((BENEFIT_PERIODS as readonly unknown[]).includes(row.period)
      ? { period: row.period as BenefitPeriod }
      : {}),
    ...((HALF_ORDERS as readonly unknown[]).includes(halfOrder)
      ? { halfOrder: halfOrder as HalfOrder }
      : {}),
    recipientGuidance: row.recipientGuidance ?? "",
    recipientType: (BENEFIT_RECIPIENT_TYPES as readonly string[]).includes(row.recipientType)
      ? (row.recipientType as BenefitRecipientType)
      : "applicant",
    recipientVerificationRequired: row.recipientVerificationRequired === 1,
    dualApprovalRequired: row.dualApprovalRequired === 1,
  };
}
/** شرح كل نوع في سطر، بمراجعه. */
const BENEFIT_TYPE_HINTS: Readonly<Record<BenefitRuleType, string>> = {
  fixed: "مبلغ محدد قبل السقف.",
  percentage: "نسبة من قيمة موثقة في الطلب.",
  caseworker_proposal: "يقترح الدارس المبلغ ضمن السقف.",
  table_lookup: "المبلغ من جدول النفقة في النسخة، شهريًا. ومستواه من معاملات مبلغ النفقة أدناه.",
  classification_conditional:
    "ريال الإيجار من التصنيف: «كامل» العقد حتى السقف، و«نصف» 50% منه، والدفع للمؤجر. يحتاج سقفًا وقيمة العقد الموثق.",
  committee_amount_within_cap: "مبلغ تقرره اللجنة لا يتجاوز السقف، ومن قرار البنود إن وُجدت.",
  gap_after_insurance:
    "الفارق بين المثبت وتعويض التأمين لبنود خسارة الحادث، ويلزم مبلغ توصية اللجنة.",
};

/** النوع الذي يحتاج جدولًا ليس في هذه النسخة: النشر يرفضه (benefit_table_missing)، فيُعطَّل الخيار بدل أن يوصل لطريق مسدود. */
const benefitTypeNeedsMissingTable = (type: BenefitRuleType, ruleSchema: unknown) => {
  const kind = benefitTableKindNeeded(type);
  return kind !== null && !hasBenefitTable(ruleSchema, kind);
};
function BenefitRuleEditor({
  rule,
  fieldOptions,
  ruleSchema,
  onChange,
}: {
  rule: BenefitRuleDraft | null;
  fieldOptions: Array<{ key: string; name: string; unitLabel?: string | null }>;
  /** ruleSchema المحفوظ للنسخة (جداولها)؛ بلا جداول إن كانت المسودة جديدة. */ ruleSchema: Record<
    string,
    unknown
  > | null;
  onChange: (rule: BenefitRuleDraft | null) => void;
}) {
  const value: BenefitRuleDraft = rule ?? {
    benefitType: "fixed",
    fixedAmount: undefined,
    percentageRate: undefined,
    sourceFieldKey: "",
    capAmount: undefined,
    recipientGuidance: "اقتراح داخلي للمراجعة فقط؛ لا يمثل صرفًا أو التزامًا ماليًا.",
    recipientType: "applicant",
    recipientVerificationRequired: true,
    dualApprovalRequired: true,
  };
  const [template, setTemplate] = useState<ConditionProgramProduct>("debts");
  const [appliedTemplate, setAppliedTemplate] = useState<ConditionProgramProduct | null>(null);
  const id = React.useId();
  const set = (patch: Partial<BenefitRuleDraft>) => onChange({ ...value, ...patch });
  const number = (raw: string) => (raw.trim() === "" ? undefined : Number(raw));
  const chooseType = (benefitType: BenefitRuleType) =>
    set({
      benefitType,
      ...(benefitType === "table_lookup" ? { period: "monthly" as const } : {}),
      ...(benefitType === "classification_conditional"
        ? { recipientType: "landlord" as const, halfOrder: value.halfOrder ?? DEFAULT_HALF_ORDER }
        : { halfOrder: undefined }),
    });
  const applyTemplate = () => {
    const source = conditionProgramBenefitRules[template];
    onChange({
      ...value,
      benefitType: source.benefitType,
      capAmount: source.capAmount,
      period: source.period,
      recipientType: source.recipientType,
      recipientVerificationRequired: source.recipientVerificationRequired,
      fixedAmount: undefined,
      percentageRate: undefined,
      halfOrder: undefined,
    });
    setAppliedTemplate(template);
  };
  const sourceField = (label: string) => (
    <label className="text-xs font-black text-slate-700">
      {label}
      {value.benefitType === "percentage" ? (
        <HelpTip k="policyEditor.benefitBaseValue" />
      ) : (
        <HelpTip k="policyEditor.benefitRentContract" />
      )}
      <select
        value={value.sourceFieldKey ?? ""}
        onChange={event => set({ sourceFieldKey: event.target.value })}
        className={input}
      >
        <option value="">اختر مفهومًا من القاموس</option>
        {fieldOptions.map(field => (
          <option key={field.key} value={field.key}>
            {field.name}
            {field.unitLabel ? ` — ${field.unitLabel}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
  const applied = appliedTemplate ? conditionProgramBenefitRules[appliedTemplate] : null;
  /** خيار القالب الجاهز بلغة العمل: اسم البرنامج وسقفه وجهة الدفع وفترته، من القاعدة نفسها لا من نص مكتوب مرتين. */
  const templateOption = (product: ConditionProgramProduct) => {
    const rule = conditionProgramBenefitRules[product];
    return `${BENEFIT_TEMPLATE_NAMES_AR[product]}: حتى ${rule.capAmount.toLocaleString("en-US")} ريال، يُدفع إلى ${BENEFIT_RECIPIENT_LABELS_AR[rule.recipientType]}، ${BENEFIT_PERIOD_LABELS_AR[rule.period]}`;
  };
  return (
    <section className="mt-5 rounded-2xl border border-indigo-200 bg-indigo-50/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-black text-indigo-950">قاعدة المنفعة والسقف لهذه النسخة</h3>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-indigo-950/80">
            هذه القاعدة اختيارية وتحدد طريقة اقتراح المنفعة فقط بعد أهلية معتمدة. لا تنشئ دفعة ولا
            تحول مالًا ولا تغير قرار الأهلية.
          </p>
        </div>
        <label className="flex min-h-11 items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-black text-indigo-950">
          <input
            type="checkbox"
            checked={Boolean(rule)}
            onChange={event => onChange(event.target.checked ? value : null)}
            className="accent-indigo-700"
          />
          تفعيل قاعدة منفعة لهذه النسخة
          <HelpTip k="policyEditor.benefitEnabled" />
        </label>
      </div>
      {rule && (
        <>
          <div className="mt-4 rounded-xl border border-indigo-200 bg-white p-3">
            <label htmlFor={`${id}-template`} className="block text-xs font-black text-slate-700">
              ابدأ من قالب مبلغ جاهز
              <HelpTip k="policyEditor.benefitTemplate" />
            </label>
            <div className="mt-1 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <select
                id={`${id}-template`}
                value={template}
                onChange={event => setTemplate(event.target.value as ConditionProgramProduct)}
                className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                {CONDITION_PROGRAM_PRODUCTS.map(product => (
                  <option key={product} value={product}>
                    {templateOption(product)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={applyTemplate}
                className="min-h-11 rounded-xl border border-indigo-300 bg-indigo-50 px-3 text-xs font-black text-indigo-950"
              >
                املأ من القالب
              </button>
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              يملأ طريقة الاقتراح والسقف والفترة وجهة الدفع من القالب، ويمكنك تعديلها بعده. جهة
              الدفع اقتراح من القالب («إذا أمكن») تغيّره إن احتجت. لا يُنشر شيء حتى تُنشر النسخة.
            </p>
            {applied && (
              <p
                data-testid="benefit-template-refs"
                className="mt-2 rounded-lg bg-indigo-50 p-2 text-xs leading-5 text-indigo-950"
              >
                السقف <MoneyText value={applied.capAmount} /> والمستلم «
                {BENEFIT_RECIPIENT_LABELS_AR[applied.recipientType]}» من القالب الجاهز.
              </p>
            )}
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-type`}>
                طريقة الاقتراح
                <HelpTip k="policyEditor.benefitType" />
              </label>
              <select
                id={`${id}-type`}
                value={value.benefitType}
                onChange={event => chooseType(event.target.value as BenefitRuleType)}
                className={input}
              >
                {BENEFIT_RULE_TYPES.map(type => (
                  <option
                    key={type}
                    value={type}
                    disabled={benefitTypeNeedsMissingTable(type, ruleSchema)}
                  >
                    {BENEFIT_RULE_TYPE_LABELS_AR[type]}
                  </option>
                ))}
              </select>
              {BENEFIT_RULE_TYPES.filter(type =>
                benefitTypeNeedsMissingTable(type, ruleSchema)
              ).map(type => (
                <span
                  key={type}
                  data-testid={`benefit-type-needs-table-${type}`}
                  className="mt-1 block font-bold leading-5 text-amber-900"
                >
                  «{BENEFIT_RULE_TYPE_LABELS_AR[type]}» يحتاج جدولًا في هذه النسخة.
                </span>
              ))}
              <span className="mt-1 block font-normal leading-5 text-slate-500">
                {BENEFIT_TYPE_HINTS[value.benefitType]} لا تمثل صرفًا.
              </span>
            </div>
            {value.benefitType === "fixed" && (
              <label className="text-xs font-black text-slate-700">
                المبلغ المحسوب قبل السقف
                <HelpTip k="policyEditor.benefitFixedAmount" />
                <input
                  type="number"
                  min="0"
                  inputMode="decimal"
                  dir="ltr"
                  value={value.fixedAmount ?? ""}
                  onChange={event => set({ fixedAmount: number(event.target.value) })}
                  className={input}
                  placeholder="مثال: 12000"
                />
              </label>
            )}
            {value.benefitType === "percentage" && (
              <>
                <label className="text-xs font-black text-slate-700">
                  النسبة المئوية
                  <HelpTip k="policyEditor.benefitPercentage" />
                  <input
                    type="number"
                    min="0"
                    max="100"
                    inputMode="decimal"
                    dir="ltr"
                    value={value.percentageRate ?? ""}
                    onChange={event => set({ percentageRate: number(event.target.value) })}
                    className={input}
                    placeholder="مثال: 40"
                  />
                </label>
                {sourceField("القيمة الموثقة التي تحسب منها")}
              </>
            )}
            {value.benefitType === "classification_conditional" && (
              <>
                {sourceField("قيمة عقد الإيجار الموثق")}
                <div className="text-xs font-black text-slate-700">
                  <label htmlFor={`${id}-half`}>
                    ترتيب النصف مع السقف
                    <HelpTip k="policyEditor.benefitHalfOrder" />
                  </label>
                  <select
                    id={`${id}-half`}
                    value={value.halfOrder ?? DEFAULT_HALF_ORDER}
                    onChange={event => set({ halfOrder: event.target.value as HalfOrder })}
                    className={input}
                    aria-describedby={`${id}-half-help`}
                  >
                    {HALF_ORDERS.map(order => (
                      <option key={order} value={order}>
                        {HALF_ORDER_LABELS_AR[order]}
                      </option>
                    ))}
                  </select>
                  <span
                    id={`${id}-half-help`}
                    data-testid="half-order-help"
                    className="mt-1 block font-normal leading-5 text-slate-500"
                  >
                    «نصف» = 50% من قيمة العقد، والافتراض المعتمد مؤقتًا النصف من الأقل بين العقد
                    والسقف.
                  </span>
                </div>
              </>
            )}
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-cap`}>
                سقف المنفعة
                <HelpTip k="policyEditor.benefitCap" />
              </label>
              <input
                id={`${id}-cap`}
                type="number"
                min="0"
                inputMode="decimal"
                dir="ltr"
                value={value.capAmount ?? ""}
                onChange={event => set({ capAmount: number(event.target.value) })}
                className={input}
                placeholder="بدون سقف"
                aria-describedby={`${id}-cap-help`}
              />
              <span
                id={`${id}-cap-help`}
                className="mt-1 block font-normal leading-5 text-slate-500"
              >
                لا يُتجاوز السقف بأي سبب ولا استثناء، ويُجمع لكل أسرة في البرنامج خلال 12 شهرًا.
              </span>
            </div>
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-period`}>
                الفترة
                <HelpTip k="policyEditor.benefitPeriod" />
              </label>
              <select
                id={`${id}-period`}
                value={value.period ?? ""}
                onChange={event =>
                  set({
                    period: event.target.value ? (event.target.value as BenefitPeriod) : undefined,
                  })
                }
                className={input}
                aria-describedby={`${id}-period-help`}
              >
                <option value="">بلا فترة محددة</option>
                {BENEFIT_PERIODS.map(period => (
                  <option key={period} value={period}>
                    {BENEFIT_PERIOD_LABELS_AR[period]}
                  </option>
                ))}
              </select>
              {/* الفترة وصفية؛ تلميح صادق بأنها لا تمنع تكرار الدعم. */}
              <span
                id={`${id}-period-help`}
                data-testid="benefit-period-hint"
                className="mt-1 block font-normal leading-5 text-slate-500"
              >
                للعلم فقط: لا يمنع النظام تكرار الدعم بناءً عليها.
              </span>
              <span
                data-testid="benefit-currency"
                className="mt-1 block font-normal text-slate-500"
              >
                العملة: ريال (المبلغ بعملته وفترته).
              </span>
            </div>
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-recipient`}>
                جهة الاستلام المتوقعة
                <HelpTip k="policyEditor.benefitRecipient" />
              </label>
              <select
                id={`${id}-recipient`}
                value={value.recipientType}
                onChange={event =>
                  set({ recipientType: event.target.value as BenefitRecipientType })
                }
                className={input}
              >
                {BENEFIT_RECIPIENT_TYPES.map(recipient => (
                  <option key={recipient} value={recipient}>
                    {BENEFIT_RECIPIENT_LABELS_AR[recipient]}
                  </option>
                ))}
              </select>
              <span className="mt-1 block font-normal text-slate-500">
                جهة الاستلام المقترحة مستقبلاً، لا مستفيد فعلي ولا تحويل.
              </span>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-white p-3 text-xs leading-5 text-indigo-950 sm:col-span-2">
              <label className="flex min-h-11 items-center gap-2 font-black">
                <input
                  type="checkbox"
                  checked={value.dualApprovalRequired}
                  onChange={event => set({ dualApprovalRequired: event.target.checked })}
                  className="h-5 w-5 accent-indigo-700"
                />
                اعتماد مزدوج
                <HelpTip k="policyEditor.dualApproval" />
              </label>
              <p data-testid="dual-approval-help" className="mt-1">
                مفعّل: يلزم اعتمادان من شخصين مستقلين لكل مبلغ في هذا البرنامج، أيًا كانت قيمته. وعند
                إيقافه يكفي اعتماد واحد من صاحب اعتماد مستقل، ولا يُترك الاقتراح «قيد الاعتماد».
              </p>
              <p className="mt-2">
                <b>ضابط قبل أي صرف مستقبلي:</b> التحقق من جهة الاستلام إلزامي. لا توجد هنا دفعة أو
                أمر تنفيذ أو بيانات حسابات.
              </p>
            </div>
            <label className="text-xs font-black text-slate-700 sm:col-span-2">
              إرشاد داخلي للمراجعة
              <HelpTip k="policyEditor.benefitGuidance" />
              <textarea
                value={value.recipientGuidance}
                onChange={event => set({ recipientGuidance: event.target.value })}
                className="mt-2 min-h-20 w-full rounded-xl border border-indigo-200 bg-white p-3 text-sm"
                placeholder="اكتب منطق الاقتراح وحدوده للفريق"
              />
            </label>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * حد الاعتماد الأعلى من النص: فارغ = null، ورقم غير سالب بخانتين على الأكثر، وإلا سبب الرفض. بقارئ المبالغ المشترك (amountInput.ts):
 * الفاصلة للآلاف وحدها (1,500)، والفاصلة في غير موضعها (12,50) ملتبسة فتُرفض ولا تُقرأ كسرًا بصمت.
 */
export function higherTierAboveOf(text: string): { value: number | null; issue: string | null } {
  const parsed = parseAmountInput(text);
  if (parsed.error === "ambiguous") return { value: null, issue: AMOUNT_AMBIGUOUS_MESSAGE };
  if (parsed.error) return { value: null, issue: "اكتب الحد رقمًا غير سالب، أو اتركه فارغًا." };
  return { value: parsed.value ?? null, issue: null };
}
const amountTablesOf = (base: Record<string, unknown> | null) => recordsOf(base?.tables);
/** يُعرض قسم معاملات المبلغ لنسخة v2 فيها جدول مبلغ، أو amountPolicy محفوظ، أو قاعدة منفعة من الجدول. */
export const showsAmountPolicy = (
  draft: Pick<EditorDraft, "convention" | "ruleBase" | "benefitRule">
) =>
  draft.convention === "half_open" &&
  (draft.benefitRule?.benefitType === "table_lookup" ||
    amountTablesOf(draft.ruleBase).some(table => table.kind === "amount") ||
    Boolean(draft.ruleBase && "amountPolicy" in draft.ruleBase));

/**
 * معاملات مبلغ النفقة (ruleSchema.amountPolicy) وجداول النسخة للعرض وحده. لا يُحرَّر جدول هنا: الجداول
 * تُبنى من بيانات القالب ببصمتها، والعتبة والعدد المضروب خارج بصمة الجدول، وتعديلهما نسخة جديدة كأي معامل.
 */
function AmountPolicyAndTables({
  draft,
  onPolicy,
}: {
  draft: EditorDraft;
  onPolicy: (policy: AmountPolicyDraft, issue: string | null) => void;
}) {
  const saved = asRecord(draft.ruleBase?.amountPolicy);
  const policy: AmountPolicyDraft = {
    higherTierAbove: typeof saved.higherTierAbove === "number" ? saved.higherTierAbove : null,
    multiplierConcept: (MULTIPLIER_CONCEPTS as readonly unknown[]).includes(saved.multiplierConcept)
      ? (saved.multiplierConcept as MultiplierConcept)
      : "dependents",
    minimumAmount: typeof saved.minimumAmount === "number" ? saved.minimumAmount : null,
  };
  const [text, setText] = useState(
    policy.higherTierAbove === null ? "" : String(policy.higherTierAbove)
  );
  const [minimumText, setMinimumText] = useState(
    policy.minimumAmount == null ? "" : String(policy.minimumAmount)
  );
  const id = React.useId();
  const parsed = higherTierAboveOf(text);
  const parsedMinimum = higherTierAboveOf(minimumText);
  const issue = parsed.issue ?? parsedMinimum.issue;
  const hasMinimum = policy.minimumAmount != null;
  const tables = amountTablesOf(draft.ruleBase);
  return (
    <>
      {showsAmountPolicy(draft) && (
        <section
          data-testid="amount-policy"
          className="mt-5 rounded-2xl border border-violet-200 bg-violet-50/60 p-4"
        >
          <h3 className="font-black text-violet-950">معاملات مبلغ النفقة</h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            أقل مبلغ للنفقة: ما دونه في الجدول لا تستحق معه الأسرة النفقة ولا يُعرض الطلب على اللجنة،
            ولا يُقترح مبلغ أقل منه. والعدد المضروب في حد الفرد يُختار هنا.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-minimum`}>
                أقل مبلغ للنفقة
                <HelpTip k="policyEditor.amountMinimum" />
              </label>
              <input
                id={`${id}-minimum`}
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={minimumText}
                onChange={event => {
                  setMinimumText(event.target.value);
                  const next = higherTierAboveOf(event.target.value);
                  onPolicy(
                    {
                      ...policy,
                      minimumAmount: next.issue ? (policy.minimumAmount ?? null) : next.value,
                    },
                    next.issue ?? parsed.issue
                  );
                }}
                className={input}
                aria-invalid={Boolean(parsedMinimum.issue)}
                aria-describedby={
                  parsedMinimum.issue
                    ? `${id}-minimum-help ${id}-minimum-error`
                    : `${id}-minimum-help`
                }
              />
              <span
                id={`${id}-minimum-help`}
                className="mt-1 block font-normal leading-5 text-slate-500"
              >
                {minimumText.trim()
                  ? "ما دونه في الجدول: لا تستحق الأسرة النفقة، ويسجّل الرئيس عدم العرض بسببه."
                  : "فارغ: لا حد أدنى، ويبقى معنى الحد معلّقًا بسلوك العتبة أدناه."}
              </span>
              {parsedMinimum.issue && (
                <span id={`${id}-minimum-error`} className="mt-1 block font-bold text-rose-800">
                  {parsedMinimum.issue}
                </span>
              )}
            </div>
            <div className="text-xs font-black text-slate-700">
              <label htmlFor={`${id}-tier`}>
                حد الاعتماد الأعلى للنفقة
                <HelpTip k="policyEditor.amountHigherTier" />
              </label>
              <input
                id={`${id}-tier`}
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={text}
                onChange={event => {
                  setText(event.target.value);
                  const next = higherTierAboveOf(event.target.value);
                  onPolicy(
                    {
                      ...policy,
                      higherTierAbove: next.issue ? policy.higherTierAbove : next.value,
                    },
                    next.issue ?? parsedMinimum.issue
                  );
                }}
                className={input}
                aria-invalid={Boolean(parsed.issue)}
                aria-describedby={
                  parsed.issue ? `${id}-tier-help ${id}-tier-error` : `${id}-tier-help`
                }
              />
              <span
                id={`${id}-tier-help`}
                className="mt-1 block font-normal leading-5 text-slate-500"
              >
                {hasMinimum
                  ? text.trim()
                    ? "فوقه «اعتماد أعلى»، وما دونه اعتماد عادي."
                    : "فارغ: كل مبلغ معتمد اعتمادًا عاديًا."
                  : text.trim()
                    ? "فوقه «اعتماد أعلى»، وعنده اعتماد عادي، ودونه محجوز حتى الحسم أو إفراج الإدارة."
                    : "فارغ: كل مبلغ محجوز حتى الحسم أو إفراج الإدارة."}
              </span>
              {parsed.issue && (
                <span id={`${id}-tier-error`} className="mt-1 block font-bold text-rose-800">
                  {parsed.issue}
                </span>
              )}
            </div>
            <label className="text-xs font-black text-slate-700">
              العدد المضروب في حد الفرد
              <HelpTip k="policyEditor.amountMultiplier" />
              <select
                value={policy.multiplierConcept}
                onChange={event =>
                  onPolicy(
                    { ...policy, multiplierConcept: event.target.value as MultiplierConcept },
                    issue
                  )
                }
                className={input}
              >
                {MULTIPLIER_CONCEPTS.map(concept => (
                  <option key={concept} value={concept}>
                    {MULTIPLIER_CONCEPT_LABELS_AR[concept]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
      )}
      {tables.length > 0 && (
        <section
          data-testid="policy-tables"
          aria-label="جداول النسخة"
          className="mt-5 rounded-2xl border border-slate-200 bg-white p-4"
        >
          <h3 className="font-black">جداول النسخة (للعرض فقط)</h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            تُبنى الجداول من المعيار المعتمد كما هو، ولا تُحرَّر هنا؛ تعديلها يكون بنسخة جديدة.
          </p>
          <ul className="mt-3 grid gap-2 md:grid-cols-2">
            {tables.map((table, index) => {
              const cells = Array.isArray(table.cells)
                ? (table.cells as unknown[]).flatMap(row => (Array.isArray(row) ? row : [])).length
                : 0;
              return (
                <li
                  key={String(table.id ?? index)}
                  className="rounded-xl bg-slate-50 p-3 text-xs leading-6"
                >
                  <p className="font-black text-slate-900">
                    {typeof table.titleAr === "string" ? table.titleAr : "جدول محفوظ"}
                  </p>
                  <p>
                    عدد القيم في الجدول{" "}
                    <span dir="ltr" className="tabular-nums">
                      {cells}
                    </span>
                    <AuditOnly>
                      {" "}
                      · المصدر{" "}
                      <bdi dir="ltr">
                        {typeof table.sourceRef === "string" ? table.sourceRef : "—"}
                      </bdi>
                    </AuditOnly>
                  </p>
                  {typeof table.contentHash === "string" && (
                    <AuditOnly>
                      <p className="break-all">
                        البصمة{" "}
                        <span dir="ltr" className="font-mono">
                          {table.contentHash.slice(0, 12)}…
                        </span>
                      </p>
                    </AuditOnly>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

/** حالة الأتمتة لكل منتج (criteria.automationStatus): الشارة، وأسماء بنود السجل الحاجبة وأجزاؤها. لا تُطلب إلا في تبويب السياسات. */
type AutomationRow = {
  supportTypeId: number;
  supportTypeName: string;
  policyVersionId: number | null;
  status: keyof typeof AUTOMATION_STATUS_LABELS_AR;
  blocked: Array<{
    code: string;
    titleAr: string;
    parts: Array<keyof typeof AUTOMATION_PART_LABELS_AR>;
  }>;
};
const AUTOMATION_TONE: Record<AutomationRow["status"], string> = {
  automated: "bg-brand-100 text-brand-900",
  partial: "bg-amber-100 text-amber-950",
  human_study: "bg-slate-200 text-slate-800",
};
const AutomationBadge = ({ status }: { status: AutomationRow["status"] }) => (
  <span
    className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-black ${AUTOMATION_TONE[status]}`}
  >
    {AUTOMATION_STATUS_LABELS_AR[status]}
  </span>
);

function PolicyList({
  policies,
  selectedPolicyId,
  onSelect,
  loading = false,
  error = null,
  onRetry,
}: {
  policies: ReadonlyArray<{
    policy: { id: number; name: string };
    supportType: { id: number; name: string };
    activeVersionId: number | null;
    activeVersionNumber?: number | null;
    activeVersionPolicyId?: number | null;
  }>;
  selectedPolicyId: number | null;
  onSelect: (policyId: number) => void;
  /** حالة criteria.list: التحميل والفشل لا يُعرضان قائمة فارغة. */ loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const automation = trpc.criteria.automationStatus.useQuery(undefined, { retry: false });
  const rows = (automation.data ?? []) as AutomationRow[];
  const byType = new Map(rows.map(row => [row.supportTypeId, row]));
  return (
    <div className="min-w-0 space-y-3">
      <section
        aria-label="حالة الأتمتة لكل برنامج"
        className="rounded-2xl border border-slate-200 bg-white p-4"
      >
        <h2 className="font-black">حالة الأتمتة لكل برنامج</h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          من بنود سجل القرارات الحاجبة للنسخة النشطة. «مؤتمت» يعني أن لا بند ينتظر قرارًا يحجب الحساب
          الآلي، ولا يعني أن النظام يقرر: القرار للجنة دائمًا، وبرامج الشروط والضوابط لا تعطي «مستوفٍ»
          آليًا. «مؤتمت جزئيًا» يحيل الطلبات التي يمسها البند وحدها إلى الدراسة البشرية.
        </p>
        {automation.isLoading ? (
          <p role="status" className="mt-2 text-xs text-slate-600">
            يجري حساب حالة الأتمتة…
          </p>
        ) : automation.error ? (
          <p
            role="alert"
            data-testid="automation-status-error"
            className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
          >
            تعذر حساب حالة الأتمتة: {automation.error.message}
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-2 text-xs text-slate-600">لا برامج بعد.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {rows.map(row => (
              <li
                key={row.supportTypeId}
                data-testid={`automation-status-${row.supportTypeId}`}
                className="rounded-xl bg-slate-50 p-3 text-xs leading-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b className="text-sm">{row.supportTypeName}</b>
                  <AutomationBadge status={row.status} />
                </div>
                {row.policyVersionId === null && (
                  <p className="mt-1 text-slate-600">
                    لا نسخة نشطة لهذا البرنامج؛ كل طلب فيه دراسة بشرية.
                  </p>
                )}
                {row.blocked.length > 0 && (
                  <details className="mt-1">
                    <summary className="flex min-h-11 cursor-pointer items-center font-bold">
                      الأجزاء المحجوبة (
                      <span dir="ltr" className="tabular-nums">
                        {row.blocked.length}
                      </span>
                      )
                    </summary>
                    <ul className="space-y-1.5">
                      {row.blocked.map(item => (
                        <li key={item.code} className="rounded-lg bg-white p-2">
                          <span className="font-bold">{item.titleAr}</span>
                          <AuditChip code={item.code} />
                          <span className="block text-slate-600">
                            الجزء:{" "}
                            {item.parts
                              .map(part => AUTOMATION_PART_LABELS_AR[part] ?? part)
                              .join("، ")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {loading ? (
        <LoadingState label="يجري تحميل المعايير" />
      ) : error ? (
        <ErrorState message={`تعذر تحميل المعايير: ${error}`} onRetry={onRetry} />
      ) : policies.length === 0 ? (
        <EmptyState message="لا معايير بعد. أنشئ نوع دعم ثم مسودة معيار." />
      ) : null}
      {!loading &&
        !error &&
        policies.map(item => {
          const status = byType.get(item.supportType.id)?.status;
          return (
            <button
              key={item.policy.id}
              onClick={() => onSelect(item.policy.id)}
              className={`min-h-11 w-full rounded-2xl border p-4 text-right ${selectedPolicyId === item.policy.id ? "border-brand-700 bg-brand-50" : "border-slate-200 bg-white"}`}
            >
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-brand-700">{item.supportType.name}</span>
                {status && <AutomationBadge status={status} />}
              </span>
              <span className="mt-1 block font-black">{item.policy.name}</span>
              <span className="mt-1 block text-xs text-slate-500">
                {!item.activeVersionId
                  ? "لا توجد نسخة نشطة"
                  : item.activeVersionPolicyId === item.policy.id &&
                      item.activeVersionNumber != null
                    ? `النسخة النشطة: ${item.activeVersionNumber}`
                    : "النسخة النشطة لهذا النوع من معيار آخر"}
              </span>
            </button>
          );
        })}
    </div>
  );
}

type VersionComparison = {
  baseline: { versionNumber: number; status: string; changeSummary: string };
  comparison: { versionNumber: number; status: string; changeSummary: string };
  summary: { additions: number; removals: number; modifications: number };
  changes: Array<{
    section: string;
    label: string;
    before: string;
    after: string;
    kind: "added" | "removed" | "changed";
  }>;
};
function VersionComparisonContent({ data }: { data: VersionComparison }) {
  const badge = { added: "أضيف", removed: "حذف", changed: "تغيّر" } as const;
  return (
    <div className="mt-5 space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl bg-brand-50 p-4 text-center">
          <b className="text-xl text-brand-900">{data.summary.additions}</b>
          <p className="mt-1 text-xs text-brand-900">إضافات</p>
        </div>
        <div className="rounded-2xl bg-amber-50 p-4 text-center">
          <b className="text-xl text-amber-900">{data.summary.modifications}</b>
          <p className="mt-1 text-xs text-amber-900">تغييرات</p>
        </div>
        <div className="rounded-2xl bg-rose-50 p-4 text-center">
          <b className="text-xl text-rose-900">{data.summary.removals}</b>
          <p className="mt-1 text-xs text-rose-900">حذوفات</p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <article className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-black text-slate-500">
            النسخة المرجعية: {data.baseline.versionNumber}
          </p>
          <p className="mt-2 text-sm leading-6 text-slate-700">
            {data.baseline.changeSummary || "لا يوجد ملخص تغيير."}
          </p>
        </article>
        <article className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4">
          <p className="text-xs font-black text-indigo-800">
            النسخة المقارنة: {data.comparison.versionNumber}
          </p>
          <p className="mt-2 text-sm leading-6 text-indigo-900">
            {data.comparison.changeSummary || "لا يوجد ملخص تغيير."}
          </p>
        </article>
      </div>
      {data.changes.length ? (
        <div className="space-y-3">
          {data.changes.map((change, index) => (
            <article
              key={`${change.section}-${change.label}-${index}`}
              className="rounded-2xl border border-slate-200 bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-black text-indigo-700">{change.section}</p>
                  <h3 className="mt-1 font-black text-slate-950">{change.label}</h3>
                </div>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-black text-slate-700">
                  {badge[change.kind]}
                </span>
              </div>
              <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <p className="rounded-xl bg-slate-50 p-3 leading-6 text-slate-700">
                  <b>قبل:</b> {change.before}
                </p>
                <p className="rounded-xl bg-indigo-50 p-3 leading-6 text-indigo-950">
                  <b>بعد:</b> {change.after}
                </p>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="rounded-2xl border border-brand-200 bg-brand-50 p-5 text-sm leading-6 text-brand-950">
          لا توجد فروقات تشغيلية بين النسختين في الأهلية أو المصادر أو المرفقات أو الاستثناءات أو
          قاعدة المنفعة.
        </p>
      )}
    </div>
  );
}

function ComparisonExportActions({ data }: { data: VersionComparison }) {
  const [message, setMessage] = useState("");
  const copy = async () => {
    await navigator.clipboard?.writeText(policyComparisonToMarkdown(data));
    setMessage("تم نسخ تقرير المقارنة. يمكنك لصقه ومشاركته مع الفريق.");
  };
  return (
    <div className="mt-5 rounded-2xl border border-indigo-200 bg-white p-4">
      <p className="text-sm font-black text-indigo-950">مشاركة التقرير</p>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        يقتصر التصدير على فروقات السياسة والمنفعة. لا يضم بيانات متقدمين ولا ينشئ قرارًا أو صرفًا.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <button
          onClick={copy}
          className="min-h-11 rounded-xl border border-indigo-300 bg-white px-4 py-3 text-sm font-black text-indigo-900"
        >
          نسخ التقرير
        </button>
        <button
          onClick={() => downloadPolicyComparisonMarkdown(data)}
          className="min-h-11 rounded-xl bg-indigo-800 px-4 py-3 text-sm font-black text-white"
        >
          تنزيل نسخة نصية من التقرير
        </button>
      </div>
      {message && (
        <p role="status" className="mt-3 text-xs font-bold text-brand-800">
          {message}
        </p>
      )}
    </div>
  );
}

function VersionComparisonView({ data }: { data: VersionComparison }) {
  return (
    <>
      <ComparisonExportActions data={data} />
      <OfficialPdfExportAction data={data} />
      <VersionComparisonContent data={data} />
    </>
  );
}

function OfficialPdfExportAction({ data }: { data: VersionComparison }) {
  const org = useOrganization();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const download = async () => {
    setLoading(true);
    try {
      const { downloadPolicyComparisonPdf } = await import("@/lib/policyComparisonPdf");
      await downloadPolicyComparisonPdf(data, org.nameAr, org.colors.primary);
      setMessage("تم إنشاء الوثيقة الرسمية من فروقات السياسة فقط.");
    } catch {
      setMessage(
        "تعذر إنشاء وثيقة PDF الآن. تحقق من اتصالك بالشبكة ثم أعد المحاولة، وإن تكرر الخطأ فأعد تحميل الصفحة."
      );
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="mt-3 rounded-2xl border border-brand-200 bg-brand-50 p-4">
      <p className="text-sm font-black text-brand-950">وثيقة رسمية قابلة للتنزيل</p>
      <p className="mt-1 text-xs leading-5 text-brand-900">
        قالب رسمي عربي يحمل فروقات النسختين وملخصها؛ ولا يضم بيانات متقدمين أو بيانات بنكية أو أمر
        صرف.
      </p>
      <button
        onClick={download}
        disabled={loading}
        className="min-h-11 mt-3 w-full rounded-xl bg-brand-800 px-4 py-3 text-sm font-black text-white disabled:opacity-50"
      >
        {loading ? "يجري إعداد الوثيقة…" : "تنزيل الوثيقة الرسمية"}
      </button>
      {message && (
        <p role="status" className="mt-3 text-xs font-bold text-brand-800">
          {message}
        </p>
      )}
    </div>
  );
}

// الجملة تذكر الاستثناء المعلن (policy_publish_by_editor، server/routers/criteria.ts) كما تذكره صفحة «ابدأ هنا»، فلا تتناقضان للفريق الصغير.
export const SEPARATION_RULE_TEXT =
  "لا ينشر النسخة من أنشأها أو حررها آخر مرة؛ ينشرها صاحب اعتماد آخر. وإن لم يوجد غيره يقبل النظام نشرها منه استثناءً معلنًا يظهر في سجل التدقيق.";

/**
 * نص القاعدة 5 حين يكون المشاهد منشئ النسخة أو آخر محرر لها، أو null. تنبيه لا مانع: policy_publish_by_editor شق قابل
 * فالخادم وحده يقرر بالاحتياطي (يرفض مع ناشر مستقل متاح ويسمّي دوره، وإلا يقبل ويسجّل استثناءً معلنًا).
 */
export function publishSeparationIssue(
  userId: number | null | undefined,
  version: { createdByUserId?: number | null; updatedByUserId?: number | null }
): string | null {
  if (userId == null) return null;
  if (version.createdByUserId === userId)
    return "أنشأت هذه النسخة، فلا يجوز أن تنشرها بنفسك. ينشرها صاحب اعتماد آخر.";
  if (version.updatedByUserId === userId)
    return "حررت هذه النسخة آخر مرة، فلا يجوز أن تنشرها بنفسك. ينشرها صاحب اعتماد آخر.";
  return null;
}

// ── الإصدارات والنشر المجدول والمدقق ──

/** الأرقام بأرقام لاتينية وفواصل آلاف، وتُعرض داخل dir="ltr" فلا تنعكس في السطر العربي. */
const BOUND_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export const formatBound = (value: number) => BOUND_FORMAT.format(value);

/**
 * وصف شريحة نصف مفتوحة [min, max) بالعربية: «من 2,001 إلى أقل من 4,001 (يُكتب في المصدر: 2,001–4,000)».
 * المصدر يكتب الحد الأعلى شاملًا، فالمكافئ المكتوب للعددين الصحيحين هو max − 1.
 */
export function describeHalfOpenBand(min?: number, max?: number): string {
  const integral = (value?: number) => value !== undefined && Number.isInteger(value);
  if (min !== undefined && max !== undefined)
    return `من ${formatBound(min)} إلى أقل من ${formatBound(max)}${integral(min) && integral(max) && max - 1 >= min ? ` (يُكتب في المصدر: ${formatBound(min)}–${formatBound(max - 1)})` : ""}`;
  if (min !== undefined)
    return `من ${formatBound(min)} فأكثر${integral(min) && min > 0 ? ` (يُكتب في المصدر: أكثر من ${formatBound(min - 1)})` : ""}`;
  if (max !== undefined) return `أقل من ${formatBound(max)}`;
  return "غير محدد";
}

/**
 * فحوص الشرائح نصف المفتوحة التي تمنع الحفظ (بدلالة المدقق): حدود صحيحة، ولا تداخل، والمجال يبدأ من 0 وينتهي بـ ∞.
 * الكسور مسموحة. الفجوة لا تمنع (المدقق يصنفها تنبيهًا)، فتظهر في halfOpenBandWarnings.
 */
export function halfOpenBandIssues(factor: Pick<Factor, "label" | "bands">): string[] {
  const issues: string[] = [];
  const ranges = factor.bands.map(band => ({
    band,
    min: toNumber(band.min),
    max: toNumber(band.max),
  }));
  for (const range of ranges) {
    if (range.min === undefined || !Number.isFinite(range.min))
      issues.push(`الشريحة «${range.band.label}» في سؤال «${factor.label}» تحتاج حدًا أدنى («من»).`);
    else if (range.max !== undefined && (!Number.isFinite(range.max) || range.max <= range.min))
      issues.push(`في الشريحة «${range.band.label}» يجب أن يكون «إلى أقل من» أكبر من «من».`);
  }
  const ordered = ranges
    .filter(range => range.min !== undefined)
    .sort((left, right) => Number(left.min) - Number(right.min));
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous.max === undefined || Number(current.min) < previous.max)
      issues.push(
        `يوجد تداخل بين «${previous.band.label}» و«${current.band.label}» في سؤال «${factor.label}»: الشريحة التالية تبدأ قبل نهاية السابقة.`
      );
  }
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first && Number(first.min) > 0)
    issues.push(
      `شرائح «${factor.label}» تبدأ من ${formatBound(Number(first.min))} لا من 0؛ أضف شريحة صريحة للقيم الأدنى بأثرها.`
    );
  if (last && last.max !== undefined)
    issues.push(
      `اترك «إلى أقل من» فارغًا في آخر شريحة من «${factor.label}» حتى تغطي كل القيم الأعلى.`
    );
  return issues;
}

/** فجوات الشرائح نصف المفتوحة: لا تمنع الحفظ، لكن القيم فيها تُحال بلا نقاط، فيُنبَّه إليها. */
export function halfOpenBandWarnings(factor: Pick<Factor, "label" | "bands">): string[] {
  const ordered = factor.bands
    .map(band => ({ band, min: toNumber(band.min), max: toNumber(band.max) }))
    .filter(range => range.min !== undefined)
    .sort((left, right) => Number(left.min) - Number(right.min));
  const warnings: string[] = [];
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous.max !== undefined && Number(current.min) > previous.max)
      warnings.push(
        `فجوة بين «${previous.band.label}» و«${current.band.label}»: القيم من ${formatBound(previous.max)} إلى أقل من ${formatBound(Number(current.min))} تُحال بلا نقاط. اجعل «من» في التالية = ${formatBound(previous.max)} إن لم تكن الفجوة مقصودة.`
      );
  }
  return warnings;
}

/** شكل القيمة لمفاهيم القاموس الأساسية كما في قالب (policyTemplatesV2): الدخل مالي بمنزلتين، والمعالون والعمر أعداد صحيحة. */
const CONCEPT_VALUE_SCHEMAS: Record<string, FactorValueSchema> = {
  monthlyIncome: { min: 0, precision: 2, unit: "SAR" },
  dependents: { min: 0, precision: 0, unit: "count" },
  age: { min: 0, precision: 0, unit: "years" },
};
type DictionaryField = {
  key: string;
  kind?: string | null;
  unitLabel?: string | null;
  valueSchema?: unknown;
};
const finiteOrUndefined = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * شكل قيمة المفهوم: valueSchema المعلن في القاموس (type/min/max/precision/currency) فوق الشكل المعروف للمفهوم
 * والمفهوم المالي (عملة معلنة أو وحدة «ريال») بدقة منزلتين. مفهوم مجهول بلا إعلان: لا شكل، ولا يُختلق.
 */
export function conceptValueSchema(
  fieldKey: string,
  field?: DictionaryField | null
): FactorValueSchema | undefined {
  const declared =
    field?.valueSchema && typeof field.valueSchema === "object" && !Array.isArray(field.valueSchema)
      ? (field.valueSchema as Record<string, unknown>)
      : {};
  const currency =
    typeof declared.currency === "string" && declared.currency ? declared.currency : undefined;
  const money = Boolean(currency) || /ريال/.test(field?.unitLabel ?? "");
  const known =
    CONCEPT_VALUE_SCHEMAS[fieldKey] ?? (money ? { min: 0, precision: 2, unit: "SAR" } : undefined);
  const min = finiteOrUndefined(declared.min);
  const max = finiteOrUndefined(declared.max);
  const precision = Number.isInteger(declared.precision)
    ? Number(declared.precision)
    : declared.type === "integer"
      ? 0
      : known?.precision;
  const shape: FactorValueSchema = {
    ...known,
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(precision === undefined ? {} : { precision }),
    ...(currency ? { unit: currency } : {}),
  };
  return Object.keys(shape).length ? shape : undefined;
}

const UNIT_LABELS: Record<string, string> = { SAR: "ريال", count: "عدد", years: "سنة" };
/** وصف عربي لشكل القيمة يُعرض تحت السؤال؛ الأرقام لاتينية. */
export function describeValueSchema(shape: FactorValueSchema | undefined): string {
  if (!shape) return "شكل القيمة: غير معلن، فلا تُحال القيم بسبب الدقة ولا يُفحص المجال.";
  const parts: string[] = [];
  if (shape.unit) parts.push(`الوحدة ${UNIT_LABELS[shape.unit] ?? shape.unit}`);
  if (shape.precision === 0) parts.push("عدد صحيح بلا كسور");
  else if (shape.precision === 1) parts.push("منزلة عشرية واحدة");
  else if (shape.precision === 2) parts.push("منزلتان عشريتان");
  else if (shape.precision !== undefined) parts.push(`${shape.precision} منازل عشرية`);
  else if (shape.unit === "SAR") parts.push("بلا دقة معلنة، ويمنعها المدقق للحقل المالي");
  if (shape.min !== undefined) parts.push(`لا يقل عن ${formatBound(shape.min)}`);
  if (shape.max !== undefined) parts.push(`لا يزيد على ${formatBound(shape.max)}`);
  return `شكل القيمة: ${parts.join("، ")}. القيمة الأدق من الدقة المعلنة تُحال إلى الدارس ولا توضع في شريحة.`;
}
const shapeSummary = (shape: FactorValueSchema) =>
  describeValueSchema(shape)
    .replace(/^شكل القيمة: /, "")
    .split(". ")[0];

type SavedRecord = Record<string, unknown>;
const recordsOf = (value: unknown): SavedRecord[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is SavedRecord =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item)
      )
    : [];
const VISIBLE_EFFECTS = new Set(["referral", "evidence_request", "hard_block"]);
/** الأثر الظاهر الجديد لشريحة: رمز الإحالة معرّف الشريحة، ونوع الدليل الافتراضي، فلا يُختلق رمز قرار. */
const freshVisibleEffect = (band: Band, effect: RuleEffect): SavedRecord =>
  effect.type === "referral"
    ? { type: "referral", code: band.id, message: effect.message }
    : effect.type === "evidence_request"
      ? { type: "evidence_request", evidenceType: "supporting_document", message: effect.message }
      : { type: "hard_block", message: effect.message };

/**
 * آثار الشريحة بعد التحرير مدموجة فوق المحفوظ: المحرر يعرض النقاط وأثرًا ظاهرًا واحدًا (أول إحالة أو طلب دليل أو مانع)
 * فيُحدَّث هذان في مكانهما ويبقى كل أثر آخر كما حُفظ: decision_required، والإحالات الإضافية، ورمز الإحالة ونوع الدليل المحفوظان.
 */
function mergeBandEffects(band: Band, saved: SavedRecord | undefined): SavedRecord[] {
  const wanted = band.effect && band.effect.type !== "score" ? band.effect : undefined;
  if (!saved)
    return [
      { type: "score", points: band.score },
      ...(wanted ? [freshVisibleEffect(band, wanted)] : []),
    ];
  const savedEffects = recordsOf(saved.effects);
  const savedVisible = savedEffects.find(effect => VISIBLE_EFFECTS.has(String(effect.type)));
  const effects: SavedRecord[] = [];
  let scored = false;
  let visibleWritten = false;
  for (const effect of savedEffects) {
    if (effect.type === "score" && !scored) {
      effects.push({ ...effect, points: band.score });
      scored = true;
    } else if (effect === savedVisible) {
      visibleWritten = true;
      if (wanted)
        effects.push(
          wanted.type === effect.type
            ? { ...effect, message: wanted.message }
            : freshVisibleEffect(band, wanted)
        );
    } else effects.push(effect);
  }
  if (!scored && band.score !== 0) effects.unshift({ type: "score", points: band.score });
  if (!visibleWritten && wanted) effects.push(freshVisibleEffect(band, wanted));
  return effects;
}

function mergeBandV2(band: Band, kind: Kind, saved: SavedRecord | undefined): SavedRecord {
  const { min: _min, max: _max, equals: _equals, ...kept } = saved ?? {};
  const min = toNumber(band.min);
  const max = toNumber(band.max);
  const bounds =
    kind === "numeric_band"
      ? { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
      : { equals: band.equals ?? band.label };
  return {
    ...kept,
    id: band.id,
    label: band.label,
    sourceText: typeof saved?.sourceText === "string" ? saved.sourceText : band.label,
    ...bounds,
    explanation: band.explanation,
    effects: mergeBandEffects(band, saved),
  };
}

/**
 * السؤال المحفوظ «نفسه» إذا اتفق النوع والمفهوم (fieldId) معًا: عندها فقط يبقى valueSchema المحفوظ وشرائحه وآثارها.
 * إعادة الربط بمفهوم آخر تستبدل شكل القيمة بشكل المفهوم الجديد، وتسقط آثار شرائح المفهوم القديم (ومنها «قرار مطلوب»).
 * والسؤال الرقمي بلا شكل محفوظ يُكمَّل بشكل مفهومه، فلا يُحفظ الدخل بلا دقة.
 */
function mergeFactorV2(factor: Factor, saved: SavedRecord | undefined): SavedRecord {
  const sameQuestion = saved?.kind === factor.kind && saved?.fieldId === factor.fieldId;
  const { valueSchema: savedShape, ...kept } = saved ?? {};
  const savedBands = sameQuestion ? recordsOf(saved?.bands) : [];
  const keptShape =
    sameQuestion && savedShape !== undefined && savedShape !== null ? savedShape : undefined;
  const valueSchema =
    factor.kind === "numeric_band"
      ? (factor.valueSchema ?? keptShape ?? conceptValueSchema(factor.fieldId))
      : keptShape;
  return {
    ...kept,
    ...(valueSchema !== undefined ? { valueSchema } : {}),
    id: factor.id,
    fieldId: factor.fieldId,
    label: factor.label,
    kind: factor.kind,
    stage: factor.stage,
    required: factor.required,
    sourceKey: factor.sourceKey,
    matchPolicy: typeof saved?.matchPolicy === "string" ? saved.matchPolicy : "unique",
    bands: factor.bands.map(band =>
      mergeBandV2(
        band,
        factor.kind,
        savedBands.find(item => item.id === band.id)
      )
    ),
  };
}

/**
 * ruleSchema v2 من المحرر: نمط النقاط، والحدود نصف مفتوحة، والأثر مركب (نقاط ثم إحالة أو طلب دليل).
 * `base` هو المحفوظ كما قُرئ: يُدمج المحرر فوقه، فتبقى pendingDecisions والشروط والضوابط والمجموعات والجداول ونمط التقييم
 * وvalueSchema وآثار decision_required كما هي. فتعديل ملخص التغيير لا يحوّل قالب إلى قاعدة بلا قرارات معلقة.
 */
export function toRuleSchemaV2(
  draft: Pick<EditorDraft, "threshold" | "factors" | "exceptions" | "publicDecisionNote">,
  base?: Record<string, unknown> | null
): Record<string, unknown> {
  const saved = base ?? {};
  const savedFactors = recordsOf(saved.factors);
  const voteFactor = draft.factors.find(factor => factor.stage === "committee");
  const {
    voteFactorId: _savedVote,
    threshold: _savedThreshold,
    ...savedScoring
  } = asRecord(saved.scoring);
  const keepExceptions = !base || draft.exceptions.length > 0 || "exceptions" in saved;
  const { exceptions: _savedExceptions, scoring: _savedScoringRaw, ...kept } = saved;
  const scorePattern = (kept.assessmentPattern ?? "score_threshold") === "score_threshold";
  return {
    assessmentPattern: "score_threshold",
    conditions: [],
    controls: [],
    groups: [],
    tables: [],
    pendingDecisions: [],
    ...kept,
    schemaVersion: 2,
    boundaryConvention: "lower_inclusive_upper_exclusive",
    ...(scorePattern
      ? {
          scoring: {
            ...savedScoring,
            ...(draft.threshold === null ? {} : { threshold: draft.threshold }),
            ...(voteFactor ? { voteFactorId: voteFactor.id } : {}),
          },
        }
      : {}),
    factors: draft.factors.map(factor =>
      mergeFactorV2(
        factor,
        savedFactors.find(item => item.id === factor.id)
      )
    ),
    ...(keepExceptions ? { exceptions: draft.exceptions } : {}),
    publicDecisionNote: draft.publicDecisionNote,
  };
}

/** ما يحفظه المحرر من ruleSchema دون أن يعرضه، ليعرف المحرر أنه باقٍ. */
export function preservedRuleNotes(base: Record<string, unknown> | null | undefined): string[] {
  if (!base) return [];
  const notes: string[] = [];
  const pending = recordsOf(base.pendingDecisions)
    .map(item => String(item.code ?? ""))
    .filter(Boolean);
  if (pending.length)
    notes.push(
      `قرارات معلّقة تعلنها النسخة، ولا يُحسب الجزء المتأثر بها آليًا حتى تُحسم: ${pending.map(code => `«${decisionTitleAr(code)}»`).join("، ")}.`
    );
  const decisionBands = recordsOf(base.factors).flatMap(factor =>
    recordsOf(factor.bands)
      .filter(band => recordsOf(band.effects).some(effect => effect.type === "decision_required"))
      .map(band => `«${String(band.label ?? band.id)}»`)
  );
  if (decisionBands.length)
    notes.push(`شرائح عليها «قرار مطلوب» تبقى كما هي: ${decisionBands.join("، ")}.`);
  const extraEffects = recordsOf(base.factors).reduce(
    (total, factor) =>
      total +
      recordsOf(factor.bands).reduce(
        (sum, band) =>
          sum +
          Math.max(
            0,
            recordsOf(band.effects).filter(effect => VISIBLE_EFFECTS.has(String(effect.type)))
              .length - 1
          ),
        0
      ),
    0
  );
  if (extraEffects) notes.push(`آثار إضافية في بعض الشرائح لا يعرضها المحرر: ${extraEffects}.`);
  // نمط الشروط والضوابط: ConditionsBuilder يحرر الشروط والضوابط والمجموعات، فلا تُعلن «باقية كما حُفظت».
  const conditionsPattern = base.assessmentPattern === "conditions_controls_committee";
  const structural = (
    [
      ["conditions", "شروط"],
      ["controls", "ضوابط"],
      ["groups", "مجموعات"],
      ["tables", "جداول"],
    ] as const
  )
    .filter(([key]) => !conditionsPattern || key === "tables")
    .map(
      ([key, label]) =>
        [label, Array.isArray(base[key]) ? (base[key] as unknown[]).length : 0] as const
    )
    .filter(([, count]) => count > 0);
  if (structural.length)
    notes.push(
      `عناصر بنيوية تبقى كما حُفظت: ${structural.map(([label, count]) => `${label} ${count}`).join("، ")}.`
    );
  const shapes = recordsOf(base.factors)
    .filter(
      factor =>
        factor.valueSchema &&
        typeof factor.valueSchema === "object" &&
        !Array.isArray(factor.valueSchema)
    )
    .map(
      factor =>
        `«${String(factor.label ?? factor.id)}» (${shapeSummary(factor.valueSchema as FactorValueSchema)})`
    );
  if (shapes.length)
    notes.push(
      `شكل القيمة المحفوظ يبقى ما دام السؤال مربوطًا بالمفهوم نفسه، ويُستبدل بشكل المفهوم الجديد عند إعادة الربط: ${shapes.join("، ")}.`
    );
  if (
    typeof base.assessmentPattern === "string" &&
    base.assessmentPattern !== "score_threshold" &&
    !conditionsPattern
  )
    notes.push(`نمط التقييم المحفوظ (${base.assessmentPattern}) يبقى كما هو.`);
  return notes;
}

/** يقرأ شرائح v2 إلى شكل المحرر: النقاط من أثر score، والأثر الظاهر أول أثر غير النقاط. */
function bandFromV2(raw: Record<string, unknown>, fallbackId: string): Band {
  const effects = Array.isArray(raw.effects) ? (raw.effects as Array<Record<string, unknown>>) : [];
  const score = Number(effects.find(effect => effect.type === "score")?.points ?? 0);
  const other = effects.find(
    effect =>
      effect.type === "referral" ||
      effect.type === "evidence_request" ||
      effect.type === "hard_block"
  );
  return {
    id: String(raw.id ?? fallbackId),
    label: String(raw.label ?? "شريحة"),
    min: toNumber(raw.min),
    max: toNumber(raw.max),
    equals: raw.equals == null ? undefined : String(raw.equals),
    score,
    explanation: String(raw.explanation ?? ""),
    effect: {
      type: (other?.type as EffectType | undefined) ?? "score",
      message: String(other?.message ?? raw.explanation ?? ""),
    },
  };
}

type VersionRow = {
  id: number;
  status: string;
  effectiveFrom?: Date | string | null;
  effectiveTo?: Date | string | null;
  intakeSuspendedAt?: Date | string | null;
  intakeSuspensionNote?: string | null;
  existingFilesDisposition?: string | null;
  contentHash?: string | null;
  existingFiles?: { undecided: number; withCommittee: number; moved: number };
};
const asDate = (value: Date | string | null | undefined) => (value ? new Date(value) : null);
export const riyadhText = (value: Date) => {
  const parts = formatRiyadhDateTime(value);
  return `${parts.dateAr}، ${parts.timeAr}`;
};

/** حالة النسخة للعرض: النشطة هي المؤشر، والمجدولة منشورة لم يحن موعدها. */
export function versionStatusLabel(
  version: VersionRow,
  activeVersionId: number | null | undefined,
  now: Date = new Date()
): { label: string; tone: string } {
  if (version.status === "draft") return { label: "مسودة", tone: "bg-amber-100 text-amber-900" };
  if (version.status === "retired") return { label: "سابقة", tone: "bg-slate-200 text-slate-700" };
  if (version.id === activeVersionId) return { label: "نشطة", tone: "bg-brand-100 text-brand-800" };
  const from = asDate(version.effectiveFrom);
  if (from && from.getTime() > now.getTime())
    return { label: "مجدولة", tone: "bg-sky-100 text-sky-900" };
  return { label: "منشورة بانتظار التفعيل", tone: "bg-sky-100 text-sky-900" };
}

export function windowText(
  version: Pick<VersionRow, "effectiveFrom" | "effectiveTo">
): string | null {
  const from = asDate(version.effectiveFrom);
  if (!from) return null;
  const to = asDate(version.effectiveTo);
  return `تسري من ${riyadhText(from)}${to ? ` إلى ما قبل ${riyadhText(to)}` : " بلا نهاية محددة"}`;
}

/** قيمة حقل datetime-local تُقرأ بتوقيت الرياض كما تُعرض المواعيد، لا بتوقيت الجهاز. */
const fromLocalInput = fromRiyadhLocalInput;
/** فحص الجدولة قبل الإرسال (الخادم يعيد الفحص): «يسري من» لا يسبق الآن، و«حتى» بعده. */
export function scheduleIssue(
  fromValue: string,
  toValue: string,
  now: Date = new Date()
): string | null {
  const from = fromLocalInput(fromValue);
  if (!from) return "اختر موعد «يسري من» للجدولة، أو استعمل «نشر الآن».";
  if (from.getTime() < now.getTime()) return "لا نشر بأثر رجعي: اختر موعدًا لاحقًا للآن.";
  const to = fromLocalInput(toValue);
  if (toValue && !to) return "موعد «حتى» غير صالح.";
  if (to && to.getTime() <= from.getTime())
    return "«حتى» يجب أن يأتي بعد «يسري من»؛ النافذة تشمل بدايتها ولا تشمل نهايتها.";
  return null;
}

type Finding = {
  severity: PolicyFindingSeverity;
  code: string;
  messageAr: string;
  path: string;
  decisionCode?: string;
};
const FINDING_TONES: Record<PolicyFindingSeverity, { box: string; dot: string; hint: string }> = {
  error: {
    box: "border-rose-200 bg-rose-50 text-rose-950",
    dot: "bg-rose-600",
    hint: "يمنع النشر حتى يُصحح.",
  },
  decision_required: {
    box: "border-amber-200 bg-amber-50 text-amber-950",
    dot: "bg-amber-500",
    hint: "لا يمنع النشر ما دام بندًا مسجلًا في سجل القرارات، ولا يُحسب الجزء المتأثر آليًا حتى يُحسم.",
  },
  warning: {
    box: "border-sky-200 bg-sky-50 text-sky-950",
    dot: "bg-sky-600",
    hint: "تنبيه قابل للتفسير، لا يمنع النشر.",
  },
};

/**
 * لوحة نتائج المدقق بثلاثة ألوان: خطأ يمنع، وقرار مطلوب، وتنبيه. فشل الفحص تنبيه بسببه مع إعادة المحاولة، ولا تُعرض «لا ملاحظات» إلا
 * لنتيجة وصلت فعلًا. grouped (خطوة المراجعة): الملاحظات مجمعة بخطوتها، وكل مجموعة مطوية بعددها.
 */
export function FindingsPanel({
  findings,
  loading,
  title = "نتائج المدقق",
  error,
  onRetry,
  grouped = false,
}: {
  findings?: readonly Finding[] | null;
  loading?: boolean;
  title?: string;
  error?: string | null;
  onRetry?: () => void;
  grouped?: boolean;
}) {
  if (loading)
    return (
      <p role="status" className="text-xs text-slate-500">
        يجري فحص النسخة…
      </p>
    );
  if (error)
    return (
      <div
        role="alert"
        data-testid="findings-error"
        className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-950"
      >
        <p className="font-black">تعذر فحص النسخة: {error}</p>
        <p className="mt-1">لا تُعرف نتائج المدقق الآن، فلا تعدّ النسخة سليمة حتى ينجح الفحص.</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 min-h-11 w-full rounded-lg border border-rose-300 bg-white px-3 text-sm font-black text-rose-900 sm:w-auto"
          >
            أعد المحاولة
          </button>
        )}
      </div>
    );
  if (!findings)
    return (
      <p
        role="status"
        className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700"
      >
        لم تصل نتائج المدقق بعد.
      </p>
    );
  const list = findings;
  const counts = POLICY_FINDING_SEVERITIES.map(severity => ({
    severity,
    count: list.filter(item => item.severity === severity).length,
  }));
  const item = (finding: Finding, index: number) => (
    <li
      key={`${finding.code}-${index}`}
      data-severity={finding.severity}
      className={`rounded-lg border p-2 text-xs leading-5 ${FINDING_TONES[finding.severity].box}`}
    >
      <b>
        {POLICY_FINDING_SEVERITY_LABELS_AR[finding.severity]}
        {finding.decisionCode ? (
          <>
            {" "}
            (<DecisionCode code={finding.decisionCode} />)
          </>
        ) : null}
        :
      </b>{" "}
      {finding.messageAr}
      <span className="block opacity-75">{FINDING_TONES[finding.severity].hint}</span>
    </li>
  );
  const body = !list.length ? (
    <p className="mt-2 text-xs text-brand-800">لا ملاحظات على هذه النسخة.</p>
  ) : grouped ? (
    <div className="mt-2 space-y-2">
      {groupFindingsByStep(list as readonly PolicyFinding[]).map(group => {
        const errors = group.findings.filter(finding => finding.severity === "error").length;
        return (
          <details
            key={group.step}
            data-testid={`findings-group-${group.step}`}
            className={`rounded-lg border px-2 ${errors ? "border-rose-200 bg-rose-50/60" : "border-slate-200 bg-slate-50"}`}
          >
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-xs font-black">
              <span>{stepLabelOf(group.step)}</span>
              <span>
                <span dir="ltr" className="tabular-nums">
                  {group.findings.length}
                </span>{" "}
                ملاحظة
                {errors ? (
                  <>
                    {" "}
                    ·{" "}
                    <span dir="ltr" className="tabular-nums">
                      {errors}
                    </span>{" "}
                    تمنع النشر
                  </>
                ) : null}
              </span>
            </summary>
            <ul className="space-y-2 pb-2">{group.findings.map(item)}</ul>
          </details>
        );
      })}
    </div>
  ) : (
    <ul className="mt-2 space-y-2">{list.map(item)}</ul>
  );
  return (
    <section aria-label={title} className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-black text-slate-800">{title}</p>
        <div className="flex flex-wrap gap-1">
          {counts.map(({ severity, count }) => (
            <span
              key={severity}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-bold ${FINDING_TONES[severity].box}`}
            >
              <span className={`h-2 w-2 rounded-full ${FINDING_TONES[severity].dot}`} />
              {POLICY_FINDING_SEVERITY_LABELS_AR[severity]}: <span dir="ltr">{count}</span>
            </span>
          ))}
        </div>
      </div>
      {body}
    </section>
  );
}

type PublishWindowInput = { effectiveFrom?: Date; effectiveTo?: Date };
type DraftVersion = {
  id: number;
  createdByUserId?: number | null;
  updatedByUserId?: number | null;
};
/**
 * إجراءات مسودة في قائمة النسخ. النشر الفوري إجراء الشاشة الرئيسي فيُعرض في ActionBar الثابت لمسودة واحدة هي «هدف النشر»
 * (الأحدث افتراضًا)، ولغيرها زر يجعلها الهدف. الجدولة والتعديل يبقيان في البطاقة.
 */
function DraftActions({
  version,
  userId,
  canEdit,
  canPublish,
  publishing,
  isTarget,
  onTarget,
  onEdit,
  onPublish,
}: {
  version: DraftVersion & { versionNumber?: number };
  userId?: number;
  canEdit: boolean;
  canPublish: boolean;
  publishing: boolean;
  /** هذه المسودة هي ما ينشره ActionBar. */ isTarget: boolean;
  onTarget: () => void;
  onEdit: () => void;
  onPublish: (window: PublishWindowInput) => void;
}) {
  const issue = canPublish ? publishSeparationIssue(userId, version) : null;
  const findings = trpc.criteria.validateDraft.useQuery({ versionId: version.id });
  const blocking = (findings.data ?? []).some(item => item.severity === "error");
  const [scheduling, setScheduling] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const scheduleError = scheduling ? scheduleIssue(from, to) : null;
  const describedBy = issue
    ? `publish-issue-${version.id}`
    : blocking
      ? `publish-blocked-${version.id}`
      : undefined;
  const blocked = publishing || blocking || findings.isLoading;
  const findingsError = findings.error ? findings.error.message || "خطأ غير معروف" : null;
  return (
    <div className="flex w-full flex-col gap-2 sm:max-w-md">
      <FindingsPanel
        findings={findings.data}
        loading={findings.isLoading}
        error={findingsError}
        onRetry={() => void findings.refetch?.()}
      />
      <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
        {canEdit && (
          <button
            onClick={onEdit}
            className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-bold"
          >
            تعديل
          </button>
        )}
        {canPublish && !isTarget && (
          <button
            type="button"
            onClick={onTarget}
            className="min-h-11 rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm font-black text-brand-900"
          >
            انشر هذه النسخة بدلًا منها
          </button>
        )}
        {canPublish && (
          <button
            onClick={() => setScheduling(current => !current)}
            disabled={blocking}
            aria-expanded={scheduling}
            className="min-h-11 rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm font-black text-brand-900 disabled:opacity-50"
          >
            جدولة النشر
          </button>
        )}
      </div>
      {canPublish && isTarget && (
        <p data-testid="publish-target-note" className="text-xs font-bold leading-5 text-brand-900">
          «نشر الآن» في الشريط السفلي ينشر هذه النسخة.
        </p>
      )}
      {issue && (
        <p
          id={`publish-issue-${version.id}`}
          data-testid="publish-sod-note"
          className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs leading-5 text-amber-900"
        >
          {issue} {SOD_FALLBACK_NOTE}
        </p>
      )}
      {!issue && blocking && canPublish && (
        <p id={`publish-blocked-${version.id}`} className="text-xs leading-5 text-rose-800">
          يمنع المدقق النشر حتى تُصحح الأخطاء الحمراء في المسودة.
        </p>
      )}
      {scheduling && canPublish && (
        <fieldset className="rounded-xl border border-brand-200 bg-brand-50 p-3">
          <legend className="px-1 text-xs font-black text-brand-950">
            نشر بجدولة
            <HelpTip k="policyEditor.publishSchedule" />
          </legend>
          <p className="text-xs leading-5 text-brand-950">
            تبقى النسخة الحالية نشطة حتى «يسري من»، ثم تحل محلها هذه النسخة تلقائيًا. الطلب يُقرأ
            بالنسخة السارية في تاريخه المرجعي، والنافذة تشمل بدايتها ولا تشمل نهايتها. لا يُقبل موعد
            في الماضي.
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="text-xs font-black text-slate-800">
              يسري من
              <HelpTip k="policyEditor.publishFrom" />
              <input
                type="datetime-local"
                dir="ltr"
                value={from}
                onChange={event => setFrom(event.target.value)}
                className={input}
              />
            </label>
            <div>
              <label className="block text-xs font-black text-slate-800">
                حتى (اختياري)
                <HelpTip k="policyEditor.publishTo" />
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={to}
                  onChange={event => setTo(event.target.value)}
                  className={input}
                />
              </label>
              <span className="mt-1 block text-xs text-slate-500">
                اتركه فارغًا لتبقى سارية حتى تحل محلها نسخة لاحقة.
              </span>
            </div>
          </div>
          {scheduleError && (
            <p role="alert" className="mt-2 text-xs font-bold text-rose-800">
              {scheduleError}
            </p>
          )}
          <button
            onClick={() => {
              const effectiveFrom = fromLocalInput(from);
              const effectiveTo = fromLocalInput(to);
              if (scheduleError || !effectiveFrom) return;
              onPublish({ effectiveFrom, ...(effectiveTo ? { effectiveTo } : {}) });
            }}
            disabled={publishing || Boolean(scheduleError)}
            className="mt-3 min-h-11 w-full rounded-lg bg-brand-900 px-3 py-2 text-sm font-black text-white disabled:opacity-50"
          >
            انشر مجدولة
          </button>
        </fieldset>
      )}
      {canPublish && isTarget && (
        <ActionBar
          label="نشر الآن"
          onAction={() => onPublish({})}
          disabled={blocked}
          busy={publishing}
          describedBy={describedBy}
          hint={
            version.versionNumber !== undefined
              ? `ينشر النسخة ${version.versionNumber} لتصبح القاعدة النشطة.`
              : undefined
          }
        />
      )}
    </div>
  );
}

/** «تُعاد» أولًا لأنها الافتراضي. */
const DISPOSITION_OPTIONS: readonly ExistingFilesDisposition[] = [
  DEFAULT_EXISTING_FILES_DISPOSITION,
  ...EXISTING_FILES_DISPOSITIONS.filter(value => value !== DEFAULT_EXISTING_FILES_DISPOSITION),
];

/** أثر الإيقاف بالأعداد قبل التأكيد: مع «تُعاد» تنتظر الطلبات غير المحسومة النسخة التالية ثم تنتقل إليها، ويسقط ملف العرض على اللجنة كله (جولة مفتوحة أو نتيجة تنتظر القرار) كما يفعل invalidate_package. */
function suspensionImpactText(
  disposition: ExistingFilesDisposition,
  files: VersionRow["existingFiles"]
): string {
  if (disposition === "continue_on_version")
    return "يمنع الإيقاف التقديم الجديد على هذه النسخة فقط، وتكمل الطلبات القائمة عليها.";
  const undecided = files?.undecided ?? 0;
  const withCommittee = files?.withCommittee ?? 0;
  const scope =
    undecided > 0
      ? ` (${applicationsCountAr(undecided)}${withCommittee > 0 ? `، منها ${applicationsCountAr(withCommittee)} أمام اللجنة` : ""})`
      : "";
  return `يمنع الإيقاف التقديم الجديد على هذه النسخة. والطلبات القائمة التي لم يصدر فيها قرار${scope} تنتظر النسخة التالية، ثم تنتقل إليها وتُدرس على شروطها. وما كان منها أمام اللجنة يُلغى ملف عرضه وتصويته، ولو انتهت جولته وتنتظر القرار، فيلزم إحالته من جديد. الطلبات المحسومة لا تتغير.`;
}

/** وقف القبول واستئنافه لنسخة منشورة: لصاحب صلاحية النشر، ومصير الملفات القائمة صريح وفعلي. */
function IntakeControls({
  version,
  canPublish,
  onChanged,
}: {
  version: VersionRow;
  canPublish: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [disposition, setDisposition] = useState<ExistingFilesDisposition>(
    DEFAULT_EXISTING_FILES_DISPOSITION
  );
  const [key, setKey] = useState(() => newIdempotencyKey());
  const done = () => {
    setKey(newIdempotencyKey());
    setOpen(false);
    setNote("");
    onChanged();
  };
  const suspend = trpc.criteria.suspendIntake.useMutation({ onSuccess: done });
  const resume = trpc.criteria.resumeIntake.useMutation({ onSuccess: done });
  const suspendedAt = asDate(version.intakeSuspendedAt);
  const suspendedDisposition = suspendedAt
    ? effectiveDisposition({
        intakeSuspendedAt: suspendedAt,
        existingFilesDisposition: version.existingFilesDisposition,
      })
    : null;
  const error = suspend.error?.message ?? resume.error?.message;
  return (
    <div className="mt-3 space-y-2">
      {suspendedAt ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-950">
          <b>القبول موقوف منذ {riyadhText(suspendedAt)}.</b>
          {version.intakeSuspensionNote && (
            <span className="block">{version.intakeSuspensionNote}</span>
          )}
          {suspendedDisposition && (
            <span className="block">
              {EXISTING_FILES_DISPOSITION_LABELS_AR[suspendedDisposition]}
            </span>
          )}
          {suspendedDisposition === "reassess_on_successor" &&
            (version.existingFiles?.moved ?? 0) > 0 && (
              <span className="block font-bold">
                انتقل إلى النسخة الجديدة: {applicationsCountAr(version.existingFiles!.moved)}
              </span>
            )}
          {suspendedDisposition === "reassess_on_successor" &&
            (version.existingFiles?.undecided ?? 0) > 0 && (
              <span className="block font-bold">
                بانتظار النسخة التالية: {applicationsCountAr(version.existingFiles!.undecided)}
              </span>
            )}
          {canPublish && (
            <button
              onClick={() => resume.mutate({ versionId: version.id, idempotencyKey: key })}
              disabled={resume.isPending}
              className="mt-2 min-h-11 w-full rounded-lg bg-white px-3 py-2 text-sm font-black text-rose-900 ring-1 ring-rose-300 disabled:opacity-50 sm:w-auto"
            >
              استئناف القبول
            </button>
          )}
        </div>
      ) : (
        canPublish && (
          <>
            <button
              onClick={() => setOpen(current => !current)}
              aria-expanded={open}
              className="min-h-11 rounded-lg border border-rose-200 bg-white px-3 py-2 text-sm font-bold text-rose-900"
            >
              إيقاف القبول على هذه النسخة
            </button>
            {open && (
              <div className="rounded-xl border border-rose-200 bg-white p-3">
                <label className="block text-xs font-black text-slate-800">
                  سبب الإيقاف
                  <HelpTip k="policyEditor.suspendReason" />
                  <textarea
                    value={note}
                    onChange={event => setNote(event.target.value)}
                    className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
                    placeholder="مثال: مراجعة جدول النفقة قبل اعتماده"
                  />
                </label>
                <label className="mt-2 block text-xs font-black text-slate-800">
                  مصير الطلبات القائمة
                  <HelpTip k="policyEditor.suspendExistingFiles" />
                  <select
                    value={disposition}
                    onChange={event =>
                      setDisposition(event.target.value as ExistingFilesDisposition)
                    }
                    className={input}
                  >
                    {DISPOSITION_OPTIONS.map(value => (
                      <option key={value} value={value}>
                        {EXISTING_FILES_DISPOSITION_LABELS_AR[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <p
                  className="mt-2 text-xs leading-5 text-slate-600"
                  data-testid="suspension-impact"
                >
                  {suspensionImpactText(disposition, version.existingFiles)}
                </p>
                <button
                  onClick={() =>
                    suspend.mutate({
                      versionId: version.id,
                      note: note.trim(),
                      existingFilesDisposition: disposition,
                      idempotencyKey: key,
                    })
                  }
                  disabled={suspend.isPending || note.trim().length < 5}
                  className="mt-2 min-h-11 w-full rounded-lg bg-rose-800 px-3 py-2 text-sm font-black text-white disabled:opacity-50"
                >
                  أوقف القبول
                </button>
              </div>
            )}
          </>
        )
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** قاعدة اختيار النسخة للمنتج: السارية، وسجلها، وإضافة قاعدة تسري للمستقبل. */
function VersionRulesPanel({
  supportTypeId,
  canPublish,
}: {
  supportTypeId: number;
  canPublish: boolean;
}) {
  const rules = trpc.criteria.versionRules.useQuery({ supportTypeId });
  const [rule, setRule] = useState<VersionSelectionRule>("submitted_at");
  const [from, setFrom] = useState("");
  const [reference, setReference] = useState("");
  const [key, setKey] = useState(() => newIdempotencyKey());
  const setVersionRule = trpc.criteria.setVersionRule.useMutation({
    onSuccess: () => {
      setKey(newIdempotencyKey());
      setFrom("");
      setReference("");
      rules.refetch();
    },
  });
  const effectiveFrom = fromLocalInput(from);
  const localIssue =
    from && (!effectiveFrom || effectiveFrom.getTime() <= Date.now())
      ? "تسري القاعدة في المستقبل فقط؛ اختر موعدًا لاحقًا للآن."
      : null;
  return (
    <section
      aria-label="قاعدة اختيار النسخة"
      className="mt-5 rounded-2xl border border-sky-200 bg-sky-50/60 p-4"
    >
      <h3 className="font-black text-sky-950">قاعدة اختيار النسخة لهذا البرنامج</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        تحدد أي تاريخ يختار نسخة الطلب: تاريخ التقديم أو تاريخ اكتمال التحقق. القاعدة نفسها تُختار
        بتاريخ التقديم، وتغييرها يسري للمستقبل فقط.
      </p>
      {rules.isLoading && <LoadingState label="يجري تحميل قاعدة الاختيار" />}
      {rules.error && (
        <ErrorState
          message={`تعذر تحميل قاعدة اختيار النسخة: ${rules.error.message}`}
          onRetry={() => void rules.refetch()}
        />
      )}
      {rules.data && (
        <p className="mt-3 rounded-xl bg-white p-3 text-sm">
          <b>السارية الآن:</b> {VERSION_SELECTION_RULE_LABELS_AR[rules.data.current]}
          {!rules.data.rules.length && " (الافتراضي)"}
        </p>
      )}
      {rules.data?.rules.length ? (
        <ul className="mt-2 space-y-2">
          {rules.data.rules.map(row => (
            <li key={row.id} className="rounded-xl bg-white p-3 text-xs leading-5 text-slate-700">
              <b>{VERSION_SELECTION_RULE_LABELS_AR[row.rule]}</b> — من{" "}
              {riyadhText(new Date(row.effectiveFrom))}
              {row.effectiveTo ? ` إلى ما قبل ${riyadhText(new Date(row.effectiveTo))}` : ""}
              <span className="block">المرجع: {row.documentReference}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {canPublish && (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <label className="text-xs font-black text-slate-800">
            القاعدة
            <HelpTip k="policyEditor.versionRule" />
            <select
              value={rule}
              onChange={event => setRule(event.target.value as VersionSelectionRule)}
              className={input}
            >
              {VERSION_SELECTION_RULES.map(value => (
                <option key={value} value={value}>
                  {VERSION_SELECTION_RULE_LABELS_AR[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-black text-slate-800">
            تسري من
            <HelpTip k="policyEditor.versionRuleFrom" />
            <input
              type="datetime-local"
              dir="ltr"
              value={from}
              onChange={event => setFrom(event.target.value)}
              className={input}
            />
          </label>
          <label className="text-xs font-black text-slate-800">
            مرجع القرار
            <HelpTip k="policyEditor.versionRuleReference" />
            <input
              value={reference}
              onChange={event => setReference(event.target.value)}
              className={input}
              placeholder="مثال: قرار المجلس رقم 12"
            />
          </label>
          {localIssue && (
            <p role="alert" className="text-xs font-bold text-rose-800 sm:col-span-3">
              {localIssue}
            </p>
          )}
          <button
            onClick={() =>
              effectiveFrom &&
              setVersionRule.mutate({
                supportTypeId,
                rule,
                effectiveFrom,
                documentReference: reference.trim(),
                idempotencyKey: key,
              })
            }
            disabled={
              !effectiveFrom ||
              Boolean(localIssue) ||
              reference.trim().length < 3 ||
              setVersionRule.isPending
            }
            className="min-h-11 rounded-lg bg-sky-900 px-3 py-2 text-sm font-black text-white disabled:opacity-50 sm:col-span-3"
          >
            سجّل القاعدة للمستقبل
          </button>
        </div>
      )}
      {setVersionRule.error && (
        <p role="alert" className="mt-2 text-xs text-rose-700">
          {setVersionRule.error.message}
        </p>
      )}
      {setVersionRule.data && (
        <p role="status" className="mt-2 text-xs text-brand-800">
          {setVersionRule.data.message}
        </p>
      )}
    </section>
  );
}

// ── إعدادات سير العمل في النسخة ──
/**
 * ما يعرضه المحرر من workflowSchema. `base` هو المحفوظ كما قُرئ: الحفظ يدمج حقول المحرر فوقه دمجًا عميقًا، فلا تسقط المفاتيح التي لا
 * يعرضها المحرر (مهلة الاستئناف وتمديد الباحث، وإعادة التحقق، وصلاحية مستندات الدخل، والمرفقات المرئية للجنة، ورمز اللجنة…) ولا تعود
 * بصمت إلى الافتراضيات الآمنة.
 */
export type WorkflowDraft = {
  completionWindowDays: number;
  reminder1: number;
  reminder2: number;
  appealWindowDays: number;
  entitlementMonths: number | null;
  chairCastingVote: boolean;
  unanimityBasis: "undecided" | "all_present_eligible" | "all_members";
  scoreMapped: boolean;
  gateMode: "none" | "score_reachable";
  maxVoteScore: number;
  finalThreshold: number;
  /** صلاحية مستند الدخل بالأيام، null = لا فحص. */ incomeDocMaxAgeDays: number | null;
  /** الهوية سارية يوم القرار (evidence.identityValidAt = "decision_date")، وإلا لا فحص. */ identityValidAtDecision: boolean;
  /** حكم التعادل في تصويت يُراد به «طلب معلومات إضافية». */ moreInformationTieRule:
    "block" | "procedural_no_vote" | "tie_favors_more_information";
  /** هل للباحث تمديد مهلة الاستكمال؟ الافتراض لا. */ researcherMayExtend: boolean;
  base?: Record<string, unknown> | null;
};
/** خيارات بنصها: التعادل يمنع اليوم كل أنواع القرار ومنها «طلب معلومات» الذي لا يحتاج نتيجة التصويت. */
export const MORE_INFORMATION_TIE_RULE_LABELS_AR: Readonly<
  Record<WorkflowDraft["moreInformationTieRule"], string>
> = {
  block: "التعادل يمنع «طلب معلومات» كبقية القرارات (الافتراض الحالي)",
  procedural_no_vote: "«طلب معلومات» إجراء لا يحتاج نتيجة التصويت (المقترح للنسخة الأولى)",
  tie_favors_more_information: "التعادل يُحسب لصالح «طلب معلومات»",
};
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const savedRecordOrNull = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? structuredClone(value as Record<string, unknown>)
    : null;

type DeclaredOption = { id: string; labelAr: string; isOther?: boolean };
/** خيارات حقل اختيار بصيغتها المعلنة ({id, labelAr, isOther}) من مصفوفة أو نص JSON (عمود field_definitions.options)، أو []. */
export function declaredOptionsOf(raw: unknown): DeclaredOption[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return recordsOf(value)
    .filter(
      option =>
        typeof option.id === "string" && option.id !== "" && typeof option.labelAr === "string"
    )
    .map(option => ({
      id: option.id as string,
      labelAr: option.labelAr as string,
      ...(option.isOther === true ? { isOther: true } : {}),
    }));
}

/** معرّف الخيار الذي يطابقه المحرك في شريحة اختيار (equals، وإلا التسمية كما يحفظها toRuleSchemaV2). */
const bandChoiceId = (band: Pick<Band, "equals" | "label">) => band.equals ?? band.label;
/** حقل يُقرأ بجدول الربط (ruleSchema.dictionaryMappings): المحرك يطابقه بمعرّف الشريحة لا بـ equals. */
const isMappedField = (ruleBase: Record<string, unknown> | null | undefined, fieldId: string) =>
  recordsOf(asRecord(ruleBase).dictionaryMappings).some(row => row.fieldKey === fieldId);

/**
 * معرّفات الخيارات المعلنة لحقل اختيار: المحفوظة في النسخة وخيارات مفهومه في القاموس. تعديل تسمية شريحة لا يعيد كتابة equals إن كان أحدها
 * فيبقى ما يرسله المتقدم وما يطابقه المحرك متفقين.
 */
export function declaredChoiceIds(
  fieldBase: unknown,
  catalog: ReadonlyArray<{ key: string; options?: unknown }> | undefined,
  fieldId: string
): Set<string> {
  const saved = declaredOptionsOf(
    recordsOf(asRecord(fieldBase).fields).find(field => field.id === fieldId)?.options
  );
  const fromCatalog = declaredOptionsOf(
    (catalog ?? []).find(field => field.key === fieldId)?.options
  );
  return new Set([...saved, ...fromCatalog].map(option => option.id));
}

/**
 * تعديل «الإجابة التي ستظهر» في شريحة اختيار: التسمية تتغير دائمًا، وequals يتبعها فقط حين كُتب في المحرر نفسه (equals = التسمية أو
 * غائب) ولم يكن معرّف خيار معلن. فمعرّف مثل «rent» يبقى، ولا تنفصل الشريحة عن الخيار الذي يرسله المتقدم.
 */
export function selectBandLabelPatch(
  band: Pick<Band, "equals" | "label">,
  label: string,
  declaredIds: ReadonlySet<string>
): Partial<Band> {
  const typedInEditor =
    band.equals === undefined || (band.equals === band.label && !declaredIds.has(band.equals));
  return typedInEditor ? { label, equals: label } : { label };
}

/**
 * نموذج الحقول عند الحفظ: لكل سؤال حقله. ولحقل الاختيار
 * - المربوط بجدول الربط: خياراته المحفوظة كما هي، وإلا خيارات القاموس (المحرك يقرؤه بالربط، ومدقق الربط يفحص كل خيار معلن).
 * - غير المربوط: المحرك يطابق القيمة بـ equals الشريحة، فالخيارات المعلنة تُبنى من الشرائح ({id: equals، labelAr: التسمية}) ومعها «أخرى
 *   (حدد)» المحفوظة؛ فلا يبقى خيار معلن بلا شريحة ولا شريحة بلا خيار. وخيارات القاموس تُعلن فقط إن طابقت كل خياراته (غير «أخرى») شرائح
 *   الحقل؛ وإلا لا تُعلن فيمنع dictionary_options_undeclared النشر بدل إعلان إجابة لا يطابقها المحرك. وبلا محفوظ ولا قاموس مطابق: لا
 *   options، فتعرض الشاشة الشرائح نفسها (choicesFor) كما قبل النافذة.
 */
export function fieldSchemaForSave(
  draft: Pick<EditorDraft, "factors" | "requiredDocuments" | "fieldBase" | "ruleBase"> & {
    questions?: readonly ProgramField[];
  },
  catalog: ReadonlyArray<{ key: string; options?: unknown }>
) {
  const saved = recordsOf(asRecord(draft.fieldBase).fields);
  const optionsFor = (factor: Factor): DeclaredOption[] => {
    if (factor.kind !== "select") return [];
    const savedOptions = declaredOptionsOf(
      saved.find(field => field.id === factor.fieldId)?.options
    );
    const catalogOptions = declaredOptionsOf(
      catalog.find(field => field.key === factor.fieldId)?.options
    );
    if (isMappedField(draft.ruleBase, factor.fieldId))
      return savedOptions.length ? savedOptions : catalogOptions;
    const fromBands: DeclaredOption[] = [];
    for (const band of factor.bands) {
      const id = bandChoiceId(band);
      if (id && !fromBands.some(option => option.id === id))
        fromBands.push({ id, labelAr: band.label });
    }
    const bandIds = new Set(fromBands.map(option => option.id));
    const catalogFits =
      catalogOptions.some(option => !isOtherOption(option)) &&
      catalogOptions
        .filter(option => !isOtherOption(option))
        .every(option => bandIds.has(option.id));
    if (!savedOptions.length && !catalogFits) return [];
    const others: DeclaredOption[] = [];
    for (const option of [...savedOptions, ...(catalogFits ? catalogOptions : [])])
      if (
        isOtherOption(option) &&
        !bandIds.has(option.id) &&
        !others.some(item => item.id === option.id)
      )
        others.push(option);
    return [...fromBands, ...others];
  };
  /** حقل العامل: هويته ونصه ومرحلته وإلزامه ونوعه من العامل، وخياراته من الشرائح (optionsFor)؛ وما سوى ذلك من إعدادات سؤاله (قسم، شرط ظهور، نوع إجابة) يبقى. */
  const factorEntry = (factor: Factor, question: ProgramField | undefined) => {
    const options = optionsFor(factor);
    const { options: _questionOptions, ...rest } = (question ?? {}) as ProgramField;
    return {
      ...rest,
      id: factor.fieldId,
      dictionaryKey: factor.fieldId,
      label: factor.label,
      kind: factor.kind,
      stage: factor.stage,
      required: factor.required,
      ...(options.length ? { options } : {}),
    };
  };
  const questions = draft.questions ?? [];
  const factorOf = new Map(draft.factors.map(factor => [factor.fieldId, factor] as const));
  // أسئلة المحرر بترتيبها (العادية كما هي، والمربوطة بعامل بحقل العامل)، ثم حقول العوامل التي بلا سؤال كما كانت تُحفظ دائمًا.
  const fromQuestions = questions.map(question => {
    const factor = factorOf.get(question.id);
    return factor ? factorEntry(factor, question) : question;
  });
  const questionIds = new Set(questions.map(question => question.id));
  const fromFactors = draft.factors
    .filter(factor => !questionIds.has(factor.fieldId))
    .map(factor => factorEntry(factor, undefined));
  return {
    traceabilityVersion: 1,
    fields: [...fromQuestions, ...fromFactors],
    requiredDocuments: draft.requiredDocuments,
  };
}
/**
 * قالب النسخة في المحرر: v1 بالافتراضيات الآمنة؛ و«v2_new» مسودة v2 جديدة يحفظها الخادم بافتراضيات
 * قوالب v2 (withV2DraftWorkflowDefaults: 90 يومًا والهوية يوم القرار) ما لم يُرسل غيرها؛ و«v2_saved» مسودة v2 محفوظة.
 */
export type WorkflowTemplateKind = "v1" | "v2_new" | "v2_saved";
/**
 * ما يعرضه المحرر من workflowSchema المحفوظ، فالقيم الظاهرة هي المحفوظة. وبلا workflowSchema: الافتراضيات الآمنة، أو افتراضيات قوالب v2
 * (V2_TEMPLATE_WORKFLOW_DEFAULTS) حين يُطلب ذلك لمسودة v2 (تفعيل «إعدادات خاصة» لمسودة v2 بلا workflowSchema)، فلا يُخترع غيرها.
 */
export function workflowDraftFrom(
  schema: unknown,
  options: { v2Defaults?: boolean } = {}
): WorkflowDraft {
  const source =
    schema ??
    (options.v2Defaults
      ? {
          evidence: { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence },
          entitlement: { ...V2_TEMPLATE_WORKFLOW_DEFAULTS.entitlement },
        }
      : null);
  let config;
  try {
    config = resolveWorkflowConfig(source);
  } catch {
    config = resolveWorkflowConfig(null);
  }
  const gate = config.presentationGate;
  const base =
    schema && typeof schema === "object" && !Array.isArray(schema)
      ? structuredClone(schema as Record<string, unknown>)
      : null;
  return {
    completionWindowDays: config.completion.windowDays,
    reminder1: config.completion.reminderDaysBeforeDue[0],
    reminder2: config.completion.reminderDaysBeforeDue[1],
    appealWindowDays: config.appeal.windowDays,
    entitlementMonths: config.entitlement.months,
    chairCastingVote: config.voting.chairCastingVote,
    unanimityBasis: config.voting.unanimityBasis,
    scoreMapped: Boolean(config.voting.scoreMapping),
    gateMode: gate.mode,
    maxVoteScore: gate.mode === "score_reachable" ? gate.maxVoteScore : 20,
    finalThreshold: gate.mode === "score_reachable" ? gate.finalThreshold : 60,
    incomeDocMaxAgeDays: config.evidence.incomeDocMaxAgeDays,
    identityValidAtDecision: config.evidence.identityValidAt === "decision_date",
    moreInformationTieRule: config.voting.moreInformationTieRule,
    researcherMayExtend: config.completion.researcherMayExtend,
    base,
  };
}
export function toWorkflowSchema(draft: WorkflowDraft): Record<string, unknown> {
  const base = draft.base ?? {};
  // scoreMapping له قيمة معتمدة واحدة (25/12/0)، فيكتبها المحرر عند التفعيل ويحذفها عند الإلغاء.
  const { scoreMapping: _savedMapping, ...savedVoting } = asRecord(base.voting);
  return {
    ...base,
    completion: {
      ...asRecord(base.completion),
      windowDays: draft.completionWindowDays,
      reminderDaysBeforeDue: [draft.reminder1, draft.reminder2],
      researcherMayExtend: draft.researcherMayExtend,
    },
    appeal: { ...asRecord(base.appeal), windowDays: draft.appealWindowDays },
    entitlement: { ...asRecord(base.entitlement), months: draft.entitlementMonths },
    // صريحًا دائمًا مع «إعدادات خاصة»: الفارغ يُكتب null (لا فحص)، فلا يملؤه createDraft بافتراضيات v2 خلافًا لما يظهر.
    evidence: {
      ...asRecord(base.evidence),
      incomeDocMaxAgeDays: draft.incomeDocMaxAgeDays,
      identityValidAt: draft.identityValidAtDecision ? "decision_date" : null,
    },
    voting: {
      ...savedVoting,
      chairCastingVote: draft.chairCastingVote,
      unanimityBasis: draft.unanimityBasis,
      moreInformationTieRule: draft.moreInformationTieRule,
      ...(draft.scoreMapped ? { scoreMapping: { ...VOTE_SCORE_MAPPING } } : {}),
    },
    presentationGate:
      draft.gateMode === "score_reachable"
        ? {
            mode: "score_reachable",
            maxVoteScore: draft.maxVoteScore,
            finalThreshold: draft.finalThreshold,
          }
        : { mode: "none" },
  };
}
/** ما يديره المحرر من workflowSchema؛ غيره «محفوظ لا يعرضه المحرر» ويبقى ما لم يُحذف صراحة. */
const EDITOR_MANAGED: Record<string, true | string[]> = {
  completion: ["windowDays", "reminderDaysBeforeDue", "researcherMayExtend"],
  appeal: ["windowDays"],
  entitlement: ["months"],
  evidence: ["incomeDocMaxAgeDays", "identityValidAt"],
  voting: ["chairCastingVote", "unanimityBasis", "moreInformationTieRule", "scoreMapping"],
  presentationGate: true,
};
/** المحفوظ الذي لا يعرضه المحرر. حقلا ظاهران منذ، والمهلة المسبقة لإعادة التحقق تبقى هنا ما دام مفتوحًا. */
const HIDDEN_WORKFLOW_LABELS: Record<string, string> = {
  "completion.resumeWindowDays": "مدة الاستئناف",
  "appeal.clockStart": "بدء مهلة الاعتراض",
  "entitlement.reverificationLeadDays": "مهلة إعادة التحقق قبل نهاية الاستحقاق",
  "evidence.sourcePriority": "أولوية مصادر الأدلة",
  committeeViewableDocumentTypes: "المرفقات المرئية للجنة",
  "voting.committeeCode": "رمز اللجنة",
  "voting.required": "إلزام التصويت",
};
/** يحذف من المحفوظ ما يديره المحرر، فيبقى غير الظاهر وحده؛ null حين لا يبقى شيء. */
function hiddenWorkflowOnly(
  base: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!base) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    const managed = EDITOR_MANAGED[key];
    if (managed === true) continue;
    if (!managed) {
      out[key] = structuredClone(value);
      continue;
    }
    const rest = Object.fromEntries(
      Object.entries(asRecord(value)).filter(([sub]) => !managed.includes(sub))
    );
    if (Object.keys(rest).length) out[key] = structuredClone(rest);
  }
  return Object.keys(out).length ? out : null;
}
/** المفاتيح المحفوظة التي لا يعرضها المحرر، بأسمائها العربية (أو مسارها إن لم تُعرف). */
export function hiddenWorkflowSettings(
  base: Record<string, unknown> | null | undefined
): Array<{ path: string; label: string }> {
  const hidden = hiddenWorkflowOnly(base);
  if (!hidden) return [];
  return Object.entries(hidden).flatMap(([key, value]) => {
    const paths =
      key === "materialChange" || !value || typeof value !== "object" || Array.isArray(value)
        ? [key]
        : Object.keys(value).map(sub => `${key}.${sub}`);
    return paths.map(path => ({
      path,
      label:
        path === "materialChange"
          ? "تعريف التغيير الجوهري"
          : (HIDDEN_WORKFLOW_LABELS[path] ?? path),
    }));
  });
}
/**
 * ما يُرسل في workflowSchema عند الحفظ: مع «إعدادات خاصة» حقول المحرر فوق المحفوظ؛ وبدونها المحفوظ غير الظاهر وحده (الحقول الظاهرة
 * تعود إلى الافتراضيات الآمنة). null — حذف كل الإعدادات — لا يُرسل إلا حين لا يبقى محفوظ غير ظاهر أو بعد «احذفها أيضًا» الصريح.
 */
export function workflowSchemaForSave(
  workflow: WorkflowDraft | null,
  base: Record<string, unknown> | null
): Record<string, unknown> | null {
  return workflow ? toWorkflowSchema({ ...workflow, base }) : hiddenWorkflowOnly(base);
}
export const ENTITLEMENT_MONTHS_ISSUE =
  "مدة الاستحقاق عدد أشهر صحيح موجب، أو اتركها فارغة بلا مدة.";
export function workflowDraftIssues(draft: WorkflowDraft | null): string[] {
  if (!draft) return [];
  if (
    draft.entitlementMonths !== null &&
    (!Number.isInteger(draft.entitlementMonths) || draft.entitlementMonths < 1)
  )
    return [ENTITLEMENT_MONTHS_ISSUE];
  const schema = toWorkflowSchema(draft);
  const issues = workflowConfigIssues(schema);
  return issues.length ? issues : votePolicyIssues(resolveWorkflowConfig(schema).voting);
}

/** حالة المحفوظ غير الظاهر عند إلغاء «إعدادات خاصة»: يبقى ويُسمّى، وحذفه إجراء صريح منفصل يمكن التراجع عنه قبل الحفظ. */
function HiddenWorkflowNotice({
  base,
  removed,
  onRemoveAll,
  onUndo,
}: {
  base: Record<string, unknown> | null;
  removed: Record<string, unknown> | null;
  onRemoveAll: () => void;
  onUndo: () => void;
}) {
  const kept = hiddenWorkflowSettings(base);
  const lost = hiddenWorkflowSettings(removed);
  const list = (items: typeof kept) => (
    <ul className="mt-2 list-disc space-y-1 pr-5">
      {items.map(item => (
        <li key={item.path}>{item.label}</li>
      ))}
    </ul>
  );
  if (!base && lost.length)
    return (
      <div
        role="alert"
        aria-label="حذف كل إعدادات سير العمل"
        className="mt-3 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs leading-5 text-rose-950"
      >
        <b>عند الحفظ تُحذف كل إعدادات سير العمل الخاصة وتعمل الافتراضيات الآمنة، ومنها:</b>
        {list(lost)}
        <button
          type="button"
          onClick={onUndo}
          className="mt-2 min-h-11 w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-black text-rose-900 sm:w-auto"
        >
          تراجع عن الحذف
        </button>
      </div>
    );
  if (!kept.length) return null;
  return (
    <div
      role="status"
      aria-label="إعدادات محفوظة لا يعرضها المحرر"
      className="mt-3 rounded-xl border border-brand-200 bg-white p-3 text-xs leading-5 text-slate-700"
    >
      <b>تعود الحقول الظاهرة إلى الافتراضيات الآمنة، وتبقى هذه الإعدادات المحفوظة كما هي:</b>
      {list(kept)}
      <button
        type="button"
        onClick={onRemoveAll}
        className="mt-2 min-h-11 w-full rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-black text-rose-900 sm:w-auto"
      >
        احذفها أيضًا وأعد كل الإعدادات إلى الافتراضيات
      </button>
    </div>
  );
}

/** ما يعنيه إطفاء «إعدادات خاصة» لحقلي بحسب قالب النسخة: المسودة v2 الجديدة يملؤها الخادم، والمحفوظة بلا إعدادات لا تُفحص. */
export const EVIDENCE_AGE_OFF_NOTES: Record<WorkflowTemplateKind, string | null> = {
  v1: null,
  v2_new: `تُحفظ مسودة v2 الجديدة بافتراضيات قوالب v2: صلاحية مستندات الدخل ${V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence.incomeDocMaxAgeDays} يومًا، والهوية سارية يوم القرار. فعّل «إعدادات خاصة» لتغييرهما.`,
  v2_saved:
    "بلا «إعدادات خاصة» لا يُفحص عمر مستندات الدخل ولا صلاحية الهوية يوم القرار في هذه المسودة. فعّلها لتبدأ من افتراضيات قوالب v2.",
};

function WorkflowSettingsEditor({
  value,
  base,
  onChange,
  onBaseChange,
  template = "v1",
}: {
  value: WorkflowDraft | null;
  base: Record<string, unknown> | null;
  onChange: (value: WorkflowDraft | null) => void;
  onBaseChange: (base: Record<string, unknown> | null) => void;
  template?: WorkflowTemplateKind;
}) {
  const current = value ?? workflowDraftFrom(null);
  const offNote = EVIDENCE_AGE_OFF_NOTES[template];
  const removedBase = useRef<Record<string, unknown> | null>(null);
  const set = (patch: Partial<WorkflowDraft>) => onChange({ ...current, ...patch });
  const numberField = (label: string, key: keyof WorkflowDraft, hint: string) => (
    <label className="text-xs font-black text-slate-700">
      {label}
      {
        (
          {
            completionWindowDays: <HelpTip k="policyEditor.completionWindowDays" />,
            reminder1: <HelpTip k="policyEditor.reminder1" />,
            reminder2: <HelpTip k="policyEditor.reminder2" />,
            appealWindowDays: <HelpTip k="policyEditor.appealWindowDays" />,
            maxVoteScore: <HelpTip k="policyEditor.maxVoteScore" />,
            finalThreshold: <HelpTip k="policyEditor.finalThreshold" />,
          } as Partial<Record<keyof WorkflowDraft, React.ReactNode>>
        )[key]
      }
      <input
        type="number"
        min="0"
        inputMode="numeric"
        dir="ltr"
        value={Number(current[key])}
        onChange={event =>
          set({ [key]: Number(event.target.value) || 0 } as Partial<WorkflowDraft>)
        }
        className={input}
      />
      <span className="mt-1 block font-normal text-slate-500">{hint}</span>
    </label>
  );
  const issues = workflowDraftIssues(value);
  // إلغاء «إعدادات خاصة» ثم إعادته يستعيد آخر قيمة (ومعها المحفوظ في base)، لا الافتراضيات.
  const lastValue = useRef<WorkflowDraft | null>(value);
  if (value) lastValue.current = value;
  return (
    <section className="mt-5 rounded-2xl border border-brand-200 bg-brand-50/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-black text-brand-950">إعدادات سير العمل</h3>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-600">
            المهل والتذكيران ومهلة الاعتراض والمدة وصلاحية مستندات الدخل والهوية والتصويت وشرط العرض
            على اللجنة. تُصدَّر مع النسخة ولا تتغير بعد نشرها. بلا تفعيل تعود الحقول الظاهرة هنا إلى
            الافتراضيات الآمنة، وما حُفظ في النسخة ولا يظهر هنا يبقى كما هو ما لم تحذفه صراحة.
          </p>
        </div>
        <label className="flex min-h-11 items-center gap-2 rounded-xl border border-brand-200 bg-white px-3 py-2 text-xs font-black text-brand-950">
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={event =>
              onChange(
                event.target.checked
                  ? {
                      ...(lastValue.current ??
                        workflowDraftFrom(base, { v2Defaults: template !== "v1" })),
                      base,
                    }
                  : null
              )
            }
            className="accent-brand-700"
          />
          إعدادات خاصة بهذه النسخة
          <HelpTip k="policyEditor.workflowCustom" />
        </label>
      </div>
      {!value && offNote && (
        <p
          role="note"
          data-testid="evidence-age-off-note"
          className="mt-3 rounded-xl border border-amber-200 bg-white p-3 text-xs leading-5 text-amber-950"
        >
          {offNote}
        </p>
      )}
      {!value && (
        <HiddenWorkflowNotice
          base={base}
          removed={removedBase.current}
          onRemoveAll={() => {
            removedBase.current = base;
            onBaseChange(null);
          }}
          onUndo={() => {
            const restored = removedBase.current;
            removedBase.current = null;
            onBaseChange(restored);
          }}
        />
      )}
      {value && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {numberField("مهلة الاستكمال بالأيام", "completionWindowDays", "تبدأ من طلب الاستكمال.")}
          {numberField("التذكير الأول قبل الانتهاء بـ", "reminder1", "بالأيام، أقل من المهلة.")}
          {numberField("التذكير الثاني قبل الانتهاء بـ", "reminder2", "بالأيام، أقل من الأول.")}
          {numberField("مهلة الاعتراض بالأيام", "appealWindowDays", "تبدأ من إشعار القرار.")}
          <label className="text-xs font-black text-slate-700">
            مدة الاستحقاق بالأشهر
            <HelpTip k="policyEditor.entitlementMonths" />
            <input
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              dir="ltr"
              placeholder="بلا مدة"
              value={current.entitlementMonths ?? ""}
              onChange={event =>
                set({
                  entitlementMonths: event.target.value === "" ? null : Number(event.target.value),
                })
              }
              className={input}
            />
            <span className="mt-1 block font-normal text-slate-500">
              تبدأ من القرار وتحدد نهاية الاستحقاق. فارغة = بلا مدة.
            </span>
          </label>
          <label className="text-xs font-black text-slate-700">
            صلاحية مستندات الدخل بالأيام
            <HelpTip k="policyEditor.incomeDocMaxAge" />
            <input
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              dir="ltr"
              placeholder="لا فحص"
              value={current.incomeDocMaxAgeDays ?? ""}
              onChange={event =>
                set({
                  incomeDocMaxAgeDays:
                    event.target.value === "" ? null : Number(event.target.value),
                })
              }
              className={input}
            />
            <span className="mt-1 block font-normal text-slate-500">
              عمر مستند الدخل من تاريخه عند تطبيق السياسة. فارغ = لا فحص.
            </span>
          </label>
          <label className="flex min-h-11 items-center gap-2 text-xs font-black text-slate-700">
            <input
              type="checkbox"
              checked={current.identityValidAtDecision}
              onChange={event => set({ identityValidAtDecision: event.target.checked })}
              className="accent-brand-700"
            />
            الهوية سارية يوم القرار: هوية منتهية قبل يوم القرار تمنعه
            <HelpTip k="policyEditor.identityValidAtDecision" />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-xs font-black text-slate-700">
            <input
              type="checkbox"
              checked={current.chairCastingVote}
              onChange={event => set({ chairCastingVote: event.target.checked })}
              className="accent-brand-700"
            />
            للرئيس صوت مرجّح عند التعادل
            <HelpTip k="policyEditor.chairCastingVote" />
          </label>
          <label className="text-xs font-black text-slate-700">
            أساس الإجماع
            <HelpTip k="policyEditor.unanimityBasis" />
            <select
              value={current.unanimityBasis}
              onChange={event =>
                set({ unanimityBasis: event.target.value as WorkflowDraft["unanimityBasis"] })
              }
              className={input}
            >
              <option value="undecided">غير محسوم (قرار مطلوب)</option>
              <option value="all_present_eligible">كل الحاضرين المؤهلين</option>
              <option value="all_members">كل الأعضاء</option>
            </select>
          </label>
          <label className="text-xs font-black text-slate-700 sm:col-span-2">
            التعادل في تصويت «طلب معلومات إضافية»
            <HelpTip k="policyEditor.moreInformationTie" />
            <select
              aria-label="التعادل في تصويت طلب المعلومات"
              value={current.moreInformationTieRule}
              onChange={event =>
                set({
                  moreInformationTieRule: event.target
                    .value as WorkflowDraft["moreInformationTieRule"],
                })
              }
              className={input}
            >
              {(
                Object.entries(MORE_INFORMATION_TIE_RULE_LABELS_AR) as Array<
                  [WorkflowDraft["moreInformationTieRule"], string]
                >
              ).map(([rule, label]) => (
                <option key={rule} value={rule}>
                  {label}
                </option>
              ))}
            </select>
            <span className="mt-1 block font-normal text-slate-500">
              يُحسم بند «التعادل في طلب معلومات» في سجل القرارات، ويضبط هنا للنسخة.
            </span>
          </label>
          <label className="flex min-h-11 items-center gap-2 text-xs font-black text-slate-700">
            <input
              type="checkbox"
              checked={current.researcherMayExtend}
              onChange={event => set({ researcherMayExtend: event.target.checked })}
              className="accent-brand-700"
            />
            للباحث تمديد مهلة الاستكمال
            <HelpTip k="policyEditor.researcherMayExtend" />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-xs font-black text-slate-700 sm:col-span-2">
            <input
              type="checkbox"
              checked={current.scoreMapped}
              onChange={event => set({ scoreMapped: event.target.checked })}
              className="accent-brand-700"
            />
            نتيجة التصويت تتحول إلى نقاط (<span dir="ltr">20 / 10 / 0</span>) للنفقة والإيجار
            <HelpTip k="policyEditor.scoreMapped" />
          </label>
          <label className="text-xs font-black text-slate-700">
            شرط العرض على اللجنة
            <HelpTip k="policyEditor.presentationGate" />
            <select
              value={current.gateMode}
              onChange={event => set({ gateMode: event.target.value as WorkflowDraft["gateMode"] })}
              className={input}
            >
              <option value="none">يُعرض كل طلب مكتمل</option>
              <option value="score_reachable">
                لا يُعرض طلب لا يبلغ الحد حتى بأعلى نقاط التصويت
              </option>
            </select>
          </label>
          {current.gateMode === "score_reachable" && (
            <>
              {numberField(
                "أعلى نقاط يعطيها تصويت اللجنة",
                "maxVoteScore",
                "تُضاف إلى نقاط الطلب بعد التصويت. مثال: 20."
              )}
              {numberField(
                "النقاط المطلوبة للقبول بعد التصويت",
                "finalThreshold",
                "يجب أن تساوي «النقاط المطلوبة للقبول». مثال: 60."
              )}
            </>
          )}
          <p className="rounded-xl bg-white p-3 text-xs leading-5 text-slate-600 sm:col-span-2">
            <b>التاريخ المرجعي:</b> قاعدة اختيار النسخة تُضبط على مستوى البرنامج في «قاعدة اختيار
            النسخة» بتبويب المسودات، لا داخل النسخة.
          </p>
        </div>
      )}
      {issues.length > 0 && (
        <ul
          role="alert"
          className="mt-3 list-disc space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 pr-6 text-xs leading-5 text-rose-950"
        >
          {issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** ما يبقى من ruleSchema المحفوظ دون أن يعرضه المحرر، فلا يظن المحرر أنه حُذف ولا يُفاجأ به بعد النشر. */
function PreservedRuleNote({ base }: { base: Record<string, unknown> | null }) {
  const notes = preservedRuleNotes(base);
  if (!notes.length) return null;
  return (
    <details
      role="note"
      aria-label="عناصر محفوظة لا يعرضها المحرر"
      className="rounded-2xl border border-amber-200 bg-amber-50 px-4 text-sm leading-6 text-amber-950"
    >
      <summary className="flex min-h-11 cursor-pointer items-center font-black">
        عناصر محفوظة لا يعرضها المحرر (
        <span dir="ltr" className="tabular-nums">
          {notes.length}
        </span>
        )
      </summary>
      <div className="pb-3">
        <b>تبقى في هذه النسخة عناصر لا يعرضها المحرر، وتُحفظ كما هي:</b>
        <ul className="mt-1 list-disc space-y-1 pr-5 text-xs leading-5">
          {notes.map(note => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        <span className="mt-1 block text-xs">
          حذف شريحة أو سؤال يحذف ما عليه من آثار؛ والقرارات المعلقة تبقى حتى يحسمها سجل القرارات.
        </span>
      </div>
    </details>
  );
}

/**
 * ملاحظة اصطلاح الحدود الثابتة. لا مبدّل اصطلاح: المسودة الجديدة نصف مفتوحة (v2) دائمًا
 * والمسودة المحفوظة تبقى باصطلاح نسختها؛ فلا يُختار القديم لنسخة جديدة، ولا تُقلب حدود v1 إلى نصف مفتوح بصمت.
 */
function BoundaryConventionNote({ convention }: { convention: BoundaryMode }) {
  return (
    <div className="mt-4 space-y-2">
      {convention === "half_open" ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm leading-6 text-sky-950">
          <b>الحدود نصف مفتوحة:</b> «من» يشمل القيمة و«إلى أقل من» لا يشملها. فالشريحة المكتوبة في
          المصدر «2,001–4,000» تُدخل <span dir="ltr">[2001, 4001)</span> وتُعرض «
          {describeHalfOpenBand(2001, 4001)}». القيمة <span dir="ltr">4,000.50</span> تقع فيها، و
          <span dir="ltr">4,001</span> في التالية، بلا فجوة ولا تداخل. ابدأ كل شريحة من نهاية
          السابقة تمامًا، واترك «إلى أقل من» فارغًا للشريحة الأخيرة مثل «أكثر من 8,000».
        </div>
      ) : (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          <b>قبل إدخال الشرائح:</b> الحدّان شاملان. «من 0 إلى 6» و«من 5 إلى 10» متداخلان، أما «من 0
          إلى 6» و«من 7 إلى 10» فهما منفصلان. اترك الحد الأعلى فارغًا فقط عندما تكون الشريحة الأخيرة
          مثل «6 فأكثر».
          <span className="mt-1 block text-xs font-bold">
            اصطلاح قديم (v1) يبقى لهذه المسودة كما حُفظت؛ ولا يتاح لمسودة جديدة. لنسخة بالحدود نصف
            المفتوحة أنشئ «مسودة معيار» جديدة.
          </span>
        </div>
      )}
    </div>
  );
}

const HOME_LABELS: Record<string, string> = {
  "/casework": "الانتقال إلى دراسة الحالة",
  "/committee": "الانتقال إلى طلبات اللجنة",
  "/proxy": "الانتقال إلى التقديم بالنيابة",
  "/finance": "الانتقال إلى المنافع المعتمدة",
  "/audit": "الانتقال إلى سجل التدقيق",
  "/admin/users": "الانتقال إلى المستخدمين والصلاحيات",
  "/my-applications": "الانتقال إلى طلباتي",
};
function NoPolicyAccess({
  user,
  onNavigate,
}: {
  user: PermissionSubject;
  onNavigate: (path: string) => void;
}) {
  const home = homePathFor(user);
  const label = HOME_LABELS[home];
  return (
    <div dir="rtl" role="alert" className="mx-auto max-w-xl py-24 text-center">
      <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" />
      <h1 className="mt-4 text-2xl font-black">لوحة السياسات تحتاج صلاحية قراءة السياسات</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">
        أنواع الدعم والمعايير ونسخها تُعرض لمن يحمل صلاحية «قراءة السياسات»، ويحررها مسؤول السياسة
        وينشرها صاحب الاعتماد. لم يُطلب أي إجراء إداري من الخادم لهذا الحساب.
      </p>
      {label && (
        <button
          onClick={() => onNavigate(home)}
          className="mt-5 min-h-11 w-full rounded-xl bg-brand-900 px-4 py-3 text-sm font-black text-white"
        >
          {label}
        </button>
      )}
    </div>
  );
}

const EXECUTION_MODE_LABELS_AR: Readonly<Record<PolicySource["executionMode"], string>> =
  SOURCE_EXECUTION_MODE_LABELS_AR;
/** أسماء قوالب المبلغ الجاهزة: أنواع برامج عامة (لا اسم جهة)، تستعملها أي مؤسسة. */
const BENEFIT_TEMPLATE_NAMES_AR: Readonly<Record<ConditionProgramProduct, string>> = {
  debts: "سداد الديون",
  renovation: "ترميم المنزل وتجهيزه",
  health: "المساعدة العلاجية",
  emergency: "الطوارئ والحوادث",
};
/** المرجع الداخلي لمصدر جديد: أول source-N غير مستعمل (العدّ وحده يكرر مرجعًا قائمًا بعد حذف مصدر من الوسط فيُمنع الحفظ). */
export function nextSourceKey(sources: ReadonlyArray<{ sourceKey: string }>): string {
  const taken = new Set(sources.map(source => source.sourceKey));
  let index = sources.length + 1;
  while (taken.has(`source-${index}`)) index += 1;
  return `source-${index}`;
}
/** معنى كل نمط بلغة العمل. نمط التنفيذ وصفي: لا يقرؤه المحرك (يُعرض في سلسلة التتبع ومقارنة النسخ وحدهما). */
const EXECUTION_MODE_HINTS_AR: Readonly<Record<PolicySource["executionMode"], string>> = {
  automatic: "يطبقه النظام من البيانات المدخلة بلا تدخل.",
  after_verification: "يطبقه النظام بعد أن يتحقق الموظف من الدليل.",
  human_judgment: "يحكم فيه الباحث بمبرر مكتوب.",
  committee: "تقرره اللجنة في مداولتها.",
  approval: "يعتمده صاحب الصلاحية.",
};
/** جزء خطوة القرار لملاحظة محلية: الحد وتعريف العامل في «العوامل والحد»، وما سواهما في «الشرائح والأثر». */
const FACTOR_PART_ISSUE =
  /^(النقاط المطلوبة للقبول|سمِّ كل سؤال|لا يمكن نشر سؤال|اربط سؤال|الحقل المالي|عامل نتيجة تصويت|أضف سؤال دراسة)/;
export const decisionPartOf = (issue: Pick<DraftIssue, "message">): DecisionPart =>
  FACTOR_PART_ISSUE.test(issue.message) ? "factors" : "bands";
type DecisionPart = "factors" | "bands";
const DEFAULT_PUBLIC_NOTE =
  "هذه قراءة أولية فقط. يتحقق الدارس من المستندات ثم يوثق صاحب القرار النتيجة النهائية.";
/** مسودة فارغة: بلا عوامل ولا حد نقاط ولا مصادر مفترضة. كل قيمة سياسة يكتبها المسؤول أو يأتي بها قالب من مدخله. */
function blankDraft(): EditorDraft {
  return {
    supportTypeId: null,
    policyId: null,
    versionId: null,
    name: "",
    changeSummary: "",
    threshold: null,
    factors: [],
    questions: [],
    sources: [],
    requiredDocuments: [],
    exceptions: [],
    publicDecisionNote: DEFAULT_PUBLIC_NOTE,
    benefitRule: null,
    convention: "half_open",
    workflow: null,
    workflowBase: null,
    ruleBase: null,
  };
}

type VersionDetailItem = {
  policy: { id: number; supportTypeId: number; name: string; description?: string | null };
  version: {
    id: number;
    changeSummary?: string | null;
    ruleSchema: unknown;
    fieldSchema: unknown;
    workflowSchema?: unknown;
  };
  benefitRule?: Parameters<typeof benefitRuleDraftOf>[0] | null;
  sources?: Array<
    PolicySource & {
      sectionLabel?: string | null;
      clauseReference?: string | null;
      originalText?: string | null;
    }
  >;
};
/** المسودة المحفوظة كما قرأها الخادم إلى شكل المحرر (تُقرأ مرة واحدة لكل versionId، فلا يمحو تحديث الاستعلام تعديلات المسؤول). */
function draftFromVersionDetail(item: VersionDetailItem): EditorDraft {
  const rule = item.version.ruleSchema as {
    threshold?: number;
    schemaVersion?: number;
    scoring?: { threshold?: number };
    factors?: unknown[];
    exceptions?: ExceptionDraft[];
    publicDecisionNote?: string;
  };
  const v2 = rule.schemaVersion === 2;
  const schema = item.version.fieldSchema as { requiredDocuments?: unknown[] };
  const requiredDocuments = Array.isArray(schema.requiredDocuments)
    ? schema.requiredDocuments.map((document, index) =>
        typeof document === "string"
          ? { id: document, label: document }
          : {
              id: String((document as Record<string, unknown>).id ?? `document-${index}`),
              label: String((document as Record<string, unknown>).label ?? "مستند مطلوب"),
            }
      )
    : [];
  const savedThreshold = v2 ? rule.scoring?.threshold : rule.threshold;
  return {
    supportTypeId: item.policy.supportTypeId,
    policyId: item.policy.id,
    versionId: item.version.id,
    name: item.policy.name,
    description: item.policy.description ?? null,
    changeSummary: item.version.changeSummary ?? "",
    threshold:
      typeof savedThreshold === "number" && Number.isFinite(savedThreshold)
        ? savedThreshold
        : v2
          ? null
          : 0,
    factors: normalizeFactors(rule, item.version.fieldSchema),
    questions: questionsFromFieldSchema(item.version.fieldSchema),
    convention: v2 ? "half_open" : "legacy_closed",
    workflow: item.version.workflowSchema ? workflowDraftFrom(item.version.workflowSchema) : null,
    workflowBase: savedRecordOrNull(item.version.workflowSchema),
    ruleBase: v2 ? savedRecordOrNull(item.version.ruleSchema) : null,
    fieldBase: savedRecordOrNull(item.version.fieldSchema),
    sources: (item.sources ?? []).map(source => ({
      sourceKey: source.sourceKey,
      title: source.title,
      sectionLabel: source.sectionLabel ?? undefined,
      clauseReference: source.clauseReference ?? undefined,
      originalText: source.originalText ?? undefined,
      institutionalInterpretation: source.institutionalInterpretation,
      executionMode: source.executionMode,
    })),
    requiredDocuments,
    exceptions: Array.isArray(rule.exceptions) ? rule.exceptions : [],
    publicDecisionNote: rule.publicDecisionNote ?? DEFAULT_PUBLIC_NOTE,
    benefitRule: item.benefitRule ? benefitRuleDraftOf(item.benefitRule) : null,
    amountPolicyIssue: null,
  };
}

/** «إصدار جديد من الساري»: نسخة خادمية من النسخة النشطة إلى مسودة جديدة في المعيار نفسه، ثم يفتحها المحرر. المفتاح نفسه عند إعادة المحاولة. */
function NewVersionButton({
  activeVersionId,
  onOpen,
}: {
  activeVersionId: number;
  onOpen: (created: { policyId: number; versionId: number }) => void;
}) {
  const copy = trpc.criteria.createDraftFromVersion.useMutation();
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    try {
      const created = await copy.mutateAsync({
        sourceVersionId: activeVersionId,
        changeSummary: "إصدار جديد من النسخة السارية",
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onOpen(created);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message
          ? failure.message
          : "تعذر إنشاء الإصدار الجديد. حاول مرة أخرى."
      );
    }
  };
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => void run()}
        disabled={copy.isPending}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-300 bg-white px-3 py-2 text-sm font-black text-brand-900 disabled:opacity-50"
      >
        {copy.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}إصدار جديد من
        الساري
      </button>
      {error && (
        <p role="alert" className="text-xs font-bold leading-5 text-rose-800">
          {error}
        </p>
      )}
    </div>
  );
}

/** مستندات البرنامج المطلوبة (fieldSchema.requiredDocuments): اسم لكل مستند، ومعرّفه لاتيني ثابت لا يظهر. */
function DocumentsEditor({
  documents,
  onChange,
}: {
  documents: PolicyDocument[];
  onChange: (next: PolicyDocument[]) => void;
}) {
  const freshId = () => {
    const used = new Set(documents.map(document => document.id));
    let index = documents.length + 1;
    while (used.has(`document_${index}`)) index += 1;
    return `document_${index}`;
  };
  return (
    <section
      aria-label="المستندات المطلوبة"
      className="rounded-2xl border border-slate-200 bg-white p-4"
    >
      <h3 className="font-black">
        المستندات المطلوبة
        <HelpTip k="policyEditor.requiredDocuments" />
      </h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        ما يرفعه المتقدم مع طلبه. يمكن ربط سؤال «مرفق» بأحدها في خطوة الأسئلة.
      </p>
      {documents.length === 0 ? (
        <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">لا مستندات بعد.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {documents.map((document, index) => (
            <li key={document.id} className="flex gap-2">
              <input
                aria-label={`اسم المستند ${index + 1}`}
                value={document.label}
                onChange={event =>
                  onChange(
                    documents.map((item, position) =>
                      position === index ? { ...item, label: event.target.value } : item
                    )
                  )
                }
                className={`${input} mt-0`}
                placeholder="مثال: صورة الهوية"
              />
              <button
                type="button"
                aria-label={`احذف المستند ${index + 1}`}
                onClick={() => onChange(documents.filter((_, position) => position !== index))}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-rose-700"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={() => onChange([...documents, { id: freshId(), label: "" }])}
        className="mt-3 inline-flex min-h-11 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-black"
      >
        <Plus className="h-4 w-4" aria-hidden />
        أضف مستندًا
      </button>
    </section>
  );
}

type SavedFindingsState = {
  data: readonly PolicyFinding[] | undefined;
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
};
/** ملاحظات المدقق للمسودة المفتوحة (criteria.validateDraft): تُطلب للمحرر المفتوح وحده، وتُعاد قراءتها بعد كل حفظ ناجح. */
function SavedFindings({
  versionId,
  refetchRef,
  children,
}: {
  versionId: number | null;
  refetchRef: React.MutableRefObject<(() => void) | null>;
  children: (state: SavedFindingsState) => React.ReactNode;
}) {
  const query = trpc.criteria.validateDraft.useQuery(
    { versionId: versionId ?? 0 },
    { enabled: versionId !== null }
  );
  useEffect(() => {
    refetchRef.current = () => {
      void query.refetch?.();
    };
    return () => {
      refetchRef.current = null;
    };
  });
  return (
    <>
      {children({
        data: query.data as readonly PolicyFinding[] | undefined,
        isLoading: Boolean(versionId !== null && query.isLoading),
        error: versionId !== null && query.error ? query.error.message || "خطأ غير معروف" : null,
        refetch: () => {
          void query.refetch?.();
        },
      })}
    </>
  );
}

/** إزالة نوع بلا معيار من القوائم بتأكيد في مكانه: لا يُستعاد من الشاشة، فالتأكيد يسمّي النوع. */
function ArchiveUnusedType({
  type,
  onArchived,
}: {
  type: { id: number; name: string };
  onArchived: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const archive = trpc.supportTypes.archive.useMutation({ onSuccess: onArchived });
  if (!confirming)
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="ms-4 mt-4 min-h-11 text-sm font-bold text-slate-600 underline underline-offset-4"
      >
        إزالة النوع
      </button>
    );
  return (
    <div
      role="group"
      aria-label={`تأكيد إزالة «${type.name}»`}
      className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-950"
    >
      <p>
        تزيل «{type.name}» من صفحة المتقدمين ومن هذه القائمة، ولا يمكن استعادته من الشاشة. إن احتجت
        إليه لاحقًا فأنشئ نوعًا جديدًا.
      </p>
      {archive.error && (
        <p role="alert" className="mt-2 font-bold">
          {archive.error.message}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => archive.mutate({ supportTypeId: type.id })}
          disabled={archive.isPending}
          className="min-h-11 flex-1 rounded-xl bg-rose-800 px-4 py-2 text-sm font-black text-white disabled:opacity-50"
        >
          نعم، أزله
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="min-h-11 flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold"
        >
          إلغاء
        </button>
      </div>
    </div>
  );
}

function Content() {
  const [, setLocation] = useLocation();
  // يعتمد التبويب على سلسلة الاستعلام (useSearch) لا على المسار وحده: «/admin?tab=…» من القائمة وأنت على /admin يغيّر الرابط دون المسار.
  const search = useSearch();
  const { user } = useAuth();
  // كل جزء يُطلب ويُعرض بصلاحيته: القراءة policy.read، والتحرير policy.edit، والنشر policy.publish؛ الخادم يفحص كل إجراء.
  const canRead = hasPermission(user, "policy.read");
  const canEdit = hasPermission(user, "policy.edit");
  const canPublish = hasPermission(user, "policy.publish");
  const canManageTypes = hasPermission(user, "supportType.manage");
  const canManageDictionary = hasPermission(user, "dictionary.manage");
  const canReadRequests = hasAnyPermission(user, REQUEST_READ_PERMISSIONS);
  const [tab, setTab] = useState<"overview" | "criteria" | "requests" | "reports">("overview");
  const [typeDialog, setTypeDialog] = useState(false);
  const [typeName, setTypeName] = useState("");
  const [typeDescription, setTypeDescription] = useState("");
  const [selectedPolicyId, setSelectedPolicyId] = useState<number | null>(null);
  const [reportPolicyId, setReportPolicyId] = useState<number | null>(null);
  const [baselineVersionId, setBaselineVersionId] = useState<number | null>(null);
  const [comparisonVersionId, setComparisonVersionId] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [publicationMessage, setPublicationMessage] = useState("");
  const [draft, setDraft] = useState<EditorDraft>(blankDraft);
  // المعالج: الخطوة الحالية، وطلب التركيز على أول حقل غير صالح، ونتيجة آخر حفظ، وبدء المسودة (فارغة أو قالب).
  const [step, setStep] = useState<EditorStepKey>("program");
  const [decisionPart, setDecisionPart] = useState<DecisionPart>("factors");
  const [publishTargetChoice, setPublishTargetChoice] = useState<number | null>(null);
  /** بعد نجاح نشر لا يعود شريط «نشر الآن» تلقائيًا لمسودة أخرى في المكان نفسه: يلزم اختيار صريح، أو قائمة مسودات معيار آخر. */
  const [justPublished, setJustPublished] = useState(false);
  const [focusToken, setFocusToken] = useState(0);
  const [start, setStart] = useState<StartChoice>("blank");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // يُقرأ المحفوظ إلى المحرر مرة واحدة لكل versionId: hydratedId = النسخة التي قُرئت، وhydrateRound يعيد القراءة عند فتح النسخة نفسها ثانية.
  const [hydratedId, setHydratedId] = useState<number | null>(null);
  const [hydrateRound, setHydrateRound] = useState(0);
  const lastSaved = useRef<string | null>(null);
  const saveKey = useRef<{ payload: string; key: string } | null>(null);
  const lastAction = useRef<"next" | "save">("next");
  const refetchFindings = useRef<(() => void) | null>(null);
  const types = trpc.supportTypes.list.useQuery(undefined, { enabled: canRead });
  const policies = trpc.criteria.list.useQuery(undefined, { enabled: canRead });
  const queuePages = useCursorPages();
  const queue = trpc.applications.reviewQueue.useQuery(
    { cursor: queuePages.cursor },
    { enabled: canRead && canReadRequests, ...ACCESS_LOGGED_QUERY_OPTIONS }
  );
  const versions = trpc.criteria.listVersions.useQuery(
    { policyId: selectedPolicyId ?? 0 },
    { enabled: canRead && selectedPolicyId !== null }
  );
  const reportVersions = trpc.criteria.listVersions.useQuery(
    { policyId: reportPolicyId ?? 0 },
    { enabled: canRead && reportPolicyId !== null }
  );
  const versionDetail = trpc.criteria.getVersion.useQuery(
    { versionId: draft.versionId ?? 0 },
    { enabled: canRead && draft.versionId !== null }
  );
  const versionComparison = trpc.criteria.compareVersions.useQuery(
    { baselineVersionId: baselineVersionId ?? 0, comparisonVersionId: comparisonVersionId ?? 0 },
    {
      enabled:
        canRead &&
        tab === "reports" &&
        baselineVersionId !== null &&
        comparisonVersionId !== null &&
        baselineVersionId !== comparisonVersionId,
    }
  );
  const fieldCatalog = trpc.policyCatalog.listFields.useQuery(undefined, { enabled: canRead });
  const createType = trpc.supportTypes.create.useMutation({
    onSuccess: () => {
      types.refetch();
      setTypeName("");
      setTypeDescription("");
      setTypeDialog(false);
    },
  });
  const createDraft = trpc.criteria.createDraft.useMutation();
  const updateDraft = trpc.criteria.updateDraft.useMutation();
  const publish = trpc.criteria.publish.useMutation({
    onSuccess: result => {
      setJustPublished(true);
      setPublishTargetChoice(null);
      setPublicationMessage(result.message);
      policies.refetch();
      versions.refetch();
      closeEditor();
    },
  });
  const bootstrapFields = trpc.policyCatalog.bootstrapStarterFields.useMutation({
    onSuccess: result => {
      setNotice(result.message);
      fieldCatalog.refetch();
    },
  });
  const selectedPolicy =
    (policies.data ?? []).find(item => item.policy.id === selectedPolicyId) ?? null;
  const typesWithPolicies = useMemo(
    () =>
      (types.data ?? []).map(type => ({
        type,
        policies: (policies.data ?? []).filter(item => item.supportType.id === type.id),
      })),
    [types.data, policies.data]
  );
  const qualityIssues = useMemo(() => issuesFor(draft), [draft]);
  const blockingIssues = qualityIssues.filter(issue => issue.blocking);
  const maxPoints = useMemo(
    () =>
      draft.factors.reduce(
        (sum, factor) => sum + Math.max(0, ...factor.bands.map(band => band.score)),
        0
      ),
    [draft.factors]
  );
  const applicantQuestions = draft.questions.filter(
    question => question.stage === "applicant"
  ).length;
  const dictionaryRows = Array.isArray(fieldCatalog.data)
    ? (fieldCatalog.data as unknown as DictionaryRow[])
    : undefined;
  // أسماء الحقائق لمنشئ الشروط: يختار المحرر الحقيقة باسمها العربي، والمفتاح الإنجليزي لا يظهر.
  const factOptions = useMemo(
    () =>
      (Array.isArray(fieldCatalog.data) ? fieldCatalog.data : []).map(field => ({
        key: field.key,
        name: arabicSafeText(field.name, "معلومة بلا اسم عربي"),
      })),
    [fieldCatalog.data]
  );
  const factorBound = useMemo(
    () =>
      new Map<string, FactorBinding>(
        draft.factors.map(
          factor =>
            [
              factor.fieldId,
              {
                label: factor.label,
                stage: factor.stage,
                required: factor.required,
                kind: factor.kind,
              },
            ] as const
        )
      ),
    [draft.factors]
  );
  const hydrating = draft.versionId !== null && hydratedId !== draft.versionId;
  const decisionAlerts = useMemo(() => {
    const counts = { factors: 0, bands: 0 };
    for (const issue of qualityIssues)
      if (issue.step === "decision") counts[decisionPartOf(issue)] += 1;
    return counts;
  }, [qualityIssues]);
  const draftVersions = (versions.data ?? []).filter(version => version.status === "draft");
  /** هدف ActionBar «نشر الآن»: المسودة التي اختارها صاحب الاعتماد، وإلا الأحدث؛ ولا هدف بعد نشر ناجح حتى يُختار صراحة. */
  const publishTargetId = justPublished
    ? null
    : draftVersions.some(version => version.id === publishTargetChoice)
      ? publishTargetChoice
      : (draftVersions.reduce<{ id: number; versionNumber: number } | null>(
          (latest, version) =>
            !latest || version.versionNumber > latest.versionNumber ? version : latest,
          null
        )?.id ?? null);

  useEffect(() => {
    const queryTab = new URLSearchParams(search).get("tab");
    if (
      queryTab === "overview" ||
      queryTab === "criteria" ||
      queryTab === "reports" ||
      (queryTab === "requests" && canReadRequests)
    )
      setTab(queryTab);
    else if (queryTab === "policies") setTab("criteria");
  }, [search, canReadRequests]);

  const resetEditorState = () => {
    setStep("program");
    setDecisionPart("factors");
    setFocusToken(0);
    setSaveError(null);
    setSaving(false);
    setHydratedId(null);
    lastSaved.current = null;
    saveKey.current = null;
  };
  const closeEditor = () => {
    setEditorOpen(false);
    resetEditorState();
    setDraft(blankDraft());
  };
  const beginDraft = (typeId?: number, policyId?: number) => {
    const type = types.data?.find(item => item.id === typeId) ?? types.data?.[0];
    if (!type) return;
    // مسودة تطوير لمعيار قائم تبدأ باسمه ووصفه الحاليين، فلا يُستبدلان عند الحفظ؛ والمعيار الجديد يبدأ باسم مقترح بلا وصف.
    const existing =
      policyId === undefined
        ? undefined
        : policies.data?.find(item => item.policy.id === policyId)?.policy;
    resetEditorState();
    setStart("blank");
    setDraft({
      ...blankDraft(),
      supportTypeId: type.id,
      policyId: policyId ?? null,
      name: existing?.name ?? `معيار ${type.name}`,
      description: existing?.description ?? null,
      changeSummary: "إنشاء مسودة جديدة تحدد الأسئلة وأثر الإجابات بصورة مفهومة.",
    });
    setNotice("");
    setEditorOpen(true);
  };
  // يقرأ المحفوظ مرة واحدة لكل versionId: التحديث اللاحق للاستعلام (إعادة جلب أو تركيز نافذة) لا يستبدل ما كتبه المسؤول.
  useEffect(() => {
    const item = versionDetail.data as VersionDetailItem | undefined;
    if (
      !item ||
      draft.versionId === null ||
      hydratedId === draft.versionId ||
      item.version.id !== draft.versionId ||
      versionDetail.isFetching
    )
      return;
    setHydratedId(draft.versionId);
    setDraft(draftFromVersionDetail(item));
  }, [versionDetail.data, versionDetail.isFetching, draft.versionId, hydratedId, hydrateRound]);
  const editDraft = (versionId: number) => {
    resetEditorState();
    setHydrateRound(round => round + 1);
    setDraft({ ...blankDraft(), versionId });
    setNotice("");
    setEditorOpen(true);
  };
  const patchFactor = (factorId: string, patch: Partial<Factor>) =>
    setDraft(current => ({
      ...current,
      factors: current.factors.map(factor =>
        factor.id === factorId ? { ...factor, ...patch } : factor
      ),
    }));
  const patchBand = (factorId: string, bandId: string, patch: Partial<Band>) =>
    setDraft(current => ({
      ...current,
      factors: current.factors.map(factor =>
        factor.id === factorId
          ? {
              ...factor,
              bands: factor.bands.map(band => (band.id === bandId ? { ...band, ...patch } : band)),
            }
          : factor
      ),
    }));
  const addBand = (factor: Factor) => {
    if (factor.kind === "select") {
      patchFactor(factor.id, {
        bands: [
          ...factor.bands,
          {
            id: `${factor.id}-choice-${Date.now()}`,
            label: "إجابة جديدة",
            equals: "إجابة جديدة",
            score: 0,
            explanation: "اشرح ماذا يحدث عند اختيار هذه الإجابة.",
          },
        ],
      });
      return;
    }
    if (factor.bands.some(band => toNumber(band.max) === undefined)) {
      setNotice(
        `لا يمكن إضافة نطاق بعد «${factor.label}» لأن هناك نطاقًا بلا حد أعلى. أضف حدًا أعلى له أولًا أو عدّل النطاقات الحالية.`
      );
      return;
    }
    const nextMin =
      Math.max(...factor.bands.map(band => Number(band.max ?? 0))) +
      (draft.convention === "half_open" ? 0 : 1);
    patchFactor(factor.id, {
      bands: [...factor.bands, freshBand(factor.id, nextMin, factor.bands.length)],
    });
  };

  /**
   * حفظ المسودة كلها: التالي والحفظ الصريح يمران من هنا. بلا تغيير منذ آخر حفظ لا طلب. ينجح فيُسجَّل أنه حُفظ، أو يفشل فتبقى
   * الخطوة الحالية بمدخلاتها وتظهر الرسالة مع «أعد المحاولة» بالمفتاح نفسه، فلا مسودتان من ضغطتين.
   */
  const persist = async (): Promise<boolean> => {
    if (!draft.supportTypeId) {
      setSaveError("اختر نوع دعم قبل الحفظ.");
      return false;
    }
    const fieldSchema = fieldSchemaForSave(
      draft,
      (fieldCatalog.data ?? []) as ReadonlyArray<{ key: string; options?: unknown }>
    );
    const ruleSchema =
      draft.convention === "half_open"
        ? toRuleSchemaV2(draft, draft.ruleBase)
        : {
            threshold: draft.threshold ?? 0,
            factors: draft.factors.map(({ valueSchema: _shape, ...factor }) => factor),
            exceptions: draft.exceptions,
            publicDecisionNote: draft.publicDecisionNote,
          };
    const payload = {
      supportTypeId: draft.supportTypeId,
      name: draft.name,
      ...(draft.description ? { description: draft.description } : {}),
      changeSummary: draft.changeSummary,
      fieldSchema,
      ruleSchema,
      sources: draft.sources,
      benefitRule: benefitRuleForSave(draft.benefitRule),
      explanationSchema: {
        mode: "safe-public-summary",
        publicDisclaimer: draft.publicDecisionNote,
      },
      workflowSchema: workflowSchemaForSave(draft.workflow, draft.workflowBase),
    };
    const fingerprint = JSON.stringify(payload);
    if (draft.versionId !== null && lastSaved.current === fingerprint) {
      setSaveError(null);
      return true;
    }
    if (!saveKey.current || saveKey.current.payload !== fingerprint)
      saveKey.current = { payload: fingerprint, key: newIdempotencyKey() };
    setSaving(true);
    setSaveError(null);
    try {
      if (draft.versionId !== null)
        await updateDraft.mutateAsync({ versionId: draft.versionId, ...payload });
      else {
        const created = await createDraft.mutateAsync({
          policyId: draft.policyId ?? undefined,
          ...payload,
          idempotencyKey: saveKey.current.key,
        });
        // النسخة المنشأة تصبح مسودة المحرر دون إعادة قراءتها فوق ما كتبه المسؤول.
        setHydratedId(created.versionId);
        setDraft(current => ({
          ...current,
          versionId: created.versionId,
          policyId: created.policyId,
        }));
      }
      lastSaved.current = fingerprint;
      saveKey.current = null;
      void policies.refetch();
      void versions.refetch();
      void versionDetail.refetch?.();
      refetchFindings.current?.();
      return true;
    } catch (failure) {
      setSaveError(
        failure instanceof Error && failure.message
          ? failure.message
          : "تعذر حفظ المسودة. حاول مرة أخرى."
      );
      return false;
    } finally {
      setSaving(false);
    }
  };
  const goNext = async () => {
    lastAction.current = "next";
    // ما يمنع الحفظ في الخطوة الحالية يُصحَّح أولًا ويُركَّز على أول حقل غير صالح؛ وغيره من الخطوات لا يوقف المسؤول (غير المكتمل تنبيه).
    const stepBlocking = blockingIssues.find(issue => issue.step === step);
    if (stepBlocking) {
      if (step === "decision") setDecisionPart(decisionPartOf(stepBlocking));
      setFocusToken(token => token + 1);
      return;
    }
    if (await persist())
      setStep(EDITOR_STEPS[Math.min(stepIndexOf(step) + 1, EDITOR_STEPS.length - 1)].key);
  };
  const goBack = () => setStep(EDITOR_STEPS[Math.max(stepIndexOf(step) - 1, 0)].key);
  const saveAndClose = async () => {
    lastAction.current = "save";
    // الحفظ لا ينشر (القاعدة 5): ينشر النسخة صاحب اعتماد غير من أنشأها أو حررها آخر مرة.
    if (await persist()) closeEditor();
  };
  const jumpTo = (target: EditorStepKey) => {
    if (target === "decision") {
      const first =
        blockingIssues.find(issue => issue.step === "decision") ??
        qualityIssues.find(issue => issue.step === "decision");
      if (first) setDecisionPart(decisionPartOf(first));
    }
    setStep(target);
    setFocusToken(token => token + 1);
  };
  const onTemplateCreated = (created: TemplateCreated) => {
    // المسودة المنشأة من القالب تُقرأ من الخادم مرة واحدة، ثم يبدأ المسؤول بالأسئلة.
    setHydratedId(null);
    setHydrateRound(round => round + 1);
    lastSaved.current = null;
    saveKey.current = null;
    setDraft(current => ({ ...current, versionId: created.versionId, policyId: created.policyId }));
    setNotice(created.notices.join(" "));
    void policies.refetch();
    setStep("questions");
  };
  const onTableSaved = (tableId: string, table: Record<string, unknown>) =>
    setDraft(current => ({
      ...current,
      ruleBase: {
        ...(current.ruleBase ?? {}),
        tables: recordsOf(current.ruleBase?.tables).map(item =>
          item.id === tableId ? table : item
        ),
      },
    }));

  if (!canRead) return <NoPolicyAccess user={user} onNavigate={setLocation} />;

  const sourceOpen = (source: PolicySource) =>
    !source.title.trim() ||
    source.title === "بند جديد" ||
    !source.institutionalInterpretation.trim();
  const sourcesBlocking = qualityIssues.some(
    issue =>
      issue.step === "review" && issue.blocking && issue.message.includes("«نصوص البنود وتفسيرها»")
  );
  /**
   * الشرح المكتوب في بطاقة الشرط: يُحدَّث بنده في «نصوص البنود وتفسيرها» أو يُنشأ. والبند المنشأ من بطاقة الشرط (نصه نص الشرط)
   * إذا مُسح شرحه ومرجعه يُزال، فلا يبقى بند فارغ يمنع الحفظ. وبنود اللائحة المكتوبة (نصها غير عنوانها) تبقى ولو مُسح شرحها.
   */
  const upsertSource = (source: SourceRecord) =>
    setDraft(current => {
      const previous = current.sources.find(item => item.sourceKey === source.sourceKey);
      const next: PolicySource = {
        ...previous,
        sourceKey: source.sourceKey,
        title: source.title,
        clauseReference: source.clauseReference?.trim() ? source.clauseReference : undefined,
        originalText: source.originalText,
        institutionalInterpretation: source.institutionalInterpretation ?? "",
        executionMode: (source.executionMode ??
          previous?.executionMode ??
          "human_judgment") as PolicySource["executionMode"],
      };
      const empty = !next.institutionalInterpretation.trim() && !next.clauseReference;
      const fromCard =
        !next.originalText ||
        next.originalText === next.title ||
        `شرح «${next.originalText}»` === next.title;
      if (empty && fromCard)
        return {
          ...current,
          sources: current.sources.filter(item => item.sourceKey !== source.sourceKey),
        };
      return {
        ...current,
        sources: previous
          ? current.sources.map(item => (item.sourceKey === source.sourceKey ? next : item))
          : [...current.sources, next],
      };
    });
  const patchSource = (index: number, patch: Partial<PolicySource>) =>
    setDraft(current => ({
      ...current,
      sources: current.sources.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item
      ),
    }));
  const sourcesSection = (
    <AutoOpenDetails
      openWhen={sourcesBlocking}
      data-testid="sources-section"
      className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4"
    >
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2">
        <span className="font-black">نصوص البنود وتفسيرها</span>
        <span className="text-xs font-bold text-slate-700">
          عدد البنود:{" "}
          <span dir="ltr" className="tabular-nums">
            {draft.sources.length}
          </span>
        </span>
      </summary>
      <div className="space-y-3 pb-4">
        <div
          data-testid="sources-explainer"
          className="space-y-1 rounded-xl bg-white p-3 text-xs leading-5 text-slate-700"
        >
          <p>
            <b>ما هذا القسم؟</b> بنود هذه النسخة في مكان واحد: نص كل بند كما تعتمده المؤسسة، وشرح
            تطبيقه للباحث.
          </p>
          <p>
            <b>من أين تأتي؟</b> شرح كل شرط يُكتب في بطاقة الشرط نفسها («كيف يطبّق الباحث هذا البند؟»)
            ويظهر هنا تلقائيًا. ويمكنك أن تضيف هنا بندًا من لائحتكم لتربطه بأكثر من شرط أو بسؤال نقاط.
          </p>
          <p>
            <b>إن لم تكن لكم لائحة مكتوبة</b> فنصوص هذا البرنامج هي نظامكم، ولا يحتاج الموظف أي ملف
            خارج النظام. ويحفظ النظام مع كل نتيجة البند الذي بُنيت عليه، ليُراجَع القرار لاحقًا.
          </p>
        </div>
        <button
          onClick={() =>
            setDraft(current => ({
              ...current,
              sources: [
                ...current.sources,
                {
                  sourceKey: nextSourceKey(current.sources),
                  title: "بند جديد",
                  institutionalInterpretation: "",
                  executionMode: "automatic",
                },
              ],
            }))
          }
          className="min-h-11 rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm font-black text-amber-950"
        >
          <Plus className="inline h-4 w-4" /> أضف بندًا
        </button>
        {draft.sources.map((source, index) => (
          <AutoOpenDetails
            key={`${source.sourceKey}-${index}`}
            openWhen={sourceOpen(source)}
            className="rounded-2xl border border-amber-100 bg-white px-4"
          >
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate font-black">
                بند {index + 1}: {source.title || "بلا اسم"}
              </span>
              <span className="shrink-0 text-xs font-bold text-slate-600">
                {EXECUTION_MODE_LABELS_AR[source.executionMode]}
              </span>
            </summary>
            <div className="pb-4">
              <div className="grid gap-3 lg:grid-cols-2">
                <label className="text-xs font-black">
                  اسم البند
                  <HelpTip k="policyEditor.sourceTitle" />
                  <input
                    value={source.title}
                    onChange={event => patchSource(index, { title: event.target.value })}
                    className={input}
                    placeholder="مثال: الشرط الخاص 1 من نموذج الترميم"
                  />
                  <span className="mt-1 block font-normal text-slate-600">
                    الاسم الذي يظهر عند ربط البند بشرط أو سؤال.
                  </span>
                </label>
                <label className="text-xs font-black">
                  من ينفذ هذا البند؟
                  <HelpTip k="policyEditor.sourceExecutionMode" />
                  <select
                    value={source.executionMode}
                    onChange={event =>
                      patchSource(index, {
                        executionMode: event.target.value as PolicySource["executionMode"],
                      })
                    }
                    className={input}
                  >
                    {(
                      Object.keys(EXECUTION_MODE_LABELS_AR) as Array<PolicySource["executionMode"]>
                    ).map(mode => (
                      <option key={mode} value={mode}>
                        {EXECUTION_MODE_LABELS_AR[mode]}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block font-normal text-slate-600">
                    {EXECUTION_MODE_HINTS_AR[source.executionMode]} وهو وصف للتتبع والمقارنة لا يغيّر
                    الحساب؛ الحساب يحدده السؤال أو «نوع التقييم» في الشرط.
                  </span>
                </label>
              </div>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <label className="text-xs font-black">
                  القسم في لائحتكم (إن وُجد)
                  <HelpTip k="policyEditor.sourceSection" />
                  <input
                    value={source.sectionLabel ?? ""}
                    onChange={event => patchSource(index, { sectionLabel: event.target.value })}
                    className={input}
                    placeholder="مثال: ترميم المنزل — شروط المستفيد"
                  />
                </label>
                <label className="text-xs font-black">
                  المرجع في لائحتكم (إن وُجد)
                  <HelpTip k="policyEditor.sourceReference" />
                  <input
                    value={source.clauseReference ?? ""}
                    onChange={event => patchSource(index, { clauseReference: event.target.value })}
                    className={input}
                    placeholder="مثال: الشرط الخاص 1"
                  />
                </label>
              </div>
              <label className="mt-3 block text-xs font-black">
                نص البند
                <HelpTip k="policyEditor.sourceText" />
                <textarea
                  value={source.originalText ?? ""}
                  onChange={event => patchSource(index, { originalText: event.target.value })}
                  className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
                />
                <span className="mt-1 block font-normal text-slate-600">
                  اكتبه بلفظه كما تعتمده المؤسسة. يراه الباحث تحت الشرح إن اختلف عن نص الشرط.
                </span>
              </label>
              <label className="mt-3 block text-xs font-black">
                كيف يطبّق الباحث هذا البند؟
                <HelpTip k="policyEditor.sourceInterpretation" />
                <textarea
                  value={source.institutionalInterpretation}
                  onChange={event =>
                    patchSource(index, { institutionalInterpretation: event.target.value })
                  }
                  className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
                />
                <span className="mt-1 block font-normal text-slate-600">
                  ما الذي يُعدّ «نعم»، وما الذي يُعدّ «لا»، ومتى يرفع الباحث سؤالًا إلى مسؤول السياسة.
                </span>
              </label>
              <button
                onClick={() =>
                  setDraft(current => ({
                    ...current,
                    sources: current.sources.filter((_, itemIndex) => itemIndex !== index),
                  }))
                }
                className="mt-2 min-h-11 text-xs font-black text-rose-700"
              >
                حذف البند
              </button>
            </div>
          </AutoOpenDetails>
        ))}
      </div>
    </AutoOpenDetails>
  );
  /** العامل يُفتح وحده إن كان الوحيد أو عليه ما يمنع الحفظ؛ وإلا يبقى سطرًا بعنوانه. */
  const factorOpen = (factor: Factor) =>
    draft.factors.length <= 1 ||
    qualityIssues.some(
      issue => issue.step === "decision" && issue.blocking && issue.message.includes(factor.label)
    );
  const factorsSection = (
    <section className="rounded-2xl border border-sky-200 bg-sky-50/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-black">عوامل النقاط ومسار كل معلومة</h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            لكل عامل مفهوم من القاموس ومن يتعامل معه؛ شرائحه وأثرها في «الشرائح والأثر».
          </p>
        </div>
        <div className="flex gap-2">
          {canManageDictionary && (
            <button
              onClick={() => bootstrapFields.mutate()}
              disabled={bootstrapFields.isPending}
              className="min-h-11 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-black text-sky-900"
            >
              تهيئة القاموس الأساسي ({fieldCatalog.data?.length ?? 0})
            </button>
          )}
          <button
            onClick={() =>
              setDraft(current => ({ ...current, factors: [...current.factors, freshFactor()] }))
            }
            className="min-h-11 rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm font-black text-sky-900"
          >
            <Plus className="inline h-4 w-4" /> أضف عاملًا للنقاط
          </button>
        </div>
      </div>
      <div className="mt-4 space-y-3">
        {draft.factors.map((factor, factorIndex) => (
          <AutoOpenDetails
            key={factor.id}
            openWhen={factorOpen(factor)}
            className="rounded-2xl border border-slate-200 bg-white p-4"
          >
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2">
              <span className="font-black">
                عامل {factorIndex + 1}: {factor.label || "بلا اسم"}
              </span>
              <span className="text-xs font-bold text-slate-600">{stages[factor.stage].title}</span>
            </summary>
            <div className="flex justify-end">
              <button
                onClick={() =>
                  setDraft(current => ({
                    ...current,
                    factors: current.factors.filter(item => item.id !== factor.id),
                  }))
                }
                className="min-h-11 flex items-center gap-1 text-xs font-black text-rose-700 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                حذف العامل
              </button>
            </div>
            <div className="mt-4 grid gap-3 lg:grid-cols-3">
              <label className="text-xs font-black text-slate-700">
                ما السؤال؟
                <HelpTip k="policyEditor.factorLabel" />
                <input
                  value={factor.label}
                  aria-invalid={!factor.label.trim() || factor.label === "سؤال دراسة جديد"}
                  onChange={event => patchFactor(factor.id, { label: event.target.value })}
                  className={input}
                  placeholder="مثال: إجمالي الدخل الشهري"
                />
                <span className="mt-1 block font-normal text-slate-500">
                  هذا هو النص الذي يفهمه الموظف أو المتقدم.
                </span>
              </label>
              <label className="text-xs font-black text-slate-700">
                مفهوم من القاموس
                <HelpTip k="policyEditor.factorConcept" />
                <select
                  value={factor.fieldId}
                  onChange={event => {
                    const item = fieldCatalog.data?.find(field => field.key === event.target.value);
                    const kind: Kind =
                      item?.kind === "numeric_band" || item?.kind === "select"
                        ? item.kind
                        : factor.kind;
                    patchFactor(
                      factor.id,
                      item
                        ? {
                            fieldId: item.key,
                            label: item.name,
                            kind,
                            stage: item.defaultStage as Stage,
                            valueSchema:
                              kind === "numeric_band"
                                ? conceptValueSchema(item.key, item)
                                : undefined,
                          }
                        : { fieldId: event.target.value, valueSchema: undefined }
                    );
                  }}
                  className={input}
                >
                  <option value={factor.fieldId}>
                    {fieldCatalog.data?.some(field => field.key === factor.fieldId)
                      ? "اختر مفهومًا"
                      : "مفهوم محفوظ قديم — اختر مفهومًا من القاموس لمراجعته"}
                  </option>
                  {fieldCatalog.data
                    ?.filter(field => field.key !== factor.fieldId)
                    .map(field => (
                      <option key={field.id} value={field.key}>
                        {field.name}
                        {field.unitLabel ? ` — ${field.unitLabel}` : ""}
                      </option>
                    ))}
                </select>
                <span className="mt-1 block font-normal text-slate-500">
                  القاموس يمنع اختلاف معنى الحقل بين سياسات الدعم.
                </span>
                {draft.convention === "half_open" && factor.kind === "numeric_band" && (
                  <span
                    data-testid={`value-shape-${factor.id}`}
                    className="mt-1 block font-normal leading-5 text-sky-900"
                  >
                    {describeValueSchema(
                      factor.valueSchema ??
                        conceptValueSchema(
                          factor.fieldId,
                          fieldCatalog.data?.find(field => field.key === factor.fieldId)
                        )
                    )}
                  </span>
                )}
              </label>
              <label className="text-xs font-black text-slate-700">
                البند الذي يستند إليه السؤال
                <HelpTip k="policyEditor.factorSource" />
                <select
                  value={factor.sourceKey ?? ""}
                  onChange={event => patchFactor(factor.id, { sourceKey: event.target.value })}
                  className={input}
                >
                  <option value="">اختر مصدرًا</option>
                  {draft.sources.map(source => (
                    <option key={source.sourceKey} value={source.sourceKey}>
                      {source.title}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block font-normal text-slate-500">
                  يظهر للفريق عند تفسير سبب القاعدة.
                </span>
              </label>
              <div className="text-xs font-black text-slate-700">
                كيف تكون الإجابة؟
                <HelpTip k="policyEditor.factorKind" />
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    onClick={() =>
                      patchFactor(factor.id, {
                        kind: "numeric_band",
                        matchPolicy: "unique",
                        valueSchema: conceptValueSchema(
                          factor.fieldId,
                          fieldCatalog.data?.find(field => field.key === factor.fieldId)
                        ),
                        bands: [freshBand(factor.id, 0, 0)],
                      })
                    }
                    className={`min-h-11 rounded-xl border p-3 text-right ${factor.kind === "numeric_band" ? "border-sky-600 bg-sky-50 text-sky-950" : "border-slate-200 text-slate-600"}`}
                  >
                    <b>رقم</b>
                    <br />
                    <span className="font-normal">مثل الدخل والعمر</span>
                  </button>
                  <button
                    onClick={() =>
                      patchFactor(factor.id, {
                        kind: "select",
                        matchPolicy: "unique",
                        valueSchema: undefined,
                        bands: [
                          {
                            id: `${factor.id}-choice`,
                            label: "إجابة جديدة",
                            equals: "إجابة جديدة",
                            score: 0,
                            explanation: "اشرح ماذا يحدث عند اختيار هذه الإجابة.",
                            effect: {
                              type: "score",
                              message: "تضاف النقاط وفق إجابة المتقدم أو الدارس.",
                            },
                          },
                        ],
                      })
                    }
                    className={`min-h-11 rounded-xl border p-3 text-right ${factor.kind === "select" ? "border-violet-600 bg-violet-50 text-violet-950" : "border-slate-200 text-slate-600"}`}
                  >
                    <b>اختيار</b>
                    <br />
                    <span className="font-normal">مثل وضع السكن</span>
                  </button>
                </div>
              </div>
              <div className="text-xs font-black text-slate-700">
                من يتعامل مع الإجابة؟
                <HelpTip k="policyEditor.factorStage" />
                <div className="mt-2 grid gap-2">
                  {(["applicant", "review", "committee"] as Stage[]).map(stage => (
                    <button
                      key={stage}
                      onClick={() => patchFactor(factor.id, { stage })}
                      className={`min-h-11 rounded-xl border px-3 py-2 text-right ${factor.stage === stage ? "border-brand-700 bg-brand-50 text-brand-950" : "border-slate-200 text-slate-600"}`}
                    >
                      {stages[stage].title}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 p-3 text-sm leading-6 text-brand-950">
              <b>مصير هذه المعلومة الآن:</b> {stages[factor.stage].effect}
              <label className="mt-3 flex min-h-11 items-center gap-2 text-xs font-bold">
                <input
                  type="checkbox"
                  checked={factor.required}
                  onChange={event => patchFactor(factor.id, { required: event.target.checked })}
                  className="accent-brand-700"
                />
                لا تكتمل القراءة قبل توفر هذه المعلومة
                <HelpTip k="policyEditor.factorRequired" />
              </label>
            </div>
          </AutoOpenDetails>
        ))}
      </div>
    </section>
  );
  const bandsSection = (
    <section
      aria-label="الشرائح والأثر"
      className="rounded-2xl border border-sky-200 bg-sky-50/50 p-4"
    >
      {draft.factors.length === 0 ? (
        <p className="text-sm text-slate-600">
          أضف عاملًا في «العوامل والحد» أولًا، ثم حدد شرائحه هنا.
        </p>
      ) : (
        <div className="space-y-3">
          {draft.factors.map((factor, factorIndex) => (
            <AutoOpenDetails
              key={`bands-${factor.id}`}
              openWhen={factorOpen(factor)}
              className="rounded-2xl border border-slate-200 bg-white p-4"
            >
              <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2">
                <span className="font-black">
                  عامل {factorIndex + 1}: {factor.label || "بلا اسم"}
                </span>
                <span className="text-xs font-bold text-slate-600">
                  <span dir="ltr" className="tabular-nums">
                    {factor.bands.length}
                  </span>{" "}
                  شرائح
                </span>
              </summary>
              <div className="mt-4 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="font-black">الشرائح والنطاقات التي تغيّر النقاط</h4>
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      {factor.kind === "numeric_band"
                        ? "رتّب النطاقات بلا تداخل. لا يمكن أن تدخل قيمة واحدة في نطاقين."
                        : "اكتب إجابة عربية مختلفة لكل خيار، ثم اشرح أثرها."}
                    </p>
                  </div>
                  <button
                    onClick={() => addBand(factor)}
                    className="min-h-11 rounded-xl border border-brand-200 px-3 py-2 text-xs font-black text-brand-800"
                  >
                    أضف نطاقًا
                  </button>
                </div>
                {factor.kind === "numeric_band" &&
                  draft.convention === "half_open" &&
                  halfOpenBandWarnings(factor).map(warning => (
                    <p
                      key={warning}
                      className="mt-2 rounded-xl border border-sky-200 bg-sky-50 p-2 text-xs leading-5 text-sky-950"
                    >
                      <b>تنبيه:</b> {warning}
                    </p>
                  ))}
                <div className="mt-3 space-y-3">
                  {factor.bands.map(band => {
                    const rangeError =
                      factor.kind === "numeric_band" &&
                      toNumber(band.min) !== undefined &&
                      toNumber(band.max) !== undefined &&
                      Number(band.min) > Number(band.max)
                        ? "الحد الأدنى أكبر من الحد الأعلى؛ صحح الترتيب."
                        : "";
                    return (
                      <div
                        key={band.id}
                        className={`rounded-2xl border p-3 ${rangeError ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-slate-50"}`}
                      >
                        <div className="grid gap-2 lg:grid-cols-[1.15fr_.7fr_.7fr_.55fr_1.4fr]">
                          <label className="text-xs font-black">
                            {factor.kind === "numeric_band" ? "اسم الشريحة" : "الإجابة التي ستظهر"}
                            {factor.kind === "numeric_band" ? (
                              <HelpTip k="policyEditor.bandLabel" />
                            ) : (
                              <HelpTip k="policyEditor.choiceLabel" />
                            )}
                            <input
                              value={band.label}
                              onChange={event =>
                                patchBand(
                                  factor.id,
                                  band.id,
                                  factor.kind === "select"
                                    ? selectBandLabelPatch(
                                        band,
                                        event.target.value,
                                        declaredChoiceIds(
                                          draft.fieldBase,
                                          fieldCatalog.data as
                                            | ReadonlyArray<{ key: string; options?: unknown }>
                                            | undefined,
                                          factor.fieldId
                                        )
                                      )
                                    : { label: event.target.value }
                                )
                              }
                              className={input}
                              placeholder={
                                factor.kind === "numeric_band"
                                  ? "مثال: من 1 إلى 3,000"
                                  : "مثال: السكن بالإيجار"
                              }
                            />
                          </label>
                          {factor.kind === "numeric_band" ? (
                            <>
                              <label className="text-xs font-black">
                                {draft.convention === "half_open" ? "من (يشمل)" : "الحد الأدنى"}
                                {draft.convention === "half_open" ? (
                                  <HelpTip k="policyEditor.bandFrom" />
                                ) : (
                                  <HelpTip k="policyEditor.bandMinClosed" />
                                )}
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  dir="ltr"
                                  aria-invalid={Boolean(rangeError)}
                                  value={band.min ?? ""}
                                  onChange={event =>
                                    patchBand(factor.id, band.id, {
                                      min:
                                        event.target.value === ""
                                          ? undefined
                                          : Number(event.target.value),
                                    })
                                  }
                                  className={input}
                                />
                              </label>
                              <label className="text-xs font-black">
                                {draft.convention === "half_open"
                                  ? "إلى أقل من (لا يشمل)"
                                  : "الحد الأعلى"}
                                {draft.convention === "half_open" ? (
                                  <HelpTip k="policyEditor.bandTo" />
                                ) : (
                                  <HelpTip k="policyEditor.bandMaxClosed" />
                                )}
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  dir="ltr"
                                  placeholder="بدون حد"
                                  value={band.max ?? ""}
                                  onChange={event =>
                                    patchBand(factor.id, band.id, {
                                      max:
                                        event.target.value === ""
                                          ? undefined
                                          : Number(event.target.value),
                                    })
                                  }
                                  className={input}
                                />
                              </label>
                            </>
                          ) : (
                            <div className="rounded-xl bg-violet-50 px-3 py-2 text-xs leading-5 text-violet-950 lg:col-span-2">
                              تظهر هذه الإجابة باسم عربي في النموذج؛ لا تظهر أي رموز داخلية.
                            </div>
                          )}
                          <label className="text-xs font-black">
                            النقاط
                            <HelpTip k="policyEditor.bandScore" />
                            <input
                              type="number"
                              value={band.score}
                              onChange={event =>
                                patchBand(factor.id, band.id, {
                                  score: Number(event.target.value) || 0,
                                })
                              }
                              className={input}
                            />
                          </label>
                          <label className="text-xs font-black">
                            لماذا تؤثر هذه الشريحة؟
                            <HelpTip k="policyEditor.bandExplanation" />
                            <textarea
                              value={band.explanation}
                              onChange={event =>
                                patchBand(factor.id, band.id, { explanation: event.target.value })
                              }
                              className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
                              placeholder="مثال: تزداد أولوية الدراسة بسبب..."
                            />
                          </label>
                        </div>
                        <p className="mt-3 rounded-xl bg-white p-3 text-xs leading-5 text-slate-700">
                          <b>الأثر المباشر:</b> عند{" "}
                          {factor.kind === "numeric_band"
                            ? `وقوع الإجابة ضمن «${band.label || "هذا النطاق"}»`
                            : `اختيار «${band.label || "هذه الإجابة"}»`}{" "}
                          تضاف <b>{band.score} نقطة</b> لأولوية الدراسة.{" "}
                          {factor.stage === "applicant"
                            ? "لا تعد هذه النتيجة قرارًا ولا صرفًا."
                            : factor.stage === "review"
                              ? "لا يضاف الأثر إلا بعد تحقق الدارس."
                              : "لا يتحول الأثر وحده إلى قرار."}
                        </p>
                        {factor.kind === "numeric_band" && draft.convention === "half_open" && (
                          <p
                            data-testid={`band-range-${band.id}`}
                            className="mt-2 rounded-xl bg-sky-50 p-2 text-xs leading-5 text-sky-950"
                          >
                            <b>الشريحة:</b>{" "}
                            {describeHalfOpenBand(toNumber(band.min), toNumber(band.max))}
                          </p>
                        )}
                        {rangeError && (
                          <p className="mt-2 text-xs font-bold text-rose-800">{rangeError}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </AutoOpenDetails>
          ))}
        </div>
      )}
    </section>
  );
  const effectsSection = (
    <details className="rounded-2xl border border-violet-200 bg-violet-50/60 p-4">
      <summary className="flex min-h-11 cursor-pointer items-center font-black">
        أثر كل شريحة في مسار الطلب
      </summary>
      <div>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          اختر ما الذي يحدث عندما تطابق الإجابة الشريحة. هذا مختلف عن «لماذا تؤثر»، ويمنع افتراض أن
          كل قاعدة تعني نقاطًا.
        </p>
      </div>
      <div className="mt-4 space-y-3">
        {draft.factors.flatMap(factor =>
          factor.bands.map(band => (
            <article
              key={`effect-${factor.id}-${band.id}`}
              className="rounded-2xl border border-violet-100 bg-white p-3"
            >
              <p className="text-sm font-black">
                {factor.label} ← {band.label}
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-black">
                  نوع الأثر
                  <HelpTip k="policyEditor.effectType" />
                  <select
                    value={band.effect?.type ?? "score"}
                    onChange={event => {
                      const type = event.target.value as EffectType;
                      patchBand(factor.id, band.id, {
                        effect: { type, message: band.effect?.message || effectDetails[type].hint },
                      });
                    }}
                    className={input}
                  >
                    {(Object.keys(effectDetails) as EffectType[])
                      .filter(type => draft.convention !== "half_open" || type !== "hard_block")
                      .map(type => (
                        <option key={type} value={type}>
                          {effectDetails[type].title}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="text-xs font-black">
                  رسالة الأثر
                  <HelpTip k="policyEditor.effectMessage" />
                  <textarea
                    value={band.effect?.message ?? ""}
                    onChange={event =>
                      patchBand(factor.id, band.id, {
                        effect: { type: band.effect?.type ?? "score", message: event.target.value },
                      })
                    }
                    className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
                    placeholder="ماذا سيفعل النظام بهذه النتيجة؟"
                  />
                </label>
              </div>
              <p className="mt-2 rounded-xl bg-violet-50 p-3 text-xs leading-5 text-violet-950">
                <b>الشرح:</b> {effectDetails[band.effect?.type ?? "score"].hint}
              </p>
            </article>
          ))
        )}
      </div>
    </details>
  );
  const stepContents = (saved: SavedFindingsState): Record<EditorStepKey, React.ReactNode> => ({
    program: (
      <>
        <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-4">
          <label className="text-sm font-bold">
            نوع الدعم
            <HelpTip k="policyEditor.supportType" />
            <select
              value={draft.supportTypeId ?? ""}
              disabled={Boolean(draft.versionId)}
              onChange={event =>
                setDraft(current => ({ ...current, supportTypeId: Number(event.target.value) }))
              }
              className={input}
            >
              {types.data?.map(type => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs font-normal text-slate-500">
              النوع يحدد أين سيظهر هذا المعيار.
            </span>
          </label>
          <label className="text-sm font-bold">
            اسم المعيار
            <HelpTip k="policyEditor.policyName" />
            <input
              value={draft.name}
              aria-invalid={draft.name.trim().length < 3}
              onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
              className={input}
            />
            <span className="mt-1 block text-xs font-normal text-slate-500">
              اسم داخلي للفريق، واحد لكل نسخ هذا البرنامج: تغييره هنا يغيّر اسم المعيار في نسخه كلها.
              ولا يراه المتقدم.
            </span>
          </label>
        </section>
        {!draft.versionId && canEdit && (
          <TemplatePicker
            value={start}
            onChange={setStart}
            supportTypeId={draft.supportTypeId}
            policyId={draft.policyId}
            name={draft.name}
            changeSummary={draft.changeSummary}
            dictionary={dictionaryRows ?? []}
            onCreated={onTemplateCreated}
          />
        )}
        {!draft.versionId && start !== "blank" && (
          <p
            role="note"
            className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"
          >
            أنشئ المسودة من القالب أولًا لتنتقل إلى الأسئلة، أو اختر «مسودة فارغة».
          </p>
        )}
      </>
    ),
    questions: (
      <QuestionsStep
        questions={draft.questions}
        onChange={questions => setDraft(current => ({ ...current, questions }))}
        dictionary={fieldCatalog.isLoading ? undefined : (dictionaryRows ?? [])}
        documents={draft.requiredDocuments}
        factorBound={factorBound}
      />
    ),
    decision: isConditionsPattern(draft) ? (
      <>
        {draft.convention === "half_open" && (
          <PolicyRuleV2Sections
            compact
            ruleSchema={toRuleSchemaV2(draft, draft.ruleBase)}
            versionId={draft.versionId}
            sources={draft.sources}
            onSourceChange={upsertSource}
            facts={factOptions}
            onChange={next => setDraft(current => ({ ...current, ruleBase: next }))}
          />
        )}
        <AutoOpenDetails
          openWhen={
            draft.factors.length > 0 &&
            qualityIssues.some(issue => issue.step === "decision" && issue.blocking)
          }
          className="rounded-2xl border border-slate-200 bg-white px-4"
        >
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-black">
            <span>عوامل النقاط</span>
            <span className="text-xs font-bold text-slate-600">
              <span dir="ltr" className="tabular-nums">
                {draft.factors.length}
              </span>
            </span>
          </summary>
          <div className="space-y-3 pb-4">
            <BoundaryConventionNote convention={draft.convention} />
            {factorsSection}
            {draft.factors.length > 0 && bandsSection}
            {draft.factors.length > 0 && effectsSection}
          </div>
        </AutoOpenDetails>
      </>
    ) : (
      <>
        <SubSteps
          label="أجزاء خطوة القرار"
          current={decisionPart}
          onChange={setDecisionPart}
          items={[
            {
              key: "factors",
              label: "العوامل والحد",
              count: draft.factors.length,
              alerts: decisionAlerts.factors,
            },
            {
              key: "bands",
              label: "الشرائح والأثر",
              count: draft.factors.reduce((sum, factor) => sum + factor.bands.length, 0),
              alerts: decisionAlerts.bands,
            },
          ]}
        />
        {decisionPart === "factors" ? (
          <>
            <section className="rounded-2xl border border-brand-200 bg-brand-50 p-4">
              <label className="block text-sm font-bold">
                النقاط المطلوبة للقبول
                <HelpTip k="policyEditor.threshold" />
                <input
                  type="number"
                  inputMode="decimal"
                  dir="ltr"
                  value={draft.threshold ?? ""}
                  placeholder="اكتب الحد"
                  aria-invalid={
                    draft.threshold !== null &&
                    (!Number.isFinite(draft.threshold) || draft.threshold < 0)
                  }
                  onChange={event =>
                    setDraft(current => ({
                      ...current,
                      threshold: event.target.value === "" ? null : Number(event.target.value),
                    }))
                  }
                  className={input}
                />
                <span className="mt-1 block text-xs font-normal text-slate-500">
                  انتقال للدراسة لا قبول تلقائي ولا مبلغ، ولا حد مفترض. أعلى نتيجة ممكنة الآن{" "}
                  <b dir="ltr" className="tabular-nums">
                    {maxPoints}
                  </b>
                  ، وأسئلة المتقدم{" "}
                  <b dir="ltr" className="tabular-nums">
                    {applicantQuestions}
                  </b>
                  .
                </span>
              </label>
            </section>
            {factorsSection}
            {draft.convention === "half_open" && (
              <PolicyRuleV2Sections
                ruleSchema={toRuleSchemaV2(draft, draft.ruleBase)}
                versionId={draft.versionId}
                sources={draft.sources}
                onSourceChange={upsertSource}
                facts={factOptions}
                onChange={next => setDraft(current => ({ ...current, ruleBase: next }))}
              />
            )}
          </>
        ) : (
          <>
            <details className="rounded-2xl border border-slate-200 bg-white px-4">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-black">
                اصطلاح حدود الشرائح
              </summary>
              <BoundaryConventionNote convention={draft.convention} />
            </details>
            {bandsSection}
            {draft.factors.length > 0 && effectsSection}
          </>
        )}
      </>
    ),
    amount: (
      <>
        <BenefitRuleEditor
          rule={draft.benefitRule}
          fieldOptions={fieldCatalog.data ?? []}
          ruleSchema={draft.ruleBase}
          onChange={benefitRule => setDraft(current => ({ ...current, benefitRule }))}
        />
        {draft.convention === "half_open" && (
          <AmountPolicyAndTables
            key={`amount-${draft.versionId ?? "new"}`}
            draft={draft}
            onPolicy={(amountPolicy, amountPolicyIssue) =>
              setDraft(current => ({
                ...current,
                ruleBase: { ...(current.ruleBase ?? toRuleSchemaV2(current, null)), amountPolicy },
                amountPolicyIssue,
              }))
            }
          />
        )}
        {draft.convention === "half_open" && canEdit && (
          <TableEditor
            versionId={draft.versionId}
            tables={amountTablesOf(draft.ruleBase)}
            onTableSaved={onTableSaved}
          />
        )}
      </>
    ),
    documents: (
      <>
        <DocumentsEditor
          documents={draft.requiredDocuments}
          onChange={requiredDocuments => setDraft(current => ({ ...current, requiredDocuments }))}
        />
        <WorkflowSettingsEditor
          key={draft.versionId ?? "new"}
          template={
            draft.convention !== "half_open" ? "v1" : draft.versionId ? "v2_saved" : "v2_new"
          }
          value={draft.workflow}
          base={draft.workflowBase}
          onChange={workflow => setDraft(current => ({ ...current, workflow }))}
          onBaseChange={workflowBase => setDraft(current => ({ ...current, workflowBase }))}
        />
      </>
    ),
    review: (
      <>
        <StepSummary issues={qualityIssues} findings={saved.data ?? []} onJump={jumpTo} />
        {draft.versionId !== null && (
          <FindingsPanel
            grouped
            findings={saved.data}
            loading={saved.isLoading}
            error={saved.error}
            onRetry={saved.refetch}
            title="نتائج المدقق لآخر حفظ"
          />
        )}
        <PreservedRuleNote base={draft.ruleBase} />
        <label className="block text-sm font-bold">
          سبب هذا التعديل
          <HelpTip k="policyEditor.changeSummary" />
          <textarea
            value={draft.changeSummary}
            aria-invalid={draft.changeSummary.trim().length < 5}
            onChange={event =>
              setDraft(current => ({ ...current, changeSummary: event.target.value }))
            }
            className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
          />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            يسجل في تاريخ النسخ.
          </span>
        </label>
        <label className="block text-sm font-bold">
          رسالة عامة للمتقدم
          <HelpTip k="policyEditor.publicDecisionNote" />
          <textarea
            value={draft.publicDecisionNote}
            onChange={event =>
              setDraft(current => ({ ...current, publicDecisionNote: event.target.value }))
            }
            className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm"
          />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            خطوة تالية مفهومة، بلا نقاط ولا حدود ولا تفاصيل اللجنة.
          </span>
        </label>
        {sourcesSection}
        {notice && (
          <p
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
          >
            {notice}
          </p>
        )}
        <p
          role="note"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-3 text-xs leading-5 text-brand-950"
        >
          <b className="text-sm">الحفظ لا ينشر النسخة.</b> {SEPARATION_RULE_TEXT}
        </p>
      </>
    ),
  });

  return (
    <div dir="rtl" className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm font-bold text-brand-700">إدارة الدعم الاجتماعي</p>
          <h1 className="mt-1 text-3xl font-black text-slate-950">لوحة أنواع الدعم والمعايير</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            أنشئ نوع الدعم، ثم ابنِ مسودة مفسرة. لا يصبح للنوع إلا معيار نشط واحد حتى يقرأ كل طلب
            بقاعدة واحدة واضحة.
          </p>
        </div>
        <div className="grid gap-2 sm:flex">
          {canManageTypes && (
            <button
              onClick={() => setTypeDialog(true)}
              className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm font-black text-brand-800"
            >
              <Plus className="h-4 w-4" />
              نوع دعم جديد
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => beginDraft()}
              disabled={!types.data?.length}
              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 py-3 text-sm font-black text-white disabled:opacity-50"
            >
              <FilePenLine className="h-4 w-4" />
              مسودة معيار
            </button>
          )}
        </div>
      </header>
      {!canEdit && !canPublish && (
        <p
          role="note"
          className="rounded-2xl border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700"
        >
          عرض للقراءة فقط: يحمل حسابك صلاحية قراءة السياسات دون تحريرها أو نشرها.
        </p>
      )}
      {publicationMessage && (
        <p
          role="status"
          className="rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm leading-6 text-brand-950"
        >
          {publicationMessage}
        </p>
      )}
      <nav className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-white p-2 sm:grid-cols-4">
        {(
          [
            ["overview", "أنواع الدعم"],
            ["criteria", "المسودات والمعايير"],
            ["requests", "طلبات المراجعة"],
            ["reports", "تقارير المقارنة"],
          ] as const
        )
          .filter(([key]) => key !== "requests" || canReadRequests)
          .map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`min-h-11 rounded-xl px-3 py-3 text-sm font-bold ${tab === key ? "bg-brand-900 text-white" : "text-slate-600"}`}
            >
              {label}
            </button>
          ))}
      </nav>
      {tab === "reports" && (
        <section className="rounded-3xl border border-indigo-200 bg-indigo-50/50 p-4 shadow-sm sm:p-6">
          <div>
            <p className="text-sm font-black text-indigo-800">تقارير مقارنة الإصدارات</p>
            <h2 className="mt-1 text-2xl font-black text-slate-950">ما الذي تغيّر بين نسختين؟</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
              تقارن هذه الشاشة نسختين من المعيار نفسه فقط؛ وتعرض الأهلية والمصادر والمرفقات
              والاستثناءات وقاعدة المنفعة والسقف. لا تنشئ اقتراحًا ولا قرارًا ولا صرفًا.
            </p>
          </div>
          <label className="mt-5 block max-w-xl text-sm font-black text-slate-800">
            اختر المعيار
            <HelpTip k="policyEditor.reportPolicy" />
            <select
              value={reportPolicyId ?? ""}
              onChange={event => {
                setReportPolicyId(event.target.value ? Number(event.target.value) : null);
                setBaselineVersionId(null);
                setComparisonVersionId(null);
              }}
              className={input}
            >
              <option value="">اختر معيارًا للمقارنة</option>
              {policies.data?.map(item => (
                <option key={item.policy.id} value={item.policy.id}>
                  {item.supportType.name} — {item.policy.name}
                </option>
              ))}
            </select>
          </label>
          {policies.isLoading && <LoadingState label="يجري تحميل المعايير" />}
          {policies.error && (
            <ErrorState
              message={`تعذر تحميل المعايير: ${policies.error.message}`}
              onRetry={() => void policies.refetch()}
            />
          )}
          {reportPolicyId && reportVersions.isLoading && <LoadingState label="يجري تحميل النسخ" />}
          {reportPolicyId && reportVersions.error && (
            <ErrorState
              message={`تعذر تحميل نسخ المعيار: ${reportVersions.error.message}`}
              onRetry={() => void reportVersions.refetch()}
            />
          )}
          {reportPolicyId && (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-black text-slate-800">
                النسخة المرجعية
                <HelpTip k="policyEditor.reportBaseline" />
                <select
                  value={baselineVersionId ?? ""}
                  onChange={event =>
                    setBaselineVersionId(event.target.value ? Number(event.target.value) : null)
                  }
                  className={input}
                >
                  <option value="">اختر النسخة الأولى</option>
                  {reportVersions.data?.map(version => (
                    <option key={version.id} value={version.id}>
                      النسخة {version.versionNumber} —{" "}
                      {version.status === "published"
                        ? "نشطة"
                        : version.status === "draft"
                          ? "مسودة"
                          : "سابقة"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-black text-slate-800">
                النسخة المقارنة
                <HelpTip k="policyEditor.reportComparison" />
                <select
                  value={comparisonVersionId ?? ""}
                  onChange={event =>
                    setComparisonVersionId(event.target.value ? Number(event.target.value) : null)
                  }
                  className={input}
                >
                  <option value="">اختر النسخة الثانية</option>
                  {reportVersions.data?.map(version => (
                    <option
                      key={version.id}
                      value={version.id}
                      disabled={version.id === baselineVersionId}
                    >
                      النسخة {version.versionNumber} —{" "}
                      {version.status === "published"
                        ? "نشطة"
                        : version.status === "draft"
                          ? "مسودة"
                          : "سابقة"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {versionComparison.isLoading && (
            <p className="mt-5 text-sm text-slate-600">يجري إعداد الفروقات…</p>
          )}
          {versionComparison.data && <VersionComparisonView data={versionComparison.data} />}
          {versionComparison.error && (
            <p
              role="alert"
              className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm leading-6 text-rose-950"
            >
              {versionComparison.error.message}
            </p>
          )}
          {reportPolicyId && !baselineVersionId && (
            <p className="mt-5 rounded-2xl border border-indigo-200 bg-white p-4 text-sm leading-6 text-indigo-950">
              اختر نسختين مختلفتين لعرض الفرق؛ تبقى النسخ السابقة محفوظة ولا تُعدَّل نتيجة المقارنة.
            </p>
          )}
        </section>
      )}
      {tab === "overview" && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-brand-200 bg-brand-50 p-5 text-sm leading-7 text-brand-950">
            <b>لماذا لا ننشر معيارين لنوع دعم واحد؟</b>
            <br />
            لأن الطلبين المتشابهين يجب أن يقرآ بالقاعدة نفسها. تحفظ المنصة المسودات والنسخ السابقة
            للنقاش، لكنها تربط الطلبات الجديدة بمعيار نشط واحد فقط.
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {typesWithPolicies.map(({ type, policies: related }) => {
              const active = related.find(item => item.activeVersionId !== null);
              return (
                <article key={type.id} className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="font-black">{type.name}</h2>
                      <p className="mt-1 text-sm leading-6 text-slate-500">
                        {type.description || "لم يكتب وصف لهذا النوع بعد."}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-black ${active ? "bg-brand-100 text-brand-800" : "bg-amber-100 text-amber-900"}`}
                    >
                      {active ? "له معيار نشط" : "يحتاج معيارًا نشطًا"}
                    </span>
                  </div>
                  <p className="mt-4 text-xs text-slate-500">
                    مسودات ونسخ محفوظة: {related.length}
                  </p>
                  {active && (
                    <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                      لا يوجد معيار نشط ثانٍ لـ«{type.name}» كي لا تتداخل قراءة الطلبات. أنشئ مسودة
                      تطوير؛ وعند نشرها تحل محل الحالي مع حفظه في التاريخ.
                    </p>
                  )}
                  {canEdit && (
                    <button
                      onClick={() => beginDraft(type.id, active?.policy.id)}
                      className="mt-4 min-h-11 text-sm font-black text-brand-800 underline underline-offset-4"
                    >
                      {active ? "أنشئ مسودة تطوير" : "ابدأ أول مسودة"}
                    </button>
                  )}
                  {canManageTypes && related.length === 0 && (
                    <ArchiveUnusedType type={type} onArchived={() => void types.refetch()} />
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}
      {tab === "criteria" && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[.9fr_1.1fr]">
          <PolicyList
            policies={policies.data ?? []}
            selectedPolicyId={selectedPolicyId}
            onSelect={id => {
              if (id !== selectedPolicyId) {
                setJustPublished(false);
                setPublishTargetChoice(null);
              }
              setSelectedPolicyId(id);
            }}
            loading={policies.isLoading}
            error={policies.error ? policies.error.message : null}
            onRetry={() => void policies.refetch()}
          />
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            {selectedPolicyId ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-black">نسخ المعيار</h2>
                    <p className="mt-1 text-sm leading-6 text-slate-500">
                      يعدّل مسؤول السياسة المسودة، وينشرها صاحب اعتماد آخر لتصبح القاعدة النشطة بدل
                      السابقة.
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 flex-col gap-2">
                      <button
                        onClick={() =>
                          beginDraft(
                            typesWithPolicies.find(item =>
                              item.policies.some(policy => policy.policy.id === selectedPolicyId)
                            )?.type.id,
                            selectedPolicyId
                          )
                        }
                        className="min-h-11 rounded-xl border border-brand-200 px-3 py-2 text-sm font-black text-brand-800"
                      >
                        مسودة جديدة
                      </button>
                      {selectedPolicy?.activeVersionId ? (
                        <NewVersionButton
                          key={selectedPolicy.policy.id}
                          activeVersionId={selectedPolicy.activeVersionId}
                          onOpen={created => {
                            void policies.refetch();
                            void versions.refetch();
                            editDraft(created.versionId);
                          }}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
                {publish.error && (
                  <p
                    role="alert"
                    className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-800"
                  >
                    {publish.error.message}
                  </p>
                )}
                {canPublish && (
                  <p className="mt-4 rounded-xl border border-violet-200 bg-violet-50 p-3 text-xs leading-5 text-violet-950">
                    <b>فصل المهام:</b> {SEPARATION_RULE_TEXT}
                  </p>
                )}
                <div className="mt-4 space-y-3">
                  {versions.isLoading ? (
                    <LoadingState label="يجري تحميل النسخ" />
                  ) : versions.error ? (
                    <ErrorState
                      message={`تعذر تحميل نسخ المعيار: ${versions.error.message}`}
                      onRetry={() => void versions.refetch()}
                    />
                  ) : !versions.data?.length ? (
                    <EmptyState message="لا نسخ لهذا المعيار بعد." />
                  ) : (
                    versions.data.map(version => {
                      const status = versionStatusLabel(version, selectedPolicy?.activeVersionId);
                      const window = windowText(version);
                      return (
                        <article key={version.id} className="rounded-xl bg-slate-50 p-4">
                          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                            <div className="min-w-0">
                              <p className="font-black">
                                النسخة <span dir="ltr">{version.versionNumber}</span>{" "}
                                <span
                                  className={`mr-2 rounded-full px-2 py-1 text-xs ${status.tone}`}
                                >
                                  {status.label}
                                </span>
                              </p>
                              <p className="mt-1 text-xs text-slate-500">{version.changeSummary}</p>
                              {window && version.status !== "draft" && (
                                <p className="mt-1 text-xs leading-5 text-slate-700">{window}</p>
                              )}
                              {version.contentHash && (
                                <AuditOnly>
                                  <p className="mt-1 break-all text-[11px] text-slate-500">
                                    البصمة:{" "}
                                    <span dir="ltr" className="font-mono">
                                      {version.contentHash.slice(0, 16)}…
                                    </span>
                                  </p>
                                </AuditOnly>
                              )}
                              {version.status === "published" && (
                                <IntakeControls
                                  version={version}
                                  canPublish={canPublish}
                                  onChanged={() => versions.refetch()}
                                />
                              )}
                            </div>
                            {version.status === "draft" && (canEdit || canPublish) && (
                              <DraftActions
                                version={version}
                                userId={user?.id}
                                canEdit={canEdit}
                                canPublish={canPublish}
                                publishing={publish.isPending}
                                isTarget={version.id === publishTargetId}
                                onTarget={() => {
                                  setJustPublished(false);
                                  setPublishTargetChoice(version.id);
                                }}
                                onEdit={() => editDraft(version.id)}
                                onPublish={window =>
                                  publish.mutate({ versionId: version.id, ...window })
                                }
                              />
                            )}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
                {selectedPolicy && (
                  <VersionRulesPanel
                    supportTypeId={selectedPolicy.supportType.id}
                    canPublish={canPublish}
                  />
                )}
                {canPublish && publishTargetId !== null && <ActionBarSpacer />}
              </>
            ) : (
              <p className="py-10 text-center text-sm text-slate-500">
                اختر معيارًا من القائمة لرؤية نسخه ومسوداته.
              </p>
            )}
          </div>
        </section>
      )}
      {tab === "requests" && canReadRequests && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-black">طلبات قيد المراجعة</h2>
              <p className="mt-1 text-sm text-slate-500">
                كل طلب يحمل نوع الدعم والنسخة التي قرأته عند الإرسال.
              </p>
            </div>
            <UsersRound className="h-5 w-5 text-slate-400" />
          </div>
          <div className="mt-5 space-y-3">
            {queue.isLoading ? (
              <LoadingState label="يجري تحميل الطلبات" />
            ) : queue.error ? (
              <ErrorState
                message={`تعذر تحميل الطلبات: ${queue.error.message}`}
                onRetry={() => void queue.refetch()}
              />
            ) : queue.data?.items.length ? (
              queue.data.items.map(item => (
                <button
                  key={item.application.id}
                  onClick={() => setLocation(`/application/${item.application.id}`)}
                  className="min-h-11 flex w-full flex-col justify-between gap-2 rounded-xl bg-slate-50 p-4 text-right sm:flex-row sm:items-center"
                >
                  <span>
                    <b>{item.supportTypeName}</b>
                    <span className="mr-2 text-xs text-slate-500">
                      <bdi dir="ltr" className="whitespace-nowrap">
                        {item.application.referenceCode}
                      </bdi>
                    </span>
                  </span>
                  <span className="text-sm font-bold text-brand-800">فتح بطاقة الدراسة</span>
                </button>
              ))
            ) : (
              <EmptyState message="لا توجد طلبات للمراجعة حاليًا." />
            )}
          </div>
          <PageNav
            page={queuePages.page}
            nextCursor={queue.data?.nextCursor}
            onOlder={queuePages.older}
            onNewer={queuePages.newer}
          />
        </section>
      )}
      {typeDialog && (
        <div className="fixed inset-0 z-50 flex items-end bg-slate-950/40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center sm:justify-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="إنشاء نوع دعم جديد"
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-[2rem] bg-white p-6"
          >
            <h2 className="text-xl font-black">إنشاء نوع دعم جديد</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              اكتب الاسم والوصف اللذين يراهما الفريق والمتقدم. ينشئ النظام رمز الربط داخليًا ولا
              يظهره في الواجهة.
            </p>
            <label className="mt-5 block text-sm font-bold">
              اسم نوع الدعم
              <HelpTip k="policyEditor.typeName" />
              <input
                value={typeName}
                onChange={event => setTypeName(event.target.value)}
                className={input}
                placeholder="مثال: دعم الأجهزة الطبية"
              />
            </label>
            <label className="mt-4 block text-sm font-bold">
              متى يستخدم هذا الدعم؟
              <HelpTip k="policyEditor.typeDescription" />
              <textarea
                value={typeDescription}
                onChange={event => setTypeDescription(event.target.value)}
                className="mt-2 min-h-28 w-full rounded-xl border border-slate-200 p-3 text-sm"
              />
            </label>
            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setTypeDialog(false)}
                className="min-h-11 flex-1 rounded-xl px-4 py-3 text-sm font-bold"
              >
                إلغاء
              </button>
              <button
                onClick={() => createType.mutate({ name: typeName, description: typeDescription })}
                disabled={
                  createType.isPending ||
                  typeName.trim().length < 3 ||
                  typeDescription.trim().length < 8
                }
                className="min-h-11 flex-1 rounded-xl bg-brand-900 px-4 py-3 text-sm font-black text-white disabled:opacity-50"
              >
                إنشاء النوع
              </button>
            </div>
          </div>
        </div>
      )}
      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="محرر مسودة المعيار"
          className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-slate-950/40"
        >
          <div className="flex min-h-full items-start justify-center p-3 sm:p-6">
            <div className="w-full max-w-4xl rounded-[2rem] bg-surface p-4 shadow-2xl sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 text-xs font-black text-brand-700">
                    <Info className="h-4 w-4" />
                    مرشد حي لبناء المعيار
                  </p>
                  <h2 className="mt-1 text-xl font-black">
                    {draft.versionId ? "تعديل مسودة محفوظة" : "إنشاء مسودة معيار"}
                  </h2>
                </div>
                <button
                  onClick={closeEditor}
                  className="min-h-11 rounded-xl px-3 py-2 text-sm font-bold text-slate-600"
                >
                  إغلاق
                </button>
              </div>
              {hydrating ? (
                versionDetail.error ? (
                  <div
                    role="alert"
                    className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm leading-6 text-rose-950"
                  >
                    <p>تعذر تحميل المسودة: {versionDetail.error.message}</p>
                    <button
                      type="button"
                      onClick={() => void versionDetail.refetch()}
                      className="mt-2 min-h-11 w-full rounded-xl border border-rose-300 bg-white px-4 text-sm font-black"
                    >
                      أعد المحاولة
                    </button>
                  </div>
                ) : (
                  <p
                    role="status"
                    className="mt-6 flex min-h-11 items-center justify-center gap-2 text-sm text-slate-600"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    يجري تحميل المسودة…
                  </p>
                )
              ) : (
                <SavedFindings versionId={draft.versionId} refetchRef={refetchFindings}>
                  {saved => (
                    <EditorSteps
                      current={step}
                      onStepChange={setStep}
                      issues={qualityIssues}
                      findings={saved.data ?? []}
                      focusToken={focusToken}
                      bar={{
                        onBack: goBack,
                        onNext: () => void goNext(),
                        onSave: () => void saveAndClose(),
                        busy: saving,
                        saveDisabled: blockingIssues.length > 0,
                        nextDisabled: step === "program" && !draft.versionId && start !== "blank",
                        error: saveError,
                        onRetry: () =>
                          void (lastAction.current === "save" ? saveAndClose() : goNext()),
                        hint:
                          blockingIssues.length > 0
                            ? `المسودة تحتاج تصحيحًا قبل الحفظ (${blockingIssues.length}). افتح الخطوة المعلّمة بالأحمر.`
                            : null,
                      }}
                    >
                      {stepContents(saved)[step]}
                    </EditorSteps>
                  )}
                </SavedFindings>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboard() {
  return (
    <DashboardLayout>
      <Content />
    </DashboardLayout>
  );
}
