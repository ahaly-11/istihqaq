import type { Role } from "@shared/permissions";
import { describe, expect, it } from "vitest";
import {
  applicationReadScope,
  applicationReadScopes,
  applicationReadScopesFor,
  applicationViewFor,
  canReadApplication,
  canReadDocument,
  committeeCanSee,
  documentVisibleInScope,
  isStaffReadScope,
  reviewQueueFilter,
  reviewQueueScope,
} from "./applicationAccess";

const user = (id: number, ...roles: Role[]) => ({ id, roles });
/** طلب أُحيل إلى اللجنة (المداولة in_preparation) ما لم يُذكر غير ذلك؛ نطاق اللجنة في مرحلة اللجنة بالمحاور لا بالحالة. */
const app = (
  state: string,
  applicantUserId = 1,
  submittedByUserId: number | null = null,
  deliberationStatus = "in_preparation",
  currentDecisionId: number | null = null
) => ({ state, applicantUserId, submittedByUserId, deliberationStatus, currentDecisionId });

describe("نطاق قراءة الطلبات (privacy-and-retention: الاطلاع بقدر الحاجة)", () => {
  it("المتقدم يقرأ طلبه فقط، بعرض المتقدم المنقّح", () => {
    expect(applicationReadScope(user(1, "applicant"), app("draft", 1))).toBe("own");
    expect(canReadApplication(user(2, "applicant"), app("draft", 1))).toBe(false);
    expect(isStaffReadScope(applicationReadScope(user(1, "applicant"), app("draft", 1)))).toBe(
      false
    );
  });

  it("مدخل الطلب بالنيابة يقرأ ما أدخله فقط، لا طلبات غيره ولا الطلبات بلا مُدخل", () => {
    expect(applicationReadScope(user(5, "proxy_applicant"), app("submitted", 1, 5))).toBe(
      "submitted"
    );
    expect(canReadApplication(user(5, "proxy_applicant"), app("submitted", 1, 6))).toBe(false);
    expect(canReadApplication(user(5, "proxy_applicant"), app("submitted", 1, null))).toBe(false);
    expect(
      canReadApplication(user(5, "proxy_applicant"), { state: "submitted", applicantUserId: 1 })
    ).toBe(false);
  });

  it("صفة الطرف تحدد النطاق: المدخل بالنيابة الباحث أو عضو اللجنة يقرأ ما أدخله بنطاق submitted وحده، وطلبات غيره بنطاق الموظف", () => {
    expect(
      applicationReadScope(user(5, "proxy_applicant", "researcher"), app("under_review", 1, 5))
    ).toBe("submitted");
    expect(
      applicationReadScopesFor(user(5, "proxy_applicant", "researcher"), app("under_review", 1, 5))
    ).toEqual(["submitted"]);
    expect(
      applicationReadScope(
        user(5, "proxy_applicant", "committee_member"),
        app("ready_for_committee", 1, 5)
      )
    ).toBe("submitted");
    expect(
      applicationReadScope(user(5, "proxy_applicant", "researcher"), app("under_review", 1, 6))
    ).toBe("casework");
    // طرف بلا صلاحية صفته (دور المدخل سُحب) لا يأخذ عرض الموظف لطلبه.
    expect(applicationReadScope(user(5, "researcher"), app("under_review", 1, 5))).toBeNull();
    expect(applicationReadScope(user(1, "researcher"), app("under_review", 1))).toBeNull();
    const staffDocument = {
      visibility: "staff" as const,
      uploadState: "submitted" as const,
      documentType: "other",
      uploadedByUserId: 9,
    };
    expect(
      canReadDocument(
        user(5, "proxy_applicant", "researcher"),
        app("under_review", 1, 5),
        staffDocument
      )
    ).toBe(false);
    expect(
      canReadDocument(
        user(5, "proxy_applicant", "researcher"),
        app("under_review", 1, 6),
        staffDocument
      )
    ).toBe(true);
  });

  it("الباحث يرى كل الطلبات، وصاحب الاعتماد والمدقق يريان الكل", () => {
    for (const state of ["draft", "submitted", "under_review", "approved"]) {
      expect(applicationReadScope(user(9, "researcher"), app(state))).toBe("casework");
      expect(applicationReadScope(user(9, "approval_authority"), app(state))).toBe("all");
      expect(applicationReadScope(user(9, "auditor"), app(state))).toBe("all");
    }
  });

  it("مرحلة اللجنة: عضو اللجنة يرى ما أُحيل إليه أو قُرر فيه فقط، بالمحاور لا بالحالة المشتقة", () => {
    const member = user(9, "committee_member");
    for (const deliberation of [
      "in_preparation",
      "awaiting_vote",
      "awaiting_decision",
      "needs_represent",
      "concluded",
    ]) {
      expect(
        applicationReadScope(member, app("ready_for_committee", 1, null, deliberation)),
        deliberation
      ).toBe("committee");
    }
    // قبل الإحالة لا يُرى ولو كانت الحالة المشتقة «جاهز للجنة»، ولا المسحوب أو المغلق إداريًا قبلها.
    for (const state of [
      "under_review",
      "ready_for_committee",
      "closed",
      "draft",
      "submitted",
      "awaiting_documents",
    ]) {
      expect(canReadApplication(member, app(state, 1, null, "not_required")), state).toBe(false);
    }
    // قرار بلا جولة (عدم العرض T21) يبقى ظاهرًا للجنة لمراجعة القرارات.
    expect(applicationReadScope(member, app("ineligible", 1, null, "not_required", 41))).toBe(
      "committee"
    );
    // مستدعٍ لم يحمل المحورين: الرفض الآمن.
    expect(canReadApplication(member, { state: "ready_for_committee", applicantUserId: 1 })).toBe(
      false
    );
    expect(committeeCanSee({ deliberationStatus: "not_required", currentDecisionId: null })).toBe(
      false
    );
    expect(committeeCanSee({ deliberationStatus: "not_required", currentDecisionId: 3 })).toBe(
      true
    );
  });

  it("مصدر قرار عدم العرض (T21) لصاحب decision.record وحده: المقدَّم المكتمل التحقق غير المحال يراه الرئيس لا العضو", () => {
    // nonPresentationCandidate يحسبه المستدعي (nonPresentationAccess.ts): البوابة دون الحد على تقييم حديث وعضوية رئاسة سارية.
    const t21Source = {
      ...app("under_review", 1, null, "not_required"),
      requestStatus: "submitted",
      verificationStatus: "complete",
      nonPresentationCandidate: true,
    };
    expect(applicationReadScope(user(9, "committee_chair"), t21Source)).toBe("committee");
    // بلا الشرط المحسوب (فوق الحد، أو تقييم قديم، أو دور بلا عضوية رئاسة) لا امتداد: الرفض الآمن.
    for (const flag of [false, undefined])
      expect(
        applicationReadScope(user(9, "committee_chair"), {
          ...t21Source,
          nonPresentationCandidate: flag,
        })
      ).toBeNull();
    expect(
      reviewQueueFilter("committee", { roles: ["committee_chair"] })!({
        ...t21Source,
        nonPresentationCandidate: false,
      })
    ).toBe(false);
    expect(canReadApplication(user(9, "committee_member"), t21Source)).toBe(false);
    // تحقق غير مكتمل، أو مسودة، أو مسحوب: لا يراه الرئيس قبل الإحالة.
    for (const patch of [
      { verificationStatus: "in_progress" },
      { verificationStatus: "incomplete" },
      { requestStatus: "draft" },
      { requestStatus: "withdrawn" },
      { requestStatus: "administratively_closed" },
    ]) {
      expect(
        canReadApplication(user(9, "committee_chair"), { ...t21Source, ...patch }),
        JSON.stringify(patch)
      ).toBe(false);
    }
    // الرئيس طرفًا في الطلب لا يأخذ نطاق اللجنة.
    expect(applicationReadScope(user(1, "committee_chair"), t21Source)).toBeNull();
    expect(reviewQueueFilter("committee", { roles: ["committee_chair"] })!(t21Source)).toBe(true);
    expect(reviewQueueFilter("committee", { roles: ["committee_member"] })!(t21Source)).toBe(false);
  });

  it("مدير النظام والمالية لا يقرآن تفاصيل الطلبات، والزائر لا يقرأ شيئًا", () => {
    expect(canReadApplication(user(9, "system_admin"), app("approved"))).toBe(false);
    expect(canReadApplication(user(9, "finance"), app("approved"))).toBe(false);
    expect(canReadApplication(user(9, "policy_officer"), app("approved"))).toBe(false);
    expect(canReadApplication(null, app("approved"))).toBe(false);
    expect(applicationReadScopes(null)).toEqual([]);
  });

  it("الأدوار المتعددة: يُختار الأوسع، فعضو لجنة وباحث يرى الكل بعرض الموظف", () => {
    expect(
      applicationReadScopes(user(9, "committee_member", "researcher", "proxy_applicant"))
    ).toEqual(["casework", "committee", "submitted"]);
    expect(applicationReadScope(user(9, "committee_member", "researcher"), app("draft"))).toBe(
      "casework"
    );
    // مدخل بالنيابة وعضو لجنة: يرى ما أدخله بعرض المتقدم في كل مراحله، ولا يأخذ حزمة اللجنة له وإن صار جاهزًا للقرار.
    expect(
      applicationReadScope(user(5, "committee_member", "proxy_applicant"), app("draft", 1, 5))
    ).toBe("submitted");
    expect(
      applicationReadScope(user(5, "committee_member", "proxy_applicant"), app("approved", 1, 5))
    ).toBe("submitted");
    expect(
      applicationReadScope(user(5, "committee_member", "proxy_applicant"), app("approved", 1, 6))
    ).toBe("committee");
  });
});

describe("نطاق قائمة المراجعة", () => {
  it("الباحث وصاحب الاعتماد والمدقق بلا تصفية، واللجنة بما أُحيل إليها أو قُرر فيه، وغيرهم لا قائمة لهم", () => {
    expect(reviewQueueScope(user(1, "researcher"))).toBe("casework");
    expect(reviewQueueScope(user(1, "auditor"))).toBe("all");
    expect(reviewQueueScope(user(1, "committee_chair"))).toBe("committee");
    expect(reviewQueueScope(user(1, "committee_chair", "approval_authority"))).toBe("all");
    expect(reviewQueueFilter("casework", { roles: ["researcher"] })).toBeNull();
    expect(reviewQueueFilter("all", { roles: ["auditor"] })).toBeNull();
    expect(
      reviewQueueFilter("committee", { roles: ["committee_member"] })!(
        app("approved", 1, null, "concluded")
      )
    ).toBe(true);
    expect(
      reviewQueueFilter("committee", { roles: ["committee_member"] })!(
        app("ready_for_committee", 1, null, "not_required")
      )
    ).toBe(false);
    for (const roles of [
      ["applicant"],
      ["proxy_applicant"],
      ["finance"],
      ["system_admin"],
      ["policy_officer"],
    ] as Role[][])
      expect(reviewQueueScope({ roles })).toBeNull();
    expect(reviewQueueScope(null)).toBeNull();
  });
});

describe("إسقاط النطاق والمرفقات", () => {
  const doc = (patch: Record<string, unknown> = {}) => ({
    visibility: "applicant" as const,
    uploadState: null,
    documentType: "identity",
    uploadedByUserId: 1,
    ...patch,
  });

  it("نوع العرض لكل نطاق: المتقدم ومدخله، واللجنة، والموظف", () => {
    expect(
      ["own", "submitted", "committee", "casework", "all"].map(scope =>
        applicationViewFor(scope as never)
      )
    ).toEqual(["applicant", "applicant", "committee", "staff", "staff"]);
    expect(
      applicationReadScopesFor(
        user(5, "committee_member", "proxy_applicant"),
        app("approved", 1, 5)
      )
    ).toEqual(["submitted"]);
    expect(
      applicationReadScopesFor(
        user(5, "committee_member", "proxy_applicant"),
        app("approved", 1, 6)
      )
    ).toEqual(["committee"]);
    expect(applicationReadScopesFor(null, app("approved"))).toEqual([]);
  });

  it("اللجنة لا تفتح إلا مرفقًا أثبت المستدعي أنه في حزمة جولة هي عضو في لقطتها (committeeDocumentVisible)، ولا مرحليًا، ولا خارج حالات اللجنة", () => {
    const member = user(9, "committee_member");
    expect(canReadDocument(member, app("ready_for_committee"), doc())).toBe(false);
    expect(
      canReadDocument(member, app("ready_for_committee"), doc(), {
        committeeDocumentVisible: false,
      })
    ).toBe(false);
    expect(
      canReadDocument(member, app("ready_for_committee"), doc({ documentType: "other" }), {
        committeeDocumentVisible: true,
      })
    ).toBe(true);
    expect(
      canReadDocument(member, app("ready_for_committee"), doc(), { committeeDocumentVisible: true })
    ).toBe(true);
    expect(
      canReadDocument(member, app("ready_for_committee"), doc({ uploadState: "staged" }), {
        committeeDocumentVisible: true,
      })
    ).toBe(false);
    expect(
      canReadDocument(member, app("submitted", 1, null, "not_required"), doc(), {
        committeeDocumentVisible: true,
      })
    ).toBe(false);
  });

  it("مرفق الموظف لا يعود للمتقدم، والمرحلي لا يراه الموظف ولا يراه من جهة المتقدم إلا رافعه", () => {
    expect(
      canReadDocument(user(1, "applicant"), app("submitted"), doc({ visibility: "staff" }))
    ).toBe(false);
    expect(
      canReadDocument(user(9, "researcher"), app("submitted"), doc({ visibility: "staff" }))
    ).toBe(true);
    expect(
      canReadDocument(user(9, "researcher"), app("submitted"), doc({ uploadState: "staged" }))
    ).toBe(false);
    expect(
      canReadDocument(
        user(1, "applicant"),
        app("submitted", 1, 5),
        doc({ uploadState: "staged", uploadedByUserId: 1 })
      )
    ).toBe(true);
    expect(
      canReadDocument(
        user(1, "applicant"),
        app("submitted", 1, 5),
        doc({ uploadState: "staged", uploadedByUserId: 5 })
      )
    ).toBe(false);
    expect(
      canReadDocument(
        user(5, "proxy_applicant"),
        app("submitted", 1, 5),
        doc({ uploadState: "staged", uploadedByUserId: 5 })
      )
    ).toBe(true);
    expect(documentVisibleInScope("all", 9, doc({ uploadState: "submitted" }))).toBe(true);
    expect(canReadDocument(user(9, "system_admin"), app("submitted"), doc())).toBe(false);
  });

  it("مرفق رفعه الباحث قبل مرحلة الدراسة بالرؤية الافتراضية applicant لا يعود للمتقدم ولا للمدخل، ولا مرفق بلا رافع أو بلا طرفين", () => {
    const legacy = doc({ uploadedByUserId: 77 });
    expect(canReadDocument(user(1, "applicant"), app("submitted", 1, 5), legacy)).toBe(false);
    expect(canReadDocument(user(5, "proxy_applicant"), app("submitted", 1, 5), legacy)).toBe(false);
    expect(canReadDocument(user(77, "researcher"), app("submitted", 1, 5), legacy)).toBe(true);
    expect(
      canReadDocument(user(1, "applicant"), app("submitted", 1, 5), doc({ uploadedByUserId: null }))
    ).toBe(false);
    expect(
      canReadDocument(
        user(1, "applicant"),
        app("submitted", 1, 5),
        doc({ uploadedByUserId: undefined })
      )
    ).toBe(false);
    expect(
      canReadDocument(user(1, "applicant"), app("submitted", 1, 5), doc({ visibility: undefined }))
    ).toBe(false);
    expect(
      canReadDocument(user(1, "applicant"), app("submitted", 1, 5), doc({ uploadedByUserId: 5 }))
    ).toBe(true);
    expect(
      canReadDocument(
        user(5, "proxy_applicant"),
        app("submitted", 1, 5),
        doc({ uploadedByUserId: 1 })
      )
    ).toBe(true);
    expect(documentVisibleInScope("own", 1, doc())).toBe(false);
    expect(
      documentVisibleInScope("own", 1, doc(), {
        parties: { applicantUserId: 1, submittedByUserId: null },
      })
    ).toBe(true);
  });
});
