import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPLICANT_EVENT_MESSAGES,
  FREE_TEXT_VARIABLES,
  NOTIFICATION_KINDS,
  NOTIFICATION_TEMPLATES,
  TEMPLATE_VARIABLES,
  dedupeKeys,
  notificationDedupeKey,
  pickTemplateValues,
  placeholdersIn,
  renderNotification,
  type NotificationKind,
} from "./notificationTemplates";
import {
  MISSING_STOP_REASONS,
  STOP_REASONS,
  STOP_REASON_CODES,
  stopReasonApplicantMessage,
  stopReasonStaffMessage,
} from "./stopReasons";
import { LEGACY_COMPLETION_REQUEST } from "./legacyState";

const FORBIDDEN_FOR_APPLICANT = ["تصويت", "أصوات", "باحث"];
const SENSITIVE = ["ريال", "مبلغ", "حساب بنكي", "آيبان", "تشخيص", "مرض"];

describe("قوالب الإشعارات (privacy-and-retention)", () => {
  it.each(NOTIFICATION_KINDS)(
    "%s: المتغيرات المستعملة معلنة، والمعلنة من القائمة المغلقة، والنص عربي بلا لاتيني خارج المتغيرات",
    kind => {
      const template: (typeof NOTIFICATION_TEMPLATES)[NotificationKind] & { actionPath?: string } =
        NOTIFICATION_TEMPLATES[kind];
      const used = new Set([
        ...placeholdersIn(template.titleAr),
        ...placeholdersIn(template.bodyAr),
        ...placeholdersIn(template.actionPath ?? ""),
      ]);
      for (const name of Array.from(used))
        expect(template.variables as readonly string[], `${kind}: ${name}`).toContain(name);
      for (const name of template.variables)
        expect(TEMPLATE_VARIABLES as readonly string[]).toContain(name);
      for (const text of [template.titleAr, template.bodyAr]) {
        expect(text.replace(/\{[A-Za-z]+\}/g, "")).not.toMatch(/[A-Za-z_]/);
        for (const word of SENSITIVE) expect(text, `${kind}: ${word}`).not.toContain(word);
      }
      if (template.audience === "applicant")
        for (const word of FORBIDDEN_FOR_APPLICANT)
          expect(template.bodyAr + template.titleAr, `${kind}: ${word}`).not.toContain(word);
      if (template.actionPath) expect(template.actionPath.startsWith("/")).toBe(true);
    }
  );

  it("applicantReasonAr المتغير الحر الوحيد، ولا يظهر إلا في القوالب التي تذكره بالاسم (القرار والفصل في الاعتراض)", () => {
    expect(FREE_TEXT_VARIABLES).toEqual(["applicantReasonAr"]);
    const withReason = NOTIFICATION_KINDS.filter(kind =>
      (NOTIFICATION_TEMPLATES[kind].variables as readonly string[]).includes("applicantReasonAr")
    ).sort();
    expect(withReason).toEqual(
      ["appeal_resolved", "decision_recorded", "decision_recorded_appealable"].sort()
    );
    for (const kind of withReason) expect(NOTIFICATION_TEMPLATES[kind].audience).toBe("applicant");
  });

  it("لا قالب للموظفين يحمل نصًا حرًا أو بيانات المتقدم، ولا متغير لملاحظة الموظف أصلًا", () => {
    expect(TEMPLATE_VARIABLES as readonly string[]).not.toContain("note");
    expect(TEMPLATE_VARIABLES as readonly string[]).not.toContain("internalNote");
    // ruleLabelAr وrolesAr من قائمتين مغلقتين في الكود (SOD_EXCEPTION_LABELS_AR وROLE_LABELS_AR)، لا نص يكتبه إنسان.
    for (const kind of NOTIFICATION_KINDS.filter(
      item => NOTIFICATION_TEMPLATES[item].audience === "staff"
    ))
      for (const name of NOTIFICATION_TEMPLATES[kind].variables)
        expect([
          "referenceLabel",
          "applicationId",
          "decisionCode",
          "ruleLabelAr",
          "rolesAr",
        ]).toContain(name);
  });

  it("قالب الاستثناء العام بلا مرجع طلب ولا مسار طلب، وقالب الطلبات يحمله، ومفاتيح منع التكرار بالمستلم", () => {
    expect(NOTIFICATION_TEMPLATES.sod_exception_used.variables).toEqual(["ruleLabelAr"]);
    expect("actionPath" in NOTIFICATION_TEMPLATES.sod_exception_used).toBe(false);
    expect(
      renderNotification("sod_exception_used_application", {
        ruleLabelAr: "اعتماد المنفعة ممن راجع اقتراحها",
        referenceLabel: "SUP-1",
        applicationId: 7,
      })
    ).toMatchObject({ actionPath: "/application/7" });
    expect(
      renderNotification("register_blocking_released", { decisionCode: "nafaqa-minimum-amount" })
        .body
    ).toContain("يبقى غير محسوم");
    expect(dedupeKeys.sodException(5, 9)).toBe("sod:5:9");
    expect(dedupeKeys.sensitiveRole(5, 9)).toBe("role:5:9");
    expect(dedupeKeys.sodException(5, 9)).not.toBe(dedupeKeys.sodException(5, 10));
  });

  it("renderNotification يملأ القالب، ويرفض متغيرًا غير معلن أو قيمة ناقصة، ويقص السبب إلى 500 حرف", () => {
    const rendered = renderNotification("completion_requested", {
      referenceLabel: "مرجع طلب مسجل",
      applicationId: 9,
      itemsAr: "صورة الهوية",
      dueAtAr: "20 أكتوبر 2026 الساعة 11:59 م",
    });
    expect(rendered).toMatchObject({
      kind: "completion_requested",
      audience: "applicant",
      actionPath: "/application/9/complete",
    });
    expect(rendered.body).toContain("صورة الهوية");
    expect(rendered.body).not.toContain("{");
    expect(() =>
      renderNotification("completion_requested", {
        referenceLabel: "م",
        applicationId: 9,
        itemsAr: "ب",
      })
    ).toThrow();
    expect(() =>
      renderNotification("application_submitted", {
        referenceLabel: "م",
        applicationId: 9,
        applicantReasonAr: "نص",
      } as never)
    ).toThrow();
    const long = renderNotification("decision_recorded", {
      referenceLabel: "م",
      applicationId: 1,
      applicantReasonAr: "س".repeat(900),
    });
    expect(long.body.length).toBeLessThan(600);
  });

  it("مفاتيح منع التكرار بصيغ ومعها المستلم (القيد فريد على الجدول كله)، وطولها ≤ 160", () => {
    expect(dedupeKeys.transition(12, 5)).toBe("t:12:5");
    expect(dedupeKeys.reminder(3, 2, 50)).toBe("deadline:3:r2:50");
    // التذكير نفسه للمتقدم وللمدخل بالنيابة مفتاحان مختلفان، فلا يُسقط أحدهما.
    expect(dedupeKeys.reminder(3, 1, 50)).not.toBe(dedupeKeys.reminder(3, 1, 51));
    expect(dedupeKeys.expire(3, 50)).toBe("deadline:3:expire:50");
    expect(dedupeKeys.resume(7, "2026-10-05", 9)).toBe("resume:7:2026-10-05:9");
    expect(dedupeKeys.periodic(4, 9)).toBe("periodic:4:due:9");
    expect(
      dedupeKeys.register("nafaqa-minimum-amount", 99, 2_147_483_647).length
    ).toBeLessThanOrEqual(160);
    expect(
      notificationDedupeKey({ scheme: "transition" }, { eventId: 12, recipientUserId: 5 })
    ).toBe("t:12:5");
    expect(
      notificationDedupeKey(
        { scheme: "deadline_reminder", deadlineId: 3, index: 2 },
        { eventId: 12, recipientUserId: 5 }
      )
    ).toBe("deadline:3:r2:5");
    expect(
      notificationDedupeKey(
        { scheme: "deadline_expire", deadlineId: 3 },
        { eventId: 12, recipientUserId: 5 }
      )
    ).toBe("deadline:3:expire:5");
    // التمديد التلقائي له مفتاحه، فلا يُسقط التذكير الذي يليه في الدفعة نفسها ولا يُسقطه التذكير.
    expect(
      notificationDedupeKey(
        { scheme: "deadline_auto_extend", deadlineId: 3, index: 1 },
        { eventId: 12, recipientUserId: 5 }
      )
    ).toBe("deadline:3:x1:5");
    expect(dedupeKeys.autoExtend(3, 1, 5)).not.toBe(dedupeKeys.reminder(3, 1, 5));
    expect(
      notificationDedupeKey(
        { scheme: "periodic", decisionId: 4 },
        { eventId: 12, recipientUserId: 5 }
      )
    ).toBe("periodic:4:due:5");
  });

  it("pickTemplateValues يمرر المتغيرات المعلنة وحدها، فيقبلها renderNotification من مجموعة قيم أكبر", () => {
    const all = {
      referenceLabel: "مرجع",
      applicationId: 3,
      itemsAr: "صورة الهوية",
      dueAtAr: "20 أكتوبر",
      statusHeadlineAr: "عبارة",
      applicantReasonAr: "سبب",
    };
    expect(pickTemplateValues("decision_recorded_generic", all)).toEqual({
      referenceLabel: "مرجع",
      applicationId: 3,
    });
    expect(
      renderNotification(
        "more_information_requested",
        pickTemplateValues("more_information_requested", all)
      ).body
    ).toContain("صورة الهوية");
    expect(
      renderNotification(
        "decision_recorded_generic",
        pickTemplateValues("decision_recorded_generic", all)
      ).body
    ).not.toContain("سبب");
  });

  it("رسائل الأحداث للمتقدم عربية، ونصا submitted وdecision_recorded وطلب الاستكمال المرحّل هي تمامًا ما تكتبه 0017", () => {
    const sql = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "..", "drizzle", "0017_workflow_axes.sql"),
      "utf8"
    );
    expect(sql).toContain(`'${APPLICANT_EVENT_MESSAGES.submitted}'`);
    expect(sql).toContain(`'${APPLICANT_EVENT_MESSAGES.decision_recorded}'`);
    // إشعار القرار ورسالة حدثه تحيلان إلى النتيجة التي تعرضها الصفحة الآن، لا إلى «تفاصيل» لا تعرضها.
    for (const text of [
      APPLICANT_EVENT_MESSAGES.decision_recorded,
      renderNotification("decision_recorded_generic", { referenceLabel: "مرجع", applicationId: 1 })
        .body,
    ]) {
      expect(text).toContain("لمعرفة النتيجة");
      expect(text).not.toContain("لمعرفة التفاصيل");
    }
    // الطلب المرحّل لا يحيل إلى إشعار سابق لم يسمِّ شيئًا.
    for (const text of [
      LEGACY_COMPLETION_REQUEST.item.labelAr,
      LEGACY_COMPLETION_REQUEST.applicantInstructions,
    ])
      expect(text).not.toContain("آخر إشعار");
    expect(sql).not.toContain("آخر إشعار وصلك");
    for (const text of [
      LEGACY_COMPLETION_REQUEST.item.labelAr,
      LEGACY_COMPLETION_REQUEST.item.howToSubmitAr,
      LEGACY_COMPLETION_REQUEST.applicantInstructions,
      LEGACY_COMPLETION_REQUEST.internalNote,
      LEGACY_COMPLETION_REQUEST.item.code,
    ])
      expect(sql).toContain(`'${text}'`);
    for (const message of Object.values(APPLICANT_EVENT_MESSAGES)) {
      expect(message).not.toMatch(/[A-Za-z_]/);
      for (const word of FORBIDDEN_FOR_APPLICANT) expect(message).not.toContain(word);
    }
  });
});

describe("رموز التوقف", () => {
  it("القائمة المغلقة تشمل رموز التصميم كلها، ولكل رمز رسالة موظف عربية", () => {
    for (const code of [
      "missing_documents",
      "missing_data",
      "data_conflict",
      "technical_failure",
      "out_of_scope",
      "evidence_pending",
      "open_mandatory_task",
      "decision_required",
      "policy_not_effective",
      "intake_suspended",
      "version_changed",
      "party_conflict",
      "sod_violation",
      "recused",
      "final_state_locked",
      "reopening_required",
      "package_stale",
      "quorum_not_met",
      "vote_incomplete",
      "tie_no_casting",
      "unanimity_undetermined",
      "no_eligible_voters",
      "membership_inactive",
      "presentation_gate_below",
      "amount_exceeds_presented",
      "cap_exceeded",
      "delegation_missing",
      "appeal_window_closed",
      "appeal_open",
      "completion_timeout",
      "state_conflict",
      "idempotency_conflict",
      "decision_vote_mismatch",
      "not_session_manager",
      "completion_open",
      "evidence_expired",
      "cap_scope_unresolved",
      "unmapped_option",
      "disbursement_disabled",
    ])
      expect(STOP_REASON_CODES, code).toContain(code);
    for (const code of STOP_REASON_CODES) expect(stopReasonStaffMessage(code)).toMatch(/[؀-ۿ]/);
    expect(MISSING_STOP_REASONS.sort()).toEqual(["missing_data", "missing_documents"]);
    expect(stopReasonStaffMessage("unknown_code")).toMatch(/[؀-ۿ]/);
  });

  it("رسائل المتقدم آمنة: عربية بلا لاتيني، ولا تذكر التصويت أو الباحث، ولا تُعطى لرموز فصل الواجبات الداخلية", () => {
    for (const code of STOP_REASON_CODES) {
      const message = stopReasonApplicantMessage(code);
      if (message === null) continue;
      expect(message, code).not.toMatch(/[A-Za-z_]/);
      for (const word of FORBIDDEN_FOR_APPLICANT) expect(message, code).not.toContain(word);
    }
    for (const code of [
      "party_conflict",
      "sod_violation",
      "recused",
      "quorum_not_met",
      "decision_vote_mismatch",
    ] as const)
      expect(stopReasonApplicantMessage(code)).toBeNull();
    expect(Object.keys(STOP_REASONS).length).toBe(STOP_REASON_CODES.length);
  });
});

describe("قوالب الإشعار حسب الجمهور", () => {
  it("كل قالب متاح للرسائل النصية جمهوره المتقدم (الاستكمال والتذكيرات والإغلاق والقرار)", () => {
    const sms = NOTIFICATION_KINDS.filter(
      kind => NOTIFICATION_TEMPLATES[kind].smsEligible
    ) as NotificationKind[];
    for (const kind of sms) expect(NOTIFICATION_TEMPLATES[kind].audience, kind).toBe("applicant");
    expect(sms).toEqual(
      expect.arrayContaining([
        "completion_requested",
        "completion_reminder_1",
        "completion_reminder_2",
        "administratively_closed",
        "decision_recorded",
      ])
    );
  });
});
