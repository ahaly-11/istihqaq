import React, { useMemo, useState } from "react";
import { Loader2, UserMinus } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { homePathFor } from "@/const";
import { useOrganizationTerms } from "@/hooks/useOrganization";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey, SOD_FALLBACK_NOTE } from "@/lib/support";
import { hasAnyPermission, hasPermission } from "@shared/permissions";
import { COMMITTEE_MEMBER_ROLE_LABELS_AR } from "@shared/presentationLabels";
import {
  formatRiyadhDateTime,
  fromRiyadhLocalInput,
  riyadhLocalInputValue,
} from "@shared/workflow/applicantStatus";
import type { CommitteeMemberRole } from "@shared/workflow/deliberation";
import { ActionBar, ActionBarSpacer, ActionSheet } from "@/components/workflow";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { HelpTip } from "@/components/HelpTip";
import { AccessGate, PageShell } from "./UsersManagement";

type ApiError = { message: string } | null;
type Query<I, O> = {
  useQuery: (
    input: I,
    options?: { enabled?: boolean }
  ) => { data?: O; isLoading: boolean; error: ApiError; refetch: () => unknown };
};
type Mutation<I> = {
  useMutation: (options?: { onSuccess?: () => unknown }) => {
    mutate: (input: I) => void;
    isPending: boolean;
    error: ApiError;
    reset?: () => void;
  };
};
export type MembershipRow = {
  id: number;
  userId: number;
  name: string | null;
  memberRole: CommitteeMemberRole;
  effectiveFrom: Date | string;
  effectiveTo: Date | string | null;
  grantedByUserId: number;
  endReason: string | null;
  active: boolean;
};
type MembershipList = {
  committee: { id: number; nameAr: string; code?: string; officialSize?: number | null };
  memberships: MembershipRow[];
};
type Candidate = {
  userId: number;
  name: string | null;
  roles: Array<"committee_member" | "committee_chair">;
};
/**
 * committee.memberships.*. النوع من العقد، ويُسنَد إليه الموجّه المستنتج بلا تحويل قسري، فأي اختلاف في المدخل أو المخرج يكسر tsc.
 * committeeId يُشتق في الخادم من العضوية في end (IDOR)، فلا تُرسل الواجهة غير membershipId.
 */
type MembershipsApi = {
  list: Query<{ committeeId?: number }, MembershipList>;
  candidates: Query<{ committeeId?: number }, Candidate[]>;
  grant: Mutation<{
    committeeId: number;
    userId: number;
    memberRole: CommitteeMemberRole;
    effectiveFrom: Date;
    idempotencyKey: string;
  }>;
  end: Mutation<{
    membershipId: number;
    effectiveTo?: Date;
    reason: string;
    idempotencyKey: string;
  }>;
};
const membershipsApi = (): MembershipsApi => trpc.committee.memberships;

/** الدور المطلوب في user_roles لكل دور عضوية (القاعدة 10: «يشترط الدور»). */
const ROLE_FOR_MEMBER_ROLE: Record<CommitteeMemberRole, Candidate["roles"][number]> = {
  member: "committee_member",
  chair: "committee_chair",
};
const END_REASON_MIN = 5;
const END_REASON_MAX = 255;
/** قيمة datetime-local بتوقيت الرياض كما تُعرض المواعيد، لا بتوقيت الجهاز (الحقل لا يقبل المنطقة الزمنية). */
const localInputValue = riyadhLocalInputValue;
const fromLocalInput = fromRiyadhLocalInput;

function When({ value }: { value: Date | string | null }) {
  if (!value) return <span>مفتوحة</span>;
  const { dateAr, timeAr } = formatRiyadhDateTime(new Date(value));
  return (
    <bdi className="tabular-nums">
      {dateAr} {timeAr}
    </bdi>
  );
}

/**
 * حالة العضوية للعرض. active من الخادم (isActiveAt) لا يفرّق المجدولة عن المنتهية، وendReason يُكتب عند الإنهاء وحده (committee.ts end)، فيُشتق:
 * scheduled منح لم يسرِ بعد ولم يُلغَ، ending سُجّل إنهاؤها لموعد لم يحن، cancelled منح أُلغي قبل سريانه (finalTo = effectiveFrom)، ended انتهت.
 * المجدولة والمنتهية قريبًا في «السارية»؛ والإنهاء لا يُعرض إلا لما لم يُسجَّل إنهاؤه، فالخادم يرفض الإنهاء الثاني.
 */
export type MembershipStatus = "active" | "scheduled" | "ending" | "ended" | "cancelled";
const time = (value: Date | string | null) => (value ? new Date(value).getTime() : null);
export const membershipStatus = (row: MembershipRow, now: number): MembershipStatus => {
  const from = time(row.effectiveFrom) ?? 0;
  const to = time(row.effectiveTo);
  const endRecorded = row.endReason !== null && row.endReason !== undefined;
  if (endRecorded && to !== null && to <= from) return "cancelled";
  if (row.active) return endRecorded ? "ending" : "active";
  if (from > now && (to === null || to > now)) return endRecorded ? "ending" : "scheduled";
  return "ended";
};
const isCurrent = (status: MembershipStatus) =>
  status === "active" || status === "scheduled" || status === "ending";
const canBeEnded = (status: MembershipStatus) => status === "active" || status === "scheduled";

function StatusBadge({ row, status }: { row: MembershipRow; status: MembershipStatus }) {
  const base = "mt-2 rounded-lg p-2 text-xs font-bold leading-5";
  if (status === "scheduled")
    return (
      <p
        data-testid={`membership-status-${row.id}`}
        className={`${base} border border-sky-200 bg-sky-50 text-sky-950`}
      >
        مجدولة: تسري من <When value={row.effectiveFrom} />، ولا تُحسب في لقطة جولة تُفتح قبل ذلك.
      </p>
    );
  if (status === "ending")
    return (
      <p
        data-testid={`membership-status-${row.id}`}
        className={`${base} border border-amber-200 bg-amber-50 text-amber-950`}
      >
        سُجّل إنهاؤها: تنتهي في <When value={row.effectiveTo} />، وتبقى سارية حتى ذلك الموعد.
      </p>
    );
  if (status === "cancelled")
    return (
      <p
        data-testid={`membership-status-${row.id}`}
        className={`${base} bg-slate-50 text-slate-700`}
      >
        أُلغيت قبل سريانها، فلم تدخل لقطة أي جولة.
      </p>
    );
  return null;
}

function MembershipCard({
  row,
  status,
  canEnd,
  ending,
  onEnd,
}: {
  row: MembershipRow;
  status: MembershipStatus;
  canEnd: boolean;
  ending: boolean;
  onEnd: () => void;
}) {
  const name = row.name || `حساب رقم ${row.userId}`;
  return (
    <article
      aria-label={`عضوية ${name}`}
      className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words font-black text-slate-950">{name}</h3>
        <span
          className={`rounded-full px-3 py-1 text-xs font-black ${row.memberRole === "chair" ? "bg-brand-100 text-brand-900" : "bg-slate-100 text-slate-700"}`}
        >
          {COMMITTEE_MEMBER_ROLE_LABELS_AR[row.memberRole]}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <div className="min-w-0">
          <dt className="text-slate-500">تسري من</dt>
          <dd className="mt-0.5 font-bold text-slate-900">
            <When value={row.effectiveFrom} />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-slate-500">حتى</dt>
          <dd className="mt-0.5 font-bold text-slate-900">
            <When value={row.effectiveTo} />
          </dd>
        </div>
      </dl>
      <StatusBadge row={row} status={status} />
      {row.endReason && (
        <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs leading-5 text-slate-700">
          <b>سبب الإنهاء:</b> {row.endReason}
        </p>
      )}
      {canEnd && canBeEnded(status) && !ending && (
        <button
          type="button"
          onClick={onEnd}
          aria-label={`إنهاء عضوية ${name}`}
          className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-black text-rose-900"
        >
          <UserMinus className="h-4 w-4" />
          إنهاء العضوية
        </button>
      )}
    </article>
  );
}

/**
 * عضويات اللجنة (/admin/committee، والقاعدة 10). العضويات السارية والتاريخية، ومنح العضوية وإنهاؤها لمن يحمل
 * committee.membership.manage، والقراءة لمن يحمل governance.read. لا عضويات تلقائية من الأدوار: يمنحها صاحب الاعتماد صراحة.
 * رسالة الخادم عند الرفض (القاعدة 10 وغيرها) تُعرض كما هي.
 */
export default function CommitteeMemberships() {
  const { user, loading, isAuthenticated } = useAuth();
  const allowed = hasAnyPermission(user, ["committee.membership.manage", "governance.read"]);
  const canManage = hasPermission(user, "committee.membership.manage");
  const api = membershipsApi();
  const terms = useOrganizationTerms();
  const list = api.list.useQuery({}, { enabled: allowed });
  const candidates = api.candidates.useQuery({}, { enabled: canManage });
  const [tab, setTab] = useState<"active" | "history">("active");
  const [grantKey, setGrantKey] = useState(() => newIdempotencyKey());
  const [endKey, setEndKey] = useState(() => newIdempotencyKey());
  const [candidateId, setCandidateId] = useState("");
  const [memberRole, setMemberRole] = useState<CommitteeMemberRole>("member");
  // «من الآن» يُحسب لحظة الضغط على «امنح»، لا عند فتح الصفحة (الخادم يرفض ما يسبق الآن بأكثر من 5 دقائق)، و«من موعد لاحق» يُفحص عند العرض والضغط.
  const [grantMode, setGrantMode] = useState<"now" | "later">("now");
  const [grantAt, setGrantAt] = useState("");
  const [, setGrantChecked] = useState(0);
  const [grantSheet, setGrantOpen] = useState(false);
  const [ending, setEnding] = useState<number | null>(null);
  const [endMode, setEndMode] = useState<"now" | "later">("now");
  const [endAt, setEndAt] = useState("");
  const [endReason, setEndReason] = useState("");
  const [, setEndChecked] = useState(0);
  const grant = api.grant.useMutation({
    onSuccess: () => {
      setGrantKey(newIdempotencyKey());
      setCandidateId("");
      setMemberRole("member");
      setGrantMode("now");
      setGrantAt("");
      setGrantOpen(false);
      return list.refetch();
    },
  });
  const end = api.end.useMutation({
    onSuccess: () => {
      setEndKey(newIdempotencyKey());
      setEnding(null);
      setEndReason("");
      return list.refetch();
    },
  });
  const committee = list.data?.committee;
  const rows = list.data?.memberships ?? [];
  const now = Date.now();
  const statusOf = (row: MembershipRow) => membershipStatus(row, now);
  const active = rows.filter(row => isCurrent(statusOf(row)));
  const history = rows.filter(row => !isCurrent(statusOf(row)));
  // القاعدة 10: منح المرء عضوية لنفسه شق قابل (committee_membership_single_manager)، فيظهر الفاعل مرشحًا بتنبيه، والخادم
  // يقرر بالاحتياطي (يرفض مع مدير عضويات مستقل متاح ويسمّي دوره). ومنح الدور نفسه يفحصه الخادم (grantedByUserId).
  const options = useMemo(
    () =>
      (candidates.data ?? []).map(candidate =>
        candidate.userId === user?.id
          ? { ...candidate, name: `أنا: ${candidate.name || "حسابي"}` }
          : candidate
      ),
    [candidates.data, user?.id]
  );
  const candidate = options.find(item => String(item.userId) === candidateId);
  const selfCandidate = Boolean(candidate && candidate.userId === user?.id);
  const roleAllowed = (role: CommitteeMemberRole) =>
    Boolean(candidate?.roles.includes(ROLE_FOR_MEMBER_ROLE[role]));
  const grantDate = fromLocalInput(grantAt);
  const grantPast =
    grantMode === "later" && Boolean(grantDate) && grantDate!.getTime() < Date.now();
  const canGrant = Boolean(
    committee &&
    candidate &&
    roleAllowed(memberRole) &&
    (grantMode === "now" || (grantDate && !grantPast)) &&
    !grant.isPending
  );
  const submitGrant = () => {
    const effectiveFrom = grantMode === "now" ? new Date() : fromLocalInput(grantAt);
    if (
      !committee ||
      !candidate ||
      !effectiveFrom ||
      (grantMode === "later" && effectiveFrom.getTime() < Date.now())
    ) {
      setGrantChecked(count => count + 1);
      return;
    }
    grant.mutate({
      committeeId: committee.id,
      userId: candidate.userId,
      memberRole,
      effectiveFrom,
      idempotencyKey: grantKey,
    });
  };
  // «الآن» لا يُرسل موعدًا (يحسبه الخادم بوقته)، و«في موعد لاحق» يُفحص عند العرض وعند التأكيد معًا،
  // فموعد مضى بين الكتابة والتأكيد لا يُرسل ويُطلب غيره (effectiveTo >= الآن).
  const laterDate = fromLocalInput(endAt);
  const laterPast = endMode === "later" && Boolean(laterDate) && laterDate!.getTime() < Date.now();
  const reasonValid =
    endReason.trim().length >= END_REASON_MIN && endReason.trim().length <= END_REASON_MAX;
  const endValid = reasonValid && (endMode === "now" || Boolean(laterDate && !laterPast));
  const confirmEnd = (membershipId: number) => {
    // «الآن»: لا يُرسل موعد، فيحسب الخادم الإنهاء بوقته هو (committee.memberships.end بلا effectiveTo)، فلا هامش شبكة ولا نافذة سريان بعد التأكيد.
    if (endMode === "now") {
      if (!reasonValid) {
        setEndChecked(count => count + 1);
        return;
      }
      end.mutate({ membershipId, reason: endReason.trim(), idempotencyKey: endKey });
      return;
    }
    const effectiveTo = fromLocalInput(endAt);
    if (!reasonValid || !effectiveTo || effectiveTo.getTime() < Date.now()) {
      setEndChecked(count => count + 1);
      return;
    }
    end.mutate({ membershipId, effectiveTo, reason: endReason.trim(), idempotencyKey: endKey });
  };
  const pick = (value: string) => {
    setCandidateId(value);
    const next = options.find(item => String(item.userId) === value);
    if (next && !next.roles.includes(ROLE_FOR_MEMBER_ROLE[memberRole]))
      setMemberRole(next.roles.includes("committee_member") ? "member" : "chair");
  };
  const startEnd = (id: number) => {
    if (ending !== id) {
      setEndKey(newIdempotencyKey());
      setEndReason("");
      setEndMode("now");
      setEndAt("");
    }
    setEnding(id);
  };
  const shown = tab === "active" ? active : history;
  const endingRow = rows.find(row => row.id === ending);
  const field =
    "mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal";

  const grantOpen = () => {
    grant.reset?.();
    setGrantOpen(true);
  };
  const endingValid = Boolean(canManage && endingRow && canBeEnded(statusOf(endingRow)));

  // اسم اللجنة من إعدادات الجهة («اسم اللجنة») يظهر في كل صفحات اللجنة؛ الافتراضي «اللجنة» فلا يتغير النص بلا ضبط.
  return (
    <PageShell
      title={`عضويات ${terms.committeeAr}`}
      subtitle={`من يصوّت في ${terms.committeeAr} ومن يرأس جولاتها.`}
    >
      <AccessGate
        loading={loading}
        signedIn={isAuthenticated}
        allowed={allowed}
        forbiddenTitle="هذه الصفحة لأصحاب الاعتماد"
        forbiddenDetail="لا يحمل حسابك صلاحية إدارة عضويات اللجنة أو قراءة سجلات الحوكمة."
        home={homePathFor(user)}
      >
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
            {/* الاسم من إعدادات الجهة لا من سجل اللجنة (سجلها يُنشأ باسم «اللجنة» ولا شاشة تحرره). */}
            <p>
              <b>{terms.committeeAr}</b>
              {committee?.officialSize ? (
                <>
                  {" "}
                  — العدد الرسمي{" "}
                  <span dir="ltr" className="tabular-nums">
                    {committee.officialSize}
                  </span>
                </>
              ) : null}
            </p>
            <details className="mt-1">
              <summary className="min-h-11 cursor-pointer py-2 text-xs font-bold text-brand-800">
                قواعد العضوية
              </summary>
              <p className="text-xs">
                أهلية التصويت في كل جولة تُقرأ من لقطة أعضائها وقت فتحها، فإنهاء العضوية لا يمس جولة
                فُتحت قبله. ولا يمنح أحد عضوية لنفسه ولا لمن منحه دوره، ولا يُنهي العضوية من يدير
                جولات اللجنة نفسها، إلا حين لا يوجد مدير عضويات مستقل متاح فيُسجَّل استثناءً معلنًا؛ ولا
                يُنهي أحد عضويته بنفسه أبدًا.
              </p>
            </details>
            {!canManage && (
              <p role="status" className="mt-2 rounded-xl bg-slate-50 p-2 text-xs font-bold">
                عرض للاطلاع فقط: دورك يقرأ سجل العضويات ولا يمنحها ولا ينهيها.
              </p>
            )}
          </section>

          <section className="space-y-3">
            <div role="tablist" aria-label="العضويات" className="grid grid-cols-2 gap-2">
              {(
                [
                  ["active", "السارية", active.length],
                  ["history", "التاريخية", history.length],
                ] as const
              ).map(([value, labelText, count]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                  className={`min-h-11 rounded-xl border px-3 text-sm font-black ${tab === value ? "border-brand-700 bg-brand-900 text-white" : "border-slate-200 bg-white text-slate-700"}`}
                >
                  {labelText} (
                  <span dir="ltr" className="tabular-nums">
                    {count}
                  </span>
                  )
                </button>
              ))}
            </div>
            <div
              role="region"
              aria-label={tab === "active" ? "العضويات السارية" : "العضويات التاريخية"}
              className="space-y-3"
            >
              {list.isLoading ? (
                <LoadingState label="جارٍ تحميل العضويات" />
              ) : list.error ? (
                <ErrorState
                  message={list.error.message}
                  onRetry={() => {
                    void list.refetch();
                  }}
                />
              ) : shown.length ? (
                shown.map(row => (
                  <MembershipCard
                    key={row.id}
                    row={row}
                    status={statusOf(row)}
                    canEnd={canManage}
                    ending={ending === row.id}
                    onEnd={() => startEnd(row.id)}
                  />
                ))
              ) : (
                <EmptyState
                  message={
                    tab === "active"
                      ? "لا عضويات سارية ولا مجدولة. لا تُفتح جولة تصويت بلا أعضاء سارين."
                      : "لا عضويات منتهية."
                  }
                />
              )}
            </div>
          </section>
          {canManage && <ActionBarSpacer />}
        </div>

        {canManage && <ActionBar label="منح عضوية" onAction={grantOpen} />}

        {canManage && (
          <ActionSheet
            open={grantSheet}
            onOpenChange={setGrantOpen}
            title="منح عضوية"
            description="يبدأ سريانها من الآن أو من موعد لاحق."
          >
            <div className="space-y-3">
              <label className="block text-xs font-bold text-slate-900">
                المرشح
                <HelpTip k="adminPages.committee.candidate" />
                <select
                  aria-label="المرشح"
                  value={candidateId}
                  onChange={event => pick(event.target.value)}
                  className={field}
                >
                  <option value="">اختر من يحمل دور اللجنة</option>
                  {options.map(item => (
                    <option key={item.userId} value={item.userId}>
                      {item.name || `حساب رقم ${item.userId}`}
                    </option>
                  ))}
                </select>
              </label>
              {candidates.isLoading && <LoadingState label="جارٍ تحميل المرشحين" />}
              {candidates.error && (
                <ErrorState
                  message={candidates.error.message}
                  onRetry={() => {
                    void candidates.refetch();
                  }}
                />
              )}
              {candidates.data && options.length === 0 && (
                <p className="text-xs leading-5 text-slate-700">
                  لا يوجد مرشح: يمنح مدير النظام دور «عضو لجنة» أو «رئيس لجنة» أولًا، ثم يمنح صاحب
                  اعتماد آخر العضوية.
                </p>
              )}
              {selfCandidate && (
                <p
                  data-testid="membership-self-note"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs font-bold leading-5 text-amber-950"
                >{`منح العضوية لنفسك: الأصل أن يمنحها مدير عضويات آخر. ${SOD_FALLBACK_NOTE}`}</p>
              )}
              <fieldset>
                <legend className="text-xs font-bold text-slate-900">
                  دور العضوية
                  <HelpTip k="adminPages.committee.memberRole" />
                </legend>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {(["member", "chair"] as const).map(role => (
                    <label
                      key={role}
                      data-help="none"
                      className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-bold ${memberRole === role ? "border-brand-700 bg-white" : "border-slate-200 bg-white/70"} ${candidate && !roleAllowed(role) ? "opacity-50" : ""}`}
                    >
                      <input
                        type="radio"
                        name="memberRole"
                        value={role}
                        checked={memberRole === role}
                        disabled={!candidate || !roleAllowed(role)}
                        onChange={() => setMemberRole(role)}
                        className="h-4 w-4"
                      />
                      {COMMITTEE_MEMBER_ROLE_LABELS_AR[role]}
                    </label>
                  ))}
                </div>
                {candidate && !roleAllowed("chair") && (
                  <p className="mt-1 text-xs text-slate-700">
                    رئاسة اللجنة تشترط دور «رئيس لجنة» في الحساب.
                  </p>
                )}
              </fieldset>
              <fieldset>
                <legend className="text-xs font-bold text-slate-900">
                  بدء السريان
                  <HelpTip k="adminPages.committee.grantMode" />
                </legend>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {(
                    [
                      ["now", "من الآن عند المنح"],
                      ["later", "من موعد لاحق"],
                    ] as const
                  ).map(([mode, text]) => (
                    <label
                      key={mode}
                      data-help="none"
                      className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border bg-white px-3 text-sm font-bold ${grantMode === mode ? "border-brand-700" : "border-slate-200"}`}
                    >
                      <input
                        type="radio"
                        name="grantMode"
                        value={mode}
                        checked={grantMode === mode}
                        onChange={() => {
                          setGrantMode(mode);
                          if (mode === "later" && !grantAt)
                            setGrantAt(localInputValue(new Date(Date.now() + 60 * 60_000)));
                        }}
                        className="h-4 w-4 shrink-0"
                      />
                      {text}
                    </label>
                  ))}
                </div>
              </fieldset>
              {grantMode === "later" && (
                <label className="block text-xs font-bold text-slate-900">
                  تسري من
                  <HelpTip k="adminPages.committee.grantAt" />
                  <input
                    type="datetime-local"
                    aria-label="تسري من"
                    value={grantAt}
                    min={localInputValue(new Date())}
                    onChange={event => setGrantAt(event.target.value)}
                    dir="ltr"
                    className={field}
                  />
                </label>
              )}
              {grantPast && (
                <p
                  role="alert"
                  data-testid="membership-grant-past"
                  className="text-xs font-bold leading-5 text-rose-900"
                >
                  بدء السريان لا يسبق الآن: اختر موعدًا لاحقًا أو «من الآن عند المنح».
                </p>
              )}
              {grant.error && (
                <p
                  role="alert"
                  data-testid="membership-grant-error"
                  className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold leading-5 text-rose-900"
                >
                  {grant.error.message}
                </p>
              )}
              <button
                type="button"
                onClick={submitGrant}
                disabled={!canGrant}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-900 px-4 text-sm font-black text-white disabled:opacity-50"
              >
                {grant.isPending && <Loader2 className="h-4 w-4 animate-spin" />}امنح العضوية
              </button>
            </div>
          </ActionSheet>
        )}

        {endingValid && endingRow && (
          <ActionSheet
            open
            onOpenChange={open => {
              if (!open) setEnding(null);
            }}
            title={`إنهاء عضوية ${endingRow.name || `حساب رقم ${endingRow.userId}`}`}
          >
            <div className="space-y-3">
              <p data-testid="membership-end-note" className="text-xs leading-5 text-rose-950">
                الإنهاء لا يمس أي جولة فُتحت قبل تاريخه، فأهلية التصويت فيها من لقطة أعضائها. الإنهاء
                «الآن» يسري من لحظة وصوله إلى الخادم، فلا تضم العضو أي جولة تُفتح بعدها.
              </p>
              <fieldset>
                <legend className="text-xs font-bold text-slate-900">
                  موعد الإنهاء
                  <HelpTip k="adminPages.committee.endMode" />
                </legend>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {(
                    [
                      ["now", "الآن عند التأكيد"],
                      ["later", "في موعد لاحق"],
                    ] as const
                  ).map(([mode, text]) => (
                    <label
                      key={mode}
                      data-help="none"
                      className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border bg-white px-3 text-sm font-bold ${endMode === mode ? "border-rose-700" : "border-slate-200"}`}
                    >
                      <input
                        type="radio"
                        name={`endMode-${endingRow.id}`}
                        value={mode}
                        checked={endMode === mode}
                        onChange={() => {
                          setEndMode(mode);
                          if (mode === "later" && !endAt)
                            setEndAt(localInputValue(new Date(Date.now() + 60 * 60_000)));
                        }}
                        className="h-4 w-4 shrink-0"
                      />
                      {text}
                    </label>
                  ))}
                </div>
              </fieldset>
              {endMode === "later" && (
                <label className="block text-xs font-bold text-slate-900">
                  تنتهي في
                  <HelpTip k="adminPages.committee.endAt" />
                  <input
                    type="datetime-local"
                    aria-label="تنتهي في"
                    value={endAt}
                    min={localInputValue(new Date())}
                    onChange={event => setEndAt(event.target.value)}
                    dir="ltr"
                    className={field}
                  />
                </label>
              )}
              {laterPast && (
                <p
                  role="alert"
                  data-testid="membership-end-past"
                  className="text-xs font-bold leading-5 text-rose-900"
                >
                  موعد الإنهاء لا يسبق الآن: اختر موعدًا لاحقًا أو «الآن عند التأكيد».
                </p>
              )}
              <label className="block text-xs font-bold text-slate-900">
                سبب الإنهاء
                <HelpTip k="adminPages.committee.endReason" />
                <textarea
                  aria-label="سبب الإنهاء"
                  value={endReason}
                  onChange={event => setEndReason(event.target.value)}
                  maxLength={END_REASON_MAX}
                  className="mt-1 min-h-20 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm font-normal"
                  placeholder="مثل: انتهاء مدة التكليف"
                />
              </label>
              {end.error && (
                <p role="alert" className="text-xs font-bold leading-5 text-rose-900">
                  {end.error.message}
                </p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => confirmEnd(endingRow.id)}
                  disabled={!endValid || end.isPending}
                  className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-rose-800 px-3 text-sm font-black text-white disabled:opacity-50"
                >
                  {end.isPending && <Loader2 className="h-4 w-4 animate-spin" />}أكّد الإنهاء
                </button>
                <button
                  type="button"
                  onClick={() => setEnding(null)}
                  className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700"
                >
                  تراجع
                </button>
              </div>
            </div>
          </ActionSheet>
        )}
      </AccessGate>
    </PageShell>
  );
}
