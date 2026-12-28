import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveOrganizationTerms, type OrganizationTerms } from "@shared/organization";
import { ROLE_LABELS_AR } from "@shared/permissions";

const mutate = vi.fn();
const invalidate = vi.fn();
const auth = vi.hoisted(() => ({ roles: ["policy_officer"] as string[] | null }));
const configured = vi.hoisted(() => ({
  terms: undefined as OrganizationTerms | undefined,
  mutation: { isPending: false, error: null as { message: string } | null },
}));

vi.mock("@/hooks/useOrganization", async () => {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { resolveOrganizationTerms: resolve } = await import("@shared/organization");
  const base = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, "../../config/organization.json"), "utf8")
  );
  const profile = () => ({ ...base, terms: configured.terms });
  return {
    useOrganization: profile,
    useOrganizationTerms: () => resolve(configured.terms),
    NEUTRAL_ORGANIZATION: base,
  };
});
vi.mock("@/lib/trpc", () => ({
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
    useUtils: () => ({ organization: { profile: { invalidate } } }),
    organization: { updateTerms: { useMutation: () => ({ mutate, ...configured.mutation }) } },
    committee: {
      memberships: {
        list: {
          useQuery: () => ({
            data: { committee: undefined, memberships: [] },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }),
        },
        candidates: {
          useQuery: () => ({ data: [], isLoading: false, error: null, refetch: vi.fn() }),
        },
        grant: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
        end: { useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }) },
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.roles ? { id: 3, role: "staff", roles: auth.roles, name: "مستخدم" } : null,
    loading: false,
    isAuthenticated: Boolean(auth.roles),
    logout: vi.fn(),
  }),
}));

import {
  RoleBadges,
  menuItemLabel,
  menuItems,
  menuItemsFor,
  roleLabelsFor,
} from "@/components/DashboardLayout";
import CommitteeMemberships from "@/pages/CommitteeMemberships";
import CommitteeQueue from "@/pages/CommitteeQueue";
import CommitteeRound from "@/pages/CommitteeRound";
import OrganizationSettings from "@/pages/OrganizationSettings";

describe("إعدادات الجهة", () => {
  afterEach(() => {
    cleanup();
    auth.roles = ["policy_officer"];
    configured.terms = undefined;
    configured.mutation = { isPending: false, error: null };
    mutate.mockClear();
    invalidate.mockClear();
  });

  it("الوصول بالصلاحية: رابط القائمة والصفحة لحامل organization.manage وحده", () => {
    expect(
      menuItemsFor({ roles: ["policy_officer"] }).some(
        item => item.path === "/admin/organization" && item.label === "إعدادات الجهة"
      )
    ).toBe(true);
    expect(
      menuItemsFor({ roles: ["researcher"] }).some(item => item.path === "/admin/organization")
    ).toBe(false);
    auth.roles = ["researcher"];
    render(<OrganizationSettings />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByLabelText("اسم اللجنة")).toBeNull();
  });

  it("تعرض هوية الجهة للقراءة فقط مع ملاحظة المشغّل ولا حقول تحرير لها", () => {
    render(<OrganizationSettings />);
    const identity = screen.getByRole("region", { name: "هوية الجهة" });
    expect(identity.textContent).toContain("المشغّل");
    expect(identity.querySelectorAll("input").length).toBe(0);
    expect(identity.querySelector("img")?.getAttribute("alt")).toContain("شعار");
    expect(identity.querySelectorAll("dd").length).toBeGreaterThan(0);
  });

  it("تحفظ المصطلحات المعدّلة بمفتاح منع تكرار وتحذف الحقول الفارغة", () => {
    render(<OrganizationSettings />);
    fireEvent.change(screen.getByLabelText("اسم اللجنة"), { target: { value: "  المجلس  " } });
    fireEvent.change(screen.getByLabelText(`اسم دور ${ROLE_LABELS_AR.committee_member}`), {
      target: { value: "عضو المجلس" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المصطلحات" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    const sent = mutate.mock.calls[0][0];
    expect(sent.terms).toEqual({
      roles: { committee_member: "عضو المجلس" },
      committeeAr: "المجلس",
    });
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("لا حقل «تسمية التصويت» ولا بطاقة مساعدة له، ويبقى «اسم اللجنة»", () => {
    render(<OrganizationSettings />);
    expect(screen.getByLabelText("اسم اللجنة")).toBeTruthy();
    expect(screen.queryByLabelText("تسمية التصويت")).toBeNull();
    expect(screen.queryByText(/تسمية التصويت/)).toBeNull();
  });

  it("تمنع الحفظ لمصطلح غير عربي وتعرض السبب بلا استدعاء الخادم", () => {
    render(<OrganizationSettings />);
    fireEvent.change(screen.getByLabelText("اسم اللجنة"), { target: { value: "Board" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المصطلحات" }));
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").some(node => node.textContent?.includes("بالعربية"))).toBe(
      true
    );
  });

  it("تُهيّأ الحقول من المصطلحات المضبوطة وتعرض خطأ الخادم", () => {
    configured.terms = { committeeAr: "المجلس" };
    configured.mutation = { isPending: false, error: { message: "تعذر الحفظ" } };
    render(<OrganizationSettings />);
    expect((screen.getByLabelText("اسم اللجنة") as HTMLInputElement).value).toBe("المجلس");
    expect(screen.getByText("تعذر الحفظ")).toBeTruthy();
  });
});

describe("التسميات تتبع المصطلحات المضبوطة", () => {
  afterEach(() => {
    cleanup();
    configured.terms = undefined;
    auth.roles = ["policy_officer"];
  });

  it("شارات الأدوار وroleLabelsFor تقرأ تسمية الدور المضبوطة وتحتاط بالمعتادة", () => {
    configured.terms = { roles: { committee_member: "عضو المجلس" } };
    const labels = resolveOrganizationTerms(configured.terms).roles;
    expect(roleLabelsFor({ roles: ["committee_member"] }, labels)).toEqual(["عضو المجلس"]);
    expect(roleLabelsFor({ roles: ["auditor"] })).toEqual([ROLE_LABELS_AR.auditor]);
    render(<RoleBadges user={{ roles: ["committee_member", "auditor"] }} />);
    expect(screen.getByText("عضو المجلس")).toBeTruthy();
    expect(screen.getByText(ROLE_LABELS_AR.auditor)).toBeTruthy();
  });

  it("اسم اللجنة في عضويات اللجنة هو المصطلح المضبوط ثم الافتراضي", () => {
    auth.roles = ["approval_authority"];
    configured.terms = { committeeAr: "المجلس" };
    render(<CommitteeMemberships />);
    expect(screen.getByText("المجلس")).toBeTruthy();
    // الاسم في عنوان الصفحة وفي بند القائمة أيضًا.
    expect(screen.getAllByText("عضويات المجلس").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "عضويات المجلس" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "عضويات اللجنة" })).toBeNull();
    cleanup();
    configured.terms = undefined;
    render(<CommitteeMemberships />);
    expect(screen.getByText(resolveOrganizationTerms(undefined).committeeAr)).toBeTruthy();
    expect(screen.getByRole("button", { name: "عضويات اللجنة" })).toBeTruthy();
  });

  it("اسم اللجنة المضبوط يظهر في صفحتي طلبات اللجنة وجولة التصويت", () => {
    auth.roles = ["researcher"]; // بلا صلاحية اللجنة: تظهر رسالة المنع بالاسم ولا يُستدعى شيء من بيانات اللجنة
    configured.terms = { committeeAr: "المجلس" };
    render(<CommitteeQueue />);
    expect(screen.getAllByText("طلبات المجلس").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "طلبات المجلس لأعضاء المجلس فقط" })).toBeTruthy();
    cleanup();
    render(<CommitteeRound />);
    expect(screen.getAllByText("جولة تصويت المجلس").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "هذه الصفحة لأعضاء المجلس" })).toBeTruthy();
    cleanup();
    configured.terms = undefined;
    render(<CommitteeQueue />);
    expect(screen.getByRole("heading", { name: "طلبات اللجنة لأعضاء اللجنة فقط" })).toBeTruthy();
  });

  it("بندا القائمة لصفحات اللجنة يأخذان الاسم المضبوط، وبقية البنود كما هي", () => {
    const byPath = (path: string) => menuItems.find(item => item.path === path)!;
    expect(menuItemLabel(byPath("/committee"), "المجلس")).toBe("طلبات المجلس");
    expect(menuItemLabel(byPath("/admin/committee"), "المجلس")).toBe("عضويات المجلس");
    expect(
      menuItemLabel(byPath("/committee"), resolveOrganizationTerms(undefined).committeeAr)
    ).toBe(byPath("/committee").label);
    expect(menuItemLabel(byPath("/admin/organization"), "المجلس")).toBe("إعدادات الجهة");
  });
});
