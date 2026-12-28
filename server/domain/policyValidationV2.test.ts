/**
 * مدقق v2 للشروط والضوابط والمجموعات وجدول الربط
 * المحرك يقرأ الشروط فلا ترفضها المسودة، والتدقيق بقواعدها: الملزم وحده يمنع، والمجموعة بلا emptyPolicy خطأ
 * ومفتاح الحكم الواحد بهدف واحد، والتاريخ المرجعي والتقويم قراران صريحان، ولا رمز يُخترع لخيار غير مربوط.
 */
import { describe, expect, it } from "vitest";
import { findingsBlockPublish, type PolicyFinding } from "@shared/workflow/versioning";
import { DEFAULT_VOTE_POLICY } from "@shared/workflow/votePolicy";
import { V2_TEMPLATE_WORKFLOW_DEFAULTS } from "@shared/workflow/workflowConfig";
import type { ConditionV2, ControlV2 } from "@shared/rules/conditionsV2";
import {
  CONDITION_PROGRAM_PRODUCTS,
  conditionProgramTemplateWorkflows,
  conditionProgramTemplates,
} from "@shared/fixtures/programs/conditionPrograms";
import { policyTemplatesV2, policyTemplateWorkflowsV2, type RuleSchemaV2 } from "../rulesEngine";
import { DECISION_REGISTER_SEEDS } from "./decisionRegister";
import { decisionTitleAr, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { validatePolicyDraft } from "./policyValidation";
import { validateConditionsV2 } from "./policyValidationV2";

const OPEN = new Set(
  DECISION_REGISTER_SEEDS.filter(seed => seed.status !== "resolved").map(seed => seed.code)
);
const REGISTRY = { openDecisionCodes: OPEN };
/** السجل بعد حسم condition-strength (لاختبار القواعد العامة على بنود بلا حراسة القرار المفتوح). */
const STRENGTH_RESOLVED = {
  openDecisionCodes: new Set(Array.from(OPEN).filter(code => code !== "condition-strength")),
};
const WORKFLOW = { voting: { ...DEFAULT_VOTE_POLICY } };
const codes = (findings: PolicyFinding[], severity: PolicyFinding["severity"]) =>
  findings.filter(item => item.severity === severity).map(item => item.code);
const judgment = (judgmentKey: string, extra: Record<string, unknown> = {}) => ({
  kind: "human_judgment" as const,
  judgmentKey,
  requiresEvidence: false,
  guidanceSourceKey: "tpl.debts.cond.essential",
  ...extra,
});
const cond = (id: string, extra: Partial<ConditionV2> = {}): ConditionV2 => ({
  id,
  label: `الشرط ${id}`,
  sourceKey: "tpl.debts.cond.essential",
  subject: "application",
  strength: "unspecified",
  whenFalse: "refer",
  whenUnknown: "request_evidence",
  evaluation: judgment(id),
  ...extra,
});
const ctrl = (id: string, extra: Partial<ControlV2> = {}): ControlV2 => ({
  id,
  label: `الضابط ${id}`,
  sourceKey: "tpl.debts.ctl.lost_income",
  subject: "application",
  direction: "unspecified",
  strength: "unspecified",
  evaluation: judgment(id, { guidanceSourceKey: "tpl.debts.ctl.lost_income" }),
  ...extra,
});
const rule = (extra: Partial<RuleSchemaV2> = {}): RuleSchemaV2 => ({
  schemaVersion: 2,
  boundaryConvention: "lower_inclusive_upper_exclusive",
  assessmentPattern: "conditions_controls_committee",
  factors: [],
  conditions: [cond("a")],
  controls: [],
  groups: [],
  tables: [],
  pendingDecisions: [],
  publicDecisionNote: "قراءة أولية.",
  ...extra,
});
const ageEvaluation = (extra: Record<string, unknown> = {}) => ({
  kind: "date_compare" as const,
  fromFact: "debtStartDate",
  toFact: "reference_date",
  minYears: 1,
  calendar: "undecided" as const,
  ageBasis: "completed_years" as const,
  ...extra,
});
const DATE_DECISIONS = [
  { code: "age-calendar", affects: ["conditions.age.calendar"] },
  { code: "condition-reference-date", affects: ["conditions.age.referenceDate"] },
];
const check = (value: RuleSchemaV2, registry = REGISTRY, fieldSchema: unknown = {}) =>
  validateConditionsV2(value, fieldSchema, registry);

describe("رسالة القرار المعلّق بلغة العمل (دليل اللغة)", () => {
  it.each(CONDITION_PROGRAM_PRODUCTS.map(product => [product] as const))(
    "%s: الجزء المتأثر باسم عنصره لا بمساره الداخلي",
    product => {
      const rule = conditionProgramTemplates[product];
      const pending = validatePolicyDraft(
        {
          ruleSchema: rule,
          fieldSchema: {},
          workflowSchema: conditionProgramTemplateWorkflows[product],
        },
        REGISTRY
      ).filter(item => item.code === "pending_decision");
      expect(pending.length).toBeGreaterThan(0);
      for (const item of pending) {
        expect(item.messageAr, item.messageAr).not.toMatch(
          /conditions\.|controls\.|groups\.|factors\.|\.condition\.|[a-z]{3,}/
        );
        expect(item.path).toMatch(/^ruleSchema\.pendingDecisions\[\d+\]$/);
      }
      const dated = rule.conditions.find(item => item.evaluation.kind === "date_compare");
      if (dated)
        expect(pending.map(item => item.messageAr).join(" ")).toContain(
          `الشرط «${dated.label}» من جهة التقويم`
        );
    }
  );
});

describe("قوالب v2 المنشورة: لا خطأ، والقرارات المعلّقة decision_required برموزها", () => {
  it.each(CONDITION_PROGRAM_PRODUCTS.map(product => [product] as const))(
    "%s: validatePolicyDraft بـ workflowSchema القالب بلا خطأ، ومعه condition-strength، وage-calendar في الديون والعلاج وحدهما لأن فيهما شرطًا زمنيًا",
    product => {
      const findings = validatePolicyDraft(
        {
          ruleSchema: conditionProgramTemplates[product],
          fieldSchema: {},
          workflowSchema: conditionProgramTemplateWorkflows[product],
        },
        REGISTRY
      );
      expect(
        codes(findings, "error"),
        JSON.stringify(findings.filter(item => item.severity === "error"))
      ).toEqual([]);
      expect(findingsBlockPublish(findings)).toBe(false);
      const decisions = new Set(
        findings
          .filter(item => item.severity === "decision_required")
          .map(item => item.decisionCode)
      );
      const dated = { debts: true, renovation: false, health: true, emergency: false }[product];
      expect(
        conditionProgramTemplates[product].conditions.some(
          condition => condition.evaluation.kind === "date_compare"
        )
      ).toBe(dated);
      expect(decisions.has("age-calendar")).toBe(dated);
      // التاريخ المرجعي محسوم (تاريخ تقديم الطلب)، فلا قرار مطلوب به، والشرط الزمني يختاره صريحًا.
      expect(decisions.has("condition-reference-date")).toBe(false);
      for (const condition of conditionProgramTemplates[product].conditions)
        if (condition.evaluation.kind === "date_compare")
          expect(condition.evaluation.referenceBasis, condition.id).toBe(
            "application_reference_date"
          );
      expect(decisions.has("condition-strength")).toBe(true);
      expect(codes(findings, "warning")).toContain("conditions_by_human");
    }
  );

  it("workflowSchema قوالب الشروط يبدأ من V2_TEMPLATE_WORKFLOW_DEFAULTS بلا مدة (other-program-durations)، وبلا بوابة ولا نقاط تصويت", () => {
    for (const product of CONDITION_PROGRAM_PRODUCTS) {
      const workflow = conditionProgramTemplateWorkflows[product] as Record<
        string,
        Record<string, unknown>
      >;
      expect(workflow.evidence).toEqual(V2_TEMPLATE_WORKFLOW_DEFAULTS.evidence);
      expect(workflow.entitlement).toEqual({ months: null, reverificationLeadDays: null });
      expect(workflow.presentationGate).toEqual({ mode: "none" });
      expect(workflow.voting.scoreMapping).toBeUndefined();
    }
  });

  it("نسخة النفقة بالنقاط ونسخة الديون بالشروط تجتازان المدقق نفسه", () => {
    expect(
      codes(
        validatePolicyDraft(
          {
            ruleSchema: policyTemplatesV2.nafaqa,
            fieldSchema: {},
            workflowSchema: policyTemplateWorkflowsV2.nafaqa,
          },
          REGISTRY
        ),
        "error"
      )
    ).toEqual([]);
    expect(
      codes(
        validatePolicyDraft(
          {
            ruleSchema: conditionProgramTemplates.debts,
            fieldSchema: {},
            workflowSchema: conditionProgramTemplateWorkflows.debts,
          },
          REGISTRY
        ),
        "error"
      )
    ).toEqual([]);
  });
});

describe("validatePolicyDraft يفوّض الشروط إلى validateConditionsV2", () => {
  it("نمط الشروط بشروط صالحة لا يعطي conditions_not_enabled، وشرط مشوّه يعطي خطأ مدققه", () => {
    const valid = validatePolicyDraft(
      { ruleSchema: rule(), fieldSchema: {}, workflowSchema: WORKFLOW },
      REGISTRY
    );
    expect(codes(valid, "error")).toEqual([]);
    expect(valid.map(item => item.code)).not.toContain("conditions_not_enabled");
    const broken = validatePolicyDraft(
      {
        ruleSchema: rule({ conditions: [{ id: "c1" } as unknown as ConditionV2] }),
        fieldSchema: {},
        workflowSchema: WORKFLOW,
      },
      REGISTRY
    );
    expect(codes(broken, "error")).toEqual(
      expect.arrayContaining(["condition_identity_missing", "evaluation_kind_invalid"])
    );
    expect(() =>
      validatePolicyDraft(
        {
          ruleSchema: rule({
            conditions: [null, 5, "x"] as unknown as ConditionV2[],
            groups: [null] as unknown as RuleSchemaV2["groups"],
            controls: [7] as unknown as ControlV2[],
          }),
          fieldSchema: null,
          workflowSchema: WORKFLOW,
        },
        REGISTRY
      )
    ).not.toThrow();
  });

  it("الشروط والضوابط في نمط النقاط خطأ (حماية: يعرّف أثرها في نمط الشروط وحده، ولا قاعدة جمع مع حد النقاط)", () => {
    const findings = validatePolicyDraft(
      {
        ruleSchema: { ...policyTemplatesV2.nafaqa, conditions: [cond("a")] },
        fieldSchema: {},
        workflowSchema: policyTemplateWorkflowsV2.nafaqa,
      },
      REGISTRY
    );
    expect(codes(findings, "error")).toContain("conditions_outside_conditions_pattern");
  });
});

describe("control-effects: الملزم وحده يمنع، والضابط بلا أثر", () => {
  it("whenFalse = block من غير mandatory خطأ، ومن mandatory مقبول", () => {
    for (const strength of [
      "non_binding",
      "preferred",
      "if_possible",
      "permissive",
      "unspecified",
    ] as const)
      expect(
        codes(
          check(
            rule({ conditions: [cond("a", { strength, whenFalse: "block" })] }),
            STRENGTH_RESOLVED
          ),
          "error"
        ),
        strength
      ).toEqual(["block_requires_mandatory"]);
    expect(
      codes(
        check(
          rule({ conditions: [cond("a", { strength: "mandatory", whenFalse: "block" })] }),
          STRENGTH_RESOLVED
        ),
        "error"
      )
    ).toEqual([]);
  });

  it("ضابط يحمل نقاطًا أو منعًا أو أثر «لا» خطأ، واتجاه غير معروف خطأ", () => {
    for (const extra of [
      { points: 5 },
      { effects: [{ type: "score", points: 5 }] },
      { whenFalse: "block" },
      { hardBlock: true },
    ])
      expect(
        codes(
          check(rule({ controls: [{ ...ctrl("k"), ...extra } as unknown as ControlV2] })),
          "error"
        ),
        JSON.stringify(extra)
      ).toEqual(["control_has_effect"]);
    expect(
      codes(check(rule({ controls: [ctrl("k", { direction: "up" as never })] })), "error")
    ).toEqual(["direction_invalid"]);
    expect(codes(check(rule({ controls: [ctrl("k")] })), "error")).toEqual([]);
  });
});

describe("condition-strength مفتوح يحرس قوة شروط القوالب ومنعها واتجاه ضوابطها", () => {
  /** قالب الديون بعد أن قرر محرر ما يعلّقه البند: «إثبات الدين» ملزم يمنع، و«الكماليات» ضابط معاكس ملزم، وحُذف إعلان البند. */
  const decided = (): RuleSchemaV2 => {
    const template = structuredClone(conditionProgramTemplates.debts) as unknown as RuleSchemaV2;
    const conditions = template.conditions as ConditionV2[];
    const controls = template.controls as ControlV2[];
    const documented = conditions.findIndex(item => item.id === "debts.condition.documented");
    const luxury = controls.findIndex(item => item.id === "debts.control.luxury");
    conditions[documented] = {
      ...conditions[documented],
      strength: "mandatory",
      whenFalse: "block",
    };
    controls[luxury] = { ...controls[luxury], direction: "opposing", strength: "mandatory" };
    return {
      ...template,
      pendingDecisions: (template.pendingDecisions ?? []).filter(
        item => item.code !== "condition-strength"
      ),
    } as RuleSchemaV2;
  };
  it("مفتوح في السجل: خطأ strength_decision_open لقوة الشرط ومنعه ولاتجاه الضابط وقوته، برمز البند، فلا تُنشر النسخة", () => {
    const value = decided();
    const conditionIndex = (value.conditions as ConditionV2[]).findIndex(
      item => item.id === "debts.condition.documented"
    );
    const controlIndex = (value.controls as ControlV2[]).findIndex(
      item => item.id === "debts.control.luxury"
    );
    const findings = check(value);
    const guarded = findings.filter(item => item.code === "strength_decision_open");
    expect(guarded.map(item => item.path).sort()).toEqual(
      [
        `ruleSchema.conditions[${conditionIndex}].strength`,
        `ruleSchema.conditions[${conditionIndex}].whenFalse`,
        `ruleSchema.controls[${controlIndex}].direction`,
        `ruleSchema.controls[${controlIndex}].strength`,
      ].sort()
    );
    expect(
      guarded.every(item => item.severity === "error" && item.decisionCode === "condition-strength")
    ).toBe(true);
    expect(findingsBlockPublish(findings)).toBe(true);
  });
  it("شرط قدرة الأسرة المشترك ملزمًا: خطأ؛ وشرط الضمان الاجتماعي «غير ملزم»، وبند من خارج القوالب ملزم يمنع: لا خطأ من هذا البند", () => {
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("means", { sourceKey: "tpl.common.cond.means", strength: "mandatory" }),
            ],
          })
        ),
        "error"
      )
    ).toEqual(["strength_decision_open"]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("social", {
                sourceKey: "tpl.common.cond.social_security",
                strength: "non_binding",
                whenFalse: "inform",
              }),
            ],
          })
        ),
        "error"
      )
    ).toEqual([]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("own", {
                sourceKey: "POL:custom-1",
                strength: "mandatory",
                whenFalse: "block",
                evaluation: judgment("own", { guidanceSourceKey: "POL:custom-1" }),
              }),
            ],
          })
        ),
        "error"
      )
    ).toEqual([]);
    expect(
      codes(check(rule({ controls: [ctrl("k", { direction: "supporting" })] })), "error")
    ).toEqual(["strength_decision_open"]);
  });
  it("بعد حسم البند (خارج المفتوح في السجل): القيم الصريحة مقبولة", () => {
    expect(
      check(decided(), STRENGTH_RESOLVED).filter(item => item.code === "strength_decision_open")
    ).toEqual([]);
  });
});

describe("مفتاح الحكم الواحد بهدف واحد", () => {
  it("judgmentKey مكرر بموضوعين، أو بإلزام دليل مختلف، أو بمفتاح إرشاد مختلف: خطأ؛ والتعريف المطابق مقبول", () => {
    const twoSubjects = rule({
      conditions: [
        cond("a", { evaluation: judgment("shared") }),
        cond("b", { subject: "household", evaluation: judgment("shared") }),
      ],
    });
    expect(check(twoSubjects)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          code: "judgment_key_conflict",
          path: "ruleSchema.conditions[1].evaluation.judgmentKey",
        }),
      ])
    );
    expect(
      codes(
        check(
          rule({
            conditions: [cond("a", { evaluation: judgment("shared") })],
            controls: [ctrl("k", { evaluation: judgment("shared", { requiresEvidence: true }) })],
          })
        ),
        "error"
      )
    ).toEqual(["judgment_key_conflict"]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("a", { evaluation: judgment("shared") }),
              cond("b", { evaluation: judgment("shared", { guidanceSourceKey: "tpl.test.9" }) }),
            ],
          })
        ),
        "error"
      )
    ).toEqual(["judgment_key_conflict"]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("a", { evaluation: judgment("shared") }),
              cond("b", { evaluation: judgment("shared") }),
            ],
          })
        ),
        "error"
      )
    ).toEqual([]);
  });

  it("الحكم البشري بلا guidanceSourceKey خطأ، ومرجع لفرد أو بند (scopeRefId) في التعريف مرفوض", () => {
    expect(
      codes(
        check(
          rule({
            conditions: [cond("a", { evaluation: judgment("a", { guidanceSourceKey: " " }) })],
          })
        ),
        "error"
      )
    ).toEqual(["judgment_guidance_missing"]);
    expect(
      codes(
        check(
          rule({
            conditions: [cond("a", { evaluation: judgment("a", { scopeRefId: 4 }) as never })],
          })
        ),
        "error"
      )
    ).toEqual(["scope_ref_not_supported"]);
    expect(
      codes(
        check(rule({ conditions: [{ ...cond("a"), scopeRefId: 4 } as unknown as ConditionV2] })),
        "error"
      )
    ).toEqual(["scope_ref_not_supported"]);
  });
});

describe("التقويم والتاريخ المرجعي قراران صريحان", () => {
  // السجل قبل الحسم (البند مفتوح): تبقى حراسة القرار المفتوح مختبرة لجهة لم تحسمه بعد.
  const BEFORE_RESOLUTION = { openDecisionCodes: new Set([...OPEN, "condition-reference-date"]) };
  const check = (value: RuleSchemaV2, registry = BEFORE_RESOLUTION, fieldSchema: unknown = {}) =>
    validateConditionsV2(value, fieldSchema, registry);
  const age = (extra: Record<string, unknown> = {}, more: Partial<ConditionV2> = {}) =>
    cond("age", { evaluation: ageEvaluation(extra) as ConditionV2["evaluation"], ...more });

  it("undecided معلنان وقائمان في السجل: decision_required بالرمزين، ولا خطأ", () => {
    const findings = check(rule({ conditions: [age()], pendingDecisions: DATE_DECISIONS }));
    expect(codes(findings, "error")).toEqual([]);
    expect(
      findings
        .filter(
          item =>
            item.severity === "decision_required" &&
            item.path.startsWith("ruleSchema.conditions[0]")
        )
        .map(item => item.decisionCode)
    ).toEqual(["age-calendar", "condition-reference-date"]);
  });

  // التاريخ المرجعي غير القائم مفتوحًا في السجل = محسوم، فخطؤه reference_basis_decision_resolved (يدل على الإصلاح) لا decision_code_unregistered.
  it("غير معلنين في pendingDecisions: خطأ decision_code_undeclared لكل رمز؛ وغير قائمين في السجل: decision_code_unregistered للتقويم، وreference_basis_decision_resolved للتاريخ المرجعي", () => {
    expect(
      check(rule({ conditions: [age()] }))
        .filter(item => item.severity === "error")
        .map(item => [item.code, item.decisionCode])
    ).toEqual([
      ["decision_code_undeclared", "age-calendar"],
      ["decision_code_undeclared", "condition-reference-date"],
    ]);
    expect(
      check(rule({ conditions: [age()], pendingDecisions: DATE_DECISIONS }), {
        openDecisionCodes: new Set(),
      })
        .filter(item => item.severity === "error" && item.path.startsWith("ruleSchema.conditions"))
        .map(item => [item.code, item.decisionCode])
    ).toEqual([
      ["decision_code_unregistered", "age-calendar"],
      ["reference_basis_decision_resolved", "condition-reference-date"],
    ]);
    const messages = [
      ...check(rule({ conditions: [age()] })),
      ...check(rule({ conditions: [age()], pendingDecisions: DATE_DECISIONS }), {
        openDecisionCodes: new Set(),
      }),
    ].filter(
      item =>
        item.code === "decision_code_undeclared" ||
        item.code === "decision_code_unregistered" ||
        item.code === "reference_basis_decision_resolved"
    );
    expect(messages.length).toBeGreaterThanOrEqual(4);
    for (const item of messages) {
      expect(item.messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
      expect(item.messageAr).toContain(decisionTitleAr(item.decisionCode as string));
    }
  });

  it("referenceBasis صريح وcondition-reference-date مفتوح في السجل: خطأ؛ وبعد حسمه (خارج المفتوح) مقبول", () => {
    for (const referenceBasis of ["application_reference_date", "evaluation_date"]) {
      const findings = check(
        rule({
          conditions: [age({ referenceBasis, calendar: "undecided" })],
          pendingDecisions: DATE_DECISIONS.slice(0, 1),
        })
      );
      expect(codes(findings, "error"), referenceBasis).toEqual(["reference_basis_decision_open"]);
      const resolved = check(
        rule({
          conditions: [age({ referenceBasis })],
          pendingDecisions: DATE_DECISIONS.slice(0, 1),
        }),
        { openDecisionCodes: new Set(["age-calendar"]) }
      );
      expect(codes(resolved, "error"), referenceBasis).toEqual([]);
    }
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("x", {
                evaluation: {
                  kind: "date_compare",
                  fromFact: "a",
                  toFact: "b",
                  minYears: 1,
                  calendar: "undecided",
                  ageBasis: "completed_years",
                  referenceBasis: "evaluation_date",
                },
              }),
            ],
            pendingDecisions: DATE_DECISIONS.slice(0, 1),
          })
        ),
        "error"
      )
    ).toEqual(["reference_basis_without_reference_date"]);
    expect(
      codes(
        check(
          rule({
            conditions: [age({ referenceBasis: "tomorrow" })],
            pendingDecisions: DATE_DECISIONS,
          })
        ),
        "error"
      )
    ).toContain("reference_basis_invalid");
  });

  it("تقويم صريح وage-calendar مفتوح: خطأ (لا يُختار قرار مفتوح)؛ وبعد حسمه مقبول", () => {
    const explicit = rule({
      conditions: [age({ calendar: "gregorian" })],
      pendingDecisions: DATE_DECISIONS.slice(1),
    });
    expect(codes(check(explicit), "error")).toEqual(["calendar_decision_open"]);
    expect(
      codes(check(explicit, { openDecisionCodes: new Set(["condition-reference-date"]) }), "error")
    ).toEqual([]);
  });

  it("مدة غير معرّفة في شرط يقارن إلى reference_date بلا قرار معلّق على الشرط نفسه خطأ، ومعه مقبول (مثل health-wait-duration)", () => {
    const blank = cond("age", {
      evaluation: ageEvaluation({ minYears: undefined }) as ConditionV2["evaluation"],
    });
    expect(
      codes(check(rule({ conditions: [blank], pendingDecisions: DATE_DECISIONS })), "error")
    ).toEqual(["date_compare_duration_missing"]);
    expect(
      codes(
        check(
          rule({
            conditions: [blank],
            pendingDecisions: [
              ...DATE_DECISIONS,
              { code: "health-wait-duration", affects: ["conditions.age"] },
            ],
          })
        ),
        "error"
      )
    ).toEqual([]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("age", {
                evaluation: ageEvaluation({ minYears: -1 }) as ConditionV2["evaluation"],
              }),
            ],
            pendingDecisions: DATE_DECISIONS,
          })
        ),
        "error"
      )
    ).toEqual(["date_compare_invalid"]);
  });
});

describe("المدد تُحسب إلى تاريخ تقديم الطلب (condition-reference-date محسوم في البذور)", () => {
  const age = (extra: Record<string, unknown> = {}) =>
    cond("age", { evaluation: ageEvaluation(extra) as ConditionV2["evaluation"] });
  const CALENDAR_ONLY = DATE_DECISIONS.slice(0, 1);

  it("البند محسوم في البذور فليس في المفتوح", () => {
    expect(OPEN.has("condition-reference-date")).toBe(false);
  });

  it("«تاريخ تقديم الطلب» صريحًا يُنشر بلا خطأ ولا قرار مطلوب للتاريخ المرجعي", () => {
    const findings = check(
      rule({
        conditions: [age({ referenceBasis: "application_reference_date" })],
        pendingDecisions: CALENDAR_ONLY,
      })
    );
    expect(codes(findings, "error")).toEqual([]);
    expect(
      findings.filter(item => item.severity === "decision_required").map(item => item.decisionCode)
    ).toEqual(["age-calendar"]);
  });

  it("«غير محسوم» (أو غياب الاختيار) بعد الحسم خطأ يدل على الإصلاح بلغة العمل، معلنًا أو غير معلن", () => {
    for (const extra of [{}, { referenceBasis: "undecided" }]) {
      for (const pendingDecisions of [CALENDAR_ONLY, DATE_DECISIONS]) {
        const errors = check(rule({ conditions: [age(extra)], pendingDecisions })).filter(
          item => item.severity === "error" && item.path.endsWith(".referenceBasis")
        );
        expect(errors.map(item => item.code)).toEqual(["reference_basis_decision_resolved"]);
        expect(errors[0].messageAr).toContain("«تاريخ تقديم الطلب»");
        expect(errors[0].messageAr).toContain(decisionTitleAr("condition-reference-date"));
        expect(errors[0].messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
        expect(errors[0].messageAr).not.toMatch(/referenceBasis|application_reference_date/);
      }
    }
  });
});

describe("المجموعات", () => {
  const three = [cond("a"), cond("b"), cond("c")];
  it("مجموعة بلا emptyPolicy خطأ، وبقيمة غير معروفة خطأ", () => {
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [{ id: "g", mode: "any", members: ["a", "b"] } as never],
          })
        ),
        "error"
      )
    ).toEqual(["group_empty_policy_missing"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [{ id: "g", mode: "any", members: ["a", "b"], emptyPolicy: "accept" } as never],
          })
        ),
        "error"
      )
    ).toEqual(["group_empty_policy_missing"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [{ id: "g", mode: "any", members: ["a", "b"], emptyPolicy: "requires_study" }],
          })
        ),
        "error"
      )
    ).toEqual([]);
  });

  it("شرط general داخل مجموعة، وعضو غير معرّف أو ضابط، وعضو مكرر، ونمط غير معروف: أخطاء", () => {
    expect(
      codes(
        check(
          rule({
            conditions: [cond("a", { general: true }), cond("b")],
            groups: [{ id: "g", mode: "any", members: ["a", "b"], emptyPolicy: "requires_study" }],
          })
        ),
        "error"
      )
    ).toEqual(["general_condition_in_group"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            controls: [ctrl("k")],
            groups: [
              { id: "g", mode: "all", members: ["a", "k", "zzz"], emptyPolicy: "requires_study" },
            ],
          })
        ),
        "error"
      )
    ).toEqual(["group_member_unknown", "group_member_unknown"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [{ id: "g", mode: "all", members: ["a", "a"], emptyPolicy: "requires_study" }],
          })
        ),
        "error"
      )
    ).toEqual(["group_member_duplicate"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [
              { id: "g", mode: "most" as never, members: ["a"], emptyPolicy: "requires_study" },
            ],
          })
        ),
        "error"
      )
    ).toEqual(["group_mode_invalid"]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [{ id: "g", mode: "all", members: [], emptyPolicy: "requires_study" }],
          })
        ),
        "error"
      )
    ).toEqual(["group_members_missing"]);
  });

  it("k خارج 1..عدد الأعضاء أو غير صحيح خطأ، وk لغير k_of_n خطأ", () => {
    for (const k of [0, 4, 1.5, undefined])
      expect(
        codes(
          check(
            rule({
              conditions: three,
              groups: [
                {
                  id: "g",
                  mode: "k_of_n",
                  k,
                  members: ["a", "b", "c"],
                  emptyPolicy: "requires_study",
                },
              ],
            })
          ),
          "error"
        ),
        String(k)
      ).toEqual(["group_k_invalid"]);
    for (const k of [1, 3])
      expect(
        codes(
          check(
            rule({
              conditions: three,
              groups: [
                {
                  id: "g",
                  mode: "k_of_n",
                  k,
                  members: ["a", "b", "c"],
                  emptyPolicy: "requires_study",
                },
              ],
            })
          ),
          "error"
        ),
        String(k)
      ).toEqual([]);
    expect(
      codes(
        check(
          rule({
            conditions: three,
            groups: [
              { id: "g", mode: "all", k: 2, members: ["a", "b"], emptyPolicy: "requires_study" },
            ],
          })
        ),
        "error"
      )
    ).toEqual(["group_k_invalid"]);
  });
});

describe("سلامة التعريفات", () => {
  it("هوية وموضوع وقوة وآثار وانطباق وحقيقة جزئية غير صالحة: أخطاء بمسارها", () => {
    expect(codes(check(rule({ conditions: [cond("a", { label: "" })] })), "error")).toEqual([
      "condition_identity_missing",
    ]);
    expect(codes(check(rule({ conditions: [cond("a"), cond("a")] })), "error")).toEqual([
      "condition_id_duplicate",
    ]);
    expect(
      codes(check(rule({ conditions: [cond("a", { subject: "family" as never })] })), "error")
    ).toEqual(["condition_subject_invalid"]);
    expect(
      codes(check(rule({ conditions: [cond("a", { strength: "strong" as never })] })), "error")
    ).toEqual(["strength_invalid"]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("a", { whenFalse: "reject" as never, whenUnknown: "false" as never }),
            ],
          })
        ),
        "error"
      )
    ).toEqual(["when_false_invalid", "when_unknown_invalid"]);
    expect(
      codes(
        check(
          rule({ conditions: [cond("a", { appliesWhen: { op: "equals", factKey: "" } as never })] })
        ),
        "error"
      )
    ).toEqual(["predicate_invalid"]);
    expect(
      codes(
        check(
          rule({
            conditions: [
              cond("a", { appliesWhen: { op: "all", predicates: [{ op: "xor" }] } as never }),
            ],
          })
        ),
        "error"
      )
    ).toEqual(["predicate_invalid"]);
    expect(
      codes(check(rule({ conditions: [cond("a", { itemTypes: ["renovation", ""] })] })), "error")
    ).toEqual(["item_types_invalid"]);
    expect(
      codes(
        check(rule({ conditions: [cond("a", { partial: { factKey: "x", meaning: "" } })] })),
        "error"
      )
    ).toEqual(["partial_invalid"]);
    expect(
      codes(
        check(
          rule({ conditions: [cond("a", { evaluation: { kind: "fact_boolean", factKey: "" } })] })
        ),
        "error"
      )
    ).toEqual(["fact_key_missing"]);
  });

  it("التوجيهات («المداولة»): الهوية والقوة ونوع المهمة", () => {
    const guidance = {
      id: "n",
      label: "يُفضَّل طلب خصم من الدائن",
      sourceKey: "tpl.debts.delib",
      strength: "preferred",
      taskType: "negotiation",
    };
    expect(codes(check(rule({ guidance: [guidance as never] })), "error")).toEqual([]);
    expect(
      codes(check(rule({ guidance: [{ ...guidance, taskType: "pay" } as never] })), "error")
    ).toEqual(["guidance_task_type_invalid"]);
    expect(
      codes(
        check(
          rule({
            guidance: [{ ...guidance, strength: "x" } as never, { ...guidance, id: "" } as never],
          })
        ),
        "error"
      )
    ).toEqual(["strength_invalid", "guidance_identity_missing"]);
    expect(
      codes(check(rule({ guidance: [guidance as never, guidance as never] })), "error")
    ).toEqual(["guidance_id_duplicate"]);
  });

  it("حقيقة يقرؤها شرط غير معلنة في نموذج الحقول: تحذير", () => {
    const fields = { fields: [{ id: "debtStartDate" }] };
    const findings = check(
      rule({
        conditions: [
          cond("a", {
            evaluation: { kind: "fact_boolean", factKey: "socialSecurityBeneficiary" },
            appliesWhen: { op: "equals", factKey: "debtStartDate", value: "x" },
          }),
        ],
      }),
      REGISTRY,
      fields
    );
    expect(
      findings.filter(item => item.severity === "warning").map(item => [item.code, item.path])
    ).toEqual([["condition_fact_undeclared", "ruleSchema.conditions[0].evaluation.factKey"]]);
    // دليل اللغة: الرسالة تسمي الشرط بنصه، والمفتاح الإنجليزي في path وحده.
    const message = findings.find(item => item.code === "condition_fact_undeclared")!.messageAr;
    expect(message).toContain("الشرط «الشرط a»");
    expect(message).not.toContain("socialSecurityBeneficiary");
  });
});

describe("جدول الربط في النسخة (category-names): ما يقرؤه المحرك، ولا رمز يُخترع", () => {
  const withMappings = (rows: unknown[]) =>
    ({ ...policyTemplatesV2.nafaqa, dictionaryMappings: rows }) as RuleSchemaV2;
  it("صف لحقل ليس عامل اختيار، أو بهدف ليس شريحة في العامل، أو مكرر: خطأ", () => {
    expect(
      codes(
        check(
          withMappings([
            { fieldKey: "monthlyIncome", sourceOptionId: "x", targetBandId: "income-1" },
          ])
        ),
        "error"
      )
    ).toEqual(["dictionary_mapping_field_unknown"]);
    expect(
      codes(
        check(
          withMappings([
            {
              fieldKey: "housingOwnership",
              sourceOptionId: "owned_installment",
              targetBandId: "palace",
            },
          ])
        ),
        "error"
      )
    ).toEqual(["dictionary_mapping_target_unknown"]);
    expect(
      codes(
        check(
          withMappings([
            { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
            { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "owned" },
          ])
        ),
        "error"
      )
    ).toEqual(["dictionary_mapping_duplicate"]);
    expect(
      codes(
        check(
          withMappings([{ fieldKey: "housingOwnership", sourceOptionId: "", targetBandId: "rent" }])
        ),
        "error"
      )
    ).toEqual(["dictionary_mapping_invalid"]);
    expect(
      codes(
        check(
          withMappings([
            { fieldKey: "housingOwnership", sourceOptionId: "rent", targetBandId: "rent" },
          ])
        ),
        "error"
      )
    ).toEqual([]);
  });

  it("صف غير مربوط في حقل بلا بند لمفهومه (الصحة) بلا رمز: خطأ؛ وفي السكن يأخذ housing-mapping القائم؛ ورمز صريح غير مفتوح: خطأ", () => {
    expect(
      codes(
        check(
          withMappings([{ fieldKey: "healthStatus", sourceOptionId: "mental", targetBandId: null }])
        ),
        "error"
      )
    ).toEqual(["dictionary_mapping_code_missing"]);
    expect(
      codes(
        check(
          withMappings([
            {
              fieldKey: "housingOwnership",
              sourceOptionId: "owned_installment",
              targetBandId: null,
            },
          ])
        ),
        "error"
      )
    ).toEqual([]);
    expect(
      check(
        withMappings([
          {
            fieldKey: "healthStatus",
            sourceOptionId: "mental",
            targetBandId: null,
            decisionCode: "category-names-health",
          },
        ])
      )
        .filter(item => item.severity === "error")
        .map(item => [item.code, item.decisionCode])
    ).toEqual([["decision_code_unregistered", "category-names-health"]]);
    expect(
      codes(
        check(
          withMappings([
            {
              fieldKey: "healthStatus",
              sourceOptionId: "mental",
              targetBandId: null,
              decisionCode: "housing-mapping",
            },
          ])
        ),
        "error"
      )
    ).toEqual([]);
    // «أخرى (حدد)» تُحال بنصها دائمًا، فصف الربط لها لا يقرؤه المحرك: تحذير.
    expect(
      codes(
        check(
          withMappings([
            { fieldKey: "housingOwnership", sourceOptionId: "other", targetBandId: "rent" },
          ])
        ),
        "warning"
      )
    ).toEqual(["dictionary_mapping_other_ignored"]);
  });
});
