import React from "react";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * قسم «الأسرة» في دراسة الحالة (والقاعدتان 7 و12): الأعداد الثلاثة، وبطاقات الأفراد بصحة كل فرد
 * للباحث، و«مسجل برقم هوية» بلا الرقم، وتنبيه الطلب الآخر برقم مرجعه وحده، وملاحظة اختلاف المعالين، ودرجا الفرد وإنهاء العضوية.
 */
type Call = Record<string, unknown>;
type ApiError = { message: string; data?: Record<string, unknown> } | null;
const api = vi.hoisted(() => ({
  household: undefined as unknown,
  loading: false,
  error: null as ApiError,
  calls: {} as Record<string, Call[]>,
  results: {} as Record<string, unknown>,
  rejections: {} as Record<string, ApiError>,
  delays: {} as Record<string, number>,
  refetch: vi.fn(),
}));

vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (name: string) => ({
    useMutation: () => ({
      mutateAsync: async (input: Call) => {
        (api.calls[name] ??= []).push(input);
        // استجابة خادم أبطأ من دورة واحدة: ما يُعرض بعد الإجراء يُنتظر بـ findBy، لا بتفريغ دورة واحدة.
        if (api.delays[name]) await new Promise(resolve => setTimeout(resolve, api.delays[name]));
        const rejection = api.rejections[name];
        if (rejection) throw Object.assign(new Error(rejection.message), rejection);
        return api.results[name] ?? {};
      },
      isPending: false,
    }),
  });
  return {
    trpc: {
      casework: {
        household: {
          useQuery: (input: unknown, options?: unknown) => {
            (api.calls.householdQuery ??= []).push({ input, options } as Call);
            return {
              data: api.loading || api.error ? undefined : api.household,
              isLoading: api.loading,
              error: api.error,
              refetch: api.refetch,
            };
          },
        },
        linkHousehold: mutation("linkHousehold"),
        upsertHouseholdMember: mutation("upsertHouseholdMember"),
        endHouseholdMember: mutation("endHouseholdMember"),
      },
    },
  };
});

import { HouseholdTab } from "@/components/HouseholdTab";
import {
  AMOUNT_NOTE_LABELS_AR,
  HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR,
} from "@shared/presentationLabels";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const member = (overrides: Record<string, unknown> = {}) => ({
  id: 11,
  relation: "head",
  isDependent: false,
  isChild: false,
  birthDate: "1980-01-01",
  healthCondition: "chronic",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  hasNationalId: true,
  ...overrides,
});
const view = (overrides: Record<string, unknown> = {}) => ({
  householdId: 5,
  members: [
    member(),
    member({
      id: 12,
      relation: "child",
      isDependent: true,
      isChild: true,
      birthDate: "2015-05-05",
      healthCondition: "disabled",
      hasNationalId: false,
    }),
  ],
  counts: { membersCount: 2, dependentsCount: 1, childrenCount: 1 },
  healthTop: "disability",
  dependentsFact: 1,
  dependentsMismatch: false,
  otherApplications: [],
  ...overrides,
});
const show = (canWrite = true) =>
  render(<HouseholdTab applicationId={44} canWrite={canWrite} onChanged={vi.fn()} />);
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("قسم الأسرة في دراسة الحالة", () => {
  beforeEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 }));
  afterEach(() => {
    cleanup();
    Object.assign(api, {
      household: undefined,
      loading: false,
      error: null,
      calls: {},
      results: {},
      rejections: {},
      delays: {},
    });
    api.refetch.mockReset();
  });

  it("على عرض 360: الأعداد الثلاثة بأرقام ثابتة الاتجاه، وبطاقة لكل فرد بالعلاقة وشارتي «معال» و«ولد» وصحته، و«مسجل برقم هوية» بلا الرقم", () => {
    api.household = view();
    show();
    const counts = screen.getByTestId("household-counts");
    for (const label of ["الأفراد", "المعالون", "الأولاد"])
      expect(within(counts).getByText(label)).toBeTruthy();
    expect(
      within(counts)
        .getAllByText(/^[12]$/)
        .every(node => node.getAttribute("dir") === "ltr")
    ).toBe(true);
    const head = screen.getByTestId("household-member-11");
    expect(head.textContent).toContain("رب الأسرة");
    expect(head.textContent).toContain("مرض مزمن");
    expect(head.textContent).toContain("مسجل برقم هوية");
    expect(head.textContent).not.toContain("معال");
    const child = screen.getByTestId("household-member-12");
    expect(child.textContent).toContain("ابن أو ابنة");
    expect(within(child).getByText("معال")).toBeTruthy();
    expect(within(child).getByText("ولد")).toBeTruthy();
    expect(child.textContent).toContain("إعاقة");
    expect(child.textContent).not.toContain("مسجل برقم هوية");
    expect(screen.queryByText(/nationalIdHash|hasNationalId/)).toBeNull();
    for (const button of screen.getAllByRole("button"))
      expect(button.className).toContain("min-h-11");
    expect(api.calls.householdQuery?.[0]).toMatchObject({ input: { applicationId: 44 } });
  });

  it("تنبيه «يوجد طلب آخر للأسرة نفسها» برقم المرجع وحده داخل bdi، بلا أي بيانات أخرى", () => {
    api.household = view({ otherApplications: [{ referenceCode: "SUP-2026-0042" }] });
    show();
    const notice = screen.getByTestId("household-other-applications");
    expect(notice.textContent).toContain(HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR);
    const code = within(notice).getByText("SUP-2026-0042");
    expect(code.tagName).toBe("BDI");
    expect(code.getAttribute("dir")).toBe("ltr");
    expect(
      notice.textContent
        ?.replace(HOUSEHOLD_OTHER_APPLICATION_NOTICE_AR, "")
        .replace("SUP-2026-0042", "")
        .replace(/[\s:،.]/g, "")
    ).toBe("");
  });

  it("ملاحظة اختلاف المعالين (household-concepts) حين يختلف عدد الحقيقة عن لقطة الأسرة، وتغيب حين يتساويان", () => {
    api.household = view({ dependentsFact: 3, dependentsMismatch: true });
    show();
    const note = screen.getByTestId("household-dependents-mismatch");
    expect(note.textContent).toContain(AMOUNT_NOTE_LABELS_AR.dependents_mismatch);
    expect(within(note).getByText("3").getAttribute("dir")).toBe("ltr");
    cleanup();
    api.household = view();
    show();
    expect(screen.queryByTestId("household-dependents-mismatch")).toBeNull();
  });

  it("طلب بلا أسرة: شرح وزر «اربط الطلب بأسرة» يرسل مفتاح منع التكرار، ويعرض نتيجة الربط وتنبيه الطلب الآخر", async () => {
    api.household = view({
      householdId: null,
      members: [],
      counts: { membersCount: 0, dependentsCount: 0, childrenCount: 0 },
      healthTop: null,
    });
    api.results.linkHousehold = {
      householdId: 5,
      created: false,
      matchedBy: "head_national_id",
      otherApplications: [{ referenceCode: "SUP-2026-0042" }],
      dataRevision: 4,
    };
    api.delays.linkHousehold = 30;
    show();
    expect(screen.getByTestId("household-empty").textContent).toContain(
      "لم يُربط هذا الطلب بأسرة بعد"
    );
    expect(screen.queryByRole("button", { name: "أضف فردًا" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "اربط الطلب بأسرة" }));
    await flush();
    expect(api.calls.linkHousehold?.[0]).toMatchObject({ applicationId: 44 });
    expect(api.calls.linkHousehold?.[0]).not.toHaveProperty("householdId");
    expect(api.calls.linkHousehold?.[0]?.idempotencyKey).toMatch(UUID);
    const status = await screen.findByTestId("household-notice");
    expect(status.textContent).toContain("رُبط الطلب بأسرة قائمة");
    expect(within(status).getByText("SUP-2026-0042").getAttribute("dir")).toBe("ltr");
    await waitFor(() => expect(api.refetch).toHaveBeenCalled());
  });

  it("درج «أضف فردًا»: رقم الهوية رقمي بلا إكمال تلقائي، ويُرسل مرة ثم لا يظهر بعد الحفظ في أي مكان", async () => {
    api.household = view();
    api.results.upsertHouseholdMember = {
      memberId: 13,
      householdId: 5,
      dataRevision: 5,
      matchedOtherHousehold: false,
      otherApplications: [],
    };
    api.delays.upsertHouseholdMember = 30;
    show();
    fireEvent.click(screen.getByRole("button", { name: "أضف فردًا" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("أضف فردًا أو عدّله")).toBeTruthy();
    const nid = within(sheet).getByLabelText("رقم الهوية الوطنية (اختياري)") as HTMLInputElement;
    expect(nid.getAttribute("inputmode")).toBe("numeric");
    expect(nid.getAttribute("autocomplete")).toBe("off");
    expect(nid.getAttribute("dir")).toBe("ltr");
    fireEvent.change(within(sheet).getByLabelText("صلة الفرد بالأسرة"), {
      target: { value: "child" },
    });
    fireEvent.click(within(sheet).getByLabelText("معال"));
    fireEvent.click(within(sheet).getByLabelText("ولد"));
    fireEvent.change(within(sheet).getByLabelText("الحالة الصحية"), {
      target: { value: "healthy" },
    });
    fireEvent.change(nid, { target: { value: "1023456789" } });
    fireEvent.change(within(sheet).getByLabelText("بداية العضوية"), {
      target: { value: "2026-09-01" },
    });
    for (const field of within(sheet).getAllByRole("combobox"))
      expect(field.className).toContain("min-h-11");
    for (const box of within(sheet).getAllByRole("checkbox"))
      expect(box.closest("label")?.className).toContain("min-h-11");
    fireEvent.click(within(sheet).getByRole("button", { name: "احفظ الفرد" }));
    await flush();
    const sent = api.calls.upsertHouseholdMember?.[0];
    expect(sent).toMatchObject({
      applicationId: 44,
      relation: "child",
      isDependent: true,
      isChild: true,
      healthCondition: "healthy",
      nationalId: "1023456789",
      effectiveFrom: "2026-09-01",
    });
    expect(sent).not.toHaveProperty("memberId");
    expect(sent?.idempotencyKey).toMatch(UUID);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain("1023456789");
    fireEvent.click(screen.getByRole("button", { name: "أضف فردًا" }));
    expect(
      (
        within(screen.getByRole("dialog")).getByLabelText(
          "رقم الهوية الوطنية (اختياري)"
        ) as HTMLInputElement
      ).value
    ).toBe("");
  });

  it("تعديل فرد: الحقول من بطاقته، ورقم الهوية فارغ لا يُعرض، ويُرسل memberId بلا nationalId حين يبقى فارغًا", async () => {
    api.household = view();
    show();
    fireEvent.click(
      within(screen.getByTestId("household-member-12")).getByRole("button", { name: "عدّل الفرد" })
    );
    const sheet = screen.getByRole("dialog");
    expect((within(sheet).getByLabelText("صلة الفرد بالأسرة") as HTMLSelectElement).value).toBe(
      "child"
    );
    expect((within(sheet).getByLabelText("الحالة الصحية") as HTMLSelectElement).value).toBe(
      "disabled"
    );
    expect(
      (within(sheet).getByLabelText("رقم الهوية الوطنية (اختياري)") as HTMLInputElement).value
    ).toBe("");
    fireEvent.click(within(sheet).getByRole("button", { name: "احفظ الفرد" }));
    await flush();
    const sent = api.calls.upsertHouseholdMember?.[0];
    expect(sent).toMatchObject({
      applicationId: 44,
      memberId: 12,
      relation: "child",
      isDependent: true,
      isChild: true,
      healthCondition: "disabled",
      birthDate: "2015-05-05",
      effectiveFrom: "2026-01-01",
    });
    expect(sent).not.toHaveProperty("nationalId");
  });

  it("الإتاحة: رقم هوية غير صالح يُمنع بخطأ عربي مربوط بالحقل (aria-describedby)، ورفض الخادم يظهر داخل الدرج", async () => {
    api.household = view();
    api.rejections.upsertHouseholdMember = {
      message: "هذا الفرد مسجّل في الأسرة نفسها بعضوية سارية.",
    };
    api.delays.upsertHouseholdMember = 30;
    show();
    fireEvent.click(screen.getByRole("button", { name: "أضف فردًا" }));
    const sheet = screen.getByRole("dialog");
    const nid = within(sheet).getByLabelText("رقم الهوية الوطنية (اختياري)");
    fireEvent.change(nid, { target: { value: "12345" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "احفظ الفرد" }));
    await flush();
    expect(api.calls.upsertHouseholdMember).toBeUndefined();
    // التركيز على أول حقل غير صالح بعد محاولة الحفظ، فلا يبدو الحفظ صامتًا في درج طويل على الجوال.
    await waitFor(() => expect(document.activeElement).toBe(nid));
    const describedBy = nid.getAttribute("aria-describedby") ?? "";
    expect(nid.getAttribute("aria-invalid")).toBe("true");
    expect(describedBy).not.toBe("");
    expect(document.getElementById(describedBy.split(" ").at(-1)!)?.textContent).toContain(
      "عشرة أرقام"
    );
    fireEvent.change(nid, { target: { value: "" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "احفظ الفرد" }));
    await flush();
    expect(api.calls.upsertHouseholdMember).toHaveLength(1);
    expect((await within(screen.getByRole("dialog")).findByRole("alert")).textContent).toContain(
      "مسجّل في الأسرة نفسها"
    );
  });

  it("إنهاء عضوية فرد بتاريخ: درج بتاريخ إلزامي يرسل memberId والتاريخ، والفرد المنتهي بلا زر إنهاء وبتاريخ نهايته", async () => {
    api.household = view({
      members: [
        member(),
        member({ id: 14, relation: "spouse", effectiveTo: "2026-08-31", hasNationalId: false }),
      ],
    });
    show();
    expect(
      within(screen.getByTestId("household-member-14")).queryByRole("button", {
        name: "أنهِ عضوية الفرد",
      })
    ).toBeNull();
    expect(screen.getByTestId("household-member-14").textContent).toContain("انتهت عضويته");
    expect(
      within(screen.getByTestId("household-member-14")).getByText("2026-08-31").getAttribute("dir")
    ).toBe("ltr");
    fireEvent.click(
      within(screen.getByTestId("household-member-11")).getByRole("button", {
        name: "أنهِ عضوية الفرد",
      })
    );
    const sheet = screen.getByRole("dialog");
    type(/نهاية العضوية/, "");
    expect(
      (within(sheet).getByRole("button", { name: "أنهِ العضوية" }) as HTMLButtonElement).disabled
    ).toBe(true);
    type(/نهاية العضوية/, "2026-10-01");
    fireEvent.click(within(sheet).getByRole("button", { name: "أنهِ العضوية" }));
    await flush();
    expect(api.calls.endHouseholdMember?.[0]).toMatchObject({
      applicationId: 44,
      memberId: 11,
      effectiveTo: "2026-10-01",
    });
    expect(api.calls.endHouseholdMember?.[0]?.idempotencyKey).toMatch(UUID);
  });

  it("طلب بقرار نهائي: ملاحظة سبب القفل تحت العنوان، ولا «أضف فردًا» ولا «عدّل الفرد» ولا «أنهِ عضوية الفرد»", () => {
    api.household = view();
    render(
      <HouseholdTab
        applicationId={44}
        canWrite={false}
        lockedReason="صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
        onChanged={vi.fn()}
      />
    );
    expect(screen.getByTestId("household-locked").textContent).toBe(
      "صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
    );
    expect(
      screen.queryByRole("button", { name: /اربط الطلب|أضف فردًا|عدّل الفرد|أنهِ عضوية الفرد/ })
    ).toBeNull();
  });

  it("للاطلاع وحده: لا أزرار ربط ولا إضافة ولا تعديل ولا إنهاء، وتبقى الأعداد والأفراد", () => {
    api.household = view();
    show(false);
    expect(screen.getByTestId("household-counts")).toBeTruthy();
    expect(screen.getByTestId("household-member-11")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /اربط الطلب|أضف فردًا|عدّل الفرد|أنهِ عضوية الفرد/ })
    ).toBeNull();
  });

  it("حالات صريحة: تحميل، وخطأ برسالة الخادم، بدل قسم فارغ", () => {
    api.loading = true;
    show();
    expect(screen.getByRole("status").textContent).toContain("يجري تحميل بيانات الأسرة");
    cleanup();
    api.loading = false;
    api.error = { message: "لا يقع هذا الطلب ضمن نطاق دورك.", data: { code: "FORBIDDEN" } };
    show();
    expect(screen.getByRole("alert").textContent).toContain("لا يقع هذا الطلب ضمن نطاق دورك.");
  });

  it("الجوال (القاعدة 12): لا عرض أدنى ثابت يتجاوز الشاشة، والنماذج في ActionSheet، والتسميات من presentationLabels", () => {
    const source = readFileSync(`${process.cwd()}/client/src/components/HouseholdTab.tsx`, "utf8");
    expect(source).not.toMatch(/min-w-\[[3-9]\d{2}px\]/);
    expect(source).not.toMatch(/<table/);
    expect(source).toContain("ActionSheet");
    expect(source).toContain("HOUSEHOLD_RELATION_LABELS_AR");
    expect(source).toContain("HEALTH_CONDITION_LABELS_AR");
  });
});
