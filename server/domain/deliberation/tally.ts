/**
 * احتساب الجولة tally. دالة نقية: لا قاعدة ولا وقت. تأخذ لقطة الأعضاء (الحضور والتنحي والصوت الساري)
 * وN والسياسة المجمّدة في الجولة (votePolicySnapshot)، وتعيد TallyResult بالأعداد التي تُحفظ في deliberation_rounds عند الإغلاق.
 *
 * الخطوات:
 *  1. Q = الحاضرون غير المتنحين (أو كل الحاضرين إن كان quorumCountsRecused صحيحًا).      2. النصاب Q >= floor(N/2)+1، وإلا quorum_not_met.
 *  3. D = الحاضرون المؤهلون غير المتنحين، وD = 0 يعطي no_eligible_voters.                 4. A وR وB من الأصوات السارية بلا صوت الترجيح.
 *  5. A+R+B < D يعطي incomplete (لا نتيجة).
 *  6. 2A > D: إن كان A = D فـ A = N إجماع، وإلا بحسب unanimityBasis (undecided → unanimity_undetermined)، وإلا majority.
 *  7. 2A = D تعادل: بترجيح متاح (chairCastingVote ورئيس حاضر غير متنحٍّ) يُطلب T17، فالموافقة majority والرفض minority؛ وإلا tie.
 *  8. 2A < D: minority.
 *
 * رموز القرار: حين تتوقف النتيجة على قرار مؤسسي مفتوح تحمل الرمز فيظهر للرئيس، ولا تُعرض كأنها قاعدة معتمدة
 *  - الفئة unanimity_undetermined (A = D < N وأساس الإجماع غير محسوم).
 *  - النصاب لم يكتمل لأن المتنحي لا يُحسب فيه (الإعداد الأشد)، ولو حُسب لاكتمل.
 *  - N مأخوذ من العضويات السارية لا من حجم رسمي (councilSizeBasis ≠ official). التصرف الآمن في سجل القرارات
 *    «العضويات السارية»، ولا يحجب. فـ N من العضويات السارية هو N في كل الخطوات (النصاب وA = N)، والأساس لا يغيّر الفئة، وإنما يُوسم كل
 *    ناتج بالرمز لأن النصاب والإجماع يتوقفان على N (وإلا حوّل A = D = N إلى unanimity_undetermined فحجب نمط النقاط بلا مخرج).
 *  - الفئة تختلف لو خرج الممتنع من المقام (مثال 2،1،1 من 4: تعادل، وبلا الممتنع أغلبية).
 *  - تعادل والسياسة تجيز الترجيح، لكن الرئيس متنحٍّ فلا ترجيح (التصرف الآمن إعادة العرض).
 *  - معنى «الصوت المرجّح» غير محسوم. التصرف الآمن: الترجيح يرجّح الجانب الذي صوّت فيه الرئيس، فلا يُتاح إلا
 *    لرئيس صوته الساري approve أو reject، وبقيمة صوته نفسها (فلا يُحسب شخص واحد في اتجاهين). الرئيس الممتنع لا يرجّح فيُعاد العرض، ويوسم بالرمز.
 *  - التصويت غير مكتمل.
 *  - تعادل و moreInformationTieRule = block، فلا «طلب معلومات» على التعادل.
 * decisionCode (في TallyResult) هو أول الرموز بترتيب TALLY_DECISION_CODE_ORDER (الأخص أولًا، العام آخرها)، وdecisionCodes كلها.
 */
import type {
  CommitteeMemberRole,
  RoundResultCategory,
  TallyParticipant,
  TallyResult,
  VoteValue,
} from "@shared/workflow/deliberation";
import { categoryAfterCastingVote, type VotePolicy } from "@shared/workflow/votePolicy";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  castingVoteError,
  sessionManagerError,
  voterRecusalError,
  type ApplicationParties,
  type CommitteeMembershipRecord,
} from "../separationOfDuties";

/** مصدر N: الحجم الرسمي للجنة (committees.officialSize)، أو عدد العضويات السارية عند الفتح. */
export type CouncilSizeBasis = "official" | "active_memberships";

export type TallyInput = {
  councilSize: number;
  participants: readonly TallyParticipant[];
  policy: Pick<
    VotePolicy,
    "quorumCountsRecused" | "chairCastingVote" | "unanimityBasis" | "moreInformationTieRule"
  > &
    Partial<VotePolicy>;
  /** صوت ترجيح الرئيس (T17)، يُطبَّق على التعادل وحده وحين يكون الترجيح متاحًا. */
  castingVote?: { value: VoteValue } | null;
  /**
   * إلزامي: مصدر N (councilSizeOf في votePolicy.ts). غير الرسمي يوسم الناتج بالرمز voting-council-size ولا يغيّر الفئة.
   * إلزامي في النوع عمدًا: إغفاله كان يُسقط الرمز صامتًا. والقيمة غير المعروفة وقت التشغيل تُوسم (فشل مغلق في الوسم).
   */
  councilSizeBasis: CouncilSizeBasis;
};

/** ناتج tally: TallyResult كما في العقد، ومعه كل رموز القرار المفتوحة التي تتوقف عليها النتيجة. */
export type TallyOutcome = TallyResult & { decisionCodes: string[] };

/**
 * ترتيب الرموز من الأخص بالحالة إلى الأعم، وdecisionCode أولها: آخرها لأنه يوسم كل ناتج ما دام
 * officialSize = NULL، فلو تقدّم لحجب الرمز الخاص بالحالة (على التعادل) عن الرئيس.
 */
export const TALLY_DECISION_CODE_ORDER = [
  "voting-unanimity-basis",
  "voting-recused-quorum",
  "voting-abstention",
  "voting-recused-chair",
  "voting-casting-vote",
  "voting-incomplete",
  "voting-more-info-tie",
  "voting-council-size",
] as const;
export type TallyDecisionCode = (typeof TALLY_DECISION_CODE_ORDER)[number];

/** الفئات التي يُبنى عليها قرار (الجولة مغلقة بنتيجة، outcome = decision_ready). */
export const DECISION_READY_CATEGORIES: readonly RoundResultCategory[] = [
  "unanimous",
  "majority",
  "minority",
  "unanimity_undetermined",
];
export const isDecisionReadyCategory = (
  category: RoundResultCategory | null | undefined
): boolean =>
  Boolean(category) && DECISION_READY_CATEGORIES.includes(category as RoundResultCategory);

const isPresent = (participant: TallyParticipant) => participant.attendance === "present";
const isRecused = (participant: TallyParticipant) =>
  participant.recusal === "declared" || participant.recusal === "auto";

/** الفئة من الأعداد بعد اجتياز النصاب ووجود مؤهلين واكتمال التصويت (الخطوات 6-8). */
function voteCategory(
  approve: number,
  denominator: number,
  councilSize: number,
  unanimityBasis: VotePolicy["unanimityBasis"]
): RoundResultCategory {
  if (denominator <= 0) return "no_eligible_voters";
  if (2 * approve > denominator) {
    if (approve !== denominator) return "majority";
    if (approve === councilSize) return "unanimous";
    if (unanimityBasis === "all_present_eligible") return "unanimous";
    if (unanimityBasis === "all_members") return "majority";
    return "unanimity_undetermined";
  }
  return 2 * approve === denominator ? "tie" : "minority";
}

export function tally(input: TallyInput): TallyOutcome {
  const { councilSize, participants, policy } = input;
  if (!Number.isInteger(councilSize) || councilSize < 0)
    throw new Error(`حجم المجلس N غير صالح: ${councilSize}`);
  const seen = new Set<number>();
  for (const participant of participants) {
    if (seen.has(participant.userId))
      throw new Error(`العضو ${participant.userId} مكرر في لقطة الجولة.`);
    seen.add(participant.userId);
  }

  const present = participants.filter(isPresent);
  const eligible = present.filter(participant => !isRecused(participant));
  const presentCount = present.length;
  const recusedCount = participants.filter(isRecused).length;
  // الأصوات السارية من الحاضرين المؤهلين وحدهم: صوت المتنحي يُبطَل بـ recused_after_vote، ولا يُغيَّر حضور من صوّت، فلا يُحسب صوت غيرهم.
  const count = (value: VoteValue) =>
    eligible.filter(participant => participant.vote === value).length;
  const approveCount = count("approve");
  const rejectCount = count("reject");
  const abstainCount = count("abstain");
  const eligibleVoterCount = eligible.length;
  const quorumBase = policy.quorumCountsRecused ? presentCount : eligibleVoterCount;
  const quorumNeeded = Math.floor(councilSize / 2) + 1;
  const quorumMet = quorumBase >= quorumNeeded;
  const codes = new Set<TallyDecisionCode>();
  const officialSize = input.councilSizeBasis === "official";
  // النصاب يتوقف على N في كل ناتج (اكتمل أو لم يكتمل)، فـ N غير الرسمي يوسم الناتج كله. والقيمة غير المعروفة تُعامل غير رسمية (فشل مغلق).
  if (!officialSize) codes.add("voting-council-size");

  // (التصرف الآمن): الترجيح يرجّح جانب الرئيس، فيلزم رئيس مؤهل صوته الساري موافقة أو رفض، وبقيمته نفسها.
  const eligibleChair = eligible.find(
    participant => participant.memberRole === ("chair" satisfies CommitteeMemberRole)
  );
  const chairSide =
    eligibleChair?.vote === "approve" || eligibleChair?.vote === "reject"
      ? eligibleChair.vote
      : null;
  const chairCanCast = Boolean(policy.chairCastingVote && chairSide);
  const chairRecused = participants.some(
    participant => participant.memberRole === "chair" && isRecused(participant)
  );

  let category: RoundResultCategory;
  let castingVoteAvailable = false;
  let castingVoteUsed = false;
  if (!quorumMet) {
    category = "quorum_not_met";
    if (!policy.quorumCountsRecused && presentCount >= quorumNeeded)
      codes.add("voting-recused-quorum");
  } else if (eligibleVoterCount === 0) {
    category = "no_eligible_voters";
  } else if (approveCount + rejectCount + abstainCount < eligibleVoterCount) {
    category = "incomplete";
    codes.add("voting-incomplete");
  } else {
    category = voteCategory(approveCount, eligibleVoterCount, councilSize, policy.unanimityBasis);
    // الممتنع داخل المقام (التصرف الآمن). لو خرج منه لتغيّرت الفئة؟
    if (
      abstainCount > 0 &&
      voteCategory(
        approveCount,
        eligibleVoterCount - abstainCount,
        councilSize,
        policy.unanimityBasis
      ) !== category
    )
      codes.add("voting-abstention");
    // unanimity_undetermined لا تنشأ إلا بأساس غير محسوم (A = D < N وundecided).
    if (category === "unanimity_undetermined") codes.add("voting-unanimity-basis");
    if (category === "tie") {
      castingVoteAvailable = chairCanCast;
      if (policy.chairCastingVote && !chairCanCast && chairRecused)
        codes.add("voting-recused-chair");
      if (policy.chairCastingVote && eligibleChair && !chairSide) codes.add("voting-casting-vote");
      const after =
        castingVoteAvailable && input.castingVote && input.castingVote.value === chairSide
          ? categoryAfterCastingVote(input.castingVote.value)
          : null;
      if (after) {
        category = after;
        castingVoteUsed = true;
      } else if (policy.moreInformationTieRule === "block") codes.add("voting-more-info-tie");
    }
  }

  const decisionCodes = TALLY_DECISION_CODE_ORDER.filter(code => codes.has(code));
  return {
    councilSize,
    presentCount,
    recusedCount,
    eligibleVoterCount,
    approveCount,
    rejectCount,
    abstainCount,
    quorumMet,
    category,
    castingVoteAvailable,
    castingVoteUsed,
    ...(decisionCodes.length ? { decisionCode: decisionCodes[0] } : {}),
    decisionCodes,
  };
}

export type CloseRoundCheck =
  | { ok: true; withResult: boolean }
  | {
      ok: false;
      stop: Extract<
        StopReasonCode,
        "vote_incomplete" | "close_without_result_refused" | "tie_no_casting"
      >;
      reason?: "casting_vote_pending";
      messageAr: string;
    };

/**
 * هل يستطيع رئيس في لقطة الجولة أن يرجّح الآن (T17)؟ tally يرى الإتاحة من اللقطة وحدها (رئيس حاضر غير متنحٍّ)، أما T17 فيشترط
 * أيضًا أن يكون الفاعل هذا الرئيس، وأن يجتاز الآن القاعدة 12 (عضوية رئاسة سارية في لجنة الجولة، وليس طرفًا ولا دارسًا: sessionManagerError)
 * وإعادة فحص القاعدة 7 (voterRecusalError) والقاعدة 9 (castingVoteError). فإن انتهت عضوية رئيس اللقطة أثناء الجولة، أو صار دارسًا أو
 * طرفًا، فلا أحد يستطيع الترجيح، والجولة تُغلق tie (closeRoundCheck بـ castingChairCanAct = false) فيُعاد العرض، ولا تعلق في awaiting_vote.
 */
export function castingChairCanAct(input: {
  participants: readonly TallyParticipant[];
  committeeId: number;
  committeeMemberships: readonly CommitteeMembershipRecord[];
  parties: ApplicationParties;
  caseworkActors: ReadonlyArray<number | null | undefined>;
  policy: { autoRecuseCaseworkers: boolean };
  now: Date;
}): boolean {
  return input.participants.some(participant => {
    if (participant.memberRole !== "chair" || !isPresent(participant)) return false;
    if (
      sessionManagerError(participant.userId, {
        round: { committeeId: input.committeeId },
        committeeMemberships: input.committeeMemberships,
        parties: input.parties,
        caseworkActors: input.caseworkActors,
        now: input.now,
      })
    )
      return false;
    const recheck = voterRecusalError(participant.userId, {
      parties: input.parties,
      caseworkActors: input.caseworkActors,
      policy: input.policy,
    });
    return (
      castingVoteError(participant.userId, {
        recused: isRecused(participant) || recheck !== null,
        isChair: true,
      }) === null
    );
  });
}

/**
 * فحصا T16 (tally_computed وclose_without_result_allowed)
 *  - الإغلاق «دون نتيجة» (closeWithoutResultReason) لا يُقبل إلا لـ incomplete أو quorum_not_met.
 *  - الإغلاق بنتيجة لا يُقبل لتصويت غير مكتمل (vote_incomplete).
 *  - ولا لتعادل والترجيح متاح ولم يُستعمل (الخطوة 7: «يُطلب T17»): tie_no_casting بالسبب casting_vote_pending. فلا يتخطى الرئيس
 *    الترجيح الذي تمنحه السياسة فيُعاد العرض. وبلا ترجيح متاح (السياسة لا تجيزه أو الرئيس متنحٍّ أو غائب) يُغلق tie فيُعاد العرض.
 *    الحقلان castingVoteAvailable وcastingVoteUsed اختياريان في النوع (المستدعي يمرر ناتج tally كاملًا)، وغيابهما يعني «لا ترجيح متاح».
 *  - options.castingChairCanAct: ناتج castingChairCanAct لحظة الإغلاق. false يعني أن رئيس اللقطة لا يستطيع T17 الآن (عضويته
 *    انتهت، أو صار طرفًا أو دارسًا)، فلا يُطلب الترجيح ويُغلق tie، وإلا علق الطلب في awaiting_vote بلا مخرج (T19 ليس من awaiting_vote).
 *    غيابه يُبقي الأشد (يُطلب الترجيح)، فعلى المستدعي أن يمرره.
 */
export function closeRoundCheck(
  result: Pick<TallyResult, "category"> &
    Partial<Pick<TallyResult, "castingVoteAvailable" | "castingVoteUsed">>,
  options: { withoutResult: boolean; castingChairCanAct?: boolean }
): CloseRoundCheck {
  if (options.withoutResult) {
    return result.category === "incomplete" || result.category === "quorum_not_met"
      ? { ok: true, withResult: false }
      : {
          ok: false,
          stop: "close_without_result_refused",
          messageAr: "الإغلاق دون نتيجة لا يُقبل إلا لتصويت غير مكتمل أو نصاب غير مكتمل.",
        };
  }
  if (result.category === "incomplete")
    return {
      ok: false,
      stop: "vote_incomplete",
      messageAr:
        "بقي حاضر مؤهل لم يصوّت، فلا تُحسب نتيجة. سجّل غياب من غادر أو أغلق الجولة دون نتيجة.",
    };
  if (
    result.category === "tie" &&
    result.castingVoteAvailable === true &&
    result.castingVoteUsed !== true &&
    options.castingChairCanAct !== false
  ) {
    return {
      ok: false,
      stop: "tie_no_casting",
      reason: "casting_vote_pending",
      messageAr:
        "تعادلت الأصوات والسياسة تجيز صوت الترجيح للرئيس، فسجّل صوت الترجيح بسبب مكتوب قبل إغلاق الجولة.",
    };
  }
  return { ok: true, withResult: true };
}

/** هل يُقبل صوت الترجيح (T17، casting_vote_enabled)؟ التعادل قائم والترجيح متاح، وإلا tie_no_casting. */
export function castingVoteCheck(
  result: Pick<TallyResult, "category" | "castingVoteAvailable" | "castingVoteUsed">
): { ok: true } | { ok: false; stop: "tie_no_casting"; messageAr: string } {
  if (result.category === "tie" && result.castingVoteAvailable && !result.castingVoteUsed)
    return { ok: true };
  return {
    ok: false,
    stop: "tie_no_casting",
    messageAr:
      result.category === "tie"
        ? "تعادلت الأصوات ولا ترجيح متاح في السياسة أو الرئيس متنحٍّ، فيُعاد العرض."
        : "لا تعادل في الجولة، فلا صوت ترجيح.",
  };
}
