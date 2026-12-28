import { describe, expect, it } from "vitest";
import { INITIAL_AXES, applyAxisPatch } from "./axes";
import {
  CardOutputError,
  applicantStatusChanged,
  assertHandlerTemplateValues,
  assertNoRecipientKindCollision,
  resolveDedupeScope,
  selectDeadlineEffects,
  selectNotificationRules,
  templateVariableSource,
} from "./outputs";
import { TRANSITIONS } from "./transitions";

const submitted = applyAxisPatch(INITIAL_AXES, {
  request: "submitted",
  verification: "incomplete",
});

describe("اختيار مخرجات البطاقة (shared/workflow/outputs.ts)", () => {
  it("المعالج لا يرسل نوعًا لم تعلنه البطاقة، و[] يُسكت الإشعارات، ونوعان لمستخدم واحد خطأ", () => {
    expect(() =>
      selectNotificationRules(TRANSITIONS.send_reminder, {
        axesAfter: submitted,
        applicantStatusChanged: true,
        handlerNotify: ["decision_recorded"],
      })
    ).toThrow(CardOutputError);
    expect(
      selectNotificationRules(TRANSITIONS.request_completion, {
        axesAfter: submitted,
        applicantStatusChanged: true,
        handlerNotify: [],
      })
    ).toEqual([]);
    expect(() =>
      selectNotificationRules(TRANSITIONS.send_reminder, {
        axesAfter: submitted,
        applicantStatusChanged: true,
        handlerNotify: ["completion_reminder_1", "completion_reminder_2"],
      })
    ).toThrow(/نوعين/);
    expect(() =>
      assertNoRecipientKindCollision("x", [
        { recipients: "applicant", kind: "application_submitted" },
        { recipients: "beneficiary_if_proxy_actor", kind: "proxy_submitted_notice" },
      ])
    ).toThrow();
  });

  it("آثار المهل: الاختيار الافتراضي بـ when، والمعالج يختار من المعلن فقط", () => {
    const interim = TRANSITIONS.record_decision_interim;
    expect(
      selectDeadlineEffects(interim, {
        axesAfter: submitted,
        handlerDeadlines: [{ op: "open", kind: "completion" }],
      })
    ).toHaveLength(1);
    expect(() =>
      selectDeadlineEffects(interim, {
        axesAfter: submitted,
        handlerDeadlines: [{ op: "open", kind: "appeal_window" }],
      })
    ).toThrow(CardOutputError);
    expect(selectDeadlineEffects(TRANSITIONS.withdraw, { axesAfter: submitted })).toEqual([
      { op: "cancel_open", kinds: ["completion"] },
    ]);
  });

  it("الأثر optional لا يُطبق افتراضيًا، ويطبقه المعالج بتسميته (مهلة الاعتراض في T20 من مرحلة المنفعة)", () => {
    const decided = applyAxisPatch(INITIAL_AXES, {
      request: "decided",
      verification: "complete",
      deliberation: "concluded",
      eligibility: "meets",
    });
    expect(selectDeadlineEffects(TRANSITIONS.record_decision, { axesAfter: decided })).toEqual([
      { op: "cancel_open", kinds: ["completion"] },
    ]);
    expect(
      selectDeadlineEffects(TRANSITIONS.record_decision, {
        axesAfter: decided,
        handlerDeadlines: [
          { op: "cancel_open", kinds: ["completion"] },
          { op: "open", kind: "appeal_window" },
        ],
      }).map(effect => effect.op)
    ).toEqual(["cancel_open", "open"]);
    expect(
      selectNotificationRules(TRANSITIONS.record_decision, {
        axesAfter: decided,
        applicantStatusChanged: true,
      }).map(rule => rule.kind)
    ).toEqual(["decision_recorded", "decision_recorded"]);
    expect(
      selectNotificationRules(TRANSITIONS.record_decision, {
        axesAfter: decided,
        applicantStatusChanged: true,
        handlerNotify: ["decision_recorded_appealable"],
      }).map(rule => rule.kind)
    ).toEqual(["decision_recorded_appealable", "decision_recorded_appealable"]);
  });

  it("مصدر كل متغير، والمعالج يُلزم بـ handlerValues للقواعد المختارة وحدها", () => {
    expect(templateVariableSource(TRANSITIONS.send_reminder, "dueAtAr")).toBe("open_deadline");
    expect(templateVariableSource(TRANSITIONS.auto_extend_deadline, "dueAtAr")).toBe(
      "open_deadline"
    );
    expect(templateVariableSource(TRANSITIONS.request_completion, "itemsAr")).toBe("handler");
    expect(templateVariableSource(TRANSITIONS.record_decision, "appealDueAtAr")).toBe(
      "open_deadline"
    );
    expect(templateVariableSource(TRANSITIONS.submit, "statusHeadlineAr")).toBe("executor");
    expect(templateVariableSource(TRANSITIONS.submit, "dueAtAr")).toBeNull();
    const rules = selectNotificationRules(TRANSITIONS.request_completion, {
      axesAfter: submitted,
      applicantStatusChanged: true,
    });
    expect(() => assertHandlerTemplateValues(TRANSITIONS.request_completion, rules, {})).toThrow(
      /itemsAr/
    );
    expect(() =>
      assertHandlerTemplateValues(TRANSITIONS.request_completion, rules, { itemsAr: "  " })
    ).toThrow(CardOutputError);
    expect(() =>
      assertHandlerTemplateValues(TRANSITIONS.request_completion, rules, { itemsAr: "صورة الهوية" })
    ).not.toThrow();
    expect(() =>
      assertHandlerTemplateValues(TRANSITIONS.send_reminder, [], undefined)
    ).not.toThrow();
  });

  it("مفتاح منع التكرار: البطاقة الافتراضية transition، وT08 وT09 يلزمهما نطاق المهلة من المعالج", () => {
    expect(resolveDedupeScope(TRANSITIONS.submit, undefined)).toEqual({ scheme: "transition" });
    expect(() =>
      resolveDedupeScope(TRANSITIONS.submit, { scheme: "deadline_expire", deadlineId: 1 })
    ).toThrow(CardOutputError);
    expect(() => resolveDedupeScope(TRANSITIONS.send_reminder, undefined)).toThrow(CardOutputError);
    expect(
      resolveDedupeScope(TRANSITIONS.send_reminder, {
        scheme: "deadline_reminder",
        deadlineId: 4,
        index: 1,
      })
    ).toEqual({ scheme: "deadline_reminder", deadlineId: 4, index: 1 });
    expect(() =>
      resolveDedupeScope(TRANSITIONS.administrative_close, {
        scheme: "deadline_reminder",
        deadlineId: 4,
        index: 1,
      })
    ).toThrow(CardOutputError);
  });

  it("تغير عبارة المتقدم يُحسب بالسياق نفسه قبل الخطوة وبعدها", () => {
    const context = { applicationId: 1, referenceLabel: "مرجع" };
    const inProgress = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "in_progress",
    });
    expect(
      applicantStatusChanged(
        inProgress,
        applyAxisPatch(inProgress, { verification: "conflicting" }),
        context
      )
    ).toBe(true);
    expect(
      applicantStatusChanged(
        inProgress,
        applyAxisPatch(inProgress, { eligibility: "meets" }),
        context
      )
    ).toBe(false);
  });
});
