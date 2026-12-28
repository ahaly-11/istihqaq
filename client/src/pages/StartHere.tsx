import React, { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { CheckCircle2, Circle, Lock } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { trpc } from "@/lib/trpc";
import { NEUTRAL_ORGANIZATION, useOrganization } from "@/hooks/useOrganization";
import { hasPermission, ROLE_LABELS_AR, type Permission } from "@shared/permissions";
import { AccessGate, PageShell } from "./UsersManagement";

/**
 * «ابدأ هنا»: صفحة يبدأ منها مدير الجهة حين يستلم المنصة، بلا شرح من أحد.
 * - سبع خطوات بترتيب ثابت، ويعلّم النظام ما أُنجز منها بنفسه حيث يملك الزائر صلاحية قراءته؛ وما لا يملكه يسمّي الدور الذي يقوم به.
 * - سؤال «كم شخصًا سيعمل على النظام؟» يقترح توزيع الأدوار والإعدادات، ويشرح مسبقًا ما لا يقوم به الشخص نفسه. لا يغيّر أي قاعدة:
 *   قواعد منع تعارض المصلحة في server/domain/separationOfDuties.ts كما هي، والاستثناءات المعلنة في server/domain/sodExceptions.ts.
 * اختيار حجم الفريق يُحفظ في متصفح الزائر وحده (راحة عرض، لا بيانات).
 */

export const START_HERE_PERMISSIONS: readonly Permission[] = [
  "policy.edit",
  "users.manage",
  "organization.manage",
  "policy.publish",
];

/** done/todo: يعرفه النظام. check: لا يعرفه النظام فيتحقق منه الزائر. owner: لا يملك الزائر صلاحية رؤيته فيُسمّى من يقوم به. */
type StepStatus = "done" | "todo" | "check" | "owner";
type Step = {
  key: string;
  title: string;
  why: string;
  path: string;
  status: StepStatus;
  owner: string;
};

const roleName = (role: keyof typeof ROLE_LABELS_AR) => ROLE_LABELS_AR[role];

export const TEAM_SIZES = ["one", "two", "small", "full"] as const;
export type TeamSize = (typeof TEAM_SIZES)[number];
const TEAM_SIZE_LABELS_AR: Readonly<Record<TeamSize, string>> = {
  one: "شخص واحد",
  two: "شخصان",
  small: "من 3 إلى 5",
  full: "6 فأكثر",
};
const TEAM_SIZE_KEY = "start-here-team-size";

/** التوزيع المقترح لكل حجم فريق: من يقوم بماذا، والإعدادات المناسبة. */
export const TEAM_PLANS_AR: Readonly<
  Record<TeamSize, { people: string[]; settings: string[]; note?: string }>
> = {
  one: {
    people: [
      `يستطيع شخص واحد أن يُعدّ البرامج وينشرها، ويجرب التقديم (${roleName("policy_officer")} و${roleName("approval_authority")} و${roleName("system_admin")}).`,
    ],
    settings: ["النشر ممن كتب النسخة يُقبل استثناءً معلنًا حين لا يوجد ناشر آخر، ويُسجَّل."],
    note: "لا يكفي شخص واحد لإكمال طلب حتى اعتماد مبلغه: من يقترح المبلغ لا يعتمده. أضف شخصًا ثانيًا قبل استقبال الطلبات.",
  },
  two: {
    people: [
      `الشخص الأول: ${roleName("policy_officer")} و${roleName("researcher")} — يكتب البرامج، ويدرس الطلبات، ويقترح المبلغ.`,
      `الشخص الثاني: ${roleName("approval_authority")} و${roleName("committee_chair")} و${roleName("committee_member")} — ينشر البرامج، ويصوّت، ويسجل القرار، ويعتمد المبلغ.`,
      `ويحمل أحدهما دور «${roleName("system_admin")}» لإدارة الحسابات.`,
    ],
    settings: [
      "أطفئ «اعتماد مزدوج» في كل برنامج، فالاعتمادان يحتاجان شخصين غير مقترح المبلغ.",
      "اجعل عضوية اللجنة للشخص الثاني وحده؛ فمن درس الطلب لا يصوّت عليه، والنصاب أكثر من نصف الأعضاء.",
      "اعتماد الشخص الثاني لمبلغ راجعه أو صوّت عليه يُقبل استثناءً معلنًا لعدم وجود غيره، ويظهر في سجل التدقيق.",
    ],
    note: `أضف شخصًا ثالثًا بدور «${roleName("approval_authority")}» (عضو مجلس إدارة مثلًا) قبل استقبال الطلبات: من سجّل القرار لا يراجع الاعتراض عليه، فيبقى الاعتراض معلقًا بلا مراجع.`,
  },
  small: {
    people: [
      `${roleName("researcher")}: شخص أو أكثر يدرس الطلبات ويقترح المبالغ.`,
      `${roleName("policy_officer")}: يكتب البرامج ويجيب عن أسئلة الباحثين.`,
      `${roleName("committee_chair")} وعضوان على الأقل.`,
      `${roleName("approval_authority")}: ينشر البرامج ويعتمد المبالغ.`,
    ],
    settings: [
      "«اعتماد مزدوج» ممكن إذا وُجد شخصان غير مقترح المبلغ ومراجعه؛ وإلا فأطفئه.",
      "لجنة من ثلاثة أعضاء تكفي للنصاب حتى إذا تنحى أحدهم.",
    ],
  },
  full: {
    people: ["كل دور لشخص مستقل.", "لجنة من ثلاثة أعضاء فأكثر، وصاحبا اعتماد، ومدقق مستقل."],
    settings: [
      "فعّل «اعتماد مزدوج» للبرامج ذات المبالغ الكبيرة.",
      "لا يُحتاج إلى أي استثناء؛ وكل قاعدة فصل مهام تُطبَّق كاملة.",
    ],
  },
};

/** ما لا يقوم به الشخص نفسه أبدًا (قواعد صلبة لا استثناء لها، server/domain/separationOfDuties.ts). */
export const NEVER_SAME_PERSON_AR: readonly string[] = [
  "من يقترح المبلغ لا يعتمده.",
  "الاعتمادان في «الاعتماد المزدوج» من شخصين مختلفين.",
  "من درس الطلب أو أوصى فيه لا يصوّت عليه.",
  "صاحب الطلب، ومن أدخله نيابة عنه، لا يدرسه ولا يقرر فيه ولا يعتمد منفعته.",
  "من سجّل القرار لا يراجع الاعتراض عليه.",
];

/** ما يُقبل من الشخص نفسه استثناءً معلنًا حين لا يوجد شخص آخر يستطيعه (server/domain/sodExceptions.ts). */
export const DECLARED_EXCEPTIONS_AR: readonly string[] = [
  "نشر نسخة برنامج ممن كتبها.",
  "اعتماد المبلغ ممن راجع اقتراحه، أو سجّل القرار، أو صوّت عليه.",
  "مراجعة الاعتراض ممن درس الطلب أو صوّت عليه.",
  "إجابة مسؤول السياسة عن سؤال رفعه بنفسه.",
];

function readTeamSize(): TeamSize | null {
  try {
    const value = localStorage.getItem(TEAM_SIZE_KEY);
    return (TEAM_SIZES as readonly string[]).includes(value ?? "") ? (value as TeamSize) : null;
  } catch {
    return null;
  }
}

function StatusChip({ status, owner }: { status: StepStatus; owner: string }) {
  if (status === "done")
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-black text-brand-900">
        <CheckCircle2 className="h-4 w-4" aria-hidden />
        أُنجز
      </span>
    );
  if (status === "todo")
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-black text-amber-950">
        <Circle className="h-4 w-4" aria-hidden />
        لم يُنجز بعد
      </span>
    );
  if (status === "check")
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
        <Circle className="h-4 w-4" aria-hidden />
        تحقق منها بنفسك
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
      <Lock className="h-4 w-4" aria-hidden />
      يقوم بها {owner}
    </span>
  );
}

export default function StartHere() {
  const { user, loading, isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();
  const allowed = START_HERE_PERMISSIONS.some(permission => hasPermission(user, permission));
  const can = (permission: Permission) => hasPermission(user, permission);
  const organization = useOrganization();
  const users = trpc.users.list.useQuery(undefined, { enabled: allowed && can("users.read") });
  const fields = trpc.policyCatalog.listFields.useQuery(undefined, {
    enabled: allowed && can("policy.read"),
  });
  const policies = trpc.criteria.list.useQuery(undefined, {
    enabled: allowed && can("policy.read"),
  });
  const [teamSize, setTeamSize] = useState<TeamSize | null>(null);
  useEffect(() => {
    setTeamSize(readTeamSize());
  }, []);
  const chooseSize = (size: TeamSize) => {
    setTeamSize(size);
    try {
      localStorage.setItem(TEAM_SIZE_KEY, size);
    } catch {
      /* التخزين غير متاح: يبقى الاختيار في هذه الزيارة */
    }
  };

  const statusOf = (readable: boolean, done: boolean | undefined): StepStatus =>
    !readable ? "owner" : done === undefined ? "check" : done ? "done" : "todo";
  const staff = Array.isArray(users.data)
    ? (users.data as Array<{ roles: readonly string[]; disabled: boolean }>).filter(
        row => !row.disabled && row.roles.length > 0
      )
    : undefined;
  const policyRows = Array.isArray(policies.data)
    ? (policies.data as Array<{ activeVersionId: number | null }>)
    : undefined;
  const fieldRows = Array.isArray(fields.data) ? fields.data : undefined;
  const steps: Step[] = [
    {
      key: "organization",
      title: "بيانات الجهة وشعارها",
      why: "يظهر اسم الجهة وشعارها وألوانها للمتقدمين في كل صفحة.",
      path: "/admin/organization",
      owner: roleName("policy_officer"),
      status: statusOf(
        can("organization.manage"),
        organization.nameAr !== NEUTRAL_ORGANIZATION.nameAr
      ),
    },
    {
      key: "team",
      title: "فريق العمل وأدوارهم",
      why: "لكل موظف حساب وأدوار تحدد ما يراه وما يفعله. حدد حجم فريقك أدناه لترى التوزيع المقترح.",
      path: "/admin/users",
      owner: roleName("system_admin"),
      status: statusOf(can("users.read"), staff ? staff.length >= 2 : undefined),
    },
    {
      key: "committee",
      title: "أعضاء اللجنة",
      why: "اللجنة تصوّت على الطلبات، ورئيسها يسجل القرار.",
      path: "/admin/committee",
      owner: roleName("approval_authority"),
      status: can("committee.membership.manage") ? "check" : "owner",
    },
    {
      key: "dictionary",
      title: "قاموس المفاهيم",
      why: "كل سؤال في البرامج يُبنى من معلومة معرّفة هنا، مثل «إجمالي الدخل الشهري». ابدأ بزر «تهيئة القاموس الأساسي» إن كان فارغًا.",
      path: "/admin/dictionary",
      owner: roleName("policy_officer"),
      status: statusOf(can("policy.read"), fieldRows ? fieldRows.length > 0 : undefined),
    },
    {
      key: "program",
      title: "أول برنامج دعم",
      why: "أنشئه من قالب جاهز في «المعايير»، واكتب شرح كل شرط في بطاقته.",
      path: "/admin?tab=criteria",
      owner: roleName("policy_officer"),
      status: statusOf(can("policy.read"), policyRows ? policyRows.length > 0 : undefined),
    },
    {
      key: "publish",
      title: "نشر البرنامج",
      why: "لا يستقبل البرنامج طلبات حتى تُنشر نسخته. ينشرها صاحب الاعتماد، لا من كتبها.",
      path: "/admin?tab=criteria",
      owner: roleName("approval_authority"),
      status: statusOf(
        can("policy.read"),
        policyRows ? policyRows.some(row => row.activeVersionId !== null) : undefined
      ),
    },
    {
      key: "trial",
      title: "طلب تجريبي",
      why: "بعد النشر: ادخل برقم جوال تجريبي وقدّم طلبًا، ثم تابعه حتى القرار واعتماد المبلغ، قبل استقبال الطلبات الحقيقية.",
      path: "/",
      owner: roleName("applicant"),
      status: "check",
    },
  ];
  const plan = teamSize ? TEAM_PLANS_AR[teamSize] : null;

  return (
    <PageShell title="ابدأ هنا" subtitle="تجهيز المنصة لجهتك خطوة خطوة، ومن يقوم بكل خطوة.">
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="هذه الصفحة لمن يجهّز المنصة"
        forbiddenDetail="يراها مسؤول السياسة وصاحب الاعتماد ومدير النظام."
        home={homePathFor(user)}
      >
        <div className="min-w-0 space-y-5">
          <section aria-labelledby="start-steps" className="min-w-0 space-y-3">
            <h2 id="start-steps" className="text-base font-black text-slate-950">
              خطوات التجهيز بالترتيب
            </h2>
            <ol data-testid="start-steps" className="space-y-2">
              {steps.map((step, index) => (
                <li
                  key={step.key}
                  data-testid={`start-step-${step.key}`}
                  className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h3 className="min-w-0 text-sm font-black text-slate-950">
                      <span dir="ltr" className="tabular-nums">
                        {index + 1}
                      </span>
                      . {step.title}
                    </h3>
                    <StatusChip status={step.status} owner={step.owner} />
                  </div>
                  <p className="mt-1 text-sm leading-6 text-slate-700">{step.why}</p>
                  <button
                    type="button"
                    onClick={() => setLocation(step.path)}
                    className="mt-2 min-h-11 w-full rounded-xl border border-brand-300 bg-white px-4 text-sm font-black text-brand-900 sm:w-auto"
                  >
                    افتح «{step.title}»
                  </button>
                </li>
              ))}
            </ol>
          </section>

          <section
            aria-labelledby="team-size"
            className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <h2 id="team-size" className="text-base font-black text-slate-950">
              كم شخصًا سيعمل على النظام؟
            </h2>
            <p className="text-sm leading-6 text-slate-700">
              اختر الحجم لترى من يقوم بماذا، والإعدادات المناسبة. الاختيار للعرض فقط ولا يغيّر أي
              قاعدة.
            </p>
            <div
              role="radiogroup"
              aria-label="حجم فريق العمل"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {TEAM_SIZES.map(size => (
                <label
                  key={size}
                  data-help="none"
                  className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-black ${teamSize === size ? "border-brand-600 bg-brand-50 text-brand-950" : "border-slate-200 bg-white text-slate-800"}`}
                >
                  <input
                    type="radio"
                    name="team-size"
                    className="h-5 w-5 shrink-0"
                    checked={teamSize === size}
                    onChange={() => chooseSize(size)}
                  />
                  {TEAM_SIZE_LABELS_AR[size]}
                </label>
              ))}
            </div>
            {plan && (
              <div data-testid="team-plan" className="min-w-0 space-y-3">
                {plan.note && (
                  <p
                    role="note"
                    className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-950"
                  >
                    {plan.note}
                  </p>
                )}
                <div>
                  <h3 className="text-sm font-black text-slate-900">من يقوم بماذا</h3>
                  <ul className="mt-1 list-disc space-y-1 pr-5 text-sm leading-6 text-slate-800">
                    {plan.people.map(line => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">الإعدادات المناسبة</h3>
                  <ul className="mt-1 list-disc space-y-1 pr-5 text-sm leading-6 text-slate-800">
                    {plan.settings.map(line => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0 rounded-xl bg-slate-50 p-3">
                <h3 className="text-sm font-black text-slate-900">ما لا يقوم به الشخص نفسه أبدًا</h3>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  لمنع أن يكون الشخص نفسه صاحب مصلحة ومقررًا. لا استثناء لهذه القواعد.
                </p>
                <ul
                  data-testid="never-same-person"
                  className="mt-2 list-disc space-y-1 pr-5 text-sm leading-6 text-slate-800"
                >
                  {NEVER_SAME_PERSON_AR.map(line => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              <div className="min-w-0 rounded-xl bg-slate-50 p-3">
                <h3 className="text-sm font-black text-slate-900">
                  ما يُقبل استثناءً حين لا يوجد شخص آخر
                </h3>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  يقبله النظام تلقائيًا ويسجله في سجل التدقيق، ويرفضه إذا وُجد شخص آخر يستطيعه.
                </p>
                <ul
                  data-testid="declared-exceptions"
                  className="mt-2 list-disc space-y-1 pr-5 text-sm leading-6 text-slate-800"
                >
                  {DECLARED_EXCEPTIONS_AR.map(line => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        </div>
      </AccessGate>
    </PageShell>
  );
}
