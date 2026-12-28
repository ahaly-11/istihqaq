import React, { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { AMOUNT_AMBIGUOUS_MESSAGE, parseAmountInput } from "@/lib/amountInput";
import { newIdempotencyKey } from "@/lib/support";
import { MoneyText } from "@/components/BenefitProposalPanel";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import { DELEGATION_SCOPE_LABELS_AR } from "@shared/presentationLabels";
import {
  formatRiyadhDateTime,
  fromRiyadhLocalInput,
  riyadhLocalInputValue,
} from "@shared/workflow/applicantStatus";
import { type DelegationScope, ENABLED_DELEGATION_SCOPES } from "@shared/workflow/deliberation";
import { ActionBar, ActionBarSpacer, ActionSheet } from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { AccessGate, PageShell } from "./UsersManagement";

type ApiError = { message: string; data?: { code?: string } | null } | null;
type Query<I, O> = {
  useQuery: (
    input: I,
    options?: { enabled?: boolean }
  ) => { data?: O; isLoading: boolean; error: ApiError; refetch: () => unknown };
};
type Mutation<I> = {
  useMutation: (options?: {
    onSuccess?: () => unknown;
    onError?: (error: NonNullable<ApiError>) => unknown;
  }) => { mutate: (input: I) => void; isPending: boolean; error: ApiError };
};
/** صف التفويض كما يعيده governance.delegations.list؛ الأسماء اختيارية لأن العقد لم يثبتها، فيُعرض رقم الحساب عند غيابها. */
export type DelegationRow = {
  id: number;
  delegateUserId: number;
  delegateName?: string | null;
  scope: DelegationScope;
  supportTypeId: number | null;
  supportTypeName?: string | null;
  maxAmount: string | number | null;
  effectiveFrom: Date | string;
  effectiveTo: Date | string | null;
  documentReference: string;
  grantedByUserId: number;
  grantedByName?: string | null;
  grantedAt?: Date | string;
  revokedAt: Date | string | null;
  revokedByUserId: number | null;
  active?: boolean;
};
type GrantInput = {
  delegateUserId: number;
  scope: "exception_approval";
  supportTypeId?: number;
  maxAmount?: number;
  effectiveFrom: Date;
  effectiveTo?: Date;
  documentReference: string;
  idempotencyKey: string;
};
/**
 * governance.delegations.*. النوع من العقد، ويُسنَد إليه الموجّه المستنتج بلا تحويل قسري، فأي اختلاف في المدخل أو المخرج يكسر tsc.
 * scope حرفي «exception_approval» وحده في هذا الإصدار؛ نطاقا تجاوز السقف والمسار العاجل محجوزان ولا يظهران خيارًا.
 */
type DelegationsApi = {
  list: Query<{ includeRevoked?: boolean }, DelegationRow[]>;
  candidates: Query<undefined, Array<{ userId: number; name: string | null }>>;
  grant: Mutation<GrantInput>;
  revoke: Mutation<{ delegationId: number; reason: string; idempotencyKey: string }>;
};
const delegationsApi = (): DelegationsApi => trpc.governance.delegations;

const GRANT_SCOPE = ENABLED_DELEGATION_SCOPES[0];
const VISIBLE_STEP = 5;
const REVOKE_REASON_MIN = 5;
const REVOKE_REASON_MAX = 500;
/** قيمة datetime-local بتوقيت الرياض كما تُعرض المواعيد، لا بتوقيت الجهاز (الحقل لا يقبل المنطقة الزمنية). */
const localInputValue = riyadhLocalInputValue;
const fromLocalInput = fromRiyadhLocalInput;
const isActive = (row: DelegationRow, now: number) =>
  row.active ??
  (!row.revokedAt &&
    new Date(row.effectiveFrom).getTime() <= now &&
    (!row.effectiveTo || new Date(row.effectiveTo).getTime() > now));

function When({
  value,
  open = "مفتوحة",
}: {
  value: Date | string | null | undefined;
  open?: string;
}) {
  if (!value) return <span>{open}</span>;
  const { dateAr, timeAr } = formatRiyadhDateTime(new Date(value));
  return (
    <bdi className="tabular-nums">
      {dateAr} {timeAr}
    </bdi>
  );
}

/**
 * سجل التفويضات (/admin/delegations، والقاعدة 11). التفويضات السارية، والملغاة والمنتهية عند طلبها، والمنح بنطاق
 * «اعتماد الاستثناء» وحده ومرجع قرار إلزامي، والإلغاء بسبب. المنح والإلغاء لمن يحمل governance.approve، والقراءة لمن يحمل governance.read.
 * القاعدة 11 (لا تفويض للنفس، ولا دائري، والمفوَّض صاحب اعتماد) يفرضها الخادم، ورسالته تُعرض كما هي.
 */
export default function Delegations() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasAnyPermission(user, ["governance.approve", "governance.read"]);
  const canManage = hasPermission(user, "governance.approve");
  const api = delegationsApi();
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const list = api.list.useQuery(includeRevoked ? { includeRevoked: true } : {}, {
    enabled: allowed,
  });
  const candidates = api.candidates.useQuery(undefined, { enabled: canManage });
  const supportTypes = trpc.supportTypes.list.useQuery(undefined, { enabled: canManage });
  const [grantKey, setGrantKey] = useState(() => newIdempotencyKey());
  const [revokeKey, setRevokeKey] = useState(() => newIdempotencyKey());
  const [delegateId, setDelegateId] = useState("");
  const [supportTypeId, setSupportTypeId] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  // «من الآن» يُحسب لحظة الضغط على «امنح»، لا عند فتح الصفحة (الخادم يرفض «يسري من» يسبق الآن بأكثر من 5 دقائق)، و«من موعد لاحق» يُفحص عند العرض والضغط.
  const [fromMode, setFromMode] = useState<"now" | "later">("now");
  const [fromAt, setFromAt] = useState("");
  const [, setGrantChecked] = useState(0);
  const [effectiveTo, setEffectiveTo] = useState("");
  const [documentReference, setDocumentReference] = useState("");
  // «يسري من» المرسل مجمَّد مع مفتاح منع التكرار: الخادم يدخله في inputHash، فإعادة المحاولة بالمفتاح نفسه يجب أن ترسله نفسه ليعيد النتيجة
  // لا CONFLICT. يُفك التجميد ويُدوَّر المفتاح عند النجاح، أو تعديل أي حقل، أو رفض قاطع BAD_REQUEST (يُرمى داخل المعاملة بعد فحص الإعادة، فيثبت أن المفتاح لم يُكتب).
  const [sentFrom, setSentFrom] = useState<Date | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [visible, setVisible] = useState(VISIBLE_STEP);
  const [revoking, setRevoking] = useState<number | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const freshRequest = () => {
    setSentFrom(null);
    setGrantKey(newIdempotencyKey());
  };
  const grant = api.grant.useMutation({
    onSuccess: () => {
      freshRequest();
      setDelegateId("");
      setSupportTypeId("");
      setMaxAmount("");
      setEffectiveTo("");
      setDocumentReference("");
      setFromMode("now");
      setFromAt("");
      setSheetOpen(false);
      return list.refetch();
    },
    onError: error => {
      if (error.data?.code === "BAD_REQUEST") freshRequest();
    },
  });
  /** تعديل حقل بعد إرسال = مدخل مختلف، فطلب جديد بمفتاح جديد (لا CONFLICT من الخادم). */
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      if (sentFrom) freshRequest();
      set(value);
    };
  const revoke = api.revoke.useMutation({
    onSuccess: () => {
      setRevokeKey(newIdempotencyKey());
      setRevoking(null);
      setRevokeReason("");
      return list.refetch();
    },
  });
  const now = Date.now();
  const rows = list.data ?? [];
  const typeName = useMemo(
    () => new Map((supportTypes.data ?? []).map(item => [item.id, item.name])),
    [supportTypes.data]
  );
  // القاعدة 11 (أ): لا تفويض للنفس إلا تسجيل تفويض المجلس الصادر لصاحب الاعتماد نفسه (delegation_self_record)
  // خيار مسمى، بحد وأجل إلزاميين، ولا يقبله الخادم إلا إن لم يوجد صاحب اعتماد آخر نشط يسجّله، ويُسجَّل ويُشعَر به. والدائري يفحصه الخادم.
  const SELF_LABEL = "أنا: تسجيل تفويض المجلس الصادر لي";
  const options = [
    ...(candidates.data ?? []).filter(item => item.userId !== user?.id),
    ...(user ? [{ userId: user.id, name: SELF_LABEL }] : []),
  ];
  const selfRecord = Boolean(user) && delegateId === String(user?.id);
  const laterFrom = fromLocalInput(fromAt);
  const fromPast =
    !sentFrom && fromMode === "later" && Boolean(laterFrom) && laterFrom!.getTime() < now;
  const from = sentFrom ?? (fromMode === "now" ? new Date(now) : laterFrom);
  const to = fromLocalInput(effectiveTo);
  // فاصل الآلاف كما يُعرض المبلغ، والفاصلة الملتبسة برسالتها.
  const parsedAmount = parseAmountInput(maxAmount);
  const amount = parsedAmount.value;
  const amountIssue =
    parsedAmount.error === "ambiguous"
      ? AMOUNT_AMBIGUOUS_MESSAGE
      : parsedAmount.error
        ? "أدخل حدًا رقميًا غير سالب، أو اتركه فارغًا لتفويض بلا حد مبلغ."
        : null;
  const windowIssue =
    from && to && to.getTime() <= from.getTime() ? "نهاية التفويض بعد بدايته." : null;
  const reference = documentReference.trim();
  const selfIssue =
    selfRecord && (amount === undefined || !to)
      ? "تسجيل تفويض المجلس الصادر لك يشترط حدًا أعلى للمبلغ وتاريخ انتهاء من وثيقة المجلس نفسها."
      : null;
  const canGrant = Boolean(
    delegateId &&
    from &&
    !fromPast &&
    reference.length >= 1 &&
    reference.length <= 255 &&
    !amountIssue &&
    !windowIssue &&
    !selfIssue &&
    !grant.isPending
  );
  const submitGrant = () => {
    // إعادة المحاولة بالمفتاح نفسه ترسل القيمة المجمدة كما هي؛ والخادم يعيد النتيجة إن كُتبت، أو يحكم عليها إن لم تُكتب.
    const effectiveFrom = sentFrom ?? (fromMode === "now" ? new Date() : fromLocalInput(fromAt));
    if (
      !effectiveFrom ||
      (!sentFrom && fromMode === "later" && effectiveFrom.getTime() < Date.now()) ||
      (to && to.getTime() <= effectiveFrom.getTime())
    ) {
      setGrantChecked(count => count + 1);
      return;
    }
    setSentFrom(effectiveFrom);
    grant.mutate({
      delegateUserId: Number(delegateId),
      scope: GRANT_SCOPE,
      ...(supportTypeId ? { supportTypeId: Number(supportTypeId) } : {}),
      ...(amount !== undefined ? { maxAmount: amount } : {}),
      effectiveFrom,
      ...(to ? { effectiveTo: to } : {}),
      documentReference: reference,
      idempotencyKey: grantKey,
    });
  };
  const startRevoke = (id: number) => {
    if (revoking !== id) {
      setRevokeKey(newIdempotencyKey());
      setRevokeReason("");
    }
    setRevoking(id);
  };
  const revokeOk =
    revokeReason.trim().length >= REVOKE_REASON_MIN &&
    revokeReason.trim().length <= REVOKE_REASON_MAX;
  const field =
    "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal";

  return (
    <PageShell
      title="التفويضات"
      subtitle="تفويض اعتماد الاستثناء لصاحب اعتماد آخر، بمرجع قرار موثق ومدة سريان."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="هذه الصفحة لأصحاب الاعتماد"
        forbiddenDetail="لا يحمل حسابك صلاحية اعتمادات الحوكمة أو قراءتها."
        home={homePathFor(user)}
      >
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700">
            <details className="mt-1">
              <summary className="flex min-h-11 cursor-pointer items-center font-black text-brand-900">
                قواعد التفويض
              </summary>
              <p className="pb-1">
                يجب أن يكون ساريًا للفاعل نفسه، وبالنطاق، وللبرنامج أو لكل البرامج، وبحد يغطي المبلغ
                في ملف العرض. لا تفويض للنفس إلا تسجيل تفويض المجلس الصادر لك بحد وأجل حين لا يوجد
                صاحب اعتماد آخر، ولا لمن منحك تفويضًا ساريًا بالنطاق نفسه، والمفوَّض صاحب اعتماد. لا
                يتجاوز أي تفويض سقف المنفعة.
              </p>
            </details>
            {!canManage && (
              <p role="status" className="mt-2 rounded-xl bg-slate-50 p-2 font-bold">
                عرض للاطلاع فقط: دورك يقرأ سجل التفويضات ولا يمنحها ولا يلغيها.
              </p>
            )}
          </section>

          <section aria-labelledby="delegations-title" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="delegations-title" className="font-black text-slate-950">
                سجل التفويضات
              </h2>
              <label className="flex min-h-11 items-center gap-2 text-sm font-bold text-slate-700">
                <input
                  type="checkbox"
                  aria-label="اعرض الملغاة والمنتهية"
                  checked={includeRevoked}
                  onChange={event => setIncludeRevoked(event.target.checked)}
                  className="h-5 w-5"
                />
                اعرض الملغاة والمنتهية
              </label>
            </div>
            {list.isLoading ? (
              <LoadingState label="جارٍ تحميل التفويضات" />
            ) : list.error ? (
              <ErrorState
                message={list.error.message}
                onRetry={() => {
                  void list.refetch();
                }}
              />
            ) : rows.length ? (
              <>
                {rows.slice(0, visible).map(row => {
                  const name = row.delegateName ?? `حساب رقم ${row.delegateUserId}`;
                  const active = isActive(row, now);
                  return (
                    <article
                      key={row.id}
                      aria-label={`تفويض ${name}`}
                      className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="min-w-0 break-words font-black text-slate-950">{name}</h3>
                        <span
                          className={`rounded-full px-3 py-1 text-xs font-black ${row.revokedAt ? "bg-rose-100 text-rose-900" : active ? "bg-brand-100 text-brand-900" : "bg-slate-100 text-slate-700"}`}
                        >
                          {row.revokedAt ? "ملغى" : active ? "سارٍ" : "غير سارٍ"}
                        </span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5 text-xs">
                        <div className="min-w-0">
                          <dt className="text-slate-500">البرنامج</dt>
                          <dd className="font-bold">
                            {row.supportTypeId === null
                              ? "كل البرامج"
                              : (row.supportTypeName ??
                                typeName.get(row.supportTypeId) ??
                                `برنامج رقم ${row.supportTypeId}`)}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-slate-500">الحد الأعلى</dt>
                          <dd className="font-bold">
                            {row.maxAmount === null ? (
                              "بلا حد مبلغ"
                            ) : (
                              <MoneyText value={row.maxAmount} />
                            )}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-slate-500">يسري من</dt>
                          <dd className="font-bold">
                            <When value={row.effectiveFrom} />
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-slate-500">حتى</dt>
                          <dd className="font-bold">
                            <When value={row.effectiveTo} />
                          </dd>
                        </div>
                        <div className="col-span-2 min-w-0">
                          <dt className="text-slate-500">مرجع القرار</dt>
                          <dd className="break-words font-bold">{row.documentReference}</dd>
                        </div>
                        {row.revokedAt && (
                          <div className="col-span-2 min-w-0">
                            <dt className="text-slate-500">أُلغي في</dt>
                            <dd className="font-bold">
                              <When value={row.revokedAt} />
                            </dd>
                          </div>
                        )}
                      </dl>
                      <details className="mt-1 text-xs">
                        <summary className="flex min-h-11 cursor-pointer items-center font-black text-brand-900">
                          النطاق والمانح
                        </summary>
                        <dl className="grid grid-cols-2 gap-2 pb-1">
                          <div className="min-w-0">
                            <dt className="text-slate-500">النطاق</dt>
                            <dd className="font-bold">
                              {DELEGATION_SCOPE_LABELS_AR[row.scope] ?? "نطاق مسجل"}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500">المانح</dt>
                            <dd className="font-bold">
                              {row.grantedByName ?? `حساب رقم ${row.grantedByUserId}`}
                            </dd>
                          </div>
                        </dl>
                      </details>
                      {canManage && !row.revokedAt && revoking !== row.id && (
                        <button
                          type="button"
                          onClick={() => startRevoke(row.id)}
                          aria-label={`إلغاء تفويض ${name}`}
                          className="mt-2 min-h-11 w-full rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-black text-rose-900"
                        >
                          إلغاء التفويض
                        </button>
                      )}
                      {canManage && revoking === row.id && (
                        <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
                          <p className="text-xs leading-5 text-rose-950">
                            الإلغاء نهائي ويُكتب مرة واحدة، ويُشعَر بقية أصحاب الاعتماد. القرارات التي
                            سُجّلت بالتفويض قبل إلغائه تبقى كما هي.
                          </p>
                          <label className="mt-2 block text-xs font-bold text-rose-950">
                            سبب الإلغاء
                            <textarea
                              aria-label="سبب الإلغاء"
                              value={revokeReason}
                              onChange={event => setRevokeReason(event.target.value)}
                              maxLength={REVOKE_REASON_MAX}
                              className="mt-1 min-h-20 w-full rounded-xl border border-rose-200 bg-white p-3 text-sm font-normal"
                            />
                          </label>
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                revoke.mutate({
                                  delegationId: row.id,
                                  reason: revokeReason.trim(),
                                  idempotencyKey: revokeKey,
                                })
                              }
                              disabled={!revokeOk || revoke.isPending}
                              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-rose-800 px-3 text-sm font-black text-white disabled:opacity-50"
                            >
                              {revoke.isPending && <Loader2 className="h-4 w-4 animate-spin" />}أكّد
                              الإلغاء
                            </button>
                            <button
                              type="button"
                              onClick={() => setRevoking(null)}
                              className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700"
                            >
                              تراجع
                            </button>
                          </div>
                          {revoke.error && (
                            <p
                              role="alert"
                              className="mt-2 text-xs font-bold leading-5 text-rose-900"
                            >
                              {revoke.error.message}
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
                {rows.length > visible && (
                  <button
                    type="button"
                    onClick={() => setVisible(count => count + VISIBLE_STEP)}
                    className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-black text-brand-900"
                  >
                    اعرض المزيد ({rows.length - visible})
                  </button>
                )}
              </>
            ) : (
              <EmptyState
                message={
                  includeRevoked
                    ? "لا تفويضات مسجلة."
                    : "لا تفويضات سارية. اعتماد الاستثناء في القرار يتطلب تفويضًا ساريًا لصاحبه."
                }
              />
            )}
          </section>
          {canManage && (
            <>
              <ActionSheet
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                title="منح تفويض"
                description={`النطاق: ${DELEGATION_SCOPE_LABELS_AR[GRANT_SCOPE]}.`}
              >
                <div className="space-y-3 pb-2">
                  <label className="block text-xs font-bold text-slate-900">
                    المفوَّض
                    <select
                      aria-label="المفوَّض"
                      value={delegateId}
                      onChange={event => edit(setDelegateId)(event.target.value)}
                      className={field}
                    >
                      <option value="">اختر صاحب اعتماد آخر</option>
                      {options.map(item => (
                        <option key={item.userId} value={item.userId}>
                          {item.name ?? `حساب رقم ${item.userId}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid gap-3 min-[360px]:grid-cols-2">
                    <label className="block min-w-0 text-xs font-bold text-slate-900">
                      البرنامج
                      <select
                        aria-label="البرنامج"
                        value={supportTypeId}
                        onChange={event => edit(setSupportTypeId)(event.target.value)}
                        className={field}
                      >
                        <option value="">كل البرامج</option>
                        {(supportTypes.data ?? []).map(item => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block min-w-0 text-xs font-bold text-slate-900">
                      الحد الأعلى للمبلغ (اختياري)
                      <input
                        aria-label="الحد الأعلى للمبلغ (اختياري)"
                        value={maxAmount}
                        onChange={event => edit(setMaxAmount)(event.target.value)}
                        inputMode="decimal"
                        dir="ltr"
                        className={field}
                        placeholder="بلا حد"
                      />
                    </label>
                  </div>
                  {amountIssue && (
                    <p role="alert" className="text-xs text-rose-800">
                      {amountIssue}
                    </p>
                  )}
                  <fieldset>
                    <legend className="text-xs font-bold text-slate-900">بدء السريان</legend>
                    <div className="mt-1 grid grid-cols-2 gap-2">
                      {(
                        [
                          ["now", "من الآن عند المنح"],
                          ["later", "من موعد لاحق"],
                        ] as const
                      ).map(([mode, text]) => (
                        <label
                          key={mode}
                          className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border bg-white px-3 text-sm font-bold ${fromMode === mode ? "border-brand-700" : "border-slate-200"}`}
                        >
                          <input
                            type="radio"
                            name="delegationFromMode"
                            value={mode}
                            checked={fromMode === mode}
                            onChange={() => {
                              edit(setFromMode)(mode);
                              if (mode === "later" && !fromAt)
                                setFromAt(localInputValue(new Date(Date.now() + 60 * 60_000)));
                            }}
                            className="h-4 w-4 shrink-0"
                          />
                          {text}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {fromPast && (
                    <p
                      role="alert"
                      data-testid="delegation-grant-past"
                      className="text-xs font-bold text-rose-800"
                    >
                      بدء السريان لا يسبق الآن: اختر موعدًا لاحقًا أو «من الآن عند المنح».
                    </p>
                  )}
                  <div className="grid gap-3 min-[360px]:grid-cols-2">
                    {fromMode === "later" && (
                      <label className="block min-w-0 text-xs font-bold text-slate-900">
                        يسري من
                        <input
                          type="datetime-local"
                          aria-label="يسري من"
                          value={fromAt}
                          min={localInputValue(new Date())}
                          onChange={event => edit(setFromAt)(event.target.value)}
                          dir="ltr"
                          className={field}
                        />
                      </label>
                    )}
                    <label className="block min-w-0 text-xs font-bold text-slate-900">
                      حتى (اختياري)
                      <input
                        type="datetime-local"
                        aria-label="حتى (اختياري)"
                        value={effectiveTo}
                        onChange={event => edit(setEffectiveTo)(event.target.value)}
                        dir="ltr"
                        className={field}
                      />
                    </label>
                  </div>
                  {windowIssue && (
                    <p role="alert" className="text-xs text-rose-800">
                      {windowIssue}
                    </p>
                  )}
                  {selfIssue && (
                    <p
                      role="alert"
                      data-testid="delegation-self-limits"
                      className="text-xs font-bold text-rose-800"
                    >
                      {selfIssue}
                    </p>
                  )}
                  <label className="block text-xs font-bold text-slate-900">
                    مرجع قرار التفويض
                    <input
                      aria-label="مرجع قرار التفويض"
                      value={documentReference}
                      onChange={event => edit(setDocumentReference)(event.target.value)}
                      maxLength={255}
                      className={field}
                      placeholder="رقم القرار وتاريخه، إلزامي"
                    />
                  </label>
                  {grant.error && (
                    <p
                      role="alert"
                      data-testid="delegation-grant-error"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
                    >
                      {grant.error.message}
                    </p>
                  )}
                  {grant.error && sentFrom && (
                    <p
                      role="status"
                      data-testid="delegation-grant-retry"
                      className="rounded-xl bg-slate-50 p-2 text-xs leading-5 text-slate-800"
                    >
                      إعادة المحاولة ترسل الطلب نفسه بوقت السريان نفسه (<When value={sentFrom} />
                      )، فإن كان قد سُجّل أُعيدت نتيجته ولا يتكرر المنح. تعديل أي حقل يبدأ طلبًا جديدًا.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={submitGrant}
                    disabled={!canGrant}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
                  >
                    {grant.isPending && <Loader2 className="h-4 w-4 animate-spin" />}امنح التفويض
                  </button>
                </div>
              </ActionSheet>
              <ActionBarSpacer />
              <ActionBar label="منح تفويض" onAction={() => setSheetOpen(true)} />
            </>
          )}
        </div>
      </AccessGate>
    </PageShell>
  );
}
