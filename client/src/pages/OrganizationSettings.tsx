import React, { useMemo, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { ActionBar } from "@/components/workflow";
import { HelpTip } from "@/components/HelpTip";
import { homePathFor } from "@/const";
import { useOrganization } from "@/hooks/useOrganization";
import { newIdempotencyKey } from "@/lib/support";
import { trpc } from "@/lib/trpc";
import {
  organizationTermsSchema,
  resolveOrganizationTerms,
  type OrganizationTerms,
} from "@shared/organization";
import { ROLES, ROLE_LABELS_AR, hasPermission, type Role } from "@shared/permissions";
import { AccessGate, PageShell } from "./UsersManagement";

// أُلغي حقل «تسمية التصويت»؛ يبقى اسم اللجنة ويظهر في كل صفحات اللجنة وفي القائمة.
type FormState = { roles: Partial<Record<Role, string>>; committeeAr: string };

const field =
  "mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-950";

function initialForm(terms: OrganizationTerms | undefined): FormState {
  return { roles: { ...terms?.roles }, committeeAr: terms?.committeeAr ?? "" };
}

/** الحقول الفارغة تعني الاحتياط المحايد، فلا تُرسل. */
export function termsFromForm(form: FormState): OrganizationTerms {
  const roles = Object.fromEntries(
    ROLES.flatMap(role => {
      const value = (form.roles[role] ?? "").trim();
      return value ? [[role, value]] : [];
    })
  );
  const committeeAr = form.committeeAr.trim();
  return {
    ...(Object.keys(roles).length ? { roles } : {}),
    ...(committeeAr ? { committeeAr } : {}),
  };
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 border-b border-slate-100 py-2 last:border-0">
      <dt className="text-xs font-bold text-slate-600">{label}</dt>
      <dd className="min-w-0 break-words text-sm font-bold text-slate-950">
        {value || "غير محدد"}
      </dd>
    </div>
  );
}

/**
 * إعدادات الجهة (/admin/organization): تحرير مصطلحات العرض (تسميات الأدوار واسم اللجنة) بـ organization.updateTerms،
 * وملخص هوية الجهة للقراءة فقط (تغييرها بتعديل ملف الهوية على يد المشغّل). التسميات للعرض فقط ولا تغيّر صلاحية ولا قاعدة.
 */
export default function OrganizationSettings() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasPermission(user, "organization.manage");
  const org = useOrganization();
  const utils = trpc.useUtils();
  const [form, setForm] = useState<FormState>(() => initialForm(org.terms));
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const keyRef = useRef(newIdempotencyKey());
  const save = trpc.organization.updateTerms.useMutation({
    onSuccess: async () => {
      setSaved(true);
      keyRef.current = newIdempotencyKey();
      await utils.organization.profile.invalidate();
    },
  });
  const terms = useMemo(() => termsFromForm(form), [form]);
  const parsed = useMemo(() => organizationTermsSchema.safeParse(terms), [terms]);
  const issue = parsed.success ? null : parsed.error.issues[0];
  const message = issue ? issue.message : null;
  const defaults = resolveOrganizationTerms(undefined);
  const edit = (change: (current: FormState) => FormState) => {
    setForm(change);
    setSaved(false);
    setChecked(false);
    keyRef.current = newIdempotencyKey();
  };
  const submit = () => {
    if (!parsed.success) {
      setChecked(true);
      return;
    }
    save.mutate({ terms: parsed.data, idempotencyKey: keyRef.current });
  };
  const invalid = (name: string) => (checked && issue?.path.join(".") === name ? true : undefined);

  return (
    <PageShell title="إعدادات الجهة" subtitle="المصطلحات التي تظهر لموظفيك، وملخص هوية الجهة.">
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="هذه الصفحة لمن يدير مصطلحات الجهة"
        forbiddenDetail="لا يحمل حسابك صلاحية إدارة مصطلحات المؤسسة."
        home={homePathFor(user)}
      >
        <div className="space-y-5 pb-44">
          <section
            aria-label="مصطلحات الجهة"
            className="rounded-2xl border border-slate-200 bg-white p-4"
          >
            <h2 className="font-black text-slate-950">المصطلحات</h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              تسميات عرض فقط: لا تغيّر أي صلاحية ولا قاعدة. اترك الحقل فارغًا لتبقى التسمية المعتادة.
            </p>
            <fieldset className="mt-3">
              <legend className="text-sm font-black text-slate-900">
                أسماء الأدوار
                <HelpTip k="adminPages.organization.roleNames" />
              </legend>
              {ROLES.map(role => (
                <label key={role} className="mt-3 block text-xs font-bold text-slate-700">
                  {`اسم دور ${ROLE_LABELS_AR[role]}`}
                  <HelpTip k="adminPages.organization.roleName" />
                  <input
                    aria-label={`اسم دور ${ROLE_LABELS_AR[role]}`}
                    value={form.roles[role] ?? ""}
                    placeholder={ROLE_LABELS_AR[role]}
                    maxLength={60}
                    onChange={event =>
                      edit(current => ({
                        ...current,
                        roles: { ...current.roles, [role]: event.target.value },
                      }))
                    }
                    className={field}
                    aria-invalid={invalid(`roles.${role}`)}
                  />
                </label>
              ))}
            </fieldset>
            <label className="mt-4 block text-xs font-bold text-slate-700">
              اسم اللجنة
              <HelpTip k="adminPages.organization.committeeName" />
              <input
                aria-label="اسم اللجنة"
                value={form.committeeAr}
                placeholder={defaults.committeeAr}
                maxLength={60}
                onChange={event =>
                  edit(current => ({ ...current, committeeAr: event.target.value }))
                }
                className={field}
                aria-invalid={invalid("committeeAr")}
              />
            </label>
            {checked && message && (
              <p role="alert" className="mt-3 text-sm font-black text-rose-800">
                {message}
              </p>
            )}
            {save.error && (
              <p role="alert" className="mt-3 text-sm font-black text-rose-800">
                {save.error.message}
              </p>
            )}
            {saved && (
              <p role="status" className="mt-3 text-sm font-black text-brand-900">
                حُفظت المصطلحات وتظهر الآن في الشاشات.
              </p>
            )}
          </section>

          <section
            aria-label="هوية الجهة"
            className="rounded-2xl border border-slate-200 bg-white p-4"
          >
            <h2 className="font-black text-slate-950">هوية الجهة</h2>
            <p role="note" className="mt-1 text-xs leading-5 text-slate-600">
              للقراءة فقط: تغيير الهوية (الاسم والشعار والألوان وبيانات التواصل والترخيص) يتم بتعديل
              ملف الهوية على يد المشغّل.
            </p>
            {org.logos.square && (
              <img
                src={org.logos.square}
                alt={`شعار ${org.shortNameAr}`}
                className="mt-3 h-16 w-16 rounded-xl border border-slate-200 object-contain"
              />
            )}
            <dl className="mt-3">
              <Row label="اسم الجهة" value={org.nameAr} />
              <Row label="الاسم المختصر" value={org.shortNameAr} />
              <Row label="البريد" value={org.contact.email} />
              <Row label="الهاتف" value={org.contact.phone} />
              <Row label="المنطقة" value={org.contact.regionAr} />
              <Row label="جهة الترخيص" value={org.license.authorityAr} />
              <Row label="رقم الترخيص" value={org.license.number} />
              <Row label="تاريخ الترخيص" value={org.license.dateHijri} />
            </dl>
            <ul aria-label="ألوان الجهة" className="mt-3 flex flex-wrap gap-2">
              {(["primary", "accent", "surface", "text", "action"] as const).map(key => (
                <li
                  key={key}
                  className="flex min-h-11 items-center gap-2 text-xs font-bold text-slate-700"
                >
                  <span
                    aria-hidden
                    className="h-6 w-6 rounded-full border border-slate-300"
                    style={{ backgroundColor: org.colors[key] }}
                  />
                  <bdi dir="ltr" className="tabular-nums">
                    {org.colors[key]}
                  </bdi>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <ActionBar
          label="حفظ المصطلحات"
          onAction={submit}
          busy={save.isPending}
          missing={checked && message ? [message] : []}
        />
      </AccessGate>
    </PageShell>
  );
}
