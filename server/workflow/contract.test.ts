import { describe, expect, it } from "vitest";
import {
  APPLICANT_GENERIC_WORKFLOW_MESSAGE,
  canonicalInputHash,
  canonicalJson,
  errorCodeForStop,
  idempotencyActorFor,
  idempotencyKeyInput,
  assertIdempotencyKeyAllowed,
  systemContext,
  systemIdempotencyKey,
  workflowCauseOf,
  workflowError,
  workflowFrozen,
  WorkflowStopError,
  type TransitionInput,
} from "./contract";
import { executeTransition, runTransitions } from "./executor";
import {
  JOB_NAMES,
  JOB_REGISTRY,
  jobsEnabled,
  jobsForBeat,
  jobsIntervalSeconds,
} from "../jobs/registry";
import type { TrpcContext } from "../_core/context";
import { TRPCError } from "@trpc/server";
import {
  formatWorkflowErrorShape,
  isStaffCaller,
  isUnexpectedServerError,
  UNEXPECTED_SERVER_ERROR_MESSAGE,
} from "../_core/trpc";
import { STOP_REASONS } from "@shared/workflow/stopReasons";
import type { EntryCheckRegistry } from "./contract";

// قوائم الفحوص التي يشترط اختبار العقد أنها منفذة كلها، لا معلّقة.
/** فحوص اللجنة والقرار، وكلها منفذة وليست notInPhase. */
const DELIBERATION_ENTRY_CHECKS: readonly (keyof EntryCheckRegistry)[] = [
  "no_decision_blockers",
  "presentation_gate_reachable",
  "presentation_gate_unreachable",
  "evaluation_fresh",
  "recommended_amount_required",
  "latest_package_not_superseded",
  "package_data_revision_matches",
  "council_size_positive",
  "voting_policy_complete",
  "version_pinned",
  "voter_in_snapshot",
  "account_active",
  "voter_present",
  "voter_disclosed_not_recused",
  "package_matches_round",
  "voter_recusal_recheck",
  "tally_computed",
  "close_without_result_allowed",
  "casting_vote_enabled",
  "chair_not_recused",
  "reason_written",
  "round_closed_with_result",
  "decision_consistent_with_vote",
  "verification_complete_no_open_completion",
  "no_open_completion",
  "committee_evaluation",
  "decision_eligibility",
  "delegation_valid_for_exception",
  "more_information_tie_rule",
  "researcher_recommendation_written",
  "amount_within_presented",
  "classification_amount_blocked",
  "legacy_benefit_guards",
  "proposal_hash_matches",
  "pending_decision_not_blocking",
];
/** فحوص الاعتراضات (appeal_window_open وno_open_appeal) وإعادة التحقق الدوري (entitlement_end_defined)، وكلها منفذة. */
const APPEAL_ENTRY_CHECKS: readonly (keyof EntryCheckRegistry)[] = [
  "appeal_window_open",
  "no_open_appeal",
  "entitlement_end_defined",
];
/** فحوص الأسرة والسقف، وكلها منفذة. */
const HOUSEHOLD_CAP_ENTRY_CHECKS: readonly (keyof EntryCheckRegistry)[] = [
  "household_linked",
  "cap_check",
  "cap_not_exceeded",
];

const user = (id: number) => ({ user: { id, roles: ["researcher"] } }) as unknown as TrpcContext;

describe("عقد المنفّذ: مفاتيح منع التكرار", () => {
  it("العميل يرسل uuid فقط، فيُرفض أي مفتاح يبدأ بـ sys:", () => {
    expect(idempotencyKeyInput.safeParse("6f1c2c1e-8a7b-4c3d-9e2f-0a1b2c3d4e5f").success).toBe(
      true
    );
    expect(idempotencyKeyInput.safeParse("sys:deadline:1:expire").success).toBe(false);
    expect(() => assertIdempotencyKeyAllowed(user(5), "sys:deadline:1:expire")).toThrow();
    expect(() =>
      assertIdempotencyKeyAllowed(
        systemContext("completion_expiry"),
        "6f1c2c1e-8a7b-4c3d-9e2f-0a1b2c3d4e5f"
      )
    ).toThrow();
    expect(() =>
      assertIdempotencyKeyAllowed(
        systemContext("completion_expiry"),
        systemIdempotencyKey("deadline", 1, "expire")
      )
    ).not.toThrow();
  });

  it("فضاء المفتاح لكل فاعل، ومفتاح النظام بصيغة sys: وبحد 64 حرفًا", () => {
    expect(idempotencyActorFor(user(42))).toBe("u:42");
    expect(idempotencyActorFor(systemContext("deadline_reminders"))).toBe("system");
    expect(systemIdempotencyKey("deadline", 42, "expire")).toBe("sys:deadline:42:expire");
    expect(() => systemIdempotencyKey("x".repeat(80))).toThrow();
  });

  it("بصمة المدخل معيارية: ترتيب المفاتيح لا يغيّرها، وتغيير المدخل أو الإجراء يغيّرها", () => {
    expect(
      canonicalJson({
        b: 1,
        a: { d: [2, { z: 1, y: undefined }], c: new Date("2026-10-05T00:00:00Z") },
      })
    ).toBe('{"a":{"c":"2026-10-05T00:00:00.000Z","d":[2,{"z":1}]},"b":1}');
    const first = canonicalInputHash(7, [
      { key: "withdraw", input: { reason: "لم أعد بحاجة", x: 1 } },
    ]);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(
      canonicalInputHash(7, [{ key: "withdraw", input: { x: 1, reason: "لم أعد بحاجة" } }])
    ).toBe(first);
    expect(
      canonicalInputHash(7, [{ key: "withdraw", input: { reason: "سبب آخر", x: 1 } }])
    ).not.toBe(first);
    expect(
      canonicalInputHash(8, [{ key: "withdraw", input: { reason: "لم أعد بحاجة", x: 1 } }])
    ).not.toBe(first);
  });
});

describe("عقد المنفّذ: الأخطاء ورموز التوقف", () => {
  it("workflowError يحمل كل الرموز في cause، ورسالته العربية من أول رمز", () => {
    const error = workflowError("CONFLICT", ["state_conflict", "idempotency_conflict"], {
      transitionKey: "submit",
    });
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toContain("تغيّر الطلب");
    expect(workflowCauseOf(error)).toEqual({
      kind: "workflow",
      stops: ["state_conflict", "idempotency_conflict"],
      decisionCode: undefined,
      transitionKey: "submit",
    });
    expect(workflowCauseOf(new Error("x"))).toBeNull();
    expect(new WorkflowStopError(["evidence_pending"]).message).toMatch(/[؀-ۿ]/);
  });

  it("ربط الرموز برموز tRPC: فصل الواجبات FORBIDDEN، والتزامن CONFLICT، والتجميد SERVICE_UNAVAILABLE", () => {
    expect(errorCodeForStop("party_conflict")).toBe("FORBIDDEN");
    expect(errorCodeForStop("state_conflict")).toBe("CONFLICT");
    expect(errorCodeForStop("workflow_frozen")).toBe("SERVICE_UNAVAILABLE");
    expect(errorCodeForStop("missing_documents")).toBe("BAD_REQUEST");
    expect(workflowFrozen({ WORKFLOW_FREEZE: "true" })).toBe(true);
    expect(workflowFrozen({})).toBe(false);
  });

  it("M3: خطأ المنفّذ لا يحمل إلى المتقدم رسالة موظف ولا decisionCode ولا transitionKey ولا رموزًا بلا رسالة للمتقدم", () => {
    const shape = { message: "x", code: -32600, data: { code: "BAD_REQUEST", httpStatus: 400 } };
    const staffError = workflowError("BAD_REQUEST", ["data_conflict", "party_conflict"], {
      decisionCode: "completion-and-appeal-terms",
      transitionKey: "provide_completion",
    });
    expect(staffError.message).toBe(STOP_REASONS.data_conflict.staffMessageAr);
    const toApplicant = formatWorkflowErrorShape(
      { ...shape, message: staffError.message },
      staffError,
      ["applicant"]
    );
    expect(toApplicant.message).not.toBe(STOP_REASONS.data_conflict.staffMessageAr);
    expect(toApplicant.message).not.toContain("باحث");
    expect(toApplicant.data).toEqual({
      code: "BAD_REQUEST",
      httpStatus: 400,
      workflow: { kind: "workflow", stops: ["data_conflict"] },
    });
    // المدخل بالنيابة طرف لا موظف، والخطأ بجمهور المتقدم آمن حتى لو استدعاه موظف.
    expect(
      formatWorkflowErrorShape(shape, staffError, ["proxy_applicant"]).data
    ).not.toHaveProperty("workflow.decisionCode");
    const applicantCard = workflowError("FORBIDDEN", ["party_conflict"], {
      audience: "applicant",
      transitionKey: "withdraw",
    });
    expect(applicantCard.message).toBe(APPLICANT_GENERIC_WORKFLOW_MESSAGE);
    expect(formatWorkflowErrorShape(shape, applicantCard, ["researcher"])).toMatchObject({
      message: APPLICANT_GENERIC_WORKFLOW_MESSAGE,
      data: { workflow: { stops: [] } },
    });
    // الموظف يأخذ كل شيء، والخطأ العادي لا يتغير.
    expect(formatWorkflowErrorShape(shape, staffError, ["researcher"]).data).toMatchObject({
      workflow: {
        stops: ["data_conflict", "party_conflict"],
        decisionCode: "completion-and-appeal-terms",
        transitionKey: "provide_completion",
      },
    });
    expect(formatWorkflowErrorShape(shape, new Error("عادي"), ["applicant"])).toBe(shape);
    // خطأ السائق الذي يلفه tRPC لا يكشف نص SQL لأي عميل، والخطأ الداخلي المقصود برسالته العربية يبقى.
    const driver = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      cause: new Error(
        "Failed query: select `id` from `completion_requests` where `id` = ? for update"
      ),
    });
    expect(isUnexpectedServerError(driver)).toBe(true);
    const internalShape = {
      message: driver.message,
      code: -32603,
      data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
    };
    for (const roles of [["applicant"], ["researcher"], undefined]) {
      const masked = formatWorkflowErrorShape(internalShape, driver, roles);
      expect(masked.message).toBe(UNEXPECTED_SERVER_ERROR_MESSAGE);
      expect(JSON.stringify(masked)).not.toContain("Failed query");
    }
    const intended = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة البيانات غير متاحة حاليًا.",
    });
    expect(isUnexpectedServerError(intended)).toBe(false);
    expect(
      formatWorkflowErrorShape({ ...internalShape, message: intended.message }, intended, [
        "applicant",
      ]).message
    ).toBe("قاعدة البيانات غير متاحة حاليًا.");
    expect(isStaffCaller(["applicant"])).toBe(false);
    expect(isStaffCaller(["proxy_applicant"])).toBe(false);
    expect(isStaffCaller(["committee_chair"])).toBe(true);
    expect(isStaffCaller(undefined)).toBe(false);
  });

  it("المنفّذ يرفض بلا خطوات، ويرفض بـ NOT_IMPLEMENTED بطاقة غير قابلة للتنفيذ قبل أي وصول إلى القاعدة (السلوك على MySQL في executor.integration.test.ts)", async () => {
    await expect(runTransitions(user(1), { applicationId: 1, steps: [] })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    // فعّلت مرحلة المنفعة فصارت المراحل كلها مفعّلة؛ البطاقة غير القابلة للتنفيذ الباقية هي المؤقتة الموقوفة (T20i، retiredIn 3B).
    await expect(
      runTransitions(user(1), {
        applicationId: 1,
        steps: [
          {
            key: "record_decision_interim",
            input: {} as TransitionInput<"record_decision_interim">,
            handler: async () => ({}),
          },
        ],
      })
    ).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    await expect(
      executeTransition({} as never, {} as never, user(1), {
        step: {
          key: "record_decision_interim",
          input: {} as TransitionInput<"record_decision_interim">,
          handler: async () => ({}),
        },
        now: new Date(),
      })
    ).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
  });

  it("رسالة NOT_IMPLEMENTED عربية محايدة بلا رمز بطاقة (T..) ولا رقم مرحلة", async () => {
    const error = await runTransitions(user(1), {
      applicationId: 1,
      steps: [
        {
          key: "record_decision_interim",
          input: {} as TransitionInput<"record_decision_interim">,
          handler: async () => ({}),
        },
      ],
    }).catch(e => e);
    expect(error.code).toBe("NOT_IMPLEMENTED");
    expect(error.message).not.toMatch(/T\d/);
    expect(error.message).not.toMatch(/المرحلة\s*\d/);
    expect(error.message).not.toMatch(/record_decision_interim/);
    expect(error.message).toMatch(/[؀-ۿ]/);
  });
});

describe("سجل المهام", () => {
  it("مهام التذكير والإغلاق والرسائل النصية ثم الإصدارات المجدولة ثم الاعتراضات وإعادة التحقق بالترتيب، ولا مهمة عند الإقلاع، والرسائل النصية معطلة افتراضيًا", () => {
    expect(JOB_REGISTRY.map(job => job.name)).toEqual([
      "deadline_reminders",
      "completion_expiry",
      "sms_dispatch",
      "activate_scheduled_versions",
      "move_to_successor_version",
      "appeal_window_expiry",
      "periodic_reverification",
      "cleanup_orphan_uploads",
    ]);
    // لا مهمة عند الإقلاع منذ حذف reconcile_legacy_axes.
    expect(jobsForBeat(0, {}).map(job => job.name)).toEqual([]);
    expect(jobsForBeat(3, {}).map(job => job.name)).toEqual([
      "deadline_reminders",
      "completion_expiry",
      "activate_scheduled_versions",
      "move_to_successor_version",
      "appeal_window_expiry",
      "periodic_reverification",
      "cleanup_orphan_uploads",
    ]);
    expect(jobsForBeat(4, {}).map(job => job.name)).toEqual([
      "deadline_reminders",
      "completion_expiry",
      "activate_scheduled_versions",
      "move_to_successor_version",
      "appeal_window_expiry",
      "periodic_reverification",
      "cleanup_orphan_uploads",
    ]);
    // كل اسم في JOB_NAMES مسجّل، فلا مهمة معلنة بلا تنفيذ.
    expect([...JOB_NAMES].sort()).toEqual(JOB_REGISTRY.map(job => job.name).sort());
    expect(jobsForBeat(4, { NOTIFY_SMS_ENABLED: "true" }).map(job => job.name)).toContain(
      "sms_dispatch"
    );
    expect(jobsEnabled({ JOBS_ENABLED: "false" })).toBe(false);
    expect(jobsEnabled({})).toBe(true);
    expect(jobsIntervalSeconds({})).toBe(300);
    expect(jobsIntervalSeconds({ JOBS_INTERVAL_SECONDS: "5" })).toBe(300);
    expect(jobsIntervalSeconds({ JOBS_INTERVAL_SECONDS: "60" })).toBe(60);
  });
});

describe("عقد المنفّذ: رموز فصل الواجبات وسياق النظام المسبَّب", () => {
  it("كل رمز قاعدة فصل واجبات FORBIDDEN، ورمز القاعدة من SOD_RULE_STOPS", async () => {
    const { SOD_RULE_STOPS, SOD_RULE_KEYS } = await import("@shared/workflow/transitions");
    const { stopForSodRule } = await import("./entryChecks");
    for (const rule of SOD_RULE_KEYS) {
      expect(stopForSodRule(rule)).toBe(SOD_RULE_STOPS[rule]);
      expect([rule, errorCodeForStop(SOD_RULE_STOPS[rule])]).toEqual([rule, "FORBIDDEN"]);
    }
  });

  it("systemContext يحمل الكاتب المسبِّب (trigger) ولا يغيّر actorUserId الصلاحية (null)", () => {
    const plain = systemContext("completion_expiry");
    expect(plain).toEqual({
      kind: "system",
      actorUserId: null,
      actorRole: "system",
      reason: "completion_expiry",
    });
    const triggered = systemContext("data_changed:request_completion", {
      actorUserId: 7,
      eventId: null,
      transitionKey: "request_completion",
    });
    expect(triggered).toMatchObject({
      actorUserId: null,
      trigger: { actorUserId: 7, eventId: null, transitionKey: "request_completion" },
    });
    expect(idempotencyActorFor(triggered)).toBe("system");
  });
});

describe("مرحلة المنفعة مفعّلة، وفحوص مساراتها منفذة، والقاعدة 8 منفذة", () => {
  it("كل بطاقات مرحلة المنفعة مفعّلة، وT20 وT21 تعلنان قالب الاعتراض وأثر فتح مهلته (اختياريين يسميهما المعالج)", async () => {
    const { TRANSITIONS, isTransitionActive, isWorkflowPhaseActive } =
      await import("@shared/workflow/transitions");
    expect(isWorkflowPhaseActive("appeals")).toBe(true);
    for (const key of [
      "file_appeal",
      "start_appeal_review",
      "resolve_appeal",
      "reverification_due",
      "entitlement_ended",
    ] as const)
      expect(isTransitionActive(TRANSITIONS[key]), key).toBe(true);
    const { APPEALABLE_DECISION_NOTIFY, APPEALABLE_DECISION_DEADLINES } =
      await import("../domain/decisionWorkflow");
    const { selectDeadlineEffects, selectNotificationRules } =
      await import("@shared/workflow/outputs");
    const decided = {
      request: "decided",
      verification: "complete",
      eligibility: "does_not_meet",
      deliberation: "concluded",
      grant: "undetermined",
      funding: "unallocated",
      payment: "not_created",
      appeal: "none",
    } as const;
    for (const key of ["record_decision", "record_non_presentation"] as const) {
      expect(
        selectNotificationRules(TRANSITIONS[key], {
          axesAfter: decided,
          applicantStatusChanged: true,
          handlerNotify: APPEALABLE_DECISION_NOTIFY,
        }).map(rule => `${rule.recipients}:${rule.kind}`),
        key
      ).toEqual([
        "applicant:decision_recorded_appealable",
        "proxy_submitter:decision_recorded_appealable",
      ]);
      expect(
        selectDeadlineEffects(TRANSITIONS[key], {
          axesAfter: decided,
          handlerDeadlines: APPEALABLE_DECISION_DEADLINES,
        }).map(effect => effect.op),
        key
      ).toEqual(["cancel_open", "open"]);
    }
  });

  it("فحوص مرحلة المنفعة التي كانت معلّقة نُفذت كلها (الاعتراضات وإعادة التحقق الدوري)، وأي فحص معلّق يُضاف لاحقًا له مسار ويفشل مغلقًا، وقاعدة appeal_reviewer منفذة", async () => {
    const { pendingCheckTrack, isPhasePlaceholderCheck, SOD_CHECKS } =
      await import("./entryChecks");
    const { pendingEntryCheck, isPendingEntryCheck, pendingCheckInfo } =
      await import("./pendingChecks");
    const { appealDelegationCheck } = await import("../domain/appeals");
    for (const key of APPEAL_ENTRY_CHECKS) {
      expect(isPhasePlaceholderCheck(key), key).toBe(false);
      expect(pendingCheckTrack(key), key).toBeNull();
    }
    // فرع T29 من delegation_valid_for_exception (فحص الاعتراضات) منفذ.
    expect(isPendingEntryCheck(appealDelegationCheck)).toBe(false);
    // ضمان الفشل المغلق لأي فحص معلّق يُضاف لاحقًا: له مسار معلن، ويفشل بـ invalid_from_state.
    const probe = pendingEntryCheck("probe_track", "probe_check");
    expect(isPendingEntryCheck(probe)).toBe(true);
    expect(pendingCheckInfo(probe)).toEqual({ track: "probe_track", key: "probe_check" });
    await expect(probe({} as never)).resolves.toMatchObject({
      ok: false,
      stops: ["invalid_from_state"],
    });
    // evidence_validity منفذ في evidenceValidity.ts، لا معلّق.
    expect(isPhasePlaceholderCheck("evidence_validity")).toBe(false);
    // القاعدة 8 منفذة: بلا طلب (actorUserId null أو app null) لا تمنع، وليست sodNotInPhase.
    await expect(
      SOD_CHECKS.appeal_reviewer({ actorUserId: null, app: null } as never)
    ).resolves.toBeNull();
  });
});

describe("عقد المنفّذ: لا فحص يفشل مغلقًا بلا مالك على بطاقة مفعّلة", () => {
  it("كل فحص ما زال يفشل مغلقًا على بطاقة مفعّلة له مالك معلن، وT23 لا يحمل فحصًا بلا مالك", async () => {
    const { TRANSITION_CARDS, TRANSITIONS, activeEntryChecks, isTransitionActive } =
      await import("@shared/workflow/transitions");
    const { isPhasePlaceholderCheck } = await import("./entryChecks");
    // لا قائمة معلّقة باقية، فلا فحص يفشل مغلقًا على بطاقة مفعّلة أصلًا.
    const orphans: string[] = [];
    for (const card of TRANSITION_CARDS.filter(isTransitionActive))
      for (const check of activeEntryChecks(card))
        if (isPhasePlaceholderCheck(check)) orphans.push(`${card.code} ${card.key}: ${check}`);
    expect(orphans).toEqual([]);
    expect(
      activeEntryChecks(TRANSITIONS.propose_benefit).every(check => !isPhasePlaceholderCheck(check))
    ).toBe(true);
    // منذ دمج «الأسرة والسقف» مفعّلة، فيجري المنفّذ فحصي الأسرة والسقف على T23، وكلاهما منفذ لا يفشل مغلقًا.
    expect(activeEntryChecks(TRANSITIONS.propose_benefit)).toEqual(
      expect.arrayContaining(["household_linked", "cap_check"])
    );
    for (const check of ["household_linked", "cap_check"] as const)
      expect(isPhasePlaceholderCheck(check), check).toBe(false);
    // material_change منفذ.
    expect(isPhasePlaceholderCheck("material_change")).toBe(false);
  });

  it("دمج: فحوص اللجنة والقرار الخمسة والثلاثون منفذة، وT20i موقوفة ولا فحص مغلق على بطاقة مفعّلة", async () => {
    const {
      TRANSITION_CARDS,
      TRANSITIONS,
      activeEntryChecks,
      isTransitionActive,
      ACTIVE_TRANSITIONS,
    } = await import("@shared/workflow/transitions");
    const { isPhasePlaceholderCheck } = await import("./entryChecks");
    expect(DELIBERATION_ENTRY_CHECKS).toHaveLength(35);
    expect(DELIBERATION_ENTRY_CHECKS.filter(isPhasePlaceholderCheck)).toEqual([]);
    const closed = TRANSITION_CARDS.filter(isTransitionActive).flatMap(card =>
      activeEntryChecks(card)
        .filter(check => isPhasePlaceholderCheck(check))
        .map(check => `${card.code}: ${check}`)
    );
    expect(closed).toEqual([]);
    expect(isTransitionActive(TRANSITIONS.record_decision_interim)).toBe(false);
    expect(ACTIVE_TRANSITIONS).not.toContain("record_decision_interim");
    expect(ACTIVE_TRANSITIONS).toEqual(
      expect.arrayContaining([
        "record_decision",
        "record_more_information",
        "record_non_presentation",
        "open_voting",
        "invalidate_package",
      ])
    );
  });

  it("دمج: فحوص «الأسرة والسقف» الثلاثة منفذة، و«الأسرة والسقف» مفعّلة، ولا فحص معلّق على بطاقة أو ميزة مفعّلة", async () => {
    const {
      TRANSITIONS,
      TRANSITION_CARDS,
      WORKFLOW_ACTIVE_FEATURES,
      FEATURE_GATED_ENTRY_CHECKS,
      ENTRY_CHECK_STOPS,
      ENTRY_CHECK_KEYS,
      activeEntryChecks,
      activeEntryChecksFor,
      isTransitionActive,
    } = await import("@shared/workflow/transitions");
    const { ENTRY_CHECKS, isPhasePlaceholderCheck, pendingCheckTrack } =
      await import("./entryChecks");
    const { isPendingEntryCheck } = await import("./pendingChecks");
    const { householdLinkedCheck, capCheckEntry, capNotExceededCheck } =
      await import("../domain/capAggregation");
    for (const key of HOUSEHOLD_CAP_ENTRY_CHECKS) {
      expect(isPendingEntryCheck(ENTRY_CHECKS[key]), key).toBe(false);
      expect(isPhasePlaceholderCheck(key), key).toBe(false);
      expect(pendingCheckTrack(key), key).toBeNull();
      expect(FEATURE_GATED_ENTRY_CHECKS[key], key).toBe("household_caps");
    }
    // السجل يشير إلى تنفيذ فحوص الأسرة والسقف نفسه، لا إلى هيكل الأساس.
    expect(ENTRY_CHECKS.household_linked).toBe(householdLinkedCheck);
    expect(ENTRY_CHECKS.cap_check).toBe(capCheckEntry);
    expect(ENTRY_CHECKS.cap_not_exceeded).toBe(capNotExceededCheck);
    expect(WORKFLOW_ACTIVE_FEATURES).toEqual(["household_caps"]);
    // لا فحص معلّق على بطاقة مفعّلة، ولا فحص مرتبط بميزة مفعّلة يفشل مغلقًا، ولا اسم في القائمة المعلّقة ميزته مفعّلة.
    const closed = TRANSITION_CARDS.filter(isTransitionActive).flatMap(card =>
      activeEntryChecks(card)
        .filter(check => isPhasePlaceholderCheck(check))
        .map(check => `${card.code}: ${check}`)
    );
    expect(closed).toEqual([]);
    const gatedPending = ENTRY_CHECK_KEYS.filter(key => {
      const feature = FEATURE_GATED_ENTRY_CHECKS[key];
      return (
        feature !== undefined &&
        WORKFLOW_ACTIVE_FEATURES.includes(feature) &&
        isPhasePlaceholderCheck(key)
      );
    });
    expect(gatedPending).toEqual([]);
    // المنفّذ يجري الفحوص الثلاثة بالقيمة الثابتة، بلا تجاوز.
    expect(activeEntryChecks(TRANSITIONS.propose_benefit)).toEqual([
      "legacy_benefit_guards",
      "amount_within_presented",
      "classification_amount_blocked",
      "household_linked",
      "cap_check",
    ]);
    expect(activeEntryChecks(TRANSITIONS.resolve_appeal)).toEqual([
      "delegation_valid_for_exception",
      "cap_not_exceeded",
    ]);
    expect(activeEntryChecksFor(TRANSITIONS.propose_benefit, [])).toEqual([
      "legacy_benefit_guards",
      "amount_within_presented",
      "classification_amount_blocked",
    ]);
    // الرموز المسموحة: cap_check يصدر التجاوز وغياب الأسرة معًا.
    expect(ENTRY_CHECK_STOPS.household_linked).toEqual(["cap_scope_unresolved"]);
    expect(ENTRY_CHECK_STOPS.cap_check).toEqual(["cap_exceeded", "cap_scope_unresolved"]);
    expect(ENTRY_CHECK_STOPS.cap_not_exceeded).toEqual(["cap_exceeded"]);
  });

  it("الإلغاء المفروض لـ T18 (awaiting_* والتحقق غير مكتمل) وعقد مدخلها", async () => {
    const { requiresForcedInvalidation, invalidatePackageInputError } =
      await import("./dataChanged");
    expect(
      requiresForcedInvalidation({ deliberation: "awaiting_vote", verification: "in_progress" })
    ).toBe(true);
    expect(
      requiresForcedInvalidation({ deliberation: "awaiting_decision", verification: "conflicting" })
    ).toBe(true);
    expect(
      requiresForcedInvalidation({ deliberation: "awaiting_vote", verification: "complete" })
    ).toBe(false);
    expect(
      requiresForcedInvalidation({ deliberation: "in_preparation", verification: "incomplete" })
    ).toBe(false);
    expect(
      invalidatePackageInputError({ reasons: ["تغير الدخل"], forced: false }, false)
    ).toBeNull();
    expect(
      invalidatePackageInputError({ reasons: ["completion_requested"], forced: true }, true)
    ).toBeNull();
    expect(
      invalidatePackageInputError({ reasons: ["تغير الدخل"], forced: false }, true)
    ).not.toBeNull();
    expect(invalidatePackageInputError({ reasons: [], forced: true }, true)).not.toBeNull();
    expect(invalidatePackageInputError({ reasons: ["x"] }, false)).not.toBeNull();
  });
});
