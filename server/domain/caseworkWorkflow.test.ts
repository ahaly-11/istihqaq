/**
 * دوال دراسة الحالة النقية: policyDataFromFacts وcaseworkBlockers وpolicyApplicationAxes (محاور T12).
 */
import { describe, expect, it } from "vitest";
import {
  OPEN_COMPLETION_BLOCKER,
  caseworkBlockers,
  isApplicantPendingCompletion,
  isDecisiveFactKey,
  policyApplicationAxes,
  policyDataFromFacts,
} from "./caseworkWorkflow";
import { policyTemplates } from "../rulesEngine";

describe("ربط دراسة الحالة بالتقييم والقرار", () => {
  it("يستبدل قيمة الطلب فقط بحقيقة موثقة معتمدة ويحتفظ بالتصريح غير المعتمد", () => {
    const result = policyDataFromFacts({ monthlyIncome: 3400, dependents: 2 }, [
      {
        fieldKey: "monthlyIncome",
        value: { value: 3400 },
        valueKind: "declared",
        applicability: "applicable",
        isPolicyValue: 0,
        recordedAt: new Date("2026-01-01"),
      },
      {
        fieldKey: "monthlyIncome",
        value: { value: 4700 },
        valueKind: "verified",
        applicability: "applicable",
        isPolicyValue: 1,
        recordedAt: new Date("2026-01-02"),
      },
    ]);
    expect(result).toEqual({ monthlyIncome: 4700, dependents: 2 });
  });

  it("لا تدخل حقيقة «متعذر التحقق» بيانات السياسة ولا تستبدل التصريح بصفر", () => {
    const result = policyDataFromFacts({ monthlyIncome: 3400 }, [
      {
        fieldKey: "monthlyIncome",
        value: { state: "unverifiable" },
        valueKind: "declared",
        applicability: "unknown",
        isPolicyValue: 0,
        recordedAt: new Date("2026-01-03"),
      },
    ]);
    expect(result).toEqual({ monthlyIncome: 3400 });
  });

  it("يكشف الدليل المتعارض والمهمة المفتوحة كحواجز قبل القرار", () => {
    expect(
      caseworkBlockers(
        [{ title: "تحقق من الدخل", status: "in_progress" }],
        [{ title: "تعريف راتب", state: "conflicting" }]
      )
    ).toHaveLength(2);
    expect(
      caseworkBlockers(
        [{ title: "تحقق من الدخل", status: "completed" }],
        [{ title: "تعريف راتب", state: "verified" }]
      )
    ).toEqual([]);
  });
});

describe("محاور T12 بعد إعادة قراءة السياسة (policyApplicationAxes)", () => {
  const none = { tasks: [], evidence: [] };
  /** بلا طلب استكمال مفتوح ما لم يُذكر. */
  const axesOf = (
    input: Omit<Parameters<typeof policyApplicationAxes>[0], "openCompletionRequests"> & {
      openCompletionRequests?: number;
    }
  ) =>
    policyApplicationAxes({
      ...input,
      openCompletionRequests: Array.from({ length: input.openCompletionRequests ?? 0 }, () => ({
        source: "researcher" as const,
      })),
    });

  it("بلا حواجز والتقييم غير ناقص: التحقق مكتمل والأهلية من التقييم، ويُمسح سبب التوقف", () => {
    expect(
      axesOf({ currentVerification: "not_started", outcome: "needs_review", ...none })
    ).toMatchObject({
      verification: "complete",
      eligibility: "needs_study",
      stopReasonCode: null,
      blockers: [],
    });
    expect(
      axesOf({ currentVerification: "in_progress", outcome: "eligible", ...none })
    ).toMatchObject({ verification: "complete", eligibility: "meets" });
    expect(
      axesOf({ currentVerification: "complete", outcome: "ineligible", ...none })
    ).toMatchObject({ verification: "complete", eligibility: "does_not_meet" });
  });

  it("الدليل المتعارض يجعل التحقق «متعارضًا» بسبب data_conflict، ويتقدم على المهام والأدلة المطلوبة", () => {
    const result = axesOf({
      currentVerification: "complete",
      outcome: "eligible",
      tasks: [{ title: "مهمة", status: "open" }],
      evidence: [
        { title: "كشف", state: "conflicting" },
        { title: "تعريف", state: "requested" },
      ],
    });
    expect(result).toMatchObject({ verification: "conflicting", stopReasonCode: "data_conflict" });
    expect(result.blockers).toHaveLength(3);
  });

  it("الدليل المطلوب ثم المهمة المفتوحة: التحقق جارٍ بسببه الأدق، ولا يبقى «مكتملًا» مع حاجب جديد", () => {
    expect(
      axesOf({
        currentVerification: "complete",
        outcome: "eligible",
        tasks: [],
        evidence: [{ title: "تعريف", state: "received" }],
      })
    ).toMatchObject({ verification: "in_progress", stopReasonCode: "evidence_pending" });
    expect(
      axesOf({
        currentVerification: "complete",
        outcome: "eligible",
        tasks: [{ title: "مهمة", status: "in_progress" }],
        evidence: [],
      })
    ).toMatchObject({ verification: "in_progress", stopReasonCode: "open_mandatory_task" });
  });

  it("التقييم الناقص بلا مهمة مفتوحة (أُغلقت مهمة المعلومة الناقصة) لا يكتمل به التحقق، والأهلية غير محسومة", () => {
    expect(
      axesOf({
        currentVerification: "in_progress",
        outcome: "incomplete",
        tasks: [{ title: "مهمة", status: "completed" }],
        evidence: [],
      })
    ).toMatchObject({
      verification: "in_progress",
      eligibility: "undetermined",
      stopReasonCode: "missing_data",
    });
  });

  it("التحقق الناقص (بانتظار المتقدم) يبقى ناقصًا مع الحواجز، ولا يُلمس سبب توقفه فيبقى الثابت I8 محققًا", () => {
    const result = axesOf({
      currentVerification: "incomplete",
      outcome: "incomplete",
      tasks: [{ title: "مهمة", status: "open" }],
      evidence: [],
    });
    expect(result.verification).toBe("incomplete");
    expect(result.stopReasonCode).toBeUndefined();
  });

  it("التحقق الناقص يخرج إلى «مكتمل» إن لم يبق حاجب ولا طلب استكمال مفتوح (فتلغي البطاقة مهلة الاستكمال، ولا طلب مفتوح يُسحب)", () => {
    expect(
      axesOf({ currentVerification: "incomplete", outcome: "eligible", ...none })
    ).toMatchObject({ verification: "complete", stopReasonCode: null });
  });

  it("طلب الاستكمال المفتوح حاجب: التحقق الناقص يبقى ناقصًا بلا مهمة ولا دليل، فلا تسحب T12 الطلب من المتقدم ضمنًا", () => {
    const result = axesOf({
      currentVerification: "incomplete",
      outcome: "eligible",
      ...none,
      openCompletionRequests: 1,
    });
    expect(result).toMatchObject({
      verification: "incomplete",
      stopReasonCode: undefined,
      blockers: [OPEN_COMPLETION_BLOCKER],
    });
    // خرق I8 (طلب مفتوح والتحقق غير ناقص): لا اكتمال، ولا تدخل T12 «ناقص» بنفسها.
    expect(
      axesOf({
        currentVerification: "in_progress",
        outcome: "eligible",
        ...none,
        openCompletionRequests: 1,
      })
    ).toMatchObject({ verification: "in_progress", stopReasonCode: "missing_documents" });
  });
});

describe("طلب الاستكمال المرحّل (legacy_migration، 0017) ليس حاجبًا لـ T12", () => {
  it("التحقق الناقص بطلب مرحّل وحده يخرج إلى «مكتمل» إن لم يبق حاجب، فتلغي البطاقة الطلب المرحّل؛ وطلب الباحث يبقى حاجبًا", () => {
    expect(isApplicantPendingCompletion({ source: "legacy_migration" })).toBe(false);
    for (const source of [
      "researcher",
      "decision_more_information",
      "committee_return",
      "appeal",
    ] as const)
      expect(isApplicantPendingCompletion({ source }), source).toBe(true);
    expect(
      policyApplicationAxes({
        currentVerification: "incomplete",
        outcome: "eligible",
        tasks: [],
        evidence: [],
        openCompletionRequests: [{ source: "legacy_migration" }],
      })
    ).toMatchObject({ verification: "complete", stopReasonCode: null, blockers: [] });
    // مع مهمة الباحث المفتوحة يبقى ناقصًا (سبب الترحيل الأصلي)، ولا يُلمس missing_documents.
    expect(
      policyApplicationAxes({
        currentVerification: "incomplete",
        outcome: "eligible",
        tasks: [{ title: "مهمة", status: "open" }],
        evidence: [],
        openCompletionRequests: [{ source: "legacy_migration" }],
      })
    ).toMatchObject({ verification: "incomplete", stopReasonCode: undefined });
    expect(
      policyApplicationAxes({
        currentVerification: "incomplete",
        outcome: "eligible",
        tasks: [],
        evidence: [],
        openCompletionRequests: [{ source: "researcher" }],
      })
    ).toMatchObject({ verification: "incomplete", blockers: [OPEN_COMPLETION_BLOCKER] });
  });
});

describe("المعلومة الحاسمة لتعليق القرار (isDecisiveFactKey)", () => {
  it("عامل مرحلة المتقدم أو الدراسة أو الاستثناء حاسم؛ وعامل اللجنة والمعلومة خارج القاعدة غير حاسمين", () => {
    const rule = policyTemplates.nafaqa;
    expect(isDecisiveFactKey(rule, "monthlyIncome")).toBe(true);
    expect(isDecisiveFactKey(rule, "healthStatus")).toBe(true);
    expect(isDecisiveFactKey(rule, "committeeVote")).toBe(false);
    expect(isDecisiveFactKey(rule, "nationalAddress")).toBe(false);
    expect(isDecisiveFactKey({ factors: [], exceptions: [{ fieldId: "x" }] }, "x")).toBe(true);
  });
});
