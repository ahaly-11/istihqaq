import { describe, expect, it } from "vitest";
import {
  findingBlocksDraftSave,
  findingsBlockPublish,
  type PolicyFinding,
} from "@shared/workflow/versioning";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import { DECISION_REGISTER_SEEDS } from "./decisionRegister";
import { policyTemplatesV2 } from "../rulesEngine";
import { policyTemplates } from "../rules/v1/templates";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import { fieldSchemaFindings, validatePolicyDraft } from "./policyValidation";

const REGISTRY = {
  openDecisionCodes: new Set(
    DECISION_REGISTER_SEEDS.filter(seed => seed.status !== "resolved").map(seed => seed.code)
  ),
};
const WORKFLOW = {
  presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
  voting: { ...DEFAULT_VOTE_POLICY, scoreMapping: { ...VOTE_SCORE_MAPPING } },
};
const schema = (fields: unknown[]) => ({ traceabilityVersion: 1, fields, requiredDocuments: [] });
const field = (extra: Record<string, unknown>) => ({
  id: "f",
  dictionaryKey: "",
  label: "سؤال",
  stage: "applicant",
  required: true,
  ...extra,
});
const codes = (findings: PolicyFinding[]) => findings.map(item => item.code);
const full = (fieldSchema: unknown, ruleSchema: unknown = policyTemplatesV2.nafaqa) =>
  validatePolicyDraft({ ruleSchema, fieldSchema, workflowSchema: WORKFLOW }, REGISTRY);

describe("fieldSchemaFindings", () => {
  it("نوع إجابة غير معروف خطأ حافظ", () => {
    const out = fieldSchemaFindings(schema([field({ answerType: "colour" })]), null);
    expect(out).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "field_answer_type_unknown",
        stage: "save",
        step: "questions",
      }),
    ]);
  });

  it("سؤال اختيار بلا خيارات: خطأ بمرحلة النشر، وبخيارات لا شيء", () => {
    const out = fieldSchemaFindings(schema([field({ answerType: "single_choice" })]), null);
    expect(out).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "field_options_missing",
        stage: "publish",
        step: "questions",
      }),
    ]);
    expect(
      fieldSchemaFindings(
        schema([field({ answerType: "single_choice", options: [{ id: "a", label: "أ" }] })]),
        null
      )
    ).toEqual([]);
  });

  it("showWhen أمامي أو مجهول خطأ حافظ", () => {
    const out = fieldSchemaFindings(
      schema([
        field({ id: "a", answerType: "text", showWhen: { op: "equals", field: "b", value: "x" } }),
        field({ id: "b", answerType: "text" }),
        field({
          id: "c",
          answerType: "text",
          showWhen: { op: "equals", field: "zzz", value: "x" },
        }),
      ]),
      null
    );
    expect(codes(out)).toEqual([
      "field_show_when_forward_reference",
      "field_show_when_unknown_field",
    ]);
    expect(out.every(item => item.stage === "save")).toBe(true);
  });

  it("اشتقاق بلا معاملات صريحة (تقويم ومرجع) خطأ", () => {
    const out = fieldSchemaFindings(
      schema([
        field({ id: "dob", answerType: "date" }),
        field({
          id: "age",
          answerType: "derived",
          derive: { op: "age_completed_years", fromField: "dob" },
        }),
      ]),
      null
    );
    expect(codes(out)).toEqual(["field_derivation_invalid"]);
  });

  it("عامل مربوط بنوع غير متوافق وحدود رقمية خاطئة", () => {
    const rule = {
      factors: [
        { id: "i", label: "الدخل", fieldId: "income", kind: "numeric_band", stage: "applicant" },
        { id: "h", label: "السكن", fieldId: "housing", kind: "select", stage: "applicant" },
      ],
    };
    const out = fieldSchemaFindings(
      schema([
        field({ id: "income", answerType: "text" }),
        field({ id: "housing", answerType: "single_choice", options: [{ id: "a", label: "أ" }] }),
      ]),
      rule
    );
    expect(out).toEqual([
      expect.objectContaining({
        code: "factor_field_type_incompatible",
        step: "decision",
        path: "ruleSchema.factors[0].fieldId",
      }),
    ]);
    expect(
      codes(
        fieldSchemaFindings(
          schema([field({ id: "n", answerType: "integer", min: 5, max: 1 })]),
          null
        )
      )
    ).toEqual(["field_numeric_bounds_invalid"]);
  });

  it("خيار «أخرى» في حقل صف خطأ", () => {
    const rows = field({
      id: "rows",
      answerType: "repeating",
      itemFields: [
        {
          id: "k",
          dictionaryKey: "",
          label: "ك",
          stage: "applicant",
          required: true,
          answerType: "single_choice",
          options: [
            { id: "x", label: "س" },
            { id: "other", label: "أخرى", other: true },
          ],
        },
      ],
    });
    expect(codes(fieldSchemaFindings(schema([rows]), null))).toContain(
      "field_item_other_unsupported"
    );
  });

  it("تُعاد كل النتائج لا أولها فقط", () => {
    const out = fieldSchemaFindings(
      schema([
        field({ id: "a", answerType: "bogus" }),
        field({ id: "b", answerType: "single_choice" }),
        field({ id: "c", answerType: "integer", min: 9, max: 1 }),
      ]),
      null
    );
    expect(codes(out).sort()).toEqual([
      "field_answer_type_unknown",
      "field_numeric_bounds_invalid",
      "field_options_missing",
    ]);
  });
});

describe("الحفظ في منتصف المعالج", () => {
  it("اختيار بلا خيارات: لا يحجب حفظ المسودة لكنه يحجب النشر", () => {
    const findings = full(schema([field({ answerType: "single_choice" })]));
    expect(findings.find(finding => finding.code === "field_options_missing")).toBeTruthy();
    expect(findings.filter(findingBlocksDraftSave)).toEqual([]);
    expect(findingsBlockPublish(findings)).toBe(true);
  });

  it("حد نقاط غائب: يُحفظ ولا يُنشر", () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as {
      scoring: Record<string, unknown>;
    };
    delete rule.scoring.threshold;
    const findings = full(schema([]), rule);
    expect(findings.find(finding => finding.code === "score_threshold_missing")).toMatchObject({
      stage: "publish",
      step: "decision",
    });
    expect(findings.filter(findingBlocksDraftSave).map(item => item.code)).not.toContain(
      "score_threshold_missing"
    );
    expect(findingsBlockPublish(findings)).toBe(true);
  });

  it("نمط النقاط بلا عوامل (مسودة المعالج الفارغة قبل خطوة القرار): يُحفظ ولا يُنشر، موسومًا بخطوة القرار", () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as {
      factors: unknown[];
      scoring: Record<string, unknown>;
    };
    rule.factors = [];
    const findings = full(schema([]), rule);
    expect(findings.find(finding => finding.code === "score_factors_missing")).toMatchObject({
      severity: "error",
      stage: "publish",
      step: "decision",
    });
    expect(findings.filter(findingBlocksDraftSave).map(item => item.code)).not.toContain(
      "score_factors_missing"
    );
    expect(findingsBlockPublish(findings)).toBe(true);
  });

  it("خطأ بنيوي (نوع مجهول) يحجب الحفظ أيضًا", () => {
    expect(full(schema([field({ answerType: "colour" })])).some(findingBlocksDraftSave)).toBe(true);
  });
});

describe("الفحص الذهبي على القوالب القائمة", () => {
  type Factor = {
    stage: string;
    kind: string;
    fieldId: string;
    valueSchema?: { unit?: string };
    bands: Array<{ equals?: unknown; label: string }>;
  };
  const fieldsFromFactors = (rule: { factors: Factor[] }) =>
    schema(
      rule.factors
        .filter(f => f.stage !== "committee")
        .map(f =>
          f.kind === "select"
            ? field({
                id: f.fieldId,
                answerType: "single_choice",
                options: f.bands.map(b => ({ id: String(b.equals), label: b.label })),
              })
            : field({
                id: f.fieldId,
                answerType: f.valueSchema?.unit === "SAR" ? "money" : "integer",
              })
        )
    );
  it("نفقة وإيجار v2 بحقول مشتقة من عواملها: لا أخطاء جديدة", () => {
    for (const rule of [policyTemplatesV2.nafaqa, policyTemplatesV2.rent])
      expect(fieldSchemaFindings(fieldsFromFactors(rule as never), rule)).toEqual([]);
  });
  it("برامج الأربعة: لا أخطاء جديدة", () => {
    for (const rule of Object.values(conditionProgramTemplates)) {
      expect(fieldSchemaFindings(fieldsFromFactors(rule as never), rule)).toEqual([]);
      expect(fieldSchemaFindings({}, rule)).toEqual([]);
    }
  });
});

describe("كل مشكلة في نموذج الحقول تظهر خطأً حافظًا", () => {
  const expectSaveError = (fields: unknown[], code: string) => {
    const out = fieldSchemaFindings(schema(fields), null);
    expect(out).toEqual([
      expect.objectContaining({ severity: "error", code, stage: "save", step: "questions" }),
    ]);
    expect(out[0].path).toMatch(/^fieldSchema\.fields\[\d+\]/);
    expect(full(schema(fields)).some(findingBlocksDraftSave)).toBe(true);
  };
  it("معرّف مكرر", () =>
    expectSaveError(
      [field({ id: "a", answerType: "text" }), field({ id: "a", answerType: "text" })],
      "field_duplicate_field_id"
    ));
  it("معرّف غير آمن", () =>
    expectSaveError([field({ id: "a b", answerType: "text" })], "field_unsafe_id"));
  it("معرّف محجوز", () => {
    const out = fieldSchemaFindings(schema([field({ id: "__proto__", answerType: "text" })]), null);
    expect(out.length).toBeGreaterThan(0);
    expect(
      out.every(
        item =>
          item.severity === "error" &&
          item.stage === "save" &&
          item.step === "questions" &&
          item.code.startsWith("field_")
      )
    ).toBe(true);
  });
  it("showWhen يشير إلى حقل غير خاص بالمتقدم (لجنة/مراجعة)", () =>
    expectSaveError(
      [
        field({ id: "r", answerType: "text", stage: "review" }),
        field({ id: "a", answerType: "text", showWhen: { op: "equals", field: "r", value: "x" } }),
      ],
      "field_show_when_non_applicant_field"
    ));
  it("حقل متكرر بحد أقصى سالب", () =>
    expectSaveError(
      [
        field({
          id: "rows",
          answerType: "repeating",
          maxItems: -3,
          itemFields: [{ id: "n", label: "اسم", answerType: "text" }],
        }),
      ],
      "field_max_items_invalid"
    ));
});

describe("فحص ذهبي على حمولات القوالب القائمة (v1) كما ينتجها التطبيق", () => {
  // الشكل نفسه في scripts/seed-local.ts وAdminDashboard.tsx: id=dictionaryKey=fieldId مع kind وstage وrequired.
  const appFieldSchema = (rule: { factors: Array<Record<string, unknown>> }) => ({
    traceabilityVersion: 1,
    fields: rule.factors.map(f => ({
      id: f.fieldId,
      dictionaryKey: f.fieldId,
      label: f.label,
      kind: f.kind,
      stage: f.stage,
      required: f.required,
    })),
    requiredDocuments: [{ id: "identity", label: "صورة الهوية الوطنية" }],
  });
  const entries = Object.entries(policyTemplates);
  it("القوالب موجودة", () => expect(entries.length).toBeGreaterThan(0));
  for (const [name, rule] of entries) {
    it(`قالب ${name}: لا نتيجة field_* ولا factor_field_type_incompatible`, () => {
      const findings = validatePolicyDraft(
        { ruleSchema: rule, fieldSchema: appFieldSchema(rule as never), workflowSchema: WORKFLOW },
        REGISTRY
      );
      expect(findings.length).toBeGreaterThan(0); // الفحص حقيقي: المدقق يعمل على الحمولة نفسها
      expect(
        findings.filter(
          item => item.code.startsWith("field_") || item.code === "factor_field_type_incompatible"
        )
      ).toEqual([]);
    });
  }
});
