/**
 * «ابدأ هنا»: خطوات التجهيز بالترتيب وحالتها بحسب صلاحية الزائر، وسؤال حجم الفريق
 * بالتوزيع المقترح والقواعد التي لا تُستثنى. الصفحة تشرح ولا تغيّر قاعدة.
 */
import { DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 3, name: "مسؤول", roles: ["policy_officer"] } as {
    id: number;
    name: string;
    roles: string[];
  } | null,
}));
const data = vi.hoisted(() => ({
  users: undefined as unknown,
  fields: [] as unknown[],
  policies: [] as unknown[],
  enabled: {} as Record<string, boolean | undefined>,
}));

vi.mock("@/lib/trpc", () => {
  const query = (name: string, value: () => unknown) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
      data.enabled[name] = options?.enabled;
      return {
        data: options?.enabled === false ? undefined : value(),
        isLoading: false,
        error: null,
      };
    },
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
      organization: {
        profile: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      },
      users: { list: query("users", () => data.users) },
      policyCatalog: { listFields: query("fields", () => data.fields) },
      criteria: { list: query("policies", () => data.policies) },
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

import StartHere, { NEVER_SAME_PERSON_AR, TEAM_PLANS_AR } from "@/pages/StartHere";

afterEach(() => {
  cleanup();
  auth.user = { id: 3, name: "مسؤول", roles: ["policy_officer"] };
  data.users = undefined;
  data.fields = [];
  data.policies = [];
  data.enabled = {};
  try {
    localStorage.clear();
  } catch {
    /* لا تخزين */
  }
});

describe("صفحة «ابدأ هنا»", () => {
  it("سبع خطوات بالترتيب: النشر قبل الطلب التجريبي، وحالة كل خطوة بحسب ما يقرؤه الزائر", () => {
    data.fields = [{ key: "monthlyIncome" }];
    data.policies = [{ policy: { id: 1 }, activeVersionId: null }];
    render(<StartHere />);
    const steps = within(screen.getByTestId("start-steps"))
      .getAllByRole("listitem")
      .map(item => item.getAttribute("data-testid"));
    expect(steps).toEqual([
      "start-step-organization",
      "start-step-team",
      "start-step-committee",
      "start-step-dictionary",
      "start-step-program",
      "start-step-publish",
      "start-step-trial",
    ]);
    expect(screen.getByTestId("start-step-dictionary").textContent).toContain("أُنجز");
    expect(screen.getByTestId("start-step-program").textContent).toContain("أُنجز");
    expect(screen.getByTestId("start-step-publish").textContent).toContain("لم يُنجز بعد");
    // مسؤول السياسة لا يقرأ الحسابات: تُسمّى الخطوة لمن يقوم بها، ولا يُطلب ما لا يملكه.
    expect(screen.getByTestId("start-step-team").textContent).toContain("يقوم بها مدير النظام");
    expect(data.enabled.users).toBe(false);
  });

  it("حجم الفريق «شخصان» يعرض التوزيع والإعدادات، والقواعد التي لا تُستثنى ظاهرة دائمًا", () => {
    render(<StartHere />);
    expect(screen.queryByTestId("team-plan")).toBeNull();
    expect(within(screen.getByTestId("never-same-person")).getAllByRole("listitem")).toHaveLength(
      NEVER_SAME_PERSON_AR.length
    );
    fireEvent.click(screen.getByRole("radio", { name: "شخصان" }));
    const plan = screen.getByTestId("team-plan");
    for (const line of [...TEAM_PLANS_AR.two.people, ...TEAM_PLANS_AR.two.settings])
      expect(plan.textContent).toContain(line);
    fireEvent.click(screen.getByRole("radio", { name: "شخص واحد" }));
    expect(screen.getByRole("note").textContent).toContain("لا يكفي شخص واحد");
  });

  it("بلا كلمة إنجليزية ولا رمز داخلي، وكل زر بحجم لمسة الإصبع", () => {
    render(<StartHere />);
    fireEvent.click(screen.getByRole("radio", { name: "من 3 إلى 5" }));
    const text = document.querySelector("main")?.textContent ?? document.body.textContent ?? "";
    expect(text).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(text).not.toMatch(/[A-Za-z]{3,}|W:\d/);
    for (const button of within(screen.getByTestId("start-steps")).getAllByRole("button"))
      expect(button.className).toContain("min-h-11");
  });

  it("من لا يجهّز المنصة (الباحث) يرى رسالة منع ولا تُطلب بياناتها", () => {
    auth.user = { id: 9, name: "باحث", roles: ["researcher"] };
    render(<StartHere />);
    expect(screen.getByRole("alert").textContent).toContain("هذه الصفحة لمن يجهّز المنصة");
    expect(data.enabled.policies).toBe(false);
  });
});
