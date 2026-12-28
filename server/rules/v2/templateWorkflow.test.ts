/**
 * افتراضيات قوالب v2 لها منتِج، وworkflowConfigIssues يرفض
 * مدة استحقاق أو مهلة مسبقة أو صلاحية هوية غير صالحة، فلا يتجاهلها entitlementPeriodFor بصمت ولا يعمل فحص بقيمة مخترعة.
 */
import { describe, expect, it } from "vitest";
import {
  resolveWorkflowConfig,
  SAFE_DEFAULT_WORKFLOW_CONFIG,
  V2_TEMPLATE_WORKFLOW_DEFAULTS,
  withV2DraftWorkflowDefaults,
  workflowConfigIssues,
} from "@shared/workflow/workflowConfig";
import { DECISION_REGISTER_SEEDS } from "../../domain/decisionRegister";
import { validatePolicyDraft } from "../../domain/policyValidation";
import { entitlementPeriodFor } from "../../domain/periodic";
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "../../rulesEngine";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { GOVERNMENT_SUPPORT_HELP_AR } from "@shared/presentationLabels";
import { REFERENCE_CASES } from "@shared/fixtures/programs/scoringPrograms";
import {
  CONDITION_PROGRAM_PRODUCTS,
  CONDITION_PROGRAM_SOURCES,
  conditionProgramBenefitRules,
  conditionProgramTemplates,
} from "@shared/fixtures/programs/conditionPrograms";
import { evaluateV2 } from "./evaluate";
import { scoringProgramTables } from "./tables";

const REGISTRY = {
  openDecisionCodes: new Set(
    DECISION_REGISTER_SEEDS.filter(seed => seed.status !== "resolved").map(seed => seed.code)
  ),
};

describe("افتراضيات قوالب v2 (evidence-sources وentitlement-duration)", () => {
  it("الافتراضيات المشتركة: مستند الدخل 90 يومًا والهوية يوم القرار، والمدة والمهلة المسبقة فارغتان؛ والنسخ القائمة (NULL) كما هي", () => {
    expect(V2_TEMPLATE_WORKFLOW_DEFAULTS).toEqual({
      evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      entitlement: { months: null, reverificationLeadDays: null },
    });
    expect(SAFE_DEFAULT_WORKFLOW_CONFIG.evidence).toMatchObject({
      incomeDocMaxAgeDays: null,
      identityValidAt: null,
    });
    expect(SAFE_DEFAULT_WORKFLOW_CONFIG.entitlement).toEqual({
      months: null,
      reverificationLeadDays: null,
    });
  });

  it("قالب النفقة: 12 شهرًا وبوابة بـ 25 نقطة تصويت على الأكثر وحد قبول 65، والإيجار بلا مدة وبالبوابة نفسها (rent-presentation-gate)؛ وكلاهما evidence-sources بقيمه، وبلا خطأ في المدقق مع قاعدته", () => {
    const nafaqa = resolveWorkflowConfig(policyTemplateWorkflowsV2.nafaqa);
    expect(nafaqa.entitlement).toEqual({ months: 12, reverificationLeadDays: null });
    expect(nafaqa.presentationGate).toEqual({
      mode: "score_reachable",
      maxVoteScore: 25,
      finalThreshold: 65,
    });
    expect(nafaqa.evidence).toMatchObject({
      incomeDocMaxAgeDays: 90,
      identityValidAt: "decision_date",
    });
    const rent = resolveWorkflowConfig(policyTemplateWorkflowsV2.rent);
    expect(rent.entitlement).toEqual({ months: null, reverificationLeadDays: null });
    expect(rent.presentationGate).toEqual({
      mode: "score_reachable",
      maxVoteScore: 25,
      finalThreshold: 65,
    });
    expect(rent.evidence).toMatchObject({
      incomeDocMaxAgeDays: 90,
      identityValidAt: "decision_date",
    });
    for (const product of ["nafaqa", "rent"] as const) {
      expect(workflowConfigIssues(policyTemplateWorkflowsV2[product]), product).toEqual([]);
      const findings = validatePolicyDraft(
        {
          ruleSchema: policyTemplatesV2[product],
          fieldSchema: {},
          workflowSchema: policyTemplateWorkflowsV2[product],
        },
        REGISTRY
      );
      expect(
        findings.filter(item => item.severity === "error").map(item => item.code),
        product
      ).toEqual([]);
    }
    // المدة من القالب تكتب نهاية الاستحقاق للاعتماد (T20)، فلا تبقى في بيانات الاختبار وحدها.
    expect(entitlementPeriodFor(nafaqa, new Date(2026, 0, 15, 12), "approved")).not.toBeNull();
    expect(entitlementPeriodFor(rent, new Date(2026, 0, 15, 12), "approved")).toBeNull();
  });

  it("workflowConfigIssues يرفض مدة غير صحيحة أو أقل من شهر، ومهلة مسبقة سالبة، وصلاحية هوية بغير تاريخ القرار، وإعدادات أدلة ليست كائنًا", () => {
    const issue = (schema: unknown) => workflowConfigIssues(schema);
    expect(issue({ entitlement: { months: 1.5 } })).toEqual([
      "مدة الاستحقاق عدد أشهر صحيح موجب، أو فارغة بلا مدة.",
    ]);
    expect(issue({ entitlement: { months: 0 } })).toHaveLength(1);
    expect(issue({ entitlement: { months: "12" } })).toHaveLength(1);
    expect(issue({ entitlement: { months: 12, reverificationLeadDays: -1 } })).toEqual([
      "مهلة إعادة التحقق قبل نهاية الاستحقاق عدد أيام صحيح غير سالب، أو فارغة.",
    ]);
    expect(issue({ entitlement: "12" })).toEqual(["إعدادات الاستحقاق غير صالحة."]);
    expect(issue({ evidence: { identityValidAt: "submission_date" } })).toEqual([
      "صلاحية الهوية تُفحص بتاريخ القرار (decision_date) أو لا تُفحص.",
    ]);
    expect(issue({ evidence: 90 })).toEqual(["إعدادات صلاحية الأدلة غير صالحة."]);
    expect(
      issue({
        entitlement: { months: null, reverificationLeadDays: null },
        evidence: { incomeDocMaxAgeDays: null, identityValidAt: null },
      })
    ).toEqual([]);
    expect(
      issue({
        entitlement: { months: 12, reverificationLeadDays: 0 },
        evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      })
    ).toEqual([]);
    // قيمة غير صالحة لا تُشغَّل: resolveWorkflowConfig يرفضها صراحة بدل أن يتجاهلها entitlementPeriodFor.
    expect(() => resolveWorkflowConfig({ entitlement: { months: 1.5 } })).toThrow("مدة الاستحقاق");
  });

  it("withV2DraftWorkflowDefaults يملأ evidence وentitlement الغائبين لمسودة v2 وحدها، ولا يغيّر الصريح ولا v1، ولا يمس المجمّد", () => {
    expect(withV2DraftWorkflowDefaults(policyTemplatesV2.rent, undefined)).toEqual(
      V2_TEMPLATE_WORKFLOW_DEFAULTS
    );
    expect(withV2DraftWorkflowDefaults(policyTemplatesV2.rent, null)).toEqual(
      V2_TEMPLATE_WORKFLOW_DEFAULTS
    );
    expect(
      withV2DraftWorkflowDefaults(policyTemplatesV2.nafaqa, { presentationGate: { mode: "none" } })
    ).toEqual({ presentationGate: { mode: "none" }, ...V2_TEMPLATE_WORKFLOW_DEFAULTS });
    expect(
      withV2DraftWorkflowDefaults(policyTemplatesV2.nafaqa, policyTemplateWorkflowsV2.nafaqa)
    ).toEqual(policyTemplateWorkflowsV2.nafaqa);
    const explicit = { evidence: { incomeDocMaxAgeDays: null }, entitlement: { months: 12 } };
    expect(withV2DraftWorkflowDefaults(policyTemplatesV2.nafaqa, explicit)).toEqual(explicit);
    expect(withV2DraftWorkflowDefaults({ factors: [] }, undefined)).toBeNull();
    expect(withV2DraftWorkflowDefaults({ factors: [] }, { voting: {} })).toEqual({ voting: {} });
    const filled = withV2DraftWorkflowDefaults(policyTemplatesV2.rent, null) as {
      evidence: Record<string, unknown>;
    };
    filled.evidence.incomeDocMaxAgeDays = 1;
    expect(V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence.incomeDocMaxAgeDays).toBe(90);
  });
});

describe("قوالب الجداول المالية", () => {
  it("قالبا v2 بأساس الإجماع all_present_eligible، وبقية سياسة التصويت كما هي", () => {
    for (const product of ["nafaqa", "rent"] as const) {
      const voting = resolveWorkflowConfig(policyTemplateWorkflowsV2[product]).voting;
      expect(voting.unanimityBasis, product).toBe("all_present_eligible");
      expect(policyTemplateWorkflowsV2[product].voting).toEqual({
        ...DEFAULT_VOTE_POLICY,
        scoreMapping: { ...VOTE_SCORE_MAPPING },
        unanimityBasis: "all_present_eligible",
      });
    }
  });

  it("قالبا v2: رموز الشرائح باقية، ورموز المبلغ حُسمت فلا تُعلن؛ ثلاثة رموز لكل قالب بالترتيب وبلا تكرار", () => {
    const bandCodes = [
      { code: "band-income-ceiling", affects: ["factors.income"] },
      { code: "band-zero-dependents", affects: ["factors.dependents"] },
      { code: "band-minimum-age", affects: ["factors.age"] },
    ];
    expect(policyTemplatesV2.nafaqa.pendingDecisions).toEqual(bandCodes);
    expect(policyTemplatesV2.rent.pendingDecisions).toEqual(bandCodes);
    for (const product of ["nafaqa", "rent"] as const) {
      const list = policyTemplatesV2[product].pendingDecisions.map(item => item.code);
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it("الجداول ومعاملات المبلغ في القالبين: النفقة جدول المبلغ وحد أدنى 1,200 بلا مستوى أعلى بمفهوم المعالين (حسم nafaqa-minimum-amount)، والإيجار الوفر والتصنيف بلا معاملات مبلغ", () => {
    expect(policyTemplatesV2.nafaqa.tables).toEqual(scoringProgramTables("nafaqa"));
    expect(policyTemplatesV2.nafaqa.amountPolicy).toEqual({
      higherTierAbove: null,
      minimumAmount: 1200,
      multiplierConcept: "dependents",
    });
    expect(policyTemplatesV2.rent.tables).toEqual(scoringProgramTables("rent"));
    expect(policyTemplatesV2.rent.amountPolicy).toBeUndefined();
  });

  it("نص الدخل المساعد income-government-support في القالبين (ج)، ولا يغيّر نتيجة أي حالة مرجعية", () => {
    for (const product of ["nafaqa", "rent"] as const) {
      const income = policyTemplatesV2[product].factors.find(factor => factor.id === "income")!;
      expect(income.helpAr, product).toBe(GOVERNMENT_SUPPORT_HELP_AR);
      expect(
        policyTemplatesV2[product].factors
          .filter(factor => factor.helpAr !== undefined)
          .map(factor => factor.id)
      ).toEqual(["income"]);
    }
    for (const item of REFERENCE_CASES) {
      const rule = policyTemplatesV2[item.product];
      const stripped = {
        ...rule,
        factors: rule.factors.map(({ helpAr: _help, ...factor }) => factor),
      };
      expect(
        evaluateV2(rule, item.data, "committee", { voteCategory: "unanimous" }),
        item.code
      ).toEqual(evaluateV2(stripped, item.data, "committee", { voteCategory: "unanimous" }));
    }
  });

  it("قوالب البرامج الأربعة: السقوف والمستلمون، والسقف قاعدة مبلغ لا توجيه مداولة", () => {
    expect(conditionProgramBenefitRules).toEqual({
      debts: {
        benefitType: "committee_amount_within_cap",
        capAmount: 35000,
        period: "one_time",
        recipientType: "creditor",
        recipientVerificationRequired: true,
      },
      renovation: {
        benefitType: "committee_amount_within_cap",
        capAmount: 15000,
        period: "one_time",
        recipientType: "service_provider",
        recipientVerificationRequired: true,
      },
      health: {
        benefitType: "committee_amount_within_cap",
        capAmount: 25000,
        period: "one_time",
        recipientType: "service_provider",
        recipientVerificationRequired: true,
      },
      emergency: {
        benefitType: "committee_amount_within_cap",
        capAmount: 10000,
        period: "one_time",
        recipientType: "applicant",
        recipientVerificationRequired: true,
      },
    });
    for (const product of CONDITION_PROGRAM_PRODUCTS) {
      const deliberation = CONDITION_PROGRAM_SOURCES[product].deliberation;
      expect(deliberation.sourceKey).toBe(`tpl.${product}.delib`);
      const { guidance, publicDecisionNote } = conditionProgramTemplates[product];
      expect(guidance.length, product).toBeGreaterThan(0);
      for (const item of guidance) expect(item.sourceKey, item.id).toBe(deliberation.sourceKey);
      // مبلغ السقف في القاعدة وحدها، لا في نص المداولة ولا التوجيهات ولا الملاحظة العامة، فلا يخالف نصٌ القاعدةَ حين تعدّلها الجهة.
      const cap = conditionProgramBenefitRules[product].capAmount;
      for (const text of [
        deliberation.textAr,
        publicDecisionNote,
        ...guidance.map(item => item.label),
      ])
        for (const written of [String(cap), cap.toLocaleString("en-US")])
          expect(text, product).not.toContain(written);
    }
  });
});
