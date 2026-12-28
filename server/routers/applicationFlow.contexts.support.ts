/**
 * دعم اختبارات مسار الطلب على MySQL حقيقية: سياقات المستخدمين ومدخلات ثابتة فقط، بلا أي كتابة في القاعدة.
 * لا يستورده أي ملف إنتاج.
 */
import { randomUUID } from "node:crypto";
import type { TrpcContext } from "../_core/context";
import type { Role } from "@shared/permissions";
import type { MiniSeed } from "../test/db";
import { applicationsRouter } from "./applications";

/** المتقدم حساب "applicant" بدوره الضمني، والموظف حساب "staff" بأدواره. */
export function contextFor(id: number, roles: readonly Role[]): TrpcContext {
  const kind = roles.includes("applicant") ? ("applicant" as const) : ("staff" as const);
  return {
    user: {
      id,
      openId: `u${id}`,
      name: roles.join("+"),
      email: null,
      loginMethod: "test",
      role: kind,
      roles: [...roles],
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    } as unknown as TrpcContext["user"],
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
  };
}
export const callerFor = (id: number, roles: readonly Role[]) =>
  applicationsRouter.createCaller(contextFor(id, roles));

/** سياق كل حساب في البذور المصغرة بدوره. */
export function actors(seed: MiniSeed) {
  const u = seed.users;
  return {
    applicant: callerFor(u.applicant, ["applicant"]),
    otherApplicant: callerFor(u.otherApplicant, ["applicant"]),
    proxy: callerFor(u.proxy_applicant, ["proxy_applicant"]),
    researcher: callerFor(u.researcher, ["researcher"]),
    researcher2: callerFor(u.researcher2, ["researcher"]),
    member: callerFor(u.committee_member, ["committee_member"]),
    chair: callerFor(u.committee_chair, ["committee_chair"]),
    chair2: callerFor(u.chair2, ["committee_chair"]),
    authority: callerFor(u.approval_authority, ["approval_authority"]),
    authority2: callerFor(u.authority2, ["approval_authority"]),
    auditor: callerFor(u.auditor, ["auditor"]),
  };
}

export const key = () => randomUUID();
/** ملف PDF صغير صالح للرفع (base64). */
export const PDF_BASE64 = "data:application/pdf;base64,JVBERi0xLjQKJcTl8uXr";
export const pdf = (documentType: string, filename = `${documentType}.pdf`) => ({
  documentType,
  filename,
  mimeType: "application/pdf" as const,
  base64: PDF_BASE64,
});
/** بيانات تكمل كل عوامل مرحلة المتقدم في قالب النفقة (needs_review مبدئيًا)، وصحة للمراجعة. healthStatus عامل مراجعة: لا يخزّنه الخادم من مدخل المتقدم، ويستعمله التحقق وبيانات الباحث وحدهما. */
export const COMPLETE_DATA = {
  fullName: "متقدم اختبار",
  monthlyIncome: 1000,
  dependents: 4,
  age: 45,
  housingOwnership: "rent",
  healthStatus: "healthy",
};
export const UNANIMOUS = { totalMembers: 3, approvalVotes: 3, computedVote: "unanimous" };
export const STUDY_NOTE = "تمت مطابقة البيانات والمستندات مع الأصل.";
