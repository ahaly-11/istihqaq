/**
 * بيانات قوالب v2 لصورة الإنتاج من وحدة نقية مشتركة مع seed-local. لقطة (ب) لحقول النفقة مأخوذة من دالة seed-local كما كانت،
 * ومضمَّنة هنا تمامًا فيبقى ناتج البذور ثابتًا.
 */
import { DECISION_CODE_IN_TEXT } from "../../shared/decisionTitles";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "../../server/rulesEngine";
import { findHalfOpenBands } from "../../server/rules/v2/bands";
import { benefitRuleFields } from "../../server/routers/benefits";
import { validateBenefitRule } from "../../server/domain/benefitProposal";
import {
  CONDITION_PROGRAM_COMMON_CONDITIONS,
  CONDITION_PROGRAM_PRODUCTS,
  conditionProgramBenefitRules,
  conditionProgramTemplateWorkflows,
  conditionProgramTemplates,
} from "../../shared/fixtures/programs/conditionPrograms";
import {
  DEPENDENT_POINTS,
  INCOME_POINTS,
  MAX_DEPENDENTS_ROW,
} from "../../shared/fixtures/programs/scoringPrograms";
import { SAMPLE_SUPPORT_TYPES } from "../samples/buildSamplePrograms";
import {
  SCORING_PROGRAM_SYNTHETIC_BANDS,
  SCORING_PROGRAM_INTERPRETATION_AR,
  CONDITION_PROGRAM_PROGRAM_AR,
  TEMPLATE_PRODUCTS,
  benefitRules,
  scoringProgramBandSourceKeys,
  scoringProgramFieldSchema,
  scoringProgramSources,
  conditionProgramFieldSchema,
  conditionProgramSources,
  templatesPayload,
} from "./templateData";

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

/** لقطة ناتج seed-local قبل النقل: nafaqaV2FieldSchema(). */
const SNAPSHOT_BEFORE_MOVE = {
  nafaqa: {
    fields: [
      {
        id: "monthlyIncome",
        dictionaryKey: "monthlyIncome",
        label: "إجمالي الدخل الشهري",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
      },
      {
        id: "dependents",
        dictionaryKey: "dependents",
        label: "عدد المعالين",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
      },
      {
        id: "age",
        dictionaryKey: "age",
        label: "عمر المتقدم",
        kind: "numeric_band",
        stage: "applicant",
        required: true,
      },
      {
        id: "housingOwnership",
        dictionaryKey: "housingOwnership",
        label: "ملكية السكن",
        kind: "select",
        stage: "applicant",
        required: true,
        options: [
          {
            id: "rent",
            labelAr: "إيجار",
          },
          {
            id: "installment",
            labelAr: "مشترى بالتقسيط",
          },
          {
            id: "owned",
            labelAr: "ملك",
          },
          {
            id: "other",
            labelAr: "أخرى (حدد)",
            isOther: true,
          },
        ],
      },
      {
        id: "healthStatus",
        dictionaryKey: "healthStatus",
        label: "الحالة الصحية في الأسرة",
        kind: "select",
        stage: "review",
        required: true,
        options: [
          {
            id: "disability",
            labelAr: "إعاقة",
          },
          {
            id: "chronic",
            labelAr: "مرض مزمن",
          },
          {
            id: "healthy",
            labelAr: "سليم",
          },
        ],
      },
    ],
    requiredDocuments: [
      {
        id: "identity",
        label: "صورة الهوية الوطنية",
      },
    ],
  },
} as const;

describe("بيانات قوالب v2 لصورة الإنتاج (scripts/ops/templateData.ts)", () => {
  it("(أ) JSON الأداة بمفاتيحه السبعة يطابق بعمق صادرات المحرك وملف، والمنتجات الستة في الحقول والمصادر وقواعد المنفعة", () => {
    const payload = roundTrip(templatesPayload()) as Record<string, Record<string, unknown>>;
    expect(Object.keys(payload).sort()).toEqual([
      "benefitRules",
      "conditionProgramTemplateWorkflows",
      "conditionProgramTemplates",
      "fieldSchemas",
      "policyTemplateWorkflowsV2",
      "policyTemplatesV2",
      "sources",
    ]);
    expect(payload.policyTemplatesV2).toEqual(roundTrip(policyTemplatesV2));
    expect(payload.policyTemplateWorkflowsV2).toEqual(roundTrip(policyTemplateWorkflowsV2));
    expect(payload.conditionProgramTemplates).toEqual(roundTrip(conditionProgramTemplates));
    expect(payload.conditionProgramTemplateWorkflows).toEqual(
      roundTrip(conditionProgramTemplateWorkflows)
    );
    const six = ["nafaqa", "rent", "debts", "renovation", "health", "emergency"].sort();
    expect([...TEMPLATE_PRODUCTS].sort()).toEqual(six);
    for (const key of ["fieldSchemas", "sources", "benefitRules"])
      expect(Object.keys(payload[key]).sort()).toEqual(six);
    expect(payload.fieldSchemas.nafaqa).toEqual(roundTrip(scoringProgramFieldSchema("nafaqa")));
    expect(payload.sources.rent).toEqual(roundTrip(scoringProgramSources("rent")));
    expect(payload.sources.debts).toEqual(roundTrip(conditionProgramSources("debts")));
  });

  it("(ب) حقول النفقة تطابق بعمق لقطة دالة seed-local قبل النقل، وقوالب البرامج بلا حقول إدخال", () => {
    expect(roundTrip(scoringProgramFieldSchema("nafaqa"))).toEqual(SNAPSHOT_BEFORE_MOVE.nafaqa);
    // قوالب البرامج الأربعة بلا حقول إدخال، والهوية وحدها: نموذج احتياط للفحص الشامل بلا أداة حقول البرامج النموذجية.
    for (const product of CONDITION_PROGRAM_PRODUCTS)
      expect(conditionProgramFieldSchema(product)).toEqual({
        fields: [],
        requiredDocuments: [{ id: "identity", label: "صورة الهوية الوطنية" }],
      });
  });

  it.each(TEMPLATE_PRODUCTS)(
    "%s: عنوان المصدر وقسمه وبنده وتفسيره بلغة العمل، بلا رمز داخلي ولا مفتاح مصدر (دليل لغة الواجهة)",
    product => {
      const sources =
        product === "nafaqa" || product === "rent"
          ? scoringProgramSources(product)
          : conditionProgramSources(product);
      // أنماط عقد الرموز الداخلية (internalCodes.contract.test.ts) ومعها رموز النماذج [مN] و[صN] ومفاتيح المصدر tpl.*.
      const codes = [
        DECISION_CODE_IN_TEXT,
        /\btpl\.[a-z]/,
        /\bP:\s?\d/,
        /§\s?\d/,
        /المرحلة\s?\d/,
        /\[[مص]\d/,
        /^\d+\.\d+\s/,
        /(^|[^ء-ي])ج\d(?!\d)/,
      ];
      for (const row of sources) {
        for (const [field, text] of Object.entries({
          title: row.title,
          sectionLabel: row.sectionLabel,
          clauseReference: row.clauseReference,
          institutionalInterpretation: row.institutionalInterpretation,
        })) {
          expect(text.trim().length, `${row.sourceKey} ${field}`).toBeGreaterThan(0);
          for (const re of codes)
            expect(re.test(text), `${row.sourceKey} ${field}: ${text}`).toBe(false);
        }
        expect(row.sourceKey).toMatch(/^tpl\.[a-z]+(\.\w+)*$/);
        // حدود أعمدة policy_sources (drizzle/schema.ts): العنوان 240 والقسم 180 والبند 96.
        expect(row.title.length, row.title).toBeLessThanOrEqual(240);
        expect(row.sectionLabel.length, row.sectionLabel).toBeLessThanOrEqual(180);
        expect(row.clauseReference.length, row.clauseReference).toBeLessThanOrEqual(96);
      }
      if (product === "renovation") {
        const last =
          CONDITION_PROGRAM_COMMON_CONDITIONS[CONDITION_PROGRAM_COMMON_CONDITIONS.length - 1];
        const common = sources.find(row => row.sourceKey === last.sourceKey)!;
        expect(common).toMatchObject({
          clauseReference: `الشرط المشترك ${last.number}`,
          sectionLabel: "ترميم المنزل وتجهيزه — الشروط المشتركة",
          originalText: last.textAr,
        });
        expect(common.title).toBe(`${common.clauseReference}: ${last.textAr}`);
        const clauseOf = (sourceKey: string) =>
          sources.find(row => row.sourceKey === sourceKey)?.clauseReference;
        expect(clauseOf("tpl.renovation.cond.visited")).toBe("الشرط الخاص 1");
        expect(clauseOf("tpl.renovation.ctl.vulnerable_member")).toBe("الضابط 1");
      }
      if (product === "rent")
        expect(
          sources.find(row => row.sourceKey === "tpl.rent.classification")?.originalText
        ).toContain("معالان مع دخل من 6,801 إلى 8,400 = نصف الإيجار");
    }
  );

  it.each(CONDITION_PROGRAM_PRODUCTS)(
    "%s: عنوان قسم المصادر يبدأ باسم البرنامج المعتمد نفسه (معنى واحد بكلمة واحدة)",
    product => {
      expect(CONDITION_PROGRAM_PROGRAM_AR[product]).toBe(SAMPLE_SUPPORT_TYPES[product].name);
      for (const row of conditionProgramSources(product))
        expect(
          row.sectionLabel.startsWith(`${SAMPLE_SUPPORT_TYPES[product].name} — `),
          row.sectionLabel
        ).toBe(true);
    }
  );

  it.each(CONDITION_PROGRAM_PRODUCTS)(
    "(ج) كل sourceKey لشرط أو ضابط أو توجيه وكل guidanceSourceKey في قالب %s له صف في conditionProgramSources بنص غير فارغ",
    product => {
      const sources = conditionProgramSources(product);
      const keys = new Set(sources.map(row => row.sourceKey));
      const template = conditionProgramTemplates[product];
      const referenced = [...template.conditions, ...template.controls]
        .flatMap(item => [
          item.sourceKey,
          ...(item.evaluation.kind === "human_judgment" ? [item.evaluation.guidanceSourceKey] : []),
        ])
        .concat(template.guidance.map(item => item.sourceKey));
      expect(referenced.length).toBeGreaterThan(0);
      for (const key of referenced) expect(keys.has(key), key).toBe(true);
      expect(keys.size).toBe(new Set(referenced).size);
      for (const row of sources) {
        expect(row.originalText.trim().length).toBeGreaterThan(0);
        expect(row.sourceKey).toMatch(/^tpl\.[a-z]+\.(cond|ctl|delib)(\.[a-z_]+)*$/);
      }
    }
  );

  it.each(["nafaqa", "rent"] as const)(
    "(د) %s: كل مصدر وكل شريحة إما بمراجع كلها مصادر وإما مصنوعة برمز يحمله أثرها decision_required",
    product => {
      const sources = scoringProgramSources(product);
      const keys = new Set(sources.map(row => row.sourceKey));
      expect(keys.size).toBe(sources.length);
      for (const row of sources) {
        expect(row.sourceKey, row.sourceKey).toMatch(
          /^tpl\.(income|age|dependents|vote|housing|health|nafaqa|rent)(\.[A-Za-z0-9]+)*$/
        );
        expect(row.institutionalInterpretation).toBe(SCORING_PROGRAM_INTERPRETATION_AR);
        expect(row.originalText.trim().length).toBeGreaterThan(0);
        expect(row.title.length).toBeLessThanOrEqual(240);
        expect((row.sectionLabel ?? "").length).toBeLessThanOrEqual(180);
      }
      for (const table of policyTemplatesV2[product].tables ?? [])
        expect(keys.has(table.sourceRef), table.sourceRef).toBe(true);
      const lines = scoringProgramBandSourceKeys(product);
      let fabricated = 0;
      for (const factor of policyTemplatesV2[product].factors) {
        for (const band of factor.bands) {
          const refs = lines[factor.id]?.[band.id];
          const code = (SCORING_PROGRAM_SYNTHETIC_BANDS as Record<string, string>)[band.id];
          if (code) {
            fabricated += 1;
            expect(refs, `${factor.id}/${band.id}`).toBeUndefined();
            expect(
              band.effects.some(
                effect => effect.type === "decision_required" && effect.code === code
              ),
              `${factor.id}/${band.id}`
            ).toBe(true);
          } else {
            expect(refs?.length, `${factor.id}/${band.id}`).toBeGreaterThan(0);
            for (const ref of refs ?? [])
              expect(keys.has(ref), `${factor.id}/${band.id} ${ref}`).toBe(true);
          }
        }
      }
      expect(fabricated).toBe(3);
      // مفاتيح المعالين: معال واحد، وآخر عدد في الجدول، وما زاد عليه.
      const dependents = policyTemplatesV2[product].factors.find(
        factor => factor.id === "dependents"
      )!;
      const bandFor = (count: number) => findHalfOpenBands(dependents.bands, count)[0].id;
      expect(lines.dependents[bandFor(1)]).toContain("tpl.dependents.1");
      expect(lines.dependents[bandFor(MAX_DEPENDENTS_ROW)]).toContain(
        `tpl.dependents.${MAX_DEPENDENTS_ROW}`
      );
      expect(lines.dependents[bandFor(MAX_DEPENDENTS_ROW + 1)]).toEqual(["tpl.dependents.more"]);
      // الشريحة المدموجة لأعداد متتالية تأخذ مفاتيح كل أعدادها.
      const byCount = DEPENDENT_POINTS[product].byCount;
      const sameAsOne = byCount.findIndex(points => points !== byCount[0]);
      expect(lines.dependents[bandFor(1)]).toEqual(
        Array.from({ length: sameAsOne }, (_, i) => `tpl.dependents.${i + 1}`)
      );
      // الدخل من INCOME_POINTS بمفتاح صفه، ونص المصدر من بيانات البرنامج (والنقاط 24 للنفقة و38 للإيجار).
      expect(lines.income["income-1"]).toEqual(["tpl.income.1"]);
      expect(lines.income[`income-${INCOME_POINTS.length}`]).toEqual(["tpl.income.6"]);
      const first = sources.find(row => row.sourceKey === "tpl.income.1")!;
      expect(first.originalText).toContain(INCOME_POINTS[0].labelAr);
      expect(first.originalText).toContain(product === "nafaqa" ? "24" : "38");
      expect(lines.age["age-1"]).toEqual(["tpl.age.1"]);
      expect(lines.committeeVote.unanimous).toEqual(["tpl.vote"]);
      if (product === "nafaqa") {
        expect(lines.housing.rent).toEqual(["tpl.housing"]);
        expect(lines.health.disability).toEqual(["tpl.health.status"]);
      } else {
        expect(lines.housing).toBeUndefined();
        expect(keys.has("tpl.housing")).toBe(false);
      }
    }
  );

  it("(و) سكربت build يحزم الأداة إلى dist/workflow-templates.js على نمط أدوات الصورة الأخرى", () => {
    const build = (
      JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts.build;
    expect(build).toContain(
      "esbuild scripts/ops/templates.ts --platform=node --packages=external --bundle --format=esm --outfile=dist/workflow-templates.js"
    );
  });

  it("(هـ) قواعد المنفعة: الإيجار قيمة العقد كاملة أو نصفها للمؤجر بلا سقف (حسم rent-amount-basis)، والنفقة table_lookup شهرية للمتقدم باعتمادين، وبرامج الشروط الأربعة من conditionProgramBenefitRules باعتمادين، وكلها يقبلها المحرر", () => {
    expect(benefitRules.rent).toEqual({
      benefitType: "classification_conditional",
      sourceFieldKey: "annualContractRent",
      period: "annual",
      recipientType: "landlord",
      recipientVerificationRequired: true,
      dualApprovalRequired: true,
    });
    expect(benefitRules.nafaqa).toEqual({
      benefitType: "table_lookup",
      period: "monthly",
      recipientType: "applicant",
      dualApprovalRequired: true,
    });
    for (const product of CONDITION_PROGRAM_PRODUCTS) {
      const template = conditionProgramBenefitRules[product];
      expect(benefitRules[product]).toEqual({
        benefitType: template.benefitType,
        capAmount: template.capAmount,
        period: template.period,
        recipientType: template.recipientType,
        recipientVerificationRequired: true,
        dualApprovalRequired: true,
      });
    }
    for (const product of TEMPLATE_PRODUCTS) {
      const rule = benefitRules[product];
      if (rule === null) continue;
      const parsed = benefitRuleFields.parse(rule);
      expect(validateBenefitRule(parsed), product).toBeNull();
    }
  });
});
