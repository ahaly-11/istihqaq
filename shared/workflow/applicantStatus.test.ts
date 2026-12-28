import { describe, expect, it } from "vitest";
import {
  AXIS_KEYS,
  AXIS_VALUES,
  INITIAL_AXES,
  allAxesCombinations,
  applyAxisPatch,
  type Axes,
} from "./axes";
import {
  APPLICANT_STATUS_FREE_TEXT,
  APPLICANT_STATUS_VARIABLES,
  DECIDED_HEADLINE_AR,
  DECISION_REASON_APPEAL_AR,
  DECISION_REASON_CONTACT_AR,
  deriveApplicantStatus,
  type ApplicantStatus,
  type ApplicantStatusCode,
  type ApplicantStatusContext,
} from "./applicantStatus";
import { DECISION_RESULTS } from "./legacyState";
import { FREE_TEXT_VARIABLES, TEMPLATE_VARIABLES } from "./notificationTemplates";

/** قيم المحاور كلها لاتينية، ففحص «لا حرف لاتيني» يغطيها؛ ويبقى فحصها بالاسم صريحًا تحسبًا لتسمية عربية لقيمة مستقبلًا. */
const AXIS_WORDS = new RegExp(
  `(^|[^A-Za-z_])(${Array.from(new Set(AXIS_KEYS.flatMap(axis => [...AXIS_VALUES[axis]]))).join("|")})([^A-Za-z_]|$)`
);
const FORBIDDEN_WORDS = ["تصويت", "أصوات", "باحث"];
const now = new Date("2026-10-05T09:00:00Z");
const contexts: ApplicantStatusContext[] = [
  { applicationId: 7, referenceLabel: "مرجع طلب مسجل", now },
  {
    applicationId: 7,
    referenceLabel: "مرجع طلب مسجل",
    now,
    openCompletionItemsAr: ["صورة الهوية", "كشف الحساب"],
    dueAt: new Date("2026-10-20T20:59:59Z"),
    decisionResult: "rejected",
    applicantReasonAr: "لم يكتمل شرط الدخل وفق المعيار المعتمد",
    appealWindowEndsAt: new Date("2026-11-01T00:00:00Z"),
    hasActiveSuspension: false,
  },
  {
    applicationId: 7,
    referenceLabel: "مرجع طلب مسجل",
    now,
    decisionResult: "approved",
    hasActiveSuspension: true,
  },
];

/** النصوص التي يراها المتقدم (المسار ليس نصًا معروضًا). */
const visibleTexts = (status: ApplicantStatus) => [
  status.headlineAr,
  status.detailAr ?? "",
  status.nextAction?.labelAr ?? "",
];

function assertSafe(status: ApplicantStatus, combo: Axes) {
  if (!status.headlineAr.trim()) throw new Error(`عبارة فارغة لـ ${JSON.stringify(combo)}`);
  for (const text of visibleTexts(status)) {
    if (/[A-Za-z_]/.test(text)) throw new Error(`نص لاتيني «${text}» لـ ${JSON.stringify(combo)}`);
    for (const word of FORBIDDEN_WORDS)
      if (text.includes(word)) throw new Error(`كلمة ممنوعة «${word}» في «${text}»`);
    if (AXIS_WORDS.test(text)) throw new Error(`قيمة محور في «${text}»`);
  }
  if (status.nextAction && !status.nextAction.path.startsWith("/"))
    throw new Error("مسار الإجراء ليس داخليًا نسبيًا");
}

describe("عبارة المتقدم deriveApplicantStatus", () => {
  it("خاصية: لكل تركيبة محاور (403,200) ولكل سياق، الناتج غير فارغ ولا يظهر رمزًا داخليًا ولا يذكر التصويت أو الباحث", () => {
    let checked = 0;
    for (const combo of allAxesCombinations()) {
      for (const context of contexts) {
        assertSafe(deriveApplicantStatus(combo, context), combo);
        checked += 1;
      }
    }
    expect(checked).toBe(403_200 * contexts.length);
  });

  it("كل قاعدة من القواعد الثلاث عشرة (ومنها المسودة الناقصة) قابلة للبلوغ بتركيبة وسياق مناسبين", () => {
    const reached = new Set<ApplicantStatusCode>();
    const results = [null, ...DECISION_RESULTS];
    for (const combo of allAxesCombinations()) {
      for (const decisionResult of results) {
        for (const hasActiveSuspension of [false, true])
          reached.add(
            deriveApplicantStatus(combo, {
              applicationId: 1,
              referenceLabel: "مرجع",
              decisionResult,
              hasActiveSuspension,
              now,
            }).code
          );
      }
      if (combo.request === "draft") {
        const status = deriveApplicantStatus(combo, {
          applicationId: 1,
          referenceLabel: "مرجع",
          stopReasonCode: "missing_data",
          now,
        });
        assertSafe(status, combo);
        reached.add(status.code);
      }
    }
    expect([...reached].sort()).toEqual(
      [
        "administratively_closed",
        "appeal_in_review",
        "approved_amount_in_approval",
        "approved_awaiting_disbursement",
        "completion_required",
        "decided",
        "draft",
        "draft_incomplete",
        "received",
        "reverification_due",
        "under_review",
        "with_committee",
        "withdrawn",
      ].sort()
    );
  });

  it("المسودة المرحّلة التي قُدّمت فعلًا (stopReasonCode=missing_data) تقول «أكمل بيانات طلبك» لا «لم يُقدَّم بعد»", () => {
    const draft = applyAxisPatch(INITIAL_AXES, { request: "draft" });
    expect(
      deriveApplicantStatus(draft, {
        applicationId: 4,
        referenceLabel: "مرجع",
        stopReasonCode: "missing_data",
        now,
      })
    ).toMatchObject({
      code: "draft_incomplete",
      headlineAr: "أكمل بيانات طلبك",
      detailAr: "أكمل بيانات طلبك ثم قدّمه.",
      nextAction: { kind: "complete_draft", path: "/apply?draft=4" },
    });
    expect(
      deriveApplicantStatus(draft, {
        applicationId: 4,
        referenceLabel: "مرجع",
        stopReasonCode: "missing_documents",
        now,
      }).code
    ).toBe("draft_incomplete");
    expect(
      deriveApplicantStatus(draft, {
        applicationId: 4,
        referenceLabel: "مرجع",
        stopReasonCode: "party_conflict",
        now,
      }).code
    ).toBe("draft");
    expect(
      deriveApplicantStatus(draft, { applicationId: 4, referenceLabel: "مرجع", now }).headlineAr
    ).toBe("طلبك محفوظ ولم يُقدَّم بعد");
  });

  it("الترتيب كما في التصميم، والإجراء التالي لكل حالة تحتاجه", () => {
    const at = (patch: Partial<Axes>, context: Partial<ApplicantStatusContext> = {}) =>
      deriveApplicantStatus(applyAxisPatch(INITIAL_AXES, patch), {
        applicationId: 12,
        referenceLabel: "مرجع طلب مسجل",
        now,
        ...context,
      });
    expect(at({})).toMatchObject({
      code: "draft",
      nextAction: { kind: "complete_draft", labelAr: "أكمل التقديم" },
    });
    expect(at({ request: "administratively_closed" })).toMatchObject({
      code: "administratively_closed",
      nextAction: { kind: "request_resume", labelAr: "اطلب الاستئناف" },
    });
    const incomplete = at(
      { request: "submitted", verification: "incomplete" },
      { openCompletionItemsAr: ["صورة الهوية"], dueAt: new Date("2026-10-20T20:59:59Z") }
    );
    expect(incomplete).toMatchObject({
      code: "completion_required",
      nextAction: { kind: "provide_completion", path: "/application/12/complete" },
    });
    expect(incomplete.headlineAr).toContain("نحتاج منك: صورة الهوية");
    expect(incomplete.headlineAr).toContain("آخر موعد");
    expect(incomplete.headlineAr).toContain("الساعة");
    expect(
      at({ request: "decided", appeal: "under_review" }, { decisionResult: "rejected" }).code
    ).toBe("appeal_in_review");
    expect(
      at(
        { request: "decided", grant: "approved" },
        { decisionResult: "approved", hasActiveSuspension: true }
      ).code
    ).toBe("reverification_due");
    expect(at({ request: "decided", grant: "approved" }, { decisionResult: "approved" }).code).toBe(
      "approved_awaiting_disbursement"
    );
    expect(
      at({ request: "decided", grant: "proposed" }, { decisionResult: "exception_approved" }).code
    ).toBe("approved_amount_in_approval");
    const rejected = at(
      { request: "decided" },
      {
        decisionResult: "rejected",
        applicantReasonAr: "لم يكتمل شرط الدخل",
        appealWindowEndsAt: new Date("2026-11-01T00:00:00Z"),
      }
    );
    expect(rejected).toMatchObject({
      code: "decided",
      headlineAr: "صدر القرار في طلبك: لم يكتمل شرط الدخل",
      nextAction: { kind: "file_appeal", path: "/application/12/appeal" },
    });
    expect(
      at(
        { request: "decided" },
        { decisionResult: "rejected", appealWindowEndsAt: new Date("2026-10-01T00:00:00Z") }
      ).nextAction
    ).toBeUndefined();
    expect(
      at({ request: "submitted", verification: "complete", deliberation: "needs_represent" })
        .headlineAr
    ).toBe("طلبك مكتمل وهو قيد دراسة اللجنة");
    expect(at({ request: "submitted", verification: "conflicting" })).toMatchObject({
      code: "under_review",
      detailAr: "وقد نتواصل معك لتوضيح بعض البيانات",
    });
    expect(at({ request: "submitted" }).headlineAr).toBe("استلمنا طلبك برقم مرجع طلب مسجل");
  });

  it("القرار السلبي بلا سبب معدّ للمتقدم يذكر النتيجة نفسها، فعبارة الرفض غير عبارة عدم الأهلية، ومعها طريق معرفة السبب", () => {
    const decided = applyAxisPatch(INITIAL_AXES, {
      request: "decided",
      verification: "complete",
      eligibility: "does_not_meet",
      deliberation: "concluded",
    });
    const rejected = deriveApplicantStatus(decided, {
      applicationId: 1,
      referenceLabel: "مرجع",
      decisionResult: "rejected",
      now,
    });
    const ineligible = deriveApplicantStatus(decided, {
      applicationId: 1,
      referenceLabel: "مرجع",
      decisionResult: "ineligible",
      now,
    });
    expect(rejected).toMatchObject({
      code: "decided",
      headlineAr: DECIDED_HEADLINE_AR.rejected,
      detailAr: DECISION_REASON_CONTACT_AR,
      tone: "neutral",
    });
    expect(ineligible).toMatchObject({
      code: "decided",
      headlineAr: DECIDED_HEADLINE_AR.ineligible,
      detailAr: DECISION_REASON_CONTACT_AR,
    });
    expect(rejected.headlineAr).not.toBe(ineligible.headlineAr);
    expect(rejected.headlineAr).not.toBe("صدر القرار في طلبك");
    expect(ineligible.headlineAr).not.toBe("صدر القرار في طلبك");
    for (const status of [rejected, ineligible])
      expect(`${status.headlineAr} ${status.detailAr}`).not.toMatch(/[A-Za-z_]/);
    // ومع مهلة اعتراض قائمة لا يُوجَّه إلى فريق الدعم «لطلب المراجعة» والاعتراض متاح في الصفحة نفسها.
    const appealable = deriveApplicantStatus(decided, {
      applicationId: 1,
      referenceLabel: "مرجع",
      decisionResult: "rejected",
      appealWindowEndsAt: new Date(now.getTime() + 86_400_000),
      now,
    });
    expect(appealable).toMatchObject({
      code: "decided",
      headlineAr: DECIDED_HEADLINE_AR.rejected,
      detailAr: DECISION_REASON_APPEAL_AR,
      nextAction: { kind: "file_appeal" },
    });
    expect(appealable.detailAr).not.toContain("طلب مراجعته");
    expect(appealable.detailAr).toContain("الاعتراض");
    // بلا نتيجة معروفة تبقى العبارة العامة، ومع السبب المعدّ للمتقدم يُعرض السبب نفسه.
    expect(
      deriveApplicantStatus(decided, { applicationId: 1, referenceLabel: "مرجع", now }).headlineAr
    ).toBe(DECIDED_HEADLINE_AR.unknown);
    expect(
      deriveApplicantStatus(decided, {
        applicationId: 1,
        referenceLabel: "مرجع",
        decisionResult: "ineligible",
        applicantReasonAr: "لم يكتمل شرط الإقامة",
        now,
      })
    ).toMatchObject({ headlineAr: "صدر القرار في طلبك: لم يكتمل شرط الإقامة" });
  });

  it("سبب القرار هو المتغير الحر الوحيد، ويُسقط إن حوى رمزًا لاتينيًا، وهو في قائمة متغيرات القوالب صراحة", () => {
    expect([...APPLICANT_STATUS_FREE_TEXT]).toEqual(["applicantReasonAr"]);
    expect(APPLICANT_STATUS_VARIABLES).toContain("applicantReasonAr");
    expect(TEMPLATE_VARIABLES).toContain("applicantReasonAr");
    expect(FREE_TEXT_VARIABLES).toEqual(["applicantReasonAr"]);
    const decided = applyAxisPatch(INITIAL_AXES, { request: "decided" });
    expect(
      deriveApplicantStatus(decided, {
        applicationId: 1,
        referenceLabel: "مرجع",
        decisionResult: "rejected",
        applicantReasonAr: "outcome=ineligible",
        now,
      }).headlineAr
    ).toBe(DECIDED_HEADLINE_AR.rejected);
    expect(
      deriveApplicantStatus(decided, {
        applicationId: 1,
        referenceLabel: "مرجع",
        decisionResult: "rejected",
        applicantReasonAr: "س".repeat(800),
        now,
      }).headlineAr.length
    ).toBeLessThanOrEqual("صدر القرار في طلبك: ".length + 500);
  });
});

describe("حقول datetime-local بتوقيت الرياض", () => {
  it("القيمة تُقرأ بتوقيت الرياض أيًّا كانت منطقة الجهاز، وتعود كما هي", async () => {
    const { fromRiyadhLocalInput, riyadhLocalInputValue } = await import("./applicantStatus");
    expect(fromRiyadhLocalInput("2026-11-01T09:30")?.toISOString()).toBe(
      "2026-11-01T06:30:00.000Z"
    );
    expect(fromRiyadhLocalInput("2026-11-01T09:30:15")?.toISOString()).toBe(
      "2026-11-01T06:30:15.000Z"
    );
    expect(fromRiyadhLocalInput("")).toBeNull();
    expect(fromRiyadhLocalInput("2026-13-40T99:99")).toBeNull();
    expect(fromRiyadhLocalInput("غير صالح")).toBeNull();
    expect(riyadhLocalInputValue(new Date("2026-11-01T21:15:00Z"))).toBe("2026-11-02T00:15");
    expect(riyadhLocalInputValue(fromRiyadhLocalInput("2026-11-01T09:30")!)).toBe(
      "2026-11-01T09:30"
    );
  });
});
