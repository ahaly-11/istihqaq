/**
 * حقول البرامج النموذجية (scripts/samples/samplePrograms.ts) بيانات صرفة، فيُفحص هنا:
 *  - البنية: ستة برامج بحقولها، ولكل حقل مفتاح قاموس وتسمية وقسم وبطاقة بحساسية وتعبئة مسبقة صريحتين، وتعريف المفهوم واحد في كل البرامج.
 *  - الخيارات: معرّفات فريدة صالحة، و«أخرى» معلَّمة، ومعرّفات شرائح النفقة تطابق قالب النفقة.
 *  - ما تقرؤه القواعد: كل مفتاح تقرؤه قوالب المنصة له حقل في برنامجه، وما يسجله الباحث بمرحلة المراجعة نعم/لا.
 *  - إجابات التجربة تجتاز تطبيع الخادم على نموذج كل برنامج.
 *  - لا استشهاد بملفات مرجعية ولا نصوص داخلية فيما يراه المتقدم والموظف.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { policyTemplatesV2 } from "../../server/rulesEngine";
import { conditionProgramTemplates } from "../../shared/fixtures/programs/conditionPrograms";
import {
  isPrefillable,
  normalizeAnswers,
  validateProgramFieldSchema,
  type ProgramFieldSchema,
} from "../../shared/rules/programFields";
import { validateFieldDefinition } from "../../server/domain/fieldDictionary";
import { evaluateV2 } from "../../server/rules/v2/evaluate";
import { SAMPLE_DEMO_ANSWERS, completeSampleAnswers } from "./sampleDemoAnswers";
import {
  SAMPLE_ALL_CONCEPT_KEYS,
  SAMPLE_IDENTITY_DOCUMENT,
  SAMPLE_PACKS,
  SAMPLE_PRODUCTS,
  SAMPLE_RENT_CONTRACT_DOCUMENT,
  SAMPLE_RULE_ONLY_CONCEPTS,
  sampleCreateFieldInput,
  sampleFieldSchema,
  type SamplePackField,
  type SampleProduct,
} from "./samplePrograms";

const allFields: Array<{ product: SampleProduct; field: SamplePackField }> =
  SAMPLE_PRODUCTS.flatMap(product =>
    SAMPLE_PACKS[product].fields.map(field => ({ product, field }))
  );
const YES_NO_IDS = ["yes", "no"];
/** إشارات إلى ملفات مرجعية خارجية أو حقول استشهاد: يجب ألا يحوي شيء منها الحزمة ولا مصادرها. */
const REFERENCE_PATHS = new RegExp(
  ["do", "cs/"].join("") + "|\\.(?:do" + "cx|txt)|cita" + "tion|printed" + "Ar|work" + "book",
  "i"
);
const CONDITION_PROGRAMS = ["debts", "renovation", "health", "emergency"] as const;
const labelsOf = (product: SampleProduct, key: string) =>
  SAMPLE_PACKS[product].fields
    .find(field => field.key === key)
    ?.options?.map(option => option.labelAr);

describe("البرامج النموذجية: البنية", () => {
  it("ستة برامج بمفاتيحها الثابتة، ولكل برنامج حقوله", () => {
    expect(SAMPLE_PRODUCTS).toEqual([
      "nafaqa",
      "rent",
      "debts",
      "renovation",
      "health",
      "emergency",
    ]);
    expect(Object.keys(SAMPLE_PACKS)).toEqual([...SAMPLE_PRODUCTS]);
    for (const product of SAMPLE_PRODUCTS) {
      expect(SAMPLE_PACKS[product].product).toBe(product);
      expect(SAMPLE_PACKS[product].fields.length, product).toBeGreaterThan(5);
      expect(
        new Set(SAMPLE_PACKS[product].fields.map(field => field.key)).size,
        `${product}: مفاتيح مكررة`
      ).toBe(SAMPLE_PACKS[product].fields.length);
    }
  });

  it("لكل حقل: مفتاح قاموس صالح وتسمية وقسم عربيان وبطاقة بحساسية وتعبئة مسبقة صريحتين", () => {
    for (const { product, field } of allFields) {
      const where = `${product}.${field.key}`;
      expect(field.key, where).toMatch(/^[a-z][a-zA-Z0-9_]{2,95}$/);
      expect(/[؀-ۿ]/.test(field.labelAr) && /[؀-ۿ]/.test(field.sectionAr), where).toBe(true);
      expect(
        Object.prototype.hasOwnProperty.call(field.card, "sensitivity"),
        `${where} sensitivity صريح`
      ).toBe(true);
      expect(
        Object.prototype.hasOwnProperty.call(field.card, "prefillable"),
        `${where} prefillable صريح`
      ).toBe(true);
      expect(["normal", "personal", "sensitive"], where).toContain(field.card.sensitivity);
      expect(typeof field.card.prefillable, where).toBe("boolean");
      for (const part of ["purposeAr", "sourceAr", "audienceAr", "correctionAr"] as const)
        expect(field.card[part]?.trim(), `${where}.${part}`).toBeTruthy();
    }
  });

  it("الصحة والدخل والدين والعلاج: sensitive أو personal ولا تعبئة مسبقة؛ والتعبئة المسبقة لا تكون إلا مع normal", () => {
    const guarded =
      /income|Income|health|Health|medical|Medical|treatment|condition|debt|Debt|creditor|rentOrInstallment|requestedAmount|estimated/;
    for (const { product, field } of allFields) {
      const where = `${product}.${field.key}`;
      if (guarded.test(field.key)) {
        expect(["sensitive", "personal"], where).toContain(field.card.sensitivity);
        expect(field.card.prefillable, where).toBe(false);
      }
      if (field.card.prefillable) expect(field.card.sensitivity, where).toBe("normal");
      expect(isPrefillable(field.card), where).toBe(field.card.prefillable);
    }
    for (const key of [
      "monthlyIncome",
      "healthStatus",
      "householdHealthStatus",
      "conditionDescription",
      "nationalId",
      "annualContractRent",
    ]) {
      for (const item of allFields.filter(entry => entry.field.key === key))
        expect(item.field.card.sensitivity, `${item.product}.${key}`).toBe("sensitive");
    }
  });

  it("المفهوم الواحد له تعريف واحد في كل البرامج (النوع والخيارات والحساسية والتعبئة)", () => {
    const seen = new Map<string, string>();
    for (const { field } of allFields) {
      const signature = JSON.stringify([
        field.answerType,
        field.options ?? null,
        field.card.sensitivity,
        field.card.prefillable,
        field.unit ?? null,
      ]);
      expect(seen.get(field.key) ?? signature, field.key).toBe(signature);
      seen.set(field.key, signature);
    }
    expect(SAMPLE_ALL_CONCEPT_KEYS.length).toBe(seen.size);
  });

  it("لا استشهاد بملفات مرجعية ولا حقول استشهاد: الحزمة بيانات عامة مستقلة", () => {
    const serialized = JSON.stringify([
      SAMPLE_PACKS,
      SAMPLE_DEMO_ANSWERS,
      SAMPLE_ALL_CONCEPT_KEYS.map(key => sampleCreateFieldInput(key)),
    ]);
    expect(serialized).not.toMatch(REFERENCE_PATHS);
    for (const { field } of allFields)
      expect(Object.keys(field), field.key).not.toContain("citation");
    const sourceDir = import.meta.dirname;
    for (const name of readdirSync(sourceDir).filter(
      file => file.endsWith(".ts") && !file.endsWith(".test.ts")
    )) {
      expect(readFileSync(path.join(sourceDir, name), "utf8"), name).not.toMatch(REFERENCE_PATHS);
    }
  });
});

describe("البرامج النموذجية: الخيارات", () => {
  it("معرّفات الخيارات صالحة وفريدة، ولكل حقل اختيار خياراته، و«أخرى» معلَّمة isOther", () => {
    for (const { product, field } of allFields) {
      const where = `${product}.${field.key}`;
      if (field.answerType === "single_choice" || field.answerType === "multi_choice") {
        expect(field.options?.length, `${where} خيارات`).toBeGreaterThan(1);
        const ids = (field.options ?? []).map(option => option.id);
        expect(new Set(ids).size, `${where} معرّفات الخيارات`).toBe(ids.length);
        for (const id of ids) expect(id, where).toMatch(/^[a-z][a-z0-9_]*$/);
        for (const option of field.options ?? [])
          if (option.id === "other") expect(option.isOther, where).toBe(true);
      } else expect(field.options, where).toBeUndefined();
    }
  });

  it("أسئلة نعم/لا خياراتها yes وno، وهي الضمان والدعم الحكومي وحقائق المراجعة", () => {
    for (const { product, field } of allFields) {
      if (
        [
          "socialSecurityBeneficiary",
          "governmentAidBeneficiary",
          "ownedPrimaryHome",
          "incidentInsurable",
          "insuranceValidAtIncident",
        ].includes(field.key)
      ) {
        expect(field.answerType, `${product}.${field.key}`).toBe("single_choice");
        expect(
          field.options?.map(option => option.id),
          `${product}.${field.key}`
        ).toEqual(YES_NO_IDS);
        expect(field.options?.map(option => option.labelAr)).toEqual(["نعم", "لا"]);
      }
    }
  });

  it("العمل والمدينة والحالة الاجتماعية قوائم اختيار في كل برنامج، والأسرة والسكن والصحة في برامج الشروط والضوابط", () => {
    for (const product of SAMPLE_PRODUCTS) {
      for (const key of ["maritalStatus", "employment", "city"])
        expect(
          SAMPLE_PACKS[product].fields.find(field => field.key === key)?.answerType,
          `${product}.${key}`
        ).toBe("single_choice");
    }
    for (const product of CONDITION_PROGRAMS)
      for (const key of ["familySize", "housingStatus", "householdHealthStatus"])
        expect(
          SAMPLE_PACKS[product].fields.find(field => field.key === key)?.answerType,
          `${product}.${key}`
        ).toBe("single_choice");
    expect(labelsOf("debts", "familySize")).toEqual([
      "من 1 إلى 2",
      "من 3 إلى 4",
      "من 5 إلى 6",
      "من 7 إلى 8",
      "9 فأكثر",
    ]);
    expect(labelsOf("debts", "maritalStatus")?.length).toBe(4);
    expect(labelsOf("debts", "housingStatus")).toContain("سكن مع الأهل");
    expect(
      SAMPLE_PACKS.rent.fields.find(field => field.key === "householdHealthStatus")?.options?.length
    ).toBe(3);
  });

  it("عدد أفراد الأسرة غير عدد المعالين: الأول في الديون والترميم والعلاج والطوارئ، والثاني في النفقة والإيجار، ولا يجتمعان", () => {
    const has = (product: SampleProduct, key: string) =>
      SAMPLE_PACKS[product].fields.some(field => field.key === key);
    for (const product of ["nafaqa", "rent"] as const) {
      expect(has(product, "dependents"), product).toBe(true);
      expect(has(product, "familySize"), product).toBe(false);
    }
    for (const product of CONDITION_PROGRAMS) {
      expect(has(product, "familySize"), product).toBe(true);
      expect(has(product, "dependents"), product).toBe(false);
    }
  });

  it("الاستفادة السابقة من الجهة حقل معلوماتي متعدد الاختيار مع خيار «لم أستفد سابقًا»، ولا قاعدة في القوالب تقرؤه", () => {
    const prior = allFields.filter(item => item.field.key === "priorOrgBenefits");
    expect(prior.map(item => item.product)).toEqual(CONDITION_PROGRAMS);
    for (const { field } of prior) {
      expect(field.answerType).toBe("multi_choice");
      expect(field.options?.map(option => option.id)).toContain("none");
      expect(field.options?.length).toBe(8);
    }
    expect(JSON.stringify([policyTemplatesV2, conditionProgramTemplates])).not.toContain(
      "priorOrgBenefits"
    );
  });

  it("خيارات النفقة: معرّفات الملكية والصحة هي معرّفات شرائح قالب النفقة نفسه (فلا شريحة بلا خيار ولا خيار بلا شريحة)", () => {
    const factor = (id: string) => policyTemplatesV2.nafaqa.factors.find(item => item.id === id)!;
    const field = (key: string) => SAMPLE_PACKS.nafaqa.fields.find(item => item.key === key)!;
    expect(
      field("housingOwnership")
        .options?.map(option => option.id)
        .sort()
    ).toEqual(
      factor("housing")
        .bands.map(band => band.id)
        .sort()
    );
    expect(
      field("healthStatus")
        .options?.map(option => option.id)
        .sort()
    ).toEqual(
      factor("health")
        .bands.map(band => band.id)
        .sort()
    );
    expect(field("healthStatus").stage).toBe("review");
    for (const product of ["rent", ...CONDITION_PROGRAMS] as const)
      expect(
        SAMPLE_PACKS[product].fields.some(
          item => item.key === "housingOwnership" || item.key === "healthStatus"
        ),
        product
      ).toBe(false);
    for (const key of ["housingStatus", "householdHealthStatus"])
      expect(
        SAMPLE_PACKS.nafaqa.fields.some(item => item.key === key),
        key
      ).toBe(false);
  });

  it("النفقة: كل خيار للملكية والصحة يأخذ نقاطه من جدول القالب", () => {
    const pointsOf = (factorId: string, data: Record<string, unknown>) =>
      evaluateV2(
        policyTemplatesV2.nafaqa as never,
        {
          monthlyIncome: 3400,
          dependents: 5,
          age: 45,
          housingOwnership: "rent",
          healthStatus: "healthy",
          ...data,
        },
        "review"
      ).factors.find(factor => factor.factorId === factorId)?.score;
    const options = (key: string) =>
      SAMPLE_PACKS.nafaqa.fields.find(field => field.key === key)!.options!;
    const housing = options("housingOwnership").map(option =>
      pointsOf("housing", { housingOwnership: option.id })
    );
    const health = options("healthStatus").map(option =>
      pointsOf("health", { healthStatus: option.id })
    );
    expect(housing.every(score => typeof score === "number")).toBe(true);
    expect(health.every(score => typeof score === "number")).toBe(true);
    // السكن المملوك لا نقاط له، والإعاقة أعلى نقاطًا من المرض المزمن، وهو أعلى من السليم.
    expect(housing[options("housingOwnership").findIndex(option => option.id === "owned")]).toBe(0);
    expect(health[2]).toBe(0);
    expect(health[0]!).toBeGreaterThan(health[1]!);
    expect(health[1]!).toBeGreaterThan(health[2]!);
  });
});

describe("البرامج النموذجية: أنواع الحقول لكل برنامج", () => {
  const get = (product: SampleProduct, key: string) =>
    SAMPLE_PACKS[product].fields.find(field => field.key === key);

  it("الحقول المشتركة: الدخل مال والعمر عدد صحيح ورقم الهوية نص إلزامي حساس بلا تعبئة مسبقة في البرامج الستة", () => {
    for (const product of SAMPLE_PRODUCTS) {
      expect(get(product, "monthlyIncome")?.answerType, product).toBe("money");
      expect(get(product, "age")?.answerType, product).toBe("integer");
      expect(get(product, "nationalId"), product).toMatchObject({
        answerType: "text",
        stage: "applicant",
        required: true,
        card: { sensitivity: "sensitive", prefillable: false },
      });
    }
    expect(get("nafaqa", "rentOrInstallment")?.answerType).toBe("money");
    expect(get("nafaqa", "rentOrInstallment")?.required).toBe(false);
  });

  it("الديون: نوع الدين وفئة الدائن اختياران، والإجمالي والقسط مالان، والتاريخان من نوع date، والباقي نص", () => {
    expect(["debtType", "creditorCategory"].map(key => get("debts", key)?.answerType)).toEqual([
      "single_choice",
      "single_choice",
    ]);
    expect(
      ["debtTotal", "debtMonthlyInstallment"].map(key => get("debts", key)?.answerType)
    ).toEqual(["money", "money"]);
    expect(
      ["debtStartDate", "debtLastPaymentDate"].map(key => get("debts", key)?.answerType)
    ).toEqual(["date", "date"]);
    for (const key of ["creditorName", "creditorPhone", "debtJustification", "requestDescription"])
      expect(get("debts", key)?.answerType, key).toBe("text");
    expect(get("debts", "creditorPhone")?.required).toBe(false);
    expect(get("debts", "debtLastPaymentDate")?.required).toBe(false);
    expect(labelsOf("debts", "debtType")).toContain("فواتير علاج");
  });

  it("الترميم: بنود متعددة الاختيار فيها ثلاثة عدّادات، وكتلة الدين القائم بشرط ظهور مرتبط بحالة السداد", () => {
    const needs = get("renovation", "renovationNeeds")!;
    expect(needs.answerType).toBe("multi_choice");
    expect(needs.options?.filter(option => option.countable).map(option => option.id)).toEqual([
      "air_conditioners",
      "refrigerators",
      "washing_machines",
    ]);
    expect(needs.options?.filter(option => option.isOther).length).toBe(1);
    for (const product of ["renovation", "health", "emergency"] as const) {
      const fields = SAMPLE_PACKS[product].fields;
      const status = fields.findIndex(field => field.key === "debtRepaymentStatus");
      expect(status, product).toBeGreaterThanOrEqual(0);
      for (const key of ["debtTotal", "debtMonthlyInstallment"]) {
        const at = fields.findIndex(field => field.key === key);
        expect(at, `${product}.${key} بعد حالة السداد`).toBeGreaterThan(status);
        expect(fields[at].showWhen, `${product}.${key}`).toEqual({
          op: "in",
          field: "debtRepaymentStatus",
          values: ["regular", "defaulted"],
        });
      }
      expect(
        fields[status].options?.map(option => option.id),
        product
      ).toEqual(["no_debt", "regular", "defaulted"]);
    }
    expect(get("renovation", "estimatedValue")?.answerType).toBe("money");
  });

  it("العلاج: تصنيف الاحتياج اختيار ووصف الحالة نص والتكلفة مال؛ وموعد العلاج الحكومي والتأمين الصحي أحكام بشرية في القالب لا أسئلة", () => {
    expect(get("health", "conditionCategory")?.answerType).toBe("single_choice");
    expect(labelsOf("health", "conditionCategory")).toContain("عملية جراحية");
    expect(get("health", "conditionDescription")?.answerType).toBe("text");
    expect(get("health", "estimatedAmount")?.answerType).toBe("money");
    const judged = (id: string) =>
      [
        ...conditionProgramTemplates.health.conditions,
        ...conditionProgramTemplates.health.controls,
      ].find(item => item.id === id)?.evaluation;
    for (const id of [
      "health.condition.not_insured",
      "health.condition.late_appointment",
      "health.control.equivalent_treatment",
      "health.control.elective",
    ])
      expect(judged(id), id).toMatchObject({ kind: "human_judgment", judgmentKey: id });
  });

  it("الطوارئ: نوع الحادث اختيار للمتقدم (حريق وسيول وحادث سير وسرقة وغيرها)، ووصفه نص، والمبلغ مال", () => {
    const type = get("emergency", "incidentType")!;
    expect(type).toMatchObject({ answerType: "single_choice", stage: "applicant", required: true });
    expect(type.options?.map(option => option.id)).toEqual(
      expect.arrayContaining(["fire", "flood", "traffic_accident", "other"])
    );
    expect(type.options?.filter(option => option.isOther).map(option => option.id)).toEqual([
      "other",
    ]);
    expect(get("emergency", "incidentDescription")?.answerType).toBe("text");
    expect(get("emergency", "requestedAmount")?.answerType).toBe("money");
  });

  it("الإيجار: قيمة الإيجار السنوي في العقد مال إلزامي للمتقدم، وعقد الإيجار مرفق إلزامي للإيجار وحده", () => {
    expect(get("rent", "annualContractRent")).toMatchObject({
      answerType: "money",
      stage: "applicant",
      required: true,
      unit: "SAR",
      card: { sensitivity: "sensitive", prefillable: false },
    });
    expect(sampleFieldSchema("rent").requiredDocuments).toEqual([
      { ...SAMPLE_IDENTITY_DOCUMENT },
      { ...SAMPLE_RENT_CONTRACT_DOCUMENT },
    ]);
    expect(SAMPLE_RENT_CONTRACT_DOCUMENT).toEqual({ id: "rent_contract", label: "عقد الإيجار" });
    for (const product of SAMPLE_PRODUCTS.filter(item => item !== "rent")) {
      expect(get(product, "annualContractRent"), product).toBeUndefined();
      expect(sampleFieldSchema(product).requiredDocuments, product).toEqual([
        { id: "identity", label: "صورة الهوية الوطنية" },
      ]);
    }
  });
});

/**
 * ما يسجله الباحث في مرحلة المراجعة لا يُسأل عنه المتقدم. وكل حقيقة تقرؤها شروط القوالب (fact_boolean وdate_compare وappliesWhen)
 * لها حقل في برنامجها، عدا تاريخ بداية الحالة الصحية: لا يسأله البرنامج.
 */
describe("ما تقرؤه القواعد من حقول البرامج", () => {
  const NO_FIELD_FACTS = /^healthConditionStartDate$/;
  type Item = {
    id: string;
    evaluation?: { kind: string; factKey?: string; fromFact?: string; toFact?: string };
    appliesWhen?: unknown;
  };
  const predicateFacts = (predicate: unknown, out: string[] = []): string[] => {
    if (!predicate || typeof predicate !== "object") return out;
    const node = predicate as { factKey?: unknown; predicates?: unknown[]; predicate?: unknown };
    if (typeof node.factKey === "string") out.push(node.factKey);
    for (const child of node.predicates ?? []) predicateFacts(child, out);
    if (node.predicate) predicateFacts(node.predicate, out);
    return out;
  };
  const factsRead = (item: Item): string[] => [
    ...(item.evaluation?.kind === "fact_boolean" && item.evaluation.factKey
      ? [item.evaluation.factKey]
      : []),
    ...(item.evaluation?.kind === "date_compare"
      ? [item.evaluation.fromFact, item.evaluation.toFact].filter(
          (key): key is string => Boolean(key) && key !== "reference_date"
        )
      : []),
    ...predicateFacts(item.appliesWhen),
  ];

  it("كل حقيقة تقرؤها شروط الديون والترميم والعلاج والطوارئ لها حقل في برنامجها، والباقي معلن بلا حقل", () => {
    const covered = new Set<string>();
    for (const product of CONDITION_PROGRAMS) {
      const template = conditionProgramTemplates[product];
      const keys = new Set(SAMPLE_PACKS[product].fields.map(field => field.key));
      for (const item of [...template.conditions, ...template.controls] as Item[]) {
        for (const fact of factsRead(item)) {
          if (keys.has(fact)) {
            covered.add(fact);
            continue;
          }
          expect(fact, `${product}: «${item.id}» يقرأ ${fact} بلا حقل`).toMatch(NO_FIELD_FACTS);
        }
      }
    }
    expect([...covered].sort()).toEqual([
      "debtStartDate",
      "incidentInsurable",
      "insuranceValidAtIncident",
      "ownedPrimaryHome",
      "socialSecurityBeneficiary",
    ]);
  });

  it("حقائق الشروط التي يسجلها الباحث بمرحلة المراجعة نعم/لا، وغير إلزامية للتقديم، وفي قسم المراجعة", () => {
    const reviewKeys: Record<string, readonly string[]> = {
      debts: [],
      renovation: ["ownedPrimaryHome"],
      health: [],
      emergency: ["incidentInsurable", "insuranceValidAtIncident"],
    };
    for (const product of CONDITION_PROGRAMS) {
      const review = SAMPLE_PACKS[product].fields.filter(field => field.stage === "review");
      expect(
        review.map(field => field.key),
        product
      ).toEqual(reviewKeys[product]);
      for (const field of review) {
        expect(field.required, `${product}.${field.key}`).toBe(false);
        expect(field.sectionAr, `${product}.${field.key}`).toBe("ما يسجله الباحث بعد التحقق");
        expect(
          field.options?.map(option => option.id),
          `${product}.${field.key}`
        ).toEqual(YES_NO_IDS);
      }
    }
    const ownership = conditionProgramTemplates.renovation.conditions.find(
      item => item.id === "renovation.condition.owned_home"
    )!;
    expect(ownership.evaluation).toEqual({ kind: "fact_boolean", factKey: "ownedPrimaryHome" });
    const insurance = conditionProgramTemplates.emergency.conditions.find(
      item => item.id === "emergency.condition.insured"
    )!;
    expect(insurance).toMatchObject({
      appliesWhen: { op: "equals", factKey: "incidentInsurable", value: true },
      evaluation: { kind: "fact_boolean", factKey: "insuranceValidAtIncident" },
    });
  });

  it("مفاتيح قوالب النفقة والإيجار (الدخل والمعالون والعمر والملكية والصحة والتصويت) موجودة في الحزمة أو في مفاهيم القواعد", () => {
    const ruleOnly = SAMPLE_RULE_ONLY_CONCEPTS.map(concept => concept.key as string);
    const inAnyPack = (key: string) =>
      SAMPLE_PRODUCTS.some(name => SAMPLE_PACKS[name].fields.some(field => field.key === key));
    for (const product of ["nafaqa", "rent"] as const) {
      for (const factor of policyTemplatesV2[product].factors) {
        const key = (factor as { fieldId: string }).fieldId;
        expect(inAnyPack(key) || ruleOnly.includes(key), `${product}: عامل ${key}`).toBe(true);
      }
      for (const key of ["monthlyIncome", "dependents", "age"])
        expect(
          SAMPLE_PACKS[product].fields.some(field => field.key === key),
          `${product}.${key}`
        ).toBe(true);
    }
    expect(ruleOnly).toEqual(["committeeVote"]);
  });
});

describe("نموذج الحقول والقاموس الناتجان", () => {
  it("نموذج كل برنامج يجتاز مدقق البنية نفسه الذي تشغّله المنصة", () => {
    for (const product of SAMPLE_PRODUCTS) {
      const schema = sampleFieldSchema(product);
      expect(validateProgramFieldSchema(schema as unknown as ProgramFieldSchema), product).toEqual(
        []
      );
      expect(schema.fields.length).toBe(SAMPLE_PACKS[product].fields.length);
      for (const field of schema.fields) {
        expect(field.id).toBe(field.dictionaryKey);
        expect(field.sectionAr.length, `${product}.${field.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("مدخل createField لكل مفهوم صالح لتعريف القاموس، وبطاقته صريحة وخياراته كما في البرنامج", () => {
    for (const key of SAMPLE_ALL_CONCEPT_KEYS) {
      const input = sampleCreateFieldInput(key);
      expect(input.key).toBe(key);
      expect(input.name.length).toBeGreaterThanOrEqual(3);
      expect(input.description.length).toBeGreaterThanOrEqual(8);
      expect(input.card).toMatchObject({
        sensitivity: expect.stringMatching(/^(normal|personal|sensitive)$/),
        prefillable: expect.any(Boolean),
      });
      const kind =
        input.answerType === "money" || input.answerType === "integer"
          ? "numeric_band"
          : input.answerType === "single_choice"
            ? "select"
            : input.answerType === "multi_choice"
              ? "multi_select"
              : input.answerType === "date"
                ? "date_compare"
                : "control";
      const valueSchema =
        input.answerType === "money"
          ? { type: "decimal" as const, min: 0, precision: 2, currency: "SAR" }
          : "valueSchema" in input
            ? (input.valueSchema as { type: "integer" | "date" | "text"; min?: number })
            : null;
      expect(
        validateFieldDefinition({
          kind,
          answerType: input.answerType,
          options: "options" in input ? (input.options as never) : null,
          valueSchema,
        }),
        key
      ).toBeNull();
    }
  });

  it("النصوص التي يراها المتقدم والموظف بلغة العمل: بلا حروف لاتينية ولا رموز داخلية ولا فراغ", () => {
    const jargon = /[A-Za-z]|ق\d|W:|P:|§|\[م\d/;
    const cardParts = ["purposeAr", "sourceAr", "audienceAr", "correctionAr"] as const;
    const texts: Array<[string, string]> = [];
    for (const product of SAMPLE_PRODUCTS) {
      const schema = sampleFieldSchema(product);
      for (const field of schema.fields) {
        texts.push(
          [`${product}.${field.id}`, field.label],
          [`${product}.${field.id} القسم`, field.sectionAr]
        );
        for (const option of field.options ?? [])
          texts.push([`${product}.${field.id} الخيار ${option.id}`, option.labelAr]);
      }
      for (const document of schema.requiredDocuments)
        texts.push([`${product} المستند ${document.id}`, document.label]);
    }
    for (const key of SAMPLE_ALL_CONCEPT_KEYS) {
      const input = sampleCreateFieldInput(key);
      texts.push([`${key} الاسم`, input.name], [`${key} الوصف`, input.description]);
      for (const option of "options" in input ? (input.options ?? []) : [])
        texts.push([`${key} الخيار ${option.id}`, option.labelAr]);
      for (const part of cardParts) texts.push([`${key} ${part}`, input.card[part] ?? ""]);
    }
    for (const concept of SAMPLE_RULE_ONLY_CONCEPTS) {
      texts.push(
        [`${concept.key} الاسم`, concept.name],
        [`${concept.key} الوصف`, concept.description]
      );
      for (const part of cardParts) texts.push([`${concept.key} ${part}`, concept.card[part]]);
    }
    for (const [where, text] of texts) {
      expect(text.trim(), where).not.toBe("");
      expect(text, where).not.toMatch(jargon);
    }
  });
});

describe("إجابات التجربة", () => {
  it("تجتاز تطبيع الخادم على نموذج كل برنامج بلا أي خلل، وبيانات الحالة تغلب، ولا رقم هوية مشترك", () => {
    for (const [index, product] of SAMPLE_PRODUCTS.entries()) {
      const normalized = normalizeAnswers(
        sampleFieldSchema(product) as unknown as ProgramFieldSchema,
        completeSampleAnswers(product, { nationalId: `10000000${10 + index}` }),
        new Date()
      );
      expect(normalized.issues, product).toEqual([]);
      expect(completeSampleAnswers(product, { monthlyIncome: 123 }).monthlyIncome).toBe(123);
      expect(Object.keys(SAMPLE_DEMO_ANSWERS[product]), product).not.toContain("nationalId");
    }
  });

  it("تُكمل كل حقل إلزامي للمتقدم (عدا رقم الهوية)، ولا تُكمل حقول المراجعة ولا الحقول الاختيارية", () => {
    for (const product of SAMPLE_PRODUCTS) {
      const answers = SAMPLE_DEMO_ANSWERS[product];
      for (const field of SAMPLE_PACKS[product].fields) {
        if (field.key === "nationalId") continue;
        const hidden = field.showWhen !== undefined && answers.debtRepaymentStatus === "no_debt";
        if (field.stage === "applicant" && field.required && !hidden)
          expect(Object.keys(answers), `${product}.${field.key}`).toContain(field.key);
        if (field.stage === "review" || !field.required)
          expect(Object.keys(answers), `${product}.${field.key}`).not.toContain(field.key);
      }
    }
  });

  it("قيم الاختيار في الإجابات من خيارات الحقل نفسه", () => {
    for (const product of SAMPLE_PRODUCTS) {
      for (const field of SAMPLE_PACKS[product].fields) {
        const value = SAMPLE_DEMO_ANSWERS[product][field.key];
        if (value === undefined || !field.options) continue;
        const ids = field.options.map(option => option.id);
        const chosen = Array.isArray(value)
          ? value.map(item =>
              typeof item === "object" && item ? (item as { id: string }).id : String(item)
            )
          : [String(value)];
        for (const id of chosen) expect(ids, `${product}.${field.key}`).toContain(id);
      }
    }
  });
});

/**
 * أثر الحقول على ما تقرؤه الشروط: socialSecurityBeneficiary هو حقيقة شرط الضمان الاجتماعي (غير ملزم)، وdebtStartDate حقيقة عمر الدين في الديون.
 * إجابة المتقدم تصير «إقرارًا» تقرؤه الشروط بدل «غير معروف»، ويبقى الدليل غير كافٍ حتى يثبته الباحث. وقالبا النفقة والإيجار لا يتغيران.
 */
describe("أثر حقول البرامج على ما تقرؤه الشروط", () => {
  const context = {
    referenceDate: new Date("2026-10-20T00:00:00Z"),
    evaluationDate: new Date("2026-10-20T00:00:00Z"),
    judgments: [],
  };
  const conditionsOf = (rule: unknown, data: Record<string, unknown>) =>
    evaluateV2(rule as never, data, "review", context as never).outputs.conditions.map(item => ({
      id: item.id,
      truth: item.truth,
      evidence: item.evidence,
      effect: item.effect as unknown as string,
    }));
  const answered = (product: SampleProduct) =>
    normalizeAnswers(
      sampleFieldSchema(product) as unknown as ProgramFieldSchema,
      SAMPLE_DEMO_ANSWERS[product] as Record<string, unknown>,
      new Date()
    ).data;

  it("قالبا النفقة والإيجار بلا أي تغيير في المخرجات (النقاط والمبلغ والتصنيف) بإضافة إجابات الحقول", () => {
    for (const product of ["nafaqa", "rent"] as const) {
      const base = {
        monthlyIncome: 3400,
        dependents: 5,
        age: 45,
        housingOwnership: "rent",
        healthStatus: "healthy",
      };
      const before = evaluateV2(policyTemplatesV2[product] as never, base, "review");
      const after = evaluateV2(
        policyTemplatesV2[product] as never,
        { ...answered(product), ...base },
        "review"
      );
      expect(after.outputs, product).toEqual(before.outputs);
      expect(after.totalScore, product).toBe(before.totalScore);
    }
  });

  it("الفروق الوحيدة في الشروط: الضمان الاجتماعي في الأربعة وعمر الدين في الديون، من «غير معروف» إلى قراءة الإقرار، والدليل غير كافٍ", () => {
    for (const product of CONDITION_PROGRAMS) {
      const before = conditionsOf(conditionProgramTemplates[product], {});
      const after = conditionsOf(conditionProgramTemplates[product], answered(product));
      const changed = after
        .filter((item, index) => JSON.stringify(item) !== JSON.stringify(before[index]))
        .map(item => item.id);
      expect(changed, product).toEqual(
        product === "debts"
          ? ["debts.condition.standing.age", "debts.condition.social_security"]
          : [`${product}.condition.social_security`]
      );
      const socialSecurity = (list: typeof after) =>
        list.find(item => item.id === `${product}.condition.social_security`)!;
      expect(socialSecurity(before)).toMatchObject({
        truth: "unknown",
        evidence: "insufficient",
        effect: "refer",
      });
      expect(socialSecurity(after)).toMatchObject({
        truth: "false",
        evidence: "insufficient",
        effect: "inform",
      });
      if (product === "debts") {
        const age = (list: typeof after) =>
          list.find(item => item.id === "debts.condition.standing.age")!;
        expect(age(before)).toMatchObject({ truth: "unknown", effect: "request_evidence" });
        expect(age(after)).toMatchObject({
          truth: "partial",
          evidence: "insufficient",
          effect: "inform",
        });
      }
    }
  });

  it("الاستفادة السابقة من الجهة لا تغيّر أي شرط: النتائج واحدة بوجود الحقل وبغيابه", () => {
    for (const product of CONDITION_PROGRAMS) {
      const withPrior = conditionsOf(conditionProgramTemplates[product], {
        priorOrgBenefits: ["monthly_support", "rent_support"],
      });
      const without = conditionsOf(conditionProgramTemplates[product], {});
      expect(withPrior, product).toEqual(without);
    }
  });
});
