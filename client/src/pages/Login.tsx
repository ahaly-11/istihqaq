import { homePathFor, isStaffPath, safeNextPath } from "@/const";
import { PrivacyLink } from "@/components/PrivacyLink";
import { trpc } from "@/lib/trpc";
import {
  Check,
  ChevronRight,
  Copy,
  KeyRound,
  Loader2,
  ShieldCheck,
  Smartphone,
  UserRound,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { BrandMark } from "@/components/BrandMark";
import { useOrganization } from "@/hooks/useOrganization";

type Mode = "applicant" | "staff";
const PASSWORD_MIN_LENGTH = 12;

/**
 * قفل متزامن يمنع إطلاق إجرائين حساسين معًا (نقرتان سريعتان أو Enter مع زر): الخادم يرفض دفعة tRPC
 * تجمع إجراء دخول مع غيره، ويحتسب كل محاولة. القفل يُضبط قبل أي await فلا تسبقه نقرة ثانية.
 */
function useSingleFlight() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const run = async (task: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await task();
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return { run, pending };
}

/** أرقام عربية/فارسية إلى لاتينية، ثم حذف كل ما ليس رقمًا. */
export function digitsOnly(value: string): string {
  return value
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, "");
}

const inputClass =
  "h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-900 outline-none transition focus:border-brand-600 focus:ring-4 focus:ring-brand-100 disabled:opacity-60";
const codeClass =
  "h-14 w-full rounded-xl border border-slate-200 bg-white px-4 text-center font-mono text-2xl tracking-[0.4em] text-slate-900 outline-none transition focus:border-brand-600 focus:ring-4 focus:ring-brand-100";
const primaryClass =
  "flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-5 text-base font-black text-white transition hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-50";
const linkClass =
  "text-sm font-bold text-brand-800 underline underline-offset-4 disabled:text-slate-400 disabled:no-underline";

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-black text-slate-800">
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs leading-5 text-slate-500">{hint}</p> : null}
    </div>
  );
}

function ErrorText({ message }: { message?: string | null }) {
  return message ? (
    <p
      role="alert"
      className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-800"
    >
      {message}
    </p>
  ) : null;
}

function ApplicantSignIn({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(0);
  const requestOtp = trpc.auth.requestOtp.useMutation();
  const verifyOtp = trpc.auth.verifyOtp.useMutation();
  const flight = useSingleFlight();

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => setSecondsLeft(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const send = () =>
    flight.run(async () => {
      verifyOtp.reset();
      const result = await requestOtp.mutateAsync({ phone }).catch(() => null);
      if (!result) return;
      setSentTo(result.phone);
      setSecondsLeft(result.resendAfterSeconds);
      setCode("");
      setStep("code");
    });
  const verify = () =>
    flight.run(async () => {
      const result = await verifyOtp
        .mutateAsync({
          phone: sentTo || phone,
          code,
          ...(name.trim() ? { name: name.trim() } : {}),
        })
        .catch(() => null);
      if (result) await onSignedIn();
    });

  if (step === "phone") {
    return (
      <form
        className="space-y-5"
        onSubmit={event => {
          event.preventDefault();
          void send();
        }}
      >
        <Field
          id="applicant-phone"
          label="رقم الجوال"
          hint="سنرسل إليه رسالة نصية فيها رمز من 6 أرقام. لا تحتاج إلى كلمة مرور."
        >
          <input
            id="applicant-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            dir="ltr"
            placeholder="05XXXXXXXX"
            value={phone}
            onChange={event => setPhone(event.target.value)}
            className={`${inputClass} text-left`}
            required
          />
        </Field>
        <ErrorText message={requestOtp.error?.message} />
        <button
          type="submit"
          disabled={flight.pending || phone.trim().length === 0}
          className={primaryClass}
        >
          {requestOtp.isPending ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <Smartphone className="h-5 w-5" />
          )}
          إرسال رمز التحقق
        </button>
      </form>
    );
  }

  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, "0");
  return (
    <form
      className="space-y-5"
      onSubmit={event => {
        event.preventDefault();
        void verify();
      }}
    >
      <p className="rounded-xl bg-brand-50 px-4 py-3 text-sm leading-6 text-brand-950">
        أرسلنا رمز التحقق إلى{" "}
        <span dir="ltr" className="font-black">
          {sentTo}
        </span>
        . صلاحيته 5 دقائق.
      </p>
      <Field id="applicant-code" label="رمز التحقق">
        <input
          id="applicant-code"
          value={code}
          onChange={event => setCode(digitsOnly(event.target.value).slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          dir="ltr"
          placeholder="••••••"
          className={codeClass}
          autoFocus
        />
      </Field>
      <Field
        id="applicant-name"
        label="اسمك (اختياري)"
        hint="يُحفظ إن كان هذا أول دخول لك، ليعرف فريق الدعم من يخاطب."
      >
        <input
          id="applicant-name"
          value={name}
          onChange={event => setName(event.target.value)}
          autoComplete="name"
          maxLength={120}
          className={inputClass}
        />
      </Field>
      <ErrorText message={verifyOtp.error?.message ?? requestOtp.error?.message} />
      <button type="submit" disabled={flight.pending || code.length !== 6} className={primaryClass}>
        {verifyOtp.isPending ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : (
          <ShieldCheck className="h-5 w-5" />
        )}
        تأكيد الدخول
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => void send()}
          disabled={secondsLeft > 0 || flight.pending}
          className={linkClass}
        >
          {secondsLeft > 0 ? `إعادة الإرسال بعد ${minutes}:${seconds}` : "إعادة إرسال الرمز"}
        </button>
        <button
          type="button"
          onClick={() => {
            setStep("phone");
            setCode("");
            verifyOtp.reset();
            requestOtp.reset();
          }}
          disabled={flight.pending}
          className="text-sm font-bold text-slate-600 disabled:opacity-50"
        >
          تغيير الرقم
        </button>
      </div>
    </form>
  );
}

type Enrollment = { qrDataUrl: string; manualSecret: string };

function StaffSignIn({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [step, setStep] = useState<"credentials" | "totp" | "enroll" | "change_password">(
    "credentials"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingToken, setPendingToken] = useState("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [localError, setLocalError] = useState("");
  const [copied, setCopied] = useState(false);
  const staffLogin = trpc.auth.staffLogin.useMutation();
  const staffVerifyTotp = trpc.auth.staffVerifyTotp.useMutation();
  const completePasswordChange = trpc.auth.completePasswordChange.useMutation();
  const flight = useSingleFlight();

  const restart = () => {
    setStep("credentials");
    setPendingToken("");
    setEnrollment(null);
    setCode("");
    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setLocalError("");
    staffLogin.reset();
    staffVerifyTotp.reset();
    completePasswordChange.reset();
  };
  const signIn = () =>
    flight.run(async () => {
      const result = await staffLogin.mutateAsync({ email, password }).catch(() => null);
      if (!result) return;
      setPassword("");
      setPendingToken(result.pendingToken);
      setCode("");
      if (result.next === "enroll_totp") {
        setEnrollment({ qrDataUrl: result.qrDataUrl, manualSecret: result.manualSecret });
        setStep("enroll");
      } else setStep("totp");
    });
  const verify = () =>
    flight.run(async () => {
      const result = await staffVerifyTotp.mutateAsync({ pendingToken, code }).catch(() => null);
      if (!result) return;
      if (result.next === "change_password") {
        setPendingToken(result.pendingToken);
        setStep("change_password");
        return;
      }
      await onSignedIn();
    });
  const changePassword = () =>
    flight.run(async () => {
      setLocalError("");
      if (Array.from(newPassword).length < PASSWORD_MIN_LENGTH)
        return setLocalError(`كلمة المرور يجب ألا تقل عن ${PASSWORD_MIN_LENGTH} حرفًا.`);
      if (newPassword !== confirmPassword) return setLocalError("كلمتا المرور غير متطابقتين.");
      const result = await completePasswordChange
        .mutateAsync({ pendingToken, newPassword })
        .catch(() => null);
      if (result) await onSignedIn();
    });
  const copySecret = async () => {
    try {
      await navigator.clipboard?.writeText(enrollment?.manualSecret.replace(/\s/g, "") ?? "");
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  if (step === "credentials") {
    return (
      <form
        className="space-y-5"
        onSubmit={event => {
          event.preventDefault();
          void signIn();
        }}
      >
        <Field id="staff-email" label="البريد الإلكتروني">
          <input
            id="staff-email"
            type="email"
            inputMode="email"
            autoComplete="username"
            dir="ltr"
            value={email}
            onChange={event => setEmail(event.target.value)}
            className={`${inputClass} text-left`}
            required
          />
        </Field>
        <Field id="staff-password" label="كلمة المرور">
          <input
            id="staff-password"
            type="password"
            autoComplete="current-password"
            dir="ltr"
            value={password}
            onChange={event => setPassword(event.target.value)}
            className={`${inputClass} text-left`}
            required
          />
        </Field>
        <ErrorText message={staffLogin.error?.message} />
        <button
          type="submit"
          disabled={flight.pending || !email.trim() || !password}
          className={primaryClass}
        >
          {staffLogin.isPending ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <KeyRound className="h-5 w-5" />
          )}
          متابعة
        </button>
      </form>
    );
  }

  if (step === "change_password") {
    return (
      <form
        className="space-y-5"
        onSubmit={event => {
          event.preventDefault();
          void changePassword();
        }}
      >
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
          كلمة المرور الحالية مؤقتة. اختر كلمة مرور جديدة قبل الدخول؛ لن تُستخدم المؤقتة بعد الآن.
        </p>
        <Field
          id="staff-new-password"
          label="كلمة المرور الجديدة"
          hint={`${PASSWORD_MIN_LENGTH} حرفًا على الأقل. عبارة طويلة يسهل تذكرها أفضل من كلمة قصيرة معقدة.`}
        >
          <input
            id="staff-new-password"
            type="password"
            autoComplete="new-password"
            dir="ltr"
            value={newPassword}
            onChange={event => setNewPassword(event.target.value)}
            className={`${inputClass} text-left`}
            required
          />
        </Field>
        <Field id="staff-confirm-password" label="تأكيد كلمة المرور">
          <input
            id="staff-confirm-password"
            type="password"
            autoComplete="new-password"
            dir="ltr"
            value={confirmPassword}
            onChange={event => setConfirmPassword(event.target.value)}
            className={`${inputClass} text-left`}
            required
          />
        </Field>
        <ErrorText message={localError || completePasswordChange.error?.message} />
        <button
          type="submit"
          disabled={flight.pending || !newPassword || !confirmPassword}
          className={primaryClass}
        >
          {completePasswordChange.isPending ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <ShieldCheck className="h-5 w-5" />
          )}
          حفظ كلمة المرور والدخول
        </button>
        <button
          type="button"
          onClick={restart}
          disabled={flight.pending}
          className="w-full text-sm font-bold text-slate-600 disabled:opacity-50"
        >
          البدء من جديد
        </button>
      </form>
    );
  }

  return (
    <form
      className="space-y-5"
      onSubmit={event => {
        event.preventDefault();
        void verify();
      }}
    >
      {step === "enroll" && enrollment ? (
        <section
          aria-labelledby="enroll-title"
          className="space-y-4 rounded-2xl border border-brand-200 bg-brand-50/60 p-4"
        >
          <h2 id="enroll-title" className="text-base font-black text-brand-950">
            فعّل التحقق الثنائي
          </h2>
          <ol className="list-decimal space-y-1 pr-5 text-sm leading-6 text-slate-700">
            <li>افتح تطبيق مصادقة مثل Google Authenticator أو Microsoft Authenticator.</li>
            <li>امسح الرمز أدناه، أو أدخل المفتاح يدويًا.</li>
            <li>اكتب الرمز المكون من 6 أرقام الذي يظهر في التطبيق.</li>
          </ol>
          <img
            src={enrollment.qrDataUrl}
            alt="رمز QR لإضافة الحساب إلى تطبيق المصادقة"
            width={200}
            height={200}
            className="mx-auto h-48 w-48 rounded-xl bg-white p-2"
          />
          <div className="space-y-2">
            <p className="text-xs font-black text-slate-600">المفتاح اليدوي</p>
            <div className="flex items-center gap-2">
              <code
                dir="ltr"
                data-testid="manual-secret"
                className="min-w-0 flex-1 select-all break-all rounded-xl bg-white px-3 py-2 text-left font-mono text-sm text-slate-900"
              >
                {enrollment.manualSecret}
              </code>
              <button
                type="button"
                onClick={() => void copySecret()}
                aria-label="نسخ المفتاح"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700"
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <p className="rounded-xl bg-brand-50 px-4 py-3 text-sm leading-6 text-brand-950">
          أدخل الرمز الحالي من تطبيق المصادقة على جوالك.
        </p>
      )}
      <Field id="staff-totp" label="رمز تطبيق المصادقة">
        <input
          id="staff-totp"
          value={code}
          onChange={event => setCode(digitsOnly(event.target.value).slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          dir="ltr"
          placeholder="••••••"
          className={codeClass}
        />
      </Field>
      <ErrorText message={staffVerifyTotp.error?.message} />
      <button type="submit" disabled={flight.pending || code.length !== 6} className={primaryClass}>
        {staffVerifyTotp.isPending ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : (
          <ShieldCheck className="h-5 w-5" />
        )}
        {step === "enroll" ? "تفعيل والدخول" : "تحقق ودخول"}
      </button>
      <button
        type="button"
        onClick={restart}
        disabled={flight.pending}
        className="w-full text-sm font-bold text-slate-600 disabled:opacity-50"
      >
        البدء من جديد
      </button>
    </form>
  );
}

export default function Login() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const org = useOrganization();
  const next = useMemo(() => safeNextPath(new URLSearchParams(search).get("next"), ""), [search]);
  const [mode, setMode] = useState<Mode>(() => (isStaffPath(next) ? "staff" : "applicant"));
  const utils = trpc.useUtils();
  const me = trpc.auth.me.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });

  // بعد الدخول (أو لمن دخل مسبقًا) ننتقل مرة واحدة إلى next إن كان مسارًا داخليًا آمنًا، وإلا إلى صفحة صلاحياته.
  const redirected = useRef(false);
  useEffect(() => {
    if (!me.data || redirected.current) return;
    redirected.current = true;
    setLocation(next || homePathFor(me.data));
  }, [me.data, next, setLocation]);

  const onSignedIn = async () => {
    await utils.invalidate();
  };
  const tabClass = (active: boolean) =>
    `flex h-12 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-black transition ${active ? "bg-white text-brand-900 shadow-sm" : "text-slate-600"}`;

  return (
    <div dir="rtl" className="min-h-screen bg-surface pb-12 text-slate-900">
      <header className="container flex h-20 items-center justify-between">
        <button
          onClick={() => setLocation("/")}
          aria-label={`${org.shortNameAr} — الصفحة الرئيسية`}
          className="flex min-h-11 items-center gap-3"
        >
          <BrandMark />
        </button>
        <button
          onClick={() => setLocation("/")}
          className="-mx-2 flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-bold text-slate-600"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
          الرئيسية
        </button>
      </header>
      <main className="mx-auto w-full max-w-md px-4">
        <h1 className="text-2xl font-black sm:text-3xl">تسجيل الدخول</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          اختر نوع حسابك. المتقدم يدخل برقم جواله، والموظف ببريده وكلمة المرور ثم رمز تطبيق
          المصادقة.
        </p>
        <div
          role="tablist"
          aria-label="نوع الحساب"
          className="mt-6 flex gap-1 rounded-2xl bg-slate-100 p-1"
        >
          <button
            type="button"
            role="tab"
            id="tab-applicant"
            aria-controls="panel-applicant"
            aria-selected={mode === "applicant"}
            onClick={() => setMode("applicant")}
            className={tabClass(mode === "applicant")}
          >
            <UserRound className="h-4 w-4" />
            مقدم الطلب
          </button>
          <button
            type="button"
            role="tab"
            id="tab-staff"
            aria-controls="panel-staff"
            aria-selected={mode === "staff"}
            onClick={() => setMode("staff")}
            className={tabClass(mode === "staff")}
          >
            <KeyRound className="h-4 w-4" />
            موظف
          </button>
        </div>
        <section
          role="tabpanel"
          id={`panel-${mode}`}
          aria-labelledby={`tab-${mode}`}
          className="mt-4 rounded-[2rem] border border-slate-200 bg-white p-5 shadow-sm sm:p-7"
        >
          {me.isLoading ? (
            <Loader2
              aria-label="جارٍ التحقق من الجلسة"
              className="mx-auto h-6 w-6 animate-spin text-brand-700"
            />
          ) : mode === "applicant" ? (
            <ApplicantSignIn key="applicant" onSignedIn={onSignedIn} />
          ) : (
            <StaffSignIn key="staff" onSignedIn={onSignedIn} />
          )}
        </section>
        <p className="mt-6 text-center text-xs leading-5 text-slate-500">
          تنتهي الجلسة تلقائيًا بعد مدة محددة، وجلسة الموظف أقصر. يمكنك الخروج في أي وقت.
        </p>
        <PrivacyLink className="w-full justify-center" />
      </main>
    </div>
  );
}
