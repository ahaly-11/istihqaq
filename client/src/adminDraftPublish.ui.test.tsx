import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// زر «؟» يحمل اسم الحقل في اسمه المقروء، فالبحث بنمط جزئي عن اسم الحقل يطابقه أيضًا؛ نقصر البحث على الحقل نفسه.
const FIELD = { selector: "input, select, textarea" };
import { AuditViewerContext } from "@/components/DecisionCode";
import { DECISION_TITLES_AR, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { FIELD_HELP } from "@/lib/fieldHelp";

const publishMutate = vi.fn();
/** حالة: نتائج المدقق، والنسخ المعروضة، ومتابعات الإجراءات الجديدة. */
const extra = vi.hoisted(() => ({
  findings: [] as unknown[],
  versions: null as unknown[] | null,
  suspend: vi.fn(),
  resume: vi.fn(),
  setRule: vi.fn(),
  createDraft: vi.fn(),
  detail: null as unknown,
  fields: null as unknown[] | null,
  automation: [] as unknown[],
  automationError: null as null | { message: string },
}));
const auth = vi.hoisted(() => ({ id: 7, roles: ["policy_officer"] as string[] }));
const publishMutateAsync = vi.fn().mockResolvedValue({
  success: true,
  replacedVersionId: 4,
  message: "نُشرت النسخة الجديدة وأوقفت النسخة 4 لهذا النوع حتى لا تتداخل قراءتان للطلب نفسه.",
});
const updateMutateAsync = vi.fn().mockResolvedValue({ success: true });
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
const previousVersion = {
  id: 4,
  policyId: 1,
  versionNumber: 1,
  status: "retired",
  changeSummary: "نسخة سابقة",
};
const comparisonData = {
  baseline: { versionNumber: 1, status: "retired", changeSummary: "نسخة سابقة" },
  comparison: { versionNumber: 2, status: "draft", changeSummary: "تعديل واضح للمسودة" },
  summary: { additions: 0, removals: 0, modifications: 1 },
  changes: [
    {
      section: "المنفعة والسقف",
      label: "قاعدة المنفعة",
      before: "السقف 16500",
      after: "السقف 12800",
      kind: "changed" as const,
    },
  ],
};
const versionDetail = {
  policy: { id: 1, name: "معيار نفقة", supportTypeId: 1 },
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
        { id: "income", label: "الدخل", kind: "numeric_band", stage: "applicant", required: true },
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
              policy: { id: 1, name: "معيار نفقة", supportTypeId: 1 },
              supportType: type,
              activeVersionId: 4,
              activeVersionNumber: 1,
              activeVersionPolicyId: 1,
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      listVersions: {
        useQuery: () => ({
          data: extra.versions ?? [draftVersion, previousVersion],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      validateDraft: { useQuery: () => ({ data: extra.findings, isLoading: false }) },
      suspendIntake: {
        useMutation: () => ({ mutate: extra.suspend, isPending: false, error: null }),
      },
      resumeIntake: {
        useMutation: () => ({ mutate: extra.resume, isPending: false, error: null }),
      },
      versionRules: {
        useQuery: () => ({
          data: { rules: [], current: "submitted_at", defaultRule: "submitted_at" },
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      setVersionRule: {
        useMutation: () => ({
          mutate: extra.setRule,
          isPending: false,
          error: null,
          data: undefined,
        }),
      },
      getVersion: { useQuery: () => ({ data: extra.detail ?? versionDetail, isLoading: false }) },
      // حالة الأتمتة لكل منتج في قائمة السياسات.
      automationStatus: {
        useQuery: () =>
          extra.automationError
            ? { data: undefined, isLoading: false, error: extra.automationError }
            : { data: extra.automation, isLoading: false, error: null },
      },
      compareVersions: {
        useQuery: () => ({ data: comparisonData, isLoading: false, error: null }),
      },
      createDraft: {
        useMutation: () => ({ mutateAsync: extra.createDraft, isPending: false, error: null }),
      },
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
        useMutation: (options?: {
          onSuccess?: (result: {
            success: boolean;
            replacedVersionId: number;
            message: string;
          }) => void;
        }) => ({
          mutate: (input: { versionId: number }) => {
            publishMutate(input);
            void publishMutateAsync(input).then(
              (result: { success: boolean; replacedVersionId: number; message: string }) =>
                options?.onSuccess?.(result)
            );
          },
          mutateAsync: publishMutateAsync,
          isPending: false,
          error: null,
        }),
      },
    },
    // PolicyRuleV2Sections في المحرر يقرأ سجل القرارات (التاريخ المرجعي الصريح محروس).
    decisionRegister: {
      list: { useQuery: () => ({ data: { items: [] }, isLoading: false, error: null }) },
    },
    applications: {
      reviewQueue: {
        useQuery: () => ({ data: { items: [], nextCursor: null }, isLoading: false }),
      },
    },
    policyCatalog: {
      listFields: {
        useQuery: () => ({
          data: extra.fields ?? [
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
    user: { id: auth.id, role: "staff", roles: auth.roles, name: "موظف" },
  }),
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { policyTemplatesV2 } from "../../server/rulesEngine";
import {
  AUTOMATION_PART_LABELS_AR,
  BENEFIT_RULE_TYPE_LABELS_AR,
  HALF_ORDER_LABELS_AR,
} from "@shared/presentationLabels";
import AdminDashboard, {
  conceptValueSchema,
  describeHalfOpenBand,
  describeValueSchema,
  preservedRuleNotes,
  halfOpenBandIssues,
  halfOpenBandWarnings,
  hiddenWorkflowSettings,
  publishSeparationIssue,
  scheduleIssue,
  toRuleSchemaV2,
  toWorkflowSchema,
  versionStatusLabel,
  workflowDraftFrom,
  workflowDraftIssues,
  workflowSchemaForSave,
  higherTierAboveOf,
} from "@/pages/AdminDashboard";

/** خطوات المحرر: 1 البرنامج، 2 الأسئلة، 3 القرار، 4 المبلغ والجداول، 5 المستندات والمراحل، 6 المراجعة. */
const goToStep = (number: number) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^الخطوة ${number}:`) }));
/** خطوة القرار لنمط النقاط جزآن («العوامل والحد» و«الشرائح والأثر»)، ويُفتح الجزء بتبويبه. */
const showPart = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

/** workflowSchema محفوظ فيه مفاتيح لا يعرضها المحرر: يجب أن تبقى بعد الفتح والحفظ. */
const RICH_WORKFLOW = {
  completion: {
    windowDays: 30,
    reminderDaysBeforeDue: [7, 1],
    researcherMayExtend: true,
    resumeWindowDays: 14,
  },
  appeal: { windowDays: 30 },
  entitlement: { months: 6, reverificationLeadDays: 30 },
  evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
  committeeViewableDocumentTypes: ["identity", "income_proof"],
  materialChange: { allowChairConfirmMinor: false },
  voting: {
    committeeCode: "rent",
    required: true,
    chairCastingVote: false,
    unanimityBasis: "all_members",
    moreInformationTieRule: "procedural_no_vote",
    scoreMapping: { unanimous: 25, majority: 12, minority: 0 },
  },
  presentationGate: { mode: "none" },
};

describe("نشر المسودة المحفوظة من لوحة الإدارة", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    auth.id = 7;
    auth.roles = ["policy_officer"];
    extra.findings = [];
    extra.versions = null;
    extra.detail = null;
    extra.fields = null;
    extra.automation = [];
    extra.automationError = null;
    window.history.replaceState({}, "", "/");
  });

  it("يفتح رابط تبويب المسودات محتوى المسودات مباشرة", async () => {
    window.history.replaceState({}, "", "/admin?tab=criteria");
    render(<AdminDashboard />);
    expect(await screen.findByRole("button", { name: /معيار نفقة/ })).toBeTruthy();
    expect(screen.queryByText(/لماذا لا ننشر معيارين/)).toBeNull();
    // رقم النسخة لا معرّف الصف: الصف 4 هو «النسخة 1» من معياره.
    expect(screen.getByRole("button", { name: /معيار نفقة/ }).textContent).toContain(
      "النسخة النشطة: 1"
    );
    expect(document.body.textContent).not.toContain("النسخة النشطة: 4");
  });

  it("يحفظ مسؤول السياسة المسودة دون نشرها ويشرح أن النشر لصاحب اعتماد آخر", async () => {
    render(<AdminDashboard />);
    expect(screen.getByText(/لماذا لا ننشر معيارين لنوع دعم واحد/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.queryByRole("button", { name: "نشر الآن" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    goToStep(3);
    // الجزء الأول: حد الجاهزية المحفوظ (20)؛ والثاني: الشرائح بنقاطها (20) وشرحها.
    expect((screen.getByLabelText(/النقاط المطلوبة للقبول/, FIELD) as HTMLInputElement).value).toBe(
      "20"
    );
    showPart(/^الشرائح والأثر/);
    expect(screen.getByText("الشرائح والنطاقات التي تغيّر النقاط")).toBeTruthy();
    expect(screen.getByText("الحد الأدنى")).toBeTruthy();
    expect(screen.getByText("الحد الأعلى")).toBeTruthy();
    expect(screen.getByText("النقاط", { selector: "label" })).toBeTruthy();
    expect(screen.getByText("لماذا تؤثر هذه الشريحة؟")).toBeTruthy();
    expect(screen.getByText("أثر كل شريحة في مسار الطلب")).toBeTruthy();
    expect(screen.getByText(/الحدّان شاملان/)).toBeTruthy();
    expect((screen.getByLabelText("النقاط") as HTMLInputElement).value).toBe("20");
    expect(screen.getByDisplayValue("تفسير")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("بدون حد"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف نطاقًا" }));
    expect(screen.getByDisplayValue("نطاق جديد")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("نطاق جديد"), { target: { value: "101 فأكثر" } });
    fireEvent.change(
      screen.getByDisplayValue("اشرح بلغة العمل لماذا تؤثر هذه الإجابة في أولوية الدراسة."),
      { target: { value: "يوضح استمرار الحاجة إلى دراسة الدخل." } }
    );
    expect(screen.queryByRole("alert")).toBeNull();
    goToStep(4);
    expect(screen.getByText("قاعدة المنفعة والسقف لهذه النسخة")).toBeTruthy();
    goToStep(6);
    expect(screen.getByText("نصوص البنود وتفسيرها")).toBeTruthy();
    // لا خيار «حفظ ونشر» بعد الآن: المحرر لا ينشر ما حرره (القاعدة 5).
    expect(
      screen.queryByRole("checkbox", { name: /اجعل هذه النسخة المعيار النشط الآن/ })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "حفظ ونشر" })).toBeNull();
    expect(screen.getByText("الحفظ لا ينشر النسخة.")).toBeTruthy();
    // المعالج: الشريط السفلي ثابت وفيه السابق والحفظ (والتالي في غير الخطوة الأخيرة)، لا في آخر الحوار بعد كل الأقسام.
    const footer = screen.getByTestId("draft-editor-footer");
    expect(footer.className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "bottom-0"]));
    expect(footer.contains(screen.getByRole("button", { name: "حفظ المسودة" }))).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "السابق" }))).toBe(true);
    goToStep(5);
    expect(footer.contains(screen.getByRole("button", { name: "التالي" }))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(publishMutateAsync).not.toHaveBeenCalled();
    expect(publishMutate).not.toHaveBeenCalled();
  });

  it("ينشر صاحب الاعتماد مسودة لم ينشئها ولم يحررها، ولا يرى زر التعديل", async () => {
    auth.id = 9;
    auth.roles = ["approval_authority"];
    render(<AdminDashboard />);
    expect(screen.queryByRole("button", { name: "مسودة معيار" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.queryByRole("button", { name: "تعديل" })).toBeNull();
    expect(screen.queryByRole("button", { name: "مسودة جديدة" })).toBeNull();
    expect(screen.getByText("فصل المهام:").parentElement?.textContent).toContain(
      "لا ينشر النسخة من أنشأها أو حررها آخر مرة"
    );
    const publish = screen.getByRole("button", { name: "نشر الآن" });
    expect(publish.hasAttribute("disabled")).toBe(false);
    expect(publish.className).toContain("min-h-11");
    // النشر الفوري إجراء الشاشة الرئيسي في ActionBar الثابت أسفلها.
    expect(screen.getByTestId("action-bar").contains(publish)).toBe(true);
    expect(screen.getByTestId("publish-target-note").textContent).toContain("ينشر هذه النسخة");
    fireEvent.click(publish);
    expect(publishMutate).toHaveBeenCalledWith({ versionId: 5 });
    expect(await screen.findByText(/أوقفت النسخة 4/)).toBeTruthy();
  });

  it("منشئ النسخة يرى قاعدة فصل المهام تنبيهًا لا مانعًا حتى لو حمل الدورين، فالنشر والجدولة متاحان والخادم يقرر بالاحتياطي", () => {
    auth.id = 7;
    auth.roles = ["policy_officer", "approval_authority"];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.getByRole("button", { name: "تعديل" })).toBeTruthy();
    const publish = screen.getByRole("button", { name: "نشر الآن" });
    expect(publish.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "جدولة النشر" }).hasAttribute("disabled")).toBe(
      false
    );
    const reason = document.getElementById(publish.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toContain("أنشأت هذه النسخة، فلا يجوز أن تنشرها بنفسك");
    expect(reason?.textContent).toContain("استثناءً معلنًا");
    fireEvent.click(publish);
    expect(publishMutate).toHaveBeenCalledWith({ versionId: 5 });
  });

  it("آخر محرر للنسخة يرى التنبيه وزر النشر متاح", () => {
    auth.id = 8;
    auth.roles = ["approval_authority"];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.getByRole("button", { name: "نشر الآن" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByText(/حررت هذه النسخة آخر مرة/)).toBeTruthy();
  });

  it("يحسب سبب منع النشر من المنشئ وآخر محرر فقط", () => {
    expect(publishSeparationIssue(7, { createdByUserId: 7, updatedByUserId: 8 })).toContain(
      "أنشأت"
    );
    expect(publishSeparationIssue(8, { createdByUserId: 7, updatedByUserId: 8 })).toContain("حررت");
    expect(publishSeparationIssue(9, { createdByUserId: 7, updatedByUserId: 8 })).toBeNull();
    expect(publishSeparationIssue(9, { createdByUserId: null, updatedByUserId: null })).toBeNull();
    expect(publishSeparationIssue(undefined, { createdByUserId: 7 })).toBeNull();
  });

  it("يبقي محرر الشرائح ظاهرًا وقابلًا للتمرير داخل نافذة الجوال على العروض الصغيرة", async () => {
    for (const width of [320, 360, 390]) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      render(<AdminDashboard />);
      fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
      fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
      fireEvent.click(screen.getByRole("button", { name: "تعديل" }));

      await screen.findByText("تعديل مسودة محفوظة");
      const modal = screen.getByRole("dialog", { name: "محرر مسودة المعيار" });
      expect(modal?.className).toContain("overflow-y-auto");
      expect(modal?.className).toContain("overscroll-contain");
      expect(modal?.className).not.toContain("items-center");
      expect(modal.firstElementChild?.className).toContain("items-start");
      goToStep(3);
      showPart(/^الشرائح والأثر/);
      expect(screen.getByText("أثر كل شريحة في مسار الطلب")).toBeTruthy();
      expect(screen.getByText("الشرائح والنطاقات التي تغيّر النقاط")).toBeTruthy();
      expect(screen.getAllByText("اسم الشريحة").length).toBeGreaterThan(0);
      expect(screen.getByText("الحد الأدنى")).toBeTruthy();
      expect(screen.getByText("الحد الأعلى")).toBeTruthy();
      expect(screen.getByText("النقاط", { selector: "label" })).toBeTruthy();
      expect(screen.getByText("لماذا تؤثر هذه الشريحة؟")).toBeTruthy();
      goToStep(6);
      expect(screen.getByText("نصوص البنود وتفسيرها")).toBeTruthy();
      // أهداف لمس 44px صريحة لكل زر في كل خطوة من المحرر (.flex{min-height:0} يلغي الحد الافتراضي للزر).
      for (const number of [1, 2, 3, 4, 5, 6]) {
        goToStep(number);
        const small = Array.from(modal.querySelectorAll("button"))
          .filter(
            button =>
              !button.className.split(" ").some(name => name === "min-h-11" || name === "min-h-12")
          )
          .map(button => button.textContent || button.getAttribute("aria-label"));
        expect(small, `الخطوة ${number}: أزرار بلا min-h-11`).toEqual([]);
        if (number === 3) {
          // الجزء الآخر من خطوة القرار بأزراره أيضًا.
          showPart(/^العوامل والحد/);
          const other = Array.from(modal.querySelectorAll("button"))
            .filter(
              button =>
                !button.className
                  .split(" ")
                  .some(name => name === "min-h-11" || name === "min-h-12")
            )
            .map(button => button.textContent || button.getAttribute("aria-label"));
          expect(other, "الخطوة 3 (العوامل والحد): أزرار بلا min-h-11").toEqual([]);
        }
      }
      cleanup();
    }
  }, 60_000);

  it("يظهر تحذيرًا حيًا ويمنع الحفظ عندما يتداخل نطاقان", async () => {
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    await screen.findByText("تعديل مسودة محفوظة");
    goToStep(3);
    showPart(/^الشرائح والأثر/);
    fireEvent.change(screen.getByPlaceholderText("بدون حد"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "أضف نطاقًا" }));
    fireEvent.change(screen.getByDisplayValue("101"), { target: { value: "50" } });
    expect(screen.getByText(/يوجد تداخل بين/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "حفظ المسودة" }).hasAttribute("disabled")).toBe(true);
  });

  it("يعرض تقرير مقارنة إصدارين متضمّنًا تغير قاعدة المنفعة والسقف", () => {
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "تقارير المقارنة" }));
    fireEvent.change(screen.getByLabelText("اختر المعيار"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("النسخة المرجعية"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("النسخة المقارنة"), { target: { value: "5" } });
    expect(screen.getByText("قاعدة المنفعة")).toBeTruthy();
    expect(screen.getByText(/السقف 12800/)).toBeTruthy();
    expect(screen.getByText(/تقارن هذه الشاشة نسختين من المعيار نفسه فقط/)).toBeTruthy();
  });

  // ── المدقق والجدولة ونصف المفتوح ووقف القبول وقاعدة الاختيار ──

  it("يعرض نتائج المدقق بثلاثة ألوان ويعطّل النشر والجدولة عند خطأ يمنعه", () => {
    auth.id = 9;
    auth.roles = ["approval_authority"];
    extra.findings = [
      {
        severity: "error",
        code: "bands_overlap",
        messageAr: "تداخل بين شريحتين.",
        path: "ruleSchema",
      },
      {
        severity: "decision_required",
        code: "pending_decision",
        messageAr: "المبلغ لا يُؤتمت حتى يُحسم nafaqa-minimum-amount.",
        path: "ruleSchema",
        decisionCode: "nafaqa-minimum-amount",
      },
      { severity: "warning", code: "band_gap", messageAr: "فجوة مقصودة.", path: "ruleSchema" },
    ];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    const panel = screen.getByRole("region", { name: "نتائج المدقق" });
    expect(panel.querySelector('[data-severity="error"]')?.className).toContain("rose");
    expect(panel.querySelector('[data-severity="decision_required"]')?.textContent).toContain(
      "nafaqa-minimum-amount"
    );
    expect(panel.querySelector('[data-severity="decision_required"]')?.className).toContain(
      "amber"
    );
    expect(panel.querySelector('[data-severity="warning"]')?.className).toContain("sky");
    const publish = screen.getByRole("button", { name: "نشر الآن" });
    expect(publish.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(publish.getAttribute("aria-describedby") ?? "")?.textContent
    ).toContain("يمنع المدقق النشر");
    expect(screen.getByRole("button", { name: "جدولة النشر" }).hasAttribute("disabled")).toBe(true);
  });

  it("يجدول صاحب الاعتماد النشر بموعد لاحق، ويرفض موعدًا ماضيًا و«حتى» لا تأتي بعده", () => {
    auth.id = 9;
    auth.roles = ["approval_authority"];
    extra.findings = [
      {
        severity: "warning",
        code: "legacy_schema_v1",
        messageAr: "نسخة بمخطط v1.",
        path: "ruleSchema",
      },
    ];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    const toggle = screen.getByRole("button", { name: "جدولة النشر" });
    expect(toggle.className).toContain("min-h-11");
    fireEvent.click(toggle);
    const from = screen.getByLabelText("يسري من");
    fireEvent.change(from, { target: { value: "2020-01-01T08:00" } });
    expect(screen.getByRole("alert").textContent).toContain("لا نشر بأثر رجعي");
    expect(screen.getByRole("button", { name: "انشر مجدولة" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(from, { target: { value: "2099-10-01T08:00" } });
    fireEvent.change(screen.getByLabelText("حتى (اختياري)"), {
      target: { value: "2099-09-01T08:00" },
    });
    expect(screen.getByRole("alert").textContent).toContain("«حتى» يجب أن يأتي بعد «يسري من»");
    fireEvent.change(screen.getByLabelText("حتى (اختياري)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "انشر مجدولة" }));
    expect(publishMutate).toHaveBeenCalledTimes(1);
    const sent = publishMutate.mock.calls[0][0] as {
      versionId: number;
      effectiveFrom: Date;
      effectiveTo?: Date;
    };
    expect(sent.versionId).toBe(5);
    // الحقل يُقرأ بتوقيت الرياض أيًا كان توقيت الجهاز.
    expect(sent.effectiveFrom.toISOString()).toBe("2099-10-01T05:00:00.000Z");
    expect("effectiveTo" in sent).toBe(false);
  });

  it("مسودة جديدة فارغة: لا عوامل ولا حد نقاط ولا مصادر مفترضة، وحدودها نصف مفتوحة، وتُحفظ بمخطط v2 ومفتاح منع تكرار", async () => {
    extra.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
    expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
    goToStep(3);
    // لا قيمة سياسة مختلقة: بلا عاملين مبذورين ولا حد 65.
    expect((screen.getByLabelText(/النقاط المطلوبة للقبول/, FIELD) as HTMLInputElement).value).toBe(
      ""
    );
    expect(screen.queryAllByDisplayValue("65")).toEqual([]);
    expect(screen.queryByTestId("value-shape-income")).toBeNull();
    expect(screen.queryByTestId("value-shape-dependents")).toBeNull();
    showPart(/^الشرائح والأثر/);
    expect(screen.getByText("الحدود نصف مفتوحة:")).toBeTruthy();
    // لا اختيار للاصطلاح القديم في مسودة جديدة؛ نصف المفتوح وحده.
    expect(screen.queryByRole("radiogroup", { name: "اصطلاح الحدود" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/قديم: حدّان شاملان/)).toBeNull();
    expect(screen.queryAllByDisplayValue("65")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(extra.createDraft).toHaveBeenCalledTimes(1));
    const payload = extra.createDraft.mock.calls[0][0] as {
      ruleSchema: {
        schemaVersion: number;
        boundaryConvention: string;
        assessmentPattern: string;
        scoring: Record<string, unknown>;
        factors: unknown[];
      };
      fieldSchema: { fields: unknown[]; requiredDocuments: unknown[] };
      sources: unknown[];
      workflowSchema: unknown;
      idempotencyKey: string;
    };
    expect(payload.ruleSchema).toMatchObject({
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      factors: [],
    });
    expect(payload.ruleSchema.scoring).not.toHaveProperty("threshold");
    expect(payload.fieldSchema.fields).toEqual([]);
    expect(payload.sources).toEqual([]);
    expect(payload.workflowSchema).toBeNull();
    expect(payload.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("مسودة جديدة: عامل يضيفه المسؤول بحد نقاط يكتبه: شرح عربي ووصف كل شريحة، والحفظ بمخطط v2 بلا مانع من شريحة", async () => {
    extra.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
    expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
    goToStep(3);
    fireEvent.click(screen.getByRole("button", { name: "أضف عاملًا للنقاط" }));
    fireEvent.change(screen.getByLabelText(/النقاط المطلوبة للقبول/, FIELD), {
      target: { value: "35" },
    });
    // حد أعلى من أعلى نتيجة ممكنة يمنع الحفظ (بنيوي) ما دام للمسودة عامل.
    expect(screen.getByRole("button", { name: "حفظ المسودة" }).hasAttribute("disabled")).toBe(true);
    showPart(/^الشرائح والأثر/);
    fireEvent.change(screen.getByLabelText("النقاط"), { target: { value: "40" } });
    expect(screen.getByRole("button", { name: "حفظ المسودة" }).hasAttribute("disabled")).toBe(
      false
    );
    expect(screen.getAllByText("إلى أقل من (لا يشمل)").length).toBeGreaterThan(0);
    expect(screen.queryByRole("option", { name: "مانع قطعي" })).toBeNull();
    const rangeLabel =
      screen.getByText(/^الشريحة:/, { selector: "p b" }).parentElement?.textContent ?? "";
    expect(rangeLabel).toContain("من 0 فأكثر");
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(extra.createDraft).toHaveBeenCalledTimes(1));
    const payload = extra.createDraft.mock.calls[0][0] as {
      ruleSchema: {
        scoring: { threshold: number };
        factors: Array<{ bands: Array<{ min?: number; max?: number; effects: unknown[] }> }>;
      };
    };
    expect(payload.ruleSchema.scoring.threshold).toBe(35);
    expect(payload.ruleSchema.factors).toHaveLength(1);
    expect(payload.ruleSchema.factors[0].bands.map(band => [band.min, band.max])).toEqual([
      [0, undefined],
    ]);
  });

  it("يعرض حالة النسخ ونافذتها ويوقف صاحب الاعتماد القبول بمفتاح منع تكرار، ويعرض قاعدة اختيار النسخة", () => {
    auth.id = 9;
    auth.roles = ["approval_authority"];
    extra.versions = [
      {
        id: 6,
        policyId: 1,
        versionNumber: 3,
        status: "published",
        changeSummary: "مجدولة",
        effectiveFrom: new Date("2099-10-01T05:00:00Z"),
        effectiveTo: null,
        contentHash: "a".repeat(64),
      },
      {
        id: 4,
        policyId: 1,
        versionNumber: 1,
        status: "published",
        changeSummary: "حالية",
        effectiveFrom: new Date("2026-01-01T05:00:00Z"),
        effectiveTo: new Date("2099-10-01T05:00:00Z"),
      },
    ];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.getByText("مجدولة", { selector: "span" })).toBeTruthy();
    expect(screen.getByText("نشطة", { selector: "span" })).toBeTruthy();
    expect(screen.getAllByText(/^تسري من [0-9]/).length).toBe(2);
    expect(screen.getByText(/إلى ما قبل/)).toBeTruthy();
    const suspendButtons = screen.getAllByRole("button", { name: "إيقاف القبول على هذه النسخة" });
    expect(suspendButtons[0].className).toContain("min-h-11");
    fireEvent.click(suspendButtons[1]);
    fireEvent.change(screen.getByLabelText("سبب الإيقاف"), {
      target: { value: "مراجعة جدول النفقة" },
    });
    // «تُعاد الدراسة على النسخة التالية» هي الافتراضي وأول خيار، ونص الأثر يتبع الاختيار ولا يقول «لا يغيّر طلبًا قُدّم».
    const disposition = screen.getByLabelText("مصير الطلبات القائمة") as HTMLSelectElement;
    expect(disposition.value).toBe("reassess_on_successor");
    expect(Array.from(disposition.options).map(option => option.value)).toEqual([
      "reassess_on_successor",
      "continue_on_version",
    ]);
    expect(screen.getByTestId("suspension-impact").textContent).toContain(
      "تنتظر النسخة التالية، ثم تنتقل إليها"
    );
    fireEvent.change(disposition, { target: { value: "continue_on_version" } });
    expect(screen.getByTestId("suspension-impact").textContent).toBe(
      "يمنع الإيقاف التقديم الجديد على هذه النسخة فقط، وتكمل الطلبات القائمة عليها."
    );
    fireEvent.change(screen.getByLabelText("مصير الطلبات القائمة"), {
      target: { value: "reassess_on_successor" },
    });
    fireEvent.click(screen.getByRole("button", { name: "أوقف القبول" }));
    expect(extra.suspend).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId: 4,
        note: "مراجعة جدول النفقة",
        existingFilesDisposition: "reassess_on_successor",
        idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      })
    );
    const rules = screen.getByRole("region", { name: "قاعدة اختيار النسخة" });
    expect(rules.textContent).toContain("تاريخ التقديم");
    fireEvent.change(screen.getByLabelText("تسري من"), { target: { value: "2099-01-01T00:00" } });
    fireEvent.change(screen.getByLabelText("مرجع القرار"), { target: { value: "قرار المجلس 12" } });
    fireEvent.change(screen.getByLabelText("القاعدة"), { target: { value: "completed_at" } });
    fireEvent.click(screen.getByRole("button", { name: "سجّل القاعدة للمستقبل" }));
    expect(extra.setRule).toHaveBeenCalledWith(
      expect.objectContaining({
        supportTypeId: 1,
        rule: "completed_at",
        documentReference: "قرار المجلس 12",
      })
    );
  });

  it("لا يرى مسؤول السياسة أزرار وقف القبول ولا تسجيل قاعدة الاختيار", () => {
    extra.versions = [
      {
        id: 4,
        policyId: 1,
        versionNumber: 1,
        status: "published",
        changeSummary: "حالية",
        effectiveFrom: new Date("2026-01-01T05:00:00Z"),
        effectiveTo: null,
      },
    ];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    expect(screen.queryByRole("button", { name: "إيقاف القبول على هذه النسخة" })).toBeNull();
    expect(screen.queryByRole("button", { name: "سجّل القاعدة للمستقبل" })).toBeNull();
    expect(screen.getByRole("region", { name: "قاعدة اختيار النسخة" })).toBeTruthy();
  });

  it("إعدادات سير العمل: فتح نسخة وحفظها يبقي المفاتيح التي لا يعرضها المحرر، ويحفظ المدة بالأشهر", async () => {
    extra.detail = {
      ...versionDetail,
      version: { ...versionDetail.version, workflowSchema: RICH_WORKFLOW },
    };
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    goToStep(5);
    const months = screen.getByLabelText(/مدة الاستحقاق بالأشهر/, FIELD) as HTMLInputElement;
    expect(months.value).toBe("6");
    fireEvent.change(months, { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText(/مهلة الاستكمال بالأيام/, FIELD), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const saved = updateMutateAsync.mock.calls[0][0].workflowSchema;
    expect(saved).toMatchObject({
      completion: {
        windowDays: 20,
        reminderDaysBeforeDue: [7, 1],
        researcherMayExtend: true,
        resumeWindowDays: 14,
      },
      entitlement: { months: 12, reverificationLeadDays: 30 },
      evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      committeeViewableDocumentTypes: ["identity", "income_proof"],
      materialChange: { allowChairConfirmMinor: false },
      voting: {
        committeeCode: "rent",
        required: true,
        unanimityBasis: "all_members",
        scoreMapping: { unanimous: 25, majority: 12, minority: 0 },
      },
    });
  });

  /** المفاتيح المحفوظة التي لا يعرضها المحرر في RICH_WORKFLOW، بعد حذف ما يديره المحرر. */
  const RICH_HIDDEN_ONLY = {
    completion: { resumeWindowDays: 14 },
    entitlement: { reverificationLeadDays: 30 },
    committeeViewableDocumentTypes: ["identity", "income_proof"],
    materialChange: { allowChairConfirmMinor: false },
    voting: { committeeCode: "rent", required: true },
  };
  const openRichDraft = async () => {
    extra.detail = {
      ...versionDetail,
      version: { ...versionDetail.version, workflowSchema: RICH_WORKFLOW },
    };
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    goToStep(5);
  };

  it("إعدادات سير العمل: إلغاء «إعدادات خاصة» يعيد الحقول الظاهرة إلى الافتراضيات ويبقي المحفوظ غير الظاهر ويسميه", async () => {
    await openRichDraft();
    fireEvent.click(screen.getByLabelText("إعدادات خاصة بهذه النسخة"));
    expect(screen.queryByLabelText(/مدة الاستحقاق بالأشهر/, FIELD)).toBeNull();
    const kept = screen.getByRole("status", { name: "إعدادات محفوظة لا يعرضها المحرر" });
    for (const label of ["المرفقات المرئية للجنة", "رمز اللجنة", "مهلة إعادة التحقق"])
      expect(kept.textContent).toContain(label);
    // تمديد الباحث وتعادل «طلب معلومات» يديرهما المحرر الآن، فلا يُسمّيان «محفوظًا غير ظاهر».
    expect(kept.textContent).not.toContain("تمديد الباحث");
    // حقلا ظاهران يديرهما المحرر، فلا يُسمّيان «محفوظًا غير ظاهر» ويعودان مع الحقول الظاهرة إلى الافتراضيات الآمنة.
    expect(kept.textContent).not.toContain("صلاحية مستندات الدخل");
    expect(kept.textContent).not.toContain("صلاحية الهوية");
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toEqual(RICH_HIDDEN_ONLY);
  });

  it("إعدادات سير العمل: حذف كل المحفوظ إجراء صريح منفصل يسمي ما سيُحذف، ويمكن التراجع عنه قبل الحفظ", async () => {
    await openRichDraft();
    fireEvent.click(screen.getByLabelText("إعدادات خاصة بهذه النسخة"));
    const resetAll = screen.getByRole("button", {
      name: "احذفها أيضًا وأعد كل الإعدادات إلى الافتراضيات",
    });
    expect(resetAll.className).toContain("min-h-11");
    fireEvent.click(resetAll);
    const warning = screen.getByRole("alert", { name: "حذف كل إعدادات سير العمل" });
    expect(warning.textContent).toContain("المرفقات المرئية للجنة");
    expect(warning.textContent).not.toContain("صلاحية مستندات الدخل");
    fireEvent.click(screen.getByRole("button", { name: "تراجع عن الحذف" }));
    expect(screen.queryByRole("alert", { name: "حذف كل إعدادات سير العمل" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "احذفها أيضًا وأعد كل الإعدادات إلى الافتراضيات" })
    );
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toBeNull();
  });

  it("إعدادات سير العمل: إلغاء الخانة ثم إعادتها يستعيد آخر قيم المحرر والمحفوظ غير الظاهر", async () => {
    await openRichDraft();
    fireEvent.change(screen.getByLabelText(/مدة الاستحقاق بالأشهر/, FIELD), {
      target: { value: "12" },
    });
    const toggle = screen.getByLabelText("إعدادات خاصة بهذه النسخة");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect((screen.getByLabelText(/مدة الاستحقاق بالأشهر/, FIELD) as HTMLInputElement).value).toBe(
      "12"
    );
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toEqual({
      ...RICH_WORKFLOW,
      entitlement: { months: 12, reverificationLeadDays: 30 },
    });
  });

  const openEditor = async () => {
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
  };

  it("صلاحية مستندات الدخل والهوية يوم القرار ظاهرتان بقيمهما المحفوظة، وتُحفظان وتُقرآن، والفارغ = لا فحص", async () => {
    await openRichDraft();
    const days = screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD) as HTMLInputElement;
    const identity = screen.getByLabelText(/الهوية سارية يوم القرار/, FIELD) as HTMLInputElement;
    expect(days.value).toBe("90");
    expect(identity.checked).toBe(true);
    expect(screen.queryByLabelText(/مهلة إعادة التحقق/, FIELD)).toBeNull();
    fireEvent.change(days, { target: { value: "60" } });
    fireEvent.click(identity);
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toEqual({
      ...RICH_WORKFLOW,
      evidence: { incomeDocMaxAgeDays: 60, identityValidAt: null },
    });
    cleanup();
    updateMutateAsync.mockClear();
    extra.detail = {
      ...versionDetail,
      version: {
        ...versionDetail.version,
        workflowSchema: {
          ...RICH_WORKFLOW,
          evidence: { incomeDocMaxAgeDays: 60, identityValidAt: null },
        },
      },
    };
    await openEditor();
    goToStep(5);
    expect(
      (screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD) as HTMLInputElement).value
    ).toBe("60");
    expect(
      (screen.getByLabelText(/الهوية سارية يوم القرار/, FIELD) as HTMLInputElement).checked
    ).toBe(false);
    fireEvent.change(screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema.evidence).toEqual({
      incomeDocMaxAgeDays: null,
      identityValidAt: null,
    });
  });

  it("evidence-sources: مسودة v2 حفظها الخادم بـ 90 و«decision_date» تُعرض بهما، والمهلة المسبقة لإعادة التحقق تبقى مخفية", async () => {
    const savedByServer = {
      evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      entitlement: { months: null, reverificationLeadDays: null },
      voting: { scoreMapping: { unanimous: 25, majority: 12, minority: 0 } },
    };
    extra.detail = {
      ...versionDetail,
      version: {
        ...versionDetail.version,
        ruleSchema: nafaqaDraftRule(),
        workflowSchema: savedByServer,
      },
    };
    await openEditor();
    goToStep(5);
    expect((screen.getByLabelText("إعدادات خاصة بهذه النسخة") as HTMLInputElement).checked).toBe(
      true
    );
    expect(
      (screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD) as HTMLInputElement).value
    ).toBe("90");
    expect(
      (screen.getByLabelText(/الهوية سارية يوم القرار/, FIELD) as HTMLInputElement).checked
    ).toBe(true);
    expect(screen.queryByLabelText(/مهلة إعادة التحقق/, FIELD)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toMatchObject(savedByServer);
  });

  it("evidence-sources: «إعدادات خاصة» لمسودة v2 بلا workflowSchema تبدأ من افتراضيات قوالب v2، والمسودة v1 من الافتراضيات الآمنة", async () => {
    extra.detail = {
      ...versionDetail,
      version: { ...versionDetail.version, ruleSchema: nafaqaDraftRule(), workflowSchema: null },
    };
    await openEditor();
    goToStep(5);
    expect(screen.getByTestId("evidence-age-off-note").textContent).toContain(
      "لا يُفحص عمر مستندات الدخل"
    );
    fireEvent.click(screen.getByLabelText("إعدادات خاصة بهذه النسخة"));
    expect(
      (screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD) as HTMLInputElement).value
    ).toBe("90");
    expect(
      (screen.getByLabelText(/الهوية سارية يوم القرار/, FIELD) as HTMLInputElement).checked
    ).toBe(true);
    expect((screen.getByLabelText(/مدة الاستحقاق بالأشهر/, FIELD) as HTMLInputElement).value).toBe(
      ""
    );
    fireEvent.click(screen.getByLabelText(/نتيجة التصويت تتحول إلى نقاط/, FIELD));
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toMatchObject({
      evidence: { incomeDocMaxAgeDays: 90, identityValidAt: "decision_date" },
      entitlement: { months: null },
    });
    cleanup();
    // v1 بلا workflowSchema: الافتراضيات الآمنة (لا فحص)، ولا ملاحظة.
    extra.detail = {
      ...versionDetail,
      version: { ...versionDetail.version, workflowSchema: null },
    };
    await openEditor();
    goToStep(5);
    expect(screen.queryByTestId("evidence-age-off-note")).toBeNull();
    fireEvent.click(screen.getByLabelText("إعدادات خاصة بهذه النسخة"));
    expect(
      (screen.getByLabelText(/صلاحية مستندات الدخل بالأيام/, FIELD) as HTMLInputElement).value
    ).toBe("");
    expect(
      (screen.getByLabelText(/الهوية سارية يوم القرار/, FIELD) as HTMLInputElement).checked
    ).toBe(false);
    expect(workflowDraftFrom(null, { v2Defaults: true })).toMatchObject({
      incomeDocMaxAgeDays: 90,
      identityValidAtDecision: true,
      entitlementMonths: null,
    });
    expect(workflowDraftFrom(null)).toMatchObject({
      incomeDocMaxAgeDays: null,
      identityValidAtDecision: false,
    });
  });

  it("voting-more-info-tie بثلاث قيم وتمديد الباحث ظاهران في المحرر، يُقرآن من المحفوظ ويُحفظان", async () => {
    await openRichDraft();
    const tie = screen.getByLabelText("التعادل في تصويت طلب المعلومات") as HTMLSelectElement;
    expect(tie.value).toBe("procedural_no_vote");
    expect(Array.from(tie.options).map(option => option.value)).toEqual([
      "block",
      "procedural_no_vote",
      "tie_favors_more_information",
    ]);
    const extend = screen.getByLabelText(/للباحث تمديد مهلة الاستكمال/, FIELD) as HTMLInputElement;
    expect(extend.checked).toBe(true);
    fireEvent.change(tie, { target: { value: "tie_favors_more_information" } });
    fireEvent.click(extend);
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0][0].workflowSchema).toMatchObject({
      completion: { researcherMayExtend: false, resumeWindowDays: 14 },
      voting: { moreInformationTieRule: "tie_favors_more_information", committeeCode: "rent" },
    });
    expect(hiddenWorkflowSettings(RICH_WORKFLOW).map(item => item.path)).not.toContain(
      "completion.researcherMayExtend"
    );
    expect(workflowDraftFrom(null)).toMatchObject({
      moreInformationTieRule: "block",
      researcherMayExtend: false,
    });
  });

  it("دوال الحفظ بلا «إعدادات خاصة»: المحفوظ غير الظاهر وحده، وnull حين لا يبقى شيء", () => {
    expect(workflowSchemaForSave(null, RICH_WORKFLOW)).toEqual(RICH_HIDDEN_ONLY);
    expect(workflowSchemaForSave(null, null)).toBeNull();
    expect(
      workflowSchemaForSave(null, {
        completion: { windowDays: 20 },
        presentationGate: { mode: "none" },
        voting: { chairCastingVote: true },
      })
    ).toBeNull();
    expect(hiddenWorkflowSettings(RICH_WORKFLOW).map(item => item.path)).toEqual(
      expect.arrayContaining([
        "entitlement.reverificationLeadDays",
        "committeeViewableDocumentTypes",
        "voting.committeeCode",
      ])
    );
    expect(hiddenWorkflowSettings(RICH_WORKFLOW).map(item => item.path)).not.toContain(
      "evidence.incomeDocMaxAgeDays"
    );
    expect(hiddenWorkflowSettings(RICH_WORKFLOW).map(item => item.path)).not.toContain(
      "evidence.identityValidAt"
    );
    expect(hiddenWorkflowSettings(RICH_WORKFLOW).map(item => item.path)).not.toContain(
      "completion.windowDays"
    );
    const draft = workflowDraftFrom(RICH_WORKFLOW);
    expect(workflowSchemaForSave({ ...draft, base: null }, RICH_WORKFLOW)).toEqual(RICH_WORKFLOW);
  });

  it("دوال إعدادات سير العمل: الدمج العميق فوق المحفوظ، وإلغاء التحويل إلى نقاط يحذفه، والمدة الفارغة بلا مدة والصفر خطأ", () => {
    const draft = workflowDraftFrom(RICH_WORKFLOW);
    expect(draft.entitlementMonths).toBe(6);
    expect(toWorkflowSchema(draft)).toEqual(RICH_WORKFLOW);
    const withoutMapping = toWorkflowSchema({ ...draft, scoreMapped: false }) as {
      voting: Record<string, unknown>;
    };
    expect(withoutMapping.voting).not.toHaveProperty("scoreMapping");
    expect(withoutMapping.voting.committeeCode).toBe("rent");
    expect(
      (toWorkflowSchema({ ...draft, entitlementMonths: null }) as { entitlement: unknown })
        .entitlement
    ).toEqual({ months: null, reverificationLeadDays: 30 });
    expect(workflowDraftIssues({ ...draft, entitlementMonths: 0 }).join(" ")).toContain(
      "مدة الاستحقاق"
    );
    expect(workflowDraftIssues({ ...draft, entitlementMonths: null })).toEqual([]);
    const fresh = toWorkflowSchema(workflowDraftFrom(null)) as Record<string, unknown>;
    // مع «إعدادات خاصة» يُكتب صريحًا دائمًا (الظاهر = المحفوظ): الافتراضيات الآمنة بلا فحص.
    expect(fresh.evidence).toEqual({ incomeDocMaxAgeDays: null, identityValidAt: null });
    expect(
      (
        toWorkflowSchema({
          ...draft,
          incomeDocMaxAgeDays: null,
          identityValidAtDecision: false,
        }) as { evidence: unknown }
      ).evidence
    ).toEqual({ incomeDocMaxAgeDays: null, identityValidAt: null });
    expect(workflowDraftIssues({ ...draft, incomeDocMaxAgeDays: -1 }).join(" ")).toContain(
      "صلاحية مستندات الدخل"
    );
    expect(fresh.entitlement).toEqual({ months: null });
  });

  it("دوال العرض: وصف نصف المفتوح وفحوصه، والجدولة، وحالة النسخة، ومخطط v2", () => {
    expect(describeHalfOpenBand(1401, 3201)).toBe(
      "من 1,401 إلى أقل من 3,201 (يُكتب في المصدر: 1,401–3,200)"
    );
    expect(describeHalfOpenBand(9600.01, 9601)).toBe("من 9,600.01 إلى أقل من 9,601");
    expect(describeHalfOpenBand(9601)).toBe("من 9,601 فأكثر (يُكتب في المصدر: أكثر من 9,600)");
    const band = (id: string, min?: number, max?: number) => ({
      id,
      label: id,
      min,
      max,
      score: 0,
      explanation: "شرح",
    });
    expect(
      halfOpenBandIssues({
        label: "الدخل",
        bands: [band("a", 0, 1401), band("b", 1401, 3201), band("c", 3201)],
      })
    ).toEqual([]);
    expect(
      halfOpenBandIssues({ label: "الدخل", bands: [band("a", 0, 1401), band("b", 1400)] }).join(" ")
    ).toContain("تداخل");
    expect(
      halfOpenBandIssues({ label: "الدخل", bands: [band("a", 10, 20), band("b", 20)] }).join(" ")
    ).toContain("لا من 0");
    expect(halfOpenBandIssues({ label: "الدخل", bands: [band("a", 0, 20)] }).join(" ")).toContain(
      "فارغًا في آخر شريحة"
    );
    expect(
      halfOpenBandIssues({ label: "الدخل", bands: [band("a", 0, 1401), band("b", 1600)] })
    ).toEqual([]);
    expect(
      halfOpenBandWarnings({ label: "الدخل", bands: [band("a", 0, 1401), band("b", 1600)] })[0]
    ).toContain("فجوة");
    const now = new Date("2026-10-05T10:00:00Z");
    expect(scheduleIssue("", "", now)).toContain("«يسري من»");
    expect(scheduleIssue("2099-01-01T00:00", "", now)).toBeNull();
    expect(
      versionStatusLabel(
        { id: 6, status: "published", effectiveFrom: new Date("2026-10-06T00:00:00Z") },
        4,
        now
      ).label
    ).toBe("مجدولة");
    expect(
      versionStatusLabel(
        { id: 4, status: "published", effectiveFrom: new Date("2026-01-01T00:00:00Z") },
        4,
        now
      ).label
    ).toBe("نشطة");
    expect(versionStatusLabel({ id: 3, status: "retired" }, 4, now).label).toBe("سابقة");
    const schema = toRuleSchemaV2({
      threshold: 10,
      exceptions: [],
      publicDecisionNote: "قراءة أولية.",
      factors: [
        {
          id: "vote",
          fieldId: "committeeVote",
          label: "التصويت",
          kind: "select",
          stage: "committee",
          required: true,
          bands: [
            {
              id: "u",
              label: "إجماع",
              equals: "unanimous",
              score: 25,
              explanation: "إجماع",
              effect: { type: "referral", message: "يحال" },
            },
          ],
        },
      ],
    }) as {
      scoring: { voteFactorId?: string };
      factors: Array<{ bands: Array<{ effects: unknown[]; sourceText: string }> }>;
    };
    expect(schema.scoring.voteFactorId).toBe("vote");
    expect(schema.factors[0].bands[0].sourceText).toBe("إجماع");
    expect(schema.factors[0].bands[0].effects).toEqual([
      { type: "score", points: 25 },
      { type: "referral", code: "u", message: "يحال" },
    ]);
  });

  /** قالب للنفقة كما يحفظه مسؤول السياسة: مصدر لكل سؤال وشرح لكل شريحة، وتبقى القرارات المعلقة وآثار «قرار مطلوب» وvalueSchema. */
  const nafaqaDraftRule = () => {
    const rule = structuredClone(policyTemplatesV2.nafaqa) as unknown as {
      factors: Array<Record<string, unknown> & { bands: Array<Record<string, unknown>> }>;
    } & Record<string, unknown>;
    rule.factors = rule.factors.map(factor => ({
      ...factor,
      sourceKey: "nafaqa",
      bands: factor.bands.map(band => ({
        ...band,
        explanation: `شرح شريحة ${String(band.label)}`,
      })),
    }));
    return rule;
  };
  const openV2Draft = async (ruleSchema: unknown) => {
    extra.detail = {
      ...versionDetail,
      version: { ...versionDetail.version, ruleSchema, workflowSchema: RICH_WORKFLOW },
    };
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
  };
  const savedRule = async () => {
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    return updateMutateAsync.mock.calls[0][0].ruleSchema as Record<string, unknown> & {
      factors: Array<
        Record<string, unknown> & { bands: Array<Record<string, unknown> & { effects: unknown[] }> }
      >;
    };
  };

  it("مسودة v2 من قالب: فتحها وحفظها بلا تعديل يعيد ruleSchema نفسه بقراراته المعلقة وآثار «قرار مطلوب» وvalueSchema", async () => {
    const rule = nafaqaDraftRule();
    await openV2Draft(rule);
    goToStep(6);
    const note =
      screen.getByRole("note", { name: "عناصر محفوظة لا يعرضها المحرر" }).textContent ?? "";
    for (const code of ["band-income-ceiling", "band-zero-dependents", "band-minimum-age"])
      expect(note).toContain(DECISION_TITLES_AR[code]);
    // بند محسوم في السجل، فلا يعرضه القالب قرارًا معلّقًا.
    expect(note).not.toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(note).not.toMatch(DECISION_CODE_IN_TEXT); // عناوين عربية لا رموز
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.change(screen.getByDisplayValue("تعديل واضح للمسودة"), {
      target: { value: "تصحيح إملائي في ملخص التغيير" },
    });
    expect(await savedRule()).toEqual(rule);
  });

  it("مسودة v2: تعديل نقاط شريحة لا يُسقط القرارات المعلقة ولا آثار «قرار مطلوب» ولا رمز الإحالة المحفوظ", async () => {
    const rule = nafaqaDraftRule();
    await openV2Draft(rule);
    goToStep(3);
    showPart(/^الشرائح والأثر/);
    const income = rule.factors.find(factor => factor.id === "income")!;
    const firstPoints = (income.bands[0].effects as Array<{ type: string; points?: number }>).find(
      effect => effect.type === "score"
    )!.points!;
    const pointInputs = screen.getAllByDisplayValue(String(firstPoints));
    fireEvent.change(pointInputs[0], { target: { value: String(firstPoints + 1) } });
    const saved = await savedRule();
    expect(saved, "التعديل وصل إلى المحفوظ").not.toEqual(rule);
    expect(saved.pendingDecisions).toEqual(rule.pendingDecisions);
    expect(saved.assessmentPattern).toBe("score_threshold");
    for (const key of ["conditions", "controls", "groups", "tables"])
      expect(saved[key]).toEqual(rule[key]);
    const savedIncome = saved.factors.find(factor => factor.id === "income")!;
    expect(savedIncome.valueSchema).toEqual({ min: 0, precision: 2, unit: "SAR" });
    expect(savedIncome.bands.find(band => band.id === "income-ceiling-fraction")!.effects).toEqual(
      income.bands.find(band => band.id === "income-ceiling-fraction")!.effects
    );
    const studyFirst = income.bands.find(
      band =>
        (band.effects as Array<{ type: string }>).some(effect => effect.type === "referral") &&
        band.id !== "income-ceiling-fraction"
    )!;
    expect(savedIncome.bands.find(band => band.id === studyFirst.id)!.effects).toEqual(
      studyFirst.effects
    );
    const decisionCodes = saved.factors.flatMap(factor =>
      factor.bands.flatMap(band =>
        (band.effects as Array<{ type: string; code?: string }>)
          .filter(effect => effect.type === "decision_required")
          .map(effect => effect.code)
      )
    );
    expect(decisionCodes.sort()).toEqual(
      ["band-income-ceiling", "band-minimum-age", "band-zero-dependents"].sort()
    );
  });

  it("مسودة v2: إعادة ربط سؤال بمفهوم آخر تستبدل شكل القيمة بشكل المفهوم الجديد وتُسقط آثار الشرائح المحفوظة للمفهوم القديم", async () => {
    extra.fields = [
      {
        id: 1,
        key: "monthlyIncome",
        name: "إجمالي الدخل الشهري",
        kind: "numeric_band",
        unitLabel: "ريال شهريًا",
        defaultStage: "applicant",
      },
      {
        id: 2,
        key: "dependents",
        name: "عدد المعالين",
        kind: "numeric_band",
        unitLabel: "شخص",
        defaultStage: "applicant",
      },
      {
        id: 3,
        key: "age",
        name: "عمر المتقدم",
        kind: "numeric_band",
        unitLabel: "سنة",
        defaultStage: "applicant",
      },
      {
        id: 4,
        key: "rentAmount",
        name: "قيمة الإيجار",
        kind: "numeric_band",
        unitLabel: "ريال سنويًا",
        defaultStage: "applicant",
      },
    ];
    const rule = nafaqaDraftRule();
    await openV2Draft(rule);
    goToStep(3);
    const conceptSelects = screen.getAllByLabelText(
      /مفهوم من القاموس/,
      FIELD
    ) as HTMLSelectElement[];
    expect(conceptSelects.map(select => select.value).slice(0, 3)).toEqual([
      "monthlyIncome",
      "dependents",
      "age",
    ]);
    expect(screen.getByTestId("value-shape-dependents").textContent).toContain("عدد صحيح");
    fireEvent.change(conceptSelects[1], { target: { value: "rentAmount" } });
    expect(screen.getByTestId("value-shape-dependents").textContent).toContain("منزلتان عشريتان");
    const saved = await savedRule();
    const rebound = saved.factors.find(factor => factor.id === "dependents")!;
    expect(rebound.fieldId).toBe("rentAmount");
    expect(rebound.valueSchema).toEqual({ min: 0, precision: 2, unit: "SAR" });
    expect(
      rebound.bands
        .flatMap(band => (band.effects as Array<{ type: string }>).map(effect => effect.type))
        .filter(type => type === "decision_required")
    ).toEqual([]);
    // الأسئلة الباقية على مفهومها تحتفظ بما حُفظ كما هو.
    for (const id of rule.factors
      .map(factor => String(factor.id))
      .filter(id => id !== "dependents"))
      expect(saved.factors.find(factor => factor.id === id)).toEqual(
        rule.factors.find(factor => factor.id === id)
      );
    expect(saved.pendingDecisions).toEqual(rule.pendingDecisions);
  });

  it("شكل القيمة من القاموس: المفاهيم المعروفة، ووحدة الريال، وvalueSchema المعلن في القاموس، ولا شيء لمفهوم مجهول", () => {
    expect(conceptValueSchema("monthlyIncome")).toEqual({ min: 0, precision: 2, unit: "SAR" });
    expect(conceptValueSchema("age")).toEqual({ min: 0, precision: 0, unit: "years" });
    expect(
      conceptValueSchema("rentAmount", { key: "rentAmount", unitLabel: "ريال سنويًا" })
    ).toEqual({ min: 0, precision: 2, unit: "SAR" });
    expect(
      conceptValueSchema("support", {
        key: "support",
        valueSchema: { type: "decimal", min: 0, max: 50000, precision: 2, currency: "SAR" },
      })
    ).toEqual({ min: 0, max: 50000, precision: 2, unit: "SAR" });
    expect(
      conceptValueSchema("rooms", { key: "rooms", valueSchema: { type: "integer", min: 1 } })
    ).toEqual({ min: 1, precision: 0 });
    expect(conceptValueSchema("question-1")).toBeUndefined();
    expect(describeValueSchema({ min: 0, precision: 2, unit: "SAR" })).toContain("منزلتان عشريتان");
  });

  it("دمج ruleSchema فوق المحفوظ: تغيير الأثر الظاهر يستبدله وحده، وتغيير نوع السؤال يُسقط valueSchema، ولا قيود مختلقة بلا محفوظ", () => {
    const base = {
      schemaVersion: 2,
      boundaryConvention: "lower_inclusive_upper_exclusive",
      assessmentPattern: "score_threshold",
      scoring: { threshold: 30, voteFactorId: "old" },
      conditions: [],
      controls: [],
      groups: [],
      tables: [],
      pendingDecisions: [{ code: "nafaqa-minimum-amount", affects: ["amount.approved"] }],
      publicDecisionNote: "قديم",
      factors: [
        {
          id: "income",
          fieldId: "monthlyIncome",
          label: "الدخل",
          kind: "numeric_band",
          stage: "applicant",
          required: true,
          matchPolicy: "unique",
          valueSchema: { min: 0, precision: 2 },
          bands: [
            {
              id: "b1",
              label: "أ",
              sourceText: "نص المصدر",
              min: 0,
              effects: [
                { type: "score", points: 5 },
                { type: "referral", code: "keep_code", message: "قديمة" },
                { type: "decision_required", code: "band-x" },
              ],
            },
          ],
        },
      ],
    };
    const factor = {
      id: "income",
      fieldId: "monthlyIncome",
      label: "الدخل",
      kind: "numeric_band" as const,
      stage: "applicant" as const,
      required: true,
      sourceKey: "s",
      bands: [
        {
          id: "b1",
          label: "أ",
          min: 0,
          score: 7,
          explanation: "شرح",
          effect: { type: "referral" as const, message: "جديدة" },
        },
      ],
    };
    const merged = toRuleSchemaV2(
      { threshold: 40, exceptions: [], publicDecisionNote: "جديد", factors: [factor] },
      base
    ) as typeof base & {
      factors: Array<{
        valueSchema?: unknown;
        bands: Array<{ sourceText: string; effects: unknown[] }>;
      }>;
    };
    expect(merged.pendingDecisions).toEqual(base.pendingDecisions);
    expect(merged.scoring).toEqual({ threshold: 40 });
    expect("exceptions" in merged).toBe(false);
    expect(merged.factors[0].valueSchema).toEqual({ min: 0, precision: 2 });
    expect(merged.factors[0].bands[0].sourceText).toBe("نص المصدر");
    expect(merged.factors[0].bands[0].effects).toEqual([
      { type: "score", points: 7 },
      { type: "referral", code: "keep_code", message: "جديدة" },
      { type: "decision_required", code: "band-x" },
    ]);
    const asEvidence = toRuleSchemaV2(
      {
        threshold: 40,
        exceptions: [],
        publicDecisionNote: "جديد",
        factors: [
          {
            ...factor,
            bands: [{ ...factor.bands[0], effect: { type: "evidence_request", message: "أرفق" } }],
          },
        ],
      },
      base
    ) as typeof merged;
    expect(asEvidence.factors[0].bands[0].effects).toEqual([
      { type: "score", points: 7 },
      { type: "evidence_request", evidenceType: "supporting_document", message: "أرفق" },
      { type: "decision_required", code: "band-x" },
    ]);
    const asScoreOnly = toRuleSchemaV2(
      {
        threshold: 40,
        exceptions: [],
        publicDecisionNote: "جديد",
        factors: [
          {
            ...factor,
            bands: [{ ...factor.bands[0], effect: { type: "score", message: "نقاط" } }],
          },
        ],
      },
      base
    ) as typeof merged;
    expect(asScoreOnly.factors[0].bands[0].effects).toEqual([
      { type: "score", points: 7 },
      { type: "decision_required", code: "band-x" },
    ]);
    const asSelect = toRuleSchemaV2(
      {
        threshold: 40,
        exceptions: [],
        publicDecisionNote: "جديد",
        factors: [
          {
            ...factor,
            kind: "select",
            bands: [{ id: "b1", label: "نعم", equals: "yes", score: 1, explanation: "شرح" }],
          },
        ],
      },
      base
    ) as typeof merged & { factors: Array<{ bands: Array<Record<string, unknown>> }> };
    expect(asSelect.factors[0].valueSchema).toBeUndefined();
    expect(asSelect.factors[0].bands[0]).toMatchObject({
      equals: "yes",
      effects: [{ type: "score", points: 1 }],
    });
    expect("min" in asSelect.factors[0].bands[0]).toBe(false);
    // إعادة الربط بمفهوم آخر: لا يبقى valueSchema القديم ولا آثار شرائحه، ويُشتق شكل المفهوم الجديد.
    const rebound = toRuleSchemaV2(
      {
        threshold: 40,
        exceptions: [],
        publicDecisionNote: "جديد",
        factors: [{ ...factor, fieldId: "age" }],
      },
      base
    ) as typeof merged;
    expect(rebound.factors[0].valueSchema).toEqual({ min: 0, precision: 0, unit: "years" });
    expect(rebound.factors[0].bands[0].effects).toEqual([
      { type: "score", points: 7 },
      { type: "referral", code: "b1", message: "جديدة" },
    ]);
    const unknownConcept = toRuleSchemaV2(
      {
        threshold: 40,
        exceptions: [],
        publicDecisionNote: "جديد",
        factors: [{ ...factor, fieldId: "question-9" }],
      },
      base
    ) as typeof merged;
    expect(unknownConcept.factors[0].valueSchema).toBeUndefined();
    // مسودة v2 قديمة بلا valueSchema لحقل الدخل: يُكمَّل شكل المفهوم عند الحفظ.
    const withoutShape = { ...base, factors: [{ ...base.factors[0], valueSchema: undefined }] };
    expect(
      (
        toRuleSchemaV2(
          { threshold: 40, exceptions: [], publicDecisionNote: "جديد", factors: [factor] },
          withoutShape
        ) as typeof merged
      ).factors[0].valueSchema
    ).toEqual({ min: 0, precision: 2, unit: "SAR" });
    expect(preservedRuleNotes(base).join(" ")).toContain("«الدخل»");
    expect(preservedRuleNotes(base).join(" ")).toContain(
      DECISION_TITLES_AR["nafaqa-minimum-amount"]
    );
    expect(preservedRuleNotes(base).join(" ")).toContain("«أ»");
    expect(preservedRuleNotes(null)).toEqual([]);
  });
});

/**
 * درج قاعدة المنفعة بالأنواع السبعة والفترة والمستلمين الخمسة، وترتيب النصف للإيجار وحده
 * ومفتاح الاعتماد المزدوج، وقوالب، وحالة الأتمتة لكل منتج في قائمة السياسات.
 */
const savedRule = (overrides: Record<string, unknown> = {}) => ({
  id: 3,
  policyVersionId: 5,
  benefitType: "caseworker_proposal",
  fixedAmount: null,
  percentageRate: null,
  sourceFieldKey: null,
  capAmount: "15000.00",
  currency: "SAR",
  period: "one_time",
  formulaSchema: {
    kind: "caseworker_proposal",
    sourceFieldKey: null,
    recipientType: "creditor",
    recipientVerificationRequired: true,
    dualApprovalRequired: false,
  },
  recipientGuidance: "سداد الدين للدائن مباشرة.",
  recipientType: "creditor",
  recipientVerificationRequired: 1,
  dualApprovalRequired: 0,
  ...overrides,
});
const openSavedEditor = async () => {
  render(<AdminDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
  fireEvent.click(screen.getByRole("button", { name: /معيار نفقة/ }));
  fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
  expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
  goToStep(4);
};
const openNewEditorWithRule = async (audit = false) => {
  render(
    <AuditViewerContext.Provider value={audit}>
      <AdminDashboard />
    </AuditViewerContext.Provider>
  );
  fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
  expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
  goToStep(4);
  fireEvent.click(screen.getByLabelText("تفعيل قاعدة منفعة لهذه النسخة"));
};
const ruleType = () => screen.getByLabelText("طريقة الاقتراح") as HTMLSelectElement;

describe("قاعدة المنفعة وحالة الأتمتة في لوحة الإدارة", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    auth.id = 7;
    auth.roles = ["policy_officer"];
    extra.detail = null;
    extra.automation = [];
    extra.automationError = null;
    window.history.replaceState({}, "", "/");
  });

  // الفترة وصفية، وتحتها تلميح صادق مربوط بالحقل، وبطاقة مساعدتها تقول الشيء نفسه.
  it("الفترة وصفية: تحتها «للعلم فقط» مربوطًا بالحقل، وبطاقة المساعدة تقول إنها لا تمنع التكرار", async () => {
    await openNewEditorWithRule();
    const hint = screen.getByTestId("benefit-period-hint");
    expect(hint.textContent).toBe("للعلم فقط: لا يمنع النظام تكرار الدعم بناءً عليها.");
    expect(screen.getByLabelText("الفترة").getAttribute("aria-describedby")).toBe(hint.id);
    expect(FIELD_HELP["policyEditor.benefitPeriod"].changes).toContain(
      "للعلم فقط: لا يمنع النظام تكرار الدعم بناءً عليها."
    );
  });

  it("درج قاعدة المنفعة: الأنواع السبعة بتسمياتها، و«العملة: ريال»، والفترة، والمستلمون الخمسة، ولا ترتيب نصف لغير الإيجار", async () => {
    await openNewEditorWithRule();
    expect(Array.from(ruleType().options).map(option => option.textContent)).toEqual(
      Object.values(BENEFIT_RULE_TYPE_LABELS_AR)
    );
    expect(screen.getByTestId("benefit-currency").textContent).toContain("العملة: ريال");
    expect(
      Array.from((screen.getByLabelText("الفترة") as HTMLSelectElement).options).map(
        option => option.value
      )
    ).toEqual(["", "monthly", "annual", "one_time"]);
    expect(
      Array.from((screen.getByLabelText("جهة الاستلام المتوقعة") as HTMLSelectElement).options).map(
        option => option.value
      )
    ).toEqual(["applicant", "landlord", "service_provider", "committee_designated", "creditor"]);
    expect(screen.queryByLabelText("ترتيب النصف مع السقف")).toBeNull();
    for (const value of [
      "fixed",
      "percentage",
      "caseworker_proposal",
      "table_lookup",
      "committee_amount_within_cap",
      "gap_after_insurance",
    ]) {
      fireEvent.change(ruleType(), { target: { value } });
      expect(screen.queryByLabelText("ترتيب النصف مع السقف")).toBeNull();
    }
    fireEvent.change(ruleType(), { target: { value: "classification_conditional" } });
    const halfOrder = screen.getByLabelText("ترتيب النصف مع السقف") as HTMLSelectElement;
    expect(Array.from(halfOrder.options).map(option => option.textContent)).toEqual(
      Object.values(HALF_ORDER_LABELS_AR)
    );
    expect(halfOrder.value).toBe("half_of_min");
    expect(screen.getByTestId("half-order-help").textContent).not.toMatch(/P:\d/);
    expect((screen.getByLabelText("جهة الاستلام المتوقعة") as HTMLSelectElement).value).toBe(
      "landlord"
    );
    fireEvent.change(ruleType(), { target: { value: "table_lookup" } });
    expect((screen.getByLabelText("الفترة") as HTMLSelectElement).value).toBe("monthly");
    expect(screen.queryByLabelText("ترتيب النصف مع السقف")).toBeNull();
  });

  it("مفتاح «اعتماد مزدوج» بنص caseworker-duties وافتراضه مفعّل، ويُقرأ من المحفوظ ويُحفظ مع الفترة والمستلم", async () => {
    await openNewEditorWithRule();
    const fresh = screen.getByLabelText(/اعتماد مزدوج/, FIELD) as HTMLInputElement;
    expect(fresh.checked).toBe(true);
    // التلميح يطابق الكود (لا حد مبلغ: الاعتماد المزدوج لكل مبلغ إذا فُعّل، approvalsRequiredFor).
    expect(screen.getByTestId("dual-approval-help").textContent).toContain(
      "لكل مبلغ في هذا البرنامج، أيًا كانت قيمته"
    );
    expect(screen.getByTestId("dual-approval-help").textContent).not.toMatch(/P:\d/);
    expect(fresh.closest("label")?.className).toContain("min-h-11");
    cleanup();
    extra.detail = { ...versionDetail, benefitRule: savedRule() };
    await openSavedEditor();
    const dual = screen.getByLabelText(/اعتماد مزدوج/, FIELD) as HTMLInputElement;
    expect(dual.checked).toBe(false);
    expect((screen.getByLabelText("جهة الاستلام المتوقعة") as HTMLSelectElement).value).toBe(
      "creditor"
    );
    expect((screen.getByLabelText("الفترة") as HTMLSelectElement).value).toBe("one_time");
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(
      (updateMutateAsync.mock.calls[0][0] as { benefitRule: Record<string, unknown> }).benefitRule
    ).toMatchObject({
      benefitType: "caseworker_proposal",
      capAmount: 15000,
      period: "one_time",
      recipientType: "creditor",
      recipientVerificationRequired: true,
      dualApprovalRequired: false,
    });
    cleanup();
    await openSavedEditor();
    fireEvent.click(screen.getByLabelText(/اعتماد مزدوج/, FIELD));
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
    expect(
      (updateMutateAsync.mock.calls[1][0] as { benefitRule: Record<string, unknown> }).benefitRule
    ).toMatchObject({ dualApprovalRequired: true });
  });

  it("ترتيب النصف المحفوظ في formulaSchema يُقرأ لنمط الإيجار ويُحفظ، ولا يُرسل لغيره", async () => {
    extra.detail = {
      ...versionDetail,
      benefitRule: savedRule({
        benefitType: "classification_conditional",
        sourceFieldKey: "income",
        period: "monthly",
        recipientType: "landlord",
        formulaSchema: {
          kind: "classification_conditional",
          sourceFieldKey: "income",
          recipientType: "landlord",
          recipientVerificationRequired: true,
          dualApprovalRequired: true,
          halfOrder: "min_of_half",
        },
        dualApprovalRequired: 1,
      }),
    };
    await openSavedEditor();
    expect((screen.getByLabelText("ترتيب النصف مع السقف") as HTMLSelectElement).value).toBe(
      "min_of_half"
    );
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(
      (updateMutateAsync.mock.calls[0][0] as { benefitRule: Record<string, unknown> }).benefitRule
    ).toMatchObject({
      benefitType: "classification_conditional",
      halfOrder: "min_of_half",
      sourceFieldKey: "income",
      capAmount: 15000,
      recipientType: "landlord",
    });
    cleanup();
    await openSavedEditor();
    fireEvent.change(ruleType(), { target: { value: "caseworker_proposal" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
    expect(
      (updateMutateAsync.mock.calls[1][0] as { benefitRule: Record<string, unknown> }).benefitRule
    ).not.toHaveProperty("halfOrder");
  });

  it("فحوص القاعدة قبل الحفظ كما يرفضها الخادم: التصنيف المشروط بلا سقف موجب، والجدول بغير فترة شهرية", async () => {
    await openNewEditorWithRule();
    fireEvent.change(ruleType(), { target: { value: "classification_conditional" } });
    expect(
      screen
        .getAllByRole("alert")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("قاعدة التصنيف المشروط تحتاج سقفًا موجبًا");
    expect(
      (screen.getByRole("button", { name: "حفظ المسودة" }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.change(ruleType(), { target: { value: "table_lookup" } });
    fireEvent.change(screen.getByLabelText("الفترة"), { target: { value: "annual" } });
    expect(
      screen
        .getAllByRole("alert")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("مبلغ النفقة من الجدول شهري");
  });

  it("«ابدأ من القالب» يملأ القاعدة من القالب بالسقف والمستلم والفترة", async () => {
    await openNewEditorWithRule(true);
    fireEvent.change(screen.getByLabelText("ابدأ من قالب مبلغ جاهز"), {
      target: { value: "debts" },
    });
    fireEvent.click(screen.getByRole("button", { name: "املأ من القالب" }));
    expect(ruleType().value).toBe("committee_amount_within_cap");
    expect((screen.getByLabelText("سقف المنفعة") as HTMLInputElement).value).toBe("35000");
    expect((screen.getByLabelText("جهة الاستلام المتوقعة") as HTMLSelectElement).value).toBe(
      "creditor"
    );
    expect((screen.getByLabelText("الفترة") as HTMLSelectElement).value).toBe("one_time");
    fireEvent.change(screen.getByLabelText("ابدأ من قالب مبلغ جاهز"), {
      target: { value: "emergency" },
    });
    fireEvent.click(screen.getByRole("button", { name: "املأ من القالب" }));
    expect((screen.getByLabelText("سقف المنفعة") as HTMLInputElement).value).toBe("10000");
    expect((screen.getByLabelText("جهة الاستلام المتوقعة") as HTMLSelectElement).value).toBe(
      "applicant"
    );
  });

  it("غير المدقق لا يرى مفاتيح مصدر القالب (tpl.) بعد «ابدأ من القالب»", async () => {
    await openNewEditorWithRule();
    fireEvent.change(screen.getByLabelText("ابدأ من قالب مبلغ جاهز"), {
      target: { value: "debts" },
    });
    fireEvent.click(screen.getByRole("button", { name: "املأ من القالب" }));
    const refs = screen.getByTestId("benefit-template-refs").textContent ?? "";
    expect(refs).toContain("من القالب الجاهز");
    expect(refs).not.toMatch(/W:|tpl\./);
    // خيارات القالب باسم البرنامج وسقفه وجهة الدفع، لا بعنوان فصل ولا برمز داخلي.
    const options = Array.from(
      (screen.getByLabelText("ابدأ من قالب مبلغ جاهز") as HTMLSelectElement).options
    ).map(option => option.textContent ?? "");
    expect(options[0]).toBe("سداد الديون: حتى 35,000 ريال، يُدفع إلى الدائن، مرة واحدة");
    for (const text of options) expect(text).not.toMatch(/\d+\.\d+ |\[م\d\]|الفصل/);
  });

  it("حالة الأتمتة في قائمة السياسات: «مؤتمت جزئيًا» بأسماء الأجزاء وبنود السجل، و«دراسة بشرية»، و«مؤتمت»", () => {
    extra.automation = [
      {
        supportTypeId: 1,
        supportTypeName: "نفقة شهرية",
        policyVersionId: 4,
        status: "partial",
        blocked: [
          { code: "band-zero-dependents", titleAr: "حالة المعالين صفرًا", parts: ["eligibility"] },
          { code: "nafaqa-minimum-amount", titleAr: "معنى حد 1,200 في النفقة", parts: ["amount"] },
        ],
      },
      {
        supportTypeId: 2,
        supportTypeName: "سداد الديون",
        policyVersionId: 9,
        status: "human_study",
        blocked: [
          { code: "other-program-durations", titleAr: "مدد الشروط", parts: ["eligibility"] },
        ],
      },
      {
        supportTypeId: 3,
        supportTypeName: "إعانة زواج",
        policyVersionId: null,
        status: "human_study",
        blocked: [],
      },
      {
        supportTypeId: 4,
        supportTypeName: "سداد إيجار",
        policyVersionId: 12,
        status: "automated",
        blocked: [],
      },
    ];
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    const nafaqa = screen.getByTestId("automation-status-1");
    expect(nafaqa.textContent).toContain("مؤتمت جزئيًا");
    expect(nafaqa.textContent).toContain(AUTOMATION_PART_LABELS_AR.eligibility);
    expect(nafaqa.textContent).toContain(AUTOMATION_PART_LABELS_AR.amount);
    expect(nafaqa.textContent).toContain("معنى حد 1,200 في النفقة");
    expect(nafaqa.textContent).not.toMatch(DECISION_CODE_IN_TEXT); // العنوان العربي من الخادم، والرمز للمدقق وحده
    expect(screen.getByTestId("automation-status-2").textContent).toContain("دراسة بشرية");
    expect(screen.getByTestId("automation-status-3").textContent).toContain("لا نسخة نشطة");
    expect(screen.getByTestId("automation-status-4").textContent).toContain("مؤتمت");
    expect(screen.getByTestId("automation-status-4").textContent).not.toContain("جزئيًا");
    expect(screen.getByRole("button", { name: /معيار نفقة/ }).textContent).toContain("مؤتمت جزئيًا");
  });

  it("حالة الأتمتة: رفض الخادم يظهر رسالته، ولا تُطلب خارج تبويب السياسات", () => {
    extra.automationError = { message: "لا تملك قراءة السياسات." };
    render(<AdminDashboard />);
    expect(screen.queryByTestId("automation-status-error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    expect(screen.getByTestId("automation-status-error").textContent).toContain(
      "لا تملك قراءة السياسات."
    );
  });
});

describe("حد الاعتماد الأعلى بقارئ المبالغ المشترك", () => {
  it("الفاصلة للآلاف وحدها، والفاصلة في غير موضعها ملتبسة لا تُقرأ كسرًا، والأرقام العربية والفارسية مقبولة", () => {
    expect(higherTierAboveOf("")).toEqual({ value: null, issue: null });
    expect(higherTierAboveOf("1,200")).toEqual({ value: 1200, issue: null });
    expect(higherTierAboveOf("١٢٠٠٫٥")).toEqual({ value: 1200.5, issue: null });
    expect(higherTierAboveOf("۲۰۰۰")).toEqual({ value: 2000, issue: null });
    expect(higherTierAboveOf("12,50").value).toBeNull();
    expect(higherTierAboveOf("12,50").issue).toContain("ملتبسة");
    expect(higherTierAboveOf("-5").issue).toBe("اكتب الحد رقمًا غير سالب، أو اتركه فارغًا.");
  });
});
