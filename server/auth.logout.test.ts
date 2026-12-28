import { afterEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";
import type { AuthStore } from "./auth/store";

// الخروج يبطل صف الجلسة في الخادم ولا يكتفي بمسح الكوكي، فلا تصلح نسخة محفوظة من الكوكي بعده. وخيار الكوكي SameSite=Lax.
const holder = vi.hoisted(() => ({ store: null as AuthStore | null }));
vi.mock("./auth/store", async importOriginal => {
  const actual = await importOriginal<typeof import("./auth/store")>();
  return {
    ...actual,
    drizzleAuthStore: new Proxy(
      {},
      {
        get: (_target, prop) => (holder.store as unknown as Record<string | symbol, unknown>)[prop],
      }
    ),
  };
});

import { appRouter } from "./routers";
import { sha256Hex } from "./auth/crypto";
import { createMemoryAuthStore } from "./auth/memoryStore";

type CookieCall = { name: string; options: Record<string, unknown> };
const TOKEN = "T".repeat(43);

function createAuthContext(cookieHeader?: string): {
  ctx: TrpcContext;
  clearedCookies: CookieCall[];
} {
  const clearedCookies: CookieCall[] = [];
  const ctx: TrpcContext = {
    user: {
      id: 1,
      openId: "sample-user",
      email: "sample@example.com",
      name: "Sample User",
      loginMethod: "phone_otp",
      role: "applicant",
      roles: ["applicant"],
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: {
      protocol: "https",
      headers: cookieHeader ? { cookie: cookieHeader } : {},
    } as TrpcContext["req"],
    res: {
      clearCookie: (name: string, options: Record<string, unknown>) => {
        clearedCookies.push({ name, options });
      },
    } as TrpcContext["res"],
  };
  return { ctx, clearedCookies };
}

describe("auth.logout", () => {
  afterEach(() => {
    holder.store = null;
  });

  it("يبطل الجلسة في الخادم ويمسح الكوكي ويعيد النجاح", async () => {
    const memory = createMemoryAuthStore({ users: [{ id: 1, role: "applicant" }] });
    holder.store = memory.store;
    await memory.store.insertSession({
      id: sha256Hex(TOKEN),
      userId: 1,
      kind: "applicant",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    });
    const { ctx, clearedCookies } = createAuthContext(`${COOKIE_NAME}=${TOKEN}`);

    await expect(appRouter.createCaller(ctx).auth.logout()).resolves.toEqual({ success: true });
    expect(memory.sessions.get(sha256Hex(TOKEN))!.revokedAt).toBeInstanceOf(Date);
    expect(clearedCookies).toHaveLength(1);
    expect(clearedCookies[0]?.name).toBe(COOKIE_NAME);
    // بلا maxAge: يضبط Express تاريخ انتهاء في الماضي، وExpress 5 يتجاهل maxAge في clearCookie.
    expect(clearedCookies[0]?.options).toEqual({
      secure: true,
      sameSite: "lax",
      httpOnly: true,
      path: "/",
    });
  });

  it("يمسح الكوكي حتى إن لم تكن هناك جلسة صالحة", async () => {
    holder.store = createMemoryAuthStore().store;
    const { ctx, clearedCookies } = createAuthContext();
    await expect(appRouter.createCaller(ctx).auth.logout()).resolves.toEqual({ success: true });
    expect(clearedCookies).toHaveLength(1);
  });
});
