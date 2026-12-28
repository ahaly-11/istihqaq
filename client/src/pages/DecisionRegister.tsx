import React, { useMemo, useState } from "react";
import {
  Ban,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  History,
  Loader2,
  Lock,
  PencilLine,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import { ActionBar, ActionBarSpacer, ActionSheet } from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { AuditOnly, useCanSeeCodes } from "@/components/DecisionCode";
import { AccessGate, PageShell } from "./UsersManagement";

/**
 * سجل القرارات المؤسسية: بطاقات بالحالة، لكل بند السؤال والتصرف الآمن والمناطق المتأثرة بعبارة عربية
 * ومصدره (المرجع ومفاتيح المناطق للمدقق وحده)،
 * ومعه التحرير لمسؤول السياسة (decisionRegister.edit)، والحسم وتغيير الحجب لصاحب الاعتماد (governance.approve) غير من حرر البند.
 * الخادم هو السلطة: الأزرار هنا للإظهار، وسبب منع الحسم (فصل الواجبات) يأتي من الخادم في approvalBlockedReason.
 * ومحرر البند يرى الحسم والإفراج حين لا مستقل متاح، مع تنبيه الاستثناء المعلن (approvalSodNote)؛ فالسبب لا يأتي إلا لشق صلب أو لمستقل متاح.
 */

type Status = "open" | "pending_confirmation" | "resolved" | "superseded";
type Person = { id: number; name: string } | null;
export type RegisterItem = {
  id: number;
  code: string;
  titleAr: string;
  questionAr: string;
  safeConductAr: string;
  status: Status;
  statusLabelAr: string;
  blocksAutomation: boolean;
  blocking: boolean;
  ownerLabel: string;
  sourceRef: string;
  affectedAreas: string[];
  resolutionAr: string | null;
  resolvedValue: Record<string, unknown> | null;
  effectiveFrom: Date | string | null;
  approvedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  createdBy: Person;
  updatedBy: Person;
  approvedBy: Person;
  supersedesCode: string | null;
  supersededByCode: string | null;
  editBlockedReason: string | null;
  approvalBlockedReason: string | null;
  approvalSodNote?: string | null;
  /** آخر حدث في لقطة البند هذه؛ يرسله التحرير basedOnEventId مع المحتوى نفسه. */
  latestEventId: number | null;
};
type Viewer = { canEdit: boolean; canApprove: boolean };

/** عدد البطاقات في الدفعة الواحدة قبل «اعرض المزيد» (صفحة طويلة بعشرات البنود). */
export const REGISTER_PAGE_SIZE = 10;

export type RegisterFilter = "all" | "blocking" | Status;
export const REGISTER_FILTERS: ReadonlyArray<{ key: RegisterFilter; label: string }> = [
  { key: "all", label: "الكل" },
  { key: "blocking", label: "يحجب الأتمتة" },
  { key: "open", label: "مفتوح" },
  { key: "pending_confirmation", label: "بانتظار التأكيد" },
  { key: "resolved", label: "محسوم" },
  { key: "superseded", label: "مستبدل" },
];

const STATUS_TONE: Record<Status, string> = {
  open: "border-amber-200 bg-amber-50 text-amber-950",
  pending_confirmation: "border-sky-200 bg-sky-50 text-sky-900",
  resolved: "border-brand-200 bg-brand-50 text-brand-900",
  superseded: "border-slate-200 bg-slate-100 text-slate-600",
};

const FIELD_LABELS: Record<string, string> = {
  titleAr: "العنوان",
  questionAr: "السؤال",
  safeConductAr: "التصرف الآمن",
  affectedAreas: "المناطق المتأثرة",
  ownerLabel: "المالك",
  sourceRef: "المرجع",
  status: "الحالة",
  blocksAutomation: "حجب الأتمتة",
  resolutionAr: "نص الحسم",
  resolvedValue: "المعامِلات الآلية",
  effectiveFrom: "يسري من",
  reason: "السبب",
  supersedesCode: "يحل محل",
  supersededByCode: "استُبدل بـ",
};
const STATUS_LABELS: Record<string, string> = {
  open: "مفتوح",
  pending_confirmation: "بانتظار التأكيد",
  resolved: "محسوم",
  superseded: "مستبدل",
};

/**
 * المنطقة المتأثرة بعبارة عربية لكل قارئ، والمفتاح الآلي (nafaqa.amount.minimum) للمدقق وحده.
 * يُطابق أطول بادئة من مقاطع المفتاح (nafaqa.amount.minimum ← nafaqa.amount ← nafaqa)، فالمفتاح الجديد تحت بادئة معروفة يأخذ عبارتها،
 * والمفتاح الذي لا يطابق شيئًا لا يظهر إلا للمدقق. ويفرض اختبار الصفحة أن لكل مفتاح في البذور عبارة.
 */
export const AFFECTED_AREA_LABELS_AR: Readonly<Record<string, string>> = {
  appeals: "الاعتراضات",
  applicantStatus: "ما يراه المتقدم عن طلبه",
  application: "الطلبات",
  "application.withdrawal": "سحب الطلب",
  auth: "الدخول إلى المنصة",
  benefit: "المنفعة",
  "benefit.approvalIndependence": "استقلال من يعتمد المنفعة",
  "benefit.alternateRecipient": "المستلم البديل",
  "benefit.recipient": "مستلم المنفعة",
  benefits: "الجمع بين المنافع",
  branding: "اسم المنصة ووصفها",
  build: "نسخة التشغيل",
  caps: "السقوف المالية",
  "caps.override": "تجاوز السقف",
  casework: "دراسة الطلب",
  committee: "اللجنة",
  "committee.authority": "صلاحية اللجنة",
  "committee.membership": "عضوية اللجنة",
  "committee.voting": "تصويت اللجنة",
  criteria: "المعايير",
  "criteria.publicDisclosure": "ما يُكشف للزائر من المعايير",
  deadlines: "المهل",
  "deadlines.appeal": "مهلة الاعتراض",
  "deadlines.completion": "مهلة الاستكمال",
  debt: "الديون",
  decision: "قرار الطلب",
  deliberation: "العرض على اللجنة",
  dictionary: "قوائم الخيارات وتسمياتها",
  "dictionary.housingMapping": "فئات السكن",
  emergency: "شروط الطوارئ",
  entitlement: "مدة الاستحقاق",
  "entitlement.reverificationLead": "إعادة التحقق قبل انتهاء المدة",
  evidence: "إثبات البيانات",
  funding: "التمويل",
  gate: "القبول اليدوي",
  "gate.manualIndependence": "القبول اليدوي لاستقلال المعتمدين",
  governance: "الحوكمة",
  "governance.delegations": "التفويضات",
  health: "الشروط الصحية",
  "health.score": "معيار الصحة",
  household: "بيانات الأسرة",
  income: "الدخل",
  insurance: "التأمين الصحي",
  medical: "شروط العلاج",
  nafaqa: "النفقة",
  "nafaqa.amount": "مبلغ النفقة",
  "nafaqa.finalThreshold": "حد القبول في النفقة",
  "nafaqa.presentationGate": "شرط العرض على اللجنة في النفقة",
  notifications: "الإشعارات",
  payment: "الدفع",
  platform: "مكان التشغيل",
  policyVersion: "نسخ السياسة",
  privacy: "الخصوصية",
  products: "البرامج",
  reapplication: "إعادة التقديم",
  renovation: "الترميم",
  rent: "الإيجار",
  "rent.amount": "مبلغ الإيجار",
  "rent.presentationGate": "شرط العرض على اللجنة في الإيجار",
  rules: "قواعد التقييم",
  "rules.age": "حساب العمر",
  "rules.bands": "شرائح النقاط",
  "rules.conditions": "الشروط الزمنية",
  "rules.conditionsAndControls": "الشروط والضوابط",
  storage: "تخزين المستندات",
  templates: "قوالب النماذج",
  urgentTrack: "المسار العاجل",
  users: "أدوار المستخدمين",
};

/** عبارة المنطقة المتأثرة بأطول بادئة مطابقة من مقاطع المفتاح، أو null إن لم يطابق شيء. */
export function affectedAreaLabelAr(key: string): string | null {
  const parts = key.split(".");
  for (let length = parts.length; length > 0; length--) {
    const label = AFFECTED_AREA_LABELS_AR[parts.slice(0, length).join(".")];
    if (label) return label;
  }
  return null;
}

/** عبارات المناطق المتأثرة بلا تكرار وبترتيب ورودها؛ المفتاح بلا عبارة يُسقط هنا (يراه المدقق في قائمة المفاتيح). */
export function affectedAreaLabelsAr(keys: readonly string[]): string[] {
  return Array.from(
    new Set(keys.map(affectedAreaLabelAr).filter((label): label is string => Boolean(label)))
  );
}

export function formatRegisterDate(
  value: Date | string | null | undefined,
  withTime = false
): string {
  if (!value) return "غير محدد";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "غير محدد";
  const { dateAr, timeAr } = formatRiyadhDateTime(date);
  return withTime ? `${dateAr}، ${timeAr}` : dateAr;
}

/** يطابق البند المرشح والبحث (بالرمز أو العنوان أو السؤال أو المنطقة المتأثرة بعبارتها العربية أو بمفتاحها). */
export function filterRegisterItems(
  items: readonly RegisterItem[],
  filter: RegisterFilter,
  query: string
): RegisterItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter(item => {
    if (filter === "blocking" ? !item.blocking : filter !== "all" && item.status !== filter)
      return false;
    if (!needle) return true;
    return [
      item.code,
      item.titleAr,
      item.questionAr,
      item.safeConductAr,
      ...affectedAreaLabelsAr(item.affectedAreas),
      ...item.affectedAreas,
    ].some(text => text.toLowerCase().includes(needle));
  });
}

/** مفاتيح المناطق المتأثرة من نص حر (فاصلة أو سطر جديد أو فاصلة عربية). */
export function parseAffectedAreas(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[\n,،]+/)
        .map(part => part.trim())
        .filter(Boolean)
    )
  );
}

/** المعامِلات الآلية اختيارية: فارغ = بلا قيمة، وإلا كائن JSON. */
export function parseResolvedValue(text: string): {
  value?: Record<string, unknown>;
  error?: string;
} {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {
        error: 'المعامِلات الآلية يجب أن تكون كائن JSON، مثل {"moreInformationTieRule": "block"}.',
      };
    return { value: parsed as Record<string, unknown> };
  } catch {
    return { error: "صيغة JSON غير صالحة في المعامِلات الآلية." };
  }
}

function displayValue(field: string, value: unknown, audit = false): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "status") return STATUS_LABELS[String(value)] ?? String(value);
  if (field === "affectedAreas" && Array.isArray(value) && !audit)
    return affectedAreaLabelsAr(value.map(String)).join("، ") || "—";
  if (field === "blocksAutomation") return value === 1 || value === true ? "يحجب" : "لا يحجب";
  if (field === "effectiveFrom") return formatRegisterDate(String(value));
  if (Array.isArray(value)) return value.join("، ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const inputClass =
  "min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-6 focus:border-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-200";
const primaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50";
const secondaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 disabled:opacity-50";

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block min-w-0 text-sm">
      <span className="mb-1 block font-bold text-slate-800">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs leading-5 text-slate-500">{hint}</span>}
    </label>
  );
}

function ErrorText({ error }: { error: { message: string } | null | undefined }) {
  return error ? (
    <p
      role="alert"
      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-800"
    >
      {error.message}
    </p>
  ) : null;
}

function useInvalidateRegister() {
  const utils = trpc.useUtils();
  return () => utils.decisionRegister.invalidate();
}

type DraftFields = {
  code: string;
  titleAr: string;
  questionAr: string;
  safeConductAr: string;
  affectedAreasText: string;
  ownerLabel: string;
  sourceRef: string;
  supersedesCode: string;
};
const draftFrom = (item?: RegisterItem): DraftFields => ({
  code: item?.code ?? "",
  titleAr: item?.titleAr ?? "",
  questionAr: item?.questionAr ?? "",
  safeConductAr: item?.safeConductAr ?? "",
  affectedAreasText: item?.affectedAreas.join("\n") ?? "",
  ownerLabel: item?.ownerLabel ?? "صاحب السياسة في الجهة",
  sourceRef: item?.sourceRef ?? "",
  supersedesCode: "",
});

/**
 * نموذج الإنشاء أو التحرير (مسؤول السياسة). لا حقل للحجب ولا للحالة: يملكهما صاحب الاعتماد.
 * المحتوى وbasedOnEventId يُؤخذان معًا من لقطة البند نفسها عند فتح النموذج، فإن وصلت نسخة أحدث لا يتغير الأساس خفية،
 * بل يُعرض «حمّل النسخة الأحدث» فيُستبدل الاثنان معًا، والخادم يرفض الحفظ فوق تعديل لم يُرَ (CONFLICT).
 * والإنشاء لا يرسل رمزًا موجودًا، والخادم يرفضه أيضًا لأن الإنشاء بلا basedOnEventId.
 */
function ItemForm({
  item,
  resolvedItems,
  existingCodes,
  onDone,
}: {
  item?: RegisterItem;
  resolvedItems: RegisterItem[];
  existingCodes?: ReadonlySet<string>;
  onDone: (message: string) => void;
}) {
  const [draft, setDraft] = useState<DraftFields>(() => draftFrom(item));
  const [basedOnEventId, setBasedOnEventId] = useState<number>(() => item?.latestEventId ?? 0);
  const invalidate = useInvalidateRegister();
  const upsert = trpc.decisionRegister.upsert.useMutation({
    onSuccess: async result => {
      await invalidate();
      onDone(
        result.changed
          ? result.created
            ? `أُنشئ البند «${draft.titleAr}».`
            : `حُفظ تحرير البند «${draft.titleAr}».`
          : "لا تغيير لحفظه."
      );
    },
    onError: async error => {
      if (error.data?.code === "CONFLICT") await invalidate();
    },
  });
  const set =
    (key: keyof DraftFields) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setDraft(previous => ({ ...previous, [key]: event.target.value }));
  const editing = Boolean(item);
  const newerVersion = editing && (item!.latestEventId ?? 0) !== basedOnEventId;
  const takenCode = !editing && existingCodes?.has(draft.code.trim()) ? draft.code.trim() : null;
  const loadNewer = () => {
    if (!item) return;
    setDraft(draftFrom(item));
    setBasedOnEventId(item.latestEventId ?? 0);
    upsert.reset?.();
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (takenCode) return;
    upsert.mutate({
      code: draft.code.trim(),
      titleAr: draft.titleAr,
      questionAr: draft.questionAr,
      safeConductAr: draft.safeConductAr,
      affectedAreas: parseAffectedAreas(draft.affectedAreasText),
      ownerLabel: draft.ownerLabel,
      sourceRef: draft.sourceRef,
      ...(!editing && draft.supersedesCode ? { supersedesCode: draft.supersedesCode } : {}),
      ...(editing ? { basedOnEventId } : {}),
    });
  };
  return (
    <form
      onSubmit={submit}
      aria-label={editing ? `تحرير البند «${item!.titleAr}»` : "بند جديد في السجل"}
      className="mt-3 grid min-w-0 gap-3 rounded-2xl border border-brand-200 bg-brand-50/40 p-3 sm:p-4"
    >
      {newerVersion && (
        <div
          role="alert"
          className="grid min-w-0 gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
        >
          <p className="font-bold">
            وصلت نسخة أحدث من هذا البند بعد أن فتحت النموذج. الحفظ الآن يُرفض حتى لا يُكتب فوق تعديل
            لم تره.
          </p>
          <button type="button" onClick={loadNewer} className={secondaryButton}>
            <RefreshCw className="h-4 w-4 shrink-0" />
            حمّل النسخة الأحدث (تُفقد تعديلاتك غير المحفوظة)
          </button>
        </div>
      )}
      {!editing && (
        <Field
          label="رمز البند"
          hint="مثل nafaqa-minimum-amount أو voting-unanimity-basis. لا يتغير بعد الإنشاء."
        >
          <input
            dir="ltr"
            required
            value={draft.code}
            onChange={set("code")}
            className={`${inputClass} text-right`}
          />
        </Field>
      )}
      {takenCode && (
        <p
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
        >
          البند{" "}
          <bdi dir="ltr" className="font-mono">
            {takenCode}
          </bdi>{" "}
          موجود في السجل. لتعديله افتح بطاقته واضغط «تحرير»، أو اختر رمزًا آخر للبند الجديد.
        </p>
      )}
      <Field label="العنوان">
        <input required value={draft.titleAr} onChange={set("titleAr")} className={inputClass} />
      </Field>
      <Field label="السؤال المطلوب حسمه">
        <textarea
          required
          rows={3}
          value={draft.questionAr}
          onChange={set("questionAr")}
          className={inputClass}
        />
      </Field>
      <Field
        label="التصرف الآمن قبل الحسم: ماذا تفعل المنصة الآن؟"
        hint="ما تطبقه المنصة الآن إلى أن يُحسم البند، دون اختراع سياسة لم تُعتمد."
      >
        <textarea
          required
          rows={3}
          value={draft.safeConductAr}
          onChange={set("safeConductAr")}
          className={inputClass}
        />
      </Field>
      <Field label="المناطق المتأثرة" hint="مفتاح في كل سطر، مثل nafaqa.amount.approvalTier.">
        <textarea
          required
          dir="ltr"
          rows={2}
          value={draft.affectedAreasText}
          onChange={set("affectedAreasText")}
          className={`${inputClass} text-right font-mono`}
        />
      </Field>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field label="المالك (دور لا اسم شخص)">
          <input
            required
            value={draft.ownerLabel}
            onChange={set("ownerLabel")}
            className={inputClass}
          />
        </Field>
        <Field label="المرجع">
          <input
            required
            dir="ltr"
            value={draft.sourceRef}
            onChange={set("sourceRef")}
            className={`${inputClass} text-right`}
          />
        </Field>
      </div>
      {!editing && resolvedItems.length > 0 && (
        <Field
          label="يحل محل بند محسوم (اختياري)"
          hint="يصير البند القديم مستبدلًا عند حسم هذا البند، لا قبل ذلك."
        >
          <select
            value={draft.supersedesCode}
            onChange={set("supersedesCode")}
            className={inputClass}
          >
            <option value="">لا يحل محل بند</option>
            {resolvedItems.map(entry => (
              <option key={entry.code} value={entry.code}>
                {entry.code} — {entry.titleAr}
              </option>
            ))}
          </select>
        </Field>
      )}
      <p className="text-xs leading-5 text-slate-600">
        البند الجديد يبدأ مفتوحًا ويحجب الأتمتة. تغيير الحجب والحسم لصاحب اعتماد غير من حرر البند.
      </p>
      <ErrorText error={upsert.error} />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={upsert.isPending || Boolean(takenCode)}
          className={primaryButton}
        >
          {upsert.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          {editing ? "حفظ التحرير" : "إنشاء البند"}
        </button>
        <button type="button" onClick={() => onDone("")} className={secondaryButton}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

/** الحسم (صاحب الاعتماد): نص الحسم ومبرره مع تأكيد صريح لأنه لا يُعدَّل بعد الحفظ. يسري من لحظة حفظه: لا أثر رجعي ولا سريان مؤجل في هذا الإصدار. */
function ResolveForm({ item, onDone }: { item: RegisterItem; onDone: (message: string) => void }) {
  const [resolutionAr, setResolutionAr] = useState(
    item.status === "pending_confirmation" ? (item.resolutionAr ?? "") : ""
  );
  const [valueText, setValueText] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const invalidate = useInvalidateRegister();
  const resolve = trpc.decisionRegister.resolve.useMutation({
    onSuccess: async result => {
      await invalidate();
      onDone(
        result.recorded
          ? `حُسم البند «${item.titleAr}»${result.supersededCode ? "، وصار البند الذي حلّ محله مستبدلًا" : ""}.`
          : "البند محسوم بهذا النص من قبل."
      );
    },
  });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    const parsed = parseResolvedValue(valueText);
    if (parsed.error) return setLocalError(parsed.error);
    resolve.mutate({
      code: item.code,
      resolutionAr,
      effectiveFrom: new Date(),
      ...(parsed.value ? { resolvedValue: parsed.value } : {}),
    });
  };
  return (
    <form
      onSubmit={submit}
      aria-label={`حسم البند «${item.titleAr}»`}
      className="mt-3 grid min-w-0 gap-3 rounded-2xl border border-sky-200 bg-sky-50/50 p-3 sm:p-4"
    >
      <Field label="نص الحسم ومبرره">
        <textarea
          required
          rows={4}
          value={resolutionAr}
          onChange={event => setResolutionAr(event.target.value)}
          className={inputClass}
        />
      </Field>
      <p className="rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700">
        يسري الحسم من لحظة حفظه، فيرتفع حجب الأتمتة عن الأجزاء المتأثرة فورًا. إن كان القرار يبدأ في
        موعد لاحق فأبقِ البند مفتوحًا واحسمه في موعده.
      </p>
      <details className="min-w-0 rounded-xl border border-slate-200 bg-white p-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-slate-700">
          معامِلات آلية (اختياري)
        </summary>
        <Field
          label="كائن JSON يقرؤه النظام"
          hint='مثل {"moreInformationTieRule": "block"}. اتركه فارغًا إن لم يلزم.'
        >
          <textarea
            dir="ltr"
            rows={3}
            value={valueText}
            onChange={event => setValueText(event.target.value)}
            className={`${inputClass} font-mono`}
          />
        </Field>
      </details>
      <label className="flex min-h-11 items-start gap-2 text-sm leading-6">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)}
          className="mt-1 h-5 w-5 shrink-0 accent-brand-800"
        />
        <span>
          أؤكد أن هذا الحسم معتمد، وأنه لا يُعدَّل بعد حفظه؛ تغييره لاحقًا ببند جديد يحل محله.
        </span>
      </label>
      <ErrorText error={localError ? { message: localError } : resolve.error} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!confirmed || resolve.isPending} className={primaryButton}>
          {resolve.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          <CheckCircle2 className="h-4 w-4" />
          حسم البند
        </button>
        <button type="button" onClick={() => onDone("")} className={secondaryButton}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

/** تغيير الحجب (صاحب الاعتماد) بسبب مكتوب يُحفظ في سجل التدقيق. */
function BlockingForm({ item, onDone }: { item: RegisterItem; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const invalidate = useInvalidateRegister();
  const next = !item.blocksAutomation;
  const setBlocking = trpc.decisionRegister.setBlocking.useMutation({
    onSuccess: async result => {
      await invalidate();
      onDone(
        result.changed
          ? next
            ? `صار البند «${item.titleAr}» يحجب الأتمتة.`
            : `رُفع حجب الأتمتة عن البند «${item.titleAr}».`
          : "لا تغيير لحفظه."
      );
    },
  });
  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        setBlocking.mutate({ code: item.code, blocksAutomation: next, reason });
      }}
      aria-label={`تغيير حجب البند «${item.titleAr}»`}
      className="mt-3 grid min-w-0 gap-3 rounded-2xl border border-amber-200 bg-amber-50/50 p-3 sm:p-4"
    >
      <p className="text-sm font-bold leading-6">
        {next
          ? "سيوقف البند أتمتة الأجزاء المتأثرة حتى يُحسم."
          : "ستعمل الأتمتة في الأجزاء المتأثرة رغم أن البند لم يُحسم. تأكد أن التصرف الآمن يكفي."}
      </p>
      <Field label="السبب">
        <textarea
          required
          minLength={5}
          rows={3}
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={inputClass}
        />
      </Field>
      <ErrorText error={setBlocking.error} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={setBlocking.isPending} className={primaryButton}>
          {setBlocking.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          {next ? "اجعله يحجب الأتمتة" : "ارفع الحجب"}
        </button>
        <button type="button" onClick={() => onDone("")} className={secondaryButton}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

function HistoryPanel({ code, titleAr }: { code: string; titleAr: string }) {
  const audit = useCanSeeCodes();
  const history = trpc.decisionRegister.history.useQuery({ code });
  if (history.isLoading)
    return (
      <p role="status" className="mt-3 flex items-center gap-2 text-sm text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin" />
        جارٍ تحميل سجل البند…
      </p>
    );
  if (history.error)
    return (
      <div className="mt-3">
        <ErrorText error={history.error} />
      </div>
    );
  const events = history.data?.events ?? [];
  if (!events.length)
    return <p className="mt-3 text-sm text-slate-500">لا أحداث مسجلة لهذا البند.</p>;
  return (
    <ol aria-label={`سجل البند «${titleAr}»`} className="mt-3 grid min-w-0 gap-2">
      {events.map(event => {
        // المرجع الداخلي (sourceRef) للمدقق وحده، كما في البطاقة.
        const fields = (
          event.action === "created"
            ? Object.keys(event.after ?? {}).filter(field => field === "supersedesCode")
            : Object.keys({ ...(event.before ?? {}), ...(event.after ?? {}) })
        ).filter(field => audit || field !== "sourceRef");
        return (
          <li
            key={event.id}
            className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
          >
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-black">{event.actionLabelAr}</span>
              <span className="text-slate-600">{event.actorName}</span>
              <span className="text-xs text-slate-500">
                {formatRegisterDate(event.createdAt, true)}
              </span>
            </p>
            {fields.length > 0 && (
              <dl className="mt-2 grid gap-1.5">
                {fields.map(field => (
                  <div key={field} className="min-w-0">
                    <dt className="text-xs font-bold text-slate-500">
                      {FIELD_LABELS[field] ?? field}
                    </dt>
                    <dd className="break-words text-slate-800">
                      {event.before && field in event.before && (
                        <>
                          <span className="text-slate-500 line-through decoration-slate-400">
                            {displayValue(field, event.before[field], audit)}
                          </span>
                          <span aria-hidden> ← </span>
                        </>
                      )}
                      {displayValue(field, event.after?.[field], audit)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        );
      })}
    </ol>
  );
}

type Panel = "history" | "edit" | "resolve" | "blocking" | null;

export function DecisionCard({
  item,
  viewer,
  resolvedItems,
}: {
  item: RegisterItem;
  viewer: Viewer;
  resolvedItems: RegisterItem[];
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [notice, setNotice] = useState("");
  const toggle = (next: Panel) => {
    setNotice("");
    setPanel(current => (current === next ? null : next));
  };
  const done = (message: string) => {
    setPanel(null);
    setNotice(message);
  };
  const audit = useCanSeeCodes();
  const areaLabels = affectedAreaLabelsAr(item.affectedAreas);
  const editable = item.status === "open" || item.status === "pending_confirmation";
  const outsideApproval =
    item.resolvedValue?.platformDefault === true
      ? "قيمة مبدئية من المنصة لم تعتمدها جهتك بعد"
      : item.resolvedValue &&
          item.resolvedValue.recordedOutsidePlatform === true &&
          typeof item.resolvedValue.approvedBy === "string"
        ? `${item.resolvedValue.approvedBy} (اعتماد خارج المنصة)`
        : null;
  const resolutionLabel =
    item.status === "pending_confirmation" ? "الحسم المقترح بانتظار التأكيد" : "نص الحسم";
  return (
    <article
      aria-label={`البند «${item.titleAr}»`}
      className={`min-w-0 rounded-2xl border bg-white p-3 ${item.blocking ? "border-rose-200" : "border-slate-200"}`}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          dir="ltr"
          className="rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-bold text-white"
        >
          {item.code}
        </span>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${STATUS_TONE[item.status]}`}
        >
          {item.statusLabelAr}
        </span>
        {editable &&
          (item.blocking ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-800">
              <Lock className="h-3.5 w-3.5" />
              يحجب الأتمتة
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-bold text-slate-600">
              <Unlock className="h-3.5 w-3.5" />
              لا يحجب الأتمتة
            </span>
          ))}
      </header>
      <h2 className="mt-1.5 break-words text-base font-black leading-7">{item.titleAr}</h2>
      <details className="group mt-1 min-w-0">
        <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-sm font-bold text-brand-800">
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
          التفاصيل
        </summary>
        <dl className="grid min-w-0 gap-2 text-sm leading-6">
          <div className="min-w-0">
            <dt className="text-xs font-bold text-slate-500">السؤال</dt>
            <dd className="break-words">{item.questionAr}</dd>
          </div>
          {item.status !== "resolved" && item.status !== "superseded" && (
            <div className="min-w-0 rounded-xl border border-amber-200 bg-amber-50 p-3">
              <dt className="text-xs font-bold text-amber-900">التصرف الآمن المطبق إلى الحسم</dt>
              <dd className="break-words text-amber-950">{item.safeConductAr}</dd>
            </div>
          )}
          {item.resolutionAr && (
            <div
              className={`min-w-0 rounded-xl border p-3 ${item.status === "resolved" ? "border-brand-200 bg-brand-50" : "border-sky-200 bg-sky-50"}`}
            >
              <dt className="text-xs font-bold text-slate-600">{resolutionLabel}</dt>
              <dd className="break-words">{item.resolutionAr}</dd>
              {item.status !== "pending_confirmation" && (
                <dd className="mt-1 text-xs text-slate-600">{`يسري من ${formatRegisterDate(item.effectiveFrom)} · صاحب الحسم: ${item.approvedBy?.name ?? outsideApproval ?? "غير مسجل"}`}</dd>
              )}
            </div>
          )}
          {item.supersedesCode && (
            <div className="text-xs text-slate-600">
              يحل محل البند{" "}
              <bdi dir="ltr" className="font-mono">
                {item.supersedesCode}
              </bdi>{" "}
              عند حسمه.
            </div>
          )}
          {item.supersededByCode && (
            <div className="text-xs font-bold text-slate-600">
              استُبدل بالبند{" "}
              <bdi dir="ltr" className="font-mono">
                {item.supersededByCode}
              </bdi>
              .
            </div>
          )}
          {(areaLabels.length > 0 || audit) && (
            <div className="min-w-0">
              <dt className="text-xs font-bold text-slate-500">المناطق المتأثرة</dt>
              <dd>
                {areaLabels.length > 0 && (
                  <ul aria-label="المناطق المتأثرة" className="mt-1 flex min-w-0 flex-wrap gap-1">
                    {areaLabels.map(label => (
                      <li
                        key={label}
                        className="max-w-full break-words rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-700"
                      >
                        {label}
                      </li>
                    ))}
                  </ul>
                )}
                <AuditOnly>
                  <ul
                    aria-label="مفاتيح المناطق المتأثرة"
                    className="mt-1 flex min-w-0 flex-wrap gap-1"
                  >
                    {item.affectedAreas.map(area => (
                      <li
                        key={area}
                        dir="ltr"
                        className="max-w-full break-all rounded-md border border-slate-200 px-2 py-0.5 font-mono text-[11px] text-slate-600"
                      >
                        {area}
                      </li>
                    ))}
                  </ul>
                </AuditOnly>
              </dd>
            </div>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-2 text-xs text-slate-600 sm:grid-cols-2">
            <AuditOnly>
              <div className="min-w-0">
                <dt className="inline font-bold">المرجع: </dt>
                <dd className="inline break-words">
                  <bdi dir="ltr">{item.sourceRef}</bdi>
                </dd>
              </div>
            </AuditOnly>
            <div className="min-w-0">
              <dt className="inline font-bold">المالك: </dt>
              <dd className="inline">{item.ownerLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="inline font-bold">أنشأه: </dt>
              <dd className="inline">{item.createdBy?.name ?? "البذور الأولية للسجل"}</dd>
            </div>
            <div className="min-w-0">
              <dt className="inline font-bold">آخر محرر: </dt>
              <dd className="inline">{item.updatedBy?.name ?? "لم يُحرَّر بعد"}</dd>
            </div>
          </div>
        </dl>
      </details>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => toggle("history")}
          aria-expanded={panel === "history"}
          className={secondaryButton}
        >
          <History className="h-4 w-4" />
          سجل البند
          <ChevronDown
            className={`h-4 w-4 transition-transform ${panel === "history" ? "rotate-180" : ""}`}
          />
        </button>
        {viewer.canEdit && editable && (
          <button
            type="button"
            onClick={() => toggle("edit")}
            aria-expanded={panel === "edit"}
            className={secondaryButton}
          >
            <PencilLine className="h-4 w-4" />
            تحرير
          </button>
        )}
        {viewer.canApprove && editable && !item.approvalBlockedReason && (
          <>
            <button
              type="button"
              onClick={() => toggle("resolve")}
              aria-expanded={panel === "resolve"}
              className={secondaryButton}
            >
              <ShieldCheck className="h-4 w-4" />
              حسم
            </button>
            <button
              type="button"
              onClick={() => toggle("blocking")}
              aria-expanded={panel === "blocking"}
              className={secondaryButton}
            >
              {item.blocksAutomation ? (
                <Unlock className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              {item.blocksAutomation ? "رفع الحجب" : "حجب الأتمتة"}
            </button>
          </>
        )}
      </div>
      {viewer.canApprove && editable && item.approvalBlockedReason && (
        <p
          role="note"
          className="mt-2 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700"
        >
          <Ban className="mt-0.5 h-4 w-4 shrink-0" />
          {item.approvalBlockedReason}
        </p>
      )}
      {viewer.canApprove && editable && !item.approvalBlockedReason && item.approvalSodNote && (
        <p
          role="note"
          data-testid="register-sod-note"
          className="mt-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"
        >
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          {item.approvalSodNote}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mt-2 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold text-brand-900"
        >
          {notice}
        </p>
      )}
      {panel === "history" && <HistoryPanel code={item.code} titleAr={item.titleAr} />}
      {panel === "edit" && <ItemForm item={item} resolvedItems={resolvedItems} onDone={done} />}
      {panel === "resolve" && <ResolveForm item={item} onDone={done} />}
      {panel === "blocking" && <BlockingForm item={item} onDone={done} />}
    </article>
  );
}

export default function DecisionRegister() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasAnyPermission(user, ["policy.read", "governance.read"]);
  const list = trpc.decisionRegister.list.useQuery(undefined, { enabled: allowed });
  const [filter, setFilter] = useState<RegisterFilter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState(REGISTER_PAGE_SIZE);
  const [notice, setNotice] = useState("");
  const items = (list.data?.items ?? []) as RegisterItem[];
  const viewer: Viewer = list.data?.viewer ?? {
    canEdit: hasPermission(user, "decisionRegister.edit"),
    canApprove: hasPermission(user, "governance.approve"),
  };
  const visible = useMemo(() => filterRegisterItems(items, filter, query), [items, filter, query]);
  const page = visible.slice(0, shown);
  const resolvedItems = useMemo(() => items.filter(item => item.status === "resolved"), [items]);
  const existingCodes = useMemo(() => new Set(items.map(item => item.code)), [items]);
  const countFor = (key: RegisterFilter) =>
    key === "all"
      ? items.length
      : key === "blocking"
        ? items.filter(item => item.blocking).length
        : items.filter(item => item.status === key).length;

  return (
    <PageShell
      title="سجل القرارات المؤسسية"
      subtitle="قرارات يملكها أصحاب السياسة، وما تطبقه المنصة بأمان إلى أن تُحسم."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="سجل القرارات لمن يقرأ السياسات أو الحوكمة"
        forbiddenDetail="حسابك لا يحمل صلاحية قراءة السياسات أو سجلات الحوكمة. اطلب الدور المناسب من مدير النظام إن كان السجل من مهامك."
        home={homePathFor(user)}
      >
        <details className="mb-3 rounded-2xl border border-sky-200 bg-sky-50 px-3 text-sky-950">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-bold">
            <BookMarked className="h-4 w-4 shrink-0" aria-hidden />
            كيف يعمل السجل؟
          </summary>
          <p role="note" className="pb-3 text-sm leading-6">
            لكل بند سؤال يملكه صاحب السياسة، وتصرف آمن تطبقه المنصة حتى يُحسم. يحرر البنود مسؤول
            السياسة، ويحسمها أو يغيّر حجبها صاحب اعتماد غير من حررها آخر مرة. والبند المحسوم لا يُعدَّل،
            بل يحل محله بند جديد.
          </p>
        </details>
        {notice && (
          <p
            role="status"
            className="mb-3 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-bold text-brand-900"
          >
            {notice}
          </p>
        )}
        <div className="mb-4 grid min-w-0 gap-3">
          <div
            role="group"
            aria-label="تصفية البنود بالحالة"
            className="-mx-1 flex min-w-0 gap-2 overflow-x-auto px-1 pb-1"
          >
            {REGISTER_FILTERS.map(option => {
              const active = filter === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setFilter(option.key);
                    setShown(REGISTER_PAGE_SIZE);
                  }}
                  className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-bold ${active ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-700"}`}
                >
                  {option.label}
                  <span
                    className={`rounded-full px-1.5 text-xs tabular-nums ${active ? "bg-white/20" : "bg-slate-100"}`}
                  >
                    {list.data ? countFor(option.key) : "…"}
                  </span>
                </button>
              );
            })}
          </div>
          <label className="relative block min-w-0">
            <span className="sr-only">ابحث في السجل</span>
            <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                setShown(REGISTER_PAGE_SIZE);
              }}
              placeholder="ابحث بالرمز أو العنوان أو المنطقة المتأثرة"
              className={`${inputClass} pr-9`}
            />
          </label>
        </div>
        {list.isLoading ? (
          <LoadingState label="جارٍ تحميل سجل القرارات…" />
        ) : list.error ? (
          <ErrorState
            message={list.error.message}
            onRetry={() => list.refetch()}
            retryLabel="أعد المحاولة"
          />
        ) : items.length === 0 ? (
          <EmptyState
            message={`لا بنود في السجل بعد. يُدرج مشغّل الخادم البنود الأولية بسكربت البذور${viewer.canEdit ? "، أو أضف بندًا جديدًا" : ""}.`}
          />
        ) : visible.length === 0 ? (
          <EmptyState message="لا بنود تطابق التصفية الحالية.">
            <button
              type="button"
              onClick={() => {
                setFilter("all");
                setQuery("");
                setShown(REGISTER_PAGE_SIZE);
              }}
              className={secondaryButton}
            >
              اعرض كل البنود
            </button>
          </EmptyState>
        ) : (
          <>
            <p className="mb-2 text-xs text-slate-500" aria-live="polite">
              يُعرض {page.length} من {visible.length} بندًا.
            </p>
            <div className="grid min-w-0 gap-2">
              {page.map(item => (
                <DecisionCard
                  key={item.code}
                  item={item}
                  viewer={viewer}
                  resolvedItems={resolvedItems}
                />
              ))}
            </div>
            {visible.length > page.length && (
              <button
                type="button"
                onClick={() => setShown(count => count + REGISTER_PAGE_SIZE)}
                className={`${secondaryButton} mt-3 w-full`}
              >
                اعرض المزيد ({visible.length - page.length} متبقٍ)
              </button>
            )}
          </>
        )}
        {viewer.canEdit && (
          <>
            <ActionSheet
              open={creating}
              onOpenChange={open => {
                setCreating(open);
                if (open) setNotice("");
              }}
              title="بند جديد"
              description="البند الجديد يبدأ مفتوحًا ويحجب الأتمتة."
            >
              <ItemForm
                resolvedItems={resolvedItems}
                existingCodes={existingCodes}
                onDone={message => {
                  setCreating(false);
                  setNotice(message);
                }}
              />
            </ActionSheet>
            <ActionBarSpacer />
            <ActionBar
              label="بند جديد"
              onAction={() => {
                setNotice("");
                setCreating(true);
              }}
            />
          </>
        )}
      </AccessGate>
    </PageShell>
  );
}
