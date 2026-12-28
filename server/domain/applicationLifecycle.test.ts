import { describe, expect, it } from "vitest";
import {
  decisionEligibilityError,
  decisionStateError,
  finalStateMutationError,
  isDecidableApplicationState,
  isFinalApplicationState,
  newReferenceCode,
  partyCapacityOf,
  STALE_VERIFICATION_MESSAGE,
  staleVerificationError,
  stateAfterVerification,
  verificationAfterReview,
} from "./applicationLifecycle";
import { INITIAL_AXES } from "@shared/workflow/axes";
import { deriveLegacyState, eligibilityFromOutcome } from "@shared/workflow/legacyState";

describe("مصدر حقيقة انتقالات الطلب", () => {
  it("القرار النهائي يتطلب تحققًا حديثًا: تقييم تحقق على dataRevision الحالي، والطلب القديم بلا تقييم مرقّم يُقبل ما دام لم يتغير", () => {
    expect(staleVerificationError(2, 2)).toBeNull();
    expect(staleVerificationError(3, 2)).toBe(STALE_VERIFICATION_MESSAGE);
    expect(staleVerificationError(0, null)).toBeNull();
    expect(staleVerificationError(1, null)).toBe(STALE_VERIFICATION_MESSAGE);
    expect(STALE_VERIFICATION_MESSAGE).toContain("أعد التحقق");
  });

  it("يشتق حالة التحقق من نتيجة المحرك نفسها", () => {
    expect(stateAfterVerification("incomplete")).toBe("awaiting_documents");
    expect(stateAfterVerification("eligible")).toBe("ready_for_committee");
  });

  it("يمنع اعتماد حالة غير مكتملة أو غير مؤهلة دون استثناء", () => {
    expect(decisionEligibilityError("incomplete", "approved", 0)).toContain("استكمال");
    expect(decisionEligibilityError("ineligible", "approved", 0)).toContain("استثناء");
    expect(decisionEligibilityError("ineligible", "exception_approved", 0)).toBeNull();
  });

  it("يرفض الاعتماد العادي عند وجود استثناء في قراءة اللجنة ويقبل اعتماد الاستثناء", () => {
    expect(decisionEligibilityError("needs_review", "approved", 1)).toContain("اعتماد استثناء");
    expect(decisionEligibilityError("needs_review", "exception_approved", 1)).toBeNull();
    expect(decisionEligibilityError("eligible", "approved", 0)).toBeNull();
    expect(decisionEligibilityError("ineligible", "rejected", 0)).toBeNull();
    expect(decisionEligibilityError("needs_review", "more_information", 2)).toBeNull();
  });

  it("يعرف الحالات النهائية والحالات القابلة للقرار من مصدر واحد", () => {
    for (const state of ["approved", "rejected", "ineligible", "closed"]) {
      expect(isFinalApplicationState(state)).toBe(true);
      expect(finalStateMutationError(state)).toContain("إعادة فتح قرار موثقة");
      expect(decisionStateError(state)).toContain("قرار نهائي");
    }
    for (const state of ["under_review", "ready_for_committee", "committee_voting"]) {
      expect(isDecidableApplicationState(state)).toBe(true);
      expect(finalStateMutationError(state)).toBeNull();
      expect(decisionStateError(state)).toBeNull();
    }
    // exception_review حُذفت من enum الحالة في الترحيل 0017، فلا تُعد قابلة للقرار (DECIDABLE_STATES المشتركة).
    expect(isDecidableApplicationState("exception_review")).toBe(false);
    for (const state of ["draft", "submitted", "awaiting_documents"]) {
      expect(isFinalApplicationState(state)).toBe(false);
      expect(isDecidableApplicationState(state)).toBe(false);
      expect(decisionStateError(state)).toContain("ليس جاهزًا للقرار");
    }
  });
});

describe("محاور بطاقات الطلب في مرحلة الدراسة (دوال نقية)", () => {
  it("T11: التقييم المكتمل يجعل التحقق مكتملًا، والناقص يبقيه جاريًا بسبب missing_data إلا إن كان ناقصًا بطلب استكمال", () => {
    expect(verificationAfterReview("in_progress", "eligible")).toEqual({
      verification: "complete",
      stopReasonCode: null,
    });
    expect(verificationAfterReview("in_progress", "needs_review")).toEqual({
      verification: "complete",
      stopReasonCode: null,
    });
    expect(verificationAfterReview("in_progress", "incomplete")).toEqual({
      verification: "in_progress",
      stopReasonCode: "missing_data",
    });
    expect(verificationAfterReview("incomplete", "incomplete")).toEqual({
      verification: "incomplete",
      stopReasonCode: undefined,
    });
  });

  it("الحالة القديمة المشتقة بعد T11 تطابق stateAfterVerification القائمة لكل نتيجة غير ناقصة", () => {
    for (const outcome of ["eligible", "needs_review", "ineligible"] as const) {
      const next = verificationAfterReview("in_progress", outcome);
      const axes = {
        ...INITIAL_AXES,
        request: "submitted" as const,
        verification: next.verification,
        eligibility: eligibilityFromOutcome(outcome),
      };
      expect(deriveLegacyState(axes, null)).toBe(stateAfterVerification(outcome));
    }
  });

  it("صفة الطرف: صاحب الطلب بصلاحية المتقدم، والمدخل بالنيابة بصلاحيته، ولا صفة لموظف أو لمتقدم آخر", () => {
    const app = { applicantUserId: 1, submittedByUserId: 2 };
    expect(partyCapacityOf({ id: 1, roles: ["applicant"] }, app)).toBe("own");
    expect(partyCapacityOf({ id: 2, roles: ["proxy_applicant"] }, app)).toBe("submitted");
    expect(partyCapacityOf({ id: 2, roles: ["researcher"] }, app)).toBeNull();
    expect(partyCapacityOf({ id: 3, roles: ["applicant"] }, app)).toBeNull();
    expect(
      partyCapacityOf(
        { id: 1, roles: ["applicant"] },
        { applicantUserId: 1, submittedByUserId: null }
      )
    ).toBe("own");
    expect(partyCapacityOf(null, app)).toBeNull();
  });

  it("رقم المرجع الجديد بالصيغة القائمة", () => {
    expect(newReferenceCode(new Date("2026-10-05T00:00:00Z"))).toMatch(
      /^SUP-2026-[2-9A-HJ-NP-Z]{7}$/
    );
  });
});

describe("دورة الحياة لا تحوي حراس T20i وT22 القديمة", () => {
  it("لا تصدّر الوحدة legacyDecisionGuards ولا legacyReopenGuards: فحوصهما في entryChecks.ts وحدها", async () => {
    const lifecycle = (await import("./applicationLifecycle")) as Record<string, unknown>;
    expect(lifecycle.legacyDecisionGuards).toBeUndefined();
    expect(lifecycle.legacyReopenGuards).toBeUndefined();
  });
});
