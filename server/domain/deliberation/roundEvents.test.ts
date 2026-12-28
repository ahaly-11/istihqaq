import { describe, expect, it } from "vitest";
import { DEFAULT_VOTE_POLICY } from "@shared/workflow/votePolicy";
import {
  assertNoVoteValue,
  isRecusedValue,
  memberSnapshotOf,
  roundVotePolicy,
  snapshotEntryFor,
  snapshotFromMemberships,
  voteActiveKey,
} from "./roundEvents";

describe("سجل الجولة ومساعداتها", () => {
  it("سجل الجولة يرفض أي قيمة صوت أو مفتاح باسمه بأي عمق، ويقبل الفئة والأعداد", () => {
    expect(() => assertNoVoteValue({ voteId: 3, changed: true })).not.toThrow();
    expect(() => assertNoVoteValue({ category: "majority", counts: { present: 4 } })).not.toThrow();
    expect(() => assertNoVoteValue({ value: "x" })).toThrow(/قيمة صوت/);
    expect(() => assertNoVoteValue({ detail: { vote: 1 } })).toThrow(/قيمة صوت/);
    expect(() => assertNoVoteValue({ note: "approve" })).toThrow(/قيمة صوت/);
    expect(() => assertNoVoteValue({ list: ["ok", "abstain"] })).toThrow(/قيمة صوت/);
  });

  it("لقطة الأعضاء تُصفّى من JSON غير موثوق، ولكل مستخدم عضوية واحدة والرئاسة تغلب", () => {
    const round = {
      memberSnapshot: [
        { userId: 2, memberRole: "member" },
        { userId: "3", memberRole: "member" },
        { userId: 4, memberRole: "owner" },
        null,
        { userId: 1, memberRole: "chair" },
      ],
    };
    expect(memberSnapshotOf(round)).toEqual([
      { userId: 2, memberRole: "member" },
      { userId: 1, memberRole: "chair" },
    ]);
    expect(snapshotEntryFor(round, 1)).toEqual({ userId: 1, memberRole: "chair" });
    expect(snapshotEntryFor(round, 3)).toBeNull();
    expect(memberSnapshotOf({ memberSnapshot: "x" })).toEqual([]);
    const at = new Date("2026-10-01T00:00:00Z");
    expect(
      snapshotFromMemberships([
        { committeeId: 1, userId: 9, memberRole: "member", effectiveFrom: at, effectiveTo: null },
        { committeeId: 1, userId: 5, memberRole: "member", effectiveFrom: at, effectiveTo: null },
        { committeeId: 1, userId: 9, memberRole: "chair", effectiveFrom: at, effectiveTo: null },
      ])
    ).toEqual([
      { userId: 5, memberRole: "member" },
      { userId: 9, memberRole: "chair" },
    ]);
  });

  it("سياسة الجولة من لقطتها فوق الافتراضي الآمن، ومفتاح الصوت الساري يفصل صوت الترجيح، والتنحي المعلن والتلقائي سواء", () => {
    expect(roundVotePolicy({ votePolicySnapshot: { chairCastingVote: true } })).toEqual({
      ...DEFAULT_VOTE_POLICY,
      chairCastingVote: true,
    });
    expect(roundVotePolicy({ votePolicySnapshot: null })).toEqual({ ...DEFAULT_VOTE_POLICY });
    expect(voteActiveKey(7, 3)).toBe("7:3:0");
    expect(voteActiveKey(7, 3, true)).toBe("7:3:1");
    expect([
      isRecusedValue("auto"),
      isRecusedValue("declared"),
      isRecusedValue("none"),
      isRecusedValue(null),
    ]).toEqual([true, true, false, false]);
  });
});
