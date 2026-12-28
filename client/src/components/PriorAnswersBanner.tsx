import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { History } from "lucide-react";
import { valueToFormString, type FieldDefinition } from "@/lib/policyChoices";
import type { PriorChip } from "@/components/PolicyQuestion";

/**
 * الإجابات السابقة المقترحة للتعبئة: يعبّئ الحقول الفارغة من applications.priorAnswers (يقرؤها الخادم من طلبات مقدَّمة سابقًا وببطاقة تصرّح بالتعبئة،
 * ويقصرها على نطاق صاحب الطلب أو على ما أدخله المدخل لهذا المستفيد)، ويضع شارة «من طلبك بتاريخ …» على كل حقل معبأ، ولا يُرسل الطلب حتى يؤكد المتقدم
 * «راجعت الإجابات المعبأة». يُرسل مع الطلب ادعاء {fieldId, sourceApplicationId} لكل حقل معبأ بقي فيه جواب؛ والخادم يتحقق من كل ادعاء ويسجّل مصدر الإجابة
 * (مؤكدة أو معدّلة)، ولا يثق بالعميل. التعبئة اقتراح لا إلزام: فشل الاستعلام لا يمنع التقديم.
 */

export type PriorAnswerRow = {
  fieldId: string;
  value: unknown;
  answeredAt: Date | string;
  programName?: string;
  sourceApplicationId: number;
};
export type PrefillClaim = { fieldId: string; sourceApplicationId: number };
type Entry = { sourceApplicationId: number; answeredAt: Date | string; filled: string };

export function usePriorPrefill({
  answers,
  scopeKey,
  fields,
  form,
  setForm,
  enabled,
  adoptOnly = false,
}: {
  answers: readonly PriorAnswerRow[] | undefined | null;
  /** يتغيّر بتغيّر نوع الدعم أو المستفيد، فتُسحب التعبئة غير المعدَّلة وتُعاد من المصدر الجديد. */
  scopeKey: string;
  fields: readonly FieldDefinition[];
  form: Record<string, string>;
  setForm: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  enabled: boolean;
  /** استئناف مسودة: لا يُعبَّأ شيء؛ كل حقل في المسودة يساوي جوابًا سابقًا يُسجَّل مصدره من جديد (الشارة والتأكيد والادعاء). */
  adoptOnly?: boolean;
}) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [confirmed, setConfirmed] = useState(false);
  const formRef = useRef(form);
  formRef.current = form;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const applied = useRef<string>("");
  const known = useMemo(() => new Set(fields.map(field => field.id)), [fields]);
  const signature = useMemo(
    () =>
      JSON.stringify([
        scopeKey,
        enabled,
        adoptOnly,
        (answers ?? []).map(row => [
          row.fieldId,
          row.sourceApplicationId,
          valueToFormString(row.value),
        ]),
      ]),
    [answers, scopeKey, enabled, adoptOnly]
  );

  useEffect(() => {
    if (applied.current === signature) return;
    // لا تُعلَّم المحاولة منتهية قبل وصول الحقول والإجابات، فتُعاد حين تكتمل.
    if (enabled && known.size === 0) return;
    applied.current = signature;
    const current = formRef.current;
    const old = entriesRef.current;
    const withdraw = Object.entries(old)
      .filter(([fieldId, entry]) => current[fieldId] === entry.filled)
      .map(([fieldId]) => fieldId);
    const next: Record<string, Entry> = {};
    const fill: Record<string, string> = {};
    if (enabled) {
      for (const row of answers ?? []) {
        if (!known.has(row.fieldId) || next[row.fieldId]) continue;
        const text = valueToFormString(row.value);
        if (text.trim() === "") continue;
        const existing = current[row.fieldId];
        if (adoptOnly) {
          if (existing === text)
            next[row.fieldId] = {
              sourceApplicationId: row.sourceApplicationId,
              answeredAt: row.answeredAt,
              filled: text,
            };
          continue;
        }
        if (existing !== undefined && existing.trim() !== "" && !withdraw.includes(row.fieldId))
          continue;
        fill[row.fieldId] = text;
        next[row.fieldId] = {
          sourceApplicationId: row.sourceApplicationId,
          answeredAt: row.answeredAt,
          filled: text,
        };
      }
    }
    setEntries(next);
    setConfirmed(false);
    if (!adoptOnly && (withdraw.length || Object.keys(fill).length)) {
      setForm(previous => {
        const merged = { ...previous };
        for (const fieldId of withdraw)
          if (merged[fieldId] === old[fieldId]?.filled) delete merged[fieldId];
        for (const [fieldId, text] of Object.entries(fill))
          if ((merged[fieldId] ?? "").trim() === "") merged[fieldId] = text;
        return merged;
      });
    }
  }, [signature, answers, enabled, adoptOnly, known, setForm]);

  const chipFor = useCallback(
    (fieldId: string): PriorChip | undefined => {
      const entry = entries[fieldId];
      if (!entry) return undefined;
      return { answeredAt: entry.answeredAt, changed: (form[fieldId] ?? "") !== entry.filled };
    },
    [entries, form]
  );

  /** الحقول المعبأة التي ما زال فيها جواب وهي ظاهرة الآن. */
  const activeIds = useCallback(
    (visibleIds: ReadonlySet<string>) =>
      Object.keys(entries).filter(
        fieldId => visibleIds.has(fieldId) && (form[fieldId] ?? "").trim() !== ""
      ),
    [entries, form]
  );

  /** الادعاءات المرسلة: الحقل المعبأ الذي بقي في بيانات الطلب (الخادم يرفض ادعاءً لحقل غائب منها). */
  const claimsFor = useCallback(
    (data: Record<string, unknown>): PrefillClaim[] =>
      Object.entries(entries)
        .filter(([fieldId]) => Object.prototype.hasOwnProperty.call(data, fieldId))
        .map(([fieldId, entry]) => ({ fieldId, sourceApplicationId: entry.sourceApplicationId })),
    [entries]
  );

  return {
    chipFor,
    activeIds,
    claimsFor,
    confirmed,
    setConfirmed,
    count: Object.keys(entries).length,
  };
}

/** نص الحالة: لافتة المعلومة (من أين جاءت الإجابات) وخانة التأكيد التي تبوّب الإرسال. */
export function PriorAnswersBanner({
  count,
  confirmed,
  onConfirmedChange,
  proxy = false,
  showInfo = true,
  showConfirm = true,
}: {
  count: number;
  confirmed: boolean;
  onConfirmedChange: (value: boolean) => void;
  proxy?: boolean;
  showInfo?: boolean;
  showConfirm?: boolean;
}) {
  if (count <= 0) return null;
  return (
    <section
      data-testid="prior-answers-banner"
      aria-label="إجابات معبأة من طلب سابق"
      className="rounded-2xl border border-brand-200 bg-brand-50 p-4 text-brand-950"
    >
      {showInfo && (
        <div className="flex items-start gap-3">
          <History className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="font-black">
              عبّأنا <span className="tabular-nums">{count}</span> {count === 1 ? "إجابة" : "إجابات"}{" "}
              من {proxy ? "طلب سابق أدخلته لهذا المستفيد" : "طلبك السابق"}
            </p>
            <p className="mt-1 text-sm leading-6">
              تظهر تحت كل حقل معبأ شارة بتاريخ الطلب. عدّل ما تغيّر قبل الإرسال.
            </p>
          </div>
        </div>
      )}
      {showConfirm && (
        <label
          htmlFor="prior-confirm"
          className={`${showInfo ? "mt-3 " : ""}flex min-h-11 cursor-pointer items-center gap-3 text-sm font-black`}
        >
          <input
            id="prior-confirm"
            type="checkbox"
            checked={confirmed}
            onChange={event => onConfirmedChange(event.target.checked)}
            className="h-5 w-5 shrink-0 accent-brand-700"
          />
          راجعت الإجابات المعبأة
        </label>
      )}
    </section>
  );
}
