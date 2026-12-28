import type { Request } from "express";
import { authenticateSession, type SessionUser } from "../auth/sessions";

/**
 * نتيجة `sdk.authenticateRequest`: المستخدم الآمن (بلا بصمة كلمة المرور ولا سر TOTP ولا عدادات القفل).
 * لا دخول OAuth عبر مزوّد خارجي ولا مسار مستخدم cron ولا قبول Authorization: Bearer؛ الجلسة من الكوكي فقط.
 */
export type AuthenticatedUser = SessionUser;

class SDKServer {
  /** يقرأ كوكي الجلسة ويتحقق منها في قاعدة البيانات؛ يرمي عند غيابها أو انتهائها أو إبطالها. */
  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    return authenticateSession(req);
  }
}

export const sdk = new SDKServer();
