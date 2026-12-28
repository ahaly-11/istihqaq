/** اقتراحات الإقرارات وقاعدة الإحلال بلا قاعدة بيانات. */
import { describe, expect, it } from "vitest";
import { declarationCandidatesFor, declarationProposalsFor } from "./declarations";
import { supersessionIssue } from "./caseworkValidation";

const field = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  dictionaryKey: id,
  label: id,
  stage: "applicant",
  required: false,
  answerType: "text",
  ...extra,
});
const def = (key: string, card: unknown) => [key, { key, name: `مفهوم ${key}`, card }] as const;

describe("declarationProposalsFor", () => {
  const fieldSchema = {
    traceabilityVersion: 1,
    requiredDocuments: [],
    fields: [
      field("a"),
      field("b"),
      field("c", { answerType: "single_choice", options: [{ id: "rent", labelAr: "إيجار" }] }),
      field("rows", { answerType: "repeating", itemFields: [] }),
      field("flag", { answerType: "single_choice", options: [{ id: "yes", labelAr: "نعم" }] }),
    ],
  };
  const definitions = new Map([
    def("a", { sensitivity: "normal" }),
    def("b", null),
    def("c", { sensitivity: "normal" }),
    def("rows", { sensitivity: "normal" }),
    def("flag", {}),
  ]);
  const base = {
    fieldSchema,
    applicantData: { a: "x", b: "secret", c: "rent", rows: [{ k: 1 }], flag: "yes" },
    definitions,
    takenFieldKeys: new Set<string>(),
  };

  it("المقنَّع بلا بطاقة أو بلا sensitivity=normal، والمفتوح بـ normal وحده، وتسمية الخيار لا معرّفه، والصفوف المتكررة لا تُقترح", () => {
    const proposals = declarationProposalsFor(base);
    expect(proposals.map(item => item.fieldKey)).toEqual(["a", "b", "c", "flag"]);
    expect(proposals[0]).toMatchObject({ masked: false, value: "x", valueAr: "x" });
    expect(proposals[1]).toMatchObject({ masked: true, value: null, valueAr: null });
    expect(proposals[2]).toMatchObject({ masked: false, value: "rent", valueAr: "إيجار" });
    expect(proposals[3]).toMatchObject({ masked: true, value: null });
  });

  it("المفاتيح المأخوذة والقيم الفارغة وغير المعروفة وغير المنطبقة والمفاتيح الغائبة من البيانات تُستبعد", () => {
    const some = declarationProposalsFor({
      ...base,
      takenFieldKeys: new Set(["a"]),
      applicantData: { a: "x", b: "", c: "unknown", flag: "not_applicable" },
    });
    expect(some).toEqual([]);
    expect(
      declarationProposalsFor({ ...base, applicantData: { a: 0, b: false } }).map(
        item => item.fieldKey
      )
    ).toEqual(["a", "b"]);
  });
});

describe("declarationProposalsFor: تطابق القيمة المتبناة مع المقترحة", () => {
  const definitions = new Map([
    def("k", { sensitivity: "normal" }),
    def("income", { sensitivity: "normal" }),
  ]);
  const run = (fields: unknown[], applicantData: Record<string, unknown>) =>
    declarationCandidatesFor({
      fieldSchema: { traceabilityVersion: 1, requiredDocuments: [], fields },
      applicantData,
      definitions,
      takenFieldKeys: new Set<string>(),
    });

  it("حقل معرّفه يخالف مفتاح قاموسه لا يُقترح ما لم تطابق applicantData[مفتاح القاموس] قيمته (ما يقرؤه المقيّم)", () => {
    const alias = field("incomeField", { dictionaryKey: "income", answerType: "money" });
    expect(run([alias], { incomeField: 5 })).toEqual([]);
    expect(run([alias], { incomeField: 5, income: 6 })).toEqual([]);
    expect(run([alias], { incomeField: 5, income: 5 }).map(item => item.proposal.fieldKey)).toEqual(
      ["income"]
    );
    expect(
      run([field("income", { answerType: "money" })], { income: 5 }).map(
        item => item.proposal.fieldKey
      )
    ).toEqual(["income"]);
  });

  it("المفتاح المشترك: القيمة المتبناة هي قيمة الحقل الذي ولّد الاقتراح لا حقلًا مخفيًا أو مراجعة سبقه (ولو مقنَّعًا)", () => {
    const early = field("early", {
      dictionaryKey: "k",
      showWhen: { op: "equals", field: "gate", value: "on" },
    });
    const review = field("rev", { dictionaryKey: "k", stage: "review" });
    const real = field("k");
    const data = { gate: "off", early: "not_applicable", rev: "reviewer", k: "real" };
    const [picked] = run([field("gate"), early, review, real], data);
    expect(picked.proposal).toMatchObject({ fieldKey: "k", value: "real" });
    expect(picked.raw).toBe("real");
    const masked = declarationCandidatesFor({
      fieldSchema: { traceabilityVersion: 1, requiredDocuments: [], fields: [early, review, real] },
      applicantData: data,
      definitions: new Map([def("k", null)]),
      takenFieldKeys: new Set<string>(),
    });
    expect(masked[0].proposal).toMatchObject({ masked: true, value: null });
    expect(masked[0].raw).toBe("real");
  });
});

describe("supersessionIssue", () => {
  const official = { fieldKey: "k", sourceKind: "official_source" as const };
  const declared = { fieldKey: "k", sourceKind: "declaration" as const };
  it("مفتاح آخر مرفوض، والرتبة الأعلى أو المساوية تمر، والأدنى تلزمها changeKind ومبرر", () => {
    expect(
      supersessionIssue({ superseded: declared, fieldKey: "other", sourceKind: "official_source" })
    ).not.toBeNull();
    expect(
      supersessionIssue({ superseded: declared, fieldKey: "k", sourceKind: "document" })
    ).toBeNull();
    expect(
      supersessionIssue({ superseded: declared, fieldKey: "k", sourceKind: "declaration" })
    ).toBeNull();
    expect(
      supersessionIssue({ superseded: official, fieldKey: "k", sourceKind: "declaration" })
    ).not.toBeNull();
    expect(
      supersessionIssue({
        superseded: official,
        fieldKey: "k",
        sourceKind: null,
        changeKind: "correction",
      })
    ).not.toBeNull();
    expect(
      supersessionIssue({
        superseded: official,
        fieldKey: "k",
        sourceKind: null,
        changeKind: "correction",
        changeRationale: "مبرر كافٍ للتصحيح",
      })
    ).toBeNull();
    // بلا مصدر يستبدل إقرارًا: أدنى منه فيلزمه سبب.
    expect(supersessionIssue({ superseded: declared, fieldKey: "k" })).not.toBeNull();
    expect(
      supersessionIssue({ superseded: { fieldKey: "k", sourceKind: null }, fieldKey: "k" })
    ).toBeNull();
  });
});
