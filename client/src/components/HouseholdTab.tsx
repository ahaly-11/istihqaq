/**
 * قسم «الأسرة» في دراسة الحالة. قسم لا تبويب، يُركَّب لنطاق
 * الباحث (casework أو all) وحده، والكتابة عبر casework.linkHousehold وupsertHouseholdMember وendHouseholdMember بمفتاح منع تكرار.
 * - الأعداد الثلاثة من الأفراد الساريين اليوم، وبطاقة لكل فرد: العلاقة، وشارتا «معال» و«ولد»، والحالة الصحية للباحث وحده، و«مسجل برقم هوية» بلا الرقم.
 * - رقم الهوية يُكتب مرة في الدرج (رقمي بلا إكمال تلقائي) ويُرسل للبصمة، ولا يُعاد عرضه ولا يبقى في النموذج بعد الحفظ.
 * - طلب آخر للأسرة نفسها: العبارة ورقم مرجعه وحده في bdi. واختلاف معالي الحقائق عن الأسرة: ملاحظة غير حاجبة.
 * الخادم هو الحكم في كل فحص (حارس الدراسة، والرأس الواحد، والبصمة المكررة)، ورسالته تظهر في الدرج.
 */
import React, { useState } from "react";
import { HeartPulse, Loader2, UserPlus, UsersRound } from "lucide-react";
import { ActionSheet } from "@/components/workflow";
import { trpc } from "@/lib/trpc";
import { focusFirstInvalidField, newIdempotencyKey, workflowStopsFromError } from "@/lib/support";
import {
  AMOUNT_NOTE_LABELS_AR,
  HEALTH_CONDITION_LABELS_AR,
  HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR,
  HOUSEHOLD_RELATION_LABELS_AR,
} from "@shared/presentationLabels";
import {
  HEALTH_CONDITION_TO_TEMPLATE,
  HEALTH_CONDITIONS,
  HOUSEHOLD_RELATIONS,
  type HealthCondition,
  type HouseholdRelation,
} from "@shared/workflow/household";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";

type HouseholdData = inferRouterOutputs<AppRouter>["casework"]["household"];
type Member = HouseholdData["members"][number];
type Failure = { message: string; stops: StopReasonCode[] };

const touch = "min-h-11";
const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none ring-brand-600 focus:ring-2";
const primary = `${touch} flex w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`;
const secondary = `${touch} rounded-xl border border-slate-300 bg-white px-3 text-xs font-black text-slate-800 disabled:opacity-50`;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const failureOf = (error: unknown, fallback: string): Failure => ({
  message: error instanceof Error && error.message ? error.message : fallback,
  stops: workflowStopsFromError(error),
});
/** يوم الرياض بصيغة سنة-شهر-يوم، افتراضًا لبداية العضوية ونهايتها. */
export const riyadhToday = (now: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
/** رقم الهوية بالقاعدة التي يطبّعها الخادم (normalizeNationalId): أرقام عربية-هندية أو فارسية إلى لاتينية، وحذف المسافات والشرطات، وعشرة أرقام تبدأ بـ 1 أو 2. */
export function normalizedNationalId(raw: string): string | null {
  const digits = raw
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\s-]/g, "");
  return /^[12]\d{9}$/.test(digits) ? digits : null;
}
/** أشد صحة في الأسرة (قيمة حقل القالب) بتسمية حالة الفرد نفسها من presentationLabels. */
const healthTopLabel = (value: HouseholdData["healthTop"]) => {
  const condition = (Object.keys(HEALTH_CONDITION_TO_TEMPLATE) as HealthCondition[]).find(
    key => HEALTH_CONDITION_TO_TEMPLATE[key] === value
  );
  return condition ? HEALTH_CONDITION_LABELS_AR[condition] : null;
};
const Num = ({ value }: { value: number }) => (
  <span dir="ltr" className="tabular-nums">
    {value.toLocaleString("en-US")}
  </span>
);
const DateText = ({ value }: { value: string }) => (
  <bdi dir="ltr" className="tabular-nums">
    {value}
  </bdi>
);
/** «يوجد طلب آخر للأسرة نفسها» ورقم مرجعه وحده. */
function OtherApplications({ codes, testId }: { codes: readonly string[]; testId: string }) {
  if (!codes.length) return null;
  return (
    <p
      data-testid={testId}
      role="note"
      className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
    >
      {HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR}:{" "}
      {codes.map((code, index) => (
        <React.Fragment key={code}>
          {index > 0 && "، "}
          <bdi dir="ltr" className="whitespace-nowrap">
            {code}
          </bdi>
        </React.Fragment>
      ))}
    </p>
  );
}

type MemberForm = {
  relation: HouseholdRelation;
  isDependent: boolean;
  isChild: boolean;
  birthDate: string;
  healthCondition: HealthCondition;
  nationalId: string;
  effectiveFrom: string;
};
const formOf = (member: Member | undefined): MemberForm =>
  member
    ? {
        relation: member.relation,
        isDependent: member.isDependent,
        isChild: member.isChild,
        birthDate: member.birthDate ?? "",
        healthCondition: member.healthCondition,
        nationalId: "",
        effectiveFrom: member.effectiveFrom,
      }
    : {
        relation: "child",
        isDependent: false,
        isChild: false,
        birthDate: "",
        healthCondition: "unknown",
        nationalId: "",
        effectiveFrom: riyadhToday(),
      };

/** درج «أضف فردًا أو عدّله». المفتاح يُنشأ عند الفتح ويبقى لإعادة المحاولة، ورقم الهوية لا يُملأ من المحفوظ أبدًا. */
function MemberSheet({
  open,
  onOpenChange,
  applicationId,
  member,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  member: Member | undefined;
  onSaved: (
    result: { matchedOtherHousehold: boolean; otherApplications: Array<{ referenceCode: string }> },
    edited: boolean
  ) => void;
}) {
  const upsert = trpc.casework.upsertHouseholdMember.useMutation();
  const [form, setForm] = useState<MemberForm>(() => formOf(member));
  const [key, setKey] = useState(newIdempotencyKey);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const nidText = form.nationalId.trim();
  const nationalId = nidText ? normalizedNationalId(nidText) : null;
  const errors = {
    nationalId: nidText && !nationalId ? "رقم الهوية عشرة أرقام تبدأ بالرقم 1 أو 2." : null,
    effectiveFrom: CALENDAR_DATE.test(form.effectiveFrom) ? null : "اختر تاريخ بداية العضوية.",
    birthDate:
      form.birthDate && !CALENDAR_DATE.test(form.birthDate)
        ? "اكتب تاريخ الميلاد بالصيغة سنة-شهر-يوم."
        : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const set = (patch: Partial<MemberForm>) => setForm(previous => ({ ...previous, ...patch }));
  const describe = (name: keyof typeof errors, hint?: string) =>
    [hint, attempted && errors[name] ? `${id}-${name}-error` : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  const errorText = (name: keyof typeof errors) =>
    attempted && errors[name] ? (
      <p id={`${id}-${name}-error`} className="mt-1 text-xs font-bold text-rose-800">
        {errors[name]}
      </p>
    ) : null;
  async function submit() {
    setAttempted(true);
    if (invalid) return focusFirstInvalidField();
    setFailure(null);
    try {
      const result = await upsert.mutateAsync({
        applicationId,
        ...(member ? { memberId: member.id } : {}),
        relation: form.relation,
        isDependent: form.isDependent,
        isChild: form.isChild,
        ...(form.birthDate ? { birthDate: form.birthDate } : {}),
        healthCondition: form.healthCondition,
        ...(nationalId ? { nationalId } : {}),
        effectiveFrom: form.effectiveFrom,
        idempotencyKey: key,
      });
      // الرقم لا يبقى في النموذج بعد الحفظ، ولا يُعرض في أي مكان.
      setForm(formOf(undefined));
      setAttempted(false);
      setKey(newIdempotencyKey());
      onSaved(result, Boolean(member));
    } catch (error) {
      setFailure(failureOf(error, "تعذر حفظ الفرد."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="أضف فردًا أو عدّله"
      description="الأعداد الثلاثة تُحسب من الأفراد الساريين. الحالة الصحية تظهر للباحث وحده، واللجنة ترى الأعداد فقط."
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
        صلة الفرد بالأسرة
        <select
          className={field}
          value={form.relation}
          onChange={event => set({ relation: event.target.value as HouseholdRelation })}
        >
          {HOUSEHOLD_RELATIONS.map(relation => (
            <option key={relation} value={relation}>
              {HOUSEHOLD_RELATION_LABELS_AR[relation]}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label
          className={`${touch} flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold`}
        >
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0"
            checked={form.isDependent}
            onChange={event => set({ isDependent: event.target.checked })}
          />
          معال
        </label>
        <label
          className={`${touch} flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold`}
        >
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0"
            checked={form.isChild}
            onChange={event => set({ isChild: event.target.checked })}
          />
          ولد
        </label>
      </div>
      <label className="mt-3 block text-xs font-bold">
        الحالة الصحية
        <select
          className={field}
          value={form.healthCondition}
          onChange={event => set({ healthCondition: event.target.value as HealthCondition })}
        >
          {HEALTH_CONDITIONS.map(condition => (
            <option key={condition} value={condition}>
              {HEALTH_CONDITION_LABELS_AR[condition]}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-3">
        <label htmlFor={`${id}-birthDate`} className="block text-xs font-bold">
          تاريخ الميلاد (اختياري)
        </label>
        <input
          id={`${id}-birthDate`}
          type="date"
          dir="ltr"
          className={field}
          value={form.birthDate}
          onChange={event => set({ birthDate: event.target.value })}
          aria-invalid={attempted && Boolean(errors.birthDate)}
          aria-describedby={describe("birthDate")}
        />
        {errorText("birthDate")}
      </div>
      <div className="mt-3">
        <label htmlFor={`${id}-nationalId`} className="block text-xs font-bold">
          رقم الهوية الوطنية (اختياري)
        </label>
        <input
          id={`${id}-nationalId`}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          dir="ltr"
          maxLength={20}
          className={field}
          value={form.nationalId}
          onChange={event => set({ nationalId: event.target.value })}
          aria-invalid={attempted && Boolean(errors.nationalId)}
          aria-describedby={describe("nationalId", `${id}-nid-hint`)}
        />
        <p id={`${id}-nid-hint`} className="mt-1 text-xs leading-5 text-slate-600">
          {member ? "اتركه فارغًا ليبقى المسجل كما هو. " : ""}يُستعمل الرقم للمطابقة ولا يُحفظ نصه ولا
          يُعرض بعد الحفظ.
        </p>
        {errorText("nationalId")}
      </div>
      <div className="mt-3">
        <label htmlFor={`${id}-effectiveFrom`} className="block text-xs font-bold">
          بداية العضوية
        </label>
        <input
          id={`${id}-effectiveFrom`}
          type="date"
          dir="ltr"
          required
          className={field}
          value={form.effectiveFrom}
          onChange={event => set({ effectiveFrom: event.target.value })}
          aria-invalid={attempted && Boolean(errors.effectiveFrom)}
          aria-describedby={describe("effectiveFrom")}
        />
        {errorText("effectiveFrom")}
      </div>
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={upsert.isPending}
      >
        {upsert.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}احفظ الفرد
      </button>
    </ActionSheet>
  );
}

/** درج «أنهِ عضوية الفرد»: تاريخ النهاية مرة واحدة، ولا يسبق البداية (الخادم يرفضه برسالته). */
function EndMemberSheet({
  open,
  onOpenChange,
  applicationId,
  member,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: number;
  member: Member;
  onSaved: () => void;
}) {
  const end = trpc.casework.endHouseholdMember.useMutation();
  const [effectiveTo, setEffectiveTo] = useState(riyadhToday);
  const [key, setKey] = useState(newIdempotencyKey);
  const [failure, setFailure] = useState<Failure | null>(null);
  const id = React.useId();
  const valid = CALENDAR_DATE.test(effectiveTo);
  async function submit() {
    if (!valid) return;
    setFailure(null);
    try {
      await end.mutateAsync({
        applicationId,
        memberId: member.id,
        effectiveTo,
        idempotencyKey: key,
      });
      setKey(newIdempotencyKey());
      onSaved();
    } catch (error) {
      setFailure(failureOf(error, "تعذر إنهاء العضوية."));
    }
  }
  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title="إنهاء عضوية فرد"
      description="تُسجَّل نهاية العضوية مرة واحدة ولا يُحذف الفرد؛ يبقى في السجل بتاريخيه."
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
        {HOUSEHOLD_RELATION_LABELS_AR[member.relation]} · بداية العضوية{" "}
        <DateText value={member.effectiveFrom} />
      </p>
      <div className="mt-3">
        <label htmlFor={`${id}-effectiveTo`} className="block text-xs font-bold">
          نهاية العضوية
        </label>
        <input
          id={`${id}-effectiveTo`}
          type="date"
          dir="ltr"
          required
          className={field}
          value={effectiveTo}
          onChange={event => setEffectiveTo(event.target.value)}
          aria-invalid={!valid}
          aria-describedby={valid ? undefined : `${id}-error`}
        />
        {!valid && (
          <p id={`${id}-error`} className="mt-1 text-xs font-bold text-rose-800">
            اختر تاريخ نهاية العضوية.
          </p>
        )}
      </div>
      <button
        type="button"
        className={`mt-4 ${primary}`}
        onClick={submit}
        disabled={!valid || end.isPending}
      >
        {end.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}أنهِ العضوية
      </button>
    </ActionSheet>
  );
}

function MemberCard({
  member,
  canWrite,
  onEdit,
  onEnd,
}: {
  member: Member;
  canWrite: boolean;
  onEdit: () => void;
  onEnd: () => void;
}) {
  const ended = member.effectiveTo !== null;
  return (
    <li
      data-testid={`household-member-${member.id}`}
      className={`rounded-2xl border p-3 ${ended ? "border-slate-200 bg-slate-50" : "border-slate-200 bg-white"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-black text-slate-900">{HOUSEHOLD_RELATION_LABELS_AR[member.relation]}</p>
        <span className="flex flex-wrap gap-1">
          {member.isDependent && (
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-900">
              معال
            </span>
          )}
          {member.isChild && (
            <span className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-bold text-violet-900">
              ولد
            </span>
          )}
        </span>
      </div>
      <p className="mt-1 flex items-center gap-1 text-sm text-slate-700">
        <HeartPulse className="h-4 w-4 shrink-0 text-rose-700" aria-hidden />
        الحالة الصحية: {HEALTH_CONDITION_LABELS_AR[member.healthCondition]}
      </p>
      {member.hasNationalId && (
        <p className="mt-1 text-xs font-bold text-brand-800">مسجل برقم هوية</p>
      )}
      {ended && (
        <p className="mt-1 text-xs font-bold text-slate-700">
          انتهت عضويته في <DateText value={member.effectiveTo as string} />
        </p>
      )}
      <details className="mt-2 text-xs text-slate-600">
        <summary className={`${touch} flex cursor-pointer items-center font-bold`}>
          تفاصيل الفرد
        </summary>
        <dl className="grid grid-cols-2 gap-2 pb-1">
          <div>
            <dt>بداية العضوية</dt>
            <dd className="font-bold text-slate-800">
              <DateText value={member.effectiveFrom} />
            </dd>
          </div>
          <div>
            <dt>تاريخ الميلاد</dt>
            <dd className="font-bold text-slate-800">
              {member.birthDate ? <DateText value={member.birthDate} /> : "غير مسجل"}
            </dd>
          </div>
        </dl>
      </details>
      {canWrite && !ended && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" className={secondary} onClick={onEdit}>
            عدّل الفرد
          </button>
          <button
            type="button"
            className={`${secondary} border-rose-300 text-rose-900`}
            onClick={onEnd}
          >
            أنهِ عضوية الفرد
          </button>
        </div>
      )}
    </li>
  );
}

/** lockedReason: سبب منع الكتابة (قرار نهائي) يُعرض تحت العنوان، والأزرار مخفية بـ canWrite = false. */
export function HouseholdTab({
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
  const household = trpc.casework.household.useQuery({ applicationId }, { retry: false });
  const link = trpc.casework.linkHousehold.useMutation();
  const [linkKey, setLinkKey] = useState(newIdempotencyKey);
  const [linkFailure, setLinkFailure] = useState<Failure | null>(null);
  const [sheet, setSheet] = useState<
    { kind: "member"; member?: Member } | { kind: "end"; member: Member } | null
  >(null);
  const [notice, setNotice] = useState<{ text: string; codes: string[] } | null>(null);
  const data = household.data;
  const changed = async (text: string, codes: string[] = []) => {
    setSheet(null);
    setNotice({ text, codes });
    await household.refetch();
    onChanged?.();
  };
  async function linkNow() {
    setLinkFailure(null);
    try {
      const result = await link.mutateAsync({ applicationId, idempotencyKey: linkKey });
      setLinkKey(newIdempotencyKey());
      await changed(
        result.created ? "رُبط الطلب بأسرة جديدة." : "رُبط الطلب بأسرة قائمة.",
        result.otherApplications.map(item => item.referenceCode)
      );
    } catch (error) {
      setLinkFailure(failureOf(error, "تعذر ربط الطلب بأسرة."));
    }
  }
  const health = data ? healthTopLabel(data.healthTop) : null;
  const active = data?.members.filter(member => member.effectiveTo === null) ?? [];
  const ended = data?.members.filter(member => member.effectiveTo !== null) ?? [];
  return (
    <section
      data-testid="household-section"
      aria-labelledby="household-heading"
      className="min-w-0 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="household-heading" className="flex items-center gap-2 font-black text-slate-900">
          <UsersRound className="h-5 w-5 text-brand-700" aria-hidden />
          الأسرة
        </h2>
        {canWrite && data?.householdId != null && (
          <button
            type="button"
            className={`${secondary} flex items-center gap-1`}
            onClick={() => setSheet({ kind: "member" })}
          >
            <UserPlus className="h-4 w-4" aria-hidden />
            أضف فردًا
          </button>
        )}
      </div>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        الأعداد والحالة الصحية تدخل التقييم. رقم الهوية لا يظهر هنا أبدًا، واللجنة ترى الأعداد
        الثلاثة وحدها.
      </p>
      {lockedReason && (
        <p
          role="note"
          data-testid="household-locked"
          className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
        >
          {lockedReason}
        </p>
      )}
      {notice && (
        <div
          role="status"
          data-testid="household-notice"
          className="mt-3 space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs font-bold leading-6 text-sky-950"
        >
          <p>{notice.text}</p>
          <OtherApplications codes={notice.codes} testId="household-notice-others" />
        </div>
      )}
      {household.isLoading ? (
        <p role="status" className="mt-3 text-sm text-slate-600">
          يجري تحميل بيانات الأسرة…
        </p>
      ) : household.error ? (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
        >
          تعذر تحميل الأسرة: {household.error.message}
        </p>
      ) : !data ? null : data.householdId === null ? (
        <div
          data-testid="household-empty"
          className="mt-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm leading-6 text-slate-700"
        >
          <p>
            لم يُربط هذا الطلب بأسرة بعد. الربط يبحث عن أسرة رب الطلب برقم هويته، وإلا ينشئ أسرة
            جديدة له.
          </p>
          {data.dependentsFact !== null && (
            <p className="mt-1 text-xs">
              عدد المعالين في بيانات الطلب <Num value={data.dependentsFact} />.
            </p>
          )}
          {linkFailure && (
            <p
              role="alert"
              className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-6 text-rose-900"
            >
              {linkFailure.message}
            </p>
          )}
          {canWrite && (
            <button
              type="button"
              className={`mt-3 ${primary}`}
              onClick={linkNow}
              disabled={link.isPending}
            >
              {link.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}اربط الطلب
              بأسرة
            </button>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <dl data-testid="household-counts" className="grid grid-cols-3 gap-2 text-center">
            {(
              [
                ["الأفراد", data.counts.membersCount],
                ["المعالون", data.counts.dependentsCount],
                ["الأولاد", data.counts.childrenCount],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-xl bg-slate-50 p-2">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="text-lg font-black">
                  <Num value={value} />
                </dd>
              </div>
            ))}
          </dl>
          {health && (
            <p className="text-xs font-bold text-slate-700">أشد حالة صحية في الأسرة: {health}</p>
          )}
          {data.dependentsMismatch && data.dependentsFact !== null && (
            <p
              data-testid="household-dependents-mismatch"
              role="note"
              className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-950"
            >
              {AMOUNT_NOTE_LABELS_AR.dependents_mismatch} المعالون في بيانات الطلب{" "}
              <Num value={data.dependentsFact} />، وفي الأسرة{" "}
              <Num value={data.counts.dependentsCount} />.
            </p>
          )}
          <OtherApplications
            codes={data.otherApplications.map(item => item.referenceCode)}
            testId="household-other-applications"
          />
          {active.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
              لا أفراد بعضوية سارية في الأسرة.
            </p>
          ) : (
            <ul aria-label="أفراد الأسرة" className="grid gap-2 md:grid-cols-2">
              {active.map(member => (
                <MemberCard
                  key={member.id}
                  member={member}
                  canWrite={canWrite}
                  onEdit={() => setSheet({ kind: "member", member })}
                  onEnd={() => setSheet({ kind: "end", member })}
                />
              ))}
            </ul>
          )}
          {ended.length > 0 && (
            <ul aria-label="أفراد انتهت عضويتهم" className="grid gap-2 md:grid-cols-2">
              {ended.map(member => (
                <MemberCard
                  key={member.id}
                  member={member}
                  canWrite={canWrite}
                  onEdit={() => undefined}
                  onEnd={() => undefined}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      {canWrite && sheet?.kind === "member" && (
        <MemberSheet
          key={sheet.member?.id ?? "new"}
          open
          onOpenChange={open => {
            if (!open) setSheet(null);
          }}
          applicationId={applicationId}
          member={sheet.member}
          onSaved={(result, edited) =>
            void changed(
              edited ? "عُدّل الفرد في الأسرة." : "سُجّل الفرد في الأسرة.",
              result.matchedOtherHousehold
                ? result.otherApplications.map(item => item.referenceCode)
                : []
            )
          }
        />
      )}
      {canWrite && sheet?.kind === "end" && (
        <EndMemberSheet
          key={sheet.member.id}
          open
          onOpenChange={open => {
            if (!open) setSheet(null);
          }}
          applicationId={applicationId}
          member={sheet.member}
          onSaved={() => void changed("أُنهيت عضوية الفرد في الأسرة.")}
        />
      )}
    </section>
  );
}
