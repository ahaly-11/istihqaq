/**
 * أنماط سير العمل المشتركة، تستعملها صفحتا المتقدم والموظف:
 *   StatusCard        عبارة المتقدم (deriveApplicantStatus)، أو محاور الموظف شاراتٍ قابلة للطي
 *   AxisChips شارات المحاور للموظفين فقط (لا تُعرض للمتقدم أبدًا)
 *   StopReasonList    رموز التوقف بعد رفض الخادم (data.workflow.stops)
 *   DeadlineBadge     «باقي 12 يومًا» (العدد في dir="ltr") والتاريخ والساعة بتوقيت الرياض في <bdi>
 *   ActionBar         شريط سفلي ثابت بإجراء رئيسي واحد يراعي safe-area
 *   ActionSheet       درج vaul لنموذج الإجراء، ويعرض رموز التوقف عند الرفض
 *   NotificationBell  جرس الترويسة بعدد غير المقروء (القيمة يمررها المستدعي من notifications.unreadCount)
 * كل هدف لمس ≥ 44px، والجوال أولًا.
 */
import React, { useState } from "react";
import { ChevronDown, Clock3 } from "lucide-react";
import { Link } from "wouter";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { applicantStatusToneClass, axisTone, workflowToneClass } from "@/lib/support";
import type { ApplicantStatus } from "@shared/workflow/applicantStatus";
import { AXIS_KEYS, type Axes } from "@shared/workflow/axes";
import { formatRiyadhDateTime } from "@shared/workflow/applicantStatus";
import { AXIS_NAMES_AR, axisValueLabel } from "@shared/presentationLabels";
import {
  stopReasonApplicantMessage,
  stopReasonStaffMessage,
  type StopReasonCode,
} from "@shared/workflow/stopReasons";

const touch = "min-h-11 min-w-11";

/** شارات المحاور الثمانية للموظف. التمويل والدفع يُخفيان ما داما على القيمة الأولية. */
export function AxisChips({ axes, compact = false }: { axes: Axes; compact?: boolean }) {
  const visible = AXIS_KEYS.filter(
    axis =>
      !(axis === "funding" && axes.funding === "unallocated") &&
      !(axis === "payment" && axes.payment === "not_created")
  );
  return (
    <ul aria-label="محاور حالة الطلب" className="flex flex-wrap gap-1.5">
      {visible.map(axis => (
        <li
          key={axis}
          data-testid={`axis-${axis}`}
          className={`rounded-full border px-2.5 py-1 text-xs font-bold ${workflowToneClass[axisTone(axis, axes[axis] as never)]}`}
        >
          {compact ? null : (
            <span className="text-[11px] font-black opacity-70">{AXIS_NAMES_AR[axis]}: </span>
          )}
          {axisValueLabel(axis, axes[axis] as never)}
        </li>
      ))}
    </ul>
  );
}

/** بطاقة الحالة: للمتقدم العبارة المشتقة والإجراء التالي، وللموظف المحاور قابلة للطي. */
export function StatusCard(
  props:
    | { audience: "applicant"; status: ApplicantStatus }
    | { audience: "staff"; axes: Axes; title?: string; defaultOpen?: boolean }
) {
  const [open, setOpen] = useState(
    props.audience === "staff" ? (props.defaultOpen ?? false) : true
  );
  if (props.audience === "applicant") {
    const { status } = props;
    return (
      <section
        data-testid="applicant-status"
        aria-live="polite"
        className={`rounded-2xl border p-4 ${applicantStatusToneClass[status.tone]}`}
      >
        <p className="text-base font-black leading-7">{status.headlineAr}</p>
        {status.detailAr && <p className="mt-1 text-sm leading-6">{status.detailAr}</p>}
        {status.nextAction && (
          <Link
            href={status.nextAction.path}
            className={`${touch} mt-3 inline-flex w-full items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white`}
          >
            {status.nextAction.labelAr}
          </Link>
        )}
      </section>
    );
  }
  return (
    <section data-testid="staff-axes" className="rounded-2xl border border-slate-200 bg-white p-4">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className={`${touch} flex w-full items-center justify-between text-start text-sm font-black text-slate-800`}
      >
        <span>{props.title ?? "حالة الطلب على المحاور"}</span>
        <ChevronDown
          className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <div className="mt-2">
          <AxisChips axes={props.axes} />
        </div>
      )}
    </section>
  );
}

/** رموز التوقف: للموظف رسالة الموظف، وللمتقدم رسالته الآمنة فقط (ويُسقط ما لا رسالة له). */
export function StopReasonList({
  stops,
  audience,
}: {
  stops: readonly StopReasonCode[];
  audience: "applicant" | "staff";
}) {
  const messages = Array.from(
    new Set(
      stops
        .map(code =>
          audience === "applicant" ? stopReasonApplicantMessage(code) : stopReasonStaffMessage(code)
        )
        .filter((message): message is string => Boolean(message))
    )
  );
  if (!messages.length) return null;
  return (
    <ul
      role="alert"
      data-testid="stop-reasons"
      className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold leading-6 text-rose-900"
    >
      {messages.map(message => (
        <li key={message}>{message}</li>
      ))}
    </ul>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** «باقي N يومًا» مع التاريخ والساعة بتوقيت الرياض بأرقام ثابتة العرض. */
export function DeadlineBadge({ dueAt, now = new Date() }: { dueAt: Date | string; now?: Date }) {
  const due = typeof dueAt === "string" ? new Date(dueAt) : dueAt;
  const days = Math.ceil((due.getTime() - now.getTime()) / DAY_MS);
  const { dateAr, timeAr } = formatRiyadhDateTime(due);
  const expired = days < 0;
  return (
    <span
      data-testid="deadline-badge"
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${expired ? workflowToneClass.danger : days <= 3 ? workflowToneClass.action : workflowToneClass.info}`}
    >
      <Clock3 className="h-3.5 w-3.5" aria-hidden />
      <span>
        {expired ? (
          "انتهت المهلة"
        ) : days === 0 ? (
          "آخر يوم"
        ) : (
          <>
            باقي{" "}
            <span dir="ltr" className="tabular-nums">
              {days}
            </span>{" "}
            {days === 1 ? "يوم" : days <= 10 ? "أيام" : "يومًا"}
          </>
        )}
      </span>
      {/* التاريخ والساعة فيهما كلمات عربية («20 أكتوبر 2026» و«11:59 م»)، فـ dir=ltr يعكس ترتيبهما؛ bdi يعزلهما باتجاههما الطبيعي. */}
      <span className="opacity-80">
        (<bdi className="tabular-nums">{dateAr}</bdi> الساعة{" "}
        <bdi className="tabular-nums">{timeAr}</bdi>)
      </span>
    </span>
  );
}

/**
 * صنف هامش التمرير السفلي لكل حاوية حقل في صفحة فيها ActionBar ثابت (ارتفاعه مع التلميح وحافة الشاشة أقل من 10rem)، فلا يقع العنصر
 * المركّز أو المُمرَّر إليه خلف الشريط، ومعه هامش علوي للترويسة.
 */
export const ACTION_BAR_SCROLL_MARGIN = "scroll-mb-40 scroll-mt-24";

/**
 * يُظهر أول حقل ناقص فوق ActionBar ثم يركّز عليه: يمرّر حاويته ([data-reveal]، وإلا الحقل نفسه) إلى وسط الشاشة، ثم focus بلا تمرير ثانٍ
 * (التركيز وحده لا يمرّر الحقل من تحت الشريط الثابت، ولا يمرّر شيئًا إن كان الحقل مرئيًا جزئيًا).
 */
export function revealInvalid(field: HTMLElement | null | undefined) {
  if (!field) return;
  const container = field.closest<HTMLElement>("[data-reveal]") ?? field;
  container.scrollIntoView?.({ block: "center" });
  field.focus({ preventScroll: true });
}

/**
 * مساحة أسفل المحتوى بقدر ActionBar الثابت (8rem مع حافة الشاشة السفلية)، تُوضع آخر الصفحة فلا يغطي الشريطُ آخرَ عنصر. لا تنقّل سفلي في المنصة،
 * فالأسفل محجوز للشريط وحده. الصنف ACTION_BAR_PADDING لمن يفضّل حشوة على الحاوية بدل عنصر مستقل.
 */
export const ACTION_BAR_PADDING = "pb-32";
export function ActionBarSpacer() {
  return (
    <div
      aria-hidden
      data-testid="action-bar-spacer"
      style={{ height: "calc(8rem + env(safe-area-inset-bottom))" }}
    />
  );
}

/** «ينقص: أ، وب، وج» لملخص ActionBar. */
export function missingSummaryAr(items: readonly string[]): string {
  return items.length
    ? `ينقص: ${items.map((item, index) => (index === 0 ? item : `و${item}`)).join("، ")}`
    : "";
}

/**
 * شريط سفلي ثابت فيه إجراء رئيسي واحد، ويراعي حافة الشاشة السفلية. missing: ما ينقص النموذج بعد محاولة الإرسال، يُعرض ملخصًا
 * في منطقة role=status قائمة دائمًا (تُعلَن عند تغيرها) بدل التلميح، فيرى المتقدم أثر الضغط ولو وقعت رسائل الحقول خارج الشاشة.
 */
export function ActionBar({
  label,
  onAction,
  disabled = false,
  busy = false,
  hint,
  missing = [],
  describedBy,
}: {
  label: string;
  onAction: () => void;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  missing?: readonly string[];
  /** معرّف نص يشرح حالة الزر (سبب المنع أو تنبيه)، يُربط بـ aria-describedby. */ describedBy?: string;
}) {
  const summary = missingSummaryAr(missing);
  return (
    <div
      data-testid="action-bar"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 pt-3 backdrop-blur"
      style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
    >
      <div role="status" aria-live="polite" data-testid="action-bar-status">
        {summary && (
          <p className="mb-2 text-center text-xs font-black leading-5 text-rose-800">{summary}</p>
        )}
      </div>
      {!summary && hint && (
        <p className="mb-2 text-center text-xs font-bold text-slate-600">{hint}</p>
      )}
      <button
        type="button"
        onClick={onAction}
        disabled={disabled || busy}
        aria-busy={busy}
        aria-describedby={describedBy}
        className={`${touch} mx-auto flex w-full max-w-xl items-center justify-center rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50`}
      >
        {label}
      </button>
    </div>
  );
}

/**
 * درج الإجراء (vaul): العنوان والوصف ثم النموذج، ورموز التوقف عند الرفض.
 * الترويسة لا تنضغط (shrink-0) والتمرير في منطقة النموذج وحدها (min-h-0 flex-1)، فلا يُقص الوصف ولا يتراكب؛ ومحاذاتها للبداية على الجوال
 * (صنف vaul للدرج السفلي يوسّطها). عند الفتح ينتقل التركيز إلى عنوان الدرج (vaul يمنع التركيز التلقائي افتراضيًا)، فيُعلَن العنوان
 * لقارئ الشاشة، ويغادر التركيز حقل النص خلف الدرج فتنغلق لوحة المفاتيح.
 */
export function ActionSheet({
  open,
  onOpenChange,
  title,
  description,
  stops = [],
  audience = "staff",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  stops?: readonly StopReasonCode[];
  audience?: "applicant" | "staff";
  children: React.ReactNode;
}) {
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        dir="rtl"
        className="max-h-[90dvh] data-[vaul-drawer-direction=bottom]:max-h-[90dvh]"
        onOpenAutoFocus={event => {
          event.preventDefault();
          titleRef.current?.focus({ preventScroll: true });
        }}
      >
        <DrawerHeader className="shrink-0 text-start group-data-[vaul-drawer-direction=bottom]/drawer-content:text-start md:text-start">
          <DrawerTitle ref={titleRef} tabIndex={-1} className="font-black outline-none">
            {title}
          </DrawerTitle>
          {description && (
            <DrawerDescription className="leading-6">{description}</DrawerDescription>
          )}
        </DrawerHeader>
        <div
          data-testid="action-sheet-body"
          className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
        >
          <StopReasonList stops={stops} audience={audience} />
          <div className={stops.length ? "mt-3" : ""}>{children}</div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

// جرس الإشعارات في ملفه المستقل (NotificationBell.tsx)، فلا تجرّ ترويسة المتقدم هذا الملف ودرجه إلى الصفحة الرئيسية.
export { NotificationBell } from "./NotificationBell";
