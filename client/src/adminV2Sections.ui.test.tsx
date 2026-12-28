/**
 * The real policy editor (AdminDashboard, routes /admin and /admin/wizard) mounts
 * PolicyRuleV2Sections, so a policy officer reaches ConditionsBuilder for a draft and scoring.scaleMax for a
 * v2 points draft, and the edits reach criteria.updateDraft.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// زر «؟» يحمل اسم الحقل في اسمه المقروء، فالبحث بنمط جزئي عن اسم الحقل يطابقه أيضًا؛ نقصر البحث على الحقل نفسه.
const FIELD = { selector: "input, select, textarea" };

const extra = vi.hoisted(() => ({
  detail: null as unknown,
  findings: [] as unknown[],
  register: [] as Array<{ code: string; status: string }>,
}));
const updateMutateAsync = vi.hoisted(() => vi.fn().mockResolvedValue({ success: true }));
const type = { id: 1, code: "debts", name: "سداد الديون", description: "دعم", isArchived: 0 };
const draftVersion = {
  id: 5,
  policyId: 1,
  versionNumber: 2,
  status: "draft",
  changeSummary: "تعديل واضح للمسودة",
  createdByUserId: 7,
  updatedByUserId: 8,
};

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: {
      list: { useQuery: () => ({ data: [type], isLoading: false, refetch: vi.fn() }) },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
    },
    criteria: {
      list: {
        useQuery: () => ({
          data: [
            {
              policy: { id: 1, name: "معيار الديون", supportTypeId: 1 },
              supportType: type,
              activeVersionId: null,
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      listVersions: {
        useQuery: () => ({ data: [draftVersion], isLoading: false, refetch: vi.fn() }),
      },
      validateDraft: { useQuery: () => ({ data: extra.findings, isLoading: false }) },
      suspendIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      resumeIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      versionRules: {
        useQuery: () => ({
          data: { rules: [], current: "submitted_at", defaultRule: "submitted_at" },
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      setVersionRule: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null, data: undefined }),
      },
      getVersion: { useQuery: () => ({ data: extra.detail, isLoading: false }) },
      automationStatus: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      compareVersions: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      createDraft: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      updateDraft: {
        useMutation: () => ({ mutateAsync: updateMutateAsync, isPending: false, error: null }),
      },
      // المنتقي وإصدار الساري ومحرر الجداول تستدعي هذه الإجراءات؛ كل اختبار يملأ ما يحتاجه منها.
      createFromTemplate: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
      },
      createDraftFromVersion: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
      },
      updateDraftTable: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
      },
      publish: {
        useMutation: () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
          error: null,
        }),
      },
    },
    decisionRegister: {
      list: {
        useQuery: () => ({ data: { items: extra.register }, isLoading: false, error: null }),
      },
    },
    applications: {
      reviewQueue: {
        useQuery: () => ({ data: { items: [], nextCursor: null }, isLoading: false }),
      },
    },
    policyCatalog: {
      listFields: {
        useQuery: () => ({
          data: [
            {
              id: 1,
              key: "income",
              name: "الدخل",
              kind: "numeric_band",
              unitLabel: "ريال",
              defaultStage: "applicant",
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      bootstrapStarterFields: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 7, role: "staff", roles: ["policy_officer"], name: "موظف" },
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
// منشئ الشروط المضغوط يحرر الشرط في درج سفلي (vaul)؛ درج بسيط في jsdom كما في اختبار المعالج.
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? (
      <div role="dialog" aria-label="درج">
        {children}
      </div>
    ) : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

import AdminDashboard, {
  fieldSchemaForSave,
  nextSourceKey,
  preservedRuleNotes,
  selectBandLabelPatch,
} from "@/pages/AdminDashboard";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import { STRENGTH_LABELS_AR } from "@shared/presentationLabels";
import { policyTemplatesV2 } from "../../server/rulesEngine";

const sources = [
  {
    sourceKey: "tpl.debts.cond.essential",
    title: "دليل منتج سداد الديون",
    institutionalInterpretation: "تفسير المؤسسة لشروط سداد الديون.",
    executionMode: "human_judgment",
  },
];
const detailWith = (
  ruleSchema: unknown,
  workflowSchema: unknown = null,
  fieldSchema: unknown = { traceabilityVersion: 1, fields: [], requiredDocuments: [] }
) => ({
  policy: { id: 1, name: "معيار الديون", supportTypeId: 1 },
  supportType: type,
  sources,
  version: { ...draftVersion, fieldSchema, ruleSchema, workflowSchema },
});
const openEditor = async () => {
  render(<AdminDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
  fireEvent.click(screen.getByRole("button", { name: /معيار الديون/ }));
  fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
  expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
};
/** خطوات المحرر: 1 البرنامج، 2 الأسئلة، 3 القرار، 4 المبلغ والجداول، 5 المستندات والمراحل، 6 المراجعة. */
const goToStep = (number: number) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^الخطوة ${number}:`) }));
/** خطوة القرار لنمط النقاط جزآن («العوامل والحد» و«الشرائح والأثر»)، ويُفتح الجزء بتبويبه. */
const showPart = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
type SavedPayload = {
  ruleSchema: Record<string, unknown> & {
    conditions?: Array<Record<string, unknown>>;
    scoring?: Record<string, unknown>;
  };
  fieldSchema: { fields: Array<Record<string, unknown>> };
};
const HOUSING_OPTIONS = [
  { id: "rent", labelAr: "إيجار" },
  { id: "owned", labelAr: "ملك" },
  { id: "other", labelAr: "أخرى (حدد)", isOther: true },
];

describe("v2 sections are reachable in the real policy editor", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    extra.detail = null;
    extra.findings = [];
    extra.register = [];
  });

  it("a saved conditions draft opens ConditionsBuilder, saves without a factor or scoring, and the edited condition reaches updateDraft", async () => {
    const rule = structuredClone(conditionProgramTemplates.debts) as unknown as Record<
      string,
      unknown
    > & { conditions: Array<Record<string, unknown>> };
    extra.detail = detailWith(rule);
    extra.register = [{ code: "condition-reference-date", status: "open" }];
    await openEditor();
    goToStep(3);
    const builder = screen.getByTestId("conditions-builder");
    expect(screen.queryByText(/أضف سؤال دراسة واحدًا على الأقل/)).toBeNull();
    // المحرر يعرض المنشئ مضغوطًا؛ كل شرط صف من سطر يفتح درج حقوله الكاملة.
    expect(builder.getAttribute("data-compact")).toBe("true");
    const rows = within(builder).getAllByTestId("builder-row");
    expect(rows).toHaveLength(rule.conditions.length);
    fireEvent.click(rows[0]);
    const strength = within(screen.getByTestId("builder-sheet")).getByLabelText(
      "هل هذا البند ملزم؟"
    ) as HTMLSelectElement;
    const next = strength.value === "preferred" ? "if_possible" : "preferred";
    fireEvent.change(strength, { target: { value: next } });
    fireEvent.click(
      within(screen.getByTestId("builder-sheet")).getByRole("button", { name: "تم" })
    );
    expect(within(builder).getAllByTestId("builder-row")[0].textContent).toContain(
      STRENGTH_LABELS_AR[next as keyof typeof STRENGTH_LABELS_AR]
    );
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const saved = (updateMutateAsync.mock.calls[0][0] as SavedPayload).ruleSchema;
    expect(saved.assessmentPattern).toBe("conditions_controls_committee");
    expect(saved.conditions?.[0]).toMatchObject({ id: rule.conditions[0].id, strength: next });
    expect(saved.conditions).toHaveLength(rule.conditions.length);
    // scoring_outside_score_pattern: no scoring is invented for a conditions-pattern draft.
    expect("scoring" in saved).toBe(false);
    // أول اختبار في الملف يحمّل المحرر الكامل باردًا (7.6 ثانية منفردًا)، ويتجاوز 20 ثانية تحت حمل المجموعة الكاملة بلا MySQL.
  }, 60_000);

  it("a saved v2 points draft shows scoring.scaleMax as saved with score_scale_mismatch beside it, and the edit reaches updateDraft", async () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
      scoring: Record<string, unknown>;
    };
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "tpl.debts.cond.essential",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    // نقاط التصويت (عامل اللجنة) تحتاج scoreMapping محفوظًا، كما حفظه الخادم لقالب.
    extra.detail = detailWith(rule, {
      voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } },
    });
    extra.findings = [
      {
        severity: "error",
        code: "score_scale_mismatch",
        messageAr: "مجموع أعلى نقاط العوامل (95) يخالف المقام الثابت المعلن (100).",
        path: "ruleSchema.scoring.scaleMax",
      },
    ];
    await openEditor();
    goToStep(3);
    const field = screen.getByLabelText(/الدرجة الكاملة/, FIELD) as HTMLInputElement;
    expect(field.value).toBe(String(rule.scoring.scaleMax));
    expect(screen.getByTestId("scale-findings").textContent).toContain(
      "يخالف المقام الثابت المعلن"
    );
    fireEvent.change(field, { target: { value: "95" } });
    expect(screen.queryByText("المسودة تحتاج تصحيحًا قبل الحفظ")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const saved = (updateMutateAsync.mock.calls[0][0] as SavedPayload).ruleSchema;
    expect(saved.scoring).toMatchObject({ threshold: rule.scoring.threshold, scaleMax: 95 });
  });
  it("saving a draft keeps the declared options of its choice fields (with «أخرى (حدد)»), as the server enforces them on applicants", async () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
    };
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "tpl.debts.cond.essential",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    const fields = rule.factors
      .filter(factor => factor.stage !== "committee")
      .map(factor => ({
        id: factor.fieldId,
        label: factor.label,
        kind: factor.kind,
        stage: factor.stage,
        required: true,
        ...(factor.fieldId === "housingOwnership" ? { options: HOUSING_OPTIONS } : {}),
      }));
    extra.detail = detailWith(
      rule,
      { voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } } },
      { traceabilityVersion: 1, fields, requiredDocuments: [] }
    );
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const saved = (updateMutateAsync.mock.calls[0][0] as SavedPayload).fieldSchema.fields;
    // The declared options of an unmapped choice field are what the engine can match (one per band, by its `equals`, with the band
    // label the editor calls «الإجابة التي ستظهر») plus the saved «أخرى (حدد)»; a band missing from the saved list is declared, never dropped.
    expect(saved.find(field => field.id === "housingOwnership")?.options).toEqual([
      { id: "rent", labelAr: "إيجار" },
      { id: "installment", labelAr: "مشترى بالتقسيط" },
      { id: "owned", labelAr: "ملك" },
      HOUSING_OPTIONS[2],
    ]);
    expect(saved.find(field => field.id === "monthlyIncome")).not.toHaveProperty("options");
  });

  it("renaming a choice band keeps its option id, so every saved option id still equals a band's `equals` the engine matches", async () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
    };
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "tpl.debts.cond.essential",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    const fields = rule.factors
      .filter(factor => factor.stage !== "committee")
      .map(factor => ({
        id: factor.fieldId,
        label: factor.label,
        kind: factor.kind,
        stage: factor.stage,
        required: true,
        ...(factor.fieldId === "housingOwnership"
          ? {
              options: [
                ...factor.bands.map(band => ({
                  id: String(band.equals),
                  labelAr: String(band.label),
                })),
                HOUSING_OPTIONS[2],
              ],
            }
          : {}),
      }));
    extra.detail = detailWith(
      rule,
      { voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } } },
      { traceabilityVersion: 1, fields, requiredDocuments: [] }
    );
    await openEditor();
    goToStep(3);
    showPart(/^الشرائح والأثر/);
    const rent = screen
      .getAllByLabelText("الإجابة التي ستظهر")
      .find(input => (input as HTMLInputElement).value === "إيجار") as HTMLInputElement;
    fireEvent.change(rent, { target: { value: "إيجار بعقد موثق" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const payload = updateMutateAsync.mock.calls[0][0] as SavedPayload & {
      ruleSchema: {
        factors: Array<{
          fieldId: string;
          bands: Array<{ id: string; label: string; equals?: string }>;
        }>;
      };
    };
    const bands = payload.ruleSchema.factors.find(
      factor => factor.fieldId === "housingOwnership"
    )!.bands;
    expect(bands.find(band => band.id === "rent")).toMatchObject({
      label: "إيجار بعقد موثق",
      equals: "rent",
    });
    const options = payload.fieldSchema.fields.find(field => field.id === "housingOwnership")!
      .options as Array<{ id: string; labelAr: string; isOther?: boolean }>;
    const equals = new Set(bands.map(band => band.equals));
    expect(options.filter(option => !option.isOther).every(option => equals.has(option.id))).toBe(
      true
    );
    expect(bands.every(band => options.some(option => option.id === band.equals))).toBe(true);
    expect(options.find(option => option.id === "rent")?.labelAr).toBe("إيجار بعقد موثق");
  });

  it("a band whose answer was typed in the editor (equals = label) still follows its label, and its option follows the band", () => {
    const band = { id: "b1", label: "سكن خيري", equals: "سكن خيري", score: 0, explanation: "س" };
    expect(selectBandLabelPatch(band, "سكن خيري مؤقت", new Set())).toEqual({
      label: "سكن خيري مؤقت",
      equals: "سكن خيري مؤقت",
    });
    // an option id declared by the version or the dictionary is never rewritten by a label edit
    expect(
      selectBandLabelPatch(
        { ...band, equals: "charity", label: "charity" },
        "سكن خيري",
        new Set(["charity"])
      )
    ).toEqual({ label: "سكن خيري" });
    expect(selectBandLabelPatch({ ...band, equals: "rent" }, "إيجار", new Set())).toEqual({
      label: "إيجار",
    });
  });

  it("mobile (merge window): every checkbox label in the real editor is a 44px touch target (min-h-11), as measured on /admin/wizard", async () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
    };
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "tpl.debts.cond.essential",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    extra.detail = detailWith(rule, {
      voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } },
    });
    await openEditor();
    const dialog = screen.getByRole("dialog", { name: "محرر مسودة المعيار" });
    // كل خطوة من الست: كل خانة اختيار فيها بحد لمس 44px (والخطوات التي بلا خانات لا تُحسب).
    let total = 0;
    for (const number of [1, 2, 3, 4, 5, 6]) {
      goToStep(number);
      const labels = Array.from(dialog.querySelectorAll("label")).filter(label =>
        label.querySelector('input[type="checkbox"]')
      );
      total += labels.length;
      expect(
        labels
          .filter(label => !label.className.split(" ").includes("min-h-11"))
          .map(label => label.textContent),
        `الخطوة ${number}`
      ).toEqual([]);
    }
    expect(total).toBeGreaterThan(0);
  });

  it("field_definitions.options are declared (array or JSON string) only when every catalog id is a band the engine matches", () => {
    const choice = (equals: string, label: string) => ({
      id: `b-${equals}`,
      label,
      equals,
      score: 0,
      explanation: "س",
    });
    const factor = (fieldId: string, kind: "select" | "numeric_band", bands: unknown[] = []) =>
      ({
        id: fieldId,
        fieldId,
        label: "سؤال",
        kind,
        stage: "applicant",
        required: true,
        bands,
      }) as never;
    const catalog = [
      {
        key: "maritalStatus",
        options: [
          { id: "single", labelAr: "أعزب", extra: 1 },
          { id: "other", labelAr: "أخرى (حدد)", isOther: true },
        ],
      },
      { key: "workStatus", options: JSON.stringify([{ id: "1", labelAr: "يعمل" }]) },
      { key: "monthlyIncome", options: [{ id: "x", labelAr: "س" }] },
    ];
    const schema = fieldSchemaForSave(
      {
        factors: [
          factor("maritalStatus", "select", [choice("single", "أعزب")]),
          factor("workStatus", "select", [choice("1", "يعمل")]),
          factor("monthlyIncome", "numeric_band"),
        ],
        requiredDocuments: [],
        fieldBase: null,
        ruleBase: null,
      },
      catalog
    );
    expect(schema.fields[0].options).toEqual([
      { id: "single", labelAr: "أعزب" },
      { id: "other", labelAr: "أخرى (حدد)", isOther: true },
    ]);
    expect(schema.fields[1].options).toEqual([{ id: "1", labelAr: "يعمل" }]);
    expect(schema.fields[2]).not.toHaveProperty("options");
    // catalog ids the bands do not match (the editor's bands answer «أعزب», not «single»): not copied, so dictionary_options_undeclared
    // blocks publishing instead of declaring an answer the engine never matches.
    const mismatch = fieldSchemaForSave(
      {
        factors: [factor("maritalStatus", "select", [choice("أعزب", "أعزب")])],
        requiredDocuments: [],
        fieldBase: null,
        ruleBase: null,
      },
      catalog
    );
    expect(mismatch.fields[0]).not.toHaveProperty("options");
    // saved options of an unmapped field are rebuilt from the bands: a stale id is dropped, the saved «أخرى (حدد)» is kept.
    const kept = fieldSchemaForSave(
      {
        factors: [factor("maritalStatus", "select", [choice("married", "متزوج")])],
        requiredDocuments: [],
        fieldBase: {
          fields: [
            {
              id: "maritalStatus",
              options: [
                { id: "married", labelAr: "متزوجة" },
                { id: "widowed", labelAr: "أرمل" },
                { id: "other", labelAr: "أخرى (حدد)", isOther: true },
              ],
            },
          ],
        },
        ruleBase: null,
      },
      catalog
    );
    expect(kept.fields[0].options).toEqual([
      { id: "married", labelAr: "متزوج" },
      { id: "other", labelAr: "أخرى (حدد)", isOther: true },
    ]);
    // a field read through dictionaryMappings keeps its saved options as published: the mapping validator checks each of them.
    const mapped = fieldSchemaForSave(
      {
        factors: [factor("maritalStatus", "select", [choice("married", "متزوج")])],
        requiredDocuments: [],
        fieldBase: {
          fields: [{ id: "maritalStatus", options: [{ id: "widowed", labelAr: "أرمل" }] }],
        },
        ruleBase: {
          dictionaryMappings: [
            { fieldKey: "maritalStatus", sourceOptionId: "widowed", targetBandId: "b-married" },
          ],
        },
      },
      catalog
    );
    expect(mapped.fields[0].options).toEqual([{ id: "widowed", labelAr: "أرمل" }]);
  });

  it("the preserved-rule note does not claim the builder-edited conditions, controls, groups or pattern stay as saved", async () => {
    const rule = structuredClone(conditionProgramTemplates.debts) as unknown as Record<
      string,
      unknown
    >;
    const notes = preservedRuleNotes(rule);
    expect(notes.join(" ")).not.toMatch(
      /شروط \d|ضوابط \d|مجموعات \d|conditions_controls_committee/
    );
    // a tables entry is still not editable here, so it is still announced
    expect(preservedRuleNotes({ ...rule, tables: [{ id: "t1" }] }).join(" ")).toMatch(/جداول 1/);
    // a points draft with structural items keeps its note (unchanged behaviour)
    expect(
      preservedRuleNotes({ assessmentPattern: "score_threshold", conditions: [{ id: "c1" }] }).join(
        " "
      )
    ).toMatch(/شروط 1/);
    extra.detail = detailWith(rule);
    await openEditor();
    goToStep(6);
    const note = screen.queryByRole("note", { name: "عناصر محفوظة لا يعرضها المحرر" });
    expect(note?.textContent ?? "").not.toMatch(
      /شروط \d|ضوابط \d|مجموعات \d|conditions_controls_committee/
    );
    goToStep(3);
    expect(screen.getByTestId("conditions-builder")).toBeTruthy();
  });
});

/** معاملات مبلغ النفقة في ruleSchema.amountPolicy، وجداول النسخة للعرض وحده. */
describe("مرجع المصدر الجديد", () => {
  it("أول source-N غير مستعمل: حذف مصدر من الوسط ثم إضافة آخر لا يكرر مرجعًا قائمًا", () => {
    expect(nextSourceKey([])).toBe("source-1");
    expect(nextSourceKey([{ sourceKey: "source-1" }, { sourceKey: "source-3" }])).toBe("source-4");
    expect(
      nextSourceKey([{ sourceKey: "tpl.renovation.cond.visited" }, { sourceKey: "source-3" }])
    ).toBe("source-4");
    expect(
      nextSourceKey([
        { sourceKey: "tpl.renovation.cond.visited" },
        { sourceKey: "tpl.renovation.cond.owned_home" },
      ])
    ).toBe("source-3");
  });
});

describe("معاملات مبلغ النفقة وجداول النسخة في محرر v2", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    extra.detail = null;
    extra.findings = [];
    extra.register = [];
  });
  const nafaqaRule = () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as Record<string, unknown> & {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
      tables: Array<Record<string, unknown>>;
    };
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "tpl.debts.cond.essential",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    return rule;
  };

  it("الجداول للعرض فقط: العنوان وعدد القيم، ومرجعها وبصمتها للمدقق وحده، وتُحفظ كما هي", async () => {
    const rule = nafaqaRule();
    extra.detail = detailWith(rule, {
      voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } },
    });
    await openEditor();
    goToStep(4);
    const tables = screen.getByTestId("policy-tables");
    expect(tables.textContent).toContain("مبلغ النفقة الشهري بعدد المعالين وشريحة الدخل");
    // 10 صفوف لعدد المعالين × 7 شرائح دخل.
    const cellCount = (rule.tables[0].cells as unknown[][]).flat().length;
    expect(cellCount).toBe(70);
    expect(within(tables).getByText(String(cellCount)).getAttribute("dir")).toBe("ltr");
    // رقم السطر W:… والبصمة مرجع المدقق، فلا يراهما مسؤول السياسة بلا audit.read.
    expect(tables.textContent).not.toContain("tpl.nafaqa.amount");
    expect(tables.textContent).not.toContain(String(rule.tables[0].contentHash).slice(0, 12));
    expect(within(tables).queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect((updateMutateAsync.mock.calls[0][0] as SavedPayload).ruleSchema.tables).toEqual(
      rule.tables
    );
  });

  it("amountPolicy للنفقة: الحد الأدنى 1,200 (حسم nafaqa-minimum-amount) والحد الأعلى والعدد المضروب، والفارغ يُحفظ null، والسالب يُمنع", async () => {
    extra.detail = detailWith(nafaqaRule(), {
      voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } },
    });
    await openEditor();
    goToStep(4);
    const section = screen.getByTestId("amount-policy");
    expect(section.textContent).not.toContain("tpl.test.1133");
    const minimum = within(section).getByLabelText(/أقل مبلغ للنفقة/, FIELD) as HTMLInputElement;
    expect(minimum.value).toBe("1200");
    expect(minimum.getAttribute("inputmode")).toBe("decimal");
    expect(minimum.getAttribute("dir")).toBe("ltr");
    const threshold = within(section).getByLabelText(
      /حد الاعتماد الأعلى/,
      FIELD
    ) as HTMLInputElement;
    expect(threshold.value).toBe("");
    expect(threshold.getAttribute("inputmode")).toBe("decimal");
    expect(threshold.getAttribute("dir")).toBe("ltr");
    // مع الحد الأدنى لا حجز: الحد الأعلى الفارغ يعني اعتمادًا عاديًا لكل مبلغ.
    expect(section.textContent).toContain("كل مبلغ معتمد اعتمادًا عاديًا");
    const concept = within(section).getByLabelText(
      /العدد المضروب في حد الفرد/,
      FIELD
    ) as HTMLSelectElement;
    expect(concept.value).toBe("dependents");
    const save = () => screen.getByRole("button", { name: "حفظ المسودة" }) as HTMLButtonElement;
    fireEvent.change(threshold, { target: { value: "-5" } });
    expect(threshold.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById((threshold.getAttribute("aria-describedby") ?? "").split(" ").at(-1)!)
        ?.textContent
    ).toContain("رقمًا غير سالب");
    expect(save().disabled).toBe(true);
    fireEvent.change(threshold, { target: { value: "" } });
    fireEvent.change(minimum, { target: { value: "-1" } });
    expect(minimum.getAttribute("aria-invalid")).toBe("true");
    expect(save().disabled).toBe(true);
    // بلا حد أدنى يعود سلوك المعلّق: كل مبلغ محجوز.
    fireEvent.change(minimum, { target: { value: "" } });
    expect(section.textContent).toContain("كل مبلغ محجوز");
    fireEvent.change(minimum, { target: { value: "1,200" } });
    fireEvent.change(concept, { target: { value: "children" } });
    fireEvent.click(save());
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect((updateMutateAsync.mock.calls[0][0] as SavedPayload).ruleSchema.amountPolicy).toEqual({
      higherTierAbove: null,
      minimumAmount: 1200,
      multiplierConcept: "children",
    });
  });

  it("نسخة v2 بلا جدول مبلغ ولا قاعدة جدولية: لا قسم لمعاملات المبلغ ولا قائمة جداول", async () => {
    extra.detail = detailWith(
      structuredClone(conditionProgramTemplates.debts) as unknown as Record<string, unknown>
    );
    await openEditor();
    goToStep(4);
    expect(screen.queryByTestId("amount-policy")).toBeNull();
    expect(screen.queryByTestId("policy-tables")).toBeNull();
  });
});
