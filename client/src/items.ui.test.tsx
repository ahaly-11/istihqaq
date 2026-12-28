import React from "react";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * قسم «البنود والمطالبات» في دراسة الحالة: بطاقات البنود بمبالغها وقرارها، وحقول الدين لنوعه
 * وحده، وتعويض التأمين لخسارة الحادث وحدها، والإزالة بسبب، ومرجع الفاتورة وتنبيه تكرارها برقم مرجع الطلب الآخر وحده، ومراجعة المطابقة.
 */
type Call = Record<string, unknown>;
type ApiError = { message: string; data?: Record<string, unknown> } | null;
const api = vi.hoisted(() => ({
  items: undefined as unknown,
  claims: undefined as unknown,
  itemsLoading: false,
  itemsError: null as ApiError,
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
        items: {
          useQuery: (input: unknown) => {
            (api.calls.itemsQuery ??= []).push(input as Call);
            return {
              data: api.itemsLoading || api.itemsError ? undefined : api.items,
              isLoading: api.itemsLoading,
              error: api.itemsError,
              refetch: api.refetch,
            };
          },
        },
        claims: {
          useQuery: (input: unknown) => {
            (api.calls.claimsQuery ??= []).push(input as Call);
            return { data: api.claims, isLoading: false, error: null, refetch: api.refetch };
          },
        },
        upsertItem: mutation("upsertItem"),
        removeItem: mutation("removeItem"),
        registerClaim: mutation("registerClaim"),
        reviewClaim: mutation("reviewClaim"),
      },
    },
  };
});

import { ItemsTab } from "@/components/ItemsTab";
import { CLAIM_DUPLICATE_NOTICE_AR } from "@shared/presentationLabels";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const item = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  applicationId: 44,
  itemType: "renovation",
  description: "ترميم دورة المياه",
  quantity: null,
  estimatedAmount: null,
  quotedAmount: null,
  provenAmount: null,
  counterpartyName: null,
  debtOriginalAmount: null,
  debtBalance: null,
  debtSettlementAmount: null,
  debtStartDate: null,
  debtLastPaymentDate: null,
  insuranceCompensation: null,
  decision: "pending",
  approvedQuantity: null,
  approvedAmount: null,
  decisionReason: null,
  decidedInRoundId: null,
  removedAt: null,
  removedReason: null,
  ...overrides,
});
const emptyClaims = { fingerprints: [], links: [] };
const show = (canWrite = true) =>
  render(<ItemsTab applicationId={44} canWrite={canWrite} onChanged={vi.fn()} />);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const sheet = () => screen.getByRole("dialog");
const field = (label: RegExp | string) => within(sheet()).getByLabelText(label) as HTMLInputElement;

describe("قسم البنود والمطالبات في دراسة الحالة", () => {
  beforeEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 }));
  afterEach(() => {
    cleanup();
    Object.assign(api, {
      items: undefined,
      claims: undefined,
      itemsLoading: false,
      itemsError: null,
      calls: {},
      results: {},
      rejections: {},
      delays: {},
    });
    api.refetch.mockReset();
  });

  it("بطاقة البند تعرض التقدير 16,400 والعرض 11,900 والمبلغ المقرر 11,900، وكل مبلغ داخل dir=ltr", () => {
    api.items = {
      items: [
        item({
          id: 7,
          itemType: "renovation",
          estimatedAmount: "16400.00",
          quotedAmount: "11900.00",
          decision: "approved",
          approvedAmount: "11900.00",
          decidedInRoundId: 12,
        }),
      ],
      removed: [],
    };
    api.claims = emptyClaims;
    show();
    const card = screen.getByTestId("item-card-7");
    expect(card.textContent).toContain("ترميم");
    expect(card.textContent).toContain("التقدير");
    expect(card.textContent).toContain("عرض السعر");
    expect(within(card).getByText("16,400.00").getAttribute("dir")).toBe("ltr");
    const decided = within(card).getByTestId("item-approved-amount");
    expect(decided.textContent).toContain("11,900.00");
    expect(
      within(card)
        .getAllByText("11,900.00")
        .every(node => node.getAttribute("dir") === "ltr")
    ).toBe(true);
    expect(within(card).getByTestId("item-decision-badge").textContent).toBe("معتمد");
  });

  it("بند ترميم مرفوض وبند أجهزة معتمد بقرارين مختلفين، ومجموع المعتمد وحده ظاهر بأرقام ثابتة الاتجاه", () => {
    api.items = {
      items: [
        item({
          id: 1,
          itemType: "renovation",
          quotedAmount: "7700.00",
          decision: "rejected",
          decisionReason: "يغطيه برنامج آخر",
        }),
        item({
          id: 2,
          itemType: "appliance",
          description: "جهازا تكييف",
          quantity: 2,
          quotedAmount: "3900.00",
          decision: "approved",
          approvedAmount: "3900.00",
          approvedQuantity: 2,
        }),
      ],
      removed: [],
    };
    api.claims = emptyClaims;
    show();
    expect(
      within(screen.getByTestId("item-card-1")).getByTestId("item-decision-badge").textContent
    ).toBe("مرفوض");
    expect(
      within(screen.getByTestId("item-card-2")).getByTestId("item-decision-badge").textContent
    ).toBe("معتمد");
    const total = screen.getByTestId("items-approved-total");
    expect(total.textContent).toContain("3,900.00");
    expect(total.textContent).not.toContain("11,600.00");
    expect(within(total).getByText("3,900.00").getAttribute("dir")).toBe("ltr");
  });

  it("حقول الدين لنوع الدين وحده، وتعويض التأمين لخسارة الحادث وحدها، في البطاقة والدرج", () => {
    api.items = {
      items: [
        item({
          id: 3,
          itemType: "debt",
          description: "دين متجر",
          debtBalance: "33600.00",
          debtSettlementAmount: "24300.00",
          counterpartyName: "مؤسسة الأمل",
          insuranceCompensation: null,
        }),
        item({
          id: 4,
          itemType: "incident_loss",
          description: "تلف المطبخ",
          provenAmount: "11800.00",
          insuranceCompensation: "3500.00",
        }),
      ],
      removed: [],
    };
    api.claims = emptyClaims;
    show();
    const debt = screen.getByTestId("item-card-3");
    expect(debt.textContent).toContain("رصيد الدين");
    expect(debt.textContent).toContain("التسوية الموثقة");
    expect(debt.textContent).toContain("الدائن");
    expect(within(debt).getByText("مؤسسة الأمل").tagName).toBe("BDI");
    expect(screen.getByTestId("item-card-4").textContent).toContain("تعويض التأمين");
    expect(screen.getByTestId("item-card-4").textContent).not.toContain("رصيد الدين");
    fireEvent.click(screen.getByRole("button", { name: "أضف بندًا" }));
    expect(within(sheet()).queryByLabelText("رصيد الدين")).toBeNull();
    expect(within(sheet()).queryByLabelText("تعويض التأمين")).toBeNull();
    fireEvent.change(field("نوع البند"), { target: { value: "debt" } });
    for (const label of [
      "المبلغ الأصلي للدين",
      "رصيد الدين",
      "مبلغ التسوية الموثقة",
      "تاريخ بدء الدين",
      "تاريخ آخر سداد",
    ])
      expect(field(label)).toBeTruthy();
    expect(within(sheet()).queryByLabelText("تعويض التأمين")).toBeNull();
    fireEvent.change(field("نوع البند"), { target: { value: "incident_loss" } });
    expect(field("تعويض التأمين")).toBeTruthy();
    expect(within(sheet()).queryByLabelText("رصيد الدين")).toBeNull();
  });

  it("درج «أضف بندًا»: المبالغ رقمية عشرية باتجاه ثابت، وتُرسل أرقامًا بمفتاح منع التكرار، ولا تُرسل حقول الدين لغير الدين", async () => {
    api.items = { items: [], removed: [] };
    api.claims = emptyClaims;
    show();
    expect(screen.getByTestId("items-empty").textContent).toContain("لا بنود");
    fireEvent.click(screen.getByRole("button", { name: "أضف بندًا" }));
    fireEvent.change(field("نوع البند"), { target: { value: "debt" } });
    fireEvent.change(field("رصيد الدين"), { target: { value: "33600" } });
    fireEvent.change(field("نوع البند"), { target: { value: "renovation" } });
    fireEvent.change(field("وصف البند"), { target: { value: "ترميم السقف" } });
    const quoted = field("مبلغ عرض السعر");
    expect(quoted.getAttribute("inputmode")).toBe("decimal");
    expect(quoted.getAttribute("dir")).toBe("ltr");
    fireEvent.change(field("مبلغ التقدير"), { target: { value: "١٦٤٠٠" } });
    fireEvent.change(quoted, { target: { value: "11900.50" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "احفظ البند" }));
    await flush();
    const sent = api.calls.upsertItem?.[0];
    expect(sent).toMatchObject({
      applicationId: 44,
      itemType: "renovation",
      description: "ترميم السقف",
      estimatedAmount: 16400,
      quotedAmount: 11900.5,
    });
    expect(sent).not.toHaveProperty("debtBalance");
    expect(sent).not.toHaveProperty("itemId");
    expect(sent?.idempotencyKey).toMatch(UUID);
  });

  it("مبالغ البند بفاصل الآلاف كما تُعرض (7,700 و١٬٢٥٠٫٥٠) تُرسل أرقامًا، والفاصلة الملتبسة (19,8) تُمنع برسالتها ولا يُرسل شيء", async () => {
    api.items = { items: [], removed: [] };
    api.claims = emptyClaims;
    show();
    fireEvent.click(screen.getByRole("button", { name: "أضف بندًا" }));
    fireEvent.change(field("نوع البند"), { target: { value: "renovation" } });
    fireEvent.change(field("وصف البند"), { target: { value: "ترميم السقف" } });
    fireEvent.change(field("مبلغ التقدير"), { target: { value: "7,700" } });
    fireEvent.change(field("مبلغ عرض السعر"), { target: { value: "19,8" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "احفظ البند" }));
    await flush();
    expect(api.calls.upsertItem).toBeUndefined();
    const quoted = field("مبلغ عرض السعر");
    expect(quoted.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById((quoted.getAttribute("aria-describedby") ?? "").split(" ").at(-1)!)
        ?.textContent
    ).toContain("صيغة المبلغ ملتبسة");
    fireEvent.change(quoted, { target: { value: "١٬٢٥٠٫٥٠" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "احفظ البند" }));
    await flush();
    expect(api.calls.upsertItem?.[0]).toMatchObject({
      estimatedAmount: 7700,
      quotedAmount: 1250.5,
    });
  });

  it("الإتاحة: مبلغ غير صالح ووصف قصير يُمنعان بخطأ عربي مربوط بالحقل، ولا يُرسل شيء", async () => {
    api.items = { items: [], removed: [] };
    api.claims = emptyClaims;
    show();
    fireEvent.click(screen.getByRole("button", { name: "أضف بندًا" }));
    fireEvent.change(field("وصف البند"), { target: { value: "ب" } });
    fireEvent.change(field("مبلغ التقدير"), { target: { value: "12,5x" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "احفظ البند" }));
    await flush();
    expect(api.calls.upsertItem).toBeUndefined();
    // الدرج طويل على الجوال، فينتقل التركيز إلى أول حقل غير صالح بدل حفظ صامت.
    await waitFor(() => expect(document.activeElement).toBe(field("وصف البند")));
    for (const label of ["وصف البند", "مبلغ التقدير"]) {
      const input = field(label);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const id = (input.getAttribute("aria-describedby") ?? "").split(" ").at(-1)!;
      expect(document.getElementById(id)?.textContent?.length).toBeGreaterThan(5);
    }
  });

  it("حفظ مرجع فاتورة بنموذج ناقص ينقل التركيز إلى أول حقل غير صالح (اسم المورّد) ولا يُرسل شيء", async () => {
    api.items = { items: [], removed: [] };
    api.claims = emptyClaims;
    show();
    fireEvent.click(screen.getByRole("button", { name: "سجّل مرجع فاتورة" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "سجّل المرجع" }));
    await waitFor(() => expect(document.activeElement).toBe(field("اسم المورّد")));
    expect(api.calls.registerClaim).toBeUndefined();
  });

  it("«أزل البند» بسبب مكتوب لا يقل عن 5 أحرف، والمزال يظهر في قائمة منفصلة بسببه ولا يُعدَّل", async () => {
    api.items = {
      items: [item({ id: 5, description: "ثلاجة" })],
      removed: [
        item({
          id: 6,
          itemType: "furniture",
          description: "كنبة",
          removedAt: "2026-10-01T10:00:00Z",
          removedReason: "أدخل بالخطأ في الطلب",
        }),
      ],
    };
    api.claims = emptyClaims;
    show();
    fireEvent.click(
      within(screen.getByTestId("item-card-5")).getByRole("button", { name: "أزل البند" })
    );
    const reason = field(/سبب الإزالة/);
    fireEvent.change(reason, { target: { value: "خطأ" } });
    expect(
      (within(sheet()).getByRole("button", { name: "أكّد الإزالة" }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.change(reason, { target: { value: "البند مكرر في الطلب نفسه" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "أكّد الإزالة" }));
    await flush();
    expect(api.calls.removeItem?.[0]).toMatchObject({
      applicationId: 44,
      itemId: 5,
      reasonAr: "البند مكرر في الطلب نفسه",
    });
    expect(api.calls.removeItem?.[0]?.idempotencyKey).toMatch(UUID);
    const removed = screen.getByTestId("items-removed");
    expect(removed.textContent).toContain("أدخل بالخطأ في الطلب");
    expect(within(removed).queryByRole("button", { name: /عدّل البند|أزل البند/ })).toBeNull();
  });

  it("تعديل بند يرسل itemId ويملأ الدرج من البطاقة", async () => {
    api.items = {
      items: [
        item({
          id: 8,
          itemType: "appliance",
          description: "غسالة",
          quantity: 1,
          quotedAmount: "1875.00",
        }),
      ],
      removed: [],
    };
    api.claims = emptyClaims;
    show();
    fireEvent.click(
      within(screen.getByTestId("item-card-8")).getByRole("button", { name: "عدّل البند" })
    );
    expect(field("وصف البند").value).toBe("غسالة");
    expect(field("مبلغ عرض السعر").value).toBe("1875.00");
    fireEvent.click(within(sheet()).getByRole("button", { name: "احفظ البند" }));
    await flush();
    expect(api.calls.upsertItem?.[0]).toMatchObject({
      applicationId: 44,
      itemId: 8,
      itemType: "appliance",
      description: "غسالة",
      quantity: 1,
      quotedAmount: 1875,
    });
  });

  it("«سجّل مرجع فاتورة» يرسل المورّد والرقم والمبلغ والتاريخ، ثم تنبيه التكرار برقم مرجع الطلب الآخر وحده، ربطًا وتنبيهًا بلا خصم", async () => {
    api.items = {
      items: [item({ id: 9, itemType: "medical_service", description: "جلسات علاج" })],
      removed: [],
    };
    api.claims = emptyClaims;
    api.results.registerClaim = {
      fingerprintId: 3,
      duplicate: true,
      links: [{ id: 21, otherReferenceCode: "SUP-2026-0077" }],
    };
    api.delays.registerClaim = 30;
    show();
    fireEvent.click(screen.getByRole("button", { name: "سجّل مرجع فاتورة" }));
    fireEvent.change(field("نوع المستند"), { target: { value: "invoice" } });
    fireEvent.change(field("البند المرتبط (اختياري)"), { target: { value: "9" } });
    fireEvent.change(field("اسم المورّد"), { target: { value: "مؤسسة الأمل" } });
    const number = field("رقم الفاتورة");
    expect(number.getAttribute("dir")).toBe("ltr");
    expect(number.getAttribute("autocomplete")).toBe("off");
    fireEvent.change(number, { target: { value: "INV-0012" } });
    fireEvent.change(field("مبلغ الفاتورة"), { target: { value: "3375" } });
    fireEvent.change(field("تاريخ الفاتورة"), { target: { value: "2026-09-15" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: "سجّل المرجع" }));
    await waitFor(() => expect(api.calls.registerClaim).toHaveLength(1));
    expect(api.calls.registerClaim?.[0]).toMatchObject({
      applicationId: 44,
      itemId: 9,
      kind: "invoice",
      supplier: "مؤسسة الأمل",
      invoiceNumber: "INV-0012",
      amount: 3375,
      invoiceDate: "2026-09-15",
    });
    expect(api.calls.registerClaim?.[0]?.idempotencyKey).toMatch(UUID);
    const notice = await screen.findByTestId("claim-duplicate-notice");
    expect(notice.textContent).toContain(CLAIM_DUPLICATE_NOTICE_AR);
    expect(within(notice).getByText("SUP-2026-0077").getAttribute("dir")).toBe("ltr");
    expect(notice.textContent).not.toContain("مؤسسة الأمل");
    expect(notice.textContent).not.toContain("INV-0012");
  });

  it("رابط مطابقة flagged: درج المراجعة بنتيجتين وملاحظة إلزامية (10 أحرف) ونص «ربط وتنبيه فقط»، والمراجَع بحالته وملاحظته بلا زر", async () => {
    api.items = { items: [], removed: [] };
    api.claims = {
      fingerprints: [{ id: 3, itemId: null, kind: "quote", createdAt: "2026-10-01T10:00:00Z" }],
      links: [
        {
          id: 21,
          status: "flagged",
          otherReferenceCode: "SUP-2026-0077",
          createdAt: "2026-10-01T10:00:00Z",
          reviewedAt: null,
          note: null,
        },
        {
          id: 22,
          status: "dismissed",
          otherReferenceCode: "SUP-2026-0078",
          createdAt: "2026-10-01T10:00:00Z",
          reviewedAt: "2026-10-02T10:00:00Z",
          note: "فاتورتان مختلفتان بالرقم نفسه",
        },
      ],
    };
    show();
    const flagged = screen.getByTestId("claim-link-21");
    expect(flagged.textContent).toContain("مطابقة تحتاج مراجعة");
    expect(within(flagged).getByText("SUP-2026-0077").getAttribute("dir")).toBe("ltr");
    const reviewed = screen.getByTestId("claim-link-22");
    expect(reviewed.textContent).toContain("ليست تكرارًا");
    expect(reviewed.textContent).toContain("فاتورتان مختلفتان بالرقم نفسه");
    expect(within(reviewed).queryByRole("button")).toBeNull();
    fireEvent.click(within(flagged).getByRole("button", { name: "راجع المطابقة" }));
    expect(sheet().textContent).toContain("ربط وتنبيه فقط");
    const confirm = within(sheet()).getByRole("button", {
      name: "سجّل المراجعة",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(sheet()).getByRole("radio", { name: "تكرار مؤكد" }));
    fireEvent.change(field(/ملاحظة المراجعة/), { target: { value: "قصيرة" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field(/ملاحظة المراجعة/), {
      target: { value: "الفاتورة نفسها مقدمة في طلب الدين" },
    });
    fireEvent.click(confirm);
    await flush();
    expect(api.calls.reviewClaim?.[0]).toMatchObject({
      applicationId: 44,
      claimLinkId: 21,
      status: "confirmed_duplicate",
      note: "الفاتورة نفسها مقدمة في طلب الدين",
    });
    expect(api.calls.reviewClaim?.[0]?.idempotencyKey).toMatch(UUID);
  });

  it("طلب بقرار نهائي: ملاحظة سبب القفل تحت العنوان، ولا «أضف بندًا» ولا «سجّل مرجع فاتورة» ولا «راجع المطابقة»", () => {
    api.items = { items: [item({ id: 5 })], removed: [] };
    api.claims = {
      fingerprints: [],
      links: [
        {
          id: 21,
          status: "flagged",
          otherReferenceCode: "SUP-2026-0077",
          createdAt: "2026-10-01T10:00:00Z",
          reviewedAt: null,
          note: null,
        },
      ],
    };
    render(
      <ItemsTab
        applicationId={44}
        canWrite={false}
        lockedReason="صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
        onChanged={vi.fn()}
      />
    );
    expect(screen.getByTestId("items-locked").textContent).toBe(
      "صدر قرار نهائي في الطلب. لا يُعدَّل إلا بإعادة فتح موثقة."
    );
    expect(
      screen.queryByRole("button", {
        name: /أضف بندًا|عدّل البند|أزل البند|سجّل مرجع فاتورة|راجع المطابقة/,
      })
    ).toBeNull();
  });

  it("للاطلاع وحده: البنود والروابط ظاهرة بلا أي زر كتابة", () => {
    api.items = { items: [item({ id: 5 })], removed: [] };
    api.claims = {
      fingerprints: [],
      links: [
        {
          id: 21,
          status: "flagged",
          otherReferenceCode: "SUP-2026-0077",
          createdAt: "2026-10-01T10:00:00Z",
          reviewedAt: null,
          note: null,
        },
      ],
    };
    show(false);
    expect(screen.getByTestId("item-card-5")).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: /أضف بندًا|عدّل البند|أزل البند|سجّل مرجع فاتورة|راجع المطابقة/,
      })
    ).toBeNull();
  });

  it("حالات صريحة: تحميل البنود، وخطأ برسالة الخادم", () => {
    api.itemsLoading = true;
    api.claims = emptyClaims;
    show();
    expect(screen.getByTestId("items-loading").textContent).toContain("يجري تحميل البنود");
    cleanup();
    api.itemsLoading = false;
    api.itemsError = { message: "لا يقع هذا الطلب ضمن نطاق دورك." };
    show();
    expect(screen.getByTestId("items-error").textContent).toContain(
      "لا يقع هذا الطلب ضمن نطاق دورك."
    );
  });

  it("الجوال (القاعدة 12): أهداف لمس 44 بكسل، وبطاقات لا جداول، ولا عرض أدنى ثابت، والتسميات من presentationLabels", () => {
    api.items = { items: [item({ id: 5 })], removed: [] };
    api.claims = {
      fingerprints: [],
      links: [
        {
          id: 21,
          status: "flagged",
          otherReferenceCode: "SUP-2026-0077",
          createdAt: "2026-10-01T10:00:00Z",
          reviewedAt: null,
          note: null,
        },
      ],
    };
    show();
    for (const button of screen.getAllByRole("button"))
      expect(button.className).toContain("min-h-11");
    const source = readFileSync(`${process.cwd()}/client/src/components/ItemsTab.tsx`, "utf8");
    expect(source).not.toMatch(/min-w-\[[3-9]\d{2}px\]/);
    expect(source).not.toMatch(/<table/);
    expect(source).toContain("ActionSheet");
    for (const name of [
      "ITEM_TYPE_LABELS_AR",
      "ITEM_DECISION_LABELS_AR",
      "CLAIM_KIND_LABELS_AR",
      "CLAIM_LINK_STATUS_LABELS_AR",
    ])
      expect(source).toContain(name);
  });
});
