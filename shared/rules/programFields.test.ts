import { describe, expect, it } from "vitest";
import { FIELD_DEFINITION_KINDS } from "../workflow/versioning";
import { otherTextKey } from "./dictionaryV2";
import {
  ANSWER_TYPES,
  ANSWER_TYPE_FALLBACK,
  NOT_APPLICABLE_ANSWER,
  UNKNOWN_ANSWER,
  applicantDataToForm,
  fallbackAnswerType,
  formToApplicantData,
  isCardExpired,
  isMasked,
  isPrefillable,
  isVisible,
  normalizeAnswers,
  parseArabicNumber,
  validateProgramFieldSchema,
  visibilityOf,
  type ProgramField,
  type ProgramFieldSchema,
} from "./programFields";

const AT = new Date("2026-10-20T00:00:00Z");
const f = (over: Partial<ProgramField> & { id: string }): ProgramField => ({
  dictionaryKey: over.id,
  label: over.id,
  stage: "applicant",
  required: false,
  ...over,
});
const schema = (fields: ProgramField[]): ProgramFieldSchema => ({
  traceabilityVersion: 1,
  fields,
  requiredDocuments: [],
});
const norm = (fields: ProgramField[], data: Record<string, unknown>) =>
  normalizeAnswers(schema(fields), data, AT);

describe("parseArabicNumber", () => {
  it("reads Latin, Arabic-Indic and Eastern Arabic-Indic digits", () => {
    expect(parseArabicNumber("123")).toBe(123);
    expect(parseArabicNumber("١٢٣")).toBe(123);
    expect(parseArabicNumber("۱۲۳")).toBe(123);
  });
  it("handles separators", () => {
    expect(parseArabicNumber("١٬٢٣٤٫٥")).toBe(1234.5);
    expect(parseArabicNumber("1,234.50")).toBe(1234.5);
    expect(parseArabicNumber("١٢٬٠٠٠")).toBe(12000);
    expect(parseArabicNumber(" 5000 ")).toBe(5000);
    expect(parseArabicNumber("1,234")).toBe(1234);
  });
  it("blank is null, distinct from zero", () => {
    expect(parseArabicNumber("")).toBeNull();
    expect(parseArabicNumber("   ")).toBeNull();
    expect(parseArabicNumber("٠")).toBe(0);
    expect(parseArabicNumber("0")).toBe(0);
  });
  it("garbage is null, never NaN", () => {
    expect(parseArabicNumber("abc")).toBeNull();
    expect(parseArabicNumber("1.2.3")).toBeNull();
  });
});

describe("normalizeAnswers per type round trip", () => {
  const fields = [
    f({ id: "name", answerType: "text", maxLength: 10 }),
    f({ id: "kids", answerType: "integer", max: 20 }),
    f({ id: "rent", answerType: "money" }),
    f({ id: "share", answerType: "percent" }),
    f({ id: "born", answerType: "date" }),
    f({
      id: "housing",
      answerType: "single_choice",
      options: [
        { id: "own", labelAr: "ملك" },
        { id: "rent", labelAr: "إيجار" },
      ],
    }),
    f({
      id: "assets",
      answerType: "multi_choice",
      options: [
        { id: "car", labelAr: "سيارة", countable: true },
        { id: "land", labelAr: "أرض" },
      ],
    }),
    f({
      id: "members",
      answerType: "repeating",
      maxItems: 3,
      itemFields: [
        f({ id: "mname", answerType: "text" }),
        f({ id: "mage", answerType: "integer" }),
      ],
    }),
  ];
  const data = {
    name: "أحمد",
    kids: 3,
    rent: 1500.5,
    share: 40,
    born: "1990-02-28",
    housing: "rent",
    assets: [{ id: "car", count: 2 }, { id: "land" }],
    members: [{ mname: "سارة", mage: 9 }],
  };
  it("keeps valid values unchanged", () => {
    const r = norm(fields, data);
    expect(r.issues).toEqual([]);
    expect(r.data).toEqual(data);
  });
  it("is idempotent and survives the form round trip", () => {
    const first = norm(fields, data).data;
    expect(norm(fields, first).data).toEqual(first);
    const form = applicantDataToForm(fields, first);
    expect(Object.values(form).every(v => typeof v === "string")).toBe(true);
    expect(norm(fields, formToApplicantData(fields, form)).data).toEqual(first);
  });
  it("accepts Arabic digits in numeric strings", () => {
    const r = norm(fields, { ...data, kids: "٣", rent: "١٬٥٠٠٫٥", share: "۴۰" });
    expect(r.issues).toEqual([]);
    expect(r.data.kids).toBe(3);
    expect(r.data.rent).toBe(1500.5);
    expect(r.data.share).toBe(40);
  });
  it("rejects bad types and bounds", () => {
    const codes = (d: Record<string, unknown>) =>
      norm(fields, d).issues.map(i => `${i.fieldId}:${i.code}`);
    expect(codes({ kids: 2.5 })).toContain("kids:invalid_type");
    expect(codes({ kids: 21 })).toContain("kids:out_of_range");
    expect(codes({ share: 101 })).toContain("share:out_of_range");
    expect(codes({ rent: -1 })).toContain("rent:out_of_range");
    expect(codes({ rent: 1.234 })).toContain("rent:invalid_precision");
    expect(codes({ born: "2026-02-30" })).toContain("born:invalid_type");
    expect(codes({ name: "x".repeat(11) })).toContain("name:out_of_range");
    expect(codes({ housing: "castle" })).toContain("housing:option_undeclared");
    expect(codes({ assets: [{ id: "boat" }] })).toContain("assets:option_undeclared");
  });
});

describe("distinct readings", () => {
  const fields = [
    f({ id: "debt", answerType: "money" }),
    f({
      id: "owns",
      answerType: "single_choice",
      options: [
        { id: "yes", labelAr: "نعم" },
        { id: "no", labelAr: "لا" },
      ],
    }),
    f({ id: "kids", answerType: "integer", required: true }),
  ];
  it("0, blank, 'no', unknown stay distinct", () => {
    const zero = norm(fields, { debt: 0, owns: "no", kids: 1 });
    expect(zero.data.debt).toBe(0);
    expect(zero.data.owns).toBe("no");
    const blank = norm(fields, { debt: "", owns: "", kids: 1 });
    expect("debt" in blank.data).toBe(false);
    expect("owns" in blank.data).toBe(false);
    const unknown = norm(fields, { debt: UNKNOWN_ANSWER, owns: UNKNOWN_ANSWER, kids: 1 });
    expect(unknown.issues).toEqual([]);
    expect(unknown.data.debt).toBe(UNKNOWN_ANSWER);
    expect(unknown.data.owns).toBe(UNKNOWN_ANSWER);
    const readings = new Set([
      JSON.stringify(zero.data.debt),
      JSON.stringify(blank.data.debt),
      JSON.stringify(unknown.data.debt),
    ]);
    expect(readings.size).toBe(3);
  });
  it("unknown is refused for a required field", () => {
    const r = norm(fields, { kids: UNKNOWN_ANSWER });
    expect(r.issues.map(i => i.code)).toContain("required_missing");
  });
  it("unknown is refused for text and date", () => {
    const r = norm([f({ id: "t", answerType: "text" }), f({ id: "d", answerType: "date" })], {
      t: "ok",
      d: UNKNOWN_ANSWER,
    });
    expect(r.issues.map(i => i.fieldId)).toEqual(["d"]);
  });
  it("required zero is an answer, blank is missing", () => {
    expect(norm(fields, { kids: 0 }).issues).toEqual([]);
    expect(norm(fields, { kids: "" }).issues.map(i => i.code)).toEqual(["required_missing"]);
  });
});

describe("showWhen", () => {
  const fields = [
    f({
      id: "owns",
      answerType: "single_choice",
      options: [
        { id: "yes", labelAr: "نعم" },
        { id: "no", labelAr: "لا" },
      ],
    }),
    f({
      id: "value",
      answerType: "money",
      required: true,
      showWhen: { op: "equals", field: "owns", value: "yes" },
    }),
  ];
  it("hidden required field is not required and is marked not_applicable", () => {
    const r = norm(fields, { owns: "no", value: 5000 });
    expect(r.issues).toEqual([]);
    expect(r.data.value).toBe(NOT_APPLICABLE_ANSWER);
    // gate unanswered: applicability undecided, so no marker (see review fixes 1)
    expect("value" in norm(fields, {}).data).toBe(false);
  });
  it("visible required field is required", () => {
    expect(norm(fields, { owns: "yes" }).issues.map(i => i.code)).toEqual(["required_missing"]);
    expect(norm(fields, { owns: "yes", value: 10 }).data.value).toBe(10);
  });
  it("isVisible supports equals/in/all/any/not", () => {
    const d = { a: "x", n: 3 };
    expect(isVisible(f({ id: "z" }), d)).toBe(true);
    expect(
      isVisible(f({ id: "z", showWhen: { op: "in", field: "a", values: ["x", "y"] } }), d)
    ).toBe(true);
    expect(isVisible(f({ id: "z", showWhen: { op: "equals", field: "n", value: 3 } }), d)).toBe(
      true
    );
    expect(
      isVisible(
        f({
          id: "z",
          showWhen: { op: "not", predicate: { op: "equals", field: "a", value: "x" } },
        }),
        d
      )
    ).toBe(false);
    expect(
      isVisible(
        f({
          id: "z",
          showWhen: {
            op: "all",
            predicates: [
              { op: "equals", field: "a", value: "x" },
              { op: "equals", field: "n", value: 4 },
            ],
          },
        }),
        d
      )
    ).toBe(false);
    expect(
      isVisible(
        f({
          id: "z",
          showWhen: {
            op: "any",
            predicates: [
              { op: "equals", field: "a", value: "q" },
              { op: "equals", field: "n", value: 3 },
            ],
          },
        }),
        d
      )
    ).toBe(true);
  });
  it("a stale hidden-field value does not show its dependents", () => {
    const chain = [
      f({
        id: "a",
        answerType: "single_choice",
        options: [
          { id: "yes", labelAr: "." },
          { id: "no", labelAr: "." },
        ],
      }),
      f({
        id: "b",
        answerType: "single_choice",
        options: [{ id: "yes", labelAr: "." }],
        showWhen: { op: "equals", field: "a", value: "yes" },
      }),
      f({ id: "c", answerType: "integer", showWhen: { op: "equals", field: "b", value: "yes" } }),
    ];
    const r = norm(chain, { a: "no", b: "yes", c: 4 });
    expect(r.data).toEqual({ a: "no", b: NOT_APPLICABLE_ANSWER, c: NOT_APPLICABLE_ANSWER });
  });
  it("forward and unknown references are rejected by the schema validator", () => {
    const forward = schema([
      f({
        id: "late",
        answerType: "integer",
        showWhen: { op: "equals", field: "early", value: 1 },
      }),
      f({ id: "early", answerType: "integer" }),
    ]);
    expect(validateProgramFieldSchema(forward).map(i => i.code)).toContain(
      "show_when_forward_reference"
    );
    const self = schema([
      f({ id: "x", answerType: "integer", showWhen: { op: "equals", field: "x", value: 1 } }),
    ]);
    expect(validateProgramFieldSchema(self).map(i => i.code)).toContain(
      "show_when_forward_reference"
    );
    const unknownRef = schema([
      f({ id: "x", answerType: "integer", showWhen: { op: "equals", field: "nope", value: 1 } }),
    ]);
    expect(validateProgramFieldSchema(unknownRef).map(i => i.code)).toContain(
      "show_when_unknown_field"
    );
    const reviewRef = schema([
      f({ id: "r", stage: "review", answerType: "integer" }),
      f({ id: "x", answerType: "integer", showWhen: { op: "equals", field: "r", value: 1 } }),
    ]);
    expect(validateProgramFieldSchema(reviewRef).map(i => i.code)).toContain(
      "show_when_non_applicant_field"
    );
    const ok = schema([
      f({ id: "a", answerType: "integer" }),
      f({
        id: "b",
        answerType: "integer",
        showWhen: { op: "not", predicate: { op: "equals", field: "a", value: 1 } },
      }),
    ]);
    expect(validateProgramFieldSchema(ok)).toEqual([]);
  });
});

describe("undeclared keys", () => {
  const fields = [
    f({
      id: "housing",
      answerType: "single_choice",
      options: [
        { id: "other", labelAr: "أخرى", isOther: true },
        { id: "own", labelAr: "ملك" },
      ],
    }),
    f({ id: "secret", stage: "review", answerType: "text" }),
    f({
      id: "later",
      answerType: "text",
      showWhen: { op: "equals", field: "housing", value: "own" },
    }),
  ];
  it("drops undeclared and non-applicant keys, keeps otherText", () => {
    const r = norm(fields, {
      housing: "other",
      [otherTextKey("housing")]: "  مزرعة ",
      secret: "x",
      __proto__x: 1,
      evil: { a: 1 },
      [otherTextKey("secret")]: "no",
    });
    expect(r.data[otherTextKey("housing")]).toBe("مزرعة");
    expect("secret" in r.data).toBe(false);
    expect("evil" in r.data).toBe(false);
    expect("__proto__x" in r.data).toBe(false);
    expect(otherTextKey("secret") in r.data).toBe(false);
  });
  it("drops otherText of a hidden field and non-string otherText", () => {
    expect(
      norm(fields, { housing: "own", later: "x", [otherTextKey("later")]: "n" }).data[
        otherTextKey("later")
      ]
    ).toBeUndefined();
    expect(
      otherTextKey("housing") in
        norm(fields, { housing: "other", [otherTextKey("housing")]: 5 }).data
    ).toBe(false);
  });
});

describe("size and depth caps", () => {
  const fields = [f({ id: "name", answerType: "text" })];
  it("refuses over-large input before processing", () => {
    const r = norm(fields, { name: "a", junk: "x".repeat(200_000) });
    expect(r.issues.map(i => i.code)).toEqual(["input_too_large"]);
    expect(r.data).toEqual({});
  });
  it("refuses over-deep input", () => {
    let deep: unknown = "v";
    for (let i = 0; i < 40; i++) deep = { n: deep };
    const r = norm(fields, { name: "a", deep });
    expect(r.issues.map(i => i.code)).toEqual(["input_too_deep"]);
    expect(r.data).toEqual({});
  });
  it("refuses cyclic input without throwing", () => {
    const cyc: Record<string, unknown> = { name: "a" };
    cyc.self = cyc;
    expect(norm(fields, cyc).issues.map(i => i.code)).toContain("input_too_deep");
  });
});

describe("multi_choice and repeating", () => {
  const fields = [
    f({
      id: "assets",
      answerType: "multi_choice",
      options: [
        { id: "car", labelAr: "سيارة", countable: true },
        { id: "land", labelAr: "أرض" },
      ],
      max: 5,
    }),
    f({
      id: "members",
      answerType: "repeating",
      maxItems: 2,
      itemFields: [f({ id: "mage", answerType: "integer", required: true })],
    }),
  ];
  it("counts only on countable options, as bounded integers", () => {
    const codes = (v: unknown) => norm(fields, { assets: v }).issues.map(i => i.code);
    expect(codes([{ id: "land", count: 2 }])).toContain("invalid_type");
    expect(codes([{ id: "car", count: 0 }])).toContain("out_of_range");
    expect(codes([{ id: "car", count: 6 }])).toContain("out_of_range");
    expect(codes([{ id: "car", count: 1.5 }])).toContain("invalid_type");
    expect(codes([{ id: "car" }, { id: "car" }])).toContain("duplicate_option");
    expect(norm(fields, { assets: [{ id: "car", count: "٢" }] }).data.assets).toEqual([
      { id: "car", count: 2 },
    ]);
  });
  it("accepts plain id strings and normalizes them", () => {
    expect(norm(fields, { assets: ["land"] }).data.assets).toEqual([{ id: "land" }]);
  });
  it("enforces maxItems and item rules", () => {
    expect(
      norm(fields, { members: [{ mage: 1 }, { mage: 2 }, { mage: 3 }] }).issues.map(i => i.code)
    ).toContain("too_many_items");
    const r = norm(fields, { members: [{ mage: 1 }, {}] });
    expect(r.issues.map(i => i.fieldId)).toEqual(["members[1]"]);
    expect(norm(fields, { members: [{ mage: "٧", junk: 1 }] }).data.members).toEqual([{ mage: 7 }]);
  });
  it("never allows maxItems above 20", () => {
    const big = [
      f({
        id: "m",
        answerType: "repeating",
        maxItems: 99,
        itemFields: [f({ id: "a", answerType: "integer" })],
      }),
    ];
    expect(validateProgramFieldSchema(schema(big)).map(i => i.code)).toContain("max_items_invalid");
    expect(norm(big, { m: [{ a: 1 }] }).issues.map(i => i.code)).toEqual(["schema_invalid"]);
    const capped = [
      f({
        id: "m",
        answerType: "repeating",
        maxItems: 20,
        itemFields: [f({ id: "a", answerType: "integer" })],
      }),
    ];
    const items = Array.from({ length: 21 }, () => ({ a: 1 }));
    expect(norm(capped, { m: items }).issues.map(i => i.code)).toContain("too_many_items");
  });
  it("rejects non-scalar item fields", () => {
    const bad = [
      f({
        id: "m",
        answerType: "repeating",
        itemFields: [f({ id: "x", answerType: "multi_choice" })],
      }),
    ];
    expect(validateProgramFieldSchema(schema(bad)).map(i => i.code)).toContain(
      "item_field_not_scalar"
    );
  });
});

describe("derived and attachment", () => {
  it("structural count derivation is computed server-side; client value ignored", () => {
    const fields = [
      f({
        id: "members",
        answerType: "repeating",
        itemFields: [f({ id: "a", answerType: "integer" })],
      }),
      f({ id: "n", answerType: "derived", derive: { op: "items_count", fromField: "members" } }),
    ];
    expect(norm(fields, { members: [{ a: 1 }, { a: 2 }], n: 99 }).data.n).toBe(2);
    expect(norm(fields, { n: 99 }).data.n).toBeNull();
  });
  it("age derivation without an explicit decided calendar and reference stays null", () => {
    const fields = [
      f({ id: "born", answerType: "date" }),
      f({
        id: "age",
        answerType: "derived",
        derive: {
          op: "age_completed_years",
          fromField: "born",
          calendar: "undecided",
          referenceDate: null,
        },
      }),
    ];
    expect(norm(fields, { born: "1990-01-01" }).data.age).toBeNull();
  });
  it("schemas cannot hide a fixed submission-date reference or an includes_option link", () => {
    const bad = schema([
      f({ id: "born", answerType: "date" }),
      f({
        id: "age",
        answerType: "derived",
        derive: {
          op: "age_completed_years",
          fromField: "born",
          calendar: "gregorian",
          reference: "submission_date",
        } as never,
      }),
      f({
        id: "pf",
        answerType: "derived",
        derive: { op: "includes_option", fromField: "born", optionId: "x" } as never,
      }),
    ]);
    expect(
      validateProgramFieldSchema(bad).filter(i => i.code === "derivation_invalid").length
    ).toBe(2);
  });
  it("attachment is not stored in applicantData", () => {
    const fields = [
      f({ id: "doc", answerType: "attachment", documentType: "id_card", required: true }),
    ];
    const r = norm(fields, { doc: "file.pdf" });
    expect(r.data).toEqual({});
    expect(r.issues).toEqual([]);
  });
});

describe("card fail-closed", () => {
  it("null or empty card is not prefillable and is masked", () => {
    for (const card of [
      null,
      undefined,
      {},
      { prefillable: true },
      { sensitivity: "normal" as const },
    ]) {
      expect(isPrefillable(card)).toBe(false);
    }
    expect(isMasked(null)).toBe(true);
    expect(isMasked({ prefillable: true })).toBe(true);
    expect(isMasked({ sensitivity: "personal" })).toBe(true);
    expect(isMasked({ sensitivity: "normal" })).toBe(false);
  });
  it("prefillable only when explicit and normal", () => {
    expect(isPrefillable({ prefillable: true, sensitivity: "normal" })).toBe(true);
    expect(isPrefillable({ prefillable: true, sensitivity: "sensitive" })).toBe(false);
    expect(isPrefillable({ prefillable: false, sensitivity: "normal" })).toBe(false);
  });
  it("validityDays expires old values", () => {
    const now = new Date("2026-10-20T00:00:00Z");
    expect(isCardExpired({ validityDays: 30 }, new Date("2026-09-01T00:00:00Z"), now)).toBe(true);
    expect(isCardExpired({ validityDays: 30 }, new Date("2026-10-10T00:00:00Z"), now)).toBe(false);
    expect(isCardExpired({ validityDays: null }, new Date("2020-01-01T00:00:00Z"), now)).toBe(
      false
    );
    expect(isCardExpired(null, new Date("2020-01-01T00:00:00Z"), now)).toBe(false);
  });
});

describe("answer type fallback for the 8 field kinds", () => {
  it("ANSWER_TYPES lists the ten types", () => {
    expect([...ANSWER_TYPES]).toEqual([
      "text",
      "integer",
      "money",
      "percent",
      "date",
      "single_choice",
      "multi_choice",
      "repeating",
      "attachment",
      "derived",
    ]);
  });
  it("is total over FIELD_DEFINITION_KINDS", () => {
    for (const kind of FIELD_DEFINITION_KINDS) expect(kind in ANSWER_TYPE_FALLBACK).toBe(true);
    expect(Object.keys(ANSWER_TYPE_FALLBACK).sort()).toEqual([...FIELD_DEFINITION_KINDS].sort());
  });
  it("maps per ruling 9", () => {
    expect(fallbackAnswerType("numeric_band", null)).toEqual({
      answerType: "integer",
      intake: true,
    });
    expect(fallbackAnswerType("numeric_band", { currency: "SAR" })).toEqual({
      answerType: "money",
      intake: true,
    });
    expect(fallbackAnswerType("select", null).answerType).toBe("single_choice");
    expect(fallbackAnswerType("multi_select", null).answerType).toBe("multi_choice");
    expect(fallbackAnswerType("date_compare", null).answerType).toBe("date");
    expect(fallbackAnswerType("derived", null).answerType).toBe("derived");
    for (const kind of ["condition", "control", "human_judgment"] as const) {
      expect(fallbackAnswerType(kind, null)).toEqual({ answerType: null, intake: false });
    }
  });
});

describe("review fixes", () => {
  const yesNo = [
    { id: "yes", labelAr: "نعم" },
    { id: "no", labelAr: "لا" },
  ];
  const codes = (fields: ProgramField[], d: Record<string, unknown>) =>
    norm(fields, d).issues.map(i => `${i.fieldId}:${i.code}`);
  const schemaCodes = (fields: ProgramField[]) =>
    validateProgramFieldSchema(schema(fields)).map(i => i.code);

  it("1: parseArabicNumber fails closed on ambiguous grouping", () => {
    for (const bad of [
      "1,5",
      "12,50",
      "1 5",
      "٣،٥",
      "١٢،٠٠٠",
      "5 000",
      "1,2345",
      "1234,567",
      ",5",
      "1,,234",
    ])
      expect(parseArabicNumber(bad), bad).toBeNull();
    expect(parseArabicNumber("1,234")).toBe(1234);
    expect(parseArabicNumber("١٬٢٣٤٫٥")).toBe(1234.5);
    expect(parseArabicNumber("  42  ")).toBe(42);
    expect(parseArabicNumber("-1,234,567.5")).toBe(-1234567.5);
  });
  it("1: money '1,5' is invalid_type, not 15; whitespace-only is blank", () => {
    expect(codes([f({ id: "m", answerType: "money" })], { m: "1,5" })).toEqual(["m:invalid_type"]);
    expect(
      norm([f({ id: "m", answerType: "money", required: true })], { m: "   " }).issues.map(
        i => i.code
      )
    ).toEqual(["required_missing"]);
  });

  it("2: reserved markers rejected as ids and as text values", () => {
    for (const id of [UNKNOWN_ANSWER, NOT_APPLICABLE_ANSWER]) {
      expect(schemaCodes([f({ id, answerType: "text" })])).toContain("reserved_id");
      expect(
        schemaCodes([f({ id: "c", answerType: "single_choice", options: [{ id, labelAr: "x" }] })])
      ).toContain("reserved_id");
      expect(
        schemaCodes([
          f({ id: "m", answerType: "repeating", itemFields: [f({ id, answerType: "text" })] }),
        ])
      ).toContain("reserved_id");
      expect(
        schemaCodes([
          f({
            id: "m",
            answerType: "repeating",
            itemFields: [
              f({ id: "i", answerType: "single_choice", options: [{ id, labelAr: "x" }] }),
            ],
          }),
        ])
      ).toContain("reserved_id");
    }
    const t = [f({ id: "t", answerType: "text", required: true })];
    expect(codes(t, { t: " not_applicable " })).toEqual(["t:invalid_type"]);
    expect(codes(t, { t: "unknown" })).toEqual(["t:invalid_type"]);
    expect(codes([f({ id: "t", answerType: "text" })], { t: "unknown" })).toEqual([
      "t:invalid_type",
    ]);
  });

  it("3: normalizeAnswers fails closed on an invalid schema", () => {
    const forward = [
      f({
        id: "inc",
        answerType: "money",
        required: true,
        showWhen: { op: "equals", field: "emp", value: "yes" },
      }),
      f({ id: "emp", answerType: "single_choice", options: yesNo }),
    ];
    const r = norm(forward, { emp: "yes", inc: 9000 });
    expect(r.data).toEqual({});
    expect(r.issues.length).toBe(1);
    expect(r.issues[0]).toMatchObject({ fieldId: "*", code: "schema_invalid" });
  });

  it("1: undecided showWhen writes nothing and requires an answer; hidden cascades", () => {
    const fields = [
      f({ id: "hasIncome", answerType: "single_choice", options: yesNo }),
      f({
        id: "income",
        answerType: "money",
        required: true,
        showWhen: { op: "not", predicate: { op: "equals", field: "hasIncome", value: "no" } },
      }),
      f({
        id: "source",
        answerType: "text",
        showWhen: { op: "equals", field: "income", value: "5" },
      }),
    ];
    for (const d of [{ hasIncome: UNKNOWN_ANSWER }, {}]) {
      const r = norm(fields, d);
      expect("income" in r.data).toBe(false);
      expect(r.issues.map(i => `${i.fieldId}:${i.code}`)).toEqual([
        "income:applicability_undecided",
      ]);
      expect(r.issues[0].messageAr.length).toBeGreaterThan(0);
    }
    const no = norm(fields, { hasIncome: "no" });
    expect(no.issues).toEqual([]);
    expect(no.data.income).toBe(NOT_APPLICABLE_ANSWER);
    expect(no.data.source).toBe(NOT_APPLICABLE_ANSWER);
    expect(visibilityOf(fields[1], {})).toBe("undecided");
    expect(visibilityOf(fields[1], { hasIncome: "no" })).toBe("hidden");
    expect(visibilityOf(fields[1], { hasIncome: "yes" })).toBe("visible");
    expect(visibilityOf(fields[2], { income: NOT_APPLICABLE_ANSWER })).toBe("hidden");
  });
  it("1: optional undecided field emits no issue and no key", () => {
    const fields = [
      f({ id: "g", answerType: "single_choice", options: yesNo }),
      f({ id: "o", answerType: "integer", showWhen: { op: "equals", field: "g", value: "yes" } }),
    ];
    const r = norm(fields, {});
    expect(r.issues).toEqual([]);
    expect("o" in r.data).toBe(false);
  });
  it("2: showWhen cannot reference attachment or repeating fields", () => {
    expect(
      schemaCodes([
        f({ id: "f", answerType: "attachment" }),
        f({ id: "g", answerType: "text", showWhen: { op: "equals", field: "f", value: "x" } }),
      ])
    ).toContain("show_when_unsupported_reference");
    expect(
      schemaCodes([
        f({ id: "f", answerType: "repeating", itemFields: [] }),
        f({ id: "g", answerType: "text", showWhen: { op: "equals", field: "f", value: "x" } }),
      ])
    ).toContain("show_when_unsupported_reference");
  });
  it("3: blank repeating rows are invalid and never counted", () => {
    const fields = [
      f({
        id: "kids",
        answerType: "repeating",
        required: true,
        itemFields: [f({ id: "age", answerType: "integer" })],
      }),
      f({
        id: "kidsCount",
        answerType: "derived",
        derive: { op: "items_count", fromField: "kids" },
      }),
    ];
    const r = norm(fields, { kids: [{}, {}] });
    expect(r.issues.map(i => i.code)).toContain("invalid_type");
    expect(r.issues[0].fieldId).toBe("kids[0]");
    expect(r.data.kidsCount).not.toBe(2);
    expect(norm(fields, { kids: [{ age: 3 }] }).data.kidsCount).toBe(1);
  });
  it("4: isCardExpired fails closed on bad dates and bad validityDays", () => {
    const now = new Date("2026-10-20T00:00:00Z");
    const old = new Date("2026-10-19T00:00:00Z");
    expect(isCardExpired({ validityDays: 0 }, old, now)).toBe(true);
    expect(isCardExpired({ validityDays: -5 }, old, now)).toBe(true);
    expect(isCardExpired({ validityDays: Number.NaN }, old, now)).toBe(true);
    expect(isCardExpired({ validityDays: "30" as unknown as number }, old, now)).toBe(true);
    expect(isCardExpired({ validityDays: 30 }, new Date("nope"), now)).toBe(true);
    expect(isCardExpired({ validityDays: 30 }, old, new Date("nope"))).toBe(true);
    expect(isCardExpired({ validityDays: undefined }, old, now)).toBe(false);
    expect(isCardExpired({}, old, now)).toBe(false);
  });
  it("5: huge single string is rejected without stringifying", () => {
    const fields = [f({ id: "name", answerType: "text" })];
    expect(norm(fields, { a: "x".repeat(5_000_000) }).issues.map(i => i.code)).toEqual([
      "input_too_large",
    ]);
    expect(norm(fields, { ["k".repeat(70_000)]: 1 }).issues.map(i => i.code)).toEqual([
      "input_too_large",
    ]);
  });
  it("6: a 90-character dictionary-key id is a safe id", () => {
    const id = "a" + "b".repeat(89);
    expect(schemaCodes([f({ id, answerType: "text" })])).toEqual([]);
    expect(schemaCodes([f({ id: "a" + "b".repeat(96), answerType: "text" })])).toContain(
      "unsafe_id"
    );
  });
  it("4: Kleene all/any and isVisible with undecided references", () => {
    const eq = (field: string, value: string) => ({ op: "equals" as const, field, value });
    const vis = (showWhen: ProgramField["showWhen"], d: Record<string, unknown>) =>
      isVisible(f({ id: "z", showWhen }), d);
    expect(vis(eq("a", "x"), {})).toBe(false);
    expect(vis(eq("a", "x"), { a: NOT_APPLICABLE_ANSWER })).toBe(false);
    expect(vis({ op: "not", predicate: eq("a", "x") }, { a: UNKNOWN_ANSWER })).toBe(false);
    expect(vis({ op: "not", predicate: eq("a", "x") }, { a: "y" })).toBe(true);
    expect(vis({ op: "any", predicates: [eq("a", "x"), eq("b", "y")] }, { b: "y" })).toBe(true);
    expect(vis({ op: "any", predicates: [eq("a", "x"), eq("b", "y")] }, { b: "q" })).toBe(false);
    expect(vis({ op: "all", predicates: [eq("a", "x"), eq("b", "y")] }, { b: "q" })).toBe(false);
    expect(vis({ op: "all", predicates: [eq("a", "x"), eq("b", "y")] }, { b: "y" })).toBe(false);
    expect(vis({ op: "all", predicates: [eq("a", "x"), eq("b", "y")] }, { a: "x", b: "y" })).toBe(
      true
    );
    expect(vis({ op: "in", field: "a", values: ["x"] }, { a: UNKNOWN_ANSWER })).toBe(false);
  });

  it("5: otherText kept only when an 'other' option is chosen", () => {
    const one = [
      f({
        id: "c",
        answerType: "single_choice",
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "other", labelAr: "أخرى", isOther: true },
        ],
      }),
    ];
    const k = otherTextKey("c");
    expect(k in norm(one, { c: "yes", [k]: "x" }).data).toBe(false);
    expect(norm(one, { c: "other" }).issues.map(i => i.code)).toEqual(["other_text_required"]);
    expect(norm(one, { c: "other", [k]: "x" }).issues.map(i => i.code)).toEqual([
      "other_text_required",
    ]);
    expect(norm(one, { c: "other", [k]: " شرح " }).data[k]).toBe("شرح");
    expect(k in norm(one, { c: UNKNOWN_ANSWER, [k]: "شرح" }).data).toBe(false);
    const many = [
      f({
        id: "m",
        answerType: "multi_choice",
        options: [
          { id: "a", labelAr: "أ" },
          { id: "other", labelAr: "أخرى", isOther: true },
        ],
      }),
    ];
    const mk = otherTextKey("m");
    expect(mk in norm(many, { m: ["a"], [mk]: "شرح" }).data).toBe(false);
    expect(norm(many, { m: ["a", "other"], [mk]: "شرح" }).data[mk]).toBe("شرح");
    expect(norm(many, { m: ["other"] }).issues.map(i => i.code)).toEqual(["other_text_required"]);
  });
  it("5: form conversion applies the same other gate", () => {
    const one = [
      f({
        id: "c",
        answerType: "single_choice",
        options: [
          { id: "yes", labelAr: "نعم" },
          { id: "other", labelAr: "أخرى", isOther: true },
        ],
      }),
    ];
    const k = otherTextKey("c");
    expect(formToApplicantData(one, { c: "yes", [k]: "x" })).toEqual({ c: "yes" });
    expect(formToApplicantData(one, { c: "other", [k]: "شرح" })).toEqual({
      c: "other",
      [k]: "شرح",
    });
    expect(applicantDataToForm(one, { c: "yes", [k]: "x" })).toEqual({ c: "yes" });
    expect(applicantDataToForm(one, { c: "other", [k]: "شرح" })).toEqual({
      c: "other",
      [k]: "شرح",
    });
  });

  it("6: unsafe ids and otherText collisions are rejected", () => {
    for (const id of ["__proto__", "constructor", "prototype", "1abc", "a-b", "", "a".repeat(97)])
      expect(schemaCodes([f({ id, answerType: "text" })]), id).toContain("unsafe_id");
    expect(
      schemaCodes([
        f({
          id: "m",
          answerType: "repeating",
          itemFields: [f({ id: "__proto__", answerType: "text" })],
        }),
      ])
    ).toContain("unsafe_id");
    const choice = f({
      id: "x",
      answerType: "single_choice",
      options: [{ id: "a", labelAr: "أ" }],
    });
    expect(schemaCodes([choice, f({ id: otherTextKey("x"), answerType: "text" })])).toContain(
      "other_text_key_collision"
    );
    expect(
      schemaCodes([
        f({
          id: "m",
          answerType: "repeating",
          itemFields: [f({ id: "a", answerType: "text" }), f({ id: "a", answerType: "text" })],
        }),
      ])
    ).toContain("duplicate_item_field_id");
  });
  it("6: a __proto__ payload never pollutes or leaks", () => {
    const fields = [f({ id: "name", answerType: "text" })];
    const payload = JSON.parse('{"name":"a","__proto__":{"polluted":1}}');
    const r = norm(fields, payload);
    expect(r.data).toEqual({ name: "a" });
    expect(Object.getPrototypeOf(r.data)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(
      norm([f({ id: "__proto__", answerType: "text" })], { name: "a" }).issues.map(i => i.code)
    ).toEqual(["schema_invalid"]);
  });

  it("7: itemFields cannot carry showWhen or derive", () => {
    const withShow = f({
      id: "m",
      answerType: "repeating",
      itemFields: [
        f({ id: "a", answerType: "text" }),
        f({ id: "b", answerType: "text", showWhen: { op: "equals", field: "a", value: "x" } }),
      ],
    });
    expect(schemaCodes([withShow])).toContain("item_show_when_unsupported");
    const withDerive = f({
      id: "m",
      answerType: "repeating",
      itemFields: [
        f({ id: "a", answerType: "text", derive: { op: "items_count", fromField: "m" } }),
      ],
    });
    expect(schemaCodes([withDerive])).toContain("item_derive_unsupported");
  });

  it("8: measure bounds its work before materializing children", () => {
    const fields = [f({ id: "name", answerType: "text" })];
    const t0 = Date.now();
    expect(norm(fields, { name: "a", junk: new Array(3_000_000) }).issues.map(i => i.code)).toEqual(
      ["input_too_large"]
    );
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(
      norm(fields, { name: "a", junk: new Array(10_001).fill(1) }).issues.map(i => i.code)
    ).toEqual(["input_too_large"]);
  });
  it("8: size is measured in UTF-8 bytes", () => {
    const fields = [f({ id: "name", answerType: "text" })];
    const junk = "ع".repeat(20_000); // 20000 UTF-16 units each; 2 bytes each in UTF-8, so 80 KB in total (over 64 KiB) though only 40000 units
    expect(norm(fields, { name: "a", j1: junk, j2: junk }).issues.map(i => i.code)).toEqual([
      "input_too_large",
    ]);
  });

  it("9: required + 'unknown' yields exactly required_missing for every type", () => {
    const opts = [{ id: "a", labelAr: "أ" }];
    for (const [answerType, extra] of [
      ["integer", {}],
      ["money", {}],
      ["percent", {}],
      ["single_choice", { options: opts }],
      ["multi_choice", { options: opts }],
    ] as const) {
      expect(
        codes([f({ id: "q", answerType, required: true, ...extra })], { q: UNKNOWN_ANSWER }),
        answerType
      ).toEqual(["q:required_missing"]);
    }
    const rep = [
      f({
        id: "m",
        answerType: "repeating",
        itemFields: [f({ id: "a", answerType: "integer", required: true })],
      }),
    ];
    expect(codes(rep, { m: [{ a: UNKNOWN_ANSWER }] })).toEqual(["m[0].a:required_missing"]);
  });
});

describe("court round 3 fixes", () => {
  const codes = (fields: ProgramField[], d: Record<string, unknown>) =>
    norm(fields, d).issues.map(i => `${i.fieldId}:${i.code}`);
  const schemaCodes = (fields: ProgramField[]) =>
    validateProgramFieldSchema(schema(fields)).map(i => i.code);

  it("1: numeric_band with unit SAR resolves to money like the engine and policy validator", () => {
    expect(fallbackAnswerType("numeric_band", { unit: "SAR", precision: 2 })).toEqual({
      answerType: "money",
      intake: true,
    });
    expect(fallbackAnswerType("numeric_band", { unit: "count", precision: 0 })).toEqual({
      answerType: "integer",
      intake: true,
    });
    expect(fallbackAnswerType("numeric_band", { currency: "SAR" })).toEqual({
      answerType: "money",
      intake: true,
    });
    const income = [
      f({ id: "monthlyIncome", kind: "numeric_band", unit: "SAR", precision: 2, required: true }),
    ];
    const r = norm(income, { monthlyIncome: "١٬٥٠٠٫٥" });
    expect(r.issues).toEqual([]);
    expect(r.data.monthlyIncome).toBe(1500.5);
    expect(codes(income, { monthlyIncome: 1.234 })).toEqual(["monthlyIncome:invalid_precision"]);
    const count = [f({ id: "dependents", kind: "numeric_band", unit: "count", precision: 0 })];
    expect(codes(count, { dependents: 2.5 })).toEqual(["dependents:invalid_type"]);
  });

  it("2: numeric metadata fails closed at top level and in item fields", () => {
    const bads: Array<Partial<ProgramField>> = [
      { precision: Number.NaN },
      { precision: 7 },
      { precision: 1.5 },
      { precision: -1 },
      { max: Number.NaN },
      { min: Number.POSITIVE_INFINITY },
      { min: 10, max: 1 },
      { maxLength: 0 },
      { maxLength: 2.5 },
    ];
    for (const bad of bads) {
      const label = JSON.stringify(bad, (_k, v) =>
        typeof v === "number" && !Number.isFinite(v) ? String(v) : v
      );
      expect(schemaCodes([f({ id: "m", answerType: "money", ...bad })]), label).toContain(
        "numeric_bounds_invalid"
      );
      expect(
        schemaCodes([
          f({
            id: "r",
            answerType: "repeating",
            itemFields: [f({ id: "m", answerType: "money", ...bad })],
          }),
        ]),
        label
      ).toContain("numeric_bounds_invalid");
    }
    for (const bad of [{ precision: Number.NaN }, { max: Number.NaN }, { min: 10, max: 1 }]) {
      expect(
        norm([f({ id: "m", answerType: "money", ...bad })], { m: 5 }).issues.map(i => i.code)
      ).toEqual(["schema_invalid"]);
      expect(
        norm(
          [
            f({
              id: "r",
              answerType: "repeating",
              itemFields: [f({ id: "m", answerType: "money", ...bad })],
            }),
          ],
          { r: [{ m: 5 }] }
        ).issues.map(i => i.code)
      ).toEqual(["schema_invalid"]);
    }
    expect(
      schemaCodes([
        f({ id: "m", answerType: "money", min: 0, max: 10, precision: 0 }),
        f({ id: "t", answerType: "text", maxLength: 20 }),
      ])
    ).toEqual([]);
  });

  it("3: item single_choice needs options and cannot declare an 'other' option", () => {
    expect(
      schemaCodes([
        f({
          id: "r",
          answerType: "repeating",
          itemFields: [f({ id: "c", answerType: "single_choice" })],
        }),
      ])
    ).toContain("options_missing");
    expect(
      schemaCodes([
        f({
          id: "r",
          answerType: "repeating",
          itemFields: [f({ id: "c", answerType: "single_choice", options: [] })],
        }),
      ])
    ).toContain("options_missing");
    const withOther = [
      f({
        id: "r",
        answerType: "repeating",
        itemFields: [
          f({
            id: "c",
            answerType: "single_choice",
            options: [
              { id: "a", labelAr: "أ" },
              { id: "other", labelAr: "أخرى", isOther: true },
            ],
          }),
        ],
      }),
    ];
    expect(schemaCodes(withOther)).toContain("item_other_unsupported");
    expect(norm(withOther, { r: [{ c: "a" }] }).issues.map(i => i.code)).toEqual([
      "schema_invalid",
    ]);
    expect(
      schemaCodes([
        f({
          id: "r",
          answerType: "repeating",
          itemFields: [
            f({ id: "c", answerType: "single_choice", options: [{ id: "a", labelAr: "أ" }] }),
          ],
        }),
      ])
    ).toEqual([]);
  });

  it("4: a countable option chosen without a count is refused, never stored bare", () => {
    const fields = [
      f({
        id: "needs",
        answerType: "multi_choice",
        options: [
          { id: "fridge", labelAr: "ثلاجة", countable: true },
          { id: "land", labelAr: "أرض" },
        ],
      }),
    ];
    for (const v of [
      ["fridge"],
      [{ id: "fridge" }],
      [{ id: "fridge", count: null }],
      [{ id: "fridge", count: "" }],
    ]) {
      const r = norm(fields, { needs: v });
      expect(
        r.issues.map(i => `${i.fieldId}:${i.code}`),
        JSON.stringify(v)
      ).toEqual(["needs:required_missing"]);
      expect("needs" in r.data, JSON.stringify(v)).toBe(false);
    }
    expect(norm(fields, { needs: [{ id: "fridge", count: "٢" }] }).data.needs).toEqual([
      { id: "fridge", count: 2 },
    ]);
    expect(norm(fields, { needs: ["land"] }).data.needs).toEqual([{ id: "land" }]);
  });
});
