import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] } as Record<
    string,
    unknown
  > | null,
}));
const s = vi.hoisted(() => ({
  pages: [] as unknown[],
  hasNextPage: false,
  error: null as unknown,
  isLoading: false,
  fetchNextPage: vi.fn(async () => undefined),
  refetch: vi.fn(async () => undefined),
  unreadRefetch: vi.fn(async () => undefined),
  ack: vi.fn(async () => ({ updated: 1 })),
  markRead: vi.fn(async () => ({ success: true })),
  markAllRead: vi.fn(async () => ({ updated: 2 })),
  inputs: [] as unknown[],
}));

vi.mock("@/lib/trpc", () => {
  const mutation = (fn: () => (input: unknown) => Promise<unknown>) => ({
    useMutation: () => ({
      mutateAsync: (input: unknown) => fn()(input),
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
  });
  return {
    trpc: {
      notifications: {
        page: {
          useInfiniteQuery: (
            input: unknown,
            options: { getNextPageParam: (last: unknown) => unknown }
          ) => {
            s.inputs.push({
              input,
              next: s.pages.length ? options.getNextPageParam(s.pages.at(-1)) : undefined,
            });
            return {
              data: s.pages.length ? { pages: s.pages } : undefined,
              isLoading: s.isLoading,
              error: s.error,
              refetch: s.refetch,
              fetchNextPage: s.fetchNextPage,
              hasNextPage: s.hasNextPage,
              isFetchingNextPage: false,
            };
          },
        },
        ack: mutation(() => s.ack),
        markRead: mutation(() => s.markRead),
        markAllRead: mutation(() => s.markAllRead),
        unreadCount: {
          useQuery: () => ({ data: 2, isLoading: false, error: null, refetch: s.unreadRefetch }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: auth.user,
    isAuthenticated: Boolean(auth.user),
    loading: false,
    logout: vi.fn(),
  }),
}));

import Notifications from "@/pages/Notifications";

const row = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `إشعار ${id}`,
  body: `نص ${id}`,
  createdAt: "2026-10-01T09:00:00Z",
  readAt: null,
  deliveredAt: null,
  actionPath: null,
  applicationId: 31,
  ...overrides,
});

describe("مركز الإشعارات (/notifications)", () => {
  afterEach(() => {
    cleanup();
    s.pages = [];
    s.hasNextPage = false;
    s.error = null;
    s.isLoading = false;
    s.inputs = [];
    for (const fn of [
      s.fetchNextPage,
      s.refetch,
      s.unreadRefetch,
      s.ack,
      s.markRead,
      s.markAllRead,
    ])
      fn.mockClear();
    auth.user = { id: 100, name: "المستفيد", role: "applicant", roles: ["applicant"] };
    window.history.pushState({}, "", "/");
  });

  it("يميز غير المقروء، ويؤكد التسلم (ack) مرة واحدة لما لم يُسلَّم بعد العرض", async () => {
    s.pages = [
      {
        items: [
          row(1),
          row(2, { readAt: "2026-10-02T00:00:00Z", deliveredAt: "2026-10-02T00:00:00Z" }),
          row(3, { deliveredAt: "2026-10-02T00:00:00Z" }),
        ],
        nextCursor: null,
      },
    ];
    const { rerender } = render(<Notifications />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute("data-unread")).toBe("true");
    expect(items[1].getAttribute("data-unread")).toBe("false");
    expect(items[0].textContent).toContain("غير مقروء");
    await waitFor(() => expect(s.ack).toHaveBeenCalledWith({ ids: [1] }));
    rerender(<Notifications />);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(s.ack).toHaveBeenCalledTimes(1);
    expect(s.inputs.at(-1)).toMatchObject({ input: { limit: 20 } });
  });

  it("المتقدم يرى الترويسة الموحدة بالجرس وتسجيل الخروج، والموظف يبقى بترويسته مع رجوع إلى مساحته", () => {
    s.pages = [{ items: [row(1)], nextCursor: null }];
    render(<Notifications />);
    expect(screen.getByTestId("applicant-header")).toBeTruthy();
    expect(screen.getByTestId("notification-bell")).toBeTruthy();
    expect(screen.getByRole("button", { name: "تسجيل الخروج" })).toBeTruthy();
    cleanup();
    auth.user = { id: 5, name: "دارس", role: "researcher", roles: ["researcher"] };
    render(<Notifications />);
    expect(screen.queryByTestId("applicant-header")).toBeNull();
    expect(screen.getByRole("button", { name: /رجوع/ })).toBeTruthy();
    for (const [role, path] of [
      ["proxy_applicant", "/proxy"],
      ["finance", "/finance"],
    ] as const) {
      cleanup();
      auth.user = { id: 6, name: "مستخدم", role, roles: [role] };
      render(<Notifications />);
      expect(screen.getByTestId("applicant-header")).toBeTruthy();
      expect(screen.getByTestId("header-back").getAttribute("href")).toBe(path);
    }
  });

  it("يحمّل الصفحة التالية بالمؤشر بزر 44px", () => {
    s.pages = [{ items: [row(1)], nextCursor: "c1" }];
    s.hasNextPage = true;
    render(<Notifications />);
    expect(s.inputs.at(-1)).toMatchObject({ next: "c1" });
    const more = screen.getByRole("button", { name: "عرض إشعارات أقدم" });
    expect(more.className).toContain("min-h-11");
    fireEvent.click(more);
    expect(s.fetchNextPage).toHaveBeenCalled();
  });

  it("الضغط على إشعار غير مقروء يعلّمه مقروءًا وينتقل إلى مساره الداخلي فقط", async () => {
    s.pages = [
      {
        items: [
          row(1, { actionPath: "/application/31/complete" }),
          row(2, { actionPath: "//evil.example/x", applicationId: null }),
          row(3, {
            actionPath: "https://evil.example",
            applicationId: 31,
            readAt: "2026-10-01T00:00:00Z",
          }),
        ],
        nextCursor: null,
      },
    ];
    render(<Notifications />);
    const [first, second, third] = screen.getAllByRole("button", { name: /إشعار \d/ });
    expect(first.className).toContain("min-h-11");
    fireEvent.click(first);
    await waitFor(() => expect(s.markRead).toHaveBeenCalledWith({ notificationId: 1 }));
    await waitFor(() => expect(window.location.pathname).toBe("/application/31/complete"));
    // رقم الجرس يُعاد جلبه بعد التعليم.
    await waitFor(() => expect(s.unreadRefetch).toHaveBeenCalledTimes(1));
    window.history.pushState({}, "", "/notifications");
    fireEvent.click(second);
    await waitFor(() => expect(s.markRead).toHaveBeenCalledWith({ notificationId: 2 }));
    expect(window.location.pathname).toBe("/notifications");
    fireEvent.click(third);
    await waitFor(() => expect(window.location.pathname).toBe("/application/31"));
    expect(s.markRead).toHaveBeenCalledTimes(2);
  });

  it("«تعليم الكل مقروءًا» يستدعي markAllRead ثم يحدّث القائمة ورقم الجرس", async () => {
    s.pages = [{ items: [row(1), row(2)], nextCursor: null }];
    render(<Notifications />);
    fireEvent.click(screen.getByRole("button", { name: "تعليم الكل مقروءًا" }));
    await waitFor(() => expect(s.markAllRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(s.refetch).toHaveBeenCalled());
    expect(s.unreadRefetch).toHaveBeenCalledTimes(1);
  });

  it("حالات الفراغ والتحميل والخطأ وعدم الدخول واضحة", () => {
    s.pages = [{ items: [], nextCursor: null }];
    render(<Notifications />);
    expect(screen.getByText("لا توجد إشعارات بعد.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تعليم الكل مقروءًا" })).toBeNull();
    cleanup();
    s.pages = [];
    s.isLoading = true;
    render(<Notifications />);
    expect(screen.getByTestId("loading-state").getAttribute("role")).toBe("status");
    expect(screen.getByTestId("loading-state").textContent).toContain("جارٍ تحميل الإشعارات");
    cleanup();
    s.isLoading = false;
    s.error = { message: "Failed to fetch" };
    render(<Notifications />);
    expect(screen.getByTestId("error-state").getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("error-state").textContent).toContain("تعذر تحميل الإشعارات");
    expect(screen.getByTestId("error-state").textContent).not.toContain("Failed");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(s.refetch).toHaveBeenCalled();
    cleanup();
    auth.user = null;
    render(<Notifications />);
    expect(screen.getByRole("button", { name: "تسجيل الدخول" }).className).toContain("min-h-11");
  });
});
