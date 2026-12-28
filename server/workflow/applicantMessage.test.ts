/**
 * رسالة المتقدم في خطه الزمني تحمل سبب القرار المعاين (applicantReasonAr) لبطاقتَي T20 وT21 وحدهما
 * وبالمعيار الآمن نفسه الذي تعرض به عبارة المتقدم السبب (safeReason)، فلا يدخل الخط الزمني نص داخلي.
 */
import { describe, expect, it } from "vitest";
import { APPLICANT_EVENT_MESSAGES } from "@shared/workflow/notificationTemplates";
import { TRANSITIONS } from "@shared/workflow/transitions";
import { applicantEventMessageFor } from "./executor";

const REASON = "استوفت الحالة شروط البرنامج بحسب تقييم اللجنة وتصويتها.";

describe("applicantEventMessageFor", () => {
  it("T20 وT21: نص القالب ثم «السبب:» بالسبب المعاين", () => {
    for (const card of [TRANSITIONS.record_decision, TRANSITIONS.record_non_presentation]) {
      const message = applicantEventMessageFor(card, "decision_recorded", {
        applicantReasonAr: REASON,
      });
      expect(message).toBe(`${APPLICANT_EVENT_MESSAGES.decision_recorded}\nالسبب: ${REASON}`);
    }
  });

  it("سبب فيه حروف لاتينية (رمز داخلي محتمل) أو فارغ يُسقط، ويبقى نص القالب وحده", () => {
    for (const applicantReasonAr of [
      "القرار بحسب voting-council-size و decision_required",
      "   ",
      undefined,
    ]) {
      expect(
        applicantEventMessageFor(TRANSITIONS.record_decision, "decision_recorded", {
          applicantReasonAr,
        })
      ).toBe(APPLICANT_EVENT_MESSAGES.decision_recorded);
    }
  });

  it("بطاقة لا تعلن applicantReasonAr (T20b بنودها itemsAr) لا تضيف سببًا ولو مُرِّر", () => {
    const card = TRANSITIONS.record_more_information;
    const key = card.outputs.applicantEventMessage ?? card.outputs.event;
    expect(applicantEventMessageFor(card, key, { applicantReasonAr: REASON })).toBe(
      APPLICANT_EVENT_MESSAGES[key as keyof typeof APPLICANT_EVENT_MESSAGES]
    );
  });

  it("السبب يُقص إلى 500 حرف", () => {
    const long = "سبب ".repeat(200);
    const message = applicantEventMessageFor(TRANSITIONS.record_decision, "decision_recorded", {
      applicantReasonAr: long,
    });
    expect(message.split("\nالسبب: ")[1].length).toBe(500);
  });
});
