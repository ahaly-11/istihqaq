import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { SessionUser } from "../auth/sessions";
import { sdk } from "./sdk";

/** ctx.user = SessionUser (وفيه roles: Role[]). */
export type ContextUser = SessionUser;

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  /**
   * المستخدم الآمن من جلسة الكوكي، أو null للزائر. لا يحمل أي سر من أسرار الدخول.
   * roles تُحمَّل من user_roles في كل طلب (المتقدم: ["applicant"])، فيسري سحب الدور أو تعطيل الحساب فورًا.
   */
  user: ContextUser | null;
};

export async function createContext(opts: CreateExpressContextOptions): Promise<TrpcContext> {
  let user: ContextUser | null = null;

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
  };
}
