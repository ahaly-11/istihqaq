import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 7, name: "باحث", roles: ["researcher"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const api = vi.hoisted(() => ({
  list: { data: undefined as unknown, isLoading: false, error: null as null | { message: string } },
  calls: {
    list: [] as Array<{ enabled?: boolean }>,
    upsert: [] as unknown[],
    resolve: [] as unknown[],
    setBlocking: [] as unknown[],
    history: [] as unknown[],
  },
  refetch: vi.fn(),
}));

vi.mock("@/lib/trpc", () => {
  const mutation = (name: "upsert" | "resolve" | "setBlocking") => ({
    useMutation: () => ({
      mutate: (input: unknown) => api.calls[name].push(input),
      isPending: false,
      error: null,
    }),
  });
  return {
    trpc: {
      auth: {
        demoSignIn: {
          useMutation: () => ({
            mutate: () => {},
            mutateAsync: async () => {},
            isPending: false,
            error: null,
          }),
        },
        demoOptions: {
          useQuery: () => ({ data: { enabled: false }, isLoading: false, error: null }),
        },
      },
      useUtils: () => ({ decisionRegister: { invalidate: vi.fn() } }),
      decisionRegister: {
        list: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
            api.calls.list.push({ enabled: options?.enabled });
            return options?.enabled === false
              ? { data: undefined, isLoading: false, error: null, refetch: api.refetch }
              : { ...api.list, refetch: api.refetch };
          },
        },
        get: {
          useQuery: (input: { code: string }, options?: { enabled?: boolean }) => ({
            data: options?.enabled === false ? undefined : { item: null, latestEventId: 41 },
            isLoading: false,
          }),
        },
        history: {
          useQuery: (input: { code: string }) => {
            api.calls.history.push(input);
            return {
              data: {
                code: input.code,
                events: [
                  {
                    id: 1,
                    action: "created",
                    actionLabelAr: "إنشاء البند",
                    actorName: "البذور الأولية للسجل",
                    createdAt: "2026-10-05T08:00:00Z",
                    before: null,
                    after: { titleAr: "x" },
                  },
                  {
                    id: 2,
                    action: "edited",
                    actionLabelAr: "تحرير البند",
                    actorName: "مسؤولة السياسة",
                    createdAt: "2026-10-05T09:00:00Z",
                    before: { titleAr: "قديم" },
                    after: { titleAr: "جديد" },
                  },
                  {
                    id: 3,
                    action: "edited",
                    actionLabelAr: "تحرير البند",
                    actorName: "مسؤولة السياسة",
                    createdAt: "2026-10-05T10:00:00Z",
                    before: { sourceRef: "tpl.test.808", affectedAreas: ["nafaqa.amount.minimum"] },
                    after: { sourceRef: "مرجع داخلي آخر", affectedAreas: ["rent.amount.cap"] },
                  },
                ],
              },
              isLoading: false,
              error: null,
            };
          },
        },
        upsert: mutation("upsert"),
        resolve: mutation("resolve"),
        setBlocking: mutation("setBlocking"),
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    isAuthenticated: Boolean(auth.user),
    logout: vi.fn(),
  }),
}));

import { AuditViewerContext } from "@/components/DecisionCode";
import DecisionRegister, {
  affectedAreaLabelAr,
  affectedAreaLabelsAr,
  filterRegisterItems,
  parseAffectedAreas,
  parseResolvedValue,
  type RegisterItem,
} from "@/pages/DecisionRegister";
import { DECISION_REGISTER_SEEDS } from "../../server/domain/decisionRegister";

const base: RegisterItem = {
  id: 1,
  code: "voting-more-info-tie",
  titleAr: "التعادل في «طلب معلومات»",
  questionAr: "ما حكم التعادل في تصويت طلب المعلومات؟",
  safeConductAr: "يمنع التعادل القرار.",
  status: "open",
  statusLabelAr: "مفتوح",
  blocksAutomation: true,
  blocking: true,
  ownerLabel: "إدارة المشروع",
  sourceRef: "إعداد افتراضي للنسخة التجريبية",
  affectedAreas: ["committee.voting.moreInformationTieRule"],
  resolutionAr: null,
  resolvedValue: null,
  effectiveFrom: null,
  approvedAt: null,
  createdAt: "2026-10-05T08:00:00Z",
  updatedAt: "2026-10-05T08:00:00Z",
  createdBy: null,
  updatedBy: null,
  approvedBy: null,
  supersedesCode: null,
  supersededByCode: null,
  editBlockedReason: null,
  approvalBlockedReason: null,
  latestEventId: 17,
};
const pending: RegisterItem = {
  ...base,
  id: 2,
  code: "nafaqa-minimum-amount",
  titleAr: "أقل مبلغ نفقة",
  status: "pending_confirmation",
  statusLabelAr: "بانتظار التأكيد",
  resolutionAr: "اعتمدته جهة الاعتماد بانتظار التأكيد.",
  affectedAreas: ["nafaqa.amount.approvalTier"],
};
const resolved: RegisterItem = {
  ...base,
  id: 3,
  code: "completion-and-appeal-terms",
  titleAr: "مدد الاستكمال والاعتراض",
  status: "resolved",
  statusLabelAr: "محسوم",
  blocksAutomation: false,
  blocking: false,
  resolutionAr: "مهلة استكمال 30 يومًا مع تذكيرين.",
  resolvedValue: { approvedBy: "جهة الاعتماد", recordedOutsidePlatform: true },
  effectiveFrom: "2025-12-31T21:00:00Z",
  affectedAreas: ["deadlines.completion"],
  editBlockedReason: "البند محسوم ولا يُعدَّل.",
  approvalBlockedReason: null,
};
const open2: RegisterItem = {
  ...base,
  id: 4,
  code: "voting-abstention",
  titleAr: "الامتناع والاعتذار",
  blocksAutomation: false,
  blocking: false,
  affectedAreas: ["committee.voting.abstention"],
  updatedBy: { id: 9, name: "مسؤولة السياسة" },
};
const setList = (items: RegisterItem[], viewer = { canEdit: false, canApprove: false }) => {
  api.list = { data: { items, counts: {}, viewer }, isLoading: false, error: null };
};
/** البطاقة باسمها الظاهر (العنوان)، لا برمز البند. */
const titleOf = (code: string) =>
  [base, pending, resolved, open2].find(item => item.code === code)!.titleAr;
const card = (code: string) => screen.getByRole("article", { name: `البند «${titleOf(code)}»` });

describe("صفحة سجل القرارات المؤسسية", () => {
  afterEach(() => {
    cleanup();
    auth.user = { id: 7, name: "باحث", roles: ["researcher"] };
    api.calls = { list: [], upsert: [], resolve: [], setBlocking: [], history: [] };
    api.list = { data: undefined, isLoading: false, error: null };
  });

  it("القيمة المبدئية من المنصة تُعرض بوصفها كذلك، لا اعتمادًا من الجهة", () => {
    setList([{ ...resolved, resolvedValue: { platformDefault: true } }]);
    render(<DecisionRegister />);
    expect(
      within(card("completion-and-appeal-terms")).getByText(
        /قيمة مبدئية من المنصة لم تعتمدها جهتك بعد/
      )
    ).toBeTruthy();
  });

  it("القارئ يرى البطاقات بالسؤال والتصرف الآمن والمناطق بعبارة عربية، بلا مرجع ولا مفتاح آلي، وبلا تحرير ولا حسم", () => {
    setList([base, pending, resolved]);
    render(<DecisionRegister />);
    const tie = card("voting-more-info-tie");
    expect(within(tie).getByText("ما حكم التعادل في تصويت طلب المعلومات؟")).toBeTruthy();
    expect(within(tie).getByText("يمنع التعادل القرار.")).toBeTruthy();
    expect(within(tie).getByText("يحجب الأتمتة")).toBeTruthy();
    // المنطقة بعبارتها العربية، والمفتاح الآلي والمرجع الداخلي للمدقق وحده.
    expect(within(tie).getByText("تصويت اللجنة")).toBeTruthy();
    expect(within(tie).queryByText("committee.voting.moreInformationTieRule")).toBeNull();
    expect(within(tie).queryByText("إعداد افتراضي للنسخة التجريبية")).toBeNull();
    expect(within(tie).queryByText(/المرجع/)).toBeNull();
    expect(within(tie).getByText("البذور الأولية للسجل")).toBeTruthy();
    expect(
      within(card("nafaqa-minimum-amount")).getByText("الحسم المقترح بانتظار التأكيد")
    ).toBeTruthy();
    const done = card("completion-and-appeal-terms");
    expect(within(done).getByText("نص الحسم")).toBeTruthy();
    expect(within(done).getByText(/جهة الاعتماد \(اعتماد خارج المنصة\)/)).toBeTruthy();
    expect(within(done).queryByText("التصرف الآمن المطبق إلى الحسم")).toBeNull();
    expect(screen.queryByRole("button", { name: /تحرير|حسم|بند جديد|الحجب/ })).toBeNull();
  });

  // المرجع ومفاتيح المناطق للمدقق وحده (AuditOnly)، فيراها من يملك audit.read.
  it("المدقق يرى المرجع الداخلي ومفاتيح المناطق مع العبارة العربية", () => {
    auth.user = { id: 3, name: "المدقق", roles: ["auditor"] };
    setList([base]);
    render(
      <AuditViewerContext.Provider value={true}>
        <DecisionRegister />
      </AuditViewerContext.Provider>
    );
    const tie = card("voting-more-info-tie");
    expect(within(tie).getByText("إعداد افتراضي للنسخة التجريبية")).toBeTruthy();
    expect(within(tie).getByText("committee.voting.moreInformationTieRule")).toBeTruthy();
    expect(within(tie).getByText("تصويت اللجنة")).toBeTruthy();
  });

  it("التصفية بالحالة وبالحجب وبالبحث، مع العدد لكل تصفية وحالة فارغة تعيد العرض الكامل", () => {
    setList([base, pending, resolved, open2]);
    render(<DecisionRegister />);
    const filters = screen.getByRole("group", { name: "تصفية البنود بالحالة" });
    fireEvent.click(within(filters).getByRole("button", { name: /بانتظار التأكيد/ }));
    expect(screen.getAllByRole("article").map(node => node.getAttribute("aria-label"))).toEqual([
      `البند «${pending.titleAr}»`,
    ]);
    fireEvent.click(within(filters).getByRole("button", { name: /يحجب الأتمتة/ }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(
      within(filters)
        .getByRole("button", { name: /يحجب الأتمتة/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    fireEvent.click(within(filters).getByRole("button", { name: /الكل/ }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "abstention" } });
    expect(screen.getAllByRole("article").map(node => node.getAttribute("aria-label"))).toEqual([
      `البند «${open2.titleAr}»`,
    ]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "لا شيء يطابق" } });
    expect(screen.getByText("لا بنود تطابق التصفية الحالية.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "اعرض كل البنود" }));
    expect(screen.getAllByRole("article")).toHaveLength(4);
  });

  it("سجل البند يعرض الأحداث بالفاعل وما تغيّر", () => {
    setList([open2]);
    render(<DecisionRegister />);
    fireEvent.click(within(card("voting-abstention")).getByRole("button", { name: /سجل البند/ }));
    const history = screen.getByRole("list", { name: `سجل البند «${open2.titleAr}»` });
    // حدث تحرير ثانٍ (المرجع والمناطق) أُضيف إلى البيانات الوهمية، فصار «تحرير البند» مرتين.
    expect(within(history).getAllByText("تحرير البند")).toHaveLength(2);
    expect(within(history).getByText("قديم")).toBeTruthy();
    expect(within(history).getByText("جديد")).toBeTruthy();
    // تغيّر المرجع لا يظهر لغير المدقق، والمناطق بعبارتها العربية لا بمفاتيحها.
    expect(within(history).queryByText(/مرجع داخلي آخر/)).toBeNull();
    expect(within(history).queryByText("المرجع")).toBeNull();
    expect(within(history).getByText("مبلغ النفقة")).toBeTruthy();
    expect(within(history).getByText(/مبلغ الإيجار/)).toBeTruthy();
    expect(within(history).queryByText(/nafaqa|rent\./)).toBeNull();
    expect(api.calls.history).toEqual([{ code: "voting-abstention" }]);
  });

  it("مسؤول السياسة يحرر البند المفتوح بلا حقل حجب ولا حالة، ويُرسل آخر حدث من لقطة البند التي يحررها، ولا يحرر المحسوم", () => {
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base, resolved], { canEdit: true, canApprove: false });
    render(<DecisionRegister />);
    expect(screen.getByRole("button", { name: "بند جديد" })).toBeTruthy();
    expect(
      within(card("completion-and-appeal-terms")).queryByRole("button", { name: /تحرير/ })
    ).toBeNull();
    expect(
      within(card("voting-more-info-tie")).queryByRole("button", { name: /^حسم$/ })
    ).toBeNull();
    fireEvent.click(within(card("voting-more-info-tie")).getByRole("button", { name: /تحرير/ }));
    const form = screen.getByRole("form", { name: `تحرير البند «${base.titleAr}»` });
    expect(within(form).queryByText(/يحجب الأتمتة؟|blocksAutomation/)).toBeNull();
    expect(within(form).queryByRole("checkbox")).toBeNull();
    fireEvent.change(within(form).getByLabelText(/المناطق المتأثرة/), {
      target: {
        value:
          "committee.voting.moreInformationTieRule\ncommittee.voting.tie, committee.voting.tie",
      },
    });
    fireEvent.click(within(form).getByRole("button", { name: "حفظ التحرير" }));
    expect(api.calls.upsert).toHaveLength(1);
    // 17 من لقطة القائمة التي مُلئ منها النموذج، لا 41 من استعلام أحدث لم يُعرض محتواه.
    expect(api.calls.upsert[0]).toMatchObject({
      code: "voting-more-info-tie",
      basedOnEventId: 17,
      affectedAreas: ["committee.voting.moreInformationTieRule", "committee.voting.tie"],
    });
    expect(api.calls.upsert[0]).not.toHaveProperty("blocksAutomation");
    expect(api.calls.upsert[0]).not.toHaveProperty("status");
  });

  it("نسخة أحدث تصل والنموذج مفتوح: يبقى الأساس القديم مع المحتوى القديم، ويُعرض تحميل الأحدث فيُستبدل الاثنان معًا", () => {
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base], { canEdit: true, canApprove: false });
    const view = render(<DecisionRegister />);
    fireEvent.click(within(card("voting-more-info-tie")).getByRole("button", { name: /تحرير/ }));
    setList([{ ...base, titleAr: "عنوان حرره زميل", latestEventId: 18 }], {
      canEdit: true,
      canApprove: false,
    });
    view.rerender(<DecisionRegister />);
    const form = screen.getByRole("form", { name: "تحرير البند «عنوان حرره زميل»" });
    expect((within(form).getByLabelText("العنوان") as HTMLInputElement).value).toBe(base.titleAr);
    expect(within(form).getByRole("alert").textContent).toContain("نسخة أحدث");
    fireEvent.click(within(form).getByRole("button", { name: "حفظ التحرير" }));
    expect(api.calls.upsert[0]).toMatchObject({ basedOnEventId: 17, titleAr: base.titleAr });
    fireEvent.click(within(form).getByRole("button", { name: /حمّل النسخة الأحدث/ }));
    expect((within(form).getByLabelText("العنوان") as HTMLInputElement).value).toBe(
      "عنوان حرره زميل"
    );
    fireEvent.click(within(form).getByRole("button", { name: "حفظ التحرير" }));
    expect(api.calls.upsert[1]).toMatchObject({ basedOnEventId: 18, titleAr: "عنوان حرره زميل" });
  });

  it("نموذج «بند جديد» لا يرسل رمزًا موجودًا في السجل، ويدل على بطاقته للتحرير", () => {
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base, pending], { canEdit: true, canApprove: false });
    render(<DecisionRegister />);
    fireEvent.click(screen.getByRole("button", { name: "بند جديد" }));
    const form = screen.getByRole("form", { name: "بند جديد في السجل" });
    fireEvent.change(within(form).getByLabelText(/رمز البند/), {
      target: { value: " nafaqa-minimum-amount " },
    });
    expect(within(form).getByRole("alert").textContent).toContain("موجود");
    const submit = within(form).getByRole("button", { name: "إنشاء البند" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(form);
    expect(api.calls.upsert).toHaveLength(0);
  });

  it("بند جديد يمكن أن يحل محل بند محسوم", () => {
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base, resolved], { canEdit: true, canApprove: false });
    render(<DecisionRegister />);
    fireEvent.click(screen.getByRole("button", { name: "بند جديد" }));
    const form = screen.getByRole("form", { name: "بند جديد في السجل" });
    fireEvent.change(within(form).getByLabelText(/رمز البند/), {
      target: { value: "completion-terms-r2" },
    });
    fireEvent.change(within(form).getByLabelText("العنوان"), {
      target: { value: "مدد الاستكمال (مراجعة)" },
    });
    fireEvent.change(within(form).getByLabelText("السؤال المطلوب حسمه"), {
      target: { value: "هل تتغير مهلة الاستكمال؟" },
    });
    fireEvent.change(within(form).getByLabelText(/التصرف الآمن قبل الحسم/), {
      target: { value: "تبقى 30 يومًا." },
    });
    fireEvent.change(within(form).getByLabelText(/المناطق المتأثرة/), {
      target: { value: "deadlines.completion" },
    });
    fireEvent.change(within(form).getByLabelText("المرجع"), {
      target: { value: "إعداد افتراضي للنسخة التجريبية" },
    });
    fireEvent.change(within(form).getByLabelText(/يحل محل بند محسوم/), {
      target: { value: "completion-and-appeal-terms" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "إنشاء البند" }));
    expect(api.calls.upsert[0]).toMatchObject({
      code: "completion-terms-r2",
      supersedesCode: "completion-and-appeal-terms",
      affectedAreas: ["deadlines.completion"],
    });
    expect(api.calls.upsert[0]).not.toHaveProperty("basedOnEventId");
  });

  it("صاحب الاعتماد يحسم بعد تأكيد صريح فيسري الحسم من لحظة حفظه (لا تاريخ مؤجل)، ويغيّر الحجب بسبب، ويرى سبب المنع إن حرر البند", () => {
    auth.user = { id: 5, name: "صاحب الاعتماد", roles: ["approval_authority"] };
    setList(
      [
        base,
        {
          ...open2,
          approvalBlockedReason:
            "لا يجوز لمن حرر بند سجل القرارات آخر مرة أن يحسمه أو يغيّر حجبه. يحسمه صاحب اعتماد آخر.",
        },
      ],
      { canEdit: false, canApprove: true }
    );
    render(<DecisionRegister />);
    const blocked = card("voting-abstention");
    expect(within(blocked).queryByRole("button", { name: /^حسم$/ })).toBeNull();
    expect(within(blocked).getByRole("note").textContent).toContain("حرر");
    fireEvent.click(within(card("voting-more-info-tie")).getByRole("button", { name: /^حسم$/ }));
    const form = screen.getByRole("form", { name: `حسم البند «${base.titleAr}»` });
    expect(form.querySelector("input[type=date]")).toBeNull();
    expect(form.textContent).toContain("يسري الحسم من لحظة حفظه");
    fireEvent.change(within(form).getByLabelText("نص الحسم ومبرره"), {
      target: { value: "التعادل يُعاد عرضه على اللجنة." },
    });
    const submit = within(form).getByRole("button", { name: /حسم البند/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(form).getByRole("checkbox"));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(api.calls.resolve).toHaveLength(1);
    const sent = api.calls.resolve[0] as {
      code: string;
      resolutionAr: string;
      effectiveFrom: Date;
      resolvedValue?: unknown;
    };
    expect(sent).toMatchObject({
      code: "voting-more-info-tie",
      resolutionAr: "التعادل يُعاد عرضه على اللجنة.",
    });
    expect(sent.effectiveFrom).toBeInstanceOf(Date);
    expect(Math.abs(sent.effectiveFrom.getTime() - Date.now())).toBeLessThan(60_000);
    expect(sent).not.toHaveProperty("resolvedValue");
    fireEvent.click(
      within(card("voting-more-info-tie")).getByRole("button", { name: /رفع الحجب/ })
    );
    const blocking = screen.getByRole("form", { name: `تغيير حجب البند «${base.titleAr}»` });
    fireEvent.change(within(blocking).getByLabelText("السبب"), {
      target: { value: "التصرف الآمن يكفي حتى الحسم." },
    });
    fireEvent.click(within(blocking).getByRole("button", { name: "ارفع الحجب" }));
    expect(api.calls.setBlocking).toEqual([
      {
        code: "voting-more-info-tie",
        blocksAutomation: false,
        reason: "التصرف الآمن يكفي حتى الحسم.",
      },
    ]);
  });

  it("محرر البند بلا مستقل متاح يرى «حسم» و«رفع الحجب» مع تنبيه الاستثناء المعلن، فالخادم وحده يقرر", () => {
    auth.user = {
      id: 9,
      name: "مسؤولة السياسة وصاحبة اعتماد",
      roles: ["policy_officer", "approval_authority"],
    };
    setList(
      [
        {
          ...open2,
          blocksAutomation: true,
          blocking: true,
          approvalSodNote:
            "لا يجوز لمن حرر بند سجل القرارات آخر مرة أن يحسمه أو يغيّر حجبه. يحسمه صاحب اعتماد آخر. ولا يوجد الآن صاحب اعتماد مستقل متاح، فيجوز لك الحسم وتغيير الحجب ويُسجَّل استثناءً معلنًا يُشعَر به أصحاب الاعتماد والمدقق.",
        },
      ],
      { canEdit: true, canApprove: true }
    );
    render(<DecisionRegister />);
    const item = card("voting-abstention");
    expect(within(item).getByRole("button", { name: /^حسم$/ })).toBeTruthy();
    expect(within(item).getByRole("button", { name: /رفع الحجب/ })).toBeTruthy();
    expect(within(item).getByTestId("register-sod-note").textContent).toContain("استثناءً معلنًا");
    fireEvent.click(within(item).getByRole("button", { name: /^حسم$/ }));
    expect(screen.getByRole("form", { name: `حسم البند «${open2.titleAr}»` })).toBeTruthy();
  });

  it("«بند جديد» في ActionBar ثابت يفتح درجًا فيه النموذج، ولا شريط للقارئ", () => {
    setList([base], { canEdit: false, canApprove: false });
    render(<DecisionRegister />);
    expect(screen.queryByTestId("action-bar")).toBeNull();
    cleanup();
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base], { canEdit: true, canApprove: false });
    render(<DecisionRegister />);
    const bar = screen.getByTestId("action-bar");
    expect(within(bar).getByRole("button", { name: "بند جديد" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "بند جديد في السجل" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "بند جديد" }));
    expect(screen.getByRole("form", { name: "بند جديد في السجل" })).toBeTruthy();
  });

  it("البطاقة مطوية على سطر ملخص (الرمز والحالة والعنوان) والتفاصيل خلف «التفاصيل»، والإجراءات ظاهرة", () => {
    auth.user = { id: 9, name: "مسؤولة السياسة", roles: ["policy_officer"] };
    setList([base], { canEdit: true, canApprove: false });
    render(<DecisionRegister />);
    const tie = card("voting-more-info-tie");
    const details = tie.querySelector("details") as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(within(details).getByText("ما حكم التعادل في تصويت طلب المعلومات؟")).toBeTruthy();
    expect(within(tie).getByRole("button", { name: /تحرير/ }).closest("details")).toBeNull();
  });

  it("يُعرض عشرة بنود ثم «اعرض المزيد»، ويعود العدد بتغيير التصفية", () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...base,
      id: 100 + index,
      code: `ب-${index + 1}`,
      titleAr: `بند رقم ${index + 1}`,
    }));
    setList(many);
    render(<DecisionRegister />);
    expect(screen.getAllByRole("article")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: /اعرض المزيد/ }));
    expect(screen.getAllByRole("article")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: /اعرض المزيد/ }));
    expect(screen.getAllByRole("article")).toHaveLength(25);
    expect(screen.queryByRole("button", { name: /اعرض المزيد/ })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ب-1" } });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    expect(screen.getAllByRole("article")).toHaveLength(10);
  });

  it("حالات التحميل والخطأ والفراغ تستعمل المكونات المشتركة", () => {
    api.list = { data: undefined, isLoading: true, error: null };
    render(<DecisionRegister />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    cleanup();
    api.list = {
      data: undefined,
      isLoading: false,
      error: { message: "سجل القرارات غير متاح حاليًا." },
    };
    render(<DecisionRegister />);
    expect(screen.getByTestId("error-state").textContent).toContain("غير متاح");
    cleanup();
    setList([]);
    render(<DecisionRegister />);
    expect(screen.getByTestId("empty-state")).toBeTruthy();
  });

  it("من لا يقرأ السياسات ولا الحوكمة يُمنع دون استدعاء القائمة", () => {
    for (const roles of [["finance"], ["system_admin"], ["applicant"]]) {
      auth.user = { id: 2, name: "مستخدم", roles };
      render(<DecisionRegister />);
      expect(
        screen.getByRole("heading", { name: "سجل القرارات لمن يقرأ السياسات أو الحوكمة" })
      ).toBeTruthy();
      cleanup();
    }
    expect(api.calls.list.every(call => call.enabled === false)).toBe(true);
  });

  it("حالات التحميل والخطأ والفراغ واضحة", () => {
    api.list = { data: undefined, isLoading: true, error: null };
    render(<DecisionRegister />);
    expect(screen.getByText("جارٍ تحميل سجل القرارات…")).toBeTruthy();
    cleanup();
    api.list = {
      data: undefined,
      isLoading: false,
      error: { message: "سجل القرارات غير متاح حاليًا." },
    };
    render(<DecisionRegister />);
    fireEvent.click(screen.getByRole("button", { name: /أعد المحاولة/ }));
    expect(api.refetch).toHaveBeenCalled();
    cleanup();
    setList([]);
    render(<DecisionRegister />);
    expect(screen.getByText(/لا بنود في السجل بعد/)).toBeTruthy();
  });

  it("أهداف اللمس 44px صراحةً (min-h-11) لكل زر وحقل", () => {
    auth.user = { id: 5, name: "صاحب الاعتماد", roles: ["approval_authority", "policy_officer"] };
    setList([base, pending, resolved], { canEdit: true, canApprove: true });
    render(<DecisionRegister />);
    fireEvent.click(within(card("voting-more-info-tie")).getByRole("button", { name: /^حسم$/ }));
    const controls = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("searchbox"),
      ...screen.getAllByRole("textbox"),
    ].filter(node => !node.closest("header"));
    for (const control of controls)
      expect(control.className, control.textContent ?? "").toContain("min-h-11");
  });
});

describe("أدوات صفحة سجل القرارات", () => {
  it("المعامِلات الآلية كائن JSON أو فارغة، والمناطق تُفصل بالسطر والفاصلة بلا تكرار", () => {
    expect(parseResolvedValue("")).toEqual({});
    expect(parseResolvedValue('{"a": 1}')).toEqual({ value: { a: 1 } });
    expect(parseResolvedValue("[1]").error).toContain("كائن");
    expect(parseResolvedValue("{bad").error).toContain("غير صالحة");
    expect(parseAffectedAreas("a.b\nc.d، a.b ,e")).toEqual(["a.b", "c.d", "e"]);
  });

  // المناطق المتأثرة تُعرض بعبارة عربية من أطول بادئة مطابقة، ولكل مفتاح في البذور عبارة.
  it("لكل منطقة متأثرة في البذور عبارة عربية، والبادئة الأطول تغلب، والمفتاح المجهول بلا عبارة", () => {
    for (const seed of DECISION_REGISTER_SEEDS)
      for (const area of seed.affectedAreas)
        expect(affectedAreaLabelAr(area), `${seed.code} ${area}`).toMatch(/^[؀-ۿ«»\s]+$/);
    expect(affectedAreaLabelAr("nafaqa.amount.minimum")).toBe("مبلغ النفقة");
    expect(affectedAreaLabelAr("nafaqa.somethingNew")).toBe("النفقة");
    expect(affectedAreaLabelAr("rules.conditionsAndControls.strength")).toBe("الشروط والضوابط");
    expect(affectedAreaLabelAr("rules.conditions.referenceDate")).toBe("الشروط الزمنية");
    expect(affectedAreaLabelAr("test.area")).toBeNull();
    expect(
      affectedAreaLabelsAr(["committee.voting.quorum", "committee.voting.tie", "test.area"])
    ).toEqual(["تصويت اللجنة"]);
  });

  it("التصفية بالبحث تشمل الرمز والعنوان والمناطق", () => {
    expect(
      filterRegisterItems([base, pending], "all", "approvalTier").map(item => item.code)
    ).toEqual(["nafaqa-minimum-amount"]);
    expect(
      filterRegisterItems([base, pending], "all", "مبلغ النفقة").map(item => item.code)
    ).toEqual(["nafaqa-minimum-amount"]);
    expect(filterRegisterItems([base, pending], "blocking", "").map(item => item.code)).toEqual([
      "voting-more-info-tie",
      "nafaqa-minimum-amount",
    ]);
    expect(
      filterRegisterItems([base, pending, resolved], "resolved", "").map(item => item.code)
    ).toEqual(["completion-and-appeal-terms"]);
  });
});
