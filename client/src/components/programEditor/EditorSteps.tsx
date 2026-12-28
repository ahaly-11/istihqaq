/**
 * هيكل معالج محرر البرنامج: ست خطوات (البرنامج والقالب، الأسئلة، القرار، المبلغ والجداول، المستندات والمراحل، المراجعة) وشريط سفلي ثابت
 * فيه السابق والتالي والحفظ. التالي يحفظ المسودة ثم ينتقل؛ وإن فشل الحفظ بقي المسؤول في خطوته بمدخلاته وظهرت رسالة الفشل مع «أعد المحاولة».
 * ملاحظات المدقق تُجمَّع بحسب وسم خطوتها ويُركَّز على أول حقل غير صالح عند الانتقال إليها. المكوّن متحكَّم به بلا خادم.
 */
import React, { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import type { PolicyFinding } from "@shared/workflow/versioning";
import { POLICY_FINDING_SEVERITY_LABELS_AR } from "@shared/presentationLabels";
import { revealInvalid } from "@/components/workflow";
import {
  EDITOR_STEPS,
  groupFindingsByStep,
  stepIndexOf,
  stepLabelOf,
  type DraftIssue,
  type EditorStepKey,
} from "@/lib/programEditor";

export type EditorBar = {
  onBack: () => void;
  onNext: () => void;
  onSave: () => void;
  /** أثناء حفظ جارٍ: يُعطَّل كل شيء ويظهر مؤشر التحميل. */
  busy: boolean;
  /** ما يمنع «حفظ المسودة» الصريح (أخطاء بنيوية محلية)؛ التالي لا يُمنع إلا بما يخص الخطوة الحالية. */
  saveDisabled: boolean;
  nextDisabled?: boolean;
  /** فشل آخر حفظ: يبقى المسؤول في خطوته بمدخلاته. */
  error: string | null;
  onRetry: () => void;
  /** سطر تلميح فوق الأزرار (مثل: عدد ما يمنع الحفظ). */
  hint?: string | null;
};

/** شارة ملاحظات الخطوة للشريط: عدد ما يمنع الحفظ أولًا، وإلا عدد التنبيهات. */
function badgeFor(
  step: EditorStepKey,
  issues: readonly DraftIssue[],
  findings: readonly PolicyFinding[]
): { count: number; blocking: boolean } {
  const local = issues.filter(issue => issue.step === step);
  const server = groupFindingsByStep(findings).find(group => group.step === step)?.findings ?? [];
  const blocking =
    local.some(issue => issue.blocking) || server.some(finding => finding.severity === "error");
  return { count: local.length + server.length, blocking };
}

const TONE: Record<string, string> = {
  error: "border-rose-200 bg-rose-50 text-rose-950",
  decision_required: "border-amber-200 bg-amber-50 text-amber-950",
  warning: "border-sky-200 bg-sky-50 text-sky-950",
};

/** ملاحظات الخطوة الحالية: ما يمنع الحفظ (أحمر)، وما يمنع النشر وحده (كهرماني)، وملاحظات المدقق المحفوظة لهذه الخطوة. */
function StepNotes({
  step,
  issues,
  findings,
}: {
  step: EditorStepKey;
  issues: readonly DraftIssue[];
  findings: readonly PolicyFinding[];
}) {
  const local = issues.filter(issue => issue.step === step);
  const server = groupFindingsByStep(findings).find(group => group.step === step)?.findings ?? [];
  if (!local.length && !server.length) return null;
  const blocking = local.filter(issue => issue.blocking);
  const incomplete = local.filter(issue => !issue.blocking);
  const serverErrors = server.filter(finding => finding.severity === "error").length;
  // ما يمنع الحفظ ظاهر دائمًا؛ وما يمنع النشر وحده وملاحظات المدقق مطوية بسطر عدّ، فلا تدفع الخطوة نفسها خارج الشاشة.
  return (
    <div data-testid="step-notes" className="space-y-2">
      {blocking.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-950"
        >
          <p className="font-black">يمنع الحفظ حتى يُصحَّح:</p>
          <ul className="mt-1 list-disc space-y-1 pr-5 leading-5">
            {blocking.map(issue => (
              <li key={issue.message}>{issue.message}</li>
            ))}
          </ul>
        </div>
      )}
      {(incomplete.length > 0 || server.length > 0) && (
        <details
          data-testid="step-notes-more"
          className={`rounded-xl border px-3 text-xs ${serverErrors ? "border-rose-200 bg-rose-50 text-rose-950" : "border-amber-200 bg-amber-50 text-amber-950"}`}
        >
          <summary className="flex min-h-11 cursor-pointer items-center font-black">
            {[
              incomplete.length ? `يلزم قبل النشر (${incomplete.length})` : null,
              server.length
                ? `ملاحظات المدقق (${server.length}${serverErrors ? `، منها ${serverErrors} تمنع النشر` : ""})`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </summary>
          <div className="space-y-2 pb-3">
            {incomplete.length > 0 && (
              <div role="note">
                <p className="font-black">يلزم استكماله قبل النشر (لا يمنع الحفظ):</p>
                <ul className="mt-1 list-disc space-y-1 pr-5 leading-5">
                  {incomplete.map(issue => (
                    <li key={issue.message}>{issue.message}</li>
                  ))}
                </ul>
              </div>
            )}
            {server.length > 0 && (
              <ul aria-label="ملاحظات المدقق لهذه الخطوة" className="space-y-1">
                {server.map((finding, index) => (
                  <li
                    key={`${finding.code}-${index}`}
                    data-severity={finding.severity}
                    className={`rounded-lg border p-2 text-xs leading-5 ${TONE[finding.severity]}`}
                  >
                    <b>{POLICY_FINDING_SEVERITY_LABELS_AR[finding.severity]}:</b>{" "}
                    {finding.messageAr}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

/** ملخص المراجعة: كل خطوة وما فيها من ملاحظات، وزر يفتحها ويركّز على أول حقل غير صالح. */
export function StepSummary({
  issues,
  findings,
  onJump,
}: {
  issues: readonly DraftIssue[];
  findings: readonly PolicyFinding[];
  onJump: (step: EditorStepKey) => void;
}) {
  return (
    <section
      data-testid="step-summary"
      aria-label="ملاحظات كل خطوة"
      className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3"
    >
      <h3 className="text-sm font-black">ما تحتاجه كل خطوة</h3>
      <ul className="space-y-2">
        {EDITOR_STEPS.filter(step => step.key !== "review").map(step => {
          const badge = badgeFor(step.key, issues, findings);
          return (
            <li
              key={step.key}
              className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-1"
            >
              <span className="text-sm font-bold">{step.label}</span>
              {badge.count === 0 ? (
                <span className="text-xs font-bold text-brand-800">لا ملاحظات</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onJump(step.key)}
                  className={`min-h-11 rounded-lg px-3 text-xs font-black ${badge.blocking ? "text-rose-800" : "text-amber-900"}`}
                >
                  افتح {step.label} ({badge.count})
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function EditorSteps({
  current,
  onStepChange,
  issues,
  findings,
  focusToken,
  bar,
  children,
}: {
  current: EditorStepKey;
  onStepChange: (step: EditorStepKey) => void;
  issues: readonly DraftIssue[];
  findings: readonly PolicyFinding[];
  /** يزداد لطلب التركيز على أول حقل غير صالح في الخطوة الحالية. */
  focusToken: number;
  bar: EditorBar;
  children: React.ReactNode;
}) {
  const index = stepIndexOf(current);
  const last = index === EDITOR_STEPS.length - 1;
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const lastStep = useRef(current);
  const lastToken = useRef(focusToken);
  useEffect(() => {
    const moved = lastStep.current !== current;
    const asked = lastToken.current !== focusToken;
    lastStep.current = current;
    lastToken.current = focusToken;
    if (!moved && !asked) return;
    const invalid = body.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (invalid) revealInvalid(invalid);
    else if (moved) heading.current?.focus({ preventScroll: true });
  }, [current, focusToken]);

  return (
    <div data-testid="program-editor" className="mt-4">
      <nav aria-label="خطوات المحرر">
        <ol className="grid grid-cols-6 gap-1">
          {EDITOR_STEPS.map((step, position) => {
            const badge = badgeFor(step.key, issues, findings);
            const active = step.key === current;
            return (
              <li key={step.key}>
                <button
                  type="button"
                  onClick={() => onStepChange(step.key)}
                  aria-current={active ? "step" : undefined}
                  aria-label={`الخطوة ${position + 1}: ${step.label}${badge.count ? `، ${badge.count} ملاحظة` : ""}`}
                  className={`relative min-h-11 w-full rounded-xl border text-sm font-black ${active ? "border-brand-700 bg-brand-900 text-white" : badge.blocking ? "border-rose-300 bg-rose-50 text-rose-900" : badge.count ? "border-amber-300 bg-amber-50 text-amber-950" : position < index ? "border-brand-200 bg-brand-50 text-brand-900" : "border-slate-200 bg-white text-slate-700"}`}
                >
                  <span dir="ltr" className="tabular-nums">
                    {position + 1}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      <h3
        ref={heading}
        tabIndex={-1}
        data-testid="step-heading"
        className="mt-3 text-base font-black outline-none"
      >
        الخطوة{" "}
        <span dir="ltr" className="tabular-nums">
          {index + 1}
        </span>{" "}
        من{" "}
        <span dir="ltr" className="tabular-nums">
          {EDITOR_STEPS.length}
        </span>
        : {stepLabelOf(current)}
      </h3>
      <div ref={body} data-testid="editor-step" data-step={current} className="mt-3 space-y-4">
        <StepNotes step={current} issues={issues} findings={findings} />
        {children}
      </div>
      <div
        data-testid="draft-editor-footer"
        className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-slate-200 bg-surface/95 px-4 pt-3 backdrop-blur sm:-mx-6 sm:px-6"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        {bar.error && (
          <div
            role="alert"
            className="mb-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
          >
            <p>لم يُحفظ التعديل ولا يزال في هذه الخطوة كما كتبته: {bar.error}</p>
            <button
              type="button"
              onClick={bar.onRetry}
              disabled={bar.busy}
              className="mt-2 min-h-11 w-full rounded-lg border border-rose-300 bg-white px-3 text-sm font-black text-rose-900 disabled:opacity-50"
            >
              أعد المحاولة
            </button>
          </div>
        )}
        {bar.hint && !bar.error && (
          <p className="mb-2 text-xs font-black leading-5 text-rose-800">{bar.hint}</p>
        )}
        <div
          className={`grid gap-2 ${last ? "grid-cols-[1fr_2fr]" : "grid-cols-[1fr_1.4fr_1.2fr]"}`}
        >
          <button
            type="button"
            onClick={bar.onBack}
            disabled={index === 0 || bar.busy}
            className="min-h-11 rounded-xl border border-slate-200 bg-white px-2 text-sm font-bold disabled:opacity-40"
          >
            السابق
          </button>
          {!last && (
            <button
              type="button"
              onClick={bar.onNext}
              disabled={bar.busy || bar.nextDisabled}
              className="flex min-h-11 items-center justify-center rounded-xl bg-brand-900 px-2 text-sm font-black text-white disabled:opacity-50"
            >
              {bar.busy ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-label="يجري الحفظ" />
              ) : (
                "التالي"
              )}
            </button>
          )}
          <button
            type="button"
            onClick={bar.onSave}
            disabled={bar.busy || bar.saveDisabled}
            className={`flex min-h-11 items-center justify-center rounded-xl px-2 text-sm font-black disabled:opacity-50 ${last ? "bg-brand-900 text-white" : "border border-brand-300 bg-white text-brand-900"}`}
          >
            {bar.busy && last ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-label="يجري الحفظ" />
            ) : (
              "حفظ المسودة"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
