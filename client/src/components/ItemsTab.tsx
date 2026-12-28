/**
 * قسم «البنود والمطالبات» في دراسة الحالة (والقاعدتان 6 و12). قسم لا تبويب، يُركَّب
 * لنطاق الباحث (casework أو all) وحده، والكتابة عبر casework.upsertItem وremoveItem وregisterClaim وreviewClaim بمفتاح منع تكرار.
 * - بطاقة لكل بند بنوعه ومبالغه وقرار اللجنة فيه (للقراءة؛ يكتبه committee.decideItems وحده)، وحقول الدين لنوع الدين وحده، وتعويض التأمين
 *   لخسارة الحادث وحدها. والإزالة بسبب مكتوب بلا محو: المزال في قائمة منفصلة بسببه، وخارج الحزمة.
 * - المطالبات: مرجع الفاتورة (المورّد والرقم والمبلغ والتاريخ) يُبصم في الخادم ولا يُعاد عرضه، وتنبيه التكرار برقم مرجع الطلب الآخر وحده. ربط
 * وتنبيه فقط بلا خصم ولا حظر ولا أثر على مبلغ، والمراجعة بنتيجتين وملاحظة إلزامية.
 */
import React, { useState } from "react";
import { FileWarning, Loader2, PackagePlus, Receipt } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { MoneyText } from "@/components/BenefitProposalPanel";
import { riyadhToday } from "@/components/HouseholdTab";
import { trpc } from "@/lib/trpc";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import { focusFirstInvalidField, newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import {
  authoredText,
  BENEFIT_RECIPIENT_LABELS_AR,
  CLAIM_DUPLICATE_NOTICE_AR,
  CLAIM_KIND_LABELS_AR,
  CLAIM_LINK_STATUS_LABELS_AR,
  ITEM_DECISION_LABELS_AR,
  ITEM_TYPE_LABELS_AR,
} from "@shared/presentationLabels";
import {
  CLAIM_KINDS,
  CLAIM_REVIEW_OUTCOMES,
  ITEM_TYPES,
  MAX_ITEMS_PER_APPLICATION,
  type ClaimKind,
  type ClaimReviewOutcome,
  type ItemType,
} from "@shared/workflow/household";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";

type CaseworkOut = inferRouterOutputs<AppRouter>["casework"];
type Item = CaseworkOut["items"]["items"][number];
type ClaimsData = CaseworkOut["claims"];
type ClaimLink = ClaimsData["links"][number];
type Failure = { message: string; stops: StopReasonCode[] };

const touch = "min-h-11";
const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none ring-brand-600 focus:ring-2";
const primary = `${touch} flex w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`;
const secondary = `${touch} rounded-xl border border-slate-300 bg-white px-3 text-xs font-black text-slate-800 disabled:opacity-50`;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_MAX = 10_000_000; // حد مخطط money في casework.ts، لا قيمة سياسة.
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
/** أرقام عربية-هندية إلى لاتينية، والفاصلة العشرية العربية أو اللاتينية نقطة، فيقبل الحقل ما يكتبه لوح الجوال العربي. */
const latinDigits = (value: string) =>
  value
    .trim()
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, ".");
/** مبلغ اختياري: فارغ = غير مرسل، وإلا رقم غير سالب بخانتين على الأكثر، وفاصل الآلاف كما يُعرض المبلغ. */
function amountOf(text: string): { value: number | undefined; error: string | null } {
  const parsed = parseAmountInput(text);
  if (parsed.error === "ambiguous") return { value: undefined, error: AMOUNT_AMBIGUOUS_MESSAGE };
  if (parsed.error || (parsed.value !== undefined && parsed.value > MONEY_MAX))
    return { value: undefined, error: "اكتب المبلغ رقمًا غير سالب بخانتين عشريتين على الأكثر." };
  return { value: parsed.value, error: null };
}
const dateOf = (value: unknown) => {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? riyadhToday(date) : null;
};
const DateText = ({ value }: { value: string }) => (
  <bdi dir="ltr" className="tabular-nums">
    {value}
  </bdi>
);
const hasLabel = <T extends string>(
  labels: Readonly<Record<T, string>>,
  value: string | null | undefined
): value is T => typeof value === "string" && Object.hasOwn(labels, value);
const typeLabel = (value: string) =>
  hasLabel(ITEM_TYPE_LABELS_AR, value) ? ITEM_TYPE_LABELS_AR[value] : "بند";
const counterpartyLabel = (itemType: string) =>
  itemType === "debt"
    ? BENEFIT_RECIPIENT_LABELS_AR.creditor
    : BENEFIT_RECIPIENT_LABELS_AR.service_provider;

// ── البنود ──

const AMOUNT_KEYS = [
  "estimatedAmount",
  "quotedAmount",
  "provenAmount",
  "debtOriginalAmount",
  "debtBalance",
  "debtSettlementAmount",
  "insuranceCompensation",
] as const;
type AmountKey = (typeof AMOUNT_KEYS)[number];
const DEBT_AMOUNTS: readonly AmountKey[] = [
  "debtOriginalAmount",
  "debtBalance",
  "debtSettlementAmount",
];
const AMOUNT_LABELS: Record<AmountKey, string> = {
  estimatedAmount: "مبلغ التقدير",
  quotedAmount: "مبلغ عرض السعر",
  provenAmount: "المبلغ المثبت",
  debtOriginalAmount: "المبلغ الأصلي للدين",
  debtBalance: "رصيد الدين",
  debtSettlementAmount: "مبلغ التسوية الموثقة",
  insuranceCompensation: "تعويض التأمين",
};
type ItemForm = {
  itemType: ItemType;
  description: string;
  quantity: string;
  counterpartyName: string;
  debtStartDate: string;
  debtLastPaymentDate: string;
} & Record<AmountKey, string>;
const itemFormOf = (item: Item | undefined): ItemForm => ({
  itemType: item?.itemType ?? "renovation",
  description: item?.description ?? "",
  quantity: item?.quantity == null ? "" : String(item.quantity),
  counterpartyName: item?.counterpartyName ?? "",
  debtStartDate: item?.debtStartDate ?? "",
  debtLastPaymentDate: item?.debtLastPaymentDate ?? "",
  ...(Object.fromEntries(AMOUNT_KEYS.map(key => [key, item?.[key] ?? ""])) as Record<
    AmountKey,
    string
  >),
});
/** الحقول الظاهرة للنوع: الدين وحده بحقوله، وخسارة الحادث وحدها بتعويض التأمين. */
const amountKeysFor = (itemType: ItemType): AmountKey[] =>
  AMOUNT_KEYS.filter(key =>
    DEBT_AMOUNTS.includes(key)
      ? itemType === "debt"
      : key === "insuranceCompensation"
        ? itemType === "incident_loss"
        : true
  );

/** درج «أضف بندًا أو عدّله»: الحفظ كامل لأعمدة المحتوى، فما لا يظهر للنوع لا يُرسل ويُحفظ فارغًا. */
function ItemSheet({
  open,
  onOpenChange,
  applicationId,
  item,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  item: Item | undefined;
  onSaved: (edited: boolean) => void;
}) {
  const upsert = trpc.casework.upsertItem.useMutation();
  const [form, setForm] = useState<ItemForm>(() => itemFormOf(item));
  const [key, setKey] = useState(newIdempotencyKey);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const set = (patch: Partial<ItemForm>) => setForm(previous => ({ ...previous, ...patch }));
  const debt = form.itemType === "debt";
  const visibleAmounts = amountKeysFor(form.itemType);
  const amounts = Object.fromEntries(
    visibleAmounts.map(name => [name, amountOf(form[name])])
  ) as Partial<Record<AmountKey, ReturnType<typeof amountOf>>>;
  const quantityText = latinDigits(form.quantity);
  const errors: Record<string, string | null> = {
    description:
      form.description.trim().length < 3 || form.description.trim().length > 500
        ? "اكتب وصف البند (3 أحرف على الأقل)."
        : null,
    quantity:
      quantityText &&
      !(/^\d+$/.test(quantityText) && Number(quantityText) >= 1 && Number(quantityText) <= 1000)
        ? "اكتب الكمية عددًا صحيحًا من 1 إلى 1000."
        : null,
    counterpartyName:
      form.counterpartyName.trim() &&
      (form.counterpartyName.trim().length < 2 || form.counterpartyName.trim().length > 180)
        ? "اكتب الاسم في حرفين على الأقل."
        : null,
    debtStartDate:
      debt && form.debtStartDate && !CALENDAR_DATE.test(form.debtStartDate)
        ? "اختر التاريخ بالصيغة سنة-شهر-يوم."
        : null,
    debtLastPaymentDate:
      debt && form.debtLastPaymentDate && !CALENDAR_DATE.test(form.debtLastPaymentDate)
        ? "اختر التاريخ بالصيغة سنة-شهر-يوم."
        : null,
    ...Object.fromEntries(visibleAmounts.map(name => [name, amounts[name]?.error ?? null])),
  };
  const invalid = Object.values(errors).some(Boolean);
  const describedBy = (name: string, hint?: string) =>
    [hint, attempted && errors[name] ? `${id}-${name}-error` : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  const errorText = (name: string) =>
    attempted && errors[name] ? (
      <p id={`${id}-${name}-error`} className="mt-1 text-xs font-bold text-rose-800">
        {errors[name]}
      </p>
    ) : null;
  const input = (
    name: string,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement>
  ) => (
    <div className="mt-3">
      <label htmlFor={`${id}-${name}`} className="block text-xs font-bold">
        {label}
      </label>
      <input
        id={`${id}-${name}`}
        className={field}
        aria-invalid={attempted && Boolean(errors[name])}
        aria-describedby={describedBy(name)}
        {...props}
      />
      {errorText(name)}
    </div>
  );
  async function submit() {
    setAttempted(true);
    if (invalid) return focusFirstInvalidField();
    setFailure(null);
    const values = Object.fromEntries(
      visibleAmounts.flatMap(name =>
        amounts[name]?.value === undefined ? [] : [[name, amounts[name]!.value]]
      )
    );
    try {
      await upsert.mutateAsync({
        applicationId,
        ...(item ? { itemId: item.id } : {}),
        itemType: form.itemType,
        description: form.description.trim(),
        ...(quantityText ? { quantity: Number(quantityText) } : {}),
        ...values,
        ...(form.counterpartyName.trim() ? { counterpartyName: form.counterpartyName.trim() } : {}),
        ...(debt && form.debtStartDate ? { debtStartDate: form.debtStartDate } : {}),
        ...(debt && form.debtLastPaymentDate
          ? { debtLastPaymentDate: form.debtLastPaymentDate }
          : {}),
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onSaved(Boolean(item));
    } catch (error) {
      setFailure(failureOf(error, "تعذر حفظ البند."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={item ? "عدّل البند" : "أضف بندًا"}
      description="كل المبالغ اختيارية؛ اكتب ما ثبت منها. يعرض البند على اللجنة بمبالغه، وتقرر فيه بندًا بندًا ضمن السقف المجمّع."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <label className="block text-xs font-bold">
        نوع البند
        <select
          className={field}
          value={form.itemType}
          onChange={event => set({ itemType: event.target.value as ItemType })}
        >
          {ITEM_TYPES.map(type => (
            <option key={type} value={type}>
              {ITEM_TYPE_LABELS_AR[type]}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-3">
        <label htmlFor={`${id}-description`} className="block text-xs font-bold">
          وصف البند
        </label>
        <textarea
          id={`${id}-description`}
          className={`${field} min-h-20`}
          maxLength={500}
          value={form.description}
          onChange={event => set({ description: event.target.value })}
          aria-invalid={attempted && Boolean(errors.description)}
          aria-describedby={describedBy("description")}
        />
        {errorText("description")}
      </div>
      {input("quantity", "الكمية (اختياري)", {
        type: "text",
        inputMode: "numeric",
        dir: "ltr",
        value: form.quantity,
        onChange: event => set({ quantity: event.target.value }),
      })}
      <div className="grid gap-x-3 sm:grid-cols-2">
        {visibleAmounts.map(name => (
          <React.Fragment key={name}>
            {input(name, AMOUNT_LABELS[name], {
              type: "text",
              inputMode: "decimal",
              dir: "ltr",
              autoComplete: "off",
              value: form[name],
              onChange: event => set({ [name]: event.target.value } as Partial<ItemForm>),
            })}
          </React.Fragment>
        ))}
      </div>
      {input("counterpartyName", `${counterpartyLabel(form.itemType)} (اختياري)`, {
        type: "text",
        maxLength: 180,
        value: form.counterpartyName,
        onChange: event => set({ counterpartyName: event.target.value }),
      })}
      {debt && (
        <div className="grid gap-x-3 sm:grid-cols-2">
          {input("debtStartDate", "تاريخ بدء الدين", {
            type: "date",
            dir: "ltr",
            value: form.debtStartDate,
            onChange: event => set({ debtStartDate: event.target.value }),
          })}
          {input("debtLastPaymentDate", "تاريخ آخر سداد", {
            type: "date",
            dir: "ltr",
            value: form.debtLastPaymentDate,
            onChange: event => set({ debtLastPaymentDate: event.target.value }),
          })}
        </div>
      )}
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={upsert.isPending}
      >
        {upsert.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}احفظ البند
      </button>
    </ActionSheet>
  );
}

/** درج «أزل البند»: سبب مكتوب (5..500)، والإزالة مرة واحدة بلا محو. */
function RemoveItemSheet({
  open,
  onOpenChange,
  applicationId,
  item,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  item: Item;
  onSaved: () => void;
}) {
  const remove = trpc.casework.removeItem.useMutation();
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(newIdempotencyKey);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const ready = reason.trim().length >= 5 && reason.trim().length <= 500;
  async function submit() {
    if (!ready) return;
    setFailure(null);
    try {
      await remove.mutateAsync({
        applicationId,
        itemId: item.id,
        reasonAr: reason.trim(),
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onSaved();
    } catch (error) {
      setFailure(failureOf(error, "تعذرت إزالة البند."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="أزل البند"
      description="لا يُحذف البند: يبقى في قائمة البنود المزالة بسببه، ويخرج من ملف العرض على اللجنة."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <p className="text-sm font-bold">
        {typeLabel(item.itemType)}: <bdi>{authoredText(item.description, "بند مسجل")}</bdi>
      </p>
      <div className="mt-3">
        <label htmlFor={`${id}-reason`} className="block text-xs font-bold">
          سبب الإزالة (5 أحرف على الأقل)
        </label>
        <textarea
          id={`${id}-reason`}
          className={`${field} min-h-20`}
          maxLength={500}
          value={reason}
          onChange={event => setReason(event.target.value)}
          aria-describedby={`${id}-hint`}
        />
        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600">
          يظهر السبب في سجل الطلب لمن يدرسه.
        </p>
      </div>
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={!ready || remove.isPending}
      >
        {remove.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أكّد الإزالة
      </button>
    </ActionSheet>
  );
}

function ItemCard({
  item,
  canWrite,
  removed = false,
  onEdit,
  onRemove,
}: {
  item: Item;
  canWrite: boolean;
  removed?: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const debt = item.itemType === "debt";
  const rows: Array<[string, React.ReactNode]> = [];
  if (item.quantity !== null)
    rows.push([
      "الكمية",
      <span dir="ltr" className="tabular-nums">
        {item.quantity}
      </span>,
    ]);
  if (item.estimatedAmount !== null)
    rows.push(["التقدير", <MoneyText value={item.estimatedAmount} />]);
  if (item.quotedAmount !== null) rows.push(["عرض السعر", <MoneyText value={item.quotedAmount} />]);
  if (item.provenAmount !== null) rows.push(["المثبت", <MoneyText value={item.provenAmount} />]);
  if (debt && item.debtOriginalAmount !== null)
    rows.push(["المبلغ الأصلي", <MoneyText value={item.debtOriginalAmount} />]);
  if (debt && item.debtBalance !== null)
    rows.push(["رصيد الدين", <MoneyText value={item.debtBalance} />]);
  if (debt && item.debtSettlementAmount !== null)
    rows.push(["التسوية الموثقة", <MoneyText value={item.debtSettlementAmount} />]);
  if (debt && item.debtStartDate) rows.push(["بدء الدين", <DateText value={item.debtStartDate} />]);
  if (debt && item.debtLastPaymentDate)
    rows.push(["آخر سداد", <DateText value={item.debtLastPaymentDate} />]);
  if (item.itemType === "incident_loss" && item.insuranceCompensation !== null)
    rows.push(["تعويض التأمين", <MoneyText value={item.insuranceCompensation} />]);
  return (
    <li
      data-testid={`item-card-${item.id}`}
      className={`rounded-2xl border p-3 ${removed ? "border-slate-200 bg-slate-50" : "border-slate-200 bg-white"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-black text-slate-900">{typeLabel(item.itemType)}</p>
        {!removed && (
          <span
            data-testid="item-decision-badge"
            className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-black text-slate-700"
          >
            {hasLabel(ITEM_DECISION_LABELS_AR, item.decision)
              ? ITEM_DECISION_LABELS_AR[item.decision]
              : ITEM_DECISION_LABELS_AR.pending}
          </span>
        )}
      </div>
      <p className="mt-1 break-words text-sm leading-6">
        <bdi>{authoredText(item.description, "بند مسجل")}</bdi>
      </p>
      {rows.length > 0 && (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-slate-500">{label}</dt>
              <dd className="font-bold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.counterpartyName && (
        <p className="mt-2 break-words text-sm">
          {counterpartyLabel(item.itemType)}:{" "}
          <bdi className="font-bold">{item.counterpartyName}</bdi>
        </p>
      )}
      {!removed && item.decision === "approved" && (
        <p className="mt-2 text-sm font-bold text-brand-900">
          المبلغ المقرر{" "}
          <span data-testid="item-approved-amount">
            <MoneyText value={item.approvedAmount} />
          </span>
          {item.approvedQuantity !== null && (
            <>
              {" "}
              · الكمية{" "}
              <span dir="ltr" className="tabular-nums">
                {item.approvedQuantity}
              </span>
            </>
          )}
        </p>
      )}
      {!removed && item.decision !== "pending" && item.decisionReason && (
        <p className="mt-1 break-words text-xs text-slate-600">
          سبب قرار اللجنة: <bdi>{item.decisionReason}</bdi>
        </p>
      )}
      {removed && (
        <p className="mt-2 break-words text-xs text-slate-700">
          سبب الإزالة: <bdi>{authoredText(item.removedReason, "سبب مسجل")}</bdi>
          {dateOf(item.removedAt) && (
            <>
              {" "}
              · <DateText value={dateOf(item.removedAt)!} />
            </>
          )}
        </p>
      )}
      {canWrite && !removed && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" className={secondary} onClick={onEdit}>
            عدّل البند
          </button>
          <button
            type="button"
            className={`${secondary} border-rose-300 text-rose-900`}
            onClick={onRemove}
          >
            أزل البند
          </button>
        </div>
      )}
    </li>
  );
}

// ── المطالبات ──

type ClaimForm = {
  kind: ClaimKind;
  itemId: string;
  supplier: string;
  invoiceNumber: string;
  amount: string;
  invoiceDate: string;
};
const emptyClaim = (): ClaimForm => ({
  kind: "invoice",
  itemId: "",
  supplier: "",
  invoiceNumber: "",
  amount: "",
  invoiceDate: "",
});

/** درج «سجّل مرجع فاتورة»: المورّد والرقم والمبلغ والتاريخ تُبصم في الخادم، ولا تبقى في النموذج بعد التسجيل. */
function ClaimSheet({
  open,
  onOpenChange,
  applicationId,
  items,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  items: readonly Item[];
  onSaved: (result: { duplicate: boolean; links: Array<{ otherReferenceCode: string }> }) => void;
}) {
  const register = trpc.casework.registerClaim.useMutation();
  const [form, setForm] = useState<ClaimForm>(emptyClaim);
  const [key, setKey] = useState(newIdempotencyKey);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const set = (patch: Partial<ClaimForm>) => setForm(previous => ({ ...previous, ...patch }));
  const amount = amountOf(form.amount);
  const errors: Record<string, string | null> = {
    supplier:
      form.supplier.trim().length < 2 || form.supplier.trim().length > 180
        ? "اكتب اسم المورّد (حرفان على الأقل)."
        : null,
    invoiceNumber:
      !form.invoiceNumber.trim() || form.invoiceNumber.trim().length > 64
        ? "اكتب رقم الفاتورة."
        : null,
    amount:
      amount.error ??
      (amount.value === undefined || amount.value <= 0 ? "اكتب مبلغ الفاتورة أكبر من صفر." : null),
    invoiceDate: CALENDAR_DATE.test(form.invoiceDate) ? null : "اختر تاريخ الفاتورة.",
  };
  const invalid = Object.values(errors).some(Boolean);
  const errorText = (name: string) =>
    attempted && errors[name] ? (
      <p id={`${id}-${name}-error`} className="mt-1 text-xs font-bold text-rose-800">
        {errors[name]}
      </p>
    ) : null;
  const input = (
    name: keyof ClaimForm,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement>
  ) => (
    <div className="mt-3">
      <label htmlFor={`${id}-${name}`} className="block text-xs font-bold">
        {label}
      </label>
      <input
        id={`${id}-${name}`}
        className={field}
        value={form[name]}
        onChange={event => set({ [name]: event.target.value } as Partial<ClaimForm>)}
        aria-invalid={attempted && Boolean(errors[name])}
        aria-describedby={attempted && errors[name] ? `${id}-${name}-error` : undefined}
        {...props}
      />
      {errorText(name)}
    </div>
  );
  async function submit() {
    setAttempted(true);
    if (invalid || amount.value === undefined) return focusFirstInvalidField();
    setFailure(null);
    try {
      const result = await register.mutateAsync({
        applicationId,
        ...(form.itemId ? { itemId: Number(form.itemId) } : {}),
        kind: form.kind,
        supplier: form.supplier.trim(),
        invoiceNumber: form.invoiceNumber.trim(),
        amount: amount.value,
        invoiceDate: form.invoiceDate,
        idempotencyKey: key,
      });
      setForm(emptyClaim());
      setAttempted(false);
      setKey(newIdempotencyKey());
      onSaved(result);
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل المرجع."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="سجّل مرجع فاتورة"
      description="يُطابَق المرجع مع طلبات أخرى للتنبيه فقط، بلا خصم ولا حظر. لا يُعرض المورّد ولا الرقم بعد التسجيل."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <label className="block text-xs font-bold">
        نوع المستند
        <select
          className={field}
          value={form.kind}
          onChange={event => set({ kind: event.target.value as ClaimKind })}
        >
          {CLAIM_KINDS.map(kind => (
            <option key={kind} value={kind}>
              {CLAIM_KIND_LABELS_AR[kind]}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-3 block text-xs font-bold">
        البند المرتبط (اختياري)
        <select
          className={field}
          value={form.itemId}
          onChange={event => set({ itemId: event.target.value })}
        >
          <option value="">بلا بند محدد</option>
          {items.map(item => (
            <option key={item.id} value={item.id}>
              {typeLabel(item.itemType)}: {authoredText(item.description, "بند مسجل")}
            </option>
          ))}
        </select>
      </label>
      {input("supplier", "اسم المورّد", { type: "text", maxLength: 180, autoComplete: "off" })}
      {input("invoiceNumber", "رقم الفاتورة", {
        type: "text",
        maxLength: 64,
        dir: "ltr",
        autoComplete: "off",
      })}
      {input("amount", "مبلغ الفاتورة", {
        type: "text",
        inputMode: "decimal",
        dir: "ltr",
        autoComplete: "off",
      })}
      {input("invoiceDate", "تاريخ الفاتورة", { type: "date", dir: "ltr" })}
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={register.isPending}
      >
        {register.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}سجّل المرجع
      </button>
    </ActionSheet>
  );
}

/** درج «راجع المطابقة»: نتيجتان وملاحظة إلزامية (10..2000)، مرة واحدة من «تحتاج مراجعة». ربط وتنبيه فقط. */
function ReviewClaimSheet({
  open,
  onOpenChange,
  applicationId,
  link,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  link: ClaimLink;
  onSaved: () => void;
}) {
  const review = trpc.casework.reviewClaim.useMutation();
  const [status, setStatus] = useState<ClaimReviewOutcome | null>(null);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(newIdempotencyKey);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const ready = status !== null && note.trim().length >= 10 && note.trim().length <= 2000;
  async function submit() {
    if (!ready || status === null) return;
    setFailure(null);
    try {
      await review.mutateAsync({
        applicationId,
        claimLinkId: link.id,
        status,
        note: note.trim(),
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onSaved();
    } catch (error) {
      setFailure(failureOf(error, "تعذر تسجيل المراجعة."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="مراجعة مطابقة فاتورة"
      description="ربط وتنبيه فقط، بلا خصم ولا حظر. لا تغيّر المراجعة مبلغًا ولا حالة في أي من الطلبين."
      stops={failure?.stops}
      audience="staff"
    >
      {failure && !failure.stops.length && (
        <p
          role="alert"
          className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          {failure.message}
        </p>
      )}
      <p className="text-sm">
        الطلب الآخر:{" "}
        <bdi dir="ltr" className="font-bold whitespace-nowrap">
          {link.otherReferenceCode}
        </bdi>
      </p>
      <fieldset className="mt-3">
        <legend className="text-xs font-black text-slate-700">نتيجة المراجعة</legend>
        <div role="radiogroup" aria-label="نتيجة المراجعة" className="mt-2 grid gap-2">
          {CLAIM_REVIEW_OUTCOMES.map(outcome => (
            <label
              key={outcome}
              className={`${touch} flex items-center gap-3 rounded-xl border px-3 text-sm font-bold ${status === outcome ? "border-brand-500 bg-brand-50" : "border-slate-200 bg-white"}`}
            >
              <input
                type="radio"
                name={`${id}-outcome`}
                className="h-5 w-5 shrink-0"
                checked={status === outcome}
                onChange={() => setStatus(outcome)}
              />
              {CLAIM_LINK_STATUS_LABELS_AR[outcome]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-3">
        <label htmlFor={`${id}-note`} className="block text-xs font-bold">
          ملاحظة المراجعة (10 أحرف على الأقل)
        </label>
        <textarea
          id={`${id}-note`}
          className={`${field} min-h-20`}
          maxLength={2000}
          value={note}
          onChange={event => setNote(event.target.value)}
        />
      </div>
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={!ready || review.isPending}
      >
        {review.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}سجّل المراجعة
      </button>
    </ActionSheet>
  );
}

type Sheet =
  | { kind: "item"; item?: Item }
  | { kind: "remove"; item: Item }
  | { kind: "claim" }
  | { kind: "review"; link: ClaimLink }
  | null;
type Notice = { text: string; duplicateCodes: string[] } | null;

/** lockedReason: سبب منع الكتابة (قرار نهائي) يُعرض تحت العنوان، والأزرار مخفية بـ canWrite = false. */
export function ItemsTab({
  applicationId,
  canWrite,
  lockedReason,
  onChanged,
}: {
  applicationId: number;
  canWrite: boolean;
  lockedReason?: string | null;
  onChanged?: () => void;
}) {
  const items = trpc.casework.items.useQuery({ applicationId }, { retry: false });
  const claims = trpc.casework.claims.useQuery({ applicationId }, { retry: false });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const close = (open: boolean) => {
    if (!open) setSheet(null);
  };
  const done = async (next: Notice, refreshItems: boolean) => {
    setSheet(null);
    setNotice(next);
    await Promise.all([refreshItems ? items.refetch() : null, claims.refetch()]);
    if (refreshItems) onChanged?.();
  };
  const list = items.data?.items ?? [];
  const removed = items.data?.removed ?? [];
  const approved = list.filter(
    item => item.decision === "approved" && item.approvedAmount !== null
  );
  const approvedTotal =
    approved.reduce((sum, item) => sum + Math.round(Number(item.approvedAmount) * 100), 0) / 100;
  const links = claims.data?.links ?? [];
  const fingerprints = claims.data?.fingerprints ?? [];
  const itemById = new Map(list.concat(removed).map(item => [item.id, item]));
  return (
    <section
      data-testid="items-section"
      aria-labelledby="items-heading"
      className="min-w-0 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="items-heading" className="flex items-center gap-2 font-black text-slate-900">
          <Receipt className="h-5 w-5 text-brand-700" aria-hidden />
          البنود والمطالبات
        </h2>
        {canWrite && items.data && (
          <button
            type="button"
            className={`${secondary} flex items-center gap-1`}
            onClick={() => setSheet({ kind: "item" })}
            disabled={list.length >= MAX_ITEMS_PER_APPLICATION}
          >
            <PackagePlus className="h-4 w-4" aria-hidden />
            أضف بندًا
          </button>
        )}
      </div>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        لا سقف مستقل لكل بند؛ السقف مجمّع للأسرة في البرنامج. وقرار كل بند للجنة في جولة القرار،
        ويظهر هنا للقراءة.
      </p>
      {lockedReason && (
        <p
          role="note"
          data-testid="items-locked"
          className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
        >
          {lockedReason}
        </p>
      )}
      {notice && (
        <div
          role="status"
          data-testid="items-notice"
          className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs font-bold leading-6 text-sky-950"
        >
          <p>{notice.text}</p>
        </div>
      )}
      {notice?.duplicateCodes.length ? (
        <p
          data-testid="claim-duplicate-notice"
          role="note"
          className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
        >
          {CLAIM_DUPLICATE_NOTICE_AR} الطلب الآخر:{" "}
          {notice.duplicateCodes.map((code, index) => (
            <React.Fragment key={code}>
              {index > 0 && "، "}
              <bdi dir="ltr">{code}</bdi>
            </React.Fragment>
          ))}
        </p>
      ) : null}
      {items.isLoading ? (
        <p role="status" data-testid="items-loading" className="mt-3 text-sm text-slate-600">
          يجري تحميل البنود…
        </p>
      ) : items.error ? (
        <p
          role="alert"
          data-testid="items-error"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          تعذر تحميل البنود: {items.error.message}
        </p>
      ) : (
        items.data && (
          <div className="mt-3 space-y-3">
            {list.length === 0 ? (
              <p
                data-testid="items-empty"
                className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600"
              >
                لا بنود مسجلة لهذا الطلب بعد.
              </p>
            ) : (
              <ul aria-label="بنود الطلب" className="grid gap-2 md:grid-cols-2">
                {list.map(item => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    canWrite={canWrite}
                    onEdit={() => setSheet({ kind: "item", item })}
                    onRemove={() => setSheet({ kind: "remove", item })}
                  />
                ))}
              </ul>
            )}
            {approved.length > 0 && (
              <p
                data-testid="items-approved-total"
                className="rounded-xl bg-brand-50 p-3 text-sm font-bold text-brand-950"
              >
                مجموع المبالغ المعتمدة للبنود <MoneyText value={approvedTotal} />
              </p>
            )}
            {removed.length > 0 && (
              <details
                data-testid="items-removed"
                className="rounded-xl border border-slate-200 p-2"
              >
                <summary
                  className={`${touch} flex cursor-pointer items-center px-1 text-sm font-black text-slate-700`}
                >
                  البنود المزالة (
                  <span dir="ltr" className="tabular-nums">
                    {removed.length}
                  </span>
                  )
                </summary>
                <ul className="mt-2 grid gap-2 md:grid-cols-2">
                  {removed.map(item => (
                    <ItemCard key={item.id} item={item} canWrite={false} removed />
                  ))}
                </ul>
              </details>
            )}
          </div>
        )
      )}
      <div className="mt-4 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
            <FileWarning className="h-4 w-4 text-amber-700" aria-hidden />
            مراجع الفواتير والمطابقات
          </h3>
          {canWrite && items.data && (
            <button type="button" className={secondary} onClick={() => setSheet({ kind: "claim" })}>
              سجّل مرجع فاتورة
            </button>
          )}
        </div>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          المطابقة مع طلب آخر ربط وتنبيه فقط، بلا خصم ولا حظر ولا أثر على مبلغ.
        </p>
        {claims.isLoading ? (
          <p role="status" className="mt-2 text-sm text-slate-600">
            يجري تحميل المراجع…
          </p>
        ) : claims.error ? (
          <p
            role="alert"
            className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
          >
            تعذر تحميل المراجع: {claims.error.message}
          </p>
        ) : (
          <>
            {links.length > 0 && (
              <ul aria-label="مطابقات مع طلبات أخرى" className="mt-2 grid gap-2 md:grid-cols-2">
                {links.map(link => (
                  <li
                    key={link.id}
                    data-testid={`claim-link-${link.id}`}
                    className={`rounded-2xl border p-3 ${link.status === "flagged" ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}
                  >
                    <p className="text-sm font-black">
                      {hasLabel(CLAIM_LINK_STATUS_LABELS_AR, link.status)
                        ? CLAIM_LINK_STATUS_LABELS_AR[link.status]
                        : CLAIM_LINK_STATUS_LABELS_AR.flagged}
                    </p>
                    <p className="mt-1 text-xs">
                      الطلب الآخر:{" "}
                      <bdi dir="ltr" className="font-bold whitespace-nowrap">
                        {link.otherReferenceCode}
                      </bdi>
                    </p>
                    {link.note && (
                      <p className="mt-1 break-words text-xs text-slate-700">
                        ملاحظة المراجعة: <bdi>{link.note}</bdi>
                        {dateOf(link.reviewedAt) && (
                          <>
                            {" "}
                            · <DateText value={dateOf(link.reviewedAt)!} />
                          </>
                        )}
                      </p>
                    )}
                    {canWrite && link.status === "flagged" && (
                      <button
                        type="button"
                        className={`mt-2 w-full ${secondary}`}
                        onClick={() => setSheet({ kind: "review", link })}
                      >
                        راجع المطابقة
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {fingerprints.length > 0 ? (
              <ul aria-label="المراجع المسجلة" className="mt-2 space-y-1 text-xs text-slate-700">
                {fingerprints.map(print => {
                  const linked = print.itemId === null ? undefined : itemById.get(print.itemId);
                  const date = dateOf(print.createdAt);
                  return (
                    <li key={print.id} className="rounded-lg bg-slate-50 p-2">
                      {hasLabel(CLAIM_KIND_LABELS_AR, print.kind)
                        ? CLAIM_KIND_LABELS_AR[print.kind]
                        : CLAIM_KIND_LABELS_AR.invoice}{" "}
                      مسجلة{linked && <> لبند {typeLabel(linked.itemType)}</>}
                      {date && (
                        <>
                          {" "}
                          · <DateText value={date} />
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              links.length === 0 && (
                <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                  لا مراجع فواتير مسجلة.
                </p>
              )
            )}
          </>
        )}
      </div>
      {canWrite && sheet?.kind === "item" && (
        <ItemSheet
          key={sheet.item?.id ?? "new"}
          open
          onOpenChange={close}
          applicationId={applicationId}
          item={sheet.item}
          onSaved={edited =>
            void done({ text: edited ? "عُدّل البند." : "أُضيف البند.", duplicateCodes: [] }, true)
          }
        />
      )}
      {canWrite && sheet?.kind === "remove" && (
        <RemoveItemSheet
          key={sheet.item.id}
          open
          onOpenChange={close}
          applicationId={applicationId}
          item={sheet.item}
          onSaved={() =>
            void done({ text: "أُزيل البند وبقي في قائمة المزالة بسببه.", duplicateCodes: [] }, true)
          }
        />
      )}
      {canWrite && sheet?.kind === "claim" && (
        <ClaimSheet
          open
          onOpenChange={close}
          applicationId={applicationId}
          items={list}
          onSaved={result =>
            void done(
              result.duplicate
                ? {
                    text: "سُجّل المرجع.",
                    duplicateCodes: result.links.map(link => link.otherReferenceCode),
                  }
                : { text: "سُجّل المرجع بلا تطابق مع طلب آخر.", duplicateCodes: [] },
              false
            )
          }
        />
      )}
      {canWrite && sheet?.kind === "review" && (
        <ReviewClaimSheet
          key={sheet.link.id}
          open
          onOpenChange={close}
          applicationId={applicationId}
          link={sheet.link}
          onSaved={() =>
            void done(
              {
                text: "سُجّلت مراجعة المطابقة. ربط وتنبيه فقط، بلا خصم ولا حظر.",
                duplicateCodes: [],
              },
              false
            )
          }
        />
      )}
    </section>
  );
}
