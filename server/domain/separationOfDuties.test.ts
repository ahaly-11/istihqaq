import { DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { describe, expect, it } from "vitest";
import * as sod from "./separationOfDuties";
import {
  applicantConflictError,
  applicationPartyConflictError,
  benefitApprovalError,
  benefitReviewError,
  decisionByResearcherError,
  elevationAfterAdminTotpResetError,
  lastSystemAdminError,
  policyPublishError,
  privilegedTotpResetError,
  reopenByDeciderError,
  selfAdministrationError,
  selfReviewError,
} from "./separationOfDuties";

describe("فصل المهام وتعارض المصالح", () => {
  it("يمنع صاحب الطلب من التعامل مع طلبه ويسمح لغيره", () => {
    expect(applicantConflictError(7, 7)).toContain("صاحب الطلب");
    expect(applicantConflictError(8, 7)).toBeNull();
  });

  it("يمنع صاحب الاقتراح من مراجعته ويتجاوز الاقتراحات بلا منشئ معروف", () => {
    expect(selfReviewError(3, 3)).toContain("صاحب الاقتراح");
    expect(selfReviewError(4, 3)).toBeNull();
    expect(selfReviewError(4, null)).toBeNull();
    expect(selfReviewError(4, undefined)).toBeNull();
  });
});

describe("قواعد فصل الواجبات الأساسية", () => {
  it("القاعدة 1: لا صاحب الطلب ولا من أدخله بالنيابة يتعامل معه", () => {
    expect(
      applicationPartyConflictError(7, { applicantUserId: 7, submittedByUserId: 9 })
    ).toContain("صاحب الطلب");
    expect(
      applicationPartyConflictError(9, { applicantUserId: 7, submittedByUserId: 9 })
    ).toContain("بالنيابة");
    expect(
      applicationPartyConflictError(10, { applicantUserId: 7, submittedByUserId: 9 })
    ).toBeNull();
    expect(
      applicationPartyConflictError(10, { applicantUserId: 7, submittedByUserId: null })
    ).toBeNull();
    expect(applicationPartyConflictError(10, { applicantUserId: 7 })).toBeNull();
  });

  it("القاعدة 2: الباحث الذي درس الطلب لا يسجل قراره", () => {
    expect(decisionByResearcherError(4, 4)).toContain("درس الطلب");
    expect(decisionByResearcherError(5, 4)).toBeNull();
    expect(decisionByResearcherError(5, null)).toBeNull();
    // كل من قام بعمل دراسة على الطلب لا يقرر فيه، ولو أُسند الطلب لغيره.
    expect(decisionByResearcherError(4, [7, null, 4])).toContain("درس الطلب");
    expect(decisionByResearcherError(4, [7, null])).toBeNull();
    expect(decisionByResearcherError(4, [])).toBeNull();
  });

  it("القاعدة 3: صاحب القرار لا يعيد فتحه", () => {
    expect(reopenByDeciderError(6, 6)).toContain("سجل القرار");
    expect(reopenByDeciderError(7, 6)).toBeNull();
    expect(reopenByDeciderError(7, undefined)).toBeNull();
  });

  it("القاعدة 4: المقترح والمراجع والمعتمدان أشخاص مختلفون", () => {
    expect(benefitReviewError(1, { proposerUserId: 1 })).toContain("صاحب الاقتراح");
    expect(benefitReviewError(2, { proposerUserId: 1 })).toBeNull();
    const benefit = { proposerUserId: 1, reviewerUserId: 2, approverUserIds: [3] };
    expect(benefitApprovalError(1, benefit)).toContain("مقترح المنفعة");
    expect(benefitApprovalError(2, benefit)).toContain("راجع");
    expect(benefitApprovalError(3, benefit)).toContain("الاعتمادين");
    expect(benefitApprovalError(4, benefit)).toBeNull();
    expect(benefitApprovalError(4, { proposerUserId: null })).toBeNull();
  });

  it("القاعدة 5: منشئ نسخة السياسة ومحررها الأخير لا ينشرانها", () => {
    expect(policyPublishError(1, { createdByUserId: 1, updatedByUserId: 2 })).toContain("أنشأ");
    expect(policyPublishError(2, { createdByUserId: 1, updatedByUserId: 2 })).toContain("حرر");
    expect(policyPublishError(3, { createdByUserId: 1, updatedByUserId: 2 })).toBeNull();
    expect(policyPublishError(3, { createdByUserId: null, updatedByUserId: null })).toBeNull();
  });

  it("القاعدة 6: مدير النظام لا يدير حسابه، ولا يُزال آخر مدير نظام نشط", () => {
    expect(selfAdministrationError(1, 1)).toContain("مدير النظام");
    expect(selfAdministrationError(1, 2)).toBeNull();
    expect(
      lastSystemAdminError({
        activeSystemAdmins: 1,
        targetIsActiveSystemAdmin: true,
        remainsActiveSystemAdmin: false,
      })
    ).toContain("آخر مدير نظام");
    expect(
      lastSystemAdminError({
        activeSystemAdmins: 2,
        targetIsActiveSystemAdmin: true,
        remainsActiveSystemAdmin: false,
      })
    ).toBeNull();
    expect(
      lastSystemAdminError({
        activeSystemAdmins: 1,
        targetIsActiveSystemAdmin: true,
        remainsActiveSystemAdmin: true,
      })
    ).toBeNull();
    expect(
      lastSystemAdminError({
        activeSystemAdmins: 1,
        targetIsActiveSystemAdmin: false,
        remainsActiveSystemAdmin: false,
      })
    ).toBeNull();
  });
});

describe("القاعدة 6: إعادة تسجيل TOTP بيد مدير واحد", () => {
  it("مسموحة لمدخل الطلب بالنيابة وحده أو لحساب بلا أدوار، ومرفوضة لكل دور ذي صلاحيات", () => {
    expect(privilegedTotpResetError(["proxy_applicant"])).toBeNull();
    expect(privilegedTotpResetError([])).toBeNull();
    for (const role of [
      "researcher",
      "committee_member",
      "committee_chair",
      "approval_authority",
      "finance",
      "policy_officer",
      "auditor",
      "system_admin",
    ]) {
      expect([role, privilegedTotpResetError([role])]).toEqual([
        role,
        expect.stringContaining("مشغّل الخادم"),
      ]);
    }
    expect(privilegedTotpResetError(["proxy_applicant", "finance"])).not.toBeNull();
  });

  it("لا تُمنح أدوار ذات صلاحيات لحساب أعاد المدير تسجيل تطبيقه حتى يعيد المشغّل تجهيزه، ويبقى دور مدخل بالنيابة متاحًا", () => {
    for (const role of [
      "researcher",
      "committee_member",
      "committee_chair",
      "approval_authority",
      "finance",
      "policy_officer",
      "auditor",
      "system_admin",
    ]) {
      expect([
        role,
        elevationAfterAdminTotpResetError({ totpResetByAdmin: true, roles: [role] }),
      ]).toEqual([role, expect.stringContaining("create-staff-user")]);
      expect(
        elevationAfterAdminTotpResetError({ totpResetByAdmin: false, roles: [role] })
      ).toBeNull();
    }
    expect(
      elevationAfterAdminTotpResetError({ totpResetByAdmin: true, roles: ["proxy_applicant"] })
    ).toBeNull();
    expect(
      elevationAfterAdminTotpResetError({
        totpResetByAdmin: true,
        roles: ["proxy_applicant", "researcher"],
      })
    ).not.toBeNull();
  });
});

describe("امتداد فصل الواجبات إلى أحداث الدراسة الجديدة", () => {
  it("أحداث الدراسة تشمل القديمة الثمانية وأحداث الدراسة الجديدة، وكل حدث بطاقة isCasework منها", async () => {
    const { CASEWORK_EVENT_TYPES, LEGACY_CASEWORK_EVENT_TYPES, CASE_STUDY_EVENT_TYPES } =
      await import("./separationOfDuties");
    const { CASEWORK_TRANSITION_EVENT_TYPES } = await import("@shared/workflow/transitions");
    expect(LEGACY_CASEWORK_EVENT_TYPES).toHaveLength(8);
    // أحداث الأسرة والبنود والمطالبات الأربعة الجديدة.
    expect(CASE_STUDY_EVENT_TYPES).toHaveLength(16);
    expect(new Set(CASEWORK_EVENT_TYPES).size).toBe(24);
    // تبنّي الإقرارات دراسة، فالمتبنّي يُعد دارسًا.
    expect(CASE_STUDY_EVENT_TYPES as readonly string[]).toContain("case_declarations_adopted");
    // رفع الباحث مرفقًا إلى ملف الطلب (uploadDocument) دراسة، فيُعد رافعه دارسًا (القاعدة 2).
    expect(CASE_STUDY_EVENT_TYPES as readonly string[]).toContain("case_document_uploaded");
    for (const eventType of CASEWORK_TRANSITION_EVENT_TYPES)
      expect(CASEWORK_EVENT_TYPES as readonly string[], eventType).toContain(eventType);
  });

  it("من كتب حدث ربط الأسرة أو إنهاء فرد أو إزالة بند أو تسجيل مطالبة يُعد دارسًا، وكاتب قرار البنود ليس دارسًا", async () => {
    const { CASEWORK_EVENT_TYPES, caseworkActorsFrom, decisionByResearcherError } =
      await import("./separationOfDuties");
    const events = [
      { eventType: "household_linked", actorUserId: 31 },
      { eventType: "household_member_ended", actorUserId: 32 },
      { eventType: "item_removed", actorUserId: 33 },
      { eventType: "claim_registered", actorUserId: 34 },
      { eventType: "items_decided", actorUserId: 35 },
      { eventType: "escalation_answered", actorUserId: 36 },
    ];
    const actors = caseworkActorsFrom({
      eventActorIds: events
        .filter(event => (CASEWORK_EVENT_TYPES as readonly string[]).includes(event.eventType))
        .map(event => event.actorUserId),
    });
    expect(actors).toEqual([31, 32, 33, 34]);
    for (const actor of [31, 32, 33, 34])
      expect(decisionByResearcherError(actor, actors), String(actor)).not.toBeNull();
    expect(decisionByResearcherError(35, actors)).toBeNull();
    expect(CASEWORK_EVENT_TYPES as readonly string[]).not.toContain("items_decided");
  });

  it("caseworkActorsFrom يجمع الباحث المسند وفاعلي الأحداث والأعمدة المباشرة بلا تكرار ولا فراغ", async () => {
    const { caseworkActorsFrom } = await import("./separationOfDuties");
    expect(
      caseworkActorsFrom({
        assignedCaseWorkerId: 7,
        eventActorIds: [7, null, 8],
        completionRequesterIds: [9],
        verificationAttemptActorIds: [8, 10],
      })
    ).toEqual([7, 8, 9, 10]);
    expect(caseworkActorsFrom({})).toEqual([]);
  });

  it("طلب المعلومات من القرار ليس دراسة: مصدره مستبعد من طالبي الاستكمال الدارسين", async () => {
    const { CASEWORK_EXCLUDED_COMPLETION_SOURCE } = await import("./separationOfDuties");
    expect(CASEWORK_EXCLUDED_COMPLETION_SOURCE).toBe("decision_more_information");
  });

  it("لا يحسم بند سجل القرارات من أنشأه أو حرره آخر مرة، والبذرة بلا منشئ لا تعارض", async () => {
    const { decisionRegisterResolveError } = await import("./separationOfDuties");
    expect(
      decisionRegisterResolveError(5, { createdByUserId: null, updatedByUserId: 5 })
    ).toContain("حرر");
    expect(decisionRegisterResolveError(5, { createdByUserId: 5, updatedByUserId: 6 })).toContain(
      "أنشأ"
    );
    expect(
      decisionRegisterResolveError(5, { createdByUserId: null, updatedByUserId: null })
    ).toBeNull();
    expect(decisionRegisterResolveError(5, { createdByUserId: 3, updatedByUserId: 4 })).toBeNull();
  });
});

describe("قواعد فصل الواجبات: 3 الموسعة و7 إلى 13", () => {
  const parties = { applicantUserId: 1, submittedByUserId: 2 };
  const now = new Date("2026-10-10T10:00:00Z");
  const before = new Date("2026-10-01T00:00:00Z");
  const after = new Date("2026-10-20T00:00:00Z");

  it("القاعدة 3 الموسعة: لا يعيد الفتح صاحب القرار ولا مصوّت في جولته، والصيغة القديمة باقية", async () => {
    const { reopenByDeciderError } = await import("./separationOfDuties");
    expect(reopenByDeciderError(6, 6)).toContain("سجل القرار");
    expect(reopenByDeciderError(6, { decidedByUserId: 6, roundVoterIds: [] })).toContain(
      "سجل القرار"
    );
    expect(reopenByDeciderError(7, { decidedByUserId: 6, roundVoterIds: [7, 8] })).toContain("صوّت");
    expect(reopenByDeciderError(9, { decidedByUserId: 6, roundVoterIds: [7, null] })).toBeNull();
    expect(reopenByDeciderError(9, { decidedByUserId: null })).toBeNull();
  });

  it("القاعدة 7: تنحٍّ تلقائي للطرفين ولمن درس الطلب، ولو أُرسل autoRecuseCaseworkers=false (افتراض آمن حتى الحسم)", async () => {
    const { autoRecusalReason, voterRecusalError } = await import("./separationOfDuties");
    const context = { parties, caseworkActors: [5, null], policy: { autoRecuseCaseworkers: true } };
    expect(autoRecusalReason(1, context)).toBe("party");
    expect(autoRecusalReason(2, context)).toBe("party");
    expect(autoRecusalReason(5, context)).toBe("caseworker");
    expect(autoRecusalReason(5, { ...context, policy: { autoRecuseCaseworkers: false } })).toBe(
      "caseworker"
    );
    expect(autoRecusalReason(9, context)).toBeNull();
    expect(voterRecusalError(1, context)).toContain("صاحب الطلب");
    expect(voterRecusalError(5, context)).toContain("درس الطلب");
    expect(voterRecusalError(9, context)).toBeNull();
  });

  it("القاعدة 8: مراجع الاعتراض ليس صاحب القرار ولا طرفًا ولا دارسًا ولا مصوّتًا", async () => {
    const { appealReviewerError } = await import("./separationOfDuties");
    const context = { decidedByUserId: 10, parties, caseworkActors: [5], roundVoterIds: [11, 12] };
    expect(appealReviewerError(10, context)).toContain("صاحب القرار");
    expect(appealReviewerError(1, context)).toContain("صاحب الطلب");
    expect(appealReviewerError(5, context)).toContain("درس");
    expect(appealReviewerError(12, context)).toContain("صوّت");
    expect(appealReviewerError(13, context)).toBeNull();
  });

  it("القاعدة 8: ولا من قرر الأصل الذي حلّ محله القرار المعترض عليه، ولا من أعاد فتحه، والصيغة القديمة باقية", async () => {
    const { appealReviewerError } = await import("./separationOfDuties");
    const context = {
      decidedByUserId: 10,
      parties,
      caseworkActors: [5],
      roundVoterIds: [11],
      priorDeciderIds: [20, null],
      reopenerIds: [21, undefined],
    };
    expect(appealReviewerError(20, context)).toContain("قرارًا سابقًا");
    expect(appealReviewerError(21, context)).toContain("أعاد فتح");
    // ترتيب الأسباب: صاحب القرار أولًا ولو كان في السلسلة أيضًا.
    expect(
      appealReviewerError(10, { ...context, priorDeciderIds: [10], reopenerIds: [10] })
    ).toContain("صاحب القرار");
    // المدخل بالنيابة طرف (القاعدة 1) ولو حمل appeal.review.
    expect(appealReviewerError(2, context)).toContain("بالنيابة");
    expect(appealReviewerError(22, context)).toBeNull();
    // السياق بلا الحقلين الجديدين يعمل.
    expect(
      appealReviewerError(20, {
        decidedByUserId: 10,
        parties,
        caseworkActors: [],
        roundVoterIds: [],
      })
    ).toBeNull();
  });

  it("مسجل الحكم البشري ليس طرفًا ولا عضوًا غير متنحٍّ في جولة مفتوحة، ومجيب التصعيد غير رافعه", async () => {
    const { judgmentRecorderError, escalationAnswerError, caseworkActorsFrom } =
      await import("./separationOfDuties");
    expect(judgmentRecorderError(1, { parties, activeRoundMemberIds: [] })).toContain("صاحب الطلب");
    expect(judgmentRecorderError(2, { parties, activeRoundMemberIds: [] })).toContain("بالنيابة");
    expect(judgmentRecorderError(7, { parties, activeRoundMemberIds: [7, 8] })).toContain(
      "جولة تصويت مفتوحة"
    );
    expect(judgmentRecorderError(9, { parties, activeRoundMemberIds: [7, 8] })).toBeNull();
    // من سجّل حكمًا صار «دارسًا»: يدخل caseworkActors فتمنعه القاعدتان 2 و7 ثم 8.
    expect(caseworkActorsFrom({ judgmentRecorderIds: [9, null] })).toEqual([9]);
    expect(escalationAnswerError(30, { escalatedByUserId: 30, parties })).toContain("من رفعه");
    expect(escalationAnswerError(1, { escalatedByUserId: 30, parties })).toContain("صاحب الطلب");
    expect(escalationAnswerError(31, { escalatedByUserId: 30, parties })).toBeNull();
    expect(escalationAnswerError(31, { escalatedByUserId: null, parties })).toBeNull();
  });

  it("القاعدة 9: لا يرجّح غير الرئيس ولا الرئيس المتنحي", async () => {
    const { castingVoteError } = await import("./separationOfDuties");
    expect(castingVoteError(3, { isChair: false, recused: false })).toContain("رئيس الجولة");
    expect(castingVoteError(3, { isChair: true, recused: true })).toContain("الرئيس متنحٍّ");
    expect(castingVoteError(3, { isChair: true, recused: true })).not.toMatch(
      DECISION_CODE_IN_TEXT
    );
    expect(castingVoteError(3, { isChair: true, recused: false })).toBeNull();
  });

  it("القاعدة 10: لا منح للنفس، ولا يمنح العضوية مانح الدور، ولا ينهيها من يدير جولات اللجنة", async () => {
    const { membershipGrantError } = await import("./separationOfDuties");
    expect(
      membershipGrantError(4, {
        memberUserId: 4,
        roleGrantedByUserId: 9,
        managesSessionsInCommittee: false,
      })
    ).toContain("لنفسه");
    expect(
      membershipGrantError(4, {
        memberUserId: 5,
        roleGrantedByUserId: 4,
        managesSessionsInCommittee: false,
      })
    ).toContain("لا يمنحه العضوية أيضًا");
    expect(
      membershipGrantError(4, {
        memberUserId: 5,
        roleGrantedByUserId: null,
        managesSessionsInCommittee: true,
      })
    ).toBeNull();
    expect(
      membershipGrantError(4, {
        memberUserId: 5,
        roleGrantedByUserId: 9,
        managesSessionsInCommittee: false,
      })
    ).toBeNull();
    expect(
      membershipGrantError(4, {
        memberUserId: 5,
        roleGrantedByUserId: 4,
        managesSessionsInCommittee: true,
        action: "end",
      })
    ).toContain("يدير جولات");
    expect(
      membershipGrantError(4, {
        memberUserId: 4,
        roleGrantedByUserId: null,
        managesSessionsInCommittee: false,
        action: "end",
      })
    ).toContain("بنفسه");
    expect(
      membershipGrantError(4, {
        memberUserId: 5,
        roleGrantedByUserId: 4,
        managesSessionsInCommittee: false,
        action: "end",
      })
    ).toBeNull();
  });

  it("القاعدة 11: منح التفويض بلا نفس ولا دائرية ولصاحب اعتماد غير طرف بمرجع، وبنطاق exception_approval وحده", async () => {
    const { delegationGrantError } = await import("./separationOfDuties");
    const base = {
      delegateUserId: 8,
      delegateRoles: ["approval_authority"],
      delegateIsParty: false,
      activeDelegationsToActor: [],
      documentReference: "قرار رقم 12/2026",
    };
    expect(delegationGrantError(7, base)).toBeNull();
    expect(delegationGrantError(8, base)).toContain("نفسه");
    expect(
      delegationGrantError(7, {
        ...base,
        activeDelegationsToActor: [{ grantedByUserId: 8, scope: "exception_approval" }],
      })
    ).toContain("دائري");
    expect(
      delegationGrantError(7, {
        ...base,
        activeDelegationsToActor: [{ grantedByUserId: 8, scope: "cap_override" }],
      })
    ).toBeNull();
    expect(delegationGrantError(7, { ...base, delegateRoles: ["committee_chair"] })).toContain(
      "صاحب الاعتماد"
    );
    expect(delegationGrantError(7, { ...base, delegateIsParty: true })).toContain("طرف");
    expect(delegationGrantError(7, { ...base, documentReference: "  " })).toContain("مرجع");
    expect(delegationGrantError(7, { ...base, scope: "cap_override" })).toContain("محجوز");
    expect(delegationGrantError(7, { ...base, scope: "urgent_path" })).toContain("محجوز");
  });

  it("استعمال التفويض (delegationValid): للفاعل نفسه وبالنطاق والمنتج والحد والسريان وعدم الإلغاء (اختبار IDOR)", async () => {
    const { delegationValid, delegationValidError, findValidDelegation } =
      await import("./separationOfDuties");
    const delegation = {
      id: 1,
      delegateUserId: 8,
      grantedByUserId: 7,
      scope: "exception_approval",
      supportTypeId: 3,
      maxAmount: "5000.00",
      effectiveFrom: before,
      effectiveTo: after,
      revokedAt: null,
    };
    const use = { scope: "exception_approval", supportTypeId: 3, amount: 4000, now };
    expect(delegationValid(8, delegation, use)).toBe(true);
    expect(delegationValidError(9, delegation, use)).toContain("مستخدمًا آخر");
    expect(delegationValidError(8, null, use)).toContain("لا يوجد");
    expect(delegationValidError(8, delegation, { ...use, supportTypeId: 4 })).toContain("منتج");
    expect(delegationValidError(8, delegation, { ...use, amount: 5000.01 })).toContain("حد");
    expect(delegationValidError(8, delegation, { ...use, scope: "cap_override" })).toContain(
      "نطاق"
    );
    expect(delegationValidError(8, { ...delegation, revokedAt: before }, use)).toContain("ملغى");
    expect(delegationValidError(8, delegation, { ...use, now: after })).toContain("غير سارٍ");
    expect(
      delegationValid(
        8,
        { ...delegation, supportTypeId: null, maxAmount: null },
        { ...use, supportTypeId: 99, amount: 1e9 }
      )
    ).toBe(true);
    // مبلغ غير محدد مع حدٍّ في التفويض لا يُثبت أن الحد يغطيه، فيُرفض. وبلا حد يُقبل.
    expect(
      delegationValid(8, { ...delegation, maxAmount: "5000.00" }, { ...use, amount: null })
    ).toBe(false);
    expect(delegationValidError(8, delegation, { ...use, amount: null })).toContain("غير محدد");
    expect(delegationValid(8, { ...delegation, maxAmount: null }, { ...use, amount: null })).toBe(
      true
    );
    expect(findValidDelegation(8, [delegation], { ...use, amount: null })).toBeNull();
    expect(
      findValidDelegation(
        8,
        [
          { ...delegation, revokedAt: before },
          { ...delegation, id: 2 },
        ],
        use
      )?.id
    ).toBe(2);
    expect(findValidDelegation(8, [{ ...delegation, delegateUserId: 9 }], use)).toBeNull();
  });

  it("القاعدة 12: يدير الجولة رئيس بعضوية سارية في لجنتها، ليس طرفًا ولا دارسًا؛ والصلاحية وحدها لا تكفي", async () => {
    const { chairMembershipError, sessionManagerError } = await import("./separationOfDuties");
    const memberships = [
      {
        committeeId: 1,
        userId: 20,
        memberRole: "chair" as const,
        effectiveFrom: before,
        effectiveTo: null,
      },
      {
        committeeId: 1,
        userId: 21,
        memberRole: "member" as const,
        effectiveFrom: before,
        effectiveTo: null,
      },
      {
        committeeId: 1,
        userId: 22,
        memberRole: "chair" as const,
        effectiveFrom: before,
        effectiveTo: now,
      },
      {
        committeeId: 2,
        userId: 23,
        memberRole: "chair" as const,
        effectiveFrom: before,
        effectiveTo: null,
      },
      {
        committeeId: 1,
        userId: 24,
        memberRole: "chair" as const,
        effectiveFrom: after,
        effectiveTo: null,
      },
      {
        committeeId: 1,
        userId: 5,
        memberRole: "chair" as const,
        effectiveFrom: before,
        effectiveTo: null,
      },
      {
        committeeId: 1,
        userId: 2,
        memberRole: "chair" as const,
        effectiveFrom: before,
        effectiveTo: null,
      },
    ];
    const context = {
      round: { committeeId: 1 },
      committeeMemberships: memberships,
      parties,
      caseworkActors: [5],
      now,
    };
    expect(sessionManagerError(20, context)).toBeNull();
    for (const userId of [21, 22, 23, 24, 99])
      expect([userId, sessionManagerError(userId, context)]).toEqual([
        userId,
        expect.stringContaining("عضوية رئاسة سارية"),
      ]);
    expect(sessionManagerError(2, context)).toContain("طرف");
    expect(sessionManagerError(5, context)).toContain("درس");
    // T20 وT20b وT21: شق العضوية وحده.
    expect(
      chairMembershipError(5, { committeeId: 1, committeeMemberships: memberships, now })
    ).toBeNull();
    expect(
      chairMembershipError(23, { committeeId: 1, committeeMemberships: memberships, now })
    ).not.toBeNull();
  });

  it("القاعدة 13: القرار يتبع اتجاه التصويت في النمطين، والأقلية لا تقبل اعتمادًا، وأساس الإجماع غير المحسوم يوقف نمط النقاط", async () => {
    const { decisionMatchesVoteError } = await import("./separationOfDuties");
    const { allowedDecisionResults, decisionVoteConsistency } =
      await import("@shared/workflow/votePolicy");
    for (const scoreMapped of [true, false]) {
      expect(decisionMatchesVoteError("approved", "minority", { scoreMapped })).toContain(
        "أغلبية اللجنة بعدم الموافقة"
      );
      expect(
        decisionMatchesVoteError("exception_approved", "minority", { scoreMapped })
      ).not.toBeNull();
      expect(decisionMatchesVoteError("rejected", "minority", { scoreMapped })).toBeNull();
      expect(decisionMatchesVoteError("approved", "majority", { scoreMapped })).toBeNull();
      expect(decisionMatchesVoteError("approved", "unanimous", { scoreMapped })).toBeNull();
      expect(decisionMatchesVoteError("approved", "tie", { scoreMapped })).toContain("يُعاد العرض");
      expect(
        decisionMatchesVoteError("rejected", "quorum_not_met", { scoreMapped })
      ).not.toBeNull();
      expect(decisionMatchesVoteError("approved", null, { scoreMapped })).toContain("بلا جولة");
      expect(decisionMatchesVoteError("more_information", "tie", { scoreMapped })).toBeNull();
      expect(allowedDecisionResults("minority", { scoreMapped }).sort()).toEqual([
        "ineligible",
        "more_information",
        "rejected",
      ]);
      expect(allowedDecisionResults("majority", { scoreMapped }).sort()).toEqual([
        "approved",
        "exception_approved",
        "ineligible",
        "more_information",
        "rejected",
      ]);
    }
    expect(
      decisionVoteConsistency("approved", "unanimity_undetermined", { scoreMapped: false })
    ).toEqual({ ok: true, decisionCode: "voting-unanimity-basis" });
    // في نمط النقاط مع unanimity_undetermined لا ترفض قاعدة فصل الواجبات (FORBIDDEN)، ويوقفه فحص الدخول بـ decision_required.
    expect(
      decisionMatchesVoteError("approved", "unanimity_undetermined", { scoreMapped: true })
    ).toBeNull();
    expect(
      decisionMatchesVoteError("rejected", "unanimity_undetermined", { scoreMapped: true })
    ).toBeNull();
    expect(
      decisionMatchesVoteError("approved", "unanimity_undetermined", { scoreMapped: false })
    ).toBeNull();
    expect(
      decisionVoteConsistency("approved", "unanimity_undetermined", { scoreMapped: true })
    ).toMatchObject({
      ok: false,
      stop: "decision_required",
      decisionCode: "voting-unanimity-basis",
    });
    expect(
      decisionVoteConsistency("rejected", "unanimity_undetermined", { scoreMapped: true })
    ).toMatchObject({ ok: false, stop: "decision_required" });
    expect(decisionVoteConsistency("approved", "minority", { scoreMapped: true })).toMatchObject({
      ok: false,
      stop: "decision_vote_mismatch",
    });
    expect(allowedDecisionResults("unanimity_undetermined", { scoreMapped: true })).toEqual([
      "more_information",
    ]);
  });
});

describe("الاستثناءات المسماة لكل رمز", () => {
  const { DECLARABLE_SOD_EXCEPTIONS, SOD_EXCEPTION_LABELS_AR, sodExceptionScope } = sod;
  const all = () => sodExceptionScope();
  const parties = { applicantUserId: 1, submittedByUserId: 2 };
  const appealContext = {
    decidedByUserId: 10,
    parties,
    caseworkActors: [20],
    roundVoterIds: [21],
    priorDeciderIds: [22],
    reopenerIds: [23],
    priorAppealReviewerIds: [24],
  };
  /** لكل رمز: [الاستدعاء بالنطاق، والاستدعاء الذي يبقى صلبًا مع كل الرموز]. */
  const cases: Record<
    (typeof DECLARABLE_SOD_EXCEPTIONS)[number],
    {
      relaxable: (scope?: ReturnType<typeof all>) => string | null;
      hard: (scope: ReturnType<typeof all>) => string | null;
    }
  > = {
    reopen_by_decision_party: {
      relaxable: scope =>
        sod.reopenByDeciderError(5, { decidedByUserId: 5, roundVoterIds: [5] }, scope),
      hard: () => sod.applicationPartyConflictError(1, parties),
    },
    benefit_approver_reviewed: {
      relaxable: scope =>
        sod.benefitApprovalError(5, { proposerUserId: 4, reviewerUserId: 5 }, scope),
      hard: scope => sod.benefitApprovalError(4, { proposerUserId: 4, reviewerUserId: 5 }, scope),
    },
    benefit_approver_in_decision: {
      relaxable: scope =>
        sod.benefitApprovalError(
          5,
          { proposerUserId: 4, decidedByUserId: 5, roundVoterIds: [5] },
          scope
        ),
      hard: scope =>
        sod.benefitApprovalError(5, { proposerUserId: 4, approverUserIds: [5] }, scope),
    },
    policy_publish_by_editor: {
      relaxable: scope =>
        sod.policyPublishError(5, { createdByUserId: 5, updatedByUserId: 5 }, scope),
      hard: () => null,
    },
    register_resolve_by_editor: {
      relaxable: scope =>
        sod.decisionRegisterResolveError(5, { createdByUserId: 5, updatedByUserId: 5 }, scope),
      hard: () => null,
    },
    admin_self_roles: {
      relaxable: scope => sod.selfRoleChangeError(5, 5, ["system_admin", "policy_officer"], scope),
      hard: scope => sod.selfRoleChangeError(5, 5, ["policy_officer"], scope),
    },
    admin_unenrolled_credential_reset: {
      relaxable: scope =>
        sod.privilegedTotpResetError(["approval_authority"], {
          totpEverEnrolled: false,
          hasEverSignedIn: false,
          allRolesGrantedByActor: true,
          createdByActorUnchanged: true,
          scope,
        }),
      hard: scope =>
        sod.privilegedTotpResetError(["approval_authority"], {
          totpEverEnrolled: false,
          hasEverSignedIn: true,
          allRolesGrantedByActor: true,
          createdByActorUnchanged: true,
          scope,
        }),
    },
    appeal_reviewer_extended: {
      relaxable: scope => sod.appealReviewerError(20, appealContext, scope),
      hard: scope => sod.appealReviewerError(10, appealContext, scope),
    },
    committee_membership_single_manager: {
      relaxable: scope =>
        sod.membershipGrantError(
          5,
          {
            memberUserId: 5,
            roleGrantedByUserId: 5,
            managesSessionsInCommittee: false,
            action: "grant",
          },
          scope
        ),
      hard: scope =>
        sod.membershipGrantError(
          5,
          {
            memberUserId: 5,
            roleGrantedByUserId: null,
            managesSessionsInCommittee: false,
            action: "end",
          },
          scope
        ),
    },
    delegation_self_record: {
      relaxable: scope =>
        sod.delegationGrantError(
          5,
          {
            delegateUserId: 5,
            delegateRoles: ["approval_authority"],
            delegateIsParty: false,
            activeDelegationsToActor: [],
            documentReference: "قرار المجلس 1",
            maxAmount: 3000,
            effectiveTo: new Date("2027-01-01"),
          },
          scope
        ),
      hard: scope =>
        sod.delegationGrantError(
          5,
          {
            delegateUserId: 5,
            delegateRoles: ["approval_authority"],
            delegateIsParty: false,
            activeDelegationsToActor: [],
            documentReference: "قرار المجلس 1",
            maxAmount: null,
            effectiveTo: null,
          },
          scope
        ),
    },
    escalation_self_answer: {
      relaxable: scope => sod.escalationAnswerError(5, { escalatedByUserId: 5, parties }, scope),
      hard: scope => sod.escalationAnswerError(1, { escalatedByUserId: 1, parties }, scope),
    },
  };

  it("القائمة مغلقة بأحد عشر رمزًا، ولكل رمز اسم عربي بلا حرف لاتيني", () => {
    expect(DECLARABLE_SOD_EXCEPTIONS).toHaveLength(11);
    expect(Object.keys(cases).sort()).toEqual([...DECLARABLE_SOD_EXCEPTIONS].sort());
    for (const key of DECLARABLE_SOD_EXCEPTIONS)
      expect([key, SOD_EXCEPTION_LABELS_AR[key]]).toEqual([
        key,
        expect.not.stringMatching(/[A-Za-z]/),
      ]);
  });

  it.each(DECLARABLE_SOD_EXCEPTIONS)(
    "%s: بلا نطاق يُرفض، وبالرمز يُسمح ويُسجَّل في used، ورمز غيره لا يسمح",
    key => {
      expect(cases[key].relaxable()).not.toBeNull();
      const scope = sodExceptionScope([key]);
      expect(cases[key].relaxable(scope)).toBeNull();
      expect(scope.used).toEqual([key]);
      const other = sodExceptionScope(DECLARABLE_SOD_EXCEPTIONS.filter(item => item !== key));
      expect(cases[key].relaxable(other)).not.toBeNull();
    }
  );

  it.each(
    DECLARABLE_SOD_EXCEPTIONS.filter(
      key => !["policy_publish_by_editor", "register_resolve_by_editor"].includes(key)
    )
  )("%s: الشق الصلب في الدالة نفسها يبقى مرفوضًا مع كل الرموز", key => {
    expect(cases[key].hard(all())).not.toBeNull();
  });

  it("الشقوق الصلبة الأخرى لا تقبل نطاقًا أصلًا: صاحب القرار لا يراجع الاعتراض، والمقترح لا يعتمد، ومن اعتمد لا يعتمد ثانية، والطرف", () => {
    const scope = all();
    expect(sod.appealReviewerError(10, appealContext, scope)).toContain("صاحب القرار");
    expect(sod.appealReviewerError(1, appealContext, scope)).toContain("صاحب الطلب");
    expect(sod.benefitApprovalError(4, { proposerUserId: 4 }, scope)).toContain("مقترح");
    expect(
      sod.benefitApprovalError(5, { proposerUserId: 4, approverUserIds: [5] }, scope)
    ).toContain("الاعتمادين");
    expect(sod.escalationAnswerError(2, { escalatedByUserId: 2, parties }, scope)).toContain(
      "بالنيابة"
    );
    expect(scope.used).toEqual([]);
  });

  it("admin_unenrolled_credential_reset مضيَّق بشروطه مجتمعة (ومنها: أنشأه الفاعل نفسه ولم تتغير أدواره ولا أعادت الأداة تجهيزه)، ولا يشمل المدقق ولا مدير النظام", () => {
    const ok = {
      totpEverEnrolled: false,
      hasEverSignedIn: false,
      allRolesGrantedByActor: true,
      createdByActorUnchanged: true,
    };
    for (const [conditions, roles] of [
      [{ ...ok, totpEverEnrolled: true }, ["approval_authority"]],
      [{ ...ok, hasEverSignedIn: true }, ["researcher"]],
      [{ ...ok, allRolesGrantedByActor: false }, ["finance"]],
      [{ ...ok, createdByActorUnchanged: false }, ["approval_authority"]],
      [ok, ["auditor"]],
      [ok, ["system_admin"]],
    ] as const) {
      expect(sod.privilegedTotpResetError([...roles], { ...conditions, scope: all() })).toContain(
        "مشغّل الخادم"
      );
    }
    expect(
      sod.privilegedTotpResetError(["approval_authority"], { ...ok, scope: all() })
    ).toBeNull();
  });

  it("التفويض للنفس يشترط الحد والأجل مع الرمز، وبلا رمز يبقى «لا يفوّض أحد نفسه»", () => {
    const base = {
      delegateUserId: 5,
      delegateRoles: ["approval_authority"],
      delegateIsParty: false,
      activeDelegationsToActor: [],
      documentReference: "قرار",
    };
    expect(
      sod.delegationGrantError(5, { ...base, maxAmount: 1000, effectiveTo: new Date() })
    ).toContain("نفسه");
    expect(sod.delegationGrantError(5, { ...base, maxAmount: 1000 }, all())).toBe(
      sod.SELF_DELEGATION_LIMITS_MESSAGE
    );
    expect(sod.delegationGrantError(5, { ...base, effectiveTo: new Date() }, all())).toBe(
      sod.SELF_DELEGATION_LIMITS_MESSAGE
    );
    expect(
      sod.delegationGrantError(5, { ...base, maxAmount: 0, effectiveTo: new Date() }, all())
    ).toBeNull();
  });

  it("مدير النظام: إزالة دوره عن حسابه صلبة، ومنع التعطيل الذاتي باقٍ في selfAdministrationError", () => {
    expect(sod.selfRoleChangeError(5, 5, ["policy_officer"], all())).toBe(
      sod.SELF_ROLES_KEEP_ADMIN_MESSAGE
    );
    expect(sod.selfRoleChangeError(5, 6, ["policy_officer"])).toBeNull();
    expect(sod.selfAdministrationError(5, 5)).toContain("تعطيله");
  });
});
