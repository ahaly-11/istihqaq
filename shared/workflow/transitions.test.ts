import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "../permissions";
import {
  AXIS_KEYS,
  AXIS_VALUES,
  INITIAL_AXES,
  allAxesCombinations,
  applyAxisPatch,
  axesMatch,
  type Axes,
  type AxisPatch,
} from "./axes";
import { axisInvariantViolations } from "./axisInvariants";
import {
  APPLICANT_EVENT_MESSAGES,
  NOTIFICATION_KINDS,
  NOTIFICATION_TEMPLATES,
  notificationDedupeKey,
  type NotificationKind,
  type TemplateVariable,
} from "./notificationTemplates";
import {
  ENTRY_CHECKS_REQUIRING_OPEN_DEADLINE,
  resolveDedupeScope,
  selectDeadlineEffects,
  selectNotificationRules,
  templateVariableSource,
} from "./outputs";
import { STOP_REASONS } from "./stopReasons";
import {
  ENTRY_CHECK_KEYS,
  ENTRY_CHECK_STOPS,
  FEATURE_GATED_ENTRY_CHECKS,
  SOD_RULE_STOPS,
  UNIVERSAL_STOPS,
  WORKFLOW_ACTIVE_FEATURES,
  WORKFLOW_FEATURES,
  activeEntryChecks,
  entryCheckMayEmit,
  isEntryCheckActive,
  NOTIFICATION_DEDUPE_SCHEMES,
  CASEWORK_TRANSITIONS,
  PLANNED_PERMISSIONS,
  RECIPIENT_RULE_KEYS,
  SOD_RULE_KEYS,
  TRANSITIONS,
  TRANSITION_CARDS,
  TRANSITION_KEYS,
  isApplicantSideRecipient,
  recipientsMayOverlap,
  type DeadlineKind,
  type NotificationRule,
  type TransitionCard,
} from "./transitions";
import { CASEWORK_EVENT_TYPES } from "../../server/domain/separationOfDuties";

const allowedPermissions = new Set<string>(PERMISSIONS);
const plannedPermissions = new Set<string>(PLANNED_PERMISSIONS);

/** كل التركيبات التي تحقق ثوابت المحاور وحدها (بلا حقائق جداول)، مرة واحدة للاختبار. */
const VALID_COMBINATIONS: Axes[] = [];
for (const combo of allAxesCombinations())
  if (axisInvariantViolations(combo).length === 0) VALID_COMBINATIONS.push(combo);

describe("سجل بطاقات الانتقال: اكتمال البطاقة", () => {
  it("بطاقة لكل مفتاح، بمفتاحها نفسه، وبرمز T", () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...TRANSITION_KEYS].sort());
    for (const key of TRANSITION_KEYS) {
      expect(TRANSITIONS[key].key).toBe(key);
      expect(TRANSITIONS[key].code).toMatch(/^T\d{2}[a-z]?$/);
      expect(TRANSITIONS[key].labelAr).toMatch(/[؀-ۿ]/);
    }
  });

  it.each(TRANSITION_CARDS.map(card => [card.key, card] as const))(
    "%s: صلاحية من PERMISSIONS (أو محجوزة لموجة لاحقة)، أو actor: system بلا صلاحية",
    (_key, card: TransitionCard) => {
      if (card.actor === "system") {
        expect(card.permissions).toBeNull();
        return;
      }
      expect(card.permissions?.length).toBeGreaterThan(0);
      for (const permission of card.permissions!) {
        if (card.phase === "casework")
          expect(allowedPermissions.has(permission), `${card.key}: ${permission}`).toBe(true);
        else
          expect(
            allowedPermissions.has(permission) || plannedPermissions.has(permission),
            `${card.key}: ${permission}`
          ).toBe(true);
      }
    }
  );

  it("كل بطاقة actor: staff تحمل القاعدة 1 (party_conflict)، وبطاقات المتقدم تشترط أنه طرف", () => {
    for (const card of TRANSITION_CARDS) {
      if (card.actor === "staff") expect(card.sod, card.key).toContain("party_conflict");
      if (card.actor === "applicant_party")
        expect(card.entryChecks, card.key).toContain("party_of_application");
    }
  });

  it("كل بطاقة صلاحيتها casework.* قيمة isCasework فيها true، ونوع حدثها في CASEWORK_EVENT_TYPES؛ والعكس", () => {
    for (const card of TRANSITION_CARDS) {
      const casework = (card.permissions ?? []).some(permission =>
        permission.startsWith("casework.")
      );
      expect(card.isCasework, card.key).toBe(casework);
      if (casework)
        expect(CASEWORK_EVENT_TYPES as readonly string[], card.key).toContain(card.outputs.event);
    }
  });

  it("لكل بطاقة رمز توقف واحد على الأقل من القائمة المغلقة، وطريقة استئناف غير فارغة، وبطاقات استئناف معروفة", () => {
    for (const card of TRANSITION_CARDS) {
      expect(card.stopReasons.length, card.key).toBeGreaterThan(0);
      for (const code of card.stopReasons)
        expect(
          Object.prototype.hasOwnProperty.call(STOP_REASONS, code),
          `${card.key}: ${code}`
        ).toBe(true);
      expect(card.resume.trim().length, card.key).toBeGreaterThan(5);
      for (const key of card.resumeWith)
        expect(TRANSITION_KEYS as readonly string[], card.key).toContain(key);
    }
  });

  it("فحوص الدخول وقواعد فصل الواجبات ومستلمو الإشعارات وقوالبها من القوائم المسماة", () => {
    for (const card of TRANSITION_CARDS) {
      for (const check of card.entryChecks)
        expect(ENTRY_CHECK_KEYS as readonly string[], card.key).toContain(check);
      for (const rule of card.sod)
        expect(SOD_RULE_KEYS as readonly string[], card.key).toContain(rule);
      for (const rule of card.outputs.notify) {
        expect(RECIPIENT_RULE_KEYS as readonly string[], card.key).toContain(rule.recipients);
        expect(
          Object.prototype.hasOwnProperty.call(NOTIFICATION_TEMPLATES, rule.kind),
          `${card.key}: ${rule.kind}`
        ).toBe(true);
      }
      if (card.deadline)
        expect(["completion.windowDays", "appeal.windowDays"]).toContain(
          card.deadline.windowConfigKey
        );
      expect(card.outputs.event).toMatch(/^[a-z_]+$/);
    }
  });

  it("الحدث الظاهر للمتقدم له رسالة آمنة من القالب (APPLICANT_EVENT_MESSAGES)", () => {
    for (const card of TRANSITION_CARDS.filter(item => item.applicantVisible))
      expect(
        Object.prototype.hasOwnProperty.call(APPLICANT_EVENT_MESSAGES, card.outputs.event),
        card.key
      ).toBe(true);
  });

  it("وحدة الصرف معطّلة: لا بطاقة تغيّر التمويل أو الدفع، ولا تذكرهما في شروط الدخول", () => {
    for (const card of TRANSITION_CARDS) {
      expect(card.mayChange, card.key).not.toContain("funding");
      expect(card.mayChange, card.key).not.toContain("payment");
      if (card.to !== "computed") {
        expect(card.to.funding, card.key).toBeUndefined();
        expect(card.to.payment, card.key).toBeUndefined();
      }
    }
  });

  it("mayChange يطابق مفاتيح التعديل الثابت، وقيم شروط «من» من قيم المحاور", () => {
    for (const card of TRANSITION_CARDS) {
      if (card.to !== "computed")
        expect([...card.mayChange].sort(), card.key).toEqual(Object.keys(card.to).sort());
      else expect(card.mayChange.length, card.key).toBeGreaterThan(0);
      for (const axis of AXIS_KEYS)
        for (const value of (card.from[axis] as readonly string[] | undefined) ?? [])
          expect(AXIS_VALUES[axis] as readonly string[], `${card.key}.${axis}`).toContain(value);
    }
  });

  it("كل to ثابت يحترم ثوابت المحاور I1-I9 (الجزء المحوري منها) من كل حالة «من» صالحة", () => {
    expect(VALID_COMBINATIONS.length).toBeGreaterThan(1000);
    for (const card of TRANSITION_CARDS) {
      if (card.to === "computed") continue;
      let applied = 0;
      for (const combo of VALID_COMBINATIONS) {
        if (!axesMatch(combo, card.from)) continue;
        const after = applyAxisPatch(combo, card.to as AxisPatch);
        const violations = axisInvariantViolations(after);
        if (violations.length)
          throw new Error(
            `${card.key} من ${JSON.stringify(combo)} يخالف ${violations.map(item => item.code).join(",")}`
          );
        applied += 1;
      }
      expect(applied, `${card.key}: لا حالة «من» صالحة`).toBeGreaterThan(0);
    }
  });

  it("بطاقات الطلب ودورة الاستكمال والتحقق وإعادة الفتح والقرار المرحلي، والمؤقتة منها تُعطَّل في مرحلة اللجنة", () => {
    expect([...CASEWORK_TRANSITIONS].sort()).toEqual(
      [
        "administrative_close",
        "apply_policy",
        "extend_completion",
        "provide_completion",
        "record_decision_interim",
        "record_verification",
        "reopen_decision",
        "request_completion",
        "resume_closed",
        "save_draft",
        "send_reminder",
        "auto_extend_deadline",
        "start_verification",
        "submit",
        "withdraw",
      ].sort()
    );
    expect(TRANSITIONS.record_decision_interim.retiredIn).toBe("committee");
    expect(TRANSITIONS.save_draft.allowsNew).toBe(true);
    expect(TRANSITION_CARDS.filter(card => card.allowsNew).map(card => card.key)).toEqual([
      "save_draft",
    ]);
  });

  it("T05 لا يُقبل أثناء التصويت أو بانتظار القرار، والسحب قبل فتح التصويت فقط، وإعادة الفتح لا تقع على اعتراض مفتوح", () => {
    expect(TRANSITIONS.request_completion.from.deliberation).not.toContain("awaiting_vote");
    expect(TRANSITIONS.request_completion.from.deliberation).not.toContain("awaiting_decision");
    expect(TRANSITIONS.withdraw.from.deliberation).not.toContain("awaiting_vote");
    expect(TRANSITIONS.reopen_decision.from.appeal).toEqual(["none", "resolved"]);
  });

  it("لا بطاقة تبدأ من ط = decided تحمل legacy_decision_guards (حارس decide القديم يرفض كل حالة نهائية)", () => {
    const offenders = TRANSITION_CARDS.filter(
      card =>
        (card.from.request ?? []).length > 0 &&
        (card.from.request ?? []).every(value => value === "decided") &&
        card.entryChecks.includes("legacy_decision_guards")
    ).map(card => card.key);
    expect(offenders).toEqual([]);
    expect(TRANSITIONS.propose_benefit.entryChecks).not.toContain("legacy_decision_guards");
    expect(TRANSITIONS.propose_benefit.entryChecks).toContain("legacy_benefit_guards");
  });

  it("فحوص الأسرة والسقف مرتبطة بالميزة «الأسرة والسقف»، وهي مفعّلة منذ دمج، فيجريها المنفّذ على T23 وT29", () => {
    expect(WORKFLOW_ACTIVE_FEATURES).toContain("household_caps");
    for (const key of ["household_linked", "cap_check", "cap_not_exceeded"] as const) {
      expect(FEATURE_GATED_ENTRY_CHECKS[key], key).toBe("household_caps");
      expect(isEntryCheckActive(key), key).toBe(true);
    }
    // البطاقة معرّفة بكل فحوصها (لا تتغير بنية السجل)، والمنفّذ يجري activeEntryChecks وحدها.
    expect(TRANSITIONS.propose_benefit.entryChecks).toEqual(
      expect.arrayContaining(["household_linked", "cap_check"])
    );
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
    for (const feature of Object.values(FEATURE_GATED_ENTRY_CHECKS))
      expect(WORKFLOW_FEATURES as readonly string[]).toContain(feature);
  });

  it("كل رمز يصدره فحص دخول البطاقة أو قاعدة من قواعد فصل واجباتها في card.stopReasons (عدا رموز المنفّذ العامة)", () => {
    expect(Object.keys(ENTRY_CHECK_STOPS).sort()).toEqual([...ENTRY_CHECK_KEYS].sort());
    expect(Object.keys(SOD_RULE_STOPS).sort()).toEqual([...SOD_RULE_KEYS].sort());
    const known = new Set(Object.keys(STOP_REASONS));
    for (const stops of [
      ...Object.values(ENTRY_CHECK_STOPS),
      Object.values(SOD_RULE_STOPS),
      UNIVERSAL_STOPS,
    ])
      for (const stop of stops) expect(known.has(stop), stop).toBe(true);
    const missing: string[] = [];
    for (const card of TRANSITION_CARDS) {
      const declared = new Set<string>([...card.stopReasons, ...UNIVERSAL_STOPS]);
      for (const check of card.entryChecks)
        for (const stop of ENTRY_CHECK_STOPS[check])
          if (!declared.has(stop)) missing.push(`${card.code} ${card.key}: ${check} → ${stop}`);
      for (const rule of card.sod)
        if (!declared.has(SOD_RULE_STOPS[rule]))
          missing.push(`${card.code} ${card.key}: sod ${rule} → ${SOD_RULE_STOPS[rule]}`);
    }
    expect(missing).toEqual([]);
  });

  it("رموز القواعد بحسب (القاعدة 12 not_session_manager وشق عضويتها membership_inactive، و7 و9 recused، و13 decision_vote_mismatch)", () => {
    expect(SOD_RULE_STOPS).toMatchObject({
      party_conflict: "party_conflict",
      session_manager: "not_session_manager",
      chair_membership: "membership_inactive",
      voter_recusal: "recused",
      casting_vote: "recused",
      decision_matches_vote: "decision_vote_mismatch",
      benefit_separation: "sod_violation",
      researcher_not_decider: "sod_violation",
      reopen_not_decider_or_voter: "sod_violation",
      appeal_reviewer: "sod_violation",
    });
    expect(entryCheckMayEmit("decision_consistent_with_vote", "decision_required")).toBe(true);
    expect(entryCheckMayEmit("decision_consistent_with_vote", "invalid_from_state")).toBe(true);
    expect(entryCheckMayEmit("reason_written", "sod_violation")).toBe(false);
    expect(TRANSITIONS.record_decision.stopReasons).toEqual(
      expect.arrayContaining(["decision_required", "decision_vote_mismatch", "membership_inactive"])
    );
  });
});

/** سيناريوهات «المحاور بعد الخطوة» المختلفة لبطاقة: تركيبة واحدة لكل نمط تطابق لشروط when فيها (أو تركيبة واحدة إن لم تكن شروط). */
function afterScenarios(card: TransitionCard): Axes[] {
  const conditions = [
    ...card.outputs.notify.map(rule => rule.when),
    ...(card.outputs.deadlines ?? []).map(effect => effect.when),
  ].filter(Boolean) as NonNullable<NotificationRule["when"]>[];
  if (!conditions.length) return [VALID_COMBINATIONS[0]];
  const byMask = new Map<string, Axes>();
  for (const combo of VALID_COMBINATIONS) {
    const mask = conditions.map(condition => (axesMatch(combo, condition) ? "1" : "0")).join("");
    if (!byMask.has(mask)) byMask.set(mask, combo);
  }
  return Array.from(byMask.values());
}
/** كل اختيارات المعالج الممكنة: الافتراضي، ونوع واحد من الأنواع الاختيارية. */
const handlerChoices = (card: TransitionCard): Array<readonly NotificationKind[] | undefined> => [
  undefined,
  ...Array.from(
    new Set(card.outputs.notify.filter(rule => rule.optional).map(rule => rule.kind))
  ).map(kind => [kind] as const),
];

describe("مخرجات البطاقة: الإشعارات والمهل ومنع التكرار", () => {
  it("كل قالب يصل إلى جهته: قوالب المتقدم لمستلمي جهة المتقدم وحدهم، وقوالب الموظفين للموظفين وحدهم", () => {
    for (const card of TRANSITION_CARDS)
      for (const rule of card.outputs.notify)
        expect(
          NOTIFICATION_TEMPLATES[rule.kind].audience === "applicant",
          `${card.key}: ${rule.recipients} ← ${rule.kind}`
        ).toBe(isApplicantSideRecipient(rule.recipients));
  });

  it("لا يتلقى مستخدم واحد نوعين لحدث واحد في أي فرع أو اختيار للمعالج (مفتاح الانتقال كان سيُسقط الثاني)", () => {
    for (const card of TRANSITION_CARDS) {
      for (const axesAfter of afterScenarios(card)) {
        for (const applicantStatusChanged of [true, false]) {
          for (const handlerNotify of handlerChoices(card))
            expect(
              () =>
                selectNotificationRules(card, { axesAfter, applicantStatusChanged, handlerNotify }),
              card.key
            ).not.toThrow();
        }
      }
    }
  });

  it("التقديم بالنيابة يصل فيه إشعار «قُدّم باسمك» إلى المستفيد، والتأكيد إلى الطرف الذي قدّم", () => {
    const rules = TRANSITIONS.submit.outputs.notify;
    expect(rules).toContainEqual({
      recipients: "beneficiary_if_proxy_actor",
      kind: "proxy_submitted_notice",
    });
    expect(rules).toContainEqual({ recipients: "acting_party", kind: "application_submitted" });
    expect(recipientsMayOverlap("acting_party", "beneficiary_if_proxy_actor")).toBe(false);
    expect(recipientsMayOverlap("applicant", "beneficiary_if_proxy_actor")).toBe(true);
    expect(recipientsMayOverlap("applicant", "researcher_pool")).toBe(false);
  });

  it("كل بطاقة تفتح مهلة استكمال ترسل للمتقدم إشعارًا يبين الموعد، والتي تطلب بنودًا جديدة تبين البنود أيضًا (W)", () => {
    let checked = 0;
    for (const card of TRANSITION_CARDS) {
      for (const axesAfter of afterScenarios(card)) {
        const opening = selectDeadlineEffects(card, { axesAfter }).filter(
          effect =>
            (effect.op === "open" || effect.op === "supersede_and_open") &&
            effect.kind === "completion"
        );
        if (!opening.length) continue;
        checked += 1;
        expect(card.deadline?.kind, card.key).toBe("completion");
        const sent = selectNotificationRules(card, {
          axesAfter,
          applicantStatusChanged: true,
        }).filter(rule => rule.recipients === "applicant");
        expect(sent.length, `${card.key}: لا إشعار للمتقدم مع فتح المهلة`).toBeGreaterThan(0);
        for (const rule of sent) {
          const variables = NOTIFICATION_TEMPLATES[rule.kind].variables as readonly string[];
          expect(variables, `${card.key}: ${rule.kind}`).toContain("dueAtAr");
          if (opening.some(effect => effect.op === "open"))
            expect(variables, `${card.key}: ${rule.kind}`).toContain("itemsAr");
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  it("T08 يعلن التذكيرين اختياريين بمفتاح المهلة، وT09 بمفتاح الانقضاء، ولا يرسل T08 شيئًا ما لم يسمِّ المعالج التذكير", () => {
    const reminder = TRANSITIONS.send_reminder;
    expect(reminder.outputs.dedupe).toBe("deadline_reminder");
    expect(new Set(reminder.outputs.notify.map(rule => rule.kind))).toEqual(
      new Set(["completion_reminder_1", "completion_reminder_2"])
    );
    const after = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "incomplete",
    });
    expect(
      selectNotificationRules(reminder, { axesAfter: after, applicantStatusChanged: false })
    ).toEqual([]);
    expect(
      selectNotificationRules(reminder, {
        axesAfter: after,
        applicantStatusChanged: false,
        handlerNotify: ["completion_reminder_2"],
      }).map(rule => [rule.recipients, rule.kind])
    ).toEqual([
      ["applicant", "completion_reminder_2"],
      ["proxy_submitter", "completion_reminder_2"],
    ]);
    expect(TRANSITIONS.administrative_close.outputs.dedupe).toBe("deadline_expire");
  });

  it("T20i يرسل القرار العام بلا نص حر ويلغي المهلة عند الحسم، ويطلب المعلومات ببنودها ويفتح مهلة في الفرع الآخر", () => {
    const interim = TRANSITIONS.record_decision_interim;
    const decided = applyAxisPatch(INITIAL_AXES, {
      request: "decided",
      verification: "complete",
      deliberation: "concluded",
      eligibility: "meets",
    });
    const moreInfo = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "incomplete",
      deliberation: "needs_represent",
      eligibility: "needs_study",
    });
    expect(
      selectNotificationRules(interim, { axesAfter: decided, applicantStatusChanged: true }).map(
        rule => rule.kind
      )
    ).toEqual(["decision_recorded_generic", "decision_recorded_generic"]);
    expect(NOTIFICATION_TEMPLATES.decision_recorded_generic.variables).not.toContain(
      "applicantReasonAr"
    );
    expect(selectDeadlineEffects(interim, { axesAfter: decided }).map(effect => effect.op)).toEqual(
      ["cancel_open"]
    );
    expect(
      selectNotificationRules(interim, { axesAfter: moreInfo, applicantStatusChanged: true }).map(
        rule => rule.kind
      )
    ).toEqual(["more_information_requested", "more_information_requested"]);
    expect(
      selectDeadlineEffects(interim, { axesAfter: moreInfo }).map(effect => effect.op)
    ).toEqual(["open"]);
    expect(TRANSITIONS.record_more_information.outputs.applicantEventMessage).toBe(
      "completion_requested"
    );
  });

  it("T16 يرسل «القرار جاهز» أو «إعادة العرض» بحسب النتيجة لا الاثنين، وT11 وT12 لا يرسلان إن لم تتغير العبارة", () => {
    const close = TRANSITIONS.close_round;
    const ready = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "complete",
      eligibility: "meets",
      deliberation: "awaiting_decision",
    });
    const represent = applyAxisPatch(ready, { deliberation: "needs_represent" });
    expect(
      selectNotificationRules(close, { axesAfter: ready, applicantStatusChanged: true }).map(
        rule => rule.kind
      )
    ).toEqual(["decision_ready"]);
    expect(
      selectNotificationRules(close, { axesAfter: represent, applicantStatusChanged: true }).map(
        rule => rule.kind
      )
    ).toEqual(["round_needs_represent", "round_needs_represent"]);
    for (const key of ["record_verification", "apply_policy"] as const) {
      expect(
        selectNotificationRules(TRANSITIONS[key], {
          axesAfter: ready,
          applicantStatusChanged: false,
        }),
        key
      ).toEqual([]);
      expect(
        selectNotificationRules(TRANSITIONS[key], {
          axesAfter: ready,
          applicantStatusChanged: true,
        }).length,
        key
      ).toBeGreaterThan(0);
    }
  });

  it("رسالة الحدث البديلة للمتقدم من القائمة الآمنة، وصيغة منع التكرار من القائمة المغلقة", () => {
    for (const card of TRANSITION_CARDS) {
      if (card.outputs.applicantEventMessage)
        expect(
          Object.prototype.hasOwnProperty.call(
            APPLICANT_EVENT_MESSAGES,
            card.outputs.applicantEventMessage
          ),
          card.key
        ).toBe(true);
      if (card.outputs.dedupe)
        expect(NOTIFICATION_DEDUPE_SCHEMES as readonly string[], card.key).toContain(
          card.outputs.dedupe
        );
    }
  });
});

describe("دورة المهل ومتغيرات القوالب", () => {
  it("كل بطاقة تُخرج طلبًا مقدَّمًا من «ناقص» (أو تخرجه من «مقدَّم») تغلق مهلة الاستكمال أو تلغيها، فلا تذكير بعد عودة الدراسة", () => {
    let checked = 0;
    for (const card of TRANSITION_CARDS) {
      for (const before of VALID_COMBINATIONS) {
        if (
          before.request !== "submitted" ||
          before.verification !== "incomplete" ||
          !axesMatch(before, card.from)
        )
          continue;
        const afters =
          card.to !== "computed"
            ? [applyAxisPatch(before, card.to)]
            : card.mayChange.includes("verification")
              ? AXIS_VALUES.verification.map(value =>
                  applyAxisPatch(before, { verification: value })
                )
              : [before];
        for (const after of afters) {
          if (
            (after.request === "submitted" && after.verification === "incomplete") ||
            axisInvariantViolations(after).length
          )
            continue;
          const effects = selectDeadlineEffects(card, { axesAfter: after });
          const closes = effects.some(
            effect =>
              (effect.op === "close" && effect.kind === "completion") ||
              (effect.op === "cancel_open" && effect.kinds.includes("completion"))
          );
          expect(closes, `${card.key}: ${JSON.stringify(before)} ← ${JSON.stringify(after)}`).toBe(
            true
          );
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    const inProgress = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "in_progress",
    });
    for (const key of ["record_verification", "apply_policy", "return_to_research"] as const)
      expect(
        selectDeadlineEffects(TRANSITIONS[key], { axesAfter: inProgress }),
        key
      ).toContainEqual(expect.objectContaining({ op: "cancel_open", kinds: ["completion"] }));
    expect(
      selectDeadlineEffects(TRANSITIONS.record_verification, {
        axesAfter: applyAxisPatch(inProgress, { verification: "incomplete" }),
      })
    ).toEqual([]);
  });

  it("التمديد التلقائي لتأخر التذكير بطاقة نظام مستقلة: يمدد المهلة في المكان، ويُشعر المتقدم والمدخل، بمفتاح منفصل عن التذكير", () => {
    const extend = TRANSITIONS.auto_extend_deadline;
    expect(extend.actor).toBe("system");
    expect(extend.outputs.event).toBe("deadline_auto_extended");
    expect(extend.outputs.deadlines).toEqual([{ op: "extend", kind: "completion" }]);
    expect(extend.entryChecks).toEqual(["reminder_due", "reminder_late_over_24h"]);
    const after = applyAxisPatch(INITIAL_AXES, {
      request: "submitted",
      verification: "incomplete",
    });
    expect(
      selectNotificationRules(extend, { axesAfter: after, applicantStatusChanged: false }).map(
        rule => [rule.recipients, rule.kind]
      )
    ).toEqual([
      ["applicant", "deadline_auto_extended"],
      ["proxy_submitter", "deadline_auto_extended"],
    ]);
    const target = { eventId: 9, recipientUserId: 3 };
    const extendKey = notificationDedupeKey(
      resolveDedupeScope(extend, { scheme: "deadline_auto_extend", deadlineId: 4, index: 1 }),
      target
    );
    const reminderKey = notificationDedupeKey(
      resolveDedupeScope(TRANSITIONS.send_reminder, {
        scheme: "deadline_reminder",
        deadlineId: 4,
        index: 1,
      }),
      target
    );
    expect(extendKey).not.toBe(reminderKey);
    expect(
      TRANSITION_CARDS.filter(card =>
        card.outputs.notify.some(rule => rule.kind === "deadline_auto_extended")
      ).map(card => card.key)
    ).toEqual(["auto_extend_deadline"]);
  });

  it("كل نوع مهلة تغلقه بطاقة أو تلغيه أو تمدده أو يشترطه فحص دخول تفتحه بطاقة ما، وcard.deadline يطابق ما تفتحه", () => {
    const opened = new Set<DeadlineKind>();
    const needed = new Map<DeadlineKind, string>();
    for (const card of TRANSITION_CARDS) {
      for (const effect of card.outputs.deadlines ?? []) {
        if (effect.op === "open" || effect.op === "supersede_and_open") {
          opened.add(effect.kind);
          expect(card.deadline?.kind, card.key).toBe(effect.kind);
        } else if (effect.op === "cancel_open")
          for (const kind of effect.kinds) needed.set(kind, card.key);
        else needed.set(effect.kind, card.key);
      }
      for (const check of card.entryChecks) {
        const kind = ENTRY_CHECKS_REQUIRING_OPEN_DEADLINE[check];
        if (kind) needed.set(kind, `${card.key}.${check}`);
      }
      if (card.deadline)
        expect(card.deadline.windowConfigKey, card.key).toBe(
          card.deadline.kind === "appeal_window" ? "appeal.windowDays" : "completion.windowDays"
        );
    }
    expect(needed.has("appeal_window")).toBe(true);
    for (const [kind, by] of needed)
      expect(opened.has(kind), `${kind} ← ${by}: لا بطاقة تفتحها`).toBe(true);
    for (const key of ["record_decision", "record_non_presentation"] as const) {
      expect(TRANSITIONS[key].outputs.deadlines, key).toContainEqual({
        op: "open",
        kind: "appeal_window",
        optional: true,
      });
      expect(TRANSITIONS[key].outputs.notify, key).toContainEqual({
        recipients: "applicant",
        kind: "decision_recorded_appealable",
        optional: true,
      });
    }
  });

  it("كل قالب تستعمله بطاقة، إلا إشعارات خارج البطاقات المعلنة (طلب الاستئناف وسجل القرارات، ومن العضويات والتفويضات، ومن تصعيد الحكم وجوابه، ومن الاستثناء المعلن والدور الحساس والإفراج)", () => {
    const outsideCards: NotificationKind[] = [
      "resume_requested",
      "register_resolved",
      "committee_membership_changed",
      "delegation_changed",
      "judgment_escalated",
      "escalation_answered",
      "sod_exception_used",
      "sod_exception_used_application",
      "sensitive_role_granted",
      "register_blocking_released",
    ];
    const used = new Set(
      TRANSITION_CARDS.flatMap(card => card.outputs.notify.map(rule => rule.kind))
    );
    for (const kind of NOTIFICATION_KINDS)
      expect(used.has(kind) !== outsideCards.includes(kind), kind).toBe(true);
  });

  it("لكل متغير في كل قالب ترسله بطاقة مصدر معلن (المنفّذ، أو المهلة المفتوحة، أو handlerValues)، ولا handlerValues بلا قالب يستعملها", () => {
    for (const card of TRANSITION_CARDS) {
      for (const rule of card.outputs.notify)
        for (const variable of NOTIFICATION_TEMPLATES[rule.kind]
          .variables as readonly TemplateVariable[])
          expect(
            templateVariableSource(card, variable),
            `${card.key}: ${rule.kind}.${variable}`
          ).not.toBeNull();
      for (const variable of card.outputs.handlerValues ?? [])
        expect(
          card.outputs.notify.some(rule =>
            (NOTIFICATION_TEMPLATES[rule.kind].variables as readonly string[]).includes(variable)
          ),
          `${card.key}: ${variable}`
        ).toBe(true);
    }
    for (const key of ["send_reminder", "auto_extend_deadline", "extend_completion"] as const)
      expect(templateVariableSource(TRANSITIONS[key], "dueAtAr"), key).toBe("open_deadline");
  });
});
