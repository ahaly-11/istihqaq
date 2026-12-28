/**
 * بطاقة «إقرارات المتقدم المقترحة» في مساحة الباحث.
 *  - الاقتراحات من casework.declarationProposals: القيمة تُقرأ في الخادم، والحساس (وبطاقة الحقل الفارغة) يصل مقنَّعًا بلا قيمة، فلا تُعرض قيمة هنا
 *    إلا ما أعاده الخادم نفسه.
 *  - «اعتمد كإقرار» يرسل المفاتيح المختارة وحدها إلى casework.adoptDeclarations (لا قيمة من العميل). الإقرار المتبنّى حقيقة «مصرح بها» لا تغيّر قراءة السياسة.
 *  - «رقِّ بمستند» لإقرار متبنّى: يفتح نموذج الحقيقة الجديدة بالمفهوم وبمصدر «مستند» ويحلّ الحقيقة الجديدة محل الإقرار (supersedesFactId).
 *  - إجراء الاعتماد الرئيسي في ActionBar ثابت أسفل الشاشة، وأهداف اللمس 44px، ولا تُعرض رموز داخلية.
 */
import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ActionBar, StopReasonList } from "@/components/workflow";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import { FACT_SOURCE_KIND_LABELS_AR } from "@shared/presentationLabels";
import { FACT_SOURCE_KINDS, type FactSourceKind } from "@shared/workflow/versioning";
import type { StopReasonCode } from "@shared/workflow/stopReasons";

export type DeclarationProposalRow = {
  fieldKey: string;
  fieldLabel: string;
  sectionAr: string | null;
  answerType: string;
  value: unknown;
  valueAr: string | null;
  masked: boolean;
};
/** حقيقة من سجل الدراسة بما يلزم لاكتشاف الإقرار المتبنّى القابل للترقية. */
export type FactLike = {
  id: number;
  fieldKey: string;
  fieldLabel: string;
  valueKind: string;
  sourceKind?: string | null;
  supersedesFactId?: number | null;
};

/** أقل طول لمبرر تغيير الحقيقة (يطابق CHANGE_RATIONALE_MIN في server/domain/caseworkValidation.ts، ويحرسه اختبار). */
export const CHANGE_RATIONALE_MIN_CLIENT = 10;
export const MASKED_VALUE_TEXT = "قيمة حساسة: لا تُعرض هنا، ويطّلع عليها الباحث في طلب المتقدم";

/** قوة المصدر: رسمي 3 ثم مستند 2 ثم إقرار 1، وبلا مصدر 0 (كما في الخادم). */
export const sourceAuthority = (kind: string | null | undefined): number => {
  const index = FACT_SOURCE_KINDS.indexOf(kind as FactSourceKind);
  return index < 0 ? 0 : FACT_SOURCE_KINDS.length - index;
};

/** هل ينزل المصدر الجديد رتبةً عن المصدر المستبدل؟ حينها يلزم سبب التغيير ومبرره. */
export const sourceDowngrades = (
  superseded: string | null | undefined,
  next: string | null | undefined
): boolean => sourceAuthority(next) < sourceAuthority(superseded);

/** الإقرارات المتبنّاة القابلة للترقية: حقائق مصدرها «إقرار» لم تحلّ محلها حقيقة أحدث. */
export function upgradableDeclarations<T extends FactLike>(facts: readonly T[]): T[] {
  const superseded = new Set(
    facts.map(fact => fact.supersedesFactId).filter((id): id is number => typeof id === "number")
  );
  return facts.filter(
    fact =>
      fact.sourceKind === "declaration" && fact.valueKind === "declared" && !superseded.has(fact.id)
  );
}

type Failure = { message: string; stops: StopReasonCode[] };
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
const rowClass =
  "flex min-h-11 w-full min-w-0 items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm leading-6";
const touch = "min-h-11 h-auto whitespace-normal";

export function DeclarationProposals({
  applicationId,
  facts,
  canAdopt,
  lockedReason,
  onAdopted,
  onUpgrade,
}: {
  applicationId: number;
  facts: readonly FactLike[];
  canAdopt: boolean;
  lockedReason?: string | null;
  onAdopted: (message: string) => void;
  onUpgrade: (fact: FactLike) => void;
}) {
  const proposals = trpc.casework.declarationProposals.useQuery(
    { applicationId },
    { retry: false }
  );
  const adopt = trpc.casework.adoptDeclarations.useMutation();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [failure, setFailure] = useState<Failure | null>(null);
  // حقيقة تُحفظ من نموذج «حقيقة جديدة» تُسقط اقتراح مفهومها في الخادم. تغيّر الحقائق بعد التحميل الأول يعيد جلب الاقتراحات،
  // فلا يبقى مقترح لم يعد قائمًا يرده الاعتماد بخطأ.
  const factsKey = facts.map(fact => fact.id).join(",");
  const loadedFactsKey = useRef(factsKey);
  useEffect(() => {
    if (loadedFactsKey.current === factsKey) return;
    loadedFactsKey.current = factsKey;
    void proposals.refetch();
  }, [factsKey]);
  const rows = (proposals.data?.proposals ?? []) as DeclarationProposalRow[];
  const available = new Set(rows.map(row => row.fieldKey));
  // يسقط من الاختيار ما لم يعد مقترحًا بعد إعادة التحميل (سُجلت له حقيقة أو تغيّر الطلب)، فلا يُرسل مفتاح خارج الاقتراحات.
  const chosen = Array.from(selected).filter(key => available.has(key));
  const upgradable = upgradableDeclarations(facts);
  // مفتاح منع التكرار مرتبط بالاختيار: تغيّر الاختيار يجدد المفتاح (وإلا ردّ الخادم idempotency_conflict بعد فشل ضاع ردّه)، وإعادة المحاولة بالاختيار نفسه تبقيه.
  const changeSelection = (next: ReadonlySet<string>) => {
    setSelected(next);
    setIdempotencyKey(newIdempotencyKey());
  };
  const toggle = (fieldKey: string) => {
    const next = new Set(selected);
    if (!next.delete(fieldKey)) next.add(fieldKey);
    changeSelection(next);
  };
  const allChosen = rows.length > 0 && chosen.length === rows.length;
  async function submit() {
    if (!canAdopt || !chosen.length || adopt.isPending) return;
    setFailure(null);
    try {
      await adopt.mutateAsync({ applicationId, fieldKeys: chosen, idempotencyKey });
      setSelected(new Set());
      setIdempotencyKey(newIdempotencyKey());
      onAdopted(
        `اعتُمد ${chosen.length === 1 ? "إقرار واحد" : `${chosen.length} إقرارات`} حقائق مصرحًا بها. لا يغيّر الاعتماد قراءة السياسة؛ وثّقها من مستند ثم اعتمدها للسياسة.`
      );
      await proposals.refetch();
    } catch (error) {
      setFailure(failureOf(error, "تعذر اعتماد الإقرارات."));
    }
  }
  return (
    <section
      aria-label="إقرارات المتقدم المقترحة"
      data-testid="declaration-proposals"
      className={`min-w-0 rounded-3xl border border-brand-200 bg-white p-3 shadow-sm sm:p-4 ${canAdopt && chosen.length ? "pb-32" : ""}`}
    >
      <h2 className="font-black text-slate-950">إقرارات المتقدم المقترحة</h2>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        ما صرّح به المتقدم في نموذج الطلب. اعتماده يحفظه حقيقةً «مصرحًا بها» في دراسة الحالة، ولا يجعله
        موثقًا ولا يغيّر قراءة السياسة. القيم الحساسة تظهر مقنَّعة.
      </p>
      {lockedReason && (
        <p
          data-testid="declarations-locked"
          className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-700"
        >
          {lockedReason}
        </p>
      )}
      {failure && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.stops.length ? (
            <StopReasonList stops={failure.stops} audience="staff" />
          ) : (
            failure.message
          )}
        </div>
      )}
      {proposals.isLoading ? (
        <p role="status" className="mt-3 text-sm text-slate-600">
          يجري تحميل إقرارات المتقدم…
        </p>
      ) : proposals.error ? (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          <p>تعذر تحميل الإقرارات: {proposals.error.message}</p>
          <Button
            type="button"
            variant="outline"
            className={`mt-2 w-full ${touch}`}
            onClick={() => void proposals.refetch()}
          >
            أعد المحاولة
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <p
          data-testid="declarations-empty"
          className="mt-3 rounded-xl bg-slate-50 p-3 text-sm leading-6 text-slate-600"
        >
          لا إقرارات مقترحة الآن: كل ما صرّح به المتقدم سُجّلت له حقيقة، أو لا يوجد في النموذج ما
          يُقترح.
        </p>
      ) : (
        <>
          {canAdopt && (
            <label className={`${rowClass} mt-3 border-dashed font-black`}>
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 shrink-0"
                checked={allChosen}
                onChange={() =>
                  changeSelection(allChosen ? new Set() : new Set(rows.map(row => row.fieldKey)))
                }
              />
              <span>
                اختر كل الإقرارات (
                <span dir="ltr" className="tabular-nums">
                  {rows.length}
                </span>
                )
              </span>
            </label>
          )}
          <ul className="mt-3 grid gap-2">
            {rows.map(row => (
              <li key={row.fieldKey} data-testid="declaration-row">
                <label
                  className={`${rowClass} ${chosen.includes(row.fieldKey) ? "border-brand-500 bg-brand-50" : ""}`}
                >
                  {canAdopt && (
                    <input
                      type="checkbox"
                      className="mt-1 h-5 w-5 shrink-0"
                      checked={chosen.includes(row.fieldKey)}
                      onChange={() => toggle(row.fieldKey)}
                      aria-label={`اختر إقرار ${row.fieldLabel}`}
                    />
                  )}
                  <span className="min-w-0">
                    <b className="block break-words text-slate-900">{row.fieldLabel}</b>
                    {row.sectionAr && (
                      <span className="block text-xs text-slate-500">{row.sectionAr}</span>
                    )}
                    {row.masked ? (
                      <span
                        data-testid="declaration-masked"
                        className="mt-1 block rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-700"
                      >
                        {MASKED_VALUE_TEXT}
                      </span>
                    ) : (
                      <span
                        data-testid="declaration-value"
                        className="mt-1 block break-words text-slate-800"
                      >
                        <bdi>{row.valueAr ?? "—"}</bdi>
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {upgradable.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3" data-testid="adopted-declarations">
          <h3 className="text-sm font-black text-slate-900">إقرارات معتمدة بانتظار التوثيق</h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            «رقِّ بمستند» يفتح نموذج الحقيقة الجديدة بمصدر {FACT_SOURCE_KIND_LABELS_AR.document} ويحلّ
            ما توثقه محل الإقرار، ويبقى الإقرار في السجل.
          </p>
          <ul className="mt-2 grid gap-2">
            {upgradable.map(fact => (
              <li
                key={fact.id}
                data-testid="adopted-declaration-row"
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
              >
                <b className="min-w-0 break-words text-slate-900">{fact.fieldLabel}</b>
                {canAdopt && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={touch}
                    onClick={() => onUpgrade(fact)}
                  >
                    رقِّ بمستند
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {canAdopt && chosen.length > 0 && (
        <ActionBar
          label={adopt.isPending ? "يجري الاعتماد…" : `اعتمد كإقرار (${chosen.length})`}
          onAction={() => void submit()}
          busy={adopt.isPending}
          hint="يُحفظ كل إقرار حقيقةً مصرحًا بها دون اعتماد للسياسة."
        />
      )}
    </section>
  );
}
