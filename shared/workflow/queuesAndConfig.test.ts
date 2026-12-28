import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { supportApplications } from "../../drizzle/schema";
import { AXIS_KEYS, AXIS_VALUES, INITIAL_AXES, applyAxisPatch } from "./axes";
import { LEGACY_APPLICATION_STATES } from "./legacyState";
import {
  CASEWORK_ACTIONABLE_STATES,
  DECIDABLE_STATES,
  DECISION_LOCKED_STATES,
  QUEUE_TABS,
  QUEUE_TAB_KEYS,
  matchesQueueTab,
  queueTabsForScope,
  type QueueTab,
} from "./queues";
import {
  administrativeCloseEligibleAt,
  completionDeadlineSchedule,
  endOfRiyadhDay,
  resolveWorkflowConfig,
  SAFE_DEFAULT_WORKFLOW_CONFIG,
  workflowConfigIssues,
} from "./workflowConfig";
import {
  APPLICANT_APPLICATION_KEYS,
  applicantApplicationProjection,
  committeeQueueRowProjection,
  keyPaths,
  pickAllowlisted,
  projectApplicationRow,
} from "./projections";
import { deriveApplicantStatus } from "./applicantStatus";

describe("قوائم الحالات وتبويبات قوائم العمل (shared/workflow/queues.ts)", () => {
  it("قوائم الحالات في الواجهة من قيم enum وحدها، بلا exception_review", () => {
    for (const list of [DECISION_LOCKED_STATES, DECIDABLE_STATES, CASEWORK_ACTIONABLE_STATES])
      for (const state of list)
        expect(LEGACY_APPLICATION_STATES as readonly string[]).toContain(state);
  });

  it("كل تبويب بشروط من قيم المحاور، وفهرسه معرّف في drizzle/schema.ts وينتهي بـ (updatedAt، id)", () => {
    const indexes = new Map(
      getTableConfig(supportApplications).indexes.map(index => [
        index.config.name,
        index.config.columns.map(column => (column as { name: string }).name),
      ])
    );
    for (const key of QUEUE_TAB_KEYS) {
      const tab: QueueTab = QUEUE_TABS[key];
      for (const axis of AXIS_KEYS)
        for (const value of (tab.predicate[axis] as readonly string[] | undefined) ?? [])
          expect(AXIS_VALUES[axis] as readonly string[], `${key}.${axis}`).toContain(value);
      const columns = indexes.get(tab.index);
      expect(columns, `${key}: ${tab.index}`).toBeDefined();
      expect(columns!.slice(-2), key).toEqual(["updatedAt", "id"]);
      expect(tab.labelAr).toMatch(/[؀-ۿ]/);
    }
  });

  it("«بانتظاري» يقرأ awaitingRole وawaitingUserId، وتبويبات مرحلة الدراسة للباحث سبعة", () => {
    const axes = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "in_progress",
    });
    expect(
      matchesQueueTab("awaiting_me", { axes, awaitingRole: "researcher", awaitingUserId: 7 }, 7)
    ).toBe(true);
    expect(
      matchesQueueTab("awaiting_me", { axes, awaitingRole: "researcher", awaitingUserId: 8 }, 7)
    ).toBe(false);
    expect(
      matchesQueueTab(
        "new",
        {
          axes: applyAxisPatch(INITIAL_AXES, { request: "submitted" }),
          awaitingRole: null,
          awaitingUserId: null,
        },
        7
      )
    ).toBe(true);
    expect(queueTabsForScope("casework")).toEqual([
      "awaiting_me",
      "new",
      "awaiting_applicant",
      "in_study",
      "ready_for_referral",
      "administratively_closed",
    ]);
  });

  it("كل طلب مقدَّم لم يكتمل تحققه يقع في تبويب للباحث غير «بانتظاري» (لا يختفي عن غير باحثه المسند)", () => {
    for (const verification of [
      "not_started",
      "in_progress",
      "conflicting",
      "incomplete",
    ] as const) {
      const axes = applyAxisPatch(INITIAL_AXES, { request: "submitted", verification });
      const tabs = queueTabsForScope("casework").filter(
        key =>
          key !== "awaiting_me" &&
          matchesQueueTab(key, { axes, awaitingRole: "researcher", awaitingUserId: 8 }, 7)
      );
      expect(tabs.length, verification).toBeGreaterThan(0);
    }
  });
});

describe("إعدادات سير العمل والمهل", () => {
  it("NULL يعني الافتراضيات الآمنة: 30 يومًا وتذكيران [7، 1] وبلا تمديد ولا مدد ولا مرفقات للجنة", () => {
    const config = resolveWorkflowConfig(null);
    expect(config).toEqual(SAFE_DEFAULT_WORKFLOW_CONFIG);
    expect(config.completion).toEqual({
      windowDays: 30,
      reminderDaysBeforeDue: [7, 1],
      researcherMayExtend: false,
      resumeWindowDays: null,
    });
    expect(config.committeeViewableDocumentTypes).toEqual([]);
    expect(config.presentationGate).toEqual({ mode: "none" });
    expect(config.voting.chairCastingVote).toBe(false);
    expect(config.voting.moreInformationTieRule).toBe("block");
  });

  it("المدقق يرفض تذكيرًا ≥ المهلة أو تذكيرًا ثانيًا ≥ الأول أو قيمة سالبة", () => {
    expect(
      workflowConfigIssues({ completion: { windowDays: 5, reminderDaysBeforeDue: [7, 1] } }).length
    ).toBeGreaterThan(0);
    expect(
      workflowConfigIssues({ completion: { windowDays: 30, reminderDaysBeforeDue: [1, 7] } }).length
    ).toBeGreaterThan(0);
    expect(workflowConfigIssues({ completion: { windowDays: -1 } }).length).toBeGreaterThan(0);
    expect(
      workflowConfigIssues({ completion: { windowDays: 14, reminderDaysBeforeDue: [7, 1] } })
    ).toEqual([]);
    expect(() =>
      resolveWorkflowConfig({ completion: { windowDays: 5, reminderDaysBeforeDue: [7, 1] } })
    ).toThrow();
    expect(resolveWorkflowConfig({ completion: { windowDays: 14 } }).completion).toMatchObject({
      windowDays: 14,
      reminderDaysBeforeDue: [7, 1],
    });
  });

  it("dueAt نهاية يوم الرياض لليوم startsAt + windowDays، والإغلاق بعد max(dueAt، التذكير الثاني + 24 ساعة) فقط", () => {
    // 23:30 بتوقيت الرياض = 20:30Z؛ يوم الرياض هو 5 أكتوبر.
    expect(endOfRiyadhDay(new Date("2026-10-05T20:30:00Z")).toISOString()).toBe(
      "2026-10-05T20:59:59.000Z"
    );
    // 22:00Z = 6 أكتوبر 01:00 بتوقيت الرياض.
    expect(endOfRiyadhDay(new Date("2026-10-05T22:00:00Z")).toISOString()).toBe(
      "2026-10-06T20:59:59.000Z"
    );
    const schedule = completionDeadlineSchedule(new Date("2026-10-05T09:00:00Z"), {
      windowDays: 30,
      reminderDaysBeforeDue: [7, 1],
    });
    expect(schedule.dueAt.toISOString()).toBe("2026-11-04T20:59:59.000Z");
    // التذكير الساعة 9 صباحًا بتوقيت الرياض (06:00Z) في يومه، لا نحو منتصف الليل.
    expect(schedule.reminder1DueAt.toISOString()).toBe("2026-10-28T06:00:00.000Z");
    expect(schedule.reminder2DueAt.toISOString()).toBe("2026-11-03T06:00:00.000Z");
    // تذكير ثانٍ أُرسل في موعده لا يؤخر الإغلاق عن نهاية المهلة.
    expect(
      administrativeCloseEligibleAt({
        dueAt: schedule.dueAt,
        reminder1SentAt: schedule.reminder1DueAt,
        reminder2SentAt: new Date("2026-11-03T06:05:00Z"),
      })!.toISOString()
    ).toBe(schedule.dueAt.toISOString());
    expect(
      administrativeCloseEligibleAt({
        dueAt: schedule.dueAt,
        reminder1SentAt: new Date("2026-10-28T21:00:00Z"),
        reminder2SentAt: null,
      })
    ).toBeNull();
    expect(
      administrativeCloseEligibleAt({
        dueAt: schedule.dueAt,
        reminder1SentAt: new Date("2026-10-28T21:00:00Z"),
        reminder2SentAt: new Date("2026-11-04T20:00:00Z"),
      })!.toISOString()
    ).toBe("2026-11-05T20:00:00.000Z");
  });
});

describe("هيكل الإسقاط: الافتراض رفض", () => {
  const row = {
    id: 1,
    referenceCode: "مرجع",
    supportTypeId: 2,
    applicantUserId: 5,
    state: "under_review",
    verifiedData: { income: 1 },
    deliberationStatus: "needs_represent",
    stopReasonCode: "data_conflict",
    assignedCaseWorkerId: 7,
    internalNote: "سر",
    futureColumn: "جديد",
    applicantData: { a: 1 },
    updatedAt: new Date(),
  };

  it("لا يمر مفتاح غير مذكور صراحة، ولو أُضيف عمود جديد للجدول", () => {
    const own = projectApplicationRow("own", row);
    for (const key of [
      "verifiedData",
      "deliberationStatus",
      "stopReasonCode",
      "assignedCaseWorkerId",
      "internalNote",
      "futureColumn",
    ])
      expect(own, key).not.toHaveProperty(key);
    expect(
      Object.keys(own).every(key => (APPLICANT_APPLICATION_KEYS as readonly string[]).includes(key))
    ).toBe(true);
    const committee = committeeQueueRowProjection(row);
    for (const key of ["applicantData", "verifiedData", "futureColumn", "internalNote"])
      expect(committee, key).not.toHaveProperty(key);
    expect(projectApplicationRow("casework", row)).toBe(row);
    expect(pickAllowlisted({ a: 1, b: 2 }, ["a"] as const)).toEqual({ a: 1 });
  });

  it("عرض المتقدم: أحداثه المسموحة برسالتها الآمنة فقط، ومرفقاته، وطلبات الاستكمال المفتوحة بلا الملاحظة الداخلية", () => {
    const axes = applyAxisPatch(INITIAL_AXES, { request: "submitted", verification: "incomplete" });
    const view = applicantApplicationProjection({
      application: row,
      applicantStatus: deriveApplicantStatus(axes, { applicationId: 1, referenceLabel: "مرجع" }),
      events: [
        {
          id: 1,
          eventType: "submitted",
          visibility: "applicant",
          message: "ملاحظة داخلية",
          applicantMessage: "استلمنا طلبك.",
          createdAt: new Date(),
        },
        {
          id: 2,
          eventType: "case_fact_recorded",
          visibility: "staff",
          message: "سر",
          createdAt: new Date(),
        },
      ],
      documents: [
        {
          id: 3,
          documentType: "identity",
          visibility: "applicant",
          uploadedByUserId: 5,
          storageUrl: "/x",
          storageKey: "k",
        },
        { id: 4, documentType: "other", visibility: "staff" },
        { id: 7, documentType: "other", visibility: "applicant", uploadedByUserId: 9 },
      ],
      completionRequests: [
        { id: 5, status: "open", items: [], applicantInstructions: "أرسل", internalNote: "سر" },
        { id: 6, status: "fulfilled", items: [] },
      ],
    });
    expect(view.events).toEqual([
      expect.objectContaining({ id: 1, applicantMessage: "استلمنا طلبك." }),
    ]);
    expect(view.events[0]).not.toHaveProperty("message");
    // مرفق بالرؤية applicant رفعه غير طرفي الطلب (الباحث قبل مرحلة الدراسة) لا يظهر للمتقدم.
    expect(view.documents.map(item => item.id)).toEqual([3]);
    expect(view.documents[0]).not.toHaveProperty("storageUrl");
    expect(view.completionRequests).toEqual([
      { id: 5, items: [], applicantInstructions: "أرسل", status: "open" },
    ]);
    expect(keyPaths(view).some(path => /internalNote|verifiedData|storageUrl/.test(path))).toBe(
      false
    );
  });
});
