import { describe, expect, it } from "vitest";
import { publicOrganizationProfile } from "@shared/organization";
import type { TrpcContext } from "../_core/context";
import { getOrganizationProfile } from "../_core/organization";
import { appRouter } from "../routers";

const visitor = {
  user: null,
  req: { protocol: "https", headers: {}, socket: { remoteAddress: "127.0.0.1" } },
  res: {},
} as unknown as TrpcContext;

describe("organization.profile (عام، للقراءة فقط)", () => {
  it("يعيد هوية الجهة العامة للزائر دون دخول", async () => {
    const profile = await appRouter.createCaller(visitor).organization.profile();
    expect(profile).toEqual(publicOrganizationProfile(getOrganizationProfile()));
    expect(profile.nameAr).toBe("جمعية النموذج الخيرية");
    expect(profile.contact.email).toBe("info@example.org");
  });
  it("لا يعرّض إلا قراءة الهوية وتحديث المصطلحات: لا كتابة على الاسم أو الشعار أو الألوان", () => {
    const keys = Object.keys(
      (appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures
    ).filter(key => key.startsWith("organization."));
    expect(keys.sort()).toEqual(["organization.profile", "organization.updateTerms"]);
  });
});
