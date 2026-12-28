import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// زر «؟» يحمل اسم الحقل في اسمه المقروء، فالبحث بنمط جزئي عن اسم الحقل يطابقه أيضًا؛ نقصر البحث على الحقل نفسه.
const FIELD = { selector: "input, select, textarea" };

/**
 * خطوة المحرر لا تزيد على ثلاث شاشات جوال. منشئ الشروط المضغوط (صف من سطر بالقوة وأثر «لا» يفتح درجًا
 * بالحقول الكاملة)، وخطوة القرار لنمط النقاط جزآن، وملاحظات الخطوة غير الحاجبة مطوية بعددها، ونتائج المدقق في المراجعة مجمعة بخطوتها، والمصادر
 * مطوية؛ وحالات التحميل والخطأ والفراغ في لوحة السياسات، والنشر الفوري في ActionBar.
 */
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

const s = vi.hoisted(() => ({
  queue: { isLoading: false, error: null, data: [] } as {
    isLoading: boolean;
    error: { message: string } | null;
    data: unknown[] | undefined;
  },
  policies: { isLoading: false, error: null } as {
    isLoading: boolean;
    error: { message: string } | null;
  },
  versions: { isLoading: false, error: null, data: null } as {
    isLoading: boolean;
    error: { message: string } | null;
    data: unknown[] | null;
  },
  findings: { isLoading: false, error: null, data: [] } as {
    isLoading: boolean;
    error: { message: string } | null;
    data: unknown[] | undefined;
  },
  rules: { isLoading: false, error: null } as {
    isLoading: boolean;
    error: { message: string } | null;
  },
  detail: null as null | Record<string, unknown>,
  user: { id: 9, role: "staff", roles: ["approval_authority"], name: "معتمد" } as Record<
    string,
    unknown
  >,
  refetch: {
    queue: vi.fn(),
    versions: vi.fn(),
    findings: vi.fn(),
    policies: vi.fn(),
    rules: vi.fn(),
  },
  publish: vi.fn(),
  publishOptions: null as null | { onSuccess?: (result: { message: string }) => void },
  updateDraft: vi.fn(),
}));
const type = { id: 1, code: "nafaqa", name: "نفقة شهرية", description: "دعم أسري", isArchived: 0 };
const draftVersion = {
  id: 5,
  policyId: 1,
  versionNumber: 2,
  status: "draft",
  changeSummary: "تعديل واضح للمسودة",
  createdByUserId: 7,
  updatedByUserId: 8,
};
const olderDraft = {
  id: 3,
  policyId: 1,
  versionNumber: 1,
  status: "draft",
  changeSummary: "مسودة أقدم",
  createdByUserId: 7,
  updatedByUserId: 7,
};
const v1Detail = () => ({
  policy: { id: 1, name: "معيار نفقة", description: "وصف", supportTypeId: 1 },
  supportType: type,
  sources: [
    {
      sourceKey: "nafaqa",
      title: "لائحة النفقة",
      institutionalInterpretation: "تفسير مصدر قاعدة الدخل.",
      executionMode: "automatic",
    },
  ],
  version: {
    ...draftVersion,
    fieldSchema: {
      traceabilityVersion: 1,
      fields: [
        {
          id: "income",
          dictionaryKey: "income",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          sectionAr: "الدخل",
        },
      ],
      requiredDocuments: [],
    },
    ruleSchema: {
      threshold: 20,
      factors: [
        {
          id: "income",
          fieldId: "income",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          sourceKey: "nafaqa",
          bands: [
            {
              id: "income-range",
              label: "من 0 فأكثر",
              min: 0,
              score: 20,
              explanation: "تفسير",
              effect: { type: "score", message: "إضافة نقاط." },
            },
          ],
        },
      ],
      exceptions: [],
    },
  },
});

vi.mock("@/lib/trpc", () => ({
  trpc: {
    supportTypes: {
      list: { useQuery: () => ({ data: [type], isLoading: false, refetch: vi.fn() }) },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
    },
    criteria: {
      list: {
        useQuery: () => ({
          data:
            s.policies.isLoading || s.policies.error
              ? undefined
              : [
                  {
                    policy: { id: 1, name: "معيار نفقة", description: "وصف", supportTypeId: 1 },
                    supportType: type,
                    activeVersionId: 4,
                  },
                ],
          isLoading: s.policies.isLoading,
          error: s.policies.error,
          refetch: s.refetch.policies,
        }),
      },
      listVersions: {
        useQuery: () => ({
          data:
            s.versions.isLoading || s.versions.error
              ? undefined
              : (s.versions.data ?? [draftVersion]),
          isLoading: s.versions.isLoading,
          error: s.versions.error,
          refetch: s.refetch.versions,
        }),
      },
      validateDraft: {
        useQuery: () => ({
          data: s.findings.data,
          isLoading: s.findings.isLoading,
          error: s.findings.error,
          refetch: s.refetch.findings,
        }),
      },
      suspendIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      resumeIntake: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      versionRules: {
        useQuery: () => ({
          data:
            s.rules.isLoading || s.rules.error
              ? undefined
              : { rules: [], current: "submitted_at", defaultRule: "submitted_at" },
          isLoading: s.rules.isLoading,
          error: s.rules.error,
          refetch: s.refetch.rules,
        }),
      },
      setVersionRule: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null, data: undefined }),
      },
      getVersion: {
        useQuery: () => ({
          data: s.detail ? structuredClone(s.detail) : undefined,
          isLoading: false,
          isFetching: false,
          refetch: vi.fn(),
        }),
      },
      automationStatus: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      compareVersions: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      createDraft: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) },
      updateDraft: {
        useMutation: () => ({ mutateAsync: s.updateDraft, isPending: false, error: null }),
      },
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
        useMutation: (options: { onSuccess?: (result: { message: string }) => void }) => {
          s.publishOptions = options;
          return { mutate: s.publish, mutateAsync: vi.fn(), isPending: false, error: null };
        },
      },
    },
    decisionRegister: {
      list: { useQuery: () => ({ data: { items: [] }, isLoading: false, error: null }) },
    },
    applications: {
      reviewQueue: {
        useQuery: () => ({
          data: s.queue.data ? { items: s.queue.data, nextCursor: null } : undefined,
          isLoading: s.queue.isLoading,
          error: s.queue.error,
          refetch: s.refetch.queue,
        }),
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
  useAuth: () => ({ isAuthenticated: true, loading: false, user: s.user }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import AdminDashboard, { decisionPartOf } from "@/pages/AdminDashboard";
import ConditionsBuilder, {
  BLOCK_REQUIRES_MANDATORY,
  conditionsDraftFrom,
  type ConditionsDraft,
} from "@/components/ConditionsBuilder";
import { EditorSteps } from "@/components/programEditor/EditorSteps";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import { CONDITION_EFFECT_LABELS_AR, STRENGTH_LABELS_AR } from "@shared/presentationLabels";

const reset = () => {
  cleanup();
  vi.clearAllMocks();
  s.queue = { isLoading: false, error: null, data: [] };
  s.policies = { isLoading: false, error: null };
  s.versions = { isLoading: false, error: null, data: null };
  s.findings = { isLoading: false, error: null, data: [] };
  s.rules = { isLoading: false, error: null };
  s.detail = null;
  s.publishOptions = null;
  s.user = { id: 9, role: "staff", roles: ["approval_authority"], name: "معتمد" };
  window.history.replaceState({}, "", "/");
};
const tab = (name: RegExp) => screen.getByRole("tab", { name });

function CompactBuilder({
  initial,
  findings = [] as unknown[],
}: {
  initial: ConditionsDraft;
  findings?: unknown[];
}) {
  const [value, setValue] = useState(initial);
  return (
    <ConditionsBuilder
      compact
      value={value}
      onChange={setValue}
      openDecisionCodes={new Set()}
      sources={[{ sourceKey: "tpl.debts.cond.4", title: "سداد الديون" }]}
      findings={findings as never}
    />
  );
}

describe("منشئ الشروط المضغوط", () => {
  afterEach(reset);

  it("كل شرط صف من سطر بنصه وقوته وأثر «لا»، والأجزاء الثلاثة بتبويباتها وأعدادها", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.debts);
    render(<CompactBuilder initial={draft} />);
    const builder = screen.getByTestId("conditions-builder");
    expect(builder.getAttribute("data-compact")).toBe("true");
    // لا بطاقات مفتوحة ولا حقول في القائمة: كل التحرير في الدرج.
    expect(within(builder).queryAllByTestId("builder-card")).toEqual([]);
    expect(builder.querySelectorAll("input,select,textarea").length).toBe(0);
    const rows = within(builder).getAllByTestId("builder-row");
    expect(rows).toHaveLength(draft.conditions.length);
    const first = draft.conditions[0];
    expect(rows[0].textContent).toContain(first.label);
    expect(rows[0].textContent).toContain(STRENGTH_LABELS_AR[first.strength]);
    expect(rows[0].textContent).toContain(CONDITION_EFFECT_LABELS_AR[first.whenFalse]);
    expect(rows.every(row => row.className.split(" ").includes("min-h-11"))).toBe(true);
    expect(tab(/^الشروط/).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tab(/^الضوابط/));
    expect(within(builder).getAllByTestId("builder-row")).toHaveLength(draft.controls.length);
    fireEvent.click(tab(/^المجموعات والتوجيهات/));
    expect(within(builder).queryAllByTestId("builder-row")).toHaveLength(
      draft.groups.length + draft.guidance.length
    );
  });

  it("الصف يفتح درج الحقول الكاملة، والتعديل فيه يصل إلى الصف، والحذف من الدرج يُتراجع عنه", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.debts);
    render(<CompactBuilder initial={draft} />);
    fireEvent.click(screen.getAllByTestId("builder-row")[0]);
    const sheet = screen.getByTestId("builder-sheet");
    expect(within(sheet).getByLabelText("هل هذا البند ملزم؟")).toBeTruthy();
    expect(within(sheet).getByRole("radiogroup", { name: /ماذا يحدث إن كان «لا»/ })).toBeTruthy();
    expect(
      within(sheet).getByRole("radiogroup", { name: /ماذا يحدث إن كان «غير معروف»/ })
    ).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText("نص الشرط"), {
      target: { value: "نص شرط معدل" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "تم" }));
    expect(screen.queryByTestId("builder-sheet")).toBeNull();
    expect(screen.getAllByTestId("builder-row")[0].textContent).toContain("نص شرط معدل");
    fireEvent.click(screen.getAllByTestId("builder-row")[0]);
    fireEvent.click(
      within(screen.getByTestId("builder-sheet")).getByRole("button", { name: /^حذف شرط/ })
    );
    expect(screen.getAllByTestId("builder-row")).toHaveLength(draft.conditions.length - 1);
    fireEvent.click(
      within(screen.getByTestId("undo-removal")).getByRole("button", { name: "تراجع" })
    );
    expect(screen.getAllByTestId("builder-row")).toHaveLength(draft.conditions.length);
    expect(screen.getAllByTestId("builder-row")[0].textContent).toContain("نص شرط معدل");
  });

  it("الصف الذي عليه تنبيه يُعلَّم بعدده، والتبويب بعدد تنبيهاته، وتنبيهات قبل الحفظ ونتائج المدقق مطوية بعددها", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.debts);
    const index = draft.conditions.findIndex(condition => condition.strength !== "mandatory");
    draft.conditions[index] = { ...draft.conditions[index], whenFalse: "block" };
    const findings = [
      {
        severity: "error",
        code: "condition_x",
        messageAr: "ملاحظة على الشرط.",
        path: `ruleSchema.conditions[${index}].strength`,
      },
    ];
    render(<CompactBuilder initial={draft} findings={findings} />);
    const row = screen.getAllByTestId("builder-row")[index];
    expect(within(row).getByTestId("row-alert-count").textContent).toBe("2");
    expect(row.className).toContain("rose");
    expect(tab(/^الشروط/).textContent).toContain("تنبيهات");
    // تنبيهات ما قبل الحفظ تمنع الحفظ، فلا تبدأ مطوية أبدًا.
    const issues = screen.getByTestId("builder-issues") as HTMLDetailsElement;
    expect(issues.tagName).toBe("DETAILS");
    expect(issues.open).toBe(true);
    expect(issues.textContent).toContain(BLOCK_REQUIRES_MANDATORY);
    const validator = screen.getByTestId("validator-findings") as HTMLDetailsElement;
    expect(validator.tagName).toBe("DETAILS");
    expect(validator.open).toBe(false);
    expect(validator.querySelector("summary")?.textContent).toContain("1");
    // الدرج يعرض التنبيه ونتيجة المدقق الخاصين بالشرط بجوار حقوله.
    fireEvent.click(row);
    const sheet = screen.getByTestId("builder-sheet");
    expect(sheet.textContent).toContain(BLOCK_REQUIRES_MANDATORY);
    expect(sheet.textContent).toContain("ملاحظة على الشرط.");
  });

  it("يُفتح أول جزء عليه تنبيه: تنبيه في المجموعات وحدها يفتح تبويبها، وتنبيهات قبل الحفظ مفتوحة", () => {
    const draft = conditionsDraftFrom(conditionProgramTemplates.health);
    expect(draft.groups.length).toBeGreaterThan(0);
    const { emptyPolicy: _empty, ...group } = draft.groups[0];
    draft.groups[0] = group as (typeof draft.groups)[0];
    render(<CompactBuilder initial={draft} />);
    expect(tab(/^الشروط/).textContent).not.toContain("تنبيهات");
    expect(tab(/^الضوابط/).textContent).not.toContain("تنبيهات");
    expect(tab(/^المجموعات والتوجيهات/).getAttribute("aria-selected")).toBe("true");
    expect(tab(/^الشروط/).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("region", { name: "المجموعات" })).toBeTruthy();
    const issues = screen.getByTestId("builder-issues") as HTMLDetailsElement;
    expect(issues.open).toBe(true);
    expect(issues.textContent).toContain("اختر ماذا يحدث إن لم ينطبق أي عضو");
  });

  it("بلا تنبيهات يبدأ بالشروط ولا تظهر تنبيهات قبل الحفظ", () => {
    render(<CompactBuilder initial={conditionsDraftFrom(conditionProgramTemplates.debts)} />);
    expect(tab(/^الشروط/).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("builder-issues")).toBeNull();
  });

  it("إضافة شرط تفتح درجه مباشرة ليُكتب نصه", () => {
    render(<CompactBuilder initial={{ conditions: [], controls: [], groups: [], guidance: [] }} />);
    expect(screen.getByText("لا شروط بعد.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "أضف شرطًا" }));
    expect(screen.getAllByTestId("builder-row")).toHaveLength(1);
    expect(within(screen.getByTestId("builder-sheet")).getByLabelText("نص الشرط")).toBeTruthy();
  });
});

describe("ملاحظات الخطوة", () => {
  afterEach(reset);

  it("ما يمنع الحفظ ظاهر، وما يمنع النشر وحده وملاحظات المدقق مطوية بسطر عدّ", () => {
    render(
      <EditorSteps
        current="decision"
        onStepChange={vi.fn()}
        focusToken={0}
        findings={[
          {
            severity: "error",
            code: "x",
            messageAr: "خطأ من المدقق.",
            path: "ruleSchema.factors[0]",
            stage: "publish",
          } as never,
        ]}
        issues={[
          { step: "decision", message: "خطأ يمنع الحفظ.", blocking: true },
          { step: "decision", message: "ناقص قبل النشر.", blocking: false },
        ]}
        bar={{
          onBack: vi.fn(),
          onNext: vi.fn(),
          onSave: vi.fn(),
          busy: false,
          saveDisabled: false,
          error: null,
          onRetry: vi.fn(),
        }}
      >
        <p>محتوى</p>
      </EditorSteps>
    );
    const notes = screen.getByTestId("step-notes");
    expect(within(notes).getByRole("alert").textContent).toContain("خطأ يمنع الحفظ.");
    const more = screen.getByTestId("step-notes-more") as HTMLDetailsElement;
    expect(more.open).toBe(false);
    expect(more.querySelector("summary")?.textContent).toBe(
      "يلزم قبل النشر (1) · ملاحظات المدقق (1، منها 1 تمنع النشر)"
    );
    expect(more.textContent).toContain("ناقص قبل النشر.");
    expect(more.textContent).toContain("خطأ من المدقق.");
    expect(more.querySelector("summary")?.className).toContain("min-h-11");
  });
});

describe("لوحة السياسات: حالات التحميل والخطأ والفراغ", () => {
  afterEach(reset);

  it("طلبات المراجعة: التحميل والخطأ لا يُعرضان «لا طلبات»، والفراغ حالة فراغ", () => {
    window.history.replaceState({}, "", "/admin?tab=requests");
    s.user = { id: 9, role: "staff", roles: ["researcher"], name: "باحث" };
    s.queue = { isLoading: true, error: null, data: undefined };
    const { rerender } = render(<AdminDashboard />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    expect(screen.queryByText("لا توجد طلبات للمراجعة حاليًا.")).toBeNull();
    s.queue = { isLoading: false, error: { message: "انقطع الاتصال" }, data: undefined };
    rerender(<AdminDashboard />);
    expect(screen.getByTestId("error-state").textContent).toContain("انقطع الاتصال");
    expect(screen.queryByText("لا توجد طلبات للمراجعة حاليًا.")).toBeNull();
    fireEvent.click(
      within(screen.getByTestId("error-state")).getByRole("button", { name: "إعادة المحاولة" })
    );
    expect(s.refetch.queue).toHaveBeenCalledTimes(1);
    s.queue = { isLoading: false, error: null, data: [] };
    rerender(<AdminDashboard />);
    expect(screen.getByTestId("empty-state").textContent).toContain(
      "لا توجد طلبات للمراجعة حاليًا."
    );
  });

  it("المعايير ونسخها: تحميل القائمة وفشل النسخ بحالتيهما وإعادة المحاولة، وفراغ النسخ", () => {
    window.history.replaceState({}, "", "/admin?tab=criteria");
    s.policies = { isLoading: true, error: null };
    const { rerender } = render(<AdminDashboard />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    s.policies = { isLoading: false, error: { message: "رفض الخادم" } };
    rerender(<AdminDashboard />);
    expect(screen.getByTestId("error-state").textContent).toContain("رفض الخادم");
    s.policies = { isLoading: false, error: null };
    s.versions = { isLoading: false, error: { message: "تعذر الوصول" }, data: null };
    rerender(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.getByTestId("error-state").textContent).toContain("تعذر الوصول");
    fireEvent.click(
      within(screen.getByTestId("error-state")).getByRole("button", { name: "إعادة المحاولة" })
    );
    expect(s.refetch.versions).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    s.versions = { isLoading: false, error: null, data: [] };
    rerender(<AdminDashboard />);
    expect(screen.getByTestId("empty-state").textContent).toContain("لا نسخ لهذا المعيار بعد.");
  });

  it("فشل فحص المدقق تنبيه بسببه وإعادة محاولة، لا «لا ملاحظات»؛ وفشل قاعدة الاختيار حالة خطأ", () => {
    window.history.replaceState({}, "", "/admin?tab=criteria");
    s.findings = { isLoading: false, error: { message: "انتهت المهلة" }, data: undefined };
    s.rules = { isLoading: false, error: { message: "قاعدة غير متاحة" } };
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    const alert = screen.getByTestId("findings-error");
    expect(alert.textContent).toContain("انتهت المهلة");
    expect(screen.queryByText("لا ملاحظات على هذه النسخة.")).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "أعد المحاولة" }));
    expect(s.refetch.findings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "قاعدة اختيار النسخة" }).textContent).toContain(
      "قاعدة غير متاحة"
    );
  });

  it("النشر الفوري في ActionBar للمسودة الأحدث، ويمكن جعل مسودة أقدم هدفه", () => {
    window.history.replaceState({}, "", "/admin?tab=criteria");
    s.versions = { isLoading: false, error: null, data: [draftVersion, olderDraft] };
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.getAllByTestId("action-bar")).toHaveLength(1);
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "نشر الآن" })
    );
    expect(s.publish).toHaveBeenLastCalledWith({ versionId: 5 });
    fireEvent.click(screen.getByRole("button", { name: "انشر هذه النسخة بدلًا منها" }));
    expect(screen.getAllByTestId("action-bar")).toHaveLength(1);
    expect(screen.getByTestId("action-bar").textContent).toContain("ينشر النسخة 1");
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "نشر الآن" })
    );
    expect(s.publish).toHaveBeenLastCalledWith({ versionId: 3 });
  });

  it("بعد نجاح النشر لا ينتقل شريط «نشر الآن» إلى مسودة أخرى حتى تُختار صراحة", () => {
    window.history.replaceState({}, "", "/admin?tab=criteria");
    s.versions = { isLoading: false, error: null, data: [draftVersion, olderDraft] };
    const { rerender } = render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "نشر الآن" })
    );
    expect(s.publish).toHaveBeenLastCalledWith({ versionId: 5 });
    act(() => {
      s.publishOptions?.onSuccess?.({ message: "نُشرت النسخة." });
    });
    // يعيد الجلب النسخ: المنشورة خرجت من المسودات، وبقيت المسودة الأقدم.
    s.versions = {
      isLoading: false,
      error: null,
      data: [{ ...draftVersion, status: "published" }, olderDraft],
    };
    rerender(<AdminDashboard />);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "نشر الآن" })).toBeNull();
    expect(screen.queryByTestId("action-bar-spacer")).toBeNull();
    expect(screen.queryByTestId("publish-target-note")).toBeNull();
    expect(s.publish).toHaveBeenCalledTimes(1);
    // الاختيار الصريح وحده يعيد الشريط للمسودة المختارة.
    fireEvent.click(screen.getByRole("button", { name: "انشر هذه النسخة بدلًا منها" }));
    expect(screen.getAllByTestId("action-bar")).toHaveLength(1);
    expect(screen.getByTestId("action-bar").textContent).toContain("ينشر النسخة 1");
    fireEvent.click(
      within(screen.getByTestId("action-bar")).getByRole("button", { name: "نشر الآن" })
    );
    expect(s.publish).toHaveBeenLastCalledWith({ versionId: 3 });
  });
});

describe("خطوات المحرر بلا تجاوز للشاشات", () => {
  afterEach(reset);
  const openSaved = async () => {
    s.user = { id: 7, role: "staff", roles: ["policy_officer"], name: "موظف" };
    s.detail = v1Detail();
    window.history.replaceState({}, "", "/admin?tab=criteria");
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
  };
  const goToStep = (number: number) =>
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^الخطوة ${number}:`) }));

  it("خطوة القرار لنمط النقاط جزآن: الحد والعوامل، ثم الشرائح وأثرها", async () => {
    await openSaved();
    goToStep(3);
    expect(tab(/^العوامل والحد/).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText(/النقاط المطلوبة للقبول/, FIELD)).toBeTruthy();
    expect(screen.getByLabelText(/مفهوم من القاموس/, FIELD)).toBeTruthy();
    expect(screen.queryByText("الشرائح والنطاقات التي تغيّر النقاط")).toBeNull();
    fireEvent.click(tab(/^الشرائح والأثر/));
    expect(screen.getByText("الشرائح والنطاقات التي تغيّر النقاط")).toBeTruthy();
    expect(screen.queryByLabelText(/النقاط المطلوبة للقبول/, FIELD)).toBeNull();
  });

  it("«التالي» مع خطأ يمنع الحفظ في الشرائح ينقل إلى جزئها ويركّز على الحقل غير الصالح", async () => {
    await openSaved();
    goToStep(3);
    fireEvent.click(tab(/^الشرائح والأثر/));
    fireEvent.change(screen.getByPlaceholderText("بدون حد"), { target: { value: "-5" } });
    fireEvent.click(tab(/^العوامل والحد/));
    expect(tab(/^الشرائح والأثر/).textContent).toContain("تنبيهات");
    fireEvent.click(screen.getByRole("button", { name: "التالي" }));
    expect(tab(/^الشرائح والأثر/).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true"));
    expect(s.updateDraft).not.toHaveBeenCalled();
  });

  it("المراجعة: نتائج المدقق مجمعة بخطوتها ومطوية بعددها، والمصادر مطوية بعددها", async () => {
    s.findings = {
      isLoading: false,
      error: null,
      data: [
        {
          severity: "error",
          code: "a",
          messageAr: "خطأ في الشرائح.",
          path: "ruleSchema.factors[0]",
        },
        {
          severity: "warning",
          code: "b",
          messageAr: "تنبيه في الأسئلة.",
          path: "fieldSchema.fields[0]",
        },
        {
          severity: "warning",
          code: "c",
          messageAr: "تنبيه آخر في الشرائح.",
          path: "ruleSchema.factors[0].bands[0]",
        },
      ],
    };
    await openSaved();
    goToStep(6);
    const decision = screen.getByTestId("findings-group-decision") as HTMLDetailsElement;
    expect(decision.open).toBe(false);
    expect(decision.querySelector("summary")?.textContent).toContain("القرار");
    expect(decision.querySelector("summary")?.textContent).toContain("2 ملاحظة");
    expect(decision.querySelector("summary")?.textContent).toContain("1 تمنع النشر");
    expect((screen.getByTestId("findings-group-questions") as HTMLDetailsElement).open).toBe(false);
    const sources = screen.getByTestId("sources-section") as HTMLDetailsElement;
    expect(sources.open).toBe(false);
    // «نصوص البنود وتفسيرها» بعدد البنود.
    expect(sources.querySelector("summary")?.textContent).toContain("عدد البنود: 1");
    expect(screen.getByText("الحفظ لا ينشر النسخة.")).toBeTruthy();
  });

  it("المصدر الجديد يبقى مفتوحًا أثناء الكتابة فيه: لا يُطوى القسم ولا البطاقة ولا يفقد الحقل تركيزه", async () => {
    await openSaved();
    goToStep(6);
    const section = screen.getByTestId("sources-section") as HTMLDetailsElement;
    fireEvent.click(section.querySelector("summary") as HTMLElement);
    await waitFor(() => expect(section.open).toBe(true));
    fireEvent.click(within(section).getByRole("button", { name: /أضف بندًا/ }));
    const titles = within(section).getAllByLabelText(/اسم البند/, FIELD);
    const title = titles[titles.length - 1] as HTMLInputElement;
    const card = title.closest("details") as HTMLDetailsElement;
    expect(card).not.toBe(section);
    expect(card.open).toBe(true);
    fireEvent.change(title, { target: { value: "لائحة دعم الإيجار" } });
    const textarea = within(card).getByLabelText(
      /كيف يطبّق الباحث هذا البند/,
      FIELD
    ) as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "ت" } });
    expect(textarea.value).toBe("ت");
    expect(card.open).toBe(true);
    expect((screen.getByTestId("sources-section") as HTMLDetailsElement).open).toBe(true);
    expect(document.body.contains(textarea)).toBe(true);
    expect(document.activeElement).toBe(textarea);
  });

  it("تصنيف ملاحظات القرار إلى جزئيهما", () => {
    // رسالة الحد باسمه المعتمد «النقاط المطلوبة للقبول».
    expect(decisionPartOf({ message: "النقاط المطلوبة للقبول رقم غير سالب، مثل 65." })).toBe(
      "factors"
    );
    expect(decisionPartOf({ message: "اربط سؤال «الدخل» ببند من «نصوص البنود وتفسيرها»." })).toBe(
      "factors"
    );
    expect(decisionPartOf({ message: "النطاق «أ» غير صحيح أو فارغ؛ راجع الحدين." })).toBe("bands");
    expect(decisionPartOf({ message: "يوجد تداخل بين «أ» و«ب» في سؤال «الدخل»." })).toBe("bands");
  });
});
