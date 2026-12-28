import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Copy,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor, startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { SOD_FALLBACK_NOTE } from "@/lib/support";
import {
  ROLE_LABELS_AR,
  STAFF_ROLES,
  type StaffRole,
  hasPermission,
  soleAdminMayResetTotp,
  sortRoles,
  staffRoleSetError,
} from "@shared/permissions";
import DashboardLayout from "@/components/DashboardLayout";
import { ActionBar, ActionSheet } from "@/components/workflow";
import { HelpTip } from "@/components/HelpTip";

/**
 * إدارة حسابات الموظفين وأدوارهم (والقاعدة 6). مدير النظام يدير الحسابات تقنيًا ولا يرى بيانات الطلبات.
 * الخادم هو السلطة: يرفض تغيير المدير أدوار حسابه وتعطيل آخر مدير نظام، وتظهر رسائله هنا كما هي.
 */

const ELEVATION_AFTER_TOTP_RESET_HINT =
  "أُعيد تسجيل تطبيق المصادقة لهذا الحساب من شاشة الإدارة، فلا تُمنح له أدوار غير «مدخل الطلب بالنيابة» من هنا. يعيد مشغّل الخادم تجهيزه بأداة create-staff-user بعد التحقق من هوية صاحبه.";
type StaffRow = {
  id: number;
  name: string | null;
  email: string | null;
  roles: readonly string[];
  disabled: boolean;
  mustChangePassword: boolean;
  totpEnrolled: boolean;
  totpResetByAdmin?: boolean;
  lastSignedIn?: Date | string | null;
};
type OneTimePassword = { email: string; password: string; reason: "created" | "reset" };
type Confirming = { userId: number; action: "disable" | "enable" | "reset" } | null;

const inputClass =
  "mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const errorMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "تعذر تنفيذ الطلب. حاول مرة أخرى.";
/** عدد الحسابات الظاهرة قبل «عرض كل الحسابات»: تبقى الشاشة الأولى قصيرة على الجوال. */
const COLLAPSED_ROWS = 5;
export const AUDITOR_RULE_HINT = "دور المدقق مستقل: لا يُجمع مع أي دور آخر في الحساب نفسه.";

/** locked: أدوار مقفلة في التحرير (دور مدير النظام في حسابه، شق صلب من admin_self_roles). */
export function RoleCheckboxes({
  name,
  selected,
  onChange,
  disabled,
  locked = [],
}: {
  name: string;
  selected: readonly StaffRole[];
  onChange: (roles: StaffRole[]) => void;
  disabled?: boolean;
  locked?: readonly StaffRole[];
}) {
  const toggle = (role: StaffRole) => {
    if (locked.includes(role)) return;
    onChange(
      selected.includes(role)
        ? selected.filter(item => item !== role)
        : sortRoles([...selected, role])
    );
  };
  return (
    <fieldset className="mt-2 grid gap-2 sm:grid-cols-2" disabled={disabled}>
      <legend className="py-3">
        <span className="sr-only">{name}</span>
        <HelpTip k="adminPages.users.roles" />
      </legend>
      {STAFF_ROLES.map(role => (
        <label
          key={role}
          data-help="none"
          className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 text-sm font-bold ${selected.includes(role) ? "border-brand-600 bg-brand-50 text-brand-950" : "border-slate-200 bg-white text-slate-700"}`}
        >
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0 accent-brand-700"
            checked={selected.includes(role)}
            disabled={locked.includes(role)}
            onChange={() => toggle(role)}
          />
          {ROLE_LABELS_AR[role]}
        </label>
      ))}
    </fieldset>
  );
}

/** admin_self_roles شق قابل: تعديل أدوار حسابه متاح مع بقاء دور مدير النظام، والخادم يقرر بالاحتياطي. والتعطيل الذاتي صلب. */
export const SELF_ROLES_NOTE = `أدوار حسابك: الأصل أن يعدّلها مدير نظام آخر. ${SOD_FALLBACK_NOTE} ويبقى دور مدير النظام في حسابك فلا يزيله إلا مدير نظام آخر، ولا يُعطَّل حسابك ولا تُعاد تهيئة دخوله من هنا، وحفظ أدوارك يُنهي جلستك فتدخل من جديد.`;

function RoleChips({ roles }: { roles: readonly string[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {roles.length ? (
        roles.map(role => (
          <span
            key={role}
            className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700"
          >
            {ROLE_LABELS_AR[role as StaffRole] ?? "دور غير معروف"}
          </span>
        ))
      ) : (
        <span className="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700">
          بلا أدوار — لا يستطيع الدخول
        </span>
      )}
    </div>
  );
}

/**
 * غلاف صفحات الموظفين المستقلة (/admin/users و/committee و/proxy و/finance…): هو DashboardLayout نفسه، الغلاف الوحيد
 * (قائمة بحسب الصلاحية ودرج على الجوال وترويسة ثابتة)، والعنوان والوصف في رأس المحتوى. delegateAccess يترك حالات التحميل
 * والزائر لـ AccessGate في الصفحة فلا تتكرر بطاقة الدخول ولا تُحجب رسالة المنع.
 */
export function PageShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <DashboardLayout title={title} subtitle={subtitle} delegateAccess>
      {children}
    </DashboardLayout>
  );
}

/** حالة موحدة لمن لم يدخل أو لا يملك الصلاحية؛ لا تُستدعى أي بيانات قبل اجتيازها. */
export function AccessGate({
  loading,
  signedIn,
  allowed,
  forbiddenTitle,
  forbiddenDetail,
  home,
  children,
}: {
  loading: boolean;
  signedIn: boolean;
  allowed: boolean;
  forbiddenTitle: string;
  forbiddenDetail: string;
  home: string;
  children: React.ReactNode;
}) {
  const [, setLocation] = useLocation();
  if (loading)
    return (
      <div role="status" className="flex justify-center py-16">
        <Loader2 className="h-7 w-7 animate-spin text-brand-700" />
        <span className="sr-only">جارٍ التحقق من الحساب</span>
      </div>
    );
  if (!signedIn)
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
        <p className="font-black">سجّل الدخول بحساب الموظف أولًا.</p>
        <button
          onClick={() => startLogin()}
          className="mt-3 min-h-11 rounded-xl bg-brand-900 px-5 text-sm font-black text-white"
        >
          تسجيل الدخول
        </button>
      </section>
    );
  if (!allowed)
    return (
      <section
        role="alert"
        className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-950"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <h2 className="font-black">{forbiddenTitle}</h2>
            <p className="mt-1 text-sm leading-6">{forbiddenDetail}</p>
          </div>
        </div>
        <button
          onClick={() => setLocation(home)}
          className="mt-4 min-h-11 rounded-xl border border-rose-300 bg-white px-5 text-sm font-black text-rose-900"
        >
          العودة إلى صفحتي
        </button>
      </section>
    );
  return <>{children}</>;
}

export default function UsersManagement() {
  const { user, loading, isAuthenticated } = useAuth();
  const canRead = hasPermission(user, "users.read");
  const canManage = hasPermission(user, "users.manage");
  const list = trpc.users.list.useQuery(undefined, { enabled: canRead });
  const createStaff = trpc.users.createStaff.useMutation();
  const setRoles = trpc.users.setRoles.useMutation();
  const setDisabled = trpc.users.setDisabled.useMutation();
  const resetCredentials = trpc.users.resetCredentials.useMutation();

  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [newRoles, setNewRoles] = useState<StaffRole[]>([]);
  const [createError, setCreateError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [oneTime, setOneTime] = useState<OneTimePassword | null>(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<{ userId: number; roles: StaffRole[] } | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [resetTotp, setResetTotp] = useState(false);
  const [rowMessage, setRowMessage] = useState<{
    userId: number;
    tone: "error" | "ok";
    text: string;
  } | null>(null);

  const newRolesProblem = newRoles.length ? staffRoleSetError(newRoles) : null;
  const canCreate =
    email.trim().length >= 3 &&
    name.trim().length >= 2 &&
    newRoles.length > 0 &&
    !newRolesProblem &&
    !createStaff.isPending;
  const oneTimeRef = useRef<HTMLElement>(null);
  const showPassword = (value: OneTimePassword) => {
    setOneTime(value);
    setCopied(false);
  };
  // كلمة المرور المؤقتة تظهر مرة واحدة أعلى الصفحة؛ على الجوال قد يكون الصف المُعاد تهيئته أسفل بآلاف البكسلات،
  // فتُنقل الشاشة إليها ويُنقل التركيز كي لا تضيع.
  useEffect(() => {
    if (!oneTime || !oneTimeRef.current) return;
    oneTimeRef.current.scrollIntoView?.({ block: "start", behavior: "smooth" });
    oneTimeRef.current.focus({ preventScroll: true });
  }, [oneTime]);

  const submitCreate = async () => {
    if (!canCreate) return;
    setCreateError("");
    try {
      const created = await createStaff.mutateAsync({
        email: email.trim(),
        name: name.trim(),
        roles: newRoles,
      });
      showPassword({
        email: created.email,
        password: created.temporaryPassword,
        reason: "created",
      });
      setEmail("");
      setName("");
      setNewRoles([]);
      setCreateOpen(false);
      await list.refetch();
    } catch (error) {
      setCreateError(errorMessage(error));
    }
  };
  const saveRoles = async () => {
    if (!editing) return;
    const problem = staffRoleSetError(editing.roles);
    if (problem) return setRowMessage({ userId: editing.userId, tone: "error", text: problem });
    try {
      await setRoles.mutateAsync({ userId: editing.userId, roles: editing.roles });
      setRowMessage({
        userId: editing.userId,
        tone: "ok",
        text: "حُفظت الأدوار وأُنهيت جلسات صاحب الحساب؛ يدخل من جديد بأدواره الجديدة.",
      });
      setEditing(null);
      await list.refetch();
    } catch (error) {
      setRowMessage({ userId: editing.userId, tone: "error", text: errorMessage(error) });
    }
  };
  const runConfirmed = async () => {
    if (!confirming) return;
    const { userId, action } = confirming;
    try {
      if (action === "reset") {
        const target = list.data?.find(row => row.id === userId);
        const result = await resetCredentials.mutateAsync({ userId, resetTotp });
        showPassword({
          email: target?.email ?? "",
          password: result.temporaryPassword,
          reason: "reset",
        });
        setRowMessage({
          userId,
          tone: "ok",
          text: `${resetTotp ? "أُعيدت تهيئة كلمة المرور وتطبيق المصادقة، وأُنهيت الجلسات." : "أُعيدت تهيئة كلمة المرور وأُنهيت الجلسات."} كلمة المرور المؤقتة معروضة أعلى الصفحة مرة واحدة فقط.`,
        });
      } else {
        await setDisabled.mutateAsync({ userId, disabled: action === "disable" });
        setRowMessage({
          userId,
          tone: "ok",
          text: action === "disable" ? "عُطّل الحساب وأُنهيت جلساته." : "أُعيد تفعيل الحساب.",
        });
      }
      setConfirming(null);
      setResetTotp(false);
      await list.refetch();
    } catch (error) {
      setConfirming(null);
      setRowMessage({ userId, tone: "error", text: errorMessage(error) });
    }
  };
  const copyPassword = async () => {
    try {
      await navigator.clipboard?.writeText(oneTime?.password ?? "");
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const busy = setRoles.isPending || setDisabled.isPending || resetCredentials.isPending;
  const rows = (list.data ?? []) as StaffRow[];
  const visibleRows =
    showAll || rows.length <= COLLAPSED_ROWS ? rows : rows.slice(0, COLLAPSED_ROWS);

  return (
    <PageShell
      title="إدارة حسابات الموظفين"
      subtitle="أنشئ حسابات الموظفين وامنحهم أدوارهم وعطّلها عند الحاجة. لا تعرض هذه الشاشة أي بيانات طلبات."
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={canRead}
        forbiddenTitle="إدارة الحسابات لمدير النظام فقط"
        forbiddenDetail="حسابك لا يحمل صلاحية إدارة حسابات الموظفين. إن احتجت تعديل أدوارك فاطلبه من مدير النظام."
        home={homePathFor(user)}
      >
        {oneTime && (
          <section
            ref={oneTimeRef}
            tabIndex={-1}
            role="alert"
            aria-label="كلمة المرور المؤقتة"
            data-testid="one-time-password-panel"
            className="mb-6 scroll-mt-4 outline-none focus-visible:ring-4 focus-visible:ring-amber-300 rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 text-amber-950"
          >
            <div className="flex items-start gap-3">
              <KeyRound className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="min-w-0 flex-1">
                <h2 className="font-black">
                  {oneTime.reason === "created"
                    ? "كلمة المرور المؤقتة للحساب الجديد"
                    : "كلمة المرور المؤقتة الجديدة"}
                </h2>
                <p className="mt-1 text-sm leading-6">
                  تظهر مرة واحدة فقط ولن تُعرض مرة أخرى. سلّمها لصاحب الحساب
                  {oneTime.email ? (
                    <>
                      {" "}
                      (<span dir="ltr">{oneTime.email}</span>)
                    </>
                  ) : null}{" "}
                  بقناة آمنة، وسيُطلب منه تغييرها وتسجيل تطبيق المصادقة عند أول دخول.
                </p>
                <p
                  dir="ltr"
                  data-testid="temporary-password"
                  className="mt-3 break-all rounded-xl bg-white p-3 text-center font-mono text-lg font-black tracking-wide"
                >
                  {oneTime.password}
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <button
                    onClick={copyPassword}
                    className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-amber-900 px-4 text-sm font-black text-white"
                  >
                    {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    {copied ? "نُسخت" : "نسخ كلمة المرور"}
                  </button>
                  <button
                    onClick={() => setOneTime(null)}
                    className="min-h-11 rounded-xl border border-amber-300 bg-white px-4 text-sm font-black"
                  >
                    سلّمتها، أخفِها
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {canManage && (
          <>
            <ActionSheet
              open={createOpen}
              onOpenChange={setCreateOpen}
              title="حساب موظف جديد"
              description="أدخل بريد العمل والاسم، ثم اختر الأدوار. تظهر كلمة المرور المؤقتة مرة واحدة بعد الإنشاء."
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-bold text-slate-800">
                  البريد الإلكتروني للعمل
                  <HelpTip k="adminPages.users.email" />
                  <input
                    type="email"
                    dir="ltr"
                    autoComplete="off"
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    className={inputClass}
                  />
                </label>
                <label className="text-sm font-bold text-slate-800">
                  الاسم
                  <HelpTip k="adminPages.users.name" />
                  <input
                    value={name}
                    onChange={event => setName(event.target.value)}
                    className={inputClass}
                  />
                </label>
              </div>
              <p className="mt-4 text-sm font-bold text-slate-800">الأدوار</p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                {AUDITOR_RULE_HINT} ويجوز جمع غيره من الأدوار، وتمنع قواعد فصل الواجبات الشخص نفسه
                من خطوتين متتاليتين في الطلب نفسه.
              </p>
              <RoleCheckboxes
                name="أدوار الحساب الجديد"
                selected={newRoles}
                onChange={setNewRoles}
              />
              {newRolesProblem && (
                <p role="alert" className="mt-3 text-sm font-bold text-rose-700">
                  {newRolesProblem}
                </p>
              )}
              <button
                onClick={submitCreate}
                disabled={!canCreate}
                className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-6 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {createStaff.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UserPlus className="h-4 w-4" />
                )}
                إنشاء الحساب
              </button>
              {createError && (
                <p role="alert" className="mt-3 text-sm font-bold text-rose-700">
                  {createError}
                </p>
              )}
            </ActionSheet>
            <ActionBar label="إضافة مستخدم" onAction={() => setCreateOpen(true)} />
          </>
        )}

        <section className="pb-28">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-brand-800" />
            <h2 className="text-lg font-black">حسابات الموظفين</h2>
          </div>
          {list.isLoading ? (
            <Loader2 className="mt-8 h-7 w-7 animate-spin text-brand-700" />
          ) : list.error ? (
            <p
              role="alert"
              className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-800"
            >
              {list.error.message}
            </p>
          ) : rows.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
              لا توجد حسابات موظفين بعد.
            </p>
          ) : (
            <div className="mt-4 grid gap-3">
              {visibleRows.map(row => {
                const self = row.id === user?.id;
                const isEditing = editing?.userId === row.id;
                // القاعدة 6: حساب أعاد المدير تسجيل تطبيقه لا يُرفع إلى أدوار ذات صلاحيات من هنا (الخادم يرفض أيضًا).
                const editProblem =
                  isEditing && editing.roles.length
                    ? (staffRoleSetError(editing.roles) ??
                      (row.totpResetByAdmin && !soleAdminMayResetTotp(editing.roles)
                        ? ELEVATION_AFTER_TOTP_RESET_HINT
                        : null))
                    : null;
                const isConfirming = confirming?.userId === row.id;
                const editor = isEditing ? (
                  <div className="mt-3 rounded-xl border border-brand-200 bg-brand-50/50 p-3">
                    <p className="text-sm font-black">تعديل الأدوار</p>
                    <p className="mt-1 text-xs text-slate-500">{AUDITOR_RULE_HINT}</p>
                    <RoleCheckboxes
                      name={`أدوار ${row.name ?? ""}`}
                      selected={editing.roles}
                      onChange={roles => setEditing({ userId: row.id, roles })}
                      disabled={setRoles.isPending}
                      locked={self ? ["system_admin"] : []}
                    />
                    {(editProblem || editing.roles.length === 0) && (
                      <p role="alert" className="mt-2 text-sm font-bold text-rose-700">
                        {editProblem ?? "اختر دورًا واحدًا على الأقل."}
                      </p>
                    )}
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <button
                        onClick={saveRoles}
                        disabled={busy || editing.roles.length === 0 || Boolean(editProblem)}
                        className="min-h-11 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
                      >
                        حفظ الأدوار
                      </button>
                      <button
                        onClick={() => setEditing(null)}
                        className="min-h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                ) : null;
                const editButton = (
                  <button
                    onClick={() => {
                      setRowMessage(null);
                      setConfirming(null);
                      setEditing({
                        userId: row.id,
                        roles: row.roles.filter((role): role is StaffRole =>
                          (STAFF_ROLES as readonly string[]).includes(role)
                        ),
                      });
                    }}
                    className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold"
                  >
                    تعديل الأدوار
                  </button>
                );
                return (
                  <article
                    key={row.id}
                    aria-label={`حساب ${row.name ?? row.email ?? ""}`}
                    className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-black">
                          {row.name ?? "بلا اسم"}
                          {self && (
                            <span className="mr-2 text-xs font-bold text-brand-700">(حسابك)</span>
                          )}
                        </p>
                        <p dir="ltr" className="mt-0.5 break-all text-right text-xs text-slate-500">
                          {row.email ?? "بلا بريد"}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-3 py-1 text-xs font-black ${row.disabled ? "bg-rose-100 text-rose-800" : "bg-brand-100 text-brand-800"}`}
                      >
                        {row.disabled ? "معطّل" : "نشط"}
                      </span>
                    </div>
                    <RoleChips roles={row.roles} />
                    <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
                      <span>
                        {row.mustChangePassword
                          ? "بانتظار تغيير كلمة المرور المؤقتة"
                          : "كلمة المرور مغيّرة"}
                      </span>
                      <span className="flex items-center gap-1">
                        {row.totpEnrolled ? (
                          <ShieldCheck className="h-3.5 w-3.5 text-brand-700" />
                        ) : null}
                        {row.totpEnrolled ? "تطبيق المصادقة مسجل" : "تطبيق المصادقة غير مسجل"}
                      </span>
                    </p>
                    {canManage &&
                      (self ? (
                        <>
                          <p
                            data-testid="self-roles-note"
                            className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"
                          >
                            {SELF_ROLES_NOTE}
                          </p>
                          {isEditing ? (
                            editor
                          ) : (
                            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                              {editButton}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          {isEditing ? (
                            editor
                          ) : isConfirming ? (
                            <div
                              role="alertdialog"
                              aria-label="تأكيد الإجراء"
                              className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
                            >
                              <p className="text-sm font-black">
                                {confirming.action === "disable"
                                  ? "تأكيد تعطيل الحساب"
                                  : confirming.action === "enable"
                                    ? "تأكيد إعادة تفعيل الحساب"
                                    : "تأكيد إعادة تهيئة بيانات الدخول"}
                              </p>
                              <p className="mt-1 text-xs leading-5">
                                {confirming.action === "disable"
                                  ? "لن يستطيع صاحب الحساب الدخول، وتُنهى جلساته فورًا."
                                  : confirming.action === "enable"
                                    ? "سيستطيع صاحب الحساب الدخول من جديد بأدواره الحالية."
                                    : "تُلغى كلمة المرور الحالية وتُنهى الجلسات، وتظهر كلمة مرور مؤقتة جديدة مرة واحدة."}
                              </p>
                              {confirming.action === "reset" &&
                                (soleAdminMayResetTotp(row.roles) ? (
                                  <label className="mt-2 flex min-h-11 items-center gap-3 text-sm font-bold">
                                    <input
                                      type="checkbox"
                                      className="h-5 w-5 accent-amber-800"
                                      checked={resetTotp}
                                      onChange={event => setResetTotp(event.target.checked)}
                                    />
                                    إعادة تسجيل تطبيق المصادقة أيضًا (عند فقد الجوال)
                                    <HelpTip k="adminPages.users.resetTotp" />
                                  </label>
                                ) : (
                                  <p
                                    data-testid="totp-reset-unavailable"
                                    className="mt-2 rounded-lg bg-white/70 p-2 text-xs leading-5"
                                  >
                                    يبقى تطبيق المصادقة المسجل شرطًا للدخول. إعادة تسجيله لحساب بهذه
                                    الأدوار يتولاها مشغّل الخادم بعد التحقق من هوية صاحبه، لا مدير
                                    النظام وحده.
                                  </p>
                                ))}
                              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                                <button
                                  onClick={runConfirmed}
                                  disabled={busy}
                                  className="min-h-11 rounded-xl bg-amber-900 px-4 text-sm font-black text-white disabled:opacity-50"
                                >
                                  {busy ? "جارٍ التنفيذ…" : "تأكيد"}
                                </button>
                                <button
                                  onClick={() => {
                                    setConfirming(null);
                                    setResetTotp(false);
                                  }}
                                  className="min-h-11 rounded-xl border border-amber-300 bg-white px-4 text-sm font-bold"
                                >
                                  تراجع
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                              {editButton}
                              <button
                                onClick={() => {
                                  setRowMessage(null);
                                  setEditing(null);
                                  setConfirming({
                                    userId: row.id,
                                    action: row.disabled ? "enable" : "disable",
                                  });
                                }}
                                className={`min-h-11 rounded-xl border px-3 text-sm font-bold ${row.disabled ? "border-brand-200 bg-brand-50 text-brand-900" : "border-rose-200 bg-rose-50 text-rose-800"}`}
                              >
                                {row.disabled ? "إعادة التفعيل" : "تعطيل الحساب"}
                              </button>
                              <button
                                onClick={() => {
                                  setRowMessage(null);
                                  setEditing(null);
                                  setResetTotp(false);
                                  setConfirming({ userId: row.id, action: "reset" });
                                }}
                                className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold"
                              >
                                إعادة تهيئة الدخول
                              </button>
                            </div>
                          )}
                        </>
                      ))}
                    {rowMessage?.userId === row.id && (
                      <p
                        role={rowMessage.tone === "error" ? "alert" : "status"}
                        className={`mt-3 rounded-xl p-3 text-sm font-bold ${rowMessage.tone === "error" ? "bg-rose-50 text-rose-800" : "bg-brand-50 text-brand-900"}`}
                      >
                        {rowMessage.text}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
          {rows.length > COLLAPSED_ROWS && (
            <button
              type="button"
              onClick={() => setShowAll(value => !value)}
              aria-expanded={showAll}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700"
            >
              <ChevronDown className={`h-4 w-4 ${showAll ? "rotate-180" : ""}`} />
              {showAll ? "طيّ القائمة" : `عرض كل الحسابات (${rows.length})`}
            </button>
          )}
        </section>
      </AccessGate>
    </PageShell>
  );
}
