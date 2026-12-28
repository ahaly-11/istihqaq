import { describe, expect, it } from "vitest";
import type {
  Attendance,
  Recusal,
  RoundResultCategory,
  TallyParticipant,
  VoteValue,
} from "@shared/workflow/deliberation";
import {
  DEFAULT_VOTE_POLICY,
  allowedDecisionResults,
  decisionVoteConsistency,
  roundOutcomeFor,
  voteCategoryScore,
  VOTE_SCORE_MAPPING,
  type VotePolicy,
} from "@shared/workflow/votePolicy";
import {
  TALLY_DECISION_CODE_ORDER,
  castingChairCanAct,
  castingVoteCheck,
  closeRoundCheck,
  isDecisionReadyCategory,
  tally,
  type TallyInput,
} from "./tally";

type Seat = {
  role?: "chair" | "member";
  attendance?: Attendance | null;
  recusal?: Recusal | null;
  vote?: VoteValue | null;
};
/** لقطة مقاعد: الأول رئيس ما لم يُذكر غير ذلك. */
const seats = (list: Seat[]): TallyParticipant[] =>
  list.map((seat, index) => ({
    userId: index + 1,
    memberRole: seat.role ?? (index === 0 ? "chair" : "member"),
    attendance: seat.attendance === undefined ? "present" : seat.attendance,
    recusal: seat.recusal ?? "none",
    vote: seat.vote ?? null,
  }));
/** n حاضرون بأصوات A وR وB بالترتيب، ثم الباقي غائبون حتى N. */
const votes = (
  N: number,
  present: number,
  a: number,
  r: number,
  b: number,
  extra: Partial<Seat>[] = []
): TallyParticipant[] => {
  const list: Seat[] = [];
  for (let i = 0; i < N; i++) {
    if (i >= present) list.push({ attendance: "absent" });
    else
      list.push({
        vote: i < a ? "approve" : i < a + r ? "reject" : i < a + r + b ? "abstain" : null,
      });
  }
  extra.forEach((patch, index) => (list[index] = { ...list[index], ...patch }));
  return seats(list);
};
const policy = (patch: Partial<VotePolicy> = {}): VotePolicy => ({
  ...DEFAULT_VOTE_POLICY,
  ...patch,
});
const run = (input: Partial<TallyInput> & Pick<TallyInput, "participants">) =>
  tally({ councilSizeBasis: "official", councilSize: 5, policy: policy(), ...input });

describe("tally: جدول الحالات كاملًا (voting-rules)", () => {
  // [الوصف، N، المشاركون، السياسة، الفئة المتوقعة، رموز القرار]
  const rows: Array<
    [string, number, TallyParticipant[], Partial<VotePolicy>, RoundResultCategory, string[]]
  > = [
    [
      "5 أعضاء، 3 حاضرون، 3 موافقات، الأساس غير محسوم: unanimity_undetermined",
      5,
      votes(5, 3, 3, 0, 0),
      {},
      "unanimity_undetermined",
      ["voting-unanimity-basis"],
    ],
    [
      "5 أعضاء، 3 حاضرون، 3 موافقات، الأساس all_present_eligible: unanimous",
      5,
      votes(5, 3, 3, 0, 0),
      { unanimityBasis: "all_present_eligible" },
      "unanimous",
      [],
    ],
    [
      "5 أعضاء، 3 حاضرون، 3 موافقات، الأساس all_members: majority",
      5,
      votes(5, 3, 3, 0, 0),
      { unanimityBasis: "all_members" },
      "majority",
      [],
    ],
    ["5 حاضرون، 1 موافقة و4 رفض: minority", 5, votes(5, 5, 1, 4, 0), {}, "minority", []],
    ["5 أعضاء، حاضران: quorum_not_met", 5, votes(5, 2, 2, 0, 0), {}, "quorum_not_met", []],
    [
      "5 حاضرون، 1 متنحٍّ، D = 4، 2 و2: tie",
      5,
      votes(5, 5, 2, 2, 0, [{}, {}, {}, {}, { recusal: "declared" }]),
      {},
      "tie",
      ["voting-more-info-tie"],
    ],
    [
      "5 حاضرون، 1 متنحٍّ، D = 4، 3 و1: majority",
      5,
      votes(5, 5, 3, 1, 0, [{}, {}, {}, {}, { recusal: "auto" }]),
      {},
      "majority",
      [],
    ],
    ["5 حاضرون، 5 موافقات: unanimous", 5, votes(5, 5, 5, 0, 0), {}, "unanimous", []],
    [
      "5 أعضاء، 4 حاضرون، 2 و1 و1: tie لأن الامتناع داخل المقام",
      5,
      votes(5, 4, 2, 1, 1),
      {},
      "tie",
      ["voting-abstention", "voting-more-info-tie"],
    ],
  ];
  it.each(rows)("%s", (_label, N, participants, patch, category, codes) => {
    const result = tally({
      councilSizeBasis: "official",
      councilSize: N,
      participants,
      policy: policy(patch),
    });
    expect(result.category).toBe(category);
    expect(result.decisionCodes).toEqual(codes);
    expect(result.decisionCode).toBe(codes[0]);
  });

  it("3 أعضاء حاضرون والرئيس متنحٍّ، 1 و1: tie، ولا ترجيح ولو أجازته السياسة (القاعدة 9، voting-recused-chair)، فيُعاد العرض", () => {
    const participants = seats([
      { role: "chair", recusal: "declared" },
      { vote: "approve" },
      { vote: "reject" },
    ]);
    const withCasting = tally({
      councilSizeBasis: "official",
      councilSize: 3,
      participants,
      policy: policy({ chairCastingVote: true }),
    });
    expect(withCasting).toMatchObject({
      category: "tie",
      castingVoteAvailable: false,
      eligibleVoterCount: 2,
      recusedCount: 1,
      quorumMet: true,
    });
    expect(withCasting.decisionCodes).toContain("voting-recused-chair");
    // صوت ترجيح يُمرَّر رغم ذلك لا يُطبَّق.
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 3,
        participants,
        policy: policy({ chairCastingVote: true }),
        castingVote: { value: "approve" },
      })
    ).toMatchObject({ category: "tie", castingVoteUsed: false });
    expect(roundOutcomeFor("tie")).toEqual({
      deliberation: "needs_represent",
      outcome: "needs_represent",
    });
    const without = tally({
      councilSizeBasis: "official",
      councilSize: 3,
      participants,
      policy: policy(),
    });
    expect(without.decisionCodes).not.toContain("voting-recused-chair");
  });

  it("الأعداد المحفوظة كاملة: N والحاضرون والمتنحون وD والأصوات والنصاب", () => {
    const result = tally({
      councilSizeBasis: "official",
      councilSize: 5,
      participants: votes(5, 5, 3, 1, 0, [{}, {}, {}, {}, { recusal: "auto" }]),
      policy: policy(),
    });
    expect(result).toEqual({
      councilSize: 5,
      presentCount: 5,
      recusedCount: 1,
      eligibleVoterCount: 4,
      approveCount: 3,
      rejectCount: 1,
      abstainCount: 0,
      quorumMet: true,
      category: "majority",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      decisionCodes: [],
    });
  });
});

describe("tally: مثال بخمسة أعضاء", () => {
  it("المقام خمسة: ثلاث موافقات أكثر من النصف، وخمس إجماع، واثنتان أقل من النصف", () => {
    expect(run({ participants: votes(5, 5, 3, 2, 0) }).category).toBe("majority");
    expect(run({ participants: votes(5, 5, 5, 0, 0) }).category).toBe("unanimous");
    expect(run({ participants: votes(5, 5, 2, 3, 0) }).category).toBe("minority");
    expect(run({ participants: votes(5, 5, 4, 1, 0) }).category).toBe("majority");
  });
  it("تغيّر المقام بالحضور لا يعيد النسبة خفية: ثلاث موافقات من ثلاثة حاضرين ليست إجماعًا مستنتجًا (voting-unanimity-basis)", () => {
    const result = run({ participants: votes(5, 3, 3, 0, 0) });
    expect(result).toMatchObject({
      category: "unanimity_undetermined",
      decisionCode: "voting-unanimity-basis",
      eligibleVoterCount: 3,
      approveCount: 3,
    });
    // في نمط النقاط لا نقاط ولا قرار يعتمد على الفئة حتى الحسم، وفي غيره تُعامل أغلبية موسومة.
    expect(voteCategoryScore(result.category, VOTE_SCORE_MAPPING)).toBeNull();
    expect(
      decisionVoteConsistency("approved", result.category, { scoreMapped: true })
    ).toMatchObject({
      ok: false,
      stop: "decision_required",
      decisionCode: "voting-unanimity-basis",
    });
    expect(decisionVoteConsistency("approved", result.category, { scoreMapped: false })).toEqual({
      ok: true,
      decisionCode: "voting-unanimity-basis",
    });
  });
});

describe("tally(): النصاب والمقام والتنحي (التصرفات الآمنة لما لم يُحسم)", () => {
  it("النصاب Q >= floor(N/2)+1 بالحاضرين غير المتنحين: 3 من 5 يكفي، و2 لا يكفي، و4 من 6 يكفي و3 لا يكفي", () => {
    expect(run({ participants: votes(5, 3, 2, 1, 0) }).quorumMet).toBe(true);
    expect(run({ participants: votes(5, 2, 2, 0, 0) }).quorumMet).toBe(false);
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 6,
        participants: votes(6, 4, 3, 1, 0),
        policy: policy(),
      }).quorumMet
    ).toBe(true);
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 6,
        participants: votes(6, 3, 3, 0, 0),
        policy: policy(),
      })
    ).toMatchObject({ quorumMet: false, category: "quorum_not_met" });
  });

  it("voting-recused-quorum: المتنحي الحاضر لا يُحسب في النصاب (الأشد)، والنتيجة تحمل الرمز حين يكتمل النصاب بحسابه", () => {
    // 3 حاضرون من 5 منهم متنحٍّ: Q = 2 < 3، ولو حُسب المتنحي لاكتمل.
    const result = run({ participants: votes(5, 3, 2, 0, 0, [{}, {}, { recusal: "declared" }]) });
    expect(result).toMatchObject({
      category: "quorum_not_met",
      quorumMet: false,
      presentCount: 3,
      recusedCount: 1,
      decisionCode: "voting-recused-quorum",
    });
    // بلا أثر للتنحي على النصاب لا رمز.
    expect(run({ participants: votes(5, 2, 2, 0, 0) }).decisionCodes).toEqual([]);
  });

  describe("voting-council-size: N من العضويات السارية هو N (التصرف الآمن في السجل، يحجب: لا)، والنتيجة تحمل الرمز وتظهر للرئيس", () => {
    // [الوصف، المشاركون، السياسة، الفئة (واحدة بالأساسين)، الرموز بـ N رسمي]. بـ N من العضويات السارية تُضاف في موضعها.
    const rows: Array<
      [string, TallyParticipant[], Partial<VotePolicy>, RoundResultCategory, string[]]
    > = [
      ["نصاب غير مكتمل (2 من 5)", votes(5, 2, 2, 0, 0), {}, "quorum_not_met", []],
      ["نصاب مكتمل وأغلبية (3 و2 من 5)", votes(5, 5, 3, 2, 0), {}, "majority", []],
      [
        "A = D = N = 5 والأساس غير محسوم: unanimous كما في الجدول المرجعي (الأسس الثلاثة تتفق)",
        votes(5, 5, 5, 0, 0),
        {},
        "unanimous",
        [],
      ],
      [
        "A = D = N = 5 والأساس all_members: unanimous",
        votes(5, 5, 5, 0, 0),
        { unanimityBasis: "all_members" },
        "unanimous",
        [],
      ],
      [
        "A = D = 3 < N = 5 والأساس all_members: majority",
        votes(5, 3, 3, 0, 0),
        { unanimityBasis: "all_members" },
        "majority",
        [],
      ],
      [
        "A = D = 3 < N = 5 والأساس غير محسوم: unanimity_undetermined",
        votes(5, 3, 3, 0, 0),
        {},
        "unanimity_undetermined",
        ["voting-unanimity-basis"],
      ],
      [
        "A = D = N والأساس all_present_eligible: unanimous",
        votes(5, 5, 5, 0, 0),
        { unanimityBasis: "all_present_eligible" },
        "unanimous",
        [],
      ],
      ["أقلية (1 و4)", votes(5, 5, 1, 4, 0), {}, "minority", []],
      ["تعادل مع block (2 و2 من 4)", votes(4, 4, 2, 2, 0), {}, "tie", ["voting-more-info-tie"]],
      ["تصويت غير مكتمل", votes(5, 5, 4, 0, 0), {}, "incomplete", ["voting-incomplete"]],
    ];
    const withCouncilSize = (codes: string[]) =>
      TALLY_DECISION_CODE_ORDER.filter(
        code => code === "voting-council-size" || codes.includes(code)
      );
    it.each(rows)("%s", (_label, participants, patch, category, officialCodes) => {
      const councilSize = participants.length;
      const official = tally({
        councilSize,
        councilSizeBasis: "official",
        participants,
        policy: policy(patch),
      });
      expect(official.category).toBe(category);
      expect(official.decisionCodes).toEqual(officialCodes);
      const active = tally({
        councilSize,
        councilSizeBasis: "active_memberships",
        participants,
        policy: policy(patch),
      });
      // الأساس لا يغيّر الفئة ولا الأعداد، ويوسم الناتج وحده.
      expect({ ...active, decisionCodes: undefined, decisionCode: undefined }).toEqual({
        ...official,
        decisionCodes: undefined,
        decisionCode: undefined,
      });
      expect(active.decisionCodes).toEqual(withCouncilSize(officialCodes));
      expect(active.decisionCode).toBe(withCouncilSize(officialCodes)[0]);
    });

    it("في نمط النقاط: 5 موافقات من 5 بـ N من العضويات السارية تعطي 25 نقطة موسومة، ولا توقف decision_required(voting-unanimity-basis) بلا مخرج", () => {
      const result = run({
        participants: votes(5, 5, 5, 0, 0),
        councilSizeBasis: "active_memberships",
      });
      expect(result).toMatchObject({
        category: "unanimous",
        decisionCode: "voting-council-size",
        decisionCodes: ["voting-council-size"],
      });
      expect(voteCategoryScore(result.category, VOTE_SCORE_MAPPING)).toBe(25);
      expect(
        decisionVoteConsistency("approved", result.category, { scoreMapped: true })
      ).toMatchObject({ ok: true });
      expect(roundOutcomeFor(result.category)).toMatchObject({ deliberation: "awaiting_decision" });
    });

    it("أساس غير معروف في وقت التشغيل (مثل undefined من مستدعٍ غير مطبوع) يُوسم voting-council-size: فشل مغلق في الوسم لا في الفئة", () => {
      const result = tally({
        councilSize: 5,
        councilSizeBasis: undefined as unknown as "official",
        participants: votes(5, 5, 5, 0, 0),
        policy: policy(),
      });
      expect(result).toMatchObject({ category: "unanimous" });
      expect(result.decisionCodes).toContain("voting-council-size");
    });

    it("voting-council-size آخر الترتيب: الرمز العام لا يحجب الرمز الخاص بالحالة عن الرئيس", () => {
      expect(TALLY_DECISION_CODE_ORDER[TALLY_DECISION_CODE_ORDER.length - 1]).toBe(
        "voting-council-size"
      );
    });

    // [الوصف، N، المشاركون، السياسة، decisionCode المتوقع بـ N من العضويات السارية، الرموز كلها]
    const specific: Array<
      [string, number, TallyParticipant[], Partial<VotePolicy>, string, string[]]
    > = [
      [
        "تعادل 2 و2 من 4 مع block: voting-more-info-tie لا voting-council-size",
        4,
        votes(4, 4, 2, 2, 0),
        {},
        "voting-more-info-tie",
        ["voting-more-info-tie", "voting-council-size"],
      ],
      [
        "تصويت غير مكتمل: voting-incomplete",
        5,
        votes(5, 5, 4, 0, 0),
        {},
        "voting-incomplete",
        ["voting-incomplete", "voting-council-size"],
      ],
      [
        "تعادل والرئيس متنحٍّ والترجيح مُجاز: voting-recused-chair",
        3,
        seats([{ role: "chair", recusal: "declared" }, { vote: "approve" }, { vote: "reject" }]),
        { chairCastingVote: true },
        "voting-recused-chair",
        ["voting-recused-chair", "voting-more-info-tie", "voting-council-size"],
      ],
      [
        "تعادل بالامتناع 2 و1 و1 من 4 حاضرين: voting-abstention",
        5,
        votes(5, 4, 2, 1, 1),
        {},
        "voting-abstention",
        ["voting-abstention", "voting-more-info-tie", "voting-council-size"],
      ],
      [
        "نصاب لم يكتمل بسبب المتنحي: voting-recused-quorum",
        5,
        votes(5, 3, 2, 0, 0, [{}, {}, { recusal: "declared" }]),
        {},
        "voting-recused-quorum",
        ["voting-recused-quorum", "voting-council-size"],
      ],
      [
        "A = D = 3 < N = 5 والأساس غير محسوم: voting-unanimity-basis",
        5,
        votes(5, 3, 3, 0, 0),
        {},
        "voting-unanimity-basis",
        ["voting-unanimity-basis", "voting-council-size"],
      ],
      [
        "بلا رمز خاص (أغلبية 3 و2): voting-council-size وحده",
        5,
        votes(5, 5, 3, 2, 0),
        {},
        "voting-council-size",
        ["voting-council-size"],
      ],
    ];
    it.each(specific)("%s", (_label, councilSize, participants, patch, decisionCode, codes) => {
      const result = tally({
        councilSize,
        councilSizeBasis: "active_memberships",
        participants,
        policy: policy(patch),
      });
      expect(result.decisionCode).toBe(decisionCode);
      expect(result.decisionCodes).toEqual(codes);
    });
  });

  it("no_eligible_voters: النصاب يكتمل بحساب المتنحين (إعداد بديل) ولا مؤهل بعد التنحي", () => {
    const participants = seats([{ recusal: "auto" }, { recusal: "auto" }, { recusal: "declared" }]);
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 3,
        participants,
        policy: { ...policy(), quorumCountsRecused: true as false },
      })
    ).toMatchObject({ category: "no_eligible_voters", eligibleVoterCount: 0, quorumMet: true });
    // بالإعداد الافتراضي الأشد لا يكتمل النصاب أصلًا.
    expect(
      tally({ councilSizeBasis: "official", councilSize: 3, participants, policy: policy() })
        .category
    ).toBe("quorum_not_met");
    expect(
      tally({ councilSizeBasis: "official", councilSize: 0, participants: [], policy: policy() })
        .category
    ).toBe("quorum_not_met");
  });

  it("المعتذر والغائب خارج المقام، وصوت غير الحاضر أو المتنحي لا يُحسب (دفاع ثانٍ)", () => {
    const participants = seats([
      { vote: "approve" },
      { vote: "approve" },
      { vote: "reject" },
      { attendance: "excused", vote: "reject" },
      { recusal: "declared", vote: "reject" },
    ]);
    const result = run({ participants });
    expect(result).toMatchObject({
      presentCount: 4,
      eligibleVoterCount: 3,
      approveCount: 2,
      rejectCount: 1,
      category: "majority",
    });
    // حضور غير مسجل (null) غياب.
    expect(
      run({
        participants: seats([
          { attendance: null, vote: "approve" },
          { vote: "approve" },
          { vote: "approve" },
          { vote: "approve" },
          { attendance: null },
        ]),
      })
    ).toMatchObject({ presentCount: 3, category: "unanimity_undetermined" });
  });

  it("incomplete (voting-incomplete): حاضر مؤهل لم يصوّت فلا نتيجة، ولو كانت الموافقات أغلبية مطلقة", () => {
    const result = run({ participants: votes(5, 5, 4, 0, 0) });
    expect(result).toMatchObject({
      category: "incomplete",
      decisionCode: "voting-incomplete",
      approveCount: 4,
      eligibleVoterCount: 5,
    });
    expect(isDecisionReadyCategory(result.category)).toBe(false);
  });

  it("voting-abstention: الرمز حين تتغير الفئة بإخراج الممتنع من المقام، ولا رمز حين لا أثر له", () => {
    expect(run({ participants: votes(5, 5, 2, 1, 2) })).toMatchObject({
      category: "minority",
      decisionCodes: ["voting-abstention"],
    });
    expect(run({ participants: votes(5, 4, 3, 0, 1) })).toMatchObject({
      category: "majority",
      decisionCodes: ["voting-abstention"],
    });
    expect(run({ participants: votes(5, 3, 0, 0, 3) })).toMatchObject({
      category: "minority",
      decisionCodes: ["voting-abstention"],
    });
    // 4 موافقات وممتنع: أغلبية بالمقام الآمن، ولو خرج الممتنع لوافق كل المصوّتين (سؤال الإجماع)، فالرمز ظاهر.
    expect(run({ participants: votes(5, 5, 4, 0, 1) })).toMatchObject({
      category: "majority",
      decisionCodes: ["voting-abstention"],
    });
    expect(run({ participants: votes(5, 5, 4, 1, 0) })).toMatchObject({
      category: "majority",
      decisionCodes: [],
    });
    expect(run({ participants: votes(5, 5, 1, 3, 1) })).toMatchObject({
      category: "minority",
      decisionCodes: [],
    });
  });

  it("الإجماع يحتاج كل الحاضرين المؤهلين: موافقة الجميع عدا ممتنع واحد أغلبية لا إجماع", () => {
    expect(run({ participants: votes(5, 5, 4, 0, 1) }).category).toBe("majority");
    expect(run({ participants: votes(5, 5, 5, 0, 0) })).toMatchObject({
      category: "unanimous",
      decisionCodes: [],
    });
  });

  it("مدخل غير صالح يرمي: N سالب أو كسر، وعضو مكرر في اللقطة", () => {
    expect(() => run({ councilSize: -1, participants: [] })).toThrow(/N/);
    expect(() => run({ councilSize: 2.5, participants: [] })).toThrow(/N/);
    expect(() => run({ participants: [...votes(2, 2, 1, 1, 0), votes(1, 1, 1, 0, 0)[0]] })).toThrow(
      /مكرر/
    );
  });
});

describe("tally(): التعادل وصوت الترجيح (voting-rules، T17)", () => {
  const tie = votes(4, 4, 2, 2, 0);
  it("بلا ترجيح في السياسة (الافتراضي): tie ويُعاد العرض، والرمز voting-more-info-tie لأن «طلب معلومات» محجوب على التعادل", () => {
    const result = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: tie,
      policy: policy(),
    });
    expect(result).toMatchObject({
      category: "tie",
      castingVoteAvailable: false,
      castingVoteUsed: false,
      decisionCodes: ["voting-more-info-tie"],
    });
    expect(castingVoteCheck(result)).toMatchObject({ ok: false, stop: "tie_no_casting" });
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: tie,
        policy: policy({ moreInformationTieRule: "tie_favors_more_information" }),
      }).decisionCodes
    ).toEqual([]);
  });

  it("مع الترجيح ورئيس حاضر غير متنحٍّ: يُطلب T17، فالموافقة majority والرفض minority، والامتناع لا يرجّح", () => {
    const enabled = policy({ chairCastingVote: true });
    const before = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: tie,
      policy: enabled,
    });
    expect(before).toMatchObject({
      category: "tie",
      castingVoteAvailable: true,
      castingVoteUsed: false,
    });
    expect(castingVoteCheck(before)).toEqual({ ok: true });
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: tie,
        policy: enabled,
        castingVote: { value: "approve" },
      })
    ).toMatchObject({
      category: "majority",
      castingVoteUsed: true,
      approveCount: 2,
      rejectCount: 2,
    });
    // الترجيح يرجّح جانب الرئيس، فترجيح يخالف صوته (الرئيس هنا وافق) لا أثر له.
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: tie,
        policy: enabled,
        castingVote: { value: "reject" },
      })
    ).toMatchObject({ category: "tie", castingVoteUsed: false });
    const chairRejected = seats([
      { role: "chair", vote: "reject" },
      { vote: "approve" },
      { vote: "approve" },
      { vote: "reject" },
    ]);
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: chairRejected,
        policy: enabled,
        castingVote: { value: "reject" },
      })
    ).toMatchObject({ category: "minority", castingVoteUsed: true });
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: tie,
        policy: enabled,
        castingVote: { value: "abstain" },
      })
    ).toMatchObject({ category: "tie", castingVoteUsed: false });
    const after = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: tie,
      policy: enabled,
      castingVote: { value: "approve" },
    });
    expect(castingVoteCheck(after)).toMatchObject({ ok: false, stop: "tie_no_casting" });
  });

  it("الرئيس الممتنع (أو بلا صوت موافقة أو رفض) لا يرجّح، فيُغلق tie ويُعاد العرض، ويوسم الناتج بـ voting-casting-vote", () => {
    const enabled = policy({ chairCastingVote: true });
    const abstained = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: seats([
        { role: "chair", vote: "abstain" },
        { vote: "approve" },
        { vote: "approve" },
        { vote: "reject" },
      ]),
      policy: enabled,
      castingVote: { value: "approve" },
    });
    expect(abstained).toMatchObject({
      category: "tie",
      castingVoteAvailable: false,
      castingVoteUsed: false,
    });
    expect(abstained.decisionCodes).toContain("voting-casting-vote");
    expect(closeRoundCheck(abstained, { withoutResult: false })).toEqual({
      ok: true,
      withResult: true,
    });
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 4,
        participants: votes(4, 4, 2, 2, 0),
        policy: policy(),
      }).decisionCodes
    ).not.toContain("voting-casting-vote");
  });

  it("صوت ترجيح على غير التعادل لا أثر له، ولا ترجيح لرئيس غائب", () => {
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 5,
        participants: votes(5, 5, 3, 2, 0),
        policy: policy({ chairCastingVote: true }),
        castingVote: { value: "reject" },
      })
    ).toMatchObject({ category: "majority", castingVoteUsed: false, castingVoteAvailable: false });
    const chairAbsent = seats([
      { role: "chair", attendance: "absent" },
      { vote: "approve" },
      { vote: "reject" },
      { vote: "approve" },
      { vote: "reject" },
    ]);
    expect(
      tally({
        councilSizeBasis: "official",
        councilSize: 5,
        participants: chairAbsent,
        policy: policy({ chairCastingVote: true }),
      })
    ).toMatchObject({ category: "tie", castingVoteAvailable: false });
  });
});

describe("فحصا الإغلاق T16 وربط النتيجة بالقرار (القاعدة 13)", () => {
  it("الإغلاق دون نتيجة لـ incomplete وquorum_not_met وحدهما، وإلا close_without_result_refused", () => {
    expect(closeRoundCheck({ category: "incomplete" }, { withoutResult: true })).toEqual({
      ok: true,
      withResult: false,
    });
    expect(closeRoundCheck({ category: "quorum_not_met" }, { withoutResult: true })).toEqual({
      ok: true,
      withResult: false,
    });
    for (const category of [
      "unanimous",
      "majority",
      "minority",
      "tie",
      "no_eligible_voters",
      "unanimity_undetermined",
    ] as const)
      expect(closeRoundCheck({ category }, { withoutResult: true })).toMatchObject({
        ok: false,
        stop: "close_without_result_refused",
      });
  });
  it("الإغلاق بنتيجة يرفض التصويت غير المكتمل (vote_incomplete)، ويقبل التعادل بلا ترجيح متاح وعدم النصاب فيُعاد العرض", () => {
    expect(closeRoundCheck({ category: "incomplete" }, { withoutResult: false })).toMatchObject({
      ok: false,
      stop: "vote_incomplete",
    });
    for (const category of [
      "unanimous",
      "majority",
      "minority",
      "tie",
      "quorum_not_met",
      "no_eligible_voters",
      "unanimity_undetermined",
    ] as const)
      expect(closeRoundCheck({ category }, { withoutResult: false })).toEqual({
        ok: true,
        withResult: true,
      });
    expect(
      closeRoundCheck(
        { category: "tie", castingVoteAvailable: false, castingVoteUsed: false },
        { withoutResult: false }
      )
    ).toEqual({ ok: true, withResult: true });
  });
  it("الخطوة 7: تعادل والترجيح متاح ولم يُستعمل يُطلب T17، فلا إغلاق بنتيجة tie ولا دون نتيجة (casting_vote_pending)", () => {
    const enabled = policy({ chairCastingVote: true });
    const tie = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: votes(4, 4, 2, 2, 0),
      policy: enabled,
    });
    expect(tie).toMatchObject({
      category: "tie",
      castingVoteAvailable: true,
      castingVoteUsed: false,
    });
    const pending = closeRoundCheck(tie, { withoutResult: false });
    expect(pending).toMatchObject({
      ok: false,
      stop: "tie_no_casting",
      reason: "casting_vote_pending",
    });
    if (!pending.ok) expect(pending.messageAr).toMatch(/الترجيح/);
    expect(closeRoundCheck(tie, { withoutResult: true })).toMatchObject({
      ok: false,
      stop: "close_without_result_refused",
    });
    // بعد T17 تُغلق بالفئة المرجّحة.
    const cast = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants: votes(4, 4, 2, 2, 0),
      policy: enabled,
      castingVote: { value: "approve" },
    });
    expect(closeRoundCheck(cast, { withoutResult: false })).toEqual({ ok: true, withResult: true });
    // والرئيس متنحٍّ: لا ترجيح متاح، فيُغلق tie ويُعاد العرض.
    const recused = tally({
      councilSizeBasis: "official",
      councilSize: 3,
      participants: seats([
        { role: "chair", recusal: "declared" },
        { vote: "approve" },
        { vote: "reject" },
      ]),
      policy: enabled,
    });
    expect(closeRoundCheck(recused, { withoutResult: false })).toEqual({
      ok: true,
      withResult: true,
    });
  });
  describe("الترجيح متاح في اللقطة لكن رئيسها لا يستطيع T17 الآن، فيُغلق tie ولا يعلق الطلب في awaiting_vote", () => {
    const now = new Date("2026-10-06T10:00:00Z");
    const day = 24 * 3600 * 1000;
    const enabled = policy({ chairCastingVote: true });
    const participants = votes(4, 4, 2, 2, 0);
    const tie = tally({
      councilSizeBasis: "official",
      councilSize: 4,
      participants,
      policy: enabled,
    });
    const chairMembership = (
      patch: Partial<{
        effectiveFrom: Date;
        effectiveTo: Date | null;
        committeeId: number;
        memberRole: "chair" | "member";
      }> = {}
    ) => ({
      committeeId: 7,
      userId: 1,
      memberRole: "chair" as const,
      effectiveFrom: new Date(now.getTime() - 30 * day),
      effectiveTo: null,
      ...patch,
    });
    const context = (
      patch: Partial<Parameters<typeof castingChairCanAct>[0]> = {}
    ): Parameters<typeof castingChairCanAct>[0] => ({
      participants,
      committeeId: 7,
      committeeMemberships: [chairMembership()],
      parties: { applicantUserId: 99, submittedByUserId: null },
      caseworkActors: [50],
      policy: { autoRecuseCaseworkers: true },
      now,
      ...patch,
    });
    // [الوصف، السياق، هل يستطيع]
    const rows: Array<[string, Parameters<typeof castingChairCanAct>[0], boolean]> = [
      ["رئيس اللقطة بعضوية رئاسة سارية، ليس طرفًا ولا دارسًا", context(), true],
      [
        "عضوية رئيس اللقطة انتهت أثناء الجولة (memberships.end)",
        context({
          committeeMemberships: [chairMembership({ effectiveTo: new Date(now.getTime() - 1000) })],
        }),
        false,
      ],
      [
        "العضوية الحالية عضو لا رئيس",
        context({ committeeMemberships: [chairMembership({ memberRole: "member" })] }),
        false,
      ],
      [
        "رئاسة سارية في لجنة أخرى لا لجنة الجولة",
        context({ committeeMemberships: [chairMembership({ committeeId: 8 })] }),
        false,
      ],
      [
        "رئيس اللقطة صار دارسًا للطلب (القاعدة 7 لحظتها)",
        context({ caseworkActors: [50, 1] }),
        false,
      ],
      [
        "رئيس اللقطة طرف في الطلب (أدخله بالنيابة)",
        context({ parties: { applicantUserId: 99, submittedByUserId: 1 } }),
        false,
      ],
      [
        "رئيس اللقطة متنحٍّ في المشاركين",
        context({ participants: votes(4, 4, 2, 2, 0, [{ recusal: "declared" }]) }),
        false,
      ],
      [
        "رئيس اللقطة غائب",
        context({ participants: votes(4, 4, 2, 2, 0, [{ attendance: "absent" }]) }),
        false,
      ],
      [
        "لا رئيس في اللقطة",
        context({ participants: votes(4, 4, 2, 2, 0, [{ role: "member" }]) }),
        false,
      ],
    ];
    it.each(rows)("castingChairCanAct: %s", (_label, input, expected) => {
      expect(castingChairCanAct(input)).toBe(expected);
    });

    it("رئيس لا يستطيع الترجيح: الإغلاق بنتيجة يُقبل tie فيُعاد العرض، ورئيس يستطيع (أو بلا تمرير): casting_vote_pending", () => {
      expect(tie).toMatchObject({
        category: "tie",
        castingVoteAvailable: true,
        castingVoteUsed: false,
      });
      const expired = castingChairCanAct(
        context({
          committeeMemberships: [chairMembership({ effectiveTo: new Date(now.getTime() - 1000) })],
        })
      );
      expect(closeRoundCheck(tie, { withoutResult: false, castingChairCanAct: expired })).toEqual({
        ok: true,
        withResult: true,
      });
      expect(
        closeRoundCheck(tie, {
          withoutResult: false,
          castingChairCanAct: castingChairCanAct(context()),
        })
      ).toMatchObject({ ok: false, stop: "tie_no_casting", reason: "casting_vote_pending" });
      // الغياب يُبقي الأشد، والإغلاق دون نتيجة يبقى مرفوضًا على التعادل في الحالتين.
      expect(closeRoundCheck(tie, { withoutResult: false })).toMatchObject({
        ok: false,
        reason: "casting_vote_pending",
      });
      expect(
        closeRoundCheck(tie, { withoutResult: true, castingChairCanAct: false })
      ).toMatchObject({ ok: false, stop: "close_without_result_refused" });
      // castingChairCanAct لا يفتح غير المكتمل.
      expect(
        closeRoundCheck(
          { category: "incomplete" },
          { withoutResult: false, castingChairCanAct: false }
        )
      ).toMatchObject({ ok: false, stop: "vote_incomplete" });
    });
  });

  it("minority من tally لا تقبل اعتمادًا في النمطين، وunanimous وmajority تقبل الكل", () => {
    const minority = run({ participants: votes(5, 5, 1, 4, 0) }).category;
    for (const scoreMapped of [true, false]) {
      expect(allowedDecisionResults(minority, { scoreMapped })).toEqual([
        "rejected",
        "ineligible",
        "more_information",
      ]);
      expect(
        decisionVoteConsistency("exception_approved", minority, { scoreMapped })
      ).toMatchObject({ ok: false, stop: "decision_vote_mismatch" });
    }
    expect(
      allowedDecisionResults(run({ participants: votes(5, 5, 5, 0, 0) }).category, {
        scoreMapped: true,
      })
    ).toEqual(["approved", "exception_approved", "rejected", "ineligible", "more_information"]);
    expect(isDecisionReadyCategory("majority")).toBe(true);
    expect(isDecisionReadyCategory("tie")).toBe(false);
    expect(isDecisionReadyCategory(null)).toBe(false);
  });
});
