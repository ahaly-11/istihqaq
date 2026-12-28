import { describe, expect, it } from "vitest";
import { findingsBlockPublish, type PolicyFinding } from "@shared/workflow/versioning";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { DECISION_REGISTER_SEEDS } from "./decisionRegister";
import {
  policyTemplates,
  policyTemplatesV2,
  type LookupTableV2,
  type RuleSchemaV2,
} from "../rulesEngine";
import { rebuildTableCells } from "@shared/rules/tableEdit";
import { decisionTitleAr, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { validatePolicyDraft } from "./policyValidation";
import { resealTable, tableContentHash } from "../rules/v2/tables";

const REGISTRY = {
  openDecisionCodes: new Set(
    DECISION_REGISTER_SEEDS.filter(seed => seed.status !== "resolved").map(seed => seed.code)
  ),
};
const NAFAQA_WORKFLOW = {
  presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
  voting: { ...DEFAULT_VOTE_POLICY, scoreMapping: { ...VOTE_SCORE_MAPPING } },
};
const RENT_WORKFLOW = {
  presentationGate: { mode: "none" },
  voting: { ...DEFAULT_VOTE_POLICY, scoreMapping: { ...VOTE_SCORE_MAPPING } },
};
const clone = <T>(value: T): T => structuredClone(value);
const draft = (ruleSchema: unknown, workflowSchema: unknown = NAFAQA_WORKFLOW) =>
  validatePolicyDraft({ ruleSchema, fieldSchema: {}, workflowSchema }, REGISTRY);
const codes = (findings: PolicyFinding[], severity: PolicyFinding["severity"]) =>
  findings.filter(item => item.severity === severity).map(item => item.code);
const withFactor = (mutate: (rule: RuleSchemaV2) => void) => {
  const rule = clone(policyTemplatesV2.nafaqa);
  mutate(rule);
  return rule;
};

describe("المدقق الثلاثي: قالبا v2 من scoringPrograms.ts", () => {
  it("قالب النفقة v2 بلا خطأ، ومعه decision_required لكل قرار معلّق مسجّل (band-boundaries الثلاثة؛ وnafaqa-minimum-amount وnafaqa-multiplier حُسما)، فلا يمنع النشر", () => {
    const findings = draft(policyTemplatesV2.nafaqa);
    expect(codes(findings, "error")).toEqual([]);
    expect(
      findings.filter(item => item.severity === "decision_required").map(item => item.decisionCode)
    ).toEqual(["band-income-ceiling", "band-zero-dependents", "band-minimum-age"]);
    expect(findingsBlockPublish(findings)).toBe(false);
    expect(codes(draft(policyTemplatesV2.rent, RENT_WORKFLOW), "error")).toEqual([]);
  });

  it("رمز معلن غير قائم في السجل، أو decision_required في شريحة بلا إعلان: خطأ يمنع النشر", () => {
    const unregistered = validatePolicyDraft(
      { ruleSchema: policyTemplatesV2.nafaqa, fieldSchema: {}, workflowSchema: NAFAQA_WORKFLOW },
      { openDecisionCodes: new Set(["nafaqa-minimum-amount"]) }
    );
    expect(
      unregistered
        .filter(item => item.code === "decision_code_unregistered")
        .map(item => item.decisionCode)
    ).toEqual(
      expect.arrayContaining(["band-minimum-age", "band-zero-dependents", "band-income-ceiling"])
    );
    expect(findingsBlockPublish(unregistered)).toBe(true);
    for (const item of unregistered.filter(
      finding => finding.code === "decision_code_unregistered"
    )) {
      expect(item.messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
      expect(item.messageAr).toContain(decisionTitleAr(item.decisionCode as string));
    }
    const undeclared = draft(
      withFactor(rule => {
        rule.pendingDecisions = rule.pendingDecisions.filter(
          item => item.code !== "band-minimum-age"
        );
      })
    );
    expect(undeclared).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          code: "decision_code_undeclared",
          decisionCode: "band-minimum-age",
        }),
      ])
    );
    for (const item of undeclared.filter(finding => finding.code === "decision_code_undeclared")) {
      expect(item.messageAr).not.toMatch(DECISION_CODE_IN_TEXT);
      expect(item.messageAr).toContain(decisionTitleAr(item.decisionCode as string));
    }
  });
});

describe("المدقق الثلاثي: أخطاء v2", () => {
  it("تداخل الشرائح خطأ، والفجوة تحذير، وبداية المجال غير المغطاة خطأ (band-boundaries)", () => {
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[0].bands[1].min = 1300;
          })
        ),
        "error"
      )
    ).toContain("bands_overlap");
    const gap = draft(
      withFactor(rule => {
        rule.factors[0].bands[1].min = 1600;
      })
    );
    expect(codes(gap, "warning")).toContain("bands_gap");
    expect(codes(gap, "error")).not.toContain("bands_overlap");
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[2].bands.shift();
          })
        ),
        "error"
      )
    ).toContain("domain_start_uncovered");
    expect(
      codes(
        draft(
          withFactor(rule => {
            const last = rule.factors[0].bands[rule.factors[0].bands.length - 1];
            expect(last).toMatchObject({ id: "income-6", min: 9601 });
            last.max = 20000;
          })
        ),
        "error"
      )
    ).toContain("domain_end_uncovered");
  });

  it("وزن على عامل النقاط خطأ؛ النقاط تؤخذ من الجدول مرة واحدة", () => {
    expect(
      codes(
        draft(
          withFactor(rule => {
            (rule.factors[0] as unknown as Record<string, unknown>).weight = 2;
          })
        ),
        "error"
      )
    ).toContain("weight_not_supported");
  });

  it("المانع من شريحة (control-effects)، والحقل المالي بلا دقة، وعامل لجنة غير التصويت، وmatchPolicy غير unique: أخطاء", () => {
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[0].bands[0].effects.push({ type: "hard_block", message: "منع." });
          })
        ),
        "error"
      )
    ).toContain("hard_block_requires_mandatory_condition");
    expect(
      codes(
        draft(
          withFactor(rule => {
            delete rule.factors[0].valueSchema!.precision;
          })
        ),
        "error"
      )
    ).toContain("money_precision_missing");
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[1].stage = "committee";
          })
        ),
        "error"
      )
    ).toContain("committee_factor_not_vote");
    expect(
      codes(
        draft(
          withFactor(rule => {
            (rule.factors[0] as unknown as Record<string, unknown>).matchPolicy = "collect";
          })
        ),
        "error"
      )
    ).toContain("match_policy_not_unique");
  });

  it("الدقة المالية من المفهوم لا من وحدة السؤال: الدخل بلا valueSchema، أو مفهوم مالي في القاموس بلا دقة، خطأ يمنع النشر", () => {
    const bare = draft(
      withFactor(rule => {
        delete rule.factors[0].valueSchema;
      })
    );
    expect(codes(bare, "error")).toContain("money_precision_missing");
    expect(findingsBlockPublish(bare)).toBe(true);
    // وحدة غير SAR على سؤال الدخل لا تُخفي أنه مالي.
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[0].valueSchema = { min: 0, unit: "count" } as never;
          })
        ),
        "error"
      )
    ).toContain("money_precision_missing");
    // مفهوم مالي من القاموس (valueSchema.currency) بلا دقة على السؤال المربوط به.
    const renamed = withFactor(rule => {
      rule.factors[0].fieldId = "rentAmount";
      delete rule.factors[0].valueSchema;
    });
    expect(
      codes(
        validatePolicyDraft(
          { ruleSchema: renamed, fieldSchema: {}, workflowSchema: NAFAQA_WORKFLOW },
          REGISTRY
        ),
        "error"
      )
    ).not.toContain("money_precision_missing");
    expect(
      codes(
        validatePolicyDraft(
          { ruleSchema: renamed, fieldSchema: {}, workflowSchema: NAFAQA_WORKFLOW },
          { ...REGISTRY, moneyFieldKeys: new Set(["rentAmount"]) }
        ),
        "error"
      )
    ).toContain("money_precision_missing");
    // الدقة المعلنة تكفي: القالب كما هو بلا خطأ.
    expect(codes(draft(policyTemplatesV2.nafaqa), "error")).not.toContain(
      "money_precision_missing"
    );
  });

  it("عامل التصويت بنقاط غير 25/12/0، أو بلا scoreMapping في السياسة، وبوابة acceptance-threshold لا تطابق الحد: أخطاء", () => {
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.factors[5].bands[0].effects = [{ type: "score", points: 30 }];
          })
        ),
        "error"
      )
    ).toEqual(
      expect.arrayContaining(["vote_factor_mapping_invalid", "presentation_gate_vote_mismatch"])
    );
    expect(
      codes(
        draft(policyTemplatesV2.nafaqa, { ...NAFAQA_WORKFLOW, voting: DEFAULT_VOTE_POLICY }),
        "error"
      )
    ).toContain("vote_score_mapping_missing");
    expect(
      codes(
        draft(policyTemplatesV2.nafaqa, {
          ...NAFAQA_WORKFLOW,
          presentationGate: { mode: "score_reachable", maxVoteScore: 15, finalThreshold: 50 },
        }),
        "error"
      )
    ).toContain("presentation_gate_threshold_mismatch");
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.scoring!.threshold = 1000;
          })
        ),
        "error"
      )
    ).toContain("threshold_unreachable");
  });

  it("مقام ثابت معلن (scoring.scaleMax) يخالفه مجموع أقصى نقاط العوامل خطأ score_scale_mismatch يمنع النشر، والقالبان يعلنان 100", () => {
    expect(policyTemplatesV2.nafaqa.scoring?.scaleMax).toBe(100);
    expect(policyTemplatesV2.rent.scoring?.scaleMax).toBe(100);
    expect(codes(draft(policyTemplatesV2.nafaqa), "error")).not.toContain("score_scale_mismatch");
    /** يغيّر أعلى نقاط عامل الدخل (24 في القالب) فيتغير أقصى المجموع. */
    const incomeTop = (points: number) =>
      withFactor(rule => {
        for (const band of rule.factors[0].bands)
          band.effects = (band.effects ?? []).map(effect =>
            effect.type === "score" && effect.points === 24 ? { ...effect, points } : effect
          );
      });
    const at96 = draft(incomeTop(20));
    expect(codes(at96, "error")).toContain("score_scale_mismatch");
    expect(findingsBlockPublish(at96)).toBe(true);
    expect(codes(draft(incomeTop(35)), "error")).toContain("score_scale_mismatch");
    // نمط نقاط بلا مقام معلن لا يُفرض عليه 100، ومقام غير صالح خطأ.
    const undeclared = incomeTop(20);
    delete (undeclared.scoring as { scaleMax?: number }).scaleMax;
    expect(codes(draft(undeclared), "error")).not.toContain("score_scale_mismatch");
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.scoring!.scaleMax = 0;
          })
        ),
        "error"
      )
    ).toContain("score_scale_invalid");
  });

  it("سياسة تصويت غير مكتملة وإعدادات سير عمل غير صالحة: أخطاء في v1 وv2", () => {
    expect(
      codes(
        draft(policyTemplatesV2.nafaqa, {
          ...NAFAQA_WORKFLOW,
          voting: { ...NAFAQA_WORKFLOW.voting, quorumCountsRecused: true },
        }),
        "error"
      )
    ).toContain("vote_policy_incomplete");
    expect(
      codes(
        draft(policyTemplates.nafaqa, {
          completion: { windowDays: 5, reminderDaysBeforeDue: [7, 1] },
        }),
        "error"
      )
    ).toContain("workflow_config_invalid");
  });

  it("شرط مشوّه في نمط النقاط يرفضه validateConditionsV2 (conditions_outside_conditions_pattern وcondition_identity_missing) فلا يُنشر، وأنماط الجداول المالية لا تُنشر، والجداول تحذير", () => {
    // الشرط يُدقَّق بـ validateConditionsV2 (لا رفض conditions_not_enabled)، والمشوّه منه يمنع النشر.
    const malformed = draft(
      withFactor(rule => {
        rule.conditions = [{ id: "c1" }] as unknown as RuleSchemaV2["conditions"];
      })
    );
    expect(codes(malformed, "error")).not.toContain("conditions_not_enabled");
    expect(codes(malformed, "error")).toEqual(
      expect.arrayContaining([
        "conditions_outside_conditions_pattern",
        "condition_identity_missing",
      ])
    );
    expect(findingsBlockPublish(malformed)).toBe(true);
    expect(
      codes(
        draft(
          withFactor(rule => {
            rule.assessmentPattern = "items_partial";
          })
        ),
        "error"
      )
    ).toContain("assessment_pattern_not_enabled");
    // تُفحص الجداول نفسها (لا رفض tables_not_computed)، فجدول مشوّه خطأ يمنع النشر.
    const malformedTable = draft(
      withFactor(rule => {
        rule.tables = [{ id: "nafaqa_amount" }] as never;
      })
    );
    expect(codes(malformedTable, "warning")).not.toContain("tables_not_computed");
    expect(codes(malformedTable, "error")).toEqual(
      expect.arrayContaining(["table_hash_mismatch", "table_axis_invalid"])
    );
    expect(codes(draft({ ...policyTemplatesV2.nafaqa, schemaVersion: 3 }), "error")).toEqual([
      "schema_version_unknown",
    ]);
  });

  it("نمط الشروط والضوابط بلا عوامل ولا حد نقاط لا يُرفض، وحد النقاط فيه خطأ", () => {
    const committee = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "conditions_controls_committee",
      factors: [],
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [],
      publicDecisionNote: "قراءة أولية.",
    };
    const findings = draft(committee, { voting: DEFAULT_VOTE_POLICY });
    expect(codes(findings, "error")).toEqual([]);
    expect(codes(findings, "warning")).toEqual(["conditions_by_human"]);
    expect(
      codes(
        draft({ ...committee, scoring: { threshold: 65 } }, { voting: DEFAULT_VOTE_POLICY }),
        "error"
      )
    ).toContain("scoring_outside_score_pattern");
  });
});

describe("المدقق الثلاثي: v1 كما هو للمسودات القديمة", () => {
  it("قالب v1 بلا خطأ، وتحذيرا «قالب v1 قديم» و«شرائح المعالين الخاطئة»", () => {
    const findings = draft(policyTemplates.nafaqa, null);
    expect(codes(findings, "error")).toEqual([]);
    expect(codes(findings, "warning")).toEqual(expect.arrayContaining(["legacy_schema_v1"]));
  });

  it("خطأ validatePolicyRule يصير error بالرسالة نفسها، والمدخل المشوّه error لا استثناء", () => {
    const broken = { ...clone(policyTemplates.nafaqa), threshold: 1000 };
    expect(draft(broken, null)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          code: "v1_rule_invalid",
          messageAr: expect.stringContaining("أعلى من أعلى نتيجة ممكنة"),
        }),
      ])
    );
    expect(codes(draft("نص", null), "error")).toEqual(["rule_schema_invalid"]);
    expect(
      codes(draft({ threshold: 1, factors: [{ id: "x", bands: [{}] }] }, null), "error")
    ).toEqual(["v1_rule_invalid"]);
  });

  it("بوابة acceptance-threshold على نسخة v1 تطابق حد القاعدة وأعلى شريحة لعامل التصويت committeeVote، وإلا خطأ يمنع النشر", () => {
    expect(codes(draft(policyTemplates.nafaqa), "error")).toEqual([]);
    const gate = (presentationGate: unknown) => ({ ...NAFAQA_WORKFLOW, presentationGate });
    const mismatch = draft(
      policyTemplates.nafaqa,
      gate({ mode: "score_reachable", maxVoteScore: 5, finalThreshold: 90 })
    );
    expect(codes(mismatch, "error")).toEqual([
      "presentation_gate_threshold_mismatch",
      "presentation_gate_vote_mismatch",
    ]);
    expect(findingsBlockPublish(mismatch)).toBe(true);
    const noVote = { ...clone(policyTemplates.nafaqa), threshold: 50 };
    noVote.factors = noVote.factors.filter(factor => factor.id !== "committeeVote");
    expect(
      codes(
        draft(noVote, gate({ mode: "score_reachable", maxVoteScore: 0, finalThreshold: 50 })),
        "error"
      )
    ).toEqual(["presentation_gate_without_scoring"]);
    const renamedVote = clone(policyTemplates.nafaqa);
    renamedVote.factors = renamedVote.factors.map(factor =>
      factor.id === "committeeVote" ? { ...factor, id: "vote" } : factor
    );
    expect(codes(draft(renamedVote), "error")).toEqual(["presentation_gate_without_scoring"]);
    expect(
      codes(
        draft(
          policyTemplates.emergency,
          gate({ mode: "score_reachable", maxVoteScore: 15, finalThreshold: 0 })
        ),
        "error"
      )
    ).toContain("presentation_gate_without_scoring");
    expect(codes(draft(policyTemplates.nafaqa, gate({ mode: "none" })), "error")).toEqual([]);
  });

  it("حقل عامل غير معلن في نموذج الحقول تحذير", () => {
    const findings = validatePolicyDraft(
      {
        ruleSchema: policyTemplatesV2.rent,
        fieldSchema: { fields: [{ id: "monthlyIncome" }] },
        workflowSchema: RENT_WORKFLOW,
      },
      REGISTRY
    );
    expect(
      findings.filter(item => item.code === "factor_field_undeclared").map(item => item.path)
    ).toEqual(["ruleSchema.factors[1].fieldId", "ruleSchema.factors[2].fieldId"]);
  });
});

describe("مدقق الجداول", () => {
  type Mutable = RuleSchemaV2 & {
    tables: Array<
      Record<string, unknown> & {
        cells: Array<Array<unknown>>;
        axes: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
      }
    >;
  };
  const withTable = (product: "nafaqa" | "rent", mutate: (rule: Mutable) => void) => {
    const rule = clone(policyTemplatesV2[product]) as Mutable;
    mutate(rule);
    return rule;
  };
  const rentDraft = (rule: unknown) => draft(rule, RENT_WORKFLOW);
  const ofCode = (findings: PolicyFinding[], code: string) =>
    findings.filter(item => item.code === code);

  it("القالبان بلا خطأ جدول، ونسخة بـ tables: [] بلا أي رمز من رموز الجداول", () => {
    const tableCodes = [
      "table_hash_mismatch",
      "table_formula_mismatch",
      "table_axis_overlap",
      "table_classification_shape",
      "amount_policy_invalid",
      "table_axis_invalid",
      "need_drop_warning",
      "tables_not_computed",
    ];
    expect(codes(draft(policyTemplatesV2.nafaqa), "error")).toEqual([]);
    expect(codes(rentDraft(policyTemplatesV2.rent), "error")).toEqual([]);
    const bare = { ...clone(policyTemplatesV2.nafaqa), tables: [] };
    delete (bare as Partial<RuleSchemaV2>).amountPolicy;
    expect(draft(bare).filter(item => tableCodes.includes(item.code))).toEqual([]);
  });

  it("need_drop_warning عند 3→4 و7→8 في جدول يهبط احتياجه، بنص يُظهر الأثر، تحذيرًا لا يمنع النشر؛ والقالبان بلا هبوط", () => {
    /**
     * احتياج القالب لا يهبط بزيادة معال، فيُبنى هنا جدول وفر يهبط احتياجه مرتين، بخلايا وبصمة مطابقتين لصيغته:
     * 3 معالين 3 × 1,800 + 1,000 = 6,400 ثم 4 معالين 4 × 1,400 + 500 = 6,100؛ و7 معالين 7 × 1,400 + 500 = 10,300 ثم 8 معالين 8 × 1,000 + 1,900 = 9,900.
     */
    const dropping = withTable("rent", rule => {
      const saving = rule.tables[0] as unknown as LookupTableV2;
      const need = [
        { fromCount: 2, toCount: 3, ratePerPerson: 1800, houseAmount: 1000 },
        { fromCount: 4, toCount: 7, ratePerPerson: 1400, houseAmount: 500 },
        { fromCount: 8, toCount: 10, ratePerPerson: 1000, houseAmount: 1900 },
      ];
      const table = {
        ...saving,
        formula: { ...saving.formula!, params: { ...saving.formula!.params, need } },
      };
      rule.tables[0] = resealTable({
        ...table,
        cells: rebuildTableCells(table)!,
      }) as unknown as Mutable["tables"][number];
    });
    const findings = rentDraft(dropping);
    expect(codes(findings, "error")).toEqual([]);
    const drops = ofCode(findings, "need_drop_warning");
    expect(drops.map(item => item.severity)).toEqual(["warning", "warning"]);
    expect(drops.map(item => item.path)).toEqual([
      "ruleSchema.tables[0].formula",
      "ruleSchema.tables[0].formula",
    ]);
    expect(drops[0].messageAr).toContain("من 6,400 عند 3 معالين إلى 6,100 عند 4");
    expect(drops[0].messageAr).toContain("تخفض الاحتياج 300 ريال");
    expect(drops[1].messageAr).toContain("من 10,300 عند 7 معالين إلى 9,900 عند 8");
    expect(drops[1].messageAr).toContain("تخفض الاحتياج 400 ريال");
    expect(
      drops.every(
        item => /زيادة معال تخفض الاحتياج/.test(item.messageAr) && !/W:/.test(item.messageAr)
      )
    ).toBe(true);
    expect(findingsBlockPublish(findings)).toBe(false);
    expect(ofCode(rentDraft(policyTemplatesV2.rent), "need_drop_warning")).toEqual([]);
    expect(ofCode(draft(policyTemplatesV2.nafaqa), "need_drop_warning")).toEqual([]);
  });

  it("table_hash_mismatch: بصمة لا تطابق المحتوى (خلية معدّلة أو بصمة مزورة)", () => {
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            rule.tables[0].contentHash = "0".repeat(64);
          })
        ),
        "error"
      )
    ).toEqual(["table_hash_mismatch"]);
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            rule.tables[0].titleAr = "عنوان آخر";
          })
        ),
        "error"
      )
    ).toEqual(["table_hash_mismatch"]);
  });

  it("table_formula_mismatch خلية خلية، وtable_classification_shape لخلية تصنيف خارج القيم الثلاث", () => {
    const formula = draft(
      withTable("nafaqa", rule => {
        rule.tables[0].cells[0][0] = 700;
        rule.tables[0].cells[9][6] = 1700;
      })
    );
    expect(ofCode(formula, "table_formula_mismatch").map(item => item.path)).toEqual([
      "ruleSchema.tables[0].cells[0][0]",
      "ruleSchema.tables[0].cells[9][6]",
    ]);
    // 6 معالين في r5: الوفر 9,600 − 8,800 = 800، فالصفر فيها خطأ.
    expect(
      ofCode(
        rentDraft(
          withTable("rent", rule => {
            rule.tables[0].cells[4][4] = 0;
          })
        ),
        "table_formula_mismatch"
      ).map(item => item.path)
    ).toEqual(["ruleSchema.tables[0].cells[4][4]"]);
    const shape = rentDraft(
      withTable("rent", rule => {
        rule.tables[1].cells[0][0] = "quarter";
      })
    );
    expect(ofCode(shape, "table_classification_shape").map(item => item.path)).toEqual([
      "ruleSchema.tables[1].cells[0][0]",
    ]);
  });

  it("table_axis_overlap لشريحتين متعارضتين، وtable_axis_invalid لمحور بلا شرائح أو كسور لا تلاصق أو رمز آخر أو خلايا لا تطابق المحاور", () => {
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            rule.tables[0].axes[1].bands[1].min = 1200;
          })
        ),
        "error"
      )
    ).toContain("table_axis_overlap");
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            rule.tables[0].axes[1].bands = [];
          })
        ),
        "error"
      )
    ).toContain("table_axis_invalid");
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            (rule.tables[0].axes[1].fraction as Record<string, unknown>).min = 9600.02;
          })
        ),
        "error"
      )
    ).toContain("table_axis_invalid");
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            (rule.tables[0].axes[1].fraction as Record<string, unknown>).decisionCode =
              "band-other";
          })
        ),
        "error"
      )
    ).toContain("table_axis_invalid");
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            rule.tables[0].cells.pop();
          })
        ),
        "error"
      )
    ).toContain("table_axis_invalid");
  });

  it("amount_policy_invalid: العتبة سالبة أو غير رقم، أو مفهوم مضروب غير معروف؛ والعتبة null مقبولة (الافتراض الأشد)", () => {
    const withPolicy = (amountPolicy: unknown) =>
      draft(
        withTable("nafaqa", rule => {
          rule.amountPolicy = amountPolicy as never;
        })
      );
    expect(
      codes(withPolicy({ higherTierAbove: -1, multiplierConcept: "dependents" }), "error")
    ).toEqual(["amount_policy_invalid"]);
    expect(
      codes(withPolicy({ higherTierAbove: "1200", multiplierConcept: "dependents" }), "error")
    ).toEqual(["amount_policy_invalid"]);
    expect(
      codes(withPolicy({ higherTierAbove: 1200, multiplierConcept: "sons" }), "error")
    ).toEqual(["amount_policy_invalid"]);
    expect(
      codes(withPolicy({ higherTierAbove: null, multiplierConcept: "children" }), "error")
    ).toEqual([]);
  });

  it("factor_help_invalid: نص مساعد غير نصي أو أطول من 500 حرف أو بحرف لاتيني خطأ، والنص العربي مقبول", () => {
    const withHelp = (helpAr: unknown) =>
      draft(
        withTable("nafaqa", rule => {
          (rule.factors[0] as unknown as Record<string, unknown>).helpAr = helpAr;
        })
      );
    expect(codes(withHelp("الدخل يشمل government support"), "error")).toEqual([
      "factor_help_invalid",
    ]);
    expect(codes(withHelp(5), "error")).toEqual(["factor_help_invalid"]);
    expect(codes(withHelp("ن".repeat(501)), "error")).toEqual(["factor_help_invalid"]);
    expect(codes(withHelp("نص مساعد عربي بالأرقام 9,600."), "error")).toEqual([]);
  });

  it("لا تُتجاوز مطابقة الصيغة ولو أُعيدت البصمة: صيغة محذوفة أو مجهولة أو معاملات ناقصة، أو نوع لا يطابق المعرّف", () => {
    type Table = Mutable["tables"][number] & {
      formula?: { expr: string; params: Record<string, unknown> };
    };
    const resealed = (product: "nafaqa" | "rent", index: number, mutate: (table: Table) => void) =>
      withTable(product, rule => {
        const table = rule.tables[index] as Table;
        mutate(table);
        table.contentHash = tableContentHash(table as never);
      });
    const nafaqaErrors = (mutate: (table: Table) => void) =>
      codes(draft(resealed("nafaqa", 0, mutate)), "error");
    const rentErrors = (index: number, mutate: (table: Table) => void) =>
      codes(rentDraft(resealed("rent", index, mutate)), "error");
    // صيغة محذوفة مع خلية 99,999: لا تُنشر بلا رمز.
    expect(
      nafaqaErrors(table => {
        delete table.formula;
        table.cells[0][0] = 99999;
      })
    ).toContain("table_formula_mismatch");
    expect(
      nafaqaErrors(table => {
        delete table.formula;
      })
    ).toContain("table_formula_mismatch");
    expect(
      nafaqaErrors(table => {
        (table.formula as { expr: string }).expr = "count_plus_one";
        table.cells[0][0] = 99999;
      })
    ).toContain("table_formula_mismatch");
    // صيغة الوفر على جدول المبلغ: expr لا يطابق النوع.
    expect(
      nafaqaErrors(table => {
        table.formula!.expr = "max0_band_ceiling_minus_need";
      })
    ).toContain("table_formula_mismatch");
    // مبلغ الفرد أقصر من شرائح الدخل: آخر عمود لا يُتخطى.
    expect(
      nafaqaErrors(table => {
        (table.formula!.params.perPerson as number[]).pop();
        table.cells[0][6] = 99999;
      })
    ).toContain("table_formula_mismatch");
    expect(
      nafaqaErrors(table => {
        (table.formula!.params.perPerson as unknown[])[0] = "800";
      })
    ).toContain("table_formula_mismatch");
    // الوفر: سقوف أقصر، أو احتياج لا يغطي عددًا في المحور، أو صيغة محذوفة.
    expect(
      rentErrors(0, table => {
        (table.formula!.params.ceilings as number[]).pop();
      })
    ).toContain("table_formula_mismatch");
    expect(
      rentErrors(0, table => {
        (table.formula!.params.need as Array<Record<string, number>>)[0].fromCount = 3;
        table.cells[0][0] = 99999;
      })
    ).toContain("table_formula_mismatch");
    expect(
      rentErrors(0, table => {
        delete table.formula;
      })
    ).toContain("table_formula_mismatch");
    // نوع لا يطابق المعرّف: جدول المبلغ بنوع الوفر يُسقط المبلغ صامتًا.
    expect(
      nafaqaErrors(table => {
        table.kind = "saving";
      })
    ).toContain("table_axis_invalid");
    expect(
      rentErrors(1, table => {
        table.kind = "amount";
      })
    ).toContain("table_axis_invalid");
    // التصنيف بلا صيغة كما في القالب، والقالبان بلا خطأ.
    expect(rentErrors(1, () => undefined)).toEqual([]);
    expect(nafaqaErrors(() => undefined)).toEqual([]);
  });

  it("لا تُتجاوز مطابقة الصيغة بمحور العدد: صف يغطي عددين، أو فجوة، أو دقة كسرية، أو محوران مقلوبان، أو تصنيف لعدد لا وفر له", () => {
    type Table = Mutable["tables"][number];
    const resealed = (product: "nafaqa" | "rent", index: number, mutate: (table: Table) => void) =>
      withTable(product, rule => {
        const table = rule.tables[index] as Table;
        mutate(table);
        table.contentHash = tableContentHash(table as never);
      });
    const nafaqaErrors = (mutate: (table: Table) => void) =>
      codes(draft(resealed("nafaqa", 0, mutate)), "error");
    const rentErrors = (index: number, mutate: (table: Table) => void) =>
      codes(rentDraft(resealed("rent", index, mutate)), "error");
    type Band = { id: string; min?: number; max?: number; label: string };
    const countBands = (table: Table) => table.axes[0].bands as unknown as Band[];
    // صف العدد 5 يغطي [5، 7): بلا هذا الفحص يُقرأ مبلغ 6 معالين في n3 من صف الخمسة (2,700 بدل 3,240).
    expect(
      nafaqaErrors(table => {
        countBands(table)[4].max = 7;
        countBands(table).splice(5, 1);
        table.cells.splice(5, 1);
      })
    ).toContain("table_axis_invalid");
    // فجوة: صف العدد 6 محذوف، فالصفوف بعده تُفحص على حدها الأدنى وحده.
    expect(
      nafaqaErrors(table => {
        countBands(table).splice(5, 1);
        table.cells.splice(5, 1);
      })
    ).toContain("table_axis_invalid");
    // دقة كسرية في محور العدد: 5.5 معالين يُقرأ صف 5 بدل undefined_in_version.
    expect(
      nafaqaErrors(table => {
        table.axes[0].precision = 1;
      })
    ).toContain("table_axis_invalid");
    // المحوران بمفتاحين مقلوبين: المحرك يقرأ الأول عددًا والثاني دخلًا.
    expect(
      nafaqaErrors(table => {
        table.axes[0].key = "income";
        table.axes[1].key = "count";
      })
    ).toContain("table_axis_invalid");
    // صف تصنيف لعدد 1 لا يقابله صف وفر: بلا هذا الفحص يُصنَّف معال واحد «كامل» بلا احتياج ولا وفر.
    expect(
      rentErrors(1, table => {
        const first = countBands(table)[0];
        countBands(table).unshift({ ...first, id: "count-1", min: 1, max: 2, label: "1" });
        table.cells.unshift(table.cells[0].map(() => "full"));
      })
    ).toContain("table_axis_invalid");
    // والقالبان بلا خطأ.
    expect(rentErrors(1, () => undefined)).toEqual([]);
    expect(nafaqaErrors(() => undefined)).toEqual([]);
  });

  it("جدول غير مقروء أو tables ليست قائمة: خطأ لا رمي", () => {
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            (rule as unknown as Record<string, unknown>).tables = { id: "nafaqa_amount" };
          })
        ),
        "error"
      )
    ).toContain("rule_schema_invalid");
    expect(
      codes(
        draft(
          withTable("nafaqa", rule => {
            (rule.tables as unknown[]).push("جدول");
          })
        ),
        "error"
      )
    ).toContain("table_axis_invalid");
  });
});
