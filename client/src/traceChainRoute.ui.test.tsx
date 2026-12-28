import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ roles: ["auditor"] as string[] }));
const calls = vi.hoisted(() => ({ traceChain: 0 }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    user: { id: 9, role: "staff", roles: auth.roles, name: "موظف" },
  }),
}));
// تمويه يعيد سلسلة فارغة لـ audit.traceChain بدل تمويه يرمي لأي طلب.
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
    audit: {
      traceChain: {
        useQuery: () => {
          calls.traceChain += 1;
          return {
            data: {
              application: { id: 42, referenceCode: "SUP-2026-0ABC12", supportTypeName: "نفقة" },
              links: [],
              gaps: [],
              payment: {
                status: "not_created",
                messageAr: "لا دفعة هنا: ينتهي عمل المنصة باعتماد المنفعة، والصرف خارجها.",
              },
            },
            isLoading: false,
            error: null,
          };
        },
      },
    },
  },
}));

import TraceChain from "@/pages/TraceChain";

const appSource = readFileSync(path.resolve("client/src/App.tsx"), "utf8");

describe("مسار صفحة سلسلة التتبع", () => {
  afterEach(() => {
    cleanup();
    auth.roles = ["auditor"];
    calls.traceChain = 0;
  });

  it("المسار /audit/application/:id/trace مسجل بصفحة كسولة قبل /audit", () => {
    expect(appSource).toContain(`lazyWithRetry(() => import("./pages/TraceChain"))`);
    expect(appSource).not.toContain("import TraceChain from");
    const trace = appSource.indexOf(
      `<Route path={"/audit/application/:id/trace"} component={TraceChain} />`
    );
    expect(trace).toBeGreaterThan(-1);
    expect(trace).toBeLessThan(
      appSource.indexOf(`<Route path={"/audit"} component={AuditCenter} />`)
    );
  });

  it("محروسة بـ audit.read: المدقق يرى الصفحة برقم الطلب LTR وسلسلة فارغة، والباحث وعضو اللجنة ومدير النظام يرون المنع بلا طلب", () => {
    render(<TraceChain params={{ id: "42" }} />);
    expect(screen.getByText("42").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("لا حلقات مسجلة لهذا الطلب بعد.")).toBeTruthy();
    expect(calls.traceChain).toBeGreaterThan(0);
    calls.traceChain = 0;
    for (const roles of [["researcher"], ["committee_member"], ["system_admin"]]) {
      cleanup();
      auth.roles = roles;
      render(<TraceChain params={{ id: "42" }} />);
      expect(screen.getByRole("alert").textContent, roles.join()).toContain(
        "لا تملك صلاحية قراءة سلسلة التتبع"
      );
      expect(screen.queryByText("42")).toBeNull();
    }
    expect(calls.traceChain).toBe(0);
  });
});
