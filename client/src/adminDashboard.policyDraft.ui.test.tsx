import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  policyDescription: "وصف المعيار الحالي" as string | null,
  detail: null as unknown,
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
const baseDetail = (ruleSchema: unknown, description: string | null) => ({
  policy: { id: 1, name: "معيار نفقة المعتمد", description, supportTypeId: 1 },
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
    ruleSchema,
  },
});
const legacyRule = {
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
              policy: {
                id: 1,
                name: "معيار نفقة المعتمد",
                description: s.policyDescription,
                supportTypeId: 1,
              },
              supportType: type,
              activeVersionId: 4,
            },
          ],
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      listVersions: {
        useQuery: () => ({ data: [draftVersion], isLoading: false, refetch: vi.fn() }),
      },
      validateDraft: { useQuery: () => ({ data: [], isLoading: false }) },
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
      getVersion: { useQuery: () => ({ data: s.detail, isLoading: false }) },
      automationStatus: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      compareVersions: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      createDraft: {
        useMutation: () => ({ mutateAsync: s.createDraft, isPending: false, error: null }),
      },
      updateDraft: {
        useMutation: () => ({ mutateAsync: s.updateDraft, isPending: false, error: null }),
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

import { policyTemplatesV2 } from "../../server/rulesEngine";
import AdminDashboard from "@/pages/AdminDashboard";

const BOILERPLATE = "نسخة قابلة للنقاش قبل أن تصبح المعيار النشط.";
/** خطوات المحرر: 1 البرنامج، 2 الأسئلة، 3 القرار، 4 المبلغ والجداول، 5 المستندات والمراحل، 6 المراجعة. */
const goToStep = (number: number) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^الخطوة ${number}:`) }));
const ruleType = () => screen.getByLabelText("طريقة الاقتراح") as HTMLSelectElement;
const option = (value: string) =>
  Array.from(ruleType().options).find(item => item.value === value)!;

describe("لوحة الإدارة: مسودة السياسة", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    s.policyDescription = "وصف المعيار الحالي";
    s.detail = null;
    window.history.replaceState({}, "", "/");
  });

  it("تغيّر ?tab في الرابط وأنت على /admin يغيّر التبويب فعلًا", async () => {
    window.history.replaceState({}, "", "/admin");
    render(<AdminDashboard />);
    expect(screen.getByText(/لماذا لا ننشر معيارين/)).toBeTruthy();
    act(() => {
      window.history.pushState({}, "", "/admin?tab=criteria");
    });
    await waitFor(() => expect(screen.queryByText(/لماذا لا ننشر معيارين/)).toBeNull());
    expect(await screen.findByRole("button", { name: /معيار نفقة المعتمد/ })).toBeTruthy();
  });

  it("مسودة تطوير لمعيار قائم تبدأ باسمه ووصفه الحاليين لا بنص جاهز", async () => {
    s.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "أنشئ مسودة تطوير" }));
    expect(await screen.findByDisplayValue("معيار نفقة المعتمد")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(s.createDraft).toHaveBeenCalledTimes(1));
    expect(s.createDraft.mock.calls[0][0]).toMatchObject({
      policyId: 1,
      name: "معيار نفقة المعتمد",
      description: "وصف المعيار الحالي",
    });
  });

  it("معيار قائم بلا وصف لا يرسل وصفًا (فيبقى كما هو في الخادم)، ولا يُرسل النص الجاهز أبدًا", async () => {
    s.policyDescription = null;
    s.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "أنشئ مسودة تطوير" }));
    expect(await screen.findByDisplayValue("معيار نفقة المعتمد")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(s.createDraft).toHaveBeenCalledTimes(1));
    const payload = s.createDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("description");
    expect(JSON.stringify(payload)).not.toContain(BOILERPLATE);
  });

  it("معيار جديد لا يرسل النص الجاهز، وتعديل مسودة محفوظة يرسل وصف معيارها الحالي", async () => {
    s.createDraft.mockResolvedValue({ policyId: 1, versionId: 9, versionNumber: 3 });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
    expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(s.createDraft).toHaveBeenCalledTimes(1));
    const fresh = s.createDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(fresh).not.toHaveProperty("policyId", 1);
    expect(fresh).not.toHaveProperty("description");
    cleanup();
    s.detail = baseDetail(legacyRule, "وصف المعيار الحالي");
    s.updateDraft.mockResolvedValue({ success: true });
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة المعتمد/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسودة" }));
    await waitFor(() => expect(s.updateDraft).toHaveBeenCalledTimes(1));
    expect(s.updateDraft.mock.calls[0][0]).toMatchObject({
      versionId: 5,
      name: "معيار نفقة المعتمد",
      description: "وصف المعيار الحالي",
    });
  });

  it("جدول المبلغ والتصنيف يُعطَّلان بتلميح عربي حين لا جدول في النسخة، ويُفعَّلان حين يوجد", async () => {
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /مسودة معيار/ }));
    expect(await screen.findByText("إنشاء مسودة معيار")).toBeTruthy();
    goToStep(4);
    fireEvent.click(screen.getByLabelText("تفعيل قاعدة منفعة لهذه النسخة"));
    expect(option("table_lookup").disabled).toBe(true);
    expect(option("classification_conditional").disabled).toBe(true);
    expect(option("fixed").disabled).toBe(false);
    expect(screen.getAllByText(/يحتاج جدولًا في هذه النسخة/).length).toBeGreaterThan(0);
    cleanup();
    s.detail = baseDetail(policyTemplatesV2.nafaqa, null);
    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "المسودات والمعايير" }));
    fireEvent.click(screen.getByRole("button", { name: /معيار نفقة المعتمد/ }));
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(await screen.findByText("تعديل مسودة محفوظة")).toBeTruthy();
    goToStep(4);
    fireEvent.click(screen.getByLabelText("تفعيل قاعدة منفعة لهذه النسخة"));
    expect(option("table_lookup").disabled).toBe(false);
    expect(option("classification_conditional").disabled).toBe(true);
  });
});
