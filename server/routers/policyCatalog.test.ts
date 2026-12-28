import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";

const mocks = vi.hoisted(() => {
  const mocks = { select: vi.fn(), insert: vi.fn(), update: vi.fn(), transaction: vi.fn() };
  mocks.transaction.mockImplementation(async (work: (tx: typeof mocks) => unknown) => work(mocks));
  return mocks;
});

vi.mock("../db", () => ({ getDb: vi.fn(async () => mocks) }));

import { STARTER_FIELDS, policyCatalogRouter } from "./policyCatalog";
import { effectiveAnswerType, validateFieldDefinition } from "../domain/fieldDictionary";
import { SAMPLE_CONCEPTS, SAMPLE_RULE_ONLY_CONCEPTS } from "../../scripts/samples/samplePrograms";
import { policyTemplates } from "../rules/v1/templates";
import { supportTypesRouter } from "./supportTypes";

function contextFor(roles: Role[] | null, id = 1): TrpcContext {
  return {
    user: roles
      ? {
          id,
          openId: `user-${id}`,
          name: "موظف",
          email: "staff@test.local",
          loginMethod: "test",
          role: roles.includes("applicant") ? "applicant" : "staff",
          roles,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        }
      : null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}
/** قاموس المفاهيم وأنواع الدعم لمسؤول السياسة (dictionary.manage وsupportType.manage). */
const adminContext = () => contextFor(["policy_officer"]);
const OTHER_ROLES: Role[][] = [
  ["system_admin"],
  ["approval_authority"],
  ["committee_chair"],
  ["researcher"],
  ["auditor"],
  ["finance"],
  ["proxy_applicant"],
  ["applicant"],
];

describe("موجه قاموس بيانات السياسة", () => {
  beforeEach(() => vi.clearAllMocks());

  it("يعرض المفاهيم النشطة فقط بترتيب من الخادم", async () => {
    const fields = [{ id: 1, key: "monthlyIncome", name: "إجمالي الدخل الشهري", isActive: 1 }];
    mocks.select.mockReturnValue({
      from: () => ({ where: () => ({ orderBy: vi.fn().mockResolvedValue(fields) }) }),
    });
    await expect(policyCatalogRouter.createCaller(adminContext()).listFields()).resolves.toEqual(
      fields
    );
  });

  it("ينشئ مفهومًا عربيًا مع رمز داخلي مولد تلقائيًا لا يظهر للموظف", async () => {
    const values = vi.fn().mockResolvedValue([{ insertId: 18 }]);
    mocks.insert.mockReturnValue({ values });
    const result = await policyCatalogRouter.createCaller(adminContext()).createField({
      name: "قيمة الإيجار الشهري",
      description: "القيمة الشهرية المثبتة بعقد الإيجار أو بمستند موثوق.",
      kind: "numeric_band",
      unitLabel: "ريال شهريًا",
      defaultStage: "review",
    });
    expect(result).toMatchObject({
      id: 18,
      message: expect.stringContaining("قيمة الإيجار الشهري"),
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.stringMatching(/^field_/),
        createdByUserId: 1,
        defaultStage: "review",
      })
    );
  });

  it("يهيئ مفاهيم البداية مرة واحدة ولا يكررها عند إعادة الطلب", async () => {
    const limit = vi.fn().mockResolvedValue([]);
    mocks.select.mockReturnValue({ from: () => ({ where: () => ({ limit }) }) });
    const values = vi.fn().mockResolvedValue(undefined);
    mocks.insert.mockReturnValue({ values });
    const first = await policyCatalogRouter.createCaller(adminContext()).bootstrapStarterFields();
    expect(first.added).toBe(6);
    expect(values).toHaveBeenCalledTimes(6);
    expect(first.message).toBe(
      "أُضيف إلى قاموس المفاهيم 6 مفاهيم من مفاهيم البداية. يمكن استعمالها في البرامج الجديدة."
    );

    limit.mockResolvedValue([{ id: 1 }]);
    const second = await policyCatalogRouter.createCaller(adminContext()).bootstrapStarterFields();
    expect(second).toMatchObject({
      added: 0,
      message: "مفاهيم البداية موجودة في قاموس المفاهيم بالفعل.",
    });
  });

  // مفاهيم البداية كاملة (نوع الإجابة والبطاقة والخيارات)، ومطابقة لمفهوم البرامج النموذجية بالمفتاح نفسه، فلا يهم أيهما يُبذر أولًا.
  it("كل مفهوم بداية بنوع إجابة وبطاقة كاملة، ولحقول الاختيار خياراتها، وتعريفه متسق", () => {
    for (const field of STARTER_FIELDS) {
      expect(field.card, field.key).toMatchObject({
        purposeAr: expect.any(String),
        sourceAr: expect.any(String),
        audienceAr: expect.any(String),
        correctionAr: expect.any(String),
        sensitivity: expect.any(String),
        prefillable: false,
      });
      if (field.key === "committeeVote") continue;
      expect(field.answerType, field.key).not.toBeNull();
      expect(
        validateFieldDefinition({
          kind: field.kind,
          answerType: field.answerType,
          options: field.options,
          valueSchema: field.valueSchema,
        }),
        field.key
      ).toBeNull();
    }
    expect(STARTER_FIELDS.map(field => field.key)).not.toContain("housingType");
  });

  it("مفاهيم البداية تغطي مفاتيح قالب البداية، وتطابق مفهوم البرامج النموذجية بالمفتاح نفسه في النوع والمرحلة والخيارات والحساسية", () => {
    const templateKeys = new Set(
      Object.values(policyTemplates).flatMap(template =>
        template.factors.map(factor => factor.fieldId)
      )
    );
    for (const key of templateKeys)
      expect(
        STARTER_FIELDS.some(field => field.key === key),
        key
      ).toBe(true);
    for (const field of STARTER_FIELDS) {
      const ruleOnly = SAMPLE_RULE_ONLY_CONCEPTS.find(concept => concept.key === field.key);
      if (ruleOnly) {
        expect({ kind: field.kind, defaultStage: field.defaultStage, card: field.card }).toEqual({
          kind: ruleOnly.kind,
          defaultStage: ruleOnly.defaultStage,
          card: ruleOnly.card,
        });
        continue;
      }
      const concept = SAMPLE_CONCEPTS[field.key as keyof typeof SAMPLE_CONCEPTS];
      expect(concept, field.key).toBeDefined();
      expect(
        {
          answerType: effectiveAnswerType(field),
          defaultStage: field.defaultStage,
          optionIds: field.options?.map(option => option.id) ?? [],
          sensitivity: field.card.sensitivity,
          prefillable: field.card.prefillable,
        },
        field.key
      ).toEqual({
        answerType: concept.answerType,
        defaultStage: concept.defaultStage,
        optionIds: concept.options?.map(option => option.id) ?? [],
        sensitivity: concept.sensitivity,
        prefillable: concept.prefillable,
      });
    }
  });
});

describe("صلاحيات قاموس المفاهيم وأنواع الدعم", () => {
  beforeEach(() => vi.clearAllMocks());

  it("قائمة المفاهيم وأنواع الدعم عامة يقرؤها الزائر", async () => {
    mocks.select.mockReturnValue({
      from: () => ({ where: () => ({ orderBy: vi.fn().mockResolvedValue([]) }) }),
    });
    await expect(policyCatalogRouter.createCaller(contextFor(null)).listFields()).resolves.toEqual(
      []
    );
    await expect(supportTypesRouter.createCaller(contextFor(null)).list()).resolves.toEqual([]);
  });

  it("يرفض إضافة المفاهيم وتهيئتها لغير مسؤول السياسة، ومنهم مدير النظام وصاحب الاعتماد", async () => {
    for (const roles of OTHER_ROLES) {
      const caller = policyCatalogRouter.createCaller(contextFor(roles));
      await expect(
        caller.createField({
          name: "قيمة الإيجار الشهري",
          description: "القيمة الشهرية المثبتة بعقد الإيجار.",
          kind: "numeric_band",
          defaultStage: "review",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.bootstrapStarterFields()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(
      policyCatalogRouter.createCaller(contextFor(null)).bootstrapStarterFields()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("ينشئ مسؤول السياسة نوع دعم ويؤرشفه، ويُمنع غيره", async () => {
    const values = vi.fn().mockResolvedValue([{ insertId: 4 }]);
    mocks.insert.mockReturnValue({ values });
    const where = vi.fn().mockResolvedValue(undefined);
    mocks.update.mockReturnValue({ set: vi.fn(() => ({ where })) });
    // النوع موجود، ثم لا معيار محفوظًا له.
    const locked = Object.assign(Promise.resolve([]), {
      for: vi.fn().mockResolvedValue([{ id: 4 }]),
    });
    mocks.select.mockReturnValue({ from: () => ({ where: () => ({ limit: () => locked }) }) });
    const caller = supportTypesRouter.createCaller(contextFor(["policy_officer"], 9));
    await expect(
      caller.create({ name: "دعم الإيجار", description: "مساعدة في سداد الإيجار المتأخر." })
    ).resolves.toMatchObject({ id: 4 });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ name: "دعم الإيجار", createdByUserId: 9 })
    );
    await expect(caller.archive({ supportTypeId: 4 })).resolves.toEqual({ success: true });
    vi.clearAllMocks();
    for (const roles of OTHER_ROLES) {
      const other = supportTypesRouter.createCaller(contextFor(roles));
      await expect(
        other.create({ name: "دعم الإيجار", description: "مساعدة في سداد الإيجار المتأخر." })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(other.archive({ supportTypeId: 4 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
