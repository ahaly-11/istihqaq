import React from "react";
import { trpc } from "@/lib/trpc";
import { HelpTip } from "@/components/HelpTip";
import ConditionsBuilder, {
  FindingsErrorAlert,
  conditionsDraftFrom,
  openDecisionCodesFrom,
  withConditionsDraft,
  type FactOption,
  type SourceOption,
  type SourceRecord,
} from "./ConditionsBuilder";
import type { PolicyFinding } from "@shared/workflow/versioning";

// ── الشروط والضوابط ومقام النقاط لنسخ v2 ──

const scaleInput =
  "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none ring-brand-600 focus:ring-2";
const recordOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const SCALE_FINDING_CODES = ["score_scale_mismatch", "score_scale_invalid"] as const;
/** المقام المعلن كما حُفظ (لا قيمة افتراضية يخترعها المحرر: 100 تأتي من قالبي وحدهما). */
export const savedScaleMax = (ruleSchema: unknown): number | undefined => {
  const value = recordOf(recordOf(ruleSchema).scoring).scaleMax;
  return typeof value === "number" ? value : undefined;
};
/** يكتب المقام في scoring فوق المحفوظ، أو يحذفه حين يُترك فارغًا (لا مقام معلن = لا فحص score_scale_mismatch). */
export function withScaleMax(
  ruleSchema: Record<string, unknown>,
  scaleMax: number | undefined
): Record<string, unknown> {
  const { scaleMax: _old, ...scoring } = recordOf(ruleSchema.scoring);
  return { ...ruleSchema, scoring: scaleMax === undefined ? scoring : { ...scoring, scaleMax } };
}

/**
 * حقل المقام الثابت للنقاط (ruleSchema.scoring.scaleMax) لنسخة v2 بنمط النقاط، ونتيجة score_scale_mismatch أو score_scale_invalid من
 * criteria.validateDraft بجواره. القيمة الظاهرة هي المحفوظة، والفارغ = لا مقام معلن.
 */
export function ScoringScaleField({
  ruleSchema,
  onChange,
  findings,
  findingsLoading,
  findingsError,
  onRetryFindings,
  saved,
}: {
  ruleSchema: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  findings?: readonly PolicyFinding[] | null;
  findingsLoading?: boolean;
  findingsError?: string | null;
  onRetryFindings?: () => void;
  saved: boolean;
}) {
  const scaleMax = savedScaleMax(ruleSchema);
  const scaleFindings = (findings ?? []).filter(item =>
    (SCALE_FINDING_CODES as readonly string[]).includes(item.code)
  );
  return (
    <section
      aria-label="مقام النقاط"
      className="min-w-0 rounded-2xl border border-brand-200 bg-brand-50/60 p-3 sm:p-4"
    >
      <label className="block text-sm font-black text-brand-950">
        الدرجة الكاملة (من كم تُحسب النقاط؟)
        <HelpTip k="policyEditor.scaleMax" />
        <input
          aria-describedby="scale-max-hint"
          className={scaleInput}
          type="number"
          min="1"
          step="1"
          inputMode="numeric"
          dir="ltr"
          placeholder="غير محددة"
          value={scaleMax ?? ""}
          onChange={event =>
            onChange(
              withScaleMax(
                ruleSchema,
                event.target.value === "" ? undefined : Number(event.target.value)
              )
            )
          }
        />
      </label>
      <p id="scale-max-hint" className="mt-1 text-xs leading-5 text-slate-700">
        مثال: 100، فيصير القبول «65 من 100». إن كتبتها وجب أن يساويها مجموع أعلى نقاط العوامل، وإلا
        لا تُنشر النسخة. اتركها فارغة إن لم تحدد درجة كاملة.
      </p>
      {findingsLoading ? (
        <p role="status" className="mt-2 text-xs text-slate-600">
          يجري فحص الدرجة الكاملة…
        </p>
      ) : !saved ? (
        <p role="status" className="mt-2 rounded-xl bg-white p-2 text-xs leading-5 text-slate-700">
          يظهر فحص الدرجة الكاملة بعد حفظ المسودة.
        </p>
      ) : findingsError ? (
        <FindingsErrorAlert className="mt-2" message={findingsError} onRetry={onRetryFindings} />
      ) : !findings ? (
        <p role="status" className="mt-2 rounded-xl bg-white p-2 text-xs leading-5 text-slate-700">
          لم تصل نتيجة فحص الدرجة الكاملة بعد.
        </p>
      ) : scaleFindings.length ? (
        <ul role="alert" data-testid="scale-findings" className="mt-2 space-y-1">
          {scaleFindings.map(item => (
            <li
              key={item.code}
              data-severity={item.severity}
              className="break-words rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs font-bold leading-5 text-rose-950"
            >
              {item.messageAr}
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="mt-2 text-xs font-bold text-brand-800">
          الدرجة الكاملة تساوي مجموع أعلى النقاط في آخر حفظ.
        </p>
      )}
    </section>
  );
}

/**
 * أقسام نسخة v2 التي في المحرر: مقام النقاط لنمط النقاط، ومنشئ الشروط لنمط الشروط والضوابط، ونتائج المدقق بجوار كلٍّ منهما.
 * versionId = null لمسودة لم تُحفظ (لا نتائج مدقق بعد). رموز السجل المفتوحة من decisionRegister.list، وما لم يُقرأ السجل يُعامل كل رمز مفتوحًا.
 */
export function PolicyRuleV2Sections({
  ruleSchema,
  onChange,
  versionId,
  sources = [],
  facts = [],
  onSourceChange,
  compact = false,
}: {
  ruleSchema: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  versionId: number | null;
  sources?: readonly SourceOption[];
  /** أسماء الحقائق من القاموس لمنشئ الشروط. */ facts?: readonly FactOption[];
  /** حفظ شرح البند المكتوب في بطاقته. */ onSourceChange?: (source: SourceRecord) => void;
  /** العرض المضغوط لمنشئ الشروط في المحرر. */ compact?: boolean;
}) {
  const findings = trpc.criteria.validateDraft.useQuery(
    { versionId: versionId ?? 0 },
    { enabled: versionId !== null }
  );
  const register = trpc.decisionRegister.list.useQuery(undefined, { retry: false });
  if (ruleSchema.schemaVersion !== 2) return null;
  const openCodes = openDecisionCodesFrom(register.data?.items);
  const savedFindings =
    versionId !== null ? ((findings.data ?? null) as PolicyFinding[] | null) : null;
  const findingsError =
    versionId !== null && findings.error ? findings.error.message || "خطأ غير معروف" : null;
  const retryFindings = () => {
    void findings.refetch();
  };
  return (
    <div className="min-w-0 space-y-4">
      {ruleSchema.assessmentPattern === "conditions_controls_committee" ? (
        <ConditionsBuilder
          value={conditionsDraftFrom(ruleSchema)}
          onChange={draft => onChange(withConditionsDraft(ruleSchema, draft))}
          openDecisionCodes={openCodes}
          sources={sources}
          facts={facts}
          onSourceChange={onSourceChange}
          findings={savedFindings}
          findingsLoading={versionId !== null && findings.isLoading}
          findingsError={findingsError}
          compact={compact}
          onRetryFindings={retryFindings}
          findingsUnavailableText={
            versionId !== null ? "لم تصل نتائج المدقق بعد." : "تظهر نتائج المدقق بعد حفظ المسودة."
          }
        />
      ) : (
        <ScoringScaleField
          ruleSchema={ruleSchema}
          onChange={onChange}
          findings={savedFindings}
          findingsLoading={versionId !== null && findings.isLoading}
          findingsError={findingsError}
          onRetryFindings={retryFindings}
          saved={versionId !== null}
        />
      )}
      {register.error && (
        <p
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"
        >
          تعذر قراءة سجل القرارات، فتُعامل القرارات كلها مفتوحة: الخيارات الصريحة المحروسة بقرار
          معطلة.
        </p>
      )}
    </div>
  );
}
